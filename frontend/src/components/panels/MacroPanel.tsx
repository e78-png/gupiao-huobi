import { useEffect, useMemo, useState } from "react";
import ReactECharts from "echarts-for-react";
import * as echarts from "echarts/core";
import { BarChart, LineChart } from "echarts/charts";
import { GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { api } from "../../lib/api";
import { formatDateTime, num, signed, toneClass } from "../../lib/format";
import type { MacroPayload, MacroSeries } from "../../types";

echarts.use([
  LineChart,
  BarChart,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  CanvasRenderer,
]);

type Props = {
  refreshKey?: number;
};

const MISSING = "尚未提供";

const TOOLTIP_STYLE = {
  backgroundColor: "rgba(17, 20, 28, 0.96)",
  borderColor: "rgba(238, 240, 245, 0.16)",
  borderWidth: 1,
  textStyle: { color: "#eef0f5", fontSize: 12 },
};

/** 殖利率曲線的天期順序（由短到長）。 */
const TENORS: { id: string; label: string }[] = [
  { id: "DGS1MO", label: "1M" },
  { id: "DGS3MO", label: "3M" },
  { id: "DGS6MO", label: "6M" },
  { id: "DGS1", label: "1Y" },
  { id: "DGS2", label: "2Y" },
  { id: "DGS3", label: "3Y" },
  { id: "DGS5", label: "5Y" },
  { id: "DGS7", label: "7Y" },
  { id: "DGS10", label: "10Y" },
  { id: "DGS20", label: "20Y" },
  { id: "DGS30", label: "30Y" },
];

function digitsOr(s: MacroSeries | undefined, fallback: number): number {
  return typeof s?.digits === "number" ? s.digits : fallback;
}

/** 變化欄的單位：% 的變化是百分點，不重複標 %。 */
function changeUnit(unit: string): string {
  return unit === "%" ? "" : unit;
}

function cssVar(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function Sparkline({
  points,
  width = 84,
  height = 26,
}: {
  points: number[];
  width?: number;
  height?: number;
}) {
  if (points.length < 2) return null;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const step = width / (points.length - 1);
  const path = points
    .map((value, index) => {
      const x = index * step;
      const y = height - 2 - ((value - min) / span) * (height - 4);
      return `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const rising = points[points.length - 1] >= points[0];
  const stroke = rising
    ? cssVar("--color-up", "#e5484d")
    : cssVar("--color-down", "#4cc38a");
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="shrink-0"
      aria-hidden="true"
    >
      <path
        d={path}
        fill="none"
        stroke={stroke}
        strokeWidth="1.6"
        strokeLinejoin="round"
        strokeLinecap="round"
        opacity="0.9"
      />
    </svg>
  );
}

function SectionHead({ title, note }: { title: string; note: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <h3 className="text-body font-bold text-fg">{title}</h3>
      {note ? <p className="text-label text-fg-3">{note}</p> : null}
    </div>
  );
}

function Tile({
  s,
  small = false,
  badge,
}: {
  s: MacroSeries;
  small?: boolean;
  badge?: string;
}) {
  const digits = s.digits;
  const values = s.history
    .map((item) => item.value)
    .filter((item) => Number.isFinite(item));
  return (
    <div
      className="flex min-w-0 flex-col gap-1.5 rounded-control border border-line bg-ink-800/70 px-3 py-2.5"
      title={s.note + (s.source ? " · " + s.source : "")}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-label text-fg-2">{s.name}</span>
        {badge ? (
          <span className="shrink-0 rounded-key bg-accent-soft px-1.5 py-0.5 text-label text-accent">
            {badge}
          </span>
        ) : null}
        <span className="mono shrink-0 text-label text-fg-3">
          {s.latest_period ?? ""}
          {s.delay_days !== null && s.delay_days !== undefined
            ? ` · 落後${s.delay_days}天`
            : ""}
        </span>
      </div>
      <div className="flex items-end justify-between gap-2">
        <div className="mono tnum flex items-baseline gap-1 text-title font-semibold leading-none text-fg">
          {s.latest === null ? MISSING : num(s.latest, digits)}
          <span className="text-label font-normal text-fg-3">{s.unit}</span>
        </div>
        {!small ? <Sparkline points={values.slice(-56)} /> : null}
      </div>
      <div className="mono flex flex-wrap items-center gap-x-2 gap-y-0.5 text-label text-fg-3">
        <span className={toneClass(s.change)}>
          較前值 {s.change === null ? MISSING : signed(s.change, digits)}
          {s.change === null ? "" : " " + changeUnit(s.unit)}
        </span>
        {s.change_avg_3 !== null && s.frequency === "每月" ? (
          <span>3期均 {signed(s.change_avg_3, digits)}</span>
        ) : null}
        {s.change_yoy !== null ? (
          <span>一年前 {signed(s.change_yoy, digits)}</span>
        ) : null}
      </div>
    </div>
  );
}

function Kpi({
  label,
  value,
  unit,
  change,
  changeText,
  sub,
}: {
  label: string;
  value: string;
  unit: string;
  change: number | null;
  changeText: string;
  sub: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-control border border-line bg-ink-800/70 px-3 py-3">
      <span className="text-label text-fg-3">{label}</span>
      <div className="mono tnum flex items-baseline gap-1 text-display-sm font-semibold leading-none text-fg">
        {value}
        {unit ? <span className="text-label font-normal text-fg-3">{unit}</span> : null}
      </div>
      <div className="mono flex flex-wrap items-center gap-x-2 text-label text-fg-3">
        <span className={toneClass(change)}>{changeText}</span>
        <span>{sub}</span>
      </div>
    </div>
  );
}

/**
 * 美國總體經濟：殖利率曲線、利差與政策利率、就業市場、非農分項、國際能源價格。
 * 資料全部來自後端 FRED 快取，前端只組版與畫圖，不寫死任何數字。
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

  const byId = useMemo(() => {
    const map = new Map<string, MacroSeries>();
    for (const item of payload?.series ?? []) map.set(item.id, item);
    return map;
  }, [payload]);

  const grouped = useMemo(() => {
    const map = new Map<string, MacroSeries[]>();
    for (const item of payload?.series ?? []) {
      const list = map.get(item.group) ?? [];
      list.push(item);
      map.set(item.group, list);
    }
    return map;
  }, [payload]);

  const curveOption = useMemo(() => {
    if (!payload) return null;
    const accent = cssVar("--color-accent", "#d9a441");
    const fg2 = cssVar("--color-fg-2", "#a3a9b8");
    const fg3 = cssVar("--color-fg-3", "#7a8296");
    const lineStrong = cssVar("--color-line-strong", "rgba(238, 240, 245, 0.16)");
    const grid = cssVar("--color-grid", "rgba(238, 240, 245, 0.045)");
    const series = [
      {
        name: "最新",
        data: TENORS.map((t) => byId.get(t.id)?.latest ?? null),
        color: accent,
        width: 2.2,
        type: "solid" as const,
      },
      {
        name: "一個月前",
        data: TENORS.map((t) => byId.get(t.id)?.value_1m_ago ?? null),
        color: fg2,
        width: 1.3,
        type: "dashed" as const,
      },
      {
        name: "一年前",
        data: TENORS.map((t) => byId.get(t.id)?.value_1y_ago ?? null),
        color: "#7c8fb8",
        width: 1.3,
        type: "dotted" as const,
      },
    ];
    return {
      backgroundColor: "transparent",
      animation: false,
      grid: { left: 6, right: 14, top: 34, bottom: 4, containLabel: true },
      legend: {
        top: 0,
        right: 0,
        itemWidth: 16,
        itemHeight: 2,
        icon: "rect",
        textStyle: { color: fg3, fontSize: 11 },
      },
      tooltip: {
        trigger: "axis",
        ...TOOLTIP_STYLE,
        formatter: (params: unknown) => {
          const list = (Array.isArray(params) ? params : [params]) as {
            axisValue?: string;
            seriesName?: string;
            value?: number | null;
          }[];
          const head = list[0]?.axisValue ?? "";
          const rows = list.map((item) => {
            const value = typeof item.value === "number" ? item.value.toFixed(2) + "%" : "—";
            return item.seriesName + "：" + value;
          });
          return head + "<br/>" + rows.join("<br/>");
        },
      },
      xAxis: {
        type: "category",
        data: TENORS.map((t) => t.label),
        boundaryGap: false,
        axisLine: { lineStyle: { color: lineStrong } },
        axisTick: { show: false },
        axisLabel: { color: fg3, fontSize: 11 },
      },
      yAxis: {
        type: "value",
        scale: true,
        splitNumber: 4,
        axisLabel: { color: fg3, fontSize: 11, formatter: "{value}%" },
        splitLine: { lineStyle: { color: grid } },
      },
      series: series.map((item) => ({
        name: item.name,
        type: "line",
        smooth: 0.25,
        symbol: "circle",
        symbolSize: item.name === "最新" ? 6 : 4,
        connectNulls: true,
        data: item.data,
        lineStyle: { width: item.width, color: item.color, type: item.type },
        itemStyle: { color: item.color },
      })),
    };
  }, [payload, byId]);

  const sectorOption = useMemo(() => {
    if (!payload) return null;
    const sectors = (grouped.get("payrolls") ?? [])
      .filter((item) => item.change !== null)
      .slice()
      .sort((a, b) => (b.change ?? 0) - (a.change ?? 0));
    if (sectors.length === 0) return null;
    const fg2 = cssVar("--color-fg-2", "#a3a9b8");
    const fg3 = cssVar("--color-fg-3", "#7a8296");
    const lineStrong = cssVar("--color-line-strong", "rgba(238, 240, 245, 0.16)");
    const grid = cssVar("--color-grid", "rgba(238, 240, 245, 0.045)");
    const up = cssVar("--color-up", "#e5484d");
    const down = cssVar("--color-down", "#4cc38a");
    const ordered = sectors.slice().reverse();
    return {
      backgroundColor: "transparent",
      animation: false,
      grid: { left: 4, right: 18, top: 6, bottom: 4, containLabel: true },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        ...TOOLTIP_STYLE,
        formatter: (params: unknown) => {
          const list = (Array.isArray(params) ? params : [params]) as {
            name?: string;
            value?: number;
          }[];
          const first = list[0];
          const sector = sectors.find((item) => item.name === first?.name);
          const value = typeof first?.value === "number" ? first.value : 0;
          const total = sector?.latest === null || sector?.latest === undefined ? "—" : num(sector.latest, 0);
          return (
            (first?.name ?? "") +
            "<br/>月增：" +
            signed(value, 0) +
            " 千人<br/>就業人數：" +
            total +
            " 千人"
          );
        },
      },
      yAxis: {
        type: "category",
        data: ordered.map((item) => item.name),
        axisLine: { lineStyle: { color: lineStrong } },
        axisTick: { show: false },
        axisLabel: { color: fg2, fontSize: 11 },
      },
      xAxis: {
        type: "value",
        axisLabel: { color: fg3, fontSize: 11 },
        splitLine: { lineStyle: { color: grid } },
      },
      series: [
        {
          type: "bar",
          barWidth: 10,
          data: ordered.map((item) => ({
            value: item.change,
            itemStyle: {
              color: (item.change ?? 0) >= 0 ? up : down,
              borderRadius: (item.change ?? 0) >= 0 ? [0, 3, 3, 0] : [3, 0, 0, 3],
            },
          })),
        },
      ],
    };
  }, [payload, grouped]);

  const kpis = useMemo(() => {
    const dgs10 = byId.get("DGS10");
    const dgs2 = byId.get("DGS2");
    const effr = byId.get("EFFR");
    const unrate = byId.get("UNRATE");
    const payems = byId.get("PAYEMS");
    const wti = byId.get("DCOILWTICO");
    const brent = byId.get("DCOILBRENTEU");
    const spread =
      brent?.latest != null && wti?.latest != null
        ? Math.round((brent.latest - wti.latest) * 100) / 100
        : null;
    return { dgs10, dgs2, effr, unrate, payems, wti, brent, spread };
  }, [byId]);

  const groupOrder = useMemo(() => {
    const order = payload?.groups.map((g) => g.key) ?? [];
    for (const key of grouped.keys()) {
      if (!order.includes(key)) order.push(key);
    }
    return order;
  }, [payload, grouped]);

  const groupMeta = useMemo(() => {
    const map = new Map<string, { label: string; note: string }>();
    for (const g of payload?.groups ?? []) map.set(g.key, g);
    return map;
  }, [payload]);

  function renderGroup(key: string) {
    const items = grouped.get(key) ?? [];
    const meta = groupMeta.get(key) ?? { label: key, note: "" };
    if (items.length === 0) return null;

    if (key === "yield_curve") {
      return (
        <section key={key} className="flex flex-col gap-3">
          <SectionHead title={meta.label} note={meta.note} />
          <div className="rounded-control border border-line bg-ink-800/40 p-2">
            <div className="h-[240px] w-full">
              <ReactECharts
                echarts={echarts}
                option={curveOption}
                notMerge
                lazyUpdate
                style={{ height: "100%", width: "100%" }}
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
            {items.map((item) => (
              <Tile key={item.id} s={item} small />
            ))}
          </div>
        </section>
      );
    }

    if (key === "rates") {
      return (
        <section key={key} className="flex flex-col gap-3">
          <SectionHead title={meta.label} note={meta.note} />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {items.map((item) => {
              const inverted =
                (item.id === "T10Y2Y" || item.id === "T10Y3M") &&
                item.latest !== null &&
                item.latest < 0;
              return (
                <Tile key={item.id} s={item} badge={inverted ? "倒掛" : undefined} />
              );
            })}
          </div>
        </section>
      );
    }

    if (key === "employment") {
      return (
        <section key={key} className="flex flex-col gap-3">
          <SectionHead title={meta.label} note={meta.note} />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {items.map((item) => (
              <Tile key={item.id} s={item} />
            ))}
          </div>
        </section>
      );
    }

    if (key === "payrolls") {
      return (
        <section key={key} className="flex flex-col gap-3">
          <SectionHead title={meta.label} note={meta.note} />
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
            <div className="rounded-control border border-line bg-ink-800/40 p-2">
              <p className="px-2 pt-1 text-label text-fg-3">最新月增（千人）</p>
              <div className="h-[330px] w-full">
                {sectorOption ? (
                  <ReactECharts
                    echarts={echarts}
                    option={sectorOption}
                    notMerge
                    lazyUpdate
                    style={{ height: "100%", width: "100%" }}
                  />
                ) : (
                  <p className="p-3 text-label text-fg-3">{MISSING}</p>
                )}
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {items.map((item) => (
                <Tile key={item.id} s={item} small />
              ))}
            </div>
          </div>
        </section>
      );
    }

    if (key === "energy") {
      return (
        <section key={key} className="flex flex-col gap-3">
          <SectionHead title={meta.label} note={meta.note} />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {items.map((item) => (
              <Tile key={item.id} s={item} />
            ))}
            {kpis.spread !== null ? (
              <div
                className="flex min-w-0 flex-col gap-1.5 rounded-control border border-line bg-ink-800/70 px-3 py-2.5"
                title="Brent 減 WTI 的現貨價差；價差擴大通常代表非美供應偏緊。"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-label text-fg-2">Brent − WTI 價差</span>
                  <span className="mono shrink-0 text-label text-fg-3">
                    {kpis.brent?.latest_period ?? ""}
                  </span>
                </div>
                <div className="mono tnum flex items-baseline gap-1 text-title font-semibold leading-none text-fg">
                  {num(kpis.spread, 2)}
                  <span className="text-label font-normal text-fg-3">美元/桶</span>
                </div>
                <div className="mono text-label text-fg-3">
                  Brent {num(kpis.brent?.latest, 2)} − WTI {num(kpis.wti?.latest, 2)}
                </div>
              </div>
            ) : null}
          </div>
        </section>
      );
    }

    return (
      <section key={key} className="flex flex-col gap-3">
        <SectionHead title={meta.label} note={meta.note} />
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((item) => (
            <Tile key={item.id} s={item} />
          ))}
        </div>
      </section>
    );
  }

  return (
    <Card className="rise">
      <CardHeader className="flex-wrap gap-3">
        <div className="flex min-w-0 flex-col">
          <CardTitle>美國總體經濟</CardTitle>
          <CardDescription className="mono">
            {error
              ? "載入失敗"
              : payload
                ? payload.series.length +
                  " 個序列 · 殖利率曲線／就業／非農分項／能源 · 更新 " +
                  formatDateTime(payload.updated_at)
                : "載入中"}
          </CardDescription>
        </div>
      </CardHeader>

      <CardContent className="flex flex-col gap-7">
        {error ? (
          <p className="text-label text-fg-3">{error}（總體指標 {MISSING}）</p>
        ) : !payload ? (
          <p className="text-label text-fg-3">載入中…</p>
        ) : payload.series.length === 0 ? (
          <p className="text-label text-fg-3">尚未提供（排程器尚未抓到總體資料）</p>
        ) : (
          <>
            {/* 焦點摘要 */}
            <section className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
              <Kpi
                label="美國10年期殖利率"
                value={
                  kpis.dgs10
                    ? num(kpis.dgs10.latest, digitsOr(kpis.dgs10, 2))
                    : MISSING
                }
                unit="%"
                change={kpis.dgs10?.change ?? null}
                changeText={
                  kpis.dgs10?.change === null || kpis.dgs10?.change === undefined
                    ? MISSING
                    : signed(kpis.dgs10.change, digitsOr(kpis.dgs10, 2)) + " 百分點"
                }
                sub={kpis.dgs10?.latest_period ?? ""}
              />
              <Kpi
                label="聯邦基金有效利率"
                value={kpis.effr ? num(kpis.effr.latest, digitsOr(kpis.effr, 2)) : MISSING}
                unit="%"
                change={kpis.effr?.change ?? null}
                changeText={
                  kpis.effr?.change === null || kpis.effr?.change === undefined
                    ? MISSING
                    : signed(kpis.effr.change, digitsOr(kpis.effr, 2)) + " 百分點"
                }
                sub={kpis.effr?.latest_period ?? ""}
              />
              <Kpi
                label="失業率"
                value={
                  kpis.unrate ? num(kpis.unrate.latest, digitsOr(kpis.unrate, 1)) : MISSING
                }
                unit="%"
                change={kpis.unrate?.change ?? null}
                changeText={
                  kpis.unrate?.change === null || kpis.unrate?.change === undefined
                    ? MISSING
                    : signed(kpis.unrate.change, digitsOr(kpis.unrate, 1)) + " 百分點"
                }
                sub={
                  kpis.unrate?.latest_period
                    ? kpis.unrate.latest_period + "・月頻"
                    : ""
                }
              />
              <Kpi
                label="非農就業月增"
                value={
                  kpis.payems?.change === null || kpis.payems?.change === undefined
                    ? MISSING
                    : signed(kpis.payems.change, digitsOr(kpis.payems, 0))
                }
                unit="千人"
                change={kpis.payems?.change ?? null}
                changeText={
                  kpis.payems?.change_avg_3 === null ||
                  kpis.payems?.change_avg_3 === undefined
                    ? ""
                    : "3個月平均 " + signed(kpis.payems.change_avg_3, digitsOr(kpis.payems, 0))
                }
                sub={
                  kpis.payems?.latest === null || kpis.payems?.latest === undefined
                    ? ""
                    : "總數 " + num(kpis.payems.latest, digitsOr(kpis.payems, 0))
                }
              />
              <Kpi
                label="WTI 原油"
                value={kpis.wti ? num(kpis.wti.latest, digitsOr(kpis.wti, 2)) : MISSING}
                unit="美元/桶"
                change={kpis.wti?.change ?? null}
                changeText={
                  kpis.wti?.change === null || kpis.wti?.change === undefined
                    ? MISSING
                    : signed(kpis.wti.change, digitsOr(kpis.wti, 2))
                }
                sub={kpis.wti?.latest_period ?? ""}
              />
              <Kpi
                label="Brent 原油"
                value={kpis.brent ? num(kpis.brent.latest, digitsOr(kpis.brent, 2)) : MISSING}
                unit="美元/桶"
                change={kpis.brent?.change ?? null}
                changeText={
                  kpis.brent?.change === null || kpis.brent?.change === undefined
                    ? MISSING
                    : signed(kpis.brent.change, digitsOr(kpis.brent, 2))
                }
                sub={kpis.brent?.latest_period ?? ""}
              />
            </section>

            {groupOrder.map((key) => renderGroup(key))}

            <p className="border-t border-line pt-2 text-label leading-relaxed text-fg-3">
              {payload.note}
              {payload.sources.map((source) => (
                <span key={source.id} className="ml-2">
                  {source.label}
                </span>
              ))}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
