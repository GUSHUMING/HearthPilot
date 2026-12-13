# Portable Node + dependencies. No administrator rights or global PATH changes.
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $root
$toolchain=Join-Path $root '.local\toolchain'
New-Item -ItemType Directory -Path $toolchain -Force | Out-Null
$node=Get-ChildItem -Path (Join-Path $toolchain 'node-v*-win-x64\node.exe') -ErrorAction SilentlyContinue | Select-Object -First 1
if(-not $node){
    $releases=Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json'
    $release=$releases | Where-Object {$_.version -match '^v24\.' -and $_.lts} | Select-Object -First 1
    if(-not $release){throw 'No Node 24 LTS release in the official index'}
    $name="node-$($release.version)-win-x64.zip"
    $archive=Join-Path $toolchain $name
    $base="https://nodejs.org/dist/$($release.version)"
    $sums=(Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt").Content
    $line=$sums -split "`n" | Where-Object {$_ -match ('\s+'+[regex]::Escape($name)+'\s*$')}
    if(-not $line){throw 'Official Node checksum not found'}
    $expected=($line -split '\s+')[0]
    Invoke-WebRequest -UseBasicParsing -Uri "$base/$name" -OutFile $archive
    if((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $expected){throw 'Node archive checksum mismatch'}
    Expand-Archive -LiteralPath $archive -DestinationPath $toolchain -Force
    $node=Get-Item -LiteralPath (Join-Path $toolchain "node-$($release.version)-win-x64\node.exe")
}
$env:PATH=$node.DirectoryName+';'+$env:PATH
& $node.FullName --version
& (Join-Path $node.DirectoryName 'npm.cmd') ci --ignore-scripts --no-audit --no-fund
if($LASTEXITCODE -ne 0){throw 'Dependency installation failed'}
if(-not (Test-Path -LiteralPath '.env.local')){Copy-Item -LiteralPath '.env.example' -Destination '.env.local'}
Write-Output 'Ready. Use scripts\lushi.ps1 check or scripts\lushi.ps1 benchmark.'
