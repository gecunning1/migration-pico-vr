import * as THREE from 'three';
import type { EffectConfig } from '../core/Config';
import { clamp, DEG, easeOutBack, hashString, mulberry32, smoothstep } from '../core/math';
import { orderedTargets } from './ModelReplace';
import { effectLinear, effectT, tagOf, untilFactor, type MemoryEffect, type NodeContext, type PlacedRuntime } from './types';

const _v = new THREE.Vector3();

/**
 * Appear: tagged objects grow (or rise from the ground, or with a negative `rise` come down from above) one after
 * another as the memory deepens — school buildings, freshmen, a past street behind glass, containers set down.
 * With `axis` they only grow along the road (`s`) or upward (`h`), so ruled
 * lines and sheets extend forward from their near end. Before the window
 * they are hidden; with `until` they fade away again.
 */
export class AppearEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  private readonly ctx: NodeContext;
  private readonly entries: Array<{ t: PlacedRuntime; order: number }>;

  constructor(cfg: EffectConfig, ctx: NodeContext) {
    this.cfg = cfg;
    this.ctx = ctx;
    const rng = mulberry32(cfg.seed ?? hashString(`${ctx.id}:appear:${cfg.targets}`));
    this.entries = orderedTargets(ctx, ctx.objectsByTag(tagOf(cfg.targets)), cfg.order ?? 'near', rng);
  }

  apply(progress: number): void {
    const t = effectLinear(this.cfg, progress);
    const n = this.entries.length;
    const spread = n > 1 ? 1.2 : 0;
    const rise = this.cfg.rise ?? 0;
    const axis = this.cfg.axis;
    // (taken away again: what has gone half way no longer blocks the way — at the end of its `until`, or as the memory
    // winds back once it is done, V22: D04's partition shrinking away with the rooms round it)
    const state = this.ctx.state;
    const leaving = untilFactor(this.cfg, progress) < 1 || state === 'data' || state === 'complete' || state === 'passed';
    for (const e of this.entries) {
      const local = clamp(t * (1 + spread) - e.order * spread, 0, 1);
      if (leaving) e.t.fxClear = Math.max(e.t.fxClear ?? 0, 1 - local);
      if (rise !== 0) {
        // (a negative rise lowers them into place from above: containers set down by a crane)
        const k = local <= 0 ? 0 : 1 - Math.pow(1 - local, 3);
        e.t.fxShift.h -= rise * (1 - k);
        if (local <= 0) e.t.fxVisible = false;
      } else if (axis) {
        const k = local <= 0 ? 0 : 1 - Math.pow(1 - local, 2);
        if (axis === 's') e.t.fxScale.z *= Math.max(0.0001, k);
        else e.t.fxScale.y *= Math.max(0.0001, k);
        if (k < 0.005) e.t.fxVisible = false;
      } else {
        const k = local <= 0 ? 0 : easeOutBack(local, 1.6);
        e.t.fxScale.multiplyScalar(Math.max(0.0001, k));
        if (k < 0.01) e.t.fxVisible = false;
      }
    }
  }

  collectPositions(tag: string, out: THREE.Vector3[]): void {
    if (!(this.cfg.tags ?? []).includes(tag)) return;
    for (const e of this.entries) {
      if (!e.t.object.visible) continue;
      const p = e.t.object.getWorldPosition(new THREE.Vector3());
      out.push(p.addScaledVector(_v.copy(p).normalize(), 1.2));
    }
  }

  dispose(): void { /* nothing owned */ }
}

/** Shift: tagged objects move along the road, sideways or up (walls receding, cities approaching). */
export class ShiftEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  private readonly entries: Array<{ t: PlacedRuntime; order: number }>;

  constructor(cfg: EffectConfig, ctx: NodeContext) {
    this.cfg = cfg;
    const rng = mulberry32(cfg.seed ?? hashString(`${ctx.id}:shift:${cfg.targets}`));
    this.entries = orderedTargets(ctx, ctx.objectsByTag(tagOf(cfg.targets)), cfg.order ?? 'index', rng);
  }

  apply(progress: number): void {
    const base = effectT(this.cfg, progress);
    const stagger = this.cfg.stagger ?? 0;
    const off = this.cfg.offset ?? {};
    for (const e of this.entries) {
      const k = stagger > 0 ? clamp((base * (1 + stagger) - e.order * stagger), 0, 1) : base;
      e.t.fxShift.s += (off.s ?? 0) * k;
      e.t.fxShift.x += (off.x ?? 0) * k;
      e.t.fxShift.h += (off.h ?? 0) * k;
      // (its collider goes with it, V24)
      const body = e.t.fxBody;
      if (body) {
        body.s += (off.s ?? 0) * k;
        body.x += (off.x ?? 0) * k;
      }
    }
  }

  dispose(): void { /* nothing owned */ }
}

/** Values set from outside the memories (the last train pulling out): channel → metres along the road. */
export const driveChannels = new Map<string, number>();

/** Drive: tagged objects travel along the road by a named channel instead of with the memory. */
export class DriveEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  private readonly targets: readonly PlacedRuntime[];

  constructor(cfg: EffectConfig, ctx: NodeContext) {
    this.cfg = cfg;
    this.targets = ctx.objectsByTag(tagOf(cfg.targets));
  }

  apply(): void {
    const value = driveChannels.get(this.cfg.channel ?? '') ?? 0;
    const d = value * (this.cfg.factor ?? 1);
    const across = this.cfg.axis === 'x';
    // `showAt`: hidden until the channel gets there (the rails under the doorway, once the train has pulled away).
    const hidden = this.cfg.showAt !== undefined && value < this.cfg.showAt;
    for (const t of this.targets) {
      if (across) t.fxShift.x += d;
      else t.fxShift.s += d;
      if (hidden) t.fxVisible = false;
    }
  }

  dispose(): void { /* nothing owned */ }
}

/** Spin: tagged objects turn around their up axis; speed grows with the memory (gears, fans, wheels). */
export class SpinEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  private readonly targets: readonly PlacedRuntime[];
  private readonly ctx: NodeContext;
  private angle = 0;
  private lastSpin: number | null = null;

  constructor(cfg: EffectConfig, ctx: NodeContext) {
    this.cfg = cfg;
    this.ctx = ctx;
    this.targets = ctx.objectsByTag(tagOf(cfg.targets));
  }

  apply(progress: number, dt: number): void {
    // `follow`: over the `sync` window the targets stop turning on their own and turn with the interaction's prop
    // instead (each stroke of the hand wheel drives the gears of the hall).
    const sync = this.cfg.follow && this.cfg.sync && this.cfg.sync.length >= 2 ? smoothstep(this.cfg.sync[0]!, this.cfg.sync[1]!, progress) : 0;
    let stroke = 0;
    if (this.cfg.follow) {
      const spin = this.ctx.rigSpin?.(this.cfg.follow) ?? null;
      // (a new cycle sets the prop back to 0: not a stroke)
      if (spin !== null && this.lastSpin !== null && spin !== 0) stroke = Math.abs(spin - this.lastSpin);
      this.lastSpin = spin;
    }
    this.angle += dt * (this.cfg.speed ?? 2) * effectT(this.cfg, progress) * (1 - sync) + stroke * (this.cfg.factor ?? 1) * sync;
    for (let i = 0; i < this.targets.length; i++) this.targets[i]!.fxYaw += (i % 2 === 0 ? 1 : -1) * this.angle;
  }

  dispose(): void { /* nothing owned */ }
}

/**
 * Topple: tagged objects turn about their own base line one after another — the walls of a room falling flat outward
 * like the sides of a box opening. About the object's length (local z: a wall along the road falls sideways, its top
 * toward local -x for a positive `angle`), or with `axis: "x"` about its width (it falls forward or back). Degrees;
 * they fall faster as they go. (Called `fold` in the branch-road version it came from; here `fold` is the world
 * turning inside out, see world/WorldFold.)
 */
export class ToppleEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  private readonly entries: Array<{ t: PlacedRuntime; order: number }>;

  constructor(cfg: EffectConfig, ctx: NodeContext) {
    this.cfg = cfg;
    const rng = mulberry32(cfg.seed ?? hashString(`${ctx.id}:topple:${cfg.targets}`));
    this.entries = orderedTargets(ctx, ctx.objectsByTag(tagOf(cfg.targets)), cfg.order ?? 'near', rng);
  }

  apply(progress: number): void {
    const t = effectLinear(this.cfg, progress);
    const stagger = this.cfg.stagger ?? 0.5;
    const angle = (this.cfg.angle ?? 90) * DEG;
    const roll = this.cfg.axis !== 'x';
    for (const e of this.entries) {
      const local = clamp(t * (1 + stagger) - e.order * stagger, 0, 1);
      if (local <= 0) continue;
      // falling faster as it goes
      const a = angle * local * local;
      if (roll) e.t.fxRoll = (e.t.fxRoll ?? 0) + a;
      else e.t.fxTilt = (e.t.fxTilt ?? 0) + a;
      // (a wall lying down is no longer in the way: the node drops its collider)
      e.t.fxClear = Math.max(e.t.fxClear ?? 0, local);
    }
  }

  dispose(): void { /* nothing owned */ }
}
