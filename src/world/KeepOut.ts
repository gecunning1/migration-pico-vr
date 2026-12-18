import * as THREE from 'three';
import type { ColliderConfig, SceneConfig } from '../core/Config';
import { createFrame, type PlanetPath } from '../player/PlanetPath';

/** What a prop's asset says of its ground: its footprint, or its collider's. */
export type FootprintDef = { footprint?: number[]; collider?: ColliderConfig } | undefined;

interface Ground {
  /** Middle of the footprint on the planet (radius R) and its two axes along the ground (the model's x and z). */
  c: THREE.Vector3;
  ax: THREE.Vector3;
  az: THREE.Vector3;
  hx: number;
  hz: number;
  /** Squared distance beyond which a point is surely clear (half the diagonal and a margin). */
  far2: number;
  /** The placement (node and id), for the tools' reports. */
  what: string;
}

const _f = createFrame();
const _p = new THREE.Vector3();

/**
 * The ground the authored scenes stand on, for the planet's own scatter of trees and rocks (V17), and of the flowers and
 * tufts along the road between the memories (V22). The scatter keeps
 * out of a memory by its clear width along its road; a prop reaching further (the county high school and the port's
 * hinterland across the main road from the branch roads) keeps its own footprint clear: a rectangle turned with it,
 * as the scenes' reach measures it. Far silhouettes on the hills are not counted.
 */
export class KeepOut {
  private readonly grounds: Ground[] = [];

  /** `minReach`: props within this far of their road are inside every memory's clear width already. */
  constructor(private readonly radius: number, path: PlanetPath, nodes: readonly SceneConfig[], def: (asset: string) => FootprintDef, minReach = 8) {
    for (const node of nodes) {
      const length = node.pathRange[1] - node.pathRange[0];
      for (const o of node.environment.objects) {
        if (o.hidden || (o.ground === 'land' && o.tags?.includes('far'))) continue;
        const d = def(o.asset);
        const c = d?.collider;
        const fp = d?.footprint ?? (c?.type === 'box' && c.size ? [c.size[0] ?? 0, c.size[2] ?? 0] : c?.type === 'sphere' ? [2 * (c.radius ?? 0), 2 * (c.radius ?? 0)] : null);
        if (!fp) continue;
        const sc = o.scale;
        const sx = Array.isArray(sc) ? (sc[0] ?? 1) : (sc ?? 1);
        const sz = Array.isArray(sc) ? (sc[2] ?? 1) : (sc ?? 1);
        const hx = 0.5 * (fp[0] ?? 0) * sx;
        const hz = 0.5 * (fp[1] ?? 0) * sz;
        // (V22: a prop standing out beyond either end of its memory keeps its ground clear however near the road it is:
        // the flowers and tufts along the road between the memories grew through D04's giant enamel basin)
        const beyond = o.s < -2 || o.s > length + 2;
        if (!beyond && Math.abs(o.x) + Math.hypot(hx, hz) < minReach) continue;
        path.localFrame(node.pathRange[0] + o.s, o.x, 0, _f);
        const yaw = ((o.yaw ?? 0) * Math.PI) / 180;
        // (as PlanetPath.quaternionAt: the model's +x along the road's right turned by yaw, its +z toward the player)
        const ax = _f.right.clone().multiplyScalar(Math.cos(yaw)).addScaledVector(_f.tangent, Math.sin(yaw));
        const az = _f.right.clone().multiplyScalar(Math.sin(yaw)).addScaledVector(_f.tangent, -Math.cos(yaw));
        const half = Math.hypot(hx, hz) + 4;
        this.grounds.push({ c: _f.up.clone().multiplyScalar(radius), ax, az, hx, hz, far2: half * half, what: `${node.id}:${o.id}` });
      }
    }
  }

  get size(): number {
    return this.grounds.length;
  }

  /** Whether a point of the ground (a unit direction) lies within `margin` metres of a prop's footprint. */
  blocks(dir: THREE.Vector3, margin: number): boolean {
    return this.blocker(dir, margin) !== null;
  }

  /** The placement whose footprint a point of the ground lies in (within `margin` metres), if any. */
  blocker(dir: THREE.Vector3, margin: number): string | null {
    _p.copy(dir).multiplyScalar(this.radius);
    for (const g of this.grounds) {
      const dx = _p.x - g.c.x;
      const dy = _p.y - g.c.y;
      const dz = _p.z - g.c.z;
      if (dx * dx + dy * dy + dz * dz > g.far2) continue;
      const u = dx * g.ax.x + dy * g.ax.y + dz * g.ax.z;
      const v = dx * g.az.x + dy * g.az.y + dz * g.az.z;
      if (Math.abs(u) <= g.hx + margin && Math.abs(v) <= g.hz + margin) return g.what;
    }
    return null;
  }
}
