import { useState } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "@radix-ui/react-icons";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { digitsOf, formatDateTime, num } from "../../lib/format";
import type { Bar, Indicators } from "../../types";

const MISSING = "尚未提供";

/** 明細表最多顯示的筆數 */
const MAX_ROWS = 8;

const TITLE: Record<string, string> = {
  ma: "均線 MA",
  macd: "MACD",
  kdj: "KDJ",
  rsi: "RSI 相對強弱",
};

type Series = {
  /** 欄位 key */
  key: string;
  /** 欄位標題 */
  label: string;
  values: (number | null)[];
};

/** 取出某個指標的所有欄位；資料形狀由 Indicators 定義 */
function seriesOf(indicators: Indicators, id: string): Series[] {
  if (id === "ma") {
    const ma = indicators.ma ?? {};
    return Object.entries(ma).map(([key, values]) => ({
      key,
      label: key,
      values: Array.isArray(values) ? values : [],
    }));
  }
  if (id === "rsi") {
    const rsi = indicators.rsi ?? {};
    return Object.entries(rsi).map(([key, values]) => ({
      key,
      label: key,
      values: Array.isArray(values) ? values : [],
    }));
  }
  if (id === "macd") {
    const macd = indicators.macd;
    if (!macd) return [];
    return [
      { key: "dif", label: "DIF", values: Array.isArray(macd.dif) ? macd.dif : [] },
      { key: "dea", label: "DEA", values: Array.isArray(macd.dea) ? macd.dea : [] },
      { key: "hist", label: "柱狀", values: Array.isArray(macd.hist) ? macd.hist : [] },
    ];
  }
  if (id === "kdj") {
    const kdj = indicators.kdj;
    if (!kdj) return [];
    return [
      { key: "k", label: "K", values: Array.isArray(kdj.k) ? kdj.k : [] },
      { key: "d", label: "D", values: Array.isArray(kdj.d) ? kdj.d : [] },
      { key: "j", label: "J", values: Array.isArray(kdj.j) ? kdj.j : [] },
    ];
  }
  return [];
}

function cellValue(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return num(value, digitsOf(value));
}

export type IndicatorDetailTableProps = {
  indicators: Indicators | null;
  /** 被移到明細表的指標 id（例如 ["macd","kdj"]） */
  detailIndicatorIds: string[];
  /** K 線（用來對齊時間；索引與指標序列一致） */
  bars?: Bar[];
};

/**
 * 指標明細表：使用者開啟的指標超過兩個時，圖上只畫兩個，
 * 其餘指標的數值收到這張表裡（每個指標顯示最後幾筆，對齊 K 線時間）。
 */
export function IndicatorDetailTable({
  indicators,
  detailIndicatorIds,
  bars = [],
}: IndicatorDetailTableProps) {
  const [collapsed, setCollapsed] = useState(false);

  if (detailIndicatorIds.length === 0) return null;

  const sections = detailIndicatorIds.map((id) => {
    const series = indicators ? seriesOf(indicators, id) : [];
    const length = series.reduce((max, item) => Math.max(max, item.values.length), 0);
    const start = Math.max(0, length - MAX_ROWS);
    const indexes: number[] = [];
    for (let i = start; i < length; i++) indexes.push(i);
    return { id, series, length, indexes };
  });

  const withData = sections.filter((section) => section.length > 0).length;

  return (
    <Card className="rise">
      <CardHeader className="flex-wrap gap-3">
        <div className="flex min-w-0 flex-col">
          <CardTitle>指標明細</CardTitle>
          <CardDescription className="mono">
            {detailIndicatorIds.length + " 個指標移出圖表"}
            {indicators ? " · 有資料 " + withData + " 個" : " · " + MISSING}
          </CardDescription>
        </div>

        <button
          type="button"
          onClick={() => setCollapsed((prev) => !prev)}
          aria-expanded={!collapsed}
          className="t-fast flex items-center gap-1 rounded-[6px] px-2 py-1 text-label text-fg-3 hover:text-fg-2"
        >
          {collapsed ? <ChevronRightIcon aria-hidden className="size-3" /> : <ChevronDownIcon aria-hidden className="size-3" />}
          {collapsed ? "展開" : "收合"}
        </button>
      </CardHeader>

      {!collapsed ? (
        <CardContent>
          {!indicators ? (
            <p className="py-2 text-label text-fg-3">{MISSING}</p>
          ) : (
            <div className="flex flex-col gap-4">
              {sections.map((section) => (
                <section key={section.id}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-label font-bold text-fg-2">
                      {TITLE[section.id] ?? section.id}
                    </h3>
                    <p className="mono text-label text-fg-3">
                      {section.length === 0
                        ? MISSING
                        : "共 " + section.length + " 筆，顯示最後 " + section.indexes.length + " 筆"}
                    </p>
                  </div>

                  {section.length === 0 ? (
                    <p className="mt-1 text-label text-fg-3">{MISSING}</p>
                  ) : (
                    <>
                      {/* 最新一筆摘要 */}
                      <p className="mono tnum mt-1 flex flex-wrap gap-x-4 gap-y-1 text-label text-fg-2">
                        {section.series.map((item) => (
                          <span key={item.key}>
                            <span className="text-fg-3">{item.label}</span>{" "}
                            {cellValue(item.values[section.length - 1])}
                          </span>
                        ))}
                      </p>

                      <div className="scroll-area scroll-compact mt-2 max-h-[280px] overflow-auto" data-scroll-area="indicator-table">
                        <table className="w-full border-collapse text-label">
                          <thead className="sticky top-0 bg-ink-900">
                            <tr className="border-b border-line text-left text-label text-fg-3">
                              <th className="py-1 pr-3 font-medium">時間</th>
                              {section.series.map((item) => (
                                <th key={item.key} className="py-1 pr-3 font-medium">
                                  {item.label}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {[...section.indexes].reverse().map((index) => (
                              <tr key={index} className="border-b border-line last:border-b-0">
                                <td className="mono tnum py-1 pr-3 text-fg-2">
                                  {bars[index] ? formatDateTime(bars[index].ts) : "—"}
                                </td>
                                {section.series.map((item) => (
                                  <td key={item.key} className="mono tnum py-1 pr-3 text-fg-2">
                                    {cellValue(item.values[index])}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </section>
              ))}
            </div>
          )}
        </CardContent>
      ) : null}
    </Card>
  );
}
