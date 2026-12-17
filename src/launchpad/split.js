// Pure fee split math (BigInt). amount is the claimed AgenC in base units.
// allocation: percentages for compute, holders, buyback, tasks (integers summing to 100).
export const ALLOC_KEYS = ['compute', 'holders', 'buyback', 'tasks'];

export function validateAllocation(a = {}) {
  const out = {};
  let sum = 0;
  for (const k of ALLOC_KEYS) {
    const v = a[k] === undefined || a[k] === '' ? 0 : Number(a[k]);
    if (!Number.isInteger(v) || v < 0 || v > 100) { const e = new Error(`allocation.${k} must be a whole number 0 to 100`); e.status = 400; throw e; }
    out[k] = v; sum += v;
  }
  if (sum !== 100) { const e = new Error('allocation must add up to 100'); e.status = 400; throw e; }
  return out;
}

// Returns AgenC amounts per bucket. Platform cut comes off the top; the rest follows the agent's allocation.
// Rounding dust lands in compute so the parts always sum to amount exactly.
export function splitFees(amount, allocation, platformPct) {
  const A = BigInt(amount);
  const platform = (A * BigInt(Math.round(platformPct * 100))) / 10_000n;
  const rest = A - platform;
  const parts = { platform };
  let used = 0n;
  for (const k of ALLOC_KEYS) { parts[k] = (rest * BigInt(allocation[k])) / 100n; used += parts[k]; }
  parts.compute += rest - used;
  return parts;
}

// Splits SOL received from one sell across buckets proportionally to the AgenC each bucket put in.
export function splitProceeds(lamports, weights) {
  const L = BigInt(lamports);
  const keys = Object.keys(weights).filter((k) => BigInt(weights[k]) > 0n);
  const total = keys.reduce((s, k) => s + BigInt(weights[k]), 0n);
  const out = {};
  if (total === 0n) return out;
  let used = 0n;
  for (const k of keys) { out[k] = (L * BigInt(weights[k])) / total; used += out[k]; }
  out[keys[0]] += L - used;
  return out;
}

// Pro-rata payout to holders: [{owner, amount}] -> [{owner, lamports}], dropping payouts under minLamports.
export function holderPayouts(lamports, holders, minLamports = 0) {
  const L = BigInt(lamports);
  const total = holders.reduce((s, h) => s + BigInt(h.amount), 0n);
  if (total === 0n) return [];
  return holders.map((h) => ({ owner: h.owner, lamports: (L * BigInt(h.amount)) / total })).filter((p) => p.lamports >= BigInt(minLamports) && p.lamports > 0n);
}
