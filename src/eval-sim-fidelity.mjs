// How often does sim.mjs predict what the game then did? Replays every archived game
// (runtime/ranked-*/game-NNNN-Power.log): at each of our own root PLAY/ATTACK blocks the board
// before it goes through fromState/moves/apply, and the prediction is compared with the real
// board at the next options packet -- the same moment the bridge compares signatures.
// Reads archives only; plays nothing. Also tallies the opponents met, by class.
//
// Two independent replay checks live beside the archive scan (both opt-in, the default command
// above is unchanged):
//
//   node src/eval-sim-fidelity.mjs --replay <Power.log | runtime/ranked-* dir> [--out dir]
//        [--runs N] [--plain] [--json] [--no-write]
//     Replays one recorded game (or every game-*-Power.log of an archive directory) and compares
//     the simulated state after each own PLAY/ATTACK with the state at the next options packet,
//     step by step. The differences are grouped by mechanism (damage_or_healing, attack_change,
//     body_lifecycle, hand_change, mana, ...) so a fidelity bug names the rule it is in.
//
//   node src/eval-sim-fidelity.mjs --replay <decisions.jsonl> [same flags]
//     The runtime decision replay of one game (game-NNNN-decisions.jsonl): every recorded decision
//     is applied to the recorded public state and compared with the next recorded state when the
//     next decision is still ours in the same turn (no opponent interleaving). Opponent hidden
//     information is listed, never simulated.
//
// Both write report.json + report.md (machine-readable + human) under
// runtime/wild-upgrade/lineE/replay-<stamp>/ unless --out/--json/--no-write says otherwise.
import {readFile,writeFile,mkdir,readdir,stat} from 'node:fs/promises';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {createParser,publicState,candidates} from './power.mjs';
import {fromState,moves,apply,cardModel,signature,followed,hpOf} from './sim.mjs';
import {simVersion} from './sim-version.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const relPath=f=>{const r=relative(root,resolve(f));return !r||r.startsWith('..')||isAbsolute(r)?f:r.replaceAll('\\','/')};
const sha256=s=>createHash('sha256').update(s).digest('hex');
// --plain measures the simulator the live planner uses; the default adds sim.mjs's `full` models.
const plainOf=argv=>argv.includes('--plain');

// Bodies are matched by entity id first, then by statline: the sim's own tokens carry negative
// ids, and a minion summoned by its discard is a new entity in the game while the sim keeps the
// hand card's id. `renamed` reports the second case -- the board is right, the bridge's signature is not.
const FIELDS=['atk','hp','armor','ds','taunt','dormant','frozen'];
export function diff(pred,real){
  const out=[];let renamed=false;
  for(const side of ['me','opp']){
    const left=new Map(real[side].map(b=>[b.id,b])),loose=[];
    for(const b of pred[side]){
      const r=left.get(b.id);
      if(!r){loose.push(b);continue}
      left.delete(b.id);
      if(b.type==='HERO'){if(hpOf(b)!==hpOf(r))out.push(`${side}:hero health`);if(b.atk!==r.atk)out.push(`${side}:hero atk`);continue}
      for(const f of FIELDS)if(b[f]!==r[f])out.push(`${side}:minion ${f}`);
    }
    for(const b of loose){
      // A body the sim placed under its own token (-1, ...) or under the hand card's id is matched
      // to a real body by statline: the board is right, the bridge's signature is not (`renamed`).
      // Only a statline no real body shares is reported as a missing/extra body.
      const r=[...left.values()].find(r=>r.type===b.type&&FIELDS.every(f=>r[f]===b[f]));
      if(r){left.delete(r.id);renamed=true}else out.push(`${side}:${b.id<0?'token':b.type==='HERO'?'hero':'minion'} predicted, not there`);
    }
    for(const r of left.values())out.push(`${side}:${r.type==='HERO'?'hero':'minion'} there, not predicted`);
  }
  const ph=new Set(pred.hand.map(c=>c.id)),rh=new Set(real.hand.map(c=>c.id));
  if([...ph].some(id=>!rh.has(id)))out.push('hand:card predicted, gone');
  if([...rh].some(id=>!ph.has(id)))out.push('hand:card gained');
  if(pred.mana!==real.mana)out.push('mana');
  const w=x=>x?`${x.atk}/${x.durability}`:'';
  if(w(pred.weapon)!==w(real.weapon))out.push('weapon');
  return {miss:[...new Set(out)],renamed};
}

// A diff string names the mechanism it belongs to, so a mismatch report says which simulator rule
// is wrong instead of only which body moved. Unknown/inexact steps still classify (they show up in
// actions[].diffs) but only exact claims are counted as mismatches.
export const MECHANISMS=['damage_or_healing','attack_change','body_lifecycle','hand_change','mana','weapon','armor','divine_shield','taunt','dormant','freeze','other'];
export function classifyDiff(raw){
  let mechanism='other';
  if(raw==='mana')mechanism='mana';
  else if(raw==='weapon')mechanism='weapon';
  else if(raw.startsWith('hand:'))mechanism='hand_change';
  else if(/predicted, not there|there, not predicted/.test(raw))mechanism='body_lifecycle';
  else if(/:minion armor$/.test(raw))mechanism='armor';
  else if(/:minion hp$|:hero health$/.test(raw))mechanism='damage_or_healing';
  else if(/:(?:minion|hero) atk$/.test(raw))mechanism='attack_change';
  else if(/:minion ds$/.test(raw))mechanism='divine_shield';
  else if(/:minion taunt$/.test(raw))mechanism='taunt';
  else if(/:minion dormant$/.test(raw))mechanism='dormant';
  else if(/:minion frozen$/.test(raw))mechanism='freeze';
  const m=raw.match(/^(me|opp|hand):(.+)$/);
  const side=m?m[1]:'global';
  let field=raw;
  if(m)field=mechanism==='body_lifecycle'||mechanism==='hand_change'?m[2].split(' ')[0]:m[2];
  return {raw,mechanism,side,field};
}

let cardCache=null;
export async function cardDb(){
  if(!cardCache)cardCache=Object.fromEntries(JSON.parse(await readFile(join(root,'data/cards.enUS.json'),'utf8')).map(c=>[c.id,c]));
  return cardCache;
}

// Shared report skeleton for both replay modes. Mode 'replay' (Power.log) and 'replay-decisions'
// (runtime decision replay) fill the same fields so one markdown renderer and one stability hash
// cover both; anything a source cannot know stays null/0 and is named in unknown[].
function emptyReport({mode,source,plain}){
  return {schema:1,mode,generatedAt:new Date().toISOString(),
    source:{path:source?relPath(source):null,sha256:null,bytes:0,lines:0,complete:false,games:0},
    config:{plain,full:!plain},
    freeze:{simVersion:simVersion(),sourceSha256:null,gameSeeds:[],deterministic:true,plain},
    summary:{games:0,ownActions:0,opponentActions:0,covered:0,exactClaimed:0,matched:0,mismatched:0,
      inexact:0,inexactWithDiff:0,noAfter:0,uncovered:0,skipped:0,agreementRate:null,coverageRate:null,
      mechanisms:{},inexactMechanisms:{},uncoveredReasons:{},skippedReasons:{}},
    games:[],actions:[],
    opponent:{actions:0,plays:[],kinds:[],simulated:false,hiddenHand:true,
      reason:'对手手牌不可见，只记录公开打出的牌；不模拟对手动作'},
    unknown:[],
    stability:null};
}

const bump=(o,k,n=1)=>{o[k]=(o[k]??0)+n};

function describeOpponent(report,cards){
  const byKey=new Map();
  for(const p of report.opponent.plays){
    const c=cards[p.cardId]??{};
    const key=`${p.entityId??'?'}:${p.cardId??''}`;
    const row=byKey.get(key)??{cardId:p.cardId??null,name:c.name??p.name??p.cardId??'?',count:0};
    row.count++;byKey.set(key,row);
  }
  report.opponent.kinds=[...byKey.values()].sort((a,b)=>b.count-a.count||String(a.cardId).localeCompare(String(b.cardId)));
}

function finish(report,text,{extraUnknown=[]}={}){
  report.source.sha256=sha256(text);
  report.source.bytes=Buffer.byteLength(text);
  report.source.lines=text.split(/\r?\n/).length;
  report.source.games=report.games.length;
  report.freeze.sourceSha256=report.source.sha256;
  const s=report.summary,closed=new Set(['matched','mismatch','inexact-agreed','inexact-diff']);
  s.games=report.games.length;
  s.ownActions=report.actions.length;
  s.opponentActions=report.opponent.actions??0;
  s.covered=report.actions.filter(a=>a.status!=='uncovered').length;
  s.noAfter=report.actions.filter(a=>a.status==='no-after').length;
  s.uncovered=report.actions.filter(a=>a.status==='uncovered').length;
  s.skipped=report.skipped?.length??0;
  s.skippedReasons={};
  for(const sk of report.skipped??[])bump(s.skippedReasons,sk.reason);
  const claims=report.actions.filter(a=>a.exact===true&&closed.has(a.status));
  s.exactClaimed=claims.length;
  s.matched=report.actions.filter(a=>a.status==='matched').length;
  s.mismatched=report.actions.filter(a=>a.status==='mismatch').length;
  s.inexact=report.actions.filter(a=>a.status==='inexact-agreed'||a.status==='inexact-diff').length;
  s.inexactWithDiff=report.actions.filter(a=>a.status==='inexact-diff').length;
  s.agreementRate=claims.length?s.matched/claims.length:null;
  s.coverageRate=s.ownActions?s.covered/s.ownActions:null;
  s.mechanisms={};s.inexactMechanisms={};s.uncoveredReasons={};
  for(const a of report.actions){
    if(a.status==='mismatch')for(const d of a.diffs)bump(s.mechanisms,d.mechanism);
    if(a.status==='inexact-diff')for(const d of a.diffs)bump(s.inexactMechanisms,d.mechanism);
    if(a.uncoveredReason)bump(s.uncoveredReasons,a.uncoveredReason);
  }
  // Per-game counters, read off the actions (keeps one source of truth).
  for(const g of report.games){
    const mine=report.actions.filter(a=>a.game===g.game);
    g.ownActions=mine.length;
    g.matched=mine.filter(a=>a.status==='matched').length;
    g.mismatched=mine.filter(a=>a.status==='mismatch').length;
    g.uncovered=mine.filter(a=>a.status==='uncovered').length;
    g.noAfter=mine.filter(a=>a.status==='no-after').length;
  }
  report.freeze.gameSeeds=[...new Set(report.freeze.gameSeeds.filter(s=>Number.isFinite(s)))];
  report.opponent.actions=report.opponent.actions??0;
  describeOpponent(report,cardDbSync());
  const unknown=[];
  if(!report.source.complete)unknown.push('archive_truncated');
  if(report.opponent.actions>0||report.opponent.plays.length)unknown.push('opponent_actions_not_simulated','hidden_information_opponent_hand');
  if(!report.freeze.gameSeeds.length)unknown.push('game_seed_missing');
  if(!s.ownActions)unknown.push('no_own_actions_observed');
  if(s.inexact>0)unknown.push('inexact_steps_only_best_guess');
  unknown.push('random_effect_distribution_unchecked');
  for(const u of extraUnknown)if(!unknown.includes(u))unknown.push(u);
  report.unknown=unknown;
}

// The card database is async, but finish() needs names only for opponent plays; the replay
// functions receive the caller's cards map instead of re-reading data/*.json.
let cardsForNames={};
const cardDbSync=()=>cardsForNames;

// ---------------------------------------------------------------------------------------------
// Power.log replay: one recorded game (or a whole archive directory, concatenated with newlines)
// replayed action by action. The comparison point is the next GameState.DebugPrintOptions() - id=
// packet, exactly the moment the live bridge would compare signatures.
export function replayText(text,{cards={},plain=false,source=null}={}){
  cardsForNames=cards;
  const report=emptyReport({mode:'replay',source,plain});
  const p=createParser();
  let depth=0,gameIndex=0,pending=null,current=null;
  report.source.complete=text.includes('GameState.DebugPrintPower() - CREATE_GAME');
  const newGame=()=>{
    gameIndex++;
    current={game:gameIndex,turn:0,winner:null,gameSeed:null,publicPlays:[],opponentActions:0,ownActions:0};
    report.games.push(current);
  };
  const finalizeGame=parsed=>{
    if(!current)return;
    const me=parsed.localPlayer;
    if([1,2].includes(me)){
      try{
        const state=publicState(parsed,me,cards);
        current.turn=state.turn;
        current.winner=state.me.playstate==='WON'?'won':['LOST','CONCEDED'].includes(state.me.playstate)?'lost':null;
        current.publicPlays=(state.opponent.publicPlays??[]).map(x=>({entityId:x.entityId,cardId:x.cardId,name:x.name}));
        for(const x of current.publicPlays)report.opponent.plays.push({...x,game:current.game});
      }catch{}
    }
    const seed=Number(parsed.game?.tags?.GAME_SEED);
    if(Number.isFinite(seed)&&seed)current.gameSeed=seed;
    if(current.gameSeed)report.freeze.gameSeeds.push(current.gameSeed);
  };
  const close=(parsed,status=null)=>{
    const a=pending;pending=null;
    if(!a)return;
    const act=a.action;
    if(status){act.status=status;act.actual=null;act.diffs=[];return}
    const real=fromState(publicState(parsed,a.me,cards),[]);
    const {miss,renamed}=diff(a.r.s,real);
    act.actual=signature(real);
    act.renamed=renamed;
    act.diffs=miss.map(classifyDiff);
    act.status=a.r.exact?(miss.length?'mismatch':'matched'):(miss.length?'inexact-diff':'inexact-agreed');
    if(!a.r.exact)act.note=a.r.note;
  };
  for(const line of text.split(/\r?\n/)){
    if(pending&&line.includes('GameState.DebugPrintOptions() - id='))close(p.result());
    const s=line.match(/GameState\.DebugPrintPower\(\) -\s*(.*)/)?.[1];
    if(s==='CREATE_GAME'){
      if(current){finalizeGame(p.result());close(p.result(),'no-after')} // pending game ended without a next options packet
      depth=0;newGame();
    }else if(s==='BLOCK_END')depth=Math.max(0,depth-1);
    else if(s?.startsWith('BLOCK_START')){
      const m=depth++===0&&s.match(/^BLOCK_START BlockType=(PLAY|ATTACK) Entity=\[.*?\bid=(\d+)\b/);
      if(m){
        const parsed=p.result(),me=parsed.localPlayer,e=parsed.entities.get(Number(m[2]));
        if(pending)close(parsed);
        if(Number(e?.tags.CONTROLLER)!==me){if(current)current.opponentActions++;report.opponent.actions++}
        else{
          try{
            const state=publicState(parsed,me,cards),actions=candidates(parsed,state),s0=fromState(state,actions,{full:!plain});
            const targetId=Number(s.match(/\bTarget=\[.*?\bid=(\d+)\b/)?.[1]??0)||null;
            const kind=m[1]==='ATTACK'?'attack':e.tags.CARDTYPE==='HERO_POWER'?'power':!plain&&e.tags.CARDTYPE==='LOCATION'&&e.tags.ZONE==='PLAY'?'use':'play';
            const same=moves(s0).filter(x=>x.kind===kind&&x.id===e.id);
            const move=kind==='attack'||same.some(x=>x.targetId!=null)?same.find(x=>x.targetId===targetId):same[0];
            const labelText=label(s0,move??{kind,id:e.id,targetId},state);
            const action={index:report.actions.length+1,game:gameIndex,turn:state.turn,kind,entityId:e.id,
              cardId:e.cardId||null,label:labelText,before:signature(s0),predicted:null,actual:null,
              status:null,exact:null,diffs:[],renamed:false,note:null,uncoveredReason:null,sourceLine:null};
            if(!move){
              const c=s0.hand.find(c=>c.id===e.id),name=cards[e.cardId]?.name??e.cardId;
              action.status='uncovered';
              action.uncoveredReason=kind==='attack'?'attack not among sim moves':kind==='power'?`hero power ${name}`
                :!c?`${e.tags.CARDTYPE?.toLowerCase()} ${name}`:targetId&&!s0.hand.some(c=>c.id===targetId)?`targeted ${name}`:cardModel(c)?`modelled but not offered: ${name}`:`no model: ${name}`;
            }else{
              const r=apply(s0,move);
              action.predicted=signature(r.s);
              action.exact=r.exact;
              if(!r.exact)action.note=r.note;
              pending={action,r,me,label:labelText};
            }
            report.actions.push(action);
          }catch(e){/* a malformed synthetic/archived line must be visible, not fatal */}
        }
      }
    }
    p.feed(line);
  }
  if(current){finalizeGame(p.result());close(p.result(),'no-after')}
  finish(report,text);
  return report;
}

// ---------------------------------------------------------------------------------------------
// Runtime decision replay: game-NNNN-decisions.jsonl. Each record holds the public state and the
// action the bridge then took; the next record's state is the observed result when the next
// decision is still ours in the same turn. Records with an END_TURN or with opponent interleaving
// are kept in the trajectory (status 'end-turn'/'no-after') but not scored.
export function replayDecisions(text,{cards={},plain=false,source=null,knownSeeds=[]}={}){
  cardsForNames=cards;
  const report=emptyReport({mode:'replay-decisions',source,plain});
  report.skipped=[];
  report.freeze.gameSeeds=[...(knownSeeds??[])];
  const records=[];
  const bad=[];
  text.split(/\r?\n/).forEach((line,i)=>{
    if(!line.trim())return;
    try{records.push(JSON.parse(line))}catch{bad.push(`invalid_record_line_${i+1}`)}
  });
  report.source.complete=records.length>0;
  const games=new Map();
  const gameOf=(state,index)=>{
    const num=state?.gameNumber??1;
    if(!games.has(num)){
      const g={game:games.size+1,gameNumber:num,turn:0,winner:null,gameSeed:null,publicPlays:[],opponentActions:0,ownActions:0};
      games.set(num,g);report.games.push(g);
    }
    void index;
    return games.get(num);
  };
  const opponentSeen=new Set();
  for(let i=0;i<records.length;i++){
    const rec=records[i];
    if(!rec?.state?.me)continue;
    const state=rec.state,game=gameOf(state,i);
    game.turn=state.turn??game.turn;
    for(const p of state.opponent?.publicPlays??[]){
      const key=`${p.entityId??'?'}:${p.cardId??''}`;
      if(opponentSeen.has(key))continue;
      opponentSeen.add(key);
      game.publicPlays.push({entityId:p.entityId,cardId:p.cardId,name:p.name});
      report.opponent.plays.push({entityId:p.entityId,cardId:p.cardId,name:p.name,game:game.game});
    }
    const next=records[i+1];
    if(state.me.playstate==='WON'||['LOST','CONCEDED'].includes(state.me.playstate))
      game.winner=state.me.playstate==='WON'?'won':'lost';
    const action=rec.action;
    if(!action||(!action.id&&!action.type&&action.entityId==null))continue;
    // Only main-action records are replayable: mulligan/choice records have no public board state
    // between them, and a finished game has no next state to compare against.
    if(state.step!=='MAIN_ACTION'||(state.status&&state.status!=='RUNNING')){
      report.skipped.push({index:i+1,game:game.game,turn:state.turn??null,step:state.step??null,status:state.status??null,
        action:action.type??action.id??null,
        reason:state.step!=='MAIN_ACTION'?`non_main_step:${state.step??'?'}`:`game_status:${state.status}`});
      continue;
    }
    const e=findActor(state,action);
    const kind=action.type==='ATTACK'?'attack':e?.CARDTYPE==='HERO_POWER'?'power':!plain&&e?.CARDTYPE==='LOCATION'&&e?.ZONE==='PLAY'?'use':'play';
    const row={index:report.actions.length+1,game:game.game,turn:state.turn,kind,entityId:action.entityId??null,
      cardId:e?.cardId??null,label:label(state,null,state,action,e),before:null,predicted:null,actual:null,
      status:null,exact:null,diffs:[],renamed:false,note:null,uncoveredReason:null};
    report.actions.push(row);
    if(action.type==='END_TURN'){row.status='end-turn';row.note='回合结束不重放（无公开状态可比）';continue}
    const s0=fromState(state,rec.options??rec.rawOptions??[],{full:!plain});
    row.before=signature(s0);
    const same=moves(s0).filter(x=>x.kind===kind&&x.id===action.entityId);
    const move=(action.type==='ATTACK'||action.targetId!=null)?same.find(x=>x.targetId===action.targetId):same[0];
    if(!move){
      const c=s0.hand.find(c=>c.id===action.entityId),name=e?.name??action.entityId;
      row.status='uncovered';
      row.uncoveredReason=kind==='attack'?'attack not among sim moves':kind==='power'?`hero power ${name}`
        :!c?`${e?.CARDTYPE?.toLowerCase()??'action'} ${name}`:action.targetId!=null&&!s0.hand.some(c=>c.id===action.targetId)?`targeted ${name}`:cardModel(c)?`modelled but not offered: ${name}`:`no model: ${name}`;
      continue;
    }
    const r=apply(s0,move);
    row.predicted=signature(r.s);row.exact=r.exact;
    if(!r.exact)row.note=r.note;
    if(!next?.state?.me){row.status='no-after';row.note='记录在此结束，没有下一个观察状态';continue}
    if((next.state.gameNumber??1)!==(state.gameNumber??1)||next.state.turn!==state.turn||next.state.step!=='MAIN_ACTION'){
      row.status='no-after';row.note='下一次决策在别的回合/步骤，中间有对手动作，不能逐状态比对';continue;
    }
    if(next.state.fingerprint&&next.state.fingerprint===state.fingerprint){
      row.status='no-after';row.note='两次决策的公开状态相同（决策未推进），不能比对';continue;
    }
    const real=fromState(next.state,[],{full:!plain});
    const {miss,renamed}=diff(r.s,real);
    row.actual=signature(real);row.renamed=renamed;
    row.diffs=miss.map(classifyDiff);
    row.status=r.exact?(miss.length?'mismatch':'matched'):(miss.length?'inexact-diff':'inexact-agreed');
  }
  for(const seed of knownSeeds??[])if(Number.isFinite(Number(seed)))report.freeze.gameSeeds.push(Number(seed));
  finish(report,text,{extraUnknown:['decisions_replay_only_same_turn_pairs']});
  for(const b of bad)if(!report.unknown.includes(b))report.unknown.push(b);
  return report;
}

function findActor(state,action){
  const board=[...(state.me?.board??[]),...(state.opponent?.board??[])];
  return board.find(b=>b.entityId===action.entityId)??(state.me?.hand??[]).find(c=>c.entityId===action.entityId)??null;
}

// One step in words, read off the position it is taken in. `action` lets the decisions replay name
// an action whose entity is no longer on the board (a played card leaves the board entry alone).
function label(s0,move,state,action=null,actor=null){
  if(action?.type==='END_TURN')return 'end turn';
  if(move?.kind==='attack'){
    const a=s0.me.find(b=>b.id===move.id),t=s0.opp.find(b=>b.id===move.targetId);
    return `attack ${a?.type==='HERO'?'hero':'minion'}>${t?.type==='HERO'?'face':'minion'}`;
  }
  const id=move?.id??action?.entityId;
  const c=[...(state.me?.hand??[]),...(state.me?.board??[])].find(c=>c.entityId===id);
  if(c)return `${move?.kind??(action?.type==='ATTACK'?'attack':'play')} ${c.name??'?'}`;
  return `${move?.kind??(action?.type==='ATTACK'?'attack':'play')} ${actor?.name??`#${id??'?'}`}`;
}

export function trajectoryHash(report){
  return sha256(JSON.stringify({
    mode:report.mode,
    actions:report.actions.map(a=>[a.game,a.turn,a.kind,a.label,a.status,a.exact,a.before,a.predicted,a.actual,a.diffs.map(d=>d.raw)]),
    opponent:report.opponent.kinds,
  }));
}

// Freeze check: the same record replayed twice must produce the same trajectory hash. The report's
// simVersion + sourceSha256 + gameSeed pin down what "the same" means for a later audit.
export function replayStable(text,opts={}, {runs=2}={}){
  const reports=[];
  for(let i=0;i<Math.max(1,runs);i++)reports.push(replayText(text,opts));
  const hashes=reports.map(trajectoryHash);
  const first=reports[0];
  first.stability={runs:Math.max(1,runs),stable:hashes.every(h=>h===hashes[0]),trajectoryHash:hashes[0]};
  return first;
}

export function replayDecisionsStable(text,opts={}, {runs=2}={}){
  const reports=[];
  for(let i=0;i<Math.max(1,runs);i++)reports.push(replayDecisions(text,opts));
  const hashes=reports.map(trajectoryHash);
  const first=reports[0];
  first.stability={runs:Math.max(1,runs),stable:hashes.every(h=>h===hashes[0]),trajectoryHash:hashes[0]};
  return first;
}

const pct=(a,b)=>b?`${(100*a/b).toFixed(1)}%`:'-';

export function summaryMarkdown(report){
  const s=report.summary,f=report.freeze;
  const L=[];
  L.push(`# 回放保真度（逐状态比对）`);
  L.push('');
  L.push(`- 模式: ${report.mode}${report.mode==='replay'?'（Power.log 回放）':'（runtime 决策回放）'}`);
  L.push(`- 来源: ${report.source.path??'(内存)'}`);
  L.push(`- sha256: ${report.source.sha256??'-'}（${report.source.bytes} 字节，${report.source.lines} 行，${report.source.complete?'完整':'截断'}）`);
  L.push(`- 模拟器版本: ${f.simVersion}（${f.plain?'plain 规划视图':'full 模型'}）；种子: ${f.gameSeeds.length?f.gameSeeds.join(', '):'未记录'}`);
  L.push(`- 对局: ${s.games}；我方动作 ${s.ownActions}；coverage ${s.covered}/${s.ownActions}（${pct(s.covered,s.ownActions)}）`);
  L.push(`- 精确声明 ${s.exactClaimed}；实测一致 ${s.matched}（${pct(s.matched,s.exactClaimed)}）；不一致 ${s.mismatched}`);
  L.push(`- inexact ${s.inexact}（其中与真实不符 ${s.inexactWithDiff}）；无后续状态 ${s.noAfter}；未覆盖 ${s.uncovered}`);
  if(report.stability)L.push(`- 稳定性: ${report.stability.stable?'一致':'不一致'}（${report.stability.runs} 次，轨迹哈希 ${report.stability.trajectoryHash.slice(0,12)}）`);
  L.push('');
  L.push('## 差异机制');
  const mech=Object.entries(s.mechanisms??{}).sort((a,b)=>b[1]-a[1]);
  if(!mech.length)L.push('- 无精确声明的差异');
  for(const [k,n] of mech)L.push(`- ${k}: ${n}`);
  const inex=Object.entries(s.inexactMechanisms??{}).sort((a,b)=>b[1]-a[1]);
  if(inex.length){L.push('');L.push('inexact 步骤的差异（仅供参考，不计入不一致）：');for(const [k,n] of inex)L.push(`- ${k}: ${n}`)}
  L.push('');
  L.push('## 逐动作轨迹');
  L.push('');
  L.push('| # | 回合 | 动作 | 状态 | 差异 |');
  L.push('|---|------|------|------|------|');
  for(const a of report.actions.slice(0,200)){
    L.push(`| ${a.index} | ${a.turn} | ${a.label} | ${a.status}${a.exact===false?' (inexact)':''} | ${a.diffs.map(d=>`${d.raw} → ${d.mechanism}`).join('; ')||'-'} |`);
  }
  if(report.actions.length>200)L.push(`| … | | 另有 ${report.actions.length-200} 条 | | |`);
  L.push('');
  const reasons=Object.entries(s.uncoveredReasons??{}).sort((a,b)=>b[1]-a[1]);
  L.push('## 未覆盖原因');
  if(!reasons.length)L.push('- 无');
  for(const [k,n] of reasons)L.push(`- ${k}: ${n}`);
  L.push('');
  L.push('## 对手');
  L.push(`- 记录 ${report.opponent.kinds.length} 种公开牌（共 ${report.opponent.plays.length} 次公开打出；模拟: ${report.opponent.simulated?'是':'否'}）`);
  for(const k of report.opponent.kinds.slice(0,20))L.push(`- ${k.name}${k.cardId?`（${k.cardId}）`:''}: ${k.count}`);
  L.push('');
  L.push('## 未知项 / 限制');
  if(!report.unknown.length)L.push('- 无');
  for(const u of report.unknown)L.push(`- ${u}`);
  return L.join('\n')+'\n';
}

// ---------------------------------------------------------------------------------------------
// CLI. Flags after `--replay` are the opt-in mode; no `--replay` keeps the archive scan below.

export function parseArgs(argv=process.argv.slice(2)){
  const out={mode:'archive',only:undefined,show:undefined,plain:false,help:false,json:false};
  const pos=[];
  for(let i=0;i<argv.length;i++){
    const a=argv[i];
    if(a==='--plain')out.plain=true;
    else if(a==='--help'||a==='-h')out.help=true;
    else if(a==='--replay'){out.mode='replay';out.source=argv[++i]}
    else if(a==='--out')out.out=argv[++i];
    else if(a==='--runs')out.runs=Number(argv[++i]??1)||1;
    else if(a==='--json')out.json=true;
    else if(a==='--no-write')out.noWrite=true;
    else if(a==='--show')out.show=argv[++i];
    else pos.push(a);
  }
  if(out.mode==='archive'){
    if(pos[0]!==undefined&&out.only===undefined)out.only=pos[0];
    if(pos[1]!==undefined&&out.show===undefined)out.show=pos[1];
  }else if(pos.length)out.extra=pos;
  return out;
}

const USAGE=`用法：
  node src/eval-sim-fidelity.mjs [only] [show] [--plain]      # 原有：扫描 runtime/ranked-* 归档，写 eval/runs/
  node src/eval-sim-fidelity.mjs --replay <Power.log|目录> [--out dir] [--runs N] [--plain] [--json] [--no-write]
  node src/eval-sim-fidelity.mjs --replay <decisions.jsonl>  # 同上，按 .jsonl 后缀识别 runtime 决策回放`;

// The original archive scan, unchanged apart from being callable.
async function archiveMain(args,log=console.log){
  const cards=await cardDb();
  const plain=args.plain;const [only,show]=[args.only,args.show];
  const bump2=(o,k,n=1)=>{o[k]=(o[k]??0)+n};
  const total={games:0,truncated:0,own:0,opponentActions:0,covered:0,exactClaimed:0,exactMatched:0,exactStrict:0,exactFollowed:0,exactRenamed:0,inexact:0,inexactMatched:0,noAfter:0};
  const byLabel={},uncovered={},missKinds={},examples={},inexactNotes={};
  const classes={},seen={};
  const labelOf=(s0,m,state)=>{
    if(m.kind==='attack'){const a=s0.me.find(b=>b.id===m.id),t=s0.opp.find(b=>b.id===m.targetId);return `attack ${a?.type==='HERO'?'hero':'minion'}>${t?.type==='HERO'?'face':'minion'}`}
    const c=[...state.me.hand,...state.me.board].find(c=>c.entityId===m.id);
    return `${m.kind} ${c?.name??'?'}`;
  };
  async function game(path,id){
    const p=createParser();let depth=0,pending=null,cls=null;
    const close=parsed=>{
      const a=pending;pending=null;
      const real=fromState(publicState(parsed,a.me,cards),[]);
      const {miss:d,renamed}=diff(a.r.s,real),row=byLabel[a.label]??={n:0,exact:0,exactMatched:0,inexact:0,inexactMatched:0};
      row.n++;
      if(a.r.exact){
        total.exactClaimed++;row.exact++;
        if(signature(a.r.s)===signature(real))total.exactStrict++;
        if(followed(signature(a.r.s),real))total.exactFollowed++;
        if(!d.length){total.exactMatched++;row.exactMatched++;if(renamed)total.exactRenamed++}
        else{if(show&&a.label.includes(show))console.log(`${id} turn ${a.turn} ${a.label}: ${d.join('; ')}
  before ${a.before}
  pred   ${signature(a.r.s)}
  real   ${signature(real)}`);
        for(const k of d){bump2(missKinds,k);const e=examples[`${a.label} | ${k}`]??=[];if(e.length<3)e.push(`${id} turn ${a.turn}`)}}
      }else{
        total.inexact++;row.inexact++;bump2(inexactNotes,a.r.note.replace(/\d+/g,'N').replace(/among .*?;/,'among …;').replace(/discarding .*? triggers/,'discarding X triggers').replace(/^.* dies with/,'X dies with').slice(0,90));
        if(!d.length){total.inexactMatched++;row.inexactMatched++}
      }
    };
    const text=await readFile(path,'utf8');
    if(!text.includes('GameState.DebugPrintPower() - CREATE_GAME')){total.truncated++;return}
    for(const line of text.split(/\r?\n/)){
      if(pending&&line.includes('GameState.DebugPrintOptions() - id='))close(p.result());
      const s=line.match(/GameState\.DebugPrintPower\(\) -\s*(.*)/)?.[1];
      if(s==='CREATE_GAME')depth=0;
      else if(s==='BLOCK_END')depth=Math.max(0,depth-1);
      else if(s?.startsWith('BLOCK_START')){
        const m=depth++===0&&s.match(/^BLOCK_START BlockType=(PLAY|ATTACK) Entity=\[.*?\bid=(\d+)\b/);
        if(m){
          const parsed=p.result(),me=parsed.localPlayer,e=parsed.entities.get(Number(m[2]));
          if(pending)close(parsed);
          if(Number(e?.tags.CONTROLLER)!==me)total.opponentActions++;
          else{
            total.own++;
            const state=publicState(parsed,me,cards),actions=candidates(parsed,state),s0=fromState(state,actions,{full:!plain});
            cls??=state.opponent.heroClass;
            const targetId=Number(s.match(/\bTarget=\[.*?\bid=(\d+)\b/)?.[1]??0)||null;
            const kind=m[1]==='ATTACK'?'attack':e.tags.CARDTYPE==='HERO_POWER'?'power':!plain&&e.tags.CARDTYPE==='LOCATION'&&e.tags.ZONE==='PLAY'?'use':'play';
            const same=moves(s0).filter(x=>x.kind===kind&&x.id===e.id);
            const move=kind==='attack'||same.some(x=>x.targetId!=null)?same.find(x=>x.targetId===targetId):same[0];
            if(!move){
              const c=s0.hand.find(c=>c.id===e.id),name=cards[e.cardId]?.name??e.cardId;
              const why=kind==='attack'?'attack not among sim moves':kind==='power'?`hero power ${name}`
                :!c?`${e.tags.CARDTYPE?.toLowerCase()} ${name}`:targetId&&!s0.hand.some(c=>c.id===targetId)?`targeted ${name}`:cardModel(c)?`modelled but not offered: ${name}`:`no model: ${name}`;
              bump2(uncovered,why);
              if(show&&why.includes(show))console.log(`${id} turn ${state.turn} ${why}: target ${targetId}, mana ${s0.mana}, options ${actions.length}, sim moves for it ${JSON.stringify(same)}
  before ${signature(s0)}`);
            }else{
              total.covered++;
              pending={me,turn:state.turn,label:labelOf(s0,move,state),before:signature(s0),r:apply(s0,move)};
            }
          }
        }
      }
      p.feed(line);
    }
    if(pending){pending=null;total.noAfter++}
    const parsed=p.result(),me=parsed.localPlayer;
    if(![1,2].includes(me))return;
    const state=publicState(parsed,me,cards);cls??=state.opponent.heroClass??'?';
    const c=classes[cls]??={games:0,won:0,lost:0};
    c.games++;total.games++;
    if(state.me.playstate==='WON')c.won++;else if(['LOST','CONCEDED'].includes(state.me.playstate))c.lost++;
    const names=new Set(state.opponent.publicPlays.map(p=>p.name));
    for(const n of names)bump2(seen[cls]??={},n);
  }
  const dirs=(await readdir(join(root,'runtime'),{withFileTypes:true})).filter(d=>d.isDirectory()&&d.name.startsWith('ranked-')&&(!only||d.name.includes(only))).map(d=>d.name).sort();
  for(const d of dirs)for(const f of (await readdir(join(root,'runtime',d))).filter(f=>/^game-\d+-Power\.log$/.test(f)).sort())
    await game(join(root,'runtime',d,f),`${d.slice(7,23)}/${f.slice(0,9)}`);
  const pct2=(a,b)=>b?`${(100*a/b).toFixed(1)}%`:'-';
  const top=(o,n=15)=>Object.entries(o).sort((a,b)=>b[1]-a[1]).slice(0,n);
  log(`games ${total.games} (${total.truncated} truncated archives skipped); own actions ${total.own}; opponent actions ${total.opponentActions} (not simulated at all)`);
  log(`coverage: ${total.covered}/${total.own} ${pct2(total.covered,total.own)} of own actions are sim moves`);
  log(`exact claimed: ${total.exactClaimed} (${pct2(total.exactClaimed,total.covered)} of covered); reality agreed ${total.exactMatched} ${pct2(total.exactMatched,total.exactClaimed)} (strict signature ${pct2(total.exactStrict,total.exactClaimed)}, bridge continues on ${pct2(total.exactFollowed,total.exactClaimed)}; ${total.exactRenamed} right boards under a new entity id)`);
  log(`inexact (plan stops): ${total.inexact}; best guess right anyway ${pct2(total.inexactMatched,total.inexact)}; no board after (game ended) ${total.noAfter}`);
  log(`whole-step fidelity over all own actions: ${pct2(total.exactMatched,total.own)}`);
  log('\nby step            n  exact  agreed  inexact');
  for(const [k,v] of Object.entries(byLabel).sort((a,b)=>b[1].n-a[1].n).slice(0,30))log(`${k.padEnd(34)} ${String(v.n).padStart(5)} ${String(v.exact).padStart(5)} ${pct2(v.exactMatched,v.exact).padStart(7)} ${String(v.inexact).padStart(5)}`);
  log('\nnot sim moves:');for(const [k,v] of top(uncovered,30))log(`  ${String(v).padStart(5)} ${k}`);
  log('\nwhy an exact claim was wrong:');for(const [k,v] of top(missKinds))log(`  ${String(v).padStart(5)} ${k}`);
  log('\nwhy steps were inexact:');for(const [k,v] of top(inexactNotes))log(`  ${String(v).padStart(5)} ${k}`);
  log('\nopponents:');for(const [k,v] of Object.entries(classes).sort((a,b)=>b[1].games-a[1].games))
    log(`  ${k.padEnd(12)} ${String(v.games).padStart(3)} ${pct2(v.games,total.games).padStart(6)}  ${v.won}W-${v.lost}L  ${top(seen[k]??{},8).map(([n,c])=>`${n} ${c}`).join(', ')}`);
  const dir=join(root,'eval/runs',`sim-fidelity-${new Date().toISOString().replace(/[:.]/g,'-')}`);
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,'summary.json'),JSON.stringify({plain,total,byLabel,uncovered,missKinds,inexactNotes,examples,classes,seen},null,1));
  log(`\n${dir}`);
}

async function replayFiles(source){
  const abs=resolve(source),st=await stat(abs);
  if(!st.isDirectory())return [abs];
  const names=(await readdir(abs,{withFileTypes:true})).filter(d=>d.isFile()).map(d=>d.name);
  const power=names.filter(n=>/^game-\d+-Power\.log$/.test(n)).sort();
  if(power.length)return power.map(n=>join(abs,n));
  const any=names.filter(n=>/Power\.log$/i.test(n)).sort();
  if(any.length)return any.map(n=>join(abs,n));
  const decisions=names.filter(n=>/decisions\.jsonl$/i.test(n)).sort();
  return decisions.map(n=>join(abs,n));
}

async function replayMain(args,log=console.log){
  if(!args.source)throw Error('--replay 需要 Power.log 文件、runtime/ranked-* 目录或 decisions.jsonl');
  const files=await replayFiles(args.source);
  if(!files.length)throw Error(`--replay 在 ${args.source} 下没有找到可回放的记录`);
  const stamp=new Date().toISOString().replace(/[:.]/g,'-');
  const cards=await cardDb();
  const texts=[],sources=[];
  for(const f of files){const t=await readFile(f,'utf8');texts.push(t);sources.push({path:relPath(f),sha256:sha256(t),bytes:Buffer.byteLength(t)})}
  const text=texts.join('\n');
  const decisions=files.every(f=>/\.jsonl$/i.test(f));
  const opts={cards,plain:args.plain,source:relPath(args.source)};
  if(decisions){
    // The sibling Power.log is where the game seed lives; decisions.jsonl does not record it.
    const seeds=[];
    for(const f of files){
      try{
        const sibling=f.replace(/-decisions\.jsonl$/i,'-Power.log');
        const t=await readFile(sibling,'utf8');
        seeds.push(...[...t.matchAll(/tag=GAME_SEED value=(\d+)/g)].map(m=>m[1]));
      }catch{}
    }
    opts.knownSeeds=seeds;
  }
  let report;
  if((args.runs??1)>1)report=decisions?replayDecisionsStable(text,opts,{runs:args.runs}):replayStable(text,opts,{runs:args.runs});
  else report=decisions?replayDecisions(text,opts):replayText(text,opts);
  report.sources=sources;
  if(args.json){log(JSON.stringify(report,null,1));return report}
  const md=summaryMarkdown(report);
  log(md);
  if(args.noWrite)return report;
  const dir=args.out?resolve(args.out):join(root,'runtime/wild-upgrade/lineE',`replay-${stamp}`);
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,'report.json'),JSON.stringify(report,null,1));
  await writeFile(join(dir,'report.md'),md);
  log(`${dir}`);
  return report;
}

export async function main(argv=process.argv.slice(2),log=console.log){
  const args=parseArgs(argv);
  if(args.help){log(USAGE);return}
  if(args.mode==='replay')return replayMain(args,log);
  return archiveMain(args,log);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  await main().catch(e=>{console.error(e.stack??e);process.exitCode=1});
