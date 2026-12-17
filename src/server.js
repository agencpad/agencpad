import { config, chainReady } from './config.js';
import { connectDb } from './db.js';
import { buildApp } from './app.js';
import { fetchProtocol } from './agenc/index.js';

let dbOk = false;
const app = buildApp({ dbReady: () => dbOk });
app.listen(config.port, () => console.log(`listening on :${config.port}`));

async function boot() {
  if (!config.mongoUri) { console.log('MONGO_URI not set, running with empty state'); return; }
  await connectDb();
  dbOk = true;
  if (!chainReady()) { console.log('HELIUS_API_KEY not set, nothing will be sent on chain'); return; }
  const p = await fetchProtocol().catch(() => null);
  if (p) console.log(`AgenC protocol: surface revision ${p.surface_revision}, paused ${p.protocol_paused}`);
}
boot().catch((e) => { console.error('boot failed:', e.message); });
