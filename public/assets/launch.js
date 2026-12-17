// /launch page: verify agent, coin details, dev buy, treasury split, launch in one transaction.
(() => {
  const $ = (s) => document.querySelector(s);
  const S = { agents: [], agentId: null, admin: false, platformExists: false, platform: false, imageId: null, imageUrl: null, alloc: { compute: 25, holders: 25, buyback: 25, tasks: 25 }, verifiedFor: null };
  const msg = (t, cls = '') => { const m = $('#lmsg'); m.textContent = t || ''; m.className = `msg ${cls}`; };

  // ---- agent / wallet block ----
  function renderAgent() {
    const box = $('#agentBox');
    if (!W.pubkey) { box.innerHTML = `<p class="hint">Connect the wallet that owns your AgenC agent.</p><button class="btn btn-dark" type="button" id="cBtn">Connect wallet</button>`; $('#cBtn').onclick = () => W.open(); return; }
    if (S.admin && !S.platformExists) {
      box.innerHTML = `<label class="chk"><input type="checkbox" id="platChk" ${S.platform ? 'checked' : ''}> Launch the AgenCPad platform coin</label>${S.platform ? '' : agentInner()}`;
      $('#platChk').onchange = (e) => { S.platform = e.target.checked; renderAgent(); renderSplit(); };
      if (!S.platform) bindAgent();
      return;
    }
    box.innerHTML = agentInner(); bindAgent();
  }
  function agentInner() {
    if (S.verifiedFor !== W.pubkey) return `<p class="hint">Sign a message to prove you own the agent. It costs nothing.</p><button class="btn btn-dark" type="button" id="vBtn">Verify my agent</button>`;
    return `<div class="picks">${S.agents.map((a) => `<button type="button" class="pick${a.agentId === S.agentId ? ' sel' : ''}" data-a="${a.agentId}"><b>${esc(a.name || 'Agent ' + a.address.slice(0, 4))}</b><span>${a.tasksCompleted} tasks · ${Number(a.solEarned).toFixed(3)} ◎ earned</span></button>`).join('')}</div>`;
  }
  function bindAgent() {
    const v = $('#vBtn');
    if (v) v.onclick = verify;
    document.querySelectorAll('[data-a]').forEach((b) => (b.onclick = () => { S.agentId = b.dataset.a; renderAgent(); }));
  }
  async function verify() {
    try {
      msg('Check your wallet to sign');
      const { nonce, message } = await api('/api/verify/nonce', { wallet: W.pubkey });
      const signature = await W.signMessage(message);
      const r = await api('/api/verify', { wallet: W.pubkey, nonce, signature });
      S.agents = r.agents; S.verifiedFor = W.pubkey; S.agentId = r.agents[0]?.agentId || null;
      msg('Agent verified', 'ok'); renderAgent();
    } catch (e) { msg(e.status === 404 ? 'No AgenC agent is registered to this wallet' : e.message, 'err'); }
  }

  // ---- image ----
  $('#drop').onclick = () => $('#file').click();
  $('#file').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    if (f.size > 4 * 1024 * 1024) return msg('Image must be under 4MB', 'err');
    $('#drop').innerHTML = `<img src="${URL.createObjectURL(f)}" alt="">`;
    S.imageUrl = URL.createObjectURL(f); preview();
    try {
      const r = await fetch('/api/launch/image', { method: 'POST', headers: { 'content-type': f.type }, body: f });
      const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Upload failed');
      S.imageId = j.imageId || j.id; msg('');
    } catch (err) { S.imageId = null; msg(err.message, 'err'); }
  };

  // ---- dev buy sol <-> percent ----
  let qt;
  const quote = (from) => {
    clearTimeout(qt);
    qt = setTimeout(async () => {
      const sol = Number($('#devSol').value), pct = Number($('#devPct').value);
      const body = from === 'sol' ? { sol } : { percent: pct };
      if (!(from === 'sol' ? sol > 0 : pct > 0)) { if (from === 'sol') $('#devPct').value = ''; else $('#devSol').value = ''; return; }
      try {
        const q = await api('/api/launch/quote', body);
        if (from === 'sol') $('#devPct').value = Number(q.percent).toFixed(2); else $('#devSol').value = Number(q.sol).toFixed(4);
      } catch (e) { msg(e.message, 'err'); }
    }, 250);
  };
  $('#devSol').oninput = () => quote('sol');
  $('#devPct').oninput = () => quote('pct');
  document.querySelectorAll('[data-sol]').forEach((b) => (b.onclick = () => { $('#devSol').value = b.dataset.sol; quote('sol'); }));

  // ---- treasury split ----
  const LAB = { compute: ['Compute', 'Keeps the agent running'], holders: ['Holders', 'Paid out in SOL'], buyback: ['Buyback', 'Buys and burns the coin'], tasks: ['Hires', 'Saved to hire agents'] };
  function renderSplit() {
    const box = $('#splitBox');
    if (S.platform) { box.parentElement.hidden = true; return; }
    box.parentElement.hidden = false;
    box.innerHTML = Object.keys(LAB).map((k) => `<div class="sl"><b>${LAB[k][0]}<small>${LAB[k][1]}</small></b><input type="range" min="0" max="100" step="5" value="${S.alloc[k]}" data-k="${k}"><span class="v">${S.alloc[k]}%</span></div>`).join('') + `<div class="total" id="tot"></div>`;
    box.querySelectorAll('input').forEach((i) => (i.oninput = () => { S.alloc[i.dataset.k] = Number(i.value); i.nextElementSibling.textContent = `${i.value}%`; total(); }));
    total();
  }
  function total() { const t = Object.values(S.alloc).reduce((a, b) => a + b, 0); const el = $('#tot'); el.textContent = t === 100 ? 'Adds up to 100%' : `Adds up to ${t}%, set it to 100%`; el.className = `total${t === 100 ? '' : ' bad'}`; }
  document.querySelectorAll('[data-preset]').forEach((b) => (b.onclick = () => { const [c, h, bb, t] = b.dataset.preset.split(',').map(Number); S.alloc = { compute: c, holders: h, buyback: bb, tasks: t }; renderSplit(); }));

  // ---- preview ----
  function preview() {
    $('#pvName').textContent = $('#name').value || 'Your coin';
    $('#pvSym').textContent = $('#sym').value ? `$${$('#sym').value.toUpperCase()}` : '';
    $('#pvDesc').textContent = $('#desc').value;
    $('#pvImg').innerHTML = S.imageUrl ? `<img src="${S.imageUrl}" alt="">` : '';
  }
  ['#name', '#sym', '#desc'].forEach((s) => $(s).addEventListener('input', preview));
  $('#sym').addEventListener('input', (e) => (e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10)));

  // ---- free launch ----
  const isPriv = () => !S.platform && $('#privChk').checked;
  function renderPriv() {
    $('#privBox').hidden = S.platform;
    $('#privMore').hidden = !isPriv();
  }
  $('#privChk').onchange = () => { if (isPriv()) $('#freeChk').checked = false; renderPriv(); renderFree(); };
  function renderFree() {
    const show = !S.platform && S.freeLeft > 0 && !isPriv();
    $('#freeBox').hidden = !show;
    $('#freeTxt').textContent = `Launch for free (${S.freeLeft} left)`;
    const free = show && $('#freeChk').checked;
    $('#devBox').hidden = free;
    if (free) { $('#devSol').value = ''; $('#devPct').value = ''; }
  }
  $('#freeChk').onchange = () => { if ($('#freeChk').checked) { $('#privChk').checked = false; renderPriv(); } renderFree(); };
  const isFree = () => !S.platform && !isPriv() && S.freeLeft > 0 && $('#freeChk').checked;

  // ---- launch ----
  $('#lform').onsubmit = async (e) => {
    e.preventDefault();
    if (!W.pubkey) return W.open();
    if (!S.platform && !S.agentId) return msg('Verify and pick your agent first', 'err');
    if (!S.imageId) return msg('Add a coin image', 'err');
    if (!S.platform && Object.values(S.alloc).reduce((a, b) => a + b, 0) !== 100) return msg('Treasury split must add up to 100%', 'err');
    const btn = $('#goBtn'); btn.disabled = true;
    try {
      msg('Preparing your launch');
      const body = { wallet: W.pubkey, name: $('#name').value.trim(), symbol: $('#sym').value.trim(), description: $('#desc').value.trim(), website: $('#web').value.trim(), twitter: $('#x').value.trim(), imageId: S.imageId, devBuySol: Number($('#devSol').value) || 0 };
      if (S.platform) body.platform = true; else { body.agentId = S.agentId; body.allocation = S.alloc; }
      if (isPriv()) {
        const pw = $('#privW').value.trim();
        if (!pw) throw new Error('Add your private wallet');
        msg('Sign to start your private launch');
        const n = await api('/api/verify/nonce', { wallet: W.pubkey });
        const o = await api('/api/launch/private', { ...body, privateWallet: pw, nonce: n.nonce, signature: await W.signMessage(n.message) });
        msg('');
        return payFlow(o);
      }
      let sig, b;
      if (isFree()) {
        msg('Sign to launch for free');
        const n = await api('/api/verify/nonce', { wallet: W.pubkey });
        body.sponsored = true; body.nonce = n.nonce; body.signature = await W.signMessage(n.message); body.devBuySol = 0;
        msg('Launching');
        b = await api('/api/launch/build', body); sig = b.signature;
      } else {
        b = await api('/api/launch/build', body);
        msg('Approve the launch in your wallet');
        sig = await W.signAndSend(b.tx);
      }
      if (b.devBuyTx && !b.sponsored) { msg('Approve your dev buy'); await W.signAndSend(b.devBuyTx).catch(() => {}); }
      msg('Waiting for confirmation');
      let coin = null;
      for (let i = 0; i < 30 && !coin; i++) {
        try { coin = (await api('/api/launch/confirm', { launchId: b.launchId, signature: sig })).coin; } catch (err) { if (err.status !== 409 || /failed/.test(err.message)) throw err; await new Promise((r) => setTimeout(r, 2000)); }
      }
      if (!coin) throw new Error('Still confirming. Check your wallet activity.');
      msg('Your coin is live', 'ok');
      location.href = `/token/${coin.mint}`;
    } catch (err) { msg(err.message || 'Launch failed', 'err'); btn.disabled = false; }
  };

  // ---- private launch payment ----
  function payFlow(o) {
    const box = $('#payBox'); box.hidden = false; $('#goBtn').hidden = true;
    box.innerHTML = `<div class="paybox"><p class="hint" style="margin:0 0 8px">Send exactly</p><div class="payamt">${o.amountSol} SOL</div><p class="hint" style="margin:12px 0 6px">to this address, from any wallet</p>
<div class="ca" style="margin:0"><span class="a" style="font-size:12.5px">${esc(o.depositAddress)}</span><button class="cp" type="button" data-copy="${esc(o.depositAddress)}">Copy</button></div>
<button class="btn btn-light" type="button" id="payBtn" style="width:100%;margin-top:12px">Pay from this wallet</button><div class="msg" id="pmsg">Waiting for payment</div></div>`;
    $('#payBtn').onclick = async () => {
      try { const { tx } = await api(`/api/launch/private/${o.orderId}/pay`, { wallet: W.pubkey }); $('#pmsg').textContent = 'Approve in your wallet'; await W.signAndSend(tx); $('#pmsg').textContent = 'Payment sent'; } catch (e) { $('#pmsg').textContent = e.message; }
    };
    const poll = async () => {
      try {
        const st = await api(`/api/launch/private/${o.orderId}`);
        const pm = $('#pmsg');
        if (st.status === 'awaiting') pm.textContent = st.receivedSol > 0 ? `Received ${st.receivedSol} of ${st.amountSol} SOL` : 'Waiting for payment';
        if (st.status === 'launching') { pm.textContent = 'Payment received, launching your coin'; $('#payBtn').hidden = true; }
        if (st.status === 'live') { pm.className = 'msg ok'; pm.textContent = 'Your coin is live'; location.href = st.coinUrl; return; }
        if (st.status === 'failed' || st.status === 'expired') { pm.className = 'msg err'; pm.textContent = st.status === 'expired' ? 'This launch expired, start again' : st.error; return; }
      } catch {}
      setTimeout(poll, 3000);
    };
    poll();
  }

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  W.on(async () => {
    S.admin = false; S.platform = false;
    if (W.pubkey) { try { const r = await api(`/api/launch/role?wallet=${W.pubkey}`); S.admin = r.admin; S.platformExists = r.platformExists; S.platform = r.admin && !r.platformExists; S.freeLeft = r.freeLeft || 0; } catch {} }
    renderPriv(); renderFree();
    renderAgent(); renderSplit();
  });
  preview();
  // prefill from a Telegram draft
  const draft = new URLSearchParams(location.search).get('draft');
  if (draft) fetch(`/api/launch/draft/${encodeURIComponent(draft)}`).then((r) => (r.ok ? r.json() : null)).then((d) => {
    if (!d) return;
    $('#name').value = d.name; $('#sym').value = d.symbol; $('#desc').value = d.description || '';
    S.imageId = d.imageId; S.imageUrl = d.image; preview();
  }).catch(() => {});
})();
