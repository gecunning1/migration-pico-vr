import * as THREE from 'three';
import type { EffectConfig } from '../core/Config';
import { clamp, hashString, lerp, mulberry32 } from '../core/math';
import { modelArrivals } from '../assets/modelArrivals';
import { orderedTargets } from './ModelReplace';
import { AheadFront, effectLinear, effectT, tagOf, type MemoryEffect, type NodeContext, type PlacedRuntime } from './types';

interface MaterialRecord {
  material: THREE.MeshStandardMaterial;
  color: THREE.Color;
  emissive: THREE.Color;
  emissiveIntensity: number;
  opacity: number;
  transparent: boolean;
  depthWrite: boolean;
}

interface ObjectRecord {
  obj: PlacedRuntime;
  order: number;
  materials: MaterialRecord[];
  labels: Array<{ material: THREE.Material; opacity: number; transparent: boolean; depthWrite: boolean }>;
  /** Every material already held (a model that arrives late adds only its own). */
  seen: Set<THREE.Material>;
}

function record(material: THREE.MeshStandardMaterial): MaterialRecord {
  return {
    material,
    color: material.color.clone(),
    emissive: material.emissive.clone(),
    emissiveIntensity: material.emissiveIntensity,
    opacity: material.opacity,
    transparent: material.transparent,
    depthWrite: material.depthWrite,
  };
}

/**
 * Gradual blending: tagged objects, the node's ground or the atmosphere lerp
 * toward a memory palette — colour, glow, transparency, height — as progress
 * rises, and return exactly to their original state when it falls. With
 * `order` the change travels object by object (street lamps lighting one after
 * another, houses fading to outlines from the far end).
 */
export class SceneBlendEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  private readonly ctx: NodeContext;
  private readonly objects: ObjectRecord[] = [];
  private readonly key: string;
  private readonly target: string;
  private readonly color: THREE.Color | null;
  private readonly emissive: THREE.Color | null;
  private ground: MaterialRecord | null = null;
  /** V22: the change runs ahead of the player instead of along the progress (`ahead`). */
  private readonly ahead: AheadFront | null;

  constructor(cfg: EffectConfig, ctx: NodeContext, index: number) {
    this.cfg = cfg;
    this.ctx = ctx;
    this.ahead = cfg.ahead && cfg.order ? new AheadFront(cfg.ahead) : null;
    this.key = `${ctx.id}:blend:${index}`;
    this.target = cfg.target ?? 'env';
    this.color = cfg.color ? new THREE.Color(cfg.color) : null;
    this.emissive = cfg.emissive ? new THREE.Color(cfg.emissive) : null;
    if (this.target === 'ground') {
      const mat = ctx.groundMaterial();
      if (mat) this.ground = record(mat);
    } else if (this.target !== 'env') {
      const rng = mulberry32(cfg.seed ?? hashString(`${ctx.id}:blend:${this.target}`));
      const ordered = cfg.order ? orderedTargets(ctx, ctx.objectsByTag(tagOf(this.target)), cfg.order, rng) : ctx.objectsByTag(tagOf(this.target)).map((t) => ({ t, order: 0 }));
      for (const { t, order } of ordered) {
        const rec: ObjectRecord = { obj: t, order, materials: [], labels: [], seen: new Set<THREE.Material>() };
        this.collect(rec);
        this.objects.push(rec);
      }
    }
  }

  /** How many late models had arrived when the objects' materials were last gathered (V23). */
  private arrivals = modelArrivals.count;

  /** Gather the materials of an object not held yet (all of them the first time; a model's that arrived late). */
  private collect(rec: ObjectRecord): void {
    const { materials, labels, seen } = rec;
    rec.obj.object.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || (mesh.userData.label && !this.cfg.fadeLabels)) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (mesh.userData.label) {
          if (!seen.has(m)) labels.push({ material: m, opacity: m.opacity, transparent: m.transparent, depthWrite: m.depthWrite });
          seen.add(m);
          continue;
        }
        const std = m as THREE.MeshStandardMaterial;
        if (!std.isMeshStandardMaterial || !std.userData.unique || seen.has(std)) continue;
        seen.add(std);
        materials.push(record(std));
      }
    });
  }

  private applyRecord(r: MaterialRecord, t: number): void {
    const m = r.material;
    if (this.color) m.color.copy(r.color).lerp(this.color, t);
    if (this.emissive) {
      m.emissive.copy(r.emissive).lerp(this.emissive, t);
      m.emissiveIntensity = lerp(r.emissiveIntensity, this.cfg.emissiveIntensity ?? Math.max(r.emissiveIntensity, 0.6), t);
    } else if (this.cfg.emissiveIntensity !== undefined) {
      m.emissiveIntensity = lerp(r.emissiveIntensity, this.cfg.emissiveIntensity, t);
    }
    if (this.cfg.opacity !== undefined) {
      const o = lerp(this.cfg.opacityFrom ?? r.opacity, this.cfg.opacity, t);
      const translucent = o < 0.999;
      if (m.transparent !== (translucent || r.transparent)) {
        m.transparent = translucent || r.transparent;
        m.needsUpdate = true;
      }
      m.depthWrite = translucent ? false : r.depthWrite;
      m.opacity = o;
    }
  }

  apply(progress: number, dt = 0): void {
    // (a model that came after the memory was built: its materials join the change from now on)
    if (this.arrivals !== modelArrivals.count) {
      this.arrivals = modelArrivals.count;
      for (const rec of this.objects) this.collect(rec);
    }
    const strength = clamp(this.ctx.intensity(), 0, 1);
    this.ahead?.update(this.ctx, progress >= this.cfg.from, dt);
    if (this.target === 'env') {
      this.ctx.env.setOverride(this.key, this.cfg.colors ?? {}, effectT(this.cfg, progress) * strength, 1);
      return;
    }
    const t = effectT(this.cfg, progress) * strength;
    if (this.ground) this.applyRecord(this.ground, t);
    const linear = effectLinear(this.cfg, progress) * strength;
    const staggered = Boolean(this.cfg.order);
    const spread = 1.2;
    for (const rec of this.objects) {
      const k = this.ahead ? this.ahead.at(rec.obj.cfg.s) * strength : staggered ? clamp((linear * (1 + spread) - rec.order * spread) / 0.5, 0, 1) : t;
      for (const r of rec.materials) this.applyRecord(r, k);
      if (this.cfg.opacity !== undefined) {
        for (const label of rec.labels) label.material.opacity = lerp(this.cfg.opacityFrom ?? label.opacity, this.cfg.opacity, k);
      }
      if (this.cfg.scaleY !== undefined) rec.obj.fxScale.y *= lerp(1, this.cfg.scaleY, k);
    }
  }

  dispose(): void {
    this.ctx.env.removeOverride(this.key);
    const restore = (r: MaterialRecord) => {
      const m = r.material;
      m.color.copy(r.color);
      m.emissive.copy(r.emissive);
      m.emissiveIntensity = r.emissiveIntensity;
      m.opacity = r.opacity;
      m.depthWrite = r.depthWrite;
      if (m.transparent !== r.transparent) {
        m.transparent = r.transparent;
        m.needsUpdate = true;
      }
    };
    if (this.ground) restore(this.ground);
    for (const rec of this.objects) {
      for (const r of rec.materials) restore(r);
      for (const label of rec.labels) {
        label.material.opacity = label.opacity;
        label.material.transparent = label.transparent;
        label.material.depthWrite = label.depthWrite;
      }
    }
  }
}
