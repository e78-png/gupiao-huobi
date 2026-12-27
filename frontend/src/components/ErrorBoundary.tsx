import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { children: ReactNode };
type State = { error: Error | null };

/** 任何面板 render 例外都只顯示錯誤卡片，不讓整個工作台變白畫面。 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[ErrorBoundary]", error, info.componentStack);
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="flex min-h-[60vh] items-center justify-center p-6">
        <div className="w-full max-w-lg rounded-panel border border-line bg-ink-900 p-5">
          <h1 className="text-title font-bold text-fg">畫面發生錯誤</h1>
          <p className="mt-2 text-label leading-relaxed text-fg-3">
            這個面板在顯示時發生例外，其他資料不受影響。可以先重新整理頁面；若持續發生，請把下面的訊息回報。
          </p>
          <pre className="mono mt-3 max-h-40 overflow-auto whitespace-pre-wrap rounded-key border border-line bg-ink-800 p-2 text-label text-fg-2">
            {error.message}
          </pre>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="t-fast mt-4 rounded-key border border-accent/50 bg-accent-soft px-3 py-1.5 text-label font-bold text-accent"
          >
            重新整理
          </button>
        </div>
      </div>
    );
  }
}
