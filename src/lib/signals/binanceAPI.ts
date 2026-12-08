// Binance API Integration for Real-Time Crypto Prices

import { TechnicalIndicators } from './indicators';
import type { TickKlineCache } from './klineCache';

export interface BinanceTickerPrice {
    symbol: string;
    price: string;
}

export interface BinanceTicker24h {
    symbol: string;
    priceChange: string;
    priceChangePercent: string;
    weightedAvgPrice: string;
    prevClosePrice: string;
    lastPrice: string;
    lastQty: string;
    bidPrice: string;
    askPrice: string;
    openPrice: string;
    highPrice: string;
    lowPrice: string;
    volume: string;
    quoteVolume: string;
    openTime: number;
    closeTime: number;
    count: number;
}

/**
 * Parsed OHLCV candle (timestamps in ms, oldest first).
 * quoteVolume is the quote-asset (USDT) volume of the candle.
 */
export interface Candle {
    timestamp: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    quoteVolume: number;
}

export class BinanceAPI {
    // Spot REST base. Deliberately data-api.binance.vision, NOT
    // api.binance.com: api.binance.com geo-blocks (HTTP 451) requests from
    // the US IPs that Vercel serverless functions run on, which made every
    // server-side price/kline fetch fail in production (the old client-side
    // code worked only because the visitor's own browser fetched prices).
    // data-api.binance.vision is Binance's official public market-data
    // domain and serves the same spot prices/klines without that block.
    private static readonly BASE_URL = 'https://data-api.binance.vision/api/v3';
    private static readonly FUTURES_BASE_URL = 'https://fapi.binance.com/fapi/v1';

    /**
     * Get current price for a single symbol
     */
    static async getCurrentPrice(symbol: string): Promise<number> {
        try {
            const response = await fetch(`${this.BASE_URL}/ticker/price?symbol=${symbol}`, {
                signal: AbortSignal.timeout(10000)
            });

            if (!response.ok) {
                throw new Error(`Binance API error: ${response.status}`);
            }

            const data: BinanceTickerPrice = await response.json();
            return parseFloat(data.price);
        } catch (error) {
            console.error(`Error fetching price for ${symbol}:`, error);
            throw error;
        }
    }

    /**
     * Get current prices for multiple symbols
     */
    static async getMultiplePrices(symbols: string[]): Promise<Map<string, number>> {
        try {
            const response = await fetch(`${this.BASE_URL}/ticker/price`, {
                signal: AbortSignal.timeout(10000)
            });

            if (!response.ok) {
                throw new Error(`Binance API error: ${response.status}`);
            }

            const data: BinanceTickerPrice[] = await response.json();
            const priceMap = new Map<string, number>();

            // Filter for requested symbols
            for (const ticker of data) {
                if (symbols.includes(ticker.symbol)) {
                    priceMap.set(ticker.symbol, parseFloat(ticker.price));
                }
            }

            return priceMap;
        } catch (error) {
            console.error('Error fetching multiple prices:', error);
            throw error;
        }
    }

    /**
     * Get 24h ticker data for a symbol (includes volume, high, low, etc.)
     */
    static async get24hTicker(symbol: string): Promise<BinanceTicker24h> {
        try {
            const response = await fetch(`${this.BASE_URL}/ticker/24hr?symbol=${symbol}`, {
                signal: AbortSignal.timeout(10000)
            });

            if (!response.ok) {
                throw new Error(`Binance API error: ${response.status}`);
            }

            const data: BinanceTicker24h = await response.json();
            return data;
        } catch (error) {
            console.error(`Error fetching 24h ticker for ${symbol}:`, error);
            throw error;
        }
    }

    /**
     * Get historical klines/candlestick data.
     *
     * `cache` (when given) is a per-tick TickKlineCache: identical
     * (symbol, interval) fetches inside one watch tick share a single
     * request, and a longer cached series serves a shorter limit by
     * tail-slice. Route callers pass no cache and always fetch fresh.
     */
    static async getKlines(
        symbol: string,
        interval: string = '1h',
        limit: number = 100,
        cache?: TickKlineCache
    ): Promise<number[][]> {
        const fetchFn = async (): Promise<number[][]> => {
            try {
                // Bounded: a hung klines request must not stall the
                // dashboard's whole price/RSI update batch.
                const response = await fetch(
                    `${this.BASE_URL}/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`,
                    { signal: AbortSignal.timeout(10000) }
                );

                if (!response.ok) {
                    throw new Error(`Binance API error: ${response.status}`);
                }

                return (await response.json()) as number[][];
            } catch (error) {
                // Binance is unreachable (network/CORS/geo). There is NO simulated
                // fallback: callers must treat this as "live data unavailable".
                if (process.env.NODE_ENV === 'development') {
                    console.info(`📊 Binance API unavailable for ${symbol}`);
                }
                throw error;
            }
        };
        if (cache) return cache.getKlines(symbol, interval, limit, fetchFn);
        return fetchFn();
    }

    /**
     * Get parsed OHLCV candles for a pair (oldest first).
     * Throws when live data is unavailable - there is no fallback.
     */
    static async getCandles(
        pair: string,
        interval: string,
        limit: number = 100,
        cache?: TickKlineCache
    ): Promise<Candle[]> {
        const symbol = this.pairToBinanceSymbol(pair);
        const klines = await this.getKlines(symbol, interval, limit, cache);
        return klines.map(kline => ({
            timestamp: Number(kline[0]),
            open: parseFloat(String(kline[1])),
            high: parseFloat(String(kline[2])),
            low: parseFloat(String(kline[3])),
            close: parseFloat(String(kline[4])),
            volume: parseFloat(String(kline[5])),
            quoteVolume: parseFloat(String(kline[7]))
        }));
    }

    /**
     * Live "Current" RSI from 5-minute closes (RSI-14).
     *
     * The entry engine's RSI uses 1H closes, whose in-progress candle only
     * gets genuinely new input once an hour — far too slow to look
     * real-time. A 5m close ticks with every price move (the in-progress
     * candle), so this RSI visibly moves second to second, without the
     * jitter a 1m RSI shows on quiet ticks. Returns null when there are
     * too few closes; throws when live data is unavailable — callers must
     * keep the last known value, never invent one.
     */
    static async getLiveRSI(pair: string, cache?: TickKlineCache): Promise<number | null> {
        const candles = await this.getCandles(pair, '5m', 100, cache);
        const closes = candles.map(c => c.close);
        if (closes.length < 15) return null;
        return TechnicalIndicators.calculateRSI(closes);
    }

    /**
     * Get 24h tickers for ALL symbols in one call (used by the
     * money-rotation computation, which needs the whole universe).
     */
    static async getAll24hTickers(): Promise<BinanceTicker24h[]> {
        const response = await fetch(`${this.BASE_URL}/ticker/24hr`, {
            signal: AbortSignal.timeout(10000)
        });
        if (!response.ok) {
            throw new Error(`Binance API error: ${response.status}`);
        }
        return await response.json();
    }

    /**
     * Freshness gate: a candle series counts as LIVE only when its last
     * candle opened within two candle intervals of now. Binance's last
     * returned candle is the in-progress one, so a live series always
     * passes; a frozen series (e.g. a delisted pair whose last candle is
     * months old) is rejected and must never be analysed as live data.
     */
    static isCandleSeriesFresh(
        candles: { timestamp: number }[],
        intervalMs: number,
        now: number = Date.now()
    ): boolean {
        if (candles.length === 0) return false;
        const lastOpen = candles[candles.length - 1].timestamp;
        return now - lastOpen <= 2 * intervalMs;
    }

    /**
     * Convert our pair format to Binance symbol format
     * BTC/USDT -> BTCUSDT
     */
    static pairToBinanceSymbol(pair: string): string {
        return pair.replace('/', '');
    }

    /**
     * Convert Binance symbol to our pair format
     * BTCUSDT -> BTC/USDT
     */
    static binanceSymbolToPair(symbol: string): string {
        // Assume all symbols end with USDT for crypto
        if (symbol.endsWith('USDT')) {
            const base = symbol.slice(0, -4);
            return `${base}/USDT`;
        }
        return symbol;
    }

    /**
     * Get real-time prices for all our crypto pairs
     */
    static async getAllCryptoPrices(): Promise<Map<string, number>> {
        const cryptoPairs = [
            'BTCUSDT',
            'ETHUSDT',
            'BNBUSDT',
            'XRPUSDT',
            'ADAUSDT',
            'SOLUSDT',
            'DOTUSDT',
            'MATICUSDT',
            'AVAXUSDT',
            'LINKUSDT'
        ];

        return await this.getMultiplePrices(cryptoPairs);
    }

    /**
     * Get market data with real prices and historical data
     */
    static async getMarketDataWithRealPrices(pair: string, cache?: TickKlineCache): Promise<{
        currentPrice: number;
        prices: number[];
        highs: number[];
        lows: number[];
        volumes: number[];
        timestamps: Date[];
    }> {
        try {
            const symbol = this.pairToBinanceSymbol(pair);

            // Get historical klines (100 hours of data)
            const klines = await this.getKlines(symbol, '1h', 100, cache);

            const prices: number[] = [];
            const highs: number[] = [];
            const lows: number[] = [];
            const volumes: number[] = [];
            const timestamps: Date[] = [];

            for (const kline of klines) {
                const closePrice = parseFloat(String(kline[4])); // Close price
                const highPrice = parseFloat(String(kline[2])); // High price
                const lowPrice = parseFloat(String(kline[3])); // Low price
                const volume = parseFloat(String(kline[5])); // Volume
                const timestamp = new Date(kline[0]); // Open time

                prices.push(closePrice);
                highs.push(highPrice);
                lows.push(lowPrice);
                volumes.push(volume);
                timestamps.push(timestamp);
            }

            const currentPrice = prices[prices.length - 1];

            return {
                currentPrice,
                prices,
                highs,
                lows,
                volumes,
                timestamps
            };
        } catch (error) {
            // No fallback: propagate so callers can show "live data unavailable"
            throw error;
        }
    }

    /**
     * Get scalping market data with real prices (5-minute candles)
     * Optimized for short-term scalping signals
     */
    static async getScalpingMarketData(pair: string, cache?: TickKlineCache): Promise<{
        currentPrice: number;
        prices: number[];
        volumes: number[];
        highs: number[];
        lows: number[];
        timestamps: Date[];
    }> {
        try {
            const symbol = this.pairToBinanceSymbol(pair);

            // Get 5-minute klines (48 candles = 4 hours of data for scalping)
            const klines = await this.getKlines(symbol, '5m', 48, cache);

            const prices: number[] = [];
            const volumes: number[] = [];
            const highs: number[] = [];
            const lows: number[] = [];
            const timestamps: Date[] = [];

            for (const kline of klines) {
                const closePrice = parseFloat(String(kline[4])); // Close price
                const volume = parseFloat(String(kline[5])); // Volume
                const highPrice = parseFloat(String(kline[2])); // High price
                const lowPrice = parseFloat(String(kline[3])); // Low price
                const timestamp = new Date(kline[0]); // Open time

                prices.push(closePrice);
                volumes.push(volume);
                highs.push(highPrice);
                lows.push(lowPrice);
                timestamps.push(timestamp);
            }

            const currentPrice = prices[prices.length - 1];

            return {
                currentPrice,
                prices,
                volumes,
                highs,
                lows,
                timestamps
            };
        } catch (error) {
            // Silently fall back - scalpingMarketData.ts handles this gracefully
            throw error;
        }
    }

    /**
     * Get 4H candle closes for a pair (oldest first). Used by the
     * multi-timeframe confirmation filter: 250 closes cover the EMA200
     * warmup on the 4H timeframe. The last entry is the in-progress 4H
     * candle (its close tracks the latest price).
     */
    static async get4hCloses(pair: string, limit: number = 250, cache?: TickKlineCache): Promise<number[]> {
        const symbol = this.pairToBinanceSymbol(pair);
        const klines = await this.getKlines(symbol, '4h', limit, cache);
        return klines.map(kline => parseFloat(String(kline[4])));
    }

    /**
     * Market-wide BTC regime for the regime filter: 'UP' when the latest
     * BTCUSDT price is above its 4H EMA200, 'DOWN' when below, 'NEUTRAL'
     * when there is not enough data. Returns undefined when live data is
     * unavailable (the filter then does not block).
     */
    static async getBtcRegime(cache?: TickKlineCache): Promise<'UP' | 'DOWN' | 'NEUTRAL' | undefined> {
        try {
            const closes = await this.get4hCloses('BTC/USDT', 250, cache);
            if (closes.length < 200) return 'NEUTRAL';
            const ema200 = TechnicalIndicators.calculateEMA(closes, 200);
            const price = closes[closes.length - 1];
            return price > ema200 ? 'UP' : 'DOWN';
        } catch (error) {
            console.warn('BTC regime unavailable (filter neutral):', error);
            return undefined;
        }
    }

    /**
     * Latest futures funding rates for ALL symbols in ONE call (symbol ->
     * lastFundingRate). The per-pair getFundingRate below fires one
     * premiumIndex request per pair — 24 per Standard-engine tick — and
     * every one of them 451-fails from Vercel US IPs (and from this VM),
     * so the funding filter is inert in production and the tick pays 24
     * futile requests for it. One bulk call fails once instead, and
     * returns the SAME values per symbol whenever the endpoint IS
     * reachable, so the filter's behaviour is unchanged in every
     * environment. A failure returns an empty map (filter neutral, as
     * before).
     */
    static async getFundingRates(): Promise<Map<string, number>> {
        try {
            const response = await fetch(`${this.FUTURES_BASE_URL}/premiumIndex`, {
                // Bounded: this host geo-blocks Vercel IPs; if the
                // connection stalls instead of 451ing fast, an
                // unbounded await here hangs the whole watch tick.
                // Failure is already neutral (empty map).
                signal: AbortSignal.timeout(5000)
            });
            if (!response.ok) {
                throw new Error(`Binance futures API error: ${response.status}`);
            }
            const data: { symbol: string; lastFundingRate: string }[] = await response.json();
            const map = new Map<string, number>();
            for (const row of data) {
                const rate = parseFloat(row.lastFundingRate);
                if (Number.isFinite(rate)) map.set(row.symbol, rate);
            }
            return map;
        } catch (error) {
            console.warn('Funding rates unavailable (filter neutral):', error);
            return new Map();
        }
    }

    /**
     * Latest futures funding rate for a pair as a decimal fraction
     * (0.0005 = 0.05%), from the Binance futures premiumIndex endpoint.
     * There is no data-api.binance.vision equivalent for futures, and the
     * endpoint may be unreachable (e.g. geo-blocked server IPs): any
     * failure returns undefined, which the funding filter treats as
     * neutral - it never blocks on missing data.
     */
    static async getFundingRate(pair: string): Promise<number | undefined> {
        try {
            const symbol = this.pairToBinanceSymbol(pair);
            const response = await fetch(
                `${this.FUTURES_BASE_URL}/premiumIndex?symbol=${symbol}`,
                { signal: AbortSignal.timeout(5000) }
            );
            if (!response.ok) {
                throw new Error(`Binance futures API error: ${response.status}`);
            }
            const data = await response.json();
            const rate = parseFloat(data.lastFundingRate);
            return isNaN(rate) ? undefined : rate;
        } catch (error) {
            console.warn(`Funding rate unavailable for ${pair} (filter neutral):`, error);
            return undefined;
        }
    }
}
