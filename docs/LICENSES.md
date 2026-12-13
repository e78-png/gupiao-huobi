# 第三方套件授權清單

本專案僅使用 permissive 授權的開源套件，**未引入 AGPL-3.0 或 Sustainable Use License
等 copyleft／非開源授權專案**。以下為實際安裝版本的授權（以安裝當下 metadata 為準，
Python 可用 `python backend/tools/list_licenses.py` 重現，Node 可用 `npm ls --depth=0` ＋
`npm view <pkg> license` 重現）。

## Python（後端，.venv，59 個 distribution）

核心服務 ＋ MCP SDK ＋ yfinance（美股）鏈，全部 permissive。

| 套件 | 版本 | 授權 |
|---|---|---|
| fastapi | 0.168.0 | MIT |
| starlette | 1.10.0 | BSD-3-Clause |
| uvicorn | 0.56.0 | BSD-3-Clause |
| httptools | 0.9.0 | MIT |
| watchfiles | 1.3.0 | MIT |
| websockets | 17.4 | BSD-3-Clause |
| python-dotenv | 1.2.4 | BSD-3-Clause |
| PyYAML | 6.0.4 | MIT |
| apscheduler | 3.11.3 | MIT |
| httpx | 0.29.0 | BSD-3-Clause |
| httpcore | 1.0.9 | BSD-3-Clause |
| h11 | 0.16.0 | MIT |
| certifi | 2026.11.20 | MPL-2.0（httpx 相依；本專案改用 Windows 系統憑證存放區，執行時未使用 certifi 的 CA bundle） |
| idna | 3.22 | BSD-3-Clause |
| anyio | 4.16.0 | MIT |
| annotated-doc | 0.0.7 | MIT |
| annotated-types | 0.8.0 | MIT |
| click | 8.5.1 | BSD-3-Clause |
| pydantic | 2.14.4 | MIT |
| pydantic-core | 2.50.5 | MIT |
| typing-inspection | 0.4.5 | MIT |
| typing-extensions | 4.16.0 | PSF-2.0 |
| tzdata | 2026.6 | Apache-2.0 |
| tzlocal | 5.4.5 | MIT |
| opentelemetry-api | 1.46.1 | Apache-2.0 |
| pip | 26.2.1 | MIT（安裝工具本身） |

### 美股鏈（`backend/requirements.txt` → `yfinance>=1.8,<2`）

| 套件 | 版本 | 授權 |
|---|---|---|
| yfinance | 1.8.0 | Apache-2.0 |
| pandas | 3.1.2 | BSD-3-Clause |
| numpy | 2.5.5 | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0（皆 permissive） |
| curl_cffi | 0.17.1 | MIT |
| requests | 2.34.2 | Apache-2.0 |
| urllib3 | 2.8.0 | MIT |
| charset-normalizer | 3.5.3 | MIT |
| beautifulsoup4 | 4.15.0 | MIT |
| soupsieve | 4.1.4 | MIT |
| lxml | 6.2.1 | BSD-3-Clause |
| platformdirs | 4.14.10 | MIT |
| protobuf | 7.37.0 | BSD-3-Clause |
| python-dateutil | 4.0.0 | BSD-3-Clause |
| pytz | 2026.6 | MIT |
| peewee | 4.5.3 | MIT（PyPI metadata 未標；上游 repo 為 MIT。yfinance 的相依，本專案未直接使用） |

### 技術指標／策略鏈（`backend/requirements.txt` → `ta>=0.11,<1`）

| 套件 | 版本 | 授權 |
|---|---|---|
| ta | 0.11.0 | MIT |
| pandas | 3.1.2 | BSD-3-Clause（本專案策略引擎與指標計算亦直接使用） |
| numpy | 2.5.5 | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0（皆 permissive；本專案策略引擎亦直接使用） |

> `ta`（bukosabino/ta）只用於計算 SMA／EMA／RSI／ATR／Bollinger／Donchian／PSAR。
> 支撐壓力 pivot、回歸通道、策略事件與回測引擎為本專案自行實作（見 `backend/app/tech.py`、
> `backend/app/engine.py`、`backend/app/backtest.py`），未併入 pandas-ta 或其他第三方策略框架。

### MCP server 額外相依（`backend/requirements-mcp.txt` → `mcp>=2.3,<3`）

| 套件 | 版本 | 授權 |
|---|---|---|
| mcp | 2.3.0 | MIT |
| mcp-types | 2.3.0 | MIT |
| httpx2 | 2.18.1 | BSD-3-Clause |
| httpcore2 | 2.18.1 | BSD-3-Clause |
| jsonschema | 4.26.0 | MIT |
| jsonschema-specifications | 2025.9.1 | MIT |
| referencing | 0.37.0 | MIT |
| rpds-py | 2026.9.1 | MIT |
| attrs | 26.1.0 | MIT |
| PyJWT | 2.15.1 | MIT |
| cryptography | 51.0.1 | Apache-2.0 OR BSD-3-Clause |
| cffi | 2.1.1 | MIT-0 |
| pycparser | 3.12 | BSD-3-Clause |
| python-multipart | 0.0.34 | Apache-2.0 |
| pywin32 | 312 | Python Software Foundation License |
| sse-starlette | 3.7.1 | BSD-3-Clause |
| truststore | 0.10.5 | MIT |

## Node（前端，npm）

| 套件 | 版本 | 授權 |
|---|---|---|
| react / react-dom | 19.3.1 | MIT |
| react-dom | 19.3.1 | MIT |
| @types/react / @types/react-dom | 19.3.3 / 19.3.0 | MIT |
| typescript | 5.9.3 | Apache-2.0 |
| vite | 7.3.8 | MIT |
| @vitejs/plugin-react | 5.2.0 | MIT |
| tailwindcss / @tailwindcss/vite | 4.3.5 | MIT |
| class-variance-authority | 0.7.1 | Apache-2.0 |
| clsx | 2.1.1 | MIT |
| tailwind-merge | 3.7.3 | MIT |
| @radix-ui/react-avatar | 1.3.4 | MIT |
| @radix-ui/react-icons | 1.3.2 | MIT |
| @radix-ui/react-separator | 1.2.3 | MIT |
| @radix-ui/react-slot | 1.5.3 | MIT |
| @radix-ui/react-tabs | 1.2.4 | MIT |
| @radix-ui/react-use-controllable-state | 1.3.3 | MIT |
| lightweight-charts | 5.4.0 | Apache-2.0 |
| echarts | 6.1.0 | Apache-2.0 |
| echarts-for-react | 3.1.0 | MIT |

無 ISC（未使用 lucide-react）、無 AGPL／SUL。

### 前端內含的第三方元件原始碼（vendored）

| 元件 | 來源 | 授權 |
|---|---|---|
| Kibo UI（`src/components/kibo/`：ticker、relative-time） | github.com/shadcnblocks/kibo | MIT（檔頭保留出處與本地修改說明） |
| shadcn/ui 風格元件（`src/components/ui/`：card、badge、separator、tabs、avatar） | 手寫自 shadcn/ui 設計模式 | MIT |

## 字型（前端）

| 字型 | 來源 | 授權 | 用途 |
|---|---|---|---|
| Noto Sans TC（400/500/700） | Google Fonts CDN（fonts.googleapis.com） | SIL Open Font License 1.1 | 介面中文字族。依 unslop 的 cjk.md，中文畫面必須使用為腳本設計且真的有載入的字族；離線時退回系統字族（Microsoft JhengHei / PingFang TC） |
| Noto Sans Mono | Google Fonts CDN | SIL Open Font License 1.1 | 等寬數字 |

OFL 1.1 允許商用、允許嵌入、允許再散布，只需保留授權聲明（見本檔與頁尾出處）。

## 資料（非套件，但同樣受散布邊界約束）

| 資料 | 來源 | 授權／條件 |
|---|---|---|
| 世界國界 GeoJSON | Natural Earth（ne_110m_admin_0_countries） | Public domain（可自由使用，須註明出處） |
| 國家中心點對照表 | 由 Natural Earth GeoJSON 計算（`backend/tools/build_countries.py`） | 同上 |
| 台股即時／日線 | mis.twse.com.tw、www.twse.com.tw | 官方公開端點 |
| 加密行情 | Binance REST／WebSocket | 公開端點 |
| 美股行情 | yfinance → Yahoo Finance | 免費非即時；個人研究用途 |
| 新聞 RSS | 鉅亨、MoneyDJ、中央社財經、Yahoo 股市、CNBC、MarketWatch、Investing.com | 各站公開 RSS；只存標題／摘要／來源／時間／連結，不存全文 |
| 社群情緒 | Stocktwits API v2 | 免 key；貼文摘要＋原站連結 |
| 全球事件 | GDELT DOC 2.0 API | 免 key；限每 5 秒 1 次 |

**排除**：Google News RSS、Yahoo Finance RSS（`finance.yahoo.com`）——授權文字與 robots.txt
禁止非個人使用。Yahoo 股市（`tw.stock.yahoo.com`）是使用者指定的台股來源，與 Yahoo Finance 不同站。
**不併入**：World Monitor、Orodruin、RSSHub 的程式碼、輸出或來源清單檔。

## 自撰程式

本專案的 Python／TypeScript 原始碼為自撰，以 **MIT** 授權釋出（見專案根目錄的 `LICENSE`）。
第三方套件與資料來源各自保留其原始授權，詳見上方各節。

## 方法出處

- 介面設計流程取用 unslop（github.com/heydamir/unslop，作者 Damir Sokolovsky／@heydamir，
  CC BY 4.0）；僅取用方法，未安裝任何插件，也未修改任何 skill 或 plugin 設定。

ISC 與 0BSD 同屬 OSI 認可的 permissive 授權。