import { NextResponse } from 'next/server';
import { isBingXConfigured, isBingXDemoMode, isBingXTradingEnabled, probeBingXConnection } from '@/lib/bingx/client';
import { isOwnerRequest } from '@/lib/bingx/ownerAuth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/bingx/status
 *
 * OWNER-ONLY. Visitors get only { owner: false } — never whether keys
 * are configured, whether the connection works, or any error detail.
 * The owner gets the read-only connection probe. Keys are never exposed.
 *
 * { owner, configured, demo, tradingEnabled, connected, error? }
 *  - configured=false: no keys on the server yet (setup state)
 *  - connected=false: keys exist but BingX rejected them (see error)
 */
export async function GET(req: Request) {
    if (!isOwnerRequest(req)) {
        return NextResponse.json({ owner: false });
    }

    const configured = isBingXConfigured();

    if (!configured) {
        return NextResponse.json({
            owner: true,
            configured: false,
            demo: isBingXDemoMode(),
            tradingEnabled: isBingXTradingEnabled(),
            connected: false,
            error: 'BingX API keys are not configured on the server yet.',
        });
    }

    const probe = await probeBingXConnection();
    return NextResponse.json({
        owner: true,
        configured: true,
        demo: isBingXDemoMode(),
        tradingEnabled: isBingXTradingEnabled(),
        connected: probe.ok,
        error: probe.ok ? undefined : probe.error,
    });
}
