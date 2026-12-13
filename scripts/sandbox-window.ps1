# Dot-sourced by start-isolated.ps1. All window operations target a verified
# workspace instance and its own WindowsSandboxRemoteSession process.
. (Join-Path $PSScriptRoot 'sandbox-audio.ps1')
function Invoke-SandboxCli($Cli, [string[]]$Arguments) {
    $output = & $Cli @Arguments --raw | Out-String
    if ($LASTEXITCODE -ne 0) { throw "Windows Sandbox 命令失败（$($Arguments[0])）。" }
    $output | ConvertFrom-Json
}

function Test-SandboxMapping($Cli, [guid]$InstanceId, $Exchange) {
    # Windows may cache missing entries in mapped folders for several seconds.
    # A durable, unique marker makes an established session immediately identifiable.
    $name = 'launcher-workspace.id'
    $marker = Join-Path $Exchange $name
    if (-not [IO.File]::Exists($marker)) {
        [IO.File]::WriteAllText($marker, [guid]::NewGuid().ToString() + [Environment]::NewLine, [Text.Encoding]::ASCII)
    }
    $identity = [guid]::Parse([IO.File]::ReadAllText($marker).Trim()).ToString()
    $deadline = [IO.File]::GetLastWriteTimeUtc($marker).AddSeconds(20)
    $check = "cmd.exe /d /c if not exist C:\LushiExchange\$name (exit /b 2) else (findstr.exe /x /l $identity C:\LushiExchange\$name)"
    do {
        $reply = Invoke-SandboxCli $Cli @('exec','--id',$InstanceId.ToString(),'-r','System','-c',$check)
        if ($null -eq $reply.ExitCode) { throw '无法读取沙盒工作区标识。' }
        if ($reply.ExitCode -eq 0) { return $true }
        if ($reply.ExitCode -ne 2 -or [DateTime]::UtcNow -ge $deadline) { return $false }
        Start-Sleep -Milliseconds 400
    } while ($true)
}

function Find-WorkspaceSandbox($Cli, $Area, [guid[]]$Ids) {
    if (-not $Ids) { return }
    $exchange = Join-Path $Area 'connection'
    if (-not (Test-Path -LiteralPath $exchange -PathType Container)) { return }
    $idFile = Join-Path $Area 'instance-id.txt'
    $saved = if (Test-Path -LiteralPath $idFile) { [IO.File]::ReadAllText($idFile).Trim() }
    if ($saved -and $Ids -contains $saved) {
        if (Test-SandboxMapping $Cli $saved $exchange) { return [guid]$saved }
    }
    $guestInfo = Join-Path $exchange 'guest.json'
    if (-not (Test-Path -LiteralPath $guestInfo -PathType Leaf)) { return }
    $address = ([IO.File]::ReadAllText($guestInfo) | ConvertFrom-Json).address
    if (-not $address) { return }
    foreach ($candidate in $Ids) {
        if ($candidate.ToString() -eq $saved) { continue }
        $network = Invoke-SandboxCli $Cli @('ip','--id',$candidate.ToString())
        if (@($network.Networks | ForEach-Object { $_.IpV4Address }) -contains $address) {
            if (Test-SandboxMapping $Cli $candidate $exchange) { return $candidate }
        }
    }
}

function Get-SandboxSessionProcess([guid]$InstanceId) {
    $pattern = '(?:^|\s)--id\s+"?' + [regex]::Escape($InstanceId.ToString()) + '"?(?=\s|$)'
    Get-CimInstance Win32_Process -Filter "Name='WindowsSandboxRemoteSession.exe'" |
        Where-Object { $_.CommandLine -match $pattern } | ForEach-Object { [int]$_.ProcessId }
}

function Initialize-SandboxWindows {
    if ('LushiSandboxWindows' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class LushiSandboxWindows {
    private delegate bool WindowCallback(IntPtr h, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, IntPtr data);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out int id);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int length);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);

    public static IntPtr[] ForProcess(int processId) {
        var result = new List<IntPtr>();
        EnumWindows(delegate(IntPtr window, IntPtr data) {
            int owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner == processId) {
                var name = new StringBuilder(128);
                GetClassName(window, name, name.Capacity);
                if (name.ToString() == "WinUIDesktopWin32WindowClass") result.Add(window);
            }
            return true;
        }, IntPtr.Zero);
        return result.ToArray();
    }
}
'@
}

function Set-SandboxSessionWindow($Cli, [guid]$InstanceId, [ValidateSet('StartHidden','Hide','Show')]$Mode) {
    Initialize-SandboxWindows
    $show = $Mode -eq 'Show'
    $processes = @(Get-SandboxSessionProcess $InstanceId)
    $connection = $null
    if (-not $processes) {
        if ($Mode -eq 'Hide') { return }
        # An interactive sign-in requires a remote session even for background
        # play. Keep it connected and hide the host-side window as it appears.
        $connection = Start-Process -FilePath $Cli -ArgumentList @('connect','--id',$InstanceId.ToString(),'--raw') -WindowStyle Hidden -PassThru
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(12)
    $settledSince = $null
    try {
        do {
            if ($connection -and $connection.HasExited -and $connection.ExitCode -ne 0) { throw '无法连接项目沙盒桌面。' }
            if (-not $processes) { $processes = @(Get-SandboxSessionProcess $InstanceId) }
            $windows = @(foreach ($processId in $processes) { [LushiSandboxWindows]::ForProcess($processId) })
            if ($windows.Count) {
                foreach ($window in $windows) {
                    if ($show) {
                        if ([LushiSandboxWindows]::IsIconic($window)) {
                            [void][LushiSandboxWindows]::ShowWindowAsync($window, 9)
                        } elseif (-not [LushiSandboxWindows]::IsWindowVisible($window)) {
                            [void][LushiSandboxWindows]::ShowWindowAsync($window, 5)
                        }
                        [void][LushiSandboxWindows]::SetForegroundWindow($window)
                    } elseif ([LushiSandboxWindows]::IsWindowVisible($window)) {
                        $settledSince = $null
                        [void][LushiSandboxWindows]::ShowWindowAsync($window, 0)
                    }
                }
                Start-Sleep -Milliseconds 120
                $pending = @($windows | Where-Object { [LushiSandboxWindows]::IsWindowVisible($_) -ne $show -or ($show -and [LushiSandboxWindows]::IsIconic($_)) })
                if (-not $pending) {
                    if (-not $connection -or $show) { return }
                    # The WinUI client can create its top-level window before
                    # displaying it. Allow its initial activation to settle.
                    if ($null -eq $settledSince) { $settledSince = [DateTime]::UtcNow }
                    if (([DateTime]::UtcNow - $settledSince).TotalMilliseconds -ge 900) { return }
                } else { $settledSince = $null }
            }
            Start-Sleep -Milliseconds 100
        } while ([DateTime]::UtcNow -lt $deadline)
        throw '未能切换项目沙盒的桌面窗口，请稍后重试。'
    } finally { if ($connection) { $connection.Dispose() } }
}

function Start-WorkspaceSandbox($Root, [ValidateSet('StartHidden','Hide','Show','Mute','Unmute','Stop')]$Mode, [switch]$SkipLocalModel) {
    $soundCommand = $Mode -in 'Mute','Unmute'
    $area = Join-Path $Root '.local\sandbox'
    $config = Join-Path $area 'Lushi.wsb'
    if ($Mode -eq 'Stop' -and -not (Test-Path -LiteralPath $area -PathType Container)) { '沙盒未启动'; return }
    if ($Mode -ne 'Stop' -and -not (Test-Path -LiteralPath $config -PathType Leaf)) {
        if ($soundCommand) { throw '请先启动项目沙盒，再切换声音。' }
        if ($Mode -eq 'Hide') { '沙盒未启动'; return }
        throw '未找到沙盒配置，请先运行 scripts\prepare-sandbox.ps1。'
    }
    if (-not (Get-CimInstance Win32_ComputerSystem).HypervisorPresent) {
        if ($Mode -eq 'Hide') { return }
        if ($Mode -eq 'Stop') { '沙盒未启动'; return }
        $feature = Get-CimInstance Win32_OptionalFeature -Filter "Name='Containers-DisposableClientVM'"
        if ($feature.InstallState -eq 1) { throw 'Windows Sandbox 已启用，请先重启 Windows，使虚拟机监控程序生效。' }
        throw '请先启用 Windows Sandbox 并重启 Windows。'
    }
    $cli = (Get-Command wsb.exe -ErrorAction SilentlyContinue).Source
    if (-not $cli) {
        if ($Mode -eq 'Hide') { return }
        throw '系统未提供 Windows Sandbox 命令行工具 wsb.exe。'
    }
    # Two simultaneous launches must see the same instance ID. The file handle
    # releases on exit, including after a failed launch.
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    $lockPath = Join-Path $area 'window-control.lock'
    do {
        try { $lease = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None'); break }
        catch [IO.IOException] {
            if ([DateTime]::UtcNow -ge $deadline) { throw '另一项沙盒操作仍在进行，请稍后重试。' }
            Start-Sleep -Milliseconds 150
        }
    } while ($true)
    try {
        $list = Invoke-SandboxCli $cli @('list')
        $ids = @($list.WindowsSandboxEnvironments | Where-Object { $_.Id } | ForEach-Object { [guid]$_.Id })
        $id = Find-WorkspaceSandbox $cli $area $ids
        if (-not $id) {
            if ($soundCommand) { throw '请先启动项目沙盒，再切换声音。' }
            if ($Mode -in 'Hide','Stop') { '没有已连接的项目沙盒'; return }
            if (-not $SkipLocalModel) {
                $modelFile = Join-Path $Root '.local\launcher\model.json'
                $selection = if (Test-Path -LiteralPath $modelFile) { [IO.File]::ReadAllText($modelFile) | ConvertFrom-Json } else { @{provider='ollama'} }
                $provider = $selection.provider
                if ($provider -eq 'ollama') { & (Join-Path $PSScriptRoot 'start-model.ps1') -KeepAlive '2m' -Model $selection.model | Out-Null }
                elseif ($provider -ne 'openai') { throw '模型设置无效，请从启动器重新选择。' }
            }
            $settings = ([xml][IO.File]::ReadAllText($config)).DocumentElement.OuterXml
            $started = Invoke-SandboxCli $cli @('start','--config',$settings)
            $id = [guid]$started.Id
            if ($id -eq [guid]::Empty) { throw 'Windows 未返回有效的沙盒编号。' }
        }
        if ($Mode -eq 'Stop') {
            $instance = $id.ToString()
            Invoke-SandboxCli $cli @('stop','--id',$instance) | Out-Null
            $deadline = [DateTime]::UtcNow.AddSeconds(15)
            do {
                $remaining = Invoke-SandboxCli $cli @('list')
                if ($remaining.WindowsSandboxEnvironments.Id -notcontains $instance) {
                    foreach ($file in 'instance-id.txt','connection\guest.json',"sound-on-$instance.flag") {
                        [IO.File]::Delete((Join-Path $area $file))
                    }
                    '沙盒已关闭'; return
                }
                Start-Sleep -Milliseconds 250
            } while ([DateTime]::UtcNow -lt $deadline)
            throw 'Windows 尚未确认沙盒已关闭，请稍后重试。'
        }
        [IO.File]::WriteAllText((Join-Path $area 'instance-id.txt'), $id.ToString())
        if ($soundCommand) {
            Set-WorkspaceSandboxSound $Root $id $Mode
            if ($Mode -eq 'Mute') { '沙盒已静音' } else { '本次沙盒声音已打开' }
            return
        }
        Set-SandboxSessionWindow $cli $id $Mode
        try { Set-WorkspaceSandboxSound $Root $id Keep }
        catch { Write-Warning $_.Exception.Message }
        if ($Mode -eq 'Show') { '已显示沙盒窗口' }
        elseif ($Mode -eq 'Hide') { '沙盒窗口已隐藏' }
        else { '项目沙盒在后台运行。' }
    } finally { $lease.Dispose() }
}
