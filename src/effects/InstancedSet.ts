import * as THREE from 'three';
import { ToonMaterial } from '../art/ArtShaders';
import type { AssetRegistry } from '../assets/AssetRegistry';

const _m = new THREE.Matrix4();
const _s = new THREE.Vector3();
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const _c = new THREE.Color();

/**
 * A set of instances of one registry asset, rendered with one InstancedMesh per
 * merged material part. Each instance keeps a base pose; effects only change
 * per-instance scale/pose, which keeps thousands of copies cheap.
 */
export class InstancedSet {
  readonly meshes: THREE.InstancedMesh[] = [];
  readonly positions: THREE.Vector3[] = [];
  readonly quaternions: THREE.Quaternion[] = [];
  readonly scales: number[] = [];
  readonly current: number[] = [];
  readonly count: number;
  private dirty = true;
  private disposed = false;
  /** Keep real when a memory turns digital (see `realOnly`). */
  private real = false;

  constructor(registry: AssetRegistry, assetId: string, count: number, parent: THREE.Object3D, castShadow: boolean, color?: THREE.Color) {
    this.count = count;
    this.build(registry, assetId, parent, castShadow, color, null);
    if (!registry.ready([assetId])) {
      // Built from the greybox while the model file was still loading: swap in the model once it arrives.
      void registry.preloadAll([assetId]).then(() => {
        if (this.disposed || !registry.ready([assetId])) return;
        const old = this.meshes.splice(0);
        this.build(registry, assetId, parent, castShadow, color, old[0] ?? null);
        for (const mesh of old) {
          mesh.parent?.remove(mesh);
          mesh.dispose();
        }
      });
    }
    for (let i = 0; i < count; i++) {
      this.positions.push(new THREE.Vector3());
      this.quaternions.push(new THREE.Quaternion());
      this.scales.push(1);
      this.current.push(-1);
    }
  }

  /** One instanced mesh per material part; `from` hands over the poses, colours and count of a previous build. */
  private build(registry: AssetRegistry, assetId: string, parent: THREE.Object3D, castShadow: boolean, color: THREE.Color | undefined, from: THREE.InstancedMesh | null): void {
    const count = this.count;
    for (const part of registry.instancedParts(assetId)) {
      const mesh = new THREE.InstancedMesh(part.geometry, this.real ? realMaterial(part.material) : part.material, Math.max(1, count));
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = castShadow && part.castShadow;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.count = from ? from.count : count;
      if (from) {
        (mesh.instanceMatrix.array as Float32Array).set(from.instanceMatrix.array as Float32Array);
        if (from.instanceColor) {
          for (let i = 0; i < count; i++) {
            from.getColorAt(i, _c);
            mesh.setColorAt(i, _c);
          }
        }
      } else {
        if (color) for (let i = 0; i < count; i++) mesh.setColorAt(i, color);
        for (let i = 0; i < count; i++) mesh.setMatrixAt(i, ZERO);
      }
      mesh.instanceMatrix.needsUpdate = true;
      parent.add(mesh);
      this.meshes.push(mesh);
    }
  }

  /** The copies keep their own look when the memory around them turns digital (data charts stay readable). */
  realOnly(): this {
    this.real = true;
    for (const mesh of this.meshes) mesh.material = realMaterial(mesh.material as THREE.Material);
    return this;
  }

  /** Set instance i to its base pose scaled by k (0 hides it). */
  setScale(i: number, k: number): void {
    if (Math.abs(this.current[i]! - k) < 1e-4) return;
    this.current[i] = k;
    if (k <= 0.0001) {
      for (const mesh of this.meshes) mesh.setMatrixAt(i, ZERO);
    } else {
      const sc = this.scales[i]! * k;
      _m.compose(this.positions[i]!, this.quaternions[i]!, _s.set(sc, sc, sc));
      for (const mesh of this.meshes) mesh.setMatrixAt(i, _m);
    }
    this.dirty = true;
  }

  /** Write an explicit pose (animated instances). */
  setPose(i: number, pos: THREE.Vector3, quat: THREE.Quaternion, scale: number): void {
    this.current[i] = -1;
    if (scale <= 0.0001) {
      for (const mesh of this.meshes) mesh.setMatrixAt(i, ZERO);
    } else {
      _m.compose(pos, quat, _s.set(scale, scale, scale));
      for (const mesh of this.meshes) mesh.setMatrixAt(i, _m);
    }
    this.dirty = true;
  }

  /** Write an explicit pose with a scale per axis (a stretched copy). */
  setPoseScaled(i: number, pos: THREE.Vector3, quat: THREE.Quaternion, scale: THREE.Vector3): void {
    this.current[i] = -1;
    _m.compose(pos, quat, scale);
    for (const mesh of this.meshes) mesh.setMatrixAt(i, _m);
    this.dirty = true;
  }

  /** Only the first `n` instances are submitted to the GPU (instances are kept in appearance order). */
  setVisibleCount(n: number): void {
    const count = Math.max(0, Math.min(this.count, n));
    for (const mesh of this.meshes) mesh.count = count;
  }

  commit(): void {
    if (!this.dirty) return;
    this.dirty = false;
    for (const mesh of this.meshes) mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.disposed = true;
    for (const mesh of this.meshes) {
      mesh.parent?.remove(mesh);
      mesh.dispose();
    }
    this.meshes.length = 0;
  }
}

const realCache = new WeakMap<THREE.Material, THREE.Material>();

/** A shared copy of a toon material that the digital scan passes over. */
function realMaterial(m: THREE.Material): THREE.Material {
  if (!(m as ToonMaterial).isToonMaterial || !(m as ToonMaterial).digital) return m;
  let real = realCache.get(m);
  if (!real) {
    const copy = (m as ToonMaterial).clone();
    copy.digital = false;
    real = copy;
    realCache.set(m, real);
  }
  return real;
}
