// AgenCPad widget. Drop on any site:
//   <script src="https://agencpad.lol/widget.js" async></script>
//   <div data-agencpad="trade" data-mint="MINT"></div>
//   <div data-agencpad="launch"></div>
//   <div data-agencpad="coins" data-limit="6"></div>
(() => {
  if (window.AgenCPadWidget) return;
  const SRC = document.currentScript?.src || 'https://agencpad.lol/widget.js';
  const ORIGIN = new URL(SRC).origin;

  let sdkP, web3P, padP;
  const sdk = () => (sdkP ||= import(`${ORIGIN}/sdk.js`));
  const pad = () => (padP ||= sdk().then((m) => new m.AgenCPad({ baseUrl: ORIGIN })));
  const web3 = () => (web3P ||= window.solanaWeb3 ? Promise.resolve(window.solanaWeb3) : new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = `${ORIGIN}/vendor/web3.js`; s.async = true;
    s.onload = () => res(window.solanaWeb3); s.onerror = () => rej(new Error('Could not load wallet tools')); document.head.appendChild(s);
  }));

  if (!document.querySelector('link[data-agencpad-font]')) {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.dataset.agencpadFont = '1';
    l.href = 'https://fonts.googleapis.com/css2?family=Archivo:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500&display=swap';
    document.head.appendChild(l);
  }

  // ---- shared wallet ----
  const PROVIDERS = [
    { id: 'phantom', name: 'Phantom', get: () => window.phantom?.solana || (window.solana?.isPhantom ? window.solana : null), url: 'https://phantom.app' },
    { id: 'solflare', name: 'Solflare', get: () => (window.solflare?.isSolflare ? window.solflare : null), url: 'https://solflare.com' },
    { id: 'backpack', name: 'Backpack', get: () => window.backpack?.solana || null, url: 'https://backpack.app' },
  ];
  const subs = new Set();
  const W = {
    provider: null, pubkey: null,
    on(fn) { subs.add(fn); return () => subs.delete(fn); },
    emit() { subs.forEach((f) => { try { f(); } catch {} }); },
    async connect(id) {
      const p = PROVIDERS.find((x) => x.id === id); const prov = p.get();
      if (!prov) { window.open(p.url, '_blank', 'noopener'); return false; }
      const r = await prov.connect();
      const pk = (r?.publicKey || prov.publicKey)?.toString();
      if (!pk) throw new Error('Wallet did not connect');
      W.provider = prov; W.pubkey = pk;
      prov.on?.('accountChanged', (k) => { W.pubkey = k ? k.toString() : null; if (!k) W.provider = null; W.emit(); });
      prov.on?.('disconnect', () => { W.provider = null; W.pubkey = null; W.emit(); });
      W.emit(); return true;
    },
    async disconnect() { try { await W.provider?.disconnect?.(); } catch {} W.provider = null; W.pubkey = null; W.emit(); },
    async signer() { const [m, w3] = await Promise.all([sdk(), web3()]); return m.walletSigner(W.provider, w3); },
  };

  const cap = (t) => { t = String(t || ''); return t.charAt(0).toUpperCase() + t.slice(1); };
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '');
  const usd = (n) => { const v = Number(n); if (!(v > 0)) return ''; if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`; if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`; if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}K`; return `$${v.toFixed(0)}`; };
  const fmt = (n) => Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
  const img = (src) => (src ? (src.startsWith('http') ? src : ORIGIN + src) : '');
  const LOGO = '<svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><rect x="1.5" y="1.5" width="29" height="29" rx="7" stroke="currentColor" stroke-width="3"/><path d="M9 22.5 16 9l7 13.5" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><path d="M12 18h8" stroke="currentColor" stroke-width="3"/><rect x="14.5" y="22" width="3" height="3" fill="#48c8ef"/></svg>';

  const CSS = `
:host{all:initial;display:block;font-family:Archivo,Inter,system-ui,sans-serif;color:#0a0a0a;-webkit-font-smoothing:antialiased}
*{box-sizing:border-box;margin:0;font-family:inherit}
.box{background:#fff;border:1px solid #e6e6e8;border-radius:14px;padding:18px;max-width:440px;width:100%}
.hd{display:flex;align-items:center;gap:12px;margin-bottom:14px}
.av{width:44px;height:44px;border-radius:10px;background:#f2f2f3;flex:none;overflow:hidden}
.av img{width:100%;height:100%;object-fit:cover}
.hd b{display:block;font-size:16px;font-weight:700;letter-spacing:-.01em}
.hd small{font-family:'IBM Plex Mono',monospace;font-size:12px;color:#6b6b72}
.hd .mc{margin-left:auto;text-align:right}
.hd .mc b{font-size:15px}
.tabs{display:grid;grid-template-columns:1fr 1fr;background:#f2f2f3;border-radius:9px;padding:3px;margin-bottom:12px}
.tabs button{border:0;background:none;padding:8px;border-radius:7px;font-weight:600;font-size:14px;cursor:pointer;color:#6b6b72}
.tabs button.on{background:#fff;color:#0a0a0a;box-shadow:0 1px 2px rgba(0,0,0,.08)}
label{display:block;font-size:12.5px;color:#6b6b72;margin:12px 0 6px}
input,textarea{width:100%;border:1px solid #e0e0e3;border-radius:9px;padding:10px 12px;font-size:14.5px;background:#fff;color:#0a0a0a;outline:none}
input:focus,textarea:focus{border-color:#48c8ef}
textarea{resize:vertical;min-height:64px}
.row{display:flex;gap:8px}.row>*{flex:1}
.q{display:flex;gap:6px;margin-top:8px;flex-wrap:wrap}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid #e0e0e3;background:#fff;color:#0a0a0a;border-radius:9px;padding:8px 12px;font-size:13px;font-weight:600;cursor:pointer;text-decoration:none}
.btn:hover{border-color:#0a0a0a}
.btn.sel{border-color:#48c8ef;background:#effafd}
.go{width:100%;margin-top:14px;background:#0a0a0a;color:#fff;border:0;padding:13px;font-size:15px;border-radius:10px}
.go:hover{background:#222}.go:disabled{opacity:.55;cursor:default}
.note{font-family:'IBM Plex Mono',monospace;font-size:12.5px;color:#6b6b72;margin-top:10px;min-height:16px}
.note.err{color:#d23c3c}.note.ok{color:#139a5b}
.note a{color:#1a9cc6}
.ft{display:flex;align-items:center;justify-content:space-between;margin-top:14px;font-size:12px;color:#8a8a92}
.ft a{display:inline-flex;align-items:center;gap:6px;color:#8a8a92;text-decoration:none}
.ft a:hover{color:#0a0a0a}.ft svg{width:15px;height:15px}
.ft button{border:0;background:none;color:#8a8a92;font-size:12px;cursor:pointer;font-family:'IBM Plex Mono',monospace}
.wl{display:grid;gap:6px;margin-top:10px}
.wl button{display:flex;justify-content:space-between;align-items:center;width:100%;border:1px solid #e0e0e3;background:#fff;border-radius:9px;padding:11px 12px;font-size:14px;font-weight:600;cursor:pointer}
.wl button:hover{border-color:#0a0a0a}
.wl small{font-size:12px;color:#8a8a92;font-weight:400}
.picks{display:grid;gap:6px}
.pick{text-align:left;border:1px solid #e0e0e3;background:#fff;border-radius:9px;padding:10px 12px;cursor:pointer}
.pick.sel{border-color:#48c8ef;background:#effafd}
.pick b{display:block;font-size:14px}.pick span{font-size:12px;color:#6b6b72}
.drop{width:72px;height:72px;border:1px dashed #cfcfd4;border-radius:10px;display:flex;align-items:center;justify-content:center;cursor:pointer;color:#8a8a92;font-size:12px;overflow:hidden;flex:none}
.drop img{width:100%;height:100%;object-fit:cover}
.chk{display:flex;align-items:center;gap:8px;font-size:14px;color:#0a0a0a;margin-top:12px;cursor:pointer}
.chk input{width:auto}
.list{display:grid}
.it{display:flex;align-items:center;gap:12px;padding:10px 0;border-top:1px solid #f0f0f1;text-decoration:none;color:inherit}
.it:first-child{border-top:0}
.it .av{width:36px;height:36px;border-radius:8px}
.it b{font-size:14px}.it small{display:block;font-family:'IBM Plex Mono',monospace;font-size:11.5px;color:#6b6b72}
.it .r{margin-left:auto;font-weight:600;font-size:14px}
.h{font-size:17px;font-weight:700;letter-spacing:-.01em;margin-bottom:4px}
.sub{font-size:13px;color:#6b6b72}
.live{text-align:center;padding:10px 0}
.live .av{width:72px;height:72px;margin:0 auto 12px;border-radius:14px}
`;

  function shell(el) {
    const root = el.shadowRoot || el.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style><div class="box"></div>`;
    return root.querySelector('.box');
  }
  const footer = (href, extra = '') => `<div class="ft"><a href="${esc(href)}" target="_blank" rel="noopener">${LOGO}<span>agencpad</span></a>${extra}</div>`;
  const walletFoot = () => (W.pubkey ? `<button data-out title="Disconnect">${esc(short(W.pubkey))}</button>` : '');

  function walletPicker(box, done) {
    const old = box.querySelector('.wl'); if (old) { old.remove(); return; }
    const d = document.createElement('div'); d.className = 'wl';
    d.innerHTML = PROVIDERS.map((p) => `<button data-w="${p.id}">${p.name}<small>${p.get() ? 'Detected' : 'Install'}</small></button>`).join('');
    d.onclick = async (e) => {
      const b = e.target.closest('[data-w]'); if (!b) return;
      try { if (await W.connect(b.dataset.w)) { d.remove(); done?.(); } } catch (err) { b.querySelector('small').textContent = err.message || 'Rejected'; }
    };
    box.appendChild(d);
  }
  function bindFoot(box) { const o = box.querySelector('[data-out]'); if (o) o.onclick = () => W.disconnect(); }
  const note = (box, t, c = '') => { const n = box.querySelector('.note'); if (n) { n.className = `note ${c}`; n.innerHTML = t; } };

  // ---- trade ----
  async function mountTrade(el) {
    const box = shell(el); const mint = el.dataset.mint;
    box.innerHTML = '<div class="sub">Loading</div>';
    let coin;
    try { coin = await (await pad()).coin(mint); } catch { box.innerHTML = `<div class="sub">This coin is not on AgenCPad</div>${footer(ORIGIN)}`; return; }
    const sym = esc(coin.symbol);
    let side = 'buy', bal = null, qt;
    const coinUrl = `${ORIGIN}/token/${coin.mint}`;
    box.innerHTML = `<div class="hd"><div class="av">${coin.image ? `<img src="${esc(img(coin.image))}" alt="">` : ''}</div><div><b>${esc(coin.name)}</b><small>$${sym}</small></div><div class="mc">${usd(coin.marketCapUsd) ? `<b>${usd(coin.marketCapUsd)}</b><small>mcap</small>` : ''}</div></div>
<div class="tabs"><button data-s="buy" class="on">Buy</button><button data-s="sell">Sell</button></div>
<label id="lab">Amount in SOL</label><input id="amt" inputmode="decimal" placeholder="0.0"><div class="q" id="q"></div>
<div class="note" id="qt"></div><button class="btn go" id="go"></button><div class="note" id="msg"></div><div id="ft"></div>`;
    const $ = (s) => box.querySelector(s);
    const msg = (t, c = '') => { $('#msg').className = `note ${c}`; $('#msg').innerHTML = t; };
    const paint = () => {
      $('#go').textContent = !W.pubkey ? 'Connect wallet' : `${side === 'buy' ? 'Buy' : 'Sell'} $${coin.symbol}`;
      $('#ft').innerHTML = footer(coinUrl, walletFoot()); bindFoot(box);
    };
    const setSide = (s) => {
      side = s; box.querySelectorAll('[data-s]').forEach((b) => b.classList.toggle('on', b.dataset.s === s));
      $('#lab').textContent = s === 'buy' ? 'Amount in SOL' : `Amount of $${coin.symbol}`;
      $('#q').innerHTML = s === 'buy' ? ['0.1', '0.5', '1', '2'].map((v) => `<button class="btn" data-v="${v}">${v} SOL</button>`).join('') : ['25', '50', '100'].map((p) => `<button class="btn" data-p="${p}">${p}%</button>`).join('');
      $('#amt').value = ''; $('#qt').textContent = ''; paint();
    };
    box.querySelectorAll('[data-s]').forEach((b) => (b.onclick = () => setSide(b.dataset.s)));
    $('#q').onclick = (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.v) $('#amt').value = b.dataset.v;
      else if (bal) $('#amt').value = Math.floor(bal.tokens * Number(b.dataset.p) / 100 * 1e6) / 1e6;
      else return msg('Connect your wallet first');
      quote();
    };
    const quote = () => {
      clearTimeout(qt);
      qt = setTimeout(async () => {
        const v = Number($('#amt').value); if (!(v > 0)) { $('#qt').textContent = ''; return; }
        try {
          const q = await (await pad()).quoteTrade({ mint: coin.mint, side, sol: v, tokens: v, wallet: W.pubkey || undefined });
          $('#qt').textContent = side === 'buy' ? `You get about ${fmt(q.out)} $${coin.symbol}` : `You get about ${Number(q.out).toFixed(4)} SOL`;
        } catch { $('#qt').textContent = ''; }
      }, 250);
    };
    $('#amt').oninput = quote;
    const loadBal = async () => { bal = null; if (W.pubkey) try { bal = await (await pad()).balance(W.pubkey, coin.mint); } catch {} };
    $('#go').onclick = async () => {
      if (!W.pubkey) return walletPicker(box, () => {});
      const v = Number($('#amt').value); if (!(v > 0)) return msg('Enter an amount', 'err');
      const go = $('#go'); go.disabled = true;
      try {
        msg('Preparing');
        const p = await pad(); const signer = await W.signer();
        msg('Approve in your wallet');
        const off = setTimeout(() => msg('Waiting for confirmation'), 4000);
        const sig = await (side === 'buy' ? p.buy(signer, coin.mint, v) : p.sell(signer, coin.mint, v)).finally(() => clearTimeout(off));
        msg(`Done. <a href="https://solscan.io/tx/${esc(sig)}" target="_blank" rel="noopener">View transaction</a>`, 'ok');
        setTimeout(loadBal, 3000);
      } catch (e) { msg(esc(cap(e.message) || 'Trade failed'), 'err'); }
      go.disabled = false;
    };
    W.on(() => { paint(); loadBal(); });
    setSide('buy'); loadBal();
  }

  // ---- launch ----
  const PRESETS = [['Balanced', [25, 25, 25, 25]], ['Holder heavy', [20, 50, 20, 10]], ['Buyback heavy', [20, 10, 60, 10]], ['Builder', [50, 10, 10, 30]]];
  async function mountLaunch(el) {
    const box = shell(el);
    const S = { agents: null, agentId: (el.dataset.agent || '').toLowerCase() || null, imageId: null, imageUrl: null, preset: 0, freeLeft: 0 };
    try { S.freeLeft = await (await pad()).freeLaunchesLeft(); } catch {}
    const $ = (s) => box.querySelector(s);
    const render = () => {
      if (!W.pubkey) {
        box.innerHTML = `<div class="h">Launch your agent's coin</div><div class="sub">Connect the wallet that owns your AgenC agent.</div><button class="btn go" id="c">Connect wallet</button><div class="note"></div>${footer(ORIGIN)}`;
        $('#c').onclick = () => walletPicker(box, render); return;
      }
      if (!S.agents) {
        box.innerHTML = `<div class="h">Verify your agent</div><div class="sub">Sign a message to prove you own it. It costs nothing.</div><button class="btn go" id="v">Verify my agent</button><div class="note"></div>${footer(ORIGIN, walletFoot())}`;
        bindFoot(box);
        $('#v').onclick = async () => {
          try {
            note(box, 'Check your wallet to sign');
            const p = await pad(); S.agents = await p.verifyAgent(await W.signer());
            if (!S.agents.some((a) => a.agentId === S.agentId)) S.agentId = S.agents[0]?.agentId || null;
            render();
          } catch (e) { note(box, esc(e.status === 404 ? 'No AgenC agent is registered to this wallet' : cap(e.message)), 'err'); }
        };
        return;
      }
      const free = S.freeLeft > 0;
      box.innerHTML = `<div class="h">Launch your agent's coin</div>
${S.agents.length > 1 ? `<label>Agent</label><div class="picks">${S.agents.map((a) => `<button class="pick${a.agentId === S.agentId ? ' sel' : ''}" data-a="${a.agentId}"><b>${esc(a.name || 'Agent ' + a.address.slice(0, 4))}</b><span>${a.tasksCompleted} tasks</span></button>`).join('')}</div>` : `<div class="sub">${esc(S.agents[0].name || 'Your agent')} verified</div>`}
<div class="row" style="align-items:flex-end;margin-top:4px"><div><label>Name</label><input id="n" maxlength="32" placeholder="Atlas"></div><div style="flex:.6"><label>Ticker</label><input id="s" maxlength="10" placeholder="ATLAS"></div></div>
<div class="row" style="align-items:flex-start"><div><label>Description</label><textarea id="d" maxlength="500" placeholder="What your agent does"></textarea></div><div style="flex:none"><label>Image</label><div class="drop" id="drop">${S.imageUrl ? `<img src="${S.imageUrl}" alt="">` : 'Add'}</div><input type="file" id="f" accept="image/png,image/jpeg,image/gif,image/webp" hidden></div></div>
<div class="row"><div><label>Website</label><input id="w" placeholder="https://"></div><div><label>X</label><input id="x" placeholder="https://x.com/"></div></div>
${free ? `<label class="chk"><input type="checkbox" id="fr"> Launch for free (${S.freeLeft} left)</label>` : ''}
<label class="chk"><input type="checkbox" id="pv"> Launch privately</label><div id="pvm" hidden><label>Private wallet</label><input id="pw" placeholder="A wallet not linked to you"><div class="note">Your dev buy and the compute share go here.</div></div>
<div id="dev"><label>Dev buy in SOL</label><input id="ds" inputmode="decimal" placeholder="0"><div class="note" id="dq"></div></div>
<label>Treasury split</label><div class="q" id="ps">${PRESETS.map(([n], i) => `<button class="btn${i === S.preset ? ' sel' : ''}" data-p="${i}">${n}</button>`).join('')}</div>
<button class="btn go" id="go">Launch coin</button><div class="note"></div>${footer(ORIGIN, walletFoot())}`;
      bindFoot(box);
      box.querySelectorAll('[data-a]').forEach((b) => (b.onclick = () => { S.agentId = b.dataset.a; box.querySelectorAll('[data-a]').forEach((x) => x.classList.toggle('sel', x === b)); }));
      $('#ps').onclick = (e) => { const b = e.target.closest('[data-p]'); if (!b) return; S.preset = Number(b.dataset.p); box.querySelectorAll('[data-p]').forEach((x) => x.classList.toggle('sel', x === b)); };
      $('#s').oninput = (e) => (e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10));
      if ($('#fr')) $('#fr').onchange = (e) => { $('#dev').hidden = e.target.checked; if (e.target.checked) { $('#pv').checked = false; $('#pvm').hidden = true; } };
      $('#pv').onchange = (e) => { $('#pvm').hidden = !e.target.checked; if (e.target.checked && $('#fr')) { $('#fr').checked = false; $('#dev').hidden = false; } };
      let dq; $('#ds').oninput = () => { clearTimeout(dq); dq = setTimeout(async () => { const v = Number($('#ds').value); if (!(v > 0)) return ($('#dq').textContent = ''); try { const q = await (await pad()).quoteDevBuy({ sol: v }); $('#dq').textContent = `About ${Number(q.percent).toFixed(2)}% of supply`; } catch { $('#dq').textContent = ''; } }, 250); };
      $('#drop').onclick = () => $('#f').click();
      $('#f').onchange = async (e) => {
        const f = e.target.files[0]; if (!f) return;
        if (f.size > 4 * 1024 * 1024) return note(box, 'Image must be under 4MB', 'err');
        S.imageUrl = URL.createObjectURL(f); $('#drop').innerHTML = `<img src="${S.imageUrl}" alt="">`;
        try { S.imageId = await (await pad()).uploadImage(f); note(box, ''); } catch (err) { S.imageId = null; note(box, esc(cap(err.message)), 'err'); }
      };
      $('#go').onclick = async () => {
        const name = $('#n').value.trim(), symbol = $('#s').value.trim();
        if (!name || !symbol) return note(box, 'Add a name and ticker', 'err');
        if (!S.imageId) return note(box, 'Add a coin image', 'err');
        const go = $('#go'); go.disabled = true;
        const [c, h, b, t] = PRESETS[S.preset][1];
        const isFree = Boolean($('#fr')?.checked);
        const SAY = { starting: 'Starting your private launch', verifying: 'Check your wallet to sign', building: 'Preparing your launch', signing: 'Approve the launch in your wallet', launching: 'Launching', 'dev buy': 'Approve your dev buy', confirming: 'Waiting for confirmation' };
        if ($('#pv').checked) {
          const pw = $('#pw').value.trim();
          if (!pw) { go.disabled = false; return note(box, 'Add your private wallet', 'err'); }
          try {
            const p = await pad(); const signer = await W.signer();
            const o = await p.startPrivateLaunch(signer, {
              agentId: S.agentId, name, symbol, description: $('#d').value.trim(), website: $('#w').value.trim(), twitter: $('#x').value.trim(),
              imageId: S.imageId, devBuySol: Number($('#ds').value) || 0, privateWallet: pw, allocation: { compute: c, holders: h, buyback: b, tasks: t },
              onStatus: (st) => SAY[st] && note(box, SAY[st]),
            });
            box.innerHTML = `<div class="h">Send exactly ${o.amountSol} SOL</div><div class="sub">to this address, from any wallet</div>
<div class="row" style="margin-top:12px;align-items:center"><input readonly value="${esc(o.depositAddress)}" style="font-family:'IBM Plex Mono',monospace;font-size:12.5px"><button class="btn" id="cp" style="flex:none">Copy</button></div>
<button class="btn" id="pay" style="width:100%;margin-top:10px">Pay from this wallet</button><div class="note">Waiting for payment</div>${footer(ORIGIN, walletFoot())}`;
            bindFoot(box);
            $('#cp').onclick = () => navigator.clipboard?.writeText(o.depositAddress).then(() => ($('#cp').textContent = 'Copied'));
            $('#pay').onclick = async () => { try { note(box, 'Approve in your wallet'); await p.payPrivateLaunch(await W.signer(), o.orderId); note(box, 'Payment sent'); } catch (e) { note(box, esc(cap(e.message)), 'err'); } };
            const live = await p.waitPrivateLaunch(o.orderId, { onStatus: (st, d) => {
              if (st === 'awaiting' && d.receivedSol > 0) note(box, `Received ${d.receivedSol} of ${d.amountSol} SOL`);
              if (st === 'launching') { note(box, 'Payment received, launching your coin'); const pb = $('#pay'); if (pb) pb.hidden = true; }
            } });
            el.dispatchEvent(new CustomEvent('agencpad:launched', { detail: live, bubbles: true }));
            box.innerHTML = `<div class="live"><div class="av">${S.imageUrl ? `<img src="${S.imageUrl}" alt="">` : ''}</div><div class="h">$${esc(symbol)} is live</div><div class="sub">Launched privately, paired with AgenC</div><a class="btn go" href="${esc(live.url)}" target="_blank" rel="noopener">Open coin</a></div>${footer(live.url)}`;
          } catch (e) { note(box, esc(cap(e.message) || 'Launch failed'), 'err'); go.disabled = false; }
          return;
        }
        try {
          const p = await pad();
          const r = await p.launch(await W.signer(), {
            agentId: S.agentId, name, symbol, description: $('#d').value.trim(), website: $('#w').value.trim(), twitter: $('#x').value.trim(),
            imageId: S.imageId, devBuySol: isFree ? 0 : Number($('#ds').value) || 0, free: isFree,
            allocation: { compute: c, holders: h, buyback: b, tasks: t }, onStatus: (s) => SAY[s] && note(box, SAY[s]),
          });
          el.dispatchEvent(new CustomEvent('agencpad:launched', { detail: r, bubbles: true }));
          box.innerHTML = `<div class="live"><div class="av">${S.imageUrl ? `<img src="${S.imageUrl}" alt="">` : ''}</div><div class="h">$${esc(r.coin.symbol)} is live</div><div class="sub">Paired with AgenC on pump.fun</div><a class="btn go" href="${esc(r.url)}" target="_blank" rel="noopener">Open coin</a></div>${footer(r.url)}`;
        } catch (e) { note(box, esc(cap(e.message) || 'Launch failed'), 'err'); go.disabled = false; }
      };
    };
    W.on(() => { S.agents = null; render(); });
    render();
  }

  // ---- coins ----
  async function mountCoins(el) {
    const box = shell(el); const limit = Math.max(1, Math.min(30, Number(el.dataset.limit) || 6));
    box.innerHTML = '<div class="sub">Loading</div>';
    let list = [];
    try { list = (await (await pad()).launches()).slice(0, limit); } catch {}
    box.innerHTML = `<div class="h" style="margin-bottom:8px">AgenC agent coins</div><div class="list">${list.map((c) => `<a class="it" href="${ORIGIN}/token/${esc(c.mint)}" target="_blank" rel="noopener"><div class="av">${c.image ? `<img src="${esc(img(c.image))}" alt="">` : ''}</div><div><b>${esc(c.name)}</b><small>$${esc(c.symbol)}</small></div><div class="r">${usd(c.marketCapUsd)}</div></a>`).join('')}</div>${footer(`${ORIGIN}/coins`)}`;
  }

  const TYPES = { trade: mountTrade, launch: mountLaunch, coins: mountCoins };
  function mount(el, opts = {}) {
    if (opts.type) el.dataset.agencpad = opts.type;
    if (opts.mint) el.dataset.mint = opts.mint;
    if (opts.agent) el.dataset.agent = opts.agent;
    if (opts.limit) el.dataset.limit = opts.limit;
    const fn = TYPES[el.dataset.agencpad]; if (!fn || el.__agencpad) return;
    el.__agencpad = true; fn(el).catch((e) => console.error('agencpad', e));
  }
  const scan = () => document.querySelectorAll('[data-agencpad]').forEach((el) => mount(el));
  window.AgenCPadWidget = { mount, scan, wallet: W };
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', scan) : scan();
  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
})();
