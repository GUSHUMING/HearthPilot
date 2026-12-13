import test from 'node:test';
import assert from 'node:assert/strict';
import {loadList,newGame,rawCard,cardDb} from '../src/selfplay.mjs';
import {apply,moves,hero,handCard,body} from '../src/sim.mjs';
import {deckEvent} from '../src/reward-aggro.mjs';
import {tempoEvent} from '../src/reward-tempo.mjs';

const db=cardDb();
const minion=(id,n,side='me')=>({...body(rawCard(db[id],n),side),canAttack:true,maxAttacks:1});
function scene(profile='priest-shadow',ids=['SW_446','DS1_233']){
  const s=newGame({lists:[profile,'warrior-control'].map(loadList)});
  s.hand=ids.map((id,i)=>handCard(rawCard(db[id],80+i),true));
  s.mana=6;
  return {s,profile,memo:{}};
}
function take(game,kind,id,targetId,opts={}){
  const s=game.s,legal=moves(s);
  const m=legal.find(m=>m.kind===kind&&m.id===id&&m.targetId===targetId);
  assert.ok(m,`missing ${kind} ${id}`);
  const r=apply(s,m);
  if(opts.inexact)r.exact=false;
  if(opts.hidden)for(const x of [s,r.s]){
    for(const [o,key] of [[x,'seed'],[x,'deck'],[x.them,'hand'],[x.them,'deck']]){
      Object.defineProperty(o,key,{get(){throw Error('hidden '+key)}});
    }
  }
  const hit=deckEvent(s,opts.forced?[m]:legal,m,r,game.memo,game.profile);
  if(hit)assert.equal(tempoEvent(s,legal,m,r),null,'no duplicate tempo signal');
  game.s=r.s;
  return hit;
}
test('aggro: Attendant rewards realized Mind Spike, Mind Blast and face attacks only once',()=>{
  for(const line of [['power','EX1_625t',2],['play',81,undefined],['attack',44,2]]){
    const g=scene();
    g.s.me.push(minion('YOD_032',44));
    assert.equal(take(g,'play',80),null);
    assert.equal(take(g,...line,{hidden:true}),'burnGain');
    assert.equal(g.memo.aggro,null);
  }
});
test('aggro: Roughhouser grows an existing Pirate on a legal face swing, Engineer is left to tempo',()=>{
  for(const [id,event] of [['VAC_938','burnGain'],['CAP_104',null]]){
    const g=scene('warrior-pirate',[id]);
    g.s.me.push(minion('DRG_056',44));
    take(g,'play',80);
    assert.equal(take(g,'attack',44,2),event);
  }
});
test('aggro: avoid forced, uncertain, simultaneous lethal, unrelated or self-damaging payoffs',()=>{
  for(const opts of [{forced:true},{inexact:true},{lethal:true},{other:true},{self:true},{weapon:true}]){
    const g=scene(opts.other?'warrior-control':'priest-shadow',['SW_446',opts.self?'VAC_419':'DS1_233']);
    if(opts.lethal)hero(g.s,'opp').hp=5;
    if(opts.weapon)g.s.them.weapon={cardId:'BT_781',durability:4};
    take(g,'play',80);
    assert.equal(take(g,'play',81,undefined,opts),null);
  }
});
test('aggro: smaller attacker removes a blocker, then the previously blocked larger attacker hits face',()=>{
  for(const [profile,reverse] of [['priest-shadow',false],['warrior-pirate',false],['priest-shadow',true]]){
    const g=scene(profile,[]);
    g.s.me.push(minion('DRG_056',44),minion('JAIL_384',45));
    g.s.opp.push({...minion('CS2_120',60,'opp'),atk:1,hp:2,taunt:true,text:'Taunt'});
    assert.equal(take(g,'attack',reverse?45:44,60),null);
    assert.equal(take(g,'attack',reverse?44:45,2),reverse?null:'cleanTrade');
  }
});
test('aggro: normal trades, forced trades and trades where the smaller body dies get no signal',()=>{
  for(const mode of ['ordinary','dies','forced']){
    const g=scene();
    g.s.me.push(minion('DRG_056',44),minion('JAIL_384',45));
    g.s.opp.push({...minion('CS2_120',60,'opp'),atk:mode==='dies'?2:1,hp:2,taunt:mode!=='ordinary'});
    take(g,'attack',44,60,{forced:mode==='forced'});
    assert.equal(take(g,'attack',45,2),null);
  }
});
test('aggro: a small body kills a live Distributor and survives, with no bonus in a close race or against a blank',()=>{
  for(const mode of ['clean','near','blank','dead']){
    const g=scene('warrior-pirate',[]);
    g.s.me.push(minion('DRG_056',44));
    const t=minion('TOY_518',60,'opp');
    if(mode==='blank')t.silenced=true;
    if(mode==='near')hero(g.s,'opp').hp=5;
    if(mode==='dead')g.s.me[1].hp=1;
    g.s.opp.push(t);
    assert.equal(take(g,'attack',44,60),mode==='clean'?'cleanTrade':null);
  }
});
