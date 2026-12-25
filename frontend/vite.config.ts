import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/* dev／preview 用 proxy 轉發 /api；預設連本機 8000，可用環境變數覆寫。 */
const API_TARGET = process.env.VITE_API_PROXY_TARGET || "http://127.0.0.1:8000";
const DEV_HOST = process.env.VITE_DEV_HOST || "127.0.0.1";

const proxy = {
  "/api": {
    target: API_TARGET,
    changeOrigin: true,
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Pages 版部署在 GitHub Pages 的子路徑 → 用相對 base；本機版維持根路徑。
  base: process.env.VITE_BASE ?? "/",
  server: {
    host: DEV_HOST,
    port: 5173,
    strictPort: true,
    proxy,
  },
  preview: {
    host: DEV_HOST,
    port: 4173,
    strictPort: true,
    proxy,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ["react", "react-dom"],
          echarts: ["echarts/core", "echarts/charts", "echarts/components", "echarts/renderers"],
          charts: ["lightweight-charts"],
        },
      },
    },
  },
});
