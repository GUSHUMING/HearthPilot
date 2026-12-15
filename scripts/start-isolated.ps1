param([switch]$SandboxOnly,[switch]$NoBrowser,[switch]$SkipLocalModel,[ValidateSet('Show','Hide')][string]$SandboxWindow,[ValidateSet('Mute','Unmute')][string]$SandboxAudio,[switch]$UpdateModelRelay,[switch]$UpdateBattleControls,[switch]$RestartGame,[switch]$StopSandbox,[switch]$LoginBattleNet)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$root=Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $root
if(-not $env:LUSHI_VMWARE_STATE -and (Test-Path -LiteralPath (Join-Path $root '.local\vmware\active-vm.txt') -PathType Leaf)){
    if($SandboxAudio){throw '请在虚拟机的 Windows 音量控件中调整声音。'}
    if($SandboxOnly){$SandboxWindow='Show'}
    $ops=@{NoBrowser=$NoBrowser;LoginBattleNet=$LoginBattleNet;RestartGame=$RestartGame;StopSandbox=$StopSandbox}
    if($SandboxWindow){$ops.SandboxWindow=$SandboxWindow}
    & (Join-Path $PSScriptRoot 'start-vmware-console.ps1') @ops
    exit $LASTEXITCODE
}
if($RestartGame){
    & (Join-Path $PSScriptRoot 'launch-game.ps1') -RestartGame
    exit $LASTEXITCODE
}
if($LoginBattleNet){
    & (Join-Path $PSScriptRoot 'launch-game.ps1') -LoginBattleNet
    exit $LASTEXITCODE
}
if($SandboxOnly -or $SandboxWindow -or $SandboxAudio -or $StopSandbox){
    . (Join-Path $PSScriptRoot 'sandbox-window.ps1')
    $mode=if($StopSandbox){'Stop'}elseif($SandboxAudio){$SandboxAudio}elseif($SandboxWindow){$SandboxWindow}else{'StartHidden'}
    Start-WorkspaceSandbox $root $mode -SkipLocalModel:$SkipLocalModel
    return
}
$port=17842
if($env:LUSHI_DASHBOARD_PORT){$port=[int]$env:LUSHI_DASHBOARD_PORT}
$url="http://127.0.0.1:$port"
function Test-Dashboard {
    try{
        $response=Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 2
        return $response.StatusCode -eq 200 -and $response.Content -match '炉石|天梯'
    }catch{return $false}
}
if(Test-Dashboard){
    $state=$null
    try{$state=Invoke-RestMethod "$url/api/overview" -TimeoutSec 15}
    catch{if($UpdateModelRelay -or $UpdateBattleControls){throw}}
    $requiresUpdate=$state -and (($UpdateModelRelay -and $state.modelRelayVersion -lt 5) -or
        $state.battleControlsVersion -lt 20 -or ($env:LUSHI_VMWARE_STATE -and [int]$state.consoleMirrorVersion -lt 1))
    $idle=$state -and $state.guest.isolated -and -not $state.guest.running -and -not $state.review.running
    if($requiresUpdate -and -not $idle -and ($UpdateModelRelay -or $UpdateBattleControls)){
        throw '请在沙盒已连接且对局和复盘均已结束时更新控制台。'
    }
    if($requiresUpdate -and $idle){
        $listeners=@(Get-NetTCPConnection -State Listen -LocalAddress '127.0.0.1' -LocalPort $port)
        if($listeners.Count -ne 1){throw '无法识别原控制台进程。'}
        $process=Get-Process -Id $listeners[0].OwningProcess
        $null=$process.Handle
        $record=Get-CimInstance Win32_Process -Filter "ProcessId=$($process.Id)"
        $exe=& (Join-Path $PSScriptRoot 'host-node.ps1') -RunningExecutable $record.ExecutablePath
        $expected='"'+$exe+'" dashboard/server.mjs'
        if($record.ExecutablePath -ne $exe -or $record.CommandLine.Trim() -ne $expected){
            throw '端口上的服务与项目启动命令不一致，请检查本机控制台。'
        }
        $css=Invoke-WebRequest -UseBasicParsing -Uri "$url/app.css" -TimeoutSec 3
        $localCss=[IO.File]::ReadAllBytes((Join-Path $root 'dashboard/public/app.css'))
        if([Convert]::ToBase64String($css.RawContentStream.ToArray()) -cne [Convert]::ToBase64String($localCss)){
            throw '端口上的服务与项目控制台文件不一致。'
        }
        $current=Invoke-RestMethod "$url/api/overview" -TimeoutSec 15
        if($current.token -ne $state.token -or -not $current.guest.isolated -or $current.guest.running -or $current.review.running){
            throw '请在沙盒已连接且对局和复盘均已结束时更新控制台。'
        }
        $process.Kill()
        if(-not $process.WaitForExit(5000)){throw '旧版控制台尚未退出。'}
    }
}
if(-not (Test-Dashboard)){
    $exe=& (Join-Path $PSScriptRoot 'host-node.ps1')
    $logPath=if($env:LUSHI_VMWARE_STATE){Join-Path $env:LUSHI_VMWARE_STATE 'dashboard'}else{Join-Path $root '.local\dashboard'}
    $logs=New-Item -ItemType Directory -Path $logPath -Force
    $process=Start-Process -FilePath $exe -ArgumentList 'dashboard/server.mjs' -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logs.FullName 'stdout.log') -RedirectStandardError (Join-Path $logs.FullName 'stderr.log')
    for($i=0;$i -lt 20;$i++){
        if(Test-Dashboard){break}
        if($process.HasExited){throw ('控制台进程已退出，请检查 '+(Join-Path $logPath 'stderr.log'))}
        Start-Sleep -Milliseconds 300
    }
    if(-not (Test-Dashboard)){throw '控制台未在预期端口就绪。'}
}
if(-not $NoBrowser){Start-Process $url}
Write-Output $url
