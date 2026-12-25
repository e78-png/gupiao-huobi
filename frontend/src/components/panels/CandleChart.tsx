import { useEffect, useMemo, useRef, useState } from "react";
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
  type MouseEventParams,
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
const CROSSHAIR_LINE = "rgba(238, 240, 245, 0.16)";

const MA_COLORS: Record<string, string> = {
  "5": ACCENT,
  "20": "#8a93a5",
  "60": "#5f6879",
};

/** 預設值用常數參考，避免每次 render 都產生新陣列而重跑資料 effect */
const EMPTY_PERIODS: number[] = [];
const EMPTY_SERIES: ChartExtraSeries[] = [];

export type ChartTheme = "dark" | "contrast" | "light";

type ThemeSpec = {
  background: string;
  text: string;
  grid: string;
  crosshair: string;
  axis: string;
  labelBackground: string;
};

const THEMES: Record<ChartTheme, ThemeSpec> = {
  dark: {
    background: "transparent",
    text: "#7a8296",
    grid: GRID,
    crosshair: CROSSHAIR_LINE,
    axis: HAIRLINE,
    labelBackground: "#1a1e28",
  },
  contrast: {
    background: "transparent",
    text: "#c3c9d6",
    grid: "rgba(238, 240, 245, 0.14)",
    crosshair: "rgba(238, 240, 245, 0.28)",
    axis: "rgba(238, 240, 245, 0.16)",
    labelBackground: "#0b0d14",
  },
  light: {
    background: "#ffffff",
    text: "#4a5162",
    grid: "rgba(10, 12, 18, 0.08)",
    crosshair: "rgba(10, 12, 18, 0.25)",
    axis: "rgba(10, 12, 18, 0.12)",
    labelBackground: "#eef0f5",
  },
};

/** 額外疊在主價格刻度上的線（布林通道上下軌之類） */
export type ChartExtraSeries = {
  id: string;
  label: string;
  color: string;
  /** 長度與 bars 對齊；null 表示該點沒有值 */
  values: (number | null)[];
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
  /** K 線或收盤折線 */
  chartType?: "candle" | "line";
  /** 格線 */
  showGrid?: boolean;
  /** 成交量（預設關閉：關閉時不建立 volume series） */
  showVolume?: boolean;
  /** 十字游標讀數框 */
  showCrosshairLegend?: boolean;
  /** 要畫的均線週期；空陣列＝不畫任何均線 */
  maPeriods?: number[];
  /** 額外線 */
  extraSeries?: ChartExtraSeries[];
  /** 配色 */
  theme?: ChartTheme;
  /** 額外疊在容器上的 class */
  className?: string;
  /** true＝圖表吃滿可用高度（左右欄收合後用），讓圖表佔滿畫面 */
  fill?: boolean;
};

type RuntimeMarker = SeriesMarker<Time> & { strategyId: string | null };

type OverlayRuntime = {
  view: OverlayView;
  lines: Map<string, IPriceLine>;
  series: Map<string, ISeriesApi<"Line">>;
  markers: RuntimeMarker[];
};

/** 主圖 series（蠟燭或折線）都要能掛水平價位線 */
type PriceLineHost = {
  createPriceLine: (options: Parameters<ISeriesApi<"Candlestick">["createPriceLine"]>[0]) => IPriceLine;
  removePriceLine: (line: IPriceLine) => void;
};

/** 十字游標讀數 */
type HoverReadout = {
  ts: number;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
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
  chartType = "candle",
  showGrid = true,
  showVolume = false,
  showCrosshairLegend = true,
  maPeriods = EMPTY_PERIODS,
  extraSeries = EMPTY_SERIES,
  theme = "dark",
  className = "",
  fill = false,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const lineRef = useRef<ISeriesApi<"Line"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const maRef = useRef<Map<string, ISeriesApi<"Line">>>(new Map());
  const extraRef = useRef<Map<string, ISeriesApi<"Line">>>(new Map());
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const runtimeRef = useRef<OverlayRuntime | null>(null);
  const [hover, setHover] = useState<HoverReadout | null>(null);

  /* 十字游標：最新 bars 與秒級時間軸（給二分搜尋用） */
  const barsRef = useRef(bars);
  /** 目前區間顯示幾根 K 線：時間軸標籤用「日期」還是「年/月」由它決定（避免同月重複標籤） */
  const visibleBarsRef = useRef(bars.length);
  /** 目前週期（formatter 只在建立圖表時綁一次，靠 ref 拿到最新值） */
  const intervalRef = useRef(interval);
  const barSecondsRef = useRef<number[]>([]);
  const legendEnabledRef = useRef(showCrosshairLegend);
  const hoverIndexRef = useRef<number | null>(null);

  useEffect(() => {
    barsRef.current = bars;
    barSecondsRef.current = bars.map((bar) => toTime(bar.ts));
    hoverIndexRef.current = null;
    setHover(null);
  }, [bars]);

  useEffect(() => {
    legendEnabledRef.current = showCrosshairLegend;
  }, [showCrosshairLegend]);

  /* 建立圖表：只做一次；配色與格線另外用 applyOptions 即時套用 */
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
        // 刻度標籤一律由時間本身算出，且在同一種格式下必然唯一：
        // 日線在區間窄（≤ 90 根）時顯示「月/日」（12/1、12/8），
        // 區間寬時顯示「年/月」（2026/12）；小時線顯示「時:分」，
        // 換日的第一個刻度帶上「月/日」。這樣不會出現兩個一模一樣的「12月」。
        tickMarkFormatter: (time: Time, tickMarkType: number) =>
          tickLabelOf(time, tickMarkType, interval, bars.length),
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: CROSSHAIR_LINE, width: 1, labelBackgroundColor: "#1a1e28" },
        horzLine: { color: CROSSHAIR_LINE, width: 1, labelBackgroundColor: "#1a1e28" },
      },
      localization: { locale: "zh-TW" },
    });

    chartRef.current = chart;

    const handleCrosshair = (param: MouseEventParams<Time>) => {
      if (!legendEnabledRef.current) {
        if (hoverIndexRef.current !== null) {
          hoverIndexRef.current = null;
          setHover(null);
        }
        return;
      }
      const time = param.time;
      if (time === undefined || param.point === undefined) {
        if (hoverIndexRef.current !== null) {
          hoverIndexRef.current = null;
          setHover(null);
        }
        return;
      }
      const seconds = typeof time === "number" ? time : businessDayToSeconds(time);
      if (seconds === null) {
        if (hoverIndexRef.current !== null) {
          hoverIndexRef.current = null;
          setHover(null);
        }
        return;
      }
      const index = findBarIndex(barSecondsRef.current, seconds);
      if (index === null) {
        if (hoverIndexRef.current !== null) {
          hoverIndexRef.current = null;
          setHover(null);
        }
        return;
      }
      const bar = barsRef.current[index];
      if (!bar) return;
      if (hoverIndexRef.current === index) return;
      hoverIndexRef.current = index;
      setHover({
        ts: bar.ts,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
      });
    };

    chart.subscribeCrosshairMove(handleCrosshair);

    return () => {
      chart.unsubscribeCrosshairMove(handleCrosshair);
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      lineRef.current = null;
      volumeRef.current = null;
      markersRef.current = null;
      maRef.current.clear();
      extraRef.current.clear();
      runtimeRef.current = null;
    };
  }, []);

  /* 主圖 series：K 線 ↔ 收盤折線 */
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    if (candleRef.current) {
      chart.removeSeries(candleRef.current);
      candleRef.current = null;
    }
    if (lineRef.current) {
      chart.removeSeries(lineRef.current);
      lineRef.current = null;
    }
    markersRef.current = null;

    if (chartType === "line") {
      const line = chart.addSeries(LineSeries, {
        color: COLOR_NEUTRAL,
        lineWidth: 2,
        priceLineVisible: true,
        lastValueVisible: true,
        crosshairMarkerVisible: true,
      });
      lineRef.current = line;
      markersRef.current = createSeriesMarkers(line, runtimeRef.current?.markers ?? []);
    } else {
      const candle = chart.addSeries(CandlestickSeries, {
        upColor: UP,
        downColor: DOWN,
        borderUpColor: UP,
        borderDownColor: DOWN,
        wickUpColor: UP,
        wickDownColor: DOWN,
        priceLineVisible: true,
        lastValueVisible: true,
      });
      candleRef.current = candle;
      markersRef.current = createSeriesMarkers(candle, runtimeRef.current?.markers ?? []);
    }
  }, [chartType]);

  useEffect(() => {
    intervalRef.current = interval;
    chartRef.current?.timeScale().applyOptions({ timeVisible: interval !== "1d" });
  }, [interval]);

  /* 可見範圍改變時記下顯示幾根，時間軸標籤格式才不會出現重複的同月標籤 */
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const timeScale = chart.timeScale();
    const applyTicks = () => {
      // 每次給一個新的 formatter 實例，圖表才會重畫刻度（內容仍由時間算出）
      chart.applyOptions({
        timeScale: {
          tickMarkFormatter: (time: Time, tickMarkType: number) =>
            tickLabelOf(time, tickMarkType, intervalRef.current, visibleBarsRef.current),
        },
      });
    };
    const update = () => {
      const range = timeScale.getVisibleLogicalRange();
      visibleBarsRef.current = range
        ? Math.max(0, Math.round(range.to - range.from))
        : barsRef.current.length;
      applyTicks();
    };
    update();
    timeScale.subscribeVisibleLogicalRangeChange(update);
    return () => {
      timeScale.unsubscribeVisibleLogicalRangeChange(update);
    };
  }, [bars]);

  /*
   * 時間軸右側留白：lightweight-charts 的刻度標籤以刻度位置為中心繪製，
   * 最右側的標籤若超出畫布就會被裁掉（窄圖表特別明顯）。
   * 這裡依實際 barSpacing 反推「至少需要幾個 bar 的右側空白」，
   * 讓半個標籤寬一定落在畫布內；rightOffset 只用來留白，不改任何資料。
   */
  useEffect(() => {
    const chart = chartRef.current;
    const container = containerRef.current;
    if (!chart || !container) return;

    /** 年/月 標籤最寬約 46px（11px 等寬字），加左右內距 */
    const LABEL_PX = 46;
    const apply = () => {
      const timeScale = chart.timeScale();
      const options = timeScale.options();
      const spacing = options.barSpacing && options.barSpacing > 0 ? options.barSpacing : 6;
      const needed = Math.min(
        48,
        Math.max(3, Math.ceil((LABEL_PX / 2 + 6) / spacing)),
      );
      if (options.rightOffset !== needed) {
        timeScale.applyOptions({ rightOffset: needed });
      }
    };

    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(container);
    const timeScale = chart.timeScale();
    timeScale.subscribeVisibleLogicalRangeChange(apply);
    return () => {
      observer.disconnect();
      timeScale.unsubscribeVisibleLogicalRangeChange(apply);
    };
  }, [bars, interval]);

  /* 配色／格線：theme 或 showGrid 改變時即時套用 */
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const spec = THEMES[theme];
    const gridColor = showGrid ? spec.grid : "transparent";
    chart.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: spec.background },
        textColor: spec.text,
      },
      grid: {
        vertLines: { color: gridColor },
        horzLines: { color: gridColor },
      },
      crosshair: {
        vertLine: { color: spec.crosshair, width: 1, labelBackgroundColor: spec.labelBackground },
        horzLine: { color: spec.crosshair, width: 1, labelBackgroundColor: spec.labelBackground },
      },
      rightPriceScale: { borderColor: spec.axis },
      timeScale: { borderColor: spec.axis },
    });
  }, [theme, showGrid]);

  /* 資料：K 線／折線、成交量、均線、額外線 */
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const usable = bars
      .map((bar, index) => ({ bar, index }))
      .filter((entry) => entry.bar.close !== null && entry.bar.close !== undefined);

    if (candleRef.current) {
      candleRef.current.setData(
        usable.map(({ bar }) => ({
          time: toTime(bar.ts),
          open: bar.open ?? bar.close ?? 0,
          high: bar.high ?? bar.close ?? 0,
          low: bar.low ?? bar.close ?? 0,
          close: bar.close ?? 0,
        })),
      );
    }

    if (lineRef.current) {
      lineRef.current.setData(
        usable.map(({ bar }) => ({
          time: toTime(bar.ts),
          value: bar.close ?? 0,
        })),
      );
    }

    /* 成交量：關閉時是真的移除 series，不是把高度縮到 0 */
    if (showVolume) {
      if (!volumeRef.current) {
        const volume = chart.addSeries(HistogramSeries, {
          priceFormat: { type: "volume" },
          priceScaleId: "",
          priceLineVisible: false,
          lastValueVisible: false,
        });
        chart.priceScale("").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
        volumeRef.current = volume;
      }
      volumeRef.current.setData(
        usable.map(({ bar }) => ({
          time: toTime(bar.ts),
          value: bar.volume ?? 0,
          color:
            (bar.close ?? 0) >= (bar.open ?? 0)
              ? "rgba(229, 72, 77, 0.45)"
              : "rgba(76, 195, 138, 0.45)",
        })),
      );
    } else if (volumeRef.current) {
      chart.removeSeries(volumeRef.current);
      volumeRef.current = null;
    }

    /* 均線：只在 maPeriods 指定且後端有資料時才畫 */
    const ma = indicators?.ma ?? {};
    const wanted = maPeriods
      .map((period) => String(period))
      .filter((key) => Array.isArray(ma[key]));
    const maSeries = maRef.current;

    for (const key of Array.from(maSeries.keys())) {
      if (!wanted.includes(key)) {
        const stale = maSeries.get(key);
        if (stale) chart.removeSeries(stale);
        maSeries.delete(key);
      }
    }

    for (const key of wanted) {
      let line = maSeries.get(key);
      if (!line) {
        line = chart.addSeries(LineSeries, {
          color: MA_COLORS[key] ?? "#5f6879",
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
        maSeries.set(key, line);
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

    /* 額外線：值與 bars 對齊，null 不畫 */
    const extraSeriesMap = extraRef.current;
    const wantedExtra = extraSeries.map((item) => item.id);
    for (const id of Array.from(extraSeriesMap.keys())) {
      if (!wantedExtra.includes(id)) {
        const stale = extraSeriesMap.get(id);
        if (stale) chart.removeSeries(stale);
        extraSeriesMap.delete(id);
      }
    }
    for (const item of extraSeries) {
      let line = extraSeriesMap.get(item.id);
      if (!line) {
        line = chart.addSeries(LineSeries, {
          color: item.color,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
        extraSeriesMap.set(item.id, line);
      }
      line.setData(
        bars
          .map((bar, index) => {
            const value = item.values[index];
            return {
              time: toTime(bar.ts),
              value: typeof value === "number" && Number.isFinite(value) ? value : null,
            };
          })
          .filter((point): point is { time: UTCTimestamp; value: number } => point.value !== null),
      );
    }
  }, [bars, indicators, maPeriods, extraSeries, showVolume, chartType]);

  /* 換資料時重新貼合可視範圍 */
  useEffect(() => {
    chartRef.current?.timeScale().fitContent();
  }, [bars]);

  /* 疊加標註：支撐／壓力水平線、回歸通道、進出場與停損停利、買賣與事件標記 */
  const barTimes = useMemo(() => bars.map((bar) => bar.ts), [bars]);

  const strategyLookup = useMemo(() => {
    return (id: string): string | null => strategyNames[id] ?? null;
  }, [strategyNames]);

  useEffect(() => {
    const chart = chartRef.current;
    const primary = candleRef.current ?? lineRef.current;
    if (!chart || !primary) return;

    const previous = runtimeRef.current;
    if (previous) {
      // 換圖表型態時舊的 series 可能已被移除，移除水平線要防護
      previous.lines.forEach((line) => {
        try {
          primary.removePriceLine(line);
        } catch {
          /* 舊 series 已不存在 */
        }
      });
      previous.series.forEach((line) => chart.removeSeries(line));
    }

    const view = buildOverlayView(overlays, activeStrategies, strategyLookup);
    const host = primary as unknown as PriceLineHost;

    const lines = new Map<string, IPriceLine>();
    view.priceLines.forEach((line) => {
      const created = host.createPriceLine({
        price: line.price,
        color: line.color,
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        lineVisible: true,
        axisLabelVisible: line.axisLabel !== false,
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
  }, [overlays, activeStrategies, strategyLookup, barTimes, chartType]);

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

  return (
    <div
      className={
        "relative w-full " +
        (fill
          ? "h-[380px] sm:h-[440px] lg:h-[calc(100vh-250px)] lg:min-h-[460px]"
          : "h-[380px] sm:h-[440px] lg:h-[560px]") +
        " " +
        className
      }
    >
      <div ref={containerRef} className="h-full w-full" />
      {showCrosshairLegend && hover ? (
        <div className="pointer-events-none absolute left-2 top-2 z-10 max-w-[calc(100%-1rem)] rounded-control border border-line-strong bg-ink-900/95 px-3 py-2 text-body leading-[1.45] text-fg-2 shadow-[0_8px_20px_rgba(0,0,0,0.35)]">
          <div className="mono tnum font-semibold text-fg">{formatBarTime(hover.ts, interval)}</div>
          <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1">
            <ReadoutCell label="開" value={formatPrice(hover.open)} />
            <ReadoutCell label="高" value={formatPrice(hover.high)} />
            <ReadoutCell label="低" value={formatPrice(hover.low)} />
            <ReadoutCell label="收" value={formatPrice(hover.close)} />
            <ReadoutCell label="量" value={formatVolume(hover.volume)} />
            <ReadoutCell
              label="漲跌"
              value={formatChange(hover.open, hover.close)}
              color={changeColor(hover.open, hover.close)}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** 讀數框裡的一格 */
function ReadoutCell({
  label,
  value,
  color,
}: {
  label: string;
  value: string;
  color?: string;
}) {
  return (
    <span className="flex items-baseline gap-1">
      <span className="text-fg-3">{label}</span>
      <span className="mono tnum" style={color ? { color } : undefined}>
        {value}
      </span>
    </span>
  );
}

/** 二分搜尋：找出最接近游標時間的那一根 K 線 */
function findBarIndex(seconds: number[], target: number): number | null {
  if (seconds.length === 0) return null;
  let low = 0;
  let high = seconds.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (seconds[mid] === target) return mid;
    if (seconds[mid] < target) low = mid + 1;
    else high = mid - 1;
  }
  const candidates = [low - 1, low].filter(
    (index) => index >= 0 && index < seconds.length,
  );
  if (candidates.length === 0) return null;
  let best = candidates[0];
  for (const index of candidates) {
    if (Math.abs(seconds[index] - target) < Math.abs(seconds[best] - target)) {
      best = index;
    }
  }
  return best;
}

/** BusinessDay 時間轉秒（我們的資料都是時間戳，這邊只是防呆） */
function businessDayToSeconds(day: Time): number | null {
  if (typeof day !== "object" || day === null) return null;
  const value = Math.floor(
    Date.UTC(day.year, day.month - 1, day.day) / 1000,
  );
  return Number.isFinite(value) ? value : null;
}

/**
 * 時間軸刻度文字。
 *
 * 刻意讓同一種格式下標籤必然唯一，避免窄畫面出現兩個「12月」：
 * - 日線區間 ≤ 90 根：月/日（12/1、12/8）
 * - 日線區間 > 90 根：年/月（2026/12）
 * - 小時線：時:分；跨日的第一個刻度帶月/日
 */
function tickLabelOf(time: Time, tickMarkType: number, interval: string, visibleBars: number): string {
  const seconds = timeToSeconds(time);
  if (seconds === null) return "";
  const date = new Date(seconds * 1000);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hour = String(date.getUTCHours()).padStart(2, "0");
  const minute = String(date.getUTCMinutes()).padStart(2, "0");
  if (interval !== "1d") {
    // tickMarkType：0=Year 1=Month 2=Day 3=Time 4=TimeWithSeconds
    return tickMarkType >= 2 ? month + "/" + day + " " + hour + ":" + minute : hour + ":" + minute;
  }
  if (visibleBars <= 90) return month + "/" + day;
  return year + "/" + String(month).padStart(2, "0");
}

/** 把 lightweight-charts 的 Time 轉成秒（UTC）；BusinessDay 或字串也能處理 */
function timeToSeconds(time: Time): number | null {
  if (typeof time === "number") return Number.isFinite(time) ? time : null;
  if (typeof time === "string") {
    const parsed = Date.parse(time);
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
  }
  if (time && typeof time === "object" && "year" in time) {
    const day = time as { year: number; month: number; day: number };
    const value = Date.UTC(day.year, day.month - 1, day.day) / 1000;
    return Number.isFinite(value) ? value : null;
  }
  return null;
}

/** 時間顯示：依 interval 決定要不要帶時分（用 UTC 與圖表座標軸一致） */
function formatBarTime(ts: number, interval: string): string {
  const ms = ts > 1e11 ? ts : ts * 1000;
  const date = new Date(ms);
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  const dateText = `${y}/${m}/${d}`;
  if (interval === "1d") return dateText;
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  return `${dateText} ${hh}:${mm}`;
}

function formatPrice(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("zh-TW", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatVolume(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return Math.round(value).toLocaleString("zh-TW");
}

function formatChange(open: number | null, close: number | null): string {
  const pct = changePercent(open, close);
  if (pct === null) return "—";
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(2)}%`;
}

function changePercent(open: number | null, close: number | null): number | null {
  if (
    open === null ||
    close === null ||
    !Number.isFinite(open) ||
    !Number.isFinite(close) ||
    open === 0
  ) {
    return null;
  }
  return ((close - open) / open) * 100;
}

/** 漲跌色：漲紅、跌綠（與圖上 K 線同一組常數） */
function changeColor(open: number | null, close: number | null): string | undefined {
  const pct = changePercent(open, close);
  if (pct === null) return undefined;
  if (pct > 0) return UP;
  if (pct < 0) return DOWN;
  return COLOR_NEUTRAL;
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
