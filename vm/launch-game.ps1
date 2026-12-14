param([Parameter(Mandatory=$true)][guid]$Request)
$ErrorActionPreference='Stop'
$vmware=$env:LUSHI_GUEST_KIND -eq 'vmware'
if($vmware){
    $machine=Get-CimInstance Win32_ComputerSystem
    if($machine.Manufacturer -ne 'VMware, Inc.' -or $machine.Model -notmatch '^(VMware Virtual Platform|VMware[0-9]+,[0-9]+)$'){exit 1}
    $seed='\\vmware-host\Shared Folders\LushiSeed'
    $exchange='\\vmware-host\Shared Folders\LushiExchange'
}else{
    if($env:USERNAME -ne 'WDAGUtilityAccount'){exit 1}
    $seed='C:\LushiSeed'
    $exchange='C:\LushiExchange'
}
$receipt=Join-Path $exchange "launch-$Request.json"
if(-not (Test-Path -LiteralPath (Join-Path $seed 'vm\sandbox.env')) -or -not (Test-Path -LiteralPath $receipt)){exit 1}
$memory=[math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB,1)
function Report($state,$message,$networks=$null) {
    if(-not (Test-Path -LiteralPath $receipt)){exit 0}
    $json=@{state=$state;message=$message;memoryGiB=$memory;networks=$networks} | ConvertTo-Json -Compress -Depth 6
    [IO.File]::WriteAllText($receipt,$json,[Text.UTF8Encoding]::new($false))
}
function Game-Window {
    Get-Process -Name Hearthstone -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -ne 0 | Select-Object -First 1
}
function Runner-IsActive {
    $lock = 'C:\Lushi\runtime\runner.lock'
    if (-not (Test-Path -LiteralPath $lock)) { return $false }
    $owner = 0
    if (-not [int]::TryParse([IO.File]::ReadAllText($lock).Trim(), [ref]$owner) -or $owner -le 0) { return $true }
    return [bool](Get-Process -Id $owner -ErrorAction SilentlyContinue)
}
function Read-QueueEvidence($Batch,[string]$LogsRoot='C:\Games\Hearthstone\Logs',[DateTimeOffset]$Through) {
    $session = [string]$Batch.queueSession
    $sessionName = [IO.Path]::GetFileName($session)
    if ($sessionName -notmatch '^Hearthstone_\d{4}_\d{2}_\d{2}_\d{2}_\d{2}_\d{2}$' -or
        $session -ne (Join-Path $LogsRoot $sessionName) -or
        !$Batch.queueStartedAt -or !$Batch.finishedAt -or
        @($Batch.queueOffsets).Count -ne 2) { return $null }
    $result = [ordered]@{session=$sessionName;queuedAt=$Batch.queueStartedAt}
    $queued = ([DateTimeOffset]$Batch.queueStartedAt).ToLocalTime().TimeOfDay
    if(!$PSBoundParameters.ContainsKey('Through')){$Through=[DateTimeOffset]$Batch.finishedAt}
    $duration = ($Through-[DateTimeOffset]$Batch.queueStartedAt).TotalSeconds
    $specs = @{
        'Decks.log' = @{offset=$Batch.queueOffsets[0];signals=[ordered]@{deckSelection='Finding Game With Deck:'}}
        'BattleNet.log' = @{offset=$Batch.queueOffsets[1];signals=[ordered]@{
            request='Sending new .*QueueMatchmakingRequest'
            response='(?:Received|Receiving|Response).*QueueMatchmaking(?:Response|Reply)'
            rejection='Games_OnFindGame,\s*\d+'
            disconnect='Bnet_OnDisconnected'
            connected='Bnet_OnConnected'
            matchEvent='Matchmaking\.V2\..*(?:MatchFound|QueueMatchmaking|QueueUpdate|MatchmakingResult|Cancel)'
            gameProtocol='GameUtilities|GameServer|GameSession|GameConnection|ConnectToGame'
            errors='(?:\b(?:Error|Failure|Timeout)\b|\b(?:disconnect|failed|timed out)\b)'
        }}
        'LoadingScreen.log' = @{offset=0;signals=[ordered]@{scene='currMode=\w+'}}
        'Power.log' = @{offset=0;signals=[ordered]@{
            createGame='\bCREATE_GAME\b'
            terminal='tag=PLAYSTATE value=(?:WON|LOST|TIED)\b'
        }}
    }
    foreach ($name in $specs.Keys) {
        $stream = $null
        try {
            $path = Join-Path $session $name
            if ($name -eq 'Power.log' -and ![IO.File]::Exists($path)) { $path=Join-Path $session 'Power_old.log' }
            $stream = [IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::ReadWrite)
            [long]$offset = $specs[$name].offset
            if ($offset -lt 0 -or $offset -gt $stream.Length) { continue }
            if ($stream.Length-$offset -gt 16MB) {
                $result[$name] = @{unavailable=$true;size=$stream.Length}
                continue
            }
            $null = $stream.Seek($offset,[IO.SeekOrigin]::Begin)
            $reader = [IO.StreamReader]::new($stream,[Text.Encoding]::UTF8)
            $lines = $reader.ReadToEnd() -split '\r?\n'
            $lines = @(foreach ($line in $lines) {
                if ($line -notmatch '^\w\s+(\d{2}:\d{2}:\d{2}(?:\.\d+)?)') { continue }
                $after = ([TimeSpan]::Parse($Matches[1])-$queued).TotalSeconds
                if ($after -lt 0) { $after += 86400 }
                if ($after -le $duration) { $line }
            })
            $signals = [ordered]@{}
            foreach ($signal in $specs[$name].signals.Keys) {
                $hits = @($lines -match $specs[$name].signals[$signal])
                $times = @(foreach ($hit in ($hits | Select-Object -Last 5)) {
                    if ($hit -match '^\w\s+(\d{2}:\d{2}:\d{2}(?:\.\d+)?)') { $Matches[1] }
                })
                $signals[$signal] = @{count=$hits.Count;last=$times}
            }
            # Protocol names and error codes are sufficient. Do not export raw game logs.
            $signals['events'] = @(foreach ($line in ($lines -match 'Matchmaking\.V2\.|Games_OnFindGame|currMode=|GameUtilities|GameServer|GameSession|GameConnection|ConnectToGame' | Select-Object -Last 20)) {
                if ($line -match '^\w\s+(\d{2}:\d{2}:\d{2}(?:\.\d+)?).*?((?:\w+\.)*(?:Matchmaking\.V2|GameUtilities|GameServer|GameSession|GameConnection|ConnectToGame)\.[\w.]+|Games_OnFindGame,\s*\d+|currMode=\w+)') {
                    "$($Matches[1]) $($Matches[2])"
                }
            })
            $result[$name] = $signals
        } catch {
            $result[$name] = @{unavailable=$true}
        } finally {
            if ($stream) { $stream.Dispose() }
        }
    }
    return $result
}
function Open-GameWindow([switch]$LoginBattleNet) {
    if (Game-Window) { return $true }
    $battleNetDir=Join-Path ${env:ProgramFiles(x86)} 'Battle.net'
    $launcher=Join-Path $battleNetDir 'Battle.net Launcher.exe'
    $client=Join-Path $battleNetDir 'Battle.net.exe'
    if (-not (Test-Path -LiteralPath $launcher -PathType Leaf)) {
        Report 'setup' '等待国服战网安装完成。请在战网登录窗口出现后完成网易账号验证。'
        $until=(Get-Date).AddMinutes(8)
        while (-not (Test-Path -LiteralPath $launcher -PathType Leaf)) {
            if (-not (Test-Path -LiteralPath $receipt)) { return $false }
            if ((Get-Date) -gt $until) { throw '等待战网安装超时。完成安装后，请重新提交。' }
            Start-Sleep -Seconds 2
        }
    }
    if (Game-Window) { return $true }
    if (-not (Test-Path -LiteralPath $receipt)) { return $false }
    $product='C:\Games\Hearthstone\Hearthstone Beta Launcher.exe'
    if (-not (Test-Path -LiteralPath $product -PathType Leaf)) { throw '沙盒游戏副本缺少炉石启动程序，请重新准备游戏副本。' }
    Start-Process -FilePath $product -WorkingDirectory (Split-Path $product)
    Report 'login' '请在沙盒的战网窗口登录网易账号。若提示定位炉石，选择 C:\Games\Hearthstone。'
    $until=(Get-Date).AddMinutes(5)
    $retry=(Get-Date).AddSeconds(25)
    while (-not (Game-Window)) {
        if (-not (Test-Path -LiteralPath $receipt)) { return $false }
        if ((Get-Date) -gt $until) {
            Report 'waiting' '尚未打开炉石。请在沙盒完成战网登录、游戏定位或更新，再重新提交。'
            return $false
        }
        if ($LoginBattleNet -and (Get-Date) -ge $retry) {
            $retry=(Get-Date).AddSeconds(25)
            if (-not (Get-Process -Name Hearthstone -ErrorAction SilentlyContinue) -and (Test-Path -LiteralPath $client -PathType Leaf)) {
                Start-Process -FilePath $client -ArgumentList '"--exec=launch WTCG"' -WindowStyle Hidden
            }
        }
        Start-Sleep -Seconds 2
    }
    return $true
}
function Complete-DeckRecovery([switch]$RestartGame) {
    $restartArgs=@()
    if ($RestartGame) {
        Report 'recovering' '正在重启炉石并返回狂野套牌页。'
        $restartArgs=@('--restart-idle')
    } else { Report 'recovering' '正在进入炉石的套牌页。' }
    Push-Location -LiteralPath 'C:\Lushi'
    try {
        & 'C:\Lushi\node.exe' '--env-file-if-exists=.env.local' 'src/sandbox-recovery.mjs' $receipt @restartArgs
        if ($LASTEXITCODE -eq 3) { throw '炉石正在对局或无法确认匹配已结束。请在空闲时重试。' }
        if ($LASTEXITCODE -ne 0) { throw '未能进入狂野套牌页，请检查沙盒内的炉石提示。' }
    } finally { Pop-Location }
    Report 'deck_ready' '已进入炉石套牌页。'
}
function Update-GuestService([string]$SupervisorSource) {
    if (Runner-IsActive) { throw '请等本批对战结束后再更新控制服务。' }
    $node='C:\Lushi\node.exe'
    $nic=Get-NetIPConfiguration | Where-Object {$_.IPv4DefaultGateway -and $_.IPv4Address} | Select-Object -First 1
    if (-not $nic) { throw '尚未获取 IPv4 地址。' }
    $env:LUSHI_BIND=@($nic.IPv4Address)[0].IPAddress
    $env:LUSHI_EXCHANGE=$exchange
    $env:LUSHI_SEED=$seed
    $secretPath=if($vmware){'\\vmware-host\Shared Folders\LushiSecret'}else{'C:\LushiSecret'}
    $env:LUSHI_TOKEN_FILE=Join-Path $secretPath 'token.txt'
    $listeners=@(Get-NetTCPConnection -State Listen -LocalAddress $env:LUSHI_BIND -LocalPort 19761 -ErrorAction SilentlyContinue)
    if ($listeners.Count -gt 1) { throw '无法识别控制服务进程。' }
    if ($listeners.Count -eq 1) {
        $service=Get-Process -Id $listeners[0].OwningProcess
        $null=$service.Handle
        $record=Get-CimInstance Win32_Process -Filter "ProcessId=$($service.Id)"
        $serviceEntry='\s+"?(?:C:[/\\]Lushi[/\\])?vm[/\\]guest-service\.mjs"?\s*$'
        if ($record.ExecutablePath -ne $node -or $record.CommandLine -notmatch $serviceEntry) {
            throw '端口上的进程与控制服务的启动命令不一致。'
        }
    }
    $sourceRoot=if($SupervisorSource){$SupervisorSource}else{$seed}
    $parts=if($SupervisorSource){
        @('vm\batch-driver.mjs','vm\guest-service.mjs','src\timed-recovery.mjs','vm\batch-supervisor.mjs','runtime\ranked-continuous.mjs','vm\batch-evidence.mjs','src\loop.mjs','src\runner-lifecycle.mjs',
          'src\sandbox-recovery.mjs','src\select-game-deck.mjs','src\game-decks.mjs','src\rename-retry.mjs','src\ranked-workarea.mjs','src\ranked-settlement.mjs','src\win.mjs','src\input-worker.ps1','src\layout.mjs','src\execute.mjs')
    }else{@('src\model-client.mjs','vm\model-relay.mjs','vm\batch-driver.mjs','vm\guest-service.mjs','src\timed-recovery.mjs','vm\batch-supervisor.mjs')}
    foreach ($part in $parts) {
        $source=Join-Path $sourceRoot $part
        $target=Join-Path 'C:\Lushi' $part
        Install-LushiGuestFile -Source $source -Destination $target
        if ((Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $target).Hash) {
            throw '模型转发服务文件校验失败。'
        }
    }
    if ($SupervisorSource) { return }
    if ($service) {
        $service.Kill()
        if (-not $service.WaitForExit(5000)) { throw '旧版控制服务进程尚未退出。' }
    }
    $next=Start-Process -FilePath $node -ArgumentList '--env-file-if-exists=.env.local','vm/guest-service.mjs' `
        -WorkingDirectory 'C:\Lushi' -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput 'C:\Lushi\runtime\guest-service.out.log' `
        -RedirectStandardError 'C:\Lushi\runtime\guest-service.err.log'
    $until=(Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $until -and -not $next.HasExited) {
        if (Get-NetTCPConnection -State Listen -LocalAddress $env:LUSHI_BIND -LocalPort 19761 -OwningProcess $next.Id -ErrorAction SilentlyContinue) { return }
        Start-Sleep -Milliseconds 250
    }
    throw '控制服务未能恢复连接，请查看控制服务日志。'
}
function Sync-Networks([string]$SourceRoot=$seed) {
    $seed=$SourceRoot
    $lock='C:\Lushi\runtime\runner.lock'
    if (Test-Path -LiteralPath $lock) {
        # A guest shutdown can leave a dead PID. Reuse the runner's exclusive
        # recovery path, which also rejects live, invalid and racing owners.
        if (Runner-IsActive) { throw '已有批次在运行，请在空闲时同步策略网络。' }
        Push-Location -LiteralPath 'C:\Lushi'
        try {
            $recoverLock="import {acquireRunnerLock} from './src/runner-lock.mjs';import {unlink} from 'node:fs/promises';const lock='runtime/runner.lock';await acquireRunnerLock(lock,{archive:lock+'.before-sync-'+process.argv[1]});await unlink(lock)"
            & 'C:\Lushi\node.exe' '--input-type=module' '-e' $recoverLock $Request.ToString()
            if ($LASTEXITCODE -ne 0 -or (Test-Path -LiteralPath $lock)) { throw '无法确认对战进程已退出，已暂停更新。' }
        } finally { Pop-Location }
    }
    foreach ($part in @('vm\batch-driver.mjs','vm\batch-evidence.mjs','scripts\model-check.mjs','runtime\ranked-continuous.mjs','data\cards.enUS.json','src\ranked-workarea.mjs','src\ranked-settlement.mjs','src\win.mjs','src\input-worker.ps1','src\layout.mjs','src\execute.mjs')) {
        Install-LushiGuestFile -Source (Join-Path $seed $part) -Destination (Join-Path 'C:\Lushi' $part)
    }
    Get-ChildItem -LiteralPath (Join-Path $seed 'src') -Filter '*.mjs' -File | ForEach-Object {
        Install-LushiGuestFile -Source $_.FullName -Destination (Join-Path 'C:\Lushi\src' $_.Name)
    }
    $destination = (New-Item -ItemType Directory -Path 'C:\Lushi\models\selfplay' -Force).FullName
    $verified=@{}
    foreach ($profile in 'warrior-pirate','warrior-pirate-rage','warlock-discard') {
    $pirate = (New-Item -ItemType Directory -Path "C:\Lushi\decks\$profile" -Force).FullName
    foreach ($file in 'list.json','strategy.md','mulligan.json') {
        Install-LushiGuestFile -Source (Join-Path $seed ("decks\$profile\"+$file)) -Destination (Join-Path $pirate $file)
    }
    }
    foreach ($model in 'priest-shadow-0.2.0','warrior-control-0.2.0','priest-shadow-0.2.0+E421','warrior-control-0.2.0+E379','warrior-pirate-0.1.0+E404','warrior-pirate-rage-0.1.0+E406','warlock-discard-0.1.0+E415','warlock-discard-0.1.0+E420') {
        $source=Join-Path (Join-Path $seed 'models\selfplay') "$model.json"
        if ($model.Contains('+E') -and -not (Test-Path -LiteralPath $source -PathType Leaf)) { continue }
        $target=Join-Path $destination "$model.json"
        Install-LushiGuestFile -Source $source -Destination $target
        $hash=(Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash
        if ($hash -ne (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash) { throw "权重校验失败：$model" }
        $verified[$model]=$hash.ToLowerInvariant()
    }
    [IO.File]::WriteAllText((Join-Path $exchange 'batch-driver-version.txt'),'2')
    return $verified
}
try{
    . (Join-Path $seed 'vm\install-guest-file.ps1')
    $requestData = [IO.File]::ReadAllText($receipt) | ConvertFrom-Json
    if ($requestData.checkPirates -eq $true) {
        if (-not $vmware -or (Runner-IsActive)) { throw '只可在虚拟机空闲时测试切牌。' }
        Push-Location -LiteralPath 'C:\Lushi'
        try {
            Install-LushiGuestFile -Source (Join-Path $seed 'vm\check-trial-decks.mjs') -Destination 'C:\Lushi\vm\check-trial-decks.mjs'
            $raw=& 'C:\Lushi\node.exe' '--env-file-if-exists=.env.local' 'vm/check-trial-decks.mjs' '--check-pirates'
            if($LASTEXITCODE -ne 0){throw "未通过选牌复核。$($raw | Select-Object -Last 1)"}
            Report 'decks_checked' '已完成切换与返回检查，未匹配。' ($raw | Select-Object -Last 1 | ConvertFrom-Json)
        } finally {Pop-Location}
        exit 0
    }
    if ($requestData.checkDeckGrid -eq $true) {
        if (-not $vmware -or (Runner-IsActive)) { throw '只可在虚拟机空闲时核对套牌。' }
        Push-Location -LiteralPath 'C:\Lushi'
        try {
            $probe=@'
import {createDeckCatalog} from './src/game-decks.mjs';
import {maskMatch,selectedDeckMatches} from './src/select-game-deck.mjs';
import * as selection from './src/select-game-deck.mjs';
import {deckGrid,stop} from './src/win.mjs';
import {join} from 'node:path';
try{
  const catalog=createDeckCatalog(process.env.HEARTHSTONE_LOG_ROOT??'C:/Games/Hearthstone/Logs',join(process.env.LUSHI_EXCHANGE,'ranked-deck-bindings.json'));
  const decks=await catalog(),menu=await deckGrid();
  const scores=decks.filter(d=>d.binding).map(({profile,binding})=>({
    profile,selected:!!selectedDeckMatches(menu,binding),
    title:+maskMatch(menu.title,binding.title).toFixed(3),mode:+maskMatch(menu.mode,binding.mode).toFixed(3),
    tiles:menu.tiles?.map(tile=>+maskMatch(tile,binding.tile).toFixed(3)),
    aligned:menu.tiles?.map(tile=>+(selection.tileMatch??maskMatch)(tile,binding.tile).toFixed(3))}));
  console.log(JSON.stringify({ready:menu.ready,slot:menu.selectedSlot,scores}));
}finally{stop()}
'@
            $raw=& 'C:\Lushi\node.exe' '--env-file-if-exists=.env.local' '--input-type=module' '-e' $probe
            if($LASTEXITCODE -ne 0){throw '未能读取套牌页。'}
            Report 'deck_checked' '已核对当前页套牌特征。' ($raw | Select-Object -Last 1 | ConvertFrom-Json)
        } finally {Pop-Location}
        exit 0
    }
    if ($requestData.checkGuestDesktop -eq $true) {
        if (-not $vmware -or (Runner-IsActive)) { throw '请在虚拟机空闲时检查控制台。' }
        $desktop=@{
            startup=Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath('Startup')) '炉石控制台.lnk')
            shortcut=Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) '炉石控制台.lnk')
            edge=@(Get-Process msedge -ErrorAction SilentlyContinue | Where-Object {$_.MainWindowTitle -match '炉石.*对战台'}).Count
            game=[bool](Game-Window)
            events=@()
        }
        $events='C:\Lushi\runtime\desktop-startup.log'
        if ([IO.File]::Exists($events)) { $desktop.events=@([IO.File]::ReadAllLines($events) | Select-Object -Last 5) }
        $stderr='C:\Lushi\runtime\dashboard-error.log'
        if ([IO.File]::Exists($stderr)) { $desktop.errorBytes=(Get-Item -LiteralPath $stderr).Length }
        try {
            $watch=[Diagnostics.Stopwatch]::StartNew()
            $state=Invoke-RestMethod -Uri 'http://127.0.0.1:17844/api/overview' -TimeoutSec 55
            $desktop.overviewMs=$watch.ElapsedMilliseconds
            $desktop.local=$state.guestLocal
            $desktop.connected=$state.guest.isolated
            $desktop.graphics3D=$state.guest.graphics3D
            $desktop.mirrorVersion=$state.consoleMirrorVersion
            $desktop.autoLogon=((Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon' -Name AutoAdminLogon -ErrorAction SilentlyContinue) -eq '1')
            $desktop.controlsVersion=$state.battleControlsVersion
            $desktop.discardNetwork=$state.guest.candidateNetworks.'warlock-discard'
            $desktop.discardGuide=[bool]$state.guides.'warlock-discard'
            $desktop.discardMenu=(Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:17844/' -TimeoutSec 5).Content.Contains('value="warlock-discard"')
            $desktop.batchTag=$state.guest.batch.tag
            $desktop.historyCount=@($state.games).Count
            $desktop.code=$state.guest.readinessCode
            if($requestData.checkControlInput -eq $true -and $state.consoleMirrorVersion -and
               $state.guest.ready -and -not $state.guest.running -and -not (Runner-IsActive)){
                # An invalid start exercises both sides of the mirror without starting a match.
                $origin='http://127.0.0.1:17844'
                $headers=@{Origin=$origin;'X-Lushi-Token'=$state.token}
                try{
                    $null=Invoke-RestMethod "$origin/api/start" -Method Post -Body '{}' -ContentType 'application/json' -Headers $headers -TimeoutSec 12
                }catch{
                    if($_.Exception.Response){$desktop.startValidation=[int]$_.Exception.Response.StatusCode}
                }
                $view=Get-Process msedge -ErrorAction SilentlyContinue | Where-Object {
                    $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -match '炉石对战台'
                } | Select-Object -First 1
                if($view){
                    $desktop.consoleActivated=(New-Object -ComObject WScript.Shell).AppActivate([int]$view.Id)
                    Start-Sleep -Milliseconds 300
                    Push-Location -LiteralPath 'C:\Lushi'
                    try{
                        $probe="import * as win from './src/win.mjs';import {ensureRankedWorkarea} from './src/ranked-workarea.mjs';try{if(!(await win.rankedMenu()).ready)throw Error('requires_idle_menu');const before=await win.geometry();const after=await win.focus();const area=await ensureRankedWorkarea(win);console.log(JSON.stringify({before:before.focused,after:after.focused,checked:area.checked}))}catch(e){console.log(JSON.stringify({error:e.message}))}finally{win.stop()}"
                        $desktop.input=& 'C:\Lushi\node.exe' '--input-type=module' '-e' $probe | ConvertFrom-Json
                    } finally { Pop-Location }
                }
            }
        } catch { $desktop.checkError=$_.Exception.Message }
        Report 'desktop_checked' '已检查登录启动项和控制台。' $desktop
        exit 0
    }
    if ($requestData.installGuestDesktop -eq $true) {
        if (-not $vmware -or (Runner-IsActive)) { throw '请在 VMware 虚拟机空闲时安装控制台。' }
        Report 'installing' '正在准备虚拟机控制台。'
        $desktopFiles=@('vm\guest-autostart.ps1','vm\guest-dashboard.mjs','dashboard\server.mjs','dashboard\mirror.mjs',
            'dashboard\deck-reviews.mjs','dashboard\history.mjs','dashboard\public\index.html',
            'dashboard\public\app.css','dashboard\public\app.js','dashboard\public\benedictus.png',
            'vm\guest-service.mjs','src\timed-recovery.mjs','runtime\ranked-continuous.mjs','src\input-worker.ps1')
        $sourceRoot=Join-Path $seed "desktop-$Request"
        foreach ($part in $desktopFiles) {
            if (!(Test-Path -LiteralPath (Join-Path $sourceRoot $part) -PathType Leaf)) { throw "缺少控制台文件 $part" }
        }
        [void][IO.Directory]::CreateDirectory('C:\Lushi\dashboard\public')
        foreach ($part in $desktopFiles) {
            Install-LushiGuestFile -Source (Join-Path $sourceRoot $part) -Destination (Join-Path 'C:\Lushi' $part)
        }
        if (Runner-IsActive) { throw '虚拟机已开始对战。' }
        # Only a previous instance of this loopback dashboard can be replaced.
        $listeners=@(Get-NetTCPConnection -State Listen -LocalAddress '127.0.0.1' -LocalPort 17844 -ErrorAction SilentlyContinue)
        if ($listeners.Count -gt 1) { throw '控制台端口冲突。' }
        if ($listeners.Count -eq 1) {
            $ownerId=$listeners[0].OwningProcess
            $worker=Get-Process -Id $ownerId
            $null=$worker.Handle
            $record=Get-CimInstance Win32_Process -Filter "ProcessId=$ownerId"
            if ($record.ExecutablePath -ne 'C:\Lushi\node.exe' -or $record.CommandLine -notmatch '\s+"?vm[/\\]guest-dashboard\.mjs"?\s*$') {
                throw '控制台端口已被其他程序使用。'
            }
            if (Runner-IsActive) { throw '请等待批次结束。' }
            $worker.Kill()
            if (!$worker.WaitForExit(8000)) { throw '旧版虚拟机控制台仍在运行。' }
        }
        $result=& 'C:\Lushi\vm\guest-autostart.ps1' -Install -AtLogon
        if (!$result.registered) { throw '未能确认登录启动项。' }
        Report 'desktop_ready' '已安装虚拟机控制台并启用登录时启动炉石。' $result
        exit 0
    }
    if ($requestData.guestPerformance -eq $true) {
        if (-not $vmware -or (Runner-IsActive)) { throw '请在虚拟机空闲时测试性能。' }
        $sample = & (Join-Path $seed 'vm\guest-performance.ps1')
        Report 'performance' '已完成虚拟机性能采样。' $sample
        exit 0
    }
    if ($requestData.checkPointer -eq $true) {
        if (-not $vmware -or (Test-Path -LiteralPath 'C:\Lushi\runtime\runner.lock')) { throw '只能在 VMware 虚拟机空闲时检查指针。' }
        foreach ($part in 'src\input-worker.ps1','src\win.mjs') {
            Install-LushiGuestFile -Source (Join-Path $seed $part) -Destination (Join-Path 'C:\Lushi' $part)
        }
        Push-Location -LiteralPath 'C:\Lushi'
        try {
            $check="const w=await import('./src/win.mjs');try{console.log(JSON.stringify(await w.pointerProbe()))}catch(e){console.log(JSON.stringify({error:e.message.slice(0,250)}))}finally{w.stop()}"
            $result=& 'C:\Lushi\node.exe' '--input-type=module' '-e' $check
            if($LASTEXITCODE -ne 0){throw '指针测试失败。请返回套牌页再试。'}
            Report 'pointer_checked' '已完成只移动、不点击的指针测试。' ($result | ConvertFrom-Json)
        } finally { Pop-Location }
        exit 0
    }
    if ($requestData.readBatchFailure -is [string]) {
        $tag = $requestData.readBatchFailure
        if (-not $vmware -or $tag -notmatch '^ranked-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$') { throw '对战批次编号无效。' }
        $batch = [IO.File]::ReadAllText((Join-Path 'C:\Lushi\runtime' "$tag\status.json")) | ConvertFrom-Json
        if ($batch.phase -ne 'stopped' -and (Get-Process -Id $batch.pid -ErrorAction SilentlyContinue)) { throw '只可读取已结束批次的退出原因。' }
        $batches = @(Select-String -LiteralPath 'C:\Lushi\runtime\batch.txt' -SimpleMatch " | $tag | " -ErrorAction SilentlyContinue | Select-Object -Last 8 | ForEach-Object { $_.Line })
        $runnerLog = Get-Content -LiteralPath 'C:\Lushi\runtime\guest-runner.log' -Tail 90 -ErrorAction SilentlyContinue
        $failure = if ($runnerLog -match 'heap out of memory|Reached heap limit') { 'node_heap_exhausted' }
            elseif ($runnerLog -match 'ENOSPC|no space left') { 'disk_full' }
            else { $null }
        $game = Get-Process -Name Hearthstone -ErrorAction SilentlyContinue
        $foregroundName=if($batch.error -match 'foreground=(\d+)' -and $Matches[1] -ne '0'){
            $window=[long]$Matches[1]
            (Get-Process | Where-Object { $_.MainWindowHandle -eq $window } | Select-Object -First 1).ProcessName
        }
        $queue=if($batch.queuePending){
            try{
                if($requestData.includeLaterQueueEvidence -eq $true){Read-QueueEvidence $batch -Through ([DateTimeOffset]::Now)}
                else{Read-QueueEvidence $batch}
            }catch{@{unavailable=$true}}
        }
        $sessions=$null
        if($requestData.checkSessions -eq $true -and !(Runner-IsActive)){
            Push-Location -LiteralPath 'C:\Lushi'
            try {
                $probe=@'
import {sessionDir,sceneMode} from './src/reconnect.mjs';
import {snapshot} from './src/power.mjs';
import {basename,dirname,join} from 'node:path';
import {stat} from 'node:fs/promises';
import {stop} from './src/win.mjs';
import * as recovery from './src/sandbox-recovery.mjs';
try{
  const dir=await sessionDir(),game=await snapshot().catch(()=>null);
  const size=file=>stat(join(dir,file)).then(s=>s.size,e=>e.code==='ENOENT'?-1:null);
  console.log(JSON.stringify({active:basename(dir),scene:await sceneMode(),log:game&&basename(dirname(game.source)),
    status:game?.state.status,mtime:game?.mtime,power:await size('Power.log'),decks:await size('Decks.log'),
    battle:await size('BattleNet.log'),previousIdle:await recovery.previousSessionIdle?.(game,{})}));
}finally{stop()}
'@
                $raw=& 'C:\Lushi\node.exe' '--env-file-if-exists=.env.local' '--input-type=module' '-e' $probe
                if($LASTEXITCODE -eq 0){$sessions=$raw | Select-Object -Last 1 | ConvertFrom-Json}
            } finally {Pop-Location}
        }
        Report 'batch_failure' '已读取退出记录。' @{stopReason=$batch.stopReason; error=$batch.error; sessions=$sessions;
            phase=$batch.phase; games=$batch.games; wins=$batch.wins; losses=$batch.losses; runnerFailure=$failure;
            timeline=$batches; queue=$queue; gameProcesses=@($game | Where-Object { $_ }).Count; foregroundName=$foregroundName
            gameStartedAt=@($game | Where-Object { $_ } | ForEach-Object { $_.StartTime.ToString('o') })}
        exit 0
    }
    if ($requestData.recoverInterruptedBatch -is [string]) {
        $tag = $requestData.recoverInterruptedBatch
        if (-not $vmware -or $tag -notmatch '^ranked-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$' -or (Runner-IsActive)) {
            throw '只能在 VMware 虚拟机空闲时补归档已中断的批次。'
        }
        Push-Location -LiteralPath 'C:\Lushi'
        try {
            $recover = "import {acquireRunnerLock} from './src/runner-lock.mjs';import {recoverBatchStatusWriteFailure} from './vm/batch-evidence.mjs';import {unlink} from 'node:fs/promises';const lock='runtime/runner.lock';await acquireRunnerLock(lock,{archive:lock+'.previous-recovery'});try{const {games,wins,losses}=await recoverBatchStatusWriteFailure('runtime',process.env.LUSHI_EXCHANGE,process.argv[1]);console.log(JSON.stringify({games,wins,losses}))}finally{await unlink(lock)}"
            foreach ($part in 'vm\batch-evidence.mjs','src\rename-retry.mjs','src\runner-lock.mjs') {
                Install-LushiGuestFile -Source (Join-Path $seed $part) -Destination (Join-Path 'C:\Lushi' $part)
            }
            $result = & 'C:\Lushi\node.exe' '--input-type=module' '-e' $recover $tag
            if ($LASTEXITCODE -ne 0) { throw '未能补归档该批次，请检查虚拟机里的对局记录。' }
            Report 'batch_archived' '已补归档中断批次的已结算对局。' ($result | ConvertFrom-Json)
        } finally { Pop-Location }
        exit 0
    }
    if ($requestData.checkWriteAccess -eq $true) {
        if (-not $vmware) { throw '此诊断适用于 VMware 虚拟机。' }
        $report = [ordered]@{FreeGiB=[math]::Round(([IO.DriveInfo]::new('C:\')).AvailableFreeSpace/1GB,1)}
        $report.bootHash=(Get-FileHash -LiteralPath 'C:\Lushi\vm\vmware-boot.ps1').Hash
        $report.serviceHash=(Get-FileHash -LiteralPath 'C:\Lushi\vm\guest-service.mjs').Hash
        foreach ($folder in 'runtime','decks\priest-shadow','decks\warrior-control','decks\warrior-pirate','decks\warrior-pirate-rage','decks\warlock-discard') {
            $dir = Join-Path 'C:\Lushi' $folder
            $probe = Join-Path $dir ("write-check-$Request.tmp")
            try {
                $stream = [IO.File]::Open($probe,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
                try { $stream.WriteByte(1) } finally { $stream.Dispose() }
                $write = 'ok'
                Remove-Item -LiteralPath $probe -Force
            } catch { $write = $_.Exception.GetBaseException().Message }
            $strategy = Get-Item -LiteralPath (Join-Path $dir 'strategy.md') -ErrorAction SilentlyContinue
            $report[$folder] = @{write=$write;strategyReadOnly=$strategy.IsReadOnly}
        }
        Report 'diagnostic' '已检查虚拟机写入权限。' $report
        exit 0
    }
    if ($requestData.repairStrategies -eq $true) {
        if (-not $vmware -or (Test-Path -LiteralPath 'C:\Lushi\runtime\runner.lock')) { throw '请在 VMware 虚拟机空闲时修复攻略文件。' }
        foreach ($profile in 'priest-shadow','warrior-control','warrior-pirate','warrior-pirate-rage','warlock-discard') {
            $strategy = Join-Path "C:\Lushi\decks\$profile" 'strategy.md'
            foreach ($path in $strategy,($strategy+'.tmp')) {
                if (Test-Path -LiteralPath $path -PathType Leaf) {
                    $file = Get-Item -LiteralPath $path
                    $file.IsReadOnly = $false
                }
            }
        }
        Report 'strategies_writable' '已取消虚拟机中攻略文件的只读属性。'
        exit 0
    }
    if ($requestData.shutdown -eq $true) {
        if (-not $vmware -or (Test-Path -LiteralPath 'C:\Lushi\runtime\runner.lock')) { throw '请在炉石虚拟机空闲时关机。' }
        if (Game-Window) {
            Push-Location -LiteralPath 'C:\Lushi'
            try {
                $check="const w=await import('./src/win.mjs');try{const m=await w.rankedMenu();if(!m.ready)process.exitCode=1}finally{w.stop()}"
                & 'C:\Lushi\node.exe' '--input-type=module' '-e' $check
                if ($LASTEXITCODE -ne 0) { throw '无法确认炉石停在套牌页，请先正常退出游戏再关机。' }
            } finally { Pop-Location }
        }
        & (Join-Path $env:WINDIR 'System32\shutdown.exe') /s /t 0
        if ($LASTEXITCODE -ne 0) { throw 'Windows 未接受正常关机请求。' }
        exit 0
    }
    if ($requestData.widescreen -eq $true) {
        if (-not $vmware -or (Test-Path -LiteralPath 'C:\Lushi\runtime\runner.lock')) { throw '请在 VMware 虚拟机空闲时调整分辨率。' }
        $resolution = Join-Path $env:ProgramFiles 'VMware\VMware Tools\VMwareResolutionSet.exe'
        if (-not (Test-Path -LiteralPath $resolution -PathType Leaf)) { throw '未找到 VMware Tools 的分辨率工具。' }
        Add-Type -AssemblyName System.Windows.Forms
        $job = Start-Process -FilePath $resolution -ArgumentList '0 1 , 0 0 1920 1080' -WindowStyle Hidden -PassThru -Wait
        Start-Sleep -Seconds 2
        $screen = [Windows.Forms.SystemInformation]::PrimaryMonitorSize
        if ($job.ExitCode -ne 0 -or [math]::Abs($screen.Width * 9 - $screen.Height * 16) -gt 16) {
            throw "VMware 分辨率工具返回 $($job.ExitCode)，当前屏幕 $($screen.Width)×$($screen.Height)。"
        }
        Report 'display_ready' "虚拟机屏幕已设为 $($screen.Width)×$($screen.Height)。"
        exit 0
    }
    if ($requestData.installCandidates) {
        $version=[guid]::Empty
        if (-not $vmware -or -not [guid]::TryParseExact($requestData.installCandidates,'D',[ref]$version) -or (Runner-IsActive)) {
            throw '请在虚拟机空闲时安装候选网络。'
        }
        $root=Join-Path $seed "candidates-$version"
        $listeners=@(Get-NetTCPConnection -State Listen -LocalPort 19761 -ErrorAction Stop)
        if ($listeners.Count -ne 1) { throw '无法确定唯一的控制服务进程。' }
        $ownerId=$listeners[0].OwningProcess
        $worker=Get-Process -Id $ownerId
        $null=$worker.Handle
        $record=Get-CimInstance Win32_Process -Filter "ProcessId=$ownerId"
        $parent=Get-CimInstance Win32_Process -Filter "ProcessId=$($record.ParentProcessId)"
        if ($record.ExecutablePath -ne 'C:\Lushi\node.exe' -or $record.CommandLine -notmatch '\s+"?(?:C:[/\\]Lushi[/\\])?vm[/\\]guest-service\.mjs"?\s*$' -or
            $parent.Name -ne 'powershell.exe' -or $parent.CommandLine -notmatch 'vmware-boot\.ps1"?\s+-Start\b') {
            throw '未确认虚拟机控制服务由 VMware 启动任务监管，已保留现有服务。'
        }
        Report 'installing' '正在校验并安装候选策略。'
        $networks=Sync-Networks -SourceRoot $root
        foreach ($part in 'dashboard/public/app.css','dashboard/public/app.js','dashboard/public/index.html','vm/guest-service.mjs') {
            Install-LushiGuestFile -Source (Join-Path $root $part) -Destination (Join-Path 'C:\Lushi' $part)
        }
        if (Runner-IsActive) { throw '请等待批次结束。' }
        # The boot task can tear down this installer along with its parent.
        # Publish hashes first. The host must recheck /status before starting a batch.
        Report 'candidates_staged' '已校验文件，等待虚拟机控制服务加载新网络。' $networks
        $worker.Kill()
        exit 0
    }
    if ($requestData.installRandomTrial) {
        $version=[guid]::Empty
        if (-not $vmware -or -not [guid]::TryParseExact($requestData.installRandomTrial,'D',[ref]$version) -or (Runner-IsActive)) {
            throw '请在 VMware 虚拟机空闲时安装随机策略试用。'
        }
        $sourceRoot = Join-Path $seed "trial-$version"
        $installed = @{}
        $trialArgs=@()
        $parts = @('models/selfplay/priest-shadow-0.2.0+E389.json',
                   'vm/batch-driver.mjs','runtime/ranked-continuous.mjs','vm/batch-evidence.mjs','src/select-game-deck.mjs',
                   'src/game-decks.mjs','src/sandbox-recovery.mjs','src/reconnect.mjs','src/await-game.mjs','vm/check-trial-decks.mjs',
                   'src/ranked-workarea.mjs','src/ranked-settlement.mjs','src/input-worker.ps1','src/win.mjs','src/loop.mjs','src/execute.mjs','src/layout.mjs')
        if ($null -ne $requestData.priestId) {
            if ([string]$requestData.priestId -notmatch '^[0-9]+$') { throw '暗牧套牌 ID 无效。' }
            $trialArgs=@([string]$requestData.priestId)
        } else { $parts+='models/selfplay/warrior-control-0.2.0+E389.json' }
        foreach ($part in $parts) {
            if (-not (Test-Path -LiteralPath (Join-Path $sourceRoot $part) -PathType Leaf)) { throw "试用文件缺失 $part" }
        }
        foreach ($part in $parts) {
            $source = Join-Path $sourceRoot $part
            $target = Join-Path 'C:\Lushi' $part
            Install-LushiGuestFile -Source $source -Destination $target
            $hash = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash
            if ($hash -ne (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash) { throw "试用文件校验失败 $part" }
            $installed[$part] = $hash.ToLowerInvariant()
        }
        Push-Location -LiteralPath 'C:\Lushi'
        try {
            & 'C:\Lushi\node.exe' --check 'runtime/ranked-continuous.mjs'
            if ($LASTEXITCODE) { throw '试用控制器语法检查失败。' }
            $env:LUSHI_EXCHANGE=$exchange
            $ids=& 'C:\Lushi\node.exe' '--env-file-if-exists=.env.local' 'vm/check-trial-decks.mjs' @trialArgs
            if ($LASTEXITCODE) {
                $cause=if ($ids -match '^ranked_workarea_[a-z0-9_]+$') { $ids } else { 'guest_preflight' }
                throw "虚拟机预检失败，未启动匹配。$cause"
            }
            $probe=$ids | ConvertFrom-Json
            $verifiedIds=$probe.decks
            $installed.handSlots=$probe.handSlots
            $installed.checked=$probe.checked
            $installed.moved=$probe.moved
            $installed.originBefore=$probe.originBefore
            $installed.originAfter=$probe.originAfter
            $installed.workBottom=$probe.workBottom
            if ($trialArgs.Count) {
                if ($verifiedIds.Count -ne 1 -or [string]$verifiedIds[0] -ne $trialArgs[0]) { throw '无法核实指定暗牧。' }
                $installed.verifiedDecks=@([string]$verifiedIds[0])
            } else {
                if ($verifiedIds.Count -ne 2) { throw '无法核实两副套牌。' }
                $installed.verifiedDecks=@([string]$verifiedIds[0],[string]$verifiedIds[1])
            }
        } finally { Pop-Location }
        Report 'trial_installed' '指定试用策略已验证，未重启虚拟机控制服务。' $installed
        exit 0
    }
    if ($requestData.updateBatchSupervisor) {
        $version=[guid]::Empty
        if(-not $vmware -or -not [guid]::TryParseExact($requestData.updateBatchSupervisor,'D',[ref]$version)){throw '无效的 VMware 虚拟机更新。'}
        Update-GuestService -SupervisorSource (Join-Path $seed "supervisor-$version")
        Report 'batch_supervisor_staged' '长时批次自动恢复文件已安装，下次启动虚拟机控制服务时加载。'
        exit 0
    }
    if ($requestData.updateModelRelay -eq $true) {
        if($vmware){throw '请通过 VMware 虚拟机启动任务更新控制服务。'}
        Update-GuestService
        Report 'model_relay_ready' '模型转发服务已更新。'
        exit 0
    }
    if ($requestData.syncNetworks -eq $true) {
        if($vmware){throw '请通过 VMware 虚拟机启动任务同步策略网络。'}
        $networks=Sync-Networks
        Report 'networks_ready' '策略网络已同步并通过校验。' $networks
        exit 0
    }
    # This entry point lives on the read-only seed. An existing signed-in guest
    # can pick up the per-batch runner without restarting its control service.
    $recoverDeck=$requestData.recoverDeck -eq $true -or $requestData.restartGame -eq $true
    $loginBattleNet=$requestData.loginBattleNet -eq $true
    if (($recoverDeck -or $loginBattleNet) -and (Runner-IsActive)) { throw '已有批次在运行。' }
    $runnerRelease=$null
    $runnerPointer=Join-Path $seed 'vm\runner-release.txt'
    if($vmware -and [IO.File]::Exists($runnerPointer)){
        $runnerId=[guid]::Empty
        if([guid]::TryParseExact([IO.File]::ReadAllText($runnerPointer).Trim(),'D',[ref]$runnerId)){
            $runnerRelease=Join-Path $seed "trial-$runnerId"
        }
    }
    foreach ($part in @('vm\batch-evidence.mjs','vm\batch-supervisor.mjs','vm\legacy-batch-plan.mjs','runtime\ranked-continuous.mjs','src\batch-limit.mjs','src\rename-retry.mjs','src\runner-lock.mjs','src\runner-lifecycle.mjs','src\sandbox-recovery.mjs','src\reconnect.mjs','src\await-game.mjs','src\loop.mjs','src\execute.mjs','src\model-client.mjs','src\ranked-workarea.mjs','src\ranked-settlement.mjs','src\win.mjs','src\input-worker.ps1','src\layout.mjs','vm\batch-driver.mjs')) {
        $source=Join-Path $seed $part
        if($runnerRelease -and $part -in @('runtime\ranked-continuous.mjs','src\sandbox-recovery.mjs','src\await-game.mjs')){
            $versioned=Join-Path $runnerRelease $part
            if([IO.File]::Exists($versioned) -and
                [IO.File]::GetLastWriteTimeUtc($versioned) -gt [IO.File]::GetLastWriteTimeUtc($source)){$source=$versioned}
        }
        Install-LushiGuestFile -Source $source -Destination (Join-Path 'C:\Lushi' $part)
    }
    [IO.File]::WriteAllText((Join-Path $exchange 'runner-with-evidence.txt'),$Request.ToString())
    if ($recoverDeck) {
        Complete-DeckRecovery -RestartGame:($requestData.restartGame -eq $true)
        exit 0
    }
    if (-not (Open-GameWindow -LoginBattleNet:$loginBattleNet)) { exit 0 }
    if ($loginBattleNet) { Complete-DeckRecovery }
    else { Report 'ready' '炉石窗口已打开。选好套牌后，可在对战控制台开始对局。' }
}catch{Report 'error' $_.Exception.Message;exit 1}
