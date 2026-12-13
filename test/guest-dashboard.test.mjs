import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {guestDesktop,localAddress} from '../vm/guest-dashboard.mjs';
import {networkModels} from '../vm/batch-driver.mjs';
import {sharedGuest} from '../dashboard/server.mjs';

async function fixture(t,acceleration){
  const folder=await mkdtemp(join(tmpdir(),'vm-dashboard-'));
  const calls=[];
  const state={isolated:true,running:false,ready:true,readinessVersion:1,readinessCode:'ready',
    decisionDriverVersion:2,strategyVersion:2,timedBatches:true,selfplayNetworks:networkModels,
    decks:[{id:'123',profile:'priest-shadow',available:true}]};
  let online=false;
  const service=async(path,data)=>{
    if(path==='/status')return state;
    calls.push({path,data});
    if(path==='/start')state.running=true;
    if(path==='/stop')state.running=false;
    return {};
  };
  const server=guestDesktop({exchange:folder,runtime:folder,acceleration,resolveService:async()=>online?service:null});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    server.close();
    server.closeAllConnections();
    await rm(folder,{recursive:true,force:true});
  });
  const origin='http://127.0.0.1:'+server.address().port;
  const overview=async()=>(await fetch(origin+'/api/overview')).json();
  const initial=await overview();
  assert.equal(initial.guestLocal,true);
  assert.equal(initial.guest.isolated,false);
  assert.equal(initial.guest.graphics3D,undefined);
  online=true;
  const post=(path,body={})=>fetch(origin+'/api/'+path,{method:'POST',body:JSON.stringify(body),
    headers:{origin,'Content-Type':'application/json','x-lushi-token':initial.token}});
  return {post,overview,state,calls,folder};
}

test('guest hardware acceleration warning never changes readiness or claims success offline',async t=>{
  for(const [probe,expected] of [['off',false],['on',true],['unknown',undefined]]){
    const {overview}=await fixture(t,probe);
    const {guest}=await overview();
    assert.equal(guest.graphics3D,expected);
    assert.equal(guest.ready,true);
  }
});

test('discovery refuses another machine before reading the guest authentication file',async t=>{
  const {folder}=await fixture(t);
  const interfaces={LAN:[{family:'IPv4',address:'192.168.5.8',internal:false}]};
  const local=ip=>localAddress(ip,interfaces);
  assert.ok(local('192.168.5.8'));
  await writeFile(join(folder,'guest.json'),JSON.stringify({address:'192.168.5.9'}));
  await assert.rejects(sharedGuest(folder,join(folder,'absent'),local),/地址/);
});

test('guest UI recovers after service startup, binds a deck, starts and stops using one controller',async t=>{
  const {post,overview,calls}=await fixture(t);
  assert.equal((await overview()).guest.ready,true);
  assert.equal((await post('deck/bind',{deck:'123'})).status,200);
  assert.equal((await post('start',{hours:1,deck:'123',driver:'auto'})).status,200);
  assert.equal((await overview()).guest.running,true);
  assert.equal((await post('sandbox/start')).status,409);
  assert.equal((await post('stop')).status,200);
  assert.equal((await post('model/activate')).status,409);
  assert.equal((await post('review')).status,409);
  assert.deepEqual(calls.map(c=>c.path),['/deck/bind','/start','/stop']);
  assert.equal(calls[1].data.deck,'123');
  assert.equal(calls[1].data.driver,'auto');
});

test('guest manual Battle.net launch waits for its own receipt and prevents duplicate launch and queue',async t=>{
  const {post,overview,state,calls,folder}=await fixture(t);
  Object.assign(state,{ready:false,readinessCode:'game_window',canRecoverMatch:true});
  assert.equal((await post('sandbox/start')).status,200);
  const file=join(folder,'launch-'+calls[0].data.request+'.json');
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),{loginBattleNet:true});
  assert.equal((await post('sandbox/start')).status,200);
  assert.equal((await overview()).guest.readinessCode,'opening');
  assert.equal((await post('start',{count:1,deck:'123',driver:'auto'})).status,409);
  assert.deepEqual(calls.map(c=>c.path),['/launch-game']);
  await writeFile(file,JSON.stringify({state:'deck_ready'}));
  Object.assign(state,{ready:true,readinessCode:'ready'});
  assert.equal((await overview()).guest.ready,true);
});
