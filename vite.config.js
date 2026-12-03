import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Dev-only middleware so the in-browser 2D Level Editor can save map JSON files
 * directly to `src/config/maps/<id>.json` with one click.
 */
function driftMapSavePlugin() {
  return {
    name: 'drift-map-save',
    configureServer(server) {
      server.middlewares.use('/__drift/save-map', (req, res, next) => {
        if (req.method !== 'POST') return next();
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
          if (body.length > 4 * 1024 * 1024) {
            res.statusCode = 413;
            res.end(JSON.stringify({ ok: false, error: 'Payload too large' }));
            req.destroy();
          }
        });
        req.on('end', () => {
          try {
            const payload = JSON.parse(body);
            const id = String(payload?.id || '').trim();
            if (!/^[a-z0-9-]+$/.test(id)) {
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ ok: false, error: 'Invalid map id' }));
              return;
            }
            const mapsDir = path.resolve(__dirname, 'src/config/maps');
            fs.mkdirSync(mapsDir, { recursive: true });
            const outPath = path.join(mapsDir, `${id}.json`);
            const formatted = JSON.stringify(payload.data, null, 2) + '\n';
            fs.writeFileSync(outPath, formatted, 'utf8');
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: true, path: `src/config/maps/${id}.json` }));
          } catch (err) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: false, error: err?.message || 'Save failed' }));
          }
        });
      });
    }
  };
}

export default defineConfig({
  base: './',
  plugins: [driftMapSavePlugin()],
  server: {
    port: 5173,
    host: true
  },
  build: {
    target: 'es2020'
  }
});
