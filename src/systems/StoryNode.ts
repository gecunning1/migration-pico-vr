import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GroundMaterial, ToonMaterial, WIND } from '../art/ArtShaders';
import { GateBarrier, raiseDust } from '../art/GateBarrier';
import { MeadowDressing, artKitUrls, type DressingBlocker } from '../art/MeadowDressing';
import type { AssetRegistry } from '../assets/AssetRegistry';
import { disposeObject } from '../assets/AssetRegistry';
import { RopeLine, ropeMaterial } from '../assets/Rope';
import { models } from '../assets/ModelLibrary';
import type { AnchorKind, GateBarrierConfig, PlacedObjectConfig, SceneConfig, WorldConfig } from '../core/Config';
import type { EventBus, GameEvents, NodeState } from '../core/EventBus';
import { clamp, damp, DEG, easeInCubic, easeInOutCubic, lerp, smoothstep } from '../core/math';
import { resolvePace, type Pace } from '../core/Pace';
import { createEffect } from '../effects';
import type { ParticleSystem } from '../effects/Particles';
import type { MemoryEffect, NodeContext, PlacedRuntime } from '../effects/types';
import { AutoInteraction, WalkInteraction, type ProgressDriver } from '../interactions/DriverInteraction';
import { looking } from '../interactions/LookInteraction';
import { InteractionRig, type AnchorPose } from '../interactions/RepeatInteraction';
import type { RigObject } from '../interactions/types';
import type { PlanetPath } from '../player/PlanetPath';
import type { Obstacle } from '../player/PlayerController';
import type { Environment } from '../world/Environment';
import type { EnvironmentBlendTransition } from '../transitions/EnvironmentBlendTransition';
import type { DataFootprint, DataPace, DataVisualizationSystem } from './DataVisualizationSystem';
import { bendAlongRoad, RoadLine } from './AlongRoad';
import { IdleMotion } from './IdleMotion';
import type { InteractionSystem } from './InteractionSystem';
import type { SpatialTextSystem } from './SpatialTextSystem';
import type { TriggerSystem } from './TriggerSystem';

export interface NodeServices {
  scene: THREE.Scene;
  path: PlanetPath;
  /** The spiral as laid without its branch roads (σ): the main road going straight on past a branch road's fork. */
  spiral: PlanetPath;
  registry: AssetRegistry;
  texts: SpatialTextSystem;
  triggers: TriggerSystem;
  interaction: InteractionSystem;
  data: DataVisualizationSystem;
  env: Environment;
  particles: ParticleSystem;
  camera: THREE.PerspectiveCamera;
  bus: EventBus<GameEvents>;
  /** Overlay scene for hand-held interaction props. */
  handScene: THREE.Scene;
  world(): WorldConfig;
  intensity(): number;
  /** A sound of this node (its own recordings for the name, see AudioManager), placed at `at` when given. */
  sound(name: string, at?: THREE.Vector3, node?: string): void;
  chapter(node: SceneConfig): void;
  playerS(): number;
  anchorPose(kind: AnchorKind, offset: { s?: number; x?: number; h?: number }, out: AnchorPose): void;
  burst(world: THREE.Vector3, kind: 'sparkle' | 'steam', count: number): void;
  /** Intensify (or quiet) an ambience profile; boost 1 = neutral. */
  ambience(key: string, profile: string, boost: number): void;
  /** Environment blends entering / leaving this node (sink and rise tags). */
  transitions(id: string): { incoming: EnvironmentBlendTransition | null; outgoing: EnvironmentBlendTransition | null };
  /** Road width at an arc length (continuous path transition). */
  roadWidth(s: number): number;
  /** Height of the planet's land at (s, x) (0 on the road and the scenes; the hills between the turns). */
  land(s: number, x: number): number;
}

const GATE_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const GATE_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uDissolve;
uniform float uNear;
uniform vec3 uColor;
varying vec2 vUv;
float h21(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  float streak = 0.5 + 0.5 * sin(vUv.x * 54.0 + uTime * 1.4 + sin(vUv.x * 11.0 + uTime * 0.6) * 2.2);
  float drift = 0.5 + 0.5 * sin(vUv.y * 9.0 - uTime * 1.8 + vUv.x * 6.0);
  float edge = smoothstep(0.0, 0.1, vUv.x) * smoothstep(1.0, 0.9, vUv.x);
  float fade = smoothstep(1.0, 0.3, vUv.y) * smoothstep(0.0, 0.06, vUv.y);
  float n = h21(floor(vUv * vec2(36.0, 28.0)));
  float keep = step(uDissolve * 1.05, n);
  float alpha = (0.16 + 0.26 * streak * drift) * edge * fade * keep * (1.0 - uDissolve * 0.6) * uNear;
  if (alpha < 0.003) discard;
  gl_FragColor = vec4(uColor * (0.85 + 0.6 * streak), alpha);
}
`;

/** A shimmering curtain across the road; it blocks the way until the memory is complete. */
class MemoryGate {
  /** The curtain and the barrier (either may be missing). */
  readonly group = new THREE.Group();
  /** The curtain of light (null where a barrier stands instead, V18). */
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null = null;
  /** What stands across the way (V18). */
  readonly barrier: GateBarrier | null = null;
  readonly s: number;
  open = false;
  private dissolve = 0;

  constructor(path: PlanetPath, s: number, width: number, barrier: GateBarrierConfig | undefined, registry: AssetRegistry, particles: ParticleSystem | null = null) {
    this.s = s;
    this.group.name = 'memory-gate';
    if (barrier) {
      this.barrier = new GateBarrier(path, s, barrier, registry, particles ? (at, amount) => raiseDust(particles, at, amount) : null);
      this.group.add(this.barrier.group);
    }
    if (barrier && !barrier.curtain) return;
    const height = 3.6;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(width, height),
      new THREE.ShaderMaterial({
        vertexShader: GATE_VERTEX,
        fragmentShader: GATE_FRAGMENT,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: { uTime: { value: 0 }, uDissolve: { value: 0 }, uNear: { value: 1 }, uColor: { value: new THREE.Color('#ffd9a8') } },
      }),
    );
    path.localToWorld(s, 0, height / 2, this.mesh.position);
    path.quaternionAt(s, 0, 0, this.mesh.quaternion);
    this.mesh.name = 'memory-gate-curtain';
    this.mesh.renderOrder = 8;
    this.group.add(this.mesh);
  }

  private dim = 1;
  /** Metres the gate has moved along the road with the scenery it stands in (V20: `follow`). */
  private shift = 0;
  private sunk = 0;

  /** Where it stands now: the arc length the player is stopped before. */
  get at(): number {
    return this.s + this.shift;
  }

  /**
   * V20: the gate stands in its scenery — moved `shift` m along the road with it (the barrier, the curtain), and sunk
   * `drop` m into the ground with it as the memory goes (hidden once it is down). V22: `grow` scales the barrier's
   * pieces with the scenery as it is generated and taken away (hidden at nothing).
   */
  place(path: PlanetPath, shift: number, drop: number, hidden: boolean, grow = 1, growAt: THREE.Vector3 | null = null): void {
    this.barrier?.setGrow(grow, growAt);
    if (grow <= 0.01) hidden = true;
    if (Math.abs(shift - this.shift) > 1e-3) {
      this.shift = shift;
      this.barrier?.setShift(shift);
      if (this.mesh) {
        path.localToWorld(this.at, 0, this.mesh.geometry.parameters.height / 2, this.mesh.position);
        path.quaternionAt(this.at, 0, 0, this.mesh.quaternion);
      }
    }
    if (Math.abs(drop - this.sunk) > 1e-4) {
      this.sunk = drop;
      path.localToWorld(this.at, 0, 0, this.group.position).normalize().multiplyScalar(-drop);
    }
    this.group.visible = !hidden;
  }

  /** `quiet` dims the curtain (a data chart is being read in front of it). */
  update(dt: number, camera: THREE.Vector3, quiet = false): void {
    this.barrier?.update(dt);
    const mesh = this.mesh;
    if (!mesh) return;
    const u = mesh.material.uniforms;
    u.uTime!.value += dt;
    this.dim = damp(this.dim, quiet ? 0.25 : 1, 3, dt);
    // Fade when the camera presses against the curtain so it never washes out the view.
    u.uNear!.value = smoothstep(0.7, 3.2, camera.distanceTo(mesh.position)) * this.dim;
    if (this.open && this.dissolve < 1) {
      this.dissolve = Math.min(1, this.dissolve + dt / 1.6);
      u.uDissolve!.value = this.dissolve;
      if (this.dissolve >= 1) mesh.visible = false;
    }
  }

  setOpen(open: boolean, instant = false): void {
    this.open = open;
    if (!open) {
      this.dissolve = 0;
      this.barrier?.reset();
      if (this.mesh) {
        this.mesh.visible = true;
        this.mesh.material.uniforms.uDissolve!.value = 0;
      }
      return;
    }
    this.barrier?.clear(instant);
    if (instant) {
      this.dissolve = 1;
      if (this.mesh) this.mesh.visible = false;
    }
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    this.barrier?.dispose();
    if (this.mesh) {
      this.mesh.geometry.dispose();
      this.mesh.material.dispose();
    }
  }
}

const _tmp = new THREE.Vector3();
const _tmp2 = new THREE.Vector3();
const _lookUp = new THREE.Vector3();
const _camWorld = new THREE.Vector3();
const _tmp3 = new THREE.Vector3();
let vrCullDistanceOverride: number | null = null;

/** Override static object cull distance for VR quality tiers (null restores world.json default). */
export function setVRCullDistance(metres: number | null): void {
  vrCullDistanceOverride = metres;
}
const _work: RigObject[] = [];
/** Metres before the nearest thing still to be done that the way back opens to (within reach of it from there). */
const REACH_BACK = 2.5;
const _box = new THREE.Box3();
const _q = new THREE.Quaternion();
const _qTilt = new THREE.Quaternion();
const _axis = new THREE.Vector3();
const _swingDir = new THREE.Vector3();
const _xAxis = new THREE.Vector3(1, 0, 0);
const _zAxis = new THREE.Vector3(0, 0, 1);
/** A prop an effect has taken this far out of the way (PlacedRuntime.fxClear) no longer blocks it. */
const CLEARED = 0.5;
const _e = new THREE.Euler();
const _inv = new THREE.Matrix4();
const _m4 = new THREE.Matrix4();
const _partBox = new THREE.Box3();
/** The glow of a step's beacons (as of the rig's props: InteractionRig HIGHLIGHT). */
const BEACON_COLOR = new THREE.Color('#ffc978');
const _raycaster = new THREE.Raycaster();
/** Where the eye would rise: the spot itself and a little around it (the near plane is not a point). */
const PROBES: ReadonlyArray<readonly [number, number]> = [[0, 0], [0.3, 0], [-0.3, 0], [0, 0.3], [0, -0.3]];
/**
 * A paced pause after the work: the player who walks on this far (metres) after its first few seconds brings it to a
 * close over its last REVEAL_EASE seconds (the letterbox and the slow walk fade the way they end on their own); less
 * where the shut gate is nearer than that (walking up to it is walking on).
 */
const REVEAL_MIN = 3;
const REVEAL_EASE = 1.2;
const REVEAL_WALK_ON = 2.5;

/** A piece of washing on a line: where it hangs from and how it swings there. */
interface Hanger {
  placed: PlacedRuntime;
  on: string;
  /** Height of the line above the piece's origin. */
  top: number;
  /** Swing about the line (radians, + away from the line's right) and its rate. */
  angle: number;
  spin: number;
  phase: number;
  /** The point it hung from last frame and how fast that point was moving (world). */
  at: THREE.Vector3;
  vel: THREE.Vector3;
  fresh: boolean;
  parameter: number | null;
}

function localRotation(cfg: PlacedObjectConfig): THREE.Quaternion | undefined {
  const r = cfg.rot;
  if (!r) return undefined;
  _e.set((r[0] ?? 0) * DEG, (r[1] ?? 0) * DEG, (r[2] ?? 0) * DEG);
  return new THREE.Quaternion().setFromEuler(_e);
}

/** Where a placed prop stands on the road: arc-length / lateral range and height range (absolute). */
export interface PropExtent {
  s0: number;
  s1: number;
  x0: number;
  x1: number;
  bottom: number;
  top: number;
}

/**
 * Runtime of one story node (D00…D17), built entirely from its SceneConfig:
 * environment props, interaction rig or progress driver, memory effects,
 * narrative texts, trigger zones, the exit gate and the data event. Its
 * memory progress (0..1) is the single value every transformation reads.
 */
export class StoryNodeRuntime implements NodeContext {
  cfg: SceneConfig;
  readonly services: NodeServices;
  state: NodeState = 'idle';
  built = false;
  group: THREE.Group = new THREE.Group();
  progress = 0;
  driverProgress = 0;
  overrideProgress: number | null = null;
  rig: InteractionRig | null = null;
  driver: ProgressDriver | null = null;
  /** Walking part of a combined repeat + walk interaction. */
  walkDriver: WalkInteraction | null = null;
  private readonly placed: PlacedRuntime[] = [];
  private readonly byId = new Map<string, PlacedRuntime>();
  private readonly byTag = new Map<string, PlacedRuntime[]>();
  private effects: MemoryEffect[] = [];
  private ground: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null = null;
  private gate: MemoryGate | null = null;
  private obstacles: Obstacle[] = [];
  /** The prop each of `obstacles` belongs to. */
  private obstacleOwner: PlacedRuntime[] = [];
  /** Each of `obstacles` as built, its prop unmoved: where the moved one is set from (V24, `fxBody`). */
  private obstacleBase: Obstacle[] = [];
  /** Props whose idle walk carries their collider itself (IdleMotion). */
  private readonly walkers = new Set<PlacedRuntime>();
  /** How many props effects have taken out of the way this frame (their colliders no longer block). */
  private cleared = 0;
  /** Collider footprint of each placed prop (art dressing keeps clear of it). */
  private readonly colliderOf = new Map<PlacedRuntime, Obstacle>();
  private readonly obstacleView: Obstacle[] = [];
  private readonly footprints = new Map<THREE.Object3D, THREE.Box3 | null>();
  /** Ropes strung between two points (`to`), by placed id, and the things hanging on ropes. */
  private readonly lines = new Map<string, RopeLine>();
  private readonly hangers: Hanger[] = [];
  private ropeMat: THREE.MeshStandardMaterial | null = null;
  /** Lines of their own colour (overhead wires), by colour. */
  private readonly lineMats = new Map<string, THREE.MeshStandardMaterial>();
  /** The overhead wires merged, one mesh per colour (mergeWires). */
  private readonly wireMeshes: THREE.Mesh[] = [];
  private restoreValue = 1;
  private dataPlayed = false;
  /** Seconds into the pause after the interaction (state 'reveal') and its length. */
  private revealT = 0;
  private revealDur = 0;
  /** Where the player stood when the pause began (walking on ends a paced pause sooner). */
  private revealFromS = 0;
  /** Node clock when the work was done (the pause began, or the data if there was none): the sound after it. */
  private workDoneAt: number | null = null;
  /** The memory's pacing (core/Pace), resolved from its config (`refreshPace` after the console changes it). */
  private paceNow: Pace | null = null;
  private paceOf: SceneConfig | null = null;
  private time = 0;
  /** Node clock when the data began and when the memory completed (effects with `release` wind back from then). */
  private releasedAt: { data: number | null; complete: number | null } = { data: null, complete: null };
  private cullTimer = 0;
  private rigLinger = 0;
  private readonly topCache = new Map<THREE.Object3D, number>();
  private readonly extentCache = new Map<PlacedRuntime, PropExtent>();
  /** Props standing where a data chart appears step aside while it plays. */
  private roomTargets: PlacedRuntime[] = [];
  private roomRig: RigObject[] = [];
  private roomOn = false;
  private roomT = 0;
  /** Highest memory progress reached (effects with an `until` window do not replay on the way back). */
  private peakProgress = 0;
  /** The look cues already given this time through (V18). */
  private readonly cuesShown = new Set<number>();

  /** The furthest the memory has come (sounds and motions that stop for good there). */
  get peak(): number {
    return this.peakProgress;
  }
  private sinkTags: ReadonlySet<string> = new Set();
  private riseTags: ReadonlySet<string> = new Set();
  private incoming: EnvironmentBlendTransition | null = null;
  private outgoing: EnvironmentBlendTransition | null = null;
  /** Stylized meadow dressing of nodes with an art style. */
  private art: MeadowDressing | null = null;
  /** Idle motion of the props that keep moving between interactions (see IdleMotion). */
  private readonly idle = new IdleMotion();
  private buildGeneration = 0;

  constructor(cfg: SceneConfig, services: NodeServices) {
    this.cfg = cfg;
    this.services = services;
  }

  // ---- NodeContext ---------------------------------------------------------

  get id(): string { return this.cfg.id; }
  get start(): number { return this.cfg.pathRange[0]; }
  get end(): number { return this.cfg.pathRange[1]; }
  get path(): PlanetPath { return this.services.path; }
  get registry(): AssetRegistry { return this.services.registry; }
  get env(): Environment { return this.services.env; }
  get particles(): ParticleSystem { return this.services.particles; }
  get focusS(): number {
    const i = this.cfg.interaction;
    if (i?.type === 'repeat' && i.rig?.[0] && (i.anchor ?? 'world') === 'world') return this.start + i.rig[0].s;
    if (i?.startS !== undefined) return this.start + i.startS;
    if (i?.from !== undefined) return this.start + i.from;
    return (this.start + this.end) / 2;
  }

  intensity(): number {
    return this.services.intensity();
  }

  presence(): number {
    const s = this.services.playerS();
    if (s < this.start) return smoothstep(this.start - 10, this.start, s);
    return 1 - smoothstep(this.end, this.end + 10, s);
  }

  playerS(): number {
    return this.services.playerS();
  }

  land(s: number, x: number): number {
    return this.services.land(s, x);
  }

  /** How far a prop of the interaction has been turned (radians; null without it), for effects that follow it. */
  rigSpin(id: string): number | null {
    return this.rig?.get(id)?.spin ?? null;
  }

  /** How this memory is paced (its kinds and knobs, see core/Pace). */
  get pace(): Pace {
    if (!this.paceNow || this.paceOf !== this.cfg) {
      this.paceNow = resolvePace(this.cfg);
      this.paceOf = this.cfg;
    }
    return this.paceNow;
  }

  /** The console changed the pace: read it again (the interaction's rhythm follows at once). */
  refreshPace(): void {
    this.paceNow = null;
    if (this.rig) this.rig.pace = this.rigPace();
  }

  private rigPace(): InteractionRig['pace'] {
    const p = this.pace;
    if (!p.paced) return null;
    return { tempo: p.interactionTempo, hintsShort: p.hintsShort, hintsHide: p.hintsHide };
  }

  /** The data timing of the pace (null: the stages' own). */
  private dataPace(): DataPace | null {
    const p = this.pace;
    if (p.dataEnter === null || p.dataHold === null || p.dataExit === null) return null;
    return { enter: p.dataEnter, hold: p.dataHold, exit: p.dataExit, inPlace: p.dataInPlace };
  }

  /** How far walking on ends a paced pause: REVEAL_WALK_ON, or nearly as far as the shut gate lets the player go. */
  private walkOnDistance(): number {
    const room = this.gateS - this.services.world().player.radius - this.revealFromS;
    return clamp(room - 0.3, 0.3, REVEAL_WALK_ON);
  }

  /**
   * The sound of the memory after the work, 0..1 (1: as authored), by its pace: `drop` falls to a hush at once and
   * comes back after a breath (a memory that goes silent once complete stays silent); `fade` thins out as the work
   * ends and through the pause. `music`: the level for the music rather than the memory's own sound.
   */
  soundLevel(music = false): number {
    const after = this.pace.afterSound;
    if (!after) return 1;
    const t = this.workDoneAt === null ? -1 : this.time - this.workDoneAt;
    if (after === 'drop') {
      if (t < 0) return 1;
      const floor = music ? 0 : 0.08;
      const fall = lerp(1, floor, clamp(t / 0.3, 0, 1));
      if (this.cfg.musicComplete === null) return fall;
      return t < 2.6 ? fall : lerp(floor, 1, smoothstep(2.6, 5.6, t));
    }
    const work = this.state === 'interacting' ? smoothstep(0.35, 1, this.driverProgress) : t >= 0 ? 1 : 0;
    const settle = t >= 0 ? smoothstep(0, Math.max(3, this.revealDur || 6), t) : 0;
    // (and once the pause is over, with the data or the memory complete, it comes back to life over a few seconds)
    const on = this.releasedAt.data ?? this.releasedAt.complete;
    const back = on === null || !Number.isFinite(on) ? 0 : smoothstep(on + 1, on + 5, this.time);
    const k = (0.45 * work + 0.55 * settle) * (1 - back);
    return 1 - (music ? 0.35 : 0.5) * k;
  }

  ambience(key: string, profile: string, boost: number): void {
    this.services.ambience(key, profile, boost);
  }

  /** Arc length the player cannot pass while this memory's gate is closed. */
  private gateLimit(): number {
    return this.gate && this.blocking ? this.gate.at - this.gateClearance() : Infinity;
  }

  /** How far short of the shut gate the player is stopped (V21: further for what they push ahead of them). */
  private gateClearance(): number {
    return Math.max(0.8, this.cfg.gate?.clearance ?? 0.8);
  }

  /** Node-relative walk-driver end, kept in front of the gate so walking can always finish (V24: a little short of it). */
  private walkEnd(to: number): number {
    const gate = this.cfg.gate;
    return this.start + (gate ? Math.min(to, gate.s - this.gateClearance() - 0.05) : to);
  }

  objectsByTag(tag: string): readonly PlacedRuntime[] {
    return this.byTag.get(tag) ?? [];
  }

  objectById(id: string): PlacedRuntime | undefined {
    return this.byId.get(id);
  }

  groundMaterial(): THREE.MeshStandardMaterial | null {
    return this.ground?.material ?? null;
  }

  /** Height of an object's top in its own (unscaled) space. */
  private topOf(object: THREE.Object3D): number {
    let top = this.topCache.get(object);
    if (top === undefined) {
      _box.makeEmpty();
      object.updateMatrixWorld(true);
      _inv.copy(object.matrixWorld).invert();
      object.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || mesh.name.startsWith('collider:')) return;
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        if (!mesh.geometry.boundingBox) return;
        _partBox.copy(mesh.geometry.boundingBox).applyMatrix4(_m4.multiplyMatrices(_inv, mesh.matrixWorld));
        _box.union(_partBox);
      });
      top = _box.isEmpty() ? 0.3 : _box.max.y;
      this.topCache.set(object, top);
    }
    return top;
  }

  /** Footprint of a placed prop on the road (arc length / lateral offset) and the height of its top. */
  extentOf(p: PlacedRuntime): PropExtent {
    let ext = this.extentCache.get(p);
    if (ext) return ext;
    const object = p.object;
    _box.makeEmpty();
    object.updateMatrixWorld(true);
    _inv.copy(object.matrixWorld).invert();
    object.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || mesh.name.startsWith('collider:')) return;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      if (!mesh.geometry.boundingBox) return;
      _partBox.copy(mesh.geometry.boundingBox).applyMatrix4(_m4.multiplyMatrices(_inv, mesh.matrixWorld));
      _box.union(_partBox);
    });
    if (_box.isEmpty()) _box.set(_tmp.set(-0.3, 0, -0.3), _tmp2.set(0.3, 0.3, 0.3));
    const yaw = (p.cfg.yaw ?? 0) * DEG;
    const c = Math.cos(yaw);
    const sn = Math.sin(yaw);
    let s0 = Infinity; let s1 = -Infinity; let x0 = Infinity; let x1 = -Infinity;
    for (const lx of [_box.min.x * p.baseScale.x, _box.max.x * p.baseScale.x]) {
      for (const lz of [_box.min.z * p.baseScale.z, _box.max.z * p.baseScale.z]) {
        // Local +X is the road's right and local +Z faces back along the road (PlanetPath.quaternionAt), turned by the yaw.
        const dx = lx * c + lz * sn;
        const ds = lx * sn - lz * c;
        s0 = Math.min(s0, p.s + ds); s1 = Math.max(s1, p.s + ds);
        x0 = Math.min(x0, p.x + dx); x1 = Math.max(x1, p.x + dx);
      }
    }
    ext = { s0, s1, x0, x1, bottom: p.h + _box.min.y * p.baseScale.y, top: p.h + _box.max.y * p.baseScale.y };
    this.extentCache.set(p, ext);
    return ext;
  }

  /**
   * Whether lifting the eye from `from` to `to` metres above (s, x) would run into a prop: a gateway's roof or a crown of
   * leaves above the player (a high station canopy leaves room). Short upward rays against the props standing there.
   */
  overheadAt(s: number, x: number, from: number, to: number): boolean {
    const path = this.services.path;
    for (const p of this.placed) {
      if (!p.object.visible) continue;
      const e = this.extentOf(p);
      if (e.top < from) continue;
      if (s < e.s0 - 0.5 || s > e.s1 + 0.5 || x < e.x0 - 0.5 || x > e.x1 + 0.5) continue;
      for (const [ds, dx] of PROBES) {
        path.localToWorld(s + ds, x + dx, from, _tmp);
        _raycaster.set(_tmp, _tmp2.copy(_tmp).normalize());
        _raycaster.far = to - from;
        if (_raycaster.intersectObject(p.object, true).length > 0) return true;
      }
    }
    return false;
  }

  /** A data chart claims an area in front of the player: props standing in it shrink away until it is gone. */
  private makeRoom(area: DataFootprint | null): void {
    if (!area) {
      this.roomOn = false;
      return;
    }
    this.roomTargets = [];
    for (const p of this.placed) {
      // Walls, gates and door frames stay: a hole in a yard wall reads as a broken scene (the charts were moved
      // clear of them, see fitDataArea).
      if (this.isFixed(p)) continue;
      const e = this.extentOf(p);
      // Flat things (road markings, rugs) never get in the way of figures standing on them, nor does a ceiling
      // high above the charts.
      if (e.top < 0.25 || e.bottom > area.top) continue;
      if (e.s1 < area.s0 || e.s0 > area.s1 || e.x1 < area.x0 || e.x0 > area.x1) continue;
      p.object.matrixAutoUpdate = true;
      this.roomTargets.push(p);
    }
    // Washing goes with the line it hangs on: left in the air as the line folds away, it would gather at the post.
    for (const hanger of this.hangers) {
      const line = this.byId.get(hanger.on);
      if (!line || !this.roomTargets.includes(line) || this.roomTargets.includes(hanger.placed)) continue;
      hanger.placed.object.matrixAutoUpdate = true;
      this.roomTargets.push(hanger.placed);
    }
    // Interaction props left standing on the road (a signpost, a freshman who walked off) make way too; and so does a
    // person still on the way to where the chart stands (V15.3: the third freshman walked down the road into it).
    this.roomRig = [];
    if (this.rig && this.rig.anchor === 'world') {
      const inside = (l: { s: number; x: number }) => l.s > area.s0 - 0.3 && l.s < area.s1 + 0.3 && l.x > area.x0 - 0.3 && l.x < area.x1 + 0.3;
      for (const obj of this.rig.objects.values()) {
        if (!obj.shown) continue;
        const hint = this.start + obj.cfg.s;
        const to = this.rig.destinationOf(obj, _tmp);
        if ((to && inside(this.services.path.worldToLocal(to, hint))) || inside(this.services.path.worldToLocal(obj.object.getWorldPosition(_tmp), hint))) this.roomRig.push(obj);
      }
    }
    this.roomOn = this.roomTargets.length + this.roomRig.length > 0;
  }

  /** A structure that stays put for data charts (walls, gates, door frames): the placement's or the asset's `fixed`. */
  private isFixed(p: PlacedRuntime): boolean {
    return p.cfg.fixed ?? this.services.registry.def(p.cfg.asset)?.fixed ?? false;
  }

  /** A prop's footprint where its memory effects have moved and stretched it right now (a yard wall that receded). */
  private liveExtentOf(p: PlacedRuntime): PropExtent {
    const e = this.extentOf(p);
    const yaw = (p.cfg.yaw ?? 0) * DEG;
    const c = Math.abs(Math.cos(yaw));
    const sn = Math.abs(Math.sin(yaw));
    // The local stretch mapped onto the road axes (local +X is the road's right at yaw 0).
    const kx = p.fxScale.x * c + p.fxScale.z * sn;
    const ks = p.fxScale.z * c + p.fxScale.x * sn;
    return {
      s0: p.s + (e.s0 - p.s) * ks + p.fxShift.s,
      s1: p.s + (e.s1 - p.s) * ks + p.fxShift.s,
      x0: p.x + (e.x0 - p.x) * kx + p.fxShift.x,
      x1: p.x + (e.x1 - p.x) * kx + p.fxShift.x,
      bottom: e.bottom + p.fxShift.h,
      top: p.h + (e.top - p.h) * p.fxScale.y + p.fxShift.h,
    };
  }

  /**
   * How far along the road the charts move so their area stands clear of this node's fixed structures: the nearest
   * clear spot, either way, but never behind the player (0 when it is clear already or nothing fits within 20 m).
   * V21: with `anchor.inside`, never past the gate that still holds the player: beyond it the chart stood outside the
   * memory (D00's crowd out in the lane behind the yard's back gate, seen only through it). With no room left between
   * the player and the gate, it stands as near the gate as it fits, round the player rather than outside.
   */
  private fitDataArea(area: DataFootprint): number {
    const walls: PropExtent[] = [];
    for (const p of this.placed) {
      if (!p.object.visible || !p.fxVisible || !this.isFixed(p)) continue;
      const e = this.liveExtentOf(p);
      if (e.top >= 0.25 && e.bottom < area.top) walls.push(e);
    }
    const clear = (d: number): boolean => walls.every((e) => e.s1 < area.s0 + d || e.s0 > area.s1 + d || e.x1 < area.x0 || e.x0 > area.x1);
    const bound = this.cfg.dataEvent?.anchor?.inside && this.gate && this.blocking ? this.gate.at - 0.3 : Infinity;
    const inside = (d: number): boolean => area.s1 + d <= bound;
    if (inside(0) && clear(0)) return 0;
    const front = this.services.playerS() + 0.4;
    for (let k = 1; k <= 40; k++) {
      for (const d of [k * 0.5, -k * 0.5]) {
        if (area.s0 + d >= front && inside(d) && clear(d)) return d;
      }
    }
    if (!Number.isFinite(bound)) return 0;
    for (let d = Math.floor((bound - area.s1) * 2) / 2; d >= -20; d -= 0.5) if (clear(d)) return d;
    return bound - area.s1;
  }

  resolvePoints(ref: string, out: THREE.Vector3[]): void {
    const [kind, name] = ref.includes(':') ? (ref.split(':', 2) as [string, string]) : ['tag', ref];
    if (kind === 'rig') {
      const obj = this.rig?.get(name);
      if (obj && obj.object.visible && this.rig) {
        const p = obj.object.getWorldPosition(new THREE.Vector3());
        out.push(p.addScaledVector(this.rig.up, this.topOf(obj.object) * obj.baseScale.y));
      }
    } else if (kind === 'fx') {
      for (const fx of this.effects) fx.collectPositions?.(name, out);
    } else {
      // `tag@x,y,z`: that point in each tagged prop's own frame (a chimney's flue), else the top of the prop
      const at = name.indexOf('@');
      const local = at >= 0 ? name.slice(at + 1).split(',').map(Number) : null;
      for (const p of this.objectsByTag(at >= 0 ? name.slice(0, at) : name)) {
        if (!p.object.visible) continue;
        if (local) out.push(p.object.localToWorld(new THREE.Vector3(local[0] ?? 0, local[1] ?? 0, local[2] ?? 0)));
        else out.push(p.object.position.clone().addScaledVector(_tmp.copy(p.object.position).normalize(), this.topOf(p.object) * p.baseScale.y * p.fxScale.y));
      }
    }
  }

  // ---- build ---------------------------------------------------------------

  private preparing: Promise<void> | null = null;
  /** Every model file this node draws is loaded (see prepare). */
  prepared = false;

  /** Asset ids this node may draw: props, interaction rig, effect copies and replacements, data units, morphs. */
  assetIds(): Set<string> {
    const ids = new Set<string>();
    for (const o of this.cfg.environment.objects) ids.add(o.asset);
    for (const r of this.cfg.interaction?.rig ?? []) ids.add(r.asset);
    for (const fx of this.cfg.memoryEffects ?? []) {
      const e = fx as unknown as Record<string, unknown>;
      for (const k of ['asset', 'with']) if (typeof e[k] === 'string') ids.add(e[k] as string);
    }
    for (const stage of this.cfg.dataEvent?.stages ?? []) {
      const st = stage as unknown as Record<string, unknown>;
      for (const k of ['asset', 'assetOn']) if (typeof st[k] === 'string') ids.add(st[k] as string);
      if (stage.stack) ids.add(stage.stack.asset);
    }
    const morph = this.cfg.transitionToNext?.morph;
    if (morph?.from) ids.add(morph.from);
    if (morph?.to) ids.add(morph.to);
    for (const id of morph?.eat?.assets ?? []) ids.add(id);
    // The meadow's fallen logs and stumps are instanced from these assets' models.
    if (this.cfg.art?.logModel) ids.add(this.cfg.art.logModel);
    if (this.cfg.art?.stumpModel) ids.add(this.cfg.art.stumpModel);
    // (what stands across the way at the gate, V18)
    GateBarrier.assets(this.cfg.gate?.barrier, ids);
    return ids;
  }

  /** Model kits the node's art dressing draws from. */
  private artKits(): string[] {
    return this.cfg.art && (this.cfg.art.style ?? 'meadow') === 'meadow' ? artKitUrls(this.cfg.art) : [];
  }

  /** Start loading this node's model files ahead of building it (idempotent). */
  prepare(): Promise<void> {
    this.preparing ??= this.services.registry.preloadAll(this.assetIds(), this.artKits()).then(() => {
      this.prepared = true;
    });
    return this.preparing;
  }

  build(): void {
    if (this.built) return;
    this.built = true;
    this.buildGeneration++;
    const { scene, registry, path, texts, triggers } = this.services;
    const world = this.services.world();
    this.group = new THREE.Group();
    this.group.name = `node:${this.id}`;
    scene.add(this.group);

    const effectTags = new Set<string>();
    for (const fx of this.cfg.memoryEffects ?? []) {
      const target = fx.targets ?? fx.target;
      if (target && target !== 'env' && target !== 'ground') effectTags.add(target.replace(/^tag:/, ''));
    }
    const { incoming, outgoing } = this.services.transitions(this.id);
    this.incoming = incoming;
    this.outgoing = outgoing;
    this.sinkTags = new Set(outgoing?.sinkTags ?? []);
    this.riseTags = new Set(incoming?.riseTags ?? []);
    for (const tag of this.sinkTags) effectTags.add(tag);
    for (const tag of this.riseTags) effectTags.add(tag);
    // What the interaction's steps light up (a building down the road) glows on its own, as an effect's targets do.
    const beaconIds = new Set<string>();
    const steps = [...(this.cfg.interaction?.steps ?? []), ...(this.cfg.interaction?.finale ?? [])];
    for (const ref of steps.flatMap((step) => step.beacons ?? [])) {
      for (let c = 0; c < Math.max(1, this.cfg.interaction?.cycles ?? 1); c++) {
        const id = ref.replace(/\{cycle\}/g, String(c));
        if (id.startsWith('tag:')) effectTags.add(id.slice(4));
        else beaconIds.add(id);
        if (!ref.includes('{cycle}')) break;
      }
    }

    for (const objCfg of this.cfg.environment.objects) {
      // (the era silhouettes on the hills are the planet's own from V13: world/Development raises and keeps them)
      if (objCfg.hidden || (objCfg.ground === 'land' && objCfg.tags?.includes('far'))) continue;
      this.addPlaced(objCfg, effectTags, beaconIds);
    }
    this.linkRiders();
    this.mergeWires(effectTags);

    this.buildGround();
    this.buildArt();
    for (const p of this.placed) {
      const motion = this.motionOf(p.cfg);
      if (motion) this.idle.add(p, motion, this.colliderOf.get(p) ?? null, this.services.registry.jointed(p.cfg.asset));
      if (motion?.type === 'walk') this.walkers.add(p);
    }

    const interaction = this.cfg.interaction;
    if (interaction?.type === 'repeat') {
      this.rig = new InteractionRig(interaction, {
        nodeId: this.id,
        nodeStart: this.start,
        group: this.group,
        handScene: this.services.handScene,
        path,
        registry,
        camera: this.services.camera,
        anchorPose: (kind, offset, out) => this.services.anchorPose(kind, offset, out),
        playerS: () => this.services.playerS(),
        walkLimit: () => this.gateLimit(),
        sound: (name, at) => this.services.sound(name, at, this.id),
        burst: (world, kind, count) => this.services.burst(world, kind, count),
        textEvent: (name) => this.services.texts.triggerEvent(this.id, name),
        onStep: (cycle, step) => this.services.bus.emit('interaction:step', { nodeId: this.id, cycle, step }),
        onCycle: (cycle, cycles) => this.services.bus.emit('interaction:cycle', { nodeId: this.id, cycle, cycles }),
        beacon: (ref, level) => this.beaconGlow(ref, level),
      });
      this.rig.pace = this.rigPace();
      if (interaction.walk) this.walkDriver = new WalkInteraction(this.start + interaction.walk.from, this.walkEnd(interaction.walk.to));
    } else if (interaction?.type === 'walk') {
      const bump = interaction.bump;
      this.driver = new WalkInteraction(this.start + (interaction.from ?? 0), this.walkEnd(interaction.to ?? this.end - this.start),
        bump ? { at: this.start + bump.s, to: bump.to, time: bump.time ?? 3, reach: bump.reach ?? 0.6 } : null);
    } else if (interaction?.type === 'auto') {
      this.driver = new AutoInteraction(interaction.duration ?? 20);
    }

    this.effects = (this.cfg.memoryEffects ?? [])
      .map((fx, i) => createEffect(fx, this, i))
      .filter((fx): fx is MemoryEffect => fx !== null);

    for (const text of this.cfg.narrative) texts.add(text, this.start, this.id);

    triggers.add({ id: `${this.id}:zone`, owner: this.id, s0: this.start, s1: this.end, onEnter: () => this.enter() });
    const dataEvent = this.cfg.dataEvent;
    if (dataEvent?.trigger === 'enter') {
      const at = this.start + (dataEvent.at ?? 0);
      triggers.add({ id: `${this.id}:data`, owner: this.id, s0: at, s1: this.end, once: true, onEnter: () => this.playEnterData() });
    }

    if (this.cfg.gate) {
      const width = (this.cfg.roadWidth ?? world.road.width) + world.road.walkMargin * 2 + 0.8;
      this.gate = new MemoryGate(path, this.start + this.cfg.gate.s, width, this.cfg.gate.barrier, this.services.registry, this.services.particles);
      this.group.add(this.gate.group);
    }

    this.applyEffects(0, 0);
  }

  /**
   * A model bends down onto the planet the farther its vertices lie from its origin (toon light), but the signs and
   * boards drawn on top of it do not: lower each of them by the model's drop where it sits (the library's name over
   * a portico 6.5 m out from the building's origin drops a quarter of a metre with the stone around it).
   */
  private lowerOverlay(object: THREE.Object3D): void {
    const overlay = object.children.find((c) => c.name === 'overlay');
    if (!overlay) return;
    const r = this.services.path.radius;
    for (const part of overlay.children) {
      const dx = part.position.x * object.scale.x;
      const dz = part.position.z * object.scale.z;
      part.position.y -= (dx * dx + dz * dz) / (2 * r) / object.scale.y;
    }
  }

  /**
   * A beacon of the interaction among the scene's objects (see InteractionStepConfig.beacons): its materials (its
   * own, see build) take the warm glow of the props to work with, `level` 0..1; at 0 they are as they were.
   */
  private beaconGlow(ref: string, level: number): void {
    const targets = ref.startsWith('tag:') ? this.objectsByTag(ref.slice(4)) : [this.byId.get(ref)];
    for (const p of targets) {
      p?.object.traverse((o) => {
        const mat = (o as THREE.Mesh).isMesh ? ((o as THREE.Mesh).material as THREE.MeshStandardMaterial) : null;
        if (!mat || Array.isArray(mat) || !mat.emissive) return;
        let base = mat.userData.beaconBase as { color: THREE.Color; intensity: number } | undefined;
        if (!base) {
          if (level <= 0) return;
          base = { color: mat.emissive.clone(), intensity: mat.emissiveIntensity };
          mat.userData.beaconBase = base;
        }
        if (level > 0) {
          // (a whole building lights up a little more than a prop in the hands, to be seen down the road)
          mat.emissive.copy(base.color).lerp(BEACON_COLOR, clamp(level * 1.7, 0, 1));
          mat.emissiveIntensity = base.intensity + level * 1.15;
        } else {
          mat.emissive.copy(base.color);
          mat.emissiveIntensity = base.intensity;
          delete mat.userData.beaconBase;
        }
      });
    }
  }

  private motionOf(cfg: PlacedObjectConfig): PlacedObjectConfig['motion'] {
    return cfg.motion ?? this.services.registry.def(cfg.asset)?.motion;
  }

  private addPlaced(objCfg: PlacedObjectConfig, effectTags: ReadonlySet<string>, beaconIds: ReadonlySet<string>): void {
    const { registry, path } = this.services;
    const tags = new Set(objCfg.tags ?? []);
    // Washing on a line moves with the rope it hangs on; props with an idle motion move every frame.
    // (a prop riding on another, V28, moves whenever that one does)
    const animated = [...tags].some((t) => effectTags.has(t)) || beaconIds.has(objCfg.id) || Boolean(objCfg.hang) || Boolean(objCfg.rideOn)
      || Boolean(this.motionOf(objCfg));
    // Distant silhouettes on the hills are scenery seen across the land: they throw no shadow into the scene.
    const far = objCfg.ground === 'land';
    // (on a stretch of road lifted off the ground, `land` and `planet` stand on the planet below it)
    const below = far || objCfg.ground === 'planet' ? path.liftAt(this.start + objCfg.s) : 0;
    const object = registry.create(objCfg.asset, { color: objCfg.color, label: objCfg.label, uniqueMaterials: animated, merge: true, castShadow: far || objCfg.castShadow === false ? false : undefined, bend: objCfg.bend });
    const s = this.start + objCfg.s;
    // Distant silhouettes on the hills stand on the land there (sunk a little so no edge floats on a slope).
    const h = (objCfg.h ?? 0) - below + (far ? Math.max(0, this.services.land(s, objCfg.x) - 0.35) : 0);
    path.localToWorld(s, objCfg.x, h, object.position);
    path.quaternionAt(s, objCfg.x, objCfg.yaw ?? 0, object.quaternion);
    const rot = localRotation(objCfg);
    if (rot) object.quaternion.multiply(rot);
    const sc = objCfg.scale;
    const baseScale = Array.isArray(sc) ? new THREE.Vector3(sc[0] ?? 1, sc[1] ?? 1, sc[2] ?? 1) : new THREE.Vector3().setScalar(sc ?? 1);
    object.scale.copy(baseScale);
    // A long model laid along the curving road (a railway car by the platform), now and when its model arrives; its
    // signs are laid with it (instead of lowered with a facade bent onto the planet).
    let line: RoadLine | null = null;
    if (!objCfg.alongRoad && objCfg.bend !== false) this.lowerOverlay(object);
    else {
      const roadLine = new RoadLine(path, s, objCfg.x, typeof objCfg.alongRoad === 'number' ? objCfg.alongRoad : undefined);
      const place = { s, x: objCfg.x, h, quaternion: object.quaternion.clone(), scale: object.scale.clone() };
      bendAlongRoad(object, object, place, path, roadLine);
      object.userData.onModel = (model: THREE.Object3D) => bendAlongRoad(object, model, place, path, roadLine);
      line = roadLine;
    }
    if (objCfg.to) this.stringLine(object, objCfg);
    object.userData.placedId = objCfg.id;
    object.userData.nodeId = this.id;
    // (a person: FigureMotion poses the arms and gives the act when it finds the body)
    if (objCfg.pose) object.userData.figurePose = objCfg.pose;
    this.group.add(object);
    // (a person's joints move every frame: FigureMotion)
    if (!animated && !registry.jointed(objCfg.asset)) {
      object.updateMatrix();
      object.matrixAutoUpdate = false;
      object.traverse((o) => {
        if (o === object) return;
        o.updateMatrix();
        o.matrixAutoUpdate = false;
      });
    }
    const placed: PlacedRuntime = {
      cfg: objCfg,
      object,
      s,
      x: objCfg.x,
      h,
      baseScale,
      basePosition: object.position.clone(),
      baseQuaternion: object.quaternion.clone(),
      localRotation: rot,
      tags,
      fxScale: new THREE.Vector3(1, 1, 1),
      fxShift: { s: 0, x: 0, h: 0 },
      fxYaw: 0,
      fxVisible: true,
      fxBody: { s: 0, x: 0, kx: 1, kz: 1 },
    };
    this.placed.push(placed);
    if (objCfg.hang) {
      this.hangers.push({
        placed, on: objCfg.hang, top: registry.def(objCfg.asset)?.hangTop ?? 0,
        angle: 0, spin: 0, phase: objCfg.s * 2.3 + objCfg.x, at: new THREE.Vector3(), vel: new THREE.Vector3(), fresh: true, parameter: null,
      });
    }
    this.byId.set(objCfg.id, placed);
    for (const tag of tags) {
      let list = this.byTag.get(tag);
      if (!list) { list = []; this.byTag.set(tag, list); }
      list.push(placed);
    }
    if (objCfg.collide === false) return;
    const colliders = objCfg.colliders ?? (objCfg.collider ? [objCfg.collider] : registry.colliders(objCfg.asset));
    if (!colliders.length) return;
    // Lengths along the road: metres on the prop's own line for a prop laid along the road, else arc length.
    const along = (ds: number): number => (line ? line.sAt(ds) : s + ds);
    const yaw = (objCfg.yaw ?? 0) * DEG;
    const sx = baseScale.x;
    const sz = baseScale.z;
    const shapes: Obstacle[] = [];
    for (const collider of colliders) {
      const off = collider.offset ?? [0, 0, 0];
      if (collider.type === 'sphere') {
        const r = (collider.radius ?? 0.3) * Math.max(sx, sz);
        const dx = (off[0] ?? 0) * sx * Math.cos(yaw) + (off[2] ?? 0) * sz * Math.sin(yaw);
        const ds = (off[0] ?? 0) * sx * Math.sin(yaw) - (off[2] ?? 0) * sz * Math.cos(yaw);
        shapes.push({ kind: 'circle', s: along(ds), x: objCfg.x + dx, r });
      } else {
        const w = (collider.size?.[0] ?? 1) * sx;
        const d = (collider.size?.[2] ?? 1) * sz;
        let s0 = Infinity; let s1 = -Infinity; let x0 = Infinity; let x1 = -Infinity;
        for (const [px, pz] of [[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]] as const) {
          const lx = px + (off[0] ?? 0) * sx;
          const lz = pz + (off[2] ?? 0) * sz;
          const dx = lx * Math.cos(yaw) + lz * Math.sin(yaw);
          const ds = lx * Math.sin(yaw) - lz * Math.cos(yaw);
          s0 = Math.min(s0, along(ds)); s1 = Math.max(s1, along(ds));
          x0 = Math.min(x0, objCfg.x + dx); x1 = Math.max(x1, objCfg.x + dx);
        }
        shapes.push({ kind: 'box', s0, s1, x0, x1 });
      }
    }
    this.obstacles.push(...shapes);
    for (const o of shapes) this.obstacleBase.push({ ...o });
    for (let i = 0; i < shapes.length; i++) this.obstacleOwner.push(placed);
    // One shape is the prop's collider (it moves with an idle motion, it keeps the grass off); several (a gate's
    // pylons) stand still, and the grass keeps off the ground they span.
    if (shapes.length === 1) this.colliderOf.set(placed, shapes[0]!);
    else {
      const box = { kind: 'box' as const, s0: Infinity, s1: -Infinity, x0: Infinity, x1: -Infinity };
      for (const o of shapes) {
        box.s0 = Math.min(box.s0, o.kind === 'circle' ? o.s - o.r : o.s0); box.s1 = Math.max(box.s1, o.kind === 'circle' ? o.s + o.r : o.s1);
        box.x0 = Math.min(box.x0, o.kind === 'circle' ? o.x - o.r : o.x0); box.x1 = Math.max(box.x1, o.kind === 'circle' ? o.x + o.r : o.x1);
      }
      this.colliderOf.set(placed, box);
    }
  }

  /**
   * A rope from this prop's place to `to` (node-relative s, x, h), sagging by `sag`. The prop turns to face along
   * the rope, so effects that grow a prop along the road (`appear` with axis `s`) let the rope run out from its start.
   */
  private stringLine(object: THREE.Object3D, objCfg: PlacedObjectConfig): void {
    const [s1, x1, h1] = objCfg.to!;
    const end = this.services.path.localToWorld(this.start + (s1 ?? 0), x1 ?? 0, h1 ?? 0, new THREE.Vector3());
    _tmp.copy(object.position).add(end).normalize();
    _m4.lookAt(object.position, end, _tmp);
    object.quaternion.setFromRotationMatrix(_m4);
    object.scale.setScalar(1);
    // (a clothesline in the rope's cream; overhead wires (V19) in their own colour and thickness)
    let mat: THREE.MeshStandardMaterial;
    if (objCfg.lineColor) {
      mat = this.lineMats.get(objCfg.lineColor) ?? ropeMaterial(objCfg.lineColor);
      this.lineMats.set(objCfg.lineColor, mat);
    } else {
      mat = this.ropeMat ??= ropeMaterial();
    }
    const rope = new RopeLine(mat, objCfg.lineWidth ?? 0.013);
    object.add(rope.mesh);
    rope.set(_tmp.set(0, 0, 0), _tmp2.set(0, 0, -object.position.distanceTo(end)), _tmp3.set(0, 1, 0), objCfg.sag ?? 0.05);
    this.lines.set(objCfg.id, rope);
  }

  /**
   * V19: the overhead wires of a street (lines in their own colour that nothing hangs on and no effect moves) drawn
   * as one mesh per colour — its poles string dozens of them. Wires of a street that sinks as the player leaves (or
   * rises as they come) are kept apart by those tags, and hidden while it is down (applyTransitions).
   */
  private mergeWires(effectTags: ReadonlySet<string>): void {
    const hungOn = new Set(this.hangers.map((h) => h.on));
    const groups = new Map<string, { mat: THREE.Material; geos: THREE.BufferGeometry[]; tags: string[] }>();
    for (const p of this.placed) {
      const cfg = p.cfg;
      const rope = cfg.to && cfg.lineColor ? this.lines.get(cfg.id) : undefined;
      if (!rope || hungOn.has(cfg.id)) continue;
      const moving = [...p.tags].filter((t) => effectTags.has(t)).sort();
      if (moving.some((t) => !this.sinkTags.has(t) && !this.riseTags.has(t))) continue;
      const mat = rope.mesh.material as THREE.Material;
      const key = `${mat.uuid}|${moving.join(',')}`;
      let group = groups.get(key);
      if (!group) groups.set(key, (group = { mat, geos: [], tags: moving }));
      p.object.updateMatrix();
      group.geos.push(rope.mesh.geometry.clone().applyMatrix4(p.object.matrix));
      p.object.remove(rope.mesh);
      rope.mesh.geometry.dispose();
      this.lines.delete(cfg.id);
    }
    for (const { mat, geos, tags } of groups.values()) {
      const merged = mergeGeometries(geos);
      for (const g of geos) g.dispose();
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, mat);
      mesh.name = 'wires';
      mesh.castShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.userData.tags = tags;
      this.group.add(mesh);
      this.wireMeshes.push(mesh);
    }
  }

  /** Rig objects that keep their place on a prop (`follow`) go where the prop's effects have moved it this frame. */
  private followProps(): void {
    if (!this.rig) return;
    for (const obj of this.rig.objects.values()) {
      const id = obj.cfg.follow;
      const placed = id ? this.byId.get(id) : undefined;
      if (!placed) continue;
      const o = placed.object;
      _m4.compose(placed.basePosition, placed.baseQuaternion, placed.baseScale).invert();
      _inv.compose(o.position, o.quaternion, o.scale).multiply(_m4);
      obj.object.position.copy(obj.homePos).applyMatrix4(_inv);
    }
  }

  /**
   * Washing hangs from the point of its line above it and swings there like a pendulum: out with the wind (blowing
   * across the line from its right, looking from its first end), and when the line under it moves (it slips, it is
   * pulled tight).
   */
  private hangAll(dt: number): void {
    const wind = Math.max(WIND.rope, WIND.prelude);
    const time = this.time;
    for (const hanger of this.hangers) {
      const line = this.lines.get(hanger.on);
      const rope = line ?? this.rig?.tetherOf(hanger.on) ?? null;
      const space = rope?.mesh.parent;
      if (!rope || !space) continue;
      const object = hanger.placed.object;
      space.updateMatrixWorld();
      if (hanger.parameter === null) {
        if (rope.direction(_axis).lengthSq() < 0.5) continue;
        const support = line ? this.byId.get(hanger.on) : null;
        _tmp.copy(hanger.placed.basePosition);
        if (support) _tmp.applyMatrix4(_m4.compose(support.basePosition, support.baseQuaternion, support.baseScale).invert());
        else space.worldToLocal(_tmp);
        hanger.parameter = rope.paramOf(_tmp);
      }
      space.localToWorld(rope.pointAt(hanger.parameter, _tmp2));
      _tmp3.copy(rope.down).transformDirection(space.matrixWorld);
      rope.direction(_axis).transformDirection(space.matrixWorld);
      if (dt > 0) {
        const length = Math.max(0.25, hanger.top * 0.3);
        _swingDir.crossVectors(_axis, _tmp3).normalize();
        let push = 0;
        if (!hanger.fresh) {
          // the line moving under it: the pendulum lags behind the point it hangs from
          _tmp.copy(_tmp2).sub(hanger.at).divideScalar(dt);
          const accel = clamp(_tmp.clone().sub(hanger.vel).dot(_swingDir) / dt, -30, 30);
          hanger.vel.copy(_tmp);
          push = -accel / length;
        }
        const ph = hanger.phase;
        const target = wind * (0.2 + 0.07 * Math.sin(time * 2.1 + ph)) + (0.012 + 0.035 * wind) * Math.sin(time * 1.37 + ph * 2);
        const k = 9.81 / length;
        hanger.spin += (k * (target - hanger.angle) - 2.4 * hanger.spin + push) * dt;
        hanger.angle = clamp(hanger.angle + hanger.spin * dt, -0.9, 0.9);
      }
      hanger.at.copy(_tmp2);
      hanger.fresh = false;
      _q.setFromAxisAngle(_axis, hanger.angle);
      object.position.copy(_tmp2).addScaledVector(_tmp3.applyQuaternion(_q), hanger.top);
      object.quaternion.premultiply(_q);
    }
  }

  private buildGround(): void {
    if (!this.cfg.groundColor) return;
    const { path, spiral } = this.services;
    const W = this.cfg.groundWidth ?? 20;
    // An art node's painted ground reaches as far as its meadow.
    const ext = this.cfg.art?.extend ?? [];
    let a = this.start - Math.max(6, ext[0] ?? 0);
    let b = this.end + Math.max(6, ext[1] ?? 0);
    // Where a branch road leaves the spiral or comes back to it, it turns tighter than the ground is wide: the ground
    // of a memory beside the junction stays on the main road going straight on there, and a branch road's own ground
    // begins and ends clear of its bends (V15.2: folded over itself, it doubled in patches).
    const branch = path.detours.find((d) => this.start >= d.s0 && this.end <= d.s1);
    if (branch) {
      a = Math.max(a, branch.s0 + 4);
      b = Math.min(b, branch.s1 - 4);
    }
    // (the ground of the memory lies on the planet, under a lifted road too)
    const place = (s: number, x: number, out: THREE.Vector3): THREE.Vector3 => {
      const d = branch ? null : path.detours.find((r) => s > r.s0 && s < r.s1);
      if (!d) return path.localToWorld(s, x, 0.02 - path.liftAt(s), out);
      const sigma = s - d.s0 < d.s1 - s ? d.sigma0 + (s - d.s0) : d.sigma1 - (d.s1 - s);
      return spiral.localToWorld(sigma, x, 0.02, out);
    };
    const steps = Math.max(2, Math.ceil((b - a) / 1.5));
    // Columns no wider than ~1.8 m, so the flat strip never dips below the curved planet surface.
    const cols = Math.max(12, Math.ceil((2 * W) / 1.8));
    const positions: number[] = [];
    const colors: number[] = [];
    const normals: number[] = [];
    const bare: number[] = [];
    const index: number[] = [];
    const bareAreas = this.cfg.art?.bare ?? [];
    for (let i = 0; i <= steps; i++) {
      const s = a + ((b - a) * i) / steps;
      const along = clamp((s - a) / 8, 0, 1) * clamp((b - s) / 8, 0, 1);
      for (let j = 0; j <= cols; j++) {
        const x = -W + (2 * W * j) / cols;
        place(s, x, _tmp);
        positions.push(_tmp.x, _tmp.y, _tmp.z);
        _tmp.normalize();
        normals.push(_tmp.x, _tmp.y, _tmp.z);
        const lateral = 1 - clamp((Math.abs(x) - W * 0.55) / (W * 0.45), 0, 1);
        colors.push(1, 1, 1, lateral * lateral * (3 - 2 * lateral) * along);
        // Packed earth fades in over half a metre at the edge of its area.
        let earth = 0;
        for (const r of bareAreas) {
          const ls = s - this.start;
          const inX = (v: number) => Math.min(v - r.x0, r.x1 - v);
          const edge = Math.min(ls - r.s0, r.s1 - ls, Math.max(inX(x), r.mirror ? inX(-x) : -1));
          earth = Math.max(earth, clamp(edge / 0.5 + 0.5, 0, 1));
        }
        bare.push(earth);
      }
    }
    for (let i = 0; i < steps; i++) {
      for (let j = 0; j < cols; j++) {
        const k = i * (cols + 1) + j;
        index.push(k, k + 1, k + cols + 1, k + 1, k + cols + 2, k + cols + 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
    geo.setAttribute('aBare', new THREE.Float32BufferAttribute(bare, 1));
    geo.setIndex(index);
    geo.computeBoundingSphere();
    const params: THREE.MeshStandardMaterialParameters = {
      color: new THREE.Color(this.cfg.art && (this.cfg.art.style ?? 'meadow') === 'meadow' ? '#ffffff' : this.cfg.groundColor),
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      roughness: 1,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    };
    // Meadow nodes paint the ground in broad strokes of green; the others keep their own colour in toon light.
    const meadow = this.cfg.art && (this.cfg.art.style ?? 'meadow') === 'meadow';
    if (this.cfg.art && !meadow) params.color = new THREE.Color(this.cfg.groundColor);
    const mat = meadow ? new GroundMaterial(params, this.cfg.art!.ground, this.cfg.art!.bareColor) : new ToonMaterial(params);
    mat.userData.unique = true;
    this.ground = new THREE.Mesh(geo, mat);
    this.ground.receiveShadow = true;
    this.ground.renderOrder = -1;
    this.ground.name = `ground:${this.id}`;
    this.group.add(this.ground);
  }

  /** Meadow dressing of an art node, kept clear of the road, the props and their fields. */
  private buildArt(loadedAnyway = false): void {
    const art = this.cfg.art;
    if (!art || (art.style ?? 'meadow') !== 'meadow') return;
    const kits = this.artKits();
    if (!loadedAnyway && !kits.every((url) => models.loaded(url))) {
      // Dressed as soon as the vegetation kits arrive (normally they are already in: nodes prepare ahead); a kit that
      // fails to load leaves its models out.
      const generation = this.buildGeneration;
      void Promise.all(kits.map((url) => models.load(url))).then(() => {
        if (this.built && this.buildGeneration === generation && !this.art) this.buildArt(true);
      });
      return;
    }
    const blockers: DressingBlocker[] = this.placed.map((p) => {
      const e = this.extentOf(p);
      const crop = [...p.tags].some((t) => t.startsWith('crop:'));
      const c = this.colliderOf.get(p);
      const foot = !c ? null : c.kind === 'circle' ? { s0: c.s - c.r, s1: c.s + c.r, x0: c.x - c.r, x1: c.x + c.r } : { s0: c.s0, s1: c.s1, x0: c.x0, x1: c.x1 };
      return { s0: e.s0, s1: e.s1, x0: e.x0, x1: e.x1, top: e.top, foot, tags: p.tags, s: p.s, x: p.x, h: p.h, yaw: p.cfg.yaw ?? 0, box: crop ? this.localBox(p) : new THREE.Box3() };
    });
    this.art = new MeadowDressing(art, {
      path: this.services.path,
      start: this.start,
      end: this.end,
      roadHalf: (s) => this.services.roadWidth(s) / 2,
      blockers,
      assetParts: (id) => this.services.registry.instancedParts(id),
    });
    this.group.add(this.art.group);
    this.art.update(this.services.camera.getWorldPosition(_camWorld));
  }

  /** Bounds of a placed prop in its own frame, scaled like the prop. */
  private localBox(p: PlacedRuntime): THREE.Box3 {
    const box = new THREE.Box3();
    const object = p.object;
    object.updateMatrixWorld(true);
    _inv.copy(object.matrixWorld).invert();
    object.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || mesh.name.startsWith('collider:')) return;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      if (!mesh.geometry.boundingBox) return;
      _partBox.copy(mesh.geometry.boundingBox).applyMatrix4(_m4.multiplyMatrices(_inv, mesh.matrixWorld));
      box.union(_partBox);
    });
    if (box.isEmpty()) box.set(_tmp.set(-0.5, 0, -0.5), _tmp2.set(0.5, 0.1, 0.5));
    box.min.multiply(p.baseScale);
    box.max.multiply(p.baseScale);
    return box;
  }

  /** Share of the meadow's grass and flowers drawn (quality). */
  setArtDensity(k: number): void {
    this.art?.setDensity(k);
  }

  // ---- state ---------------------------------------------------------------

  private setState(state: NodeState): void {
    if (this.state === state) return;
    this.state = state;
    if (state === 'data') this.releasedAt.data = this.time;
    if (state === 'complete' || state === 'passed') this.releasedAt.complete ??= this.time;
    this.services.bus.emit('node:state', { id: this.id, state });
  }

  enter(): void {
    if (this.state !== 'idle') return;
    this.setState('active');
    this.services.chapter(this.cfg);
    this.services.texts.triggerEvent(this.id, 'enter');
    this.services.bus.emit('node:enter', { id: this.id });
    const type = this.cfg.interaction?.type ?? 'none';
    if (type === 'none') this.complete(true);
  }

  /** The memory's data show is switched on (world.json `display.data`, its own `enabled`: the console's 数据展示). */
  get dataShown(): boolean {
    return this.cfg.dataEvent !== undefined && this.cfg.dataEvent.enabled !== false && this.services.world().display?.data !== false;
  }

  /** `force`: shown even when switched off (the console's preview). */
  private playEnterData(force = false): void {
    const dataEvent = this.cfg.dataEvent;
    if (!dataEvent || this.dataPlayed || (!force && !this.dataShown)) return;
    this.dataPlayed = true;
    this.services.data.play({
      nodeId: this.id,
      nodeStart: this.start,
      anchorS: this.dataAnchorS(),
      playerS: this.services.playerS(),
      cfg: dataEvent,
      gather: [],
      makeRoom: (area) => this.makeRoom(area),
      fitAnchor: (area) => this.fitDataArea(area),
      pace: this.dataPace(),
      onDone: () => this.services.texts.triggerEvent(this.id, 'data-done'),
    });
  }

  /** Absolute arc length of the data anchor (`follow` anchors are measured from the player). */
  private dataAnchorS(): number {
    const anchor = this.cfg.dataEvent?.anchor;
    if (!anchor) return this.start;
    let s = anchor.follow ? this.services.playerS() + anchor.s : this.start + anchor.s;
    if (anchor.maxS !== undefined) s = Math.min(s, this.start + anchor.maxS);
    if (anchor.minS !== undefined) s = Math.max(s, this.start + anchor.minS);
    return s;
  }

  /**
   * The interaction is done: before the data, a pause to take in the changed scene. The memory settles at
   * full strength; the view stays at the character's own eyes unless the node asks it to lift or widen
   * (GameManager reads `revealWeight`).
   */
  private beginReveal(): void {
    // The work is done: what stood across the way gets out of it (V18).
    this.clearGate();
    const tuning = this.services.world().tuning;
    // (a paced memory's pause is its breathing: see core/Pace)
    const duration = this.pace.breathing ?? this.cfg.reveal?.duration ?? tuning.revealTime ?? 6.5;
    if (this.services.interaction.rig === this.rig) this.services.interaction.setRig(null);
    this.workDoneAt = this.time;
    if (duration <= 0) {
      this.beginData();
      return;
    }
    this.revealT = 0;
    this.revealDur = duration;
    this.revealFromS = this.services.playerS();
    this.setState('reveal');
    this.services.texts.triggerEvent(this.id, 'reveal');
    this.services.sound('reveal', undefined, this.id);
  }

  /** 0..1 strength of the reveal pause: eases in, holds, eases out before the data begins. */
  get revealWeight(): number {
    if (this.state !== 'reveal') return 0;
    return smoothstep(0, 1.4, this.revealT) * (1 - smoothstep(this.revealDur - 1.2, this.revealDur, this.revealT));
  }

  /** World point the view turns to when the reveal starts (null: wherever the player is looking). */
  revealLook(out: THREE.Vector3): THREE.Vector3 | null {
    const look = this.cfg.reveal?.look;
    if (!look || look.length < 2) return null;
    return this.services.path.localToWorld(this.start + (look[0] ?? 0), look[1] ?? 0, look[2] ?? 1.5, out);
  }

  /** `force`: shown even when switched off (the console's preview). */
  private beginData(force = false): void {
    this.clearGate();
    const dataEvent = this.cfg.dataEvent;
    if (this.services.interaction.rig === this.rig) this.services.interaction.setRig(null);
    // (what the work left in the hands, a suitcase carried off, is put down: the chart takes the view)
    this.rig?.letGo();
    // (switched off: the memory ends without its data, nor the line that introduces it)
    if (!dataEvent || dataEvent.trigger !== 'complete' || (!force && !this.dataShown)) {
      this.complete();
      return;
    }
    this.setState('data');
    this.dataPlayed = true;
    this.workDoneAt ??= this.time;
    const gather: THREE.Vector3[] = [];
    if (dataEvent.gatherFrom) {
      for (const fx of this.effects) fx.collectPositions?.(dataEvent.gatherFrom, gather);
      // People of the memory with the tag walk into the chart too, from where they are now (V15.3: the freshmen of
      // D06 walking the campus on their own legs).
      for (const p of this.objectsByTag(dataEvent.gatherFrom)) {
        if (!p.object.visible || !p.fxVisible) continue;
        const w = p.object.getWorldPosition(new THREE.Vector3());
        gather.push(w.addScaledVector(_tmp.copy(w).normalize(), 1.0));
      }
    }
    for (let i = gather.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [gather[i], gather[j]] = [gather[j]!, gather[i]!];
    }
    this.restoreValue = 1;
    this.services.texts.triggerEvent(this.id, 'data');
    this.services.data.play({
      nodeId: this.id,
      nodeStart: this.start,
      anchorS: this.dataAnchorS(),
      playerS: this.services.playerS(),
      cfg: dataEvent,
      gather,
      onRestore: (t) => { this.restoreValue = 1 - t; },
      makeRoom: (area) => this.makeRoom(area),
      fitAnchor: (area) => this.fitDataArea(area),
      pace: this.dataPace(),
      onDone: () => this.complete(),
    });
  }

  complete(silent = false): void {
    if (this.state === 'complete' || this.state === 'passed') return;
    this.rig?.letGo();
    if (this.services.interaction.rig === this.rig) this.services.interaction.setRig(null);
    this.workDoneAt ??= this.time;
    this.setState('complete');
    this.gate?.setOpen(true);
    this.services.texts.triggerEvent(this.id, 'complete');
    this.services.bus.emit('node:complete', { id: this.id });
    if (!silent) this.services.sound('complete', undefined, this.id);
  }

  /** Mark as already finished (resume from a later checkpoint). */
  markPassed(): void {
    this.state = 'passed';
    this.releasedAt = { data: -Infinity, complete: -Infinity };
    this.gate?.setOpen(true, true);
    this.progress = 0;
    this.looked = true;
  }

  /** V21: the look this memory asks for before the player walks on (LookGateConfig) has been taken. */
  private looked = false;
  /** Seconds the look has been held. */
  private lookT = 0;

  /** The look is asked for now: the memory has come far enough, and the player stands near where they are held. */
  private lookAsked(playerS: number): boolean {
    const g = this.cfg.lookGate;
    if (!g || this.looked) return false;
    const far = g.after === undefined || this.peakProgress >= g.after || this.state === 'complete' || this.state === 'reveal' || this.state === 'data';
    return far && playerS >= this.start + g.s - 3;
  }

  private updateLookGate(dt: number, playerS: number): void {
    const g = this.cfg.lookGate;
    if (!g || !this.lookAsked(playerS)) return;
    const camera = this.services.camera;
    const at = g.at ? this.services.path.localToWorld(this.start + (g.at[0] ?? 0), g.at[1] ?? 0, g.at[2] ?? 1.6, _tmp2) : null;
    const on = looking(camera, _lookUp.copy(camera.getWorldPosition(_camWorld)).normalize(), g, at);
    const hold = Math.max(0.3, g.hold ?? 1);
    this.lookT = clamp(this.lookT + (on ? dt : -dt / 3), 0, hold);
    if (this.lookT >= hold) {
      this.looked = true;
      this.services.texts.triggerEvent(this.id, 'looked');
      this.services.sound('ping', undefined, this.id);
    }
  }

  /** How far the player may come while the look is not taken yet (Infinity: no look asked, or taken). */
  get lookHoldS(): number {
    const g = this.cfg.lookGate;
    return g && !this.looked ? this.start + g.s + this.services.world().player.radius : Infinity;
  }

  /** The words asking for the look, while it is asked for. */
  get lookHint(): string | null {
    return this.lookAsked(this.services.playerS()) ? this.cfg.lookGate!.hint : null;
  }

  get blocking(): boolean {
    return Boolean(this.gate) && this.state !== 'complete' && this.state !== 'passed';
  }

  get gateS(): number {
    return this.gate ? this.gate.at : Infinity;
  }

  /**
   * The furthest arc length this memory lets the player come while it holds them (their centre stops their radius
   * short of it): its gate; V21: further back where they push something ahead (`gate.clearance`), and during the
   * pause after the work no further than `reveal.stop` (never back from where they stood when it began).
   */
  get holdS(): number {
    if (!this.gate) return Infinity;
    const r = this.services.world().player.radius;
    let s = this.gate.at - Math.max(0, (this.cfg.gate?.clearance ?? r) - r);
    const stop = this.cfg.reveal?.stop;
    if (this.state === 'reveal' && stop !== undefined) s = Math.min(s, Math.max(this.start + stop, this.revealFromS) + r);
    return s;
  }

  /**
   * How far back the player may walk while this memory is unfinished (absolute s), or null for no further than the
   * small step back allowed everywhere: only to what the current step still needs when they have walked past it,
   * never back to the memory's start (V13.4: the road only goes forward, in the memories too).
   */
  reachBackS(): number | null {
    let s = Infinity;
    for (const obj of this.rig?.stepObjects(_work) ?? []) {
      (obj.collider ?? obj.object).getWorldPosition(_tmp);
      s = Math.min(s, this.services.path.nearestS(_tmp, this.start + obj.cfg.s));
    }
    return Number.isFinite(s) ? Math.max(this.start, s - REACH_BACK) : null;
  }

  get gateText(): string | undefined {
    return this.cfg.gate?.text;
  }

  /** The barrier at the gate gets out of the way, with a knock (V18) or its own sound (V20: a door, a beep). */
  private clearGate(): void {
    const barrier = this.gate?.barrier;
    if (!barrier || !barrier.standing) return;
    barrier.clear();
    this.services.sound(this.cfg.gate?.barrier?.sound ?? 'clear', this.services.path.localToWorld(this.gate!.at, 0, 1, new THREE.Vector3()), this.id);
  }

  /** Walked into the gate: what stands there gives a little (V18). True if something physical stands there. */
  bumpGate(): boolean {
    const barrier = this.gate?.barrier;
    if (!barrier || !barrier.standing) return false;
    barrier.bump();
    return true;
  }

  get walkHalfWidth(): number {
    const world = this.services.world();
    return (this.cfg.roadWidth ?? world.road.width) / 2 + world.road.walkMargin;
  }

  /** Lateral range of a wider walkable area (a yard, a platform) at absolute arc length s, or null outside it. */
  walkAreaRange(s: number): [number, number] | null {
    const a = this.cfg.walkArea;
    if (!a) return null;
    const ls = s - this.start;
    if (ls < a.s0 || ls > a.s1) return null;
    return [a.x0 ?? -(a.half ?? 0), a.x1 ?? a.half ?? 0];
  }

  /**
   * Static props plus the interaction props standing on the ground (a suitcase on the floor, a door leaf,
   * signposts, the freshmen and the colleague walking about), so the player walks around them instead of
   * through them. Each prop blocks the ground footprint of its lower parts, wherever it has moved or turned.
   */
  getObstacles(): readonly Obstacle[] {
    const rig = this.rig;
    const rigged = Boolean(rig && rig.anchor === 'world' && rig.objects.size > 0);
    if (!rigged && this.cleared === 0) return this.obstacles;
    const out = this.obstacleView;
    out.length = 0;
    for (let i = 0; i < this.obstacles.length; i++) {
      // (a wall laid down, a thing taken away: walked over, walked through)
      if (this.cleared > 0 && (this.obstacleOwner[i]?.fxClear ?? 0) >= CLEARED) continue;
      out.push(this.obstacles[i]!);
    }
    if (!rig || !rigged) return out;
    const path = this.services.path;
    for (const obj of rig.objects.values()) {
      if (!obj.shown || obj.visual < 0.5 || obj.morph < 0.5 || !obj.object.visible || obj.cfg.collide === false || obj.pose) continue;
      const foot = this.groundFootprint(obj.object);
      if (!foot) continue;
      obj.object.updateMatrixWorld();
      let s0 = Infinity; let s1 = -Infinity; let x0 = Infinity; let x1 = -Infinity;
      for (const [fx, fz] of [[foot.min.x, foot.min.z], [foot.max.x, foot.min.z], [foot.min.x, foot.max.z], [foot.max.x, foot.max.z]] as const) {
        const l = path.worldToLocal(_tmp.set(fx, 0, fz).applyMatrix4(obj.object.matrixWorld), this.start + obj.cfg.s);
        // Props resting on tables or hanging (keys, letters, cords) do not block the way.
        if (l.h > 0.6) { s0 = Infinity; break; }
        s0 = Math.min(s0, l.s); s1 = Math.max(s1, l.s); x0 = Math.min(x0, l.x); x1 = Math.max(x1, l.x);
      }
      if (!Number.isFinite(s0)) continue;
      out.push({ kind: 'box', s0, s1, x0, x1 });
    }
    return out;
  }

  /** Local-space ground footprint of a rig prop: the parts that start near the floor (a sign's post, not its board). */
  private groundFootprint(object: THREE.Object3D): THREE.Box3 | null {
    let foot = this.footprints.get(object);
    if (foot === undefined) {
      const box = new THREE.Box3();
      object.updateMatrixWorld(true);
      _inv.copy(object.matrixWorld).invert();
      object.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || mesh.name.startsWith('collider:')) return;
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        if (!mesh.geometry.boundingBox) return;
        _partBox.copy(mesh.geometry.boundingBox).applyMatrix4(_m4.multiplyMatrices(_inv, mesh.matrixWorld));
        if (_partBox.min.y < 0.35) box.union(_partBox);
      });
      foot = box.isEmpty() ? null : box;
      this.footprints.set(object, foot);
    }
    return foot;
  }

  get fovOffset(): number {
    let sum = 0;
    for (const fx of this.effects) sum += fx.fovOffset?.() ?? 0;
    return sum;
  }

  // ---- frame -----------------------------------------------------------------

  update(dt: number, playerS: number): void {
    if (!this.built) return;
    this.time += dt;
    const interaction = this.cfg.interaction;
    const reach = interaction?.reach ?? 3.4;
    if (this.state === 'active' && interaction) {
      if (interaction.type === 'repeat' && this.rig && playerS >= this.start + (interaction.startS ?? 0)) {
        this.setState('interacting');
        this.rig.activate();
        this.services.interaction.setRig(this.rig, reach);
        this.services.texts.triggerEvent(this.id, 'interact');
      } else if (interaction.type !== 'repeat' && this.driver && playerS >= this.start + (interaction.from ?? 0)) {
        this.setState('interacting');
        this.services.texts.triggerEvent(this.id, 'interact');
      }
    }
    if (this.state === 'interacting') {
      let done = true;
      if (this.rig) {
        if (this.services.interaction.rig !== this.rig && !this.services.data.playing) this.services.interaction.setRig(this.rig, reach);
        const rp = this.rig.progress;
        if (this.walkDriver) {
          // `then`: the walk is measured from where the player is once the work is done
          if (interaction?.combine === 'then' && !this.rig.done) this.walkDriver.startFrom(playerS);
          else this.walkDriver.update(dt, playerS);
          const wp = this.walkDriver.progress;
          const w = clamp(interaction?.rigWeight ?? 0.5, 0, 1);
          switch (interaction?.combine ?? 'average') {
            case 'min': this.driverProgress = Math.min(rp, wp); break;
            case 'sequence': this.driverProgress = this.rig.done ? w + (1 - w) * wp : w * rp; break;
            case 'then': this.driverProgress = this.rig.done ? w + (1 - w) * wp : w * rp; break;
            default: this.driverProgress = w * rp + (1 - w) * wp; break;
          }
          done = this.rig.done && this.walkDriver.done;
        } else {
          this.driverProgress = rp;
          done = this.rig.done;
        }
      } else if (this.driver) {
        this.driver.update(dt, playerS);
        this.driverProgress = this.driver.progress;
        done = this.driver.done;
      }
      this.services.texts.triggerProgress(this.id, this.driverProgress);
      // Lines that follow the work float beyond the object being worked on.
      const work = this.rig && this.rig.anchor === 'world' ? this.rig.primaryTarget() : null;
      if (work) this.services.texts.setWorkPoint(this.id, (work.collider ?? work.object).getWorldPosition(_tmp));
      const cond = this.cfg.completionCondition;
      const reached = cond?.reachS === undefined || playerS >= this.start + cond.reachS;
      const finished = cond?.interaction === false || (this.driverProgress >= 1 && done);
      if (finished && reached) this.beginReveal();
    } else if (this.state === 'reveal') {
      this.revealT += dt;
      // A paced pause is room to look, never a wait: walking on brings it to a close (gently, as it would end). V21:
      // so does an unpaced one that asks for it (`reveal.walkOn`): D00's chart, which follows the player, begins while
      // they are still well inside the yard.
      const walkOn = this.pace.paced ? this.walkOnDistance() : this.cfg.reveal?.walkOn;
      if (walkOn !== undefined && this.revealT > REVEAL_MIN && this.revealDur - this.revealT > REVEAL_EASE && playerS - this.revealFromS > walkOn) {
        this.revealDur = this.revealT + REVEAL_EASE;
      }
      if (this.revealT >= this.revealDur) this.beginData();
    }

    const hold = clamp(this.cfg.memoryHold ?? 0, 0, 1);
    let target = 0;
    if (this.state === 'interacting') target = this.driverProgress;
    else if (this.state === 'reveal') target = 1;
    else if (this.state === 'data') target = hold + (1 - hold) * this.restoreValue;
    else if (this.state === 'complete' || this.state === 'passed') target = hold;
    if (this.overrideProgress !== null) {
      this.progress = this.overrideProgress;
    } else if (this.state === 'data') {
      this.progress = target;
    } else {
      // (the pace's transformation tempo: how quickly the scene follows the work, and winds back)
      this.progress = damp(this.progress, target, (this.state === 'interacting' || this.state === 'reveal' ? 2.6 : 1.8) * this.pace.transformationTempo, dt);
      if (Math.abs(this.progress - target) < 1e-4) this.progress = target;
    }

    if (this.overrideProgress === null) this.peakProgress = Math.max(this.peakProgress, this.progress);
    // V18: as the work changes the scene, a word to look about (once each time through)
    if (this.cfg.lookCues && this.overrideProgress === null && (this.state === 'interacting' || this.state === 'reveal')) {
      this.cfg.lookCues.forEach((cue, i) => {
        if (this.cuesShown.has(i) || this.progress < cue.at) return;
        this.cuesShown.add(i);
        this.services.bus.emit('node:look', { id: this.id, text: cue.text, look: cue.look ?? null, tour: cue.tour ?? null, bottom: cue.bottom === true });
      });
    }
    if (this.roomOn || this.roomT > 0) {
      this.roomT = clamp(this.roomT + (this.roomOn ? dt / 0.7 : -dt / 1.1), 0, 1);
      const k = easeInOutCubic(this.roomT);
      for (const obj of this.roomRig) obj.morph = Math.max(0.001, 1 - k);
      if (this.roomT <= 0) {
        this.roomTargets = [];
        for (const obj of this.roomRig) obj.morph = 1;
        this.roomRig = [];
      }
    }
    this.updateLookGate(dt, playerS);
    this.applyEffects(this.progress, dt);
    this.cullTimer -= dt;
    if (this.cullTimer <= 0) {
      this.cullTimer = 0.3;
      this.cullStatic();
    }
    this.art?.update(this.services.camera.getWorldPosition(_camWorld));
    if (this.rig) {
      // Carried / hand-held props are only drawn while the memory is being worked on.
      if (this.state === 'interacting') this.rigLinger = 1.2;
      else this.rigLinger = Math.max(0, this.rigLinger - dt);
      this.rig.anchorVisible = this.state === 'interacting' || this.rigLinger > 0;
      this.followProps();
      this.rig.update(dt);
    }
    this.hangAll(dt);
    this.gate?.update(dt, this.services.camera.getWorldPosition(_camWorld), this.state === 'data');
    if (this.state === 'complete' && playerS > this.end + 1.5) {
      this.setState('passed');
      this.services.bus.emit('node:passed', { id: this.id });
    }
  }

  private applyEffects(progress: number, dt: number): void {
    for (const p of this.placed) {
      p.fxScale.set(1, 1, 1);
      p.fxShift.s = 0;
      p.fxShift.x = 0;
      p.fxShift.h = 0;
      p.fxYaw = 0;
      p.fxTilt = 0;
      p.fxRoll = 0;
      p.fxClear = 0;
      p.fxPose = null;
      p.fxVisible = true;
      if (p.fxBody) {
        p.fxBody.s = 0;
        p.fxBody.x = 0;
        p.fxBody.kx = 1;
        p.fxBody.kz = 1;
      }
    }
    this.idle.reset();
    for (const fx of this.effects) {
      // An effect that has already come and gone (`until`) stays gone while the memory winds back after its data.
      const u = fx.cfg.until;
      const live = this.overrideProgress === null;
      const closed = u && u.length >= 2 && live && this.peakProgress >= u[1]! - 1e-3;
      let p = fx.cfg.keep && live ? Math.max(progress, this.peakProgress) : progress;
      // `release`: the change stays after the memory is complete and winds back through its own window once the
      // data begins (or the node completes), e.g. the 1993 baozi shop lingering behind the clean glass.
      const rel = fx.cfg.release;
      if (rel === 'leave' && live) {
        p = Math.max(p, this.peakProgress);
      } else if (rel && live) {
        const at = rel === 'data' ? this.releasedAt.data ?? this.releasedAt.complete : this.releasedAt.complete;
        if (at !== null) p = lerp(p, Math.min(p, fx.cfg.from), smoothstep(0, (fx.cfg.releaseTime ?? 2.5) / this.pace.transformationTempo, this.time - at));
      }
      fx.apply(closed ? Math.max(p, u[1]!) : p, dt, this.time);
    }
    // walkers stop short of the player in their way (road coordinates of the camera)
    const player = this.idle.walking ? this.services.path.worldToLocal(this.services.camera.getWorldPosition(_camWorld), this.services.playerS()) : null;
    this.idle.apply(this.time, player, this.peakProgress);
    this.applyTransitions();
    this.placeGate();
    if (this.roomT > 0) {
      const k = easeInOutCubic(this.roomT);
      for (const p of this.roomTargets) {
        p.fxScale.multiplyScalar(Math.max(0.001, 1 - k));
        if (k > 0.995) p.fxVisible = false;
      }
    }
    const path = this.services.path;
    let cleared = 0;
    for (const p of this.placed) {
      if ((p.fxClear ?? 0) >= CLEARED) cleared++;
      if (!p.object.matrixAutoUpdate) continue;
      const sh = p.fxShift;
      if (p.fxPose) {
        p.object.position.copy(p.fxPose.position);
        p.object.quaternion.copy(p.fxPose.quaternion);
      } else if (sh.s !== 0 || sh.x !== 0 || sh.h !== 0) {
        path.localToWorld(p.s + sh.s, p.x + sh.x, p.h + sh.h, p.object.position);
        path.quaternionAt(p.s + sh.s, p.x + sh.x, p.cfg.yaw ?? 0, p.object.quaternion);
        if (p.localRotation) p.object.quaternion.multiply(p.localRotation);
      } else {
        p.object.position.copy(p.basePosition);
        p.object.quaternion.copy(p.baseQuaternion);
      }
      if (p.fxYaw !== 0) {
        // Spin around the object's own up axis where it stands now, before its local tilt (a walker at the far end of
        // its patrol turns about its own up there: on the small planet the up where it was placed leans a few degrees
        // off it, which tipped the whole person over and sank a toe into the ground).
        p.object.quaternion.premultiply(_q.setFromAxisAngle(_tmp.copy(p.object.position).normalize(), p.fxYaw));
      }
      if (p.fxTilt) p.object.quaternion.multiply(_qTilt.setFromAxisAngle(_xAxis, p.fxTilt));
      if (p.fxRoll) p.object.quaternion.multiply(_qTilt.setFromAxisAngle(_zAxis, p.fxRoll));
      p.object.scale.copy(p.baseScale).multiply(p.fxScale);
      p.object.visible = p.fxVisible;
    }
    // (riders last: each goes where its carrier has taken it this frame)
    for (const p of this.placed) if (p.rideOn && p.object.matrixAutoUpdate) this.carry(p, p.rideOn);
    this.cleared = cleared;
    this.moveColliders();
  }

  /** V28: the props that ride on another (`rideOn`, the last train's door leaf on its car), found by id. */
  private linkRiders(): void {
    for (const p of this.placed) {
      const id = p.cfg.rideOn;
      if (!id) continue;
      const carrier = this.byId.get(id);
      if (!carrier || carrier === p || carrier.cfg.rideOn) {
        console.warn(`[StoryNode] ${this.id}: ${p.cfg.id} cannot ride on ${id}`);
        continue;
      }
      p.rideOn = carrier;
    }
  }

  /**
   * A rider, already posed by its own effects as if its carrier stood where it was built (the door sliding shut, as
   * tuned on the standing train), taken along by however its carrier has moved since: the carrier's pose now times
   * the inverse of its pose as built. Every point of a rider then keeps its place against the carrier, wherever the
   * carrier goes and however the little planet turns it.
   */
  private carry(p: PlacedRuntime, carrier: PlacedRuntime): void {
    const c = carrier.object;
    c.updateMatrix();
    _m4.compose(carrier.basePosition, carrier.baseQuaternion, carrier.baseScale).invert().premultiply(c.matrix);
    p.object.updateMatrix();
    _inv.multiplyMatrices(_m4, p.object.matrix);
    _inv.decompose(p.object.position, p.object.quaternion, p.object.scale);
    if (!c.visible) p.object.visible = false;
  }

  /**
   * V24: every collider stands where its memory has moved and stretched its prop this frame (`fxBody`), the way
   * `liveExtentOf` finds a prop's footprint: D00's back gate, its water jars and broom pulled back six metres with the
   * yard used to block where they had stood, while the gate itself could be walked into. A stretch never makes a
   * collider smaller than as built (as before: what is not there yet still blocks, nothing rises round the player).
   * Walkers carry their own (IdleMotion).
   */
  private moveColliders(): void {
    for (let i = 0; i < this.obstacles.length; i++) {
      const p = this.obstacleOwner[i]!;
      const body = p.fxBody;
      if (!body || this.walkers.has(p)) continue;
      const o = this.obstacles[i]!;
      const base = this.obstacleBase[i]!;
      const still = body.s === 0 && body.x === 0 && body.kx === 1 && body.kz === 1;
      const yaw = (p.cfg.yaw ?? 0) * DEG;
      const c = Math.abs(Math.cos(yaw));
      const sn = Math.abs(Math.sin(yaw));
      // (the prop's own stretch on the road's axes: local +X is the road's right at yaw 0)
      const kx = still ? 1 : Math.max(1, body.kx * c + body.kz * sn);
      const ks = still ? 1 : Math.max(1, body.kz * c + body.kx * sn);
      if (o.kind === 'circle' && base.kind === 'circle') {
        o.s = p.s + (base.s - p.s) * ks + body.s;
        o.x = p.x + (base.x - p.x) * kx + body.x;
      } else if (o.kind === 'box' && base.kind === 'box') {
        o.s0 = p.s + (base.s0 - p.s) * ks + body.s;
        o.s1 = p.s + (base.s1 - p.s) * ks + body.s;
        o.x0 = p.x + (base.x0 - p.x) * kx + body.x;
        o.x1 = p.x + (base.x1 - p.x) * kx + body.x;
      }
    }
  }

  /**
   * Render distance: static props far from the camera are not drawn. On a
   * small planet everything beyond ~90 m is below the horizon anyway; tall
   * landmarks of the next memory stay visible as fogged silhouettes.
   */
  private cullStatic(): void {
    const limit = vrCullDistanceOverride ?? (this.services.world().tuning.cullDistance ?? 90);
    const limit2 = limit * limit;
    const cam = this.services.camera.getWorldPosition(_camWorld);
    for (const p of this.placed) {
      if (p.object.matrixAutoUpdate) continue;
      p.object.visible = p.basePosition.distanceToSquared(cam) < limit2;
    }
  }

  /**
   * V20: the gate stands in its scenery — it goes along the road with the objects it follows (a yard's back gate as
   * the yard grows) and down into the ground with those of its barrier's tags as the memory sinks away behind the
   * player (an open door with its wall).
   */
  private placeGate(): void {
    const gate = this.gate;
    if (!gate) return;
    const follow = this.cfg.gate?.follow;
    const shift = follow ? this.objectsByTag(follow)[0]?.fxShift.s ?? 0 : 0;
    let down = 0;
    let hidden = false;
    let depth = (gate.barrier?.top ?? 2) + 0.4;
    const tags = this.cfg.gate?.barrier?.tags;
    if (tags?.length && (this.sinkTags.size > 0 || this.riseTags.size > 0)) {
      const playerS = this.services.playerS();
      const sink = this.outgoing && this.sinkTags.size > 0 ? this.outgoing.sinkT(playerS) : 0;
      const rise = this.incoming && this.riseTags.size > 0 ? this.incoming.riseT(playerS) : 1;
      for (const tag of tags) {
        if (sink > 0 && this.sinkTags.has(tag)) {
          down = Math.max(down, easeInCubic(sink));
          depth = Math.max(depth, this.groupDepth(tag));
          if (sink >= 0.999) hidden = true;
        }
        if (rise < 1 && this.riseTags.has(tag)) {
          down = Math.max(down, 1 - smoothstep(0, 1, rise));
          depth = Math.max(depth, this.groupDepth(tag));
          if (rise <= 0.001) hidden = true;
        }
      }
    }
    // (with the walls and things of its place, at their pace)
    // V22: and generated and taken away with the scenery it stands in (D04's partition among the stacked rooms): at
    // the size it is, drawn in toward its foot
    const growWith = this.cfg.gate?.growWith;
    const with_ = growWith ? this.objectsByTag(growWith)[0] : undefined;
    const grow = with_ ? (with_.fxVisible ? Math.max(0, with_.fxScale.y) : 0) : 1;
    gate.place(this.services.path, shift, depth * down, hidden, grow, with_ ? with_.basePosition : null);
  }

  /** Sink this node's tagged objects as the player leaves; raise them as the player arrives. */
  private applyTransitions(): void {
    if (this.sinkTags.size === 0 && this.riseTags.size === 0) return;
    const playerS = this.services.playerS();
    const sink = this.outgoing && this.sinkTags.size > 0 ? this.outgoing.sinkT(playerS) : 0;
    const rise = this.incoming && this.riseTags.size > 0 ? this.incoming.riseT(playerS) : 1;
    for (const p of this.placed) {
      let down = 0;
      let hidden = false;
      let depth = 0;
      for (const tag of p.tags) {
        if (sink > 0 && this.sinkTags.has(tag)) {
          down = Math.max(down, easeInCubic(sink));
          depth = Math.max(depth, this.groupDepth(tag));
          if (sink >= 0.999) hidden = true;
        }
        if (rise < 1 && this.riseTags.has(tag)) {
          down = Math.max(down, 1 - smoothstep(0, 1, rise));
          depth = Math.max(depth, this.groupDepth(tag));
          if (rise <= 0.001) hidden = true;
        }
      }
      if (down <= 0 && !hidden) continue;
      p.fxShift.h -= depth * down;
      if (hidden) p.fxVisible = false;
    }
    // (a street's merged wires go as soon as its poles start down, and come back once they are up)
    for (const mesh of this.wireMeshes) {
      const tags = mesh.userData.tags as string[];
      if (tags.length) mesh.visible = !tags.some((t) => (sink > 0 && this.sinkTags.has(t)) || (rise < 1 && this.riseTags.has(t)));
    }
  }

  /**
   * How far the things of one tag go down as they sink (or come up from as they rise): all of them together, as far as
   * the highest point of any of them (V21: each went down its own height, so a banner high over a gate, books stacked
   * high on a desk, a flag on its pole came down slower than the gate and the desk and hung in the air apart from them;
   * the user: "旗帜消失速度不一样").
   */
  private groupDepth(tag: string): number {
    if (this.depthAt !== this.time) {
      this.depthAt = this.time;
      this.depths.clear();
    }
    let depth = this.depths.get(tag);
    if (depth === undefined) {
      let top = 0;
      for (const p of this.objectsByTag(tag)) top = Math.max(top, Math.max(0, p.h) + this.topOf(p.object) * p.baseScale.y);
      depth = top + 0.4;
      this.depths.set(tag, depth);
    }
    return depth;
  }

  /** The depths of this frame's sinking groups (see groupDepth). */
  private readonly depths = new Map<string, number>();
  private depthAt = -1;

  /** Back to the untouched state (dev jumps, editor rebuilds). */
  resetState(): void {
    this.state = 'idle';
    this.looked = false;
    this.lookT = 0;
    this.releasedAt = { data: null, complete: null };
    this.progress = 0;
    this.peakProgress = 0;
    this.cuesShown.clear();
    this.driverProgress = 0;
    this.restoreValue = 1;
    this.dataPlayed = false;
    this.revealT = 0;
    this.revealDur = 0;
    this.workDoneAt = null;
    this.overrideProgress = null;
    this.rig?.reset();
    for (const hanger of this.hangers) {
      hanger.angle = 0;
      hanger.spin = 0;
      hanger.vel.set(0, 0, 0);
      hanger.fresh = true;
    }
    this.driver?.reset();
    this.walkDriver?.reset();
    this.rigLinger = 0;
    this.roomOn = false;
    this.roomT = 0;
    this.roomTargets = [];
    this.roomRig = [];
    this.gate?.setOpen(false);
    if (this.services.interaction.rig === this.rig) this.services.interaction.setRig(null);
    if (this.services.data.currentNode === this.id) this.services.data.stop();
    this.services.texts.resetOwner(this.id);
    this.services.texts.setWorkPoint(this.id, null);
    this.services.triggers.resetOwner(this.id);
    if (this.built) this.applyEffects(0, 0);
  }

  /** Editor: play the data event immediately (switched off or not). */
  forceData(): void {
    if (!this.cfg.dataEvent) return;
    if (this.cfg.dataEvent.trigger === 'enter') {
      this.dataPlayed = false;
      this.playEnterData(true);
    } else {
      this.beginData(true);
    }
  }

  unload(): void {
    if (!this.built) return;
    this.built = false;
    if (this.services.interaction.rig === this.rig) this.services.interaction.setRig(null);
    if (this.services.data.currentNode === this.id) this.services.data.stop(true);
    for (const fx of this.effects) fx.dispose();
    this.effects = [];
    this.idle.clear();
    this.rig?.dispose();
    this.rig = null;
    this.driver = null;
    this.walkDriver = null;
    this.incoming = null;
    this.outgoing = null;
    this.gate?.dispose();
    this.gate = null;
    for (const p of this.placed) disposeObject(p.object);
    this.placed.length = 0;
    this.lines.clear();
    this.hangers.length = 0;
    this.ropeMat?.dispose();
    this.ropeMat = null;
    for (const m of this.lineMats.values()) m.dispose();
    this.lineMats.clear();
    for (const mesh of this.wireMeshes) mesh.geometry.dispose();
    this.wireMeshes.length = 0;
    this.byId.clear();
    this.byTag.clear();
    this.obstacles = [];
    this.obstacleOwner = [];
    this.obstacleBase = [];
    this.walkers.clear();
    this.cleared = 0;
    this.colliderOf.clear();
    this.topCache.clear();
    this.extentCache.clear();
    this.footprints.clear();
    this.roomTargets = [];
    this.roomRig = [];
    this.roomOn = false;
    this.roomT = 0;
    this.art?.dispose();
    this.art = null;
    if (this.ground) {
      this.ground.geometry.dispose();
      this.ground.material.dispose();
      this.ground = null;
    }
    this.services.scene.remove(this.group);
    this.group.clear();
    this.services.texts.removeOwner(this.id);
    this.services.texts.setWorkPoint(this.id, null);
    this.services.triggers.removeOwner(this.id);
  }

  /** Placed object lookup for the editor. */
  placedObjects(): readonly PlacedRuntime[] {
    return this.placed;
  }
}
