param(
    [ValidateSet('priest-shadow','warrior-control','warlock-discard','warrior-pirate','warrior-pirate-rage')]
    [string]$ProfileName='priest-shadow',
    [ValidateSet('candidate','selfplay','auto','language')][string]$Driver='candidate',
    [ValidateRange(1,999)][int]$Count=1,
    [guid]$Request=[guid]::NewGuid(),
    [switch]$SelectModel
)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$root=Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $root
$node=& (Join-Path $PSScriptRoot 'host-node.ps1')
if($SelectModel){
    $pending=Join-Path $root ".local\launcher\pending-$Request.json"
    try {
        & $node scripts/check-launch-model.mjs $Request --activate
        exit $LASTEXITCODE
    } finally {Remove-Item -LiteralPath $pending -Force -ErrorAction SilentlyContinue}
}
$config=Join-Path $env:LOCALAPPDATA 'Blizzard\Hearthstone\log.config'
if(-not (Test-Path -LiteralPath $config -PathType Leaf)){throw '请先按 docs/LOCAL_SETUP.md 启用炉石日志，再重新启动游戏。'}
$power=[regex]::Match([IO.File]::ReadAllText($config),'(?ims)^\s*\[Power\]\s*(.*?)(?=^\s*\[|\z)')
if(-not $power.Success -or $power.Groups[1].Value -notmatch '(?im)^\s*FilePrinting\s*=\s*True\s*$'){
    throw '需要先在炉石日志设置中为 Power 开启 FilePrinting，保存后重新启动游戏。'
}
$games=@(Get-Process -Name Hearthstone -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -ne 0)
if($games.Count -ne 1 -or -not $games[0].Path){throw '请打开一个炉石窗口，选好天梯套牌。'}
$env:HEARTHSTONE_LOG_ROOT=Join-Path (Split-Path $games[0].Path) 'Logs'
$env:TEMP=$env:TMP=(New-Item -ItemType Directory -Path (Join-Path $root '.local\worker-temp') -Force).FullName
$env:LUSHI_FOREGROUND='1'
$env:LUSHI_FOREGROUND_ID=$Request.ToString()
$env:LUSHI_BATCH_DRIVER=$Driver
$env:JEV_DECK=$ProfileName
$env:JEV_LOCAL_DESKTOP='1'
$stop=Join-Path $root "runtime\stop-$Request"
try {
    Write-Output '请在 6 秒内切到炉石天梯套牌页，保持窗口在最前方。'
    Start-Sleep -Seconds 6
    if(Test-Path -LiteralPath $stop){Write-Output '已取消。';exit 0}
    & $node runtime/ranked-continuous.mjs "--games=$Count" --local-desktop --no-record
    exit $LASTEXITCODE
} finally {Remove-Item -LiteralPath $stop -Force -ErrorAction SilentlyContinue}
