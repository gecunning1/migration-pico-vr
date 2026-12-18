import * as THREE from 'three';
import { ToonMaterial } from '../art/ArtShaders';
import type { AssetRegistry } from '../assets/AssetRegistry';
import { clamp, easeInOutCubic, smoothstep } from '../core/math';
import { assetHeight } from '../effects/InfiniteRepeat';
import { InstancedSet } from '../effects/InstancedSet';
import type { PlanetPath } from '../player/PlanetPath';

/**
 * The planet's own growth (V13, src/data/development.json from tools/map/development.ts): what forty years build on
 * the land between the turns of the road. Each piece rises out of the ground when the journey reaches its year and
 * stays (or is taken down in its `until` year, a farmhouse giving way to a tower): the era silhouettes of every memory
 * on the hills, the towers and cranes of the boom, villas, wind turbines. The high-speed viaduct belongs to the rail
 * network's interlude alone (V13.4): one line along the middle of the land between the turns of the road that passes
 * the interlude twice — beside its road on the right as its bridge, come from beyond the towers by D10's station, and
 * on its left once it has gone round the planet — built outward from beside the player as the interlude begins,
 * carrying its trains once it is whole (three cars each, a head car at either end, coming up out of the land at one
 * end of it and going down into it at the other) and sunk back into the land as the journey leaves the interlude.
 * It is the planet's, not a memory's: seen across the hills from every later memory, from space in the menu (as far
 * as the saved journey has come) and at the end, and all at once when the world turns inside out.
 */
export interface DevelopmentItem {
  id: string;
  asset: string;
  /**
   * Place (σ, x) of a piece on the land between the turns, along the spiral as it runs without its branch roads
   * (PlanetPath.sigmaOf; the planet passed in is that spiral); or `dir` for one on the poles.
   */
  s: number;
  x: number;
  yaw: number;
  scale: number;
  year: number;
  until?: number;
  dir?: number[];
}

export interface DevelopmentData {
  /**
   * Built over `years` outward from its `origins` (places along it), `height` m up, its trains running from `trains`;
   * sunk in `until`. Its `points` are [s, x, pier]: the road south of it and how far north of that road it runs.
   */
  viaduct: { years: number[]; origins: number[]; height: number; trains: number; until: number; points: number[][] };
  items: DevelopmentItem[];
}

interface Piece {
  item: DevelopmentItem;
  set: InstancedSet;
  index: number;
  base: THREE.Vector3;
  up: THREE.Vector3;
  quat: THREE.Quaternion;
  height: number;
  /** 0 below the ground .. 1 standing; eased toward its target. */
  k: number;
}

const RISE_SECONDS = 2.6;
const TRAIN_SPEED = 36;
/** Centre to centre of two coupled cars (25 m cars, a hand's breadth between them). */
const CAR_PITCH = 25.4;
/** Metres the trains' line goes on past each end of the viaduct, down into the land (a train comes out of it there). */
const UNDER = 70;
/** How deep under the planet's surface the line is at the end of that. */
const UNDER_DEPTH = 14;
/** Trains each way, each coming out of the land this many seconds after the one before once the line is whole. */
const TRAINS_EACH_WAY = 3;
const TRAIN_GAP = 5;

/** A train on the viaduct: a head car, a middle car and a head car the other way round, each set on the line itself. */
interface Train {
  cars: THREE.Object3D[];
  /** Runs from the line's far end back to its start. */
  back: boolean;
  /** Seconds after the line is whole that it comes out of the land. */
  delay: number;
}
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _x = new THREE.Vector3();
const _z = new THREE.Vector3();

export class Development {
  readonly group = new THREE.Group();
  private readonly pieces: Piece[] = [];
  private readonly sets = new Map<string, InstancedSet>();
  private readonly visibleCounts = new Map<InstancedSet, number>();
  private viaduct: THREE.Mesh<THREE.BufferGeometry, ToonMaterial> | null = null;
  /** Index ranges of the viaduct's segments, ordered outward from where it began (built as the years go on). */
  private viaductOrder: number[] = [];
  private viaductBuilt = -1;
  /** 1 standing .. 0 sunk into the land (taken down): eased as the pieces are. */
  private viaductK = -1;
  /** The viaduct's line on its deck, every metre of road: positions, up there, and the length along it to each. */
  private line: THREE.Vector3[] = [];
  private lineUp: THREE.Vector3[] = [];
  private lineDist: number[] = [];
  private readonly trains: Train[] = [];
  /** The trains, sunk with the viaduct (scaled about the planet's centre as its mesh is). */
  private readonly trainGroup = new THREE.Group();
  private trainTime = 0;
  private built = false;
  private preparing: Promise<void> | null = null;

  constructor(
    private readonly registry: AssetRegistry,
    private readonly path: PlanetPath,
    private readonly land: (dir: THREE.Vector3) => number,
    private readonly data: DevelopmentData,
  ) {
    this.group.name = 'development';
  }

  private assets(): string[] {
    return [...new Set([...this.data.items.map((i) => i.asset), 'geoHsrTrain', 'geoHsrMidCar'])];
  }

  /** Load the models (the far kit, the train's cars): after the game is playable. */
  prepare(): Promise<void> {
    this.preparing ??= this.registry.preloadAll(this.assets()).then(() => this.build());
    return this.preparing;
  }

  private build(): void {
    if (this.built) return;
    this.built = true;
    const R = this.path.radius;
    const byAsset = new Map<string, DevelopmentItem[]>();
    for (const item of this.data.items) {
      const list = byAsset.get(item.asset) ?? [];
      list.push(item);
      byAsset.set(item.asset, list);
    }
    for (const [asset, items] of byAsset) {
      // far scenery: no shadows (as the memories' own far silhouettes)
      items.sort((a, b) => a.year - b.year);
      const set = new InstancedSet(this.registry, asset, items.length, this.group, false);
      set.setVisibleCount(0);
      this.sets.set(asset, set);
      const height = assetHeight(this.registry, asset);
      items.forEach((item, index) => {
        const up = new THREE.Vector3();
        const quat = new THREE.Quaternion();
        if (item.dir) {
          up.set(item.dir[0] ?? 0, item.dir[1] ?? 1, item.dir[2] ?? 0).normalize();
          // standing on the planet: up out of it, turned by its yaw about that
          _x.set(0, 1, 0).cross(up);
          if (_x.lengthSq() < 1e-6) _x.set(1, 0, 0);
          _x.normalize();
          _z.crossVectors(_x, up).normalize();
          _m.makeBasis(_x, up, _z);
          quat.setFromRotationMatrix(_m).multiply(_q.setFromAxisAngle(_a.set(0, 1, 0), (item.yaw * Math.PI) / 180));
        } else {
          this.path.localToWorld(item.s, item.x, 0, up).normalize();
          this.path.quaternionAt(item.s, item.x, item.yaw, quat);
        }
        // on the land there, sunk a little so no edge floats on a slope (as the memories' far silhouettes)
        const base = up.clone().multiplyScalar(R + Math.max(0, this.land(up) - 0.35));
        this.pieces.push({ item, set, index, base, up, quat, height: height * item.scale, k: -1 });
      });
    }
    this.buildViaduct();
    // the trains: three each way, three cars each with a head car at either end
    this.trainGroup.name = 'viaductTrains';
    this.trainGroup.visible = false;
    for (let t = 0; t < 2 * TRAINS_EACH_WAY; t++) {
      const cars = ['geoHsrTrain', 'geoHsrMidCar', 'geoHsrTrain'].map((id) => this.registry.create(id, { castShadow: false }));
      this.trainGroup.add(...cars);
      this.trains.push({ cars, back: t % 2 === 1, delay: Math.floor(t / 2) * TRAIN_GAP });
    }
    this.group.add(this.trainGroup);
  }

  /**
   * The viaduct as one mesh: a box deck with parapets and a darker track bed, 18 m up, its ends ramping down into
   * the ground, and square piers from the land to the deck. Its triangles are ordered by their distance (along the
   * line) from where it began, so drawing the first part of them builds it outward.
   */
  private buildViaduct(): void {
    const v = this.data.viaduct;
    const pts = v.points;
    if (pts.length < 2) return;
    const R = this.path.radius;
    // the line every metre, its ends ramping down over 60 m (x smooth through its points: where it swings in beside a
    // road and out again the trains run round curves, not a row of kinks)
    const first = pts[0]![0]!;
    const last = pts[pts.length - 1]![0]!;
    const px = (i: number): number => pts[clamp(i, 0, pts.length - 1)]![1]!;
    const xAt = (s: number): number => {
      const u = (s - first) / 6;
      const i = clamp(Math.floor(u), 0, pts.length - 2);
      const f = clamp(u - i, 0, 1);
      const p0 = px(i - 1);
      const p1 = px(i);
      const p2 = px(i + 1);
      const p3 = px(i + 2);
      return 0.5 * (2 * p1 + (p2 - p0) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f + (3 * p1 - p0 - 3 * p2 + p3) * f * f * f);
    };
    const n = Math.floor(last - first);
    const heightAt = (s: number): number => v.height * smoothstep(0, 60, Math.min(s - first, last - s));
    // the line every metre: positions on the deck and up there (and kept for the trains, with the length along it)
    const line: THREE.Vector3[] = [];
    const lineUp: THREE.Vector3[] = [];
    for (let k = 0; k <= n; k++) {
      const s = first + k;
      const up = this.path.localToWorld(s, xAt(s), 0, new THREE.Vector3()).normalize();
      lineUp.push(up);
      line.push(up.clone().multiplyScalar(R + heightAt(s)));
    }
    this.line = line;
    this.lineUp = lineUp;
    this.lineDist = [0];
    for (let k = 1; k < line.length; k++) this.lineDist.push(this.lineDist[k - 1]! + line[k]!.distanceTo(line[k - 1]!));
    const positions: number[] = [];
    const colors: number[] = [];
    const segIndex: number[][] = [];
    const deck = new THREE.Color('#dedad1');
    const side = new THREE.Color('#c9c4b8');
    const under = new THREE.Color('#a9a499');
    const bed = new THREE.Color('#8e8a80');
    const rail = new THREE.Color('#5f5f5c');
    const pierCol = new THREE.Color('#d2cec4');
    const pushQuad = (list: number[], a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, col: THREE.Color): void => {
      const base = positions.length / 3;
      for (const p of [a, b, c, d]) {
        positions.push(p.x, p.y, p.z);
        colors.push(col.r, col.g, col.b);
      }
      list.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };
    const right = (i: number, out: THREE.Vector3): THREE.Vector3 => {
      const i0 = Math.max(0, i - 1);
      const i1 = Math.min(line.length - 1, i + 1);
      _a.subVectors(line[i1]!, line[i0]!);
      return out.crossVectors(_a, lineUp[i]!).normalize();
    };
    // the cross-section (offsets right and up from the line), clockwise: top, right side, bottom, left side
    const W = 3.4;
    const D = 1.8;
    const ring = (i: number): THREE.Vector3[] => {
      const r = right(i, new THREE.Vector3());
      const up = lineUp[i]!;
      const c = line[i]!;
      return [
        c.clone().addScaledVector(r, -W).addScaledVector(up, 0), c.clone().addScaledVector(r, W).addScaledVector(up, 0),
        c.clone().addScaledVector(r, W).addScaledVector(up, -D), c.clone().addScaledVector(r, -W).addScaledVector(up, -D),
        // parapets
        c.clone().addScaledVector(r, -W).addScaledVector(up, 1.0), c.clone().addScaledVector(r, -W + 0.3).addScaledVector(up, 1.0),
        c.clone().addScaledVector(r, W - 0.3).addScaledVector(up, 1.0), c.clone().addScaledVector(r, W).addScaledVector(up, 1.0),
        // the track bed and rails
        c.clone().addScaledVector(r, -2.6).addScaledVector(up, 0.12), c.clone().addScaledVector(r, 2.6).addScaledVector(up, 0.12),
      ];
    };
    const STEP = 3;
    let prev = ring(0);
    for (let i = STEP; i < line.length; i += STEP) {
      const cur = ring(i);
      const list: number[] = [];
      pushQuad(list, prev[0]!, prev[1]!, cur[1]!, cur[0]!, deck);
      pushQuad(list, prev[8]!, prev[9]!, cur[9]!, cur[8]!, bed);
      pushQuad(list, prev[1]!, prev[2]!, cur[2]!, cur[1]!, side);
      pushQuad(list, prev[2]!, prev[3]!, cur[3]!, cur[2]!, under);
      pushQuad(list, prev[3]!, prev[0]!, cur[0]!, cur[3]!, side);
      pushQuad(list, prev[0]!, prev[4]!, cur[4]!, cur[0]!, side);
      pushQuad(list, prev[4]!, prev[5]!, cur[5]!, cur[4]!, deck);
      pushQuad(list, prev[7]!, prev[1]!, cur[1]!, cur[7]!, side);
      pushQuad(list, prev[6]!, prev[7]!, cur[7]!, cur[6]!, deck);
      for (const off of [-1.45, -0.75, 0.75, 1.45]) {
        const r0 = right(i - STEP, _b).clone();
        const r1 = right(i, _b).clone();
        const a0 = line[i - STEP]!.clone().addScaledVector(r0, off).addScaledVector(lineUp[i - STEP]!, 0.26);
        const a1 = line[i]!.clone().addScaledVector(r1, off).addScaledVector(lineUp[i]!, 0.26);
        pushQuad(list, a0.clone().addScaledVector(r0, -0.05), a0.clone().addScaledVector(r0, 0.05), a1.clone().addScaledVector(r1, 0.05), a1.clone().addScaledVector(r1, -0.05), rail);
      }
      segIndex.push(list);
      prev = cur;
    }
    // piers every 12 m where the generator found ground for them (the deck spans on over a memory's props)
    for (const [s, x, pier] of pts) {
      if (!pier) continue;
      const i = Math.round(s! - first);
      if (i < 4 || i > line.length - 5 || heightAt(s!) < 6) continue;
      const up = lineUp[i]!;
      const r = right(i, new THREE.Vector3());
      const fwd = new THREE.Vector3().crossVectors(up, r).normalize();
      const groundR = R + Math.max(0, this.land(up) - 0.4);
      const top = line[i]!.clone().addScaledVector(up, -D);
      const bottom = up.clone().multiplyScalar(groundR);
      const list = segIndex[Math.min(segIndex.length - 1, Math.floor(i / STEP))]!;
      const corner = (p: THREE.Vector3, sr: number, sf: number, w: number): THREE.Vector3 => p.clone().addScaledVector(r, sr * w).addScaledVector(fwd, sf * w * 0.8);
      const faces: Array<[number, number, number, number]> = [[-1, -1, 1, -1], [1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1]];
      for (const [ar, af, br, bf] of faces) {
        pushQuad(list, corner(bottom, ar, af, 1.2), corner(bottom, br, bf, 1.2), corner(top, br, bf, 1.0), corner(top, ar, af, 1.0), pierCol);
      }
      // the pier cap under the deck
      const capTop = top.clone();
      const capBottom = top.clone().addScaledVector(up, -1.1);
      for (const [ar, af, br, bf] of faces) {
        pushQuad(list, corner(capBottom, ar, af, 2.6), corner(capBottom, br, bf, 2.6), corner(capTop, br, bf, 2.8), corner(capTop, ar, af, 2.8), side);
      }
    }
    // outward from where it began: segments ordered by their distance along the line from the nearer of its origins
    const from = (k: number): number => Math.min(...v.origins.map((o) => Math.abs(first + k * STEP - o)));
    const order = segIndex.map((_, k) => k).sort((a, b) => from(a) - from(b));
    const index: number[] = [];
    this.viaductOrder = [];
    for (const k of order) {
      index.push(...segIndex[k]!);
      this.viaductOrder.push(index.length);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(index);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    geo.setDrawRange(0, 0);
    const mat = new ToonMaterial({ vertexColors: true, roughness: 0.9, bend: false, side: THREE.DoubleSide });
    this.viaduct = new THREE.Mesh(geo, mat);
    this.viaduct.name = 'viaduct';
    this.viaduct.frustumCulled = false;
    this.viaduct.receiveShadow = true;
    this.group.add(this.viaduct);
  }

  /** The year the journey has reached; `instant`: no rising or sinking (the menu in space, a jump, the first frame). */
  update(dt: number, year: number, instant = false): void {
    if (!this.built) return;
    const step = instant ? 1 : dt / RISE_SECONDS;
    const touched = new Set<InstancedSet>();
    this.visibleCounts.clear();
    for (const p of this.pieces) {
      const want = year >= p.item.year && year < (p.item.until ?? Infinity) ? 1 : 0;
      if (p.k !== want) {
        p.k = p.k < 0 ? want : p.k + clamp(want - p.k, -step, step);
        // out of the ground: the piece stands sunk by the rest of its height
        const e = easeInOutCubic(clamp(p.k, 0, 1));
        _p.copy(p.base).addScaledVector(p.up, -(1 - e) * (p.height + 0.6));
        p.set.setPose(p.index, _p, p.quat, e <= 0.001 ? 0 : p.item.scale);
        touched.add(p.set);
      }
      if (p.k > 0) this.visibleCounts.set(p.set, p.index + 1);
    }
    // Instances are grouped by asset and ordered by year. Do not send the unbuilt tail to the GPU.
    for (const set of this.sets.values()) set.setVisibleCount(this.visibleCounts.get(set) ?? 0);
    for (const set of touched) set.commit();
    // the viaduct, built outward from beside the player over its years, and sunk into the land in its `until` year:
    // every point of it straight down toward the planet's centre (the whole mesh scaled about it) until even its deck
    // is under the ground
    const v = this.data.viaduct;
    const mesh = this.viaduct;
    if (mesh && this.viaductOrder.length) {
      const f = clamp((year - (v.years[0] ?? 2011)) / Math.max(0.01, (v.years[1] ?? 2013) - (v.years[0] ?? 2011)), 0, 1);
      const segs = Math.round(f * this.viaductOrder.length);
      if (segs !== this.viaductBuilt) {
        this.viaductBuilt = segs;
        mesh.geometry.setDrawRange(0, segs > 0 ? this.viaductOrder[segs - 1]! : 0);
      }
      const want = year < (v.until ?? Infinity) ? 1 : 0;
      if (this.viaductK !== want) {
        this.viaductK = this.viaductK < 0 ? want : this.viaductK + clamp(want - this.viaductK, -step, step);
        const R = this.path.radius;
        const sunk = (R - 4) / (R + v.height + 1.2);
        mesh.scale.setScalar(sunk + (1 - sunk) * easeInOutCubic(clamp(this.viaductK, 0, 1)));
      }
      mesh.visible = segs > 0 && this.viaductK > 0.001;
      this.trainGroup.scale.copy(mesh.scale);
      // its trains, once it is whole (none on half a bridge), until it has sunk: each time they begin, out of the land
      const whole = segs === this.viaductOrder.length && year >= (v.trains ?? Infinity);
      const running = whole && this.viaductK > 0.001;
      if (running && !this.trainGroup.visible) this.trainTime = 0;
      this.trainGroup.visible = running;
      if (running) this.updateTrains(dt);
    }
  }

  /**
   * Each car at its own place on the line (they follow its curves), a head car leading and one trailing the other way
   * round; a round goes from under the land past one end of the viaduct to under the land past the other.
   */
  private updateTrains(dt: number): void {
    const len = this.lineDist[this.lineDist.length - 1] ?? 0;
    if (len < 50) return;
    this.trainTime += dt;
    const round = len + 2 * UNDER + 2 * CAR_PITCH;
    for (const train of this.trains) {
      const t = this.trainTime - train.delay;
      for (const car of train.cars) car.visible = t >= 0;
      if (t < 0) continue;
      const head = -UNDER + (((t * TRAIN_SPEED) / round) % 1) * round;
      train.cars.forEach((car, i) => {
        // along the line from its start: the head car first, the others following
        const u = train.back ? len - head + i * CAR_PITCH : head - i * CAR_PITCH;
        this.pointAt(u, _p, _a, _b);
        // the head car's nose leads, the last car's nose trails (each looks along +z, see the rail kit)
        const lead = train.back ? -1 : 1;
        _z.copy(_b).multiplyScalar(i === train.cars.length - 1 ? -lead : lead);
        _x.crossVectors(_a, _z).normalize();
        _m.makeBasis(_x, _a, _z);
        car.position.copy(_p);
        car.quaternion.setFromRotationMatrix(_m);
      });
    }
  }

  /**
   * A point `u` metres along the trains' line from its start: on the deck, or past either end going on round the
   * planet and down into the land. `up` out of the planet there, `fwd` the way of growing `u`.
   */
  private pointAt(u: number, pos: THREE.Vector3, up: THREE.Vector3, fwd: THREE.Vector3): void {
    const dist = this.lineDist;
    const len = dist[dist.length - 1]!;
    const n = this.line.length;
    if (u > 0 && u < len) {
      let lo = 0;
      let hi = n - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (dist[mid]! <= u) lo = mid;
        else hi = mid;
      }
      const f = (u - dist[lo]!) / Math.max(1e-6, dist[hi]! - dist[lo]!);
      pos.copy(this.line[lo]!).lerp(this.line[hi]!, f);
      up.copy(this.lineUp[lo]!).lerp(this.lineUp[hi]!, f).normalize();
      fwd.subVectors(this.line[hi]!, this.line[lo]!);
      fwd.addScaledVector(up, -fwd.dot(up)).normalize();
      return;
    }
    // past an end: on along the planet the way the line was going there, sinking under the land
    const start = u <= 0;
    const end = start ? 0 : n - 1;
    const d = start ? -u : u - len;
    const R = this.path.radius;
    up.copy(this.lineUp[end]!);
    fwd.subVectors(this.line[start ? 1 : n - 1]!, this.line[start ? 0 : n - 2]!);
    fwd.addScaledVector(up, -fwd.dot(up)).normalize();
    // (the way out of the line: back past its start, on past its end)
    const out = start ? -1 : 1;
    const angle = d / R;
    const c = Math.cos(angle);
    const sn = Math.sin(angle);
    _x.copy(up).multiplyScalar(c).addScaledVector(fwd, out * sn);
    fwd.multiplyScalar(c).addScaledVector(up, -out * sn).normalize();
    up.copy(_x).normalize();
    const h = this.line[end]!.length() - R - UNDER_DEPTH * smoothstep(0, UNDER, d);
    pos.copy(up).multiplyScalar(R + h);
  }

  /** Every piece as the journey stands at `year` at once (the menu, a jump, the end). */
  settle(year: number): void {
    this.update(0, year, true);
  }
}
