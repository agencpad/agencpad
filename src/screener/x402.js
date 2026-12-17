// x402 (v2, exact scheme, Solana). We act as our own facilitator.
// Payer signs a USDC TransferChecked; our gas wallet is the fee payer and signs last, then we submit.
import crypto from 'node:crypto';
import {
  PublicKey, VersionedTransaction, TransactionMessage, ComputeBudgetProgram, TransactionInstruction,
} from '@solana/web3.js';
import { getAssociatedTokenAddressSync, createTransferCheckedInstruction, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';
import { db } from '../db.js';
import { withRpc } from '../rpc.js';

export const NETWORK = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
export const USDC = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
const CB = ComputeBudgetProgram.programId.toBase58();
const MEMO = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const MEMO_V1 = 'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo';
const LIGHTHOUSE = 'L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95';
const TOKEN_PROGRAMS = new Set([TOKEN_PROGRAM_ID.toBase58(), TOKEN_2022_PROGRAM_ID.toBase58()]);
const MAX_PRICE_MICRO = 5_000_000n; // 5 lamports per CU

const b64json = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
const fail = (reason, status = 402) => Object.assign(new Error(reason), { status, reason });

export function requirements({ amount, payTo, feePayer, description, url }) {
  return {
    scheme: 'exact', network: NETWORK, amount: String(amount), asset: USDC.toBase58(), payTo: payTo.toBase58(),
    maxTimeoutSeconds: 60, extra: { feePayer: feePayer.toBase58(), name: 'USDC', decimals: 6 },
    description, resource: url,
  };
}

// 402 body + PAYMENT-REQUIRED header
export function paymentRequired(res, req402, error = 'payment required') {
  const body = { x402Version: 2, error, resource: { url: req402.resource, description: req402.description, mimeType: 'application/json' }, accepts: [req402] };
  res.set('PAYMENT-REQUIRED', b64json(body));
  return res.status(402).json(body);
}

export function readPayment(req) {
  const raw = req.get('payment-signature') || req.get('x-payment');
  if (!raw) return null;
  try { return JSON.parse(Buffer.from(raw, 'base64').toString('utf8')); } catch { throw fail('invalid_payload'); }
}

// Verify every rule of scheme_exact_svm (Path 1) before we add our signature.
export async function verify(payload, req402, feePayer) {
  if (!payload || ![1, 2].includes(Number(payload.x402Version))) throw fail('invalid_x402_version');
  const acc = payload.accepted || payload;
  if (acc.scheme !== 'exact' || (acc.network && acc.network !== NETWORK && acc.network !== 'solana')) throw fail('invalid_scheme');
  const b64 = payload.payload?.transaction;
  if (typeof b64 !== 'string') throw fail('invalid_exact_svm_payload_transaction');
  let tx; try { tx = VersionedTransaction.deserialize(Buffer.from(b64, 'base64')); } catch { throw fail('invalid_exact_svm_payload_transaction'); }
  const msg = tx.message;
  if (msg.addressTableLookups?.length) throw fail('invalid_exact_svm_payload_transaction_lookup_tables');
  const keys = msg.staticAccountKeys.map((k) => k.toBase58());
  const fp = feePayer.toBase58();
  if (keys[0] !== fp) throw fail('invalid_exact_svm_payload_transaction_fee_payer');
  const nSig = msg.header.numRequiredSignatures;
  if (nSig !== 2) throw fail('invalid_exact_svm_payload_transaction_signers');
  const ixs = msg.compiledInstructions;
  if (ixs.length < 3 || ixs.length > 7) throw fail('invalid_exact_svm_payload_transaction_instructions_length');
  const prog = (ix) => keys[ix.programIdIndex];
  // fee payer isolation
  for (const ix of ixs) { if (ix.accountKeyIndexes.includes(0) || ix.programIdIndex === 0) throw fail('invalid_exact_svm_payload_transaction_fee_payer_in_instructions'); }
  // compute budget
  const [l, p] = ixs;
  if (prog(l) !== CB || l.data[0] !== 2) throw fail('invalid_exact_svm_payload_transaction_instructions_compute_limit_instruction');
  if (prog(p) !== CB || p.data[0] !== 3) throw fail('invalid_exact_svm_payload_transaction_instructions_compute_price_instruction');
  if (Buffer.from(p.data).readBigUInt64LE(1) > MAX_PRICE_MICRO) throw fail('invalid_exact_svm_payload_transaction_instructions_compute_price_instruction_too_high');
  // the transfer
  const t = ixs[2];
  if (!TOKEN_PROGRAMS.has(prog(t)) || t.data[0] !== 12 || t.accountKeyIndexes.length < 4) throw fail('invalid_exact_svm_payload_transaction_instructions');
  const [src, mint, dest, auth] = t.accountKeyIndexes.map((i) => keys[i]);
  const tokenProgram = new PublicKey(prog(t));
  const wantDest = getAssociatedTokenAddressSync(USDC, new PublicKey(req402.payTo), true, tokenProgram).toBase58();
  if (mint !== USDC.toBase58() || dest !== wantDest) throw fail('invalid_exact_svm_payload_transaction_transfer_destination');
  const amount = Buffer.from(t.data).readBigUInt64LE(1);
  if (amount < BigInt(req402.amount)) throw fail('invalid_exact_svm_payload_transaction_amount_mismatch');
  if (auth === fp || src === fp) throw fail('invalid_exact_svm_payload_transaction_fee_payer_transferring');
  if (keys.indexOf(auth) >= nSig) throw fail('invalid_exact_svm_payload_transaction_authority_not_signer');
  // optional extras: only Memo or Lighthouse, and at most one memo
  let memos = 0;
  for (const ix of ixs.slice(3)) {
    const pid = prog(ix);
    if (pid === MEMO || pid === MEMO_V1) memos++;
    else if (pid !== LIGHTHOUSE) throw fail('invalid_exact_svm_payload_transaction_instructions');
  }
  if (memos > 1) throw fail('invalid_exact_svm_payload_transaction_instructions');
  // payer must have signed already
  const payerIdx = keys.indexOf(auth);
  if (!tx.signatures[payerIdx] || tx.signatures[payerIdx].every((x) => x === 0)) throw fail('invalid_exact_svm_payload_transaction_not_signed');
  // simulate
  const sim = await withRpc((c) => c.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: false, commitment: 'confirmed' })).catch(() => null);
  if (!sim) throw fail('simulation_unavailable', 503);
  if (sim.value.err) throw fail(/Blockhash/i.test(JSON.stringify(sim.value.err)) ? 'expired_transaction' : 'insufficient_funds');
  return { tx, b64, payer: auth, amount };
}

// Add our fee payer signature, submit, confirm. Duplicate settles are blocked in Mongo.
export async function settle(v, feePayerKey) {
  const id = crypto.createHash('sha256').update(v.b64).digest('hex');
  const ins = await db.collection('lp_x402').updateOne({ _id: id }, { $setOnInsert: { _id: id, at: new Date(), payer: v.payer } }, { upsert: true });
  if (!ins.upsertedCount) throw fail('duplicate_settlement');
  v.tx.sign([feePayerKey]);
  const sig = await withRpc(async (c) => {
    const s = await c.sendRawTransaction(v.tx.serialize(), { skipPreflight: true, maxRetries: 5 });
    const bh = v.tx.message.recentBlockhash;
    for (let i = 0; i < 30; i++) {
      const st = (await c.getSignatureStatuses([s])).value[0];
      if (st?.err) throw fail('transaction_failed');
      if (st && ['confirmed', 'finalized'].includes(st.confirmationStatus)) return s;
      if (i > 0 && i % 10 === 0) { const ok = await c.isBlockhashValid(bh).then((r) => r.value).catch(() => true); if (!ok) throw fail('expired_transaction'); }
      await new Promise((r) => setTimeout(r, 1500));
    }
    throw fail('settlement_timeout', 504);
  }).catch(async (e) => { await db.collection('lp_x402').deleteOne({ _id: id }); throw e; });
  await db.collection('lp_x402').updateOne({ _id: id }, { $set: { sig } });
  return sig;
}

export function paymentResponse(res, { sig, payer }) {
  res.set('PAYMENT-RESPONSE', b64json({ success: true, transaction: sig, network: NETWORK, payer }));
  res.set('Access-Control-Expose-Headers', 'PAYMENT-RESPONSE, PAYMENT-REQUIRED');
}

// For browser wallets: build the x402 payment tx (payer signs, we co-sign at settle time)
export async function buildPaymentTx({ payer, req402, feePayer }) {
  const owner = new PublicKey(payer);
  return withRpc(async (c) => {
    const accts = await c.getParsedTokenAccountsByOwner(owner, { mint: USDC });
    const best = accts.value.map((a) => ({ pk: a.pubkey, amt: BigInt(a.account.data.parsed.info.tokenAmount.amount), prog: a.account.owner })).sort((a, b) => (b.amt > a.amt ? 1 : -1))[0];
    if (!best || best.amt < BigInt(req402.amount)) throw fail(`you need ${Number(req402.amount) / 1e6} USDC in this wallet`, 400);
    const dest = getAssociatedTokenAddressSync(USDC, new PublicKey(req402.payTo), true, best.prog);
    const { blockhash } = await c.getLatestBlockhash('confirmed');
    const ixs = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 60_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 }),
      createTransferCheckedInstruction(best.pk, USDC, dest, owner, BigInt(req402.amount), 6, [], best.prog),
      new TransactionInstruction({ programId: new PublicKey(MEMO), keys: [], data: Buffer.from(crypto.randomBytes(16).toString('hex')) }),
    ];
    const msg = new TransactionMessage({ payerKey: feePayer, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message();
    return Buffer.from(new VersionedTransaction(msg).serialize()).toString('base64');
  });
}
