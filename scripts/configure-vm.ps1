# Apply desktop/resource settings to an EXISTING, SHUT-DOWN VMware VM.
# Create its Windows 11 disk, UEFI and vTPM using VMware's wizard first.
param([Parameter(Mandatory=$true)][string]$VmxPath,
      [ValidateSet(4,6)][int]$VCpus=4,[switch]$CpuOnly,[switch]$LockDisplayOnly)
$ErrorActionPreference='Stop'
$target=(Resolve-Path -LiteralPath $VmxPath).Path
if([IO.Path]::GetExtension($target) -ne '.vmx'){throw 'Expected a .vmx file'}
$lockDir=$target+'.lck'
if(Test-Path -LiteralPath $lockDir){throw 'Power off the VM and close its VMware tab before configuring it'}
if($LockDisplayOnly -and ($CpuOnly -or $PSBoundParameters.ContainsKey('VCpus'))){throw 'Do not combine display locking with CPU settings'}
if($CpuOnly -and !$PSBoundParameters.ContainsKey('VCpus')){throw 'Specify -VCpus for CPU-only changes'}
# Round-trip even non-UTF8 VMX files byte for byte outside the ASCII settings.
$encoding=[Text.Encoding]::GetEncoding(28591)
$original=$encoding.GetString([IO.File]::ReadAllBytes($target))
if($original -match '(?im)^\s*checkpoint\.vmState\s*=\s*"[^"]+"' -or
   $original -match '(?im)^\s*cleanShutdown\s*=\s*"FALSE"' -or
   (Test-Path -LiteralPath ([IO.Path]::ChangeExtension($target,'.vmss')))){
    throw 'VM is suspended or not cleanly powered off'
}
$text=$original
if($LockDisplayOnly){
    # Broadcom 311172. Keep the resolution selected in Windows when the console resizes.
    $settings=[ordered]@{
        'guestInfo.svga.wddm.modeset'='FALSE'
        'guestInfo.svga.wddm.modesetCCD'='FALSE'
        'guestInfo.svga.wddm.modesetLegacySingle'='FALSE'
        'guestInfo.svga.wddm.modesetLegacyMulti'='FALSE'
    }
}else{
    $settings=@{numvcpus="$VCpus";'cpuid.coresPerSocket'="$VCpus"}
    if(!$CpuOnly){
        $settings+=@{memsize='12288';'mks.enable3d'='TRUE';'svga.autodetect'='FALSE';'svga.maxWidth'='2560';'svga.maxHeight'='1440'}
    }
}
foreach($key in $settings.Keys){
    $line=$key+' = "'+$settings[$key]+'"'
    $pattern='(?im)^[ \t]*'+[regex]::Escape($key)+'[ \t]*=[^\r\n]*'
    if([regex]::Matches($text,$pattern).Count -gt 1){throw "Ambiguous VMX setting: $key"}
    if([regex]::IsMatch($text,$pattern)){$text=[regex]::Replace($text,$pattern,[System.Text.RegularExpressions.MatchEvaluator]{param($m) $line})}
    else{$text+="`r`n"+$line}
}
if($text -ceq $original){Write-Output 'VM settings already match.';return}
$backup=$target+'.lushi-backup-'+(Get-Date -Format 'yyyyMMddHHmmssfff')
$temporary=$target+'.'+[guid]::NewGuid()+'.tmp'
try{
    [IO.File]::WriteAllBytes($temporary,$encoding.GetBytes($text))
    if((Test-Path -LiteralPath $lockDir) -or $original -cne $encoding.GetString([IO.File]::ReadAllBytes($target))){
        throw 'VM started or configuration changed during update'
    }
    [IO.File]::Replace($temporary,$target,$backup)
}finally{
    if(Test-Path -LiteralPath $temporary){Remove-Item -LiteralPath $temporary}
}
Write-Output "Configured $target. Backup: $backup. Disk, TPM and networking settings preserved."
