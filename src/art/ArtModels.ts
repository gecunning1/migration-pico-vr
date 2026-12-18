import * as THREE from 'three';
import { FoliageMaterial, ToonMaterial } from './ArtShaders';
import {
  haystackGeometry,
  logGeometry,
  rockGeometry,
  stumpGeometry,
  treeCanopyGeometry,
  treeTrunkGeometry,
  type RockKind,
  type TreeShape,
} from './ArtGeometry';
import { trainDoorLeafModel, trainDoorwayModel } from './TrainDoor';

/*
 * Procedural stylized props for the asset registry (`"type": "procedural"`
 * assets) and the toon conversion applied to every prop of a node that opts
 * into an art style. Geometry and materials are cached and shared.
 */

const geometries = new Map<string, THREE.BufferGeometry>();
const materials = new Map<string, THREE.Material>();

export function cachedGeometry(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
  let geo = geometries.get(key);
  if (!geo) {
    geo = make();
    geometries.set(key, geo);
  }
  return geo;
}

export function cachedMaterial<T extends THREE.Material>(key: string, make: () => T): T {
  let mat = materials.get(key) as T | undefined;
  if (!mat) {
    mat = make();
    materials.set(key, mat);
  }
  return mat;
}

const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const str = (v: unknown, fallback: string): string => (typeof v === 'string' ? v : fallback);

/** Tree crown silhouettes: round shade tree, tall poplar-like, wide spreading. */
export const TREE_PRESETS: Record<string, Omit<TreeShape, 'seed'>> = {
  round: { height: 2.1, crown: 1.85, clumps: 5 },
  tall: { height: 3.0, crown: 1.45, clumps: 4, squash: 1.35 },
  wide: { height: 1.7, crown: 2.3, clumps: 6, squash: 0.78 },
  bush: { height: -0.35, crown: 0.75, clumps: 3, squash: 0.8, density: 0.8 },
};

export function treeShape(params: Record<string, unknown>): TreeShape {
  const preset = TREE_PRESETS[str(params.preset, 'round')] ?? TREE_PRESETS.round!;
  return {
    ...preset,
    seed: num(params.seed, 1),
    height: num(params.height, preset.height),
    crown: num(params.crown, preset.crown),
    dark: typeof params.dark === 'string' ? params.dark : preset.dark,
    light: typeof params.light === 'string' ? params.light : preset.light,
  };
}

export function barkMaterial(): ToonMaterial {
  return cachedMaterial('bark', () => new ToonMaterial({ color: '#6b4a33', sway: true }));
}

/** Crown material; a tint nudges the painted greens (autumn or sunny trees) without repainting them. */
export function foliageMaterial(tint?: string): FoliageMaterial {
  const key = `foliage|${tint ?? ''}`;
  return cachedMaterial(key, () => {
    const mat = new FoliageMaterial();
    if (tint) mat.color.set('#ffffff').lerp(new THREE.Color(tint), 0.45);
    return mat;
  });
}

export function woodMaterial(): ToonMaterial {
  return cachedMaterial('wood', () => new ToonMaterial({ vertexColors: true }));
}

export function rockMaterial(color = '#a6aeb5'): ToonMaterial {
  return cachedMaterial(`rock|${color}`, () => new ToonMaterial({ color, vertexColors: true }));
}

function mesh(geometry: THREE.BufferGeometry, material: THREE.Material, castShadow = true): THREE.Mesh {
  const m = new THREE.Mesh(geometry, material);
  m.castShadow = castShadow;
  m.receiveShadow = true;
  return m;
}

/**
 * Build a procedural stylized prop. Generators: tree (preset round / tall / wide),
 * bush, rock (kind boulder / slab / flat / pebble), log, stump, haystack, and the high-speed train's open
 * doorway (trainDoorway) with its plug door leaf (trainDoorLeaf, see TrainDoor).
 */
export function createArtModel(generator: string, params: Record<string, unknown> = {}, tint?: string): THREE.Group {
  const group = new THREE.Group();
  const seed = num(params.seed, 1);
  switch (generator) {
    case 'tree':
    case 'bush': {
      const shape = treeShape(generator === 'bush' ? { preset: 'bush', ...params } : params);
      const key = JSON.stringify(shape);
      if (generator === 'tree') group.add(mesh(cachedGeometry(`trunk|${key}`, () => treeTrunkGeometry(shape)), barkMaterial()));
      const crown = mesh(cachedGeometry(`crown|${key}`, () => treeCanopyGeometry(shape)), foliageMaterial(tint ?? (typeof params.tint === 'string' ? params.tint : undefined)));
      crown.name = 'crown';
      group.add(crown);
      break;
    }
    case 'rock': {
      const kind = str(params.kind, 'boulder') as RockKind;
      const moss = num(params.moss, 0);
      group.add(mesh(cachedGeometry(`rock|${kind}|${seed}|${moss}`, () => rockGeometry(seed, kind, moss)), rockMaterial(tint ?? str(params.color, '#a6aeb5'))));
      break;
    }
    case 'log': {
      const length = num(params.length, 2.1);
      const radius = num(params.radius, 0.22);
      group.add(mesh(cachedGeometry(`log|${seed}|${length}|${radius}`, () => logGeometry(seed, length, radius)), woodMaterial()));
      break;
    }
    case 'stump': {
      const radius = num(params.radius, 0.34);
      const height = num(params.height, 0.5);
      group.add(mesh(cachedGeometry(`stump|${seed}|${radius}|${height}`, () => stumpGeometry(seed, radius, height)), woodMaterial()));
      break;
    }
    case 'haystack':
      group.add(mesh(cachedGeometry(`haystack|${seed}`, () => haystackGeometry(seed)), woodMaterial()));
      break;
    case 'trainDoorway':
      group.add(trainDoorwayModel());
      break;
    case 'trainDoorLeaf':
      group.add(trainDoorLeafModel());
      break;
    default:
      group.add(mesh(cachedGeometry('missing', () => new THREE.BoxGeometry(0.6, 0.6, 0.6).translate(0, 0.3, 0)), cachedMaterial('missing', () => new ToonMaterial({ color: '#ff4fb4' }))));
      break;
  }
  return group;
}

/** A toon copy of a standard material: same colours and maps, diffuse only. `bend: false` keeps it off the planet bend. */
export function toonFromStandard(src: THREE.MeshStandardMaterial, wind = false, bend = true): ToonMaterial {
  const mat = new ToonMaterial({ bend });
  THREE.MeshStandardMaterial.prototype.copy.call(mat, src);
  mat.metalness = 0;
  mat.metalnessMap = null;
  mat.roughness = 1;
  mat.roughnessMap = null;
  // Painted shapes read better with smooth bands than with facets.
  mat.flatShading = false;
  // (the people's clothes, skin and faces keep their own light: see ART.uFigureLook)
  mat.figure = src.userData.figure === true;
  mat.userData = {};
  if (wind) {
    // Model kits name their materials after what they paint: leaves flutter, bark sways with them,
    // grass and flowers (a few decimetres tall) bend much further for their size.
    const name = src.name.toLowerCase();
    if (name.startsWith('geovc')) {
      // The geometric kits: a tree is solid blobs of colour, crown, trunk, the cloth on it and its fruit alike. The
      // whole of it bends from its foot as one body (every part by the same rule), with no leaf flutter: blobs whose
      // faces flutter apart, or a trunk swaying inside a crown that stays still, shiver instead of sway.
      mat.sway = true;
      if (/grass|flower/.test(name)) {
        mat.card = true;
        mat.swayAmp.value = 22;
      }
    } else if (/leaf|leaves|pine|foliage|needle/.test(name)) {
      mat.sway = mat.flutter = mat.card = true;
    } else if (/bark|trunk|branch/.test(name)) {
      mat.sway = true;
    } else if (/grass|flower|clover|fern|plant|petal|reed|crop|wheat/.test(name)) {
      mat.sway = mat.card = true;
      mat.swayAmp.value = 22;
    }
  }
  mat.needsUpdate = true;
  return mat;
}

const toonCache = new WeakMap<THREE.Material, ToonMaterial>();
const windCache = new WeakMap<THREE.Material, ToonMaterial>();
const flatCache = new WeakMap<THREE.Material, ToonMaterial>();

/** The shared toon version of a (shared) model material. */
export function sharedToon(m: THREE.Material, wind = false, bend = true): THREE.Material {
  if ((m as ToonMaterial).isToonMaterial || !(m as THREE.MeshStandardMaterial).isMeshStandardMaterial) return m;
  const cache = !bend ? flatCache : wind ? windCache : toonCache;
  let shared = cache.get(m);
  if (!shared) {
    shared = toonFromStandard(m as THREE.MeshStandardMaterial, wind, bend);
    cache.set(m, shared);
  }
  return shared;
}

/**
 * Switch every standard material under `root` to the toon model. Shared
 * materials map to one shared toon material; unique (animated) ones get their
 * own copy, which is disposed with the object. Signs and already stylized
 * materials are left alone. `wind` lets model foliage move (see toonFromStandard); `bend: false` keeps the parts off
 * the planet bend (boards laid over a model, lowered with its facade instead).
 */
export function toonify(root: THREE.Object3D, unique = false, wind = false, bend = true): void {
  const swap = (m: THREE.Material): THREE.Material => {
    if ((m as ToonMaterial).isToonMaterial || !(m as THREE.MeshStandardMaterial).isMeshStandardMaterial) return m;
    const own = unique || Boolean(m.userData.unique);
    if (!own) return sharedToon(m, wind, bend);
    const copy = toonFromStandard(m as THREE.MeshStandardMaterial, wind, bend);
    copy.userData.unique = true;
    if (m.userData.unique) m.dispose();
    return copy;
  };
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || m.userData.label) return;
    m.material = Array.isArray(m.material) ? m.material.map(swap) : swap(m.material);
  });
}
