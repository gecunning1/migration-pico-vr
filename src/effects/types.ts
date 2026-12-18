import type * as THREE from 'three';
import type { AssetRegistry } from '../assets/AssetRegistry';
import type { EffectConfig, PlacedObjectConfig } from '../core/Config';
import type { NodeState } from '../core/EventBus';
import { clamp, smoothstep } from '../core/math';
import type { PlanetPath } from '../player/PlanetPath';
import type { Environment } from '../world/Environment';
import type { ParticleSystem } from './Particles';

/** A placed scene object; effects compose multipliers/offsets that the node commits each frame. */
export interface PlacedRuntime {
  readonly cfg: PlacedObjectConfig;
  readonly object: THREE.Group;
  readonly s: number;
  readonly x: number;
  readonly h: number;
  readonly baseScale: THREE.Vector3;
  readonly basePosition: THREE.Vector3;
  readonly baseQuaternion: THREE.Quaternion;
  /** Extra local rotation from the config (`rot`), applied after the path orientation. */
  readonly localRotation?: THREE.Quaternion;
  readonly tags: ReadonlySet<string>;
  readonly fxScale: THREE.Vector3;
  /** Path-space offset (s, x, h) in metres. */
  readonly fxShift: { s: number; x: number; h: number };
  /** Extra rotation around the local up axis (radians). */
  fxYaw: number;
  /** Extra rotation around the local x axis (radians): idle rocking. */
  fxTilt?: number;
  /** Extra rotation around the local z axis (radians): a wall folding down sideways. */
  fxRoll?: number;
  /**
   * How far an effect has taken it out of the way (0 … 1): a `fold` laying it down, an `appear` taking it away again
   * (`until`). From half way it no longer blocks the way. (Something not there yet still does: nothing rises round the
   * player.)
   */
  fxClear?: number;
  /**
   * The whole pose an effect has it in this frame (world position and rotation, instead of its placement's): a building
   * flying up off the ground into the street curled over the road (`fly`). Path-space shifts do not apply.
   */
  fxPose?: { position: THREE.Vector3; quaternion: THREE.Quaternion } | null;
  /** V28 (`rideOn`): the prop this one rides on: it is taken along however that one moves. */
  rideOn?: PlacedRuntime | null;
  fxVisible: boolean;
  /**
   * V24: the part of this frame's moves its collider goes with: a `shift` along the road and across it (s, x) and a
   * `stretch` along the prop's own x and z (kx, kz). D00's back gate, its water jars and broom pulled back with the
   * yard blocked where they had stood and could be walked into where they stood now. (A `drive`, an idle walk, a `fly`
   * and the idle sways keep their own ways.)
   */
  fxBody?: { s: number; x: number; kx: number; kz: number };
}

/** What a memory effect may touch inside its story node. */
export interface NodeContext {
  readonly id: string;
  readonly start: number;
  readonly group: THREE.Group;
  readonly path: PlanetPath;
  readonly registry: AssetRegistry;
  readonly env: Environment;
  readonly particles: ParticleSystem;
  readonly focusS: number;
  /** Where the node is in its story (idle, interacting, the reveal pause, its data, complete). */
  readonly state: NodeState;
  intensity(): number;
  /** 1 while the player is inside the node, fading to 0 within 10 m outside it (looks of the whole picture). */
  presence(): number;
  /** Where the player is on the road (arc length). */
  playerS(): number;
  /** Height of the land over the planet's surface at road position `s` (arc length), `x` across. */
  land(s: number, x: number): number;
  objectsByTag(tag: string): readonly PlacedRuntime[];
  objectById(id: string): PlacedRuntime | undefined;
  /** World anchor points for particle emitters (`rig:<id>`, `tag:<tag>`, `fx:<tag>`). */
  resolvePoints(ref: string, out: THREE.Vector3[]): void;
  groundMaterial(): THREE.MeshStandardMaterial | null;
  /** Intensify (or quiet) an ambience profile; boost 1 = neutral. */
  ambience(key: string, profile: string, boost: number): void;
  /** How far a prop of the interaction has been turned (radians; null without it). */
  rigSpin?(id: string): number | null;
}

export interface MemoryEffect {
  readonly cfg: EffectConfig;
  apply(progress: number, dt: number, time: number): void;
  /** World positions of objects this effect produced that carry `tag` (data gather / emitters). */
  collectPositions?(tag: string, out: THREE.Vector3[]): void;
  fovOffset?(): number;
  dispose(): void;
}

export function tagOf(ref: string | undefined): string {
  if (!ref) return '';
  return ref.startsWith('tag:') ? ref.slice(4) : ref;
}

/** Fade-back factor of an effect's optional `until` window (1 = fully active). */
export function untilFactor(cfg: EffectConfig, progress: number): number {
  const u = cfg.until;
  if (!u || u.length < 2) return 1;
  return 1 - smoothstep(u[0]!, Math.max(u[0]! + 1e-4, u[1]!), progress);
}

/** Smooth 0..1 strength of an effect at a memory progress, including its `until` window. */
export function effectT(cfg: EffectConfig, progress: number): number {
  return smoothstep(cfg.from, Math.max(cfg.from + 1e-4, cfg.to), progress) * untilFactor(cfg, progress);
}

/** Linear 0..1 position inside the effect window (for staggered sweeps), including `until`. */
export function effectLinear(cfg: EffectConfig, progress: number): number {
  const span = Math.max(1e-4, cfg.to - cfg.from);
  return clamp((progress - cfg.from) / span, 0, 1) * untilFactor(cfg, progress);
}

/**
 * V22 (the user: "d12电灯的更新不及时"): a staggered change that runs ahead of the player instead of along the memory's
 * progress (EffectConfig.ahead) — D12's street lamps came on only as the player reached them, the last ones after
 * they had walked under them. Once the effect's window opens (the progress at its `from`) a front sweeps out from the
 * player, no faster than `speed` m/s (the lamps already within reach light one after another), and from then on keeps
 * `lead` metres ahead of the furthest the player has walked. A target the front has reached turns over `fade` seconds
 * (a lamp switching on, never left half lit where the player stops). The window closing again (the memory starting
 * over) turns every target back.
 */
export class AheadFront {
  private front = -Infinity;
  private reach = -Infinity;
  private clock = 0;
  /** When the front reached each target (node-relative s → clock). */
  private readonly reached = new Map<number, number>();

  constructor(private readonly cfg: NonNullable<EffectConfig['ahead']>) {}

  update(ctx: NodeContext, open: boolean, dt: number): void {
    if (!open) {
      this.front = -Infinity;
      this.reach = -Infinity;
      this.reached.clear();
      return;
    }
    this.clock += dt;
    const player = ctx.playerS() - ctx.start;
    this.reach = Math.max(this.reach, player);
    if (!Number.isFinite(this.front)) this.front = player;
    this.front = Math.max(this.front, Math.min(this.reach + this.cfg.lead, this.front + (this.cfg.speed ?? 12) * dt));
  }

  /** How far a target standing at node-relative `s` has turned (0..1). */
  at(s: number): number {
    if (this.front < s) return 0;
    let t0 = this.reached.get(s);
    if (t0 === undefined) this.reached.set(s, (t0 = this.clock));
    return smoothstep(0, Math.max(0.01, this.cfg.fade ?? 0.4), this.clock - t0);
  }
}
