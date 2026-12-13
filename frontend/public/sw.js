/*
 * 股鰾貨幣 Pages 版 service worker。
 *
 * 快取策略刻意保守：
 * - 行情快照（/data/*.json）**完全不進快取**：network-only。
 *   離線時抓不到就由介面顯示「離線／資料時間」，不會拿舊資料冒充即時。
 * - App shell 與 hashed 靜態資源才進快取（內容雜湊安全）。
 * - 跨網域請求（Google Fonts）不攔截。
 */
const SHELL_CACHE = "gupiao-shell-v1";
const ASSET_CACHE = "gupiao-assets-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(["./", "./index.html", "./manifest.webmanifest"]))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== SHELL_CACHE && key !== ASSET_CACHE)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // 行情快照與本機 API 一律不進快取
  if (url.pathname.includes("/data/") || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put("./", copy)).catch(() => undefined);
          return response;
        })
        .catch(() =>
          caches
            .match("./", { ignoreSearch: true })
            .then((cached) => cached)
            .then(
              (cached) =>
                cached ??
                new Response("離線：沒有可用的離線頁面", {
                  status: 503,
                  headers: { "Content-Type": "text/plain; charset=utf-8" },
                }),
            ),
        ),
    );
    return;
  }

  // hashed 靜態資源：stale-while-revalidate
  event.respondWith(
    caches.open(ASSET_CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      const network = fetch(request)
        .then((response) => {
          if (response.ok) cache.put(request, response.clone());
          return response;
        })
        .catch(() => null);
      if (cached) {
        network.catch(() => undefined);
        return cached;
      }
      const result = await network;
      return result ?? new Response("", { status: 504, statusText: "offline" });
    }),
  );
});
