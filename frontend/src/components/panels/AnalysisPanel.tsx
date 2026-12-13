import { useEffect, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "@radix-ui/react-icons";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { api } from "../../lib/api";
import { digitsOf, formatDateTime, num } from "../../lib/format";
import type { AnalysisConclusion, AnalysisPayload } from "../../types";

const MISSING = "尚未提供";
const DISCLAIMER = "輔助判讀・非投資建議；本專案不做自動下單。";

/** 後端給的 key 多半是英數字串；用 mono 顯示比較不會誤以為是中文名稱 */
const ASCII_KEY = /^[A-Za-z0-9_.-]+$/;

/** 偏向：偏多／偏空／中性／震盪 → 只在漲跌語意上著色 */
function stanceClass(stance: string): string {
  const text = stance.toLowerCase();
  if (text.includes("多") || text.includes("bull")) return "text-up";
  if (text.includes("空") || text.includes("bear")) return "text-down";
  return "text-fg-2";
}

/** metrics 的值：數字用等寬格式化，文字原樣，空值顯示「尚未提供」 */
function metricValue(value: number | string | null | undefined): string {
  if (value === null || value === undefined) return MISSING;
  if (typeof value === "string") return value.trim() === "" ? MISSING : value;
  return num(value, digitsOf(value));
}

export type AnalysisPanelProps = {
  symbol: string;
  /** 由外層面板控制收合時，設為 false 隱藏內部的收合按鈕 */
  showCollapse?: boolean;
  /** 預設 "1d" */
  interval?: string;
  /** 預設 300 */
  limit?: number;
  /** 變動時重新抓 */
  refreshKey?: number;
};

/**
 * 「分析」區塊：把趨勢、動能、波動、支撐壓力、量價關係整理成白話結論。
 * 每條結論都附「依據」與「反面條件（失效條件）」；數字全部來自 /api/analysis。
 */
export function AnalysisPanel({
  symbol,
  interval = "1d",
  limit = 300,
  refreshKey = 0,
  showCollapse = true,
}: AnalysisPanelProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [payload, setPayload] = useState<AnalysisPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!symbol) return;
    let alive = true;
    setLoading(true);
    setError(null);
    api
      .analysis(symbol, interval, limit)
      .then((data) => {
        if (!alive) return;
        setPayload(data as AnalysisPayload);
        setError(null);
      })
      .catch((err: unknown) => {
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
  }, [symbol, interval, limit, refreshKey]);

  const conclusions: AnalysisConclusion[] = Array.isArray(payload?.conclusions)
    ? payload.conclusions
    : [];
  const metrics: Record<string, number | string | null> =
    payload?.metrics && typeof payload.metrics === "object" ? payload.metrics : {};
  const metricEntries = Object.entries(metrics);

  const dataFrom = formatDateTime(payload?.data_from ?? null);
  const dataTo = formatDateTime(payload?.data_to ?? null);
  const computedAt = formatDateTime(payload?.computed_at ?? null);

  return (
    <Card className="rise">
      <CardHeader className="flex-wrap gap-3">
        <div className="flex min-w-0 flex-col">
          <CardTitle>分析</CardTitle>
          <CardDescription className="mono">
            {error
              ? "載入失敗"
              : loading && !payload
                ? "載入中"
                : [payload?.symbol ?? symbol, payload?.interval ?? interval]
                    .filter(Boolean)
                    .join(" · ") + (payload ? " · 計算時間 " + (computedAt === "—" ? MISSING : computedAt) : "")}
          </CardDescription>
        </div>

        {showCollapse ? (
          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            aria-expanded={!collapsed}
            className="t-fast flex items-center gap-1 rounded-[6px] px-2 py-1 text-label text-fg-3 hover:text-fg-2"
          >
            {collapsed ? <ChevronRightIcon aria-hidden className="size-3" /> : <ChevronDownIcon aria-hidden className="size-3" />}
            {collapsed ? "展開" : "收合"}
          </button>
        ) : null}
      </CardHeader>

      {!collapsed ? (
        <CardContent>
          <p className="mb-3 rounded-key bg-accent-soft px-3 py-2 text-label font-medium text-accent">
            {payload?.disclaimer?.trim() ? payload.disclaimer : DISCLAIMER}
          </p>

          {error ? (
            <p className="py-4 text-label text-fg-3">{error}（分析結論 {MISSING}）</p>
          ) : loading && !payload ? (
            <p className="py-4 text-label text-fg-3">載入中</p>
          ) : !payload ? (
            <p className="py-4 text-label text-fg-3">{MISSING}</p>
          ) : (
            <>
              <section className="rounded-key border border-line px-3 py-3">
                <h3 className="text-label font-bold text-fg-2">一句話總結</h3>
                <p className="mt-1 text-secondary leading-relaxed text-fg">
                  {payload.summary?.trim() ? payload.summary : MISSING}
                </p>
                <p className="mono tnum mt-2 text-label text-fg-3">
                  共 {num(payload.bars_used, 0)} 根 K 線，資料截至 {dataTo}
                  {dataFrom === "—" ? "" : "（起 " + dataFrom + "）"}
                  {" · 計算時間 "}
                  {computedAt === "—" ? MISSING : computedAt}
                </p>
              </section>

              {conclusions.length === 0 ? (
                <p className="mt-4 text-label text-fg-3">結論 {MISSING}</p>
              ) : (
                <ul className="mt-4 flex flex-col gap-3">
                  {conclusions.map((item, index) => {
                    const evidence = Array.isArray(item.evidence) ? item.evidence : [];
                    return (
                      <li
                        key={item.topic + "-" + index}
                        className="rounded-key border border-line px-3 py-3"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-body font-bold text-fg">
                            {item.topic?.trim() ? item.topic : MISSING}
                          </h3>
                          <span
                            className={"t-fast text-label font-bold " + stanceClass(item.stance ?? "")}
                          >
                            {item.stance?.trim() ? item.stance : MISSING}
                          </span>
                        </div>

                        <p className="mt-1 text-label leading-relaxed text-fg-2">
                          {item.text?.trim() ? item.text : MISSING}
                        </p>

                        {evidence.length > 0 ? (
                          <div className="mt-2">
                            <p className="text-label font-bold text-fg-3">依據</p>
                            <ul className="mt-1 space-y-1">
                              {evidence.map((line, i) => (
                                <li key={i} className="mono tnum text-label leading-relaxed text-fg-2">
                                  ・{line}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : (
                          <p className="mt-2 text-label text-fg-3">依據 {MISSING}</p>
                        )}

                        <p className="mt-2 text-label leading-relaxed text-fg-3">
                          反面條件（失效條件）：{item.invalidation?.trim() ? item.invalidation : MISSING}
                        </p>
                        <p className="mt-1 text-label leading-relaxed text-fg-3">
                          計算依據：{item.basis?.trim() ? item.basis : MISSING}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}

              <section className="mt-4 rounded-key border border-line px-3 py-3">
                <h3 className="text-label font-bold text-fg-2">原始數值</h3>
                {metricEntries.length === 0 ? (
                  <p className="mt-1 text-label text-fg-3">{MISSING}</p>
                ) : (
                  <dl className="mono tnum mt-2 grid grid-cols-1 gap-x-4 gap-y-1 text-label sm:grid-cols-2">
                    {metricEntries.map(([key, value]) => (
                      <div key={key} className="flex items-baseline gap-2">
                        <dt
                          className={
                            "shrink-0 text-fg-3 " + (ASCII_KEY.test(key) ? "mono" : "")
                          }
                        >
                          {key}
                        </dt>
                        <dd className="truncate text-fg-2">{metricValue(value)}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </section>
            </>
          )}
        </CardContent>
      ) : null}
    </Card>
  );
}
