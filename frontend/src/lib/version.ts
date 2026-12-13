/**
 * 版本更新檢查：比對 GitHub Releases 的最新版本與目前版本。
 *
 * 三種狀態要分清楚：
 * - 有新版（outdated）：顯示新版本與下載連結。
 * - 已是最新（up-to-date）：顯示目前版本。
 * - 查詢失敗（failed）：**只說查不到**，不顯示任何「已是最新」之類的錯誤結論。
 */
export const CURRENT_VERSION = import.meta.env.VITE_APP_VERSION ?? "v0.1.0";

export const REPO_OWNER = "e78-png";
export const REPO_NAME = "gupiao-huobi";
export const REPO_URL = "https://github.com/" + REPO_OWNER + "/" + REPO_NAME;
export const LATEST_RELEASE_API =
  import.meta.env.VITE_RELEASE_API ??
  "https://api.github.com/repos/" + REPO_OWNER + "/" + REPO_NAME + "/releases/latest";

export type VersionState = "checking" | "up-to-date" | "outdated" | "failed";

export interface VersionResult {
  state: VersionState;
  latest: string | null;
  url: string | null;
  publishedAt: string | null;
  message: string | null;
}

/** 把 "v0.2.1" 解析成 [0, 2, 1]；非數字段落視為 0。 */
function parseVersion(tag: string): number[] {
  return tag
    .replace(/^v/i, "")
    .split(/[._-]/)
    .map((part) => {
      const value = Number.parseInt(part, 10);
      return Number.isFinite(value) ? value : 0;
    });
}

/** 回傳 >0 表示 latest 比 current 新。 */
export function compareVersions(latest: string, current: string): number {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export async function checkLatestRelease(signal?: AbortSignal): Promise<VersionResult> {
  try {
    const response = await fetch(LATEST_RELEASE_API, {
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-store",
      signal,
    });
    if (!response.ok) {
      return {
        state: "failed",
        latest: null,
        url: null,
        publishedAt: null,
        message: "GitHub 回應 HTTP " + response.status + "（查不到最新版本）",
      };
    }
    const data = (await response.json()) as Record<string, unknown>;
    const tag = typeof data.tag_name === "string" ? data.tag_name : null;
    if (!tag) {
      return {
        state: "failed",
        latest: null,
        url: null,
        publishedAt: null,
        message: "GitHub 回應格式無法解析（查不到最新版本）",
      };
    }
    const url = typeof data.html_url === "string" ? data.html_url : REPO_URL + "/releases";
    const publishedAt = typeof data.published_at === "string" ? data.published_at : null;
    const newer = compareVersions(tag, CURRENT_VERSION) > 0;
    return {
      state: newer ? "outdated" : "up-to-date",
      latest: tag,
      url,
      publishedAt,
      message: newer ? "有新的版本可用" : "已是最新版本",
    };
  } catch (error) {
    return {
      state: "failed",
      latest: null,
      url: null,
      publishedAt: null,
      message: "查詢 GitHub Releases 失敗：" + String(error),
    };
  }
}
