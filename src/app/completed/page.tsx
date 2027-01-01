'use client';

import { useEffect, useState } from 'react';
import { Navbar } from '@/components/layout/Navbar';
import { SignalCard } from '@/components/ui/SignalCard';
import { Signal } from '@/lib/signals/types';
import { motion } from 'framer-motion';
import { TrendingUp, Trophy, Target } from 'lucide-react';

type OutcomeFilter = 'all' | 'tp3' | 'tp2' | 'tp1' | 'sl' | 'expired';

// Outcome bucket = furthest TP milestone reached. A signal that banked a TP
// and then stopped out or expired stays in its TP bucket — the TP profit
// was already banked. Only signals with no TP hit at all reach SL/Expired.
// COMPLETED means full TP reached, so it counts as TP3 even if the stored
// tp3Hit flag is missing (defensive; no such record exists in live data).
function classifyOutcome(signal: any): OutcomeFilter | 'other' {
    if (signal.tp3Hit) return 'tp3';
    if (signal.tp2Hit) return 'tp2';
    if (signal.tp1Hit) return 'tp1';
    if (signal.status === 'COMPLETED') return 'tp3';
    if (signal.status === 'STOPPED') return 'sl';
    if (signal.status === 'EXPIRED') return 'expired';
    return 'other';
}

// Blended net P&L (%) for one resolved signal — a display/stat convention
// used ONLY on this page, computed in memory and never written back to
// storage. The engines never close partial positions: TP1/TP2/TP3 are
// milestones only (generator.ts: "TP1/TP2/TP3 are partial milestones
// only; they never close a signal"), and the record's
// profitLossPercentage is the full move to the single exit price
// (SL for STOPPED, TP3 for COMPLETED, last close for EXPIRED — see
// resolve.ts profitLossPercent). That made a TP1-then-SL signal read as
// a full-SL loss even though it banked TP1 first.
// Convention: 30% of the position closes at TP1, 30% more at TP2
// (60% total), the remaining 40% at TP3 — the natural reading of the
// card labels TP1 (30%), TP2 (60%), TP3 (100%). The levels come from
// the record's own stored TP prices, so the engine's level fractions
// (25/65/85 standard, 1/3-2/3-1/1 scalping) do not affect the math.
// Signals with no TP hit keep the record's own P&L.
//   TP1-then-SL: 0.30 x TP1 move - 0.70 x SL distance  (~ -0.61R std)
//   TP2-then-SL: 0.30 x TP1 + 0.30 x TP2 - 0.40 x SL   (~ -0.03R std)
//   Full TP3:    0.30 x TP1 + 0.30 x TP2 + 0.40 x TP3
function blendedProfitPercentage(signal: any): number {
    const recordPnl = signal.profitLossPercentage || 0;
    const entry = signal.entryPrice;
    const sl = signal.stopLoss;
    if (typeof entry !== 'number' || !Number.isFinite(entry) || entry <= 0) return recordPnl;
    if (typeof sl !== 'number' || !Number.isFinite(sl) || sl <= 0) return recordPnl;
    const slDistPct = (Math.abs(sl - entry) / entry) * 100;
    const hasLevel = (p: any) => typeof p === 'number' && Number.isFinite(p) && p > 0;
    const movePct = (price: any) => hasLevel(price) ? (Math.abs(price - entry) / entry) * 100 : 0;
    if (signal.tp3Hit && hasLevel(signal.takeProfit3)) {
        return 0.30 * movePct(signal.takeProfit1) + 0.30 * movePct(signal.takeProfit2) + 0.40 * movePct(signal.takeProfit3);
    }
    if (signal.tp2Hit && hasLevel(signal.takeProfit2)) {
        return 0.30 * movePct(signal.takeProfit1) + 0.30 * movePct(signal.takeProfit2) - 0.40 * slDistPct;
    }
    if (signal.tp1Hit && hasLevel(signal.takeProfit1)) {
        return 0.30 * movePct(signal.takeProfit1) - 0.70 * slDistPct;
    }
    return recordPnl;
}

// Apply the blended P&L to in-memory copies only. The stored records
// (localStorage and the server) keep the engine's realised P&L.
const withBlendedPnl = (signals: any[]) =>
    signals.map((s: any) => ({ ...s, profitLossPercentage: blendedProfitPercentage(s) }));

export default function CompletedSignalsPage() {
    const [completedSignals, setCompletedSignals] = useState<(Signal & { completedAt: string; uniqueKey?: string })[]>([]);
    const [mounted, setMounted] = useState(false);
    const [activeFilter, setActiveFilter] = useState<'all' | 'standard' | 'scalping' | 'onchain'>('all');
    const [activeOutcome, setActiveOutcome] = useState<OutcomeFilter>('all');

    useEffect(() => {
        setMounted(true);
    }, []);

    useEffect(() => {
        if (!mounted) return;

        // Dedupe by ID, backfill display-only TP levels, sort by completion.
        const normalize = (signals: any[]) => {
            const uniqueSignalsMap = new Map<string, any>();
            signals.forEach((signal: any) => {
                uniqueSignalsMap.set(signal.id, signal);
            });
            const uniqueSignals = Array.from(uniqueSignalsMap.values());
            const migratedSignals = uniqueSignals.map((signal: any, index: number) => {
                // Backfill missing partial-TP LEVELS for display only.
                // Hit flags are NEVER fabricated: a stored record's
                // tp1Hit/tp2Hit/tp3Hit are shown exactly as recorded.
                if (!signal.takeProfit1 || !signal.takeProfit2 || !signal.takeProfit3) {
                    const isBuyOrLong = signal.direction === 'BUY' || signal.direction === 'LONG';
                    if (isBuyOrLong) {
                        const tpDistance = signal.takeProfit - signal.entryPrice;
                        signal.takeProfit1 = signal.entryPrice + (tpDistance * 0.30);
                        signal.takeProfit2 = signal.entryPrice + (tpDistance * 0.60);
                        signal.takeProfit3 = signal.takeProfit;
                    } else {
                        const tpDistance = signal.entryPrice - signal.takeProfit;
                        signal.takeProfit1 = signal.entryPrice - (tpDistance * 0.30);
                        signal.takeProfit2 = signal.entryPrice - (tpDistance * 0.60);
                        signal.takeProfit3 = signal.takeProfit;
                    }
                }

                // Generate unique key (deterministic to avoid hydration mismatch)
                const timestamp = signal.completedAt || new Date().toISOString();
                signal.uniqueKey = `signal-${signal.id}-${index}-${timestamp.replace(/[:.]/g, '')}`;

                return signal;
            });

            // Sort by completion date
            migratedSignals.sort((a: any, b: any) => {
                const dateA = new Date(a.completedAt || 0).getTime();
                const dateB = new Date(b.completedAt || 0).getTime();
                return dateB - dateA;
            });
            return migratedSignals;
        };

        // Load completed signals from localStorage (this browser only)
        let localSignals: any[] = [];
        const saved = localStorage.getItem('completedSignals');
        if (saved) {
            try {
                const signals = JSON.parse(saved);
                localSignals = normalize(signals);
                setCompletedSignals(withBlendedPnl(localSignals));
                localStorage.setItem('completedSignals', JSON.stringify(localSignals));
            } catch (error) {
                console.error('Error loading completed signals:', error);
                setCompletedSignals([]);
            }
        }

        // Merge the server-side history (every visitor, recorded on the
        // server): server records win on id conflict; local-only entries
        // are kept. The merged list is shown only - it is never written
        // back to localStorage. A failed fetch leaves local entries alone.
        fetch('/api/history')
            .then(res => (res.ok ? res.json() : null))
            .then(data => {
                const serverSignals = data && Array.isArray(data.signals) ? data.signals : [];
                if (serverSignals.length === 0) return;
                const merged = new Map<string, any>();
                for (const s of localSignals) merged.set(s.id, s);
                for (const s of serverSignals) merged.set(s.id, s);
                setCompletedSignals(withBlendedPnl(normalize(Array.from(merged.values()))));
            })
            .catch(() => undefined);
    }, [mounted]);

    // Filter signals based on active filter
    const filteredSignals = activeFilter === 'scalping'
        ? completedSignals.filter((s: any) => s.isScalping === true)
        : activeFilter === 'onchain'
            ? completedSignals.filter((s: any) => s.id.startsWith('ONCHAIN') || s.id.startsWith('CORR'))
            : activeFilter === 'standard'
                ? completedSignals.filter((s: any) =>
                    s.isScalping !== true &&
                    !s.id.startsWith('ONCHAIN') &&
                    !s.id.startsWith('CORR')
                )
                : completedSignals;

    // Outcome buckets, counted on the engine-filtered list so the two
    // filters combine: tab counts always reflect the current engine view.
    const outcomeCounts: Record<OutcomeFilter, number> = {
        all: filteredSignals.length,
        tp3: 0,
        tp2: 0,
        tp1: 0,
        sl: 0,
        expired: 0,
    };
    filteredSignals.forEach((s: any) => {
        const outcome = classifyOutcome(s);
        if (outcome !== 'other') outcomeCounts[outcome] += 1;
    });

    // Outcome filter applies on top of the engine filter; both apply at once.
    // 'All' always shows everything the engine filter shows — no signal
    // can vanish from it.
    const displaySignals = activeOutcome === 'all'
        ? filteredSignals
        : filteredSignals.filter((s: any) => classifyOutcome(s) === activeOutcome);

    // Separate signals by type for 'All' filter
    const standardSignals = displaySignals.filter((s: any) =>
        s.isScalping !== true &&
        !s.id.startsWith('ONCHAIN') &&
        !s.id.startsWith('CORR')
    );
    const scalpingSignals = displaySignals.filter((s: any) => s.isScalping === true);
    const onchainSignals = displaySignals.filter((s: any) =>
        s.id.startsWith('ONCHAIN') || s.id.startsWith('CORR')
    );

    // Group signals by date for each type
    const groupByDate = (signals: any[]) => {
        return signals.reduce((groups: any, signal) => {
            const date = new Date(signal.completedAt).toLocaleDateString('en-US', {
                year: 'numeric',
                month: 'long',
                day: 'numeric'
            });
            if (!groups[date]) {
                groups[date] = [];
            }
            groups[date].push(signal);
            return groups;
        }, {});
    };

    const standardGroupedByDate = groupByDate(standardSignals);
    const scalpingGroupedByDate = groupByDate(scalpingSignals);
    const onchainGroupedByDate = groupByDate(onchainSignals);

    // Calculate stats for the currently filtered view (engine + outcome).
    // The stat cards above the list are the summary strip for that view:
    // count, total P&L %, and win share all follow both filters.
    // P&L here is the BLENDED net (see blendedProfitPercentage): a
    // TP1/TP2-then-SL signal counts its banked TP portion, not the full
    // SL move. Profitable = blended net > 0, and Win Rate is simply
    // Profitable / Total in this view — the same definition on both
    // cards, so they can never disagree (an Expired tab with 1
    // profitable signal shows 100.0%, not 0.0%). Rates use proper
    // 1-decimal rounding, never truncation.
    const profitableSignals = displaySignals.filter(s => (s.profitLossPercentage || 0) > 0);
    // Total Profit excludes the Expired bucket (owner rule, 2027-01-01):
    // a signal that expired with no TP hit has nothing to do with the
    // total. Only TP1/TP2/TP3-hit signals and SL losses count toward it.
    // Total Completed, Profitable and Win Rate still include Expired —
    // only this sum changes. On the Expired tab itself every signal is
    // excluded, so Total Profit reads 0.00% there.
    const totalProfit = displaySignals.reduce(
        (sum, s) => classifyOutcome(s) === 'expired' ? sum : sum + (s.profitLossPercentage || 0),
        0
    );
    const avgProfit = displaySignals.length > 0 ? totalProfit / displaySignals.length : 0;
    const winRate = displaySignals.length > 0 ? (profitableSignals.length / displaySignals.length) * 100 : 0;

    if (!mounted) {
        return null; // Prevent hydration mismatch
    }

    return (
        <div className="min-h-screen bg-background">
            <Navbar />

            <div className="container mx-auto px-4 py-8">
                {/* Stats Cards */}
                <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-8">
                    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 }} className="glass rounded-lg p-4">
                        <div className="flex items-center gap-2 mb-2">
                            <Target className="w-4 h-4 text-primary" />
                            <span className="text-sm text-muted-foreground">Total Completed</span>
                        </div>
                        <div className="text-2xl font-bold">{displaySignals.length}</div>
                    </motion.div>

                    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }} className="glass rounded-lg p-4">
                        <div className="flex items-center gap-2 mb-2">
                            <TrendingUp className="w-4 h-4 text-success" />
                            <span className="text-sm text-muted-foreground">Profitable</span>
                        </div>
                        <div className="text-2xl font-bold text-success">{profitableSignals.length}</div>
                    </motion.div>

                    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.3 }} className="glass rounded-lg p-4">
                        <div className="flex items-center gap-2 mb-2">
                            <Trophy className="w-4 h-4 text-primary" />
                            <span className="text-sm text-muted-foreground">Win Rate</span>
                        </div>
                        <div className="text-2xl font-bold">{winRate.toFixed(1)}%</div>
                    </motion.div>

                    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.4 }} className="glass rounded-lg p-4">
                        <div className="flex items-center gap-2 mb-2">
                            <TrendingUp className="w-4 h-4 text-primary" />
                            <span className="text-sm text-muted-foreground">Total Profit</span>
                        </div>
                        <div className={`text-2xl font-bold ${totalProfit >= 0 ? 'text-success' : 'text-danger'}`}>
                            {totalProfit > 0 ? '+' : ''}{totalProfit.toFixed(2)}%
                        </div>
                    </motion.div>
                </div>

                {/* Filter Buttons */}
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.5 }}
                    className="flex flex-wrap gap-3 mb-8"
                >
                    {/* All Button */}
                    <button
                        onClick={() => setActiveFilter('all')}
                        className={`px-6 py-3 rounded-lg font-semibold transition-all ${activeFilter === 'all'
                            ? 'bg-primary text-primary-foreground shadow-lg scale-105'
                            : 'bg-secondary text-secondary-foreground hover:bg-secondary/80'
                            }`}
                    >
                        <Trophy className="w-4 h-4 inline mr-2" />
                        All
                    </button>

                    {/* Standard Button */}
                    <button
                        onClick={() => setActiveFilter('standard')}
                        className={`px-6 py-3 rounded-lg font-semibold transition-all ${activeFilter === 'standard'
                            ? 'bg-blue-500 text-white shadow-lg scale-105'
                            : 'bg-secondary text-secondary-foreground hover:bg-secondary/80'
                            }`}
                    >
                        <TrendingUp className="w-4 h-4 inline mr-2" />
                        Standard
                    </button>

                    {/* Scalping Button */}
                    <button
                        onClick={() => setActiveFilter('scalping')}
                        className={`px-6 py-3 rounded-lg font-semibold transition-all ${activeFilter === 'scalping'
                            ? 'bg-green-500 text-white shadow-lg scale-105'
                            : 'bg-secondary text-secondary-foreground hover:bg-secondary/80'
                            }`}
                    >
                        <Target className="w-4 h-4 inline mr-2" />
                        Scalping
                    </button>

                    {/* On-Chain Button */}
                    <button
                        onClick={() => setActiveFilter('onchain')}
                        className={`px-6 py-3 rounded-lg font-semibold transition-all ${activeFilter === 'onchain'
                            ? 'bg-orange-500 text-white shadow-lg scale-105'
                            : 'bg-secondary text-secondary-foreground hover:bg-secondary/80'
                            }`}
                    >
                        <TrendingUp className="w-4 h-4 inline mr-2" />
                        On-Chain
                    </button>
                </motion.div>

                {/* Outcome Filter Tabs — combine with the engine filter above */}
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.55 }}
                    className="flex flex-wrap items-center gap-2 mb-8"
                >
                    <span className="text-sm text-muted-foreground mr-1">Outcome:</span>
                    {([
                        { key: 'all', label: 'All', activeClass: 'bg-primary text-primary-foreground shadow-lg scale-105' },
                        { key: 'tp3', label: 'TP3', activeClass: 'bg-green-500 text-white shadow-lg scale-105' },
                        { key: 'tp2', label: 'TP2', activeClass: 'bg-emerald-500 text-white shadow-lg scale-105' },
                        { key: 'tp1', label: 'TP1', activeClass: 'bg-blue-500 text-white shadow-lg scale-105' },
                        { key: 'sl', label: 'SL', activeClass: 'bg-red-500 text-white shadow-lg scale-105' },
                        { key: 'expired', label: 'Expired', activeClass: 'bg-zinc-500 text-white shadow-lg scale-105' },
                    ] as { key: OutcomeFilter; label: string; activeClass: string }[]).map((tab) => (
                        <button
                            key={tab.key}
                            onClick={() => setActiveOutcome(tab.key)}
                            className={`px-4 py-2 rounded-lg text-sm font-semibold transition-all ${activeOutcome === tab.key
                                ? tab.activeClass
                                : 'bg-secondary text-secondary-foreground hover:bg-secondary/80'
                                }`}
                        >
                            {tab.label} ({outcomeCounts[tab.key]})
                        </button>
                    ))}
                </motion.div>

                {/* Signals Sections */}
                {/* Signals Display */}
                {displaySignals.length > 0 ? (
                    activeFilter === 'all' ? (
                        // For 'All' filter: Show all signals mixed by date without section headings
                        <div className="space-y-8">
                            {Object.entries(groupByDate(displaySignals)).map(([date, signals]: [string, any]) => (
                                <div key={`all-${date}`}>
                                    <h3 className="text-lg font-semibold mb-4 text-primary/70">{date}</h3>
                                    <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
                                        {signals.map((signal: any) => (
                                            <motion.div
                                                key={signal.uniqueKey}
                                                initial={{ opacity: 0, y: 20 }}
                                                animate={{ opacity: 1, y: 0 }}
                                            >
                                                <SignalCard signal={signal} showChart />
                                            </motion.div>
                                        ))}
                                    </div>
                                </div>
                            ))}
                        </div>
                    ) : (
                        // For specific filters: Show with section headings
                        <div className="space-y-12">
                            {/* Standard Signals Section */}
                            {activeFilter === 'standard' && standardSignals.length > 0 && (
                                <div>
                                    <div className="flex items-center gap-3 mb-6">
                                        <div className="p-2 rounded-lg bg-blue-500/10 border border-blue-500/30">
                                            <TrendingUp className="w-6 h-6 text-blue-500" />
                                        </div>
                                        <div>
                                            <h2 className="text-2xl font-bold text-blue-500">Standard Signals</h2>
                                            <p className="text-sm text-muted-foreground">Medium-term trading signals</p>
                                        </div>
                                    </div>
                                    <div className="space-y-8">
                                        {Object.entries(standardGroupedByDate).map(([date, signals]: [string, any]) => (
                                            <div key={`standard-${date}`}>
                                                <h3 className="text-lg font-semibold mb-4 text-blue-500/70">{date}</h3>
                                                <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
                                                    {signals.map((signal: any) => (
                                                        <motion.div
                                                            key={signal.uniqueKey}
                                                            initial={{ opacity: 0, y: 20 }}
                                                            animate={{ opacity: 1, y: 0 }}
                                                        >
                                                            <SignalCard signal={signal} showChart />
                                                        </motion.div>
                                                    ))}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* Scalping Signals Section */}
                            {activeFilter === 'scalping' && scalpingSignals.length > 0 && (
                                <div>
                                    <div className="flex items-center gap-3 mb-6">
                                        <div className="p-2 rounded-lg bg-yellow-500/10 border border-yellow-500/30">
                                            <span className="text-2xl">⚡</span>
                                        </div>
                                        <div>
                                            <h2 className="text-2xl font-bold text-yellow-500">Scalping Signals</h2>
                                            <p className="text-sm text-muted-foreground">Quick profit targets (1-3%)</p>
                                        </div>
                                    </div>
                                    <div className="space-y-8">
                                        {Object.entries(scalpingGroupedByDate).map(([date, signals]: [string, any]) => (
                                            <div key={`scalping-${date}`}>
                                                <h3 className="text-lg font-semibold mb-4 text-yellow-500/70">{date}</h3>
                                                <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
                                                    {signals.map((signal: any) => (
                                                        <motion.div
                                                            key={signal.uniqueKey}
                                                            initial={{ opacity: 0, y: 20 }}
                                                            animate={{ opacity: 1, y: 0 }}
                                                        >
                                                            <SignalCard signal={signal} showChart />
                                                        </motion.div>
                                                    ))}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* On-Chain Signals Section */}
                            {activeFilter === 'onchain' && onchainSignals.length > 0 && (
                                <div>
                                    <div className="flex items-center gap-3 mb-6">
                                        <div className="p-2 rounded-lg bg-orange-500/10 border border-orange-500/30">
                                            <Trophy className="w-6 h-6 text-orange-500" />
                                        </div>
                                        <div>
                                            <h2 className="text-2xl font-bold text-orange-500">On-Chain Signals</h2>
                                            <p className="text-sm text-muted-foreground">Whale movement signals</p>
                                        </div>
                                    </div>
                                    <div className="space-y-8">
                                        {Object.entries(onchainGroupedByDate).map(([date, signals]: [string, any]) => (
                                            <div key={`onchain-${date}`}>
                                                <h3 className="text-lg font-semibold mb-4 text-orange-500/70">{date}</h3>
                                                <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
                                                    {signals.map((signal: any) => (
                                                        <motion.div
                                                            key={signal.uniqueKey}
                                                            initial={{ opacity: 0, y: 20 }}
                                                            animate={{ opacity: 1, y: 0 }}
                                                        >
                                                            <SignalCard signal={signal} showChart />
                                                        </motion.div>
                                                    ))}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    )
                ) : (
                    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="text-center py-16">
                        <Trophy className="w-16 h-16 mx-auto mb-4 text-muted-foreground opacity-50" />
                        <h3 className="text-xl font-semibold mb-2">{completedSignals.length === 0 ? 'No Completed Signals Yet' : 'No Signals In This Outcome Yet'}</h3>
                        <p className="text-muted-foreground">
                            {completedSignals.length === 0
                                ? 'Signals that hit their Take Profit targets will appear here'
                                : 'Try another outcome tab or engine filter'}
                        </p>
                    </motion.div>
                )}
            </div>
        </div>
    );
}
