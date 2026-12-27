import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ExclamationTriangleIcon,
  ReloadIcon,
} from "@radix-ui/react-icons";

import { Badge } from "../ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";
import { formatDateTime, num, signed, toneClass } from "../../lib/format";
import { useLiveQuotesBatched } from "../../lib/live-quotes";
import type {
  MarketKey,
  PaperOrder,
  PaperOrderInput,
  PaperPayload,
  PaperSide,
  Strategy,
  StrategySignal,
  SymbolsPayload,
} from "../../types";

type Props = {
  symbols: SymbolsPayload | null;
  strategies: Strategy[];
  /** 從其他分頁帶過來目前看的標的，第一次開啟模擬交易時預設選它 */
  currentSymbol?: string;
  refreshKey?: number;
};

type SymbolOption = {
  market: MarketKey;
  symbol: string;
  name: string;
  price: number | null;
  changePct: number | null;
};

const MARKET_LABEL: Record<MarketKey, string> = {
  twse: "台股",
  us: "美股",
  crypto: "加密貨幣",
  gold: "黃金",
};

const MARKET_COLOR: Record<string, string> = {
  twse: "#d96c4e",
  us: "#7c6cf0",
  crypto: "#d9a441",
  gold: "#e0c068",
};

const MARKET_ORDER: MarketKey[] = ["twse", "us", "crypto", "gold"];
const MISSING = "尚未提供";

type FeeRule = {
  currency: "TWD" | "USD";
  feeRate: number;
  minFee: number;
  sellTaxRate: number;
  sellRegRate: number;
  tafPerShare: number;
  tafMin: number;
  tafMax: number;
};

const FEE_RULES: Record<string, FeeRule> = {
  twse: { currency: "TWD", feeRate: 0.001425, minFee: 20, sellTaxRate: 0.003, sellRegRate: 0, tafPerShare: 0, tafMin: 0, tafMax: 0 },
  us: { currency: "USD", feeRate: 0, minFee: 0, sellTaxRate: 0, sellRegRate: 0.0000278, tafPerShare: 0.000166, tafMin: 0.01, tafMax: 8.3 },
  crypto: { currency: "USD", feeRate: 0.001, minFee: 0, sellTaxRate: 0, sellRegRate: 0, tafPerShare: 0, tafMin: 0, tafMax: 0 },
  gold: { currency: "USD", feeRate: 0.001, minFee: 0, sellTaxRate: 0, sellRegRate: 0, tafPerShare: 0, tafMin: 0, tafMax: 0 },
};

function feeRule(market: string): FeeRule {
  return FEE_RULES[market] ?? FEE_RULES.crypto;
}

function currencyOf(market: string): "TWD" | "USD" {
  return feeRule(market).currency;
}

function estimateFees(market: string, side: PaperSide, gross: number, quantity: number): { fee: number; tax: number } {
  const rule = feeRule(market);
  let fee = 0;
  const orderFee = gross * rule.feeRate;
  if (orderFee > 0) fee += Math.max(orderFee, rule.minFee);
  let tax = 0;
  if (side === "sell") {
    tax = gross * rule.sellTaxRate;
    if (rule.sellRegRate) {
      fee += gross * rule.sellRegRate + Math.min(rule.tafMax, Math.max(rule.tafMin, quantity * rule.tafPerShare));
    }
  }
  return { fee: Math.round((fee + Number.EPSILON) * 100) / 100, tax: Math.round((tax + Number.EPSILON) * 100) / 100 };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pctSigned(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return MISSING;
  const scaled = value * 100;
  return (scaled > 0 ? "+" : "") + num(scaled, 2) + "%";
}

function money(value: number | null | undefined, currency: string, digits?: number): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return MISSING;
  const d = digits ?? (currency === "TWD" ? 0 : 2);
  return (currency === "TWD" ? "NT$" : "$") + num(value, d);
}

function signedMoney(value: number | null | undefined, currency: string, digits?: number): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return MISSING;
  const d = digits ?? (currency === "TWD" ? 0 : 2);
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  return sign + (currency === "TWD" ? "NT$" : "$") + num(Math.abs(value), d);
}

function dualMoney(twd: number | null | undefined, usd: number | null | undefined): string {
  const parts: string[] = [];
  if (twd !== null && twd !== undefined && Math.abs(twd) >= 0.005) parts.push(money(twd, "TWD", 2));
  if (usd !== null && usd !== undefined && Math.abs(usd) >= 0.005) parts.push(money(usd, "USD", 2));
  return parts.length ? parts.join(" · ") : money(0, "TWD", 2);
}

function toTwdPair(twd: number, usd: number, fxRate: number | null): number | null {
  if (fxRate === null) return Math.abs(usd) >= 0.005 ? null : twd;
  return twd + usd * fxRate;
}

function pnlTone(twd: number, usd: number, fxRate: number | null): "up" | "down" | undefined {
  if (Math.abs(twd) < 0.005 && Math.abs(usd) < 0.005) return undefined;
  const total = fxRate === null ? (Math.abs(twd) >= 0.005 ? twd : usd) : twd + usd * fxRate;
  if (Math.abs(total) < 0.005) return undefined;
  return total > 0 ? "up" : "down";
}

function qtyText(value: number): string {
  if (!Number.isFinite(value)) return "";
  return String(Number(value.toFixed(6)));
}

function StatTile({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: "up" | "down";
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-control border border-line bg-ink-900/70 px-3 py-2">
      <span className="truncate text-label text-fg-3">{label}</span>
      <span
        className={cn(
          "mono tnum truncate text-title font-bold leading-tight",
          tone === "up" ? "text-up" : tone === "down" ? "text-down" : "text-fg",
        )}
        title={value}
      >
        {value}
      </span>
      {sub ? <span className="truncate text-label text-fg-3">{sub}</span> : null}
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = {
  filled: "已成交",
  pending: "掛單中",
  cancelled: "已取消",
  rejected: "未成交",
};

/**
 * 虛擬交易（紙上交易模擬）。
 *
 * 完全模擬下單流程：自選市場與標的、市價／限價、買進／賣出、
 * 自行輸入數量（或一鍵帶入張數／最大可買／全部賣出），
 * 並可標記策略以分別追蹤各策略的已實現與未實現損益。
 * 所有價格、成交與損益都由後端／靜態快照的實際報價計算，不連任何券商。
 */
export function PaperTradingPanel({ symbols, strategies, currentSymbol, refreshKey = 0 }: Props) {
  const [payload, setPayload] = useState<PaperPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const [selectedSymbol, setSelectedSymbol] = useState<string>(currentSymbol ?? "");
  const [side, setSide] = useState<PaperSide>("buy");
  const [orderType, setOrderType] = useState<"market" | "limit">("market");
  const [quantity, setQuantity] = useState("");
  const [limitPrice, setLimitPrice] = useState("");
  const [strategy, setStrategy] = useState("");

  const [signals, setSignals] = useState<StrategySignal[] | null>(null);
  const [signalsError, setSignalsError] = useState<string | null>(null);

  const [resetOpen, setResetOpen] = useState(false);
  const [resetTwd, setResetTwd] = useState("1000000");
  const [resetUsd, setResetUsd] = useState("30000");
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  const formRef = useRef<HTMLDivElement | null>(null);
  // 選單有數百個標的，跟高頻推播同步重畫會卡住主執行緒；每秒更新一次報價即可
  const liveQuotes = useLiveQuotesBatched();

  const options = useMemo<SymbolOption[]>(() => {
    if (!symbols) return [];
    const out: SymbolOption[] = [];
    MARKET_ORDER.forEach((market) => {
      const rows = symbols[market] ?? [];
      rows.forEach((item) => {
        const symbol = String(item.code ?? item.symbol ?? "");
        if (!symbol) return;
        const quote = liveQuotes[symbol] ?? item.quote;
        out.push({
          market,
          symbol,
          name: item.name || symbol,
          price: typeof quote?.price === "number" ? quote.price : null,
          changePct: typeof quote?.change_pct === "number" ? quote.change_pct : null,
        });
      });
    });
    return out;
  }, [symbols, liveQuotes]);

  // 第一次有清單時，預設帶入目前行情頁的標的（沒有就第一個台股）
  useEffect(() => {
    if (options.length === 0) return;
    if (selectedSymbol && options.some((row) => row.symbol === selectedSymbol)) return;
    const preferred =
      (currentSymbol && options.find((row) => row.symbol === currentSymbol)) ||
      options.find((row) => row.market === "twse") ||
      options[0];
    if (preferred) setSelectedSymbol(preferred.symbol);
  }, [options, currentSymbol, selectedSymbol]);

  const selected = useMemo(
    () => options.find((row) => row.symbol === selectedSymbol) ?? null,
    [options, selectedSymbol],
  );
  const selectedMarket = selected?.market ?? "twse";
  const currency = currencyOf(selectedMarket);
  const latestPrice = selected?.price ?? null;
  const priceForEstimate =
    orderType === "limit"
      ? Number.isFinite(Number(limitPrice)) && Number(limitPrice) > 0
        ? Number(limitPrice)
        : null
      : latestPrice;

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const data = await api.paper();
      setPayload(data);
      setError(null);
    } catch (err) {
      setError(message(err));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .paper()
      .then((data) => {
        if (!alive) return;
        setPayload(data);
        setError(null);
      })
      .catch((err) => {
        if (!alive) return;
        setError(message(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    const timer = window.setInterval(() => {
      api
        .paper()
        .then((data) => {
          if (alive) setPayload(data);
        })
        .catch(() => {
          /* 靜默輪詢失敗不覆蓋既有畫面，下一次或手動重試 */
        });
    }, 15000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [refreshKey]);

  // 選定策略後抓目前標的的策略訊號，作為「照訊號下單」的依據
  useEffect(() => {
    if (!selectedSymbol || !strategy) {
      setSignals(null);
      setSignalsError(null);
      return;
    }
    let alive = true;
    setSignalsError(null);
    api
      .signals(selectedSymbol)
      .then((data) => {
        if (alive) setSignals(data.signals ?? []);
      })
      .catch((err) => {
        if (!alive) return;
        setSignals(null);
        setSignalsError(message(err));
      });
    return () => {
      alive = false;
    };
  }, [selectedSymbol, strategy]);

  const activeSignal = useMemo(() => {
    if (!strategy) return null;
    return (signals ?? []).find((row) => row.strategy === strategy) ?? null;
  }, [signals, strategy]);
  const signalState = activeSignal?.state ?? null;
  const signalUnavailable = signalState === "not_available" || signalState === "insufficient_data";

  // 目前持倉（所選標的＋策略）與可賣數量（扣掉掛單中賣單）
  const heldPosition = useMemo(() => {
    if (!payload) return null;
    return (
      payload.positions.find(
        (row) => row.symbol === selectedSymbol && (row.strategy || "") === strategy,
      ) ?? null
    );
  }, [payload, selectedSymbol, strategy]);

  const pendingSellQty = useMemo(() => {
    if (!payload) return 0;
    return payload.orders
      .filter(
        (order) =>
          order.status === "pending" &&
          order.side === "sell" &&
          order.symbol === selectedSymbol &&
          (order.strategy || "") === strategy,
      )
      .reduce((sum, order) => sum + order.quantity, 0);
  }, [payload, selectedSymbol, strategy]);

  const sellableQty = Math.max(0, (heldPosition?.quantity ?? 0) - pendingSellQty);
  const availableCash = currency === "TWD" ? payload?.account.available_twd ?? 0 : payload?.account.available_usd ?? 0;

  const parsedQty = Number(quantity);
  const validQty = Number.isFinite(parsedQty) && parsedQty > 0;
  const estimate =
    priceForEstimate !== null && validQty
      ? (() => {
          const gross = priceForEstimate * parsedQty;
          const { fee, tax } = estimateFees(selectedMarket, side, gross, parsedQty);
          const total = side === "buy" ? gross + fee : gross - fee - tax;
          return { gross, fee, tax, total };
        })()
      : null;

  function handleSelectSymbol(symbol: string) {
    setSelectedSymbol(symbol);
    const opt = options.find((row) => row.symbol === symbol);
    if (orderType === "limit" && opt?.price) setLimitPrice(String(opt.price));
  }

  function handleOrderType(next: "market" | "limit") {
    setOrderType(next);
    if (next === "limit" && !limitPrice && latestPrice !== null) {
      setLimitPrice(String(latestPrice));
    }
  }

  function fillMaxBuy() {
    if (priceForEstimate === null || priceForEstimate <= 0 || availableCash <= 0) return;
    const rule = feeRule(selectedMarket);
    const fractional = selectedMarket === "crypto" || selectedMarket === "gold";
    const step = fractional ? 0.000001 : 1;
    let qty = Math.floor((availableCash / (priceForEstimate * (1 + rule.feeRate))) / step) * step;
    if (fractional) qty = Number(qty.toFixed(6));
    // 最低手續費或四捨五入可能讓總額略超，逐步往下修
    for (let i = 0; i < 50 && qty >= step; i += 1) {
      const gross = priceForEstimate * qty;
      const { fee } = estimateFees(selectedMarket, "buy", gross, qty);
      if (gross + fee <= availableCash + 0.005) break;
      qty = fractional ? Number((qty - step).toFixed(6)) : qty - 1;
    }
    if (qty >= step) setQuantity(qtyText(qty));
  }

  function fillSellAll() {
    if (sellableQty > 0) setQuantity(qtyText(sellableQty));
  }

  async function submit(override?: PaperOrderInput) {
    if (submitting) return;
    if (!selected && !override) {
      setError("請先選擇標的");
      return;
    }
    let input: PaperOrderInput;
    if (override) {
      input = override;
    } else {
      if (!selected) {
        setError("請先選擇標的");
        return;
      }
      if (!validQty) {
        setError("請輸入大於 0 的數量");
        return;
      }
      if (orderType === "limit" && (!Number.isFinite(Number(limitPrice)) || Number(limitPrice) <= 0)) {
        setError("限價單請輸入大於 0 的限價");
        return;
      }
      input = {
        symbol: selected.symbol,
        market: selected.market,
        name: selected.name,
        side,
        order_type: orderType,
        quantity: parsedQty,
        limit_price: orderType === "limit" ? Number(limitPrice) : null,
        strategy: strategy || "",
        strategy_name: strategy
          ? strategies.find((row) => row.id === strategy)?.name ?? strategy
          : "手動下單",
      };
    }
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const result = await api.placePaperOrder(input);
      setPayload(result);
      setNotice(result.message ?? "委託已送出");
      if (!override) {
        setQuantity("");
      }
    } catch (err) {
      setError(message(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function cancelOrder(orderId: string) {
    if (cancellingId) return;
    setCancellingId(orderId);
    setError(null);
    try {
      const result = await api.cancelPaperOrder(orderId);
      setPayload(result);
      setNotice(result.message ?? "已取消委託");
    } catch (err) {
      setError(message(err));
    } finally {
      setCancellingId(null);
    }
  }

  async function submitReset() {
    if (resetting) return;
    setResetting(true);
    setResetError(null);
    try {
      const result = await api.resetPaper({
        initial_twd: Number(resetTwd),
        initial_usd: Number(resetUsd),
      });
      setPayload(result);
      setResetOpen(false);
      setNotice("已重設虛擬帳戶，委託與持倉全部清空");
      setError(null);
    } catch (err) {
      setResetError(message(err));
    } finally {
      setResetting(false);
    }
  }

  function closePosition(row: PaperPayload["positions"][number]) {
    void submit({
      symbol: row.symbol,
      market: row.market,
      name: row.name,
      side: "sell",
      order_type: "market",
      quantity: row.quantity,
      limit_price: null,
      strategy: row.strategy || "",
      strategy_name: row.strategy_name,
    });
  }

  function followSignal() {
    if (!activeSignal || signalUnavailable) return;
    const price = latestPrice;
    if (price === null) {
      setError("這個標的目前沒有可用報價，無法依訊號下單");
      return;
    }
    if (signalState === "signal") {
      setSide("buy");
      setOrderType("market");
      if (!quantity) setQuantity(selectedMarket === "twse" ? "1000" : selectedMarket === "us" ? "1" : "0.01");
      setNotice(
        `已依 ${activeSignal.reason ?? "策略訊號"} 切到買進（${selectedMarket === "twse" ? "預設 1 張 = 1,000 股，可自行改數量" : "可自行改數量"}），確認數量後按送出。`,
      );
    } else {
      setSide("sell");
      setOrderType("market");
      if (sellableQty > 0) setQuantity(qtyText(sellableQty));
      setNotice(
        sellableQty > 0
          ? `已依訊號切到賣出並帶入可賣數量 ${qtyText(sellableQty)}，確認後按送出。`
          : "策略目前不在持倉狀態（訊號為空手）；此策略在此標的沒有可平的持倉。",
      );
    }
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  const account = payload?.account ?? null;
  const summary = payload?.summary ?? null;
  const fxRate = payload?.fx.usd_twd ?? null;
  const computedAt = payload ? formatDateTime(payload.updated_at) : "—";
  const quickSizes =
    selectedMarket === "twse"
      ? [
          { label: "零股 100", value: 100 },
          { label: "1 張", value: 1000 },
          { label: "5 張", value: 5000 },
          { label: "10 張", value: 10000 },
        ]
      : selectedMarket === "us"
        ? [
            { label: "1 股", value: 1 },
            { label: "5 股", value: 5 },
            { label: "10 股", value: 10 },
            { label: "100 股", value: 100 },
          ]
        : [
            { label: "0.001", value: 0.001 },
            { label: "0.01", value: 0.01 },
            { label: "0.1", value: 0.1 },
            { label: "1", value: 1 },
          ];

  const offsets = payload?.positions ?? [];
  const orders = payload?.orders ?? [];
  const pendingOrders = orders.filter((order) => order.status === "pending");
  const historyOrders = orders.filter((order) => order.status !== "pending");

  return (
    <div className="flex flex-col gap-4" data-tour="paper-root">
      <Card className="rise" data-tour="paper-summary">
        <CardHeader className="flex-wrap items-start gap-3">
          <div className="flex min-w-0 flex-col">
            <CardTitle>虛擬交易</CardTitle>
            <CardDescription className="mono">
              {error && !payload
                ? "載入失敗"
                : payload
                  ? "模擬帳戶 · 以最新報價成交 · 更新 " + computedAt
                  : "載入中"}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="accent">模擬下單・不連券商</Badge>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="t-fast inline-flex items-center gap-1 rounded-[6px] border border-line px-2 py-1 text-label text-fg-3 hover:text-fg-2 disabled:opacity-50"
            >
              <ReloadIcon aria-hidden className="size-3" />
              重新整理
            </button>
            <button
              type="button"
              onClick={() => setResetOpen((prev) => !prev)}
              data-tour="paper-reset"
              className="t-fast rounded-[6px] border border-line px-2 py-1 text-label text-fg-3 hover:text-fg-2"
            >
              重設帳戶
            </button>
          </div>
        </CardHeader>

        <CardContent className="flex flex-col gap-3">
          <p className="rounded-key bg-accent-soft px-3 py-2 text-label font-medium text-accent">
            {payload?.disclaimer ?? "虛擬交易模擬，不連券商、不下真實委託；輔助學習與策略測試，非投資建議。"}
          </p>

          {resetOpen ? (
            <div className="flex flex-wrap items-end gap-2 rounded-control border border-line bg-ink-900/60 p-3">
              <label className="flex min-w-[150px] flex-col gap-1 text-label text-fg-3">
                初始台幣現金（TWD）
                <input
                  type="number"
                  min={1000}
                  step={1000}
                  value={resetTwd}
                  onChange={(event) => setResetTwd(event.target.value)}
                  className="mono rounded-key border border-line bg-ink-950 px-2 py-1.5 text-body text-fg focus:border-accent focus:outline-none"
                />
              </label>
              <label className="flex min-w-[150px] flex-col gap-1 text-label text-fg-3">
                初始美元現金（USD）
                <input
                  type="number"
                  min={0}
                  step={1000}
                  value={resetUsd}
                  onChange={(event) => setResetUsd(event.target.value)}
                  className="mono rounded-key border border-line bg-ink-950 px-2 py-1.5 text-body text-fg focus:border-accent focus:outline-none"
                />
              </label>
              <button
                type="button"
                onClick={() => void submitReset()}
                disabled={resetting}
                className="t-fast rounded-key border border-up/50 bg-up/15 px-3 py-1.5 text-label font-bold text-up disabled:opacity-50"
              >
                {resetting ? "重設中…" : "確認重設（清空委託與持倉）"}
              </button>
              <button
                type="button"
                onClick={() => setResetOpen(false)}
                className="t-fast rounded-key border border-line px-3 py-1.5 text-label text-fg-3 hover:text-fg-2"
              >
                取消
              </button>
              {resetError ? <p className="w-full text-label text-up">重設失敗：{resetError}</p> : null}
            </div>
          ) : null}

          {error ? (
            <p className="rounded-key border border-up/40 bg-up/10 px-3 py-2 text-label text-up">
              無法完成：{error}
            </p>
          ) : null}
          {notice ? (
            <p className="rounded-key border border-down/40 bg-down/10 px-3 py-2 text-label text-down">
              {notice}
            </p>
          ) : null}

          {!payload && loading ? (
            <p className="text-label text-fg-3">載入中</p>
          ) : !payload ? (
            <p className="text-label text-fg-3">
              {error ? error + "（虛擬帳戶 " + MISSING + "）" : "載入中"}
            </p>
          ) : summary && account ? (
            <>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
                <StatTile
                  label="總權益（折台幣）"
                  value={
                    summary.equity_total_twd === null
                      ? MISSING
                      : "NT$" + num(summary.equity_total_twd, 0)
                  }
                  sub={
                    summary.equity_total_twd === null
                      ? "需要美元／台幣匯率"
                      : fxRate === null
                        ? "NT$" + num(summary.equity_twd, 0) + "（美元資產未折算）"
                        : "NT$" + num(summary.equity_twd, 0) + " ＋ US$" + num(summary.equity_usd, 0) + " × " + num(fxRate, 3)
                  }
                />
                <StatTile
                  label="累計報酬（自初始）"
                  value={
                    summary.total_return_twd === null
                      ? MISSING
                      : signedMoney(summary.total_return_twd, "TWD", 0)
                  }
                  sub={
                    summary.total_return_pct === null
                      ? "初始 NT$" + num(account.initial_twd, 0) + "／US$" + num(account.initial_usd, 0)
                      : pctSigned(summary.total_return_pct) + " · 含手續費與稅費"
                  }
                  tone={
                    summary.total_return_twd === null || summary.total_return_twd === 0
                      ? undefined
                      : summary.total_return_twd > 0
                        ? "up"
                        : "down"
                  }
                />
                <StatTile
                  label="可用現金"
                  value={"NT$" + num(account.available_twd, 0)}
                  sub={"US$" + num(account.available_usd, 2) + " · 保留 NT$" + num(account.reserved_twd, 0) + "／$" + num(account.reserved_usd, 2)}
                />
                <StatTile
                  label="未實現損益"
                  value={
                    fxRate === null
                      ? dualMoney(summary.unrealized_twd, summary.unrealized_usd)
                      : signedMoney(toTwdPair(summary.unrealized_twd, summary.unrealized_usd, fxRate), "TWD", 0)
                  }
                  sub={"TWD " + signed(summary.unrealized_twd, 0) + " ・ USD " + signed(summary.unrealized_usd, 2)}
                  tone={pnlTone(summary.unrealized_twd, summary.unrealized_usd, fxRate)}
                />
                <StatTile
                  label="已實現損益"
                  value={
                    fxRate === null
                      ? dualMoney(summary.realized_twd, summary.realized_usd)
                      : signedMoney(toTwdPair(summary.realized_twd, summary.realized_usd, fxRate), "TWD", 0)
                  }
                  sub={"手續費 NT$" + num(summary.fees_twd, 2) + "／$" + num(summary.fees_usd, 2) + " · 稅費 NT$" + num(summary.taxes_twd, 2)}
                  tone={pnlTone(summary.realized_twd, summary.realized_usd, fxRate)}
                />
              </div>
              <p className="mono text-label text-fg-3">
                {payload.fx.usd_twd === null
                  ? "匯率：" + MISSING + "（" + payload.fx.source + "）"
                  : "匯率 USD/TWD " + num(payload.fx.usd_twd, 3) + "（" + payload.fx.source + " " + (payload.fx.point ?? "") + "）"}
                {"　·　"}報價時間會依市場不同：台股盤中約數秒、美股為延遲收盤資料、加密／黃金為即時報價。
                {summary.missing_quotes.length > 0
                  ? "　·　下列持倉目前抓不到報價，未計入市值：" + summary.missing_quotes.join("、")
                  : ""}
              </p>
            </>
          ) : null}
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,430px)_minmax(0,1fr)] xl:items-start">
        {/* 下單面板 */}
        <Card className="rise" data-tour="paper-ticket">
          <CardHeader className="flex-wrap items-start gap-2">
            <div className="flex min-w-0 flex-col">
              <CardTitle>下單模擬</CardTitle>
              <CardDescription>市價依買一／賣一或最新價成交；限價達價才成交</CardDescription>
            </div>
            <Badge variant="muted">分幣別現金桶</Badge>
          </CardHeader>
          <CardContent>
            <div ref={formRef} className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 text-label text-fg-3">
                標的
                <select
                  aria-label="選擇虛擬交易標的"
                  value={selectedSymbol}
                  onChange={(event) => handleSelectSymbol(event.target.value)}
                  className="rounded-key border border-line bg-ink-950 px-2.5 py-2 text-body text-fg focus:border-accent focus:outline-none"
                >
                  {options.length === 0 ? <option value="">清單載入中…</option> : null}
                  {MARKET_ORDER.map((market) => {
                    const rows = options.filter((row) => row.market === market);
                    if (rows.length === 0) return null;
                    return (
                      <optgroup key={market} label={MARKET_LABEL[market]}>
                        {rows.map((row) => (
                          <option key={row.symbol} value={row.symbol}>
                            {row.name}（{row.symbol}）
                            {row.price !== null ? "　" + num(row.price, row.price >= 1 ? 2 : 4) : "　報價尚未提供"}
                          </option>
                        ))}
                      </optgroup>
                    );
                  })}
                </select>
              </label>

              {selected ? (
                <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-ink-900/60 px-2.5 py-2">
                  <span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: MARKET_COLOR[selected.market] ?? "#8a93a6" }} />
                  <span className="text-label text-fg-2">{MARKET_LABEL[selected.market]}</span>
                  <span className="mono text-body font-bold text-fg">
                    {latestPrice !== null ? num(latestPrice, latestPrice >= 1 ? 2 : 4) : MISSING}
                  </span>
                  {selected.changePct !== null ? (
                    <span className={cn("mono text-label", toneClass(selected.changePct))}>
                      {signed(selected.changePct, 2)}%
                    </span>
                  ) : null}
                  <span className="ml-auto text-label text-fg-3">
                    可用 {money(availableCash, currency, currency === "TWD" ? 0 : 2)}
                  </span>
                </div>
              ) : null}

              <div className="grid grid-cols-2 gap-1" role="group" aria-label="買賣方向">
                <button
                  type="button"
                  onClick={() => setSide("buy")}
                  aria-pressed={side === "buy"}
                  className={cn(
                    "t-fast flex items-center justify-center gap-1 rounded-key border px-3 py-2 text-body font-bold",
                    side === "buy"
                      ? "border-up/60 bg-up/15 text-up"
                      : "border-line text-fg-3 hover:text-fg-2",
                  )}
                >
                  <ArrowUpIcon aria-hidden className="size-3.5" />
                  買進
                </button>
                <button
                  type="button"
                  onClick={() => setSide("sell")}
                  aria-pressed={side === "sell"}
                  className={cn(
                    "t-fast flex items-center justify-center gap-1 rounded-key border px-3 py-2 text-body font-bold",
                    side === "sell"
                      ? "border-down/60 bg-down/15 text-down"
                      : "border-line text-fg-3 hover:text-fg-2",
                  )}
                >
                  <ArrowDownIcon aria-hidden className="size-3.5" />
                  賣出
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1" role="group" aria-label="委託類型">
                <button
                  type="button"
                  onClick={() => handleOrderType("market")}
                  aria-pressed={orderType === "market"}
                  className={cn(
                    "t-fast rounded-key border px-2 py-1.5 text-label",
                    orderType === "market"
                      ? "border-accent bg-accent-soft font-bold text-accent"
                      : "border-line text-fg-3 hover:text-fg-2",
                  )}
                >
                  市價單
                </button>
                <button
                  type="button"
                  onClick={() => handleOrderType("limit")}
                  aria-pressed={orderType === "limit"}
                  className={cn(
                    "t-fast rounded-key border px-2 py-1.5 text-label",
                    orderType === "limit"
                      ? "border-accent bg-accent-soft font-bold text-accent"
                      : "border-line text-fg-3 hover:text-fg-2",
                  )}
                >
                  限價單
                </button>
              </div>

              {orderType === "limit" ? (
                <label className="flex flex-col gap-1 text-label text-fg-3">
                  限價（{currency}）
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min={0}
                      step="any"
                      inputMode="decimal"
                      aria-label="限價"
                      value={limitPrice}
                      onChange={(event) => setLimitPrice(event.target.value)}
                      placeholder="輸入希望成交的價格"
                      className="mono min-w-0 flex-1 rounded-key border border-line bg-ink-950 px-2.5 py-2 text-body text-fg focus:border-accent focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => latestPrice !== null && setLimitPrice(String(latestPrice))}
                      disabled={latestPrice === null}
                      className="t-fast shrink-0 rounded-key border border-line px-2 py-2 text-label text-fg-3 hover:text-fg-2 disabled:opacity-50"
                    >
                      帶入現價
                    </button>
                  </div>
                </label>
              ) : null}

              <label className="flex flex-col gap-1 text-label text-fg-3">
                數量
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={0}
                    step={selectedMarket === "twse" || selectedMarket === "us" ? 1 : "any"}
                    inputMode="decimal"
                    aria-label="下單數量"
                    value={quantity}
                    onChange={(event) => setQuantity(event.target.value)}
                    placeholder={selectedMarket === "twse" ? "股數，例：1000（＝1 張）" : selectedMarket === "us" ? "股數，例：10" : "單位，例：0.01"}
                    className="mono min-w-0 flex-1 rounded-key border border-line bg-ink-950 px-2.5 py-2 text-body text-fg focus:border-accent focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={side === "buy" ? fillMaxBuy : fillSellAll}
                    className="t-fast shrink-0 rounded-key border border-line px-2 py-2 text-label text-fg-2 hover:border-line-strong"
                  >
                    {side === "buy" ? "最大可買" : "全部賣出"}
                  </button>
                </div>
                <span className="text-label text-fg-3">
                  {selectedMarket === "twse"
                    ? "單位：股（1 張＝1,000 股；可零股，整數）"
                    : selectedMarket === "us"
                      ? "單位：股（整股，整數）"
                      : "單位：標的數量（可小數，最多 6 位）"}
                  {side === "sell" && selected ? "　·　可賣 " + qtyText(sellableQty) : ""}
                </span>
              </label>

              <div className="flex flex-wrap gap-1" role="group" aria-label="常用數量">
                {quickSizes.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => setQuantity(qtyText(item.value))}
                    className="t-fast mono rounded-key border border-line bg-ink-900 px-2 py-1 text-label text-fg-2 hover:border-accent hover:text-accent"
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <label className="flex flex-col gap-1 text-label text-fg-3" data-tour="paper-strategy-select">
                策略標記（用來測試策略績效）
                <select
                  aria-label="策略標記"
                  value={strategy}
                  onChange={(event) => setStrategy(event.target.value)}
                  className="rounded-key border border-line bg-ink-950 px-2.5 py-2 text-body text-fg focus:border-accent focus:outline-none"
                >
                  <option value="">手動下單（不掛策略）</option>
                  {strategies.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}（{item.id}）
                    </option>
                  ))}
                </select>
              </label>

              {strategy ? (
                <div className="flex flex-col gap-2 rounded-control border border-line bg-ink-900/60 p-2.5" data-tour="paper-signal">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-label font-bold text-fg-2">
                      目前訊號（{selected?.symbol ?? "—"} · 日線）
                    </span>
                    {activeSignal ? (
                      <Badge variant={signalState === "signal" ? "up" : signalUnavailable ? "muted" : "outline"}>
                        {signalState === "signal"
                          ? "多方／持有中"
                          : signalState === "flat"
                            ? "空手／出場"
                            : signalUnavailable
                              ? "訊號尚未提供"
                              : activeSignal.state ?? "—"}
                      </Badge>
                    ) : null}
                  </div>
                  {signalsError ? (
                    <p className="text-label text-fg-3">訊號載入失敗：{signalsError}</p>
                  ) : !activeSignal ? (
                    <p className="text-label text-fg-3">載入訊號中…</p>
                  ) : (
                    <p className="text-label leading-relaxed text-fg-3">
                      {activeSignal.reason || activeSignal.basis || MISSING}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={followSignal}
                      disabled={!activeSignal || signalUnavailable || submitting}
                      className="t-fast rounded-key border border-accent/50 bg-accent-soft px-2.5 py-1 text-label font-bold text-accent disabled:opacity-50"
                    >
                      {signalState === "signal" ? "依訊號：買進" : "依訊號：賣出平倉"}
                    </button>
                    <span className="text-label text-fg-3">
                      只會帶入方向與建議數量，不會自動送出，需自行確認
                    </span>
                  </div>
                </div>
              ) : null}

              <div className="flex flex-col gap-1 rounded-control border border-line bg-ink-900/60 p-2.5 text-label">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-fg-3">預估成交金額</span>
                  <span className="mono text-fg-2">
                    {estimate ? money(estimate.gross, currency, 2) : MISSING}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-fg-3">預估手續費</span>
                  <span className="mono text-fg-2">
                    {estimate ? money(estimate.fee, currency, 2) : MISSING}
                  </span>
                </div>
                {side === "sell" ? (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-fg-3">預估稅費</span>
                    <span className="mono text-fg-2">
                      {estimate ? money(estimate.tax, currency, 2) : MISSING}
                    </span>
                  </div>
                ) : null}
                <div className="flex items-center justify-between gap-2 border-t border-line pt-1">
                  <span className="text-fg-2">{side === "buy" ? "預估總支出" : "預估淨收入"}</span>
                  <span className="mono font-bold text-fg">
                    {estimate ? money(estimate.total, currency, 2) : MISSING}
                  </span>
                </div>
                <span className="text-fg-3">
                  {orderType === "market"
                    ? "市價單以送出當下最新報價估算，實際成交價為當下買一／賣一或最新價。"
                    : "限價單未達價時只掛單、不扣款（保留資金或庫存）。"}
                </span>
              </div>

              <button
                type="button"
                onClick={() => void submit()}
                disabled={submitting || !selected || !validQty || options.length === 0}
                className={cn(
                  "t-fast flex items-center justify-center gap-2 rounded-control border px-3 py-2.5 text-body font-bold disabled:opacity-50",
                  side === "buy"
                    ? "border-up/60 bg-up/15 text-up hover:bg-up/20"
                    : "border-down/60 bg-down/15 text-down hover:bg-down/20",
                )}
              >
                {submitting
                  ? "送出中…"
                  : side === "buy"
                    ? "送出虛擬買單"
                    : "送出虛擬賣單"}
              </button>
              <p className="text-label leading-relaxed text-fg-3">
                這是模擬下單：不會連到任何券商、不會產生真實委託。成交價、手續費與損益都由本機資料計算，僅供策略測試與學習。
              </p>
            </div>
          </CardContent>
        </Card>

        {/* 持倉與掛單 */}
        <div className="flex min-w-0 flex-col gap-4">
          <Card className="rise" data-tour="paper-positions">
            <CardHeader className="flex-wrap items-center gap-2">
              <div className="flex min-w-0 flex-col">
                <CardTitle>目前持倉</CardTitle>
                <CardDescription className="mono">
                  {payload ? offsets.length + " 筆持倉（依策略分開列示）" : "載入中"}
                </CardDescription>
              </div>
              <Badge variant="muted">市值隨最新報價跳動</Badge>
            </CardHeader>
            <CardContent className="px-3 sm:px-5">
              {!payload ? (
                <p className="py-4 text-label text-fg-3">載入中</p>
              ) : offsets.length === 0 ? (
                <p className="py-4 text-label text-fg-3">
                  目前沒有持倉。從左側選標的、輸入數量，送出第一筆虛擬買單開始測試。
                </p>
              ) : (
                <div className="scroll-area overflow-x-auto">
                  <table className="w-full min-w-[860px] border-collapse text-label">
                    <thead>
                      <tr className="border-b border-line text-left text-fg-3">
                        <th className="py-2 pr-3 font-medium">標的</th>
                        <th className="py-2 pr-3 font-medium">策略</th>
                        <th className="py-2 pr-3 text-right font-medium">數量</th>
                        <th className="py-2 pr-3 text-right font-medium">均價</th>
                        <th className="py-2 pr-3 text-right font-medium">現價</th>
                        <th className="py-2 pr-3 text-right font-medium">市值</th>
                        <th className="py-2 pr-3 text-right font-medium">未實現損益</th>
                        <th className="py-2 pr-3 text-right font-medium">已實現</th>
                        <th className="py-2 text-right font-medium">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {offsets.map((row) => (
                        <tr key={row.symbol + "::" + row.strategy} className="border-b border-line/60 last:border-b-0">
                          <td className="py-2 pr-3">
                            <div className="flex min-w-0 flex-col">
                              <span className="truncate font-bold text-fg">{row.name}</span>
                              <span className="mono text-fg-3">
                                {row.symbol} · {MARKET_LABEL[row.market as MarketKey] ?? row.market}
                                {row.delayed ? " · 延遲" : ""}
                              </span>
                            </div>
                          </td>
                          <td className="py-2 pr-3">
                            {row.strategy ? (
                              <Badge variant="outline">{row.strategy_name}</Badge>
                            ) : (
                              <span className="text-fg-3">手動下單</span>
                            )}
                          </td>
                          <td className="mono tnum py-2 pr-3 text-right text-fg">
                            {qtyText(row.quantity)}
                          </td>
                          <td className="mono tnum py-2 pr-3 text-right text-fg-2">
                            {num(row.avg_cost, row.avg_cost >= 1 ? 2 : 4)}
                          </td>
                          <td className="mono tnum py-2 pr-3 text-right text-fg">
                            {row.price !== null ? num(row.price, row.price >= 1 ? 2 : 4) : MISSING}
                            {row.change_pct !== null ? (
                              <span className={cn("block text-label", toneClass(row.change_pct))}>
                                {signed(row.change_pct, 2)}%
                              </span>
                            ) : null}
                          </td>
                          <td className="mono tnum py-2 pr-3 text-right text-fg-2">
                            {row.market_value !== null ? money(row.market_value, row.currency, 2) : MISSING}
                          </td>
                          <td
                            className={cn(
                              "mono tnum py-2 pr-3 text-right font-bold",
                              row.unrealized_pnl === null ? "text-fg-3" : toneClass(row.unrealized_pnl),
                            )}
                          >
                            {row.unrealized_pnl === null
                              ? MISSING
                              : signedMoney(row.unrealized_pnl, row.currency, 2)}
                            {row.unrealized_pct !== null ? (
                              <span className="block text-label font-normal">
                                {pctSigned(row.unrealized_pct)}
                              </span>
                            ) : null}
                          </td>
                          <td className={cn("mono tnum py-2 pr-3 text-right", toneClass(row.realized_pnl))}>
                            {row.realized_pnl === 0
                              ? "－"
                              : signedMoney(row.realized_pnl, row.currency, 2)}
                          </td>
                          <td className="py-2 text-right">
                            <button
                              type="button"
                              onClick={() => closePosition(row)}
                              disabled={submitting}
                              title="以市價賣出全部持倉（模擬）"
                              className="t-fast rounded-key border border-down/50 px-2 py-1 text-label text-down hover:bg-down/10 disabled:opacity-50"
                            >
                              市價平倉
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          <Card className="rise" data-tour="paper-pending">
            <CardHeader className="flex-wrap items-center gap-2">
              <div className="flex min-w-0 flex-col">
                <CardTitle>掛單中</CardTitle>
                <CardDescription className="mono">
                  {payload ? pendingOrders.length + " 筆限價掛單等待達價" : "載入中"}
                </CardDescription>
              </div>
              <Badge variant="muted">背景每 10 秒檢查</Badge>
            </CardHeader>
            <CardContent className="px-3 sm:px-5">
              {!payload ? (
                <p className="py-3 text-label text-fg-3">載入中</p>
              ) : pendingOrders.length === 0 ? (
                <p className="py-3 text-label text-fg-3">目前沒有掛單中的限價單。</p>
              ) : (
                <ul className="flex flex-col">
                  {pendingOrders.map((order) => (
                    <li
                      key={order.id}
                      className="flex flex-wrap items-center justify-between gap-2 border-b border-line/60 py-2.5 last:border-b-0"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2 text-body text-fg">
                          <span
                            className={cn(
                              "rounded-key border px-1.5 py-0.5 text-label font-bold",
                              order.side === "buy"
                                ? "border-up/50 text-up"
                                : "border-down/50 text-down",
                            )}
                          >
                            {order.side === "buy" ? "買" : "賣"}
                          </span>
                          <span className="font-bold">{order.name || order.symbol}</span>
                          <span className="mono text-fg-3">{order.symbol}</span>
                          <span className="mono">
                            {qtyText(order.quantity)} @ {num(order.limit_price ?? 0, 2)} {order.currency}
                          </span>
                          {order.strategy ? <Badge variant="outline">{order.strategy_name}</Badge> : null}
                        </p>
                        <p className="mt-0.5 text-label text-fg-3">
                          {order.note || "限價掛單"}　·　{formatDateTime(order.ts)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void cancelOrder(order.id)}
                        disabled={cancellingId === order.id}
                        className="t-fast rounded-key border border-line px-2.5 py-1 text-label text-fg-2 hover:border-line-strong disabled:opacity-50"
                      >
                        {cancellingId === order.id ? "取消中…" : "取消"}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {/* 策略測試績效 */}
      <Card className="rise" data-tour="paper-strategy">
        <CardHeader className="flex-wrap items-center gap-2">
          <div className="flex min-w-0 flex-col">
            <CardTitle>策略測試績效</CardTitle>
            <CardDescription className="mono">
              依下單時標記的策略分開統計 · 含手續費與稅費
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="px-3 sm:px-5">
          {!payload ? (
            <p className="py-3 text-label text-fg-3">載入中</p>
          ) : (payload.strategy_stats ?? []).length === 0 ? (
            <p className="py-3 text-label text-fg-3">
              還沒有任何虛擬委託。下單時選一個「策略標記」，這裡會分別列出各策略的已實現／未實現損益與費用。
            </p>
          ) : (
            <div className="scroll-area overflow-x-auto">
              <table className="w-full min-w-[760px] border-collapse text-label">
                <thead>
                  <tr className="border-b border-line text-left text-fg-3">
                    <th className="py-2 pr-3 font-medium">策略</th>
                    <th className="py-2 pr-3 text-right font-medium">成交（買／賣）</th>
                    <th className="py-2 pr-3 text-right font-medium">持倉</th>
                    <th className="py-2 pr-3 text-right font-medium">已實現</th>
                    <th className="py-2 pr-3 text-right font-medium">未實現</th>
                    <th className="py-2 pr-3 text-right font-medium">合計（折台幣）</th>
                    <th className="py-2 text-right font-medium">費用（手續費＋稅）</th>
                  </tr>
                </thead>
                <tbody>
                  {(payload.strategy_stats ?? []).map((row) => (
                    <tr key={row.strategy || "manual"} className="border-b border-line/60 last:border-b-0">
                      <td className="py-2 pr-3">
                        <span className="font-bold text-fg">{row.name}</span>
                        <span className="mono block text-fg-3">{row.strategy || "manual"}</span>
                      </td>
                      <td className="mono tnum py-2 pr-3 text-right text-fg-2">
                        {row.filled_orders}（{row.buys}／{row.sells}）
                        {row.pending_orders > 0 ? " · 掛單 " + row.pending_orders : ""}
                      </td>
                      <td className="mono tnum py-2 pr-3 text-right text-fg-2">{row.open_positions}</td>
                      <td className={cn("mono tnum py-2 pr-3 text-right", toneClass(row.realized_twd + row.realized_usd))}>
                        {row.realized_twd === 0 && row.realized_usd === 0
                          ? "－"
                          : dualMoney(row.realized_twd, row.realized_usd)}
                      </td>
                      <td className={cn("mono tnum py-2 pr-3 text-right", toneClass(row.unrealized_twd + row.unrealized_usd))}>
                        {row.unrealized_twd === 0 && row.unrealized_usd === 0
                          ? "－"
                          : dualMoney(row.unrealized_twd, row.unrealized_usd)}
                      </td>
                      <td
                        className={cn(
                          "mono tnum py-2 pr-3 text-right font-bold",
                          row.total_pnl_twd === null ? "text-fg-3" : toneClass(row.total_pnl_twd),
                        )}
                      >
                        {row.total_pnl_twd === null
                          ? "缺匯率"
                          : signedMoney(row.total_pnl_twd, "TWD", 0)}
                      </td>
                      <td className="mono tnum py-2 text-right text-fg-3">
                        {row.fees_twd + row.taxes_twd === 0 && row.fees_usd + row.taxes_usd === 0
                          ? "－"
                          : dualMoney(row.fees_twd + row.taxes_twd, row.fees_usd + row.taxes_usd)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 委託紀錄 */}
      <Card className="rise" data-tour="paper-orders">
        <CardHeader className="flex-wrap items-center gap-2">
          <div className="flex min-w-0 flex-col">
            <CardTitle>委託紀錄</CardTitle>
            <CardDescription className="mono">
              {payload ? orders.length + " 筆（最新在前）" : "載入中"}
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="px-3 sm:px-5">
          {!payload ? (
            <p className="py-3 text-label text-fg-3">載入中</p>
          ) : orders.length === 0 ? (
            <p className="py-3 text-label text-fg-3">尚無委託紀錄。</p>
          ) : (
            <div className="scroll-area max-h-[460px] overflow-auto">
              <table className="w-full min-w-[980px] border-collapse text-label">
                <thead>
                  <tr className="border-b border-line text-left text-fg-3">
                    <th className="py-2 pr-3 font-medium">時間</th>
                    <th className="py-2 pr-3 font-medium">標的</th>
                    <th className="py-2 pr-3 font-medium">方向／類型</th>
                    <th className="py-2 pr-3 text-right font-medium">數量</th>
                    <th className="py-2 pr-3 text-right font-medium">成交價</th>
                    <th className="py-2 pr-3 text-right font-medium">金額</th>
                    <th className="py-2 pr-3 text-right font-medium">手續費</th>
                    <th className="py-2 pr-3 text-right font-medium">稅費</th>
                    <th className="py-2 pr-3 text-right font-medium">已實現損益</th>
                    <th className="py-2 pr-3 font-medium">策略</th>
                    <th className="py-2 font-medium">狀態</th>
                  </tr>
                </thead>
                <tbody>
                  {historyOrders.map((order: PaperOrder) => (
                    <tr key={order.id} className="border-b border-line/60 last:border-b-0">
                      <td className="mono py-2 pr-3 whitespace-nowrap text-fg-3">
                        {formatDateTime(order.ts)}
                      </td>
                      <td className="py-2 pr-3">
                        <span className="font-bold text-fg">{order.name || order.symbol}</span>
                        <span className="mono block text-fg-3">{order.symbol}</span>
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        <span className={order.side === "buy" ? "font-bold text-up" : "font-bold text-down"}>
                          {order.side === "buy" ? "買進" : "賣出"}
                        </span>
                        <span className="text-fg-3"> · {order.order_type === "market" ? "市價" : "限價 " + num(order.limit_price ?? 0, 2)}</span>
                      </td>
                      <td className="mono tnum py-2 pr-3 text-right text-fg">{qtyText(order.quantity)}</td>
                      <td className="mono tnum py-2 pr-3 text-right text-fg-2">
                        {order.filled_price !== null
                          ? num(order.filled_price, order.filled_price >= 1 ? 2 : 4)
                          : "－"}
                      </td>
                      <td className="mono tnum py-2 pr-3 text-right text-fg-2">
                        {order.gross !== null ? money(order.gross, order.currency, 2) : "－"}
                      </td>
                      <td className="mono tnum py-2 pr-3 text-right text-fg-3">
                        {order.status === "filled" ? money(order.fee, order.currency, 2) : "－"}
                      </td>
                      <td className="mono tnum py-2 pr-3 text-right text-fg-3">
                        {order.status === "filled" ? money(order.tax, order.currency, 2) : "－"}
                      </td>
                      <td
                        className={cn(
                          "mono tnum py-2 pr-3 text-right",
                          order.realized_pnl === null ? "text-fg-3" : toneClass(order.realized_pnl),
                        )}
                      >
                        {order.realized_pnl === null
                          ? "－"
                          : signedMoney(order.realized_pnl, order.currency, 2)}
                      </td>
                      <td className="py-2 pr-3">
                        {order.strategy ? (
                          <Badge variant="outline">{order.strategy_name || order.strategy}</Badge>
                        ) : (
                          <span className="text-fg-3">手動</span>
                        )}
                      </td>
                      <td className="py-2">
                        <Badge
                          variant={
                            order.status === "filled"
                              ? "down"
                              : order.status === "pending"
                                ? "accent"
                                : order.status === "rejected"
                                  ? "up"
                                  : "muted"
                          }
                        >
                          {STATUS_LABEL[order.status] ?? order.status}
                        </Badge>
                        {order.note ? (
                          <span className="mt-0.5 block max-w-[180px] text-fg-3">{order.note}</span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 規則與說明 */}
      <details className="group rounded-panel border border-line bg-ink-900/50" data-tour="paper-rules">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-label text-fg-2 hover:text-fg [&::-webkit-details-marker]:hidden">
          <span>交易規則、費率與模擬方式</span>
          <ChevronDownIcon aria-hidden className="size-3.5 transition-transform group-open:rotate-180" />
        </summary>
        <div className="flex flex-col gap-3 border-t border-line px-4 py-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {(payload?.fee_schedule ?? []).map((rule) => (
              <div key={rule.market} className="rounded-control border border-line bg-ink-950/40 px-3 py-2">
                <p className="text-body font-bold text-fg">
                  {rule.label}
                  <span className="mono ml-2 text-label font-normal text-fg-3">{rule.currency} · {rule.unit}</span>
                </p>
                <p className="mt-0.5 text-label leading-relaxed text-fg-3">{rule.description}</p>
              </div>
            ))}
          </div>
          {payload?.fx.usd_twd === null || !payload ? (
            <p className="text-label text-fg-3">
              <ExclamationTriangleIcon aria-hidden className="mr-1 inline size-3" />
              美元／台幣匯率目前{payload ? MISSING : "載入中"}；缺少匯率時總權益與合計損益不折算台幣。
            </p>
          ) : null}
          <p className="text-label leading-relaxed text-fg-3">{payload?.method || MISSING}</p>
          <p className="mono text-label text-fg-3">{payload?.disclaimer || "輔助判讀・非投資建議；本專案不做自動下單。"}</p>
        </div>
      </details>
    </div>
  );
}
