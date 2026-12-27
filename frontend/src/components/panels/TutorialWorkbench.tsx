import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Cross2Icon } from "@radix-ui/react-icons";

import { Badge } from "../ui/badge";
import { CandleChart, type ChartTheme } from "./CandleChart";
import { cn } from "../../lib/utils";
import { formatDateTime } from "../../lib/format";
import {
  buildConceptDemo,
  buildStrategyDemo,
  CONCEPT_TITLE,
  type ConceptId,
  type DemoScene,
} from "../../lib/tutorial-view";
import type { Bar, OverlaysPayload, Strategy } from "../../types";

const MISSING = "尚未提供";
const DISCLAIMER = "輔助判讀・非投資建議；本專案不做自動下單。";

const STRATEGY_TYPE_LABEL: Record<string, string> = {
  trend: "趨勢",
  mean_reversion: "均值回歸",
  momentum: "動能",
  risk: "風險控制",
  allocation: "部位配置",
  value: "價值",
};

/** 八個教學區塊：每一塊都能切換，內容全部來自後端策略資料或實際計算 */
const SECTIONS = [
  { id: "what", title: "這是什麼" },
  { id: "chart", title: "圖上長什麼樣" },
  { id: "entry", title: "進場條件" },
  { id: "exit", title: "出場條件" },
  { id: "pros", title: "優點" },
  { id: "cons", title: "缺點" },
  { id: "risks", title: "風險" },
  { id: "invalid", title: "什麼情況會失效" },
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

/** 術語白話解釋：第一次出現時就地補一句人話 */
const TERMS: { term: string; plain: string }[] = [
  { term: "黃金交叉", plain: "短期均線往上穿過長期均線" },
  { term: "死亡交叉", plain: "短期均線往下穿過長期均線" },
  { term: "均線", plain: "過去 N 根收盤價的平均，代表那段時間的平均成本" },
  { term: "突破", plain: "收盤價超過前一段時間的最高價" },
  { term: "支撐", plain: "跌到這個價位實際有人買、價格被接住" },
  { term: "壓力", plain: "漲到這個價位實際有人賣、價格被壓回" },
  { term: "停損", plain: "錯了要在哪裡認錯出場" },
  { term: "停利", plain: "對了要在哪裡先收割" },
  { term: "回撤", plain: "從高點往後算最深的跌幅" },
  { term: "波動率", plain: "價格上下震的幅度，越大越難抱" },
  { term: "標準差", plain: "衡量價格偏離平均多少的統計量" },
  { term: "ATR", plain: "平均真實區間，一根 K 線平均波動多少" },
  { term: "超賣", plain: "跌得太急，短線偏離平均太多" },
  { term: "超買", plain: "漲得太急，短線偏離平均太多" },
  { term: "再平衡", plain: "把部位比例調回原本設定的比重" },
  { term: "定期定額", plain: "固定時間買固定金額，不看價格" },
  { term: "網格", plain: "事先劃好幾個價位，跌一格買、漲一格賣" },
  { term: "槓桿", plain: "用放大倍數持有，賺賠都放大" },
  { term: "部位", plain: "你實際投入的資金比重" },
  { term: "乖離", plain: "價格離平均線多遠" },
  { term: "通道", plain: "用最高與最低價框出來的上下界" },
  { term: "快線", plain: "短天期均線，反應快、雜訊也多" },
  { term: "慢線", plain: "長天期均線，反應慢、代表主要方向" },
  { term: "均值回歸", plain: "偏離平均太多時，傾向回到平均" },
  { term: "跳空", plain: "開盤直接跳過前一天的價位，中間沒有成交" },
  { term: "量能", plain: "成交量，代表有多少人真的在這價位交易" },
  { term: "流動性", plain: "能不能快速買賣而不影響價格" },
];

const TERM_PATTERN = new RegExp(
  "(" + TERMS.map((item) => item.term).sort((a, b) => b.length - a.length).join("|") + ")",
  "g",
);
const TERM_MAP = new Map(TERMS.map((item) => [item.term, item.plain]));

/** 把文字裡的術語加上白話解釋（同一段只解釋第一次） */
function WithTerms({ text }: { text: string }) {
  const seen = new Set<string>();
  const nodes: ReactNode[] = [];
  const parts = text.split(TERM_PATTERN);
  parts.forEach((part, index) => {
    if (!part) return;
    const plain = TERM_MAP.get(part);
    if (!plain) {
      nodes.push(<span key={index}>{part}</span>);
      return;
    }
    const first = !seen.has(part);
    seen.add(part);
    nodes.push(
      <span key={index}>
        <span className="border-b border-dotted border-line-strong text-fg">{part}</span>
        {first ? (
          <span className="text-fg-3">（白話：{plain}）</span>
        ) : null}
      </span>,
    );
  });
  return <>{nodes}</>;
}

type Props = {
  symbol: string;
  market: string;
  interval: string;
  strategies: Strategy[];
  strategyId: string;
  onStrategyChange: (id: string) => void;
  bars: Bar[];
  loading: boolean;
  error: string | null;
  motionEnabled: boolean;
  theme: ChartTheme;
  showGrid: boolean;
  dataTo: number | null;
  onClose: () => void;
};

/**
 * 教學視圖：獨立模式，不改動主圖的預設（主圖仍只畫 K 線、指標預設關閉）。
 *
 * 左邊是「這條規則在圖上長什麼樣」的實際示範，右邊是八個可切換的教學區塊。
 * 圖上每一個價位線與標記都由 tutorial-view 的計算結果產生，
 * 切「符合條件／不符合條件」會換成資料中真實符合／不符合的那一段。
 */
export function TutorialWorkbench({
  symbol,
  market,
  interval,
  strategies,
  strategyId,
  onStrategyChange: onStrategyChangeProp,
  bars,
  loading,
  error,
  motionEnabled,
  theme,
  showGrid,
  dataTo,
  onClose,
}: Props) {
  const [section, setSection] = useState<SectionId>("what");
  const [state, setState] = useState<"match" | "mismatch">("match");
  const [concept, setConcept] = useState<ConceptId | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const strategy = strategies.find((item) => item.id === strategyId) ?? null;

  /** 換策略時回到初始狀態，避免上一策略的概念示範蓋住新策略的圖上示範 */
  const selectStrategy = (id: string) => {
    setConcept(null);
    setState("match");
    setSection("what");
    onStrategyChangeProp(id);
  };

  const demo = useMemo(() => buildStrategyDemo(strategyId, bars), [strategyId, bars]);
  const conceptDemo = useMemo(
    () => (concept ? buildConceptDemo(concept, bars) : null),
    [concept, bars],
  );

  const scene: DemoScene = conceptDemo ? conceptDemo.scene : state === "match" ? demo.matched : demo.unmatched;
  /** 這個策略缺資料：狀態切換要明確顯示資料不足，不能假裝有符合／不符合 */
  const cannotDemo = !conceptDemo && demo.current === "unknown" && Boolean(demo.missing);
  const extraSeries = conceptDemo ? conceptDemo.extra : demo.extra;

  /* 聚焦時間窗：把示範那一段 K 線放進畫面（仍是同一份實際資料的切片） */
  const window_ = useMemo(() => {
    const focus = scene.focusIndex;
    if (bars.length === 0) return { bars: [] as Bar[], start: 0 };
    if (focus === null) {
      const start = Math.max(0, bars.length - 120);
      return { bars: bars.slice(start), start };
    }
    const start = Math.max(0, focus - 80);
    const end = Math.min(bars.length, focus + 20);
    return { bars: bars.slice(start, end), start };
  }, [bars, scene.focusIndex]);

  const windowExtra = useMemo(
    () =>
      extraSeries.map((series) => ({
        id: series.id,
        label: series.label,
        color: series.color,
        values: series.values.slice(window_.start, window_.start + window_.bars.length),
      })),
    [extraSeries, window_],
  );

  /**
   * 價格軸標籤分層：太靠近現價或彼此太近的價位線只畫線、不標軸標籤，
   * 避免像「現價 2295.00」壓住「第 3 格 2298.33」這種情況。
   * 所有價位仍完整列在下方「圖上標註」清單裡。
   */
  const labelPlan = useMemo(() => {
    const bars = window_.bars;
    const highs: number[] = [];
    const lows: number[] = [];
    bars.forEach((bar) => {
      if (typeof bar.high === "number" && Number.isFinite(bar.high)) highs.push(bar.high);
      if (typeof bar.low === "number" && Number.isFinite(bar.low)) lows.push(bar.low);
    });
    const max = highs.length > 0 ? Math.max(...highs) : null;
    const min = lows.length > 0 ? Math.min(...lows) : null;
    const range = max !== null && min !== null && max > min ? max - min : null;
    const lastClose = bars.length > 0 ? bars[bars.length - 1].close : null;

    const keep = new Set<string>();
    const keptValues: number[] = [];
    if (range === null) {
      scene.levels.forEach((level) => keep.add(level.id));
      return { keep, range: null, labeled: [] as number[], minGapPct: null as number | null };
    }

    const nearClose = 0.012;
    const minGap = 0.015;
    [...scene.levels]
      .sort((a, b) => b.value - a.value)
      .forEach((level) => {
        if (typeof lastClose === "number" && Math.abs(level.value - lastClose) / range < nearClose) return;
        if (keptValues.some((value) => Math.abs(value - level.value) / range < minGap)) return;
        keptValues.push(level.value);
        keep.add(level.id);
      });

    let minGapPct: number | null = null;
    const sorted = [...keptValues].sort((a, b) => b - a);
    for (let index = 1; index < sorted.length; index += 1) {
      const gap = ((sorted[index - 1] - sorted[index]) / range) * 100;
      if (minGapPct === null || gap < minGapPct) minGapPct = gap;
    }
    return { keep, range, labeled: sorted, minGapPct };
  }, [scene, window_]);

  /* 示範標註 → 圖表要吃的 overlays 形狀（全部由實際計算的價位組成） */
  const demoOverlays = useMemo<OverlaysPayload>(() => {
    const lastTs = window_.bars.length > 0 ? window_.bars[window_.bars.length - 1].ts : null;
    const firstTs = window_.bars.length > 0 ? window_.bars[0].ts : null;
    return {
      symbol,
      market,
      interval,
      barsUsed: window_.bars.length,
      dataFrom: firstTs,
      dataTo: lastTs,
      computedAt: null,
      levels: scene.levels.map((level) => ({
        id: level.id,
        kind: level.kind,
        label: level.label,
        value: level.value,
        sourceTs: null,
        reason: level.reason,
        method: "教學示範・實際 K 線計算",
        strategyId,
        axisLabel: labelPlan.keep.has(level.id),
      })),
      trendlines: [],
      events: [],
      positions: scene.position
        ? [
            {
              strategy: strategyId,
              state: scene.position.state,
              entryTs: scene.position.entryTs,
              entryPrice: scene.position.entryPrice,
              stopLoss: scene.position.stopLoss,
              takeProfit: scene.position.takeProfit,
              atr: scene.position.atr,
              reason: scene.position.reason,
              strategyId,
            },
          ]
        : [],
      markers: scene.marks.map((mark) => ({
        ts: mark.ts,
        side: mark.side,
        price: mark.price,
        label: mark.label,
        reason: mark.reason,
        strategyId,
      })),
    };
  }, [scene, strategyId, symbol, market, interval, window_, labelPlan]);

  /* 「你正在看的示範段落」與「最新一根」是兩件事：兩個日期都標出來 */
  const focusBar = scene.focusIndex !== null ? bars[scene.focusIndex] ?? null : null;
  const latestBar = bars.length > 0 ? bars[bars.length - 1] : null;
  const focusLabel = focusBar
    ? formatDateTime(focusBar.ts) + "（第 " + ((scene.focusIndex ?? 0) + 1) + "／" + bars.length + " 根）"
    : "尚未提供";

  /* 鍵盤：Esc 關閉、←→ 切換區塊 */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
        return;
      }
      const index = SECTIONS.findIndex((item) => item.id === section);
      if (event.key === "ArrowRight") {
        setSection(SECTIONS[Math.min(index + 1, SECTIONS.length - 1)].id);
      } else if (event.key === "ArrowLeft") {
        setSection(SECTIONS[Math.max(index - 1, 0)].id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [section, onClose]);

  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  const body = sectionBody(section, strategy, !cannotDemo);

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label="教學模式"
      tabIndex={-1}
      data-tutorial-view=""
      className="fixed inset-0 z-40 overflow-y-auto scroll-area bg-ink-950/98 backdrop-blur-sm"
    >
      <div className="mx-auto flex min-h-full w-full max-w-[1600px] flex-col gap-3 px-3 py-3 sm:px-5 sm:py-4">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-3">
          <div className="min-w-0">
            <h1 className="text-title font-bold text-fg">
              教學模式
              <span className="mono ml-2 text-label font-normal text-fg-3">
                {symbol} · {interval}
              </span>
            </h1>
            <p className="mt-1 text-label text-fg-2">
              每一條規則都在圖上示範一次；數值由目前這份 K 線算出，切換「符合／不符合條件」會換成資料中真實的那一段。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {demo.current !== "unknown" ? (
              <Badge variant="outline">
                最新一根{latestBar ? "（" + formatDateTime(latestBar.ts) + "）" : ""}：
                {demo.current === "match" ? "符合條件" : "不符合條件"}
              </Badge>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              className="t-fast flex items-center gap-1 rounded-key border border-line-strong px-2.5 py-1 text-label text-fg-2 hover:text-fg"
            >
              <Cross2Icon aria-hidden className="size-3" />
              回到行情
            </button>
          </div>
        </header>

        {/* 策略選擇 */}
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="選擇策略">
          {strategies.length === 0 ? (
            <p className="text-label text-fg-3">{loading ? "策略清單載入中…" : "策略清單" + MISSING}</p>
          ) : (
            strategies.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={item.id === strategyId}
                onClick={() => selectStrategy(item.id)}
                className={cn(
                  "t-fast rounded-key border px-2.5 py-1 text-label",
                  item.id === strategyId
                    ? "border-accent/60 bg-accent-soft font-bold text-accent"
                    : "border-line text-fg-3 hover:border-line-strong hover:text-fg-2",
                )}
              >
                {item.name}
              </button>
            ))
          )}
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1.55fr)_minmax(360px,1fr)]">
          {/* 圖上示範 */}
          <section className="flex min-w-0 flex-col gap-2 rounded-panel border border-line bg-ink-900 p-2 sm:p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5" role="group" aria-label="切換條件狀態">
                {cannotDemo ? (
                  <span
                    data-demo-unavailable=""
                    className="rounded-key border border-line-strong bg-ink-850 px-2.5 py-1 text-label font-bold text-fg-2"
                  >
                    資料不足・無法示範
                  </span>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setConcept(null);
                        setState("match");
                      }}
                      aria-pressed={!concept && state === "match"}
                      className={cn(
                        "t-fast rounded-key border px-2.5 py-1 text-label",
                        !concept && state === "match"
                          ? "border-up/60 bg-up/10 font-bold text-up"
                          : "border-line text-fg-3 hover:text-fg-2",
                      )}
                    >
                      符合條件
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConcept(null);
                        setState("mismatch");
                      }}
                      aria-pressed={!concept && state === "mismatch"}
                      className={cn(
                        "t-fast rounded-key border px-2.5 py-1 text-label",
                        !concept && state === "mismatch"
                          ? "border-down/60 bg-down/10 font-bold text-down"
                          : "border-line text-fg-3 hover:text-fg-2",
                      )}
                    >
                      不符合條件
                    </button>
                  </>
                )}
              </div>
              <p className="mono text-label text-fg-3">
                {conceptDemo ? "概念示範" : demo.period ?? ""}
              </p>
            </div>

            {cannotDemo ? (
              <div
                data-demo-missing=""
                className="rounded-key border border-line-strong bg-ink-850 px-2.5 py-2"
              >
                <p className="text-label font-bold text-fg-2">{demo.missing}</p>
                {demo.needs && demo.needs.length > 0 ? (
                  <>
                    <p className="mt-1 text-label text-fg-3">要在圖上示範，需要這些資料：</p>
                    <ul className="mt-1 space-y-0.5">
                      {demo.needs.map((need, index) => (
                        <li key={index} className="flex gap-1.5 text-label leading-relaxed text-fg-2">
                          <span aria-hidden className="mt-[7px] size-1 shrink-0 rounded-full bg-fg-3" />
                          <span>{need}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
                <p className="mt-1 text-label text-fg-3">
                  下面的 K 線仍是實際資料；但沒有上述資料就算不出這個策略的判定，所以圖上不標任何價位或買賣點。
                </p>
              </div>
            ) : (
              <>
                <p
                  data-demo-verdict={concept ? "concept" : state}
                  className={cn(
                    "rounded-key border px-2.5 py-1.5 text-label leading-relaxed",
                    concept || state === "match"
                      ? "border-up/30 bg-up/5 text-fg-2"
                      : "border-line-strong bg-ink-850 text-fg-2",
                  )}
                >
                  {scene.verdict}
                </p>
                <p data-demo-focus={focusBar ? String(focusBar.ts) : ""} className="mono text-label text-fg-3">
                  你正在看的示範段落：{focusLabel}
                  {latestBar ? "　·　最新一根：" + formatDateTime(latestBar.ts) : ""}
                </p>
              </>
            )}

            {window_.bars.length > 0 ? (
              <div
                className="relative w-full overflow-hidden"
                data-demo-geom={
                  labelPlan.range !== null
                    ? "range=" + labelPlan.range.toFixed(2) + ";labels=" + labelPlan.labeled.length + ";minGapPct=" + (labelPlan.minGapPct === null ? "-" : labelPlan.minGapPct.toFixed(2))
                    : "range=-"
                }
              >
                <CandleChart
                  bars={window_.bars}
                  indicators={null}
                  interval={interval}
                  overlays={demoOverlays}
                  activeStrategies={[strategyId]}
                  strategyNames={strategy ? { [strategyId]: strategy.name } : {}}
                  hoveredAnnotationId={null}
                  motionEnabled={motionEnabled}
                  chartType="candle"
                  showGrid={showGrid}
                  showVolume={false}
                  showCrosshairLegend
                  maPeriods={[]}
                  extraSeries={windowExtra}
                  theme={theme}
                />
              </div>
            ) : (
              <p className="py-10 text-center text-label text-fg-3">
                {bars.length === 0 ? (loading ? "K 線載入中…" : "K 線" + MISSING) : "這個狀態在目前資料裡沒有可示範的片段"}
              </p>
            )}

            {/* 概念示範 */}
            <div className="flex flex-wrap items-center gap-1.5 border-t border-line pt-2">
              <span className="text-label text-fg-3">概念示範</span>
              {(Object.keys(CONCEPT_TITLE) as ConceptId[]).map((id) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={concept === id}
                  onClick={() => setConcept(concept === id ? null : id)}
                  className={cn(
                    "t-fast rounded-key border px-2 py-0.5 text-label",
                    concept === id
                      ? "border-accent/60 bg-accent-soft font-bold text-accent"
                      : "border-line text-fg-3 hover:text-fg-2",
                  )}
                >
                  {CONCEPT_TITLE[id]}
                </button>
              ))}
            </div>

            {conceptDemo ? (
              <p className="text-label leading-relaxed text-fg-2">
                <WithTerms text={conceptDemo.body} />
              </p>
            ) : null}

            {/* 圖上標註清單：每個價位與標記都附上計算理由 */}
            <div className={cn("mt-1 grid grid-cols-1 gap-1.5 sm:grid-cols-2", cannotDemo && "hidden")}>
              {scene.levels.map((level) => (
                <div
                  key={level.id}
                  data-demo-level=""
                  data-demo-labeled={labelPlan.keep.has(level.id) ? "1" : "0"}
                  data-demo-value={String(level.value)}
                  className="rounded-key border border-line px-2 py-1.5"
                >
                  <p className="mono text-label text-fg">{level.label}</p>
                  <p className="mt-0.5 text-label leading-relaxed text-fg-3">{level.reason}</p>
                </div>
              ))}
              {scene.marks.map((mark, index) => (
                <div key={mark.ts + "-" + index} data-demo-mark="" className="rounded-key border border-line px-2 py-1.5">
                  <p className={cn("mono text-label", mark.side === "buy" ? "text-up" : "text-down")}>
                    {mark.side === "buy" ? "買" : "賣"} · {mark.label}
                  </p>
                  <p className="mt-0.5 text-label leading-relaxed text-fg-3">{mark.reason}</p>
                </div>
              ))}
              {scene.levels.length === 0 && scene.marks.length === 0 ? (
                <p className="text-label text-fg-3">這個狀態沒有圖上標註（{MISSING}）</p>
              ) : null}
            </div>

            {scene.evidence.length > 0 ? (
              <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-line pt-2 sm:grid-cols-3">
                {scene.evidence.map((item) => (
                  <div key={item.label} className="min-w-0">
                    <dt className="text-label text-fg-3">{item.label}</dt>
                    <dd className="mono truncate text-label text-fg-2">{item.text}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </section>

          {/* 教學區塊 */}
          <section className="flex min-w-0 flex-col gap-2 rounded-panel border border-line bg-ink-900 p-3">
            <div className="flex flex-wrap gap-1" role="tablist" aria-label="教學區塊">
              {SECTIONS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={section === item.id}
                  onClick={() => setSection(item.id)}
                  className={cn(
                    "t-fast rounded-key border px-2 py-0.5 text-label",
                    section === item.id
                      ? "border-accent/60 bg-accent-soft font-bold text-accent"
                      : "border-line text-fg-3 hover:text-fg-2",
                  )}
                >
                  {item.title}
                </button>
              ))}
            </div>

            <div className="scroll-area min-h-0 flex-1 overflow-y-auto pr-1" data-scroll-area="tutorial">
              <h2 className="text-secondary font-bold text-fg">
                {strategy?.name ?? (loading ? "載入中" : MISSING)}
                <span className="mono ml-2 text-label font-normal text-fg-3">{strategyId}</span>
              </h2>
              <div className="mt-1 flex flex-wrap items-center gap-1">
                {strategy?.difficulty ? <Badge variant="outline">難度 {strategy.difficulty}</Badge> : null}
                {strategy?.riskLevel ? <Badge variant="outline">風險 {strategy.riskLevel}</Badge> : null}
                {strategy?.type ? (
                  <Badge variant="outline">
                    {STRATEGY_TYPE_LABEL[strategy.type] ?? strategy.type}
                  </Badge>
                ) : null}
                {dataTo ? (
                  <span className="mono text-label text-fg-3">資料截至 {formatDateTime(dataTo)}</span>
                ) : null}
              </div>

              {demo.missing ? (
                <p className="mt-3 rounded-key border border-line px-2 py-1.5 text-label text-fg-3">
                  {demo.missing}
                </p>
              ) : null}

              <div key={section} className={cn("mt-3", motionEnabled && "tutorial-step")}>
                {body.heading ? (
                  <p className="mono text-label text-fg-3">{body.heading}</p>
                ) : null}
                <h3 className="mt-1 text-body font-bold text-fg">
                  {SECTIONS.find((item) => item.id === section)?.title}
                </h3>
                {body.paragraphs.length === 0 && body.bullets.length === 0 ? (
                  <p className="mt-2 text-label text-fg-3">這個區塊的內容{MISSING}</p>
                ) : null}
                {body.paragraphs.map((paragraph, index) => (
                  <p key={index} className="mt-2 whitespace-pre-line text-label leading-relaxed text-fg-2">
                    <WithTerms text={paragraph} />
                  </p>
                ))}
                {body.bullets.length > 0 ? (
                  <ul className="mt-2 space-y-1">
                    {body.bullets.map((bullet, index) => (
                      <li key={index} className="flex gap-1.5 text-label leading-relaxed text-fg-2">
                        <span aria-hidden className="mt-[7px] size-1 shrink-0 rounded-full bg-fg-3" />
                        <span>
                          <WithTerms text={bullet} />
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {body.footer ? (
                  <p className="mt-3 rounded-key border border-line px-2 py-1.5 text-label leading-relaxed text-fg-3">
                    <WithTerms text={body.footer} />
                  </p>
                ) : null}
              </div>

              {strategy?.sources && strategy.sources.length > 0 ? (
                <div className="mt-4 border-t border-line pt-2">
                  <p className="text-label font-bold text-fg-3">出處</p>
                  <ul className="mt-1 space-y-1">
                    {strategy.sources.map((source, index) => (
                      <li key={index} className="text-label leading-relaxed text-fg-3">
                        {source.label}
                        {source.author ? " · " + source.author : ""}
                        {source.year ? "（" + source.year + "）" : ""}
                        {source.url ? (
                          <a
                            href={source.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="t-fast ml-1 text-fg-2 underline decoration-dotted underline-offset-2 hover:text-accent"
                          >
                            連結
                          </a>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <p className="mt-3 border-t border-line pt-2 text-label text-fg-3">{DISCLAIMER}</p>
            </div>

            {error ? <p className="text-label text-fg-3">{error}（教學內容 {MISSING}）</p> : null}
          </section>
        </div>
      </div>
    </div>
  );
}

type SectionBody = {
  heading: string | null;
  paragraphs: string[];
  bullets: string[];
  footer: string | null;
};

/** 八個區塊的內容對應：靜態說明取自後端策略資料，數值由上面的計算補上 */
function sectionBody(section: SectionId, strategy: Strategy | null, canDemo = true): SectionBody {
  if (!strategy) {
    return { heading: null, paragraphs: [], bullets: [], footer: null };
  }
  const pros = strategy.pros ?? [];
  const cons = strategy.cons ?? [];
  switch (section) {
    case "what":
      return {
        heading: "原理",
        paragraphs: [strategy.plain, strategy.principle].filter(
          (item): item is string => typeof item === "string" && item.trim() !== "",
        ),
        bullets: [],
        footer: null,
      };
    case "chart":
      return {
        heading: "圖上示範",
        paragraphs: strategy.chartHint ? [strategy.chartHint] : [],
        bullets: canDemo
          ? [
              "左圖每一個價位線與買賣標記都由目前這份 K 線算出來，不是畫上去的示意圖。",
              "切「符合條件」會跳到資料中最近一次真的成立的 K 線；切「不符合條件」會停在最近一根，並列出還差多少。",
              "下方「概念示範」可以單獨看均線交叉、突破、支撐壓力、停損停利與回撤。",
            ]
          : [
              "這個策略缺示範需要的資料，所以圖上不標任何價位線或買賣點，只留實際 K 線。",
              "左圖上方已列出「需要哪些資料」；補齊之後這裡才會出現圖上示範。",
              "下方「概念示範」是通用的技術概念，仍然可以看。",
            ],
        footer: null,
      };
    case "entry":
      return {
        heading: "規則",
        paragraphs: strategy.entryRules ? [strategy.entryRules] : [],
        bullets: [],
        footer: strategy.commonMistake ? "常見誤用：" + strategy.commonMistake : null,
      };
    case "exit":
      return {
        heading: "規則",
        paragraphs: strategy.exitRules ? [strategy.exitRules] : [],
        bullets: [],
        footer: null,
      };
    case "pros":
      return { heading: "什麼時候好用", paragraphs: [], bullets: pros, footer: null };
    case "cons":
      return { heading: "什麼時候難用", paragraphs: [], bullets: cons, footer: null };
    case "risks":
      return {
        heading: "風險等級 " + (strategy.riskLevel ?? MISSING),
        paragraphs: strategy.risk ? [strategy.risk] : [],
        bullets: [],
        footer: null,
      };
    case "invalid":
      return {
        heading: "不適用",
        paragraphs: strategy.notApplicable ? [strategy.notApplicable] : [],
        bullets: [],
        footer: strategy.signalAvailable
          ? null
          : "這個策略的即時訊號" + MISSING + "：" + (strategy.signalUnavailableReason ?? ""),
      };
    default:
      return { heading: null, paragraphs: [], bullets: [], footer: null };
  }
}
