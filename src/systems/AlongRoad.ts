import * as THREE from 'three';
import type { ToonMaterial } from '../art/ArtShaders';
import type { PlanetPath } from '../player/PlanetPath';

/**
 * Distances along one line of the road (a lateral offset `x`): on a road that bends, a metre of arc length is more
 * than a metre on its outer side and less on its inner side (at the last platform the track's line runs 1.12 m per
 * unit). Sampled every 5 cm of arc length over `reach` metres either side of `s0`.
 */
export class RoadLine {
  private readonly ss: number[] = [];
  private readonly ds: number[] = [];

  constructor(path: PlanetPath, readonly s0: number, readonly x: number, reach = 16) {
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const step = 0.05;
    const back: Array<[number, number]> = [];
    let d = 0;
    path.localToWorld(s0, x, 0, a);
    for (let s = s0; d > -reach; s -= step) {
      path.localToWorld(s - step, x, 0, b);
      d -= a.distanceTo(b);
      back.push([s - step, d]);
      a.copy(b);
    }
    for (let i = back.length - 1; i >= 0; i--) { this.ss.push(back[i]![0]); this.ds.push(back[i]![1]); }
    this.ss.push(s0);
    this.ds.push(0);
    d = 0;
    path.localToWorld(s0, x, 0, a);
    for (let s = s0; d < reach; s += step) {
      path.localToWorld(s + step, x, 0, b);
      d += a.distanceTo(b);
      this.ss.push(s + step);
      this.ds.push(d);
      a.copy(b);
    }
  }

  /** Arc length `d` metres from s0 along the line (extrapolated past the sampled reach). */
  sAt(d: number): number {
    return interp(this.ds, this.ss, d);
  }

  /** Metres along the line from s0 to arc length `s`. */
  dAt(s: number): number {
    return interp(this.ss, this.ds, s);
  }
}

function interp(xs: number[], ys: number[], v: number): number {
  const n = xs.length;
  if (v <= xs[0]!) return ys[0]! + ((v - xs[0]!) * (ys[1]! - ys[0]!)) / (xs[1]! - xs[0]!);
  if (v >= xs[n - 1]!) return ys[n - 1]! + ((v - xs[n - 1]!) * (ys[n - 1]! - ys[n - 2]!)) / (xs[n - 1]! - xs[n - 2]!);
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]! <= v) lo = mid;
    else hi = mid;
  }
  const t = (v - xs[lo]!) / (xs[hi]! - xs[lo]!);
  return ys[lo]! + (ys[hi]! - ys[lo]!) * t;
}

/** Where a placed prop stands (its unbent placement): road line, height, full orientation and scale. */
export interface RoadPlacement {
  s: number;
  x: number;
  h: number;
  quaternion: THREE.Quaternion;
  scale: THREE.Vector3;
}

const _obj = new THREE.Matrix4();
const _rel = new THREE.Matrix4();
const _toMesh = new THREE.Matrix4();
const _frameInv = new THREE.Matrix4();
const _q0 = new THREE.Quaternion();
const _qd = new THREE.Quaternion();
const _qm = new THREE.Quaternion();
const _qmInv = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _n = new THREE.Vector3();
const _root = new THREE.Vector3();
const _up = new THREE.Vector3();
const _flat = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);

/**
 * Lay the meshes under `root` (parts of `object`, placed straight at `place`) along the curving road: a vertex keeps
 * its distance along the road (measured on the prop's line, so the prop keeps its length), across it and above it,
 * and its normal turns with the road. The meshes get geometry of their own (released with the prop). Materials that
 * bend props onto the planet in the shader (toon `bend`) would lower the ends a second time: their drop is added
 * back in advance, so the shader's drop leaves every vertex where the road puts it.
 */
export function bendAlongRoad(object: THREE.Object3D, root: THREE.Object3D, place: RoadPlacement, path: PlanetPath, line: RoadLine): void {
  const pos0 = path.localToWorld(place.s, place.x, place.h, new THREE.Vector3());
  _obj.compose(pos0, place.quaternion, place.scale);
  path.quaternionAt(place.s, place.x, 0, _q0);
  _frameInv.compose(pos0, _q0, _one).invert();
  const radius = path.radius;
  const turns = new Map<number, THREE.Quaternion>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || mesh.userData.alongRoad) return;
    // the mesh's frame in the object's: the local matrices up to the object
    _rel.identity();
    for (let p: THREE.Object3D | null = mesh; p && p !== object; p = p.parent) {
      p.updateMatrix();
      _rel.premultiply(p.matrix);
    }
    const toWorld = new THREE.Matrix4().multiplyMatrices(_obj, _rel);
    _toMesh.copy(toWorld).invert();
    _root.setFromMatrixPosition(toWorld);
    _up.copy(_root).normalize();
    toWorld.decompose(_w, _qm, _flat);
    _qmInv.copy(_qm).invert();
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const bent = mats.some((m) => (m as ToonMaterial).isToonMaterial && (m as ToonMaterial).bend);
    const geo = mesh.geometry.clone();
    const position = geo.getAttribute('position') as THREE.BufferAttribute;
    const normal = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;
    for (let i = 0; i < position.count; i++) {
      _v.fromBufferAttribute(position, i).applyMatrix4(toWorld).applyMatrix4(_frameInv);
      // _v: across the road, up, back along it, from the prop's origin
      const sv = line.sAt(-_v.z);
      path.localToWorld(sv, place.x + _v.x, place.h + _v.y, _w);
      if (bent) {
        _flat.subVectors(_w, _root);
        _flat.addScaledVector(_up, -_flat.dot(_up));
        _w.addScaledVector(_up, _flat.lengthSq() / (2 * radius));
      }
      _w.applyMatrix4(_toMesh);
      position.setXYZ(i, _w.x, _w.y, _w.z);
      if (normal) {
        const key = Math.round(sv * 50);
        let turn = turns.get(key);
        if (!turn) {
          turn = path.quaternionAt(key / 50, place.x, 0, new THREE.Quaternion()).multiply(_qd.copy(_q0).invert());
          turns.set(key, turn);
        }
        _n.fromBufferAttribute(normal, i).applyQuaternion(_qm).applyQuaternion(turn).applyQuaternion(_qmInv);
        normal.setXYZ(i, _n.x, _n.y, _n.z);
      }
    }
    position.needsUpdate = true;
    if (normal) normal.needsUpdate = true;
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    geo.userData.unique = true;
    mesh.geometry = geo;
    mesh.userData.alongRoad = true;
  });
}
