import * as THREE from 'three';
import type { AssetRegistry } from '../assets/AssetRegistry';
import type { HorizonConfig, HorizonItemConfig } from '../core/Config';
import { hashString, mulberry32 } from '../core/math';

/**
 * The painted horizon of every memory (stage 6, the map's far layer). On a planet this small the real horizon is
 * 17 m from the eye, so a memory's distance is a skyline of its era standing behind it: a ring of silhouettes from
 * the far kit (hills, poplars, walk-up blocks, chimneys, cranes, towers, villas, wind turbines) 130-260 m out,
 * their feet behind the curve of the planet, their colour lost in the haze of the sky at the horizon. The ring
 * keeps to the planet's north as the player walks (distant things stay put); each memory names its skyline
 * (`horizon`), and walking from one era into the next, the old skyline sinks into the haze and the new one comes
 * out of it. Lit windows keep shining through the haze at night. Hidden when the camera leaves the ground.
 */

interface Skyline {
  name: string;
  group: THREE.Group;
  amount: number;
  uniforms: { uHaze: { value: THREE.Color }; uAmount: { value: number }; uGlowAmount: { value: number } };
}

const _up = new THREE.Vector3();
const _north = new THREE.Vector3();
const _x = new THREE.Vector3();
const _z = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _Y = new THREE.Vector3(0, 1, 0);
/** The eye height the skylines are laid out for. */
const EYE = 1.65;

function hazeMaterial(base: THREE.MeshStandardMaterial, uniforms: Skyline['uniforms'], glow: boolean): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({ vertexColors: Boolean(base.vertexColors), fog: false });
  // (a textured model — the trees' leaf cards — keeps its texture and its cut-out; the geometric kits paint by vertex)
  if (base.map && !glow) {
    mat.map = base.map;
    mat.alphaTest = Math.max(base.alphaTest, 0.42);
    mat.side = base.side;
  }
  // (painted on the ring round the eyes: it draws back while the world bends, rather than bending with it)
  (mat as THREE.Material & { defines?: Record<string, string> }).defines = { WORLD_FOLD_OFF: '' };
  if (glow) mat.color.copy(base.emissive).multiplyScalar(Math.max(1, base.emissiveIntensity)).lerp(new THREE.Color('#fff2d8'), 0.25);
  else mat.color.copy(base.color);
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uHaze = uniforms.uHaze;
    shader.uniforms.uAmount = glow ? uniforms.uGlowAmount : uniforms.uAmount;
    shader.fragmentShader = shader.fragmentShader
      .replace('void main() {', 'uniform vec3 uHaze;\nuniform float uAmount;\nvoid main() {')
      .replace('#include <opaque_fragment>', '#include <opaque_fragment>\n  gl_FragColor.rgb = mix( gl_FragColor.rgb, uHaze, uAmount );');
  };
  mat.customProgramCacheKey = () => (glow ? 'horizon-glow' : 'horizon');
  return mat;
}

export class Horizon {
  readonly group = new THREE.Group();
  private readonly skylines = new Map<string, Skyline>();
  private readonly radius: number;
  private ready = false;

  constructor(private readonly registry: AssetRegistry, private readonly cfg: HorizonConfig | undefined, radius: number) {
    this.radius = radius;
    this.group.name = 'horizon';
    this.group.matrixAutoUpdate = false;
  }

  /** Load the far kit and lay out every skyline (deferred: the game plays while it loads). */
  async prepare(): Promise<void> {
    const profiles = this.cfg?.profiles ?? {};
    const ids = new Set<string>();
    for (const items of Object.values(profiles)) for (const it of items) ids.add(it.asset);
    await this.registry.preloadAll(ids);
    const dip = Math.acos(this.radius / (this.radius + EYE));
    for (const [name, items] of Object.entries(profiles)) {
      const uniforms = { uHaze: { value: new THREE.Color('#e9dccb') }, uAmount: { value: 1 }, uGlowAmount: { value: 1 } };
      const group = new THREE.Group();
      group.name = `horizon:${name}`;
      group.visible = false;
      const rng = mulberry32(hashString(name));
      items.forEach((it: HorizonItemConfig, k: number) => {
        const parts = this.registry.instancedParts(it.asset, undefined, false);
        if (!parts.length || it.count <= 0) return;
        const offset = rng() * Math.PI * 2 + k * 0.7;
        // Bound nearby sets of silhouettes together so a view does not submit the entire ring.
        const sectors = Array.from({ length: Math.ceil(it.count / 2) }, () => [] as THREE.Matrix4[]);
        for (let i = 0; i < it.count; i++) {
          const theta = offset + ((i + 0.15 + rng() * 0.7) / it.count) * Math.PI * 2;
          const d = THREE.MathUtils.lerp(it.dist?.[0] ?? 140, it.dist?.[1] ?? 190, rng());
          const sc = THREE.MathUtils.lerp(it.scale?.[0] ?? 1, it.scale?.[1] ?? 1.3, rng());
          // feet behind the curve of the planet: below the line of the horizon at that distance
          const y = -d * Math.tan(dip) - (it.sink ?? 2);
          _p.set(Math.sin(theta) * d, y, -Math.cos(theta) * d);
          _q.setFromAxisAngle(_Y, -theta + (rng() - 0.5) * 0.5);
          const sector = sectors[Math.floor(i * sectors.length / it.count)]!;
          sector.push(new THREE.Matrix4().compose(_p, _q, _s.setScalar(sc)));
        }
        for (const part of parts) {
          const glow = part.material.emissiveIntensity > 0.05 && part.material.emissive.getHex() !== 0;
          const material = hazeMaterial(part.material, uniforms, glow);
          for (const mats of sectors) {
            const mesh = new THREE.InstancedMesh(part.geometry, material, mats.length);
            mats.forEach((m, i) => mesh.setMatrixAt(i, m));
            mesh.instanceMatrix.needsUpdate = true;
            mesh.computeBoundingSphere();
            mesh.castShadow = false;
            mesh.receiveShadow = false;
            mesh.renderOrder = -10;
            mesh.name = `horizon:${name}:${it.asset}`;
            group.add(mesh);
          }
        }
      });
      this.group.add(group);
      this.skylines.set(name, { name, group, amount: 1, uniforms });
    }
    this.ready = true;
  }

  /**
   * Follow the camera on the ground; `profile` is the skyline of the memory the player is in, `haze` the colour of
   * the sky at the horizon, `space` 0 on the ground → 1 high above the planet.
   */
  update(dt: number, camera: THREE.Camera, profile: string | null, haze: THREE.Color, space: number): void {
    if (!this.ready) return;
    camera.getWorldPosition(_p);
    _up.copy(_p).normalize();
    // the ring keeps to the planet's north (projected onto the ground here)
    _north.copy(_Y).addScaledVector(_up, -_up.y);
    if (_north.lengthSq() < 1e-4) _north.set(1, 0, 0).addScaledVector(_up, -_up.x);
    _north.normalize();
    _z.copy(_north).negate();
    _x.crossVectors(_up, _z).normalize();
    // (from a road lifted off the ground the horizon dips further: the ring goes down with it, ~180 m out)
    const alt = _p.length() - this.radius;
    const drop = alt > EYE + 0.2 ? 180 * (Math.tan(Math.acos(this.radius / (this.radius + alt))) - Math.tan(Math.acos(this.radius / (this.radius + EYE)))) : 0;
    _m.makeBasis(_x, _up, _z).setPosition(_p.addScaledVector(_up, -drop));
    this.group.matrix.copy(_m);
    this.group.matrixWorldNeedsUpdate = true;
    const base = this.cfg?.haze ?? 0.6;
    const k = 1 - Math.exp(-dt / 1.4);
    const ground = space < 0.35;
    for (const sky of this.skylines.values()) {
      const target = ground && sky.name === profile ? base : 1;
      sky.amount += (target - sky.amount) * k;
      if (Math.abs(target - sky.amount) < 0.002) sky.amount = target;
      sky.uniforms.uAmount.value = sky.amount;
      // lit windows pierce the haze of an active skyline and go out with it
      const out = Math.min(1, Math.max(0, (sky.amount - base) / Math.max(1e-3, 1 - base)));
      sky.uniforms.uGlowAmount.value = 0.15 + 0.85 * out;
      sky.uniforms.uHaze.value.copy(haze);
      sky.group.visible = sky.amount < 0.995;
    }
  }

  /** Skyline names (editor). */
  names(): string[] {
    return [...this.skylines.keys()];
  }
}
