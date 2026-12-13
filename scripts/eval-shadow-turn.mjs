// Compare the same local Qwen with and without the shadow-priest route hints.
// Archive input must be a completed batch. This script never starts a game.
import {readFile,writeFile,readdir} from 'node:fs/promises';
import {join,basename} from 'node:path';
import {prepare,resolve,askJev} from '../src/choose.mjs';
import {constrainActions} from '../src/policy.mjs';
import {loadDeck} from '../src/deck.mjs';
import {createParser,publicState,candidates} from '../src/power.mjs';
import {isDeepStrictEqual} from 'node:util';

const [archive,output,...flags]=process.argv.slice(2);
if(!archive||!output)throw Error('Usage: node scripts/eval-shadow-turn.mjs <closed batch> <output.json> [--qwen]');
const query=flags.includes('--qwen');
if(query){
  process.env.LLM_BASE_URL='http://127.0.0.1:11435/v1';
  process.env.LLM_API_KEY='';
}
const status=JSON.parse(await readFile(join(archive,'status.json'),'utf8'));
if(status.phase!=='stopped'||!status.finishedAt)throw Error('Only closed batches can be evaluated');
const deck=loadDeck('priest-shadow');
const cards=Object.fromEntries(JSON.parse(await readFile(new URL('../data/cards.enUS.json',import.meta.url),'utf8')).map(c=>[c.id,c]));
// Older decision rows did not record damage protection. Restore only from an
// exact match to the archived public position and the complete legal menu.
function restoreProtection(rows,log){
  const groups=Map.groupBy(rows.filter(r=>r.state.optionsId!=null&&!r.state.choice),r=>r.state.optionsId);
  const parser=createParser();
  for(const chunk of log.split(/(?=^D [^\n]+? GameState\.DebugPrintOptions\(\) - id=\d+)/m)){
    const lines=chunk.split(/\r?\n/);
    let end=0;
    while(end<lines.length&&lines[end].includes('GameState.DebugPrintOptions()'))end++;
    if(end){
      parser.feed(lines.slice(0,end).join('\n'));
      const parsed=parser.result();
      for(const r of groups.get(parsed.options?.id)??[]){
        const s=publicState(parsed,r.state.me.playerId,cards);
        const opponent={...s.opponent};
        delete opponent.uncertainDamageEffects;
        const canonical=v=>JSON.parse(JSON.stringify(v));
        if(s.turn===r.state.turn&&s.step===r.state.step&&s.status===r.state.status&&
          isDeepStrictEqual(canonical(s.me),r.state.me)&&isDeepStrictEqual(canonical(opponent),r.state.opponent)&&
          isDeepStrictEqual(canonical(candidates(parsed,s)),r.actions))
          r.protection=s.opponent.uncertainDamageEffects;
      }
    }
    if(end<lines.length)parser.feed(lines.slice(end).join('\n'));
  }
}
const files=(await readdir(archive)).filter(f=>/^game-\d+-decisions\.jsonl$/.test(f)).sort();
const rows=[];
for(const f of files){
  const raw=(await readFile(join(archive,f),'utf8')).trim().split(/\r?\n/).filter(Boolean);
  const game=[];
  for(const [index,line] of raw.entries()){
    const r=JSON.parse(line);
    if(!r.state||!Array.isArray(r.rawOptions))throw Error('Missing original candidates in '+f);
    game.push({id:f.slice(0,9)+'/'+(index+1),state:r.state,actions:r.rawOptions,actual:r.action.id});
  }
  const log=await readFile(join(archive,f.replace('-decisions.jsonl','-Power.log')),'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e});
  if(log)restoreProtection(game,log);
  rows.push(...game);
}

// Independent answer keys use only printed damage and mana. The opponent has no
// hidden hand or special effects in these constructed positions. Multiple valid
// first moves receive credit. Vary seat-independent IDs and candidate ordering.
function tacticalCases(){
  const result=[];
  for(let i=0;i<12;i++){
    const hero=(id,name,hp,armor=0)=>({entityId:id,CARDTYPE:'HERO',name,HEALTH:hp,ARMOR:armor});
    const mine=hero(13,'Anduin',4+i%3),race=i%2===0;
    const foe=hero(27,'Garrosh',race?2:11,i%4===3?2:0);
    const power={entityId:31,CARDTYPE:'HERO_POWER',name:'Mind Spike',cardId:'EX1_625t',COST:2,text:'Deal $2 damage.'};
    const big={entityId:48,name:'Threat',CARDTYPE:'MINION',HEALTH:1+i%2,ATK:mine.HEALTH};
    const small={entityId:57,name:'Scout',CARDTYPE:'MINION',HEALTH:1,ATK:1};
    const state={turn:7,me:{heroClass:'PRIEST',mana:2,maxMana:2,board:[mine,power],hand:[],deckCount:20},
      opponent:{heroClass:'WARRIOR',mana:2,board:[foe,...(i%3?[big,small]:[small,big])],handCount:0,deckCount:20,secretCount:0,uncertainDamageEffects:false}};
    const ids=[27,48,57];
    ids.push(...ids.splice(0,i%3));
    const actions=ids.map((targetId,j)=>({id:'o1t'+j,type:'POWER',entityId:31,targetId}));
    actions.unshift({id:'o0',type:'END_TURN'});
    result.push({id:'tactic-'+i,state,actions,correct:actions.filter(a=>a.targetId===(race?27:48)).map(a=>a.id),kind:race?'lethal':'survival'});
  }
  for(let i=0;i<6;i++){
    const state=structuredClone(result[i].state);
    state.me.mana=state.me.maxMana=cards.SW_446.cost+cards.DS1_233.cost+2;
    state.opponent.board=[{...state.opponent.board[0],HEALTH:9-i%3,ARMOR:i%3}];
    const buff={entityId:71,CARDTYPE:'MINION',name:'Voidtouched Attendant',cardId:'SW_446',
      COST:cards.SW_446.cost,ATK:cards.SW_446.attack,HEALTH:cards.SW_446.health,text:cards.SW_446.text};
    const burn={entityId:73,CARDTYPE:'SPELL',name:'Mind Blast',cardId:'DS1_233',COST:2,text:'Deal $5 damage to the enemy hero.'};
    state.me.hand=i%2?[buff,burn]:[burn,buff];
    const opts=[{entityId:71},{entityId:73},{entityId:31,targetId:27}];
    opts.push(...opts.splice(0,i%3));
    if(i>=3)opts.reverse();
    const actions=opts.map((a,j)=>({...a,type:'POWER',id:'o'+(j+1)}));
    actions.unshift({id:'o0',type:'END_TURN'});
    result.push({id:'order-'+i,state,actions,correct:[actions.find(a=>a.entityId===71).id],kind:'lethal-order'});
  }
  return result;
}

async function decision(row,arm){
  const start=performance.now();
  const state=arm==='B'&&row.protection!==undefined?
    {...row.state,opponent:{...row.state.opponent,uncertainDamageEffects:row.protection}}:row.state;
  const full=constrainActions(state,row.actions);
  const p=prepare(state,full,{shadowRanking:arm==='B',directRules:arm==='B'});
  const recommended=p.decisionPolicy.shadowTurns?.[0]?.first??null;
  const fixed=p.lethal??p.forced;
  const candidates=fixed?[fixed.action.id]:Object.keys(p.crit).map(id=>resolve(p,id).action.id);
  const entry={recommended,rule:fixed?.source??null,candidates:[...new Set(candidates)],ms:Math.round(performance.now()-start)};
  if(!query)return entry;
  entry.modelCalls=fixed||Object.keys(p.crit??{}).length===1?0:1;
  try{
    const response=fixed?null:await askJev(state,p,deck.strategy,{provider:'ollama',model:'qwen3.5:4b',timeoutMs:5000});
    const answer=fixed?.action??resolve(p,response.answers.move.choice).action;
    if(!full.some(a=>a.id===answer.id))throw Error('Illegal action');
    entry.action=answer.id;
    if(row.correct)entry.correct=row.correct.includes(answer.id);
  }catch(e){entry.error=e.name+': '+e.message}
  entry.ms=Math.round(performance.now()-start);
  return entry;
}
const report={batch:basename(archive),query,archiveRows:rows.length,matchedProtection:rows.filter(r=>r.protection!==undefined).length,decisions:[]};
for(const [i,row] of [...rows,...tacticalCases()].entries()){
  const result={id:row.id,kind:row.kind??'archive',actual:row.actual,correct:row.correct,restoredUncertainty:row.protection};
  for(const arm of i%2?['B','A']:['A','B'])result[arm]=await decision(row,arm);
  report.decisions.push(result);
}
await writeFile(output,JSON.stringify(report,null,2)+'\n');
for(const kind of ['archive','lethal','survival','lethal-order']){
  const group=report.decisions.filter(r=>r.kind===kind);
  console.log(kind,JSON.stringify({n:group.length,advised:group.filter(r=>r.B.recommended).length,
    ...Object.fromEntries(['A','B'].map(arm=>[arm,{correct:query&&kind!=='archive'?group.filter(r=>r[arm].correct).length:null,
      validIn5s:query?group.filter(r=>r[arm].action&&r[arm].ms<=5000).length:null,maxMs:Math.max(0,...group.map(r=>r[arm].ms))}]))}));
}
