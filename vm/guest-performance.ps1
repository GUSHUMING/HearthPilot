# A short, idle-only guest sample. No window capture or command lines.
$os = Get-CimInstance Win32_OperatingSystem
$video = Get-CimInstance Win32_VideoController
$logical = [Environment]::ProcessorCount
$sample = @{
    logical = $logical
    memoryMB = [int]($os.TotalVisibleMemorySize / 1024)
    freeMB = [int]($os.FreePhysicalMemory / 1024)
    diskFreeGB = [math]::Round(([IO.DriveInfo]::new('C:\')).AvailableFreeSpace / 1GB, 1)
    graphics = @($video | Select-Object Name,DriverVersion,CurrentHorizontalResolution,CurrentVerticalResolution,CurrentRefreshRate)
    tools = [string](Get-Service -Name VMTools -ErrorAction SilentlyContinue).Status
    edge = Test-Path -LiteralPath (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe')
    task = [string](Get-ScheduledTask -TaskName LushiGuest -ErrorAction SilentlyContinue).State
    session = [Diagnostics.Process]::GetCurrentProcess().SessionId
}
$before = @{}
foreach ($proc in Get-Process) { $before[$proc.Id] = $proc.CPU }
$timer = [Diagnostics.Stopwatch]::StartNew()
$sample.counters = @(foreach ($i in 1..4) {
    Start-Sleep -Seconds 1
    $cpu = Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'"
    $mem = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
    $disk = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter "Name='_Total'"
    @{cpu=$cpu.PercentProcessorTime;pagesIn=$mem.PagesInputPersec;diskQueue=$disk.CurrentDiskQueueLength;diskBusy=$disk.PercentDiskTime}
})
$seconds = $timer.Elapsed.TotalSeconds
$sample.top = @(Get-Process | Where-Object { $before.ContainsKey($_.Id) -and $_.CPU -ne $null } |
    ForEach-Object {
        [pscustomobject]@{name=$_.ProcessName;cpu=[math]::Round(100*($_.CPU-$before[$_.Id])/$seconds/$logical,1);mb=[int]($_.WorkingSet64/1MB)}
    } | Sort-Object cpu -Descending | Select-Object -First 7)
$options = Join-Path $env:LOCALAPPDATA 'Blizzard\Hearthstone\options.txt'
if (Test-Path -LiteralPath $options) {
    $sample.displayOptions = @([IO.File]::ReadAllLines($options) | Where-Object {
        $_ -match '^(graphics(width|height|fullscreen|quality|vsync)|targetframerate|vsync|framerate|maxfps|backgroundfps)=\w+$'
    })
}
$sample.battleNet = Test-Path -LiteralPath (Join-Path ${env:ProgramFiles(x86)} 'Battle.net\Battle.net.exe')
$sample
