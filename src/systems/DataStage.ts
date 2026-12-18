import * as THREE from 'three';
import { clamp, easeInCubic, easeOutBack, easeOutCubic, mulberry32 } from '../core/math';
import type { PlanetPath } from '../player/PlanetPath';
import { figureAccessoryGeometry } from './DataFigures';

/*
 * The furniture of a people chart: bleachers the rows stand on (with a lit strip under every highlighted
 * figure, so the share reads like a waffle chart), a staircase for a share that climbs off on its own, a
 * spotlight that follows "me", and the caps graduates throw into the air. Everything is
 * placed in path coordinates (absolute arc length s, lateral x, height h) and rises or folds away smoothly.
 */

/** A box standing on the ground: centred on (s, x), `depth` along the road, `width` across it. */
export interface StageBlock {
  s: number;
  x: number;
  width: number;
  depth: number;
  height: number;
}

const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _axis = new THREE.Vector3();

let unitBox: THREE.BufferGeometry | null = null;

/** Unit box with its base at y = 0. */
function unitBoxGeometry(): THREE.BufferGeometry {
  if (!unitBox) {
    unitBox = new THREE.BoxGeometry(1, 1, 1);
    unitBox.translate(0, 0.5, 0);
  }
  return unitBox;
}

/** Boxes that grow out of the ground together and sink back (bleacher rows, stair steps). */
class BlockSet {
  readonly mesh: THREE.InstancedMesh;
  blocks: StageBlock[] = [];
  private k = 0;
  private target = 0;
  private dirty = false;

  constructor(material: THREE.Material, capacity: number, name: string) {
    this.mesh = new THREE.InstancedMesh(unitBoxGeometry(), material, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.name = name;
  }

  set(blocks: StageBlock[]): void {
    this.blocks = blocks.slice(0, this.mesh.instanceMatrix.count);
    this.k = 0;
    this.target = 1;
    this.dirty = true;
  }

  fold(): void {
    if (this.target !== 0) this.dirty = true;
    this.target = 0;
  }

  get up(): boolean {
    return this.target > 0 && this.blocks.length > 0;
  }

  /** 0..1 how far the blocks have risen. */
  get raised(): number {
    return this.k;
  }

  update(dt: number, path: PlanetPath): void {
    if (!this.dirty && this.k === this.target) return;
    this.dirty = false;
    const rising = this.target > this.k;
    this.k = rising ? Math.min(this.target, this.k + dt / 0.7) : Math.max(this.target, this.k - dt / 0.9);
    const e = rising ? easeOutCubic(this.k) : easeInCubic(this.k);
    this.blocks.forEach((b, i) => {
      path.localToWorld(b.s, b.x, 0, _p);
      path.quaternionAt(b.s, b.x, 0, _q);
      _m.compose(_p, _q, _s.set(b.width, Math.max(0.001, b.height * e), b.depth));
      this.mesh.setMatrixAt(i, _m);
    });
    this.mesh.count = this.k > 0.001 ? this.blocks.length : 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.k !== this.target) this.dirty = true;
  }
}

const BEAM_VERTEX = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewV;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4( position, 1.0 );
  vNormalV = normalize( normalMatrix * normal );
  vViewV = normalize( -mv.xyz );
  gl_Position = projectionMatrix * mv;
}
`;

const BEAM_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uStrength;
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewV;
void main() {
  float facing = abs( dot( normalize( vNormalV ), normalize( vViewV ) ) );
  float a = ( 0.25 + 0.75 * vUv.y ) * pow( facing, 1.4 ) * uStrength * 0.32;
  gl_FragColor = vec4( uColor * a, a );
}
`;

interface Cap {
  s: number; x: number; h: number;
  vs: number; vx: number; vh: number;
  axis: THREE.Vector3; angle: number; rate: number;
  yaw: number; landed: boolean; delay: number;
}

export class DataStageProps {
  readonly group = new THREE.Group();
  private readonly path: PlanetPath;
  /** Bleacher rows under a figure chart. */
  readonly stands: BlockSet;
  /** Steps of a staircase a share climbs. */
  readonly steps: BlockSet;
  private readonly strips: THREE.InstancedMesh;
  private stripSlots: Array<{ s: number; x: number; h: number }> = [];
  private readonly stripColors: THREE.Color[] = [];
  private readonly stripTargets: THREE.Color[] = [];
  private readonly baseStrip = new THREE.Color('#bdb3a2');
  private readonly spot: THREE.Group;
  private readonly spotBeam: THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>;
  private readonly spotPool: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  private spotK = 0;
  private spotOn = false;
  private readonly capsMesh: THREE.InstancedMesh;
  private caps: Cap[] = [];
  private capsFade = 1;
  private capsFading = false;

  constructor(path: PlanetPath) {
    this.path = path;
    this.group.name = 'data-stage';
    const standMat = new THREE.MeshStandardMaterial({ color: '#ddd4c4', roughness: 0.92 });
    this.stands = new BlockSet(standMat, 32, 'data-stands');
    const stepMat = new THREE.MeshStandardMaterial({ color: '#e6dccb', roughness: 0.85, emissive: new THREE.Color('#fff1dc'), emissiveIntensity: 0.12 });
    this.steps = new BlockSet(stepMat, 24, 'data-steps');
    this.group.add(this.stands.mesh, this.steps.mesh);

    // Unlit strips on the riser fronts: neutral under the others, the highlight colour under the share.
    this.strips = new THREE.InstancedMesh(unitBoxGeometry(), new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false }), 200);
    this.strips.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.strips.frustumCulled = false;
    this.strips.count = 0;
    this.strips.name = 'data-strips';
    this.strips.setColorAt(0, this.baseStrip);
    this.group.add(this.strips);

    const beamMat = (color: string) => new THREE.ShaderMaterial({
      vertexShader: BEAM_VERTEX,
      fragmentShader: BEAM_FRAGMENT,
      uniforms: { uColor: { value: new THREE.Color(color) }, uStrength: { value: 0 } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    // A stage spotlight from above, with a pool of light on the ground.
    const coneGeo = new THREE.CylinderGeometry(0.12, 0.62, 3.6, 28, 1, true);
    coneGeo.translate(0, 1.8, 0);
    // The cone's uv.y runs 0 at the bottom to 1 at the top: brightest near the lamp.
    this.spotBeam = new THREE.Mesh(coneGeo, beamMat('#fff0d2'));
    this.spotBeam.renderOrder = 6;
    const poolGeo = new THREE.CircleGeometry(0.62, 32);
    poolGeo.rotateX(-Math.PI / 2);
    poolGeo.translate(0, 0.02, 0);
    this.spotPool = new THREE.Mesh(poolGeo, new THREE.MeshBasicMaterial({ color: '#ffe9c4', transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
    this.spot = new THREE.Group();
    this.spot.add(this.spotBeam, this.spotPool);
    this.spot.visible = false;
    this.spot.name = 'data-spotlight';
    this.group.add(this.spot);

    const capGeo = figureAccessoryGeometry('graduate').clone();
    capGeo.translate(0, -0.48, 0);
    this.capsMesh = new THREE.InstancedMesh(capGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65 }), 120);
    this.capsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.capsMesh.castShadow = true;
    this.capsMesh.frustumCulled = false;
    this.capsMesh.count = 0;
    this.capsMesh.name = 'data-caps';
    this.group.add(this.capsMesh);
  }

  /** Bleachers: one riser per row; strips mark every figure's place on the riser fronts. */
  setStands(rows: StageBlock[], places: Array<{ s: number; x: number; h: number }>, depth: number): void {
    this.stands.set(rows);
    this.stripSlots = places.slice(0, this.strips.instanceMatrix.count).map((p) => ({ s: p.s - depth / 2 - 0.012, x: p.x, h: p.h }));
    this.stripColors.length = 0;
    this.stripTargets.length = 0;
    for (let i = 0; i < this.stripSlots.length; i++) {
      this.stripColors.push(this.baseStrip.clone());
      this.stripTargets.push(this.baseStrip.clone());
    }
  }

  /** Light (or clear) the strip under figure `i`. */
  markStrip(i: number, color: THREE.Color | null): void {
    const target = this.stripTargets[i];
    if (target) target.copy(color ?? this.baseStrip);
  }

  foldStands(): void {
    this.stands.fold();
  }

  setSteps(steps: StageBlock[]): void {
    this.steps.set(steps);
  }

  /** Follow a figure (path coordinates of its feet) with the spotlight; null switches it off. */
  spotlight(at: { s: number; x: number; h: number } | null): void {
    this.spotOn = at !== null;
    if (!at) return;
    this.path.localToWorld(at.s, at.x, at.h, this.spot.position);
    this.path.quaternionAt(at.s, at.x, 0, this.spot.quaternion);
  }

  /** Graduates throw their caps: one cap from each head (given by the figures' feet), tumbling up and landing around them. */
  toss(feet: Array<{ s: number; x: number; h: number }>, seed: number): void {
    const rng = mulberry32(seed);
    // A worn cap's board sits 1 m above the feet (figure space, see DataFigures).
    this.caps = feet.slice(0, this.capsMesh.instanceMatrix.count).map((p, i) => ({
      s: p.s, x: p.x, h: p.h + 1.0,
      vs: (rng() - 0.5) * 1.2, vx: (rng() - 0.5) * 1.4, vh: 4.2 + rng() * 2.2,
      axis: new THREE.Vector3(rng() - 0.5, rng() * 0.4, rng() - 0.5).normalize(),
      // Launched as its wearer jumps (the same stagger as the cheer, see DataVisualizationSystem.celebrate).
      angle: 0, rate: 5 + rng() * 7, yaw: rng() * 360, landed: false, delay: (i % 9) * 0.03,
    }));
    this.capsFade = 1;
    this.capsFading = false;
  }

  /** Everything folds away (dissipate). */
  fold(): void {
    this.stands.fold();
    this.steps.fold();
    this.spotOn = false;
    this.capsFading = this.caps.length > 0;
  }

  clear(): void {
    this.stands.set([]);
    this.steps.set([]);
    this.stands.fold();
    this.steps.fold();
    this.stripSlots = [];
    this.strips.count = 0;
    this.spotOn = false;
    this.spotK = 0;
    this.spot.visible = false;
    this.caps = [];
    this.capsMesh.count = 0;
  }

  update(dt: number): void {
    const path = this.path;
    this.stands.update(dt, path);
    this.steps.update(dt, path);

    // Strips ride on the risers' front edges; their colour eases to the target.
    const raise = this.stands.raised;
    if (this.stripSlots.length && raise > 0.001) {
      const e = easeOutCubic(raise);
      this.stripSlots.forEach((slot, i) => {
        path.localToWorld(slot.s, slot.x, Math.max(0, slot.h * e - 0.07), _p);
        path.quaternionAt(slot.s, slot.x, 0, _q);
        _m.compose(_p, _q, _s.set(0.42, 0.06, 0.012));
        this.strips.setMatrixAt(i, _m);
        const c = this.stripColors[i]!;
        c.lerp(this.stripTargets[i]!, clamp(dt * 6, 0, 1));
        this.strips.setColorAt(i, c);
      });
      this.strips.count = this.stripSlots.length;
      this.strips.instanceMatrix.needsUpdate = true;
      if (this.strips.instanceColor) this.strips.instanceColor.needsUpdate = true;
    } else {
      this.strips.count = 0;
    }

    this.spotK = this.spotOn ? Math.min(1, this.spotK + dt / 0.6) : Math.max(0, this.spotK - dt / 0.5);
    this.spot.visible = this.spotK > 0.001;
    if (this.spot.visible) {
      this.spotBeam.material.uniforms.uStrength!.value = this.spotK;
      this.spotPool.material.opacity = this.spotK * 0.42;
    }

    this.updateCaps(dt);
  }

  private updateCaps(dt: number): void {
    if (this.caps.length === 0) {
      this.capsMesh.count = 0;
      return;
    }
    if (this.capsFading) this.capsFade = Math.max(0, this.capsFade - dt / 1.2);
    const path = this.path;
    this.caps.forEach((c, i) => {
      if (c.delay > 0) c.delay -= dt;
      else if (!c.landed) {
        c.vh -= 9.8 * dt;
        c.s += c.vs * dt;
        c.x += c.vx * dt;
        c.h += c.vh * dt;
        c.angle += c.rate * dt;
        if (c.h <= 0.012 && c.vh < 0) {
          c.h = 0.012;
          c.landed = true;
        }
      }
      path.localToWorld(c.s, c.x, c.h, _p);
      path.quaternionAt(c.s, c.x, c.yaw, _q);
      if (!c.landed) _q.multiply(_q2.setFromAxisAngle(_axis.copy(c.axis), c.angle));
      const sc = Math.max(0.0001, this.capsFade);
      _m.compose(_p, _q, _s.setScalar(sc));
      this.capsMesh.setMatrixAt(i, _m);
    });
    this.capsMesh.count = this.capsFade > 0.001 ? this.caps.length : 0;
    this.capsMesh.instanceMatrix.needsUpdate = true;
    if (this.capsFade <= 0) this.caps = [];
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    for (const mesh of [this.stands.mesh, this.steps.mesh, this.strips, this.capsMesh]) {
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    }
    this.capsMesh.geometry.dispose();
    this.spotBeam.geometry.dispose();
    this.spotBeam.material.dispose();
    this.spotPool.geometry.dispose();
    this.spotPool.material.dispose();
  }
}
