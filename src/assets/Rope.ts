import * as THREE from 'three';
import { clamp } from '../core/math';

const _d = new THREE.Vector3();
const _e = new THREE.Vector3();

/** A line between two points that dips below its straight chord, deepest in the middle. */
class SagCurve extends THREE.Curve<THREE.Vector3> {
  readonly a = new THREE.Vector3();
  readonly b = new THREE.Vector3();
  readonly down = new THREE.Vector3(0, -1, 0);
  sag = 0;

  constructor() {
    super();
  }

  override getPoint(t: number, out = new THREE.Vector3()): THREE.Vector3 {
    return out.copy(this.a).lerp(this.b, t).addScaledVector(this.down, this.sag * 4 * t * (1 - t));
  }
}

/**
 * A rope strung between two points in its parent's space (a clothesline from post to post), sagging under its
 * own weight. The tube is rebuilt only when an end or the sag changes; things hanging on it ask for the point of
 * the rope above them.
 */
export class RopeLine {
  readonly mesh: THREE.Mesh;
  private readonly curve = new SagCurve();
  private readonly radius: number;
  private key = '';

  constructor(material: THREE.Material, radius = 0.013) {
    this.radius = radius;
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
    this.mesh.name = 'rope';
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = false;
  }

  /** Ends and sag in the parent's space; `up` is the parent-space up direction the rope dips against. */
  set(a: THREE.Vector3, b: THREE.Vector3, up: THREE.Vector3, sag: number): void {
    const key = [a.x, a.y, a.z, b.x, b.y, b.z, sag].map((v) => Math.round(v * 1000)).join(',');
    if (key === this.key) return;
    this.key = key;
    this.curve.a.copy(a);
    this.curve.b.copy(b);
    this.curve.down.copy(up).normalize().negate();
    this.curve.sag = sag;
    const segments = Math.max(4, Math.min(40, Math.round(a.distanceTo(b) * 3)));
    this.mesh.geometry.dispose();
    this.mesh.geometry = new THREE.TubeGeometry(this.curve, segments, this.radius, 5, false);
  }

  /** Point on the rope at chord parameter t (0 = the first end). */
  pointAt(t: number, out: THREE.Vector3): THREE.Vector3 {
    return this.curve.getPoint(clamp(t, 0, 1), out);
  }

  /** Chord parameter of the rope point nearest to p (p projected onto the straight chord). */
  paramOf(p: THREE.Vector3): number {
    const len2 = _d.copy(this.curve.b).sub(this.curve.a).lengthSq();
    if (len2 < 1e-8) return 0;
    return clamp(_e.copy(p).sub(this.curve.a).dot(_d) / len2, 0, 1);
  }

  get down(): THREE.Vector3 {
    return this.curve.down;
  }

  /** Direction from the first end to the last (parent space). */
  direction(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.curve.b).sub(this.curve.a).normalize();
  }

  dispose(): void {
    this.mesh.geometry.dispose();
  }
}

/** Material shared by the ropes of a scene (the line is thin: plain, slightly warm cotton). */
export function ropeMaterial(color = '#efe6cf'): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.95, metalness: 0 });
}
