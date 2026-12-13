import { useEffect, useMemo, useRef } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type LineWidth,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";

import type { Bar, Indicators, OverlaysPayload } from "../../types";
import { buildOverlayView, type OverlayView, type TrendlineView } from "../../lib/annotations";
import { COLOR_ACCENT, COLOR_NEUTRAL } from "../../lib/overlays";

const UP = "#e5484d";
const DOWN = "#4cc38a";
const ACCENT = "#d9a441";
const HAIRLINE = "rgba(238, 240, 245, 0.08)";
const GRID = "rgba(238, 240, 245, 0.05)";

const MA_COLORS: Record<string, string> = {
  "5": ACCENT,
  "20": "#8a93a5",
  "60": "#5f6879",
};

function toTime(ts: number): UTCTimestamp {
  const seconds = ts > 1e11 ? Math.floor(ts / 1000) : Math.floor(ts);
  return seconds as UTCTimestamp;
}

/** 教學模式要在圖上強化的對象 */
export type ChartHighlight = {
  /** 要突出的策略 id；null＝不依策略篩選 */
  strategyId: string | null;
  /** 要突出的標註 id（優先於 strategyId） */
  annotationId: string | null;
};

type Props = {
  bars: Bar[];
  indicators: Indicators | null;
  interval: string;
  /** 後端 /api/overlays 的正規化結果；null＝尚未取得 */
  overlays: OverlaysPayload | null;
  /** 目前開啟的策略 id（決定哪些標註要畫） */
  activeStrategies: string[];
  /** 策略 id → 名稱 */
  strategyNames: Record<string, string>;
  /** 清單 hover 到的標註 id；用來在圖上強調對應標註 */
  hoveredAnnotationId: string | null;
  /** 教學模式的強調對象 */
  highlight?: ChartHighlight | null;
  /** 套用策略到圖表時的轉場動畫；token 每次套用遞增即可重播 */
  pulse?: { strategyId: string; token: number } | null;
  /** 使用者關掉動效時不做轉場 */
  motionEnabled?: boolean;
};

type RuntimeMarker = SeriesMarker<Time> & { strategyId: string | null };

type OverlayRuntime = {
  view: OverlayView;
  lines: Map<string, IPriceLine>;
  series: Map<string, ISeriesApi<"Line">>;
  markers: RuntimeMarker[];
};

export function CandleChart({
  bars,
  indicators,
  interval,
  overlays,
  activeStrategies,
  strategyNames,
  hoveredAnnotationId,
  highlight = null,
  pulse = null,
  motionEnabled = true,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const maRef = useRef<Map<string, ISeriesApi<"Line">>>(new Map());
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const runtimeRef = useRef<OverlayRuntime | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const chart = createChart(container, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: "#7a8296",
        fontFamily: "'Noto Sans Mono', ui-monospace, monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: GRID },
        horzLines: { color: GRID },
      },
      rightPriceScale: {
        borderColor: HAIRLINE,
        scaleMargins: { top: 0.08, bottom: 0.24 },
      },
      timeScale: {
        borderColor: HAIRLINE,
        rightOffset: 3,
        timeVisible: interval !== "1d",
        secondsVisible: false,
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "rgba(238, 240, 245, 0.16)", width: 1, labelBackgroundColor: "#1a1e28" },
        horzLine: { color: "rgba(238, 240, 245, 0.16)", width: 1, labelBackgroundColor: "#1a1e28" },
      },
      localization: { locale: "zh-TW" },
    });

    const candle = chart.addSeries(CandlestickSeries, {
      upColor: UP,
      downColor: DOWN,
      borderUpColor: UP,
      borderDownColor: DOWN,
      wickUpColor: UP,
      wickDownColor: DOWN,
      priceLineVisible: false,
    });

    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "",
      priceLineVisible: false,
      lastValueVisible: false,
    });

    chart.priceScale("").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });

    chartRef.current = chart;
    candleRef.current = candle;
    volumeRef.current = volume;
    markersRef.current = createSeriesMarkers(candle, []);

    return () => {
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      volumeRef.current = null;
      markersRef.current = null;
      maRef.current.clear();
      runtimeRef.current = null;
    };
  }, []);

  useEffect(() => {
    chartRef.current?.timeScale().applyOptions({ timeVisible: interval !== "1d" });
  }, [interval]);

  useEffect(() => {
    const chart = chartRef.current;
    const candle = candleRef.current;
    const volume = volumeRef.current;
    if (!chart || !candle || !volume) return;

    const usable = bars
      .map((bar, index) => ({ bar, index }))
      .filter((entry) => entry.bar.close !== null && entry.bar.close !== undefined);

    candle.setData(
      usable.map(({ bar }) => ({
        time: toTime(bar.ts),
        open: bar.open ?? bar.close ?? 0,
        high: bar.high ?? bar.close ?? 0,
        low: bar.low ?? bar.close ?? 0,
        close: bar.close ?? 0,
      })),
    );

    volume.setData(
      usable.map(({ bar }) => ({
        time: toTime(bar.ts),
        value: bar.volume ?? 0,
        color:
          (bar.close ?? 0) >= (bar.open ?? 0)
            ? "rgba(229, 72, 77, 0.45)"
            : "rgba(76, 195, 138, 0.45)",
      })),
    );

    const ma = indicators?.ma ?? {};
    const keys = Object.keys(ma).sort((a, b) => Number(a) - Number(b));
    const series = maRef.current;

    for (const key of Array.from(series.keys())) {
      if (!keys.includes(key)) {
        const stale = series.get(key);
        if (stale) chart.removeSeries(stale);
        series.delete(key);
      }
    }

    for (const key of keys) {
      let line = series.get(key);
      if (!line) {
        line = chart.addSeries(LineSeries, {
          color: MA_COLORS[key] ?? "#5f6879",
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
        series.set(key, line);
      }
      // 均線在視窗不足時沒有值：這些點要「不畫」而不是畫成 0，
      // 否則會出現掉到 0 的折線並把價格軸拉開。
      line.setData(
        usable
          .map(({ bar, index }) => {
            const value = ma[key]?.[index];
            return {
              time: toTime(bar.ts),
              value: typeof value === "number" && Number.isFinite(value) ? value : null,
            };
          })
          .filter((point): point is { time: UTCTimestamp; value: number } => point.value !== null),
      );
    }

    chart.timeScale().fitContent();
  }, [bars, indicators]);

  /* 疊加標註：支撐／壓力水平線、回歸通道、進出場與停損停利、買賣與事件標記 */
  const barTimes = useMemo(() => bars.map((bar) => bar.ts), [bars]);

  const strategyLookup = useMemo(() => {
    return (id: string): string | null => strategyNames[id] ?? null;
  }, [strategyNames]);

  useEffect(() => {
    const chart = chartRef.current;
    const candle = candleRef.current;
    if (!chart || !candle) return;

    const previous = runtimeRef.current;
    if (previous) {
      previous.lines.forEach((line) => candle.removePriceLine(line));
      previous.series.forEach((line) => chart.removeSeries(line));
    }

    const view = buildOverlayView(overlays, activeStrategies, strategyLookup);

    const lines = new Map<string, IPriceLine>();
    view.priceLines.forEach((line) => {
      const created = candle.createPriceLine({
        price: line.price,
        color: line.color,
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        lineVisible: true,
        axisLabelVisible: true,
        axisLabelColor: line.color,
        axisLabelTextColor: "#0b0d14",
        title: line.title,
      });
      lines.set(line.id, created);
    });

    const seriesMap = new Map<string, ISeriesApi<"Line">>();
    view.trendlines.forEach((trend) => {
      const points = resolveTrendPoints(trend, barTimes);
      if (!points) return;
      const line = chart.addSeries(LineSeries, {
        color: trend.color,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      });
      line.setData(points);
      seriesMap.set(trend.id, line);
    });

    const markerList = view.markers
      .map((marker) => {
        const snapped = snapToBar(marker.ts, barTimes);
        if (snapped === null) return null;
        return {
          id: marker.id,
          time: toTime(snapped),
          position: marker.position,
          shape: marker.shape,
          color: marker.color,
          text: marker.text,
          strategyId: marker.strategyId,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    markersRef.current?.setMarkers(markerList);

    runtimeRef.current = {
      view,
      lines,
      series: seriesMap,
      markers: markerList,
    };
  }, [overlays, activeStrategies, strategyLookup, barTimes]);

  /* 強調狀態：hover／教學高亮／套用轉場共用同一套上色邏輯 */
  const emphasisRef = useRef({
    hoveredId: null as string | null,
    highlight: null as ChartHighlight | null,
    pulseStrategyId: null as string | null,
    pulseAmount: 0,
  });

  const paintEmphasis = useRef(() => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    const state = emphasisRef.current;
    const focusStrategy = state.highlight?.strategyId ?? null;
    const focusAnnotation = state.highlight?.annotationId ?? null;

    const isFocused = (annotationId: string, strategyId: string | null) => {
      if (focusAnnotation) return annotationId === focusAnnotation;
      if (focusStrategy) return strategyId === focusStrategy;
      return false;
    };

    runtime.lines.forEach((line, id) => {
      const source = runtime.view.priceLines.find((item) => item.id === id);
      if (!source) return;
      let color = source.color;
      let width = 1;
      const focused = isFocused(source.annotationId, source.strategyId);
      const hovered =
        state.hoveredId !== null && state.hoveredId === source.annotationId;
      if (focusStrategy && !focused) color = withAlpha(source.color, 0.35);
      if (focused) {
        color = COLOR_ACCENT;
        width = 2;
      }
      if (hovered) {
        color = COLOR_ACCENT;
        width = 2;
      }
      if (state.pulseStrategyId && source.strategyId === state.pulseStrategyId) {
        color = mixHex(color, COLOR_ACCENT, state.pulseAmount);
        width = Math.max(width, 1 + Math.round(state.pulseAmount * 2));
      }
      line.applyOptions({
        color,
        lineWidth: width as LineWidth,
        axisLabelColor: color,
      });
    });

    runtime.series.forEach((line, id) => {
      const source = runtime.view.trendlines.find((item) => item.id === id);
      if (!source) return;
      let color = source.color;
      let width = 1;
      const focused = isFocused(source.annotationId, source.strategyId);
      const hovered =
        state.hoveredId !== null && state.hoveredId === source.annotationId;
      if (focusStrategy && !focused) color = withAlpha(source.color, 0.35);
      if (focused) {
        color = COLOR_ACCENT;
        width = 2;
      }
      if (hovered) {
        color = COLOR_ACCENT;
        width = 2;
      }
      if (state.pulseStrategyId && source.strategyId === state.pulseStrategyId) {
        color = mixHex(color, COLOR_ACCENT, state.pulseAmount);
        width = Math.max(width, 1 + Math.round(state.pulseAmount * 2));
      }
      line.applyOptions({ color, lineWidth: width as LineWidth });
    });

    if (markersRef.current) {
      markersRef.current.setMarkers(
        runtime.markers.map((marker) => {
          const markerId = marker.id ?? "";
          const focused = isFocused(markerId, marker.strategyId);
          const hovered =
            state.hoveredId !== null && state.hoveredId === markerId;
          const baseColor = marker.color ?? COLOR_NEUTRAL;
          let color = baseColor;
          let size = 1;
          if (focusStrategy && !focused) color = withAlpha(baseColor, 0.35);
          if (focused) {
            color = COLOR_ACCENT;
            size = 1.8;
          }
          if (hovered) {
            color = COLOR_ACCENT;
            size = 1.8;
          }
          if (state.pulseStrategyId && marker.strategyId === state.pulseStrategyId) {
            color = mixHex(color, COLOR_ACCENT, state.pulseAmount);
            size = Math.max(size, 1 + Math.round(state.pulseAmount * 0.8));
          }
          return { ...marker, size, color };
        }),
      );
    }
  });

  /* hover／教學高亮變化時重畫 */
  useEffect(() => {
    emphasisRef.current.hoveredId = hoveredAnnotationId;
    emphasisRef.current.highlight = highlight;
    emphasisRef.current.pulseAmount = 0;
    emphasisRef.current.pulseStrategyId = null;
    paintEmphasis.current();
  }, [hoveredAnnotationId, highlight, overlays, activeStrategies, paintEmphasis]);

  /* 套用策略到圖表時的轉場：被套用的那組標註短暫發亮後收斂 */
  useEffect(() => {
    if (!pulse || !pulse.strategyId) return;
    if (!motionEnabled) {
      emphasisRef.current.pulseStrategyId = null;
      emphasisRef.current.pulseAmount = 0;
      paintEmphasis.current();
      return;
    }
    const started = performance.now();
    const duration = 900;
    let frame = 0;
    const step = (now: number) => {
      const progress = Math.min(1, (now - started) / duration);
      const amount = Math.sin(progress * Math.PI);
      emphasisRef.current.pulseStrategyId = pulse.strategyId;
      emphasisRef.current.pulseAmount = amount;
      paintEmphasis.current();
      if (progress < 1) {
        frame = requestAnimationFrame(step);
      } else {
        emphasisRef.current.pulseStrategyId = null;
        emphasisRef.current.pulseAmount = 0;
        paintEmphasis.current();
      }
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [pulse?.strategyId, pulse?.token, motionEnabled, paintEmphasis]);

  return <div ref={containerRef} className="h-[320px] w-full sm:h-[420px]" />;
}

/** 十六進位色轉 rgba，alpha 0–1（用來淡化非強調的標註） */
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace("#", "");
  if (value.length !== 6) return hex;
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  if ([r, g, b].some((item) => Number.isNaN(item))) return hex;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** 兩色混合：t=0 回傳 from，t=1 回傳 to */
function mixHex(from: string, to: string, t: number): string {
  if (t <= 0) return from;
  if (t >= 1) return to;
  const parse = (hex: string) => {
    const value = hex.replace("#", "");
    return [
      parseInt(value.slice(0, 2), 16),
      parseInt(value.slice(2, 4), 16),
      parseInt(value.slice(4, 6), 16),
    ];
  };
  const a = parse(from);
  const b = parse(to);
  if (a.some((item) => Number.isNaN(item)) || b.some((item) => Number.isNaN(item))) {
    return from;
  }
  const mixed = a.map((item, index) => Math.round(item + (b[index] - item) * t));
  return `rgb(${mixed[0]}, ${mixed[1]}, ${mixed[2]})`;
}

/** 把標註時間對到實際 K 線時間（沒有對應 K 線就不畫） */
function snapToBar(ts: number, barTimes: number[]): number | null {
  if (barTimes.length === 0) return null;
  let best: number | null = null;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const time of barTimes) {
    const diff = Math.abs(time - ts);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = time;
    }
  }
  return best;
}

/**
 * 回歸通道邊線：終點是後端給的現值（最新一根），起點由 slope_per_bar 反推，
 * 再對到實際的 K 線時間。對不到起終點就不畫（不臆造數值）。
 */
function resolveTrendPoints(
  trend: TrendlineView,
  barTimes: number[],
): { time: UTCTimestamp; value: number }[] | null {
  if (barTimes.length === 0) return null;
  if (trend.endValue === null || trend.slopePerBar === null) return null;
  if (trend.startTs === null || trend.endTs === null) return null;

  const startIndex = nearestIndex(trend.startTs, barTimes);
  const endIndex = nearestIndex(trend.endTs, barTimes);
  if (startIndex === null || endIndex === null) return null;
  if (endIndex <= startIndex) return null;

  const bars = endIndex - startIndex;
  const startValue = trend.endValue - trend.slopePerBar * bars;

  return [
    { time: toTime(barTimes[startIndex]), value: startValue },
    { time: toTime(barTimes[endIndex]), value: trend.endValue },
  ];
}

function nearestIndex(ts: number, barTimes: number[]): number | null {
  let best: number | null = null;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (let index = 0; index < barTimes.length; index += 1) {
    const diff = Math.abs(barTimes[index] - ts);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = index;
    }
  }
  return best;
}
