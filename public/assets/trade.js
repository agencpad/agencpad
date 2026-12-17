// /token/:mint buy and sell widget
(() => {
  const $ = (s) => document.querySelector(s);
  const box = $('#trade'); const mint = box.dataset.mint; const sym = box.dataset.sym;
  let side = 'buy', bal = { sol: 0, tokens: 0 }, qt;
  const msg = (t, c = '') => { const m = $('#tmsg'); m.textContent = t || ''; m.className = `msg ${c}`; };
  function setSide(s) {
    side = s; document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.side === s));
    $('#amtLab').textContent = s === 'buy' ? 'Amount in SOL' : `Amount of $${sym}`;
    $('#tBtn').textContent = `${s === 'buy' ? 'Buy' : 'Sell'} $${sym}`;
    $('#quick').innerHTML = s === 'buy' ? ['0.1', '0.5', '1', '2'].map((v) => `<button class="btn btn-light btn-sm" data-v="${v}">${v} ◎</button>`).join('') : ['25', '50', '75', '100'].map((v) => `<button class="btn btn-light btn-sm" data-p="${v}">${v}%</button>`).join('');
    $('#quick').querySelectorAll('button').forEach((b) => (b.onclick = () => { $('#amt').value = b.dataset.v || Math.floor(bal.tokens * Number(b.dataset.p) / 100 * 1e6) / 1e6; quote(); }));
    $('#amt').value = ''; $('#tq').textContent = '';
  }
  document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => setSide(b.dataset.side)));
  function quote() {
    clearTimeout(qt);
    qt = setTimeout(async () => {
      const v = Number($('#amt').value); if (!(v > 0)) { $('#tq').textContent = ''; return; }
      try {
        const q = await api('/api/trade/quote', side === 'buy' ? { mint, side, sol: v } : { mint, side, tokens: v, wallet: W.pubkey || undefined });
        $('#tq').textContent = side === 'buy' ? `You get about ${fmt(q.out)} $${sym}` : `You get about ${Number(q.out).toFixed(4)} SOL`;
      } catch (e) { $('#tq').textContent = ''; }
    }, 250);
  }
  $('#amt').oninput = quote;
  const fmt = (n) => Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });
  async function loadBal() {
    if (!W.pubkey) { $('#bal').textContent = ''; return; }
    try { bal = await api(`/api/balance/${W.pubkey}/${mint}`); $('#bal').textContent = `${Number(bal.sol).toFixed(3)} SOL · ${fmt(bal.tokens)} $${sym}`; } catch {}
  }
  $('#tBtn').onclick = async () => {
    if (!W.pubkey) return W.open();
    const v = Number($('#amt').value); if (!(v > 0)) return msg('Enter an amount', 'err');
    const btn = $('#tBtn'); btn.disabled = true;
    try {
      msg('Preparing');
      const body = { mint, wallet: W.pubkey, side, slippagePct: Number($('#slip').value) || 10 };
      if (side === 'buy') body.sol = v; else body.tokens = v;
      const { tx } = await api('/api/trade/build', body);
      msg('Approve in your wallet');
      const sig = await W.signAndSend(tx);
      msg('Done', 'ok'); $('#tmsg').innerHTML = `Done. <a href="https://solscan.io/tx/${sig}" target="_blank" rel="noopener">View transaction</a>`;
      setTimeout(loadBal, 3000);
    } catch (e) { msg(e.message || 'Trade failed', 'err'); }
    btn.disabled = false;
  };
  setSide('buy'); W.on(loadBal);
})();
