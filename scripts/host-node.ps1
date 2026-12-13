$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
# The host dashboard starts Codex under the signed-in user's account. Use
# installed Node first: a binary on a Low-labelled project volume inherits
# that label and cannot open the user's Codex state database.
$installed=Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$candidates=@()
if(Get-Command Get-AppxPackage -ErrorAction SilentlyContinue){
    $pkg=Get-AppxPackage 'OpenAI.CodexPrimaryRuntime*' -ErrorAction SilentlyContinue | Sort-Object Version -Descending | Select-Object -First 1
    if($pkg.InstallLocation){$candidates+=Join-Path $pkg.InstallLocation 'dependencies\node\bin\node.exe'}
}
if($installed){$candidates+=$installed.Source}
$candidates+=@(Get-ChildItem -Path (Join-Path $root '.local\toolchain\node-v*-win-x64\node.exe') -ErrorAction SilentlyContinue | ForEach-Object FullName)
$node=$candidates | ForEach-Object {Get-Item -LiteralPath $_ -ErrorAction SilentlyContinue} | Where-Object {$_.VersionInfo.FileMajorPart -ge 24} | Select-Object -First 1
if(-not $node){throw '请安装 Node.js 24 或运行 scripts/bootstrap.ps1。'}
$node.FullName
