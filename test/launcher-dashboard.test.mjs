import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {copyFile,mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createDashboard} from '../dashboard/server.mjs';

test('dashboard refresh recognizes an older registered runtime only for the same publisher', {
  skip:process.platform!=='win32'
},async()=>{
  const script=fileURLToPath(new URL('../scripts/host-node.ps1',import.meta.url));
  const probe=String.raw`
    $ErrorActionPreference='Stop'
    function Get-AppxPackage {
      [pscustomobject]@{Version=1;PublisherId='other';InstallLocation='C:\foreign'}
      [pscustomobject]@{Version=2;PublisherId='trusted';InstallLocation='C:\previous'}
      [pscustomobject]@{Version=3;PublisherId='trusted';InstallLocation='C:\latest'}
    }
    function Get-Item {
      param($LiteralPath)
      [pscustomobject]@{FullName=$LiteralPath;VersionInfo=@{FileMajorPart=24}}
    }
    & $env:LUSHI_HOST_PROBE
    foreach($name in 'previous','foreign','unregistered'){
      & $env:LUSHI_HOST_PROBE -RunningExecutable "C:\$name\dependencies\node\bin\node.exe"
    }
  `;
  const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',probe],
    {windowsHide:true,env:{...process.env,LUSHI_HOST_PROBE:script},timeout:15000});
  assert.deepEqual(stdout.trim().split(/\r?\n/).map(p=>p.split('\\')[1]),['latest','previous','latest','latest']);
});

test('foreground startup can locate Node even when AppX enumeration is denied',{skip:process.platform!=='win32'},async()=>{
  const probe=`
    $ErrorActionPreference='Stop'
    $env:Path=(Split-Path $env:LUSHI_FIXTURE_NODE -Parent)+';'+$env:Path
    function Get-AppxPackage {throw [UnauthorizedAccessException]::new('Access denied')}
    & $env:LUSHI_HOST_PROBE
  `;
  const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',probe],
    {windowsHide:true,env:{...process.env,LUSHI_FIXTURE_NODE:process.execPath,
      LUSHI_HOST_PROBE:fileURLToPath(new URL('../scripts/host-node.ps1',import.meta.url))},timeout:15000});
  assert.equal(stdout.trim().toLowerCase(),process.execPath.toLowerCase());
});

test('the production VMware profile routes launcher controls away from Windows Sandbox', {
  skip:process.platform!=='win32'
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'lushi-production-vmware-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const scripts=join(dir,'scripts'),state=join(dir,'.local','vmware');
  await mkdir(scripts);
  await mkdir(state,{recursive:true});
  await writeFile(join(state,'active-vm.txt'),'D:\\fixture\\Lushi-Windows11.vmx');
  const entry=join(scripts,'start-isolated.ps1');
  await copyFile(new URL('../scripts/start-isolated.ps1',import.meta.url),entry);
  await writeFile(join(scripts,'start-vmware-console.ps1'),[
    'param([switch]$NoBrowser,[switch]$LoginBattleNet,[switch]$RestartGame,[switch]$StopSandbox,[string]$SandboxWindow)',
    'if ($NoBrowser) {"console"} elseif ($LoginBattleNet) {"login"} elseif ($RestartGame) {"restart"} elseif ($StopSandbox) {"shutdown"} else {$SandboxWindow}'
  ].join('\n'));
  const env={...process.env};
  delete env.LUSHI_VMWARE_STATE;
  for(const [args,expected] of [
    [['-NoBrowser'],'console'],[['-LoginBattleNet'],'login'],[['-RestartGame'],'restart'],
    [['-StopSandbox'],'shutdown'],[['-SandboxWindow','Hide'],'Hide'],[['-SandboxOnly'],'Show']
  ]){
    const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',entry,...args],
      {windowsHide:true,env,timeout:15000});
    assert.equal(stdout.trim(),expected);
  }
});

test('applying a model refreshes an idle legacy dashboard without touching a running batch', {
  skip:process.platform!=='win32',timeout:120000
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'lushi-relay-upgrade-'));
  const scripts=join(dir,'scripts');
  await mkdir(scripts);
  await mkdir(join(dir,'dashboard','public'),{recursive:true});
  const start=join(scripts,'start-isolated.ps1');
  await copyFile(new URL('../scripts/start-isolated.ps1',import.meta.url),start);
  await writeFile(join(scripts,'host-node.ps1'),'$env:LUSHI_FIXTURE_NODE');
  await writeFile(join(dir,'dashboard','public','app.css'),'body{}');
  await writeFile(join(dir,'dashboard','server.mjs'),[
    "import http from 'node:http'; import {existsSync} from 'node:fs';",
    "const version=existsSync('update')?5:4;",
    "http.createServer((req,res)=>{",
    "if(req.url==='/api/overview'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({token:String(process.pid),modelRelayVersion:version,battleControlsVersion:21,guest:{isolated:true,running:existsSync('running')}}));return}",
    "if(req.url==='/shutdown'){res.end();setImmediate(()=>process.exit());return}",
    "res.setHeader('Content-Type','text/plain; charset=utf-8');res.end(req.url==='/app.css'?'body{}':'炉石')",
    "}).listen(Number(process.env.LUSHI_DASHBOARD_PORT),'127.0.0.1');"
  ].join('\n'));
  const socket=createServer();
  await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));
  const port=socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const run=(...args)=>promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',start,'-NoBrowser',...args],{
    cwd:dir,windowsHide:true,timeout:45000,env:{...process.env,LUSHI_DASHBOARD_PORT:String(port),LUSHI_FIXTURE_NODE:process.execPath}
  });
  t.after(async()=>{
    await fetch(origin+'/shutdown').catch(()=>{});
    await rm(dir,{force:true,recursive:true,maxRetries:20,retryDelay:150});
  });
  const overview=async()=>(await fetch(origin+'/api/overview')).json();
  await run();
  const before=await overview();
  await writeFile(join(dir,'update'),'');
  await writeFile(join(dir,'running'),'');
  await assert.rejects(run('-UpdateModelRelay'),/对局和复盘/);
  await run();
  assert.equal((await overview()).token,before.token);
  await rm(join(dir,'running'));
  await run('-UpdateModelRelay');
  const after=await overview();
  assert.equal(after.modelRelayVersion,5);
  assert.equal(after.battleControlsVersion,21);
  assert.notEqual(after.token,before.token);
});

test('Windows launcher renders the live dashboard, navigates history and hides the guest again on close', {
  skip: process.platform !== 'win32' || process.env.LUSHI_TEST_WEBVIEW !== '1'
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'lushi-webview-'));
  t.after(() => rm(dir, {recursive:true, force:true, maxRetries:20, retryDelay:200}));
  const scripts = join(dir, 'scripts');
  await mkdir(scripts);
  await writeFile(join(scripts, 'start-isolated.ps1'), [
    'param([switch]$NoBrowser,[switch]$SkipLocalModel,[ValidateSet("Show","Hide")][string]$SandboxWindow,[switch]$RestartGame,[switch]$StopSandbox,[switch]$LoginBattleNet)',
    'if ($NoBrowser) { $op="console" } elseif ($LoginBattleNet) { $op="LoginBattleNet" } elseif ($RestartGame) { $op="RestartGame" } elseif ($StopSandbox) { $op="StopSandbox" } elseif ($SandboxWindow) { $op=$SandboxWindow } else { exit 1 }',
    'if ($NoBrowser -and !(Test-Path (Join-Path $PSScriptRoot "retry"))) { New-Item -ItemType File (Join-Path $PSScriptRoot "retry") | Out-Null; exit 7 }',
    'New-Item -ItemType File -Force (Join-Path $PSScriptRoot $op) | Out-Null'
  ].join('\n'));
  let started;
  const guest=async(path,body)=>{
    if(path==='/status')return {isolated:true,ready:!started,running:!!started,reason:'fixture-ready',
      readinessVersion:1,readinessCode:started?'running':'ready',strategyVersion:1,timedBatches:true,deadline:started?Date.now()+1800000:null};
    if(path==='/start'){started=body;return {running:true}}
    if(path==='/history')return {games:[]};
    throw Error('Unexpected fixture request');
  };
  const server = createDashboard({runtime:dir, sandbox:dir, guest});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const probe = fileURLToPath(new URL('fixtures/launcher-dashboard.ps1', import.meta.url));
  await promisify(execFile)('powershell.exe', ['-NoProfile','-STA','-NonInteractive','-ExecutionPolicy','Bypass','-File',probe], {
    windowsHide:true, timeout:75_000, env:{...process.env,
      TEST_LUSHI_PROJECT:dir, TEST_LUSHI_APP:fileURLToPath(new URL('..',import.meta.url)),
      LUSHI_DASHBOARD_PORT:String(server.address().port), WEBVIEW2_USER_DATA_FOLDER:join(dir,'profile')}
  });
  for (const action of ['console','Show','Hide','RestartGame','StopSandbox','LoginBattleNet']) assert.equal(await readFile(join(scripts,action),'utf8'), '');
  assert.equal(started?.hours,0.5);
  assert.equal(Object.hasOwn(started,'count'),false);
});
