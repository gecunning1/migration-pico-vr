import * as THREE from 'three';
import type { EnvColorsConfig } from '../core/Config';
import { clamp, lerp, mulberry32 } from '../core/math';

const _turn = new THREE.Matrix4();
const _turnBack = new THREE.Quaternion();
const SKY_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize((modelMatrix * vec4(position, 0.0)).xyz);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKY_FRAGMENT = /* glsl */ `
uniform vec3 uUp;
uniform vec3 uTop;
uniform vec3 uHorizon;
uniform vec3 uSpace;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uAtmos;
uniform float uTime;
uniform mat3 uTurn;
varying vec3 vDir;

float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
float noise(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  float n000 = hash(i), n100 = hash(i + vec3(1,0,0)), n010 = hash(i + vec3(0,1,0)), n110 = hash(i + vec3(1,1,0));
  float n001 = hash(i + vec3(0,0,1)), n101 = hash(i + vec3(1,0,1)), n011 = hash(i + vec3(0,1,1)), n111 = hash(i + vec3(1,1,1));
  return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y), mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
}

void main() {
  vec3 d = normalize(vDir);
  float h = dot(d, uUp);
  vec3 sky = mix(uHorizon, uTop, smoothstep(-0.03, 0.46, h));
  float sunAmt = max(dot(d, uSunDir), 0.0);
  sky += uSunColor * (pow(sunAmt, 6.0) * 0.22 + pow(sunAmt, 600.0) * 2.0);
  sky = mix(sky, uHorizon * 0.92, smoothstep(0.0, -0.3, h));

  // (the far sky turned with the stars: the menu's planet turned by the player, they keep still behind it)
  vec3 n = uTurn * d;
  float neb = noise(n * 2.3) * 0.6 + noise(n * 5.1) * 0.4;
  vec3 space = uSpace + vec3(0.10, 0.06, 0.16) * pow(neb, 3.0) + vec3(0.02, 0.05, 0.09) * pow(noise(n * 3.7 + 4.0), 4.0);
  space += uSunColor * pow(sunAmt, 900.0) * 3.0;

  vec3 col = mix(space, sky, uAtmos);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

interface EnvState {
  skyTop: THREE.Color;
  skyHorizon: THREE.Color;
  fogColor: THREE.Color;
  sunColor: THREE.Color;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  fogNear: number;
  fogFar: number;
  sunIntensity: number;
  hemiIntensity: number;
  starAmount: number;
  exposure: number;
  sunElevation: number;
  sunAzimuth: number;
}

const COLOR_KEYS = ['skyTop', 'skyHorizon', 'fogColor', 'sunColor', 'hemiSky', 'hemiGround'] as const;
const NUMBER_KEYS = ['fogNear', 'fogFar', 'sunIntensity', 'hemiIntensity', 'starAmount', 'exposure', 'sunElevation', 'sunAzimuth'] as const;

/** The sun of the original look: high in the front left of the road. */
const SUN_ELEVATION = 51.4;
const SUN_AZIMUTH = -47.6;

function stateFrom(cfg: EnvColorsConfig): EnvState {
  return {
    skyTop: new THREE.Color(cfg.skyTop),
    skyHorizon: new THREE.Color(cfg.skyHorizon),
    fogColor: new THREE.Color(cfg.fogColor),
    sunColor: new THREE.Color(cfg.sunColor),
    hemiSky: new THREE.Color(cfg.hemiSky),
    hemiGround: new THREE.Color(cfg.hemiGround),
    fogNear: cfg.fogNear,
    fogFar: cfg.fogFar,
    sunIntensity: cfg.sunIntensity,
    hemiIntensity: cfg.hemiIntensity,
    starAmount: cfg.starAmount,
    exposure: cfg.exposure,
    sunElevation: cfg.sunElevation ?? SUN_ELEVATION,
    sunAzimuth: cfg.sunAzimuth ?? SUN_AZIMUTH,
  };
}

function copyState(target: EnvState, source: EnvState): void {
  for (const key of COLOR_KEYS) target[key].copy(source[key]);
  for (const key of NUMBER_KEYS) target[key] = source[key];
}

const _c = new THREE.Color();
const _sunDir = new THREE.Vector3();
const _lightX = new THREE.Vector3();
const _lightY = new THREE.Vector3();
const _snapped = new THREE.Vector3();
const _toFocus = new THREE.Vector3();

/**
 * Global atmosphere: sky dome, stars, fog and lights. Memory effects push
 * weighted colour overrides here (for example the warm steam sky of the baozi
 * world), and the final look is the base blended toward each override.
 */
export class Environment {
  readonly fog: THREE.Fog;
  readonly hemi: THREE.HemisphereLight;
  readonly sun: THREE.DirectionalLight;
  readonly sky: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  readonly stars: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  /** The stars turned with the view (the menu's planet turned by the player: they keep still behind it). */
  readonly starTurn = new THREE.Quaternion();
  /** 0 = deep space (opening shot), 1 = standing inside the atmosphere. */
  atmosphere = 1;
  /**
   * The chapter's emotional sky and sun (see EmotionalVisualSystem): a colour mixed into the sky, and a course of the
   * sun of its own at `sunWeight`. The fog and the colours of the lights stay as authored (the data figures see them).
   */
  readonly emotion = { sky: new THREE.Color(1, 1, 1), skyAmount: 0, sunElevation: 0, sunAzimuth: 0, sunWeight: 0 };
  /** Seen from space the planet is lit from this direction instead of the sky above the player (the ending). */
  sunOverride: THREE.Vector3 | null = null;
  sunOverrideWeight = 0;
  readonly current: EnvState;
  private base: EnvState;
  private readonly overrides = new Map<string, { colors: Partial<EnvColorsConfig>; weight: number; priority: number }>();
  private readonly ordered: Array<{ colors: Partial<EnvColorsConfig>; weight: number; priority: number }> = [];
  private readonly renderer: THREE.WebGLRenderer;
  /** Pivot of the shadow map's texel grid: a texel corner that follows the player in whole texels. */
  private readonly shadowAnchor = new THREE.Vector3();
  private shadowAnchored = false;
  private time = 0;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer, cfg: EnvColorsConfig) {
    this.renderer = renderer;
    this.base = stateFrom(cfg);
    this.current = stateFrom(cfg);
    this.fog = new THREE.Fog(this.base.fogColor.clone(), cfg.fogNear, cfg.fogFar);
    scene.fog = this.fog;

    this.hemi = new THREE.HemisphereLight(this.base.hemiSky, this.base.hemiGround, cfg.hemiIntensity);
    scene.add(this.hemi);

    this.sun = new THREE.DirectionalLight(this.base.sunColor, cfg.sunIntensity);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const cam = this.sun.shadow.camera;
    cam.left = -32; cam.right = 32; cam.top = 32; cam.bottom = -32; cam.near = 1; cam.far = 160;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    scene.add(this.sun);
    scene.add(this.sun.target);

    const skyMat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX,
      fragmentShader: SKY_FRAGMENT,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
      uniforms: {
        uUp: { value: new THREE.Vector3(0, 1, 0) },
        uTop: { value: new THREE.Color() },
        uHorizon: { value: new THREE.Color() },
        uSpace: { value: new THREE.Color('#05060f') },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color() },
        uAtmos: { value: 1 },
        uTime: { value: 0 },
        uTurn: { value: new THREE.Matrix3() },
      },
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1400, 48, 24), skyMat);
    this.sky.renderOrder = -1000;
    this.sky.frustumCulled = false;
    scene.add(this.sky);

    const rng = mulberry32(4242);
    const starCount = 2200;
    const positions = new Float32Array(starCount * 3);
    const colors = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const u = rng() * 2 - 1;
      const t = rng() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      positions[i * 3] = r * Math.cos(t) * 1200;
      positions[i * 3 + 1] = u * 1200;
      positions[i * 3 + 2] = r * Math.sin(t) * 1200;
      const warm = rng();
      _c.setHSL(warm < 0.3 ? 0.08 : warm < 0.6 ? 0.6 : 0.14, 0.5, 0.75 + rng() * 0.25);
      colors[i * 3] = _c.r; colors[i * 3 + 1] = _c.g; colors[i * 3 + 2] = _c.b;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.stars = new THREE.Points(starGeo, new THREE.PointsMaterial({
      size: 2.2, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false, depthTest: false, fog: false, opacity: 1,
    }));
    // (the stars are the sky's: they stay where they are when the world bends, see WorldFold)
    (this.stars.material as THREE.Material & { defines?: Record<string, string> }).defines = { WORLD_FOLD_OFF: '' };
    this.stars.renderOrder = -999;
    this.stars.frustumCulled = false;
    scene.add(this.stars);
  }

  setBase(cfg: EnvColorsConfig): void {
    this.base = stateFrom(cfg);
  }

  /** Weighted look override. Era atmospheres use priority 0, memory effects 1, so memories always layer on top. */
  setOverride(key: string, colors: Partial<EnvColorsConfig>, weight: number, priority = 1): void {
    if (weight <= 0.0001) {
      this.overrides.delete(key);
      return;
    }
    const entry = this.overrides.get(key);
    if (entry) {
      entry.colors = colors;
      entry.weight = clamp(weight, 0, 1);
      entry.priority = priority;
    } else {
      this.overrides.set(key, { colors, weight: clamp(weight, 0, 1), priority });
    }
  }

  /** Remove every override whose key starts with the prefix. */
  clearOverrides(prefix: string): void {
    for (const key of [...this.overrides.keys()]) if (key.startsWith(prefix)) this.overrides.delete(key);
  }

  removeOverride(key: string): void {
    this.overrides.delete(key);
  }

  /** Update the atmosphere around the camera; `up`/`tangent`/`right` describe the player's local frame. */
  update(dt: number, camera: THREE.Camera, focus: THREE.Vector3, up: THREE.Vector3, tangent: THREE.Vector3, right: THREE.Vector3): void {
    this.time += dt;
    const cur = this.current;
    copyState(cur, this.base);
    this.ordered.length = 0;
    for (const entry of this.overrides.values()) this.ordered.push(entry);
    this.ordered.sort((p, q) => p.priority - q.priority);
    for (const { colors, weight } of this.ordered) {
      for (const key of COLOR_KEYS) {
        const value = colors[key];
        if (typeof value === 'string') cur[key].lerp(_c.set(value), weight);
      }
      for (const key of NUMBER_KEYS) {
        const value = colors[key];
        if (typeof value === 'number') cur[key] = lerp(cur[key], value, weight);
      }
    }

    const emo = this.emotion;
    if (emo.skyAmount > 0.001) {
      cur.skyHorizon.lerp(emo.sky, emo.skyAmount);
      cur.skyTop.lerp(emo.sky, emo.skyAmount * 0.6);
    }
    if (emo.sunWeight > 0.001) {
      cur.sunElevation = lerp(cur.sunElevation, emo.sunElevation, emo.sunWeight);
      cur.sunAzimuth = lerp(cur.sunAzimuth, emo.sunAzimuth, emo.sunWeight);
    }

    const a = clamp(this.atmosphere, 0, 1);
    const a2 = a * a;
    // (space's fog lies beyond the far plane: when the camera draws far back from the planet, the menu pushing the
    // far plane out, the fog goes out with it and the planet keeps its colours until it is a point)
    const reach = camera instanceof THREE.PerspectiveCamera ? Math.max(1, camera.far / 3000) : 1;
    this.fog.color.copy(cur.fogColor);
    this.fog.near = lerp(4000 * reach, cur.fogNear, a2);
    this.fog.far = lerp(9000 * reach, cur.fogFar, a2);
    this.hemi.color.copy(cur.hemiSky);
    this.hemi.groundColor.copy(cur.hemiGround);
    this.hemi.intensity = cur.hemiIntensity * lerp(0.55, 1, a);
    this.sun.color.copy(cur.sunColor);
    this.sun.intensity = cur.sunIntensity;
    this.renderer.toneMappingExposure = cur.exposure;

    const el = cur.sunElevation * (Math.PI / 180);
    const az = cur.sunAzimuth * (Math.PI / 180);
    _sunDir.copy(up).multiplyScalar(Math.sin(el))
      .addScaledVector(tangent, Math.cos(el) * Math.cos(az))
      .addScaledVector(right, Math.cos(el) * Math.sin(az))
      .normalize();
    if (this.sunOverride) _sunDir.lerp(this.sunOverride, this.sunOverrideWeight).normalize();
    // The shadow map's texels stay put on the ground while the player walks (shadow edges do not crawl or
    // flicker): the shadow camera's centre moves in whole texels of its own grid. The sun turns with the player's
    // frame (0.67 degrees per metre on this small planet), which turns the grid too; it turns about its anchor, a
    // texel corner kept at the player's feet, so near the player it holds still (turned about the planet's centre,
    // 86 m away, it slid 1-2 texels a frame across every crown and wall while walking).
    const shadowCam = this.sun.shadow.camera;
    const texel = (shadowCam.right - shadowCam.left) / this.sun.shadow.mapSize.x;
    _lightX.crossVectors(shadowCam.up, _sunDir);
    if (_lightX.lengthSq() < 1e-8) _lightX.set(1, 0, 0);
    _lightX.normalize();
    _lightY.crossVectors(_sunDir, _lightX).normalize();
    if (!this.shadowAnchored) {
      this.shadowAnchor.copy(focus);
      this.shadowAnchored = true;
    }
    _toFocus.subVectors(focus, this.shadowAnchor);
    this.shadowAnchor
      .addScaledVector(_lightX, Math.round(_toFocus.dot(_lightX) / texel) * texel)
      .addScaledVector(_lightY, Math.round(_toFocus.dot(_lightY) / texel) * texel)
      .addScaledVector(_sunDir, _toFocus.dot(_sunDir));
    _snapped.copy(this.shadowAnchor);
    this.sun.target.position.copy(_snapped);
    this.sun.position.copy(_snapped).addScaledVector(_sunDir, 70);
    this.sun.target.updateMatrixWorld();

    const u = this.sky.material.uniforms;
    (u.uUp!.value as THREE.Vector3).copy(up);
    (u.uTop!.value as THREE.Color).copy(cur.skyTop);
    (u.uHorizon!.value as THREE.Color).copy(cur.skyHorizon);
    (u.uSunDir!.value as THREE.Vector3).copy(_sunDir);
    (u.uSunColor!.value as THREE.Color).copy(cur.sunColor);
    u.uAtmos!.value = a;
    u.uTime!.value = this.time;
    camera.getWorldPosition(_toFocus);
    this.sky.position.copy(_toFocus);
    this.stars.position.copy(_toFocus);
    this.stars.quaternion.copy(this.starTurn);
    (u.uTurn!.value as THREE.Matrix3).setFromMatrix4(_turn.makeRotationFromQuaternion(_turnBack.copy(this.starTurn).invert()));
    this.stars.material.opacity = lerp(1, cur.starAmount, a);
  }

  get sunDirection(): THREE.Vector3 {
    return _sunDir;
  }
}
