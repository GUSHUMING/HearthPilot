import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {upstreamVpnEnabled} from '../src/reconnect.mjs';

test('only VMware guest file explorer windows are eligible to be moved away', {
  skip:process.platform!=='win32'
},()=>{
  const script=`
$ErrorActionPreference='Stop'
class Hs {
  static [string] $windowClass
  static [string] ClassOf([long]$h){return [Hs]::windowClass}
}
$ast=[Management.Automation.Language.Parser]::ParseFile($env:TEST_WORKER_FILE,[ref]$null,[ref]$null)
$definition=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Test-GuestExplorerWindow'},$true)
. ([ScriptBlock]::Create($definition.Extent.Text))
$env:LUSHI_GUEST_KIND='vmware'
[Hs]::windowClass='CabinetWClass'
if(-not (Test-GuestExplorerWindow 11 @{ProcessName='explorer'})){throw 'expected file explorer'}
if(Test-GuestExplorerWindow 11 @{ProcessName='other'}){throw 'unexpected process'}
[Hs]::windowClass='Shell_TrayWnd'
if(Test-GuestExplorerWindow 11 @{ProcessName='explorer'}){throw 'taskbar must stay visible'}
[Hs]::windowClass='CabinetWClass'
$env:LUSHI_GUEST_KIND=''
if(Test-GuestExplorerWindow 11 @{ProcessName='explorer'}){throw 'host windows must stay visible'}
  `;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
    windowsHide:true,env:{...process.env,TEST_WORKER_FILE:fileURLToPath(new URL('../src/input-worker.ps1',import.meta.url))},
  });
});

test('only the dedicated guest console may give up foreground for the game',
  {skip:process.platform!=='win32'},()=>{
  const script=String.raw`
    $ErrorActionPreference='Stop'
    $ast=[Management.Automation.Language.Parser]::ParseFile($env:TEST_WORKER_FILE,[ref]$null,[ref]$null)
    $definition=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Test-GuestControlWindow'},$true)
    . ([ScriptBlock]::Create($definition.Extent.Text))
    function Get-CimInstance {return @{CommandLine=$script:command}}
    $env:LUSHI_GUEST_KIND='vmware'
    $title=-join ((0x66ae,0x5f71,0x20,0xb7,0x20,0x7089,0x77f3,0x5bf9,0x6218,0x53f0)|ForEach-Object{[char]$_})
    $profile=Join-Path $env:LOCALAPPDATA 'Lushi\DashboardEdge'
    $command='msedge.exe --app=http://127.0.0.1:17844/ --user-data-dir="'+$profile+'" --no-first-run'
    $window=@{Id=123;ProcessName='msedge';MainWindowHandle=11;MainWindowTitle=$title}
    if(!(Test-GuestControlWindow 11 $window)){throw 'matching dedicated app'}
    if(Test-GuestControlWindow 12 $window){throw 'another window cannot be minimized'}
    $command=$command.Replace('17844','17842')
    if(Test-GuestControlWindow 11 $window){throw 'another page cannot be minimized'}
    $command=$command.Replace('17842','17844')
    $env:LUSHI_GUEST_KIND=''
    if(Test-GuestControlWindow 11 $window){throw 'host must be left alone'}
  `;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
    windowsHide:true,env:{...process.env,TEST_WORKER_FILE:fileURLToPath(new URL('../src/input-worker.ps1',import.meta.url))}
  });
});

test('input guard requires both foreground and cursor ownership before a press',
  {skip:process.platform!=='win32'},()=>{
  const script=`
    $ErrorActionPreference='Stop'
    class Hs {
      static [long] $fg
      static [long] $cursor
      static [intptr] GetForegroundWindow(){return [intptr][Hs]::fg}
      static [long] RootAtCursor(){return [Hs]::cursor}
    }
    $tokens=$null
    $errors=$null
    $ast=[Management.Automation.Language.Parser]::ParseFile($env:TEST_WORKER_FILE,[ref]$tokens,[ref]$errors)
    if($errors){throw 'worker parse failure'}
    $guard=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Assert-GameTarget'},$true)
    . ([ScriptBlock]::Create($guard.Extent.Text))
    foreach($case in @(@(11,11,$true),@(22,11,$false),@(11,22,$false),@(0,0,$false))){
      [Hs]::fg=$case[0]
      [Hs]::cursor=$case[1]
      $allowed=$true
      try{Assert-GameTarget @{handle=11}}catch{
        if($_.Exception.Message -notlike 'input_target_not_hearthstone*'){throw}
        $allowed=$false
      }
      if($allowed -ne $case[2]){throw 'unexpected input permission'}
    }`;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
    windowsHide:true,env:{...process.env,TEST_WORKER_FILE:fileURLToPath(new URL('../src/input-worker.ps1',import.meta.url))},
  });
});

test('log, launcher and tracker paths are configurable at process startup',()=>{
  const env={...process.env,HEARTHSTONE_LOG_ROOT:'C:/Games/Hearthstone/Logs',BATTLENET_EXE:'C:/Games/Battle.net.exe',HDT_UPDATE_EXE:'C:/Tools/HDT/Update.exe'};
  const out=execFileSync(process.execPath,['--input-type=module','-e',
    "const p=await import('./src/power.mjs');const r=await import('./src/reconnect.mjs');console.log(JSON.stringify([p.LOG_ROOT,r.BNET,r.HDT_UPDATE]))"],{env,encoding:'utf8'});
  assert.deepEqual(JSON.parse(out),[env.HEARTHSTONE_LOG_ROOT,env.BATTLENET_EXE,env.HDT_UPDATE_EXE]);
});

test('Windows rejects a stale projected client before sending mouse-down',
  {skip:process.platform!=='win32'},()=>{
  const script=`
    $ErrorActionPreference='Stop'
    $tokens=$null; $errors=$null
    $ast=[Management.Automation.Language.Parser]::ParseFile($env:TEST_WORKER_FILE,[ref]$tokens,[ref]$errors)
    $guard=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Assert-ClientFrame'},$true)
    . ([ScriptBlock]::Create($guard.Extent.Text))
    $first=@{ok=$true;handle=5;width=1920;height=1080;originX=20;originY=30}
    foreach($case in @(@('width',1280,$false,$false),@('handle',8,$false,$false),@('ok',$false,$false,$false),
                        @('originX',40,$false,$true),@('originX',40,$true,$false),@('originX',20,$true,$true))){
      $live=$first.Clone();$live[$case[0]]=$case[1];$ok=$true
      try{Assert-ClientFrame $first $live -IncludeOrigin:([bool]$case[2])}catch{
        if($_.Exception.Message -ne 'client_geometry_changed_before_input'){throw}
        $ok=$false
      }
      if($ok -ne $case[3]){throw 'unexpected frame permission'}
    }`;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
    windowsHide:true,env:{...process.env,TEST_WORKER_FILE:fileURLToPath(new URL('../src/input-worker.ps1',import.meta.url))},
  });
});

test('the original author VPN automation is disabled unless explicitly enabled',async()=>{
  assert.equal(upstreamVpnEnabled({}),false);
  assert.equal(upstreamVpnEnabled({JEV_ENABLE_UPSTREAM_VPN:'0'}),false);
  assert.equal(upstreamVpnEnabled({JEV_ENABLE_UPSTREAM_VPN:'1'}),true);
  const out=execFileSync(process.execPath,['--input-type=module','-e',
    "const r=await import('./src/reconnect.mjs');r.kickVpn();console.log(await r.vpnInUse())"],
    {env:{...process.env,JEV_ENABLE_UPSTREAM_VPN:'0'},encoding:'utf8'});
  assert.equal(out.trim(),'false');
});
