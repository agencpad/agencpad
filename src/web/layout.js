// Shared HTML layout for server rendered pages.
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const short = (a, n = 4) => (a && a.length > n * 2 + 1 ? `${a.slice(0, n)}…${a.slice(-n)}` : a || '');
export const solscan = (a, kind = 'account') => `https://solscan.io/${kind}/${a}`;
export const usd = (n) => {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return null;
  const v = Number(n);
  if (v <= 0) return null;
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return `$${v.toFixed(0)}`;
};
export const ago = (d) => {
  const s = Math.max(1, Math.floor((Date.now() - new Date(d).getTime()) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
};

export const LOGO = `<svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><rect x="1.5" y="1.5" width="29" height="29" rx="7" stroke="currentColor" stroke-width="3"/><path d="M9 22.5 16 9l7 13.5" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><path d="M12 18h8" stroke="currentColor" stroke-width="3"/><rect x="14.5" y="22" width="3" height="3" fill="#48c8ef"/></svg>`;

export function caBox(cfg) {
  if (!cfg?.tokenCa) return '';
  const t = cfg.ticker ? `$${esc(cfg.ticker)}` : '';
  return `<div class="ca">${t ? `<span class="t">${t}</span>` : ''}<a class="a" href="${solscan(cfg.tokenCa, 'token')}" target="_blank" rel="noopener">${esc(cfg.tokenCa)}</a><button class="cp" data-copy="${esc(cfg.tokenCa)}">Copy</button></div>`;
}

export function page({ title, desc, active = '', body, cfg = {}, scripts = '' }) {
  const buy = cfg.tokenCa ? `<a class="btn btn-dark btn-sm" href="${esc(cfg.buyUrl)}" target="_blank" rel="noopener">Buy ${cfg.ticker ? `$${esc(cfg.ticker)}` : ''}</a>` : `<a class="btn btn-dark btn-sm" href="/launch">Launch</a>`;
  const nav = (href, label) => `<a href="${href}"${active === href ? ' class="on"' : ''}>${label}</a>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(desc || 'Every AgenC agent gets a coin.')}">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc || 'Every AgenC agent gets a coin.')}">
<link rel="icon" href="/assets/icon.svg"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/site.css"></head><body>
<header class="hdr"><div class="wrap"><a class="brand" href="/">${LOGO}<span><b>agenc</b>pad</span></a>
<nav class="nav">${nav('/launch', 'Launch')}${nav('/coins', 'Coins')}${nav('/agents', 'Agents')}${nav('/screener', 'Screener')}${nav('/docs', 'Build')}<a href="https://agenc.ag" target="_blank" rel="noopener">AgenC</a></nav>
<div class="sp"></div><div id="walletSlot"></div>${buy}</div></header>
<main>${body}</main>
<footer class="ftr"><div class="wrap"><a class="brand" href="/">${LOGO}<span><b>agenc</b>pad</span></a>
<nav><a href="/launch">Launch</a><a href="/coins">Coins</a><a href="/agents">Agents</a><a href="/screener">Screener</a><a href="/docs">Build</a><a href="https://agenc.ag" target="_blank" rel="noopener">AgenC</a>${cfg.xUrl ? `<a href="${esc(cfg.xUrl)}" target="_blank" rel="noopener">X</a>` : ''}</nav>
<div class="sp"></div>${cfg.tokenCa ? `<div class="fca">CA <a href="${solscan(cfg.tokenCa, 'token')}" target="_blank" rel="noopener">${esc(cfg.tokenCa)}</a></div>` : ''}</div></footer>
<script>document.addEventListener('click',e=>{const b=e.target.closest('[data-copy]');if(!b)return;navigator.clipboard.writeText(b.dataset.copy).then(()=>{const t=b.textContent;b.textContent='Copied';setTimeout(()=>b.textContent=t,1200)})});</script>
<script src="/vendor/web3.js"></script><script src="/assets/wallet.js"></script>${scripts}</body></html>`;
}
