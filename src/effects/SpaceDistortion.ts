import type { EffectConfig } from '../core/Config';
import { clamp, lerp } from '../core/math';
import { foldLook } from '../world/WorldFold';
import { effectT, tagOf, type MemoryEffect, type NodeContext, type PlacedRuntime } from './types';

/** Camera field-of-view widening for vertigo moments. */
export class FovEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  private offset = 0;
  private readonly ctx: NodeContext;

  constructor(cfg: EffectConfig, ctx: NodeContext) {
    this.cfg = cfg;
    this.ctx = ctx;
  }

  apply(progress: number): void {
    this.offset = (this.cfg.value ?? 8) * effectT(this.cfg, progress) * clamp(this.ctx.intensity(), 0, 1.5);
  }

  fovOffset(): number {
    return this.offset;
  }

  dispose(): void {
    this.offset = 0;
  }
}

/** Space distortion: tagged objects stretch upward (or squash) with progress; along the road (`s`) or across it (`x`). */
export class StretchEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  private readonly objects: readonly PlacedRuntime[];
  private readonly ctx: NodeContext;

  constructor(cfg: EffectConfig, ctx: NodeContext) {
    this.cfg = cfg;
    this.ctx = ctx;
    this.objects = ctx.objectsByTag(tagOf(cfg.targets));
  }

  apply(progress: number): void {
    const t = effectT(this.cfg, progress) * clamp(this.ctx.intensity(), 0, 1.5);
    const k = lerp(1, this.cfg.factor ?? 2, t);
    // (a stretch along the ground stretches the collider with it, V24)
    if (this.cfg.axis === 's') for (const obj of this.objects) { obj.fxScale.z *= k; if (obj.fxBody) obj.fxBody.kz *= k; }
    else if (this.cfg.axis === 'x') for (const obj of this.objects) { obj.fxScale.x *= k; if (obj.fxBody) obj.fxBody.kx *= k; }
    else for (const obj of this.objects) obj.fxScale.y *= k;
  }

  dispose(): void { /* nothing owned */ }
}

/** Sound space: an ambience profile grows denser and louder with the memory (voices piling up, machines speeding up). */
export class AmbienceEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  private readonly ctx: NodeContext;
  private readonly key: string;
  private last = -1;

  constructor(cfg: EffectConfig, ctx: NodeContext, index: number) {
    this.cfg = cfg;
    this.ctx = ctx;
    this.key = `${ctx.id}:ambience:${index}`;
  }

  apply(progress: number): void {
    const boost = lerp(1, this.cfg.value ?? 3, effectT(this.cfg, progress));
    if (Math.abs(boost - this.last) < 0.01) return;
    this.last = boost;
    this.ctx.ambience(this.key, this.cfg.profile ?? 'meeting', boost);
  }

  dispose(): void {
    this.ctx.ambience(this.key, this.cfg.profile ?? 'meeting', 1);
  }
}

/**
 * The world turns inside out (V13, the rail network): with the memory the planet bends from a ball through a plain
 * into the inside of a sphere round the player, up to `value` (see world/WorldFold), and back with `until`. It is
 * strongest inside the node and lets go within the 10 m beyond it; the player's effects setting softens it.
 */
export class FoldEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  private readonly ctx: NodeContext;

  constructor(cfg: EffectConfig, ctx: NodeContext) {
    this.cfg = cfg;
    this.ctx = ctx;
  }

  apply(progress: number): void {
    const t = effectT(this.cfg, progress) * clamp(this.ctx.presence(), 0, 1);
    if (t <= 0) return;
    const amount = (this.cfg.value ?? 0.9) * t * clamp(0.35 + 0.65 * this.ctx.intensity(), 0.35, 1);
    foldLook.add(amount, ((this.cfg.lookUp ?? 0) * Math.PI / 180) * t);
  }

  dispose(): void { /* nothing owned: the bend is taken anew every frame */ }
}
