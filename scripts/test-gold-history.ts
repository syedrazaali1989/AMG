/**
 * Unit test for server-side GOLD signal history (scripts/test-gold-history).
 *
 * Runs the REAL history code (src/lib/history/sync + resolve + store,
 * compiled with tsc, no Next server) against:
 *  - a FAKE Upstash Redis REST endpoint on 127.0.0.1 (in-memory, this file)
 *  - SCRIPTED 1H PAXG klines (no live data needed; outcomes are
 *    constructed, never invented from a live feed)
 *
 * What it proves:
 *  (a) syncGoldHistory records a first-seen gold signal (engine 'gold',
 *      id 'gold:XAU/USD (PAXG):<DIR>:<anchor>', signal.isGold true)
 *      and dedupes a re-issue of the same setup (recorded 0 second time).
 *  (b) recordGoldSignals honours the caller's bar anchor in the id.
 *  (c) Resolution walks PAXGUSDT klines (the fetcher is asserted on the
 *      symbol - the gold display pair 'XAU/USD (PAXG)' is not a Binance
 *      symbol, so a wrong symbol would leave every gold record active).
 *  (d) WIN (TP3 touched first -> COMPLETED), LOSS (SL touched first ->
 *      STOPPED, SL wins a same-candle tie), EXPIRED (72h expiry passed
 *      with neither touched), ACTIVE (live expiry, absurd levels).
 *  (e) Gold's 72h expiry is honoured (the record carries its own
 *      expiresAt; the resolver does not fall back to 48h for gold).
 *
 * Usage: npx tsc -p scripts/tsconfig.test-gold-history.json
 *        && node /tmp/amg-bt-build/scripts/test-gold-history.js
 * Exits 0 on pass, 1 on any failed assertion.
 */
import http from 'node:http';
import { syncGoldHistory, recordGoldSignals } from '@/lib/history/sync';
import { listActive, listResolved } from '@/lib/history/store';
import { getHistoryRedis } from '@/lib/history/store';
import type { Kline } from '@/lib/history/resolve';
import { MarketType, SignalDirection, SignalStatus, SignalType, Timeframe, type Signal } from '@/lib/signals/types';

const FAKE_REDIS_PORT = 6391;

let failures = 0;
function check(name: string, cond: boolean, extra = '') {
    if (cond) {
        console.log(`  PASS ${name}`);
    } else {
        failures++;
        console.log(`  FAIL ${name} ${extra}`);
    }
}

// ---------------------------------------------------------------- fake Redis
// Minimal subset of the Upstash REST protocol: single commands POSTed as a
// JSON array to /, pipelines POSTed as an array of arrays to /pipeline.
const hashes = new Map<string, Map<string, string>>();
const zsets = new Map<string, Map<string, number>>();

function runCommand(cmd: unknown[]): unknown {
    const [name, ...args] = cmd.map(String);
    switch (name.toUpperCase()) {
        case 'HSET': {
            const m = hashes.get(String(cmd[1])) ?? new Map<string, string>();
            let added = 0;
            for (let i = 2; i + 1 < cmd.length; i += 2) {
                if (!m.has(String(cmd[i]))) added++;
                m.set(String(cmd[i]), String(cmd[i + 1]));
            }
            hashes.set(String(cmd[1]), m);
            return added;
        }
        case 'HGETALL': {
            const m = hashes.get(String(cmd[1]));
            const out: string[] = [];
            if (m) for (const [f, v] of m) out.push(f, v);
            return out;
        }
        case 'HDEL': {
            const m = hashes.get(String(cmd[1]));
            if (!m) return 0;
            let n = 0;
            for (let i = 2; i < cmd.length; i++) if (m.delete(String(cmd[i]))) n++;
            return n;
        }
        case 'HLEN': {
            return hashes.get(String(cmd[1]))?.size ?? 0;
        }
        case 'ZADD': {
            const m = zsets.get(String(cmd[1])) ?? new Map<string, number>();
            // Skip option tokens (NX/XX/CH/INCR); then (score, member) pairs.
            const rest = args.slice(1).filter(a => !/^(NX|XX|CH|INCR)$/i.test(a));
            let added = 0;
            for (let i = 0; i + 1 < rest.length; i += 2) {
                const score = parseFloat(rest[i]);
                const member = rest[i + 1];
                if (!m.has(member)) added++;
                m.set(member, score);
            }
            zsets.set(String(cmd[1]), m);
            return added;
        }
        case 'ZRANGE': {
            const m = zsets.get(String(cmd[1]));
            if (!m) return [];
            const entries = [...m.entries()].sort((a, b) => a[1] - b[1]);
            const rev = cmd.some(c => String(c).toLowerCase() === 'rev');
            if (rev) entries.reverse();
            const min = parseInt(String(cmd[2]), 10);
            const max = parseInt(String(cmd[3]), 10);
            const end = max < 0 ? entries.length + max + 1 : max + 1;
            return entries.slice(min, end).map(([member]) => member);
        }
        case 'ZCARD': {
            return zsets.get(String(cmd[1]))?.size ?? 0;
        }
        case 'ZREM': {
            const m = zsets.get(String(cmd[1]));
            if (!m) return 0;
            let n = 0;
            for (let i = 2; i < cmd.length; i++) if (m.delete(String(cmd[i]))) n++;
            return n;
        }
        default:
            throw new Error(`fake redis: unsupported command ${name}`);
    }
}

const fakeRedis = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
        try {
            const parsed = JSON.parse(body || '[]') as unknown;
            let result: unknown;
            if (req.url === '/pipeline') {
                result = (parsed as unknown[][]).map(c => ({ result: runCommand(c) }));
            } else {
                result = { result: runCommand(parsed as unknown[]) };
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(result));
        } catch (err) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: String(err) }));
        }
    });
});

// ---------------------------------------------------------------- helpers
const HOUR = 3600 * 1000;

function goldSignal(opts: {
    id: string;
    direction: SignalDirection;
    entry: number;
    sl: number;
    tp1: number;
    tp2: number;
    tp3: number;
    issuedMs: number;
    expiresMs: number;
}): Signal {
    return {
        id: opts.id,
        marketType: MarketType.CRYPTO,
        signalType: SignalType.FUTURE,
        direction: opts.direction,
        status: SignalStatus.ACTIVE,
        pair: 'XAU/USD (PAXG)',
        entryPrice: opts.entry,
        currentPrice: opts.entry,
        stopLoss: opts.sl,
        takeProfit: opts.tp3,
        takeProfit1: opts.tp1,
        takeProfit2: opts.tp2,
        takeProfit3: opts.tp3,
        confidence: 65,
        timestamp: new Date(opts.issuedMs),
        expiresAt: new Date(opts.expiresMs),
        timeframe: Timeframe.ONE_HOUR,
        rsi: 55,
        isGold: true,
        tp1Hit: false,
        tp2Hit: false,
        tp3Hit: false,
        profitLossPercentage: 0
    };
}

/** One scripted 1H candle. */
function k(openMs: number, high: number, low: number, close: number): Kline {
    return { openTime: openMs, high, low, close };
}

async function main() {
    await new Promise<void>(r => fakeRedis.listen(FAKE_REDIS_PORT, '127.0.0.1', () => r()));
    process.env.UPSTASH_REDIS_REST_URL = `http://127.0.0.1:${FAKE_REDIS_PORT}`;
    process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';
    console.log(`fake Upstash Redis on 127.0.0.1:${FAKE_REDIS_PORT}`);

    const redis = getHistoryRedis();
    if (!redis) throw new Error('no history redis (env not picked up)');
    console.log('history redis configured');

    const now = Date.now();
    const issuedMs = Math.floor((now - 5 * HOUR) / HOUR) * HOUR; // 5h ago, hour-aligned
    const expiresMs = issuedMs + 72 * HOUR;

    // --- (a) record a first-seen gold signal + dedupe ---
    const sig = goldSignal({
        id: 'gold-PAXGUSDT-test-win', direction: SignalDirection.LONG,
        entry: 3600, sl: 3560, tp1: 3612, tp2: 3624, tp3: 3636,
        issuedMs, expiresMs
    });
    const seenSymbols: string[] = [];
    const fetcher = async (symbol: string, interval: '1h' | '5m'): Promise<Kline[]> => {
        seenSymbols.push(`${symbol}|${interval}`);
        // WIN: first walked candle touches TP3 (high 3640) without touching SL.
        return [k(issuedMs + HOUR, 3640, 3590, 3630)];
    };

    let summary = await syncGoldHistory([sig], fetcher);
    check('record first gold signal', summary.recorded === 1, JSON.stringify(summary));
    // The resolve step runs in the same call: TP3 touched -> WIN.
    check('gold WIN resolved in same call', summary.resolved === 1 && summary.wins === 1, JSON.stringify(summary));
    check('fetcher asked for PAXGUSDT 1h', seenSymbols.includes('PAXGUSDT|1h'), seenSymbols.join(','));
    check('no XAUUSD symbol ever requested', !seenSymbols.some(s => s.includes('XAU')), seenSymbols.join(','));

    const resolved = await listResolved(redis, 100);
    const win = resolved.find(r => r.sourceId === 'gold-PAXGUSDT-test-win');
    check('WIN record in resolved list', !!win, `found ${resolved.length}`);
    check('WIN record engine is gold', win?.engine === 'gold', String(win?.engine));
    check('WIN record id starts gold:', win?.id.startsWith('gold:XAU/USD (PAXG):LONG:') ?? false, String(win?.id));
    check('WIN record signal.isGold true', (win?.signal as Signal).isGold === true);
    check('WIN status COMPLETED', win?.signal.status === SignalStatus.COMPLETED, String(win?.signal.status));
    check('WIN exit price is TP3', win?.signal.exitPrice === 3636, String(win?.signal.exitPrice));
    check('WIN P&L positive', (win?.signal.profitLossPercentage ?? 0) > 0, String(win?.signal.profitLossPercentage));

    // --- (a2) dedupe: re-issue the same setup -> recorded 0 ---
    const again = await syncGoldHistory([sig], fetcher);
    // The record already resolved, so a re-issue IS a new setup: it records
    // again (previous one resolved). Dedupe only applies while ACTIVE.
    check('re-issue after resolution records a fresh setup', again.recorded === 1, JSON.stringify(again));

    // --- (b) recordGoldSignals honours the caller bar anchor ---
    const anchorMs = Math.floor((now - 2 * HOUR) / HOUR) * HOUR;
    const sig2 = goldSignal({
        id: 'gold-PAXGUSDT-test-anchor', direction: SignalDirection.SHORT,
        entry: 3600, sl: 3640, tp1: 3588, tp2: 3576, tp3: 3564,
        issuedMs: anchorMs, expiresMs: anchorMs + 72 * HOUR
    });
    const recCount = await recordGoldSignals([sig2], new Map([['XAU/USD (PAXG)', anchorMs]]));
    check('recordGoldSignals recorded 1', recCount === 1, String(recCount));
    const actives = await listActive(redis);
    const anchored = actives.find(r => r.sourceId === 'gold-PAXGUSDT-test-anchor');
    check('anchor id uses the bar ISO', anchored?.id === `gold:XAU/USD (PAXG):SHORT:${new Date(anchorMs).toISOString()}`, String(anchored?.id));

    // Dedupe while ACTIVE: same pair+direction re-issue records 0.
    const sig2b = goldSignal({
        id: 'gold-PAXGUSDT-test-anchor-2', direction: SignalDirection.SHORT,
        entry: 3595, sl: 3640, tp1: 3588, tp2: 3576, tp3: 3564,
        issuedMs: anchorMs + HOUR, expiresMs: anchorMs + 73 * HOUR
    });
    const recCount2 = await recordGoldSignals([sig2b], new Map([['XAU/USD (PAXG)', anchorMs + HOUR]]));
    check('re-issue while ACTIVE deduped (recorded 0)', recCount2 === 0, String(recCount2));

    // --- (c) LOSS: SL touched first (and SL wins a same-candle tie) ---
    const lossFetcher = async (): Promise<Kline[]> => [
        k(anchorMs + HOUR, 3645, 3550, 3590) // high touches SL 3640 AND low 3550: SL wins
    ];
    const lossSummary = await syncGoldHistory([], lossFetcher);
    check('LOSS resolved', lossSummary.resolved === 1 && lossSummary.losses === 1, JSON.stringify(lossSummary));
    const lossRec = (await listResolved(redis, 100)).find(r => r.sourceId === 'gold-PAXGUSDT-test-anchor');
    check('LOSS status STOPPED', lossRec?.signal.status === SignalStatus.STOPPED, String(lossRec?.signal.status));
    check('LOSS exit price is SL', lossRec?.signal.exitPrice === 3640, String(lossRec?.signal.exitPrice));

    // --- (d) EXPIRED: absurd levels, expiry in the past ---
    const expIssued = now - 73 * HOUR;
    const expSig = goldSignal({
        id: 'gold-PAXGUSDT-test-expired', direction: SignalDirection.LONG,
        entry: 3600, sl: 1000, tp1: 3612, tp2: 3624, tp3: 9000,
        issuedMs: Math.floor(expIssued / HOUR) * HOUR, expiresMs: now - HOUR
    });
    const hoverFetcher = async (): Promise<Kline[]> => {
        const out: Kline[] = [];
        for (let i = 1; i <= 72; i++) out.push(k(Math.floor(expIssued / HOUR) * HOUR + i * HOUR, 3610, 3590, 3600));
        return out;
    };
    const expSummary = await syncGoldHistory([expSig], hoverFetcher);
    check('EXPIRED resolved', expSummary.resolved === 1 && expSummary.expired === 1, JSON.stringify(expSummary));
    const expRec = (await listResolved(redis, 100)).find(r => r.sourceId === 'gold-PAXGUSDT-test-expired');
    check('EXPIRED status EXPIRED', expRec?.signal.status === SignalStatus.EXPIRED, String(expRec?.signal.status));

    // --- (e) ACTIVE: absurd levels, live expiry -> stays active ---
    const actSig = goldSignal({
        id: 'gold-PAXGUSDT-test-active', direction: SignalDirection.LONG,
        entry: 3600, sl: 1000, tp1: 3612, tp2: 3624, tp3: 9000,
        issuedMs: Math.floor((now - HOUR) / HOUR) * HOUR, expiresMs: now + 71 * HOUR
    });
    const actSummary = await syncGoldHistory([actSig], hoverFetcher);
    check('ACTIVE stays active (resolved 0)', actSummary.resolved === 0, JSON.stringify(actSummary));
    const stillActive = (await listActive(redis)).find(r => r.sourceId === 'gold-PAXGUSDT-test-active');
    check('ACTIVE record still in active set', !!stillActive);

    // --- (f) 72h expiry honoured, not 48h: a record 50h old with live 72h
    // expiry and no touch must stay ACTIVE (a 48h fallback would expire it).
    const oldIssued = now - 50 * HOUR;
    const oldSig = goldSignal({
        id: 'gold-PAXGUSDT-test-72h', direction: SignalDirection.LONG,
        entry: 3600, sl: 1000, tp1: 3612, tp2: 3624, tp3: 9000,
        issuedMs: Math.floor(oldIssued / HOUR) * HOUR, expiresMs: Math.floor(oldIssued / HOUR) * HOUR + 72 * HOUR
    });
    const oldSummary = await syncGoldHistory([oldSig], hoverFetcher);
    check('50h-old gold record with 72h expiry stays ACTIVE', oldSummary.resolved === 0, JSON.stringify(oldSummary));

    fakeRedis.close();
    console.log(failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`);
    process.exit(failures === 0 ? 0 : 1);
}

main().catch(err => {
    console.error('TEST ERROR:', err);
    process.exit(1);
});
