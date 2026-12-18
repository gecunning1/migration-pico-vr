import * as THREE from 'three';
import { queueLamp } from '../art/ArtDirector';
import { FX } from './fxTuning';
import type { EffectConfig } from '../core/Config';
import { clamp, hashString, mulberry32 } from '../core/math';
import { orderedTargets } from './ModelReplace';
import { AheadFront, effectLinear, tagOf, type MemoryEffect, type NodeContext, type PlacedRuntime } from './types';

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
  // Bright under the lamp head, gone at the ground; the edges of the cone melt into the dark.
  float along = pow( vUv.y, 1.7 );
  float facing = abs( dot( normalize( vNormalV ), normalize( vViewV ) ) );
  float a = along * pow( facing, 1.6 ) * uStrength * 0.55;
  gl_FragColor = vec4( uColor * a, a );
}
`;

const beamGeometries = new Map<string, THREE.BufferGeometry>();

let haloTexture: THREE.CanvasTexture | null = null;

/** Soft round glow drawn around a lit bulb (white core fading out), tinted by the lamp colour (also: a beacon's glow). */
export function halo(): THREE.CanvasTexture {
  if (haloTexture) return haloTexture;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const g = canvas.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.18, 'rgba(255,255,255,0.75)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.22)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  haloTexture = new THREE.CanvasTexture(canvas);
  haloTexture.colorSpace = THREE.SRGBColorSpace;
  return haloTexture;
}

function beamGeometry(height: number, radius: number): THREE.BufferGeometry {
  const key = `${height}|${radius}`;
  let geo = beamGeometries.get(key);
  if (!geo) {
    geo = new THREE.CylinderGeometry(0.1, radius, height, 28, 1, true);
    geo.translate(0, -height / 2, 0);
    beamGeometries.set(key, geo);
  }
  return geo;
}

interface LampEntry {
  target: PlacedRuntime;
  order: number;
  beam: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  glow: THREE.Sprite;
}

/**
 * Street lamps that really shine: as the memory deepens each tagged lamp head
 * lights up (in the same order as a `blend` with `order`), a soft beam falls
 * from it and the ground, grass and walls under it take the light.
 */
export class LampLightEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  private readonly ctx: NodeContext;
  private readonly entries: LampEntry[] = [];
  /** V22: the lamps light ahead of the player instead of along the progress (`ahead`). */
  private readonly ahead: AheadFront | null;

  constructor(cfg: EffectConfig, ctx: NodeContext) {
    this.cfg = cfg;
    this.ctx = ctx;
    this.ahead = cfg.ahead ? new AheadFront(cfg.ahead) : null;
    const rng = mulberry32(cfg.seed ?? hashString(`${ctx.id}:lamps:${cfg.targets}`));
    const color = new THREE.Color(cfg.color ?? '#ffd49a');
    const ordered = orderedTargets(ctx, ctx.objectsByTag(tagOf(cfg.targets)), cfg.order ?? 'near', rng);
    for (const { t, order } of ordered) {
      const material = new THREE.ShaderMaterial({
        vertexShader: BEAM_VERTEX,
        fragmentShader: BEAM_FRAGMENT,
        uniforms: { uColor: { value: color }, uStrength: { value: 0 } },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      });
      const beam = new THREE.Mesh(beamGeometry(Math.max(0.5, t.h), typeof cfg.scale === 'number' ? cfg.scale : 2.3), material);
      beam.position.copy(t.basePosition);
      beam.quaternion.copy(t.baseQuaternion);
      beam.visible = false;
      beam.renderOrder = 5;
      beam.name = 'lamp-beam';
      ctx.group.add(beam);
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: halo(), color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 }));
      glow.position.copy(t.basePosition);
      glow.scale.setScalar(1.9);
      glow.visible = false;
      glow.renderOrder = 6;
      glow.name = 'lamp-glow';
      ctx.group.add(glow);
      this.entries.push({ target: t, order, beam, glow });
    }
  }

  apply(progress: number, dt = 0): void {
    const strength = clamp(this.ctx.intensity(), 0, 1);
    const linear = effectLinear(this.cfg, progress) * strength;
    const spread = 1.2;
    this.ahead?.update(this.ctx, progress >= this.cfg.from, dt);
    for (const e of this.entries) {
      const k = (this.ahead ? this.ahead.at(e.target.cfg.s) * strength : clamp((linear * (1 + spread) - e.order * spread) / 0.5, 0, 1)) * FX.lamps;
      e.beam.visible = k > 0.01;
      e.beam.material.uniforms.uStrength!.value = k;
      e.glow.visible = k > 0.01;
      e.glow.material.opacity = k * 0.95;
      if (k > 0.01) queueLamp(e.target.basePosition, k);
    }
  }

  dispose(): void {
    for (const e of this.entries) {
      e.beam.parent?.remove(e.beam);
      e.beam.material.dispose();
      e.glow.parent?.remove(e.glow);
      e.glow.material.dispose();
    }
    this.entries.length = 0;
  }
}
