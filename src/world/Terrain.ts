import * as THREE from 'three';
import type { SceneConfig } from '../core/Config';
import { mulberry32, randRange } from '../core/math';
import type { PlanetPath } from '../player/PlanetPath';

const _dir = new THREE.Vector3();

export function randomDir(rng: () => number, out: THREE.Vector3): THREE.Vector3 {
  const u = rng() * 2 - 1;
  const t = rng() * Math.PI * 2;
  const r = Math.sqrt(1 - u * u);
  return out.set(r * Math.cos(t), u, r * Math.sin(t));
}

/**
 * The lie of the land between the turns of the road: low faceted ridges and hills rise along the middle of every
 * band of land (the far horizon of each memory, and a screen between the eras on the neighbouring turns), higher
 * toward the empty poles. The ground stays exactly flat wherever a story node has its scene (as far as its props,
 * their footprints and its memory copies reach) and along the open road, so nothing placed on the planet floats
 * or sinks.
 */
export class Terrain {
  private readonly dirs: Float32Array;
  private readonly flat: Float32Array;
  private readonly count: number;
  private readonly R: number;
  private readonly ramp: number;
  private readonly cosReach: number;
  private readonly waves: Float32Array;

  constructor(R: number, path: PlanetPath, nodes: readonly SceneConfig[], roadHalf: number, reach: (node: SceneConfig) => number, seed: number) {
    this.R = R;
    this.ramp = 11;
    const step = 2;
    this.count = Math.max(2, Math.ceil(path.length / step) + 1);
    this.dirs = new Float32Array(this.count * 3);
    this.flat = new Float32Array(this.count);
    const corridor = roadHalf + 10;
    const spans = nodes.map((n) => ({ a: n.pathRange[0] - 6, b: n.pathRange[1] + 6, w: Math.max(n.clearWidth ?? 18, (n.groundWidth ?? 20) + 2, reach(n) + 6) }));
    let maxFlat = corridor;
    for (let k = 0; k < this.count; k++) {
      const s = Math.min(path.length, k * step);
      path.dirAt(s, _dir);
      this.dirs[k * 3] = _dir.x;
      this.dirs[k * 3 + 1] = _dir.y;
      this.dirs[k * 3 + 2] = _dir.z;
      let w = corridor;
      for (const sp of spans) if (s >= sp.a && s <= sp.b) w = Math.max(w, sp.w);
      this.flat[k] = w;
      maxFlat = Math.max(maxFlat, w);
    }
    this.cosReach = Math.cos((maxFlat + this.ramp + 4) / R);
    // A handful of long, slow waves in random directions: rolling ridges 20-60 m across.
    const rng = mulberry32(seed);
    const n = 9;
    this.waves = new Float32Array(n * 5);
    for (let i = 0; i < n; i++) {
      randomDir(rng, _dir);
      const k = (2 * Math.PI) / randRange(rng, 22, 64);
      this.waves[i * 5] = _dir.x * k;
      this.waves[i * 5 + 1] = _dir.y * k;
      this.waves[i * 5 + 2] = _dir.z * k;
      this.waves[i * 5 + 3] = rng() * Math.PI * 2;
      this.waves[i * 5 + 4] = 1 / (1 + i * 0.35);
    }
  }

  /** 0 on the scenes and the road, rising to 1 a ramp's width beyond them. */
  mask(dir: THREE.Vector3): number {
    let best = Infinity;
    const d = this.dirs;
    for (let k = 0; k < this.count; k++) {
      const dot = d[k * 3]! * dir.x + d[k * 3 + 1]! * dir.y + d[k * 3 + 2]! * dir.z;
      if (dot < this.cosReach) continue;
      const dist = Math.acos(Math.min(1, dot)) * this.R - this.flat[k]!;
      if (dist < best) best = dist;
      if (best <= 0) return 0;
    }
    if (!Number.isFinite(best)) return 1;
    const t = Math.min(1, best / this.ramp);
    return t * t * (3 - 2 * t);
  }

  /** Height of the land above the planet's sphere in a direction (metres). */
  heightAt(dir: THREE.Vector3): number {
    const m = this.mask(dir);
    if (m <= 0) return 0;
    const x = dir.x * this.R;
    const y = dir.y * this.R;
    const z = dir.z * this.R;
    let n = 0;
    let sum = 0;
    const w = this.waves;
    for (let i = 0; i < w.length; i += 5) {
      n += Math.sin(w[i]! * x + w[i + 1]! * y + w[i + 2]! * z + w[i + 3]!) * w[i + 4]!;
      sum += w[i + 4]!;
    }
    n /= sum;
    // Ridges of 5-13 m, the poles (far from every road) a little higher.
    const polar = Math.max(0, Math.abs(dir.y) - 0.86) * 40;
    return m * Math.max(0, 8.5 + n * 11 + polar);
  }
}
