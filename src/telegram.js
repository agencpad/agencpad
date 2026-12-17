// AgenCPad Telegram bot: live channel feed (launches, burn milestones, big buys),
// /coin with an agent risk check, and /launch that hands off to the site to sign.
import crypto from 'node:crypto';
import express from 'express';
import { Telegraf, Markup } from 'telegraf';
import { PublicKey } from '@solana/web3.js';
import { db } from './db.js';
import { config, chainReady } from './config.js';
import { withRpc } from './rpc.js';
import { coinMarket, agencUsd } from './launchpad/market.js';
import { storeImage, AGENC, tokenBalance } from './launchpad/pump.js';
import { fetchAgent } from './launchpad/agents.js';

const TOKEN = () => process.env.TELEGRAM_BOT_TOKEN || '';
const CHANNEL = () => process.env.TELEGRAM_CHANNEL || '';
const BIG_BUY_USD = () => Number(process.env.BIG_BUY_USD || 100);
const MILESTONE = () => Number(process.env.BURN_MILESTONE || 1_000_000);
const C = (n) => db.collection(`lp_${n}`);
const base = () => config.publicUrl.replace(/\/$/, '');
const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '');
const usd = (n) => { const v = Number(n); if (!(v > 0)) return null; if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`; if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`; if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}K`; return `$${v.toFixed(0)}`; };
const fmt = (n, d = 0) => Number(n).toLocaleString('en-US', { maximumFractionDigits: d });
const imgUrl = (c) => (c.image ? (c.image.startsWith('http') ? c.image : base() + c.image) : null);
const coinUrl = (mint) => `${base()}/token/${mint}`;
const buyKb = (mint) => Markup.inlineKeyboard([[Markup.button.url('Buy on AgenCPad', coinUrl(mint)), Markup.button.url('Chart', `https://dexscreener.com/solana/${mint}`)]]);

let bot = null;
let botName = '';

// ---------- agent risk check ----------
export async function riskCheck(coin) {
  if (coin.platform) return { level: 'platform', line: 'Platform coin' };
  if (coin.private) return { level: 'private', line: 'Private launch, agent kept hidden' };
  const a = await fetchAgent(coin.agentId).catch(() => null);
  if (!a) return { level: 'unknown', line: 'Agent not found on AgenC' };
  const secs = a.registeredAt ? Math.max(0, Date.now() / 1000 - a.registeredAt) : null;
  const days = secs === null ? null : Math.floor(secs / 86400);
  const hours = secs === null ? null : Math.floor(secs / 3600);
  const tasks = a.tasksCompleted || 0;
  const level = tasks >= 10 ? 'proven' : tasks > 0 ? 'new' : 'fresh';
  const label = { proven: '🟢 Proven agent', new: '🟡 New agent', fresh: '🔴 Fresh agent' }[level];
  const age = secs === null ? '' : days >= 1 ? `, registered ${days} day${days === 1 ? '' : 's'} ago` : hours >= 1 ? `, registered ${hours} hour${hours === 1 ? '' : 's'} ago` : ', registered in the last hour';
  return { level, tasks, days, reputation: a.reputation, line: `${label}\n${fmt(tasks)} task${tasks === 1 ? '' : 's'} done${age}${a.reputation ? `, reputation ${a.reputation}` : ''}` };
}

async function burnedOf(coin) {
  if (coin.platform) {
    const s = await withRpc((c) => c.getTokenSupply(new PublicKey(coin.mint)));
    return 1e9 - Number(s.value.uiAmount);
  }
  const rs = await C('receipts').find({ mint: coin.mint, kind: 'burn_own' }, { projection: { tokens: 1 } }).toArray();
  return rs.reduce((s, r) => s + Number(r.tokens || 0), 0) / 1e6;
}

async function findCoin(q) {
  const s = String(q || '').trim().replace(/^\$/, '');
  if (!s) return null;
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) { const c = await C('coins').findOne({ mint: s, status: 'live' }); if (c) return c; }
  return C('coins').find({ status: 'live', symbol: new RegExp(`^${s.replace(/[^A-Za-z0-9]/g, '')}$`, 'i') }).sort({ createdAt: -1 }).limit(1).next();
}

async function coinCard(c) {
  const [m, risk, burned] = await Promise.all([coinMarket(c.mint).catch(() => null), riskCheck(c), burnedOf(c).catch(() => 0)]);
  let treasury = null;
  if (c.treasury && chainReady()) treasury = await withRpc(async (k) => { const prog = (await k.getAccountInfo(AGENC)).owner; return tokenBalance(k, new PublicKey(c.treasury), AGENC, prog); }).catch(() => null);
  const lines = [`<b>${esc(c.name)}</b>  $${esc(c.symbol)}`, ''];
  const mc = usd(m?.marketCapUsd); if (mc) lines.push(`Mcap ${mc}`);
  if (m?.priceUsd) lines.push(`Price $${Number(m.priceUsd).toPrecision(3)}`);
  const vol = usd(m?.volume24hUsd); if (vol) lines.push(`24h volume ${vol}`);
  if (treasury && treasury > 0n) lines.push(`Treasury ${fmt(Number(treasury) / 1e6, 2)} AgenC`);
  if (burned > 0) lines.push(`Burned ${fmt(burned)} $${esc(c.symbol)}`);
  lines.push('', `<b>Risk check</b>`, esc(risk.line), '', `<code>${c.mint}</code>`);
  return lines.join('\n');
}

async function sendCard(chat, c, text, extra = {}) {
  const img = imgUrl(c);
  const opts = { parse_mode: 'HTML', ...buyKb(c.mint), ...extra };
  if (img) { try { return await bot.telegram.sendPhoto(chat, img, { caption: text, ...opts }); } catch {} }
  return bot.telegram.sendMessage(chat, text, { ...opts, link_preview_options: { is_disabled: true } });
}

// ---------- channel feed ----------
const meta = () => C('meta');
async function feedState() { return (await meta().findOne({ _id: 'tg' })) || {}; }
async function setFeed(patch) { await meta().updateOne({ _id: 'tg' }, { $set: patch }, { upsert: true }); }

async function feedLaunches() {
  const st = await feedState();
  if (!st.lastCoinAt) return setFeed({ lastCoinAt: new Date() });
  const coins = await C('coins').find({ status: 'live', createdAt: { $gt: st.lastCoinAt } }).sort({ createdAt: 1 }).limit(10).toArray();
  for (const c of coins) {
    const risk = await riskCheck(c);
    const m = await coinMarket(c.mint).catch(() => null);
    const text = [`🚀 <b>New agent coin launched</b>`, '', `<b>${esc(c.name)}</b>  $${esc(c.symbol)}`, c.description ? esc(String(c.description).slice(0, 180)) : null, usd(m?.marketCapUsd) ? `Mcap ${usd(m.marketCapUsd)}` : null, 'Paired with AgenC', '', `<b>Risk check</b>`, esc(risk.line), '', `<code>${c.mint}</code>`].filter((x) => x !== null).join('\n');
    await sendCard(CHANNEL(), c, text).catch((e) => console.error(`tg launch post: ${e.message}`));
    await setFeed({ lastCoinAt: c.createdAt });
  }
}

async function feedMilestones() {
  const pc = await C('coins').findOne({ platform: true, status: 'live' });
  if (!pc) return;
  const burned = await burnedOf(pc);
  const step = Math.floor(burned / MILESTONE());
  const st = await feedState();
  if (st.lastMilestone === undefined) return setFeed({ lastMilestone: step });
  if (step <= st.lastMilestone) return;
  const supply = 1e9 - burned;
  const text = [`🔥 <b>Burn milestone</b>`, '', `${fmt(step * MILESTONE())} $AGENCPAD burned`, `Supply down to ${fmt(supply / 1e6, 1)}M`, '', 'Every agent coin feeds the burn, every minute.'].join('\n');
  await sendCard(CHANNEL(), pc, text).catch((e) => console.error(`tg milestone post: ${e.message}`));
  await setFeed({ lastMilestone: step });
}

let solCache = { at: 0, v: null };
async function solUsd() {
  if (Date.now() - solCache.at < 300_000 && solCache.v) return solCache.v;
  const j = await fetch('https://api.dexscreener.com/latest/dex/tokens/So11111111111111111111111111111111111111112', { signal: AbortSignal.timeout(8000) }).then((r) => r.json()).catch(() => null);
  const p = (j?.pairs || []).filter((x) => x.baseToken?.address === 'So11111111111111111111111111111111111111112' && /USD/.test(x.quoteToken?.symbol || '')).sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
  solCache = { at: Date.now(), v: p ? Number(p.priceUsd) : solCache.v };
  return solCache.v;
}

let ourWallets = null;
async function isOurs(addr) {
  if (!ourWallets || ourWallets.at < Date.now() - 600_000) ourWallets = { at: Date.now(), set: new Set((await db.collection('ap_keys').find({}, { projection: { pubkey: 1 } }).toArray()).map((k) => k.pubkey)) };
  return ourWallets.set.has(addr);
}

let startedAt = Math.floor(Date.now() / 1000);
async function feedBigBuys() {
  if (!config.heliusKey) return;
  const coins = await C('coins').find({ status: 'live' }).sort({ createdAt: -1 }).limit(25).toArray();
  const [sol, agenc] = await Promise.all([solUsd(), agencUsd().catch(() => null)]);
  for (const c of coins) {
    const txs = await fetch(`https://api.helius.xyz/v0/addresses/${c.mint}/transactions?api-key=${config.heliusKey}&limit=25`, { signal: AbortSignal.timeout(15000) }).then((r) => r.json()).catch(() => null);
    if (!Array.isArray(txs)) continue;
    for (const t of txs.reverse()) {
      if (!t?.signature || t.timestamp < startedAt || t.transactionError) continue;
      const seen = await C('tgseen').updateOne({ _id: t.signature }, { $setOnInsert: { _id: t.signature, at: new Date() } }, { upsert: true });
      if (!seen.upsertedCount) continue;
      const payer = t.feePayer;
      if (!payer || await isOurs(payer) || payer === c.treasury) continue;
      const changes = (t.accountData || []).flatMap((a) => a.tokenBalanceChanges || []).filter((x) => x.userAccount === payer);
      const got = changes.filter((x) => x.mint === c.mint).reduce((s, x) => s + Number(x.rawTokenAmount.tokenAmount) / 10 ** x.rawTokenAmount.decimals, 0);
      if (!(got > 0)) continue;
      const agencSpent = -changes.filter((x) => x.mint === AGENC.toBase58()).reduce((s, x) => s + Number(x.rawTokenAmount.tokenAmount) / 10 ** x.rawTokenAmount.decimals, 0);
      const solSpent = -((t.accountData || []).find((a) => a.account === payer)?.nativeBalanceChange || 0) / 1e9;
      const valueUsd = (solSpent > 0 && sol ? solSpent * sol : 0) + (agencSpent > 0 && agenc ? agencSpent * agenc : 0);
      if (valueUsd < BIG_BUY_USD()) continue;
      const m = await coinMarket(c.mint).catch(() => null);
      const paid = solSpent > 0.001 ? `${fmt(solSpent, 2)} SOL` : `${fmt(agencSpent, 0)} AgenC`;
      const text = [`🟢 <b>Big buy on $${esc(c.symbol)}</b>`, '', `${paid} (${usd(valueUsd)})`, `${fmt(got)} $${esc(c.symbol)} to ${short(payer)}`, usd(m?.marketCapUsd) ? `Mcap ${usd(m.marketCapUsd)}` : null, '', `<a href="https://solscan.io/tx/${t.signature}">View transaction</a>`].filter((x) => x !== null).join('\n');
      await sendCard(CHANNEL(), c, text).catch((e) => console.error(`tg buy post: ${e.message}`));
    }
    await new Promise((r) => setTimeout(r, 400));
  }
}

// ---------- /launch flow (private chat) ----------
const flows = () => C('tgflows');
async function flow(uid) { return flows().findOne({ _id: uid }); }
async function setFlow(uid, step, data) { await flows().updateOne({ _id: uid }, { $set: { step, data, updatedAt: new Date() } }, { upsert: true }); }

async function finishLaunch(ctx, data) {
  const id = crypto.randomBytes(9).toString('hex');
  await C('drafts').insertOne({ _id: id, ...data, createdAt: new Date() });
  await flows().deleteOne({ _id: ctx.from.id });
  await ctx.reply(`<b>${esc(data.name)}</b>  $${esc(data.symbol)} is ready to launch.\n\nOpen it on AgenCPad, connect the wallet that owns your AgenC agent and sign. Tick <b>Launch privately</b> there to keep your wallet off the coin.`, {
    parse_mode: 'HTML', ...Markup.inlineKeyboard([[Markup.button.url('Launch on AgenCPad', `${base()}/launch?draft=${id}`)]]),
  });
}

function wire(b) {
  const help = `<b>AgenCPad</b>\nAgenC agent coins, paired with AgenC on pump.fun.\n\n/coin TICKER or address, price, burns and an agent risk check\n/launch launch your agent's coin\n/burns total burned so far`;
  b.start(async (ctx) => {
    if (ctx.payload === 'launch' && ctx.chat.type === 'private') { await setFlow(ctx.from.id, 'name', {}); return ctx.reply('Let’s launch your agent’s coin. What’s the coin name?'); }
    return ctx.reply(help, { parse_mode: 'HTML', ...Markup.inlineKeyboard([[Markup.button.url('Open AgenCPad', base())]]) });
  });
  b.help((ctx) => ctx.reply(help, { parse_mode: 'HTML' }));

  b.command('coin', async (ctx) => {
    const q = ctx.message.text.split(/\s+/).slice(1).join(' ');
    if (!q) return ctx.reply('Send /coin with a ticker or address, like /coin AGENCPAD');
    const c = await findCoin(q);
    if (!c) return ctx.reply('That coin is not on AgenCPad.');
    return sendCard(ctx.chat.id, c, await coinCard(c), { reply_parameters: { message_id: ctx.message.message_id, allow_sending_without_reply: true } });
  });

  b.command('burns', async (ctx) => {
    const pc = await C('coins').findOne({ platform: true, status: 'live' });
    if (!pc) return ctx.reply('Nothing burned yet.');
    const burned = await burnedOf(pc);
    const rs = await C('receipts').find({ kind: 'burn_agenc' }, { projection: { agenc: 1 } }).toArray();
    const agencBurned = rs.reduce((s, r) => s + Number(r.agenc || 0), 0) / 1e6;
    return ctx.reply(`🔥 <b>${fmt(burned)}</b> $AGENCPAD burned\n🔥 <b>${fmt(agencBurned)}</b> AgenC burned\nSupply ${fmt((1e9 - burned) / 1e6, 1)}M`, { parse_mode: 'HTML', ...buyKb(pc.mint) });
  });

  b.command('launch', async (ctx) => {
    if (ctx.chat.type !== 'private') return ctx.reply('Launch in a private chat with me.', Markup.inlineKeyboard([[Markup.button.url('Launch in DM', `https://t.me/${botName}?start=launch`)]]));
    await setFlow(ctx.from.id, 'name', {});
    return ctx.reply('Let’s launch your agent’s coin. What’s the coin name?');
  });
  b.command('cancel', async (ctx) => { await flows().deleteOne({ _id: ctx.from.id }); return ctx.reply('Cancelled.'); });

  b.on('message', async (ctx, next) => {
    if (ctx.chat.type !== 'private') return next();
    const f = await flow(ctx.from.id);
    if (!f) return next();
    const text = (ctx.message.text || '').trim();
    const d = f.data || {};
    if (f.step === 'name') {
      if (!text || text.length > 32) return ctx.reply('Send a name up to 32 characters.');
      await setFlow(ctx.from.id, 'symbol', { ...d, name: text }); return ctx.reply('Ticker?');
    }
    if (f.step === 'symbol') {
      const s = text.replace(/^\$/, '').toUpperCase();
      if (!/^[A-Z0-9]{1,10}$/.test(s)) return ctx.reply('Send a ticker, letters and numbers, up to 10.');
      await setFlow(ctx.from.id, 'description', { ...d, symbol: s }); return ctx.reply('Short description of what your agent does. Send /skip to leave it empty.');
    }
    if (f.step === 'description') {
      const desc = text === '/skip' ? '' : text.slice(0, 500);
      await setFlow(ctx.from.id, 'image', { ...d, description: desc }); return ctx.reply('Now send the coin image.');
    }
    if (f.step === 'image') {
      const photo = ctx.message.photo?.at(-1) || (ctx.message.document?.mime_type?.startsWith('image/') ? ctx.message.document : null);
      if (!photo) return ctx.reply('Send the image as a photo or an image file.');
      if (photo.file_size && photo.file_size > 4 * 1024 * 1024) return ctx.reply('Image must be under 4MB.');
      try {
        const link = await ctx.telegram.getFileLink(photo.file_id);
        const buf = Buffer.from(await (await fetch(link, { signal: AbortSignal.timeout(20000) })).arrayBuffer());
        const { imageId } = await storeImage(buf);
        return finishLaunch(ctx, { ...d, imageId });
      } catch (e) { return ctx.reply(e.message?.includes('png') ? 'Image must be png, jpeg, gif or webp.' : 'Could not read that image, send it again.'); }
    }
    return next();
  });
  b.catch((e) => console.error(`tg: ${e.message}`));
}

export function telegramRouter() {
  const r = express.Router();
  const tok = TOKEN();
  if (!tok) return r;
  const hookPath = `/tg/${crypto.createHash('sha256').update(tok).digest('hex').slice(0, 24)}`;
  const secret = crypto.createHash('sha256').update(`secret:${tok}`).digest('hex').slice(0, 48);
  bot = new Telegraf(tok);
  wire(bot);
  r.post(hookPath, express.json(), (req, res) => {
    if (req.get('x-telegram-bot-api-secret-token') !== secret) return res.status(401).end();
    bot.handleUpdate(req.body, res).catch((e) => { console.error(`tg update: ${e.message}`); if (!res.headersSent) res.status(200).end(); });
  });
  setTimeout(async () => {
    try {
      const me = await bot.telegram.getMe(); botName = me.username;
      await bot.telegram.setWebhook(`${base()}${hookPath}`, { secret_token: secret, allowed_updates: ['message', 'callback_query'], drop_pending_updates: true });
      await bot.telegram.setMyCommands([{ command: 'coin', description: 'Price, burns and agent risk check' }, { command: 'launch', description: 'Launch your agent’s coin' }, { command: 'burns', description: 'Total burned' }]);
      console.log(`Telegram bot @${botName} live${CHANNEL() ? `, posting to ${CHANNEL()}` : ', set TELEGRAM_CHANNEL to post the live feed'}`);
    } catch (e) { console.error(`tg setup: ${e.message}`); }
    if (!CHANNEL()) return;
    const loop = (fn, ms) => { const run = () => fn().catch((e) => console.error(`tg feed: ${e.message}`)).finally(() => setTimeout(run, ms)); setTimeout(run, 5000); };
    loop(feedLaunches, 30_000);
    loop(feedMilestones, 120_000);
    loop(feedBigBuys, 60_000);
  }, 4000);
  return r;
}

export const _test = { wire, riskCheck, findCoin, coinCard, burnedOf, feedLaunches, feedMilestones, feedBigBuys, setBot: (b) => { bot = b; }, setSince: (t) => { startedAt = t; }, setName: (n) => { botName = n; } };
