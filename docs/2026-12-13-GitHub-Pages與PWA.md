# GitHub Pages 版與 PWA（2026-12-13）

本文件說明「把專案發佈成可以直接打開的公開網址」與「可安裝成應用程式（PWA）」的做法，
以及與本機版的差異與限制。

---

## 1. 兩個版本的差異

| | 本機版（本機後端） | GitHub Pages 版 |
|---|---|---|
| 執行方式 | `scripts\start-all.bat` → 127.0.0.1:8000 | <https://e78-png.github.io/gupiao-huobi/> |
| 資料來源 | 本機後端即時抓（排程器每 3–5 秒抓台股報價） | GitHub Actions 每 15 分鐘抓一次，寫成靜態 JSON |
| 更新頻率 | 台股盤中 3–5 秒延遲；美股每日收盤；加密 WebSocket | **排程更新（15 分鐘），不是逐筆即時**；美股仍是每日收盤 |
| 策略／圖表疊加／教學模式 | 有（含即時回測） | 有（用同一份快照算出的訊號、部位與教學） |
| CLI／MCP | 有（`python -m app.cli`、`python -m app.mcp_server`） | 沒有（那是本機服務，Pages 只提供網頁） |
| 離線 | 需要本機服務 | PWA 可安裝；行情快照不快取，離線時明確顯示「離線／資料時間」 |

**本機版的功能沒有被削弱**：後端、CLI、MCP 全部保留；Pages 版是同一份前端的另一種資料來源。

---

## 2. 排程與資料流

```
GitHub Actions（每 15 分鐘）
  └─ python -m app.snapshot --out site/data
       ├─ mis.twse.com.tw        台股即時報價
       ├─ www.twse.com.tw        台股日線（每檔回溯 6 個月）
       ├─ Binance REST           加密日線 + 24hr 報價
       ├─ yfinance               美股日線（每日收盤）
       ├─ RSS（9 來源）           新聞（只存標題／摘要／來源／時間／連結）
       ├─ Stocktwits API v2       社群情緒
       └─ GDELT DOC 2.0          全球事件
  └─ 前端靜態建置（VITE_STATIC_DATA=1）→ deploy-pages
```

workflow：`.github/workflows/pages.yml`（排程 `7,22,37,52 * * * *` ＝ 每 15 分鐘一次、
避開整點分鐘的排程尖峰 ＋ push 觸發 ＋ 手動觸發）。

### 快照 JSON

| 檔案 | 內容 |
|---|---|
| `data/meta.json` | 市場狀態、**各來源的可用狀態與原因**、資料時間、更新頻率、策略目錄、自選清單 |
| `data/symbol/<code>.json` | 單一標的：報價、K 線、指標、策略訊號、圖表疊加、回測、六步教學 |
| `data/news-tw.json` / `news-us.json` | 新聞（只存標題、摘要、來源、發布時間、原文連結） |
| `data/sentiment.json` | Stocktwits 情緒 |
| `data/events.json` | GDELT 事件（依國家分組） |

JSON 的形狀與 `/api/…` **完全一致**，所以前端的正規化層不用改；
Pages 版只是把 `fetch("/api/…")` 換成 `fetch("./data/…")`。

### 抓不到的來源怎麼處理

每個來源各自 try/except；抓不到就記在 `meta.json` 的 `sources` 裡（含原因），
**不用任何假資料頂替**，介面會在頁首條列出該來源的狀態。

實測（2026-12-13 本機）：台股即時／台股日線／Binance／yfinance／RSS（9 來源）／Stocktwits 都抓到；
**GDELT 回 429**（速率限制：每 5 秒 1 次）→ 事件地圖在快照中為空並標示原因。
Actions 環境的 IP 可能被部分來源擋掉，實際結果以每次 workflow 的
「來源狀態」輸出為準。

---

## 2.1 排程觸發：GitHub cron ＋ 本機排程器（橋接）

**GitHub 內建 cron 目前沒有真的被派發**，這是實測結果，不是設定寫錯：

| 觀察 | 結果 |
|---|---|
| `pages.yml` 的 `schedule`（`*/15 * * * *`，後改 `7,22,37,52 * * * *`） | workflow 狀態 `active`、`schedule` 區塊語法正確，但 **2.5 小時內 0 筆 `event: schedule` 執行** |
| 對照實驗：另建一個全新公開倉庫，只放 `cron: "*/5 * * * *"` 的最小 workflow | 同樣 **0 筆 `event: schedule` 執行**（推播、手動觸發都正常） |
| `gh api repos/.../actions/runs?event=schedule` | `total_count = 0` |
| GitHub 狀態頁 | 無進行中的 Actions 事故 |
| push 與 `workflow_dispatch` 觸發 | **都正常**（每次執行都成功部署） |

結論：GitHub 的排程器尚未對本帳號的這些倉庫註冊 cron（GitHub 對新倉庫／新帳號有已知的註冊延遲）。
workflow 內建的 `schedule` 會留在那裡，一旦排程器接管就會自動生效。

**在那之前的過渡做法**：Windows 排程器每 15 分鐘執行 `scripts\refresh-pages.ps1`，
由本機 `gh workflow run pages.yml` 觸發**同一個** GitHub Actions workflow——
抓快照、建置、部署仍然全部在 GitHub 的 runner 上執行，本機只負責「敲一下門」。

```powershell
# 手動跑一次
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\refresh-pages.ps1

# 排程器工作（本機）
schtasks /Query /TN gupiao-huobi-pages-refresh /FO LIST /V

# GitHub cron 生效後，刪掉本機排程器工作
schtasks /Delete /TN gupiao-huobi-pages-refresh /F
```

排程器工作每 15 分鐘跑一次，日誌寫在 `.local\pages-refresh.log`（`.local/` 不進版控）。

---

## 3. PWA

* `frontend/public/manifest.webmanifest`：名稱、顯示模式 `standalone`、主題色、192/512/maskable 圖示、
  兩個捷徑（2330、BTCUSDT）。
* `frontend/public/sw.js`：service worker，**只在 Pages 版註冊**（本機版不註冊，避免快取攔截即時資料）。
* 圖示由 `backend/tools/make_icons.py` 產生（純標準函式庫，不需 Pillow），
  語彙沿用網站 favicon：深色底 ＋ 琥珀色上升折線 ＋ 紅／綠 K 棒。

### 快取策略（刻意保守）

| 資源 | 策略 | 理由 |
|---|---|---|
| `/data/*.json`（行情快照） | **network-only，完全不進快取** | 不能拿舊行情冒充即時 |
| App shell（`/`、`index.html`） | network-first，失敗時回退到快取的殼 | 離線時仍看得到「離線／資料時間」提示 |
| hashed 靜態資源（`/assets/*`） | stale-while-revalidate | 檔名含內容雜湊，安全 |
| 跨網域（Google Fonts） | 不攔截 | |

離線時：頁首條會出現紅色的「目前離線：抓不到新的快照，畫面上的資料時間就是最後一次成功抓取的時間」，
資料本身不會被快取值取代。

### iOS「加入主畫面」

`index.html` 已帶 `apple-mobile-web-app-capable`、`apple-mobile-web-app-status-bar-style`、
`apple-touch-icon`（180×180 PNG）與 `apple-mobile-web-app-title`；
iOS Safari 分享 →「加入主畫面」即可以 standalone 模式開啟。

---

## 4. 版本更新檢查

查 `https://api.github.com/repos/e78-png/gupiao-huobi/releases/latest`，與目前版本比較。
目前版本由建置時的 `VITE_APP_VERSION` 帶入；Pages 的建置流程會用
`git describe --tags --abbrev=0` 取目前 HEAD 可到達的最近 tag，
所以發新 Release 時只要 tag 指到新的 commit，網頁版就會自動知道自己是舊版。
頁尾版本列另有「重新檢查」按鈕，隨時可以再查一次。
（測試時可用 `VITE_APP_VERSION`／`VITE_RELEASE_API` 覆寫來驗證三態。）

三種狀態分開處理：

| 狀態 | 顯示 | 實測方式 |
|---|---|---|
| 有新版 | 「有新版 vX.Y.Z（前往下載）」＋ 連結到該 Release | 以 `VITE_APP_VERSION=v0.0.1` 建置後實測 |
| 已是最新 | 「已是最新版本（v0.1.0）」 | 正式建置實測（真的打 GitHub API） |
| 查詢失敗 | 「版本檢查失敗：GitHub 回應 HTTP 404（查不到最新版本）」 | 以 `VITE_RELEASE_API` 指向不存在的倉庫實測 |

**查詢失敗時不會顯示任何「已是最新」之類的錯誤結論。**

---

## 5. 已知限制

* Pages 版是 15 分鐘的排程快照，不能當成即時報價看；介面頁首條一直寫明資料時間與更新頻率。
* 美股仍是每日收盤資料（非即時），介面照舊標示。
* 快照只涵蓋部分標的（目前台股 10 檔、美股 4 檔、加密 4 檔）；沒有的標的選了會顯示
  「尚未提供」與原因，不會顯示假資料。
* GitHub Actions 的執行環境可能被部分來源擋 IP 或限流；以每次 workflow 的「來源狀態」為準。
* CLI 與 MCP 只在本機版可用（Pages 只提供網頁）。
* 排程部署每 15 分鐘一次；若想改成其他頻率，改 `.github/workflows/pages.yml` 的 `cron` 即可。

---

## 6. 已上線驗證（2026-12-13）

公開網址：**<https://e78-png.github.io/gupiao-huobi/>**（HTTP 200）

| 項目 | 實測結果 |
|---|---|
| Pages 網址 HTTP 狀態 | 200 |
| workflow 排程 | `7,22,37,52 * * * *`（每 15 分鐘）＋ push ＋ 手動觸發 |
| 最近一次成功執行 | run `49065051935`（`workflow_dispatch`，由本機排程器觸發），conclusion `success` |
| 成功執行總數 | 12 筆（push 與手動觸發皆成功；`event: schedule` 目前 0 筆，原因見 2.1） |
| Pages 版資料時間 | `2026-12-13 12:12`（UTC 04:12:59） |
| Pages 版筆數 | 報價 14（台股 10／美股 4／加密 0）、新聞 229（台 179／美 50）、情緒 120、事件 75、標的 14 |
| 來源狀態（Actions 環境，最近一次） | twse_realtime／twse_daily／binance_quote／yfinance／news_rss（9 來源）／stocktwits／gdelt＝可用；**binance＝抓不到（HTTPStatusError）** |
| PWA | `manifest.webmanifest` 200、`sw.js` 200、四個圖示 200；service worker `activated`，scope `https://e78-png.github.io/gupiao-huobi/` |
| iOS 加入主畫面 | `apple-touch-icon` 200、`apple-mobile-web-app-capable=yes` |
| 版本檢查 | 頁尾顯示「版本 v0.1.0　已是最新版本（v0.1.0）　重新檢查」；按「重新檢查」會實際向 `api.github.com/.../releases/latest` 發一次請求（實測有攔到該請求） |
| 前端 console | 0 errors、0 warnings |
| 水平溢出 | 0（1440 寬視窗） |

**Actions 環境抓不到的來源**：目前固定抓不到的是 `binance`（Binance 公開端點回 HTTPStatusError，
GitHub runner 的 IP 被擋）；`gdelt` 會間歇性回 HTTP 429（速率限制「每 5 秒 1 次」），
所以事件數在 0～數十則之間跳動——最近一次成功抓到 75 則，早前幾次是 0 則。
所有抓不到的來源都在 `meta.json` 的 `sources` 裡標為 `unavailable` 並附原因，
介面頁首條會直接列出；**不用任何假資料頂替**。
