'use client';

import { useEffect, useState } from 'react';
import { Signal, SignalDirection } from '@/lib/signals/types';
import { formatPrice, cn } from '@/lib/utils';

interface BingXStatus {
    configured: boolean;
    demo: boolean;
    tradingEnabled: boolean;
    connected: boolean;
    error?: string;
}

const LEVERAGE_OPTIONS = [1, 3, 5, 10, 20];

/**
 * "Trade on BingX" dialog for one signal.
 *
 * Flow: size + leverage -> REVIEW (pair, side, entry, notional,
 * quantity, leverage, margin) -> user presses Confirm -> ONE market
 * order via POST /api/bingx/order. Nothing is placed before Confirm,
 * nothing runs in the background, and the server refuses the order
 * unless live trading is explicitly enabled there.
 */
export function BingXTradeDialog({ signal, onClose }: { signal: Signal; onClose: () => void }) {
    const [status, setStatus] = useState<BingXStatus | null>(null);
    const [margin, setMargin] = useState('10');
    const [leverage, setLeverage] = useState(5);
    const [step, setStep] = useState<'form' | 'review' | 'done'>('form');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [orderId, setOrderId] = useState<string | null>(null);

    const isLong = signal.direction === SignalDirection.BUY || signal.direction === SignalDirection.LONG;
    const side = isLong ? 'LONG' : 'SHORT';
    const marginNum = parseFloat(margin);
    const validMargin = Number.isFinite(marginNum) && marginNum >= 1 && marginNum <= 10000;
    const notional = validMargin ? marginNum * leverage : 0;
    const quantity = validMargin && signal.entryPrice > 0 ? notional / signal.entryPrice : 0;

    useEffect(() => {
        let cancelled = false;
        fetch('/api/bingx/status')
            .then((r) => r.json())
            .then((s) => {
                if (!cancelled) setStatus(s as BingXStatus);
            })
            .catch(() => {
                if (!cancelled) setError('Could not reach the BingX status endpoint.');
            });
        return () => {
            cancelled = true;
        };
    }, []);

    async function confirmOrder() {
        setBusy(true);
        setError(null);
        try {
            const res = await fetch('/api/bingx/order', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pair: signal.pair,
                    side,
                    marginUsdt: marginNum,
                    leverage,
                    entryPrice: signal.entryPrice,
                    confirmed: true,
                }),
            });
            const j = (await res.json()) as { ok?: boolean; orderId?: string; error?: string };
            if (!res.ok || !j.ok) {
                setError(j.error ?? 'Order failed.');
                setStep('form');
                return;
            }
            setOrderId(j.orderId ?? null);
            setStep('done');
        } catch {
            setError('Network error while placing the order.');
            setStep('form');
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
            <div
                className="glass rounded-lg p-6 w-full max-w-md bg-background border shadow-xl"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex items-center justify-between mb-4">
                    <h3 className="text-lg font-bold">Trade on BingX</h3>
                    <button onClick={onClose} className="text-muted-foreground hover:text-foreground text-xl leading-none" aria-label="Close">×</button>
                </div>

                {!status && !error && <p className="text-sm text-muted-foreground">Checking BingX connection…</p>}

                {status && !status.configured && (
                    <p className="text-sm text-muted-foreground">
                        BingX is not connected yet. Add BINGX_API_KEY and BINGX_API_SECRET as server environment
                        variables in Vercel and redeploy — see the BingX panel on the dashboard for the steps.
                    </p>
                )}

                {status && status.configured && !status.connected && (
                    <p className="text-sm text-danger">
                        BingX connection failed: {status.error ?? 'unknown error'}
                    </p>
                )}

                {status?.connected && !status.tradingEnabled && (
                    <p className="text-sm text-amber-600 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2 mb-4">
                        Read-only mode: live trading is disabled on the server (BINGX_ENABLE_TRADING is not true).
                        The account balance is visible, but no order can be placed yet.
                    </p>
                )}

                {status?.connected && status.demo && (
                    <p className="text-xs font-bold text-amber-600 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2 mb-4">
                        DEMO MODE — virtual USDT (VST). This order would use paper money, not real funds.
                    </p>
                )}

                {status?.connected && step === 'form' && (
                    <div className="space-y-4">
                        <div className="grid grid-cols-2 gap-3 text-sm">
                            <div className="glass-dark rounded-lg p-3">
                                <div className="text-xs text-muted-foreground">Pair</div>
                                <div className="font-bold">{signal.pair}</div>
                            </div>
                            <div className="glass-dark rounded-lg p-3">
                                <div className="text-xs text-muted-foreground">Side</div>
                                <div className={cn('font-bold', isLong ? 'text-success' : 'text-danger')}>{side}</div>
                            </div>
                            <div className="glass-dark rounded-lg p-3">
                                <div className="text-xs text-muted-foreground">Entry</div>
                                <div className="font-bold">{formatPrice(signal.entryPrice, 5)}</div>
                            </div>
                            <div className="glass-dark rounded-lg p-3">
                                <div className="text-xs text-muted-foreground">Stop Loss</div>
                                <div className="font-bold">{formatPrice(signal.stopLoss, 5)}</div>
                            </div>
                        </div>

                        <div>
                            <label className="text-xs text-muted-foreground block mb-1">Margin (USDT)</label>
                            <input
                                type="number"
                                min={1}
                                max={10000}
                                step="1"
                                value={margin}
                                onChange={(e) => setMargin(e.target.value)}
                                className="w-full rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm font-mono"
                            />
                        </div>

                        <div>
                            <label className="text-xs text-muted-foreground block mb-1">Leverage</label>
                            <div className="flex gap-2 flex-wrap">
                                {LEVERAGE_OPTIONS.map((lv) => (
                                    <button
                                        key={lv}
                                        onClick={() => setLeverage(lv)}
                                        className={cn(
                                            'px-3 py-1.5 rounded-lg border text-sm font-bold',
                                            leverage === lv
                                                ? 'bg-primary text-white border-primary'
                                                : 'border-border bg-muted/30 hover:bg-muted/50'
                                        )}
                                    >
                                        {lv}x
                                    </button>
                                ))}
                            </div>
                        </div>

                        {error && <p className="text-sm text-danger">{error}</p>}

                        <button
                            onClick={() => validMargin && setStep('review')}
                            disabled={!validMargin || !status.tradingEnabled || busy}
                            className="w-full rounded-lg bg-gradient-primary text-white font-bold py-2.5 disabled:opacity-40"
                        >
                            Review Order
                        </button>
                        {!validMargin && (
                            <p className="text-xs text-danger">Margin must be between 1 and 10000 USDT.</p>
                        )}
                    </div>
                )}

                {status?.connected && step === 'review' && (
                    <div className="space-y-4">
                        <p className="text-sm font-bold">Check this order before you confirm — it will place a real market order on BingX{status.demo ? ' (demo, virtual USDT)' : ''}.</p>
                        <div className="glass-dark rounded-lg p-3 space-y-2 text-sm">
                            <div className="flex justify-between"><span className="text-muted-foreground">Pair</span><b>{signal.pair}</b></div>
                            <div className="flex justify-between"><span className="text-muted-foreground">Side</span><b className={isLong ? 'text-success' : 'text-danger'}>{side}</b></div>
                            <div className="flex justify-between"><span className="text-muted-foreground">Entry (signal)</span><b>{formatPrice(signal.entryPrice, 5)}</b></div>
                            <div className="flex justify-between"><span className="text-muted-foreground">Leverage</span><b>{leverage}x</b></div>
                            <div className="flex justify-between"><span className="text-muted-foreground">Margin</span><b>{marginNum} USDT</b></div>
                            <div className="flex justify-between"><span className="text-muted-foreground">Notional</span><b>{notional.toFixed(2)} USDT</b></div>
                            <div className="flex justify-between"><span className="text-muted-foreground">Quantity</span><b>{quantity.toFixed(6)}</b></div>
                        </div>
                        <p className="text-xs text-muted-foreground">
                            This opens the position at the market price — the signal&apos;s stop loss and take profits
                            are NOT placed automatically. Set them on BingX after the fill.
                        </p>
                        {error && <p className="text-sm text-danger">{error}</p>}
                        <div className="flex gap-2">
                            <button onClick={() => setStep('form')} disabled={busy} className="flex-1 rounded-lg border border-border py-2.5 font-bold text-sm">
                                Back
                            </button>
                            <button
                                onClick={confirmOrder}
                                disabled={busy}
                                className="flex-1 rounded-lg bg-gradient-primary text-white font-bold py-2.5 disabled:opacity-40"
                            >
                                {busy ? 'Placing…' : 'Confirm — Place Market Order'}
                            </button>
                        </div>
                    </div>
                )}

                {step === 'done' && (
                    <div className="space-y-4 text-sm">
                        <p className="font-bold text-success">Order placed on BingX{status?.demo ? ' (demo)' : ''}.</p>
                        {orderId && (
                            <p className="text-muted-foreground">
                                Order ID: <span className="font-mono text-foreground">{orderId}</span>
                            </p>
                        )}
                        <p className="text-muted-foreground">
                            {signal.pair} {side} — {marginNum} USDT margin at {leverage}x. Remember to set your stop
                            loss ({formatPrice(signal.stopLoss, 5)}) on BingX.
                        </p>
                        <button onClick={onClose} className="w-full rounded-lg bg-gradient-primary text-white font-bold py-2.5">
                            Done
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
}
