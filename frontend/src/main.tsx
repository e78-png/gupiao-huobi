import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "./index.css";
import { App } from "./App";
import { STATIC_MODE } from "./lib/static";

const container = document.getElementById("app");

if (!container) {
  throw new Error("找不到 #app 容器");
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

/*
 * Service worker 只在 Pages 靜態版註冊：
 * 本機後端版不需要離線快取，而且行情資料一律即時抓，不該被快取攔截。
 */
if (STATIC_MODE && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {
      /* 註冊失敗不影響功能；只是沒有離線殼 */
    });
  });
}
