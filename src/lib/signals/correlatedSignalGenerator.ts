// Correlated Signal Generator
// Generates altcoin signals based on Bitcoin whale movements

import { Signal, SignalType, SignalDirection, MarketType, SignalStatus, Timeframe } from './types';
import { CorrelationMatrix, CorrelationData } from './correlationMatrix';
import { ExchangeAvailability } from './exchangeAvailability';
import { MarketDataManager } from './marketData';
import { calculateCoreLevels, calculateATR } from './engineCore';
import { TechnicalIndicators } from './indicators';
import type { TickKlineCache } from './klineCache';

/**
 * MATIC was delisted (renamed to POL) in Sep 2024; the correlation
 * table still lists MATIC/USDT, so the on-chain path must fetch the
 * live POL/USDT series for that slot — otherwise it reads a frozen
 * series. The round-5 backtest used POLUSDT for the MATIC slot.
 */
const MARKET_PAIR_OVERRIDES: Record<string, string> = {
    'MATIC/USDT': 'POL/USDT'
};

export class CorrelatedSignalGenerator {
    /**
     * Generate correlated altcoin signals from BTC signal
     * @param btcSignal Primary BTC signal from whale movements
     * @param includeAllCoins If true, generates signals for all correlated coins
     */
    static async generateCorrelatedSignals(
        btcSignal: Signal,
        includeAllCoins: boolean = true,
        cache?: TickKlineCache
    ): Promise<Signal[]> {
        try {
            // Deterministic selection: the 10 strongest BTC-correlated
            // coins (correlation >= 0.74), highest correlation first.
            // (This used to pick 10 coins at RANDOM on every call, so two
            // visitors - or two refreshes - got different "signals" from
            // the same BTC move. Server-side generation needs one shared,
            // auditable selection.)
            const correlatedCoins = CorrelationMatrix.getCorrelatedCoins(0.74).slice(0, 10);

            const signals: Signal[] = [];

            for (const coinData of correlatedCoins) {
                const signal = await this.generateSignalForCoin(btcSignal, coinData, cache);
                if (signal) {
                    signals.push(signal);
                }
            }

            console.log(`✅ Generated ${signals.length} correlated signals: ${correlatedCoins.map(c => c.symbol).join(', ')}`);
            return signals;
        } catch (error) {
            console.error('Correlated signal generation error:', error);
            return [];
        }
    }

    /**
     * Generate signal for specific correlated coin
     */
    private static async generateSignalForCoin(
        btcSignal: Signal,
        coinData: CorrelationData,
        cache?: TickKlineCache
    ): Promise<Signal | null> {
        try {
            // The traded pair for this slot (MATIC/USDT -> POL/USDT:
            // MATIC was delisted in Sep 2024 — see MARKET_PAIR_OVERRIDES).
            const marketPair = MARKET_PAIR_OVERRIDES[coinData.pair] ?? coinData.pair;

            // Get real market data for the altcoin
            const marketData = await MarketDataManager.generateMarketData(
                marketPair,
                MarketType.CRYPTO,
                100,
                cache
            );
            const currentPrice = marketData.prices[marketData.prices.length - 1];

            // Same direction as BTC (correlation-based)
            const direction = btcSignal.direction;

            // STRONG CONFIDENCE (user requested)
            // Keep BTC confidence or slightly higher due to correlation
            const confidence = Math.min(btcSignal.confidence + 2, 95);

            // Calculate technical indicators for this altcoin
            const rsi = this.calculateRSI(marketData.prices, 14);
            const ema12 = this.calculateEMA(marketData.prices, 12);
            const ema26 = this.calculateEMA(marketData.prices, 26);
            const macdValue = ema12 - ema26;

            // TP/SL levels: the standard engine's ATR level formula
            // (round 5 — the fixed -3%/+5/+8/+12% levels are gone: the
            // backtest proved the entry starves on them). The alt's own
            // ATR/Bollinger with the production alt confidence.
            const atr = calculateATR(marketData.prices, marketData.highs, marketData.lows);
            const bollingerBands = TechnicalIndicators.calculateBollingerBands(marketData.prices);
            const levels = calculateCoreLevels(currentPrice, direction, atr, confidence, bollingerBands);
            if (!levels) {
                console.error(`Failed to compute core levels for ${marketPair}`);
                return null;
            }
            const { takeProfit, takeProfit1: tp1, takeProfit2: tp2, takeProfit3: tp3, stopLoss } = levels;

            // Get available exchanges
            const availableExchanges = ExchangeAvailability.getAvailableExchanges(
                marketPair,
                MarketType.CRYPTO
            );

            // Same expiry convention as the primary BTC signal (24h —
            // owner decision 2026-12-07; was 48h); TP1/TP2 are
            // milestones, only the final TP completes it.
            const expiresAt = new Date();
            expiresAt.setHours(expiresAt.getHours() + 24);

            // Create signal
            const signal: Signal = {
                id: `CORR_${marketPair.split('/')[0]}_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
                pair: marketPair,
                direction,
                entryPrice: currentPrice,
                currentPrice,
                takeProfit,
                takeProfit1: tp1,
                takeProfit2: tp2,
                takeProfit3: tp3,
                stopLoss,
                confidence,
                rsi,              // ✅ Added RSI
                macdValue,        // ✅ Added MACD
                marketType: MarketType.CRYPTO,
                signalType: SignalType.FUTURE,
                status: SignalStatus.ACTIVE,
                timestamp: new Date(),
                expiresAt,
                timeframe: Timeframe.ONE_HOUR,
                tp1Hit: false,
                tp2Hit: false,
                tp3Hit: false,
                highestPrice: currentPrice,
                lowestPrice: currentPrice,
                profitLossPercentage: 0,
                availableExchanges,
                rationalePoints: this.generateRationale(btcSignal, coinData, rsi, macdValue)
            };

            return signal;
        } catch (error) {
            console.error(`Failed to generate signal for ${coinData.symbol}:`, error);
            return null;
        }
    }


    /**
     * Generate rationale for correlated signal
     */
    private static generateRationale(
        btcSignal: Signal,
        coinData: CorrelationData,
        rsi: number,
        macdValue: number
    ): string[] {
        const rationale: string[] = [];
        const correlationPercent = Math.round(coinData.correlation * 100);
        const strengthLabel = CorrelationMatrix.getStrengthLabel(coinData.correlation);

        // Correlation-based rationale - labelled as CORRELATED up front:
        // this signal is derived from the BTC on-chain signal, it is not
        // an independent whale signal for this coin.
        rationale.push(`🏷️ CORRELATED signal - derived from the BTC on-chain signal (${correlationPercent}% correlation - ${strengthLabel}), not an independent whale signal for ${coinData.symbol}`);

        if (btcSignal.direction === SignalDirection.LONG) {
            rationale.push(`📈 BTC LONG signal detected - ${coinData.symbol} typically follows upward`);
            rationale.push(`🐋 Bitcoin whales accumulating - altcoin momentum expected`);
        } else {
            rationale.push(`📉 BTC SHORT signal detected - ${coinData.symbol} typically follows downward`);
            rationale.push(`🐋 Bitcoin whales distributing - altcoin pressure expected`);
        }

        rationale.push(`💎 ${coinData.label} - Strong historical correlation with BTC`);
        rationale.push(`📊 RSI: ${Math.round(rsi)} | MACD: ${macdValue > 0 ? 'Bullish' : 'Bearish'}`);
        rationale.push(`⚡ ATR-based levels (standard engine formula) - same direction as BTC`);

        return rationale;
    }

    /**
     * Calculate RSI
     */
    private static calculateRSI(prices: number[], period: number = 14): number {
        if (prices.length < period + 1) return 50;

        let gains = 0;
        let losses = 0;

        for (let i = prices.length - period; i < prices.length; i++) {
            const change = prices[i] - prices[i - 1];
            if (change > 0) gains += change;
            else losses -= change;
        }

        const avgGain = gains / period;
        const avgLoss = losses / period;

        if (avgLoss === 0) return 100;
        const rs = avgGain / avgLoss;
        return 100 - (100 / (1 + rs));
    }

    /**
     * Calculate EMA
     */
    private static calculateEMA(prices: number[], period: number): number {
        const multiplier = 2 / (period + 1);
        let ema = prices[prices.length - period];

        for (let i = prices.length - period + 1; i < prices.length; i++) {
            ema = (prices[i] - ema) * multiplier + ema;
        }

        return ema;
    }
}
