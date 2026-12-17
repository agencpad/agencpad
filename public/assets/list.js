(() => {
  const $ = (s) => document.querySelector(s);
  const S = { logoId: null, bannerId: null, ok: false };
  const api = async (url, body, headers) => {
    const r = await fetch(url, body ? { method: 'POST', headers: { 'content-type': 'application/json', ...(headers || {}) }, body: JSON.stringify(body) } : {});
    const j = await r.json().catch(() => ({}));
    if (!r.ok && r.status !== 402) throw new Error(j.error || 'Something went wrong');
    return { status: r.status, j };
  };
  const msg = (t, c = '') => { $('#lmsg').className = `msg ${c}`; $('#lmsg').innerHTML = t; };
  const check = async () => {
    const m = $('#lmint').value.trim(); const el = $('#lcheck'); S.ok = false;
    if (!m) { el.textContent = ''; return; }
    try {
      const { j } = await api(`/api/screener/${encodeURIComponent(m)}`);
      if (j.listed) { el.className = 'msg err'; el.textContent = 'This coin is already listed'; return; }
      S.ok = true; el.className = 'msg ok'; el.textContent = j.name ? `${j.name} $${j.symbol} found` : 'AgenC paired coin found';
    } catch (e) { el.className = 'msg err'; el.textContent = 'Only coins paired with AgenC can be listed'; }
  };
  let t; $('#lmint').addEventListener('input', () => { clearTimeout(t); t = setTimeout(check, 350); });
  if ($('#lmint').value) check();
  const upload = (drop, input, key) => {
    $(drop).onclick = () => $(input).click();
    $(input).onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      if (f.size > 4 * 1024 * 1024) return msg('Images must be under 4MB', 'err');
      $(drop).innerHTML = `<img src="${URL.createObjectURL(f)}" alt="">`;
      try {
        const r = await fetch('/api/launch/image', { method: 'POST', headers: { 'content-type': f.type }, body: f });
        const j = await r.json(); if (!r.ok) throw new Error(j.error);
        S[key] = j.imageId || j.id; msg('');
      } catch (err) { S[key] = null; msg(err.message || 'Upload failed', 'err'); }
    };
  };
  upload('#logoDrop', '#logoF', 'logoId'); upload('#bannerDrop', '#bannerF', 'bannerId');
  $('#lgo').onclick = async () => {
    if (!S.ok) return msg('Add an AgenC paired coin address', 'err');
    if (!S.logoId) return msg('Add a logo', 'err');
    if (!window.W?.pubkey) { window.W?.open?.(); return msg('Connect a wallet with USDC to pay'); }
    const body = { mint: $('#lmint').value.trim(), logoId: S.logoId, bannerId: S.bannerId, website: $('#lweb').value.trim(), twitter: $('#lx').value.trim(), telegram: $('#ltg').value.trim(), description: $('#ldesc').value.trim() };
    const go = $('#lgo'); go.disabled = true;
    try {
      msg('Checking your listing');
      const first = await api('/api/list', body);
      if (first.status !== 402) throw new Error('Unexpected answer, try again');
      msg('Approve the payment in your wallet');
      const { j: p } = await api('/api/list/paytx', { wallet: W.pubkey });
      const signed = await W.sign(p.tx);
      const payment = btoa(JSON.stringify({ x402Version: 2, accepted: p.accepted, resource: { url: p.accepted.resource }, payload: { transaction: signed } }));
      msg('Listing your coin');
      const done = await api('/api/list', body, { 'PAYMENT-SIGNATURE': payment });
      if (done.status === 402) throw new Error(done.j.error === 'insufficient_funds' ? 'Not enough USDC in this wallet' : 'Payment did not go through, try again');
      msg('Listed. Taking you to your coin', 'ok');
      setTimeout(() => (location.href = `/screener/${body.mint}`), 900);
    } catch (e) { msg(e.message, 'err'); go.disabled = false; }
  };
})();
