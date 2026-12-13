import { useEffect, useState } from "react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { api } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import type { WorldSummaryPayload } from "../../types";

type Props = {
  query?: string;
  refreshKey?: number;
};

/**
 * 世界局勢摘要：GDELT 事件資料的彙整（國家分布／關鍵詞／最新標題）。
 * 數字與標題都來自後端實抓的資料。
 */
export function WorldSummaryPanel({ query = "economy", refreshKey = 0 }: Props) {
  const [payload, setPayload] = useState<WorldSummaryPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .worldSummary(query, 100)
      .then((data) => {
        if (!alive) return;
        setPayload(data);
        setError(null);
      })
      .catch((err) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [query, refreshKey]);

  return (
    <Card className="rise">
      <CardHeader className="flex-wrap gap-3">
        <div className="flex min-w-0 flex-col">
          <CardTitle>世界局勢摘要</CardTitle>
          <CardDescription className="mono">
            {error
              ? "載入失敗"
              : payload
                ? payload.count +
                  " 則／" +
                  payload.countries +
                  " 國 · 更新於 " +
                  formatDateTime(payload.updated_at)
                : "載入中"}
          </CardDescription>
        </div>
      </CardHeader>

      <CardContent>
        {error ? (
          <p className="text-label text-fg-3">{error}（摘要尚未提供）</p>
        ) : !payload ? (
          <p className="text-label text-fg-3">載入中…</p>
        ) : (
          <div className="flex flex-col gap-3">
            <div>
              <h3 className="mb-1 text-label font-bold text-fg-2">國家分布</h3>
              <ul className="flex flex-wrap gap-x-4 gap-y-1">
                {payload.top_countries.map((item) => (
                  <li key={item.country} className="mono tnum text-label text-fg-3">
                    {item.country_name} {item.count}（{item.share}%）
                  </li>
                ))}
              </ul>
            </div>

            {payload.keywords.length > 0 ? (
              <div>
                <h3 className="mb-1 text-label font-bold text-fg-2">關鍵詞</h3>
                <p className="text-label leading-relaxed text-fg-3">
                  {payload.keywords.map((item) => item.word + "(" + item.count + ")").join("、")}
                </p>
              </div>
            ) : null}

            <div>
              <h3 className="mb-1 text-label font-bold text-fg-2">最新標題</h3>
              <ul className="flex flex-col">
                {payload.headlines.map((item) => (
                  <li key={item.link + item.published_at} className="border-b border-line/60 py-1 last:border-b-0">
                    <a
                      href={item.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="t-fast text-label text-fg-2 hover:text-accent"
                    >
                      {item.title}
                    </a>
                    <span className="mono ml-2 text-label text-fg-3">
                      {item.country_name} · {formatDateTime(item.published_at)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <p className="border-t border-line pt-2 text-label text-fg-3">{payload.note}</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
