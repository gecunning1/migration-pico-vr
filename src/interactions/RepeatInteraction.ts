import * as THREE from 'three';
import type { AssetRegistry } from '../assets/AssetRegistry';
import { disposeObject } from '../assets/AssetRegistry';
import { RopeLine, ropeMaterial } from '../assets/Rope';
import type { AnchorKind, InteractionConfig, InteractionStepConfig, PlacedObjectConfig, RigAction } from '../core/Config';
import { figureExpress } from '../systems/FigureMotion';
import { clamp, damp, DEG, easeInOutCubic, easeOutBack, easeOutCubic, lerp } from '../core/math';
import { halo } from '../effects/LampLight';
import type { PlanetPath } from '../player/PlanetPath';
import { AlignInteraction } from './AlignInteraction';
import { ChooseInteraction } from './ChooseInteraction';
import { ClickInteraction, HoldInteraction } from './ClickInteraction';
import { DragInteraction } from './DragInteraction';
import { DrawInteraction } from './DrawInteraction';
import { LookInteraction } from './LookInteraction';
import { RetieInteraction } from './RetieInteraction';
import { RotateInteraction } from './RotateInteraction';
import { SlideInteraction } from './SlideInteraction';
import { SweepInteraction } from './SweepInteraction';
import type { PointerResult, RigHost, RigObject, RigTether, StepRuntime } from './types';
import { WipeInteraction } from './WipeInteraction';
import { hint } from '../core/Hints';
import { tr } from '../i18n';

export interface AnchorPose {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
}

export interface RigContext {
  nodeId: string;
  nodeStart: number;
  group: THREE.Group;
  /** Overlay scene for hand-held items (drawn after the world). */
  handScene: THREE.Scene;
  path: PlanetPath;
  registry: AssetRegistry;
  camera: THREE.PerspectiveCamera;
  /** Pose of a moving anchor this frame (player: in front of the player on the road; hand: the camera). */
  anchorPose(kind: AnchorKind, offset: { s?: number; x?: number; h?: number }, out: AnchorPose): void;
  playerS(): number;
  /** Furthest arc length the player can reach right now (the node's closed gate); walk requirements never exceed it. */
  walkLimit(): number;
  /** `at`: where the sound comes from (the prop being worked). */
  sound(name: string, at?: THREE.Vector3): void;
  burst(world: THREE.Vector3, kind: 'sparkle' | 'steam', count: number): void;
  textEvent(name: string): void;
  onStep(cycle: number, step: number): void;
  onCycle(cycle: number, cycles: number): void;
  /** Glow (0..1, every frame) of a step's beacon among the scene's own objects: a placed object's id or a `tag:` ref. */
  beacon?(ref: string, level: number): void;
}

type TweenKind = 'show' | 'hide' | 'squash' | 'pulse' | 'move' | 'morph' | 'turn' | 'pose';

interface Tween {
  obj: RigObject | null;
  kind: TweenKind;
  t: number;
  dur: number;
  from?: THREE.Vector3;
  to?: THREE.Vector3;
  arc?: number;
  arcAxis?: THREE.Vector3;
  walk?: boolean;
  target?: THREE.Object3D;
  a?: number;
  b?: number;
  axis?: 'x' | 'y' | 'z';
  /** Orientations a held object turns between ('pose'). */
  qa?: THREE.Quaternion;
  qb?: THREE.Quaternion;
  onDone?: () => void;
}

const HIGHLIGHT = new THREE.Color('#ffc978');
/** Metres short of the walk limit that a step waiting for walking asks the player to come (V24, see gateStep). */
const WALK_SLACK = 0.05;
/**
 * Where a step leads (its beacons, a carried thing's destination) blinks faintly while the step waits, and more
 * brightly while the step is worked, the more so the nearer it is done.
 */
function beaconGlow(time: number, worked: boolean, partial: number): number {
  const blink = 0.5 + 0.5 * Math.sin(time * (worked ? 4.4 : 3.2));
  return worked ? 0.3 + 0.25 * blink + 0.25 * partial : 0.1 + 0.16 * blink;
}
const _qy = new THREE.Quaternion();
const _qx = new THREE.Quaternion();
const _qz = new THREE.Quaternion();
const _qr = new THREE.Quaternion();
const _qw = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _e = new THREE.Euler();
/** A held thing's turn in the view: first about the view's x (a sheet lying flat turned to face the eyes), then y, then z. */
const _eView = new THREE.Euler(0, 0, 0, 'ZYX');
const _yAxis = new THREE.Vector3(0, 1, 0);
const _xAxis = new THREE.Vector3(1, 0, 0);
const _zAxis = new THREE.Vector3(0, 0, 1);
const _pose: AnchorPose = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() };
const _tw = new THREE.Vector3();
const _tu = new THREE.Vector3();
const _pc = new THREE.Vector3();
const _ps = new THREE.Vector3();
const _pinv = new THREE.Matrix4();

/** Steps begun by pressing on their thing in the world (a look, a choice and a sweep are not: see outOfReach). */
const PRESSED_STEPS: ReadonlySet<string> = new Set(['click', 'drag', 'rotate', 'hold', 'trace', 'wipe', 'align', 'slide', 'retie']);

/**
 * Distance from a world point to the surface of a pick volume (0 inside it): how far a ray from there must reach to
 * touch it at its nearest (a press is cast `reach` metres, InteractionSystem).
 */
function pickDistance(collider: THREE.Mesh, world: THREE.Vector3): number {
  collider.updateWorldMatrix(true, false);
  const geo = collider.geometry;
  if (geo instanceof THREE.SphereGeometry) {
    collider.getWorldPosition(_pc);
    collider.getWorldScale(_ps);
    return Math.max(0, _pc.distanceTo(world) - geo.parameters.radius * Math.max(_ps.x, _ps.y, _ps.z));
  }
  // (a box: its nearest point, found in its own frame and carried back into the world)
  if (!geo.boundingBox) geo.computeBoundingBox();
  _pinv.copy(collider.matrixWorld).invert();
  _pc.copy(world).applyMatrix4(_pinv);
  geo.boundingBox!.clampPoint(_pc, _pc).applyMatrix4(collider.matrixWorld);
  return _pc.distanceTo(world);
}
const _lit = new Set<string>();

/**
 * A rope from a fixed rig point to a rig object (a loose clothesline end): it follows the object wherever it is dragged.
 * With a support (`via`) it runs over it first: the line to the support, then a tail down to the object.
 */
interface Tether extends RigTether {
  obj: RigObject;
  rope: RopeLine;
  tail: RopeLine | null;
  from: number;
  to: number;
  t: number;
  dur: number;
}

/** A step whose work moves the memory on (every kind but a look). */
function counts(step: StepRuntime): boolean {
  return step.cfg.type !== 'look';
}

function placeholderFree(id: string | undefined): id is string {
  return Boolean(id) && !id!.includes('{');
}

/**
 * Repeat interaction rig: interactive props plus an ordered list of steps
 * (click, hold, drag, rotate, align, slide, trace, wipe, choose) that loops for N
 * cycles, optionally followed by finale steps. The rig can sit on the road,
 * travel in front of the player (so the world keeps changing while they walk
 * and work), or be held in the hand. Progress is continuous — partial drags,
 * strokes and turns all move the shared memory progress.
 */
export class InteractionRig implements RigHost {
  readonly cfg: InteractionConfig;
  readonly objects = new Map<string, RigObject>();
  readonly up = new THREE.Vector3();
  readonly center = new THREE.Vector3();
  readonly camera: THREE.PerspectiveCamera;
  readonly anchor: AnchorKind;
  readonly root = new THREE.Group();
  cycle = 0;
  stepIndex = 0;
  done = false;
  active = false;
  inFinale = false;
  /** Anchored rigs (player/hand) are only drawn while the memory is being worked on. */
  anchorVisible = false;
  /**
   * The memory's pace for the work (core/Pace; null: as authored). `tempo` above 1: the first cycles ask more of the
   * hands and the last ones less (about the same in all), the pauses between them shorten; below 1: room after each
   * action before the next hint. The hints shorten and go after `hintsShort` / `hintsHide` cycles where the
   * interaction sets no proficiency of its own.
   */
  pace: { tempo: number; hintsShort?: number; hintsHide?: number } | null = null;
  /** Rig clock until which no instruction shows (the result of an action is seen before the next is asked for). */
  private hintQuietUntil = 0;
  private readonly ctx: RigContext;
  private readonly steps: StepRuntime[];
  private readonly finale: StepRuntime[];
  private readonly resettable = new Set<string>();
  private readonly centerLocal = new THREE.Vector3();
  private stepDone = false;
  private wait = 0;
  private newCycleNext = false;
  private finaleNext = false;
  private walkGate = -Infinity;
  private readonly pending: Array<{ t: number; action: RigAction }> = [];
  private readonly tweens: Tween[] = [];
  private readonly deposits: THREE.Group[] = [];
  private readonly depositCount = new Map<string, number>();
  private hovered: RigObject | null = null;
  private readonly tethers = new Map<string, Tether>();
  private ropeMat: THREE.MeshStandardMaterial | null = null;
  private time = 0;
  /** Seconds of the last update (the glows of the beacons ease by time, not by frames). */
  private frameDt = 0;
  private rootReady = false;
  /** In front of the eyes (drawn over the world, following the view): objects of a world rig taken into the hands. */
  private readonly hand = new THREE.Group();
  private readonly held = new Set<RigObject>();
  /** Held objects that can no longer be clicked (carried along). */
  private readonly unpickable = new Set<RigObject>();
  /** Beacons among the scene's own objects (see InteractionStepConfig.beacons) and their glow now. */
  private readonly sceneBeacons = new Map<string, number>();
  /** Soft light around a small beacon of the rig (where a carried thing goes), so it is seen from across a room. */
  private readonly halos = new Map<RigObject, { sprite: THREE.Sprite; level: number }>();

  constructor(cfg: InteractionConfig, ctx: RigContext) {
    this.cfg = cfg;
    this.ctx = ctx;
    this.camera = ctx.camera;
    this.anchor = cfg.anchor ?? 'world';
    this.root.name = `rig:${ctx.nodeId}`;
    this.hand.name = `rig:${ctx.nodeId}:hand`;
    if (this.anchor === 'hand') ctx.handScene.add(this.root);
    else ctx.group.add(this.root);
    for (const placed of cfg.rig ?? []) this.objects.set(placed.id, this.buildObject(placed));
    for (const obj of this.objects.values()) if (obj.cfg.tether) this.buildTether(obj);
    if (this.objects.size > 0) {
      for (const o of this.objects.values()) this.centerLocal.add(o.homePos);
      this.centerLocal.multiplyScalar(1 / this.objects.size);
    }
    this.updateAnchor(0);
    const make = (step: InteractionStepConfig): StepRuntime => {
      switch (step.type) {
        case 'drag': return new DragInteraction(step, this);
        case 'rotate': return new RotateInteraction(step, this);
        case 'hold': return new HoldInteraction(step, this);
        case 'align': return new AlignInteraction(step, this);
        case 'slide': return new SlideInteraction(step, this);
        case 'trace': return new DrawInteraction(step, this);
        case 'wipe': return new WipeInteraction(step, this);
        case 'sweep': return new SweepInteraction(step, this);
        case 'retie': return new RetieInteraction(step, this);
        case 'choose': return new ChooseInteraction(step, this);
        case 'look': return new LookInteraction(step, this);
        default: return new ClickInteraction(step, this);
      }
    };
    this.steps = (cfg.steps ?? []).map(make);
    this.finale = (cfg.finale ?? []).map(make);
    for (const step of cfg.steps ?? []) {
      const ids = [step.target, step.to, ...(step.options ?? []), ...(step.during ?? []).flatMap((d) => [d.shrink, d.grow])];
      for (const a of [...(step.onBegin ?? []), ...(step.onComplete ?? []), ...(step.onLoose ?? [])]) ids.push(a.show, a.hide, a.reset, a.morph?.id, a.deposit?.from);
      for (const id of ids) if (placeholderFree(id)) this.resettable.add(id);
    }
    // Beacons that are not the rig's own props light the scene's objects (through the node).
    for (const step of [...(cfg.steps ?? []), ...(cfg.finale ?? [])]) {
      for (const ref of step.beacons ?? []) {
        for (let c = 0; c < this.cycles; c++) {
          const id = ref.replace(/\{cycle\}/g, String(c));
          if (!this.objects.has(id)) this.sceneBeacons.set(id, 0);
          if (!ref.includes('{cycle}')) break;
        }
      }
    }
  }

  private localRotation(placed: PlacedObjectConfig, out: THREE.Quaternion): THREE.Quaternion {
    const r = placed.rot;
    if (!r) return out.identity();
    _e.set((r[0] ?? 0) * DEG, (r[1] ?? 0) * DEG, (r[2] ?? 0) * DEG);
    return out.setFromEuler(_e);
  }

  rigPosition(s: number, x: number, h: number, out: THREE.Vector3): THREE.Vector3 {
    if (this.anchor === 'world') return this.ctx.path.localToWorld(this.ctx.nodeStart + s, x, h, out);
    return out.set(x, h, -s);
  }

  private buildObject(placed: PlacedObjectConfig): RigObject {
    const { path, registry, nodeStart } = this.ctx;
    const object = registry.create(placed.asset, { uniqueMaterials: true, color: placed.color, label: placed.label, castShadow: this.anchor !== 'hand' });
    this.rigPosition(placed.s, placed.x, placed.h ?? 0, object.position);
    if (this.anchor === 'world') path.quaternionAt(nodeStart + placed.s, placed.x, placed.yaw ?? 0, object.quaternion);
    else object.quaternion.setFromAxisAngle(_yAxis, (placed.yaw ?? 0) * DEG);
    object.quaternion.multiply(this.localRotation(placed, _qr));
    const sc = placed.scale;
    const baseScale = Array.isArray(sc) ? new THREE.Vector3(sc[0] ?? 1, sc[1] ?? 1, sc[2] ?? 1) : new THREE.Vector3().setScalar(sc ?? 1);
    object.scale.copy(baseScale);
    object.userData.rigObjectId = placed.id;
    object.userData.nodeId = this.ctx.nodeId;
    this.root.add(object);

    const colliderCfg = placed.collider ?? registry.collider(placed.asset) ?? { type: 'sphere', radius: 0.16 };
    const geo = colliderCfg.type === 'box'
      ? new THREE.BoxGeometry(colliderCfg.size?.[0] ?? 0.3, colliderCfg.size?.[1] ?? 0.3, colliderCfg.size?.[2] ?? 0.3)
      : new THREE.SphereGeometry(colliderCfg.radius ?? 0.16, 10, 8);
    const collider = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: '#ff00ff', wireframe: true }));
    collider.visible = false;
    collider.position.set(colliderCfg.offset?.[0] ?? 0, colliderCfg.offset?.[1] ?? 0, colliderCfg.offset?.[2] ?? 0);
    collider.name = `collider:${placed.id}`;
    collider.userData.rigId = placed.id;
    object.add(collider);

    const materials: THREE.MeshStandardMaterial[] = [];
    object.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || mesh === collider) return;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      if (mat.isMeshStandardMaterial && !materials.includes(mat)) {
        mat.userData.baseEmissive = mat.emissive.clone();
        mat.userData.baseEmissiveIntensity = mat.emissiveIntensity;
        materials.push(mat);
      }
    });

    const initiallyVisible = !placed.hidden;
    object.visible = initiallyVisible;
    return {
      id: placed.id,
      cfg: placed,
      object,
      collider,
      homePos: object.position.clone(),
      homeQuat: object.quaternion.clone(),
      baseScale,
      initiallyVisible,
      materials,
      shown: initiallyVisible,
      visual: initiallyVisible ? 1 : 0,
      morph: 1,
      squash: 0,
      spin: 0,
      tilt: 0,
      roll: 0,
      highlight: 0,
      bob: 0,
      pose: null,
      heldScale: 1,
    };
  }

  /** Follow the moving anchor and refresh the world-space work frame. */
  private updateAnchor(dt: number): void {
    if (this.anchor === 'world') {
      if (!this.rootReady) {
        this.center.copy(this.centerLocal);
        this.up.copy(this.center).normalize();
        this.rootReady = true;
      }
      return;
    }
    this.ctx.anchorPose(this.anchor, this.cfg.anchorOffset ?? {}, _pose);
    if (!this.rootReady || dt <= 0) {
      this.root.position.copy(_pose.position);
      this.root.quaternion.copy(_pose.quaternion);
      this.rootReady = true;
    } else {
      // A little lag makes carried things feel held rather than glued to the view.
      const k = 1 - Math.exp(-(this.anchor === 'hand' ? 22 : 12) * dt);
      this.root.position.lerp(_pose.position, this.anchor === 'hand' ? 1 : k);
      this.root.quaternion.slerp(_pose.quaternion, k);
    }
    this.root.visible = this.anchorVisible;
    this.root.updateMatrixWorld(true);
    this.center.copy(this.centerLocal);
    this.root.localToWorld(this.center);
    this.up.copy(_yAxis).applyQuaternion(this.root.quaternion);
  }

  // ---- RigHost -----------------------------------------------------------

  get handScene(): THREE.Object3D {
    return this.ctx.handScene;
  }

  get(id: string | undefined): RigObject | undefined {
    const resolved = this.resolve(id);
    return resolved ? this.objects.get(resolved) : undefined;
  }

  resolve(id: string | undefined): string | undefined {
    if (!id || !id.includes('{')) return id;
    const cycle = Math.min(this.cycle, this.cycles - 1);
    // (`{prev}` in the first cycle names nothing)
    return id.replace(/\{cycle\}/g, String(cycle)).replace(/\{prev\}/g, String(cycle - 1));
  }

  cycleValue(value: number | number[] | undefined, fallback: number): number {
    if (value === undefined) return fallback;
    if (typeof value === 'number') return value;
    return value[Math.min(this.cycle, value.length - 1)] ?? fallback;
  }

  rhythm(): { turnsDecay: number; minTurns: number; snapGrow: number; holdDecay: number; effort: number } {
    return {
      turnsDecay: this.cfg.rhythm?.turnsDecay ?? 1,
      minTurns: this.cfg.rhythm?.minTurns ?? 0.4,
      snapGrow: this.cfg.rhythm?.snapGrow ?? 0,
      holdDecay: this.cfg.rhythm?.holdDecay ?? 1,
      effort: this.effort(),
    };
  }

  /** Work a step of this cycle asks for, relative to the authored amount (see `pace`). */
  private effort(): number {
    const tempo = this.pace?.tempo ?? 1;
    if (tempo <= 1 || this.inFinale) return 1;
    return Math.pow(tempo, (this.cycles - 1) / 2 - this.cycle);
  }

  /** A pause in the work (seconds as authored) at the pace's tempo: shorter cycle by cycle, or longer. */
  private pause(seconds: number): number {
    const tempo = this.pace?.tempo ?? 1;
    if (tempo === 1) return seconds;
    return tempo > 1 ? seconds * Math.pow(tempo, -this.cycle) : seconds / tempo;
  }

  private arcAxis(to: THREE.Vector3): THREE.Vector3 {
    return this.anchor === 'world' ? to.clone().normalize() : _yAxis.clone();
  }

  moveTo(obj: RigObject, targetLocal: THREE.Vector3, duration: number, onDone?: () => void): void {
    this.tweens.push({ obj, kind: 'move', t: 0, dur: duration, from: obj.object.position.clone(), to: targetLocal.clone(), arcAxis: this.arcAxis(targetLocal), onDone });
  }

  returnHome(obj: RigObject): void {
    this.moveTo(obj, obj.homePos, 0.28);
  }

  setShown(obj: RigObject, shown: boolean, instant = false): void {
    if (obj.shown === shown && !instant) return;
    obj.shown = shown;
    for (let i = this.tweens.length - 1; i >= 0; i--) {
      const tw = this.tweens[i]!;
      if (tw.obj === obj && (tw.kind === 'show' || tw.kind === 'hide')) this.tweens.splice(i, 1);
    }
    if (instant) {
      obj.visual = shown ? 1 : 0;
      return;
    }
    this.tweens.push({ obj, kind: shown ? 'show' : 'hide', t: 0, dur: shown ? 0.3 : 0.16 });
  }

  /** A sound of the current step, coming from the prop being worked (hand-held props sound at the ear). */
  sound(name: string): void {
    const target = this.anchor === 'world' ? this.primaryTarget() : null;
    this.ctx.sound(name, target ? (target.collider ?? target.object).getWorldPosition(new THREE.Vector3()) : undefined);
  }

  burst(world: THREE.Vector3, kind: 'sparkle' | 'steam' = 'sparkle', count = 10): void {
    this.ctx.burst(world, kind, count);
  }

  tether(id: string | undefined): RigTether | undefined {
    const resolved = this.resolve(id);
    return resolved ? this.tethers.get(resolved) : undefined;
  }

  run(actions: readonly RigAction[] | undefined): void {
    this.runActions(actions);
  }

  // ---- runtime -----------------------------------------------------------

  private get list(): StepRuntime[] {
    return this.inFinale ? this.finale : this.steps;
  }

  private gateStep(): void {
    const step = this.list[this.stepIndex];
    const need = step?.cfg.requireWalk ?? 0;
    // Never ask for more walking than the road allows before the gate opens. (V24: a little short of it — the player
    // stops at the same place as the walk limit, give or take a rounding error, and D08's sixth blank waited for a
    // step the player could never take.)
    const limit = this.ctx.walkLimit() - WALK_SLACK;
    let gate = need > 0 ? Math.min(this.ctx.playerS() + need, limit) : -Infinity;
    const at = step?.cfg.requireS;
    if (at !== undefined) gate = Math.max(gate, Math.min(this.ctx.nodeStart + at, limit));
    this.walkGate = gate;
  }

  /** Start the current step: its own setup, then its `onBegin` actions. */
  private beginStep(): void {
    const step = this.list[this.stepIndex];
    if (!step) return;
    step.begin();
    this.runActions(step.cfg.onBegin);
    this.gateStep();
  }

  activate(): void {
    if (this.active) return;
    this.active = true;
    this.stepIndex = 0;
    this.stepDone = false;
    this.inFinale = this.steps.length === 0 && this.finale.length > 0;
    this.beginStep();
  }

  /** Waiting for the player to walk on before the next step. */
  get waitingForWalk(): boolean {
    return this.active && !this.done && this.wait <= 0 && this.ctx.playerS() < this.walkGate;
  }

  get currentStep(): StepRuntime | null {
    if (!this.active || this.done || this.wait > 0 || this.waitingForWalk) return null;
    return this.list[this.stepIndex] ?? null;
  }

  get grabbing(): boolean {
    return this.list[this.stepIndex]?.grabbing ?? false;
  }

  /** False while the current step only needs the button held (eating, sweeping): the mouse keeps looking around. */
  get capturesPointer(): boolean {
    return this.list[this.stepIndex]?.capturesPointer !== false;
  }

  /**
   * The current step has nothing to tell the player yet (no hint, see StepRuntime.quiet), or an unhurried pace is
   * leaving the last action's result to be seen first (no instruction, nor where to go next).
   */
  get quiet(): boolean {
    return this.active && !this.done && (this.list[this.stepIndex]?.quiet === true || this.time < this.hintQuietUntil);
  }

  /** The current step carries its object along the crosshair while the view turns (drags). */
  get followsView(): boolean {
    return this.list[this.stepIndex]?.followsView === true;
  }

  /** The object the current step acts on, when it can be used. */
  primaryTarget(): RigObject | null {
    const step = this.currentStep;
    if (!step) return null;
    const obj = this.get(step.cfg.target);
    if (!obj || !obj.shown || obj.visual < 0.2) return null;
    if (this.anchor !== 'world' && !this.anchorVisible) return null;
    return obj;
  }

  /**
   * The objects on the road the current step works with (world rigs only): its target, where a carried thing goes,
   * the choices offered, the piles to sweep. The way back in an unfinished memory opens only as far as these.
   */
  stepObjects(out: RigObject[] = []): RigObject[] {
    out.length = 0;
    const step = this.anchor === 'world' ? this.currentStep : null;
    if (!step) return out;
    const { target, to, options, piles } = step.cfg;
    for (const ref of [target, to, ...(options ?? []), ...(piles ?? [])]) {
      const obj = this.get(ref);
      if (obj && obj.shown && !out.includes(obj)) out.push(obj);
    }
    return out;
  }

  /** Distance from a world point to the current step's target (or the rig centre). */
  targetDistance(world: THREE.Vector3): number {
    const step = this.list[this.stepIndex];
    const obj = step ? this.get(step.cfg.target) : undefined;
    if (obj && obj.shown) return obj.object.getWorldPosition(_tw).distanceTo(world);
    return this.center.distanceTo(world);
  }

  /**
   * V32 (the user: "一开始的绳子没有距离的提醒，加一个靠近一些的提醒"): how many metres the eye at `eye` is short of
   * reaching the nearest thing the current step can be begun on (a press reaches `reach` metres to its pick volume),
   * 0 when a press could take it from here. Null when the step is not begun by a press on a thing in the world (a look,
   * a choice among several, a sweep, a thing in the hands or carried along with the player), or while a step is
   * worked, settling or waiting for a walk.
   */
  outOfReach(eye: THREE.Vector3, reach: number): number | null {
    if (this.anchor !== 'world' || this.settling) return null;
    const step = this.currentStep;
    if (!step || step.grabbing || !PRESSED_STEPS.has(step.cfg.type) || this.heldTarget()) return null;
    let nearest = Infinity;
    for (const obj of this.objects.values()) {
      if (!obj.shown || obj.visual <= 0.2 || this.unpickable.has(obj) || !step.accepts(obj)) continue;
      nearest = Math.min(nearest, pickDistance(obj.collider, eye));
    }
    return Number.isFinite(nearest) ? Math.max(0, nearest - reach) : null;
  }

  /** A step has just been finished and the next one has not begun (no hint for the finished step's target). */
  get settling(): boolean {
    return this.stepDone || this.wait > 0;
  }

  get cycles(): number {
    return Math.max(1, this.cfg.cycles ?? 1);
  }

  /**
   * Steps that move the memory on. A look (V21) does not: the scene holds still to be looked at (D14's room full of
   * meeting windows), so it is no less full while the player looks up.
   */
  private get units(): number {
    return this.cycles * this.steps.filter(counts).length + this.finale.filter(counts).length;
  }

  get progress(): number {
    if (this.done) return 1;
    const units = this.units;
    if (!this.active || units === 0) return 0;
    const cur = this.list[this.stepIndex];
    const within = cur && counts(cur) ? (this.stepDone ? 1 : cur.partial) : 0;
    const before = (list: readonly StepRuntime[], n: number) => list.slice(0, n).filter(counts).length;
    const perCycle = this.steps.filter(counts).length;
    let doneUnits: number;
    if (this.inFinale) doneUnits = this.cycles * perCycle + before(this.finale, this.stepIndex) + within;
    else if (this.newCycleNext || this.finaleNext) doneUnits = this.cycle * perCycle;
    else doneUnits = this.cycle * perCycle + before(this.steps, this.stepIndex) + within;
    return clamp(doneUnits / units, 0, 1);
  }

  colliders(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    if (this.anchor !== 'world' && !this.anchorVisible) return out;
    const step = this.currentStep;
    for (const obj of this.objects.values()) {
      if (!obj.shown || obj.visual <= 0.2 || this.unpickable.has(obj)) continue;
      // (something held up in the hands is in the way of nothing: only the step's own target there takes a press)
      if (this.held.has(obj) && !(step && step.accepts(obj))) continue;
      out.push(obj.collider);
    }
    return out;
  }

  /**
   * The current step's target when it is held in the hands: it moves with the view, so the crosshair may never rest on
   * it (a letter read in the hand); a press anywhere acts on it, as on a prop of a hand rig.
   */
  heldTarget(): RigObject | null {
    const obj = this.primaryTarget();
    return obj && this.held.has(obj) && !this.unpickable.has(obj) ? obj : null;
  }

  objectForCollider(object: THREE.Object3D): RigObject | undefined {
    const id = object.userData.rigId as string | undefined;
    return id ? this.objects.get(id) : undefined;
  }

  /**
   * Where a prop is on its way to (a person sent off who has not arrived yet, or is about to set out), in world
   * coordinates; null when it stays where it is.
   */
  destinationOf(obj: RigObject, out: THREE.Vector3): THREE.Vector3 | null {
    const local = (to: THREE.Vector3) => (obj.object.parent ? obj.object.parent.localToWorld(out.copy(to)) : out.copy(to));
    const tween = this.tweens.find((tw) => tw.kind === 'move' && tw.obj === obj && tw.to);
    if (tween?.to) return local(tween.to);
    for (const { action } of this.pending) {
      const move = action.move;
      if (!move || this.get(move.id) !== obj) continue;
      const goal = move.toward ? this.get(move.toward) : undefined;
      if (goal) return local(goal.homePos);
      if (move.to) return local(this.rigPosition(move.to[0] ?? 0, move.to[1] ?? 0, move.to[2] ?? 0, new THREE.Vector3()));
    }
    return null;
  }

  setHover(obj: RigObject | null): void {
    this.hovered = obj;
  }

  isTarget(obj: RigObject): boolean {
    const step = this.currentStep;
    return Boolean(step && step.accepts(obj));
  }

  pointerDown(obj: RigObject, ray: THREE.Ray | null, fromVR = false): PointerResult {
    const step = this.currentStep;
    if (!step) return 'reject';
    const result = step.pointerDown(obj, ray, fromVR);
    if (result === 'reject') {
      this.tweens.push({ obj, kind: 'pulse', t: 0, dur: 0.22 });
      this.ctx.sound('nope');
      this.noteOutOfTurn(obj);
    } else if (result === 'click') {
      this.tweens.push({ obj, kind: 'squash', t: 0, dur: 0.26 });
    }
    return result;
  }

  /**
   * A press on what a later step works (the second lamp's cord while the first lamp is dark): the hint says, for a few
   * seconds, what has to come first (the later step's `orderHint`, or a word for the step that is waiting).
   */
  private noteOutOfTurn(obj: RigObject): void {
    const current = this.list[this.stepIndex];
    if (!current || current.accepts(obj)) return;
    const later = this.list.slice(this.stepIndex + 1).find((s) => this.resolve(s.cfg.target) === obj.id);
    if (!later) return;
    this.orderNote = later.cfg.orderHint ?? hint('order', '先完成前面的任务吧：{hint}', { hint: tr(current.cfg.hintShort ?? current.cfg.hint) });
    this.orderNoteUntil = this.time + 3.4;
  }

  /** The note about a press out of turn, and until when (rig clock) it shows. */
  private orderNote: string | null = null;
  private orderNoteUntil = 0;

  drag(dx: number, dy: number, ray: THREE.Ray | null): void {
    this.list[this.stepIndex]?.drag(dx, dy, ray);
  }

  /** Work the current step with the wheel or Q / E (no pointing needed). Returns false when it cannot be nudged. */
  nudge(amount: number): boolean {
    const step = this.currentStep;
    if (!step?.nudge || step.complete) return false;
    step.nudge(amount);
    return true;
  }

  /** What the on-screen prompt for the current step should show: where the prop is and which way to move. */
  gesture(out: { world: THREE.Vector3; axis: THREE.Vector3; type: string; hasAxis: boolean; grabbing: boolean }): boolean {
    const step = this.currentStep;
    const obj = this.primaryTarget();
    if (!step || !obj) return false;
    obj.object.getWorldPosition(out.world);
    out.type = step.cfg.type;
    out.hasAxis = step.gestureAxis?.(out.axis) ?? false;
    out.grabbing = step.grabbing;
    return true;
  }

  pointerUp(): void {
    this.list[this.stepIndex]?.pointerUp();
  }

  /**
   * Guidance while the player is far from the current target: the walk hint
   * while a step waits for walking (e.g. "walk out of the dorm door"), else the
   * step's own approach hint. Null falls back to the interaction's approachHint.
   */
  approachText(): string | null {
    if (!this.active || this.done) return null;
    const step = this.list[this.stepIndex];
    if (!step) return null;
    if (this.waitingForWalk) return step.cfg.walkHint ?? hint('walkWait', '继续往前走');
    return step.cfg.approachHint ?? null;
  }

  hintText(): string | null {
    if (!this.active || this.done) return null;
    const step = this.list[this.stepIndex];
    if (!step) return null;
    if (this.orderNote && this.time < this.orderNoteUntil) return this.orderNote;
    if (this.waitingForWalk) return step.cfg.walkHint ?? hint('walkWait', '继续往前走');
    if (this.wait > 0 || this.time < this.hintQuietUntil) return null;
    const live = step.hintText?.();
    if (live) return live;
    if (!this.inFinale) {
      const prof = this.cfg.proficiency ?? (this.pace ? { short: this.pace.hintsShort, hide: this.pace.hintsHide } : undefined);
      if (prof?.hide !== undefined && this.cycle >= prof.hide) return null;
      if (prof?.short !== undefined && this.cycle >= prof.short) return step.cfg.hintShort ?? step.cfg.hint;
    }
    return step.cfg.hint;
  }

  private exec(action: RigAction): void {
    const obj = (id?: string) => this.get(id);
    if (action.show) { const o = obj(action.show); if (o) { o.morph = 1; this.setShown(o, true); this.speak(o, true); } }
    if (action.hide) { const o = obj(action.hide); if (o) { this.setShown(o, false); this.speak(o, false); } }
    if (action.reset) { const o = obj(action.reset); if (o) this.returnHome(o); }
    if (action.squash) { const o = obj(action.squash); if (o) this.tweens.push({ obj: o, kind: 'squash', t: 0, dur: 0.28 }); }
    if (action.pulse) { const o = obj(action.pulse); if (o) this.tweens.push({ obj: o, kind: 'pulse', t: 0, dur: 0.25 }); }
    if (action.deposit) this.deposit(this.resolve(action.deposit.from) ?? '', this.resolve(action.deposit.into) ?? '', action.deposit.sound);
    if (action.morph) {
      const o = obj(action.morph.id);
      if (o) this.tweens.push({ obj: o, kind: 'morph', t: 0, dur: action.morph.duration ?? 0.35, a: o.morph, b: action.morph.to });
    }
    if (action.move) {
      const o = obj(action.move.id);
      const goal = action.move.toward ? obj(action.move.toward) : undefined;
      // a person sent on their way (helped, following the work) goes with a word and a smile
      if (o && action.move.walk) figureExpress(o.object, 'happy', { seconds: 4, talk: 0.9 });
      if (o && (goal || action.move.to)) {
        const [s, x, h] = action.move.to ?? [0, 0, 0];
        const to = goal ? goal.homePos.clone() : this.rigPosition(s ?? 0, x ?? 0, h ?? 0, new THREE.Vector3());
        this.tweens.push({ obj: o, kind: 'move', t: 0, dur: action.move.duration ?? 1, from: o.object.position.clone(), to, arc: action.move.arc, arcAxis: this.arcAxis(to), walk: action.move.walk });
      }
    }
    if (action.turn) {
      const o = obj(action.turn.id);
      // a person turned toward where the player pointed: thanks, a smile and a nod
      if (o && (action.turn.axis ?? 'y') === 'y') figureExpress(o.object, 'happy', { seconds: 5, talk: 1.1, nod: true });
      if (o) {
        const axis = action.turn.axis ?? 'y';
        const cur = axis === 'x' ? o.tilt : axis === 'z' ? o.roll : o.spin;
        this.tweens.push({ obj: o, kind: 'turn', t: 0, dur: action.turn.duration ?? 0.6, a: cur, b: cur + action.turn.by * DEG, axis });
      }
    }
    if (action.burst) {
      const o = obj(action.burst.id);
      if (o) this.ctx.burst(o.object.getWorldPosition(new THREE.Vector3()), action.burst.kind ?? 'sparkle', action.burst.count ?? 12);
    }
    if (action.tighten) {
      const tether = this.tethers.get(this.resolve(action.tighten.id) ?? '');
      if (tether) {
        tether.from = tether.sag;
        tether.to = action.tighten.sag ?? tether.tight;
        tether.t = 0;
        tether.dur = Math.max(0.01, action.tighten.duration ?? 0.4);
      }
    }
    if (action.hold) { const o = obj(action.hold.id); if (o) this.hold(o, action.hold); }
    if (action.stow) { const o = obj(action.stow.id); if (o) this.stow(o, obj(action.stow.into), action.stow.duration ?? 0.45); }
    if (action.drop) { const o = obj(action.drop); if (o) this.fadeOut(o, 0.35, () => this.release(o)); }
    if (action.swap) {
      const from = obj(action.swap.from);
      const to = obj(action.swap.to);
      if (from && to) {
        this.setShown(from, false, true);
        to.morph = 1;
        this.setShown(to, true, true);
        this.tweens.push({ obj: to, kind: 'squash', t: 0, dur: 0.3 });
      }
    }
    if (action.text) this.ctx.textEvent(action.text);
    if (action.sound) this.sound(action.sound);
  }

  /**
   * A mark with words over a person (a lost freshman's question) is that person speaking: shown, they ask it with a
   * worried brow and a moving mouth; hidden, the worry goes (see figureExpress).
   */
  private speak(mark: RigObject, shown: boolean): void {
    if (!mark.cfg.label) return;
    for (const o of this.objects.values()) {
      if (o === mark || Math.abs((o.cfg.s ?? 0) - (mark.cfg.s ?? 0)) > 0.6 || Math.abs((o.cfg.x ?? 0) - (mark.cfg.x ?? 0)) > 0.6) continue;
      figureExpress(o.object, shown ? 'worried' : 'neutral', shown ? { seconds: 600, talk: 1.6 } : { seconds: 0 });
    }
  }

  private runActions(actions: readonly RigAction[] | undefined): void {
    for (const raw of actions ?? []) {
      const action = this.bind(raw);
      if ((action.delay ?? 0) > 0) this.pending.push({ t: action.delay ?? 0, action });
      else this.exec(action);
    }
  }

  /**
   * An action with its `{cycle}` / `{prev}` placeholders (ids, text events) bound to the cycle it is run in: one
   * that waits (`delay`) still acts on that cycle's props, and the line it triggers is that cycle's.
   */
  private bind(action: RigAction): RigAction {
    const json = JSON.stringify(action);
    if (!json.includes('{cycle}') && !json.includes('{prev}')) return action;
    const cycle = Math.min(this.cycle, this.cycles - 1);
    return JSON.parse(json.replace(/\{cycle\}/g, String(cycle)).replace(/\{prev\}/g, String(cycle - 1))) as RigAction;
  }

  /** Whatever is held in the hands is put away (the data takes the view): it fades out of them. */
  letGo(): void {
    for (const obj of this.held) {
      if (obj.shown) this.fadeOut(obj, 0.4, () => this.release(obj));
    }
  }

  /** Put a copy of `from` into the next slot of `into` (a bun into the steamer, a book into a suitcase). */
  private deposit(fromId: string, intoId: string, sound = 'plop'): void {
    const from = this.objects.get(fromId);
    const into = this.objects.get(intoId);
    if (!from || !into) return;
    const parent = into.object.parent ?? this.root;
    const slots = this.ctx.registry.def(into.cfg.asset)?.slots ?? [[0, 0.05, 0, 1]];
    const k = this.depositCount.get(intoId) ?? 0;
    this.depositCount.set(intoId, k + 1);
    const slot = slots[k % slots.length] ?? [0, 0.05, 0, 1];
    const layer = Math.floor(k / slots.length);
    into.object.updateMatrixWorld(true);
    const target = into.object.localToWorld(new THREE.Vector3(slot[0] ?? 0, (slot[1] ?? 0) + layer * 0.12, slot[2] ?? 0));
    parent.worldToLocal(target);
    const copy = this.ctx.registry.create(from.cfg.asset, { color: from.cfg.color, castShadow: false });
    copy.quaternion.copy(into.object.quaternion);
    copy.scale.setScalar((slot[3] ?? 1) * from.baseScale.x);
    const start = parent.worldToLocal(from.object.getWorldPosition(new THREE.Vector3()));
    copy.position.copy(start);
    parent.add(copy);
    this.deposits.push(copy);
    // Once in, it goes wherever the container goes (shut and carried off, or made room for).
    const land = (): void => {
      this.sound(sound);
      if (into.visual > 0.5) into.object.attach(copy);
    };
    this.tweens.push({ obj: null, kind: 'move', t: 0, dur: 0.45, from: start, to: target, arc: 0.35, arcAxis: this.arcAxis(target), target: copy, onDone: land });
  }

  // ---- in the hands --------------------------------------------------------

  /** The hands at the eyes this frame: what they hold keeps its place in the view. */
  private placeHand(): void {
    const camera = this.camera;
    camera.updateMatrixWorld();
    this.hand.position.setFromMatrixPosition(camera.matrixWorld);
    this.hand.quaternion.setFromRotationMatrix(_m.extractRotation(camera.matrixWorld));
    this.hand.updateMatrixWorld(true);
  }

  /** Held things follow the view; the hands leave the overlay once nothing is held. */
  private updateHand(): void {
    if (this.held.size === 0) {
      this.hand.parent?.remove(this.hand);
      return;
    }
    if (!this.hand.parent) this.ctx.handScene.add(this.hand);
    this.placeHand();
  }

  private stopTweens(obj: RigObject, ...kinds: TweenKind[]): void {
    for (let i = this.tweens.length - 1; i >= 0; i--) {
      const tw = this.tweens[i]!;
      if (tw.obj === obj && kinds.includes(tw.kind)) this.tweens.splice(i, 1);
    }
  }

  /**
   * Put an object under another parent just where it is (its turn kept as its pose), to travel on from there: into
   * the hands, or out of them into the world. Returns the pose it starts from.
   */
  private reparent(obj: RigObject, parent: THREE.Object3D): THREE.Quaternion {
    const node = obj.object;
    node.updateMatrixWorld(true);
    const at = node.getWorldPosition(new THREE.Vector3());
    const turn = node.getWorldQuaternion(new THREE.Quaternion());
    parent.add(node);
    parent.updateMatrixWorld(true);
    node.position.copy(parent.worldToLocal(at));
    obj.spin = 0;
    obj.tilt = 0;
    obj.roll = 0;
    obj.pose = parent.getWorldQuaternion(_qw).invert().multiply(turn);
    return obj.pose.clone();
  }

  /** Take an object into the hands, or move it to another spot there (RigAction `hold`). */
  private hold(obj: RigObject, cfg: NonNullable<RigAction['hold']>): void {
    this.placeHand();
    if (!this.hand.parent) this.ctx.handScene.add(this.hand);
    const qa = this.reparent(obj, this.hand);
    this.held.add(obj);
    const n = Math.min(this.cycle, this.cycles - 1);
    const sp = cfg.spread ?? [];
    const [s, x, h] = cfg.at;
    const to = new THREE.Vector3((x ?? 0) + (sp[1] ?? 0) * n, (h ?? 0) + (sp[2] ?? 0) * n, -((s ?? 0.6) + (sp[0] ?? 0) * n));
    const r = cfg.rot ?? [];
    _eView.set((r[0] ?? 0) * DEG, (r[1] ?? 0) * DEG, (r[2] ?? 0) * DEG);
    // (the spread's turn is around the line of sight, whatever the model's own axes)
    const qb = new THREE.Quaternion().setFromAxisAngle(_zAxis, (sp[3] ?? 0) * n * DEG).multiply(_qr.setFromEuler(_eView));
    const dur = cfg.duration ?? 0.5;
    this.stopTweens(obj, 'move', 'pose');
    if (dur < 0.03) {
      // (at once: something else may go to it in the same moment)
      obj.object.position.copy(to);
      obj.pose = qb;
      obj.heldScale = cfg.scale ?? 1;
    } else {
      this.tweens.push({ obj, kind: 'move', t: 0, dur, from: obj.object.position.clone(), to });
      this.tweens.push({ obj, kind: 'pose', t: 0, dur, qa, qb, a: obj.heldScale, b: cfg.scale ?? 1 });
    }
    if (cfg.pick === false) this.unpickable.add(obj);
    else this.unpickable.delete(obj);
  }

  /** Put a held object down: into `into` (where it is hidden) or back to its own place (RigAction `stow`). */
  private stow(obj: RigObject, into: RigObject | undefined, duration: number): void {
    // (into something that is held too: it stays in the hands on the way)
    const inHand = Boolean(into && this.held.has(into));
    if (inHand) this.placeHand();
    const qa = this.reparent(obj, inHand ? this.hand : this.root);
    if (!inHand) this.held.delete(obj);
    this.unpickable.delete(obj);
    const to = into ? into.object.position.clone() : obj.homePos.clone();
    const qb = into ? into.object.quaternion.clone() : obj.homeQuat.clone();
    const dur = Math.max(0.01, duration);
    this.stopTweens(obj, 'move', 'pose');
    this.tweens.push({ obj, kind: 'move', t: 0, dur, from: obj.object.position.clone(), to, arc: inHand ? undefined : 0.12, arcAxis: inHand ? undefined : this.arcAxis(to) });
    this.tweens.push({
      obj, kind: 'pose', t: 0, dur, qa, qb, a: obj.heldScale, b: into ? obj.heldScale * 0.85 : 1,
      onDone: () => {
        if (!into) {
          obj.pose = null;
          obj.heldScale = 1;
          return;
        }
        this.tweens.push({ obj: into, kind: 'squash', t: 0, dur: 0.24 });
        this.fadeOut(obj, 0.14, () => this.release(obj));
      },
    });
  }

  /** Shrink an object away, then run `then`. */
  private fadeOut(obj: RigObject, duration: number, then: () => void): void {
    obj.shown = false;
    this.stopTweens(obj, 'show', 'hide');
    this.tweens.push({ obj, kind: 'hide', t: 0, dur: duration, onDone: then });
  }

  /** Back in its own place in the world (hidden or not), no longer in the hands. */
  private release(obj: RigObject): void {
    if (this.held.delete(obj)) this.root.add(obj.object);
    this.unpickable.delete(obj);
    this.stopTweens(obj, 'move', 'pose');
    obj.object.position.copy(obj.homePos);
    obj.pose = null;
    obj.heldScale = 1;
  }

  private resetCycle(): void {
    for (const obj of this.objects.values()) {
      // (what was taken into the hands stays there: letters read one after another)
      if (!this.resettable.has(obj.id) || this.held.has(obj)) continue;
      obj.object.position.copy(obj.homePos);
      obj.spin = 0;
      obj.tilt = 0;
      obj.roll = 0;
      obj.morph = 1;
      obj.squash = 0;
      if (obj.initiallyVisible) {
        if (!obj.shown || obj.visual < 0.99) this.setShown(obj, true);
      } else {
        this.setShown(obj, false, true);
      }
    }
  }

  private advance(): void {
    if (this.finaleNext) {
      this.finaleNext = false;
      this.inFinale = true;
      this.stepIndex = 0;
    } else if (this.newCycleNext) {
      this.newCycleNext = false;
      this.resetCycle();
      this.stepIndex = 0;
    } else {
      this.stepIndex++;
    }
    this.stepDone = false;
    this.beginStep();
  }

  /** `during` morphs follow the step's partial progress: shrink one object, grow another (any step type). */
  private applyDuring(step: StepRuntime): void {
    const during = step.cfg.during;
    if (!during || during.length === 0) return;
    const k = step.partial;
    for (const d of during) {
      if (d.shrink) {
        const obj = this.get(d.shrink);
        if (obj) obj.morph = lerp(1, d.to ?? 0.4, k);
      }
      if (d.grow) {
        const obj = this.get(d.grow);
        if (obj) {
          if (!obj.shown && k > 0.001) this.setShown(obj, true, true);
          obj.morph = Math.max(0.001, easeOutCubic(k));
        }
      }
    }
  }

  private finish(): void {
    this.done = true;
    this.runActions(this.cfg.completeActions);
  }

  update(dt: number): void {
    this.time += dt;
    this.frameDt = dt;
    this.updateAnchor(dt);
    this.updateHand();
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const p = this.pending[i]!;
      p.t -= dt;
      if (p.t <= 0) {
        this.pending.splice(i, 1);
        this.exec(p.action);
      }
    }
    this.updateTweens(dt);
    for (const tether of this.tethers.values()) {
      if (tether.t >= tether.dur) continue;
      tether.t = Math.min(tether.dur, tether.t + dt);
      tether.sag = lerp(tether.from, tether.to, easeOutCubic(tether.t / tether.dur));
    }

    if (this.active && !this.done) {
      if (this.wait > 0) {
        this.wait -= dt;
        if (this.wait <= 0) {
          this.wait = 0;
          this.advance();
        }
      } else {
        const step = this.list[this.stepIndex];
        if (step) {
          step.update(dt);
          if (!this.stepDone) this.applyDuring(step);
          if (step.complete && !this.stepDone) {
            this.stepDone = true;
            this.runActions(step.cfg.onComplete);
            this.ctx.onStep(this.cycle, this.stepIndex);
            const last = this.stepIndex >= this.list.length - 1;
            // An unhurried pace leaves the action's result to be seen before the next instruction comes up.
            const tempo = this.pace?.tempo ?? 1;
            if (tempo < 1) this.hintQuietUntil = this.time + (1 / tempo - 1) * 6;
            if (this.inFinale) {
              if (last) this.finish();
              else this.wait = this.pause(0.2);
            } else if (last) {
              this.cycle++;
              this.ctx.onCycle(this.cycle, this.cycles);
              if (this.cycle >= this.cycles) {
                if (this.finale.length > 0) {
                  this.wait = this.pause(0.6);
                  this.finaleNext = true;
                } else {
                  this.finish();
                }
              } else {
                this.wait = this.pause(0.6);
                this.newCycleNext = true;
              }
            } else {
              this.wait = this.pause(0.16);
            }
          }
        } else if (this.list.length === 0) {
          this.finish();
        }
      }
    }
    for (const step of this.steps) step.animate?.(dt);
    for (const step of this.finale) step.animate?.(dt);
    this.commit();
  }

  private updateTweens(dt: number): void {
    for (let i = this.tweens.length - 1; i >= 0; i--) {
      const tw = this.tweens[i]!;
      tw.t += dt;
      const k = clamp(tw.t / tw.dur, 0, 1);
      const o = tw.obj;
      switch (tw.kind) {
        case 'show': if (o) o.visual = easeOutBack(k, 2); break;
        case 'hide': if (o) o.visual = 1 - k; break;
        case 'squash': if (o) o.squash = Math.sin(k * Math.PI); break;
        case 'pulse': if (o) o.visual = 1 + Math.sin(k * Math.PI) * 0.16; break;
        case 'morph': if (o) o.morph = lerp(tw.a ?? 1, tw.b ?? 1, easeInOutCubic(k)); break;
        case 'pose': {
          if (o && tw.qa && tw.qb) {
            const e = easeInOutCubic(k);
            (o.pose ??= new THREE.Quaternion()).slerpQuaternions(tw.qa, tw.qb, e);
            o.heldScale = lerp(tw.a ?? 1, tw.b ?? 1, e);
          }
          break;
        }
        case 'turn': {
          if (o) {
            const v = lerp(tw.a ?? 0, tw.b ?? 0, easeInOutCubic(k));
            if (tw.axis === 'x') o.tilt = v;
            else if (tw.axis === 'z') o.roll = v;
            else o.spin = v;
          }
          break;
        }
        case 'move': {
          const node = tw.target ?? o?.object;
          if (node && tw.from && tw.to) {
            const e = tw.walk ? k : easeInOutCubic(k);
            node.position.lerpVectors(tw.from, tw.to, e);
            if (tw.arc && tw.arcAxis) node.position.addScaledVector(tw.arcAxis, Math.sin(k * Math.PI) * tw.arc);
            // (a person walks on its own legs: FigureMotion; anything else hops along)
            if (tw.walk && tw.arcAxis && !node.userData.figure) node.position.addScaledVector(tw.arcAxis, Math.abs(Math.sin(tw.t * 9)) * 0.06);
          }
          break;
        }
      }
      if (k >= 1) {
        this.tweens.splice(i, 1);
        if (tw.kind === 'hide' && o) o.visual = 0;
        if (tw.kind === 'pulse' && o) o.visual = 1;
        if (tw.kind === 'squash' && o) o.squash = 0;
        tw.onDone?.();
      }
    }
  }

  private commit(): void {
    const step = this.currentStep;
    const worked = this.active && !this.done ? this.list[this.stepIndex] : undefined;
    const beacon = this.litBeacons(step, _lit);
    for (const obj of this.objects.values()) {
      const visible = obj.shown || obj.visual > 0.001;
      obj.object.visible = visible && obj.visual > 0.001;
      const v = Math.max(0.0001, obj.visual * obj.morph * obj.heldScale);
      obj.object.scale.set(
        obj.baseScale.x * v * (1 + obj.squash * 0.35),
        obj.baseScale.y * v * (1 - obj.squash * 0.55),
        obj.baseScale.z * v * (1 + obj.squash * 0.35),
      );
      obj.object.quaternion.copy(obj.pose ?? obj.homeQuat);
      if (obj.spin) obj.object.quaternion.multiply(_qy.setFromAxisAngle(_yAxis, obj.spin));
      if (obj.tilt) obj.object.quaternion.multiply(_qx.setFromAxisAngle(_xAxis, obj.tilt));
      if (obj.roll) obj.object.quaternion.multiply(_qz.setFromAxisAngle(_zAxis, obj.roll));
      const target = step ? step.accepts(obj) : false;
      let want = target ? (this.hovered === obj ? 0.85 : 0.32 + 0.22 * Math.sin(this.time * 4.2)) : (this.hovered === obj ? 0.18 : 0);
      // Something held up to the eyes only shimmers (a letter stays readable).
      if (this.held.has(obj)) want = Math.min(want, 0.13 + 0.07 * Math.sin(this.time * 3.2));
      if (worked?.glowOf) want = Math.max(want, worked.glowOf(obj));
      if (_lit.has(obj.id)) want = Math.max(want, beacon);
      obj.highlight = lerp(obj.highlight, want, 0.25);
      for (const mat of obj.materials) {
        const base = mat.userData.baseEmissive as THREE.Color | undefined;
        const baseI = (mat.userData.baseEmissiveIntensity as number | undefined) ?? 0;
        if (!base) continue;
        if (obj.highlight > 0.005) {
          mat.emissive.copy(base).lerp(HIGHLIGHT, clamp(obj.highlight * 1.4, 0, 1));
          // (on top of a part's own glow: a lit arrow still blinks)
          mat.emissiveIntensity = baseI + obj.highlight * 0.9;
        } else {
          mat.emissive.copy(base);
          mat.emissiveIntensity = baseI;
        }
      }
    }
    this.commitHalos(beacon);
    // The scene's own objects among the beacons (a building down the road) glow through the node.
    if (this.ctx.beacon) {
      for (const [ref, glow] of this.sceneBeacons) {
        const goal = _lit.has(ref) ? beacon : 0;
        if (goal === 0 && glow === 0) continue;
        const next = Math.abs(goal - glow) < 0.004 ? goal : damp(glow, goal, 12, this.frameDt);
        this.sceneBeacons.set(ref, next);
        this.ctx.beacon(ref, next);
      }
    }
    this.commitTethers();
    if (this.anchor !== 'world') this.root.updateMatrixWorld(true);
  }

  /** Size of a rig object's pick volume (radius), for the light around it. */
  private pickRadius(obj: RigObject): number {
    const c = obj.cfg.collider ?? this.ctx.registry.collider(obj.cfg.asset);
    if (!c) return 0.16;
    if (c.type === 'box') return Math.max(...(c.size ?? [0.3, 0.3, 0.3])) / 2;
    return c.radius ?? 0.16;
  }

  /**
   * The small props among the lit beacons (a key box, a hook, a suitcase: not a lit arrow on the ground, nor anything
   * in the hands) glow softly around them, blinking with the beacon, a little toward the eye so the prop is in it.
   */
  private commitHalos(level: number): void {
    if (this.anchor !== 'world') return;
    for (const obj of this.objects.values()) {
      const r = this.pickRadius(obj);
      const lit = _lit.has(obj.id) && obj.shown && obj.visual > 0.5 && !this.held.has(obj) && r >= 0.05 && r <= 0.7;
      let h = this.halos.get(obj);
      if (!lit && !h) continue;
      if (!h) {
        const material = new THREE.SpriteMaterial({ map: halo(), color: HIGHLIGHT, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 });
        const sprite = new THREE.Sprite(material);
        sprite.name = `beacon-halo:${obj.id}`;
        sprite.renderOrder = 6;
        this.root.add(sprite);
        h = { sprite, level: 0 };
        this.halos.set(obj, h);
      }
      h.level = damp(h.level, lit ? level : 0, 16, this.frameDt);
      if (h.level < 0.004) h.level = 0;
      h.sprite.visible = h.level > 0;
      if (!h.sprite.visible) continue;
      (obj.collider ?? obj.object).getWorldPosition(_tw);
      this.camera.getWorldPosition(_tu).sub(_tw).normalize();
      h.sprite.position.copy(_tw).addScaledVector(_tu, r * 0.8);
      this.root.worldToLocal(h.sprite.position);
      h.sprite.scale.setScalar(Math.max(0.45, r * 3.4));
      h.sprite.material.opacity = Math.min(1, h.level * 1.15);
    }
  }

  /** The beacons lit now (resolved ids into `out`) and how brightly (see InteractionStepConfig.beacons). */
  private litBeacons(step: StepRuntime | null, out: Set<string>): number {
    out.clear();
    if (!step) return 0;
    for (const ref of step.cfg.beacons ?? []) {
      const id = this.resolve(ref);
      if (id) out.add(id);
    }
    // (where a carried thing goes blinks while it is carried)
    if (step.cfg.type === 'drag' && step.grabbing) {
      const to = this.resolve(step.cfg.to);
      if (to) out.add(to);
    }
    return out.size > 0 ? beaconGlow(this.time, step.grabbing, step.partial) : 0;
  }

  private buildTether(obj: RigObject): void {
    const cfg = obj.cfg.tether!;
    const [s, x, h] = cfg.from;
    this.ropeMat ??= ropeMaterial();
    const rope = new RopeLine(this.ropeMat);
    this.root.add(rope.mesh);
    const loose = cfg.sag ?? 0.12;
    let tail: RopeLine | null = null;
    if (cfg.via) {
      tail = new RopeLine(this.ropeMat);
      this.root.add(tail.mesh);
    }
    const [vs, vx, vh] = cfg.via ?? [];
    this.tethers.set(obj.id, {
      obj,
      rope,
      tail,
      anchor: this.rigPosition(s ?? 0, x ?? 0, h ?? 0, new THREE.Vector3()),
      via: cfg.via ? this.rigPosition(vs ?? 0, vx ?? 0, vh ?? 0, new THREE.Vector3()) : null,
      loose,
      tight: cfg.tight ?? 0.05,
      sag: loose,
      tailSag: 0.02,
      from: loose,
      to: loose,
      t: 1,
      dur: 1,
    });
  }

  /** Ropes run from their fixed end (over their support) to wherever their object is now (in the hand, tied off). */
  private commitTethers(): void {
    for (const tether of this.tethers.values()) {
      const { obj, rope, tail, via } = tether;
      rope.mesh.visible = obj.object.visible;
      if (tail) tail.mesh.visible = obj.object.visible;
      if (!rope.mesh.visible) continue;
      const end = via ?? obj.object.position;
      // World rigs sit on the planet: the rope sags toward its centre. Anchored rigs use the rig's up.
      if (this.anchor === 'world') _tu.copy(tether.anchor).add(end).normalize();
      else _tu.copy(_yAxis);
      rope.set(tether.anchor, end, _tu, tether.sag);
      if (tail && via) {
        if (this.anchor === 'world') _tu.copy(via).add(obj.object.position).normalize();
        tail.set(via, obj.object.position, _tu, tether.tailSag);
      }
    }
  }

  /** The tether hanging from a rig object, if it has one (things hang on it). */
  tetherOf(id: string): RopeLine | null {
    return this.tethers.get(id)?.rope ?? null;
  }

  /** Clear deposits and restore the rig (node reset / dev jump). */
  reset(): void {
    for (const copy of this.deposits) {
      copy.parent?.remove(copy);
      disposeObject(copy);
    }
    this.deposits.length = 0;
    this.depositCount.clear();
    this.tweens.length = 0;
    this.pending.length = 0;
    this.cycle = 0;
    this.stepIndex = 0;
    this.done = false;
    this.active = false;
    this.inFinale = false;
    this.wait = 0;
    this.hintQuietUntil = 0;
    this.stepDone = false;
    this.newCycleNext = false;
    this.finaleNext = false;
    this.walkGate = -Infinity;
    for (const step of [...this.steps, ...this.finale]) step.dispose?.();
    for (const h of this.halos.values()) {
      h.sprite.parent?.remove(h.sprite);
      h.sprite.material.dispose();
    }
    this.halos.clear();
    for (const obj of [...this.held]) this.release(obj);
    this.unpickable.clear();
    this.hand.parent?.remove(this.hand);
    for (const [ref, glow] of this.sceneBeacons) {
      if (glow === 0) continue;
      this.sceneBeacons.set(ref, 0);
      this.ctx.beacon?.(ref, 0);
    }
    for (const tether of this.tethers.values()) {
      tether.sag = tether.from = tether.to = tether.loose;
      tether.tailSag = 0.02;
      tether.t = tether.dur;
    }
    for (const obj of this.objects.values()) {
      obj.pose = null;
      obj.heldScale = 1;
      obj.object.position.copy(obj.homePos);
      obj.spin = 0;
      obj.tilt = 0;
      obj.roll = 0;
      obj.morph = 1;
      obj.squash = 0;
      obj.shown = obj.initiallyVisible;
      obj.visual = obj.initiallyVisible ? 1 : 0;
    }
  }

  dispose(): void {
    this.reset();
    for (const tether of this.tethers.values()) {
      tether.rope.dispose();
      tether.tail?.dispose();
    }
    this.tethers.clear();
    this.ropeMat?.dispose();
    for (const obj of this.objects.values()) {
      obj.collider.geometry.dispose();
      (obj.collider.material as THREE.Material).dispose();
      disposeObject(obj.object);
    }
    this.objects.clear();
    this.root.parent?.remove(this.root);
    this.root.clear();
  }
}
