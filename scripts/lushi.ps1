param([ValidateSet('check','benchmark','doctor','game')][string]$Action='check',[int]$Count=5,[switch]$LocalDesktop)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $root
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
            $deck=if($env:JEV_DECK){$env:JEV_DECK}else{'priest-shadow'}
            $limit=if($PSBoundParameters.ContainsKey('Count')){$Count}else{1}
            & (Join-Path $PSScriptRoot 'start-foreground.ps1') -ProfileName $deck -Count $limit
            exit $LASTEXITCODE
        }
        $machine=Get-CimInstance Win32_ComputerSystem
        if(($machine.Manufacturer+' '+$machine.Model) -notmatch 'VMware|VirtualBox|Virtual Machine|QEMU|KVM|Parallels'){
            throw '在本机桌面运行时，请使用启动器或添加 -LocalDesktop。'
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
