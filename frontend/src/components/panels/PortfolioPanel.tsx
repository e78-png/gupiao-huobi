import { useEffect, useState } from "react";
import { ChevronDownIcon } from "@radix-ui/react-icons";

import { Badge } from "../ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";
import { formatDateTime, num } from "../../lib/format";
import type { PortfolioPayload } from "../../types";

const MISSING = "尚未提供";

const MARKET_COLOR: Record<string, string> = {
  twse: "#d96c4e",
  us: "#7c6cf0",
  crypto: "#d9a441",
  gold: "#e0c068",
};

function marketColor(market: string): string {
  return MARKET_COLOR[market] ?? "#8a93a6";
}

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

function signedTone(value: number | null | undefined): "up" | "down" | undefined {
  if (value === null || value === undefined || !Number.isFinite(value) || value === 0) return undefined;
  return value > 0 ? "up" : "down";
}

function StatTile({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: "up" | "down";
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-control border border-line bg-ink-900/70 px-3 py-2">
      <span className="truncate text-label text-fg-3">{label}</span>
      <span
        className={cn(
          "mono tnum truncate text-title font-bold leading-tight",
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
  const computed = payload ? formatDateTime(payload.computed_at) : "—";

  return (
    <Card className="rise" data-tour="strategy-portfolio">
      <CardHeader className="flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-col">
          <CardTitle>跨市場配置</CardTitle>
          <p className="mono mt-0.5 text-label text-fg-3">
            {error
              ? "載入失敗"
              : payload
                ? (payload.name ?? MISSING) +
                  " · 共同交易日 " +
                  (windowBars === null ? MISSING : windowBars) +
                  " 天 · 計算時間 " +
                  (computed === "—" ? MISSING : computed)
                : "載入中"}
          </p>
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
          <div className="flex flex-col gap-4">
            <p
              className={cn(
                "rounded-control border px-3 py-2 text-body leading-relaxed",
                breach
                  ? "border-accent/40 bg-accent-soft/40 text-fg"
                  : "border-line bg-ink-900/60 text-fg-2",
              )}
            >
              {payload.reason || MISSING}
            </p>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
              <StatTile
                label="模擬報酬"
                value={
                  values.portfolio_return === undefined
                    ? MISSING
                    : pctSigned(values.portfolio_return)
                }
                sub={windowBars === null ? undefined : "近 " + windowBars + " 個共同交易日"}
                tone={signedTone(values.portfolio_return)}
              />
              <StatTile
                label="最大回撤"
                value={
                  values.max_drawdown === undefined
                    ? MISSING
                    : pctSigned(-Math.abs(values.max_drawdown))
                }
                sub="期間最深跌幅"
                tone={values.max_drawdown === undefined ? undefined : "down"}
              />
              <StatTile
                label="再平衡次數"
                value={values.rebalance_count === undefined ? MISSING : String(values.rebalance_count)}
                sub="偏離超標觸發"
              />
              <StatTile
                label="偏離門檻"
                value={
                  values.drift_threshold === undefined ? MISSING : ppAbs(values.drift_threshold)
                }
                sub="超過即判定需再平衡"
              />
            </div>

            {markets.length === 0 ? (
              <p className="rounded-key border border-line px-3 py-2 text-label text-fg-3">
                沒有可用的跨市場權重（後端未回傳市場資料）。
              </p>
            ) : (
              <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-label font-medium text-fg-2">各市場權重（目前 vs 目標）</h3>
                  <span className="text-label text-fg-3">白線＝目標位置</span>
                </div>

                {/* 組合目前權重堆疊圖：把各市場占比濃縮成一條帶狀圖 */}
                <div
                  className="flex h-2.5 w-full overflow-hidden rounded-full bg-ink-800"
                  role="img"
                  aria-label={"目前權重組成：" + markets.map((row) => row.label + " " + pct(row.current_weight)).join("，")}
                >
                  {markets.map((row) => {
                    const share = row.current_weight === null ? 0 : Math.max(0, row.current_weight * 100);
                    return (
                      <span
                        key={row.market}
                        title={row.label + " " + pct(row.current_weight)}
                        style={{
                          width: share + "%",
                          backgroundColor: marketColor(row.market),
                          opacity: row.breach ? 1 : 0.82,
                        }}
                      />
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  {markets.map((row) => {
                    const current = row.current_weight;
                    const target = row.target_weight;
                    const width =
                      current === null ? 0 : Math.max(0, Math.min(100, current * 100));
                    const mark =
                      target === null ? null : Math.max(0, Math.min(100, target * 100));
                    const trade = row.suggested_trade;
                    const color = marketColor(row.market);
                    return (
                      <article
                        key={row.market}
                        className={cn(
                          "relative flex flex-col gap-2 overflow-hidden rounded-panel border bg-ink-900/60 p-3.5",
                          row.breach ? "border-accent/50" : "border-line",
                        )}
                      >
                        <span
                          aria-hidden
                          className="absolute inset-y-0 left-0 w-[3px]"
                          style={{ backgroundColor: color }}
                        />
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              aria-hidden
                              className="size-2 shrink-0 rounded-full"
                              style={{ backgroundColor: color }}
                            />
                            <div className="min-w-0">
                              <div className="truncate text-body font-medium text-fg">{row.label}</div>
                              <div className="mono text-label text-fg-3">{row.symbol_count} 檔標的</div>
                            </div>
                          </div>
                          {row.breach ? (
                            <Badge variant="accent">超標</Badge>
                          ) : (
                            <span className="text-label text-fg-3">門檻內</span>
                          )}
                        </div>

                        <div className="flex items-end justify-between gap-2">
                          <span className="mono tnum text-display-sm font-bold leading-none text-fg">
                            {pct(current)}
                          </span>
                          <span
                            className={cn(
                              "mono tnum rounded-key border px-1.5 py-0.5 text-label",
                              row.breach
                                ? "border-accent/50 bg-accent-soft/50 text-accent"
                                : "border-line text-fg-2",
                            )}
                          >
                            {pp(row.drift)}
                          </span>
                        </div>

                        <div
                          className="relative h-2 w-full overflow-hidden rounded-full bg-ink-800"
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
                            className="absolute inset-y-0 left-0 rounded-full"
                            style={{ width: width + "%", backgroundColor: color }}
                          />
                          {mark === null ? null : (
                            <span
                              className="absolute inset-y-0 w-px bg-fg"
                              style={{ left: mark + "%" }}
                            />
                          )}
                        </div>

                        <dl className="mono tnum grid grid-cols-2 gap-x-2 gap-y-0.5 text-label">
                          <dt className="text-fg-3">目標</dt>
                          <dd className="text-right text-fg-2">{pct(target)}</dd>
                          <dt className="text-fg-3">期間報酬</dt>
                          <dd
                            className={cn(
                              "text-right",
                              signedTone(row.window_return) === "up"
                                ? "text-up"
                                : signedTone(row.window_return) === "down"
                                  ? "text-down"
                                  : "text-fg-2",
                            )}
                          >
                            {row.window_return === null
                              ? MISSING
                              : pctSigned(row.window_return)}
                          </dd>
                          <dt className="text-fg-3">建議</dt>
                          <dd className="text-right text-fg">
                            {trade === null || Math.abs(trade) < 0.0005
                              ? "－"
                              : (trade > 0 ? "加碼 " : "減碼 ") +
                                num(Math.abs(trade) * 100, 2) +
                                " pp"}
                          </dd>
                        </dl>
                      </article>
                    );
                  })}
                </div>
              </div>
            )}

            <details className="group rounded-control border border-line bg-ink-900/40">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-label text-fg-2 hover:text-fg [&::-webkit-details-marker]:hidden">
                <span>方法、資料期間與免責聲明</span>
                <ChevronDownIcon className="size-3.5 transition-transform group-open:rotate-180" />
              </summary>
              <div className="flex flex-col gap-1 border-t border-line px-3 py-2">
                <p className="text-label leading-relaxed text-fg-3">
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
                  <ul className="flex flex-col gap-0.5">
                    {payload.warnings.map((item, index) => (
                      <li key={index} className="text-label text-fg-3">
                        注意：{item}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <p className="mono text-label text-fg-3">{payload.disclaimer}</p>
              </div>
            </details>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
