# Export a reproducible launcher distribution from the Git index, without a commit.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Push-Location -LiteralPath $root
try {
    $tree = & git write-tree
    if ($LASTEXITCODE -ne 0) { throw 'Cannot read the Git index.' }
    $paths = @(
        'README.md', '.gitignore', '.gitattributes', '.env.example', 'package.json', 'package-lock.json',
        '启动炉石控制台.cmd', 'docs/隔离运行.md',
        'launcher/*.cs', 'launcher/*.mjs', 'dashboard/*.mjs', 'dashboard/README.md',
        'dashboard/public/index.html', 'dashboard/public/app.js', 'dashboard/public/app.css', 'dashboard/public/benedictus.png',
        'data/cards.enUS.json', 'data/opponent-prior.json', 'src/*.mjs', 'src/input-worker.ps1',
        'decks/priest-shadow/list.json', 'decks/priest-shadow/mulligan.json', 'decks/priest-shadow/strategy.md',
        'decks/warrior-control/list.json', 'decks/warrior-control/mulligan.json', 'decks/warrior-control/strategy.md',
        'decks/warlock-discard/list.json','decks/warlock-discard/mulligan.json','decks/warlock-discard/strategy.md',
    'decks/warrior-pirate-rage/list.json','decks/warrior-pirate-rage/mulligan.json','decks/warrior-pirate-rage/strategy.md',
    'decks/warrior-pirate/list.json', 'decks/warrior-pirate/mulligan.json', 'decks/warrior-pirate/strategy.md',
        'runtime/ranked-continuous.mjs', 'runtime/health.mjs', 'runtime/rank.mjs',
        'scripts/bootstrap.ps1', 'scripts/build-launcher.ps1', 'scripts/prepare-sandbox.ps1', 'scripts/package-launcher.ps1',
        'scripts/prepare-vmware.ps1', 'scripts/start-vmware-console.ps1',
        'scripts/host-node.ps1', 'scripts/start-foreground.ps1', 'scripts/launch-game.ps1', 'scripts/start-isolated.ps1',
        'scripts/sandbox-audio.ps1', 'scripts/sandbox-window.ps1', 'scripts/test-isolation.ps1',
        'scripts/lushi.ps1', 'scripts/model-benchmark.mjs', 'scripts/doctor.mjs',
        'scripts/check-launch-model.mjs', 'scripts/model-check.mjs', 'scripts/request-game.mjs',
        'scripts/review-deck.mjs', 'scripts/deck-review-evidence.mjs',
        'vm/*.mjs', 'vm/*.ps1', 'vm/sandbox.env',
        'test/game-decks.test.mjs', 'test/qwen-decision.test.mjs', 'test/control-warrior.test.mjs',
        'test/sandbox-game-install.test.mjs', 'test/model-relay.test.mjs', 'test/timed-ranked.test.mjs',
        'test/power.test.mjs', 'test/shadow-priest-decisions.test.mjs'
    )
    foreach($model in 'priest-shadow-0.2.0','warrior-control-0.2.0','priest-shadow-0.2.0+E421','warrior-control-0.2.0+E424','warrior-pirate-0.1.0+E435','warrior-pirate-rage-0.1.0+E435','warlock-discard-0.1.0+E415','warlock-discard-0.1.0+E420'){
        $network="models/selfplay/$model.json"
        if(& git ls-files -- $network){$paths+=$network}
    }
    $directory = [IO.Directory]::CreateDirectory((Join-Path $root 'dist')).FullName
    $target = Join-Path $directory 'lushi-launcher-source.zip'
    $temporary = Join-Path $directory ([guid]::NewGuid().ToString() + '.zip')
    try {
        & git archive --format=zip "--output=$temporary" $tree -- @paths
        if ($LASTEXITCODE -ne 0) { throw 'Stage the launcher sources listed in this script before packaging.' }
        if ([IO.File]::Exists($target)) { [IO.File]::Replace($temporary, $target, [System.Management.Automation.Language.NullString]::Value) }
        else { [IO.File]::Move($temporary, $target) }
        Write-Output $target
    } finally { if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) } }
} finally { Pop-Location }
