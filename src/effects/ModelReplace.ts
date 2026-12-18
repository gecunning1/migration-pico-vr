import * as THREE from 'three';
import type { EffectConfig } from '../core/Config';
import { clamp, easeInCubic, easeOutBack, hashString, mulberry32 } from '../core/math';
import { disposeObject } from '../assets/AssetRegistry';
import { effectLinear, tagOf, type MemoryEffect, type NodeContext, type PlacedRuntime } from './types';

interface ReplaceEntry {
  target: PlacedRuntime;
  replacement: THREE.Group | null;
  order: number;
  scale: number;
}

const _squash = new THREE.Vector3();

/**
 * Where a replacement stands: where its target is now (a passer-by has walked on from where it was placed). Washing on
 * a line is the exception: it swings in the wind below the rope, its origin sunk under the ground by the hook's height;
 * what replaces it (the people who left home, D00) stands upright on the ground where it was placed.
 */
function poseOf(t: PlacedRuntime, out: THREE.Object3D): void {
  const hung = Boolean(t.cfg.hang);
  out.position.copy(hung ? t.basePosition : t.object.position);
  out.quaternion.copy(hung ? t.baseQuaternion : t.object.quaternion);
}

function footprint(ctx: NodeContext, assetId: string): number {
  const def = ctx.registry.def(assetId);
  if (def?.footprint) return Math.max(def.footprint[0] ?? 1, def.footprint[1] ?? 1);
  const size = def?.collider?.size;
  if (size) return Math.max(size[0] ?? 1, size[2] ?? size[0] ?? 1);
  return 1;
}

export function orderedTargets(ctx: NodeContext, targets: readonly PlacedRuntime[], order: EffectConfig['order'], rng: () => number): Array<{ t: PlacedRuntime; order: number }> {
  const ranked = targets.map((t, i) => {
    const d = Math.abs(t.s - ctx.focusS) + Math.abs(t.x) * 0.15;
    const key = order === 'far' ? -d : order === 'index' ? i : order === 'random' ? rng() : d;
    return { t, key };
  });
  ranked.sort((a, b) => a.key - b.key);
  return ranked.map(({ t }, rank) => ({ t, order: ranked.length > 1 ? rank / (ranked.length - 1) : 0 }));
}

/**
 * Model replacement: each tagged object shrinks away while its replacement
 * pops in at the same pose (or, without `with`, simply vanishes). Objects
 * turn over one after another, ordered from the memory focus, so the change
 * sweeps through the scene.
 */
export class ModelReplaceEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  private readonly entries: ReplaceEntry[] = [];

  constructor(cfg: EffectConfig, ctx: NodeContext) {
    this.cfg = cfg;
    const rng = mulberry32(cfg.seed ?? hashString(`${ctx.id}:${cfg.targets}:${cfg.with}`));
    const withId = cfg.with;
    const replFoot = withId ? footprint(ctx, withId) : 1;
    for (const { t, order } of orderedTargets(ctx, ctx.objectsByTag(tagOf(cfg.targets)), cfg.order, rng)) {
      let replacement: THREE.Group | null = null;
      let k = typeof cfg.scale === 'number' ? cfg.scale : 1;
      if (withId) {
        // `color` tints the replacement (models with tintModel: memory silhouettes in a dusty tone).
        replacement = ctx.registry.create(withId, cfg.color ? { color: cfg.color } : {});
        poseOf(t, replacement);
        if (cfg.fit) k *= (footprint(ctx, t.cfg.asset) * Math.max(t.baseScale.x, t.baseScale.z)) / Math.max(0.01, replFoot);
        replacement.visible = false;
        replacement.scale.setScalar(0.0001);
        ctx.group.add(replacement);
      }
      this.entries.push({ target: t, replacement, order, scale: k * (0.9 + rng() * 0.2) });
    }
  }

  apply(progress: number): void {
    const t = effectLinear(this.cfg, progress);
    const spread = 1.1;
    for (const e of this.entries) {
      const local = clamp(t * (1 + spread) - e.order * spread, 0, 1);
      const out = clamp(local / 0.5, 0, 1);
      const keep = 1 - easeInCubic(out);
      // Squashes down as it goes (bulging only a little, so it never pushes into its neighbours).
      e.target.fxScale.multiply(_squash.set(1 + out * 0.1, Math.max(0.0001, keep), 1 + out * 0.1));
      if (keep < 0.02) e.target.fxVisible = false;
      if (!e.replacement) continue;
      // It grows where the target is now (see poseOf).
      if (keep >= 0.02) poseOf(e.target, e.replacement);
      const r = clamp((local - 0.3) / 0.7, 0, 1);
      const k = r <= 0 ? 0 : easeOutBack(r, 1.9);
      e.replacement.visible = k > 0.001;
      e.replacement.scale.setScalar(Math.max(0.0001, e.scale * k));
    }
  }

  collectPositions(tag: string, out: THREE.Vector3[]): void {
    if (!(this.cfg.tags ?? []).includes(tag)) return;
    for (const e of this.entries) {
      const obj = e.replacement ?? e.target.object;
      if (!obj.visible) continue;
      const p = obj.getWorldPosition(new THREE.Vector3());
      out.push(p.addScaledVector(p.clone().normalize(), 1.5 * e.scale));
    }
  }

  dispose(): void {
    for (const e of this.entries) {
      if (!e.replacement) continue;
      e.replacement.parent?.remove(e.replacement);
      disposeObject(e.replacement);
    }
    this.entries.length = 0;
  }
}
