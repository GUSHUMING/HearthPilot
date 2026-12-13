import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdirSync,existsSync,writeFileSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const decks={priest:'priest-shadow',warrior:'warrior-control',holdout:'warrior-pirate-holdout'};
export function schedule(){
  const result=[];
  for(let i=0;i<5;i++)for(const role of ['priest','warrior']){
    const other=role==='priest'?'warrior':'priest';
    for(const arm of ['B','C']){
      result.push({role,arm,target:role,seed:5100001+i*250000,n:200});
      if(i<2)result.push({role,arm,target:other,seed:7100001+i*250000,n:100});
    }
    if(i<2)result.push({role,arm:'A',target:other,seed:7100001+i*250000,n:100});
  }
  return result;
}
export function model(role,arm){
  if(role==='holdout')return '.wild-upgrade/runs/pirate-D/export.json';
  return arm==='A'?'models/selfplay/'+decks[role]+'-0.2.0.json':
    '.wild-upgrade/runs/'+role+'-'+arm+(role==='warrior'&&arm==='C'?'2':'')+'/export.json';
}
export function holdout(){
  const rows=[];
  for(const seed of [12100001,12350001])for(const role of ['priest','warrior'])
    for(const arm of ['A','B','C'])rows.push({role,arm,target:'holdout',seed,n:50});
  return rows;
}
export const name=t=>[t.role,t.arm,t.target,t.seed].join('-');
export function parameters(t){
  return [model(t.role,t.arm),model(t.target,'A'),String(t.n),String(t.seed),decks[t.role],decks[t.target],'--json'];
}
if(import.meta.url===pathToFileURL(process.argv[1]??'').href){
  const [source,out,mode='all',jobs='2']=process.argv.slice(2);
  if(!source||!out||!['early','late','all','holdout'].includes(mode)||!Number.isInteger(+jobs)||+jobs<1)throw Error('usage: node scripts/wild-matrix.mjs <sim-root> <output> [early|late|all|holdout] [jobs]');
  mkdirSync(out,{recursive:true});
  const run=promisify(execFile),cli=join(source,'src','selfplay-match.mjs');
  const version=(await run(process.execPath,[join(source,'src','sim-version.mjs')])).stdout.trim();
  const queue=mode==='holdout'?holdout():schedule().filter(t=>mode==='all'||mode===(t.role==='warrior'&&t.arm==='C'?'late':'early'));
  if(mode==='holdout')queue.sort((a,b)=>Number(!existsSync(model(a.role,a.arm)))-Number(!existsSync(model(b.role,b.arm))));
  const sha=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
  async function worker(){
    while(queue.length){
      const t=queue.shift(),args=parameters(t),file=join(out,name(t)+'.json');
      if(!existsSync(args[0])&&mode==='holdout'&&t.role==='warrior'&&t.arm==='C'){
        console.warn('Pending export:',name(t));
        process.exitCode=2;
        continue;
      }
      const hash=args.slice(0,2).map(sha);
      if(existsSync(file)){
        const old=JSON.parse(readFileSync(file));
        if(old.sim!==version||JSON.stringify(old.hash)!==JSON.stringify(hash)||JSON.stringify(old.args)!==JSON.stringify(args))throw Error('Stale '+file);
        continue;
      }
      const start=Date.now();
      const {stdout,stderr}=await run(process.execPath,[cli,...args],{windowsHide:true});
      const r=JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
      if(r.sim!==version||r.orders.length!==2||r.orders.some(o=>o.games!==t.n)||args.slice(0,2).some((p,i)=>sha(p)!==hash[i]))throw Error('inputs changed '+file);
      writeFileSync(file,JSON.stringify({...r,hash,args,stderr})+'\n',{flag:'wx'});
      console.log(name(t),Math.round((Date.now()-start)/1000)+'s',stdout.split(/\r?\n/).find(s=>s.startsWith('together:')));
    }
  }
  await Promise.all(Array.from({length:+jobs},worker));
}
