param([switch]$InstallForCurrentUser,[switch]$Launch)
$ErrorActionPreference='Stop'
$project=Split-Path $PSScriptRoot -Parent
$compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$version='1.0.3650.58'
$sha256='911A472128C82AC8BAA0C486C23342CC9DD6E7DC50D754E676726642CA065C60'
$cache=Join-Path $project '.local\toolchain\webview2-sdk'
$sdk=Join-Path $cache $version
$package=Join-Path $cache "Microsoft.Web.WebView2.$version.nupkg"
$core='Microsoft.Web.WebView2.Core.dll'
$forms='Microsoft.Web.WebView2.WinForms.dll'
$loader='WebView2Loader.dll'
$output=Join-Path $project '炉石启动器.exe'
$native=Join-Path $sdk "native\$loader"

function File-Hash([string]$Path){
    $algorithm=[Security.Cryptography.SHA256]::Create()
    $stream=[IO.File]::OpenRead($Path)
    try {return [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-','')}
    finally {$stream.Dispose();$algorithm.Dispose()}
}

function Install-File([string]$Target,[byte[]]$Contents){
    $directory=[IO.Path]::GetDirectoryName($Target)
    [void][IO.Directory]::CreateDirectory($directory)
    if([IO.File]::Exists($Target)){
        $algorithm=[Security.Cryptography.SHA256]::Create()
        try {if([BitConverter]::ToString($algorithm.ComputeHash($Contents)).Replace('-','') -eq (File-Hash $Target)){return}}
        finally {$algorithm.Dispose()}
    }
    $temp=Join-Path $directory ([guid]::NewGuid().ToString()+'.tmp')
    try {
        [IO.File]::WriteAllBytes($temp,$Contents)
        if([IO.File]::Exists($Target)){[IO.File]::Replace($temp,$Target,[System.Management.Automation.Language.NullString]::Value)}
        else{[IO.File]::Move($temp,$Target)}
    } finally {if([IO.File]::Exists($temp)){[IO.File]::Delete($temp)}}
}

[void][IO.Directory]::CreateDirectory($cache)
if(-not [IO.File]::Exists($package)){
    $download=Join-Path $cache ([guid]::NewGuid().ToString()+'.nupkg')
    try {
        $uri="https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg"
        Invoke-WebRequest -UseBasicParsing -Uri $uri -OutFile $download -TimeoutSec 90
        if((File-Hash $download) -ne $sha256){throw '下载的 WebView2 SDK 校验失败。'}
        [IO.File]::Move($download,$package)
    } finally {if([IO.File]::Exists($download)){[IO.File]::Delete($download)}}
}
if((File-Hash $package) -ne $sha256){throw "WebView2 SDK 校验失败：$package"}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip=[IO.Compression.ZipFile]::OpenRead($package)
try {
    $entries=@{"lib/net462/$core"=(Join-Path $sdk $core); "lib/net462/$forms"=(Join-Path $sdk $forms); "runtimes/win-x64/native/$loader"=$native}
    foreach($path in $entries.Keys){
        $entry=$zip.GetEntry($path)
        if(-not $entry){throw "WebView2 SDK 缺少 $path。"}
        $reader=[IO.BinaryReader]::new($entry.Open())
        try {Install-File $entries[$path] $reader.ReadBytes([int]$entry.Length)} finally {$reader.Dispose()}
    }
} finally {$zip.Dispose()}

$build=Join-Path $cache ([guid]::NewGuid().ToString())
[void][IO.Directory]::CreateDirectory($build)
$compiled=Join-Path $build '炉石启动器.exe'
$audio=Join-Path $build 'SandboxAudio.exe'
try {
    $corePath=Join-Path $sdk $core
    $formsPath=Join-Path $sdk $forms
    $sources=@('launcher\WebViewBootstrap.cs','launcher\Program.cs','launcher\DashboardView.cs') | ForEach-Object {Join-Path $project $_}
    & $compiler /nologo /target:winexe /platform:x64 /main:WebViewBootstrap /optimize+ /codepage:65001 /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Security.dll /reference:System.Web.Extensions.dll /reference:System.Net.Http.dll "/reference:$corePath" "/reference:$formsPath" "/resource:$corePath,$core" "/resource:$formsPath,$forms" "/out:$compiled" @sources
    if($LASTEXITCODE -ne 0){throw '启动器编译失败。'}
    & $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 "/out:$audio" (Join-Path $project 'launcher\SandboxAudio.cs')
    if($LASTEXITCODE -ne 0){throw '沙盒声音组件编译失败。'}
    $audioImage=[IO.File]::ReadAllBytes($audio)
    Install-File (Join-Path $project '.local\launcher-tools\SandboxAudio.exe') $audioImage
    $image=[IO.File]::ReadAllBytes($compiled)
    Install-File $output $image
    Write-Output $output
    if($InstallForCurrentUser){
        $directory=Join-Path $env:LOCALAPPDATA 'Programs\Lushi'
        $installed=Join-Path $directory '炉石启动器.exe'
        Install-File (Join-Path $directory 'SandboxAudio.exe') $audioImage
        Install-File (Join-Path $directory "webview2\$version\native\$loader") ([IO.File]::ReadAllBytes($native))
        Install-File (Join-Path $directory 'project-root.txt') ([Text.Encoding]::UTF8.GetBytes($project))
        Install-File $installed $image
        Write-Output $installed
    }
} finally {
    if([IO.File]::Exists($audio)){[IO.File]::Delete($audio)}
    if([IO.File]::Exists($compiled)){[IO.File]::Delete($compiled)}
    [IO.Directory]::Delete($build)
}
if($Launch){Start-Process -FilePath $output}
