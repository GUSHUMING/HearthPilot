import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';

const helper=fileURLToPath(new URL('../scripts/sandbox-window.ps1',import.meta.url));
test('a late Windows audio stream follows mute, unmute and mute on its own process', {
  skip:process.platform!=='win32'||process.env.LUSHI_TEST_AUDIO!=='1'
},()=>{
  const root=mkdtempSync(join(tmpdir(),'lushi-audio-probe-'));
  try {
    const exe=join(root,'LushiSilentAudioProbe.exe');
    const compiler=join(process.env.WINDIR,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
    execFileSync(compiler,['/nologo','/target:exe','/platform:x64','/main:SandboxSoundProbe','/out:'+exe,
      fileURLToPath(new URL('../launcher/SandboxAudio.cs',import.meta.url)),fileURLToPath(new URL('fixtures/SandboxSoundProbe.cs',import.meta.url))],{windowsHide:true});
    execFileSync(exe,[],{cwd:root,windowsHide:true,timeout:25000});
  } finally { rmSync(root,{recursive:true,force:true}); }
});
function runPowerShell(script,env={}){
  const source="$ErrorActionPreference='Stop'\n$ProgressPreference='SilentlyContinue'\n. $env:LUSHI_WINDOW_HELPER\n"+script;
  const args=['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(source,'utf16le').toString('base64')];
  return execFileSync('powershell.exe',args,{windowsHide:true,encoding:'utf8',env:{...process.env,LUSHI_WINDOW_HELPER:helper,...env}}).trim();
}

test('sandbox commands target only the verified project and closing never starts a sandbox',
  {skip:process.platform!=='win32'},()=>{
    const root=mkdtempSync(join(tmpdir(),'lushi-window-'));
    try{
      const out=runPowerShell(String.raw`
$root=$env:LUSHI_WINDOW_TEST_ROOT
$area=Join-Path $root '.local\sandbox'
$exchange=Join-Path $area 'connection'
New-Item $exchange -ItemType Directory -Force | Out-Null
[IO.File]::WriteAllText((Join-Path $area 'Lushi.wsb'),'<Configuration />')
[IO.File]::WriteAllText((Join-Path $exchange 'guest.json'),'{"address":"10.1.2.3"}')
$ours=[guid]::NewGuid()
$other=[guid]::NewGuid()
$newId=[guid]::NewGuid()
$script:active=@($other,$ours)
$script:sameIp=$false
$script:checks=0
$script:rejectStop=$true
$events=New-Object 'System.Collections.Generic.List[string]'
function Get-Command($Name){ if($Name -ne 'wsb.exe'){throw 'unexpected executable'}; @{Source='test-cli'} }
function Get-CimInstance { @{HypervisorPresent=$true} }
function Invoke-SandboxCli($Cli,$Arguments){
    switch ($Arguments[0]){
        'list' {return @{WindowsSandboxEnvironments=@($script:active | ForEach-Object { @{Id=$_.ToString()} })}}
        'ip' { $ip=if($Arguments[2] -eq $ours -or $script:sameIp){'10.1.2.3'}else{'10.1.2.4'};return @{Networks=@(@{IpV4Address=$ip})} }
        'exec' {
            $identity=[IO.File]::ReadAllText((Join-Path $exchange 'launcher-workspace.id')).Trim()
            if(-not $Arguments[-1].Contains($identity)){throw 'wrong workspace marker'}
            $script:checks++
            if($script:checks -eq 1){return @{ExitCode=2}}
            $code=if($Arguments[2] -eq $ours){0}else{1}
            return @{ExitCode=$code}
        }
        'start' {$events.Add('created');return @{Id=$newId.ToString()} }
        'stop' {
            if($Arguments[2] -ne $ours){throw 'stopped another workspace'}
            if($script:rejectStop){throw 'fixture stop failed'}
            $events.Add('stopped')
            $script:active=@($script:active | Where-Object {$_ -ne $ours})
        }
        default {throw 'unexpected CLI call'}
    }
}
function Set-SandboxSessionWindow($Cli,$InstanceId,$Mode){
    if($InstanceId -eq $other){throw 'touched another workspace window'}
    $events.Add($Mode)
}
function Get-SandboxSessionProcess { 42 }
function Wait-SandboxSoundWorker($Root,$InstanceId,$ViewerId,$SoundOn) {
    if ($InstanceId -eq $other -or $ViewerId -ne 42 -or $SoundOn) {throw 'wrong audio target or initial mode'}
}
$null=Start-WorkspaceSandbox $root StartHidden -SkipLocalModel
if([IO.File]::ReadAllText((Join-Path $area 'instance-id.txt')) -ne $ours){throw 'wrong saved ID'}
$null=Start-WorkspaceSandbox $root Show
$null=Start-WorkspaceSandbox $root Hide
$saved=Join-Path $area 'instance-id.txt'
$discovery=Join-Path $exchange 'guest.json'
try { Start-WorkspaceSandbox $root Stop; throw 'unexpected success' } catch {
    if ($_.Exception.Message -ne 'fixture stop failed') { throw }
}
if(-not [IO.File]::Exists($saved) -or -not [IO.File]::Exists($discovery)){throw 'lost discovery after failed stop'}
$script:rejectStop=$false
$null=Start-WorkspaceSandbox $root Stop
if([IO.File]::Exists($saved) -or [IO.File]::Exists($discovery)){throw 'closed sandbox still discoverable'}
if(@($script:active).Count -ne 1 -or $script:active[0] -ne $other){throw 'wrong sandbox stopped'}
[IO.File]::WriteAllText($discovery,'{"address":"10.1.2.3"}')
[IO.File]::WriteAllText((Join-Path $area 'instance-id.txt'),$other.ToString())
$script:sameIp=$true
$script:active=@($other)
$null=Start-WorkspaceSandbox $root Stop
$null=Start-WorkspaceSandbox $root Hide
$script:active=@()
$null=Start-WorkspaceSandbox $root Stop
$null=Start-WorkspaceSandbox $root Hide
try { Start-WorkspaceSandbox $root Unmute; throw 'unexpected success' } catch {
    if ($_.Exception.Message -notmatch '请先启动') { throw }
}
$null=Start-WorkspaceSandbox $root StartHidden -SkipLocalModel
if(@(Get-ChildItem $exchange -Filter 'workspace-*.tmp').Count){throw 'left a challenge behind'}
$events -join ','
`,{LUSHI_WINDOW_TEST_ROOT:root});
      assert.equal(out,'StartHidden,Show,Hide,stopped,created,StartHidden');
    }finally{rmSync(root,{recursive:true,force:true})}
  });

test('sound opt-in belongs to one sandbox instance and a failed change restores its previous setting',
  {skip:process.platform!=='win32'},()=>{
    const root=mkdtempSync(join(tmpdir(),'lushi-sound-'));
    try{
      const out=runPowerShell(String.raw`
$root=$env:LUSHI_WINDOW_TEST_ROOT
New-Item (Join-Path $root '.local\sandbox') -ItemType Directory -Force | Out-Null
$a=[guid]::NewGuid(); $b=[guid]::NewGuid()
$modes=New-Object 'System.Collections.Generic.List[bool]'
function Get-SandboxSessionProcess { 42 }
function Wait-SandboxSoundWorker($Root,$InstanceId,$ViewerId,$SoundOn) { $modes.Add($SoundOn) }
Set-WorkspaceSandboxSound $root $a Keep
Set-WorkspaceSandboxSound $root $a Unmute
Set-WorkspaceSandboxSound $root $a Keep
Set-WorkspaceSandboxSound $root $b Keep
Set-WorkspaceSandboxSound $root $a Mute
function Wait-SandboxSoundWorker {throw 'device unavailable'}
try { Set-WorkspaceSandboxSound $root $a Unmute } catch { if($_.Exception.Message -ne 'device unavailable'){throw} }
if(Test-Path (Join-Path $root ".local\sandbox\sound-on-$a.flag")){throw 'failed command leaked preference'}
$modes -join ','
`,{LUSHI_WINDOW_TEST_ROOT:root});
      assert.equal(out,'False,True,True,False,False');
    }finally{rmSync(root,{recursive:true,force:true})}
  });

test('audio controls wait for the correct viewer and reuse its existing worker', {skip:process.platform!=='win32'},()=>{
  const root=mkdtempSync(join(tmpdir(),'lushi-sound-worker-'));
  try {
    const out=runPowerShell(String.raw`
$root=$env:LUSHI_WINDOW_TEST_ROOT
$id=[guid]::NewGuid()
$tools=New-Item (Join-Path $root '.local\launcher-tools') -ItemType Directory -Force
$file=Join-Path $tools.FullName SandboxAudio.exe
[IO.File]::WriteAllText($file,'')
$name="Local\LushiAudio-$id-$PID-$((Get-Process -Id $PID).StartTime.ToUniversalTime().Ticks)"
$script:calls=0
function Start-Process($FilePath,$WorkingDirectory,$ArgumentList,$WindowStyle) {
    if($FilePath -ne $file -or $WorkingDirectory -ne $root -or $WindowStyle -ne 'Hidden' -or
       ($ArgumentList -join '-') -ne $name.Substring('Local\LushiAudio-'.Length)) {throw 'wrong worker launch'}
    $script:calls++
    $script:guard=[Threading.Mutex]::new($false,$name)
    $event=[Threading.EventWaitHandle]::OpenExisting($name+'-muted')
    try { [void]$event.Set() } finally { $event.Dispose() }
}
Wait-SandboxSoundWorker $root $id $PID $false
$on=[Threading.EventWaitHandle]::new($true,'ManualReset',$name+'-on')
try { Wait-SandboxSoundWorker $root $id $PID $true } finally { $on.Dispose();$script:guard.Dispose() }
$script:calls
`,{LUSHI_WINDOW_TEST_ROOT:root});
    assert.equal(out,'1');
  } finally {rmSync(root,{recursive:true,force:true})}
});

test('only a RemoteSession with the complete instance ID is selected',
  {skip:process.platform!=='win32'},()=>{
    const out=runPowerShell(String.raw`
$target=[guid]::NewGuid()
$second=[guid]::NewGuid()
function Get-CimInstance($Filter){
    if($Filter -ne "Name='WindowsSandboxRemoteSession.exe'"){throw 'unscoped process lookup'}
    @(
        @{CommandLine='"WindowsSandboxRemoteSession.exe" --id '+$target;ProcessId=42}
        @{CommandLine='"WindowsSandboxRemoteSession.exe" --id "'+$target+'"';ProcessId=43}
        @{CommandLine='"WindowsSandboxRemoteSession.exe" --id '+$second;ProcessId=44}
        @{CommandLine='"WindowsSandboxRemoteSession.exe" --id '+$target+'x';ProcessId=45}
    )
}
@(Get-SandboxSessionProcess $target) -join ','
`);
    assert.equal(out,'42,43');
  });

test('host window visibility changes preserve the connected session without minimizing it',
  {skip:process.platform!=='win32'},()=>{
    const out=runPowerShell(String.raw`
class LushiSandboxWindows {
    static [bool] $visible=$true
    static [bool] $iconic=$false
    static [string] $commands=''
    static [intptr[]] ForProcess([int]$id){ if($id -ne 42){throw 'wrong process'}; return @([intptr]999) }
    static [bool] IsWindowVisible([intptr]$window){ return [LushiSandboxWindows]::visible }
    static [bool] IsIconic([intptr]$window){ return [LushiSandboxWindows]::iconic }
    static [bool] ShowWindowAsync([intptr]$window,[int]$command){
        if($window -ne 999 -or $command -notin 0,5,9){throw 'unexpected show command'}
        [LushiSandboxWindows]::commands += "$command,"
        [LushiSandboxWindows]::visible=($command -ne 0)
        [LushiSandboxWindows]::iconic=$false
        return $true
    }
    static [bool] SetForegroundWindow([intptr]$window){return $true}
}
function Get-SandboxSessionProcess {42}
function Start-Process {throw 'existing desktop must not reconnect'}
$id=[guid]::NewGuid()
Set-SandboxSessionWindow 'test' $id StartHidden
Set-SandboxSessionWindow 'test' $id Show
Set-SandboxSessionWindow 'test' $id Hide
[LushiSandboxWindows]::iconic=$true
Set-SandboxSessionWindow 'test' $id Show
function Get-SandboxSessionProcess {}
Set-SandboxSessionWindow 'test' $id Hide
[LushiSandboxWindows]::commands
`);
    assert.equal(out,'0,5,0,9,');
  });
