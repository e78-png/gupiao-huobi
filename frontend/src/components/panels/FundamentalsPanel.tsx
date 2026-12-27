import { useEffect, useState } from "react";

import { api } from "../../lib/api";
import { num, signed, toneClass } from "../../lib/format";
import type {
  FinancialRow,
  FundamentalsPayload,
  MonthlyRevenueRow,
} from "../../types";

type Props = {
  symbol: string;
  market: string;
  refreshKey?: number;
};

const MISSING = "尚未提供";

function Metric({
  label,
  value,
  sub,
  className,
}: {
  label: string;
  value: string;
  sub?: string;
  className?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-[8px] border border-line bg-ink-800/50 px-2.5 py-2">
      <span className="text-label text-fg-3">{label}</span>
      <span className={"mono truncate text-secondary " + (className ?? "text-fg")}>{value}</span>
      {sub ? <span className="truncate text-label text-fg-3">{sub}</span> : null}
    </div>
  );
}

function percent(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return num(value, 2) + "%";
}

function changePercent(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return signed(value, 2) + "%";
}

function SectionTitle({ title, note }: { title: string; note?: string | null }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="text-secondary font-bold text-fg">{title}</h3>
      {note ? <span className="text-label text-fg-3">{note}</span> : null}
    </div>
  );
}

function RevenueHistory({ rows }: { rows: MonthlyRevenueRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-label">
        <thead className="text-fg-3">
          <tr className="border-b border-line">
            <th className="py-1.5 pr-3 text-left font-medium">月份</th>
            <th className="py-1.5 pr-3 text-right font-medium">當月營收（億）</th>
            <th className="py-1.5 pr-3 text-right font-medium">月增</th>
            <th className="py-1.5 pr-3 text-right font-medium">年增</th>
            <th className="py-1.5 pr-3 text-right font-medium">累計營收（億）</th>
            <th className="py-1.5 text-right font-medium">累計年增</th>
          </tr>
        </thead>
        <tbody className="mono">
          {rows.map((row) => (
            <tr key={row.period} className="border-b border-line/60 last:border-0">
              <td className="py-1.5 pr-3 text-left">{row.period}</td>
              <td className="py-1.5 pr-3 text-right">{num(row.revenue_billion, 2)}</td>
              <td className={"py-1.5 pr-3 text-right " + toneClass(row.mom_pct)}>
                {changePercent(row.mom_pct)}
              </td>
              <td className={"py-1.5 pr-3 text-right " + toneClass(row.yoy_pct)}>
                {changePercent(row.yoy_pct)}
              </td>
              <td className="py-1.5 pr-3 text-right">{num(row.cum_revenue_billion, 2)}</td>
              <td className={"py-1.5 text-right " + toneClass(row.cum_yoy_pct)}>
                {changePercent(row.cum_yoy_pct)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FinancialHistory({ rows }: { rows: FinancialRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[720px] text-label">
        <thead className="text-fg-3">
          <tr className="border-b border-line">
            <th className="py-1.5 pr-3 text-left font-medium">期間</th>
            <th className="py-1.5 pr-3 text-right font-medium">營收（億）</th>
            <th className="py-1.5 pr-3 text-right font-medium">毛利率</th>
            <th className="py-1.5 pr-3 text-right font-medium">營益率</th>
            <th className="py-1.5 pr-3 text-right font-medium">淨利率</th>
            <th className="py-1.5 pr-3 text-right font-medium">EPS（元）</th>
            <th className="py-1.5 pr-3 text-right font-medium">ROE 年化</th>
            <th className="py-1.5 pr-3 text-right font-medium">負債比</th>
            <th className="py-1.5 text-right font-medium">每股淨值</th>
          </tr>
        </thead>
        <tbody className="mono">
          {rows.map((row) => (
            <tr
              key={row.period}
              title={row.period_label}
              className="border-b border-line/60 last:border-0"
            >
              <td className="py-1.5 pr-3 text-left">{row.period}</td>
              <td className="py-1.5 pr-3 text-right">{num(row.revenue_billion, 2)}</td>
              <td className="py-1.5 pr-3 text-right">{percent(row.gross_margin_pct)}</td>
              <td className="py-1.5 pr-3 text-right">{percent(row.operating_margin_pct)}</td>
              <td className="py-1.5 pr-3 text-right">{percent(row.net_margin_pct)}</td>
              <td className="py-1.5 pr-3 text-right">{num(row.eps, 2)}</td>
              <td className="py-1.5 pr-3 text-right">{percent(row.roe_annualized_pct)}</td>
              <td className="py-1.5 pr-3 text-right">{percent(row.debt_ratio_pct)}</td>
              <td className="py-1.5 text-right">{num(row.book_value_per_share, 2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 基本面：估值快照＋台股月營收與季度財報關鍵指標。 */
export function FundamentalsPanel({ symbol, market, refreshKey = 0 }: Props) {
  const [payload, setPayload] = useState<FundamentalsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!symbol) {
      setPayload(null);
      setError(null);
      return;
    }
    let alive = true;
    setLoading(true);
    api
      .fundamentals(symbol)
      .then((data) => {
        if (!alive) return;
        setPayload(data);
        setError(null);
      })
      .catch((err) => {
        if (!alive) return;
        setPayload(null);
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [symbol, market, refreshKey]);

  if (loading && !payload) {
    return <p className="px-3 py-3 text-label text-fg-3">載入基本面資料中…</p>;
  }

  if (error) {
    return (
      <div className="px-3 py-3">
        <p className="text-label text-rose-500">{error}</p>
      </div>
    );
  }

  if (!payload) {
    return <p className="px-3 py-3 text-label text-fg-3">尚未選擇標的</p>;
  }

  const fund = payload.fundamentals;
  const peer = payload.peer_table;
  const revenue = payload.monthly_revenue;
  const financials = payload.financials;
  const latestRevenue = revenue?.latest ?? null;
  const latestFin = financials?.latest ?? null;
  const finNotes = financials?.notes ?? [];

  return (
    <div className="flex flex-col gap-4 px-3 py-3" data-tour="fundamentals">
      <div className="flex flex-col gap-2">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-3">
          <Metric
            label="本益比 PE"
            value={fund.pe === null ? MISSING : num(fund.pe, 2)}
            sub={
              peer?.median_pe === null || peer?.median_pe === undefined
                ? undefined
                : "同市場中位數 " + num(peer.median_pe, 2)
            }
          />
          <Metric
            label="股息殖利率"
            value={fund.dividend_yield === null ? MISSING : num(fund.dividend_yield, 2) + "%"}
            sub={
              peer?.median_dividend_yield === null ||
              peer?.median_dividend_yield === undefined
                ? undefined
                : "中位數 " + num(peer.median_dividend_yield, 2) + "%"
            }
          />
          <Metric
            label="股價淨值比 PB"
            value={fund.pb === null ? MISSING : num(fund.pb, 2)}
            sub={fund.as_of ? "資料日期 " + fund.as_of : undefined}
          />
        </div>
        <p className="text-label text-fg-3">
          {fund.source ??
            (fund.pe === null && fund.dividend_yield === null && fund.pb === null
              ? "尚未取得估值快照（本益比／殖利率／淨值比）；以下為官方月營收與季報資料。"
              : MISSING)}
          {peer?.count && fund.source ? "｜同市場 " + peer.count + " 檔比較" : ""}
        </p>
      </div>

      <div className="flex flex-col gap-2 border-t border-line pt-3">
        <SectionTitle
          title="月營收"
          note={
            revenue?.available && latestRevenue
              ? latestRevenue.period +
                (latestRevenue.as_of ? "｜出表 " + latestRevenue.as_of : "")
              : undefined
          }
        />
        {!revenue?.available || !latestRevenue ? (
          <p className="text-label text-fg-3">
            {revenue?.note ?? "月營收尚無資料。"}
          </p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              <Metric
                label="當月營收（億元）"
                value={num(latestRevenue.revenue_billion, 2)}
              />
              <Metric
                label="月增率"
                value={changePercent(latestRevenue.mom_pct)}
                className={toneClass(latestRevenue.mom_pct)}
              />
              <Metric
                label="年增率"
                value={changePercent(latestRevenue.yoy_pct)}
                className={toneClass(latestRevenue.yoy_pct)}
              />
              <Metric
                label="累計營收（億元）"
                value={num(latestRevenue.cum_revenue_billion, 2)}
              />
              <Metric
                label="累計年增"
                value={changePercent(latestRevenue.cum_yoy_pct)}
                className={toneClass(latestRevenue.cum_yoy_pct)}
              />
            </div>
            <RevenueHistory rows={revenue.history} />
            <p className="text-label text-fg-3">
              {latestRevenue.source ?? revenue.sources?.[0]?.label ?? MISSING}
              {revenue.note ? "｜" + revenue.note : ""}
            </p>
          </>
        )}
      </div>

      <div className="flex flex-col gap-2 border-t border-line pt-3">
        <SectionTitle
          title="季度財報關鍵指標"
          note={
            financials?.available && latestFin
              ? latestFin.period_label +
                (latestFin.statement_label ? "｜" + latestFin.statement_label : "")
              : undefined
          }
        />
        {!financials?.available || !latestFin ? (
          <p className="text-label text-fg-3">
            {financials?.note ?? "季度財報關鍵指標尚無資料。"}
          </p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Metric label="營收（億元）" value={num(latestFin.revenue_billion, 2)} />
              <Metric label="毛利率" value={percent(latestFin.gross_margin_pct)} />
              <Metric label="營益率" value={percent(latestFin.operating_margin_pct)} />
              <Metric label="淨利率" value={percent(latestFin.net_margin_pct)} />
              <Metric label="EPS（元）" value={num(latestFin.eps, 2)} />
              <Metric label="ROE（年化）" value={percent(latestFin.roe_annualized_pct)} />
              <Metric label="負債比" value={percent(latestFin.debt_ratio_pct)} />
              <Metric
                label="每股淨值（元）"
                value={num(latestFin.book_value_per_share, 2)}
              />
            </div>
            <FinancialHistory rows={financials.history} />
            <div className="flex flex-col gap-1 text-label text-fg-3">
              {finNotes.map((note) => (
                <p key={note}>{note}</p>
              ))}
              {financials.formula ? <p>{financials.formula}</p> : null}
              <p>
                {latestFin.source ?? financials.sources?.[0]?.label ?? MISSING}
                {financials.note ? "｜" + financials.note : ""}
              </p>
            </div>
          </>
        )}
      </div>

      <p className="border-t border-line pt-2 text-label text-fg-3">
        {payload.disclaimer}
      </p>
    </div>
  );
}
