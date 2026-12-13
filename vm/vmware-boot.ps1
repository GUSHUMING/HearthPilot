# Run once in the signed-in VMware guest after VMware Tools exposes the shares.
param([switch]$Start,[switch]$RepairGameAccess)
$ErrorActionPreference = 'Stop'
$machine = Get-CimInstance Win32_ComputerSystem
if ($machine.Manufacturer -ne 'VMware, Inc.' -or $machine.Model -notmatch '^(VMware Virtual Platform|VMware[0-9]+,[0-9]+)$') {
    throw "此脚本需要 VMware 虚拟机，检测到制造商 '$($machine.Manufacturer)'、型号 '$($machine.Model)'。"
}
$project = 'C:\Lushi'
$game = 'C:\Games\Hearthstone'
$shares = '\\vmware-host\Shared Folders'
$seed = Join-Path $shares 'LushiSeed'
$exchange = Join-Path $shares 'LushiExchange'
$secret = Join-Path $shares 'LushiSecret'
$node = Join-Path $project 'node.exe'
$utf8 = [Text.UTF8Encoding]::new($false)

function Copy-GuestFiles($Source,$Destination,[string[]]$Rules=@()) {
    & robocopy.exe $Source $Destination /E /XJ /COPY:DT /DCOPY:T /R:1 /W:1 /MT:8 /NFL /NDL /NJH /NJS /NP @Rules | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "无法复制 $Source 到 VMware 虚拟机磁盘（$LASTEXITCODE）。" }
}

function Grant-GameWriteAccess($GamePath,$UserSid) {
    $folder = Get-Item -LiteralPath $GamePath
    if (-not $folder.PSIsContainer -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        ($folder.Parent.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '炉石目录必须位于虚拟机的本地磁盘上。' }
    if (-not (Test-Path -LiteralPath (Join-Path $folder.FullName 'Hearthstone.exe') -PathType Leaf)) { throw '炉石目录缺少游戏程序。' }
    & icacls.exe $folder.FullName /grant ('*{0}:(OI)(CI)M' -f $UserSid) /T /L | Out-Null
    if ($LASTEXITCODE -ne 0) { throw '未能恢复虚拟机内炉石目录的写入权限。' }
}

function Wait-GuestAddress {
    $until = [DateTime]::UtcNow.AddSeconds(90)
    do {
        if (Test-Path -LiteralPath (Join-Path $secret 'network.json') -PathType Leaf) {
            $network = [IO.File]::ReadAllText((Join-Path $secret 'network.json')) | ConvertFrom-Json
            $hostIP = [Net.IPAddress]::Parse($network.host)
            $prefix = [int]$network.prefix
            if ($hostIP.AddressFamily -ne 'InterNetwork' -or $prefix -lt 8 -or $prefix -gt 30 -or
                $network.host -notmatch '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)') { throw '主电脑的 VMware 网络地址无效。' }
            $mask = [uint32]::MaxValue -shl (32-$prefix)
            $hostBits = [BitConverter]::ToUInt32([byte[]]($hostIP.GetAddressBytes()[3..0]),0)
            $candidates = @(Get-NetIPAddress -AddressFamily IPv4 -AddressState Preferred -ErrorAction SilentlyContinue | Where-Object {
                $guestIP = [Net.IPAddress]::Parse($_.IPAddress)
                $guestBits = [BitConverter]::ToUInt32([byte[]]($guestIP.GetAddressBytes()[3..0]),0)
                ($guestBits -band $mask) -eq ($hostBits -band $mask) -and $guestIP -ne $hostIP
            })
            if ($candidates.Count -eq 1) { return @{Host=$hostIP.ToString();Guest=$candidates[0].IPAddress} }
        }
        Start-Sleep -Seconds 2
    } while ([DateTime]::UtcNow -lt $until)
    throw 'VMware 共享目录或 NAT 地址尚未就绪。请检查 VMware Tools 和 VMnet8。'
}

if ($Start) {
    Set-Location -LiteralPath $project
    $env:LUSHI_EXCHANGE = $exchange
    $env:LUSHI_SEED = $seed
    $env:LUSHI_TOKEN_FILE = Join-Path $secret 'token.txt'
    $retryDelay = 5
    while ($true) {
        $started = Get-Date
        try {
            $address = Wait-GuestAddress
            $env:LUSHI_BIND = $address.Guest
            & $node '--env-file-if-exists=.env.local' 'vm/guest-service.mjs'
            if ($LASTEXITCODE -eq 0) { exit 0 }
        } catch {
            Write-Warning '虚拟机共享或网络暂不可用，正在等待恢复。'
        }
        if (((Get-Date) - $started).TotalMinutes -ge 5) { $retryDelay = 5 }
        Start-Sleep -Seconds $retryDelay
        $retryDelay = [Math]::Min(60, $retryDelay * 2)
    }
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw '请在虚拟机中用管理员权限运行首次配置。' }
if (Get-Process Hearthstone -ErrorAction SilentlyContinue) { throw '请在炉石退出后完成首次配置。' }
if ($RepairGameAccess) {
    Grant-GameWriteAccess $game $identity.User.Value
    [IO.File]::WriteAllText((Join-Path $exchange 'game-access-repaired.txt'),[DateTime]::UtcNow.ToString('o'),$utf8)
    Write-Output '炉石目录的写权限已修复。请在战网中重试。'
    return
}
$address = Wait-GuestAddress
Copy-GuestFiles $seed $project
$gameExe = Join-Path $game 'Hearthstone.exe'
$gameCopied = Join-Path $project 'runtime\vmware-game-copied.txt'
New-Item -Path (Join-Path $project 'runtime') -ItemType Directory -Force | Out-Null
if (-not ((Test-Path -LiteralPath $gameCopied -PathType Leaf) -and (Test-Path -LiteralPath $gameExe -PathType Leaf))) {
    Copy-GuestFiles (Join-Path $shares 'HearthstoneSeed') $game @('/XD','Logs')
    if (-not (Test-Path -LiteralPath $gameExe -PathType Leaf)) { throw '虚拟机中的炉石副本不完整。' }
    [IO.File]::WriteAllText($gameCopied,[DateTime]::UtcNow.ToString('o'),$utf8)
}
Grant-GameWriteAccess $game $identity.User.Value
Copy-Item -LiteralPath (Join-Path $project 'vm\sandbox.env') -Destination (Join-Path $project '.env.local') -Force
$settings = New-Item -Path (Join-Path $env:LOCALAPPDATA 'Blizzard\Hearthstone') -ItemType Directory -Force
$sections = foreach ($channel in 'Power','LoadingScreen','BattleNet','Decks') {
    "[$channel]",'LogLevel=1','FilePrinting=True','ConsolePrinting=False','ScreenPrinting=False','Verbose=True'
}
[IO.File]::WriteAllLines((Join-Path $settings.FullName 'log.config'),[string[]]$sections,$utf8)
$options = Join-Path $settings.FullName 'options.txt'
if (-not (Test-Path -LiteralPath $options)) {
    [IO.File]::WriteAllLines($options,[string[]]@('graphicsfullscreen=False','graphicswidth=1280','graphicsheight=720','graphicsquality=0','targetframerate=30'),$utf8)
}
$rule = Get-NetFirewallRule -Name 'LushiVmwareGuestApi' -ErrorAction SilentlyContinue
if ($rule) {
    $rule | Get-NetFirewallAddressFilter | Set-NetFirewallAddressFilter -RemoteAddress $address.Host | Out-Null
} else {
    New-NetFirewallRule -Name 'LushiVmwareGuestApi' -DisplayName '炉石 VMware 控制台' -Direction Inbound -Action Allow `
        -Protocol TCP -LocalPort 19761 -RemoteAddress $address.Host -Program $node -Profile Any | Out-Null
}
$user = $identity.Name
& icacls.exe $project /grant ('{0}:(OI)(CI)M' -f $user) | Out-Null
if ($LASTEXITCODE -ne 0) { throw '无法授予虚拟机的当前用户写入炉石控制目录的权限。' }
$ps = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$task = New-ScheduledTaskAction -Execute $ps -WorkingDirectory $project `
    -Argument '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File C:\Lushi\vm\vmware-boot.ps1 -Start'
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$interactive = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$policy = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'LushiGuest' -Action $task -Trigger $trigger -Principal $interactive -Settings $policy -Force | Out-Null
Start-ScheduledTask -TaskName 'LushiGuest'
& (Join-Path $project 'vm\guest-autostart.ps1') -Install -RegisterOnly

$battleNetDir = Join-Path ${env:ProgramFiles(x86)} 'Battle.net'
if (-not (Test-Path -LiteralPath (Join-Path $battleNetDir 'Battle.net Launcher.exe') -PathType Leaf)) {
    $installer = Join-Path $project 'Battle.net-Setup.exe'
    $signature = Get-AuthenticodeSignature -LiteralPath $installer
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O="?Blizzard Entertainment,? Inc\.?') {
        throw '战网安装包签名校验失败。'
    }
    Start-Process -FilePath $installer -ArgumentList @('--lang=zhCN',('--installpath="{0}"' -f $battleNetDir))
}
Write-Output 'VMware 虚拟机控制服务已启动。请在虚拟机里打开战网，完成网易账号验证。'
