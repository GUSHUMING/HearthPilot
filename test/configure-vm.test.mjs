import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {guest3DFromLog,vmwareGraphics} from '../dashboard/server.mjs';

test('host renderer support does not imply that guest 3D is running',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'vm-graphics-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const check=vmwareGraphics(join(dir,'example.vmx'));
  assert.equal(await check(),null);
  const banner='SVGA3dCaps: host, at power on (3d enabled)\n';
  const disabled='Guest: vm3d: WDDM 3D is off.\n';
  const enabled='Guest: vm3d: WDDM 3D is on.\n';
  const reload='Guest: vm3d: WDDM Miniport Loading the release build type\n';
  assert.equal(guest3DFromLog(banner),null);
  assert.equal(guest3DFromLog(enabled+reload),null);
  await writeFile(join(dir,'vmware.log'),banner+disabled);
  assert.equal(await check(),false);
  await writeFile(join(dir,'vmware.log'),banner+disabled+reload+enabled);
  assert.equal(await check(),true);
});

const script=fileURLToPath(new URL('../scripts/configure-vm.ps1',import.meta.url));
const windows={skip:process.platform!=='win32'};
test('guest resolution check rejects other 16:9 modes and failed changes',windows,async()=>{
  const command=String.raw`
    $ErrorActionPreference='Stop'
    $ast=[Management.Automation.Language.Parser]::ParseFile((Resolve-Path 'vm/launch-game.ps1').Path,[ref]$null,[ref]$null)
    $check=$ast.Find({param($n) $n -is [Management.Automation.Language.IfStatementAst] -and
      $n.Clauses[0].Item1.Extent.Text -like '*$screen.Width*'},$true)
    $failed=[scriptblock]::Create($check.Clauses[0].Item1.Extent.Text)
    foreach($case in @((1920,1080,0),(1280,720,0),(1920,1200,0),(1440,1080,0),(1920,1080,1))){
      $screen=@{Width=$case[0];Height=$case[1]}
      $job=@{ExitCode=$case[2]}
      & $failed
    }
  `;
  const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true});
  assert.deepEqual(stdout.trim().split(/\s+/),['False','True','True','True','True']);
});
const vmx=n=>Buffer.from(['.encoding = "UTF-8"','displayName = "炉石"',`numvcpus = "${n}"`,
  `cpuid.coresPerSocket = "${n}"`,'memsize = "8192"','mks.enable3d = "TRUE"',
  'encryption.data = "fixture"','checkpoint.vmState = ""','cleanShutdown = "TRUE"',''].join('\r\n'));

async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'vm CPU '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'test.vmx');
  await writeFile(file,vmx(4));
  const run=(...args)=>promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy',
    'Bypass','-File',script,'-VmxPath',file,...args],{windowsHide:true});
  return {dir,file,run,apply:n=>run('-CpuOnly','-VCpus',String(n))};
}

test('VMware display lock preserves resources and other bytes, refuses mixed changes and live VMs',windows,async t=>{
  const {dir,file,run}=await fixture(t);
  const prefix=vmx(6).toString()+'svga.maxWidth = "2560"\r\n';
  const original=prefix+'guestInfo.svga.wddm.modeset = "TRUE"';
  await writeFile(file,original);
  const lock=(...args)=>run('-LockDisplayOnly',...args);
  await assert.rejects(lock('-VCpus','4'),/combine/);
  await lock();
  await lock();
  const flags=['','CCD','LegacySingle','LegacyMulti'].map(key=>'guestInfo.svga.wddm.modeset'+key+' = "FALSE"');
  assert.equal(await readFile(file,'utf8'),prefix+flags.join('\r\n'));
  const backups=(await readdir(dir)).filter(f=>f.startsWith('test.vmx.lushi-backup-'));
  assert.equal(backups.length,1);
  assert.equal(await readFile(join(dir,backups[0]),'utf8'),original);
  await mkdir(file+'.lck');
  await assert.rejects(lock(),/Power off/);
});

test('VMware CPU-only update preserves all other bytes, backs up once and can return to four cores',windows,async t=>{
  const {dir,file,apply}=await fixture(t);
  await apply(6);
  assert.deepEqual(await readFile(file),vmx(6));
  await apply(6);
  const backups=(await readdir(dir)).filter(f=>f.startsWith('test.vmx.lushi-backup-'));
  assert.equal(backups.length,1);
  assert.deepEqual(await readFile(join(dir,backups[0])),vmx(4));
  await apply(4);
  assert.deepEqual(await readFile(file),vmx(4));
});

test('VMware CPU update fails closed on ambiguous, suspended, unclean and locked VMX files',windows,async t=>{
  const {dir,file,apply}=await fixture(t);
  const original=vmx(4).toString();
  for(const content of [original+'NumVcpus = "8"',original.replace('vmState = ""','vmState = "test.vmss"'),
    original.replace('cleanShutdown = "TRUE"','cleanShutdown = "FALSE"'),original]){
    await writeFile(file,content);
    if(content===original)await mkdir(file+'.lck');
    await assert.rejects(apply(6),/Ambiguous|suspended|Power off/);
    assert.equal(await readFile(file,'utf8'),content);
  }
  assert.deepEqual((await readdir(dir)).sort(),['test.vmx','test.vmx.lck']);
});
