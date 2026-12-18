import * as THREE from 'three';
import type { EffectConfig, FlyConfig } from '../core/Config';
import { clamp, easeInOutCubic, lerp } from '../core/math';
import { tagOf, type MemoryEffect, type NodeContext, type PlacedRuntime } from './types';

const _up = new THREE.Vector3(0, 1, 0);
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _frame = { pos: new THREE.Vector3(), up: new THREE.Vector3(), tangent: new THREE.Vector3(), right: new THREE.Vector3() };

interface FlyEntry {
  target: PlacedRuntime;
  at: number;
  delay: number;
  /** Arc length of the place on the ground and of the place it flies to. */
  s0: number;
  s1: number;
  /** Angle about the axis (0 straight under it, toward +x) and distance from it, on the ground and up there. */
  theta0: number;
  theta1: number;
  rho0: number;
  rho1: number;
  /** Metres the way swings in toward the axis half way (FlyConfig.arc). */
  arc: number;
  /** The road's line (world), the turn about it from the ground's rotation to the final one, and what is left over. */
  tangent: THREE.Vector3;
  turn: number;
  rest: THREE.Quaternion;
  ground: THREE.Quaternion;
  pose: { position: THREE.Vector3; quaternion: THREE.Quaternion };
  started: boolean;
  clock: number;
  t: number;
}

/**
 * Fly (B4 城市翻过来): the tagged props with a `fly` place stand there first, on the ground beside the road, a street
 * like any other. As the player reaches a prop's `at` it lifts off (after its `delay`) and over `duration` seconds
 * swings up into its own place on the street curled over the road: about an axis along the road `pivot` metres over
 * it, so a building climbs the wall of the tube rather than cutting across it, and turns as the wall does (the far
 * ones over onto their heads). Once up, it stays. A memory built with the player already past a prop's `at` (a
 * journey continued further on) has it up there at once.
 */
export class FlyEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  private readonly ctx: NodeContext;
  private readonly entries: FlyEntry[] = [];
  private readonly duration: number;
  private first = true;

  constructor(cfg: EffectConfig, ctx: NodeContext) {
    this.cfg = cfg;
    this.ctx = ctx;
    this.duration = Math.max(0.1, cfg.duration ?? 4.5);
    const pivot = cfg.pivot ?? 24;
    const path = ctx.path;
    for (const target of ctx.objectsByTag(tagOf(cfg.targets))) {
      const fly = target.cfg.fly as FlyConfig | undefined;
      if (!fly) continue;
      const s0 = ctx.start + fly.s;
      const x0 = fly.x;
      const h0 = ctx.land(s0, x0) - 0.15 + (fly.h ?? 0);
      const ground = path.quaternionAt(s0, x0, fly.yaw ?? 0, new THREE.Quaternion());
      const groundPos = path.localToWorld(s0, x0, h0, new THREE.Vector3());
      const theta0 = Math.atan2(x0, pivot - h0);
      const rho0 = Math.hypot(x0, pivot - h0);
      let theta1 = Math.atan2(target.x, pivot - target.h);
      // (straight over the axis is either way round: the side it comes up from)
      if (theta1 - theta0 > Math.PI) theta1 -= Math.PI * 2;
      else if (theta0 - theta1 > Math.PI) theta1 += Math.PI * 2;
      const rho1 = Math.hypot(target.x, pivot - target.h);
      // The turn about the road's line: from the ground's up to the final up, the way the prop swings round the axis
      // (a building swung over onto its head turns the long way round with it, not back through the ground).
      const tangent = path.frameAt(target.s, _frame).tangent.clone();
      const ua = _a.copy(_up).applyQuaternion(ground);
      ua.addScaledVector(tangent, -ua.dot(tangent)).normalize();
      const ub = _b.copy(_up).applyQuaternion(target.baseQuaternion);
      ub.addScaledVector(tangent, -ub.dot(tangent)).normalize();
      let turn = Math.atan2(_c.crossVectors(ua, ub).dot(tangent), ua.dot(ub));
      const from = groundPos.sub(path.localToWorld(s0, 0, pivot, new THREE.Vector3()));
      const to = target.basePosition.clone().sub(path.localToWorld(target.s, 0, pivot, _c));
      const swing = Math.sign(from.cross(to).dot(tangent));
      if (Math.abs(turn) > Math.PI / 2 && swing !== 0 && Math.sign(turn) !== swing) turn += swing * Math.PI * 2;
      const turned = new THREE.Quaternion().setFromAxisAngle(tangent, turn).multiply(ground);
      const rest = turned.invert().multiply(target.baseQuaternion);
      this.entries.push({
        target, at: fly.at, delay: fly.delay ?? 0, s0, s1: target.s, theta0, theta1, rho0, rho1, arc: fly.arc ?? 0, tangent, turn, rest, ground,
        pose: { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() }, started: false, clock: 0, t: 0,
      });
    }
  }

  apply(_progress: number, dt: number): void {
    const ps = this.ctx.playerS() - this.ctx.start;
    const pivot = this.cfg.pivot ?? 24;
    const path = this.ctx.path;
    for (const e of this.entries) {
      if (this.first && ps > e.at + 12) {
        e.started = true;
        e.t = 1;
      }
      if (!e.started && ps >= e.at) {
        e.started = true;
        e.clock = 0;
      } else if (e.started && ps < e.at - 6) {
        // (back before it: a jump back in the console)
        e.started = false;
        e.t = 0;
      }
      if (e.started && e.t < 1) {
        e.clock += dt;
        e.t = clamp((e.clock - e.delay) / this.duration, 0, 1);
      }
      if (e.t >= 1) continue;
      const k = easeInOutCubic(e.t);
      const theta = lerp(e.theta0, e.theta1, k);
      // (V22: `arc` swings it in through the open middle of the tube on the way, a car thrown up to the street overhead)
      const rho = lerp(e.rho0, e.rho1, k) - e.arc * Math.sin(Math.PI * k);
      path.localToWorld(lerp(e.s0, e.s1, k), rho * Math.sin(theta), pivot - rho * Math.cos(theta), e.pose.position);
      e.pose.quaternion.setFromAxisAngle(e.tangent, e.turn * k).multiply(e.ground).multiply(_q.identity().slerp(e.rest, k));
      e.target.fxPose = e.pose;
    }
    this.first = false;
  }

  dispose(): void {}
}
