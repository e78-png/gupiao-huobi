import { HeartIcon } from "@radix-ui/react-icons";

import { Badge } from "../ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import {
  RelativeTime,
  RelativeTimeZone,
  RelativeTimeZoneDate,
  RelativeTimeZoneDisplay,
} from "../kibo/relative-time";
import type { SentimentKind, SentimentPayload } from "../../types";

const MISSING = "尚未提供";

const LABEL: Record<SentimentKind, string> = {
  bullish: "看多",
  bearish: "看空",
  neutral: "中立",
};

const VARIANT: Record<SentimentKind, "up" | "down" | "muted"> = {
  bullish: "up",
  bearish: "down",
  neutral: "muted",
};

type Props = {
  payload: SentimentPayload | null;
  error: string | null;
  loading: boolean;
  symbol: string;
};

export function SentimentPanel({ payload, error, loading, symbol }: Props) {
  const counts = payload?.counts ?? { bullish: 0, bearish: 0, neutral: 0 };
  const total = counts.bullish + counts.bearish + counts.neutral;
  const items = payload?.items ?? [];

  const share = (value: number) => (total > 0 ? (value / total) * 100 : 0);

  return (
    <Card className="rise flex min-h-0 flex-col" data-tour="news-sentiment">
      <CardHeader>
        <CardTitle>社群情緒</CardTitle>
        <CardDescription className="mono">
          {error
            ? "載入失敗"
            : loading && items.length === 0
              ? "載入中"
              : [payload?.source, symbol, total > 0 ? total + " 則" : ""]
                  .filter(Boolean)
                  .join(" · ") || MISSING}
        </CardDescription>
      </CardHeader>

      <CardContent
        className="scroll-area max-h-[520px] min-h-0 flex-1 overflow-y-auto"
        data-scroll-area="sentiment"
      >
        {error ? (
          <p className="py-4 text-label text-fg-3">{error}</p>
        ) : (
          <>
            <div className="flex h-2 w-full overflow-hidden rounded-key bg-ink-800">
              <div className="bg-up" style={{ width: share(counts.bullish) + "%" }} />
              <div className="bg-down" style={{ width: share(counts.bearish) + "%" }} />
              <div className="bg-fg-3" style={{ width: share(counts.neutral) + "%" }} />
            </div>

            <div className="mt-2 flex flex-wrap gap-4 text-label text-fg-2">
              <span className="flex items-center gap-1.5">
                <span aria-hidden className="size-2 rounded-full bg-up" />
                看多 <span className="mono tnum">{counts.bullish}</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span aria-hidden className="size-2 rounded-full bg-down" />
                看空 <span className="mono tnum">{counts.bearish}</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span aria-hidden className="size-2 rounded-full bg-fg-3" />
                中立 <span className="mono tnum">{counts.neutral}</span>
              </span>
            </div>

            {items.length === 0 ? (
              <p className="py-4 text-label text-fg-3">
                {loading
                  ? "載入中"
                  : (payload?.symbols?.length ?? 0) > 0
                    ? "情緒只收錄這些美股：" + payload!.symbols!.join("、")
                    : MISSING}
              </p>
            ) : (
              <ul className="mt-3 flex flex-col">
                {items.map((item) => {
                  const time = new Date(item.created_at);
                  const valid = !Number.isNaN(time.getTime());
                  return (
                    <li key={item.id} className="border-b border-line py-3 last:border-b-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-body font-medium text-fg">{item.author}</span>
                        <Badge variant={VARIANT[item.sentiment]}>{LABEL[item.sentiment]}</Badge>
                        {valid ? (
                          <RelativeTime
                            time={time}
                            dateFormatOptions={{ year: "numeric", month: "2-digit", day: "2-digit" }}
                            timeFormatOptions={{ hour: "2-digit", minute: "2-digit", hour12: false }}
                            className="inline-flex items-center gap-1.5 text-label text-fg-3"
                          >
                            <RelativeTimeZone zone="Asia/Taipei">
                              <RelativeTimeZoneDate />
                              <RelativeTimeZoneDisplay className="pl-0" />
                            </RelativeTimeZone>
                          </RelativeTime>
                        ) : null}
                      </div>

                      <p className="mt-1 text-body leading-relaxed text-fg-2">{item.body}</p>

                      <div className="mt-2 flex items-center gap-2 text-label text-fg-3">
                        <span className="mono flex items-center gap-1 tnum">
                          <HeartIcon aria-hidden width={12} height={12} />
                          {item.likes}
                        </span>
                        {item.url ? (
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="t-fast text-fg-3 hover:text-accent"
                          >
                            原文
                          </a>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
