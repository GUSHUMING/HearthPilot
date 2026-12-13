import test from 'node:test';
import assert from 'node:assert/strict';
import {apply,moves,hero,handCard} from '../src/sim.mjs';
import {newGame,cardDb,rawCard,loadList,rushPolicy} from '../src/selfplay.mjs';
import {boarProbe} from '../src/boarlock-probe.mjs';
import {deckEvent} from '../src/reward-combo.mjs';

const profile='warlock-boar',lists=[profile,'warrior-control'].map(loadList);
const H=(id,n)=>handCard(rawCard(cardDb()[id],n),true);
function table(){
  const s=newGame({lists,seed:5});
  s.mana=s.crystals=6;
  s.hand=[H('CATA_490',50),H('BE_017',51),H('UNG_830',52),H('SW_075',53),H('LOOT_017',54)];
  return s;
}
const chose=(s,match)=>{
  const legal=moves(s),move=legal.find(match);
  assert.ok(move,'must be a legal move');
  return [s,legal,move,apply(s,move)];
};
const discard=(s,target=51)=>chose(s,m=>m.id===50&&m.targetId===target);
const event=(tuple,memo={},key=profile)=>deckEvent(...tuple,memo,key);

test('comboProgress credits one selected clean N’Zoth discard with Dinomancer retained',()=>{
  const s=table(),step=discard(s),memo={};
  assert.equal(event(step,memo),'comboProgress');
  assert.equal(event(step,memo),null);
  assert.equal(event(step,{},'priest-shadow'),null);
  assert.equal(event(step,{comboOnline:true}),null);
  assert.equal(event(discard(s,52)),null);
  assert.equal(event(discard(s,53)),null);
  const lostMinions=[rawCard(cardDb().GVG_076,499)];
  assert.equal(event(discard({...s,lostMinions})),null);
  const noDino={...s,hand:s.hand.filter(c=>c.id!==52)};
  assert.equal(event(discard(noDino)),null);
  s.hand[2].temp=true;
  assert.equal(event(discard(s)),null);
});

test('comboProgress requires a real choice and exact matching state change, never an early sacrifice',()=>{
  const s=table(),[before,legal,chosen,r]=discard(s);
  assert.equal(event([before,[chosen],chosen,r]),null);
  assert.equal(event([before,legal,chosen,{...r,exact:false}]),null);
  assert.equal(event([before,legal,chosen,{...r,s:before}]),null);
  assert.equal(event([before,legal,chosen,{...r,s:{...r.s,lostMinions:[]}}]),null);
  const played=chose(s,m=>m.id===53);
  assert.equal(event(played),null);
  assert.equal(event(chose(played[3].s,m=>m.id===54&&m.targetId===53)),null);
  const welding=table();welding.hand[0]=H('TTN_463',50);
  assert.equal(event(chose(welding,m=>m.id===50)),null);
});

function sword(){
  const s=table(),h=hero(s,'me');
  s.weapon={cardId:'SW_075t',durability:3,atk:15};
  h.canAttack=true;h.atk=15;
  s.grave=Array.from({length:10},()=>({cardId:'SW_075'}));
  s.them.crystals=6;
  return s;
}
const swing=s=>chose(s,m=>m.kind==='attack'&&m.targetId===hero(s,'opp').id);
test('comboOnline needs one completed nonterminal attack and a real crystal loss',()=>{
  const s=sword(),step=swing(s),memo={comboProgress:true};
  assert.equal(event(step,memo),'comboOnline');
  assert.equal(event(step,memo),null);
  const copy=sword();copy.grave.pop();
  assert.equal(event(swing(copy)),null);
  const lethal=sword();hero(lethal,'opp').hp=15;
  assert.equal(event(swing(lethal)),null);
  const empty=sword();empty.them.crystals=0;
  assert.equal(event(swing(empty)),null);
  const blocked=sword();hero(blocked,'opp').ds=true;
  assert.equal(event(swing(blocked)),null);
  const last=sword();last.weapon.durability=1;
  assert.equal(event(swing(last)),'comboOnline');
  const secrets=sword();secrets.them.secretCount=1;
  assert.equal(event(swing(secrets)),null);
  assert.equal(event(chose(s,m=>m.kind==='end')),null);
});

test('combo witnesses never read either deck, enemy hand, hidden seed or draw order',()=>{
  for(const [step,expected] of [[discard(table()),'comboProgress'],[swing(sword()),'comboOnline']]){
    const get=()=>assert.fail('hidden state read');
    for(const s of [step[0],step[3].s]){
      for(const key of ['deck','seed'])Object.defineProperty(s,key,{get});
      for(const key of ['deck','hand'])Object.defineProperty(s.them,key,{get});
    }
    assert.equal(event(step),expected);
  }
});

test('both combo milestones occur in ordinary games and never repeat during the resurrection loop',()=>{
  const counts={comboOnline:0,comboProgress:0};
  for(let i=0;i<16;i++){
    const seed=3300001+i,seat=i%2,rival=rushPolicy(seed),memo={},seen=new Set();
    let s=newGame({lists:seat?lists.slice().reverse():lists,seed});
    for(let j=0;j<1500;j++){
      const legal=moves(s);if(!legal.length)break;
      const m=(seat===s.seat?boarProbe:rival)(s,legal),r=apply(s,m);
      if(s.seat===seat){
        const signal=event([s,legal,m,r],memo);
        if(signal){
          assert.ok(!seen.has(signal));
          counts[signal]++;
          seen.add(signal);
        }
      }
      s=r.s;
    }
  }
  assert.ok(counts.comboOnline>0&&counts.comboProgress>0,JSON.stringify(counts));
});
