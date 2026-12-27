import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "./index.css";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";

const container = document.getElementById("app");

if (!container) {
  throw new Error("找不到 #app 容器");
}

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

/*
 * Service worker 在「正式建置」才註冊（Pages 靜態版與本機後端版都一樣）：
 * - 開發模式（vite dev）不註冊，避免 HMR 被快取干擾。
 * - sw.js 本身對 /api/ 與 /data/ 一律 network-only，行情不會被舊快取冒充。
 * - 可安裝性（Chrome／Edge）需要一個有 fetch handler 的 service worker；
 *   只在靜態版註冊會讓本機版少掉這個條件。
 */
const canRegisterServiceWorker =
  import.meta.env.PROD && "serviceWorker" in navigator;

if (canRegisterServiceWorker) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {
      /* 註冊失敗不影響功能；只是沒有離線殼 */
    });
  });
}
