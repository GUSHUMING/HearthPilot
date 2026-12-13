# Test the persistent guest on a separate host dashboard until it is ready to replace Sandbox.
param([string]$VmxPath,[switch]$NoBrowser,[switch]$LoginBattleNet,[switch]$RestartGame,
    [switch]$SelectModel,[switch]$LaunchGame,[guid]$Request=[guid]::NewGuid(),[ValidateSet('Show','Hide')][string]$SandboxWindow,[switch]$StopSandbox)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
if($LoginBattleNet -and $RestartGame){throw '请只选择一个炉石操作。'}
$root=Split-Path $PSScriptRoot -Parent
$profile=Join-Path $root '.local\vmware\active-vm.txt'
if(-not $VmxPath){
    $VmxPath=if(Test-Path -LiteralPath $profile -PathType Leaf){[IO.File]::ReadAllText($profile).Trim()}else{'D:\Lushi-VM\Lushi-Windows11\Lushi-Windows11.vmx'}
}
$machine=(Resolve-Path -LiteralPath $VmxPath).Path
if([IO.Path]::GetExtension($machine) -ne '.vmx'){throw '请指定 VMware .vmx 配置文件。'}
$binary=Join-Path $env:ProgramFiles 'VMware\VMware Workstation\vmware.exe'
if(-not (Test-Path -LiteralPath $binary -PathType Leaf)){throw '未找到已安装的 VMware Workstation。'}
$variables=@{
    LUSHI_VMWARE_STATE=Join-Path $root '.local\vmware'
    LUSHI_VMWARE_VMX=$machine
    LUSHI_VMWARE_WORKSTATION=$binary
    LUSHI_DASHBOARD_PORT='17843'
}
$previous=@{}
foreach($name in $variables.Keys){
    $previous[$name]=[Environment]::GetEnvironmentVariable($name)
    [Environment]::SetEnvironmentVariable($name,$variables[$name])
}
try{
    if($SandboxWindow){
        $title=[IO.Path]::GetFileNameWithoutExtension($machine)+' - VMware Workstation'
        # MainWindowHandle excludes hidden windows. Look up the same frame on both paths.
        if(-not ('LushiVmWindow' -as [type])){
            Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class LushiVmWindow {
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, IntPtr cls, string title);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window,int command);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
}
'@
        }
        $windows=@()
        $cursor=[IntPtr]::Zero
        while(($cursor=[LushiVmWindow]::FindWindowEx([IntPtr]::Zero,$cursor,[IntPtr]::Zero,$title)) -ne [IntPtr]::Zero){
            [uint32]$ownerId=0
            [void][LushiVmWindow]::GetWindowThreadProcessId($cursor,[ref]$ownerId)
            if((Get-Process -Id $ownerId -ErrorAction SilentlyContinue).Path -eq $binary){$windows+=$cursor; $targetOwner=$ownerId}
        }
        if($windows.Count -gt 1){throw '发现多个同名 VMware 窗口，无法确定目标。'}
        $show=$SandboxWindow -eq 'Show'
        if(!$windows.Count){
            if(!$show){throw '未找到炉石虚拟机窗口，请确认 VMware 已选中炉石虚拟机。'}
            Start-Process -FilePath $binary -ArgumentList @('-x',('"{0}"' -f $machine)) -WindowStyle Normal
            Write-Output '已请求打开炉石虚拟机。'
            return
        }
        $window=$windows[0]
        $command=if(!$show){0}elseif([LushiVmWindow]::IsIconic($window)){9}else{5}
        [void][LushiVmWindow]::ShowWindowAsync($window,$command)
        for($i=0;$i -lt 40;$i++){
            Start-Sleep -Milliseconds 75
            [uint32]$currentOwner=0
            [void][LushiVmWindow]::GetWindowThreadProcessId($window,[ref]$currentOwner)
            if($currentOwner -ne $targetOwner){throw 'VMware 窗口已变化，请重试。'}
            if([LushiVmWindow]::IsWindowVisible($window) -ne $show){continue}
            if($show){
                if([LushiVmWindow]::IsIconic($window)){continue}
                [void][LushiVmWindow]::SetForegroundWindow($window)
                Write-Output '已显示炉石虚拟机。'
            }else{Write-Output '已隐藏虚拟机窗口，虚拟机仍在后台运行。'}
            return
        }
        throw 'VMware 未完成窗口切换，请重试。'
    }
    if($StopSandbox){
        $vmrun=Join-Path (Split-Path $binary) 'vmrun.exe'
        $running=@(& $vmrun -T ws list)
        if($LASTEXITCODE -ne 0){throw '无法确认虚拟机电源状态。'}
        if($machine -notin $running){Write-Output '炉石虚拟机已关闭。';return}
        & (Join-Path $PSScriptRoot 'start-isolated.ps1') -NoBrowser | Out-Null
        $info=Invoke-RestMethod 'http://127.0.0.1:17843/api/overview' -TimeoutSec 15
        if(-not $info.guest.isolated -or $info.guest.running -or $info.review.running -or $info.guest.readinessCode -notin @('ready','game_window')){
            throw '虚拟机暂时无法安全关机。请先结束批次并回到套牌页，或正常退出炉石。'
        }
        $id=[guid]::NewGuid().ToString()
        $receipt=Join-Path $env:LUSHI_VMWARE_STATE "connection\launch-$id.json"
        try{
            [IO.File]::WriteAllText($receipt,'{"shutdown":true}')
            $node=& (Join-Path $PSScriptRoot 'host-node.ps1')
            & $node (Join-Path $PSScriptRoot 'request-game.mjs') $id
            if($LASTEXITCODE -ne 0){throw '虚拟机未接受关机请求。'}
            $until=(Get-Date).AddMinutes(5)
            while((Get-Date) -lt $until){
                $running=@(& $vmrun -T ws list)
                if($LASTEXITCODE -eq 0 -and $machine -notin $running){Write-Output '炉石虚拟机已正常关机。';return}
                $reply=$null
                try{$reply=[IO.File]::ReadAllText($receipt)|ConvertFrom-Json}catch{}
                if($reply.state -eq 'error'){throw $reply.message}
                Start-Sleep -Seconds 1
            }
            throw '虚拟机尚未完成关机。请查看 VMware 窗口内的 Windows 提示。'
        }finally{if(Test-Path -LiteralPath $receipt){Remove-Item -LiteralPath $receipt -ErrorAction SilentlyContinue}}
    }
    & (Join-Path $PSScriptRoot 'start-isolated.ps1') -NoBrowser:($NoBrowser -or $LoginBattleNet -or $RestartGame -or $SelectModel -or $LaunchGame)
    if(!$LaunchGame -and ($LoginBattleNet -or $RestartGame) -and (Test-Path -LiteralPath $profile -PathType Leaf) -and
        [IO.File]::ReadAllText($profile).Trim() -eq $machine){
        $url='http://127.0.0.1:17843'
        $info=Invoke-RestMethod "$url/api/overview" -TimeoutSec 15
        if($info.consoleMirrorVersion -ge 1){
            if($LoginBattleNet -and $info.guest.isolated){
                & (Join-Path $PSScriptRoot 'start-vmware-console.ps1') -VmxPath $machine -SandboxWindow Show | Out-Null
            }
            $action=if($LoginBattleNet){'sandbox/start'}else{'game/restart'}
            $headers=@{Origin=$url;'X-Lushi-Token'=$info.token}
            $result=Invoke-RestMethod "$url/api/$action" -Method Post -ContentType 'application/json' -Body '{}' -Headers $headers -TimeoutSec 20
            Write-Output $result.message
            return
        }
    }
    if($LoginBattleNet -or $RestartGame -or $SelectModel -or $LaunchGame){
        & (Join-Path $PSScriptRoot 'launch-game.ps1') -LoginBattleNet:$LoginBattleNet -RestartGame:$RestartGame -SelectModel:$SelectModel -Request $Request
        exit $LASTEXITCODE
    }
}finally{
    foreach($name in $previous.Keys){
        if($null -eq $previous[$name]){Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue}
        else{[Environment]::SetEnvironmentVariable($name,$previous[$name])}
    }
}
