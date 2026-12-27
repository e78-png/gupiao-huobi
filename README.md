# 股鰾貨幣 · 投資行情 Web 檢視器

台股（上市・上櫃・ETF）＋美股＋加密貨幣的行情檢視器，外加新聞、Stocktwits 社群情緒與 GDELT 全球事件地圖。
可在本機跑（127.0.0.1）、也可用容器部署到外部常駐平台（Docker／Compose 都備好了）。
公開的實作說明與規格放在 `docs/`（例如 `docs/2026-12-13-擴充實作規格.md`）。

## 環境需求

本機安裝支援 Windows、macOS 與 Linux；不想裝本機環境的人可用下面的 Docker 方式。

- **Python 3.11 以上**（專案以 3.14 開發，Docker 映像使用 3.12；Windows 安裝腳本也支援 `py -3`）
- **Node.js 20.19+ 或 22.12+**（含 npm；用來建置前端，Vite 7 的要求）
- **連外網路**：行情／新聞／事件來源都是公開端點，AI 諮詢預設使用免金鑰免費端點，
  啟動與基本使用不需要任何 API Key 或憑證
- 首次安裝會下載 Python 與 npm 套件，並自動建立 `.venv`、`node_modules`、`frontend/dist`；
  首次啟動會自動建立 `data/market.db`。這些都是執行期產物，不進版控也不需手動準備
- 安裝腳本會先檢查 Python／Node 版本，缺少或太舊時會直接指出並中止，不會假裝安裝完成

## 容器部署（常駐後端，可放外部平台）

同一個容器同時提供前端與後端 API，連接埠與資料目錄都用環境變數，
所以搬到任何常駐平台都不用改程式碼（也不需要任何 API key 或憑證）。

```powershell
docker build -t gupiao-huobi .
docker run -d --name gupiao -p 8000:8000 -v gupiao-data:/data gupiao-huobi
Invoke-WebRequest http://127.0.0.1:8000/healthz      # 健康檢查
```

或 `docker compose up -d`。環境變數：`GUP_HOST`／`GUP_PORT`（平台注入 `PORT` 也認得）、
`GUP_DATA_DIR`、`GUP_DB_PATH`、`GUP_FRONTEND_DIST`、`GUP_CORS_ORIGINS`、`TZ`。

情緒來源：美股社群情緒預設只用 Stocktwits（免 key）。要再併 Reddit
（r/wallstreetbets、r/stocks、r/investing）得先去
<https://www.reddit.com/prefs/apps> 開一個 script 類型的 app，然後設定：
`REDDIT_CLIENT_ID`、`REDDIT_CLIENT_SECRET`、`REDDIT_USER_AGENT`。
沒設定這三個變數時 Reddit 來源自動跳過、不報錯，情緒只剩 Stocktwits——
這是因為 Reddit 對未認證的 anonymous 請求直接回 403，沒有繞過去的路。
各平台（Render／Railway／Fly.io／Cloud Run／ECS／ACA／App Platform／自架 VPS）的
逐步部署與「需要你本人準備什麼」寫在
[docs/2026-12-13-外部平台部署指南.md](docs/2026-12-13-外部平台部署指南.md)。

## 網頁版（GitHub Pages，備援）與 PWA

不用在本機跑任何東西也能開：**https://e78-png.github.io/gupiao-huobi/**
（這是**靜態快照備援**：每 15 分鐘抓一次，不是逐筆即時；常駐版本請用上面的容器部署。）

- 資料由 GitHub Actions **每 15 分鐘**抓一次公開來源寫成靜態 JSON（排程更新，**不是逐筆即時**；
  介面頁首條一直寫著資料時間與更新頻率）。抓取與部署都在 GitHub 的 runner 上跑；
  workflow 支援 `schedule`／push／手動觸發，並由 `.github/workflows/pages-scheduler.yml`
  在每次部署完成後依 `data/meta.json` 的間隔自我續跑，不依賴任何本機排程器。
  若 fork 後需要手動觸發，可用 `scripts/refresh-pages.ps1` 或 GitHub 的 Run workflow。
- 同一個網址可安裝成應用程式（PWA）：iOS Safari「加入主畫面」、Android／PC 用瀏覽器的
  「安裝應用程式」；離線時會明確顯示「離線／資料時間」，不會拿舊行情冒充即時。
- 介面會檢查 GitHub Releases：有新版就提示並連到下載頁；查不到版本時只說「查不到」，
  不會假裝已是最新。頁尾版本列另有「重新檢查」按鈕可隨時再查。
- 本機版（本機後端 ＋ CLI ＋ MCP）功能完整保留，沒有被削弱；兩版的差異見
  [docs/2026-12-13-GitHub-Pages與PWA.md](docs/2026-12-13-GitHub-Pages與PWA.md)。
- 靜態版右下角 AI 諮詢也可直接使用：瀏覽器會依序呼叫免金鑰公開端點（Kilo Auto Free、
  LLM7.io、OVHcloud），全部失敗才退回前端內建知識；行情以快照為準，沒有後端查詢工具。

## 快速啟動

### Windows

**一口令／一鍵啟動視窗（原始碼模式）**

```bat
:: 第一次：檢查前置並安裝套件（Python venv + 後端 + MCP + npm）
scripts\install-deps.bat

:: 之後每次：雙擊「啟動股鰾.bat」開啟一鍵啟動視窗
啟動股鰾.bat
```

「啟動股鰾.bat」會開啟 WinForms 深色啟動視窗，自動啟動後端、等待 `/healthz`
就緒後開啟預設瀏覽器；視窗可查看狀態與日誌、停止本次啟動的服務、開啟資料夾，
並可改通訊埠。若該埠已有股鰾服務，會沿用既有服務而不重複啟動；若被其他程式占用，
會顯示占用者 PID 並提示換埠。關閉視窗只會停止它自己啟動的服務。
原本的 `scripts\start-all.bat` 仍保留（終端機模式）。

**Windows 自包含發布包（給其他使用者，免安裝 Python／Node）**

```bat
:: 建置前端 → PyInstaller 打包後端與前端 → 產生 ZIP（需要 .venv 內有 PyInstaller）
.venv\Scripts\python.exe -m pip install -r backend\requirements-build.txt
.venv\Scripts\python.exe scripts\build-windows-release.py
```

產物在 `release\gupiao-huobi-windows-x64-<build>.zip`（與 `.sha256.txt`），
解壓後雙擊 `啟動股鰾.bat` 即可使用，內含網頁服務與前端靜態檔、一鍵啟動視窗、
命令列 CLI、MCP stdio server、Python 執行環境與 `使用說明.txt`／`版本資訊.txt`。
適用 Windows 10／11 x64，首次啟動需連網下載公開行情資料，資料預設存在發布包
根目錄的 `data\`（網頁、CLI、MCP 共用，不可寫時改用 `%LOCALAPPDATA%\GupiaoHuobi\data`），
只監聽 `127.0.0.1`，不需任何 API Key。未簽章執行檔可能觸發 SmartScreen／防毒提示，
處理方式見包內 `使用說明.txt`。

發布包內已含三種入口，都不需要安裝 Python：

```bat
啟動股鰾.bat                         :: 一鍵啟動視窗（網頁服務）
scripts\cli.bat health               :: 命令列 CLI（與網頁共用 data\market.db）
scripts\cli.bat --json quote 2330     :: 機器可讀 JSON
server\gupiao.exe mcp                :: MCP stdio server（由 AI 代理設定啟動）
```

MCP 設定範例見包內 `mcp-config.example.json`：command 指向發布包內
`server\gupiao.exe`、args 為 `["mcp"]`。`gupiao.exe` 也支援 `serve`／`cli`／`mcp`
模式，預設（不帶參數）即啟動網頁服務。

### macOS / Linux（或 Windows 的 Git Bash）

```sh
sh scripts/install-deps.sh
sh scripts/start-all.sh
```

首次安裝完成後，開瀏覽器打 **http://127.0.0.1:8000/**（桌機與手機同一頁，響應式）。
指定 port：`scripts\start-all.bat 8100` 或 `sh scripts/start-all.sh 8100`；
第二個參數可指定監聽位址（預設 `127.0.0.1`，例如 `sh scripts/start-all.sh 8000 0.0.0.0`）。

> **想讓服務在關掉終端機後繼續跑**，Windows 用 PowerShell 脫離式啟動（會在背景常駐）：
> ```powershell
> Start-Process -FilePath 'cmd.exe' -ArgumentList '/c','cd /d <專案目錄> && scripts\start-all.bat' -WindowStyle Hidden
> ```
> macOS／Linux 可用 `nohup sh scripts/start-all.sh >/tmp/gupiao.log 2>&1 &`。
> 直接在前景執行時，行程會跟著終端機一起結束；資料仍會留在 `data/market.db`，
> 下次啟動就會接續更新。

### 前端開發模式（選用）

```bat
scripts\start-backend.bat        :: 另開一個終端機跑後端
scripts\start-frontend-dev.bat    :: Vite dev server，http://127.0.0.1:5173
```

macOS／Linux 可分別執行 `sh scripts/start-backend.sh` 與 `cd frontend && npm run dev`。
若後端不是跑在預設 8000 埠，可用 `VITE_API_PROXY_TARGET=http://127.0.0.1:<port>` 覆寫 Vite proxy 目標。

## 資料來源

| 市場／資料 | 來源 | 更新方式 |
|---|---|---|
| 台股（上市・上櫃・ETF） | `mis.twse.com.tw`（官方，`ex_ch` 支援 `tse_`／`otc_`，盤中 3–5 秒延遲） | 排程輪詢（間隔見 `/api/meta`）＋搜尋標的即時補抓 |
| 台股上市日線 | `www.twse.com.tw/exchangeReport/STOCK_DAY` | 開機回填 ＋ 盤後增量 |
| 台股上櫃日線 | yfinance `.TWO`（每日收盤，成交量由股換算成張） | 開機回填 ＋ 盤後增量 |
| 台股證券主檔 | TWSE／TPEx OpenAPI（上市／上櫃公司與 ETF 清單） | 內建種子＋排程更新；`/api/symbols/search?market=twse` 可依代號、名稱、上市櫃、股票／ETF、產業搜尋（約 2,380 檔） |
| 美股完整目錄 | SEC `company_tickers.json`（約 10,300 檔） | 內建種子＋排程更新；`/api/symbols/search?market=us` 搜尋，選取後即時補抓日線 |
| 美股 | yfinance（Yahoo Finance **每日收盤**，非即時） | 排程輪詢；每筆報價附 `as_of` 資料時間 |
| 台股月營收 | TWSE OpenAPI `t187ap05_L`（上市）、TPEx OpenAPI `mopsfin_t187ap05_O`（上櫃）；當月營收、月增、年增、累計年增 | 排程每 12 小時抓一次，寫入 SQLite `tw_revenue` |
| 台股季度財報 | TWSE／TPEx OpenAPI `t187ap06_*`（綜合損益表）、`t187ap07_*`（資產負債表）；營收、毛利率、營益率、淨利率、EPS、年化 ROE、負債比、每股淨值 | 排程每 12 小時抓一次，寫入 SQLite `tw_financials`；金融／證券業欄位不同，缺值保留 NULL |
| 基本面快照 | 台股上市 TWSE OpenAPI `BWIBBU_ALL`、上櫃 TPEx OpenAPI、美股 yfinance；本益比／殖利率／股價淨值比 | 排程每 6 小時抓一次，與同市場自選清單中位數比較 |
| 美股備援 | FinMind `USStockPrice`（需 token，免 token 會回 400，失敗時回明確錯誤） | 僅在主來源失敗時嘗試 |
| 加密貨幣 | Binance WebSocket `wss://stream.binance.com/stream` ＋ REST；REST 走備援鏈：`api.binance.com` → `data-api.binance.vision` → `api.kraken.com` → `api.exchange.coinbase.com` → `api.coingecko.com` | WS tick ＋ REST 快取 |
| 加密 K 線 | Binance REST `/api/v3/klines`（1m／1h／1d），同樣走上面那條備援鏈（K 線備援到 Kraken／Coinbase） | 排程回填 |
| 加密完整目錄 | Binance `exchangeInfo`（USDT 現貨交易對，約 540 檔） | 內建種子＋排程更新；`/api/symbols/search?market=crypto` 搜尋，選取後即時補抓 |
| 黃金目錄 | 現貨代理 PAXG／XAUT、COMEX 期貨、黃金 ETF | `/api/symbols/search?market=gold` 搜尋（8 檔），選取後即時補抓 |
| 台股新聞 | 鉅亨（headline／tw_stock）、MoneyDJ（即時／財經）、中央社財經、Yahoo 股市 | RSS 排程輪詢 |
| 美股新聞 | CNBC、MarketWatch、Investing.com | RSS 排程輪詢 |
| 美股社群情緒 | Stocktwits API v2（免 key） | 排程輪詢 |
| 全球新聞事件 | GDELT DOC 2.0 API（免 key，限每 5 秒 1 次） | 排程輪詢 |

實際更新頻率、來源清單與市場可用狀態由 `GET /api/meta` 與 `GET /api/health` 提供，
前端不寫死這些說明文字。

不使用（實測不可用或被紅線排除）：Google News RSS、Yahoo Finance RSS（授權文字與 robots.txt
禁止非個人使用）、櫃買 mis.tpex 端點（已失效）。

外部平台的出口 IP 會被部分來源擋（實測：`api.binance.com` 在雲端 IP 回 451、
`api.bybit.com` 回 403），所以加密資料才做備援鏈；各來源的實測矩陣與
「在目標平台自己跑一次檢查」的方法見
[docs/2026-12-13-外部平台部署指南.md](docs/2026-12-13-外部平台部署指南.md)。

## 資料來源與散布邊界

本專案要公開到 GitHub，因此資料使用有明確邊界：

- **只用 permissive 授權的套件**（MIT／Apache-2.0／BSD）；第三方資料則遵守各來源的
  使用條件：只取公開端點、附出處、不轉載全文。
- **新聞只存標題、摘要、來源、發布時間、原文連結**（`title`／`summary`／`source`／
  `published_at`／`link`），**不存全文**，也不做全文轉載；前端每則標出來源並連回原文。
- **排除的來源**：Google News RSS、Yahoo Finance RSS（`finance.yahoo.com`）——
  授權文字與 robots.txt 禁止非個人使用。Yahoo 股市（`tw.stock.yahoo.com`）是使用者指定的
  **台股**來源，與被排除的 Yahoo Finance 是不同站，特此區分。
- **不併入** World Monitor、Orodruin、RSSHub 的程式碼、輸出或來源清單檔。
- **Stocktwits**：只顯示貼文摘要與原站連結，遵守其服務條款的非商業／個人使用範圍。
- **GDELT**：免 key API，限每 5 秒 1 次；事件座標為 Natural Earth（public domain）國家中心點對照。
- **Yahoo Finance 資料（經 yfinance）**：僅供個人研究參考，非商業用途；介面一律標示為
  延遲的每日收盤資料。
- 本機啟動預設只綁 127.0.0.1；需要區網或外部平台時由使用者自行以 `scripts/start-lan.bat`、
  Docker／PaaS 或靜態 Pages 部署。本專案不提供公開資料轉發 API，也不代為散布第三方內容。

## 報價欄位對照（mis.twse.com.tw）

實測比對 TWSE 官方 `STOCK_DAY` 後採用的映射：

| 欄位 | 意義 | 備註 |
|---|---|---|
| `z` | 最新價；盤後為官方收盤價 | 與 STOCK_DAY「收盤價」一致，取此為現價 |
| `y` | 昨收價 | = 收盤價 − 漲跌價差 |
| `pz` | 最後一筆成交價 | 盤中與 `z` 相同；盤後收盤競價可能與 `z` 不同（例如 2881：pz 118 / z 118.50） |
| `o` / `h` / `l` | 開盤 / 最高 / 最低 | |
| `v` | 成交張數 | 單位＝張 |

## 成交量單位

- **台股**：報價卡與日線 K 棒一律為「張」（1 張 = 1,000 股）。日線原始欄位是「成交股數」，
  後端抓取時換算成張（資料庫 `schema_version = 2` 已把既有資料一次性換算）。
- **加密貨幣**：單位是基幣數量（BTC / ETH / BNB …），報價卡與 K 棒一致。
- 畫面上會在「成交量」標籤與圖表說明列直接標出單位。

## CLI（命令列）

同一個指令入口查台股／加密的報價、K 線、技術指標、自選清單與服務健康狀態。
預設輸出給人看的精簡文字，任何指令加 `--json` 即為機器可讀 JSON。

```bat
scripts\cli.bat markets                       :: 各市場支援狀態
scripts\cli.bat quote 2330                    :: 台積電報價
scripts\cli.bat quote AAPL                    :: 美股報價（非即時，會標示延遲）
scripts\cli.bat quote BTCUSDT                 :: 加密報價
scripts\cli.bat candles BTCUSDT --interval 1h --limit 30
scripts\cli.bat indicators 2330 --interval 1d --limit 90
scripts\cli.bat watchlist --market us         :: 美股自選清單
scripts\cli.bat fundamentals 2330              :: 本益比／殖利率／淨值比＋台股月營收與季報指標
scripts\cli.bat news --market tw              :: 台股新聞（含來源與原文連結）
scripts\cli.bat news --market us              :: 美股新聞
scripts\cli.bat sentiment AAPL                :: Stocktwits 社群情緒（多方／空方／中性）
scripts\cli.bat events --query economy        :: GDELT 全球事件（依國家分組）
scripts\cli.bat strategies                     :: 投資策略清單（含公開出處與風險）
scripts\cli.bat signals 2330                    :: 各策略目前訊號（含判定理由與數值）
scripts\cli.bat overlays 2330                   :: K 線圖疊加標註（支撐壓力／趨勢線／停損停利）
scripts\cli.bat backtest 2330 --strategy sma_cross  :: 用實際 K 線回測指定策略
scripts\cli.bat tutorial 2330 --strategy sma_cross    :: 策略教學（六步：說明／優缺點／這張圖怎麼看）
scripts\cli.bat health                        :: 資料庫 + 服務在線狀態
scripts\cli.bat --json quote 2330             :: 機器可讀輸出
```

抓不到資料時回**明確錯誤**而不是假資料（例如 `✗ [data_not_available] …`，exit code 1）。
macOS／Linux 用 `sh scripts/cli.sh …` 取代 `scripts\cli.bat …`。
Windows 自包含發布包也內建同一套 CLI（`scripts\cli.bat …`），不需要安裝 Python。
細節見 [docs/2026-12-12-CLI與MCP介面.md](docs/2026-12-12-CLI與MCP介面.md)。

## MCP server（stdio，給 AI 代理用）

讓支援 stdio MCP 的 AI 代理（例如 MiniMax Code、Claude Desktop 等）直接查資料，不必開瀏覽器或翻檔案。
官方 MCP Python SDK（`backend/requirements-mcp.txt` 限制 `mcp>=2.3,<3`，MIT）實作，
以唯讀查詢本機快取為主（只有 `get_settings`／`set_settings` 會讀寫前端設定），不另寫抓取邏輯。
`scripts\install-deps.bat`／`scripts/install-deps.sh` 已包含 MCP 套件安裝。

```bat
.venv\Scripts\python.exe -m pip install -r backend\requirements-mcp.txt
cd /d <專案目錄>\backend
..\.venv\Scripts\python.exe -m app.mcp_server
```

```sh
# macOS / Linux
.venv/bin/python -m pip install -r backend/requirements-mcp.txt
cd backend
../.venv/bin/python -m app.mcp_server
```

工具（24 個）：`get_quote(symbol)`、`get_candles(symbol, interval, limit)`、
`get_indicators(symbol, interval, limit)`、`list_watchlist(market)`、
`search_symbols(query, market, exchange, category, industry, limit)`（完整目錄搜尋：market＝twse／us／crypto／gold／all；台股另支援上市櫃／股票與 ETF／產業）、
`check_service_health()`、
`get_news(market, limit)`（台股／美股 RSS）、`get_sentiment(symbol, limit)`（Stocktwits）、
`get_events(query, limit)`（GDELT 事件）、`get_gold()`、`get_macro()`、`get_overview()`、
`get_analysis(symbol, interval, limit)`、`list_strategies()`（策略目錄與公開出處）、
`get_signals(symbol, strategy)`（策略訊號與判定理由）、
`get_overlays(symbol, interval, limit, strategies)`（圖上疊加標註）、
`run_backtest(symbol, strategy, interval, limit)`（以實際 K 線回測）、
`run_param_test(...)`（策略參數測試）、
`get_strategy_tutorial(symbol, strategy, interval, limit)`（策略教學步驟：這是什麼、優點、
缺點、適用情況，以及「在這張圖上怎麼看訊號」——最後一步的數值由實際 K 線算出）、
`get_world_summary(query, limit)`、`get_portfolio_allocation(strategy, lookback)`、
`get_fundamentals(symbol)`（估值快照＋台股月營收與季度財報關鍵指標）、`get_settings()`、`set_settings(settings)`。
每個工具的回傳 JSON 都附欄位說明（`fields`），失敗時 `isError=true` 且內容為
帶 `kind` 的 JSON；回傳值全部來自實際查詢，沒有寫死的示範資料。

接入設定範例：[`docs/mcp-config.example.json`](docs/mcp-config.example.json)（Windows 路徑；
macOS／Linux 請把 command 改為 `.venv/bin/python`、`PYTHONPATH` 改為 `backend`）。
Windows 自包含發布包已內建 MCP server，不需 Python 或 `PYTHONPATH`：把 command 指向
發布包內 `server\gupiao.exe`、args 設為 `["mcp"]` 即可（範例見包內
`mcp-config.example.json`；資料與網頁、CLI 共用發布包 `data\`）。
可用 `backend/tools/mcp_probe.py` 以中性工作目錄實測握手、工具列表與 `get_quote(2330)`。

```json
{
  "mcpServers": {
    "guba-market": {
      "command": "<專案目錄>\\.venv\\Scripts\\python.exe",
      "args": ["-m", "app.mcp_server"],
      "cwd": "<專案目錄>\\backend",
      "timeout_ms": 30000,
      "enabled": true
    }
  }
}
```
## AI 諮詢代理（內建 Agent，零設定可用）

打開網頁後右下角會顯示 AI 諮詢浮動視窗（可用右上角「諮詢」或按 `C` 開合；收合後
右下角保留「AI 諮詢」浮動按鈕）。它依專案內的策略教學、FAQ 與唯讀查詢，回答行情、
訊號、回測、基本面、新聞、事件、資產配置與專案操作問題。

- **預設自動模式，不需任何 API Key（任何裝置連網即可用）**：依「免費雲端 API 優先」
  順序自動嘗試公開免金鑰端點：
  [Kilo Auto Free](https://api.kilo.ai/api/gateway)（`kilo-auto/free`，支援工具呼叫）、
  [LLM7.io](https://api.llm7.io/v1)（`gpt-oss:20b`，免金鑰但依 IP 限流）、
  [OVHcloud AI Endpoints](https://oai.endpoints.kepler.ai.cloud.ovh.net/v1)（匿名
  `gpt-oss-120b`，約 2 RPM/IP/模型）。之後才試本機免費節點（`~/.qoder/settings.json`
  內的 loopback `openai-compatible` 節點、OmniRoute `127.0.0.1:20129/v1` `free-coding`、
  g4f `127.0.0.1:8318/v1` `openrouter/free`、Qoder 本機節點、LM Studio `1234`、
  Ollama `11434`）。全部失敗才退回**內建知識模式**，用專案知識與本機快取回答；
  會限流或斷線的端點短暫冷卻，不會假裝已連上模型。
- **自帶金鑰／自選免費額度廠商**：到「諮詢 → 模型」可選 Kilo Code、LLM7.io、
  OVHcloud、DeepSeek、OpenAI、OpenRouter、Gemini（OpenAI 相容端點）、Groq、
  NVIDIA NIM、ModelScope 魔搭、OpenCode Zen、SiliconFlow、Chutes、Mistral、Z AI、
  LM Studio、Ollama 或自訂 OpenAI 相容端點；可測試連線、載入 `/models` 可用模型、
  清除金鑰。免費額度與可用模型依各供應商公告，模型欄可留空自動取得。
- **金鑰保存**：常駐版金鑰只存在本機 SQLite 的 `user_settings(key='agent')`，依供應商
  分開存 profile，不會跨供應商重用；`GET /api/agent/config` 只回遮罩提示與已存金鑰的
  供應商清單，不寫日誌、不隨前端設定匯出。Qoder 本機節點的 key 只讀取使用，不回傳。
  靜態 Pages 版由瀏覽器直連端點，自填金鑰只存在該瀏覽器的 `localStorage`，不進版本庫。
- **工具全部唯讀**：`get_quote`、`get_signals`、`get_strategy_tutorial`、`run_backtest`、
  `get_news`、`get_world_summary`、`get_portfolio`、`get_overview`、`get_fundamentals`、
  `get_analysis`，全部呼叫 `query.py` 的唯讀查詢；最多 5 輪工具呼叫，不寫資料庫、不下單，
  每則回答固定附風險提示。
- **環境變數覆寫**：`GUP_AGENT_PROVIDER`、`GUP_AGENT_BASE_URL`、`GUP_AGENT_MODEL`、
  `GUP_AGENT_API_KEY`；免費節點專用 `GUP_AGENT_FREE_BASE_URL`、`GUP_AGENT_FREE_MODEL`、
  `GUP_AGENT_FREE_API_KEY`；各供應商也認得 `DEEPSEEK_API_KEY`、`OPENAI_API_KEY`、
  `OPENROUTER_API_KEY`、`GEMINI_API_KEY`、`GROQ_API_KEY`。啟動時不改畫面設定即可用於容器。
- **HTTP API**：`GET/PUT /api/agent/config`、`POST /api/agent/test`、
  `POST /api/agent/models`、`POST /api/agent/chat`。問題上限 2000 字，可帶
  `context: {symbol, market, tab}` 讓「這檔」指向目前畫面標的。
- **靜態 GitHub Pages 版也能諮詢**：沒有後端時，瀏覽器直接以 CORS 呼叫免金鑰端點
  （Kilo → LLM7 → OVHcloud）或自填端點；專案 FAQ 與策略摘要內建在前端，行情／訊號／
  新聞取自頁面快照 JSON（每 15 分鐘更新），因此沒有後端工具查詢與即時逐筆資料。
  端點全失敗時退回前端內建知識模式。免費 API 來源彙整可參考
  [awesome-freellm-apis](https://github.com/open-free-llm-api/awesome-freellm-apis)
  與 [freellm.net](https://freellm.net/)。
- **與 DeepSeek Harness 的關係**：專案有評估過 DeepSeek Harness（MIT、開發者預覽），
  但它需要額外啟動各平台約 90–100MB 的執行期子行程，對「下載打開就能用」的目標太重，
  因此諮詢代理用原生 Python 實作；模型呼叫走標準 OpenAI `/chat/completions`，
  可直接指向任何相容端點。若要用支援 MCP 的代理（包含 DeepSeek Harness 或其他
  MCP 客戶端），可接既有的 `backend/app/mcp_server.py`（查詢工具唯讀，另提供前端設定讀寫）。

## 專案結構

```
股鰾貨幣/
├─ backend/
│  ├─ app/
│  │  ├─ main.py         FastAPI 路由：/api/symbols /api/quote /api/candles /api/news
│  │  │                   /api/sentiment /api/events /api/meta /api/stream /api/health
│  │  │                   /api/strategies /api/signals /api/overlays /api/backtest
│  │  │                   /api/agent/config /api/agent/test /api/agent/models /api/agent/chat
│  │  ├─ scheduler.py    APScheduler：台股輪詢、加密 WS、美股／新聞／社群／事件輪詢
│  │  ├─ providers/      資料源適配層（twse.py / binance.py / us.py / news.py / sentiment.py / gdelt.py）
│  │  ├─ db.py           SQLite（WAL）：quotes / candles / news / sentiment / events / fetch_log
│  │  ├─ indicators.py   MA / MACD / KDJ / RSI（純 Python 實作）
│  │  ├─ sse.py          SSE 廣播器
│  │  ├─ net.py          共用 httpx client（TLS 設定見「已知限制」）
│  │  ├─ query.py        唯讀查詢層（CLI 與 MCP 共用，錯誤帶明確 kind）
│  │  ├─ strategies.py   策略目錄（規則、風險、公開出處、參數）
│  │  ├─ snapshot.py     Pages 版資料快照（Actions 排程抓資料 → 靜態 JSON）
│  │  ├─ knowledge.py    策略教學知識（說明、優缺點、難度、風險等級、看圖方式）
│  │  ├─ agent.py        AI 諮詢代理（免費節點探測、自帶金鑰、工具呼叫、內建知識模式）
│  │  ├─ settings.py     使用者設定同步（不含模型 API 金鑰）
│  │  ├─ engine.py       各策略的訊號判定引擎（收盤訊號、下一根開盤成交）
│  │  ├─ tech.py         指標包裝（ta / MIT）＋ 線性回歸、n-bar pivot
│  │  ├─ overlays.py     圖表疊加標註（支撐壓力、回歸通道、停損停利、買賣標記）
│  │  ├─ backtest.py     逐根權益曲線與績效統計（毛額，未計手續費滑價）
│  │  ├─ positions.py    成交與部位模擬（回測與圖上標註共用同一套進場價）
│  │  ├─ cli.py          命令列介面（python -m app.cli 或 gupiao.exe cli）
│  │  └─ mcp_server.py   MCP stdio server（python -m app.mcp_server 或 gupiao.exe mcp）
│  ├─ config/symbols.json  自訂股票清單（台股 + 美股 + 加密）
│  ├─ data/countries.json  Natural Earth 國家中心點對照（public domain，事件地圖用）
│  ├─ tools/             維運工具：check_sources.py / list_licenses.py / inspect_symbol.py /
│  │                     mcp_smoke.py / mcp_probe.py / check_new_sources.py /
│  │                     check_new_pipeline.py / build_countries.py
│  ├─ requirements.txt   核心服務套件
│  └─ requirements-mcp.txt  MCP server 額外套件（mcp>=2.3,<3，MIT）
├─ frontend/             Vite 7 + React 19 + TypeScript + Tailwind CSS v4；
│                        元件為 shadcn/ui 風格（自寫）＋ Kibo UI（MIT，vendored）；
│                        K 線 lightweight-charts（Apache-2.0）、圖表 ECharts（Apache-2.0）
├─ scripts/              install-deps.bat / start-backend.bat / start-all.bat / start-frontend-dev.bat / cli.bat
│                        windows_launcher.ps1（一鍵啟動視窗）/ build-windows-release.py（發布包建置）
├─ 啟動股鰾.bat           Windows 一鍵啟動視窗入口
├─ packaging/windows/    Windows 發布包範本（使用說明.txt / cli.bat / mcp-config.example.json）
├─ backend/server_entry.py  原始碼與打包版共用的單一入口（serve／cli／mcp）
├─ data/market.db        SQLite（執行時產生）
└─ docs/
```

## 技術指標

MA5／MA20／MA60（疊在 K 線上）＋ 下方副圖可切換 MACD(12,26,9)／KDJ(9,3,3)／RSI(14)。
指標由後端 `indicators.py` 計算後隨 K 線一起回傳，前端只負責畫。

## 投資策略與圖表疊加

每個策略都附**公開文獻出處**（原始論文或經典書籍），規則、風險與參數都寫在
`backend/app/strategies.py`；訊號由實際 K 線即時算出，畫面上每個標註都附
「為什麼這樣判斷」的理由與計算依據。

開頁面時**預設就開啟後端有提供訊號的策略**，K 線圖上立即看得到支撐壓力、回歸通道、
進出場與停損停利；面板可逐一切換或按「全部開啟／全部關閉」。

組合層級的 `rebalance_allocation` 與基本面策略 `value_dividend` 現在都有實際資料：
前者在「跨市場配置」面板顯示目標／目前權重、偏離與再平衡判定（由各市場實際日線等權
籃子模擬）；後者用 TWSE OpenAPI `BWIBBU_ALL`（上市）、TPEx OpenAPI（上櫃）與 yfinance
（美股）的本益比／殖利率快照，和同市場自選清單中位數比較；「行情」分頁的「基本面」面板
另顯示台股官方月營收（月增／年增／累計年增）與季度財報關鍵指標（毛利率、營益率、淨利率、
EPS、年化 ROE、負債比、每股淨值），並標示來源、公式與缺值。兩者都不畫在單一標的的
K 線圖上，開關會停用並寫明原因。

| 策略 | 類別 | 進場 | 出場 | 公開出處 |
|---|---|---|---|---|
| 均線交叉 sma_cross | 趨勢 | SMA(fast) 上穿 SMA(slow) | 下穿 | Murphy, J. J. (1999). *Technical Analysis of the Financial Markets* |
| 唐奇安通道突破 donchian_breakout | 趨勢 | 收盤 > 前 N 根最高 | 收盤 < 前 N 根最低 | Donchian, R. (1946). *How to Make Money in Commodities* |
| 布林通道均值回歸 bollinger_reversion | 均值回歸 | 收盤跌破下軌 | 回到中軌 | Bollinger, J. (2001). *Bollinger on Bollinger Bands* |
| RSI 超賣超買回歸 rsi_reversion | 均值回歸 | RSI 跌破 30 | RSI 升破 70 | Wilder, J. W. (1978). *New Concepts in Technical Trading Systems* |
| 中期動能 momentum_12_1 | 動能 | 動能由負轉正 | 由正轉負 | Jegadeesh & Titman (1993). *Journal of Finance*, 48(1), 65–91. doi:10.1111/j.1540-6261.1993.tb04702.x |
| 波動率目標 volatility_target | 風險控制 | 已實現波動率 < 目標×1.5 | > 目標×2 | Moreira & Muir (2017). *Journal of Financial Economics*, 126(2), 197–212. doi:10.1016/j.jfineco.2016.11.005 |
| 定期定額 dca | 部位配置 | 每 20 根以收盤價投入固定金額 | 無自動出場 | Rozeff, M. S. (1994). *Journal of Portfolio Management*, 20(2), 45–50. doi:10.3905/jpm.1994.409376 |
| 網格交易 grid_trading | 均值回歸 | 跌破下一格 → 買一格 | 漲回上一格 → 賣一格 | Gatev, Goetzmann & Rouwenhorst (2006). *Review of Financial Studies*, 19(3), 797–827. doi:10.1093/rfs/hhj020（**概念對照**，非網格規則原始出處；5 檔 × 1×ATR 為本專案設定） |
| 資產配置與再平衡 rebalance_allocation | 部位配置 | 權重偏離 > 漂移門檻 | 不適用 | Ibbotson & Kaplan (2000). *Financial Analysts Journal*, 56(1), 26–33. doi:10.2469/faj.v56.n1.2358 |
| 價值與殖利率 value_dividend | 價值 | 本益比低於中位數且殖利率達標 | 反之 | Fama & French (1993). *Journal of Financial Economics*, 33(1), 3–56. doi:10.1016/0304-405X(93)90023-5 |

`rebalance_allocation`（組合層級）與 `value_dividend`（基本面）不畫在單一標的的
K 線圖上，開關會停用並寫明原因：前者在「跨市場配置」面板顯示目標／目前權重與偏離，
後者用實際本益比、股息殖利率、股價淨值比快照與同市場中位數比較。

### 策略卡片與教學模式

策略在介面上是**卡片**：類型、難度、風險等級、適用市場都是徽章，卡片上直接寫一句話說明；
hover 會上浮、選取會有琥珀色外框，套用到圖表時圖上那組標註會短暫發光形成轉場。
面板上的「教學模式」開關可讓每張卡片直接顯示優點與缺點；每張卡片的「教學」按鈕會開啟
**六步逐步引導**（這是什麼策略 → 核心原理與規則 → 優點 → 缺點與常見誤用 →
適用與不適用的情況 → 在目前這張圖上怎麼看它的訊號），最後一步會在圖上把對應的標註高亮。

前五步是靜態教學內容（`backend/app/knowledge.py`、`backend/app/strategies.py`），
**第六步的所有數值都由實際 K 線算出**（訊號、進場價、停損停利、標註數量），
與圖上標註、回測是同一套成交邏輯。動效可關閉並尊重 `prefers-reduced-motion`。
詳細設計見 [docs/2026-12-13-策略互動與教學模式.md](docs/2026-12-13-策略互動與教學模式.md)。

### 圖上疊加

- **支撐壓力**：Donchian 20 日高低、布林上下軌、n-bar 分形轉折高／低。
- **趨勢線**：近 20 根收盤最小平方法回歸通道（回歸線 ± 1×殘差標準差），附斜率與 R²。
- **進出場與停損停利**：進場價、ATR(14)×1.5 停損、×3 停利。
- **買賣標記**：每個策略的進出場事件（MA 交叉、突破、回歸、扣款…）。

### 判讀方式與限制

- 訊號一律**收盤產生、下一根 K 線開盤成交**，避免 look-ahead。
- 圖上部位標註與回測**共用同一套成交邏輯**（`backend/app/positions.py`），
  進場價只有一個數字，不會出現「標註的進場價」與「回測的進場價」不同。
- 回測若在資料期間結束時仍有未平倉部位，API／CLI／前端都會標示出來，
  已平倉與未平倉分開列，未平倉不計入勝率（勝率顯示「—（無已平倉交易）」）。
- 回測為**毛額**（未計手續費與滑價），輸出內已標明。
- 停損停利是本專案的**風險控管附加**，不是原始策略規則，標註上會寫明。
- 策略參數（視窗天數、門檻）是可調的預設值，不代表最佳化結果。
- 免責聲明固定顯示：**輔助判讀・非投資建議；本專案不做自動下單。**

## 介面設計（unslop）

前端介面依 [unslop](https://github.com/heydamir/unslop)（作者 Damir Sokolovsky、@heydamir，
CC BY 4.0，說明頁 https://awesomeclaude.ai/unslop）的九輪流程重整：先稽核 slop 徵候、
定方向、再依序處理間距、顏色、圖示、文案、字體、版面、細節、視覺、動態。
逐項稽核結果見 [docs/2026-12-12-unslop-介面重整.md](docs/2026-12-12-unslop-介面重整.md)，
介面頁尾亦標明出處（CC BY 4.0 要求署名並連回上游）。
本專案只取用其方法，未安裝任何插件，也未修改任何 skill 或 plugin 設定。

## 授權

本專案程式碼以 **MIT** 授權釋出（見 [LICENSE](LICENSE)）。
使用的第三方套件全部為 permissive 授權（MIT／Apache-2.0／BSD），**無 AGPL、無 Sustainable Use License**；
逐套件清單與授權判定見 `docs/LICENSES.md`。

> 本專案只提供「輔助判讀」，**不構成投資建議，也不做任何自動下單**；
> 策略訊號與回測績效僅供研究參考，回測為毛額（未計手續費與滑價）。

## 已知限制

- **上櫃日線走 yfinance `.TWO`**：`mis.tpex.org.tw` 的參數化端點已失效，但
  `mis.twse.com.tw` 仍接受 `ex_ch=otc_XXXX.tw`，所以上櫃股票與 ETF（如 6488 環球晶）
  **有盤中即時報價**；日線因為 TWSE `STOCK_DAY` 不涵蓋上櫃，改抓 yfinance `.TWO`
  的每日收盤並把成交量由股換算成張，非盤中逐筆。
- **搜尋目錄即時補抓**：從完整目錄（台股、美股、加密貨幣、黃金）選到預設自選清單以外的標的時，
  本機／容器版後端與 AI 代理會即時補抓報價與日線（可能需要數秒），台股並暫時納入 MIS 輪詢；
  靜態 GitHub Pages 版可用 `catalog.json` 搜尋完整目錄，但沒有後端可補抓，只有快照內收錄的標的
  有完整走勢與策略分析。
- **TWSE 憑證**：本機 Python/OpenSSL 對 TWSE 憑證鏈報
  `Missing Subject Key Identifier`。`net.py` 保留一般 CA 驗證，只關閉
  `VERIFY_X509_STRICT`，不做完全略過驗證。
- **TWSE 日線有節流**：短時間併發請求會被回 308（重新導向）。日線抓取已改為
  全域序列化 ＋ 每次間隔 1.1 秒 ＋ 遇 308 冷卻 4 秒，因此開機回填上市 56 檔 × 4 個月
  約需數分鐘（上櫃走 yfinance `.TWO`），期間各檔的 K 線會陸續出現。
- **台股盤後**資料源只提供「當日」快照，盤中才有 3–5 秒延遲的即時價。
- **美股是非即時資料**：yfinance 只提供每日收盤，介面一律標示延遲；FinMind 備援需要
  token（免 token 會回 400），因此未設定 token 時備援不可用，會回明確錯誤。
- **GDELT 限流**：官方規定每 5 秒 1 次，超過會回 429；provider 內有間隔與退避重試，
  但短時間大量請求仍可能被暫時拒絕，此時事件地圖維持上一輪資料並標示資料時間。
- **GDELT GEO 2.0 API 已 404**（實測 2026-12-13，官方文件網址也失效），事件地圖改用
  DOC 2.0 artlist 的 `sourcecountry` 對應 Natural Earth 國家中心點，因此座標是**國家級**而非事件點。
- **不做 X（Twitter）貼文**（需認證），改以 Stocktwits API v2 提供美股社群情緒。
- **靜態版 AI 沒有後端工具**：GitHub Pages 版沒有 `/api/agent/*`，由瀏覽器直連免費
  雲端端點，行情／訊號／新聞只能讀每 15 分鐘的快照；需要即時查詢、回測、基本面與
  事件工具時請用本機／容器版。
- **免費 AI 端點有限流與變動風險**：Kilo Auto Free、LLM7.io、OVHcloud 匿名端點與
  各供應商的免費額度可能限流、排隊、調整或關閉；LLM7 免金鑰額度依 IP 計算，超額會
  回 429 並冷卻。代理會自動換下一個候選，全部失敗時退回內建知識模式（仍可回答
  專案知識與快取行情），不會假裝已連上模型。本機 Qoder、OmniRoute、g4f、LM Studio、
  Ollama 仍需自行啟動。靜態版自訂端點需允許瀏覽器 CORS；金鑰只存該瀏覽器
  `localStorage`，不建議在共用裝置填寫自己的付費 Key。
- 沒有外匯、推播通知；財報目前提供台股月營收與季報關鍵指標（美股尚未接入），
  且月營收歷史僅從本機排程開始累積，不會回填多年歷史。

## 設定

改 `backend/config/symbols.json` 即可增減預設追蹤／快照用的自選清單（`twse` / `us` / `crypto` / `gold` 四段）：台股 100 檔、美股 118 檔（以 NASDAQ-100 成分股為主並保留熱門個股與 ETF）、加密貨幣 70 檔（Binance 主要 USDT 交易對）、黃金 8 檔（PAXG／XAUT 現貨代理、COMEX 期貨 GCF／MGC、黃金 ETF GLD／IAU／SGOL／GLDM）。
完整市場目錄另存於 `backend/config/{tw,us,crypto}_catalog.json`（排程更新），搜尋選到清單以外的標的時即時補抓；
改完自選清單後重啟後端，啟動時會自動補抓缺少的歷史 K 線。
