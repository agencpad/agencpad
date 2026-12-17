// AgenC Screener: every coin paired with AgenC, ranked live. Devs list for $29 USDC over x402;
// every listing payment buys $AGENCPAD through Jupiter and burns it.
import express from 'express';
import { PublicKey, VersionedTransaction } from '@solana/web3.js';
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createBurnCheckedInstruction, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { db } from '../db.js';
import { config, chainReady } from '../config.js';
import { withRpc } from '../rpc.js';
import { createKey, loadKey } from '../keys.js';
import { sendSigned, tokenBalance, transferIx } from '../launchpad/pump.js';
import { gasWallet } from '../launchpad/treasury.js';
import { page, esc, short, usd, ago } from '../web/layout.js';
import { requirements, paymentRequired, readPayment, verify, settle, paymentResponse, buildPaymentTx, USDC } from './x402.js';
import { isAgencPaired, addCoin, startScreener } from './discover.js';

const S = () => db.collection('lp_scr');
const L = () => db.collection('lp_listings');
const PRICE_USDC = () => BigInt(Math.round(Number(process.env.LISTING_PRICE_USD || 29) * 1e6));
const base = () => config.publicUrl.replace(/\/$/, '');
const isMint = (s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(s || ''));
const okUrl = (u, hosts) => { if (!u) return ''; try { const x = new URL(String(u)); if (!/^https?:$/.test(x.protocol)) return null; if (hosts && !hosts.some((h) => x.hostname === h || x.hostname.endsWith(`.${h}`))) return null; return x.toString().slice(0, 200); } catch { return null; } };
const bad = (m, status = 400) => Object.assign(new Error(m), { status });

let listCache = null;
async function listingKey() {
  if (listCache) return listCache;
  const d = await db.collection('ap_keys').find({ role: 'lp_listing' }).sort({ createdAt: 1 }).limit(1).next();
  listCache = d ? await loadKey(d.pubkey) : await createKey('lp_listing');
  return listCache;
}

// ---------- data ----------
const SORTS = { mcap: { 'mkt.marketCapUsd': -1 }, volume: { 'mkt.volume24hUsd': -1 }, new: { discoveredAt: -1 }, gainers: { 'mkt.change24h': -1 } };
async function screenerRows({ sort = 'mcap', q = '', limit = 100 } = {}) {
  const filter = { mint: { $type: 'string' }, name: { $exists: true } };
  if (q) { const rx = new RegExp(String(q).replace(/[^\w\s$]/g, '').replace(/^\$/, '').slice(0, 30), 'i'); filter.$or = [{ name: rx }, { symbol: rx }, { mint: String(q) }]; }
  if (sort === 'gainers') filter['mkt.change24h'] = { $ne: null };
  const docs = await S().find(filter).sort(SORTS[sort] || SORTS.mcap).limit(Math.min(Number(limit) || 100, 300)).toArray();
  const listed = new Map((await L().find({ mint: { $in: docs.map((d) => d.mint) } }).toArray()).map((l) => [l.mint, l]));
  return docs.map((d) => view(d, listed.get(d.mint)));
}
function view(d, l) {
  return {
    mint: d.mint, name: d.name || '', symbol: d.symbol || '', image: l?.logo || d.image || null, banner: l?.banner || null,
    listed: Boolean(l), website: l?.website || null, twitter: l?.twitter || null, telegram: l?.telegram || null, description: l?.description || d.description || '',
    agencpad: Boolean(d.agencpad), priceUsd: d.mkt?.priceUsd ?? null, marketCapUsd: d.mkt?.marketCapUsd ?? null, volume24hUsd: d.mkt?.volume24hUsd ?? null,
    change24h: d.mkt?.change24h ?? null, liquidityUsd: d.mkt?.liquidityUsd ?? null, txns24h: d.mkt?.txns24h ?? null, dex: d.mkt?.dex || null,
    since: d.mkt?.pairCreatedAt ? new Date(d.mkt.pairCreatedAt) : d.discoveredAt,
  };
}
async function stats() {
  const [a] = await S().aggregate([{ $match: { mint: { $type: 'string' } } }, { $group: { _id: null, n: { $sum: 1 }, mcap: { $sum: { $ifNull: ['$mkt.marketCapUsd', 0] } }, vol: { $sum: { $ifNull: ['$mkt.volume24hUsd', 0] } } } }]).toArray();
  return { total: a?.n || 0, mcap: a?.mcap || 0, vol: a?.vol || 0, listed: await L().countDocuments() };
}

// ---------- listing burns ----------
let burning = false;
async function burnListings() {
  if (burning || !chainReady()) return; burning = true;
  try {
    const pad = await db.collection('lp_coins').findOne({ platform: true, status: 'live' });
    if (!pad) return;
    const K = await listingKey();
    const usdcAta = getAssociatedTokenAddressSync(USDC, K.publicKey, true, TOKEN_PROGRAM_ID);
    await withRpc(async (c) => {
      const gas = await gasWallet();
      // keep the listing wallet able to pay its own fees
      const sol = await c.getBalance(K.publicKey);
      if (sol < 5_000_000) await sendSigned(c, gas.publicKey, [transferIx(gas.publicKey, K.publicKey, 10_000_000 - sol)], [gas], 20_000);
      const bal = await tokenBalance(c, K.publicKey, USDC, TOKEN_PROGRAM_ID);
      if (bal < 1_000_000n) return;
      const quote = await fetch(`https://lite-api.jup.ag/swap/v1/quote?inputMint=${USDC.toBase58()}&outputMint=${pad.mint}&amount=${bal}&slippageBps=300`, { signal: AbortSignal.timeout(15000) }).then((r) => r.json());
      if (!quote?.outAmount) throw new Error(`no route: ${quote?.error || 'unknown'}`);
      const sw = await fetch('https://lite-api.jup.ag/swap/v1/swap', { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(20000), body: JSON.stringify({ quoteResponse: quote, userPublicKey: K.publicKey.toBase58(), wrapAndUnwrapSol: true, dynamicComputeUnitLimit: true, prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 200000, priorityLevel: 'high' } } }) }).then((r) => r.json());
      if (!sw?.swapTransaction) throw new Error('swap build failed');
      const tx = VersionedTransaction.deserialize(Buffer.from(sw.swapTransaction, 'base64'));
      tx.sign([K]);
      const buySig = await c.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 5 });
      const conf = await c.confirmTransaction({ signature: buySig, blockhash: tx.message.recentBlockhash, lastValidBlockHeight: sw.lastValidBlockHeight }, 'confirmed');
      if (conf.value?.err) throw new Error(`swap failed ${buySig}`);
      const mint = new PublicKey(pad.mint);
      const owner = (await c.getAccountInfo(mint)).owner;
      let got = 0n;
      for (let i = 0; i < 8 && got <= 0n; i++) { await new Promise((r) => setTimeout(r, 1500)); got = await tokenBalance(c, K.publicKey, mint, owner); }
      if (got <= 0n) throw new Error(`bought (${buySig}) but no balance yet`);
      const ata = getAssociatedTokenAddressSync(mint, K.publicKey, true, owner);
      const sig = await sendSigned(c, K.publicKey, [createBurnCheckedInstruction(ata, mint, K.publicKey, got, 6, [], owner)], [K], 60_000);
      await db.collection('lp_receipts').insertOne({ agentId: 'platform', mint: pad.mint, kind: 'burn_platform', source: 'listing', usdc: bal.toString(), agenc: '0', tokens: got.toString(), buySig, sig, at: new Date() });
      console.log(`listing burn: ${Number(bal) / 1e6} USDC -> ${Number(got) / 1e6} AGENCPAD burned`);
      void usdcAta;
    });
  } finally { burning = false; }
}

async function ensureUsdcAta() {
  const K = await listingKey();
  const ata = getAssociatedTokenAddressSync(USDC, K.publicKey, true, TOKEN_PROGRAM_ID);
  await withRpc(async (c) => {
    if (await c.getAccountInfo(ata)) return;
    const gas = await gasWallet();
    await sendSigned(c, gas.publicKey, [createAssociatedTokenAccountIdempotentInstruction(gas.publicKey, ata, K.publicKey, USDC, TOKEN_PROGRAM_ID)], [gas], 40_000);
  });
  console.log(`Listing wallet: ${K.publicKey.toBase58()} (USDC from listings, bought into $AGENCPAD and burned)`);
}

// ---------- pages ----------
const fmtPrice = (p) => (p ? (p >= 1 ? `$${p.toFixed(2)}` : `$${Number(p).toPrecision(3)}`) : '');
const chg = (v) => (v === null || v === undefined ? '' : `<span class="${v >= 0 ? 'up' : 'dn'}">${v >= 0 ? '+' : ''}${Number(v).toFixed(1)}%</span>`);
const avatar = (c, cls = 'av') => (c.image ? `<img class="${cls}" src="${esc(c.image)}" alt="" loading="lazy" onerror="this.onerror=null;this.src='/assets/coin.svg'">` : `<img class="${cls}" src="/assets/coin.svg" alt="">`);
const linkIcons = (c) => [c.website && `<a href="${esc(c.website)}" target="_blank" rel="noopener nofollow">Web</a>`, c.twitter && `<a href="${esc(c.twitter)}" target="_blank" rel="noopener nofollow">X</a>`, c.telegram && `<a href="${esc(c.telegram)}" target="_blank" rel="noopener nofollow">Telegram</a>`].filter(Boolean).join('');

async function screenerPage(req, res, cfg) {
  const sort = SORTS[req.query.sort] ? req.query.sort : 'mcap';
  const q = String(req.query.q || '').slice(0, 40);
  const [rows, st, featured] = await Promise.all([screenerRows({ sort, q, limit: 150 }), stats(), L().find({ banner: { $ne: null } }).sort({ listedAt: -1 }).limit(6).toArray()]);
  const fmap = featured.length ? new Map((await S().find({ mint: { $in: featured.map((f) => f.mint) } }).toArray()).map((d) => [d.mint, d])) : new Map();
  const feat = featured.map((l) => { const c = view(fmap.get(l.mint) || { mint: l.mint }, l); return `<a class="feat" href="/screener/${esc(c.mint)}"><img class="bn" src="${esc(c.banner)}" alt="" loading="lazy"><div class="fi">${avatar(c)}<div><b>${esc(c.name)}</b><small>$${esc(c.symbol)}${c.marketCapUsd ? ` · ${usd(c.marketCapUsd)}` : ''}</small></div></div></a>`; }).join('');
  const tabs = [['mcap', 'Top'], ['volume', 'Volume'], ['gainers', 'Gainers'], ['new', 'New']].map(([k, l]) => `<a class="${k === sort ? 'on' : ''}" href="/screener?sort=${k}${q ? `&q=${encodeURIComponent(q)}` : ''}">${l}</a>`).join('');
  const trs = rows.map((c, i) => `<tr onclick="location.href='/screener/${esc(c.mint)}'"><td class="rk">${i + 1}</td><td><div class="nm">${avatar(c)}<div><b>${esc(c.name || short(c.mint))}</b><small>$${esc(c.symbol)}${c.listed ? ' <i class="vf" title="Listed">✓</i>' : ''}</small></div></div></td><td class="r">${fmtPrice(c.priceUsd)}</td><td class="r">${chg(c.change24h)}</td><td class="r">${usd(c.volume24hUsd) || ''}</td><td class="r">${usd(c.marketCapUsd) || ''}</td><td class="r dim">${c.since ? ago(c.since) : ''}</td></tr>`).join('');
  const statsHtml = [st.total && `<div><span>Coins</span><b>${st.total.toLocaleString()}</b></div>`, st.mcap && `<div><span>Total market cap</span><b>${usd(st.mcap)}</b></div>`, st.vol && `<div><span>24h volume</span><b>${usd(st.vol)}</b></div>`].filter(Boolean).join('');
  const body = `<section class="wrap scr"><div class="ph"><div><h1>AgenC <span>Screener</span></h1><p>Every coin paired with AgenC, live.</p></div><a class="btn btn-dark" href="/list">List your coin</a></div>
${statsHtml ? `<div class="sstats">${statsHtml}</div>` : ''}
${feat ? `<div class="feats">${feat}</div>` : ''}
<div class="sbar"><div class="tabs">${tabs}</div><form action="/screener" method="get"><input type="hidden" name="sort" value="${esc(sort)}"><input name="q" value="${esc(q)}" placeholder="Search name, ticker or address"></form></div>
${trs ? `<div class="stwrap"><table class="stbl"><thead><tr><th>#</th><th>Coin</th><th class="r">Price</th><th class="r">24h</th><th class="r">Volume</th><th class="r">Market cap</th><th class="r">Age</th></tr></thead><tbody>${trs}</tbody></table></div>` : `<div class="empty"><h3>${q ? 'Nothing matches that search.' : 'Coins show up here as the screener finds them.'}</h3><p>Every pump.fun coin paired with AgenC lands here on its own.</p></div>`}
</section>`;
  res.send(page({ title: 'AgenC Screener · AgenCPad', desc: 'Every coin paired with AgenC, live.', active: '/screener', body, cfg }));
}

async function coinPage(req, res, cfg) {
  const mint = String(req.params.mint);
  if (!isMint(mint)) return res.status(404).send(page({ title: 'Not found', body: '<section class="wrap"><div class="empty"><h3>Coin not found.</h3></div></section>', cfg }));
  let d = await S().findOne({ mint });
  if (!d && await isAgencPaired(mint)) { await addCoin(mint).catch(() => {}); d = await S().findOne({ mint }); }
  if (!d) return res.status(404).send(page({ title: 'Not found', body: `<section class="wrap"><div class="empty"><h3>This coin is not on the AgenC Screener.</h3><p>Only coins paired with AgenC show up here.</p><a class="btn btn-light" href="/screener">Back to the screener</a></div></section>`, cfg }));
  const c = view(d, await L().findOne({ mint }));
  const buy = c.agencpad ? `/token/${mint}` : `https://pump.fun/coin/${mint}`;
  const stat = (l, v) => (v ? `<div><span>${l}</span><b>${v}</b></div>` : '');
  const body = `<section class="wrap scr">
${c.banner ? `<img class="cbanner" src="${esc(c.banner)}" alt="">` : ''}
<div class="chead">${avatar(c, 'cav')}<div><h1>${esc(c.name)} <span>$${esc(c.symbol)}</span></h1>${c.listed ? '<p class="vline">Listed on the AgenC Screener</p>' : ''}</div><div class="cact"><a class="btn btn-dark" href="${esc(buy)}"${c.agencpad ? '' : ' target="_blank" rel="noopener"'}>Buy $${esc(c.symbol)}</a>${c.listed ? '' : `<a class="btn btn-light" href="/list?mint=${esc(mint)}">List this coin</a>`}</div></div>
${c.description ? `<p class="cdesc">${esc(c.description).slice(0, 500)}</p>` : ''}
${linkIcons(c) ? `<div class="clinks">${linkIcons(c)}</div>` : ''}
<div class="sstats">${stat('Price', fmtPrice(c.priceUsd))}${stat('Market cap', usd(c.marketCapUsd))}${stat('24h volume', usd(c.volume24hUsd))}${stat('Liquidity', usd(c.liquidityUsd))}${c.change24h !== null ? `<div><span>24h</span><b>${chg(c.change24h)}</b></div>` : ''}</div>
<div class="chart"><iframe src="https://dexscreener.com/solana/${esc(mint)}?embed=1&loadChartSettings=0&trades=0&info=0&chartLeftToolbar=0&chartTheme=light&theme=light&chartStyle=1&chartType=usd&interval=5" title="Chart"></iframe></div>
<div class="ca" style="margin-top:14px"><span class="t">CA</span><span class="a">${esc(mint)}</span><button class="cp" data-copy="${esc(mint)}">Copy</button></div>
</section>`;
  res.send(page({ title: `${c.name} ($${c.symbol}) · AgenC Screener`, desc: c.description || `${c.name} on the AgenC Screener`, active: '/screener', body, cfg }));
}

async function listPage(req, res, cfg) {
  const price = Number(PRICE_USDC()) / 1e6;
  const pre = isMint(req.query.mint) ? String(req.query.mint) : '';
  const body = `<section class="wrap scr"><div class="ph"><div><h1>List your coin <span>on the screener</span></h1><p>Logo, banner and links on your coin's page, and a spot in the featured row.</p></div></div>
<div class="lform">
<div class="f"><label for="lmint">Coin address</label><input id="lmint" value="${esc(pre)}" placeholder="Your coin's address" autocomplete="off"><div class="msg" id="lcheck"></div></div>
<div class="lrow"><div class="f" style="flex:none;min-width:0"><label>Logo</label><div class="drop sq" id="logoDrop">Add logo</div><input type="file" id="logoF" accept="image/png,image/jpeg,image/gif,image/webp" hidden></div>
<div class="f" style="flex:1"><label>Banner</label><div class="drop wide" id="bannerDrop">Add banner, 3:1</div><input type="file" id="bannerF" accept="image/png,image/jpeg,image/gif,image/webp" hidden></div></div>
<div class="lrow"><div class="f"><label for="lweb">Website</label><input id="lweb" placeholder="https://"></div><div class="f"><label for="lx">X</label><input id="lx" placeholder="https://x.com/"></div><div class="f"><label for="ltg">Telegram</label><input id="ltg" placeholder="https://t.me/"></div></div>
<div class="f"><label for="ldesc">Description</label><textarea id="ldesc" maxlength="500" rows="3"></textarea></div>
<div class="lpay"><div><b>${price} USDC</b><span>One time. Every listing buys and burns $AGENCPAD.</span></div><button class="btn btn-dark" id="lgo" type="button">Pay and list</button></div>
<div class="msg" id="lmsg"></div>
</div></section>`;
  res.send(page({ title: 'List your coin · AgenC Screener', active: '/screener', body, cfg, scripts: '<script src="/assets/list.js" defer></script>' }));
}

// ---------- router ----------
export function screenerRouter(siteConfig) {
  const r = express.Router();
  const w = (fn) => (req, res, next) => fn(req, res).catch(next);
  const ready = (res) => { if (!db) { res.status(503).json({ error: 'not available yet' }); return false; } return true; };
  r.get('/screener', w(async (req, res) => screenerPage(req, res, await siteConfig())));
  r.get('/screener/:mint', w(async (req, res) => coinPage(req, res, await siteConfig())));
  r.get('/list', w(async (req, res) => listPage(req, res, await siteConfig())));

  r.get('/api/screener', w(async (req, res) => { if (!ready(res)) return; res.json({ coins: await screenerRows({ sort: req.query.sort, q: req.query.q, limit: req.query.limit }), ...(await stats()) }); }));
  r.get('/api/screener/:mint', w(async (req, res) => {
    if (!ready(res)) return;
    const d = await S().findOne({ mint: String(req.params.mint) });
    if (d) return res.json(view(d, await L().findOne({ mint: d.mint })));
    if (isMint(req.params.mint) && await isAgencPaired(req.params.mint)) {
      await addCoin(req.params.mint).catch(() => {});
      const n = await S().findOne({ mint: String(req.params.mint) });
      return res.json(n ? view(n, null) : { mint: req.params.mint, paired: true });
    }
    res.status(404).json({ error: 'not an AgenC paired coin' });
  }));

  const validate = async (b) => {
    const mint = String(b.mint || '');
    if (!isMint(mint)) throw bad('invalid coin address');
    if (await L().findOne({ mint })) throw bad('this coin is already listed', 409);
    if (!(await isAgencPaired(mint))) throw bad('only coins paired with AgenC can be listed');
    const media = async (id) => { if (!id) return null; const m = await db.collection('lp_media').findOne({ _id: String(id) }, { projection: { ext: 1 } }); if (!m) throw bad('upload the image first'); return `/m/${id}.${m.ext}`; };
    const website = okUrl(b.website); const twitter = okUrl(b.twitter, ['x.com', 'twitter.com']); const telegram = okUrl(b.telegram, ['t.me', 'telegram.me']);
    if (website === null || twitter === null || telegram === null) throw bad('check your links');
    const logo = await media(b.logoId); const banner = await media(b.bannerId);
    if (!logo) throw bad('add a logo');
    return { mint, logo: logo && base() + logo, banner: banner && base() + banner, website, twitter, telegram, description: String(b.description || '').slice(0, 500) };
  };
  const req402 = async () => requirements({ amount: PRICE_USDC(), payTo: (await listingKey()).publicKey, feePayer: (await gasWallet()).publicKey, description: 'List a coin on the AgenC Screener', url: `${base()}/api/list` });

  // x402 protected: first call answers 402, the paid retry lists the coin
  r.post('/api/list', express.json({ limit: '32kb' }), w(async (req, res) => {
    if (!ready(res) || !chainReady()) return res.status(503).json({ error: 'not available yet' });
    let listing; try { listing = await validate(req.body || {}); } catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
    const rq = await req402();
    let payment; try { payment = readPayment(req); } catch (e) { return paymentRequired(res, rq, e.reason); }
    if (!payment) return paymentRequired(res, rq);
    try {
      const v = await verify(payment, rq, (await gasWallet()).publicKey);
      const sig = await settle(v, await gasWallet());
      await L().insertOne({ ...listing, payer: v.payer, sig, amount: v.amount.toString(), listedAt: new Date() });
      await addCoin(listing.mint).catch(() => {});
      paymentResponse(res, { sig, payer: v.payer });
      setTimeout(() => burnListings().catch((e) => console.error(`listing burn: ${e.message}`)), 3000);
      return res.json({ listed: true, mint: listing.mint, url: `${base()}/screener/${listing.mint}`, transaction: sig });
    } catch (e) {
      if (e.reason) return e.status === 402 ? paymentRequired(res, rq, e.reason) : res.status(e.status || 400).json({ error: e.reason });
      throw e;
    }
  }));

  // browser wallets: get the payment tx to sign
  r.post('/api/list/paytx', express.json(), w(async (req, res) => {
    if (!ready(res) || !chainReady()) return res.status(503).json({ error: 'not available yet' });
    let wallet; try { wallet = new PublicKey(String(req.body?.wallet || '')).toBase58(); } catch { return res.status(400).json({ error: 'invalid wallet' }); }
    const rq = await req402();
    try { res.json({ tx: await buildPaymentTx({ payer: wallet, req402: rq, feePayer: (await gasWallet()).publicKey }), accepted: rq }); } catch (e) { res.status(e.status || 500).json({ error: e.reason || e.message }); }
  }));

  setTimeout(() => {
    if (!db || !chainReady()) return;
    startScreener();
    ensureUsdcAta().catch((e) => console.error(`listing wallet: ${e.message}`));
    setInterval(() => burnListings().catch((e) => console.error(`listing burn: ${e.message}`)), 5 * 60_000);
  }, 12_000);
  return r;
}
export const _test = { burnListings, listingKey, screenerRows };
