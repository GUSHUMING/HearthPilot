import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {loadDeck,deckName} from '../src/deck.mjs';
import {constrainActions,spendFirst} from '../src/policy.mjs';
import {prepare,rulePick} from '../src/choose.mjs';

process.env.JEV_DECK='warrior-control'; // Archived simulation fixture.
const json=path=>JSON.parse(readFileSync(new URL(path,import.meta.url),'utf8'));
const defs=new Map(json('../data/cards.enUS.json').map(c=>[c.id,c]));
const list=json('../eval/fixtures/warrior-control/list.json');
const card=(entityId,id)=>{const c=defs.get(id);return {entityId,cardId:id,name:c.name,text:c.text,
 CARDTYPE:c.type,COST:c.cost,ATK:c.attack,HEALTH:c.health}};
const end={id:'end',type:'END_TURN'};
const use=(id,c)=>({id,type:'POWER',entityId:c.entityId});
function position(hand=[]){
 const me={heroClass:'WARRIOR',mana:5,deckCount:30,board:[card(10,'HERO_01'),card(11,'HERO_01bp')],hand};
 me.board[0].HEALTH=40;
 const foe=card(20,'HERO_09');foe.HEALTH=30;
 return {turn:4,me,opponent:{board:[foe],secretCount:0,uncertainDamageEffects:false}};
}
test('the import code represents exactly the 40 legal Warrior main-deck cards, including the Renathal minion',()=>{
 assert.equal(deckName(position()),'warrior-control');
 assert.match(loadDeck('warrior-control').strategy,/两张/);
 assert.equal(list.cards.REV_018,1);
 const bytes=Buffer.from(list.deckCode,'base64');let offset=0;
 function read(){let n=0,shift=0;for(;;){assert.ok(offset<bytes.length);const byte=bytes[offset++];
   n+=(byte&127)*2**shift;if(byte<128)return n;shift+=7}}
 assert.deepEqual([read(),read(),read(),read(),read()],[0,1,1,1,defs.get(list.hero).dbfId]);
 const decoded={};
 for(const count of [1,2])for(let remaining=read();remaining>0;remaining--)decoded[read()]=count;
 assert.deepEqual([read(),read(),offset],[0,0,bytes.length]);
 const expected={};
 for(const [id,n] of Object.entries(list.cards)){
  const c=defs.get(id);
  assert.ok(c.collectible&&(c.cardClass==='NEUTRAL'||(c.classes??[c.cardClass]).includes('WARRIOR')),id);
  assert.ok(['MINION','SPELL','WEAPON','LOCATION'].includes(c.type));
  assert.ok(n>=1&&n<=(c.rarity==='LEGENDARY'?1:2));expected[c.dbfId]=n;
 }
 assert.deepEqual(decoded,expected);
 assert.equal(Object.values(decoded).reduce((sum,n)=>sum+n),40);
});
test('anti-aggro mulligan keeps one copy and keeps Buckler with Shatter even without a cheap minion',()=>{
 for(const [hand,expected] of [
  [['AV_109','AV_108','REV_018'],[3]], [['AV_108','BOT_059','BOT_059'],[1,3]],
  [['YOD_022','EX1_402','GDB_142'],[3]], [['AV_109','AV_108','AV_108','BOT_548'],[3,4]]
 ]){
  const offered=hand.map((id,i)=>card(i+1,id)),s=position(offered);
  s.choice={type:'MULLIGAN',entities:offered};
  const options=Array.from({length:2**hand.length},(_,mask)=>({id:'m'+mask,type:'MULLIGAN',
   replace:offered.filter((_,i)=>mask&(1<<i)).map(c=>c.entityId)}));
  const full=constrainActions(s,options);
  assert.deepEqual(full.map(a=>a.replace),[expected]);
  assert.deepEqual(prepare(s,full).forced.action.replace,expected);
 }
});
test('Warrior can hold a board clear, including when the model is unavailable',()=>{
 const brawl=card(1,'EX1_407'),s=position([brawl]);
 const full=constrainActions(s,[end,use('brawl',brawl)]);
 assert.deepEqual(spendFirst(s,full),full);
 const p=prepare(s,full);
 assert.ok(!p.forced&&!p.lethal);
 assert.deepEqual(Object.keys(p.crit).sort(),['brawl','end']);
 assert.equal(rulePick(p),'end');
});
test('quiet Armor Up uses the actual menu and does not override an available card, secret or unknown effect',()=>{
 const s=position(),power=use('armor',s.me.board[1]);
 const decide=(opts=[end,power])=>prepare(s,constrainActions(s,opts));
 assert.equal(decide().forced?.source,'control_armor_up');
 s.opponent.secretCount=1;assert.equal(decide().forced,undefined);s.opponent.secretCount=0;
 s.opponent.uncertainDamageEffects=true;assert.equal(decide().forced,undefined);s.opponent.uncertainDamageEffects=false;
 const vendor=card(31,'YOP_032');s.me.hand=[vendor];
 assert.equal(decide([end,power,use('vendor',vendor)]).forced,undefined);
});
test('Shield Block grants armor before fatigue, and Coin can enable defensive armor',()=>{
 const block=card(1,'EX1_606'),s=position([block]);s.me.deckCount=0;s.me.board[0].DAMAGE=39;
 const action=use('block',block);
 s.me.fatigue=3;assert.ok(constrainActions(s,[end,action]).includes(action));
 s.me.fatigue=5;assert.ok(!constrainActions(s,[end,action]).includes(action));
 const coin=card(2,'GAME_005');s.me.mana=1;s.me.hand=[coin];
 assert.deepEqual(constrainActions(s,[end,use('coin',coin)]).map(a=>a.id),['end','coin']);
});

test('40-card Warrior preserves a payable wide clear and ignores a Forge-only offer',()=>{
 const clean=card(30,'YOG_502'),bash=card(31,'AT_064'),s=position([clean,bash]);
 const cast=use('clean',clean),face={...use('face',bash),targetId:20},hit={...use('hit',bash),targetId:40};
 s.me.board[0].ARMOR=9;
 s.opponent.board.push(...[40,41,42,43].map((entityId,i)=>({
   entityId,CARDTYPE:'MINION',ATK:i+2,HEALTH:5,...(i===3?{DEATHRATTLE:1}:{})
 })));
 const decide=()=>prepare(s,constrainActions(s,[end,cast,face,hit]));
 let p=decide();
 assert.equal(p.crit.face,undefined);
 assert.match(p.crit.clean.description,/9.*4 个.*9\/14.*亡/);
 assert.equal(rulePick(p),'clean');
 s.me.mana=3;p=decide();
 assert.equal(p.crit.clean,undefined);
 assert.ok(p.crit.face);
 s.me.mana=5;s.opponent.board[0].DAMAGE=28;
 assert.ok(constrainActions(s,[end,cast,face,hit]).includes(face));
});

test('alternate Armor Up enables quiet armor and can activate Stoneskin before playing it',()=>{
 const armorer={...card(33,'TTN_469'),POWERED_UP:0},s=position([armorer]);
 const p=s.me.board[1]=card(11,'CS2_102_H3'),armor=use('armor',p),play=use('play',armorer);
 assert.equal(prepare(s,[end,armor]).forced.source,'control_armor_up');
 const canPlay=()=>constrainActions(s,[end,armor,play]).includes(play);
 assert.equal(canPlay(),false);
 armorer.POWERED_UP=1;assert.equal(canPlay(),true);
 armorer.POWERED_UP=0;s.me.mana=3;assert.equal(canPlay(),true);
 s.me.mana=4;s.me.deckCount=1;assert.equal(canPlay(),true);
 s.me.deckCount=5;s.me.drawHazards=[3];assert.equal(canPlay(),true);
 s.me.drawHazards=[];s.me.hand.push(card(34,'TOY_907'));assert.equal(canPlay(),true);
});

test('after a first-turn Armor Vendor, hold a Coin that cannot buy any action',()=>{
 const coin=card(1,'GAME_005'),s=position([coin]),play=use('coin',coin);
 s.me.board.push(card(30,'YOP_032'));
 s.me.maxMana=1;s.me.mana=0;
 const canCoin=()=>constrainActions(s,[end,play]).includes(play);
 assert.equal(canCoin(),false);
 s.me.hand.push(card(32,'BOT_059'));assert.equal(canCoin(),true);
 s.me.hand.pop();s.me.mana=1;assert.equal(canCoin(),true);
});

test('against recruits, spend Shield Slam on the killable attacker and Cannons on a second kill',()=>{
 const slam=card(31,'EX1_410'),cannon=card(32,'DED_518'),s=position([slam,cannon]);
 const small={entityId:41,CARDTYPE:'MINION',ATK:1,HEALTH:1};
 const threat={entityId:42,CARDTYPE:'MINION',ATK:4,HEALTH:4,DAMAGE:2};
 s.opponent.board.push(small,threat);
 s.me.board[0].ARMOR=4;
 const ids=c=>{
  const aimed=t=>({...use('target'+t.entityId,c),targetId:t.entityId});
  return constrainActions(s,[end,aimed(small),aimed(threat)]).map(a=>a.id);
 };
 assert.deepEqual(ids(slam),['end','target42']);
 assert.deepEqual(ids(cannon),['end','target42']);
 s.me.board[0].ARMOR=1;
 assert.ok(ids(slam).includes('target41'));
 threat.DIVINE_SHIELD=1;
 assert.ok(ids(cannon).includes('target41'));
 threat.DIVINE_SHIELD=0;threat.DEATHRATTLE=1;
 assert.ok(ids(cannon).includes('target41'));
 threat.DEATHRATTLE=0;s.opponent.secretCount=1;
 assert.ok(ids(cannon).includes('target41'));
});

test('forged Sanitize clears from zero armor, forging alone deals no damage',()=>{
 const clean=card(30,'YOG_502t'),s=position([clean]),cast=use('cast',clean);
 s.opponent.board.push(...[41,42,43].map(entityId=>({entityId,CARDTYPE:'MINION',ATK:3,HEALTH:3})));
 const decide=action=>prepare(s,constrainActions(s,[end,action])).defenses;
 assert.equal(decide(cast)[0].removed,9);
 assert.deepEqual(decide({...cast,type:'FORGE'}),[]);
 s.me.hand=[card(30,'YOG_502')];
 assert.deepEqual(decide(cast),[]);
});
