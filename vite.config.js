import fs from 'node:fs';
import path from 'node:path';
import { constants as http } from 'node:http2';
import { defineConfig, normalizePath } from 'vite';

const MAX_MAP_BYTES = 4 * 1024 * 1024;

/**
 * Dev-only middleware so the in-browser 2D Level Editor can save map JSON files
 * directly to `src/config/maps/<id>.json` with one click.
 */
function driftMapSavePlugin() {
  const editorWrites = new Map();
  return {
    name: 'drift-map-save',
    async handleHotUpdate({ file, read }) {
      // The editor already applied this edit. A page reload would discard other unsaved maps.
      if (!editorWrites.has(file)) return;
      const saved = editorWrites.get(file);
      editorWrites.delete(file);
      if (await read() === saved) return [];
    },
    configureServer(server) {
      server.middlewares.use('/__drift/save-map', (req, res, next) => {
        if (req.method !== 'POST') return next();
        req.setEncoding('utf8');
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
          if (Buffer.byteLength(body) > MAX_MAP_BYTES) {
            res.statusCode = http.HTTP_STATUS_PAYLOAD_TOO_LARGE;
            res.end(JSON.stringify({ ok: false, error: 'Payload too large' }));
            req.destroy();
          }
        });
        req.on('end', () => {
          try {
            const payload = JSON.parse(body);
            const id = String(payload?.id || '').trim();
            if (!/^[a-z0-9-]+$/.test(id)) {
              res.statusCode = http.HTTP_STATUS_BAD_REQUEST;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ ok: false, error: 'Invalid map id' }));
              return;
            }
            const mapsDir = path.resolve(server.config.root, 'src/config/maps');
            const outPath = path.join(mapsDir, `${id}.json`);
            if (payload.data?.id !== id || !fs.existsSync(outPath)) {
              res.statusCode = http.HTTP_STATUS_BAD_REQUEST;
              res.end(JSON.stringify({ ok: false, error: 'Expected an existing map with matching ID' }));
              return;
            }
            const formatted = JSON.stringify(payload.data, null, 2) + '\n';
            fs.writeFileSync(outPath, formatted, 'utf8');
            editorWrites.set(normalizePath(outPath), formatted);
            res.statusCode = http.HTTP_STATUS_OK;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: true, path: `src/config/maps/${id}.json` }));
          } catch (err) {
            res.statusCode = http.HTTP_STATUS_INTERNAL_SERVER_ERROR;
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
