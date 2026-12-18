import * as THREE from 'three';
import type { InteractionStepConfig } from '../core/Config';
import { clamp, DEG } from '../core/math';
import type { PointerResult, RigHost, RigObject, StepRuntime } from './types';

const _axis = new THREE.Vector3();
const _toCam = new THREE.Vector3();
const _at = new THREE.Vector3();

function shortestDelta(from: number, to: number): number {
  let d = (to - from) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

/**
 * Align: turn an object (a map, a signpost, a dial) with horizontal mouse
 * motion until it points the right way. Progress follows how close it is to
 * the target angle, and the step completes once it rests inside the
 * tolerance. Start and target angles can differ per cycle.
 */
export class AlignInteraction implements StepRuntime {
  readonly cfg: InteractionStepConfig;
  partial = 0;
  complete = false;
  grabbing = false;
  private readonly rig: RigHost;
  private angle = 0;
  private targetAngle = 0;
  private startErr = 90;
  private settle = 0;
  private tickAcc = 0;

  constructor(cfg: InteractionStepConfig, rig: RigHost) {
    this.cfg = cfg;
    this.rig = rig;
  }

  private target(): RigObject | undefined {
    return this.rig.get(this.rig.resolve(this.cfg.target));
  }

  private apply(): void {
    const obj = this.target();
    if (!obj) return;
    const rad = this.angle * DEG;
    if (this.cfg.axis === 'x') obj.tilt = rad;
    else if (this.cfg.axis === 'z') obj.roll = rad;
    else obj.spin = rad;
  }

  begin(): void {
    this.angle = this.rig.cycleValue(this.cfg.startAngle, 60);
    this.targetAngle = this.rig.cycleValue(this.cfg.targetAngle, 0);
    this.startErr = Math.max(10, Math.abs(shortestDelta(this.angle, this.targetAngle)));
    this.partial = 0;
    this.complete = false;
    this.grabbing = false;
    this.settle = 0;
    this.apply();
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

  drag(dx: number, dy: number): void {
    if (!this.grabbing || this.complete) return;
    const sens = this.cfg.sensitivity ?? 0.35;
    let turn = (this.cfg.axis === 'x' ? -dy : dx) * sens;
    // A dial faced to the player turns clockwise as the mouse goes right, like a real knob under the hand (V18: D16's
    // turned the other way). Its roll turns counter-clockwise about its own +z, so it goes back when +z faces the eye.
    const obj = this.cfg.axis === 'z' ? this.target() : undefined;
    if (obj) {
      obj.object.getWorldDirection(_axis);
      this.rig.camera.getWorldPosition(_toCam).sub(obj.object.getWorldPosition(_at));
      if (_axis.dot(_toCam) > 0) turn = -turn;
    }
    this.turnBy(turn);
  }

  /** Wheel or Q / E: 12° per notch, signed (scroll the other way to turn back); it locks in once it points the right way. */
  nudge(amount: number): void {
    if (this.complete) return;
    this.turnBy(amount * 12);
    if (Math.abs(shortestDelta(this.angle, this.targetAngle)) <= (this.cfg.tolerance ?? 8)) this.finish();
  }

  private turnBy(delta: number): void {
    this.angle += delta;
    this.apply();
    const err = Math.abs(shortestDelta(this.angle, this.targetAngle));
    this.partial = clamp(1 - err / this.startErr, 0, 0.97);
    this.tickAcc += Math.abs(delta);
    if (this.tickAcc > 12) {
      this.tickAcc = 0;
      this.rig.sound('tick');
    }
  }

  private finish(): void {
    this.complete = true;
    this.grabbing = false;
    this.partial = 1;
    this.angle = this.targetAngle;
    this.apply();
    this.rig.sound('snap');
  }

  pointerUp(): void {
    if (!this.grabbing) return;
    this.grabbing = false;
    if (Math.abs(shortestDelta(this.angle, this.targetAngle)) <= (this.cfg.tolerance ?? 8)) this.finish();
  }

  update(dt: number): void {
    if (this.complete) return;
    const inside = Math.abs(shortestDelta(this.angle, this.targetAngle)) <= (this.cfg.tolerance ?? 8);
    this.settle = inside ? this.settle + dt : 0;
    if (inside && this.settle > 0.3) this.finish();
  }
}
