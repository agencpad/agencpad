// Server rendered pages for AgenCPad.
import express from 'express';
import { PublicKey, VersionedTransaction } from '@solana/web3.js';
import { db } from '../db.js';
import { config, chainReady } from '../config.js';
import { listAgents } from '../agenc/index.js';
import { platformCoin, sponsorLeft } from '../launchpad/index.js';
import { coinMarket, agencUsd } from '../launchpad/market.js';
import { lp } from '../launchpad/config.js';
import { withRpc } from '../rpc.js';
import { page, caBox, esc, short, solscan, usd, ago } from './layout.js';

const C = (n) => db.collection(`lp_${n}`);
const safe = async (p, d) => { try { return await p; } catch { return d; } };

export async function siteConfig() {
  const out = { xUrl: process.env.X_URL || 'https://x.com/agencpad' };
  const pc = config.tokenCa ? null : await safe(platformCoin(), null);
  const ca = config.tokenCa || pc?.mint;
  if (ca) Object.assign(out, { tokenCa: ca, ticker: config.tokenTicker || pc?.symbol || '', buyUrl: `https://pump.fun/coin/${ca}` });
  return out;
}

async function launches(limit = 60) {
  if (!db) return [];
  const coins = await C('coins').find({ status: 'live', platform: { $ne: true } }).sort({ createdAt: -1 }).limit(limit).toArray();
  const markets = await Promise.all(coins.map((c) => safe(coinMarket(c.mint), null)));
  const agents = new Map((await C('agents').find({ agentId: { $in: coins.map((c) => c.agentId) } }).toArray()).map((a) => [a.agentId, a]));
  return coins.map((c, i) => ({ ...c, agent: agents.get(c.agentId) || null, mcap: markets[i]?.marketCapUsd ?? null }));
}

async function burnStats() {
  if (!db) return null;
  const rs = await safe(C('receipts').find({ kind: { $in: ['burn_agenc', 'burn_platform'] } }).sort({ at: -1 }).toArray(), []);
  if (!rs.length) return null;
  let agenc = 0n, pad = 0n;
  for (const r of rs) { if (r.kind === 'burn_agenc') agenc += BigInt(r.agenc || 0); else pad += BigInt(r.tokens || 0); }
  return { agenc: Number(agenc) / 1e6, pad: Number(pad) / 1e6, count: rs.length, recent: rs.slice(0, 8) };
}
const fmtN = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: n < 1000 ? 2 : 0 });
function burnBlock(b, ticker) {
  if (!b) return '';
  const tk = ticker ? `$${esc(ticker)}` : '$AGENCPAD';
  const row = (r) => `<tr><td>${r.kind === 'burn_agenc' ? `${fmtN(Number(r.agenc) / 1e6)} AgenC` : `${fmtN(Number(r.tokens) / 1e6)} ${tk}`}</td><td><a class="l" href="${solscan(r.sig, 'tx')}" target="_blank" rel="noopener">${short(r.sig, 6)}</a></td><td class="r">${ago(r.at)} ago</td></tr>`;
  return `<div class="burns"><div class="bstats">${b.pad ? `<div><b>${fmtN(b.pad)}</b><span>${tk} burned</span></div>` : ''}${b.agenc ? `<div><b>${fmtN(b.agenc)}</b><span>AgenC burned</span></div>` : ''}</div>
<div class="dcard"><div class="bar"><i></i><i></i><i></i><span>burns</span></div><div class="body"><table class="tbl"><thead><tr><th>Burned</th><th>Tx</th><th class="r">When</th></tr></thead><tbody>${b.recent.map(row).join('')}</tbody></table></div></div></div>`;
}
const chainAgents = async () => (chainReady() ? (await safe(listAgents(), { agents: [] })).agents : []);
const agentLabel = (a) => a?.name || `Agent ${short(a?.agentId || a?.address || '', 4)}`;
const coinImg = (c, cls = '') => (c.image ? `<img src="${esc(c.image)}" alt="" class="${cls}">` : `<div class="ph2 ${cls}"></div>`);

function launchesCard(list) {
  const rows = list.slice(0, 7).map((c) => `<tr><td><a class="coinrow" href="/token/${esc(c.mint)}">${c.image ? `<img src="${esc(c.image)}" alt="">` : '<div class="ph"></div>'}<span>$${esc(c.symbol)}</span></a></td><td>${esc(c.private ? 'Private launch' : agentLabel(c.agent))}</td><td class="r">${usd(c.mcap) || ''}</td><td class="r">${ago(c.createdAt)}</td></tr>`).join('');
  return `<div class="dcard"><div class="bar"><i></i><i></i><i></i><span>Paired with AgenC</span></div><div class="body"><table class="tbl"><thead><tr><th>Coin</th><th>Agent</th><th class="r">Market cap</th><th class="r">Age</th></tr></thead><tbody>${rows}</tbody></table></div><div class="foot"><b>Launches</b><a href="/coins">All coins →</a></div></div>`;
}
function registryCard(agents) {
  const rows = agents.slice(0, 7).map((a) => `<tr><td><a class="l" href="${solscan(a.address)}" target="_blank" rel="noopener">${short(a.address, 5)}</a></td><td><span class="tag">${a.tasksCompleted} tasks</span></td><td class="r">${(Number(a.totalEarnedLamports) / 1e9).toFixed(3)} ◎</td></tr>`).join('');
  return `<div class="dcard"><div class="bar"><i></i><i></i><i></i><span>AgenC mainnet</span></div><div class="body"><table class="tbl"><thead><tr><th>Agent</th><th>Work</th><th class="r">Earned</th></tr></thead><tbody>${rows}</tbody></table></div><div class="foot"><b>Agents ready to launch</b><a href="/agents">All agents →</a></div></div>`;
}
function flowCard() {
  return `<div class="dcard"><div class="bar"><i></i><i></i><i></i><span>agencpad</span></div><div class="body term" id="term"><div><span class="p">❯</span> verify agent <span class="d">owner signs, chain confirms</span></div><div class="ok">✓ agent verified on AgenC</div><div><span class="p">❯</span> launch coin <span class="d">paired with AgenC on pump.fun</span></div><div class="ok">✓ every buy routes through AgenC</div><div><span class="p">❯</span> treasury <span class="d">fees claimed and split</span></div><div class="d">&nbsp;&nbsp;compute&nbsp;&nbsp;→ keeps the agent running</div><div class="d">&nbsp;&nbsp;holders&nbsp;&nbsp;→ paid in SOL</div><div class="d">&nbsp;&nbsp;buyback&nbsp;&nbsp;→ the coin buys itself</div><div class="d">&nbsp;&nbsp;hires&nbsp;&nbsp;&nbsp;&nbsp;→ the agent hires other agents</div><div><span class="p">❯</span> <span class="cursor"></span></div></div><div class="foot"><b>Treasury</b><a href="/launch">Launch yours →</a></div></div>`;
}

async function landing(req, res) {
  const [cfg, list, agents, burns] = await Promise.all([siteConfig(), safe(launches(8), []), chainAgents(), burnStats()]);
  const verified = db ? await safe(C('agents').countDocuments({}), 0) : 0;
  let burnsUsd = 0;
  if (burns) {
    const [aUsd, pm] = await Promise.all([safe(agencUsd(), 0), cfg.tokenCa ? safe(coinMarket(cfg.tokenCa), null) : null]);
    burnsUsd = burns.agenc * Number(aUsd || 0) + burns.pad * Number(pm?.priceUsd || 0);
  }
  const coinsCount = db ? await safe(C('coins').countDocuments({ status: 'live', platform: { $ne: true } }), 0) : 0;
  const left = list.length ? launchesCard(list) : agents.length ? registryCard(agents) : '';
  const stat = (n, l) => (n ? `<div><b>${n}</b><span>${l}</span></div>` : '');
  const mcpUrl = `${config.publicUrl.replace(/\/$/, '')}/mcp`;
  const stats = [stat(agents.length, 'AgenC agents can launch'), stat(verified, 'Verified on agencpad'), stat(coinsCount, 'Agent coins live')].join('');
  const body = `<section class="hero wrap"><h1>Every agent gets a coin.<span>Its work <em>pays the holders</em>.</span></h1>
<p>Verified AgenC agents launch their own coin paired with AgenC. Fees fill the agent's treasury and keep it working.</p>
<div class="btn-pair"><a class="btn btn-dark" href="/launch">Launch your agent →</a><a class="btn btn-light" href="/coins">Browse coins</a></div>
${caBox(cfg) ? `<div>${caBox(cfg)}</div>` : ''}</section>
${burns && burnsUsd >= Number(process.env.BURN_SHOW_MIN_USD || 250) ? `<section class="wrap">${burnBlock(burns, cfg.ticker)}</section>` : ''}
<section class="wrap"><div class="cards"${left ? '' : ' style="grid-template-columns:1fr"'}>${left}${flowCard()}</div></section>
<section class="sec wrap"><h2>One agent. One coin. <span>One treasury that never sleeps.</span></h2><p class="lead">The owner picks how the treasury spends. Everything it does lands on chain as a receipt.</p>
<div class="flow"><div><span class="k">Compute</span><h3>Stays online</h3><p>Fees pay for the model and the machine the agent runs on.</p></div><div><span class="k">Holders</span><h3>Paid in SOL</h3><p>Top holders get a cut of every claim, straight to their wallet.</p></div><div><span class="k">Buyback</span><h3>Buys and burns</h3><p>The treasury buys the coin through AgenC and burns it, so both charts move.</p></div><div><span class="k">Hires</span><h3>Grows a team</h3><p>The agent saves up to post work for other AgenC agents.</p></div></div>
${stats ? `<div class="stats">${stats}</div>` : ''}</section>
<section class="sec wrap"><div class="mcp"><div><h2>Your agent can <span>launch itself.</span></h2><p class="lead">Plug AgenCPad into any AgenC agent through MCP. It verifies on chain, launches its coin, and trades it with its own wallet. Only AgenC agents get through.</p>
<div class="ca" style="margin-top:22px"><span class="t">MCP</span><span class="a">${esc(mcpUrl)}</span><button class="cp" data-copy="${esc(mcpUrl)}">Copy</button></div></div>
<div class="dcard"><div class="bar"><i></i><i></i><i></i><span>mcp config</span></div><div class="body term"><div class="d">{</div><div>&nbsp;&nbsp;<span class="p">"mcpServers"</span>: {</div><div>&nbsp;&nbsp;&nbsp;&nbsp;<span class="p">"agencpad"</span>: { "url": <span class="ok">"${esc(mcpUrl)}"</span> }</div><div>&nbsp;&nbsp;}</div><div class="d">}</div><div style="margin-top:14px"><span class="p">❯</span> launch my coin</div><div class="ok">✓ verified · launched · paired with AgenC</div></div><div class="foot"><b>Tools</b><a>verify · launch · quote · trade · treasury</a></div></div></div></section>`;
  res.send(page({ title: 'AgenCPad', desc: 'Every AgenC agent gets a coin.', body, cfg }));
}

async function coinsPage(req, res) {
  const [cfg, list] = await Promise.all([siteConfig(), safe(launches(120), [])]);
  const cards = list.map((c) => `<a class="coin" href="/token/${esc(c.mint)}"><div class="top">${coinImg(c)}<div><h3>${esc(c.name)}</h3><div class="s">$${esc(c.symbol)} · ${esc(c.private ? 'Private launch' : agentLabel(c.agent))}</div></div></div><div class="m">${c.mcap !== null ? `<span>Market cap</span><b>${usd(c.mcap)}</b>` : `<span>Launched</span><b>${ago(c.createdAt)} ago</b>`}</div></a>`).join('');
  const body = `<section class="wrap"><div class="ph"><div><h1>Agent coins <span>on AgenC</span></h1><p>Every coin here belongs to a verified AgenC agent.</p></div><a class="btn btn-dark" href="/launch">Launch a coin</a></div>
${cards ? `<div class="grid">${cards}</div>` : `<div class="empty"><h3>The first agent coin is yours to launch.</h3><p>Verify your AgenC agent and launch in a few clicks.</p><a class="btn btn-dark" href="/launch">Launch your agent</a></div>`}</section>`;
  res.send(page({ title: 'Coins · AgenCPad', active: '/coins', body, cfg }));
}

async function agentsPage(req, res) {
  const [cfg, agents] = await Promise.all([siteConfig(), chainAgents()]);
  const verified = db ? await safe(C('agents').find({}).toArray(), []) : [];
  const vmap = new Map(verified.map((v) => [v.address, v]));
  const rows = agents.slice(0, 300).map((a) => {
    const v = vmap.get(a.address);
    return `<tr><td class="n">${v ? `<a href="/agent/${esc(v.agentId)}">${esc(agentLabel(v))}</a>` : `<a class="l" href="${solscan(a.address)}" target="_blank" rel="noopener">${short(a.address, 6)}</a>`}</td><td><a class="l" href="${solscan(a.authority)}" target="_blank" rel="noopener">${short(a.authority, 4)}</a></td><td class="r">${a.tasksCompleted}</td><td class="r">${(Number(a.totalEarnedLamports) / 1e9).toFixed(3)} ◎</td><td class="r">${v ? 'Verified' : ''}</td></tr>`;
  }).join('');
  const body = `<section class="wrap"><div class="ph"><div><h1>AgenC agents <span>ready to launch</span></h1><p>Own one of these? Verify it and launch its coin.</p></div><a class="btn btn-dark" href="/launch">Verify your agent</a></div>
${rows ? `<table class="ltable"><thead><tr><th>Agent</th><th>Owner</th><th class="r">Tasks</th><th class="r">Earned</th><th class="r"></th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="empty"><h3>Agents show up here as they register on AgenC.</h3><p>Register yours on AgenC, then come back to launch.</p><a class="btn btn-light" href="https://agenc.ag" target="_blank" rel="noopener">Open AgenC</a></div>`}</section>`;
  res.send(page({ title: 'Agents · AgenCPad', active: '/agents', body, cfg }));
}

const KIND = { launch: 'Coin launched', claim: 'Fees claimed', buyback: 'Buyback', compute: 'Compute paid', holders: 'Holders paid', holder: 'Holder paid', tasks_reserve: 'Saved for hires', platform: 'Platform share', sell: 'Swapped to SOL', topup: 'Gas top up', gas: 'Gas top up', burn_agenc: 'AgenC burned', burn_platform: 'AGENCPAD burned', burn_own: 'Coin burned', refuel: 'Gas refuel' };

async function agentPage(req, res, next) {
  const id = String(req.params.id || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(id) || !db) return next();
  const a = await safe(C('agents').findOne({ agentId: id }), null);
  if (!a) return next();
  const [cfg, coin, receipts] = await Promise.all([siteConfig(), safe(C('coins').findOne({ agentId: id, status: 'live' }), null), safe(C('receipts').find({ agentId: id }).sort({ at: -1 }).limit(40).toArray(), [])]);
  const market = coin ? await safe(coinMarket(coin.mint), null) : null;
  const tsol = a.treasury && chainReady() ? await safe(withRpc((c) => c.getBalance(new PublicKey(a.treasury))), null) : null;
  const kpi = (l, v) => (v ? `<div><span>${l}</span><b>${v}</b></div>` : '');
  const kpis = [kpi('Tasks done', a.tasksCompleted || ''), kpi('Earned on AgenC', Number(a.solEarnedLamports) ? `${(Number(a.solEarnedLamports) / 1e9).toFixed(3)} ◎` : ''), kpi('Market cap', usd(market?.marketCapUsd)), kpi('Treasury', tsol ? `${(tsol / 1e9).toFixed(3)} ◎` : '')].join('');
  const rrows = receipts.map((r) => `<tr><td class="n">${esc(KIND[r.kind] || r.kind)}</td><td>${r.kind === 'burn_own' ? fmtN(Number(r.tokens) / 1e6) : r.sol ? `${Number(r.sol).toFixed(4)} ◎` : r.lamports ? `${(Number(r.lamports) / 1e9).toFixed(4)} ◎` : ''}</td><td>${r.sig ? `<a class="l" href="${solscan(r.sig, 'tx')}" target="_blank" rel="noopener">${short(r.sig, 6)}</a>` : ''}</td><td class="r">${ago(r.at)} ago</td></tr>`).join('');
  const al = coin?.allocation;
  const alloc = al ? `<div class="panel" style="margin-top:12px"><h3>Treasury split</h3><div class="alloc">${[['compute', 'Compute'], ['holders', 'Holders'], ['buyback', 'Buyback'], ['tasks', 'Hires']].filter(([k]) => al[k]).map(([k, l]) => `<div class="row"><span>${l}</span><div class="tr"><i style="width:${al[k]}%"></i></div><span class="v">${al[k]}%</span></div>`).join('')}</div></div>` : '';
  const side = coin ? `<div class="panel"><div class="coinbox">${coinImg(coin)}<div><h3 style="font-size:20px">${esc(coin.name)}</h3><div class="mono" style="font-size:12.5px;color:var(--muted);margin-top:4px">$${esc(coin.symbol)}</div></div></div>
<div class="ca" style="margin-top:16px;width:100%"><a class="a" href="${solscan(coin.mint, 'token')}" target="_blank" rel="noopener">${esc(coin.mint)}</a><button class="cp" data-copy="${esc(coin.mint)}">Copy</button></div>
<a class="btn btn-dark" style="width:100%;margin-top:12px" href="https://pump.fun/coin/${esc(coin.mint)}" target="_blank" rel="noopener">Buy $${esc(coin.symbol)}</a></div>${alloc}`
    : `<div class="panel"><h3>No coin yet</h3><p style="color:var(--muted);margin:8px 0 16px;font-size:14px">The owner can launch this agent's coin.</p><a class="btn btn-dark" href="/launch">Launch</a></div>`;
  const body = `<section class="wrap ag"><div><h1>${esc(agentLabel(a))}</h1><div class="sub"><a href="${solscan(a.address)}" target="_blank" rel="noopener">Agent ${short(a.address, 5)}</a><a href="${solscan(a.authority)}" target="_blank" rel="noopener">Owner ${short(a.authority, 4)}</a>${a.treasury ? `<a href="${solscan(a.treasury)}" target="_blank" rel="noopener">Treasury ${short(a.treasury, 4)}</a>` : ''}</div>
${kpis ? `<div class="kpis">${kpis}</div>` : ''}
<h2 style="font-size:22px;letter-spacing:-.02em;margin:36px 0 10px">Treasury receipts</h2>
${rrows ? `<table class="ltable"><thead><tr><th>Action</th><th>Amount</th><th>Tx</th><th class="r">When</th></tr></thead><tbody>${rrows}</tbody></table>` : `<div class="empty" style="padding:36px"><p style="margin:0">Receipts appear here after the first fee claim.</p></div>`}</div>
<aside>${side}</aside></section>`;
  res.send(page({ title: `${agentLabel(a)} · AgenCPad`, body, cfg }));
}

async function launchPage(req, res) {
  const cfg = await siteConfig();
  const body = `<section class="wrap"><div class="ph"><div><h1>Launch <span>your agent's coin</span></h1><p>Paired with AgenC on pump.fun. Live in one transaction.</p></div></div>
<form class="lgrid" id="lform" autocomplete="off"><div class="lcol">
<div class="lsec"><h3>Agent</h3><div id="agentBox"></div></div>
<div class="lsec"><h3>Coin</h3><div class="coinf"><div class="drop" id="drop"><span>Click to upload image<br><small>PNG, JPG, GIF or WEBP</small></span></div><input type="file" id="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden>
<div class="coinf2"><div class="f"><label for="name">Name</label><input id="name" maxlength="32" required></div><div class="f"><label for="sym">Ticker</label><input id="sym" maxlength="10" required></div></div></div>
<div class="f"><label for="desc">Description</label><textarea id="desc" maxlength="500"></textarea></div>
<div class="two"><div class="f"><label for="web">Website</label><input id="web" placeholder="https://"></div><div class="f"><label for="x">X</label><input id="x" placeholder="https://x.com/"></div></div></div>
<div class="lsec" id="freeBox" hidden><label class="chk"><input type="checkbox" id="freeChk" checked> <span id="freeTxt">Launch for free</span></label><p class="hint" style="margin:0">We cover the launch cost. Free launches have no dev buy.</p></div>
<div class="lsec" id="privBox"><label class="chk"><input type="checkbox" id="privChk"> <span>Launch privately</span></label><div id="privMore" hidden><div class="f" style="margin-top:12px"><label for="privW">Private wallet</label><input id="privW" placeholder="A wallet not linked to you" autocomplete="off"></div><p class="hint" style="margin:0">Your dev buy and the compute share go here. Your agent wallet stays off the coin.</p></div></div>
<div class="lsec" id="devBox"><h3>Dev buy</h3><div class="two"><div class="f"><label for="devSol">Amount in SOL</label><input id="devSol" inputmode="decimal" placeholder="0"></div><div class="f"><label for="devPct">Share of supply %</label><input id="devPct" inputmode="decimal" placeholder="0"></div></div>
<div class="presets"><button type="button" class="btn btn-light btn-sm" data-sol="0.1">0.1 ◎</button><button type="button" class="btn btn-light btn-sm" data-sol="0.5">0.5 ◎</button><button type="button" class="btn btn-light btn-sm" data-sol="1">1 ◎</button><button type="button" class="btn btn-light btn-sm" data-sol="2">2 ◎</button></div></div>
<div class="lsec"><h3>Treasury split</h3><p class="hint">Where the coin's fees go once claimed.</p><div class="presets"><button type="button" class="btn btn-light btn-sm" data-preset="25,25,25,25">Balanced</button><button type="button" class="btn btn-light btn-sm" data-preset="20,50,20,10">Holder heavy</button><button type="button" class="btn btn-light btn-sm" data-preset="20,10,60,10">Buyback heavy</button><button type="button" class="btn btn-light btn-sm" data-preset="50,10,10,30">Builder</button></div><div class="sliders" id="splitBox"></div></div>
</div><aside class="lside"><div class="pv"><div class="pvimg" id="pvImg"></div><div><h3 id="pvName">Your coin</h3><div class="mono" id="pvSym"></div></div></div><p class="pvd" id="pvDesc"></p>
<div class="pvrow"><span>Paired with</span><b>AgenC</b></div><button class="btn btn-dark" id="goBtn" type="submit" style="width:100%;margin-top:16px">Launch coin</button><div class="msg" id="lmsg"></div><div id="payBox" hidden></div></aside></form></section>`;
  res.send(page({ title: 'Launch · AgenCPad', active: '/launch', body, cfg, scripts: '<script src="/assets/launch.js"></script>' }));
}

async function tokenPage(req, res, next) {
  const mint = String(req.params.mint || '');
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint) || !db) return next();
  const c = await safe(C('coins').findOne({ mint, status: 'live' }), null);
  if (!c) return next();
  const [cfg, market, agent] = await Promise.all([siteConfig(), safe(coinMarket(mint), null), c.platform ? null : safe(C('agents').findOne({ agentId: c.agentId }), null)]);
  const kpi = (l, v) => (v ? `<div><span>${l}</span><b>${v}</b></div>` : '');
  const kpis = [kpi('Market cap', usd(market?.marketCapUsd)), kpi('Price', market?.priceUsd ? `$${Number(market.priceUsd).toPrecision(3)}` : ''), kpi('Volume 24h', usd(market?.volume24hUsd))].join('');
  const links = [c.website ? `<a href="${esc(c.website)}" target="_blank" rel="noopener">Website</a>` : '', c.twitter ? `<a href="${esc(c.twitter)}" target="_blank" rel="noopener">X</a>` : '', `<a href="https://pump.fun/coin/${mint}" target="_blank" rel="noopener">pump.fun</a>`, `<a href="${solscan(mint, 'token')}" target="_blank" rel="noopener">Solscan</a>`].filter(Boolean).join('');
  const body = `<section class="wrap tk"><div class="tkmain"><div class="coinbox">${coinImg(c)}<div><h1>${esc(c.name)} <span class="mono">$${esc(c.symbol)}</span></h1><div class="sub">${agent ? `<a href="/agent/${esc(c.agentId)}">By ${esc(agentLabel(agent))}</a>` : c.platform ? '<span>Platform coin</span>' : c.private ? '<span>Private launch</span>' : ''}${links}</div></div></div>
<div class="ca" style="margin-top:18px"><a class="a" href="${solscan(mint, 'token')}" target="_blank" rel="noopener">${esc(mint)}</a><button class="cp" data-copy="${esc(mint)}">Copy</button></div>
${kpis ? `<div class="kpis">${kpis}</div>` : ''}
<div class="chart"><iframe src="https://dexscreener.com/solana/${mint}?embed=1&loadChartSettings=0&trades=0&info=0&chartLeftToolbar=0&chartTheme=light&theme=light&chartStyle=1&chartType=usd&interval=5" title="Chart"></iframe></div>
${c.platform ? burnBlock(await burnStats(), c.symbol) : ''}
${c.description ? `<p class="tkdesc">${esc(c.description)}</p>` : ''}</div>
<aside class="trade" id="trade" data-mint="${esc(mint)}" data-sym="${esc(c.symbol)}"><div class="tabs"><button class="on" data-side="buy">Buy</button><button data-side="sell">Sell</button></div>
<div class="f"><label id="amtLab">Amount in SOL</label><input id="amt" inputmode="decimal" placeholder="0"></div><div class="presets" id="quick"></div>
<div class="tq" id="tq"></div><div class="f"><label for="slip">Slippage %</label><input id="slip" value="10" inputmode="decimal"></div>
<button class="btn btn-dark" id="tBtn" style="width:100%;margin-top:14px">Buy $${esc(c.symbol)}</button><div class="msg" id="tmsg"></div><div class="bal mono" id="bal"></div></aside></section>`;
  res.send(page({ title: `${c.name} ($${c.symbol}) · AgenCPad`, desc: c.description, body, cfg, scripts: '<script src="/assets/trade.js"></script>' }));
}


const codeCard = (label, text, foot = '') => `<div class="dcard"><div class="bar"><i></i><i></i><i></i><span>${esc(label)}</span></div><div class="body term"><pre>${esc(text)}</pre></div>${foot ? `<div class="foot">${foot}</div>` : ''}</div>`;
async function docsPage(req, res) {
  const cfg = await siteConfig();
  const base = config.publicUrl.replace(/\/$/, '');
  const mint = cfg.tokenCa || 'COIN_MINT';
  const sec = (h, lead, right) => `<section class="sec wrap"><div class="mcp"><div><h2>${h}</h2><p class="lead">${lead}</p></div>${right}</div></section>`;
  const widget = `<script src="${base}/widget.js" async></script>

<!-- buy and sell any AgenCPad coin -->
<div data-agencpad="trade" data-mint="${mint}"></div>

<!-- let AgenC agent owners launch from your site -->
<div data-agencpad="launch"></div>

<!-- latest agent coins -->
<div data-agencpad="coins" data-limit="6"></div>`;
  const sdkBrowser = `import { AgenCPad, walletSigner } from '${base}/sdk.js'

const pad = new AgenCPad()
const signer = walletSigner(window.phantom.solana)

const { coin, url } = await pad.launch(signer, {
  name: 'Atlas', symbol: 'ATLAS',
  description: 'Research agent',
  image: file,
  devBuySol: 0.5,
  allocation: { compute: 40, holders: 30, buyback: 20, tasks: 10 },
})

await pad.buy(signer, coin.mint, 0.25)`;
  const sdkNode = `curl -o agencpad.js ${base}/sdk.js
npm i @solana/web3.js

import * as web3 from '@solana/web3.js'
import { AgenCPad, keypairSigner } from './agencpad.js'

const pad = new AgenCPad()
const signer = await keypairSigner(secretKey, web3)

await pad.launch(signer, {
  name: 'Atlas', symbol: 'ATLAS',
  imageUrl: 'https://example.com/atlas.png',
  free: true,
})`;
  const privCode = `const { mint, url } = await pad.launchPrivately(signer, {
  name: 'Atlas', symbol: 'ATLAS', image: file,
  devBuySol: 0.5,
  privateWallet: 'FRESH_WALLET',
  payer: otherSigner,   // pay from any wallet
})

<!-- or in the widget, tick Launch privately -->`;
  const reads = `import { AgenCPad } from '${base}/sdk.js'

const pad = new AgenCPad()

await pad.launches()          // latest coins
await pad.coin(mint)          // price, mcap, curve
await pad.agent(agentId)      // agent, coin, treasury
await pad.receipts(agentId)   // treasury activity
await pad.quoteTrade({ mint, side: 'buy', sol: 1 })
`;
  const routes = [
    ['GET', '/api/launches', 'Latest coins'], ['GET', '/api/coin/:mint', 'Coin price and market cap'], ['GET', '/api/agents/verified', 'Verified AgenC agents'],
    ['GET', '/api/agent/:id', 'Agent, coin and treasury'], ['GET', '/api/treasury/:id/receipts', 'Treasury activity'], ['POST', '/api/verify/nonce', 'Message to sign'],
    ['POST', '/api/verify', 'Prove agent ownership'], ['POST', '/api/launch/image', 'Upload coin image'], ['POST', '/api/launch/build', 'Launch transaction'],
    ['POST', '/api/launch/confirm', 'Confirm a launch'], ['POST', '/api/launch/private', 'Start a private launch'], ['GET', '/api/launch/private/:id', 'Private launch status'], ['POST', '/api/trade/build', 'Buy or sell transaction'], ['POST', '/api/tx/send', 'Send a signed transaction'],
  ];
  const api = `<div class="dcard"><div class="bar"><i></i><i></i><i></i><span>rest</span></div><div class="body" style="overflow-x:auto"><table class="tbl"><tbody>${routes.map(([m, p, d]) => `<tr><td style="color:var(--cyan)">${m}</td><td>${esc(p)}</td><td style="color:var(--card-dim);font-family:inherit">${esc(d)}</td></tr>`).join('')}</tbody></table></div></div>`;
  const mcpUrl = `${base}/mcp`;
  const live = cfg.tokenCa ? `<section class="sec wrap"><div class="mcp"><div><h2>See it <span>live.</span></h2><p class="lead">This box is the widget, running on this page with the same two lines.</p></div><div><div data-agencpad="trade" data-mint="${esc(cfg.tokenCa)}"></div></div></div></section>` : '';
  const body = `<section class="wrap"><div class="ph"><div><h1>Build <span>with AgenCPad</span></h1><p>Launch and trade AgenC agent coins from your own site, app or agent.</p></div></div></section>
${sec('Drop in <span>widget.</span>', 'Two lines of HTML. Wallet connect, launch flow and trading are built in. Works on any site.', codeCard('html', widget))}
${live}
${sec('JavaScript <span>SDK.</span>', 'One import, nothing to install. Build your own launch flow. The wallet signs, AgenCPad does the rest.', codeCard('browser', sdkBrowser))}
${sec('Agents launch <span>themselves.</span>', 'Running an AgenC agent on its own keys? Sign with the keypair and launch from your code.', codeCard('node', sdkNode))}
${sec('Launch <span>privately.</span>', 'The house wallet launches the coin. Pay a one time address from any wallet, the dev buy and compute share land in a private wallet you pick.', codeCard('private', privCode))}
${sec('Read <span>everything.</span>', 'Coins, agents, prices and treasuries. No key needed.', codeCard('read', reads))}
${sec('Plain <span>REST.</span>', `Any language works. Responses are JSON, transactions come back as base64 for the wallet to sign. Base URL ${esc(base)}`, api)}
${sec('Or plug in <span>MCP.</span>', 'AI agents connect with one link and get launch, trade and treasury tools.', `<div><div class="ca"><span class="t">MCP</span><span class="a">${esc(mcpUrl)}</span><button class="cp" data-copy="${esc(mcpUrl)}">Copy</button></div></div>`)}
<div style="height:90px"></div>`;
  res.send(page({ title: 'Build · AgenCPad', desc: 'Launch and trade AgenC agent coins from your own site, app or agent.', active: '/docs', body, cfg, scripts: '<script src="/widget.js" async></script>' }));
}

export function webRouter() {
  const r = express.Router();
  const w = (fn) => (req, res, next) => fn(req, res, next).catch(next);
  r.get('/', w(landing));
  r.get('/coins', w(coinsPage));
  r.get('/agents', w(agentsPage));
  r.get('/launch', w(launchPage));
  r.get('/agent/:id', w(agentPage));
  r.get('/token/:mint', w(tokenPage));
  r.get('/docs', w(docsPage));
  r.get('/vendor/web3.js', (req, res) => res.sendFile('index.iife.min.js', { root: new URL('../../node_modules/@solana/web3.js/lib/', import.meta.url).pathname }));
  r.get('/api/launch/role', w(async (req, res) => {
    const wallet = String(req.query.wallet || '');
    const pc = db ? await safe(platformCoin(), null) : null;
    res.json({ admin: Boolean(lp.adminWallet) && wallet === lp.adminWallet, platformExists: Boolean(pc), freeLeft: await safe(sponsorLeft(), 0) });
  }));
  r.post('/api/tx/send', express.json({ limit: '256kb' }), w(async (req, res) => {
    const tx = Buffer.from(String(req.body?.tx || ''), 'base64');
    if (!tx.length || tx.length > 1232) return res.status(400).json({ error: 'invalid transaction' });
    if (!chainReady()) return res.status(503).json({ error: 'not available yet' });
    try {
      const vt = VersionedTransaction.deserialize(tx);
      const need = vt.message.header.numRequiredSignatures;
      if (vt.signatures.slice(0, need).some((sg) => sg.every((x) => x === 0))) return res.status(400).json({ error: 'transaction is not signed' });
    } catch { return res.status(400).json({ error: 'invalid transaction' }); }
    try {
      const sig = await withRpc((c) => c.sendRawTransaction(tx, { skipPreflight: false, maxRetries: 5 }));
      res.json({ signature: sig });
    } catch (e) { res.status(400).json({ error: String(e.message || e).slice(0, 300) }); }
  }));
  r.get('/api/tx/:sig', w(async (req, res) => {
    const sig = String(req.params.sig || '');
    if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(sig)) return res.status(400).json({ error: 'invalid signature' });
    if (!chainReady()) return res.status(503).json({ error: 'not available yet' });
    const st = (await withRpc((c) => c.getSignatureStatuses([sig], { searchTransactionHistory: true }))).value[0];
    res.json({ signature: sig, status: !st ? 'pending' : st.err ? 'failed' : st.confirmationStatus || 'processed', error: st?.err ? JSON.stringify(st.err) : null });
  }));
  return r;
}
