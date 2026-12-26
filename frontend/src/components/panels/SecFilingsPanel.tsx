import { useEffect, useMemo, useState } from "react";
import { ExternalLinkIcon, ReloadIcon } from "@radix-ui/react-icons";

import { Badge } from "../ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";
import type { SecFilingItem, SecFilingsPayload } from "../../types";

type Props = {
  refreshKey?: number;
};

function formTone(form: string): "accent" | "outline" {
  return /^(10-K|10-Q|8-K|6-K|20-F|40-F)/.test(form.toUpperCase()) ? "accent" : "outline";
}

function FilingLink({
  item,
  compact = false,
}: {
  item: SecFilingItem;
  compact?: boolean;
}) {
  return (
    <a
      href={item.link}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "t-fast inline-flex items-center gap-1 text-accent hover:underline",
        compact ? "text-label" : "mono text-label",
      )}
      title={item.company ?? item.symbol}
    >
      {compact ? "查看申報" : "SEC 原文"}
      <ExternalLinkIcon aria-hidden className="size-3" />
    </a>
  );
}

export function SecFilingsPanel({ refreshKey = 0 }: Props) {
  const [payload, setPayload] = useState<SecFilingsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [symbol, setSymbol] = useState("");
  const [form, setForm] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .secFilings("", "", 200)
      .then((data) => {
        if (!alive) return;
        setPayload(data);
        setError(null);
      })
      .catch((err) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [refreshKey, reload]);

  const items = useMemo(() => {
    const rows = payload?.items ?? [];
    return rows.filter(
      (row) =>
        (!symbol || row.symbol === symbol) && (!form || row.form === form),
    );
  }, [payload, symbol, form]);

  const symbols = payload?.symbols ?? [];
  const forms = payload?.forms ?? [];
  const updatedAt = payload?.updated_at
    ? new Date(payload.updated_at).toLocaleString("zh-TW", { hour12: false })
    : "尚未更新";

  return (
    <Card className="rise" data-tour="macro-filings">
      <CardHeader className="flex-wrap gap-3">
        <div className="flex min-w-0 flex-col">
          <CardTitle>美股 SEC 申報（EDGAR）</CardTitle>
          <CardDescription className="mono">
            {error
              ? "載入失敗"
              : loading && !payload
                ? "載入中…"
                : `${items.length} 筆顯示／共 ${payload?.total ?? 0} 筆・更新 ${updatedAt}`}
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-label text-fg-3">
            標的
            <select
              value={symbol}
              onChange={(event) => setSymbol(event.target.value)}
              className="rounded-control border border-line bg-ink-900 px-2 py-1 text-label text-fg"
              aria-label="篩選美股代號"
            >
              <option value="">全部</option>
              {symbols.map((row) => (
                <option key={row.symbol} value={row.symbol}>
                  {row.symbol}（{row.count}）
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-label text-fg-3">
            表單
            <select
              value={form}
              onChange={(event) => setForm(event.target.value)}
              className="rounded-control border border-line bg-ink-900 px-2 py-1 text-label text-fg"
              aria-label="篩選申報表單"
            >
              <option value="">全部</option>
              {forms.map((row) => (
                <option key={row.form} value={row.form}>
                  {row.form}（{row.count}）
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => setReload((value) => value + 1)}
            className="t-fast inline-flex items-center gap-1 rounded-control border border-line px-2 py-1 text-label text-fg-3 hover:border-line-strong hover:text-fg-2"
            aria-label="重新整理 SEC 申報"
          >
            <ReloadIcon aria-hidden className="size-3" />
            重抓
          </button>
        </div>
      </CardHeader>

      <CardContent className="flex flex-col gap-3">
        {error ? (
          <p className="text-label text-fg-3">
            {error}
            <span className="block pt-1">
              靜態版需先執行 snapshot 產生 sec-filings.json；本機版請確認後端排程已啟動。
            </span>
          </p>
        ) : items.length === 0 ? (
          <p className="text-label text-fg-3">
            {loading ? "載入中…" : "目前沒有符合條件的 SEC 申報資料。"}
          </p>
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[640px] border-collapse text-label">
                <thead>
                  <tr className="border-b border-line text-left text-fg-3">
                    <th className="py-2 pr-3 font-medium">日期</th>
                    <th className="py-2 pr-3 font-medium">標的</th>
                    <th className="py-2 pr-3 font-medium">表單</th>
                    <th className="py-2 pr-3 font-medium">說明</th>
                    <th className="py-2 font-medium">連結</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.accession} className="border-b border-line/60 last:border-b-0">
                      <td className="mono whitespace-nowrap py-2 pr-3 text-fg-2">
                        {item.filing_date || "—"}
                        {item.report_date ? (
                          <span className="block text-fg-3">報告期 {item.report_date}</span>
                        ) : null}
                      </td>
                      <td className="py-2 pr-3">
                        <span className="mono font-semibold text-fg">{item.symbol}</span>
                        <span className="block max-w-[220px] truncate text-fg-3" title={item.company ?? ""}>
                          {item.company ?? "—"}
                        </span>
                      </td>
                      <td className="py-2 pr-3">
                        <Badge variant={formTone(item.form)}>{item.form}</Badge>
                      </td>
                      <td className="max-w-[320px] py-2 pr-3 text-fg-2">
                        <span className="line-clamp-2" title={item.description ?? ""}>
                          {item.description || "—"}
                        </span>
                      </td>
                      <td className="whitespace-nowrap py-2">
                        <FilingLink item={item} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <ul className="flex flex-col gap-2 md:hidden">
              {items.map((item) => (
                <li
                  key={item.accession}
                  className="flex flex-col gap-1 rounded-control border border-line bg-ink-900 p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <span className="mono font-semibold text-fg">{item.symbol}</span>
                      <Badge variant={formTone(item.form)}>{item.form}</Badge>
                    </span>
                    <span className="mono text-label text-fg-3">{item.filing_date || "—"}</span>
                  </div>
                  <span className="line-clamp-2 text-label text-fg-2">
                    {item.description || item.company || "—"}
                  </span>
                  <div className="mt-1 flex items-center justify-between gap-2 text-label text-fg-3">
                    <span className="truncate">{item.company ?? ""}</span>
                    <FilingLink item={item} compact />
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}

        <p className="text-label leading-relaxed text-fg-3">
          {payload?.note ??
            "只收錄重要表單並存中繼資料與官方連結，不下載申報全文。"}
        </p>
      </CardContent>
    </Card>
  );
}
