'use client';

import { useEffect, useState, useCallback, useMemo } from 'react';
import { Navbar } from '@/components/layout/Navbar';
import { SignalList } from '@/components/ui/SignalList';
import { StatsCard } from '@/components/ui/StatsCard';
import { MessageBox, useMessages } from '@/components/ui/MessageBox';
import { SignalNotifications, SignalNotification } from '@/components/ui/SignalNotifications';
import { BingXPanel } from '@/components/ui/BingXPanel';
import { useServerActiveSignals, mergeFreshServerSignals } from '@/components/ui/ServerActiveSignals';
import { Signal, MarketType, SignalStatus } from '@/lib/signals/types';
import { SignalGenerator } from '@/lib/signals/generator';
import { MarketDataManager } from '@/lib/signals/marketData';
import { SignalManager } from '@/lib/services/signalManager';
import { AutoGenerator } from '@/lib/services/autoGenerator';
import { TrendingUp, Target, Activity, Award } from 'lucide-react';
import { motion } from 'framer-motion';

export default function DashboardPage() {
    const [signals, setSignals] = useState<Signal[]>([]);
    const [dataUnavailable, setDataUnavailable] = useState(false);
    const [loadingProgress, setLoadingProgress] = useState(0); // 0-100
    const [loadingStatus, setLoadingStatus] = useState('Signals load ho rahe hain…'); // Status message
    // Crypto/Futures are FIXED — the site is crypto-only, futures-only,
    // so there is no market/type selector on this page at all (removed
    // on owner order 2026-12-07) and generation starts on page load.
    // True once the first stored-signals read has run on mount. The
    // loading panel shows until this AND the first server-signals fetch
    // have both settled — before that the page cannot tell whether any
    // signals exist, so it must not render a blank list.
    const [clientReady, setClientReady] = useState(false);

    // Auto-migrate old signals to new SignalManager format
    useEffect(() => {
        try {
            const oldSignals = localStorage.getItem('signals');
            if (oldSignals && oldSignals !== '[]') {
                console.log('🔄 Migrating old standard signals...');
                const parsed = JSON.parse(oldSignals);
                const currentSignals = SignalManager.getActiveSignals('standard');
                if (currentSignals.length === 0 && parsed.length > 0) {
                    SignalManager.setActiveSignals(parsed, 'standard');
                    console.log(`✅ Migrated ${parsed.length} standard signals`);
                    localStorage.removeItem('signals');
                }
            }
        } catch (error) {
            console.error('Migration error:', error);
        }
    }, []);
const [notifications, setNotifications] = useState<SignalNotification[]>([]);
const { messages, dismissMessage, showSuccess, showInfo } = useMessages();

// Server-side active Standard signals (Redis history), merged into the
// list below — no separate section. Deduped by setup: when this browser
// generated the same setup, only the server record shows (canonical
// first-seen entry/SL/TP), tagged "Server" on its card. FRESH only
// (issued within the last 6h — see FRESH_WINDOW_HOURS): older
// still-running records live on the /running page, not here.
const serverStandard = useServerActiveSignals('standard');
const displaySignals = useMemo(
    () => mergeFreshServerSignals(signals, serverStandard.records),
    [signals, serverStandard.records]
);

const handleDismissNotification = useCallback((id: string) => {
    setNotifications(prev => prev.filter(n => n.id !== id));
}, []);

// Load signals from SignalManager on mount and refresh every second.
// MERGE, don't clobber: the 2-second price updater keeps live fields
// (currentRsi / currentPrice / mexcPrice) in React state only — they are
// never written back to storage. Replacing state wholesale here used to
// wipe the fresh Current RSI within a second of it landing, so the card
// almost always showed the frozen entry RSI. Stored signals stay the
// source of truth for everything else (new/removed signals, status),
// live ticking fields survive per signal id.
useEffect(() => {
    const loadSignals = () => {
        const stored = SignalManager.getActiveSignals('standard');
        setSignals(prev => {
            if (prev.length === 0) return stored;
            const liveById = new Map(prev.map(s => [s.id, s]));
            return stored.map(s => {
                const live = liveById.get(s.id);
                if (!live) return s;
                return {
                    ...s,
                    currentRsi: live.currentRsi ?? s.currentRsi,
                    currentPrice: live.currentPrice ?? s.currentPrice,
                    mexcPrice: live.mexcPrice ?? s.mexcPrice,
                };
            });
        });
    };

    loadSignals();
    setClientReady(true);
    const interval = setInterval(loadSignals, 1000);
    return () => clearInterval(interval);
}, []);

// AUTO-START: Crypto/Futures are fixed, so generation starts on page
// load and signals appear without any click.
useEffect(() => {
    console.log('🚀 Starting automatic signal generation...');

    // ALWAYS start auto-generation (generates signals immediately + schedules future ones)
    AutoGenerator.startAutoGeneration('standard', {
        market: 'CRYPTO',
        signalType: 'FUTURE',
        enabled: true
    });

}, []); // Once, on mount — there is no market selector anymore


// Define updateSignalPrices function BEFORE useEffect that uses it
const updateSignalPrices = useCallback(async () => {
    try {
        // Use functional form to get current signals without adding to dependencies
        setSignals(currentSignals => {
            const cryptoSignals = currentSignals.filter(s => s.marketType === MarketType.CRYPTO);

            if (cryptoSignals.length === 0) {
                return currentSignals; // No crypto signals, no update needed
            }

            // Fetch prices asynchronously and update
            (async () => {
                try {
                    // Use backend proxy instead of direct Binance API (no CORS!)
                    // Bounded: a hung proxy fetch must not stall the whole
                    // update tick — the outer catch logs and the next tick retries.
                    const response = await fetch('/api/binance/prices', { signal: AbortSignal.timeout(8000) });

                    if (!response.ok) {
                        console.error('Failed to fetch prices from proxy');
                        return;
                    }

                    const data = await response.json();
                    const binancePrices = new Map<string, number>();

                    // Convert prices object to Map
                    for (const [symbol, price] of Object.entries(data.prices)) {
                        binancePrices.set(symbol, price as number);
                    }

                    // Get MEXC prices (fallback)
                    const mexcResult = await Promise.allSettled([
                        MarketDataManager.getAllMexcPrices()
                    ]);
                    const mexcPrices = mexcResult[0].status === 'fulfilled' ? mexcResult[0].value : new Map<string, number>();

                    // Update signals with new prices
                    setSignals(prevSignals => {
                        const updatedSignalsPromises = prevSignals.map(async signal => {
                            try {
                            let newPrice = signal.currentPrice;
                            let mexcPrice = signal.mexcPrice;
                            let currentRsi = signal.rsi;

                            if (signal.marketType === MarketType.CRYPTO) {
                                const binanceSymbol = signal.pair.replace('/', '');
                                const realPrice = binancePrices.get(binanceSymbol);
                                const realMexcPrice = mexcPrices.get(binanceSymbol);
                                if (realPrice) newPrice = realPrice;
                                if (realMexcPrice) mexcPrice = realMexcPrice;

                                try {
                                    // Live "Current" RSI from 5-minute closes:
                                    // the old 1H closes barely moved within an
                                    // hour, so the gauge looked frozen. On
                                    // failure the last known RSI is kept.
                                    const freshRsi = await MarketDataManager.getLiveRSI(
                                        signal.pair,
                                        signal.marketType
                                    );
                                    if (freshRsi !== null && freshRsi !== undefined) currentRsi = freshRsi;
                                } catch (error) {
                                    console.error(`Failed to fetch RSI for ${signal.pair}:`, error);
                                }
                            } else {
                                // No live price source is fabricated here: forex
                                // signals keep their last known price.
                                newPrice = signal.currentPrice;
                            }

                            const updatedSignal = SignalGenerator.updateSignal(signal, newPrice);

                            // Any close (full TP, stop loss, or expiry) moves the
                            // signal to the record with its realised P/L.
                            if (updatedSignal.status !== 'ACTIVE' && signal.status === 'ACTIVE') {
                                const completedSignals = JSON.parse(localStorage.getItem('completedSignals') || '[]');
                                completedSignals.push({
                                    ...updatedSignal,
                                    completedAt: new Date().toISOString()
                                });
                                localStorage.setItem('completedSignals', JSON.stringify(completedSignals));

                                if (updatedSignal.status === 'COMPLETED') {
                                    showSuccess(
                                        `🎯 Full TP Hit: ${signal.pair}`,
                                        `Profit: ${updatedSignal.profitLossPercentage?.toFixed(2)}%`
                                    );
                                } else {
                                    showInfo(
                                        `${signal.pair} closed (${updatedSignal.status})`,
                                        `Result: ${updatedSignal.profitLossPercentage?.toFixed(2)}%`
                                    );
                                }
                            }

                            return { ...updatedSignal, mexcPrice, currentRsi };
                            } catch (error) {
                                // One bad signal must never kill the batch:
                                // keep its last known values and let the
                                // other cards update.
                                console.error(`Price update failed for ${signal.pair}:`, error);
                                return signal;
                            }
                        });

                        // allSettled, not all: a single rejected signal used
                        // to drop the whole batch, freezing every card.
                        Promise.allSettled(updatedSignalsPromises).then(results => {
                            setSignals(results.map((r, i) => (r.status === 'fulfilled' ? r.value : prevSignals[i])));
                        });

                        return prevSignals; // Return current until async completes
                    });
                } catch (error) {
                    console.error('Price update error:', error);
                }
            })();

            return currentSignals; // Return current signals immediately
        });
    } catch (error) {
        console.error('Price update error:', error);
    }
}, [showSuccess]); // Only showSuccess in dependencies, NOT signals

// Price update interval - runs every 2 seconds
useEffect(() => {
    if (signals.length === 0) return;

    console.log('🔄 Starting price updates every 2 seconds...');

    // Update prices every 2 seconds using backend proxy
    const interval = setInterval(() => {
        console.log('📊 Updating prices...');
        updateSignalPrices();
    }, 2000); // 2 seconds

    return () => {
        console.log('🛑 Stopping price updates');
        clearInterval(interval);
    };
}, [signals.length, updateSignalPrices]);

// Apply direction filter to stats as well (so Total Signals reflects filter)
// Stats cover the list actually shown, server records included.
const stats = SignalGenerator.calculateAccuracy(displaySignals);

// Real loading state (owner order 2026-12-07): the panel shows while
// the first stored-signals read AND the first server-signals fetch are
// still pending. Before both settle the page cannot tell whether any
// signals exist, so it must not render a blank list. The progress bar
// creeps toward 90% while waiting so it never looks stuck at 0% —
// it is not a measured download, the fetch has no progress.
const isInitialLoading = !clientReady || serverStandard.loading;
useEffect(() => {
    if (!isInitialLoading) return;
    setLoadingStatus('Signals load ho rahe hain…');
    const id = setInterval(() => setLoadingProgress(p => Math.min(90, p + 8)), 250);
    return () => clearInterval(id);
}, [isInitialLoading]);

return (
    <div className="min-h-screen bg-background">
        <Navbar />
        <MessageBox messages={messages} onDismiss={dismissMessage} />

        <div className="container mx-auto px-4 py-8">
            {/* BingX connection: balance + open positions (read-only until
                keys are configured on the server) */}
            <BingXPanel />

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">
                <StatsCard title="Total Signals" value={stats.totalSignals} icon={TrendingUp} />
                <StatsCard title="Active Signals" value={stats.activeSignals} icon={Activity} />
                <StatsCard
                    title="Accuracy Rate"
                    value={`${stats.accuracyRate.toFixed(1)}%`}
                    icon={Award}
                    
                />
                <StatsCard
                    title="Avg Profit"
                    value={`${stats.averageProfit.toFixed(2)}%`}
                    icon={Target}
                    trend={{ value: stats.averageProfit, isPositive: stats.averageProfit > 0 }}
                />
            </div>

            {isInitialLoading ? (
                <div className="glass rounded-lg p-12 text-center">
                    <div className="space-y-4">
                        <div className="text-muted-foreground font-medium">{loadingStatus}</div>

                        {/* Progress Bar */}
                        <div className="w-full max-w-md mx-auto bg-muted/30 rounded-full h-2 overflow-hidden">
                            <motion.div
                                initial={{ width: 0 }}
                                animate={{ width: `${loadingProgress}%` }}
                                transition={{ duration: 0.3 }}
                                className="h-full bg-gradient-primary"
                            />
                        </div>

                        <div className="text-sm text-muted-foreground">
                            {loadingProgress}% complete
                        </div>
                    </div>
                </div>
            ) : dataUnavailable ? (
                <div className="glass rounded-lg p-12 text-center">
                    <div className="space-y-4">
                        <div className="text-2xl font-bold text-danger">Live Data Unavailable</div>
                        <div className="text-muted-foreground">
                            Live market data could not be loaded, so no signals are shown.
                            Signals are never generated from simulated prices - please try again shortly.
                        </div>
                    </div>
                </div>
            ) : displaySignals.length === 0 ? (
                <div className="glass rounded-lg p-12 text-center">
                    <div className="space-y-4">
                        <div className="text-2xl font-bold text-gradient">Abhi koi active signal nahi hai</div>
                        <div className="text-muted-foreground">
                            Naya signal aate hi yahan dikhe ga — page khula rehne dein, signals khud aa jayen ge.
                        </div>
                        {serverStandard.error ? (
                            <div className="text-sm text-danger">
                                Server se signals load nahi ho sake — dobara check ho raha hai.
                            </div>
                        ) : serverStandard.lastUpdated ? (
                            <div className="text-sm text-muted-foreground">
                                Aakhri check: {serverStandard.lastUpdated.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                            </div>
                        ) : null}
                    </div>
                </div>
            ) : (
                <SignalList signals={displaySignals} showCharts showFilters={false} />
            )}
        </div>

        {/* Floating Notifications */}
        <SignalNotifications
            notifications={notifications}
            onDismiss={handleDismissNotification}
        />
    </div>
);
}
