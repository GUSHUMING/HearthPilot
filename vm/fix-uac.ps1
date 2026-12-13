# One-time guest setup: stop Windows from asking for elevation consent.
# Battle.net lives in Program Files, so every update makes its updater request
# admin rights; an unattended batch then stalls on the UAC dialog.
# This sets the admin prompt policy to "elevate without prompting" (0).
# Revert: ConsentPromptBehaviorAdmin=5 (prompt for consent), PromptOnSecureDesktop=1.
[CmdletBinding()]
param([switch]$Status)

$ErrorActionPreference = 'Stop'
$key = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host 'Administrator rights are required. Right-click fix-uac.cmd and choose "Run as administrator".' -ForegroundColor Red
    exit 1
}

$settings = Get-ItemProperty -Path $key -ErrorAction SilentlyContinue
$consent = $settings.ConsentPromptBehaviorAdmin
$desktop = $settings.PromptOnSecureDesktop
Write-Host ("Current: ConsentPromptBehaviorAdmin={0}  PromptOnSecureDesktop={1}" -f $consent, $desktop) -ForegroundColor Gray

if ($Status) { return }

New-ItemProperty -Path $key -Name ConsentPromptBehaviorAdmin -Value 0 -PropertyType DWord -Force | Out-Null
New-ItemProperty -Path $key -Name PromptOnSecureDesktop -Value 0 -PropertyType DWord -Force | Out-Null
Write-Host 'Done. Admin elevation requests are approved silently from now on.' -ForegroundColor Green
Write-Host 'To revert: ConsentPromptBehaviorAdmin=5, PromptOnSecureDesktop=1.' -ForegroundColor Gray
