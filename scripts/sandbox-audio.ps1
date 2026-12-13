# This is called under the same project lock as sandbox startup and window commands.
function Wait-SandboxSoundWorker($Root, [guid]$InstanceId, [int]$ViewerId, [bool]$SoundOn) {
    $viewer = Get-Process -Id $ViewerId -ErrorAction Stop
    try { $ticks = $viewer.StartTime.ToUniversalTime().Ticks } finally { $viewer.Dispose() }
    $name = "Local\LushiAudio-$InstanceId-$ViewerId-$ticks"
    $suffix = if ($SoundOn) { '-on' } else { '-muted' }
    $ready = [Threading.EventWaitHandle]::new($false, 'ManualReset', $name + $suffix)
    $guard = $null
    try {
        if (-not [Threading.Mutex]::TryOpenExisting($name, [ref]$guard)) {
            $installed = Join-Path $env:LOCALAPPDATA 'Programs\Lushi'
            $locator = Join-Path $installed 'project-root.txt'
            $exe = Join-Path $Root '.local\launcher-tools\SandboxAudio.exe'
            $installedExe = Join-Path $installed 'SandboxAudio.exe'
            if ([IO.File]::Exists($installedExe) -and [IO.File]::Exists($locator) -and
                [IO.File]::ReadAllText($locator).Trim() -eq $Root) { $exe = $installedExe }
            if (-not [IO.File]::Exists($exe)) { throw '找不到声音组件，请重新构建启动器。' }
            Start-Process -FilePath $exe -WorkingDirectory $Root -ArgumentList @($InstanceId.ToString(),$ViewerId,$ticks) -WindowStyle Hidden
        }
        if (-not $ready.WaitOne(5000)) { throw '沙盒音频设备暂未就绪，请稍后重试。' }
    } finally {
        if ($guard) { $guard.Dispose() }
        $ready.Dispose()
    }
}

function Set-WorkspaceSandboxSound($Root, [guid]$InstanceId, [ValidateSet('Keep','Mute','Unmute')]$Mode) {
    $viewers = @(Get-SandboxSessionProcess $InstanceId)
    if (-not $viewers.Count) {
        if ($Mode -eq 'Keep') { return }
        throw '请先连接项目沙盒，再切换声音。'
    }
    $flag = Join-Path $Root ".local\sandbox\sound-on-$InstanceId.flag"
    $wasOn = [IO.File]::Exists($flag)
    try {
        if ($Mode -eq 'Mute') { [IO.File]::Delete($flag) }
        if ($Mode -eq 'Unmute') { [IO.File]::WriteAllText($flag, '') }
        $on = [IO.File]::Exists($flag)
        foreach ($viewerId in $viewers) { Wait-SandboxSoundWorker $Root $InstanceId $viewerId $on }
    } catch {
        if ($Mode -ne 'Keep') {
            if ($wasOn) { [IO.File]::WriteAllText($flag, '') } else { [IO.File]::Delete($flag) }
        }
        throw
    }
}
