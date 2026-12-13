// Witnesses are per seat, per game. The rules depend only on visible
// transitions, never on a successful random resurrection or the next draw.
import {hero,hpOf} from './sim.mjs';
import {boarDeaths} from './boarlock.mjs';

const card=c=>c?.raw?.cardId??c?.cardId;
const same=(a,b)=>a.kind===b.kind&&a.id===b.id&&a.targetId===b.targetId;
const alive=s=>hero(s,'me')?.hp>0&&hero(s,'opp')?.hp>0;
const sword='SW_075t',nzoth='BE_017',dino='UNG_830';

function cleanDiscard(s,legal,m,next){
  // A chosen discard, not an automatic loss, a random tie or a site that
  // draws hidden cards. Keep an actual Dinomancer in hand to exploit the
  // clean pool. Don't reward feeding multiple minions into it.
  if(s.lostMinions?.length||s.weapon?.cardId===sword||boarDeaths(s)>=10)return false;
  const source=s.hand.find(c=>c.id===m.id),lost=s.hand.find(c=>c.id===m.targetId);
  if(card(source)!=='CATA_490'||card(lost)!==nzoth||lost.temp||lost.raw?.copied)return false;
  const held=s.hand.find(c=>card(c)===dino&&!c.temp);
  if(!held||!legal.some(a=>a.kind==='play'&&a.id===m.id&&a.targetId===held.id))return false;
  // An active Skipper may alter the rest of the board, including chained
  // Deathrattles. Require an ordinary, unambiguous Battlecry here.
  if(s.me.some(b=>b.cardId==='YOD_022'&&!b.silenced&&!b.dormant))return false;
  return next.lostMinions?.length===1&&card(next.lostMinions[0])===nzoth&&
    next.lostMinions[0].entityId===lost.id&&next.discardCount===s.discardCount+1&&
    next.hand.length===s.hand.length-2&&!next.hand.some(c=>c.id===lost.id)&&
    next.hand.some(c=>c.id===held.id&&card(c)===dino)&&next.me.some(b=>b.id===source.id&&b.hp>0);
}

function activated(s,m,next){
  if(s.weapon?.cardId!==sword||s.weapon.durability<=0||boarDeaths(s)<10)return false;
  const h=hero(s,'me'),enemy=hero(s,'opp'),after=hero(next,'me');
  // Reward the first confirmed direct swing and mana destruction, not
  // equipping, repeating the loop, hitting a shield, or triggering a secret.
  const remaining=s.weapon.durability-1;
  return m.id===h.id&&m.targetId===enemy.id&&after.attacks===h.attacks+1&&
    (remaining===0?!next.weapon:next.weapon?.cardId===sword&&next.weapon.durability===remaining)&&
    hpOf(hero(next,'opp'))<hpOf(enemy)&&s.them.crystals>0&&next.them.crystals===0;
}

export function deckEvent(before,legal,chosen,result,memo,profile){
  if(profile!=='warlock-boar'||!before.game||before.choice||!result?.exact||
      !['play','attack'].includes(chosen?.kind))return null;
  if(before.them.secretCount||before.them.secrets?.length||!legal.some(m=>same(m,chosen))||
      !legal.some(m=>m.kind==='end'))return null;
  const next=result.s;
  if(!next||next.turn!==before.turn||next.seat!==before.seat||next.choice||!alive(before)||!alive(next))return null;
  if(chosen.kind==='attack'&&!memo.comboOnline&&activated(before,chosen,next)){
    memo.comboOnline=true;
    return 'comboOnline';
  }
  if(chosen.kind==='play'&&!memo.comboOnline&&!memo.comboProgress&&cleanDiscard(before,legal,chosen,next)){
    memo.comboProgress=true;
    return 'comboProgress';
  }
  return null;
}
