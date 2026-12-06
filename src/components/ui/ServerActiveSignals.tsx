'use client';

import { useEffect, useState } from 'react';
import {
    MarketType,
    SignalType,
    SignalStatus,
    Timeframe,
    type Signal,
    type SignalDirection,
} from '@/lib/signals/types';

// Server-side active signals, read from /api/history.
//
// The dashboard's and the engine pages' own lists are per-browser
// (localStorage) and only ever show signals this browser generated while
// the app was open. The server watcher runs 24/7 and records every signal
// it sees in Redis — those records are the "server" signals. Each engine
// page merges its own engine's server records into the list it already
// shows (client signals first, server records after), deduped by
// engine+pair+direction so the same setup never appears twice — the server
// record wins, its first-seen entry/SL/TP are canonical. Server-sourced
// cards carry a "Server" tag (see SignalCard).
//
// There is deliberately NO separate "Server Active" section anywhere:
// the signals appear on their own engine's page, inline with the rest.
//
// NOTE: there is no server source for Scalping V2 — the history store
// records standard, on-chain, scalping and gold only, so no V2 page
// uses this hook.
//
// Refreshes every 60s. History not configured (or the fetch failing)
// yields an empty list — never a crash, and the page falls back to its
// client-side signals alone.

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
    confidence?: number;
    timestamp?: string;
    currentPrice?: number;
    marketType?: string;
    signalType?: string;
    timeframe?: string;
    rsi?: number;
    isGold?: boolean;
    isScalping?: boolean;
};

function directionKey(direction: string): 'LONG' | 'SHORT' {
    return direction === 'BUY' || direction === 'LONG' ? 'LONG' : 'SHORT';
}

function setupKey(pair: string, direction: string): string {
    return `${pair}::${directionKey(direction)}`;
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
        stopLoss: record.stopLoss ?? 0,
        takeProfit: record.takeProfit ?? record.takeProfit3 ?? 0,
        takeProfit1: record.takeProfit1,
        takeProfit2: record.takeProfit2,
        takeProfit3: record.takeProfit3,
        confidence: record.confidence ?? 0,
        timestamp: new Date(record.issuedAt),
        timeframe: (record.timeframe as Timeframe | undefined) ?? Timeframe.ONE_HOUR,
        rsi: record.rsi,
        isGold: record.isGold,
        isScalping: record.isScalping,
        isServer: true,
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

/** Client signals (deduped) + server records as cards, server records last. */
export function mergeServerSignals(client: Signal[], server: ServerActiveRecord[]): Signal[] {
    return [...dedupeClientSignals(client, server), ...server.map(serverRecordToSignal)];
}

/** Fetch this engine's still-open server records, refreshed every 60s. */
export function useServerActiveSignals(engine: ServerEngine): {
    records: ServerActiveRecord[];
    configured: boolean;
    error: boolean;
} {
    const [records, setRecords] = useState<ServerActiveRecord[]>([]);
    const [configured, setConfigured] = useState(false);
    const [error, setError] = useState(false);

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
                    return;
                }
                setConfigured(true);
                const mine = (data.active as ServerActiveRecord[]).filter(rec => {
                    if (!rec || typeof rec.id !== 'string') return false;
                    const token = (rec.engine || '').toLowerCase();
                    if (engine === 'onchain') return token === 'onchain' || rec.id.startsWith('ONCHAIN');
                    return token === engine;
                });
                const seen = new Set<string>();
                setRecords(
                    mine.filter(rec => {
                        if (seen.has(rec.id)) return false;
                        seen.add(rec.id);
                        return true;
                    })
                );
                setError(false);
            } catch (err) {
                if (cancelled) return;
                console.error('Server active signals load failed:', err);
                setError(true);
            }
        };

        load();
        const interval = setInterval(load, 60000);
        return () => {
            cancelled = true;
            clearInterval(interval);
        };
    }, [engine]);

    return { records, configured, error };
}
