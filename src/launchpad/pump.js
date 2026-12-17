// pump.fun pieces for AgenC paired coins. Coins are created with create_v2 through the official
// @pump-fun/pump-sdk, using its custom quote pair support:
//   OnlinePumpSdk.resolveQuoteMint(AgenC) -> createV2Instruction({ quoteMint, quoteTokenProgram, pumpQuote })
// Trades through the pair use pump-amm multi_hop_swap (SOL -> AgenC pool -> coin curve, and AgenC -> SOL).
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import {
  ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction, Keypair, SystemProgram,
} from '@solana/web3.js';
import { NATIVE_MINT, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, getAssociatedTokenAddressSync } from '@solana/spl-token';
import BN from 'bn.js';
import { config } from '../config.js';
import { withRpc } from '../rpc.js';
import { db } from '../db.js';
import { lp } from './config.js';

const require = createRequire(import.meta.url);
const sdk = require('@pump-fun/pump-sdk'); // CJS build (ESM build has an unresolvable named import under Node)
export const { OnlinePumpSdk, PUMP_SDK, PUMP_PROGRAM_ID, bondingCurvePda, bondingCurveMarketCap } = sdk;

export const DECIMALS = 6;
export const PACKET_LIMIT = 1232;
export const AGENC = new PublicKey(lp.agencMint);
const online = (c) => new OnlinePumpSdk(c);
const bad = (m, status = 400) => Object.assign(new Error(m), { status });

export function validateCoinText({ name, symbol, description = '' }) {
  if (typeof name !== 'string' || !name.trim() || [...name].length > 32) throw bad('name is required, max 32 characters');
  if (typeof symbol !== 'string' || !/^[A-Z0-9]{1,10}$/.test(symbol)) throw bad('ticker must be 1 to 10 letters A-Z or digits');
  if (String(description).length > 500) throw bad('description max 500 characters');
}

// ---------- metadata (pump.fun IPFS first, self-hosted fallback at PUBLIC_URL/m/<id>.json) ----------
const IPFS = 'https://pump.fun/api/ipfs';
const IPFS_HEADERS = {
  origin: 'https://pump.fun', referer: 'https://pump.fun/create',
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
};
export const sniff = (b) => {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.slice(0, 3).toString() === 'GIF') return 'image/gif';
  if (b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
};
const extFor = (m) => ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[m]);
const media = () => db.collection('lp_media');

export async function storeImage(buffer) {
  const mime = sniff(buffer);
  if (!mime) throw bad('image must be png, jpeg, gif or webp');
  const id = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 32);
  await media().updateOne({ _id: id }, { $setOnInsert: { _id: id, mime, ext: extFor(mime), image: buffer, createdAt: new Date() } }, { upsert: true });
  return { imageId: id, mime };
}

async function viaPumpIpfs({ buffer, mime, name, symbol, description, twitter, website }) {
  const fd = new FormData();
  fd.append('file', new Blob([buffer], { type: mime }), `image.${extFor(mime)}`);
  fd.append('name', name); fd.append('symbol', symbol); fd.append('description', description || '');
  if (twitter) fd.append('twitter', twitter);
  if (website) fd.append('website', website);
  fd.append('showName', 'true');
  const res = await fetch(IPFS, { method: 'POST', body: fd, headers: IPFS_HEADERS, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`pump.fun ipfs http ${res.status}`);
  const j = await res.json();
  if (!j?.metadataUri) throw new Error('pump.fun ipfs: no metadataUri');
  return j.metadataUri;
}

async function viaSelfHost({ imageId, ext, name, symbol, description, twitter, website }) {
  const base = (config.publicUrl || '').replace(/\/$/, '');
  if (!/^https:\/\//.test(base)) throw new Error('PUBLIC_URL (https) is needed to host coin metadata');
  const metadata = { name, symbol, description: description || '', image: `${base}/m/${imageId}.${ext}`, showName: true, createdOn: base };
  if (twitter) metadata.twitter = twitter;
  if (website) metadata.website = website;
  const id = crypto.createHash('sha256').update(JSON.stringify(metadata)).digest('hex').slice(0, 32);
  await media().updateOne({ _id: id }, { $setOnInsert: { _id: id, metadata, createdAt: new Date() } }, { upsert: true });
  return `${base}/m/${id}.json`;
}

export async function uploadMetadata({ imageId, name, symbol, description = '', twitter = '', website = '' }) {
  const doc = await media().findOne({ _id: String(imageId || '') });
  if (!doc?.image) throw bad('upload the coin image first');
  const buffer = Buffer.from(doc.image.buffer || doc.image);
  const args = { buffer, mime: doc.mime, imageId: doc._id, ext: doc.ext, name, symbol, description, twitter, website };
  const errors = [];
  for (const fn of [viaPumpIpfs, viaSelfHost]) {
    try {
      const uri = await fn(args);
      if (Buffer.byteLength(uri) > 200) throw new Error('metadata uri longer than 200 bytes');
      return uri;
    } catch (e) { errors.push(e.message); }
  }
  throw bad(`metadata upload failed: ${errors.join(' | ')}`, 502);
}

export async function mediaHandler(req, res) {
  const m = /^([a-f0-9]{32})\.(json|png|jpg|gif|webp)$/.exec(req.params.file || '');
  if (!m || !db) return res.status(404).end();
  const doc = await media().findOne({ _id: m[1] });
  if (!doc) return res.status(404).end();
  if (m[2] === 'json') { if (!doc.metadata) return res.status(404).end(); return res.json(doc.metadata); }
  if (m[2] !== doc.ext || !doc.image) return res.status(404).end();
  res.type(doc.mime).send(Buffer.from(doc.image.buffer || doc.image));
}

// ---------- routes through the AgenC pair ----------
let agencQuote = { at: 0, v: null };
export async function resolveAgencQuote(conn) {
  if (agencQuote.v && Date.now() - agencQuote.at < 30_000) return agencQuote.v;
  const v = await online(conn).resolveQuoteMint(AGENC);
  agencQuote = { at: Date.now(), v };
  return v;
}

// The AgenC leg (its pump-amm pool once migrated, its curve before) read from chain
export async function agencSolHop(conn, side) {
  const hops = await online(conn).resolveMultiHopRoute(side === 'buy' ? [NATIVE_MINT, AGENC] : [AGENC, NATIVE_MINT], side);
  return hops[0];
}

export function coinHop(mint, agencTokenProgram) {
  return { venue: 'curve', baseMint: new PublicKey(mint), quoteMint: AGENC, baseTokenProgram: TOKEN_2022_PROGRAM_ID, quoteTokenProgram: agencTokenProgram };
}

function txLen(tx) { try { return tx.serialize().length; } catch { return Infinity; } }
const compile = (payer, blockhash, ixs, cu, tables = []) => new VersionedTransaction(new TransactionMessage({
  payerKey: payer, recentBlockhash: blockhash,
  instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: lp.priorityMicroLamports }), ...ixs],
}).compileToV0Message(tables));
export { compile, txLen };

let altCache = { at: 0, v: [] };
export async function lookupTables(conn) {
  if (altCache.v.length && Date.now() - altCache.at < 600_000) return altCache.v;
  const v = [];
  const app = db ? await db.collection('lp_meta').findOne({ _id: 'alt' }) : null;
  for (const a of [...(app ? [app.address] : []), ...lp.altAddresses]) {
    const r = await conn.getAddressLookupTable(new PublicKey(a)).catch(() => null);
    if (r?.value && r.value.state.deactivationSlot === 18446744073709551615n) v.push(r.value);
  }
  altCache = { at: Date.now(), v };
  return v;
}

// Creator fee rate the program will accept right now (falls back to the schedule rate when not configurable)
export function creatorFeeBpsFor(global) {
  const want = lp.creatorFeeBps;
  if (!want || !global.creatorFeeConfigurable) return 0;
  return Math.min(want, Number(global.maxConfigurableCreatorFeeBps?.toString() || 0));
}

// Unsigned (by the user) create_v2 tx paired with AgenC, mint-signed. Optional dev buy (SOL -> AgenC -> coin) goes in the
// same tx when it fits the packet limit, otherwise as a second tx to send right after the create lands.
let ensureAlt = null;
export const setAltCreator = (fn) => { ensureAlt = fn; };

// Instructions for create_v2 (AgenC pair) + optional SOL -> AgenC -> coin first buy
export async function launchIxs(conn, { user, creator, mint, name, symbol, uri, devBuyLamports = 0n, minTokensOut = 1n }) {
  const global = await online(conn).fetchGlobal();
  const q = await resolveAgencQuote(conn);
  const createIx = await PUMP_SDK.createV2Instruction({ mint, name, symbol, uri, creator, user, mayhemMode: false, quoteMint: AGENC, quoteTokenProgram: q.quoteTokenProgram, pumpQuote: q.pumpQuote?.accounts, creatorFeeBps: new BN(creatorFeeBpsFor(global)) });
  const buyIxs = devBuyLamports > 0n ? await PUMP_SDK.multiHopSwapInstructions({ user, hops: [await agencSolHop(conn, 'buy'), coinHop(mint, q.quoteTokenProgram)], side: 'buy', amountIn: new BN(devBuyLamports.toString()), minAmountOut: new BN(minTokensOut.toString()) }) : [];
  return [createIx, ...buyIxs];
}

export async function buildLaunchTxs({ user, creator, mint, name, symbol, uri, devBuyLamports = 0n, minTokensOut = 1n }) {
  return withRpc(async (conn) => {
    const global = await online(conn).fetchGlobal();
    if (!global.createV2Enabled) throw bad('pump.fun creates are paused right now', 503);
    const q = await resolveAgencQuote(conn);
    const createIx = await PUMP_SDK.createV2Instruction({
      mint: mint.publicKey, name, symbol, uri, creator, user, mayhemMode: false,
      quoteMint: AGENC, quoteTokenProgram: q.quoteTokenProgram, pumpQuote: q.pumpQuote?.accounts,
      creatorFeeBps: new BN(creatorFeeBpsFor(global)),
    });
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
    let buyIxs = [];
    if (devBuyLamports > 0n) {
      const hops = [await agencSolHop(conn, 'buy'), coinHop(mint.publicKey, q.quoteTokenProgram)];
      // first buy on a brand new curve in the same atomic flow: nothing can trade before it, so minOut 1 is safe on the coin leg
      buyIxs = await PUMP_SDK.multiHopSwapInstructions({ user, hops, side: 'buy', amountIn: new BN(devBuyLamports.toString()), minAmountOut: new BN(minTokensOut.toString()) });
    }
    let createTx = compile(user, blockhash, [createIx, ...buyIxs], buyIxs.length ? 1_000_000 : 500_000);
    if (txLen(createTx) > PACKET_LIMIT) {
      if (!(await lookupTables(conn)).length && ensureAlt) { await ensureAlt(conn); altCache = { at: 0, v: [] }; }
      createTx = compile(user, blockhash, [createIx, ...buyIxs], buyIxs.length ? 1_000_000 : 500_000, await lookupTables(conn));
    }
    if (txLen(createTx) > PACKET_LIMIT) throw bad(buyIxs.length ? 'launch with a first buy is not available yet, try without it' : 'launch transaction too large, shorten the name or ticker', buyIxs.length ? 503 : 400);
    const devBuyTx = null; const combined = buyIxs.length > 0;
    createTx.sign([mint]);
    return { createTx, devBuyTx, combined, blockhash, lastValidBlockHeight, quoteDepth: q.pumpQuote?.depth ?? null };
  });
}

// ---------- creator fees ----------
// Pending AgenC creator fees for a treasury: creator vault (pump + amm) plus the unswept bucket on the coin's curve.
export async function pendingFees(conn, treasury, mint) {
  const sdkOn = online(conn);
  const bals = await sdkOn.getCreatorVaultQuoteBalances(treasury, [AGENC]);
  const ag = bals.find((b) => b.mint.equals(AGENC));
  let curveBucket = 0n;
  try { const bc = await sdkOn.fetchBondingCurve(mint); curveBucket = BigInt(bc.creatorFee?.toString() || '0'); } catch { /* migrated or missing */ }
  return { vault: ag ? BigInt(ag.total.toString()) : 0n, curveBucket, tokenProgram: ag?.quoteTokenProgram || null };
}

export async function claimIxs(conn, treasury, mint, tokenProgram, curveBucket) {
  const ixs = [];
  if (curveBucket > 0n) ixs.push(await PUMP_SDK.sweepCreatorFeeInstruction({ payer: treasury, mint: new PublicKey(mint), creator: treasury, quoteMint: AGENC, quoteTokenProgram: tokenProgram }));
  ixs.push(...await online(conn).collectCoinCreatorFeeV2Instructions(treasury, AGENC, tokenProgram, treasury));
  return ixs;
}

export async function tokenBalance(conn, owner, mint, tokenProgram) {
  const ata = getAssociatedTokenAddressSync(new PublicKey(mint), owner, true, tokenProgram);
  const r = await conn.getTokenAccountBalance(ata).catch(() => null);
  return r ? BigInt(r.value.amount) : 0n;
}

export async function sendSigned(conn, payer, ixs, signers, cu = 400_000) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  const tx = compile(payer, blockhash, ixs, cu);
  tx.sign(signers);
  const sim = await conn.simulateTransaction(tx, { sigVerify: false, commitment: 'confirmed' });
  if (sim.value.err) throw new Error(`preflight failed: ${JSON.stringify(sim.value.err)} ${(sim.value.logs || []).slice(-3).join(' | ')}`);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 3 });
  const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed');
  if (res.value.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(res.value.err)}`);
  return sig;
}

export async function swapIxs(conn, { user, hops, side, amountIn }) {
  const out = await online(conn).simulateMultiHopSwap({ user, hops, side, amountIn: new BN(amountIn.toString()) });
  const minOut = out.muln(100 - lp.slippagePct).divn(100);
  return { ixs: await PUMP_SDK.multiHopSwapInstructions({ user, hops, side, amountIn: new BN(amountIn.toString()), minAmountOut: minOut }), expectedOut: BigInt(out.toString()) };
}

export const transferIx = (from, to, lamports) => SystemProgram.transfer({ fromPubkey: from, toPubkey: new PublicKey(to), lamports: BigInt(lamports) });
export { Keypair, PublicKey, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID };
