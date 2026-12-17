// App-owned address lookup table so create + first buy fit one transaction. Created once by the launchpad gas
// wallet (key backed up insert only) and recorded insert-only in lp_meta.
import { AddressLookupTableProgram, Keypair, PublicKey } from '@solana/web3.js';
import { db } from '../db.js';
import { gasWallet } from './treasury.js';
import { launchIxs, sendSigned, setAltCreator } from './pump.js';

async function commonAccounts(conn) {
  const one = async () => {
    const ixs = await launchIxs(conn, { user: Keypair.generate().publicKey, creator: Keypair.generate().publicKey, mint: Keypair.generate().publicKey, name: 'x', symbol: 'X', uri: 'x', devBuyLamports: 100_000_000n });
    const s = new Set(); ixs.forEach((i) => { s.add(i.programId.toBase58()); i.keys.forEach((k) => s.add(k.pubkey.toBase58())); }); return s;
  };
  const [a, b] = [await one(), await one()];
  return [...a].filter((k) => b.has(k)).map((k) => new PublicKey(k));
}

let busy = null;
export async function ensureAppAlt(conn) {
  if (!db) return null;
  const have = await db.collection('lp_meta').findOne({ _id: 'alt' });
  if (have) return have.address;
  if (busy) return busy;
  busy = (async () => {
    const gas = await gasWallet();
    if ((await conn.getBalance(gas.publicKey)) < 10_000_000) { console.log(`launchpad: fund the gas wallet ${gas.publicKey.toBase58()} to enable first buys in the launch transaction`); return null; }
    const addresses = await commonAccounts(conn);
    const slot = await conn.getSlot('finalized');
    const [createIx, alt] = AddressLookupTableProgram.createLookupTable({ authority: gas.publicKey, payer: gas.publicKey, recentSlot: slot });
    const extendIx = AddressLookupTableProgram.extendLookupTable({ lookupTable: alt, authority: gas.publicKey, payer: gas.publicKey, addresses });
    const sig = await sendSigned(conn, gas.publicKey, [createIx, extendIx], [gas], 100_000);
    await db.collection('lp_meta').insertOne({ _id: 'alt', address: alt.toBase58(), count: addresses.length, sig, createdAt: new Date() });
    await new Promise((r) => setTimeout(r, 1500)); // table becomes usable one slot after the extend
    return alt.toBase58();
  })().finally(() => { busy = null; });
  return busy;
}
setAltCreator(ensureAppAlt);
