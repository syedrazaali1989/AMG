/**
 * Owner-only gate for the BingX feature — SERVER ONLY.
 *
 * Why: the BingX keys belong to the site owner and sit in server env
 * vars. The site is public, so if trading were open to every visitor,
 * anyone could place orders on the owner's account. Nothing in the
 * BingX feature is therefore usable without an owner session:
 *  - the balance/positions widget and the "Trade on BingX" button are
 *    hidden from visitors (client checks /api/bingx/status -> owner),
 *  - /api/bingx/account and /api/bingx/order reject non-owner calls
 *    with 401 before they touch BingX at all.
 *
 * How it works (no full auth system, no user database):
 *  - The owner sets ONE secret in Vercel env vars: AMG_OWNER_PIN
 *    (any strong passphrase, e.g. 20+ random characters).
 *  - The owner signs in once via POST /api/bingx/auth { pin }. The
 *    server verifies the PIN with a timing-safe hash comparison and
 *    sets an httpOnly session cookie `amg_owner` whose value is an
 *    HMAC of a fixed string keyed by the PIN. The cookie is checked
 *    on every BingX route by recomputing the HMAC — there is no
 *    server-side session store to leak, and the PIN itself never
 *    leaves the server.
 *  - Visitors never see the PIN field's value, the keys, or whether
 *    keys are even configured: unauthenticated status calls answer
 *    only { owner: false }.
 */

import crypto from 'crypto';

const COOKIE_NAME = 'amg_owner';
const SESSION_LABEL = 'amg-owner-v1';

function sha256Hex(value: string): string {
    return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Timing-safe equality for two hex digests (fixed length). */
function safeEqualHex(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

/** True when the owner PIN is configured on the server. */
export function isOwnerPinConfigured(): boolean {
    return Boolean(process.env.AMG_OWNER_PIN);
}

/** Verify a submitted PIN against the server env var (timing-safe). */
export function verifyOwnerPin(pin: string): boolean {
    const expected = process.env.AMG_OWNER_PIN;
    if (!expected || typeof pin !== 'string' || pin.length === 0) return false;
    return safeEqualHex(sha256Hex(pin), sha256Hex(expected));
}

/** Session token for a verified owner: HMAC keyed by the PIN. */
export function createOwnerSessionToken(): string {
    const pin = process.env.AMG_OWNER_PIN;
    if (!pin) throw new Error('Owner PIN is not configured on the server.');
    return crypto.createHmac('sha256', pin).update(SESSION_LABEL).digest('hex');
}

/** Verify a session token by recomputing it (timing-safe). */
export function verifyOwnerSessionToken(token: string | undefined): boolean {
    if (!token || !isOwnerPinConfigured()) return false;
    try {
        return safeEqualHex(token, createOwnerSessionToken());
    } catch {
        return false;
    }
}

function readCookie(header: string | null, name: string): string | undefined {
    if (!header) return undefined;
    for (const part of header.split(';')) {
        const [k, ...rest] = part.trim().split('=');
        if (k === name) return decodeURIComponent(rest.join('='));
    }
    return undefined;
}

/** True when this request carries a valid owner session cookie. */
export function isOwnerRequest(req: Request): boolean {
    return verifyOwnerSessionToken(readCookie(req.headers.get('cookie'), COOKIE_NAME));
}

/** Set-Cookie header value for a fresh owner session (30 days). */
export function ownerSessionCookie(): string {
    const token = createOwnerSessionToken();
    const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
    return `${COOKIE_NAME}=${token}; HttpOnly; Path=/; Max-Age=${30 * 24 * 60 * 60}; SameSite=Lax${secure}`;
}

/** Set-Cookie header value that clears the owner session. */
export function clearOwnerSessionCookie(): string {
    return `${COOKIE_NAME}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax`;
}
