// These effects require the hidden decks. Only whole-game self-play calls them.
const minions=new Set(['LOE_011','TSC_908','CFM_790','WC_030','ICC_407','EDR_000','REV_238',
  'DEEP_020','WW_372','RLK_222','RLK_222t1','RLK_222t2','DMF_118','DMF_118t','ETC_080']);
const spells=new Set(['MAW_027','TSC_940','TOY_605','JAIL_307','VAC_949','BAR_913','CS2_062','ICC_041','CORE_ICC_041',
  'TIME_873','BOT_913','TRL_246','VAC_907']);
export const constellations=['VAC_907t1','VAC_907t2','VAC_907t3'];
export function highlanderModel(c){
  const id=c?.cardId??c?.raw?.cardId;
  if(c?.type==='HERO'&&id==='WW_0700')return {kind:'renoHero'};
  if(c?.type==='MINION'&&id==='VAC_340')return {kind:'minion'};
  if(c?.type==='MINION'&&id==='TOY_330'&&c.raw?.module)return {kind:'minion',module:c.raw.module};
  if(c?.type==='MINION'&&id==='LOOT_516')return {kind:'minion',zola:true,target:'friend',optional:true};
  if(c?.type==='MINION'&&minions.has(id))return {kind:'minion',xl:id};
  if(c?.type==='SPELL'){
    if(id==='TIME_715')return {kind:'draw',n:2};
    if(spells.has(id))return {kind:'xlSpell',xl:id};
  }
  return null;
}

// Core reprints and their originals have the same printed identity.
export function singleton(deck){
  return new Set(deck.map(c=>c.name??c.cardId)).size===deck.length;
}

// A swap is neither a draw nor a discard. The rightmost old card becomes the
// new bottom; the old bottom enters the hand first. Empty decks do not fatigue.
export function finley(s,handCard){
  const top=Math.max(0,s.deck.length-s.hand.length);
  const taken=s.deck.slice(top).reverse();
  s.deck=[...s.deck.slice(0,top),...s.hand.map(c=>c.raw)];
  s.hand=taken.map(c=>handCard(c,true));
}

export function removeTop(s,seat,n){
  const count=Math.min(n,seat.deck.length);
  const removed=seat.deck.slice(0,count);
  seat.deck=seat.deck.slice(count);
  s.cardEvents=(s.cardEvents??0)+count;
  return removed;
}

export function discountBottom(s){
  s.deck=s.deck.map((c,i)=>i<s.deck.length-5?c:{...c,COST:Math.max(0,c.COST-3)});
}

export function loadBullet(s,roll){
  const pool=[1,2,3,4,5,6,7].filter(n=>n!==s.power?.bullet);
  const bullet=pool[roll(s,pool.length)],id='WW_0700p'+bullet;
  const {name,cost}=s.game.cards[id];
  s.power={bullet,id,name,cost,damage:2,target:'any',used:false};
}

// Each shuffled copy gets a fresh entity id. The old state shares its deck with
// its search branches, so a write must first take a private copy.
export function boomboss(s,roll){
  const deck=[...s.them.deck];
  for(let i=0;i<3;i++){
    const bomb={...s.game.tokens.WW_372t,entityId:-(++s.nextToken)};
    deck.splice(roll(s,deck.length+1),0,bomb);
  }
  s.them.deck=deck;
}

// These destructive effects are not discard events. T.N.T. cannot take another
// T.N.T., including a copy swapped into the hand by Sir Finley.
export function explode(s,roll){
  const pick=pool=>pool.length?pool[roll(s,pool.length)]:null;
  const hand=pick(s.hand.filter(c=>c.raw.cardId!=='WW_372t'));
  const deck=pick(s.deck.filter(c=>c.cardId!=='WW_372t'));
  const board=pick([...s.me.filter(x=>x.type==='MINION'&&!x.dormant&&x.hp>0),...s.sites]);
  if(hand){s.hand=s.hand.filter(c=>c!==hand);s.cardEvents++}
  if(deck){s.deck=s.deck.filter(c=>c!==deck);s.cardEvents++}
  if(board){
    if(board.type==='MINION')board.hp=0;
    else{s.sites=s.sites.filter(x=>x!==board);s.locations--;s.cardEvents++}
  }
  return 2*(Number(hand?.raw.cardId==='WW_441')+Number(deck?.cardId==='WW_441'));
}

export function feedHamm(s,b,roll){
  const pool=s.them.deck.filter(c=>c.CARDTYPE==='MINION');
  if(!pool.length)return;
  const meal=pool[roll(s,pool.length)];
  s.them.deck=s.them.deck.filter(c=>c!==meal);
  s.cardEvents++;b.atk+=2;b.hp+=2;b.maxHp+=2;
}

// Deckstrings put sideboards after the 1-, 2- and N-copy main-deck blocks.
// Read the owner of each entry: Zilliax cosmetics can be interleaved with E.T.C.
const builds=new WeakMap();
export function sideboards(list,cards){
  if(!list.deckCode||(!list.cards.TOY_330&&!list.cards.ETC_080))return {};
  if(builds.has(list))return builds.get(list);
  const bytes=Buffer.from(list.deckCode,'base64');
  let i=0;
  function read(){
    let v=0;
    for(let shift=0;i<bytes.length&&shift<=28;shift+=7){
      const b=bytes[i++];v+=(b&127)*2**shift;
      if(b<128)return v;
    }
    throw Error('invalid sideboard deckstring');
  }
  const skip=n=>{for(let k=0;k<n;k++)read()};
  skip(3);skip(read());skip(read());skip(read());skip(2*read());
  const band=[],modules=[];
  if(i<bytes.length&&read()===1){
    const db=new Map(Object.values(cards).map(c=>[c.dbfId,c.id]));
    for(const width of [2,2,3]){
      let n=read();
      while(n-->0){
        const id=db.get(read()),owner=db.get(read());
        if(width===3)read();
        if(!id)continue;
        if(owner==='ETC_080')band.push(id);
        if(owner==='TOY_330'&&/^TOY_330t9[379]$/.test(id))modules.push(id);
      }
    }
  }
  const build={band,modules};builds.set(list,build);
  return build;
}

export function assembleZilliax(raw,modules,cards){
  if(!modules?.includes('TOY_330t99')||modules.length!==2)return raw;
  const other=modules.find(id=>id!=='TOY_330t99');
  if(!other)return raw;
  const p=cards.TOY_330t99,m=cards[other];
  return {...raw,COST:p.cost+m.cost,ATK:p.attack+m.attack,HEALTH:p.health+m.health,
    DIVINE_SHIELD:1,TAUNT:1,RUSH:1,LIFESTEAL:1,text:p.text+' '+m.text,module:other};
}
