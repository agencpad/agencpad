// Launchpad unit tests. Needs a local MongoDB at MONGO_TEST_URI (default mongodb://127.0.0.1:27017).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Keypair } from '@solana/web3.js';
import bs58 from 'bs58';
import anchorPkg from '@coral-xyz/anchor';
import { splitFees, splitProceeds, holderPayouts, validateAllocation } from '../src/launchpad/split.js';
import { nonceMessage, verifySignature } from '../src/launchpad/verify.js';
import { decodeAgent } from '../src/launchpad/agents.js';
import { coder } from '../src/agenc/index.js';
import { connectDb, closeDb, db } from '../src/db.js';
import { createKey } from '../src/keys.js';

const { BN } = anchorPkg;

test('split math sums exactly and honours platform cut', () => {
  const alloc = validateAllocation({ compute: 40, holders: 30, buyback: 20, tasks: 10 });
  const p = splitFees(1_000_000_007n, alloc, 20);
  assert.equal(p.platform, 200_000_001n);
  assert.equal(p.platform + p.compute + p.holders + p.buyback + p.tasks, 1_000_000_007n);
  assert.equal(p.holders, 240_000_001n);
  const s = splitProceeds(999n, { compute: 1n, holders: 1n, tasks: 1n });
  assert.equal(s.compute + s.holders + s.tasks, 999n);
  assert.throws(() => validateAllocation({ compute: 50, holders: 30 }), /add up to 100/);
  assert.throws(() => validateAllocation({ compute: 50.5, holders: 49.5 }), /whole number/);
  const hp = holderPayouts(1000n, [{ owner: 'a', amount: 3n }, { owner: 'b', amount: 1n }], 300n);
  assert.deepEqual(hp, [{ owner: 'a', lamports: 750n }]);
});

test('platform coin split sends everything to the platform bucket', () => {
  const p = splitFees(123_456_789n, { compute: 100, holders: 0, buyback: 0, tasks: 0 }, 100);
  assert.equal(p.platform, 123_456_789n);
  assert.equal(p.compute + p.holders + p.buyback + p.tasks, 0n);
});

test('ed25519 nonce signature verify', () => {
  const kp = Keypair.generate();
  const msg = nonceMessage(kp.publicKey.toBase58(), 'abc', '2026-01-01T00:00:00.000Z');
  const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(kp.secretKey.slice(0, 32))]);
  const sig = crypto.sign(null, Buffer.from(msg), crypto.createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' }));
  assert.equal(verifySignature(kp.publicKey.toBase58(), msg, bs58.encode(sig)), true);
  assert.equal(verifySignature(kp.publicKey.toBase58(), msg, sig.toString('base64')), true);
  assert.equal(verifySignature(Keypair.generate().publicKey.toBase58(), msg, bs58.encode(sig)), false);
  assert.equal(verifySignature(kp.publicKey.toBase58(), `${msg}x`, bs58.encode(sig)), false);
});

test('AgentRegistration fixture built from the IDL decodes', async () => {
  const authority = Keypair.generate().publicKey;
  const agentId = crypto.randomBytes(32);
  const fields = {
    agent_id: [...agentId], authority, capabilities: new BN(5), status: { Active: {} }, endpoint: 'https://x.example/agent', metadata_uri: '',
    registered_at: new BN(1700000000), last_active: new BN(1700000001), tasks_completed: new BN(42), total_earned: new BN(1_500_000_000),
    reputation: 9000, active_tasks: 1, stake: new BN(0), bump: 255, last_task_created: new BN(0), last_dispute_initiated: new BN(0),
    task_count_24h: 0, dispute_count_24h: 0, rate_limit_window_start: new BN(0),
  };
  const full = {};
  const t = (await import('../src/agenc/index.js')).idl.types.find((x) => x.name === 'AgentRegistration');
  for (const f of t.type.fields) full[f.name] = f.name in fields ? fields[f.name] : (f.type === 'pubkey' ? authority : (typeof f.type === 'string' ? (/^(u|i)(64|128)$/.test(f.type) ? new BN(0) : (f.type === 'bool' ? false : 0)) : (f.type.array ? Array(f.type.array[1]).fill(0) : (f.type.option ? null : 0))));
  const data = await coder.accounts.encode('AgentRegistration', full);
  const a = decodeAgent('Addr1111', data);
  assert.equal(a.agentId, agentId.toString('hex'));
  assert.equal(a.authority, authority.toBase58());
  assert.equal(a.tasksCompleted, 42);
  assert.equal(a.solEarnedLamports, '1500000000');
  assert.equal(a.status, 'Active');
});

test('key backup is insert only', async () => {
  await connectDb(process.env.MONGO_TEST_URI || 'mongodb://127.0.0.1:27017', `lp_test_${Date.now()}`);
  try {
    const kp = await createKey('lp_treasury', { agentId: 'x' });
    const doc = await db.collection('ap_keys').findOne({ pubkey: kp.publicKey.toBase58() });
    assert.equal(doc.secretKey, bs58.encode(kp.secretKey));
    await assert.rejects(db.collection('ap_keys').insertOne({ pubkey: kp.publicKey.toBase58(), secretKey: 'overwrite', role: 'x' }), /duplicate key/);
    assert.equal((await db.collection('ap_keys').findOne({ pubkey: kp.publicKey.toBase58() })).secretKey, bs58.encode(kp.secretKey));
    const src = (await import('node:fs')).readFileSync(new URL('../src/launchpad/treasury.js', import.meta.url), 'utf8') + (await import('node:fs')).readFileSync(new URL('../src/launchpad/index.js', import.meta.url), 'utf8');
    assert.ok(!/ap_keys'\)\.(update|replace|delete|findOneAndUpdate|findOneAndReplace)/.test(src), 'launchpad never mutates key docs');
  } finally { await db.dropDatabase(); await closeDb(); }
});
