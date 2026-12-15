import {rankedContentBox,handGrab,mulligan,mulliganConfirm,hero,heroPower,endTurn,ownDeck} from './layout.mjs';

const radius=3;
const validRect=r=>r&&[r.left,r.top,r.right,r.bottom].every(Number.isSafeInteger)&&r.left<r.right&&r.top<r.bottom;
const contains=(outer,r)=>r.left>=outer.left&&r.top>=outer.top&&r.right<=outer.right&&r.bottom<=outer.bottom;
const fail=reason=>{throw Error('ranked_workarea_'+reason)};

function validate(area){
  const {originX,originY,width,height,work,frame,handle,monitor,dpi}=area;
  if(!validRect(work)||!validRect(frame)||!handle||!monitor||!(dpi>0)||
     ![originX,originY,width,height].every(Number.isSafeInteger)||
     !contains(frame,{left:originX,top:originY,right:originX+width,bottom:originY+height}))
    fail('bad_geometry');
  rankedContentBox(width,height);
}

function targets({width,height}){
  const box=rankedContentBox(width,height),points=[];
  for(let n=1;n<=10;n++)for(let i=0;i<n;i++)points.push(handGrab(box,i,n));
  points.push(endTurn(box),hero(box),hero(box,'you'),heroPower(box),mulliganConfirm(box),ownDeck(box));
  for(const n of [3,4])for(let i=0;i<n;i++)points.push(mulligan(box,i,n));
  // Play, bottom result caption, both page controls and the nine deck tiles.
  points.push({x:1867*width/2560,y:1174*height/1440},{x:width/2,y:1354*height/1440});
  for(const x of [132,526])points.push({x:x*width/900,y:245*height/506});
  for(const y of [129,234,339])for(const x of [226,339,452])points.push({x:x*width/900,y:y*height/506});
  return points.flatMap(({x,y})=>[Math.round(x),Math.round(y)]);
}

// The caller supplies allowMove only on an idle, verified, pre-queue path.
// The native worker checks menu, window identity and geometry again at move time.
export async function ensureRankedWorkarea(win,{allowMove=false}={}){
  try{
    const before=await win.rankedArea();
    validate(before);
    const {frame,work}=before;
    const moved=!contains(work,frame);
    let after=before;
    if(moved){
      if(allowMove!==true)fail('outside');
      const dx=work.right-work.left-(frame.right-frame.left);
      const dy=work.bottom-work.top-(frame.bottom-frame.top);
      if(dx<0||dy<0)fail('too_small');
      if(!(await win.rankedMenu()).ready)fail('requires_menu');
      after=await win.fitRanked(before,work.left+Math.floor(dx/2),work.top+Math.floor(dy/2));
      validate(after);
      for(const field of ['handle','monitor','dpi','width','height'])
        if(before[field]!==after[field])fail('changed_'+field);
      if(!contains(after.work,after.frame))fail('move_failed');
    }
    const xy=targets(after);
    for(let i=0;i<xy.length;i+=2){
      if(xy[i]-radius<0||xy[i+1]-radius<0||xy[i]+radius>=after.width||xy[i+1]+radius>=after.height)
        fail('outside_client_'+i/2);
    }
    const {blocked}=await win.rankedHits(after,xy,radius);
    if(blocked!==-1)fail('occluded_'+blocked);
    return {moved,before,after,checked:xy.length/2,handSlots:55,pixels:xy.length/2*(2*radius+1)**2};
  }catch(e){
    if(e.message?.startsWith('ranked_workarea_'))throw e;
    fail(e.message??'unknown');
  }
}
