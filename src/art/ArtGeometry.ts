import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clamp, lerp, mulberry32 } from '../core/math';

/*
 * Procedural geometry for the stylized ("painted meadow") art: grass tufts,
 * flowers, painterly tree crowns built from leaf cards, chunky rocks, logs,
 * stumps, haystacks and pond water. Everything is built once per shape and
 * shared; object space is +Y up with the base at the origin.
 */

function hash3(x: number, y: number, z: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 1440670441) ^ Math.imul(seed | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth 3D value noise in 0..1. */
export function noise3(x: number, y: number, z: number, seed = 0): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const xf = x - xi;
  const yf = y - yi;
  const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const w = zf * zf * (3 - 2 * zf);
  const c = (dx: number, dy: number, dz: number) => hash3(xi + dx, yi + dy, zi + dz, seed);
  const x00 = lerp(c(0, 0, 0), c(1, 0, 0), u);
  const x10 = lerp(c(0, 1, 0), c(1, 1, 0), u);
  const x01 = lerp(c(0, 0, 1), c(1, 0, 1), u);
  const x11 = lerp(c(0, 1, 1), c(1, 1, 1), u);
  return lerp(lerp(x00, x10, v), lerp(x01, x11, v), w);
}

export function randomUnit(rng: () => number, out = new THREE.Vector3()): THREE.Vector3 {
  const u = rng() * 2 - 1;
  const t = rng() * Math.PI * 2;
  const r = Math.sqrt(1 - u * u);
  return out.set(r * Math.cos(t), u, r * Math.sin(t));
}

/** Indexed triangle list with optional vertex colours. */
class GeoBuilder {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly uvs: number[] = [];
  private readonly col: number[] = [];
  private readonly idx: number[] = [];

  constructor(private readonly colored: boolean) {}

  get count(): number {
    return this.pos.length / 3;
  }

  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, c?: THREE.Color): number {
    this.pos.push(x, y, z);
    const l = Math.hypot(nx, ny, nz) || 1;
    this.nor.push(nx / l, ny / l, nz / l);
    this.uvs.push(u, v);
    if (this.colored) this.col.push(c?.r ?? 1, c?.g ?? 1, c?.b ?? 1);
    return this.count - 1;
  }

  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c);
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.idx.push(a, b, c, a, c, d);
  }

  build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    if (this.colored) geo.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    geo.setIndex(this.idx);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    return geo;
  }
}

const _c = new THREE.Color();
const _c2 = new THREE.Color();
const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _t1 = new THREE.Vector3();
const _t2 = new THREE.Vector3();

function mixColor(a: string, b: string, t: number, out = _c): THREE.Color {
  return out.set(a).lerp(_c2.set(b), clamp(t, 0, 1));
}

// ---- grass -------------------------------------------------------------------

export interface TuftShape {
  blades: number;
  height: number;
  /** Blade width at the root. */
  width: number;
  /** Radius over which blade roots spread. */
  spread: number;
  /** Outward reach of a blade tip as a fraction of its height. */
  lean: number;
  seed: number;
  /** Segments below the tip (2 = quad + tip triangle). */
  rows?: number;
}

/** A tuft of tapered blades curving outward; uv.y runs root (0) → tip (1). */
export function grassTuft(shape: TuftShape): THREE.BufferGeometry {
  const rng = mulberry32(shape.seed);
  const b = new GeoBuilder(false);
  const rows = Math.max(2, shape.rows ?? 2);
  for (let i = 0; i < shape.blades; i++) {
    const theta = (i / shape.blades) * Math.PI * 2 + rng() * 1.1;
    const dx = Math.cos(theta);
    const dz = Math.sin(theta);
    const root = Math.sqrt(rng()) * shape.spread;
    const rx = dx * root;
    const rz = dz * root;
    const h = shape.height * (0.6 + rng() * 0.5);
    const w = shape.width * (0.7 + rng() * 0.6);
    const lean = shape.lean * (0.45 + rng() * 0.9);
    const face = theta + (rng() - 0.5) * 1.0;
    const wx = -Math.sin(face);
    const wz = Math.cos(face);
    const nx = Math.cos(face);
    const nz = Math.sin(face);
    const first = b.count;
    for (let r = 0; r < rows; r++) {
      const t = r / rows;
      const reach = lean * h * Math.pow(t, 1.5);
      const y = h * t * (1 - 0.25 * lean * t);
      const half = 0.5 * w * (1 - 0.7 * t);
      const cx = rx + dx * reach;
      const cz = rz + dz * reach;
      b.vertex(cx - wx * half, y, cz - wz * half, nx, 1, nz, 0, t);
      b.vertex(cx + wx * half, y, cz + wz * half, nx, 1, nz, 1, t);
    }
    b.vertex(rx + dx * lean * h, h * (1 - 0.25 * lean), rz + dz * lean * h, nx, 1, nz, 0.5, 1);
    for (let r = 0; r < rows - 1; r++) {
      const a = first + r * 2;
      b.quad(a, a + 1, a + 3, a + 2);
    }
    const last = first + (rows - 1) * 2;
    b.tri(last, last + 1, first + rows * 2);
  }
  return b.build();
}

// ---- flowers -----------------------------------------------------------------

/**
 * A flower on a thin stem. Stem and leaves have uv.x < 1 and keep their vertex
 * colour; petals have uv.x >= 2 and take the instance colour (see GrassMaterial `flower`).
 * `cup`: poppy-like cup of wide petals with a dark heart; `star`: daisy with a yellow heart.
 */
export function flowerGeometry(seed: number, kind: 'cup' | 'star' = 'cup'): THREE.BufferGeometry {
  const rng = mulberry32(seed);
  const b = new GeoBuilder(true);
  const H = 0.3 + rng() * 0.16;
  const tx = (rng() - 0.5) * 0.07;
  const tz = (rng() - 0.5) * 0.07;
  const sw = 0.011;
  const stemLow = new THREE.Color('#2f6a2a');
  const stemHigh = new THREE.Color('#5c9a3a');
  for (const ang of [0, Math.PI / 2]) {
    const ax = Math.cos(ang) * sw;
    const az = Math.sin(ang) * sw;
    const nx = -Math.sin(ang);
    const nz = Math.cos(ang);
    const a = b.vertex(-ax, 0, -az, nx, 0.4, nz, 0, 0, stemLow);
    const c = b.vertex(ax, 0, az, nx, 0.4, nz, 1, 0, stemLow);
    const d = b.vertex(tx + ax, H, tz + az, nx, 0.4, nz, 1, 0.95, stemHigh);
    const e = b.vertex(tx - ax, H, tz - az, nx, 0.4, nz, 0, 0.95, stemHigh);
    b.quad(a, c, d, e);
  }
  const leaf = new THREE.Color('#3f7f2f');
  for (let k = 0; k < 2; k++) {
    const y = 0.05 + k * 0.09 + rng() * 0.03;
    const ang = rng() * Math.PI * 2;
    const len = 0.1 + rng() * 0.05;
    const ox = Math.cos(ang);
    const oz = Math.sin(ang);
    const wx = -oz * 0.02;
    const wz = ox * 0.02;
    const t = y / H;
    const a = b.vertex(-wx, y, -wz, ox, 1, oz, 0, t, leaf);
    const c = b.vertex(wx, y, wz, ox, 1, oz, 1, t, leaf);
    const d = b.vertex(ox * len, y + len * 0.55, oz * len, ox, 1, oz, 0.5, Math.min(0.9, t + 0.2), leaf);
    b.tri(a, c, d);
  }
  const inner = new THREE.Color().setScalar(0.72);
  const outer = new THREE.Color().setScalar(1);
  if (kind === 'cup') {
    const petals = 5;
    for (let p = 0; p < petals; p++) {
      const ang = (p / petals) * Math.PI * 2 + rng() * 0.5;
      const ox = Math.cos(ang);
      const oz = Math.sin(ang);
      const px = -oz;
      const pz = ox;
      const r0 = 0.008;
      const r1 = 0.058 + rng() * 0.012;
      const w0 = 0.012;
      const w1 = 0.034;
      const lift = 0.032;
      const a = b.vertex(tx + ox * r0 - px * w0, H, tz + oz * r0 - pz * w0, ox * 0.3, 1, oz * 0.3, 2, 1, inner);
      const c = b.vertex(tx + ox * r0 + px * w0, H, tz + oz * r0 + pz * w0, ox * 0.3, 1, oz * 0.3, 2, 1, inner);
      const d = b.vertex(tx + ox * r1 + px * w1, H + lift, tz + oz * r1 + pz * w1, ox * 0.5, 1, oz * 0.5, 2, 1, outer);
      const e = b.vertex(tx + ox * r1 - px * w1, H + lift, tz + oz * r1 - pz * w1, ox * 0.5, 1, oz * 0.5, 2, 1, outer);
      b.quad(a, c, d, e);
    }
    const heart = new THREE.Color('#1c1614');
    const s = 0.016;
    const y = H + 0.012;
    const a = b.vertex(tx - s, y, tz - s, 0, 1, 0, 0.5, 1, heart);
    const c = b.vertex(tx + s, y, tz - s, 0, 1, 0, 0.5, 1, heart);
    const d = b.vertex(tx + s, y, tz + s, 0, 1, 0, 0.5, 1, heart);
    const e = b.vertex(tx - s, y, tz + s, 0, 1, 0, 0.5, 1, heart);
    b.quad(a, c, d, e);
  } else {
    const petals = 9;
    for (let p = 0; p < petals; p++) {
      const ang = (p / petals) * Math.PI * 2;
      const ox = Math.cos(ang);
      const oz = Math.sin(ang);
      const px = -oz * 0.009;
      const pz = ox * 0.009;
      const r1 = 0.05;
      const a = b.vertex(tx - px, H + 0.004, tz - pz, 0, 1, 0, 2, 1, outer);
      const c = b.vertex(tx + px, H + 0.004, tz + pz, 0, 1, 0, 2, 1, outer);
      const d = b.vertex(tx + ox * r1 + px, H + 0.012, tz + oz * r1 + pz, 0, 1, 0, 2, 1, outer);
      const e = b.vertex(tx + ox * r1 - px, H + 0.012, tz + oz * r1 - pz, 0, 1, 0, 2, 1, outer);
      b.quad(a, c, d, e);
    }
    const heart = new THREE.Color('#f2b632');
    const s = 0.014;
    const y = H + 0.016;
    const a = b.vertex(tx - s, y, tz - s, 0, 1, 0, 0.5, 1, heart);
    const c = b.vertex(tx + s, y, tz - s, 0, 1, 0, 0.5, 1, heart);
    const d = b.vertex(tx + s, y, tz + s, 0, 1, 0, 0.5, 1, heart);
    const e = b.vertex(tx - s, y, tz + s, 0, 1, 0, 0.5, 1, heart);
    b.quad(a, c, d, e);
  }
  return b.build();
}

/** A clump of flowers of one kind as a single geometry (instanced as patches). */
export function flowerPatchGeometry(seed: number, kind: 'cup' | 'star', count: number, radius: number): THREE.BufferGeometry {
  const rng = mulberry32(seed * 19 + 1);
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < count; i++) {
    const g = flowerGeometry(seed * 10 + i, kind);
    const a = rng() * Math.PI * 2;
    const r = Math.sqrt(rng()) * radius;
    const sc = 0.8 + rng() * 0.4;
    g.scale(sc, sc, sc);
    g.rotateY(rng() * Math.PI * 2);
    g.translate(Math.cos(a) * r, 0, Math.sin(a) * r);
    parts.push(g);
  }
  const merged = mergeGeometries(parts) ?? parts[0]!;
  for (const p of parts) if (p !== merged) p.dispose();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

// ---- trees ---------------------------------------------------------------------

export interface TreeShape {
  seed: number;
  /** Height of the crown base (top of the bare trunk). */
  height: number;
  /** Crown radius. */
  crown: number;
  clumps?: number;
  /** Leaf card density multiplier. */
  density?: number;
  /** Vertical squash of the crown (1 = round, < 1 = wide and flat). */
  squash?: number;
  dark?: string;
  light?: string;
}

interface Clump {
  c: THREE.Vector3;
  r: number;
}

function crownLayout(shape: TreeShape): { center: THREE.Vector3; clumps: Clump[] } {
  const rng = mulberry32(shape.seed * 7 + 3);
  const R = shape.crown;
  const sq = shape.squash ?? 1;
  const center = new THREE.Vector3((rng() - 0.5) * 0.3 * R, shape.height + R * 0.6 * sq, (rng() - 0.5) * 0.3 * R);
  const clumps: Clump[] = [{ c: center.clone(), r: R * 0.8 }];
  const n = shape.clumps ?? 5;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + rng() * 0.9;
    const out = R * (0.5 + rng() * 0.28);
    const up = (rng() - 0.4) * R * 0.55 * sq;
    clumps.push({ c: new THREE.Vector3(center.x + Math.cos(a) * out, center.y + up, center.z + Math.sin(a) * out), r: R * (0.46 + rng() * 0.22) });
  }
  clumps.push({ c: new THREE.Vector3(center.x + (rng() - 0.5) * 0.3 * R, center.y + R * 0.52 * sq, center.z + (rng() - 0.5) * 0.3 * R), r: R * 0.56 });
  return { center, clumps };
}

/** A bent tube from a to b (radius ra → rb); `flare` widens the foot into roots. */
function tube(a: THREE.Vector3, b: THREE.Vector3, ra: number, rb: number, sides: number, rng: () => number, flare = false): THREE.BufferGeometry {
  const segs = 4;
  const dir = _v.copy(b).sub(a);
  const len = dir.length();
  dir.normalize();
  const u = new THREE.Vector3().crossVectors(dir, Math.abs(dir.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)).normalize();
  const w = new THREE.Vector3().crossVectors(dir, u).normalize();
  const bendAng = rng() * Math.PI * 2;
  const bend = new THREE.Vector3().addScaledVector(u, Math.cos(bendAng)).addScaledVector(w, Math.sin(bendAng)).multiplyScalar(len * 0.07);
  const geo = new GeoBuilder(false);
  const centre = new THREE.Vector3();
  const off = new THREE.Vector3();
  for (let k = 0; k <= segs; k++) {
    const t = k / segs;
    centre.copy(a).lerp(b, t).addScaledVector(bend, Math.sin(Math.PI * t));
    let r = lerp(ra, rb, t);
    if (flare && t < 0.3) r *= 1 + Math.pow((0.3 - t) / 0.3, 2) * 0.55;
    for (let j = 0; j < sides; j++) {
      const ang = (j / sides) * Math.PI * 2;
      off.copy(u).multiplyScalar(Math.cos(ang)).addScaledVector(w, Math.sin(ang));
      const wobble = 1 + (noise3(j * 1.7, k * 1.3, ra * 50) - 0.5) * 0.16;
      geo.vertex(centre.x + off.x * r * wobble, centre.y + off.y * r * wobble, centre.z + off.z * r * wobble, off.x, off.y, off.z, j / sides, t);
    }
  }
  for (let k = 0; k < segs; k++) {
    for (let j = 0; j < sides; j++) {
      const j1 = (j + 1) % sides;
      geo.quad(k * sides + j, k * sides + j1, (k + 1) * sides + j1, (k + 1) * sides + j);
    }
  }
  return geo.build();
}

/** Trunk and a few branches reaching into the crown clumps. */
export function treeTrunkGeometry(shape: TreeShape): THREE.BufferGeometry {
  const rng = mulberry32(shape.seed * 13 + 5);
  const { center, clumps } = crownLayout(shape);
  const r0 = 0.11 + shape.crown * 0.05;
  const base = new THREE.Vector3(0, -0.2, 0);
  const top = new THREE.Vector3(center.x, center.y - shape.crown * 0.1, center.z);
  const parts = [tube(base, top, r0, r0 * 0.45, 7, rng, true)];
  for (let i = 1; i <= Math.min(3, clumps.length - 2); i++) {
    const clump = clumps[i]!;
    const from = base.clone().lerp(top, 0.55 + rng() * 0.25);
    const to = clump.c.clone().lerp(center, 0.3);
    parts.push(tube(from, to, r0 * 0.42, r0 * 0.16, 5, rng));
  }
  const merged = mergeGeometries(parts) ?? parts[0]!;
  for (const p of parts) if (p !== merged) p.dispose();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * The crown: leaf-cluster cards scattered through overlapping clumps. Normals
 * point out of the crown (biased upward), so the whole crown is lit as one soft
 * volume; vertex colours run from a deep inner green to a sunny outer green.
 */
export function treeCanopyGeometry(shape: TreeShape): THREE.BufferGeometry {
  const rng = mulberry32(shape.seed * 31 + 11);
  const { center, clumps } = crownLayout(shape);
  const b = new GeoBuilder(true);
  const dark = shape.dark ?? '#346a2c';
  const light = shape.light ?? '#a8d860';
  const density = shape.density ?? 1;
  const corner = new THREE.Vector3();
  const uvRot = [[0, 0], [1, 0], [1, 1], [0, 1]] as const;
  for (const clump of clumps) {
    const cards = Math.max(4, Math.round(clamp(10 + clump.r * clump.r * 7, 7, 32) * density));
    for (let i = 0; i < cards; i++) {
      randomUnit(rng, _n);
      const dist = clump.r * (0.4 + 0.6 * Math.sqrt(rng()));
      const p = _v.copy(clump.c).addScaledVector(_n, dist);
      const half = shape.crown * (0.34 + rng() * 0.2);
      randomUnit(rng, _n);
      _t1.set(0, 1, 0).cross(_n);
      if (_t1.lengthSq() < 1e-4) _t1.set(1, 0, 0);
      _t1.normalize();
      _t2.crossVectors(_n, _t1).normalize();
      const spin = rng() * Math.PI * 2;
      const cs = Math.cos(spin);
      const sn = Math.sin(spin);
      const ax = _t1.clone().multiplyScalar(cs).addScaledVector(_t2, sn);
      const ay = _t2.clone().multiplyScalar(cs).addScaledVector(_t1, -sn);
      const rot = Math.floor(rng() * 4);
      const tone = rng();
      const ids: number[] = [];
      for (let k = 0; k < 4; k++) {
        const sx = k === 0 || k === 3 ? -1 : 1;
        const sy = k < 2 ? -1 : 1;
        corner.copy(p).addScaledVector(ax, sx * half).addScaledVector(ay, sy * half);
        const nx = corner.x - center.x;
        const ny = corner.y - center.y + shape.crown * 0.45;
        const nz = corner.z - center.z;
        const l = Math.hypot(nx, ny, nz) || 1;
        const up = ny / l;
        const outward = clamp(Math.hypot(corner.x - center.x, corner.y - center.y, corner.z - center.z) / (shape.crown * 1.4), 0, 1);
        const col = mixColor(dark, light, 0.25 + 0.45 * (up * 0.5 + 0.5) + 0.2 * outward + (tone - 0.5) * 0.25);
        const uv = uvRot[(k + rot) % 4]!;
        ids.push(b.vertex(corner.x, corner.y, corner.z, nx, ny, nz, uv[0], uv[1], col));
      }
      b.quad(ids[0]!, ids[1]!, ids[2]!, ids[3]!);
    }
  }
  return b.build();
}

// ---- rocks ---------------------------------------------------------------------

export type RockKind = 'boulder' | 'slab' | 'flat' | 'pebble';

const ROCK_SCALE: Record<RockKind, [number, number, number]> = {
  boulder: [1.15, 0.82, 1],
  slab: [0.62, 1.5, 1.05],
  flat: [1.35, 0.44, 1.05],
  pebble: [1, 0.66, 0.86],
};

/**
 * Chunky stylized rock: a noisy sphere cut by a few planes, so it has broad flat
 * faces with rounded edges that read clearly under toon light. Unit size; the
 * base sits slightly below y = 0. Vertex colours carry soft patches and moss.
 */
export function rockGeometry(seed: number, kind: RockKind, moss = 0): THREE.BufferGeometry {
  const rng = mulberry32(seed * 97 + 13);
  const ico = new THREE.IcosahedronGeometry(1, kind === 'pebble' ? 1 : 3);
  ico.deleteAttribute('normal');
  ico.deleteAttribute('uv');
  const geo = mergeVertices(ico);
  ico.dispose();
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const scale = ROCK_SCALE[kind];
  const planes: Array<{ n: THREE.Vector3; d: number }> = [];
  const nPlanes = kind === 'pebble' ? 2 : 4 + Math.floor(rng() * 3);
  for (let k = 0; k < nPlanes; k++) {
    const n = randomUnit(rng);
    if (kind === 'slab') n.y *= 0.35;
    if (k === 0) n.set((rng() - 0.5) * 0.4, 1, (rng() - 0.5) * 0.4);
    planes.push({ n: n.normalize(), d: 0.6 + rng() * 0.2 });
  }
  let minY = Infinity;
  const planeOf = new Int8Array(pos.count).fill(-1);
  for (let i = 0; i < pos.count; i++) {
    _v.fromBufferAttribute(pos, i);
    const disp = 1 + (noise3(_v.x * 1.3 + seed, _v.y * 1.3, _v.z * 1.3, seed) - 0.5) * 0.34 + (noise3(_v.x * 3.4, _v.y * 3.4 + seed, _v.z * 3.4, seed + 1) - 0.5) * 0.1;
    _v.multiplyScalar(disp);
    planes.forEach(({ n, d }, k) => {
      const over = _v.dot(n) - d;
      if (over > 0) {
        _v.addScaledVector(n, -over * 0.97);
        planeOf[i] = k;
      }
    });
    _v.set(_v.x * scale[0], _v.y * scale[1], _v.z * scale[2]);
    pos.setXYZ(i, _v.x, _v.y, _v.z);
    minY = Math.min(minY, _v.y);
  }
  // Sit on the ground with the lowest tenth buried.
  geo.translate(0, -minY - scale[1] * 0.12, 0);
  geo.computeVertexNormals();
  const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
  // Cut faces keep their plane's normal: broad flat facets with soft rounded edges between them.
  for (let i = 0; i < pos.count; i++) {
    const k = planeOf[i]!;
    if (k < 0) continue;
    const pn = planes[k]!.n;
    _n.set(pn.x / scale[0], pn.y / scale[1], pn.z / scale[2]).normalize();
    _t1.fromBufferAttribute(nrm, i).lerp(_n, 0.82).normalize();
    nrm.setXYZ(i, _t1.x, _t1.y, _t1.z);
  }
  const colors = new Float32Array(pos.count * 3);
  const mossColor = new THREE.Color('#7fa24a');
  for (let i = 0; i < pos.count; i++) {
    _v.fromBufferAttribute(pos, i);
    const ny = nrm.getY(i);
    const patch = noise3(_v.x * 2.2 + seed, _v.y * 2.2, _v.z * 2.2, seed + 7);
    _c.setScalar(0.8 + 0.2 * patch);
    if (_v.y < 0.12) _c.multiplyScalar(0.86);
    if (moss > 0) {
      const m = clamp((ny - 0.45) * 2.2, 0, 1) * clamp((noise3(_v.x * 1.6, _v.y * 1.6, _v.z * 1.6 + seed, seed + 3) - 0.35) * 2.5, 0, 1) * moss;
      _c.lerp(mossColor, m * 0.85);
    }
    colors[i * 3] = _c.r;
    colors[i * 3 + 1] = _c.g;
    colors[i * 3 + 2] = _c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

// ---- wood ------------------------------------------------------------------------

const WOOD_RINGS = ['#e2c391', '#bf9561', '#dcbb86', '#b0814f'];

/** Concentric end-grain rings on a cut face (centre, rings, bark edge). */
function endGrain(b: GeoBuilder, centre: THREE.Vector3, normal: THREE.Vector3, axisA: THREE.Vector3, axisB: THREE.Vector3, edge: (j: number) => number, sides: number, bark: THREE.Color): void {
  const fractions = [0.3, 0.55, 0.8, 0.93, 1];
  const c0 = b.vertex(centre.x, centre.y, centre.z, normal.x, normal.y, normal.z, 0.5, 0.5, _c.set(WOOD_RINGS[0]!));
  const rings: number[][] = [];
  fractions.forEach((f, ri) => {
    const ring: number[] = [];
    const color = ri === fractions.length - 1 ? bark : _c.set(WOOD_RINGS[(ri + 1) % WOOD_RINGS.length]!);
    for (let j = 0; j < sides; j++) {
      const ang = (j / sides) * Math.PI * 2;
      const r = edge(j) * f;
      const x = centre.x + (axisA.x * Math.cos(ang) + axisB.x * Math.sin(ang)) * r;
      const y = centre.y + (axisA.y * Math.cos(ang) + axisB.y * Math.sin(ang)) * r;
      const z = centre.z + (axisA.z * Math.cos(ang) + axisB.z * Math.sin(ang)) * r;
      ring.push(b.vertex(x, y, z, normal.x, normal.y, normal.z, 0.5, 0.5, color));
    }
    rings.push(ring);
  });
  const flip = normal.dot(_v.crossVectors(axisA, axisB)) < 0;
  for (let j = 0; j < sides; j++) {
    const j1 = (j + 1) % sides;
    if (flip) b.tri(c0, rings[0]![j1]!, rings[0]![j]!);
    else b.tri(c0, rings[0]![j]!, rings[0]![j1]!);
    for (let r = 0; r + 1 < rings.length; r++) {
      const a = rings[r]!;
      const o = rings[r + 1]!;
      if (flip) b.quad(a[j]!, a[j1]!, o[j1]!, o[j]!);
      else b.quad(a[j]!, o[j]!, o[j1]!, a[j1]!);
    }
  }
}

/** A fallen log along local X, resting on the ground, with end grain and a branch stub. */
export function logGeometry(seed: number, length = 2.1, radius = 0.22): THREE.BufferGeometry {
  const rng = mulberry32(seed * 53 + 7);
  const b = new GeoBuilder(true);
  const sides = 10;
  const segs = 5;
  const barkA = new THREE.Color('#6e4a31');
  const barkB = new THREE.Color('#563925');
  const cy = radius * 0.86;
  const radiusAt = (j: number, k: number) => radius * (1 + (noise3(j * 0.8, k * 0.9, seed) - 0.5) * 0.16);
  const sag = (t: number) => -Math.sin(Math.PI * t) * radius * 0.08;
  for (let k = 0; k <= segs; k++) {
    const t = k / segs;
    const x = (t - 0.5) * length;
    for (let j = 0; j < sides; j++) {
      const ang = (j / sides) * Math.PI * 2;
      const r = radiusAt(j, k);
      const col = _c.copy(barkA).lerp(barkB, noise3(j * 1.9, k * 0.6, seed + 2));
      b.vertex(x, cy + sag(t) + Math.cos(ang) * r, Math.sin(ang) * r, 0, Math.cos(ang), Math.sin(ang), j / sides, t, col);
    }
  }
  for (let k = 0; k < segs; k++) {
    for (let j = 0; j < sides; j++) {
      const j1 = (j + 1) % sides;
      b.quad(k * sides + j, k * sides + j1, (k + 1) * sides + j1, (k + 1) * sides + j);
    }
  }
  const ay = new THREE.Vector3(0, 1, 0);
  const az = new THREE.Vector3(0, 0, 1);
  endGrain(b, new THREE.Vector3(length / 2, cy, 0), new THREE.Vector3(1, 0, 0), ay, az, (j) => radiusAt(j, segs), sides, barkB);
  endGrain(b, new THREE.Vector3(-length / 2, cy, 0), new THREE.Vector3(-1, 0, 0), ay, az, (j) => radiusAt(j, 0), sides, barkB);
  const log = b.build();
  // A broken-off branch stub.
  const along = (rng() - 0.5) * length * 0.5;
  const ang = 0.6 + rng() * 0.9;
  const from = new THREE.Vector3(along, cy + Math.cos(ang) * radius * 0.6, Math.sin(ang) * radius * 0.6);
  const to = from.clone().add(new THREE.Vector3(0.12, Math.cos(ang) * 0.32, Math.sin(ang) * 0.32));
  const stub = tube(from, to, radius * 0.32, radius * 0.24, 6, rng);
  const stubColors = new Float32Array(stub.getAttribute('position').count * 3);
  for (let i = 0; i < stubColors.length; i += 3) {
    stubColors[i] = barkA.r;
    stubColors[i + 1] = barkA.g;
    stubColors[i + 2] = barkA.b;
  }
  stub.setAttribute('color', new THREE.BufferAttribute(stubColors, 3));
  const merged = mergeGeometries([log, stub]) ?? log;
  if (merged !== log) log.dispose();
  stub.dispose();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/** A tree stump with flaring roots and a ringed cut top. */
export function stumpGeometry(seed: number, radius = 0.34, height = 0.5): THREE.BufferGeometry {
  const rng = mulberry32(seed * 71 + 9);
  const sides = 14;
  const roots = Array.from({ length: 5 }, (_, i) => (i / 5) * Math.PI * 2 + rng() * 0.8);
  const levels = [-0.1, 0.03, 0.12, 0.26, height * 0.75, height];
  const tilt = (rng() - 0.5) * 0.08;
  const radiusAt = (j: number, y: number) => {
    const ang = (j / sides) * Math.PI * 2;
    let flare = 0;
    for (const r of roots) flare = Math.max(flare, Math.pow(Math.max(0, Math.cos(ang - r)), 6));
    const foot = Math.pow(Math.max(0, 1 - (y + 0.1) / 0.4), 2);
    return radius * (1 + flare * foot * 1.1 + foot * 0.12) * (1 + (noise3(j * 0.9, y * 4, seed) - 0.5) * 0.1);
  };
  const side = new GeoBuilder(true);
  const barkA = new THREE.Color('#6a4630');
  const barkB = new THREE.Color('#523623');
  const topY = (ang: number) => height + Math.cos(ang) * tilt;
  levels.forEach((y0, k) => {
    for (let j = 0; j < sides; j++) {
      const ang = (j / sides) * Math.PI * 2;
      const y = k === levels.length - 1 ? topY(ang) : y0;
      const r = radiusAt(j, y0);
      const col = _c.copy(barkA).lerp(barkB, noise3(j * 1.4, k * 0.8, seed + 5));
      side.vertex(Math.cos(ang) * r, y, Math.sin(ang) * r, Math.cos(ang), 0.2, Math.sin(ang), j / sides, k / (levels.length - 1), col);
    }
  });
  for (let k = 0; k + 1 < levels.length; k++) {
    for (let j = 0; j < sides; j++) {
      const j1 = (j + 1) % sides;
      side.quad(k * sides + j, (k + 1) * sides + j, (k + 1) * sides + j1, k * sides + j1);
    }
  }
  const sideGeo = side.build();
  sideGeo.computeVertexNormals();
  const top = new GeoBuilder(true);
  const topR = (j: number) => radiusAt(j, height);
  endGrain(top, new THREE.Vector3(0, height, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1), topR, sides, barkB);
  const topGeo = top.build();
  // Follow the tilted cut.
  const tp = topGeo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < tp.count; i++) tp.setY(i, height + (tp.getX(i) / Math.max(1e-4, radius)) * tilt);
  const merged = mergeGeometries([sideGeo, topGeo]) ?? sideGeo;
  sideGeo.dispose();
  topGeo.dispose();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

// ---- haystack ----------------------------------------------------------------------

/** A rice-straw stack: a rounded cone of straw bands with a tied top and a pole. */
export function haystackGeometry(seed: number): THREE.BufferGeometry {
  const profile = [[0.001, -0.06], [0.96, -0.06], [1.02, 0.18], [0.99, 0.55], [0.86, 0.98], [0.62, 1.38], [0.36, 1.68], [0.12, 1.86], [0.001, 1.92]];
  const lathe = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r!, y!)), 20);
  lathe.deleteAttribute('normal');
  lathe.deleteAttribute('uv');
  const geo = mergeVertices(lathe, 1e-3);
  lathe.dispose();
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const straw = new THREE.Color('#e6c56c');
  const strawDark = new THREE.Color('#c39a46');
  for (let i = 0; i < pos.count; i++) {
    _v.fromBufferAttribute(pos, i);
    const ang = Math.atan2(_v.z, _v.x);
    const n = noise3(Math.cos(ang) * 2 + seed, _v.y * 2.6, Math.sin(ang) * 2, seed);
    const k = 1 + (n - 0.5) * 0.14 + Math.sin(_v.y * 13 + n * 4) * 0.018;
    if (Math.hypot(_v.x, _v.z) > 0.01) pos.setXYZ(i, _v.x * k, _v.y, _v.z * k);
    const band = Math.max(0, Math.sin(_v.y * 11 + n * 5)) * 0.55 + (1 - n) * 0.3;
    _c.copy(straw).lerp(strawDark, clamp(band, 0, 1));
    colors[i * 3] = _c.r;
    colors[i * 3 + 1] = _c.g;
    colors[i * 3 + 2] = _c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const rng = mulberry32(seed + 3);
  const pole = tube(new THREE.Vector3(0, 1.7, 0), new THREE.Vector3((rng() - 0.5) * 0.1, 2.25, (rng() - 0.5) * 0.1), 0.035, 0.025, 5, rng);
  const poleColors = new Float32Array(pole.getAttribute('position').count * 3);
  const wood = new THREE.Color('#6b4b32');
  for (let i = 0; i < poleColors.length; i += 3) {
    poleColors[i] = wood.r;
    poleColors[i + 1] = wood.g;
    poleColors[i + 2] = wood.b;
  }
  pole.setAttribute('color', new THREE.BufferAttribute(poleColors, 3));
  pole.deleteAttribute('uv');
  const merged = mergeGeometries([geo, pole]) ?? geo;
  geo.dispose();
  pole.dispose();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

// ---- water -----------------------------------------------------------------------------

export interface PondShape {
  /** Half extent across the road (local X) and along it (local Z). */
  rx: number;
  rz: number;
  seed: number;
}

/** Shore distance multiplier at an angle (≈1): an irregular, bay-like outline. */
export function pondShore(shape: PondShape, theta: number): number {
  const p = shape.seed * 1.7;
  return 1 + 0.13 * Math.sin(2 * theta + p) + 0.08 * Math.sin(3 * theta + p * 2.3) + 0.05 * Math.sin(5 * theta + p * 0.7);
}

/** Flat water blob with `aRadial` (0 centre → 1 shore) for the water shader. */
export function pondGeometry(shape: PondShape): THREE.BufferGeometry {
  const segments = 64;
  const rings = 8;
  const pos: number[] = [0, 0, 0];
  const nor: number[] = [0, 1, 0];
  const uv: number[] = [0.5, 0.5];
  const radial: number[] = [0];
  for (let r = 1; r <= rings; r++) {
    const f = r / rings;
    for (let j = 0; j < segments; j++) {
      const th = (j / segments) * Math.PI * 2;
      const k = pondShore(shape, th) * f;
      pos.push(Math.cos(th) * shape.rx * k, 0, Math.sin(th) * shape.rz * k);
      nor.push(0, 1, 0);
      uv.push(0.5 + Math.cos(th) * k * 0.5, 0.5 + Math.sin(th) * k * 0.5);
      radial.push(f);
    }
  }
  const idx: number[] = [];
  for (let j = 0; j < segments; j++) idx.push(0, 1 + ((j + 1) % segments), 1 + j);
  for (let r = 1; r < rings; r++) {
    const a = 1 + (r - 1) * segments;
    const o = 1 + r * segments;
    for (let j = 0; j < segments; j++) {
      const j1 = (j + 1) % segments;
      idx.push(a + j, a + j1, o + j1, a + j, o + j1, o + j);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aRadial', new THREE.Float32BufferAttribute(radial, 1));
  geo.setIndex(idx);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}
