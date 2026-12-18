import { clamp } from '../core/math';

/** One background-music track (see docs/ASSET_CREDITS.md for every source and licence). */
export interface MusicTrack {
  url: string;
  title: string;
  artist: string;
  license: string;
  source: string;
  /** Loudness trim (1 = as encoded; the files are normalised to -20 LUFS). */
  gain?: number;
}

interface Player {
  el: HTMLAudioElement;
  node: MediaElementAudioSourceNode | null;
  gain: GainNode | null;
  /** Current and wanted share of this track in the mix (0..1). */
  level: number;
  target: number;
  /** Seconds it has been silent (released after a while). */
  idle: number;
}

/**
 * Background music: every story node names a track, and the tracks crossfade
 * by the player's position on the road the same way ambiences and road
 * surfaces do. Files stream from `audio/music` (nothing is downloaded until a
 * node's track is near), play through the game's master volume and carry
 * their own volume setting. Pausing ducks the music; a node may fall silent
 * once its memory is complete (the screens going dark in 2020).
 */
export class MusicSystem {
  /** 0..1 music volume (player setting). */
  volume = 0.6;
  private readonly players = new Map<string, Player>();
  private wanted: Record<string, number> = {};
  private duck = 1;
  private duckTarget = 1;
  /** A memory's own quiet after its work (eased by the caller, applied as it comes: a sudden silence is sudden). */
  private hush = 1;
  private ctx: AudioContext | null = null;
  private out: AudioNode | null = null;
  private bus: GainNode | null = null;

  constructor(private readonly tracks: Readonly<Record<string, MusicTrack>>) {}

  /** Connect to the game's audio graph (after the first user gesture created it). */
  attach(ctx: AudioContext, out: AudioNode): void {
    if (this.ctx === ctx) return;
    this.ctx = ctx;
    this.out = out;
    this.bus = ctx.createGain();
    this.bus.gain.value = this.volume;
    this.bus.connect(out);
    for (const p of this.players.values()) this.route(p);
  }

  setVolume(volume: number): void {
    this.volume = clamp(volume, 0, 1);
    if (this.bus && this.ctx) this.bus.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.1);
  }

  /** Track id → share at the player's position; the sum is normally 1. */
  setMix(weights: Record<string, number>): void {
    this.wanted = weights;
  }

  /** 1 = full, lower while paused or while the story wants quiet. */
  setDuck(k: number): void {
    this.duckTarget = clamp(k, 0, 1);
  }

  /** 1 = full; the quiet after a memory's work (see StoryNode.soundLevel), not eased here. */
  setHush(k: number): void {
    this.hush = clamp(k, 0, 1);
  }

  /** Start buffering a track that will be needed soon (the next node's). */
  prefetch(id: string): void {
    if (this.tracks[id] && !this.players.has(id)) this.player(id);
  }

  private player(id: string): Player | null {
    let p = this.players.get(id) ?? null;
    if (p) return p;
    const track = this.tracks[id];
    if (!track) return null;
    const el = new Audio();
    el.src = new URL(track.url, document.baseURI).href;
    el.loop = true;
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    p = { el, node: null, gain: null, level: 0, target: 0, idle: 0 };
    this.players.set(id, p);
    this.route(p);
    return p;
  }

  private route(p: Player): void {
    if (!this.ctx || !this.bus || p.node) return;
    try {
      p.node = this.ctx.createMediaElementSource(p.el);
      p.gain = this.ctx.createGain();
      p.gain.gain.value = 0;
      p.node.connect(p.gain).connect(this.bus);
    } catch {
      // Without Web Audio the element plays directly at its own volume.
      p.node = null;
      p.gain = null;
    }
  }

  update(dt: number): void {
    this.duck += (this.duckTarget - this.duck) * Math.min(1, dt * 2.5);
    for (const id of Object.keys(this.wanted)) {
      if ((this.wanted[id] ?? 0) > 0.001) this.player(id);
    }
    for (const [id, p] of this.players) {
      const track = this.tracks[id]!;
      p.target = clamp(this.wanted[id] ?? 0, 0, 1);
      // Fade in a little slower than out, so a crossfade never dips.
      const rate = p.target > p.level ? 0.45 : 0.6;
      p.level += clamp(p.target - p.level, -rate * dt, rate * dt);
      const audible = p.level * this.duck * this.hush * (track.gain ?? 1);
      if (p.gain && this.ctx) {
        p.gain.gain.setTargetAtTime(audible, this.ctx.currentTime, 0.08);
      } else {
        p.el.volume = clamp(audible * this.volume, 0, 1);
      }
      const shouldPlay = p.level > 0.002 || p.target > 0.002;
      if (shouldPlay && p.el.paused && this.ctx && this.ctx.state === 'running') {
        void p.el.play().catch(() => undefined);
      } else if (!shouldPlay && !p.el.paused) {
        p.el.pause();
      }
      p.idle = shouldPlay ? 0 : p.idle + dt;
      // Tracks left far behind are released (their file stays in the browser cache).
      if (p.idle > 30) this.release(id, p);
    }
  }

  private release(id: string, p: Player): void {
    p.el.pause();
    p.node?.disconnect();
    p.gain?.disconnect();
    p.el.removeAttribute('src');
    p.el.load();
    this.players.delete(id);
  }

  /** Track id → audible level (debug panel). */
  levels(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [id, p] of this.players) if (p.level > 0.01) out[id] = Math.round(p.level * 100) / 100;
    return out;
  }

  dispose(): void {
    for (const [id, p] of [...this.players]) this.release(id, p);
    this.bus?.disconnect();
  }
}
