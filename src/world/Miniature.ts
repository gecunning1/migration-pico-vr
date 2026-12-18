import * as THREE from 'three';
import type { AssetRegistry } from '../assets/AssetRegistry';
import { clamp, easeInOutCubic } from '../core/math';
import { assetHeight } from '../effects/InfiniteRepeat';
import { InstancedSet } from '../effects/InstancedSet';
import type { PlanetPath } from '../player/PlanetPath';

/**
 * V19: the life planet in miniature (the user: "细化一下开始界面星球的细节可以都能看到小细节，例如小建筑一类的"). Seen from
 * space — the title screen, the flights to and from it, the end — every memory along the road stands where it really
 * is, at its real size: the yard and the village, the 1993 shop streets, the campus, the dormitory the road runs
 * through, the works, the port with its ships and cranes, the station and its trains, the rented room's tower. Its
 * pieces are small stand-ins (kits geo_minia, geo_minib, the far kit) laid out by tools/map/miniature.ts from the
 * memories' own placements (src/data/miniature.json).
 *
 * Down on the road a memory is built for real and its miniature is not drawn: a memory's pieces are only drawn while
 * it is not built, and the whole layer only while the camera is high above the planet (on the ground it would stand
 * across the horizon). Pieces rise out of the ground as they come and sink as they go.
 */
export interface MiniatureItem {
  /** The memory it belongs to (its pieces go while it is built). */
  n: string;
  /** Asset id. */
  a: string;
  /** Arc length on the road (absolute) and metres right of it. */
  s: number;
  x: number;
  /** Metres up from the ground there (a stacked container). */
  h?: number;
  /** Yaw (degrees, as a placement's). */
  y: number;
  /** Uniform or [x, y, z] scale. */
  k?: number | number[];
  /** Tint multiplied into its colours. */
  t?: string;
}

export interface MiniatureData {
  items: MiniatureItem[];
}

interface Piece {
  item: MiniatureItem;
  set: InstancedSet;
  index: number;
  base: THREE.Vector3;
  up: THREE.Vector3;
  quat: THREE.Quaternion;
  scale: THREE.Vector3;
  height: number;
  /** 0 below the ground .. 1 standing (eased toward its target); -1 not placed yet. */
  k: number;
}

/** Above this altitude (m) the miniature shows; below it, it goes. */
const ALT_SHOW = 70;
const RISE_SECONDS = 1.8;
/** Pieces of one memory rise a little after each other (s along the road). */
const STAGGER_PER_M = 0.004;

const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class Miniature {
  readonly group = new THREE.Group();
  private readonly pieces: Piece[] = [];
  private readonly byNode = new Map<string, Piece[]>();
  private built = false;
  private preparing: Promise<void> | null = null;
  /** Seconds since the layer was last wanted (staggers the rising). */
  private shownFor = 0;

  constructor(
    private readonly registry: AssetRegistry,
    private readonly path: PlanetPath,
    private readonly land: (dir: THREE.Vector3) => number,
    private readonly data: MiniatureData,
  ) {
    this.group.name = 'miniature';
  }

  private assets(): string[] {
    return [...new Set(this.data.items.map((i) => i.a))].filter((id) => this.registry.has(id));
  }

  /** Load the kits, then lay the pieces out (they rise once the camera is in space). */
  prepare(): Promise<void> {
    this.preparing ??= this.registry.preloadAll(this.assets()).then(() => this.build());
    return this.preparing;
  }

  private build(): void {
    if (this.built) return;
    this.built = true;
    const R = this.path.radius;
    const byAsset = new Map<string, MiniatureItem[]>();
    for (const item of this.data.items) {
      if (!this.registry.has(item.a)) continue;
      const list = byAsset.get(item.a) ?? [];
      list.push(item);
      byAsset.set(item.a, list);
    }
    for (const [asset, items] of byAsset) {
      const set = new InstancedSet(this.registry, asset, items.length, this.group, false);
      const height = assetHeight(this.registry, asset);
      const tinted = items.some((i) => i.t);
      items.forEach((item, index) => {
        const up = this.path.localToWorld(item.s, item.x, 0, new THREE.Vector3()).normalize();
        const quat = this.path.quaternionAt(item.s, item.x, item.y, new THREE.Quaternion());
        const k = item.k;
        const scale = Array.isArray(k) ? new THREE.Vector3(k[0] ?? 1, k[1] ?? 1, k[2] ?? 1) : new THREE.Vector3().setScalar(k ?? 1);
        // on the land there, sunk a little so no edge floats on a slope (as the planet's own far pieces)
        const base = up.clone().multiplyScalar(R + Math.max(0, this.land(up) - 0.35) + (item.h ?? 0));
        const piece: Piece = { item, set, index, base, up, quat, scale, height: height * scale.y + (item.h ?? 0), k: -1 };
        this.pieces.push(piece);
        const list = this.byNode.get(item.n) ?? [];
        list.push(piece);
        this.byNode.set(item.n, list);
        if (tinted) {
          _c.set(item.t ?? '#ffffff');
          for (const mesh of set.meshes) mesh.setColorAt(index, _c);
        }
      });
      if (tinted) for (const mesh of set.meshes) if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  /**
   * `camera`: where the eye is (its height over the planet decides whether the miniature shows); `built`: a memory
   * standing for real now (its own pieces are left out); `instant`: no rising or sinking (a jump, the first frame).
   */
  update(dt: number, camera: THREE.Vector3, built: (node: string) => boolean, instant = false): void {
    if (!this.built) return;
    const alt = camera.length() - this.path.radius;
    const show = alt > ALT_SHOW;
    this.shownFor = show ? this.shownFor + dt : 0;
    this.group.visible = show || this.pieces.some((p) => p.k > 0.001);
    if (!this.group.visible) return;
    const step = instant ? 1 : dt / RISE_SECONDS;
    const touched = new Set<InstancedSet>();
    for (const [node, pieces] of this.byNode) {
      const want = show && !built(node) ? 1 : 0;
      for (const p of pieces) {
        if (p.k === want) continue;
        // (rising ones a little after each other along the road, so the planet fills in like a wave)
        if (want === 1 && p.k <= 0 && !instant && this.shownFor < (p.item.s % 400) * STAGGER_PER_M) continue;
        p.k = p.k < 0 ? (instant ? want : 0) : p.k + clamp(want - p.k, -step, step);
        const e = easeInOutCubic(clamp(p.k, 0, 1));
        _p.copy(p.base).addScaledVector(p.up, -(1 - e) * (p.height + 0.6));
        if (e <= 0.001) p.set.setPose(p.index, _p, p.quat, 0);
        else p.set.setPoseScaled(p.index, _p, p.quat, _s.copy(p.scale));
        touched.add(p.set);
      }
    }
    for (const set of touched) set.commit();
  }
}
