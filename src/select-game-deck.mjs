import {setTimeout as delay} from 'node:timers/promises';
const bitCount=Uint8Array.from({length:256},(_,n)=>n.toString(2).replaceAll('0','').length);
export function maskMatch(a,b){
  if(!a||!b)return 0;
  const left=Buffer.from(a,'base64'),right=Buffer.from(b,'base64');
  if(!left.length||left.length!==right.length)return 0;
  let both=0,total=0;
  for(let i=0;i<left.length;i++){both+=bitCount[left[i]&right[i]];total+=bitCount[left[i]]+bitCount[right[i]]}
  return total<16?0:2*both/total;
}
// Decks move between slots when the collection changes. At the 900x506
// capture size this can shift an 84x14 label by a few pixels. Align only the
// tile used to locate the click. Mode and selected title must still match raw.
export function tileMatch(tile,ref){
  let best=maskMatch(tile,ref);
  if(best===1||!tile||!ref)return best;
  const a=Buffer.from(tile,'base64'),b=Buffer.from(ref,'base64');
  if(a.length!==147||b.length!==147)return best;
  const pixels=[];
  let total=0;
  for(let i=0;i<a.length;i++){
    total+=bitCount[a[i]]+bitCount[b[i]];
    for(let k=0;k<8;k++)if(a[i]&(1<<k))pixels.push(i*8+k);
  }
  if(total<16||2*Math.min(pixels.length,total-pixels.length)<=.42*total)return best;
  for(let dy=-2;dy<=2;dy++)for(let dx=-3;dx<=3;dx++){
    if(!dy&&!dx)continue;
    let both=0;
    for(const p of pixels){
      const x=p%84+dx,j=p+dy*84+dx;
      if(x>=0&&x<84&&j>=0&&j<1176&&(b[j>>3]&(1<<(j&7))))both++;
    }
    best=Math.max(best,2*both/total);
  }
  return best;
}
export function selectedDeckMatches(menu,binding){
  return menu?.ready&&maskMatch(menu.mode,binding.mode)>.90&&maskMatch(menu.title,binding.title)>.91;
}
export async function selectGameDeck(deck,{read,click,stopping=async()=>false,wait=delay,rescan=false}){
  const ref=deck.binding;
  if(!ref)throw Error('游戏套牌缺少画面绑定');
  async function observe(){
    if(await stopping())throw Error('已请求停止选择套牌');
    const menu=await read();
    if(!menu.ready||menu.reconnectAvailable||maskMatch(menu.mode,ref.mode)<=.90)throw Error('请回到已绑定的狂野天梯套牌选择页。');
    return menu;
  }
  async function tap(x,y){
    if(await stopping())throw Error('已请求停止选择套牌');
    await click(x,y);await wait(450);
    let next=await observe();
    // A slow client renders the tile highlight before the new title. Wait
    // without another click, and still require the same mode and title.
    if(x!==132&&x!==526){
      for(let i=0;i<4&&!selectedDeckMatches(next,ref);i++){
        await wait(300);next=await observe();
      }
    }
    return next;
  }
  let menu=await observe();
  if(selectedDeckMatches(menu,ref))return menu;
  const seen=new Set();
  let best=0;
  async function checkPage(){
    // An unselected tile can be much dimmer than its registered highlight.
    // On the second pass try nearby candidates, never relaxing title or mode.
    const scores=menu.tiles.map((tile,slot)=>({slot,score:tileMatch(tile,ref.tile)}));
    best=Math.max(best,...scores.map(m=>m.score));
    const matches=scores.filter(m=>m.score>(rescan ? .42 : .82)).sort((a,b)=>b.score-a.score).slice(0,3);
    for(const {slot,score} of matches){
      if(slot===menu.selectedSlot)continue;
      const before=menu,x=[226,339,452][slot%3],y=[129,234,339][Math.floor(slot/3)];
      menu=await tap(x,y);
      if(selectedDeckMatches(menu,ref))return menu;
      // Animated labels change a few pixels every frame. Do not keep paging
      // when the same tile was present but the actual selection never moved.
      if(score>.95&&Number.isInteger(before.selectedSlot)&&before.selectedSlot!==slot){
        const unchanged=m=>m.selectedSlot===before.selectedSlot&&maskMatch(m.title,before.title)>.95&&
          maskMatch(m.tiles?.[slot],ref.tile)>.95;
        if(unchanged(menu)){
          menu=await tap(x,y);
          if(selectedDeckMatches(menu,ref))return menu;
          if(unchanged(menu))throw Object.assign(Error('天梯页未能确认套牌 '+deck.name+'，点击后选中项未变化。'),
            {code:'DECK_TILE_STUCK',stillStuck:m=>m?.ready&&maskMatch(m.mode,ref.mode)>.90&&unchanged(m)});
        }
      }
    }
  }
  for(const direction of [1,-1]){
    for(let page=0;page<4;page++){
      const before=menu.tiles.join('/');
      if(!seen.has(before)){seen.add(before);const selected=await checkPage();if(selected)return selected}
      menu=await tap(direction===1?526:132,245);
      if(menu.tiles.join('/')===before)break;
    }
  }
  throw Object.assign(Error('天梯页未能确认套牌 '+deck.name+'（'+deck.id+'），最高卡槽相似度 '+best.toFixed(3)+'。'),
    {code:'DECK_NOT_CONFIRMED',best});
}

export const deckMiss=error=>['DECK_NOT_CONFIRMED','DECK_TILE_STUCK'].includes(error?.code);

// Only called before any Play click. A missing image is recoverable, a
// changed scene/queue, failed input or mismatched receipt never is.
export async function recoverDeckSelection(first,error,{state,scan,safe,restart,alternatives,save,note}){
  const ordinal=state.currentGame;
  const permitted=async()=>!state.queuePending&&!state.trackedGame&&!state.pendingSettlement&&await safe();
  if(!deckMiss(error)||!await permitted())throw error;
  async function retry(deck){
    if(!await permitted())throw error;
    try{await scan(deck);return true}
    catch(e){if(!deckMiss(e))throw e;error=e;await note(e.message);return false}
  }
  await note(error.message+' 正在重新扫描套牌页。');
  if(await retry(first))return first;
  if(state.deckRestartFor!==ordinal){
    if(!await permitted())throw error;
    state.deckRestartFor=ordinal;
    await save();
    if(!await permitted()||!await restart())throw error;
    if(await retry(first))return first;
  }
  if(state.deckSelection!=='random'||state.randomTrial||!await permitted())throw error;
  const skipped=new Set(state.skippedDecks??[]);
  skipped.add(first.id);
  for(const deck of await alternatives()){
    if(!deck.binding||skipped.has(deck.id))continue;
    if(!await permitted())throw error;
    state.skippedDecks=[...skipped];
    state.plannedDeck={ordinal,id:deck.id};
    await save();
    await note('本批跳过未能核验的套牌，正在核验 '+deck.name+'。');
    if(await retry(deck))return deck;
    skipped.add(deck.id);
  }
  throw error;
}
