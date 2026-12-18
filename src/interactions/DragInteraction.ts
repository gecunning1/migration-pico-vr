import * as THREE from 'three';
import type { InteractionStepConfig } from '../core/Config';
import { clamp } from '../core/math';
import type { PointerResult, RigHost, RigObject, StepRuntime } from './types';

const _plane = new THREE.Plane();
const _hit = new THREE.Vector3();
const _right = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _d = new THREE.Vector3();
const _off = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _home = new THREE.Vector3();
const _dest = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _up = new THREE.Vector3();
const _cam = new THREE.Vector3();

/**
 * Drag: grab an object and move it across the work surface onto a target.
 * Works in world space so the rig may be placed on the road, carried in front
 * of the player, or held in the hand. With pointer lock the object follows the
 * crosshair while the player turns to look at the destination (aiming at it
 * drops it in); with a free cursor it follows the cursor ray.
 */
export class DragInteraction implements StepRuntime {
  readonly cfg: InteractionStepConfig;
  readonly followsView = true;
  partial = 0;
  complete = false;
  grabbing = false;
  private readonly rig: RigHost;
  private startDist = 1;
  private vrCarryDepth: number | null = null;
  private readonly vrCarryOffset = new THREE.Vector3();

  constructor(cfg: InteractionStepConfig, rig: RigHost) {
    this.cfg = cfg;
    this.rig = rig;
  }

  private target(): RigObject | undefined {
    return this.rig.get(this.rig.resolve(this.cfg.target));
  }

  private dest(): RigObject | undefined {
    return this.rig.get(this.rig.resolve(this.cfg.to));
  }

  private homeWorld(obj: RigObject, out: THREE.Vector3): THREE.Vector3 {
    out.copy(obj.homePos);
    return obj.object.parent ? obj.object.parent.localToWorld(out) : out;
  }

  /** Work-surface normal at the dragged object: the planet normal on the road (rigs can span many metres), the rig's up otherwise. */
  private surfaceUp(home: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
    return this.rig.anchor === 'world' ? out.copy(home).normalize() : out.copy(this.rig.up);
  }

  private horizontalDistance(a: THREE.Vector3, b: THREE.Vector3, up: THREE.Vector3): number {
    _d.copy(b).sub(a);
    _d.addScaledVector(up, -_d.dot(up));
    return _d.length();
  }

  private measureStart(): void {
    const target = this.target();
    const dest = this.dest();
    if (!target || !dest) return;
    this.homeWorld(target, _home);
    this.startDist = Math.max(0.15, this.horizontalDistance(_home, dest.object.getWorldPosition(_dest), this.surfaceUp(_home, _up)));
  }

  begin(): void {
    this.partial = 0;
    this.complete = false;
    this.grabbing = false;
    this.vrCarryDepth = null;
    this.measureStart();
  }

  /** Where it goes, from where it is (the hand prompt's arrow, V18). */
  gestureAxis(out: THREE.Vector3): boolean {
    const target = this.target();
    const dest = this.dest();
    if (!target || !dest) return false;
    dest.object.getWorldPosition(out).sub(target.object.getWorldPosition(_pos));
    return out.lengthSq() > 1e-8;
  }

  accepts(obj: RigObject): boolean {
    return obj.id === this.rig.resolve(this.cfg.target);
  }

  pointerDown(obj: RigObject, ray: THREE.Ray | null, fromVR = false): PointerResult {
    if (this.complete || !this.accepts(obj)) return 'reject';
    this.vrCarryDepth = null;
    if (fromVR && ray && this.cfg.vrCarryRadius) {
      obj.object.getWorldPosition(_pos);
      this.vrCarryDepth = Math.max(0.15, _d.copy(_pos).sub(ray.origin).dot(ray.direction));
      this.vrCarryOffset.copy(_pos).sub(ray.at(this.vrCarryDepth, _hit));
    }
    this.grabbing = true;
    this.rig.sound('pick');
    this.measureStart();
    return 'grab';
  }

  drag(dx: number, dy: number, ray: THREE.Ray | null): void {
    if (!this.grabbing || this.complete) return;
    const target = this.target();
    const dest = this.dest();
    if (!target || !dest || !target.object.parent) return;
    const parent = target.object.parent;
    this.homeWorld(target, _home);
    const up = this.surfaceUp(_home, _up);
    _home.addScaledVector(up, 0.07);
    _plane.setFromNormalAndCoplanarPoint(up, _home);
    target.object.getWorldPosition(_pos);
    if (ray && this.vrCarryDepth !== null) {
      ray.at(this.vrCarryDepth, _pos).add(this.vrCarryOffset);
    } else if (ray && ray.intersectPlane(_plane, _hit)) {
      _pos.copy(_hit);
    } else {
      const cam = this.rig.camera;
      _right.setFromMatrixColumn(cam.matrixWorld, 0);
      _right.addScaledVector(up, -_right.dot(up)).normalize();
      _fwd.crossVectors(up, _right).normalize();
      const k = 0.0021 * Math.max(0.5, cam.getWorldPosition(_cam).distanceTo(_pos));
      _pos.addScaledVector(_right, dx * k).addScaledVector(_fwd, -dy * k);
      _plane.projectPoint(_pos, _pos);
    }
    const destW = dest.object.getWorldPosition(_dest);
    // Keep the dragged object near the line between its home and the destination.
    const maxR = this.horizontalDistance(_home, destW, up) * 0.5 + (this.rig.anchor === 'hand' ? 0.25 : 0.9);
    _mid.copy(_home).add(destW).multiplyScalar(0.5);
    _off.copy(_pos).sub(_mid);
    _off.addScaledVector(up, -_off.dot(up));
    if (_off.length() > maxR) _pos.sub(_off.setLength(_off.length() - maxR));
    target.object.position.copy(parent.worldToLocal(_hit.copy(_pos)));

    const dist = this.vrCarryDepth === null ? this.horizontalDistance(_pos, destW, up) : _pos.distanceTo(destW);
    this.partial = clamp(1 - dist / this.startDist, 0, 0.95);
    const snap = (this.cfg.snapRadius ?? 0.16) + this.rig.rhythm().snapGrow * this.rig.cycle;
    // Pointing straight at the destination also counts: a low or distant target is hard to reach on the drag plane.
    const aimed = ray ? ray.distanceToPoint(destW) : Infinity;
    if (dist < snap || aimed < snap) {
      this.complete = true;
      this.grabbing = false;
      this.vrCarryDepth = null;
      this.partial = 1;
      destW.addScaledVector(up, 0.04);
      this.rig.moveTo(target, parent.worldToLocal(destW.clone()), 0.12);
      this.rig.sound('snap');
    }
  }

  pointerUp(): void {
    if (!this.grabbing) return;
    this.grabbing = false;
    this.vrCarryDepth = null;
    if (!this.complete) {
      this.partial = 0;
      const target = this.target();
      if (target) this.rig.returnHome(target);
    }
  }

  update(): void { /* driven by pointer input */ }
}
