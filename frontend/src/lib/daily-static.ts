/**
 * 靜態版（GitHub Pages）的每日日報：沒有後端 SQLite 與 Agent，
 * 改由瀏覽器讀取既有快照 JSON（台股／美股新聞、SEC 申報）做規則彙整，
 * 並把結果留在 localStorage 供歷史切換。不呼叫任何模型端點。
 */
import { fetchData } from "./static-data";
import { loadMeta } from "./static";
import { num, signed } from "./format";
import type {
  DailyReport,
  DailyReportDigest,
  DailyReportHistoryItem,
  DailyReportMarketRow,
  DailyReportNewsRow,
  DailyReportPayload,
  DailyReportSecRow,
  DailyReportSymbolCount,
  DailyReportWorldRow,
  NewsItem,
} from "../types";

const STORE_KEY = "gupiao-daily-reports-v1";
const DISCLAIMER = "以上是資訊整理，不是投資建議；本專案不做自動下單。";

function todayTaipei(): string {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  return now.toISOString().slice(0, 10);
}

function readStore(): Record<string, DailyReport> {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return {};
    const data = JSON.parse(raw) as unknown;
    return data && typeof data === "object" ? (data as Record<string, DailyReport>) : {};
  } catch {
    return {};
  }
}

function writeStore(store: Record<string, DailyReport>): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {
    /* localStorage 不可用時只回傳本次結果，不影響瀏覽 */
  }
}

function asRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
}

function symbolCounts(rows: DailyReportNewsRow[], market: string): DailyReportSymbolCount[] {
  const map = new Map<string, DailyReportSymbolCount>();
  rows.forEach((row) => {
    (row.symbols ?? []).forEach((tag) => {
      if (!tag?.symbol) return;
      const key = `${tag.market ?? market}:${tag.symbol}`;
      const current = map.get(key);
      if (current) current.count += 1;
      else {
        map.set(key, {
          symbol: tag.symbol,
          name: tag.name || tag.symbol,
          market: tag.market || market,
          count: 1,
        });
      }
    });
  });
  return [...map.values()].sort((a, b) => b.count - a.count || a.symbol.localeCompare(b.symbol));
}

function toNewsRows(items: NewsItem[], limit: number): DailyReportNewsRow[] {
  return items.slice(0, limit).map((item) => ({
    id: item.id,
    title: item.title,
    summary: item.summary,
    source: item.source,
    published_at: typeof item.published_at === "number" ? item.published_at : Date.parse(item.published_at) || null,
    link: item.link,
    cluster_size: item.cluster_size ?? 1,
    also_sources: item.also_sources ?? [],
    symbols: (item.symbols ?? []).map((tag) => ({
      symbol: tag.symbol,
      name: tag.name,
      market: tag.market,
    })),
  }));
}

function sortNews(items: NewsItem[]): NewsItem[] {
  return items
    .slice()
    .sort(
      (a, b) =>
        (b.cluster_size ?? 1) - (a.cluster_size ?? 1) ||
        (Number(b.published_at) || Date.parse(String(b.published_at)) || 0) -
          (Number(a.published_at) || Date.parse(String(a.published_at)) || 0),
    );
}

async function loadMarketNews(market: "tw" | "us"): Promise<{
  rows: NewsItem[];
  raw: number;
  events: number;
  merged: number;
}> {
  try {
    const data = await fetchData(`/news-${market}.json`);
    const rows = asRecords(data.items) as unknown as NewsItem[];
    return {
      rows,
      raw: Number(data.raw_count ?? rows.length),
      events: rows.length,
      merged: Number(data.duplicates_merged ?? Math.max(0, Number(data.raw_count ?? rows.length) - rows.length)),
    };
  } catch {
    return { rows: [], raw: 0, events: 0, merged: 0 };
  }
}

async function loadSec(): Promise<DailyReportSecRow[]> {
  try {
    const data = await fetchData("/sec-filings.json");
    return asRecords(data.items)
      .slice(0, 8)
      .map((row) => ({
        accession: String(row.accession ?? ""),
        symbol: String(row.symbol ?? ""),
        company: typeof row.company === "string" ? row.company : null,
        form: String(row.form ?? ""),
        filing_date: String(row.filing_date ?? ""),
        description: typeof row.description === "string" ? row.description : null,
        link: typeof row.link === "string" ? row.link : null,
      }));
  } catch {
    return [];
  }
}

async function loadIndices(): Promise<DailyReportMarketRow[]> {
  try {
    const meta = await loadMeta();
    return asRecords(meta.watchlist?.index).map((row) => ({
      symbol: String(row.symbol ?? ""),
      name: String(row.name ?? row.symbol ?? ""),
      price: typeof row.price === "number" ? row.price : null,
      change_pct: typeof row.change_pct === "number" ? row.change_pct : null,
      as_of: typeof row.as_of === "string" ? row.as_of : null,
      delayed: true,
    }));
  } catch {
    return [];
  }
}

function rulesAnswer(digest: DailyReportDigest): string {
  const lines: string[] = ["## 今日重點"];
  const tw = digest.tw.slice(0, 3);
  const us = digest.us.slice(0, 3);
  if (tw.length) {
    lines.push("- 台股：" + tw.map((row) => row.title).join("；"));
  }
  if (us.length) {
    lines.push("- 美股：" + us.map((row) => row.title).join("；"));
  }
  if (!tw.length && !us.length) {
    lines.push("- 目前快照內沒有可彙整的新聞資料。");
  }

  lines.push("", "## 市場與產業");
  if (digest.indices.length) {
    lines.push(
      "- 主要指數：" +
        digest.indices
          .map(
            (row) =>
              `${row.name} ${row.change_pct === null ? "—" : signed(row.change_pct) + "%"}` +
              (row.price === null ? "" : `（${num(row.price, Math.abs(row.price) >= 1000 ? 0 : 2)}）`),
          )
          .join("；"),
    );
  } else {
    lines.push("- 靜態快照未提供指數收盤資料。");
  }
  lines.push(
    `- 新聞量：台股 ${digest.counts.tw.events} 件、美股 ${digest.counts.us.events} 件；SEC 申報 ${digest.counts.sec} 筆。`,
  );

  lines.push("", "## 值得追蹤");
  const symbols = [...digest.symbols.tw, ...digest.symbols.us].slice(0, 6);
  if (symbols.length) {
    lines.push(
      "- 新聞標的熱度：" +
        symbols.map((row) => `${row.symbol} ${row.name}（${row.count} 則）`).join("、"),
    );
  }
  if (digest.sec.length) {
    lines.push(
      "- 近期申報：" + digest.sec.slice(0, 5).map((row) => `${row.symbol} ${row.form}（${row.filing_date}）`).join("；"),
    );
  }
  if (!symbols.length && !digest.sec.length) {
    lines.push("- 目前沒有明顯集中的標的或申報事件。");
  }

  lines.push(
    "",
    "## 風險與不確定性",
    "- 靜態快照為排程產出，非逐筆即時；標題與摘要可能與行情沒有直接因果，且摘要可能不完整。",
    "- 本日報由瀏覽器規則彙整，沒有 AI 語意推論；完整日報（含 Agent 分析的每日自動版本）請在本機後端版產生。",
    "",
    DISCLAIMER,
  );
  return lines.join("\n");
}

async function buildDigest(date: string): Promise<DailyReportDigest> {
  const [twData, usData, sec, indices] = await Promise.all([
    loadMarketNews("tw"),
    loadMarketNews("us"),
    loadSec(),
    loadIndices(),
  ]);
  const twSorted = sortNews(twData.rows);
  const usSorted = sortNews(usData.rows);
  const twRows = toNewsRows(twSorted, 6);
  const usRows = toNewsRows(usSorted, 6);
  const now = Date.now();
  return {
    date,
    window_start: now - 24 * 3600 * 1000,
    window_end: now,
    window_label: "最新快照",
    generated_at: now,
    counts: {
      tw: { raw: twData.raw, events: twData.events, merged: twData.merged },
      us: { raw: usData.raw, events: usData.events, merged: usData.merged },
      world: { raw: 0, events: 0 },
      sec: sec.length,
    },
    symbols: {
      tw: symbolCounts(twRows, "twse"),
      us: symbolCounts(usRows, "us"),
    },
    tw: twRows,
    us: usRows,
    world: [] as DailyReportWorldRow[],
    world_categories: [],
    sec,
    indices,
    movers: {},
  };
}

function historyOf(store: Record<string, DailyReport>): DailyReportHistoryItem[] {
  return Object.values(store)
    .sort((a, b) => (a.report_date < b.report_date ? 1 : -1))
    .slice(0, 14)
    .map((report) => ({
      date: report.report_date,
      generated_at: report.generated_at,
      engine: report.engine,
      label: report.label,
      preview: report.answer.replace(/[#*`>\-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120),
    }));
}

function payloadOf(date: string): DailyReportPayload {
  const store = readStore();
  const report = store[date] ?? null;
  return {
    date,
    is_today: date === todayTaipei(),
    generated: report !== null,
    report,
    digest: report?.digest ?? null,
    history: historyOf(store),
  };
}

export async function staticDailyReport(date?: string): Promise<DailyReportPayload> {
  const target = date || todayTaipei();
  const store = readStore();
  if (store[target]) return payloadOf(target);
  if (target !== todayTaipei()) return payloadOf(target);
  return staticGenerateDailyReport();
}

export async function staticGenerateDailyReport(): Promise<DailyReportPayload> {
  const date = todayTaipei();
  const digest = await buildDigest(date);
  const report: DailyReport = {
    report_date: date,
    generated_at: Date.now(),
    engine: "rules",
    label: "靜態快照規則彙整",
    provider: null,
    model: null,
    answer: rulesAnswer(digest),
    sources: [{ label: "靜態快照 JSON（新聞／SEC）", kind: "data" }],
    notice:
      "靜態版（Pages）沒有後端 SQLite 與 Agent；以下由瀏覽器讀取快照 JSON 規則彙整。每日自動 Agent 日報請在本機後端版查看。",
    disclaimer: DISCLAIMER,
    digest,
  };
  const store = readStore();
  store[date] = report;
  writeStore(store);
  return payloadOf(date);
}
