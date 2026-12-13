import {existsSync} from 'node:fs';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// Import only the individual detector/gesture functions. The real input worker,
// its user32 bindings, and its command loop are never started by this test.
test('idle reconnect requires the recorded dialog on both sides of arming the left button', {skip:process.platform!=='win32'||!existsSync(new URL('./fixtures/ranked-menu/idle-disconnected.jpg',import.meta.url))},()=>{
  const script=`
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.Drawing
    Add-Type 'public class Hs {
      public struct POINT {public int X,Y;}
      public static int X,Y,Downs,Ups;
      public static bool GetCursorPos(ref POINT p){p.X=X;p.Y=Y;return true;}
      public static int Down(){return ++Downs;} public static int Up(){return ++Ups;}
    }'
    $tokens=$null; $errors=$null
    $tree=[Management.Automation.Language.Parser]::ParseFile($env:TEST_WORKER,[ref]$tokens,[ref]$errors)
    if($errors){throw 'worker did not parse'}
    foreach ($fn in 'Test-DialogPatch','Test-IdleReconnectDialog','Get-RankedMenu','Invoke-RankedReconnect','Assert-ClientFrame'){
      $def=$tree.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $fn},$true)
      . ([ScriptBlock]::Create($def.Extent.Text))
    }
    $idle=[Drawing.Bitmap]::new((Join-Path $env:TEST_FRAMES 'idle-disconnected.jpg'))
    $deck=[Drawing.Bitmap]::new((Join-Path $env:TEST_FRAMES 'ranked-ready.jpg'))
    $black=[Drawing.Bitmap]::new(900,506)
    function Check($bmp,$ready,$offline) {
      $state=Get-RankedMenu $bmp
      if ($state.ready -ne $ready -or $state.reconnectAvailable -ne $offline) {throw "expected menu=$ready reconnect=$offline"}
    }
    Check $idle $false $true
    Check $deck $true $false
    Check $black $false $false
    foreach ($size in @(@(1280,720),@(1920,1080))) {
      $large=[Drawing.Bitmap]::new($idle,$size[0],$size[1])
      try {Check $large $false $true} finally {$large.Dispose()}
    }
    # Keep the actual dialog frame and change just one of the identifying regions.
    foreach ($patch in @(@(390,155,120,105),@(357,258,188,34),@(315,316,268,38),@(332,369,88,26),@(487,369,68,26))) {
      $altered=[Drawing.Bitmap]::new($idle)
      $drawing=[Drawing.Graphics]::FromImage($altered)
      try {$drawing.FillRectangle([Drawing.Brushes]::Gray,$patch[0],$patch[1],$patch[2],$patch[3])} finally {$drawing.Dispose()}
      try {Check $altered $false $false} finally {$altered.Dispose()}
    }
    $frame=@{ok=$true;width=1280;height=720;originX=35;originY=53;handle=109}
    function Get-Geo([switch]$Force){return $frame}
    function Assert-GameTarget($g){if ($denyTarget){throw 'target changed'}}
    function Read-RankedMenu($g){
      if ($frames.Count -eq 0) {throw 'unexpected capture'}
      Get-RankedMenu $frames.Dequeue()
    }
    function Arm($g,$sx,$sy,$settle,$trace){
      if ($sx -ne 568 -or $sy -ne 615) {throw 'not inside left reconnect button'}
      [Hs]::X=$sx+$drift
      [Hs]::Y=$sy
    }
    function Trial($first,$next,$click,$drift=0,$denyTarget=$false) {
      [Hs]::Downs=0; [Hs]::Ups=0
      $frames=[Collections.Queue]::new()
      $frames.Enqueue($first)
      if($next){$frames.Enqueue($next)}
      try {$result=Invoke-RankedReconnect $frame} catch {if(-not $denyTarget -or $_.Exception.Message -ne 'target changed'){throw};$result=@{clicked=$false}}
      if($frames.Count -or $result.clicked -ne $click -or [Hs]::Downs -ne [int]$click -or [Hs]::Ups -ne [int]$click) {throw 'unexpected mouse events'}
    }
    Trial $deck $null $false
    Trial $black $null $false
    Trial $idle $deck $false
    Trial $idle $idle $false 80
    Trial $idle $idle $false 0 $true
    Trial $idle $idle $true
    $idle.Dispose(); $deck.Dispose(); $black.Dispose()
  `;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,env:{
    ...process.env,TEST_WORKER:fileURLToPath(new URL('../src/input-worker.ps1',import.meta.url)),
    TEST_FRAMES:fileURLToPath(new URL('./fixtures/ranked-menu/',import.meta.url)),
  }});
});
