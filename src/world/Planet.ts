import * as THREE from 'three';
import { patchEmotionFog, ToonMaterial } from '../art/ArtShaders';
import type { SceneConfig, WorldConfig } from '../core/Config';
import { lerp, mulberry32, pick, randRange, smoothstep } from '../core/math';
import { getShapeGeometry } from '../assets/Primitives';
import { models } from '../assets/ModelLibrary';
import { NATURE_KIT, kitParts } from '../art/MeadowDressing';
import type { PlanetPath } from '../player/PlanetPath';
import type { KeepOut } from './KeepOut';
import { Terrain, randomDir } from './Terrain';

const RIM_VERTEX = /* glsl */ `
varying vec3 vNormalW;
varying vec3 vPosW;
void main() {
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vPosW = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const RIM_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uAlpha;
varying vec3 vNormalW;
varying vec3 vPosW;
void main() {
  vec3 v = normalize(cameraPosition - vPosW);
  float f = 1.0 - max(dot(v, vNormalW), 0.0);
  float a = pow(f, 2.6) * uAlpha;
  gl_FragColor = vec4(uColor * a, a);
}
`;

const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _petal = new THREE.Color();

/**
 * Models of the planet-wide scatter: the trees are the story nodes' own (so the walk between two memories looks like
 * the memories: Quaternius' Stylized Nature MegaKit, CC0, tools/asset-pipeline/trees_kit.py), the rocks the geometric
 * ones, the flowers and grass tufts the nature kit's (the same MegaKit), as in the meadows.
 */
const GEO_NATURE = 'models/kits/geo_nature.glb';
const TREES_KIT = 'models/kits/trees.glb';
const TREES = ['trees:geoTreeRound', 'trees:geoTreeSmall', 'trees:geoTreePersimmon', 'trees:geoTreeRoundB', 'trees:geoTreePoplar'];
const PINES = ['trees:geoTreeCone', 'trees:geoTreeConeB', 'trees:geoTreePoplar'];
const OLD_TREES = ['trees:geoTreeOld'];
const ROCKS = ['geo_nature:geoRockA', 'geo_nature:geoRockB', 'geo_nature:geoRockC'];
const FLOWERS = ['FlowerGroupA', 'FlowerGroupB', 'FlowerA', 'FlowerB'];
const CLUMPS = ['GrassTall', 'WispyTall', 'WispyShort', 'GrassShort'];
const FLOWER_TINTS = ['#ffd2e1', '#fff4c9', '#ffffff', '#d9c8ff', '#ffb8a6', '#ffe08a'];

interface PendingScatter {
  matrices: THREE.Matrix4[];
  tones: THREE.Color[];
  petals: Array<THREE.Color | null>;
  dirs: THREE.Vector3[];
  heights: number[];
  shadow: boolean;
}

/** Instances of one kit model scattered over the planet (all poses kept; the meshes draw the visible ones). */
interface ScatterSet {
  matrices: Float32Array;
  /** Per mesh part (painted petals take their own tint). */
  colors: Float32Array[];
  dirs: Float32Array;
  horizon: Float32Array;
  /** Source instance already stored in each compacted draw slot. */
  visibleSources: Int32Array;
  /** Flowers and grass: left out when seen from far away. */
  small: boolean;
  meshes: THREE.InstancedMesh[];
}


function standingMatrix(dir: THREE.Vector3, radius: number, lift: number, yaw: number, scale: THREE.Vector3, out: THREE.Matrix4): THREE.Matrix4 {
  _q.setFromUnitVectors(_up, dir);
  _q2.setFromAxisAngle(_up, yaw);
  _q.multiply(_q2);
  _p.copy(dir).multiplyScalar(radius + lift);
  return out.compose(_p, _q, scale);
}


/**
 * The life planet: a faceted sphere with scattered trees, flowers, rocks and
 * drifting clouds. The scatter uses the nature kit's models; story nodes keep
 * their own clear zones, so it never collides with authored scenes.
 */
export class Planet {
  readonly group = new THREE.Group();
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  readonly radius: number;
  /** The hills between the turns of the road (flat on the road and the scenes). */
  readonly terrain: Terrain;
  private readonly clouds = new THREE.Group();
  private readonly rim: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private readonly instanced: THREE.InstancedMesh[] = [];
  /** Kit model → poses and tones, waiting for the nature kit to load. */
  private readonly pending = new Map<string, PendingScatter>();
  private readonly scattered: ScatterSet[] = [];
  private readonly lastCull = new THREE.Vector3(Infinity, 0, 0);

  constructor(world: WorldConfig, path: PlanetPath, nodes: readonly SceneConfig[], reach: (node: SceneConfig) => number = () => 0, keepOut?: KeepOut) {
    const R = world.planet.radius;
    this.radius = R;
    this.terrain = new Terrain(R, path, nodes, world.road.width / 2, reach, world.planet.seed + 3);
    const geo = new THREE.IcosahedronGeometry(R, world.planet.detail);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    // Raise the land: every shared corner once (the sphere's triangles carry their own copies of it).
    const lifted = new Map<string, number>();
    const heights = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      _dir.fromBufferAttribute(pos, i);
      const key = `${Math.round(_dir.x * 500)},${Math.round(_dir.y * 500)},${Math.round(_dir.z * 500)}`;
      let h = lifted.get(key);
      if (h === undefined) {
        h = this.terrain.heightAt(_dir.normalize());
        lifted.set(key, h);
      } else {
        _dir.normalize();
      }
      heights[i] = h;
      _dir.multiplyScalar(R + h);
      pos.setXYZ(i, _dir.x, _dir.y, _dir.z);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    const colors = new Float32Array(pos.count * 3);
    const base = new THREE.Color(world.planet.baseColor);
    const warm = new THREE.Color('#c9d68f');
    const cool = new THREE.Color('#7fb7a0');
    const sunny = new THREE.Color('#d2dc96');
    const slopeTone = new THREE.Color('#7f9a76');
    const rng = mulberry32(world.planet.seed);
    const _e1 = new THREE.Vector3();
    const _e2 = new THREE.Vector3();
    for (let i = 0; i < pos.count; i += 3) {
      _p.set(0, 0, 0);
      for (let k = 0; k < 3; k++) _p.add(_dir.fromBufferAttribute(pos, i + k));
      _p.multiplyScalar(1 / 3);
      const n = Math.sin(_p.x * 0.07 + 1.3) * Math.sin(_p.y * 0.061 + 0.4) * Math.sin(_p.z * 0.083 + 2.1);
      const n2 = Math.sin(_p.x * 0.19 + _p.z * 0.13) * 0.5;
      _c.copy(base);
      if (n > 0) _c.lerp(warm, Math.min(1, n * 1.4)); else _c.lerp(cool, Math.min(1, -n * 1.2));
      // Hills: sunlit tops a little warmer, steep sides a deeper, greyer green.
      const h = (heights[i]! + heights[i + 1]! + heights[i + 2]!) / 3;
      if (h > 0.05) {
        _e1.fromBufferAttribute(pos, i + 1).sub(_dir.fromBufferAttribute(pos, i));
        _e2.fromBufferAttribute(pos, i + 2).sub(_dir.fromBufferAttribute(pos, i));
        _e1.cross(_e2).normalize();
        const slope = 1 - Math.abs(_e1.dot(_s.copy(_p).normalize()));
        _c.lerp(sunny, Math.min(0.3, h / 36));
        _c.lerp(slopeTone, smoothstep(0.04, 0.22, slope) * 0.55);
      }
      const jitter = 1 + (rng() - 0.5) * world.planet.colorVariance * 2 + n2 * 0.04;
      _c.multiplyScalar(jitter);
      for (let k = 0; k < 3; k++) {
        colors[(i + k) * 3] = _c.r;
        colors[(i + k) * 3 + 1] = _c.g;
        colors[(i + k) * 3 + 2] = _c.b;
      }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const land = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1, metalness: 0 });
    // (the far land fades into the chapter's air like the ground of the chapters, see EmotionalVisualSystem)
    land.onBeforeCompile = patchEmotionFog;
    land.customProgramCacheKey = () => 'planet-land';
    this.mesh = new THREE.Mesh(geo, land);
    this.mesh.receiveShadow = true;
    this.mesh.name = 'planet';
    this.group.add(this.mesh);

    this.scatter(world, path, nodes, keepOut);
    this.buildClouds(world);
    this.group.add(this.clouds);

    this.rim = new THREE.Mesh(
      new THREE.SphereGeometry(R * 1.09, 64, 32),
      new THREE.ShaderMaterial({
        vertexShader: RIM_VERTEX,
        fragmentShader: RIM_FRAGMENT,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uColor: { value: new THREE.Color('#9fc8ff') }, uAlpha: { value: 1 } },
      }),
    );
    this.rim.name = 'atmosphere';
    this.group.add(this.rim);
  }

  private isClear(dir: THREE.Vector3, path: PlanetPath, roadHalf: number, nodes: readonly SceneConfig[], extra: number): boolean {
    const { s, distance } = path.lateralDistance(dir);
    if (distance < roadHalf + extra) return false;
    for (const node of nodes) {
      const [a, b] = node.pathRange;
      if (s > a - 8 && s < b + 8 && distance < (node.clearWidth ?? 18)) return false;
    }
    return true;
  }

  /**
   * `keepOut`: the ground of the authored props reaching beyond their memories' clear width; a tree or rock drawn there
   * is left out, its random numbers still taken, so every other one stands where it always has (V17).
   */
  private scatter(world: WorldConfig, path: PlanetPath, nodes: readonly SceneConfig[], keepOut?: KeepOut): void {
    const R = world.planet.radius;
    const deco = world.decorations;
    const rng = mulberry32(deco.seed);
    const roadHalf = world.road.width / 2;

    // Trees: mostly round-crowned and pines, now and then a big old twisted one.
    let placed = 0;
    let attempts = 0;
    while (placed < deco.trees && attempts < deco.trees * 8) {
      attempts++;
      randomDir(rng, _dir);
      if (!this.isClear(_dir, path, roadHalf, nodes, deco.clearance)) continue;
      const roll = rng();
      const node = roll < 0.56 ? pick(rng, TREES) : roll < 0.9 ? pick(rng, PINES) : pick(rng, OLD_TREES);
      const scale = randRange(rng, 0.55, 1.0) * (node.includes('Old') ? 0.6 : 1);
      const tone = randRange(rng, 0.84, 1.06);
      _c.setRGB(tone * randRange(rng, 0.96, 1.04), tone, tone * randRange(rng, 0.9, 1.0));
      _s.set(scale, scale * randRange(rng, 0.9, 1.12), scale);
      const ground = this.terrain.heightAt(_dir);
      const yaw = rng() * Math.PI * 2;
      placed++;
      if (keepOut?.blocks(_dir, 0.8)) continue;
      this.place(node, standingMatrix(_dir, R + ground, ground > 0.05 ? -0.18 : -0.05, yaw, _s, _m), _c, null, true, _dir, 7.5 * scale + ground);
    }

    placed = 0;
    attempts = 0;
    while (placed < deco.rocks && attempts < deco.rocks * 8) {
      attempts++;
      randomDir(rng, _dir);
      if (!this.isClear(_dir, path, roadHalf, nodes, 2.5)) continue;
      const sc = randRange(rng, 0.5, 1.3);
      _s.set(sc * randRange(rng, 0.9, 1.2), sc * randRange(rng, 0.6, 1.0), sc * randRange(rng, 0.9, 1.2));
      const tone = randRange(rng, 0.88, 1.04);
      const ground = this.terrain.heightAt(_dir);
      const rock = pick(rng, ROCKS);
      const yaw = rng() * Math.PI * 2;
      placed++;
      if (keepOut?.blocks(_dir, 0.4)) continue;
      this.place(rock, standingMatrix(_dir, R + ground, -0.1 * sc - (ground > 0.05 ? 0.12 : 0), yaw, _s, _m),
        _c.setRGB(tone, tone * 0.99, tone * 0.96), null, true, _dir, 1.2 * sc + ground);
    }

    // Flowers and grass clumps line the road between the story nodes.
    let nFlower = 0;
    let nTuft = 0;
    attempts = 0;
    while ((nFlower < deco.flowers || nTuft < deco.flowers) && attempts < deco.flowers * 10) {
      attempts++;
      const s = rng() * path.length;
      const side = rng() < 0.5 ? -1 : 1;
      const x = side * (roadHalf + 0.6 + Math.pow(rng(), 1.6) * 9);
      const inNode = nodes.some((n) => s > n.pathRange[0] - 2 && s < n.pathRange[1] + 2 && Math.abs(x) < (n.clearWidth ?? 18));
      if (inNode) continue;
      path.localToWorld(s, x, 0, _p);
      _dir.copy(_p).normalize();
      // (V22: none under a prop standing between the memories — tufts grew up through D04's giant enamel basin; the
      // draws are made all the same, so every other flower stays where it was)
      const clear = !keepOut?.blocks(_dir, 0.3);
      const tone = randRange(rng, 0.86, 1.04);
      _c.setRGB(tone, tone, tone * 0.94);
      if (nFlower < deco.flowers && rng() < 0.55) {
        _s.setScalar(randRange(rng, 0.8, 1.3));
        _petal.set(pick(rng, FLOWER_TINTS));
        const flower = pick(rng, FLOWERS);
        const yaw = rng() * 6.28;
        if (clear) this.place(flower, standingMatrix(_dir, R, -0.02, yaw, _s, _m), _c, _petal, false, _dir, 0.7);
        nFlower++;
      } else if (nTuft < deco.flowers) {
        const sc = randRange(rng, 0.9, 1.6);
        _s.set(sc, sc * randRange(rng, 0.8, 1.2), sc);
        const tuft = pick(rng, CLUMPS);
        const yaw = rng() * 6.28;
        if (clear) this.place(tuft, standingMatrix(_dir, R, -0.03, yaw, _s, _m), _c, null, false, _dir, 0.7);
        nTuft++;
      }
    }

    void Promise.all([models.load(NATURE_KIT), models.load(GEO_NATURE), models.load(TREES_KIT)]).then(() => this.buildScatter(), () => undefined);
  }

  private place(node: string, m: THREE.Matrix4, tone: THREE.Color, petal: THREE.Color | null, shadow: boolean, dir: THREE.Vector3, height: number): void {
    let set = this.pending.get(node);
    if (!set) this.pending.set(node, (set = { matrices: [], tones: [], petals: [], dirs: [], heights: [], shadow }));
    set.matrices.push(m.clone());
    set.tones.push(tone.clone());
    set.petals.push(petal ? petal.clone() : null);
    set.dirs.push(dir.clone());
    set.heights.push(height);
  }

  /** One instanced mesh per kit model part, once the nature kit has loaded; only what can be seen is drawn. */
  private buildScatter(): void {
    for (const [node, set] of this.pending) {
      const n = set.matrices.length;
      const parts = kitParts(node);
      if (n === 0 || parts.length === 0) continue;
      const out: ScatterSet = {
        matrices: new Float32Array(n * 16),
        colors: parts.map(() => new Float32Array(n * 3)),
        dirs: new Float32Array(n * 3),
        // Cosine of the angle (from the planet centre) at which the top of each instance sinks below the horizon.
        horizon: new Float32Array(n),
        visibleSources: new Int32Array(n).fill(-1),
        small: !set.shadow,
        meshes: [],
      };
      for (let i = 0; i < n; i++) {
        set.matrices[i]!.toArray(out.matrices, i * 16);
        set.dirs[i]!.toArray(out.dirs, i * 3);
        out.horizon[i] = Math.acos(this.radius / (this.radius + set.heights[i]!));
        parts.forEach((part, k) => ((part.petals && set.petals[i]) || set.tones[i]!).toArray(out.colors[k]!, i * 3));
      }
      for (const part of parts) {
        const mesh = new THREE.InstancedMesh(part.geometry, part.material, n);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.setColorAt(0, _c.set(1, 1, 1));
        mesh.count = 0;
        mesh.castShadow = set.shadow;
        mesh.receiveShadow = true;
        // Culled on the CPU against the horizon (the camera frustum cannot know the planet hides them).
        mesh.frustumCulled = false;
        mesh.name = `planet-scatter:${node}`;
        out.meshes.push(mesh);
        this.instanced.push(mesh);
        this.group.add(mesh);
      }
      this.scattered.push(out);
    }
    this.pending.clear();
    this.lastCull.set(Infinity, 0, 0);
  }

  /**
   * Draw only the scatter the camera can see: on a planet this small the horizon is a few dozen metres
   * away, so from the road a tree only shows within ~50 m and a flower within ~25 m. Seen from space
   * (the opening) the flowers and grass are left out and every other tree is enough.
   */
  private cullScatter(camera: THREE.Vector3): void {
    if (this.scattered.length === 0 || camera.distanceToSquared(this.lastCull) < 0.25) return;
    this.lastCull.copy(camera);
    const dist = camera.length();
    const alt = Math.max(0.1, dist - this.radius);
    const camHorizon = Math.acos(Math.min(1, this.radius / (this.radius + alt)));
    const cx = camera.x / dist;
    const cy = camera.y / dist;
    const cz = camera.z / dist;
    const far = alt > 15;
    const thin = alt > 40;
    for (const set of this.scattered) {
      let k = 0;
      let firstChanged = Infinity;
      let lastChanged = -1;
      if (!(far && set.small)) {
        const n = set.horizon.length;
        for (let i = 0; i < n; i++) {
          if (thin && i % 2 === 1) continue;
          const dot = cx * set.dirs[i * 3]! + cy * set.dirs[i * 3 + 1]! + cz * set.dirs[i * 3 + 2]!;
          if (dot < Math.cos(Math.min(Math.PI, camHorizon + set.horizon[i]! + 0.02))) continue;
          if (set.visibleSources[k] !== i) {
            set.visibleSources[k] = i;
            firstChanged = Math.min(firstChanged, k);
            lastChanged = k;
            const matrix = set.matrices.subarray(i * 16, i * 16 + 16);
            for (const [part, mesh] of set.meshes.entries()) {
              (mesh.instanceMatrix.array as Float32Array).set(matrix, k * 16);
              (mesh.instanceColor!.array as Float32Array).set(set.colors[part]!.subarray(i * 3, i * 3 + 3), k * 3);
            }
          }
          k++;
        }
      }
      for (const mesh of set.meshes) {
        mesh.count = k;
        if (lastChanged < firstChanged) continue;
        const changed = lastChanged - firstChanged + 1;
        const color = mesh.instanceColor!;
        mesh.instanceMatrix.addUpdateRange(firstChanged * 16, changed * 16);
        color.addUpdateRange(firstChanged * 3, changed * 3);
        mesh.instanceMatrix.needsUpdate = true;
        color.needsUpdate = true;
      }
    }
  }

  private buildClouds(world: WorldConfig): void {
    const rng = mulberry32(world.decorations.seed + 99);
    const R = world.planet.radius;
    // Soft puffs under toon light: sunlit tops, cool painted undersides.
    const puff = getShapeGeometry('ico', [1], 3);
    const mat = new ToonMaterial({ color: '#ffffff', emissive: new THREE.Color('#eef4ff'), emissiveIntensity: 0.3 });
    for (let i = 0; i < world.decorations.clouds; i++) {
      const puffs = 4 + Math.floor(rng() * 4);
      const cloud = new THREE.InstancedMesh(puff, mat, puffs);
      for (let k = 0; k < puffs; k++) {
        const sc = randRange(rng, 1.6, 3.2);
        _m.makeScale(sc * 1.2, sc * 0.75, sc);
        _m.setPosition((k - puffs / 2) * 2.1 + randRange(rng, -0.6, 0.6), randRange(rng, -0.4, 0.8), randRange(rng, -1.2, 1.2));
        cloud.setMatrixAt(k, _m);
      }
      cloud.instanceMatrix.needsUpdate = true;
      cloud.computeBoundingSphere();
      randomDir(rng, _dir);
      const h = randRange(rng, 20, 32);
      standingMatrix(_dir, R, h, rng() * 6.28, _s.setScalar(randRange(rng, 0.8, 1.4)), _m);
      _m.decompose(cloud.position, cloud.quaternion, cloud.scale);
      this.clouds.add(cloud);
    }
  }

  /** `space` = 1 while the camera is far away (opening), 0 on the ground. */
  update(dt: number, space: number, camera: THREE.Vector3): void {
    this.cullScatter(camera);
    this.clouds.rotation.y += dt * 0.006;
    this.rim.visible = space > 0.01;
    this.rim.material.uniforms.uAlpha!.value = lerp(0, 1.15, space);
  }
}
