// Training labels only. Never called by the exported policies.
import {hero,hpOf,costOf} from '../src/sim.mjs';
import {boarProbe} from '../src/boarlock-probe.mjs';

const id=c=>c?.raw?.cardId??c?.cardId;
const ready=b=>b.canAttack&&!b.frozen&&!b.rushOnly&&b.attacks<b.maxAttacks;
const threat=b=>b.atk+.24*b.hp+(b.taunt?2:0)+(['GVG_075','TOY_518','SW_446','VAC_507','TTN_429','BE_013'].includes(id(b))?5:0);
const minion=b=>b.type==='MINION'&&b.hp>0&&!b.dormant;
const any=(list,k)=>list.some(x=>id(x)===k);
const priority=(keys,k,fallback=0)=>keys.includes(k)?keys.length-keys.indexOf(k)+10:fallback;
const tutors=['SW_433t3a','KAR_114','ICC_235','CAP_805','CATA_308','DEEP_026','VAC_457','TSC_210','ETC_335','DMF_187','TLC_816'];
const cycle=['BE_721','TOY_519','KAR_711','EX1_145','DMF_515','TSC_916','REV_938','RLK_573','VAC_460','CFM_630'];
export function demonstrate(deck,s,legal){
 if(legal.length===1)return legal[0];
 const foe=hero(s,'opp'),ours=hero(s,'me'),them=s.opp.filter(minion),mine=s.me.filter(minion);
 const meHP=hpOf(ours),danger=them.reduce((n,b)=>n+b.atk,0),mana=s.mana;
 const play=m=>s.hand.find(c=>c.id===m.id);
 const target=m=>[...s.me,...s.opp].find(b=>b.id===m.targetId);
 const can=k=>legal.some(m=>m.kind==='play'&&id(play(m))===k);
 const choose=f=>{
  let top=null,best=-Infinity;
  for(const m of legal){const score=f(m);if(score>best){top=m;best=score}}
  return top??legal[0];
 };
 const lethal=legal.find(m=>m.kind==='attack'&&m.targetId===foe.id&&s.me.find(b=>b.id===m.id).atk>=hpOf(foe));
 if(lethal)return lethal;
 if(deck==='boar'){
  const prior=boarProbe(s,legal);
  const lost=any(s.lostMinions??[],'BE_017'),has=k=>any(s.hand,k),dead=k=>any(s.grave,k);
  if(s.choice){
   if(s.choice.kind==='nzothMastery'||s.choice.kind==='site')return prior;
   return choose(m=>{
    const k=id(s.deck.find(d=>d.entityId===m.id)??play(m));
    const discard=s.choice.kind==='discover';
    return priority([!lost&&!has('BE_017')&&'BE_017',!dead('SW_075')&&!has('SW_075')&&'SW_075',
     !dead('GVG_076')&&!has('GVG_076')&&'GVG_076',!lost&&'CATA_490',!discard&&'UNG_830',
     'EDR_485','WW_441','BAR_910','LOOT_017','Story_09_RitualofDoom','BT_300'],k);
   });
  }
  if(s.weapon?.cardId==='SW_075t'||prior.kind==='use')return prior;
  if(any(mine,'UNG_830')&&lost&&dead('GVG_076')&&dead('SW_075')&&prior.kind==='play')return prior;
  if(!lost&&has('BE_017')){
   const occ=legal.find(m=>m.kind==='play'&&id(play(m))==='CATA_490'&&s.hand.some(x=>x.id===m.targetId&&id(x)==='BE_017'));
   if(occ)return occ;
   if(danger>=4&&can('TTN_463'))return legal.find(m=>m.kind==='play'&&id(play(m))==='TTN_463');
  }
  if(danger>=4||danger>=meHP-2){
   const aoe=legal.find(m=>m.kind==='play'&&id(play(m))==='ICC_041'&&[...them,...mine].some(b=>b.hp===1))
       ??legal.find(m=>m.kind==='play'&&id(play(m))==='BAR_910'&&id(target(m))!=='UNG_830')
       ??legal.find(m=>m.kind==='play'&&id(play(m))==='MIS_027'&&target(m)?.id===them[0]?.id);
   if(aoe)return aoe;
  }
  if(prior.kind==='end'||prior.kind==='power'||id(play(prior))==='GAME_005'){
   const m=legal.find(m=>m.kind==='play'&&id(play(m))==='CAP_404'&&s.crystals<=5)??legal.find(m=>m.kind==='play'&&id(play(m))==='CATA_490'&&['WW_441','BT_300'].includes(id(s.hand.find(x=>x.id===m.targetId))));
   if(m)return m;
  }
  return prior;
 }
 const priest=deck==='guidance',rogue=deck==='miracle';
 const big=b=>['TTN_429','BE_013'].includes(id(b));
 const draw=s.hand.length<9,combo=!!s.turnPlays;
 if(s.choice){
  const kind=s.choice.kind;
  if(kind==='wildAdapt')return choose(m=>priority(['windfury','attack','ds','stats','taunt','health','elusive'],m.id));
  if(kind==='wildAya')return choose(m=>priority(['JAIL_504t','JAIL_504t2','JAIL_504t3'],m.id));
  if(kind==='glare'||kind==='wildErase')return choose(m=>threat(s.opp.find(x=>x.id===m.id)));
  if(kind==='wildSphere'){
   const first=s.deck.find(d=>d.entityId===legal[0].id);
   return big(first)||first.COST>mana+2?legal[1]:legal[0];
  }
  return choose(m=>{
   const c=kind==='wildRes'?s.grave.find(x=>x.id===m.id):s.deck.find(d=>d.entityId===m.id);
   const k=id(c)??m.id;
   if(kind==='wildRes')return priority(['BE_013','TTN_429','SW_433t3'],k,c?.maxHp??0);
   if(kind==='wildPendant')return priority(meHP<14?['BE_013','TTN_429']:['KAR_114','TTN_429'],k);
   if(kind==='wildLegend')return priority(['TTN_429','BE_013','BE_557','TSC_908'],k);
   if(kind==='wildPriest')return priority(['Slime \'em!',"Medivh's Triumph",'Shadow Essence','Rest in Peace','Palm Reading'],k);
   return priority(rogue?cycle:tutors,k)+(c?.COST<=mana?2:0);
  });
 }
 const prep=s.hand.some(c=>c.type==='SPELL'&&costOf(s,c)>=2&&costOf(s,c)<=mana+2);
 const plusOne=s.hand.some(c=>costOf(s,c)===mana+1);
 const swinging=mine.filter(ready).reduce((n,b)=>n+b.atk,0);
 const clear=them.length>0&&danger>=4&&(!mine.some(big)||danger>=meHP);
 return choose(m=>{
  const t=target(m),friend=t?.side==='me',c=play(m),k=id(c);
  if(m.kind==='end')return 0;
  if(m.kind==='power')return rogue?(s.weapon?-5:3):priest?(meHP<30?4:1):6;
  if(m.kind==='trade')return k==='DED_004'?(s.weapon||!them.length?16:5):9;
  if(m.kind==='attack'){
   const b=s.me.find(x=>x.id===m.id);
   if(t===foe)return (rogue||!priest&&b===ours?56:28)+(swinging>=hpOf(foe)?60:0);
   if(b===ours&&t.atk>=meHP)return -40;
   const kill=b.atk>=t.hp&&!t.ds;
   return (kill?29:9)+(b.rushOnly?17:0)+threat(t)+(b.hp>t.atk||b.ds?3:0)-b.atk*.45+(b===ours&&s.weapon?.cardId==='DEEP_014'?25:0);
  }
  if(m.kind==='use'){
   if(m.ability===2)return 85+threat(t);
   if(m.ability===1)return friend&&big(t)?90:40+t.atk+t.hp;
   if(m.ability===3)return 68;
   return ({BE_013t1:hpOf(foe)<=6?125:67,BE_013t2:mine.length>2?64:4,BE_013t3:83,BE_013t4:71})[m.targetId]??12;
  }
  if(m.kind!=='play')return 1;
  const cost=costOf(s,c);
  if(k==='GAME_005'||k==='CFM_630')return plusOne||rogue&&(!combo||mana<=1||can('KAR_711'))?46:-4;
  if(rogue){
   if(k==='RLK_573'||k==='VAC_460'){
    const n=k==='RLK_573'?1:2;
    if(friend)return -25;
    return (combo?52:12)+(t===foe?(hpOf(foe)<=n?125:0):t.hp<=n?13+threat(t):1);
   }
   if(k==='DMF_519')return !t?2:friend?-25:combo&&s.turnPlays>=t.hp?60+threat(t):17;
   if(k==='EX1_144'||k==='ETC_076'){
    if(ready(t))return -12;
    if(k==='ETC_076'&&t.atk>=5&&them.length)return 39;
    return id(t)==='DMF_519'&&them.length&&mana?31:id(t)==='BE_721'&&s.comboCount>=3?26:-9;
   }
   if(k==='EX1_145')return prep&&!s.nextPrep?76:-7;
   if(k==='KAR_711'||k==='BE_721'||k==='TOY_519')return cost===0?73:cost<=2?48:33;
   if(k==='TSC_916'||k==='DMF_515')return combo?54:17;
   return ({REV_938:57,DEEP_014:s.weapon?7:50,DED_004:s.weapon?-4:24,JAIL_504:45,TLC_515:30,JAIL_504t:80,JAIL_504t2:70,JAIL_504t3:65})[k]??18;
  }
  if(priest){
   if(k==='SCH_302')return !friend?-50:big(t)?89:17;
   if(k==='CAP_805')return clear?64:danger>=3&&!mine.length?18:-20;
   if(k==='CATA_308')return danger>1&&them.length>=mine.length?67:-3;
   if(k==='SW_441')return them.some(x=>x.taunt||x.ds||threat(x)>6)?23:-1;
   if(k==='VAC_457'||k==='ICC_213')return s.grave.some(big)?83:s.grave.length&&k==='ICC_213'?17:-9;
   return ({SW_433:110,SW_433t3:89,SW_433t3a:200,KAR_114:81,BE_013:88,TTN_429:87,ICC_235:80,
    CAP_805t:s.slimePile?.length?77:-9,TSC_210:53,DMF_187:47,DEEP_026:meHP<19?48:6,
    ETC_335:49,SCH_259:s.weapon?-2:28,TLC_816:draw?28:3,LEG_CS3_028:32,UNG_029:30})[k]??20;
  }
  if(['BT_025','GDB_138','UNG_961'].includes(k)){
   if(!friend)return -80;
   return (cost===0?75:42)+(ready(t)?12:0)+(id(t)==='TID_098'&&draw?15:0)+(t.ds?4:0)+t.hp*.15;
  }
  if(k==='WW_051')return s.hand.some(x=>id(x)==='WW_336'&&mana>=cost+costOf(s,x)-3)?86:them.length>=2&&mana>=4?13:-4;
  if(k==='WW_336')return danger>=3||them.length>=2||hpOf(foe)<=3?81:5;
  return ({BT_020:92,GDB_726:s.weapon?23:80,ETC_418:54,GDB_728:58,BOT_909:60,BAR_873:57,
   TID_098:51,TID_077:cost===0?89:47,GDB_137:cost===0?74:35,ICC_820:52,
   VAC_507:53,JAM_006:24,GIL_203:10})[k]??16;
 });
}
