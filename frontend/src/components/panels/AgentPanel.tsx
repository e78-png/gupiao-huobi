import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  ChatBubbleIcon,
  CheckCircledIcon,
  ExclamationTriangleIcon,
  GearIcon,
  MinusIcon,
  PaperPlaneIcon,
  ReloadIcon,
} from "@radix-ui/react-icons";

import { api } from "../../lib/api";
import { cn } from "../../lib/utils";
import type {
  AgentChatResponse,
  AgentConfigUpdate,
  AgentConfigView,
  AgentPreset,
  AgentSource,
  AgentTestResult,
  AgentToolTrace,
} from "../../types";
import { Badge } from "../ui/badge";

type Props = {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  context?: { symbol?: string; market?: string; tab?: string };
};

type AssistantMeta = {
  engine: "llm" | "builtin";
  label: string;
  provider?: string | null;
  model?: string | null;
  sources: AgentSource[];
  toolCalls: AgentToolTrace[];
  notice?: string | null;
};

type ChatMessage =
  | { id: string; role: "user"; content: string }
  | { id: string; role: "assistant"; content: string; meta: AssistantMeta };

const INPUT_CLASS =
  "t-fast w-full min-w-0 rounded-control border border-line-strong bg-ink-800 px-2.5 py-2 text-label text-fg placeholder:text-fg-3 focus:border-accent/60 focus:outline-none";

const SUGGESTIONS = [
  "台積電現在價格多少？",
  "均線交叉策略怎麼看？",
  "為什麼美股不是即時資料？",
  "資產配置再平衡現在需要調整嗎？",
  "今天台股有什麼重要新聞？",
  "回測績效要怎麼解讀？",
];

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function newId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function isAutoProviderId(provider: string | undefined): boolean {
  return provider === "auto" || provider === "free" || provider === "local";
}

function InlineFormat({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return (
    <>
      {parts.map((part, index) => {
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
          return (
            <strong key={index} className="font-bold text-fg">
              {part.slice(2, -2)}
            </strong>
          );
        }
        if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
          return (
            <code
              key={index}
              className="mono rounded-key bg-ink-900 px-1 py-0.5 text-accent"
            >
              {part.slice(1, -1)}
            </code>
          );
        }
        return <span key={index}>{part}</span>;
      })}
    </>
  );
}

/** 輕量 Markdown 渲染（只支援模型實際會用到的標題、清單、粗體與行內程式碼）。 */
export function MarkdownLite({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let codeLines: string[] | null = null;

  const flushCode = (key: string) => {
    if (!codeLines) return;
    blocks.push(
      <pre
        key={key}
        className="mono scroll-area mt-1 overflow-x-auto whitespace-pre-wrap break-words rounded-control border border-line bg-ink-900 px-2.5 py-2 text-label leading-relaxed text-fg-2"
      >
        {codeLines.join("\n")}
      </pre>,
    );
    codeLines = null;
  };

  lines.forEach((rawLine, index) => {
    const line = rawLine.replace(/\s+$/, "");
    if (line.trim().startsWith("```")) {
      if (codeLines === null) {
        codeLines = [];
      } else {
        flushCode(`code-${index}`);
      }
      return;
    }
    if (codeLines !== null) {
      codeLines.push(rawLine);
      return;
    }
    if (!line.trim()) return;
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    if (heading) {
      blocks.push(
        <p key={`h-${index}`} className="mt-1.5 text-label font-bold text-fg first:mt-0">
          <InlineFormat text={heading[1]} />
        </p>,
      );
      return;
    }
    const bullet = line.match(/^\s*[-*・•]\s+(.*)$/);
    if (bullet) {
      blocks.push(
        <div key={`b-${index}`} className="flex gap-2 pl-0.5">
          <span aria-hidden className="mt-[7px] size-1 shrink-0 rounded-full bg-accent/70" />
          <span className="min-w-0 flex-1">
            <InlineFormat text={bullet[1]} />
          </span>
        </div>,
      );
      return;
    }
    const numbered = line.match(/^\s*(\d+)[.)、]\s+(.*)$/);
    if (numbered) {
      blocks.push(
        <div key={`n-${index}`} className="flex gap-2">
          <span className="mono mt-px shrink-0 text-accent">{numbered[1]}.</span>
          <span className="min-w-0 flex-1">
            <InlineFormat text={numbered[2]} />
          </span>
        </div>,
      );
      return;
    }
    blocks.push(
      <p key={`p-${index}`} className="leading-relaxed">
        <InlineFormat text={line} />
      </p>,
    );
  });
  if (codeLines !== null) flushCode("code-end");

  return <div className="flex flex-col gap-1.5 text-body text-fg-2">{blocks}</div>;
}

function SourceChips({ sources }: { sources: AgentSource[] }) {
  if (!sources.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {sources.map((source) => (
        <Badge key={source.label} variant="outline">
          {source.label}
        </Badge>
      ))}
    </div>
  );
}

function ToolTrace({ calls }: { calls: AgentToolTrace[] }) {
  if (!calls.length) return null;
  return (
    <details className="mt-2 rounded-control border border-line bg-ink-900/60 px-2.5 py-1.5 text-label text-fg-3">
      <summary className="t-fast cursor-pointer select-none hover:text-fg-2">
        工具查詢 {calls.length} 次
      </summary>
      <ul className="mt-1.5 flex flex-col gap-1">
        {calls.map((call, index) => {
          const args = call.args && Object.keys(call.args).length ? JSON.stringify(call.args) : "";
          return (
            <li key={`${call.name}-${index}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className={call.ok ? "text-accent" : "text-up"}>{call.ok ? "✓" : "✗"}</span>
              <span className="mono text-fg-2">{call.name}</span>
              {args ? <span className="mono break-all text-fg-3">{args}</span> : null}
              {!call.ok && call.summary ? <span className="text-up">{call.summary}</span> : null}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

export function AgentPanel({ open, onOpen, onClose, context }: Props) {
  const [config, setConfig] = useState<AgentConfigView | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  const [view, setView] = useState<"chat" | "settings">("chat");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [lastFailed, setLastFailed] = useState<string | null>(null);
  const [draft, setDraft] = useState<AgentConfigUpdate>({
    provider: "auto",
    base_url: "",
    model: "",
    api_key: "",
    clear_api_key: false,
  });
  const [saving, setSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AgentTestResult | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [modelsNotice, setModelsNotice] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const skipInitialFocusRef = useRef(open);

  const applyConfig = useCallback((cfg: AgentConfigView) => {
    setConfig(cfg);
    const preset = cfg.presets.find((item) => item.id === cfg.provider);
    const isAuto = isAutoProviderId(cfg.provider);
    setDraft({
      provider: cfg.provider,
      base_url: isAuto ? "" : cfg.base_url || preset?.base_url || "",
      model: isAuto ? "" : cfg.model || preset?.model || "",
      api_key: "",
      clear_api_key: false,
    });
  }, []);

  const loadConfig = useCallback(async () => {
    setLoadingConfig(true);
    setConfigError(null);
    try {
      const cfg = await api.agentConfig();
      applyConfig(cfg);
    } catch (error) {
      setConfigError(errorText(error));
    } finally {
      setLoadingConfig(false);
    }
  }, [applyConfig]);

  /* 每次展開視窗都重新檢查免費模型端點狀態（設定會保留） */
  useEffect(() => {
    if (!open) return;
    setView("chat");
    setSettingsError(null);
    setSaveNotice(null);
    setTestResult(null);
    void loadConfig();
  }, [open, loadConfig]);

  /* Esc：設定頁先返回對話，再按才收合視窗 */
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (view === "settings") {
        setView("chat");
      } else {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, view, onClose]);

  useEffect(() => {
    if (!open || view !== "chat") return;
    // 首次載入頁面時視窗已預設展開，不搶走鍵盤焦點；由使用者點擊或重新展開後才聚焦
    if (skipInitialFocusRef.current) {
      skipInitialFocusRef.current = false;
      return;
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 60);
    return () => window.clearTimeout(timer);
  }, [open, view]);

  useEffect(() => {
    if (!open || view !== "chat" || !listRef.current) return;
    listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [open, view, messages.length, sending]);

  const draftPayload = useCallback((): AgentConfigUpdate => {
    const provider = draft.provider || "auto";
    const isAuto = isAutoProviderId(provider);
    const payload: AgentConfigUpdate = {
      provider,
      base_url: isAuto ? "" : (draft.base_url ?? "").trim(),
      model: isAuto ? "" : (draft.model ?? "").trim(),
      api_key: (draft.api_key ?? "").trim() || undefined,
      clear_api_key: draft.clear_api_key || undefined,
    };
    return payload;
  }, [draft]);

  const send = useCallback(
    async (raw: string, options?: { retry?: boolean }) => {
      const text = raw.trim();
      if (!text || sending) return;
      setSendError(null);
      setLastFailed(null);
      const historySource = options?.retry ? messages.slice(0, -1) : messages;
      const history = historySource
        .map((item) => ({ role: item.role, content: item.content }))
        .slice(-8);
      if (!options?.retry) {
        setMessages((prev) => [...prev, { id: newId("u"), role: "user", content: text }]);
      }
      setInput("");
      if (inputRef.current) {
        inputRef.current.style.height = "auto";
      }
      setSending(true);
      try {
        const response: AgentChatResponse = await api.agentChat({
          message: text,
          history,
          context: context
            ? { symbol: context.symbol, market: context.market, tab: context.tab }
            : undefined,
        });
        setMessages((prev) => [
          ...prev,
          {
            id: newId("a"),
            role: "assistant",
            content: response.answer,
            meta: {
              engine: response.engine,
              label: response.label,
              provider: response.provider,
              model: response.model,
              sources: response.sources ?? [],
              toolCalls: response.tool_calls ?? [],
              notice: response.notice,
            },
          },
        ]);
      } catch (error) {
        setSendError(errorText(error));
        setLastFailed(text);
      } finally {
        setSending(false);
        window.setTimeout(() => inputRef.current?.focus(), 30);
      }
    },
    [messages, sending, context],
  );

  const selectProvider = (id: string) => {
    const preset = config?.presets.find((item) => item.id === id);
    setDraft({
      provider: id,
      base_url: preset?.base_url ?? "",
      model: preset?.model ?? "",
      api_key: "",
      clear_api_key: false,
    });
    setTestResult(null);
    setModels([]);
    setModelsNotice(null);
    setSettingsError(null);
    setSaveNotice(null);
  };

  const saveSettings = async () => {
    if (saving) return;
    setSaving(true);
    setSettingsError(null);
    setSaveNotice(null);
    try {
      const cfg = await api.saveAgentConfig(draftPayload());
      applyConfig(cfg);
      setTestResult(null);
      setSaveNotice("已儲存。下一步可「測試連線」確認模型可用。");
    } catch (error) {
      setSettingsError(errorText(error));
    } finally {
      setSaving(false);
    }
  };

  const testConnection = async () => {
    if (testing) return;
    setTesting(true);
    setTestResult(null);
    setSettingsError(null);
    try {
      const result = await api.testAgent(draftPayload());
      setTestResult(result);
    } catch (error) {
      setTestResult({ ok: false, error: errorText(error) });
    } finally {
      setTesting(false);
    }
  };

  const loadModels = async () => {
    if (loadingModels) return;
    setLoadingModels(true);
    setModelsNotice(null);
    try {
      const result = await api.agentModels(draftPayload());
      setModels(result.models ?? []);
      if (result.current && !(draft.model ?? "").trim()) {
        setDraft((prev) => ({ ...prev, model: result.current ?? "" }));
      }
      setModelsNotice(
        result.notice ??
          (result.models?.length ? `取得 ${result.models.length} 個模型。` : "服務沒有回傳模型清單。"),
      );
    } catch (error) {
      setModels([]);
      setModelsNotice(errorText(error));
    } finally {
      setLoadingModels(false);
    }
  };

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send(input);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={onOpen}
        aria-label="展開右下角 AI 諮詢視窗"
        title="展開 AI 諮詢 (C)"
        className="t-mid fixed bottom-3 right-3 z-50 flex items-center gap-2 rounded-full border border-accent/45 bg-ink-900/95 py-2 pl-2 pr-3.5 text-fg shadow-[0_10px_30px_rgba(0,0,0,0.45)] backdrop-blur hover:border-accent sm:bottom-4 sm:right-4"
      >
        <span
          aria-hidden
          className="mono flex size-7 shrink-0 items-center justify-center rounded-full border border-accent/35 bg-accent-soft text-label font-bold text-accent"
        >
          股
        </span>
        <ChatBubbleIcon aria-hidden className="text-accent" />
        <span className="text-label font-bold">AI 諮詢</span>
      </button>
    );
  }

  const activePreset: AgentPreset | undefined = config?.presets.find(
    (item) => item.id === draft.provider,
  );
  const isAutoProvider = isAutoProviderId(draft.provider);
  const isBrowserRuntime = config?.runtime === "browser";
  const hasSavedKeyForDraft = Boolean(config?.keys_saved?.includes(draft.provider));
  const resolved = config?.resolved;
  const engineIsLlm = resolved?.mode === "llm";
  const contextSymbol = context?.symbol?.trim();

  return (
    <div
      role="dialog"
      aria-label="股鰾 AI 諮詢"
      className="t-mid fixed bottom-3 right-3 z-50 flex h-[clamp(420px,70dvh,620px)] max-h-[calc(100dvh-24px)] w-[min(400px,calc(100vw-24px))] flex-col overflow-hidden rounded-panel border border-line-strong bg-ink-900 shadow-[0_18px_50px_rgba(0,0,0,0.55)] sm:bottom-4 sm:right-4"
    >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <span
              aria-hidden
              className="mono mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-control border border-accent/35 bg-accent-soft text-secondary font-bold text-accent"
            >
              股
            </span>
            <div className="min-w-0">
              <h2 className="text-secondary font-bold text-fg">
                {view === "settings" ? "模型設定" : "股鰾諮詢"}
              </h2>
              <p className="mt-0.5 text-label leading-snug text-fg-3">
                {view === "settings"
                  ? "預設自動使用免費雲端 API（免金鑰）；也可填入自己的 API Key"
                  : isBrowserRuntime
                    ? "根據專案知識與頁面快照回答，不下單"
                    : "根據專案內策略知識與資料回答，不下單"}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {view === "chat" ? (
              <button
                type="button"
                onClick={() => {
                  setView("settings");
                  setSettingsError(null);
                  setSaveNotice(null);
                }}
                title="模型設定"
                aria-label="模型設定"
                className="t-fast flex items-center gap-1.5 rounded-control border border-line-strong px-2 py-1 text-label text-fg-2 hover:border-accent/50 hover:text-fg"
              >
                <GearIcon aria-hidden />
                <span className="hidden sm:inline">模型</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setView("chat")}
                className="t-fast rounded-control border border-line-strong px-2 py-1 text-label text-fg-2 hover:border-accent/50 hover:text-fg"
              >
                返回對話
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="收合 AI 諮詢"
              title="收合視窗 (Esc)"
              className="t-fast rounded-control p-1.5 text-fg-3 hover:bg-ink-800 hover:text-fg"
            >
              <MinusIcon aria-hidden />
            </button>
          </div>
        </header>

        {/* 目前引擎狀態列 */}
        <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-ink-950/60 px-4 py-2">
          {loadingConfig && !config ? (
            <span className="text-label text-fg-3">正在檢查免費模型端點與設定…</span>
          ) : configError && !config ? (
            <span className="flex items-center gap-1.5 text-label text-up">
              <ExclamationTriangleIcon aria-hidden />
              無法讀取代理設定
            </span>
          ) : resolved ? (
            <>
              <span
                aria-hidden
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  engineIsLlm ? "bg-down" : "bg-accent",
                )}
              />
              <span className="min-w-0 truncate text-label text-fg-2">
                {engineIsLlm ? "模型模式" : "內建知識模式"}：
                <span className="font-bold text-fg"> {resolved.label}</span>
              </span>
              {resolved.mode === "llm" && resolved.model ? (
                <span className="mono shrink-0 text-label text-fg-3">{resolved.model}</span>
              ) : null}
              {config?.env.active ? <Badge variant="accent">環境變數覆寫</Badge> : null}
              {contextSymbol && view === "chat" ? (
                <Badge variant="outline">目前畫面：{contextSymbol}</Badge>
              ) : null}
            </>
          ) : null}
        </div>

        {view === "settings" ? (
          <div className="scroll-area min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
            {loadingConfig && !config ? (
              <p className="text-label text-fg-3">正在讀取設定…</p>
            ) : configError && !config ? (
              <div className="rounded-panel border border-up/35 bg-up/10 p-3">
                <p className="text-label leading-relaxed text-fg-2">{configError}</p>
                <button
                  type="button"
                  onClick={() => void loadConfig()}
                  className="t-fast mt-2 inline-flex items-center gap-1.5 rounded-control border border-line-strong px-2.5 py-1.5 text-label text-fg-2 hover:text-fg"
                >
                  <ReloadIcon aria-hidden /> 重試
                </button>
              </div>
            ) : config ? (
              <div className="flex flex-col gap-4">
                {config.env.active ? (
                  <div className="rounded-panel border border-accent/30 bg-accent-soft/60 p-3 text-label leading-relaxed text-fg-2">
                    目前有環境變數 <span className="mono">GUP_AGENT_*</span> 覆寫設定（
                    {config.env.base_url || config.env.provider || "已設定"}）。實際連線以環境變數為準；
                    移除環境變數後才會使用下方儲存的設定。
                  </div>
                ) : null}

                <section className="flex flex-col gap-2">
                  <div>
                    <h3 className="text-label font-bold text-fg">供應商</h3>
                    <p className="mt-0.5 text-label leading-relaxed text-fg-3">
                      {activePreset?.description}
                    </p>
                  </div>
                  <select
                    aria-label="模型供應商"
                    value={draft.provider}
                    onChange={(event) => selectProvider(event.target.value)}
                    className={INPUT_CLASS}
                  >
                    {(config.presets ?? []).map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label}
                      </option>
                    ))}
                  </select>
                </section>

                {isAutoProvider ? (
                  <section className="flex flex-col gap-2">
                    <h3 className="text-label font-bold text-fg">免費模型端點</h3>
                    <p className="text-label leading-relaxed text-fg-3">
                      {isBrowserRuntime
                        ? "靜態版由瀏覽器依序嘗試免金鑰公開端點（Kilo Auto Free → LLM7.io → OVHcloud 匿名），不需要下載或啟動本機節點；全部失敗改用內建知識模式。"
                        : draft.provider === "local"
                          ? "只探測本機免費節點：Qoder 自訂免費節點、OmniRoute（free-coding）、g4f（openrouter/free）、LM Studio、Ollama 與本機模型。"
                          : "先嘗試免金鑰公開端點（Kilo Auto Free → LLM7.io → OVHcloud 匿名），再嘗試本機 Qoder／OmniRoute／g4f／LM Studio／Ollama；任何裝置連網即可用，全部失敗改用內建知識模式。"}
                    </p>
                    {config.detected_free?.length ? (
                      <ul className="flex flex-col gap-1.5">
                        {config.detected_free.map((node) => (
                          <li
                            key={`${node.provider}-${node.base_url}-${node.model}`}
                            className="flex items-center justify-between gap-2 rounded-control border border-line bg-ink-800/70 px-2.5 py-2 text-label"
                          >
                            <span className="min-w-0">
                              <span className="block truncate text-fg-2">{node.label}</span>
                              <span className="mono block truncate text-fg-3">
                                {node.base_url} · {node.model}
                              </span>
                            </span>
                            <Badge variant={node.local ? "outline" : "accent"}>
                              {node.local ? "本機" : "免費雲端"}
                            </Badge>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="rounded-control border border-line bg-ink-800/60 px-2.5 py-2 text-label text-fg-3">
                        {isBrowserRuntime
                          ? "目前沒有可用的免費雲端端點；仍可用內建知識回答，或改選其他供應商並填入 API Key。"
                          : "目前沒有偵測到可用的免費模型端點；仍可用內建知識回答，或改選其他供應商並填入 API Key。"}
                      </p>
                    )}
                    {resolved?.note ? (
                      <p className="text-label leading-relaxed text-fg-3">{resolved.note}</p>
                    ) : null}
                  </section>
                ) : (
                  <>
                    <section className="flex flex-col gap-2">
                      <label className="flex flex-col gap-1">
                        <span className="text-label font-bold text-fg">API Base URL</span>
                        <input
                          type="url"
                          spellCheck={false}
                          value={draft.base_url ?? ""}
                          onChange={(event) =>
                            setDraft((prev) => ({ ...prev, base_url: event.target.value }))
                          }
                          placeholder={activePreset?.base_url || "https://example.com/v1"}
                          className={cn(INPUT_CLASS, "mono")}
                        />
                      </label>
                      <p className="text-label leading-snug text-fg-3">
                        需是 OpenAI 相容端點（提供 /chat/completions 與 /models）。
                      </p>
                    </section>

                    <section className="flex flex-col gap-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-label font-bold text-fg">模型</span>
                        <button
                          type="button"
                          onClick={() => void loadModels()}
                          disabled={loadingModels}
                          className="t-fast inline-flex items-center gap-1.5 rounded-control border border-line-strong px-2 py-1 text-label text-fg-2 hover:border-accent/50 hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <ReloadIcon aria-hidden className={loadingModels ? "animate-spin" : undefined} />
                          {loadingModels ? "查詢中…" : "載入可用模型"}
                        </button>
                      </div>
                      <input
                        list="agent-model-options"
                        spellCheck={false}
                        value={draft.model ?? ""}
                        onChange={(event) =>
                          setDraft((prev) => ({ ...prev, model: event.target.value }))
                        }
                        placeholder={
                          activePreset?.model || "留空時自動取得（本機或自訂端點可留空）"
                        }
                        className={cn(INPUT_CLASS, "mono")}
                      />
                      <datalist id="agent-model-options">
                        {models.map((model) => (
                          <option key={model} value={model} />
                        ))}
                      </datalist>
                      {modelsNotice ? (
                        <p className="text-label leading-snug text-fg-3">{modelsNotice}</p>
                      ) : null}
                    </section>

                    <section className="flex flex-col gap-2">
                      <label className="flex flex-col gap-1">
                        <span className="text-label font-bold text-fg">API Key</span>
                        <input
                          type="password"
                          autoComplete="off"
                          spellCheck={false}
                          value={draft.api_key ?? ""}
                          onChange={(event) =>
                            setDraft((prev) => ({
                              ...prev,
                              api_key: event.target.value,
                              clear_api_key: event.target.value ? false : prev.clear_api_key,
                            }))
                          }
                          placeholder={
                            draft.clear_api_key
                              ? "將清除已儲存金鑰"
                              : hasSavedKeyForDraft
                                ? "已儲存（留空維持不變；輸入可覆蓋）"
                                : "輸入 API Key（免費端點可留空）"
                          }
                          className={cn(INPUT_CLASS, "mono")}
                        />
                      </label>
                      <p className="text-label leading-snug text-fg-3">
                        {isBrowserRuntime
                          ? "靜態版金鑰只存在這個瀏覽器的 localStorage，僅送往所選端點，不會寫入專案檔或設定快照。免費端點不需填寫。"
                          : "金鑰只寫入本機 SQLite，不會回傳到瀏覽器、不包含在設定匯出，也不會出現在日誌。免費雲端／本機端點不需填寫。"}
                      </p>
                      {hasSavedKeyForDraft ? (
                        <label className="flex items-center gap-2 text-label text-fg-2">
                          <input
                            type="checkbox"
                            checked={Boolean(draft.clear_api_key)}
                            onChange={(event) =>
                              setDraft((prev) => ({
                                ...prev,
                                clear_api_key: event.target.checked,
                                api_key: event.target.checked ? "" : prev.api_key,
                              }))
                            }
                            className="accent-accent"
                          />
                          清除此供應商已儲存的金鑰
                        </label>
                      ) : null}
                    </section>
                  </>
                )}

                <section className="flex flex-col gap-2 border-t border-line pt-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void saveSettings()}
                      disabled={saving || testing}
                      className="t-fast inline-flex items-center gap-1.5 rounded-control border border-accent/50 bg-accent-soft px-3 py-1.5 text-label font-bold text-accent hover:border-accent disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {saving ? <ReloadIcon aria-hidden className="animate-spin" /> : <CheckCircledIcon aria-hidden />}
                      {saving ? "儲存中…" : "儲存設定"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void testConnection()}
                      disabled={testing || saving}
                      className="t-fast inline-flex items-center gap-1.5 rounded-control border border-line-strong px-3 py-1.5 text-label text-fg-2 hover:border-accent/50 hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {testing ? <ReloadIcon aria-hidden className="animate-spin" /> : null}
                      {testing ? "測試中…" : "測試連線"}
                    </button>
                    <span className="text-label text-fg-3">測試使用目前欄位，不需先儲存。</span>
                  </div>

                  {saveNotice ? (
                    <div className="flex items-start gap-2 rounded-control border border-accent/30 bg-accent-soft/50 px-2.5 py-2 text-label leading-relaxed text-fg-2">
                      <CheckCircledIcon aria-hidden className="mt-0.5 shrink-0 text-accent" />
                      <span>{saveNotice}</span>
                    </div>
                  ) : null}
                  {settingsError ? (
                    <div className="flex items-start gap-2 rounded-control border border-up/35 bg-up/10 px-2.5 py-2 text-label leading-relaxed text-fg-2">
                      <ExclamationTriangleIcon aria-hidden className="mt-0.5 shrink-0 text-up" />
                      <span>{settingsError}</span>
                    </div>
                  ) : null}
                  {testing ? (
                    <p className="text-label text-fg-3">
                      正在連線模型（免費端點可能需排隊，最多約 15–50 秒）…
                    </p>
                  ) : null}
                  {testResult ? (
                    testResult.ok ? (
                      <div className="rounded-control border border-down/35 bg-down/10 px-2.5 py-2 text-label leading-relaxed text-fg-2">
                        <p className="flex items-center gap-1.5 font-bold text-fg">
                          <CheckCircledIcon aria-hidden className="text-down" />
                          連線成功：{testResult.label || testResult.provider}
                        </p>
                        <p className="mono mt-1 break-all text-fg-3">
                          {testResult.model} · {testResult.base_url}
                          {testResult.latency_ms ? ` · ${testResult.latency_ms} ms` : ""}
                        </p>
                        {testResult.preview ? (
                          <p className="mt-1 text-fg-2">模型回覆：{testResult.preview}</p>
                        ) : null}
                      </div>
                    ) : (
                      <div className="rounded-control border border-up/35 bg-up/10 px-2.5 py-2 text-label leading-relaxed text-fg-2">
                        <p className="flex items-center gap-1.5 font-bold text-fg">
                          <ExclamationTriangleIcon aria-hidden className="text-up" />
                          連線失敗
                        </p>
                        <p className="mt-1 break-words">{testResult.error || "模型服務沒有回應。"}</p>
                      </div>
                    )
                  ) : null}
                </section>

                <section className="border-t border-line pt-3 text-label leading-relaxed text-fg-3">
                  <p className="font-bold text-fg-2">免費模型端點的由來</p>
                  <p className="mt-1">
                    自動模式先呼叫公開免金鑰端點：Kilo Auto Free（kilo-auto/free）、LLM7.io（gpt-oss:20b）、
                    OVHcloud AI Endpoints 匿名端點（gpt-oss-120b）。{isBrowserRuntime ? "靜態版由瀏覽器直接連線，受各端點限流與 CORS 政策影響。" : "後端會探測端點，限流或逾時時自動換下一個；本機版另外支援 Qoder／OmniRoute／g4f／LM Studio／Ollama 等本機節點。"}
                    全部失敗才退回內建知識模式，不會假裝已連上模型。
                  </p>
                  <p className="mt-1.5">
                    {isBrowserRuntime
                      ? "靜態版金鑰只存在這個瀏覽器的 localStorage，不會寫入專案檔；可改選「自訂 OpenAI 相容端點」填入自己的端點與 Key（該端點需允許 CORS）。"
                      : "若這台電腦的 Qoder 設定裡有 loopback 的 free 節點，代理會自動沿用其端點與金鑰，不會把金鑰顯示在畫面上。"}
                    其他使用者下載專案後，沒有本機節點也能直接使用免費雲端 APIs，或填自己的 API Key／選免費額度供應商。
                  </p>
                  {isBrowserRuntime ? (
                    <p className="mt-1.5">
                      靜態版可回答專案 FAQ、策略摘要與頁面快照的行情／訊號／新聞；需要完整即時查詢與工具時，請下載專案啟動本機後端版。
                    </p>
                  ) : (
                    <p className="mt-1.5">
                      想改用環境變數設定，可設 <span className="mono">GUP_AGENT_PROVIDER</span>、
                      <span className="mono"> GUP_AGENT_BASE_URL</span>、
                      <span className="mono"> GUP_AGENT_MODEL</span>、
                      <span className="mono"> GUP_AGENT_API_KEY</span>
                      （或各供應商的 DEEPSEEK_API_KEY／OPENAI_API_KEY／OPENROUTER_API_KEY 等）。
                    </p>
                  )}
                </section>
              </div>
            ) : null}
          </div>
        ) : (
          <>
            <div
              ref={listRef}
              className="scroll-area min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4"
            >
              {configError && !config ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
                  <ExclamationTriangleIcon aria-hidden className="size-6 text-up" />
                  <p className="max-w-[340px] text-body leading-relaxed text-fg-2">{configError}</p>
                  <button
                    type="button"
                    onClick={() => void loadConfig()}
                    className="t-fast inline-flex items-center gap-1.5 rounded-control border border-line-strong px-3 py-1.5 text-label text-fg-2 hover:border-accent/50 hover:text-fg"
                  >
                    <ReloadIcon aria-hidden /> 重試
                  </button>
                </div>
              ) : messages.length === 0 && !sending ? (
                <div className="flex flex-col gap-4">
                  <div className="rounded-panel border border-line bg-ink-800/60 p-4">
                    <p className="text-secondary font-bold text-fg">問這套專案的任何問題</p>
                    <p className="mt-1.5 text-label leading-relaxed text-fg-3">
                      {isBrowserRuntime
                        ? "靜態版可回答專案 FAQ、策略摘要與頁面快照的報價、訊號、新聞；完整即時查詢需本機後端版。回答會標出資料來源與時間，資料限制如實說明。"
                        : "我可以查策略規則、教學、訊號、回測、基本面、新聞、全球事件、市場總覽與資產配置。回答會標出資料來源與時間；行情延遲與資料限制也會如實說明。"}
                    </p>
                    {resolved?.note ? (
                      <p className="mt-2 border-t border-line pt-2 text-label leading-relaxed text-fg-3">
                        {resolved.note}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <p className="text-label font-bold text-fg-3">試著問</p>
                    {SUGGESTIONS.map((suggestion) => (
                      <button
                        key={suggestion}
                        type="button"
                        disabled={sending}
                        onClick={() => void send(suggestion)}
                        className="t-fast rounded-control border border-line bg-ink-800/40 px-3 py-2 text-left text-label text-fg-2 hover:border-accent/40 hover:bg-accent-soft/40 hover:text-fg disabled:opacity-50"
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-3.5">
                  {messages.map((item) =>
                    item.role === "user" ? (
                      <div key={item.id} className="flex justify-end">
                        <div className="max-w-[88%] whitespace-pre-wrap break-words rounded-panel border border-accent/30 bg-accent-soft px-3 py-2 text-body text-fg">
                          {item.content}
                        </div>
                      </div>
                    ) : (
                      <div key={item.id} className="flex items-start gap-2">
                        <span
                          aria-hidden
                          className="mono mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-key border border-accent/30 bg-accent-soft text-label font-bold text-accent"
                        >
                          股
                        </span>
                        <div className="min-w-0 flex-1 rounded-panel border border-line bg-ink-800/70 px-3 py-2.5">
                          <MarkdownLite text={item.content} />
                          {item.meta.notice ? (
                            <p className="mt-2 rounded-control border border-accent/25 bg-accent-soft/50 px-2.5 py-1.5 text-label leading-relaxed text-fg-2">
                              {item.meta.notice}
                            </p>
                          ) : null}
                          <SourceChips sources={item.meta.sources} />
                          <ToolTrace calls={item.meta.toolCalls} />
                          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line/70 pt-1.5 text-label text-fg-3">
                            <Badge variant={item.meta.engine === "llm" ? "accent" : "muted"}>
                              {item.meta.engine === "llm" ? "模型" : "內建知識"}
                            </Badge>
                            <span className="min-w-0 truncate">
                              {item.meta.label}
                              {item.meta.model ? ` · ${item.meta.model}` : ""}
                            </span>
                          </div>
                        </div>
                      </div>
                    ),
                  )}
                  {sending ? (
                    <div className="flex items-start gap-2">
                      <span
                        aria-hidden
                        className="mono mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-key border border-accent/30 bg-accent-soft text-label font-bold text-accent"
                      >
                        股
                      </span>
                      <div className="flex items-center gap-2 rounded-panel border border-line bg-ink-800/70 px-3 py-2.5 text-label text-fg-3">
                        <span className="size-1.5 animate-pulse rounded-full bg-accent" />
                        正在查詢專案資料與計算…
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
            </div>

            {configError && !config ? null : (
              <div className="shrink-0 border-t border-line bg-ink-900 px-4 pb-3 pt-2.5">
                {sendError ? (
                  <div className="mb-2 flex items-start justify-between gap-2 rounded-control border border-up/35 bg-up/10 px-2.5 py-2 text-label leading-relaxed text-fg-2">
                    <span className="min-w-0 break-words">{sendError}</span>
                    {lastFailed ? (
                      <button
                        type="button"
                        onClick={() => void send(lastFailed, { retry: true })}
                        disabled={sending}
                        className="t-fast shrink-0 rounded-key border border-line-strong px-1.5 py-0.5 text-fg-2 hover:text-fg disabled:opacity-50"
                      >
                        重試
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {messages.length > 0 ? (
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-label text-fg-3">
                      {resolved?.mode === "llm"
                        ? isBrowserRuntime
                          ? "靜態版由瀏覽器直連免費模型，數字以頁面快照為準"
                          : "回覆由模型整理，數字以工具查得的資料為準"
                        : "目前為內建知識模式：依關鍵詞查詢專案知識與快取"}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setMessages([]);
                        setSendError(null);
                        setLastFailed(null);
                        setInput("");
                        window.setTimeout(() => inputRef.current?.focus(), 20);
                      }}
                      disabled={sending}
                      className="t-fast shrink-0 rounded-key px-1.5 py-0.5 text-label text-fg-3 hover:text-fg-2 disabled:opacity-50"
                    >
                      清除對話
                    </button>
                  </div>
                ) : null}
                <div className="flex items-end gap-2 rounded-panel border border-line-strong bg-ink-800 p-2 focus-within:border-accent/60">
                  <textarea
                    ref={inputRef}
                    value={input}
                    rows={1}
                    maxLength={2000}
                    onChange={(event) => {
                      setInput(event.target.value);
                      const el = event.target;
                      el.style.height = "auto";
                      el.style.height = Math.min(el.scrollHeight, 132) + "px";
                    }}
                    onKeyDown={handleInputKeyDown}
                    placeholder={
                      contextSymbol
                        ? `問關於 ${contextSymbol} 或這套專案的問題…`
                        : "輸入問題，例如：均線交叉策略怎麼看？"
                    }
                    aria-label="諮詢問題"
                    className="scroll-area max-h-[132px] min-h-[24px] min-w-0 flex-1 resize-none bg-transparent px-1 py-0.5 text-body text-fg placeholder:text-fg-3 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void send(input)}
                    disabled={sending || !input.trim()}
                    aria-label="送出問題"
                    title="送出（Enter）"
                    className="t-fast flex size-8 shrink-0 items-center justify-center rounded-control border border-accent/50 bg-accent-soft text-accent hover:border-accent disabled:cursor-not-allowed disabled:border-line disabled:bg-ink-900 disabled:text-fg-3"
                  >
                    {sending ? (
                      <ReloadIcon aria-hidden className="animate-spin" />
                    ) : (
                      <PaperPlaneIcon aria-hidden />
                    )}
                  </button>
                </div>
                <p className="mt-1.5 text-label leading-snug text-fg-3">
                  Enter 送出・Shift+Enter 換行。{config?.disclaimer || "輔助判讀・非投資建議；本專案不做自動下單。"}
                </p>
              </div>
            )}
          </>
        )}
    </div>
  );
}
