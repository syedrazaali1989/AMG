import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/scalping/signals — DISABLED (2026-12-01, owner decision).
 *
 * The old scalping engine (5m candles, 15-60 minute targets) was
 * backtested on 90 days of market data — 27,992 trades, 11.3% win
 * rate, expectancy -0.403R — and did not perform, so signal
 * generation is switched off. Live Nov 24-29 agreed: 78 resolved
 * signals, 4 WIN / 43 LOSS / 31 EXPIRED (8.5% win).
 *
 * This route stays live so existing callers (the /scalping page, the
 * dashboard auto-generator) keep working: it returns an empty signal
 * list with disabled:true. It makes NO Binance calls and records
 * NOTHING to history. The verified completed-signals history is
 * untouched (src/lib/history, /scalping/completed) and stale actives
 * keep resolving through the watcher's resolveHistory().
 */

export async function GET(request: NextRequest) {
    const { searchParams } = new URL(request.url);
    const market = (searchParams.get('market') || 'CRYPTO').toUpperCase();

    if (market !== 'CRYPTO') {
        return NextResponse.json(
            { error: 'Only CRYPTO scalping signals are served: forex scalping has no live 5-minute data source' },
            { status: 400 }
        );
    }

    return NextResponse.json({
        signals: [],
        disabled: true,
        pairsScanned: 0,
        generatedAt: new Date().toISOString(),
        cached: false
    });
}
