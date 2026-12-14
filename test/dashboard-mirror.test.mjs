import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createDashboard} from '../dashboard/server.mjs';
import {mirrorClient,startMirrorBridge} from '../dashboard/mirror.mjs';
import {networkModels} from '../vm/batch-driver.mjs';

test('both launchers share one history, command reservation and controller',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'lushi-mirror-'));
  const exchange=join(folder,'connection'),tokenFile=join(folder,'token.txt');
  await mkdir(exchange);
  await writeFile(tokenFile,'2'.repeat(64));
  const state={isolated:true,ready:true,running:false,readinessVersion:1,readinessCode:'ready',
    strategyVersion:2,decisionDriverVersion:2,timedBatches:true,timedVMRecovery:true,selfplayNetworks:networkModels,
    decks:[{id:'123',profile:'priest-shadow',available:true}]};
  const calls=[];
  const guest=async(path,data)=>{
    if(path==='/status')return {...state};
    if(path==='/history')return {games:[]};
    calls.push({path,data});
    if(path==='/start')state.running=true;
    if(path==='/stop')state.running=false;
    return {};
  };
  const host=createDashboard({runtime:join(folder,'host'),sandbox:folder,guest,vmware:true,guestLabel:'炉石虚拟机'});
  // An ahead-running guest must still be able to send commands to the host.
  const other=createDashboard({mirror:mirrorClient(exchange,tokenFile,{now:()=>Date.now()+1500})});
  for(const server of [host,other]){
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
  }
  const origins=[host,other].map(server=>'http://127.0.0.1:'+server.address().port);
  const close=startMirrorBridge({exchange,tokenFile,origin:origins[0],interval:15});
  t.after(async()=>{
    close();
    for(const server of [host,other]){server.close();server.closeAllConnections()}
    await rm(folder,{recursive:true,force:true});
  });
  const overview=id=>fetch(origins[id]+'/api/overview').then(res=>res.json());
  const initial=await overview(0),mirrored=await overview(1);
  assert.equal(mirrored.consoleMirrorVersion,1);
  assert.deepEqual(mirrored.guest,initial.guest);
  assert.equal(mirrored.guest.timedVMRecovery,true);
  assert.deepEqual(mirrored.stats,initial.stats);
  assert.deepEqual(mirrored.guides,initial.guides);
  const post=(id,path,data={},origin=origins[id],token=initial.token)=>fetch(origins[id]+'/api/'+path,{
    method:'POST',headers:{origin,'Content-Type':'application/json','X-Lushi-Token':token},body:JSON.stringify(data)
  });
  assert.equal((await post(1,'start',{count:1},'https://example.com')).status,403);
  assert.equal((await post(1,'start',{},origins[1],'0'.repeat(48))).status,403);
  assert.equal((await post(1,'model/activate')).status,404);
  assert.equal((await post(1,'game/restart')).status,202);
  const request=join(exchange,'launch-'+calls[0].data.request+'.json');
  assert.deepEqual(JSON.parse(await readFile(request,'utf8')),{restartGame:true});
  assert.equal((await overview(0)).guest.readinessCode,'restarting');
  assert.equal((await post(0,'start',{count:1,deck:'123',driver:'auto'})).status,409);
  assert.equal((await post(0,'game/restart')).status,202);
  assert.equal(calls.length,1);
  await writeFile(request,JSON.stringify({state:'deck_ready',message:'已进入炉石套牌页。'}));
  assert.equal((await overview(1)).guest.ready,true);
  const results=await Promise.all([0,1].map(id=>post(id,'start',{count:1,deck:'123',driver:'auto'})));
  assert.deepEqual(results.map(res=>res.status).sort(),[200,409]);
  assert.equal((await overview(1)).guest.running,true);
  state.rebooting=true;
  assert.equal((await overview(1)).guest.rebooting,true);
  assert.equal((await post(0,'stop')).status,200);
  assert.equal((await overview(1)).guest.running,false);
  assert.deepEqual(calls.map(call=>call.path),['/launch-game','/start','/stop']);
});
