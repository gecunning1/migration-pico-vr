import type * as THREE from 'three';
import type { InteractionStepConfig } from '../core/Config';
import { clamp } from '../core/math';
import type { PointerResult, RigHost, RigObject, StepRuntime } from './types';

/**
 * Rotate: hold the object and sweep the mouse back and forth. Every sweep
 * twists it further; `during` morphs (shrink one object, grow another, applied
 * by the rig) follow the accumulated turn. Repeated cycles need fewer turns,
 * so the action settles into a rhythm.
 */
export class RotateInteraction implements StepRuntime {
  readonly cfg: InteractionStepConfig;
  partial = 0;
  complete = false;
  grabbing = false;
  private readonly rig: RigHost;
  private angle = 0;
  private needed = Math.PI * 2;
  private soundAcc = 0;

  constructor(cfg: InteractionStepConfig, rig: RigHost) {
    this.cfg = cfg;
    this.rig = rig;
  }

  begin(): void {
    const r = this.rig.rhythm();
    const turns = Math.max(r.minTurns, this.rig.cycleValue(this.cfg.turns, 1) * Math.pow(r.turnsDecay, this.rig.cycle) * r.effort);
    this.needed = turns * Math.PI * 2;
    this.angle = 0;
    this.partial = 0;
    this.complete = false;
    this.grabbing = false;
  }

  private participants(): RigObject[] {
    const ids = [this.cfg.target, ...(this.cfg.during ?? []).map((d) => d.shrink ?? d.grow)];
    return ids.map((id) => this.rig.get(this.rig.resolve(id))).filter((o): o is RigObject => Boolean(o));
  }

  accepts(obj: RigObject): boolean {
    return this.participants().some((p) => p.id === obj.id);
  }

  pointerDown(obj: RigObject, _ray: THREE.Ray | null): PointerResult {
    if (this.complete || !this.accepts(obj)) return 'reject';
    this.grabbing = true;
    return 'grab';
  }

  drag(dx: number, dy: number, _ray: THREE.Ray | null): void {
    if (!this.grabbing || this.complete) return;
    // (back and forth either way counts the same, V18: "前后移动鼠标" as well as from side to side)
    const along = Math.abs(dx) >= Math.abs(dy) ? dx : dy;
    this.twist(Math.hypot(dx, dy) * 0.0105, along >= 0 ? 1 : -1);
  }

  /** Wheel or Q / E: each notch twists like a short sweep. */
  nudge(amount: number): void {
    if (this.complete) return;
    this.twist(Math.abs(amount) * 0.9, amount >= 0 ? 1 : -1);
  }

  private twist(delta: number, sign: number): void {
    this.angle += delta;
    const signed = sign * delta;
    const main = this.rig.get(this.rig.resolve(this.cfg.target));
    if (main) main.spin += signed;
    this.partial = clamp(this.angle / this.needed, 0, 1);
    this.soundAcc += delta;
    if (this.soundAcc > 1.1) {
      this.soundAcc = 0;
      this.rig.sound(this.cfg.sound ?? 'pleat');
    }
    if (this.partial >= 1) {
      this.complete = true;
      this.grabbing = false;
    }
  }

  pointerUp(): void {
    this.grabbing = false;
  }

  update(): void { /* driven by pointer input */ }
}
