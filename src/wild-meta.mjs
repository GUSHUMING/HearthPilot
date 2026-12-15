// Whole-game training rules for the December Wild lists. No live client choices
// are synthesized here. Opponent offers are sampled from public card pools.
const minions=new Set('CS3_008 TTN_924 BAR_873 ETC_418 VAC_507 BT_020 TID_098 TID_077 GDB_728 KAR_114 TTN_429 SW_433t3 JAIL_504 KAR_711 DMF_519 BE_721 BE_557 CAP_400t2t'.split(' '));
const spells=new Set(('CAP_802 GIL_203 JAM_006 UNG_961 BOT_909 BT_025 WW_336 WW_051 GDB_137 GDB_138 '+
 'SW_433 SW_441 ETC_335 UNG_029 ICC_213 ICC_235 SCH_302 DMF_187 TSC_210 DEEP_026 VAC_457 LEG_CS3_028 SW_433t3a '+
 'REV_938 TOY_519 TLC_515 EX1_144 EX1_145 DMF_515 TSC_916 RLK_573 ETC_076 VAC_460 JAIL_504t JAIL_504t2 JAIL_504t3 '+
 'CS2_103 ICC_281 SW_023 VAC_528 MIS_027 CAP_404 ETC_417 BOT_042 JAIL_504t3p').split(' '));
const id=c=>c?.cardId??c?.raw?.cardId;
const friendly=new Set(['UNG_961','EX1_144','ETC_076','CS2_103','SW_023']);
const minionTarget=new Set(['BT_025','GDB_138','SCH_302','MIS_027','DMF_519']);
const character=new Set(['RLK_573','VAC_460']);
const weapons=new Set(['DEEP_014','DED_004','DED_527','GDB_726']);
const alive=b=>b.type==='MINION'&&b.hp>0&&!b.dormant;
const active=(b,key)=>alive(b)&&b.cardId===key&&!b.silenced;
const libram=c=>/^Libram of /.test(c.name);
const inc=(s,k,n=1)=>s[k]=(s[k]??0)+n;
export const wildSeatKeys=['librams','paladinPlays','weaponCut','minionTax','questStep','questPaid','everlasting','rogueSpells','comboCount','turnPlays','drawnNow','nextPrep','setesh','counterfeit','jade','returnLibrams','mapOffer','hasWild'];
export function wildModel(c){
 const k=id(c);
 if(k==='RLK_567')return {kind:'awaitSpell'};
 if(weapons.has(k))return {kind:'weapon'};
 if(minions.has(k))return {kind:'minion',wild:true};
 if(spells.has(k))return {kind:'wild',wild:true};
 return null;
}
export function wildCost(s,c,base){
 const k=id(c);
 if(c.type==='MINION'){
  if(k==='TID_077')base-=s.paladinPlays??0;
  if(k==='KAR_711')base-=s.rogueSpells??0;
  if(k==='BE_721')base-=2*(s.comboCount??0);
  base+=s.minionTax??0;
 }else if(c.type==='SPELL'){
  if(libram(c))base-=s.librams??0;
  if(k==='WW_336')base-=s.opp.filter(alive).length;
  if(k==='TOY_519')base-=s.drawnNow??0;
  if(s.everlasting&&!s.castSpellThisTurn)base-=2;
  base-=s.nextPrep??0;
 }else if(c.type==='WEAPON')base-=s.weaponCut??0;
 return Math.max(0,base,[...s.me,...s.opp].some(b=>active(b,'TTN_924'))?2:0);
}
export function wildTargets(s,c){
 const k=id(c);
 if(k==='DMF_519'&&!s.turnPlays)return null;
 if(!friendly.has(k)&&!minionTarget.has(k)&&!character.has(k))return null;
 const targets=[...s.me,...s.opp].filter(b=>b.hp>0&&!b.dormant&&!b.immune&&!(b.stealth&&b.side==='opp')&&
  (!b.elusive||c.type==='MINION')&&(!friendly.has(k)||b.side==='me')&&(character.has(k)||b.type==='MINION'));
 return k==='DMF_519'&&!targets.length?null:targets;
}
export function createWildRules({hero,hpOf,roll,sample,gain,pull,drawPick,summonPrinted,hurt,ga,room,flip,grow,growCard,silence,tokens,offer,cardOf,handCard,modelOf,costOf,spellBonus,enableHero,reap}){
 const pick=(s,a)=>a.length?a[roll(s,a.length)]:null;
 const raw=(s,k)=>s.game.wildCards[k]??s.game.allById[k];
 const add=(s,r,extra={})=>r?gain(s,{...r,...extra,entityId:-(++s.nextToken)}):null;
 const reverse=(s,fn)=>{const f=flip(s);fn(f);Object.assign(s,flip(f))};
 const summon=(s,r)=>{if(!r||room(s)<=0)return;const n=s.me.length;summonPrinted(s,r);return s.me[n]};
 const buff=(b,atk,hp)=>{if(b)grow(b,{atk,hp})};
 const damage=(s,t,n)=>{if(!t)return;const before=hpOf(t);hurt(s,{},t,n);if(t.side==='opp'&&t.type==='HERO')s.faceDealt+=before-hpOf(t)};
 const newHand=(s,fn)=>{const old=new Set(s.hand.map(x=>x.id));fn();return s.hand.filter(x=>!old.has(x.id))};
 const choice=(s,kind,cards)=>{
  const options=sample(s,cards,3).map(x=>x.entityId);
  if(options.length)offer(s,kind,options);
 };
 function settle(s,kind,key){
  const c=s.deck.find(d=>d.entityId===key);
  if(kind==='wildSphere'){
   if(key==='bottom'){
    s.deck=[...s.deck.slice(1),s.deck[0]];
    if(--s.weapon.durability===0){s.weapon=null;inc(s,'cardEvents')}
   }
   pull(s,1);
  }else if(kind==='wildErase'){
   s.opp=s.opp.filter(x=>x.id!==key);
   discoverLegend(s);
  }else if(kind==='wildAdapt'){
   const b=s.me.find(x=>x.id===s.adaptId);
   if(b){
    if(key==='attack')buff(b,3,0);
    else if(key==='health')buff(b,0,3);
    else if(key==='stats')buff(b,1,1);
    else if(key==='windfury'){b.windfury=true;b.maxAttacks=2}
    else{b[key]=true;if(key==='stealth')b.adaptStealth=true}
   }
   delete s.adaptId;
  }else if(kind==='wildAya'){
   s.counterfeit=key;
   s.hand=s.hand.map(x=>['GAME_005','CFM_630'].includes(id(x))?handCard({...raw(s,key),entityId:x.id},true):x);
   for(let i=0;i<3;i++)add(s,raw(s,key));
  }else if(kind==='wildRes'){
   const b=s.grave.find(x=>x.id===key);if(b)summon(s,cardOf(s,b));
  }else if(kind==='wildPriest'||kind==='wildLegend'){
   const r=kind==='wildLegend'?s.game.allById[key]:s.game.classSpells.PRIEST[key];
   add(s,r);
   if(kind==='wildPriest')for(const x of s.hand)if(x.type==='SPELL')x.cost=Math.max(0,x.cost-1);
  }else if(c){
   if(kind==='wildCopy'){add(s,c);return}
   s.deck=s.deck.filter(x=>x!==c);
   if(kind==='wildDredge'||kind==='wildIlluminate'){
    s.deck=[kind==='wildIlluminate'&&c.CARDTYPE==='SPELL'?{...c,COST:Math.max(0,c.COST-3)}:c,...s.deck];
    if(kind==='wildDredge'&&s.turnPlays>1)pull(s,1);
   }else{
    if(kind==='wildMap')s.mapOffer={id:key,rest:(s.mapOffer?.rest??[]).filter(x=>x!==key)};
    if(kind==='wildPendant'){const h=hero(s,'me');h.hp=Math.min(h.maxHp,h.hp+c.COST)}
    gain(s,c);
   }
  }
 }
 function shadowstep(s,t,dance){
  if(!t)return;
  s.me=s.me.filter(b=>b!==t);
  const r=cardOf(s,t);
  add(s,r,{COST:Math.max(0,(r.COST??0)-(dance?0:2)),ATK:r.ATK??t.atk,HEALTH:r.HEALTH??t.maxHp});
  if(dance)summon(s,{...raw(s,'ETC_076t'),ATK:t.atk,HEALTH:t.maxHp});
 }
 function ghost(s){
  summon(s,raw(s,'CAP_802t'));
  const x=pick(s,s.hand.filter(c=>c.playable&&modelOf(s,c)&&costOf(s,c)<=s.mana&&
    (c.type!=='MINION'||room(s)>0)&&id(c)!=='RLK_567'));
  if(x)x.follow=true;
 }
 function spell(s,c,targetId,paid){
  const k=id(c),t=[...s.me,...s.opp].find(b=>b.id===targetId&&b.hp>0),combo=s.turnPlays>0;
  const spells=s.deck.filter(d=>d.CARDTYPE==='SPELL'),minions=s.deck.filter(d=>d.CARDTYPE==='MINION');
  switch(k){
   case 'CAP_802':ghost(s);break;
   case 'GIL_203':inc(s.them,'spellTax',5);break;
   case 'JAM_006':inc(s.them,'minionTax',5);break;
   case 'UNG_961':if(t){s.adaptId=t.id;offer(s,'wildAdapt',sample(s,['attack','health','stats','ds','taunt','windfury','stealth','poison','elusive','plants'],3))}break;
   case 'BOT_909':drawPick(s,2,d=>d.CARDTYPE==='MINION'&&d.ATK===1);break;
   case 'BT_025':if(t){buff(t,1,1);inc(t,'wisdom')}break;
   case 'WW_336':for(const x of s.opp)if(x.hp>0&&!x.dormant)damage(s,x,3+spellBonus(s));break;
   case 'WW_051':
    tokens(s,{name:'Outlaw',n:3,atk:3,hp:3,with:'rush'});
    reverse(s,f=>tokens(f,{name:'Outlaw',n:3,atk:3,hp:3,with:''}));break;
   case 'GDB_137':{
    const got=newHand(s,()=>drawPick(s,2,d=>d.CARDTYPE==='MINION'));
    if(paid===0)for(const x of got)growCard(x,2,1);
    break;
   }
   case 'GDB_138':if(t){buff(t,3,3);if(!paid)inc(s,'returnLibrams')}break;
   case 'SW_433':s.questStep=1;s.questPaid=[];break;
   case 'SW_433t3a':hero(s,'opp').hp=0;break;
   case 'SW_441':
    for(const x of s.opp.filter(alive)){
     const r=raw(s,x.cardId),lost=x.maxHp-x.hp;
     silence(x);
     if(r){x.atk=r.ATK??0;x.maxHp=r.HEALTH;x.hp=Math.min(x.hp,x.maxHp);if(!lost)x.hp=x.maxHp}
    }break;
   case 'ETC_335':s.everlasting=true;break;
   case 'UNG_029':choice(s,'wildCopy',spells);break;
   case 'ICC_213':{
    const options=sample(s,s.grave??[],3).map(x=>x.id);if(options.length)offer(s,'wildRes',options);break;
   }
   case 'ICC_235':{const r=pick(s,minions);if(r)summon(s,{...r,ATK:5,HEALTH:5});break}
   case 'SCH_302':if(t){t.ds=true;summon(s,{...cardOf(s,t),ATK:1,HEALTH:1,DIVINE_SHIELD:1})}break;
   case 'DMF_187':{
    const pool=Object.values(s.game.classSpells.PRIEST).filter(r=>modelOf(s,handCard(r,true)));
    offer(s,'wildPriest',sample(s,pool,3).map(r=>r.name));break;
   }
   case 'TSC_210':choice(s,'wildIlluminate',s.deck.slice(-3));break;
   case 'DEEP_026':choice(s,'wildPendant',minions);break;
   case 'VAC_457':{
    const revive=f=>{const x=(f.grave??[]).map(b=>cardOf(f,b)).sort((a,b)=>b.COST-a.COST)[0];if(x)summon(f,x)};
    revive(s);reverse(s,revive);break;
   }
   case 'LEG_CS3_028':choice(s,'wildTake',spells);break;
   case 'REV_938':{
    const [x]=newHand(s,()=>drawPick(s,1,d=>d.CARDTYPE==='SPELL'));
    if(x&&c.infused>=2){const key=add(s,x.raw);if(key!=null)s.hand.find(y=>y.id===key).vanish=true}
    break;
   }
   case 'TOY_519':for(let i=0;i<2;i++)summon(s,pick(s,s.game.minions[4]));break;
   case 'TLC_515':{
    const rest=sample(s,s.deck,3).map(x=>x.entityId);s.mapOffer={rest};
    if(rest.length)offer(s,'wildMap',rest);break;
   }
   case 'EX1_144':case 'ETC_076':shadowstep(s,t,k==='ETC_076');break;
   case 'EX1_145':s.nextPrep=2;break;
   case 'DMF_515':drawPick(s,1,d=>d.CARDTYPE==='SPELL');if(combo)drawPick(s,1,d=>d.CARDTYPE==='MINION');break;
   case 'TSC_916':choice(s,'wildDredge',s.deck.slice(-3));break;
   case 'RLK_573':damage(s,t,1+spellBonus(s));if(combo)pull(s,1);break;
   case 'VAC_460':damage(s,t,2+spellBonus(s));if(combo)add(s,raw(s,s.counterfeit??'GAME_005'));break;
   case 'JAIL_504t':{s.mana++;const j=inc(s,'jade');tokens(s,{n:1,name:'Jade Golem',atk:j,hp:j,with:''});break}
   case 'JAIL_504t2':s.mana++;damage(s,pick(s,s.opp.filter(alive)),2+spellBonus(s));break;
   case 'JAIL_504t3':
    s.mana++;add(s,raw(s,'JAIL_504t3p'),{potion:sample(s,['armor','draw','summon','hit','freeze','health','revive','demon','aoe'],2)});break;
   case 'JAIL_504t3p':
    for(const effect of c.raw.potion??[]){
     if(effect==='armor')ga(s,'me',4);
     if(effect==='draw')pull(s,1);
     if(effect==='summon')tokens(s,{name:'Demon',n:1,atk:2,hp:2,with:''});
     if(effect==='hit')damage(s,pick(s,s.opp.filter(x=>!x.dormant&&x.hp>0)),3+spellBonus(s));
     if(effect==='freeze'){const b=pick(s,s.opp.filter(alive));if(b)b.frozen=true}
     if(effect==='health')for(const b of s.me.filter(alive))buff(b,0,2);
     if(effect==='revive'){const b=pick(s,s.grave);if(b)summon(s,cardOf(s,b))}
     if(effect==='demon')add(s,pick(s,s.game.allMinions.filter(r=>r.race==='DEMON'&&modelOf(s,handCard(r,true)))));
     if(effect==='aoe')for(const b of [...s.me,...s.opp].filter(alive))damage(s,b,2+spellBonus(s));
    }
    break;
   case 'CS2_103':if(t){buff(t,2,0);t.canAttack=true;t.rushOnly=false}break;
   case 'ICC_281':drawPick(s,2,d=>d.CARDTYPE==='WEAPON');break;
   case 'SW_023':if(t)for(const x of s.opp.filter(alive)){if(t.hp<=0)break;hurt(s,x,t,x.atk);hurt(s,t,x,t.atk)}break;
   case 'VAC_528':{
    const kinds=new Set();
    for(let i=0;i<3;i++){
     const [x]=newHand(s,()=>drawPick(s,1,d=>d.CARDTYPE==='MINION'&&d.race&&!kinds.has(d.race)));
     if(x)kinds.add(x.raw.race);
    }break;
   }
   case 'MIS_027':if(t){
    const row=(t.side==='me'?s.me:s.opp).filter(alive);let i=row.indexOf(t);
    const dir=i===0?1:i===row.length-1?-1:roll(s,2)?1:-1;
    for(let n=2;i>=0&&i<row.length;i+=dir,n++)damage(s,row[i],n+spellBonus(s));
   }break;
   case 'CAP_404':
    inc(s.them,'minionTax',2);
    for(let i=0;i<2;i++){
     const d=[...s.them.deck];d.splice(roll(s,d.length+1),0,{...raw(s,'CAP_400t2t'),entityId:-(++s.nextToken)});s.them.deck=d;
    }break;
   case 'ETC_417':s.deck=s.deck.map(d=>d.CARDTYPE==='MINION'?{...d,ATK:(d.ATK??0)+d.COST,HEALTH:d.HEALTH+d.COST}:d);break;
   case 'BOT_042':{
    const equip=f=>{const h=hero(f,'me');h.atk=h.atk-(f.weapon?.atk??0)+2;f.weapon={id:-(++f.nextToken),atk:2,durability:3,name:'Weapon',text:''};ga(f,'me',6);enableHero(f,h)};
    equip(s);reverse(s,equip);break;
   }
  }
 }
 function after(s0,s,c,m){
  const k=id(c),paid=costOf(s0,c),b=s.me.find(x=>x.id===m.id),t=[...s.me,...s.opp].find(x=>x.id===m.targetId);
  if(c.type==='WEAPON'){
   s.weaponCut=0;
   if(k==='GDB_726')inc(s,'librams');
   if(s0.weapon?.cardId==='GDB_726')inc(s,'librams');
  }
  if(c.type==='MINION'){
   switch(k){
    case 'CS3_008':inc(s,'weaponCut');break;
    case 'BAR_873':drawPick(s,1,d=>d.CARDTYPE==='SPELL'&&d.school==='HOLY');break;
    case 'ETC_418':drawPick(s,1,d=>d.CARDTYPE==='WEAPON');break;
    case 'BT_020':inc(s,'librams');break;
    case 'GDB_728':drawPick(s,1,libram);break;
    case 'KAR_114':{
     const r=pick(s,s.deck.filter(x=>x.CARDTYPE==='MINION'));if(r)summon(s,{...r,ATK:1,HEALTH:1});break;
    }
    case 'SW_433t3':{
     const d=[...s.deck];d.splice(roll(s,d.length+1),0,{...raw(s,'SW_433t3a'),entityId:-(++s.nextToken)});s.deck=d;break;
    }
    case 'DMF_519':if(s.turnPlays)damage(s,t,s.turnPlays);break;
    case 'BE_721':pull(s,1);break;
    case 'BE_557':ga(s,'me',20);s.setesh=2;break;
    case 'JAIL_504':offer(s,'wildAya',['JAIL_504t','JAIL_504t2','JAIL_504t3']);break;
   }
  }
  if(c.type==='SPELL'){
   inc(s,'rogueSpells');
   if(k!=='EX1_145')s.nextPrep=0;
   const twin=paid<=2&&s0.me.some(x=>active(x,'VAC_507'))&&spells.has(k)&&!s.choice;
   if(t&&active(t,'TID_098'))pull(s,1);
   if(twin){
    spell(s,c,m.targetId,paid);
    if(t&&active(t,'TID_098'))pull(s,1);
   }
   for(const x of s.me)if(active(x,'GDB_728')&&!x.researched){x.researched=true;drawPick(s,1,libram)}
   for(let i=0;i<s.hand.length;i++){
    const held=s.hand[i];
    if((id(held)==='RLK_567'||held.demise)&&s0.hand.some(y=>y.id===held.id)){
     s.hand[i]={...handCard({...c.raw,entityId:held.id},true),demise:true};
    }
   }
  }
  if(c.follow)ghost(s);
  if(s.game.cards[k]?.cardClass==='PALADIN')inc(s,'paladinPlays');
  if(s.game.cards[k]?.mechanics?.includes('COMBO'))inc(s,'comboCount');
  inc(s,'turnPlays');
  if(s.mapOffer?.id===c.id){
   const options=s.mapOffer.rest.filter(key=>s.deck.some(x=>x.entityId===key));s.mapOffer=null;
   if(options.length&&!s.choice)offer(s,'wildTake',options);
  }
  if(s.questStep&&k!=='SW_433'){
   const needs=[[2,3,4],[5,6],[7,8]][s.questStep-1];
   if(needs.includes(paid)&&!s.questPaid.includes(paid))s.questPaid=[...s.questPaid,paid];
   if(s.questPaid.length===needs.length){
    s.questPaid=[];s.questStep++;
    if(s.questStep===4){s.questStep=0;add(s,raw(s,'SW_433t3'))}
    else if(s.choice)s.questPending=true;
    else choice(s,'wildTake',s.deck);
   }
  }
 }
 function titanMoves(s,b,out){
  if(!active(b,'TTN_429')||b.titanUsed?.length===3)return false;
  if(!b.titanSpent){
   if(!b.titanUsed?.includes(1)&&room(s)>0)
    for(const x of [...s.me,...s.opp])if(alive(x)&&!x.immune&&!s.game.cards[x.cardId]?.mechanics?.includes('TITAN')&&!(x.side==='opp'&&x.stealth))out.push({kind:'use',id:b.id,targetId:x.id,ability:1});
   if(!b.titanUsed?.includes(2))for(const x of s.opp.filter(alive))if(!x.stealth&&!x.immune)out.push({kind:'use',id:b.id,targetId:x.id,ability:2});
   if(!b.titanUsed?.includes(3)&&room(s)>0)out.push({kind:'use',id:b.id,ability:3});
  }
  return true;
 }
 function titan(s,m){
  const b=s.me.find(x=>x.id===m.id),t=[...s.me,...s.opp].find(x=>x.id===m.targetId);
  b.titanSpent=true;b.titanUsed=[...(b.titanUsed??[]),m.ability];b.canAttack=false;
  if(m.ability===1&&t)summon(s,{...cardOf(s,t),ATK:t.atk+2,HEALTH:t.maxHp+2});
  if(m.ability===2){
   s.opp=s.opp.filter(x=>x!==t);
   const options=s.opp.filter(x=>alive(x)&&!x.stealth&&!x.immune).map(x=>x.id);
   if(options.length){offer(s,'wildErase',options);return}
  }
  if(m.ability===3){const r=pick(s,s.game.minions[6]);if(r)summon(s,{...r,TAUNT:1,LIFESTEAL:1})}
  discoverLegend(s);
 }
 function discoverLegend(s){
  const pool=s.game.allMinions.filter(r=>r.legendary&&modelOf(s,handCard(r,true)));
  if(pool.length)offer(s,'wildLegend',sample(s,pool,3).map(r=>r.cardId));
 }
 function start(s){
  s.drawnNow=0;s.turnPlays=0;s.comboCount=0;
  for(const b of s.me){b.titanSpent=false;if(b.adaptStealth){b.stealth=false;b.adaptStealth=false}}
  if(s.setesh&&!--s.setesh){
   const h=hero(s,'me'),n=h.armor;h.armor=0;
   if(n>0)tokens(s,{n:1,name:'Golem',atk:n,hp:n,with:'taunt'});
  }
 }
 function finish(s){
  s.minionTax=0;s.nextPrep=0;s.mapOffer=null;
  if(s.everlasting&&!s.castSpellThisTurn)s.everlasting=false;
  s.hand=s.hand.filter(x=>!x.vanish).map(x=>x.follow?{...x,follow:false}:x);
  for(let i=0;i<(s.returnLibrams??0);i++)add(s,raw(s,'GDB_138'));
  s.returnLibrams=0;
 }
 function death(s,b){
  for(let i=0;i<(b.wisdom??0);i++)add(s,raw(s,'BT_025'));
  if(b.plants)tokens(s,{n:2,name:'Plant',atk:1,hp:1,with:''});
 }
 function roguePower(s){
  const h=hero(s,'me');h.atk=Math.max(0,h.atk-(s.weapon?.atk??0))+1;
  s.weapon={id:-(++s.nextToken),atk:1,durability:2,name:'Wicked Knife',text:''};enableHero(s,h);
 }
 function imp(s){reverse(s,f=>summon(f,raw(f,'CAP_400t2t')))}
 return {spell,after,settle,start,finish,death,roguePower,imp,titan,titanMoves,quest:s=>choice(s,'wildTake',s.deck)};
}
