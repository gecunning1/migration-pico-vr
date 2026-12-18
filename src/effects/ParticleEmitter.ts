import * as THREE from 'three';
import { FX } from './fxTuning';
import type { EffectConfig } from '../core/Config';
import { clamp, lerp } from '../core/math';
import { effectT, type MemoryEffect, type NodeContext } from './types';

const _pts: THREE.Vector3[] = [];
const _pos = new THREE.Vector3();
const _vel = new THREE.Vector3();
const _up = new THREE.Vector3();
const _side = new THREE.Vector3();
const STEAM = new THREE.Color('#fff8ef');
const SPARK = new THREE.Color('#ffd89a');
const DUST = new THREE.Color('#fff4dc');
// wood smoke reads against a bright hazy sky as a soft blue-grey
const SMOKE = new THREE.Color('#8e8c8a');
/** The way the wind leans the smoke (world space; any direction off the vertical will do on a planet). */
const WIND = new THREE.Vector3(0.6, 0.15, 0.35).normalize();

/**
 * Steam / sparkles rising from rig objects, tagged props or effect-made copies; `dust`: motes hanging in the air
 * around the points (in a shaft of light), drifting slowly for several seconds; `smoke`: a thin wisp from a chimney
 * (an `at` point in the house's own frame, `tag:house@x,y,z`), rising slowly, widening and leaning with the wind.
 */
export class ParticleEmitterEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  private readonly ctx: NodeContext;
  private acc = 0;
  private refreshTimer = 0;
  private readonly points: THREE.Vector3[] = [];

  constructor(cfg: EffectConfig, ctx: NodeContext) {
    this.cfg = cfg;
    this.ctx = ctx;
  }

  apply(progress: number, dt: number): void {
    if (dt <= 0) return;
    const t = effectT(this.cfg, progress);
    const [r0, r1] = [this.cfg.rate?.[0] ?? 2, this.cfg.rate?.[1] ?? 20];
    const kind = FX.particles * (this.cfg.kind === 'steam' ? FX.steam : this.cfg.kind === 'dust' ? FX.dust : 1);
    const rate = lerp(r0, r1, t) * clamp(this.ctx.intensity(), 0, 1.5) * kind;
    this.refreshTimer -= dt;
    if (this.refreshTimer <= 0) {
      this.refreshTimer = 0.5;
      this.points.length = 0;
      for (const ref of this.cfg.at ?? []) {
        _pts.length = 0;
        this.ctx.resolvePoints(ref, _pts);
        for (const p of _pts) this.points.push(p.clone());
      }
    }
    if (this.points.length === 0) return;
    this.acc += rate * dt;
    const sparkle = this.cfg.kind === 'sparkle';
    const dust = this.cfg.kind === 'dust';
    let budget = 40;
    while (this.acc >= 1 && budget-- > 0) {
      this.acc -= 1;
      const p = this.points[Math.floor(Math.random() * this.points.length)]!;
      _up.copy(p).normalize();
      if (this.cfg.kind === 'smoke') {
        // from the flue's mouth (a point given in the prop's own frame: `tag:house@x,y,z`)
        _pos.copy(p);
        _side.copy(WIND).addScaledVector(_up, -WIND.dot(_up)).normalize();
        _pos.addScaledVector(_side, (Math.random() - 0.5) * 0.12);
        _vel.copy(_up).multiplyScalar(0.32 + Math.random() * 0.18).addScaledVector(_side, 0.16 + Math.random() * 0.1);
        this.ctx.particles.emit(_pos, _vel, 4.5 + Math.random() * 2, 0.25, 1.3, SMOKE, 0.3, 0.05);
        continue;
      }
      if (dust) {
        // Anywhere in a column about a metre across and a few metres high.
        _side.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(2.2);
        _side.addScaledVector(_up, -_side.dot(_up));
        _pos.copy(p).add(_side).addScaledVector(_up, 0.3 + Math.random() * 3.4);
        _vel.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.09).addScaledVector(_up, -0.02);
        this.ctx.particles.emit(_pos, _vel, 5 + Math.random() * 4, 0.035, 0.03, DUST, 0.8, 0);
        continue;
      }
      _side.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.25);
      _pos.copy(p).add(_side);
      _vel.copy(_up).multiplyScalar(sparkle ? 0.5 + Math.random() * 0.6 : 0.55 + Math.random() * 0.5).addScaledVector(_side, 0.8);
      this.ctx.particles.emit(_pos, _vel, sparkle ? 1.6 + Math.random() : 2.4 + Math.random() * 1.2, sparkle ? 0.08 : 0.25, sparkle ? 0.02 : 1.15, sparkle ? SPARK : STEAM, sparkle ? 0.9 : 0.32, 0.4);
    }
    if (this.acc > 4) this.acc = 0;
  }

  dispose(): void {
    this.points.length = 0;
  }
}
