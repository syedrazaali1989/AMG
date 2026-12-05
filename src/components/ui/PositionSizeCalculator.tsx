'use client';

import { useEffect, useMemo, useState } from 'react';
import { Signal, SignalDirection } from '@/lib/signals/types';
import { formatPrice, cn } from '@/lib/utils';

// Position-size calculator, auto-filled from the signal card it sits in.
// Sirf hisaab hai — koi order nahi lagata, exchange ko koi call nahi karta.

const LS_KEY = 'amg-position-size-prefs';
const LEVERS = [1, 2, 3, 5, 10, 20, 50];

interface Prefs {
    account: number;
    risk: number;
    leverage: number;
}

function loadPrefs(): Prefs {
    const fallback: Prefs = { account: 20, risk: 1, leverage: 3 };
    if (typeof window === 'undefined') return fallback;
    try {
        const raw = window.localStorage.getItem(LS_KEY);
        if (!raw) return fallback;
        const p = JSON.parse(raw) as Partial<Prefs>;
        return {
            account: typeof p.account === 'number' && p.account > 0 ? p.account : fallback.account,
            risk: typeof p.risk === 'number' && p.risk > 0 ? p.risk : fallback.risk,
            leverage: typeof p.leverage === 'number' && p.leverage >= 1 ? p.leverage : fallback.leverage,
        };
    } catch {
        return fallback;
    }
}

function fmtUsd(v: number): string {
    const sign = v < 0 ? '-' : '';
    const abs = Math.abs(v);
    if (abs >= 1000) return `${sign}$${abs.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
    return `${sign}$${abs.toFixed(2)}`;
}

function fmtQty(q: number): string {
    if (!isFinite(q) || q <= 0) return '—';
    if (q >= 1000) return q.toLocaleString('en-US', { maximumFractionDigits: 2 });
    if (q >= 1) return q.toFixed(4);
    return q.toFixed(6);
}

export function PositionSizeCalculator({ signal }: { signal: Signal }) {
    const [accountStr, setAccountStr] = useState<string>(() => String(loadPrefs().account));
    const [riskStr, setRiskStr] = useState<string>(() => String(loadPrefs().risk));
    const [leverage, setLeverage] = useState<number>(() => loadPrefs().leverage);

    // Prefs save ho jati hain — har signal par dobara nahi bharna parta.
    useEffect(() => {
        try {
            const account = parseFloat(accountStr);
            const risk = parseFloat(riskStr);
            if (account > 0 && risk > 0 && leverage >= 1) {
                window.localStorage.setItem(LS_KEY, JSON.stringify({ account, risk, leverage }));
            }
        } catch {
            // localStorage na mile to prefs save nahi hongi — calculator phir bhi chalega.
        }
    }, [accountStr, riskStr, leverage]);

    const calc = useMemo(() => {
        const entry = signal.entryPrice;
        const sl = signal.stopLoss;
        const account = parseFloat(accountStr) || 0;
        const risk = parseFloat(riskStr) || 0;
        if (!entry || !sl || entry <= 0 || sl <= 0 || sl === entry) return null;

        const isShort =
            signal.direction === SignalDirection.SHORT || signal.direction === SignalDirection.SELL;
        const slMove = Math.abs(sl - entry);
        const slPct = (slMove / entry) * 100;
        const slFrac = slMove / entry;
        const size = risk > 0 && slFrac > 0 ? risk / slFrac : 0; // notional USDT
        const margin = leverage > 0 ? size / leverage : 0;
        const qty = entry > 0 ? size / entry : 0;
        // Isolated liquidation (andaza — maintenance margin is mein shamil nahi).
        const liq = isShort ? entry * (1 + 1 / leverage) : entry * (1 - 1 / leverage);
        // Liquidation SL se door ho to price pehle SL tak pohnchti hai.
        const isSafe = isShort ? liq > sl : liq < sl;
        // Woh max leverage jis par liquidation bilkul SL par aa jaye.
        const maxLev = isShort ? 1 / (sl / entry - 1) : 1 / (1 - sl / entry);
        const riskPct = account > 0 && risk > 0 ? (risk / account) * 100 : 0;

        const tps: { label: string; price: number; hit?: boolean }[] = [];
        if (signal.takeProfit1 && signal.takeProfit2 && signal.takeProfit3) {
            tps.push({ label: 'TP1', price: signal.takeProfit1, hit: signal.tp1Hit });
            tps.push({ label: 'TP2', price: signal.takeProfit2, hit: signal.tp2Hit });
            tps.push({ label: 'TP3', price: signal.takeProfit3, hit: signal.tp3Hit });
        } else if (signal.takeProfit) {
            tps.push({ label: 'TP', price: signal.takeProfit });
        }

        const levels = tps.map((t) => {
            const move = Math.abs(t.price - entry) / entry;
            return {
                ...t,
                pnl: size * move,
                r: slFrac > 0 ? move / slFrac : 0,
            };
        });

        return { entry, sl, isShort, slPct, size, margin, qty, liq, isSafe, maxLev, riskPct, risk, account, levels };
    }, [signal, accountStr, riskStr, leverage]);

    if (!calc) return null;

    const valid = calc.risk > 0 && calc.account > 0;
    const base = signal.pair.split('/')[0];

    return (
        <div className="mb-3 rounded-lg border border-primary/30 bg-primary/5 p-3">
            <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-bold">Trade Size Calculator</span>
                <span className="text-[10px] text-muted-foreground">Signal se auto-fill</span>
            </div>

            {/* Inputs */}
            <div className="grid grid-cols-2 gap-2 mb-2">
                <label className="block">
                    <span className="text-[10px] text-muted-foreground">Account (USDT)</span>
                    <input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        value={accountStr}
                        onChange={(e) => setAccountStr(e.target.value)}
                        className="mt-0.5 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm font-bold outline-none focus:border-primary"
                    />
                </label>
                <label className="block">
                    <span className="text-[10px] text-muted-foreground">Risk per trade (USDT)</span>
                    <input
                        type="number"
                        inputMode="decimal"
                        min={0}
                        value={riskStr}
                        onChange={(e) => setRiskStr(e.target.value)}
                        className="mt-0.5 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm font-bold outline-none focus:border-primary"
                    />
                </label>
            </div>

            {/* Leverage */}
            <div className="mb-2">
                <span className="text-[10px] text-muted-foreground">Leverage</span>
                <div className="flex flex-wrap gap-1.5 mt-1">
                    {LEVERS.map((l) => (
                        <button
                            key={l}
                            type="button"
                            onClick={() => setLeverage(l)}
                            className={cn(
                                'px-2.5 py-1 rounded-md text-xs font-bold border',
                                leverage === l
                                    ? 'bg-primary text-primary-foreground border-primary'
                                    : 'bg-muted/50 text-muted-foreground border-border/50'
                            )}
                        >
                            {l}x
                        </button>
                    ))}
                </div>
            </div>

            {valid ? (
                <>
                    {/* Safety verdict */}
                    <div
                        className={cn(
                            'rounded-lg p-2 text-center text-xs font-bold mb-2',
                            calc.isSafe ? 'bg-success/20 text-success' : 'bg-danger/20 text-danger'
                        )}
                    >
                        {calc.isSafe
                            ? `SAFE — Liquidation SL se door hai (${formatPrice(calc.liq, 5)})`
                            : `KHATRA — Liquidation SL se pehle aa jayegi (${formatPrice(calc.liq, 5)})`}
                    </div>

                    {/* Results */}
                    <div className="grid grid-cols-2 gap-2 mb-2 text-xs">
                        <div className="glass-dark rounded-lg p-2">
                            <div className="text-muted-foreground">SL distance</div>
                            <div className="font-bold">{calc.slPct.toFixed(2)}%</div>
                        </div>
                        <div className="glass-dark rounded-lg p-2">
                            <div className="text-muted-foreground">Size (notional)</div>
                            <div className="font-bold">{fmtUsd(calc.size)}</div>
                        </div>
                        <div className="glass-dark rounded-lg p-2">
                            <div className="text-muted-foreground">Quantity</div>
                            <div className="font-bold">
                                {fmtQty(calc.qty)} {base}
                            </div>
                        </div>
                        <div className="glass-dark rounded-lg p-2">
                            <div className="text-muted-foreground">Margin ({leverage}x)</div>
                            <div className="font-bold">{fmtUsd(calc.margin)}</div>
                        </div>
                        <div className="glass-dark rounded-lg p-2">
                            <div className="text-muted-foreground">Liquidation (andaza)</div>
                            <div className="font-bold">{formatPrice(calc.liq, 5)}</div>
                        </div>
                        <div className="glass-dark rounded-lg p-2">
                            <div className="text-muted-foreground">Safe max leverage</div>
                            <div className="font-bold">
                                {calc.maxLev > 0 && isFinite(calc.maxLev)
                                    ? `${Math.floor(calc.maxLev)}x tak`
                                    : '—'}
                            </div>
                        </div>
                    </div>

                    {/* P&L at SL / TPs */}
                    <div className="rounded-lg border border-border/50 divide-y divide-border/30">
                        <div className="flex justify-between px-2 py-1.5 text-xs">
                            <span className="text-danger font-medium">SL — loss</span>
                            <span className="font-bold text-danger">
                                {fmtUsd(-calc.risk)} (-1.00R)
                            </span>
                        </div>
                        {calc.levels.map((l) => (
                            <div key={l.label} className="flex justify-between px-2 py-1.5 text-xs">
                                <span className="text-success font-medium">
                                    {l.label} — profit{l.hit ? ' ✓' : ''}
                                </span>
                                <span className="font-bold text-success">
                                    +{fmtUsd(l.pnl)} (+{l.r.toFixed(2)}R)
                                </span>
                            </div>
                        ))}
                    </div>

                    <div className="text-[10px] text-muted-foreground mt-2">
                        Risk: {calc.riskPct.toFixed(1)}% of account. Liquidation andaza hai — exact value
                        exchange ke maintenance margin par depend karti hai. Ye sirf hisaab hai, order nahi
                        lagata.
                    </div>
                </>
            ) : (
                <div className="text-[11px] text-muted-foreground">
                    Account aur risk daalein — phir size, margin aur liquidation yahan aa jayega.
                </div>
            )}
        </div>
    );
}
