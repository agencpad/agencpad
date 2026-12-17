import { Keypair } from '@solana/web3.js';
import bs58 from 'bs58';
import { col } from './db.js';

// Insert-only key backup. Nothing here ever updates, replaces or deletes a key document.
export async function createKey(role, meta = {}) {
  const kp = Keypair.generate();
  await col('keys').insertOne({
    pubkey: kp.publicKey.toBase58(),
    secretKey: bs58.encode(kp.secretKey),
    role,
    meta,
    createdAt: new Date(),
  });
  return kp;
}

export async function loadKey(pubkey) {
  const d = await col('keys').findOne({ pubkey });
  if (!d) throw new Error('key not found');
  return Keypair.fromSecretKey(bs58.decode(d.secretKey));
}

export async function getOrCreatePool() {
  const d = await col('keys').find({ role: 'pool' }).sort({ createdAt: 1 }).limit(1).next();
  if (d) return Keypair.fromSecretKey(bs58.decode(d.secretKey));
  return createKey('pool');
}
