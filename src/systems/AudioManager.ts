import * as THREE from 'three';
import type { AudioConfig, BedConfig, MemoryLayerConfig, NodeAudioConfig, SceneConfig, SoundDef, SoundSourceConfig } from '../core/Config';
import { clamp, lerp, smoothstep } from '../core/math';
import { ProceduralSounds, type StepSurface } from './AudioSystem';

/** Volume groups the player sets (the music has its own, see MusicSystem). */
export type AudioCategory = 'ambient' | 'sfx';

export interface PlayOptions {
  /** Story node the sound belongs to: its `sounds` table may give the name another recording. */
  node?: string | null;
  /** World position: the sound comes from there (3D, fading with distance). */
  at?: THREE.Vector3 | null;
  gain?: number;
  /** Footsteps: the surface underfoot. */
  surface?: StepSurface;
}

interface Bed {
  key: string;
  src: AudioBufferSourceNode | null;
  gain: GainNode;
  level: number;
  target: number;
  idle: number;
  /** A start is pending (the recording is still loading). */
  loading: boolean;
}

interface Layer {
  cfg: MemoryLayerConfig;
  gain: GainNode;
  send: GainNode;
  nodes: AudioScheduledSourceNode[];
  rate: AudioParam | null;
  freq: AudioParam[];
  filter: BiquadFilterNode | null;
  level: number;
  /** Seconds to the next sparkle of a `shimmer` layer. */
  next: number;
  loading: boolean;
}

interface Source {
  cfg: SoundSourceConfig;
  panner: PannerNode;
  gain: GainNode;
  nodes: AudioScheduledSourceNode[];
  loading: boolean;
}

interface NodeAudio {
  layers: Layer[];
  sources: Source[];
  seen: boolean;
}

interface Voice {
  src: AudioScheduledSourceNode;
  ends: number;
  out: AudioNode;
}

const PENTA = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.5];
const _camPos = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _up = new THREE.Vector3();

/**
 * AudioManager: every sound of the journey. Recorded ambience beds of each era crossfade by the player's position
 * (a node's own beds, or the beds of its ambience profile), with the procedural ambience events on top; interaction
 * foley comes from recordings chosen per node (one name, e.g. `snap`, is a zip in the dormitory and a latch at the
 * gate), with pitch and level varied and repeats limited; memory layers (drones, hiss, rhythms, the reverb of an
 * endless corridor, the street of 1993 under the street of 2019) follow each memory's progress; 3D sources (a
 * steamer, a machine) sit in the world and fade with distance. Four buses: ambience, effects (interaction, memory,
 * data), the reverb return and the master the music joins. Starts on the first user gesture (browser autoplay
 * rules); recordings are fetched ahead and decoded once the audio is unlocked.
 */
export class AudioManager {
  muted = false;
  volume = 0.8;
  private categoryVolume: Record<AudioCategory, number> = { ambient: 1, sfx: 1 };
  private cfg: AudioConfig;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private ambientBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private reverbSend: GainNode | null = null;
  private proc: ProceduralSounds | null = null;
  private readonly raw = new Map<string, Promise<ArrayBuffer | null>>();
  private readonly decoded = new Map<string, Promise<AudioBuffer | null>>();
  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly beds = new Map<string, Bed>();
  private bedWanted: Record<string, number> = {};
  /** A bed played at its own level outside the memories' mix (the ending's faint rolling train). */
  private extraBed: { key: string; level: number } | null = null;
  /** Beds of a moment outside the memories (the prelude's carriage and the wind of the countryside), by key. */
  private readonly momentBeds = new Map<string, number>();
  private atmosphere = 1;
  private solo: string | null = null;
  private readonly nodes = new Map<string, NodeAudio>();
  private readonly voices: Voice[] = [];
  private readonly lastPlay = new Map<string, number>();
  private readonly lastSample = new Map<string, string>();
  private reverbWanted = 0;
  private reverbLevel = 0;
  private lastClock = 0;
  onPlay: ((name: string) => void) | null = null;

  constructor(cfg: AudioConfig) {
    this.cfg = cfg;
  }

  setConfig(cfg: AudioConfig): void {
    this.cfg = cfg;
    for (const id of [...this.nodes.keys()]) this.releaseNode(id);
    if (this.proc) this.proc.loopLevel = cfg.procedural ?? 0.45;
  }

  get config(): AudioConfig {
    return this.cfg;
  }

  // ---- setup --------------------------------------------------------------------

  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
      return;
    }
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    try {
      this.ctx = new Ctor();
    } catch {
      this.ctx = null;
      return;
    }
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    this.master.connect(ctx.destination);
    this.ambientBus = ctx.createGain();
    this.ambientBus.gain.value = this.categoryVolume.ambient;
    this.ambientBus.connect(this.master);
    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = this.categoryVolume.sfx;
    this.sfxBus.connect(this.master);
    // Shared reverb: ambience and effects are sent into it as far as the memories ask (an endless corridor).
    const convolver = ctx.createConvolver();
    convolver.buffer = this.impulse(ctx, 2.8);
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0;
    this.ambientBus.connect(this.reverbSend);
    this.sfxBus.connect(this.reverbSend);
    this.reverbSend.connect(convolver).connect(this.master);
    this.proc = new ProceduralSounds(ctx, this.ambientBus, this.sfxBus);
    this.proc.loopLevel = this.cfg.procedural ?? 0.45;
    this.proc.setMemoryLevel(0);
    // Recordings fetched before the gesture are decoded now.
    for (const key of this.raw.keys()) void this.buffer(key);
  }

  /** A stereo impulse response: decaying noise (a large, soft room). */
  private impulse(ctx: AudioContext, seconds: number): AudioBuffer {
    const n = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < n; i++) {
        const t = i / n;
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 2.6) * (t < 0.01 ? t / 0.01 : 1);
      }
    }
    return buf;
  }

  get running(): boolean {
    return this.ctx !== null && this.ctx.state === 'running';
  }

  get context(): AudioContext | null {
    return this.ctx;
  }

  /** The master bus (the music plays into it with its own volume). */
  get output(): AudioNode | null {
    return this.master;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(muted ? 0 : this.volume, this.ctx.currentTime, 0.05);
  }

  setVolume(volume: number): void {
    this.volume = clamp(volume, 0, 1);
    if (this.master && this.ctx && !this.muted) this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.05);
  }

  setCategoryVolume(category: AudioCategory, volume: number): void {
    this.categoryVolume[category] = clamp(volume, 0, 1);
    const bus = category === 'ambient' ? this.ambientBus : this.sfxBus;
    if (bus && this.ctx) bus.gain.setTargetAtTime(this.categoryVolume[category], this.ctx.currentTime, 0.08);
  }

  // ---- recordings -------------------------------------------------------------------

  private url(key: string): string {
    return new URL(`audio/sfx/${key}.mp3`, document.baseURI).href;
  }

  /** Start downloading recordings (decoded once the audio is unlocked). */
  prefetch(keys: Iterable<string>): void {
    for (const key of keys) {
      if (!key || this.raw.has(key)) continue;
      this.raw.set(key, fetch(this.url(key)).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null));
      if (this.ctx) void this.buffer(key);
    }
  }

  private buffer(key: string): Promise<AudioBuffer | null> {
    let p = this.decoded.get(key);
    if (p) return p;
    const ctx = this.ctx;
    if (!ctx) return Promise.resolve(null);
    this.prefetch([key]);
    p = this.raw.get(key)!.then(async (data) => {
      if (!data) return null;
      try {
        // decodeAudioData detaches its input: decode a copy so a second context could decode again.
        const buf = await ctx.decodeAudioData(data.slice(0));
        this.buffers.set(key, buf);
        return buf;
      } catch {
        return null;
      }
    });
    this.decoded.set(key, p);
    return p;
  }

  /** Every recording a node's sounds, beds, layers and sources use. */
  nodeSamples(cfg: SceneConfig): string[] {
    const out = new Set<string>();
    const n = this.cfg.nodes[cfg.id];
    for (const b of this.bedsOf(cfg)) out.add(b.sample);
    for (const l of n?.memory ?? []) if (l.sample) out.add(l.sample);
    for (const s of n?.sources ?? []) if (s.sample) out.add(s.sample);
    for (const v of Object.values(n?.sounds ?? {})) for (const k of this.defOf(v)?.samples ?? []) out.add(k);
    return [...out];
  }

  /** Recordings of the sounds every node uses (footsteps, cues). */
  globalSamples(): string[] {
    const out = new Set<string>();
    for (const d of Object.values(this.cfg.sounds)) for (const k of d.samples ?? []) out.add(k);
    return [...out];
  }

  // ---- one-shots ----------------------------------------------------------------------

  private defOf(v: string | SoundDef | undefined): SoundDef | undefined {
    if (v === undefined) return undefined;
    return typeof v === 'string' ? (this.cfg.sounds[v] ?? { samples: [v] }) : v;
  }

  /** The definition a name resolves to in a node (its own table first, then the global one). */
  resolve(name: string, node?: string | null): SoundDef | undefined {
    const own = node ? this.cfg.nodes[node]?.sounds?.[name] : undefined;
    return this.defOf(own) ?? this.cfg.sounds[name];
  }

  play(name: string, opts: PlayOptions = {}): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.sfxBus || !this.proc || this.muted) return;
    const def = this.resolve(name, opts.node);
    const now = ctx.currentTime;
    const key = `${opts.node ?? ''}|${name}`;
    const minGap = def?.minInterval ?? (name === 'step' ? 0.18 : 0.05);
    if (now - (this.lastPlay.get(key) ?? -1) < minGap) return;
    this.lastPlay.set(key, now);
    this.reapVoices(now);
    if (this.voices.length >= (this.cfg.voices ?? 24)) {
      const oldest = this.voices.shift();
      try { oldest?.src.stop(); } catch { /* already stopped */ }
    }
    const gain = (opts.gain ?? 1) * (def?.gain ?? 1);
    const out = this.placeOut(ctx, def?.spatial === false ? null : opts.at ?? null);
    const samples = def?.samples ?? [];
    let played = false;
    if (samples.length > 0) {
      const pick = this.pickSample(key, samples);
      const buf = this.buffers.get(pick);
      if (buf) {
        this.playBuffer(ctx, buf, def!, gain, out);
        played = true;
      } else {
        void this.buffer(pick);
      }
    }
    // The palette fills in while a recording loads, and layers under it where asked (a lamp's click under its hum).
    if (!played || def?.layer) {
      const procName = def?.proc ?? name;
      if (this.proc.play(procName, out, played ? gain * 0.6 : gain * (def?.procGain ?? 1), opts.surface)) played = true;
    }
    if (played && name !== 'step') this.onPlay?.(name);
  }

  /** Output for a one-shot: the effects bus, or a panner at a world position (released when it is done). */
  private placeOut(ctx: AudioContext, at: THREE.Vector3 | null): AudioNode {
    if (!at) return this.sfxBus!;
    const p = this.panner(ctx, this.cfg.spatial?.ref ?? 2.5, this.cfg.spatial?.max ?? 40);
    p.positionX.value = at.x;
    p.positionY.value = at.y;
    p.positionZ.value = at.z;
    p.connect(this.sfxBus!);
    // Disconnected with the voice that uses it (or after a few seconds for synthesized sounds).
    window.setTimeout(() => p.disconnect(), 6000);
    return p;
  }

  private panner(ctx: AudioContext, ref: number, max: number): PannerNode {
    const p = ctx.createPanner();
    p.panningModel = 'equalpower';
    p.distanceModel = 'inverse';
    p.refDistance = ref;
    p.maxDistance = max;
    p.rolloffFactor = this.cfg.spatial?.rolloff ?? 1.2;
    return p;
  }

  /** Never the same recording twice in a row when there are several. */
  private pickSample(key: string, samples: readonly string[]): string {
    if (samples.length === 1) return samples[0]!;
    const last = this.lastSample.get(key);
    let pick = samples[Math.floor(Math.random() * samples.length)]!;
    if (pick === last) pick = samples[(samples.indexOf(pick) + 1) % samples.length]!;
    this.lastSample.set(key, pick);
    return pick;
  }

  private playBuffer(ctx: AudioContext, buf: AudioBuffer, def: SoundDef, gain: number, out: AudioNode): void {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const [p0, p1] = def.pitch ?? [0.94, 1.06];
    src.playbackRate.value = (def.rate ?? 1) * lerp(p0, p1, Math.random());
    const g = ctx.createGain();
    const t = ctx.currentTime + 0.005;
    let offset = 0;
    let dur = buf.duration;
    if (def.slice) {
      const [o, d] = def.slice;
      dur = Math.min(d, buf.duration);
      offset = o < 0 ? Math.random() * Math.max(0, buf.duration - dur) : Math.min(o, Math.max(0, buf.duration - 0.05));
      dur = Math.min(dur, buf.duration - offset);
    }
    const level = gain * lerp(0.88, 1.06, Math.random());
    const playTime = dur / src.playbackRate.value;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, level), t + Math.min(0.012, playTime * 0.2));
    g.gain.setValueAtTime(Math.max(0.0002, level), t + Math.max(0.013, playTime - Math.min(0.08, playTime * 0.3)));
    g.gain.exponentialRampToValueAtTime(0.0001, t + playTime);
    src.connect(g).connect(out);
    src.start(t, offset, dur + 0.02);
    this.voices.push({ src, ends: t + playTime + 0.05, out: g });
    src.onended = () => g.disconnect();
  }

  private reapVoices(now: number): void {
    for (let i = this.voices.length - 1; i >= 0; i--) if (this.voices[i]!.ends < now) this.voices.splice(i, 1);
  }

  // ---- ambience beds ------------------------------------------------------------------

  /** Procedural profile weights (the detail events of each era over the beds). */
  setAmbience(weights: Record<string, number>): void {
    this.proc?.setAmbience(weights);
  }

  setBoost(key: string, profile: string, boost: number): void {
    this.proc?.setBoost(key, profile, boost);
  }

  setMemoryLevel(level: number): void {
    this.proc?.setMemoryLevel(level);
  }

  /** The beds of a node: its own, or its ambience profile's. */
  bedsOf(node: SceneConfig): BedConfig[] {
    const own = this.cfg.nodes[node.id]?.beds;
    if (own) return own;
    return node.ambience ? this.cfg.profiles[node.ambience] ?? [] : [];
  }

  /** Nodes around the player with their share of the mix (the crossfade across a gap). */
  setNodeMix(layers: ReadonlyArray<readonly [SceneConfig | null, number]>): void {
    const wanted: Record<string, number> = {};
    for (const [node, w] of layers) {
      if (!node || w <= 0.0005) continue;
      for (const b of this.bedsOf(node)) wanted[b.sample] = Math.max(wanted[b.sample] ?? 0, w * (b.gain ?? 1));
    }
    this.bedWanted = wanted;
  }

  /** 0..1 scales the beds (the ending lifts the camera out of the station). */
  setAtmosphere(k: number): void {
    this.atmosphere = clamp(k, 0, 1);
  }

  /** A bed at its own level, not scaled by the atmosphere (null: none). */
  setExtraBed(key: string | null, level = 0): void {
    if (!key) {
      this.extraBed = null;
      return;
    }
    if (this.extraBed?.key !== key) this.prefetch([key]);
    this.extraBed = { key, level: clamp(level, 0, 1) };
  }

  /** One of the beds of a moment outside the memories, at its own level (0 lets it fade out). */
  setMomentBed(key: string, level: number): void {
    if (level <= 0.0005) {
      this.momentBeds.delete(key);
      return;
    }
    if (!this.momentBeds.has(key)) this.prefetch([key]);
    this.momentBeds.set(key, clamp(level, 0, 1));
  }

  /** Editor: play one bed alone (null: back to the mix). */
  setSolo(key: string | null): void {
    this.solo = key;
    if (key) this.prefetch([key]);
  }

  private updateBeds(dt: number): void {
    const ctx = this.ctx!;
    const keys = new Set([...Object.keys(this.bedWanted), ...this.beds.keys(), ...this.momentBeds.keys()]);
    if (this.solo) keys.add(this.solo);
    if (this.extraBed) keys.add(this.extraBed.key);
    const tau = Math.max(0.2, this.cfg.crossfade ?? 1.6) / 3;
    const k = 1 - Math.exp(-dt / tau);
    for (const key of keys) {
      let bed = this.beds.get(key);
      let target = this.solo ? (key === this.solo ? 1 : 0) : (this.bedWanted[key] ?? 0) * this.atmosphere;
      if (!this.solo && this.extraBed?.key === key) target = Math.max(target, this.extraBed.level);
      if (!this.solo) target = Math.max(target, this.momentBeds.get(key) ?? 0);
      if (!bed) {
        if (target <= 0.001) continue;
        const gain = ctx.createGain();
        gain.gain.value = 0;
        gain.connect(this.ambientBus!);
        bed = { key, src: null, gain, level: 0, target: 0, idle: 0, loading: false };
        this.beds.set(key, bed);
      }
      bed.target = target;
      bed.level += (target - bed.level) * k;
      bed.gain.gain.setTargetAtTime(bed.level, ctx.currentTime, 0.05);
      if (!bed.src && !bed.loading && target > 0.001) {
        bed.loading = true;
        void this.buffer(key).then((buf) => {
          bed!.loading = false;
          if (!buf || bed!.src || !this.beds.has(key)) return;
          const src = ctx.createBufferSource();
          src.buffer = buf;
          src.loop = true;
          src.connect(bed!.gain);
          src.start(ctx.currentTime + 0.02, Math.random() * buf.duration);
          bed!.src = src;
        });
      }
      bed.idle = bed.level < 0.002 && target <= 0.001 ? bed.idle + dt : 0;
      if (bed.idle > 10) {
        try { bed.src?.stop(); } catch { /* not started */ }
        bed.src?.disconnect();
        bed.gain.disconnect();
        this.beds.delete(key);
      }
    }
  }

  // ---- memory layers and 3D sources -------------------------------------------------

  /**
   * A built node this frame: its memory layers follow its progress (0..1), faded by its presence (how near the
   * player is), and its 3D sources stand where `place` puts node-relative (s, x, h). `peak`: the furthest the memory
   * has come (a source with `until` falls silent for good there).
   */
  updateNode(id: string, progress: number, presence: number, place: (s: number, x: number, h: number, out: THREE.Vector3) => THREE.Vector3, peak = progress): void {
    const ctx = this.ctx;
    const cfg = this.cfg.nodes[id];
    if (!ctx || !cfg || (!cfg.memory?.length && !cfg.sources?.length && !cfg.reverb)) return;
    let n = this.nodes.get(id);
    if (!n) {
      if (presence <= 0.001) return;
      n = { layers: [], sources: [], seen: true };
      for (const l of cfg.memory ?? []) n.layers.push(this.makeLayer(ctx, l));
      for (const s of cfg.sources ?? []) n.sources.push(this.makeSource(ctx, s, place));
      this.nodes.set(id, n);
    }
    n.seen = true;
    const now = ctx.currentTime;
    for (const layer of n.layers) {
      const c = layer.cfg;
      // A layer with `to` below `from` fades out as the memory deepens (the old factory giving way to the new one).
      const k = c.to >= c.from ? smoothstep(c.from, Math.max(c.from + 1e-3, c.to), progress) : 1 - smoothstep(c.to, c.from, progress);
      const level = (c.gain ?? 0.5) * k * presence;
      layer.level = level;
      layer.gain.gain.setTargetAtTime(level, now, 0.12);
      layer.send.gain.setTargetAtTime(level * (c.reverb ?? 0), now, 0.2);
      if (layer.rate && c.rate) layer.rate.setTargetAtTime(lerp(c.rate[0], c.rate[1], k), now, 0.2);
      if (c.freq) for (const f of layer.freq) f.setTargetAtTime(lerp(c.freq[0], c.freq[1], k) * (f === layer.freq[1] ? 1.007 : 1), now, 0.25);
      if (layer.filter && c.cutoff) layer.filter.frequency.setTargetAtTime(lerp(c.cutoff[0], c.cutoff[1], k), now, 0.2);
    }
    this.reverbWanted = Math.max(this.reverbWanted, (cfg.reverb ?? 0) * smoothstep(0.05, 0.6, progress) * presence);
    for (const src of n.sources) {
      const c = src.cfg;
      let k = c.from === undefined ? 1 : smoothstep(c.from, Math.max(c.from + 1e-3, c.to ?? 1), progress);
      if (c.until !== undefined && peak >= c.until) k = 0;
      src.gain.gain.setTargetAtTime((c.gain ?? 0.5) * k * Math.min(1, presence * 1.5), now, 0.15);
    }
  }

  /** Release the layers and sources of nodes not updated since the last call (unloaded memories). */
  sweepNodes(): void {
    for (const [id, n] of this.nodes) {
      if (!n.seen) this.releaseNode(id);
      else n.seen = false;
    }
  }

  releaseNode(id: string): void {
    const n = this.nodes.get(id);
    if (!n) return;
    for (const l of n.layers) {
      for (const s of l.nodes) { try { s.stop(); } catch { /* not started */ } s.disconnect(); }
      l.gain.disconnect();
      l.send.disconnect();
    }
    for (const s of n.sources) {
      for (const node of s.nodes) { try { node.stop(); } catch { /* not started */ } node.disconnect(); }
      s.gain.disconnect();
      s.panner.disconnect();
    }
    this.nodes.delete(id);
  }

  private makeLayer(ctx: AudioContext, c: MemoryLayerConfig): Layer {
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(c.bus === 'ambient' ? this.ambientBus! : this.sfxBus!);
    const send = ctx.createGain();
    send.gain.value = 0;
    send.connect(this.reverbSend!);
    gain.connect(send);
    const layer: Layer = { cfg: c, gain, send, nodes: [], rate: null, freq: [], filter: null, level: 0, next: 0.5, loading: false };
    if (c.sample) {
      layer.loading = true;
      void this.buffer(c.sample).then((buf) => {
        layer.loading = false;
        if (!buf || !this.ctx) return;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        src.playbackRate.value = c.rate?.[0] ?? 1;
        src.connect(this.layerFilter(ctx, layer, c)).connect(gain);
        src.start(ctx.currentTime + 0.02, Math.random() * buf.duration);
        layer.rate = src.playbackRate;
        layer.nodes.push(src);
      });
      return layer;
    }
    const proc = this.proc!;
    switch (c.proc ?? 'drone') {
      case 'drone':
      case 'hum': {
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = c.proc === 'hum' ? 700 : 420;
        lp.connect(gain);
        const base = c.freq?.[0] ?? (c.proc === 'hum' ? 100 : 55);
        for (const [mul, type, g] of (c.proc === 'hum' ? [[1, 'sine', 0.5], [2, 'sine', 0.25], [3, 'triangle', 0.08]] : [[1, 'triangle', 0.5], [1.5, 'sine', 0.22], [2.01, 'sine', 0.15]]) as Array<[number, OscillatorType, number]>) {
          const osc = ctx.createOscillator();
          osc.type = type;
          osc.frequency.value = base * mul;
          const og = ctx.createGain();
          og.gain.value = g;
          osc.connect(og).connect(lp);
          osc.start();
          layer.nodes.push(osc);
          if (mul <= 1.01) layer.freq.push(osc.frequency);
        }
        layer.filter = lp;
        break;
      }
      case 'hiss':
      case 'rumble':
      case 'noise':
      case 'shimmer': {
        const src = ctx.createBufferSource();
        src.buffer = proc.noiseBuffer;
        src.loop = true;
        const f = ctx.createBiquadFilter();
        f.type = c.proc === 'rumble' ? 'lowpass' : c.proc === 'hiss' ? 'highpass' : 'bandpass';
        f.frequency.value = c.cutoff?.[0] ?? (c.proc === 'rumble' ? 140 : c.proc === 'hiss' ? 2600 : c.proc === 'shimmer' ? 6200 : 900);
        f.Q.value = c.proc === 'shimmer' ? 6 : 0.7;
        src.connect(f).connect(gain);
        src.start(0, Math.random() * 1.5);
        layer.nodes.push(src);
        layer.filter = f;
        if (c.proc === 'rumble') {
          // a slow swell, like walls being stretched
          const lfo = ctx.createOscillator();
          lfo.frequency.value = 0.18;
          const lg = ctx.createGain();
          lg.gain.value = 60;
          lfo.connect(lg).connect(f.frequency);
          lfo.start();
          layer.nodes.push(lfo);
        }
        break;
      }
      default:
        break;
    }
    return layer;
  }

  private layerFilter(ctx: AudioContext, layer: Layer, c: MemoryLayerConfig): AudioNode {
    if (!c.cutoff) return layer.gain;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = c.cutoff[0];
    f.connect(layer.gain);
    layer.filter = f;
    return f;
  }

  private makeSource(ctx: AudioContext, c: SoundSourceConfig, place: (s: number, x: number, h: number, out: THREE.Vector3) => THREE.Vector3): Source {
    const panner = this.panner(ctx, c.ref ?? this.cfg.spatial?.ref ?? 2.5, c.max ?? this.cfg.spatial?.max ?? 40);
    const at = place(c.s, c.x, c.h ?? 1.2, new THREE.Vector3());
    panner.positionX.value = at.x;
    panner.positionY.value = at.y;
    panner.positionZ.value = at.z;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(panner).connect(this.sfxBus!);
    const src: Source = { cfg: c, panner, gain, nodes: [], loading: false };
    if (c.sample) {
      src.loading = true;
      void this.buffer(c.sample).then((buf) => {
        src.loading = false;
        if (!buf) return;
        const node = ctx.createBufferSource();
        node.buffer = buf;
        node.loop = true;
        node.playbackRate.value = c.rate ?? 1;
        node.connect(gain);
        node.start(ctx.currentTime + 0.02, Math.random() * buf.duration);
        src.nodes.push(node);
      });
    } else {
      const noise = ctx.createBufferSource();
      noise.buffer = this.proc!.noiseBuffer;
      noise.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = c.proc === 'hum' ? 'lowpass' : 'highpass';
      f.frequency.value = c.proc === 'hum' ? 160 : 3000;
      noise.connect(f).connect(gain);
      noise.start(0, Math.random() * 1.5);
      src.nodes.push(noise);
      if (c.proc === 'hum') {
        const osc = ctx.createOscillator();
        osc.frequency.value = 96;
        const og = ctx.createGain();
        og.gain.value = 0.4;
        osc.connect(og).connect(gain);
        osc.start();
        src.nodes.push(osc);
      }
    }
    return src;
  }

  // ---- frame ------------------------------------------------------------------------

  /**
   * Crossfade the beds, move the listener with the camera, schedule events. Fades run on the audio clock, not the
   * frame time (capped on slow frames), so a crossfade takes as long on a slow machine as on a fast one.
   */
  update(_frameDt: number, camera: THREE.Camera): void {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const clock = ctx.currentTime;
    const dt = clamp(clock - this.lastClock, 0, 0.5);
    this.lastClock = clock;
    if (dt <= 0) return;
    const l = ctx.listener;
    camera.getWorldPosition(_camPos);
    camera.getWorldDirection(_fwd);
    _up.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
    if (l.positionX) {
      const t = ctx.currentTime;
      l.positionX.setValueAtTime(_camPos.x, t);
      l.positionY.setValueAtTime(_camPos.y, t);
      l.positionZ.setValueAtTime(_camPos.z, t);
      l.forwardX.setValueAtTime(_fwd.x, t);
      l.forwardY.setValueAtTime(_fwd.y, t);
      l.forwardZ.setValueAtTime(_fwd.z, t);
      l.upX.setValueAtTime(_up.x, t);
      l.upY.setValueAtTime(_up.y, t);
      l.upZ.setValueAtTime(_up.z, t);
    } else {
      (l as unknown as { setPosition(x: number, y: number, z: number): void }).setPosition(_camPos.x, _camPos.y, _camPos.z);
      (l as unknown as { setOrientation(a: number, b: number, c: number, d: number, e: number, f: number): void }).setOrientation(_fwd.x, _fwd.y, _fwd.z, _up.x, _up.y, _up.z);
    }
    this.updateBeds(dt);
    this.proc?.update(dt, this.muted);
    // Sparkles of shimmer layers, denser as their memory deepens.
    for (const n of this.nodes.values()) {
      for (const layer of n.layers) {
        if (layer.cfg.proc !== 'shimmer' || layer.level < 0.01 || this.muted) continue;
        layer.next -= dt;
        if (layer.next > 0) continue;
        layer.next = 0.25 + Math.random() * (1.4 - Math.min(1, layer.level * 2));
        this.sparkle(ctx, layer.gain, layer.level);
      }
    }
    this.reverbLevel += (this.reverbWanted - this.reverbLevel) * Math.min(1, dt * 1.5);
    this.reverbSend?.gain.setTargetAtTime(clamp(this.reverbLevel, 0, 0.9), ctx.currentTime, 0.1);
    this.reverbWanted = 0;
  }

  private sparkle(ctx: AudioContext, out: AudioNode, level: number): void {
    const f = PENTA[Math.floor(Math.random() * PENTA.length)]! * (Math.random() < 0.3 ? 2 : 1);
    const t = ctx.currentTime + 0.01;
    const osc = ctx.createOscillator();
    osc.frequency.value = f;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, 0.06 * Math.min(1, level * 3)), t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.4);
    osc.connect(g).connect(out);
    osc.start(t);
    osc.stop(t + 1.5);
  }

  // ---- debug ------------------------------------------------------------------------

  /** Current levels (debug panel / editor). */
  levels(): { beds: Record<string, number>; profiles: Record<string, number>; layers: Record<string, number>; voices: number; reverb: number } {
    const beds: Record<string, number> = {};
    for (const [k, b] of this.beds) if (b.level > 0.01) beds[k] = Math.round(b.level * 100) / 100;
    const layers: Record<string, number> = {};
    for (const [id, n] of this.nodes) n.layers.forEach((l, i) => { if (l.level > 0.01) layers[`${id}#${i}:${l.cfg.sample ?? l.cfg.proc}`] = Math.round(l.level * 100) / 100; });
    if (this.ctx) this.reapVoices(this.ctx.currentTime);
    return { beds, profiles: this.proc?.ambienceLevels() ?? {}, layers, voices: this.voices.length, reverb: Math.round(this.reverbLevel * 100) / 100 };
  }

  /** Every node's audio entry (editor). */
  nodeConfig(id: string): NodeAudioConfig | undefined {
    return this.cfg.nodes[id];
  }
}
