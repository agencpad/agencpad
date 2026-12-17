const env = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

const LAMPORTS = 1_000_000_000;

export const config = {
  port: num(env.PORT, 3000),
  mongoUri: env.MONGO_URI || '',
  dbName: env.MONGO_DB || 'agencpad',
  heliusKey: env.HELIUS_API_KEY || '',
  // Optional comma separated override list, tried after Helius
  extraRpcs: (env.RPC_URLS || '').split(',').map((s) => s.trim()).filter(Boolean),
  publicRpcs: env.RPC_URLS
    ? []
    : ['https://api.mainnet-beta.solana.com', 'https://solana-rpc.publicnode.com', 'https://solana.drpc.org'],
  programId: env.AGENC_PROGRAM_ID || 'HJsZ53Zb27b8QMRbQpuDngE44AdwCGxvEZr61Zmxw1xK',
  agencToken: '5yC9BM8KUsJTPbWPLfA2N8qH1s9V8DQ3Vcw1G6Jdpump',
  tokenCa: env.TOKEN_CA || '',
  tokenTicker: env.TOKEN_TICKER || '',
  publicUrl: env.PUBLIC_URL || 'https://agencpad.lol',
  LAMPORTS,
};

export const rpcList = () => [
  ...(config.heliusKey ? [`https://mainnet.helius-rpc.com/?api-key=${config.heliusKey}`] : []),
  ...config.extraRpcs,
  ...config.publicRpcs,
];

// Nothing goes on chain until both a database and an RPC key/override are configured
export const chainReady = () => Boolean(config.mongoUri && (config.heliusKey || config.extraRpcs.length));
