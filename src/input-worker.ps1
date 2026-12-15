# Line protocol worker: reads one JSON command per stdin line, writes one JSON line back.
# Spawned and owned by src/win.mjs. Never run this by hand against a live game.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type @"
using System;using System.Runtime.InteropServices;
public class Hs {
 [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h,out RECT r);
 [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h,ref POINT p);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out RECT r);
 [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h,uint flags);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern bool GetMonitorInfo(IntPtr monitor,ref MONITORINFO info);
 [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int height,uint flags);
 [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
 [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
 [DllImport("user32.dll",SetLastError=true)] public static extern uint SendInput(uint n,INPUT[] p,int cb);
 [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
 [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
 [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h,IntPtr dc,uint flags);
 [StructLayout(LayoutKind.Sequential)] public struct RECT{public int L,T,R,B;}
 [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO {public int size;public RECT monitor,work;public uint flags;}
 [StructLayout(LayoutKind.Sequential)] public struct POINT{public int X,Y;}
 [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT{public int dx;public int dy;public uint mouseData;public uint dwFlags;public uint time;public IntPtr dwExtraInfo;}
 [StructLayout(LayoutKind.Sequential)] public struct INPUT{public uint type;public MOUSEINPUT mi;}
 const uint MOVE=0x0001,LDOWN=0x0002,LUP=0x0004,RDOWN=0x0008,RUP=0x0010,ABS=0x8000,VDESK=0x4000;
 static INPUT Mk(uint flags,int x,int y){INPUT i=new INPUT();i.type=0;i.mi.dwFlags=flags;i.mi.dx=x;i.mi.dy=y;return i;}
 // Screen pixels -> the 0..65535 absolute range. The divisor is vw, not vw-1: Windows maps the
 // value back with (dx * vw) >> 16, so dividing by vw-1 landed the pointer one pixel short of
 // every target -- measured, not assumed, by comparing GetCursorPos with the aim point.
 static void Norm(int sx,int sy,out int nx,out int ny){
  int vx=GetSystemMetrics(76),vy=GetSystemMetrics(77),vw=GetSystemMetrics(78),vh=GetSystemMetrics(79);
  nx=(int)Math.Round((sx-vx+0.5)*65536.0/vw);ny=(int)Math.Round((sy-vy+0.5)*65536.0/vh);
 }
 // Every sender returns what SendInput returned: 0 means the event was never injected at all
 // (UIPI, an elevated foreground window, a low-level hook eating it), which from the outside
 // looks exactly like a click on nothing, and GetLastWin32Error says which.
 public static IntPtr RequiredForeground = IntPtr.Zero;
 public static uint Move(int sx,int sy){
  if(RequiredForeground != IntPtr.Zero && GetForegroundWindow()!=RequiredForeground) return 0;
  int nx,ny;Norm(sx,sy,out nx,out ny);
  return SendInput(1,new INPUT[]{Mk(MOVE|ABS|VDESK,nx,ny)},Marshal.SizeOf(typeof(INPUT)));}
 public static uint Down(){if(RequiredForeground!=IntPtr.Zero && GetForegroundWindow()!=RequiredForeground)return 0;return SendInput(1,new INPUT[]{Mk(LDOWN,0,0)},Marshal.SizeOf(typeof(INPUT)));}
 public static uint Up(){return SendInput(1,new INPUT[]{Mk(LUP,0,0)},Marshal.SizeOf(typeof(INPUT)));}
 public static uint RDown(){if(RequiredForeground!=IntPtr.Zero && GetForegroundWindow()!=RequiredForeground)return 0;return SendInput(1,new INPUT[]{Mk(RDOWN,0,0)},Marshal.SizeOf(typeof(INPUT)));}
 public static uint RUp(){return SendInput(1,new INPUT[]{Mk(RUP,0,0)},Marshal.SizeOf(typeof(INPUT)));}
 public static long WindowAtCursor(){POINT p;GetCursorPos(out p);return (long)WindowFromPoint(p);}
 [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h,uint flags);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int cmd);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,System.Text.StringBuilder text,int count);
 public static long RootAtCursor(){return (long)GetAncestor((IntPtr)WindowAtCursor(),2);}
 // Check each possible rounded input pixel without moving the real pointer.
 public static int FirstBlocked(IntPtr game,int ox,int oy,int[] points,int radius){
  for(int i=0;i<points.Length;i+=2){
   for(int dx=-radius;dx<=radius;dx++) for(int dy=-radius;dy<=radius;dy++){
    POINT p=new POINT{X=ox+points[i]+dx,Y=oy+points[i+1]+dy};
    if(GetAncestor(WindowFromPoint(p),2)!=game)return i/2;
   }
  }
  return -1;
 }
 public static uint PidOf(long h){uint pid;GetWindowThreadProcessId((IntPtr)h,out pid);return pid;}
 public static string ClassOf(long h){var b=new System.Text.StringBuilder(128);GetClassName((IntPtr)h,b,b.Capacity);return b.ToString();}
}
"@
[void][Hs]::SetProcessDPIAware()
if ($env:LUSHI_GUEST_KIND -eq 'vmware') {
  # Use physical coordinates across monitors with different scaling.
  try { [void][Hs]::SetThreadDpiAwarenessContext([intptr](-4)) } catch {}
}
Add-Type -AssemblyName System.Drawing

$script:Geo = $null
$script:GeoAt = [datetime]::MinValue

function Read-Geo {
  $p = Get-Process -Name Hearthstone -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if (-not $p) { return @{ok=$false;error='hearthstone_not_running'} }
  $h = $p.MainWindowHandle
  $cr = New-Object Hs+RECT; [void][Hs]::GetClientRect($h,[ref]$cr)
  $o = New-Object Hs+POINT; $o.X = 0; $o.Y = 0; [void][Hs]::ClientToScreen($h,[ref]$o)
  @{ok=$true;handle=[int64]$h;width=$cr.R;height=$cr.B;originX=$o.X;originY=$o.Y;focused=([Hs]::GetForegroundWindow() -eq $h)}
}
# The user can drag a windowed client around, so re-read, but not on every click.
function Get-Geo([switch]$Force) {
  if ($Force -or $null -eq $script:Geo -or ((Get-Date) - $script:GeoAt).TotalMilliseconds -gt 2000) {
    $script:Geo = Read-Geo; $script:GeoAt = Get-Date
  }
  $script:Geo
}
function Reply($o) { Write-Output ($o | ConvertTo-Json -Compress -Depth 6) }

function Get-RankedArea {
  if ($env:LUSHI_GUEST_KIND -ne 'vmware') {throw 'ranked_workarea_requires_vmware'}
  $g=Get-Geo -Force
  if (-not $g.ok -or [Hs]::IsIconic([intptr]$g.handle)) {throw 'ranked_workarea_not_visible'}
  $h=[intptr]$g.handle
  $monitor=[Hs]::MonitorFromWindow($h,2)
  $info=New-Object Hs+MONITORINFO
  $info.size=[Runtime.InteropServices.Marshal]::SizeOf($info)
  $outer=New-Object Hs+RECT
  if (-not [Hs]::GetMonitorInfo($monitor,[ref]$info) -or -not [Hs]::GetWindowRect($h,[ref]$outer)) {
    throw 'ranked_workarea_measure_failed'
  }
  $g.monitor=[long]$monitor
  $g.dpi=[Hs]::GetDpiForWindow($h)
  $g.frame=@{left=$outer.L;top=$outer.T;right=$outer.R;bottom=$outer.B}
  $w=$info.work
  $g.work=@{left=$w.L;top=$w.T;right=$w.R;bottom=$w.B}
  return $g
}

function Assert-RankedArea($expected,$current) {
  Assert-ClientFrame $expected $current -IncludeOrigin
  if ($expected.monitor -ne $current.monitor -or $expected.dpi -ne $current.dpi) {throw 'ranked_workarea_monitor_changed'}
  foreach ($edge in 'left','top','right','bottom') {
    if ($expected.frame.$edge -ne $current.frame.$edge -or $expected.work.$edge -ne $current.work.$edge) {
      throw 'ranked_workarea_changed'
    }
  }
}

function Test-GuestControlWindow($Handle,$Process) {
  if($env:LUSHI_GUEST_KIND -ne 'vmware' -or !$Process -or $Process.ProcessName -ne 'msedge' -or
     $Process.MainWindowHandle -ne $Handle -or
     $Process.MainWindowTitle -notmatch '^\u66ae\u5f71\s*\u00b7\s*\u7089\u77f3\u5bf9\u6218\u53f0(?:\s|$)'){return $false}
  $command=(Get-CimInstance Win32_Process -Filter "ProcessId=$($Process.Id)" -ErrorAction SilentlyContinue).CommandLine
  $profile=Join-Path $env:LOCALAPPDATA 'Lushi\DashboardEdge'
  return $command -match '(?:^|\s|")--app=http://127\.0\.0\.1:17844/(?:\s|"|$)' -and
    $command -match ('--user-data-dir="?'+[regex]::Escape($profile)+'(?:"|\s|$)')
}

function Assert-ForegroundGame($g) {
  if ($env:LUSHI_FOREGROUND -eq '1' -and ([Hs]::GetForegroundWindow() -ne [intptr]$g.handle -or [Hs]::IsIconic([intptr]$g.handle))) {
    throw 'input_target_not_hearthstone: switch back to the Hearthstone window'
  }
}

function Focus-GameClient($g) {
  if ($env:LUSHI_FOREGROUND -eq '1') { Assert-ForegroundGame $g; return }
  if ([Hs]::IsIconic([intptr]$g.handle)) { [void][Hs]::ShowWindow([intptr]$g.handle,9) }
  if ($env:LUSHI_GUEST_KIND -eq 'vmware') {
    $front=[Hs]::GetForegroundWindow()
    if ($front -ne [intptr]::Zero -and $front -ne [intptr]$g.handle) {
      $owner=Get-Process -Id ([Hs]::PidOf($front)) -ErrorAction SilentlyContinue
      if (Test-GuestControlWindow $front $owner) {
        [void][Hs]::ShowWindow($front,6)
        Start-Sleep -Milliseconds 180
      }
    }
  }
  [void][Hs]::SetForegroundWindow([intptr]$g.handle)
  Start-Sleep -Milliseconds 220
}

function Test-GuestExplorerWindow($handle,$process) {
  return $env:LUSHI_GUEST_KIND -eq 'vmware' -and $process.ProcessName -eq 'explorer' -and
    [Hs]::ClassOf($handle) -in @('CabinetWClass','ExploreWClass')
}

# --- Instrumentation -------------------------------------------------------
# Three live games lost the same 26% of gestures, and two fixes aimed at guesses (coordinates,
# then the pickup) moved that number not at all. So stop guessing: every gesture now records
# what Windows actually did, and the loop keeps the trace of the ones that died. A probe costs
# two syscalls and answers what a retry cannot: was the pointer where we aimed, was Hearthstone
# in front, did the window under the cursor belong to it, was the event injected at all.
$script:T0 = $null
function Probe($g,$tag,$wantX,$wantY) {
  $p = New-Object Hs+POINT; [void][Hs]::GetCursorPos([ref]$p)
  $r = [ordered]@{
    at   = [int]((Get-Date) - $script:T0).TotalMilliseconds
    tag  = $tag
    x    = $p.X - $g.originX
    y    = $p.Y - $g.originY
    fg   = ([Hs]::GetForegroundWindow() -eq [intptr]$g.handle)
    hwnd = [Hs]::WindowAtCursor()
  }
  # dx/dy is the whole point: a pointer that never arrived explains a click on nothing.
  if ($null -ne $wantX) { $r.dx = $r.x - ($wantX - $g.originX); $r.dy = $r.y - ($wantY - $g.originY) }
  [pscustomobject]$r
}

function Arm($g,$sx,$sy,$settle,$trace) {
  $refocused = $false
  if ([Hs]::GetForegroundWindow() -ne [intptr]$g.handle) {
    Focus-GameClient $g
    $refocused = $true
  }
  [void][Hs]::Move($sx,$sy); Start-Sleep -Milliseconds 40
  # L-077, 2026-10-30 13:48: the Claude desktop window came back over the client while it read as minimized;
  # every click landed on it (hwnd at the cursor was Claude's) and ranked 開始 was pressed three times for nothing.
  # Move aside only explicitly recognized obstructions; keep the final target check.
  $minimized = $null
  $root = [Hs]::RootAtCursor()
  if ($root -ne 0 -and $root -ne $g.handle) {
    $owner = Get-Process -Id ([Hs]::PidOf($root)) -ErrorAction SilentlyContinue
    $localChat = $env:JEV_LOCAL_DESKTOP -eq '1' -and $owner -and $owner.ProcessName -eq 'ChatGPT'
    $guestTool = $owner -and ((Test-GuestExplorerWindow $root $owner) -or (Test-GuestControlWindow $root $owner))
    if ($env:LUSHI_FOREGROUND -ne '1' -and $owner -and ($owner.ProcessName -match '^claude$' -or $localChat -or $guestTool)) {
      [void][Hs]::ShowWindow([intptr]$root, 6); Start-Sleep -Milliseconds 300
      [void][Hs]::SetForegroundWindow([intptr]$g.handle); Start-Sleep -Milliseconds 220
      [void][Hs]::Move($sx,$sy); Start-Sleep -Milliseconds 40
      $minimized = $root
    }
  }
  $rc = [Hs]::Move($sx,$sy); Start-Sleep -Milliseconds $settle
  [void]$trace.Add((Probe $g 'armed' $sx $sy))
  Assert-ClientFrame $g (Get-Geo -Force) -IncludeOrigin
  Assert-GameTarget $g
  @{refocused=$refocused;moveRc=[int]$rc;minimized=$minimized}
}

function Assert-ClientFrame($expected,$current,[switch]$IncludeOrigin) {
  if (-not $current.ok -or $current.handle -ne $expected.handle -or
      $current.width -ne $expected.width -or $current.height -ne $expected.height -or
      ($IncludeOrigin -and ($current.originX -ne $expected.originX -or $current.originY -ne $expected.originY))) {
    throw 'client_geometry_changed_before_input'
  }
}

function Assert-GameTarget($g) {
  $foreground = [Hs]::GetForegroundWindow()
  $underCursor = [Hs]::RootAtCursor()
  if ($foreground -ne [intptr]$g.handle -or $underCursor -ne $g.handle) {
    throw "input_target_not_hearthstone (foreground=$foreground cursor=$underCursor game=$($g.handle))"
  }
}

# Compare the shape of a small, labeled crop against its sampled reference.
# Correlation tolerates a button lighting up on hover. Contrast and brightness
# bounds reject blank/dim captures. A 1px offset covers client-size rounding.
function Test-DialogPatch($screen,$left,$top,$width,$height,$cols,$rows,$encoded) {
  $ref=[Convert]::FromBase64String($encoded)
  foreach ($offset in @(@(0,0),@(0,1),@(0,-1),@(1,0),@(-1,0),@(1,1),@(-1,1),@(1,-1),@(-1,-1))) {
    $rect=[Drawing.Rectangle]::new(($left+$offset[0]),($top+$offset[1]),$width,$height)
    $crop=$screen.Clone($rect,$screen.PixelFormat)
    try {
      $stamp=[Drawing.Bitmap]::new($crop,$cols,$rows)
      try {
        $sum=0.0; $refSum=0.0; $energy=0.0; $refEnergy=0.0; $product=0.0
        for ($y=0; $y -lt $rows; $y++) {for ($x=0; $x -lt $cols; $x++) {
          $p=$stamp.GetPixel($x,$y)
          $v=0.299*$p.R+0.587*$p.G+0.114*$p.B
          $r=[double]$ref[($y*$cols+$x)]
          $sum+=$v; $refSum+=$r; $energy+=$v*$v; $refEnergy+=$r*$r; $product+=$v*$r
        }}
        $n=$ref.Length
        $energy-=$sum*$sum/$n; $refEnergy-=$refSum*$refSum/$n
        if ($energy -gt 0.22*$refEnergy -and [Math]::Abs($sum-$refSum)/$n -lt 50 -and
            ($product-$sum*$refSum/$n) -gt 0.72*[Math]::Sqrt($energy*$refEnergy)) {return $true}
      } finally {$stamp.Dispose()}
    } finally {$crop.Dispose()}
  }
  return $false
}

function Test-IdleReconnectDialog($screen) {
  # The gold wireless dot at the bottom of the emblem is an inexpensive first filter.
  $dot=$screen.GetPixel(450,243)
  if ($dot.R -lt 140 -or $dot.R-$dot.B -lt 45 -or $dot.G-$dot.B -lt 20) {return $false}
  # Reference crops on the 900x506 normalized client, taken from the confirmed
  # idle dialog. Require its emblem, subtitle, explanation and both button labels.
  if (-not (Test-DialogPatch $screen 394 160 112 95 16 15 'RUVFRUVBR0NDR0RGRkVFRUVFRUVEY36FjIquQkRFRUVFRUZCdZrFr7PE2dRaQ0VFREVAjJGSqpR8mdHHteNCRUQ8j4l6Hi4zNDUjGEC3xWE5hZ1aMDNav83JUzEqPKTJQZmPgU6GjaS+sqqhbnUpR0I3bnmIgyUyNS4ebKfjlz5CO3SbIjEvir+JKTIrvGw/PzuFXyRxipWipqnLOkkoRT86Hn8XdmsdIxtonKZ/NEU/Pi2UXi0vKzstIT57SDtEPz88I2pvQ3+N62t4UzZAPj8+PzUea0iwo6hvNyw8Pz49PkA+NSgdPLupHy45Pj09')) {return $false}
  if (-not (Test-DialogPatch $screen 366 264 169 22 36 7 'QEA9NzY4NjE2O0M7PTw7ODM7OjohP0M7PDM1OjZFPz47QDc8LTcZMD4lGScgN2Y9HD4oZmk4M3iNbF4cGEpdQS4TQSk9OZU1OjYXKSQ3Hi1TNT00Rzw0JyctPDulUy+jfIFEQGsWhyM3J5gXMUQ4yjaAtRouNnolFTA/HiVROB9/bz6GNG9kOiYcoSs6hVyTN11WtzikkRgxLH1eHjQzJDY6O7xnQCs7NCaENlxcJVInGkySKnRlKxonpHs6azs4ay5efTo5MzRrKx1yLVI5JjoWPz0xHYSHOTY3Mzc2Myo4Nzo8Ozg6Njk5OjY4O0A8OUA+PkE5Ojs5OzQr')) {return $false}
  if (-not (Test-DialogPatch $screen 321 320 252 23 32 6 'NDM2NTY5PDo4NzY2MzszNDg1Njk1NjY4PDk5NTk2Nzo1Oyo1Mzo3zo82Nzc4eTQ1MIwuPz82OT46fTNMOV82ODMxVjRVrowqSTg3ODfGfjbik4mISV5KRjaMuWw5azQ5OVx0S2NUNy3oODk4OHecNkHGYGp4gVtqMKlfjU8pMzwzMktAPTM3MIw4YTc3h1Y7oKcvdzoyMzU2hDRWgilzODQpNzI1SzU4ODo2NTE0QDEuNDc0TGVCQjVBMzQvMzg4')) {return $false}
  if (-not (Test-DialogPatch $screen 341 376 69 15 27 7 '0Mq/ltPS1dO03dTc0dXX2Naw2NPRzLrPy8zSt5dylaDW15eDnK2QrdWyt45ri9bexXPHmH2tw5CBm5vS18ClxIvNztiX05Srw9XWtnjKfoy+1G16jojT15hwnXuVlsqHzp6Qq8TSnGi2hYSxx4iAlK7KyKJ4iYisv8SKsZGOrH7IwX5+ZWqFso94k6K3vHF+haWot7R9iY6CnaCuoI21dmeycIqXkolwvbaQrrWhrKquqKqslnW2f6yZpbSa')) {return $false}
  return (Test-DialogPatch $screen 498 376 39 15 19 7 'r5OZlZKc09XS0dPH1NXL24DYv8d8xLiQv7zD0tnYvobXmZuCt5TTk6qap6W6qpXc2cfX2L1+do2DzpqQh6CWoIbS1M2CrtOri56dXtF5uJGCuG93sMbHy8HCl5GgpWSiZIiSfHCvrVePuId7wWykrKpWr6+2romxtq+mq6yLsFuPsq23UA==')
}

function Get-RankedMenu($bmp) {
  $small = [Drawing.Bitmap]::new($bmp,900,506)
  try {
    # Four cyan arcs of the enabled Play button on the constructed deck screen.
    $arcs = 0
    foreach ($point in @(@(617,415),@(699,415),@(655,376),@(657,458))) {
      $found = $false
      foreach ($dx in -2..2) {foreach ($dy in -2..2) {
        $p = $small.GetPixel(($point[0]+$dx),($point[1]+$dy))
        if ($p.G -gt 180 -and $p.B -gt 210 -and ($p.B-$p.R) -gt 65) {$found=$true}
      }}
      if ($found) {$arcs++}
    }
    # The mode title and the selected deck name are static across rank changes.
    $signature = foreach ($region in @(@(308,16,56),@(624,320,66))) {
      for ($x=0;$x -lt $region[2];$x+=2) {foreach ($y in 0,2,4,6) {
        $p=$small.GetPixel(($region[0]+$x),($region[1]+$y))
        [int](($p.R+$p.G+$p.B)/3)
      }}
    }
    $offline=Test-IdleReconnectDialog $small
    @{ok=$true;ready=($arcs -eq 4 -and -not $offline);signature=$signature;reconnectAvailable=$offline}
  } finally {$small.Dispose()}
}

function Get-DeckTextMask($image,[int]$x,[int]$y,[int]$width,[int]$height) {
  $bits=New-Object byte[] ([int][Math]::Ceiling($width*$height/8.0))
  for($row=0;$row -lt $height;$row++){for($col=0;$col -lt $width;$col++){
    $p=$image.GetPixel(($x+$col),($y+$row))
    if($p.R -gt 140 -and $p.G -gt 126 -and $p.B -gt 98){
      $n=$row*$width+$col;$index=$n -shr 3
      $bits[$index]=$bits[$index] -bor (1 -shl ($n -band 7))
    }
  }}
  [Convert]::ToBase64String($bits)
}
function Read-RankedMenu($g,[bool]$includeDecks=$false) {
  if ($g.width -le 0 -or $g.height -le 0 -or [Math]::Abs($g.width/$g.height - 16/9) -gt 0.01) {throw 'ranked_menu_requires_16_9'}
  $bmp=[Drawing.Bitmap]::new($g.width,$g.height)
  try {
    $graphics=[Drawing.Graphics]::FromImage($bmp)
    try {
      $dc=$graphics.GetHdc()
      try {$ok=[Hs]::PrintWindow([intptr]$g.handle,$dc,3)} finally {$graphics.ReleaseHdc($dc)}
    } finally {$graphics.Dispose()}
    if (-not $ok) {throw 'printwindow_failed'}
    $menu=Get-RankedMenu $bmp
    if($includeDecks -and $menu.ready){
      $small=[Drawing.Bitmap]::new($bmp,900,506)
      try{
        $menu.title=Get-DeckTextMask $small 580 315 150 17
        $menu.mode=Get-DeckTextMask $small 294 12 83 14
        $tiles=foreach($y in @(133,238,343)){foreach($x in @(183,296,409)){Get-DeckTextMask $small $x $y 84 14}}
        $menu.tiles=@($tiles)
        $selected=@(for($row=0;$row -lt 3;$row++){for($col=0;$col -lt 3;$col++){
          $hits=0
          foreach($pt in @(@(172,132),@(172,139),@(180,109),@(195,110),@(235,108),@(249,109),@(271,111),@(277,135),@(276,150),@(247,156))){
            $p=$small.GetPixel(($pt[0]+113*$col),($pt[1]+105*$row))
            if($p.B -gt 150 -and $p.G -gt 120 -and $p.B-$p.R -gt 60){$hits++}
          }
          if($hits -ge 3){3*$row+$col}
        }})
        if($selected.Count -eq 1){$menu.selectedSlot=[int]$selected[0]}
      }finally{$small.Dispose()}
    }
    $menu
  } finally {$bmp.Dispose()}
}

function Invoke-RankedReconnect($g) {
  if (-not (Read-RankedMenu $g).reconnectAvailable) {return @{ok=$true;clicked=$false}}
  $script:T0=Get-Date
  # Aim inside the lower part of the left button, below the reference text.
  $sx=$g.originX+[int]([Math]::Round($g.width*375/900))
  $sy=$g.originY+[int]([Math]::Round($g.height*395/506))
  $trace=New-Object System.Collections.ArrayList
  $null=Arm $g $sx $sy 70 $trace
  if (-not (Read-RankedMenu $g).reconnectAvailable) {return @{ok=$true;clicked=$false}}
  Assert-ClientFrame $g (Get-Geo -Force) -IncludeOrigin
  Assert-GameTarget $g
  $pointer=New-Object Hs+POINT
  if (-not [Hs]::GetCursorPos([ref]$pointer) -or [Math]::Abs($pointer.X-$sx) -gt 2 -or [Math]::Abs($pointer.Y-$sy) -gt 2) {
    return @{ok=$true;clicked=$false}
  }
  if ([Hs]::Down() -eq 0) {throw 'reconnect_press_failed'}
  try {Start-Sleep -Milliseconds 65} finally {$released=[Hs]::Up()}
  if ($released -eq 0) {throw 'reconnect_release_failed'}
  return @{ok=$true;clicked=$true}
}

Reply @{ok=$true;ready=$true}
while ($null -ne ($line = [Console]::In.ReadLine())) {
  if ($line.Trim() -eq '') { continue }
  try {
    $c = $line | ConvertFrom-Json
    $pointInput = $c.op -in @('click','drag','fling','move')
    $g = Get-Geo -Force:($pointInput -or $c.op -in @('geo','rankedmenu','reconnectrankedmenu'))
    if ($c.op -ne 'geo' -and -not $g.ok) { Reply $g; continue }
    if ($env:LUSHI_FOREGROUND -eq '1' -and $c.op -ne 'geo') {
      Assert-ForegroundGame $g
      [Hs]::RequiredForeground=[intptr]$g.handle
    }
    if ($pointInput -and $script:ReportedGeo) {Assert-ClientFrame $script:ReportedGeo $g}
    switch ($c.op) {
      'geo' { $script:ReportedGeo = $g; Reply $g }
      'rankedarea' {Reply (Get-RankedArea)}
      'fitranked' {
        $area=Get-RankedArea
        Assert-RankedArea $c.expected $area
        if ($c.allowMove -ne $true -or -not (Read-RankedMenu $area).ready) {throw 'ranked_workarea_requires_menu'}
        $x=[int]$c.x; $y=[int]$c.y
        if ($x -lt $area.work.left -or $y -lt $area.work.top -or
            ($x+$area.frame.right-$area.frame.left) -gt $area.work.right -or
            ($y+$area.frame.bottom-$area.frame.top) -gt $area.work.bottom) {throw 'ranked_workarea_outside'}
        Assert-RankedArea $area (Get-RankedArea)
        # NOSIZE | NOZORDER | NOACTIVATE | NOOWNERZORDER: move only this game.
        if (-not [Hs]::SetWindowPos([intptr]$area.handle,[intptr]::Zero,$x,$y,0,0,0x215)) {throw 'ranked_workarea_move_failed'}
        Start-Sleep -Milliseconds 300
        $after=Get-RankedArea
        if (-not (Read-RankedMenu $after).ready) {throw 'ranked_workarea_menu_changed'}
        Reply $after
      }
      'rankedhits' {
        $area=Get-RankedArea
        Assert-RankedArea $c.expected $area
        $xy=[int[]]$c.points
        if (-not $xy.Length -or $xy.Length -gt 512 -or ($xy.Length % 2) -or $c.radius -ne 3) {throw 'ranked_workarea_bad_points'}
        $blocked=[Hs]::FirstBlocked([intptr]$area.handle,$area.originX,$area.originY,$xy,$c.radius)
        Assert-RankedArea $area (Get-RankedArea)
        Reply @{ok=$true;blocked=$blocked}
      }
      'focus' {
        Focus-GameClient $g
        Reply (Get-Geo -Force)
      }
      'cursor' { $p = New-Object Hs+POINT; [void][Hs]::GetCursorPos([ref]$p); Reply @{ok=$true;x=($p.X - $g.originX);y=($p.Y - $g.originY);screenX=$p.X;screenY=$p.Y} }
      'pointerprobe' {
        if ($env:LUSHI_GUEST_KIND -ne 'vmware' -or -not (Read-RankedMenu $g).ready) { throw 'pointer_probe_requires_vmware_deck_menu' }
        Focus-GameClient $g
        $g = Get-Geo -Force
        $previous = New-Object Hs+POINT
        [void][Hs]::GetCursorPos([ref]$previous)
        $sx = $g.originX + [int][Math]::Round($g.width * 1867 / 2560)
        $sy = $g.originY + [int][Math]::Round($g.height * 1174 / 1440)
        try {
          $script:T0 = Get-Date
          $sent = [Hs]::Move($sx,$sy); Start-Sleep -Milliseconds 90
          $absolute = Probe $g 'sendinput' $sx $sy
          $absolute | Add-Member -NotePropertyName root -NotePropertyValue ([Hs]::RootAtCursor())
          $moved = [Hs]::SetCursorPos($sx,$sy); Start-Sleep -Milliseconds 90
          $direct = Probe $g 'setcursorpos' $sx $sy
          $direct | Add-Member -NotePropertyName root -NotePropertyValue ([Hs]::RootAtCursor())
          $owner = Get-Process -Id ([Hs]::PidOf($direct.root)) -ErrorAction SilentlyContinue
          $class = [Hs]::ClassOf($direct.root)
          $restored = $null
          if ($owner -and (Test-GuestExplorerWindow $direct.root $owner)) {
            [void][Hs]::ShowWindow([intptr]$direct.root,6); Start-Sleep -Milliseconds 300
            Focus-GameClient $g
            [void][Hs]::Move($sx,$sy); Start-Sleep -Milliseconds 90
            $restored = Probe $g 'restored' $sx $sy
            $restored | Add-Member -NotePropertyName root -NotePropertyValue ([Hs]::RootAtCursor())
          }
          Reply @{ok=$true;game=$g.handle;geometry=$g;sendInput=$absolute;setCursorPos=$direct;sendCount=$sent;directMoved=$moved;owner=$owner.ProcessName;class=$class;restored=$restored}
        } finally { [void][Hs]::SetCursorPos($previous.X,$previous.Y) }
      }
      'move' { [void][Hs]::Move($g.originX + $c.x, $g.originY + $c.y); Reply @{ok=$true} }
      # A gesture after 10 seconds of a motionless pointer died 17 times out of 18; under 10
      # seconds, never, in 41 tries. Arm already moves twice and waits before pressing, so the
      # client wants the pointer to have been alive, not merely moved. So keep it alive: jitter
      # one pixel where it already sits, which hovers nothing new and costs nothing.
      'nudge' {
        if ([Hs]::GetForegroundWindow() -ne [intptr]$g.handle -or [Hs]::RootAtCursor() -ne $g.handle) {
          Reply @{ok=$true}; continue
        }
        $p = New-Object Hs+POINT; [void][Hs]::GetCursorPos([ref]$p)
        [void][Hs]::Move($p.X + 1, $p.Y); [void][Hs]::Move($p.X, $p.Y)
        Reply @{ok=$true}
      }
      # Right-click where the pointer sits: drops a card held on the cursor, or a targeting arrow.
      'cancel' {
        Assert-GameTarget $g
        $rcD = [Hs]::RDown(); Start-Sleep -Milliseconds 70; $rcU = [Hs]::RUp()
        Reply @{ok=$true;rc=@{down=[int]$rcD;up=[int]$rcU}}
      }
      'click' {
        $script:T0 = Get-Date
        $tr = New-Object System.Collections.ArrayList
        $sx = $g.originX + $c.x; $sy = $g.originY + $c.y
        [void]$tr.Add((Probe $g 'enter' $null $null))
        $arm = Arm $g $sx $sy $c.settle $tr
        $rcD = [Hs]::Down(); $errD = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
        [void]$tr.Add((Probe $g 'down' $sx $sy))
        Start-Sleep -Milliseconds $c.hold
        $rcU = [Hs]::Up(); $errU = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
        [void]$tr.Add((Probe $g 'up' $sx $sy))
        Reply @{ok=$true;trace=@{kind='click';target=@{x=$c.x;y=$c.y};handle=$g.handle;refocused=$arm.refocused;minimized=$arm.minimized;
          rc=@{arm=$arm.moveRc;down=[int]$rcD;up=[int]$rcU};err=@{down=[int]$errD;up=[int]$errU};probes=$tr.ToArray()}}
      }
      'drag' {
        $script:T0 = Get-Date
        $tr = New-Object System.Collections.ArrayList
        $ax = $g.originX + $c.x;  $ay = $g.originY + $c.y
        $bx = $g.originX + $c.x2; $by = $g.originY + $c.y2
        [void]$tr.Add((Probe $g 'enter' $null $null))
        $arm = Arm $g $ax $ay $c.settle $tr
        $rcD = [Hs]::Down(); $errD = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
        [void]$tr.Add((Probe $g 'down' $ax $ay))
        Start-Sleep -Milliseconds $c.hold
        # The pointer creeps a few pixels before it travels: the client only decides a card has
        # been grabbed once the pointer moves while still on it. (This did not fix anything on
        # its own; it stays because it is harmless and the trace can now say whether the grab is
        # the step that fails.)
        $badMoves = 0
        for ($i = 1; $i -le 3; $i++) {
          if ([Hs]::Move([int]($ax + ($bx-$ax)*$i/60), [int]($ay + ($by-$ay)*$i/60)) -eq 0) { $badMoves++ }
          Start-Sleep -Milliseconds 25
        }
        [void]$tr.Add((Probe $g 'crept' $null $null))
        # Unity drops the grab unless the pointer actually travels.
        for ($i = 1; $i -le 24; $i++) {
          if ([Hs]::Move([int]($ax + ($bx-$ax)*$i/24), [int]($ay + ($by-$ay)*$i/24)) -eq 0) { $badMoves++ }
          Start-Sleep -Milliseconds 10
        }
        [void]$tr.Add((Probe $g 'travelled' $bx $by))
        # The drop target is chosen from where the pointer rests, so let it rest.
        Start-Sleep -Milliseconds $c.hold; [void][Hs]::Move($bx,$by); Start-Sleep -Milliseconds $c.hold
        [void]$tr.Add((Probe $g 'rested' $bx $by))
        $rcU = [Hs]::Up(); $errU = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
        [void]$tr.Add((Probe $g 'up' $bx $by))
        Reply @{ok=$true;trace=@{kind='drag';target=@{x=$c.x;y=$c.y;x2=$c.x2;y2=$c.y2};handle=$g.handle;refocused=$arm.refocused;
          badMoves=$badMoves;rc=@{arm=$arm.moveRc;down=[int]$rcD;up=[int]$rcU};err=@{down=[int]$errD;up=[int]$errU};probes=$tr.ToArray()}}
      }
      # An attack flung the way a player flings it: press on the attacker after only a brief
      # settle, hold a beat for the grab, then sweep to the target in a few fast, uneven steps
      # along a slight curve (bend = sideways bulge as a share of the distance), rest just long
      # enough for the client to see the pointer on the target, and release.
      'fling' {
        $script:T0 = Get-Date
        $tr = New-Object System.Collections.ArrayList
        $ax = $g.originX + $c.x;  $ay = $g.originY + $c.y
        $bx = $g.originX + $c.x2; $by = $g.originY + $c.y2
        [void]$tr.Add((Probe $g 'enter' $null $null))
        $arm = Arm $g $ax $ay $c.settle $tr
        $rcD = [Hs]::Down(); $errD = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
        [void]$tr.Add((Probe $g 'down' $ax $ay))
        Start-Sleep -Milliseconds $c.hold
        $badMoves = 0
        # The grab: the client only takes the card once the pointer moves while still on it.
        for ($i = 1; $i -le 2; $i++) {
          if ([Hs]::Move([int]($ax + ($bx-$ax)*$i/50), [int]($ay + ($by-$ay)*$i/50)) -eq 0) { $badMoves++ }
          Start-Sleep -Milliseconds (Get-Random -Minimum 10 -Maximum 22)
        }
        [void]$tr.Add((Probe $g 'crept' $null $null))
        # Ease-out along a quadratic curve: fast off the card, slowing onto the target.
        $cx = ($ax+$bx)/2 - ($by-$ay)*$c.bend; $cy = ($ay+$by)/2 + ($bx-$ax)*$c.bend
        $n = [int]$c.steps
        for ($i = 1; $i -le $n; $i++) {
          $t = 1 - [math]::Pow(1 - $i/$n, 2)
          $px = (1-$t)*(1-$t)*$ax + 2*(1-$t)*$t*$cx + $t*$t*$bx
          $py = (1-$t)*(1-$t)*$ay + 2*(1-$t)*$t*$cy + $t*$t*$by
          if ([Hs]::Move([int]$px, [int]$py) -eq 0) { $badMoves++ }
          Start-Sleep -Milliseconds ([math]::Max(3, $c.stepMs + (Get-Random -Minimum -3 -Maximum 4)))
        }
        [void][Hs]::Move($bx,$by)
        [void]$tr.Add((Probe $g 'travelled' $bx $by))
        Start-Sleep -Milliseconds $c.rest
        [void]$tr.Add((Probe $g 'rested' $bx $by))
        $rcU = [Hs]::Up(); $errU = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
        [void]$tr.Add((Probe $g 'up' $bx $by))
        Reply @{ok=$true;trace=@{kind='fling';target=@{x=$c.x;y=$c.y;x2=$c.x2;y2=$c.y2};handle=$g.handle;refocused=$arm.refocused;
          timing=@{settle=$c.settle;hold=$c.hold;steps=$c.steps;stepMs=$c.stepMs;rest=$c.rest};
          badMoves=$badMoves;rc=@{arm=$arm.moveRc;down=[int]$rcD;up=[int]$rcU};err=@{down=[int]$errD;up=[int]$errU};probes=$tr.ToArray()}}
      }
      # A picture of the client area, for the user to point at a position. PrintWindow asks the
      # window itself to draw (PW_CLIENTONLY|PW_RENDERFULLCONTENT), so a window lying on top of
      # Hearthstone does not end up in the picture the way it would with a screen copy.
      'rankedmenu' {Reply (Read-RankedMenu $g)}
      'deckgrid' {Reply (Read-RankedMenu $g $true)}
      'reconnectrankedmenu' {Reply (Invoke-RankedReconnect $g)}
      'shot' {
        $bmp = New-Object System.Drawing.Bitmap $g.width, $g.height
        $gr = [System.Drawing.Graphics]::FromImage($bmp); $dc = $gr.GetHdc()
        $okp = [Hs]::PrintWindow([intptr]$g.handle, $dc, 3)
        $gr.ReleaseHdc($dc); $gr.Dispose()
        # Full 1440p is ~290 KB a picture and no easier to read than 1600 wide.
        if ($c.width -and $c.width -lt $g.width) {
          $small = New-Object System.Drawing.Bitmap ([int]$c.width), ([int]($g.height * $c.width / $g.width))
          $gs = [System.Drawing.Graphics]::FromImage($small)
          $gs.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
          $gs.DrawImage($bmp, 0, 0, $small.Width, $small.Height); $gs.Dispose(); $bmp.Dispose(); $bmp = $small
        }
        $jpg = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
        $ep = New-Object System.Drawing.Imaging.EncoderParameters 1
        $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([int64]$c.quality)
        $bmp.Save($c.path, $jpg, $ep); $bmp.Dispose()
        if ($okp) { Reply @{ok=$true;path=$c.path} } else { Reply @{ok=$false;error='printwindow_failed'} }
      }
      default { Reply @{ok=$false;error='unknown_op'} }
    }
  } catch { Reply @{ok=$false;error=$_.Exception.Message} }
}
