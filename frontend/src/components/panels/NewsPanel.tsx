import { useMemo, useState } from "react";
import { ExternalLinkIcon } from "@radix-ui/react-icons";

import { Badge } from "../ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import {
  RelativeTime,
  RelativeTimeZone,
  RelativeTimeZoneDate,
  RelativeTimeZoneDisplay,
} from "../kibo/relative-time";
import { cn } from "../../lib/utils";
import type { NewsItem, NewsPayload } from "../../types";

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

type Props = {
  payload: NewsPayload | null;
  error: string | null;
  loading: boolean;
  title: string;
  /** compact＝行情側欄用窄清單；board＝新聞分頁用圖卡版面 */
  variant?: "compact" | "board";
};

export function NewsPanel({ payload, error, loading, title, variant = "compact" }: Props) {
  const rawItems = payload?.items ?? [];
  const sources = payload?.sources ?? [];
  const [sourceFilter, setSourceFilter] = useState<string>("all");

  /* 同一則標題常被多個來源轉載，版面去重後比較好讀（來源保留第一個） */
  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: NewsItem[] = [];
    for (const item of rawItems) {
      const key = item.title.trim();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return sourceFilter === "all" ? out : out.filter((item) => item.source === sourceFilter);
  }, [rawItems, sourceFilter]);

  if (variant === "board") {
    const [hero, ...rest] = items;
    return (
      <section className="flex min-w-0 flex-col gap-3" aria-label={title}>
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
                    + (sourceFilter === "all" ? "" : " · " + sourceFilter)}
              </span>
            </div>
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
        </Card>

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
              <a
                href={hero.link}
                target="_blank"
                rel="noopener noreferrer"
                className="rise t-fast group flex min-w-0 flex-col gap-2 rounded-panel border border-line bg-ink-900 p-4 hover:border-accent/60 sm:p-5"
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
                </div>
                <h3 className="text-title font-bold leading-snug text-fg group-hover:text-accent sm:text-[22px]">
                  {hero.title}
                </h3>
                {hero.summary ? (
                  <p className="line-clamp-4 text-body leading-relaxed text-fg-2">{hero.summary}</p>
                ) : null}
                <span className="mono mt-1 inline-flex items-center gap-1 text-label text-accent">
                  閱讀原文 <ExternalLinkIcon aria-hidden className="size-3" />
                </span>
              </a>
            ) : null}

            {rest.length > 0 ? (
              <ul className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                {rest.map((item) => (
                  <li key={item.id} className="min-w-0">
                    <a
                      href={item.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="t-fast group flex h-full min-w-0 flex-col gap-1.5 rounded-panel border border-line bg-ink-900 p-3 hover:border-accent/50"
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
                      <span className="mono mt-auto inline-flex items-center gap-1 pt-1 text-label text-fg-3 group-hover:text-accent">
                        閱讀原文 <ExternalLinkIcon aria-hidden className="size-3" />
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </section>
    );
  }

  return (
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

        {error ? (
          <p className="py-4 text-label text-fg-3">{error}</p>
        ) : items.length === 0 ? (
          <p className="py-4 text-label text-fg-3">{loading ? "載入中" : MISSING}</p>
        ) : (
          <ul className="flex flex-col">
            {items.map((item) => (
              <li key={item.id} className="border-b border-line py-3 last:border-b-0">
                <a
                  href={item.link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="t-fast block text-body font-medium leading-snug text-fg hover:text-accent"
                >
                  {item.title}
                </a>

                {item.summary ? (
                  <p className="mt-1 line-clamp-2 text-label leading-relaxed text-fg-2">
                    {item.summary}
                  </p>
                ) : null}

                <div className="mt-2 flex flex-wrap items-center gap-2 text-label text-fg-3">
                  <Badge variant="outline">{item.source}</Badge>
                  <NewsTime value={item.published_at} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
