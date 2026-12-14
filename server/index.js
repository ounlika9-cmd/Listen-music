import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { PORT, PUBLIC_DIR, ensureStorageDirs, getLanUrls } from './config.js';
import { createApiRouter } from './routes/api.js';

export async function createApp() {
  ensureStorageDirs();

  const app = express();
  app.disable('x-powered-by');

  app.use(express.json({ limit: '2mb' }));

  app.use('/api', createApiRouter());

  app.get('/sw.js', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(PUBLIC_DIR, 'sw.js'));
  });

  app.get('/manifest.webmanifest', (_req, res) => {
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.sendFile(path.join(PUBLIC_DIR, 'manifest.webmanifest'));
  });

  app.get('/admin', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'admin.html'));
  });

  app.use(express.static(PUBLIC_DIR, { maxAge: '1h' }));

  app.use((err, _req, res, _next) => {
    const status = err.status || 400;
    res.status(status).json({ error: err.message || 'Server error' });
  });

  return app;
}

let cachedAppPromise = null;
export function getApp() {
  if (!cachedAppPromise) {
    cachedAppPromise = createApp();
  }
  return cachedAppPromise;
}

const currentFile = fileURLToPath(import.meta.url);
const isMain = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(currentFile);

if (isMain) {
  const app = await createApp();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n  SoraSound Music Player running at:`);
    console.log(`  - Local:   http://localhost:${PORT}`);
    for (const url of getLanUrls(PORT)) {
      console.log(`  - Mobile:  ${url}`);
    }
    console.log('');
  });
}
