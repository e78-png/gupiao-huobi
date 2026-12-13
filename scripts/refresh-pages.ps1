# 手動觸發 GitHub Actions 的 Pages 更新（快照 → 靜態建置 → 部署到 GitHub Pages）。
#
# 為什麼需要這個腳本：
#   .github/workflows/pages.yml 已經寫好 GitHub 內建的 `schedule`（cron，每 15 分鐘）。
#   但本倉庫的 cron 排程註冊尚未被 GitHub 排程器接管（實測兩個倉庫、兩種 cron 寫法、
#   超過 2.5 小時都沒有任何 `event: schedule` 的執行）。
#   在排程器接管之前，用 Windows 排程器定期執行這個腳本去觸發同一個 workflow，
#   讓公開網址的資料維持每 15 分鐘更新。
#   GitHub cron 一旦生效，就可以把 Windows 排程器工作刪掉。
#
# 用法：
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\refresh-pages.ps1
#
param(
    [string]$Repo = 'e78-png/gupiao-huobi'
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $projectRoot '.local'
if (-not (Test-Path $logDir)) {
    New-Item -ItemType Directory -Force -Path $logDir | Out-Null
}
$log = Join-Path $logDir 'pages-refresh.log'

try {
    $output = & gh workflow run pages.yml --repo $Repo 2>&1
    $line = '[{0}] OK   {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), ($output -join ' ')
} catch {
    $line = '[{0}] FAIL {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $_.Exception.Message
}
Add-Content -Path $log -Value $line -Encoding utf8
