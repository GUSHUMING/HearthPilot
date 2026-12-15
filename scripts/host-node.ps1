param([string]$RunningExecutable)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
# The host dashboard starts Codex under the signed-in user's account. Use
# installed Node first: a binary on a Low-labelled project volume inherits
# that label and cannot open the user's Codex state database.
$installed=Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$candidates=@()
if(Get-Command Get-AppxPackage -ErrorAction SilentlyContinue){
    # AppX enumeration can throw even with SilentlyContinue on restricted desktops.
    try {
        $packages=@(Get-AppxPackage 'OpenAI.CodexPrimaryRuntime*' -ErrorAction Stop | Sort-Object Version -Descending)
    } catch {
        $packages=@()
    }
    $pkg=$packages | Select-Object -First 1
    # An idle dashboard can predate a runtime update. Only recognize a runner
    # from a still-registered package of the same publisher. New launches
    # always select the latest runtime.
    if($RunningExecutable -and $pkg.PublisherId){
        foreach($other in $packages){
            if(!$other.InstallLocation -or $other.PublisherId -ne $pkg.PublisherId){continue}
            $previous=Join-Path $other.InstallLocation 'dependencies\node\bin\node.exe'
            if($previous -eq $RunningExecutable){$candidates+=$previous;break}
        }
    }
    if($pkg.InstallLocation){$candidates+=Join-Path $pkg.InstallLocation 'dependencies\node\bin\node.exe'}
}
if($installed){$candidates+=$installed.Source}
$candidates+=@(Get-ChildItem -Path (Join-Path $root '.local\toolchain\node-v*-win-x64\node.exe') -ErrorAction SilentlyContinue | ForEach-Object FullName)
$node=$candidates | ForEach-Object {Get-Item -LiteralPath $_ -ErrorAction SilentlyContinue} | Where-Object {$_.VersionInfo.FileMajorPart -ge 24} | Select-Object -First 1
if(-not $node){throw '请安装 Node.js 24 或运行 scripts/bootstrap.ps1。'}
$node.FullName
