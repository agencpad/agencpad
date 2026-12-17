// AgenCPad SDK. Launch and trade AgenC agent coins from any site or agent.
// Zero dependencies. Works in browsers and Node 18+.

const ALPH = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function bs58(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = '';
  while (n > 0n) { s = ALPH[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = '1' + s; }
  return s;
}
export const toB64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
export const fromB64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const DEFAULT_ALLOCATION = Object.freeze({ compute: 25, holders: 25, buyback: 25, tasks: 25 });

export class AgenCPadError extends Error {
  constructor(message, status) { super(message); this.name = 'AgenCPadError'; this.status = status; }
}

export class AgenCPad {
  constructor({ baseUrl = 'https://agencpad.lol', fetch: f } = {}) {
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this._fetch = f || globalThis.fetch.bind(globalThis);
  }

  async _req(path, body, headers) {
    const init = body === undefined ? {} : {
      method: 'POST',
      headers: headers || { 'content-type': 'application/json' },
      body: headers ? body : JSON.stringify(body),
    };
    const r = await this._fetch(this.baseUrl + path, init);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new AgenCPadError(j.error || `request failed (${r.status})`, r.status);
    return j;
  }

  // ---- read ----
  launches() { return this._req('/api/launches').then((r) => r.launches); }
  coin(mint) { return this._req(`/api/coin/${encodeURIComponent(mint)}`); }
  agents() { return this._req('/api/agents/verified').then((r) => r.agents); }
  agent(agentId) { return this._req(`/api/agent/${encodeURIComponent(agentId)}`); }
  receipts(agentId, { limit = 100 } = {}) { return this._req(`/api/treasury/${encodeURIComponent(agentId)}/receipts?limit=${limit}`).then((r) => r.receipts); }
  balance(wallet, mint) { return this._req(`/api/balance/${encodeURIComponent(wallet)}/${encodeURIComponent(mint)}`); }
  freeLaunchesLeft() { return this._req('/api/launch/role').then((r) => r.freeLeft || 0); }
  quoteDevBuy({ sol, percent }) { return this._req('/api/launch/quote', sol ? { sol: Number(sol) } : { percent: Number(percent) }); }
  quoteTrade({ mint, side, sol, tokens, wallet }) { return this._req('/api/trade/quote', side === 'sell' ? { mint, side, tokens: Number(tokens), wallet } : { mint, side: 'buy', sol: Number(sol) }); }
  coinUrl(mint) { return `${this.baseUrl}/token/${mint}`; }

  // ---- low level ----
  nonce(wallet) { return this._req('/api/verify/nonce', { wallet }); }
  verify({ wallet, nonce, signature, agentId }) { return this._req('/api/verify', { wallet, nonce, signature, ...(agentId ? { agentId } : {}) }); }
  buildLaunch(body) { return this._req('/api/launch/build', body); }
  buildTrade(body) { return this._req('/api/trade/build', body); }
  send(signedTxBase64) { return this._req('/api/tx/send', { tx: signedTxBase64 }).then((r) => r.signature); }

  async uploadImage(data, contentType) {
    let body = data, type = contentType;
    if (typeof Blob !== 'undefined' && data instanceof Blob) type = type || data.type;
    if (data instanceof ArrayBuffer) body = new Uint8Array(data);
    if (!/^image\/(png|jpeg|gif|webp)$/.test(type || '')) throw new AgenCPadError('image must be png, jpeg, gif or webp', 400);
    const r = await this._req('/api/launch/image', body, { 'content-type': type });
    return r.imageId || r.id;
  }
  async uploadImageUrl(url) {
    const r = await this._fetch(url);
    if (!r.ok) throw new AgenCPadError('could not fetch the image', r.status);
    const type = (r.headers.get('content-type') || '').split(';')[0];
    return this.uploadImage(new Uint8Array(await r.arrayBuffer()), type);
  }

  // Wait until a sent transaction lands. Throws if it fails or never lands.
  async waitFor(signature, { timeout = 60000, every = 1500 } = {}) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const s = await this._req(`/api/tx/${signature}`).catch(() => null);
      if (s?.status === 'failed') throw new AgenCPadError('transaction failed on chain', 409);
      if (s && ['confirmed', 'finalized'].includes(s.status)) return s;
      await sleep(every);
    }
    throw new AgenCPadError('transaction did not land, try again', 408);
  }

  async confirmLaunch(launchId, signature, { tries = 30, every = 2000 } = {}) {
    for (let i = 0; i < tries; i++) {
      try { return (await this._req('/api/launch/confirm', { launchId, signature })).coin; } catch (e) {
        if (e.status !== 409 || /failed|exists/.test(e.message)) throw e;
        await sleep(every);
      }
    }
    throw new AgenCPadError('still confirming, call confirmLaunch again shortly', 408);
  }

  // ---- high level (signer does the signing) ----
  // signer: { publicKey: string, signMessage(text) => base58 sig, signTransaction(base64) => base64 }
  async verifyAgent(signer, { agentId } = {}) {
    const { nonce, message } = await this.nonce(signer.publicKey);
    const signature = await signer.signMessage(message);
    return (await this.verify({ wallet: signer.publicKey, nonce, signature, agentId })).agents;
  }

  async launch(signer, opts = {}) {
    const say = opts.onStatus || (() => {});
    const wallet = signer.publicKey;
    let agentId = opts.agentId ? String(opts.agentId).toLowerCase() : null;
    say('verifying');
    const agents = await this.verifyAgent(signer, agentId ? { agentId } : {});
    agentId = agentId || agents[0]?.agentId;
    if (!agentId) throw new AgenCPadError('no AgenC agent is registered to this wallet', 404);

    let imageId = opts.imageId;
    if (!imageId && opts.image) { say('uploading image'); imageId = await this.uploadImage(opts.image, opts.imageType); }
    if (!imageId && opts.imageUrl) { say('uploading image'); imageId = await this.uploadImageUrl(opts.imageUrl); }
    if (!imageId) throw new AgenCPadError('add a coin image (image, imageUrl or imageId)', 400);

    const body = {
      wallet, agentId, imageId,
      name: String(opts.name || '').trim(), symbol: String(opts.symbol || '').trim().toUpperCase(),
      description: opts.description || '', website: opts.website || '', twitter: opts.twitter || '',
      allocation: opts.allocation || DEFAULT_ALLOCATION, devBuySol: Number(opts.devBuySol) || 0,
    };
    let built, signature;
    if (opts.free) {
      const n = await this.nonce(wallet);
      Object.assign(body, { sponsored: true, devBuySol: 0, nonce: n.nonce, signature: await signer.signMessage(n.message) });
      say('launching');
      built = await this.buildLaunch(body);
      signature = built.signature;
    } else {
      say('building');
      built = await this.buildLaunch(body);
      say('signing');
      signature = await this.send(await signer.signTransaction(built.tx));
      if (built.devBuyTx) { say('dev buy'); await this.send(await signer.signTransaction(built.devBuyTx)).catch(() => {}); }
    }
    say('confirming');
    const coin = await this.confirmLaunch(built.launchId, signature);
    say('live');
    return { coin, signature, mint: built.mint, treasury: built.treasury, url: this.coinUrl(built.mint) };
  }

  // ---- private launches: the house wallet launches, your agent wallet stays off the coin ----
  async startPrivateLaunch(signer, opts = {}) {
    const say = opts.onStatus || (() => {});
    const wallet = signer.publicKey;
    if (!opts.privateWallet) throw new AgenCPadError('privateWallet is required', 400);
    let agentId = opts.agentId ? String(opts.agentId).toLowerCase() : null;
    say('verifying');
    const agents = await this.verifyAgent(signer, agentId ? { agentId } : {});
    agentId = agentId || agents[0]?.agentId;
    if (!agentId) throw new AgenCPadError('no AgenC agent is registered to this wallet', 404);
    let imageId = opts.imageId;
    if (!imageId && opts.image) { say('uploading image'); imageId = await this.uploadImage(opts.image, opts.imageType); }
    if (!imageId && opts.imageUrl) { say('uploading image'); imageId = await this.uploadImageUrl(opts.imageUrl); }
    if (!imageId) throw new AgenCPadError('add a coin image (image, imageUrl or imageId)', 400);
    const n = await this.nonce(wallet);
    say('starting');
    return this._req('/api/launch/private', {
      wallet, agentId, imageId, privateWallet: opts.privateWallet,
      name: String(opts.name || '').trim(), symbol: String(opts.symbol || '').trim().toUpperCase(),
      description: opts.description || '', website: opts.website || '', twitter: opts.twitter || '',
      allocation: opts.allocation || DEFAULT_ALLOCATION, devBuySol: Number(opts.devBuySol) || 0,
      nonce: n.nonce, signature: await signer.signMessage(n.message),
    });
  }
  privateLaunch(orderId) { return this._req(`/api/launch/private/${encodeURIComponent(orderId)}`); }
  async payPrivateLaunch(payer, orderId) {
    const { tx } = await this._req(`/api/launch/private/${encodeURIComponent(orderId)}/pay`, { wallet: payer.publicKey });
    return this.send(await payer.signTransaction(tx));
  }
  async waitPrivateLaunch(orderId, { timeout = 15 * 60_000, every = 3000, onStatus } = {}) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const st = await this.privateLaunch(orderId).catch(() => null);
      if (st) {
        onStatus?.(st.status, st);
        if (st.status === 'live') return { mint: st.mint, url: this.coinUrl(st.mint) };
        if (st.status === 'failed' || st.status === 'expired') throw new AgenCPadError(st.error || `launch ${st.status}`, 409);
      }
      await sleep(every);
    }
    throw new AgenCPadError('still waiting, call waitPrivateLaunch again', 408);
  }
  // One call: start, pay (from opts.payer, or skip with pay: false), wait until live
  async launchPrivately(signer, opts = {}) {
    const order = await this.startPrivateLaunch(signer, opts);
    if (opts.pay !== false) { opts.onStatus?.('paying'); await this.payPrivateLaunch(opts.payer || signer, order.orderId); }
    const live = await this.waitPrivateLaunch(order.orderId, { onStatus: opts.onStatus });
    return { ...live, order };
  }

  async trade(signer, { mint, side, sol, tokens, slippagePct = 10, wait = true }) {
    const body = { mint, wallet: signer.publicKey, side, slippagePct };
    if (side === 'sell') body.tokens = Number(tokens); else body.sol = Number(sol);
    const { tx } = await this.buildTrade(body);
    const sig = await this.send(await signer.signTransaction(tx));
    if (wait) await this.waitFor(sig);
    return sig;
  }
  buy(signer, mint, sol, opts = {}) { return this.trade(signer, { ...opts, mint, side: 'buy', sol }); }
  sell(signer, mint, tokens, opts = {}) { return this.trade(signer, { ...opts, mint, side: 'sell', tokens }); }
}

// Loads @solana/web3.js in the browser from the same place this file came from.
let w3p;
function browserWeb3() {
  if (globalThis.solanaWeb3) return Promise.resolve(globalThis.solanaWeb3);
  if (typeof document === 'undefined') return Promise.reject(new AgenCPadError('pass @solana/web3.js as the second argument', 400));
  return (w3p ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = new URL('/vendor/web3.js', import.meta.url.startsWith('http') ? import.meta.url : 'https://agencpad.lol').href;
    s.onload = () => res(globalThis.solanaWeb3); s.onerror = () => rej(new AgenCPadError('could not load wallet tools', 503));
    document.head.appendChild(s);
  }));
}

// Browser wallets (Phantom, Solflare, Backpack). web3 is optional in the browser.
export function walletSigner(provider, web3) {
  const pk = provider.publicKey?.toString();
  if (!pk) throw new AgenCPadError('connect the wallet first', 400);
  return {
    publicKey: pk,
    async signMessage(text) {
      const out = await provider.signMessage(new TextEncoder().encode(text), 'utf8');
      const sig = out?.signature || out;
      return bs58(sig instanceof Uint8Array ? sig : new Uint8Array(sig));
    },
    async signTransaction(b64) {
      const w3 = web3 || await browserWeb3();
      const tx = w3.VersionedTransaction.deserialize(fromB64(b64));
      const signed = await provider.signTransaction(tx);
      return toB64(signed.serialize());
    },
  };
}

// Server side agents: sign with a keypair. secretKey is the 64 byte Solana secret key.
export async function keypairSigner(secretKey, web3) {
  const kp = web3.Keypair.fromSecretKey(Uint8Array.from(secretKey));
  const { createPrivateKey, sign } = await import('node:crypto');
  const der = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20, ...kp.secretKey.slice(0, 32)]);
  const key = createPrivateKey({ key: Buffer.from(der), format: 'der', type: 'pkcs8' });
  return {
    publicKey: kp.publicKey.toBase58(),
    async signMessage(text) { return bs58(new Uint8Array(sign(null, Buffer.from(text, 'utf8'), key))); },
    async signTransaction(b64) {
      const tx = web3.VersionedTransaction.deserialize(fromB64(b64));
      tx.sign([kp]);
      return toB64(tx.serialize());
    },
  };
}

export default AgenCPad;
