$proj = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$port = if ($env:GUP_PORT) { $env:GUP_PORT } elseif ($env:PORT) { $env:PORT } else { '8000' }

Write-Output '== backend health =='
try {
    (Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$port/api/health" -TimeoutSec 15).Content
} catch {
    Write-Output ('backend not running on port ' + $port + ': ' + $_.Exception.Message)
}

Write-Output '== project files =='
Write-Output ('.git exists: ' + (Test-Path (Join-Path $proj '.git')))
Write-Output ('frontend dist exists: ' + (Test-Path (Join-Path $proj 'frontend\dist\index.html')))
Write-Output ('venv exists: ' + ((Test-Path (Join-Path $proj '.venv\Scripts\python.exe')) -or (Test-Path (Join-Path $proj '.venv\bin\python'))))
