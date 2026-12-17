// Price quotes and trade transactions through the AgenC pair: SOL <-> AgenC (its pump-amm pool) <-> coin (curve or pool).
import { PublicKey } from '@solana/web3.js';
import { NATIVE_MINT, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';
import { createRequire } from 'node:module';
import BN from 'bn.js';
import { lp } from './config.js';
import { OnlinePumpSdk, PUMP_SDK, AGENC, agencSolHop, resolveAgencQuote, creatorFeeBpsFor, compile, txLen, lookupTables, tokenBalance, PACKET_LIMIT } from './pump.js';

const sdk = createRequire(import.meta.url)('@pump-fun/pump-sdk');
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const SIM = () => new PublicKey(lp.quoteSimWallet);
const on = (c) => new OnlinePumpSdk(c);
const big = (v) => BigInt(v.toString());

// SOL -> AgenC through AgenC's own pool (simulated on chain)
async function solToAgenc(conn, lamports) {
  const hop = await agencSolHop(conn, 'buy');
  return big(await on(conn).simulateMultiHopSwap({ user: SIM(), hops: [hop], side: 'buy', amountIn: new BN(lamports.toString()) }));
}

async function freshCurve(conn) {
  const o = on(conn);
  const [global, feeConfig, q] = await Promise.all([o.fetchGlobal(), o.fetchFeeConfig(), resolveAgencQuote(conn)]);
  const curve = sdk.newBondingCurve(global, AGENC, null, new BN(creatorFeeBpsFor(global)), false, q.pumpQuote?.curve);
  return { global, feeConfig, curve };
}

// First buy on a brand new AgenC-paired curve. Give sol (number) or percent (of total supply).
export async function quoteDevBuy(conn, { sol, percent }) {
  const { global, feeConfig, curve } = await freshCurve(conn);
  const supply = big(global.tokenTotalSupply);
  const args = { global, feeConfig, mintSupply: global.tokenTotalSupply, bondingCurve: curve, curveBaseTokenBalance: curve.realTokenReserves };
  const tokensFor = (agenc) => big(sdk.getBuyV3TokenAmountFromQuoteAmount({ ...args, amount: new BN(agenc.toString()) }));
  let lamports;
  if (sol !== undefined && sol !== null && sol !== '') {
    const n = Number(sol);
    if (!Number.isFinite(n) || n <= 0 || n > 50) throw bad('sol must be between 0 and 50');
    lamports = BigInt(Math.round(n * 1e9));
  } else {
    const p = Number(percent);
    if (!Number.isFinite(p) || p <= 0 || p > 50) throw bad('percent must be between 0 and 50');
    const wantTokens = (supply * BigInt(Math.round(p * 1e4))) / 1_000_000n;
    const needAgenc = big(sdk.getBuyV3QuoteAmountFromTokenAmount({ ...args, amount: new BN(wantTokens.toString()) }));
    // pool is near linear for these sizes: probe, scale, refine once
    const probe = 100_000_000n;
    lamports = (probe * needAgenc) / (await solToAgenc(conn, probe)) + 1n;
    const got = await solToAgenc(conn, lamports);
    if (got > 0n) lamports = (lamports * needAgenc) / got + 1n;
  }
  const agenc = await solToAgenc(conn, lamports);
  const tokens = tokensFor(agenc);
  return { sol: Number(lamports) / 1e9, tokens: Number(tokens) / 1e6, percent: Number((tokens * 1_000_000n) / supply) / 1e4, agenc: Number(agenc) / 1e6 };
}

const route = (conn, mint, side) => on(conn).resolveMultiHopRoute(side === 'buy' ? [NATIVE_MINT, AGENC, new PublicKey(mint)] : [new PublicKey(mint), AGENC, NATIVE_MINT], side);
const parseAmount = (side, b) => {
  const v = Number(side === 'buy' ? b.sol : b.tokens);
  if (!Number.isFinite(v) || v <= 0) throw bad(side === 'buy' ? 'sol must be above 0' : 'tokens must be above 0');
  return BigInt(Math.round(v * (side === 'buy' ? 1e9 : 1e6)));
};

async function simOut(conn, user, hops, side, amountIn) {
  try { return big(await on(conn).simulateMultiHopSwap({ user, hops, side, amountIn: new BN(amountIn.toString()) })); } catch (e) {
    throw bad(/insufficient|0x1\b|InsufficientFunds|custom program error: 0x1/i.test(e.message) ? 'not enough balance' : 'quote unavailable for this amount', 400);
  }
}

export async function tradeQuote(conn, b) {
  const side = b.side === 'sell' ? 'sell' : 'buy';
  const amountIn = parseAmount(side, b);
  const hops = await route(conn, b.mint, side);
  if (side === 'buy') {
    const out = await simOut(conn, SIM(), hops, 'buy', amountIn);
    const ref = await simOut(conn, SIM(), hops, 'buy', 1_000_000n);
    const impact = Math.max(0, 1 - (Number(out) / Number(amountIn)) / (Number(ref) / 1e6)) * 100;
    return { side, in: Number(amountIn) / 1e9, out: Number(out) / 1e6, priceImpactPct: Number(impact.toFixed(3)) };
  }
  let user = null;
  if (b.wallet) user = new PublicKey(b.wallet);
  // spot from a tiny buy; with a wallet holding the coin the sell is simulated exactly
  const ref = await simOut(conn, SIM(), await route(conn, b.mint, 'buy'), 'buy', 1_000_000n);
  const spot = 1e6 / Number(ref); // lamports per token unit
  let out; let exact = false;
  if (user) { out = await simOut(conn, user, hops, 'sell', amountIn); exact = true; } else out = BigInt(Math.floor(Number(amountIn) * spot * 0.97));
  const impact = Math.max(0, 1 - Number(out) / (Number(amountIn) * spot)) * 100;
  return { side, in: Number(amountIn) / 1e6, out: Number(out) / 1e9, priceImpactPct: Number(impact.toFixed(3)), exact };
}

export async function tradeBuild(conn, b) {
  const side = b.side === 'sell' ? 'sell' : 'buy';
  const user = new PublicKey(b.wallet);
  const amountIn = parseAmount(side, b);
  const slip = Math.min(50, Math.max(0.1, Number(b.slippagePct ?? 5)));
  const hops = await route(conn, b.mint, side);
  const out = await simOut(conn, user, hops, side, amountIn);
  const minOut = (out * BigInt(Math.round((100 - slip) * 100))) / 10_000n;
  const ixs = await PUMP_SDK.multiHopSwapInstructions({ user, hops, side, amountIn: new BN(amountIn.toString()), minAmountOut: new BN(minOut.toString()) });
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
  let tx = compile(user, blockhash, ixs, 800_000);
  if (txLen(tx) > PACKET_LIMIT) tx = compile(user, blockhash, ixs, 800_000, await lookupTables(conn));
  if (txLen(tx) > PACKET_LIMIT) throw bad('trade not available right now', 503);
  return { tx: Buffer.from(tx.serialize()).toString('base64'), expectedOut: side === 'buy' ? Number(out) / 1e6 : Number(out) / 1e9, minOut: side === 'buy' ? Number(minOut) / 1e6 : Number(minOut) / 1e9, lastValidBlockHeight };
}

export async function balances(conn, wallet, mint) {
  const w = new PublicKey(wallet);
  const [lamports, tokens] = await Promise.all([conn.getBalance(w), tokenBalance(conn, w, new PublicKey(mint), TOKEN_2022_PROGRAM_ID)]);
  return { sol: lamports / 1e9, tokens: Number(tokens) / 1e6 };
}

export async function curveState(conn, mint) {
  const o = on(conn);
  const [global, bc] = await Promise.all([o.fetchGlobal(), o.fetchBondingCurve(new PublicKey(mint)).catch(() => null)]);
  if (!bc) return { complete: true, curveProgressPct: 100 };
  const init = Number(global.initialRealTokenReserves.toString());
  const left = Number(bc.realTokenReserves.toString());
  return { complete: Boolean(bc.complete), curveProgressPct: bc.complete ? 100 : Number(Math.min(100, Math.max(0, (1 - left / init) * 100)).toFixed(2)) };
}
