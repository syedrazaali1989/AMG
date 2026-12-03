'use client';

import { useState, useEffect, useCallback } from 'react';
import { Navbar } from '@/components/layout/Navbar';
import { SignalList } from '@/components/ui/SignalList';
import { StatsCard } from '@/components/ui/StatsCard';
import { Signal, SignalDirection } from '@/lib/signals/types';
import { SignalDirectionFilter } from '@/components/ui/SignalDirectionFilter';
import { TrendingUp, Target, Activity, Award, RefreshCw } from 'lucide-react';

/**
 * Scalping page (5m candles, 15-60 minute targets) — SIGNALS DISABLED
 * (2026-12-01, owner decision): the old scalping engine was backtested
 * on 90 days (27,992 trades, 11.3% win rate) and did not perform.
 * /api/scalping/signals returns an empty list with disabled:true; this
 * page shows the disabled notice and the verified completed-signals
 * history stays visible at /scalping/completed.
 */
export default function ScalpingPage() {
    const [signals, setSignals] = useState<Signal[]>([]);
    const [isLoading, setIsLoading] = useState(false);
    const [dataUnavailable, setDataUnavailable] = useState(false);
    const [lastScan, setLastScan] = useState<string | null>(null);
    const [pairsScanned, setPairsScanned] = useState<number | null>(null);
    const [selectedDirections, setSelectedDirections] = useState<SignalDirection[]>([
        SignalDirection.LONG,
        SignalDirection.SHORT
    ]);

    const fetchSignals = useCallback(async () => {
        setIsLoading(true);
        try {
            const response = await fetch('/api/scalping/signals');
            if (!response.ok) {
                setDataUnavailable(true);
                return;
            }
            const data = await response.json();
            setDataUnavailable(false);
            setLastScan(data.generatedAt ?? null);
            setPairsScanned(typeof data.pairsScanned === 'number' ? data.pairsScanned : null);
            const incoming: Signal[] = (data.signals ?? []).map((s: Signal) => ({
                ...s,
                timestamp: new Date(s.timestamp),
                expiresAt: s.expiresAt ? new Date(s.expiresAt) : undefined
            }));
            setSignals(incoming);
        } catch {
            setDataUnavailable(true);
        } finally {
            setIsLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchSignals();
        // No auto-refresh: scalping signals are disabled (2026-12-01),
        // so there is nothing new to scan for. The Rescan button still
        // re-fetches the (empty) disabled payload.
    }, [fetchSignals]);

    // Calculate stats
    const filteredSignals = signals.filter(signal =>
        selectedDirections.includes(signal.direction)
    );

    const stats = {
        totalSignals: filteredSignals.length,
        activeSignals: filteredSignals.filter(s => s.status === 'ACTIVE').length,
        completedSignals: filteredSignals.filter(s => s.tp2Hit || s.tp3Hit).length,
        avgProfit: filteredSignals.reduce((acc, s) => acc + (s.profitLossPercentage || 0), 0) / (filteredSignals.length || 1)
    };

    return (
        <div className="min-h-screen bg-background">
            <Navbar />

            <div className="container mx-auto px-4 py-8">
                {/* Signals disabled notice */}
                <div className="max-w-3xl mx-auto mb-8">
                    <div className="bg-yellow-500/10 border border-yellow-500/30 rounded-lg px-6 py-4 text-center">
                        <p className="text-yellow-200 font-semibold mb-1">Scalping signals are disabled</p>
                        <p className="text-sm text-muted-foreground">
                            Scalping signals were backtested on 90 days of market data (27,992 trades,
                            11.3% win rate) and did not perform, so they are disabled. Past scalping
                            signals remain visible in the{' '}
                            <a href="/scalping/completed" className="text-yellow-200 underline">completed history</a>.
                            This page is market information only, not trading advice.
                        </p>
                    </div>
                </div>

                {/* Signal Direction Filter */}
                <div className="mb-6">
                    <SignalDirectionFilter
                        selectedDirections={selectedDirections}
                        onDirectionsChange={setSelectedDirections}
                    />
                </div>

                {/* Stats */}
                <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-8">
                    <StatsCard title="Total Signals" value={stats.totalSignals} icon={TrendingUp} />
                    <StatsCard title="Active Signals" value={stats.activeSignals} icon={Activity} />
                    <StatsCard
                        title="Completed"
                        value={stats.completedSignals}
                        icon={Award}
                        trend={{ value: (stats.completedSignals / (stats.totalSignals || 1)) * 100, isPositive: true }}
                    />
                    <StatsCard
                        title="Avg Profit"
                        value={`${stats.avgProfit.toFixed(2)}%`}
                        icon={Target}
                        trend={{ value: stats.avgProfit, isPositive: stats.avgProfit > 0 }}
                    />
                </div>

                {/* Rescan */}
                <div className="flex items-center justify-between mb-6">
                    <p className="text-sm text-muted-foreground">
                        {pairsScanned !== null ? `${pairsScanned} pairs scanned` : ''}
                        {lastScan ? ` • scan at ${new Date(lastScan).toLocaleTimeString()}` : ''}
                    </p>
                    <button
                        onClick={fetchSignals}
                        disabled={isLoading}
                        className="px-4 py-2 rounded-lg font-semibold bg-gradient-primary text-white hover:shadow-lg transition-all disabled:opacity-50 flex items-center gap-2"
                    >
                        <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
                        Rescan
                    </button>
                </div>

                {/* Loading or Signals List */}
                {dataUnavailable ? (
                    <div className="glass rounded-lg p-12 text-center">
                        <div className="space-y-4">
                            <div className="text-2xl font-bold text-danger">Live Data Unavailable</div>
                            <div className="text-muted-foreground">
                                Live market data could not be loaded, so no signals are shown.
                                Signals are never generated from simulated prices - please try again shortly.
                            </div>
                        </div>
                    </div>
                ) : isLoading && signals.length === 0 ? (
                    <div className="text-center py-12">
                        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-500 mx-auto mb-4"></div>
                        <p className="text-muted-foreground">Scanning pairs...</p>
                    </div>
                ) : signals.length === 0 ? (
                    <div className="glass rounded-lg p-12 text-center">
                        <div className="text-xl font-bold mb-2">No scalping signals — disabled</div>
                        <div className="text-muted-foreground">
                            Scalping signal generation is switched off (see the notice above).
                            Past scalping signals remain in the{' '}
                            <a href="/scalping/completed" className="underline">completed history</a>.
                        </div>
                    </div>
                ) : (
                    <SignalList signals={filteredSignals} showCharts />
                )}
            </div>
        </div>
    );
}
