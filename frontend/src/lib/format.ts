export type Tone = "up" | "down" | "flat";

/** 精度規則單一：>=1 兩位小數，<1 四位小數 */
export function digitsOf(value: number | null | undefined): number {
  if (value === null || value === undefined || Number.isNaN(value)) return 2;
  return Math.abs(value) >= 1 ? 2 : 4;
}

export function num(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return Number(value).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/** 負數用排版負號「−」，正數帶「+」 */
export function signed(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const text = num(Math.abs(value), digits);
  if (value > 0) return "+" + text;
  if (value < 0) return "−" + text;
  return text;
}

export function tone(value: number | null | undefined): Tone {
  if (value === null || value === undefined || Number.isNaN(value)) return "flat";
  if (value > 0) return "up";
  if (value < 0) return "down";
  return "flat";
}

export function toneClass(value: number | null | undefined): string {
  const t = tone(value);
  if (t === "up") return "text-up";
  if (t === "down") return "text-down";
  return "text-fg-3";
}

export function formatClock(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return p(date.getHours()) + ":" + p(date.getMinutes()) + ":" + p(date.getSeconds());
}

/** ISO 或毫秒時間戳 → "2026-12-13 09:12" */
export function formatDateTime(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const date = typeof value === "number" ? new Date(value) : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    date.getFullYear() +
    "-" +
    p(date.getMonth() + 1) +
    "-" +
    p(date.getDate()) +
    " " +
    p(date.getHours()) +
    ":" +
    p(date.getMinutes())
  );
}

export function formatVolume(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  if (value >= 1_000_000_000) return (value / 1_000_000_000).toFixed(2) + "B";
  if (value >= 1_000_000) return (value / 1_000_000).toFixed(2) + "M";
  if (value >= 1_000) return (value / 1_000).toFixed(2) + "K";
  return num(value, 0);
}
