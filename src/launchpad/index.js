// Launchpad router: verified AgenC agents launch coins paired with AgenC on pump.fun.
import express from 'express';
import crypto from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import { db } from '../db.js';
import { chainReady } from '../config.js';
import { withRpc } from '../rpc.js';
import { createKey, loadKey } from '../keys.js';
import { lp } from './config.js';
import { nonceMessage, verifySignature } from './verify.js';
import { agentsByAuthority, fetchAgent, agentName } from './agents.js';
import { validateAllocation } from './split.js';
import { validateCoinText, storeImage, uploadMetadata, mediaHandler, buildLaunchTxs, bondingCurvePda, PUMP_PROGRAM_ID } from './pump.js';
import { coinMarket } from './market.js';
import { startTreasuryEngine } from './treasury.js';
import './alt.js';
import { agentTaken, startPrivateWorker } from './private.js';
import { quoteDevBuy, tradeQuote, tradeBuild, balances, curveState } from './quote.js';

const C = (n) => db.collection(`lp_${n}`);
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const wrap = (fn) => async (req, res) => {
  try { res.json(await fn(req, res)); } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error(`launchpad: ${e.message}`);
    res.status(status).json({ error: status >= 500 && !e.status ? 'something went wrong' : e.message });
  }
};
const needDb = () => { if (!db) throw bad('not available yet', 503); };
const needChain = () => { if (!chainReady()) throw bad('not available yet', 503); };
const pk = (v, what = 'wallet') => { try { return new PublicKey(String(v || '')); } catch { throw bad(`invalid ${what}`); } };
const isHex32 = (s) => /^[0-9a-f]{64}$/.test(String(s || ''));

let indexed = false;
async function ensureIndexes() {
  if (indexed || !db) return;
  indexed = true;
  await Promise.all([
    C('nonces').createIndex({ nonce: 1 }, { unique: true }),
    C('nonces').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    C('agents').createIndex({ agentId: 1 }, { unique: true }),
    C('agents').createIndex({ authority: 1 }),
    C('coins').createIndex({ mint: 1 }, { unique: true }),
    C('coins').createIndex({ agentId: 1 }),
    C('coins').createIndex({ platform: 1 }, { unique: true, partialFilterExpression: { platform: true } }),
    C('coins').createIndex({ status: 1, createdAt: -1 }),
    C('launches').createIndex({ launchId: 1 }, { unique: true }),
    C('receipts').createIndex({ agentId: 1, at: -1 }),
  ]);
}

const publicAgent = (a) => a && ({
  agentId: a.agentId, name: a.name, address: a.address, owner: a.authority, capabilities: a.capabilities, status: a.status,
  reputation: a.reputation, tasksCompleted: a.tasksCompleted, solEarned: Number(a.solEarnedLamports) / 1e9,
  verifiedAt: a.verifiedAt, treasury: a.treasury || null, metadataUri: a.metadataUri, endpoint: a.endpoint,
});
const publicCoin = (c) => c && ({
  mint: c.mint, platform: Boolean(c.platform), private: Boolean(c.private), name: c.name, symbol: c.symbol, description: c.description, website: c.website || '', twitter: c.twitter || '', image: c.image || null, metadataUri: c.uri, agentId: c.agentId,
  owner: c.owner, treasury: c.treasury, allocation: c.allocation, platformFeePct: lp.platformFeePct, pair: lp.agencMint,
  createSig: c.createSig, createdAt: c.createdAt, buyUrl: `https://pump.fun/coin/${c.mint}`,
  reserves: { tasksSol: Number(c.accruedTasksLamports || 0) / 1e9, holdersSol: Number(c.accruedHoldersLamports || 0) / 1e9 },
});

export const PLATFORM_ID = 'platform';
export const SPONSOR_LIMIT = Number(process.env.SPONSORED_LAUNCHES || 10);
export async function sponsorKey() {
  const d = await db.collection('ap_keys').find({ role: 'lp_sponsor' }).sort({ createdAt: 1 }).limit(1).next();
  return d ? loadKey(d.pubkey) : createKey('lp_sponsor');
}
export async function sponsorLeft() {
  if (!db) return 0;
  const m = await db.collection('lp_meta').findOne({ _id: 'sponsor' });
  return Math.max(0, SPONSOR_LIMIT - Number(m?.used || 0));
}
export async function platformCoin() {
  if (!db) return null;
  return C('coins').findOne({ platform: true, status: 'live' });
}

// Dedicated platform treasury: first key with this role, created once (insert only)
async function platformTreasury() {
  const d = await db.collection('ap_keys').find({ role: 'lp_platform_treasury' }).sort({ createdAt: 1 }).limit(1).next();
  return d ? d.pubkey : (await createKey('lp_platform_treasury')).publicKey.toBase58();
}

export function launchpadRouter() {
  const r = express.Router();
  r.use((req, res, next) => { ensureIndexes().catch((e) => console.error(`launchpad indexes: ${e.message}`)); next(); });
  r.get('/m/:file', (req, res) => mediaHandler(req, res).catch(() => res.status(404).end()));

  // ---- verification ----
  r.post('/api/verify/nonce', wrap(async (req) => {
    needDb();
    const wallet = pk(req.body?.wallet).toBase58();
    const nonce = crypto.randomBytes(16).toString('hex');
    const issuedAt = new Date().toISOString();
    await C('nonces').insertOne({ nonce, wallet, issuedAt, expiresAt: new Date(Date.now() + lp.nonceTtlMs) });
    return { nonce, message: nonceMessage(wallet, nonce, issuedAt) };
  }));

  r.post('/api/verify', wrap(async (req) => {
    needDb(); needChain();
    const { nonce, signature, agentId } = req.body || {};
    const wallet = pk(req.body?.wallet).toBase58();
    const n = await C('nonces').findOneAndDelete({ nonce: String(nonce || ''), wallet });
    if (!n || n.expiresAt < new Date()) throw bad('nonce expired, request a new one', 401);
    if (!verifySignature(wallet, nonceMessage(wallet, n.nonce, n.issuedAt), signature)) throw bad('signature does not match this wallet', 401);
    let agents = await agentsByAuthority(wallet);
    if (agentId) agents = agents.filter((a) => a.agentId === String(agentId).toLowerCase());
    if (!agents.length) throw bad('no AgenC agent registered to this wallet', 404);
    const out = [];
    for (const a of agents) {
      const name = await agentName(a);
      const doc = { ...a, name, verifiedAt: new Date(), lastSyncAt: new Date() };
      await C('agents').updateOne({ agentId: a.agentId }, { $set: doc, $setOnInsert: { firstVerifiedAt: new Date() } }, { upsert: true });
      out.push(publicAgent(await C('agents').findOne({ agentId: a.agentId })));
    }
    return { wallet, agents: out };
  }));

  r.get('/api/agents/verified', wrap(async () => {
    if (!db) return { agents: [] };
    const agents = await C('agents').find({}).sort({ tasksCompleted: -1, verifiedAt: -1 }).limit(500).toArray();
    const coins = await C('coins').find({ agentId: { $in: agents.map((a) => a.agentId) }, status: 'live' }).toArray();
    const byAgent = new Map(coins.map((c) => [c.agentId, c]));
    return { agents: agents.map((a) => ({ ...publicAgent(a), coin: byAgent.get(a.agentId) ? { mint: byAgent.get(a.agentId).mint, symbol: byAgent.get(a.agentId).symbol } : null })) };
  }));

  r.get('/api/agent/:id', wrap(async (req) => {
    needDb();
    const id = String(req.params.id).toLowerCase();
    if (!isHex32(id)) throw bad('invalid agent id');
    const a = await C('agents').findOne({ agentId: id });
    if (!a) throw bad('agent not verified', 404);
    if (chainReady()) {
      const fresh = await fetchAgent(id).catch(() => null);
      if (fresh) { Object.assign(a, fresh); await C('agents').updateOne({ agentId: id }, { $set: { ...fresh, lastSyncAt: new Date() } }); }
    }
    const coin = await C('coins').findOne({ agentId: id, status: 'live' });
    let treasury = null;
    if (a.treasury) {
      const lamports = chainReady() ? await withRpc((c) => c.getBalance(new PublicKey(a.treasury))).catch(() => null) : null;
      treasury = { address: a.treasury, sol: lamports === null ? null : lamports / 1e9 };
    }
    const receipts = await C('receipts').find({ agentId: id }, { projection: { _id: 0 } }).sort({ at: -1 }).limit(50).toArray();
    const market = coin ? await coinMarket(coin.mint).catch(() => null) : null;
    return { agent: publicAgent(a), coin: coin ? { ...publicCoin(coin), market } : null, treasury, receipts };
  }));

  // ---- launch ----
  r.post('/api/launch/image', express.raw({ type: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'], limit: '4mb' }), wrap(async (req) => {
    needDb();
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw bad('send the image bytes with an image content type');
    return storeImage(req.body);
  }));

  r.get('/api/launch/draft/:id', wrap(async (req) => {
    needDb();
    const d = await C('drafts').findOne({ _id: String(req.params.id) });
    if (!d) throw bad('not found', 404);
    const m = await db.collection('lp_media').findOne({ _id: d.imageId }, { projection: { ext: 1 } });
    return { name: d.name, symbol: d.symbol, description: d.description || '', imageId: d.imageId, image: m ? `/m/${d.imageId}.${m.ext}` : null };
  }));

  r.post('/api/launch/build', wrap(async (req) => {
    needDb(); needChain();
    const b = req.body || {};
    const wallet = pk(b.wallet).toBase58();
    const isPlatform = Boolean(lp.adminWallet) && wallet === lp.adminWallet && (b.platform === true || !b.agentId);
    const agentId = isPlatform ? PLATFORM_ID : String(b.agentId || '').toLowerCase();
    if (!isPlatform && !isHex32(agentId)) throw bad('invalid agent id');
    const name = String(b.name || '').trim(); const symbol = String(b.symbol || '').trim().toUpperCase();
    const description = String(b.description || '');
    validateCoinText({ name, symbol, description });
    const allocation = isPlatform ? null : validateAllocation(b.allocation);
    const devBuySol = b.devBuySol === undefined || b.devBuySol === '' ? 0 : Number(b.devBuySol);
    if (!Number.isFinite(devBuySol) || devBuySol < 0 || devBuySol > 50) throw bad('dev buy must be between 0 and 50 SOL');
    let treasury;
    if (isPlatform) {
      if (await platformCoin()) throw bad('the platform coin already exists', 409);
      treasury = await platformTreasury();
    } else {
      const agent = await C('agents').findOne({ agentId });
      if (!agent || agent.authority !== wallet) throw bad('verify this agent with its owner wallet first', 403);
      const onchain = await fetchAgent(agentId);
      if (!onchain || onchain.authority !== wallet) throw bad('this wallet no longer controls the agent', 403);
      const taken = await agentTaken(agentId);
      if (taken) throw bad(taken === 'coin' ? 'this agent already has a coin' : 'this agent already has a launch waiting', 409);
      // one treasury per agent, created once (key backed up insert only)
      treasury = agent.treasury;
      if (!treasury) {
        const kp = await createKey('lp_treasury', { agentId });
        const upd = await C('agents').findOneAndUpdate({ agentId, treasury: { $exists: false } }, { $set: { treasury: kp.publicKey.toBase58() } }, { returnDocument: 'after' });
        treasury = upd?.treasury || (await C('agents').findOne({ agentId })).treasury;
      }
    }
    const sponsored = !isPlatform && b.sponsored === true;
    if (sponsored && devBuySol > 0) throw bad('free launches have no dev buy, set it to 0');
    let sponsor = null;
    if (sponsored) {
      // a free launch must be signed for by the agent owner right now
      const n = await C('nonces').findOneAndDelete({ nonce: String(b.nonce || ''), wallet });
      if (!n || n.expiresAt < new Date() || !verifySignature(wallet, nonceMessage(wallet, n.nonce, n.issuedAt), b.signature)) throw bad('sign the launch with your agent wallet', 401);
      await db.collection('lp_meta').updateOne({ _id: 'sponsor' }, { $setOnInsert: { used: 0 } }, { upsert: true });
      const slot = await db.collection('lp_meta').findOneAndUpdate({ _id: 'sponsor', used: { $lt: SPONSOR_LIMIT } }, { $inc: { used: 1 } }, { returnDocument: 'after' });
      if (!slot) throw bad('free launches are all taken', 409);
      sponsor = await sponsorKey();
    }
    const uri = await uploadMetadata({ imageId: b.imageId, name, symbol, description, twitter: String(b.twitter || ''), website: String(b.website || '') });
    const mint = await createKey('lp_mint', { agentId, symbol });
    const payer = sponsor ? sponsor.publicKey : new PublicKey(wallet);
    let built;
    try {
    built = await buildLaunchTxs({
      user: payer, creator: new PublicKey(treasury), mint, name, symbol, uri,
      devBuyLamports: BigInt(Math.round(devBuySol * 1e9)),
    });
    } catch (e) { if (sponsor) await db.collection('lp_meta').updateOne({ _id: 'sponsor' }, { $inc: { used: -1 } }); throw e; }
    const launchId = crypto.randomBytes(12).toString('hex');
    await C('launches').insertOne({
      launchId, agentId, platform: isPlatform, wallet: payer.toBase58(), owner: wallet, sponsored, mint: mint.publicKey.toBase58(), treasury, name, symbol, description, uri, allocation,
      taskBrief: String(b.taskBrief || '').slice(0, 500), website: String(b.website || '').slice(0, 200), twitter: String(b.twitter || '').slice(0, 200), devBuySol, imageId: b.imageId, status: 'built', createdAt: new Date(),
    });
    if (sponsor) {
      built.createTx.sign([sponsor]);
      let signature;
      try {
        signature = await withRpc(async (c) => {
          const sig = await c.sendRawTransaction(built.createTx.serialize(), { skipPreflight: false, maxRetries: 5 });
          await c.confirmTransaction({ signature: sig, blockhash: built.blockhash, lastValidBlockHeight: built.lastValidBlockHeight }, 'confirmed');
          return sig;
        });
      } catch (e) {
        await db.collection('lp_meta').updateOne({ _id: 'sponsor' }, { $inc: { used: -1 } });
        await C('launches').updateOne({ launchId }, { $set: { status: 'failed' } });
        throw bad(`free launch failed, try again (${String(e.message).slice(0, 120)})`, 502);
      }
      return { launchId, sponsored: true, mint: mint.publicKey.toBase58(), treasury, signature };
    }
    return {
      launchId, platform: isPlatform, mint: mint.publicKey.toBase58(), treasury, metadataUri: uri,
      tx: Buffer.from(built.createTx.serialize()).toString('base64'),
      devBuyTx: built.devBuyTx ? Buffer.from(built.devBuyTx.serialize()).toString('base64') : null,
      devBuyIncluded: built.combined, lastValidBlockHeight: built.lastValidBlockHeight,
    };
  }));

  r.post('/api/launch/confirm', wrap(async (req) => {
    needDb(); needChain();
    const { launchId, signature } = req.body || {};
    const l = await C('launches').findOne({ launchId: String(launchId || '') });
    if (!l) throw bad('unknown launch', 404);
    const existing = await C('coins').findOne({ mint: l.mint });
    if (existing) return { coin: publicCoin(existing) };
    if (l.platform) { const pc = await platformCoin(); if (pc && pc.mint !== l.mint) throw bad('the platform coin already exists', 409); }
    if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(String(signature || ''))) throw bad('invalid signature');
    const tx = await withRpc((c) => c.getTransaction(String(signature), { maxSupportedTransactionVersion: 0, commitment: 'confirmed' }));
    if (!tx) throw bad('transaction not found yet, try again in a few seconds', 409);
    if (tx.meta?.err) throw bad('transaction failed on chain', 409);
    const keys = tx.transaction.message.staticAccountKeys.map((k) => k.toBase58());
    if (keys[0] !== l.wallet) throw bad('transaction was not paid by the launching wallet', 403);
    if (!keys.includes(l.mint)) throw bad('transaction does not create this coin', 409);
    const curve = await withRpc((c) => c.getAccountInfo(bondingCurvePda(new PublicKey(l.mint))));
    if (!curve || !curve.owner.equals(PUMP_PROGRAM_ID)) throw bad('coin not found on pump.fun yet', 409);
    const media = l.imageId ? await db.collection('lp_media').findOne({ _id: String(l.imageId) }, { projection: { ext: 1 } }) : null;
    const coin = {
      mint: l.mint, agentId: l.agentId, owner: l.owner || l.wallet, sponsored: Boolean(l.sponsored), treasury: l.treasury, name: l.name, symbol: l.symbol, description: l.description,
      uri: l.uri, website: l.website || '', twitter: l.twitter || '', image: media ? `/m/${l.imageId}.${media.ext}` : null, allocation: l.allocation, taskBrief: l.taskBrief, createSig: String(signature),
      ...(l.platform ? { platform: true } : {}), status: 'live', accruedHoldersLamports: 0, accruedTasksLamports: 0, heldPlatformAgenc: '0', createdAt: new Date(),
    };
    await C('coins').updateOne({ mint: l.mint }, { $setOnInsert: coin }, { upsert: true });
    await C('launches').updateOne({ launchId: l.launchId }, { $set: { status: 'confirmed', signature: String(signature) } });
    await C('receipts').insertOne({ agentId: l.agentId, mint: l.mint, kind: 'launch', sig: String(signature), at: new Date() });
    return { coin: publicCoin(await C('coins').findOne({ mint: l.mint })) };
  }));

  r.get('/api/launches', wrap(async () => {
    if (!db) return { launches: [] };
    const coins = await C('coins').find({ status: 'live' }).sort({ createdAt: -1 }).limit(60).toArray();
    const markets = await Promise.all(coins.map((c) => coinMarket(c.mint).catch(() => null)));
    const agents = new Map((await C('agents').find({ agentId: { $in: coins.map((c) => c.agentId) } }).toArray()).map((a) => [a.agentId, a]));
    return { launches: coins.map((c, i) => ({ ...publicCoin(c), agentName: agents.get(c.agentId)?.name || null, marketCapUsd: markets[i]?.marketCapUsd ?? null, priceUsd: markets[i]?.priceUsd ?? null, volume24hUsd: markets[i]?.volume24hUsd ?? null })) };
  }));

  r.get('/api/treasury/:agentId/receipts', wrap(async (req) => {
    needDb();
    const id = String(req.params.agentId).toLowerCase();
    if (!isHex32(id) && id !== PLATFORM_ID && !/^priv_[0-9a-f]{16}$/.test(id)) throw bad('invalid agent id');
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    return { receipts: await C('receipts').find({ agentId: id }, { projection: { _id: 0 } }).sort({ at: -1 }).limit(limit).toArray() };
  }));

  // ---- quotes, coin, trading ----
  const conn = () => withRpc(async (c) => { await c.getSlot(); return c; });
  const isMint = (m) => { try { return new PublicKey(String(m)).toBase58() === String(m); } catch { return false; } };

  r.post('/api/launch/quote', wrap(async (req) => { needChain(); return quoteDevBuy(await conn(), req.body || {}); }));

  r.get('/api/coin/:mint', wrap(async (req) => {
    needDb();
    const c = await C('coins').findOne({ mint: String(req.params.mint), status: 'live' });
    if (!c) throw bad('not found', 404);
    const [m, cs] = await Promise.all([coinMarket(c.mint).catch(() => null), chainReady() ? conn().then((k) => curveState(k, c.mint)).catch(() => null) : null]);
    return {
      mint: c.mint, name: c.name, symbol: c.symbol, image: c.image || null, description: c.description || '', website: c.website || '', twitter: c.twitter || '',
      agentId: c.agentId, platform: Boolean(c.platform), priceUsd: m?.priceUsd ?? null, marketCapUsd: m?.marketCapUsd ?? null, volume24hUsd: m?.volume24hUsd ?? null,
      curveProgressPct: cs?.curveProgressPct ?? null, complete: cs?.complete ?? null, createdAt: c.createdAt,
    };
  }));

  const knownCoin = async (mint) => { if (!isMint(mint) || !(await C('coins').findOne({ mint: String(mint), status: 'live' }))) throw bad('not found', 404); };
  r.post('/api/trade/quote', wrap(async (req) => { needDb(); needChain(); await knownCoin(req.body?.mint); return tradeQuote(await conn(), req.body || {}); }));
  r.post('/api/trade/build', wrap(async (req) => { needDb(); needChain(); pk(req.body?.wallet); await knownCoin(req.body?.mint); return tradeBuild(await conn(), req.body || {}); }));
  r.get('/api/balance/:wallet/:mint', wrap(async (req) => { needChain(); pk(req.params.wallet); if (!isMint(req.params.mint)) throw bad('invalid mint'); return balances(await conn(), req.params.wallet, req.params.mint); }));

  startTreasuryEngine();
  startPrivateWorker();
  return r;
}
