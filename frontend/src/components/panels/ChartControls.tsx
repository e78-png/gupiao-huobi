import type { ReactNode } from "react";

export type ChartControlsProps = {
  chartType: "candle" | "line";
  onChartType: (value: "candle" | "line") => void;
  showGrid: boolean;
  onShowGrid: (value: boolean) => void;
  showVolume: boolean;
  onShowVolume: (value: boolean) => void;
  maPeriods: number[];
  onMaPeriods: (value: number[]) => void;
  activeIndicators: string[];
  onActiveIndicators: (value: string[]) => void;
  /** 實際疊在圖上的指標 id（父層最多兩個） */
  chartIndicatorIds?: string[];
  rsiPeriod?: number;
  onRsiPeriod?: (v: number) => void;
  rsiOversold?: number;
  onRsiOversold?: (v: number) => void;
  rsiOverbought?: number;
  onRsiOverbought?: (v: number) => void;
  bollPeriod?: number;
  onBollPeriod?: (v: number) => void;
  bollDev?: number;
  onBollDev?: (v: number) => void;
  indicatorLabels?: Record<string, string>;
};

const MA_OPTIONS = [5, 10, 20, 60, 120, 240];

const INDICATORS: { id: string; label: string }[] = [
  { id: "ma", label: "MA" },
  { id: "macd", label: "MACD" },
  { id: "kdj", label: "KDJ" },
  { id: "rsi", label: "RSI" },
  { id: "boll", label: "布林通道" },
];

export function ChartControls({
  chartType,
  onChartType,
  showGrid,
  onShowGrid,
  showVolume,
  onShowVolume,
  maPeriods,
  onMaPeriods,
  activeIndicators,
  onActiveIndicators,
  chartIndicatorIds,
  rsiPeriod,
  onRsiPeriod,
  rsiOversold,
  onRsiOversold,
  rsiOverbought,
  onRsiOverbought,
  bollPeriod,
  onBollPeriod,
  bollDev,
  onBollDev,
  indicatorLabels,
}: ChartControlsProps) {
  const labelOf = (id: string, fallback: string) =>
    indicatorLabels?.[id] ?? fallback;

  const toggleMaPeriod = (period: number) => {
    if (maPeriods.includes(period)) {
      onMaPeriods(maPeriods.filter((item) => item !== period));
    } else {
      onMaPeriods([...maPeriods, period].sort((a, b) => a - b));
    }
  };

  /** 關掉 MA 時順手清掉週期，避免「指標關了但均線還留著」 */
  const toggleIndicator = (id: string) => {
    const on = activeIndicators.includes(id);
    if (on) {
      onActiveIndicators(activeIndicators.filter((item) => item !== id));
      if (id === "ma") onMaPeriods([]);
    } else {
      onActiveIndicators([...activeIndicators, id]);
    }
  };

  const clearAll = () => {
    onActiveIndicators([]);
    onMaPeriods([]);
  };

  /* 父層沒給 chartIndicatorIds 時，視為開啟中的指標都疊在圖上 */
  const onChart = (id: string) =>
    chartIndicatorIds
      ? chartIndicatorIds.includes(id)
      : activeIndicators.includes(id);

  return (
    <div className="flex flex-col gap-3 rounded-[6px] border border-line p-3">
      {/* 圖表型態／網格／成交量 */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] text-fg-3">圖表型態</span>
          <ToggleButton
            active={chartType === "candle"}
            onClick={() => onChartType("candle")}
          >
            K 線
          </ToggleButton>
          <ToggleButton
            active={chartType === "line"}
            onClick={() => onChartType("line")}
          >
            折線
          </ToggleButton>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] text-fg-3">網格</span>
          <ToggleButton active={showGrid} onClick={() => onShowGrid(!showGrid)}>
            {showGrid ? "開" : "關"}
          </ToggleButton>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] text-fg-3">成交量</span>
          <ToggleButton
            active={showVolume}
            onClick={() => onShowVolume(!showVolume)}
          >
            {showVolume ? "開" : "關"}
          </ToggleButton>
        </div>
      </div>

      {/* 均線週期 */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-line pt-2">
        <span className="text-[11px] text-fg-3">均線</span>
        {MA_OPTIONS.map((period) => (
          <Chip
            key={period}
            active={maPeriods.includes(period)}
            onClick={() => toggleMaPeriod(period)}
          >
            {period}
          </Chip>
        ))}
        <span className="text-[11px] text-fg-3">
          {maPeriods.length === 0 ? "未選取" : `已選 ${maPeriods.join("、")}`}
        </span>
      </div>

      {/* 指標 */}
      <div className="flex flex-col gap-2 border-t border-line pt-2">
        {INDICATORS.map((indicator) => {
          const on = activeIndicators.includes(indicator.id);
          const label = labelOf(indicator.id, indicator.label);
          return (
            <div
              key={indicator.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1.5"
            >
              <span className="w-20 shrink-0 text-[11px] text-fg-2">{label}</span>
              <ToggleButton active={on} onClick={() => toggleIndicator(indicator.id)}>
                {on ? "開" : "關"}
              </ToggleButton>

              {on && indicator.id === "rsi" ? (
                <>
                  <NumberField
                    label="期間"
                    value={rsiPeriod}
                    min={2}
                    max={60}
                    onChange={(value) => onRsiPeriod?.(value)}
                  />
                  <NumberField
                    label="超買"
                    value={rsiOverbought}
                    min={50}
                    max={100}
                    onChange={(value) => onRsiOverbought?.(value)}
                  />
                  <NumberField
                    label="超賣"
                    value={rsiOversold}
                    min={0}
                    max={50}
                    onChange={(value) => onRsiOversold?.(value)}
                  />
                </>
              ) : null}

              {on && indicator.id === "boll" ? (
                <>
                  <NumberField
                    label="期間"
                    value={bollPeriod}
                    min={5}
                    max={120}
                    onChange={(value) => onBollPeriod?.(value)}
                  />
                  <NumberField
                    label="倍數"
                    value={bollDev}
                    min={0.5}
                    max={5}
                    step={0.1}
                    onChange={(value) => onBollDev?.(value)}
                  />
                </>
              ) : null}

              {on ? <StatusMark onChart={onChart(indicator.id)} /> : null}
            </div>
          );
        })}
      </div>

      {/* 底部：上限提示與清空 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2">
        <span className="text-[11px] text-fg-3">
          {activeIndicators.length > 2
            ? "圖上最多同時疊兩種指標，超出的移到圖下方明細表"
            : `已開啟 ${activeIndicators.length} 種指標`}
        </span>
        <button
          type="button"
          onClick={clearAll}
          className="t-fast rounded-[6px] border border-line px-2 py-0.5 text-[11px] text-fg-3 hover:text-fg-2"
        >
          清空指標
        </button>
      </div>
    </div>
  );
}

/** 開／關按鈕 */
function ToggleButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={
        "t-fast rounded-[6px] border px-2 py-0.5 text-[11px] " +
        (active
          ? "border-[rgba(217,164,65,0.55)] bg-accent-soft text-accent"
          : "border-line text-fg-3 hover:text-fg-2")
      }
    >
      {children}
    </button>
  );
}

/** 可選取的小 chip（用底線表示選取狀態） */
function Chip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={
        "t-fast mono tnum rounded-[6px] border-b-2 px-2 py-0.5 text-[11px] " +
        (active
          ? "border-b-accent bg-accent-soft text-accent"
          : "border-b-transparent text-fg-3 hover:text-fg-2")
      }
    >
      {children}
    </button>
  );
}

/** 指標狀態：圖上＝實心方塊，明細表＝空心方塊 */
function StatusMark({ onChart }: { onChart: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] text-fg-3">
      <span
        className={
          onChart
            ? "inline-block h-2 w-2 rounded-[1px] bg-accent"
            : "inline-block h-2 w-2 rounded-[1px] border border-line-strong"
        }
      />
      {onChart ? "圖上" : "明細表"}
    </span>
  );
}

/** 數字參數輸入 */
function NumberField({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
}: {
  label: string;
  value: number | undefined;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="flex items-center gap-1 text-[11px] text-fg-3">
      {label}
      <input
        type="number"
        value={value ?? ""}
        min={min}
        max={max}
        step={step}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (!Number.isFinite(next)) return;
          onChange(Math.min(max, Math.max(min, next)));
        }}
        className="mono tnum w-16 rounded-[6px] border border-line bg-ink-900 px-1.5 py-0.5 text-[11px] text-fg"
      />
    </label>
  );
}
