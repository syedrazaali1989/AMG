/**
 * BingX exchange client — SERVER ONLY.
 *
 * Never import this module from a client component. API keys live only in
 * server environment variables (BINGX_API_KEY / BINGX_API_SECRET) and are
 * never sent to the browser, never written to localStorage, never logged,
 * and never committed to the repo.
 *
 * Auth (BingX official API docs, open-api.bingx.com):
 *  - Header `X-BX-APIKEY: <api key>`
 *  - `timestamp` (ms, within 5s of server time) + `recvWindow` params
 *  - Signature = HMAC-SHA256 hex of the query string built from ALL params
 *    sorted by key in ASCII ascending order, values NOT URL-encoded,
 *    joined as `key=value&key2=value2`, then appended as `&signature=...`
 *  - USDT-M perpetual futures live on https://open-api.bingx.com
 *  - Demo (paper) trading lives on https://open-api-vst.bingx.com and
 *    uses virtual USDT (VST) with demo API keys.
 *
 * This feature is READ-ONLY by default. Placing an order requires the
 * explicit server flag BINGX_ENABLE_TRADING=true AND a per-request
 * confirmation from the user — there is no auto-trading anywhere.
 * The feature only needs Trade permission on the key; it must NEVER be
 * given Withdrawal permission.
 */

import crypto from 'crypto';

const PROD_BASE_URL = 'https://open-api.bingx.com';
const DEMO_BASE_URL = 'https://open-api-vst.bingx.com';

/** True when the server has BingX API keys configured. */
export function isBingXConfigured(): boolean {
    return Boolean(process.env.BINGX_API_KEY && process.env.BINGX_API_SECRET);
}

/** True when the demo (paper-trading, VST) endpoint is selected. */
export function isBingXDemoMode(): boolean {
    return process.env.BINGX_DEMO === 'true';
}

/**
 * Live order placement is OFF unless the server owner explicitly enables
 * it. Read-only calls (status / balance / positions) work without this.
 */
export function isBingXTradingEnabled(): boolean {
    return process.env.BINGX_ENABLE_TRADING === 'true';
}

function baseUrl(): string {
    return isBingXDemoMode() ? DEMO_BASE_URL : PROD_BASE_URL;
}

/**
 * Build the BingX signature: sort params by key (ASCII), join as
 * key=value (values NOT URL-encoded), HMAC-SHA256 with the secret.
 * Exported so the signing logic can be unit-tested against a known
 * vector (openssl) without any network call.
 */
export function signParams(
    params: Record<string, string | number>,
    secret: string
): string {
    const queryString = Object.keys(params)
        .sort()
        .map((k) => `${k}=${params[k]}`)
        .join('&');
    return crypto.createHmac('sha256', secret).update(queryString).digest('hex');
}

export interface BingXError extends Error {
    code?: number;
}

export interface BingXBalance {
    asset: string;
    balance: number;
    equity: number;
    availableMargin: number;
    usedMargin: number;
    unrealizedProfit: number;
}

export interface BingXPosition {
    symbol: string;
    side: 'LONG' | 'SHORT';
    size: number;
    entryPrice: number;
    markPrice: number;
    unrealizedProfit: number;
    leverage: number;
}

interface BingXResponse<T> {
    code: number;
    msg?: string;
    data: T;
}

function bingxErrorMessage(code: number, msg?: string): string {
    // 100419 = request IP not on the key's whitelist; 100400 = bad signature
    if (code === 100419) {
        return 'BingX rejected the request: this server IP is not on the API key whitelist. Add the server IP in BingX API Management.';
    }
    if (code === 100400) {
        return 'BingX rejected the request: bad API signature. Check that the API key and secret match.';
    }
    if (code === 100500) {
        return 'BingX rejected the request: API key invalid or expired. Create a fresh key in BingX API Management.';
    }
    return msg ? `BingX error ${code}: ${msg}` : `BingX error ${code}`;
}

function num(value: unknown): number {
    const n = typeof value === 'string' ? parseFloat(value) : typeof value === 'number' ? value : NaN;
    return Number.isFinite(n) ? n : 0;
}

/**
 * One signed BingX request. Params go in the query string for both GET
 * and POST (per the official swap v2 docs); the signature covers them.
 * Throws on missing keys, HTTP failure, or a non-zero BingX code.
 * Key material is never included in any thrown message or log.
 */
async function bingxRequest<T>(
    path: string,
    params: Record<string, string | number> = {},
    method: 'GET' | 'POST' = 'GET'
): Promise<T> {
    const apiKey = process.env.BINGX_API_KEY;
    const secret = process.env.BINGX_API_SECRET;
    if (!apiKey || !secret) {
        throw new Error('BingX API keys are not configured on the server.');
    }

    const allParams: Record<string, string | number> = {
        ...params,
        timestamp: Date.now(),
        recvWindow: 5000,
    };
    const signature = signParams(allParams, secret);
    const query = new URLSearchParams();
    for (const key of Object.keys(allParams).sort()) {
        query.set(key, String(allParams[key]));
    }
    query.set('signature', signature);

    const res = await fetch(`${baseUrl()}${path}?${query.toString()}`, {
        method,
        headers: { 'X-BX-APIKEY': apiKey },
        cache: 'no-store',
    });

    if (!res.ok) {
        throw new Error(`BingX request failed with HTTP ${res.status}`);
    }

    const json = (await res.json()) as BingXResponse<T>;
    if (json.code !== 0) {
        const err: BingXError = new Error(bingxErrorMessage(json.code, json.msg));
        err.code = json.code;
        throw err;
    }
    return json.data;
}

/** Convert an AMG pair ("BTC/USDT") to a BingX symbol ("BTC-USDT"). */
export function toBingXSymbol(pair: string): string {
    const symbol = pair.trim().toUpperCase().replace('/', '-');
    if (!/^[A-Z0-9]+-USDT$/.test(symbol)) {
        throw new Error(`Pair "${pair}" is not a BingX USDT perpetual symbol.`);
    }
    return symbol;
}

/** Quantity (base asset) for a market order from margin, leverage, price. */
export function computeQuantity(marginUsdt: number, leverage: number, price: number): number {
    if (!Number.isFinite(marginUsdt) || marginUsdt <= 0) throw new Error('Margin must be greater than 0.');
    if (!Number.isFinite(leverage) || leverage < 1 || leverage > 20) throw new Error('Leverage must be between 1x and 20x.');
    if (!Number.isFinite(price) || price <= 0) throw new Error('Price must be greater than 0.');
    return (marginUsdt * leverage) / price;
}

/** Read-only probe used by /api/bingx/status: can we reach BingX? */
export async function probeBingXConnection(): Promise<{ ok: boolean; error?: string }> {
    try {
        await getBingXBalance();
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Unknown error' };
    }
}

/** USDT-M futures account balance (read-only). */
export async function getBingXBalance(): Promise<BingXBalance> {
    const data = await bingxRequest<
        | { balance?: Record<string, unknown> }
        | Array<Record<string, unknown>>
    >('/openApi/swap/v2/user/balance');
    // Docs return data.balance as an object; tolerate an array shape too.
    const raw = Array.isArray(data) ? data.find((b) => b.asset === 'USDT') ?? data[0] : data.balance ?? data;
    const r = (raw ?? {}) as Record<string, unknown>;
    return {
        asset: typeof r.asset === 'string' ? r.asset : 'USDT',
        balance: num(r.balance),
        equity: num(r.equity ?? r.balance),
        availableMargin: num(r.availableMargin),
        usedMargin: num(r.usedMargin),
        unrealizedProfit: num(r.unrealizedProfit),
    };
}

/** Open USDT-M perpetual positions (read-only). */
export async function getBingXPositions(): Promise<BingXPosition[]> {
    const data = await bingxRequest<Array<Record<string, unknown>>>(
        '/openApi/swap/v2/user/positions'
    );
    if (!Array.isArray(data)) return [];
    return data
        .filter((p) => num(p.positionAmt) !== 0)
        .map((p) => {
            const amt = num(p.positionAmt);
            return {
                symbol: typeof p.symbol === 'string' ? p.symbol : '',
                side: amt > 0 ? ('LONG' as const) : ('SHORT' as const),
                size: Math.abs(amt),
                entryPrice: num(p.entryPrice ?? p.avgPrice),
                markPrice: num(p.markPrice),
                unrealizedProfit: num(p.unrealisedProfit ?? p.unrealizedProfit),
                leverage: num(p.leverage) || 0,
            };
        });
}

/** Hedge mode (dual-side) or one-way? Decides the positionSide to send. */
export async function isBingXHedgeMode(): Promise<boolean> {
    const data = await bingxRequest<Record<string, unknown> | boolean>(
        '/openApi/swap/v2/trade/positionMode'
    );
    if (typeof data === 'boolean') return data;
    if (typeof data?.dualSidePosition === 'boolean') return data.dualSidePosition;
    if (typeof data?.dualSide === 'boolean') return data.dualSide;
    return false; // one-way mode is the BingX default
}

async function setBingXLeverage(symbol: string, leverage: number, hedgeMode: boolean, side: 'LONG' | 'SHORT'): Promise<void> {
    const params: Record<string, string | number> = { symbol, leverage };
    // In hedge mode the leverage is set per side; in one-way mode no side.
    if (hedgeMode) params.side = side;
    await bingxRequest('/openApi/swap/v2/trade/leverage', params, 'POST');
}

export interface BingXOrderResult {
    orderId: string;
    symbol: string;
    side: 'LONG' | 'SHORT';
    quantity: number;
    leverage: number;
}

/**
 * Place ONE market order on BingX. Server-side gate: trading must be
 * explicitly enabled (BINGX_ENABLE_TRADING=true) — otherwise this
 * throws before any request is made. Called only from the order API
 * route after the user confirmed the trade in the UI. No caller in
 * this codebase places orders automatically or in the background.
 */
export async function placeBingXMarketOrder(args: {
    symbol: string;
    side: 'LONG' | 'SHORT';
    quantity: number;
    leverage: number;
}): Promise<BingXOrderResult> {
    if (!isBingXTradingEnabled()) {
        throw new Error('Live trading is disabled on this server (BINGX_ENABLE_TRADING is not true).');
    }
    if (!Number.isFinite(args.quantity) || args.quantity <= 0) {
        throw new Error('Order quantity must be greater than 0.');
    }
    if (!Number.isFinite(args.leverage) || args.leverage < 1 || args.leverage > 20) {
        throw new Error('Leverage must be between 1x and 20x.');
    }

    const hedgeMode = await isBingXHedgeMode();
    await setBingXLeverage(args.symbol, args.leverage, hedgeMode, args.side);

    const data = await bingxRequest<Record<string, unknown>>(
        '/openApi/swap/v2/trade/order',
        {
            symbol: args.symbol,
            side: args.side === 'LONG' ? 'BUY' : 'SELL',
            // Hedge mode: LONG/SHORT. One-way mode: BOTH.
            positionSide: hedgeMode ? args.side : 'BOTH',
            type: 'MARKET',
            quantity: args.quantity,
        },
        'POST'
    );

    const order = (data?.order ?? data) as Record<string, unknown>;
    const orderId = order?.orderId ?? order?.id;
    if (typeof orderId !== 'string' && typeof orderId !== 'number') {
        throw new Error('BingX accepted the request but returned no order id.');
    }
    return {
        orderId: String(orderId),
        symbol: args.symbol,
        side: args.side,
        quantity: args.quantity,
        leverage: args.leverage,
    };
}
