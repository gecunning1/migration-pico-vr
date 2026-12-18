import * as THREE from 'three';
import type { InteractionStepConfig, LookConfig } from '../core/Config';
import { clamp, DEG } from '../core/math';
import type { PointerResult, RigHost, RigObject, StepRuntime } from './types';

const _fwd = new THREE.Vector3();
const _eye = new THREE.Vector3();
const _to = new THREE.Vector3();
const _at = new THREE.Vector3();
const _up = new THREE.Vector3();

/**
 * V21: whether the eyes look as a look asks (LookConfig): raised at least `pitch` degrees above the horizon (`up`: the
 * ground's up where the player stands), and/or within `within` degrees of the world point `at`.
 */
export function looking(camera: THREE.Camera, up: THREE.Vector3, look: LookConfig, at: THREE.Vector3 | null): boolean {
  camera.getWorldDirection(_fwd);
  if (look.pitch !== undefined && Math.asin(clamp(_fwd.dot(up), -1, 1)) < look.pitch * DEG) return false;
  if (at) {
    camera.getWorldPosition(_eye);
    _to.copy(at).sub(_eye);
    if (_to.lengthSq() > 1e-6 && _to.normalize().dot(_fwd) < Math.cos((look.within ?? 40) * DEG)) return false;
  }
  return true;
}

/**
 * A look held for a moment, to take something in before the work goes on (V21, the user: "在关闭电脑前，强制加入一个
 * 抬头看看的交互，才能关闭电脑"): nothing to press; the eyes raised (or turned to `look.at`) for `holdTime` seconds
 * (default 1). A look that wanders off loses what it had built up, slowly. Nothing of the rig lights up meanwhile.
 */
export class LookInteraction implements StepRuntime {
  readonly cfg: InteractionStepConfig;
  readonly grabbing = false;
  readonly capturesPointer = false;
  partial = 0;
  complete = false;
  private readonly rig: RigHost;
  private holdTime = 1;

  constructor(cfg: InteractionStepConfig, rig: RigHost) {
    this.cfg = cfg;
    this.rig = rig;
  }

  begin(): void {
    this.partial = 0;
    this.complete = false;
    this.holdTime = Math.max(0.3, this.rig.cycleValue(this.cfg.holdTime, 1));
  }

  accepts(_obj: RigObject): boolean {
    return false;
  }

  pointerDown(): PointerResult {
    return 'reject';
  }

  drag(): void { /* nothing to drag */ }
  pointerUp(): void { /* nothing held */ }

  update(dt: number): void {
    if (this.complete) return;
    const look = this.cfg.look ?? {};
    const at = look.at ? this.rig.rigPosition(look.at[0] ?? 0, look.at[1] ?? 0, look.at[2] ?? 1.6, _at) : null;
    const camera = this.rig.camera;
    // (the ground's up under the eyes: the planet's centre is the world's origin)
    const up = camera.getWorldPosition(_up).normalize();
    const on = looking(camera, up, look, at);
    this.partial = clamp(this.partial + (on ? dt / this.holdTime : -dt / (this.holdTime * 3)), 0, 1);
    if (this.partial >= 1) {
      this.complete = true;
      this.rig.sound(this.cfg.sound ?? 'ping');
    }
  }
}
