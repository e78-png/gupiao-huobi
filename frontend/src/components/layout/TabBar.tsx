import {
  ActivityLogIcon,
  BarChartIcon,
  BookmarkIcon,
  DashboardIcon,
  DrawingPinIcon,
  GlobeIcon,
  MixIcon,
  ReaderIcon,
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
  | "news"
  | "events"
  | "macro"
  | "world"
  | "flow"
  | "tutorial";

export const TABS: { key: AppTab; label: string; icon: typeof DashboardIcon }[] = [
  { key: "overview", label: "總覽", icon: DashboardIcon },
  { key: "quote", label: "行情", icon: BarChartIcon },
  { key: "strategy", label: "策略", icon: TargetIcon },
  { key: "news", label: "新聞", icon: ReaderIcon },
  { key: "events", label: "事件", icon: GlobeIcon },
  { key: "macro", label: "總經", icon: ActivityLogIcon },
  { key: "world", label: "世界", icon: DrawingPinIcon },
  { key: "flow", label: "資金流", icon: MixIcon },
  { key: "tutorial", label: "教學", icon: BookmarkIcon },
];

type Props = {
  value: AppTab;
  onChange: (tab: AppTab) => void;
};

export function TabBar({ value, onChange }: Props) {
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
                className={cn(
                  "t-fast -mb-px inline-flex h-full items-center gap-1.5 border-b-2 px-3 text-secondary",
                  value === tab.key
                    ? "border-accent font-semibold text-fg"
                    : "border-transparent text-fg-3 hover:text-fg-2",
                )}
              >
                <Icon aria-hidden className="size-3.5 shrink-0" />
                {tab.label}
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
                className={cn(
                  "t-fast flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 whitespace-nowrap px-0.5 py-1 text-label leading-tight",
                  value === tab.key ? "font-semibold text-accent" : "text-fg-3",
                )}
              >
                <Icon aria-hidden className="size-4 shrink-0" />
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </>
  );
}
