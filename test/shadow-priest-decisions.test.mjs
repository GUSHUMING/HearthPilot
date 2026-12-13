import test from 'node:test';
import assert from 'node:assert/strict';
import {constrainActions,lethalSelfDamage} from '../src/policy.mjs';
import {prepare} from '../src/choose.mjs';

const end={id:'end',type:'END_TURN'};
const power=(id,entityId,targetId)=>({id,type:'POWER',entityId,...(targetId==null?{}:{targetId})});
const hero=(entityId,hp)=>({entityId,CARDTYPE:'HERO',HEALTH:30,DAMAGE:30-hp});
const board=(hp,enemyHp)=>({
 turn:9,me:{heroClass:'PRIEST',mana:1,maxMana:5,hand:[],board:[hero(66,hp)]},
 opponent:{heroClass:'DEATHKNIGHT',handCount:3,deckCount:18,board:[hero(64,enemyHp)]}
});
const needle={entityId:42,cardId:'VAC_419',CARDTYPE:'SPELL',name:'Acupuncture',text:'[x]Deal $4 damage\nto both heroes.',COST:1};
const bomber={entityId:43,cardId:'GVG_009',CARDTYPE:'MINION',name:'Shadowbomber',text:'<b>Battlecry:</b> Deal 3 damage to each hero.',ATK:3,HEALTH:1,COST:1};

test('DK game 3 turn 9: Acupuncture at 4 vs 18 cannot reach the model or forced spend',()=>{
 const state=board(4,18),cast=power('o1',42);
 state.me.hand=[needle];
 const safe=constrainActions(state,[end,cast]);
 assert.deepEqual(safe.map(a=>a.id),['end']);
 assert.equal(prepare(state,safe).forced.action.id,'end');
 for(const [hp,armor,immune,enemyHp,blocked] of [[4,1,0,18,false],[4,0,1,18,false],[4,0,0,4,false],[5,0,0,18,false]]){
  const check=board(hp,enemyHp);
  Object.assign(check.me.board[0],{ARMOR:armor,IMMUNE:immune});check.me.hand=[needle];
  assert.equal(lethalSelfDamage(check,cast),blocked);
 }
 state.opponent.board=[{...hero(64,3),IMMUNE:1}];
 assert.equal(lethalSelfDamage(state,cast),true);
});

test('active Oracle and Attendant modify symmetric damage, battlecries do not use spell damage',()=>{
 const state=board(5,20),cast=power('o1',42);
 state.me.hand=[needle,bomber];
 state.me.board.push({CARDTYPE:'MINION',cardId:'GDB_310'});
 assert.equal(lethalSelfDamage(state,cast),true);
 state.me.board[1].SILENCED=1;
 assert.equal(lethalSelfDamage(state,cast),false);
 state.opponent.board.push({CARDTYPE:'MINION',cardId:'SW_446'});
 assert.equal(lethalSelfDamage(state,cast),true);
 state.me.board[0].DAMAGE=26;
 assert.equal(lethalSelfDamage(state,power('b',43)),true);
 state.opponent.board[1].DORMANT=1;state.me.board[1].SILENCED=0;
 assert.equal(lethalSelfDamage(state,power('b',43)),false);
});

test('Warrior game 5 turn 13: Mind Spike keeps enemy targets and cannot kill our unspent Felwing',()=>{
 const state=board(22,13);
 state.me.mana=2;
 const spike={entityId:86,cardId:'EX1_625t',name:'Mind Spike',CARDTYPE:'HERO_POWER',text:'Deal $2 damage.',COST:2};
 const wing={entityId:79,cardId:'YOD_032',name:'Frenzied Felwing',CARDTYPE:'MINION',ATK:3,HEALTH:3,DAMAGE:2};
 state.me.board.push(spike,wing);
 state.opponent.board.push({entityId:90,CARDTYPE:'MINION',name:'Enemy',ATK:2,HEALTH:2});
 const options=[end,power('friendly',86,79),power('face',86,64),power('enemy',86,90)];
 const menu=()=>constrainActions(state,options).map(a=>a.id);
 assert.ok(!menu().includes('friendly'));
 assert.ok(menu().includes('face')&&menu().includes('enemy'));
 wing.DEATHRATTLE=1;assert.ok(menu().includes('friendly'));
 wing.DEATHRATTLE=0;spike.cardId='CS1h_001';spike.name='Lesser Heal';spike.text='Restore 2 Health.';
 assert.ok(menu().includes('friendly'));
});

test('opening decisions keep one Angel and protect the Shadowbomber–Felwing pair only when both are offered',()=>{
 const wing={entityId:44,cardId:'YOD_032',CARDTYPE:'MINION',name:'Frenzied Felwing',ATK:3,COST:4};
 const angel={entityId:45,cardId:'TOY_381',CARDTYPE:'MINION',name:'Papercraft Angel',ATK:2,COST:2};
 function choices(cards){
  const state=board(30,30);
  state.me.hand=cards;state.choice={type:'MULLIGAN',entities:cards};
  const options=Array.from({length:2**cards.length},(_,i)=>({type:'MULLIGAN',id:'m'+i,
   replace:cards.filter((_,j)=>i&(1<<j)).map(c=>c.entityId)}));
  return constrainActions(state,options);
 }
 assert.ok(choices([bomber,wing,needle]).every(a=>!a.replace.includes(43)&&!a.replace.includes(44)));
 assert.ok(choices([wing,needle]).some(a=>a.replace.includes(44)));
 const angels=choices([angel,{...angel,entityId:46},needle]);
 assert.ok(angels.every(a=>!a.replace.includes(45)));assert.ok(angels.some(a=>a.replace.includes(46)));
});

test('dark priest develops the lone one-drop and skips the slow draw minion against DK',()=>{
 const state=board(30,30);
 const oracle={entityId:44,cardId:'GDB_310',CARDTYPE:'MINION',name:'Ethereal Oracle',COST:3};
 state.me.hand=[bomber,oracle,needle];
 state.choice={type:'MULLIGAN',entities:state.me.hand};
 const moves=[
  {id:'keep-curve',type:'MULLIGAN',replace:[42,44]},
  {id:'toss-one',type:'MULLIGAN',replace:[42,43]},
 ];
 assert.deepEqual(constrainActions(state,moves),[moves[0]]);
});

test('early clean removal and threatened trades beat empty passes',()=>{
 const sear={entityId:3,cardId:'NX2_019',CARDTYPE:'SPELL',COST:2};
 const target={entityId:4,CARDTYPE:'MINION',ATK:4,HEALTH:2};
 const state=board(30,30);
 state.me.mana=state.me.maxMana=2;
 state.me.hand=[sear];state.opponent.board.push(target);
 const removal=power('remove',3,4);
 assert.deepEqual(constrainActions(state,[end,removal]),[removal]);
 target.DIVINE_SHIELD=1;
 assert.ok(constrainActions(state,[end,removal]).includes(end));
});

test('payable Attendant precedes nonlethal face power when it also buffs a legal swing',()=>{
 const state=board(30,25);
 state.opponent.secretCount=0;state.me.mana=2;
 const spike={entityId:10,cardId:'EX1_625t',CARDTYPE:'HERO_POWER',COST:0};
 const attendant={entityId:11,cardId:'SW_446',CARDTYPE:'MINION',COST:2};
 const friend={entityId:12,cardId:'SW_444',CARDTYPE:'MINION',ATK:2,HEALTH:3};
 state.me.board.push(spike,friend);state.me.hand=[attendant];
 const face=power('face',10,64),self=power('self',10,12),setup=power('setup',11),swing=power('swing',12,64);
 const choices=()=>constrainActions(state,[end,face,self,setup,swing]);
 assert.ok(!choices().includes(face)&&!choices().includes(self));
 assert.ok(choices().includes(setup));
 state.me.mana=1;assert.ok(choices().includes(face));
 state.me.mana=2;state.me.board[0].DAMAGE=25;assert.ok(choices().includes(face));
});
