import type * as THREE from 'three';
import type { AnchorKind, InteractionStepConfig, PlacedObjectConfig, RigAction } from '../core/Config';

/** An interactive prop. The collider is a separate invisible pick volume so art can change freely. */
export interface RigObject {
  readonly id: string;
  readonly cfg: PlacedObjectConfig;
  readonly object: THREE.Group;
  readonly collider: THREE.Mesh;
  /** Home position in the object's parent space. */
  readonly homePos: THREE.Vector3;
  readonly homeQuat: THREE.Quaternion;
  readonly baseScale: THREE.Vector3;
  readonly initiallyVisible: boolean;
  readonly materials: THREE.MeshStandardMaterial[];
  shown: boolean;
  /** 0..1 pop-in/out multiplier. */
  visual: number;
  /** Morph multiplier driven by steps and actions. */
  morph: number;
  squash: number;
  /** Local rotations (radians) around Y, X and Z, applied after the home orientation. */
  spin: number;
  tilt: number;
  roll: number;
  highlight: number;
  /** Walking bob while an NPC moves. */
  bob: number;
  /** Orientation set by a step that holds the object (a broom in the hand), used instead of the home pose. */
  pose: THREE.Quaternion | null;
  /** Size while held in front of the eyes (RigAction `hold`), 1 otherwise. */
  heldScale: number;
}

export type PointerResult = 'grab' | 'click' | 'reject';

export interface StepRuntime {
  readonly cfg: InteractionStepConfig;
  readonly partial: number;
  readonly complete: boolean;
  readonly grabbing: boolean;
  /** False when the step only needs the button held, so mouse motion keeps looking around. */
  readonly capturesPointer?: boolean;
  /**
   * With the pointer locked, the held object follows the crosshair while the mouse keeps turning the view
   * (carry it by looking where it goes); otherwise mouse motion works the object with the view held still.
   */
  readonly followsView?: boolean;
  begin(): void;
  accepts(obj: RigObject): boolean;
  pointerDown(obj: RigObject, ray: THREE.Ray | null, fromVR?: boolean): PointerResult;
  drag(dx: number, dy: number, ray: THREE.Ray | null): void;
  pointerUp(): void;
  update(dt: number): void;
  /** Visual-only animation, run every frame even when the step is not current. */
  animate?(dt: number): void;
  /**
   * Work the step without pointing at anything: mouse-wheel notches or Q / E held
   * (signed; slides use the magnitude). Used by hand-held props, which the crosshair can never reach.
   */
  nudge?(amount: number): void;
  /** World-space direction the gesture moves the object (slides), for the on-screen prompt. */
  gestureAxis?(out: THREE.Vector3): boolean;
  /** Hint that changes while the step is worked (e.g. how many leaf piles are left); null keeps the configured one. */
  hintText?(): string | null;
  /** Nothing to tell the player yet (no hint): the scene shows what has happened first. */
  readonly quiet?: boolean;
  /** Glow of a rig object other than the target (where a carried thing goes, as it comes near), 0..1. */
  glowOf?(obj: RigObject): number;
  dispose?(): void;
}

/** A rope tied to a rig object (PlacedObjectConfig.tether), for a step that works the rope itself. */
export interface RigTether {
  /** Its fixed end and the support it runs over on the way to the object (rig parent space). */
  readonly anchor: THREE.Vector3;
  readonly via: THREE.Vector3 | null;
  /** Its configured sag hanging loose and pulled tight. */
  readonly loose: number;
  readonly tight: number;
  /** Sag of the line (to the support, or to the object), and of the tail from the support to the object. */
  sag: number;
  tailSag: number;
}

/** Services a step needs from its rig. */
export interface RigHost {
  get(id: string | undefined): RigObject | undefined;
  /** Replace `{cycle}` placeholders with the current cycle index. */
  resolve(id: string | undefined): string | undefined;
  /** Per-cycle parameter: arrays are indexed by cycle (last value repeats). */
  cycleValue(value: number | number[] | undefined, fallback: number): number;
  /** Rig coordinates [s, x, h] → position in the rig objects' parent space. */
  rigPosition(s: number, x: number, h: number, out: THREE.Vector3): THREE.Vector3;
  readonly anchor: AnchorKind;
  /** World-space up of the work surface. */
  readonly up: THREE.Vector3;
  /** World-space centre of the rig. */
  readonly center: THREE.Vector3;
  readonly camera: THREE.Camera;
  /** Overlay scene drawn over the world (things held in the hand). */
  readonly handScene: THREE.Object3D;
  readonly cycle: number;
  /** How the work changes cycle by cycle; `effort` scales what a step asks for (the memory's pace, 1 as authored). */
  rhythm(): { turnsDecay: number; minTurns: number; snapGrow: number; holdDecay: number; effort: number };
  moveTo(obj: RigObject, targetLocal: THREE.Vector3, duration: number, onDone?: () => void): void;
  returnHome(obj: RigObject): void;
  setShown(obj: RigObject, shown: boolean, instant?: boolean): void;
  sound(name: string): void;
  burst(world: THREE.Vector3, kind?: 'sparkle' | 'steam', count?: number): void;
  /** The rope tied to a rig object, if it has one. */
  tether(id: string | undefined): RigTether | undefined;
  /** Run actions as a step's onBegin / onComplete are run. */
  run(actions: readonly RigAction[] | undefined): void;
}
