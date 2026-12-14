import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {chmod,mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {guestApi,guestProvider,replaceStrategy} from '../vm/guest-service.mjs';
import {createDashboard} from '../dashboard/server.mjs';

test('strategy saves replace a read-only guest snapshot and leave no temporary files',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'lushi-strategy-write-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'strategy.md');
  await writeFile(file,'previous');
  await chmod(file,0o444);
  await replaceStrategy(file,'updated');
  assert.equal(await readFile(file,'utf8'),'updated');
  assert.deepEqual(await readdir(dir),['strategy.md']);
});

test('guest identity accepts legacy and versioned VMware hardware models',()=>{
  assert.equal(guestProvider('VMware, Inc.|VMware Virtual Platform'),'vmware');
  assert.equal(guestProvider('VMware, Inc.|VMware20,1'),'vmware');
  assert.equal(guestProvider('Microsoft Corporation|Virtual Machine'),'other');
  assert.throws(()=>guestProvider('Other vendor|VMware20,1'));
  assert.throws(()=>guestProvider('VMware, Inc.|Physical workstation'));
});

test('the game launch command uses the VMware connection and receipt identifier',async t=>{
  const state=await mkdtemp(join(tmpdir(),'lushi-vmware-launch-'));
  t.after(()=>rm(state,{recursive:true,force:true}));
  await mkdir(join(state,'connection'));
  await mkdir(join(state,'secret'));
  await writeFile(join(state,'connection','guest.json'),'{"address":"192.168.50.11"}');
  await writeFile(join(state,'secret','token.txt'),'fixture-token');
  const request='01234567-89ab-cdef-0123-456789abcdef';
  const mock=`globalThis.fetch=async (url,request)=>{
    console.log(JSON.stringify([url,request.headers.Authorization,JSON.parse(request.body)]));
    return Response.json({ok:true});
  };`;
  const entry=fileURLToPath(new URL('../scripts/request-game.mjs',import.meta.url));
  const {stdout}=await promisify(execFile)(process.execPath,
    ['--import','data:text/javascript,'+encodeURIComponent(mock),entry,request],
    {env:{...process.env,LUSHI_VMWARE_STATE:state}});
  assert.deepEqual(JSON.parse(stdout),['http://192.168.50.11:19761/launch-game','Bearer fixture-token',{request}]);
});

async function listen(t,server){
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(r=>{server.close(r);server.closeAllConnections()}));
  return 'http://127.0.0.1:'+server.address().port;
}

test('a discard guide keeps its own slot even if neither pirate guide is present',async t=>{
  const calls=[];
  const url=await listen(t,guestApi({token:'fixture',start:(...args)=>{calls.push(args);return {running:true}}}));
  const post=discardStrategy=>fetch(url+'/start',{method:'POST',headers:{authorization:'Bearer fixture'},
    body:JSON.stringify({count:1,deck:'5',driver:'candidate',discardStrategy})});
  assert.equal((await post('弃'.repeat(11000))).status,400);
  assert.equal((await post('discard')).status,202);
  assert.deepEqual(calls,[[1,undefined,undefined,'5',undefined,'candidate',undefined,undefined,'discard']]);
});
test('dashboard controls only the authenticated guest and handles a disconnected guest',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'lushi-guest-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let running=false,started=0,online=true,hours=null,timedBatches=true;
  const bearer='fixture-guest-token';
  const guestUrl=await listen(t,guestApi({
    token:bearer,status:()=>({isolated:true,ready:!running,running,strategyVersion:1,timedBatches}),history:()=>[],
    start:(count,strategy,duration)=>{started+=count??0;hours=duration;running=true;return {running}},
    stop:()=>{running=false;return {running}}
  }));
  assert.equal((await fetch(guestUrl+'/status')).status,401);
  const sendGuest=async(endpoint,body)=>{
    if(!online)throw Error('guest unavailable');
    const response=await fetch(guestUrl+endpoint,{method:body?'POST':'GET',
      headers:{authorization:'Bearer '+bearer,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
    if(!response.ok)throw Error('guest HTTP '+response.status);
    return response.json();
  };
  const url=await listen(t,createDashboard({runtime:dir,guest:sendGuest}));
  const {token}=await (await fetch(url+'/api/overview')).json();
  const send=(action,body)=>fetch(url+'/api/'+action,{method:'POST',body:JSON.stringify(body),
    headers:{origin:url,'content-type':'application/json','x-lushi-token':token}});
  assert.equal((await send('start',{count:0})).status,400);
  assert.equal((await send('start',{count:2})).status,200);
  assert.equal(started,2);
  assert.equal((await send('start',{count:1})).status,409);
  assert.equal((await send('stop',{})).status,200);
  assert.equal(running,false);
  for(const plan of [{},{count:2,hours:1},{hours:0},{hours:-1},{hours:'1'},{hours:1e30}]){
    assert.equal((await send('start',plan)).status,400);
    const direct=await fetch(guestUrl+'/start',{method:'POST',headers:{authorization:'Bearer '+bearer},
      body:JSON.stringify({deck:'priest-shadow',...plan})});
    assert.equal(direct.status,400);
  }
  timedBatches=false;
  assert.equal((await send('start',{hours:0.5})).status,409);
  timedBatches=true;
  assert.equal((await send('start',{hours:0.5})).status,200);
  assert.equal(hours,0.5);
  assert.equal((await send('stop',{})).status,200);
  online=false;
  assert.equal((await send('start',{count:1})).ok,false);
  assert.equal(started,2);
});
