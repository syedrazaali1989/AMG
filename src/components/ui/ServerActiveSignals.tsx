'use client';

import { useEffect, useState } from 'react';

// Server-side active signals, read from /api/history. The dashboard's own
// lists are per-browser (localStorage) and only ever show signals this
// browser generated while the app was open. The server watcher runs 24/7
// and records every signal it sees in Redis — those live here, and this
// section is the only place in the app that shows them.
//
// Refreshes every 60s on the dashboard. History not configured (or the
// fetch failing before any data arrives) hides the section instead of
// breaking the page; a later failure keeps the last good data.
type ServerActiveSignal = {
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
    isGold?: boolean;
    isScalping?: boolean;
};

function engineLabel(signal: ServerActiveSignal): string {
    const engine = (signal.engine || '').toLowerCase();
    if (engine === 'onchain' || signal.id.startsWith('ONCHAIN')) return 'On-Chain';
    if (engine === 'gold' || signal.isGold) return 'Gold';
    if (engine === 'scalping' || signal.isScalping) return 'Scalping';
    return 'Standard';
}

function formatPrice(value?: number): string {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
    return value.toLocaleString('en-US', { maximumFractionDigits: 6 });
}

function formatIssuedAt(issuedAt: string): string {
    const date = new Date(issuedAt);
    if (Number.isNaN(date.getTime())) return issuedAt;
    return date.toLocaleString();
}

export function ServerActiveSignals() {
    const [active, setActive] = useState<ServerActiveSignal[] | null>(null);
    const [loadError, setLoadError] = useState(false);

    useEffect(() => {
        let cancelled = false;

        const load = async () => {
            try {
                const response = await fetch('/api/history', { signal: AbortSignal.timeout(8000) });
                if (!response.ok) throw new Error(`History request failed: ${response.status}`);
                const data = await response.json();
                if (cancelled) return;
                // Not configured (or an unexpected shape): hide the section.
                if (!data || data.configured === false || !Array.isArray(data.active)) {
                    setActive(null);
                    return;
                }
                const seen = new Set<string>();
                const unique = (data.active as ServerActiveSignal[]).filter(s => {
                    if (!s || typeof s.id !== 'string' || seen.has(s.id)) return false;
                    seen.add(s.id);
                    return true;
                });
                setActive(unique);
                setLoadError(false);
            } catch (error) {
                if (cancelled) return;
                console.error('Server active signals load failed:', error);
                setLoadError(true);
            }
        };

        load();
        const interval = setInterval(load, 60000);
        return () => {
            cancelled = true;
            clearInterval(interval);
        };
    }, []);

    // Not loaded yet, or history not configured: no section at all.
    if (active === null && !loadError) return null;

    return (
        <section className="mt-10">
            <h2 className="text-xl md:text-2xl font-bold mb-1">
                Server Active Signals{active !== null ? ` (${active.length})` : ''}
            </h2>
            <p className="text-sm text-muted-foreground mb-4">
                Ye signals server par active hain — app ki apni (browser) list se alag.
            </p>

            {loadError && active === null ? (
                <div className="glass rounded-lg p-6 text-center text-sm text-muted-foreground">
                    Server signals abhi load nahi ho sake — thodi der mein dobara try karein.
                </div>
            ) : active !== null && active.length === 0 ? (
                <div className="glass rounded-lg p-6 text-center text-sm text-muted-foreground">
                    No server active signals right now
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {(active ?? []).map(signal => {
                        const isLong = signal.direction === 'LONG' || signal.direction === 'BUY';
                        return (
                            <div key={signal.id} className="glass rounded-xl p-4">
                                <div className="flex items-center justify-between gap-2 mb-3">
                                    <div className="flex items-center gap-2 min-w-0">
                                        <span className="font-bold truncate">{signal.pair}</span>
                                        <span
                                            className={`shrink-0 px-2 py-0.5 rounded text-xs font-bold border ${
                                                isLong
                                                    ? 'text-green-400 border-green-500/50 bg-green-500/10'
                                                    : 'text-red-400 border-red-500/50 bg-red-500/10'
                                            }`}
                                        >
                                            {isLong ? 'LONG' : 'SHORT'}
                                        </span>
                                    </div>
                                    <span className="shrink-0 px-2 py-0.5 rounded text-xs font-bold bg-primary/10 text-primary border border-primary/30">
                                        {engineLabel(signal)}
                                    </span>
                                </div>
                                <div className="grid grid-cols-3 gap-2 text-sm">
                                    <div>
                                        <div className="text-xs text-muted-foreground">Entry</div>
                                        <div className="font-bold">{formatPrice(signal.entryPrice)}</div>
                                    </div>
                                    <div>
                                        <div className="text-xs text-muted-foreground">Stop Loss</div>
                                        <div className="font-bold text-red-400">{formatPrice(signal.stopLoss)}</div>
                                    </div>
                                    <div>
                                        <div className="text-xs text-muted-foreground">TP1</div>
                                        <div className="font-bold text-green-400">{formatPrice(signal.takeProfit1 ?? signal.takeProfit)}</div>
                                    </div>
                                    <div>
                                        <div className="text-xs text-muted-foreground">TP2</div>
                                        <div className="font-bold text-green-400">{formatPrice(signal.takeProfit2)}</div>
                                    </div>
                                    <div>
                                        <div className="text-xs text-muted-foreground">TP3</div>
                                        <div className="font-bold text-green-400">{formatPrice(signal.takeProfit3 ?? signal.takeProfit)}</div>
                                    </div>
                                    <div>
                                        <div className="text-xs text-muted-foreground">Issued</div>
                                        <div className="font-bold text-xs leading-5">{formatIssuedAt(signal.issuedAt)}</div>
                                    </div>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </section>
    );
}
