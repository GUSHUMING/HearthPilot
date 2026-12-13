# Package the current working files, including local changes, excluding keys and downloads.
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $root
$destination=Join-Path $root '.local\lushi-guest.zip'
New-Item -ItemType Directory -Path (Split-Path $destination -Parent) -Force | Out-Null
$files=@(& git ls-files --cached --others --exclude-standard) | Sort-Object -Unique
if($LASTEXITCODE -ne 0){throw 'Cannot inventory working files'}
$files=$files | Where-Object {$_ -notmatch '(^|/)(\.git|\.local|node_modules)/|(^|/)\.env(?!\.example$|\.guest\.example$)' -and (Test-Path -LiteralPath (Join-Path $root $_) -PathType Leaf)}
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$stream=[IO.File]::Open($destination,[IO.FileMode]::Create)
$zip=New-Object IO.Compression.ZipArchive($stream,[IO.Compression.ZipArchiveMode]::Create)
try {
    foreach($file in $files){
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,(Join-Path $root $file),$file.Replace('\','/'),[IO.Compression.CompressionLevel]::Fastest) | Out-Null
    }
} finally {$zip.Dispose();$stream.Dispose()}
Write-Output "Guest source package: $destination ($($files.Count) files). Keys, installed tools and model weights excluded."
