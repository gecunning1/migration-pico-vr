import * as THREE from 'three';
import type { InteractionStepConfig } from '../core/Config';
import { clamp } from '../core/math';
import type { PointerResult, RigHost, RigObject, StepRuntime } from './types';

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _la = new THREE.Vector3();
const _lb = new THREE.Vector3();
const _pa = new THREE.Vector3();
const _pb = new THREE.Vector3();
const _seg = new THREE.Vector3();
const _w = new THREE.Vector3();

/** Parameter t on segment AB closest to a ray. */
function closestOnSegment(ray: THREE.Ray, a: THREE.Vector3, b: THREE.Vector3): number {
  _seg.copy(b).sub(a);
  const d1 = ray.direction;
  _w.copy(ray.origin).sub(a);
  const aa = _seg.dot(_seg);
  const bb = _seg.dot(d1);
  const cc = d1.dot(d1);
  const dd = _seg.dot(_w);
  const ee = d1.dot(_w);
  const denom = aa * cc - bb * bb;
  if (Math.abs(denom) < 1e-8 || aa < 1e-10) return 0;
  return clamp((dd * cc - bb * ee) / denom, 0, 1);
}

/**
 * Slide: pull an object along a fixed track — swiping an e-ticket, sliding a
 * route marker, drawing a rope taut. Progress is the position on the track.
 */
export class SlideInteraction implements StepRuntime {
  readonly cfg: InteractionStepConfig;
  partial = 0;
  complete = false;
  grabbing = false;
  private readonly rig: RigHost;
  private t = 0;

  constructor(cfg: InteractionStepConfig, rig: RigHost) {
    this.cfg = cfg;
    this.rig = rig;
  }

  private target(): RigObject | undefined {
    return this.rig.get(this.rig.resolve(this.cfg.target));
  }

  private trackLocal(): boolean {
    const track = this.cfg.track;
    const p0 = track?.[0];
    const p1 = track?.[1];
    if (!p0 || !p1) return false;
    let bs = 0;
    let bx = 0;
    let bh = 0;
    if (this.cfg.trackRelative) {
      const target = this.target();
      if (!target) return false;
      bs = target.cfg.s;
      bx = target.cfg.x;
      bh = target.cfg.h ?? 0;
    }
    this.rig.rigPosition(bs + (p0[0] ?? 0), bx + (p0[1] ?? 0), bh + (p0[2] ?? 0), _la);
    this.rig.rigPosition(bs + (p1[0] ?? 0), bx + (p1[1] ?? 0), bh + (p1[2] ?? 0), _lb);
    return true;
  }

  private place(): void {
    const obj = this.target();
    if (!obj || !this.trackLocal()) return;
    obj.object.position.lerpVectors(_la, _lb, this.t);
  }

  begin(): void {
    this.t = 0;
    this.partial = 0;
    this.complete = false;
    this.grabbing = false;
    this.place();
  }

  accepts(obj: RigObject): boolean {
    return obj.id === this.rig.resolve(this.cfg.target);
  }

  pointerDown(obj: RigObject, _ray: THREE.Ray | null): PointerResult {
    if (this.complete || !this.accepts(obj)) return 'reject';
    this.grabbing = true;
    this.rig.sound('pick');
    return 'grab';
  }

  drag(dx: number, dy: number, ray: THREE.Ray | null): void {
    if (!this.grabbing || this.complete) return;
    const obj = this.target();
    if (!obj || !obj.object.parent || !this.trackLocal()) return;
    const parent = obj.object.parent;
    _a.copy(_la);
    _b.copy(_lb);
    parent.localToWorld(_a);
    parent.localToWorld(_b);
    // Hand-held: in Desktop a press anywhere uses relative deltas; in VR (6DoF controller ray aimed at the prop
    // held in the off-hand) also allow direct 3D segment projection whenever the ray passes near the track.
    if (ray && this.rig.anchor !== 'hand') {
      this.t = Math.max(this.t - 0.25, Math.min(1, closestOnSegment(ray, _a, _b)));
    } else if (ray && Math.abs(dx) + Math.abs(dy) < 0.5) {
      const candidate = closestOnSegment(ray, _a, _b);
      _pa.lerpVectors(_a, _b, candidate);
      if (ray.distanceToPoint(_pa) < 0.3) {
        this.t = Math.max(this.t - 0.25, Math.min(1, candidate));
      }
    } else {
      const cam = this.rig.camera;
      _pa.copy(_a).project(cam);
      _pb.copy(_b).project(cam);
      const sx = (_pb.x - _pa.x) * window.innerWidth * 0.5;
      const sy = -(_pb.y - _pa.y) * window.innerHeight * 0.5;
      const len2 = sx * sx + sy * sy;
      if (len2 > 1) this.t = clamp(this.t + (dx * sx + dy * sy) / len2, 0, 1);
    }
    this.advanceTo(this.t);
  }

  private advanceTo(t: number): void {
    this.t = t;
    this.partial = clamp(this.t, 0, 0.97);
    this.place();
    if (this.t >= 0.96) {
      this.t = 1;
      this.place();
      this.complete = true;
      this.grabbing = false;
      this.partial = 1;
      this.rig.sound('snap');
    }
  }

  /** Wheel or Q / E: every notch pulls the object a third of the way along its track. */
  nudge(amount: number): void {
    if (this.complete) return;
    this.advanceTo(clamp(this.t + Math.abs(amount) * 0.34, 0, 1));
  }

  gestureAxis(out: THREE.Vector3): boolean {
    const obj = this.target();
    if (!obj || !obj.object.parent || !this.trackLocal()) return false;
    _a.copy(_la);
    _b.copy(_lb);
    obj.object.parent.localToWorld(_a);
    obj.object.parent.localToWorld(_b);
    out.copy(_b).sub(_a);
    return out.lengthSq() > 1e-10;
  }

  pointerUp(): void {
    if (!this.grabbing) return;
    this.grabbing = false;
    if (!this.complete && this.cfg.springBack) {
      this.t = 0;
      this.partial = 0;
      this.place();
    }
  }

  update(): void { /* driven by pointer input */ }
}
