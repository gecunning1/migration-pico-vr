import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createArtModel, sharedToon, toonify } from '../art/ArtModels';
import type { ToonMaterial } from '../art/ArtShaders';
import { createAtmosMesh, isAtmosShape, type AtmosShape } from '../art/Atmos';
import type { AssetConfig, AssetPartConfig, AssetRegistryConfig, ColliderConfig } from '../core/Config';
import { DEG } from '../core/math';
import { acquireTextTexture, releaseTextKey, type TextTextureOptions } from '../systems/TextRenderer';
import { models } from './ModelLibrary';
import { getMaterial, getShapeGeometry, type MaterialSpec } from './Primitives';
import { modelArrivals } from './modelArrivals';

export interface CreateOptions {
  color?: string;
  label?: string;
  uniqueMaterials?: boolean;
  castShadow?: boolean;
  /** Merge all non-label parts into one mesh per material (static props: far fewer draw calls). */
  merge?: boolean;
  /** Draw with the stylized toon light (props of nodes with an art style). */
  toon?: boolean;
  /** false: kept off the planet bend of the toon light (a building tilted over the road, see PlacedObjectConfig.bend). */
  bend?: boolean;
}

export interface InstancedPart {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
  castShadow: boolean;
}

interface LabelRef {
  /** The Chinese original (drawn in the current language). */
  text: string;
  options: TextTextureOptions;
  /** The texture's cache key. */
  key: string;
  /** The board the text fits in (`size`) and the part's own stretch (`scale`). */
  box: [w: number, h: number, sx: number, sy: number];
}

/** A label's mesh sized to its texture: as wide as the board allows at its height. */
function fitLabel(mesh: THREE.Object3D, aspect: number, box: LabelRef['box']): void {
  const [w, h, sx, sy] = box;
  const width = Math.min(w, aspect * h);
  mesh.scale.set(width * sx, (width / aspect) * sy, 1);
}

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3();
const _x = new THREE.Vector3();
const _z = new THREE.Vector3();

/**
 * Billboard labels (speech lines over a character) turn to face the camera,
 * upright on the planet, right before they are drawn.
 */
function faceCamera(this: THREE.Object3D, _renderer: THREE.WebGLRenderer, _scene: THREE.Scene, camera: THREE.Camera): void {
  this.matrixWorld.decompose(_p, _q, _s);
  _up.copy(_p).normalize();
  camera.getWorldPosition(_z).sub(_p);
  _z.addScaledVector(_up, -_z.dot(_up));
  if (_z.lengthSq() < 1e-8) return;
  _z.normalize();
  _x.crossVectors(_up, _z).normalize();
  _m.makeBasis(_x, _up, _z);
  _q.setFromRotationMatrix(_m);
  this.matrixWorld.compose(_p, _q, _s);
}

function partMatrix(part: AssetPartConfig, out: THREE.Matrix4): THREE.Matrix4 {
  _p.set(part.pos?.[0] ?? 0, part.pos?.[1] ?? 0, part.pos?.[2] ?? 0);
  _e.set((part.rot?.[0] ?? 0) * DEG, (part.rot?.[1] ?? 0) * DEG, (part.rot?.[2] ?? 0) * DEG);
  _q.setFromEuler(_e);
  _s.set(part.scale?.[0] ?? 1, part.scale?.[1] ?? 1, part.scale?.[2] ?? 1);
  return out.compose(_p, _q, _s);
}

function materialSpec(part: AssetPartConfig, tintColor: string | undefined): MaterialSpec {
  return {
    color: tintColor ?? part.color,
    emissive: part.emissive,
    emissiveIntensity: part.emissiveIntensity,
    roughness: part.roughness,
    metalness: part.metalness,
    opacity: part.opacity,
    flat: part.flat,
    map: part.map,
  };
}

/**
 * Asset registry: maps asset ids from assetRegistry.json to renderable
 * objects. Composite assets are lists of primitive parts (or nested assets);
 * a `gltf` asset loads a model and shows its fallback until ready; a
 * `procedural` asset is built by a stylized generator (src/art). Scene
 * logic only ever refers to asset ids and role names, so art can be swapped
 * without changing interactions or story progress.
 */
export class AssetRegistry {
  /** Called with every object that has received a jointed figure's model (the game animates it). */
  static onFigure: ((object: THREE.Group, id: string) => void) | null = null;

  private defs: Record<string, AssetConfig>;
  private readonly instancedCache = new Map<string, InstancedPart[]>();
  private readonly glowCache = new Map<string, THREE.MeshStandardMaterial>();
  private readonly fits = new Map<string, { scale: number; offset: THREE.Vector3 }>();
  /** Everything is drawn with the stylized toon light unless a caller asks otherwise. */
  toonByDefault = true;
  /** Editor “灰盒”: model assets are drawn as grey boxes of their real size (or their fallback), to check scale. */
  greybox = false;

  constructor(cfg: AssetRegistryConfig) {
    this.defs = cfg.assets;
  }

  setDefinitions(cfg: AssetRegistryConfig): void {
    this.defs = cfg.assets;
    for (const parts of this.instancedCache.values()) for (const p of parts) p.geometry.dispose();
    this.instancedCache.clear();
    this.glowCache.clear();
  }

  has(id: string): boolean {
    return Boolean(this.defs[id]);
  }

  def(id: string): AssetConfig | undefined {
    return this.defs[id];
  }

  ids(): string[] {
    return Object.keys(this.defs).sort();
  }

  collider(id: string): ColliderConfig | undefined {
    return this.defs[id]?.collider;
  }

  /** Every blocking shape of an asset: its `colliders`, or its one `collider`. */
  colliders(id: string): ColliderConfig[] {
    const def = this.defs[id];
    return def?.colliders ?? (def?.collider ? [def.collider] : []);
  }

  create(id: string, options: CreateOptions = {}): THREE.Group {
    const opts = options.toon === undefined ? { ...options, toon: this.toonByDefault } : options;
    const group = new THREE.Group();
    group.name = id;
    group.userData.assetId = id;
    const def = this.defs[id];
    if (!def) {
      group.add(this.buildPart({ shape: 'box', size: [0.6, 0.6, 0.6], pos: [0, 0.3, 0], color: '#ff4fb4' }, opts, true));
      return group;
    }
    if (def.type === 'procedural') {
      const model = createArtModel(def.generator ?? '', def.params ?? {}, opts.color);
      model.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        if (opts.castShadow === false) mesh.castShadow = false;
        if (opts.uniqueMaterials) {
          mesh.material = (mesh.material as THREE.Material).clone();
          mesh.material.userData.unique = true;
        }
      });
      group.add(model);
      if (def.parts?.length) {
        // Signs and screens on a generated model, laid over it like the boards of a model file.
        const overlay = new THREE.Group();
        overlay.name = 'overlay';
        this.buildComposite(def, overlay, opts, 0);
        if (opts.toon) toonify(overlay, opts.uniqueMaterials, false, false);
        group.add(overlay);
      }
      return group;
    }
    if (def.type === 'gltf' && def.url && this.greybox) {
      group.add(this.greyboxOf(def, opts));
      return group;
    }
    if (def.type === 'gltf' && def.url) {
      const url = def.url;
      const model = models.instantiate(url, def.node);
      if (model) {
        this.attachModel(group, def, model, opts);
      } else {
        // Until the file arrives (nodes normally preload theirs), the greybox stands in.
        const fallback = def.fallback && this.defs[def.fallback] ? this.create(def.fallback, opts) : null;
        if (fallback) {
          fallback.name = 'fallback';
          group.add(fallback);
        }
        void models.load(url).then(() => {
          const loaded = models.instantiate(url, def.node);
          if (!loaded || group.userData.disposed) return;
          if (fallback) {
            group.remove(fallback);
            disposeObject(fallback);
          }
          this.attachModel(group, def, loaded, opts);
          // (effects holding the object's materials take this model's in too: V23)
          modelArrivals.count++;
        });
      }
      if (def.parts?.length) {
        // Signs, labels and glows drawn on top of the model: not bent around their own centres (a placed prop lowers
        // them with the facade where they sit, see StoryNode.lowerOverlay).
        const overlay = new THREE.Group();
        overlay.name = 'overlay';
        this.buildComposite(def, overlay, opts, 0);
        if (opts.toon) toonify(overlay, opts.uniqueMaterials, false, false);
        group.add(overlay);
      }
      return group;
    }
    // Merging bakes geometry once, so a prop whose models are still loading is built unmerged (they swap in later).
    // A jointed figure keeps its segments (they move).
    if (opts.merge && this.ready([id]) && !this.jointed(id)) {
      this.buildMerged(id, def, group, opts);
    } else {
      this.buildComposite(def, group, opts, 0);
    }
    if (opts.toon) toonify(group, opts.uniqueMaterials, false, opts.bend !== false);
    return group;
  }

  /** A model's stand-in for the editor's greybox view: its fallback composite, or a grey box of its drawn size. */
  private greyboxOf(def: AssetConfig, opts: CreateOptions): THREE.Object3D {
    if (def.fallback && this.defs[def.fallback]) return this.create(def.fallback, { ...opts, merge: false });
    const box = models.bounds(def.url ?? '', def.node);
    const fit = this.fitOf(def);
    const size = box && !box.isEmpty() ? box.getSize(new THREE.Vector3()).multiplyScalar(fit?.scale ?? 1) : new THREE.Vector3(1, 1, 1);
    const centre = box && !box.isEmpty() ? box.getCenter(new THREE.Vector3()).multiplyScalar(fit?.scale ?? 1) : new THREE.Vector3(0, 0.5, 0);
    const holder = new THREE.Group();
    holder.name = 'greybox';
    const mesh = new THREE.Mesh(getShapeGeometry('box', [1, 1, 1]), getMaterial({ color: '#b9b9b4' }));
    mesh.scale.copy(size);
    mesh.position.copy(centre);
    if (def.yaw) holder.rotation.y = def.yaw * DEG;
    holder.add(mesh);
    if (opts.toon) toonify(holder, false, false, opts.bend !== false);
    return holder;
  }

  /** Whether an asset is a jointed figure (its model's segments move, see systems/FigureMotion). False until loaded. */
  jointed(id: string): boolean {
    const def = this.defs[id];
    return Boolean(def?.type === 'gltf' && def.url && models.jointed(def.url, def.node));
  }

  /** Triangles an asset draws (0 until its model files are loaded). */
  triangleCount(id: string): number {
    if (!this.ready([id])) return 0;
    let n = 0;
    for (const part of this.instancedParts(id)) {
      const g = part.geometry;
      n += (g.index ? g.index.count : g.getAttribute('position')?.count ?? 0) / 3;
    }
    return Math.round(n);
  }

  /** Scale and base offset that fit a model file to its asset definition (cached per model and fit). */
  private fitOf(def: AssetConfig): { scale: number; offset: THREE.Vector3 } | null {
    const url = def.url ?? '';
    const key = `${url}#${def.node ?? ''}|${def.height ?? ''}|${def.normalize ?? ''}|${def.scale ?? ''}`;
    let fit = this.fits.get(key);
    if (fit) return fit;
    const box = models.bounds(url, def.node);
    if (!box || box.isEmpty()) return null;
    const size = box.getSize(new THREE.Vector3());
    let k = 1;
    if (def.height) k = def.height / Math.max(1e-4, size.y);
    else if (def.normalize) k = def.normalize / Math.max(1e-4, Math.max(size.x, size.y, size.z));
    k *= def.scale ?? 1;
    const centre = box.getCenter(new THREE.Vector3());
    // Whole files stand on their base, centred; kit models already stand on their origin.
    const offset = def.node ? new THREE.Vector3() : new THREE.Vector3(-centre.x, -box.min.y, -centre.z);
    fit = { scale: k, offset };
    this.fits.set(key, fit);
    return fit;
  }

  /** Model transform inside its asset group: yaw, then fit scale, then base offset. */
  private modelMatrix(def: AssetConfig, out: THREE.Matrix4): THREE.Matrix4 {
    const fit = this.fitOf(def) ?? { scale: def.scale ?? 1, offset: new THREE.Vector3() };
    _q.setFromAxisAngle(_up.set(0, 1, 0), (def.yaw ?? 0) * DEG);
    _p.copy(fit.offset).multiplyScalar(fit.scale).applyQuaternion(_q);
    if (def.offset) _p.add(_up.set(def.offset[0] ?? 0, def.offset[1] ?? 0, def.offset[2] ?? 0));
    return out.compose(_p, _q, _s.setScalar(fit.scale));
  }

  private attachModel(group: THREE.Group, def: AssetConfig, model: THREE.Object3D, opts: CreateOptions): void {
    const holder = new THREE.Group();
    holder.name = 'model';
    this.modelMatrix(def, _m).decompose(holder.position, holder.quaternion, holder.scale);
    holder.add(model);
    const tint = def.tintModel && opts.color ? new THREE.Color(opts.color) : null;
    const glow = def.glow ? new THREE.Color(def.glow[0]) : null;
    const own = Boolean(opts.uniqueMaterials || tint || glow);
    // A model that marks what the colour is for (a person's clothes: material geoVC_tint) takes it there alone.
    let marked = false;
    if (tint) model.traverse((o) => { marked ||= ((o as THREE.Mesh).material as THREE.Material | undefined)?.name === 'geoVC_tint'; });
    model.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = opts.castShadow ?? true;
      mesh.receiveShadow = true;
      if (!own) return;
      const swap = (m: THREE.Material): THREE.Material => {
        const copy = m.clone() as THREE.MeshStandardMaterial;
        copy.userData.unique = true;
        if (tint && copy.color && (!marked || m.name === 'geoVC_tint')) copy.color.multiply(tint);
        if (glow && copy.emissive) {
          copy.emissive.copy(glow);
          copy.emissiveIntensity = def.glow![1];
          copy.emissiveMap = copy.map;
        }
        return copy;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
    });
    // Washing keeps its own materials: each piece hangs from its own top edge.
    if (opts.toon) toonify(holder, own || Boolean(def.cloth), def.wind, opts.bend !== false);
    if (def.cloth && opts.toon && def.url) {
      // (the line it hangs from, in the model's own units; else its top)
      const k = this.fitOf(def)?.scale ?? def.scale ?? 1;
      const top = def.hangTop !== undefined ? (def.hangTop - (def.offset?.[1] ?? 0)) / k : models.bounds(def.url, def.node)?.max.y ?? 0;
      holder.traverse((o) => {
        const m = (o as THREE.Mesh).material as ToonMaterial | undefined;
        if (!m?.isToonMaterial) return;
        m.sway = true;
        m.cloth = true;
        m.hangTop.value = top;
      });
    }
    holder.updateMatrix();
    group.add(holder);
    // A prop that reshapes its model where it is placed (StoryNode: alongRoad) does it again when a model arrives late.
    (group.userData.onModel as ((model: THREE.Object3D) => void) | undefined)?.(holder);
    // A person: its body moves (systems/FigureMotion), wherever it was created and whenever its model arrived.
    if (def.url && def.node && models.jointed(def.url, def.node)) AssetRegistry.onFigure?.(group, group.name);
  }

  private buildMerged(id: string, def: AssetConfig, group: THREE.Group, opts: CreateOptions): void {
    for (const part of this.instancedParts(id, opts.color)) {
      let material = part.material;
      if (opts.uniqueMaterials) {
        material = material.clone();
        material.userData.unique = true;
      }
      const mesh = new THREE.Mesh(part.geometry, material);
      mesh.name = `${id}:merged`;
      mesh.castShadow = (opts.castShadow ?? true) && part.castShadow;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    this.addLabels(def, group, opts, new THREE.Matrix4(), 0);
  }

  private addLabels(def: AssetConfig, group: THREE.Group, opts: CreateOptions, parent: THREE.Matrix4, depth: number): void {
    for (const part of def.parts ?? []) {
      if (part.asset && depth < 4) {
        const nested = this.defs[part.asset];
        if (nested) this.addLabels(nested, group, opts, parent.clone().multiply(partMatrix(part, new THREE.Matrix4())), depth + 1);
        continue;
      }
      // Labels and atmosphere (shafts of light, mist) are never merged into the props' geometry.
      const shape = part.shape ?? 'box';
      if (shape !== 'label' && !isAtmosShape(shape)) continue;
      const loose = shape === 'label' ? this.buildLabel(part, opts) : this.buildAtmos(part, shape as AtmosShape);
      if (depth > 0) loose.applyMatrix4(parent);
      group.add(loose);
    }
  }

  private buildAtmos(part: AssetPartConfig, shape: AtmosShape): THREE.Object3D {
    const mesh = createAtmosMesh(shape, part.size, part.color ?? '#fff1d6', part.opacity ?? 0.5);
    partMatrix(part, _m).decompose(mesh.position, mesh.quaternion, mesh.scale);
    return mesh;
  }

  private buildComposite(def: AssetConfig, group: THREE.Group, opts: CreateOptions, depth: number): void {
    const parts = def.parts ?? [];
    // The placed colour tints the parts marked `tint`; with none marked, the first part (a house's walls). A part
    // marked `"tint": false` (a shop's red signboard laid over the model) keeps its own colour and opts out of that.
    const anyTint = parts.some((p) => p.tint !== undefined);
    parts.forEach((part, index) => {
      const tinted = part.tint === true || (!anyTint && index === 0);
      if (part.asset && depth < 4) {
        const nested = this.defs[part.asset];
        const color = tinted ? opts.color ?? part.color : part.color;
        // A model part (a lantern on a pole, a sign on a gate) is its own asset group.
        const child = nested?.type === 'gltf' ? this.create(part.asset, { ...opts, color, merge: false }) : new THREE.Group();
        child.name = part.name ?? part.asset;
        if (nested && nested.type !== 'gltf') this.buildComposite(nested, child, { ...opts, color }, depth + 1);
        partMatrix(part, _m).decompose(child.position, child.quaternion, child.scale);
        group.add(child);
        return;
      }
      group.add(this.buildPart(part, opts, tinted));
    });
  }

  private buildPart(part: AssetPartConfig, opts: CreateOptions, tinted: boolean): THREE.Object3D {
    const shape = part.shape ?? 'box';
    if (shape === 'label') return this.buildLabel(part, opts);
    if (isAtmosShape(shape)) return this.buildAtmos(part, shape);
    const geometry = getShapeGeometry(shape, part.size, part.segments, part.open);
    let material = getMaterial(materialSpec(part, tinted ? opts.color : undefined));
    if (opts.uniqueMaterials) {
      material = material.clone();
      material.userData.unique = true;
    }
    if (part.open) {
      if (!opts.uniqueMaterials) {
        material = material.clone();
        material.userData.unique = true;
      }
      material.side = THREE.DoubleSide;
    }
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = part.name ?? shape;
    partMatrix(part, _m).decompose(mesh.position, mesh.quaternion, mesh.scale);
    mesh.castShadow = part.shadow ?? opts.castShadow ?? true;
    mesh.receiveShadow = true;
    return mesh;
  }

  private buildLabel(part: AssetPartConfig, opts: CreateOptions): THREE.Object3D {
    // `$label` is the placed object's label; `$label:N` its Nth part when written as "a|b".
    const slot = part.text?.match(/^\$label(?::(\d+))?$/);
    const text = slot ? (slot[1] !== undefined ? (opts.label ?? '').split('|')[Number(slot[1])] ?? '' : (opts.label ?? '').replace(/\|/g, ' · ')) : part.text ?? '';
    const w = part.size?.[0] ?? 1;
    const h = part.size?.[1] ?? 0.4;
    if (!text) return new THREE.Group();
    // A sign is a lit board; any other text style floats unlit like the narrative lines (always readable).
    const style = part.textStyle ?? 'sign';
    const floating = style !== 'sign';
    // A label's `color` is its characters' colour (dark ink on a paper, red characters on a light box).
    const ink = part.textColor ?? part.color;
    const options: TextTextureOptions = floating ? { style, color: ink, maxChars: part.maxChars ?? 14 } : { style: 'sign', bg: part.bg, color: ink, maxChars: part.maxChars ?? 12 };
    const tex = acquireTextTexture(text, options);
    const material = floating
      ? new THREE.MeshBasicMaterial({ map: tex.texture, transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide })
      : part.unlit
        ? // Painted characters on a model (a plaque, a signboard) stay their colour in shade.
          new THREE.MeshBasicMaterial({ map: tex.texture, transparent: true, side: THREE.DoubleSide })
        : new THREE.MeshStandardMaterial({ map: tex.texture, transparent: true, roughness: 0.7, side: THREE.DoubleSide });
    material.userData.unique = true;
    const mesh = new THREE.Mesh(getShapeGeometry('label', undefined), material);
    mesh.name = part.name ?? 'label';
    if (floating) mesh.renderOrder = 10;
    if (part.billboard) mesh.onBeforeRender = faceCamera;
    partMatrix(part, _m).decompose(mesh.position, mesh.quaternion, mesh.scale);
    const box: LabelRef['box'] = [w, h, part.scale?.[0] ?? 1, part.scale?.[1] ?? 1];
    fitLabel(mesh, tex.aspect, box);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    const ref: LabelRef = { text, options, key: tex.key, box };
    mesh.userData.label = ref;
    return mesh;
  }

  /**
   * Flattened, per-material merged geometry (cached per asset, tint and look) for merged or
   * instanced rendering. A model asset bakes its loaded file (its greybox until then).
   */
  /** A shared copy of a material lit by the asset's `glow` (instanced copies cannot own their materials). */
  private glowing(material: THREE.MeshStandardMaterial, glow: [string, number] | undefined): THREE.MeshStandardMaterial {
    if (!glow || !material.emissive) return material;
    const key = `${material.uuid}|${glow[0]}|${glow[1]}`;
    let copy = this.glowCache.get(key);
    if (!copy) {
      copy = material.clone();
      copy.emissive.set(glow[0]);
      copy.emissiveIntensity = glow[1];
      copy.emissiveMap = copy.map;
      this.glowCache.set(key, copy);
    }
    return copy;
  }

  instancedParts(id: string, tintColor?: string, toon = this.toonByDefault): InstancedPart[] {
    const cacheKey = `${id}|${tintColor ?? ''}|${toon ? 1 : 0}`;
    const hit = this.instancedCache.get(cacheKey);
    if (hit) return hit;
    // Parts baked from greybox stand-ins (models still loading) are not kept.
    const complete = this.ready([id]);
    const modelDef = this.defs[id];
    if (modelDef?.type === 'gltf' && modelDef.url && models.loaded(modelDef.url)) {
      const parts = models.parts(modelDef.url, modelDef.node);
      if (parts) {
        const m = this.modelMatrix(modelDef, new THREE.Matrix4());
        const baked: InstancedPart[] = parts.map((p) => ({
          geometry: p.geometry.clone().applyMatrix4(m),
          material: this.glowing((toon ? sharedToon(p.material, modelDef.wind) : p.material) as THREE.MeshStandardMaterial, modelDef.glow),
          castShadow: p.castShadow,
        }));
        // Overlay parts (signs) of a model asset are not instanced: labels need their own textures.
        this.instancedCache.set(cacheKey, baked);
        return baked;
      }
    }
    const procedural = this.defs[id];
    if (procedural?.type === 'procedural') {
      // Bake the generated meshes into per-material parts.
      const model = createArtModel(procedural.generator ?? '', procedural.params ?? {}, tintColor);
      model.updateMatrixWorld(true);
      const baked: InstancedPart[] = [];
      model.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        baked.push({ geometry: mesh.geometry.clone().applyMatrix4(mesh.matrixWorld), material: mesh.material as THREE.MeshStandardMaterial, castShadow: mesh.castShadow });
      });
      this.instancedCache.set(cacheKey, baked);
      return baked;
    }
    const buckets = new Map<string, { material: THREE.MeshStandardMaterial; castShadow: boolean; geos: THREE.BufferGeometry[] }>();
    const visit = (def: AssetConfig, parent: THREE.Matrix4, depth: number, tint: string | undefined) => {
      const parts = def.parts ?? [];
      const anyTint = parts.some((p) => p.tint !== undefined);
      parts.forEach((part, index) => {
        const tinted = part.tint === true || (!anyTint && index === 0);
        const local = partMatrix(part, new THREE.Matrix4());
        const world = parent.clone().multiply(local);
        if (part.asset && depth < 4) {
          const nested = this.defs[part.asset];
          if (nested?.type === 'gltf') {
            // Nested models bake their loaded geometry (their greybox while loading).
            for (const p of this.instancedParts(part.asset, undefined, toon)) {
              const geo = p.geometry.clone().applyMatrix4(world);
              const key = `model:${p.material.uuid}|${p.castShadow ? 1 : 0}`;
              let bucket = buckets.get(key);
              if (!bucket) {
                bucket = { material: p.material, castShadow: p.castShadow, geos: [] };
                buckets.set(key, bucket);
              }
              bucket.geos.push(geo);
            }
            return;
          }
          if (nested) visit(nested, world, depth + 1, tinted ? tint ?? part.color : part.color);
          return;
        }
        const shape = part.shape ?? 'box';
        if (shape === 'label' || isAtmosShape(shape)) return;
        const spec = materialSpec(part, tinted ? tint : undefined);
        const castShadow = part.shadow !== false;
        const key = `${JSON.stringify(spec)}|${castShadow ? 1 : 0}|${part.open ? 1 : 0}`;
        let bucket = buckets.get(key);
        if (!bucket) {
          let material = getMaterial(spec);
          if (part.open) {
            material = material.clone();
            material.side = THREE.DoubleSide;
          }
          bucket = { material, castShadow, geos: [] };
          buckets.set(key, bucket);
        }
        const source = getShapeGeometry(shape, part.size, part.segments, part.open);
        const geo = (source.index ? source.toNonIndexed() : source.clone()).applyMatrix4(world);
        for (const name of Object.keys(geo.attributes)) {
          if (name !== 'position' && name !== 'normal' && name !== 'uv') geo.deleteAttribute(name);
        }
        bucket.geos.push(geo);
      });
    };
    const def = this.defs[id];
    const resolved = def?.type === 'gltf' ? (def.fallback ? this.defs[def.fallback] : undefined) : def;
    if (resolved) visit(resolved, new THREE.Matrix4(), 0, tintColor);
    const parts: InstancedPart[] = [];
    for (const bucket of buckets.values()) {
      const merged = bucket.geos.length === 1 ? bucket.geos[0]! : mergeGeometries(bucket.geos);
      if (bucket.geos.length > 1) for (const g of bucket.geos) g.dispose();
      if (!merged) continue;
      merged.computeBoundingSphere();
      merged.computeBoundingBox();
      const material = (toon ? sharedToon(bucket.material) : bucket.material) as THREE.MeshStandardMaterial;
      parts.push({ geometry: merged, material, castShadow: bucket.castShadow });
    }
    // A pink box marks a missing asset; one that declares no parts is meant to be unseen (a collider, a rope holder),
    // and one of only labels or atmosphere (a shaft of light, mist) has nothing to merge.
    const empty = Array.isArray(resolved?.parts) && resolved.parts.every((p) => !p.asset && (p.shape === 'label' || isAtmosShape(p.shape ?? 'box')));
    if (parts.length === 0 && !empty) {
      parts.push({ geometry: getShapeGeometry('box', [0.5, 0.5, 0.5]).clone(), material: getMaterial({ color: '#ff4fb4' }), castShadow: true });
    }
    if (complete) this.instancedCache.set(cacheKey, parts);
    return parts;
  }

  /** Model files an asset needs (its own, its fallback's and its nested parts'), collected into `out`. */
  collectUrls(id: string, out: Set<string>, depth = 0): void {
    const def = this.defs[id];
    if (!def || depth > 5) return;
    if (def.type === 'gltf' && def.url) out.add(def.url);
    if (def.fallback) this.collectUrls(def.fallback, out, depth + 1);
    for (const part of def.parts ?? []) if (part.asset) this.collectUrls(part.asset, out, depth + 1);
  }

  /** Load every model file the given assets use. Resolves when all are in (failed files keep their greybox). */
  async preloadAll(ids: Iterable<string>, extraUrls: Iterable<string> = []): Promise<void> {
    const urls = new Set<string>(extraUrls);
    for (const id of ids) this.collectUrls(id, urls);
    await Promise.all([...urls].map((u) => models.load(u)));
  }

  /** True when every model file of these assets is loaded. */
  ready(ids: Iterable<string>): boolean {
    const urls = new Set<string>();
    for (const id of ids) this.collectUrls(id, urls);
    for (const u of urls) if (!models.loaded(u)) return false;
    return true;
  }

  async preload(id: string): Promise<void> {
    await this.preloadAll([id]);
  }
}

/** Release per-object resources (unique materials, sign textures). Shared geometry stays cached. */
export function disposeObject(root: THREE.Object3D): void {
  // A model still loading must not attach itself to a released object.
  root.userData.disposed = true;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const label = mesh.userData.label as LabelRef | undefined;
    if (label) releaseTextKey(label.key);
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) if (mat.userData.unique) mat.dispose();
    if (mesh.geometry.userData.unique) mesh.geometry.dispose();
    // (a person's skin: every copy has a skeleton of its own, and with it a bone texture on the GPU)
    (mesh as unknown as THREE.SkinnedMesh).skeleton?.dispose();
  });
}

/** The language changed: every sign and label under `root` is drawn again in it, on the same board. */
export function relabelObject(root: THREE.Object3D): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial | THREE.MeshStandardMaterial>;
    const label = mesh.userData.label as LabelRef | undefined;
    if (!mesh.isMesh || !label) return;
    const tex = acquireTextTexture(label.text, label.options);
    releaseTextKey(label.key);
    label.key = tex.key;
    mesh.material.map = tex.texture;
    mesh.material.needsUpdate = true;
    fitLabel(mesh, tex.aspect, label.box);
  });
}
