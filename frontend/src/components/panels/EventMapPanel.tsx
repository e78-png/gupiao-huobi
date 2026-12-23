import { useEffect, useMemo, useState } from "react";
import ReactECharts from "echarts-for-react";
import * as echarts from "echarts/core";
import { MapChart, ScatterChart } from "echarts/charts";
import { GeoComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { formatDateTime } from "../../lib/format";
import type { EventItem, EventsPayload } from "../../types";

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
  const articles = (payload?.articles ?? []).slice(0, 20);

  const option = useMemo(
    () => ({
      backgroundColor: "transparent",
      animation: false,
      tooltip: {
        trigger: "item",
        backgroundColor: "rgba(17, 20, 28, 0.96)",
        borderColor: "rgba(238, 240, 245, 0.16)",
        borderWidth: 1,
        textStyle: { color: "#eef0f5", fontSize: 12 },
        formatter: (params: unknown) => {
          const data = params as { data?: { item?: EventItem } };
          const item = data?.data?.item;
          if (!item) return "";
          const link = item.link
            ? '<a href="' +
              escapeHtml(item.link) +
              '" target="_blank" rel="noopener noreferrer" style="color:#d9a441">原文</a>'
            : "";
          return (
            '<div style="max-width:260px">' +
            escapeHtml(item.country_name) +
            " · " +
            escapeHtml(String(item.count)) +
            " 則<br/>" +
            escapeHtml(item.title) +
            "<br/>" +
            link +
            "</div>"
          );
        },
      },
      geo: {
        map: MAP_NAME,
        roam: false,
        silent: true,
        itemStyle: {
          areaColor: "#1a1e28",
          borderColor: "rgba(238, 240, 245, 0.08)",
          borderWidth: 0.5,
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
            opacity: 0.85,
            borderColor: "rgba(11, 13, 20, 0.9)",
            borderWidth: 1,
          },
          emphasis: { itemStyle: { color: "#eef0f5" } },
        },
      ],
    }),
    [items],
  );

  const updated = formatDateTime(payload?.updated_at ?? null);

  return (
    <Card className="rise">
      <CardHeader>
        <CardTitle>
          全球新聞事件地圖
          {payload?.label && payload.label !== payload.query
            ? " · " + payload.label
            : ""}
        </CardTitle>
        <CardDescription className="mono">
          {error
            ? "載入失敗"
            : loading && items.length === 0
              ? "載入中"
              : (payload?.count ?? items.length) + " 則 · " +
                (payload?.countries ?? items.length) +
                " 個國家"}
        </CardDescription>
      </CardHeader>

      <CardContent>
        {categories.length > 0 ? (
          <div className="mb-3 flex flex-wrap items-center gap-1.5">
            {categories.map((item) => (
              <button
                key={item.query}
                type="button"
                onClick={() => onCategoryChange(item.query)}
                aria-pressed={item.query === category}
                className={
                  "t-fast rounded-[6px] border px-2 py-0.5 text-label " +
                  (item.query === category
                    ? "border-[rgba(217,164,65,0.55)] bg-accent-soft text-accent"
                    : "border-line text-fg-3 hover:text-fg-2")
                }
              >
                {item.label}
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
          <div className="h-[280px] w-full sm:h-[360px]">
            <ReactECharts
              echarts={echarts}
              option={option}
              notMerge
              lazyUpdate
              style={{ height: "100%", width: "100%" }}
              onEvents={{
                click: (params: unknown) => {
                  const data = params as { data?: { item?: EventItem } };
                  const link = data?.data?.item?.link;
                  if (link) {
                    window.open(link, "_blank", "noopener,noreferrer");
                  }
                },
              }}
            />
          </div>
        )}

        <p className="mt-2 text-label text-fg-3">
          圓點大小＝該國新聞筆數，點擊可開啟原文 · 更新時間{" "}
          <span className="mono">{updated === "—" ? MISSING : updated}</span>
        </p>

        {articles.length > 0 && (
          <ul className="mt-3 flex flex-col gap-1.5">
            {articles.map((article) => (
              <li key={article.link || article.title}>
                <a
                  href={article.link}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block rounded-key bg-accent-soft px-3 py-2 text-label text-accent hover:underline"
                >
                  {article.title}
                </a>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
