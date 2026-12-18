import { clamp } from '../core/math';

const PENTATONIC = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66];

/** Ambience profiles used by story nodes (`ambience` field). */
export const AMBIENCE_PROFILES = ['village', 'city', 'school', 'dorm', 'factory', 'train', 'station', 'meeting', 'night', 'home', 'office'] as const;
export type AmbienceProfile = (typeof AMBIENCE_PROFILES)[number];

interface AmbienceBus {
  gain: GainNode;
  weight: number;
  /** Seconds until the next scheduled event of this profile. */
  next: number;
}

/** Footstep surfaces (the road style under the player). */
export type StepSurface = 'dirt' | 'cement' | 'asphalt' | 'brick' | 'factory' | 'platform' | 'tile' | 'wood' | 'carpet';

/**
 * The procedural sound palette under the recorded sounds (see AudioManager): soft chimes for text, synthesized
 * foley for clicks, drags, strokes and wipes, footsteps per surface, the musical cues of memories and data, and the
 * detail of each era's ambience (village birds, city horns, classroom bells, factory clanks, train rhythm,
 * half-heard meeting voices) scheduled as events over the recorded beds. Ambience profiles are crossfaded by
 * position along the road, and memory effects can boost a profile (voices piling up as meeting windows multiply).
 * Everything it makes goes into the two buses it is given: ambience and effects.
 */
export class ProceduralSounds {
  /** Level of the procedural ambience loops under the recorded beds (0..1). */
  loopLevel = 1;
  private readonly ctx: AudioContext;
  /** Bus of the ambience loops and events, and of the one-shots. */
  private readonly master: AudioNode;
  private readonly sfx: AudioNode;
  private readonly noise: AudioBuffer;
  private humGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private readonly buses = new Map<string, AmbienceBus>();
  private readonly boosts = new Map<string, { profile: string; boost: number }>();
  private wanted: Record<string, number> = {};
  /** Where the next one-shot goes (a panner for a sound placed in the world), reset after each play. */
  private target: AudioNode | null = null;
  private gainScale = 1;

  constructor(ctx: AudioContext, ambienceOut: AudioNode, sfxOut: AudioNode) {
    this.ctx = ctx;
    this.master = ambienceOut;
    this.sfx = sfxOut;
    const length = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    this.startAmbience();
  }

  /** White noise shared by every noise-based sound (memory layers use it too). */
  get noiseBuffer(): AudioBuffer {
    return this.noise;
  }

  private startAmbience(): void {
    const ctx = this.ctx;
    const wind = ctx.createBufferSource();
    wind.buffer = this.noise;
    wind.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 420;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 180;
    lfo.connect(lfoGain).connect(lp.frequency);
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.04;
    wind.connect(lp).connect(this.windGain).connect(this.master);
    wind.start();
    lfo.start();

    this.humGain = ctx.createGain();
    this.humGain.gain.value = 0;
    const humFilter = ctx.createBiquadFilter();
    humFilter.type = 'lowpass';
    humFilter.frequency.value = 900;
    humFilter.connect(this.humGain).connect(this.master);
    for (const f of [110, 110.7, 164.8, 220.4]) {
      const osc = ctx.createOscillator();
      osc.type = f > 200 ? 'sine' : 'triangle';
      osc.frequency.value = f;
      const g = ctx.createGain();
      g.gain.value = f > 200 ? 0.25 : 0.5;
      osc.connect(g).connect(humFilter);
      osc.start();
    }
  }

  /** 0..1 memory depth → warm drone level. */
  setMemoryLevel(level: number): void {
    if (!this.humGain) return;
    this.humGain.gain.setTargetAtTime(clamp(level, 0, 1) * 0.07, this.ctx.currentTime, 0.3);
    this.windGain?.gain.setTargetAtTime(0.04 * this.loopLevel * (1 - clamp(level, 0, 1) * 0.6), this.ctx.currentTime, 0.4);
  }

  /** Profile → weight (0..1) at the player's position. */
  setAmbience(weights: Record<string, number>): void {
    this.wanted = weights;
  }

  /** Memory-driven intensity of a profile (1 = neutral, >1 denser and louder, <1 quieter). */
  setBoost(key: string, profile: string, boost: number): void {
    if (Math.abs(boost - 1) < 0.005) this.boosts.delete(key);
    else this.boosts.set(key, { profile, boost });
  }

  private boostOf(profile: string): number {
    let b = 1;
    for (const entry of this.boosts.values()) if (entry.profile === profile) b *= entry.boost;
    return b;
  }

  private targetWeight(profile: string): number {
    const base = clamp(this.wanted[profile] ?? 0, 0, 1);
    const b = this.boostOf(profile);
    return b >= 1 ? clamp(base + (b - 1) * 0.3, 0, 1.6) : base * b;
  }

  /** Current ambience weights (debug panel). */
  ambienceLevels(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [name, bus] of this.buses) if (bus.weight > 0.01) out[name] = Math.round(bus.weight * 100) / 100;
    return out;
  }

  // ---- ambience ------------------------------------------------------------

  private loopNoise(filterType: BiquadFilterType, freq: number, q: number, gain: number, out: AudioNode, lfoRate = 0, lfoDepth = 0): void {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    src.playbackRate.value = 0.6 + Math.random() * 0.5;
    const f = ctx.createBiquadFilter();
    f.type = filterType;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.value = gain;
    if (lfoRate > 0) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = lfoRate;
      const lg = ctx.createGain();
      lg.gain.value = lfoDepth;
      lfo.connect(lg).connect(g.gain);
      lfo.start();
    }
    src.connect(f).connect(g).connect(out);
    src.start(0, Math.random() * 1.5);
  }

  private loopTone(freq: number, type: OscillatorType, gain: number, out: AudioNode, cutoff = 1200): void {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = cutoff;
    const g = ctx.createGain();
    g.gain.value = gain;
    osc.connect(f).connect(g).connect(out);
    osc.start();
  }

  private createBus(name: string): AmbienceBus | null {
    const ctx = this.ctx;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    // The bus fades the profile; the loops under it sit at loopLevel (quieter under recorded beds).
    const loops = ctx.createGain();
    loops.gain.value = this.loopLevel;
    loops.connect(gain);
    gain.connect(this.master);
    const out = loops;
    switch (name) {
      case 'village': this.loopNoise('lowpass', 520, 0.7, 0.05, out, 0.09, 0.02); break;
      case 'city': this.loopNoise('lowpass', 260, 0.8, 0.12, out, 0.05, 0.03); this.loopNoise('bandpass', 1400, 0.8, 0.012, out); break;
      case 'school': this.loopNoise('bandpass', 700, 1.4, 0.035, out, 0.6, 0.015); break;
      case 'dorm': this.loopTone(58, 'triangle', 0.025, out, 300); this.loopNoise('lowpass', 900, 0.7, 0.012, out); break;
      case 'factory': this.loopTone(55, 'sawtooth', 0.03, out, 260); this.loopNoise('bandpass', 1800, 1.2, 0.02, out, 1.6, 0.012); break;
      case 'train': this.loopNoise('lowpass', 180, 0.9, 0.14, out, 0.4, 0.04); this.loopTone(92, 'triangle', 0.015, out, 240); break;
      case 'station': this.loopNoise('bandpass', 600, 0.9, 0.05, out, 0.3, 0.02); this.loopNoise('lowpass', 200, 0.7, 0.05, out); break;
      case 'meeting': this.loopNoise('lowpass', 1600, 0.6, 0.008, out); this.loopTone(120, 'sine', 0.006, out, 400); break;
      case 'night': this.loopNoise('lowpass', 300, 0.7, 0.03, out, 0.05, 0.01); break;
      case 'home': this.loopNoise('lowpass', 700, 0.7, 0.015, out); this.loopTone(100, 'sine', 0.006, out, 300); break;
      case 'office': this.loopNoise('lowpass', 1100, 0.7, 0.018, out); this.loopTone(60, 'triangle', 0.012, out, 220); break;
      default: return null;
    }
    const bus: AmbienceBus = { gain, weight: 0, next: Math.random() * 2 };
    this.buses.set(name, bus);
    return bus;
  }

  /** One scheduled event of a profile (birds, horns, clanks, keyboard…), scaled by its weight. */
  private ambienceEvent(name: string, w: number): number {
    const t = this.ctx.currentTime + 0.02;
    const g = (v: number) => v * w;
    switch (name) {
      case 'village': {
        const base = 2600 + Math.random() * 1800;
        const n = 2 + Math.floor(Math.random() * 4);
        for (let i = 0; i < n; i++) this.tone(base * (1 + Math.random() * 0.15), t + i * 0.11, 0.09, g(0.018), 'sine', base * 1.35);
        return 1.2 + Math.random() * 3.2;
      }
      case 'city':
        if (Math.random() < 0.35) {
          this.tone(392, t, 0.35, g(0.02), 'square');
          this.tone(330, t + 0.38, 0.4, g(0.018), 'square');
        } else {
          this.burst(t, 2.2, g(0.05), 'lowpass', 300, 900);
        }
        return 2.5 + Math.random() * 4;
      case 'school':
        this.burst(t, 0.05, g(0.05), 'highpass', 2600);
        if (Math.random() < 0.3) this.burst(t + 0.18, 0.05, g(0.04), 'highpass', 2800);
        return 0.8 + Math.random() * 2.4;
      case 'dorm':
        if (Math.random() < 0.5) this.burst(t, 0.22, g(0.025), 'bandpass', 2200, 900);
        else this.tone(880, t, 0.05, g(0.01), 'square');
        return 2 + Math.random() * 4;
      case 'factory':
        this.burst(t, 0.16, g(0.09), 'bandpass', 900, 300);
        this.tone(140, t, 0.2, g(0.05), 'triangle', 80);
        return 0.62;
      case 'train':
        this.burst(t, 0.07, g(0.08), 'lowpass', 900);
        this.burst(t + 0.16, 0.07, g(0.07), 'lowpass', 800);
        return 1.05;
      case 'station':
        if (Math.random() < 0.25) [659.25, 523.25, 783.99].forEach((f, i) => this.tone(f, t + i * 0.32, 0.6, g(0.025)));
        else this.burst(t, 0.5, g(0.03), 'bandpass', 500, 900);
        return 3 + Math.random() * 4;
      case 'meeting': {
        // Overlapping half-heard voices, keyboard clicks, the odd notification.
        if (Math.random() < 0.6) this.voice(t, g(0.05));
        else {
          const n = 3 + Math.floor(Math.random() * 6);
          for (let i = 0; i < n; i++) this.burst(t + i * (0.07 + Math.random() * 0.08), 0.025, g(0.035), 'highpass', 3200);
        }
        if (Math.random() < 0.12) this.tone(1318.5, t + 0.8, 0.25, g(0.02));
        return 0.9 + Math.random() * 1.8;
      }
      case 'night':
        for (let i = 0; i < 6; i++) this.tone(4200, t + i * 0.05, 0.03, g(0.008), 'sine');
        return 0.6 + Math.random() * 1.2;
      case 'home':
        if (Math.random() < 0.4) this.tone(220, t, 0.4, g(0.012), 'sine', 180);
        return 3 + Math.random() * 5;
      case 'office':
        if (Math.random() < 0.15) [1046.5, 1318.5].forEach((f, i) => this.tone(f, t + i * 0.14, 0.12, g(0.02), 'square'));
        else for (let i = 0; i < 4 + Math.floor(Math.random() * 5); i++) this.burst(t + i * 0.09, 0.02, g(0.03), 'highpass', 3000);
        return 1.6 + Math.random() * 3;
      default:
        return 5;
    }
  }

  /** A few syllables of an indistinct voice: a buzz through a moving vowel filter. */
  private voice(start: number, gain: number): void {
    const ctx = this.ctx;
    const f0 = 95 + Math.random() * 150;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(f0, start);
    const formant = ctx.createBiquadFilter();
    formant.type = 'bandpass';
    formant.Q.value = 5;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, start);
    let t = start;
    const syllables = 2 + Math.floor(Math.random() * 5);
    for (let i = 0; i < syllables; i++) {
      const d = 0.08 + Math.random() * 0.13;
      formant.frequency.setValueAtTime(450 + Math.random() * 1500, t);
      osc.frequency.linearRampToValueAtTime(f0 * (0.88 + Math.random() * 0.3), t + d);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0002, t + d);
      t += d + 0.03 + Math.random() * 0.06;
    }
    osc.connect(formant).connect(g).connect(this.master);
    osc.start(start);
    osc.stop(t + 0.1);
  }

  /** Crossfade ambience buses and schedule their events (`quiet`: muted, events are not scheduled). */
  update(dt: number, quiet = false): void {
    const ctx = this.ctx;
    if (dt <= 0) return;
    const names = new Set<string>(Object.keys(this.wanted));
    for (const entry of this.boosts.values()) names.add(entry.profile);
    for (const name of names) {
      if (this.targetWeight(name) > 0.01 && !this.buses.has(name)) this.createBus(name);
    }
    for (const [name, bus] of this.buses) {
      const target = this.targetWeight(name);
      bus.weight += (target - bus.weight) * Math.min(1, dt * 1.5);
      bus.gain.gain.setTargetAtTime(bus.weight, ctx.currentTime, 0.1);
      if (bus.weight < 0.04 || quiet) continue;
      bus.next -= dt;
      if (bus.next <= 0) bus.next = this.ambienceEvent(name, Math.min(1.2, bus.weight)) / Math.max(1, this.boostOf(name));
    }
  }

  // ---- one-shots -------------------------------------------------------------

  private tone(freq: number, start: number, dur: number, gain: number, type: OscillatorType = 'sine', glideTo?: number): void {
    const ctx = this.ctx;
    gain *= this.gainScale;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    if (glideTo) osc.frequency.exponentialRampToValueAtTime(glideTo, start + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), start + Math.min(0.03, dur * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(g).connect(this.target ?? this.master);
    osc.start(start);
    osc.stop(start + dur + 0.05);
  }

  private burst(start: number, dur: number, gain: number, filterType: BiquadFilterType, freq: number, sweepTo?: number): void {
    const ctx = this.ctx;
    gain *= this.gainScale;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freq, start);
    if (sweepTo) filter.frequency.exponentialRampToValueAtTime(sweepTo, start + dur);
    filter.Q.value = filterType === 'bandpass' ? 1.2 : 0.7;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), start + Math.min(0.04, dur * 0.3));
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    src.connect(filter).connect(g).connect(this.target ?? this.master);
    src.start(start, Math.random() * 1.5);
    src.stop(start + dur + 0.05);
  }

  /**
   * One synthesized sound into `out` (the effects bus unless given: a panner places it in the world), its level
   * scaled by `gain`. False when the palette has no sound of that name.
   */
  play(name: string, out: AudioNode | null = null, gain = 1, surface: StepSurface = 'cement'): boolean {
    this.target = out ?? this.sfx;
    this.gainScale = gain;
    try {
      return this.synth(name, this.ctx.currentTime + 0.01, surface);
    } finally {
      this.target = null;
      this.gainScale = 1;
    }
  }

  private synth(name: string, t: number, surface: StepSurface): boolean {
    switch (name) {
      case 'chime': {
        const f = PENTATONIC[Math.floor(Math.random() * PENTATONIC.length)]!;
        this.tone(f, t, 1.6, 0.045);
        this.tone(f * 2, t + 0.02, 1.1, 0.015);
        break;
      }
      case 'click':
        this.tone(190, t, 0.12, 0.12, 'sine', 90);
        this.burst(t, 0.06, 0.05, 'lowpass', 1800);
        break;
      case 'pick':
        this.tone(420, t, 0.12, 0.05, 'sine', 640);
        break;
      case 'snap':
        this.tone(660, t, 0.14, 0.06);
        this.tone(990, t + 0.06, 0.18, 0.05);
        break;
      case 'arrive':
        // A soft, low falling third, like a far-off station chime (the ticket's mark reaching its city).
        this.tone(392, t, 1.3, 0.06);
        this.tone(784, t, 0.5, 0.009);
        this.tone(329.63, t + 0.17, 1.5, 0.06);
        this.tone(659.25, t + 0.17, 0.55, 0.009);
        break;
      case 'lock':
        this.burst(t, 0.05, 0.08, 'highpass', 2400);
        this.tone(740, t + 0.02, 0.22, 0.05);
        break;
      case 'pleat':
        this.burst(t, 0.14, 0.035, 'bandpass', 2400, 1200);
        break;
      case 'hold':
        this.tone(330, t, 0.5, 0.035, 'sine', 660);
        break;
      case 'tick':
        this.tone(1760, t, 0.05, 0.03, 'square');
        break;
      case 'stroke':
        this.burst(t, 0.18, 0.03, 'bandpass', 3800, 2600);
        break;
      case 'wipe':
        this.burst(t, 0.28, 0.04, 'bandpass', 1500, 3200);
        break;
      case 'page':
        this.burst(t, 0.3, 0.05, 'highpass', 2000, 5000);
        break;
      case 'stamp':
        this.tone(110, t, 0.18, 0.12, 'triangle', 60);
        this.burst(t, 0.08, 0.06, 'lowpass', 900);
        break;
      case 'plop':
        this.tone(320, t, 0.2, 0.12, 'sine', 120);
        this.burst(t + 0.02, 0.3, 0.03, 'bandpass', 900, 3000);
        break;
      case 'lampOn':
        this.tone(1568, t, 0.5, 0.03);
        this.burst(t, 0.06, 0.03, 'highpass', 3000);
        break;
      case 'bell':
        [880, 1108.7, 880, 1108.7].forEach((f, i) => this.tone(f, t + i * 0.18, 0.5, 0.035, 'triangle'));
        break;
      case 'horn':
        this.tone(220, t, 1.4, 0.05, 'sawtooth', 210);
        this.tone(277, t, 1.4, 0.035, 'sawtooth', 265);
        break;
      case 'door':
        this.tone(160, t, 0.3, 0.06, 'triangle', 90);
        this.burst(t, 0.2, 0.04, 'lowpass', 700);
        break;
      case 'ping':
        this.tone(1318.5, t, 0.35, 0.04);
        this.tone(1760, t + 0.09, 0.4, 0.03);
        break;
      case 'whoosh':
        this.burst(t, 0.9, 0.05, 'bandpass', 300, 2400);
        break;
      case 'transform':
        this.burst(t, 1.1, 0.04, 'bandpass', 600, 4000);
        [659.25, 987.77, 1318.5].forEach((f, i) => this.tone(f, t + i * 0.08, 0.9, 0.025));
        break;
      case 'nope':
        this.tone(150, t, 0.16, 0.05, 'triangle', 120);
        break;
      case 'complete':
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => this.tone(f, t + i * 0.09, 1.8, 0.05));
        break;
      case 'gather':
        this.burst(t, 1.4, 0.06, 'bandpass', 300, 2600);
        this.tone(220, t, 1.5, 0.03, 'sine', 440);
        break;
      case 'reveal':
        this.tone(1046.5, t, 1.6, 0.045);
        this.tone(1567.98, t + 0.05, 1.3, 0.025);
        this.tone(523.25, t, 1.8, 0.03);
        break;
      case 'bar':
        this.tone(262, t, 0.8, 0.04, 'sine', 523);
        this.tone(392, t + 0.12, 0.9, 0.03, 'sine', 784);
        break;
      case 'dissolve':
        for (let i = 0; i < 9; i++) this.tone(1200 + Math.random() * 1800, t + i * 0.12 + Math.random() * 0.05, 0.6, 0.02);
        this.burst(t, 1.8, 0.03, 'highpass', 4000);
        break;
      case 'blocked':
        this.tone(130, t, 0.35, 0.05, 'triangle', 110);
        break;
      case 'clear':
        // what stood across the way knocked over and carried off (V18): a few dull knocks and a slide
        for (let i = 0; i < 4; i++) this.burst(t + i * 0.12 + Math.random() * 0.05, 0.14, 0.045, 'lowpass', 700 + Math.random() * 600);
        this.tone(104, t + 0.04, 0.32, 0.035, 'triangle', 72);
        this.burst(t + 0.5, 0.7, 0.018, 'bandpass', 1400, 600);
        break;
      case 'open':
        [392, 523.25, 659.25].forEach((f, i) => this.tone(f, t + i * 0.12, 2.2, 0.035));
        break;
      case 'save':
        this.tone(784, t, 0.3, 0.02);
        break;
      case 'step':
        this.footstep(t, surface);
        break;
      case 'bite':
        this.burst(t, 0.09, 0.07, 'bandpass', 1400, 600);
        this.tone(240, t, 0.1, 0.03, 'triangle', 140);
        break;
      case 'chew':
        this.burst(t, 0.12, 0.025, 'lowpass', 700);
        break;
      case 'rope':
        this.tone(170, t, 0.35, 0.04, 'sawtooth', 120);
        this.burst(t, 0.3, 0.03, 'bandpass', 900, 500);
        break;
      case 'sheet':
        this.burst(t, 0.45, 0.05, 'bandpass', 2600, 1400);
        break;
      case 'fold':
        this.burst(t, 0.22, 0.05, 'highpass', 1800, 3600);
        this.burst(t + 0.16, 0.16, 0.04, 'highpass', 2400);
        break;
      case 'zip':
        this.burst(t, 0.5, 0.04, 'bandpass', 3000, 5200);
        break;
      case 'keys':
        for (let i = 0; i < 5; i++) this.tone(2400 + Math.random() * 1800, t + i * 0.04, 0.12, 0.025, 'triangle');
        break;
      case 'gear':
        this.tone(320, t, 0.08, 0.06, 'square', 260);
        this.burst(t, 0.06, 0.05, 'bandpass', 1800);
        break;
      case 'crank':
        this.burst(t, 0.1, 0.05, 'bandpass', 1100, 700);
        this.tone(95, t, 0.18, 0.05, 'triangle', 80);
        break;
      case 'press':
        this.tone(70, t, 0.32, 0.14, 'triangle', 45);
        this.burst(t + 0.02, 0.18, 0.08, 'lowpass', 600);
        break;
      case 'scribble':
        this.burst(t, 0.25, 0.035, 'bandpass', 4200, 2800);
        break;
      case 'swipe':
        this.burst(t, 0.22, 0.04, 'bandpass', 1200, 4200);
        break;
      case 'beep':
        this.tone(1568, t, 0.09, 0.035, 'square');
        break;
      case 'join':
        [784, 1046.5, 1318.5].forEach((f, i) => this.tone(f, t + i * 0.08, 0.35, 0.035));
        break;
      case 'powerOff':
        this.tone(660, t, 0.5, 0.05, 'sine', 60);
        this.burst(t, 0.12, 0.05, 'lowpass', 400);
        break;
      case 'letter':
        this.burst(t, 0.35, 0.045, 'highpass', 2600, 6000);
        break;
      case 'trainDoorBeeps':
        // A CR400's door warning: three short beeps.
        for (let i = 0; i < 3; i++) this.tone(1046.5, t + i * 0.3, 0.16, 0.028, 'square');
        break;
      case 'gateMotor':
        // V20: an expanding gate drawing itself in, a conveyor's halves lifting: a motor's whine and the rattle of
        // the links over three seconds.
        this.tone(68, t, 3.0, 0.03, 'sawtooth', 92);
        this.burst(t, 3.0, 0.016, 'bandpass', 900, 1300);
        for (let i = 0; i < 10; i++) this.burst(t + 0.2 + i * 0.27 + Math.random() * 0.06, 0.05, 0.022, 'bandpass', 2400 + Math.random() * 900);
        break;
      case 'ticketGate':
        // V20: the ticket gates open: the reader's two notes and the flaps' soft swish.
        this.tone(1318.5, t, 0.11, 0.03, 'square');
        this.tone(1760, t + 0.13, 0.15, 0.03, 'square');
        this.burst(t + 0.3, 0.45, 0.025, 'bandpass', 1800, 700);
        break;
      case 'gateCreak':
        // V20: a wooden gate swung open: a creak on its rope hinges and the knock of the leaves.
        this.tone(330, t, 0.55, 0.018, 'sawtooth', 210);
        this.burst(t, 0.5, 0.022, 'bandpass', 1500, 800);
        this.tone(140, t + 0.6, 0.18, 0.05, 'triangle', 90);
        this.burst(t + 0.6, 0.12, 0.04, 'lowpass', 600);
        break;
      case 'trainDoorSlide':
        // The plug door sliding shut: a pneumatic hiss over a low hum.
        this.burst(t, 1.25, 0.03, 'bandpass', 2600, 900);
        this.tone(95, t, 1.1, 0.022, 'triangle', 70);
        break;
      case 'trainDoorShut':
        this.tone(120, t, 0.28, 0.08, 'triangle', 60);
        this.burst(t, 0.18, 0.05, 'lowpass', 600);
        break;
      case 'trainRoll':
        // Pulling out: a low hum rising, the first rail joints under the car.
        this.tone(42, t, 2.8, 0.045, 'sawtooth', 70);
        this.burst(t, 2.8, 0.03, 'lowpass', 180, 420);
        for (let i = 0; i < 3; i++) this.burst(t + 1.0 + i * 0.6, 0.12, 0.03, 'lowpass', 260);
        break;
      case 'trainHorn':
        this.tone(415, t, 1.1, 0.04, 'sawtooth', 405);
        this.tone(523, t, 1.1, 0.03, 'sawtooth', 510);
        break;
      case 'chalk':
        for (let i = 0; i < 3; i++) this.burst(t + i * 0.09, 0.07, 0.03, 'highpass', 3600);
        break;
      case 'unit':
        this.tone(1318.5 + Math.random() * 400, t, 0.12, 0.018, 'sine');
        break;
      case 'unitIn':
        this.burst(t, 0.05, 0.02, 'bandpass', 2200, 1600);
        break;
      case 'stack':
        this.tone(180 + Math.random() * 40, t, 0.12, 0.05, 'triangle', 120);
        this.burst(t, 0.06, 0.03, 'lowpass', 1200);
        break;
      case 'key':
        this.burst(t, 0.03, 0.03, 'highpass', 3400);
        this.tone(2600, t, 0.03, 0.01, 'square');
        break;
      default:
        return false;
    }
    return true;
  }

  /** A footstep on the surface underfoot: earth thuds, cement clicks, boards knock, tiles tick, carpet whispers. */
  private footstep(t: number, surface: StepSurface): void {
    const r = Math.random();
    const g = 0.03 + r * 0.012;
    switch (surface) {
      case 'dirt':
        this.burst(t, 0.09, g, 'lowpass', 420 + r * 200);
        this.burst(t + 0.01, 0.05, g * 0.35, 'bandpass', 1800 + r * 600);
        break;
      case 'wood':
        this.tone(130 + r * 30, t, 0.09, g * 1.3, 'triangle', 90);
        this.burst(t, 0.05, g * 0.6, 'lowpass', 900);
        break;
      case 'tile':
      case 'platform':
        this.burst(t, 0.04, g * 0.9, 'highpass', 2200 + r * 800);
        this.burst(t, 0.07, g * 0.6, 'lowpass', 700);
        break;
      case 'carpet':
        this.burst(t, 0.1, g * 0.5, 'lowpass', 320);
        break;
      case 'factory':
        this.burst(t, 0.06, g, 'bandpass', 1300 + r * 400, 900);
        this.tone(420 + r * 80, t, 0.05, g * 0.25, 'triangle', 300);
        break;
      case 'brick':
        this.burst(t, 0.06, g, 'bandpass', 1000 + r * 300);
        this.burst(t, 0.08, g * 0.5, 'lowpass', 500);
        break;
      default:
        this.burst(t, 0.06, g, 'bandpass', 900 + r * 300, 600);
        this.burst(t, 0.03, g * 0.45, 'highpass', 2600);
        break;
    }
  }
}
