import { useEffect, useMemo, useState } from "react";
import { ChatBubbleIcon } from "@radix-ui/react-icons";

import { Badge } from "../ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import {
  RelativeTime,
  RelativeTimeZone,
  RelativeTimeZoneDate,
  RelativeTimeZoneDisplay,
} from "../kibo/relative-time";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";
import type { MarketKey, NewsItem, NewsPayload, NewsSourcesPayload } from "../../types";
import { ItemInsightDialog, type InsightItem } from "./ItemInsightDialog";

const MISSING = "尚未提供";

/** 來源色點：讓不同來源的卡片一眼可辨（只取色相，不隨主題改）。 */
const SOURCE_DOT: Record<string, string> = {
  "MoneyDJ 財經新聞": "#d9a441",
  "Yahoo 股市": "#7c6cf0",
  中央社財經: "#3aa6a0",
  鉅亨: "#d96c4e",
};

function sourceColor(source: string): string {
  if (SOURCE_DOT[source]) return SOURCE_DOT[source];
  let hash = 0;
  for (let i = 0; i < source.length; i += 1) hash = (hash * 31 + source.charCodeAt(i)) % 360;
  return "hsl(" + hash + " 55% 62%)";
}

function NewsTime({ value }: { value: string | number }) {
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return <span>{MISSING}</span>;
  return (
    <RelativeTime
      time={time}
      dateFormatOptions={{ year: "numeric", month: "2-digit", day: "2-digit" }}
      timeFormatOptions={{ hour: "2-digit", minute: "2-digit", hour12: false }}
      className="inline-flex items-center gap-1.5"
    >
      <RelativeTimeZone zone="Asia/Taipei">
        <RelativeTimeZoneDate />
        <RelativeTimeZoneDisplay className="pl-0" />
      </RelativeTimeZone>
    </RelativeTime>
  );
}

function NewsBadges({ item }: { item: NewsItem }) {
  const clusterSize = item.cluster_size ?? 1;
  const tags = item.symbols ?? [];
  if (clusterSize <= 1 && tags.length === 0) return null;
  const others = (item.also_sources ?? []).join("、");
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {clusterSize > 1 ? (
        <Badge
          variant="outline"
          title={others ? "另有 " + others + " 報導同一事件" : "多家來源報導同一事件"}
        >
          多家來源 {clusterSize}
        </Badge>
      ) : null}
      {tags.map((tag) => (
        <span
          key={tag.market + ":" + tag.symbol}
          title={tag.name}
          className="rounded-key bg-accent-soft px-1.5 py-0.5 text-label font-medium leading-5 text-accent"
        >
          {tag.symbol}
        </span>
      ))}
    </span>
  );
}

type Props = {
  payload: NewsPayload | null;
  error: string | null;
  loading: boolean;
  title: string;
  /** compact＝行情側欄用窄清單；board＝新聞分頁用圖卡版面 */
  variant?: "compact" | "board";
  onOpenSymbol?: (market: MarketKey, symbol: string) => void;
};

export function NewsPanel({
  payload,
  error,
  loading,
  title,
  variant = "compact",
  onOpenSymbol,
}: Props) {
  const rawItems = payload?.items ?? [];
  const sources = payload?.sources ?? [];
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [health, setHealth] = useState<NewsSourcesPayload | null>(null);
  const [healthOpen, setHealthOpen] = useState(false);
  const [detail, setDetail] = useState<NewsItem | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .newsSources()
      .then((data) => {
        if (alive) setHealth(data);
      })
      .catch(() => {
        if (alive) setHealth(null);
      });
    return () => {
      alive = false;
    };
  }, [payload]);

  /* 後端已做跨來源近似合併；這裡再保險做一次精確標題去重（舊快照也適用）。
     來源篩選也會把「同事件的其他來源」算進來。 */
  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: NewsItem[] = [];
    for (const item of rawItems) {
      const key = item.title.trim();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return sourceFilter === "all"
      ? out
      : out.filter(
          (item) =>
            item.source === sourceFilter || (item.also_sources ?? []).includes(sourceFilter),
        );
  }, [rawItems, sourceFilter]);

  const marketHealth = useMemo(() => {
    const feeds = health?.feeds ?? [];
    return payload?.market ? feeds.filter((feed) => feed.market === payload.market) : feeds;
  }, [health, payload?.market]);
  const healthOk = marketHealth.filter((feed) => feed.ok).length;
  const healthFailed = marketHealth.filter((feed) => !feed.ok);

  const insightItem: InsightItem | null = detail
    ? {
        id: "news:" + detail.id,
        title: detail.title,
        summary: detail.summary,
        source: detail.source,
        time: detail.published_at,
        link: detail.link,
        badges: <NewsBadges item={detail} />,
        meta:
          detail.cluster_size && detail.cluster_size > 1
            ? [
                "同事件 " +
                  detail.cluster_size +
                  " 家來源" +
                  ((detail.also_sources ?? []).length
                    ? "（另含 " + (detail.also_sources ?? []).join("、") + "）"
                    : ""),
              ]
            : undefined,
        related: (detail.symbols ?? []).map((tag) => ({
          key: tag.market + ":" + tag.symbol,
          label: tag.symbol,
          hint: tag.name + "・" + (tag.market === "us" ? "美股" : "台股"),
          onClick: onOpenSymbol
            ? () => {
                setDetail(null);
                onOpenSymbol(tag.market as MarketKey, tag.symbol);
              }
            : undefined,
        })),
        contextTab: "news",
        contextSymbol: detail.symbols?.[0]?.symbol,
        contextMarket: detail.symbols?.[0]?.market,
        bookmark: {
          kind: "news",
          market: detail.market,
          symbols: detail.symbols ?? [],
        },
      }
    : null;

  if (variant === "board") {
    const [hero, ...rest] = items;
    return (
      <>
      <section className="flex min-w-0 flex-col gap-3" aria-label={title} data-tour="news-board">
        <Card className="rise">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
            <div className="flex min-w-0 items-baseline gap-2">
              <h2 className="text-secondary font-bold text-fg">{title}</h2>
              <span className="mono text-label text-fg-3">
                {error
                  ? "載入失敗"
                  : loading && items.length === 0
                    ? "載入中"
                    : items.length + " 則"
                    + (payload?.duplicates_merged
                      ? " · 併 " + payload.duplicates_merged + " 則重複"
                      : "")
                    + (sourceFilter === "all" ? "" : " · " + sourceFilter)}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
            {marketHealth.length > 0 ? (
              <button
                type="button"
                onClick={() => setHealthOpen((value) => !value)}
                aria-expanded={healthOpen}
                className={cn(
                  "t-fast inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-label",
                  healthOpen
                    ? "border-accent/60 bg-accent-soft text-accent"
                    : "border-line text-fg-3 hover:border-line-strong hover:text-fg-2",
                )}
                title="展開各 RSS 來源最近一次抓取狀態"
              >
                <span
                  aria-hidden
                  className="size-1.5 rounded-full"
                  style={{ background: healthFailed.length ? "#d9a441" : "#4cc38a" }}
                />
                來源 {healthOk}/{marketHealth.length}
              </button>
            ) : null}
            {sources.length > 1 ? (
              <div
                className="flex flex-wrap items-center gap-1"
                role="group"
                aria-label="新聞來源篩選"
              >
                {["all", ...sources].map((source) => {
                  const active = sourceFilter === source;
                  return (
                    <button
                      key={source}
                      type="button"
                      onClick={() => setSourceFilter(source)}
                      aria-pressed={active}
                      className={cn(
                        "t-fast inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-label",
                        active
                          ? "border-accent/60 bg-accent-soft text-accent"
                          : "border-line text-fg-3 hover:border-line-strong hover:text-fg-2",
                      )}
                    >
                      {source !== "all" ? (
                        <span
                          aria-hidden
                          className="size-1.5 shrink-0 rounded-full"
                          style={{ background: sourceColor(source) }}
                        />
                      ) : null}
                      {source === "all" ? "全部" : source}
                    </button>
                  );
                })}
              </div>
            ) : null}
            </div>
          </div>
        </Card>

        {healthOpen && marketHealth.length > 0 ? (
          <Card className="rise">
            <CardContent className="flex flex-col gap-1.5 py-3 text-label">
              <div className="flex flex-wrap items-center justify-between gap-2 text-fg-3">
                <span className="font-medium text-fg-2">新聞來源健康（最近一次抓取）</span>
                <span className="mono">
                  {health?.updated_at ? <NewsTime value={health.updated_at} /> : null}
                </span>
              </div>
              <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                {marketHealth.map((feed) => (
                  <li
                    key={feed.url}
                    className="flex min-w-0 items-center justify-between gap-2 rounded-control bg-ink-800/60 px-2 py-1"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span
                        aria-hidden
                        className="size-1.5 shrink-0 rounded-full"
                        style={{ background: feed.ok ? "#4cc38a" : "#e5484d" }}
                      />
                      <span className="truncate text-fg-2">{feed.source}</span>
                    </span>
                    <span
                      className="mono shrink-0 text-fg-3"
                      title={feed.error ?? (feed.not_modified ? "304 未更新" : undefined)}
                    >
                      {feed.ok
                        ? feed.not_modified
                          ? "304 未更新"
                          : String(feed.items) + " 則"
                        : "失敗" + (feed.http_status ? " " + feed.http_status : "")}
                      {feed.latency_ms != null ? " · " + feed.latency_ms + "ms" : ""}
                    </span>
                  </li>
                ))}
              </ul>
              {healthFailed.length > 0 ? (
                <p className="text-fg-3">
                  失敗原因：
                  {healthFailed
                    .map((feed) => feed.source + "（" + (feed.error ?? "未知錯誤") + "）")
                    .join("；")}
                </p>
              ) : null}
            </CardContent>
          </Card>
        ) : null}

        {error ? (
          <Card className="rise">
            <CardContent className="py-6 text-label text-fg-3">{error}</CardContent>
          </Card>
        ) : items.length === 0 ? (
          <Card className="rise">
            <CardContent className="py-6 text-label text-fg-3">
              {loading ? "載入中…" : MISSING}
            </CardContent>
          </Card>
        ) : (
          <>
            {hero ? (
              <button
                type="button"
                onClick={() => setDetail(hero)}
                className="rise t-fast group flex w-full min-w-0 flex-col gap-2 rounded-panel border border-line bg-ink-900 p-4 text-left hover:border-accent/60 sm:p-5"
              >
                <div className="flex flex-wrap items-center gap-2 text-label text-fg-3">
                  <span
                    className="inline-flex items-center gap-1.5 rounded-key px-1.5 py-0.5 font-medium text-fg-2"
                    style={{
                      background: "color-mix(in srgb, " + sourceColor(hero.source) + " 18%, transparent)",
                    }}
                  >
                    <span
                      aria-hidden
                      className="size-1.5 rounded-full"
                      style={{ background: sourceColor(hero.source) }}
                    />
                    {hero.source}
                  </span>
                  <span className="mono">
                    <NewsTime value={hero.published_at} />
                  </span>
                  <Badge variant="accent">頭條</Badge>
                  <NewsBadges item={hero} />
                </div>
                <h3 className="text-title font-bold leading-snug text-fg group-hover:text-accent sm:text-[22px]">
                  {hero.title}
                </h3>
                {hero.summary ? (
                  <p className="line-clamp-4 text-body leading-relaxed text-fg-2">{hero.summary}</p>
                ) : null}
                <span className="mono mt-1 inline-flex items-center gap-1 text-label text-accent">
                  <ChatBubbleIcon aria-hidden className="size-3" />
                  站內看整理與 AI 觀點
                </span>
              </button>
            ) : null}

            {rest.length > 0 ? (
              <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                {rest.map((item) => (
                  <li key={item.id} className="min-w-0">
                    <button
                      type="button"
                      onClick={() => setDetail(item)}
                      className="t-fast group flex h-full w-full min-w-0 flex-col gap-1.5 rounded-panel border border-line bg-ink-900 p-3 text-left hover:border-accent/50"
                      style={{
                        borderLeftWidth: 2,
                        borderLeftColor: sourceColor(item.source),
                      }}
                    >
                      <div className="flex items-center justify-between gap-2 text-label text-fg-3">
                        <span className="truncate">{item.source}</span>
                        <span className="mono shrink-0">
                          <NewsTime value={item.published_at} />
                        </span>
                      </div>
                      <h4 className="line-clamp-3 text-body font-semibold leading-snug text-fg group-hover:text-accent">
                        {item.title}
                      </h4>
                      {item.summary ? (
                        <p className="line-clamp-2 text-label leading-relaxed text-fg-2">
                          {item.summary}
                        </p>
                      ) : null}
                      <NewsBadges item={item} />
                      <span className="mono mt-auto inline-flex items-center gap-1 pt-1 text-label text-fg-3 group-hover:text-accent">
                        <ChatBubbleIcon aria-hidden className="size-3" />
                        站內看整理與 AI 觀點
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </section>
      <ItemInsightDialog item={insightItem} onClose={() => setDetail(null)} />
      </>
    );
  }

  return (
    <>
    <Card className="rise flex min-h-0 flex-col">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription className="mono">
          {error
            ? "載入失敗"
            : loading && items.length === 0
              ? "載入中"
              : (payload?.count ?? items.length) + " 則"}
        </CardDescription>
      </CardHeader>

      <CardContent
        className="scroll-area max-h-[520px] min-h-0 flex-1 overflow-y-auto"
        data-scroll-area="news"
      >
        {sources.length > 0 ? (
          <p className="mb-3 flex flex-wrap items-center gap-1.5 text-label text-fg-3">
            <span>來源</span>
            {sources.map((source) => (
              <Badge key={source} variant="muted">
                {source}
              </Badge>
            ))}
          </p>
        ) : null}

        {marketHealth.length > 0 ? (
          <p
            className="mb-3 flex items-center gap-1.5 text-label text-fg-3"
            title={
              healthFailed.length
                ? "失敗：" + healthFailed.map((feed) => feed.source + "（" + (feed.error ?? "未知錯誤") + "）").join("；")
                : "全部來源最近一次抓取成功"
            }
          >
            <span
              aria-hidden
              className="size-1.5 rounded-full"
              style={{ background: healthFailed.length ? "#d9a441" : "#4cc38a" }}
            />
            來源健康 {healthOk}/{marketHealth.length} 正常
            {healthFailed.length ? "（" + healthFailed.map((feed) => feed.source).join("、") + "失敗）" : ""}
          </p>
        ) : null}

        {error ? (
          <p className="py-4 text-label text-fg-3">{error}</p>
        ) : items.length === 0 ? (
          <p className="py-4 text-label text-fg-3">{loading ? "載入中" : MISSING}</p>
        ) : (
          <ul className="flex flex-col">
            {items.map((item) => (
              <li key={item.id} className="border-b border-line py-3 last:border-b-0">
                <button
                  type="button"
                  onClick={() => setDetail(item)}
                  className="t-fast block w-full text-left text-body font-medium leading-snug text-fg hover:text-accent"
                  title="在站內檢視摘要與 AI 觀點"
                >
                  {item.title}
                </button>

                {item.summary ? (
                  <p className="mt-1 line-clamp-2 text-label leading-relaxed text-fg-2">
                    {item.summary}
                  </p>
                ) : null}

                <div className="mt-2 flex flex-wrap items-center gap-2 text-label text-fg-3">
                  <Badge variant="outline">{item.source}</Badge>
                  <NewsTime value={item.published_at} />
                  <NewsBadges item={item} />
                  <button
                    type="button"
                    onClick={() => setDetail(item)}
                    className="t-fast ml-auto inline-flex items-center gap-1 text-label text-fg-3 hover:text-accent"
                  >
                    <ChatBubbleIcon aria-hidden className="size-3" />
                    站內看觀點
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
    <ItemInsightDialog item={insightItem} onClose={() => setDetail(null)} />
    </>
  );
}
