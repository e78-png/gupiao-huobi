import { useEffect, useState } from "react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { api } from "../../lib/api";
import { num, toneClass } from "../../lib/format";
import type { GlobalFlowPayload, TwFlowPayload, TwFlowRow } from "../../types";

type Props = {
  refreshKey?: number;
  /** 從行情頁點個股跳過來時带入的代號 */
  symbol?: string;
  /** 點表格某列時切到該股 */
  onPick?: (code: string) => void;
};

const MISSING = "尚無資料";

/** 億元：法人淨額原始單位是元，換算成易讀的億元。 */
function billions(value: number | null | undefined): string {
  if (value === null || value === undefined) return MISSING;
  return num(value / 1e8, 2) + " 億";
}

function valueClass(value: number | null | undefined): string {
  if (value === null || value === undefined) return "text-muted-foreground";
  if (value > 0) return "text-emerald-500";
  if (value < 0) return "text-rose-500";
  return "text-secondary-foreground";
}

function Sparkline({ points }: { points: { point: string; value: number }[] }) {
  const values = points.map((item) => item.value).filter((item) => Number.isFinite(item));
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const width = 120;
  const height = 28;
  const step = width / (values.length - 1);
  const path = values
    .map((value, index) => {
      const x = index * step;
      const y = height - ((value - min) / span) * height;
      return `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="text-muted-foreground"
      aria-hidden="true"
    >
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

/** 全球資金流：美國利率／匯率／VIX（FRED）＋恐懼貪婪＋加密資金費率。 */
export function GlobalFlowCard({ refreshKey = 0 }: { refreshKey?: number }) {
  const [payload, setPayload] = useState<GlobalFlowPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .globalFlow()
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
    <Card className="rise" data-tour="flow-global">
      <CardHeader className="flex-wrap gap-3">
        <div className="flex min-w-0 flex-col">
          <CardTitle>全球資金流</CardTitle>
          <CardDescription className="mono">
            {error
              ? "載入失敗"
              : payload
                ? payload.fred.length + " 個總經序列"
                : "載入中"}
          </CardDescription>
        </div>
        {payload?.fear_greed ? (
          <span className="mono text-sm">
            恐懼貪婪 {payload.fear_greed.value}（{payload.fear_greed.label}）
          </span>
        ) : null}
        {payload?.funding ? (
          <span className="mono text-sm">
            {payload.funding.label} 資金費率 {num(payload.funding.value * 100, 4)}%
          </span>
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {error ? <p className="text-sm text-rose-500">{error}</p> : null}
        {payload?.errors?.length ? (
          <p className="text-xs text-amber-500">{payload.errors.join("；")}</p>
        ) : null}
        {payload?.fred.map((series) => (
          <div
            key={series.id}
            className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-2 last:border-0"
          >
            <div className="flex min-w-0 flex-col">
              <span className="text-sm">{series.name}</span>
              <span className="mono text-xs text-muted-foreground">
                {series.as_of ?? MISSING}
                {series.note ? " · " + series.note : ""}
              </span>
            </div>
            <div className="flex items-center gap-4">
              <Sparkline points={series.history} />
              <div className="flex flex-col items-end">
                <span className="mono text-sm">{num(series.latest, 2)}</span>
                <span className={"mono text-xs " + toneClass(series.change)}>
                  {series.change === null
                    ? MISSING
                    : (series.change > 0 ? "+" : "") + num(series.change, 2)}
                </span>
              </div>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function FlowTable({ rows, onPick }: { rows: TwFlowRow[]; onPick: (code: string) => void }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr className="border-b border-line">
            <th className="py-2 pr-3 text-left">代號</th>
            <th className="py-2 pr-3 text-left">名稱</th>
            <th className="py-2 pr-3 text-right">外資</th>
            <th className="py-2 pr-3 text-right">投信</th>
            <th className="py-2 pr-3 text-right">自營</th>
            <th className="py-2 pr-3 text-right">合計</th>
            <th className="py-2 pr-3 text-right">融資</th>
            <th className="py-2 text-right">PE</th>
          </tr>
        </thead>
        <tbody className="mono">
          {rows.map((row, index) => (
            <tr
              key={row.code + ":" + index}
              onClick={() => onPick(row.code)}
              className="t-fast cursor-pointer border-b border-line/60 hover:bg-muted/40"
            >
              <td className="py-1.5 pr-3">{row.code}</td>
              <td className="max-w-[9rem] truncate py-1.5 pr-3 font-sans">{row.name ?? "-"}</td>
              <td className={"py-1.5 pr-3 text-right " + valueClass(row.foreign_net)}>
                {billions(row.foreign_net)}
              </td>
              <td className={"py-1.5 pr-3 text-right " + valueClass(row.trust_net)}>
                {billions(row.trust_net)}
              </td>
              <td className={"py-1.5 pr-3 text-right " + valueClass(row.dealer_net)}>
                {billions(row.dealer_net)}
              </td>
              <td className={"py-1.5 pr-3 text-right " + valueClass(row.total_net)}>
                {billions(row.total_net)}
              </td>
              <td className="py-1.5 pr-3 text-right">{num(row.margin_balance, 0)}</td>
              <td className="py-1.5 text-right">{num(row.pe, 2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 台股三大法人資金流：全市排名，或單一股票的歷史。 */
export function TwFlowCard({ refreshKey = 0, symbol, onPick = () => {} }: Props) {
  const [payload, setPayload] = useState<TwFlowPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .twFlow(symbol || null)
      .then((data) => {
        if (!alive) return;
        setPayload(data);
        setError(null);
      })
      .catch((err) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [refreshKey, symbol]);

  const rows = payload?.rows ?? payload?.history ?? [];

  return (
    <Card className="rise" data-tour="flow-tw">
      <CardHeader className="flex-wrap gap-3">
        <div className="flex min-w-0 flex-col">
          <CardTitle>
            台股資金流{symbol ? " · " + (payload?.name ?? symbol) : ""}
          </CardTitle>
          <CardDescription className="mono">
            {error ? "載入失敗" : loading ? "載入中" : (payload?.trade_date ?? MISSING)}
          </CardDescription>
        </div>
        {payload?.note ? (
          <span className="text-xs text-muted-foreground">{payload.note}</span>
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {error ? <p className="text-sm text-rose-500">{error}</p> : null}
        {!error && !loading && rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            尚無資料。後端排程會在新交易日自動抓取。
          </p>
        ) : null}
        {rows.length > 0 ? (
          <FlowTable rows={rows} onPick={onPick} />
        ) : null}
      </CardContent>
    </Card>
  );
}