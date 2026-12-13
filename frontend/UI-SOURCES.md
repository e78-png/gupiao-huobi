# 前端出處與授權

本檔記錄 `frontend/` 使用的所有外部來源、授權與取得方式。
授權紅線：**只使用 MIT／Apache-2.0／BSD**；未引入 AGPL、Sustainable Use License 或 ISC 授權的套件
（例如 `lucide-react` 為 ISC，本專案不使用）。

## 1. 介面設計方法：unslop

| 項目 | 內容 |
|---|---|
| 出處 | https://github.com/heydamir/unslop |
| 說明頁 | https://awesomeclaude.ai/unslop |
| 作者 | Damir Sokolovsky（@heydamir） |
| 授權 | **CC BY 4.0** |
| 使用方式 | 只採用其檢查表與設計決策（色票、圓角、easing、CJK 字體處理），未執行任何安裝／啟用指令 |

出處同時標示於介面頁尾與 `docs/2026-12-12-unslop-介面重整.md`。

## 2. Kibo UI（已 vendored 進本 repo）

| 項目 | 內容 |
|---|---|
| 出處 | https://github.com/shadcnblocks/kibo |
| 授權 | **MIT** |
| 取得方式 | registry copy-paste 模式：自 raw.githubusercontent.com 取得原始碼後 vendored |

vendored 檔案（每個檔頭都寫明出處與本地修改）：

| 檔案 | 上游路徑 | 本地修改 |
|---|---|---|
| `src/components/kibo/ticker.tsx` | `packages/ticker/index.tsx`（commit `3d63cdb`） | import 路徑；根元素 `<button>` → `<span>`（避免巢狀可互動元素）；內建 SVG 三角改用 `@radix-ui/react-icons`；漲跌配色改成本專案語意色並補正負號；設計 token 換成本專案中性階 |
| `src/components/kibo/relative-time.tsx` | `packages/relative-time/index.tsx`（commit `3d63cdb`） | import 路徑；`locale` 可傳入（預設 zh-TW，原本寫死 en-US）；設計 token 換成本專案中性階 |

## 3. shadcn/ui（手寫進本 repo，未從 CDN 載入）

| 項目 | 內容 |
|---|---|
| 出處 | https://github.com/shadcn-/ui |
| 授權 | **MIT** |
| 檔案 | `src/components/ui/`：`card.tsx`、`badge.tsx`、`separator.tsx`、`tabs.tsx`、`avatar.tsx` |

## 4. 圖表

| 套件 | 用途 | 授權 |
|---|---|---|
| [lightweight-charts](https://github.com/tradingview/lightweight-charts) | K 線（蠟燭＋成交量＋MA）；策略疊加（`createPriceLine` 水平線、`createSeriesMarkers` 買賣／事件標記、`LineSeries` 回歸通道） | **Apache-2.0** |
| [Apache ECharts](https://github.com/apache/echarts) | 全球新聞事件地圖（scatter on geo） | **Apache-2.0** |
| [echarts-for-react](https://github.com/extend/echarts-for-react) | ECharts 的 React wrapper | **MIT** |

## 5. 世界地圖底圖

| 項目 | 內容 |
|---|---|
| 出處 | Natural Earth，https://github.com/nvkelso/natural-earth-vector |
| 原始檔 | `ne_110m_admin_0_countries.geojson`（https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_admin_0_countries.geojson） |
| 授權 | **Public domain**（Natural Earth 聲明：可自由使用、修改，無須署名；此處仍於本檔與介面註明出處） |
| 產出 | `src/data/world-110m.json`（176.71 KB，177 個國家），只保留 `name`／`ISO_A3`／`ADM0_A3`／`geometry`，座標四捨五入至小數二位 |
| 產生腳本 | `scripts/slim-world.mjs`（缺少原始檔時自動下載） |

## 6. 圖示

| 套件 | 授權 |
|---|---|
| [Radix UI](https://www.radix-ui.com/)（`@radix-ui/react-icons`、`@radix-ui/react-avatar`、`@radix-ui/react-separator`、`@radix-ui/react-slot`、`@radix-ui/react-tabs`、`@radix-ui/react-use-controllable-state`） | **MIT** |

介面不使用 emoji；所有圖示皆為 Radix Icons。

## 7. 樣式與框架

| 套件 | 用途 | 授權 |
|---|---|---|
| [Tailwind CSS v4](https://github.com/tailwindlabs/tailwindcss) | 版面與設計 token | **MIT** |
| [React](https://github.com/facebook/react) / React DOM | UI 框架 | **MIT** |
| [class-variance-authority](https://github.com/joe-bell/cva) | 元件樣式變體 | **Apache-2.0** |
| [clsx](https://github.com/lukeed/clsx) | className 合併 | **MIT** |
| [tailwind-merge](https://github.com/dcastil/tailwind-merge) | Tailwind class 合併 | **MIT** |

## 8. 開發工具（devDependencies）

| 套件 | 授權 |
|---|---|
| [Vite](https://github.com/vitejs/vite) | **MIT** |
| [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react) | **MIT** |
| [TypeScript](https://github.com/microsoft/TypeScript) | **Apache-2.0** |
| @types/react、@types/react-dom | **MIT** |

## 9. 字型

| 字型 | 授權 |
|---|---|
| Noto Sans TC、Noto Sans Mono（Google Fonts 載入） | **SIL Open Font License 1.1** |

## 10. 資料來源與授權邊界

- 前端**不抓任何新聞 RSS**，新聞由後端抓取後透過 `/api/news` 提供；前端只顯示來源名稱與原文連結。
- 本專案排除 Google News RSS 與 Yahoo Finance RSS（`finance.yahoo.com`）。
- 台股來源 `tw.stock.yahoo.com`（Yahoo 股市，繁中）與被排除的 Yahoo Finance 是不同站站，授權說明見專案 README 與 LICENSES.md。
- 介面所有會變動的數值（報價、K 線、指標、新聞、社群情緒、事件地圖、服務狀態、市場可用性與延遲說明）
  皆由後端 API 帶出，前端沒有任何寫死的示範數值。
- 投資策略與圖表疊加（2026-12-13 輪）同樣只吃後端 API：
  `/api/strategies`、`/api/signals`、`/api/overlays`、`/api/backtest`；
  端點未就緒或回錯時顯示「尚未提供」＋後端錯誤訊息，前端不補任何示範數值或預設績效。
  本輪**未新增任何 npm 套件**，授權清單不變。
