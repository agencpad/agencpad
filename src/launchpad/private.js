// Private launches. The agent owner proves ownership with a signed message (never on chain),
// pays a one time deposit address from any wallet, and the house wallet launches the coin.
// Each private coin gets its own fresh treasury. Dev buy tokens and compute payouts go to a
// private wallet the owner picks. Deposits are swept into the house pool at a random later time.
import express from 'express';
import crypto from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync } from '@solana/spl-token';
import { db } from '../db.js';
import { chainReady } from '../config.js';
import { withRpc } from '../rpc.js';
import { createKey, loadKey } from '../keys.js';
import { lp } from './config.js';
import { nonceMessage, verifySignature } from './verify.js';
import { fetchAgent } from './agents.js';
import { validateAllocation } from './split.js';
import { validateCoinText, uploadMetadata, buildLaunchTxs, sendSigned, transferIx, tokenBalance, compile, bondingCurvePda, PUMP_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, DECIMALS } from './pump.js';

const C = (n) => db.collection(`lp_${n}`);
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const isHex32 = (s) => /^[0-9a-f]{64}$/.test(String(s || ''));
const pk = (v, what) => { try { const p = new PublicKey(String(v || '')); return p; } catch { throw bad(`invalid ${what}`); } };

export const PRIVATE_COST_LAMPORTS = BigInt(Math.round(Number(process.env.PRIVATE_LAUNCH_COST_SOL || 0.05) * 1e9));
const ORDER_TTL_MS = 2 * 60 * 60 * 1000;
const SWEEP_MIN_MS = Number(process.env.PRIVATE_SWEEP_MIN_MIN || 5) * 60_000;
const SWEEP_MAX_MS = Number(process.env.PRIVATE_SWEEP_MAX_MIN || 45) * 60_000;
const FEE = 5000n;

let houseCache = null;
export async function houseKey() {
  if (houseCache) return houseCache;
  const d = await db.collection('ap_keys').find({ role: 'lp_house' }).sort({ createdAt: 1 }).limit(1).next();
  houseCache = d ? await loadKey(d.pubkey) : await createKey('lp_house');
  return houseCache;
}

const publicOrder = (o, receivedLamports = null) => ({
  orderId: o.orderId, status: o.status, depositAddress: o.deposit, amountSol: Number(o.required) / 1e9,
  receivedSol: receivedLamports === null ? null : Number(receivedLamports) / 1e9,
  mint: o.mint || null, coinUrl: o.mint ? `/token/${o.mint}` : null, error: o.status === 'failed' ? (o.error || 'launch failed') : null,
});

// Is this agent already taken (public coin, private coin, or a private launch in progress)?
export async function agentTaken(agentId) {
  if (await C('coins').findOne({ $or: [{ agentId }, { privAgent: agentId }], status: 'live' })) return 'coin';
  const o = await C('private').findOne({ agentId, status: { $in: ['awaiting', 'launching'] } });
  return o ? o : null;
}

async function startOrder(b) {
  const wallet = pk(b.wallet, 'wallet').toBase58();
  const agentId = String(b.agentId || '').toLowerCase();
  if (!isHex32(agentId)) throw bad('invalid agent id');
  const privateWallet = pk(b.privateWallet, 'private wallet').toBase58();
  if (privateWallet === wallet) throw bad('use a different wallet as your private wallet');
  if (!PublicKey.isOnCurve(new PublicKey(privateWallet).toBytes())) throw bad('private wallet must be a normal wallet address');
  const name = String(b.name || '').trim(); const symbol = String(b.symbol || '').trim().toUpperCase();
  const description = String(b.description || '');
  validateCoinText({ name, symbol, description });
  const allocation = validateAllocation(b.allocation);
  const devBuySol = b.devBuySol === undefined || b.devBuySol === '' ? 0 : Number(b.devBuySol);
  if (!Number.isFinite(devBuySol) || devBuySol < 0 || devBuySol > 50) throw bad('dev buy must be between 0 and 50 SOL');

  // fresh signature from the owner wallet, checked off chain
  const n = await C('nonces').findOneAndDelete({ nonce: String(b.nonce || ''), wallet });
  if (!n || n.expiresAt < new Date() || !verifySignature(wallet, nonceMessage(wallet, n.nonce, n.issuedAt), b.signature)) throw bad('sign the launch with your agent wallet', 401);
  const agent = await C('agents').findOne({ agentId });
  if (!agent || agent.authority !== wallet) throw bad('verify this agent with its owner wallet first', 403);
  const onchain = await fetchAgent(agentId);
  if (!onchain || onchain.authority !== wallet) throw bad('this wallet no longer controls the agent', 403);
  const taken = await agentTaken(agentId);
  if (taken === 'coin') throw bad('this agent already has a coin', 409);
  if (taken) { if (taken.owner === wallet) return publicOrder(taken); throw bad('this agent already has a launch waiting', 409); }

  const uri = await uploadMetadata({ imageId: b.imageId, name, symbol, description, twitter: String(b.twitter || ''), website: String(b.website || '') });
  const deposit = await createKey('lp_deposit', { agentId });
  const media = b.imageId ? await db.collection('lp_media').findOne({ _id: String(b.imageId) }, { projection: { ext: 1 } }) : null;
  const order = {
    orderId: crypto.randomBytes(12).toString('hex'), status: 'awaiting', agentId, owner: wallet, privateWallet,
    deposit: deposit.publicKey.toBase58(), required: (BigInt(Math.round(devBuySol * 1e9)) + PRIVATE_COST_LAMPORTS).toString(),
    devBuyLamports: BigInt(Math.round(devBuySol * 1e9)).toString(),
    name, symbol, description, uri, image: media ? `/m/${b.imageId}.${media.ext}` : null, allocation,
    website: String(b.website || '').slice(0, 200), twitter: String(b.twitter || '').slice(0, 200),
    swept: false, tries: 0, createdAt: new Date(), expiresAt: new Date(Date.now() + ORDER_TTL_MS),
  };
  await C('private').insertOne(order);
  return publicOrder(order, 0n);
}

// ---- worker ----
const bal = (pubkey) => withRpc((c) => c.getBalance(new PublicKey(pubkey))).then(BigInt);

async function sweep(o) {
  const dep = await loadKey(o.deposit);
  const lamports = await bal(o.deposit);
  if (lamports > FEE) {
    const house = await houseKey();
    await withRpc((c) => sendSigned(c, dep.publicKey, [transferIx(dep.publicKey, house.publicKey, lamports - FEE)], [dep], 10_000));
  }
  await C('private').updateOne({ orderId: o.orderId }, { $set: { swept: true, sweptAt: new Date() } });
}

async function launch(o) {
  const house = await houseKey();
  const need = BigInt(o.required);
  // launch from the pool when it holds enough, otherwise pull this deposit in first
  if ((await bal(house.publicKey)) < need + 10_000_000n && !o.swept) { await sweep(o); o.swept = true; }
  if ((await bal(house.publicKey)) < need) throw new Error('house wallet is short');

  const treasury = o.treasury ? new PublicKey(o.treasury) : (await createKey('lp_treasury', { private: true, order: o.orderId })).publicKey;
  if (!o.treasury) await C('private').updateOne({ orderId: o.orderId }, { $set: { treasury: treasury.toBase58() } });
  const mint = o.mintKey ? await loadKey(o.mintKey) : await createKey('lp_mint', { private: true, symbol: o.symbol });
  if (!o.mintKey) await C('private').updateOne({ orderId: o.orderId }, { $set: { mintKey: mint.publicKey.toBase58() } });

  // a retry after a create that landed but did not confirm in time: pick it up instead of creating again
  const existing = await withRpc((c) => c.getAccountInfo(bondingCurvePda(mint.publicKey))).catch(() => null);
  const already = existing && existing.owner.equals(PUMP_PROGRAM_ID);
  const built = already ? null : await buildLaunchTxs({ user: house.publicKey, creator: treasury, mint, name: o.name, symbol: o.symbol, uri: o.uri, devBuyLamports: BigInt(o.devBuyLamports) });
  if (built) built.createTx.sign([house]);
  const sig = already ? (o.createSig || 'recovered') : await withRpc(async (c) => {
    const s = await c.sendRawTransaction(built.createTx.serialize(), { skipPreflight: false, maxRetries: 5 });
    const r = await c.confirmTransaction({ signature: s, blockhash: built.blockhash, lastValidBlockHeight: built.lastValidBlockHeight }, 'confirmed');
    if (r.value?.err) throw new Error(`launch failed on chain: ${JSON.stringify(r.value.err)}`);
    await C('private').updateOne({ orderId: o.orderId }, { $set: { createSig: s } });
    return s;
  });
  const mintStr = mint.publicKey.toBase58();
  const privId = `priv_${crypto.randomBytes(8).toString('hex')}`;
  await C('coins').updateOne({ mint: mintStr }, { $setOnInsert: {
    mint: mintStr, agentId: privId, privAgent: o.agentId, private: true, owner: o.privateWallet, treasury: treasury.toBase58(),
    name: o.name, symbol: o.symbol, description: o.description, uri: o.uri, website: o.website, twitter: o.twitter, image: o.image,
    allocation: o.allocation, createSig: sig, status: 'live', accruedHoldersLamports: 0, accruedTasksLamports: 0, heldPlatformAgenc: '0', createdAt: new Date(),
  } }, { upsert: true });
  await C('receipts').insertOne({ agentId: privId, mint: mintStr, kind: 'launch', sig, at: new Date() });
  await C('private').updateOne({ orderId: o.orderId }, { $set: { status: 'live', mint: mintStr, createSig: sig, launchedAt: new Date(), sweepAt: new Date(Date.now() + SWEEP_MIN_MS + Math.random() * (SWEEP_MAX_MS - SWEEP_MIN_MS)) } });

  if (BigInt(o.devBuyLamports) > 0n) await handoff({ ...o, mint: mintStr }).catch(() => {});
  return mintStr;
}

// hand the dev buy tokens to the private wallet (retried each cycle until done)
async function handoff(o) {
  const house = await houseKey();
  const mint = new PublicKey(o.mint);
  try {
    await withRpc(async (c) => {
      let got = 0n;
      for (let i = 0; i < 8 && got === 0n; i++) { got = await tokenBalance(c, house.publicKey, mint, TOKEN_2022_PROGRAM_ID); if (!got) await new Promise((r) => setTimeout(r, 1500)); }
      if (!got) throw new Error('no dev buy tokens found');
      const to = new PublicKey(o.privateWallet);
      const fromAta = getAssociatedTokenAddressSync(mint, house.publicKey, false, TOKEN_2022_PROGRAM_ID);
      const toAta = getAssociatedTokenAddressSync(mint, to, false, TOKEN_2022_PROGRAM_ID);
      const s = await sendSigned(c, house.publicKey, [
        createAssociatedTokenAccountIdempotentInstruction(house.publicKey, toAta, to, mint, TOKEN_2022_PROGRAM_ID),
        createTransferCheckedInstruction(fromAta, mint, toAta, house.publicKey, got, DECIMALS, [], TOKEN_2022_PROGRAM_ID),
      ], [house], 80_000);
      await C('private').updateOne({ orderId: o.orderId }, { $set: { tokensSent: got.toString(), tokensSig: s, tokensPending: false } });
    });
  } catch (e) {
    await C('private').updateOne({ orderId: o.orderId }, { $set: { tokensPending: true } });
    console.error(`private launch ${o.orderId}: token handoff: ${e.message}`);
    throw e;
  }
}

let running = false;
export async function runPrivateCycle() {
  if (running || !db || !chainReady()) return;
  running = true;
  try {
    const now = new Date();
    const lateCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    for (const o of await C('private').find({ $or: [{ status: 'awaiting' }, { status: 'expired', expiresAt: { $gt: lateCutoff } }] }).limit(30).toArray()) {
      const got = await bal(o.deposit).catch(() => null);
      if (got === null) continue;
      if (got >= BigInt(o.required)) {
        const claimed = await C('private').findOneAndUpdate({ orderId: o.orderId, status: o.status }, { $set: { status: 'launching', fundedAt: now } }, { returnDocument: 'after' });
        if (!claimed) continue;
        try { await launch(claimed); } catch (e) {
          const tries = (claimed.tries || 0) + 1;
          console.error(`private launch ${o.orderId}: ${e.message}`);
          await C('private').updateOne({ orderId: o.orderId }, { $set: { status: tries >= 3 ? 'failed' : 'awaiting', tries, error: 'launch did not go through, we are on it' } });
        }
      } else if (got === 0n && o.expiresAt < now) {
        await C('private').updateOne({ orderId: o.orderId, status: 'awaiting' }, { $set: { status: 'expired' } });
      }
    }
    for (const o of await C('private').find({ status: 'live', tokensPending: true }).limit(10).toArray()) {
      await handoff(o).catch(() => {});
    }
    for (const o of await C('private').find({ status: 'live', swept: false, sweepAt: { $lte: now } }).limit(20).toArray()) {
      await sweep(o).catch((e) => console.error(`private sweep ${o.orderId}: ${e.message}`));
    }
  } finally { running = false; }
}

export function startPrivateWorker() {
  setTimeout(() => { if (db) C('private').createIndex({ orderId: 1 }, { unique: true }).catch(() => {}); }, 3000);
  setInterval(() => runPrivateCycle().catch((e) => console.error(`private: ${e.message}`)), Number(process.env.PRIVATE_POLL_MS || 10_000));
  setTimeout(async () => {
    try { if (!db) return; const h = await houseKey(); const b = await bal(h.publicKey).catch(() => null); console.log(`Private launch house wallet: ${h.publicKey.toBase58()}  balance: ${b === null ? 'unknown' : Number(b) / 1e9} SOL  (optional float, private launches pay for themselves)`); } catch (e) { console.error(`house: ${e.message}`); }
  }, 6000);
}

export function privateRouter() {
  const r = express.Router();
  const wrap = (fn) => async (req, res) => {
    try { res.json(await fn(req)); } catch (e) {
      const status = e.status || 500;
      if (status >= 500) console.error(`private: ${e.message}`);
      res.status(status).json({ error: status >= 500 && !e.status ? 'something went wrong' : e.message });
    }
  };
  const ready = () => { if (!db || !chainReady()) throw bad('not available yet', 503); };

  r.post('/api/launch/private', express.json({ limit: '64kb' }), wrap(async (req) => { ready(); return startOrder(req.body || {}); }));

  r.get('/api/launch/private/:id', wrap(async (req) => {
    ready();
    const o = await C('private').findOne({ orderId: String(req.params.id) });
    if (!o) throw bad('not found', 404);
    const got = o.status === 'awaiting' ? await bal(o.deposit).catch(() => null) : null;
    return publicOrder(o, got);
  }));

  // Payment transaction to the order's deposit address, for wallets paying from the page
  r.post('/api/launch/private/:id/pay', express.json(), wrap(async (req) => {
    ready();
    const o = await C('private').findOne({ orderId: String(req.params.id), status: 'awaiting' });
    if (!o) throw bad('this launch is not waiting for payment', 409);
    const from = pk(req.body?.wallet, 'wallet');
    const got = await bal(o.deposit);
    const left = BigInt(o.required) - got;
    if (left <= 0n) throw bad('already paid', 409);
    const tx = await withRpc(async (c) => { const { blockhash } = await c.getLatestBlockhash('confirmed'); return compile(from, blockhash, [transferIx(from, o.deposit, left)], 5_000); });
    return { tx: Buffer.from(tx.serialize()).toString('base64'), amountSol: Number(left) / 1e9 };
  }));
  return r;
}
