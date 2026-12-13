/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 後端 API base；留空表示同源（dev 由 Vite proxy 轉發到 127.0.0.1:8000） */
  readonly VITE_API_BASE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
