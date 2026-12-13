import { useEffect, useState } from "react";

import { Tabs, TabsList, TabsTrigger } from "../ui/tabs";
import { formatClock } from "../../lib/format";
import type { ConnState, Health, MarketKey } from "../../types";

const MARKETS: { key: MarketKey; label: string }[] = [
  { key: "twse", label: "台股" },
  { key: "us", label: "美股" },
  { key: "crypto", label: "加密" },
];

/** 各市場檔數由 /api/health 帶出，不寫死 */
const SYMBOL_COUNT_KEY: Record<MarketKey, "twse_symbols" | "us_symbols" | "crypto_symbols"> = {
  twse: "twse_symbols",
  us: "us_symbols",
  crypto: "crypto_symbols",
};

const CONN_TEXT: Record<ConnState, string> = {
  connecting: "連線中",
  live: "已連線",
  offline: "後端未連線",
  scheduled: "排程更新",
};

type Props = {
  market: MarketKey;
  onMarketChange: (market: MarketKey) => void;
  conn: ConnState;
  health: Health | null;
};

export function TopBar({ market, onMarketChange, conn, health }: Props) {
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
    <header className="sticky top-0 z-20 border-b border-line bg-ink-950">
      <div className="mx-auto flex h-14 w-full max-w-[1600px] items-center gap-3 px-3 sm:px-6">
        <div className="flex min-w-0 items-baseline gap-3">
          <span className="text-lg font-bold tracking-wide text-accent">股鰾</span>
          <span className="hidden truncate text-xs text-fg-3 sm:inline">
            台股 · 美股 · 加密 即時行情
          </span>
        </div>

        <div className="ml-auto flex min-w-0 items-center gap-3">
          <Tabs value={market} onValueChange={(value) => onMarketChange(value as MarketKey)}>
            <TabsList aria-label="市場切換">
              {MARKETS.map((item) => {
                const count = health?.[SYMBOL_COUNT_KEY[item.key]];
                return (
                  <TabsTrigger key={item.key} value={item.key}>
                    <span className="flex items-center gap-1.5">
                      {item.label}
                      {typeof count === "number" ? (
                        <span className="mono tnum text-[10px] text-fg-3">{count}</span>
                      ) : null}
                    </span>
                  </TabsTrigger>
                );
              })}
            </TabsList>
          </Tabs>

          <span className="flex shrink-0 items-center gap-2 text-xs text-fg-2">
            <span aria-hidden className={"size-1.5 rounded-full " + dotColor} />
            {CONN_TEXT[conn]}
          </span>

          <span className="mono hidden text-xs text-fg-3 lg:inline">{clock}</span>
        </div>
      </div>
    </header>
  );
}
