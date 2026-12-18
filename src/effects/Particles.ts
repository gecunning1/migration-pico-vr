import * as THREE from 'three';

const VERTEX = /* glsl */ `
attribute float aAlpha;
attribute float aSize;
attribute vec3 aColor;
varying float vAlpha;
varying vec3 vColor;
#include <common>
#include <fog_pars_vertex>
void main() {
  vAlpha = aAlpha;
  vColor = aColor;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uScale / max(0.001, -mvPosition.z);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const FRAGMENT = /* glsl */ `
varying float vAlpha;
varying vec3 vColor;
#include <common>
#include <fog_pars_fragment>
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c);
  float a = smoothstep(0.5, 0.0, d) * vAlpha;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vColor, a);
  #include <fog_fragment>
}
`;

interface Particle {
  life: number;
  maxLife: number;
  size0: number;
  size1: number;
  alpha: number;
  drag: number;
}

const _v = new THREE.Vector3();

/** Pooled soft billboard particles for steam, sparkles and data dissolving. */
export class ParticleSystem {
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly capacity: number;
  private readonly positions: Float32Array;
  private readonly velocities: Float32Array;
  private readonly alphas: Float32Array;
  private readonly sizes: Float32Array;
  private readonly colors: Float32Array;
  private readonly particles: Particle[];
  private cursor = 0;
  private active = 0;
  private readonly material: THREE.ShaderMaterial;

  constructor(capacity: number, additive: boolean) {
    this.capacity = capacity;
    this.positions = new Float32Array(capacity * 3);
    this.velocities = new Float32Array(capacity * 3);
    this.alphas = new Float32Array(capacity);
    this.sizes = new Float32Array(capacity);
    this.colors = new Float32Array(capacity * 3);
    this.particles = Array.from({ length: capacity }, () => ({ life: 0, maxLife: 0, size0: 0, size1: 0, alpha: 0, drag: 0 }));
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage));
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX.replace('#include <common>', '#include <common>\nuniform float uScale;'),
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      fog: true,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uScale: { value: 600 } }]),
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }

  setViewportHeight(px: number): void {
    this.material.uniforms.uScale!.value = px * 0.9;
  }

  emit(pos: THREE.Vector3, vel: THREE.Vector3, life: number, size0: number, size1: number, color: THREE.Color, alpha = 1, drag = 0.6): void {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.capacity;
    const p = this.particles[i]!;
    if (p.life <= 0) this.active++;
    p.life = life;
    p.maxLife = life;
    p.size0 = size0;
    p.size1 = size1;
    p.alpha = alpha;
    p.drag = drag;
    this.positions[i * 3] = pos.x; this.positions[i * 3 + 1] = pos.y; this.positions[i * 3 + 2] = pos.z;
    this.velocities[i * 3] = vel.x; this.velocities[i * 3 + 1] = vel.y; this.velocities[i * 3 + 2] = vel.z;
    this.colors[i * 3] = color.r; this.colors[i * 3 + 1] = color.g; this.colors[i * 3 + 2] = color.b;
  }

  update(dt: number): void {
    if (this.active === 0) return;
    let alive = 0;
    for (let i = 0; i < this.capacity; i++) {
      const p = this.particles[i]!;
      if (p.life <= 0) {
        this.alphas[i] = 0;
        continue;
      }
      p.life -= dt;
      if (p.life <= 0) {
        this.alphas[i] = 0;
        continue;
      }
      alive++;
      const k = 1 - p.life / p.maxLife;
      const damping = Math.exp(-p.drag * dt);
      _v.set(this.velocities[i * 3]!, this.velocities[i * 3 + 1]!, this.velocities[i * 3 + 2]!).multiplyScalar(damping);
      this.velocities[i * 3] = _v.x; this.velocities[i * 3 + 1] = _v.y; this.velocities[i * 3 + 2] = _v.z;
      this.positions[i * 3] = this.positions[i * 3]! + _v.x * dt;
      this.positions[i * 3 + 1] = this.positions[i * 3 + 1]! + _v.y * dt;
      this.positions[i * 3 + 2] = this.positions[i * 3 + 2]! + _v.z * dt;
      this.sizes[i] = p.size0 + (p.size1 - p.size0) * k;
      this.alphas[i] = p.alpha * Math.sin(Math.PI * Math.min(1, k * 1.15)) ;
    }
    this.active = alive;
    const geo = this.points.geometry;
    (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('aColor') as THREE.BufferAttribute).needsUpdate = true;
  }

  clear(): void {
    for (const p of this.particles) p.life = 0;
    this.alphas.fill(0);
    this.active = 0;
    (this.points.geometry.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
  }

  dispose(): void {
    this.points.geometry.dispose();
    this.material.dispose();
  }
}
