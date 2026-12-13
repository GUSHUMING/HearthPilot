$ErrorActionPreference='Stop'
$machine=Get-CimInstance Win32_ComputerSystem
if ($machine.Manufacturer -ne 'VMware, Inc.' -or $machine.Model -notmatch '^(VMware Virtual Platform|VMware[0-9]+,[0-9]+)$') {
    throw 'Run this inside the Lushi VMware guest.'
}
$source=Join-Path $PSScriptRoot 'vmware-boot.ps1'
$project='C:\Lushi'
$target=Join-Path $project 'vm\vmware-boot.ps1'
$report='\\vmware-host\Shared Folders\LushiExchange\restore-status.json'
function Test-LushiListener {
    $listener=Get-NetTCPConnection -State Listen -LocalPort 19761 -ErrorAction SilentlyContinue
    if (-not $listener) { return $false }
    $process=Get-Process -Id $listener.OwningProcess -ErrorAction Stop
    if ($process.Path -ne 'C:\Lushi\node.exe') { throw 'Guest control port is already in use.' }
    return $true
}
if (-not (Test-LushiListener)) {
    Write-Host 'Starting Lushi control service...'
    # Run the signed-in user's supervisor independently of the installed boot file.
    $worker=Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -WorkingDirectory $project -PassThru -ArgumentList @(
        '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',('"{0}"' -f $source),'-Start')
    for ($attempt=0; $attempt -lt 45; $attempt++) {
        Start-Sleep -Seconds 2
        if (Test-LushiListener) { break }
        if ($worker.HasExited) { throw 'Guest supervisor exited before the service started.' }
    }
    if (-not (Test-LushiListener)) { throw 'Service is still offline. Check VMware Tools and shared folders.' }
}
Write-Host 'Lushi service is online.'
$status=@{online=$true;bootUpdated=$false;time=[DateTime]::UtcNow.ToString('o')}
try {
    . (Join-Path $PSScriptRoot 'install-guest-file.ps1')
    Install-LushiGuestFile -Source $source -Destination $target
    $status.bootUpdated=$true
    Write-Host 'Automatic recovery installed.'
} catch {
    $status.bootError=$_.Exception.GetBaseException().GetType().Name
    Write-Warning 'Service is online. The next-login update is pending.'
}
try { [IO.File]::WriteAllText($report,($status | ConvertTo-Json -Compress)) }
catch { Write-Warning 'Unable to publish the recovery receipt.' }
Start-Sleep -Seconds 2
