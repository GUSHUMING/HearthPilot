// A small, honest simulator for the part of a turn that is arithmetic.
//
// Jev scores one option at a time, so a turn that needs three attacks in the right order -- kill
// the Taunt, then go face -- exists in none of its options. The answer is not more prose; it is
// to compute the sequences and hand Jev whole plans to choose between. That needs a model of what
// each step does, and the model must never pretend: a step it cannot predict is marked inexact,
// the plan ends there, and the turn is re-planned from the real board after it.
//
// Exact in the supported subset: combat arithmetic, fixed bodies/buffs, unique
// lowest/highest discards summoning Walking Dead/Golem/Spiders and Duke growth.
// Unknown draws, ties, random damage/summons, choices and unmodelled triggers stop the plan.

import {textOf,heroAttackGain,ignoresTaunt,immediateDraws} from './mechanics.mjs';
import {drawImpact} from './draw-risk.mjs';
import {wildModel,wildTargets,wildCost,wildSeatKeys,createWildRules} from './wild-meta.mjs';
import {assessEffect} from './effect-state.mjs';
import {discardModel,discardGrowth} from './discard-model.mjs';
import {addNzothMoves,boarDeaths,boarSpell,hasRattle,nzothTargets} from './boarlock.mjs';
import {matchupObjective} from './matchup-objective.mjs';
import {highlanderModel,singleton,finley,removeTop,discountBottom,loadBullet,boomboss,explode,feedHamm,constellations} from './highlander.mjs';
import {active as activePirateEffect,count as pirateEffects,pirate,pirateModel,applauseDraws,captains} from './pirate-warrior.mjs';
import {shipHit,volley as pirateVolley} from './pirate-damage.mjs';
const flat=t=>textOf({text:t});
const on=(c,tag)=>c?.[tag]===1||c?.[tag]==='1';
const num=v=>Number(v??0);
const cost=c=>num(c?.COST??c?.baseCost);
const silenced=c=>on(c,'SILENCED');
// A keyword counts when the tag says so, or -- for a card whose tags are not set yet -- its text.
// Only the keyword list the text opens with is the card's own: Sickly Grimewalker's "give it
// Poisonous" made the 2/4 itself Poisonous, so the Duke never attacked it (10-05 batch, game 1,
// turn 5). Power.log omits tags whose value is 0, so on the board this fallback is the common case.
const OWN_KEYWORDS=/^(?:\s*(?:taunt|rush|charge|divine shield|windfury|mega-windfury|stealth|poisonous|lifesteal|reborn|elusive|magnetic|tradeable|echo|twinspell|spell damage \+\d+|colossal \+\d+)\s*[.,]?\s*(?:and\b)?)+/i;
// The tag and the silence are read every time; only what the text says is kept, per text and word.
const OWN_KW=new Map();
const ownKeyword=(text,word)=>{
  let byText=OWN_KW.get(word);
  if(!byText)OWN_KW.set(word,byText=new Map());
  let v=byText.get(text);
  if(v===undefined){
    v=new RegExp(`\\b${word}\\b`,'i').test(flat(text).replace(/all friendly attacks ignore taunt\.?/i,'').match(OWN_KEYWORDS)?.[0]??'');
    if(byText.size>=20000)byText.clear();
    byText.set(text,v);
  }
  return v;
};
const kw=(c,tag,word)=>c?.[tag]!=null?on(c,tag):(!silenced(c)&&ownKeyword(c?.text,word));

// Things that happen in combat the model does not follow. Any of them on a participant makes the
// swing inexact. Deathrattle and Reborn only matter when the body actually dies.
// Match the event before the comma, not its reward: Mana Wyrm's
// "Whenever you cast a spell, gain +1 Attack" does not trigger during combat.
const COMBAT_TRIGGER=/\b(?:after|whenever|when)\b[^.,]*\b(?:attacks?|damaged?|dies|die|destroy|kills?)\b|\boverkill\b|\bfrenzy\b|\bhonorable kill\b|\bspellburst\b/i;
const ON_DEATH=/\bdeathrattle\b|\breborn\b/i;
// Text a card hands to others sits in quotes: Braingill's Battlecry gives Murlocs "Deathrattle:
// Draw a card." and has none itself. Reading it as its own Deathrattle cut every plan that killed it.
const ownText=t=>(t??'').replace(/"[^"]*"/g,'');
// An enemy whose every effect is "draw a card" only grows their hand: the board stays exact.
// Treating Chillfallen Baron and Acolyte of Death as unpredictable ended every plan at the first
// kill, so the menu never held the clear "1/1 Rush takes one, Duke the other" (10-05, game 5, turn 6).
const DRAW_CLAUSE=/(?:(?:battlecry and )?deathrattle|battlecry|(?:after|whenever) [^.,:]*):?,?\s*draw (?:a|\d+) cards?\.?/gi;
const enemyDrawOnly=b=>{const t=ownText(b?.text);return b?.side==='opp'&&!!t.match(DRAW_CLAUSE)&&!t.replace(DRAW_CLAUSE,'').trim()};
// Chronoclaws: the swing is plain arithmetic; only the hand changes, and predictably so.
const DISCARD_HIGH=/^after your hero attacks, discard your highest cost card\.?$/i;

export function body(c,side){
  const hp=num(c.HEALTH??c.baseHealth)-num(c.DAMAGE);
  return {id:c.entityId,cardId:c.cardId,effectAssessment:assessEffect(c,{zone:'PLAY'}),side,type:c.CARDTYPE,name:c.name,text:silenced(c)?'':flat(c.text),
    ...(c.module?{module:c.module}:{}),
    atk:num(c.ATK??c.baseAttack),hp,maxHp:num(c.HEALTH??c.baseHealth),armor:num(c.ARMOR),
    legendary:!!c.legendary,
    race:c.race??null,
    ...(c.races?.length>1?{races:c.races}:{}),
    taunt:kw(c,'TAUNT','taunt'),ds:on(c,'DIVINE_SHIELD'),stealth:on(c,'STEALTH'),
    poison:kw(c,'POISONOUS','poisonous'),lifesteal:kw(c,'LIFESTEAL','lifesteal'),
    windfury:kw(c,'WINDFURY','windfury'),rush:kw(c,'RUSH','rush'),ignoreTaunt:ignoresTaunt(c),
    reborn:kw(c,'REBORN','reborn'),
    exhausted:on(c,'EXHAUSTED'),
    zeroReady:c.CARDTYPE==='MINION'&&num(c.ATK??c.baseAttack)===0
      &&(c.EXHAUSTED===0||c.EXHAUSTED==='0')&&!on(c,'FROZEN')&&!on(c,'DORMANT'),
    dormant:on(c,'DORMANT'),immune:on(c,'IMMUNE'),frozen:on(c,'FROZEN'),elusive:on(c,'ELUSIVE'),
    attacks:num(c.NUM_ATTACKS_THIS_TURN)};
}

// The planning view of a public state. `canAttack` and `targets` come from the game's own options
// at the start, because only the game knows about summoning sickness, Rush and odd restrictions.
// `full` (eval-sim-fidelity.mjs only) also models the cards the live search leaves out on purpose:
// Discovers, targeted burn with a random discard, locations and their activation. Most of these
// steps are inexact; they exist so a replay or a rollout can take them, not so a plan can run past them.
export function fromState(state,actions=[],{full=false}={}){
  // A minion at 0 Health is already dead; the log just has not moved it to the graveyard yet.
  const live=b=>b.type==='HERO'||b.hp>0;
  const mine=(state.me.board??[]).filter(c=>['MINION','HERO'].includes(c.CARDTYPE)).map(c=>body(c,'me')).filter(live);
  const theirs=(state.opponent.board??[]).filter(c=>['MINION','HERO'].includes(c.CARDTYPE)).map(c=>body(c,'opp')).filter(live);
  recalcAuras({me:mine,opp:theirs});
  const weapon=(state.me.board??[]).find(c=>c.CARDTYPE==='WEAPON');
  const locations=(state.me.board??[]).filter(c=>c.CARDTYPE==='LOCATION').length;
  const t0=new Map();
  for(const a of actions)if(a.targetId!=null&&mine.some(b=>b.id===a.entityId)){
    if(!t0.has(a.entityId))t0.set(a.entityId,new Set());
    t0.get(a.entityId).add(a.targetId);
  }
  const oppHero=theirs.find(b=>b.type==='HERO');
  const tauntUp=theirs.some(guards);
  for(const b of mine){
    b.canAttack=t0.has(b.id);
    b.targets=t0.get(b.id)??new Set();
    // Rush on its first turn: may swing at minions only. Visible directly when nothing guards the
    // hero; behind a Taunt it cannot be told, so a Rush body is assumed to be the rush-only kind.
    b.rushOnly=b.canAttack&&!!oppHero&&!b.targets.has(oppHero.id)&&(!tauntUp||b.rush);
    b.maxAttacks=b.windfury?2:1;
  }
  const plays=new Set(actions.filter(a=>a.type!=='TRADE'&&a.targetId==null&&(state.me.hand??[]).some(c=>c.entityId===a.entityId)).map(a=>a.entityId));
  // A battlecry that discards a chosen card is offered once per hand target.
  const inHand=id=>(state.me.hand??[]).some(c=>c.entityId===id);
  for(const a of actions)if(a.targetId!=null&&inHand(a.entityId)&&inHand(a.targetId))plays.add(a.entityId);
  // Game 19 (2026-09-29), turn 14: on a full board the game offers no minion from hand, so Duke of
  // Below, 16/16 Rush, was never searched; a 1/1 popping Taelan's shield would have made the room.
  // A minion the mana covers is playable once a death frees a slot (moves() checks the room).
  if(mine.filter(b=>b.type==='MINION').length+locations>=7)
    for(const c of state.me.hand??[])if(c.CARDTYPE==='MINION'&&cost(c)<=num(state.me.mana))plays.add(c.entityId);
  const aims=new Map(),sites=[];
  if(full){
    for(const a of actions)if(a.type!=='TRADE'&&inHand(a.entityId)){
      plays.add(a.entityId);
      if(a.targetId!=null&&!inHand(a.targetId))aims.set(a.entityId,[...(aims.get(a.entityId)??[]),a.targetId]);
    }
    for(const c of state.me.board??[])if(c.CARDTYPE==='LOCATION')
      sites.push({...weaponBody(c),ready:actions.some(a=>a.entityId===c.entityId)});
  }
  const hp=(state.me.board??[]).find(c=>(heroAttackGain(c)>0||immediateDraws(c,state)>0)
    &&actions.some(a=>a.entityId===c.entityId&&a.targetId==null));
  return {objective:matchupObjective(state),mana:num(state.me.mana),hand:(state.me.hand??[]).map(c=>handCard(c,plays.has(c.entityId))),
    me:mine,opp:theirs,weapon:weapon?weaponBody(weapon):null,
    power:hp?{id:hp.entityId,name:hp.name,cost:cost(hp),gain:heroAttackGain(hp),draw:immediateDraws(hp,state),
      selfHit:Number(/take \$?(\d+)\s*damage/i.exec(flat(hp.text))?.[1]??0),used:on(hp,'EXHAUSTED')}:null,
    drawState:{me:{deckCount:state.me.deckCount,fatigue:state.me.fatigue,drawHazards:state.me.drawHazards}},
    locations,tauntAtStart:tauntUp,faceDealt:0,nextToken:0,...(full?{full,aims,sites}:{})};
}

export const handCard=(c,playable)=>({id:c.entityId,name:c.name,type:c.CARDTYPE,cost:cost(c),text:flat(c.text),
  atk:num(c.ATK??c.baseAttack),hp:num(c.HEALTH??c.baseHealth),raw:c,playable});
const weaponBody=c=>({id:c.entityId,cardId:c.cardId,name:c.name,text:flat(c.text),atk:num(c.ATK??c.baseAttack),
  durability:c.HEALTH!=null||c.baseHealth!=null?num(c.HEALTH??c.baseHealth)-num(c.DAMAGE)
    :c.DURABILITY!=null?num(c.DURABILITY):null});
const clone=s=>({...s,hand:s.hand.map(c=>({...c})),me:s.me.map(b=>({...b})),opp:s.opp.map(b=>({...b})),
  weapon:s.weapon&&{...s.weapon},power:s.power&&{...s.power},
  ...(s.them?{them:{...s.them,weapon:s.them.weapon&&{...s.them.weapon}}}:{})});
const room=s=>7-s.me.filter(b=>b.type==='MINION').length-s.locations;
const guards=b=>b.type==='MINION'&&b.taunt&&!b.stealth&&!b.dormant;
export const hero=(s,side)=>(side==='me'?s.me:s.opp).find(b=>b.type==='HERO');
export const hpOf=b=>b?b.hp+b.armor:0;

// What a card from hand does, if the model can say exactly. null means: not a plan step.
const KEYWORDS=/\b(?:taunt|rush|charge|divine shield|windfury|stealth|poisonous|lifesteal)\b/gi;
const BUFF=/^give your (other )?minions \+(\d+)\/\+(\d+)\.?$/i;
const IGNORABLE=/^shuffle [^.]* into your deck\.?$/i;         // deck contents are not on the board
const DISCARD_LOW=/^discard your lowest cost card\.?$/i;
// Battlecries whose whole effect is fixed: summon N plain X/Y tokens (keywords allowed), and a
// flat hit to your own hero. Anything else in the text -- "for your opponent", "for each", a
// random or conditional clause -- leaves the minion unmodelled.
const COUNT={a:1,an:1,one:1,two:2,three:3};
const SUMMON=/^battlecry: summon (a|an|one|two|three) (\d+)\/(\d+) [a-z' -]+?(?: with ((?:(?:taunt|rush|divine shield|poisonous|lifesteal|windfury|stealth)(?:,? and |, | )?)+))?\.?$/i;
const CHOOSE_DISCARD=/battlecry: choose a card in your hand to discard\.?/i;
const SELF_HIT=/^deal (\d+) damage to your hero\.?$/i;
// Entropic Continuity, Twilight Timehopper, Tachyon Barrage: Shreds of Time go into the deck.
const SHREDS=/^(?:battlecry: )?shuffle (\d+|a|an|one|two|three) shreds? of time into your deck\.?$/i;
const SHRED_NOTE=/^when drawn, deal \d+ damage to your hero\.?$/i;  // the Shred's own text, reminded
// A spell whose whole effect is Armor (decks/warrior: Safety Goggles and anything like it).
const GAIN_ARMOR=/^gain (\d+) armor\.(?: costs \(0\) if you don't have any armor\.)?$/i;
const shredCount=m=>COUNT[m[1].toLowerCase()]??Number(m[1]);
export function cardModel(c){
  if(c.type==='SPELL'&&/^gain 1 mana crystal this turn only\.?$/i.test(c.text))return {kind:'mana',gain:1};
  if(c.type==='SPELL'){
    // decks/warrior-c2 (2026-12-11): Brawl is the one random card of the set. The live rule layer must
    // recognise it so a live plan meets it and stops with exact:false (applyStep's brawl() refuses to
    // pick the survivor without s.game) instead of leaving the card silently unmodelled. The other
    // sweepers are deterministic and stay in gameModel (self-play) for this batch.
    if(/^destroy all minions except one\.\s*\(chosen randomly\)\.?$/i.test(c.text))return {kind:'brawl'};
    const d=discardModel(c);
    if(d.kind==='randomBodies')return {kind:'randomSummon',n:d.n,cost:d.cost};
  }
  // Kayn's continuous aura is recalculated from the surviving board after every swing.
  if(c.type==='MINION'&&/^charge\s+all friendly attacks ignore taunt\.?$/i.test(c.text))return {kind:'minion'};
  // Equip itself is deterministic; Scythe's generated card makes its later swing terminal.
  // Game 16 (2026-09-29), turn 16: Chronoclaws in hand was left out of the search, which then
  // missed ten damage of lethal. Its discard is simulated on the swing, like an equipped one.
  if(c.type==='WEAPON'&&(!c.text||/^after your hero attacks, get a void soul\.?$/i.test(c.text)||DISCARD_HIGH.test(c.text)))return {kind:'weapon'};
  if(c.type==='MINION'){
    let summon=null,selfHit=0,shreds=0;
    // Duke of Below: the growth is already in the tags, so it is a statline, not an effect.
    let text=c.text.replace(/\b(?:has|gains) \+\d+\/\+\d+ for each card you'?ve discarded this game\.?/i,'');
    if(discardModel(c).kind==='body')text=text.replace(/If you discard this minion, summon it\.?/i,'');
    // Ocular Occultist: the discard is the player's pick, carried by the step's targetId.
    const pick=CHOOSE_DISCARD.test(text);
    text=text.replace(CHOOSE_DISCARD,'');
    for(const p of text.split(/(?<=\.)\s+/).filter(Boolean)){
      const m=/\b(?:for|each|if|random|opponent)\b/i.test(p)?null:SUMMON.exec(p);
      if(m&&!summon){summon={n:COUNT[m[1].toLowerCase()],atk:Number(m[2]),hp:Number(m[3]),with:(m[4]??'').toLowerCase()};continue}
      const h=SELF_HIT.exec(p);
      if(h){selfHit+=Number(h[1]);continue}
      const sh=SHREDS.exec(p);
      if(sh){shreds+=shredCount(sh);continue}
      if(shreds&&SHRED_NOTE.test(p))continue;
      if(p.replace(KEYWORDS,'').replace(/[\s.,]/g,''))return null;
    }
    return {kind:'minion',...(summon?{summon}:{}),...(selfHit?{selfHit}:{}),...(shreds?{shreds}:{}),...(pick?{chooseDiscard:true}:{})};
  }
  if(c.type!=='SPELL')return null;
  const g=GAIN_ARMOR.exec(c.text);
  if(g)return {kind:'armor',n:Number(g[1])};
  if(/^draw (?:a|an|one|two|three|\d+) cards?\.(?: they are temporary\.| at the end of turn, discard them\.)?$/i.test(c.text))
    return {kind:'draw',n:immediateDraws(c.raw)};
  const parts=c.text.split(/(?<=\.)\s+/).filter(Boolean);
  let buff=null,discard=false,shreds=0;
  for(const p of parts){
    const m=BUFF.exec(p);
    if(m){buff={other:!!m[1],atk:Number(m[2]),hp:Number(m[3])};continue}
    if(DISCARD_LOW.test(p)){discard=true;continue}
    const sh=SHREDS.exec(p);
    if(sh){shreds+=shredCount(sh);continue}
    if(IGNORABLE.test(p))continue;
    return null;
  }
  return buff?{kind:'buff',...buff,discard,...(shreds?{shreds}:{})}:null;
}
// Rule-release searches only (rule-release.mjs, s.additive): a minion whose battlecry draws is a
// body plus unknown cards, like Platysaur ("Battlecry: Draw a card. Deathrattle: Discard it.").
// The ordinary search leaves it unmodelled. Its Deathrattle is the death check's business: a
// trade that kills it already ends the plan there.
const BATTLECRY_DRAW=/^battlecry: draw (a|an|one|two|three) cards?\.?$/i;
export function drawMinionModel(c){
  if(c?.type!=='MINION')return null;
  let n=0;
  for(const p of c.text.split(/(?<=\.)\s+/).filter(Boolean)){
    const m=BATTLECRY_DRAW.exec(p);
    if(m){n+=COUNT[m[1].toLowerCase()];continue}
    if(/^deathrattle:/i.test(p))continue;
    if(p.replace(KEYWORDS,'').replace(/[\s.,]/g,''))return null;
  }
  return n?{kind:'minion',draw:n}:null;
}
// Earlier unknown draws in the same plan (pastAdditive) still take hand space and deck cards.
const drawFrom=(s,n)=>{
  const k=s.drawnUnknown??0,d=s.drawState.me.deckCount;
  return drawImpact({me:{...s.drawState.me,deckCount:k&&d!=null?Math.max(0,Number(d)-k):d,hand:[...s.hand,...Array(k).fill({})]}},n);
};
// s.full only. Cursed Catacombs, Soulfire, Soul Barrage, any location, and a body whose only text
// is its Deathrattle (Boneweb Egg; Platysaur through drawMinionModel).
const DISCOVER_DECK=/^discover another card from your deck\. make it temporary\.?$/i;
const BOLT=/^deal (\d+) damage\. discard a random card\.?$/i;
const SPLIT=/^deal (\d+) damage (?:randomly )?split among all enemies\.?$/i;
const SITE_DISCARD_DRAW=/^look at 3 cards in your hand and choose one to discard\. draw two cards\.?$/i;
export function fullModel(c){
  if(c?.type==='LOCATION')return {kind:'location'};
  if(c?.type==='SPELL'){
    if(DISCOVER_DECK.test(c.text))return {kind:'discover'};
    const b=BOLT.exec(c.text);if(b)return {kind:'bolt',damage:Number(b[1])};
    const r=discardModel(c);if(r.kind==='barrage')return r;
    // Tachyon Barrage: the split damage, then the Shreds.
    let split=0,shreds=0;
    for(const p of c.text.split(/(?<=\.)\s+/).filter(Boolean)){
      const d=SPLIT.exec(p);if(d&&!split){split=Number(d[1]);continue}
      const sh=SHREDS.exec(p);if(sh){shreds+=shredCount(sh);continue}
      split=0;break;
    }
    if(split)return {kind:'barrage',damage:split,...(shreds?{shreds}:{})};
    return null;
  }
  if(c?.type!=='MINION')return null;
  const draws=drawMinionModel(c);
  if(draws)return draws;
  let death=false;
  for(const p of c.text.split(/(?<=\.)\s+/).filter(Boolean)){
    if(/^deathrattle:/i.test(p)||/^if you discard this, trigger its deathrattle\.?$/i.test(p)){death=true;continue}
    if(p.replace(KEYWORDS,'').replace(/[\s.,]/g,''))return null;
  }
  return death?{kind:'minion'}:null;
}
// s.game only (self-play): warlock-zoo cards whose effect needs the whole game -- the other
// side's next turn, board positions, the deck. Live play leaves them unmodelled as before.
const NEOPHYTE=/^battlecry: your opponent's spells cost \((\d+)\) more next turn\.?$/i;
const ADJACENT=/^battlecry and deathrattle: give adjacent minions \+(\d+)\/\+(\d+)\.?$/i;
const WHELP_EGG=/^deathrattle: summon a \S+ whelp\. \(gains \+1\/\+1 at the start of your turns!\)$/i;
const GUARDS=/^summon (a|an|one|two|three) (\d+)\/(\d+) [a-z' -]+? with taunt\. assemble a minion\.?$/i;
const TWICE=/^deal (\d+) damage to all enemies\. if this is the highest cost card in your hand, do it again\.?$/i;
const COPY_SHRED=/^rush battlecry: cast a shred of time from your deck to summon a copy of this\.?$/i;
const FATEBREAKER=/^lifesteal battlecry: cast a shred of time from your deck to gain \+3\/\+3\.?$/i;
const SPELL_AURA=/^all spells cost \((\d+)\) more\.?$/i;
const RITUAL_SUMMON=/^in 2 turns, summon two 3\/5 c'thraxxi with taunt\.?$/i;
const RITUAL_CTHUN=/^in 2 turns, choose a c'thun ability to trigger\.?$/i;
const LESSONS=/^give a minion and a random one in your hand stats equal to double this card's cost\.?$/i;
// Where a minion goes: one that buffs its neighbours (Vaultkeeper) wants one on each side, so with two or more minions
// on the board it goes in the middle; everything else goes to the right end. Slot counts minions only, from the left.
export function adjacentSlot(text,n){
  return ADJACENT.test(flat(text??''))&&n>=2?Math.floor(n/2):n;
}
const PLOT=/^battlecry: plot a custom sham trial! then choose the trial's length\.?$/i;
// The C'Thun demon hunter (decks/dh-cthun). Texts are the flat ones of the database.
const STUDIES=/^discover an outcast card\. your next one costs \(1\) less\.?$/i;
const HARVEST=/^draw a card\. summon a random dormant dreadseed\.?$/i;
const SLUMBER=/^choose one - summon two dormant dreadseeds; or deal \$?2 damage to all minions\.?$/i;
const INFEST=/^get two 1-cost gorishi stingers\. each one deals \$?2 damage and summons a 2\/1 grub with rush\.?$/i;
const STING=/^deal \$?2 damage\. summon a 2\/1 grub with rush\.?$/i;
const LAST_STAND=/^deal \$?1 damage to all minions\. draw a card for each that died\.?$/i;
const SIGIL=/^at the start of your next turn,\s*summon a 3\/3 naga with taunt\./i;
const CAVERN=/^lifesteal\. deal \$?2 damage\. if a friendly minion died this turn, this costs \(0\)\.?$/i;
const PORTAL=/^summon an? ([1-4])\/1 demon for your opponent\. when it dies, (?:draw a card and shuffle the next portal into your deck|broxigar reappears in your hand)\.?$/i;
const FREEZE=/^battlecry: freeze an enemy\.?$/i;
const ZAKAJZ=/^battlecry: reduce the cost of minions in your hand and deck by \((\d+)\) and increase the cost of spells by \((\d+)\)\.?$/i;
const XAVIUS=/^battlecry: discover a minion from your deck\. give it a dark gift\.?$/i;
const SLITHERER=/^taunt battlecry: choose a c'thun ability to trigger\.?$/i;
const SPAWN=/^battlecry: if c'thun started in your deck, choose one of its abilities to trigger\.?$/i;
const OLD_GOD=/^old god\. if you've triggered all 4 c'thun abilities this game, this minion's abilities are (tripled|quadrupled)\.?$/i;
const BROXIGAR=/^fabled, charge start of game: disappear\. kill all 4 demons from argus to reappear in hand\.?$/i;
const REMNANT=/^costs \(1\) less for each minion that died this turn\. battlecry: draw 2 cards\.?$/i;
const AXE=/^lifesteal after your hero attacks and kills a minion, draw a portal to argus\.?$/i;
const LASH=/^after your hero attacks, reduce the cost of c'thun by \(1\)\. choose a c'thun ability to trigger\.?$/i;
// decks/priest-egg (2026-10-27). The Egg of Khelos breaks through five 0/3 bodies to a 20/20 Taunt;
// Medivh's Triumph and the clears; N'Zoth's cost; the rest of the list.
const EGG=/^deathrattle: summon (?:a|the) (?:slightly |more |very |most )*cracked egg\./i;
const EGG_NEXT={DINO_410:'DINO_410t2',DINO_410t2:'DINO_410t3',DINO_410t3:'DINO_410t4',DINO_410t4:'DINO_410t5',DINO_410t5:'DINO_410t'};
const NZOTH=/^old god cost \(1\) less for each deathrattle minion you've summoned this game\.?$/i;
const FORESIGHT=/^draw a card and reduce its cost by \(2\)\./i;
const SERVANT=/^battlecry: silence a minion\.?$/i;
const HAUNT=/^give a minion \+2\/\+3, reborn, and taunt\.?$/i;
const SLIME=/^destroy all minions\. each player gets a 3-cost spell that resummons theirs\.?$/i;
const ECTOPLASM=/^resummon all friendly minions that were slimed\.?$/i;
const MEDIVH=/^deal 4 damage to all minions\. costs \(1\) if you control a legendary card\.?$/i;
const RIFT=/^get two random shadow spells\.?$/i;
const MOONWELL=/^deal \$?4 damage to all enemy characters\. restore #?4 health to all friendly characters\.?$/i;
const SMITE=/^deal 3 damage to a minion\.?$/i;
const RUIN=/^destroy all minions with 5 or more attack\.?$/i;
const EGGBEARER=/^battlecry: draw a 0-attack minion\.?$/i;
const PRIESTESS=/^battlecry: give all enemy minions -2 attack until your next turn\. imbue your hero power\.?$/i;
const FIREBOLT=/^lifesteal deal 3 damage to a minion\. if it dies, return this to your hand at the end of your turn\.?$/i;
const HOLD_OFF=/^prepare give a minion \+5\/\+5 and lifesteal\.?$/i;
const UNDEATH=/^trigger the deathrattle of a random friendly minion that died this game\.?$/i;
const UMBRA=/^battlecry: trigger the deathrattles of 5 friendly minions that died this game\.?$/i;
const OOZE=/^battlecry: destroy a friendly minion\./i;
const SUNBLOOM=/^draw 2 cards\. kindred: this costs \(2\) less\.?$/i;
// Prepare: spend all the mana left, X, and the card costs (X+1) less (the user's ruling, 2026-10-28).
const PREPARE=/^prepare\b/i;
const SOOTHSAYER=/^prepare, taunt deathrattle: restore #?6 health to your hero\. summon a random 6-cost minion\.?$/i;
// decks/priest-egg, the Imbue build (2026-10-27): Imbue turns the Hero Power into Blessing of the Moon
// (EDR_449p) and each further Imbue makes its card one cheaper; the copies of the opponent's deck.
const LUNARWING=/^lifesteal battlecry: imbue your hero power.?$/i;
const FATE=/^discover a copy of a card from your deck and one from your opponent's.?$/i;
const CONJURER=/^battlecry: copy a card in your opponent['’]s deck and add it to your hand.?$/i;
const BARRIER=/^give a character divine shield. give minions in your hand \+2 health.?$/i;
const LIGHTSPAWN=/^lifesteal battlecry: deal damage to an enemy minion equal to this minion's health.?$/i;
const SMUGGLER=/^prepare. battlecry: give a friendly minion \+2 attack and rush.?$/i;
const FLAY=/^deal 3 damage to a random enemy./i;
// decks/priest-azalina (2026-10-31, R-165): Azalina's priest starts at 40 with 20 cards of ours shuffled in
// (src/selfplay.mjs newGame). A card copied from the opponent carries raw.copied; playing one marks every
// card still in hand (copyHeld), which turns on Mind Sweeper's battlecry and Unshackle Soul's discount.
const AZALINA=/^your starting health is 40\. your deck is 20 cards, plus 20 copied from your enemy\. battlecry: draw until your hand is full\.?$/i;
const SWEEPER=/^battlecry: if you played a copy of an opponent's card while holding this, deal 2 damage to all enemy minions\.?$/i;
const UNSHACKLE=/^destroy a minion\. if you played a copy of an opponent's card while holding this, this costs \(1\)\.?$/i;
const DEACON=/^battlecry: if you've cast (a shadow spell|2 shadow spells) while holding this, choose a c'thun ability to trigger\./i;
const SNAKE_OIL=/^tradeable deal \$?0 damage\./i;
const TERRAFORM=/^deal 5 damage to a minion\. this continues to the left and right with 1 less damage\.?$/i;
// decks/priest-shadow (2026-12-11): the Shadow spells, the Shadowform start of game, and the bodies
// whose auras and triggers the list leans on. Texts are the flat ones of the database.
const BENEDICTUS=/^start of game: if the spells in your deck are all shadow, enter shadowform\.?$/i;
const RAISE_DEAD=/^deal \$?(\d+) damage to your hero\. return two friendly minions that died this game to your hand\.?$/i;
const MIND_BLAST=/^deal \$?(\d+) damage to the enemy hero\.?$/i;
const SHADOWBOMBER=/^battlecry: deal \$?(\d+) damage to each hero\.?$/i;
const FELWING=/^costs \((\d+)\) less for each damage dealt to your opponent this turn\.?$/i;
const NEEDLE=/^after you cast a shadow spell, deal 1 damage to all enemies\. lose 1 durability\.?$/i;
const DECEPTOR=/^battlecry: if any hero took damage this turn, draw a shadow spell\.?$/i;
const ATTENDANT=/^both heroes take one extra damage from all sources\.?$/i;
const MIND_SEAR=/^deal \$?(\d+) damage to a minion\. if it dies, deal \$?(\d+) damage to the enemy hero\.?$/i;
const SALESMAN=/^deathrattle: get a tradeable snake oil\.?$/i;
const ANGEL=/^your hero power costs \(0\)\.?$/i;
const ACUPUNCTURE=/^deal \$?(\d+) damage to both heroes\.?$/i;
const ORACLE=/spell damage \+\d+/i;
const SPELLBURST_DRAW=/spellburst: draw 2 spells/i;
// The Outcast cards Illidari Studies can find; the bonus fires from either end of the hand.
// decks/shaman-cthun (2026-10-27): Eyemaul and Tiny Pal's swings, the elementals, Warden Maiev,
// Wailing Vapor, Hijacked Securitybot, Skywall Sentinel's Herald, Unstable Prototype, the Discovers.
const EYEMAUL=/^after your hero attacks, summon two 2\/2 elementals with rush\.?$/i;
const TINY_PAL=/elemental ammunition/i;
const MUGZEE=/^start of game: if your deck has no other minions/i;
const WARDEN=/^after you play a minion, give it \+3\/\+3 and make it go dormant for 1 turn\.?$/i;
const VAPOR=/^after you play an elemental, gain \+1 attack\.?$/i;
const SECURITY=/^prepare battlecry: give your other minions \+1\/\+1\.?$/i;
const UNSTABLE=/^reborn deathrattle: give all minions in your hand \+1\/\+1\.?$/i;
const FIREFLY=/^battlecry: add a 1\/2 elemental to your hand\.?$/i;
const WATFIN=/^battlecry: discover a minion\. pick the suspicious one to gain \+1\/\+1\.?$/i;
const MADNESS=/^battlecry: discover any spell with cost equal to this minion's attack\./i;
const APPRENTICE=/^taunt battlecry: add a random shaman spell to your hand\.?$/i;
const HERALD=/^taunt battlecry: herald \{0\}\.?$/i;
const RUNNER=/^outcast: draw a card\.?$/i;
const SIGHT=/^draw a card\. outcast: draw another\.?$/i;
const GLAIVE=/^outcast: give your hero \+3 attack this turn\.?$/i;
const FELBLADE=/^rush outcast: gain immune this turn\.?$/i;
const VOIDLORD=/^taunt deathrattle: summon three (\d+)\/(\d+) demons with taunt\.?$/i;
export function gameModel(c){
  const id=c.cardId??c.raw?.cardId;
  if(c.type==='SPELL'){
    if(id==='GVG_015')return {kind:'darkbomb',target:'character'};
    if(id==='JAIL_515')return {kind:'shadowRounds',target:'enemy'};
    if(id==='LOOT_417')return {kind:'cataclysm'};
    if(id==='DRG_204'||id==='TTN_460')return {kind:'splitDamage',enemyOnly:id==='TTN_460'};
  }
  if(c.type==='MINION'&&(id==='YOP_012'||id==='RLK_539'))return {kind:'minion'};
  const xl=highlanderModel(c);
  if(xl)return xl;
  if(c?.type==='SPELL'){
    const boar=boarSpell(c);
    if(boar)return boar;
  }
  const pmodel=pirateModel(c);
  if(pmodel)return pmodel;
  if(c?.type==='SPELL'){
    if(SNAKE_OIL.test(c.text))return {kind:'snakeOil',target:'character'};
    // The trial card Godfather Kazakus plotted: it carries its length and its two effects.
    if(c.trial)return {kind:'trial',turns:c.trial.turns};
    if(RITUAL_SUMMON.test(c.text))return {kind:'ritual',turns:2,effect:'summon'};
    if(RITUAL_CTHUN.test(c.text))return {kind:'ritual',turns:2,effect:'cthun'};
    if(LESSONS.test(c.text))return {kind:'lessons'};
    const g=GUARDS.exec(c.text);
    if(g)return {kind:'tokens',summon:{n:COUNT[g[1].toLowerCase()],atk:Number(g[2]),hp:Number(g[3]),with:'taunt',name:'Depthguard'}};
    const t=TWICE.exec(c.text);if(t)return {kind:'blast',damage:Number(t[1]),again:true};
    if(STUDIES.test(c.text))return {kind:'studies'};
    if(HARVEST.test(c.text))return {kind:'harvest'};
    if(SLUMBER.test(c.text))return {kind:'slumber'};
    if(INFEST.test(c.text))return {kind:'infest'};
    if(STING.test(c.text))return {kind:'sting'};
    if(LAST_STAND.test(c.text))return {kind:'laststand'};
    if(SIGIL.test(c.text))return {kind:'ritual',turns:1,effect:'naga'};
    if(CAVERN.test(c.text))return {kind:'cavern'};
    const p=PORTAL.exec(c.text);if(p)return {kind:'portal',stage:Number(p[1])};
    if(SIGHT.test(c.text))return {kind:'draw',n:1,outcast:{draw:1}};
    // decks/priest-egg
    if(FORESIGHT.test(c.text))return {kind:'drawReduce',n:1,cut:2,elder:true};
    if(HAUNT.test(c.text))return {kind:'buffMinion',atk:2,hp:3,taunt:true,reborn:true,target:'any'};
    if(SLIME.test(c.text))return {kind:'slime'};
    if(ECTOPLASM.test(c.text))return {kind:'ectoplasm'};
    if(MEDIVH.test(c.text))return {kind:'aoe',damage:4};
    if(MOONWELL.test(c.text))return {kind:'moonwell',damage:4,heal:4};
    if(RIFT.test(c.text))return {kind:'rift',n:2};
    if(SMITE.test(c.text))return {kind:'boltMinion',damage:3,target:'any'};
    if(FIREBOLT.test(c.text))return {kind:'boltMinion',damage:3,lifesteal:true,returnOnKill:true,target:'any'};
    if(RUIN.test(c.text))return {kind:'ruin'};
    if(HOLD_OFF.test(c.text))return {kind:'buffMinion',atk:5,hp:5,lifesteal:true,target:'any'};
    if(UNDEATH.test(c.text))return {kind:'undeath',n:1};
    if(SUNBLOOM.test(c.text))return {kind:'draw',n:2};
    if(FATE.test(c.text))return {kind:'fate'};
    if(BARRIER.test(c.text))return {kind:'barrier',target:'friend',optional:true};
    if(FLAY.test(c.text))return {kind:'flay',damage:3,elder:true};
    // decks/warrior-c1 (2026-12-11): the Armor spell cycle. Each card's whole effect is fixed, so a
    // plan step can price it exactly; the numbers are the printed ones (Spell Damage is added in applyStep).
    const W_SHIELD_SLAM=/^deal 1 damage to a minion for each armor you have\.?$/i;
    const W_GOGGLES=/^gain 6 armor\.\s+costs \(0\) if you don't\s+have any armor\.?$/i;
    const W_BUCKLER=/^gain 10 armor\.\s+at the start of your next turn, lose 5 armor\.?$/i;
    const W_BLOCK=/^gain 5 armor\.\s+draw a card\.?$/i;
    const W_BASH=/^deal \$?3 damage\.\s+gain 3 armor\.?$/i;
    if(W_SHIELD_SLAM.test(c.text))return {kind:'shieldSlam',target:'any'};
    if(W_GOGGLES.test(c.text))return {kind:'armor',n:6,freeIfNoArmor:true};
    if(W_BUCKLER.test(c.text))return {kind:'armorDelayed',gain:10,lose:5};
    if(W_BLOCK.test(c.text))return {kind:'armorDraw',armor:5,draw:1};
    if(W_BASH.test(c.text))return {kind:'bash',damage:3,armor:3,target:'character'};
    // decks/priest-azalina
    if(UNSHACKLE.test(c.text))return {kind:'destroyMinion',target:'any'};
    if(TERRAFORM.test(c.text))return {kind:'terraform',damage:5,target:'any'};
    // decks/warrior-c2 (2026-12-11): the sweepers and the one random clear. Fixed numbers are the
    // printed ones; Bladestorm's and Brawl's randomness is handled (or refused) in applyStep.
    const W_BLADESTORM=/^deal \$?1 damage to all minions\.\s*repeat until one dies\.?$/i;
    const W_CANNONS=/^deal \$?3 damage to a minion and \$?1 damage to all other minions\.?$/i;
    const W_AFTERSHOCKS=/^deal \$?1 damage to all minions, three times\.\s*costs \(2\) less if you cast a spell last turn\.?$/i;
    const W_SANITIZE=/^deal damage equal to your armor to all minions\.\s*forge: gain 3 armor first\.?$/i;
    const W_SANITIZE_T=/^forged gain 3 armor, then deal damage equal to your armor to all minions\.?$/i;
    const W_SHATTER=/^deal \$?5 damage to all minions\.\s*costs \(1\) less for each armor you have\.?$/i;
    const W_BRAWL=/^destroy all minions except one\.\s*\(chosen randomly\)\.?$/i;
    if(W_BLADESTORM.test(c.text))return {kind:'bladestorm'};
    if(W_CANNONS.test(c.text))return {kind:'cannons',main:3,splash:1,target:'any'};
    if(W_AFTERSHOCKS.test(c.text))return {kind:'aftershocks',wave:1,times:3};
    if(W_SANITIZE.test(c.text))return {kind:'sanitize'};
    if(W_SANITIZE_T.test(c.text))return {kind:'sanitize',forgeArmor:3};
    if(W_SHATTER.test(c.text))return {kind:'shieldShatter',damage:5};
    if(W_BRAWL.test(c.text))return {kind:'brawl'};
    // decks/priest-shadow
    const rd=RAISE_DEAD.exec(c.text);if(rd)return {kind:'raiseDead',damage:Number(rd[1])};
    const mb=MIND_BLAST.exec(c.text);if(mb)return {kind:'faceDamage',damage:Number(mb[1]),spell:true};
    const ms=MIND_SEAR.exec(c.text);if(ms)return {kind:'boltMinion',damage:Number(ms[1]),killFace:Number(ms[2]),spell:true,target:'any'};
    const ac=ACUPUNCTURE.exec(c.text);if(ac)return {kind:'bothHeroes',damage:Number(ac[1]),spell:true};
    return null;
  }
  // Any weapon equips by its Attack and Durability; a text not modelled (an opponent's weapon) only loses its effect
  // on the swing (E-301). Axe of Cenarius, Tentacle Lash, Eyemaul and Tiny Pal have theirs after the attack.
  if(c?.type==='WEAPON')return {kind:'weapon'};
  if(c?.type!=='MINION')return null;
  // decks/priest-egg
  if(EGG.test(c.text))return {kind:'minion',egg:true};
  if(SOOTHSAYER.test(c.text))return {kind:'minion'};
  // decks/priest-azalina
  if(AZALINA.test(c.text))return {kind:'minion',fillHand:true};
  if(SWEEPER.test(c.text))return {kind:'minion',sweeper:true};
  const deacon=DEACON.exec(c.text);
  if(deacon)return {kind:'minion',deacon:deacon[1].startsWith('2')?2:1};
  // decks/priest-shadow
  if(BENEDICTUS.test(c.text))return {kind:'minion'};
  const bomber=SHADOWBOMBER.exec(c.text);if(bomber)return {kind:'minion',shadowbomber:Number(bomber[1])};
  if(DECEPTOR.test(c.text))return {kind:'minion',deceptor:true};
  if(ATTENDANT.test(c.text))return {kind:'minion',attendant:true};
  if(ANGEL.test(c.text))return {kind:'minion',angel:true};
  if(ORACLE.test(c.text)&&SPELLBURST_DRAW.test(c.text))return {kind:'minion',oracle:true};
  if(FELWING.test(c.text))return {kind:'minion',felwing:true};
  if(SALESMAN.test(c.text))return {kind:'minion'};                  // the Snake Oil is handled by reap
  if(NZOTH.test(c.text))return {kind:'minion',nzoth:true};
  if(SERVANT.test(c.text))return {kind:'minion',silence:true,target:'any'};
  if(EGGBEARER.test(c.text))return {kind:'minion',drawZeroAtk:true};
  if(PRIESTESS.test(c.text))return {kind:'minion',priestess:true,imbue:true};
  if(LUNARWING.test(c.text))return {kind:'minion',imbue:true};
  if(CONJURER.test(c.text))return {kind:'minion',conjurer:true};
  if(LIGHTSPAWN.test(c.text))return {kind:'minion',lightspawn:true,target:'enemy',optional:true};
  if(SMUGGLER.test(c.text))return {kind:'minion',smuggler:true,target:'friend',optional:true};
  if(UMBRA.test(c.text))return {kind:'minion',umbra:5};
  if(OOZE.test(c.text))return {kind:'minion',ooze:true,target:'friend'};
  const z=ZAKAJZ.exec(c.text);if(z)return {kind:'minion',zakajz:{down:Number(z[1]),up:Number(z[2])}};
  if(FREEZE.test(c.text))return {kind:'minion',freeze:true};
  if(XAVIUS.test(c.text))return {kind:'minion',xavius:true};
  if(SLITHERER.test(c.text))return {kind:'minion',cthun:'always'};
  if(SPAWN.test(c.text))return {kind:'minion',cthun:'started'};
  const oldGod=OLD_GOD.exec(c.text);
  if(oldGod)return {kind:'minion',oldGod:oldGod[1].toLowerCase()==='tripled'?3:4};
  if(BROXIGAR.test(c.text)||FELBLADE.test(c.text))return {kind:'minion'};
  if(REMNANT.test(c.text))return {kind:'minion',draw:2,keep:true};
  // decks/warrior-c2 (2026-12-11): The Ceaseless Expanse. Its price follows cardEvents (costOf); the
  // Battlecry destroys every other minion and is resolved by card id in applyStep.
  if((c.cardId??c.raw?.cardId)==='GDB_142')return {kind:'minion',ceaseless:true};
  if(RUNNER.test(c.text))return {kind:'minion',outcast:{draw:1}};
  if(GLAIVE.test(c.text))return {kind:'minion',outcast:{hero:3}};
  if(PLOT.test(c.text))return {kind:'minion',plot:true};
  const n=NEOPHYTE.exec(c.text);if(n)return {kind:'minion',tax:Number(n[1])};
  const a=ADJACENT.exec(c.text);if(a)return {kind:'minion',adjacent:{atk:Number(a[1]),hp:Number(a[2])}};
  if(COPY_SHRED.test(c.text))return {kind:'minion',copyShred:true};
  // decks/warrior-c3 (2026-12-11): Risky Skipper, Eternium Rover, Armorsmith, Igneous Lavagorger,
  // Prince Renathal, Lord Barov and Zilliax. The triggers are resolved in hurt/afterPlay/rattle; the
  // Battlecries and Magnetic by card id in applyStep. Numbers are the printed ones.
  {const wid=c.cardId??c.raw?.cardId;
   if(wid==='YOD_022')return {kind:'minion',skipper:1};
   if(wid==='BOT_059')return {kind:'minion',onDamagedArmor:2};
   if(wid==='EX1_402')return {kind:'minion',armorsmith:1};
   if(wid==='TID_714')return {kind:'minion',taunt:true,dredgeArmor:true};
   if(wid==='REV_018')return {kind:'minion',renathal:true};
   if(wid==='SCH_526')return {kind:'minion',setHealthOne:true,deathrattleAoe:1};
   if(wid==='BOT_548')return {kind:'minion',magnetic:true};}
  if(FATEBREAKER.test(c.text))return {kind:'minion',fatebreaker:true};
  if(WHELP_EGG.test(c.text)||SPELL_AURA.test(c.text))return {kind:'minion'};
  // decks/shaman-cthun
  if(MUGZEE.test(c.text))return {kind:'minion'};                    // its Start-of-Game power is not modelled
  if(WARDEN.test(c.text))return {kind:'minion',warden:true};
  if(VAPOR.test(c.text))return {kind:'minion',vapor:true};
  if(SECURITY.test(c.text))return {kind:'minion',buffOthers:{atk:1,hp:1}};
  if(UNSTABLE.test(c.text))return {kind:'minion'};                  // Reborn in the body, the Deathrattle in reap
  if(FIREFLY.test(c.text))return {kind:'minion',addToken:'Flame Elemental'};
  if(WATFIN.test(c.text))return {kind:'minion',discoverMinion:1};
  if(MADNESS.test(c.text)||APPRENTICE.test(c.text))return {kind:'minion'};  // the generated spell is left out
  if(HERALD.test(c.text))return {kind:'minion',herald:true};
  // decks/warrior-c1 (2026-12-11): the three Armor Battlecries share one body model; their
  // Battlecries are resolved by card id in applyStep, so the model only carries the body.
  {const wid=c.cardId??c.raw?.cardId;
   if(wid==='YOP_032'||wid==='LOOT_367'||wid==='TTN_469')return {kind:'minion'};}
  return null;
}
// What a card costs to play now. Live tags already carry every aura; self-play adds Mawman
// Cultist's on either board and Cult Neophyte's tax for this turn.
export function costOf(s,c){
  const n=baseCostOf(s,c);
  return s.game&&s.hasWild?wildCost(s,c,n):n;
}
function baseCostOf(s,c){
  if(!s.game)return c.cost;
  // decks/warrior: the four cards whose price follows the Armor, the last spell or the game's events.
  // Read every time: Safety Goggles is free at 0 Armor and paid after its own 6 Armor.
  const cid=c.cardId??c.raw?.cardId;
  const armor=hero(s,'me')?.armor??0;
  if(cid==='GDB_142')return Math.max(0,c.cost-(s.cardEvents??0));
  // Remnant of Rage: one less for each minion that died this turn, on either side.
  if(c.type==='MINION'){
    // decks/priest-shadow: Felwing is one less for each damage dealt to the opponent this turn.
    if(FELWING.test(c.text))return Math.max(0,c.cost-(s.faceDealt??0));
    if(costKind(c.text)===1)return Math.max(0,c.cost-(s.died??0)-(s.them.died??0));
    // N'Zoth, Dream's End: one less for each Deathrattle minion summoned this game.
    if(NZOTH.test(c.text))return Math.max(0,c.cost-(s.rattles??0));
    return c.cost;
  }
  if(c.type!=='SPELL')return c.cost;
  let tax=s.spellTax??0,base=c.cost;
  for(const b of [...s.me,...s.opp])if(b.type==='MINION'&&b.hp>0&&!b.dormant)tax+=auraOf(b.text);
  // Medivh's Triumph: 1 while a Legendary card of ours is on the board.
  if(MEDIVH.test(c.text)&&s.me.some(b=>b.type==='MINION'&&b.hp>0&&b.legendary))base=1;
  // Gravedawn Sunbloom's Kindred: two less after a Holy card on our last turn.
  if(SUNBLOOM.test(c.text)&&(s.lastKinds??[]).includes(c.raw?.school))base=Math.max(0,base-2);
  if(UNSHACKLE.test(c.text)&&c.copyHeld)base=1;                   // Unshackle Soul after a copied card
  if(cid==='TOY_907'&&armor===0)base=0;
  if(cid==='AV_108')base=Math.max(0,base-armor);
  if(cid==='DEEP_010'&&s.lastCastSpell)base=Math.max(0,base-2);
  if(cid==='JAIL_307'&&s.deck.length>=25)base=Math.max(0,base-2);
  if(cid==='TIME_715')base=Math.max(0,base-s.opp.filter(b=>b.type==='MINION'&&b.hp>0&&!b.dormant).length);
  const k=costKind(c.text);
  if(k===2&&(s.died??0)>0)base=0;                                  // Hungering Cavern
  else if(k===3&&(s.studies??0)>0)base=Math.max(0,base-1);         // Illidari Studies
  return base+tax;
}
// Whether a card's cost follows the demon hunter's state (Remnant of Rage, Hungering Cavern, Illidari Studies).
export const dhCost=c=>costKind(c.text)>0;
// Cards whose price follows the board beyond the demon hunter's: Medivh's Triumph and N'Zoth (decks/priest-egg).
export const stateCost=c=>dhCost(c)||['TOY_907','AV_108','DEEP_010','GDB_142','YOD_032','JAIL_307','TIME_715'].includes(c.cardId??c.raw?.cardId)||MEDIVH.test(c.text??'')||NZOTH.test(c.text??'')||SUNBLOOM.test(c.text??'')||UNSHACKLE.test(c.text??'');
const COST_KINDS=new Map();
const costKind=t=>{
  let v=COST_KINDS.get(t);
  if(v===undefined){
    v=REMNANT.test(t)?1:CAVERN.test(t)?2:STUDIES.test(t)?3:0;
    if(COST_KINDS.size>=20000)COST_KINDS.clear();
    COST_KINDS.set(t,v);
  }
  return v;
};
const AURAS=new Map();
const auraOf=t=>{
  let v=AURAS.get(t);
  if(v===undefined){v=Number(SPELL_AURA.exec(t)?.[1]??0);if(AURAS.size>=20000)AURAS.clear();AURAS.set(t,v)}
  return v;
};
// s.game only: Hand of Gul'dan cast from hand draws like its discard does.
const castDraw=c=>{const d=c.type==='SPELL'?discardModel(c):null;return d?.kind==='draw'?{kind:'draw',n:d.n}:null};
const readModel=(s,c)=>(s.game&&s.hasWild?wildModel(c):null)??cardModel(c)??(s.additive?drawMinionModel(c):null)??(s.full?fullModel(c):null)??(s.game?castDraw(c)??gameModel(c):null);
// The models read the card ID, type, flat text, the raw text a draw count comes from, and --
// for a discard-summoned body -- whether it has Health; the search flags pick which models run.
// Nothing else, so the answer is kept under those. A plotted trial carries its own length and is
// read fresh. The kept models are frozen: a step that wrote into one would change every later card.
const MODELS=new Map(),SIZE={n:0};
const freeze=o=>{if(o&&typeof o==='object'){for(const v of Object.values(o))freeze(v);Object.freeze(o)}return o};
const level=(m,k)=>{let v=m.get(k);if(!v)m.set(k,v=new Map());return v};
export const modelOf=(s,c)=>{
  if(c.trial)return readModel(s,c);
  const flags=(s.additive?1:0)|(s.full?2:0)|(s.game?4:0)|(c.hp>0?8:0)|(s.hasWild?16:0);
  const byCard=level(MODELS,c.cardId??c.raw?.cardId);
  const byRaw=level(level(level(byCard,flags),c.type),c.text),raw=c.raw?.text;
  let m=byRaw.get(raw);
  if(m===undefined){
    if(++SIZE.n>20000){MODELS.clear();SIZE.n=0;return modelOf(s,c)}
    m=freeze(readModel(s,c));
    byRaw.set(raw,m);
  }
  return m;
};
// Spell Damage on our side changes the number; the model does not read how much.
const boosted=s=>s.me.some(b=>b.type==='MINION'&&/\bspell damage\b/i.test(b.text));
const spider=s=>({id:-(++s.nextToken),name:'Spider',atk:2,hp:1,raw:{CARDTYPE:'MINION',name:'Spider',ATK:2,HEALTH:1}});
function summonDiscard(s,c){
  if(room(s)<=0)return;
  const b=body({...c.raw,entityId:c.id,ATK:c.atk,HEALTH:c.hp,DAMAGE:0},'me');
  const charge=kw(c.raw,'CHARGE','charge'),rush=kw(c.raw,'RUSH','rush');
  Object.assign(b,{canAttack:!b.dormant&&(charge||rush),zeroReady:false,attacks:0,
    rushOnly:rush&&!charge,targets:new Set(s.opp.map(t=>t.id)),maxAttacks:b.windfury?2:1});
  s.me.push(b);
  noteSummon(s,b);
}

// Mutates only a cloned planning state. No arbitrary first-card surrogate for ties.
function discard(s,mode,pickId){
  // Past an additive draw (search pastAdditive) the hand holds unknown cards; any could be the one.
  if(s.drawnUnknown>0){s.uncertainDiscard=[{unknown:true}];return {exact:false,note:'discard after an unknown draw; no particular outcome assumed'}}
  if(!s.hand.length)return {exact:true,note:''};
  const picked=mode==='pick'?s.hand.find(c=>c.id===pickId):null;
  if(mode==='pick'&&!picked)return {exact:true,note:''};
  const price=c=>s.game&&stateCost(c)?costOf(s,c):c.cost;
  const extreme=(mode==='low'?Math.min:Math.max)(...s.hand.map(price));
  let tied=picked?[picked]:s.hand.filter(c=>price(c)===extreme);
  if(s.game&&tied.length>1)tied=[tied[roll(s,tied.length)]];
  if(tied.length>1){
    s.uncertainDiscard=tied.map(c=>({id:c.id,name:c.name,cost:c.cost}));
    return {exact:false,note:`random ${mode==='low'?'lowest':'highest'}-cost discard among ${tied.map(c=>c.name).join(', ')}; no particular outcome assumed`};
  }
  const lost=tied[0],model=discardModel(lost);
  if(s.game&&lost.type==='MINION')s.lostMinions=[...(s.lostMinions??[]),lost.raw];
  s.hand=s.hand.filter(c=>c.id!==lost.id);
  if(s.game)s.discardCount=(s.discardCount??0)+1;
  else s.discarded=[...(s.discarded??[]),lost];
  // Tags already include historical growth. Add only this newly simulated discard.
  for(const c of s.hand){
    const gain=discardGrowth(c);
    if(gain){c.atk+=gain;c.hp+=gain;c.raw={...c.raw,ATK:c.atk,HEALTH:c.hp};}
  }
  for(const b of s.me){const gain=discardGrowth(b);if(gain){b.atk+=gain;b.hp+=gain;b.maxHp+=gain}}
  if(model.kind==='body'){s.fixedDiscard=true;summonDiscard(s,lost);return {exact:true,note:`discard summons ${lost.name} if space permits`}}
  if(model.kind==='spiders'){
    s.fixedDiscard=true;
    for(let i=0;i<model.n&&room(s)>0;i++)summonDiscard(s,spider(s));
    return {exact:true,note:'discard summons up to two 2/1 Spiders before the buff'};
  }
  if(model.kind==='barrage'){
    // The limited planner treats random damage as a terminal effect, as
    // it does for a cast Barrage. The full search knows the target pool.
    if(!s.game&&!s.full)return {exact:false,note:'discard triggers split damage; observe and replan'};
    return splitDamage(s,model.damage);
  }
  if(s.game){
    if(model.kind==='draw')pull(s,model.n);
    else if(lost.raw?.cardId==='WW_441')pull(s,2);
    if(model.kind==='randomBodies')conjure(s,model.n,model.cost);
    return {exact:true,note:''};
  }
  if(model.kind==='draw'){
    const r=drawFrom(s,model.n);
    const h=hero(s,'me');if(h)hurt(s,{},h,r.damageMin);
    s.drawnUnknown=(s.drawnUnknown??0)+Math.max(0,r.cardsMax-r.burnMax);
    return {exact:false,note:`discard draw ${model.n}: at least ${r.damageMin} damage; observe and replan`};
  }
  if(model.kind==='randomBodies'){
    s.pendingSummons={sourceId:lost.id,n:model.n,cost:model.cost,via:'discard'};
    return {exact:false,note:`discarding ${lost.name} triggers an unmodelled effect; observe and replan`};
  }
  return {exact:model.kind==='none',note:model.kind==='none'?'':`discarding ${lost.name} triggers an unmodelled effect; observe and replan`};
}

// Every exact-or-terminal step available in s. Each is {kind,id,targetId?}.
export function moves(s){
  if(s.game&&(hero(s,'me').hp<=0||hero(s,'opp').hp<=0))return [];
  if(s.choice)return s.choice.options.map(id=>({kind:'choose',id}));
  const out=[];
  const oppAlive=s.opp.filter(b=>b.hp>0);
  const wall=oppAlive.some(guards);
  const bypass=s.me.some(b=>b.hp>0&&b.ignoreTaunt);
  for(const a of s.me){
    if(s.hasWild&&a.cardId==='BE_013'&&!a.silenced&&(a.godUsed?.length??0)<4){
      if(!a.dormant&&!a.frozen&&a.hp>0&&(a.godPlays??0)<2)
        for(const id of abilities(s,a.godUsed))out.push({kind:'use',id:a.id,targetId:id});
      continue;
    }
    if(s.game&&a.cardId==='TTN_429'&&wild.titanMoves(s,a,out))continue;
    if(s.game&&a.cardId==='BE_017'&&!a.silenced){
      const loop=s.armyLoop;
      const stalled=loop?.count>=6&&loop.mark===armyProgress(s);
      if(addNzothMoves(s,a,out,stalled))continue;
    }
    if(!a.canAttack||a.hp<=0||a.atk<=0||a.frozen||a.dormant||a.attacks>=a.maxAttacks)continue;
    for(const t of oppAlive){
      if(t.stealth||t.dormant||t.immune)continue;
      if(wall&&!bypass&&!guards(t))continue;
      if(t.type==='HERO'&&a.rushOnly)continue;
      // A hero swinging into a minion takes its Attack back. A game was lost on exactly that:
      // 5 Health into a 7-Attack Void Terror, planned as an ordinary trade.
      if(!s.game&&a.type==='HERO'&&t.type==='MINION'&&!a.immune&&!a.ds&&t.atk>=hpOf(a))continue;
      // The game's own targets rule while the Taunt picture is unchanged; once the last Taunt
      // is gone, the bodies behind it open up.
      const known=s.game||a.targets.has(t.id)||(s.tauntAtStart&&(!wall||bypass));
      if(!known)continue;
      out.push({kind:'attack',id:a.id,targetId:t.id});
    }
  }
  const h=hero(s,'me');
  // decks/priest-shadow: Papercraft Angel cuts the price; Mind Spike needs a chosen character.
  // decks/warrior: Armor Up is a pure Armor skill, so it stays usable after the hero has attacked.
  if(s.power&&!s.power.used&&powerCost(s)<=s.mana&&h
    &&(s.power.damage&&s.game
      ?true
      :s.power.draw||s.power.bless||s.power.armor||s.power.cardId==='HERO_04bp'||s.power.cardId==='HERO_03bp'||!h.frozen&&!h.exhausted&&h.attacks<h.maxAttacks)){
    if(s.power.cardId==='HERO_04bp'&&room(s)<=0){
      // Reinforce needs a slot.
    }else if(s.power.damage&&s.game){
      for(const id of powerTargets(s))out.push({kind:'power',id:s.power.id,targetId:id});
    }else out.push({kind:'power',id:s.power.id});
  }
  const free=room(s);
  for(const c of s.hand){
    if(!c.playable||costOf(s,c)>s.mana)continue;
    const m=modelOf(s,c);
    // A magnetic minion with a friendly Mech may merge even with the board full: it never lands.
    const hosts=m?.magnetic?s.me.filter(x=>x.type==='MINION'&&x.race==='MECHANICAL'&&x.hp>0&&!x.dormant):[];
    if(!m||((m.kind==='minion'||m.kind==='location')&&free<=0&&!hosts.length))continue;
    if(m.kind==='awaitSpell')continue;
    if(m.wild){
      const targets=wildTargets(s,c);
      if(targets){for(const t of targets)out.push({kind:'play',id:c.id,targetId:t.id});continue}
    }
    if(m.kind==='brawl'&&[...s.me,...s.opp].filter(b=>b.type==='MINION'&&b.hp>0&&!b.dormant).length<2)continue;
    if(m.xl==='RLK_222'&&s.crystals>=5){
      for(const t of [...s.me,...s.opp])if(t.hp>0&&!t.dormant&&!t.immune&&!(t.stealth&&t.side==='opp'))
        out.push({kind:'play',id:c.id,targetId:t.id});
      continue;
    }
    if(m.kind==='rageSpell'){
      const wave=m.id==='EDR_570';
      if(wave)out.push({kind:'play',id:c.id});
      const legal=new Set(aimable(s));
      for(const b of wave?[...s.me,...s.opp]:s.me){
        if(b.type==='MINION'&&b.hp>0&&legal.has(b.id)&&(!wave||b.hp<b.maxHp))
          out.push({kind:'play',id:c.id,targetId:b.id});
      }
      continue;
    }
    if(m.kind==='bolt'){
      for(const id of s.game?aimable(s):s.aims?.get(c.id)??[])if([...s.me,...s.opp].some(b=>b.id===id&&(b.hp>0||b.type==='HERO')))out.push({kind:'play',id:c.id,targetId:id});
      continue;
    }
    if(m.kind==='sting'||m.kind==='cavern'){
      for(const id of aimable(s))out.push({kind:'play',id:c.id,targetId:id});
      continue;
    }
    if(m.freeze){
      const foes=s.opp.filter(t=>t.hp>0&&!t.dormant&&!t.stealth&&!t.immune);
      if(foes.length){for(const t of foes)out.push({kind:'play',id:c.id,targetId:t.id});continue}
    }
    if(m.kind==='lessons'){
      for(const b of [...s.me,...s.opp])if(b.type==='MINION'&&b.hp>0&&!b.dormant&&!(b.side==='opp'&&b.stealth))out.push({kind:'play',id:c.id,targetId:b.id});
      continue;
    }
    // decks/priest-egg: a spell or battlecry that points at one minion (Haunt, Hold Them Off!,
    // Holy Smite, Eternal Firebolt, Servant of Zuramat, Dissolving Ooze).
    if(m.target){
      const ids=targetsOf(s,m);
      for(const id of ids)out.push({kind:'play',id:c.id,targetId:id});
      // A battlecry with no target still lands the body; Power Word: Barrier still grows the hand.
      if(!ids.length&&m.optional)out.push({kind:'play',id:c.id});
      continue;                                        // with no legal target the card is not playable
    }
    if(m.chooseDiscard){
      const picks=s.hand.filter(x=>x.id!==c.id);
      if(picks.length){for(const x of picks)out.push({kind:'play',id:c.id,targetId:x.id});continue}
    }
    // decks/warrior-c3: Zilliax may merge into a friendly Mech; with none (or by choice) it lands on its own.
    if(m.magnetic){
      for(const host of hosts)out.push({kind:'play',id:c.id,targetId:host.id});
      if(free<=0)continue;                               // full board: only the merge is legal
    }
    out.push({kind:'play',id:c.id});
  }
  for(const x of s.sites??[])if(x.ready&&SITE_DISCARD_DRAW.test(x.text))out.push({kind:'use',id:x.id});
  // Prepare (whole games only; the live client cannot click it): once a card, spend all the mana left.
  if(s.game)for(const c of s.hand)if(!c.prepared&&PREPARE.test(c.text)&&modelOf(s,c))out.push({kind:'prepare',id:c.id});
  // Forge (whole games only): a FORGE card the model can still play, for two mana.
  if(s.game)for(const c of s.hand)if(c.raw?.FORGE!=null&&!c.forged&&s.mana>=2&&modelOf(s,c))out.push({kind:'forge',id:c.id});
  if(s.game&&s.mana>=1&&s.deck.length)for(const c of s.hand)
    if(SNAKE_OIL.test(c.text)||['DED_004','DED_527','SW_023','SW_441'].includes(c.raw?.cardId))out.push({kind:'trade',id:c.id});
  if(s.game)out.push({kind:'end'});
  return out;
}

function strike(dealer,victim,n){
  if(n<=0)return;
  if(victim.ds){victim.ds=false;return}
  if(victim.immune)return;
  if(victim.type==='HERO'){
    // decks/priest-shadow: Voidtouched Attendant makes both heroes take one extra.
    n+=victim.heroBonus??0;
    const soak=Math.min(victim.armor,n);victim.armor-=soak;n-=soak;
    victim.heroHurt=true;                                      // damage absorbed by Armor still counts
  }
  victim.hp-=n;
  if(dealer.poison&&victim.type==='MINION')victim.hp=Math.min(victim.hp,0);
  return true;
}

function armorChanged(s,side){
  const seat=side==='me'?s:s.them;
  if(seat)seat.armorChanged=true;
}

// Both seats can gain or lose Armor during a turn, including while the simulator resolves a
// Deathrattle from the other player's perspective. Stoneskin reads the flag of its own seat.
function ga(s,side,n){
  const h=hero(s,side);
  if(!h||!(n>0))return 0;
  h.armor=(h.armor??0)+n;
  armorChanged(s,side);
  return n;
}

const armorSources=(s,side)=>(side==='me'?s.me:s.opp)
  .filter(b=>b.cardId==='EX1_402'&&b.hp>0&&!b.silenced&&!b.dormant).length;
// Damage triggers are collected before removing mortally wounded minions.
function hurt(s,dealer,victim,n,sources){
  if(!(n>0)||!victim||victim.hp<=0)return;
  if(victim.type==='HERO'&&!victim.immune&&!victim.ds){
    // A live plan state has no opponent seat (only s.opp), so a missing seat simply has no Bulwark.
    const seat=victim.side==='me'?s:s.them,w=seat?.weapon;
    if(w&&(w.cardId==='BT_781'||/loses\s+1\s+durability instead/i.test(w.text??''))&&(w.durability??0)>0){
      w.durability-=1;
      if(w.durability<=0){
        const h=seat===s?hero(s,'me'):hero(s,'opp');
        if(h)h.atk=Math.max(0,h.atk-w.atk);
        seat.weapon=null;
        s.cardEvents=(s.cardEvents??0)+1;
      }
      return;
    }
  }
  const side=victim.side,armor=victim.armor;
  const smiths=victim.type==='MINION'?(sources?.[side]??armorSources(s,side)):0;
  const hit=strike(dealer,victim,n);
  if(hit){
    // Warptooth counts distinct friendly characters on our own turn, including fatal hits.
    // A temporarily flipped board (opponent Deathrattle) still has the original turn number.
    if(s.game&&s.warpTracking&&((s.turn-1)%2===(side==='me'?s.seat:s.them.seat))
        &&s.warpHits.length<4&&!s.warpHits.includes(victim.id)){
      s.warpHits=[...s.warpHits,victim.id];
      if(s.warpHits.length===4)s.warpPending=true;
    }
    if(victim.type==='HERO'&&victim.armor!==armor)armorChanged(s,side);
    if(victim.type==='MINION')ga(s,side,smiths+(victim.cardId==='BOT_059'&&!victim.silenced?2:0));
  }
  return hit;
}

function damageBatch(s,targets,damage){
  const sources={me:armorSources(s,'me'),opp:armorSources(s,'opp')};
  for(const b of targets)hurt(s,{},b,typeof damage==='function'?damage(b):damage,sources);
}

// A hit to every living minion, once or several times: Bladestorm's untilDeath and Aftershocks' three
// waves. Each wave settles deaths before the next, as the game does. Outside whole games only the
// first wave is arithmetic and the rest is unknown, so the step is marked inexact.
function waves(s,n,{times=1,untilDeath=false,maxWaves=30}={}){
  // "Repeat until one dies" has no printed repeat count: keep hitting until a death (or the safety
  // cap), while a fixed-times card like Aftershocks stops after its waves.
  const count=untilDeath?maxWaves:Math.max(1,Math.min(times,maxWaves));
  // Deaths are counted per turn, so the "repeat until one dies" stop must only look at deaths from
  // these waves: a minion that died earlier this turn used to stop Bladestorm after one wave.
  const died0=s.died??0,them0=s.them?.died??0;
  for(let w=0;w<count;w++){
    const alive=[...s.me,...s.opp].filter(b=>b.type==='MINION'&&b.hp>0&&!b.dormant);
    if(!alive.length)break;
    damageBatch(s,alive,n);
    if(!s.game)return {exact:false,note:'the later waves depend on what dies first; observe and replan'};
    reap(s);
    if(untilDeath&&((s.died??0)>died0||(s.them?.died??0)>them0))break;
  }
  return {exact:true,note:''};
}

// decks/warrior-c2: Brawl keeps one minion of either side, picked at random. In a whole game the pick
// is sampled from the seed; a live plan cannot know it, so the step is refused there. Destroying is
// hp=0, so Divine Shield does not stop it and the Deathrattles fire in apply's reap.
function brawl(s){
  const all=[...s.me,...s.opp].filter(b=>b.type==='MINION'&&b.hp>0&&!b.dormant);
  if(all.length<=1)return {s,exact:true,note:''};
  if(!s.game)return {s,exact:false,note:'Brawl leaves a random survivor; observe and replan'};
  const keep=all[roll(s,all.length)];
  for(const b of all)if(b!==keep)b.hp=0;
  return {s,exact:true,note:`brawl kept ${keep.name}`};
}

// Apply a step. Returns {s,exact,note}: exact=false means the result is a best guess and the plan
// must stop after this step.
function applyStep(s0,m){
  const s=clone(s0);
  if(m.kind==='end')return {s:passTurn(s),exact:true,note:''};
  if(m.kind==='trade'){
    const i=s.hand.findIndex(c=>c.id===m.id),[card]=s.hand.splice(i,1);
    s.mana--;
    pull(s,1);
    if(card.raw.cardId==='DED_527')card.raw={...card.raw,HEALTH:card.raw.HEALTH+2};
    if(card.raw.cardId==='DED_004'){
      const spells=s.hand.filter(x=>x.type==='SPELL');
      if(spells.length){const x=spells[roll(s,spells.length)];x.cost=Math.max(0,x.cost-1)}
    }
    const at=roll(s,s.deck.length+1);
    s.deck=[...s.deck.slice(0,at),card.raw,...s.deck.slice(at)];
    return {s,exact:true,note:''};
  }
  if(m.kind==='choose'){
    const {kind,sourceId}=s.choice;
    s.choice=null;settle(s,kind,m.id,sourceId);
    if(!s.choice&&s.questPending){s.questPending=false;wild.quest(s)}
    if(!s.choice&&s.repeatXl){
      const id=s.repeatXl;delete s.repeatXl;
      resolveHighlander(s,id);
    }
    // A second Ritual of C'Thun that came due on the same turn waits for the first pick to finish.
    if(!s.choice&&s.pendingCthun>0){s.pendingCthun--;cthun(s)}
    return {s,exact:true,note:''};
  }
  if(m.kind==='forge'){
    // Forge: two mana, and this card in hand is replaced by its forged definition, same entity id.
    const i=s.hand.findIndex(c=>c.id===m.id),c=s.hand[i];
    if(!c||c.forged||s.mana<2)return {s,exact:false,note:'forge no longer legal; observe and replan'};
    const cardId=c.cardId??c.raw?.cardId;
    const forged=s.game?.cards?.[cardId+'t'];
    if(!forged)return {s,exact:false,note:'forged version not modelled'};
    s.mana-=2;
    const raw={...c.raw,cardId:forged.id,CARDTYPE:forged.type,name:forged.name,text:flat(forged.text??''),
      COST:forged.cost??0,school:forged.spellSchool??null,races:forged.races??(forged.race?[forged.race]:[]),
      ...(forged.attack!=null?{ATK:forged.attack}:{}),...(forged.health||forged.durability?{HEALTH:forged.health||forged.durability}:{})};
    delete raw.FORGE;
    s.hand[i]={...c,cost:raw.COST,atk:num(raw.ATK??c.atk),hp:num(raw.HEALTH??c.hp),playable:true,raw,text:raw.text,forged:true};
    return {s,exact:true,note:''};
  }
  if(m.kind==='power'){
    const h=hero(s,'me');
    // decks/priest-shadow: Mind Spike (Shadowform) picks a character and deals 2 damage to it.
    if(s.game&&s.power.damage&&m.targetId!=null){
      const t=[...s.me,...s.opp].find(b=>b.id===m.targetId);
      s.mana-=powerCost(s);s.power.used=true;
      if(t){
        const before=hpOf(t);
        hurt(s,{},t,s.power.damage);
        if(t.type==='HERO'&&t.side==='opp')s.faceDealt+=before-hpOf(t);
        if(s.power.bullet)resolveBullet(s);
      }
      return {s,exact:true,note:''};
    }
    // decks/warrior: Armor Up is pure Armor, not Attack.
    if(s.power.armor){
      s.mana-=powerCost(s);s.power.used=true;ga(s,'me',s.power.armor);
      return {s,exact:true,note:''};
    }
    s.mana-=powerCost(s);s.power.used=true;h.atk+=s.power.gain;
    if(s.game&&s.power.cardId==='HERO_04bp'){tokens(s,{name:'Silver Hand Recruit',atk:1,hp:1,n:1,with:''});return {s,exact:true,note:''}}
    if(s.game&&s.power.cardId==='HERO_03bp'){wild.roguePower(s);return {s,exact:true,note:''}}
    // Blessing of the Moon: three Priest cards the mana left can pay for after the cut; the pick is Temporary.
    if(s.power.bless&&s.game){
      const cut=s.power.bless,picks=sample(s,blessPool(s).filter(r=>Math.max(0,cost(r)-cut)<=s.mana),3).map(r=>r.cardId);
      if(picks.length)offer(s,'bless',picks);
      return {s,exact:true,note:''};
    }
    // Lesser Heal and its imbued versions: restore Health to the hero, else to the worst-wounded body.
    if(s.power.heal){
      const hurt=s.me.filter(b=>b.type==='MINION'&&b.hp<b.maxHp).sort((a,b)=>(a.hp-a.maxHp)-(b.hp-b.maxHp));
      const t=h.hp<h.maxHp?h:hurt[0];
      if(t)t.hp=Math.min(t.maxHp,t.hp+s.power.heal);
      return {s,exact:true,note:''};
    }
    if(s.power.draw&&s.game){
      pull(s,s.power.draw);hurt(s,{},h,s.power.selfHit);
      return {s,exact:true,note:''};
    }
    if(s.power.draw){
      const r=drawFrom(s,s.power.draw);
      hurt(s,{},h,s.power.selfHit+r.damageMin);
      s.drawnUnknown=(s.drawnUnknown??0)+Math.max(0,r.cardsMax-r.burnMax);
      return {s,exact:false,note:`draw ${s.power.draw}; at most ${r.cardsMax} hand cards, at least ${r.damageMin} draw damage and ${s.power.selfHit} self-damage; observe the hand and replan`};
    }
    // Totemic Call: a random basic Totem (the deck's own power under Mug'Zee's start is not modelled).
    if(s.power.summon){if(s.game)totem(s);return {s,exact:true,note:''}}
    enableHero(s,h);
    return {s,exact:true,note:''};
  }
  if(m.kind==='attack'){
    const a=s.me.find(b=>b.id===m.id),t=s.opp.find(b=>b.id===m.targetId);
    let exact=true;const notes=[];
    if(COMBAT_TRIGGER.test(a.text)||COMBAT_TRIGGER.test(t.text)&&!enemyDrawOnly(t)){exact=false;notes.push('a combat trigger fires')}
    // After-attack discards resolve after combat and death frees board space.
    const sword=s.game&&a.type==='HERO'&&s.weapon?.cardId==='SW_075t';
    const afterWeapon=a.type==='HERO'&&s.weapon?.text?s.weapon.text:null;
    const before=hpOf(t);
    const handCannon=s.game&&a.type==='HERO'&&s.weapon?.cardId==='CAP_103';
    const imbued=a.type==='HERO'&&['REV_933','REV_933t'].includes(s.weapon?.cardId)?s.weapon.cardId:null;
    const attackingPirate=s.game&&a.type==='MINION'&&pirate(a);
    if(attackingPirate){
      const n=pirateEffects(s,'VAC_938',a);
      if(n)grow(a,{atk:n,hp:n});
    }
    const hitT=hurt(s,a,t,a.atk+(attackingPirate?pirateEffects(s,'CAP_104'):0));
    if(t.type==='MINION')hurt(s,t,a,t.atk);
    if(hitT&&a.lifesteal){const h=hero(s,'me');if(h)h.hp=Math.min(h.maxHp,h.hp+a.atk)}
    if(t.type==='HERO')s.faceDealt+=before-hpOf(t);
    a.attacks++;a.stealth=false;
    if(a.type==='HERO'&&s.weapon?.durability!=null){
      s.weapon.durability--;
      if(s.game&&s.weapon.cardId==='DEEP_014')pull(s,1);
      if(s.game&&s.weapon.cardId==='GDB_726'&&s.weapon.durability<=0)s.librams=(s.librams??0)+1;
      if(s.weapon.durability<=0){a.atk=Math.max(0,a.atk-s.weapon.atk);s.weapon=null;if(s.game){a.lifesteal=false;s.cardEvents=(s.cardEvents??0)+1}}
    }
    for(const b of [a,t])if(b.hp<=0&&b.type==='MINION'&&ON_DEATH.test(ownText(b.text))&&!enemyDrawOnly(b)&&!(s.game&&b.cardId==='SCH_526')){exact=false;notes.push(`${b.name} dies with a Deathrattle/Reborn`)}
    bury(s);
    if(imbued){
      for(const b of s.me)if(b.type==='MINION'&&b.hp>0&&!b.dormant&&b.hp<b.maxHp)
        grow(b,{atk:imbued==='REV_933t'?2:1,hp:2});
    }else if(handCannon){
      fireCannoneers(s);
    }else if(sword){
      s.them.crystals=0;s.them.mana=0;
    }else if(afterWeapon&&s.game&&AXE.test(afterWeapon)){
      if(t.type==='MINION'&&t.hp<=0)axeDraw(s);
    }else if(afterWeapon&&s.game&&LASH.test(afterWeapon)){
      lash(s);
    }else if(afterWeapon&&s.game&&EYEMAUL.test(afterWeapon)){
      tokens(s,{n:2,atk:2,hp:2,with:'rush',name:'Elemental'});
    }else if(afterWeapon&&s.game&&TINY_PAL.test(afterWeapon)){
      tinyPal(s);
    }else if(afterWeapon){
      if(DISCARD_HIGH.test(afterWeapon)&&a.hp>0){const r=discard(s,'high');exact&&=r.exact;if(r.note)notes.push(r.note)}
      else if(!DISCARD_HIGH.test(afterWeapon)&&!/loses\s+1\s+durability instead/i.test(afterWeapon)){exact=false;notes.push('weapon triggers an unmodelled effect')}
    }
    if(s.game&&a.type==='HERO'&&a.hp>0){
      for(const b of s.me){
        if(activePirateEffect(b,'NX2_028')){ga(s,'me',4);pull(s,1)}
        if(activePirateEffect(b,'DED_519')){
          const damage=2+pirateEffects(s,'CAP_104');
          cannonHit(s,b,damage);cannonHit(s,b,damage);
          reap(s);
        }
      }
    }
    return {s,exact,note:notes.join('; ')};
  }
  if(m.kind==='prepare'){
    // Prepare: all the mana left (X) is spent and the card costs X+1 less from now on.
    const c=s.hand.find(x=>x.id===m.id);
    c.cost=Math.max(0,c.cost-s.mana-1);c.raw={...c.raw,COST:c.cost};c.prepared=true;s.mana=0;
    return {s,exact:true,note:''};
  }
  if(m.kind==='use'){
    if(s.game&&m.ability){wild.titan(s,m);return {s,exact:true,note:''}}
    if(s.game&&m.targetId!=null){
      const god=s.hasWild&&s.me.find(b=>b.id===m.id&&b.cardId==='BE_013');
      if(god){
        god.godPlays=(god.godPlays??0)+1;
        god.godUsed=[...(god.godUsed??[]),m.targetId];
        god.canAttack=false;
        pickAbility(s,m.targetId,{self:god.id,times:god.godTimes??1});
        return {s,exact:true,note:''};
      }
      const nzoth=s.me.find(b=>b.id===m.id&&b.cardId==='BE_017');
      if(nzoth){useNzoth(s,nzoth,m.targetId);return {s,exact:true,note:''}}
    }
    s.sites=s.sites.map(x=>({...x}));
    const x=s.sites.find(x=>x.id===m.id);
    x.ready=false;
    if(x.durability!=null&&--x.durability<=0){s.sites=s.sites.filter(y=>y!==x);s.locations--}
    if(s.game){
      // Closed for the owner's next turn, open again on the one after.
      x.cooldown=2;
      offer(s,'site',sample(s,s.hand.map(c=>c.id),3));
      return {s,exact:true,note:''};
    }
    // The game shows three of the hand and the player picks: which three is not ours to know.
    if(s.hand.length)s.uncertainDiscard=s.hand.map(c=>({id:c.id,name:c.name,cost:c.cost}));
    const r=drawFrom(s,2);
    const h=hero(s,'me');if(h)hurt(s,{},h,r.damageMin);
    s.drawnUnknown=(s.drawnUnknown??0)+Math.max(0,r.cardsMax-r.burnMax);
    return {s,exact:false,note:`${x.name}: a chosen discard, then draw 2; at least ${r.damageMin} draw damage; observe the hand and replan`};
  }
  if(m.kind==='play'){
    const i=s.hand.findIndex(c=>c.id===m.id),c=s.hand[i],model=modelOf(s,c);
    s.mana-=costOf(s,c);s.hand.splice(i,1);
    s.cardEvents=(s.cardEvents??0)+1;                            // Ceaseless counts every card played
    if(model.kind==='wild'){
      wild.spell(s,c,m.targetId,costOf(s0,c));
      return {s,exact:true,note:''};
    }
    const edge=i===0||i===s.hand.length;                          // Outcast: played from either end of the hand
    if(model.kind==='darkbomb'||model.kind==='shadowRounds'){
      let t=[...s.me,...s.opp].find(b=>b.id===m.targetId);
      const shadow=model.kind==='shadowRounds';
      while(t){
        const before=hpOf(hero(s,'opp'));
        hurt(s,{},t,(shadow?2:3)+spellBonus(s));
        s.faceDealt+=before-hpOf(hero(s,'opp'));
        if(t.hp>0||t.type==='HERO')break;
        if(!shadow){
          drawPick(s,1,d=>d.CARDTYPE==='SPELL'&&d.school==='SHADOW');
          break;
        }
        const rest=s.opp.filter(b=>b.type==='MINION'&&b.hp>0&&!b.dormant);
        t=rest.length?rest[roll(s,rest.length)]:null;
      }
      return {s,exact:true,note:''};
    }
    if(model.kind==='splitDamage'){
      const enemy=model.enemyOnly;
      const count=(enemy?5:1+s.hand.length)+spellBonus(s);
      let killed=0;
      for(let j=0;j<count;j++){
        const pool=(enemy?s.opp:[...s.me,...s.opp]).filter(b=>b.type==='MINION'&&b.hp>0&&!b.dormant);
        if(!pool.length)break;
        const t=pool[roll(s,pool.length)];
        hurt(s,{},t,1);
        if(t.hp<=0)killed++;
      }
      if(enemy){
        const h=hero(s,'me');
        h.hp=Math.min(h.maxHp,h.hp+2*killed);
      }
      return {s,exact:true,note:''};
    }
    if(model.kind==='cataclysm'){
      for(const t of [...s.me,...s.opp])if(t.type==='MINION'&&!t.dormant)t.hp=0;
      const ids=sample(s,s.hand.map(x=>x.id),2);
      for(const id of ids)discard(s,'pick',id);
      return {s,exact:true,note:''};
    }
    if(model.kind==='sacrifice'){
      const t=s.me.find(b=>b.id===m.targetId);
      const enough=s.me.filter(b=>b.type==='MINION'&&b.hp>0&&!b.dormant).length>=5;
      t.hp=0;
      if(model.pact){const h=hero(s,'me');h.hp=Math.min(h.maxHp,h.hp+8)}
      if(model.aoe)damageBatch(s,s.opp.filter(b=>b.type==='MINION'&&!b.dormant),2+spellBonus(s));
      if(model.ritual&&enough){
        reap(s);
        const n=s.me.length;
        tokens(s,{n:1,name:'Demon',atk:5,hp:5});
        if(s.me.length>n)s.me.at(-1).race='DEMON';
      }
      return {s,exact:true,note:''};
    }
    if(model.kind==='welding'){
      if(s.hand.length){
        const damage=Math.max(...s.hand.map(x=>costOf(s,x)))+spellBonus(s);
        discard(s,'high');
        if(damage>0)waves(s,damage);
      }
      return {s,exact:true,note:''};
    }
    if(model.kind==='fracking'){
      offer(s,'fracking',s.deck.slice(-3).map(d=>d.entityId));
      return {s,exact:true,note:''};
    }
    if(model.kind==='rageSpell'){
      const jam=model.id==='JAM_013',target=[...s.me,...s.opp].find(b=>b.id===m.targetId);
      if(jam||m.targetId!=null){
        const gain=jam?3:2;
        grow(target,{atk:gain,hp:gain});
      }
      if(jam||m.targetId==null){
        damageBatch(s,[...s.me,...s.opp].filter(b=>b!==target&&b.type==='MINION'&&b.hp>0&&!b.dormant),1+spellBonus(s));
        if(jam)s.overload=(s.overload??0)+1;
        bury(s);
      }
      return {s,exact:true,note:''};
    }
    if(model.kind==='pirateSpell'){
      if(model.id==='ETC_372')pull(s,applauseDraws(s.me));
      else if(model.id==='BT_124'){
        const n=s.hand.length;
        drawPick(s,1,d=>d.CARDTYPE==='WEAPON');
        if(s.hand.length>n)growCard(s.hand[n],1,1);
      }
      else if(model.id==='CAP_102'){pull(s,2);summonCannoneers(s)}
      else offer(s,'hookPirate',sample(s,s.game.pirates,3));
      return {s,exact:true,note:''};
    }
    if(model.kind==='renoHero'){
      const h=hero(s,'me');
      ga(s,'me',5);
      if(h.startedSingleton)s.opp=s.opp.filter(x=>x.type!=='MINION');
      h.heroClass??=s.game.cards[h.cardId]?.cardClass;
      h.name=c.name;h.cardId='WW_0700';
      loadBullet(s,roll);
      return {s,exact:true,note:''};
    }
    if(model.kind==='xlSpell'){
      resolveHighlander(s,model.xl);
      return {s,exact:true,note:''};
    }
    if(model.kind==='studies'){
      s.studies=1;
      const pool=s.game.outcast;
      if(pool.length)offer(s,'studies',sample(s,pool,3));
      else pull(s,1);
      return {s,exact:true,note:''};
    }
    if(model.kind==='harvest'){pull(s,1);dormantSeed(s);return {s,exact:true,note:''}}
    if(model.kind==='slumber'){offer(s,'slumber',['EDR_820a','EDR_820b']);return {s,exact:true,note:''}}
    if(model.kind==='infest'){
      for(let k=0;k<2;k++)gain(s,{...s.game.extra['Gorishi Stinger'],entityId:-(++s.nextToken)});
      return {s,exact:true,note:''};
    }
    if(model.kind==='sting'||model.kind==='cavern'){
      const t=[...s.me,...s.opp].find(b=>b.id===m.targetId);
      if(t){
        if(model.kind==='sting'){hurt(s,{},t,2);spawn(s,'Silithid Grub',1)}
        else hurtSteal(s,t,2);
      }
      return {s,exact:true,note:''};
    }
    if(model.kind==='laststand'){
      const all=[...s.me,...s.opp].filter(b=>b.type==='MINION'&&!b.dormant);
      for(const b of all)hurt(s,{},b,1);
      pull(s,all.filter(b=>b.hp<=0).length);
      return {s,exact:true,note:''};
    }
    if(model.kind==='portal'){portal(s,model.stage);return {s,exact:true,note:''}}
    if(model.kind==='location'){
      s.locations++;
      if(s.sites)s.sites=[...s.sites,{...weaponBody(c.raw),ready:!!s.game}];
      return {s,exact:true,note:''};
    }
    // decks/priest-egg
    if(model.kind==='aoe'){
      for(const b of [...s.me,...s.opp])if(b.type==='MINION'&&!b.dormant)hurt(s,{},b,model.damage);
      return {s,exact:true,note:''};
    }
    // decks/priest-azalina: Moonwell hits every enemy character and heals every friendly one.
    if(model.kind==='moonwell'){
      for(const b of s.opp)if(!b.dormant)hurt(s,{},b,model.damage);
      for(const b of s.me)if(!b.dormant&&b.hp>0)b.hp=Math.min(b.maxHp,b.hp+model.heal);
      return {s,exact:true,note:''};
    }
    if(model.kind==='ruin'){
      for(const b of [...s.me,...s.opp])if(b.type==='MINION'&&!b.dormant&&b.atk>=5)b.hp=0;
      return {s,exact:true,note:''};
    }
    // decks/priest-azalina: Unshackle Soul, and Dark Terraforming's 5 that spreads out one less each step.
    if(model.kind==='destroyMinion'){
      const t=[...s.me,...s.opp].find(b=>b.id===m.targetId);
      if(t)t.hp=0;
      return {s,exact:true,note:''};
    }
    if(model.kind==='terraform'){
      const t=[...s.me,...s.opp].find(b=>b.id===m.targetId);
      if(t){
        const row=(t.side==='me'?s.me:s.opp).filter(b=>b.type==='MINION'),i=row.indexOf(t);
        row.forEach((b,j)=>{const n=model.damage-Math.abs(j-i);if(n>0&&!b.dormant)hurt(s,{},b,n)});
      }
      return {s,exact:true,note:''};
    }
    if(model.kind==='boltMinion'){
      const t=[...s.me,...s.opp].find(b=>b.id===m.targetId);
      if(t){
        const bonus=model.spell?spellBonus(s):0;
        hurt(s,{},t,model.damage+bonus);
        if(model.lifesteal){const h=hero(s,'me');if(h)h.hp=Math.min(h.maxHp,h.hp+model.damage+bonus)}
        // Eternal Firebolt comes back at the end of the turn; here at once (documented approximation).
        if(model.returnOnKill&&t.hp<=0)gain(s,{...c.raw,entityId:-(++s.nextToken)});
        // decks/priest-shadow: Mind Sear's 3 to the enemy hero when the minion dies.
        if(model.killFace&&t.hp<=0){
          const e=hero(s,'opp');
          if(e){const before=hpOf(e);hurt(s,{},e,model.killFace+bonus);s.faceDealt=(s.faceDealt??0)+before-hpOf(e)}
        }
      }
      return {s,exact:true,note:''};
    }
    // decks/priest-shadow
    if(model.kind==='raiseDead'){
      const h=hero(s,'me');
      if(h)hurt(s,{},h,model.damage+spellBonus(s));
      for(const rec of sample(s,s.grave??[],2))gain(s,cardOf(s,rec));
      return {s,exact:true,note:''};
    }
    if(model.kind==='faceDamage'){
      const t=hero(s,'opp');
      if(t){const before=hpOf(t);hurt(s,{},t,model.damage+(model.spell?spellBonus(s):0));s.faceDealt=(s.faceDealt??0)+before-hpOf(t)}
      return {s,exact:true,note:''};
    }
    if(model.kind==='bothHeroes'){
      const n=model.damage+(model.spell?spellBonus(s):0);
      for(const side of ['me','opp']){
        const t=hero(s,side);
        if(t){const before=hpOf(t);hurt(s,{},t,n);if(side==='opp')s.faceDealt=(s.faceDealt??0)+before-hpOf(t)}
      }
      return {s,exact:true,note:''};
    }
    if(model.kind==='buffMinion'){
      const t=[...s.me,...s.opp].find(b=>b.id===m.targetId);
      if(t){
        grow(t,{atk:model.atk,hp:model.hp});
        if(model.taunt)t.taunt=true;
        if(model.reborn)t.reborn=true;
        if(model.lifesteal)t.lifesteal=true;
      }
      return {s,exact:true,note:''};
    }
    if(model.kind==='slime'){slimeBurst(s);return {s,exact:true,note:''}}
    if(model.kind==='ectoplasm'){
      for(const e of s.slimePile??[])summonDiscard(s,{id:-(++s.nextToken),name:e.raw.name,atk:e.atk,hp:e.hp,raw:e.raw});
      s.slimePile=[];
      return {s,exact:true,note:''};
    }
    if(model.kind==='undeath'){rattleSome(s,model.n);return {s,exact:true,note:''}}
    // decks/warrior-c2 (2026-12-11): Bladestorm, Man the Cannons, Aftershocks, Sanitize (and its
    // forged version), Shield Shatter and Brawl. Each number is the printed one plus Spell Damage,
    // except Bladestorm, whose 1 is repeated until a death rather than scaled.
    if(model.kind==='bladestorm'){const r=waves(s,1+spellBonus(s),{untilDeath:true});return {s,...r}}
    if(model.kind==='cannons'){
      const all=[...s.me,...s.opp].filter(b=>b.type==='MINION'&&b.hp>0&&!b.dormant);
      const bonus=spellBonus(s);
      damageBatch(s,all,b=>(b.id===m.targetId?model.main:model.splash)+bonus);
      return {s,exact:true,note:''};
    }
    if(model.kind==='aftershocks'){const r=waves(s,model.wave+spellBonus(s),{times:model.times});return {s,...r}}
    if(model.kind==='sanitize'){
      if(model.forgeArmor)ga(s,'me',model.forgeArmor);
      const r=waves(s,(hero(s,'me')?.armor??0)+spellBonus(s),{times:1});return {s,...r};
    }
    if(model.kind==='shieldShatter'){const r=waves(s,model.damage+spellBonus(s),{times:1});return {s,...r}}
    if(model.kind==='brawl')return brawl(s);
    // Intertwined Fate: a copy from our deck, then one from theirs (picked by card id).
    // decks/priest-azalina-cthun: Entropic Rift's Shadow spells come from the Priest ones the simulator can play.
    if(model.kind==='rift'){
      if(!s.game)return {s,exact:false,note:'random Shadow spells; observe and replan'};
      const pool=blessPool(s).filter(r=>r.CARDTYPE==='SPELL'&&r.school==='SHADOW');
      for(let k=0;k<model.n&&pool.length;k++){const raw=pool[roll(s,pool.length)];gain(s,{...raw,entityId:-(++s.nextToken)})}
      return {s,exact:true,note:''};
    }
    if(model.kind==='fate'&&s.game){
      offer(s,'fate1',sample(s,[...new Set(s.deck.map(d=>d.cardId))],3));
      return {s,exact:true,note:''};
    }
    if(model.kind==='barrier'){
      const t=s.me.find(b=>b.id===m.targetId);if(t)t.ds=true;
      for(const x of s.hand)if(x.type==='MINION')growCard(x,0,2);
      return {s,exact:true,note:''};
    }
    // Elder Word: Flay and Foresight; the repeat on the next Shadow spell is in afterPlay.
    if(model.kind==='flay'||model.kind==='drawReduce'&&s.game){elderWord(s,model);return {s,exact:true,note:''}}
    // decks/warrior-c1 (2026-12-11): Shield Slam, Frozen Buckler, Shield Block and Bash.
    if(model.kind==='shieldSlam'){
      const t=[...s.me,...s.opp].find(b=>b.id===m.targetId);
      if(t)hurt(s,{},t,(hero(s,'me')?.armor??0)+spellBonus(s));
      return {s,exact:true,note:''};
    }
    if(model.kind==='armorDelayed'){
      ga(s,'me',model.gain);
      s.timers=[...(s.timers??[]),{left:1,effect:'loseArmor',n:model.lose}];
      return {s,exact:true,note:''};
    }
    if(model.kind==='armorDraw'){
      ga(s,'me',model.armor);pull(s,model.draw);
      return {s,exact:true,note:''};
    }
    if(model.kind==='bash'||model.kind==='snakeOil'){
      const t=[...s.me,...s.opp].find(b=>b.id===m.targetId);
      if(t){
        const before=hpOf(t);
        hurt(s,{},t,(model.damage??0)+spellBonus(s));
        if(t.type==='HERO'&&t.side==='opp')s.faceDealt+=before-hpOf(t);
      }
      if(model.armor)ga(s,'me',model.armor);
      return {s,exact:true,note:''};
    }
    if(model.kind==='discover'&&s.game){
      // Three different cards of the deck, never another copy of the spell itself.
      const names=[...new Set(s.deck.filter(d=>d.name!==c.name).map(d=>d.name))];
      offer(s,'discover',sample(s,names,3).map(n=>s.deck.find(d=>d.name===n).entityId));
      return {s,exact:true,note:''};
    }
    if(model.kind==='discover'){
      const left=s.drawState.me.deckCount==null?null:Number(s.drawState.me.deckCount)-(s.drawnUnknown??0);
      if(left!=null&&left<=0)return {s,exact:true,note:''};
      s.drawnUnknown=(s.drawnUnknown??0)+1;
      return {s,exact:false,note:'discover a card from the deck; observe the hand and replan'};
    }
    if(model.kind==='bolt'){
      const t=[...s.me,...s.opp].find(b=>b.id===m.targetId),before=hpOf(t);
      let exact=!boosted(s);const notes=exact?[]:['Spell Damage changes the hit'];
      hurt(s,{},t,model.damage);
      if(t.side==='opp'&&t.type==='HERO')s.faceDealt+=before-hpOf(t);
      if(t.hp<=0&&t.type==='MINION'&&ON_DEATH.test(ownText(t.text))&&!enemyDrawOnly(t)){exact=false;notes.push(`${t.name} dies with a Deathrattle/Reborn`)}
      bury(s);
      if(s.game){
        if(s.hand.length)discard(s,'pick',s.hand[roll(s,s.hand.length)].id);
        return {s,exact:true,note:''};
      }
      // One card left is the one discarded; among several the game picks at random.
      if(s.hand.length<=1||s.drawnUnknown>0){const r=discard(s,'high');exact&&=r.exact;if(r.note)notes.push(r.note)}
      else{s.uncertainDiscard=s.hand.map(c=>({id:c.id,name:c.name,cost:c.cost}));exact=false;notes.push(`random discard among ${s.hand.map(c=>c.name).join(', ')}; no particular outcome assumed`)}
      return {s,exact,note:notes.join('; ')};
    }
    if(model.kind==='barrage'){
      const result=splitDamage(s,model.damage);
      if(model.shreds)shuffleShreds(s,model.shreds);
      return {s,...result};
    }
    if(model.kind==='mana'){
      s.mana+=model.gain;
      // A newly affordable supported card is a future step, not an invented
      // current game option. The live queue still checks its actual legality.
      for(const held of s.hand)if(costOf(s,held)>s0.mana&&costOf(s,held)<=s.mana&&modelOf(s,held))held.playable=true;
      return {s,exact:true,note:''};
    }
    if(model.kind==='armor'){ga(s,'me',model.n);return {s,exact:true,note:''}}
    if(model.kind==='randomSummon'&&s.game){conjure(s,model.n,model.cost);return {s,exact:true,note:''}}
    if(model.kind==='randomSummon'){
      s.pendingSummons={sourceId:c.id,n:model.n,cost:model.cost,via:'play'};
      return {s,exact:false,note:`summon up to ${model.n} random ${model.cost}-Cost minions; identities, stats and buff eligibility unknown; observe and replan`};
    }
    if(model.kind==='draw'&&s.game){
      pull(s,model.n,/\btemporary\b/i.test(c.text));
      if(model.outcast&&edge)pull(s,model.outcast.draw);
      return {s,exact:true,note:''};
    }
    if(model.kind==='draw'){
      const r=drawFrom(s,model.n);
      const h=hero(s,'me');if(h)hurt(s,{},h,r.damageMin);
      s.drawnUnknown=(s.drawnUnknown??0)+Math.max(0,r.cardsMax-r.burnMax);
      return {s,exact:false,note:`draw ${model.n}; at most ${r.cardsMax} hand cards and at least ${r.damageMin} draw damage; observe the hand and replan`};
    }
    if(model.kind==='weapon'){
      const h=hero(s,'me'),previous=s.weapon;
      s.weapon=weaponBody(c.raw);
      if(s.game&&previous)s.cardEvents++;
      if(h){h.atk=Math.max(0,h.atk-(previous?.atk??0))+s.weapon.atk;enableHero(s,h)}
      if(h&&s.game)h.lifesteal=weaponSteals(s.weapon);
      // Replacing an unknown Deathrattle weapon may change the board or hand.
      const exact=!previous||!ON_DEATH.test(previous.text);
      return {s,exact,note:exact?'':'replaced weapon has a Deathrattle'};
    }
    if(model.kind==='minion'){
      const b=body({...c.raw,entityId:c.id},'me');
      const charge=kw(c.raw,'CHARGE','charge'),rush=kw(c.raw,'RUSH','rush');
      Object.assign(b,{canAttack:!b.dormant&&(charge||rush),zeroReady:false,rushOnly:rush&&!charge,targets:new Set(),maxAttacks:b.windfury?2:1});
      // A fresh body has no targets from the game's options; charge/rush may hit what is open.
      if(b.canAttack)for(const t of s.opp)b.targets.add(t.id);
      const row=s.me.filter(x=>x.type==='MINION');
      const slot=model.adjacent?adjacentSlot(c.text,row.length):row.length;
      if(slot<row.length)s.me.splice(s.me.indexOf(row[slot]),0,b);
      else s.me.push(b);
      const cries=s.game&&hero(s,'me').doubleBattlecry?2:1;
      if(model.module==='TOY_330t97'){
        for(let j=0;j<cries;j++)summonDiscard(s,{...c,id:-(++s.nextToken)});
      }
      if(model.zola){
        const t=s.me.find(x=>x.id===m.targetId);
        const copy=t?.module?{...s.game.allById[t.cardId],module:t.module,ATK:t.atk,HEALTH:t.maxHp,
          COST:t.module==='TOY_330t97'?9:7,TAUNT:1,DIVINE_SHIELD:1,LIFESTEAL:1,RUSH:1,text:t.text}:s.game.allById[t?.cardId];
        if(copy)for(let j=0;j<cries;j++)gain(s,{...copy,entityId:-(++s.nextToken)});
      }
      if(s.game&&(model.xl||model.xavius||b.cardId==='TID_714')){
        // Only repeat the Battlecry. The first two Astalor Manathirst
        // effects are separate, while his last form replaces the damage.
        const id=model.xl??(model.xavius?'EDR_856':b.cardId);
        resolveHighlander(s,id,b);
        if(cries===2){
          if(s.choice)s.repeatXl=id;
          else resolveHighlander(s,id,b);
        }
        if(id==='RLK_222'&&s.crystals>=5){
          const t=[...s.me,...s.opp].find(x=>x.id===m.targetId);
          const before=hpOf(hero(s,'opp'));
          hurt(s,{},t,2);
          s.faceDealt+=before-hpOf(hero(s,'opp'));
        }
        if(id==='RLK_222t1'&&s.crystals>=8)ga(s,'me',5);
      }
      if(s.game&&pirate(b))pirateBattlecry(s,b);
      // decks/warrior-c3 (2026-12-11): Igneous Lavagorger dredges (the choice settles below), Lord
      // Barov sets the other minions' Health to 1, and Zilliax merges into a friendly Mech.
      {const cid=c.cardId??c.raw?.cardId;
       if(cid==='SCH_526'){
        for(const x of [...s.me,...s.opp])if(x!==b&&x.type==='MINION'&&x.hp>0&&!x.dormant)x.hp=x.maxHp=1;
      }else if(cid==='BOT_548'&&m.targetId!=null){
        const host=s.me.find(x=>x!==b&&x.id===m.targetId&&x.type==='MINION'&&x.hp>0&&x.race==='MECHANICAL');
        if(host){
          host.atk+=b.atk;host.hp+=b.hp;host.maxHp+=b.hp;
          if(b.taunt)host.taunt=true;
          if(b.ds)host.ds=true;
          if(b.lifesteal)host.lifesteal=true;
          if(b.windfury)host.windfury=true;
          if(b.rush){host.rush=true;if(!host.canAttack){host.canAttack=true;host.rushOnly=true;for(const t of s.opp)host.targets.add(t.id)}}
          host.text=(host.text?host.text+'\n':'')+b.text;
          s.me=s.me.filter(x=>x!==b);
        }
      }}
      // decks/warrior-c1 (2026-12-11): Armor Vendor splits 4 Armor, Drywhisker pays 2 per enemy
      // minion, Stoneskin draws only when the Armor changed this turn.
      {const wid=c.cardId??c.raw?.cardId;
       if(wid==='YOP_032'){ga(s,'me',4*cries);ga(s,'opp',4*cries)}
       else if(wid==='LOOT_367')ga(s,'me',2*cries*s.opp.filter(x=>x.type==='MINION'&&x.hp>0&&!x.dormant).length);
       else if(wid==='TTN_469'&&s.armorChanged)pull(s,2*cries);
       // decks/warrior-c2: The Ceaseless Expanse destroys every other minion, ours included. hp=0
       // skips damage and Divine Shield; apply's reap fires the Deathrattles.
       else if(wid==='GDB_142')for(const x of [...s.me,...s.opp])if(x!==b&&x.type==='MINION'&&!x.dormant)x.hp=0;}
      // decks/priest-shadow: a Voidtouched Attendant that just landed starts taxing both heroes.
      if(model.attendant&&s.game)recalcAuras(s);
      if(model.chooseDiscard&&m.targetId!=null){
        const r=discard(s,'pick',m.targetId);
        if(!r.exact)return {s,exact:false,note:r.note};
      }
      if(model.summon)tokens(s,model.summon);
      if(model.freeze&&m.targetId!=null){const t=s.opp.find(x=>x.id===m.targetId);if(t)t.frozen=true}
      if(model.zakajz)zakajz(s,model.zakajz);
      if(model.cthun==='always'||model.cthun==='started'&&s.cthunStart)cthun(s);
      if(model.deacon&&(c.shadows??0)>=model.deacon)cthun(s,b.id);
      // decks/priest-shadow: Shadowbomber hits both heroes; Twilight Deceptor draws if a hero bled.
      if(model.shadowbomber)for(const t of [...s.me,...s.opp])if(t.type==='HERO'){
        const before=hpOf(t);hurt(s,{},t,model.shadowbomber);
        if(t.side==='opp')s.faceDealt=(s.faceDealt??0)+before-hpOf(t);
      }
      if(model.deceptor&&(hero(s,'me')?.heroHurt||hero(s,'opp')?.heroHurt))drawShadowSpell(s);
      if(model.sweeper&&c.copyHeld)for(const t of s.opp)if(t.type==='MINION'&&!t.dormant)hurt(s,{},t,2);
      if(model.fillHand&&s.game)pull(s,Math.max(0,10-s.hand.length));
      if(model.oldGod&&!s.hasWild)oldGod(s,b,model.oldGod);
      if(model.outcast&&edge){
        if(model.outcast.draw)pull(s,model.outcast.draw);
        if(model.outcast.hero){const h=hero(s,'me');h.atk+=model.outcast.hero;enableHero(s,h)}
      }
      if(model.selfHit){const h=hero(s,'me');if(h)hurt(s,{},h,model.selfHit)}
      if(model.shreds)shuffleShreds(s,model.shreds);
      if(model.tax)s.them={...s.them,spellTax:(s.them.spellTax??0)+model.tax};
      if(model.plot)offer(s,'kaz1',sample(s,KAZAKUS,3));
      if(model.adjacent){
        // Both neighbours grow; with one or no minion beside it (adjacentSlot) it sits at the right end and has just the left one.
        const row=s.me.filter(x=>x.type==='MINION'),i=row.indexOf(b);
        for(const x of [row[i-1],row[i+1]])if(x)grow(x,model.adjacent);
      }
      // decks/priest-egg: the battlecries of Servant of Zuramat, Dissolving Ooze, Kaldorei Priestess,
      // Endbringer Umbra and Holy Eggbearer.
      if(model.silence&&m.targetId!=null){const t=[...s.me,...s.opp].find(x=>x.id===m.targetId);if(t)silence(t)}
      if(model.ooze&&m.targetId!=null){const t=s.me.find(x=>x.id===m.targetId);if(t&&t!==b)t.hp=0}
      if(model.priestess){
        // -2 Attack until our next turn: what was taken comes back when it begins (beginTurn).
        for(const t of s.opp)if(t.type==='MINION'&&!t.dormant){const d=Math.min(2,t.atk);t.atk-=d;t.chill=(t.chill??0)+d}
      }
      if(model.imbue)imbue(s);
      if(model.conjurer&&s.game&&s.them.deck.length){
        const r=s.them.deck[roll(s,s.them.deck.length)];
        gain(s,{...r,entityId:-(++s.nextToken),copied:true});
      }
      if(model.lightspawn&&m.targetId!=null){
        // Cleansing Lightspawn: as much damage as its own Health, healed back through its Lifesteal.
        const t=s.opp.find(x=>x.id===m.targetId),n=b.hp;
        if(t&&n>0){hurt(s,{},t,n);if(b.lifesteal){const h=hero(s,'me');if(h)h.hp=Math.min(h.maxHp,h.hp+n)}}
      }
      if(model.smuggler&&m.targetId!=null){
        // Defias Smuggler: +2 Attack and Rush; a body that could not swing yet may now hit minions. Prepare is a step of its own.
        const t=s.me.find(x=>x.id===m.targetId&&x!==b);
        if(t){t.atk+=2;t.rush=true;if(!t.canAttack){t.canAttack=true;t.rushOnly=true}}
      }
      if(model.umbra)rattleSome(s,model.umbra);
      // decks/shaman-cthun: the battlecries and the after-you-play triggers of the list.
      if(model.addToken&&s.game){const raw=s.game.extra[model.addToken];if(raw)gain(s,{...raw,entityId:-(++s.nextToken)})}
      if(model.buffOthers)for(const x of s.me)if(x!==b&&x.type==='MINION'&&x.hp>0)grow(x,model.buffOthers);
      if(model.herald&&s.game&&room(s)>0){
        // Skywall Sentinel heralds the Soldier of Al'Akir; its adjacent-Attack aura is read once, at the summon.
        tokens(s,{n:1,atk:1,hp:2,with:'',name:"Soldier of Al'Akir"});
        const row=s.me.filter(x=>x.type==='MINION'),i=row.indexOf(s.me.at(-1));
        for(const x of [row[i-1],row[i+1]])if(x)x.atk+=1;
      }
      if(model.discoverMinion&&s.game){
        const picks=sample(s,s.game.allMinions,3).map(r=>r.cardId);
        s.pickPool={ids:picks};
        offer(s,'discoverMinion',picks);
      }
      // Warden Maiev and Wailing Vapor watch the minions played after them.
      for(const x of s.me)if(x!==b&&x.type==='MINION'&&x.hp>0&&!x.dormant){
        if(WARDEN.test(ownText(x.text))){grow(b,{atk:3,hp:3});b.dormant=true;b.wake=1;b.canAttack=false;b.targets=new Set()}
        if(VAPOR.test(ownText(x.text))&&b.race==='ELEMENTAL')x.atk+=1;
      }
      noteSummon(s,b,true);
      if(model.drawZeroAtk&&s.game){
        const pool=s.deck.filter(d=>d.CARDTYPE==='MINION'&&num(d.ATK??d.baseAttack)===0);
        if(pool.length){const pick=pool[roll(s,pool.length)];s.deck=s.deck.filter(d=>d!==pick);gain(s,pick)}
        return {s,exact:true,note:''};
      }
      if(model.copyShred||model.fatebreaker){
        const k=s.deck.findIndex(d=>d.name==='Shred of Time');
        if(k>=0){
          const shred=s.deck[k];s.deck=s.deck.filter((d,j)=>j!==k);
          const h=hero(s,'me');if(h)hurt(s,{},h,Number(/deal (\d+) damage to your hero/i.exec(flat(shred.text))?.[1]??0));
          // Fatebreaker (2026-10-25): the cast Shred buffs the minion itself, no copy.
          if(model.fatebreaker)grow(b,{atk:3,hp:3});
          else if(room(s)>0){
            const copy=body({...c.raw,entityId:-(++s.nextToken)},'me');
            Object.assign(copy,{canAttack:!copy.dormant&&(charge||rush),zeroReady:false,rushOnly:rush&&!charge,targets:new Set(s.opp.map(t=>t.id)),maxAttacks:copy.windfury?2:1});
            s.me.push(copy);
          }
        }
      }
      // The body remembers what it drew: Platysaur's Deathrattle discards exactly that card.
      if(model.draw&&s.game){const got=pull(s,model.draw);if(!model.keep)b.drew=got;return {s,exact:true,note:''}}
      if(model.draw){
        const r=drawFrom(s,model.draw);
        const h=hero(s,'me');if(h)hurt(s,{},h,r.damageMin);
        s.drawnUnknown=(s.drawnUnknown??0)+Math.max(0,r.cardsMax-r.burnMax);
        return {s,exact:false,note:`battlecry draw ${model.draw}; at most ${r.cardsMax} hand cards and at least ${r.damageMin} draw damage; observe the hand and replan`};
      }
      return {s,exact:true,note:''};
    }
    if(model.kind==='tokens'){tokens(s,model.summon);return {s,exact:true,note:''}}
    if(model.kind==='ritual'){s.timers=[...(s.timers??[]),{left:model.turns,effect:model.effect}];return {s,exact:true,note:''}}
    if(model.kind==='trial'){
      if(model.turns>0)s.timers=[...(s.timers??[]),{left:model.turns,effect:'trial',effects:c.trial.effects}];
      else castTrial(s,c.trial.effects);
      return {s,exact:true,note:''};
    }
    if(model.kind==='lessons'){
      // Double the Cost this card has now, after Mawman Cultist and any tax.
      const x=2*costOf(s,c),target=[...s.me,...s.opp].find(b=>b.id===m.targetId);
      if(target)grow(target,{atk:x,hp:x});
      const held=s.hand.filter(h=>h.type==='MINION');
      if(held.length)growCard(held[roll(s,held.length)],x,x);
      return {s,exact:true,note:''};
    }
    if(model.kind==='blast'){
      // "Highest Cost" is read from the hand left after this card is gone; ties count.
      const twice=model.again&&s.hand.every(x=>x.cost<=c.cost);
      for(let k=0;k<(twice?2:1);k++)for(const t of s.opp)if(t.type==='HERO'||!t.dormant)hurt(s,{},t,model.damage);
      return {s,exact:true,note:''};
    }
    let exact=true;const notes=[];
    if(model.discard){
      const r=discard(s,'low');exact&&=r.exact;if(r.note)notes.push(r.note);
    }
    if(model.shreds)shuffleShreds(s,model.shreds);
    for(const b of s.me)if(b.type==='MINION'&&!b.dormant){
      b.atk+=model.atk;b.hp+=model.hp;b.maxHp+=model.hp;
      // A ready 0-Attack egg had no printed targets before the buff. Explicit
      // readiness tags let it join the plan; never grant attacks to a new body.
      if(b.zeroReady&&b.atk>0){b.canAttack=true;b.targets=new Set(s.opp.map(t=>t.id))}
    }
    return {s,exact,note:notes.join('; ')};
  }
  throw Error(`unknown move ${m.kind}`);
}

export function apply(s0,m){
  const r=applyStep(s0,m);
  if(s0.game){if(m.kind==='play')afterPlay(s0,r.s,m);reap(r.s);return r}
  recalcAuras(r.s);
  const summoned=r.s.me.some(b=>!s0.me.some(x=>x.id===b.id))||!!r.s.pendingSummons;
  const discarded=(r.s.discarded?.length??0)>(s0.discarded?.length??0)||!!r.s.uncertainDiscard;
  // Do not call a fixed summon/buff exact in the presence of an unmodelled
  // friendly cast/summon/discard engine (e.g. Knife Juggler).
  const trigger=s0.me.some(b=>b.type==='MINION'&&!b.dormant&&
    [...b.text.matchAll(/\b(?:after|whenever|when)\b[^.,]*/gi)].some(([event])=>
      summoned&&/\bsummon\b/i.test(event)||discarded&&/\bdiscard\b/i.test(event)
      ||m.kind==='play'&&/\b(?:cast|play)\b/i.test(event)));
  if(trigger){r.exact=false;r.note=[r.note,'unmodelled friendly event trigger; observe and replan'].filter(Boolean).join('; ')}
  return r;
}

function enableHero(s,h){
  if(h.frozen||h.exhausted||h.attacks>=h.maxAttacks)return;
  h.canAttack=true;
  // A hero at zero Attack had no printed attack options before the power/equip.
  h.targets=new Set(s.opp.map(t=>t.id));
}

// Enough of the board to tell whether reality followed the prediction: who is where, at what
// stats, and what is still in hand. Attack counts and exhaustion are left out; they are tags the
// log flushes late and they never change the next step's legality in a way the options miss.
export const signature=s=>JSON.stringify([
  s.me.map(b=>[b.id,b.atk,b.hp,b.armor,b.ds,b.taunt,b.dormant,b.frozen,b.ignoreTaunt]).sort((x,y)=>x[0]-y[0]),
  s.opp.map(b=>[b.id,b.atk,b.hp,b.armor,b.ds,b.taunt,b.dormant,b.frozen]).sort((x,y)=>x[0]-y[0]),
  s.hand.map(c=>c.id),s.mana,s.weapon&&[s.weapon.id,s.weapon.atk,s.weapon.durability]]);

// Did the real board `s` follow the predicted signature `before`? Returns null when it did not,
// else a map from predicted to real entity id for our bodies that are there under another id:
// a minion summoned by its own discard is a new entity in the game, while the sim keeps the hand
// card's id. Such a board is the predicted one, yet the strict comparison dropped the rest of the
// plan 105 times in 262 games (2026-10-12, mostly Ocular Occultist discarding Walking Dead).
// The sim's own tokens (negative ids) still end the plan, as before.
export function followed(before,s){
  const now=signature(s);
  if(now===before)return new Map();
  const [mine,...rest]=JSON.parse(before),[real,...realRest]=JSON.parse(now);
  if(JSON.stringify(rest)!==JSON.stringify(realRest))return null;
  const stats=b=>JSON.stringify(b.slice(1)),left=new Map(real.map(b=>[b[0],b])),loose=[],ids=new Map();
  for(const b of mine){
    const r=left.get(b[0]);
    if(!r){loose.push(b);continue}
    if(stats(r)!==stats(b))return null;
    left.delete(b[0]);
  }
  for(const b of loose){
    const r=b[0]>=0&&[...left.values()].find(r=>stats(r)===stats(b));
    if(!r)return null;
    left.delete(r[0]);ids.set(b[0],r[0]);
  }
  return left.size?null:ids;
}

// Search equivalence is stricter than the live observation signature. Readiness,
// remaining attacks, card costs/stats and resource history affect future moves.
export const searchSignature=s=>JSON.stringify([
  ...['me','opp'].map(side=>s[side].map(b=>[b.id,b.atk,b.hp,b.maxHp,b.armor,b.ds,b.taunt,
    b.stealth,b.poison,b.lifesteal,b.windfury,b.rush,b.ignoreTaunt,b.dormant,b.immune,b.frozen,
    b.attacks,b.maxAttacks,b.canAttack,b.rushOnly,b.zeroReady,[...b.targets??[]].sort((a,b)=>a-b)])
    .sort((a,b)=>a[0]-b[0])),
  s.hand.map(c=>[c.id,c.cost,c.atk,c.hp,c.playable]),s.mana,s.weapon,s.power,s.locations,s.sites,
  s.drawState,s.discarded?.map(c=>[c.id,c.cost]),s.fixedDiscard,s.uncertainDiscard,s.pendingSummons,s.drawnUnknown,s.faceDealt,s.nextToken]);

// ---- Whole games (s.game, built by selfplay.mjs) -------------------------------------------------
// The planner above stops where it cannot know. A game played inside the simulator has no board to
// re-read, so with s.game set the same steps finish: a draw takes the real top card of s.deck, a
// random outcome is rolled from s.seed, a player's pick becomes a 'choose' step, and 'end' hands the
// turn over. Everything the acting side owns sits on s; the other side's hidden half sits in s.them.
const SEAT=[...wildSeatKeys,'hand','deck','weapon','power','locations','sites','mana','crystals','fatigue','discardCount','seat','spellTax','timers',
  'died','cthunSeen','cthunStart','brox','studies','grave','rattles','slimePile','elderWord','playedKinds','lastKinds','shadowDone',
  'armorChanged','castSpellThisTurn','lastCastSpell','lostMinions','maxMana','overload'];

// mulberry32, with the counter kept in the state: equal states roll equal outcomes.
export function roll(s,n){
  let t=s.seed=(s.seed+0x6D2B79F5)|0;
  t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);
  return Math.floor(((t^t>>>14)>>>0)/4294967296*n);
}
function sample(s,list,k){
  const a=[...list];
  for(let i=0;i<Math.min(k,a.length);i++){const j=i+roll(s,a.length-i);[a[i],a[j]]=[a[j],a[i]]}
  return a.slice(0,k);
}

// The same game seen from the other chair.
export function flip(s){
  const t=s.them,turned=(bs,side)=>bs.map(b=>({...b,side}));
  return {...s,...t,overload:t.overload??0,hand:t.hand.map(c=>({...c})),weapon:t.weapon&&{...t.weapon},power:t.power&&{...t.power},
    me:turned(s.opp,'me'),opp:turned(s.me,'opp'),them:Object.fromEntries(SEAT.map(k=>[k,s[k]]))};
}

function gain(s,raw,temp){
  if(s.hand.length>=10)return null;                              // a full hand burns the card
  const c=handCard(raw,true),g=discardGrowth(c)*(s.discardCount??0);
  if(g){c.atk+=g;c.hp+=g;c.raw={...c.raw,ATK:c.atk,HEALTH:c.hp}}
  if(temp)c.temp=true;
  s.hand.push(c);
  return c.id;
}
// Draw n real cards for the acting side; returns the ids that reached the hand.
function pull(s,n,temp=false){
  const got=[];
  for(let k=0;k<n;k++){
    const h=hero(s,'me');
    if(!s.deck.length){s.fatigue=(s.fatigue??0)+1;hurt(s,{},h,s.fatigue);continue}
    const [raw,...rest]=s.deck;s.deck=rest;
    if(s.hasWild)s.drawnNow=(s.drawnNow??0)+1;
    if(raw.cardId==='CAP_400t2t'){wild.imp(s);n++;continue}
    s.cardEvents=(s.cardEvents??0)+1;                            // one event: draw or overdraw destruction
    if(raw.cardId==='WW_372t'){
      n+=1+explode(s,roll);
      reap(s);
      continue;
    }
    // Shred of Time: it casts, and the draw it interrupted still happens.
    if(/\bcasts when drawn\b/i.test(flat(raw.text))){
      hurt(s,{},h,Number(/deal (\d+) damage to your hero/i.exec(flat(raw.text))?.[1]??0));
      n++;continue;
    }
    const id=gain(s,raw,temp);
    if(id!=null)got.push(id);
    else if(raw.cardId==='WW_441')n+=2;
  }
  return got;
}
export const drawCards=pull;

// Fixed tokens from a battlecry or a spell. Tokens have no entity id until the game makes them;
// a live plan's next step is re-checked against the real board anyway (bridge compares signatures).
function tokens(s,spec){
  const t=spec.with,count=Math.min(spec.n,room(s));
  for(let k=0;k<count;k++)s.me.push({id:-(++s.nextToken),side:'me',type:'MINION',name:spec.name??'token',text:'',
    atk:spec.atk,hp:spec.hp,maxHp:spec.hp,armor:0,taunt:/taunt/.test(t),ds:/divine shield/.test(t),
    stealth:/stealth/.test(t),poison:/poisonous/.test(t),lifesteal:/lifesteal/.test(t),windfury:/windfury/.test(t),
    dormant:false,immune:false,frozen:false,attacks:0,canAttack:/rush/.test(t),rushOnly:true,
    targets:new Set(/rush/.test(t)?s.opp.filter(o=>o.type==='MINION').map(o=>o.id):[]),maxAttacks:/windfury/.test(t)?2:1});
}
const grow=(b,{atk,hp})=>{b.atk+=atk;b.hp+=hp;b.maxHp+=hp};
// Shreds of Time at random places in the deck. Outside self-play only the count and the
// 3-damage draw hazards are known.
function shuffleShreds(s,n){
  if(s.game){
    const shred=s.game.extra['Shred of Time'];
    s.deck=[...s.deck];
    for(let k=0;k<n;k++)s.deck.splice(roll(s,s.deck.length+1),0,{...shred,entityId:-(++s.nextToken)});
  }else if(s.drawState?.me?.deckCount!=null){
    s.drawState={me:{...s.drawState.me,deckCount:Number(s.drawState.me.deckCount)+n,drawHazards:[...(s.drawState.me.drawHazards??[]),...Array(n).fill(3)]}};
  }
}
// Soul Barrage: one point at a time, each on a living enemy.
// Casting and discarding Soul Barrage trigger the same volley. In a live search
// credit only the guaranteed hits, then read the actual split before continuing.
function splitDamage(s,n){
  if(s.game){volley(s,n);return {exact:true,note:''}}
  const h=hero(s,'opp'),others=s.opp.filter(b=>b.type==='MINION'&&b.hp>0&&!b.dormant&&!b.immune);
  if(!h||h.immune)return {exact:false,note:'no damage assumed against an unavailable hero'};
  const before=hpOf(h),least=Math.max(0,n-others.reduce((sum,b)=>sum+b.hp+(b.ds?1:0),0));
  for(let k=0;k<least;k++)hurt(s,{},h,1);
  s.faceDealt+=before-hpOf(h);
  if(!others.length&&!boosted(s))return {exact:true,note:''};
  return {exact:false,note:`${n} damage split at random among all enemies; at least ${before-hpOf(h)} to the hero; observe and replan`};
}
function volley(s,n){
  for(let k=0;k<n;k++){
    const live=s.opp.filter(b=>b.type==='HERO'||b.hp>0&&!b.dormant&&!b.immune);
    if(!live.length)return;
    const victim=live[roll(s,live.length)],before=hpOf(victim);
    hurt(s,{},victim,1);
    if(victim.type==='HERO')s.faceDealt+=before-hpOf(victim);
  }
}
function conjure(s,n,cost){
  const pool=s.game.minions[cost]??[];
  for(let k=0;k<n&&pool.length&&room(s)>0;k++){
    const raw=pool[roll(s,pool.length)];
    summonDiscard(s,{id:-(++s.nextToken),name:raw.name,atk:num(raw.ATK??raw.baseAttack),hp:num(raw.HEALTH??raw.baseHealth),raw});
  }
}
// decks/priest-egg: a silence strips the body of its text and keywords (the Egg stops hatching).
function silence(b){
  Object.assign(b,{text:'',silenced:true,taunt:false,ds:false,stealth:false,poison:false,lifesteal:false,
    windfury:false,rush:false,rushOnly:false,ignoreTaunt:false,elusive:false,reborn:false});
}
// Pirate Warrior. Reserve summons keep their original IDs and never spend a card
// without a board slot. Neither a Battlecry nor an after-play trigger runs here.
function summonReserves(s,handId,deckId,start=s){
  for(const c of s.hand){
    if(room(s)<=0)return;
    if(c.raw?.cardId!==handId||!start.hand.some(h=>h.id===c.id))continue;
    s.hand=s.hand.filter(x=>x!==c);
    summonDiscard(s,c);
  }
  for(const raw of s.deck){
    if(room(s)<=0)return;
    if(raw.cardId!==deckId||!start.deck.includes(raw))continue;
    s.deck=s.deck.filter(x=>x!==raw);
    summonDiscard(s,handCard(raw,true));
  }
}
function cannonHit(s,source,n){
  const live=s.opp.filter(t=>t.hp>0&&!t.dormant&&!t.immune);
  if(!live.length)return;
  // The only remaining enemy is a deterministic hit. Do not consume an
  // RNG draw: tactical proofs reject any line that depends on a random roll.
  const t=live.length===1?live[0]:live[roll(s,live.length)],before=hpOf(t);
  hurt(s,source,t,n);
  if(t.type==='HERO')s.faceDealt+=before-hpOf(t);
}
function fireCannoneers(s){
  for(const b of s.me)if(activePirateEffect(b,'CAP_107t')){
    const {shots,hit}=pirateVolley(1,pirateEffects(s,'CAP_106'),pirateEffects(s,'CAP_104'));
    for(let i=0;i<shots;i++)cannonHit(s,b,hit);
  }
}
function summonCannoneers(s){
  for(let i=0;i<2&&room(s)>0;i++)spawnCard(s,'CAP_107t');
}
function pirateBattlecry(s,b){
  if(b.cardId==='CAP_106')summonCannoneers(s);
  else if(b.cardId==='SW_029')drawPick(s,1,pirate);
  else if(b.cardId==='CAP_107')gain(s,{...s.game.tokens.CAP_107t,entityId:-(++s.nextToken)});
  else if(b.cardId==='DRG_024'){
    const pool=s.game.pirates.filter(id=>id!==b.cardId);
    if(pool.length)gain(s,{...s.game.allById[pool[roll(s,pool.length)]],entityId:-(++s.nextToken)});
  }else if(b.cardId==='VAC_430'){
    offer(s,'recruitPirate',sample(s,s.game.pirates.filter(id=>id!==b.cardId),3));
  }else if(b.cardId==='SW_093'){
    const h=hero(s,'me');h.atk+=2;enableHero(s,h);
  }else if(b.cardId==='NEW1_018'&&s.weapon){
    b.atk+=s.weapon.atk;
  }else if(b.cardId==='ICC_018'&&s.weapon){
    grow(b,{atk:s.weapon.atk,hp:s.weapon.durability});
  }else if(s.weapon&&(['BAR_061','CFM_651','NEW1_024'].includes(b.cardId)||
      (b.cardId==='OG_315'&&s.me.some(x=>x!==b&&x.hp>0&&!x.dormant&&pirate(x))))){
    s.weapon.atk++;hero(s,'me').atk++;
    if(b.cardId==='NEW1_024'||b.cardId==='OG_315')s.weapon.durability++;
  }else if(b.cardId==='OG_312'){
    const h=hero(s,'me'),w=s.weapon;
    s.weapon=weaponBody({...s.game.hook,entityId:-(++s.nextToken)});
    if(w)s.cardEvents=(s.cardEvents??0)+1;
    h.atk=Math.max(0,h.atk-(w?.atk??0))+s.weapon.atk;
    h.lifesteal=false;
    enableHero(s,h);
  }
}
// A Deathrattle minion summoned this game, for N'Zoth, Dream's End's cost.
function noteSummon(s,b,played=false){
  if(s.hasWild&&b?.cardId==='BE_013')b.godTimes=CTHUN.every(id=>s.cthunSeen?.includes(id))?4:1;
  if(b&&/\bdeathrattle:/i.test(ownText(b.text)))s.rattles=(s.rattles??0)+1;
  if(s.game&&b&&pirate(b)){
    captains(s.me);
    if(!played)afterPirateSummon(s,b);
  }
}
function afterPirateSummon(s,b){
  for(const x of s.me){
    if(x===b)continue;
    if(activePirateEffect(x,'TOY_518'))b.atk++;
    if(activePirateEffect(x,'GVG_075'))cannonHit(s,x,shipHit);
  }
}
// A card of the database the simulator summons: the Egg's stages, the Khelos they hatch.
function spawnCard(s,id,hp){
  const raw=s.game?.tokens?.[id];
  if(!raw)return;
  summonDiscard(s,{id:-(++s.nextToken),name:raw.name,atk:num(raw.ATK),hp:hp??num(raw.HEALTH),raw});
}
// Undeath Sentence and Endbringer Umbra: trigger n Deathrattles at random from the grave. Raise
// Dead leaves every minion it returns in the grave, so only the records that carry a Deathrattle fire.
function rattleSome(s,n){
  const pool=(s.grave??[]).filter(rec=>!rec.silenced&&ON_DEATH.test(ownText(rec.text)));
  for(const rec of sample(s,pool,Math.min(n,pool.length)))rattle(s,{...rec,reborn:false});
}
// Slime 'em!: every minion dies and each seat gets the Ectoplasm that brings its own back.
// A board minion has no raw card; a copy needs its id and text back, or an Egg of Khelos stops cracking.
const rawOf=b=>({CARDTYPE:'MINION',text:b.text,legendary:b.legendary,race:b.race,...(b.raw??{}),cardId:b.cardId??b.raw?.cardId,name:b.name});
// Resummons (Reborn, Ectoplasm) come back as the printed card: buffs, Haunt's Taunt and Reborn included, are gone.
const printed=(s,b)=>{const id=b.cardId??b.raw?.cardId;return (id&&(s.game?.allById?.[id]??s.game?.tokens?.[id]))||null};
const fresh=(s,b)=>{const p=printed(s,b);return p?{raw:{...p},atk:num(p.ATK),hp:num(p.HEALTH)}:{raw:rawOf(b),atk:b.atk,hp:b.maxHp??b.hp}};
function slimeBurst(s){
  const pile=bs=>bs.filter(b=>b.type==='MINION'&&!b.dormant).map(b=>fresh(s,b));
  s.slimePile=[...(s.slimePile??[]),...pile(s.me)];
  s.them={...s.them,slimePile:[...(s.them.slimePile??[]),...pile(s.opp)]};
  for(const b of [...s.me,...s.opp])if(b.type==='MINION')b.hp=0;
  const ecto=s.game?.tokens?.CAP_805t;
  if(!ecto)return;
  if(s.hand.length<10)s.hand.push(handCard({...ecto,entityId:-(++s.nextToken)},true));
  if((s.them.hand?.length??0)<10)s.them={...s.them,hand:[...(s.them.hand??[]),handCard({...ecto,entityId:-(++s.nextToken)},true)]};
}
// Elder Word: Flay (3 damage to a random enemy) and Foresight (draw a card, two cheaper).
function elderWord(s,model){
  if(model.kind==='flay'){
    const foes=s.opp.filter(b=>(b.type==='HERO'||b.type==='MINION'&&b.hp>0)&&!b.dormant&&!b.immune);
    if(foes.length){
      const t=foes[roll(s,foes.length)],before=hpOf(t);
      hurt(s,{},t,model.damage+spellBonus(s));
      if(t.type==='HERO')s.faceDealt+=before-hpOf(t);
    }
  }else if(model.kind==='drawReduce'){
    for(const id of pull(s,model.n)){
      const d=s.hand.find(x=>x.id===id);
      if(d){d.cost=Math.max(0,d.cost-model.cut);d.raw={...d.raw,COST:d.cost}}
    }
  }
}
// After a card of a whole game resolves: Kindred remembers its spell school and minion types for the
// next turn, and a Shadow spell repeats the Elder Word played before it (once; an Elder Word played
// now waits for the next Shadow spell in turn).
function afterPlay(s0,s,m){
  const c=s0.hand.find(x=>x.id===m.id);
  if(!c)return;
  if(s.hasWild)wild.after(s0,s,c,m);
  const raw=c.raw??{},kinds=[raw.school,...(raw.races??[])].filter(Boolean);
  // A Tickatus drawn by this play was not in hand to see the cost.
  for(const x of s.hand)if(x.raw?.cardId==='DMF_118'&&s0.hand.some(held=>held.id===x.id)
      &&costOf(s0,c)>costOf(s0,x)){
    const token=s.game.tokens.DMF_118t;
    x.text=flat(token.text);
    x.raw={...x.raw,cardId:token.cardId,text:token.text};
  }
  if(kinds.length)s.playedKinds=[...(s.playedKinds??[]),...kinds];
  if(c.type==='SPELL')s.castSpellThisTurn=true;                    // Aftershocks looks at the turn before
  // After-play triggers must already have been eligible at the start of the play
  // sequence. The newly played Skipper is hit by older ones but cannot fire itself.
  if(c.type==='MINION'){
    const skippers=s0.me.filter(b=>b.cardId==='YOD_022'&&b.hp>0&&!b.silenced&&!b.dormant).map(b=>b.id);
    for(const id of skippers){
      if(!s.me.some(b=>b.id===id&&b.hp>0))continue;                 // an earlier wave killed this one
      damageBatch(s,[...s.me,...s.opp].filter(b=>b.type==='MINION'&&b.hp>0&&!b.dormant),1+pirateEffects(s,'CAP_104'));
      reap(s);
    }
    // Board triggers precede hand triggers, which precede deck triggers. A summoned
    // Pirate can fire Ship's Cannon, but never recursively counts as a played one.
    if(pirate(raw)){
      summonReserves(s,'DRG_056','CFM_637',s0);
      const played=s.me.find(b=>b.id===m.id&&b.hp>0);
      if(played)afterPirateSummon(s,played);
    }
  }
  // decks/priest-azalina: what the cards still in hand saw while they were held.
  if(raw.copied)for(const x of s.hand)x.copyHeld=true;
  if(c.type==='SPELL'&&raw.school==='SHADOW')for(const x of s.hand)if(DEACON.test(x.text)&&s0.hand.some(h=>h.id===x.id))x.shadows=(x.shadows??0)+1;
  // decks/priest-shadow: the weapon and the Spellburst bodies watch every spell after it resolves.
  if(c.type==='SPELL'){
    if(raw.school==='SHADOW')needle(s);
    spellburst(s);
  }
  if(c.type!=='SPELL'||raw.school!=='SHADOW')return;
  const before=s0.elderWord,model=modelOf(s0,c);
  s.elderWord=model?.elder?model:null;
  if(before)elderWord(s,before);
}
const growCard=(c,atk,hp)=>{c.atk+=atk;c.hp+=hp;c.raw={...c.raw,ATK:c.atk,HEALTH:c.hp}};
// A token card of the database (s.game.extra), summoned at its printed stats and keywords.
function spawn(s,name,n){
  const raw=s.game.extra[name];
  for(let k=0;k<n&&room(s)>0;k++)summonDiscard(s,{id:-(++s.nextToken),name:raw.name,atk:num(raw.ATK),hp:num(raw.HEALTH),raw});
}
const hurtGlare=(s,t,n=5)=>{if(hurt(s,{lifesteal:true},t,n)){const h=hero(s,'me');h.hp=Math.min(h.maxHp,h.hp+n)}};
const glareable=s=>s.opp.filter(b=>b.type==='MINION'&&b.hp>0&&!b.dormant&&!b.immune&&!b.stealth&&!b.elusive);

// Delayed effects. A timer sits on the seat of the player who made it and counts only that
// player's own turn starts: the first one after the cast takes it from 2 to 1, the second fires it.
const CTHUN=['BE_013t1','BE_013t2','BE_013t3','BE_013t4'];
const abilities=(s,skip=[])=>CTHUN.filter(id=>!skip.includes(id)&&(id!=='BE_013t3'||glareable(s).length));
function cthun(s,sourceId){
  if(s.choice){s.pendingCthun=(s.pendingCthun??0)+1;return}
  offer(s,'cthun',abilities(s));
  if(sourceId!=null&&s.choice?.kind==='cthun')s.choice.sourceId=sourceId;
}
// One ability. While C'Thun's body is picking (s.god), it is multiplied by s.god.times.
// s.god is shared between clones, so it is replaced, never changed in place.
function pickAbility(s,id,manual=null){
  const god=manual??s.god,times=god?.times??1;
  if(god&&!manual)s.god={...god,picked:[...god.picked,id]};
  s.cthunSeen=[...new Set([...(s.cthunSeen??[]),id])];
  if(id==='BE_013t1')volley(s,6*times);
  else if(id==='BE_013t2'){
    const row=s.me.filter(b=>b.type==='MINION'&&b.hp>0&&!b.dormant&&b.id!==god?.self);
    for(const b of sample(s,row,2))grow(b,{atk:2*times,hp:2*times});
  }
  else if(id==='BE_013t4')spawn(s,'Faceless Fanatic',2*times);
  if(id==='BE_013t3'){s.glareHit=5*times;offer(s,'glare',glareable(s).map(b=>b.id))}
  else godNext(s);
}
// Glare: one target; tripled it deals (and heals) 15 in one hit.
function glare(s,id){
  const t=s.opp.find(b=>b.id===id);
  if(t)hurtGlare(s,t,s.glareHit??5);
  s.glareHit=null;
  godNext(s);
}
// The body's second pick, then done.
function godNext(s){
  if(!s.god||s.choice)return;
  const opts=s.god.picked.length<2?abilities(s,s.god.picked):[];
  if(opts.length)offer(s,'cthun',opts);
  else s.god=null;
}
// The C'Thun body: pick two of the four abilities, each tripled once every kind has been triggered
// this game (before the body is played).
function oldGod(s,self,multiplier){
  const times=CTHUN.every(id=>(s.cthunSeen??[]).includes(id))?multiplier:1;
  s.god={times,picked:[],self:self?.id};
  godNext(s);
}
// Tentacle Lash: C'Thun gets cheaper, in the hand and in the deck, and an ability is picked.
function lash(s){
  const cut=x=>x.cardId==='BE_013'?{...x,COST:Math.max(0,num(x.COST)-1)}:x;
  s.deck=s.deck.map(cut);
  for(const c of s.hand)if(c.raw?.cardId==='BE_013'){c.cost=Math.max(0,c.cost-1);c.raw={...c.raw,COST:c.cost}}
  cthun(s);
}
// Zakajz the Corruptor: minions in the hand and the deck get cheaper, spells get dearer.
function zakajz(s,{down,up}){
  const recost=x=>{
    if(x.CARDTYPE==='MINION')return {...x,COST:Math.max(0,num(x.COST)-down)};
    if(x.CARDTYPE==='SPELL')return {...x,COST:num(x.COST)+up};
    return x;
  };
  s.deck=s.deck.map(recost);
  for(const c of s.hand){
    if(c.type==='MINION'){c.cost=Math.max(0,c.cost-down);c.raw={...c.raw,COST:c.cost}}
    else if(c.type==='SPELL'){c.cost+=up;c.raw={...c.raw,COST:c.cost}}
  }
}
// Dreadseeds: stats, turns asleep. They count the owner's turn starts down and wake at 0.
const SEEDS=[['Hound Dreadseed',2],['Crow Dreadseed',1],['Serpent Dreadseed',3]];
function dormantSeed(s){
  if(room(s)<=0)return;
  const [name,wake]=SEEDS[roll(s,SEEDS.length)],raw=s.game.extra[name];
  summonDiscard(s,{id:-(++s.nextToken),name,atk:num(raw.ATK),hp:num(raw.HEALTH),raw});
  Object.assign(s.me.at(-1),{dormant:true,wake,canAttack:false,targets:new Set()});
}
function awaken(s){
  for(const b of s.me)if(b.dormant&&--b.wake<=0){
    b.dormant=false;b.canAttack=true;b.targets=new Set(s.opp.map(t=>t.id));
    if(b.cardId==='EDR_840t'){const h=hero(s,'me');h.atk+=3;enableHero(s,h)}
  }
}
const aoe=(s,n)=>{for(const b of [...s.me,...s.opp])if(b.type==='MINION'&&!b.dormant)hurt(s,{},b,n)};
// Cavern's damage with the Lifesteal-like heal for a step that steals (decks/priest-egg).
function hurtSteal(s,t,n){
  if(hurt(s,{},t,n)){const h=hero(s,'me');h.hp=Math.min(h.maxHp,h.hp+n)}
}
const weaponSteals=w=>/^lifesteal\b/i.test(w?.text??'');
// decks/shaman-cthun: Tiny Pal's four ammunitions (JAIL_458t1..t4), one at random after each swing
// (the pick itself is not modelled): Freeze two enemies, 1 damage to all enemies, a random 3-Cost
// minion with Taunt, or a random Battlecry minion at 2 less.
function tinyPal(s){
  const k=roll(s,4);
  if(k===0){
    const foes=s.opp.filter(b=>b.type==='MINION'&&b.hp>0&&!b.dormant);
    for(const b of sample(s,foes,2))b.frozen=true;
  }else if(k===1){
    for(const t of s.opp)if(t.type==='HERO'||!t.dormant)hurt(s,{},t,1);
  }else if(k===2){
    if(room(s)>0){conjure(s,1,3);const b=s.me.at(-1);if(b?.type==='MINION')b.taunt=true}
  }else{
    const pool=(s.game.allMinions??[]).filter(c=>/battlecry/i.test(flat(c.text)));
    if(pool.length){
      const raw=pool[roll(s,pool.length)],cid=gain(s,{...raw,entityId:-(++s.nextToken)});
      if(cid!=null){const c=s.hand.find(x=>x.id===cid);c.cost=Math.max(0,c.cost-2);c.raw={...c.raw,COST:c.cost}}
    }
  }
}
// Totemic Call: a random basic Totem (duplicates allowed; Healing Totem's end-of-turn heal is left out).
const TOTEMS=['Searing Totem','Stoneclaw Totem','Wrath of Air Totem','Healing Totem'];
function totem(s){
  if(room(s)<=0)return;
  spawn(s,TOTEMS[roll(s,TOTEMS.length)],1);
}
// Broxigar and the Portals to Argus: a Demon for the other side whose death draws, shuffles the next
// Portal in and, at the end of the chain, gives Broxigar back. Stage n is the card TIME_020t(n+1).
const PORTALS=['TIME_020t2','TIME_020t3','TIME_020t4','TIME_020t5'],DEMONS=['TIME_020t2t','TIME_020t3t','TIME_020t4t','TIME_020t5t'];
function portal(s,stage){
  const raw=Object.values(s.game.extra).find(x=>x.cardId===DEMONS[stage-1]);
  if(7-s.opp.filter(b=>b.type==='MINION').length-s.them.locations<=0)return;
  const b=body({...raw,entityId:-(++s.nextToken),DAMAGE:0},'opp');
  Object.assign(b,{canAttack:false,zeroReady:false,attacks:0,rushOnly:false,targets:new Set(),maxAttacks:1});
  s.opp=[...s.opp,b];
}
// The demon died on the other side: s is the hunter's chair.
function portalDeath(s,stage){
  if(stage<4){
    pull(s,1);
    const raw=Object.values(s.game.extra).find(x=>x.cardId===PORTALS[stage]);
    s.deck=[...s.deck];
    s.deck.splice(roll(s,s.deck.length+1),0,{...raw,entityId:-(++s.nextToken)});
  }else if(s.brox){
    gain(s,{...s.brox,entityId:-(++s.nextToken)});
    s.brox=null;
  }
}
function axeDraw(s){
  const k=s.deck.findIndex(d=>PORTALS.includes(d.cardId));
  if(k<0)return;
  const raw=s.deck[k];
  s.deck=s.deck.filter((_,j)=>j!==k);
  gain(s,raw);
}
// Godfather Kazakus: nine effects, two picks of three from them, then the length of the trial.
const KAZAKUS=Array.from({length:9},(_,i)=>`CAP_405t${i+1}`);
const TRIALS=[{id:'CAP_405tb1',name:'Rushed Trial',turns:0},{id:'CAP_405tb2',name:'Grueling Trial',turns:1},{id:'CAP_405tb3',name:'Unending Trial',turns:4}];
function castEffect(s,id){
  const h=hero(s,'me'),minion=b=>b.type==='MINION'&&b.hp>0&&!b.dormant;
  if(id==='CAP_405t1'){
    // Simplified: each minion, in board order, fights one random other living minion.
    const all=[...s.me,...s.opp].filter(minion);
    for(const a of all){
      const foes=all.filter(b=>b!==a&&b.hp>0);
      if(a.hp<=0||!foes.length)continue;
      const t=foes[roll(s,foes.length)];
      hurt(s,a,t,a.atk);hurt(s,t,a,t.atk);
    }
  }else if(id==='CAP_405t2'){
    const pool=s.opp.filter(minion);
    if(pool.length&&room(s)>0){
      const b=pool[roll(s,pool.length)];
      s.opp=s.opp.filter(x=>x!==b);
      Object.assign(b,{side:'me',canAttack:false,attacks:0,rushOnly:false,targets:new Set()});
      s.me.push(b);
    }
  }else if(id==='CAP_405t3'){
    const take=sample(s,s.them.hand.map((_,i)=>i),2);
    const stolen=take.map(i=>s.them.hand[i]);
    s.them={...s.them,hand:s.them.hand.filter((_,i)=>!take.includes(i))};
    for(const c of stolen)if(s.hand.length<10)s.hand.push({...c,playable:true,temp:false});
  }else if(id==='CAP_405t4')pull(s,3);
  else if(id==='CAP_405t5'){
    for(const b of s.me)if(b.type==='MINION')grow(b,{atk:3,hp:3});
    for(const c of s.hand)if(c.type==='MINION')growCard(c,3,3);
  }else if(id==='CAP_405t6')conjure(s,3,3);
  else if(id==='CAP_405t7'){
    for(const c of s.hand)if(c.type==='MINION'){c.cost=Math.max(0,c.cost-2);c.raw={...c.raw,COST:c.cost}}
  }else if(id==='CAP_405t8')h.hp=Math.min(h.maxHp,h.hp+12);
  else if(id==='CAP_405t9')spawn(s,'Voidlord',1);
}
// The two effects of a trial happen together in the game: Spurious Shiv's +3/+3 also reaches the minions that Criminal
// Contract summons, whichever was picked first. So what makes or moves minions and cards resolves first, and the buff
// and the cost cut (Shiv, Potion of Perjury) last.
const LAST_EFFECTS=['CAP_405t5','CAP_405t7'];
const castTrial=(s,effects)=>{
  const last=e=>LAST_EFFECTS.includes(e);
  for(const e of [...effects.filter(e=>!last(e)),...effects.filter(last)])castEffect(s,e);
};
function fireTimers(s){
  const due=[];
  s.timers=(s.timers??[]).map(t=>({...t,left:t.left-1})).filter(t=>t.left>0||!due.push(t));
  for(const t of due){
    if(t.effect==='summon')spawn(s,"C'thrax Brute",2);
    else if(t.effect==='naga')spawn(s,'Naga Monstrosity',1);
    else if(t.effect==='loseArmor'){const h=hero(s,'me');if(h?.armor>0){h.armor=Math.max(0,h.armor-t.n);s.armorChanged=true}}
    else if(t.effect==='cthun')cthun(s);
    else castTrial(s,t.effects);
  }
}
const aimable=s=>[...s.opp.filter(b=>!b.stealth),...s.me].filter(b=>!b.immune&&!b.dormant&&!b.elusive).map(b=>b.id);
// decks/priest-egg: the minions a step of model m may point at ('any', 'friend', 'enemy', or
// 'character', which includes both heroes).
function targetsOf(s,m){
  const pool=m.target==='friend'?s.me:m.target==='enemy'?s.opp:[...s.me,...s.opp];
  return pool.filter(b=>(m.target==='character'?b.type==='HERO'||b.type==='MINION':b.type==='MINION')&&b.hp>0&&!b.dormant&&!b.immune&&!b.elusive&&!(b.side==='opp'&&b.stealth)).map(b=>b.id);
}
// decks/priest-shadow (2026-12-11): spell damage, the hero-power aura, Shadowform, and the triggers
// the list leans on. Only the two cost helpers run outside s.game (they read nothing game-only).
const spellBonus=s=>s.me.reduce((n,b)=>n+(b.type==='MINION'&&b.hp>0&&!b.dormant&&!b.silenced
  ?Number(/\bspell damage \+(\d+)/i.exec(ownText(b.text))?.[1]??0):0),0);
// Papercraft Angel: Your Hero Power costs (0).
export const powerCost=s=>s.me.some(b=>b.type==='MINION'&&b.hp>0&&!b.silenced&&!b.dormant&&ANGEL.test(ownText(b.text)))?0:(s.power?.cost??0);
// Mind Spike points at any character, not just minions.
function powerTargets(s){
  return [...s.opp,...s.me].filter(b=>(b.type==='HERO'||b.type==='MINION')&&b.hp>0&&!b.dormant&&!b.immune&&!b.elusive&&!(b.side==='opp'&&b.stealth)).map(b=>b.id);
}
// Start of game: Benedictus enters Shadowform when every spell in the deck is a Shadow spell.
export function startShadowform(s){
  s.shadowDone=true;
  if(s.deck.some(c=>c.cardId==='SW_448')&&s.deck.every(c=>c.CARDTYPE!=='SPELL'||c.school==='SHADOW'))
    s.power={id:'EX1_625t',name:'Mind Spike',cost:2,damage:2,target:'any',gain:0,draw:0,summon:0,heal:0,selfHit:0,used:false};
}
const attendant=b=>b.type==='MINION'&&b.hp>0&&!b.silenced&&!b.dormant&&ATTENDANT.test(ownText(b.text));
// Both heroes take one more from every source while an Attendant is on either board.
function recalcAuras(s){
  // Live minion stats already include the Captain buff. Hero damage, however,
  // is resolved by strike() and needs the printed Attendant aura on both paths.
  if(s.game){captains(s.me);captains(s.opp)}
  let n=0;
  for(const b of [...s.me,...s.opp])if(attendant(b))n++;
  for(const b of [...s.me,...s.opp])if(b.type==='HERO')b.heroBonus=n;
}
// A minion that died this game comes back as printed; a token falls back to what it carried.
function cardOf(s,b){
  const raw=(b.cardId&&s.game?.allById?.[b.cardId])??rawOf(b);
  return {...raw,entityId:-(++s.nextToken)};
}
// Draw up to n cards of the deck matching pred, the pick rolled like pull().
function drawPick(s,n,pred){
  for(let k=0;k<n;k++){
    // Recompute the hits every time: removing a card shifts the indices after it.
    const hits=[];
    (s.deck??[]).forEach((d,i)=>{if(pred(d))hits.push(i)});
    if(!hits.length)return;
    const i=hits[roll(s,hits.length)],raw=s.deck[i];
    if(s.hasWild)s.drawnNow=(s.drawnNow??0)+1;
    s.deck=s.deck.filter((_,j)=>j!==i);
    s.cardEvents=(s.cardEvents??0)+1;
    if(raw.cardId==='WW_372t'){
      const extra=explode(s,roll);
      reap(s);pull(s,1+extra);
    }else gain(s,raw);
  }
}
const drawSpells=(s,n)=>drawPick(s,n,d=>d.CARDTYPE==='SPELL');
const drawShadowSpell=s=>drawPick(s,1,d=>d.CARDTYPE==='SPELL'&&d.school==='SHADOW');
// Shadowcloth Needle: after a Shadow spell, 1 damage to every enemy, then one durability.
function needle(s){
  const w=s.weapon;
  if(!w||!NEEDLE.test(w.text))return;
  for(const t of s.opp)if(t.type==='HERO'||(t.type==='MINION'&&!t.dormant)){
    const before=hpOf(t);
    hurt(s,{},t,1);
    if(t.type==='HERO')s.faceDealt=(s.faceDealt??0)+before-hpOf(t);
  }
  w.durability-=1;
  if(w.durability<=0){
    const h=hero(s,'me');
    if(h)h.atk=Math.max(0,h.atk-w.atk);
    s.weapon=null;
    s.cardEvents=(s.cardEvents??0)+1;
  }
}
// Ethereal Oracle's Spellburst: the first spell after it lands draws two spells.
function spellburst(s){
  for(const b of s.me)if(b.type==='MINION'&&b.hp>0&&!b.silenced&&!b.dormant&&!b.spellburstUsed&&SPELLBURST_DRAW.test(b.text)){
    b.spellburstUsed=true;
    drawSpells(s,2);
  }
}

// A pick the player makes mid-step. One option needs no asking; none skips the pick.
// Imbue: the first one makes the Hero Power Blessing of the Moon, every one cuts its card by one more.
// The Hero Power itself stays at 2 (the user's ruling with the card's picture, 2026-10-28, R-142).
function imbue(s){
  if(!s.power)return;
  s.power={...s.power,name:'Blessing of the Moon',cost:2,gain:0,draw:0,summon:0,heal:0,selfHit:0,bless:(s.power.bless??0)+1};
}
// The Priest cards Blessing of the Moon may offer: the collectible ones the simulator can play.
const BLESS=new WeakMap(),WILD_BLESS=new WeakMap();
function blessPool(s){
  const cache=s.hasWild?WILD_BLESS:BLESS;
  let p=cache.get(s.game);
  if(!p)cache.set(s.game,p=(s.game.priest??[]).filter(r=>modelOf(s,handCard(r,true))));
  return p;
}
function resolveBullet(s){
  const alive=b=>b.type==='MINION'&&b.hp>0&&!b.dormant;
  switch(s.power.bullet){
    case 1:s.mana+=Math.min(2,Math.max(0,s.crystals-s.mana));break;
    case 2:ga(s,'me',4);break;
    case 3:damageBatch(s,s.opp.filter(alive),1);break;
    case 4:{
      const pool=s.me.filter(alive);
      if(pool.length){const b=pool[roll(s,pool.length)];b.atk+=2;b.hp+=2;b.maxHp+=2}
      break;
    }
    case 5:{
      const pool=Object.values(s.game.classSpells[hero(s,'me').heroClass]??{});
      if(pool.length)offer(s,'natureBullet',sample(s,pool,3).map(c=>c.cardId));
      break;
    }
    case 6:conjure(s,1,3);break;
    case 7:pull(s,1);break;
  }
}

function resolveHighlander(s,id,b){
  switch(id){
    case 'VAC_907':s.starsLeft=3;offer(s,'stars',constellations);break;
    case 'ETC_080': {
      const band=hero(s,'me').band;
      if(band?.length)offer(s,'band',band);
      break;
    }
    case 'TIME_873': {
      ga(s,'me',10);
      const f=flip(s);
      for(let j=0;j<2&&room(f)>0;j++)spawnCard(f,'TIME_873t');
      Object.assign(s,flip(f));break;
    }
    case 'BOT_913': {
      const demons=s.game.allMinions.filter(r=>r.races.includes('DEMON')||r.races.includes('ALL'));
      for(const seat of [s,s.them]){
        const pool=seat.hand.filter(c=>c.type==='MINION');
        if(!pool.length||!demons.length)continue;
        const chosen=pool[roll(s,pool.length)],demon=demons[roll(s,demons.length)];
        seat.hand=seat.hand.map(c=>c===chosen?handCard({...demon,entityId:-(++s.nextToken)},true):c);
      }
      break;
    }
    case 'DEEP_020': {
      const h=hero(s,'me');
      if(h.startedSingleton)h.doubleBattlecry=true;
      break;
    }
    case 'WW_372': boomboss(s,roll);break;
    case 'RLK_222': case 'RLK_222t1': {
      const next=id==='RLK_222'?'RLK_222t1':'RLK_222t2';
      gain(s,{...s.game.tokens[next],entityId:-(++s.nextToken)});
      break;
    }
    case 'RLK_222t2': volley(s,s.crystals>=10?14:7);break;
    case 'TID_714': {
      const bottom=s.deck.slice(-3).map(d=>d.entityId);
      if(bottom.length)offer(s,'dredge',bottom);
      break;
    }
    case 'EDR_856': {
      const seen=new Set(),ids=[];
      for(const d of s.deck)if(d.CARDTYPE==='MINION'&&!seen.has(d.name)){seen.add(d.name);ids.push(d.entityId)}
      offer(s,'xavius',sample(s,ids,3));
      break;
    }
    case 'LOE_011': {
      const h=hero(s,'me');
      if(singleton(s.deck))h.hp=h.maxHp;
      break;
    }
    case 'TSC_908': finley(s,handCard);break;
    case 'CFM_790': case 'MAW_027': case 'WC_030': {
      const eat=id==='WC_030',f=flip(s);
      const pool=f.hand.filter(c=>c.type==='MINION');
      if(!pool.length||(!eat&&room(f)<=0))break;
      const chosen=pool[roll(s,pool.length)];
      if(eat){
        s.them.hand=s.them.hand.filter(c=>c.id!==chosen.id);
        b.atk+=chosen.atk;b.hp+=chosen.hp;b.maxHp+=chosen.hp;
      }else{
        f.hand=f.hand.filter(c=>c!==chosen);
        summonDiscard(f,chosen);
        s.opp=f.me.map(x=>({...x,side:'opp'}));
        s.them.hand=f.hand;s.them.rattles=f.rattles;
      }
      break;
    }
    case 'REV_238':
      if(s.hand.length&&s.them.hand.length)offer(s,'theotarTake',sample(s,s.them.hand.map(c=>c.id),3));
      break;
    case 'TSC_940':
      discountBottom(s);
      if(s.deck.length)offer(s,'depths',s.deck.slice(-3).map(d=>d.entityId));
      break;
    case 'TOY_605': drawPick(s,2,d=>d.CARDTYPE==='MINION'&&d.TAUNT);break;
    case 'JAIL_307': waves(s,2+spellBonus(s),{times:2});break;
    case 'VAC_949':
      s.maxMana=(s.maxMana??10)+3;s.crystals++;
      break;
    case 'EDR_000': {
      const gained=Math.min(3,(s.maxMana??10)-s.crystals);
      s.crystals+=gained;s.mana+=gained;
      break;
    }
    case 'ICC_407': case 'BAR_913': case 'DMF_118': case 'DMF_118t': case 'ETC_071': case 'TRL_246': {
      const fuel=cards=>2*cards.filter(c=>c.cardId==='WW_441').length;
      const burn=(seat,count)=>{
        if(id!=='TRL_246')return count?fuel(removeTop(s,seat,count)):0;
        const removed=new Set(sample(s,seat.deck,Math.ceil(seat.deck.length/2)));
        seat.deck=seat.deck.filter(c=>!removed.has(c));
        s.cardEvents+=removed.size;
        return fuel([...removed]);
      };
      const [mine,theirs]={ICC_407:[0,1],BAR_913:[3,3],DMF_118:[5,0],DMF_118t:[0,5],ETC_071:[2,2],TRL_246:[0,0]}[id];
      const own=burn(s,mine),other=burn(s.them,theirs);
      if(own)pull(s,own);
      if(other){
        const f=flip(s);
        pull(f,other);
        Object.assign(s,flip(f));
      }
      break;
    }
    case 'ICC_041': case 'CORE_ICC_041':
      // Defile repeats after a death. Settle the deathrattles before the next hit.
      for(let i=0;i<14;i++){
        const deaths=s.died+s.them.died;
        waves(s,1+spellBonus(s));
        if(s.died+s.them.died===deaths)break;
      }
      break;
    case 'CS2_062': {
      const before=hpOf(hero(s,'opp'));
      damageBatch(s,[...s.me,...s.opp].filter(t=>!t.dormant),3+spellBonus(s));
      s.faceDealt+=before-hpOf(hero(s,'opp'));
      break;
    }
  }
}

function offer(s,kind,options){
  if(options.length>1)s.choice={kind,options};
  else settle(s,kind,options[0]);
}
const armyProgress=s=>[s.turn,boarDeaths(s),s.mana,s.hand.length,hpOf(hero(s,'opp'))].join(',');
function useNzoth(s,b,id){
  b.nzothUsed=[...(b.nzothUsed??[]),id];
  b.nzothPlays=(b.nzothPlays??0)+1;
  b.canAttack=false;
  if(id==='BE_017t5'){
    if(s.hasWild){
      // Training has no turn timer. Repeating Army / Sheep / Dinomancer
      // without a Boar can otherwise generate infinitely many fresh bodies.
      const mark=armyProgress(s);
      s.armyLoop={mark,count:s.armyLoop?.mark===mark?s.armyLoop.count+1:1};
    }
    // Army resurrects different printed minions, not different entities.
    const dead=new Map();
    for(const rec of s.grave??[]){
      const raw=printed(s,rec);
      if(raw&&hasRattle(raw))dead.set(raw.name,raw);
    }
    for(const raw of sample(s,[...dead.values()],4))summonPrinted(s,raw);
  }else if(id==='BE_017t3'){
    const cls=s.game.cards[hero(s,'me').cardId]?.cardClass;
    const pool=s.game.allMinions.filter(r=>{
      const c=s.game.cards[r.cardId];
      return r.COST>=5&&hasRattle(r)&&(c.cardClass===cls||c.cardClass==='NEUTRAL');
    });
    offer(s,'nzothCall',sample(s,pool,3).map(r=>r.cardId));
  }else offer(s,id==='BE_017t4'?'nzothMastery':'nzothDomain',nzothTargets(s,b,id));
}

function summonPrinted(s,raw){
  if(raw&&room(s)>0)summonDiscard(s,{id:-(++s.nextToken),name:raw.name,atk:raw.ATK??0,hp:raw.HEALTH,raw});
}

function settle(s,kind,id,sourceId){
  if(kind.startsWith('wild')){wild.settle(s,kind,id);return}
  if(kind==='stars'){
    if(id==='VAC_907t1')pull(s,2);
    if(id==='VAC_907t2')ga(s,'me',5);
    if(id==='VAC_907t3')s.mana+=Math.min(3,Math.max(0,s.crystals-s.mana));
    if(--s.starsLeft>0)offer(s,'stars',constellations);
    return;
  }
  if(kind==='band'){
    const h=hero(s,'me');
    h.band=h.band.filter(x=>x!==id);
    const raw=s.game.allById[id]??s.game.tokens[id]??s.game.wildCards?.[id];
    if(raw)gain(s,{...raw,entityId:-(++s.nextToken)});
    return;
  }
  if(kind==='fracking'){
    const bottom=s.deck.slice(-3),picked=bottom.find(d=>d.entityId===id);
    s.deck=s.deck.slice(0,-3);
    if(picked){
      s.cardEvents=(s.cardEvents??0)+bottom.length;
      gain(s,picked);
      for(const d of bottom)if(d!==picked&&d.cardId==='WW_441')pull(s,2);
    }
    return;
  }
  if(kind==='nzothCall'){summonPrinted(s,s.game.allById[id]);return}
  if(kind==='nzothMastery'||kind==='nzothDomain'){
    const t=s.me.find(b=>b.id===id);
    if(!t)return;
    if(kind==='nzothMastery'){
      // Trigger without killing. Reap after both triggers so Sheep's own
      // subsequent death supplies the third hit on a 5-health Dinomancer.
      rattle(s,{...t,reborn:false});rattle(s,{...t,reborn:false});
    }else t.domain=(t.domain??0)+1;
    return;
  }
  if(kind==='hookPirate'||kind==='recruitPirate'){
    const raw=s.game.allById[id];
    if(raw)gain(s,{...raw,entityId:-(++s.nextToken)});
    if(kind==='hookPirate')summonCannoneers(s);
    return;
  }
  if(kind==='site'){
    if(id!=null)discard(s,'pick',id);
    pull(s,2);
  }else if(kind==='cthun')pickAbility(s,id,sourceId==null?null:{self:sourceId});
  else if(kind==='slumber'){
    if(id==='EDR_820a'){dormantSeed(s);dormantSeed(s)}
    else aoe(s,2);
  }else if(kind==='studies'){
    const raw=s.game.byId[id];
    if(raw)gain(s,{...raw,entityId:-(++s.nextToken)});
  }else if(kind==='xavius'){
    const raw=s.deck.find(d=>d.entityId===id);
    s.deck=s.deck.filter(d=>d!==raw);
    // The Dark Gift card of the database is a placeholder; the gift is +2/+2.
    const cid=raw&&gain(s,raw);
    if(cid!=null)growCard(s.hand.find(c=>c.id===cid),2,2);
  }
  else if(kind==='glare')glare(s,id);
  else if(kind==='discoverMinion'){
    // Watfin: the suspicious pick comes to hand with +1/+1 (the card's own reading of the text).
    const raw=s.game.allById[id];s.pickPool=null;
    if(raw){const cid=gain(s,{...raw,entityId:-(++s.nextToken)});if(cid!=null)growCard(s.hand.find(c=>c.id===cid),1,1)}
  }
  else if(kind==='bless'){
    // The picked card is Temporary and costs (Imbue count) less (EDR_449e Fleeting Magic).
    const raw=blessPool(s).find(r=>r.cardId===id),cid=raw&&gain(s,{...raw,entityId:-(++s.nextToken)},true);
    const x=cid!=null&&s.hand.find(c=>c.id===cid);
    if(x){x.cost=Math.max(0,x.cost-s.power.bless);x.raw={...x.raw,COST:x.cost}}
  }else if(kind==='natureBullet'){
    const raw=s.game.classSpells[hero(s,'me').heroClass]?.[s.game.cards[id]?.name];
    if(raw)gain(s,{...raw,entityId:-(++s.nextToken)});
  }else if(kind==='theotarTake'){
    s.theotarTake=id;
    offer(s,'theotarGive',sample(s,s.hand.map(c=>c.id),3));
  }else if(kind==='theotarGive'){
    const take=s.them.hand.find(x=>x.id===s.theotarTake),give=s.hand.find(x=>x.id===id);
    delete s.theotarTake;
    if(take&&give){
      s.hand=[...s.hand.filter(x=>x!==give),{...take}];
      s.them.hand=[...s.them.hand.filter(x=>x!==take),give];
    }
  }else if(kind==='dredge'||kind==='depths'){
    // decks/warrior-c3: the picked card goes on top of the deck; Igneous Lavagorger gains its Cost.
    const raw=id!=null&&s.deck.find(d=>d.entityId===id);
    if(raw){
      s.deck=[raw,...s.deck.filter(d=>d!==raw)];
      if(kind==='dredge')ga(s,'me',Number(raw.COST)||0);
    }
  }else if(kind==='fate1'||kind==='fate2'){
    const raw=id!=null&&(kind==='fate1'?s.deck:s.them.deck).find(d=>d.cardId===id);
    if(raw)gain(s,{...raw,entityId:-(++s.nextToken),...(kind==='fate2'?{copied:true}:{})});
    if(kind==='fate1'){
      const theirs=[...new Set(s.them.deck.map(d=>d.cardId))];
      if(theirs.length)offer(s,'fate2',sample(s,theirs,3));
    }
  }else if(kind==='kaz1'){
    s.kaz={first:id};
    offer(s,'kaz2',sample(s,KAZAKUS.filter(e=>e!==id),3));
  }else if(kind==='kaz2'){
    s.kaz={...s.kaz,second:id};
    offer(s,'kaz3',TRIALS.map(t=>t.id));
  }else if(kind==='kaz3'){
    // The trial card is plotted now; its clock starts when it is played.
    const t=TRIALS.find(t=>t.id===id),cid=gain(s,{...s.game.extra[t.name],entityId:-(++s.nextToken)});
    if(cid!=null)s.hand.find(c=>c.id===cid).trial={turns:t.turns,effects:[s.kaz.first,s.kaz.second]};
    s.kaz=null;
  }else if(id!=null){
    const raw=s.deck.find(d=>d.entityId===id);
    s.deck=s.deck.filter(d=>d!==raw);
    if(raw.cardId==='WW_372t'){
      s.cardEvents++;
      const extra=explode(s,roll);
      reap(s);pull(s,1+extra);return;
    }
    // A discovered Shred of Time is drawn, so it casts and a normal draw replaces it (user, 2026-10-29).
    if(/\bcasts when drawn\b/i.test(flat(raw.text))){
      hurt(s,{},hero(s,'me'),Number(/deal (\d+) damage to your hero/i.exec(flat(raw.text))?.[1]??0));
      pull(s,1);
    }else gain(s,raw,true);
  }
}

const gone=b=>b.type==='MINION'&&b.hp<=0;
function bury(s){
  if(s.game)return reap(s);
  s.me=s.me.filter(b=>!gone(b));s.opp=s.opp.filter(b=>!gone(b));
}
// Deaths, and the Deathrattles this deck has: Boneweb Egg's Spiders and Platysaur's discard. One on
// the other side runs with the chairs swapped, so its payoffs land on its owner's board and hand.
function rattle(s,b){
  if(b.silenced)return;
  if(b.wisdom||b.plants)wild.death(s,b);
  if(b.cardId==='ETC_071'){
    const twice=t=>{for(let j=0;j<2&&t.hand.length;j++)discard(t,'pick',t.hand[roll(t,t.hand.length)].id)};
    pull(s,2);
    let f=flip(s);pull(f,2);Object.assign(s,flip(f));
    twice(s);f=flip(s);twice(f);Object.assign(s,flip(f));
    resolveHighlander(s,'ETC_071');
  }
  for(let i=0;i<(b.domain??0);i++)damageBatch(s,s.opp.filter(x=>x.type==='MINION'&&x.hp>0&&!x.dormant),2);
  if(b.cardId==='GVG_076')damageBatch(s,[...s.me,...s.opp].filter(x=>x.type==='MINION'&&x.hp>0&&!x.dormant),2);
  if(b.cardId==='EDR_485')drawPick(s,1,d=>d.CARDTYPE==='MINION'&&d.COST>=7);
  if(b.cardId==='UNG_830'&&s.lostMinions?.length)summonPrinted(s,s.lostMinions[roll(s,s.lostMinions.length)]);
  if(b.cardId==='SW_075'&&boarDeaths(s)>=10){
    const h=hero(s,'me'),old=s.weapon,w=s.game.cards.SW_075t;
    s.weapon={id:-(++s.nextToken),cardId:w.id,name:w.name,text:flat(w.text),atk:w.attack,durability:w.health};
    if(old)s.cardEvents=(s.cardEvents??0)+1;
    h.lifesteal=false;
    if(b.side==='me'){
      h.atk=Math.max(0,h.atk-(old?.atk??0))+w.attack;
      enableHero(s,h);
    }
  }
  // Reborn: the body comes back once with 1 Health, without Reborn of its own.
  if(b.reborn&&room(s)>0){const f=fresh(s,b);summonDiscard(s,{id:-(++s.nextToken),name:b.name,atk:f.atk,hp:1,raw:{...f.raw,HEALTH:1,DAMAGE:0,REBORN:0}})}
  // Lord Barov: 1 damage to every minion (decks/warrior).
  if(b.cardId==='SCH_526')damageBatch(s,[...s.me,...s.opp].filter(x=>x.type==='MINION'&&x.hp>0&&!x.dormant),1);
  // The Egg of Khelos: the next cracked stage, and at the fifth break the 20/20 Khelos.
  const eggStage=EGG_NEXT[b.cardId];
  if(eggStage)spawnCard(s,eggStage);
  // Soothsayer: restore 6 Health to the hero, then a random 6-Cost minion.
  if(SOOTHSAYER.test(b.text)){const h=hero(s,'me');if(h)h.hp=Math.min(h.maxHp,h.hp+6);conjure(s,1,6)}
  // Miracle Salesman: a Tradeable Snake Oil to hand.
  if(SALESMAN.test(b.text)){const raw=s.game?.extra?.['Snake Oil'];if(raw)gain(s,{...raw,entityId:-(++s.nextToken)})}
  if(discardModel(b).kind==='spiders')for(let i=0;i<2&&room(s)>0;i++)summonDiscard(s,spider(s));
  // Twilight Egg: the Whelp at its printed stats; its growth while the Egg waits is not kept.
  if(WHELP_EGG.test(b.text)&&room(s)>0){
    const raw=s.game?.extra?.['Accelerated Whelp']??{CARDTYPE:'MINION',name:'Accelerated Whelp',ATK:2,HEALTH:1,text:''};
    summonDiscard(s,{id:-(++s.nextToken),name:raw.name,atk:Number(raw.ATK??2),hp:Number(raw.HEALTH??1),raw});
  }
  // Voidlord: three Demons with Taunt.
  const v=VOIDLORD.exec(b.text);
  if(v)tokens(s,{n:3,atk:Number(v[1]),hp:Number(v[2]),with:'taunt',name:'Demon'});
  // Unstable Prototype: every minion in hand gets +1/+1.
  if(UNSTABLE.test(b.text))for(const c of s.hand)if(c.type==='MINION')growCard(c,1,1);
  // Fleeing demons: the hunter on the other chair draws, and the next Portal (or Broxigar) comes.
  const stage=DEMONS.indexOf(b.cardId)+1;
  if(stage){const g=flip(s);portalDeath(g,stage);Object.assign(s,flip(g))}
  // Vaultkeeper: the minions that stood on either side of it when it died.
  const a=ADJACENT.exec(b.text);
  if(a&&b.slot!=null){
    const row=s.me.filter(x=>x.type==='MINION');
    for(const x of [row[b.slot-1],row[b.slot]])if(x)grow(x,{atk:Number(a[1]),hp:Number(a[2])});
  }
  for(const id of b.drew??[])discard(s,'pick',id);
}
function reap(s){
  for(let pass=0;pass<40;pass++){
    const dead=[...s.me,...s.opp].filter(gone);
    if(!dead.length){
      if(s.game)recalcAuras(s);
      if(s.warpPending&&s.seat===(s.turn-1)%2){
        s.warpPending=false;
        summonReserves(s,'JAIL_421','JAIL_421');
      }
      return;
    }
    // Where each dead minion stood among the living ones, for an adjacency Deathrattle.
    for(const side of [s.me,s.opp]){let i=0;for(const b of side)if(b.type==='MINION'){if(gone(b))b.slot=i;else i++}}
    s.me=s.me.filter(b=>!gone(b));s.opp=s.opp.filter(b=>!gone(b));
    recalcAuras(s);
    for(const b of dead){
      // Infuse counts only friendly deaths while the axe is in hand, including off-turn deaths.
      const owner=b.side==='me'?s:s.them;
      if(s.hasWild&&owner.hand.some(c=>c.raw?.cardId==='REV_938'))
        owner.hand=owner.hand.map(c=>c.raw?.cardId==='REV_938'?{...c,infused:(c.infused??0)+1}:c);
      if(owner.hand.some(c=>c.raw?.cardId==='REV_933')){
        const hand=owner.hand.map(c=>{
          if(c.raw?.cardId!=='REV_933')return c;
          const infused=(c.infused??0)+1;
          return infused<2?{...c,infused}:{...c,infused,raw:{...c.raw,cardId:'REV_933t'}};
        });
        if(b.side==='me')s.hand=hand;else s.them={...s.them,hand};
      }
      s.cardEvents=(s.cardEvents??0)+1;                            // every minion removed, either side
      if(b.side==='me')s.died=(s.died??0)+1;
      else s.them={...s.them,died:(s.them.died??0)+1};
      // The grave: every minion each seat has lost, so Raise Dead can put any of them back in hand.
      {
        const rec={...b,side:'me'};
        if(b.side==='me')s.grave=[...(s.grave??[]),rec];
        else s.them={...s.them,grave:[...(s.them.grave??[]),rec]};
      }
      if([...s.me,...s.opp].some(x=>x.cardId==='YOP_012'&&x.hp>0&&!x.silenced&&!x.dormant))continue;
      if(b.side==='me')rattle(s,b);
      else{const f=flip(s);rattle(f,b);Object.assign(s,flip(f))}
    }
  }
  if(s.game)recalcAuras(s);
}

// Start of the acting side's turn: a crystal, fresh attacks, the location cooldown, a card.
export function beginTurn(s){
  s.warpTracking=s.hand.some(c=>c.raw?.cardId==='JAIL_421')||s.deck.some(c=>c.cardId==='JAIL_421');
  s.warpHits=[];s.warpPending=false;
  s.crystals=Math.min(s.maxMana??10,s.crystals+1);
  s.mana=Math.max(0,s.crystals-(s.overload??0));s.overload=0;
  s.armorChanged=false;s.castSpellThisTurn=false;                  // decks/warrior: per-turn Armor and spell flags
  if(s.hasWild)wild.start(s);
  if(s.power?.bullet)loadBullet(s,roll);
  else if(s.power)s.power.used=false;
  // decks/priest-shadow: Benedictus enters Shadowform on the first turn, before anything else.
  // (startShadowform is the one place that decides whether the deck qualifies; a game built from a
  // state that never ran it still gets the same check here.)
  if(s.game&&!s.shadowDone)startShadowform(s);
  s.faceDealt=0;                                                  // Felwing counts this turn's damage
  for(const b of [...s.me,...s.opp])if(b.type==='HERO')b.heroHurt=false;
  s.sites=s.sites.map(x=>{const cooldown=Math.max(0,(x.cooldown??0)-1);return {...x,cooldown,ready:!cooldown}});
  for(const b of s.me){
    b.attacks=0;b.exhausted=false;b.rushOnly=false;
    if(b.cardId==='BE_017')b.nzothPlays=0;
    if(s.hasWild&&b.cardId==='BE_013')b.godPlays=0;
    b.maxAttacks??=b.windfury?2:1;                                // the live view gives the opponent's board none (E-300)
    if(b.type==='HERO'){b.atk=s.weapon?.atk??0;b.canAttack=b.atk>0;b.lifesteal=weaponSteals(s.weapon)}
    else b.canAttack=!b.dormant;
  }
  s.died=0;s.them={...s.them,died:0};
  for(const b of s.opp)if(b.chill){b.atk+=b.chill;b.chill=0}        // Kaldorei Priestess's -2 Attack wears off
  awaken(s);
  if(s.game&&s.timers?.length)fireTimers(s);                      // after the refresh: new bodies stay sick
  if(s.hasWild&&s.weapon?.cardId==='SCH_259'&&s.deck.length>1&&!s.choice){
    offer(s,'wildSphere',[s.deck[0].entityId,'bottom']);
  }else pull(s,1);
  reap(s);
}
// End of turn: Temporary cards are discarded (their payoffs fire), the hero's Attack is its own
// turn's only, then the other side begins.
function passTurn(s){
  if(s.hasWild)wild.finish(s);
  if(s.game)fireCannoneers(s);
  if(s.game)for(const b of s.me)if(activePirateEffect(b,'SW_030'))ga(s,'me',3);
  if(s.game)for(const b of s.me)if(b.module==='TOY_330t93'&&b.hp>0&&!b.silenced&&!b.dormant)hurt(s,{},hero(s,'me'),3);
  if(s.game)for(const b of s.me)if(b.cardId==='VAC_340'&&b.hp>0&&!b.silenced&&!b.dormant)feedHamm(s,b,roll);
  if(s.game)for(const b of s.me)if(b.cardId==='RLK_539'&&b.hp>0&&!b.silenced&&!b.dormant)hurtSteal(s,hero(s,'opp'),6);
  for(const c of s.hand.filter(c=>c.temp))discard(s,'pick',c.id);
  reap(s);
  s.spellTax=0;                                                   // Cult Neophyte's tax lasted one turn
  s.lastKinds=s.playedKinds??[];s.playedKinds=[];                 // Kindred looks at the turn before
  const h=hero(s,'me');h.atk=0;h.canAttack=false;
  for(const b of s.me)b.frozen=false;                             // a frozen body thaws at the end of its owner's turn
  s.lastCastSpell=!!s.castSpellThisTurn;                          // Aftershocks: the next turn remembers this one
  const f=flip(s);
  f.turn=(f.turn??0)+1;
  beginTurn(f);
  return f;
}

const wild=createWildRules({hero,hpOf,roll,sample,gain,pull,drawPick,summonPrinted,hurt,ga,room,flip,grow,growCard,
  silence,tokens,offer,cardOf,handCard,modelOf,costOf,spellBonus,enableHero,reap});
