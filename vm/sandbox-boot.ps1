$ErrorActionPreference = 'Stop'
if ($env:USERNAME -ne 'WDAGUtilityAccount' -or -not (Test-Path -LiteralPath 'C:\LushiSeed\vm\sandbox.env')) {
    throw '请通过 Lushi.wsb 在 Windows Sandbox 来宾中启动。'
}
$project = 'C:\Lushi'
$exchange = 'C:\LushiExchange'
$utf8 = New-Object Text.UTF8Encoding($false)
function Set-BootStatus([string]$Message) {
    [IO.File]::WriteAllText((Join-Path $exchange 'boot-status.txt'),$Message,$utf8)
    Write-Output $Message
}
function Copy-GuestTree([string]$Source,[string]$Destination,[string[]]$Rules=@()) {
    & robocopy.exe $Source $Destination /E /XJ /COPY:DT /DCOPY:T /MT:8 /R:1 /W:1 /NFL /NDL /NJH /NJS /NP @Rules | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "无法复制 $Source 到来宾磁盘，代码 $LASTEXITCODE" }
}
function Install-BattleNet([string]$Installer) {
    $signature=Get-AuthenticodeSignature -LiteralPath $Installer
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O="?Blizzard Entertainment,? Inc\.?') {
        throw '来宾战网安装包签名校验失败。'
    }
    $destination=Join-Path ${env:ProgramFiles(x86)} 'Battle.net'
    $arguments=@('--lang=zhCN',('--installpath="{0}"' -f $destination))
    Start-Process -FilePath $Installer -ArgumentList $arguments
}
try {
    Set-BootStatus '正在准备来宾程序。'
    Copy-GuestTree 'C:\LushiSeed' $project
    # The host seed can carry a low integrity label. A native copy inherits
    # guest permissions, so Unity can write its own HKCU and LocalAppData settings.
    Set-BootStatus '正在将炉石复制到来宾本地磁盘。'
    Copy-GuestTree 'C:\HearthstoneSeed' 'C:\Games\Hearthstone' @('/XD','Logs')
    Set-Location -LiteralPath $project
    Copy-Item -LiteralPath 'vm\sandbox.env' -Destination '.env.local' -Force
    $runtime = New-Item -ItemType Directory -Path (Join-Path $project 'runtime') -Force
    $hsSettings = New-Item -ItemType Directory -Path (Join-Path $env:LOCALAPPDATA 'Blizzard\Hearthstone') -Force
    $sections = foreach ($channel in 'Power','LoadingScreen','BattleNet','Decks') {
        "[$channel]",'LogLevel=1','FilePrinting=True','ConsolePrinting=False','ScreenPrinting=False','Verbose=True'
    }
    [IO.File]::WriteAllLines((Join-Path $hsSettings.FullName 'log.config'),[string[]]$sections,$utf8)
    Add-Type -AssemblyName System.Windows.Forms
    $desk = [Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $scale = [Math]::Min(80,[Math]::Floor([Math]::Min(($desk.Width-24)/16,($desk.Height-64)/9)))
    if ($scale -lt 1) { throw '来宾没有可用的交互桌面。' }
    $width = 16*$scale; $height = 9*$scale
    [IO.File]::WriteAllLines((Join-Path $hsSettings.FullName 'options.txt'),[string[]]@(
        'graphicsfullscreen=False',"graphicswidth=$width","graphicsheight=$height",'graphicsquality=0','targetframerate=30'
    ),$utf8)

    $nic = Get-NetIPConfiguration | Where-Object {$_.IPv4DefaultGateway -and $_.IPv4Address} | Select-Object -First 1
    if (-not $nic) { throw '来宾还没有默认 IPv4 路由。' }
    $env:LUSHI_BIND = @($nic.IPv4Address)[0].IPAddress
    $gateway = @($nic.IPv4DefaultGateway)[0].NextHop
    $env:LUSHI_EXCHANGE = $exchange
    $env:LUSHI_TOKEN_FILE = 'C:\LushiSecret\token.txt'
    $node = Join-Path $project 'node.exe'
    New-NetFirewallRule -Name LushiGuestApi -DisplayName '炉石沙盒控制台' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 19761 -LocalAddress $env:LUSHI_BIND -RemoteAddress $gateway -Program $node -Profile Any | Out-Null
    $agent = Start-Process -FilePath $node -ArgumentList '--env-file-if-exists=.env.local','vm/guest-service.mjs' -WorkingDirectory $project -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $runtime.FullName 'guest-service.out.log') -RedirectStandardError (Join-Path $runtime.FullName 'guest-service.err.log')
    Start-Sleep -Seconds 1
    if ($agent.HasExited) { throw '来宾控制服务启动失败，详情见 C:\Lushi\runtime\guest-service.err.log。' }

    $installer = Join-Path $project 'Battle.net-Setup.exe'
    if (Test-Path -LiteralPath $installer) {
        Set-BootStatus '控制服务已启动。正在自动安装国服战网。战网登录窗口出现后，请完成网易账号验证。'
        Install-BattleNet $installer
    } else {
        Set-BootStatus '控制服务已启动。请从打开的官网下载国服战网并完成登录。'
        Start-Process 'https://download.battlenet.com.cn/zh-cn/'
    }
} catch {
    Set-BootStatus ("来宾初始化失败："+$_.Exception.Message)
    exit 1
}
