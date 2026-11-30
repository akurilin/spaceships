import { DEFAULT_WARP_DURATION, WARP_MIN_DURATION, WARP_MAX_DURATION } from '../flight/warpArrival.js';

export class SoundEngine {
  constructor({ enabled = true } = {}) {
    // When disabled, init() never creates an AudioContext, so every play/update call no-ops
    this.enabled = enabled;
    this.ctx = null;
    this.master = null;
    this.muted = false;
    this.started = false;
    this.engineOsc1 = null;
    this.engineOsc2 = null;
    this.engineFilter = null;
    this.engineGain = null;
    this._lastShieldImpactTime = -1;
  }

  init() {
    if (!this.enabled) return;
    if (this.started) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    try {
      this.ctx = new AudioCtx();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.32;
      this.master.connect(this.ctx.destination);

      // 1. Warm Homeworld-inspired cosmic ambient drone (fifth + octave soft sine/triangle)
      const padGain = this.ctx.createGain();
      padGain.gain.value = 0.14;
      const padFilter = this.ctx.createBiquadFilter();
      padFilter.type = 'lowpass';
      padFilter.frequency.value = 340;
      padFilter.connect(padGain);
      padGain.connect(this.master);

      const freqs = [55.0, 82.41, 110.0, 164.81];
      freqs.forEach((f, idx) => {
        const osc = this.ctx.createOscillator();
        osc.type = idx % 2 === 0 ? 'sine' : 'triangle';
        osc.frequency.value = f;
        osc.detune.value = (idx - 1.5) * 4.5;
        osc.connect(padFilter);
        osc.start();
      });

      // 2. Smooth velocity-reactive engine thruster hum
      this.engineGain = this.ctx.createGain();
      this.engineGain.gain.value = 0.05;
      this.engineFilter = this.ctx.createBiquadFilter();
      this.engineFilter.type = 'lowpass';
      this.engineFilter.frequency.value = 180;
      this.engineFilter.Q.value = 1.6;
      this.engineFilter.connect(this.engineGain);
      this.engineGain.connect(this.master);

      this.engineOsc1 = this.ctx.createOscillator();
      this.engineOsc1.type = 'sawtooth';
      this.engineOsc1.frequency.value = 64;
      this.engineOsc1.connect(this.engineFilter);
      this.engineOsc1.start();

      this.engineOsc2 = this.ctx.createOscillator();
      this.engineOsc2.type = 'triangle';
      this.engineOsc2.frequency.value = 96;
      this.engineOsc2.connect(this.engineFilter);
      this.engineOsc2.start();

      this.started = true;
    } catch {
      // Ignore audio errors on restricted environments
    }
  }

  setMuted(muted) {
    this.muted = muted;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(muted ? 0 : 0.32, this.ctx.currentTime, 0.08);
    }
  }

  update(throttle, inFlight) {
    if (!this.started || !this.ctx || !this.engineOsc1) return;
    const now = this.ctx.currentTime;
    const targetFreq = inFlight ? 56 + throttle * 64 : 44;
    const targetFilter = inFlight ? 160 + throttle * 460 : 110;
    const targetGain = inFlight ? 0.06 + throttle * 0.14 : 0.03;

    this.engineOsc1.frequency.setTargetAtTime(targetFreq, now, 0.1);
    this.engineOsc2.frequency.setTargetAtTime(targetFreq * 1.502, now, 0.1);
    this.engineFilter.frequency.setTargetAtTime(targetFilter, now, 0.1);
    this.engineGain.gain.setTargetAtTime(targetGain, now, 0.12);
  }

  playRollWhoosh() {
    if (!this.started || this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.18);
    osc.frequency.exponentialRampToValueAtTime(110, now + 0.5);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.1);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.52);

    osc.connect(gain);
    gain.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.55);
  }

  playGateChime() {
    if (!this.started || this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    [330, 495, 660].forEach((freq, i) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.055);
      gain.gain.setValueAtTime(0.001, now + i * 0.055);
      gain.gain.linearRampToValueAtTime(0.12, now + i * 0.055 + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.055 + 1.15);

      osc.connect(gain);
      gain.connect(this.master);
      osc.start(now + i * 0.055);
      osc.stop(now + i * 0.055 + 1.2);
    });
  }

  playWarpArrival(duration = DEFAULT_WARP_DURATION) {
    if (!this.started || this.muted || !this.ctx || duration <= WARP_MIN_DURATION) return;
    const now = this.ctx.currentTime;
    // 0.2s floor keeps very short warps audible as a boom rather than a click
    const dur = Math.max(0.2, Math.min(WARP_MAX_DURATION, duration));

    // 1. Deep gravity-well sub-bass warp snap ("THOOM"), scaled to warp duration
    const sub = this.ctx.createOscillator();
    const subGain = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(140, now);
    sub.frequency.exponentialRampToValueAtTime(34, now + dur * 0.78);
    subGain.gain.setValueAtTime(0.001, now);
    subGain.gain.linearRampToValueAtTime(0.32, now + Math.min(0.05, dur * 0.04));
    subGain.gain.exponentialRampToValueAtTime(0.001, now + dur * 0.96);
    sub.connect(subGain);
    subGain.connect(this.master);
    sub.start(now);
    sub.stop(now + dur + 0.04);

    // 2. High-to-low Doppler hyperspace plasma deceleration sweep scaled to duration
    const sweepFilter = this.ctx.createBiquadFilter();
    sweepFilter.type = 'bandpass';
    sweepFilter.frequency.setValueAtTime(1600, now);
    sweepFilter.frequency.exponentialRampToValueAtTime(140, now + dur * 0.88);
    sweepFilter.Q.value = 2.4;
    sweepFilter.connect(this.master);

    [520, 780].forEach((startFreq, i) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = i === 0 ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(startFreq, now);
      osc.frequency.exponentialRampToValueAtTime(startFreq * 0.14, now + dur * 0.9);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(i === 0 ? 0.11 : 0.08, now + Math.min(0.06, dur * 0.05));
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur * 0.95);
      osc.connect(gain);
      gain.connect(sweepFilter);
      osc.start(now);
      osc.stop(now + dur + 0.04);
    });
  }

  playShieldImpact(intensity = 1.0) {
    if (!this.started || this.muted || !this.ctx) return;
    const now = this.ctx.currentTime;
    // Cooldown prevents audio spam while glancing/sliding across an obstacle
    if (now - this._lastShieldImpactTime < 0.14) return;
    this._lastShieldImpactTime = now;

    const lvl = Math.max(0.3, Math.min(1.3, intensity));

    // 1. Sub-bass shield deflection thump
    const thump = this.ctx.createOscillator();
    const thumpGain = this.ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(155 * (0.9 + lvl * 0.18), now);
    thump.frequency.exponentialRampToValueAtTime(46, now + 0.24);
    thumpGain.gain.setValueAtTime(0.001, now);
    thumpGain.gain.linearRampToValueAtTime(0.24 * lvl, now + 0.014);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
    thump.connect(thumpGain);
    thumpGain.connect(this.master);
    thump.start(now);
    thump.stop(now + 0.36);

    // 2. Shimmering electric-blue force-field harmonic ring
    const shimmerFilter = this.ctx.createBiquadFilter();
    shimmerFilter.type = 'bandpass';
    shimmerFilter.frequency.setValueAtTime(760 + lvl * 420, now);
    shimmerFilter.frequency.exponentialRampToValueAtTime(320, now + 0.42);
    shimmerFilter.Q.value = 3.2;
    shimmerFilter.connect(this.master);

    [415, 622].forEach((baseFreq, i) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = i === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(baseFreq * (0.96 + lvl * 0.12), now);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.72, now + 0.44);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime((i === 0 ? 0.11 : 0.08) * lvl, now + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.46);
      osc.connect(gain);
      gain.connect(shimmerFilter);
      osc.start(now);
      osc.stop(now + 0.48);
    });
  }
}
