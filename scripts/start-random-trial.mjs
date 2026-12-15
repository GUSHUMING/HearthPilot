// Switch an already idle VMware guest for one supervised batch, preserving the
// previous deadline. Use --priest-only=<native ID> for a fixed E389 trial.
import {randomUUID,createHash} from 'node:crypto';
import {watch} from 'node:fs';
import {readFile,writeFile,mkdir,copyFile,unlink} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {resolveGuest} from '../dashboard/server.mjs';
import {checkRandomTrial,networkPath,randomTrialModels} from '../vm/batch-driver.mjs';

const previous=process.argv[2];
const args=process.argv.slice(3).filter(a=>a!=='--check-only');
if(args.length>1||args.length&&!/^--priest-only=\d+$/.test(args[0]))throw Error('请使用 --priest-only=暗牧套牌ID。');
const priestId=args[0]?.split('=')[1];
const selection=priestId??'random';
if(!priestId)throw Error('请使用 --priest-only=暗牧套牌ID。');
const profiles=['priest-shadow'];
const models=Object.fromEntries(profiles.map(p=>[p,randomTrialModels[p]]));
const absolute=/^--until=(\d{13})$/.exec(previous);
if(absolute&&!priestId)throw Error('定时试跑需要指定暗牧套牌。');
if(!absolute&&!/^ranked-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/.test(previous))throw Error('请指定已停止的批次编号。');
const state=resolve('.local/vmware'),exchange=join(state,'connection'),seed=resolve('.local/sandbox/seed');
const read=async file=>JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/,''));
const old=absolute?null:await read(join(exchange,'batches',previous,'status.json'));
const deadline=absolute?Number(absolute[1]):Date.parse(old.deadline);
if((!absolute&&(old?.tag!==previous||old?.phase!=='stopped'))||!Number.isSafeInteger(deadline)||deadline<=Date.now())throw Error('原批次未收尾或截止时间已过。');
const base='http://127.0.0.1:17843';
async function idle(verified){
  const {guest:g,token}=await (await fetch(base+'/api/overview',{signal:AbortSignal.timeout(20000)})).json();
  if(!g.isolated||g.label!=='炉石虚拟机'||g.running||!g.ready||g.decisionDriverVersion!==2||
    !profiles.every(p=>g.decks?.some(d=>d.available&&d.profile===p&&(!priestId||d.id===priestId))))
    throw Error(g.reason||'请确认 VMware 虚拟机空闲且所需套牌均已登记。');
  if(verified&&!profiles.every((profile,i)=>
    g.decks.some(d=>d.available&&d.profile===profile&&d.id===verified[i]&&(!priestId||d.id===priestId))))
    throw Error('虚拟机中选中的套牌与登记的套牌 ID 不一致。');
  return token;
}
await idle();
await checkRandomTrial(priestId);
const guest=await resolveGuest({LUSHI_VMWARE_STATE:state});
if(!guest)throw Error('VMware 虚拟机未连接。');
const id=randomUUID(),folder=join(seed,'trial-'+id);
const files=[...Object.values(models).map(networkPath),'vm/batch-driver.mjs','runtime/ranked-continuous.mjs',
  'vm/batch-evidence.mjs','src/select-game-deck.mjs','src/game-decks.mjs','src/sandbox-recovery.mjs','src/reconnect.mjs','src/await-game.mjs','vm/check-trial-decks.mjs',
  'src/ranked-workarea.mjs','src/ranked-settlement.mjs','src/input-worker.ps1','src/win.mjs','src/loop.mjs','src/execute.mjs','src/layout.mjs'];
const hashes={};
await mkdir(folder);
for(const part of files){
  const dest=join(folder,part);
  await mkdir(join(dest,'..'),{recursive:true});
  await copyFile(part,dest);
  hashes[part]=createHash('sha256').update(await readFile(dest)).digest('hex');
}
for(const part of ['vm/install-guest-file.ps1','vm/launch-game.ps1']){
  const dest=join(seed,part);
  if(!(await readFile(dest)).equals(await readFile(part)))await copyFile(part,dest);
}
const receipt=join(exchange,'launch-'+id+'.json');
await writeFile(receipt,JSON.stringify({installRandomTrial:id,priestId}),{flag:'wx'});
console.log('trial',id);
await guest('/launch-game',{request:id});
const until=Date.now()+300000;
let installed;
while(Date.now()<until){
  installed=await read(receipt).catch(()=>null);
  if(installed?.state)break;
  await wait(750);
}
if(installed?.state!=='trial_installed')throw Error(installed?.message||'尚未确认虚拟机已完成安装。');
if(!Array.isArray(installed.networks?.verifiedDecks)||installed.networks.verifiedDecks.length!==profiles.length||new Set(installed.networks.verifiedDecks).size!==profiles.length)
  throw Error('虚拟机返回的套牌 ID 数量不符。');
if(files.some(part=>installed.networks[part]!==hashes[part]))throw Error('虚拟机文件校验失败，已停止匹配。');
if(installed.networks.handSlots!==55||!(installed.networks.checked>55))
  throw Error('虚拟机未确认全部手牌和关键按钮均可操作。');
console.log('verified',installed.networks);
const token=await idle(installed.networks.verifiedDecks);
if(process.argv.includes('--check-only'))process.exit(0);
const plan=join(exchange,'network-trial.json'),ready='trial-ready-'+id+'.json';
const requestedAt=Date.now(),hours=(deadline-requestedAt)/3600000;
if(hours<=0)throw Error('原定截止时间已过。');
await writeFile(plan,JSON.stringify({requestedAt,deadline,version:'E389',balanced:!priestId,priestId,stability:2,id}),{flag:'wx'});
// Subscribe only to the pre-queue acknowledgement. No game progress is queried.
let watcher,timer;
const ack=new Promise(ok=>{
  watcher=watch(exchange,(_,name)=>{
    if(name===ready)ok(true);
    if(name==='last-batch-summary.json')ok(false);
  });
  timer=setTimeout(()=>ok(false),300000);
});
try{
  if(absolute)console.log('submitting trial',id);
  const response=await fetch(base+'/api/start',{method:'POST',headers:{origin:base,'x-lushi-token':token,'content-type':'application/json'},
    body:JSON.stringify({deck:selection,driver:'auto',hours}),signal:AbortSignal.timeout(45000)});
  const result=await response.json();
  if(!response.ok||!result.ok)throw Error(result.error||'批次未启动。');
  console.log('start accepted',new Date(deadline).toISOString());
  const started=await ack;
  const info=await read(join(exchange,ready)).catch(e=>{if(e.code!=='ENOENT')throw e});
  if(!info){
    const progress=await read(join(exchange,'batch-progress.json')).catch(()=>null);
    if(progress?.phase==='stopped'&&progress.startedAt>=requestedAt-5000)throw Error(progress.message||progress.stopReason);
    throw Error(started?'启动回执未写完，请勿重复提交。':'未收到匹配前回执，启动状态未知，请勿重复提交。');
  }
  if(info.stability!==2||info.workarea?.handSlots!==55||!info.offline||info.selection!==selection||!profiles.includes(info.first)||info.model!==models[info.first]||info.queueUntil!==Math.min(info.deadline,deadline)||
    Math.abs(info.deadline-deadline)>35000||Object.entries(models).some(([p,m])=>
      info.networks[p]?.model!==m||info.networks[p]?.sha256!==hashes[networkPath(m)]))throw Error('启动回执不符合策略计划。');
  console.log(JSON.stringify(info));
}finally{
  watcher?.close();clearTimeout(timer);
  if((await read(plan).catch(()=>null))?.id===id)await unlink(plan);
}
