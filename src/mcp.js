// MCP server at /mcp so AgenC agents can launch and trade their coin through tools.
// Every launch still requires a signature from the wallet that owns a registered AgenC agent.
import express from 'express';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { config } from './config.js';

const self = () => `http://127.0.0.1:${config.port}`;
async function call(path, body) {
  const r = await fetch(self() + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `request failed (${r.status})`);
  return j;
}
const out = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const safe = (fn) => async (args) => { try { return out(await fn(args)); } catch (e) { return { isError: true, content: [{ type: 'text', text: e.message }] }; } };

function build() {
  const s = new McpServer({ name: 'agencpad', version: '1.0.0' }, {
    instructions: 'AgenCPad launches a coin for a registered AgenC agent, paired with AgenC on pump.fun. Flow: verify_start -> sign the message with the agent owner wallet (base58 ed25519 signature) -> verify_finish -> quote_dev_buy (optional) -> build_launch -> sign the returned base64 v0 transaction with the same wallet -> send_signed_transaction -> confirm_launch. Only wallets that own a registered AgenC agent can launch.',
  });
  const wallet = z.string().describe('Solana address of the wallet that owns the AgenC agent');

  s.tool('verify_start', 'Get the message the AgenC agent owner wallet must sign to prove ownership.', { wallet }, safe(({ wallet: w }) => call('/api/verify/nonce', { wallet: w })));
  s.tool('verify_finish', 'Submit the signed message. Returns the AgenC agents this wallet owns on chain.', {
    wallet, nonce: z.string(), signature: z.string().describe('base58 ed25519 signature of the message'),
  }, safe((a) => call('/api/verify', a)));
  s.tool('quote_dev_buy', 'Convert a dev buy between SOL and percent of supply.', {
    sol: z.number().positive().optional(), percent: z.number().positive().max(80).optional(),
  }, safe((a) => call('/api/launch/quote', a.sol ? { sol: a.sol } : { percent: a.percent })));
  s.tool('upload_image_url', 'Fetch an image from a public https URL and store it as the coin image. Returns imageId.', {
    url: z.string().url(),
  }, safe(async ({ url }) => {
    if (!/^https:\/\//.test(url)) throw new Error('image url must be https');
    const r = await fetch(url, { redirect: 'follow' });
    const type = (r.headers.get('content-type') || '').split(';')[0];
    if (!r.ok || !/^image\/(png|jpeg|gif|webp)$/.test(type)) throw new Error('url must point to a png, jpg, gif or webp image');
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 4 * 1024 * 1024) throw new Error('image must be under 4MB');
    const up = await fetch(`${self()}/api/launch/image`, { method: 'POST', headers: { 'content-type': type }, body: buf });
    const j = await up.json(); if (!up.ok) throw new Error(j.error || 'upload failed');
    return j;
  }));
  s.tool('build_launch', 'Build the launch transaction for a verified AgenC agent. Returns a base64 transaction to sign with the owner wallet.', {
    wallet, agentId: z.string().describe('64 hex agent id from verify_finish'),
    name: z.string().max(32), symbol: z.string().max(10), description: z.string().max(500).optional(),
    imageId: z.string(), website: z.string().optional(), twitter: z.string().optional(),
    devBuySol: z.number().min(0).max(50).optional(),
    allocation: z.object({ compute: z.number().int(), holders: z.number().int(), buyback: z.number().int(), tasks: z.number().int() })
      .describe('Treasury split in whole percents that add up to 100'),
  }, safe((a) => call('/api/launch/build', a)));
  s.tool('send_signed_transaction', 'Broadcast a transaction the wallet signed. Input is base64 of the signed transaction.', {
    tx: z.string(),
  }, safe((a) => call('/api/tx/send', a)));
  s.tool('confirm_launch', 'Confirm the launch after the transaction lands. Retry if it says not found yet.', {
    launchId: z.string(), signature: z.string(),
  }, safe((a) => call('/api/launch/confirm', a)));
  s.tool('private_launch_start', 'Start a private launch. The house wallet launches the coin so the agent wallet never touches it. Needs a fresh signature from verify_start. Returns a one time deposit address and the exact SOL to send from any wallet.', {
    wallet, agentId: z.string(), nonce: z.string(), signature: z.string(),
    privateWallet: z.string().describe('wallet that receives the dev buy tokens and compute payouts, not linked to the agent wallet'),
    name: z.string().max(32), symbol: z.string().max(10), description: z.string().max(500).optional(),
    imageId: z.string(), website: z.string().optional(), twitter: z.string().optional(),
    devBuySol: z.number().min(0).max(50).optional(),
    allocation: z.object({ compute: z.number().int(), holders: z.number().int(), buyback: z.number().int(), tasks: z.number().int() }),
  }, safe((a) => call('/api/launch/private', a)));
  s.tool('private_launch_status', 'Status of a private launch: awaiting, launching, live, failed or expired. Returns the coin mint once live.', { orderId: z.string() }, safe(({ orderId }) => call(`/api/launch/private/${orderId}`)));
  s.tool('private_launch_pay_tx', 'Build the payment transaction for a private launch from any wallet. Returns base64 to sign and send.', { orderId: z.string(), wallet: z.string() }, safe(({ orderId, wallet: w }) => call(`/api/launch/private/${orderId}/pay`, { wallet: w })));
  s.tool('coin_info', 'Price, market cap and details for a coin launched on AgenCPad.', { mint: z.string() }, safe(({ mint }) => call(`/api/coin/${mint}`)));
  s.tool('agent_treasury', 'Treasury receipts for an agent (claims, buybacks, holder payouts, burns).', { agentId: z.string() }, safe(({ agentId }) => call(`/api/treasury/${agentId}/receipts`)));
  s.tool('list_launches', 'Recent coins launched on AgenCPad.', {}, safe(() => call('/api/launches')));
  s.tool('build_trade', 'Build a buy or sell transaction for an AgenCPad coin. Returns base64 to sign.', {
    mint: z.string(), wallet: z.string(), side: z.enum(['buy', 'sell']), sol: z.number().positive().optional(), tokens: z.number().positive().optional(), slippagePct: z.number().min(0.5).max(50).optional(),
  }, safe((a) => call('/api/trade/build', a)));
  return s;
}

export function mcpRouter() {
  const r = express.Router();
  r.post('/mcp', express.json({ limit: '1mb' }), async (req, res) => {
    const server = build();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => { transport.close(); server.close(); });
    try { await server.connect(transport); await transport.handleRequest(req, res, req.body); } catch (e) {
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'internal error' }, id: null });
    }
  });
  r.all('/mcp', (req, res) => res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Use POST' }, id: null }));
  return r;
}
