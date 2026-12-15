import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {collectEvidence} from '../scripts/deck-review-evidence.mjs';
import {reviewBatch} from '../scripts/review-deck.mjs';

const card={cardId:'SW_012',name:'untrusted-log-text',entityId:12,COST:1};
const action={type:'POWER',entityId:12,id:'o1'};
async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'lushi-deck-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const strategyPath=join(dir,'guide.md'),reports=join(dir,'reviews');
  const original='# 指南\n\n先算斩杀。\n';
  await writeFile(strategyPath,original);
  const row=i=>({
    createdAt:'2026-12-10T07:01:0'+i+'Z',model:'untrusted-model-string',
    state:{turn:1,gameNumber:i,decisionFingerprint:'current',me:{heroClass:'PRIEST',mana:1,
      board:[{cardId:'EX1_625t',CARDTYPE:'HERO_POWER',COST:2}],hand:[card,{cardId:'BE_221'},{cardId:'BE_223'}]},
      opponent:{heroClass:'WARRIOR',board:[],playerName:'untrusted-player-name'}},
    options:[action],action,
  });
  const result=i=>({ordinal:i,gameNumber:i,since:'2026-12-10T07:00:00Z',finishedAt:'2026-12-10T07:10:00Z',result:i===1?'Win':'Loss'});
  const status={deck:'priest-shadow',results:[result(1),result(2)]};
  const save=()=>writeFile(join(dir,'status.json'),JSON.stringify(status));
  const log=(i,rows)=>writeFile(join(dir,'game-'+String(i).padStart(4,'0')+'-decisions.jsonl'),rows.map(r=>JSON.stringify(r)).join('\n'));
  await Promise.all([save(),log(1,[row(1),row(1)]),log(2,[row(2)])]);
  return {dir,strategyPath,reports,row,result,log,save,status,original};
}
const proposal={skills:[{instruction:'遇到铺场，先装备缝针再施放暗影法术。',observation:'手中有缝针。',refs:['G1/T1/L1']}]};

test('a mixed batch gives the warrior reviewer only confirmed warrior games and that strategy',async t=>{
  const f=await fixture(t);
  f.status.deck='random';
  f.status.results.push(f.result(3));
  for(const g of f.status.results){
    g.deck=g.ordinal===2?'priest-shadow':'warrior-pirate';
    const row=f.row(g.ordinal);row.state.me.heroClass=g.ordinal===2?'PRIEST':'WARRIOR';
    await f.log(g.ordinal,[row]);
  }
  await f.save();
  const evidence=await collectEvidence(f.dir,{profile:'warrior-pirate'});
  assert.deepEqual(evidence.games.map(g=>g.ordinal),[1,3]);assert.equal(evidence.excluded[0].ordinal,2);
  assert.ok(evidence.deckCards.some(c=>c.name==='Patches the Pirate'));
  await assert.rejects(collectEvidence(f.dir,{profile:'../warlock'}),/标识无效/);
});

test('summary uses settled matching games and records actual reference lines, ignoring retried decisions and private strings',async t=>{
  const f=await fixture(t);
  f.status.results.push({...f.result(3),result:'Unknown'}, {...f.result(4),deck:'priest-egg'}, f.result(5),
    {...f.result(6),gameNumber:2});
  await Promise.all([f.save(),f.log(6,[f.row(2)])]);
  const evidence=await collectEvidence(f.dir);
  assert.deepEqual(evidence.games.map(g=>[g.ordinal,g.decisions,g.positions[0].ref]),[[1,1,'G1/T1/L1'],[2,1,'G2/T1/L1']]);
  assert.deepEqual(evidence.excluded.map(x=>x.reason),['尚无胜负或平局结算','缺少匹配的暗牧套牌标识','缺少决策文件','重复的同一场对局']);
  assert.match(JSON.stringify(evidence),/Shadowcloth Needle/);
  assert.doesNotMatch(JSON.stringify(evidence),/untrusted/);
});

test('legacy confirmation checks opening hand and shadow power and never overrides another deck or class',async t=>{
  const f=await fixture(t); delete f.status.deck; await f.save();
  await assert.rejects(()=>collectEvidence(f.dir),/可用 0 场/);
  assert.equal((await collectEvidence(f.dir,{legacyDeck:true})).games.length,2);
  const row=f.row(2); row.state.me.board=[]; await f.log(2,[row]);
  await assert.rejects(()=>collectEvidence(f.dir,{legacyDeck:true}),/开局手牌或暗影/);
  f.status.deck='priest-egg'; f.status.results[0].deck='priest-shadow'; await f.save();
  await assert.rejects(()=>collectEvidence(f.dir,{legacyDeck:true}),/可用 0 场/);
});

test('review distinguishes a coin in hand from current candidates and shows silenced auras and actual hero power cost',async t=>{
  const f=await fixture(t);
  const row=f.row(1);
  row.state.me.hand.push({entityId:31,cardId:'GAME_005',COST:0});
  row.state.me.board.push({entityId:32,cardId:'TOY_381',SILENCED:1,CARDTYPE:'MINION'});
  await f.log(1,[row]);
  const position=(await collectEvidence(f.dir)).games[0].positions[0];
  assert.ok(position.hand.some(([name,cost])=>name==='The Coin' && cost===0));
  assert.deepEqual(position.candidates,['own hand Shadowcloth Needle']);
  assert.ok(position.own.some(c=>c.card==='Papercraft Angel' && c.silenced===true));
  assert.ok(position.own.some(c=>c.card==='Mind Spike' && c.powerCost===2));
});

test('preview and application share one validated Codex proposal, preserving the original, citations and idempotence',async t=>{
  const f=await fixture(t);
  let calls=0;
  const opts={...f,propose:async()=>{calls++; return proposal}};
  const preview=await reviewBatch(f.dir,opts);
  assert.equal(preview.applied,false);
  assert.equal(await readFile(f.strategyPath,'utf8'),f.original);
  const applied=await reviewBatch(f.dir,{...opts,apply:true});
  assert.equal(applied.applied,true);
  assert.deepEqual(JSON.parse(await readFile(applied.report,'utf8')).previousStrategy,f.original);
  const guide=await readFile(f.strategyPath,'utf8');
  assert.ok(guide.startsWith(f.original));
  assert.ok(guide.includes(proposal.skills[0].instruction));
  assert.equal((await reviewBatch(f.dir,{...opts,apply:true})).alreadyApplied,true);
  assert.equal(await readFile(f.strategyPath,'utf8'),guide);
  assert.equal(calls,1);
});

test('invalid evidence references, provider failure, and changes made during generation preserve the active guide',async t=>{
  const f=await fixture(t);
  const bad={skills:[{...proposal.skills[0],refs:['G1/T4/L9']}]};
  await assert.rejects(()=>reviewBatch(f.dir,{...f,apply:true,propose:async()=>bad}),/决策引用/);
  await assert.rejects(()=>reviewBatch(f.dir,{...f,apply:true,propose:async()=>{throw Error('offline')}}),/offline/);
  assert.equal(await readFile(f.strategyPath,'utf8'),f.original);
  const edit=f.original+'人工评注\n';
  await assert.rejects(()=>reviewBatch(f.dir,{...f,apply:true,propose:async()=>{await writeFile(f.strategyPath,edit); return proposal}}),/已被修改/);
  assert.equal(await readFile(f.strategyPath,'utf8'),edit);
});
