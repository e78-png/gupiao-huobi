import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookmarkFilledIcon,
  BookmarkIcon,
  CalendarIcon,
  ReloadIcon,
  TrashIcon,
} from "@radix-ui/react-icons";

import { Badge } from "../ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { api } from "../../lib/api";
import { formatDateTime, num, signed, toneClass } from "../../lib/format";
import {
  ensureReadLaterLoaded,
  removeReadLater,
  useReadLater,
} from "../../lib/read-later";
import { cn } from "../../lib/utils";
import type {
  DailyReportDigest,
  DailyReportPayload,
  MarketKey,
  ReadLaterItem,
  ReadLaterSymbol,
} from "../../types";
import { ItemInsightDialog, type InsightItem } from "./ItemInsightDialog";
import { MarkdownLite } from "./AgentPanel";

type Props = {
  onOpenSymbol: (market: MarketKey, symbol: string) => void;
};

const KIND_LABEL: Record<string, string> = {
  news: "新聞",
  world: "世界",
  event: "事件",
};

const MARKET_KEYS: MarketKey[] = ["twse", "us", "crypto", "gold"];

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function todayTaipei(): string {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function symbolMarket(tag: ReadLaterSymbol): MarketKey | null {
  if (tag.market === "tw") return "twse";
  if (tag.market && (MARKET_KEYS as string[]).includes(tag.market)) {
    return tag.market as MarketKey;
  }
  return null;
}

function marketLabel(market: MarketKey): string {
  if (market === "twse") return "台股";
  if (market === "us") return "美股";
  if (market === "crypto") return "加密";
  return "黃金";
}

function digestStats(digest: DailyReportDigest) {
  return [
    {
      key: "tw",
      label: "台股新聞",
      value: digest.counts?.tw?.events ?? 0,
      hint: `原始 ${digest.counts?.tw?.raw ?? 0} 則・合併 ${digest.counts?.tw?.merged ?? 0} 則`,
    },
    {
      key: "us",
      label: "美股新聞",
      value: digest.counts?.us?.events ?? 0,
      hint: `原始 ${digest.counts?.us?.raw ?? 0} 則・合併 ${digest.counts?.us?.merged ?? 0} 則`,
    },
    {
      key: "world",
      label: "國際新聞",
      value: digest.counts?.world?.events ?? 0,
      hint: `原始 ${digest.counts?.world?.raw ?? 0} 則`,
    },
    {
      key: "sec",
      label: "SEC 申報",
      value: digest.counts?.sec ?? 0,
      hint: "近 7 天申報",
    },
  ];
}

function DigestSummary({ digest }: { digest: DailyReportDigest }) {
  const indices = digest.indices ?? [];
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {digestStats(digest).map((stat) => (
          <div
            key={stat.key}
            className="min-w-0 rounded-control border border-line bg-ink-950/50 px-3 py-2"
          >
            <p className="text-label text-fg-3">{stat.label}</p>
            <p className="mono text-title font-bold leading-tight text-fg">
              {stat.value}
              <span className="ml-1 text-label font-normal text-fg-3">件</span>
            </p>
            <p className="truncate text-label text-fg-3">{stat.hint}</p>
          </div>
        ))}
      </div>
      {indices.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {indices.map((row) => (
            <span
              key={row.symbol}
              className="inline-flex items-center gap-1.5 rounded-key border border-line px-2 py-1 text-label text-fg-2"
            >
              <span className="text-fg-3">{row.name}</span>
              <span className="mono">
                {row.price === null
                  ? "—"
                  : num(row.price, Math.abs(row.price) >= 1000 ? 0 : Math.abs(row.price) >= 1 ? 2 : 4)}
              </span>
              <span className={cn("mono font-semibold", toneClass(row.change_pct))}>
                {row.change_pct === null ? "—" : signed(row.change_pct) + "%"}
              </span>
            </span>
          ))}
        </div>
      ) : null}
      <p className="text-label leading-relaxed text-fg-3">
        以上為 SQL 彙整的近 24 小時新聞量與市場快照；個股與指數非即時，美股為收盤資料。
      </p>
    </div>
  );
}

export function ReadingPanel({ onOpenSymbol }: Props) {
  const readLater = useReadLater();
  const [payload, setPayload] = useState<DailyReportPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState("");
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [savedError, setSavedError] = useState<string | null>(null);
  const [detail, setDetail] = useState<ReadLaterItem | null>(null);
  const requestSeq = useRef(0);

  const loadReport = useCallback(async (date: string) => {
    const current = ++requestSeq.current;
    setLoading(true);
    setError(null);
    try {
      const data = await api.dailyReport(date);
      if (requestSeq.current === current) setPayload(data);
    } catch (err) {
      if (requestSeq.current === current) setError(message(err));
    } finally {
      if (requestSeq.current === current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReport("");
  }, [loadReport]);

  const changeDate = (value: string) => {
    setSelectedDate(value);
    void loadReport(value);
  };

  const generate = async () => {
    if (generating) return;
    setGenerating(true);
    setGenerateError(null);
    try {
      const data = await api.generateDailyReport();
      requestSeq.current += 1;
      setSelectedDate("");
      setPayload(data);
      setError(null);
      setLoading(false);
    } catch (err) {
      setGenerateError(message(err));
    } finally {
      setGenerating(false);
    }
  };

  const removeSaved = async (item: ReadLaterItem) => {
    setSavedError(null);
    const detailText = await removeReadLater(item.id);
    if (detailText) setSavedError(detailText);
    else if (detail?.id === item.id) setDetail(null);
  };

  const report = payload?.generated ? payload.report : null;
  const digest = payload?.digest ?? report?.digest ?? null;
  const today = todayTaipei();
  const history = (payload?.history ?? []).filter((row) => row.date !== today);
  const viewingHistory = Boolean(selectedDate);
  const savedItems = readLater.items;

  const detailItem: InsightItem | null = detail
    ? {
        id: detail.id,
        title: detail.title,
        originalTitle: detail.original_title,
        summary: detail.summary,
        source: detail.source,
        time: detail.published_at,
        link: detail.link,
        meta: detail.meta,
        related: (detail.symbols ?? []).map((tag) => {
          const target = symbolMarket(tag);
          const name = tag.name && tag.name !== tag.symbol ? tag.name : "";
          return {
            key: (tag.market ?? target ?? "") + ":" + tag.symbol,
            label: tag.symbol,
            hint: name ? name + "・" + (target ? marketLabel(target) : tag.market ?? "") : target ? marketLabel(target) : undefined,
            onClick:
              target && onOpenSymbol
                ? () => {
                    setDetail(null);
                    onOpenSymbol(target, tag.symbol);
                  }
                : undefined,
          };
        }),
        contextTab:
          detail.kind === "world" ? "world" : detail.kind === "event" ? "events" : "news",
        contextSymbol: detail.symbols?.[0]?.symbol,
        contextMarket: detail.symbols?.[0]?.market,
        supplemental: detail.meta,
        bookmark: {
          kind: detail.kind,
          market: detail.market ?? undefined,
          meta: detail.meta,
          symbols: detail.symbols,
        },
      }
    : null;

  return (
    <>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] xl:items-start" data-tour="reading-root">
        <Card className="rise min-w-0">
          <CardHeader className="flex-wrap gap-3 px-4 py-3 sm:px-5">
            <div className="flex min-w-0 flex-col">
              <CardTitle className="flex items-center gap-2">
                <CalendarIcon aria-hidden className="size-4 shrink-0 text-accent" />
                每日日報
              </CardTitle>
              <CardDescription>
                {payload
                  ? `${payload.date}${payload.is_today ? "（今天）" : ""}・SQLite 彙整 ＋ Agent 摘要`
                  : "SQLite 彙整 ＋ Agent 摘要"}
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="選擇日報日期"
                value={selectedDate}
                onChange={(event) => changeDate(event.target.value)}
                disabled={loading || generating}
                className="t-fast rounded-control border border-line bg-ink-950 px-2 py-1.5 text-label text-fg-2 hover:border-line-strong focus:border-accent focus:outline-none"
              >
                <option value="">今天／最新</option>
                {history.map((row) => (
                  <option key={row.date} value={row.date}>
                    {row.date}（{row.engine === "llm" ? "AI" : "規則"}）
                  </option>
                ))}
              </select>
              {viewingHistory ? (
                <button
                  type="button"
                  onClick={() => changeDate("")}
                  disabled={loading || generating}
                  className="t-fast rounded-control border border-line px-2.5 py-1.5 text-label text-fg-2 hover:border-line-strong hover:text-fg"
                >
                  回到今天
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void generate()}
                  disabled={generating || loading}
                  className={cn(
                    "t-fast inline-flex items-center gap-1.5 rounded-control border border-accent/60 bg-accent-soft px-2.5 py-1.5 text-label font-semibold text-accent hover:border-accent hover:text-fg",
                    (generating || loading) && "cursor-wait opacity-70",
                  )}
                >
                  <ReloadIcon aria-hidden className={cn("size-3", generating && "animate-spin")} />
                  {generating
                    ? "Agent 彙整中…"
                    : report
                      ? "重新產生"
                      : "立即產生日報"}
                </button>
              )}
            </div>
          </CardHeader>

          <CardContent className="flex flex-col gap-3 px-4 py-4 sm:px-5">
            {generating ? (
              <p className="rounded-key border border-accent/25 bg-accent-soft/30 px-3 py-2 text-label leading-relaxed text-fg-2">
                正在用 SQL 彙整近 24 小時資料，並交給 Agent 撰寫日報；免費模型可能需數秒至一分鐘，失敗時會自動退回規則彙整。
              </p>
            ) : null}
            {generateError ? (
              <p className="text-label leading-relaxed text-up">無法產生日報：{generateError}</p>
            ) : null}

            {loading && !payload ? (
              <p className="py-4 text-label text-fg-3">正在載入日報…</p>
            ) : error ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-label leading-relaxed text-up">無法載入日報：{error}</p>
                <button
                  type="button"
                  onClick={() => void loadReport(selectedDate)}
                  className="t-fast rounded-control border border-line px-2.5 py-1 text-label text-fg-2 hover:border-line-strong hover:text-fg"
                >
                  重試
                </button>
              </div>
            ) : payload ? (
              <>
                {report ? (
                  <>
                    <div className="flex flex-wrap items-center gap-1.5 text-label text-fg-3">
                      <Badge variant={report.engine === "llm" ? "accent" : "outline"}>
                        {report.engine === "llm" ? "Agent 日報" : "規則日報"}
                      </Badge>
                      <span>{report.label}</span>
                      {report.provider || report.model ? (
                        <span className="mono">
                          {(report.provider ?? "") + (report.model ? "／" + report.model : "")}
                        </span>
                      ) : null}
                      <span className="mono">產生於 {formatDateTime(report.generated_at)}</span>
                    </div>
                    {report.notice ? (
                      <p className="rounded-key border border-accent/25 bg-accent-soft/30 px-3 py-2 text-label leading-relaxed text-fg-2">
                        {report.notice}
                      </p>
                    ) : null}
                    <div className="rounded-control border border-line bg-ink-950/50 px-3 py-3 sm:px-4">
                      <MarkdownLite text={report.answer} />
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-label text-fg-3">
                      <span>資料來源</span>
                      {(report.sources ?? []).map((source) => (
                        <Badge key={source.label} variant="outline">
                          {source.label}
                        </Badge>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="flex flex-col gap-2 rounded-control border border-line bg-ink-950/50 px-3 py-3">
                    <p className="text-body font-semibold text-fg">
                      {payload.is_today ? "今天尚未產生日報" : "這一天沒有產生日報"}
                    </p>
                    <p className="text-label leading-relaxed text-fg-3">
                      {payload.is_today
                        ? "後端排程會在每天 07:00 後自動產生當日日報；也可以按上方「立即產生日報」手動產生。"
                        : "切回「今天／最新」即可查看或產生今天的日報。"}
                    </p>
                  </div>
                )}
                {digest ? <DigestSummary digest={digest} /> : null}
              </>
            ) : null}
          </CardContent>
        </Card>

        <Card className="rise min-w-0">
          <CardHeader className="flex-wrap gap-3 px-4 py-3 sm:px-5">
            <div className="flex min-w-0 flex-col">
              <CardTitle className="flex items-center gap-2">
                <BookmarkFilledIcon aria-hidden className="size-4 shrink-0 text-accent" />
                稍後閱讀
                {savedItems.length > 0 ? (
                  <span className="mono rounded-key bg-accent-soft px-1.5 text-label leading-5 text-accent">
                    {savedItems.length}
                  </span>
                ) : null}
              </CardTitle>
              <CardDescription>
                從新聞、世界便條紙與事件的站內詳情收藏，集中在這裡讀。
              </CardDescription>
            </div>
            <button
              type="button"
              onClick={() => void ensureReadLaterLoaded(true)}
              disabled={readLater.loading}
              title="重新整理收藏清單"
              aria-label="重新整理稍後閱讀"
              className={cn(
                "t-fast inline-flex items-center gap-1 rounded-control border border-line px-2 py-1.5 text-label text-fg-3 hover:border-line-strong hover:text-fg-2",
                readLater.loading && "cursor-wait opacity-70",
              )}
            >
              <ReloadIcon aria-hidden className={cn("size-3", readLater.loading && "animate-spin")} />
              重新整理
            </button>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 px-4 py-4 sm:px-5">
            {savedError ? (
              <p className="text-label leading-relaxed text-up">無法更新收藏：{savedError}</p>
            ) : null}
            {readLater.error && !savedError ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-label leading-relaxed text-up">
                  無法載入收藏：{readLater.error}
                </p>
                <button
                  type="button"
                  onClick={() => void ensureReadLaterLoaded(true)}
                  className="t-fast rounded-control border border-line px-2.5 py-1 text-label text-fg-2 hover:border-line-strong hover:text-fg"
                >
                  重試
                </button>
              </div>
            ) : null}

            {readLater.loading && savedItems.length === 0 && !readLater.error ? (
              <p className="py-4 text-label text-fg-3">正在載入收藏…</p>
            ) : savedItems.length === 0 ? (
              <div className="flex flex-col items-start gap-2 rounded-control border border-dashed border-line px-3 py-4">
                <p className="text-body font-semibold text-fg-2">尚未收藏任何內容</p>
                <p className="text-label leading-relaxed text-fg-3">
                  在新聞、世界便條紙或事件卡片點開站內詳情，按「稍後閱讀」就會出現在這裡，之後可集中查看、移除或跳轉關聯標的。
                </p>
              </div>
            ) : (
              <ul className="flex flex-col">
                {savedItems.map((item) => {
                  const pending = Boolean(readLater.pending[item.id]);
                  return (
                    <li
                      key={item.id}
                      className="flex flex-col gap-1.5 border-b border-line py-3 first:pt-0 last:border-b-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-center gap-1.5 text-label text-fg-3">
                        <Badge variant="outline">{KIND_LABEL[item.kind] ?? item.kind}</Badge>
                        {item.source ? <span>{item.source}</span> : null}
                        <span className="mono">收藏於 {formatDateTime(item.saved_at)}</span>
                        <button
                          type="button"
                          onClick={() => void removeSaved(item)}
                          disabled={pending}
                          aria-label={"移除稍後閱讀：" + item.title}
                          title="從稍後閱讀移除"
                          className={cn(
                            "t-fast ml-auto inline-flex items-center gap-1 rounded-key px-1.5 py-0.5 text-label text-fg-3 hover:bg-ink-800 hover:text-down",
                            pending && "cursor-wait opacity-60",
                          )}
                        >
                          <TrashIcon aria-hidden className="size-3" />
                          移除
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => setDetail(item)}
                        className="group flex min-w-0 flex-col gap-1 text-left"
                      >
                        <span className="text-body font-semibold leading-snug text-fg group-hover:text-accent">
                          {item.title}
                        </span>
                        {item.original_title && item.original_title !== item.title ? (
                          <span className="mono text-label leading-relaxed text-fg-3">
                            {item.original_title}
                          </span>
                        ) : null}
                        {item.summary ? (
                          <span className="line-clamp-2 text-label leading-relaxed text-fg-2">
                            {item.summary}
                          </span>
                        ) : null}
                      </button>
                      {(item.symbols ?? []).length > 0 || (item.meta ?? []).length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {(item.symbols ?? []).map((tag) => {
                            const target = symbolMarket(tag);
                            const key = (tag.market ?? target ?? "") + ":" + tag.symbol;
                            return target ? (
                              <button
                                key={key}
                                type="button"
                                onClick={() => onOpenSymbol(target, tag.symbol)}
                                title={"前往查看 " + tag.symbol + " " + (tag.name ?? "")}
                                className="t-fast inline-flex items-center gap-1 rounded-key border border-line px-2 py-1 text-label text-fg-2 hover:border-accent/50 hover:bg-accent-soft/40 hover:text-fg"
                              >
                                <span className="mono font-semibold text-accent">{tag.symbol}</span>
                                {tag.name && tag.name !== tag.symbol ? (
                                  <span className="text-fg-3">{tag.name}</span>
                                ) : null}
                              </button>
                            ) : null;
                          })}
                          {(item.meta ?? []).length > 0 ? (
                            <span className="text-label text-fg-3">{item.meta.join("・")}</span>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
            {!readLater.loaded && readLater.error ? null : (
              <p className="flex items-center gap-1.5 text-label leading-relaxed text-fg-3">
                <BookmarkIcon aria-hidden className="size-3 shrink-0" />
                收藏只保存在本站（本機版存在 SQLite，靜態版存在此瀏覽器），不會公開分享。
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <ItemInsightDialog item={detailItem} onClose={() => setDetail(null)} />
    </>
  );
}
