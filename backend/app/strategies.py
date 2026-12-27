"""投資策略目錄與訊號引擎。

**規則與說明是靜態知識**（可寫在程式裡）；**訊號、數值、績效一律由實際 K 線即時算出**，
不得寫死。本模組只回「規則＋目前判定＋理由＋資料時間」，績效統計在 backtest.py。

每個策略都附公開出處（原始論文／經典書籍），不自行編造規則。
指標使用開源套件 ta（MIT）；說明見 tech.py 與 docs/2026-12-13-投資策略與圖表疊加.md。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable

import numpy as np
import pandas as pd

from . import tech

DISCLAIMER = "輔助判讀・非投資建議；本專案不做自動下單。"


@dataclass(frozen=True)
class Strategy:
    id: str
    name_zh: str
    category: str
    principle: str
    entry_rule: str
    exit_rule: str
    markets: tuple[str, ...]
    risks: tuple[str, ...]
    not_applicable: tuple[str, ...]
    source: dict
    params: dict = field(default_factory=dict)
    needs: tuple[str, ...] = ()
    scope: str = "single_symbol"  # single_symbol | portfolio


STRATEGIES: tuple[Strategy, ...] = (
    Strategy(
        id="sma_cross",
        name_zh="均線交叉（趨勢跟隨）",
        category="trend",
        principle=(
            "以兩條不同週期的移動平均線代表短線與長線趨勢："
            "短線在長線之上視為多頭排列，跌破則視為空頭排列，"
            "本質是追蹤趨勢（trend following）而非預測轉折點。"
        ),
        entry_rule="SMA(fast) 由下往上穿越 SMA(slow) → 進場（下一根 K 線開盤執行）。",
        exit_rule="SMA(fast) 由上往下穿越 SMA(slow) → 出場。",
        markets=("twse", "us", "crypto", "gold"),
        risks=(
            "橫盤段假訊號多（whipsaw），連續虧損可能來自停損過緊或資金太小。",
            "落後型：訊號在轉折後才確認，回檔時可能已承受一段跌幅。",
            "參數敏感：fast/slow 改變，績效與交易頻率差異很大。",
        ),
        not_applicable=(
            "無連續成交或長期停牌的標的（K 線不完整會讓均線失真）。",
            "無成交量或價格資料的新上市標的。",
        ),
        source={
            "type": "book",
            "title": "Technical Analysis of the Financial Markets",
            "author": "John J. Murphy",
            "year": 1999,
            "citation": "Murphy, J. J. (1999). Technical Analysis of the Financial Markets. New York Institute of Finance.",
            "link": "https://en.wikipedia.org/wiki/Moving_average",
        },
        params={"fast": 20, "slow": 60},
    ),
    Strategy(
        id="donchian_breakout",
        name_zh="唐奇安通道突破",
        category="trend",
        principle=(
            "唐奇安通道取過去 N 根 K 線的最高與最低；"
            "收盤價突破通道上緣代表創 N 日新高（動能），跌破下緣代表創 N 日新低。"
            "這是商品期貨最古老的通道突破系統。"
        ),
        entry_rule="收盤價 > 前 N 根 K 線最高價 → 進場。",
        exit_rule="收盤價 < 前 N 根 K 線最低價 → 出場。",
        markets=("twse", "us", "crypto", "gold"),
        risks=(
            "突破後回假突破（假訊號）的機率不小，尤其在流動性差的標的。",
            "趨勢盤缺席時會反覆被停損，連續小虧。",
            "通道長度 N 直接決定突破頻率與雜訊程度。",
        ),
        not_applicable=(
            "有重大除權息或分割造成價格跳空而未還原的標的。",
            "每日成交量極低的標的（突破可能無法成交）。",
        ),
        source={
            "type": "book",
            "title": "How to Make Money in Commodities",
            "author": "Richard Donchian",
            "year": 1946,
            "citation": "Donchian, R. (1946). How to Make Money in Commodities. Classic trend-following channel breakout system.",
            "link": "https://en.wikipedia.org/wiki/Donchian_channel",
        },
        params={"window": 20},
    ),
    Strategy(
        id="bollinger_reversion",
        name_zh="布林通道均值回歸",
        category="mean_reversion",
        principle=(
            "布林通道以移動平均為中軌、以標準差為半寬；"
            "價格跌到下軌以外代表偏離平均過遠，"
            "在震盪（而非趨勢）市場中價格有回到中軌的統計傾向。"
        ),
        entry_rule="收盤價跌破下軌 → 進場。",
        exit_rule="收盤價回到中軌（MA）以上 → 出場。",
        markets=("twse", "us", "crypto", "gold"),
        risks=(
            "單邊下跌時會一路接刀：下軌會持續下移，虧損可能擴大且沒有出場訊號。",
            "必須搭配停損或部位上限，否則尾部風險大。",
            "只在橫盤區間有效，趨勢市會連續失效。",
        ),
        not_applicable=(
            "明確的單邊下跌或下跌趨勢中的標的。",
            "有漲跌幅限制、連續跌停而無法出場的市場（台股下市風險股）。",
        ),
        source={
            "type": "book",
            "title": "Bollinger on Bollinger Bands",
            "author": "John Bollinger",
            "year": 2001,
            "citation": "Bollinger, J. (2001). Bollinger on Bollinger Bands. McGraw-Hill.",
            "link": "https://www.bollingerbands.com",
        },
        params={"window": 20, "dev": 2.0},
    ),
    Strategy(
        id="rsi_reversion",
        name_zh="RSI 超賣超買回歸",
        category="mean_reversion",
        principle=(
            "RSI 以漲跌力道計算相對強弱；低於 30 視為超賣、高於 70 視為超買，"
            "在區間盤中反映價格偏離過頭後的均值回歸傾向。"
        ),
        entry_rule="RSI(window) 由上往下穿越超賣門檻（30）→ 進場。",
        exit_rule="RSI(window) 由下往上穿越超買門檻（70）→ 出場。",
        markets=("twse", "us", "crypto", "gold"),
        risks=(
            "強勢下跌時 RSI 可長期低於 30，「超賣不等於反彈」。",
            "加密與小型股波動大，門檻需要配合標的波動調整。",
            "出場門檻 70 可能過鬆，導致回吐大部分利潤。",
        ),
        not_applicable=(
            "有明確基本面崩壞（財報弊案、下市）而價格持續新低的標的。",
            "K 線長度不足以計算 RSI（少於 window+1 根）。",
        ),
        source={
            "type": "book",
            "title": "New Concepts in Technical Trading Systems",
            "author": "J. Welles Wilder Jr.",
            "year": 1978,
            "citation": "Wilder, J. W. (1978). New Concepts in Technical Trading Systems. Trend Research.",
            "link": "https://en.wikipedia.org/wiki/Relative_strength_index",
        },
        params={"window": 14, "oversold": 30, "overbought": 70},
    ),
    Strategy(
        id="momentum_12_1",
        name_zh="中期動能",
        category="momentum",
        principle=(
            "動能策略買入過去一段期間表現較佳的標的、賣出表現較差的；"
            "Jegadeesh 與 Titman 發現 3–12 個月的過去報酬可預測後續報酬（中期動能）。"
        ),
        entry_rule="(close[t-skip] / close[t-lookback]) − 1 由負轉正 → 進場。",
        exit_rule="動能由正轉負 → 出場。",
        markets=("twse", "us", "crypto", "gold"),
        risks=(
            "動能反轉（crash）時會整批同時虧損，缺乏防禦。",
            "回顧期的長度與跳過期是主觀選擇，不同設定差異大。",
            "本專案可用的日線歷史長度有限，回顧期需縮短（見參數說明）。",
        ),
        not_applicable=(
            "歷史長度不足 lookback+skip 根 K 線的標的（會標示資料不足）。",
            "有嚴重流动性問題、價格長期停滯的標的。",
        ),
        source={
            "type": "paper",
            "title": "Returns to Buying Winners and Selling Losers: Implications for Stock Market Efficiency",
            "author": "Narasimhan Jegadeesh & Sheridan Titman",
            "year": 1993,
            "citation": "Jegadeesh, N. & Titman, S. (1993). Journal of Finance, 48(1), 65–91.",
            "link": "https://doi.org/10.1111/j.1540-6261.1993.tb04702.x",
        },
        params={"lookback": 60, "skip": 5},
    ),
    Strategy(
        id="volatility_target",
        name_zh="波動率目標（風險控制）",
        category="risk",
        principle=(
            "Moreira 與 Muir 證實：波動率上升時降低曝險可以改善風險調整後報酬。"
            "本策略用已實現波動率與目標波動率比較，決定是否持有以及部位大小。"
        ),
        entry_rule="已實現波動率(20) < 目標波動率 × 1.5 → 持有；部位大小 = 目標波動率 ÷ 實際波動率（上限 1）。",
        exit_rule="已實現波動率(20) > 目標波動率 × 2 → 出場（風險事件）。",
        markets=("twse", "us", "crypto", "gold"),
        risks=(
            "波動率上升往往緊接著反彈，減碼會錯過反彈。",
            "估計波動率需要足夠樣本，市場轉折初期估計會落後。",
            "本策略控制的是風險不是報酬，單獨使用可能長期跑輸大盤。",
        ),
        not_applicable=(
            "K 線長度不足以計算 20 日波動率的標的。",
            "波動率結構長期異常（零波動、報價停滯）的標的。",
        ),
        source={
            "type": "paper",
            "title": "Volatility-Managed Portfolios",
            "author": "Alan Moreira & Tyler Muir",
            "year": 2017,
            "citation": "Moreira, A. & Muir, T. (2017). Journal of Financial Economics, 126(2), 197–212.",
            "link": "https://doi.org/10.1016/j.jfineco.2016.11.005",
        },
        params={"window": 20, "target_vol": 0.15, "extreme_mult": 2.0},
    ),
    Strategy(
        id="dca",
        name_zh="定期定額",
        category="allocation",
        principle=(
            "定期以固定金額、固定間隔投入，避免一次性進場的時點風險；"
            "在震盪或緩慢上行市場中可降低平均成本，"
            "但長期下跌時會持續加碼。"
        ),
        entry_rule="每 interval 根 K 線以當根收盤價買進固定金額。",
        exit_rule="無自動出場（持有；本系統不建議也不執行賣出）。",
        markets=("twse", "us", "crypto", "gold"),
        risks=(
            "長期單邊下跌會讓累積部位持續放大虧損。",
            "若標的無長線成長性，定期定額只會平均成本不會變有。",
            "需要足夠長的投資期間才能顯現效果。",
        ),
        not_applicable=(
            "無法長期持有或需要資金周轉的標的。",
            "有下市風險的標的。",
        ),
        source={
            "type": "paper",
            "title": "Lump-Sum Investing versus Dollar-Averaging",
            "author": "Michael S. Rozeff",
            "year": 1994,
            "citation": "Rozeff, M. S. (1994). Journal of Portfolio Management, 20(2), 45–50.",
            "link": "https://doi.org/10.3905/jpm.1994.409376",
        },
        params={"interval": 20, "amount": 10000},
    ),
    Strategy(
        id="grid_trading",
        name_zh="網格交易",
        category="mean_reversion",
        principle=(
            "在參考價上下各鋪設等距的價格階梯："
            "跌到下一格買進、漲到上一格賣出，"
            "本質是單一標的的均值回歸執行方式，與配對交易的統計回歸邏輯同源。"
        ),
        entry_rule="收盤價跌破下一格網格價 → 買進一格。",
        exit_rule="收盤價漲回上一格網格價 → 賣出一格。",
        markets=("twse", "us", "crypto", "gold"),
        risks=(
            "單邊下跌會一路加倉，網格越補越多，資金被套住。",
            "價差設定太密會被雜訊洗掉，太疏則幾乎不成交。",
            "未計交易成本時高頻成交的實際報酬會被手續費吃掉。",
        ),
        not_applicable=(
            "有明確下跌趨勢且沒有止跌跡象的標的。",
            "流動性極差、價格容易跳空穿過格子的標的。",
        ),
        source={
            "type": "paper",
            "title": "Pairs Trading: Performance of a Relative-Value Arbitrage Rule",
            "author": "Vidur Gatev, William N. Goetzmann & K. Geert Rouwenhorst",
            "year": 2006,
            "citation": "Gatev, V., Goetzmann, W. N. & Rouwenhorst, K. G. (2006). Review of Financial Studies, 19(3), 797–827.",
            "link": "https://doi.org/10.1093/rfs/hhj020",
            "relation": "概念對照（非網格規則的原始出處）",
            "note": (
                "網格交易沒有公認的原始論文；此處引用的配對交易論文是統計回歸／均值回歸的"
                "同源文獻。具體的「5 檔 × 1×ATR 階距」參數為本專案設定，不是該論文的規則。"
            ),
        },
        params={"levels": 5, "step_atr": 1.0},
    ),
    Strategy(
        id="rebalance_allocation",
        name_zh="資產配置與再平衡",
        category="allocation",
        principle=(
            "Markowitz 的均值變異理論指出分散配置可在相同報酬下降低波動；"
            "Ibbotson 與 Kaplan 的研究顯示固定比例（如 60/40）可解釋長期絕大部分報酬差異。"
            "本策略以目標權重加上漂移上限定期再平衡。"
        ),
        entry_rule="任一市場權重與目標權重差異 > 漂移門檻 → 調回目標權重。",
        exit_rule="不適用（配置型持有，不做全數出場）。",
        markets=("twse", "us", "crypto", "gold"),
        risks=(
            "單一市場大幅下跌時，再平衡會變成加碼下跌的市場。",
            "目標權重與漂移門檻是主觀設定，不同設定差異大。",
            "不同市場的交易時段與貨幣不同，未計匯率與交易成本。",
        ),
        not_applicable=(
            "可用標的不足、權重無法估計時。",
            "以單一標的查詢時（此策略是組合層級，需切到組合視圖）。",
        ),
        source={
            "type": "paper",
            "title": "Does Asset Allocation Policy Explain 40%, 90%, and 100% of the Variation in Investment Returns?",
            "author": "Roger G. Ibbotson & Paul D. Kaplan",
            "year": 2000,
            "citation": "Ibbotson, R. G. & Kaplan, P. D. (2000). Financial Analysts Journal, 56(1), 26–33.",
            "link": "https://doi.org/10.2469/faj.v56.n1.2358",
        },
        params={"weights": {"twse": 0.45, "us": 0.25, "crypto": 0.2, "gold": 0.1}, "drift": 0.05, "interval": 20},
        scope="portfolio",
    ),
    Strategy(
        id="value_dividend",
        name_zh="價值與殖利率",
        category="value",
        principle=(
            "Fama 與 French 的三因子模型顯示低本益比等價值特徵長期有溢酬；"
            "Baker、Bradley 與 Wurgler 指出高殖利率與低本益比在實證上高度重疊。"
            "此策略需要基本面資料才能判定。"
        ),
        entry_rule="本益比低於同市場自選清單中位數、且股息殖利率達到門檻（預設 4%）→ 符合價值條件。",
        exit_rule="本益比回到中位數以上、或殖利率跌破門檻 → 不再符合。",
        markets=("twse", "us"),
        risks=(
            "價值陷阱：便宜可能是因為基本面正在惡化。",
            "金融、景氣循環股的低本益比可能反映真實風險。",
            "需要一致的會計資料與股息資料，不同資料商口徑可能不同。",
        ),
        not_applicable=(
            "虧損或本益比為負的標的（無法用本益比排序，會排除在中位數之外）。",
            "沒有基本面快照時（排程還沒抓到）不回訊號，只說明缺少哪個來源。",
        ),
        source={
            "type": "paper",
            "title": "Common Risk Factors: Returns on Stocks, Bonds, and Currencies",
            "author": "Eugene F. Fama & Kenneth R. French",
            "year": 1993,
            "citation": "Fama, E. F. & French, K. R. (1993). Journal of Financial Economics, 33(1), 3–56.",
            "link": "https://doi.org/10.1016/0304-405X(93)90023-5",
        },
        params={"pe_percentile": 0.5, "dividend_yield": 0.04},
    ),
)

BY_ID: dict[str, Strategy] = {s.id: s for s in STRATEGIES}


def get_strategy(strategy_id: str) -> Strategy:
    return BY_ID.get(strategy_id)


def _unavailable_reason(s: Strategy) -> str | None:
    """說明為什麼這個策略不畫在單一標的的 K 線圖上（不是沒有訊號）。"""
    if s.scope != "single_symbol":
        return "此策略為組合層級（跨市場權重與再平衡），訊號在「跨市場配置」面板計算，不畫在單一標的的 K 線圖上。"
    if s.id == "value_dividend":
        return "基本面策略以本益比與殖利率判定，K 線圖上沒有逐日標註；請看策略卡的目前訊號與基本面表。"
    return None


def catalog() -> list[dict]:
    """策略清單（靜態規則與出處；**不含任何績效數字**）。

    教學欄位（一句話說明／優點／缺點／難度／風險等級／看圖方式／常見誤用）
    來自 knowledge.py，同樣是靜態知識；訊號與績效不在這裡。
    """
    from .knowledge import teaching_fields

    out = []
    for s in STRATEGIES:
        out.append({
            **teaching_fields(s.id),
            "id": s.id,
            "name": s.name_zh,
            "category": s.category,
            "principle": s.principle,
            "entry_rule": s.entry_rule,
            "exit_rule": s.exit_rule,
            "markets": list(s.markets),
            "risks": list(s.risks),
            "not_applicable": list(s.not_applicable),
            "source": s.source,
            "params": s.params,
            "needs": list(s.needs),
            "scope": s.scope,
            "signal_available": not s.needs,
            "chart_overlay": s.scope == "single_symbol" and s.id != "value_dividend",
            "signal_unavailable_reason": _unavailable_reason(s),
            "disclaimer": DISCLAIMER,
        })
    return out
