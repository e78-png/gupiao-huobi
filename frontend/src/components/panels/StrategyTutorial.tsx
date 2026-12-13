import { useEffect, useRef } from "react";
import { ChevronLeftIcon, ChevronRightIcon, Cross2Icon } from "@radix-ui/react-icons";

import { Badge } from "../ui/badge";
import { cn } from "../../lib/utils";
import { formatDateTime } from "../../lib/format";
import type { StrategyTutorial } from "../../types";

const MISSING = "尚未提供";
const DISCLAIMER = "輔助判讀・非投資建議；本專案不做自動下單。";

type Props = {
  payload: StrategyTutorial | null;
  loading: boolean;
  error: string | null;
  /** 目前步驟索引 */
  stepIndex: number;
  onStepChange: (index: number) => void;
  onClose: () => void;
  /** 使用者關掉動效時不做步驟切換的淡入 */
  motionEnabled: boolean;
};

/**
 * 策略教學模式：逐步引導。
 *
 * 前四步是靜態說明（後端 knowledge.py／strategies.py）；
 * 最後一步「在這張圖上怎麼看訊號」的數值由實際 K 線算出
 * （後端 engine.evaluate ＋ overlays.build）。
 *
 * 桌面版是右側抽屜（不蓋住 K 線圖），手機版是底部面板。
 */
export function StrategyTutorial({
  payload,
  loading,
  error,
  stepIndex,
  onStepChange,
  onClose,
  motionEnabled,
}: Props) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const steps = payload?.steps ?? [];
  const total = steps.length;
  const safeIndex = total > 0 ? Math.min(Math.max(stepIndex, 0), total - 1) : 0;
  const step = steps[safeIndex] ?? null;

  /* 鍵盤：Esc 關閉、左右鍵切換步驟 */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (!steps.length) return;
      if (event.key === "ArrowRight") {
        onStepChange(Math.min(safeIndex + 1, total - 1));
      } else if (event.key === "ArrowLeft") {
        onStepChange(Math.max(safeIndex - 1, 0));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [steps.length, safeIndex, total, onStepChange, onClose]);

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  return (
    <div className="pointer-events-none fixed inset-0 z-50">
      {/* 手機／平板：點背景關閉；桌面不設背景，讓 K 線圖可以互動 */}
      <button
        type="button"
        aria-label="關閉教學"
        onClick={onClose}
        className="pointer-events-auto absolute inset-0 bg-black/55 sm:hidden"
      />

      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="策略教學"
        tabIndex={-1}
        className="scroll-area pointer-events-auto absolute inset-x-0 bottom-0 h-[62vh] overflow-y-auto rounded-t-panel border-t border-line-strong bg-ink-900 lg:inset-y-0 lg:right-0 lg:left-auto lg:h-full lg:w-[420px] lg:rounded-none lg:border-l lg:border-t-0"
      >
        <header className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-line bg-ink-900 px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-secondary font-bold text-fg">
              {payload?.name ?? (loading ? "載入中" : MISSING)}
              <span className="mono ml-2 text-label font-normal text-fg-3">
                {payload?.strategy ?? ""}
              </span>
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-1">
              {payload?.symbol ? (
                <Badge variant="outline">
                  {payload.symbol} · {payload.interval ?? ""}
                </Badge>
              ) : null}
              {payload?.difficulty ? (
                <Badge variant="outline">難度 {payload.difficulty}</Badge>
              ) : null}
              {payload?.riskLevel ? (
                <Badge variant="outline">風險 {payload.riskLevel}</Badge>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉教學"
            className="t-fast shrink-0 rounded-[6px] p-1 text-fg-3 hover:text-fg-2"
          >
            <Cross2Icon aria-hidden />
          </button>
        </header>

        <div className="px-4 py-4">
          {error ? (
            <p className="text-label text-fg-3">{error}（教學內容 {MISSING}）</p>
          ) : loading && !step ? (
            <p className="text-label text-fg-3">載入中…</p>
          ) : !step ? (
            <p className="text-label text-fg-3">這個策略目前沒有教學內容（{MISSING}）</p>
          ) : (
            <div key={step.key} className={cn(motionEnabled && "tutorial-step")}>
              <p className="mono text-label text-fg-3">
                步驟 {safeIndex + 1}/{total}
                {step.source ? "　·　" + step.source : ""}
              </p>
              <h3 className="mt-1 text-secondary font-bold text-fg">{step.title}</h3>
              {step.body ? (
                <p className="mt-2 whitespace-pre-line text-label leading-relaxed text-fg-2">
                  {step.body}
                </p>
              ) : null}
              {step.bullets.length > 0 ? (
                <ul className="mt-3 space-y-1">
                  {step.bullets.map((bullet, index) => (
                    <li key={index} className="text-label leading-relaxed text-fg-2">
                      <span className="font-bold text-fg-3">{bullet.label}：</span>
                      {bullet.text}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          )}
        </div>

        <footer className="sticky bottom-0 flex flex-wrap items-center justify-between gap-3 border-t border-line bg-ink-900 px-4 py-3">
          <div className="flex items-center gap-1.5" aria-hidden>
            {steps.map((item, index) => (
              <button
                key={item.key || index}
                type="button"
                tabIndex={-1}
                onClick={() => onStepChange(index)}
                aria-label={"跳到第 " + (index + 1) + " 步"}
                className={cn(
                  "t-fast h-1.5 rounded-full",
                  index === safeIndex ? "w-5 bg-accent" : "w-1.5 bg-line-strong",
                )}
              />
            ))}
          </div>

          <div className="flex items-center gap-2">
            {payload?.dataTo ? (
              <span className="mono text-label text-fg-3">
                資料截至 {formatDateTime(payload.dataTo)}
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => onStepChange(Math.max(safeIndex - 1, 0))}
              disabled={safeIndex === 0}
              className="t-fast flex items-center gap-1 rounded-[6px] border border-line-strong px-2 py-1 text-label text-fg-2 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronLeftIcon aria-hidden className="size-3" />
              上一步
            </button>
            <button
              type="button"
              onClick={() =>
                safeIndex >= total - 1 ? onClose() : onStepChange(safeIndex + 1)
              }
              className="t-fast flex items-center gap-1 rounded-[6px] border border-accent/50 bg-accent-soft px-2 py-1 text-label font-bold text-accent"
            >
              {safeIndex >= total - 1 ? "完成" : "下一步"}
              {safeIndex >= total - 1 ? null : <ChevronRightIcon aria-hidden className="size-3" />}
            </button>
          </div>
        </footer>

        <p className="border-t border-line px-4 py-2 text-label text-fg-3">
          {payload?.disclaimer ?? DISCLAIMER}
        </p>
      </div>
    </div>
  );
}
