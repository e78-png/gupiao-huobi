import { useEffect, useState } from "react";

import { formatClock } from "../../lib/format";
import type { ConnState } from "../../types";

const CONN_TEXT: Record<ConnState, string> = {
  connecting: "連線中",
  live: "已連線",
  offline: "後端未連線",
  scheduled: "排程更新",
};

type Props = {
  conn: ConnState;
  /** 開啟設定面板 */
  onOpenSettings?: () => void;
  /** 開啟鍵盤快捷鍵說明 */
  onOpenShortcuts?: () => void;
  /** 開啟 AI 諮詢面板 */
  onOpenAgent?: () => void;
  /** 開啟手把手導覽 */
  onOpenTour?: () => void;
};

/**
 * 頁首。
 *
 * 舊版這裡同時列出三個市場（台股／美股／加密）與各市場檔數，
 * 第一屏等於同時出現三個市場；市場切換改到內容區的下拉選單，
 * 頁首只留品牌、連線狀態與時鐘。
 */
export function TopBar({ conn, onOpenSettings, onOpenShortcuts, onOpenAgent, onOpenTour }: Props) {
  const [clock, setClock] = useState(() => formatClock(new Date()));

  useEffect(() => {
    const timer = setInterval(() => setClock(formatClock(new Date())), 1000);
    return () => clearInterval(timer);
  }, []);

  const dotColor =
    conn === "live"
      ? "bg-down"
      : conn === "scheduled"
        ? "bg-accent"
        : conn === "connecting"
          ? "bg-accent"
          : "bg-up";

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-ink-950">
      {/* 儀表刻度尺：貼在頁首底緣，只是尺度語彙，不承載資訊 */}
      <div aria-hidden className="ruler" />
      <div className="mx-auto flex h-14 w-full max-w-[1600px] items-center gap-3 px-3 sm:px-6">
        <div className="flex min-w-0 items-baseline gap-3">
          <span className="text-title font-bold text-accent">股鰾</span>
          <span className="hidden truncate text-label text-fg-3 sm:inline">
            台股 · 美股 · 加密 即時行情
          </span>
        </div>

        <div className="ml-auto flex min-w-0 items-center gap-3">
          <span className="flex shrink-0 items-center gap-2 text-label text-fg-2">
            <span aria-hidden className={"size-1.5 rounded-full " + dotColor} />
            {CONN_TEXT[conn]}
          </span>

          <span className="mono hidden text-label text-fg-3 lg:inline">{clock}</span>

          {onOpenShortcuts ? (
            <button
              type="button"
              onClick={onOpenShortcuts}
              title="鍵盤快捷鍵"
              aria-label="鍵盤快捷鍵"
              data-tour="top-shortcuts"
              className="t-fast hidden rounded-[6px] px-1.5 py-0.5 text-label text-fg-3 hover:text-fg-2 md:block"
            >
              ?
            </button>
          ) : null}

          {onOpenAgent ? (
            <button
              type="button"
              onClick={onOpenAgent}
              title="AI 諮詢（C）"
              aria-label="開啟 AI 諮詢"
              data-tour="top-agent"
              className="t-fast rounded-control border border-accent/40 bg-accent-soft px-2 py-1 text-label font-bold text-accent hover:border-accent/70"
            >
              諮詢
            </button>
          ) : null}

          {onOpenTour ? (
            <button
              type="button"
              onClick={onOpenTour}
              title="手把手導覽"
              aria-label="開啟手把手導覽"
              data-tour="top-tour"
              className="t-fast rounded-control border border-line px-2 py-1 text-label font-bold text-fg-2 hover:border-accent hover:text-accent"
            >
              導覽
            </button>
          ) : null}

          {onOpenSettings ? (
            <button
              type="button"
              onClick={onOpenSettings}
              title="設定"
              aria-label="設定"
              data-tour="top-settings"
              className="t-fast rounded-[6px] px-1.5 py-0.5 text-label text-fg-3 hover:text-fg-2"
            >
              設定
            </button>
          ) : null}
        </div>
      </div>
    </header>
  );
}
