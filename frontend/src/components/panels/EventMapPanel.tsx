import { useEffect, useMemo, useState } from "react";
import ReactECharts from "echarts-for-react";
import * as echarts from "echarts/core";
import { MapChart, ScatterChart } from "echarts/charts";
import { GeoComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { formatDateTime } from "../../lib/format";
import { CHART_TOOLTIP } from "../../lib/chartTooltip";
import type { EventItem, EventsPayload } from "../../types";
import { ItemInsightDialog, type InsightItem } from "./ItemInsightDialog";

echarts.use([MapChart, ScatterChart, GeoComponent, TooltipComponent, CanvasRenderer]);

const MAP_NAME = "world";
const MISSING = "尚未提供";

/** 世界底圖：Natural Earth 110m（public domain），已瘦身為 ECharts registerMap 需要的欄位 */
const MAP_URL = new URL("../../data/world-110m.json", import.meta.url).href;

let mapReady = false;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

type Props = {
  payload: EventsPayload | null;
  error: string | null;
  loading: boolean;
  category: string;
  onCategoryChange: (value: string) => void;
};

export function EventMapPanel({
  payload,
  error,
  loading,
  category,
  onCategoryChange,
}: Props) {
  const [ready, setReady] = useState(mapReady);
  const [detail, setDetail] = useState<EventItem | null>(null);

  useEffect(() => {
    if (mapReady) {
      setReady(true);
      return;
    }
    let alive = true;
    fetch(MAP_URL)
      .then((response) => response.json())
      .then((geo) => {
        echarts.registerMap(MAP_NAME, geo);
        mapReady = true;
        if (alive) setReady(true);
      })
      .catch(() => {
        if (alive) setReady(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const items: EventItem[] = payload?.items ?? [];
  const categories = payload?.categories ?? [];
  const articles = useMemo(() => {
    const seen = new Set<string>();
    const out: EventItem[] = [];
    for (const article of payload?.articles ?? []) {
      const key = article.link || article.title;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(article);
      if (out.length >= 12) break;
    }
    return out;
  }, [payload?.articles]);

  const option = useMemo(
    () => ({
      backgroundColor: "transparent",
      animation: false,
      tooltip: {
        trigger: "item",
        ...CHART_TOOLTIP,
        formatter: (params: unknown) => {
          const data = params as { data?: { item?: EventItem } };
          const item = data?.data?.item;
          if (!item) return "";
          return (
            '<div style="display:flex;flex-direction:column;gap:2px">' +
            '<div style="font-weight:600">' +
            escapeHtml(item.country_name) +
            " · " +
            escapeHtml(String(item.count)) +
            " 則</div>" +
            "<div>" +
            escapeHtml(item.title) +
            "</div>" +
            '<div style="color:var(--color-fg-3)">點擊圓點在站內檢視</div>' +
            "</div>"
          );
        },
      },
      geo: {
        map: MAP_NAME,
        roam: false,
        silent: true,
        itemStyle: {
          areaColor: "#151b26",
          borderColor: "rgba(238, 240, 245, 0.1)",
          borderWidth: 0.6,
        },
        emphasis: { disabled: true },
        label: { show: false },
      },
      series: [
        {
          type: "scatter",
          coordinateSystem: "geo",
          data: items.map((item) => ({
            name: item.country_name,
            value: [item.lon, item.lat, item.count],
            item,
          })),
          symbolSize: (value: number[]) =>
            Math.max(6, Math.min(26, 6 + Math.sqrt(value[2] ?? 1) * 5)),
          itemStyle: {
            color: "#d9a441",
            opacity: 0.88,
            borderColor: "rgba(11, 13, 20, 0.9)",
            borderWidth: 1,
            shadowBlur: 10,
            shadowColor: "rgba(217, 164, 65, 0.45)",
          },
          emphasis: {
            scale: 1.25,
            itemStyle: { color: "#f4d58a", shadowBlur: 16, shadowColor: "rgba(217, 164, 65, 0.8)" },
          },
        },
      ],
    }),
    [items],
  );

  const updated = formatDateTime(payload?.updated_at ?? null);
  const insightItem: InsightItem | null = detail
    ? {
        id: "event:" + (detail.link || detail.title + detail.country_name),
        title: detail.title,
        summary: null,
        source: detail.country_name,
        time: detail.published_at,
        link: detail.link,
        meta: ["國家：" + detail.country_name, "同國事件 " + detail.count + " 則"],
        contextTab: "events",
        bookmark: {
          kind: "event",
          market: detail.country,
          meta: ["國家：" + detail.country_name],
        },
        supplemental: [
          "國家：" + detail.country_name,
          "該國事件筆數：" + detail.count + " 則",
        ],
      }
    : null;

  return (
    <>
    <Card className="rise" data-tour="events-map">
      <CardHeader className="px-4 py-2.5">
        <div className="flex min-w-0 flex-col">
          <CardTitle>全球事件地圖</CardTitle>
          <CardDescription className="mono">
            {error
              ? "載入失敗"
              : loading && items.length === 0
                ? "載入中"
                : (payload?.label && payload.label !== payload.query
                    ? payload.label + " · "
                    : "") +
                  (payload?.count ?? items.length) +
                  " 則 · " +
                  (payload?.countries ?? items.length) +
                  " 國 · 更新 " +
                  (updated === "—" ? MISSING : updated)}
          </CardDescription>
        </div>
      </CardHeader>

      <CardContent className="px-4 py-3">
        {categories.length > 0 ? (
          <div className="mb-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="事件類別">
            {categories.map((item) => (
              <button
                key={item.query}
                type="button"
                onClick={() => onCategoryChange(item.query)}
                aria-pressed={item.query === category}
                className={
                  "t-fast inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-label " +
                  (item.query === category
                    ? "border-accent/60 bg-accent-soft font-semibold text-accent"
                    : "border-line text-fg-3 hover:border-line-strong hover:text-fg-2")
                }
              >
                {item.label}
                {typeof item.count === "number" ? (
                  <span className="mono tnum opacity-70">{item.count}</span>
                ) : null}
              </button>
            ))}
          </div>
        ) : null}
        {error ? (
          <p className="py-6 text-label text-fg-3">{error}</p>
        ) : !ready ? (
          <p className="py-6 text-label text-fg-3">底圖載入中</p>
        ) : items.length === 0 ? (
          <p className="py-6 text-label text-fg-3">
            {loading
              ? "載入中"
              : "「" + (payload?.label ?? category) + "」尚無資料 · 排程每 10 分鐘抓一輪"}
          </p>
        ) : (
          <div className="h-[300px] w-full rounded-control border border-line bg-ink-950/60 sm:h-[420px]">
            <ReactECharts
              echarts={echarts}
              option={option}
              notMerge
              lazyUpdate
              style={{ height: "100%", width: "100%" }}
              onEvents={{
                click: (params: unknown) => {
                  const data = params as { data?: { item?: EventItem } };
                  const item = data?.data?.item;
                  if (item) setDetail(item);
                },
              }}
            />
          </div>
        )}

        <p className="mt-2 text-label text-fg-3">
          圓點大小＝該國事件筆數；點圓點或事件卡在站內檢視摘要與 AI 觀點，需要時再開原文。
        </p>

        {articles.length > 0 && (
          <div className="mt-3">
            <h3 className="mb-2 text-label font-bold text-fg-3">最新事件</h3>
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {articles.map((article) => (
                <li key={article.link || article.title} className="min-w-0">
                  <button
                    type="button"
                    onClick={() => setDetail(article)}
                    className="t-fast group flex h-full w-full min-w-0 flex-col gap-1.5 rounded-key border border-line bg-ink-950/50 px-3 py-2 text-left hover:border-accent/50"
                  >
                    <div className="flex items-center justify-between gap-2 text-label text-fg-3">
                      <span className="truncate">{article.country_name}</span>
                      <span className="mono tnum shrink-0">{article.count} 則</span>
                    </div>
                    <span className="line-clamp-2 text-label font-medium leading-relaxed text-fg-2 group-hover:text-accent">
                      {article.title}
                    </span>
                    <span className="mono text-label text-fg-3">
                      {formatDateTime(article.published_at) === "—"
                        ? MISSING
                        : formatDateTime(article.published_at)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
    <ItemInsightDialog item={insightItem} onClose={() => setDetail(null)} />
    </>
  );
}
