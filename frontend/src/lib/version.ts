/**
 * 版本更新檢查：比對 GitHub Releases 的最新版本與目前版本。
 *
 * 三種狀態要分清楚：
 * - 有新版（outdated）：顯示新版本與下載連結。
 * - 已是最新（up-to-date）：顯示目前版本。
 * - 查詢失敗（failed）：**只說查不到**，不顯示任何「已是最新」之類的錯誤結論。
 *
 * 2026-12-13 追加（使用者要求）：
 * GitHub 未登入的 API 有速率限制，連續重新檢查就會拿到 403。所以這裡加了
 * - 成功結果快取（含檢查時間），有效期內直接回傳，不再打 API；
 * - 短時間內重複檢查（含手動按「重新檢查」）有節流，時間內直接回上一輪結果；
 * - 查詢失敗時若有上次成功的結果，回傳上次結果＋檢查時間＋「目前無法連到 GitHub」，
 *   不是只丟一句 HTTP 403。
 * 版本號一律來自 GitHub 回應或快取，這裡不寫死任何版本。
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
  /** 這個結果是哪時檢查出來的（毫秒）；null＝沒有可用的檢查時間 */
  checkedAt?: number | null;
  /** true＝顯示的是上次成功的結果，這次查不到 GitHub */
  stale?: boolean;
  /** true＝這次沒有打 API（用快取或節流） */
  fromCache?: boolean;
}

/** 成功結果的有效期：6 小時內不再打 GitHub */
export const VERSION_FRESH_MS = 6 * 60 * 60 * 1000;
/** 兩次實際查詢之間的最小間隔：60 秒（含手動重新檢查） */
export const VERSION_MIN_INTERVAL_MS = 60 * 1000;

const CACHE_KEY = "gupiao-huobi:version:v1";

type VersionCache = {
  /** 上次成功的結果 */
  result: VersionResult | null;
  /** 上次成功的檢查時間 */
  checkedAt: number | null;
  /** 上次真的打 API 的時間（不論成敗） */
  attemptedAt: number | null;
};

const EMPTY_CACHE: VersionCache = { result: null, checkedAt: null, attemptedAt: null };

function readCache(): VersionCache {
  if (typeof window === "undefined") return EMPTY_CACHE;
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (!raw) return EMPTY_CACHE;
    const parsed = JSON.parse(raw) as Partial<VersionCache>;
    const result = parsed.result ?? null;
    return {
      result:
        result && (result.state === "up-to-date" || result.state === "outdated")
          ? {
              state: result.state,
              latest: typeof result.latest === "string" ? result.latest : null,
              url: typeof result.url === "string" ? result.url : null,
              publishedAt: typeof result.publishedAt === "string" ? result.publishedAt : null,
              message: typeof result.message === "string" ? result.message : null,
            }
          : null,
      checkedAt: typeof parsed.checkedAt === "number" ? parsed.checkedAt : null,
      attemptedAt: typeof parsed.attemptedAt === "number" ? parsed.attemptedAt : null,
    };
  } catch {
    return EMPTY_CACHE;
  }
}

function writeCache(cache: VersionCache): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* localStorage 不可用時只是少了快取，不影響功能 */
  }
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

export interface CheckOptions {
  signal?: AbortSignal;
  /** true＝忽略快取與節流，真的打一次 API（目前只有測試會用） */
  force?: boolean;
  /** 現在時間（測試用） */
  now?: number;
}

/**
 * 查詢 GitHub Releases 最新版本。
 *
 * 回傳一律是 VersionResult；狀態語意：
 * - up-to-date／outdated：有結果（可能來自快取，fromCache=true）
 * - stale=true：顯示的是上次成功的結果，但這次連不上 GitHub
 * - failed：完全沒有可用結果（從沒成功過）
 */
export async function checkLatestRelease(options: CheckOptions = {}): Promise<VersionResult> {
  const now = options.now ?? Date.now();
  const cache = readCache();

  const cachedResult: VersionResult | null =
    cache.result && cache.checkedAt !== null
      ? { ...cache.result, checkedAt: cache.checkedAt, stale: false, fromCache: true }
      : null;

  if (!options.force && cachedResult && now - (cache.checkedAt ?? 0) < VERSION_FRESH_MS) {
    return cachedResult;
  }

  const sinceAttempt = cache.attemptedAt === null ? Number.POSITIVE_INFINITY : now - cache.attemptedAt;
  if (!options.force && sinceAttempt < VERSION_MIN_INTERVAL_MS) {
    const waitSeconds = Math.max(1, Math.ceil((VERSION_MIN_INTERVAL_MS - sinceAttempt) / 1000));
    if (cachedResult) {
      return {
        ...cachedResult,
        stale: true,
        message: "剛剛檢查過（" + waitSeconds + " 秒後可再檢查），先顯示上次成功檢查的結果",
      };
    }
    return {
      state: "failed",
      latest: null,
      url: null,
      publishedAt: null,
      checkedAt: cache.attemptedAt,
      stale: false,
      fromCache: true,
      message: "剛剛檢查過但沒有成功，請 " + waitSeconds + " 秒後再試",
    };
  }

  writeCache({ ...cache, attemptedAt: now });

  try {
    const response = await fetch(LATEST_RELEASE_API, {
      headers: { Accept: "application/vnd.github+json" },
      cache: "no-store",
      signal: options.signal,
    });
    if (!response.ok) {
      return failure(
        "GitHub 回應 HTTP " + response.status,
        cache,
        cachedResult,
        now,
      );
    }
    const data = (await response.json()) as Record<string, unknown>;
    const tag = typeof data.tag_name === "string" ? data.tag_name : null;
    if (!tag) {
      return failure("GitHub 回應格式無法解析", cache, cachedResult, now);
    }
    const url = typeof data.html_url === "string" ? data.html_url : REPO_URL + "/releases";
    const publishedAt = typeof data.published_at === "string" ? data.published_at : null;
    const newer = compareVersions(tag, CURRENT_VERSION) > 0;
    const result: VersionResult = {
      state: newer ? "outdated" : "up-to-date",
      latest: tag,
      url,
      publishedAt,
      message: newer ? "有新的版本可用" : "已是最新版本",
      checkedAt: now,
      stale: false,
      fromCache: false,
    };
    writeCache({ result, checkedAt: now, attemptedAt: now });
    return result;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return failure("連線失敗：" + detail, cache, cachedResult, now);
  }
}

/**
 * 查詢失敗時的統一回傳：
 * 有上次成功結果就顯示它＋檢查時間並標記 stale，完全沒有就回 failed。
 */
function failure(
  detail: string,
  cache: VersionCache,
  cachedResult: VersionResult | null,
  now: number,
): VersionResult {
  if (cachedResult && cache.checkedAt !== null) {
    return {
      ...cachedResult,
      state: cachedResult.state,
      stale: true,
      fromCache: true,
      message: "目前無法連到 GitHub（" + detail + "），顯示上次成功檢查的結果",
    };
  }
  return {
    state: "failed",
    latest: null,
    url: null,
    publishedAt: null,
    checkedAt: cache.attemptedAt ?? now,
    stale: false,
    fromCache: false,
    message: "目前無法連到 GitHub，稍後再試（" + detail + "）",
  };
}
