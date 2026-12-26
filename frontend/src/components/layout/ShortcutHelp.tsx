import { useEffect } from "react";

type Props = {
  open: boolean;
  onClose: () => void;
};

const GROUPS: { title: string; items: { keys: string; desc: string }[] }[] = [
  {
    title: "分頁",
    items: [
      {
        keys: "1 ～ 9、0",
        desc: "切換前 10 個分頁（總覽／行情／策略／模擬交易／新聞／閱讀／事件／總經／世界／資金流）",
      },
      { keys: "M", desc: "切換到模擬交易（虛擬下單）" },
      { keys: "T", desc: "切換到教學分頁（含手把手導覽重播）" },
      { keys: "Esc", desc: "關閉彈窗、面板、教學抽屜或導覽" },
    ],
  },
  {
    title: "標的與週期",
    items: [
      { keys: "J / ↓", desc: "切換到清單中的下一檔標的" },
      { keys: "K / ↑", desc: "切換到清單中的上一檔標的" },
      { keys: "[", desc: "切換到上一個 K 線週期" },
      { keys: "]", desc: "切換到下一個 K 線週期" },
    ],
  },
  {
    title: "面板",
    items: [
      { keys: "C", desc: "開啟／關閉 AI 諮詢" },
      { keys: "I", desc: "展開／收合圖表指標控制列" },
      { keys: "A", desc: "展開／收合分析面板" },
      { keys: "N", desc: "展開／收合新聞面板" },
      { keys: "S", desc: "開啟設定面板" },
      { keys: "?", desc: "顯示這份快捷鍵說明" },
    ],
  },
];

/** 鍵盤快捷鍵說明（桌機用；手機不顯示）。 */
export function ShortcutHelp({ open, onClose }: Props) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center px-4">
      <button
        type="button"
        aria-label="關閉快捷鍵說明"
        onClick={onClose}
        className="absolute inset-0 bg-black/55"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="鍵盤快捷鍵"
        className="relative w-full max-w-[520px] rounded-panel border border-line bg-ink-900 p-5"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-secondary font-bold text-fg">鍵盤快捷鍵</h2>
          <button
            type="button"
            onClick={onClose}
            className="t-fast rounded-[6px] px-2 py-1 text-label text-fg-3 hover:text-fg-2"
          >
            關閉
          </button>
        </div>

        <div className="mt-3 flex flex-col gap-3">
          {GROUPS.map((group) => (
            <section key={group.title}>
              <h3 className="text-label font-bold text-fg-3">{group.title}</h3>
              <ul className="mt-1 flex flex-col">
                {group.items.map((item) => (
                  <li
                    key={item.keys}
                    className="flex items-baseline justify-between gap-4 border-b border-line/60 py-1.5 last:border-b-0"
                  >
                    <span className="text-label text-fg-2">{item.desc}</span>
                    <kbd className="mono shrink-0 rounded-[4px] border border-line-strong px-1.5 py-0.5 text-label text-fg">
                      {item.keys}
                    </kbd>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>

        <p className="mt-3 border-t border-line pt-2 text-label text-fg-3">
          焦點在輸入框時快捷鍵不會觸發。快捷鍵只影響畫面，不會送出任何真實下單指令；模擬交易也只在送出表單後才會寫入模擬帳戶。
        </p>
      </div>
    </div>
  );
}
