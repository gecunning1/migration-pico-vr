import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { FigureRole } from '../core/Config';
import { DEG } from '../core/math';

/*
 * Occupation accessories for the data figures: a school bag for pupils, a
 * hard hat for workers, a mortarboard for graduates… Each role is one merged,
 * vertex-coloured geometry in the figure's own space (person height 1: feet at
 * y = -0.5, head centre y = 0.352 with radius 0.148, body radius 0.183, the
 * figure faces +Z toward the viewer), instanced with the same transforms as
 * the figures that wear it.
 */

export const FIGURE_ROLES = ['pupil', 'student', 'graduate', 'worker', 'vendor', 'farmer', 'office', 'passenger', 'phone'] as const satisfies readonly FigureRole[];

type Shape = 'box' | 'cylinder' | 'cone' | 'sphere' | 'dome';

interface Part {
  shape: Shape;
  /** box: [w, h, d]; cylinder: [rTop, rBottom, h]; cone: [r, h]; sphere / dome: [r]. */
  size: number[];
  pos: [number, number, number];
  rot?: [number, number, number];
  scale?: [number, number, number];
  color: string;
  segments?: number;
}

const PARTS: Record<(typeof FIGURE_ROLES)[number], Part[]> = {
  // A green canvas satchel slung across the body and a red scarf: a pupil in the 1980s.
  pupil: [
    { shape: 'box', size: [0.032, 0.5, 0.018], pos: [0.03, -0.01, 0.19], rot: [0, 0, 38], color: '#55622b' },
    { shape: 'box', size: [0.19, 0.16, 0.08], pos: [0.165, -0.22, 0.11], rot: [0, 28, 0], color: '#6f7d3b' },
    { shape: 'box', size: [0.196, 0.07, 0.086], pos: [0.165, -0.155, 0.113], rot: [0, 28, 0], color: '#5b682f' },
    { shape: 'sphere', size: [0.02], pos: [0.19, -0.165, 0.163], color: '#d63a2c', segments: 8 },
    { shape: 'cone', size: [0.08, 0.13], pos: [0, 0.115, 0.17], rot: [0, 0, 180], scale: [1, 1, 0.28], color: '#e0352b', segments: 3 },
    { shape: 'sphere', size: [0.027], pos: [0, 0.18, 0.168], color: '#e0352b', segments: 8 },
  ],
  // A red backpack, wider than the body so it shows on both sides, with straps over the chest.
  student: [
    { shape: 'box', size: [0.44, 0.34, 0.14], pos: [0, -0.03, -0.23], color: '#c03b33' },
    { shape: 'box', size: [0.44, 0.06, 0.145], pos: [0, 0.14, -0.23], color: '#a3312b' },
    { shape: 'box', size: [0.26, 0.12, 0.05], pos: [0, -0.1, -0.32], color: '#a3312b' },
    { shape: 'box', size: [0.05, 0.25, 0.02], pos: [-0.08, -0.03, 0.183], color: '#b5352e' },
    { shape: 'box', size: [0.05, 0.25, 0.02], pos: [0.08, -0.03, 0.183], color: '#b5352e' },
  ],
  // Mortarboard with a golden tassel.
  graduate: [
    { shape: 'cylinder', size: [0.14, 0.15, 0.08], pos: [0, 0.455, 0], color: '#25262c', segments: 14 },
    { shape: 'box', size: [0.34, 0.022, 0.34], pos: [0, 0.5, 0], rot: [0, 45, 0], color: '#1b1c21' },
    { shape: 'sphere', size: [0.02], pos: [0, 0.515, 0], color: '#e2b23d', segments: 8 },
    { shape: 'box', size: [0.012, 0.13, 0.012], pos: [0.232, 0.44, 0], color: '#e2b23d' },
  ],
  // Yellow safety helmet with a ridge and a brim.
  worker: [
    { shape: 'dome', size: [0.168], pos: [0, 0.37, 0], scale: [1, 0.86, 1.04], color: '#f2bf2a', segments: 18 },
    { shape: 'cylinder', size: [0.2, 0.205, 0.022], pos: [0, 0.372, 0.028], color: '#e3ad1f', segments: 18 },
    { shape: 'box', size: [0.036, 0.03, 0.28], pos: [0, 0.505, 0], color: '#f8cf4a' },
  ],
  // Shopkeeper: blue apron and a white cap.
  vendor: [
    { shape: 'box', size: [0.27, 0.34, 0.02], pos: [0, -0.15, 0.19], color: '#3f78b6' },
    { shape: 'box', size: [0.15, 0.1, 0.02], pos: [0, 0.03, 0.181], color: '#3f78b6' },
    { shape: 'cylinder', size: [0.13, 0.125, 0.1], pos: [0, 0.48, 0], color: '#f6f4ee', segments: 14 },
    { shape: 'sphere', size: [0.14], pos: [0, 0.535, 0], scale: [1, 0.5, 1], color: '#ffffff', segments: 14 },
  ],
  // Woven conical straw hat.
  farmer: [
    { shape: 'cone', size: [0.28, 0.13], pos: [0, 0.525, 0], color: '#d9b867', segments: 18 },
    { shape: 'cylinder', size: [0.15, 0.155, 0.024], pos: [0, 0.47, 0], color: '#a97f3e', segments: 18 },
  ],
  // Office worker: a tie and a briefcase.
  office: [
    { shape: 'box', size: [0.034, 0.15, 0.012], pos: [0, 0.03, 0.188], color: '#a23a32' },
    { shape: 'box', size: [0.05, 0.04, 0.014], pos: [0, 0.1, 0.183], color: '#8a2f29' },
    { shape: 'box', size: [0.2, 0.15, 0.055], pos: [0.27, -0.25, 0.02], color: '#4e3627' },
    { shape: 'box', size: [0.08, 0.026, 0.02], pos: [0.27, -0.16, 0.02], color: '#3b281d' },
  ],
  // Traveller with a rolling suitcase.
  passenger: [
    { shape: 'box', size: [0.2, 0.28, 0.12], pos: [0.31, -0.36, 0], color: '#3e8e96' },
    { shape: 'box', size: [0.2, 0.03, 0.125], pos: [0.31, -0.3, 0], color: '#2f7178' },
    { shape: 'box', size: [0.014, 0.18, 0.014], pos: [0.31, -0.13, -0.04], color: '#8d969c' },
    { shape: 'box', size: [0.09, 0.022, 0.022], pos: [0.31, -0.04, -0.04], color: '#6b7378' },
  ],
  // A glowing phone held up in front of the chest.
  phone: [
    { shape: 'box', size: [0.09, 0.155, 0.018], pos: [0.05, 0.06, 0.225], rot: [-28, 0, 0], color: '#e6f7ff' },
  ],
};

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

function partGeometry(part: Part): THREE.BufferGeometry {
  const [a = 0.1, b = a, c = 0.1] = part.size;
  const seg = part.segments ?? 12;
  switch (part.shape) {
    case 'cylinder': return new THREE.CylinderGeometry(a, b, c, seg);
    case 'cone': return new THREE.ConeGeometry(a, b, seg);
    case 'sphere': return new THREE.SphereGeometry(a, seg, Math.max(6, Math.round(seg * 0.66)));
    case 'dome': return new THREE.SphereGeometry(a, seg, Math.max(4, Math.round(seg * 0.35)), 0, Math.PI * 2, 0, Math.PI / 2);
    default: return new THREE.BoxGeometry(a, b, c);
  }
}

const cache = new Map<string, THREE.BufferGeometry>();

/** Merged accessory geometry of a role (cached). */
export function figureAccessoryGeometry(role: (typeof FIGURE_ROLES)[number]): THREE.BufferGeometry {
  let geo = cache.get(role);
  if (geo) return geo;
  const parts = PARTS[role].map((part) => {
    const g = partGeometry(part);
    const rot = part.rot ?? [0, 0, 0];
    _e.set(rot[0] * DEG, rot[1] * DEG, rot[2] * DEG);
    _q.setFromEuler(_e);
    const sc = part.scale ?? [1, 1, 1];
    _m.compose(_p.set(part.pos[0], part.pos[1], part.pos[2]), _q, _s.set(sc[0], sc[1], sc[2]));
    const flat = g.toNonIndexed().applyMatrix4(_m);
    g.dispose();
    _c.set(part.color);
    const colors = new Float32Array(flat.getAttribute('position').count * 3);
    for (let i = 0; i < colors.length; i += 3) {
      colors[i] = _c.r;
      colors[i + 1] = _c.g;
      colors[i + 2] = _c.b;
    }
    flat.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return flat;
  });
  geo = mergeGeometries(parts) ?? parts[0]!;
  for (const p of parts) if (p !== geo) p.dispose();
  geo.computeBoundingSphere();
  cache.set(role, geo);
  return geo;
}
