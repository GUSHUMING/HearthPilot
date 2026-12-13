// A signed-in sandbox may still have the original count-only HTTP service in memory.
// Its runner reads the accepted plan from the exchange, under the normal runner lock.
import {randomUUID} from 'node:crypto';
import {readFile,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {batchDeadline,batchLimit} from '../src/batch-limit.mjs';
import {renameWithRetry} from '../src/rename-retry.mjs';

const json=async file=>JSON.parse(await readFile(file,'utf8'));
const planFile=exchange=>join(exchange,'batch-plan.json');
const guid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export async function legacyTimer(sandbox){
  const exchange=join(sandbox,'connection');
  try{
    const id=(await readFile(join(sandbox,'instance-id.txt'),'utf8')).trim();
    const marker=await json(join(exchange,'timed-control.json'));
    return guid.test(id)&&marker.instance===id&&Number.isSafeInteger(marker.servicePid)&&marker.servicePid>0?marker:null;
  }catch{return null}
}
export async function legacyDeadline(sandbox,marker){
  try{
    const plan=await json(planFile(join(sandbox,'connection')));
    if(plan.instance===marker.instance&&plan.servicePid===marker.servicePid&&plan.hours)
      return batchDeadline(plan.hours,plan.requestedAt);
  }catch{}
  return null;
}
export async function submitLegacyBatch(sandbox,marker,limit,payload,remote){
  const file=planFile(join(sandbox,'connection')),id=randomUUID(),temp=file+'.'+id+'.tmp';
  const wireCount=limit.count??1;
  // An old runner cannot consume the preceding plan while a new request is in preflight.
  async function publish(value){
    await writeFile(temp,JSON.stringify(value));
    try{await renameWithRetry(temp,file)}
    finally{await rm(temp,{force:true})}
  }
  await publish({});
  const requestedAt=Date.now();
  const {hours,...rest}=payload;
  await remote('/start',{...rest,count:wireCount});
  await publish({...marker,...limit,id,wireCount,requestedAt});
}
export async function claimLegacyPlan(runtime,exchange,wireCount,parentPid=process.ppid,now=Date.now){
  let marker;
  try{marker=await json(join(runtime,'timed-control.json'))}catch(e){if(e.code==='ENOENT')return null;throw e}
  if(marker.servicePid!==parentPid)return null;
  const consumed=join(runtime,'last-batch-plan.txt');
  const lastId=await readFile(consumed,'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e});
  const until=Date.now()+12000;
  do{
    let plan;
    try{plan=await json(planFile(exchange))}catch(e){if(e.code!=='ENOENT')throw e}
    if(plan?.instance===marker.instance&&plan.servicePid===parentPid&&plan.wireCount===wireCount&&
        Number.isSafeInteger(plan.requestedAt)&&now()>=plan.requestedAt-5000&&now()-plan.requestedAt<=180000&&
        guid.test(plan.id)&&plan.id!==lastId&&batchLimit(plan)&&(plan.count??1)===wireCount){
      await writeFile(consumed+'.tmp',plan.id);await rename(consumed+'.tmp',consumed);
      return {count:plan.count??null,deadline:plan.hours?batchDeadline(plan.hours,plan.requestedAt):null};
    }
    await new Promise(resolve=>setTimeout(resolve,250));
  }while(Date.now()<until);
  throw Error('未收到与本批匹配的对局计划，已停止排队。');
}
