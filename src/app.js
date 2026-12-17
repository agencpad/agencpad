import express from 'express';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config, chainReady } from './config.js';
import { listAgents, PROGRAM_ID } from './agenc/index.js';
import { launchpadRouter, platformCoin } from './launchpad/index.js';
import { privateRouter } from './launchpad/private.js';
import { telegramRouter } from './telegram.js';
import { screenerRouter } from './screener/index.js';
import { siteConfig } from './web/index.js';
import { webRouter } from './web/index.js';
import { mcpRouter } from './mcp.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const wrap = (fn) => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error(e.message);
    res.status(status).json({ error: status >= 500 && !e.status ? 'something went wrong' : e.message });
  }
};

export function buildApp({ dbReady = () => true } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));
  app.use((req, res, next) => { res.set('Cache-Control', 'no-store, no-cache, must-revalidate'); res.set('Pragma', 'no-cache'); res.set('Expires', '0'); next(); });

  // Open for other sites: the public API, the SDK and the widget
  app.use((req, res, next) => {
    const open = (req.path.startsWith('/api/') && !req.path.startsWith('/api/owner')) || req.path === '/sdk.js' || req.path === '/widget.js' || req.path.startsWith('/m/');
    if (!open) return next();
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'content-type, payment-signature, x-payment');
    res.set('Access-Control-Expose-Headers', 'PAYMENT-REQUIRED, PAYMENT-RESPONSE');
    res.set('Access-Control-Max-Age', '86400');
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  const sdkFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sdk', 'index.js');
  app.get('/sdk.js', (req, res) => res.type('application/javascript').sendFile(sdkFile));
  app.get('/widget.js', (req, res) => res.type('application/javascript').sendFile(path.join(publicDir, 'widget.js')));

  app.get('/api/health', (req, res) => res.json({ ok: true, db: dbReady(), chain: chainReady(), time: new Date().toISOString() }));
  app.get('/api/config', wrap(async () => {
    const out = { program: PROGRAM_ID.toBase58(), agencToken: config.agencToken };
    const pc = config.tokenCa ? null : await platformCoin().catch(() => null);
    const ca = config.tokenCa || pc?.mint;
    if (ca) Object.assign(out, { tokenCa: ca, ticker: config.tokenTicker || pc?.symbol || null, buyUrl: `https://pump.fun/coin/${ca}` });
    return out;
  }));
  app.use('/api', (req, res, next) => (dbReady() || req.path === '/agents' ? next() : res.status(503).json({ error: 'not available yet' })));
  app.get('/api/agents', wrap(async () => { if (!chainReady()) return { agents: [], listings: [] }; return listAgents(); }));
  app.use(telegramRouter());
  app.use(screenerRouter(siteConfig));
  app.use(privateRouter());
  app.use(mcpRouter());
  app.use(webRouter());
  app.use(launchpadRouter());
  app.use('/api', (req, res) => res.status(404).json({ error: 'not found' }));

  // clean URLs: /x -> public/x.html, .html paths redirect to the clean form
  app.get(/\.html$/, (req, res) => res.redirect(301, req.path.replace(/(index)?\.html$/, '') || '/'));
  app.use(express.static(publicDir, { index: 'index.html', extensions: ['html'], etag: false, lastModified: false }));
  app.use((req, res) => {
    const f = path.join(publicDir, '404.html');
    if (existsSync(f)) return res.status(404).sendFile(f);
    res.status(404).sendFile(path.join(publicDir, 'index.html'));
  });
  return app;
}
