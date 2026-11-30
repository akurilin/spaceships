import * as THREE from 'three';

/*
 * Performance overlay (bottom-right). Toggle with the ` (backquote) key.
 *
 *   ┌ PERFORMANCE ───────────── 60 FPS ┐
 *   │ ▁▁▂▁▁▁▃▁▁▁▁▁▁▁▂▁ frame-time graph  │  ← bars per frame, 16.7 / 33.3 ms guide lines
 *   │ Frame / 1% low / CPU update/render │
 *   │ GPU time (if timer queries exist)  │
 *   │ Draw calls / tris / textures / ... │
 *   │ Heap / resolution / scene objects  │
 *   └───────────────────────────────────┘
 *
 * Per-frame usage from the render loop:
 *   perf.beginFrame();   // top of animate()
 *   perf.markUpdate();   // game logic done, about to render
 *   perf.endFrame();     // after composer.render()
 */

// Frames of history kept for the graph and percentile stats (~5 s at 60 fps)
const HISTORY = 300;
// Text panel refresh rate; the graph redraws every frame
const TEXT_REFRESH_MS = 250;
// Scene-graph census is a full traverse, so do it rarely
const SCENE_CENSUS_MS = 1000;
// Graph scale: the top of the graph = this many milliseconds
const GRAPH_MAX_MS = 50;
const TARGET_60_MS = 1000 / 60;
const TARGET_30_MS = 1000 / 30;
// Frame-time colour bands for the graph bars and FPS readout
const COLOR_GOOD = '#8fa67a';
const COLOR_WARN = '#c9a24a';
const COLOR_BAD = '#b4443a';
const TOGGLE_KEY = 'Backquote';
const STORAGE_KEY = 'drift.perfOverlay.visible';

const colorForMs = (ms) => (ms <= TARGET_60_MS * 1.1 ? COLOR_GOOD : ms <= TARGET_30_MS ? COLOR_WARN : COLOR_BAD);
const fmtInt = (n) => n.toLocaleString('en-US');
const fmtMs = (ms) => (ms == null ? 'n/a' : `${ms.toFixed(2)} ms`);
const fmtMB = (bytes) => `${(bytes / 1048576).toFixed(0)} MB`;

/** GPU frame time via EXT_disjoint_timer_query_webgl2 (async; results arrive a few frames late). */
class GpuTimer {
  constructor(gl) {
    this.gl = gl;
    this.ext = gl.getExtension?.('EXT_disjoint_timer_query_webgl2') ?? null;
    this.pending = [];
    this.active = null;
    this.lastMs = null;
  }

  get supported() {
    return !!this.ext;
  }

  begin() {
    // `suspended` lets the frame profiler run its own (non-nestable) timer queries
    if (!this.ext || this.active || this.suspended) return;
    const q = this.gl.createQuery();
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.active = q;
  }

  end() {
    if (!this.ext || !this.active) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push(this.active);
    this.active = null;
    this._poll();
  }

  _poll() {
    const gl = this.gl;
    // A "disjoint" event (GPU clock reset, context switch) invalidates in-flight results
    const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT);
    while (this.pending.length) {
      const q = this.pending[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      if (!disjoint) this.lastMs = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
      gl.deleteQuery(q);
      this.pending.shift();
    }
  }
}

export class PerfOverlay {
  constructor({ renderer, scene, container = document.body, initialVisible = null }) {
    this.renderer = renderer;
    this.scene = scene;
    this._initialVisible = initialVisible;

    // EffectComposer renders several passes per frame; with autoReset each pass would wipe
    // the previous one's counts. Reset once per frame instead so stats cover the whole frame.
    renderer.info.autoReset = false;

    this.gpu = new GpuTimer(renderer.getContext());

    this.frameMs = new Float32Array(HISTORY);
    this.updateMs = new Float32Array(HISTORY);
    this.renderMs = new Float32Array(HISTORY);
    this.head = 0;
    this.count = 0;

    this.lastFrameStart = 0;
    this.frameStart = 0;
    this.updateEnd = 0;
    this.lastTextUpdate = 0;
    this.lastCensus = 0;
    this.census = { objects: 0, meshes: 0, lights: 0, visible: 0 };
    this.frameCalls = { calls: 0, triangles: 0, points: 0, lines: 0 };

    this._buildDom(container);
    this._bindToggle();
  }

  _buildDom(container) {
    const el = document.createElement('div');
    el.className = 'perf-overlay';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = `
      <div class="perf-head"><span>Performance</span><span class="perf-fps"></span></div>
      <canvas class="perf-graph" width="${HISTORY}" height="56"></canvas>
      <div class="perf-grid"></div>
      <div class="perf-foot">\` to hide</div>
    `;
    container.appendChild(el);
    this.el = el;
    this.fpsEl = el.querySelector('.perf-fps');
    this.gridEl = el.querySelector('.perf-grid');
    this.graph = el.querySelector('.perf-graph');
    this.g = this.graph.getContext('2d');

    let visible = false;
    if (typeof this._initialVisible === 'boolean') {
      visible = this._initialVisible;
    } else {
      try {
        visible = localStorage.getItem(STORAGE_KEY) === '1';
      } catch {
        visible = false;
      }
    }
    this.setVisible(visible, false);
  }

  _bindToggle() {
    window.addEventListener('keydown', (e) => {
      if (e.code === TOGGLE_KEY && !e.repeat) this.setVisible(!this.visible);
    });
  }

  setVisible(v, persist = true) {
    this.visible = v;
    this.el.classList.toggle('hidden', !v);
    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, v ? '1' : '0');
      } catch {
        /* ignore */
      }
    }
  }

  beginFrame() {
    this.frameStart = performance.now();
    this.renderer.info.reset();
    this.gpu.begin();
  }

  markUpdate() {
    this.updateEnd = performance.now();
  }

  endFrame() {
    const now = performance.now();
    this.gpu.end();

    // Capture the summed render counts before the next frame resets them
    const r = this.renderer.info.render;
    this.frameCalls.calls = r.calls;
    this.frameCalls.triangles = r.triangles;
    this.frameCalls.points = r.points;
    this.frameCalls.lines = r.lines;

    // Frame time = start-to-start interval (what the player feels), not just our CPU work
    const interval = this.lastFrameStart ? this.frameStart - this.lastFrameStart : 0;
    this.lastFrameStart = this.frameStart;
    if (interval > 0) {
      const i = this.head;
      this.frameMs[i] = interval;
      this.updateMs[i] = (this.updateEnd || this.frameStart) - this.frameStart;
      this.renderMs[i] = now - (this.updateEnd || this.frameStart);
      this.head = (i + 1) % HISTORY;
      this.count = Math.min(this.count + 1, HISTORY);
    }

    if (!this.visible) return;
    this._drawGraph();
    if (now - this.lastCensus > SCENE_CENSUS_MS) {
      this._takeCensus();
      this.lastCensus = now;
    }
    if (now - this.lastTextUpdate > TEXT_REFRESH_MS) {
      this._updateText();
      this.lastTextUpdate = now;
    }
  }

  _takeCensus() {
    const c = { objects: 0, meshes: 0, lights: 0, visible: 0 };
    this.scene.traverse((o) => {
      c.objects++;
      if (o.isMesh || o.isPoints || o.isLine) c.meshes++;
      if (o.isLight) c.lights++;
      if (o.visible) c.visible++;
    });
    this.census = c;
  }

  /** Stats over the last `n` frames (most recent first). */
  _stats(arr, n) {
    let sum = 0;
    let max = 0;
    const vals = [];
    for (let k = 0; k < n; k++) {
      const v = arr[(this.head - 1 - k + HISTORY) % HISTORY];
      sum += v;
      if (v > max) max = v;
      vals.push(v);
    }
    vals.sort((a, b) => a - b);
    // "1% low" FPS = FPS at the 99th-percentile frame time
    const p99 = vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.99))] || 0;
    return { avg: n ? sum / n : 0, max, p99 };
  }

  _drawGraph() {
    const { g, graph } = this;
    const w = graph.width;
    const h = graph.height;
    g.clearRect(0, 0, w, h);
    const y = (ms) => h - Math.min(ms / GRAPH_MAX_MS, 1) * h;

    // Oldest on the left, newest on the right; one pixel column per frame
    for (let k = 0; k < this.count; k++) {
      const idx = (this.head - this.count + k + HISTORY) % HISTORY;
      const ms = this.frameMs[idx];
      const x = w - this.count + k;
      g.fillStyle = colorForMs(ms);
      g.globalAlpha = 0.75;
      g.fillRect(x, y(ms), 1, h - y(ms));
      // CPU share of the frame drawn as a brighter cap at the bottom
      g.globalAlpha = 0.9;
      g.fillStyle = 'rgba(217, 209, 193, 0.55)';
      const cpu = this.updateMs[idx] + this.renderMs[idx];
      g.fillRect(x, y(cpu), 1, h - y(cpu));
    }
    g.globalAlpha = 1;

    // Budget guide lines: 60 fps and 30 fps
    g.fillStyle = 'rgba(217, 209, 193, 0.35)';
    g.fillRect(0, Math.round(y(TARGET_60_MS)), w, 1);
    g.fillStyle = 'rgba(180, 68, 58, 0.45)';
    g.fillRect(0, Math.round(y(TARGET_30_MS)), w, 1);
  }

  _updateText() {
    const n = Math.min(this.count, 60); // ~1 s window for the headline numbers
    const frame = this._stats(this.frameMs, n);
    const frameLong = this._stats(this.frameMs, this.count);
    const upd = this._stats(this.updateMs, n);
    const ren = this._stats(this.renderMs, n);
    const fps = frame.avg ? 1000 / frame.avg : 0;
    const low = frameLong.p99 ? 1000 / frameLong.p99 : 0;

    this.fpsEl.textContent = `${fps.toFixed(0)} FPS`;
    this.fpsEl.style.color = colorForMs(frame.avg);

    const info = this.renderer.info;
    const fc = this.frameCalls;
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const mem = performance.memory; // Chromium only
    const gpuMs = this.gpu.supported ? this.gpu.lastMs : null;

    const rows = [
      ['Frame', `${fmtMs(frame.avg)} · max ${frame.max.toFixed(1)}`],
      ['1% low', `${low.toFixed(0)} FPS`],
      ['CPU update', fmtMs(upd.avg)],
      ['CPU render', fmtMs(ren.avg)],
      ['GPU', this.gpu.supported ? fmtMs(gpuMs) : 'n/a (no timer query)'],
      ['Draw calls', fmtInt(fc.calls)],
      ['Triangles', fmtInt(fc.triangles)],
      ['Pts / lines', `${fmtInt(fc.points)} / ${fmtInt(fc.lines)}`],
      ['Geometries', fmtInt(info.memory.geometries)],
      ['Textures', fmtInt(info.memory.textures)],
      ['Shaders', fmtInt(info.programs?.length ?? 0)],
      ['Objects', `${fmtInt(this.census.objects)} (${fmtInt(this.census.meshes)} drawable)`],
      ['Lights', fmtInt(this.census.lights)],
      ['JS heap', mem ? `${fmtMB(mem.usedJSHeapSize)} / ${fmtMB(mem.jsHeapSizeLimit)}` : 'n/a'],
      ['Resolution', `${size.x}×${size.y} @${this.renderer.getPixelRatio().toFixed(2)}x`]
    ];
    this.gridEl.innerHTML = rows.map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join('');
  }
}
