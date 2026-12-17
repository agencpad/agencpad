// Launchpad settings. Every value here has a default except PLATFORM_FEE_WALLET (no default: when unset the
// platform share stays in each agent treasury and is tracked as held).
const env = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

export const lp = {
  agencMint: '5yC9BM8KUsJTPbWPLfA2N8qH1s9V8DQ3Vcw1G6Jdpump',
  // wallet allowed to launch the platform coin itself without agent verification (no default)
  adminWallet: env.ADMIN_WALLET || '',
  platformFeeWallet: env.PLATFORM_FEE_WALLET || '',
  platformFeePct: num(env.PLATFORM_FEE_PCT, 20),
  treasuryPollMs: num(env.TREASURY_POLL_MS, 60_000),
  // AgenC base units (6 decimals) below which a creator fee claim is skipped
  minClaimAgenc: BigInt(num(env.MIN_CLAIM_AGENC, 1_000_000)),
  // SOL a treasury always keeps for its own tx fees and token account rent (never split)
  treasuryFloorLamports: num(env.TREASURY_FLOOR_LAMPORTS, 10_000_000),
  minHolderPayoutLamports: num(env.MIN_HOLDER_PAYOUT_LAMPORTS, 100_000),
  holderCount: num(env.HOLDER_REWARD_COUNT, 20),
  // coin's own creator fee rate (bps), as set by the reference AgenC-paired coin; 0 = pump.fun schedule rate
  creatorFeeBps: num(env.CREATOR_FEE_BPS, 30),
  // a public exchange hot wallet used only as the simulated payer for price quotes (never signs)
  quoteSimWallet: env.QUOTE_SIM_WALLET || '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9',
  // extra address lookup tables (the app also creates its own once the gas wallet is funded)
  altAddresses: (env.ALT_ADDRESSES || '').split(',').map((s) => s.trim()).filter(Boolean),
  slippagePct: num(env.LAUNCH_SLIPPAGE_PCT, 10),
  nonceTtlMs: 10 * 60_000,
  priorityMicroLamports: num(env.PRIORITY_MICRO_LAMPORTS, 200_000),
};
