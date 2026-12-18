import * as THREE from 'three';
import type { MotionConfig } from '../core/Config';
import { clamp, damp, hashString, smoothstep } from '../core/math';
import type { PlacedRuntime } from '../effects/types';
import type { Obstacle } from '../player/PlayerController';

interface LightRecord {
  material: THREE.MeshStandardMaterial;
  base: number;
}

interface Mover {
  p: PlacedRuntime;
  cfg: MotionConfig;
  phase: number;
  /** A jointed figure: its body breathes and looks around by itself (FigureMotion), only its walk moves it here. */
  figure: boolean;
  /** Glowing materials of the prop (pulse, flicker) with the intensity the memory effects left this frame. */
  lights: LightRecord[];
  /** A walker's own clock (it stands still while the player is in its way) and how fast that clock runs (0..1). */
  clock: number;
  rate: number;
  /** Its collider, moved with it (walk), and where the collider sits off the walker's feet (s, x). */
  obstacle: Obstacle | null;
  off: [number, number];
}

const TAU = Math.PI * 2;

/** Shortest turn from angle a to b (radians). */
function turnTo(a: number, b: number): number {
  return b - a - TAU * Math.round((b - a) / TAU);
}

/** Share of a walk covered at time fraction x: an even pace, easing in and out over `e` of the time at each end. */
function evenPace(x: number, e: number): number {
  const v = 1 / (1 - e);
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x < e) return (v * x * x) / (2 * e);
  if (x > 1 - e) return 1 - (v * (1 - x) * (1 - x)) / (2 * e);
  return v * (x - e / 2);
}

/**
 * A patrol along the road (node time t, one round trip every `period` seconds): walk the length at an even pace facing
 * the way it goes, stop at the end and turn to the placed direction (the figure stands looking where it was set to
 * look), then turn round and walk back, and the same at the other end. Turns take about a second per half circle.
 * Returns the offset along the road and the turn from the placed direction.
 */
function patrol(t: number, period: number, amp: number, yaw0: number, out: { d: number; turn: number }): { d: number; turn: number } {
  const aOut = Math.PI - yaw0;
  const aBack = -yaw0;
  const turns = [turnTo(aOut, 0), turnTo(0, aBack), turnTo(aBack, 0), turnTo(0, aOut)];
  const td = turns.map((a) => Math.abs(a) / Math.PI * 1.1);
  let pause = Math.min(2.4, 0.1 * period);
  let walk = (period - 2 * pause - td.reduce((s, x) => s + x, 0)) / 2;
  if (walk < 0.3 * period) {
    pause = Math.max(0, (period - 0.6 * period - td.reduce((s, x) => s + x, 0)) / 2);
    walk = 0.3 * period;
  }
  // People walk at an unhurried pace (on average 0.8 m/s or more, about 1.1 m/s between speeding up and slowing
  // down): a slow round is a walk at that pace and a longer stand at each end
  if ((2 * amp) / Math.max(0.1, walk) < 0.8) {
    walk = (2 * amp) / 0.8;
    pause = Math.max(0, (period - 2 * walk - td.reduce((s, x) => s + x, 0)) / 2);
  }
  const total = 2 * walk + 2 * pause + td.reduce((s, x) => s + x, 0);
  let u = ((t % total) + total) % total;
  const ease = Math.min(0.3, 0.9 / Math.max(0.5, walk));
  // the walk out, the turn to rest, the rest, the turn back; then the same the other way
  const segs: Array<[number, (k: number) => void]> = [
    [walk, (k) => { out.d = -amp + 2 * amp * evenPace(k, ease); out.turn = aOut; }],
    [td[0]!, (k) => { out.d = amp; out.turn = aOut + turns[0]! * smoothstep(0, 1, k); }],
    [pause, () => { out.d = amp; out.turn = 0; }],
    [td[1]!, (k) => { out.d = amp; out.turn = turns[1]! * smoothstep(0, 1, k); }],
    [walk, (k) => { out.d = amp - 2 * amp * evenPace(k, ease); out.turn = aBack; }],
    [td[2]!, (k) => { out.d = -amp; out.turn = aBack + turns[2]! * smoothstep(0, 1, k); }],
    [pause, () => { out.d = -amp; out.turn = 0; }],
    [td[3]!, (k) => { out.d = -amp; out.turn = turns[3]! * smoothstep(0, 1, k); }],
  ];
  for (let i = 0; i < segs.length; i++) {
    const [len, at] = segs[i]!;
    if (u <= len || i === segs.length - 1) {
      at(len > 0 ? Math.min(1, u / len) : 1);
      return out;
    }
    u -= len;
  }
  return out;
}

const _patrol = { d: 0, turn: 0 };

/**
 * IdleMotion: the shared animation component for props that should not stand frozen between interactions — a
 * passer-by pacing in the waiting hall, a seated passenger breathing, hens pecking, a calendar page rocking in the
 * draught, a lathe trembling at work, a screen's light breathing, a street lamp dipping now and then. Pure
 * functions of the node clock, applied after the memory effects (so a lamp a memory has just lit still flickers),
 * with the prop's collider following a walker. Kept small and few per node on purpose.
 */
export class IdleMotion {
  private readonly movers: Mover[] = [];
  private last = Number.NaN;

  add(p: PlacedRuntime, cfg: MotionConfig, obstacle: Obstacle | null, figure = false): void {
    const lights: LightRecord[] = [];
    if (cfg.type === 'pulse' || cfg.type === 'flicker') {
      const seen = new Set<THREE.Material>();
      p.object.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || mesh.userData.label) return;
        for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          const std = m as THREE.MeshStandardMaterial;
          // Every own material: a bulb a memory lights later (its glow set by a blend effect each frame) flickers too.
          if (!std.isMeshStandardMaterial || seen.has(std) || !std.userData.unique) continue;
          seen.add(std);
          lights.push({ material: std, base: std.emissiveIntensity });
        }
      });
    }
    const phase = cfg.phase ?? (hashString(p.cfg.id) % 1000) / 1000;
    const walker = cfg.type === 'walk' && obstacle?.kind === 'circle' ? obstacle : null;
    this.movers.push({ p, cfg, phase, figure, clock: Number.NaN, rate: 1, lights, obstacle: walker, off: walker ? [walker.s - p.s, walker.x - p.x] : [0, 0] });
  }

  /** Whether any mover walks (the node then tells it where the player stands). */
  get walking(): boolean {
    return this.movers.some((m) => m.cfg.type === 'walk');
  }

  get size(): number {
    return this.movers.length;
  }

  /** Before the memory effects run: the lights start from their resting glow (effects may then change it). */
  reset(): void {
    for (const m of this.movers) for (const l of m.lights) l.material.emissiveIntensity = l.base;
  }

  /**
   * After the memory effects: add the idle motion of every mover at node time `t`. `player` (road coordinates of the
   * camera) lets a walker stop short of the player standing in its way, and walk on once the way is clear. `peak`: the
   * furthest the memory has come (a motion with `until` stops for good from there).
   */
  apply(t: number, player: { s: number; x: number } | null = null, peak = 0): void {
    const dt = Number.isFinite(this.last) ? clamp(t - this.last, 0, 0.1) : 0;
    this.last = t;
    for (const m of this.movers) {
      const { p, cfg } = m;
      if (!p.fxVisible) continue;
      if (cfg.until !== undefined && peak >= cfg.until) continue;
      const amp = cfg.amp;
      const w = (cfg.speed ?? 0.5) * TAU;
      const a = t * w + m.phase * TAU;
      // A figure's own body breathes, shifts and looks around (FigureMotion): no rocking the whole of it.
      if (m.figure && cfg.type !== 'walk' && cfg.type !== 'pulse' && cfg.type !== 'flicker') continue;
      switch (cfg.type) {
        case 'bob':
          p.fxShift.h += (amp ?? 0.01) * Math.sin(a);
          break;
        case 'sway':
          p.fxYaw += ((amp ?? 4) * Math.PI / 180) * Math.sin(a);
          break;
        case 'tilt':
          p.fxTilt = (p.fxTilt ?? 0) + ((amp ?? 3) * Math.PI / 180) * (Math.sin(a) * 0.7 + Math.sin(a * 2.3 + 1.1) * 0.3);
          break;
        case 'spin':
          p.fxYaw += t * (cfg.speed ?? 0.5) * TAU + m.phase * TAU;
          break;
        case 'shake':
          p.fxShift.h += (amp ?? 0.003) * (Math.sin(a) * 0.6 + Math.sin(a * 2.7 + 1) * 0.4);
          break;
        case 'walk': {
          const period = 1 / Math.max(0.004, cfg.speed ?? 0.05);
          const yaw0 = ((p.cfg.yaw ?? 0) * Math.PI) / 180;
          if (!Number.isFinite(m.clock)) m.clock = t + m.phase * period;
          // Someone in the way (within a step or two ahead, on its line): slow to a stop, wait, then walk on.
          let blocked = false;
          if (player) {
            const here = patrol(m.clock, period, amp ?? 1.5, yaw0, _patrol).d;
            const ahead = patrol(m.clock + 0.3, period, amp ?? 1.5, yaw0, _patrol).d - here;
            if (Math.abs(ahead) > 0.05) {
              const gap = (player.s - (p.s + p.fxShift.s + here)) * Math.sign(ahead);
              blocked = gap > 0 && gap < 1.6 && Math.abs(player.x - (p.x + p.fxShift.x)) < 0.9;
            }
          }
          m.rate = damp(m.rate, blocked ? 0 : 1, 5, dt);
          m.clock += m.rate * dt;
          const { d, turn } = patrol(m.clock, period, amp ?? 1.5, yaw0, _patrol);
          p.fxShift.s += d;
          p.fxYaw += turn;
          // the collider keeps to the walker's suitcase side as they turn
          if (m.obstacle && m.obstacle.kind === 'circle') {
            const c = Math.cos(turn);
            const sn = Math.sin(turn);
            m.obstacle.s = p.s + d + m.off[1] * sn + m.off[0] * c;
            m.obstacle.x = p.x + m.off[1] * c - m.off[0] * sn;
          }
          break;
        }
        case 'pulse': {
          const k = 1 + (amp ?? 0.08) * Math.sin(a);
          for (const l of m.lights) l.material.emissiveIntensity *= k;
          break;
        }
        case 'flicker': {
          // Mostly steady; every few seconds a short dip or two.
          const slot = Math.floor(t * (cfg.speed ?? 0.35) + m.phase * 7);
          const r = ((hashString(`${p.cfg.id}:${slot}`) % 1000) / 1000);
          const local = (t * (cfg.speed ?? 0.35) + m.phase * 7) % 1;
          const dip = r > 0.55 && local > 0.4 && local < 0.52 ? (amp ?? 0.5) * (0.6 + 0.4 * Math.sin(t * 61)) : 0;
          for (const l of m.lights) l.material.emissiveIntensity *= 1 - dip;
          break;
        }
        default:
          break;
      }
    }
  }

  clear(): void {
    for (const m of this.movers) for (const l of m.lights) l.material.emissiveIntensity = l.base;
    this.movers.length = 0;
  }
}
