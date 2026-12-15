# Stage the dedicated shares for a persistent VMware guest.
param([string]$GameSource=$env:LUSHI_GAME_SOURCE,[string]$BattleNetInstaller,[guid]$SupervisorUpdate)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$sandbox = Join-Path $root '.local\sandbox'
$game = Join-Path $sandbox 'game'
$prepare=Join-Path $PSScriptRoot 'prepare-sandbox.ps1'
$needsGame=-not (Test-Path -LiteralPath (Join-Path $game 'Hearthstone.exe') -PathType Leaf)
$nat = @(Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias '*VMnet8*' -ErrorAction SilentlyContinue |
    Where-Object { $_.AddressState -eq 'Preferred' -and $_.IPAddress -match '^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)' })
if ($nat.Count -ne 1) { throw '未找到唯一的 主电脑的 VMware NAT 地址。' }
$state = Join-Path $root '.local\vmware'
$exchange = Join-Path $state 'connection'
$secret = Join-Path $state 'secret'
foreach ($directory in $state,$exchange,$secret) {
    $entry = New-Item -Path $directory -ItemType Directory -Force
    if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "VMware 目录不可为链接：$directory" }
}
$tokenPath = Join-Path $secret 'token.txt'
if (-not [IO.File]::Exists($tokenPath)) {
    $bytes = [byte[]]::new(32)
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    $token = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
    $stream = [IO.File]::Open($tokenPath,'CreateNew','Write','None')
    try { $encoded = [Text.Encoding]::ASCII.GetBytes($token); $stream.Write($encoded,0,$encoded.Length) }
    finally { $stream.Dispose() }
}
if ([IO.File]::ReadAllText($tokenPath).Trim() -notmatch '^[0-9a-f]{64}$') { throw 'VMware 控制凭据格式无效。' }
$networkPath=Join-Path $secret 'network.json'
$networkConfig=[ordered]@{host=$nat[0].IPAddress;prefix=[int]$nat[0].PrefixLength}
$savedNetwork=$null
if ([IO.File]::Exists($networkPath)) {
    try { $savedNetwork=[IO.File]::ReadAllText($networkPath) | ConvertFrom-Json -ErrorAction Stop } catch [System.ArgumentException] {}
}
if ($savedNetwork.host -cne $networkConfig.host -or $savedNetwork.prefix -ne $networkConfig.prefix) {
    [IO.File]::WriteAllText($networkPath,($networkConfig | ConvertTo-Json -Compress))
}
if ($SupervisorUpdate) {
    $seedPath=Join-Path $sandbox 'seed'
    $updatePath=Join-Path $seedPath "supervisor-$SupervisorUpdate"
    New-Item -Path $updatePath -ItemType Directory | Out-Null
    foreach ($part in 'vm/batch-driver.mjs','src/policy-models.mjs','vm/guest-service.mjs','src/timed-recovery.mjs','vm/batch-supervisor.mjs','vm/batch-evidence.mjs','runtime/ranked-continuous.mjs','src/loop.mjs','src/runner-lifecycle.mjs','src/sandbox-recovery.mjs','src/select-game-deck.mjs','src/game-decks.mjs','src/rename-retry.mjs','src/ranked-workarea.mjs','src/ranked-settlement.mjs','src/win.mjs','src/input-worker.ps1','src/layout.mjs','src/execute.mjs') {
        $destination=Join-Path $updatePath $part
        New-Item -ItemType Directory -Path (Split-Path $destination -Parent) -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $root $part) -Destination $destination
    }
    Copy-Item -LiteralPath (Join-Path $root 'vm/install-guest-file.ps1') -Destination (Join-Path $seedPath 'vm/install-guest-file.ps1') -Force
    Copy-Item -LiteralPath (Join-Path $root 'vm/launch-game.ps1') -Destination (Join-Path $seedPath 'vm/launch-game.ps1') -Force
} elseif ($needsGame -or $BattleNetInstaller) {
    & $prepare -GameSeedOnly -GameSource $GameSource -BattleNetInstaller $BattleNetInstaller | Out-Null
} else {
    & $prepare -SeedOnly | Out-Null
}
[pscustomobject]@{
    Seed = Join-Path $sandbox 'seed'
    Game = $game
    Exchange = $exchange
    Secret = $secret
    HostAddress = $nat[0].IPAddress
}
