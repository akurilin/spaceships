import assert from 'node:assert/strict';
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { test } from 'node:test';
import { createServer } from 'vite';
import config from '../vite.config.js';
import { MAPS } from '../src/config/maps.js';
import { hydrateMapData, resolveMapAnchors, serializeMapData } from '../src/config/mapSchema.js';

test('all playable maps preserve site geometry and world anchors through JSON', async () => {
  const files = await readdir('src/config/maps');
  assert.deepEqual(MAPS.map(map => map.id + '.json').sort(), files.filter(f => f.endsWith('.json')).sort());
  for (const map of MAPS) {
    assert.ok(map.sites.length);
    assert.equal(map.volumetricClouds, undefined);
    for (const key of ['gates', 'derelicts', 'heroDebris', 'heroAsteroids']) {
      assert.equal(map.layout[key], undefined);
    }
    const saved = JSON.parse(JSON.stringify(serializeMapData(map)));
    const loaded = hydrateMapData(saved);
    assert.deepEqual(loaded.sites, map.sites);
    assert.deepEqual(resolveMapAnchors(loaded).sites, resolveMapAnchors(map).sites);
    assert.deepEqual(serializeMapData(loaded), saved);
  }
  const ember = MAPS.find(map => map.id === 'ember-veil');
  assert.equal(ember.sites.flatMap(site => site.volumetricClouds).length, 1);
});

test('save each edited map through Vite and reload the actual registry', async t => {
  // Use a fresh module graph and disposable files so saves never touch authored maps.
  const root = await mkdtemp('.map-test-');
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp('src', root + '/src', { recursive: true });
  const server = await createServer({
    root, configFile: false, plugins: config.plugins, optimizeDeps: { noDiscovery: true },
    server: { host: '127.0.0.1', port: 0, watch: null }
  });
  t.after(() => server.close());
  await server.listen();
  const expected = [];
  for (const original of MAPS) {
    const map = structuredClone(original);
    map.sites[0].arrival.pos[0] += 0.123456789;
    map.sites[0].storyNote = 'Edited ✦ ' + map.id;
    const data = serializeMapData(map);
    const response = await fetch(new URL('/__drift/save-map', server.resolvedUrls.local[0]), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: map.id, data })
    });
    assert.deepEqual(await response.json(), { ok: true, path: map._sourceFile });
    expected.push(data);
  }
  const { MAPS: reloaded } = await import('../' + root + '/src/config/maps.js');
  assert.deepEqual(reloaded.map(serializeMapData), expected);
});
