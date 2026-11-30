/*
 * GPU frame profiler (dev tool). Run from the browser console in `npm run dev`:
 *
 *   await __drift.profile()            // default: 40 measured frames per configuration
 *   await __drift.profile({ frames: 80 })
 *
 * Two complementary measurements, both using EXT_disjoint_timer_query_webgl2:
 *
 * 1. Per-pass timing — each EffectComposer pass is wrapped in its own GPU timer query:
 *      RenderPass (scene + shadow maps) │ UnrealBloomPass │ grade ShaderPass │ OutputPass
 *
 * 2. Category ablation — the scene pass can't be split per draw call cheaply, so instead
 *    each content category is hidden and the GPU-time drop is its cost. Hidden and visible
 *    blocks are interleaved in paired ABBA rounds so GPU clock drift (big in background
 *    tabs) cancels; noiseMs is the disagreement between rounds.
 *
 *      [vis│hid] [hid│vis] [vis│hid] [hid│vis]   → savedMs = median of per-round deltas
 *
 * Results are approximate: hiding one thing can change overdraw/early-z for others,
 * and GPU clocks vary. Treat deltas below the baseline spread as noise.
 */

// Frames rendered after each config change before measuring (shader recompiles, query latency)
const WARMUP_FRAMES = 12;
// Frames after a cheap toggle (visibility) / a render-target resize before recording
const VIS_WARM_FRAMES = 1;
const RES_WARM_FRAMES = 3;
// Paired A/B rounds per experiment; total measured frames are split across them
const ROUNDS = 4;
const DEFAULT_MEASURE_FRAMES = 48;

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
const waitFrames = async (n) => {
  for (let i = 0; i < n; i++) await nextFrame();
};
const median = (a) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};

/** Wrap every composer pass with a GPU timer query; results land in `sink[passName]`. */
function instrumentPasses(gl, ext, composer, state) {
  const originals = [];
  composer.passes.forEach((pass, idx) => {
    const name = `${idx}:${pass.constructor.name}`;
    const orig = pass.render;
    originals.push([pass, orig]);
    pass.render = function (...args) {
      const q = gl.createQuery();
      gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
      orig.apply(this, args);
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      state.pending.push({ q, name, bucket: state.bucket, frame: state.frame });
    };
  });
  return () => originals.forEach(([pass, orig]) => (pass.render = orig));
}

/** Collect finished queries into state.results[bucket][frame][passName] = ms. */
function pollQueries(gl, ext, state) {
  const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
  const still = [];
  for (const p of state.pending) {
    if (!gl.getQueryParameter(p.q, gl.QUERY_RESULT_AVAILABLE)) {
      still.push(p);
      continue;
    }
    if (!disjoint && p.bucket) {
      const ms = gl.getQueryParameter(p.q, gl.QUERY_RESULT) / 1e6;
      const b = (state.results[p.bucket] ??= {});
      const f = (b[p.frame] ??= {});
      f[p.name] = ms;
    }
    gl.deleteQuery(p.q);
  }
  state.pending = still;
}

export async function runFrameProfile(ctx, { frames = DEFAULT_MEASURE_FRAMES } = {}) {
  const { renderer, composer, scene, environment, skybox, lightingRig, perf } = ctx;
  const gl = renderer.getContext();
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (!ext) throw new Error('EXT_disjoint_timer_query_webgl2 not available in this browser');

  // The overlay's whole-frame timer would nest with ours (illegal), so pause it
  if (perf) perf.gpu.suspended = true;

  const state = { pending: [], results: {}, bucket: null, frame: 0, draw: {} };
  const restorePasses = instrumentPasses(gl, ext, composer, state);

  // Poll every frame while profiling
  let polling = true;
  (function poll() {
    if (!polling) return;
    pollQueries(gl, ext, state);
    state.frame++;
    requestAnimationFrame(poll);
  })();

  // Record a block of frames into `bucket`. Queries are tagged at submission, so results
  // that resolve frames later still land in the right bucket (no latency warmup needed).
  const block = async (bucket, n) => {
    state.bucket = bucket;
    await waitFrames(n);
    state.bucket = null;
    const r = renderer.info.render; // info is reset once per frame by the overlay
    state.draw[bucket] = { calls: r.calls, triangles: r.triangles };
  };

  const ship = ctx.getShip();
  const trails = ctx.getTrails();
  const gateGroups = new Set(environment.gates.map((g) => g.group));
  const hideAll = (objs) => {
    let prev = [];
    return {
      apply: () => {
        prev = objs.map((o) => o.visible);
        objs.forEach((o) => (o.visible = false));
      },
      revert: () => objs.forEach((o, i) => (o.visible = prev[i] ?? true))
    };
  };

  // Each experiment: apply() removes a cost, revert() restores it
  const experiments = [
    ['Skybox (nebula sphere)', [skybox.mesh]],
    ['Asteroids (3 LODs)', environment.asteroidGroups.flatMap((g) => g.lodMeshes)],
    ['Debris', environment.debrisGroups.map((g) => g.mesh)],
    ['Nebula cloud sprites', environment.cloudSprites.map((c) => c.sprite)],
    ['Dust points', [environment.dustPoints]],
    ['Planets + moons', [environment.celestialGroup]],
    ['Dead ring gates', [...gateGroups]],
    ['Derelict stations/vessels', environment.megaGroup.children.filter((c) => !gateGroups.has(c))],
    ['Ship hull (no exhaust)', ship.group.children.filter((c) => !ship.plumes.some((p) => isAncestor(c, p)))],
    ['Engine exhaust', ship.plumes],
    ['Contrails', trails.map((t) => t.trail.mesh)]
  ]
    .filter(([, objs]) => objs.length)
    .map(([name, objs]) => ({ name: `hide ${name}`, warm: VIS_WARM_FRAMES, ...hideAll(objs) }));

  const sun = lightingRig.sunLight;
  experiments.push({
    name: 'Sun shadows off',
    warm: VIS_WARM_FRAMES,
    prewarm: true, // first toggle compiles the no-shadow shader variants
    apply: () => (sun.castShadow = false),
    revert: () => (sun.castShadow = true)
  });
  const pr = renderer.getPixelRatio();
  if (pr > 1) {
    experiments.push({
      name: `Pixel ratio ${pr}x → 1x`,
      warm: RES_WARM_FRAMES,
      apply: () => {
        renderer.setPixelRatio(1);
        composer.setPixelRatio(1);
      },
      revert: () => {
        renderer.setPixelRatio(pr);
        composer.setPixelRatio(pr);
      }
    });
  }

  // Paired, interleaved rounds (ABBA order) so slow GPU-clock drift cancels out:
  //   round 0: base, test   round 1: test, base   round 2: base, test ...
  const blockFrames = Math.max(3, Math.round(frames / (2 * ROUNDS)));
  try {
    for (const ex of experiments) {
      if (ex.prewarm) {
        ex.apply();
        await waitFrames(WARMUP_FRAMES);
        ex.revert();
        await waitFrames(WARMUP_FRAMES);
      }
      for (let r = 0; r < ROUNDS; r++) {
        const order = r % 2 === 0 ? ['base', 'test'] : ['test', 'base'];
        for (const which of order) {
          if (which === 'test') ex.apply();
          else ex.revert();
          await waitFrames(ex.warm);
          await block(`${ex.name}|${which}|${r}`, blockFrames);
        }
      }
      ex.revert();
    }
    await waitFrames(WARMUP_FRAMES); // let the last queries resolve
    pollQueries(gl, ext, state);
  } finally {
    polling = false;
    restorePasses();
    for (const ex of experiments) ex.revert();
    if (perf) perf.gpu.suspended = false;
  }

  // ---- Summarise ----
  const frameTotals = (bucket) =>
    Object.values(state.results[bucket] ?? {}).map((f) => Object.values(f).reduce((s, v) => s + v, 0));

  // Per-pass medians over every baseline block
  const passSamples = {};
  const baseTotals = [];
  for (const [bucket, framesMap] of Object.entries(state.results)) {
    if (!bucket.includes('|base|')) continue;
    for (const f of Object.values(framesMap)) {
      baseTotals.push(Object.values(f).reduce((a, v) => a + v, 0));
      for (const [k, v] of Object.entries(f)) (passSamples[k] ??= []).push(v);
    }
  }
  const passesMs = Object.fromEntries(Object.entries(passSamples).map(([k, v]) => [k, +median(v).toFixed(2)]));
  const baseMs = median(baseTotals);

  const ablation = experiments
    .map((ex) => {
      const diffs = [];
      for (let r = 0; r < ROUNDS; r++) {
        const b = median(frameTotals(`${ex.name}|base|${r}`));
        const t = median(frameTotals(`${ex.name}|test|${r}`));
        if (Number.isFinite(b) && Number.isFinite(t)) diffs.push(b - t);
      }
      const saved = median(diffs);
      const spread = diffs.length ? (Math.max(...diffs) - Math.min(...diffs)) / 2 : NaN;
      const bd = state.draw[`${ex.name}|base|0`];
      const td = state.draw[`${ex.name}|test|0`];
      return {
        config: ex.name,
        savedMs: +saved.toFixed(2),
        noiseMs: +spread.toFixed(2), // ± half the range across paired rounds
        savedPct: +((saved / baseMs) * 100).toFixed(1),
        drawCalls: (bd?.calls ?? 0) - (td?.calls ?? 0),
        triangles: (bd?.triangles ?? 0) - (td?.triangles ?? 0)
      };
    })
    .sort((a, b) => b.savedMs - a.savedMs);

  const report = {
    baselineGpuMs: +baseMs.toFixed(2),
    baselineSpreadMs: {
      p10: +[...baseTotals].sort((a, b) => a - b)[Math.floor(baseTotals.length * 0.1)]?.toFixed(2),
      p90: +[...baseTotals].sort((a, b) => a - b)[Math.floor(baseTotals.length * 0.9)]?.toFixed(2)
    },
    passesMs,
    ablation,
    rounds: ROUNDS,
    framesPerBlock: blockFrames,
    resolution: `${renderer.domElement.width}×${renderer.domElement.height}`
  };
  console.log('Pass GPU times (ms):', report.passesMs);
  console.table(ablation);
  return report;
}

function isAncestor(maybeParent, obj) {
  for (let o = obj; o; o = o.parent) if (o === maybeParent) return true;
  return false;
}
