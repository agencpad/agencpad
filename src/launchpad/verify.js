import crypto from 'node:crypto';
import bs58 from 'bs58';
import { PublicKey } from '@solana/web3.js';

export function nonceMessage(wallet, nonce, issuedAt) {
  return `Verify AgenC agent ownership\nWallet: ${wallet}\nNonce: ${nonce}\nIssued: ${issuedAt}`;
}

export function decodeSig(sig) {
  if (Array.isArray(sig)) return Buffer.from(sig);
  const s = String(sig || '');
  try { const b = Buffer.from(bs58.decode(s)); if (b.length === 64) return b; } catch { /* try base64 */ }
  const b = Buffer.from(s, 'base64');
  if (b.length === 64) return b;
  throw Object.assign(new Error('bad signature encoding'), { status: 400 });
}

// ed25519 verify of a Solana wallet signMessage signature
export function verifySignature(wallet, message, sig) {
  const pub = new PublicKey(wallet).toBytes();
  const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(pub).toString('base64url') }, format: 'jwk' });
  return crypto.verify(null, Buffer.from(message, 'utf8'), key, decodeSig(sig));
}
