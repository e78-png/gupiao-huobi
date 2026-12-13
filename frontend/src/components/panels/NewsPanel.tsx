import { Badge } from "../ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import {
  RelativeTime,
  RelativeTimeZone,
  RelativeTimeZoneDate,
  RelativeTimeZoneDisplay,
} from "../kibo/relative-time";
import type { NewsPayload } from "../../types";

const MISSING = "尚未提供";

type Props = {
  payload: NewsPayload | null;
  error: string | null;
  loading: boolean;
  title: string;
};

export function NewsPanel({ payload, error, loading, title }: Props) {
  const items = payload?.items ?? [];
  const sources = payload?.sources ?? [];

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
            {items.map((item) => {
              const time = new Date(item.published_at);
              const valid = !Number.isNaN(time.getTime());
              return (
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
                    {valid ? (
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
                    ) : (
                      <span>{MISSING}</span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
