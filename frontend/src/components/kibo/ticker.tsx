/**
 * Source: github.com/shadcnblocks/kibo (MIT)
 * Vendored from: packages/ticker/index.tsx（shadcnblocks/kibo，commit 3d63cdb）
 * 取得方式：https://raw.githubusercontent.com/shadcnblocks/kibo/main/packages/ticker/index.tsx
 *
 * 本地修改（僅為符合本專案的視覺規範與語意，結構與 API 保持一致）：
 *  1. import 路徑改成本 repo 相對路徑。
 *  2. Ticker 根元素由 <button> 改為 <span>：清單列本身已是 button，避免巢狀可互動元素。
 *  3. 內建 SVG 三角改用 @radix-ui/react-icons 的 ArrowUpIcon／ArrowDownIcon（全站只用 Radix 圖示）。
 *  4. 漲跌配色改成本專案語意色（紅漲 #e5484d／綠跌 #4cc38a），並補上「+／−」正負號。
 *  5. 設計 token 名稱換成本專案的中性階（border-line / bg-ink-800 / text-fg-2）。
 */
"use client";

import type { HTMLAttributes, ReactNode } from "react";
import { createContext, memo, useContext, useMemo } from "react";
import { ArrowDownIcon, ArrowUpIcon } from "@radix-ui/react-icons";

import { Avatar, AvatarFallback, AvatarImage } from "../ui/avatar";
import { cn } from "../../lib/utils";
import { signed } from "../../lib/format";

type TickerContextValue = {
  formatter: Intl.NumberFormat;
};

const DEFAULT_CURRENCY = "USD";
const DEFAULT_LOCALE = "en-US";

const defaultFormatter = new Intl.NumberFormat(DEFAULT_LOCALE, {
  style: "currency",
  currency: DEFAULT_CURRENCY,
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const TickerContext = createContext<TickerContextValue>({
  formatter: defaultFormatter,
});

export const useTickerContext = () => useContext(TickerContext);

export type TickerProps = HTMLAttributes<HTMLSpanElement> & {
  currency?: string;
  locale?: string;
};

export const Ticker = memo(
  ({
    children,
    className,
    currency = DEFAULT_CURRENCY,
    locale = DEFAULT_LOCALE,
    ...props
  }: TickerProps & { children: ReactNode }) => {
    const formatter = useMemo(() => {
      try {
        return new Intl.NumberFormat(locale, {
          style: "currency",
          currency: currency.toUpperCase(),
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        });
      } catch {
        return defaultFormatter;
      }
    }, [currency, locale]);

    return (
      <TickerContext.Provider value={{ formatter }}>
        <span
          className={cn(
            "inline-flex items-center gap-1.5 whitespace-nowrap align-middle",
            className
          )}
          {...props}
        >
          {children}
        </span>
      </TickerContext.Provider>
    );
  }
);
Ticker.displayName = "Ticker";

export type TickerIconProps = HTMLAttributes<HTMLImageElement> & {
  src?: string;
  symbol?: string;
  asChild?: boolean;
};

export const TickerIcon = memo(
  ({
    src,
    symbol,
    className,
    asChild,
    children,
    ...props
  }: TickerIconProps) => {
    if (asChild) {
      return (
        <div
          className={cn(
            "overflow-hidden rounded-key border border-line bg-ink-800",
            className
          )}
        >
          {children}
        </div>
      );
    }

    return (
      <Avatar className={cn("size-7 border border-line bg-ink-800", className)}>
        <AvatarImage src={src} {...props} />
        <AvatarFallback className="text-secondary font-semibold text-fg-2">
          {symbol?.slice(0, 2).toUpperCase()}
        </AvatarFallback>
      </Avatar>
    );
  }
);
TickerIcon.displayName = "TickerIcon";

export type TickerSymbolProps = HTMLAttributes<HTMLSpanElement> & {
  symbol: string;
};

export const TickerSymbol = memo(
  ({ symbol, className, ...props }: TickerSymbolProps) => (
    <span className={cn("font-medium", className)} {...props}>
      {symbol.toUpperCase()}
    </span>
  )
);
TickerSymbol.displayName = "TickerSymbol";

export type TickerPriceProps = HTMLAttributes<HTMLSpanElement> & {
  price: number;
};

export const TickerPrice = memo(
  ({ price, className, ...props }: TickerPriceProps) => {
    const context = useTickerContext();

    const formattedPrice = useMemo(
      () => context.formatter.format(price),
      [price, context]
    );

    return (
      <span className={cn("text-fg-2", className)} {...props}>
        {formattedPrice}
      </span>
    );
  }
);
TickerPrice.displayName = "TickerPrice";

export type TickerPriceChangeProps = HTMLAttributes<HTMLSpanElement> & {
  change: number;
  isPercent?: boolean;
};

export const TickerPriceChange = memo(
  ({ change, isPercent, className, ...props }: TickerPriceChangeProps) => {
    const isPositiveChange = useMemo(() => change >= 0, [change]);
    const context = useTickerContext();

    const changeFormatted = useMemo(() => {
      if (isPercent) {
        return signed(change, 2) + "%";
      }
      return context.formatter.format(change);
    }, [change, isPercent, context]);

    const Icon = isPositiveChange ? ArrowUpIcon : ArrowDownIcon;

    return (
      <span
        className={cn(
          "flex items-center gap-0.5 tnum",
          isPositiveChange ? "text-up" : "text-down",
          className
        )}
        {...props}
      >
        <Icon aria-hidden width={12} height={12} />
        {changeFormatted}
      </span>
    );
  }
);
TickerPriceChange.displayName = "TickerPriceChange";
