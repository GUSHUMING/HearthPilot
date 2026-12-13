// Offline positions only: no game process, screenshots or mouse operations.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {prepare,askJev,resolve} from '../src/choose.mjs';
import {constrainActions} from '../src/policy.mjs';
import {deckFor} from '../src/deck.mjs';

const arg=name=>process.argv.find(a=>a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const count=Number(arg('count')??5);
if(!Number.isInteger(count)||count<1||count>100)throw Error('--count must be 1..100');
const positions=JSON.parse(await readFile(new URL('../eval/positions.json',import.meta.url),'utf8'));
const labels=JSON.parse(await readFile(new URL('../eval/labels.json',import.meta.url),'utf8'));
const rows=[];
for(const pos of positions){
  if(rows.length>=count)break;
  const label=labels[pos.id];if(!label||label.skip||!label.best?.length)continue;
  const raw=pos.options.map(({label,description,...a})=>a);
  const trace={},actions=constrainActions(pos.state,raw,{trace});
  const p=prepare(pos.state,actions,{admission:trace.admission});
  if(p.forced||p.lethal||!p.crit||Object.keys(p.crit).length<2)continue;
  try{
    const result=await askJev(pos.state,p,deckFor(pos.state).strategy);
    const pick=result.answers.move.choice;
    // Plan labels refer to the engine-resolved first action, not the synthetic PLAN ID.
    const resolved=resolve(p,pick).action.id;
    rows.push({id:pos.id,pick,action:resolved,valid:true,latencyMs:result.latencyMs,usage:result.usage,
      labelled:label.best.includes(resolved)?'best':label.ok?.includes(resolved)?'acceptable':'other'});
    console.log(`${pos.id}: ${result.latencyMs}ms, ${rows.at(-1).labelled}, ${Object.keys(p.crit).length} candidates`);
  }catch(e){rows.push({id:pos.id,valid:false,error:e.message});console.log(`${pos.id}: failed (${e.message})`)}
}
const valid=rows.filter(r=>r.valid),times=valid.map(r=>r.latencyMs).sort((a,b)=>a-b);
const report={at:new Date().toISOString(),kind:'offline-labelled-positions',requested:count,attempted:rows.length,valid:valid.length,
  best:valid.filter(r=>r.labelled==='best').length,acceptable:valid.filter(r=>r.labelled==='acceptable').length,
  medianMs:times.length?times[Math.floor(times.length/2)]:null,maxMs:times.at(-1)??null,
  limitation:'Small historical regression sample using the live prepare/askJev/resolve pipeline; not a win-rate measurement.',rows};
await mkdir(new URL('../runtime/',import.meta.url),{recursive:true});
await writeFile(new URL('../runtime/model-benchmark.json',import.meta.url),JSON.stringify(report,null,2));
console.log(JSON.stringify({...report,rows:undefined},null,2));
if(rows.length<count||valid.length!==rows.length)process.exitCode=1;
