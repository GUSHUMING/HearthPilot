import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {acquireRunnerLock} from '../src/runner-lock.mjs';
import {renameWithRetry} from '../src/rename-retry.mjs';

test('only one recovery replaces a dead runner lock and a live owner remains protected',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'lushi-lock-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'runner.lock');
  const archive=join(dir,'previous.lock');
  await writeFile(path,'123');
  await assert.rejects(acquireRunnerLock(path,{archive,alive:()=>true}),{code:'EEXIST'});
  assert.equal(await readFile(path,'utf8'),'123');
  const alive=pid=>pid===process.pid;
  const results=await Promise.allSettled([
    acquireRunnerLock(path,{archive,alive}),
    acquireRunnerLock(path,{archive,alive}),
  ]);
  assert.equal(results.filter(item=>item.status==='fulfilled').length,1);
  assert.equal(await readFile(archive,'utf8'),'123');
  assert.equal(await readFile(path,'utf8'),String(process.pid));
});

test('a transient Windows sharing error retries the atomic replacement',async()=>{
  const delays=[];
  let attempts=0;
  await renameWithRetry('status.tmp','status.json',{
    platform:'win32',wait:async ms=>delays.push(ms),
    move:async()=>{if(++attempts<3)throw Object.assign(Error('file busy'),{code:'EPERM'})},
  });
  assert.deepEqual(delays,[15,30]);
  assert.equal(attempts,3);
});
