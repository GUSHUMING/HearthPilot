import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdir,mkdtemp,rm,copyFile,writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {candidateModels,automaticModels,pinnedModels,candidateProbe} from '../vm/batch-driver.mjs';

test('network sync archives a dead PID without disturbing live or malformed runner locks',async t=>{
  const source=await readFile('vm/launch-game.ps1','utf8');
  const script=source.match(/\$recoverLock="([^"]+)"/)[1];
  const cwd=await mkdtemp(join(tmpdir(),'lushi-sync-lock-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await mkdir(join(cwd,'runtime'));
  await mkdir(join(cwd,'src'));
  await copyFile('src/runner-lock.mjs',join(cwd,'src','runner-lock.mjs'));
  const lock=join(cwd,'runtime','runner.lock');
  const run=(...args)=>promisify(execFile)(process.execPath,args,{cwd,windowsHide:true});
  const recover=()=>run('--input-type=module','-e',script,'fixture');
  for(const owner of [String(process.pid),'invalid']){
    await writeFile(lock,owner);
    await assert.rejects(recover(),/EEXIST/);
    assert.equal(await readFile(lock,'utf8'),owner);
  }
  const dead=(await run('-e','console.log(process.pid)')).stdout.trim();
  await writeFile(lock,dead);
  await recover();
  assert.equal(await readFile(lock+'.before-sync-fixture','utf8'),dead);
  await assert.rejects(readFile(lock),{code:'ENOENT'});
});

test('VMware, sandbox and launcher include the same verified deck candidates',async()=>{
  const ready=candidateProbe();
  for(const profile of Object.keys(candidateModels))assert.ok(await ready(profile),profile);
  const pinned=candidateProbe('.',pinnedModels);
  for(const profile of Object.keys(pinnedModels))assert.ok(await pinned(profile),profile);
  for(const file of ['vm/launch-game.ps1','scripts/prepare-sandbox.ps1','scripts/package-launcher.ps1']){
    const source=await readFile(file,'utf8');
    for(const model of [...Object.values(automaticModels),...Object.values(candidateModels)])
      assert.ok(source.includes("'"+model+"'"),file+' lacks '+model);
  }
});

test('publish staged network hashes before the supervised service exits, wait for a new registration',async()=>{
  const source=await readFile('vm/launch-game.ps1','utf8');
  const install=source.slice(source.indexOf('if ($requestData.installCandidates)'),source.indexOf('if ($requestData.installRandomTrial)'));
  assert.match(install,/Runner-IsActive[\s\S]+vmware-boot[\s\S]+Sync-Networks -SourceRoot[\s\S]+Runner-IsActive[\s\S]+Report 'candidates_staged'[^\n]+\$networks\s+\$worker\.Kill\(\)/);
  const host=await readFile('scripts/install-vmware-candidates.mjs','utf8');
  assert.match(host,/ack\.networks[\s\S]+mtimeMs>before[\s\S]+candidateNetworks/);
  assert.ok(!host.includes('/api/start'));
});
