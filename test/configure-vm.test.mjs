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
const vmx=n=>Buffer.from(['.encoding = "UTF-8"','displayName = "炉石"',`numvcpus = "${n}"`,
  `cpuid.coresPerSocket = "${n}"`,'memsize = "8192"','mks.enable3d = "TRUE"',
  'encryption.data = "fixture"','checkpoint.vmState = ""','cleanShutdown = "TRUE"',''].join('\r\n'));

async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'vm CPU '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'test.vmx');
  await writeFile(file,vmx(4));
  const apply=n=>promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy',
    'Bypass','-File',script,'-VmxPath',file,'-CpuOnly','-VCpus',String(n)],{windowsHide:true});
  return {dir,file,apply};
}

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
