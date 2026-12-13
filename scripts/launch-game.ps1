# Entry point for the desktop launcher. All game processes are started inside the guest.
param([guid]$Request = [guid]::NewGuid(), [switch]$SelectModel, [switch]$RestartGame, [switch]$LoginBattleNet)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$root=Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $root
if(-not $env:LUSHI_VMWARE_STATE -and (Test-Path -LiteralPath (Join-Path $root '.local\vmware\active-vm.txt') -PathType Leaf)){
    & (Join-Path $PSScriptRoot 'start-vmware-console.ps1') -LaunchGame -Request $Request -SelectModel:$SelectModel -LoginBattleNet:$LoginBattleNet -RestartGame:$RestartGame
    exit $LASTEXITCODE
}
$receipt=$null
$pending=Join-Path $root ".local\launcher\pending-$Request.json"
$modelFile=if($SelectModel){$pending}else{Join-Path $root '.local\launcher\model.json'}
$port=17842
if($env:LUSHI_DASHBOARD_PORT){$port=[int]$env:LUSHI_DASHBOARD_PORT}
$vmware=[bool]$env:LUSHI_VMWARE_STATE
$area=if($vmware){$env:LUSHI_VMWARE_STATE}else{Join-Path $root '.local\sandbox'}
$environment=if($vmware){'炉石虚拟机'}else{'炉石沙盒'}
function Wait-GuestConnection {
    $until=(Get-Date).AddMinutes($(if($vmware){10}else{3}))
    while((Get-Date) -lt $until){
        try{$info=Invoke-RestMethod "http://127.0.0.1:$port/api/overview" -TimeoutSec 10}catch{$info=$null}
        if($info.guest.isolated){return $info}
        Start-Sleep -Seconds 2
    }
    throw "未能连接${environment}。请查看虚拟桌面和控制台的启动提示，再点「重试」。"
}
if($RestartGame -or $LoginBattleNet){
    try{
        if($LoginBattleNet){
            if($vmware){
                Start-Process -FilePath $env:LUSHI_VMWARE_WORKSTATION -ArgumentList @('-x',('"{0}"' -f $env:LUSHI_VMWARE_VMX)) -WindowStyle Normal
            }else{
                if(-not (Test-Path -LiteralPath '.local/sandbox/Lushi.wsb' -PathType Leaf)){
                    & (Join-Path $PSScriptRoot 'prepare-sandbox.ps1') | Out-Null
                } else { & (Join-Path $PSScriptRoot 'prepare-sandbox.ps1') -SeedOnly | Out-Null }
                & (Join-Path $PSScriptRoot 'start-isolated.ps1') -NoBrowser | Out-Null
                & (Join-Path $PSScriptRoot 'start-isolated.ps1') -SandboxWindow Show -SkipLocalModel | Out-Null
            }
            $info=Wait-GuestConnection
        } else { $info=Invoke-RestMethod "http://127.0.0.1:$port/api/overview" -TimeoutSec 10 }
        if(-not $info.guest.isolated){throw "请先打开${environment}。"}
        if($info.guest.running){
            if($LoginBattleNet){Write-Output "炉石正在对战，${environment}窗口已打开。";exit 0}
            throw '对局批次正在运行。请先停止续局，等本局结算后再重启。'
        }
        if($LoginBattleNet -and $info.guest.ready){Write-Output '炉石已登录，套牌页已就绪。';exit 0}
        if($RestartGame -and -not $vmware){& (Join-Path $PSScriptRoot 'prepare-sandbox.ps1') -SeedOnly | Out-Null}
        $receipt=Join-Path $area "connection\launch-$Request.json"
        $payload=if($LoginBattleNet){'{"loginBattleNet":true}'}else{'{"restartGame":true}'}
        [IO.File]::WriteAllText($receipt,$payload)
        $exe=& (Join-Path $PSScriptRoot 'host-node.ps1')
        & $exe (Join-Path $PSScriptRoot 'request-game.mjs') $Request
        if($LASTEXITCODE -ne 0){throw "${environment}未接受请求，请稍后重试。"}
        $waitSeconds=if($LoginBattleNet){930}else{155}
        $until=(Get-Date).AddSeconds($waitSeconds)
        while((Get-Date) -lt $until){
            try{$reply=[IO.File]::ReadAllText($receipt) | ConvertFrom-Json}catch{$reply=$null}
            if($reply.state -eq 'deck_ready'){
                if($LoginBattleNet){Write-Output '炉石已登录，套牌页已就绪。'}
                else{Write-Output '炉石已重启，可以开始狂野对局。'}
                exit 0
            }
            if($reply.state -in 'error','waiting'){throw $reply.message}
            Start-Sleep -Milliseconds 500
        }
        if($LoginBattleNet){throw "等待炉石登录超时，请检查${environment}里的战网提示，再点「登录战网」。"}
        throw "${environment}未确认重启完成，请检查游戏窗口。"
    }catch{[Console]::Error.WriteLine($_.Exception.Message);exit 1}
    finally{if($receipt){Remove-Item -LiteralPath $receipt -ErrorAction SilentlyContinue}}
}
function Update-GuestModelRelay {
    & (Join-Path $PSScriptRoot 'prepare-sandbox.ps1') -SeedOnly | Out-Null
    . (Join-Path $PSScriptRoot 'sandbox-window.ps1')
    $cli=(Get-Command wsb.exe -ErrorAction Stop).Source
    $area=Join-Path $root '.local\sandbox'
    $list=Invoke-SandboxCli $cli @('list')
    $ids=@($list.WindowsSandboxEnvironments | Where-Object Id | ForEach-Object {[guid]$_.Id})
    $instance=Find-WorkspaceSandbox $cli $area $ids
    if(-not $instance){throw '未找到当前工作区的沙盒。'}
    $id=[guid]::NewGuid()
    $path=Join-Path $area "connection\launch-$id.json"
    [IO.File]::WriteAllText($path,'{"updateModelRelay":true}')
    try {
        $command="powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File C:\LushiSeed\vm\launch-game.ps1 -Request $id"
        $result=Invoke-SandboxCli $cli @('exec','--id',$instance.ToString(),'-r','ExistingLogin','-c',$command)
        $report=[IO.File]::ReadAllText($path) | ConvertFrom-Json
        if($report.state -eq 'error'){throw $report.message}
        if($result.ExitCode -ne 0 -or $report.state -ne 'model_relay_ready'){throw '沙盒未报告模型中继更新结果。'}
    } finally { Remove-Item -LiteralPath $path -ErrorAction SilentlyContinue }
}
try{
    $provider='ollama'
    $localTag=$null
    if($SelectModel -or (Test-Path -LiteralPath $modelFile)){
        $selection=[IO.File]::ReadAllText($modelFile) | ConvertFrom-Json
        $provider=$selection.provider
        if($provider -eq 'ollama'){$localTag=$selection.model}
        if($provider -notin 'ollama','openai'){throw '模型设置无效，请重新选择。'}
    }
    if(-not $vmware){
    $config=Join-Path $root '.local\sandbox\Lushi.wsb'
    $wsb=if(Test-Path -LiteralPath $config){([xml](Get-Content -LiteralPath $config -Raw)).Configuration}
    if($wsb.MemoryInMB -ne '8192' -or
       @($wsb.MappedFolders.MappedFolder.SandboxFolder) -notcontains 'C:\HearthstoneSeed' -or
       (-not (Test-Path '.local\sandbox\seed\src\qwen-decision.mjs')) -or
       (-not (Test-Path '.local\sandbox\seed\src\game-decks.mjs')) -or
       (-not (Test-Path '.local\sandbox\seed\decks\warrior-control\strategy.md')) -or
       (-not (Test-Path '.local\sandbox\seed\vm\launch-game.ps1')) -or
       (-not (Test-Path '.local\sandbox\seed\decks\priest-shadow\mulligan.json')) -or
       (-not (Test-Path '.local\sandbox\seed\vm\batch-driver.mjs')) -or
       (-not (Test-Path '.local\sandbox\seed\vm\batch-evidence.mjs'))){
        Write-Output '正在准备 8 GB 沙盒及独立游戏文件……'
        & (Join-Path $PSScriptRoot 'prepare-sandbox.ps1') -MemoryMB 8192 | Out-Null
    }
    }
    Write-Output '正在启动本机控制台和模型服务……'
    & (Join-Path $PSScriptRoot 'start-isolated.ps1') -NoBrowser | Out-Null
    $exe=& (Join-Path $PSScriptRoot 'host-node.ps1')
    if($SelectModel){
        $overview=Invoke-RestMethod "http://127.0.0.1:$port/api/overview" -TimeoutSec 15
        if($overview.modelSelectionVersion -ne 1){throw '目前开启的是旧版控制台，请关闭旧控制台服务後重开启动器。'}
        if($overview.guest.running){throw "$environment 正在对战，请在这批结束后切换模型。"}
    }
    if($provider -eq 'ollama'){& (Join-Path $PSScriptRoot 'start-model.ps1') -KeepAlive '2m' -Model $localTag | Out-Null}
    if($SelectModel){
        Write-Output '正在测试所选模型的连接与决策格式……'
        & $exe (Join-Path $PSScriptRoot 'check-launch-model.mjs') $Request
        if($LASTEXITCODE -ne 0){exit 1}
    }
    Write-Output "正在连接$environment……"
    if($vmware){
        $current=Invoke-RestMethod "http://127.0.0.1:$port/api/overview" -TimeoutSec 15
        if(-not $current.guest.isolated){
            Start-Process -FilePath $env:LUSHI_VMWARE_WORKSTATION -ArgumentList @('-x',('"{0}"' -f $env:LUSHI_VMWARE_VMX)) -WindowStyle Normal
        }
    }else{
        & (Join-Path $PSScriptRoot 'start-isolated.ps1') -SandboxOnly -SkipLocalModel | Out-Null
    }
    $info=Wait-GuestConnection
    if($info.battleControlsVersion -lt 12 -and -not $info.guest.running -and -not $info.review.running){
        & (Join-Path $PSScriptRoot 'start-isolated.ps1') -NoBrowser -UpdateBattleControls | Out-Null
        $info=Invoke-RestMethod "http://127.0.0.1:$port/api/overview" -TimeoutSec 15
    }
    $needsQwenRelay=$provider -eq 'ollama' -and $localTag -match '^(library/)?qwen3\.5:4b($|-)'
    $needsDeepSeekRelay=$provider -eq 'openai' -and $selection.model -match 'deepseek'
    if((($needsQwenRelay -and $info.modelRelayVersion -lt 4) -or ($needsDeepSeekRelay -and $info.modelRelayVersion -lt 5)) -and -not $info.guest.running){
        & (Join-Path $PSScriptRoot 'start-isolated.ps1') -NoBrowser -UpdateModelRelay | Out-Null
        $info=Invoke-RestMethod "http://127.0.0.1:$port/api/overview" -TimeoutSec 15
    }
    if($needsDeepSeekRelay -and $info.guest.modelRelayVersion -lt 5 -and -not $info.guest.running -and -not $info.review.running){
        if($vmware){throw '虚拟机尚未加载新版模型中继。'}
        Update-GuestModelRelay
        $info=Invoke-RestMethod "http://127.0.0.1:$port/api/overview" -TimeoutSec 15
        if($info.guest.modelRelayVersion -lt 5){throw '沙盒尚未加载新版模型中继。'}
    }
    if($SelectModel){
        $origin="http://127.0.0.1:$port"
        $needsCurrentRelay=$needsDeepSeekRelay
        if($provider -eq 'ollama' -and $info.ollamaRoutingVersion -ne 1){
            $verified=[IO.File]::ReadAllText($pending) | ConvertFrom-Json
            $needsCurrentRelay=$verified.ollamaPort -eq 11434 -or $localTag -match '^(library/)?qwen3\.5:4b($|-)'
        }
        if($needsQwenRelay){$needsCurrentRelay=$true}
        if($needsCurrentRelay -and $info.modelRelayVersion -lt 4){
            & (Join-Path $PSScriptRoot 'start-isolated.ps1') -NoBrowser -UpdateModelRelay | Out-Null
            $info=Invoke-RestMethod "$origin/api/overview" -TimeoutSec 15
            if($info.modelRelayVersion -lt 4){throw '本机控制台尚未加载新版模型设置。'}
        }
        $payload=@{request=$Request.ToString()} | ConvertTo-Json -Compress
        Invoke-RestMethod "$origin/api/model/activate" -Method Post -Headers @{Origin=$origin;'X-Lushi-Token'=$info.token} -ContentType 'application/json' -Body $payload -TimeoutSec 20 | Out-Null
        Write-Output "所选模型已应用至$environment。"
    }
    $id=$Request
    $receipt=Join-Path $area "connection\launch-$id.json"
    [IO.File]::WriteAllText($receipt,'{}')
    & $exe (Join-Path $PSScriptRoot 'request-game.mjs') $id
    if($LASTEXITCODE -ne 0){throw "$environment 无法接收游戏请求。请在控制台检查连接状态。"}
    $until=(Get-Date).AddSeconds(35)
    $previous=''
    while((Get-Date) -lt $until){
        try{$reply=[IO.File]::ReadAllText($receipt)|ConvertFrom-Json}catch{$reply=$null}
        if($reply.state -and $reply.state -ne $previous){
            $previous=$reply.state
            Write-Output ($environment+" "+$reply.memoryGiB+" GiB | "+$reply.message)
            if($previous -eq 'ready'){exit 0}
            if($previous -in 'error','waiting'){exit 1}
            $until=(Get-Date).AddMinutes(9)
        }
        Start-Sleep -Milliseconds 900
    }
    throw "$environment 尚未报告游戏窗口。请查看战网提示，然后重试。"
}catch{Write-Output $_.Exception.Message;exit 1}
finally{
    if($receipt -and (Test-Path -LiteralPath $receipt)){Remove-Item -LiteralPath $receipt}
    if($SelectModel -and (Test-Path -LiteralPath $pending)){Remove-Item -LiteralPath $pending}
}
