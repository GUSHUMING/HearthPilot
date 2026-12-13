param([ValidateSet('check','benchmark','doctor','start-model','stop-model','game')][string]$Action='check',[int]$Count=5,[switch]$LocalDesktop)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $root
if($Action -eq 'start-model'){& (Join-Path $PSScriptRoot 'start-model.ps1');exit $LASTEXITCODE}
if($Action -eq 'stop-model'){
    $pidFile=Join-Path $root '.local\ollama-process.json'
    if(Test-Path -LiteralPath $pidFile){
        $record=Get-Content -LiteralPath $pidFile | ConvertFrom-Json
        $modelPid=[int]$record.id
        $proc=Get-Process -Id $modelPid -ErrorAction SilentlyContinue
        if($proc -and $proc.ProcessName -eq 'ollama' -and $proc.StartTime.ToUniversalTime().Ticks -eq $record.startTicks -and $proc.Path -eq $record.path){
            $cmd=(Get-CimInstance Win32_Process -Filter "ProcessId=$modelPid").CommandLine
            if($cmd -match '\bserve\b'){Stop-Process -Id $modelPid;Write-Output '已停止本项目启动的 Ollama 服务。'}
        }
    }
    exit 0
}
$node=Get-ChildItem -Path (Join-Path $root '.local\toolchain\node-v*-win-x64\node.exe') -ErrorAction SilentlyContinue | Select-Object -First 1
if($node){$nodeExe=$node.FullName}else{$nodeExe=(Get-Command node -ErrorAction SilentlyContinue).Source}
if(-not $nodeExe){throw '请先执行 scripts\bootstrap.ps1 安装 Node.js。'}
$common=@('--env-file-if-exists=.env.local')
switch($Action){
    'check' {& $nodeExe @common scripts/model-check.mjs}
    'benchmark' {& $nodeExe @common scripts/model-benchmark.mjs "--count=$Count"}
    'doctor' {& $nodeExe @common scripts/doctor.mjs}
    'game' {
        if($PSBoundParameters.ContainsKey('Count') -and $Count -lt 1){throw '对局数至少为 1。'}
        if($LocalDesktop){
            $env:JEV_LOCAL_DESKTOP='1'
            $gameProcess=Get-Process -Name Hearthstone -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -ne 0 | Select-Object -First 1
            if(-not $gameProcess){throw '请先在本机打开炉石传说。'}
            $env:HEARTHSTONE_LOG_ROOT=Join-Path (Split-Path $gameProcess.Path) 'Logs'
            $tempDir=New-Item -ItemType Directory -Path (Join-Path $root '.local\worker-temp') -Force
            $env:TEMP=$tempDir.FullName
            $env:TMP=$tempDir.FullName
            $desktopNode=Get-Command node.exe -ErrorAction SilentlyContinue
            if($desktopNode){$nodeExe=$desktopNode.Source}
            & $nodeExe @common --input-type=module -e "import * as w from './src/win.mjs'; try {const g=await w.geometry();console.log('炉石客户端',g.width+'×'+g.height)} finally {w.stop()}"
            if($LASTEXITCODE -ne 0){throw '控制器无法读取炉石窗口。'}
            & $nodeExe @common scripts/model-check.mjs
            if($LASTEXITCODE -ne 0){throw '模型自检失败。'}
        }else{
            $machine=Get-CimInstance Win32_ComputerSystem
            if(($machine.Manufacturer+' '+$machine.Model) -notmatch 'VMware|VirtualBox|Virtual Machine|QEMU|KVM|Parallels'){
                throw '在本机桌面进行单局测试时，请添加 -LocalDesktop。'
            }
            & $nodeExe @common scripts/doctor.mjs
            if($LASTEXITCODE -ne 0){throw '虚拟机启动检查失败。'}
        }
        if($LocalDesktop -and $PSBoundParameters.ContainsKey('Count') -and $Count -gt 1){
            $env:JEV_ENABLE_UPSTREAM_VPN='0'
            Write-Output "从已选套牌开始，连续进行 $Count 局天梯对战。"
            & $nodeExe @common runtime/ranked-continuous.mjs "--games=$Count" --local-desktop --no-record
            exit $LASTEXITCODE
        }
        & $nodeExe @common src/await-game.mjs
        if($LASTEXITCODE -ne 0){throw '未检测到新对局，请查看上方日志。'}
        Write-Output '已检测到对局，开始操作。详细日志保存在 runtime/last-game.log。'
        & $nodeExe @common src/loop.mjs *> runtime/last-game.log
        $result=$LASTEXITCODE
        if($result -eq 0){Write-Output '控制器已正常结束。'}else{Write-Output "控制器提前停止，退出码为 $result。请检查 runtime/last-game.log。"}
        exit $result
    }
}
exit $LASTEXITCODE
