// A second curriculum for the combo decks. Preserve scarce pieces and pay
// attention to the board before tapping or spending a Coin.
import {hero,hpOf,costOf} from '../src/sim.mjs';
import {boarDeaths} from '../src/boarlock.mjs';
import {demonstrate} from './wild-focus-teacher.mjs';

const id=x=>x?.raw?.cardId??x?.cardId;
const minion=x=>x.type==='MINION'&&x.hp>0&&!x.dormant;
export function refine(deck,s,legal){
 const initial=demonstrate(deck,s,legal);
 if(legal.length===1)return initial;
 const c=m=>s.hand.find(x=>x.id===m.id);
 const target=m=>s.me.find(x=>x.id===m.targetId)??s.hand.find(x=>x.id===m.targetId)??s.opp.find(x=>x.id===m.targetId);
 const enemy=s.opp.filter(minion),danger=enemy.reduce((n,x)=>n+x.atk,0);
 const hp=hpOf(hero(s,'me')),mana=s.mana;
 const get=k=>legal.find(m=>m.kind==='play'&&id(c(m))===k);
 const has=k=>s.hand.some(x=>id(x)===k);
 const finish=legal.find(m=>m.kind==='end');
 if(deck==='miracle'){
  if(s.choice)return initial;
  const coin=m=>['GAME_005','CFM_630'].includes(id(c(m)));
  const alt=legal.filter(m=>m.kind!=='play'||!coin(m)&&id(c(m))!=='EX1_145');
  const needed=s.hand.some(x=>costOf(s,x)===mana+1&&!['EX1_144','ETC_076','RLK_567'].includes(id(x)));
  const discount=s.hand.some(x=>['KAR_711','TOY_519'].includes(id(x))&&costOf(s,x)<=mana+2);
  const combo=!s.turnPlays&&s.hand.some(x=>x.raw&&['DMF_515','TSC_916','RLK_573','VAC_460'].includes(id(x))&&costOf(s,x)<=mana+1);
  if(coin(initial)&&!needed&&!discount&&!combo)return demonstrate(deck,s,alt);
  if(id(c(initial))==='EX1_145'&&!(s.hand.some(x=>x.type==='SPELL'&&costOf(s,x)>=2&&costOf(s,x)<=mana+2)))return demonstrate(deck,s,alt);
  if(initial.kind==='attack'&&initial.id===hero(s,'me').id){
   const removals=legal.filter(m=>m.kind==='attack'&&m.id===initial.id&&target(m).type==='MINION'&&target(m).hp<=s.weapon?.atk&&target(m).atk<hp);
   if(removals.length)return removals.sort((a,b)=>target(b).atk-target(a).atk)[0];
  }
  if(initial.kind==='attack'&&initial.id!==hero(s,'me').id&&initial.targetId!==hero(s,'opp').id){
   const face=legal.find(m=>m.kind==='attack'&&m.id===initial.id&&target(m).type==='HERO');
   if(face&&s.me.find(b=>b.id===initial.id).atk>=5&&danger<hp-4)return face;
  }
  return initial;
 }
 if(deck!=='boar')return initial;
 const pig='SW_075',sheep='GVG_076',dino='UNG_830',nz='BE_017',dry='EDR_485';
 const dead=k=>s.grave.some(b=>id(b)===k),body=k=>s.me.some(b=>id(b)===k);
 const lost=s.lostMinions?.some(x=>id(x)===nz);
 const ready=dead(pig)&&dead(sheep)&&lost;
 const discard=['BT_300','WW_441'];
 const wish=[!lost&&!has(nz)&&nz,!dead(pig)&&!has(pig)&&pig,!dead(sheep)&&!has(sheep)&&sheep,!has(dino)&&dino];
 const first=(keys,lookup)=>keys.filter(Boolean).map(k=>legal.find(m=>lookup(m)===k)).find(Boolean);
 if(s.choice){
  if(s.choice.kind==='site')return first([!lost&&nz,...discard,dead(pig)&&pig,dead(sheep)&&sheep,'TSC_908','CAP_404','MIS_027','WON_103','ICC_041'],m=>id(c(m)))??initial;
  if(s.choice.kind==='nzothMastery')return initial;
  const temp=s.choice.kind==='discover';
  const need=[wish[0],temp&&'BT_300',temp&&'WW_441',wish[1],wish[2],!temp&&wish[3],
   !lost&&'CATA_490',!lost&&'TTN_463',!lost&&dry, ...discard,'LOOT_017','Story_09_RitualofDoom','BAR_910','WW_092'];
  return first(need,m=>id(s.deck.find(x=>x.entityId===m.id)))??initial;
 }
 if(s.weapon?.cardId==='SW_075t'||boarDeaths(s)>=10)return initial;
 if(ready&&dead(dino)&&initial.kind==='use')return initial;
 const sacrifice=(key,k)=>legal.find(m=>m.kind==='play'&&id(c(m))===key&&id(target(m))===k);
 const destroy=k=>(hp<=24&&sacrifice('LOOT_017',k))||(danger>=3&&sacrifice('BAR_910',k))||sacrifice('Story_09_RitualofDoom',k)||sacrifice('BAR_910',k)||sacrifice('LOOT_017',k);
 if(ready&&body(dino)&&destroy(dino))return destroy(dino);
 if(ready&&get(dino))return get(dino);
 const swing=legal.find(m=>m.kind==='attack'&&target(m).type==='MINION'&&
  [pig,sheep,dry].includes(id(s.me.find(b=>b.id===m.id)))&&target(m).atk>=s.me.find(b=>b.id===m.id).hp);
 if(swing)return swing;
 if(!lost&&has(nz)&&get('TTN_463')&&danger>=3)return get('TTN_463');
 if(hp<=22){
  for(const k of [sheep,pig,dry,'CATA_490','TSC_908'])if(sacrifice('LOOT_017',k))return sacrifice('LOOT_017',k);
 }
 if(body(sheep)&&danger>=3&&destroy(sheep))return destroy(sheep);
 if(danger>=3&&get('ICC_041')&&[...enemy,...s.me.filter(minion)].some(x=>x.hp===1))return get('ICC_041');
 if(danger>=4){
  const clear=legal.find(m=>m.kind==='play'&&id(c(m))==='BAR_910'&&id(target(m))!==dino)
   ??legal.find(m=>m.kind==='play'&&id(c(m))==='MIS_027'&&target(m)?.id===enemy[0]?.id);
  if(clear)return clear;
  if(get('TTN_463')&&(has('BT_300')||!has(dino)||hp<=danger+2))return get('TTN_463');
 }
 if(!lost&&sacrifice('CATA_490',nz))return sacrifice('CATA_490',nz);
 if(s.hand.length<9){
  for(const k of discard)if(sacrifice('CATA_490',k))return sacrifice('CATA_490',k);
 }
 for(const k of [!lost&&!has(nz)&&dry,!dead(pig)&&pig,!dead(sheep)&&sheep].filter(Boolean)){
  if(body(k)&&destroy(k))return destroy(k);
  if(!body(k)&&get(k))return get(k);
 }
 if(!lost&&has(nz)&&get('TTN_463'))return get('TTN_463');
 if(initial.kind==='use'&&initial.targetId==null)return initial;
 if(s.hand.length<9&&get('TLC_451'))return get('TLC_451');
 if(s.hand.length<9&&get('WW_092')&&(has(dino)||s.deck.length>9))return get('WW_092');
 if(get('WON_103')&&s.hand.length>=2)return get('WON_103');
 if(get('CAP_404')&&s.crystals<=5)return get('CAP_404');
 if(get('GAME_005')&&s.hand.some(x=>costOf(s,x)===mana+1&&x.type!=='MINION'))return get('GAME_005');
 if(initial.kind==='power'&&hp<=danger+6)return finish;
 if(id(c(initial))==='GAME_005')return finish;
 return initial;
}
