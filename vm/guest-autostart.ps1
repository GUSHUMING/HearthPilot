# Current user's interactive desktop only. Windows starts the existing
# LushiGuest control service independently of this launcher.
param([switch]$Install,[switch]$AtLogon,[switch]$RegisterOnly)
$ErrorActionPreference='Stop'
$root='C:\Lushi'
$bios=Get-ItemProperty 'HKLM:\HARDWARE\DESCRIPTION\System\BIOS'
if ($bios.SystemManufacturer -ne 'VMware, Inc.' -or $bios.SystemProductName -notmatch '^VMware') {
    throw 'VMware desktop required.'
}
if ([Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) { throw 'Interactive logon required.' }
$env:LUSHI_GUEST_KIND='vmware'
$env:LUSHI_EXCHANGE='\\vmware-host\Shared Folders\LushiExchange'
$env:LUSHI_SEED='\\vmware-host\Shared Folders\LushiSeed'
$env:LUSHI_TOKEN_FILE='\\vmware-host\Shared Folders\LushiSecret\token.txt'
$node=Join-Path $root 'node.exe'
$address='http://127.0.0.1:17844/'
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'
$battle=Join-Path ${env:ProgramFiles(x86)} 'Battle.net\Battle.net.exe'
$profile=Join-Path $env:LOCALAPPDATA 'Lushi\DashboardEdge'
$log=Join-Path $root 'runtime\desktop-startup.log'
function Write-StartupEvent([string]$Text) {
    Add-Content -LiteralPath $log -Encoding UTF8 -Value ("{0:o} {1}" -f (Get-Date),$Text)
}
function Register-DesktopLinks {
    $shell=New-Object -ComObject WScript.Shell
    foreach ($folder in 'Startup','DesktopDirectory') {
        $directory=[Environment]::GetFolderPath($folder)
        if (!$directory) { throw "Missing $folder" }
        $file=Join-Path $directory '炉石控制台.lnk'
        $link=$shell.CreateShortcut($file)
        $link.TargetPath=Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
        $link.Arguments='-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File C:\Lushi\vm\guest-autostart.ps1'
        if ($folder -eq 'Startup') { $link.Arguments+=' -AtLogon' }
        $link.WorkingDirectory=$root
        $link.IconLocation='C:\Games\Hearthstone\Hearthstone.exe,0'
        $link.Save()
        $saved=$shell.CreateShortcut($file)
        if ($saved.TargetPath -ne $link.TargetPath -or $saved.Arguments -ne $link.Arguments) {
            throw "Cannot verify $folder link"
        }
    }
}
function Test-LocalDashboard {
    try {
        $page=Invoke-WebRequest -UseBasicParsing -Uri $address -TimeoutSec 3 -MaximumRedirection 0
        return $page.StatusCode -eq 200 -and $page.Content.Contains('id="envpill"')
    } catch { return $false }
}
function Get-DesktopAcceleration {
    # Test only the default hardware adapter. Never accept the software fallback.
    try {
        if (!('LushiD3D' -as [type])) {
            Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class LushiD3D {
    [DllImport("d3d11.dll")]
    static extern int D3D11CreateDevice(IntPtr adapter, int type, IntPtr software, uint flags,
        IntPtr levels, uint count, uint sdk, out IntPtr device, out uint level, IntPtr context);
    public static bool Available() {
        IntPtr device;
        uint level;
        int hr = D3D11CreateDevice(IntPtr.Zero, 1, IntPtr.Zero, 0, IntPtr.Zero, 0, 7,
                                    out device, out level, IntPtr.Zero);
        if (device != IntPtr.Zero) Marshal.Release(device);
        return hr >= 0 && device != IntPtr.Zero;
    }
}
'@
        }
        if ([LushiD3D]::Available()) { return 'on' }
        return 'off'
    } catch { return 'unknown' }
}
function Start-LocalDashboard {
    if (Test-LocalDashboard) { return }
    $env:LUSHI_DESKTOP_3D=Get-DesktopAcceleration
    Write-StartupEvent "Desktop D3D11 $env:LUSHI_DESKTOP_3D"
    $worker=Start-Process -FilePath $node -WorkingDirectory $root -ArgumentList 'vm/guest-dashboard.mjs' -WindowStyle Hidden -PassThru -RedirectStandardError "$root\runtime\dashboard-error.log" -RedirectStandardOutput "$root\runtime\dashboard-output.log"
    $until=(Get-Date).AddSeconds(100)
    do {
        Start-Sleep -Milliseconds 600
        if (Test-LocalDashboard) { return }
        if ($worker.HasExited) { break }
    } while ((Get-Date) -lt $until)
    throw 'Local dashboard did not start.'
}
function Open-ControlWindow {
    $existing=Get-Process msedge -ErrorAction SilentlyContinue | Where-Object {
        $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -match '炉石.*(控制台|对战台)'
    } | Select-Object -First 1
    if ($existing -and $Install) {
        $command=(Get-CimInstance Win32_Process -Filter "ProcessId=$($existing.Id)" -ErrorAction SilentlyContinue).CommandLine
        if ($command -like "*--app=$address*" -and $command -like "*$profile*" -and $existing.CloseMainWindow()) {
            for ($i=0;$i -lt 12;$i++) {
                Start-Sleep -Milliseconds 200
                $existing.Refresh()
                if ($existing.HasExited -or $existing.MainWindowHandle -eq 0) { $existing=$null;break }
            }
        }
    }
    if ($existing) {
        if (!$AtLogon) { [void](New-Object -ComObject WScript.Shell).AppActivate($existing.Id) }
        return
    }
    Add-Type -AssemblyName System.Windows.Forms
    $work=[Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $width=[Math]::Min(500,$work.Width)
    $x=$work.Right-$width
    if (Test-Path -LiteralPath $edge) {
        $argsList=@("--app=$address",('--user-data-dir="{0}"' -f $profile),'--no-first-run','--no-default-browser-check',
            "--window-position=$x,$($work.Top)","--window-size=$width,$($work.Height)")
        Start-Process -FilePath $edge -ArgumentList $argsList -WindowStyle Normal
    } else { Start-Process -FilePath $address -WindowStyle Normal }
}
function Test-GuestRunner([string]$LockFile) {
    # A VM can power off before the previous runner releases its PID file.
    # Leave it intact for settlement recovery. Only a confirmed dead PID is stale.
    try {
        if (!(Test-Path -LiteralPath $LockFile -ErrorAction Stop)) { return $false }
        $owner=0
        if (![int]::TryParse([IO.File]::ReadAllText($LockFile).Trim(),[ref]$owner) -or $owner -le 0) { return $true }
        try {
            $process=[Diagnostics.Process]::GetProcessById($owner)
            $process.Dispose()
            return $true
        } catch [ArgumentException] {
            return [IO.File]::ReadAllText($LockFile).Trim() -ne [string]$owner
        }
    } catch { return $true }
}
function Start-SavedBattleNetSession {
    if (Get-Process -Name Hearthstone -ErrorAction SilentlyContinue) { return 'already_open' }
    if (!(Test-Path -LiteralPath $battle -PathType Leaf)) { return 'setup_required' }
    if (Test-GuestRunner "$root\runtime\runner.lock") { return 'runner_present' }
    Start-Process -FilePath $battle -ArgumentList '"--exec=launch WTCG"' -WindowStyle Normal
    return 'launch_requested'
}

if ($Install) { Register-DesktopLinks }
if ($RegisterOnly) { return }
$mutex=New-Object Threading.Mutex($false,'Local\LushiGuestDesktop')
try {
    try { $acquired=$mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $acquired=$true }
    if (!$acquired) { return }
    Set-Location -LiteralPath $root
    Write-StartupEvent 'Starting dashboard'
    Start-LocalDashboard
    Open-ControlWindow
    $game='manual'
    if ($AtLogon) {
        $game=Start-SavedBattleNetSession
        if ($game -eq 'launch_requested') {
            # A cold Battle.net update can consume the first game request.
            foreach ($delay in 25,45,60) {
                Start-Sleep -Seconds $delay
                if (Get-Process -Name Hearthstone -ErrorAction SilentlyContinue) { break }
                if (!(Get-Process -Name Battle.net -ErrorAction SilentlyContinue)) { break }
                if ((Start-SavedBattleNetSession) -ne 'launch_requested') { break }
            }
        }
    }
    Write-StartupEvent "Dashboard ready, game $game"
    if ($Install) {
        # Retry only the read after a slow first start. Never replay the launch.
        foreach ($attempt in 1..3) {
            try {
                $state=Invoke-RestMethod -Uri ($address+'api/overview') -TimeoutSec 15
                if ($state.guestLocal -and $state.guest.isolated) { break }
            } catch { if ($attempt -eq 3) { throw } }
            Start-Sleep -Seconds 2
        }
        if (!$state.guestLocal) { throw 'Guest dashboard check failed.' }
        return @{registered=$true;local=$true;connected=$state.guest.isolated;game=$game;ready=$state.guest.ready;status=$state.guest.readinessCode}
    }
} catch {
    Write-StartupEvent $_.Exception.Message
    throw
} finally {
    if ($acquired) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
