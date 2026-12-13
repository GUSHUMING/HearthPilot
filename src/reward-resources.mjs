// End-of-turn resource witnesses for whole-game self-play. Never inspect the
// resulting enemy turn: it contains a hidden draw, and sometimes a new choice.
import {hero,powerCost} from './sim.mjs';

const idOf=c=>c.cardId??c.raw?.cardId;
const same=(m,n)=>m.kind===n.kind&&m.id===n.id&&m.targetId===n.targetId;
const pending=x=>x.timers?.length||x.secrets?.length||x.secretCount||x.locations||x.sites?.length;
const trigger=/\binspire\b|hero power|unspent mana|unused mana|end of (?:your |the |each |this )?turn|(?:when|after)[^.]*armor/i;

function quiet(s){
  if(!s.game||s.choice||!s.them||pending(s)||pending(s.them))return false;
  if(s.hand.some(c=>c.temp||c.trial||c.prepared))return false;
  if(!(hero(s,'me')?.hp>0&&hero(s,'opp')?.hp>0))return false;
  for(const line of [s.me,s.opp]){
    if(line.some(b=>b.dormant||b.hp<=0||!b.silenced&&(b.module||trigger.test(b.text))))return false;
  }
  return true;
}

function missedArmor(s,legal){
  const p=s.power;
  // Only the basic Armor Up! power. Exclude alternate hero powers, random
  // bullets, spend-all-mana incentives and zero-armor discounts.
  if(p?.name!=='Armor Up!'||p.armor!==2||p.used||p.bullet||p.damage||p.target||
      p.heal||p.gain||p.draw||p.selfHit||p.summon||p.bless||p.cost!==2)return false;
  if(!legal.some(m=>m.kind==='power'&&m.id===p.id&&m.targetId==null))return false;
  if(!quiet(s)||hero(s,'me').cardId!=='HERO_01'||!(s.mana>=powerCost(s)))return false;
  if(s.weapon||s.them.weapon||s.hand.some(c=>idOf(c)==='TOY_907'||
    /(?:unspent|unused) mana|if you (?:have no|don't have any) armor|if you (?:didn't|haven't) use|hero power/i.test(c.text)))return false;
  return true;
}

// Limit the Coin proof to the ordinary Shadow Priest opener with no minions.
// In particular a Warrior can intentionally enable Aftershocks for next turn,
// even when it isn't yet in hand. Warlock may be shaping a discard pool.
const starter=new Set(['SCH_514','SW_448','DS1_233','GVG_009','YOD_032','SW_012','SW_444',
  'SW_446','NX2_019','WW_331','TOY_381','VAC_419','GDB_310','BE_221','BE_223','BE_012']);
export function coinWitness(before,legal,chosen,result){
  if(chosen?.kind!=='play'||!result?.exact||before.turn!==2||before.seat!==1||
    before.power?.id!=='EX1_625t'||before.mana!==1||before.crystals!==1)return null;
  const c=before.hand.find(x=>x.id===chosen.id);
  if(!c||idOf(c)!=='GAME_005'||c.cost!==0||c.raw?.copied||c.raw?.school||
    !legal.some(m=>same(m,chosen))||!legal.some(m=>m.kind==='end'))return null;
  if(!quiet(before)||before.me.length!==1||before.opp.length!==1||before.weapon||before.them.weapon||
    before.hand.length!==6||before.hand.some(x=>x!==c&&!starter.has(idOf(x))))return null;
  const after=result.s;
  if(!after||after.turn!==before.turn||after.seat!==before.seat||after.choice||
    after.mana!==before.mana+1||after.hand.length!==before.hand.length-1||
    after.hand.some(x=>x.id===c.id||!before.hand.some(old=>old.id===x.id)))return null;
  // The simulator creates a fresh hand for each step. Identity restricts this
  // witness to the immediately following action, even if turns or IDs repeat.
  return {hand:after.hand,turn:after.turn,seat:after.seat,mana:after.mana};
}

export function resourceEvent(before,legal,chosen,result,previous=null){
  if(chosen?.kind!=='end'||!result?.exact||!legal.some(m=>same(m,chosen)))return null;
  if(previous&&previous.hand===before.hand&&previous.turn===before.turn&&previous.seat===before.seat&&
      previous.mana===before.mana&&quiet(before))return 'coinWaste';
  if(missedArmor(before,legal))return 'armorMiss';
  return null;
}
