import { cn } from "../../lib/utils";

/**
 * 主要分頁列。
 *
 * 版面收斂的核心：一次只顯示一頁。
 * - 桌機：頂部一列分頁（釘在頁首列下方）。
 * - 手機：底部固定分頁（拇指可及），內容區留出底部空間避免被蓋住。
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

export const TABS: { key: AppTab; label: string }[] = [
  { key: "overview", label: "總覽" },
  { key: "quote", label: "行情" },
  { key: "strategy", label: "策略" },
  { key: "news", label: "新聞" },
  { key: "events", label: "事件" },
  { key: "macro", label: "總經" },
  { key: "world", label: "世界" },
  { key: "flow", label: "資金流" },
  { key: "tutorial", label: "教學" },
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
        <div className="mx-auto flex w-full max-w-[1600px] gap-1 px-3 sm:px-6">
          {TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => onChange(tab.key)}
              aria-current={value === tab.key ? "page" : undefined}
              className={cn(
                "t-fast -mb-px border-b-2 px-3 py-2.5 text-secondary",
                value === tab.key
                  ? "border-accent font-semibold text-fg"
                  : "border-transparent text-fg-3 hover:text-fg-2",
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </nav>

      <nav
        aria-label="主要分頁"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-ink-950/95 backdrop-blur md:hidden"
      >
        <div className="flex">
          {TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => onChange(tab.key)}
              aria-current={value === tab.key ? "page" : undefined}
              className={cn(
                "t-fast min-w-0 flex-1 whitespace-nowrap px-0.5 py-2.5 text-label",
                value === tab.key ? "font-semibold text-accent" : "text-fg-3",
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </nav>
    </>
  );
}
