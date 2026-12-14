[CmdletBinding()]
param(
    [string]$GameSource = $env:LUSHI_GAME_SOURCE,
    [ValidateSet(4096,6144,8192)][int]$MemoryMB = 8192,
    [string]$BattleNetInstaller,
    [switch]$Launch,
    [switch]$SeedOnly,
    [switch]$GameSeedOnly,
    [ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$PreviewSeed
)
$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$area = Join-Path $project '.local\sandbox'
$seed = Join-Path $area 'seed'
$secret = Join-Path $area 'secret'
$exchange = Join-Path $area 'connection'
$gameCopy = Join-Path $area 'game'
$wsb = Join-Path $area 'Lushi.wsb'
$utf8 = New-Object Text.UTF8Encoding($false)

function Ensure-Directory([string]$Path) {
    $item = New-Item -ItemType Directory -Path $Path -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "目录不可为链接：$Path" }
}
function Copy-Tree([string]$Source, [string]$Destination, [string[]]$Rules = @()) {
    if (-not (Test-Path -LiteralPath $Source -PathType Container)) { throw "找不到目录：$Source" }
    Ensure-Directory $Destination
    & robocopy.exe $Source $Destination /E /XJ /R:1 /W:1 /MT:8 /COPY:DAT /DCOPY:T /NFL /NDL /NJH /NJS /NP @Rules | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "复制失败，代码 $LASTEXITCODE，来源 $Source" }
}
function Copy-File([string]$RelativePath) {
    $source = Join-Path $project $RelativePath
    $target = Join-Path $seed $RelativePath
    Ensure-Directory (Split-Path $target -Parent)
    if ((Test-Path -LiteralPath $target -PathType Leaf) -and
        (Get-FileHash -LiteralPath $source).Hash -eq (Get-FileHash -LiteralPath $target).Hash) { return }
    Copy-Item -LiteralPath $source -Destination $target -Force
}

function Resolve-GameSource([string]$Requested) {
    if ($Requested) { $locations = @($Requested) }
    else {
        $locations = @(${env:ProgramFiles(x86)}, $env:ProgramFiles) | Where-Object { $_ } |
            ForEach-Object { Join-Path $_ 'Hearthstone' }
    }
    foreach ($location in $locations) {
        if (Test-Path -LiteralPath (Join-Path $location 'Hearthstone.exe') -PathType Leaf) { return $location }
    }
    throw '找不到炉石客户端。请用 -GameSource 指向含 Hearthstone.exe 的目录，或设置 LUSHI_GAME_SOURCE。'
}

function Initialize-Control {
foreach ($dir in @($area,$seed,$secret,$exchange)) { Ensure-Directory $dir }
$tokenPath = Join-Path $secret 'token.txt'
if (-not (Test-Path -LiteralPath $tokenPath)) {
    $bytes = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    $token = [BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()
    $stream = [IO.File]::Open($tokenPath,'CreateNew','Write','None')
    try { $data = $utf8.GetBytes($token); $stream.Write($data,0,$data.Length) } finally { $stream.Dispose() }
}
if (([IO.File]::ReadAllText($tokenPath)).Trim() -notmatch '^[0-9a-fA-F]{64}$') { throw '控制台凭据格式错误。' }
}

# Stage a separate copy for offline checks without touching shares, tokens or a running guest.
if ($PreviewSeed) {
    if ($Launch -or $SeedOnly -or $GameSeedOnly) { throw '离线预览不可与启动或同步选项混用。' }
    $previewRoot = Join-Path $project '.wild-upgrade'
    Ensure-Directory $previewRoot
    $seed = Join-Path $previewRoot "seed-$PreviewSeed"
    New-Item -ItemType Directory -Path $seed | Out-Null
} else { Initialize-Control }
$node = Get-ChildItem (Join-Path $project '.local\toolchain\node-v*-win-x64\node.exe') | Select-Object -First 1
if (-not $node) { throw '请先用 scripts/bootstrap.ps1 准备 Node.js。' }

# Only explicitly enumerated project code and public model inputs enter the guest.
foreach ($name in @('package.json','data/cards.enUS.json','data/opponent-prior.json',
    'decks/priest-shadow/list.json','decks/priest-shadow/mulligan.json','decks/priest-shadow/strategy.md',
    'decks/warrior-control/list.json','decks/warrior-control/mulligan.json','decks/warrior-control/strategy.md',
    'decks/warlock-discard/list.json','decks/warlock-discard/mulligan.json','decks/warlock-discard/strategy.md',
    'decks/warrior-pirate-rage/list.json','decks/warrior-pirate-rage/mulligan.json','decks/warrior-pirate-rage/strategy.md',
    'decks/warrior-pirate/list.json','decks/warrior-pirate/mulligan.json','decks/warrior-pirate/strategy.md',
    'scripts/model-check.mjs','vm/guest-service.mjs','vm/check-trial-decks.mjs','vm/model-relay.mjs','vm/batch-evidence.mjs','vm/batch-supervisor.mjs','vm/batch-driver.mjs','vm/legacy-batch-plan.mjs','vm/sandbox-boot.ps1','vm/vmware-boot.ps1','vm/launch-game.ps1','vm/sandbox.env','dashboard/history.mjs',
    'runtime/ranked-continuous.mjs','runtime/health.mjs','runtime/rank.mjs')) { Copy-File $name }
foreach ($name in 'vm/guest-autostart.ps1','vm/guest-dashboard.mjs','vm/guest-performance.ps1',
    'dashboard/server.mjs','dashboard/deck-reviews.mjs','dashboard/public/index.html',
    'dashboard/public/app.css','dashboard/public/app.js','dashboard/public/benedictus.png') { Copy-File $name }
Copy-File 'vm/restore-guest.ps1'
Copy-File 'vm/install-guest-file.ps1'
Copy-Item -LiteralPath (Join-Path $project 'vm/restore-guest.cmd') -Destination (Join-Path $seed 'Restore-Lushi.cmd') -Force
Get-ChildItem (Join-Path $project 'src') -File | Where-Object {
    $_.Extension -eq '.mjs' -or $_.Name -eq 'input-worker.ps1'
} | ForEach-Object { Copy-File ('src\'+$_.Name) }
foreach ($model in 'priest-shadow-0.2.0','warrior-control-0.2.0','priest-shadow-0.2.0+E421','warrior-control-0.2.0+E379','warrior-pirate-0.1.0+E404','warrior-pirate-rage-0.1.0+E406','warlock-discard-0.1.0+E415','warlock-discard-0.1.0+E420') {
    $weight = "models/selfplay/$model.json"
    if (Test-Path -LiteralPath (Join-Path $project $weight) -PathType Leaf) { Copy-File $weight }
}
$seedNode=Join-Path $seed 'node.exe'
if (-not (Test-Path -LiteralPath $seedNode -PathType Leaf) -or (Get-FileHash -LiteralPath $node.FullName).Hash -ne (Get-FileHash -LiteralPath $seedNode).Hash) {
    Copy-Item -LiteralPath $node.FullName -Destination $seedNode -Force
}
if ($PreviewSeed) { Write-Output $seed; return }
if ($SeedOnly) { Write-Output '已同步沙盒启动文件。'; return }

# Keep a host-side seed. Each new sandbox installs a local copy and Battle.net updates it there.
$complete = Join-Path $area 'game-seeded.txt'
if (-not ((Test-Path -LiteralPath $complete -PathType Leaf) -and (Test-Path -LiteralPath (Join-Path $gameCopy 'Hearthstone.exe') -PathType Leaf))) {
    $GameSource = Resolve-GameSource $GameSource
    Write-Output '正在建立独立的游戏副本……'
    Ensure-Directory $gameCopy
    $exclude = @('/XD','Logs','Cache','GPUCache','blob_storage','HsReplay','Cookies','User Data','Crashpad','Code Cache','Local Storage','Session Storage','ecache',
        '/XF','*.log','*.dmp','*.bak','Cookies','Cookies-journal','Login Data','Login Data-journal','Local State','Web Data','Web Data-journal')
    foreach ($dir in @('Data','Hearthstone_Data','MonoBleedingEdge','D3D12','Strings')) {
        if (Test-Path -LiteralPath (Join-Path $GameSource $dir)) {
            Copy-Tree (Join-Path $GameSource $dir) (Join-Path $gameCopy $dir) $exclude
        }
    }
    Get-ChildItem -LiteralPath $GameSource -Directory -Filter 'webviewsupport.*' | ForEach-Object {
        Copy-Tree $_.FullName (Join-Path $gameCopy $_.Name) $exclude
    }
    Get-ChildItem -LiteralPath $GameSource -File -Force | Where-Object {
        $_.Extension -in '.dll','.exe' -or $_.Name -in 'client.config','.product.db','.build.info','Launcher.db','.patch.result'
    } | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $gameCopy $_.Name) -Force }
    [IO.File]::WriteAllText($complete,(Get-Date).ToUniversalTime().ToString('o'),$utf8)
}
if (-not (Test-Path -LiteralPath (Join-Path $gameCopy 'Hearthstone.exe'))) { throw '独立游戏副本不完整。' }

if (-not $BattleNetInstaller) {
    $cachedInstaller = Join-Path $project '.local\installers\Battle.net-Setup-CN.exe'
    if (Test-Path -LiteralPath $cachedInstaller -PathType Leaf) { $BattleNetInstaller = $cachedInstaller }
}
if ($BattleNetInstaller) {
    $sig = Get-AuthenticodeSignature -LiteralPath $BattleNetInstaller
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'O="?Blizzard Entertainment,? Inc\.?') {
        throw '战网安装包必须通过 Blizzard Entertainment 的 Authenticode 签名验证。'
    }
    Copy-Item -LiteralPath $BattleNetInstaller -Destination (Join-Path $seed 'Battle.net-Setup.exe') -Force
}
if ($GameSeedOnly) { return }

$doc = New-Object Xml.XmlDocument
$config = $doc.CreateElement('Configuration')
[void]$doc.AppendChild($config)
function Add-Setting($Parent,[string]$Key,[string]$Value) {
    $entry = $doc.CreateElement($Key); $entry.InnerText = $Value; [void]$Parent.AppendChild($entry)
}
Add-Setting $config 'vGPU' 'Enable'
Add-Setting $config 'Networking' 'Enable'
Add-Setting $config 'MemoryInMB' ([string]$MemoryMB)
Add-Setting $config 'ClipboardRedirection' 'Disable'
Add-Setting $config 'AudioInput' 'Disable'
$mapped = $doc.CreateElement('MappedFolders'); [void]$config.AppendChild($mapped)
function Add-Mapping([string]$HostPath,[string]$GuestPath,[string]$ReadOnly) {
    $item = $doc.CreateElement('MappedFolder'); [void]$mapped.AppendChild($item)
    Add-Setting $item 'HostFolder' (Get-Item -LiteralPath $HostPath).FullName
    Add-Setting $item 'SandboxFolder' $GuestPath
    Add-Setting $item 'ReadOnly' $ReadOnly
}
Add-Mapping $seed 'C:\LushiSeed' 'true'
Add-Mapping $secret 'C:\LushiSecret' 'true'
Add-Mapping $exchange 'C:\LushiExchange' 'false'
Add-Mapping $gameCopy 'C:\HearthstoneSeed' 'true'
$logon = $doc.CreateElement('LogonCommand'); [void]$config.AppendChild($logon)
Add-Setting $logon 'Command' 'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File C:\LushiSeed\vm\sandbox-boot.ps1'
$doc.Save($wsb)
Write-Output "已准备 $wsb"
if ($Launch) {
    $sandbox = Get-Command WindowsSandbox.exe -ErrorAction SilentlyContinue
    if (-not $sandbox) { throw '当前尚无法启动 Windows Sandbox。启用组件后请按 Windows 提示重启。' }
    Start-Process -FilePath $sandbox.Source -ArgumentList ('"'+$wsb+'"')
}
