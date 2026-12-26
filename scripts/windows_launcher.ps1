# 股鰾貨幣 Windows 一鍵啟動視窗（WinForms）。
# 可由「啟動股鰾.bat」啟動：自動啟動本機後端、等待 /healthz 就緒後開啟預設瀏覽器。
# 支援兩種模式：
#   1. Windows 發布包：server\gupiao-server.exe（自包含，不需要安裝 Python／Node）。
#   2. 原始碼模式：使用專案 .venv 的 Python 執行 backend\server_entry.py。
param(
    [switch]$NoBrowser,
    [int]$InitialPort = 8000
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

try {
    Add-Type -Namespace GupiaoNative -Name Dpi -MemberDefinition @"
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
"@
    [void][GupiaoNative.Dpi]::SetProcessDPIAware()
} catch {
    # 舊系統沒有 user32 時就維持預設縮放
}

$script:ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$script:Root = Split-Path -Parent $script:ScriptDir
$script:IsPackaged = Test-Path -LiteralPath (Join-Path $script:Root "server\gupiao-server.exe")

$script:ColorBg = [System.Drawing.ColorTranslator]::FromHtml("#0b0f17")
$script:ColorPanel = [System.Drawing.ColorTranslator]::FromHtml("#11141c")
$script:ColorPanel2 = [System.Drawing.ColorTranslator]::FromHtml("#1a1e28")
$script:ColorPanel3 = [System.Drawing.ColorTranslator]::FromHtml("#232937")
$script:ColorBorder = [System.Drawing.ColorTranslator]::FromHtml("#2a3446")
$script:ColorFg = [System.Drawing.ColorTranslator]::FromHtml("#eef0f5")
$script:ColorFg2 = [System.Drawing.ColorTranslator]::FromHtml("#a3a9b8")
$script:ColorFg3 = [System.Drawing.ColorTranslator]::FromHtml("#7a8296")
$script:ColorAccent = [System.Drawing.ColorTranslator]::FromHtml("#d9a441")
$script:ColorAccentSoft = [System.Drawing.ColorTranslator]::FromHtml("#2a2416")
$script:ColorGreen = [System.Drawing.ColorTranslator]::FromHtml("#4cc38a")
$script:ColorRed = [System.Drawing.ColorTranslator]::FromHtml("#e5484d")
$script:ColorLogBg = [System.Drawing.ColorTranslator]::FromHtml("#070a10")
$script:ColorLogFg = [System.Drawing.ColorTranslator]::FromHtml("#c9d0dd")

try {
    $gfx = [System.Drawing.Graphics]::FromHwnd([IntPtr]::Zero)
    $script:Scale = [Math]::Max(1.0, [Math]::Min(2.5, $gfx.DpiX / 96.0))
    $gfx.Dispose()
} catch {
    $script:Scale = 1.0
}
function Px([double]$Value) { return [int][Math]::Round($Value * $script:Scale) }

$installedFonts = @()
try {
    $installedFonts = (New-Object System.Drawing.Text.InstalledFontCollection).Families | ForEach-Object { $_.Name }
} catch {}
$script:UiFont = "Segoe UI"
foreach ($candidate in @("Microsoft JhengHei UI", "Microsoft JhengHei", "Microsoft YaHei UI")) {
    if ($installedFonts -contains $candidate) { $script:UiFont = $candidate; break }
}
$script:MonoFont = "Consolas"

$script:Port = $InitialPort
if ($script:Port -lt 1 -or $script:Port -gt 65535) { $script:Port = 8000 }
$script:ServerProc = $null
$script:OwnedPid = $null
$script:StartedAt = $null
$script:Starting = $false
$script:Ready = $false
$script:Adopted = $false
$script:BrowserOpened = $false
$script:TickCount = 0
$script:LastLogText = ""

# 資料目錄：發布包放在執行檔旁 data\；不可寫時退回 %LOCALAPPDATA%\GupiaoHuobi\data。
$script:DataDir = $env:GUP_DATA_DIR
if ([string]::IsNullOrWhiteSpace($script:DataDir)) {
    $script:DataDir = Join-Path $script:Root "data"
}
try {
    New-Item -ItemType Directory -Force -Path $script:DataDir | Out-Null
    $probe = Join-Path $script:DataDir (".write-test-" + $PID)
    [System.IO.File]::WriteAllText($probe, "ok")
    Remove-Item -LiteralPath $probe -Force -ErrorAction SilentlyContinue
} catch {
    $localBase = $env:LOCALAPPDATA
    if ([string]::IsNullOrWhiteSpace($localBase)) { $localBase = $env:USERPROFILE }
    $script:DataDir = Join-Path (Join-Path $localBase "GupiaoHuobi") "data"
    New-Item -ItemType Directory -Force -Path $script:DataDir | Out-Null
}
$script:LogDir = Join-Path $script:DataDir "logs"
New-Item -ItemType Directory -Force -Path $script:LogDir | Out-Null
$script:LauncherLogPath = Join-Path $script:LogDir "launcher.log"
$script:OutLogPath = Join-Path $script:LogDir "server.out.log"
$script:ErrLogPath = Join-Path $script:LogDir "server.err.log"

$script:VersionText = ""
$versionFile = Join-Path $script:Root "version.txt"
if (Test-Path -LiteralPath $versionFile) {
    try {
        $firstLine = Get-Content -LiteralPath $versionFile -TotalCount 1 -Encoding UTF8
        if ($firstLine) { $script:VersionText = $firstLine.Trim() }
    } catch {}
}
$script:ModeText = if ($script:IsPackaged) { "Windows 自包含版" } else { "原始碼模式" }
if ($script:VersionText) { $script:ModeText = $script:ModeText + " · " + $script:VersionText }

# ---------------------------------------------------------------- 介面
$form = New-Object System.Windows.Forms.Form
$form.Text = "股鰾貨幣 · 一鍵啟動"
$form.ClientSize = New-Object System.Drawing.Size((Px 700), (Px 510))
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedSingle
$form.MaximizeBox = $false
$form.BackColor = $script:ColorBg
$form.ForeColor = $script:ColorFg
$form.Font = New-Object System.Drawing.Font($script:UiFont, [single](9 * $script:Scale))
$form.AutoScaleMode = [System.Windows.Forms.AutoScaleMode]::None
$form.ShowInTaskbar = $true

$lblTitle = New-Object System.Windows.Forms.Label
$lblTitle.Text = "股鰾貨幣"
$lblTitle.Font = New-Object System.Drawing.Font($script:UiFont, [single](20 * $script:Scale), [System.Drawing.FontStyle]::Bold)
$lblTitle.ForeColor = $script:ColorAccent
$lblTitle.AutoSize = $true
$lblTitle.Location = New-Object System.Drawing.Point((Px 18), (Px 12))
$form.Controls.Add($lblTitle)

$lblSub = New-Object System.Windows.Forms.Label
$lblSub.Text = "台股 · 美股 · 加密貨幣｜本機即時行情 · 虛擬交易 · 策略教學"
$lblSub.Font = New-Object System.Drawing.Font($script:UiFont, [single](8.5 * $script:Scale))
$lblSub.ForeColor = $script:ColorFg2
$lblSub.AutoSize = $true
$lblSub.Location = New-Object System.Drawing.Point((Px 20), (Px 56))
$form.Controls.Add($lblSub)

$lblBadge = New-Object System.Windows.Forms.Label
$lblBadge.Text = "準備中"
$lblBadge.TextAlign = [System.Drawing.ContentAlignment]::MiddleCenter
$lblBadge.Font = New-Object System.Drawing.Font($script:UiFont, [single](8.5 * $script:Scale), [System.Drawing.FontStyle]::Bold)
$lblBadge.BackColor = $script:ColorPanel2
$lblBadge.ForeColor = $script:ColorFg2
$lblBadge.Size = New-Object System.Drawing.Size((Px 112), (Px 28))
$lblBadge.Location = New-Object System.Drawing.Point((Px (700 - 18 - 112)), (Px 22))
$form.Controls.Add($lblBadge)

$divider = New-Object System.Windows.Forms.Panel
$divider.BackColor = $script:ColorBorder
$divider.Size = New-Object System.Drawing.Size((Px 664), 1)
$divider.Location = New-Object System.Drawing.Point((Px 18), (Px 84))
$form.Controls.Add($divider)

$lblUrlCaption = New-Object System.Windows.Forms.Label
$lblUrlCaption.Text = "本機網址"
$lblUrlCaption.Font = New-Object System.Drawing.Font($script:UiFont, [single](8.5 * $script:Scale))
$lblUrlCaption.ForeColor = $script:ColorFg3
$lblUrlCaption.AutoSize = $true
$lblUrlCaption.Location = New-Object System.Drawing.Point((Px 18), (Px 100))
$form.Controls.Add($lblUrlCaption)

$lblUrl = New-Object System.Windows.Forms.LinkLabel
$lblUrl.Text = "http://127.0.0.1:$($script:Port)/"
$lblUrl.Font = New-Object System.Drawing.Font($script:MonoFont, [single](10.5 * $script:Scale), [System.Drawing.FontStyle]::Bold)
$lblUrl.LinkColor = $script:ColorAccent
$lblUrl.ActiveLinkColor = $script:ColorFg
$lblUrl.VisitedLinkColor = $script:ColorAccent
$lblUrl.LinkBehavior = [System.Windows.Forms.LinkBehavior]::HoverUnderline
$lblUrl.AutoSize = $true
$lblUrl.Location = New-Object System.Drawing.Point((Px 84), (Px 96))
$form.Controls.Add($lblUrl)

$lblPortCaption = New-Object System.Windows.Forms.Label
$lblPortCaption.Text = "通訊埠"
$lblPortCaption.Font = New-Object System.Drawing.Font($script:UiFont, [single](8.5 * $script:Scale))
$lblPortCaption.ForeColor = $script:ColorFg3
$lblPortCaption.AutoSize = $true
$lblPortCaption.Location = New-Object System.Drawing.Point((Px 552), (Px 100))
$form.Controls.Add($lblPortCaption)

$txtPort = New-Object System.Windows.Forms.TextBox
$txtPort.Text = [string]$script:Port
$txtPort.MaxLength = 5
$txtPort.TextAlign = [System.Windows.Forms.HorizontalAlignment]::Center
$txtPort.BackColor = $script:ColorPanel2
$txtPort.ForeColor = $script:ColorFg
$txtPort.BorderStyle = [System.Windows.Forms.BorderStyle]::FixedSingle
$txtPort.Font = New-Object System.Drawing.Font($script:MonoFont, [single](10 * $script:Scale))
$txtPort.Size = New-Object System.Drawing.Size((Px 84), (Px 26))
$txtPort.Location = New-Object System.Drawing.Point((Px 600), (Px 94))
$form.Controls.Add($txtPort)

function New-UiButton {
    param(
        [string]$Text,
        [int]$X,
        [int]$Y,
        [int]$Width,
        [int]$Height,
        [bool]$Primary = $false
    )
    $button = New-Object System.Windows.Forms.Button
    $button.Text = $Text
    $button.Location = New-Object System.Drawing.Point($X, $Y)
    $button.Size = New-Object System.Drawing.Size($Width, $Height)
    $button.FlatStyle = [System.Windows.Forms.FlatStyle]::Flat
    $button.UseVisualStyleBackColor = $false
    $button.TabStop = $false
    if ($Primary) {
        $button.BackColor = $script:ColorAccent
        $button.ForeColor = $script:ColorBg
        $button.FlatAppearance.BorderSize = 0
        $button.FlatAppearance.MouseOverBackColor = [System.Drawing.ColorTranslator]::FromHtml("#e7b756")
        $button.FlatAppearance.MouseDownBackColor = [System.Drawing.ColorTranslator]::FromHtml("#c49234")
        $button.Font = New-Object System.Drawing.Font($script:UiFont, [single](9.5 * $script:Scale), [System.Drawing.FontStyle]::Bold)
    } else {
        $button.BackColor = $script:ColorPanel2
        $button.ForeColor = $script:ColorFg
        $button.FlatAppearance.BorderSize = 1
        $button.FlatAppearance.BorderColor = $script:ColorBorder
        $button.FlatAppearance.MouseOverBackColor = $script:ColorPanel3
        $button.FlatAppearance.MouseDownBackColor = $script:ColorPanel
        $button.Font = New-Object System.Drawing.Font($script:UiFont, [single](8.8 * $script:Scale))
    }
    return $button
}

$btnStart = New-UiButton -Text "啟動並開啟瀏覽器" -X (Px 18) -Y (Px 134) -Width (Px 212) -Height (Px 40) -Primary $true
$form.Controls.Add($btnStart)

$btnOpen = New-UiButton -Text "開啟瀏覽器" -X (Px 242) -Y (Px 134) -Width (Px 118) -Height (Px 40)
$form.Controls.Add($btnOpen)

$btnStop = New-UiButton -Text "停止服務" -X (Px 372) -Y (Px 134) -Width (Px 104) -Height (Px 40)
$form.Controls.Add($btnStop)

$btnFolder = New-UiButton -Text "開啟資料夾" -X (Px 488) -Y (Px 134) -Width (Px 120) -Height (Px 40)
$form.Controls.Add($btnFolder)

$statusPanel = New-Object System.Windows.Forms.Panel
$statusPanel.BackColor = $script:ColorPanel
$statusPanel.Size = New-Object System.Drawing.Size((Px 664), (Px 78))
$statusPanel.Location = New-Object System.Drawing.Point((Px 18), (Px 190))
$form.Controls.Add($statusPanel)

$statusBar = New-Object System.Windows.Forms.Panel
$statusBar.BackColor = $script:ColorAccent
$statusBar.Size = New-Object System.Drawing.Size((Px 3), (Px 78))
$statusBar.Location = New-Object System.Drawing.Point(0, 0)
$statusPanel.Controls.Add($statusBar)

$lblStatus = New-Object System.Windows.Forms.Label
$lblStatus.Text = "正在準備啟動…"
$lblStatus.Font = New-Object System.Drawing.Font($script:UiFont, [single](11.5 * $script:Scale), [System.Drawing.FontStyle]::Bold)
$lblStatus.ForeColor = $script:ColorFg
$lblStatus.AutoSize = $false
$lblStatus.AutoEllipsis = $true
$lblStatus.Size = New-Object System.Drawing.Size((Px 636), (Px 26))
$lblStatus.Location = New-Object System.Drawing.Point((Px 16), (Px 10))
$statusPanel.Controls.Add($lblStatus)

$lblDetail = New-Object System.Windows.Forms.Label
$lblDetail.Text = ""
$lblDetail.Font = New-Object System.Drawing.Font($script:UiFont, [single](8 * $script:Scale))
$lblDetail.ForeColor = $script:ColorFg2
$lblDetail.AutoSize = $false
$lblDetail.AutoEllipsis = $true
$lblDetail.Size = New-Object System.Drawing.Size((Px 636), (Px 30))
$lblDetail.Location = New-Object System.Drawing.Point((Px 16), (Px 40))
$statusPanel.Controls.Add($lblDetail)

$lblLogCaption = New-Object System.Windows.Forms.Label
$lblLogCaption.Text = "執行日誌"
$lblLogCaption.Font = New-Object System.Drawing.Font($script:UiFont, [single](8.2 * $script:Scale))
$lblLogCaption.ForeColor = $script:ColorFg3
$lblLogCaption.AutoSize = $true
$lblLogCaption.Location = New-Object System.Drawing.Point((Px 18), (Px 280))
$form.Controls.Add($lblLogCaption)

$logPanel = New-Object System.Windows.Forms.Panel
$logPanel.BackColor = $script:ColorLogBg
$logPanel.Size = New-Object System.Drawing.Size((Px 664), (Px 150))
$logPanel.Location = New-Object System.Drawing.Point((Px 18), (Px 300))
$form.Controls.Add($logPanel)

$txtLog = New-Object System.Windows.Forms.TextBox
$txtLog.Multiline = $true
$txtLog.ReadOnly = $true
$txtLog.ScrollBars = [System.Windows.Forms.ScrollBars]::Vertical
$txtLog.BorderStyle = [System.Windows.Forms.BorderStyle]::None
$txtLog.BackColor = $script:ColorLogBg
$txtLog.ForeColor = $script:ColorLogFg
$txtLog.Font = New-Object System.Drawing.Font($script:MonoFont, [single](8.2 * $script:Scale))
$txtLog.Location = New-Object System.Drawing.Point((Px 10), (Px 8))
$txtLog.Size = New-Object System.Drawing.Size((Px 644), (Px 134))
$txtLog.TabStop = $false
$txtLog.WordWrap = $false
$logPanel.Controls.Add($txtLog)

$lblFooter = New-Object System.Windows.Forms.Label
$lblFooter.Text = "關閉此視窗會停止本次啟動的服務；資料保存在 data 資料夾，下次啟動會接續更新。" + "`r`n" + "輔助判讀・非投資建議；本專案不做自動下單，模擬交易只寫入本機模擬帳戶。"
$lblFooter.Font = New-Object System.Drawing.Font($script:UiFont, [single](7.8 * $script:Scale))
$lblFooter.ForeColor = $script:ColorFg3
$lblFooter.AutoSize = $false
$lblFooter.Size = New-Object System.Drawing.Size((Px 664), (Px 40))
$lblFooter.Location = New-Object System.Drawing.Point((Px 18), (Px 460))
$form.Controls.Add($lblFooter)

# ---------------------------------------------------------------- 邏輯
function Write-LauncherLog {
    param([string]$Message)
    $line = "[{0}] {1}" -f (Get-Date).ToString("HH:mm:ss"), $Message
    try {
        Add-Content -LiteralPath $script:LauncherLogPath -Value $line -Encoding UTF8
    } catch {}
}

function Read-LogTail {
    param([string]$Path, [int]$MaxLines = 140)
    if (-not (Test-Path -LiteralPath $Path)) { return "" }
    $stream = $null
    $reader = $null
    try {
        $stream = New-Object System.IO.FileStream($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8, $true)
        $text = $reader.ReadToEnd()
        $lines = $text -split "`r?`n"
        if ($lines.Length -gt $MaxLines) {
            $lines = $lines[($lines.Length - $MaxLines)..($lines.Length - 1)]
        }
        return ($lines -join "`r`n").TrimEnd()
    } catch {
        return ""
    } finally {
        if ($reader) { $reader.Dispose() }
        elseif ($stream) { $stream.Dispose() }
    }
}

function Refresh-Log {
    $parts = @()
    $launcherTail = Read-LogTail -Path $script:LauncherLogPath -MaxLines 60
    if ($launcherTail) { $parts += $launcherTail }
    $outTail = Read-LogTail -Path $script:OutLogPath -MaxLines 80
    if ($outTail) { $parts += $outTail }
    $errTail = Read-LogTail -Path $script:ErrLogPath -MaxLines 120
    if ($errTail) { $parts += $errTail }
    $combined = ($parts -join "`r`n")
    if ($combined.Length -gt 24000) {
        $combined = $combined.Substring($combined.Length - 24000)
    }
    if ($combined -ne $script:LastLogText) {
        $script:LastLogText = $combined
        $txtLog.Text = $combined
        $txtLog.SelectionStart = $txtLog.Text.Length
        $txtLog.ScrollToCaret()
        $txtLog.Refresh()
    }
}

function Set-Badge {
    param([string]$Text, [System.Drawing.Color]$Back, [System.Drawing.Color]$Fore)
    $lblBadge.Text = $Text
    $lblBadge.BackColor = $Back
    $lblBadge.ForeColor = $Fore
}

function Set-Ui {
    param([string]$Status, [string]$Detail, [string]$Badge, [string]$BadgeKind, [string]$Mode)
    $lblStatus.Text = $Status
    if ($null -ne $Detail) { $lblDetail.Text = $Detail }
    switch ($BadgeKind) {
        "ready" { Set-Badge -Text $Badge -Back ([System.Drawing.ColorTranslator]::FromHtml("#123024")) -Fore $script:ColorGreen }
        "warn" { Set-Badge -Text $Badge -Back ([System.Drawing.ColorTranslator]::FromHtml("#2f1c1d")) -Fore $script:ColorRed }
        "busy" { Set-Badge -Text $Badge -Back $script:ColorAccentSoft -Fore $script:ColorAccent }
        default { Set-Badge -Text $Badge -Back $script:ColorPanel2 -Fore $script:ColorFg2 }
    }
    switch ($Mode) {
        "starting" {
            $btnStart.Enabled = $false
            $btnOpen.Enabled = $false
            $btnStop.Enabled = ($null -ne $script:OwnedPid)
            $txtPort.Enabled = $false
            $statusBar.BackColor = $script:ColorAccent
        }
        "ready" {
            $btnStart.Enabled = $false
            $btnOpen.Enabled = $true
            $btnStop.Enabled = ($null -ne $script:OwnedPid)
            $txtPort.Enabled = $false
            $statusBar.BackColor = $script:ColorGreen
        }
        "error" {
            $btnStart.Enabled = $true
            $btnOpen.Enabled = $false
            $btnStop.Enabled = ($null -ne $script:OwnedPid)
            $txtPort.Enabled = $true
            $statusBar.BackColor = $script:ColorRed
        }
        default {
            $btnStart.Enabled = $true
            $btnOpen.Enabled = $false
            $btnStop.Enabled = $false
            $txtPort.Enabled = $true
            $statusBar.BackColor = $script:ColorFg3
        }
    }
}

function Get-BackendHealth {
    param([int]$TargetPort)
    try {
        $response = Invoke-WebRequest -Uri ("http://127.0.0.1:{0}/healthz" -f $TargetPort) -UseBasicParsing -TimeoutSec 1
        if ($response.StatusCode -eq 200 -and $response.Content) {
            return ($response.Content | ConvertFrom-Json)
        }
    } catch {}
    return $null
}

function Get-PortListener {
    param([int]$TargetPort)
    try {
        return (Get-NetTCPConnection -LocalPort $TargetPort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1)
    } catch {
        return $null
    }
}

function Open-Browser {
    if (-not $script:Ready) {
        Write-LauncherLog "服務尚未就緒，請先等待啟動完成。"
        return
    }
    $url = "http://127.0.0.1:{0}/" -f $script:Port
    try {
        Start-Process $url | Out-Null
        Write-LauncherLog "已在預設瀏覽器開啟 $url"
    } catch {
        Write-LauncherLog "無法自動開啟瀏覽器，請手動開啟 $url"
    }
}

function Start-Backend {
    param([bool]$Auto = $false)
    if ($script:Starting -or ($null -ne $script:OwnedPid)) { return }

    $portText = $txtPort.Text.Trim()
    $targetPort = 0
    if (-not [int]::TryParse($portText, [ref]$targetPort) -or $targetPort -lt 1 -or $targetPort -gt 65535) {
        Set-Ui -Status "通訊埠格式不正確" -Detail "請輸入 1 ～ 65535 之間的數字，例如 8000。" -Badge "設定錯誤" -BadgeKind "warn" -Mode "error"
        Write-LauncherLog "通訊埠格式不正確：$portText"
        return
    }
    $script:Port = $targetPort
    $lblUrl.Text = "http://127.0.0.1:$($script:Port)/"
    $txtPort.Enabled = $false

    $listener = Get-PortListener -TargetPort $script:Port
    if ($listener) {
        $health = Get-BackendHealth -TargetPort $script:Port
        if ($health -and $health.service -eq "gupiao-huobi") {
            $script:Adopted = $true
            $script:OwnedPid = $null
            $script:ServerProc = $null
            $script:Starting = $false
            $script:Ready = $true
            $script:BrowserOpened = $false
            $detail = "偵測到本機已有股鰾服務（PID $($listener.OwningProcess)），沿用中；資料目錄：$($script:DataDir)"
            Set-Ui -Status "服務已在執行，已為您開啟頁面" -Detail $detail -Badge "已就緒" -BadgeKind "ready" -Mode "ready"
            Write-LauncherLog "沿用既有服務：http://127.0.0.1:$($script:Port)/（PID $($listener.OwningProcess)）"
            if (-not $NoBrowser -and -not $script:BrowserOpened) {
                $script:BrowserOpened = $true
                Open-Browser
            }
            return
        }
        $ownerText = "PID $($listener.OwningProcess)"
        $msg = "連接埠 $($script:Port) 已被其他程式使用（$ownerText），請改用其他通訊埠（例如 8100）。"
        Set-Ui -Status "連接埠已被占用" -Detail $msg -Badge "啟動失敗" -BadgeKind "warn" -Mode "error"
        Write-LauncherLog $msg
        return
    }

    $file = $null
    $arguments = @()
    $workDir = $script:Root
    if ($script:IsPackaged) {
        $file = Join-Path $script:Root "server\gupiao-server.exe"
        if (-not (Test-Path -LiteralPath $file)) {
            $msg = "找不到 server\gupiao-server.exe，請重新解壓縮發布包。"
            Set-Ui -Status "程式檔案不完整" -Detail $msg -Badge "啟動失敗" -BadgeKind "warn" -Mode "error"
            Write-LauncherLog $msg
            return
        }
    } else {
        $venvPython = Join-Path $script:Root ".venv\Scripts\python.exe"
        if (Test-Path -LiteralPath $venvPython) {
            $file = $venvPython
        } else {
            $pythonCmd = Get-Command python -ErrorAction SilentlyContinue
            if ($pythonCmd) { $file = $pythonCmd.Source }
        }
        if (-not $file) {
            $msg = "找不到 Python 環境。原始碼模式請先執行 scripts\install-deps.bat，或改用 Windows 發布包。"
            Set-Ui -Status "尚未安裝執行環境" -Detail $msg -Badge "無法啟動" -BadgeKind "warn" -Mode "error"
            Write-LauncherLog $msg
            return
        }
        $arguments = @("backend\server_entry.py")
    }

    foreach ($path in @($script:OutLogPath, $script:ErrLogPath)) {
        try { [System.IO.File]::WriteAllText($path, "", (New-Object System.Text.UTF8Encoding($false))) } catch {}
    }

    $envNames = @("GUP_HOST", "GUP_PORT", "GUP_DATA_DIR", "PYTHONUTF8", "PYTHONIOENCODING", "PYTHONUNBUFFERED")
    $savedEnv = @{}
    foreach ($name in $envNames) {
        $savedEnv[$name] = [Environment]::GetEnvironmentVariable($name, "Process")
    }

    try {
        $env:GUP_HOST = "127.0.0.1"
        $env:GUP_PORT = [string]$script:Port
        $env:GUP_DATA_DIR = $script:DataDir
        $env:PYTHONUTF8 = "1"
        $env:PYTHONIOENCODING = "utf-8"
        $env:PYTHONUNBUFFERED = "1"

        $startParams = @{
            FilePath = $file
            WorkingDirectory = $workDir
            WindowStyle = "Hidden"
            RedirectStandardOutput = $script:OutLogPath
            RedirectStandardError = $script:ErrLogPath
            PassThru = $true
        }
        if ($arguments.Count -gt 0) { $startParams["ArgumentList"] = $arguments }
        $process = Start-Process @startParams
    } catch {
        foreach ($name in $envNames) {
            [Environment]::SetEnvironmentVariable($name, $savedEnv[$name], "Process")
        }
        $msg = "無法啟動服務：$($_.Exception.Message)"
        Set-Ui -Status "啟動失敗" -Detail $msg -Badge "啟動失敗" -BadgeKind "warn" -Mode "error"
        Write-LauncherLog $msg
        return
    } finally {
        foreach ($name in $envNames) {
            [Environment]::SetEnvironmentVariable($name, $savedEnv[$name], "Process")
        }
    }

    $script:ServerProc = $process
    $script:OwnedPid = $process.Id
    $script:StartedAt = Get-Date
    $script:Starting = $true
    $script:Ready = $false
    $script:Adopted = $false
    $script:BrowserOpened = $false

    Set-Ui -Status "正在啟動本機服務…" -Detail "第一次啟動會建立資料庫並向公開來源抓取資料，約需 5～30 秒；請稍候。" -Badge "啟動中" -BadgeKind "busy" -Mode "starting"
    Write-LauncherLog ("啟動服務：{0}（連接埠 {1}，{2}）" -f $file, $script:Port, $script:ModeText)
    Write-LauncherLog ("資料目錄：{0}" -f $script:DataDir)
    Refresh-Log
}

function Stop-Backend {
    param([bool]$Silent = $false)
    $ownedPid = $script:OwnedPid
    if ($ownedPid) {
        $process = Get-Process -Id $ownedPid -ErrorAction SilentlyContinue
        if ($process) {
            try { Stop-Process -Id $ownedPid -Force -ErrorAction Stop } catch {}
            for ($i = 0; $i -lt 25; $i++) {
                Start-Sleep -Milliseconds 120
                if (-not (Get-Process -Id $ownedPid -ErrorAction SilentlyContinue)) { break }
            }
        }
        if (-not $Silent) { Write-LauncherLog ("已停止服務（PID {0}）" -f $ownedPid) }
    }
    $script:OwnedPid = $null
    $script:ServerProc = $null
    $script:Starting = $false
    $script:Ready = $false
    $script:Adopted = $false
    $script:BrowserOpened = $false
    if (-not $Silent -and -not $form.IsDisposed) {
        Set-Ui -Status "服務已停止" -Detail "可按「啟動並開啟瀏覽器」重新啟動；資料仍保存在 $($script:DataDir)。" -Badge "已停止" -BadgeKind "idle" -Mode "idle"
        Refresh-Log
    }
}

function Invoke-Tick {
    $script:TickCount = $script:TickCount + 1
    if ($script:Starting) {
        $elapsed = 0
        if ($script:StartedAt) { $elapsed = [int]((Get-Date) - $script:StartedAt).TotalSeconds }
        $exited = $false
        if ($script:ServerProc) {
            try { $exited = $script:ServerProc.HasExited } catch { $exited = $true }
        }
        if ($exited) {
            $code = ""
            try { $code = [string]$script:ServerProc.ExitCode } catch {}
            $script:OwnedPid = $null
            $script:ServerProc = $null
            $script:Starting = $false
            $script:Ready = $false
            $hint = if ($script:IsPackaged) { "請查看下方日誌；可能是連接埠衝突、資料夾權限或防毒軟體攔截。" } else { "常見原因：尚未執行 scripts\install-deps.bat，或連接埠被占用。" }
            Set-Ui -Status "啟動失敗（服務行程已結束）" -Detail "結束代碼 $code。$hint" -Badge "啟動失敗" -BadgeKind "warn" -Mode "error"
            Write-LauncherLog "服務行程提前結束（exit code $code）"
            Refresh-Log
        } else {
            $health = Get-BackendHealth -TargetPort $script:Port
            if ($health) {
                $script:Starting = $false
                $script:Ready = $true
                $detail = "{0} · 已耗時 {1} 秒 · 資料目錄：{2}" -f $script:ModeText, $elapsed, $script:DataDir
                Set-Ui -Status "已就緒，服務運行中" -Detail $detail -Badge "已就緒" -BadgeKind "ready" -Mode "ready"
                Write-LauncherLog ("服務已就緒（{0} 秒）：http://127.0.0.1:{1}/" -f $elapsed, $script:Port)
                if (-not $NoBrowser -and -not $script:BrowserOpened) {
                    $script:BrowserOpened = $true
                    Open-Browser
                }
                Refresh-Log
            } elseif ($elapsed -ge 150) {
                Write-LauncherLog "等待服務就緒逾時（150 秒），已停止服務。"
                Stop-Backend -Silent $true
                Set-Ui -Status "啟動逾時" -Detail "等了 150 秒仍未就緒，請查看下方日誌；可嘗試更換連接埠或檢查防火牆／網路。" -Badge "啟動失敗" -BadgeKind "warn" -Mode "error"
                Refresh-Log
            }
        }
    } elseif ($script:Ready) {
        if (($script:TickCount % 4) -eq 0) {
            $alive = $false
            if ($script:ServerProc) {
                try { $alive = -not $script:ServerProc.HasExited } catch { $alive = $false }
            } else {
                $health = Get-BackendHealth -TargetPort $script:Port
                $alive = ($null -ne $health)
            }
            if (-not $alive) {
                $wasAdopted = $script:Adopted
                $script:Ready = $false
                $script:Adopted = $false
                $script:OwnedPid = $null
                $script:ServerProc = $null
                $hint = if ($wasAdopted) { "原本在執行的服務已停止。" } else { "可按「啟動並開啟瀏覽器」重新啟動，或查看下方日誌。" }
                Set-Ui -Status "服務已停止" -Detail $hint -Badge "已停止" -BadgeKind "idle" -Mode "idle"
                Write-LauncherLog "偵測到服務已停止。"
                Refresh-Log
            }
        }
    }
    if (($script:TickCount % 2) -eq 0) { Refresh-Log }
}

$btnStart.Add_Click({ Start-Backend })
$btnOpen.Add_Click({ Open-Browser })
$btnStop.Add_Click({ Stop-Backend })
$btnFolder.Add_Click({
    try { Start-Process "explorer.exe" -ArgumentList @("`"$($script:DataDir)`"") | Out-Null } catch {}
})
$lblUrl.Add_LinkClicked({ Open-Browser })
$txtPort.Add_KeyPress({
    param($sender, $eventArgs)
    if (-not [char]::IsDigit($eventArgs.KeyChar) -and -not [char]::IsControl($eventArgs.KeyChar)) {
        $eventArgs.Handled = $true
    }
})
$txtPort.Add_TextChanged({
    if (-not $script:Starting -and -not $script:Ready) {
        $lblUrl.Text = "http://127.0.0.1:$($txtPort.Text.Trim())/"
    }
})

$script:PollTimer = New-Object System.Windows.Forms.Timer
$script:PollTimer.Interval = 500
$script:PollTimer.Add_Tick({ Invoke-Tick })
$script:PollTimer.Start()

$form.Add_Shown({
    Write-LauncherLog ("啟動器啟動：{0}" -f $script:ModeText)
    Write-LauncherLog ("程式目錄：{0}" -f $script:Root)
    Set-Ui -Status "正在準備啟動…" -Detail "模式：$($script:ModeText) · 資料目錄：$($script:DataDir)" -Badge "啟動中" -BadgeKind "busy" -Mode "starting"
    Start-Backend
})

$form.Add_FormClosing({
    try { if ($script:PollTimer) { $script:PollTimer.Stop() } } catch {}
    if (-not $script:Adopted) {
        Stop-Backend -Silent $true
    }
})

[void][System.Windows.Forms.Application]::Run($form)
