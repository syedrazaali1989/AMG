'use client';

import { useMemo } from 'react';
import { Navbar } from '@/components/layout/Navbar';
import { SignalList } from '@/components/ui/SignalList';
import { StatsCard } from '@/components/ui/StatsCard';
import { useServerActiveSignals, groupRunningRecords } from '@/components/ui/ServerActiveSignals';
import { Activity, Clock } from 'lucide-react';

// Running signals — the ones still open after their fresh window.
//
// Fresh signals (issued within the last 6h — see FRESH_WINDOW_HOURS)
// stay on their own engine's page (Standard, On-Chain, Gold). Once a
// signal ages past that window it leaves the engine page and lives
// ONLY here, until it resolves or expires. New and running signals are
// never merged into one list (owner decision 2026-12-07).
//
// Grouped by engine (Standard, On-Chain, Gold — in that order), then by
// issued date (newest first). Cards carry the "Server" tag and the live
// P/L badge, same as on the engine pages.

export default function RunningPage() {
    const server = useServerActiveSignals('all');
    const groups = useMemo(() => groupRunningRecords(server.records), [server.records]);
    const total = useMemo(() => groups.reduce((n, g) => n + g.signals.length, 0), [groups]);

    return (
        <div className="min-h-screen bg-background">
            <Navbar />
            <div className="container mx-auto px-4 py-8">
                {/* Stats */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
                    <StatsCard title="Running Signals" value={total} icon={Activity} />
                    <StatsCard title="Fresh Window" value="6h" icon={Clock} />
                </div>

                {/* Explainer */}
                <div className="glass rounded-lg p-6 mb-8">
                    <h2 className="text-lg font-bold mb-2">Running Signals</h2>
                    <p className="text-sm text-muted-foreground">
                        New signals appear on their own engine&apos;s page (Standard, On-Chain, Gold) while
                        they are fresh — issued within the last 6 hours. Signals still running after that
                        move here, grouped by engine and then by the date they were issued, until they hit
                        a take profit, the stop loss, or expiry (Standard / On-Chain: 24 hours, Gold: 72 hours).
                    </p>
                </div>

                {/* Groups */}
                {!server.configured && !server.error && groups.length === 0 ? (
                    <div className="text-center py-12">
                        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-yellow-400 mx-auto mb-4"></div>
                        <p className="text-muted-foreground">Loading running signals...</p>
                    </div>
                ) : server.error && groups.length === 0 ? (
                    <div className="glass rounded-lg p-12 text-center mb-8">
                        <div className="text-xl font-bold mb-2">Running signals could not be loaded</div>
                        <div className="text-muted-foreground">
                            The signal history could not be reached. Please try again shortly.
                        </div>
                    </div>
                ) : groups.length === 0 ? (
                    <div className="glass rounded-lg p-12 text-center mb-8">
                        <div className="text-xl font-bold mb-2">No running signals right now</div>
                        <div className="text-muted-foreground">
                            Nothing is still open past its fresh window. New signals show on their
                            engine&apos;s page as soon as they arrive.
                        </div>
                    </div>
                ) : (
                    groups.map(group => (
                        <div key={`${group.engine}-${group.dateKey}`} className="mb-8">
                            <div className="flex items-baseline gap-3 mb-4">
                                <h2 className="text-lg font-bold">{group.engineLabel}</h2>
                                <span className="text-sm text-muted-foreground">{group.dateLabel}</span>
                                <span className="text-sm text-muted-foreground">• {group.signals.length} running</span>
                            </div>
                            <SignalList signals={group.signals} showCharts showFilters={false} />
                        </div>
                    ))
                )}
            </div>
        </div>
    );
}
