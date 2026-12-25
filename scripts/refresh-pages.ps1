# 手動觸發 GitHub Actions 的 Pages 更新（快照 → 靜態建置 → 部署到 GitHub Pages）。
#
# 主要更新機制是 .github/workflows/pages-scheduler.yml：每次 Pages 部署完成後，
# 依已部署的 data/meta.json 間隔自我續跑下一次更新，不需要本機常駐。
# 本腳本僅供手動備援（例如 fork 後首次手動觸發，或 workflow 自我續跑被停用時使用）。
#
# 用法：
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\refresh-pages.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\refresh-pages.ps1 -Repo owner/name
#
param(
    [string]$Repo = ''
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $projectRoot '.local'
if (-not (Test-Path $logDir)) {
    New-Item -ItemType Directory -Force -Path $logDir | Out-Null
}
$log = Join-Path $logDir 'pages-refresh.log'

try {
    if (-not $Repo) {
        $Repo = (& gh repo view --json nameWithOwner --jq .nameWithOwner).Trim()
        if (-not $Repo) {
            throw 'Could not determine repository. Run inside the repository or pass -Repo owner/name.'
        }
    }
    $output = & gh workflow run pages.yml --repo $Repo 2>&1
    $line = '[{0}] OK   {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), ($output -join ' ')
} catch {
    $line = '[{0}] FAIL {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $_.Exception.Message
}
Add-Content -Path $log -Value $line -Encoding utf8
