import {
  ActivityLogIcon,
  BarChartIcon,
  BookmarkFilledIcon,
  DashboardIcon,
  DrawingPinIcon,
  GlobeIcon,
  MixIcon,
  PieChartIcon,
  ReaderIcon,
  RocketIcon,
  TargetIcon,
} from "@radix-ui/react-icons";

import { cn } from "../../lib/utils";

/**
 * 主要分頁列。
 *
 * 版面收斂的核心：一次只顯示一頁。
 * - 桌機：頂部一列分頁（釘在頁首列下方），圖示＋文字。
 * - 手機：底部固定分頁（拇指可及），圖示在上、文字在下，內容區留出底部空間避免被蓋住。
 */
export type AppTab =
  | "overview"
  | "quote"
  | "strategy"
  | "paper"
  | "news"
  | "reading"
  | "events"
  | "macro"
  | "world"
  | "flow"
  | "tutorial";

export const TABS: { key: AppTab; label: string; short?: string; icon: typeof DashboardIcon }[] = [
  { key: "overview", label: "總覽", icon: DashboardIcon },
  { key: "quote", label: "行情", icon: BarChartIcon },
  { key: "strategy", label: "策略", icon: TargetIcon },
  { key: "paper", label: "模擬交易", short: "模擬", icon: PieChartIcon },
  { key: "news", label: "新聞", icon: ReaderIcon },
  { key: "reading", label: "閱讀", icon: BookmarkFilledIcon },
  { key: "events", label: "事件", icon: GlobeIcon },
  { key: "macro", label: "總經", icon: ActivityLogIcon },
  { key: "world", label: "世界", icon: DrawingPinIcon },
  { key: "flow", label: "資金流", icon: MixIcon },
  { key: "tutorial", label: "教學", icon: RocketIcon },
];

type Props = {
  value: AppTab;
  onChange: (tab: AppTab) => void;
  /** 稍後閱讀收藏數：顯示在「閱讀」分頁上的小徽章 */
  readLaterCount?: number;
};

export function TabBar({ value, onChange, readLaterCount = 0 }: Props) {
  return (
    <>
      <nav
        aria-label="主要分頁"
        className="sticky top-14 z-30 hidden border-b border-line bg-ink-950/95 backdrop-blur md:block"
      >
        <div className="mx-auto flex h-10 w-full max-w-[1600px] items-center gap-1 px-3 sm:px-6">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => onChange(tab.key)}
                aria-current={value === tab.key ? "page" : undefined}
                data-tour={"tab-" + tab.key}
                className={cn(
                  "t-fast -mb-px inline-flex h-full items-center gap-1.5 border-b-2 px-2.5 text-secondary",
                  value === tab.key
                    ? "border-accent font-semibold text-fg"
                    : "border-transparent text-fg-3 hover:text-fg-2",
                )}
              >
                <Icon aria-hidden className="size-3.5 shrink-0" />
                {tab.label}
                {tab.key === "reading" && readLaterCount > 0 ? (
                  <span className="mono rounded-key bg-accent-soft px-1.5 text-label leading-5 text-accent">
                    {readLaterCount > 99 ? "99+" : readLaterCount}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </nav>

      <nav
        aria-label="主要分頁"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-ink-950/95 backdrop-blur md:hidden"
      >
        <div className="flex">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => onChange(tab.key)}
                aria-current={value === tab.key ? "page" : undefined}
                data-tour={"tab-" + tab.key}
                aria-label={
                  tab.key === "reading" && readLaterCount > 0
                    ? `${tab.label}，稍後閱讀 ${readLaterCount} 則`
                    : undefined
                }
                className={cn(
                  "t-fast relative flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 whitespace-nowrap px-0.5 py-1 text-label leading-tight",
                  value === tab.key ? "font-semibold text-accent" : "text-fg-3",
                )}
              >
                <Icon aria-hidden className="size-4 shrink-0" />
                <span className="truncate">{tab.short ?? tab.label}</span>
                {tab.key === "reading" && readLaterCount > 0 ? (
                  <span className="mono absolute right-0.5 top-0.5 min-w-[14px] rounded-key bg-accent-soft px-0.5 text-center text-[9px] leading-[14px] text-accent">
                    {readLaterCount > 99 ? "99+" : readLaterCount}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </nav>
    </>
  );
}
