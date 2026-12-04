'use client';

import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';

interface BingXStatus {
    owner: boolean;
    configured: boolean;
    demo: boolean;
    tradingEnabled: boolean;
    connected: boolean;
    error?: string;
}

interface BingXBalance {
    asset: string;
    balance: number;
    equity: number;
    availableMargin: number;
    usedMargin: number;
    unrealizedProfit: number;
}

interface BingXPosition {
    symbol: string;
    side: 'LONG' | 'SHORT';
    size: number;
    entryPrice: number;
    markPrice: number;
    unrealizedProfit: number;
    leverage: number;
}

function fmt(n: number, digits = 2): string {
    return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/**
 * BingX connection panel (dashboard).
 * OWNER-ONLY: visitors see just an owner sign-in box — no balance, no
 * positions, no trade controls. The owner signs in once with the PIN
 * (AMG_OWNER_PIN env var); the server then sets an httpOnly session
 * cookie and this panel loads the read-only account view.
 * Keys are never handled here — they live only as server env vars.
 */
export function BingXPanel() {
    const [status, setStatus] = useState<BingXStatus | null>(null);
    const [balance, setBalance] = useState<BingXBalance | null>(null);
    const [positions, setPositions] = useState<BingXPosition[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [pin, setPin] = useState('');
    const [pinError, setPinError] = useState<string | null>(null);
    const [signingIn, setSigningIn] = useState(false);
    const [refreshTick, setRefreshTick] = useState(0);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const sRes = await fetch('/api/bingx/status');
                const s = (await sRes.json()) as BingXStatus;
                if (cancelled) return;
                setStatus(s);
                if (s.owner && s.connected) {
                    const aRes = await fetch('/api/bingx/account');
                    if (!aRes.ok) {
                        const j = (await aRes.json()) as { error?: string };
                        setError(j.error ?? 'Could not load BingX account.');
                        return;
                    }
                    const a = (await aRes.json()) as { balance: BingXBalance; positions: BingXPosition[] };
                    if (cancelled) return;
                    setBalance(a.balance);
                    setPositions(a.positions ?? []);
                }
            } catch {
                if (!cancelled) setError('Could not reach the BingX status endpoint.');
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [refreshTick]);

    async function signIn() {
        setSigningIn(true);
        setPinError(null);
        try {
            const res = await fetch('/api/bingx/auth', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ pin }),
            });
            const j = (await res.json()) as { owner?: boolean; error?: string };
            if (!res.ok || !j.owner) {
                setPinError(j.error ?? 'Sign-in failed.');
                return;
            }
            setPin('');
            window.dispatchEvent(new Event('bingx-owner-changed'));
            setRefreshTick((t) => t + 1);
        } catch {
            setPinError('Network error while signing in.');
        } finally {
            setSigningIn(false);
        }
    }

    return (
        <div className="glass rounded-lg p-6 mb-8">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <h2 className="text-lg font-bold">BingX Connection</h2>
                {status?.owner && (
                    <span
                        className={cn(
                            'px-3 py-1 rounded-full text-xs font-bold border',
                            status.connected
                                ? 'bg-success/10 text-success border-success/20'
                                : 'bg-muted/50 text-muted-foreground border-muted/20'
                        )}
                    >
                        {status.connected ? '● Connected' : '○ Not connected'}
                    </span>
                )}
            </div>

            {!status && <p className="text-sm text-muted-foreground">Checking BingX connection…</p>}

            {status && !status.owner && (
                <div className="text-sm space-y-3">
                    <p className="text-muted-foreground">
                        BingX trading on this site is owner-only — visitors see signals only. If this is your
                        site, sign in with the owner PIN to connect your BingX account.
                    </p>
                    <div className="flex gap-2">
                        <input
                            type="password"
                            value={pin}
                            onChange={(e) => setPin(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter' && pin) signIn();
                            }}
                            placeholder="Owner PIN"
                            autoComplete="off"
                            className="flex-1 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm"
                        />
                        <button
                            onClick={signIn}
                            disabled={!pin || signingIn}
                            className="rounded-lg bg-gradient-primary text-white font-bold px-4 py-2 text-sm disabled:opacity-40"
                        >
                            {signingIn ? 'Signing in…' : 'Sign in'}
                        </button>
                    </div>
                    {pinError && <p className="text-sm text-danger">{pinError}</p>}
                </div>
            )}

            {status?.owner && !status.configured && (
                <div className="text-sm space-y-3">
                    <p className="text-muted-foreground">
                        Your BingX account is not connected yet. Signals stay manual until you connect it — nothing
                        here can trade without your keys.
                    </p>
                    <ol className="list-decimal list-inside space-y-1 text-muted-foreground">
                        <li>Set the owner PIN first: in Vercel → your project → Settings → Environment Variables, add <code className="font-mono text-xs bg-muted/50 px-1 py-0.5 rounded">AMG_OWNER_PIN</code> (a strong passphrase only you know), then redeploy. Without it nobody — including you — can use the trading feature.</li>
                        <li>In BingX, go to Account → API Management → Create API Key.</li>
                        <li>Enable <b className="text-foreground">Read</b> and <b className="text-foreground">Perpetual Futures Trading</b> only. Keep <b className="text-foreground">Withdrawal OFF</b> — this site never needs it.</li>
                        <li>Add an IP whitelist if BingX offers it for your key.</li>
                        <li>In Vercel → your project → Settings → Environment Variables, add <code className="font-mono text-xs bg-muted/50 px-1 py-0.5 rounded">BINGX_API_KEY</code> and <code className="font-mono text-xs bg-muted/50 px-1 py-0.5 rounded">BINGX_API_SECRET</code>, then redeploy.</li>
                        <li>To allow confirmed trades, also add <code className="font-mono text-xs bg-muted/50 px-1 py-0.5 rounded">BINGX_ENABLE_TRADING=true</code>. Without it the account stays read-only.</li>
                        <li>For a first test, use the BingX demo (paper) account instead: add <code className="font-mono text-xs bg-muted/50 px-1 py-0.5 rounded">BINGX_DEMO=true</code> with demo API keys — it trades virtual USDT, never real money.</li>
                    </ol>
                </div>
            )}

            {status?.owner && status.configured && !status.connected && (
                <p className="text-sm text-danger">
                    Keys are configured but BingX rejected the connection: {status.error ?? 'unknown error'}
                </p>
            )}

            {status?.owner && status.connected && (
                <div className="space-y-4">
                    {status.demo && (
                        <p className="text-xs font-bold text-amber-600 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
                            DEMO MODE — virtual USDT (VST). No real money moves here.
                        </p>
                    )}
                    {!status.tradingEnabled && (
                        <p className="text-xs text-muted-foreground bg-muted/30 border border-border/50 rounded-lg px-3 py-2">
                            Read-only mode: live trading is disabled on the server (BINGX_ENABLE_TRADING is not true),
                            so the “Trade on BingX” buttons cannot place orders yet.
                        </p>
                    )}
                    {error && <p className="text-sm text-danger">{error}</p>}
                    {balance && (
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                            <div className="glass-dark rounded-lg p-3">
                                <div className="text-xs text-muted-foreground mb-1">Balance (USDT)</div>
                                <div className="font-bold">{fmt(balance.balance)}</div>
                            </div>
                            <div className="glass-dark rounded-lg p-3">
                                <div className="text-xs text-muted-foreground mb-1">Available Margin</div>
                                <div className="font-bold">{fmt(balance.availableMargin)}</div>
                            </div>
                            <div className="glass-dark rounded-lg p-3">
                                <div className="text-xs text-muted-foreground mb-1">Used Margin</div>
                                <div className="font-bold">{fmt(balance.usedMargin)}</div>
                            </div>
                            <div className="glass-dark rounded-lg p-3">
                                <div className="text-xs text-muted-foreground mb-1">Unrealised PnL</div>
                                <div className={cn('font-bold', balance.unrealizedProfit >= 0 ? 'text-success' : 'text-danger')}>
                                    {balance.unrealizedProfit >= 0 ? '+' : ''}{fmt(balance.unrealizedProfit)}
                                </div>
                            </div>
                        </div>
                    )}
                    <div>
                        <div className="text-xs text-muted-foreground mb-2 font-medium">
                            Open Positions ({positions.length})
                        </div>
                        {positions.length === 0 ? (
                            <p className="text-sm text-muted-foreground">No open futures positions on BingX.</p>
                        ) : (
                            <div className="space-y-2">
                                {positions.map((p) => (
                                    <div key={`${p.symbol}-${p.side}`} className="glass-dark rounded-lg p-3 flex flex-wrap items-center justify-between gap-2 text-sm">
                                        <span className="font-bold">{p.symbol}</span>
                                        <span className={cn('px-2 py-0.5 rounded text-xs font-bold', p.side === 'LONG' ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger')}>
                                            {p.side} {p.leverage > 0 ? `${p.leverage}x` : ''}
                                        </span>
                                        <span className="text-muted-foreground">Size {fmt(p.size, 4)}</span>
                                        <span className="text-muted-foreground">Entry {fmt(p.entryPrice, 2)}</span>
                                        <span className={cn('font-bold', p.unrealizedProfit >= 0 ? 'text-success' : 'text-danger')}>
                                            {p.unrealizedProfit >= 0 ? '+' : ''}{fmt(p.unrealizedProfit)} USDT
                                        </span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
