import { useEffect, useMemo, useState } from "react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";
import type { WorldNewsItem, WorldNewsPayload } from "../../types";
import { ItemInsightDialog, type InsightItem } from "./ItemInsightDialog";

type Props = {
  refreshKey?: number;
};

/** 13 個類別的中文標籤。後端只給英文 key。 */
const CATEGORY_LABELS: Record<string, string> = {
  finance: "金融",
  world: "國際",
  cn: "中國",
  ai_tech: "AI 科技",
  science: "科學",
  health: "健康",
  crypto: "加密",
  dev_sec: "開發安全",
  startup: "新創",
  ev_auto: "電動車",
  gadgets: "硬體",
  gaming: "遊戲",
  sports: "運動",
};

/**
 * 便利貼的紙色。依類別固定，讓同一類的新聞看起來是同一疊。
 * 都是便利貼會有的螢光色系，饱和度壓低避免在深色介面裡刺眼。
 */
const PAPER_COLORS: Record<string, { bg: string; ink: string; tape: string }> = {
  finance: { bg: "#fdf0a8", ink: "#4a3f10", tape: "rgba(255,255,255,.5)" },
  world: { bg: "#f7c8c8", ink: "#5a2222", tape: "rgba(255,255,255,.5)" },
  cn: { bg: "#f5d5a0", ink: "#5c3d10", tape: "rgba(255,255,255,.5)" },
  ai_tech: { bg: "#bfe3f5", ink: "#12384d", tape: "rgba(255,255,255,.5)" },
  science: { bg: "#d3e8c8", ink: "#2b4520", tape: "rgba(255,255,255,.5)" },
  health: { bg: "#cfeee2", ink: "#1c4438", tape: "rgba(255,255,255,.5)" },
  crypto: { bg: "#e5d5f5", ink: "#3b2455", tape: "rgba(255,255,255,.5)" },
  dev_sec: { bg: "#c9d6e8", ink: "#22344d", tape: "rgba(255,255,255,.5)" },
  startup: { bg: "#ffe0b8", ink: "#5c3a10", tape: "rgba(255,255,255,.5)" },
  ev_auto: { bg: "#c8eae8", ink: "#14403d", tape: "rgba(255,255,255,.5)" },
  gadgets: { bg: "#dcdce8", ink: "#33334d", tape: "rgba(255,255,255,.5)" },
  gaming: { bg: "#f2c9e0", ink: "#552040", tape: "rgba(255,255,255,.5)" },
  sports: { bg: "#dbe8b8", ink: "#3d4a18", tape: "rgba(255,255,255,.5)" },
};

const FALLBACK_PAPER = { bg: "#f0e6c8", ink: "#4a4028", tape: "rgba(255,255,255,.5)" };

/** 每張紙的傾斜角固定但不為零，用 id 雜湊確保重渲染不會跳位。 */
function tilt(id: string): number {
  let sum = 0;
  for (let i = 0; i < id.length; i += 1) sum += id.charCodeAt(i);
  return ((sum % 7) - 3) * 0.6;
}

function relativeTime(ms?: number | null): string {
  if (!ms) return "";
  const diff = Date.now() - ms;
  const hours = Math.round(diff / 3_600_000);
  if (hours < 1) return "剛剛";
  if (hours < 24) return `${hours} 小時前`;
  return `${Math.round(hours / 24)} 天前`;
}

function StickyNote({
  item,
  onOpen,
}: {
  item: WorldNewsItem;
  onOpen: (item: WorldNewsItem) => void;
}) {
  const paper = PAPER_COLORS[item.category] ?? FALLBACK_PAPER;
  const showOriginal = Boolean(item.title_zh && item.title_zh !== item.title);

  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      title="在站內檢視摘要與 AI 觀點"
      className="group relative block min-h-[168px] w-full p-4 pt-5 text-left transition-transform hover:z-10 hover:-translate-y-1 hover:rotate-0"
      style={{
        background: paper.bg,
        color: paper.ink,
        transform: `rotate(${tilt(item.id)}deg)`,
        boxShadow: "0 6px 14px rgba(0,0,0,.35)",
      }}
    >
      {/* 上方的膠帶 */}
      <span
        aria-hidden
        className="absolute left-1/2 top-0 h-3 w-10 -translate-x-1/2 -translate-y-1/2 rotate-2"
        style={{ background: paper.tape, boxShadow: "0 1px 2px rgba(0,0,0,.12)" }}
      />

      <div className="mb-2 flex items-center justify-between gap-2 text-[10px] uppercase tracking-wide opacity-70">
        <span className="inline-flex items-center gap-1.5">
          {CATEGORY_LABELS[item.category] ?? item.category}
          {item.cluster_size && item.cluster_size > 1 ? (
            <span
              className="rounded-key px-1 py-0.5 font-semibold"
              style={{ background: "rgba(0,0,0,.12)" }}
              title={
                (item.also_sources ?? []).length
                  ? "另有 " + (item.also_sources ?? []).join("、") + " 報導同一事件"
                  : "多家來源報導同一事件"
              }
            >
              {item.cluster_size} 家
            </span>
          ) : null}
        </span>
        <span className="mono">{relativeTime(item.published_at)}</span>
      </div>

      <div className="line-clamp-4 text-[15px] font-semibold leading-snug">
        {item.title_zh || item.title}
      </div>

      {/* 譯文之外也留原文，方便核對人名與數字 */}
      {showOriginal ? (
        <div className="mono mt-2 line-clamp-3 text-[11px] leading-snug opacity-65">
          {item.title}
        </div>
      ) : null}

      <div className="mono absolute bottom-3 left-4 right-4 flex items-center justify-between gap-2 text-[10px] opacity-55">
        <span className="truncate">{item.source}</span>
        <span className="shrink-0">站內看觀點</span>
      </div>
    </button>
  );
}

/**
 * 國外／美國新聞便條紙。
 *
 * 來源是 signal-brief 的 120 個 feed，後端已按類別均衡過（單來源上限 8
 * 則），所以不用在前端再做去重。翻譯軌由後端決定（gemini／gtx／argos）。
 */
export function StickyNotesPanel({ refreshKey = 0 }: Props) {
  const [payload, setPayload] = useState<WorldNewsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState("");
  const [detail, setDetail] = useState<WorldNewsItem | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .worldNews(category, 60)
      .then((data) => {
        if (!alive) return;
        setPayload(data);
        setError(null);
      })
      .catch((err) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [category, refreshKey]);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of payload?.categories ?? []) map.set(row.category, row.count);
    return map;
  }, [payload]);

  const chips = [
    { key: "", label: "全部" },
    ...(payload?.available_categories ?? []).map((row) => ({
      key: row.category,
      label: CATEGORY_LABELS[row.category] ?? row.category,
    })),
  ];

  const detailLabel = detail ? CATEGORY_LABELS[detail.category] ?? detail.category : "";
  const insightItem: InsightItem | null = detail
    ? {
        id: "world:" + detail.id,
        title: detail.title_zh || detail.title,
        originalTitle:
          detail.title_zh && detail.title_zh !== detail.title ? detail.title : null,
        summary: detail.summary,
        source: detail.source,
        time: detail.published_at,
        link: detail.link,
        meta: [
          "類別：" + detailLabel,
          ...(detail.cluster_size && detail.cluster_size > 1
            ? [
                "同事件 " +
                  detail.cluster_size +
                  " 家來源" +
                  ((detail.also_sources ?? []).length
                    ? "（另含 " + (detail.also_sources ?? []).join("、") + "）"
                    : ""),
              ]
            : []),
        ],
        contextTab: "world",
        bookmark: {
          kind: "world",
          market: detail.category,
          meta: ["類別：" + detailLabel],
        },
        supplemental: ["類別：" + detailLabel],
      }
    : null;

  return (
    <>
    <Card className="rise" data-tour="world-notes">
      <CardHeader className="flex-wrap gap-3">
        <div className="flex min-w-0 flex-col">
          <CardTitle>世界新聞便條紙</CardTitle>
          <CardDescription className="mono">
            {error
              ? `載入失敗：${error}`
              : payload
                ? `${payload.count} 則・120 個來源・翻譯引擎 ${payload.engine}`
                : "載入中…"}
          </CardDescription>
        </div>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap gap-1.5">
          {chips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              onClick={() => setCategory(chip.key)}
              className={cn(
                "t-fast rounded-full border px-2.5 py-1 text-xs",
                category === chip.key
                  ? "border-accent bg-accent/15 text-fg"
                  : "border-line text-secondary hover:text-fg",
              )}
            >
              {chip.label}
              {chip.key ? (
                <span className="mono ml-1 opacity-55">{counts.get(chip.key) ?? 0}</span>
              ) : null}
            </button>
          ))}
        </div>

        {error ? (
          <p className="text-sm text-danger">{error}</p>
        ) : (payload?.items.length ?? 0) === 0 ? (
          <p className="text-sm text-secondary">
            沒有資料。後端排程每 15 分鐘抓一次，開機後需要一點時間。
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {(payload?.items ?? []).map((item) => (
              <StickyNote key={item.id} item={item} onOpen={setDetail} />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
    <ItemInsightDialog item={insightItem} onClose={() => setDetail(null)} />
    </>
  );
}