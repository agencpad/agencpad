import { Connection } from '@solana/web3.js';
import { rpcList } from './config.js';

let conns = null;
const getConns = () => (conns ||= rpcList().map((u) => new Connection(u, 'confirmed')));
export const resetRpc = () => { conns = null; };

// Run fn(connection) against each RPC in order until one succeeds
export async function withRpc(fn) {
  let last;
  for (const c of getConns()) {
    try { return await fn(c); } catch (e) { last = e; if (e?.noRetry) throw e; }
  }
  throw last || new Error('no rpc configured');
}
export const primary = () => getConns()[0];
