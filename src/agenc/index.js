import { readFileSync } from 'node:fs';
import anchorPkg from '@coral-xyz/anchor';
import { PublicKey, SystemProgram, Transaction, ComputeBudgetProgram, sendAndConfirmTransaction } from '@solana/web3.js';
import { config } from '../config.js';
import { withRpc } from '../rpc.js';

const { BorshCoder, BN } = anchorPkg;
const rawIdl = JSON.parse(readFileSync(new URL('../../idl/agenc_coordination.json', import.meta.url)));
export const idl = { ...rawIdl, address: config.programId };
export const coder = new BorshCoder(idl);
export const PROGRAM_ID = new PublicKey(config.programId);
const ixDef = Object.fromEntries(idl.instructions.map((i) => [i.name, i]));
const accDisc = Object.fromEntries(idl.accounts.map((a) => [a.name, Buffer.from(a.discriminator)]));

const pda = (...seeds) => PublicKey.findProgramAddressSync(seeds.map((s) => (typeof s === 'string' ? Buffer.from(s) : s instanceof PublicKey ? s.toBuffer() : Buffer.from(s))), PROGRAM_ID)[0];
export const pdas = {
  protocol: () => pda('protocol'),
  task: (creator, taskId) => pda('task', creator, taskId),
  escrow: (task) => pda('escrow', task),
  validation: (task) => pda('task_validation', task),
  rateLimit: (authority) => pda('authority_rate_limit', authority),
  creatorStats: (authority) => pda('creator_stats', authority),
  completionBond: (task, owner) => pda('completion_bond', task, owner),
  claim: (task, workerAgent) => pda('claim', task, workerAgent),
  submission: (claim) => pda('task_submission', claim),
  hire: (task) => pda('hire', task),
};

// Builds an instruction strictly from the IDL account order; optional accounts passed as null use the program id (Anchor's None).
export function buildIx(name, accounts, args = {}) {
  const def = ixDef[name];
  if (!def) throw new Error(`unknown instruction ${name}`);
  const keys = def.accounts.map((a) => {
    let pk = accounts[a.name];
    if (pk === undefined && a.address) pk = new PublicKey(a.address);
    if (pk === undefined || pk === null) {
      if (!a.optional) throw new Error(`${name}: missing account ${a.name}`);
      return { pubkey: PROGRAM_ID, isSigner: false, isWritable: false };
    }
    return { pubkey: new PublicKey(pk), isSigner: !!a.signer, isWritable: !!a.writable };
  });
  const data = coder.instruction.encode(name, args);
  return { programId: PROGRAM_ID, keys, data };
}

export function decodeAccount(name, data) {
  return coder.accounts.decode(name, data);
}

export async function fetchAccount(name, pubkey) {
  const info = await withRpc((c) => c.getAccountInfo(new PublicKey(pubkey)));
  if (!info) return null;
  return decodeAccount(name, info.data);
}

export async function fetchProtocol() { return fetchAccount('ProtocolConfig', pdas.protocol()); }

export const descriptionFromHash = (hashHex) => {
  const d = Buffer.alloc(64); Buffer.from(hashHex, 'hex').copy(d, 0, 0, 32); return [...d];
};

export function ixCreateTaskHumanless({ creator, taskId, specHashHex, rewardLamports, deadline, capabilities = 1n, minReputation = 0, reviewWindowSecs }) {
  const task = pdas.task(creator, taskId);
  const ix = buildIx('create_task_humanless', {
    task, escrow: pdas.escrow(task), task_validation_config: pdas.validation(task), protocol_config: pdas.protocol(),
    authority_rate_limit: pdas.rateLimit(creator), creator,
  }, {
    task_id: [...taskId], required_capabilities: new BN(capabilities.toString()), description: descriptionFromHash(specHashHex),
    reward_amount: new BN(rewardLamports.toString()), deadline: new BN(deadline), min_reputation: minReputation,
    review_window_secs: new BN(reviewWindowSecs), referrer: null, referrer_fee_bps: 0,
  });
  return { ix, task };
}

export function ixCancelTask({ creator, task }) {
  return buildIx('cancel_task', {
    task, escrow: pdas.escrow(task), authority: creator, protocol_config: pdas.protocol(),
    token_escrow_ata: null, creator_token_account: null, reward_mint: null, token_program: null,
    creator_completion_bond: pdas.completionBond(task, creator),
    // no worker claimed an Open task; the bond PDA for the creator wallet doubles as the unused worker slot
    worker_completion_bond: pdas.completionBond(task, creator), worker_bond_authority: creator,
    creator_agent: null, agent_stats: null, treasury: null, creator_stats: pdas.creatorStats(creator),
  });
}

export function ixAcceptTaskResult({ creator, task, workerAgent, workerAuthority, treasury, operator = null, referrer = null }) {
  const claim = pdas.claim(task, workerAgent);
  return buildIx('accept_task_result', {
    task, claim, escrow: pdas.escrow(task), task_validation_config: pdas.validation(task), task_submission: pdas.submission(claim),
    worker: workerAgent, protocol_config: pdas.protocol(), treasury, creator, worker_authority: workerAuthority,
    hire_record: pdas.hire(task), operator, referrer,
    creator_completion_bond: pdas.completionBond(task, creator), worker_completion_bond: pdas.completionBond(task, workerAuthority),
    token_escrow_ata: null, worker_token_account: null, treasury_token_account: null, reward_mint: null, token_program: null,
  });
}

// Every submission on a task (TaskSubmission.task sits right after the discriminator)
export async function findSubmissions(task) {
  const res = await withRpc((c) => c.getProgramAccounts(PROGRAM_ID, {
    filters: [{ memcmp: { offset: 0, bytes: anchorPkg.utils.bytes.bs58.encode(accDisc.TaskSubmission) } }, { memcmp: { offset: 8, bytes: new PublicKey(task).toBase58() } }],
  }));
  return res.map((r) => ({ pubkey: r.pubkey.toBase58(), ...decodeAccount('TaskSubmission', r.account.data) }));
}

export async function sendTx(ixs, signers, cu = 400_000) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs);
  return withRpc((c) => sendAndConfirmTransaction(c, tx, signers, { commitment: 'confirmed' }));
}

export async function transferAll(from, to, keepLamports = 0) {
  const bal = await withRpc((c) => c.getBalance(from.publicKey));
  const amount = bal - 5000 - keepLamports;
  if (amount <= 0) return { sig: null, amount: 0 };
  const sig = await sendTx([SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to, lamports: amount })], [from], 10_000);
  return { sig, amount };
}

const bytesToStr = (a) => Buffer.from(a).toString('utf8').replace(/\0+$/, '');
const enumName = (e) => (e && typeof e === 'object' ? Object.keys(e)[0] : e);

let agentsCache = { at: 0, data: null };
export async function listAgents() {
  if (agentsCache.data && Date.now() - agentsCache.at < 120_000) return agentsCache.data;
  const all = async (name) => {
    const res = await withRpc((c) => c.getProgramAccounts(PROGRAM_ID, { filters: [{ memcmp: { offset: 0, bytes: anchorPkg.utils.bytes.bs58.encode(accDisc[name]) } }] }));
    const out = [];
    for (const r of res) { try { out.push({ pubkey: r.pubkey.toBase58(), a: decodeAccount(name, r.account.data) }); } catch { /* older layout */ } }
    return out;
  };
  const [agents, listings] = await Promise.all([all('AgentRegistration'), all('ServiceListing')]);
  const agentMap = new Map(agents.map((x) => [x.pubkey, x.a]));
  const data = {
    agents: agents.map(({ pubkey, a }) => ({
      address: pubkey, authority: a.authority.toBase58(), capabilities: a.capabilities.toString(), status: enumName(a.status),
      endpoint: a.endpoint, metadataUri: a.metadata_uri, tasksCompleted: Number(a.tasks_completed), totalEarnedLamports: a.total_earned.toString(),
      reputation: a.reputation,
    })).sort((x, y) => y.tasksCompleted - x.tasksCompleted),
    listings: listings.map(({ pubkey, a }) => ({
      address: pubkey, providerAgent: a.provider_agent.toBase58(), name: bytesToStr(a.name), category: Array.isArray(a.category) ? bytesToStr(a.category) : a.category ?? null,
      specUri: a.spec_uri, priceLamports: a.price.toString(), priceMint: a.price_mint ? a.price_mint.toBase58() : null,
      requiredCapabilities: a.required_capabilities.toString(), state: enumName(a.state), totalHires: Number(a.total_hires),
      ratingCount: Number(a.rating_count), providerEndpoint: agentMap.get(a.provider_agent.toBase58())?.endpoint ?? null,
    })),
  };
  agentsCache = { at: Date.now(), data };
  return data;
}

export const TASK_STATUS = ['open', 'in_progress', 'pending_validation', 'completed', 'cancelled', 'disputed', 'reject_frozen'];
export function taskStatusName(s) {
  let n = String(enumName(s)); n = n.charAt(0).toLowerCase() + n.slice(1);
  const map = { open: 'open', inProgress: 'in_progress', pendingValidation: 'pending_validation', completed: 'completed', cancelled: 'cancelled', disputed: 'disputed', rejectFrozen: 'reject_frozen' };
  return map[n] || String(n);
}
