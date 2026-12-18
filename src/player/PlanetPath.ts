import * as THREE from 'three';
import type { PathSpec } from '../core/Config';
import { DEG, clamp, lerp } from '../core/math';

export interface PathFrame {
  pos: THREE.Vector3;
  up: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
}

export function createFrame(): PathFrame {
  return { pos: new THREE.Vector3(), up: new THREE.Vector3(), tangent: new THREE.Vector3(), right: new THREE.Vector3() };
}

/** A branch road as laid: its arc lengths on the road and on the spiral it leaves and joins again. */
export interface DetourRange {
  id: string;
  /** Arc length where it leaves the spiral and where it is back on it. */
  s0: number;
  s1: number;
  /** The same two places on the spiral as laid without detours. */
  sigma0: number;
  sigma1: number;
  /** Metres it adds to everything after it. */
  delta: number;
  /** Highest it climbs above the ground. */
  maxLift: number;
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _yAxis = new THREE.Vector3(0, 1, 0);
const _frame = createFrame();

/** One point of the laid road before it is resampled: a direction from the planet centre, its lift and arc length. */
interface LaidPoint {
  dir: THREE.Vector3;
  lift: number;
  s: number;
}

/**
 * A continuous road on the planet surface, parameterised by arc length `s`.
 * Positions are expressed in path-local coordinates (s, x, h): distance along
 * the road, lateral offset (positive = right of the travel direction) and
 * height above the surface. The frame uses the sphere normal as up and the
 * projected path tangent as forward, so the camera never flips on the far
 * side of the planet.
 *
 * The road is a spiral from pole to pole; branch roads (`detours`) leave it between two memories, loop over the land
 * between its turns and come back to it, where it goes on exactly as it was laid. Along a detour the road may lift off
 * the ground (`liftAt`): everything placed relative to the road (h above it) rises with it.
 */
export class PlanetPath {
  readonly radius: number;
  readonly length: number;
  readonly step = 0.25;
  /** The branch roads, in order along the road. */
  readonly detours: readonly DetourRange[];
  private readonly dirs: Float32Array;
  private readonly tans: Float32Array;
  private readonly lifts: Float32Array;
  private readonly count: number;
  private readonly lifted: boolean;

  constructor(radius: number, spec: PathSpec) {
    this.radius = radius;
    const ctrl: THREE.Vector3[] = [];
    const n = Math.max(10, Math.ceil(spec.turns * 56));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const lon = (spec.lonStart + t * spec.turns * 360) * DEG;
      const lat = (lerp(spec.latStart, spec.latEnd, t) + spec.wiggleAmp * Math.sin(t * spec.wiggleFreq * Math.PI * 2)) * DEG;
      ctrl.push(new THREE.Vector3(Math.cos(lat) * Math.cos(lon), Math.sin(lat), -Math.cos(lat) * Math.sin(lon)));
    }
    const curve = new THREE.CatmullRomCurve3(ctrl, false, 'centripetal');

    const dense = 6000;
    const pts: THREE.Vector3[] = [];
    const cum = new Float64Array(dense + 1);
    for (let i = 0; i <= dense; i++) {
      const p = curve.getPoint(i / dense).normalize();
      if (i > 0) {
        const prev = pts[i - 1] as THREE.Vector3;
        cum[i] = (cum[i - 1] ?? 0) + prev.angleTo(p) * radius;
      }
      pts.push(p);
    }
    const baseLength = cum[dense] ?? 0;

    // The spiral as laid, at any of its arc lengths σ: a direction, and its frame across (for points beside it).
    let seg = 0;
    const baseDir = (sigma: number, out: THREE.Vector3): THREE.Vector3 => {
      const s = clamp(sigma, 0, baseLength);
      while (seg > 0 && (cum[seg] ?? 0) > s) seg--;
      while (seg < dense - 1 && (cum[seg + 1] ?? 0) < s) seg++;
      const s0 = cum[seg] ?? 0;
      const s1 = cum[seg + 1] ?? s0 + 1;
      const f = s1 > s0 ? (s - s0) / (s1 - s0) : 0;
      return out.copy(pts[seg] as THREE.Vector3).lerp(pts[seg + 1] as THREE.Vector3, clamp(f, 0, 1)).normalize();
    };
    const up = new THREE.Vector3();
    const fwd = new THREE.Vector3();
    const right = new THREE.Vector3();
    const beside = (sigma: number, x: number, out: THREE.Vector3): THREE.Vector3 => {
      baseDir(sigma, up);
      baseDir(sigma + 0.5, fwd).sub(baseDir(sigma - 0.5, _c));
      fwd.addScaledVector(up, -fwd.dot(up)).normalize();
      right.crossVectors(fwd, up).normalize();
      const theta = x / radius;
      return out.copy(up).multiplyScalar(Math.cos(theta)).addScaledVector(right, Math.sin(theta)).normalize();
    };

    // Lay the road: the spiral up to each detour, the detour's own curve, the spiral again from where it comes back.
    const laid: LaidPoint[] = [];
    const ranges: DetourRange[] = [];
    let offset = 0;
    let fromSigma = 0;
    let fromIndex = 0;
    const detours = [...(spec.detours ?? [])].filter((d) => d.points.length >= 2).sort((p, q) => p.points[0]![0]! - q.points[0]![0]!);
    const pushSpiral = (sigma0: number, sigma1: number): void => {
      // the dense points of the spiral strictly between σ0 and σ1, then σ1 itself
      if (laid.length === 0) laid.push({ dir: baseDir(sigma0, new THREE.Vector3()), lift: 0, s: sigma0 + offset });
      while (fromIndex <= dense && (cum[fromIndex] ?? 0) <= sigma0 + 1e-9) fromIndex++;
      while (fromIndex <= dense && (cum[fromIndex] ?? 0) < sigma1 - 1e-9) {
        laid.push({ dir: (pts[fromIndex] as THREE.Vector3).clone(), lift: 0, s: (cum[fromIndex] ?? 0) + offset });
        fromIndex++;
      }
      laid.push({ dir: baseDir(sigma1, new THREE.Vector3()), lift: 0, s: sigma1 + offset });
    };
    for (const detour of detours) {
      const p = detour.points;
      const sigma0 = clamp(p[0]![0]!, fromSigma, baseLength);
      const sigma1 = clamp(p[p.length - 1]![0]!, sigma0, baseLength);
      pushSpiral(fromSigma, sigma0);
      const s0 = sigma0 + offset;
      // A smooth curve through the points (centripetal Catmull-Rom in σ, x; lift along with them), leaving and joining
      // the spiral along it: phantom points on the spiral before the first and after the last.
      const knots = [[sigma0 - 3, 0, 0], ...p.map((q) => [q[0] ?? 0, q[1] ?? 0, Math.max(0, q[2] ?? 0)]), [sigma1 + 3, 0, 0]];
      let s = s0;
      let maxLift = 0;
      const prevPos = new THREE.Vector3().copy(laid[laid.length - 1]!.dir).multiplyScalar(radius);
      for (let i = 1; i < knots.length - 2; i++) {
        const k0 = knots[i - 1]!;
        const k1 = knots[i]!;
        const k2 = knots[i + 1]!;
        const k3 = knots[i + 2]!;
        const chord = Math.hypot(k2[0]! - k1[0]!, k2[1]! - k1[1]!);
        const samples = Math.max(2, Math.ceil(chord / 0.12));
        for (let j = 1; j <= samples; j++) {
          const t = j / samples;
          const [sig, x, liftRaw] = catmullRom(k0, k1, k2, k3, t);
          const lift = i === knots.length - 3 && j === samples ? 0 : Math.max(0, liftRaw);
          const dir = beside(sig, x, new THREE.Vector3());
          const pos = _a.copy(dir).multiplyScalar(radius + lift);
          s += pos.distanceTo(prevPos);
          prevPos.copy(pos);
          laid.push({ dir, lift, s });
          maxLift = Math.max(maxLift, lift);
        }
      }
      // (the last point of the curve is the spiral at σ1 itself)
      const end = laid[laid.length - 1]!;
      end.dir.copy(baseDir(sigma1, _b));
      end.lift = 0;
      const length = s - s0;
      ranges.push({ id: detour.id, s0, s1: s, sigma0, sigma1, delta: length - (sigma1 - sigma0), maxLift });
      offset += length - (sigma1 - sigma0);
      fromSigma = sigma1;
    }
    pushSpiral(fromSigma, baseLength);
    this.detours = ranges;
    this.lifted = ranges.some((r) => r.maxLift > 0);

    const total = laid[laid.length - 1]!.s;
    this.length = total;
    this.count = Math.floor(total / this.step) + 2;
    this.dirs = new Float32Array(this.count * 3);
    this.tans = new Float32Array(this.count * 3);
    this.lifts = new Float32Array(this.count);

    let li = 0;
    for (let k = 0; k < this.count; k++) {
      const s = Math.min(k * this.step, total);
      while (li < laid.length - 2 && laid[li + 1]!.s < s) li++;
      const p0 = laid[li]!;
      const p1 = laid[li + 1] ?? p0;
      const f = p1.s > p0.s ? clamp((s - p0.s) / (p1.s - p0.s), 0, 1) : 0;
      _a.copy(p0.dir).lerp(p1.dir, f).normalize();
      this.dirs[k * 3] = _a.x;
      this.dirs[k * 3 + 1] = _a.y;
      this.dirs[k * 3 + 2] = _a.z;
      this.lifts[k] = lerp(p0.lift, p1.lift, f);
    }
    for (let k = 0; k < this.count; k++) {
      const k0 = Math.max(0, k - 1);
      const k1 = Math.min(this.count - 1, k + 1);
      _a.set(this.dirs[k1 * 3]!, this.dirs[k1 * 3 + 1]!, this.dirs[k1 * 3 + 2]!);
      _b.set(this.dirs[k0 * 3]!, this.dirs[k0 * 3 + 1]!, this.dirs[k0 * 3 + 2]!);
      _a.sub(_b);
      _b.set(this.dirs[k * 3]!, this.dirs[k * 3 + 1]!, this.dirs[k * 3 + 2]!);
      _a.addScaledVector(_b, -_a.dot(_b)).normalize();
      this.tans[k * 3] = _a.x;
      this.tans[k * 3 + 1] = _a.y;
      this.tans[k * 3 + 2] = _a.z;
    }
  }

  private index(s: number): { i: number; f: number } {
    const u = clamp(s, 0, this.length) / this.step;
    const i = Math.min(this.count - 2, Math.floor(u));
    return { i, f: clamp(u - i, 0, 1) };
  }

  /** Arc length on the road of a place σ on the spiral as laid without detours (inside a detour's gap: its start). */
  roadS(sigma: number): number {
    let shift = 0;
    for (const d of this.detours) {
      if (sigma <= d.sigma0) break;
      if (sigma < d.sigma1) return d.s0;
      shift += d.delta;
    }
    return sigma + shift;
  }

  /** The place on the spiral as laid without detours of an arc length on the road (inside a detour: where it left). */
  sigmaOf(s: number): number {
    let shift = 0;
    for (const d of this.detours) {
      if (s <= d.s0) break;
      if (s < d.s1) return d.sigma0;
      shift += d.delta;
    }
    return s - shift;
  }

  /** The branch road at an arc length, if any. */
  detourAt(s: number): DetourRange | null {
    for (const d of this.detours) if (s >= d.s0 && s <= d.s1) return d;
    return null;
  }

  /** Metres the road is lifted off the ground at an arc length (0 on the planet). */
  liftAt(s: number): number {
    if (!this.lifted) return 0;
    const { i, f } = this.index(s);
    return lerp(this.lifts[i]!, this.lifts[i + 1]!, f);
  }

  dirAt(s: number, out: THREE.Vector3): THREE.Vector3 {
    const { i, f } = this.index(s);
    const d = this.dirs;
    return out.set(
      lerp(d[i * 3]!, d[i * 3 + 3]!, f),
      lerp(d[i * 3 + 1]!, d[i * 3 + 4]!, f),
      lerp(d[i * 3 + 2]!, d[i * 3 + 5]!, f),
    ).normalize();
  }

  frameAt(s: number, out: PathFrame = createFrame()): PathFrame {
    const { i, f } = this.index(s);
    const t = this.tans;
    this.dirAt(s, out.up);
    out.tangent.set(
      lerp(t[i * 3]!, t[i * 3 + 3]!, f),
      lerp(t[i * 3 + 1]!, t[i * 3 + 4]!, f),
      lerp(t[i * 3 + 2]!, t[i * 3 + 5]!, f),
    );
    out.tangent.addScaledVector(out.up, -out.tangent.dot(out.up)).normalize();
    out.right.crossVectors(out.tangent, out.up).normalize();
    const beyond = s - clamp(s, 0, this.length);
    if (beyond !== 0) {
      // Past either end of the road, continue along the great circle (scenery behind the start).
      const angle = beyond / this.radius;
      const c = Math.cos(angle);
      const sn = Math.sin(angle);
      _a.copy(out.up).multiplyScalar(c).addScaledVector(out.tangent, sn);
      _b.copy(out.tangent).multiplyScalar(c).addScaledVector(out.up, -sn);
      out.up.copy(_a).normalize();
      out.tangent.copy(_b).normalize();
    }
    out.pos.copy(out.up).multiplyScalar(this.radius + this.liftAt(s));
    return out;
  }

  /**
   * Frame at a lateral offset: the offset is a rotation about the path tangent. On a lifted stretch `h` is measured
   * from the road (as everywhere) and `x` in metres at its height.
   */
  localFrame(s: number, x: number, h: number, out: PathFrame = createFrame()): PathFrame {
    this.frameAt(s, out);
    const r = this.radius + this.liftAt(s);
    const theta = x / r;
    const c = Math.cos(theta);
    const sn = Math.sin(theta);
    _a.copy(out.up).multiplyScalar(c).addScaledVector(out.right, sn);
    _b.copy(out.right).multiplyScalar(c).addScaledVector(out.up, -sn);
    out.up.copy(_a).normalize();
    out.right.copy(_b).normalize();
    out.pos.copy(out.up).multiplyScalar(r + h);
    return out;
  }

  localToWorld(s: number, x: number, h: number, out: THREE.Vector3): THREE.Vector3 {
    this.localFrame(s, x, h, _frame);
    return out.copy(_frame.pos);
  }

  /** Orientation for an object standing at (s, x): +Y = surface normal, +Z faces back toward the incoming player. */
  quaternionAt(s: number, x: number, yawDeg: number, out: THREE.Quaternion): THREE.Quaternion {
    this.localFrame(s, x, 0, _frame);
    _a.copy(_frame.tangent).negate();
    _m.makeBasis(_frame.right, _frame.up, _a);
    out.setFromRotationMatrix(_m);
    if (yawDeg) out.multiply(_q.setFromAxisAngle(_yAxis, yawDeg * DEG));
    return out;
  }

  /**
   * Nearest arc length to a world position, searched around an optional hint. Where the road is lifted, a position's
   * height decides between stretches over one another (a direction alone, a unit vector, is matched on the ground).
   */
  nearestS(world: THREE.Vector3, hint?: number, window = 40): number {
    const r = world.length();
    _b.copy(world).normalize();
    const height = this.lifted && r > this.radius * 0.5;
    let lo = 0;
    let hi = this.count - 1;
    let stride = 8;
    if (hint !== undefined) {
      lo = Math.max(0, Math.floor((hint - window) / this.step));
      hi = Math.min(this.count - 1, Math.ceil((hint + window) / this.step));
      stride = 2;
    }
    const score = (k: number): number => {
      const d = this.dirs;
      const dot = d[k * 3]! * _b.x + d[k * 3 + 1]! * _b.y + d[k * 3 + 2]! * _b.z;
      if (!height) return dot;
      const dr = (r - this.radius - this.lifts[k]!) / this.radius;
      return dot - 0.5 * dr * dr;
    };
    let best = lo;
    let bestScore = -Infinity;
    for (let k = lo; k <= hi; k += stride) {
      const v = score(k);
      if (v > bestScore) { bestScore = v; best = k; }
    }
    const rlo = Math.max(0, best - stride);
    const rhi = Math.min(this.count - 1, best + stride);
    for (let k = rlo; k <= rhi; k++) {
      const v = score(k);
      if (v > bestScore) { bestScore = v; best = k; }
    }
    return best * this.step;
  }

  worldToLocal(world: THREE.Vector3, hint?: number): { s: number; x: number; h: number } {
    const s = this.nearestS(world, hint);
    this.frameAt(s, _frame);
    const r = this.radius + this.liftAt(s);
    _b.copy(world).normalize();
    const x = Math.atan2(_b.dot(_frame.right), _b.dot(_frame.up)) * r;
    return { s, x, h: world.length() - r };
  }

  /** Great-circle lateral distance from a unit direction to the path (coarse). */
  lateralDistance(dir: THREE.Vector3, hint?: number): { s: number; distance: number } {
    const s = this.nearestS(dir, hint, 60);
    this.dirAt(s, _a);
    return { s, distance: _a.angleTo(dir) * this.radius };
  }
}

/** Centripetal Catmull-Rom between p1 and p2 (t 0..1) of points [σ, x, lift]; the knots are spaced by σ, x only. */
function catmullRom(p0: number[], p1: number[], p2: number[], p3: number[], t: number): [number, number, number] {
  const knot = (a: number[], b: number[]): number => Math.max(1e-4, Math.sqrt(Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!)));
  const t0 = 0;
  const t1 = t0 + knot(p0, p1);
  const t2 = t1 + knot(p1, p2);
  const t3 = t2 + knot(p2, p3);
  const u = lerp(t1, t2, t);
  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const a1 = ((t1 - u) * p0[c]! + (u - t0) * p1[c]!) / (t1 - t0);
    const a2 = ((t2 - u) * p1[c]! + (u - t1) * p2[c]!) / (t2 - t1);
    const a3 = ((t3 - u) * p2[c]! + (u - t2) * p3[c]!) / (t3 - t2);
    const b1 = ((t2 - u) * a1 + (u - t0) * a2) / (t2 - t0);
    const b2 = ((t3 - u) * a2 + (u - t1) * a3) / (t3 - t1);
    out[c] = ((t2 - u) * b1 + (u - t1) * b2) / (t2 - t1);
  }
  return out;
}
