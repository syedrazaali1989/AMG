'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
    MarketType,
    SignalType,
    SignalStatus,
    Timeframe,
    MarketCondition,
    TechnicalAlignment,
    type Signal,
    type SignalDirection,
    type MLPrediction,
    type CandlestickPattern,
    type TimeframeAlignment,
    type NextCandlePrediction,
    type PredictionConsensus,
} from '@/lib/signals/types';

// Server-side active signals, read from /api/history.
//
// The dashboard's and the engine pages' own lists are per-browser
// (localStorage) and only ever show signals this browser generated while
// the app was open. The server watcher runs 24/7 and records every signal
// it sees in Redis — those records are the "server" signals.
//
// FRESH vs RUNNING (owner decision 2026-12-07): new signals and running
// signals are kept separate and never merged into one list. Each engine
// page merges its own engine's server records ONLY while they are fresh
// (issued within FRESH_WINDOW_HOURS — see mergeFreshServerSignals);
// older still-valid records leave the engine page and live only on the
// /running page, grouped by engine then by issued date (see
// groupRunningRecords). The dedupe rule (server record wins over the
// same-setup client signal) applies only while the server record is
// actually displayed on that page — once it ages off, the client signal
// reappears.
//
// Server-sourced cards carry a "Server" tag (see SignalCard).
//
// NOTE: there is no server source for Scalping V2 — the history store
// records standard, on-chain, scalping and gold only, so no V2 page
// uses this hook.
//
// Refreshes every 60s. History not configured (or the fetch failing)
// yields an empty list — never a crash, and the page falls back to its
// client-side signals alone.
//
// P/L badge: the snapshot's currentPrice/profitLoss are frozen at
// first-seen (profitLoss 0), so the card badge — which renders only when
// profitLossPercentage is set — would never show. The hook therefore
// refreshes the live mark (currentPrice/profitLoss/profitLossPercentage)
// from /api/binance/prices every 30s, using the same live-mark formula
// SignalGenerator.updateSignal uses for client cards (LONG: price-entry,
// SHORT: entry-price). Only the mark is refreshed — never status, TP
// flags, or levels; those stay the server record's.
//
// Only CURRENT records reach the pages: expired actives are dropped
// (expiresAt, falling back to validUntil) — the store never moves them
// to resolved, so the display layer filters them. See isStillValid.

export type ServerEngine = 'standard' | 'onchain' | 'gold';

export type ServerActiveRecord = {
    id: string;
    pair: string;
    direction: string;
    engine: string;
    issuedAt: string;
    entryPrice?: number;
    stopLoss?: number;
    takeProfit?: number;
    takeProfit1?: number;
    takeProfit2?: number;
    takeProfit3?: number;
    tp1Hit?: boolean;
    tp2Hit?: boolean;
    tp3Hit?: boolean;
    confidence?: number;
    timestamp?: string;
    // Validity window (ISO strings). The store never moves expired
    // actives to resolved, so the display layer filters on these.
    expiresAt?: string;
    validUntil?: string;
    currentPrice?: number;
    // Live P/L mark, refreshed by the hook from live prices — the
    // snapshot's own values are frozen at first-seen (profitLoss 0).
    profitLoss?: number;
    profitLossPercentage?: number;
    marketType?: string;
    signalType?: string;
    timeframe?: string;
    rsi?: number;
    // Live RSI (5m closes, same source as the dashboard's own updater).
    currentRsi?: number;
    macdValue?: number;
    macdSignal?: number;
    isGold?: boolean;
    isScalping?: boolean;
    // Analysis fields, recorded with the signal by the watcher. These
    // MUST be carried through to the card — the display components
    // return null without them (MarketAnalysisDisplay needs
    // marketTrend + marketAnalysis, PredictionDisplay needs
    // nextCandlePrediction, TimeframeDisplay needs timeframeAlignment),
    // so dropping them here used to render SERVER cards with no
    // analysis section at all. All values are the record's own —
    // nothing is computed or invented here.
    marketTrend?: string;
    riskScore?: number;
    marketAnalysis?: string[];
    liquidityZones?: { price: number; type: string; strength: number }[];
    isCounterTrend?: boolean;
    marketCondition?: string;
    newsImpactScore?: number;
    technicalAlignment?: string;
    rationalePoints?: string[];
    volumeVsAverage?: number;
    sentimentScore?: number;
    availableExchanges?: string[];
    nextCandleTime?: string;
    mlPrediction?: MLPrediction;
    detectedPatterns?: CandlestickPattern[];
    timeframeAlignment?: TimeframeAlignment;
    nextCandlePrediction?: NextCandlePrediction;
    predictionConsensus?: PredictionConsensus;
};

function directionKey(direction: string): 'LONG' | 'SHORT' {
    return direction === 'BUY' || direction === 'LONG' ? 'LONG' : 'SHORT';
}

function setupKey(pair: string, direction: string): string {
    return `${pair}::${directionKey(direction)}`;
}

/** Binance symbol for a server record's pair (gold records price on PAXG). */
function liveSymbolFor(record: ServerActiveRecord): string | null {
    if ((record.engine || '').toLowerCase() === 'gold') return 'PAXGUSDT';
    const symbol = (record.pair || '').replace('/', '').replace(/[^A-Za-z0-9]/g, '');
    return symbol || null;
}

/**
 * Live P/L mark at a price — the same formula SignalGenerator.updateSignal
 * uses for client cards (LONG: price-entry, SHORT: entry-price).
 * Returns null when there is no usable entry or price.
 */
function liveMark(record: ServerActiveRecord, price: number): {
    currentPrice: number;
    profitLoss: number;
    profitLossPercentage: number;
} | null {
    const entry = record.entryPrice ?? 0;
    if (!(entry > 0) || !Number.isFinite(price) || price <= 0) return null;
    const profitLoss = directionKey(record.direction) === 'LONG' ? price - entry : entry - price;
    return { currentPrice: price, profitLoss, profitLossPercentage: (profitLoss / entry) * 100 };
}

/**
 * A server record is current only while its validity window is open.
 * The store/watcher never moves expired actives to resolved (they stay
 * status ACTIVE in Redis), so without this the pages would list
 * days-old setups as active. expiresAt wins; validUntil is only the
 * fallback when expiresAt is missing. Records with no validity window
 * at all are kept (old formats).
 */
function isStillValid(record: ServerActiveRecord): boolean {
    const until = record.expiresAt ?? record.validUntil;
    if (!until) return true;
    const ms = new Date(until).getTime();
    if (Number.isNaN(ms)) return true;
    return ms > Date.now();
}

/**
 * Fresh window (DISPLAY only — it never changes a signal's expiry):
 * a server record counts as "fresh" for its engine page while it was
 * issued within the last FRESH_WINDOW_HOURS. After that it leaves the
 * engine page and lives only on the /running page until it expires.
 * One-line change if the owner wants a different window.
 */
export const FRESH_WINDOW_HOURS = 6;

/**
 * True while the record was issued within the fresh window. Records
 * with an unparseable issuedAt are treated as fresh (fail open —
 * show, don't hide).
 */
export function isFreshServerRecord(record: ServerActiveRecord): boolean {
    const ms = new Date(record.issuedAt).getTime();
    if (Number.isNaN(ms)) return true;
    return Date.now() - ms <= FRESH_WINDOW_HOURS * 60 * 60 * 1000;
}

/** Convert one server history record into a card-ready Signal. */
export function serverRecordToSignal(record: ServerActiveRecord): Signal {
    return {
        id: record.id,
        marketType: (record.marketType as MarketType | undefined) ?? MarketType.CRYPTO,
        signalType: (record.signalType as SignalType | undefined) ?? SignalType.FUTURE,
        direction: record.direction as SignalDirection,
        status: SignalStatus.ACTIVE,
        pair: record.pair,
        entryPrice: record.entryPrice ?? 0,
        currentPrice: record.currentPrice ?? record.entryPrice ?? 0,
        availableExchanges: record.availableExchanges,
        stopLoss: record.stopLoss ?? 0,
        takeProfit: record.takeProfit ?? record.takeProfit3 ?? 0,
        takeProfit1: record.takeProfit1,
        takeProfit2: record.takeProfit2,
        takeProfit3: record.takeProfit3,
        tp1Hit: record.tp1Hit,
        tp2Hit: record.tp2Hit,
        tp3Hit: record.tp3Hit,
        confidence: record.confidence ?? 0,
        timestamp: new Date(record.issuedAt),
        expiresAt: record.expiresAt ? new Date(record.expiresAt) : undefined,
        validUntil: record.validUntil ? new Date(record.validUntil) : undefined,
        timeframe: (record.timeframe as Timeframe | undefined) ?? Timeframe.ONE_HOUR,
        nextCandleTime: record.nextCandleTime ? new Date(record.nextCandleTime) : undefined,
        rsi: record.rsi,
        currentRsi: record.currentRsi,
        macdValue: record.macdValue,
        macdSignal: record.macdSignal,
        profitLoss: record.profitLoss,
        profitLossPercentage: record.profitLossPercentage,
        isGold: record.isGold,
        isScalping: record.isScalping,
        isServer: true,
        // Analysis sections: the record already carries the watcher's
        // own values — carry them through so the card renders the same
        // Market Trend / Market Analysis / Liquidation Zones / Next
        // Candle Prediction / Multi-Timeframe sections as a
        // browser-generated signal. Without these the displays return
        // null and the SERVER card shows none of them.
        marketTrend: record.marketTrend,
        riskScore: record.riskScore,
        marketAnalysis: record.marketAnalysis,
        liquidityZones: record.liquidityZones,
        isCounterTrend: record.isCounterTrend,
        marketCondition: (record.marketCondition as MarketCondition | undefined) ?? undefined,
        newsImpactScore: record.newsImpactScore,
        technicalAlignment: (record.technicalAlignment as TechnicalAlignment | undefined) ?? undefined,
        rationalePoints: record.rationalePoints,
        volumeVsAverage: record.volumeVsAverage,
        sentimentScore: record.sentimentScore,
        mlPrediction: record.mlPrediction,
        detectedPatterns: record.detectedPatterns?.map(p => ({
            ...p,
            detectedAt: p.detectedAt ? new Date(p.detectedAt) : new Date(record.issuedAt),
        })),
        timeframeAlignment: record.timeframeAlignment,
        nextCandlePrediction: record.nextCandlePrediction,
        predictionConsensus: record.predictionConsensus,
    };
}

/**
 * Drop client signals whose setup already has a server record — the
 * server record is shown once, with canonical first-seen levels.
 */
export function dedupeClientSignals(client: Signal[], server: ServerActiveRecord[]): Signal[] {
    if (server.length === 0) return client;
    const serverSetups = new Set(server.map(s => setupKey(s.pair, s.direction)));
    return client.filter(s => !serverSetups.has(setupKey(s.pair, s.direction)));
}

/** Client signals (deduped) + server records as cards, server records last.
    Expired server records never reach the list — and never suppress the
    client signal for the same setup (dedupe runs on the valid set only). */
export function mergeServerSignals(client: Signal[], server: ServerActiveRecord[]): Signal[] {
    const valid = server.filter(isStillValid);
    return [...dedupeClientSignals(client, valid), ...valid.map(serverRecordToSignal)];
}

/**
 * Engine-page merge: client signals (deduped) + FRESH server records
 * only. A record older than the fresh window never reaches the list —
 * and never suppresses the client signal for the same setup (dedupe
 * runs on the fresh set only), so the phone's own signal reappears
 * once the server record ages off to the /running page.
 */
export function mergeFreshServerSignals(client: Signal[], server: ServerActiveRecord[]): Signal[] {
    const fresh = server.filter(r => isStillValid(r) && isFreshServerRecord(r));
    return [...dedupeClientSignals(client, fresh), ...fresh.map(serverRecordToSignal)];
}

/** One engine's running signals for one issued date, newest first. */
export type RunningGroup = {
    engine: ServerEngine;
    engineLabel: string;
    /** Local yyyy-mm-dd of the issued date (grouping key). */
    dateKey: string;
    /** Display label, e.g. "7 Dec 2026". */
    dateLabel: string;
    signals: Signal[];
};

const RUNNING_ENGINE_ORDER: ServerEngine[] = ['standard', 'onchain', 'gold'];

const RUNNING_ENGINE_LABELS: Record<ServerEngine, string> = {
    standard: 'Standard',
    onchain: 'On-Chain',
    gold: 'Gold',
};

/** Engine of a record, for grouping (on-chain records are also recognised by their ONCHAIN id prefix). */
function engineOfRecord(record: ServerActiveRecord): ServerEngine | null {
    const token = (record.engine || '').toLowerCase();
    if (token === 'standard' || token === 'onchain' || token === 'gold') return token;
    if (record.id.startsWith('ONCHAIN')) return 'onchain';
    return null;
}

/**
 * Group still-valid server records for the /running page: by engine
 * (Standard, On-Chain, Gold — in that order), then by issued date
 * (newest date first; within a date, newest signal first). Expired
 * records are dropped. Dates use the viewer's local calendar day.
 */
export function groupRunningRecords(records: ServerActiveRecord[]): RunningGroup[] {
    const byEngine = new Map<ServerEngine, Map<string, ServerActiveRecord[]>>();
    for (const rec of records) {
        if (!rec || typeof rec.id !== 'string') continue;
        if (!isStillValid(rec)) continue;
        const engine = engineOfRecord(rec);
        if (!engine) continue;
        const issued = new Date(rec.issuedAt);
        if (Number.isNaN(issued.getTime())) continue;
        const dateKey = `${issued.getFullYear()}-${String(issued.getMonth() + 1).padStart(2, '0')}-${String(issued.getDate()).padStart(2, '0')}`;
        let dates = byEngine.get(engine);
        if (!dates) { dates = new Map(); byEngine.set(engine, dates); }
        let list = dates.get(dateKey);
        if (!list) { list = []; dates.set(dateKey, list); }
        list.push(rec);
    }
    const groups: RunningGroup[] = [];
    for (const engine of RUNNING_ENGINE_ORDER) {
        const dates = byEngine.get(engine);
        if (!dates) continue;
        const keys = [...dates.keys()].sort().reverse(); // newest date first (yyyy-mm-dd sorts lexically)
        for (const dateKey of keys) {
            const list = [...(dates.get(dateKey) ?? [])].sort(
                (a, b) => new Date(b.issuedAt).getTime() - new Date(a.issuedAt).getTime()
            );
            const first = new Date(list[0].issuedAt);
            const dateLabel = first.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
            groups.push({
                engine,
                engineLabel: RUNNING_ENGINE_LABELS[engine],
                dateKey,
                dateLabel,
                signals: list.map(serverRecordToSignal),
            });
        }
    }
    return groups;
}

/** Fetch this engine's still-open server records, refreshed every 60s.
    Pass 'all' for the /running page (all three engines' records).
    `loading` is true only until the FIRST fetch settles (success or
    failure) — refreshes never set it back — so a page can show a real
    loading state on open instead of a blank list. `lastUpdated` is
    when the last successful fetch completed (null if none yet). */
export function useServerActiveSignals(engine: ServerEngine | 'all'): {
    records: ServerActiveRecord[];
    configured: boolean;
    error: boolean;
    loading: boolean;
    lastUpdated: Date | null;
} {
    const [records, setRecords] = useState<ServerActiveRecord[]>([]);
    const [configured, setConfigured] = useState(false);
    const [error, setError] = useState(false);
    const [loading, setLoading] = useState(true);
    const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

    // Last bulk price map, kept so a history refetch can mark fresh
    // records immediately instead of waiting for the next live tick.
    const livePricesRef = useRef<Map<string, number>>(new Map());

    // Refresh the live P/L mark (and the card's current price) for every
    // record from one bulk /api/binance/prices fetch — the same endpoint
    // the dashboard's own price updater uses. Mark only: status, TP
    // flags and levels are never touched here. Failures keep last known
    // values; the list itself is never blanked by this.
    const refreshLiveMarks = useCallback(async () => {
        try {
            const response = await fetch('/api/binance/prices', { signal: AbortSignal.timeout(8000) });
            if (!response.ok) return;
            const data = await response.json();
            const prices = new Map<string, number>();
            for (const [symbol, price] of Object.entries(data.prices ?? {})) {
                const n = Number(price);
                if (Number.isFinite(n)) prices.set(symbol, n);
            }
            if (prices.size === 0) return;
            livePricesRef.current = prices;
            setRecords(prev =>
                prev.map(rec => {
                    const symbol = liveSymbolFor(rec);
                    const price = symbol ? prices.get(symbol) : undefined;
                    const mark = price !== undefined ? liveMark(rec, price) : null;
                    return mark ? { ...rec, ...mark } : rec;
                })
            );
        } catch {
            // Keep last known marks on a failed price fetch.
        }
    }, []);

    useEffect(() => {
        let cancelled = false;

        const load = async () => {
            try {
                const response = await fetch('/api/history', { signal: AbortSignal.timeout(8000) });
                if (!response.ok) throw new Error(`History request failed: ${response.status}`);
                const data = await response.json();
                if (cancelled) return;
                if (!data || data.configured === false || !Array.isArray(data.active)) {
                    setConfigured(false);
                    setLoading(false);
                    return;
                }
                setConfigured(true);
                const mine = (data.active as ServerActiveRecord[]).filter(rec => {
                    if (!rec || typeof rec.id !== 'string') return false;
                    // Only still-valid (current) records reach the pages —
                    // expired actives are never moved to resolved by the
                    // store, so the display layer drops them here.
                    if (!isStillValid(rec)) return false;
                    const token = (rec.engine || '').toLowerCase();
                    // 'all' is the /running page: every engine's records
                    // (scalping excluded — that engine is switched off).
                    if (engine === 'all') {
                        return token === 'standard' || token === 'onchain' || token === 'gold' || rec.id.startsWith('ONCHAIN');
                    }
                    if (engine === 'onchain') return token === 'onchain' || rec.id.startsWith('ONCHAIN');
                    return token === engine;
                });
                const seen = new Set<string>();
                const fresh = mine.filter(rec => {
                    if (seen.has(rec.id)) return false;
                    seen.add(rec.id);
                    return true;
                });
                // Keep the live mark for records still present: the
                // snapshot's currentPrice/profitLoss are frozen at
                // first-seen (profitLoss 0), so re-applying them would
                // blank the badge until the next live tick. Records with
                // no live mark yet get one from the last fetched prices.
                setRecords(prev => {
                    const prevById = new Map(prev.map(r => [r.id, r]));
                    return fresh.map(rec => {
                        const old = prevById.get(rec.id);
                        if (old && old.profitLossPercentage !== undefined) {
                            return {
                                ...rec,
                                currentPrice: old.currentPrice ?? rec.currentPrice,
                                profitLoss: old.profitLoss,
                                profitLossPercentage: old.profitLossPercentage,
                            };
                        }
                        const symbol = liveSymbolFor(rec);
                        const price = symbol ? livePricesRef.current.get(symbol) : undefined;
                        const mark = price !== undefined ? liveMark(rec, price) : null;
                        return mark ? { ...rec, ...mark } : rec;
                    });
                });
                setError(false);
                setLoading(false);
                setLastUpdated(new Date());
                void refreshLiveMarks();
            } catch (err) {
                if (cancelled) return;
                console.error('Server active signals load failed:', err);
                setError(true);
                setLoading(false);
            }
        };

        load();
        const interval = setInterval(load, 60000);
        return () => {
            cancelled = true;
            clearInterval(interval);
        };
    }, [engine, refreshLiveMarks]);

    // Live P/L mark refresh (30s, same cadence as the on-chain/gold
    // pages' own price polling). refreshLiveMarks is useCallback-stable,
    // so this effect is not re-created every render.
    useEffect(() => {
        void refreshLiveMarks();
        const interval = setInterval(refreshLiveMarks, 30000);
        return () => clearInterval(interval);
    }, [refreshLiveMarks]);

    return { records, configured, error, loading, lastUpdated };
}
