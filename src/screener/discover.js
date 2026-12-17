// Finds every pump.fun coin paired with AgenC (bonding curve quoteMint == AgenC),
// resolves its mint and metadata, and keeps market data fresh.
import { PublicKey } from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { db } from '../db.js';
import { config, chainReady } from '../config.js';
import { withRpc } from '../rpc.js';
import { AGENC, PUMP_PROGRAM_ID, bondingCurvePda } from '../launchpad/pump.js';
import { coinMarket } from '../launchpad/market.js';

const S = () => db.collection('lp_scr');
const QUOTE_OFFSET = 83; // 8 disc + 5 u64 + complete + creator + mayhem + cashback
const SCAN_HOURS = () => Number(process.env.SCREENER_SCAN_HOURS || 24);
const helius = () => `https://mainnet.helius-rpc.com/?api-key=${config.heliusKey}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function isAgencPaired(mint) {
  const info = await withRpc((c) => c.getAccountInfo(bondingCurvePda(new PublicKey(mint)))).catch(() => null);
  return Boolean(info && info.owner.equals(PUMP_PROGRAM_ID) && info.data.length >= QUOTE_OFFSET + 32 && new PublicKey(info.data.subarray(QUOTE_OFFSET, QUOTE_OFFSET + 32)).equals(AGENC));
}

async function scanCurves() {
  let key = null; const found = [];
  for (let pages = 0, errs = 0; pages < 20000;) {
    const r = await fetch(helius(), { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getProgramAccountsV2', params: [PUMP_PROGRAM_ID.toBase58(), { encoding: 'base64', dataSlice: { offset: 0, length: 0 }, filters: [{ memcmp: { offset: QUOTE_OFFSET, bytes: AGENC.toBase58() } }], limit: 10000, ...(key ? { paginationKey: key } : {}) }] }) }).then((x) => x.json()).catch(() => null);
    if (!r || r.error) { if (++errs > 20) throw new Error('scan failed'); await sleep(1500); continue; }
    found.push(...r.result.accounts.map((a) => a.pubkey));
    key = r.result.paginationKey; pages++;
    if (!key) break;
    await sleep(120);
  }
  return found;
}

async function resolveMint(curve) {
  for (const programId of [TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID]) {
    const r = await withRpc((c) => c.getTokenAccountsByOwner(new PublicKey(curve), { programId })).catch(() => null);
    for (const a of r?.value || []) {
      const mint = new PublicKey(a.account.data.subarray(0, 32));
      if (!mint.equals(AGENC) && bondingCurvePda(mint).toBase58() === curve) return mint.toBase58();
    }
  }
  return null;
}

async function fetchMeta(mints) {
  const r = await fetch(helius(), { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAssetBatch', params: { ids: mints } }) }).then((x) => x.json()).catch(() => null);
  const out = {};
  for (const a of r?.result || []) {
    if (!a?.id) continue;
    const md = a.content?.metadata || {};
    out[a.id] = { name: md.name || '', symbol: md.symbol || '', image: a.content?.files?.[0]?.cdn_uri || a.content?.links?.image || a.content?.files?.[0]?.uri || '', description: md.description || '' };
  }
  return out;
}

export async function addCoin(mint, extra = {}) {
  const curve = bondingCurvePda(new PublicKey(mint)).toBase58();
  await S().updateOne({ _id: curve }, { $setOnInsert: { _id: curve, discoveredAt: new Date() }, $set: { mint, ...extra } }, { upsert: true });
  const meta = (await fetchMeta([mint]))[mint];
  if (meta) await S().updateOne({ _id: curve }, { $set: { ...meta, metaAt: new Date() } });
  await refreshMarkets([mint]);
}

let scanning = false;
export async function runScan() {
  if (scanning) return; scanning = true;
  try {
    const curves = await scanCurves();
    if (curves.length) await S().bulkWrite(curves.map((c) => ({ updateOne: { filter: { _id: c }, update: { $setOnInsert: { _id: c, discoveredAt: new Date() } }, upsert: true } })), { ordered: false });
    await db.collection('lp_meta').updateOne({ _id: 'screener' }, { $set: { lastScan: new Date(), curves: curves.length } }, { upsert: true });
    console.log(`screener: ${curves.length} AgenC paired coins found`);
  } finally { scanning = false; }
}

export async function fillMints() {
  const todo = await S().find({ mint: { $exists: false } }).limit(60).toArray();
  for (const d of todo) {
    const mint = await resolveMint(d._id).catch(() => null);
    await S().updateOne({ _id: d._id }, mint ? { $set: { mint } } : { $set: { mint: null, mintTries: (d.mintTries || 0) + 1 } });
    await sleep(80);
  }
  const retry = await S().find({ mint: null, mintTries: { $lt: 3 } }).limit(20).toArray();
  for (const d of retry) { const mint = await resolveMint(d._id).catch(() => null); await S().updateOne({ _id: d._id }, mint ? { $set: { mint } } : { $inc: { mintTries: 1 } }); }
  const noMeta = await S().find({ mint: { $type: 'string' }, metaAt: { $exists: false } }).limit(500).toArray();
  for (let i = 0; i < noMeta.length; i += 100) {
    const batch = noMeta.slice(i, i + 100);
    const meta = await fetchMeta(batch.map((d) => d.mint));
    await S().bulkWrite(batch.map((d) => ({ updateOne: { filter: { _id: d._id }, update: { $set: { ...(meta[d.mint] || {}), metaAt: new Date() } } } })));
  }
}

export async function refreshMarkets(only = null) {
  const docs = only ? await S().find({ mint: { $in: only } }).toArray() : await S().find({ mint: { $type: 'string' } }).toArray();
  const mints = docs.map((d) => d.mint);
  const seen = new Set();
  for (let i = 0; i < mints.length; i += 30) {
    const chunk = mints.slice(i, i + 30);
    const pairs = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${chunk.join(',')}`, { signal: AbortSignal.timeout(15000) }).then((r) => r.json()).catch(() => null);
    const best = {};
    for (const p of Array.isArray(pairs) ? pairs : []) {
      const m = p.baseToken?.address; if (!chunk.includes(m)) continue;
      if (!best[m] || (p.liquidity?.usd || 0) > (best[m].liquidity?.usd || 0)) best[m] = p;
    }
    const ops = Object.entries(best).map(([m, p]) => {
      seen.add(m);
      return { updateOne: { filter: { mint: m }, update: { $set: { mkt: {
        priceUsd: Number(p.priceUsd) || null, marketCapUsd: p.marketCap || p.fdv || null, volume24hUsd: p.volume?.h24 || 0,
        change24h: p.priceChange?.h24 ?? null, liquidityUsd: p.liquidity?.usd || null, txns24h: (p.txns?.h24?.buys || 0) + (p.txns?.h24?.sells || 0),
        dex: p.dexId, pairCreatedAt: p.pairCreatedAt || null, at: new Date(),
      } } } } };
    });
    if (ops.length) await S().bulkWrite(ops);
    await sleep(250);
  }
  // coins Dexscreener does not index yet: read the curve directly (capped per cycle)
  const missing = docs.filter((d) => !seen.has(d.mint) && (!d.mkt || Date.now() - new Date(d.mkt.at).getTime() > 10 * 60_000)).slice(0, only ? 50 : 40);
  for (const d of missing) {
    const m = await coinMarket(d.mint).catch(() => null);
    await S().updateOne({ _id: d._id }, { $set: { mkt: { priceUsd: m?.priceUsd || null, marketCapUsd: m?.marketCapUsd || null, volume24hUsd: m?.volume24hUsd || 0, change24h: null, liquidityUsd: null, txns24h: 0, dex: m?.source === 'curve' ? 'pumpfun' : null, at: new Date() } } });
  }
}

export function startScreener() {
  if (!db || !chainReady() || !config.heliusKey) return;
  const loop = (fn, ms, first = 8000) => { const run = () => fn().catch((e) => console.error(`screener: ${e.message}`)).finally(() => setTimeout(run, ms)); setTimeout(run, first); };
  loop(async () => {
    const m = await db.collection('lp_meta').findOne({ _id: 'screener' });
    if (!m?.lastScan || Date.now() - new Date(m.lastScan).getTime() > SCAN_HOURS() * 3600_000) await runScan();
  }, 10 * 60_000, 20_000);
  loop(fillMints, 60_000, 60_000);
  loop(() => refreshMarkets(), 3 * 60_000, 90_000);
  // our own launches go in right away
  loop(async () => {
    for (const c of await db.collection('lp_coins').find({ status: 'live' }).toArray()) {
      const curve = bondingCurvePda(new PublicKey(c.mint)).toBase58();
      if (!(await S().findOne({ _id: curve }))) await addCoin(c.mint, { agencpad: true });
    }
  }, 60_000, 30_000);
}
