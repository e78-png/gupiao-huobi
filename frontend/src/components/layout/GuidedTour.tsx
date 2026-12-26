import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowLeftIcon, ArrowRightIcon } from "@radix-ui/react-icons";

import type { AppTab } from "./TabBar";
import { cn } from "../../lib/utils";

export type TourStep = {
  id: string;
  /** 這一步在哪個分頁；與目前分頁不同時會自動切換 */
  tab?: AppTab;
  /** 要打光特寫的元素（對應 data-tour）；省略＝置中說明卡 */
  target?: string;
  title: string;
  body: string;
  bullets?: string[];
  tip?: string;
};

export const TOUR_STEPS: TourStep[] = [
  {
    id: "intro",
    title: "歡迎使用股鰾貨幣：3 分鐘手把手導覽",
    body: "接下來會一步一步帶你走過整個系統。每一步會用黑色遮罩壓暗其他區域、把要看的重點打光特寫，看完按「下一步」就會自動切到對應分頁並捲到那個區塊。",
    bullets: [
      "全程只是瀏覽畫面，不會下任何真實委託；專案本身也不做自動下單。",
      "可以隨時按「上一步」回頭、按 Esc 或「略過導覽」離開；之後在「教學」分頁可再重播。",
      "所有內容都是輔助判讀，非投資建議。",
    ],
    tip: "桌機用 ←／→ 也能切換上一個／下一個步驟。",
  },
  {
    id: "tabbar",
    tab: "overview",
    target: "tab-overview",
    title: "第一站：分頁列（一次只看一頁）",
    body: "所有功能收斂在 11 個分頁裡，桌機固定在上方、手機固定成底部導覽列，同一時間只顯示一頁，版面不會被塞爆。",
    bullets: [
      "桌機：總覽／行情／策略／模擬交易／新聞／閱讀／事件／總經／世界／資金流／教學。",
      "鍵盤 1～9、0 切換前 10 個分頁；M 直接到模擬交易、T 到教學，? 看完整快捷鍵。",
      "「閱讀」分頁上的小徽章是目前稍後閱讀的收藏數量。",
    ],
    tip: "手機版 11 個分頁會自動把「模擬交易」縮成「模擬」以放得下。",
  },
  {
    id: "overview",
    tab: "overview",
    target: "overview-root",
    title: "總覽：四個市場一眼掃過",
    body: "首頁用熱力卡片同時呈現台股、美股、黃金與加密貨幣的漲跌與成交概況，適合每天打開先掌握全局。",
    bullets: [
      "上方有市場區域切換列（可收合），以及依預設順序或漲跌幅排序。",
      "每張卡顯示最新價、漲跌幅與迷你走勢，顏色代表漲跌；延遲或非即時資料會另外標示。",
      "點任何一張卡，會直接跳到「行情」分頁並選好該標的，接著看 K 線與分析。",
    ],
  },
  {
    id: "quote-watchlist",
    tab: "quote",
    target: "quote-watchlist",
    title: "行情：先從左邊的清單選市場與標的",
    body: "行情頁是看盤工作站：左欄是市場切換＋標的清單，中間是報價與主圖，右欄是分析與新聞快訊。",
    bullets: [
      "左欄上方可切台股／美股／加密貨幣／黃金，下面是可自訂群組的標的清單；J／K（或 ↑↓）可前後切換標的。",
      "清單可開關：桌機上方有「標的清單」收合按鈕，收合後主圖會自動放大。",
      "手機沒有左欄：改成上方的市場選單＋標的按鈕，點開是底部滑出清單。",
    ],
    tip: "如果左欄被收合了，這一步會改顯示說明卡；可先到行情頁上方把「標的清單」打開。",
  },
  {
    id: "quote-quote",
    tab: "quote",
    target: "quote-quote",
    title: "報價卡：價格、漲跌與成交明細",
    body: "選好標的後，最上方這張卡就是即時報價摘要，桌面與手機各有一份（內容相同，手機版精簡一行）。",
    bullets: [
      "顯示最新價、漲跌與漲跌幅、開高低收、成交量與均量；顏色跟隨市場慣例（台股紅漲綠跌）。",
      "台股會附五檔買賣掛單（最佳買賣價與各檔量），委託明細也可展開。",
      "標示報價時間、來源與是否延遲；美股為延遲資料，不宜當作即時成交依據。",
    ],
  },
  {
    id: "quote-chart",
    tab: "quote",
    target: "quote-chart",
    title: "主圖：K 線、週期與即時推進",
    body: "中間最大的區塊是走勢圖。切換標的或週期後，最後一根 K 線會跟著最新報價即時更新，十字游標可讀出每一根的數值。",
    bullets: [
      "圖上方可切週期（分鐘線、日線、週線等，依市場提供的選項）、開關「量」副圖與「游標」讀數。",
      "最右邊的「指標」按鈕可展開或收合指標控制列（I 鍵同效）。",
      "有勾選策略時，圖上會疊加支撐壓力、進出場與買賣標記，下方也會列出圖上已套用的策略數。",
      "手機可用「指標」按鈕展開控制列，首屏保留給圖表。",
    ],
  },
  {
    id: "quote-controls",
    tab: "quote",
    target: "quote-controls",
    title: "指標控制列：自訂你要看的東西",
    body: "指標控制列讓你不用改程式就能調整圖表與技術指標，設定會自動記住（localStorage＋後端 SQLite）。",
    bullets: [
      "可切換圖表類型、網格、成交量副圖與均線週期（MA）。",
      "可勾選要顯示的技術指標（例如 RSI、KD、MACD、布林通道等），並調整各自參數（如 RSI 週期與超買超賣門檻）。",
      "細節數值可展開成表格對照最近幾根 K 線；想回到乾淨畫面就全部收合。",
    ],
    tip: "手機上這個區塊預設收合，需先按圖表上方的「指標」才會出現。",
  },
  {
    id: "quote-analysis",
    tab: "quote",
    target: "quote-analysis",
    title: "右欄：技術分析與新聞快訊",
    body: "主圖右邊是分析面板與該市場的新聞快訊，看圖的同時就能對照指標評分與近期消息，不用一直切頁。",
    bullets: [
      "分析面板針對目前標的與週期整理技術面訊號與說明；A 鍵可收合或展開。",
      "新聞快訊列出與市場相關的最新標題與來源，點開可看站內摘要並加入「稍後閱讀」。",
      "桌機上方可收合右欄（「分析與新聞」按鈕），讓圖表佔滿寬度；手機的報價明細與新聞會排在圖表下方。",
    ],
  },
  {
    id: "strategy-screener",
    tab: "strategy",
    target: "strategy-screener",
    title: "策略分頁①：機會雷達",
    body: "「策略」分頁把選股、配置、策略管理與回測放在一起。最上面的機會雷達會掃描清單，挑出當下值得留意的標的。",
    bullets: [
      "卡上會列出符合條件的機會與原因，點標的可以直接跳到行情頁看圖。",
      "它是依規則與資料計算的「候選清單」，不是叫你買進；仍要自己判斷。",
    ],
  },
  {
    id: "strategy-portfolio",
    tab: "strategy",
    target: "strategy-portfolio",
    title: "策略分頁②：跨市場配置",
    body: "跨市場配置會依市場動能與風險把資金分配到台股、美股、加密貨幣與黃金等不同資產，並說明目前權重與調整原因。",
    bullets: [
      "適合用來檢查自己的資產是否過度集中在單一市場，或作為再平衡的參考。",
      "配置權重是模型輸出，不含你的個人稅務、負債與風險承受度。",
    ],
  },
  {
    id: "strategy-list",
    tab: "strategy",
    target: "strategy-list",
    title: "策略分頁③：投資策略清單",
    body: "這裡列出所有內建策略：趨勢、均值回歸、動能、風險指標、配置與價值殖利率等，每個都有白話原理、進場與出場規則。",
    bullets: [
      "切換策略開關即可把該策略的標註套用到行情主圖；「全部開啟／全部關閉」可一次處理。",
      "每個策略都有「開始教學」：會在右側打開教學抽屜，用 8 個段落＋示範 K 線帶你看懂它是怎麼運作的。",
      "策略列表下方可展開細節（風險、不適用情況、無效條件），避免只看訊號卻不懂前提。",
    ],
  },
  {
    id: "strategy-backtest",
    tab: "strategy",
    target: "strategy-backtest",
    title: "策略分頁④：回測與參數測試",
    body: "回測面板會用歷史 K 線模擬策略的進出場，算出報酬、勝率、最大回撤與交易明細，讓你比較不同參數而不是憑感覺。",
    bullets: [
      "可選策略與參數（例如均線週期），也能設定手續費率、稅率與滑價等交易成本。",
      "重點看風險指標（最大回撤、交易次數、勝率）與成本前後的差異，不要只看總報酬。",
      "回測是歷史模擬，過去的表現不代表未來；短樣本或過度最佳化的參數尤其容易失真。",
    ],
  },
  {
    id: "paper-intro",
    tab: "paper",
    target: "paper-root",
    title: "虛擬交易：完全模擬真實下單，但不碰真錢",
    body: "「模擬交易」是獨立的紙上交易帳戶：用真實的最新報價成交、自己決定買多少，還能標記策略，順便測試策略到底賺不賺錢。",
    bullets: [
      "預設初始資金：台幣 1,000,000 元、美元 30,000 元；台幣／美元分兩個現金桶，跨幣別權益用 FRED 的 USD/TWD 匯率折算。",
      "支援台股、美股、加密貨幣與黃金，市價單與限價單、買進與賣出、掛單與取消都有。",
      "這是模擬帳戶，不連任何券商；所有委託只寫進本機資料庫（靜態版存在瀏覽器），不會送到交易所。",
    ],
  },
  {
    id: "paper-summary",
    tab: "paper",
    target: "paper-summary",
    title: "帳戶總覽：權益、現金與損益一眼看懂",
    body: "最上方五個數字就是你的模擬帳戶體檢表，會隨持倉標的的最新報價跳動（每 15 秒自動重抓，也可按重新整理）。",
    bullets: [
      "總權益（折台幣）＝台幣現金＋台幣持倉市值＋（美元現金＋美元持倉市值）× 匯率；缺匯率時只列原幣、不合併。",
      "累計報酬是相對初始資金，已含手續費與稅費；未實現損益是手上還抱著股票的浮動損益，已實現損益是賣出後落袋的損益。",
      "可用現金會扣掉「限價買單」保留的金額；手續費與稅費也分幣別列出。",
      "「重設帳戶」可重新設定初始台幣／美元資金，會清空所有委託與持倉，適合開始一輪新的策略測試。",
    ],
  },
  {
    id: "paper-ticket",
    tab: "paper",
    target: "paper-ticket",
    title: "下單面板：選標的、方向、類型和數量",
    body: "左側下單面板比照券商下單流程：標的、買賣、市價或限價、數量都要自己決定，送出前會先幫你估成交金額與費用。",
    bullets: [
      "標的：依市場分組，顯示名稱、代號與目前報價；下方會列可買現金。",
      "買進／賣出＋市價單／限價單：市價以當下買一／賣一或最新價成交；限價單達價才成交，未達價會掛在「掛單中」並保留資金或庫存。",
      "數量可自己輸入，也有常用快捷：台股＝零股 100、1 張 1,000、5 張、10 張；美股＝1／5／10／100 股；加密與黃金可填小數。也可按「最大可買／全部賣出」。",
      "送出前會顯示預估成交金額、手續費、稅費與總支出／淨收入；送出後立即寫入委託紀錄與持倉。",
    ],
  },
  {
    id: "paper-signal",
    tab: "paper",
    target: "paper-strategy-select",
    title: "用策略訊號下單：順便驗證策略",
    body: "在「策略標記」選一個策略，面板會抓取這個標的目前的日線策略訊號，讓你用同一套規則在模擬帳戶裡進出場。",
    bullets: [
      "會顯示目前是「多方／持有中」（策略持倉）或「空手／出場」，以及訊號原因；尚未支援或資料不足的策略會標示「訊號尚未提供」。",
      "按「依訊號：買進」或「依訊號：賣出平倉」只會幫你帶入方向與建議數量，不會自動送出，仍要自己確認數量與價格。",
      "不標策略就是手動下單；同一標的可同時用不同策略各自持有，分開統計績效，互不混淆。",
    ],
  },
  {
    id: "paper-positions",
    tab: "paper",
    target: "paper-positions",
    title: "持倉：均價、現價、浮動與已實現損益",
    body: "每筆買進會依「標的＋策略」建立持倉，買進手續費計入均價成本；賣出時才認列已實現損益。",
    bullets: [
      "均價＝(舊均價 × 舊數量＋這次總成本) ÷ 新數量；持倉列的現價與市值跟著最新報價更新（延遲資料會標示）。",
      "未實現損益＝(現價 − 均價) × 數量；已實現損益＝(賣價 − 均價) × 數量 − 賣出手續費與稅費。",
      "按「市價平倉」會用市價單把該筆持倉全部賣出（模擬），成交後現金與損益立刻更新。",
      "抓不到報價的持倉會列在提示文字中，市值與浮動損益顯示「尚未提供」，不會硬算。",
    ],
  },
  {
    id: "paper-pending",
    tab: "paper",
    target: "paper-pending",
    title: "掛單中：限價單等待達價",
    body: "限價單如果送出當下就達價，會直接成交；還沒達價就進入「掛單中」，由背景排程每 10 秒檢查一次。",
    bullets: [
      "買單在最新賣價 ≤ 限價時成交；賣單在最新買價 ≥ 限價時成交（沒有買賣價時用最新價）。",
      "掛單期間買單會保留相對應的現金、賣單會保留庫存，避免重複下單超買或超賣。",
      "不想等可以按「取消」，取消後保留的資金／庫存立即釋放；背景撮合若發現資金或庫存不足，會標記為未成交並寫明原因。",
    ],
  },
  {
    id: "paper-strategy-stats",
    tab: "paper",
    target: "paper-strategy",
    title: "策略測試績效：哪個策略真的賺錢？",
    body: "所有標記策略的委託都會自動彙整到這張表，讓你比較不同策略在同一段模擬期間的表現；沒有標策略的委託會歸在「手動下單」。",
    bullets: [
      "列出成交筆數（買／賣）、掛單數、目前持倉數、已實現與未實現損益，以及累計手續費＋稅費。",
      "合計欄會用 USD/TWD 匯率把美元損益折算成台幣；缺匯率時顯示「缺匯率」而不是給錯數字。",
      "記得同時看費用：交易太頻繁時，手續費與稅費很容易吃掉策略的帳面獲利。",
    ],
  },
  {
    id: "paper-history",
    tab: "paper",
    target: "paper-orders",
    title: "委託紀錄：每一筆都有跡可循",
    body: "下方列表保留所有已完成的委託（最新在前），包含時間、標的、方向、市價／限價、數量、成交價、金額、手續費、稅費、已實現損益、策略標記與狀態。",
    bullets: [
      "狀態分為已成交、掛單中、已取消、未成交；備註欄會說明是市價成交、限價達價成交、使用者取消或撮合失敗原因。",
      "每筆成交都記錄當下的報價時間、來源與是否延遲，方便回頭檢查成交價格是否合理。",
      "紀錄上限保留最新 120 筆，靜態版存在瀏覽器 localStorage、本機版存在 SQLite。",
    ],
  },
  {
    id: "paper-rules",
    tab: "paper",
    target: "paper-rules",
    title: "交易規則與模擬方式：費率怎麼算",
    body: "展開這個區塊可以看到各市場的費率、模擬方法與免責聲明；下單前的預估就是用同一套規則計算。",
    bullets: [
      "台股：手續費 0.1425%（最低 20 元），賣出證交稅 0.3%；美股：賣出收 SEC 規費與 TAF 交易費；加密與黃金：0.1% 手續費。",
      "模擬方法：以最新買一／賣一或最新價整筆成交，不模擬部分成交、滑價、漲跌停鎖死或融資融券；委託以整筆為單位。",
      "虛擬交易只用來學習與測試策略，不接任何券商、不產生真實委託，也不是投資建議。",
    ],
  },
  {
    id: "news",
    tab: "news",
    target: "news-board",
    title: "新聞：看板式瀏覽，站內就能讀重點",
    body: "新聞分頁把台股與美股新聞整理成看板，依來源與時間排列；點標題會打開站內詳情（摘要、來源、時間、AI 觀點與關聯標的），不用一直跳出去看原文。",
    bullets: [
      "新聞只保存標題、摘要、來源、發布時間與連結，不轉載全文；詳細內容仍以原始媒體為準。",
      "站內詳情可加入「稍後閱讀」，之後統一在「閱讀」分頁查看；點關聯標的或代號可跳到行情頁。",
      "美股市場右側還會出現「社群情緒」面板，彙整看多／看空／中性比例與討論熱度（需該來源可用）。",
    ],
  },
  {
    id: "reading",
    tab: "reading",
    target: "reading-root",
    title: "閱讀：每日日報＋稍後閱讀",
    body: "「閱讀」分頁左邊是由 SQL 彙整近 24 小時資料、再交給 Agent（或規則）寫成的每日日報；右邊是你收集的稍後閱讀清單。",
    bullets: [
      "日報可切日期，後端排程每天 07:00 後自動產生；也可以按「立即產生日報」手動產生，免費模型可能需要數秒到一分鐘，失敗會退回規則彙整。",
      "日報內容包含市場重點、事件與新聞摘要，並標示是 Agent 日報還是規則日報。",
      "稍後閱讀可集中查看、移除或跳轉關聯標的，數量會顯示在分頁列的小徽章上。",
    ],
  },
  {
    id: "events-summary",
    tab: "events",
    target: "events-summary",
    title: "事件：先看世界局勢摘要",
    body: "事件分頁上半部把近期國際事件做成摘要：國家分布、時間分布長條圖與關鍵詞，幫你快速掌握事件集中在哪裡、何時發生。",
    bullets: [
      "摘要會隨下方選擇的事件類別（例如經濟、地緣政治等）一起切換。",
      "事件資料由排程定期更新，數字是依當時抓到的事件彙整，不是即時新聞流。",
    ],
  },
  {
    id: "events-map",
    tab: "events",
    target: "events-map",
    title: "事件：全球事件地圖",
    body: "下半部是世界地圖與最新事件清單，事件依類別標記在地圖上，點事件或清單項目可看站內詳情並加入稍後閱讀。",
    bullets: [
      "上方有一排事件類別可切換，切換後地圖與上半部摘要同步更新。",
      "地圖點位只代表事件大致所在地，細節與影響仍要回到事件內容判斷。",
    ],
  },
  {
    id: "macro",
    tab: "macro",
    target: "macro-root",
    title: "總經：美國總體經濟與市場指標",
    body: "總經分頁集中美國與全球關鍵總經數據：公債殖利率曲線與各天期殖利率、就業相關數據、通膨與油價等，並附資料日期、來源與說明。",
    bullets: [
      "指標卡會標示更新時間與來源（例如 FRED）；缺資料時顯示「尚未提供」而不是填假數字。",
      "殖利率曲線把 1M 到 30Y 各天期畫在一起，可看倒掛與斜率變化；油價會標示 Brent 與 WTI 價差。",
      "這些是總體背景資訊，市場價格仍由供需與預期決定，不能直接當成買賣時機。",
    ],
  },
  {
    id: "sec-filings",
    tab: "macro",
    target: "macro-filings",
    title: "總經分頁下方：美股 SEC 申報（EDGAR）",
    body: "SEC 申報面板整理了美股公司的近期申報文件（例如 10-K、10-Q、8-K 等），方便追蹤基本面重大公告。",
    bullets: [
      "每筆會附公司、表單類型、申報日與原始連結，點擊可到 SEC EDGAR 查看原文。",
      "申報文件是原始法定揭露，需要自行閱讀判讀；系統只協助整理與提示。",
    ],
  },
  {
    id: "world",
    tab: "world",
    target: "world-notes",
    title: "世界：便條紙式世界新聞牆",
    body: "世界分頁把國際新聞做成便條紙牆，每張便條是一個事件／新聞重點，方便用視覺化方式掃讀世界各地正在發生的事。",
    bullets: [
      "點便條可展開站內詳情，查看摘要與關聯標的，也可以加入稍後閱讀。",
      "便條顏色與位置只是視覺區分，不帶漲跌或投資評等含義。",
    ],
  },
  {
    id: "flow-global",
    tab: "flow",
    target: "flow-global",
    title: "資金流：全球資金流",
    body: "資金流分頁追蹤跨市場的資金環境，例如美元／台幣匯率及其他全球資金流序列，用來判斷資金是偏向風險資產還是避險。",
    bullets: [
      "序列資料來自既有來源（如 FRED），圖上會標示期間與資料時間。",
      "匯率序列同時也是模擬交易折算美元資產的依據，缺資料時模擬帳戶不會硬折算。",
    ],
  },
  {
    id: "flow-tw",
    tab: "flow",
    target: "flow-tw",
    title: "資金流：台股資金流",
    body: "下半部是台股資金流，整理集中市場的成交與法人買賣等資金動向，可點標的切到行情頁。",
    bullets: [
      "資料依交易日更新，會標示交易日；盤中或非交易日可能尚未提供當日資料。",
      "和外資買賣超等數據搭配看，可以判斷籌碼是集中還是分散，但不等於隔天漲跌。",
    ],
  },
  {
    id: "agent",
    tab: "flow",
    target: "top-agent",
    title: "AI 諮詢：隨時問這個系統怎麼用",
    body: "右上角「諮詢」會打開 AI 諮詢面板（快捷鍵 C），會根據專案內建的知識庫與 FAQ 回答問題，並顯示來源標籤，減少模型亂答。",
    bullets: [
      "本機版預設可使用免費 API 節點；也可在設定裡填自己的 API 金鑰或切換模型廠商。金鑰只存在本機 SQLite 或瀏覽器 localStorage，不會寫進專案檔。",
      "回答會標示資料來源；AI 回覆同樣不構成投資建議，重要数字仍要回到原始資料核對。",
    ],
  },
  {
    id: "topbar",
    tab: "flow",
    target: "top-settings",
    title: "頁首與設定：外觀、面板與資料來源",
    body: "頁首顯示連線狀態與時鐘；右側的「設定」可以調整主題、動效、密度、圖表預設、面板開合、自訂群組與外部 API 設定。",
    bullets: [
      "設定會同時寫入 localStorage 與後端 SQLite（本機模式），下次打開仍保留；靜態版只存瀏覽器。",
      "右側的 ? 按鈕（或 ? 鍵）可叫出完整快捷鍵說明；M 到模擬交易、T 到教學、S 開設定、C 開 AI 諮詢。",
      "頁尾會顯示版本檢查、後端健康狀態與各市場資料狀態，資料來源掛掉時這裡看得出來。",
    ],
  },
  {
    id: "tutorial",
    tab: "tutorial",
    target: "tutorial-guided",
    title: "教學分頁：隨時重播導覽或深入學策略",
    body: "「教學」分頁最上方就是這個手把手導覽的入口，想複習任何一步按「重新播放導覽」即可；下面是各策略的深入教學。",
    bullets: [
      "策略教學會打開右側抽屜，用 8 個段落解析：是什麼、圖上怎麼看、進場、出場、優點、缺點、風險、何時失效，並附示範走勢圖與名詞小辭典。",
      "教學抽屜支援鍵盤左右切換段落、Esc 關閉，不會改動你主畫面的圖表設定。",
      "搭配「策略」分頁回測與「模擬交易」實際下單，形成完整的學習→驗證流程。",
    ],
  },
  {
    id: "tutorial-list",
    tab: "tutorial",
    target: "tutorial-strategy-list",
    title: "策略清單：挑一個開始教學",
    body: "每個策略都有一句白話說明與「開始教學」按鈕；建議先挑一個你最有興趣的策略走完教學，再到模擬交易標記同一個策略測試。",
    bullets: [
      "策略教學內容是規則與歷史邏輯說明，不是報明牌。",
      "看完教學後，可以到「策略」分頁打開它的圖上標註，或到「模擬交易」選策略標記依訊號下單。",
    ],
  },
  {
    id: "finish",
    title: "導覽完成：建議的每日使用流程",
    body: "你已經看完整個系統。之後可以照這個順序使用：先掃總覽，再到行情看 K 線與分析，接著用策略雷達與回測找想法，最後到模擬交易驗證策略，晚上看新聞與日報、有問題就問 AI 諮詢。",
    bullets: [
      "任何時候在「教學」分頁按「重新播放導覽」就能再看一次，按 ? 可查快捷鍵。",
      "再次提醒：本專案所有內容僅供輔助判讀，非投資建議；模擬交易不連券商、本專案也不做自動下單。",
    ],
    tip: "按「完成」關閉導覽，開始使用。",
  },
];

type Box = { top: number; left: number; width: number; height: number; right: number; bottom: number };

type Props = {
  open: boolean;
  onClose: () => void;
  tab: AppTab;
  onTabChange: (tab: AppTab) => void;
};

function findVisibleTarget(key: string): HTMLElement | null {
  const nodes = Array.from(document.querySelectorAll<HTMLElement>(`[data-tour="${key}"]`));
  for (const node of nodes) {
    const rect = node.getBoundingClientRect();
    if (rect.width > 2 && rect.height > 2 && node.offsetParent !== null) return node;
  }
  // fixed 定位的元素（例如底部導覽列）offsetParent 可能是 null，改用尺寸判斷
  for (const node of nodes) {
    const rect = node.getBoundingClientRect();
    if (rect.width > 2 && rect.height > 2) return node;
  }
  return null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * 手把手導覽：每一步把目標元件打光特寫、其餘壓上黑色遮罩，並用浮動說明卡帶「上一步／下一步」。
 * 步驟可指定分頁，會自動切換；目標找不到（例如面板被收合或手機隱藏）時退回置中說明卡。
 */
export function GuidedTour({ open, onClose, tab, onTabChange }: Props) {
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<Box | null>(null);
  const [hasTarget, setHasTarget] = useState(false);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window === "undefined" ? 1280 : window.innerWidth,
    h: typeof window === "undefined" ? 800 : window.innerHeight,
  }));
  const [tipSize, setTipSize] = useState({ w: 380, h: 220 });
  const tipRef = useRef<HTMLDivElement | null>(null);
  const targetRef = useRef<HTMLElement | null>(null);

  const step = TOUR_STEPS[index] ?? TOUR_STEPS[0];
  const total = TOUR_STEPS.length;
  const isLast = index >= total - 1;

  useEffect(() => {
    if (open) {
      setIndex(0);
      setRect(null);
      setHasTarget(false);
      targetRef.current = null;
    }
  }, [open]);

  const goNext = useCallback(() => {
    setIndex((current) => {
      if (current >= TOUR_STEPS.length - 1) {
        onClose();
        return current;
      }
      return current + 1;
    });
  }, [onClose]);

  const goPrev = useCallback(() => {
    setIndex((current) => Math.max(0, current - 1));
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        goNext();
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        goPrev();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, goNext, goPrev]);

  // 選到新步驟：必要時先切分頁，再等畫面渲染後找目標、捲進視野
  useEffect(() => {
    if (!open) return;
    setRect(null);
    setHasTarget(false);
    targetRef.current = null;
    if (step.tab && tab !== step.tab) {
      onTabChange(step.tab);
      return;
    }
    if (!step.target) return;

    let cancelled = false;
    let timer = 0;
    let tries = 0;

    const measure = () => {
      const el = targetRef.current;
      if (!el || cancelled) return;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      const pad = 8;
      const top = clamp(r.top - pad, 0, window.innerHeight - 8);
      const left = clamp(r.left - pad, 0, window.innerWidth - 8);
      const right = clamp(r.right + pad, left + 4, window.innerWidth);
      const bottom = clamp(r.bottom + pad, top + 4, window.innerHeight);
      setRect({ top, left, right, bottom, width: right - left, height: bottom - top });
      setHasTarget(true);
    };

    const tryLocate = () => {
      if (cancelled) return;
      if (!step.target) return;
      const el = findVisibleTarget(step.target);
      if (el) {
        targetRef.current = el;
        measure();
        el.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
        window.setTimeout(() => {
          if (!cancelled) measure();
        }, 360);
        return;
      }
      tries += 1;
      if (tries < 18) {
        timer = window.setTimeout(tryLocate, 90);
      } else {
        setHasTarget(false);
        setRect(null);
      }
    };

    tryLocate();

    const poll = window.setInterval(() => {
      if (targetRef.current && !cancelled) measure();
    }, 320);

    const onResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
      measure();
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", measure, true);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.clearInterval(poll);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, index, tab, step.tab, step.target, onTabChange]);

  // 工具提示尺寸（換步驟、視窗縮放時重新量）
  useEffect(() => {
    if (!open) return;
    const measureTip = () => {
      const el = tipRef.current;
      if (!el) return;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      if (w > 0 && h > 0) {
        setTipSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      }
    };
    const raf = window.requestAnimationFrame(measureTip);
    const timer = window.setTimeout(measureTip, 140);
    window.addEventListener("resize", measureTip);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      window.removeEventListener("resize", measureTip);
    };
  }, [open, index, hasTarget]);

  const isMobile = viewport.w < 768;

  const tipStyle = useMemo<CSSProperties>(() => {
    const gap = 16;
    const margin = 12;
    const tw = Math.min(400, viewport.w - margin * 2);
    const th = tipSize.h;
    if (isMobile) {
      const nearBottom = rect ? rect.bottom > viewport.h * 0.55 : false;
      return nearBottom
        ? { left: margin, right: margin, top: margin, maxHeight: "44vh" }
        : { left: margin, right: margin, bottom: margin, maxHeight: "44vh" };
    }
    if (!rect) {
      return {
        left: clamp((viewport.w - tw) / 2, margin, viewport.w - tw - margin),
        top: clamp((viewport.h - th) / 2, margin, viewport.h - th - margin),
        width: tw,
      };
    }
    const spaceRight = viewport.w - rect.right - gap - margin;
    const spaceLeft = rect.left - gap - margin;
    const spaceBelow = viewport.h - rect.bottom - gap - margin;
    const spaceAbove = rect.top - gap - margin;
    let left: number;
    let top: number;
    if (spaceRight >= 356) {
      left = rect.right + gap;
      top = rect.top;
    } else if (spaceLeft >= 356) {
      left = rect.left - gap - tw;
      top = rect.top;
    } else if (spaceBelow >= th || spaceBelow >= spaceAbove) {
      left = rect.left + rect.width / 2 - tw / 2;
      top = rect.bottom + gap;
    } else {
      left = rect.left + rect.width / 2 - tw / 2;
      top = rect.top - gap - th;
    }
    return {
      left: clamp(left, margin, viewport.w - tw - margin),
      top: clamp(top, margin, viewport.h - th - margin),
      width: tw,
    };
  }, [rect, viewport, tipSize, isMobile]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[80]" data-tour-active="true">
      {/* 黑色遮罩：有目標時挖出高光區（四塊遮罩），沒有目標時整個壓暗 */}
      {hasTarget && rect ? (
        <>
          <div
            aria-hidden
            className="fixed z-[90] bg-black/75"
            style={{ top: 0, left: 0, right: 0, height: rect.top }}
          />
          <div
            aria-hidden
            className="fixed z-[90] bg-black/75"
            style={{ top: rect.bottom, left: 0, right: 0, bottom: 0 }}
          />
          <div
            aria-hidden
            className="fixed z-[90] bg-black/75"
            style={{ top: rect.top, left: 0, width: rect.left, height: rect.height }}
          />
          <div
            aria-hidden
            className="fixed z-[90] bg-black/75"
            style={{ top: rect.top, left: rect.right, right: 0, height: rect.height }}
          />
          <div
            aria-hidden
            className="pointer-events-none fixed z-[92] rounded-[10px] border-2 border-accent shadow-[0_0_0_4px_rgba(238,240,245,0.10),0_0_32px_rgba(238,240,245,0.16)] transition-[top,left,width,height] duration-200 ease-out"
            style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }}
          />
        </>
      ) : (
        <div aria-hidden className="fixed inset-0 z-[90] bg-black/75" />
      )}

      <div
        ref={tipRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="guided-tour-title"
        data-tour-tooltip=""
        className="fixed z-[95] flex flex-col overflow-hidden rounded-panel border border-line-strong bg-ink-900 shadow-[0_18px_48px_rgba(0,0,0,0.55)]"
        style={tipStyle}
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
          <span className="mono text-label text-fg-3">
            步驟 {index + 1} / {total}
          </span>
          <div className="flex items-center gap-2">
            <span className="hidden text-label text-fg-3 sm:inline">← → 切換 · Esc 離開</span>
            <button
              type="button"
              onClick={onClose}
              className="t-fast rounded-[6px] px-2 py-0.5 text-label text-fg-3 hover:text-fg-2"
            >
              略過導覽
            </button>
          </div>
        </div>

        <div aria-hidden className="h-1 w-full bg-ink-800">
          <div
            className="h-full bg-accent transition-[width] duration-300"
            style={{ width: `${((index + 1) / total) * 100}%` }}
          />
        </div>

        <div className="scroll-area flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 py-3.5 sm:px-5">
          <h2 id="guided-tour-title" className="text-title font-bold leading-snug text-fg">
            {step.title}
          </h2>
          <p className="text-body leading-relaxed text-fg-2">{step.body}</p>
          {step.bullets && step.bullets.length > 0 ? (
            <ul className="flex flex-col gap-1.5">
              {step.bullets.map((line) => (
                <li key={line} className="flex gap-2 text-label leading-relaxed text-fg-2">
                  <span aria-hidden className="mt-[7px] size-1.5 shrink-0 rounded-full bg-accent" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {step.target && !hasTarget ? (
            <p className="rounded-key border border-line bg-ink-950/60 px-2.5 py-2 text-label leading-relaxed text-fg-3">
              這個區塊在目前畫面沒有顯示（可能被收合、在較小螢幕隱藏，或還在載入）。先看上面的說明，按「下一步」會自動帶到下一個重點。
            </p>
          ) : null}
          {step.tip ? (
            <p className="rounded-key bg-accent-soft px-2.5 py-2 text-label leading-relaxed text-accent">
              {step.tip}
            </p>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-line bg-ink-950/50 px-4 py-3">
          <button
            type="button"
            onClick={goPrev}
            disabled={index === 0}
            className={cn(
              "t-fast inline-flex items-center gap-1 rounded-control border border-line px-3 py-1.5 text-label font-bold text-fg-2 hover:border-line-strong disabled:opacity-40",
            )}
          >
            <ArrowLeftIcon aria-hidden className="size-3.5" />
            上一步
          </button>
          <span className="mono text-label text-fg-3">
            {index + 1}／{total}
          </span>
          <button
            type="button"
            onClick={goNext}
            className="t-fast inline-flex items-center gap-1 rounded-control border border-accent bg-accent px-3 py-1.5 text-label font-bold text-ink-950 hover:opacity-90"
          >
            {isLast ? "完成導覽" : "下一步"}
            {isLast ? null : <ArrowRightIcon aria-hidden className="size-3.5" />}
          </button>
        </div>
      </div>
    </div>
  );
}
