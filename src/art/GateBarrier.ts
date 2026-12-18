import * as THREE from 'three';
import type { GateBarrierConfig, GateBarrierPiece, GateClear } from '../core/Config';
import type { AssetRegistry } from '../assets/AssetRegistry';
import type { PlanetPath } from '../player/PlanetPath';
import type { ParticleSystem } from '../effects/Particles';
import { ToonMaterial } from './ArtShaders';
import { cachedGeometry, cachedMaterial } from './ArtModels';

/**
 * V18: a real thing across the way at a memory's gate (the user: "建议在必须完成交互的位置前（原来的光幕）设置实体障碍物，
 * 完成交互后通过坍塌、散开、移走等方式解除阻挡"). It stands while the memory's work is unfinished — a bamboo fence in the
 * yard, stacked steamers in the bun shop, a road barricade — gives a little when walked into, and the moment the work is
 * done it gets out of the way: tips over and sinks, tumbles apart, is carried off to the roadside, or a boom swings up.
 *
 * V19 (the user: "继续细化障碍物的细节"): the pieces are models of the barrier kit (tools/geo-kit/kits/barrier.py —
 * barricades with sandbags on their feet and a warning lamp that blinks, cones, water barriers, warning triangles,
 * queue posts, a barrier gate with its counterweight and fork rest, detour signs) or of the memory's own; dust puffs up
 * where a piece lands or is dragged away.
 *
 * V20 (the user: "现在她们出现在路上的感觉有些割裂"): barriers stand in the scenery's own thresholds — a yard's gate, a
 * door, a row of ticket gates, a dorm compound's expanding gate, a conveyor across the shop floor — and open the way such
 * things open, staying where they are: a leaf turns on its hinge (`swing`), a sliding door glides aside (`move`), an
 * expanding gate folds up against its post (`fold`). Signal lamps: a red one burns while the way is shut and goes out,
 * a green one lights as it opens. A gate can move with the scenery it stands in (a yard that grows: `setShift`).
 *
 * Each piece stands on the road in its own frame (+X right, +Y up, +Z back toward the player coming).
 */

const DEG = Math.PI / 180;
const GRAVITY = 9.8;
/** A barricade's lamp: on for this share of each period (s). */
const BLINK_PERIOD = 0.9;
const BLINK_ON = 0.42;
/** The barrier gate's hub on its cabinet (model frame), and its arm's hub in the arm's own (the kit's measures). */
const BOOM_HUB = new THREE.Vector3(0, 0.92, 0.275);
const BOOM_ARM_HUB_Y = 0.12;
const BOOM_ARM_LENGTH = 6.0;
/** A queue post's belt leaves its head this high. */
const BELT_H = 0.91;
/** An expanding gate: the posts this far apart drawn out (about), this far folded up; its lattice in two tiers. */
const FOLD_PITCH = 0.45;
const FOLD_PACKED = 0.085;
const FOLD_TIERS: ReadonlyArray<[number, number]> = [[0.2, 0.84], [0.84, 1.48]];
const FOLD_BAR = '#c3c8cc';

interface Hinge {
  /** The hinge's place in the piece's frame, scaled with it. */
  at: THREE.Vector3;
  axis: THREE.Vector3;
  angle: number;
  time: number;
}

interface Fold {
  posts: THREE.Object3D[];
  head: THREE.Object3D;
  /** Two bars per cell and tier, crossing. */
  bars: THREE.Mesh[];
  n: number;
  /** Posts apart drawn out (m), and now. */
  pitch0: number;
  pitch: number;
  reach: number;
  /** The radius of the round ground it runs on (m). */
  r: number;
}

interface Piece {
  cfg: GateBarrierPiece;
  object: THREE.Object3D;
  /** Where it stands and how (world). */
  basePos: THREE.Vector3;
  baseQuat: THREE.Quaternion;
  /** Its frame's axes (world): right, up, back toward the player. */
  right: THREE.Vector3;
  up: THREE.Vector3;
  back: THREE.Vector3;
  /** The road's frame where it stands (and back): turns given in it are turned into the piece's own. */
  roadQuat: THREE.Quaternion;
  roadInv: THREE.Quaternion;
  clear: GateClear;
  delay: number;
  /** Rough size (m): across, up, along the road. */
  width: number;
  height: number;
  depth: number;
  /** Height it stands at (a stacked piece falls from there). */
  h: number;
  /** Scatter: velocity (local x, y, z) and spin (rad/s about local x, y, z). */
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  /** A boom's arm (lift), a stanchion's belt (retracts first). */
  arm: THREE.Object3D | null;
  belt: THREE.Object3D | null;
  /** Which way a boom's arm or an expanding gate reaches (+1 right, -1 left). */
  reach: number;
  /** Dust already raised: as it starts to go, as it lands. */
  dusted: number;
  /** V20: a leaf's hinge, a glide (road frame: right, up, back) and its time, an expanding gate's parts. */
  hinge: Hinge | null;
  move: THREE.Vector3 | null;
  time: number;
  fold: Fold | null;
  /** Its own scale as placed (V22: `setGrow` scales it from there). */
  baseScale: THREE.Vector3;
  /** Where it stands at its full size (V22: `basePos` is this drawn in toward the middle of what it grows with). */
  basePos0: THREE.Vector3;
}

/** A lamp of the barrier (its own copy of the glowing material): blinks while it stands, or a red stop and a green go. */
interface Lamp {
  mat: THREE.MeshStandardMaterial;
  base: number;
  kind: 'blink' | 'stop' | 'go';
}

const _off = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _w = new THREE.Vector3();
const _a = new THREE.Vector3();
const _xAxis = new THREE.Vector3(1, 0, 0);
const _zAxis = new THREE.Vector3(0, 0, 1);
const AXES = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) } as const;

const easeInQuad = (t: number): number => t * t;
const easeInOut = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const clamp01 = (t: number): number => Math.min(1, Math.max(0, t));

function toon(color: string): ToonMaterial {
  return cachedMaterial(`gateBarrier|${color}`, () => new ToonMaterial({ color }));
}

function box(w: number, h: number, d: number, color: string, at: [number, number, number]): THREE.Mesh {
  const geo = cachedGeometry(`gateBox|${w}|${h}|${d}`, () => new THREE.BoxGeometry(w, h, d));
  const mesh = new THREE.Mesh(geo, toon(color));
  mesh.position.set(at[0], at[1], at[2]);
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * A queue belt `len` m long from its post's head along +X: a woven strap in one colour, or a chain of yellow and black
 * links. A pivot at the post, so it winds back into it.
 */
function belt(len: number, color: string, chain: boolean): THREE.Object3D {
  const pivot = new THREE.Group();
  pivot.position.set(0.045, BELT_H, 0);
  // (sagging a little in the middle: a few straight pieces)
  const n = chain ? Math.max(4, Math.round(len / 0.07)) : 6;
  const sag = chain ? 0.09 : 0.012;
  for (let i = 0; i < n; i++) {
    const u0 = i / n;
    const u1 = (i + 1) / n;
    const y0 = -sag * 4 * u0 * (1 - u0);
    const y1 = -sag * 4 * u1 * (1 - u1);
    const seg = Math.hypot((u1 - u0) * len, y1 - y0);
    const piece = chain
      ? box(seg * 0.92, 0.022, 0.012, i % 2 ? '#26272b' : '#e4b324', [((u0 + u1) / 2) * len, (y0 + y1) / 2, 0])
      : box(seg + 0.002, 0.05, 0.006, color, [((u0 + u1) / 2) * len, (y0 + y1) / 2, 0]);
    piece.rotation.z = Math.atan2(y1 - y0, (u1 - u0) * len);
    pivot.add(piece);
  }
  return pivot;
}

/**
 * An expanding gate's posts, head and crossed bars where its posts stand `pitch` m apart. V25 (the user: "闸机浮空了"):
 * each post and the head stand on the round ground where they are, x² / 2r below the gate's own post and leaning out
 * with it (laid flat, the head hung 22 cm in the air 6.4 m out); the bars run between the leaning posts.
 */
function layFold(f: Fold, pitch: number): void {
  f.pitch = pitch;
  const stand = (o: THREE.Object3D, x: number): void => {
    o.position.set(x, -(x * x) / (2 * f.r), 0);
    o.rotation.z = -x / f.r;
  };
  f.posts.forEach((post, i) => stand(post, f.reach * i * pitch));
  stand(f.head, f.reach * f.n * pitch);
  let k = 0;
  for (let i = 0; i < f.n; i++) {
    const xa = f.reach * i * pitch;
    const xb = f.reach * (i + 1) * pitch;
    for (const [y0, y1] of FOLD_TIERS) {
      for (const [ya, yb, z] of [[y0, y1, 0.016], [y1, y0, -0.016]] as const) {
        const bar = f.bars[k++]!;
        // (its ends `ya`, `yb` up the posts at `xa`, `xb`)
        const ax = xa + ya * Math.sin(xa / f.r);
        const ay = -(xa * xa) / (2 * f.r) + ya * Math.cos(xa / f.r);
        const dx = xb + yb * Math.sin(xb / f.r) - ax;
        const dy = -(xb * xb) / (2 * f.r) + yb * Math.cos(xb / f.r) - ay;
        bar.position.set(ax + dx / 2, ay + dy / 2, z);
        bar.rotation.z = Math.atan2(dy, dx);
        bar.scale.x = Math.hypot(dx, dy) + 0.03;
      }
    }
  }
}

/** Something to raise dust with (the game's particles), at a world point. */
export type DustFn = (at: THREE.Vector3, amount: number) => void;

const DUST = new THREE.Color('#cdbd9f');
const _up = new THREE.Vector3();
const _t1 = new THREE.Vector3();
const _t2 = new THREE.Vector3();
const _vel = new THREE.Vector3();

/** A puff of dust on the ground at `at` (soft, sandy, spreading out low and settling): `amount` particles or so. */
export function raiseDust(sys: ParticleSystem, at: THREE.Vector3, amount: number): void {
  _up.copy(at).normalize();
  _t1.set(0, 1, 0).cross(_up);
  if (_t1.lengthSq() < 1e-6) _t1.set(1, 0, 0);
  _t1.normalize();
  _t2.crossVectors(_up, _t1);
  const n = Math.max(3, Math.round(amount));
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + Math.random() * 0.8;
    const sp = 0.5 + Math.random() * 0.9;
    _vel.copy(_t1).multiplyScalar(Math.cos(a) * sp).addScaledVector(_t2, Math.sin(a) * sp).addScaledVector(_up, 0.25 + Math.random() * 0.45);
    sys.emit(at, _vel, 1.1 + Math.random() * 0.9, 0.22 + Math.random() * 0.1, 0.9 + Math.random() * 0.5, DUST, 0.38, 1.8);
  }
}

/** Ways out that leave the piece standing where it is, opened (a lifted boom, a sign, a door, a gate). */
const STAYS = new Set<GateClear>(['lift', 'stay', 'swing', 'move', 'fold']);

export class GateBarrier {
  readonly group = new THREE.Group();
  private readonly pieces: Piece[] = [];
  /** Seconds since the barrier began to go (null: standing). */
  private clearT: number | null = null;
  private wobbleT = Infinity;
  private gone = false;
  /** The lamps (their own copies of the glowing materials), found as the pieces' models come in. */
  private lamps: Lamp[] = [];
  private readonly lampMeshes = new Set<THREE.Mesh>();
  private lampScan = 0;
  /** Scans since every piece's model was in (the scan stops after a few). */
  private lampSettled = 0;
  private time = 0;
  /** Metres the gate has moved along the road with its scenery (V20). */
  private shift = 0;
  /** How high its tallest piece reaches (m): what it takes to sink it out of sight. */
  readonly top: number;

  constructor(private readonly path: PlanetPath, private readonly s: number, cfg: GateBarrierConfig, private readonly registry: AssetRegistry, private readonly dust: DustFn | null = null) {
    this.group.name = 'gate-barrier';
    const list = cfg.pieces;
    // (pieces go one after another from the middle out, quickly, unless they say when)
    const order = list.map((p, i) => ({ i, d: Math.abs(p.x) })).sort((a, b) => a.d - b.d);
    const rank = new Map(order.map((o, k) => [o.i, k]));
    list.forEach((cfgPiece, i) => {
      let object: THREE.Object3D;
      let arm: THREE.Object3D | null = null;
      let beltObj: THREE.Object3D | null = null;
      let fold: Fold | null = null;
      let width = cfgPiece.width ?? 0.8;
      let height = 1.0;
      let depth = 0.4;
      // (a boom or an expanding gate reaches toward the road's middle from the side it stands on)
      const reach = cfgPiece.x > 0 ? -1 : 1;
      if (cfgPiece.make === 'stanchion') {
        object = this.model(cfgPiece.asset ?? (cfgPiece.chain ? 'geoStanchionY' : 'geoStanchion'), cfgPiece);
        // its belt runs to the next stanchion in the list
        const next = list[i + 1];
        const len = next?.make === 'stanchion' ? Math.hypot(next.x - cfgPiece.x, (next.ds ?? 0) - (cfgPiece.ds ?? 0)) - 0.09 : 0;
        if (len > 0.05) {
          beltObj = belt(len, cfgPiece.accent ?? '#c0392f', cfgPiece.chain === true);
          // (toward the next post, wherever it stands; turned back by the post's own yaw)
          beltObj.rotation.y = -Math.atan2(-((next!.ds ?? 0) - (cfgPiece.ds ?? 0)), next!.x - cfgPiece.x) - (cfgPiece.yaw ?? 0) * DEG;
          object.add(beltObj);
        }
        width = 0.34;
        height = 1.02;
        depth = 0.34;
      } else if (cfgPiece.make === 'boom') {
        width = cfgPiece.width ?? 3;
        object = new THREE.Group();
        object.add(this.model('geoBoomCabinet', cfgPiece));
        const pivot = new THREE.Group();
        pivot.position.copy(BOOM_HUB);
        const armModel = this.model('geoBoomArm', cfgPiece);
        armModel.position.set(0, -BOOM_ARM_HUB_Y, 0);
        pivot.add(armModel);
        // reaching across the way (mirrored to reach left), as long as the way is wide
        pivot.scale.set(reach * (width / BOOM_ARM_LENGTH), 1, 1);
        object.add(pivot);
        const rest = this.model('geoBoomRest', cfgPiece);
        rest.position.set(reach * (width - 0.12), 0, BOOM_HUB.z);
        object.add(rest);
        arm = pivot;
        height = 1.1;
        depth = 0.44;
      } else if (cfgPiece.make === 'fold') {
        // An expanding gate: aluminium posts on casters, crossed bars between them, the motor head at the free end.
        const len = Math.max(0.6, cfgPiece.width ?? 4);
        const n = Math.max(2, Math.round(len / FOLD_PITCH));
        object = new THREE.Group();
        const posts: THREE.Object3D[] = [];
        for (let k = 0; k < n; k++) {
          const post = this.model('geoFoldGatePost', cfgPiece);
          object.add(post);
          posts.push(post);
        }
        const head = this.model('geoFoldGateHead', cfgPiece);
        // (its body reaches on past the last post, toward the middle: mirrored when it reaches left)
        head.scale.x = reach;
        object.add(head);
        const unit = cachedGeometry('gateFoldBar', () => new THREE.BoxGeometry(1, 0.026, 0.012));
        const bars: THREE.Mesh[] = [];
        for (let k = 0; k < n * FOLD_TIERS.length * 2; k++) {
          const bar = new THREE.Mesh(unit, toon(FOLD_BAR));
          bar.castShadow = false;
          object.add(bar);
          bars.push(bar);
        }
        // (the ground the toon light bends props to: the planet, or a road lifted well off it)
        const lift = this.path.liftAt(this.s + (cfgPiece.ds ?? 0));
        const r = this.path.radius + (lift > 4 ? lift : 0);
        fold = { posts, head, bars, n, pitch0: len / n, pitch: len / n, reach, r };
        layFold(fold, len / n);
        width = len;
        height = 1.65;
        depth = 0.36;
      } else {
        const id = cfgPiece.asset ?? '';
        object = this.model(id, cfgPiece);
        const def = registry.def(id);
        const col = registry.colliders(id)[0];
        const size = col?.type === 'box' && col.size ? col.size : null;
        const fp = def?.footprint;
        width = cfgPiece.size?.[0] ?? size?.[0] ?? fp?.[0] ?? (col?.radius ? col.radius * 2 : 0.8);
        height = cfgPiece.size?.[1] ?? size?.[1] ?? 1.0;
        depth = cfgPiece.size?.[2] ?? size?.[2] ?? fp?.[1] ?? (col?.radius ? col.radius * 2 : 0.5);
      }
      const sc = cfgPiece.scale;
      const scale = Array.isArray(sc) ? new THREE.Vector3(sc[0], sc[1], sc[2]) : new THREE.Vector3().setScalar(sc ?? 1);
      object.scale.copy(scale);
      width *= Math.abs(scale.x);
      height *= Math.abs(scale.y);
      depth *= Math.abs(scale.z);
      // a little random, but the same each time (the barrier is laid again when the memory starts over)
      const s = this.s + (cfgPiece.ds ?? 0);
      const r1 = fract(Math.sin((i + 1) * 12.9898 + s * 78.233) * 43758.5453);
      const r2 = fract(Math.sin((i + 1) * 39.3468 + s * 11.135) * 24634.6345);
      const side = cfgPiece.x === 0 ? (r1 < 0.5 ? -1 : 1) : Math.sign(cfgPiece.x);
      const vel = new THREE.Vector3(side * (1.3 + r1 * 1.4), 2.2 + r2 * 1.4, -(0.6 + r2 * 1.2));
      const spin = new THREE.Vector3(-(2 + r1 * 3), (r2 - 0.5) * 4, side * -(1.5 + r2 * 3));
      const clear = cfgPiece.clear ?? (cfgPiece.make === 'fold' ? 'fold' : cfg.clear);
      const hc = cfgPiece.hinge;
      const hinge: Hinge | null = hc
        ? { at: new THREE.Vector3(...(hc.at ?? [0, 0, 0])).multiply(scale), axis: AXES[hc.axis ?? 'y'], angle: hc.angle * DEG, time: hc.time ?? 1.2 }
        : null;
      const mv = cfgPiece.move;
      const piece: Piece = {
        cfg: cfgPiece, object, basePos: new THREE.Vector3(), baseQuat: new THREE.Quaternion(), right: new THREE.Vector3(), up: new THREE.Vector3(),
        back: new THREE.Vector3(), roadQuat: new THREE.Quaternion(), roadInv: new THREE.Quaternion(),
        clear,
        delay: cfgPiece.delay ?? (rank.get(i) ?? 0) * 0.09,
        width, height, depth, h: cfgPiece.h ?? 0, vel, spin, arm, belt: beltObj, reach, dusted: 0,
        hinge, move: mv ? new THREE.Vector3(mv[0], mv[1], -mv[2]) : null, time: cfgPiece.time ?? (clear === 'fold' ? 3 : 1.4), fold,
        baseScale: scale.clone(), basePos0: new THREE.Vector3(),
      };
      this.lay(piece);
      object.position.copy(piece.basePos);
      object.quaternion.copy(piece.baseQuat);
      object.userData.gatePiece = true;
      this.pieces.push(piece);
      this.group.add(object);
    });
    this.top = this.pieces.reduce((m, p) => Math.max(m, p.h + p.height), 0.5);
  }

  /** A library model, standing as placed (its label written on it). */
  private model(id: string, cfg: GateBarrierPiece): THREE.Object3D {
    return this.registry.create(id, { color: cfg.color, label: cfg.label, merge: true, castShadow: true });
  }

  /** Where a piece stands: on the road `ds` past the gate (moved with it), and the road's frame there. */
  private lay(p: Piece): void {
    const s = this.s + this.shift + (p.cfg.ds ?? 0);
    const path = this.path;
    path.localToWorld(s, p.cfg.x, p.cfg.h ?? 0, p.basePos0);
    // (drawn in toward the middle of what it grows with, while that is not at its full size: V22)
    if (this.growAt && this.grow !== 1) p.basePos.copy(this.growAt).lerp(p.basePos0, this.grow);
    else p.basePos.copy(p.basePos0);
    path.quaternionAt(s, p.cfg.x, p.cfg.yaw ?? 0, p.baseQuat);
    // the frame of the road where it stands (not turned with its yaw: it falls away from the player, to the sides)
    path.quaternionAt(s, p.cfg.x, 0, p.roadQuat);
    p.roadInv.copy(p.roadQuat).invert();
    p.right.set(1, 0, 0).applyQuaternion(p.roadQuat);
    p.up.set(0, 1, 0).applyQuaternion(p.roadQuat);
    p.back.set(0, 0, 1).applyQuaternion(p.roadQuat);
  }

  /**
   * The gate has moved `shift` m along the road with the scenery it stands in (a yard's back wall receding as the yard
   * grows, V20): every piece is laid again there, standing or as far as it has gone.
   */
  setShift(shift: number): void {
    if (Math.abs(shift - this.shift) < 1e-3) return;
    this.shift = shift;
    for (const p of this.pieces) this.lay(p);
    if (this.clearT === null) {
      for (const p of this.pieces) {
        p.object.position.copy(p.basePos);
        p.object.quaternion.copy(p.baseQuat);
      }
    } else {
      this.pose(this.clearT);
    }
  }

  /**
   * V22: the barrier is generated and taken away with the scenery it stands in (D04's partition grows in with the
   * stacked rooms round it and shrinks away with them after the data): every piece at `grow` times its own scale,
   * drawn in toward `at` (world: the foot of what it grows with) as that is, so the doors stay in their frame.
   */
  setGrow(grow: number, at: THREE.Vector3 | null = null): void {
    const k = Math.max(1e-4, grow);
    if (Math.abs(k - this.grow) < 1e-4 && (!at || (this.growAt && at.distanceToSquared(this.growAt) < 1e-8))) return;
    this.grow = k;
    if (at) (this.growAt ??= new THREE.Vector3()).copy(at);
    for (const p of this.pieces) {
      p.object.scale.copy(p.baseScale).multiplyScalar(k);
      if (this.growAt) p.basePos.copy(this.growAt).lerp(p.basePos0, k);
      else p.basePos.copy(p.basePos0);
    }
    if (this.clearT === null) {
      if (this.wobbleT >= 1.2) for (const p of this.pieces) p.object.position.copy(p.basePos);
    } else {
      this.pose(this.clearT);
    }
  }

  private grow = 1;
  private growAt: THREE.Vector3 | null = null;

  /** The way is open (`instant`: already, as when coming back to a memory finished before). */
  clear(instant = false): void {
    if (this.clearT !== null && !instant) return;
    this.clearT = instant ? 1e3 : 0;
    if (instant) for (const p of this.pieces) p.dusted = 2;
    this.pose(this.clearT);
    this.setLamps(0, instant);
  }

  /** Stand it up again (the memory starts over). */
  reset(): void {
    this.clearT = null;
    this.gone = false;
    this.wobbleT = Infinity;
    this.group.visible = true;
    for (const p of this.pieces) {
      p.dusted = 0;
      p.object.visible = true;
      p.object.position.copy(p.basePos);
      p.object.quaternion.copy(p.baseQuat);
      if (p.arm) p.arm.rotation.set(0, 0, 0);
      if (p.belt) p.belt.scale.set(1, 1, 1);
      if (p.fold) layFold(p.fold, p.fold.pitch0);
    }
    this.setLamps(1, true);
  }

  /** Walked into: it gives a little. */
  bump(): void {
    if (this.clearT === null) this.wobbleT = 0;
  }

  get standing(): boolean {
    return this.clearT === null;
  }

  /** Something stays after it has cleared (a lifted boom, a sign, an open door or gate). */
  private get lingers(): boolean {
    return this.pieces.some((p) => STAYS.has(p.clear));
  }

  /** Shown at all (a barrier that has gone stays hidden; a lifted boom, a sign, an open door stay). */
  setShown(shown: boolean): void {
    this.group.visible = shown && !(this.gone && !this.lingers);
  }

  update(dt: number): void {
    this.time += dt;
    this.findLamps(dt);
    if (this.clearT !== null) {
      // (the stop lamps go out and the go lamps come on over a moment)
      if (this.clearT < 0.75) this.setLamps(0);
      if (this.gone) return;
      this.clearT += dt;
      this.pose(this.clearT);
      return;
    }
    // the warning lamps blink while it stands
    if (this.lamps.length) this.setLamps(1);
    if (this.wobbleT < 1.2) {
      this.wobbleT += dt;
      const a = 0.05 * Math.sin(this.wobbleT * 24) * Math.exp(-this.wobbleT * 4.5);
      for (const p of this.pieces) {
        if (p.hinge && p.clear === 'swing') {
          // (a door or a gate's leaf rattles in its frame, on its hinge)
          _q.setFromAxisAngle(p.hinge.axis, a * 0.5 * Math.sign(p.hinge.angle));
          _a.copy(p.hinge.at).applyQuaternion(_q).sub(p.hinge.at).negate().multiplyScalar(this.grow).applyQuaternion(p.baseQuat);
          p.object.position.copy(p.basePos).add(_a);
          p.object.quaternion.copy(p.baseQuat).multiply(_q);
          continue;
        }
        // (rocked away from the player about its foot)
        _q.setFromAxisAngle(_xAxis, -Math.abs(a) * (p.h > 0 ? 1.6 : 1));
        p.object.quaternion.copy(p.roadQuat).multiply(_q).multiply(p.roadInv).multiply(p.baseQuat);
      }
      if (this.wobbleT >= 1.2) {
        for (const p of this.pieces) {
          p.object.position.copy(p.basePos);
          p.object.quaternion.copy(p.baseQuat);
        }
      }
    }
  }

  /**
   * The glowing parts of the pieces' models as they come in (a model still loading stands as a grey box first): each
   * barrier lights its own copies of the materials, so other barriers keep their own rhythm. `geoGlowStop…` is a red
   * lamp that burns while the way is shut, `geoGlowGo…` a green one lit once it opens, any other `geoGlow…` blinks.
   */
  private findLamps(dt: number): void {
    if (this.lampSettled >= 3) return;
    this.lampScan -= dt;
    if (this.lampScan > 0) return;
    this.lampScan = 0.5;
    let loading = false;
    let added = false;
    this.group.traverse((o) => {
      if (o.name === 'fallback') loading = true;
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || Array.isArray(mesh.material) || this.lampMeshes.has(mesh)) return;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      if (!mat.emissive || !mat.name.startsWith('geoGlow')) return;
      const kind = mat.name.startsWith('geoGlowStop') ? 'stop' : mat.name.startsWith('geoGlowGo') ? 'go' : 'blink';
      // (one copy per barrier and material: the pieces of a barrier that share a lamp share its copy)
      let lamp = this.lamps.find((l) => l.mat.userData.source === mat.uuid || l.mat === mat);
      if (!lamp) {
        const own = mat.clone();
        own.userData = { ...own.userData, gateLamp: true, unique: true, source: mat.uuid };
        lamp = { mat: own, base: mat.userData.gateBase ?? mat.emissiveIntensity, kind };
        own.userData.gateBase = lamp.base;
        this.lamps.push(lamp);
      }
      mesh.material = lamp.mat;
      this.lampMeshes.add(mesh);
      added = true;
    });
    if (added) this.setLamps(this.clearT === null ? 1 : 0, true);
    // (scanning on while a model is still on its way in, and a little after)
    this.lampSettled = loading ? 0 : this.lampSettled + 1;
  }

  /**
   * Light the lamps: `on` 1 while the way is shut (the blinkers blink, the stop lamps burn, the go lamps are dark), 0
   * once it is open (`now`: at once rather than easing over).
   */
  private setLamps(on: number, now = false): void {
    const ph = (this.time % BLINK_PERIOD) / BLINK_PERIOD;
    const blink = ph < BLINK_ON ? 1 - 0.25 * (ph / BLINK_ON) : 0.08;
    const k = now || this.clearT === null ? 1 : clamp01((this.clearT ?? 0) / 0.6);
    for (const l of this.lamps) {
      const shut = l.kind === 'blink' ? blink : l.kind === 'stop' ? 1 : 0.05;
      const open = l.kind === 'go' ? 1 : 0;
      const target = on > 0.5 ? shut : open;
      const from = on > 0.5 ? target : l.kind === 'go' ? 0.05 : l.kind === 'stop' ? 1 : 0;
      l.mat.emissiveIntensity = l.base * (from + (target - from) * k);
    }
  }

  private pose(t: number): void {
    let all = true;
    for (const p of this.pieces) {
      const k = t - p.delay;
      if (k <= 0) {
        all = false;
        // (a piece waiting its turn stands where it stands, the gate moved or not)
        p.object.position.copy(p.basePos);
        p.object.quaternion.copy(p.baseQuat);
        continue;
      }
      if (!this.posePiece(p, k)) all = false;
    }
    if (all) {
      this.gone = true;
      // (a boom stays, lifted, and a sign stays, a door stays open; everything else has gone)
      if (!this.lingers) this.group.visible = false;
    }
  }

  /** Dust at a piece's foot (offset in the road's frame where it stands): `stage` 1 as it goes, 2 as it lands. */
  private puff(p: Piece, stage: number, amount: number, side = 0, along = 0): void {
    if (p.dusted >= stage) return;
    p.dusted = stage;
    if (!this.dust) return;
    _w.copy(p.basePos).addScaledVector(p.right, side).addScaledVector(p.back, along).addScaledVector(p.up, 0.08);
    this.dust(_w, amount * Math.max(0.6, Math.min(2.2, p.width)));
  }

  /** Pose a piece `k` seconds into its going; true when it is done. */
  private posePiece(p: Piece, k: number): boolean {
    const o = p.object;
    // A belt winds back into its post first.
    let t = k;
    if (p.belt) {
      p.belt.scale.x = Math.max(0.001, 1 - clamp01(k / 0.45));
      t = k - 0.45;
      if (t <= 0) return false;
    }
    _off.set(0, 0, 0);
    _q.identity();
    let done = false;
    switch (p.clear) {
      case 'stay':
        o.position.copy(p.basePos);
        o.quaternion.copy(p.baseQuat);
        return true;
      case 'lift': {
        if (p.arm) p.arm.rotation.z = 84 * DEG * easeInOut(clamp01(t / 1.3)) * (p.arm.scale.x < 0 ? -1 : 1);
        o.position.copy(p.basePos);
        o.quaternion.copy(p.baseQuat);
        return t >= 1.3;
      }
      case 'swing': {
        // turns on its hinge (eased, a little give as it comes to rest) and stays open
        const hg = p.hinge;
        if (!hg) return true;
        const u = clamp01(t / hg.time);
        const settle = t > hg.time ? 0.035 * Math.sin((t - hg.time) * 10) * Math.exp(-(t - hg.time) * 5) : 0;
        _q.setFromAxisAngle(hg.axis, hg.angle * (easeInOut(u) + settle));
        // about the hinge, in the piece's own (scaled) frame: the piece turns, the hinge stays put
        // (V22: and at the size it has grown to)
        _a.copy(hg.at).applyQuaternion(_q).sub(hg.at).negate().multiplyScalar(this.grow).applyQuaternion(p.baseQuat);
        o.position.copy(p.basePos).add(_a);
        o.quaternion.copy(p.baseQuat).multiply(_q);
        return t >= hg.time + 0.9;
      }
      case 'move': {
        // glides aside (a sliding door, a safety gate on its track) and stays there
        const m = p.move;
        const u = easeInOut(clamp01(t / p.time));
        if (m) o.position.copy(p.basePos).addScaledVector(p.right, m.x * u).addScaledVector(p.up, m.y * u).addScaledVector(p.back, m.z * u);
        o.quaternion.copy(p.baseQuat);
        return t >= p.time;
      }
      case 'fold': {
        // an expanding gate draws itself in, post after post, up against its post
        const f = p.fold;
        o.position.copy(p.basePos);
        o.quaternion.copy(p.baseQuat);
        if (!f) return true;
        const u = easeInOut(clamp01(t / p.time));
        layFold(f, f.pitch0 + (FOLD_PACKED - f.pitch0) * u);
        if (t < 0.3) this.puff(p, 1, 3, -p.reach * 0.1 + p.reach * (p.cfg.width ?? 4), 0);
        return t >= p.time;
      }
      case 'collapse': {
        // tips over away from the player about its far foot, settles with a little bounce (dust), then sinks
        const fall = clamp01(t / 0.6);
        let ang = (Math.PI / 2) * easeInQuad(fall);
        if (fall >= 1) {
          ang = Math.PI / 2 - 0.12 * Math.abs(Math.sin((t - 0.6) * 11)) * Math.exp(-(t - 0.6) * 7);
          this.puff(p, 2, 10, 0, -p.height * 0.6);
        }
        _q.setFromAxisAngle(_xAxis, -ang);
        // about the far bottom edge (0, 0, -depth / 2)
        const pivotZ = -p.depth / 2;
        _off.set(0, 0, -pivotZ).applyQuaternion(_q);
        _off.z += pivotZ;
        // (a stacked piece drops to the ground as it goes over)
        _off.y -= p.h * easeInQuad(fall);
        const sink = clamp01((t - 1.5) / 0.9);
        _off.y -= easeInQuad(sink) * (p.depth + 0.25);
        done = sink >= 1;
        break;
      }
      case 'scatter': {
        // thrown up and out to its side, away from the player, tumbling; lands (dust), slides a little, sinks
        const v = p.vel;
        const land = (v.y + Math.sqrt(v.y * v.y + 2 * GRAVITY * p.h)) / GRAVITY;
        const tt = Math.min(t, land);
        const slide = t > land ? 0.25 * (1 - Math.exp(-(t - land) * 5)) : 0;
        _off.set(v.x * (tt + slide), v.y * tt - 0.5 * GRAVITY * tt * tt, v.z * (tt + slide));
        if (t >= land) this.puff(p, 2, 6, v.x * land, -v.z * land);
        _e.set(p.spin.x * tt, p.spin.y * tt, p.spin.z * tt);
        _q.setFromEuler(_e);
        const sink = clamp01((t - land - 0.7) / 0.8);
        _off.y -= easeInQuad(sink) * (Math.max(p.height, p.depth) + 0.3);
        done = sink >= 1;
        break;
      }
      case 'slide': {
        // carried off to the roadside (a quick shove that drags up dust, then easing out), then down into the ground;
        // V20: or carried where its `move` says (out through a gate, just clear of a tent) where walls stand close by
        const side = p.cfg.x === 0 ? 1 : Math.sign(p.cfg.x);
        const dist = 2.6 + p.width * 0.5;
        const m = clamp01(t / 1.1);
        const e = 1 - (1 - m) ** 3;
        this.puff(p, 1, 6);
        if (p.move) _off.set(p.move.x * e, p.move.y * e + 0.06 * Math.sin(m * Math.PI), p.move.z * e);
        else _off.set(side * dist * e, 0.06 * Math.sin(m * Math.PI), -0.4 * m);
        _q.setFromAxisAngle(_zAxis, side * -0.05 * Math.sin(m * Math.PI));
        const sink = clamp01((t - 1.2) / 0.8);
        if (sink > 0) this.puff(p, 2, 5, p.move ? p.move.x : side * dist, p.move ? p.move.z : 0.4);
        _off.y -= easeInQuad(sink) * (p.height + 0.3);
        done = sink >= 1;
        break;
      }
      case 'sink':
      default: {
        // a shiver, then down into the ground where it stands, dust rising round it
        const shake = t < 0.3 ? 0.02 * Math.sin(t * 60) : 0;
        if (t > 0.2) this.puff(p, 1, 7);
        _off.set(shake, -easeInQuad(clamp01((t - 0.2) / 1.0)) * (p.height + p.h + 0.3), 0);
        done = t >= 1.2;
        break;
      }
    }
    // offsets are in the road's frame where the piece stands
    o.position.copy(p.basePos).addScaledVector(p.right, _off.x).addScaledVector(p.up, _off.y).addScaledVector(p.back, _off.z);
    // a turn in the road's frame, on top of how the piece stands
    o.quaternion.copy(p.roadQuat).multiply(_q).multiply(p.roadInv).multiply(p.baseQuat);
    if (done) o.visible = false;
    return done;
  }

  /** Model files the barrier draws (to be loaded with the memory's). */
  static assets(cfg: GateBarrierConfig | undefined, out: Set<string>): void {
    for (const p of cfg?.pieces ?? []) {
      if (p.asset) out.add(p.asset);
      if (p.make === 'stanchion' && !p.asset) out.add(p.chain ? 'geoStanchionY' : 'geoStanchion');
      if (p.make === 'boom') for (const id of ['geoBoomCabinet', 'geoBoomArm', 'geoBoomRest']) out.add(id);
      if (p.make === 'fold') for (const id of ['geoFoldGatePost', 'geoFoldGateHead']) out.add(id);
    }
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    for (const l of this.lamps) l.mat.dispose();
    this.lamps = [];
    this.lampMeshes.clear();
    // (the belts and the gates' bars share cached geometry and materials; library models are the registry's)
  }
}

function fract(v: number): number {
  return v - Math.floor(v);
}
