import { useEffect, useState } from "react";

import { Badge } from "../ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";
import { formatDateTime, num } from "../../lib/format";
import type { PortfolioPayload } from "../../types";

const MISSING = "尚未提供";

/** 百分比：0.5 → 50.00%；沒有值就是「尚未提供」。 */
function pct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return MISSING;
  return num(value * 100, 2) + "%";
}

/** 偏離：以「個百分點」表示，正負都要顯示。 */
function pp(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return MISSING;
  const scaled = value * 100;
  return (scaled > 0 ? "+" : "") + num(scaled, 2) + " pp";
}

/** 報酬／回撤：百分比（不是百分點）。 */
function pctSigned(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return MISSING;
  const scaled = value * 100;
  return (scaled > 0 ? "+" : "") + num(scaled, 2) + "%";
}

/** 門檻：不帶正負號的百分點。 */
function ppAbs(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return MISSING;
  return num(Math.abs(value) * 100, 2) + " pp";
}

type Props = {
  /** 外部重新整理時遞增，會重新抓一次 */
  refreshKey?: number;
};

/**
 * 跨市場配置與再平衡（組合層級）。
 *
 * 所有數字來自後端 /api/portfolio：目標權重、目前權重、偏離與模擬統計都由
 * 實際日線算出。抓不到就顯示「尚未提供」與後端說明，前端不補任何示範值。
 */
export function PortfolioPanel({ refreshKey = 0 }: Props) {
  const [payload, setPayload] = useState<PortfolioPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    api
      .portfolio("rebalance_allocation", 180)
      .then((data) => {
        if (alive) setPayload(data);
      })
      .catch((err) => {
        if (!alive) return;
        setPayload(null);
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [refreshKey]);

  const values = payload?.values ?? {};
  const markets = payload?.markets ?? [];
  const breach = payload?.status === "signal";
  const windowBars = values.window_bars ?? payload?.bars_used ?? null;

  return (
    <Card className="rise">
      <CardHeader className="flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-col">
          <CardTitle>跨市場配置</CardTitle>
          <CardDescription className="mono">
            {error
              ? "載入失敗"
              : payload
                ? (payload.name ?? MISSING) +
                  " · 共同交易日 " +
                  (windowBars === null ? MISSING : windowBars) +
                  " 天 · 計算時間 " +
                  (formatDateTime(payload.computed_at) === "—"
                    ? MISSING
                    : formatDateTime(payload.computed_at))
                : "載入中"}
          </CardDescription>
        </div>
        {payload ? (
          <Badge variant={breach ? "accent" : "muted"}>
            {breach ? "需要再平衡" : payload.status === "not_available" ? "尚未提供" : "在門檻內"}
          </Badge>
        ) : null}
      </CardHeader>

      <CardContent>
        {error ? (
          <p className="text-label text-fg-3">{error}（跨市場配置 {MISSING}）</p>
        ) : !payload ? (
          <p className="text-label text-fg-3">載入中</p>
        ) : (
          <>
            <p className="text-label leading-relaxed text-fg-2">
              {payload.reason || MISSING}
            </p>

            {markets.length === 0 ? (
              <p className="mt-3 rounded-key border border-line px-3 py-2 text-label text-fg-3">
                沒有可用的跨市場權重（後端未回傳市場資料）。
              </p>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[520px] border-collapse text-label">
                  <caption className="sr-only">
                    各市場目標權重、目前權重、偏離與建議調整
                  </caption>
                  <thead>
                    <tr className="border-b border-line text-fg-3">
                      <th scope="col" className="py-1.5 pr-3 text-left font-medium">
                        市場
                      </th>
                      <th scope="col" className="py-1.5 pr-3 text-left font-medium">
                        權重（目標／目前）
                      </th>
                      <th scope="col" className="py-1.5 pr-3 text-right font-medium">
                        目標
                      </th>
                      <th scope="col" className="py-1.5 pr-3 text-right font-medium">
                        目前
                      </th>
                      <th scope="col" className="py-1.5 pr-3 text-right font-medium">
                        偏離
                      </th>
                      <th scope="col" className="py-1.5 text-right font-medium">
                        建議
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {markets.map((row) => {
                      const current = row.current_weight;
                      const target = row.target_weight;
                      const width = current === null ? 0 : Math.max(0, Math.min(100, current * 100));
                      const mark =
                        target === null ? null : Math.max(0, Math.min(100, target * 100));
                      const trade = row.suggested_trade;
                      return (
                        <tr key={row.market} className="border-b border-line last:border-b-0">
                          <td className="py-2 pr-3">
                            <span className="text-fg-2">{row.label}</span>
                            <span className="mono ml-1 text-fg-3">{row.symbol_count} 檔</span>
                          </td>
                          <td className="py-2 pr-3">
                            <div
                              className="relative h-1.5 w-32 overflow-hidden rounded-full bg-ink-800"
                              role="img"
                              aria-label={
                                row.label +
                                "：目標 " +
                                pct(target) +
                                "，目前 " +
                                pct(current)
                              }
                            >
                              <span
                                className={cn(
                                  "absolute inset-y-0 left-0 rounded-full",
                                  row.breach ? "bg-accent" : "bg-fg-3",
                                )}
                                style={{ width: width + "%" }}
                              />
                              {mark === null ? null : (
                                <span
                                  className="absolute inset-y-0 w-px bg-fg"
                                  style={{ left: mark + "%" }}
                                />
                              )}
                            </div>
                          </td>
                          <td className="mono tnum py-2 pr-3 text-right text-fg-3">
                            {pct(target)}
                          </td>
                          <td className="mono tnum py-2 pr-3 text-right text-fg">
                            {pct(current)}
                          </td>
                          <td
                            className={cn(
                              "mono tnum py-2 pr-3 text-right",
                              row.breach ? "text-accent" : "text-fg-2",
                            )}
                          >
                            {pp(row.drift)}
                          </td>
                          <td className="mono tnum py-2 text-right text-fg-3">
                            {trade === null || Math.abs(trade) < 0.0005
                              ? "－"
                              : (trade > 0 ? "加碼 " : "減碼 ") + num(Math.abs(trade) * 100, 2) + " pp"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <dl className="mono tnum mt-3 grid grid-cols-2 gap-x-4 gap-y-1 border-t border-line pt-2 text-label sm:grid-cols-4">
              <dt className="text-fg-3">模擬報酬</dt>
              <dd className="text-fg-2">
                {values.portfolio_return === undefined
                  ? MISSING
                  : pctSigned(values.portfolio_return)}
              </dd>
              <dt className="text-fg-3">最大回撤</dt>
              <dd className="text-fg-2">
                {values.max_drawdown === undefined
                  ? MISSING
                  : pctSigned(-Math.abs(values.max_drawdown))}
              </dd>
              <dt className="text-fg-3">再平衡次數</dt>
              <dd className="text-fg-2">
                {values.rebalance_count === undefined ? MISSING : values.rebalance_count}
              </dd>
              <dt className="text-fg-3">偏離門檻</dt>
              <dd className="text-fg-2">
                {values.drift_threshold === undefined
                  ? MISSING
                  : ppAbs(values.drift_threshold)}
              </dd>
            </dl>

            <p className="mt-2 text-label leading-relaxed text-fg-3">
              {payload.method || MISSING}
              {payload.data_from && payload.data_to
                ? "　資料期間 " +
                  formatDateTime(payload.data_from) +
                  " ～ " +
                  formatDateTime(payload.data_to) +
                  "。"
                : ""}
            </p>
            {payload.warnings.length > 0 ? (
              <ul className="mt-1 flex flex-col gap-0.5">
                {payload.warnings.map((item, index) => (
                  <li key={index} className="text-label text-fg-3">
                    注意：{item}
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="mono mt-2 text-label text-fg-3">{payload.disclaimer}</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
