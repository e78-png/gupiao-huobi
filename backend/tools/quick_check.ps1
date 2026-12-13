$proj = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Write-Output '== backend health =='
try { (Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8000/api/health' -TimeoutSec 15).Content } catch { Write-Output ('backend not running: ' + $_.Exception.Message) }
Write-Output '== git repository =='
Write-Output ('.git exists: ' + (Test-Path (Join-Path $proj '.git')))
Write-Output '== survey report untouched (expect 293 lines) =='
$rep = Get-ChildItem (Join-Path $proj 'docs') -Filter '2026-12-11-*.md' | Select-Object -First 1
Write-Output ((Get-Content $rep.FullName).Count.ToString() + ' lines, last write ' + $rep.LastWriteTime)