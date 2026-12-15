// Turn one Jev action into mouse gestures. plan() is pure so it can be tested without a game.
import * as X from './layout.mjs';
import {mulliganCards} from './power.mjs';
import {roles} from './describe.mjs';
import {adjacentSlot} from './sim.mjs';

const CARD=(state,id)=>[...(state.me.hand??[]),...(state.me.board??[]),...(state.opponent.board??[]),...(state.choice?.entities??[])].find(c=>c.entityId===id);

export function plan(box,state,action){
  const steps=[];
  const push=(p,what)=>steps.push({x:p.x,y:p.y,what});

  if(action.type==='MULLIGAN'){
    const cards=mulliganCards(state.choice?.entities);
    for(const id of action.replace){
      const i=cards.findIndex(c=>c.entityId===id);
      if(i<0)throw Error(`Mulligan card ${id} is not in the choice`);
      push(X.mulligan(box,i,cards.length),`toss ${CARD(state,id)?.name??id}`);
    }
    push(X.mulliganConfirm(box),'confirm mulligan');
    return steps;
  }
  if(action.type==='CHOICE'){
    push(X.locate(box,state,action.entityId),`pick ${CARD(state,action.entityId)?.name??action.entityId}`);
    return steps;
  }
  if(action.type==='END_TURN'){
    push(X.endTurn(box),'end turn');
    return steps;
  }

  const src=X.locate(box,state,action.entityId);
  const card=CARD(state,action.entityId);
  push(src,`select ${card?.name??action.entityId}`);

  if(action.type==='TRADE'){
    if(src.where!=='hand'||card?.cardId!=='WW_331t'||action.targetId!=null||
       !(state.me.mana>=1&&state.me.deckCount>0))throw Error('Invalid Snake Oil trade');
    push(X.ownDeck(box),'trade into deck');
    return steps;
  }
  if(src.where==='hand'){
    if(card?.cardId==='WW_331t'&&action.targetId==null)throw Error('Snake Oil cast needs a target');
    if(['MINION','LOCATION'].includes(card?.CARDTYPE)){
      const n=(state.me.board??[]).filter(c=>['MINION','LOCATION'].includes(c.CARDTYPE)).length;
      // Rightmost, except a minion that buffs both neighbours (Vaultkeeper) goes in the middle of the minions.
      const minions=(state.me.board??[]).filter(c=>c.CARDTYPE==='MINION').length;
      const mid=card.CARDTYPE==='MINION'?adjacentSlot(card.text,minions):minions;
      const slot=mid<minions?mid:n;
      push(X.dropSlot(box,slot,n),`drop into slot ${slot+1}`);
    }else if(action.chooseSide!=null){
      if(card?.cardId!=='EDR_570'||![0,1].includes(action.chooseSide))throw Error('unknown choose-one action');
      push(X.board(box,0,1,'me'),'play onto the board');
      push(X.discover(box,action.chooseSide,2),'choose branch '+(action.chooseSide+1));
    }else if(action.targetId==null){
      push(X.board(box,0,1,'me'),'play onto the board');
    }
  }
  // "target" meant both "attack this" and "discard this" and read as the latter never. Twice it
  // made a discard of a 6-cost card look like an attempt to hard-cast one on four mana. A target
  // still sitting in our own hand is not something you attack.
  if(action.targetId!=null){
    const inHand=(state.me.hand??[]).some(c=>c.entityId===action.targetId);
    const t=CARD(state,action.targetId)?.name??action.targetId;
    const verb=!inHand?'target':roles(card).includes('discard outlet')?'discard':'choose from hand';
    // A card played from hand has left it by the time its Battlecry picks a hand card, and the
    // fan closes up around the gap: locate the target in the hand as it is then, not as it was.
    const after=inHand&&src.where==='hand'
      ?{...state,me:{...state.me,hand:state.me.hand.filter(c=>c.entityId!==action.entityId)}}:state;
    push(X.locate(box,after,action.targetId),`${verb} ${t}`);
    // A minion or hero attacking: run() flings this pair as one gesture instead of two clicks.
    if(verb==='target'&&['board','hero'].includes(src.where))steps[0].attack=true;
  }
  return steps;
}

// Playing a card from hand is the one gesture two clicks do not reliably perform: the client
// wants the card carried onto the board. Two live games lost every hand->board play this way
// while every single-click action (hero power, mulligan confirm, Discover) landed, so the drop
// is dragged instead.
const isDrop=s=>/^(drop into slot|play onto the board|trade into deck)/.test(s.what);
// The returned gestures carry the worker's trace of what Windows actually did, so a gesture
// that changed nothing can be told apart from one that was never injected. Nothing depends on
// the return value except the dead-gesture log.
// 2026-09-30, user: players click-hover-drag-hover only when unsure; an attack is flung. The
// hover-click pair was also half of our metronomic 2.7s between attacks. JEV_FLING=0 restores
// the two clicks, should flings turn out to die (gestures.jsonl, kind 'fling').
const FLING=process.env.JEV_FLING!=='0';
const pause=()=>180+Math.random()*240;
// VMware actions must have room for every possible pointer offset, including
// the drop target. Never move a window while a game is active.
export async function checkGestureArea(win,steps,frame){
  const area=await win.rankedArea();
  if(!area.focused||area.width!==frame?.client?.width||area.height!==frame?.client?.height)
    throw Error('ranked_workarea_frame_changed');
  const points=steps.flatMap(({x,y})=>[Math.round(x),Math.round(y)]);
  if(!points.length)return;
  const {blocked}=await win.rankedHits(area,points,3);
  if(blocked!==-1)throw Error('ranked_workarea_blocked_'+blocked);
}

export async function run(steps,win,{gap=pause,dry=false,beforeStep,frame}={}){
  if(!dry&&process.env.LUSHI_GUEST_KIND==='vmware'&&process.env.LUSHI_EXCHANGE&&frame&&steps.length)
    await checkGestureArea(win,steps,frame);
  const done=[],gestures=[];
  for(let i=0;i<steps.length;i++){
    if(beforeStep)await beforeStep(steps[i]);
    let s=steps[i],nxt=steps[i+1];
    if(frame){
      const current=await box(win);
      if(current.x!==frame.x||current.y!==frame.y||current.w!==frame.w||current.h!==frame.h){
        const project=p=>({...p,x:current.x+(p.x-frame.x)*current.w/frame.w,
          y:current.y+(p.y-frame.y)*current.h/frame.h});
        s=project(s);
        if(nxt)nxt=project(nxt);
      }
    }
    if(nxt&&s.attack&&FLING){
      if(dry){await win.move(s.x,s.y);await win.move(nxt.x,nxt.y)}
      else gestures.push({what:[s.what,nxt.what],...(await win.fling(s.x,s.y,nxt.x,nxt.y)).trace??{}});
      done.push(s,nxt);i++;
    }else if(nxt&&isDrop(nxt)){
      if(dry){await win.move(s.x,s.y);await win.move(nxt.x,nxt.y)}
      else gestures.push({what:[s.what,nxt.what],...(await win.drag(s.x,s.y,nxt.x,nxt.y)).trace??{}});
      done.push(s,nxt);i++;
    }else{
      if(dry)await win.move(s.x,s.y);
      else gestures.push({what:[s.what],...(await win.click(s.x,s.y)).trace??{}});
      done.push(s);
    }
    if(i+1<steps.length)await new Promise(r=>setTimeout(r,typeof gap==='function'?gap():gap));
  }
  return {steps:done,gestures};
}

export async function box(win){
  const g=await win.geometry();
  const measure=process.env.JEV_REQUIRE_16_9==='1'?X.rankedContentBox:X.contentBox;
  return {...measure(g.width,g.height),client:{width:g.width,height:g.height,focused:g.focused}};
}

// The worker raises this error before mouse-down. A partially executed action
// (especially a mulligan) must never be replayed after the window changes.
export async function waitForInputRetry(error,{actionType,startedGestures,attempt,sandbox,vmware,steps,frame},win,wait){
  if(vmware){
    const preflight=error.message.startsWith('ranked_workarea_')&&startedGestures===0;
    const beforeDown=error.message.startsWith('input_target_not_hearthstone')&&startedGestures===1;
    if((!preflight&&!beforeDown)||actionType==='MULLIGAN'||attempt>=3||!steps?.length)return false;
    // Only observe the intended hit areas. The caller must re-read the board
    // and make a new decision before any further input.
    let clear=0;
    for(let i=0;i<8;i++){
      await wait(500);
      try{await checkGestureArea(win,steps,frame);if(++clear===2)return true}
      catch{clear=0}
    }
    return false;
  }
  if(!error.message.startsWith('input_target_not_hearthstone')||actionType==='MULLIGAN'||startedGestures!==1)return false;
  if(attempt<3){await wait(2000);return true}
  const match=/foreground=(-?\d+) cursor=(-?\d+) game=(-?\d+)/.exec(error.message);
  if(attempt!==3||!sandbox||!match||match[1]===match[3]||match[2]!==match[3])return false;
  // A notification can own the guest foreground while the pointer is still
  // over the game. Wait without sending input, then let the loop read a new state.
  for(let i=0;i<12;i++){
    await wait(1000);
    const g=await win.focus();
    if(String(g.handle)!==match[3])return false;
    if(g.focused)return true;
  }
  return false;
}
