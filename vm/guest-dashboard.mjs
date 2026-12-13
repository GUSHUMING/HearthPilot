// A loopback-only UI for the persistent VMware desktop. The existing guest
// service owns the runner, game input, and host language-model relay.
import {randomUUID} from 'node:crypto';
import {readFile,writeFile,unlink} from 'node:fs/promises';
import {networkInterfaces} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createDashboard,sharedGuest} from '../dashboard/server.mjs';
import {mirrorClient} from '../dashboard/mirror.mjs';

export function localAddress(address,interfaces=networkInterfaces()){
  return Object.values(interfaces).some(entries=>entries?.some(entry=>
    entry.family==='IPv4'&&!entry.internal&&entry.address===address));
}

export function guestDesktop({exchange,tokenFile,runtime,resolveService,acceleration}){
  let discovery;
  async function connect(){
    if(resolveService)return resolveService();
    // VMware Tools can mount shares late. Keep the local UI responsive and
    // let overlapping requests share a single pending filesystem operation.
    discovery??=sharedGuest(exchange,tokenFile,localAddress).finally(()=>{discovery=null});
    let timer;
    try{
      const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),2000)});
      return await Promise.race([discovery,timeout]);
    }finally{
      clearTimeout(timer);
    }
  }
  let opening;

  async function openingGame(){
    if(!opening)return false;
    const {file,expires}=opening;
    const receipt=await readFile(file,'utf8').then(JSON.parse).catch(()=>null);
    if(!['deck_ready','error','waiting'].includes(receipt?.state)&&Date.now()<expires)return true;
    if(opening?.file===file)opening=null;
    await unlink(file).catch(()=>{});
    return false;
  }

  async function launch(){
    if(await openingGame())return '已请求打开炉石，请查看战网窗口。';
    const remote=await connect();
    const state=await remote?.('/status');
    if(!state?.isolated||state.running||state.readinessCode!=='game_window')
      throw Object.assign(Error('请等待控制服务就绪，确认炉石已退出。'),{code:409});
    const request=randomUUID();
    const file=join(exchange,'launch-'+request+'.json');
    await writeFile(file,JSON.stringify({loginBattleNet:true}),{flag:'wx'});
    // An HTTP timeout can follow a successful launch. Keep the receipt so
    // another click cannot submit a duplicate request during Battle.net login.
    opening={file,expires:Date.now()+930000};
    try{await remote('/launch-game',{request})}
    catch(error){
      if(error.code>=400&&error.code<500){
        opening=null;
        await unlink(file).catch(()=>{});
      }
      throw error;
    }
    return '已请求战网打开炉石。';
  }

  async function guestResolver(){
    const service=await connect();
    if(!service||!await openingGame())return service;
    return async(endpoint,...args)=>{
      const result=await service(endpoint,...args);
      if(endpoint!=='/status'||result.running)return result;
      return {...result,ready:false,readinessCode:'opening',reason:'正在打开炉石，请留意战网验证提示。'};
    };
  }

  return createDashboard({runtime,guestLocal:true,guestResolver,launch,guestLabel:'炉石虚拟机',
    graphics:async()=>acceleration==='on'?true:acceleration==='off'?false:null,
    offline:async()=>'正在等待本机控制服务。'});
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const {LUSHI_GUEST_KIND:kind,LUSHI_EXCHANGE:exchange,LUSHI_TOKEN_FILE:tokenFile}=process.env;
  if(kind!=='vmware'||!exchange||!tokenFile)throw Error('请在 VMware 虚拟机中启动控制台。');
  const server=createDashboard({mirror:mirrorClient(exchange,tokenFile)});
  server.listen(17844,'127.0.0.1',()=>console.log('炉石对战台 http://127.0.0.1:17844'));
}
