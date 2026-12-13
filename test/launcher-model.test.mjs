import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile,mkdtemp,mkdir,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {activateModel,defaultSettings,installedOllamaPort,modelSettingsReader,pendingModelFile} from '../launcher/model-settings.mjs';
import {verifyPendingModel} from '../scripts/check-launch-model.mjs';

async function builtFixture(t){
  const dir=await realpath(await mkdtemp(join(tmpdir(),'lushi-install-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const project=join(dir,'project'),local=join(dir,'userdata'),scripts=join(project,'scripts');
  await mkdir(scripts,{recursive:true});await mkdir(join(project,'launcher'));
  await copyFile(new URL('../scripts/build-launcher.ps1',import.meta.url),join(scripts,'build-launcher.ps1'));
  for(const source of ['Program.cs','DashboardView.cs','WebViewBootstrap.cs','SandboxAudio.cs']){
    await copyFile(new URL('../launcher/'+source,import.meta.url),join(project,'launcher',source));
  }
  const packageName='Microsoft.Web.WebView2.1.0.3650.58.nupkg';
  const cache=join(project,'.local','toolchain','webview2-sdk');await mkdir(cache,{recursive:true});
  try{await copyFile(new URL('../.local/toolchain/webview2-sdk/'+packageName,import.meta.url),join(cache,packageName))}
  catch(e){if(e.code!=='ENOENT')throw e}
  await writeFile(join(scripts,'launch-game.ps1'),'# Test fixture');
  const opts={cwd:dir,windowsHide:true,env:{...process.env,LOCALAPPDATA:local}};
  const args=['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',join(scripts,'build-launcher.ps1'),'-InstallForCurrentUser'];
  const build=()=>execFileSync('powershell.exe',args,opts);
  build();
  return {project,installed:join(local,'Programs','Lushi'),opts,build};
}

// Reflection-based tests do not enter the EXE's Main. Register the embedded
// SDK exactly as startup does, for the installation being tested.
const loadLauncher=[
  "$bundle=[Reflection.Assembly]::Load([IO.File]::ReadAllBytes($env:TEST_LUSHI_EXE))",
  "$bootstrap=$bundle.GetType('WebViewBootstrap',$true)",
  "$init=$bootstrap.GetMethod('Initialize',[Reflection.BindingFlags]'Static,NonPublic')",
  "$setup=[Delegate]::CreateDelegate([Action[string]],$init)",
  "$setup.Invoke([IO.Path]::GetDirectoryName($env:TEST_LUSHI_EXE))",
  "$type=$bundle.GetType('Launcher',$true)"
];

test('the launcher pins the selected installed tag to the project or the system Ollama',async t=>{
  const model='qwen3.5:4b';
  const find=(available,ports)=>installedOllamaPort(model,async(url,opts)=>{
    const port=Number(new URL(url).port);
    ports.push(port);
    assert.equal(opts.redirect,'error');
    if(!available[port])throw Error('offline');
    return Response.json({models:available[port].map(name=>({name}))});
  });
  const ports=[];
  assert.equal(await find({11434:[model],11435:['qwen3:4b']},ports),11434);
  assert.deepEqual(ports,[11435,11434]);
  assert.equal(await find({11434:[model],11435:[model]},[]),11435);
  await assert.rejects(find({11434:['qwen3:4b']},[]),/11435 和 11434/);
  const dir=await mkdtemp(join(tmpdir(),'lushi-port-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const active=join(dir,'model.json'),id=randomUUID(),pending=pendingModelFile(id,active);
  const settings={provider:'ollama',model,ollamaPort:11434};
  await writeFile(pending,JSON.stringify(settings));await activateModel(id,active);
  assert.deepEqual(await modelSettingsReader(active)(),settings);
  await writeFile(pending,JSON.stringify({...settings,ollamaPort:1080}));
  await assert.rejects(activateModel(id,active),/端口/);
  assert.deepEqual(await modelSettingsReader(active)(),settings);
});

test('the launcher decision probe pins only a successful local model and preserves failed selections',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'lushi-probe-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const pending=join(dir,'pending.json'),model='qwen3.5:4b';
  const initial=JSON.stringify({provider:'ollama',model});
  await writeFile(pending,initial);
  let completionStatus=404;
  const fixture=async(url,options)=>{
    const {port,pathname}=new URL(url);
    if(pathname==='/api/tags')return Response.json({models:port==='11434'?[{name:model}]:[]});
    assert.equal(port,'11434');
    const body=JSON.parse(options.body);
    assert.equal(body.model,model);
    if(pathname==='/api/generate')return Response.json({done:true});
    assert.equal(pathname,'/v1/chat/completions');
    assert.equal(body.reasoning_effort,'none');
    if(completionStatus!==200)return new Response(null,{status:completionStatus});
    return Response.json({choices:[{message:{content:'{"check":{"choice":"A"}}'}}]});
  };
  await assert.rejects(verifyPendingModel(pending,fixture),/HTTP 404/);
  assert.equal(await readFile(pending,'utf8'),initial);
  completionStatus=200;
  await verifyPendingModel(pending,fixture);
  assert.deepEqual(await modelSettingsReader(pending)(),{provider:'ollama',model,ollamaPort:11434});
});

test('profile changes reload in a running relay, and an invalid selection preserves the previous profile',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'lushi-model-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const active=join(dir,'model.json'),read=modelSettingsReader(active);
  assert.deepEqual(await read(),defaultSettings);
  const id=randomUUID(),pending=pendingModelFile(id,active);
  await writeFile(pending,JSON.stringify({provider:'ollama',model:'installed:latest'}));
  await activateModel(id,active);
  assert.equal((await read()).model,'installed:latest');
  assert.throws(()=>pendingModelFile('../model.json',active));
  await writeFile(pending,JSON.stringify({provider:'openai',model:'hosted',baseURL:'http://not-local.example/v1',cipher:''}));
  await assert.rejects(activateModel(id,active),/HTTPS/);
  assert.equal((await read()).model,'installed:latest');
  await writeFile(pending,JSON.stringify({provider:'openai',model:'hosted',baseURL:'https://provider.example/v1',cipher:''}));
  await activateModel(id,active);
  assert.deepEqual(await read(),{provider:'openai',model:'hosted',url:'https://provider.example/v1/chat/completions',apiKey:''});
  await writeFile(active,'{"bad":true}');
  await assert.rejects(read(),/模型/);
});

test('a per-user launcher installation can be updated and resolves its original project independently of the current directory',
  {skip:process.platform!=='win32'},async t=>{
    const {project,installed,opts,build}=await builtFixture(t);
    await writeFile(join(installed,'project-root.txt'),join(project,'stale'));
    build();
    assert.equal(await readFile(join(installed,'project-root.txt'),'utf8'),project);
    assert.deepEqual(await readFile(join(installed,'炉石启动器.exe')),await readFile(join(project,'炉石启动器.exe')));
    assert.deepEqual(await readFile(join(installed,'SandboxAudio.exe')),await readFile(join(project,'.local','launcher-tools','SandboxAudio.exe')));
    const script=[
      "$ErrorActionPreference='Stop'",
      "$app=Join-Path $env:LOCALAPPDATA 'Programs\\Lushi'",
      ...loadLauncher,
      "$forms=[Reflection.Assembly]::Load('Microsoft.Web.WebView2.WinForms')",
      "if($forms.GetName().Version.ToString() -ne '1.0.3650.58'){throw 'Missing pinned WinForms SDK'}",
      "try{$null=[Microsoft.Web.WebView2.Core.CoreWebView2Environment]::GetAvailableBrowserVersionString($null)}catch{if($_.Exception.GetBaseException().GetType().Name -ne 'WebView2RuntimeNotFoundException'){throw}}",
      "$resolve=$type.GetMethod('ProjectRoot',[Reflection.BindingFlags]'Static,NonPublic')",
      "$locator=[Delegate]::CreateDelegate([Func[string,string]],$resolve)",
      "if($locator.Invoke($app) -ne $env:TEST_LUSHI_PROJECT){throw 'Wrong project path from per-user EXE'}",
      "if($locator.Invoke($env:TEST_LUSHI_PROJECT) -ne $env:TEST_LUSHI_PROJECT){throw 'Wrong portable project path'}"
    ].join('\n');
    for(const location of [project,installed]){
      execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
        {...opts,env:{...opts.env,TEST_LUSHI_PROJECT:project,TEST_LUSHI_EXE:join(location,'炉石启动器.exe')}});
    }
  });

test('cold dashboard startup returns while the background Node service still owns inherited handles',
  {skip:process.platform!=='win32'},async t=>{
    const {project,installed}=await builtFixture(t);
    await writeFile(join(project,'worker.js'),[
      "const timer=setInterval(()=>{if(require('fs').existsSync('done'))clearInterval(timer)},100);",
      'setTimeout(()=>clearInterval(timer),8000).unref();'
    ].join('\n'));
    await writeFile(join(project,'scripts','start-isolated.ps1'),[
      'param([switch]$NoBrowser)',
      '$ErrorActionPreference="Stop"',
      '$p=Start-Process -WindowStyle Hidden -WorkingDirectory $env:TEST_PROJECT -FilePath $env:TEST_NODE -ArgumentList worker.js -PassThru -RedirectStandardOutput "$env:TEST_PROJECT/out.log" -RedirectStandardError "$env:TEST_PROJECT/err.log"',
      '[IO.File]::WriteAllText("$env:TEST_PROJECT/worker.pid",[string]$p.Id)'
    ].join('\n'));
    const script=[
      "$ErrorActionPreference='Stop'",...loadLauncher,
      "$start=$type.GetMethod('RunControlScript',[Reflection.BindingFlags]'Static,NonPublic')",
      "try {",
      "  $task=$start.Invoke($null,@($env:TEST_PROJECT,'-NoBrowser'))",
      "  if(!$task.Wait(6000)){throw 'Launcher blocked waiting for the background service'}",
      "  $worker=Get-Process -Id (Get-Content \"$env:TEST_PROJECT/worker.pid\")",
      "} finally {",
      "  [IO.File]::WriteAllText(\"$env:TEST_PROJECT/done\",'')",
      "  if($worker){$null=$worker.WaitForExit(3000)}",
      "}"
    ].join('\n');
    execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
      windowsHide:true,timeout:20000,env:{...process.env,TEST_PROJECT:project,
        TEST_NODE:process.execPath,TEST_LUSHI_EXE:join(installed,'炉石启动器.exe')}});
  });

test('the installed mute checkbox switches the current sandbox and resets for a new instance without showing a window',
  {skip:process.platform!=='win32'},async t=>{
    const {project,installed}=await builtFixture(t);
    const area=join(project,'.local','sandbox'), id=randomUUID();
    await mkdir(area,{recursive:true});
    await writeFile(join(area,'instance-id.txt'),id);
    await writeFile(join(project,'scripts','start-isolated.ps1'),[
      'param([ValidateSet("Mute","Unmute")][string]$SandboxAudio)',
      "$area=Join-Path (Split-Path $PSScriptRoot -Parent) '.local\\sandbox'",
      "$id=[IO.File]::ReadAllText((Join-Path $area 'instance-id.txt')).Trim()",
      '$flag=Join-Path $area "sound-on-$id.flag"',
      "if($SandboxAudio -eq 'Mute'){[IO.File]::Delete($flag)}else{[IO.File]::WriteAllText($flag,'')}"
    ].join('\n'));
    const script=[
      "$ErrorActionPreference='Stop'",...loadLauncher,
      '$f=[Activator]::CreateInstance($type,$true)',
      "$flags=[Reflection.BindingFlags]'Instance,NonPublic'",
      "$type.GetField('root',$flags).SetValue($f,$env:TEST_LUSHI_PROJECT)",
      "$box=$type.GetField('sandboxMute',$flags).GetValue($f)",
      "$sync=$type.GetMethod('RefreshSandboxMute',$flags)",
      "$click=$box.GetType().GetMethod('OnClick',$flags)",
      'function Toggle($expected){$null=$click.Invoke($box,@([EventArgs]::Empty));$until=[DateTime]::UtcNow.AddSeconds(8);do{[Windows.Forms.Application]::DoEvents();Start-Sleep -Milliseconds 25}while (!$box.Enabled -and [DateTime]::UtcNow -lt $until);if(!$box.Enabled -or $box.Checked -ne $expected){throw "wrong mute state"}}',
      'try{$null=$sync.Invoke($f,@());if(!$box.Checked){throw "not muted on first use"};Toggle $false;Toggle $true;Toggle $false;',
      "[IO.File]::WriteAllText((Join-Path $env:TEST_LUSHI_PROJECT '.local\\sandbox\\instance-id.txt'),[guid]::NewGuid().ToString());$null=$sync.Invoke($f,@());if(!$box.Checked){throw 'new instance inherited sound'}}finally{$f.Dispose()}"
    ].join('\n');
    execFileSync('powershell.exe',['-STA','-NoProfile','-NonInteractive','-Command',script],{
      windowsHide:true,env:{...process.env,TEST_LUSHI_EXE:join(installed,'炉石启动器.exe'),TEST_LUSHI_PROJECT:project}});
  });

test('built Windows launcher writes a host-only key bound to its endpoint and the host relay decrypts it',
  {skip:process.platform!=='win32'},async t=>{
    const {project:root,installed}=await builtFixture(t);
    const id=randomUUID(),active=join(root,'.local','launcher','model.json');
    await mkdir(join(root,'.local','launcher'),{recursive:true});
    await writeFile(join(root,'.local','launcher','preset.json'),JSON.stringify({
      provider:'openai',model:'preset-flash',baseURL:'https://preset.example/v1'
    }));
    const script=[
      "$ErrorActionPreference='Stop'",
      ...loadLauncher,
      '$f=[Activator]::CreateInstance($type,$true)',
      "$flags=[Reflection.BindingFlags]'Instance,NonPublic'",
      "function field($name){$type.GetField($name,$flags).GetValue($f)}",
      "if(-not (field 'localModel').Items.Contains('qwen3.5:4b')){throw 'Qwen3.5 4B preset missing'}",
      "$type.GetField('root',$flags).SetValue($f,$env:TEST_LUSHI_ROOT)",
      "$type.GetField('request',$flags).SetValue($f,[guid]$env:TEST_REQUEST_ID)",
      "$null=$type.GetMethod('LoadModel',$flags).Invoke($f,@())",
      "if((field 'provider').SelectedIndex -ne 1 -or (field 'remoteModel').Text -ne 'preset-flash' -or (field 'baseUrl').Text -ne 'https://preset.example/v1' -or (field 'apiKey').Text -or (field 'sealedKey')){throw 'Launcher did not load the keyless preset'}",
      "(field 'provider').SelectedIndex=1",
      "(field 'baseUrl').Text='https://one.example/v1'",
      "(field 'remoteModel').Text='service-id'",
      "(field 'apiKey').Text='fixture-only-key'",
      "$null=$type.GetMethod('SavePendingModel',$flags).Invoke($f,@())",
      "$folder=Join-Path $env:TEST_LUSHI_ROOT '.local\\launcher'",
      "Copy-Item -LiteralPath (Join-Path $folder ('pending-'+$env:TEST_REQUEST_ID+'.json')) -Destination (Join-Path $folder 'model.json')",
      "(field 'provider').SelectedIndex=0",
      "(field 'apiKey').Clear()",
      "try{$null=$type.GetMethod('LoadModel',$flags).Invoke($f,@());if((field 'provider').SelectedIndex -ne 1 -or (field 'remoteModel').Text -ne 'service-id' -or -not (field 'sealedKey')){throw 'saved model was not restored'}}finally{$f.Dispose()}"
    ].join('\n');
    execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-STA','-Command',script],
      {windowsHide:true,env:{...process.env,TEST_LUSHI_EXE:join(installed,'炉石启动器.exe'),
        TEST_LUSHI_ROOT:root,TEST_REQUEST_ID:id}});
    const pending=pendingModelFile(id,active);
    const raw=await readFile(pending,'utf8');
    assert.ok(!raw.includes('fixture-only-key'));
    await activateModel(id,active);
    const read=modelSettingsReader(active);
    assert.equal((await read()).apiKey,'fixture-only-key');
    await writeFile(active,raw.replace('one.example','two.example'));
    await assert.rejects(read(),/Windows/);
  });
