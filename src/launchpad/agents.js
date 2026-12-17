// Reads AgenC agent registrations from chain, using the shared AgenC client (src/agenc/index.js).
import bs58 from 'bs58';
import { PublicKey } from '@solana/web3.js';
import { idl, PROGRAM_ID, decodeAccount } from '../agenc/index.js';
import { withRpc } from '../rpc.js';

const DISC = Buffer.from(idl.accounts.find((a) => a.name === 'AgentRegistration').discriminator);
const AUTHORITY_OFFSET = 8 + 32; // discriminator + agent_id
const enumName = (e) => (e && typeof e === 'object' ? Object.keys(e)[0] : e);

export const agentPda = (agentIdHex) => PublicKey.findProgramAddressSync([Buffer.from('agent'), Buffer.from(agentIdHex, 'hex')], PROGRAM_ID)[0];

export function shapeAgent(address, a) {
  return {
    agentId: Buffer.from(a.agent_id).toString('hex'),
    address,
    authority: a.authority.toBase58(),
    capabilities: a.capabilities.toString(),
    status: String(enumName(a.status)),
    endpoint: a.endpoint,
    metadataUri: a.metadata_uri,
    registeredAt: Number(a.registered_at),
    tasksCompleted: Number(a.tasks_completed.toString()),
    solEarnedLamports: a.total_earned.toString(),
    reputation: a.reputation,
    stakeLamports: a.stake.toString(),
  };
}

export const decodeAgent = (address, data) => shapeAgent(address, decodeAccount('AgentRegistration', data));

// All AgenC agents whose authority is `wallet`
export async function agentsByAuthority(wallet) {
  const res = await withRpc((c) => c.getProgramAccounts(PROGRAM_ID, {
    filters: [{ memcmp: { offset: 0, bytes: bs58.encode(DISC) } }, { memcmp: { offset: AUTHORITY_OFFSET, bytes: new PublicKey(wallet).toBase58() } }],
  }));
  const out = [];
  for (const r of res) { try { out.push(decodeAgent(r.pubkey.toBase58(), r.account.data)); } catch { /* older layout */ } }
  return out;
}

export async function fetchAgent(agentIdHex) {
  const addr = agentPda(agentIdHex);
  const info = await withRpc((c) => c.getAccountInfo(addr));
  if (!info || !info.owner.equals(PROGRAM_ID)) return null;
  return decodeAgent(addr.toBase58(), info.data);
}

// Best effort display name from the agent's metadata uri
export async function agentName(agent) {
  const uri = agent.metadataUri || '';
  if (/^https:\/\//.test(uri)) {
    try {
      const r = await fetch(uri, { signal: AbortSignal.timeout(4000) });
      if (r.ok) { const j = await r.json(); if (j?.name) return String(j.name).slice(0, 64); }
    } catch { /* fall through */ }
  }
  return `Agent ${agent.agentId.slice(0, 6)}`;
}
