/**
 * 靜態版（GitHub Pages）的虛擬交易模擬：資料存在瀏覽器 localStorage。
 *
 * 規則與後端 app/paper.py 對齊：台幣／美元兩個現金桶、市價／限價、
 * 手續費與稅費、策略標記、掛單保留資金與庫存。價格取靜態快照的最新報價；
 * 靜態版沒有匯率序列，總權益只分幣別呈現，不換算台幣。
 */
import type {
  PaperOrder,
  PaperOrderInput,
  PaperPayload,
  PaperPosition,
  PaperResetInput,
  PaperStrategyStat,
} from "../types";
import { loadSymbolFile } from "./static";

const STORAGE_KEY = "gupiao-paper-v1";
const DEFAULT_TWD = 1_000_000;
const DEFAULT_USD = 30_000;
const DISCLAIMER = "虛擬交易模擬，不連券商、不下真實委託；輔助學習與策略測試，非投資建議。";

type Rule = {
  label: string;
  currency: "TWD" | "USD";
  unit: string;
  fee_rate: number;
  min_fee: number;
  sell_tax_rate: number;
  sell_reg_fee_rate?: number;
  sell_taf_per_share?: number;
  sell_taf_min?: number;
  sell_taf_max?: number;
  description: string;
};

const RULES: Record<string, Rule> = {
  twse: {
    label: "台股",
    currency: "TWD",
    unit: "股（1 張＝1,000 股，可零股交易）",
    fee_rate: 0.001425,
    min_fee: 20,
    sell_tax_rate: 0.003,
    description: "手續費 0.1425%（買賣皆收，最低 NT$20）；證交稅 0.3%（賣出）。",
  },
  us: {
    label: "美股",
    currency: "USD",
    unit: "股（整股）",
    fee_rate: 0,
    min_fee: 0,
    sell_tax_rate: 0,
    sell_reg_fee_rate: 0.0000278,
    sell_taf_per_share: 0.000166,
    sell_taf_min: 0.01,
    sell_taf_max: 8.3,
    description: "零佣金；賣出收 SEC 規費 0.00278% ＋ FINRA TAF 每股 $0.000166（最低 $0.01、最高 $8.30）。",
  },
  crypto: {
    label: "加密貨幣",
    currency: "USD",
    unit: "單位（可小數，最多 6 位）",
    fee_rate: 0.001,
    min_fee: 0,
    sell_tax_rate: 0,
    description: "現貨手續費 0.1%（買賣皆收）。",
  },
  gold: {
    label: "黃金",
    currency: "USD",
    unit: "單位（可小數，最多 6 位）",
    fee_rate: 0.001,
    min_fee: 0,
    sell_tax_rate: 0,
    description: "比照加密現貨手續費 0.1%（買賣皆收）。",
  },
};

type LocalPosition = {
  symbol: string;
  strategy: string;
  market: string;
  name: string;
  currency: string;
  quantity: number;
  avg_cost: number;
  realized_pnl: number;
  opened_at: number;
  updated_at: number;
};

type LocalState = {
  cash_twd: number;
  cash_usd: number;
  initial_twd: number;
  initial_usd: number;
  created_at: number;
  reset_at: number;
  orders: PaperOrder[];
  positions: LocalPosition[];
};

type LocalQuote = {
  price: number | null;
  as_of?: string | null;
  source?: string | null;
  ts?: number | null;
  name?: string | null;
  change_pct?: number | null;
};

const EPS = 1e-9;

function r(value: number, digits = 2): number {
  return Math.round((value + Number.EPSILON) * 10 ** digits) / 10 ** digits;
}

function rulesOf(market: string): Rule {
  return RULES[market] ?? RULES.crypto;
}

function feeBreakdown(market: string, side: "buy" | "sell", gross: number, quantity: number): [number, number] {
  const rule = rulesOf(market);
  let fee = 0;
  const orderFee = gross * rule.fee_rate;
  if (orderFee > 0) fee += Math.max(orderFee, rule.min_fee);
  let tax = 0;
  if (side === "sell") {
    tax = gross * rule.sell_tax_rate;
    if (rule.sell_reg_fee_rate) {
      fee +=
        gross * rule.sell_reg_fee_rate +
        Math.min(
          rule.sell_taf_max ?? 0,
          Math.max(rule.sell_taf_min ?? 0, quantity * (rule.sell_taf_per_share ?? 0)),
        );
    }
  }
  return [r(fee), r(tax)];
}

function newState(twd = DEFAULT_TWD, usd = DEFAULT_USD): LocalState {
  const now = Date.now();
  return {
    cash_twd: r(twd),
    cash_usd: r(usd),
    initial_twd: r(twd),
    initial_usd: r(usd),
    created_at: now,
    reset_at: now,
    orders: [],
    positions: [],
  };
}

function readState(): LocalState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return newState();
    const parsed = JSON.parse(raw) as Partial<LocalState>;
    if (!parsed || typeof parsed !== "object" || typeof parsed.cash_twd !== "number") return newState();
    return {
      ...newState(),
      ...parsed,
      orders: Array.isArray(parsed.orders) ? parsed.orders : [],
      positions: Array.isArray(parsed.positions) ? parsed.positions : [],
    };
  } catch {
    return newState();
  }
}

function writeState(state: LocalState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* localStorage 滿了或停用：模擬仍可在記憶體中運作 */
  }
}

async function quoteOf(symbol: string): Promise<LocalQuote | null> {
  try {
    const file = await loadSymbolFile(symbol);
    const raw = (file.quote ?? null) as Record<string, unknown> | null;
    if (!raw) return null;
    return {
      price: typeof raw.price === "number" && raw.price > 0 ? raw.price : null,
      as_of: typeof raw.as_of === "string" ? raw.as_of : null,
      source: typeof raw.source === "string" ? raw.source : null,
      ts: typeof raw.ts === "number" ? raw.ts : null,
      name: typeof raw.name === "string" ? raw.name : null,
      change_pct: typeof raw.change_pct === "number" ? raw.change_pct : null,
    };
  } catch {
    return null;
  }
}

function reservedFor(state: LocalState, currency: "TWD" | "USD"): number {
  let total = 0;
  for (const order of state.orders) {
    if (order.status !== "pending" || order.side !== "buy" || order.currency !== currency) continue;
    const gross = (order.limit_price ?? 0) * order.quantity;
    const [fee] = feeBreakdown(order.market, "buy", gross, order.quantity);
    total += gross + fee;
  }
  return total;
}

function pendingSellQty(state: LocalState, symbol: string, strategy: string): number {
  return state.orders
    .filter(
      (order) =>
        order.status === "pending" &&
        order.side === "sell" &&
        order.symbol === symbol &&
        (order.strategy || "") === strategy,
    )
    .reduce((sum, order) => sum + order.quantity, 0);
}

function findPosition(state: LocalState, symbol: string, strategy: string): LocalPosition | undefined {
  return state.positions.find((pos) => pos.symbol === symbol && pos.strategy === strategy);
}

function executeFill(
  state: LocalState,
  order: PaperOrder,
  price: number,
  quote: LocalQuote | null,
  strategyName?: string,
): void {
  const now = Date.now();
  const roundPrice = r(price, 8);
  const gross = r(roundPrice * order.quantity);
  const [fee, tax] = feeBreakdown(order.market, order.side, gross, order.quantity);
  const name = order.name || quote?.name || order.symbol;

  if (order.side === "buy") {
    const total = r(gross + fee);
    const cash = order.currency === "TWD" ? state.cash_twd : state.cash_usd;
    if (total > cash + 0.005) {
      throw new Error(`可用${order.currency}餘額不足：需要 ${total.toLocaleString("en-US")}，餘額 ${cash.toLocaleString("en-US")}`);
    }
    if (order.currency === "TWD") state.cash_twd = r(state.cash_twd - total);
    else state.cash_usd = r(state.cash_usd - total);
    let pos = findPosition(state, order.symbol, order.strategy || "");
    if (!pos) {
      pos = {
        symbol: order.symbol,
        strategy: order.strategy || "",
        market: order.market,
        name,
        currency: order.currency,
        quantity: 0,
        avg_cost: 0,
        realized_pnl: 0,
        opened_at: now,
        updated_at: now,
      };
      state.positions.push(pos);
    }
    const newQty = pos.quantity + order.quantity;
    pos.avg_cost = newQty > EPS ? (pos.avg_cost * pos.quantity + total) / newQty : 0;
    pos.quantity = r(newQty, 6);
    pos.name = name;
    pos.updated_at = now;
    order.realized_pnl = null;
  } else {
    const pos = findPosition(state, order.symbol, order.strategy || "");
    if (!pos || order.quantity > pos.quantity + EPS) {
      throw new Error(
        `可賣數量不足：${order.symbol}（策略：${strategyName || order.strategy_name || "手動下單"}）持有 ${pos?.quantity ?? 0}`,
      );
    }
    const proceeds = r(gross - fee - tax);
    if (order.currency === "TWD") state.cash_twd = r(state.cash_twd + proceeds);
    else state.cash_usd = r(state.cash_usd + proceeds);
    const realized = r((roundPrice - pos.avg_cost) * order.quantity - fee - tax);
    pos.realized_pnl = r(pos.realized_pnl + realized);
    pos.quantity = r(pos.quantity - order.quantity, 6);
    pos.updated_at = now;
    if (pos.quantity <= 1e-6) {
      state.positions = state.positions.filter((row) => row !== pos);
    }
    order.realized_pnl = realized;
  }

  order.status = "filled";
  order.filled_price = roundPrice;
  order.filled_qty = order.quantity;
  order.gross = gross;
  order.fee = fee;
  order.tax = tax;
  order.updated_at = now;
  order.quote_price = quote?.price ?? null;
  order.quote_ts = quote?.ts ?? null;
  order.quote_source = quote?.source ?? null;
  order.quote_as_of = quote?.as_of ?? null;
  order.note = order.order_type === "market" ? "市價成交" : "限價達價成交";
}

async function matchPending(state: LocalState): Promise<void> {
  for (const order of state.orders) {
    if (order.status !== "pending") continue;
    const quote = await quoteOf(order.symbol);
    if (!quote || quote.price === null) continue;
    const limit = order.limit_price ?? 0;
    if (order.side === "buy" && quote.price <= limit + EPS) {
      executeFill(state, order, quote.price, quote);
    } else if (order.side === "sell" && quote.price >= limit - EPS) {
      executeFill(state, order, quote.price, quote);
    }
  }
}

function buildPayload(state: LocalState, quoteMap: Map<string, LocalQuote | null>): PaperPayload {
  const reservedTwd = reservedFor(state, "TWD");
  const reservedUsd = reservedFor(state, "USD");
  const positions: PaperPosition[] = [];
  const missing: string[] = [];
  let mvTwd = 0;
  let mvUsd = 0;
  let upTwd = 0;
  let upUsd = 0;

  for (const pos of state.positions) {
    if (pos.quantity <= EPS) continue;
    const quote = quoteMap.get(pos.symbol) ?? null;
    const price = quote?.price ?? null;
    if (price === null) missing.push(pos.symbol);
    const costBasis = pos.quantity * pos.avg_cost;
    const marketValue = price !== null ? pos.quantity * price : null;
    const unrealized = marketValue !== null ? marketValue - costBasis : null;
    if (marketValue !== null && unrealized !== null) {
      if (pos.currency === "TWD") {
        mvTwd += marketValue;
        upTwd += unrealized;
      } else {
        mvUsd += marketValue;
        upUsd += unrealized;
      }
    }
    positions.push({
      symbol: pos.symbol,
      name: pos.name || pos.symbol,
      market: pos.market,
      strategy: pos.strategy || "",
      strategy_name: "",
      currency: pos.currency,
      quantity: pos.quantity,
      avg_cost: r(pos.avg_cost, 6),
      price,
      cost_basis: r(costBasis),
      market_value: marketValue === null ? null : r(marketValue),
      unrealized_pnl: unrealized === null ? null : r(unrealized),
      unrealized_pct: unrealized !== null && costBasis > EPS ? r(unrealized / costBasis, 6) : null,
      realized_pnl: r(pos.realized_pnl),
      quote_as_of: quote?.as_of ?? null,
      quote_source: quote?.source ?? null,
      delayed: true,
      change_pct: quote?.change_pct ?? null,
    });
  }

  const strategyNames = new Map<string, string>();
  for (const order of state.orders) {
    const sid = order.strategy || "";
    if (sid && order.strategy_name && !strategyNames.has(sid)) strategyNames.set(sid, order.strategy_name);
  }
  for (const pos of positions) {
    if (!pos.strategy) pos.strategy_name = "手動下單";
    else pos.strategy_name = strategyNames.get(pos.strategy) || pos.strategy;
  }

  let realizedTwd = 0;
  let realizedUsd = 0;
  let feesTwd = 0;
  let feesUsd = 0;
  let taxesTwd = 0;
  let taxesUsd = 0;
  const stats = new Map<string, PaperStrategyStat>();
  const bucket = (key: string, name?: string): PaperStrategyStat => {
    let entry = stats.get(key);
    if (!entry) {
      entry = {
        strategy: key,
        name: !key ? "手動下單" : strategyNames.get(key) || name || key,
        buys: 0,
        sells: 0,
        filled_orders: 0,
        pending_orders: 0,
        open_positions: 0,
        fees_twd: 0,
        fees_usd: 0,
        taxes_twd: 0,
        taxes_usd: 0,
        realized_twd: 0,
        realized_usd: 0,
        unrealized_twd: 0,
        unrealized_usd: 0,
        realized_total_twd: null,
        unrealized_total_twd: null,
        total_pnl_twd: null,
      };
      stats.set(key, entry);
    }
    return entry;
  };

  for (const order of state.orders) {
    const entry = bucket(order.strategy || "", order.strategy_name || undefined);
    if (order.status === "pending") entry.pending_orders += 1;
    if (order.status !== "filled") continue;
    entry.filled_orders += 1;
    if (order.side === "buy") entry.buys += 1;
    else entry.sells += 1;
    const fee = order.fee || 0;
    const tax = order.tax || 0;
    const realized = order.realized_pnl || 0;
    if (order.currency === "TWD") {
      feesTwd += fee;
      taxesTwd += tax;
      realizedTwd += realized;
      entry.fees_twd += fee;
      entry.taxes_twd += tax;
      entry.realized_twd += realized;
    } else {
      feesUsd += fee;
      taxesUsd += tax;
      realizedUsd += realized;
      entry.fees_usd += fee;
      entry.taxes_usd += tax;
      entry.realized_usd += realized;
    }
  }
  for (const pos of positions) {
    const entry = bucket(pos.strategy, pos.strategy_name);
    entry.open_positions += 1;
    if (pos.unrealized_pnl === null) continue;
    if (pos.currency === "TWD") entry.unrealized_twd += pos.unrealized_pnl;
    else entry.unrealized_usd += pos.unrealized_pnl;
  }
  const strategyStats = [...stats.values()]
    .map((entry) => {
      entry.fees_twd = r(entry.fees_twd);
      entry.fees_usd = r(entry.fees_usd);
      entry.taxes_twd = r(entry.taxes_twd);
      entry.taxes_usd = r(entry.taxes_usd);
      entry.realized_twd = r(entry.realized_twd);
      entry.realized_usd = r(entry.realized_usd);
      entry.unrealized_twd = r(entry.unrealized_twd);
      entry.unrealized_usd = r(entry.unrealized_usd);
      // 靜態版沒有匯率序列：只給原幣別損益
      entry.realized_total_twd = entry.realized_usd === 0 ? entry.realized_twd : null;
      entry.unrealized_total_twd = entry.unrealized_usd === 0 ? entry.unrealized_twd : null;
      entry.total_pnl_twd =
        entry.realized_usd === 0 && entry.unrealized_usd === 0
          ? r(entry.realized_twd + entry.unrealized_twd)
          : null;
      return entry;
    })
    .sort((a, b) => (a.strategy === "" ? 1 : b.strategy === "" ? -1 : a.strategy.localeCompare(b.strategy)));

  const mvTwdR = r(mvTwd);
  const mvUsdR = r(mvUsd);
  const equityTwd = r(state.cash_twd + mvTwdR);
  const equityUsd = r(state.cash_usd + mvUsdR);

  return {
    ok: true,
    mode: "paper-local",
    account: {
      cash_twd: r(state.cash_twd),
      cash_usd: r(state.cash_usd),
      initial_twd: r(state.initial_twd),
      initial_usd: r(state.initial_usd),
      reserved_twd: r(reservedTwd),
      reserved_usd: r(reservedUsd),
      available_twd: r(state.cash_twd - reservedTwd),
      available_usd: r(state.cash_usd - reservedUsd),
      created_at: state.created_at,
      reset_at: state.reset_at,
    },
    fx: { usd_twd: null, point: null, source: "靜態版沒有匯率序列（需本機後端）" },
    summary: {
      cash_twd: r(state.cash_twd),
      cash_usd: r(state.cash_usd),
      market_value_twd: mvTwdR,
      market_value_usd: mvUsdR,
      equity_twd: equityTwd,
      equity_usd: equityUsd,
      equity_total_twd: null,
      initial_total_twd: null,
      total_return_twd: null,
      total_return_pct: null,
      unrealized_twd: r(upTwd),
      unrealized_usd: r(upUsd),
      realized_twd: r(realizedTwd),
      realized_usd: r(realizedUsd),
      fees_twd: r(feesTwd),
      fees_usd: r(feesUsd),
      taxes_twd: r(taxesTwd),
      taxes_usd: r(taxesUsd),
      missing_quotes: [...new Set(missing)].sort(),
    },
    positions,
    orders: state.orders
      .slice()
      .sort((a, b) => b.ts - a.ts)
      .slice(0, 120)
      .map((order) => ({
        ...order,
        strategy_name: !order.strategy
          ? "手動下單"
          : strategyNames.get(order.strategy) || order.strategy_name || order.strategy,
      })),
    strategy_stats: strategyStats,
    fee_schedule: Object.entries(RULES).map(([market, rule]) => ({
      market,
      label: rule.label,
      currency: rule.currency,
      unit: rule.unit,
      description: rule.description,
    })),
    method:
      "靜態版（Pages）虛擬交易：存在此瀏覽器的 localStorage，價格取快照的最新報價；" +
      "重新整理頁面或背景更新時會重新檢查限價掛單。報價為排程快照、非逐筆即時，沒有匯率換算。" +
      "無部分成交、無滑價、無融資融券；下單可標記策略以測試策略績效。",
    disclaimer: DISCLAIMER,
    updated_at: Date.now(),
  };
}

export async function localPaperGet(): Promise<PaperPayload> {
  const state = readState();
  await matchPending(state);
  writeState(state);
  const quoteMap = new Map<string, LocalQuote | null>();
  for (const pos of state.positions) {
    if (!quoteMap.has(pos.symbol)) quoteMap.set(pos.symbol, await quoteOf(pos.symbol));
  }
  return buildPayload(state, quoteMap);
}

export async function localPaperOrder(input: PaperOrderInput): Promise<PaperPayload> {
  const state = readState();
  await matchPending(state);
  const symbol = String(input.symbol || "").trim().toUpperCase();
  if (!symbol) throw new Error("請選擇標的");
  const market = input.market || (symbol.endsWith("USDT") ? "crypto" : "us");
  const rule = rulesOf(market);
  const side = input.side;
  const orderType = input.order_type;
  const rawQty = Number(input.quantity);
  if (!Number.isFinite(rawQty) || rawQty <= 0) throw new Error("數量必須大於 0");
  let quantity = rawQty;
  if (market === "twse" || market === "us") {
    if (Math.abs(quantity - Math.round(quantity)) > 1e-6) throw new Error("台股／美股數量必須是整股（整數）");
    quantity = Math.round(quantity);
  } else {
    quantity = r(quantity, 6);
    if (quantity < 0.000001) throw new Error("加密／黃金數量最少 0.000001 單位");
  }

  let limitPrice: number | null = null;
  if (orderType === "limit") {
    limitPrice = Number(input.limit_price);
    if (!Number.isFinite(limitPrice) || limitPrice <= 0) throw new Error("限價必須大於 0");
    limitPrice = r(limitPrice, 8);
  }

  const quote = await quoteOf(symbol);
  if (!quote || quote.price === null) throw new Error(`${symbol} 在靜態快照中沒有可用報價，無法下單`);
  const currentPrice = quote.price;
  const strategy = String(input.strategy || "").trim().slice(0, 60);
  const strategyName = strategy ? String(input.strategy_name || strategy).trim().slice(0, 80) : "手動下單";
  const name = input.name || quote.name || symbol;
  const now = Date.now();
  const order: PaperOrder = {
    id: `P${now}${Math.floor(Math.random() * 0xffffff).toString(16).toUpperCase().padStart(6, "0")}`,
    ts: now,
    updated_at: now,
    market,
    symbol,
    name,
    side,
    order_type: orderType,
    quantity,
    limit_price: limitPrice,
    status: "pending",
    filled_price: null,
    filled_qty: 0,
    gross: null,
    fee: 0,
    tax: 0,
    currency: rule.currency,
    strategy,
    strategy_name: strategyName,
    realized_pnl: null,
    note: null,
    quote_price: currentPrice,
    quote_ts: quote.ts ?? null,
    quote_source: quote.source ?? null,
    quote_as_of: quote.as_of ?? null,
  };

  const price = orderType === "limit" ? (limitPrice as number) : currentPrice;
  if (side === "buy") {
    const gross = r(price * quantity);
    const [fee] = feeBreakdown(market, "buy", gross, quantity);
    const cash = rule.currency === "TWD" ? state.cash_twd : state.cash_usd;
    const available = cash - reservedFor(state, rule.currency);
    if (gross + fee > available + 0.005) {
      throw new Error(`可用${rule.currency}餘額不足：需要 ${(gross + fee).toLocaleString("en-US")}，可用 ${available.toLocaleString("en-US")}`);
    }
  } else {
    const pos = findPosition(state, symbol, strategy);
    const held = pos?.quantity ?? 0;
    const availableQty = held - pendingSellQty(state, symbol, strategy);
    if (quantity > availableQty + EPS) {
      throw new Error(`可賣數量不足：${symbol}（策略：${strategyName}）持有 ${held}，可賣 ${Math.max(0, availableQty)}`);
    }
  }

  const marketable =
    orderType === "market" ||
    (side === "buy" ? currentPrice <= (limitPrice ?? 0) + EPS : currentPrice >= (limitPrice ?? 0) - EPS);

  if (marketable) {
    executeFill(state, order, orderType === "limit" ? (limitPrice as number) : currentPrice, quote, strategyName);
  } else {
    order.note = `限價${side === "buy" ? "買進" : "賣出"}掛單：${side === "buy" ? "最新價 ≤ 限價" : "最新價 ≥ 限價"}時自動成交（靜態版於下次重新整理時檢查）`;
  }
  state.orders.unshift(order);
  writeState(state);

  const quoteMap = new Map<string, LocalQuote | null>();
  for (const pos of state.positions) {
    if (!quoteMap.has(pos.symbol)) quoteMap.set(pos.symbol, pos.symbol === symbol ? quote : await quoteOf(pos.symbol));
  }
  const payload = buildPayload(state, quoteMap);
  payload.order = order;
  payload.message = marketable
    ? `已成交：${name}（${symbol}）${side === "buy" ? "買進" : "賣出"} ${quantity} @ ${order.filled_price} ${rule.currency}`
    : `已掛單：${name}（${symbol}）${side === "buy" ? "買進" : "賣出"} ${quantity} @ ${limitPrice} ${rule.currency}`;
  return payload;
}

export async function localPaperCancel(orderId: string): Promise<PaperPayload> {
  const state = readState();
  const order = state.orders.find((row) => row.id === orderId);
  if (!order) throw new Error("找不到這筆委託");
  if (order.status !== "pending") throw new Error("只有掛單中的委託可以取消");
  order.status = "cancelled";
  order.updated_at = Date.now();
  order.note = "使用者取消";
  writeState(state);
  const quoteMap = new Map<string, LocalQuote | null>();
  for (const pos of state.positions) {
    if (!quoteMap.has(pos.symbol)) quoteMap.set(pos.symbol, await quoteOf(pos.symbol));
  }
  const payload = buildPayload(state, quoteMap);
  payload.order = order;
  payload.message = "已取消委託，保留的資金／庫存已釋放";
  return payload;
}

export async function localPaperReset(input: PaperResetInput = {}): Promise<PaperPayload> {
  const twd = input.initial_twd ?? DEFAULT_TWD;
  const usd = input.initial_usd ?? DEFAULT_USD;
  if (!Number.isFinite(twd) || twd < 1000 || twd > 1_000_000_000) throw new Error("初始台幣現金需介於 1,000 ～ 1,000,000,000");
  if (!Number.isFinite(usd) || usd < 0 || usd > 100_000_000) throw new Error("初始美元現金需介於 0 ～ 100,000,000");
  const state = newState(twd, usd);
  writeState(state);
  return buildPayload(state, new Map());
}
