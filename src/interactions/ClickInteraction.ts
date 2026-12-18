import type * as THREE from 'three';
import type { InteractionStepConfig } from '../core/Config';
import { clamp } from '../core/math';
import type { PointerResult, RigHost, RigObject, StepRuntime } from './types';

/** Click: press the highlighted object once. */
export class ClickInteraction implements StepRuntime {
  readonly cfg: InteractionStepConfig;
  partial = 0;
  complete = false;
  readonly grabbing = false;
  private readonly rig: RigHost;

  constructor(cfg: InteractionStepConfig, rig: RigHost) {
    this.cfg = cfg;
    this.rig = rig;
  }

  begin(): void {
    this.partial = 0;
    this.complete = false;
  }

  accepts(obj: RigObject): boolean {
    return obj.id === this.rig.resolve(this.cfg.target) || (this.cfg.accept ?? []).some((id) => this.rig.resolve(id) === obj.id);
  }

  pointerDown(obj: RigObject): PointerResult {
    if (this.complete || !this.accepts(obj)) return 'reject';
    this.complete = true;
    this.partial = 1;
    this.rig.sound('click');
    return 'click';
  }

  drag(): void { /* not draggable */ }
  pointerUp(): void { /* completes on press */ }
  update(): void { /* instant */ }
}

/** Hold: keep the mouse pressed on the object until the hold time fills (eat, sweep, confirm…). */
export class HoldInteraction implements StepRuntime {
  readonly cfg: InteractionStepConfig;
  readonly capturesPointer = false;
  partial = 0;
  complete = false;
  grabbing = false;
  private readonly rig: RigHost;
  private holdTime = 1;
  private soundAcc = 0;

  constructor(cfg: InteractionStepConfig, rig: RigHost) {
    this.cfg = cfg;
    this.rig = rig;
  }

  begin(): void {
    this.partial = 0;
    this.complete = false;
    this.grabbing = false;
    const base = this.rig.cycleValue(this.cfg.holdTime, 1.2);
    const r = this.rig.rhythm();
    this.holdTime = Math.max(0.25, base * Math.pow(r.holdDecay, this.rig.cycle) * r.effort);
  }

  accepts(obj: RigObject): boolean {
    return obj.id === this.rig.resolve(this.cfg.target);
  }

  pointerDown(obj: RigObject, _ray: THREE.Ray | null): PointerResult {
    if (this.complete || !this.accepts(obj)) return 'reject';
    this.grabbing = true;
    return 'grab';
  }

  drag(_dx: number, _dy: number, _ray: THREE.Ray | null): void { /* holding only */ }

  pointerUp(): void {
    this.grabbing = false;
  }

  update(dt: number): void {
    if (!this.grabbing || this.complete) return;
    this.partial = clamp(this.partial + dt / this.holdTime, 0, 1);
    this.soundAcc += dt;
    if (this.soundAcc > 0.35) {
      this.soundAcc = 0;
      this.rig.sound(this.cfg.sound ?? 'hold');
    }
    const target = this.rig.get(this.rig.resolve(this.cfg.target));
    if (target) target.squash = Math.sin(this.partial * Math.PI * 6) * 0.08;
    if (this.partial >= 1) {
      this.complete = true;
      this.grabbing = false;
      if (target) target.squash = 0;
    }
  }
}
