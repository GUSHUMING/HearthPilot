import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

test('VMware hide removes the frame and show restores it without launching a second process',{
  skip:process.platform!=='win32'
},async t=>{
  const root=await mkdtemp(join(tmpdir(),'lushi-vm-frame-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const workstation=join(root,'VMware','VMware Workstation');
  await mkdir(workstation,{recursive:true});
  await writeFile(join(workstation,'vmware.exe'),'');
  await writeFile(join(root,'fixture.vmx'),'');
  const script=`
    $ErrorActionPreference='Stop'
    class LushiVmWindow {
      static [bool]$visible=$true
      static [bool]$minimized=$true
      static [bool]$present=$true
      static [intptr] FindWindowEx([intptr]$parent,[intptr]$after,[intptr]$cls,[string]$title){
        if($after -ne [intptr]::Zero -or ![LushiVmWindow]::present -or $title -ne 'fixture - VMware Workstation'){return 0}
        return 42
      }
      static [int] GetWindowThreadProcessId([intptr]$h,[ref]$owner){$owner.Value=[uint32]77;return 1}
      static [bool] ShowWindowAsync([intptr]$h,[int]$cmd){
        if($h -ne [intptr]42 -or $cmd -notin 0,5,9){throw 'wrong frame or command'}
        [LushiVmWindow]::visible=$cmd -ne 0
        if($cmd -eq 9){[LushiVmWindow]::minimized=$false}
        return $true
      }
      static [bool] IsWindowVisible([intptr]$h){return [LushiVmWindow]::visible}
      static [bool] IsIconic([intptr]$h){return [LushiVmWindow]::minimized}
      static [bool] SetForegroundWindow([intptr]$h){return $true}
    }
    function Get-Process($Id){if($Id -eq 77){[pscustomobject]@{Path=$binary}}}
    function Start-Process {throw 'unexpected new instance'}
    foreach($mode in 'Hide','Hide','Show','Hide','Show'){
      & $env:TEST_VMWARE_ENTRY -VmxPath $env:TEST_VMX_PATH -SandboxWindow $mode
      if([LushiVmWindow]::visible -ne ($mode -eq 'Show')){throw 'visibility mismatch'}
    }
    [LushiVmWindow]::present=$false
    $failed=$false
    try { & $env:TEST_VMWARE_ENTRY -VmxPath $env:TEST_VMX_PATH -SandboxWindow Hide } catch { $failed=$true }
    if(!$failed){throw 'missing frame reported as hidden'}
  `;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',script],{
    windowsHide:true,timeout:15000,env:{...process.env,ProgramFiles:root,TEST_VMX_PATH:join(root,'fixture.vmx'),
      TEST_VMWARE_ENTRY:fileURLToPath(new URL('../scripts/start-vmware-console.ps1',import.meta.url))}
  });
});

test('VMware game write repair grants the current user modify access to the local copy',{
  skip:process.platform!=='win32'
},async t=>{
  const game=await mkdtemp(join(tmpdir(),'lushi-game-acl-'));
  t.after(()=>rm(game,{recursive:true,force:true}));
  await mkdir(join(game,'Data'));
  await writeFile(join(game,'Hearthstone.exe'),'fixture');
  const script=`
    $ErrorActionPreference='Stop'
    $ProgressPreference='SilentlyContinue'
    $parseErrors=$null
    $ast=[Management.Automation.Language.Parser]::ParseFile($env:TEST_VMWARE_BOOT,[ref]$null,[ref]$parseErrors)
    if($parseErrors){throw 'invalid guest bootstrap'}
    $repair=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Grant-GameWriteAccess'},$true)
    . ([ScriptBlock]::Create($repair.Extent.Text))
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
    Grant-GameWriteAccess $env:TEST_GAME_COPY $sid.Value
    $acl=[IO.Directory]::GetAccessControl((Join-Path $env:TEST_GAME_COPY 'Data'))
    $rules=$acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
    if(-not ($rules | Where-Object { $_.IdentityReference -eq $sid -and $_.AccessControlType -eq 'Allow' -and ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Modify) -eq [Security.AccessControl.FileSystemRights]::Modify })){
      throw 'game data directory did not get modify access'
    }
  `;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
    windowsHide:true,env:{...process.env,TEST_GAME_COPY:game,TEST_VMWARE_BOOT:fileURLToPath(new URL('../vm/vmware-boot.ps1',import.meta.url))}
  });
});

test('the VMware console restores the calling shell after a failed restart',{
  skip:process.platform!=='win32'
},async t=>{
  const root=await mkdtemp(join(tmpdir(),'lushi-vmware-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const scripts=join(root,'scripts'),workstation=join(root,'VMware','VMware Workstation');
  await mkdir(scripts);
  await mkdir(workstation,{recursive:true});
  await writeFile(join(workstation,'vmware.exe'),'');
  await writeFile(join(root,'test.vmx'),'');
  const entry=join(scripts,'start-vmware-console.ps1');
  await copyFile(new URL('../scripts/start-vmware-console.ps1',import.meta.url),entry);
  await writeFile(join(scripts,'start-isolated.ps1'),`param([switch]$NoBrowser)
if (-not $NoBrowser -or $env:LUSHI_DASHBOARD_PORT -ne '17843' -or -not $env:LUSHI_VMWARE_STATE) { throw 'wrong VMware preview environment' }
`);
  await writeFile(join(scripts,'launch-game.ps1'),`param([switch]$LoginBattleNet,[switch]$RestartGame)
if (-not $RestartGame -or $LoginBattleNet -or $env:LUSHI_VMWARE_VMX -ne $env:TEST_VMX_PATH) { throw 'wrong restart request' }
exit 19
`);
  const script=`
    $ErrorActionPreference='Stop'
    $ProgressPreference='SilentlyContinue'
    Remove-Item Env:LUSHI_VMWARE_STATE -ErrorAction SilentlyContinue
    $env:LUSHI_DASHBOARD_PORT='17842'
    & $env:TEST_VMWARE_ENTRY -VmxPath $env:TEST_VMX_PATH -RestartGame
    if($LASTEXITCODE -ne 19){throw 'restart failure was lost'}
    if(Test-Path Env:LUSHI_VMWARE_STATE){throw 'VMware discovery leaked into the calling shell'}
    if($env:LUSHI_DASHBOARD_PORT -ne '17842'){throw 'original port was lost'}
  `;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',script],{
    windowsHide:true,env:{...process.env,ProgramFiles:root,TEST_VMWARE_ENTRY:entry,TEST_VMX_PATH:join(root,'test.vmx')}
  });
});

test('first-time game discovery respects a custom path and falls back to the standard install', {
  skip:process.platform!=='win32'
},()=>{
  const script=`
    $ErrorActionPreference='Stop'
    $ProgressPreference='SilentlyContinue'
    $tokens=$null
    $errors=$null
    $ast=[Management.Automation.Language.Parser]::ParseFile($env:TEST_PREPARE,[ref]$tokens,[ref]$errors)
    if($errors){throw 'invalid script'}
    $resolver=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Resolve-GameSource'},$true)
    . ([ScriptBlock]::Create($resolver.Extent.Text))
    $env:ProgramFiles='C:\\example'
    [Environment]::SetEnvironmentVariable('ProgramFiles(x86)', 'C:\\example86')
    function Test-Path($LiteralPath,$PathType){$LiteralPath -in 'C:\\custom\\Hearthstone.exe','C:\\example\\Hearthstone\\Hearthstone.exe'}
    if ((Resolve-GameSource 'C:\\custom') -ne 'C:\\custom'){throw 'custom location ignored'}
    if ((Resolve-GameSource '') -ne 'C:\\example\\Hearthstone'){throw 'default location not found'}
    try { Resolve-GameSource 'C:\\missing'; throw 'invalid path accepted' } catch { if ($_.Exception.Message -notlike '*-GameSource*'){throw} }
    exit 0
  `;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
    windowsHide:true,env:{...process.env,TEST_PREPARE:fileURLToPath(new URL('../scripts/prepare-sandbox.ps1',import.meta.url))}
  });
});

test('sandbox bootstrap passes unattended install arguments only to a signed Blizzard installer', {
  skip:process.platform!=='win32'
},()=>{
  const script=String.raw`
    $ErrorActionPreference='Stop'
    $ProgressPreference='SilentlyContinue'
    $tokens=$null
    $errors=$null
    $ast=[Management.Automation.Language.Parser]::ParseFile($env:TEST_SANDBOX_BOOT,[ref]$tokens,[ref]$errors)
    if($errors){throw 'invalid script'}
    $functionAst=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Install-BattleNet'},$true)
    . ([ScriptBlock]::Create($functionAst.Extent.Text))
    [Environment]::SetEnvironmentVariable('ProgramFiles(x86)','C:\Program Files (x86)')
    $installer='C:\Lushi\Battle.net-Setup.exe'
    $script:signature='HashMismatch'
    $script:launches=0
    function Get-AuthenticodeSignature($LiteralPath){
      if($LiteralPath -ne $installer){throw 'wrong installation package'}
      @{Status=$script:signature;SignerCertificate=@{Subject='O="Blizzard Entertainment, Inc."'}}
    }
    function Start-Process($FilePath,$ArgumentList){
      if($FilePath -ne $installer -or ($ArgumentList -join ' ') -ne '--lang=zhCN --installpath="C:\Program Files (x86)\Battle.net"'){
        throw 'wrong executable or unattended command line'
      }
      $script:launches++
    }
    try{Install-BattleNet $installer;throw 'unsigned installer was accepted'}catch{
      if($_.Exception.Message -notmatch '签名校验失败'){throw}
    }
    if($script:launches){throw 'unsigned installer ran'}
    $script:signature='Valid'
    Install-BattleNet $installer
    if($script:launches -ne 1){throw 'setup was not launched exactly once'}
  `;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
    windowsHide:true,env:{...process.env,TEST_SANDBOX_BOOT:fileURLToPath(new URL('../vm/sandbox-boot.ps1',import.meta.url))}
  });
});

test('sandbox copies the read-only game seed onto a native game path before the controller starts',async()=>{
  const [prepare,boot,launch]=await Promise.all([
    readFile(new URL('../scripts/prepare-sandbox.ps1',import.meta.url),'utf8'),
    readFile(new URL('../vm/sandbox-boot.ps1',import.meta.url),'utf8'),
    readFile(new URL('../scripts/launch-game.ps1',import.meta.url),'utf8'),
  ]);
  const mapping=prepare.match(/Add-Mapping \$gameCopy '([^']+)' '(true|false)'/);
  assert.ok(mapping,'game source mapping missing');
  assert.equal(mapping[2],'true');
  assert.ok(launch.includes(`-notcontains '${mapping[1]}'`),'an existing mapped-executable profile must be refreshed');
  const game=String.raw`C:\Games\Hearthstone`;
  assert.notEqual(mapping[1],game,'a game executable launched from the mapped folder inherits low integrity');
  const copy=boot.indexOf(`Copy-GuestTree '${mapping[1]}' '${game}' @('/XD','Logs')`);
  assert.ok(copy>=0,'the guest needs local binaries and fresh game logs');
  assert.ok(copy<boot.indexOf('vm/guest-service.mjs'));
  assert.match(boot,/robocopy\.exe[^\r\n]*\/COPY:DT\b/);
});

test('the Battle.net login flow waits for the game to open and retries the official launch command', {
  skip:process.platform!=='win32'
},()=>{
  const script=String.raw`
    $ErrorActionPreference='Stop'
    $tokens=$null
    $errors=$null
    $ast=[Management.Automation.Language.Parser]::ParseFile($env:TEST_GUEST_LAUNCH,[ref]$tokens,[ref]$errors)
    if($errors){throw 'invalid script'}
    $functionAst=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Open-GameWindow'},$true)
    . ([ScriptBlock]::Create($functionAst.Extent.Text))
    [Environment]::SetEnvironmentVariable('ProgramFiles(x86)','C:\fixture')
    $receipt='fixture-receipt'
    $script:seconds=0
    $script:gameAt=1000
    $script:cancelAt=1000
    $events=New-Object 'System.Collections.Generic.List[string]'
    function Get-Date { [datetime]::MinValue.AddSeconds($script:seconds) }
    function Start-Sleep($Seconds) { $script:seconds+=$Seconds }
    function Game-Window { $script:seconds -ge $script:gameAt }
    function Get-Process { }
    function Report($state,$message) { $events.Add($state) }
    function Test-Path($LiteralPath,$PathType){
      if($LiteralPath -eq $receipt){return $script:seconds -lt $script:cancelAt}
      if($LiteralPath -like '*\Battle.net Launcher.exe'){return $script:seconds -ge 4}
      return $true
    }
    function Start-Process($FilePath,$WorkingDirectory,$ArgumentList,$WindowStyle){
      if($FilePath -like '*\Hearthstone Beta Launcher.exe'){$events.Add('open-login');return}
      if($FilePath -ne 'C:\fixture\Battle.net\Battle.net.exe' -or $ArgumentList -ne '"--exec=launch WTCG"' -or $WindowStyle -ne 'Hidden'){
        throw 'unexpected follow-up command'
      }
      $events.Add('launch-game')
      $script:gameAt=$script:seconds+4
    }
    if(-not (Open-GameWindow -LoginBattleNet)){throw 'game did not open'}
    if(($events -join ',') -ne 'setup,open-login,login,launch-game'){throw ($events -join ',')}
    $events.Clear()
    if(-not (Open-GameWindow -LoginBattleNet) -or $events.Count){throw 'relaunched an open game'}
    $script:seconds=0
    $script:gameAt=1000
    $script:cancelAt=2
    if((Open-GameWindow -LoginBattleNet) -or ($events -join ',') -ne 'setup'){throw 'continued after cancellation'}
  `;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{
    windowsHide:true,env:{...process.env,TEST_GUEST_LAUNCH:fileURLToPath(new URL('../vm/launch-game.ps1',import.meta.url))}
  });
});
