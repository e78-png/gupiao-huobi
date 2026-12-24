import { useEffect, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import type { MarketKey } from "../../types";

/**
 * 市場切換（一次只顯示目前這個市場）。
 *
 * 舊版在頁首同時列出三個市場（台股／美股／加密）與檔數，
 * 第一屏因此同時出現多個市場；現在改成下拉選單，
 * 關閉時畫面上只看得到目前市場，點開才會列出其他市場。
 */
const MARKETS: { key: MarketKey; label: string }[] = [
  { key: "twse", label: "台股" },
  { key: "us", label: "美股" },
  { key: "crypto", label: "加密" },
  { key: "gold", label: "黃金" },
];

type Props = {
  market: MarketKey;
  onChange: (market: MarketKey) => void;
  /** 各市場檔數由 /api/health 帶出，不寫死 */
  counts: Partial<Record<MarketKey, number>>;
  className?: string;
};

export function MarketMenu({ market, onChange, counts, className }: Props) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const active = MARKETS.find((item) => item.key === market) ?? MARKETS[0];
  const activeCount = counts[market];

  return (
    <div ref={wrapRef} className={"relative " + (className ?? "")}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="t-fast flex h-9 w-full items-center justify-between gap-2 rounded-key border border-line px-2.5 py-1 text-secondary text-fg hover:bg-ink-800 sm:h-auto sm:py-2 xl:px-3"
      >
        <span className="flex items-baseline gap-2">
          <span className="font-semibold">{active.label}</span>
          {typeof activeCount === "number" ? (
            <span className="mono tnum text-label text-fg-3">{activeCount} 檔</span>
          ) : null}
        </span>
        <span aria-hidden className="text-label text-fg-3">
          ▼
        </span>
      </button>

      {open ? (
        <div
          role="menu"
          className="absolute left-0 top-[calc(100%+4px)] z-50 w-full min-w-[150px] overflow-hidden rounded-key border border-line bg-ink-900 shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
        >
          {MARKETS.map((item) => {
            const count = counts[item.key];
            const isActive = item.key === market;
            return (
              <button
                key={item.key}
                type="button"
                role="menuitem"
                onClick={() => {
                  onChange(item.key);
                  setOpen(false);
                }}
                className={cn(
                  "t-fast flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-secondary",
                  isActive ? "text-accent" : "text-fg-2 hover:bg-ink-800",
                )}
              >
                <span>{item.label}</span>
                {typeof count === "number" ? (
                  <span className="mono tnum text-label text-fg-3">{count}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
