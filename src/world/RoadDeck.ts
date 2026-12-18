import * as THREE from 'three';
import { ToonMaterial } from '../art/ArtShaders';
import type { DeckSpec, PathSpec } from '../core/Config';
import { createFrame, type PlanetPath } from '../player/PlanetPath';

interface DeckStyle {
  /** Colours of the deck's sides and underside, the railings, the supports. */
  side: string;
  under: string;
  rail: string;
  pier: string;
  depth: number;
  railing: number;
  piers: number;
}

const STYLES: Record<NonNullable<DeckSpec['style']>, DeckStyle> = {
  // boards on thin stilts: a narrow wooden bridge
  plank: { side: '#8a6a4a', under: '#5f4a36', rail: '#7a5c3e', pier: '#6b5440', depth: 0.16, railing: 0.95, piers: 3.2 },
  // a slab on piers: the elevated road of a city
  concrete: { side: '#c4c0b6', under: '#8f8b84', rail: '#d8d4ca', pier: '#b3afa6', depth: 0.9, railing: 1.05, piers: 11 },
  // a gangway of grey steel
  steel: { side: '#7d8a96', under: '#59636c', rail: '#e0b84a', pier: '#6c7884', depth: 0.32, railing: 1.05, piers: 6 },
};

const _f = createFrame();

/** Triangles with per-vertex colours, in world coordinates (the planet centre is the origin). */
class Builder {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly col: number[] = [];

  /** A quad a-b-c-d (counter-clockwise seen from its front), one normal, one colour. */
  quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, n: THREE.Vector3, color: THREE.Color): void {
    for (const v of [a, b, c, a, c, d]) {
      this.pos.push(v.x, v.y, v.z);
      this.nor.push(n.x, n.y, n.z);
      this.col.push(color.r, color.g, color.b);
    }
  }

  /** A box standing at path place (s, x) from height h0 to h1 over the road: `w` across the road, `d` along it. */
  post(path: PlanetPath, s: number, x: number, h0: number, h1: number, w: number, d: number, color: THREE.Color): void {
    path.localFrame(s, x, h0, _f);
    const o = _f.pos.clone();
    const R = _f.right.clone().multiplyScalar(w / 2);
    const T = _f.tangent.clone().multiplyScalar(d / 2);
    const U = _f.up.clone().multiplyScalar(h1 - h0);
    const corner = (sx: number, st: number, su: number): THREE.Vector3 => o.clone().addScaledVector(R, sx).addScaledVector(T, st).addScaledVector(U, su);
    const n = (v: THREE.Vector3, k: number): THREE.Vector3 => v.clone().normalize().multiplyScalar(k);
    // its four sides and its top
    this.quad(corner(1, -1, 0), corner(1, 1, 0), corner(1, 1, 1), corner(1, -1, 1), n(R, 1), color);
    this.quad(corner(-1, 1, 0), corner(-1, -1, 0), corner(-1, -1, 1), corner(-1, 1, 1), n(R, -1), color);
    this.quad(corner(1, 1, 0), corner(-1, 1, 0), corner(-1, 1, 1), corner(1, 1, 1), n(T, 1), color);
    this.quad(corner(-1, -1, 0), corner(1, -1, 0), corner(1, -1, 1), corner(-1, -1, 1), n(T, -1), color);
    this.quad(corner(-1, -1, 1), corner(1, -1, 1), corner(1, 1, 1), corner(-1, 1, 1), n(U, 1), color);
  }

  geometry(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    geo.computeBoundingSphere();
    return geo;
  }
}

/**
 * The structure under the road where a branch road lifts off the ground (world.json `path.detours[].deck`): the deck's
 * sides and underside following the road's edges, railings along both edges, and supports down to the planet every
 * few metres — boards on stilts, a slab on piers, a steel gangway. Built once in world coordinates (like the road), drawn
 * only while the player is near its branch.
 */
export class RoadDeck {
  readonly group = new THREE.Group();
  private readonly parts: Array<{ mesh: THREE.Mesh; s0: number; s1: number }> = [];

  constructor(path: PlanetPath, spec: PathSpec, widthAt: (s: number) => number) {
    this.group.name = 'road-deck';
    for (const range of path.detours) {
      const deck = spec.detours?.find((d) => d.id === range.id)?.deck;
      if (!deck || range.maxLift <= 0.05) continue;
      const style = { ...STYLES[deck.style ?? 'plank'] };
      if (deck.depth !== undefined) style.depth = deck.depth;
      if (deck.railing !== undefined) style.railing = deck.railing === false ? 0 : deck.railing;
      if (deck.piers !== undefined) style.piers = deck.piers;
      const mesh = new THREE.Mesh(this.build(path, range.s0, range.s1, style, deck.style ?? 'plank', widthAt), new ToonMaterial({ vertexColors: true, bend: false, side: THREE.DoubleSide }));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.name = `road-deck:${range.id}`;
      mesh.visible = false;
      this.group.add(mesh);
      this.parts.push({ mesh, s0: range.s0, s1: range.s1 });
    }
  }

  private build(path: PlanetPath, s0: number, s1: number, style: DeckStyle, kind: string, widthAt: (s: number) => number): THREE.BufferGeometry {
    const b = new Builder();
    const side = new THREE.Color(style.side);
    const under = new THREE.Color(style.under);
    const rail = new THREE.Color(style.rail);
    const pier = new THREE.Color(style.pier);
    const step = 0.5;
    const top = 0.03;
    const edge = (s: number, x: number, h: number, out: THREE.Vector3): THREE.Vector3 => path.localToWorld(s, x, h, out);
    const lifted = (s: number): boolean => path.liftAt(s) > 0.04;
    // the deck's sides and underside, wherever it stands off the ground
    for (let s = s0; s < s1 - 1e-6; s += step) {
      const sn = Math.min(s1, s + step);
      if (!lifted(s) && !lifted(sn)) continue;
      const w0 = widthAt(s) / 2;
      const w1 = widthAt(sn) / 2;
      const d0 = Math.min(style.depth, path.liftAt(s) + 0.05);
      const d1 = Math.min(style.depth, path.liftAt(sn) + 0.05);
      path.localFrame(s, 0, 0, _f);
      const right = _f.right.clone();
      const down = _f.up.clone().negate();
      for (const sign of [-1, 1]) {
        const a = edge(s, sign * w0, -d0, new THREE.Vector3());
        const c = edge(sn, sign * w1, top, new THREE.Vector3());
        const bb = edge(sn, sign * w1, -d1, new THREE.Vector3());
        const d = edge(s, sign * w0, top, new THREE.Vector3());
        if (sign > 0) b.quad(a, bb, c, d, right, side);
        else b.quad(bb, a, d, c, right.clone().negate(), side);
      }
      b.quad(edge(s, w0, -d0, new THREE.Vector3()), edge(s, -w0, -d0, new THREE.Vector3()), edge(sn, -w1, -d1, new THREE.Vector3()), edge(sn, w1, -d1, new THREE.Vector3()), down, under);
      // a concrete parapet or the rails, along both edges
      if (style.railing > 0) {
        const hr = style.railing;
        for (const sign of [-1, 1]) {
          const x0 = sign * (w0 - (kind === 'concrete' ? 0.14 : 0.04));
          const x1 = sign * (w1 - (kind === 'concrete' ? 0.14 : 0.04));
          const n = right.clone().multiplyScalar(-sign);
          if (kind === 'concrete') {
            // inner face of the parapet, and its top
            const a = edge(s, x0, top, new THREE.Vector3());
            const c = edge(sn, x1, hr, new THREE.Vector3());
            const bb = edge(sn, x1, top, new THREE.Vector3());
            const d = edge(s, x0, hr, new THREE.Vector3());
            if (sign > 0) b.quad(bb, a, d, c, n, rail);
            else b.quad(a, bb, c, d, n, rail);
            const t0 = edge(s, x0, hr, new THREE.Vector3());
            const t1 = edge(sn, x1, hr, new THREE.Vector3());
            const t2 = edge(sn, sign * w1, hr, new THREE.Vector3());
            const t3 = edge(s, sign * w0, hr, new THREE.Vector3());
            const up = _f.up.clone();
            if (sign > 0) b.quad(t0, t1, t2, t3, up, rail);
            else b.quad(t1, t0, t3, t2, up, rail);
          } else {
            // top rail (and a middle one): thin bars along the edge
            for (const h of kind === 'steel' ? [hr, hr * 0.62, hr * 0.28] : [hr, hr * 0.5]) {
              const t = kind === 'steel' ? 0.045 : 0.07;
              const a = edge(s, x0, h - t, new THREE.Vector3());
              const c = edge(sn, x1, h, new THREE.Vector3());
              const bb = edge(sn, x1, h - t, new THREE.Vector3());
              const d = edge(s, x0, h, new THREE.Vector3());
              b.quad(bb, a, d, c, n, rail);
              b.quad(a, bb, c, d, n.clone().negate(), rail);
              const up = _f.up.clone();
              b.quad(edge(s, x0 - sign * t, h, new THREE.Vector3()), d, c, edge(sn, x1 - sign * t, h, new THREE.Vector3()), up, rail);
            }
          }
        }
      }
    }
    // posts of the railings, and the supports down to the ground
    if (style.railing > 0 && kind !== 'concrete') {
      for (let s = s0; s <= s1; s += 1.6) {
        if (!lifted(s)) continue;
        const w = widthAt(s) / 2;
        for (const sign of [-1, 1]) b.post(path, s, sign * (w - 0.04), 0, style.railing, kind === 'steel' ? 0.05 : 0.08, kind === 'steel' ? 0.05 : 0.08, rail);
      }
    }
    if (style.piers > 0) {
      for (let s = s0 + style.piers / 2; s <= s1; s += style.piers) {
        const lift = path.liftAt(s);
        if (lift < style.depth + 0.35) continue;
        const w = widthAt(s) / 2;
        const bottom = -lift - 0.4;
        if (kind === 'concrete') {
          b.post(path, s, 0, bottom, -style.depth, 1.1, 1.1, pier);
          b.post(path, s, 0, -style.depth - 0.5, -style.depth, w * 2 - 0.4, 1.3, pier);
        } else {
          const t = kind === 'steel' ? 0.16 : 0.13;
          for (const sign of [-1, 1]) b.post(path, s, sign * (w - 0.14), bottom, -style.depth, t, t, pier);
          // a beam across under the deck, and one lower down between the two legs
          b.post(path, s, 0, -style.depth - 0.12, -style.depth, w * 2 - 0.1, t, pier);
          if (lift > 2.2) b.post(path, s, 0, -lift * 0.5 - 0.06, -lift * 0.5 + 0.06, w * 2 - 0.3, t * 0.8, pier);
        }
      }
    }
    return b.geometry();
  }

  /** Each branch's deck shows while the player is on the way to it, on it, or just past it. */
  update(playerS: number, all: boolean): void {
    for (const part of this.parts) part.mesh.visible = all || (playerS > part.s0 - 140 && playerS < part.s1 + 30);
  }

  dispose(): void {
    for (const part of this.parts) {
      part.mesh.geometry.dispose();
      (part.mesh.material as THREE.Material).dispose();
    }
    this.parts.length = 0;
    this.group.clear();
  }
}
