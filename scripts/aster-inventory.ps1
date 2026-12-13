$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
$system=Get-CimInstance Win32_ComputerSystem
$guard=Get-CimInstance -Namespace root\Microsoft\Windows\DeviceGuard -ClassName Win32_DeviceGuard -ErrorAction SilentlyContinue
$apps=Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*','HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue
$processes=Get-CimInstance Win32_Process -Property Name,SessionId -Filter "Name='explorer.exe' OR Name='Battle.net.exe' OR Name='Hearthstone.exe'"
function Get-ApplicationSessions($name) {
  $processes | Where-Object Name -eq ($name+'.exe') | Select-Object -ExpandProperty SessionId | Sort-Object -Unique
}
$integrity=if ($null -ne $guard.SecurityServicesRunning) { $guard.SecurityServicesRunning -contains 2 }
[ordered]@{
  identity=($system.Manufacturer+'|'+$system.Model)
  windows=(Get-CimInstance Win32_OperatingSystem).Version
  memoryIntegrity=$integrity
  asterEntries=@($apps | Where-Object DisplayName -Match '^ASTER\b' | Select-Object DisplayName,DisplayVersion)
  adapters=@(Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name)
  desktopScreens=[Windows.Forms.Screen]::AllScreens.Length
  currentSession=[Diagnostics.Process]::GetCurrentProcess().SessionId
  explorerSessions=@(Get-ApplicationSessions explorer)
  battleNetSessions=@(Get-ApplicationSessions Battle.net)
  gameSessions=@(Get-ApplicationSessions Hearthstone)
} | ConvertTo-Json -Depth 3 -Compress
