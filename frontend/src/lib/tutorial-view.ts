/**
 * 教學視圖的「圖上示範」資料層。
 *
 * 規則（2026-12-13 使用者要求）：
 * - 教學不能只有文字：每一條規則都要能在 K 線圖上看到實際示範。
 * - 所有數值、價位、標記位置一律由實際 K 線算出，抓不到就回 null，
 *   由 UI 顯示「尚未提供」。這裡不寫死任何範例數字。
 * - 兩種狀態都由資料產生：
 *   「符合條件」= 資料中最近一次真的符合進場／出場規則的那根 K 線；
 *   「不符合條件」= 最近一根、規則明確不成立的 K 線（含差距數值）。
 */

import type { Bar } from "../types";
import { COLOR_ACCENT, COLOR_DOWN, COLOR_NEUTRAL, COLOR_NEUTRAL_DIM, COLOR_UP } from "./overlays";

export type DemoMark = {
  ts: number;
  price: number;
  side: "buy" | "sell";
  label: string;
  reason: string;
};

export type DemoLevel = {
  id: string;
  kind: "support" | "resistance";
  label: string;
  value: number;
  reason: string;
};

export type DemoPosition = {
  state: string;
  entryTs: number | null;
  entryPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  atr: number | null;
  reason: string | null;
};

export type DemoEvidence = {
  label: string;
  text: string;
};

export type DemoExtra = {
  id: string;
  label: string;
  color: string;
  values: (number | null)[];
};

/** 圖上要畫的一組示範（一個狀態一組） */
export type DemoScene = {
  /** 這個狀態在這份資料裡代表什麼 */
  verdict: string;
  levels: DemoLevel[];
  marks: DemoMark[];
  position: DemoPosition | null;
  evidence: DemoEvidence[];
  /** 要聚焦的 K 線索引（讓示範落在畫面內）；null＝資料不足 */
  focusIndex: number | null;
};

export type StrategyDemo = {
  strategyId: string;
  /** 參數說明（例：快線 10 日／慢線 30 日） */
  period: string | null;
  /** 疊在主圖的線（均線、通道） */
  extra: DemoExtra[];
  /** 符合條件 */
  matched: DemoScene;
  /** 不符合條件 */
  unmatched: DemoScene;
  /** 實際資料目前是哪一種狀態 */
  current: "match" | "mismatch" | "unknown";
  /** 資料不足時的原因 */
  missing: string | null;
  /** 資料不足時，明確列出需要哪些資料才能示範 */
  needs?: string[];
};

const EMPTY_SCENE = (verdict: string): DemoScene => ({
  verdict,
  levels: [],
  marks: [],
  position: null,
  evidence: [],
  focusIndex: null,
});

function isNum(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function closesOf(bars: Bar[]): (number | null)[] {
  return bars.map((bar) => (isNum(bar.close) ? bar.close : null));
}

export function sma(values: (number | null)[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  let sum = 0;
  let count = 0;
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    if (isNum(value)) {
      sum += value;
      count += 1;
    }
    if (i >= period) {
      const drop = values[i - period];
      if (isNum(drop)) {
        sum -= drop;
        count -= 1;
      }
    }
    out.push(i >= period - 1 && count === period ? sum / period : null);
  }
  return out;
}

/** 移動視窗的標準差（母體） */
export function rollingSd(values: (number | null)[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let i = 0; i < values.length; i += 1) {
    if (i < period - 1) {
      out.push(null);
      continue;
    }
    const window = values.slice(i - period + 1, i + 1).filter(isNum);
    if (window.length < period) {
      out.push(null);
      continue;
    }
    const mean = window.reduce((acc, v) => acc + v, 0) / window.length;
    const variance = window.reduce((acc, v) => acc + (v - mean) ** 2, 0) / window.length;
    out.push(Math.sqrt(variance));
  }
  return out;
}

export function rollingHigh(bars: Bar[], period: number): (number | null)[] {
  return bars.map((_, i) => {
    if (i < period) return null;
    let best: number | null = null;
    for (let k = i - period; k < i; k += 1) {
      const high = bars[k].high;
      if (isNum(high) && (best === null || high > best)) best = high;
    }
    return best;
  });
}

export function rollingLow(bars: Bar[], period: number): (number | null)[] {
  return bars.map((_, i) => {
    if (i < period) return null;
    let best: number | null = null;
    for (let k = i - period; k < i; k += 1) {
      const low = bars[k].low;
      if (isNum(low) && (best === null || low < best)) best = low;
    }
    return best;
  });
}

export function rsi(values: (number | null)[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 0; i < values.length; i += 1) {
    const prev = values[i - 1];
    const cur = values[i];
    if (i === 0 || !isNum(prev) || !isNum(cur)) {
      out.push(null);
      continue;
    }
    const change = cur - prev;
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? -change : 0;
    if (i <= period) {
      avgGain += gain / period;
      avgLoss += loss / period;
      out.push(null);
      continue;
    }
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    if (avgLoss === 0) {
      out.push(100);
      continue;
    }
    const rs = avgGain / avgLoss;
    out.push(100 - 100 / (1 + rs));
  }
  return out;
}

/** 真實區間 ATR（簡化版：以前一根收盤為基準的真實區間平均） */
export function atr(bars: Bar[], period: number): (number | null)[] {
  const tr: (number | null)[] = bars.map((bar, i) => {
    if (!isNum(bar.high) || !isNum(bar.low)) return null;
    if (i === 0) return bar.high - bar.low;
    const prevClose = bars[i - 1].close;
    if (!isNum(prevClose)) return bar.high - bar.low;
    return Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - prevClose),
      Math.abs(bar.low - prevClose),
    );
  });
  const out: (number | null)[] = [];
  let sum = 0;
  let count = 0;
  for (let i = 0; i < tr.length; i += 1) {
    const value = tr[i];
    if (isNum(value)) {
      sum += value;
      count += 1;
    }
    if (i >= period) {
      const drop = tr[i - period];
      if (isNum(drop)) {
        sum -= drop;
        count -= 1;
      }
    }
    out.push(i >= period - 1 && count > 0 ? sum / Math.max(1, period) : null);
  }
  return out;
}

function fmt(value: number | null | undefined, digits = 2): string {
  if (!isNum(value)) return "尚未提供";
  return value.toFixed(digits);
}

function tsLabel(ts: number | null | undefined): string {
  if (!isNum(ts)) return "尚未提供";
  const date = new Date(ts > 1e11 ? ts : ts * 1000);
  if (Number.isNaN(date.getTime())) return "尚未提供";
  const pad = (value: number) => String(value).padStart(2, "0");
  return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
}

/** 最後一個「true」的位置 */
function lastIndexOf(predicate: (i: number) => boolean, end: number): number {
  for (let i = end; i >= 0; i -= 1) {
    if (predicate(i)) return i;
  }
  return -1;
}

type DemoContext = {
  bars: Bar[];
  close: (number | null)[];
  focusIndex: number | null;
};

function gapText(diff: number): string {
  const abs = Math.abs(diff);
  return abs < 1 ? abs.toFixed(3) : abs.toFixed(2);
}

function sceneOf(
  verdict: string,
  levels: DemoLevel[],
  marks: DemoMark[],
  position: DemoPosition | null,
  evidence: DemoEvidence[],
  focusIndex: number | null,
): DemoScene {
  return { verdict, levels, marks, position, evidence, focusIndex };
}

/* ── 各策略的示範 ─────────────────────────────────────────────── */

function demoSmaCross(ctx: DemoContext, fastPeriod = 10, slowPeriod = 30): StrategyDemo {
  const { bars, close } = ctx;
  const fast = sma(close, fastPeriod);
  const slow = sma(close, slowPeriod);
  const last = bars.length - 1;
  const extra: DemoExtra[] = [
    { id: "tut-fast", label: "快線 " + fastPeriod, color: COLOR_ACCENT, values: fast },
    { id: "tut-slow", label: "慢線 " + slowPeriod, color: COLOR_NEUTRAL, values: slow },
  ];
  const base = {
    strategyId: "sma_cross",
    period: "快線 " + fastPeriod + " 根／慢線 " + slowPeriod + " 根",
    extra,
  };
  if (last < slowPeriod + 2) {
    return {
      ...base,
      matched: EMPTY_SCENE("資料不足，無法示範"),
      unmatched: EMPTY_SCENE("資料不足，無法示範"),
      current: "unknown",
      missing: "目前只有 " + bars.length + " 根 K 線，畫慢線需要至少 " + (slowPeriod + 3) + " 根",
    };
  }

  const crossUp = (i: number) =>
    isNum(fast[i]) && isNum(slow[i]) && isNum(fast[i - 1]) && isNum(slow[i - 1])
      ? fast[i]! > slow[i]! && fast[i - 1]! <= slow[i - 1]!
      : false;
  const crossDown = (i: number) =>
    isNum(fast[i]) && isNum(slow[i]) && isNum(fast[i - 1]) && isNum(slow[i - 1])
      ? fast[i]! < slow[i]! && fast[i - 1]! >= slow[i - 1]!
      : false;

  const upIndex = lastIndexOf(crossUp, last);
  const downIndex = lastIndexOf(crossDown, last);
  const nowFast = fast[last];
  const nowSlow = slow[last];
  const above = isNum(nowFast) && isNum(nowSlow) ? nowFast > nowSlow : null;

  const levelFast: DemoLevel | null = isNum(nowFast)
    ? {
        id: "tut-cross-fast",
        kind: "resistance",
        label: "快線 " + fastPeriod + " · " + fmt(nowFast),
        value: nowFast,
        reason: "快線現在的位置：價格站上它才有多方優勢",
      }
    : null;

  if (upIndex < 0) {
    return {
      ...base,
      matched: EMPTY_SCENE("這段資料裡沒有出現黃金交叉"),
      unmatched: sceneOf(
        "這段資料裡沒有出現黃金交叉，所以沒有可示範的進場點",
        levelFast ? [levelFast] : [],
        [],
        null,
        [
          { label: "快線", text: fmt(nowFast) },
          { label: "慢線", text: fmt(nowSlow) },
          {
            label: "差距",
            text:
              isNum(nowFast) && isNum(nowSlow)
                ? (nowFast > nowSlow ? "快線在上 " : "快線在下 ") + gapText(nowFast - nowSlow)
                : "尚未提供",
          },
        ],
        last,
      ),
      current: "mismatch",
      missing: null,
    };
  }

  const crossUpTs = bars[upIndex].ts;
  const crossUpPrice = close[upIndex];
  const marks: DemoMark[] = [];
  if (isNum(crossUpPrice)) {
    marks.push({
      ts: crossUpTs,
      price: crossUpPrice,
      side: "buy",
      label: "黃金交叉進場 " + fmt(crossUpPrice),
      reason: "快線由下往上穿越慢線",
    });
  }
  if (downIndex > upIndex && isNum(close[downIndex])) {
    marks.push({
      ts: bars[downIndex].ts,
      price: close[downIndex]!,
      side: "sell",
      label: "死亡交叉出場 " + fmt(close[downIndex]),
      reason: "快線由上往下穿越慢線",
    });
  }

  const matched = sceneOf(
    "資料裡最近一次黃金交叉在 " + tsLabel(crossUpTs) + "（第 " + (bars.length - upIndex) + " 根之前）",
    [
      ...(levelFast ? [levelFast] : []),
      ...(isNum(crossUpPrice)
        ? [
            {
              id: "tut-cross-entry",
              kind: "support" as const,
              label: "交叉當根收盤 " + fmt(crossUpPrice),
              value: crossUpPrice,
              reason: "示範進場價：訊號成立那根 K 線的實際收盤",
            },
          ]
        : []),
    ],
    marks,
    isNum(crossUpPrice)
      ? {
          state: "已進場",
          entryTs: crossUpTs,
          entryPrice: crossUpPrice,
          stopLoss: null,
          takeProfit: null,
          atr: null,
          reason: "黃金交叉",
        }
      : null,
    [
      { label: "交叉日期", text: tsLabel(crossUpTs) },
      { label: "當時快線", text: fmt(fast[upIndex]) },
      { label: "當時慢線", text: fmt(slow[upIndex]) },
      { label: "交叉後走勢", text: isNum(close[last]) && isNum(crossUpPrice) ? (close[last]! >= crossUpPrice ? "向上，現價高於交叉價 " : "向下，現價低於交叉價 ") + gapText(close[last]! - crossUpPrice) : "尚未提供" },
    ],
    upIndex,
  );

  const downCrossLevel: DemoLevel | null = isNum(nowSlow)
    ? {
        id: "tut-cross-trigger",
        kind: "support",
        label: "要跌破慢線 " + fmt(nowSlow) + " 才算死亡交叉",
        value: nowSlow,
        reason: "不符合條件時：價格與快線都還在慢線之上，條件沒成立",
      }
    : null;

  const unmatched = sceneOf(
    above === true
      ? "目前是「不符合條件」的狀態：快線仍在慢線之上，沒有新的交叉訊號"
      : above === false
        ? "目前是「不符合條件」的狀態：快線在慢線之下，是空方排列"
        : "資料不足，無法判斷",
    downCrossLevel ? [downCrossLevel] : [],
    [],
    null,
    [
      { label: "最新收盤", text: fmt(close[last]) },
      { label: "快線 " + fastPeriod, text: fmt(nowFast) },
      { label: "慢線 " + slowPeriod, text: fmt(nowSlow) },
      {
        label: isNum(nowFast) && isNum(nowSlow) && nowFast > nowSlow ? "離死叉還有" : "離金叉還有",
        text: isNum(nowFast) && isNum(nowSlow) ? gapText(nowFast - nowSlow) : "尚未提供",
      },
      { label: "最近一次死叉", text: downIndex >= 0 ? tsLabel(bars[downIndex].ts) : "這段資料沒有" },
    ],
    last,
  );

  return {
    ...base,
    matched,
    unmatched,
    current: above === true ? "match" : above === false ? "mismatch" : "unknown",
    missing: null,
  };
}

function demoDonchian(ctx: DemoContext, period = 20): StrategyDemo {
  const { bars } = ctx;
  const upper = rollingHigh(bars, period);
  const lower = rollingLow(bars, period);
  const last = bars.length - 1;
  const base = {
    strategyId: "donchian_breakout",
    period: period + " 根通道",
    extra: [
      { id: "tut-ch-upper", label: "上軌 " + period, color: COLOR_UP, values: upper },
      { id: "tut-ch-lower", label: "下軌 " + period, color: COLOR_DOWN, values: lower },
    ] as DemoExtra[],
  };
  if (last < period + 2) {
    return {
      ...base,
      matched: EMPTY_SCENE("資料不足"),
      unmatched: EMPTY_SCENE("資料不足"),
      current: "unknown",
      missing: "畫 " + period + " 根通道需要至少 " + (period + 3) + " 根 K 線",
    };
  }

  const brokeUp = (i: number) =>
    isNum(bars[i].close) && isNum(upper[i]) ? bars[i].close! > upper[i]! : false;
  const upIndex = lastIndexOf(brokeUp, last);
  const nowClose = bars[last].close;
  const nowUpper = upper[last];
  const nowLower = lower[last];
  const isUp = isNum(nowClose) && isNum(nowUpper) ? nowClose > nowUpper : null;

  const marks: DemoMark[] = [];
  if (upIndex >= 0 && isNum(bars[upIndex].close)) {
    marks.push({
      ts: bars[upIndex].ts,
      price: bars[upIndex].close!,
      side: "buy",
      label: "突破 " + fmt(upper[upIndex]) + " 進場",
      reason: "收盤站上過去 " + period + " 根的最高價",
    });
  }

  const matched = sceneOf(
    upIndex >= 0
      ? "資料裡最近一次向上突破在 " + tsLabel(bars[upIndex].ts)
      : "這段資料裡沒有向上突破",
    [
      ...(isNum(upper[upIndex]) ? [{ id: "tut-ch-entryline", kind: "resistance" as const, label: "突破線 " + fmt(upper[upIndex]), value: upper[upIndex]!, reason: "突破當下的通道上軌（實際最高價）" }] : []),
      ...(isNum(nowUpper) ? [{ id: "tut-ch-upperline", kind: "resistance" as const, label: "目前上軌 " + fmt(nowUpper), value: nowUpper, reason: "過去 " + period + " 根的最高價" }] : []),
      ...(isNum(nowLower) ? [{ id: "tut-ch-lowerline", kind: "support" as const, label: "目前下軌 " + fmt(nowLower), value: nowLower, reason: "過去 " + period + " 根的最低價" }] : []),
    ],
    marks,
    upIndex >= 0 && isNum(bars[upIndex].close)
      ? {
          state: "已進場",
          entryTs: bars[upIndex].ts,
          entryPrice: bars[upIndex].close!,
          stopLoss: isNum(lower[upIndex]) ? lower[upIndex] : null,
          takeProfit: null,
          atr: null,
          reason: "向上突破 " + period + " 根高點",
        }
      : null,
    [
      { label: "最新收盤", text: fmt(nowClose) },
      { label: "上軌", text: fmt(nowUpper) },
      { label: "下軌", text: fmt(nowLower) },
      { label: "突破次數", text: String(bars.reduce((acc, _, i) => (i > period && brokeUp(i) ? acc + 1 : acc), 0)) + " 次（這段資料）" },
    ],
    upIndex >= 0 ? upIndex : last,
  );

  const unmatched = sceneOf(
    "不符合條件：收盤必須「大於」上軌才算突破，目前沒有站上去",
    [
      ...(isNum(nowUpper) ? [{ id: "tut-ch-upperline2", kind: "resistance" as const, label: "還沒突破的門檻 " + fmt(nowUpper), value: nowUpper, reason: "收盤要超過這個價位才成立" }] : []),
      ...(isNum(nowLower) ? [{ id: "tut-ch-lowerline2", kind: "support" as const, label: "下軌 " + fmt(nowLower), value: nowLower, reason: "跌破下軌是另一邊的訊號" }] : []),
    ],
    [],
    null,
    [
      { label: "最新收盤", text: fmt(nowClose) },
      { label: "上軌", text: fmt(nowUpper) },
      { label: "還差", text: isNum(nowClose) && isNum(nowUpper) ? gapText(nowUpper - nowClose) : "尚未提供" },
      { label: "判定", text: isUp === false ? "收盤在上軌之下，未突破" : "已站上上軌" },
    ],
    last,
  );

  return {
    ...base,
    matched,
    unmatched,
    current: isUp === true ? "match" : isUp === false ? "mismatch" : "unknown",
    missing: null,
  };
}

function demoBollinger(ctx: DemoContext, period = 20, dev = 2): StrategyDemo {
  const { bars, close } = ctx;
  const mid = sma(close, period);
  const sd = rollingSd(close, period);
  const upper = close.map((_, i) => (isNum(mid[i]) && isNum(sd[i]) ? mid[i]! + dev * sd[i]! : null));
  const lower = close.map((_, i) => (isNum(mid[i]) && isNum(sd[i]) ? mid[i]! - dev * sd[i]! : null));
  const last = bars.length - 1;
  const base = {
    strategyId: "bollinger_reversion",
    period: period + " 根 · " + dev + " 標準差",
    extra: [
      { id: "tut-boll-upper", label: "上軌", color: COLOR_UP, values: upper },
      { id: "tut-boll-mid", label: "中軌", color: COLOR_NEUTRAL, values: mid },
      { id: "tut-boll-lower", label: "下軌", color: COLOR_DOWN, values: lower },
    ] as DemoExtra[],
  };
  if (last < period + 2) {
    return {
      ...base,
      matched: EMPTY_SCENE("資料不足"),
      unmatched: EMPTY_SCENE("資料不足"),
      current: "unknown",
      missing: "算 " + period + " 根標準差需要至少 " + (period + 3) + " 根 K 線",
    };
  }
  const touchLower = (i: number) => (isNum(close[i]) && isNum(lower[i]) ? close[i]! <= lower[i]! : false);
  const touchIndex = lastIndexOf(touchLower, last);
  const nowClose = close[last];
  const nowLower = lower[last];
  const nowUpper = upper[last];
  const nowMid = mid[last];
  const below = isNum(nowClose) && isNum(nowLower) ? nowClose <= nowLower : null;

  const levelOf = (id: string, kind: "support" | "resistance", label: string, value: number | null, reason: string): DemoLevel[] =>
    isNum(value) ? [{ id, kind, label: label + " " + fmt(value), value, reason }] : [];

  const marks: DemoMark[] = [];
  if (touchIndex >= 0 && isNum(close[touchIndex])) {
    marks.push({
      ts: bars[touchIndex].ts,
      price: close[touchIndex]!,
      side: "buy",
      label: "跌到下軌 " + fmt(lower[touchIndex]) + " 進場",
      reason: "收盤跌到或跌破下軌（偏離平均值 " + dev + " 個標準差）",
    });
  }

  const matched = sceneOf(
    touchIndex >= 0
      ? "資料裡最近一次跌到下軌在 " + tsLabel(bars[touchIndex].ts)
      : "這段資料裡沒有跌到下軌",
    [
      ...levelOf("tut-boll-l1", "resistance", "上軌", nowUpper, "偏高區：回到這裡代表回到均值之上"),
      ...levelOf("tut-boll-l2", "resistance", "中軌", nowMid, "均值：回歸策略的出場參考"),
      ...levelOf("tut-boll-l3", "support", "下軌", nowLower, "偏低區：進場條件看這裡"),
    ],
    marks,
    touchIndex >= 0 && isNum(close[touchIndex])
      ? {
          state: "已進場",
          entryTs: bars[touchIndex].ts,
          entryPrice: close[touchIndex]!,
          stopLoss: isNum(lower[touchIndex]) ? lower[touchIndex]! - (isNum(sd[touchIndex]) ? sd[touchIndex]! : 0) : null,
          takeProfit: isNum(mid[touchIndex]) ? mid[touchIndex] : null,
          atr: null,
          reason: "跌破下軌後回歸均值",
        }
      : null,
    [
      { label: "最新收盤", text: fmt(nowClose) },
      { label: "下軌", text: fmt(nowLower) },
      { label: "中軌", text: fmt(nowMid) },
      { label: "通道寬度", text: isNum(nowUpper) && isNum(nowLower) ? gapText(nowUpper - nowLower) : "尚未提供" },
    ],
    touchIndex >= 0 ? touchIndex : last,
  );

  const unmatched = sceneOf(
    "不符合條件：收盤沒有跌到下軌，價格還在通道內",
    [
      ...levelOf("tut-boll-l4", "support", "下軌門檻", nowLower, "收盤要跌到這裡才成立"),
      ...levelOf("tut-boll-l5", "resistance", "上軌", nowUpper, "另一端：漲到這裡屬於偏高"),
    ],
    [],
    null,
    [
      { label: "最新收盤", text: fmt(nowClose) },
      { label: "下軌", text: fmt(nowLower) },
      { label: "離下軌", text: isNum(nowClose) && isNum(nowLower) ? gapText(nowClose - nowLower) : "尚未提供" },
      { label: "判定", text: below === false ? "在通道內，沒有訊號" : "已跌到下軌" },
    ],
    last,
  );

  return { ...base, matched, unmatched, current: below === true ? "match" : below === false ? "mismatch" : "unknown", missing: null };
}

function demoRsi(ctx: DemoContext, period = 14, oversold = 30, overbought = 70): StrategyDemo {
  const { bars, close } = ctx;
  const values = rsi(close, period);
  const last = bars.length - 1;
  const base = {
    strategyId: "rsi_reversion",
    period: "RSI " + period + " · " + oversold + "/" + overbought,
    extra: [{ id: "tut-rsi", label: "RSI " + period, color: COLOR_ACCENT, values }] as DemoExtra[],
  };
  if (last < period + 3) {
    return {
      ...base,
      matched: EMPTY_SCENE("資料不足"),
      unmatched: EMPTY_SCENE("資料不足"),
      current: "unknown",
      missing: "算 RSI " + period + " 需要至少 " + (period + 4) + " 根 K 線",
    };
  }
  const below = (i: number) => isNum(values[i]) ? values[i]! <= oversold : false;
  const above = (i: number) => isNum(values[i]) ? values[i]! >= overbought : false;
  const lowIndex = lastIndexOf(below, last);
  const highIndex = lastIndexOf(above, last);
  const nowRsi = values[last];

  const marks: DemoMark[] = [];
  if (lowIndex >= 0 && isNum(close[lowIndex])) {
    marks.push({
      ts: bars[lowIndex].ts,
      price: close[lowIndex]!,
      side: "buy",
      label: "RSI " + fmt(values[lowIndex], 1) + " 超賣進場",
      reason: "RSI 跌到 " + oversold + " 以下",
    });
  }
  if (highIndex >= 0 && isNum(close[highIndex])) {
    marks.push({
      ts: bars[highIndex].ts,
      price: close[highIndex]!,
      side: "sell",
      label: "RSI " + fmt(values[highIndex], 1) + " 超買",
      reason: "RSI 漲到 " + overbought + " 以上",
    });
  }

  const matched = sceneOf(
    lowIndex >= 0 ? "資料裡最近一次超賣在 " + tsLabel(bars[lowIndex].ts) : "這段資料裡沒有超賣",
    isNum(close[lowIndex])
      ? [{ id: "tut-rsi-entry", kind: "support", label: "超賣當根收盤 " + fmt(close[lowIndex]), value: close[lowIndex]!, reason: "RSI 進入超賣區那根 K 線的實際收盤" }]
      : [],
    marks,
    lowIndex >= 0 && isNum(close[lowIndex])
      ? { state: "已進場", entryTs: bars[lowIndex].ts, entryPrice: close[lowIndex]!, stopLoss: null, takeProfit: null, atr: null, reason: "RSI 超賣" }
      : null,
    [
      { label: "超賣日期", text: lowIndex >= 0 ? tsLabel(bars[lowIndex].ts) : "這段資料沒有" },
      { label: "當時 RSI", text: fmt(lowIndex >= 0 ? values[lowIndex] : null, 1) },
      { label: "最新 RSI", text: fmt(nowRsi, 1) },
      { label: "超買日期", text: highIndex >= 0 ? tsLabel(bars[highIndex].ts) : "這段資料沒有" },
    ],
    lowIndex >= 0 ? lowIndex : last,
  );

  const unmatched = sceneOf(
    "不符合條件：RSI 還在 " + oversold + " 以上，沒有進入超賣區",
    [],
    [],
    null,
    [
      { label: "最新 RSI", text: fmt(nowRsi, 1) },
      { label: "門檻", text: String(oversold) },
      { label: "距離", text: isNum(nowRsi) ? gapText(nowRsi - oversold) : "尚未提供" },
      { label: "判定", text: isNum(nowRsi) && nowRsi > oversold ? "沒有超賣" : "已超賣" },
    ],
    last,
  );

  return {
    ...base,
    matched,
    unmatched,
    current: isNum(nowRsi) ? (nowRsi <= oversold ? "match" : "mismatch") : "unknown",
    missing: null,
  };
}

function demoMomentum(ctx: DemoContext, lookback = 120): StrategyDemo {
  const { bars, close } = ctx;
  const last = bars.length - 1;
  const base = {
    strategyId: "momentum_12_1",
    period: lookback + " 根動能",
    extra: [] as DemoExtra[],
  };
  if (bars.length < lookback + 2) {
    return {
      ...base,
      matched: EMPTY_SCENE("資料不足"),
      unmatched: EMPTY_SCENE("資料不足"),
      current: "unknown",
      missing: "算動能需要至少 " + (lookback + 2) + " 根 K 線，目前只有 " + bars.length + " 根",
    };
  }
  // 動能＝現在收盤 ÷ lookback 根前收盤 − 1（正數＝這段期間是漲的）
  const momentum = close.map((value, i) =>
    i >= lookback && isNum(value) && isNum(close[i - lookback]) && close[i - lookback]! !== 0
      ? value / close[i - lookback]! - 1
      : null,
  );
  const nowMomentum = momentum[last];

  // 符合條件＝資料中最近一次動能為正的那一根；不符合＝最近一次動能為負的那一根
  let positiveIndex = -1;
  let negativeIndex = -1;
  for (let i = last; i >= lookback; i -= 1) {
    const value = momentum[i];
    if (!isNum(value)) continue;
    if (value > 0 && positiveIndex < 0) positiveIndex = i;
    if (value <= 0 && negativeIndex < 0) negativeIndex = i;
    if (positiveIndex >= 0 && negativeIndex >= 0) break;
  }

  const sceneAt = (index: number, positive: boolean): DemoScene => {
    if (index < 0) {
      return EMPTY_SCENE(positive ? "這段資料裡沒有動能為正的時候" : "這段資料裡沒有動能為負的時候");
    }
    const value = momentum[index];
    const refPrice = close[index - lookback];
    return sceneOf(
      (positive ? "符合條件：" : "不符合條件：") +
        tsLabel(bars[index].ts) +
        " 的 " +
        lookback +
        " 根動能是 " +
        (isNum(value) ? (value * 100).toFixed(2) + "%" : "尚未提供"),
      isNum(refPrice)
        ? [
            {
              id: "tut-mom-ref-" + index,
              kind: positive ? ("support" as const) : ("resistance" as const),
              label: "起算價 " + fmt(refPrice),
              value: refPrice,
              reason: lookback + " 根前的實際收盤：動能的比較基準",
            },
          ]
        : [],
      isNum(close[index])
        ? [
            {
              ts: bars[index].ts,
              price: close[index]!,
              side: positive ? "buy" : "sell",
              label: (positive ? "動能轉正 " : "動能為負 ") + (isNum(value) ? (value * 100).toFixed(2) + "%" : ""),
              reason: "相對 " + lookback + " 根前的報酬",
            },
          ]
        : [],
      null,
      [
        { label: "日期", text: tsLabel(bars[index].ts) },
        { label: "動能", text: isNum(value) ? (value * 100).toFixed(2) + "%" : "尚未提供" },
        { label: "起算價", text: fmt(refPrice) },
        { label: "當時收盤", text: fmt(close[index]) },
      ],
      index,
    );
  };

  return {
    ...base,
    matched: sceneAt(positiveIndex, true),
    unmatched: sceneAt(negativeIndex, false),
    current: isNum(nowMomentum) ? (nowMomentum > 0 ? "match" : "mismatch") : "unknown",
    missing: null,
  };
}

function demoVolatilityTarget(ctx: DemoContext, target = 0.2): StrategyDemo {
  const { bars, close } = ctx;
  const last = bars.length - 1;
  const base = {
    strategyId: "volatility_target",
    period: "年化波動目標 " + (target * 100).toFixed(0) + "%",
    extra: [] as DemoExtra[],
  };
  if (bars.length < 22) {
    return {
      ...base,
      matched: EMPTY_SCENE("資料不足"),
      unmatched: EMPTY_SCENE("資料不足"),
      current: "unknown",
      missing: "算波動率需要至少 22 根 K 線",
    };
  }
  const rets: (number | null)[] = close.map((value, i) =>
    i === 0 || !isNum(value) || !isNum(close[i - 1]) || close[i - 1]! === 0
      ? null
      : value / close[i - 1]! - 1,
  );
  const annualVol = rets.map((_, i) => {
    if (i < 20) return null;
    const window = rets.slice(i - 19, i + 1).filter(isNum);
    if (window.length < 20) return null;
    const mean = window.reduce((acc, v) => acc + v, 0) / window.length;
    const variance = window.reduce((acc, v) => acc + (v - mean) ** 2, 0) / window.length;
    return Math.sqrt(variance) * Math.sqrt(252);
  });
  const nowVol = annualVol[last];
  const calm = isNum(nowVol) ? nowVol <= target : null;

  // 符合條件＝資料中最近一次波動低於目標的那一根；不符合＝最近一次高於目標的那一根
  let calmIndex = -1;
  let hotIndex = -1;
  for (let i = last; i >= 21; i -= 1) {
    const value = annualVol[i];
    if (!isNum(value)) continue;
    if (value <= target && calmIndex < 0) calmIndex = i;
    if (value > target && hotIndex < 0) hotIndex = i;
    if (calmIndex >= 0 && hotIndex >= 0) break;
  }

  const scene = (index: number, positive: boolean): DemoScene => {
    if (index < 0) {
      return EMPTY_SCENE(positive ? "這段資料裡沒有波動低於目標的時候" : "這段資料裡沒有波動高於目標的時候");
    }
    const value = annualVol[index];
    const lev = isNum(value) && value > 0 ? target / value : null;
    const label = positive ? "波動低於目標，部位可維持" : "波動超過目標，部位要降低";
    return sceneOf(
      (positive ? "符合條件：" : "不符合條件：") +
        tsLabel(bars[index].ts) +
        " 的年化波動 " +
        (isNum(value) ? (value * 100).toFixed(2) + "%" : "尚未提供") +
        (positive ? "，低於" : "，高於") +
        "目標 " +
        (target * 100).toFixed(0) +
        "%，部位倍數 " +
        (isNum(lev) ? lev.toFixed(2) + " 倍" : "尚未提供"),
      isNum(close[index])
        ? [
            {
              id: "tut-vol-ref-" + index,
              kind: positive ? ("support" as const) : ("resistance" as const),
              label: "當時收盤 " + fmt(close[index]),
              value: close[index]!,
              reason: "部位倍數乘以這個價位就是實際曝險",
            },
          ]
        : [],
      isNum(close[index])
        ? [
            {
              ts: bars[index].ts,
              price: close[index]!,
              side: positive ? "buy" : "sell",
              label: label + "（" + (isNum(value) ? (value * 100).toFixed(2) + "%" : "尚未提供") + "／目標 " + (target * 100).toFixed(0) + "%）",
              reason: "年化波動＝近 20 根日報酬標準差 × √252",
            },
          ]
        : [],
      null,
      [
        { label: "日期", text: tsLabel(bars[index].ts) },
        { label: "當時年化波動", text: isNum(value) ? (value * 100).toFixed(2) + "%" : "尚未提供" },
        { label: "目標波動", text: (target * 100).toFixed(0) + "%" },
        { label: "部位倍數", text: isNum(lev) ? lev.toFixed(2) + " 倍" : "尚未提供" },
        { label: "最新年化波動", text: isNum(nowVol) ? (nowVol * 100).toFixed(2) + "%" : "尚未提供" },
      ],
      index,
    );
  };

  return {
    ...base,
    matched: scene(calmIndex, true),
    unmatched: scene(hotIndex, false),
    current: calm === true ? "match" : calm === false ? "mismatch" : "unknown",
    missing: null,
  };
}

/** 定期定額：用實際收盤算「投入點」與「平均成本」（其他配置型策略不共用這一套） */
function demoDca(ctx: DemoContext, step = 20): StrategyDemo {
  const { bars, close } = ctx;
  const last = bars.length - 1;
  const base = { strategyId: "dca", period: "每 " + step + " 根投入一次", extra: [] as DemoExtra[] };
  if (bars.length < step * 2 + 2) {
    return {
      ...base,
      matched: EMPTY_SCENE("資料不足"),
      unmatched: EMPTY_SCENE("資料不足"),
      current: "unknown",
      missing: "示範需要至少 " + (step * 2 + 2) + " 根 K 線",
    };
  }
  const points: number[] = [];
  for (let i = bars.length - 1; i >= 0; i -= step) points.push(i);
  points.reverse();
  const prices = points.map((i) => close[i]).filter(isNum);
  if (prices.length === 0) {
    return {
      ...base,
      matched: EMPTY_SCENE("沒有可用的收盤價"),
      unmatched: EMPTY_SCENE("沒有可用的收盤價"),
      current: "unknown",
      missing: "收盤價尚未提供",
    };
  }
  const avgCost = prices.reduce((acc, v) => acc + v, 0) / prices.length;
  const nowClose = close[last];
  const marks: DemoMark[] = [];
  points.forEach((i) => {
    const price = close[i];
    if (!isNum(price)) return;
    marks.push({
      ts: bars[i].ts,
      price,
      side: "buy",
      label: "定期定額買入 " + fmt(price),
      reason: "每 " + step + " 根投入一次（用實際收盤價）",
    });
  });
  const costLine: DemoLevel[] = [
    {
      id: "tut-dca-cost",
      kind: "support",
      label: "平均成本 " + fmt(avgCost),
      value: avgCost,
      reason: "所有投入點的實際收盤平均",
    },
  ];
  const above = isNum(nowClose) ? nowClose - avgCost : null;
  const evidence: DemoEvidence[] = [
    { label: "投入次數", text: prices.length + " 次" },
    { label: "平均成本", text: fmt(avgCost) },
    { label: "最新收盤", text: fmt(nowClose) },
    {
      label: "目前損益",
      text: isNum(above)
        ? (above >= 0 ? "+" : "") + gapText(above) + "（" + ((above / avgCost) * 100).toFixed(2) + "%）"
        : "尚未提供",
    },
  ];
  return {
    ...base,
    matched: sceneOf(
      "符合條件：價格在平均成本附近或之下，持續投入能壓低平均成本",
      costLine,
      marks.filter((m) => m.ts <= bars[Math.max(0, points[points.length - 1])].ts),
      null,
      evidence,
      last,
    ),
    unmatched: sceneOf(
      "不符合條件：價格明顯高於平均成本，同樣金額買到的單位變少，加碼效率下降",
      costLine,
      [marks[marks.length - 1]].filter((m): m is DemoMark => Boolean(m)),
      null,
      evidence,
      last,
    ),
    current: isNum(above) ? (above <= 0 ? "match" : "mismatch") : "unknown",
    missing: null,
  };
}

/**
 * 網格交易：用實際價格區間切格，走一遍 K 線看每一格什麼時候被觸及。
 *
 * 網格區間取「資料前 2/3 的實際最高／最低價」（等於画格子當下看得到的範圍），
 * 後 1/3 用來驗證價格有沒有跑出格子；跑出去就是網格失效的真實案例。
 */
function demoGrid(ctx: DemoContext, gridCount = 6): StrategyDemo {
  const { bars, close } = ctx;
  const last = bars.length - 1;
  const base = {
    strategyId: "grid_trading",
    period: gridCount + " 格・依實際價格區間切格",
    extra: [] as DemoExtra[],
  };
  if (bars.length < 40) {
    return {
      ...base,
      matched: EMPTY_SCENE("資料不足"),
      unmatched: EMPTY_SCENE("資料不足"),
      current: "unknown",
      missing: "畫網格需要至少 40 根 K 線，目前只有 " + bars.length + " 根",
    };
  }

  const setupEnd = Math.max(20, Math.floor(bars.length * 0.66));
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < setupEnd; i += 1) {
    const low = bars[i].low;
    const high = bars[i].high;
    if (isNum(low) && low < lo) lo = low;
    if (isNum(high) && high > hi) hi = high;
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
    return {
      ...base,
      matched: EMPTY_SCENE("資料不足"),
      unmatched: EMPTY_SCENE("資料不足"),
      current: "unknown",
      missing: "前 " + setupEnd + " 根 K 線的高低價不完整，畫不出網格",
    };
  }

  const step = (hi - lo) / gridCount;
  const priceOfGrid = (k: number) => lo + step * k;
  const gridOfPrice = (price: number) =>
    Math.min(gridCount - 1, Math.max(0, Math.floor((price - lo) / step)));

  let firstIndex = -1;
  let baseGrid = 0;
  for (let i = 0; i < setupEnd; i += 1) {
    const price = close[i];
    if (isNum(price)) {
      firstIndex = i;
      baseGrid = gridOfPrice(price);
      break;
    }
  }

  const buys: DemoMark[] = [];
  const sells: DemoMark[] = [];
  let exitIndex = -1;
  let exitAbove = false;
  let cursor = baseGrid;
  /** 最後一根仍在網格區間內的 K 線（示範「符合條件」要看這根，不是看跑出區間後的最新價） */
  let lastValidIndex = firstIndex;
  let lastValidGrid = baseGrid;

  for (let i = firstIndex + 1; i <= last; i += 1) {
    const price = close[i];
    if (!isNum(price)) continue;
    if (price > hi || price < lo) {
      exitIndex = i;
      exitAbove = price > hi;
      break;
    }
    const grid = gridOfPrice(price);
    if (grid < cursor) {
      buys.push({
        ts: bars[i].ts,
        price,
        side: "buy",
        label: "買第 " + (grid + 1) + " 格 " + fmt(priceOfGrid(grid)),
        reason: "價格從第 " + (cursor + 1) + " 格跌進第 " + (grid + 1) + " 格",
      });
    } else if (grid > cursor) {
      sells.push({
        ts: bars[i].ts,
        price,
        side: "sell",
        label: "賣到第 " + (grid + 1) + " 格 " + fmt(priceOfGrid(grid)),
        reason: "價格從第 " + (cursor + 1) + " 格漲回第 " + (grid + 1) + " 格",
      });
    }
    cursor = grid;
    lastValidIndex = i;
    lastValidGrid = grid;
  }

  const nowClose = close[last];
  const lastValidDate = tsLabel(bars[lastValidIndex].ts);
  const gridLines = (markGrid: number): DemoLevel[] => {
    const lines: DemoLevel[] = [];
    for (let k = 0; k < gridCount; k += 1) {
      const value = priceOfGrid(k);
      lines.push({
        id: "tut-grid-" + k,
        kind: k <= markGrid ? "support" : "resistance",
        label: "第 " + (k + 1) + " 格 " + fmt(value),
        value,
        reason: "區間 " + fmt(lo) + "–" + fmt(hi) + " 均分 " + gridCount + " 格後的價位",
      });
    }
    return lines;
  };

  const evidence: DemoEvidence[] = [
    { label: "網格區間", text: fmt(lo) + "–" + fmt(hi) },
    { label: "格距", text: fmt(step) },
    { label: "實際成交", text: "買 " + buys.length + " 次／賣 " + sells.length + " 次" },
    { label: "最新收盤", text: fmt(nowClose) },
    {
      label: "最後在區間內",
      text: lastValidDate + "（第 " + (lastValidGrid + 1) + " 格）",
    },
    { label: "網格狀態", text: exitIndex >= 0 ? "在 " + tsLabel(bars[exitIndex].ts) + " 失效" : "區間內運作中" },
  ];

  /* 標記清單：同一格的同向成交只留最近一次，避免清單被來回震盪灌滿 */
  const seenKey = new Set<string>();
  const staged = [...buys, ...sells]
    .sort((x, y) => y.ts - x.ts)
    .filter((mark) => {
      const key = mark.side + "|" + mark.label;
      if (seenKey.has(key)) return false;
      seenKey.add(key);
      return true;
    })
    .slice(0, 8)
    .sort((x, y) => x.ts - y.ts);

  const fills = buys.length + sells.length;
  const matched = sceneOf(
    fills > 0
      ? "符合條件：網格 " +
        fmt(lo) +
        "–" +
        fmt(hi) +
        "（" +
        gridCount +
        " 格、格距 " +
        fmt(step) +
        "）在 " +
        lastValidDate +
        " 之前價格都在區間內，實際成交 買 " +
        buys.length +
        "／賣 " +
        sells.length +
        "，當時在第 " +
        (lastValidGrid + 1) +
        " 格"
      : "這段資料裡價格沒有跨過任何一格，網格沒有成交",
    gridLines(lastValidGrid),
    staged,
    null,
    evidence,
    lastValidIndex,
  );

  const exitLevel: DemoLevel[] =
    exitIndex >= 0 && isNum(close[exitIndex])
      ? [
          {
            id: "tut-grid-exit",
            kind: exitAbove ? ("resistance" as const) : ("support" as const),
            label: (exitAbove ? "上界 " : "下界 ") + fmt(exitAbove ? hi : lo),
            value: exitAbove ? hi : lo,
            reason: "價格跑到這裡之外，網格就失去作用",
          },
        ]
      : [];

  const unmatched =
    exitIndex >= 0
      ? sceneOf(
          "不符合條件：" +
            tsLabel(bars[exitIndex].ts) +
            " 收盤 " +
            fmt(close[exitIndex]) +
            " 跑出網格" +
            (exitAbove ? "上界 " + fmt(hi) : "下界 " + fmt(lo)) +
            "，網格失效（要重新畫區間）",
          exitLevel,
          isNum(close[exitIndex])
            ? [
                {
                  ts: bars[exitIndex].ts,
                  price: close[exitIndex]!,
                  side: "sell",
                  label: "跑出網格 " + fmt(close[exitIndex]),
                  reason: "收盤超出畫格子時的價格區間",
                },
              ]
            : [],
          null,
          evidence,
          exitIndex,
        )
      : sceneOf(
          "不符合條件：這段資料裡價格沒有跑出網格區間 " +
            fmt(lo) +
            "–" +
            fmt(hi) +
            "，所以沒有失效的案例可示範",
          gridLines(lastValidGrid),
          [],
          null,
          evidence,
          lastValidIndex,
        );

  return {
    ...base,
    matched,
    unmatched,
    current: exitIndex >= 0 ? "mismatch" : "match",
    missing: null,
  };
}

/**
 * 這個策略需要的資料後端目前沒有 → 明確說出來，不拿別的策略的示範頂替。
 */
function demoUnavailable(strategyId: string, reason: string, needs: string[]): StrategyDemo {
  return {
    strategyId,
    period: null,
    extra: [],
    matched: EMPTY_SCENE("資料不足，無法示範"),
    unmatched: EMPTY_SCENE("資料不足，無法示範"),
    current: "unknown",
    missing: reason,
    needs,
  };
}

export type DemoParams = Record<string, unknown> | null | undefined;

function pickNumber(params: DemoParams, keys: string[], fallback: number): number {
  if (!params) return fallback;
  for (const key of keys) {
    const value = params[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
      const parsed = Number(value);
      if (parsed > 0) return parsed;
    }
  }
  return fallback;
}

/**
 * 依策略 id 產生兩個狀態的圖上示範。
 * 參數若後端有提供就用後端的，沒有就用策略文件上的預設值（並在 period 標明）。
 */
export function buildStrategyDemo(
  strategyId: string,
  bars: Bar[],
  params?: DemoParams,
): StrategyDemo {
  const ctx: DemoContext = { bars, close: closesOf(bars), focusIndex: null };
  if (bars.length === 0) {
    return {
      strategyId,
      period: null,
      extra: [],
      matched: EMPTY_SCENE("尚未取得 K 線"),
      unmatched: EMPTY_SCENE("尚未取得 K 線"),
      current: "unknown",
      missing: "尚未取得 K 線資料",
    };
  }
  switch (strategyId) {
    case "sma_cross":
      return demoSmaCross(ctx, pickNumber(params, ["fast", "fast_period", "short", "fastWindow"], 10), pickNumber(params, ["slow", "slow_period", "long", "slowWindow"], 30));
    case "donchian_breakout":
      return demoDonchian(ctx, pickNumber(params, ["period", "lookback", "window", "days"], 20));
    case "bollinger_reversion":
      return demoBollinger(ctx, pickNumber(params, ["period", "window", "lookback"], 20), pickNumber(params, ["dev", "std", "k"], 2));
    case "rsi_reversion":
      return demoRsi(ctx, pickNumber(params, ["period", "rsi_period"], 14), pickNumber(params, ["oversold", "low"], 30), pickNumber(params, ["overbought", "high"], 70));
    case "momentum_12_1":
      return demoMomentum(ctx, pickNumber(params, ["lookback", "period"], 120));
    case "volatility_target": {
      const raw = pickNumber(params, ["target", "target_vol"], 0.2);
      return demoVolatilityTarget(ctx, raw > 1 ? raw / 100 : raw);
    }
    case "dca":
      return demoDca(ctx, 20);
    case "grid_trading":
      return demoGrid(ctx, 6);
    case "rebalance_allocation":
      return demoUnavailable(
        "rebalance_allocation",
        "缺少跨資產的權重與報酬資料，無法在圖上示範再平衡（不用平均成本頂替）",
        [
          "各資產的目前權重與目標權重（例：台股 50%／美股 30%／債券 20%）",
          "各資產在同一段期間的實際價格或報酬序列",
          "停泊現金與手續費（再平衡要算出實際交易金額）",
        ],
      );
    case "value_dividend":
      return demoUnavailable(
        "value_dividend",
        "後端目前沒有本益比與現金殖利率資料（來源標記為 not_available），算不出便宜／貴的判定，無法在圖上示範",
        [
          "本益比（PE）時間序列",
          "每股盈餘（EPS）",
          "現金股利與殖利率",
        ],
      );
    default:
      return {
        strategyId,
        period: null,
        extra: [],
        matched: EMPTY_SCENE("這個策略還沒有圖上示範"),
        unmatched: EMPTY_SCENE("這個策略還沒有圖上示範"),
        current: "unknown",
        missing: "這個策略目前沒有對應的計算規則，圖上示範尚未提供",
      };
  }
}

/* ── 概念示範：支撐壓力／均線交叉／突破／停損停利／回撤 ───────── */

export type ConceptId = "cross" | "breakout" | "sr" | "stop" | "drawdown";

export type ConceptDemo = {
  id: ConceptId;
  title: string;
  /** 這個概念在圖上要示範什麼 */
  body: string;
  extra: DemoExtra[];
  scene: DemoScene;
};

export function buildConceptDemo(id: ConceptId, bars: Bar[]): ConceptDemo {
  const close = closesOf(bars);
  const last = bars.length - 1;
  if (bars.length < 40) {
    return {
      id,
      title: CONCEPT_TITLE[id],
      body: CONCEPT_BODY[id],
      extra: [],
      scene: EMPTY_SCENE("資料不足，無法示範（需要至少 40 根 K 線）"),
    };
  }

  if (id === "cross") {
    const fast = sma(close, 10);
    const slow = sma(close, 30);
    let index = -1;
    for (let i = last; i > 0; i -= 1) {
      if (isNum(fast[i]) && isNum(slow[i]) && isNum(fast[i - 1]) && isNum(slow[i - 1]) && fast[i]! > slow[i]! && fast[i - 1]! <= slow[i - 1]!) {
        index = i;
        break;
      }
    }
    return {
      id,
      title: CONCEPT_TITLE[id],
      body: CONCEPT_BODY[id],
      extra: [
        { id: "tut-c-fast", label: "快線 10", color: COLOR_ACCENT, values: fast },
        { id: "tut-c-slow", label: "慢線 30", color: COLOR_NEUTRAL, values: slow },
      ],
      scene: sceneOf(
        index >= 0 ? "最近一次黃金交叉：" + tsLabel(bars[index].ts) : "這段資料沒有黃金交叉",
        [],
        index >= 0 && isNum(close[index])
          ? [{ ts: bars[index].ts, price: close[index]!, side: "buy", label: "黃金交叉", reason: "快線穿越慢線" }]
          : [],
        null,
        [
          { label: "快線 10", text: fmt(fast[last]) },
          { label: "慢線 30", text: fmt(slow[last]) },
          { label: "交叉日期", text: index >= 0 ? tsLabel(bars[index].ts) : "這段資料沒有" },
        ],
        index >= 0 ? index : last,
      ),
    };
  }

  if (id === "breakout") {
    const upper = rollingHigh(bars, 20);
    let index = -1;
    for (let i = last; i > 0; i -= 1) {
      if (isNum(close[i]) && isNum(upper[i]) && close[i]! > upper[i]!) {
        index = i;
        break;
      }
    }
    return {
      id,
      title: CONCEPT_TITLE[id],
      body: CONCEPT_BODY[id],
      extra: [
        { id: "tut-c-upper", label: "20 根高點", color: COLOR_UP, values: upper },
      ],
      scene: sceneOf(
        index >= 0 ? "最近一次突破 20 根高點：" + tsLabel(bars[index].ts) : "這段資料沒有突破",
        isNum(upper[last]) ? [{ id: "tut-c-break", kind: "resistance", label: "現在的高點門檻 " + fmt(upper[last]), value: upper[last]!, reason: "過去 20 根的最高價" }] : [],
        index >= 0 && isNum(close[index])
          ? [{ ts: bars[index].ts, price: close[index]!, side: "buy", label: "突破", reason: "收盤超過 20 根高點" }]
          : [],
        null,
        [
          { label: "最新收盤", text: fmt(close[last]) },
          { label: "20 根高點", text: fmt(upper[last]) },
          { label: "差距", text: isNum(close[last]) && isNum(upper[last]) ? gapText(upper[last]! - close[last]!) : "尚未提供" },
        ],
        index >= 0 ? index : last,
      ),
    };
  }

  if (id === "sr") {
    const swingHigh = rollingHigh(bars, 60);
    const swingLow = rollingLow(bars, 60);
    const levels: DemoLevel[] = [];
    if (isNum(swingHigh[last])) {
      const touches = bars.filter((bar) => isNum(bar.high) && Math.abs(bar.high - swingHigh[last]!) / swingHigh[last]! < 0.005).length;
      levels.push({ id: "tut-c-res", kind: "resistance", label: "壓力 " + fmt(swingHigh[last]), value: swingHigh[last]!, reason: "近 60 根最高價；這個價位被觸及 " + touches + " 次（±0.5% 內）" });
    }
    if (isNum(swingLow[last])) {
      const touches = bars.filter((bar) => isNum(bar.low) && Math.abs(bar.low - swingLow[last]!) / swingLow[last]! < 0.005).length;
      levels.push({ id: "tut-c-sup", kind: "support", label: "支撐 " + fmt(swingLow[last]), value: swingLow[last]!, reason: "近 60 根最低價；這個價位被觸及 " + touches + " 次（±0.5% 內）" });
    }
    return {
      id,
      title: CONCEPT_TITLE[id],
      body: CONCEPT_BODY[id],
      extra: [],
      scene: sceneOf(
        levels.length > 0 ? "支撐壓力由「最近 60 根的實際高低點」算出，不是畫上去的" : "資料不足，算不出支撐壓力",
        levels,
        [],
        null,
        [
          { label: "壓力", text: fmt(swingHigh[last]) },
          { label: "支撐", text: fmt(swingLow[last]) },
          { label: "最新收盤", text: fmt(close[last]) },
          {
            label: "位置",
            text:
              isNum(swingHigh[last]) && isNum(swingLow[last]) && isNum(close[last])
                ? "距壓力 " + gapText(swingHigh[last]! - close[last]!) + "／距支撐 " + gapText(close[last]! - swingLow[last]!)
                : "尚未提供",
          },
        ],
        last,
      ),
    };
  }

  if (id === "stop") {
    const atrValues = atr(bars, 14);
    const nowAtr = atrValues[last];
    // 示範：以最近 20 根低點為進場價，停損＝進場 − 2×ATR，停利＝進場 + 4×ATR（2R）
    const windowLow = rollingLow(bars, 20)[last];
    const entry = windowLow;
    const stop = isNum(entry) && isNum(nowAtr) ? entry - 2 * nowAtr : null;
    const take = isNum(entry) && isNum(nowAtr) ? entry + 4 * nowAtr : null;
    return {
      id,
      title: CONCEPT_TITLE[id],
      body: CONCEPT_BODY[id],
      extra: [],
      scene: sceneOf(
        "以實際 ATR 算出的停損停利距離（示範用假設：進場價＝近 20 根低點）",
        [
          ...(isNum(entry) ? [{ id: "tut-c-entry", kind: "support" as const, label: "進場參考 " + fmt(entry), value: entry, reason: "近 20 根最低價" }] : []),
          ...(isNum(stop) ? [{ id: "tut-c-stop", kind: "support" as const, label: "停損 " + fmt(stop) + "（−2 ATR）", value: stop, reason: "進場價 − 2 倍 ATR" }] : []),
          ...(isNum(take) ? [{ id: "tut-c-take", kind: "resistance" as const, label: "停利 " + fmt(take) + "（+4 ATR）", value: take, reason: "進場價 + 4 倍 ATR，等於 2R" }] : []),
        ],
        [],
        isNum(entry)
          ? { state: "示範部位", entryTs: null, entryPrice: entry, stopLoss: stop, takeProfit: take, atr: nowAtr, reason: "以 ATR 決定風險距離" }
          : null,
        [
          { label: "ATR 14", text: fmt(nowAtr) },
          { label: "進場參考", text: fmt(entry) },
          { label: "停損距離", text: isNum(nowAtr) ? gapText(2 * nowAtr) : "尚未提供" },
          { label: "停利距離", text: isNum(nowAtr) ? gapText(4 * nowAtr) : "尚未提供" },
        ],
        last,
      ),
    };
  }

  // drawdown
  let peakIndex = 0;
  let peak = -Infinity;
  let maxDrawdown = 0;
  let troughIndex = 0;
  for (let i = 0; i < bars.length; i += 1) {
    const value = close[i];
    if (!isNum(value)) continue;
    if (value > peak) {
      peak = value;
      peakIndex = i;
    }
    if (peak > 0) {
      const dd = (value - peak) / peak;
      if (dd < maxDrawdown) {
        maxDrawdown = dd;
        troughIndex = i;
      }
    }
  }
  return {
    id,
    title: CONCEPT_TITLE[id],
    body: CONCEPT_BODY[id],
    extra: [],
    scene: sceneOf(
      "最大回撤由實際收盤序列算出：從高點到之後最低點的最大跌幅",
      isNum(close[peakIndex]) ? [{ id: "tut-c-peak", kind: "resistance", label: "波段高點 " + fmt(close[peakIndex]), value: close[peakIndex]!, reason: "回撤計算的起點" }] : [],
      isNum(close[troughIndex]) ? [{ ts: bars[troughIndex].ts, price: close[troughIndex]!, side: "sell", label: "最大回撤 " + (maxDrawdown * 100).toFixed(2) + "%", reason: "從高點回落最深的位置" }] : [],
      null,
      [
        { label: "波段高點", text: fmt(close[peakIndex]) + "（" + tsLabel(bars[peakIndex].ts) + "）" },
        { label: "最低點", text: fmt(close[troughIndex]) + "（" + tsLabel(bars[troughIndex].ts) + "）" },
        { label: "最大回撤", text: (maxDrawdown * 100).toFixed(2) + "%" },
        { label: "目前回撤", text: isNum(close[last]) && peak > 0 ? (((close[last]! - peak) / peak) * 100).toFixed(2) + "%" : "尚未提供" },
      ],
      troughIndex,
    ),
  };
}

export const CONCEPT_TITLE: Record<ConceptId, string> = {
  cross: "均線交叉",
  breakout: "突破",
  sr: "支撐壓力",
  stop: "停損停利",
  drawdown: "回撤",
};

export const CONCEPT_BODY: Record<ConceptId, string> = {
  cross:
    "兩條不同期間的平均線交叉：短期均線由下往上穿過長期均線叫黃金交叉（偏多），由上往下穿過叫死亡交叉（偏空）。慢線代表較長時間的平均成本，所以交叉等於「最近的價格水準已經蓋過先前的平均」。",
  breakout:
    "價格收盤超過前一段時間的最高價就叫突破。上軌是過去 N 根的最高價，它是「實際成交過的天花板」，所以站上去代表願意用更高的價格成交。假突破的特徵是收盤沒有站上、只有盤中刺穿。",
  sr: "支撐是價格下跌時實際被接住的區間，壓力是上漲時實際被賣下的區間。這裡用近 60 根的實際最高／最低價當位置，並統計被觸及的次數：次數越多，代表那個價位真的有人在那裡交易。",
  stop: "停損是「錯了要在哪裡認錯」，停利是「對了要在哪裡收割」。用 ATR（平均真實區間，衡量每根 K 線平均波動多少）決定距離：波動大就給寬一點，否則正常震盪就會被掃出場。",
  drawdown:
    "回撤是從波段高點往後算的最大跌幅，衡量「最痛的時候虧多少」。它跟報酬率要一起看：報酬 30% 但回撤 40% 的策略，多數人撐不到最後。",
};

export const CONCEPT_COLOR: Record<ConceptId, string> = {
  cross: COLOR_ACCENT,
  breakout: COLOR_UP,
  sr: COLOR_NEUTRAL_DIM,
  stop: COLOR_ACCENT,
  drawdown: COLOR_DOWN,
};
