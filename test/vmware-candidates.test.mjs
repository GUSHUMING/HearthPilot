import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdir,mkdtemp,rm,copyFile,writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {candidateModels,automaticModels,candidateProbe} from '../vm/batch-driver.mjs';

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
  assert.deepEqual(candidateModels,automaticModels);
  for(const file of ['vm/launch-game.ps1','scripts/prepare-sandbox.ps1','scripts/package-launcher.ps1']){
    const source=await readFile(file,'utf8');
    assert.doesNotMatch(source,/warrior-control/);
    for(const model of Object.values(automaticModels))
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

test('VMware refresh keeps the relay, model client, policy catalog and mirror together',async()=>{
  const text=async file=>(await readFile(file,'utf8')).replaceAll('\\','/');
  const host=await text('scripts/install-vmware-candidates.mjs');
  const guest=await text('vm/launch-game.ps1');
  const seed=await text('scripts/prepare-sandbox.ps1');
  const sync=guest.slice(guest.indexOf('function Sync-Networks'),guest.indexOf('if ($requestData.checkPirates'));
  const launch=guest.slice(guest.indexOf('$runnerPointer='));
  for(const part of ['vm/model-relay.mjs','vm/batch-driver.mjs']){
    assert.ok(host.slice(0,host.indexOf('async function idle')).includes(part));
    assert.ok(host.includes("await import(pathToFileURL(join(folder,'"+part+"')))"));
    for(const s of [seed,sync,launch])assert.ok(s.includes(part),part);
  }
  assert.ok(seed.includes('dashboard/mirror.mjs'));
  assert.ok(launch.includes('src/policy-models.mjs'));
  assert.ok((await text('scripts/prepare-vmware.ps1')).includes('src/policy-models.mjs'));
  assert.ok(host.includes('status.retiredBinding'));
});

test('VM login ignores only a confirmed dead runner without removing its lock', {skip:process.platform!=='win32'},async t=>{
  const source=await readFile('vm/guest-autostart.ps1','utf8');
  const probe=source.slice(source.indexOf('function Test-GuestRunner'),source.indexOf('function Start-SavedBattleNetSession'));
  assert.match(source,/if \(Test-GuestRunner .*runner\.lock"\) \{ return 'runner_present' \}/);
  for(const file of ['vm/launch-game.ps1','scripts/install-vmware-candidates.mjs']){
    assert.ok((await readFile(file,'utf8')).includes("'vm/guest-autostart.ps1'"));
  }
  const cwd=await mkdtemp(join(tmpdir(),'guest-lock-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const script=probe+String.raw`
$ErrorActionPreference='Stop'
$file=Join-Path $pwd 'runner.lock'
if(Test-GuestRunner $file){throw 'missing'}
foreach($value in @('invalid','0','','-1',[string]$PID)){
    [IO.File]::WriteAllText($file,$value)
    if(!(Test-GuestRunner $file)){throw 'live or malformed'}
}
[IO.File]::WriteAllText($file,'2147483647')
if(Test-GuestRunner $file){throw 'stale'}
if([IO.File]::ReadAllText($file) -ne '2147483647'){throw 'lock changed'}
`;
  await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{cwd,windowsHide:true});
});
