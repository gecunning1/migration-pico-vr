import * as THREE from 'three';
import type { AreaConfig, EffectConfig } from '../core/Config';
import { clamp, easeOutBack, hashString, mulberry32, randRange, smoothstep } from '../core/math';
import type { AssetRegistry } from '../assets/AssetRegistry';
import { InstancedSet } from './InstancedSet';
import { effectT, type MemoryEffect, type NodeContext } from './types';

interface Slot {
  s: number;
  x: number;
  h: number;
  yaw: number;
  scale: number;
  appear: number;
  phase: number;
  speed: number;
}

const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _tumble = new THREE.Quaternion();
const _e = new THREE.Euler();
const DEG = Math.PI / 180;
const heightCache = new Map<string, number>();

export function assetHeight(registry: AssetRegistry, id: string): number {
  const hit = heightCache.get(id);
  if (hit !== undefined) return hit;
  const box = new THREE.Box3();
  for (const part of registry.instancedParts(id)) {
    part.geometry.computeBoundingBox();
    if (part.geometry.boundingBox) box.union(part.geometry.boundingBox);
  }
  const h = box.isEmpty() ? 1 : Math.max(0.05, box.max.y);
  // A greybox stand-in (model still loading) must not fix the height for good.
  if (registry.ready([id])) heightCache.set(id, h);
  return h;
}

export function clearAssetHeightCache(): void {
  heightCache.clear();
}

function inArea(slot: { s: number; x: number; h: number }, areas: readonly AreaConfig[] | undefined): boolean {
  if (!areas) return false;
  return areas.some((a) => slot.s >= a.s0 && slot.s <= a.s1 && slot.x >= a.x0 && slot.x <= a.x1 && slot.h >= (a.h0 ?? -1e9) && slot.h <= (a.h1 ?? 1e9));
}

/**
 * Duplication: copies of an asset multiply as the memory deepens — scattered,
 * stacked into towers, lined up, orbiting in the air, raining down or adrift (loose pages tumbling in slow loops).
 */
export class DuplicateEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  protected readonly ctx: NodeContext;
  protected set: InstancedSet;
  protected readonly slots: Slot[] = [];
  protected readonly animated: boolean;
  protected readonly itemHeight: number;
  /** `rot`: every copy turned in its own frame after its yaw. */
  private readonly rot: THREE.Quaternion | null;
  private lastT = -1;

  constructor(cfg: EffectConfig, ctx: NodeContext, slots?: Slot[]) {
    this.cfg = cfg;
    this.ctx = ctx;
    const asset = cfg.asset ?? 'box';
    this.itemHeight = assetHeight(ctx.registry, asset);
    const layout = cfg.layout ?? 'scatter';
    this.animated = !slots && (layout === 'orbit' || layout === 'rain' || layout === 'stream' || layout === 'drift' || (cfg.spin ?? 0) !== 0);
    this.slots = (slots ?? this.layoutSlots(cfg, layout)).sort((a, b) => a.appear - b.appear);
    // Many copies, moving copies or `shadow: false` (distant filler) cast no shadow.
    this.set = new InstancedSet(ctx.registry, asset, this.slots.length, ctx.group, cfg.shadow !== false && !this.animated && this.slots.length < 400);
    const r = cfg.rot;
    this.rot = r ? new THREE.Quaternion().setFromEuler(new THREE.Euler((r[0] ?? 0) * DEG, (r[1] ?? 0) * DEG, (r[2] ?? 0) * DEG)) : null;
    this.slots.forEach((slot, i) => {
      ctx.path.localToWorld(ctx.start + slot.s, slot.x, slot.h - this.below(ctx.start + slot.s), this.set.positions[i]!);
      ctx.path.quaternionAt(ctx.start + slot.s, slot.x, slot.yaw, this.set.quaternions[i]!);
      if (this.rot) this.set.quaternions[i]!.multiply(this.rot);
      this.set.scales[i] = slot.scale;
    });
  }

  /** `ground: planet`: copies stand on the planet under a lifted road (their heights from its surface). */
  protected below(s: number): number {
    return this.cfg.ground === 'planet' ? this.ctx.path.liftAt(s) : 0;
  }

  private layoutSlots(cfg: EffectConfig, layout: string): Slot[] {
    const rng = mulberry32(cfg.seed ?? hashString(`${this.ctx.id}:${cfg.asset}:${cfg.layout}:${cfg.from}`));
    const count = Math.max(1, Math.round((cfg.count ?? 12) * clamp(this.ctx.intensity(), 0.2, 2)));
    const area = cfg.area ?? { s0: 0, s1: 20, x0: -6, x1: 6 };
    const [sc0, sc1] = Array.isArray(cfg.scale) ? [cfg.scale[0] ?? 1, cfg.scale[1] ?? cfg.scale[0] ?? 1] : [cfg.scale ?? 1, cfg.scale ?? 1];
    const slots: Slot[] = [];
    if (layout === 'points') {
      // (copies set one by one, all there at once: people in their seats)
      for (const p of cfg.points ?? []) {
        slots.push({ s: p[0] ?? 0, x: p[1] ?? 0, h: p[2] ?? 0, yaw: p[3] ?? cfg.yaw ?? 0, scale: p[4] ?? sc0, appear: 0, phase: 0, speed: 0 });
      }
      return slots;
    }
    const side = () => (area.mirror && rng() < 0.5 ? -1 : 1);
    // A spot outside every excluded area (shop fronts, the stall); null when none is found, so nothing is placed inside one.
    const randomSpot = (): { s: number; x: number } | null => {
      for (let attempt = 0; attempt < 80; attempt++) {
        const spot = { s: randRange(rng, area.s0, area.s1), x: randRange(rng, area.x0, area.x1) * side() };
        if (!inArea({ ...spot, h: area.h0 ?? 0 }, cfg.exclude)) return spot;
      }
      return null;
    };
    if (layout === 'stack') {
      const per = Math.max(1, Math.round(cfg.stackHeight ?? 4));
      const towers = Math.max(1, Math.ceil(count / per));
      for (let t = 0; t < towers; t++) {
        const spot = randomSpot();
        if (!spot) continue;
        const { s, x } = spot;
        const scale = randRange(rng, sc0, sc1);
        const yaw = rng() * 360;
        const levels = Math.min(per, count - t * per);
        for (let k = 0; k < levels; k++) {
          slots.push({ s, x, h: (area.h0 ?? 0) + k * this.itemHeight * scale * 0.98, yaw: yaw + k * 17, scale, appear: 0, phase: t + k / per, speed: 0 });
        }
      }
      const order = slots.map((slot, i) => ({ i, key: Math.abs(this.ctx.start + slot.s - this.ctx.focusS) * 0.15 + slot.phase }));
      order.sort((a, b) => a.key - b.key);
      order.forEach((o, rank) => { slots[o.i]!.appear = rank / Math.max(1, slots.length - 1); });
      return slots;
    }
    for (let i = 0; i < count; i++) {
      let s: number;
      let x: number;
      if (layout === 'line') {
        s = area.s0 + ((area.s1 - area.s0) * i) / Math.max(1, count - 1);
        x = area.x0;
      } else if (layout === 'grid') {
        const cols = Math.max(1, Math.round(Math.sqrt(count * Math.max(0.1, (area.x1 - area.x0) / Math.max(0.1, area.s1 - area.s0)))));
        const rows = Math.ceil(count / cols);
        s = area.s0 + ((area.s1 - area.s0) * Math.floor(i / cols)) / Math.max(1, rows - 1);
        x = area.x0 + ((area.x1 - area.x0) * (i % cols)) / Math.max(1, cols - 1);
      } else {
        const spot = randomSpot();
        if (!spot) continue;
        ({ s, x } = spot);
      }
      const h = randRange(rng, area.h0 ?? 0, area.h1 ?? area.h0 ?? 0);
      const randomYaw = rng() * 360;
      // A configured yaw keeps copies facing one way (people walking along the road, aligned machines).
      const yaw = cfg.yaw !== undefined ? cfg.yaw + (randomYaw - 180) * 0.04 : randomYaw;
      // (a steady stream: evenly spaced copies all at the one speed, the girders of a bridge going by)
      const steady = layout === 'stream' && cfg.steady;
      slots.push({ s, x, h, yaw: steady ? cfg.yaw ?? 0 : yaw, scale: randRange(rng, sc0, sc1), appear: 0, phase: steady ? i / count : rng() * Math.PI * 2, speed: steady ? 1 : randRange(rng, 0.6, 1.4) });
    }
    const focusRel = this.ctx.focusS - this.ctx.start;
    const order = slots.map((slot, i) => ({ i, key: layout === 'line' || layout === 'grid' ? i : Math.hypot(slot.s - focusRel, slot.x * 0.6) + rng() * 3 }));
    order.sort((a, b) => a.key - b.key);
    order.forEach((o, rank) => { slots[o.i]!.appear = rank / Math.max(1, slots.length - 1); });
    return slots;
  }

  apply(progress: number, _dt: number, time: number): void {
    const t = effectT(this.cfg, progress);
    if (!this.animated && Math.abs(t - this.lastT) < 1e-5) return;
    this.lastT = t;
    const pop = Math.min(0.35, 4 / Math.max(4, this.slots.length) + 0.08);
    const area = this.cfg.area;
    const spin = this.cfg.spin ?? 0;
    let visible = 0;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]!;
      const k = clamp((t - slot.appear * (1 - pop)) / pop, 0, 1);
      const scale = k <= 0 ? 0 : easeOutBack(k, 1.6);
      if (scale > 0) visible = i + 1;
      else if (this.set.current[i] === 0) break;
      if (!this.animated) {
        this.set.setScale(i, scale);
        continue;
      }
      let h = slot.h + Math.sin(time * 0.7 + slot.phase) * 0.5;
      let sRel = slot.s;
      let x = slot.x;
      let tumbling = false;
      let shown = scale;
      if (this.cfg.layout === 'rain' && area) {
        const top = area.h1 ?? 20;
        const bottom = area.h0 ?? 0;
        const span = Math.max(1, top - bottom);
        h = top - ((time * slot.speed * 2.2 + slot.phase * span) % span);
      } else if (this.cfg.layout === 'stream' && area) {
        // A steady flow along the road (people heading to the city, carriages, parcels).
        const span = Math.max(1, area.s1 - area.s0);
        const dir = (this.cfg.speed ?? 2) >= 0 ? 1 : -1;
        const travel = (time * Math.abs(this.cfg.speed ?? 2) * slot.speed + slot.phase * span) % span;
        sRel = dir > 0 ? area.s0 + travel : area.s1 - travel;
        h = this.cfg.steady ? slot.h : slot.h + Math.abs(Math.sin(time * 5 * slot.speed + slot.phase)) * 0.06;
        // `edge`: a copy grows out of the start of the flow and shrinks into its end, instead of jumping between them.
        if (this.cfg.edge) shown *= smoothstep(0, this.cfg.edge, Math.min(travel, span - travel));
      } else if (this.cfg.layout === 'drift') {
        // Adrift: each copy wanders a slow loop of a metre or two and tumbles over as it goes.
        sRel = slot.s + Math.sin(time * 0.11 * slot.speed + slot.phase) * 1.6;
        x = slot.x + Math.sin(time * 0.15 * slot.speed + slot.phase * 1.7) * 1.3;
        h = slot.h + Math.sin(time * 0.4 * slot.speed + slot.phase * 0.6) * 0.45;
        tumbling = true;
      }
      const s = this.ctx.start + sRel;
      this.ctx.path.localToWorld(s, x, h - this.below(s), _p);
      this.ctx.path.quaternionAt(s, x, slot.yaw + time * spin * 57.3 * slot.speed, _q);
      if (this.rot) _q.multiply(this.rot);
      if (tumbling) _q.multiply(_tumble.setFromEuler(_e.set(Math.sin(time * 1.1 * slot.speed + slot.phase) * 0.7, 0, Math.cos(time * 0.8 * slot.speed + slot.phase * 1.3) * 0.55)));
      this.set.positions[i]!.copy(_p);
      this.set.setPose(i, _p, _q, shown * slot.scale);
      this.set.current[i] = scale;
    }
    this.set.setVisibleCount(visible);
    this.set.commit();
  }

  collectPositions(tag: string, out: THREE.Vector3[]): void {
    if (!(this.cfg.tags ?? []).includes(tag)) return;
    for (let i = 0; i < this.slots.length; i++) {
      const k = this.set.current[i] ?? 0;
      if (k < 0.3) continue;
      const p = this.set.positions[i]!.clone();
      out.push(p.addScaledVector(p.clone().normalize(), this.itemHeight * (this.slots[i]!.scale) * 0.6));
    }
  }

  dispose(): void {
    this.set.dispose();
  }
}

/**
 * Infinite repetition: a module tiles outward along the road, sideways and
 * upward on a regular grid, nearest cells first, until fog swallows the edge.
 */
export class InfiniteRepeatEffect extends DuplicateEffect {
  constructor(cfg: EffectConfig, ctx: NodeContext) {
    super(cfg, ctx, InfiniteRepeatEffect.grid(cfg, ctx));
  }

  private static grid(cfg: EffectConfig, ctx: NodeContext): Slot[] {
    const axes = cfg.axes ?? {};
    const origin = cfg.origin ?? { s: 0, x: 0, h: 0 };
    const sAxis = axes.s ?? { spacing: 6, count: 1 };
    const xAxis = axes.x ?? { spacing: 6, count: 1 };
    const hAxis = axes.h ?? { spacing: 3, count: 1 };
    const sVals = Array.from({ length: Math.max(1, sAxis.count) }, (_, i) => origin.s + (sAxis.start ?? 0) + i * sAxis.spacing);
    const xVals: number[] = [];
    for (let j = 0; j < Math.max(1, xAxis.count); j++) {
      const v = (xAxis.start ?? 0) + j * xAxis.spacing;
      if (xAxis.mirror) {
        xVals.push(origin.x + v, origin.x - v);
      } else {
        xVals.push(origin.x + v);
      }
    }
    const hVals = Array.from({ length: Math.max(1, hAxis.count) }, (_, k) => (origin.h ?? 0) + (hAxis.start ?? 0) + k * hAxis.spacing);
    const cap = Math.round(6000 * clamp(ctx.intensity(), 0.25, 1.5));
    const pathLen = ctx.path.length;
    const cells: Slot[] = [];
    const baseScale = typeof cfg.scale === 'number' ? cfg.scale : 1;
    for (const s of sVals) {
      if (ctx.start + s < 0 || ctx.start + s > pathLen) continue;
      for (const x of xVals) {
        for (const h of hVals) {
          const cell = { s, x, h };
          if (cfg.area && !inArea(cell, [cfg.area])) continue;
          if (inArea(cell, cfg.exclude)) continue;
          const yaw = (cfg.yaw ?? 0) + (x < origin.x ? 180 : 0);
          const ds = (s - origin.s) / Math.max(0.1, sAxis.spacing);
          const dx = (x - origin.x) / Math.max(0.1, xAxis.spacing);
          const dh = (h - (origin.h ?? 0)) / Math.max(0.1, hAxis.spacing);
          cells.push({ s, x, h, yaw, scale: baseScale, appear: Math.hypot(ds * 0.8, dx, dh * 1.3), phase: 0, speed: 0 });
        }
      }
    }
    cells.sort((a, b) => a.appear - b.appear);
    const kept = cells.slice(0, cap);
    kept.forEach((c, i) => { c.appear = i / Math.max(1, kept.length - 1); });
    return kept;
  }
}
