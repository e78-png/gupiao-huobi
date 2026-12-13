import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  Cross2Icon,
  PlusIcon,
  TrashIcon,
} from "@radix-ui/react-icons";

import { cn } from "../../lib/utils";
import {
  DEFAULT_SETTINGS,
  STRATEGY_PARAM_DEFAULTS,
  exportSettings,
  importSettings,
  resetSettings,
  saveSettings,
} from "../../lib/settings";
import type { AppSettings, ChartType, Density, ThemeName, WatchGroup } from "../../lib/settings";

/**
 * 設定面板（2026-12-13 規格）
 *
 * 桌機：右側抽屜；手機：全螢幕。所有設定即時寫回上層（onChange）並存進
 * localStorage，所以重開瀏覽器仍在。
 */

export type SettingsPanelProps = {
  open: boolean;
  onClose: () => void;
  settings: AppSettings;
  onChange: (settings: AppSettings) => void;
};

const MARKETS = [
  { key: "twse", label: "台股" },
  { key: "us", label: "美股" },
  { key: "crypto", label: "加密" },
  { key: "gold", label: "黃金" },
] as const;

const INTERVALS = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w", "1M"];

const MA_PERIODS = [5, 10, 20, 60, 120, 240];

const INDICATORS = [
  { id: "ma", label: "MA" },
  { id: "macd", label: "MACD" },
  { id: "kdj", label: "KDJ" },
  { id: "rsi", label: "RSI" },
  { id: "boll", label: "布林通道" },
] as const;

const SOURCES = [
  { id: "twse", label: "台股" },
  { id: "us", label: "美股" },
  { id: "crypto", label: "加密" },
  { id: "gold", label: "黃金" },
  { id: "news", label: "新聞" },
  { id: "sentiment", label: "社群情緒" },
  { id: "events", label: "事件" },
  { id: "macro", label: "總體" },
] as const;

const PANELS = [
  { key: "watchlist", label: "自選清單" },
  { key: "quote", label: "報價" },
  { key: "chart", label: "圖表" },
  { key: "analysis", label: "分析" },
  { key: "news", label: "新聞" },
  { key: "detail", label: "明細" },
] as const;

/** 整欄收合：左＝標的清單，右＝分析與新聞；收合後圖表會佔滿畫面 */
const COLUMNS = [
  { key: "left", label: "左欄（標的清單）" },
  { key: "right", label: "右欄（分析與新聞）" },
] as const;

const TABS = [
  { key: "quote", label: "行情" },
  { key: "strategy", label: "策略" },
  { key: "news", label: "新聞" },
  { key: "events", label: "事件" },
  { key: "tutorial", label: "教學" },
] as const;

const INPUT_CLASS =
  "t-fast w-full min-w-0 rounded-[6px] border border-line-strong bg-ink-800 px-2 py-1.5 text-label text-fg placeholder:text-fg-3 focus:border-accent/60 focus:outline-none";
const NUM_CLASS = cn(INPUT_CLASS, "mono tnum w-24 text-right");

/* ------------------------------------------------------------------ *
 * 小元件
 * ------------------------------------------------------------------ */

function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section className="border-t border-line px-5 py-4">
      <div className="mb-3 flex flex-wrap items-baseline gap-2">
        <h3 className="text-label font-bold text-fg-2">{title}</h3>
        {hint ? <span className="text-label text-fg-3">{hint}</span> : null}
      </div>
      <div className="flex flex-col gap-3">{children}</div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-label text-fg-2">{label}</span>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn(
        "t-fast relative h-5 w-9 shrink-0 rounded-full border",
        checked ? "border-accent bg-accent-soft" : "border-line-strong bg-ink-800",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "absolute top-1/2 size-3 -translate-y-1/2 rounded-full",
          checked ? "left-5 bg-accent" : "left-1 bg-fg-3",
        )}
      />
    </button>
  );
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="inline-flex overflow-hidden rounded-[6px] border border-line-strong">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          aria-pressed={value === option.value}
          className={cn(
            "t-fast border-r border-line-strong px-2.5 py-1 text-label last:border-r-0",
            value === option.value
              ? "bg-accent-soft text-accent"
              : "text-fg-3 hover:text-fg-2",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function Chip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "t-fast rounded-[6px] border px-2 py-1 text-label",
        active
          ? "border-accent bg-accent-soft text-accent"
          : "border-line-strong text-fg-3 hover:text-fg-2",
      )}
    >
      {children}
    </button>
  );
}

function IconButton({
  onClick,
  label,
  disabled,
  children,
}: {
  onClick: () => void;
  label: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={cn(
        "t-fast flex items-center justify-center rounded-[6px] border border-line-strong px-1.5 py-1 text-fg-3",
        "hover:border-accent/60 hover:text-accent disabled:cursor-not-allowed disabled:opacity-40",
      )}
    >
      {children}
    </button>
  );
}

function Button({
  onClick,
  children,
  tone = "normal",
}: {
  onClick: () => void;
  children: ReactNode;
  tone?: "normal" | "danger";
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "t-fast rounded-[6px] border px-3 py-1.5 text-label",
        tone === "danger"
          ? "border-line-strong text-fg-2 hover:border-up/60 hover:text-up"
          : "border-line-strong text-fg-2 hover:border-accent/60 hover:text-accent",
      )}
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ *
 * 主元件
 * ------------------------------------------------------------------ */

export function SettingsPanel({ open, onClose, settings, onChange }: SettingsPanelProps) {
  const [newGroupName, setNewGroupName] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [symbolInput, setSymbolInput] = useState("");
  const [selectedSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  /* 開啟時鎖住背景捲動；Esc 關閉 */
  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!open) {
      setConfirmReset(false);
      setNotice(null);
      setError(null);
    }
  }, [open]);

  /** 每次改動：更新上層 + 寫回本機儲存 */
  const update = (next: AppSettings) => {
    saveSettings(next);
    onChange(next);
  };

  const groups = settings.watchlist.groups;
  const activeGroup = useMemo(
    () => groups.find((group) => group.id === settings.watchlist.activeGroup) ?? groups[0] ?? null,
    [groups, settings.watchlist.activeGroup],
  );

  const withGroups = (nextGroups: WatchGroup[], nextActive?: string): AppSettings => ({
    ...settings,
    watchlist: {
      groups: nextGroups,
      activeGroup: nextActive ?? settings.watchlist.activeGroup,
      order: nextGroups.flatMap((group) => group.symbols),
    },
  });

  /* --------------------------- 自選清單 --------------------------- */

  const addGroup = () => {
    const name = newGroupName.trim();
    if (!name) return;
    let id = "g-" + Date.now().toString(36);
    while (groups.some((group) => group.id === id)) id = id + "-1";
    update(withGroups([...groups, { id, name, symbols: [] }], id));
    setNewGroupName("");
    setNotice("已新增分組");
  };

  const renameGroup = (id: string) => {
    const name = renameValue.trim();
    if (!name) return;
    update(
      withGroups(
        groups.map((group) => (group.id === id ? { ...group, name } : group)),
      ),
    );
    setRenamingId(null);
    setRenameValue("");
  };

  const deleteGroup = (id: string) => {
    if (groups.length <= 1) {
      setError("至少要保留一個分組");
      return;
    }
    const rest = groups.filter((group) => group.id !== id);
    const nextActive = settings.watchlist.activeGroup === id ? rest[0].id : settings.watchlist.activeGroup;
    update(withGroups(rest, nextActive));
    setNotice("已刪除分組");
  };

  const addSymbols = () => {
    if (!activeGroup) return;
    const raw = symbolInput
      .split(/[,，\s]+/)
      .map((item) => item.trim().toUpperCase())
      .filter((item) => item.length > 0);
    if (raw.length === 0) return;
    const exists = new Set(activeGroup.symbols.map((item) => item.toUpperCase()));
    const added = raw.filter((item) => !exists.has(item));
    if (added.length === 0) {
      setError("這些代號已經在清單裡");
      return;
    }
    update(
      withGroups(
        groups.map((group) =>
          group.id === activeGroup.id
            ? { ...group, symbols: [...group.symbols, ...added] }
            : group,
        ),
      ),
    );
    setSymbolInput("");
    setSelectedSymbol(added[0] ?? null);
    setError(null);
    setNotice("已加入 " + added.length + " 個標的");
  };

  const removeSymbol = (symbol: string) => {
    if (!activeGroup) return;
    update(
      withGroups(
        groups.map((group) =>
          group.id === activeGroup.id
            ? { ...group, symbols: group.symbols.filter((item) => item !== symbol) }
            : group,
        ),
      ),
    );
    if (selectedSymbol === symbol) setSelectedSymbol(null);
  };

  const moveSymbol = (direction: -1 | 1) => {
    if (!activeGroup || !selectedSymbol) return;
    const list = activeGroup.symbols;
    const index = list.indexOf(selectedSymbol);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= list.length) return;
    const next = list.slice();
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    update(
      withGroups(
        groups.map((group) =>
          group.id === activeGroup.id ? { ...group, symbols: next } : group,
        ),
      ),
    );
  };

  /* --------------------------- 資料管理 --------------------------- */

  const handleExport = () => {
    const now = new Date();
    const stamp =
      now.getFullYear() +
      "-" +
      String(now.getMonth() + 1).padStart(2, "0") +
      "-" +
      String(now.getDate()).padStart(2, "0");
    const blob = new Blob([exportSettings(settings)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "gupiao-huobi-settings-" + stamp + ".json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setError(null);
    setNotice("已匯出設定檔");
  };

  const handleImport = async (file: File) => {
    try {
      const text = await file.text();
      const next = importSettings(text);
      update(next);
      setError(null);
      setNotice("已匯入設定");
    } catch (issue) {
      setNotice(null);
      setError(issue instanceof Error ? issue.message : "匯入失敗");
    }
  };

  const handleReset = () => {
    const fresh = resetSettings();
    onChange(fresh);
    setConfirmReset(false);
    setError(null);
    setNotice("已還原預設值");
  };

  if (!open) return null;

  const setChart = (patch: Partial<AppSettings["chart"]>) =>
    update({ ...settings, chart: { ...settings.chart, ...patch } });
  const setIndicators = (patch: Partial<AppSettings["indicators"]>) =>
    update({ ...settings, indicators: { ...settings.indicators, ...patch } });
  const setData = (patch: Partial<AppSettings["data"]>) =>
    update({ ...settings, data: { ...settings.data, ...patch } });
  const setDefaults = (patch: Partial<AppSettings["defaults"]>) =>
    update({ ...settings, defaults: { ...settings.defaults, ...patch } });
  const setLayout = (patch: Partial<AppSettings["layout"]>) =>
    update({ ...settings, layout: { ...settings.layout, ...patch } });

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[rgba(0,0,0,0.62)]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="設定"
        onClick={(event) => event.stopPropagation()}
        className="t-mid flex h-full w-full max-w-[560px] flex-col border-l border-line bg-ink-900"
      >
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-5 py-3">
          <div className="flex min-w-0 flex-col">
            <h2 className="text-secondary font-bold text-fg">設定</h2>
            <p className="text-label text-fg-3">所有調整即時生效，並存在這台電腦</p>
          </div>
          <IconButton onClick={onClose} label="關閉設定">
            <Cross2Icon aria-hidden />
          </IconButton>
        </header>

        <div
          className="scroll-area min-h-0 flex-1 overflow-y-auto overscroll-contain"
          data-scroll-area="settings"
        >
          {/* --------------------------- 自選清單 --------------------------- */}
          <Section title="自選清單" hint="分組、代號與排序">
            <div className="flex flex-col gap-1">
              {groups.map((group) => (
                <div
                  key={group.id}
                  className={cn(
                    "flex items-center gap-2 rounded-[6px] border px-2 py-1.5",
                    group.id === activeGroup?.id
                      ? "border-accent bg-accent-soft"
                      : "border-line",
                  )}
                >
                  {renamingId === group.id ? (
                    <input
                      value={renameValue}
                      autoFocus
                      onChange={(event) => setRenameValue(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") renameGroup(group.id);
                        if (event.key === "Escape") setRenamingId(null);
                      }}
                      className={cn(INPUT_CLASS, "flex-1")}
                      aria-label="分組名稱"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => update(withGroups(groups, group.id))}
                      className="t-fast min-w-0 flex-1 truncate text-left text-label text-fg"
                    >
                      {group.name}
                      <span className="mono ml-2 text-label text-fg-3">
                        {group.symbols.length}
                      </span>
                    </button>
                  )}

                  {renamingId === group.id ? (
                    <>
                      <button
                        type="button"
                        onClick={() => renameGroup(group.id)}
                        className="t-fast rounded-[6px] px-2 py-1 text-label text-accent"
                      >
                        儲存
                      </button>
                      <button
                        type="button"
                        onClick={() => setRenamingId(null)}
                        className="t-fast rounded-[6px] px-2 py-1 text-label text-fg-3"
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <>
                      <IconButton
                        onClick={() => {
                          setRenamingId(group.id);
                          setRenameValue(group.name);
                        }}
                        label={"改名 " + group.name}
                      >
                        <span className="text-label">改名</span>
                      </IconButton>
                      <IconButton onClick={() => deleteGroup(group.id)} label={"刪除 " + group.name}>
                        <TrashIcon aria-hidden />
                      </IconButton>
                    </>
                  )}
                </div>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <input
                value={newGroupName}
                onChange={(event) => setNewGroupName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") addGroup();
                }}
                placeholder="新增分組名稱"
                aria-label="新增分組名稱"
                className={INPUT_CLASS}
              />
              <Button onClick={addGroup}>
                <span className="flex items-center gap-1">
                  <PlusIcon aria-hidden />
                  新增
                </span>
              </Button>
            </div>

            <div className="flex flex-col gap-2">
              <p className="text-label font-bold text-fg-2">
                {activeGroup ? activeGroup.name + " 的標的" : "標的"}
                <span className="ml-2 font-normal text-fg-3">用代號，不編造名稱</span>
              </p>

              {activeGroup && activeGroup.symbols.length > 0 ? (
                <ul className="flex flex-col gap-1">
                  {activeGroup.symbols.map((symbol) => (
                    <li
                      key={symbol}
                      className={cn(
                        "flex items-center gap-2 rounded-[6px] border px-2 py-1",
                        selectedSymbol === symbol
                          ? "border-accent bg-accent-soft"
                          : "border-line",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedSymbol(symbol)}
                        aria-pressed={selectedSymbol === symbol}
                        className={cn(
                          "mono t-fast flex-1 truncate text-left text-label",
                          selectedSymbol === symbol ? "text-accent" : "text-fg",
                        )}
                      >
                        {symbol}
                      </button>
                      <IconButton onClick={() => removeSymbol(symbol)} label={"移除 " + symbol}>
                        <Cross2Icon aria-hidden />
                      </IconButton>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-label text-fg-3">這個分組還沒有標的</p>
              )}

              <div className="flex items-center gap-2">
                <IconButton
                  onClick={() => moveSymbol(-1)}
                  label="上移"
                  disabled={!selectedSymbol}
                >
                  <ChevronUpIcon aria-hidden />
                </IconButton>
                <IconButton
                  onClick={() => moveSymbol(1)}
                  label="下移"
                  disabled={!selectedSymbol}
                >
                  <ChevronDownIcon aria-hidden className="size-3" />
                </IconButton>
                <span className="text-label text-fg-3">
                  {selectedSymbol ? "目前選取：" + selectedSymbol : "先選一個標的再排序"}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <input
                  value={symbolInput}
                  onChange={(event) => setSymbolInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") addSymbols();
                  }}
                  placeholder="代號，多個以逗號分隔"
                  aria-label="新增標的代號"
                  className={INPUT_CLASS}
                />
                <Button onClick={addSymbols}>加入</Button>
              </div>
            </div>
          </Section>

          {/* --------------------------- 圖表 --------------------------- */}
          <Section title="圖表">
            <Row label="型態">
              <Segmented<ChartType>
                value={settings.chart.type}
                onChange={(value) => setChart({ type: value })}
                options={[
                  { value: "candle", label: "K 線" },
                  { value: "line", label: "折線" },
                ]}
              />
            </Row>
            <Row label="網格">
              <Toggle
                checked={settings.chart.grid}
                onChange={(value) => setChart({ grid: value })}
                label="顯示網格"
              />
            </Row>
            <Row label="十字游標讀數">
              <Toggle
                checked={settings.chart.crosshairLegend}
                onChange={(value) => setChart({ crosshairLegend: value })}
                label="顯示十字游標讀數"
              />
            </Row>
            <Row label="成交量">
              <Toggle
                checked={settings.chart.volume}
                onChange={(value) => setChart({ volume: value })}
                label="顯示成交量"
              />
            </Row>
            <div className="flex flex-col gap-2">
              <p className="text-label font-bold text-fg-2">各市場預設週期</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {MARKETS.map((market) => (
                  <label
                    key={market.key}
                    className="flex items-center gap-2 text-label text-fg-2"
                  >
                    <span className="w-10 shrink-0">{market.label}</span>
                    <input
                      list={"interval-" + market.key}
                      value={settings.chart.intervals[market.key] ?? ""}
                      onChange={(event) =>
                        setChart({
                          intervals: {
                            ...settings.chart.intervals,
                            [market.key]: event.target.value,
                          },
                        })
                      }
                      aria-label={market.label + " 預設週期"}
                      className={cn(INPUT_CLASS, "mono")}
                    />
                    <datalist id={"interval-" + market.key}>
                      {INTERVALS.map((interval) => (
                        <option key={interval} value={interval} />
                      ))}
                    </datalist>
                  </label>
                ))}
              </div>
            </div>
          </Section>

          {/* --------------------------- 指標 --------------------------- */}
          <Section title="指標">
            <div className="flex flex-col gap-2">
              <p className="text-label font-bold text-fg-2">均線週期</p>
              <div className="flex flex-wrap gap-1.5">
                {MA_PERIODS.map((period) => {
                  const active = settings.indicators.maPeriods.includes(period);
                  return (
                    <Chip
                      key={period}
                      active={active}
                      onClick={() =>
                        setIndicators({
                          maPeriods: active
                            ? settings.indicators.maPeriods.filter((item) => item !== period)
                            : [...settings.indicators.maPeriods, period].sort((a, b) => a - b),
                        })
                      }
                    >
                      <span className="mono tnum">{period}</span>
                    </Chip>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <p className="text-label font-bold text-fg-2">指標開關</p>
              <div className="flex flex-wrap gap-1.5">
                {INDICATORS.map((indicator) => {
                  const active = settings.indicators.enabled.includes(indicator.id);
                  return (
                    <Chip
                      key={indicator.id}
                      active={active}
                      onClick={() =>
                        setIndicators({
                          enabled: active
                            ? settings.indicators.enabled.filter((item) => item !== indicator.id)
                            : [...settings.indicators.enabled, indicator.id],
                        })
                      }
                    >
                      {indicator.label}
                    </Chip>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <label className="flex items-center gap-2 text-label text-fg-2">
                RSI 期間
                <input
                  type="number"
                  value={settings.indicators.rsiPeriod}
                  onChange={(event) =>
                    setIndicators({ rsiPeriod: Number(event.target.value) || 0 })
                  }
                  className={NUM_CLASS}
                />
              </label>
              <label className="flex items-center gap-2 text-label text-fg-2">
                超賣
                <input
                  type="number"
                  value={settings.indicators.rsiOversold}
                  onChange={(event) =>
                    setIndicators({ rsiOversold: Number(event.target.value) || 0 })
                  }
                  className={NUM_CLASS}
                />
              </label>
              <label className="flex items-center gap-2 text-label text-fg-2">
                超買
                <input
                  type="number"
                  value={settings.indicators.rsiOverbought}
                  onChange={(event) =>
                    setIndicators({ rsiOverbought: Number(event.target.value) || 0 })
                  }
                  className={NUM_CLASS}
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <label className="flex items-center gap-2 text-label text-fg-2">
                布林期間
                <input
                  type="number"
                  value={settings.indicators.bollPeriod}
                  onChange={(event) =>
                    setIndicators({ bollPeriod: Number(event.target.value) || 0 })
                  }
                  className={NUM_CLASS}
                />
              </label>
              <label className="flex items-center gap-2 text-label text-fg-2">
                倍數標準差
                <input
                  type="number"
                  step="0.1"
                  value={settings.indicators.bollDev}
                  onChange={(event) =>
                    setIndicators({ bollDev: Number(event.target.value) || 0 })
                  }
                  className={NUM_CLASS}
                />
              </label>
            </div>
          </Section>

          {/* --------------------------- 策略 --------------------------- */}
          <Section title="策略" hint="已套用的策略與參數覆寫">
            {settings.strategies.active.length === 0 ? (
              <p className="text-label text-fg-3">尚未套用任何策略</p>
            ) : (
              <div className="flex flex-col gap-2">
                {settings.strategies.active.map((id) => {
                  const defaults = STRATEGY_PARAM_DEFAULTS[id] ?? {};
                  const overrides = settings.strategies.params[id] ?? {};
                  const paramKeys = Object.keys(defaults);
                  return (
                    <div
                      key={id}
                      className="flex flex-col gap-2 rounded-[6px] border border-line px-2.5 py-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="mono truncate text-label text-fg">{id}</span>
                        <IconButton
                          onClick={() =>
                            update({
                              ...settings,
                              strategies: {
                                active: settings.strategies.active.filter((item) => item !== id),
                                params: settings.strategies.params,
                              },
                            })
                          }
                          label={"移除策略 " + id}
                        >
                          <TrashIcon aria-hidden />
                        </IconButton>
                      </div>

                      {paramKeys.length === 0 ? (
                        <p className="text-label text-fg-3">此策略沒有可調參數</p>
                      ) : (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                          {paramKeys.map((key) => (
                            <label
                              key={key}
                              className="flex items-center gap-2 text-label text-fg-2"
                            >
                              {key}
                              <input
                                type="number"
                                step="any"
                                value={overrides[key] ?? defaults[key]}
                                onChange={(event) => {
                                  const value = Number(event.target.value);
                                  update({
                                    ...settings,
                                    strategies: {
                                      ...settings.strategies,
                                      params: {
                                        ...settings.strategies.params,
                                        [id]: {
                                          ...overrides,
                                          [key]: Number.isFinite(value) ? value : 0,
                                        },
                                      },
                                    },
                                  });
                                }}
                                className={NUM_CLASS}
                              />
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Section>

          {/* --------------------------- 資料 --------------------------- */}
          <Section title="資料">
            <Row label="自動更新">
              <Toggle
                checked={settings.data.autoRefresh}
                onChange={(value) => setData({ autoRefresh: value })}
                label="自動更新"
              />
            </Row>
            <Row label="更新頻率（秒）">
              <input
                type="number"
                min={5}
                value={settings.data.refreshSeconds}
                onChange={(event) => setData({ refreshSeconds: Number(event.target.value) || 0 })}
                aria-label="更新頻率秒數"
                className={NUM_CLASS}
              />
            </Row>
            <div className="flex flex-col gap-2">
              <p className="text-label font-bold text-fg-2">資料來源</p>
              <div className="flex flex-wrap gap-1.5">
                {SOURCES.map((source) => {
                  const active = settings.data.sources.includes(source.id);
                  return (
                    <Chip
                      key={source.id}
                      active={active}
                      onClick={() =>
                        setData({
                          sources: active
                            ? settings.data.sources.filter((item) => item !== source.id)
                            : [...settings.data.sources, source.id],
                        })
                      }
                    >
                      {source.label}
                    </Chip>
                  );
                })}
              </div>
            </div>
          </Section>

          {/* --------------------------- 預設 --------------------------- */}
          <Section title="預設">
            <Row label="市場">
              <select
                value={settings.defaults.market}
                onChange={(event) => setDefaults({ market: event.target.value })}
                aria-label="預設市場"
                className={cn(INPUT_CLASS, "w-28")}
              >
                {MARKETS.map((market) => (
                  <option key={market.key} value={market.key}>
                    {market.label}
                  </option>
                ))}
              </select>
            </Row>
            <Row label="標的">
              <input
                value={settings.defaults.symbol}
                onChange={(event) => setDefaults({ symbol: event.target.value })}
                placeholder="例如 2330"
                aria-label="預設標的"
                className={cn(INPUT_CLASS, "mono w-28")}
              />
            </Row>
            <Row label="分頁">
              <input
                list="settings-tab-list"
                value={settings.defaults.tab}
                onChange={(event) => setDefaults({ tab: event.target.value })}
                placeholder="quote"
                aria-label="預設分頁"
                className={cn(INPUT_CLASS, "mono w-28")}
              />
              <datalist id="settings-tab-list">
                {TABS.map((tab) => (
                  <option key={tab.key} value={tab.key}>
                    {tab.label}
                  </option>
                ))}
              </datalist>
            </Row>
          </Section>

          {/* --------------------------- 版面 --------------------------- */}
          <Section title="版面">
            <Row label="密度">
              <Segmented<Density>
                value={settings.layout.density}
                onChange={(value) => setLayout({ density: value })}
                options={[
                  { value: "comfortable", label: "舒適" },
                  { value: "compact", label: "緊湊" },
                ]}
              />
            </Row>
            <Row label="主題">
              <Segmented<ThemeName>
                value={settings.layout.theme}
                onChange={(value) => setLayout({ theme: value })}
                options={[
                  { value: "dark", label: "深色" },
                  { value: "contrast", label: "高對比深色" },
                  { value: "light", label: "淺色" },
                ]}
              />
            </Row>
            <div className="flex flex-col gap-2">
              <p className="text-label font-bold text-fg-2">整欄收合</p>
              <p className="text-label text-fg-3">
                收合後圖表會佔滿可用寬度與高度；狀態會被記住。
              </p>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {COLUMNS.map((column) => (
                  <Row key={column.key} label={column.label}>
                    <Toggle
                      checked={settings.layout.panels[column.key] ?? true}
                      onChange={(value) =>
                        setLayout({
                          panels: {
                            ...settings.layout.panels,
                            [column.key]: value,
                          },
                        })
                      }
                      label={"顯示" + column.label}
                    />
                  </Row>
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-2">
              <p className="text-label font-bold text-fg-2">面板</p>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {PANELS.map((panel) => (
                  <Row key={panel.key} label={panel.label}>
                    <Toggle
                      checked={settings.layout.panels[panel.key] ?? true}
                      onChange={(value) =>
                        setLayout({
                          panels: {
                            ...settings.layout.panels,
                            [panel.key]: value,
                          },
                        })
                      }
                      label={"顯示" + panel.label}
                    />
                  </Row>
                ))}
              </div>
            </div>
          </Section>

          {/* --------------------------- 資料管理 --------------------------- */}
          <Section title="資料管理">
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={handleExport}>匯出設定</Button>
              <Button onClick={() => fileRef.current?.click()}>匯入設定</Button>
              {confirmReset ? (
                <>
                  <Button onClick={handleReset} tone="danger">
                    確認還原
                  </Button>
                  <Button onClick={() => setConfirmReset(false)}>取消</Button>
                </>
              ) : (
                <Button onClick={() => setConfirmReset(true)} tone="danger">
                  還原預設值
                </Button>
              )}
              <input
                ref={fileRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void handleImport(file);
                }}
              />
            </div>
            <p className="text-label text-fg-3">
              匯出檔名 gupiao-huobi-settings-日期.json；匯入會覆蓋目前設定。
            </p>
          </Section>

          {notice ? (
            <p className="border-t border-line px-5 py-3 text-label text-accent">
              {notice}
            </p>
          ) : null}
          {error ? (
            <p className="border-t border-line px-5 py-3 text-label text-up">{error}</p>
          ) : null}
        </div>

        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-line px-5 py-3">
          <span className="mono text-label text-fg-3">
            設定版本 {DEFAULT_SETTINGS.version}
          </span>
          <Button onClick={onClose}>完成</Button>
        </footer>
      </div>
    </div>
  );
}
