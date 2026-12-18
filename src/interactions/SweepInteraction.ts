import * as THREE from 'three';
import type { InteractionStepConfig } from '../core/Config';
import { clamp } from '../core/math';
import type { PointerResult, RigHost, RigObject, StepRuntime } from './types';
import { t } from '../i18n';

interface Pile {
  obj: RigObject;
  /** 1 = untouched, 0 = swept away. */
  left: number;
  dust: number;
}

const _cam = new THREE.Vector3();
const _up = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _v = new THREE.Vector3();
const _head = new THREE.Vector3();
const _hand = new THREE.Vector3();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _w = new THREE.Vector3();

/**
 * Sweep: click the broom to pick it up, then walk about the yard with it. The broom is held in front of
 * the player (drawn over the world like other hand-held things) and swings as they walk; every pile the
 * broom head passes close to is swept away in a puff of dust. Done when no pile is left; the broom goes
 * back to where it stood.
 */
export class SweepInteraction implements StepRuntime {
  readonly cfg: InteractionStepConfig;
  /** Looking around stays free: the work is walking, not dragging. */
  readonly capturesPointer = false;
  partial = 0;
  complete = false;
  grabbing = false;
  private readonly rig: RigHost;
  private piles: Pile[] = [];
  private held: RigObject | null = null;
  private home: THREE.Object3D | null = null;
  private readonly holder = new THREE.Group();
  private phase = 0;
  private lastSign = 1;
  private readonly lastCam = new THREE.Vector3();
  private hasLast = false;

  constructor(cfg: InteractionStepConfig, rig: RigHost) {
    this.cfg = cfg;
    this.rig = rig;
    this.holder.name = 'sweep:hand';
  }

  begin(): void {
    this.complete = false;
    this.partial = 0;
    this.piles = (this.cfg.piles ?? []).map((id) => this.rig.get(id)).filter((o): o is RigObject => Boolean(o)).map((obj) => ({ obj, left: 1, dust: 0 }));
    for (const p of this.piles) {
      p.obj.morph = 1;
      if (!p.obj.shown) this.rig.setShown(p.obj, true, true);
    }
  }

  private get broom(): RigObject | undefined {
    return this.rig.get(this.cfg.target);
  }

  accepts(obj: RigObject): boolean {
    if (this.complete) return false;
    if (!this.held) return obj.id === this.rig.resolve(this.cfg.target);
    return this.piles.some((p) => p.obj === obj && p.left > 0);
  }

  pointerDown(obj: RigObject): PointerResult {
    if (this.complete || !this.accepts(obj)) return 'reject';
    if (!this.held) this.pickUp(obj);
    return 'click';
  }

  drag(): void { /* the broom follows the player, not the mouse */ }

  pointerUp(): void { /* nothing held by the button */ }

  /** Remaining piles for the on-screen hint. */
  hintText(): string | null {
    if (!this.held || this.complete) return null;
    const left = this.piles.filter((p) => p.left > 0).length;
    return t(this.cfg.sweepHint ?? '带着扫帚走过落叶（还剩 {left} 堆）', { left });
  }

  /** World positions of the piles still lying (playtest probes). */
  remaining(): THREE.Vector3[] {
    return this.piles.filter((p) => p.left > 0).map((p) => p.obj.object.getWorldPosition(new THREE.Vector3()));
  }

  get holding(): boolean {
    return this.held !== null;
  }

  private pickUp(obj: RigObject): void {
    this.held = obj;
    this.home = obj.object.parent;
    this.rig.handScene.add(this.holder);
    this.holder.add(obj.object);
    obj.pose = new THREE.Quaternion();
    // Smaller in the hand overlay so the whole tool fits the lower right of the view.
    obj.morph = 0.78;
    obj.collider.scale.setScalar(1e-4);
    this.hasLast = false;
    this.rig.sound('pick');
  }

  private putBack(): void {
    const obj = this.held;
    if (!obj) return;
    this.held = null;
    (this.home ?? this.holder.parent)?.add(obj.object);
    obj.object.position.copy(obj.homePos);
    obj.pose = null;
    obj.morph = 1;
    obj.collider.scale.setScalar(1);
    this.holder.parent?.remove(this.holder);
  }

  update(dt: number): void {
    if (this.complete || !this.held) return;
    const camera = this.rig.camera;
    camera.getWorldPosition(_cam);
    _up.copy(_cam).normalize();
    camera.getWorldDirection(_fwd);
    _fwd.addScaledVector(_up, -_fwd.dot(_up));
    if (_fwd.lengthSq() < 1e-6) return;
    _fwd.normalize();
    _right.crossVectors(_fwd, _up).normalize();

    // The broom swings with every step (and a little while standing).
    let moved = 0;
    if (this.hasLast) {
      _v.copy(_cam).sub(this.lastCam);
      moved = _v.addScaledVector(_up, -_v.dot(_up)).length();
    }
    this.lastCam.copy(_cam);
    this.hasLast = true;
    this.phase += moved * 3.4 + dt * 0.9;
    const swing = Math.sin(this.phase);
    if (moved > 0.004 && Math.sign(swing) !== this.lastSign) {
      this.lastSign = Math.sign(swing);
      this.rig.sound('wipe');
    }

    // Where the bristles touch the ground: about a metre ahead, sweeping side to side.
    const reach = 0.95;
    const radius = this.cfg.radius ?? 1.0;
    let swept = 0;
    let done = 0;
    for (const p of this.piles) {
      if (p.left <= 0) {
        done++;
        continue;
      }
      p.obj.object.getWorldPosition(_w);
      _v.copy(_w).sub(_cam);
      _v.addScaledVector(_up, -_v.dot(_up));
      _v.addScaledVector(_fwd, -reach).addScaledVector(_right, -swing * 0.3);
      if (_v.length() < radius) {
        p.left = Math.max(0, p.left - dt / 0.38);
        p.obj.morph = Math.max(0.001, 0.25 + 0.75 * p.left);
        p.dust -= dt;
        if (p.dust <= 0) {
          p.dust = 0.16;
          this.rig.burst(_w.addScaledVector(_up, 0.15), 'steam', 2);
        }
        if (p.left <= 0) {
          this.rig.setShown(p.obj, false);
          this.rig.burst(p.obj.object.getWorldPosition(_w), 'sparkle', 10);
          this.rig.sound('plop');
          done++;
          continue;
        }
      }
      swept += 1 - p.left;
    }
    const total = Math.max(1, this.piles.length);
    this.partial = clamp((done + swept) / total, 0, 0.999);
    this.pose(swing);
    if (done >= this.piles.length) {
      this.complete = true;
      this.partial = 1;
      this.putBack();
    }
  }

  /** Hold the broom in camera space: bristles low ahead, the handle rising to the right hand. */
  private pose(swing: number): void {
    const obj = this.held;
    if (!obj) return;
    const camera = this.rig.camera;
    camera.updateMatrixWorld();
    this.holder.position.setFromMatrixPosition(camera.matrixWorld);
    this.holder.quaternion.setFromRotationMatrix(_m.extractRotation(camera.matrixWorld));
    _head.set(0.02 + swing * 0.24, -0.5, -1.12);
    _hand.set(0.3, 0.0, -0.34);
    _y.copy(_hand).sub(_head).normalize();
    _z.set(0, 0, 1).addScaledVector(_y, -_y.z).normalize();
    _x.crossVectors(_y, _z).normalize();
    obj.pose!.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
    obj.object.position.copy(_head);
  }

  dispose(): void {
    this.putBack();
    this.piles = [];
    this.complete = false;
    this.partial = 0;
  }
}
