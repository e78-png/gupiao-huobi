import { useEffect, useState } from "react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { api } from "../../lib/api";
import { num, signed } from "../../lib/format";
import type { MacroPayload } from "../../types";

type Props = {
  refreshKey?: number;
};

const MISSING = "尚未提供";

/**
 * 總體經濟指標：美國失業率、非農就業人數。
 * 每個序列都標出資料期與實際落後天數（資料來自後端實測，不是寫死的數字）。
 */
export function MacroPanel({ refreshKey = 0 }: Props) {
  const [payload, setPayload] = useState<MacroPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .macro()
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
  }, [refreshKey]);

  return (
    <Card className="rise">
      <CardHeader className="flex-wrap gap-3">
        <div className="flex min-w-0 flex-col">
          <CardTitle>總體經濟</CardTitle>
          <CardDescription className="mono">
            {error ? "載入失敗" : payload ? payload.series.length + " 個序列" : "載入中"}
          </CardDescription>
        </div>
      </CardHeader>

      <CardContent>
        {error ? (
          <p className="text-label text-fg-3">{error}（總體指標 {MISSING}）</p>
        ) : !payload ? (
          <p className="text-label text-fg-3">載入中…</p>
        ) : payload.series.length === 0 ? (
          <p className="text-label text-fg-3">尚未提供（排程器尚未抓到總體資料）</p>
        ) : (
          <div className="flex flex-col gap-4">
            {payload.series.map((series) => (
              <section key={series.id}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="text-body font-bold text-fg">{series.name}</h3>
                  <span className="mono text-label text-fg-3">
                    {series.id} · {series.frequency} · {series.source}
                  </span>
                </div>
                <dl className="mono tnum mt-1 grid grid-cols-2 gap-x-4 gap-y-1 text-label sm:grid-cols-4">
                  <dt className="text-fg-3">最新</dt>
                  <dd className="text-fg">
                    {series.latest === null ? MISSING : num(series.latest, 1)}
                    {series.unit ? " " + series.unit : ""}
                  </dd>
                  <dt className="text-fg-3">前期</dt>
                  <dd className="text-fg-2">
                    {series.previous === null ? MISSING : num(series.previous, 1)}
                  </dd>
                  <dt className="text-fg-3">變化</dt>
                  <dd className={series.change === null ? "text-fg-2" : series.change > 0 ? "text-up" : "text-down"}>
                    {series.change === null ? MISSING : signed(series.change, 1)}
                  </dd>
                  <dt className="text-fg-3">資料期</dt>
                  <dd className="text-fg-2">
                    {series.latest_period ?? MISSING}
                    {series.delay_days === null || series.delay_days === undefined
                      ? ""
                      : "（落後 " + series.delay_days + " 天）"}
                  </dd>
                </dl>
                {series.note ? (
                  <p className="mt-1 text-label leading-relaxed text-fg-3">{series.note}</p>
                ) : null}
              </section>
            ))}

            <p className="border-t border-line pt-2 text-label text-fg-3">
              {payload.note}
              {payload.sources.map((source) => (
                <span key={source.id} className="ml-2">
                  {source.label}
                  {source.label.includes(
                    source.key_required ? "需要金鑰" : "免金鑰",
                  )
                    ? ""
                    : source.key_required
                      ? "（需要金鑰）"
                      : "（免金鑰）"}
                </span>
              ))}
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
