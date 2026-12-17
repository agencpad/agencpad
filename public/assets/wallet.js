// Wallet connect for Phantom, Solflare and Backpack. Exposes window.W.
(() => {
  const PROVIDERS = [
    { id: 'phantom', name: 'Phantom', get: () => window.phantom?.solana || (window.solana?.isPhantom ? window.solana : null), url: 'https://phantom.app' },
    { id: 'solflare', name: 'Solflare', get: () => window.solflare?.isSolflare ? window.solflare : null, url: 'https://solflare.com' },
    { id: 'backpack', name: 'Backpack', get: () => window.backpack?.solana || window.backpack || null, url: 'https://backpack.app' },
  ];
  const subs = new Set();
  const W = {
    provider: null, id: null, pubkey: null,
    on(fn) { subs.add(fn); fn(W); return () => subs.delete(fn); },
    emit() { subs.forEach((f) => { try { f(W); } catch {} }); },
    async connect(id) {
      const p = PROVIDERS.find((x) => x.id === id);
      const prov = p?.get();
      if (!prov) { window.open(p.url, '_blank'); return; }
      const res = await prov.connect();
      const pk = (res?.publicKey || prov.publicKey)?.toString();
      if (!pk) throw new Error('Wallet did not connect');
      W.provider = prov; W.id = id; W.pubkey = pk;
      try { localStorage.setItem('agencpad_wallet', id); } catch {}
      prov.on?.('disconnect', () => W.clear());
      prov.on?.('accountChanged', (k) => { if (k) { W.pubkey = k.toString(); W.emit(); } else W.clear(); });
      W.emit();
    },
    async disconnect() { try { await W.provider?.disconnect?.(); } catch {} W.clear(); },
    clear() { W.provider = null; W.id = null; W.pubkey = null; try { localStorage.removeItem('agencpad_wallet'); } catch {} W.emit(); },
    async signMessage(text) {
      const bytes = new TextEncoder().encode(text);
      const out = await W.provider.signMessage(bytes, 'utf8');
      const sig = out?.signature || out;
      return bs58(sig instanceof Uint8Array ? sig : new Uint8Array(sig));
    },
    async signAndSend(b64) {
      const tx = solanaWeb3.VersionedTransaction.deserialize(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
      const signed = await W.provider.signTransaction(tx);
      const raw = btoa(String.fromCharCode(...signed.serialize()));
      const r = await api('/api/tx/send', { tx: raw });
      return r.signature;
    },
    async sign(b64) {
      const tx = solanaWeb3.VersionedTransaction.deserialize(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
      const signed = await W.provider.signTransaction(tx);
      return btoa(String.fromCharCode(...signed.serialize()));
    },
    short(a) { return a ? `${a.slice(0, 4)}…${a.slice(-4)}` : ''; },
    PROVIDERS,
  };
  const ALPH = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  function bs58(bytes) {
    let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
    let s = ''; while (n > 0n) { s = ALPH[Number(n % 58n)] + s; n /= 58n; }
    for (const b of bytes) { if (b !== 0) break; s = '1' + s; }
    return s;
  }
  async function api(url, body) {
    const r = await fetch(url, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || 'Request failed'); e.status = r.status; throw e; }
    return j;
  }
  window.W = W; window.api = api;

  // header button + picker
  function mount() {
    const slot = document.getElementById('walletSlot');
    if (!slot) return;
    const modal = document.createElement('div');
    modal.className = 'wmodal'; modal.hidden = true;
    modal.innerHTML = `<div class="wbox"><div class="wh"><b>Connect a wallet</b><button class="wx" aria-label="Close">✕</button></div>${PROVIDERS.map((p) => `<button class="wopt" data-w="${p.id}"><span>${p.name}</span><small>${p.get() ? 'Detected' : 'Install'}</small></button>`).join('')}</div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', async (e) => {
      if (e.target === modal || e.target.closest('.wx')) { modal.hidden = true; return; }
      const b = e.target.closest('[data-w]'); if (!b) return;
      try { await W.connect(b.dataset.w); modal.hidden = true; } catch (err) { b.querySelector('small').textContent = err.message || 'Rejected'; }
    });
    W.open = () => { modal.querySelectorAll('[data-w] small').forEach((s, i) => (s.textContent = PROVIDERS[i].get() ? 'Detected' : 'Install')); modal.hidden = false; };
    W.on(() => {
      slot.innerHTML = W.pubkey
        ? `<div class="wme"><button class="btn btn-light btn-sm" id="wBtn">${W.short(W.pubkey)}</button><div class="wmenu" hidden><a href="https://solscan.io/account/${W.pubkey}" target="_blank" rel="noopener">View on Solscan</a><button data-copy="${W.pubkey}">Copy address</button><button id="wOut">Disconnect</button></div></div>`
        : `<button class="btn btn-light btn-sm" id="wBtn">Connect wallet</button>`;
      const btn = slot.querySelector('#wBtn');
      btn.onclick = () => { if (!W.pubkey) return W.open(); const m = slot.querySelector('.wmenu'); m.hidden = !m.hidden; };
      const out = slot.querySelector('#wOut'); if (out) out.onclick = () => W.disconnect();
    });
    let last = null; try { last = localStorage.getItem('agencpad_wallet'); } catch {}
    if (last) { const p = PROVIDERS.find((x) => x.id === last)?.get(); if (p) p.connect({ onlyIfTrusted: true }).then(() => W.connect(last)).catch(() => {}); }
  }
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', mount) : mount();
})();
