import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/* 純本機：後端固定在 127.0.0.1:8000，dev／preview 都用 proxy 轉發 /api */
const API_TARGET = "http://127.0.0.1:8000";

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
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy,
  },
  preview: {
    host: "127.0.0.1",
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
