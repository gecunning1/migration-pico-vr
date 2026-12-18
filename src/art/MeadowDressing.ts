import * as THREE from 'three';
import type { ArtConfig, ArtPondConfig } from '../core/Config';
import { DEG, clamp, mulberry32, pick, smoothstep } from '../core/math';
import { createFrame, type PlanetPath } from '../player/PlanetPath';
import { ART_QUALITY, GrassMaterial, ToonMaterial, WaterMaterial } from './ArtShaders';
import {
  flowerPatchGeometry,
  grassTuft,
  logGeometry,
  noise3,
  pondGeometry,
  pondShore,
  rockGeometry,
  stumpGeometry,
  treeCanopyGeometry,
  treeTrunkGeometry,
  type PondShape,
  type RockKind,
  type TuftShape,
} from './ArtGeometry';
import { models } from '../assets/ModelLibrary';
import { cachedGeometry, cachedMaterial, sharedToon } from './ArtModels';

/** Vegetation kit (Quaternius Stylized Nature MegaKit, CC0) every meadow draws its plants, trees and rocks from. */
export const NATURE_KIT = 'models/kits/nature.glb';

/** Default kit models per layer (see tools/asset-pipeline/kits/nature.json). */
const KIT_TREES = ['TreeA', 'TreeB', 'TreeC', 'TreeD', 'TreeE'];
const KIT_BUSHES = ['Bush', 'Bush', 'BushFlowers'];
const KIT_ROCKS = ['RockA', 'RockB', 'RockC'];
const KIT_PEBBLES = ['PebbleR1', 'PebbleR2', 'PebbleR3', 'PebbleR4', 'PebbleR5', 'PebbleS1', 'PebbleS2', 'PebbleS3'];
const KIT_FLOWERS = ['FlowerGroupA', 'FlowerA', 'FlowerGroupA', 'FlowerGroupB', 'FlowerB'];
const KIT_BLOOMS = ['Petal2', 'Petal3', 'Petal5', 'Petal3'];
const KIT_PLANTS = ['Fern', 'PlantA', 'CloverA', 'CloverB', 'LeafCluster', 'LeafClusterBig', 'Mushroom', 'PlantBig'];
const KIT_CLUMPS = ['GrassShort', 'GrassTall', 'WispyShort', 'WispyTall', 'GrassShort'];

export interface KitPart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  /** Painted petals (the instance colour tints only these). */
  petals: boolean;
}

const kitCache = new Map<string, KitPart[]>();

/** A kit model name, optionally qualified by its kit file: `trees:geoTreeRound` (default the nature kit). */
export function kitRef(node: string): { url: string; name: string } {
  const i = node.indexOf(':');
  return i > 0 ? { url: `models/kits/${node.slice(0, i)}.glb`, name: node.slice(i + 1) } : { url: NATURE_KIT, name: node };
}

/** Every kit file a meadow draws from (the nature kit plus the kits of qualified model names). */
export function artKitUrls(art: ArtConfig): string[] {
  const urls = new Set<string>([NATURE_KIT]);
  for (const list of [art.trees?.models, art.bushModels, art.rockModels, art.plantModels, art.flowers?.models]) {
    for (const node of list ?? []) urls.add(kitRef(node).url);
  }
  return [...urls];
}

/** Parts of a kit model with the toon wind materials (empty until the kit has loaded). Rocks and logs keep still. */
export function kitParts(node: string): KitPart[] {
  const hit = kitCache.get(node);
  if (hit) return hit;
  const { url, name } = kitRef(node);
  const parts = models.parts(url, name);
  if (!parts) return [];
  const wind = !/rock|stone|pebble|log|stump/i.test(name);
  const out = parts.map((p) => ({ geometry: p.geometry, material: sharedToon(p.material, wind), petals: /flower/i.test(p.material.name) }));
  kitCache.set(node, out);
  return out;
}

/** A placed prop the dressing must keep clear of (road coordinates, absolute s). */
export interface DressingBlocker {
  s0: number;
  s1: number;
  x0: number;
  x1: number;
  /** Height of the prop's top above the ground. */
  top: number;
  /** Ground footprint of its collider (a trunk, a wall, a post); grass grows right up to it, under crowns and eaves. */
  foot: Rect | null;
  tags: ReadonlySet<string>;
  /** Placement and local bounds, so crops can be planted on a field. */
  s: number;
  x: number;
  h: number;
  /** Yaw in degrees. */
  yaw: number;
  box: THREE.Box3;
}

export interface Rect {
  s0: number;
  s1: number;
  x0: number;
  x1: number;
}

function inside(r: Rect, s: number, x: number, pad: number): boolean {
  return s > r.s0 - pad && s < r.s1 + pad && x > r.x0 - pad && x < r.x1 + pad;
}

export interface DressingContext {
  path: PlanetPath;
  start: number;
  end: number;
  roadHalf(s: number): number;
  blockers: readonly DressingBlocker[];
  /** Baked parts of a registry model asset (logs, stumps), when the node names one. */
  assetParts?(id: string): Array<{ geometry: THREE.BufferGeometry; material: THREE.Material }>;
}

/** Grass and flowers are split into stretches of road so far stretches can be skipped. */
const CHUNK = 20;
/** Grass tips farther than this sink below the little planet's horizon (eye height 1.65 m, radius 86 m). */
const GRASS_VIEW = 26;

const CROPS: Record<string, { tuft: TuftShape; root: string; tip: string; patch: string; spacing: number; rows: number }> = {
  wheat: { tuft: { blades: 7, height: 0.8, width: 0.034, spread: 0.07, lean: 0.12, seed: 31 }, root: '#8a7a30', tip: '#f6dc84', patch: '#d6b452', spacing: 0.27, rows: 0.27 },
  sprout: { tuft: { blades: 6, height: 0.36, width: 0.04, spread: 0.06, lean: 0.32, seed: 37 }, root: '#2d6a2a', tip: '#a8dc62', patch: '#7fb04c', spacing: 0.24, rows: 0.6 },
};

const _frame = createFrame();
const _basis = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _qy = new THREE.Quaternion();
const _back = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _yAxis = new THREE.Vector3(0, 1, 0);
const _tone = new THREE.Color();
const _petal = new THREE.Color();
const WHITE = new THREE.Color(1, 1, 1);

/** Instance transform of something standing at road coordinates (s, x, h), turned by `yaw` radians. */
function placement(path: PlanetPath, s: number, x: number, h: number, yaw: number, sx: number, sy: number, sz: number): THREE.Matrix4 {
  path.localFrame(s, x, h, _frame);
  _basis.makeBasis(_frame.right, _frame.up, _back.copy(_frame.tangent).negate());
  _q.setFromRotationMatrix(_basis).multiply(_qy.setFromAxisAngle(_yAxis, yaw));
  return _m.compose(_frame.pos, _q, _scale.set(sx, sy, sz));
}

/** Instances collected for one geometry + material, turned into an InstancedMesh at the end. */
class Batch {
  private readonly matrices: number[] = [];
  private readonly colors: number[] = [];

  constructor(
    readonly geometry: THREE.BufferGeometry,
    readonly material: THREE.Material,
    readonly castShadow: boolean,
    readonly colored: boolean,
  ) {}

  get size(): number {
    return this.matrices.length / 16;
  }

  add(m: THREE.Matrix4, color?: THREE.Color): void {
    for (let i = 0; i < 16; i++) this.matrices.push(m.elements[i]!);
    if (this.colored) this.colors.push(color?.r ?? 1, color?.g ?? 1, color?.b ?? 1);
  }

  /** `shuffle` randomizes the order so that lowering `count` thins the whole area evenly. */
  build(shuffle?: () => number): THREE.InstancedMesh | null {
    const n = this.size;
    if (n === 0) return null;
    const order = Array.from({ length: n }, (_, i) => i);
    if (shuffle) {
      for (let i = n - 1; i > 0; i--) {
        const j = Math.floor(shuffle() * (i + 1));
        [order[i], order[j]] = [order[j]!, order[i]!];
      }
    }
    const mesh = new THREE.InstancedMesh(this.geometry, this.material, n);
    const mats = mesh.instanceMatrix.array as Float32Array;
    order.forEach((src, dst) => {
      for (let k = 0; k < 16; k++) mats[dst * 16 + k] = this.matrices[src * 16 + k]!;
      if (this.colored) mesh.setColorAt(dst, _c.setRGB(this.colors[src * 3]!, this.colors[src * 3 + 1]!, this.colors[src * 3 + 2]!));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = this.castShadow;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    return mesh;
  }
}

/** A pond in road coordinates: local X across the road, local Z back along it (like every placed prop). */
class PondArea {
  readonly s: number;
  readonly x: number;
  readonly yawDeg: number;
  readonly shape: PondShape;
  readonly cfg: ArtPondConfig;
  private readonly c: number;
  private readonly sn: number;

  constructor(cfg: ArtPondConfig, nodeStart: number) {
    this.cfg = cfg;
    this.s = nodeStart + cfg.s;
    this.x = cfg.x;
    this.yawDeg = cfg.yaw ?? 0;
    this.shape = { rx: cfg.rx, rz: cfg.rz, seed: cfg.seed ?? 3 };
    this.c = Math.cos(this.yawDeg * DEG);
    this.sn = Math.sin(this.yawDeg * DEG);
  }

  /** 0 at the centre, 1 on the shore, > 1 outside. */
  rho(s: number, x: number): number {
    const dx = x - this.x;
    const ds = s - this.s;
    const lx = (dx * this.c + ds * this.sn) / this.shape.rx;
    const lz = (dx * this.sn - ds * this.c) / this.shape.rz;
    return Math.hypot(lx, lz) / pondShore(this.shape, Math.atan2(lz, lx));
  }

  /** Road coordinates of the point at angle `th` and shore fraction `f`. */
  at(th: number, f: number): { s: number; x: number } {
    const k = pondShore(this.shape, th) * f;
    const lx = Math.cos(th) * this.shape.rx * k;
    const lz = Math.sin(th) * this.shape.rz * k;
    return { s: this.s + lx * this.sn - lz * this.c, x: this.x + lx * this.c + lz * this.sn };
  }
}

interface Chunk {
  group: THREE.Group;
  centre: THREE.Vector3;
  batches: Map<string, Batch>;
}

type Clearance = 'grass' | 'flower' | 'low' | 'tall';

/**
 * Procedural meadow around one story node: wind-combed grass and flower
 * patches (in stretches along the road), crops on tagged fields, leafy trees,
 * bushes, rocks, pebbles, logs and stumps, and ponds with shore rocks, reeds
 * and lily pads. It keeps clear of the road, the node's props and its ponds,
 * and is built and released together with the node.
 */
export class MeadowDressing {
  readonly group = new THREE.Group();
  private readonly cfg: ArtConfig;
  private readonly ctx: DressingContext;
  private readonly rng: () => number;
  private readonly sA: number;
  private readonly sB: number;
  private readonly fadeA: number;
  private readonly fadeB: number;
  private readonly width: number;
  private readonly ponds: PondArea[] = [];
  private readonly chunks: Chunk[] = [];
  private readonly batches = new Map<string, Batch>();
  private readonly thinnable: Array<{ mesh: THREE.InstancedMesh; total: number }> = [];
  private readonly meshes: THREE.InstancedMesh[] = [];
  private readonly ownedGeometry: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];

  constructor(cfg: ArtConfig, ctx: DressingContext) {
    this.cfg = cfg;
    this.ctx = ctx;
    this.rng = mulberry32((cfg.seed ?? 1) * 7919 + 17);
    const ext = cfg.extend ?? [6, 6];
    this.fadeA = Math.max(0.5, ext[0] ?? 6);
    this.fadeB = Math.max(0.5, ext[1] ?? 6);
    this.sA = ctx.start - this.fadeA;
    this.sB = ctx.end + this.fadeB;
    this.width = cfg.width ?? 26;
    this.group.name = 'art:meadow';
    for (let s = this.sA; s < this.sB; s += CHUNK) {
      const group = new THREE.Group();
      group.name = 'art:chunk';
      const centre = ctx.path.localToWorld(Math.min(this.sB, s + CHUNK / 2), 0, 0, new THREE.Vector3());
      this.chunks.push({ group, centre, batches: new Map() });
      this.group.add(group);
    }
    for (const p of cfg.ponds ?? []) this.ponds.push(new PondArea(p, ctx.start));

    this.buildPonds();
    this.buildGrass();
    this.buildClumps();
    this.buildFlowers();
    this.buildPlants();
    this.buildCrops();
    this.buildTrees();
    this.buildBushes();
    this.buildRocks();
    this.buildWood();
    this.finish();
    this.setDensity(ART_QUALITY.density);
  }

  // ---- placement helpers ---------------------------------------------------------

  /** 0..1 presence at the ends of the dressed stretch, so neighbouring meadows overlap softly. */
  private presence(s: number): number {
    return smoothstep(this.sA, this.sA + this.fadeA, s) * (1 - smoothstep(this.sB - this.fadeB, this.sB, s));
  }

  private blocked(s: number, x: number, pad: number, kind: Clearance): boolean {
    if (s < this.sA || s > this.sB) return true;
    const road = this.ctx.roadHalf(s);
    // Rocks, bushes and logs keep a step back from the road edge: data charts stand there.
    const roadPad = kind === 'grass' ? -0.22 : kind === 'flower' ? 0.3 : kind === 'low' ? 1.2 : 1.3;
    // The road begins at s = 0; behind its start the meadow closes over. Solid things keep their own size clear too.
    const reach = kind === 'low' || kind === 'tall' ? pad : 0;
    if (s > -0.5 && s < this.ctx.path.length + 0.5 && Math.abs(x) < road + roadPad + reach) return true;
    for (const b of this.ctx.blockers) {
      const crop = hasCrop(b.tags);
      if (kind === 'grass' || kind === 'flower') {
        // Grass grows through flat decals and up to trunks and walls; fields carry crops instead.
        const rect = crop ? b : b.foot ?? (b.top >= 0.25 ? b : null);
        if (rect && inside(rect, s, x, pad)) return true;
      } else if (inside(b, s, x, pad) || (b.foot && inside(b.foot, s, x, pad))) {
        return true;
      }
    }
    for (const p of this.ponds) {
      if (p.rho(s, x) < 1 + pad / Math.min(p.shape.rx, p.shape.rz)) return true;
    }
    // Packed-earth yards: nothing grows or lies there.
    for (const a of this.cfg.bare ?? []) {
      const ls = s - this.ctx.start;
      const inX = (v: number) => v > a.x0 - pad && v < a.x1 + pad;
      if (ls > a.s0 - pad && ls < a.s1 + pad && (inX(x) || (a.mirror && inX(-x)))) return true;
    }
    if (kind === 'tall' || kind === 'low') {
      for (const a of this.cfg.clear ?? []) {
        const s0 = this.ctx.start + a.s0;
        const s1 = this.ctx.start + a.s1;
        const inX = (v: number) => v > a.x0 - pad && v < a.x1 + pad;
        if (s > s0 - pad && s < s1 + pad && (inX(x) || (a.mirror && inX(-x)))) return true;
      }
    }
    return false;
  }

  private chunkBatch(s: number, key: string, make: () => Batch): Batch {
    const i = clamp(Math.floor((s - this.sA) / CHUNK), 0, this.chunks.length - 1);
    const chunk = this.chunks[i]!;
    let batch = chunk.batches.get(key);
    if (!batch) {
      batch = make();
      chunk.batches.set(key, batch);
    }
    return batch;
  }

  private batch(key: string, make: () => Batch): Batch {
    let batch = this.batches.get(key);
    if (!batch) {
      batch = make();
      this.batches.set(key, batch);
    }
    return batch;
  }

  private place(s: number, x: number, h: number, yaw: number, sx: number, sy = sx, sz = sx): THREE.Matrix4 {
    return placement(this.ctx.path, s, x, h, yaw, sx, sy, sz);
  }

  /**
   * One instance of a kit model: a batch per material part. `tone` shades the whole model,
   * `petal` (if given) colours only painted petals. Small plants go into road stretches
   * (`chunked`) so far ones can be skipped, and are thinned with the quality setting.
   */
  private addKit(node: string, s: number, m: THREE.Matrix4, opts: { tone?: THREE.Color; petal?: THREE.Color; shadow?: boolean; chunked?: boolean } = {}): void {
    const parts = kitParts(node);
    parts.forEach((part, i) => {
      const key = `kit|${node}|${i}`;
      const make = () => new Batch(part.geometry, part.material, opts.shadow ?? true, true);
      const batch = opts.chunked ? this.chunkBatch(s, key, make) : this.batch(key, make);
      batch.add(m, part.petals && opts.petal ? opts.petal : opts.tone ?? WHITE);
    });
  }

  private rockTone(): THREE.Color {
    const r = this.rng;
    const v = 0.9 + r() * 0.14;
    return _c.setRGB(v * (0.98 + r() * 0.04), v, v * (1 + r() * 0.04));
  }

  // ---- layers ----------------------------------------------------------------------

  private buildGrass(): void {
    const g = this.cfg.grass ?? {};
    const mat = new GrassMaterial({ root: g.root ?? '#2e6b2c', tip: g.tip ?? '#b5df68', patch: g.patch ?? '#7f9a74' });
    this.ownedMaterials.push(mat);
    const tall = g.height ?? 1;
    const geoA = cachedGeometry(`tuftA|${tall}`, () => grassTuft({ blades: 8, height: 0.34 * tall, width: 0.09, spread: 0.18, lean: 0.46, seed: 11 }));
    const geoB = cachedGeometry(`tuftB|${tall}`, () => grassTuft({ blades: 6, height: 0.56 * tall, width: 0.095, spread: 0.14, lean: 0.36, seed: 23 }));
    const density = clamp(g.density ?? 1, 0.2, 2);
    const row = 0.5 / Math.sqrt(density);
    const rng = this.rng;
    const seed = this.cfg.seed ?? 1;
    for (let s = this.sA; s < this.sB; s += row) {
      const road = this.ctx.roadHalf(s);
      for (const side of [-1, 1]) {
        let ax = s < -0.5 ? 0 : road - 0.22;
        while (ax < this.width) {
          const step = (ax < 9 ? 0.5 : ax < 17 ? 0.72 : 1.05) / Math.sqrt(density);
          const keep = row / step;
          ax += step;
          if (rng() > keep) continue;
          const ss = s + (rng() - 0.5) * row * 0.9;
          const x = side * (ax - step * (0.05 + rng() * 0.9));
          const n = noise3(ss * 0.13, x * 0.13, seed, seed);
          if (rng() > this.presence(ss) * (0.72 + 0.5 * n)) continue;
          if (this.blocked(ss, x, 0.12, 'grass')) continue;
          const far = smoothstep(7, 20, Math.abs(x));
          const tallTuft = rng() < 0.18 + 0.35 * smoothstep(0.55, 0.8, n) + 0.2 * far;
          const sc = (0.82 + rng() * 0.4) * (1 + 0.4 * far);
          const m = this.place(ss, x, -0.02, rng() * Math.PI * 2, sc, sc * (0.85 + rng() * 0.3), sc);
          const key = tallTuft ? 'grassB' : 'grassA';
          this.chunkBatch(ss, key, () => new Batch(tallTuft ? geoB : geoA, mat, false, false)).add(m);
        }
      }
    }
  }

  /** Flowers in drifts beside the road (the kit's lilies and foxgloves), with open blooms low in the grass. */
  private buildFlowers(): void {
    const f = this.cfg.flowers ?? {};
    const tints = f.colors ?? [];
    const kinds = f.models ?? KIT_FLOWERS;
    const blooms = f.blooms ?? KIT_BLOOMS;
    const rng = this.rng;
    const n = Math.round((this.sB - this.sA) * 2 * 0.42 * (f.density ?? 1));
    for (let i = 0; i < n; i++) {
      // Drifts: a seed point and a few flowers around it.
      const s = this.sA + rng() * (this.sB - this.sA);
      const side = rng() < 0.5 ? -1 : 1;
      const x = side * (this.ctx.roadHalf(s) + 0.45 + Math.pow(rng(), 1.6) * 13);
      if (rng() > this.presence(s)) continue;
      const kind = pick(rng, kinds) as string;
      const k = 1 + Math.floor(rng() * 3);
      for (let j = 0; j < k; j++) {
        const s2 = s + (rng() - 0.5) * 1.2;
        const x2 = x + (rng() - 0.5) * 1.2;
        if (this.blocked(s2, x2, 0.35, 'flower')) continue;
        const sc = 0.75 + rng() * 0.5;
        if (tints.length) _petal.set(pick(rng, tints));
        const tone = 0.9 + rng() * 0.15;
        this.addKit(kind, s2, this.place(s2, x2, -0.02, rng() * Math.PI * 2, sc), { tone: _tone.setRGB(tone, tone, tone), petal: tints.length ? _petal : undefined, shadow: false, chunked: true });
      }
      // Open blooms nestle in the grass around the drift.
      const b = Math.floor(rng() * 4);
      for (let j = 0; j < b; j++) {
        const s2 = s + (rng() - 0.5) * 2.2;
        const x2 = x + (rng() - 0.5) * 2.2;
        if (this.blocked(s2, x2, 0.2, 'flower')) continue;
        const sc = 0.55 + rng() * 0.5;
        this.addKit(pick(rng, blooms), s2, this.place(s2, x2, 0.1 + rng() * 0.12, rng() * Math.PI * 2, sc), { tone: WHITE, shadow: false, chunked: true });
      }
    }
  }

  /** Ferns, clover, ground leaves and mushrooms where the meadow meets props, trees and rocks. */
  private buildPlants(): void {
    const count = Math.round(this.cfg.plants ?? (this.sB - this.sA) * 0.9);
    const kinds = this.cfg.plantModels ?? KIT_PLANTS;
    const rng = this.rng;
    let placed = 0;
    for (let attempt = 0; attempt < count * 30 && placed < count; attempt++) {
      const s = this.sA + rng() * (this.sB - this.sA);
      const side = rng() < 0.5 ? -1 : 1;
      const x = side * (this.ctx.roadHalf(s) + 0.9 + Math.pow(rng(), 1.3) * 15);
      if (rng() > this.presence(s)) continue;
      if (this.blocked(s, x, 0.4, 'flower')) continue;
      const kind = pick(rng, kinds) as string;
      const sc = (kind === 'Fern' ? 0.6 : 0.75) + rng() * 0.5;
      const tone = 0.85 + rng() * 0.2;
      this.addKit(kind, s, this.place(s, x, -0.02, rng() * Math.PI * 2, sc), { tone: _tone.setRGB(tone, tone, tone * 0.95), shadow: kind === 'PlantBig', chunked: true });
      placed++;
    }
  }

  /** Painted grass clumps from the kit, gathered along the road edges and around props, over the shader grass. */
  private buildClumps(): void {
    const g = this.cfg.grass ?? {};
    const density = clamp(g.clumps ?? 1, 0, 3);
    if (density <= 0) return;
    const rng = this.rng;
    const n = Math.round((this.sB - this.sA) * 6 * density);
    for (let i = 0; i < n; i++) {
      const s = this.sA + rng() * (this.sB - this.sA);
      const side = rng() < 0.5 ? -1 : 1;
      // Thickest right at the road edge, thinning out into the meadow.
      const x = side * (this.ctx.roadHalf(s) - 0.15 + Math.pow(rng(), 2.2) * 16);
      if (rng() > this.presence(s)) continue;
      if (this.blocked(s, x, 0.15, 'grass')) continue;
      const sc = 0.8 + rng() * 0.55;
      const tone = 0.88 + rng() * 0.2;
      this.addKit(pick(rng, KIT_CLUMPS), s, this.place(s, x, -0.03, rng() * Math.PI * 2, sc, sc * (0.85 + rng() * 0.35), sc), { tone: _tone.setRGB(tone, tone, tone * 0.92), shadow: false, chunked: true });
    }
  }

  /** Fields tagged `crop:wheat` / `crop:sprout` are planted edge to edge (sprouts in rows). */
  private buildCrops(): void {
    const rng = this.rng;
    for (const b of this.ctx.blockers) {
      const type = cropOf(b.tags);
      if (!type) continue;
      const spec = CROPS[type] ?? CROPS.wheat!;
      const mat = cachedMaterial(`crop|${type}`, () => new GrassMaterial({ root: spec.root, tip: spec.tip, patch: spec.patch }));
      const geo = cachedGeometry(`crop|${type}`, () => grassTuft(spec.tuft));
      const batch = this.batch(`crop|${type}`, () => new Batch(geo, mat, false, false));
      const yaw = b.yaw * DEG;
      const c = Math.cos(yaw);
      const sn = Math.sin(yaw);
      const top = b.h + Math.max(0, b.box.max.y) - 0.03;
      for (let lz = b.box.min.z + 0.25; lz < b.box.max.z - 0.15; lz += spec.rows) {
        for (let lx = b.box.min.x + 0.2; lx < b.box.max.x - 0.15; lx += spec.spacing) {
          const jx = lx + (rng() - 0.5) * spec.spacing * 0.6;
          const jz = lz + (rng() - 0.5) * Math.min(spec.rows, spec.spacing) * 0.5;
          const s = b.s + jx * sn - jz * c;
          const x = b.x + jx * c + jz * sn;
          const sc = 0.85 + rng() * 0.3;
          batch.add(this.place(s, x, top, rng() * Math.PI * 2, sc, sc * (0.9 + rng() * 0.2), sc));
        }
      }
    }
  }

  private buildTrees(): void {
    const t = this.cfg.trees ?? {};
    const count = Math.round(t.count ?? 14);
    const kinds = t.models ?? KIT_TREES;
    const rng = this.rng;
    const near = t.near ?? 7;
    const tint = t.tint ? new THREE.Color(t.tint) : null;
    const taken: Array<{ s: number; x: number; r: number }> = [];
    let attempts = 0;
    while (taken.length < count && attempts < count * 60) {
      attempts++;
      const s = this.sA + rng() * (this.sB - this.sA);
      const side = rng() < 0.5 ? -1 : 1;
      const x = side * (near + Math.pow(rng(), 1.25) * (this.width + 4 - near));
      const scale = 0.8 + rng() * 0.45;
      const r = 1.8 * scale;
      if (rng() > this.presence(s)) continue;
      // Crowns spread well past their trunks: keep them off roofs and gates.
      if (this.blocked(s, x, r * 1.1, 'tall')) continue;
      if (taken.some((p) => Math.hypot(p.s - s, p.x - x) < (p.r + r) * 0.6)) continue;
      const tone = 0.86 + rng() * 0.2;
      _tone.setRGB(tone * (0.96 + rng() * 0.08), tone, tone * (0.9 + rng() * 0.1));
      if (tint) _tone.lerp(tint, 0.45);
      this.addKit(pick(rng, kinds), s, this.place(s, x, -0.05, rng() * Math.PI * 2, scale, scale * (0.9 + rng() * 0.2), scale), { tone: _tone });
      taken.push({ s, x, r });
    }
  }

  private buildBushes(): void {
    const count = Math.round(this.cfg.bushes ?? 12);
    const kinds = this.cfg.bushModels ?? KIT_BUSHES;
    const rng = this.rng;
    let placed = 0;
    for (let attempt = 0; attempt < count * 40 && placed < count; attempt++) {
      const s = this.sA + rng() * (this.sB - this.sA);
      const side = rng() < 0.5 ? -1 : 1;
      const x = side * (this.ctx.roadHalf(s) + 1.5 + Math.pow(rng(), 1.4) * 12);
      const sc = 0.8 + rng() * 0.7;
      if (rng() > this.presence(s)) continue;
      if (this.blocked(s, x, 0.9 * sc, 'low')) continue;
      const tone = 0.86 + rng() * 0.18;
      this.addKit(pick(rng, kinds), s, this.place(s, x, -0.05, rng() * Math.PI * 2, sc, sc * (0.8 + rng() * 0.3), sc), { tone: _tone.setRGB(tone * 0.95, tone, tone * 0.92) });
      placed++;
    }
  }

  private buildRocks(): void {
    const rng = this.rng;
    const count = Math.round(this.cfg.rocks ?? 12);
    const kinds = this.cfg.rockModels ?? KIT_ROCKS;
    let placed = 0;
    const anchors: Array<{ s: number; x: number }> = [];
    for (let attempt = 0; attempt < count * 40 && placed < count; attempt++) {
      const s = this.sA + rng() * (this.sB - this.sA);
      const side = rng() < 0.5 ? -1 : 1;
      const x = side * (this.ctx.roadHalf(s) + 1.4 + Math.pow(rng(), 1.3) * 16);
      const sc = 0.45 + rng() * 0.75;
      if (rng() > this.presence(s)) continue;
      if (this.blocked(s, x, 0.95 * sc + 0.3, 'low')) continue;
      this.addKit(pick(rng, kinds), s, this.place(s, x, -0.08 * sc, rng() * Math.PI * 2, sc, sc * (0.8 + rng() * 0.35), sc), { tone: this.rockTone() });
      anchors.push({ s, x });
      placed++;
      // Rocks like company: a smaller one or two lean against the first.
      if (rng() < 0.45) {
        const k = 1 + Math.floor(rng() * 2);
        for (let j = 0; j < k; j++) {
          const a = rng() * Math.PI * 2;
          const d = sc * (1.0 + rng() * 0.6);
          const s2 = s + Math.cos(a) * d;
          const x2 = x + Math.sin(a) * d;
          if (this.blocked(s2, x2, 0.2, 'low')) continue;
          const sc2 = sc * (0.3 + rng() * 0.3);
          this.addKit(pick(rng, kinds), s2, this.place(s2, x2, -0.05, rng() * Math.PI * 2, sc2), { tone: this.rockTone() });
        }
      }
    }
    // Pebbles: little groups along the road edges and around the rocks.
    const pebbles = Math.round(this.cfg.pebbles ?? 24);
    for (let i = 0; i < pebbles; i++) {
      let s: number;
      let x: number;
      const anchor = anchors.length > 0 && rng() < 0.4 ? pick(rng, anchors) : null;
      if (anchor) {
        s = anchor.s + (rng() - 0.5) * 2.4;
        x = anchor.x + (rng() - 0.5) * 2.4;
      } else {
        s = this.sA + rng() * (this.sB - this.sA);
        x = (rng() < 0.5 ? -1 : 1) * (this.ctx.roadHalf(s) + 0.2 + rng() * 2.5);
      }
      if (rng() > this.presence(s)) continue;
      const n = 2 + Math.floor(rng() * 4);
      for (let j = 0; j < n; j++) {
        const s2 = s + (rng() - 0.5) * 0.8;
        const x2 = x + (rng() - 0.5) * 0.8;
        if (this.blocked(s2, x2, 0.05, 'flower')) continue;
        const sc = 0.5 + rng() * 0.8;
        this.addKit(pick(rng, KIT_PEBBLES), s2, this.place(s2, x2, -0.01, rng() * Math.PI * 2, sc, sc * (0.7 + rng() * 0.5), sc), { tone: this.rockTone(), shadow: false, chunked: true });
      }
    }
  }

  /** Fallen logs and stumps (model assets named by the node, e.g. "logMossy"; none when not given). */
  private buildWood(): void {
    const rng = this.rng;
    const logs = Math.round(this.cfg.logs ?? 0);
    const stumps = Math.round(this.cfg.stumps ?? 0);
    const scatter = (total: number, pad: number, add: (s: number, x: number) => void) => {
      let placed = 0;
      for (let attempt = 0; attempt < total * 40 && placed < total; attempt++) {
        const s = this.sA + rng() * (this.sB - this.sA);
        const x = (rng() < 0.5 ? -1 : 1) * (this.ctx.roadHalf(s) + 1.6 + Math.pow(rng(), 1.4) * 11);
        if (rng() > this.presence(s) || this.blocked(s, x, pad, 'low')) continue;
        add(s, x);
        placed++;
      }
    };
    const logParts = this.cfg.logModel && this.ctx.assetParts ? this.ctx.assetParts(this.cfg.logModel) : [];
    const stumpParts = this.cfg.stumpModel && this.ctx.assetParts ? this.ctx.assetParts(this.cfg.stumpModel) : [];
    const addParts = (key: string, parts: Array<{ geometry: THREE.BufferGeometry; material: THREE.Material }>, m: THREE.Matrix4) => {
      parts.forEach((p, i) => this.batch(`${key}|${i}`, () => new Batch(p.geometry, p.material, true, false)).add(m));
    };
    if (logParts.length) {
      scatter(logs, 1.4, (s, x) => {
        const sc = 0.8 + rng() * 0.4;
        addParts('log', logParts, this.place(s, x, -0.04, rng() * Math.PI * 2, sc));
      });
    }
    if (stumpParts.length) {
      scatter(stumps, 0.6, (s, x) => {
        const sc = 0.8 + rng() * 0.45;
        addParts('stump', stumpParts, this.place(s, x, -0.03, rng() * Math.PI * 2, sc, sc * (0.8 + rng() * 0.4), sc));
      });
    }
  }

  private buildPonds(): void {
    const rng = this.rng;
    const waterOf = (pond: ArtPondConfig) => {
      const deep = pond.deep ?? '#1d5a92';
      const shallow = pond.shallow ?? '#4aa9cc';
      const reflect = pond.reflect ?? 0.85;
      return cachedMaterial(`water|${deep}|${shallow}|${reflect}`, () => new WaterMaterial({ color: deep }, { shallow, foam: '#eef9ff', reflect, ripple: 1 }));
    };
    const reedMat = cachedMaterial('reeds', () => new GrassMaterial({ root: '#3b6a2c', tip: '#cfd982', patch: '#8fa860' }));
    const reedGeo = cachedGeometry('reeds', () => grassTuft({ blades: 9, height: 1.15, width: 0.036, spread: 0.2, lean: 0.14, rows: 3, seed: 51 }));
    const lilyMat = cachedMaterial('lily', () => new ToonMaterial({ color: '#5f9c3e', side: THREE.DoubleSide }));
    const lilyGeo = cachedGeometry('lily', () => new THREE.CircleGeometry(0.26, 14, 0.5, Math.PI * 2 - 0.55).rotateX(-Math.PI / 2));
    for (const pond of this.ponds) {
      const geo = pondGeometry(pond.shape);
      this.ownedGeometry.push(geo);
      const mesh = new THREE.Mesh(geo, waterOf(pond.cfg));
      this.ctx.path.localToWorld(pond.s, pond.x, 0.05, mesh.position);
      this.ctx.path.quaternionAt(pond.s, pond.x, pond.yawDeg, mesh.quaternion);
      mesh.receiveShadow = true;
      mesh.name = 'art:pond';
      this.group.add(mesh);

      const awayFromRoad = (p: { x: number }) => Math.abs(p.x) > Math.abs(pond.x) - Math.min(pond.shape.rx, pond.shape.rz) * 0.3;
      const rocks = pond.cfg.rocks ?? 10;
      for (let k = 0; k < rocks; k++) {
        const th = (k / rocks) * Math.PI * 2 + (rng() - 0.5) * 0.5;
        const p = pond.at(th, 1 + rng() * 0.07);
        if (Math.abs(p.x) < this.ctx.roadHalf(p.s) + 0.6) continue;
        const sc = 0.3 + rng() * 0.4;
        this.addKit(pick(rng, this.cfg.rockModels ?? KIT_ROCKS), p.s, this.place(p.s, p.x, -0.12, rng() * Math.PI * 2, sc, sc * (0.6 + rng() * 0.4), sc), { tone: this.rockTone() });
      }
      const reedBatch = this.batch('reeds', () => new Batch(reedGeo, reedMat, false, false));
      const reeds = pond.cfg.reeds ?? 7;
      for (let k = 0, tries = 0; k < reeds && tries < reeds * 12; tries++) {
        const p = pond.at(rng() * Math.PI * 2, 0.9 + rng() * 0.16);
        if (!awayFromRoad(p) || Math.abs(p.x) < this.ctx.roadHalf(p.s) + 1) continue;
        const sc = 0.75 + rng() * 0.5;
        reedBatch.add(this.place(p.s, p.x, -0.03, rng() * Math.PI * 2, sc, sc * (0.85 + rng() * 0.3), sc));
        k++;
      }
      const lilyBatch = this.batch('lily', () => new Batch(lilyGeo, lilyMat, false, true));
      const lilies = pond.cfg.lilies ?? 6;
      for (let k = 0; k < lilies; k++) {
        const p = pond.at(rng() * Math.PI * 2, 0.35 + rng() * 0.45);
        const sc = 0.7 + rng() * 0.6;
        const tone = 0.88 + rng() * 0.2;
        lilyBatch.add(this.place(p.s, p.x, 0.065, rng() * Math.PI * 2, sc), _c.setRGB(tone, tone, tone * 0.9));
      }
    }
  }

  private finish(): void {
    const shuffle = mulberry32((this.cfg.seed ?? 1) + 999);
    for (const chunk of this.chunks) {
      for (const batch of chunk.batches.values()) {
        const mesh = batch.build(shuffle);
        if (!mesh) continue;
        chunk.group.add(mesh);
        this.meshes.push(mesh);
        this.thinnable.push({ mesh, total: batch.size });
      }
    }
    for (const [key, batch] of this.batches) {
      const mesh = batch.build(key.startsWith('crop') || key === 'reeds' ? shuffle : undefined);
      if (!mesh) continue;
      mesh.name = `art:${key}`;
      this.group.add(mesh);
      this.meshes.push(mesh);
      if (key.startsWith('crop') || key === 'reeds') this.thinnable.push({ mesh, total: batch.size });
    }
  }

  // ---- runtime -----------------------------------------------------------------------

  /**
   * Stretches of grass beyond the horizon are not drawn. From high up (the
   * opening flight down to the planet) everything stays visible, so nothing pops in.
   */
  update(camera: THREE.Vector3): void {
    const altitude = camera.length() - this.ctx.path.radius;
    // (A camera still at the planet centre has not been placed yet.)
    const view = Math.abs(altitude) > 4 ? Infinity : GRASS_VIEW + CHUNK * 0.5;
    for (const chunk of this.chunks) chunk.group.visible = chunk.centre.distanceTo(camera) < view;
  }

  /** 0..1 share of grass, flowers and crops drawn (quality setting). */
  setDensity(k: number): void {
    const d = clamp(k, 0.2, 1);
    for (const { mesh, total } of this.thinnable) mesh.count = Math.max(1, Math.round(total * d));
  }

  /** Instances drawn (performance panel). */
  get instanceCount(): number {
    let n = 0;
    for (const m of this.meshes) n += m.count;
    return n;
  }

  dispose(): void {
    for (const mesh of this.meshes) mesh.dispose();
    for (const geo of this.ownedGeometry) geo.dispose();
    for (const mat of this.ownedMaterials) mat.dispose();
    this.meshes.length = 0;
    this.thinnable.length = 0;
    this.group.removeFromParent();
    this.group.clear();
  }
}

function cropOf(tags: ReadonlySet<string>): string | null {
  for (const t of tags) if (t.startsWith('crop:')) return t.slice(5);
  return null;
}

function hasCrop(tags: ReadonlySet<string>): boolean {
  return cropOf(tags) !== null;
}
