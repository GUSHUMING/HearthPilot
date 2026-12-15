$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
[Windows.Forms.Application]::EnableVisualStyles()
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CloseProbe {
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out int processId);
}
'@
$instance=[Reflection.BindingFlags]'Instance,NonPublic'
$app=$env:TEST_LUSHI_APP
$assembly=[Reflection.Assembly]::Load([IO.File]::ReadAllBytes((Join-Path $app '炉石启动器.exe')))
$assembly.GetType('WebViewBootstrap').GetMethod('Initialize',[Reflection.BindingFlags]'Static,NonPublic').Invoke($null,@($app))
$type=$assembly.GetType('Launcher')
$form=[Activator]::CreateInstance($type,$true)
function Field($name) { $type.GetField($name,$instance).GetValue($form) }
function Wait-Ui([scriptblock]$condition,[string]$description) {
    $until=[DateTime]::UtcNow.AddSeconds(25)
    do {
        [Windows.Forms.Application]::DoEvents()
        if (& $condition) { return }
        Start-Sleep -Milliseconds 35
    } while ([DateTime]::UtcNow -lt $until)
    throw "Timed out waiting for $description"
}
function Click-StopSandbox([int]$reply) {
    $script:sentStopReply=$false
    $timer=[Windows.Forms.Timer]::new()
    $timer.Interval=40
    $timer.Tag=$reply
    $timer.Add_Tick({
        $dialog=[CloseProbe]::FindWindow('#32770',(Field 'stopSandbox').Text)
        $processId=0
        if($dialog -ne [IntPtr]::Zero -and [CloseProbe]::GetWindowThreadProcessId($dialog,[ref]$processId) -and $processId -eq $PID){
            $script:sentStopReply=[CloseProbe]::PostMessage($dialog,0x111,[IntPtr]([int]$this.Tag),[IntPtr]::Zero)
            $this.Stop()
        }
    })
    try { $timer.Start(); (Field 'stopSandbox').PerformClick() } finally { $timer.Dispose() }
    if(-not $script:sentStopReply){throw 'No close-sandbox confirmation appeared'}
}
try {
    $type.GetField('root',$instance).SetValue($form,$env:TEST_LUSHI_PROJECT)
    $form.Opacity=0
    $form.ShowInTaskbar=$false
    $form.Show()
    if (!(Field 'desktop').Visible -or (Field 'consolePage').Visible -or (Field 'dashboardOpened')) {throw 'Expected foreground by default'}
    (Field 'switchMode').PerformClick()
    Wait-Ui { (Field 'consolePage').Controls.Count -gt 0 } 'launcher initialization'
    $view=(Field 'consolePage').Controls[0]
    $browserField=$view.GetType().GetField('browser',$instance)
    $retryControl=$view.GetType().GetField('retry',$instance).GetValue($view)
    Wait-Ui { $retryControl.Visible } 'a retry button after the first startup fails'
    if($view.GetType().GetField('message',$instance).GetValue($view).Text -notmatch '7'){throw 'Missing startup failure code'}
    # PerformClick runs outside the message loop in this fixture. WebView2
    # requires the same STA synchronization context as a real button event.
    [Threading.SynchronizationContext]::SetSynchronizationContext([Windows.Forms.WindowsFormsSynchronizationContext]::new())
    $retryControl.PerformClick()
    Wait-Ui {
        if($retryControl.Visible){throw $view.GetType().GetField('message',$instance).GetValue($view).Text}
        $browserField.GetValue($view).CoreWebView2 -and -not $view.GetType().GetField('notice',$instance).GetValue($view).Visible
    } 'the embedded page'
    $core=$browserField.GetValue($view).CoreWebView2
    function BrowserResult($expression) {
        $task=$core.ExecuteScriptAsync($expression)
        Wait-Ui { $task.IsCompleted } 'browser script'
        $task.Result
    }
    Wait-Ui { (BrowserResult "document.getElementById('guest-info')?.textContent.includes('fixture-ready')") -eq 'true' } 'dashboard API data'
    Wait-Ui { (Field 'restartGame').Enabled } 'the restart button'
    (Field 'restartGame').PerformClick()
    Wait-Ui { (Field 'restartGame').Enabled -and (Test-Path -LiteralPath (Join-Path $env:TEST_LUSHI_PROJECT 'scripts\RestartGame')) } 'launcher restart command'
    (Field 'loginBattleNet').PerformClick()
    Wait-Ui { (Field 'loginBattleNet').Enabled -and (Field 'sandboxShown') -and (Test-Path -LiteralPath (Join-Path $env:TEST_LUSHI_PROJECT 'scripts\LoginBattleNet')) } 'launcher Battle.net login command'
    $stopMarker=Join-Path $env:TEST_LUSHI_PROJECT 'scripts\StopSandbox'
    Click-StopSandbox 7
    if(Test-Path -LiteralPath $stopMarker){throw 'Cancel stopped the sandbox'}
    Click-StopSandbox 6
    Wait-Ui { (Field 'stopSandbox').Enabled -and (Test-Path -LiteralPath $stopMarker) } 'launcher stop command'
    $null=BrowserResult "const mode=document.querySelector('#batch-mode');mode.value='hours';mode.dispatchEvent(new Event('change'));document.querySelector('#hours').value='0.5';"
    if ((BrowserResult "document.querySelector('#count-field').hidden && !document.querySelector('#hours-field').hidden") -ne 'true') { throw 'Incorrect duration controls' }
    $null=BrowserResult "document.querySelector('#start').click()"
    Wait-Ui { (BrowserResult "!document.querySelector('#stop').hidden && document.querySelector('#batch-deadline').textContent.length > 0") -eq 'true' } 'timed fixture batch'
    $null=BrowserResult "document.querySelector('[data-tab=history]').click()"
    Wait-Ui { (BrowserResult "location.hash==='#history' && !document.querySelector('#history').hidden") -eq 'true' } 'in-app history navigation'
    (Field 'switchPage').PerformClick()
    if (!(Field 'remoteModel').Visible -or !(Field 'retry').Visible) { throw 'Model settings are inaccessible' }
    (Field 'switchPage').PerformClick()
    if (!(Field 'consolePage').Visible -or (Field 'settings').Visible) { throw 'Could not return to dashboard' }
    if ((BrowserResult "location.hash==='#history'") -ne 'true') { throw 'Settings reset the active view' }
    Wait-Ui { (Field 'showSandbox').Enabled } 'the background window command'
    $hideMarker=Join-Path $env:TEST_LUSHI_PROJECT 'scripts\Hide'
    if (!(Test-Path -LiteralPath $hideMarker)) { throw 'Launcher did not initially request background mode' }
    Remove-Item -LiteralPath $hideMarker
    (Field 'showSandbox').PerformClick()
    Wait-Ui { (Field 'sandboxShown') } 'explicit guest window request'
    if (![CloseProbe]::PostMessage($form.Handle,0x10,[IntPtr]::Zero,[IntPtr]::Zero)) { throw 'Close request failed' }
    Wait-Ui { $form.IsDisposed } 'clean close after hiding the guest'
} finally { $form.Dispose() }
