param([int]$Port=11435,[string]$ListenAddress='127.0.0.1',[string]$KeepAlive='30m',[string]$Model)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
$local=Join-Path $root '.local'
New-Item -ItemType Directory -Path $local -Force | Out-Null
$endpoint="http://${ListenAddress}:$Port"
try {
    $version=Invoke-RestMethod -Uri "$endpoint/api/version" -TimeoutSec 2
    Write-Output "Ollama already available at $endpoint ($($version.version))"
    exit 0
} catch {}
if($Model -and $Port -eq 11435 -and $ListenAddress -eq '127.0.0.1'){
    try{
        $tags=Invoke-RestMethod -Uri 'http://127.0.0.1:11434/api/tags' -MaximumRedirection 0 -TimeoutSec 2
        if($tags.models.name -ccontains $Model){return}
    }catch{}
}
$candidates=@((Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'),(Join-Path $env:ProgramFiles 'Ollama\ollama.exe'))
$ollama=$candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if(-not $ollama){$ollama=(Get-Command ollama -ErrorAction SilentlyContinue).Source}
if(-not $ollama){throw 'Install Ollama first: https://ollama.com/download/windows'}
$env:OLLAMA_HOST="${ListenAddress}:$Port"
$env:OLLAMA_MODELS=Join-Path $local 'models'
$env:OLLAMA_CONTEXT_LENGTH='24576'
$env:OLLAMA_NUM_PARALLEL='1'
$env:OLLAMA_KEEP_ALIVE=$KeepAlive
$proc=Start-Process -FilePath $ollama -ArgumentList 'serve' -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $local 'ollama.stdout.log') -RedirectStandardError (Join-Path $local 'ollama.stderr.log')
Set-Content -LiteralPath (Join-Path $local 'ollama.pid') -Value $proc.Id
@{id=$proc.Id;startTicks=$proc.StartTime.ToUniversalTime().Ticks;path=$ollama} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $local 'ollama-process.json')
for($i=0;$i -lt 30;$i++){
    Start-Sleep -Milliseconds 500
    try {$null=Invoke-RestMethod -Uri "$endpoint/api/version" -TimeoutSec 2;Write-Output "Ollama ready at $endpoint; models: $env:OLLAMA_MODELS";exit 0} catch {}
    if($proc.HasExited){throw 'Ollama stopped. Check .local/ollama.stderr.log.'}
}
throw 'Ollama startup timed out. Check .local/ollama.stderr.log.'
