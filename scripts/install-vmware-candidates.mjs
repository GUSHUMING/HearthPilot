// Install a candidate set between batches. Never start a match or change the default driver.
import {randomUUID,createHash} from 'node:crypto';
import {copyFile,mkdir,readFile,readdir,writeFile,stat} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {dirname,join,resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {resolveGuest} from '../dashboard/server.mjs';
import {candidateModels,candidateProbe,networkPath} from '../vm/batch-driver.mjs';

const id=randomUUID(),state=resolve('.local/vmware'),exchange=join(state,'connection');
const seed=resolve('.local/sandbox/seed'),folder=join(seed,'candidates-'+id);
const models=Object.values(candidateModels);
const paths=['dashboard/public/app.css','dashboard/public/app.js','dashboard/public/index.html','vm/guest-service.mjs','vm/guest-autostart.ps1','vm/model-relay.mjs','vm/batch-driver.mjs','vm/batch-evidence.mjs','runtime/ranked-continuous.mjs',
  'scripts/model-check.mjs','data/cards.enUS.json','src/input-worker.ps1',
  'decks/warlock-discard/strategy.md','decks/warlock-discard/mulligan.json',
  'decks/warrior-pirate-rage/strategy.md','decks/warrior-pirate-rage/mulligan.json',
  'decks/warrior-pirate/strategy.md','decks/warrior-pirate/mulligan.json',
  ...Object.keys(candidateModels).map(deck=>'decks/'+deck+'/list.json'),
  ...(await readdir('src')).filter(file=>file.endsWith('.mjs')).map(file=>'src/'+file),
  ...models.map(networkPath)];
async function idle({reloading=false}={}){
  const {guest,review}=await (await fetch('http://127.0.0.1:17843/api/overview',{signal:AbortSignal.timeout(15000)})).json();
  // The registration file can be visible before the dashboard reconnects.
  if(reloading&&!guest.isolated&&!guest.running&&!review?.running)return null;
  if(!guest.isolated||guest.label!=='炉石虚拟机'||guest.running||review?.running)
    throw Error('请等待虚拟机连接且批次与复盘结束。');
  return guest;
}
await idle();
await mkdir(folder);
for(const path of paths){
  const to=join(folder,path);
  await mkdir(dirname(to),{recursive:true});
  await copyFile(path,to);
}
{
  // Link the staged relay against the staged model client before replacing a running guest service.
  await import(pathToFileURL(join(folder,'vm/model-relay.mjs')));
  await import(pathToFileURL(join(folder,'vm/batch-driver.mjs')));
  const valid=candidateProbe(folder);
  for(const profile of Object.keys(candidateModels)){
    if(!await valid(profile))throw Error('牌表或权重不符 '+candidateModels[profile]);
  }
}
const hashes=new Map();
for(const model of models){
  hashes.set(model,createHash('sha256').update(await readFile(join(folder,networkPath(model)))).digest('hex'));
}
await idle();
const guest=await resolveGuest({LUSHI_VMWARE_STATE:state});
if(!guest)throw Error('VMware 虚拟机未连接');
for(const part of ['vm/install-guest-file.ps1','vm/launch-game.ps1']){
  const to=join(seed,part);
  if(!(await readFile(to)).equals(await readFile(part)))await copyFile(part,to);
}
const receipt=join(exchange,'launch-'+id+'.json'),marker=join(exchange,'guest.json');
const before=(await stat(marker)).mtimeMs;
await writeFile(receipt,JSON.stringify({installCandidates:id}),{flag:'wx'});
console.log('策略网络安装请求',id);
await guest('/launch-game',{request:id});
const until=Date.now()+180000;
let loaded=false;
while(Date.now()<until){
  await wait(1000);
  const ack=await readFile(receipt,'utf8').then(JSON.parse).catch(()=>null);
  if(!ack?.state||ack.state==='installing')continue;
  if(ack.state!=='candidates_staged')throw Error(ack.message||'虚拟机未完成安装');
  for(const [model,hash] of hashes){
    if(ack.networks?.[model]!==hash)throw Error('虚拟机里的模型权重不一致 '+model);
  }
  if((await stat(marker).catch(()=>null))?.mtimeMs>before){
    const status=await idle({reloading:true});
    if(!status)continue;
    if(status.retiredBinding||!Object.entries(candidateModels).every(([k,v])=>status.candidateNetworks?.[k]===v))
      throw Error('控制台或虚拟机仍在使用旧版模型列表，请刷新服务。');
    loaded=true;
    break;
  }
}
if(!loaded)throw Error('尚未确认虚拟机已完成安装并重新加载服务，请检查控制台。');
console.log('两端策略网络已核实',candidateModels);
