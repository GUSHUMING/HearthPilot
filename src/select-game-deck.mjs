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
export function selectedDeckMatches(menu,binding){
  return menu?.ready&&maskMatch(menu.mode,binding.mode)>.90&&maskMatch(menu.title,binding.title)>.91;
}
export async function selectGameDeck(deck,{read,click,stopping=async()=>false,wait=delay}){
  const ref=deck.binding;
  if(!ref)throw Error('游戏套牌缺少画面绑定');
  async function observe(){
    if(await stopping())throw Error('已请求停止选择套牌');
    const menu=await read();
    if(!menu.ready||maskMatch(menu.mode,ref.mode)<=.90)throw Error('请回到已绑定的狂野天梯套牌选择页。');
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
  async function checkPage(){
    const matches=menu.tiles.map((tile,slot)=>({slot,score:maskMatch(tile,ref.tile)}))
      .filter(m=>m.score>.82).sort((a,b)=>b.score-a.score);
    for(const {slot,score} of matches){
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
  throw Error('天梯页未能确认套牌 '+deck.name+'（'+deck.id+'），已停止匹配。');
}
