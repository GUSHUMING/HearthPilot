# The host only reads cursor coordinates. Only the authenticated guest moves its own cursor.
param([switch]$Vmware)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
$activeVm=Test-Path -LiteralPath (Join-Path $root '.local\vmware\active-vm.txt') -PathType Leaf
$state=Join-Path $root $(if($Vmware -or $activeVm){'.local\vmware'}else{'.local\sandbox'})
$config=Join-Path $state 'connection\guest.json'
if(-not (Test-Path -LiteralPath $config)){throw '尚无来宾连接。请先启动隔离环境并等待来宾服务就绪。'}
$address=(Get-Content -LiteralPath $config -Raw | ConvertFrom-Json).address
$ip=$null
if(-not [Net.IPAddress]::TryParse($address,[ref]$ip) -or $ip.AddressFamily -ne 'InterNetwork' -or $ip.ToString() -ne $address -or $address -notmatch '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)'){throw '来宾没有有效的私网 IPv4 地址。'}
$token=[IO.File]::ReadAllText((Join-Path $state 'secret\token.txt')).Trim()
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Net.Http
$handler=[Net.Http.HttpClientHandler]::new()
$handler.AllowAutoRedirect=$false
$handler.UseProxy=$false
$client=[Net.Http.HttpClient]::new($handler)
try{
    $client.Timeout=[TimeSpan]::FromSeconds(10)
    $client.DefaultRequestHeaders.Authorization=[Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer',$token)
    $initial=[Windows.Forms.Cursor]::Position
    $unchanged=$true
    $json=[Net.Http.StringContent]::new('{}',[Text.Encoding]::UTF8,'application/json')
    $pending=$client.PostAsync("http://${address}:19761/probe",$json)
    while(-not $pending.IsCompleted){
        if([Windows.Forms.Cursor]::Position -ne $initial){$unchanged=$false}
        Start-Sleep -Milliseconds 40
    }
    $response=$pending.GetAwaiter().GetResult()
    if(-not $response.IsSuccessStatusCode){throw "来宾诊断失败，HTTP $([int]$response.StatusCode)。"}
    $report=$response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
    if([Windows.Forms.Cursor]::Position -ne $initial){$unchanged=$false}
    [pscustomobject]@{GuestWidth=$report.width;GuestHeight=$report.height;GuestCursorMoved=$report.moved;HostCursorUnchanged=$unchanged}
    if(-not $report.moved -or -not $unchanged){throw '本次测试未确认鼠标隔离。请保持宿主鼠标静止并重试。'}
}finally{$client.Dispose()}
