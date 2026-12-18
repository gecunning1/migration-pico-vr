import * as THREE from 'three';
import type { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

/*
 * Model files (open-source kits and generated models, see docs/ASSET_CREDITS.md).
 * A file is loaded once and kept; a "kit" file holds many models, each a named
 * top-level object with its origin at the bottom centre, so one download
 * serves a whole scene's vegetation or furniture. Models are handed out as
 * clones (shared geometry and materials) or as baked per-material geometry for
 * instanced drawing.
 */

export interface ModelPart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  castShadow: boolean;
}

export interface ModelFile {
  root: THREE.Object3D;
  byName: Map<string, THREE.Object3D>;
}

let loaderPromise: Promise<GLTFLoader> | null = null;

function gltfLoader(): Promise<GLTFLoader> {
  loaderPromise ??= (async () => {
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
      import('three/examples/jsm/loaders/GLTFLoader.js'),
      import('three/examples/jsm/libs/meshopt_decoder.module.js'),
    ]);
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    return loader;
  })();
  return loaderPromise;
}

/**
 * Geometric kits (tools/geo-kit) paint every part in its flat colour with baked occlusion as vertex colours on one
 * shared `geo…` material; every other kit's vertex colours are masks the game does not use.
 */
export function isGeoMaterial(m: THREE.Material): boolean {
  return m.name.startsWith('geo');
}

/** Float copies of the attributes a baked part needs (kit files store quantized normals, UVs and colours). */
function floatGeometry(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv', 'color'] as const) {
    const attr = src.getAttribute(name) as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
    if (!attr) continue;
    const out = new Float32Array(attr.count * attr.itemSize);
    for (let i = 0; i < attr.count; i++) {
      for (let k = 0; k < attr.itemSize; k++) out[i * attr.itemSize + k] = attr.getComponent(i, k);
    }
    geo.setAttribute(name, new THREE.BufferAttribute(out, attr.itemSize));
  }
  if (src.index) geo.setIndex(Array.from(src.index.array as ArrayLike<number>));
  return geo;
}

export class ModelLibrary {
  private readonly files = new Map<string, Promise<ModelFile | null>>();
  private readonly done = new Map<string, ModelFile>();
  private readonly partsCache = new Map<string, ModelPart[]>();
  private readonly skinned = new WeakMap<THREE.Object3D, boolean>();

  private resolve(url: string): string {
    return new URL(url, document.baseURI).href;
  }

  /** Load a model file once (later calls share the same promise). Null when it fails. */
  load(url: string): Promise<ModelFile | null> {
    let pending = this.files.get(url);
    if (!pending) {
      pending = (async () => {
        try {
          const loader = await gltfLoader();
          const gltf = await loader.loadAsync(this.resolve(url));
          const root = gltf.scene;
          // The people's kits (tools/geo-kit/kits/npc.py): their materials take the people's own light (ART.uFigureLook).
          const people = /geo_npc_/.test(url);
          const byName = new Map<string, THREE.Object3D>();
          for (const child of root.children) byName.set(child.name, child);
          root.traverse((o) => {
            const mesh = o as THREE.Mesh;
            if (!mesh.isMesh) return;
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            for (const m of mats) {
              const std = m as THREE.MeshStandardMaterial;
              if (!std.isMeshStandardMaterial) continue;
              // Pack vertex colours are masks (except the geometric kits' painted colours), and the toon light ignores gloss.
              std.vertexColors = std.vertexColors && isGeoMaterial(std) && Boolean(mesh.geometry.getAttribute('color'));
              std.metalness = 0;
              std.roughness = 1;
              if (people) std.userData.figure = true;
              std.metalnessMap = null;
              std.roughnessMap = null;
              std.aoMap = null;
            }
          });
          root.updateMatrixWorld(true);
          const file: ModelFile = { root, byName };
          this.done.set(url, file);
          return file;
        } catch (error) {
          console.warn('[ModelLibrary] could not load', url, error);
          return null;
        }
      })();
      this.files.set(url, pending);
    }
    return pending;
  }

  loaded(url: string): boolean {
    return this.done.has(url);
  }

  /** The source object of a model (a named object of a kit, or the whole file). Null until loaded. */
  source(url: string, node?: string): THREE.Object3D | null {
    const file = this.done.get(url);
    if (!file) return null;
    if (!node) return file.root;
    return file.byName.get(node) ?? file.root.getObjectByName(node) ?? null;
  }

  /**
   * Whether a kit model is a jointed figure (tools/geo-kit/figure.py: segments `<node>_torso`, `<node>_head`… hang
   * under it at their joints). Such a model is never baked into one merged mesh: the game moves its segments.
   */
  jointed(url: string, node?: string): boolean {
    if (!node) return false;
    const src = this.source(url, node);
    return Boolean(src?.children.some((c) => c.name === `${node}_torso`));
  }

  /**
   * A clone (sharing geometry and materials) of a loaded model, reset to the origin. A skinned figure (the people of
   * tools/geo-kit/kits/npc.py) is cloned with its own skeleton, its skin bound to the copy's bones.
   */
  instantiate(url: string, node?: string): THREE.Object3D | null {
    const src = this.source(url, node);
    if (!src) return null;
    let skinned = this.skinned.get(src);
    if (skinned === undefined) {
      skinned = false;
      src.traverse((o) => { skinned ||= Boolean((o as THREE.SkinnedMesh).isSkinnedMesh); });
      this.skinned.set(src, skinned);
    }
    const clone = skinned ? cloneSkinned(src) : src.clone(true);
    if (node) {
      clone.position.set(0, 0, 0);
      clone.quaternion.identity();
    }
    return clone;
  }

  /**
   * Geometry per material, baked into the model's own frame (kit objects keep
   * their scale), for instanced or merged drawing. Cached per model.
   */
  parts(url: string, node?: string): ModelPart[] | null {
    const key = `${url}#${node ?? ''}`;
    const hit = this.partsCache.get(key);
    if (hit) return hit;
    const src = this.source(url, node);
    if (!src) return null;
    src.updateMatrixWorld(true);
    // Bake relative to the model's own origin (a kit object's placement is ignored, its scale kept).
    const inv = new THREE.Matrix4().compose(new THREE.Vector3().setFromMatrixPosition(src.matrixWorld), new THREE.Quaternion().setFromRotationMatrix(src.matrixWorld), new THREE.Vector3(1, 1, 1)).invert();
    if (!node) inv.identity();
    const buckets = new Map<THREE.Material, { geos: THREE.BufferGeometry[]; castShadow: boolean }>();
    const m = new THREE.Matrix4();
    src.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const groups = Array.isArray(mesh.material) && mesh.geometry.groups.length ? mesh.geometry.groups : [{ start: 0, count: Infinity, materialIndex: 0 }];
      m.multiplyMatrices(inv, mesh.matrixWorld);
      for (const g of groups) {
        const mat = mats[g.materialIndex ?? 0];
        if (!mat) continue;
        let geo = floatGeometry(mesh.geometry);
        if (!(mat as THREE.MeshStandardMaterial).vertexColors) geo.deleteAttribute('color');
        if (groups.length > 1 && geo.index) {
          const idx = Array.from(geo.index.array as ArrayLike<number>).slice(g.start, g.count === Infinity ? undefined : g.start + g.count);
          geo.setIndex(idx);
        }
        geo = geo.applyMatrix4(m);
        let bucket = buckets.get(mat);
        if (!bucket) {
          bucket = { geos: [], castShadow: mesh.castShadow };
          buckets.set(mat, bucket);
        }
        bucket.geos.push(geo);
      }
    });
    const parts: ModelPart[] = [];
    for (const [material, bucket] of buckets) {
      const geometry = bucket.geos.length === 1 ? bucket.geos[0]! : mergeIndexed(bucket.geos);
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      parts.push({ geometry, material, castShadow: bucket.castShadow });
    }
    this.partsCache.set(key, parts);
    return parts;
  }

  /** Bounds of a loaded model in its own frame (scaled like the kit object). */
  bounds(url: string, node?: string): THREE.Box3 | null {
    const parts = this.parts(url, node);
    if (!parts) return null;
    const box = new THREE.Box3();
    for (const p of parts) if (p.geometry.boundingBox) box.union(p.geometry.boundingBox);
    return box;
  }
}

/** Merge indexed geometries with the same attributes. */
function mergeIndexed(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const names = ['position', 'normal', 'uv', 'color'].filter((n) => geos.every((g) => g.getAttribute(n)));
  let vertices = 0;
  let indices = 0;
  for (const g of geos) {
    vertices += g.getAttribute('position').count;
    indices += g.index ? g.index.count : g.getAttribute('position').count;
  }
  const out = new THREE.BufferGeometry();
  for (const name of names) {
    const size = (geos[0]!.getAttribute(name) as THREE.BufferAttribute).itemSize;
    const arr = new Float32Array(vertices * size);
    let o = 0;
    for (const g of geos) {
      const a = g.getAttribute(name) as THREE.BufferAttribute;
      arr.set(a.array as Float32Array, o);
      o += a.count * size;
    }
    out.setAttribute(name, new THREE.BufferAttribute(arr, size));
  }
  const index = vertices > 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
  let io = 0;
  let base = 0;
  for (const g of geos) {
    const count = g.getAttribute('position').count;
    if (g.index) {
      const src = g.index.array as ArrayLike<number>;
      for (let i = 0; i < src.length; i++) index[io++] = src[i]! + base;
    } else {
      for (let i = 0; i < count; i++) index[io++] = i + base;
    }
    base += count;
  }
  out.setIndex(new THREE.BufferAttribute(index, 1));
  return out;
}

/** One library for the whole game. */
export const models = new ModelLibrary();
