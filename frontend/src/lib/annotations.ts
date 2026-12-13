import {
  COLOR_ACCENT,
  COLOR_DOWN,
  COLOR_NEUTRAL,
  COLOR_NEUTRAL_DIM,
  COLOR_UP,
} from "./overlays";
import type { OverlaysPayload } from "../types";

export type AnnotationKind = "level" | "trendline" | "position" | "marker" | "event";

export const KIND_LABEL: Record<AnnotationKind, string> = {
  level: "水平線",
  trendline: "趨勢線",
  position: "部位價位",
  marker: "買賣標記",
  event: "事件",
};

/** 圖上的一條水平線（支撐／壓力／進場／停損／停利） */
export interface PriceLineView {
  id: string;
  annotationId: string;
  price: number;
  color: string;
  title: string;
  /** 產生這條線的策略（null＝共用標註） */
  strategyId: string | null;
  /** 價格軸是否顯示標籤（教學示範會關掉間距太近的那幾條） */
  axisLabel: boolean;
}

/** 圖上的一條回歸通道邊線 */
export interface TrendlineView {
  id: string;
  annotationId: string;
  label: string;
  /** 產生這條通道的策略（null＝共用標註） */
  strategyId: string | null;
  edge: "upper" | "lower";
  /** 通道起點／終點對應的 K 線時間 */
  startTs: number | null;
  endTs: number | null;
  /** 終點（最新一根）的水位 */
  endValue: number | null;
  /** 每根 K 線的斜率；沒有斜率就不畫（不可臆造數值） */
  slopePerBar: number | null;
  color: string;
}

/** 圖上的一個標記 */
export interface MarkerView {
  id: string;
  annotationId: string;
  ts: number;
  position: "aboveBar" | "belowBar";
  shape: "arrowUp" | "arrowDown" | "circle";
  color: string;
  text: string;
  /** 產生這個標記的策略（null＝共用標註） */
  strategyId: string | null;
}

/** 「圖上標註」清單的一列 */
export interface AnnotationView {
  id: string;
  kind: AnnotationKind;
  label: string;
  value: number | null;
  reason: string | null;
  method: string | null;
  ts: number | null;
  strategyId: string | null;
  strategyName: string | null;
  color: string;
}

export interface OverlayView {
  priceLines: PriceLineView[];
  trendlines: TrendlineView[];
  markers: MarkerView[];
  annotations: AnnotationView[];
}

const EMPTY: OverlayView = { priceLines: [], trendlines: [], markers: [], annotations: [] };

function labelOf(text: string | null, fallback: string): string {
  return text && text.trim() !== "" ? text : fallback;
}

/**
 * 後端沒有標策略的標註視為「共用標註」：只要有任一策略被開啟就顯示。
 * 有標策略的標註只有該策略被開啟時才畫。
 */
function visible(strategyId: string | null, active: string[]): boolean {
  if (active.length === 0) return false;
  if (!strategyId) return true;
  return active.includes(strategyId);
}

export function buildOverlayView(
  overlays: OverlaysPayload | null,
  active: string[],
  strategyName: (id: string) => string | null,
): OverlayView {
  if (!overlays) return EMPTY;

  const priceLines: PriceLineView[] = [];
  const trendlines: TrendlineView[] = [];
  const markers: MarkerView[] = [];
  const annotations: AnnotationView[] = [];

  // 支撐壓力常有同一價位被兩種方法算出（例：20 日最高價同時是轉折高），
  // 圖上只畫一條線，清單仍保留每一筆的理由。
  const seenLevelPrice = new Set<string>();

  overlays.levels.forEach((level) => {
    if (!visible(level.strategyId, active)) return;
    if (level.value === null) return;
    const id = "level:" + level.id;
    const kind = (level.kind ?? "").toLowerCase();
    const color = kind.includes("resist") || kind.includes("壓")
      ? COLOR_NEUTRAL
      : COLOR_NEUTRAL_DIM;
    const priceKey = level.value.toFixed(2);
    if (!seenLevelPrice.has(priceKey)) {
      seenLevelPrice.add(priceKey);
      priceLines.push({
        id,
        annotationId: id,
        price: level.value,
        color,
        title: labelOf(level.label, kind || "水平線"),
        strategyId: level.strategyId,
        axisLabel: level.axisLabel !== false,
      });
    }
    annotations.push({
      id,
      kind: "level",
      label: labelOf(level.label, kind || "水平線"),
      value: level.value,
      reason: level.reason,
      method: level.method,
      ts: level.sourceTs,
      strategyId: level.strategyId,
      strategyName: level.strategyId ? strategyName(level.strategyId) : null,
      color,
    });
  });

  overlays.trendlines.forEach((trend) => {
    if (!visible(trend.strategyId, active)) return;
    const baseId = "trend:" + trend.id;
    const label = labelOf(trend.label, "回歸通道");
    const color = COLOR_NEUTRAL_DIM;

    const edge = (
      suffix: string,
      side: "upper" | "lower",
      value: number | null,
    ): TrendlineView | null => {
      if (value === null || trend.slopePerBar === null) return null;
      // 通道邊線只畫兩個端點：終點是後端給的現值（最新一根），
      // 起點由 slope_per_bar 反推；實際對應到哪幾根 K 線由圖表元件依 bars 補上。
      return {
        id: baseId + ":" + suffix,
        annotationId: baseId,
        label: label + (side === "upper" ? " 上緣" : " 下緣"),
        strategyId: trend.strategyId,
        edge: side,
        startTs: trend.startTs,
        endTs: trend.endTs,
        endValue: value,
        slopePerBar: trend.slopePerBar,
        color,
      };
    };

    const upper = edge("upper", "upper", trend.upper);
    const lower = edge("lower", "lower", trend.lower);

    if (upper) trendlines.push(upper);
    if (lower) trendlines.push(lower);

    if (upper || lower) {
      annotations.push({
        id: baseId,
        kind: "trendline",
        label,
        value: trend.upper ?? trend.lower,
        reason: trend.reason,
        method: trend.method,
        ts: trend.endTs,
        strategyId: trend.strategyId,
        strategyName: trend.strategyId ? strategyName(trend.strategyId) : null,
        color,
      });
    }
  });

  overlays.positions.forEach((position) => {
    if (!visible(position.strategyId, active)) return;
    const strategy = position.strategyId;
    const name = strategy ? strategyName(strategy) : null;
    const reason = position.reason;

    const push = (suffix: string, label: string, value: number | null, color: string) => {
      if (value === null) return;
      const id = "position:" + (strategy ?? "na") + ":" + suffix;
      priceLines.push({
        id,
        annotationId: id,
        price: value,
        color,
        title: label,
        strategyId: strategy,
        axisLabel: true,
      });
      annotations.push({
        id,
        kind: "position",
        label,
        value,
        reason,
        method: position.atr !== null ? "ATR " + position.atr : null,
        ts: position.entryTs,
        strategyId: strategy,
        strategyName: name,
        color,
      });
    };

    push("entry", "進場價", position.entryPrice, COLOR_ACCENT);
    push("stop", "停損", position.stopLoss, COLOR_DOWN);
    push("take", "停利", position.takeProfit, COLOR_UP);
  });

  overlays.markers.forEach((marker, index) => {
    if (!visible(marker.strategyId, active)) return;
    if (marker.ts === null) return;
    const side = (marker.side ?? "").toLowerCase();
    const isBuy = side.includes("buy") || side.includes("long") || side === "多" || side === "買";
    const isSell = side.includes("sell") || side.includes("short") || side === "空" || side === "賣";
    const id = "marker:" + (marker.ts ?? 0) + ":" + index;
    const color = isBuy ? COLOR_UP : isSell ? COLOR_DOWN : COLOR_NEUTRAL;
    markers.push({
      id,
      annotationId: id,
      ts: marker.ts,
      position: isSell ? "aboveBar" : "belowBar",
      shape: isBuy ? "arrowUp" : isSell ? "arrowDown" : "circle",
      color,
      strategyId: marker.strategyId,
      // 圖上只放最精簡的「買／賣」；完整理由放在「圖上標註」清單，避免標籤互相疊字。
      text: isBuy ? "買" : isSell ? "賣" : "",
    });
    annotations.push({
      id,
      kind: "marker",
      label: labelOf(marker.label, isBuy ? "買進" : isSell ? "賣出" : "標記"),
      value: marker.price,
      reason: marker.reason,
      method: null,
      ts: marker.ts,
      strategyId: marker.strategyId,
      strategyName: marker.strategyId ? strategyName(marker.strategyId) : null,
      color,
    });
  });

  overlays.events.forEach((event) => {
    if (!visible(event.strategyId, active)) return;
    if (event.ts === null) return;
    const id = "event:" + event.id;
    const color = COLOR_NEUTRAL;
    markers.push({
      id,
      annotationId: id,
      ts: event.ts,
      position: "aboveBar",
      shape: "circle",
      color,
      strategyId: event.strategyId,
      // 交叉／突破事件數量多且密集，圖上只留圓點，文字一律放到「圖上標註」清單。
      text: "",
    });
    const basis = event.basis
      ? Object.entries(event.basis)
          .map(([key, value]) => key + "=" + String(value))
          .join("　")
      : null;
    annotations.push({
      id,
      kind: "event",
      label: labelOf(event.label, event.type ?? "事件"),
      value: event.price,
      reason: event.reason,
      method: basis,
      ts: event.ts,
      strategyId: event.strategyId,
      strategyName: event.strategyId ? strategyName(event.strategyId) : null,
      color,
    });
  });

  // 價格軸標籤防撞：兩條價位線太近時只留一條的軸標籤（線仍然都畫），
  // 避免現價或相鄰價位把彼此的字蓋掉。門檻用價格的 0.3%。
  const labeledPrices: number[] = [];
  [...priceLines]
    .sort((a, b) => b.price - a.price)
    .forEach((line) => {
      if (!line.axisLabel) return;
      const minGap = Math.abs(line.price) * 0.003;
      if (labeledPrices.some((value) => Math.abs(value - line.price) < minGap)) {
        line.axisLabel = false;
        return;
      }
      labeledPrices.push(line.price);
    });

  return { priceLines, trendlines, markers, annotations };
}
