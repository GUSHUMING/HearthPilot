import {createHash} from 'node:crypto';
import {readFile, open, realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {deckProfiles} from '../src/game-decks.mjs';

export const reviewDeck = 'priest-shadow';
const validResults = new Set(['Win', 'Loss', 'Tie']);
const heroClasses = new Set('DEATHKNIGHT DEMONHUNTER DRUID HUNTER MAGE PALADIN PRIEST ROGUE SHAMAN WARLOCK WARRIOR'.split(' '));
export const digest = value => createHash('sha256').update(value).digest('hex');
const numbers = value => Number.isSafeInteger(value) ? value : null;
const knownClass = value => heroClasses.has(value) ? value : 'UNKNOWN';
const list = value => Array.isArray(value) ? value : [];
const data = async url => JSON.parse(await readFile(new URL(url, import.meta.url), 'utf8'));

async function archiveFile(dir,name) {
  const expected=join(dir,name);
  if (await realpath(expected)!==expected) throw Error('归档文件指向了其他路径');
  return expected;
}

// Only names from the shipped card database enter Codex input. The raw log also
// contains player identifiers, arbitrary strings and model output.
function position(row, ordinal, line, cards) {
  const {state, action} = row;
  const me = state.me, them = state.opponent;
  const name = card => cards.get(card?.cardId) ?? '?';
  const entities = new Map();
  for (const [side, group] of [['own hand', me.hand], ['own', me.board], ['enemy', them.board], ['offered', state.choice?.entities]]) {
    for (const c of list(group)) entities.set(c.entityId, side + ' ' + name(c));
  }
  const entity = id => entities.get(id) ?? '?';
  function describe(a) {
    if (a.type === 'END_TURN') return 'END_TURN';
    if (a.type === 'MULLIGAN') return 'replace [' + list(a.replace).map(entity).join(', ') + ']';
    if (a.type === 'POWER') return entity(a.entityId) + (a.targetId ? ' -> ' + entity(a.targetId) : '');
    return 'special choice';
  }
  function board(side) {
    return list(side.board).slice(0,12).map(c => ({
      card:name(c), attack:numbers(c.ATK), health:c.HEALTH != null ? numbers(c.HEALTH-(c.DAMAGE??0)) : null,
      ...(c.ARMOR ? {armor:numbers(c.ARMOR)} : {}), ...(c.TAUNT ? {taunt:true} : {}),
      ...(c.DIVINE_SHIELD ? {divineShield:true} : {}), ...(c.IMMUNE ? {immune:true} : {}),
      ...(c.SILENCED ? {silenced:true} : {}), ...(c.EXHAUSTED ? {exhausted:true} : {}),
      ...(c.CARDTYPE==='HERO_POWER' ? {powerCost:numbers(c.COST??c.baseCost)} : {}),
    }));
  }
  return {
    ref:'G'+ordinal+'/T'+state.turn+'/L'+line, mana:numbers(me.mana),
    hand:list(me.hand).slice(0,12).map(c => [name(c), numbers(c.COST??c.baseCost)]),
    own:board(me), enemy:board(them), chosen:describe(action),
    candidates:[...new Set(list(row.options).map(describe))].slice(0,30),
    source:row.model ? 'model' : 'controller',
  };
}

async function gameEvidence(dir, result, options) {
  const {ordinal} = result;
  const stem='game-'+String(ordinal).padStart(4,'0');
  const since=Date.parse(result.since), until=Date.parse(result.finishedAt);
  if (!Number.isFinite(since) || !Number.isFinite(until) || since>until) throw Error('结算时间无效');
  const batchDeck=options.deck==='random'?null:options.deck;
  const declared=result.deck??batchDeck;
  const profile=deckProfiles.get(options.profile);
  if([result.deck,batchDeck].some(d=>d!=null&&d!==options.profile)||(!declared&&!options.legacyDeck))
    throw Error('缺少匹配的'+profile.name+'套牌标识');
  const file = await open(await archiveFile(dir,stem+'-decisions.jsonl'),'r');
  const seen = new Set(), games = new Set(), rows = [];
  let line = 0, shadowPower = false, opening = false, opponent = 'UNKNOWN', firstTime;
  try {
    if ((await file.stat()).size > 96*1024*1024) throw Error('决策文件超过单局上限');
    const lines = createInterface({input:file.createReadStream({autoClose:false}), crlfDelay:Infinity});
    for await (const text of lines) {
      line++;
      if (!text.trim()) continue;
      let row;
      try { row=JSON.parse(text) } catch { throw Error('第 '+line+' 行决策格式错误') }
      const state=row?.state, time=Date.parse(row?.createdAt);
      if (!Number.isFinite(time) || time<since || time>until) throw Error('决策时间与结算不符');
      if (!state?.me || !state.opponent || !row.action || !Number.isSafeInteger(state.turn)) throw Error('决策缺少局面或动作');
      if (state.me.heroClass!==profile.hero) throw Error('发现其他职业的决策');
      if (row.deck && row.deck!==options.profile) throw Error('发现其他套牌的决策');
      if (state.gameNumber!=null) games.add(state.gameNumber);
      if (games.size>1 || (result.gameNumber!=null && state.gameNumber!=null && result.gameNumber!==state.gameNumber)) throw Error('局号不一致');
      const choices=list(state.me.hand).map(c=>c.cardId).filter(id=>id!=='GAME_005' && !/_COIN\d*$/i.test(id));
      if (state.turn<=2 && choices.length>=3 && choices.every(id=>options.list.has(id))) opening=true;
      if (state.turn<=2 && list(state.me.board).some(c=>c.cardId==='EX1_625t')) shadowPower=true;
      opponent=knownClass(state.opponent.heroClass);
      const pos=position(row,ordinal,line,options.cards);
      const key=state.decisionFingerprint ? JSON.stringify([state.turn,state.decisionFingerprint,pos.chosen]) : null;
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      firstTime??=time;
      rows.push(pos);
    }
  } finally { await file.close() }
  if (!rows.length) throw Error('没有决策记录');
  if (!declared && (!opening || !shadowPower)) throw Error('旧批次开局手牌或暗影英雄技能无法核对');
  return {ordinal, result:result.result, opponent, rows, id:digest(JSON.stringify([firstTime,[...games]]))};
}

export async function collectEvidence(dir, {legacyDeck=false,profile=reviewDeck}={}) {
  if(!deckProfiles.has(profile)||(legacyDeck&&profile!==reviewDeck))throw Error('套牌标识无效');
  dir=await realpath(dir);
  const [status, cardRows, deck] = await Promise.all([
    archiveFile(dir,'status.json').then(p=>readFile(p,'utf8')).then(s=>{
      try { return JSON.parse(s.replace(/^\uFEFF/,'')) } catch { throw Error('批次结算文件格式无效') }
    }),
    data('../data/cards.enUS.json'), data('../decks/'+profile+'/list.json'),
  ]);
  if (!Array.isArray(status.results) || status.results.length>100) throw Error('需要 1–100 局的天梯批次结算文件');
  const cards=new Map(cardRows.map(c=>[c.id,c.name])), deckList=new Set(Object.keys(deck.cards));
  const games=[], excluded=[], ids=new Set();
  const ordinalCounts=new Map();
  for (const result of status.results) ordinalCounts.set(result?.ordinal, (ordinalCounts.get(result?.ordinal)??0)+1);
  for (const result of status.results) {
    const ordinal=numbers(result?.ordinal);
    try {
      if (!ordinal || ordinal<1 || ordinal>100 || ordinalCounts.get(ordinal)>1) throw Error('局序号无效或重复');
      if (result.interrupted) throw Error('控制器中断，对局仅用于稳定性统计');
      if (!validResults.has(result.result)) throw Error('尚无胜负或平局结算');
      const game=await gameEvidence(dir,result,{cards,list:deckList,deck:status.deck,legacyDeck,profile});
      if (ids.has(game.id)) throw Error('重复的同一场对局');
      ids.add(game.id); games.push(game);
    } catch (e) {
      if (e.code && e.code!=='ENOENT') throw e;
      excluded.push({ordinal,reason:e.code==='ENOENT'?'缺少决策文件':e.message});
    }
  }
  if (games.length<2) throw Error('至少需要两场独立、同套牌且已结算的对局。找到 '+status.results.length+' 场，可用 '+games.length+' 场。'+excluded.map(x=>'第 '+(x.ordinal??'?')+' 局 '+x.reason).join('；'));
  const perGame=Math.min(48,Math.floor(120/games.length));
  const sampled=games.map(({rows,...game})=>{
    const count=Math.min(perGame,rows.length);
    const positions=Array.from({length:count},(_,i)=>rows[count===1?Math.floor(rows.length/2):Math.round(i*(rows.length-1)/(count-1))]);
    return {...game,decisions:rows.length,positions};
  });
  const deckCards=cardRows.filter(c=>deckList.has(c.id)).map(c=>({name:c.name,school:c.spellSchool,text:c.text}));
  return {profile,games:sampled,excluded,deckCards};
}
