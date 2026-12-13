// Offline replay of E394. No window access or game input.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {strict as assert} from 'node:assert';
import {rankedContentBox,handGrab} from '../src/layout.mjs';
import {plan} from '../src/execute.mjs';

const frame=rankedContentBox(1366,768);
const origin={x:277,y:167};
const taskbar={left:0,top:904,right:1920,bottom:952};
function exposure(point,base){
  const x=Math.round(point.x)+base.x,y=Math.round(point.y)+base.y;
  const hit=(x,y)=>x>=taskbar.left&&x<taskbar.right&&y>=taskbar.top&&y<taskbar.bottom;
  let hits=0;
  for(let i=-3;i<=3;i++)for(let j=-3;j<=3;j++)if(hit(x+i,y+j))hits++;
  return {x,y,center:hit(x,y),hits};
}
function audit(base){
  const points=[];
  for(let n=1;n<=10;n++)for(let i=0;i<n;i++){
    points.push({n,slot:i+1,...exposure(handGrab(frame,i,n),base)});
  }
  return points;
}
const current=audit(origin),moved=audit({x:277,y:68});
const risk=current.filter(p=>p.hits);
assert.equal(current.length,55);
assert.equal(exposure({x:469,y:739},origin).center,true);
assert.equal(exposure({x:469,y:739},{x:277,y:68}).hits,0);
assert.equal(moved.filter(p=>p.hits).length,0);
console.log({cases:current.length,risk,afterMove:moved.filter(p=>p.hits).length});

// Optional paths are the closed batch archive and the separate eighth-game diagnostic.
if(process.argv.length>2){
  const [archive,diagnostic]=process.argv.slice(2);
  if(!diagnostic)throw Error('请提供归档目录和第八局诊断目录');
  let attempts=0,exposed=0;
  const unique=new Set();
  for(let i=1;i<=8;i++){
    const file=join(i===8?diagnostic:archive,'game-000'+i+'-decisions.jsonl');
    for(const line of readFileSync(file,'utf8').trim().split('\n')){
      const {state,action}=JSON.parse(line);
      if(action?.type!=='POWER'||!state.me.hand?.some(c=>c.entityId===action.entityId))continue;
      attempts++;
      const point=plan(frame,state,action)[0];
      if(!exposure(point,origin).hits)continue;
      exposed++;
      unique.add([i,state.turn,state.optionsId,action.entityId].join('/'));
    }
  }
  console.log({attempts,exposed,distinct:[...unique]});
}
