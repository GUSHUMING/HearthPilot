import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,rm,writeFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

test('guest update replaces read-only files and skips a locked identical target',{skip:process.platform!=='win32'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'guest-file-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'seed'),'updated');
  await writeFile(join(dir,'boot'),'old');
  await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',`
    $ErrorActionPreference='Stop'
    . ./vm/install-guest-file.ps1
    $source=Join-Path $env:TEST_GUEST_DIR 'seed'
    $target=Join-Path $env:TEST_GUEST_DIR 'boot'
    (Get-Item $source).IsReadOnly=$true
    (Get-Item $target).IsReadOnly=$true
    Install-LushiGuestFile -Source $source -Destination $target
    if ((Get-Item $target).IsReadOnly) { throw 'Target still read-only' }
    $handle=[IO.File]::Open($target,'Open','Read','Read')
    try { Install-LushiGuestFile -Source $source -Destination $target }
    finally { $handle.Close() }
  `],{env:{...process.env,PSModulePath:join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','Modules'),TEST_GUEST_DIR:dir},windowsHide:true});
  assert.equal(await readFile(join(dir,'boot'),'utf8'),'updated');
  assert.deepEqual((await readdir(dir)).sort(),['boot','seed']);
});

test('service recovery does not require updating a protected boot file before startup',async()=>{
  const script=await readFile('vm/restore-guest.ps1','utf8');
  assert.match(script,/Start-Process[\s\S]+service is online[\s\S]+try \{[\s\S]+Install-LushiGuestFile[\s\S]+catch/);
  assert.doesNotMatch(script,/Get-ScheduledTask|Start-ScheduledTask/);
  assert.doesNotMatch(await readFile('vm/launch-game.ps1','utf8'),/\$bootTarget/);
});
