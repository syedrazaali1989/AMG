import { NextResponse } from 'next/server';
import { getBingXBalance, getBingXPositions, isBingXConfigured } from '@/lib/bingx/client';
import { isOwnerRequest } from '@/lib/bingx/ownerAuth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/bingx/account
 *
 * OWNER-ONLY (401 otherwise). Read-only: USDT-M futures balance +
 * open positions from the connected BingX account. No keys are ever
 * returned. 503 while keys are not configured; 502 when BingX rejects
 * the call.
 */
export async function GET(req: Request) {
    if (!isOwnerRequest(req)) {
        return NextResponse.json({ error: 'Owner sign-in required.' }, { status: 401 });
    }
    if (!isBingXConfigured()) {
        return NextResponse.json(
            { error: 'BingX is not connected. Add BINGX_API_KEY and BINGX_API_SECRET as server environment variables, then redeploy.' },
            { status: 503 }
        );
    }

    try {
        const [balance, positions] = await Promise.all([getBingXBalance(), getBingXPositions()]);
        return NextResponse.json({ balance, positions });
    } catch (err) {
        return NextResponse.json(
            { error: err instanceof Error ? err.message : 'Failed to read BingX account.' },
            { status: 502 }
        );
    }
}
