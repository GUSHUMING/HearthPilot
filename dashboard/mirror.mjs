import {createHmac,randomUUID,timingSafeEqual} from 'node:crypto';
import {mkdir,readFile,readdir,rename,stat,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

export const mirrorVersion=1;
const actions=new Set(['/api/start','/api/stop','/api/sandbox/start','/api/game/restart','/api/deck/bind','/api/review']);
const requestName=/^mirror-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.request$/;
const fault=(code,message)=>Object.assign(new Error(message),{code});
export function mirrorRoute(method,path){
  return method==='GET'&&path==='/api/overview'||method==='POST'&&actions.has(path);
}

async function secretFrom(file){
  const secret=(await readFile(file,'utf8')).trim();
  if(!/^[a-f0-9]{64}$/i.test(secret))throw Error('Invalid VMware control credential');
  return secret;
}
const sign=(secret,body)=>createHmac('sha256',secret).update(body).digest('hex');
async function publish(file,data,secret){
  const body=JSON.stringify(data),stage=file+'.'+randomUUID()+'.tmp';
  try{
    await writeFile(stage,JSON.stringify({body,mac:sign(secret,body)}),{flag:'wx'});
    await rename(stage,file);
  }finally{await unlink(stage).catch(()=>{})}
}
async function signed(file,secret,maxSize){
  if((await stat(file)).size>maxSize)throw Error('Mirror message too large');
  const {body,mac}=JSON.parse(await readFile(file,'utf8'));
  if(typeof body!=='string'||typeof mac!=='string'||!/^[0-9a-f]{64}$/.test(mac)||
    !timingSafeEqual(Buffer.from(mac),Buffer.from(sign(secret,body))))throw Error('Invalid mirror message');
  return JSON.parse(body);
}

// The existing VMware exchange is the transport. Both web listeners stay
// on loopback, and only these dashboard routes can reach the host.
export function mirrorClient(exchange,tokenFile,{now=Date.now}={}){
  const directory=join(exchange,'dashboard-mirror');
  return async(method,path,token,payload)=>{
    if(!mirrorRoute(method,path))throw fault(404,'页面不存在');
    const secret=await secretFrom(tokenFile),id=randomUUID();
    const expires=now()+(method==='GET'?16000:45000);
    const request=join(directory,'mirror-'+id+'.request'),reply=join(directory,'mirror-'+id+'.reply');
    await mkdir(directory,{recursive:true});
    try{
      await publish(request,{id,expires,method,path,token,payload},secret);
      while(now()<expires){
        const result=await signed(reply,secret,16*1024*1024).catch(e=>{if(e.code==='ENOENT')return null;throw e});
        if(result?.id===id)return result;
        await wait(200);
      }
      throw fault(503,method==='GET'?'正在等待电脑上的炉石控制台连接。':'暂未收到电脑控制台回执。请先刷新状态再决定是否重试。');
    }finally{
      await Promise.all([request,reply].map(file=>unlink(file).catch(()=>{})));
    }
  };
}

export function startMirrorBridge({exchange,tokenFile,origin,interval=300}){
  const directory=join(exchange,'dashboard-mirror');
  let closed=false,scanning=false;
  const pending=new Set(),replyTimers=new Set();
  async function processRequest(name,id,secret){
    const request=join(directory,name),reply=join(directory,'mirror-'+id+'.reply');
    const job=await signed(request,secret,12000).catch(()=>null);
    // Claim before dispatch. A host restart cannot replay an accepted POST.
    await unlink(request);
    if(!job||job.id!==id||closed||!Number.isSafeInteger(job.expires)||
      job.expires<=Date.now()||job.expires>Date.now()+60000||!mirrorRoute(job.method,job.path))return;
    const post=job.method==='POST';
    let result;
    try{
      const res=await fetch(origin+job.path,{method:job.method,redirect:'error',
        signal:AbortSignal.timeout(Math.max(1,job.expires-Date.now())),
        ...(post?{headers:{origin,'Content-Type':'application/json','X-Lushi-Token':job.token??''},
          body:JSON.stringify(job.payload??{})}:{})});
      result={id,status:res.status,data:await res.json()};
    }catch{result={id,status:503,data:{error:'电脑控制台未确认操作结果，请刷新状态。'}}}
    if(closed||Date.now()>=job.expires)return;
    await publish(reply,result,secret);
    const timer=setTimeout(()=>{
      replyTimers.delete(timer);
      void unlink(reply).catch(()=>{});
    },Math.max(1000,job.expires-Date.now()+1000));
    replyTimers.add(timer);timer.unref();
  }
  async function scan(){
    if(scanning||closed)return;
    scanning=true;
    try{
      const names=await readdir(directory);
      const jobs=names.filter(name=>requestName.test(name)&&!pending.has(name)).slice(0,Math.max(0,8-pending.size));
      if(!jobs.length)return;
      const secret=await secretFrom(tokenFile);
      for(const name of jobs){
        pending.add(name);
        void processRequest(name,requestName.exec(name)[1],secret).catch(()=>{}).finally(()=>pending.delete(name));
      }
    }catch{ /* The guest may not have mounted its exchange yet. */ }
    finally{scanning=false}
  }
  const timer=setInterval(scan,interval);
  timer.unref();
  return ()=>{closed=true;clearInterval(timer);for(const timer of replyTimers)clearTimeout(timer)};
}
