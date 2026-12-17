// USD market data: DexScreener first, then the coin's own curve priced in AgenC x AgenC's USD price.
import { PublicKey } from '@solana/web3.js';
import { withRpc } from '../rpc.js';
import { OnlinePumpSdk, bondingCurveMarketCap, AGENC } from './pump.js';

const cache = new Map();
const ttl = 60_000;

async function dex(mint) {
  const r = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${mint}`, { signal: AbortSignal.timeout(6000) });
  if (!r.ok) return null;
  const j = await r.json();
  const p = (j.pairs || []).filter((x) => x.chainId === 'solana').sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
  if (!p) return null;
  return { priceUsd: Number(p.priceUsd) || null, marketCapUsd: Number(p.marketCap || p.fdv) || null, volume24hUsd: Number(p.volume?.h24) || 0, source: 'dexscreener' };
}

export async function agencUsd() {
  const hit = cache.get('agenc');
  if (hit && Date.now() - hit.at < ttl) return hit.v;
  const d = await dex(AGENC.toBase58()).catch(() => null);
  cache.set('agenc', { at: Date.now(), v: d?.priceUsd || null });
  return d?.priceUsd || null;
}

export async function coinMarket(mint) {
  const hit = cache.get(mint);
  if (hit && Date.now() - hit.at < ttl) return hit.v;
  let v = await dex(mint).catch(() => null);
  if (!v?.marketCapUsd) {
    try {
      const [bc, usd] = await Promise.all([withRpc((c) => new OnlinePumpSdk(c).fetchBondingCurve(new PublicKey(mint))), agencUsd()]);
      const capAgenc = Number(bondingCurveMarketCap({ mintSupply: bc.tokenTotalSupply, virtualQuoteReserves: bc.virtualQuoteReserves ?? bc.virtualSolReserves, virtualTokenReserves: bc.virtualTokenReserves }).toString()) / 1e6;
      v = { priceUsd: usd ? (capAgenc * usd) / (Number(bc.tokenTotalSupply.toString()) / 1e6) : null, marketCapUsd: usd ? capAgenc * usd : null, marketCapAgenc: capAgenc, volume24hUsd: v?.volume24hUsd || 0, complete: bc.complete, source: 'curve' };
    } catch { v = v || null; }
  }
  cache.set(mint, { at: Date.now(), v });
  return v;
}
