// Treasury engine: claim each agent coin's AgenC creator fees into its treasury, then split them.
//   platform cut (PLATFORM_FEE_PCT): 20% burns AgenC, 20% buys and burns the platform coin, 60% back into the agent's split
//   platform coin itself: 10% burns AgenC, 10% buys back and burns itself, 80% -> PLATFORM_FEE_WALLET (held when unset)
//   buyback  -> AgenC buys the agent's coin through its curve, then the treasury burns it
//   compute / holders / tasks -> AgenC sold to SOL in one swap, SOL split pro-rata:
//     compute -> agent owner wallet, holders -> top holders pro-rata, tasks -> SOL reserve kept in the treasury
//     (tracked as accruedTasksLamports; not posted automatically: AgenC revision 9 needs a moderation-attested job spec)
// Every on-chain action is written to lp_receipts with its signature.
import { PublicKey } from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID, getAssociatedTokenAddressSync, createBurnCheckedInstruction } from '@solana/spl-token';
import { db } from '../db.js';
import { chainReady } from '../config.js';
import { withRpc } from '../rpc.js';
import { createKey, loadKey } from '../keys.js';
import { lp } from './config.js';
import { splitFees, splitProceeds, holderPayouts } from './split.js';
import {
  AGENC, pendingFees, claimIxs, tokenBalance, sendSigned, swapIxs, agencSolHop, transferIx, OnlinePumpSdk,
} from './pump.js';

const C = (n) => db.collection(`lp_${n}`);

export async function receipt(doc) {
  await C('receipts').insertOne({ ...doc, at: new Date() });
}

let gasCache = null;
export async function gasWallet() {
  if (gasCache) return gasCache;
  const d = await db.collection('ap_keys').find({ role: 'lp_gas' }).sort({ createdAt: 1 }).limit(1).next();
  gasCache = d ? await loadKey(d.pubkey) : await createKey('lp_gas');
  return gasCache;
}

const healthyConn = () => withRpc(async (c) => { await c.getSlot(); return c; });

async function topUpFloor(conn, coin, T) {
  const bal = await conn.getBalance(T.publicKey);
  if (bal >= lp.treasuryFloorLamports) return;
  const gas = await gasWallet();
  const need = lp.treasuryFloorLamports - bal;
  const sig = await sendSigned(conn, gas.publicKey, [transferIx(gas.publicKey, T.publicKey, need)], [gas], 20_000);
  await receipt({ agentId: coin.agentId, mint: coin.mint, kind: 'gas', lamports: need, from: gas.publicKey.toBase58(), sig });
}

async function topHolders(conn, coin, T) {
  const largest = await conn.getTokenLargestAccounts(new PublicKey(coin.mint));
  const infos = await conn.getMultipleParsedAccounts(largest.value.map((x) => x.address));
  const byOwner = new Map();
  infos.value.forEach((inf) => {
    const p = inf?.data?.parsed?.info;
    if (!p) return;
    const owner = p.owner;
    if (owner === T.publicKey.toBase58() || !PublicKey.isOnCurve(new PublicKey(owner).toBytes())) return; // skip treasury, curve and pool PDAs
    byOwner.set(owner, (byOwner.get(owner) || 0n) + BigInt(p.tokenAmount.amount));
  });
  return [...byOwner].map(([owner, amount]) => ({ owner, amount })).sort((a, b) => (b.amount > a.amount ? 1 : -1)).slice(0, lp.holderCount);
}

async function payHolders(conn, coin, T, lamports) {
  const payouts = holderPayouts(lamports, await topHolders(conn, coin, T), lp.minHolderPayoutLamports);
  let paid = 0n;
  for (let i = 0; i < payouts.length; i += 8) {
    const batch = payouts.slice(i, i + 8);
    const sig = await sendSigned(conn, T.publicKey, batch.map((p) => transferIx(T.publicKey, p.owner, p.lamports)), [T], 50_000);
    const sum = batch.reduce((s, p) => s + p.lamports, 0n);
    paid += sum;
    await receipt({ agentId: coin.agentId, mint: coin.mint, kind: 'holders', lamports: Number(sum), recipients: batch.map((p) => ({ owner: p.owner, lamports: Number(p.lamports) })), sig });
  }
  return paid;
}

export async function processCoin(coin) {
  const conn = await healthyConn();
  const T = await loadKey(coin.treasury);
  const base = { agentId: coin.agentId, mint: coin.mint };

  // 1. claim
  const pf = await pendingFees(conn, T.publicKey, coin.mint);
  const tokenProgram = pf.tokenProgram || TOKEN_2022_PROGRAM_ID;
  if (pf.vault + pf.curveBucket >= lp.minClaimAgenc) {
    await topUpFloor(conn, coin, T);
    const before = await tokenBalance(conn, T.publicKey, AGENC, tokenProgram);
    const sig = await sendSigned(conn, T.publicKey, await claimIxs(conn, T.publicKey, coin.mint, tokenProgram, pf.curveBucket), [T], 400_000);
    const after = await tokenBalance(conn, T.publicKey, AGENC, tokenProgram);
    await receipt({ ...base, kind: 'claim', agenc: (after - before).toString(), sig });
  }

  // 2. split whatever AgenC sits in the treasury beyond held amounts and the two burn vaults
  const held = BigInt(coin.heldPlatformAgenc || '0');
  let vaultAgenc = BigInt(coin.burnVaultAgenc || '0'); // AgenC waiting to be burned as AgenC
  if (coin.platform && !agencBurnOn() && vaultAgenc > 0n) { await C('coins').updateOne({ mint: coin.mint }, { $set: { burnVaultAgenc: '0' } }); vaultAgenc = 0n; }
  let vaultPad = BigInt(coin.heldPadBurnAgenc || '0'); // AgenC waiting to buy and burn the platform coin
  const avail = (await tokenBalance(conn, T.publicKey, AGENC, tokenProgram)) - held - vaultAgenc - vaultPad;
  let parts = null;
  if (avail >= lp.minClaimAgenc) {
    await topUpFloor(conn, coin, T);
    let addA, addP;
    if (coin.platform) {
      // platform coin: 10% to the AgenC burn vault, 10% to the self buyback and burn vault, 80% to the platform wallet
      addA = agencBurnOn() ? (avail * 10n) / 100n : 0n; addP = (avail * 10n) / 100n;
      parts = splitFees(avail - addA - addP, { compute: 100, holders: 0, buyback: 0, tasks: 0 }, 100);
    } else {
      // agent coin: platform cut -> 20% AgenC burn vault, 20% platform coin burn vault, 60% back to the agent's split
      const cut = (avail * BigInt(Math.round(lp.platformFeePct * 100))) / 10_000n;
      addA = (cut * 20n) / 100n; addP = (cut * 20n) / 100n;
      parts = splitFees(avail - addA - addP, coin.allocation, 0);
    }
    vaultAgenc += addA; vaultPad += addP;
    await C('coins').updateOne({ mint: coin.mint }, { $set: { burnVaultAgenc: vaultAgenc.toString(), heldPadBurnAgenc: vaultPad.toString() } });
  }

  // 3. drip burns: each cycle spends up to BURN_DRIP_PCT (default 5%) of each burn vault, so burns keep landing every cycle
  await dripBurns(conn, coin, T, tokenProgram, base, vaultAgenc, vaultPad).catch((e) => console.error(`burn drip ${coin.mint}: ${e.message}`));
  if (!parts) return { skipped: true };
  const platformWallet = lp.platformFeeWallet;
  if (!platformWallet && parts.platform > 0n) {
    await C('coins').updateOne({ mint: coin.mint }, { $set: { heldPlatformAgenc: (held + parts.platform).toString() } });
    await receipt({ ...base, kind: 'platform_held', agenc: parts.platform.toString(), sig: null });
  }

  if (parts.buyback > 0n) {
    const hops = await new OnlinePumpSdk(conn).resolveMultiHopRoute([AGENC, new PublicKey(coin.mint)], 'buy');
    const { ixs, expectedOut } = await swapIxs(conn, { user: T.publicKey, hops, side: 'buy', amountIn: parts.buyback });
    const sig = await sendSigned(conn, T.publicKey, ixs, [T], 600_000);
    await receipt({ ...base, kind: 'buyback', agenc: parts.buyback.toString(), expectedTokens: expectedOut.toString(), sig });
  }
  // agent coins burn what their buyback bought (and anything left over from older buybacks)
  if (!coin.platform) await burnOwnCoin(conn, coin, T, base, parts.buyback > 0n).catch((e) => console.error(`own burn ${coin.mint}: ${e.message}`));

  const weights = { compute: parts.compute, holders: parts.holders, tasks: parts.tasks };
  if (platformWallet) weights.platform = parts.platform;
  const sellAmt = Object.values(weights).reduce((s, v) => s + v, 0n);
  if (sellAmt <= 0n) return { parts };
  const before = await conn.getBalance(T.publicKey);
  const hop = await agencSolHop(conn, 'sell');
  const { ixs } = await swapIxs(conn, { user: T.publicKey, hops: [hop], side: 'sell', amountIn: sellAmt });
  const sellSig = await sendSigned(conn, T.publicKey, ixs, [T], 500_000);
  const got = Math.max(0, (await conn.getBalance(T.publicKey)) - before);
  await receipt({ ...base, kind: 'sell', agenc: sellAmt.toString(), lamports: got, sig: sellSig });
  const sol = splitProceeds(got, weights);

  if (sol.platform > 0n) {
    const sig = await sendSigned(conn, T.publicKey, [transferIx(T.publicKey, platformWallet, sol.platform)], [T], 20_000);
    await receipt({ ...base, kind: 'platform', lamports: Number(sol.platform), to: platformWallet, sig });
  }
  if (sol.compute > 0n && !coin.platform) {
    const sig = await sendSigned(conn, T.publicKey, [transferIx(T.publicKey, coin.owner, sol.compute)], [T], 20_000);
    await receipt({ ...base, kind: 'compute', lamports: Number(sol.compute), to: coin.owner, sig });
  }
  // holders and tasks accrue until they are worth sending
  let accH = Number(coin.accruedHoldersLamports || 0) + Number(sol.holders || 0n);
  let accT = Number(coin.accruedTasksLamports || 0) + Number(sol.tasks || 0n);
  if (accH > 0) { const paid = await payHolders(conn, coin, T, accH).catch((e) => { console.error(`holders ${coin.mint}: ${e.message}`); return 0n; }); accH -= Number(paid); }
  if (sol.tasks > 0n) await receipt({ ...base, kind: 'tasks_reserve', lamports: Number(sol.tasks), sig: null });
  await C('coins').updateOne({ mint: coin.mint }, { $set: { accruedHoldersLamports: accH, accruedTasksLamports: accT } });
  return { parts, sol };
}

// Burn every token of the agent's own coin the treasury holds. Waits a moment for a fresh buyback to show up.
async function burnOwnCoin(conn, coin, T, base, justBought) {
  const mint = new PublicKey(coin.mint);
  const owner = (await conn.getAccountInfo(mint)).owner;
  let got = await tokenBalance(conn, T.publicKey, mint, owner);
  for (let i = 0; justBought && i < 6 && got <= 0n; i++) { await new Promise((r) => setTimeout(r, 1500)); got = await tokenBalance(conn, T.publicKey, mint, owner); }
  if (got <= 0n) return;
  const ata = getAssociatedTokenAddressSync(mint, T.publicKey, true, owner);
  const sig = await sendSigned(conn, T.publicKey, [createBurnCheckedInstruction(ata, mint, T.publicKey, got, 6, [], owner)], [T], 60_000);
  await receipt({ ...base, kind: 'burn_own', tokens: got.toString(), sig });
}

// Buy the platform coin with AgenC through its curve and burn every token bought.
async function burnPlatformCoin(conn, coin, T, pad, agencAmt) {
  const padMint = new PublicKey(pad.mint);
  const owner = (await conn.getAccountInfo(padMint)).owner;
  const hops = await new OnlinePumpSdk(conn).resolveMultiHopRoute([AGENC, padMint], 'buy');
  const { ixs } = await swapIxs(conn, { user: T.publicKey, hops, side: 'buy', amountIn: agencAmt });
  const buySig = await sendSigned(conn, T.publicKey, ixs, [T], 600_000);
  // balance can lag the buy by a moment: wait for it, then burn everything the treasury holds of the platform coin
  let got = 0n;
  for (let i = 0; i < 8 && got <= 0n; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    got = await tokenBalance(conn, T.publicKey, padMint, owner);
  }
  if (got <= 0n) throw new Error(`platform coin buy landed (${buySig}) but no balance yet`);
  const dec = (await conn.getParsedAccountInfo(padMint)).value?.data?.parsed?.info?.decimals ?? 6;
  const ata = getAssociatedTokenAddressSync(padMint, T.publicKey, true, owner);
  const sig = await sendSigned(conn, T.publicKey, [createBurnCheckedInstruction(ata, padMint, T.publicKey, got, dec, [], owner)], [T], 60_000);
  await receipt({ agentId: coin.agentId, mint: coin.mint, kind: 'burn_platform', agenc: agencAmt.toString(), tokens: got.toString(), buySig, sig });
}

const agencBurnOn = () => process.env.AGENC_BURN === 'on'; // platform coin AgenC burns are off unless AGENC_BURN=on (agent coins always burn)
const dripPct = () => BigInt(Math.max(1, Math.min(100, Number(process.env.BURN_DRIP_PCT || 5))));
const minDrip = () => BigInt(Number(process.env.MIN_BURN_AGENC || 100_000)); // 0.1 AgenC
const dripOf = (v) => { if (v <= 0n) return 0n; let d = (v * dripPct()) / 100n; if (d < minDrip()) d = v < minDrip() ? 0n : minDrip(); return d; };

async function dripBurns(conn, coin, T, tokenProgram, base, vaultAgenc, vaultPad) {
  const a = coin.platform && !agencBurnOn() ? 0n : dripOf(vaultAgenc);
  if (a > 0n) {
    if (!(await conn.getBalance(T.publicKey))) return;
    const dec = (await conn.getParsedAccountInfo(AGENC)).value?.data?.parsed?.info?.decimals ?? 6;
    const ata = getAssociatedTokenAddressSync(AGENC, T.publicKey, true, tokenProgram);
    const sig = await sendSigned(conn, T.publicKey, [createBurnCheckedInstruction(ata, AGENC, T.publicKey, a, dec, [], tokenProgram)], [T], 60_000);
    await C('coins').updateOne({ mint: coin.mint }, { $set: { burnVaultAgenc: (vaultAgenc - a).toString() } });
    await receipt({ ...base, kind: 'burn_agenc', agenc: a.toString(), sig });
  }
  const p = dripOf(vaultPad);
  if (p > 0n) {
    const pad = coin.platform ? coin : await C('coins').findOne({ platform: true, status: 'live' });
    if (!pad) return; // platform coin not live yet: keep it in the vault
    await burnPlatformCoin(conn, coin, T, pad, p);
    await C('coins').updateOne({ mint: coin.mint }, { $set: { heldPadBurnAgenc: (vaultPad - p).toString() } });
  }
}

let running = false;
let announced = false;
export async function runTreasuryCycle() {
  if (running || !db || !chainReady()) return;
  running = true;
  try {
    if (!announced) {
      announced = true;
      const g = await gasWallet();
      const bal = await withRpc((c) => c.getBalance(g.publicKey)).catch(() => null);
      console.log('------------ LAUNCHPAD FUNDING ------------');
      console.log(`Launchpad gas wallet: ${g.publicKey.toBase58()}  balance: ${bal === null ? 'unknown' : bal / 1e9} SOL`);
      console.log('Send ~0.2 SOL to it. It tops each agent treasury up to its fee floor before the first claim.');
      if (!lp.platformFeeWallet) console.log('PLATFORM_FEE_WALLET not set: the platform share stays held in each treasury.');
      try { const { sponsorKey } = await import('./index.js'); const sp = await sponsorKey(); const sb = await withRpc((c) => c.getBalance(sp.publicKey)).catch(() => null); console.log(`Free launch sponsor wallet: ${sp.publicKey.toBase58()}  balance: ${sb === null ? 'unknown' : sb / 1e9} SOL  (send ~0.35 SOL for 10 launches)`); } catch (e) { console.error(`sponsor: ${e.message}`); }
      console.log('-------------------------------------------');
    }
    const coins = await C('coins').find({ status: 'live' }).toArray();
    for (const coin of coins) {
      try { await processCoin(coin); } catch (e) { console.error(`treasury ${coin.mint}: ${e.message}`); }
    }
    await refuelGas().catch((e) => console.error(`refuel: ${e.message}`));
  } finally { running = false; }
}

// Auto refuel: when the gas wallet runs low, sell a slice of the platform's held AgenC for SOL and top it back up.
const REFUEL_BELOW = BigInt(Math.round(Number(process.env.REFUEL_BELOW_SOL || 0.1) * 1e9));
const REFUEL_TO = BigInt(Math.round(Number(process.env.REFUEL_TO_SOL || 0.2) * 1e9));
let lastRefuel = 0;
export async function refuelGas() {
  if (Date.now() - lastRefuel < 5 * 60_000) return null;
  const conn = await healthyConn();
  const gas = await gasWallet();
  const gasBal = BigInt(await conn.getBalance(gas.publicKey));
  if (gasBal >= REFUEL_BELOW) return null;
  lastRefuel = Date.now();
  const pc = await C('coins').findOne({ platform: true, status: 'live' });
  if (!pc) return null;
  const held = BigInt(pc.heldPlatformAgenc || '0');
  if (held <= 0n) { console.error('refuel: gas wallet is low and no held AgenC to sell'); return null; }
  const T = await loadKey(pc.treasury);
  const need = REFUEL_TO - gasBal;
  const hop = await agencSolHop(conn, 'sell');
  // price check with a small probe, then size the sell with 10% headroom
  const probe = held < 1_000_000_000n ? held : 1_000_000_000n;
  const { expectedOut } = await swapIxs(conn, { user: T.publicKey, hops: [hop], side: 'sell', amountIn: probe });
  const outPerProbe = BigInt(expectedOut.toString());
  if (outPerProbe <= 0n) throw new Error('no sell quote');
  let amt = (probe * need * 110n) / (outPerProbe * 100n);
  const agencProg = (await conn.getAccountInfo(AGENC))?.owner || TOKEN_2022_PROGRAM_ID;
  const bal = await tokenBalance(conn, T.publicKey, AGENC, agencProg);
  if (amt > held) amt = held;
  if (amt > bal) amt = bal;
  if (amt <= 0n) return null;
  const before = await conn.getBalance(T.publicKey);
  const { ixs } = await swapIxs(conn, { user: T.publicKey, hops: [hop], side: 'sell', amountIn: amt });
  const sellSig = await sendSigned(conn, T.publicKey, ixs, [T], 500_000);
  await C('coins').updateOne({ mint: pc.mint }, { $set: { heldPlatformAgenc: (held - amt).toString() } });
  let after = before;
  for (let i = 0; i < 8 && after <= before; i++) { await new Promise((r) => setTimeout(r, 1500)); after = await conn.getBalance(T.publicKey); }
  const got = after - before;
  if (got <= 0) throw new Error(`refuel sell sent (${sellSig}) but SOL not visible yet`);
  const sig = await sendSigned(conn, T.publicKey, [transferIx(T.publicKey, gas.publicKey, got)], [T], 20_000);
  await receipt({ agentId: 'platform', mint: pc.mint, kind: 'refuel', agenc: amt.toString(), lamports: got, to: gas.publicKey.toBase58(), sellSig, sig });
  console.log(`refuel: sold ${Number(amt) / 1e6} AgenC for ${got / 1e9} SOL into the gas wallet`);
  return { agenc: amt, lamports: got, sig };
}

let timer = null;
export function startTreasuryEngine() {
  if (timer) return;
  timer = setInterval(() => { runTreasuryCycle().catch((e) => console.error(`treasury: ${e.message}`)); }, lp.treasuryPollMs);
  timer.unref?.();
  setTimeout(() => runTreasuryCycle().catch(() => {}), 15_000).unref?.();
}
