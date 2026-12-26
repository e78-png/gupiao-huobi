import { useEffect, useState } from "react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";
import { formatDateTime, num } from "../../lib/format";
import type { WorldSummaryPayload } from "../../types";

const MISSING = "尚未提供";

/** 時間軸標籤：把 20261224 / 2026-12-24T00:00Z 之類的字串縮成 MM-DD（或原樣截短）。 */
function periodLabel(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length >= 8) return digits.slice(4, 6) + "-" + digits.slice(6, 8);
  return raw.length > 8 ? raw.slice(0, 8) : raw;
}

function StatTile({
  label,
  value,
  sub,
  tone,
  small,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: "up" | "down";
  small?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-control border border-line bg-ink-900/70 px-3 py-2">
      <span className="truncate text-label text-fg-3">{label}</span>
      <span
        className={cn(
          "mono tnum truncate font-bold leading-tight",
          small ? "text-body sm:text-title" : "text-title",
          tone === "up" ? "text-up" : tone === "down" ? "text-down" : "text-fg",
        )}
      >
        {value}
      </span>
      {sub ? <span className="truncate text-label text-fg-3">{sub}</span> : null}
    </div>
  );
}

type Props = {
  query?: string;
  refreshKey?: number;
};

/**
 * 世界局勢摘要：GDELT 事件資料的視覺化彙整（KPI 磁卡／國家分布長條／時間分布／關鍵詞）。
 * 所有數字都來自後端實抓的資料，缺資料就寫「尚未提供」。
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

  const countries = payload?.top_countries ?? [];
  const maxCountry = countries.reduce((max, item) => Math.max(max, item.count), 0);
  const timeline = payload?.timeline ?? [];
  const maxTimeline = timeline.reduce((max, item) => Math.max(max, item.count), 0);
  const keywords = (payload?.keywords ?? []).slice(0, 14);
  const maxKeyword = keywords.reduce((max, item) => Math.max(max, item.count), 0);
  const updated = formatDateTime(payload?.updated_at ?? null);

  return (
    <section className="flex flex-col gap-3" aria-label="世界局勢摘要" data-tour="events-summary">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
        <StatTile
          label="事件則數"
          value={payload ? num(payload.count, 0) : "…"}
          sub="GDELT 近 24 小時"
        />
        <StatTile
          label="涵蓋國家"
          value={payload ? num(payload.countries, 0) : "…"}
          sub={payload ? "共 " + payload.countries + " 國有事件" : undefined}
        />
        <StatTile
          label="平均每國"
          value={
            payload && payload.countries > 0
              ? num(payload.count / payload.countries, 1)
              : MISSING
          }
          sub="則／國"
        />
        <StatTile
          label="更新時間"
          value={updated === "—" ? MISSING : updated}
          sub={error ? "載入失敗" : "台北時間"}
          small
        />
      </div>

      {error ? (
        <Card className="rise">
          <CardContent className="py-3 text-label text-fg-3">
            {error}（摘要尚未提供）
          </CardContent>
        </Card>
      ) : !payload ? (
        <Card className="rise">
          <CardContent className="py-6 text-label text-fg-3">載入中…</CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-5">
          {/* 國家分布：橫向長條圖 */}
          <Card className="rise min-w-0 lg:col-span-3">
            <CardHeader className="px-4 py-2.5">
              <div className="flex min-w-0 flex-col">
                <CardTitle>國家分布</CardTitle>
                <CardDescription className="mono">
                  {payload.query} · 依事件筆數排序（前 {countries.length} 國）
                </CardDescription>
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 px-4 py-3">
              {countries.length === 0 ? (
                <p className="text-label text-fg-3">{MISSING}</p>
              ) : (
                countries.slice(0, 8).map((item, index) => {
                  const width = maxCountry > 0 ? (item.count / maxCountry) * 100 : 0;
                  return (
                    <div key={item.country} className="flex min-w-0 items-center gap-2">
                      <span className="w-5 shrink-0 text-right text-label font-bold text-fg-3">
                        {index + 1}
                      </span>
                      <span className="w-28 shrink-0 truncate text-label text-fg-2" title={item.country_name}>
                        {item.country_name}
                      </span>
                      <div className="relative h-2.5 min-w-0 flex-1 overflow-hidden rounded-full bg-ink-800">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: width.toFixed(1) + "%",
                            background: "color-mix(in srgb, var(--color-accent) " + (90 - index * 8) + "%, transparent)",
                          }}
                          title={item.country_name + "：" + item.count + " 則（" + item.share + "%）"}
                        />
                      </div>
                      <span className="mono tnum w-20 shrink-0 text-right text-label text-fg-2">
                        {item.count} · {num(item.share, 1)}%
                      </span>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>

          {/* 時間分布＋關鍵詞 */}
          <div className="flex min-w-0 flex-col gap-3 lg:col-span-2">
            {timeline.length > 0 ? (
              <Card className="rise min-w-0">
                <CardHeader className="px-4 py-2.5">
                  <div className="flex min-w-0 flex-col">
                    <CardTitle>時間分布</CardTitle>
                    <CardDescription className="mono">
                      {timeline.length} 個時段 · 每格＝該時段事件筆數
                    </CardDescription>
                  </div>
                </CardHeader>
                <CardContent className="px-4 py-3">
                  {timeline.length === 1 ? (
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center gap-3">
                        <span className="mono rounded-key bg-ink-800 px-2 py-1 text-label text-fg-2">
                          {periodLabel(timeline[0].period)}
                        </span>
                        <span className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-ink-800">
                          <span className="block h-full w-full rounded-full bg-accent/80" />
                        </span>
                        <span className="mono tnum text-label text-fg">
                          {timeline[0].count} 則
                        </span>
                      </div>
                      <p className="text-label text-fg-3">
                        視窗內事件都落在同一時段，尚無跨時段趨勢可比。
                      </p>
                    </div>
                  ) : (
                  <div className="flex h-24 items-end gap-1" role="img" aria-label="事件時間分布長條圖">
                    {timeline.map((slot, index) => {
                      const height = maxTimeline > 0 ? (slot.count / maxTimeline) * 100 : 0;
                      return (
                        <div
                          key={slot.period}
                          className="group flex h-full min-w-0 flex-1 flex-col justify-end"
                          title={periodLabel(slot.period) + "：" + slot.count + " 則"}
                        >
                          <div
                            className="w-full rounded-t-[2px] bg-accent/70 transition-colors group-hover:bg-accent"
                            style={{ height: Math.max(slot.count > 0 ? 4 : 1, height) + "%" }}
                          />
                          {index % Math.max(1, Math.ceil(timeline.length / 6)) === 0 ||
                          index === timeline.length - 1 ? (
                            <span className="mono mt-1 block truncate text-center text-[9px] text-fg-3">
                              {periodLabel(slot.period)}
                            </span>
                          ) : (
                            <span className="mt-1 block text-[9px]">&nbsp;</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  )}
                </CardContent>
              </Card>
            ) : null}

            {keywords.length > 0 ? (
              <Card className="rise min-w-0">
                <CardHeader className="px-4 py-2.5">
                  <div className="flex min-w-0 flex-col">
                    <CardTitle>關鍵詞</CardTitle>
                    <CardDescription className="mono">字級／底色＝出現次數</CardDescription>
                  </div>
                </CardHeader>
                <CardContent className="px-4 py-3">
                  <ul className="flex flex-wrap items-center gap-1.5">
                    {keywords.map((item) => {
                      const weight = maxKeyword > 0 ? item.count / maxKeyword : 0;
                      return (
                        <li
                          key={item.word}
                          title={item.word + "：" + item.count + " 次"}
                          className="inline-flex items-baseline gap-1 rounded-key border px-1.5 py-0.5 text-label"
                          style={{
                            borderColor: "color-mix(in srgb, var(--color-accent) " + (20 + weight * 45) + "%, var(--color-line))",
                            background: "color-mix(in srgb, var(--color-accent) " + (weight * 14) + "%, transparent)",
                            fontSize: (11 + Math.round(weight * 3)) + "px",
                            fontWeight: weight > 0.55 ? 700 : 500,
                          }}
                        >
                          <span className="text-fg-2">{item.word}</span>
                          <span className="mono tnum text-fg-3">{item.count}</span>
                        </li>
                      );
                    })}
                  </ul>
                </CardContent>
              </Card>
            ) : null}
          </div>
        </div>
      )}

      {payload ? (
        <p className="text-label leading-relaxed text-fg-3">{payload.note}</p>
      ) : null}
    </section>
  );
}
