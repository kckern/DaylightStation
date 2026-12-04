import fs from 'node:fs';
// Frontend-only Vite for the Bank harness. Proxies the market API to
// server.mjs (the real market composition); every other /api call is refused.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import appConfigFn from '../../../frontend/vite.config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../../..');
const PORT = Number(process.env.HARNESS_PORT || 5301);
const API = `http://127.0.0.1:${Number(process.env.MARKET_PORT || 5302)}`;

const faceSvg = (id) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="hsl(${[...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)},45%,32%)"/><circle cx="50" cy="40" r="20" fill="#ddd"/><path d="M14 100c2-26 18-36 36-36s34 10 36 36z" fill="#ddd"/></svg>`;

function harnessAssets() {
  return {
    name: 'bank-harness-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url || '').split('?')[0];
        if (url === '/admin' || url.startsWith('/admin/')) { req.url = '/admin.html'; return next(); }
        const m = url.match(/^\/(?:api\/v1\/)?static\/img\/users\/(.+)$/);
        if (m) { res.setHeader('Content-Type', 'image/svg+xml'); res.end(faceSvg(m[1])); return; }
        if ((url.startsWith('/api/') && !url.startsWith('/api/v1/economy/market') && !url.startsWith('/api/v1/admin/economy')) || url.startsWith('/ws')) {
          res.statusCode = 404; res.end(`harness: unstubbed backend call ${url}`); return;
        }
        next();
      });
    },
  };
}

export default async (env = {}) => {
  const app = await appConfigFn({ mode: 'development', command: 'serve', ...env });
  const appAlias = app.resolve?.alias || {};
  return {
    root: here,
    cacheDir: path.join(repoRoot, 'tests/manual-harnesses/out/.vite-bank-harness-cache'),
    define: app.define,
    css: app.css,
    plugins: [...(app.plugins || []), harnessAssets()],
    resolve: { dedupe: app.resolve?.dedupe, alias: [{ find: /^@\/lib\/logging\/Logger\.js$/, replacement: path.join(here, 'stubs/logger.js') },
      // The harness entries sit outside frontend/: resolve its packages from there.
      ...['react-dom', 'react', 'react-router-dom', 'react-router', '@mantine/core', '@mantine/notifications', '@mantine/hooks', '@mantine/dates', '@tabler/icons-react'].map((pkg) => ({ find: new RegExp(`^${pkg.replace('/', '\\/')}(/.*)?$`), replacement: `${fs.realpathSync(path.join(repoRoot, 'frontend/node_modules', pkg))}$1` })), ...Object.entries(appAlias).map(([find, replacement]) => ({ find, replacement }))] },
    server: { host: '127.0.0.1', port: PORT, strictPort: true, fs: { strict: false }, watch: null, proxy: { '/api/v1/economy/market': API, '/api/v1/admin/economy': API, '/__touch': API, '/__printed': API } },
    optimizeDeps: { entries: [path.join(here, 'index.html'), path.join(here, 'admin.html')] },
  };
};
