import { NextResponse } from 'next/server';
import {
    computeQuantity,
    isBingXConfigured,
    isBingXTradingEnabled,
    placeBingXMarketOrder,
    toBingXSymbol,
} from '@/lib/bingx/client';
import { isOwnerRequest } from '@/lib/bingx/ownerAuth';

export const dynamic = 'force-dynamic';

/**
 * POST /api/bingx/order
 *
 * OWNER-ONLY — a visitor's call is rejected with 401 before any other
 * check, so nobody but the signed-in owner can place an order on the
 * owner's BingX account. Then the usual gates apply (see below).
 *
 * Places ONE market order on BingX — only after the user confirmed the
 * trade in the UI. Body:
 *  { pair: "BTC/USDT", side: "LONG" | "SHORT", marginUsdt: number,
 *    leverage: number (1-20), entryPrice: number, confirmed: true }
 *
 * Hard gates, in order:
 *  0. Caller must carry a valid owner session cookie.
 *  1. Keys must be configured on the server.
 *  2. Live trading must be explicitly enabled (BINGX_ENABLE_TRADING=true)
 *     — it is OFF by default, so a key with Trade permission alone can
 *     never place an order through this site.
 *  3. `confirmed` must be true — the UI only sends it after the user
 *     reviewed pair, side, size, leverage and margin and pressed Confirm.
 *  4. Strict validation: symbol shape, side, margin 1–10000 USDT,
 *     leverage 1–20x, entry price > 0.
 *
 * No auto-trading: nothing in this codebase calls this route except the
 * confirm button in the trade dialog. Keys are never logged or returned.
 */
export async function POST(req: Request) {
    if (!isOwnerRequest(req)) {
        return NextResponse.json({ error: 'Owner sign-in required.' }, { status: 401 });
    }

    let body: unknown;
    try {
        body = await req.json();
    } catch {
        return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
    }

    const b = (body ?? {}) as Record<string, unknown>;

    if (!isBingXConfigured()) {
        return NextResponse.json({ error: 'BingX is not connected. Configure API keys first.' }, { status: 503 });
    }
    if (!isBingXTradingEnabled()) {
        return NextResponse.json(
            { error: 'Live trading is disabled on this server. Set BINGX_ENABLE_TRADING=true to allow confirmed trades.' },
            { status: 403 }
        );
    }
    if (b.confirmed !== true) {
        return NextResponse.json({ error: 'Trade was not confirmed. Review the order and confirm it first.' }, { status: 400 });
    }

    const pair = typeof b.pair === 'string' ? b.pair : '';
    const side = b.side === 'LONG' || b.side === 'SHORT' ? b.side : null;
    const marginUsdt = typeof b.marginUsdt === 'number' ? b.marginUsdt : NaN;
    const leverage = typeof b.leverage === 'number' ? b.leverage : NaN;
    const entryPrice = typeof b.entryPrice === 'number' ? b.entryPrice : NaN;

    if (!side) {
        return NextResponse.json({ error: 'side must be LONG or SHORT.' }, { status: 400 });
    }
    if (!Number.isFinite(marginUsdt) || marginUsdt < 1 || marginUsdt > 10000) {
        return NextResponse.json({ error: 'Margin must be between 1 and 10000 USDT.' }, { status: 400 });
    }
    if (!Number.isFinite(leverage) || leverage < 1 || leverage > 20) {
        return NextResponse.json({ error: 'Leverage must be between 1x and 20x.' }, { status: 400 });
    }
    if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
        return NextResponse.json({ error: 'Entry price must be greater than 0.' }, { status: 400 });
    }

    let symbol: string;
    let quantity: number;
    try {
        symbol = toBingXSymbol(pair);
        quantity = computeQuantity(marginUsdt, leverage, entryPrice);
    } catch (err) {
        return NextResponse.json(
            { error: err instanceof Error ? err.message : 'Invalid order.' },
            { status: 400 }
        );
    }

    try {
        const result = await placeBingXMarketOrder({ symbol, side, quantity, leverage });
        return NextResponse.json({ ok: true, ...result, marginUsdt });
    } catch (err) {
        // Only the message is returned; it never contains key material.
        return NextResponse.json(
            { error: err instanceof Error ? err.message : 'Order failed.' },
            { status: 502 }
        );
    }
}
