import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { KIND_LABEL, type AnnotationKind, type AnnotationView } from "../../lib/annotations";
import { formatDateTime, num } from "../../lib/format";
import type { OverlaysPayload } from "../../types";

const MISSING = "尚未提供";

const ORDER: AnnotationKind[] = ["level", "trendline", "position", "marker", "event"];

/** 每個分類先顯示的筆數；其餘收合，避免頁面被清單拉得過長（完整資料仍在 /api/overlays）。 */
const GROUP_LIMIT = 24;

type Props = {
  annotations: AnnotationView[];
  overlays: OverlaysPayload | null;
  error: string | null;
  loading: boolean;
  activeCount: number;
  hoveredId: string | null;
  onHover: (id: string | null) => void;
  /** 教學模式要突出的標註 id（null＝不突出） */
  focusId?: string | null;
};

export function OverlayList({
  annotations,
  overlays,
  error,
  loading,
  activeCount,
  hoveredId,
  onHover,
  focusId = null,
}: Props) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const grouped = ORDER.map((kind) => {
    const items = annotations.filter((item) => item.kind === kind);
    const open = expanded[kind] === true;
    return {
      kind,
      items: open ? items : items.slice(0, GROUP_LIMIT),
      hidden: open ? 0 : Math.max(0, items.length - GROUP_LIMIT),
    };
  }).filter((group) => group.items.length > 0);

  const dataTo = formatDateTime(overlays?.dataTo ?? null);
  const computedAt = formatDateTime(overlays?.computedAt ?? null);

  /* 教學模式：把對應的標註捲進畫面 */
  useEffect(() => {
    if (!focusId) return;
    const node = document.querySelector('[data-annotation-id="' + focusId + '"]');
    if (node && typeof (node as HTMLElement).scrollIntoView === "function") {
      (node as HTMLElement).scrollIntoView({ block: "center" });
    }
  }, [focusId]);

  return (
    <Card className="rise">
      <CardHeader className="flex-wrap gap-3">
        <div className="flex min-w-0 flex-col">
          <CardTitle>圖上標註</CardTitle>
          <CardDescription className="mono">
            {error
              ? "載入失敗"
              : loading
                ? "載入中"
                : annotations.length + " 項標註 · 開啟策略 " + activeCount + " 個"}
          </CardDescription>
        </div>

        {overlays ? (
          <p className="mono text-label text-fg-3">
            資料涵蓋至 {dataTo === "—" ? MISSING : dataTo} · 計算時間{" "}
            {computedAt === "—" ? MISSING : computedAt}
          </p>
        ) : null}
      </CardHeader>

      <CardContent>
        {error ? (
          <p className="py-4 text-label text-fg-3">{error}（圖上標註 {MISSING}）</p>
        ) : annotations.length === 0 ? (
          <p className="py-4 text-label text-fg-3">
            {loading
              ? "載入中"
              : activeCount === 0
                ? "尚未開啟策略：在下方「投資策略」面板開啟任一策略（或按「全部開啟」），K 線圖才會畫出標註。"
                : MISSING}
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            {grouped.map((group) => (
              <section key={group.kind}>
                <h3 className="mb-1 text-label font-bold text-fg-2">{KIND_LABEL[group.kind]}</h3>
                <ul className="flex flex-col">
                  {group.items.map((item) => {
                    const time = formatDateTime(item.ts);
                    const isHovered = hoveredId === item.id;
                    const isFocused = focusId !== null && focusId === item.id;
                    return (
                      <li
                        key={item.id}
                        data-annotation-id={item.id}
                        onMouseEnter={() => onHover(item.id)}
                        onMouseLeave={() => onHover(null)}
                        onFocus={() => onHover(item.id)}
                        onBlur={() => onHover(null)}
                        tabIndex={0}
                        className={
                          "t-fast border-b border-line py-2 outline-none last:border-b-0" +
                          (isHovered ? " bg-ink-800" : "") +
                          (isFocused ? " bg-accent-soft" : "")
                        }
                        style={
                          isFocused
                            ? { boxShadow: "inset 2px 0 0 var(--color-accent)" }
                            : isHovered
                              ? { boxShadow: "inset 2px 0 0 " + item.color }
                              : undefined
                        }
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            aria-hidden
                            className="size-2 shrink-0 rounded-full"
                            style={{ backgroundColor: item.color }}
                          />
                          <span className="text-body font-medium text-fg">{item.label}</span>
                          <span className="mono tnum text-label text-fg-2">
                            {item.value === null ? MISSING : num(item.value, 2)}
                          </span>
                          {item.strategyName ? (
                            <span className="text-label text-fg-3">{item.strategyName}</span>
                          ) : null}
                          <span className="mono ml-auto text-label text-fg-3">
                            {time === "—" ? MISSING : time}
                          </span>
                        </div>

                        {item.reason ? (
                          <p className="mt-1 text-label leading-relaxed text-fg-2">{item.reason}</p>
                        ) : null}

                        {item.method ? (
                          <p className="mono mt-1 text-label leading-relaxed text-fg-3">
                            {item.method}
                          </p>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
                {group.hidden > 0 ? (
                  <button
                    type="button"
                    className="t-fast mt-2 text-label font-bold text-fg-3 hover:text-fg-2"
                    onClick={() => setExpanded((prev) => ({ ...prev, [group.kind]: true }))}
                  >
                    另有 {group.hidden} 筆未顯示（顯示全部）
                  </button>
                ) : null}
                {expanded[group.kind] && group.items.length > GROUP_LIMIT ? (
                  <button
                    type="button"
                    className="t-fast mt-2 text-label font-bold text-fg-3 hover:text-fg-2"
                    onClick={() => setExpanded((prev) => ({ ...prev, [group.kind]: false }))}
                  >
                    收合
                  </button>
                ) : null}
              </section>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
