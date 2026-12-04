import { NextResponse } from 'next/server';
import {
    clearOwnerSessionCookie,
    isOwnerPinConfigured,
    isOwnerRequest,
    ownerSessionCookie,
    verifyOwnerPin,
} from '@/lib/bingx/ownerAuth';

export const dynamic = 'force-dynamic';

/**
 * Owner sign-in for the BingX feature.
 *
 * GET  /api/bingx/auth -> { owner: boolean } (is this browser signed
 *        in as the owner?)
 * POST /api/bingx/auth { pin } -> verifies the PIN and sets the
 *        httpOnly owner session cookie. Wrong PIN -> 401. The PIN is
 *        never returned, logged, or stored.
 * DELETE /api/bingx/auth -> clears the owner session cookie.
 */
export async function GET(req: Request) {
    return NextResponse.json({ owner: isOwnerRequest(req) });
}

export async function POST(req: Request) {
    if (!isOwnerPinConfigured()) {
        return NextResponse.json(
            { error: 'Owner sign-in is not configured on the server yet. Set AMG_OWNER_PIN as a Vercel environment variable and redeploy.' },
            { status: 503 }
        );
    }

    let body: unknown;
    try {
        body = await req.json();
    } catch {
        return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 });
    }
    const pin = (body as Record<string, unknown>)?.pin;

    if (typeof pin !== 'string' || !verifyOwnerPin(pin)) {
        return NextResponse.json({ error: 'Wrong PIN.' }, { status: 401 });
    }

    const res = NextResponse.json({ owner: true });
    res.headers.set('Set-Cookie', ownerSessionCookie());
    return res;
}

export async function DELETE() {
    const res = NextResponse.json({ owner: false });
    res.headers.set('Set-Cookie', clearOwnerSessionCookie());
    return res;
}
