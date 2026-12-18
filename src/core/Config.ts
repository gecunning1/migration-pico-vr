import worldJson from '../data/world.json';
import statisticsJson from '../data/statistics.json';
import assetsJson from '../data/assetRegistry.json';
import audioJson from '../data/audio.json';
import reviewJson from '../data/review.json';
import { loadSceneModules } from '../scenes';
import { deepClone, hashString } from './math';
import { PACE_KNOBS, PACE_MODES, paceModes } from './Pace';

/*
 * Unified data configuration. Each story node lives in its own directory
 * (src/scenes/Dxx/node.json + optional assets.json); world tuning, statistics
 * and shared assets live in src/data/*.json. Systems only read these
 * structures, so story nodes are authored without touching system code.
 */

import type { MusicTrack } from '../systems/MusicSystem';

export type TextStyle = 'narrative' | 'guide' | 'title' | 'label' | 'sign' | 'year' | 'bubble';
export type TextMode = 'path' | 'billboard' | 'ground' | 'wall' | 'float';

/** Accessories that give data figures their occupation (see DataFigures). */
export type FigureRole = 'pupil' | 'student' | 'graduate' | 'worker' | 'vendor' | 'farmer' | 'office' | 'passenger' | 'phone' | 'none';

export interface TextTrigger {
  type: 'progress' | 'event' | 'enter' | 'manual';
  at?: number;
  name?: string;
}

export interface TextConfig {
  id: string;
  text: string;
  /** Path distance. Node texts are relative to the node start, world texts are absolute. */
  s: number;
  x?: number;
  h?: number;
  /** World height of one text line. */
  size?: number;
  mode?: TextMode;
  yaw?: number;
  style?: TextStyle;
  /** Distance ahead of the player at which the text starts writing itself. */
  appear?: number;
  trigger?: TextTrigger;
  /** Seconds a triggered text stays before fading. */
  hold?: number;
  /**
   * `work`: while the node's interaction runs, the line floats just beyond the object being worked on,
   * as seen from wherever the player stands, so it stays in view while looking down at the hands.
   * `view` (V18): it floats before the eyes, a little above the middle of the view, and eases after the view as it
   * turns (a letter just taken in the hand is read there).
   */
  follow?: 'work' | 'view';
  maxChars?: number;
  color?: string;
  /** 0..1 opacity multiplier. */
  opacity?: number;
  /** Written in by hand: a slow pen stroke with wet ink at its edge and the node's `write` sound (a pencil). */
  write?: boolean;
  /** Seconds the text takes to write itself in (default: by its length, about 0.05 s a character). */
  writeTime?: number;
  /** Switched off (the console's 文本 tab): never shown, though its time passes as if it were. */
  hidden?: boolean;
  /**
   * The line floats inside a room whose inner walls stand this many metres either side of the road's middle: it is
   * kept inside, whole, in whatever language it is drawn (one written by a wall is pulled in by its own width).
   */
  room?: number;
  /** Drawn over the scene, like a `follow` line: no wall, furniture or passing thing cuts into the words. */
  over?: boolean;
}

export interface ColliderConfig {
  type: 'box' | 'sphere';
  size?: number[];
  radius?: number;
  offset?: number[];
}

/**
 * How a barrier across the way gets out of it when the memory's work is done (V18): `collapse` tips over away from
 * the player and sinks into the ground; `scatter` tumbles apart to either side; `slide` is carried off to the
 * roadside; `sink` goes down into the ground where it stands; `lift` swings a boom up (a `boom` piece); `stay` stays
 * (a road sign pointing the way round). V20, things that open where they stand and stay open: `swing` turns about
 * the piece's `hinge` (a door, the leaves of a yard gate, a ticket gate's flaps, a conveyor's deck lifting); `move`
 * glides by its `move` (a sliding door, a safety gate); `fold` folds an expanding gate up against its post (a `fold`
 * piece).
 */
export type GateClear = 'collapse' | 'scatter' | 'slide' | 'sink' | 'lift' | 'stay' | 'swing' | 'move' | 'fold';

/** One thing standing across the way: a model of the library, or one put together here (`make`). */
export interface GateBarrierPiece {
  /**
   * An asset id: a model of the barrier kit (`geoBarricade`, `geoTrafficCone`, `geoArrowSign`…, V19) or anything of
   * the memory's own (a stack of steamers, a suitcase, a crate). A `geoBarricade` lamp blinks while it stands.
   */
  asset?: string;
  /**
   * Put together here (V19, of the barrier kit's models): `stanchion` a queue post (`asset`: its model, default
   * `geoStanchion`) whose belt runs to the next stanchion in the list (`accent` its colour; `chain`: yellow and black
   * links); `boom` a barrier gate: the cabinet, its arm reaching `width` m across the way (toward the road's middle)
   * and the fork rest at the arm's end; `fold` (V20) an expanding gate (伸缩门) drawn out `width` m from its post at `x`
   * toward the road's middle, its motor head at the free end, folding back up against the post as it clears.
   */
  make?: 'stanchion' | 'boom' | 'fold';
  /** Metres right of the road's middle. */
  x: number;
  /** Metres along the road from the gate (default 0). */
  ds?: number;
  /** Metres up (stacked pieces). */
  h?: number;
  yaw?: number;
  /** A negative x mirrors the model (a detour arrow pointing left). */
  scale?: number | [number, number, number];
  color?: string;
  /** A stanchion's belt colour. */
  accent?: string;
  /** A stanchion's belt is a chain of yellow and black links. */
  chain?: boolean;
  /** Width of a made piece (m): a boom's arm. */
  width?: number;
  /** A model's own size [across, up, along] before `scale` (when its asset has no box collider to tell). */
  size?: [number, number, number];
  label?: string;
  /** This piece's own way out (default the barrier's). */
  clear?: GateClear;
  /** Seconds after the work is done before it goes (default staggered across the barrier). */
  delay?: number;
  /**
   * V20: what a `swing` piece turns about: the hinge's place in the piece's own frame (m, before `scale`; default its
   * origin), its axis (`y` upright, a door's, the default; `z` along the road, a deck lifting; `x` across it, a flap
   * falling forward), the turn in degrees (right-handed about the axis) and how long it takes (s, default 1.2).
   */
  hinge?: { at?: [number, number, number]; axis?: 'x' | 'y' | 'z'; angle: number; time?: number };
  /**
   * V20: where a `move` piece glides to (m in the road's frame: right, up, ahead along the road); for a `slide` piece,
   * where it is carried before it sinks (instead of off to its side of the road, where walls stand close by).
   */
  move?: [number, number, number];
  /** V20: seconds a `move` takes (default 1.4) or a `fold` (default 3). */
  time?: number;
}

/**
 * V18: what stands across the way at a memory's gate while its work is unfinished — a real thing (a bamboo fence,
 * stacked steamers, a road barricade) instead of the curtain of light, gone the moment the work is done.
 */
export interface GateBarrierConfig {
  clear: GateClear;
  pieces: GateBarrierPiece[];
  /** Keep the curtain of light as well (default false; a barrier without pieces leaves the way to the scene's own). */
  curtain?: boolean;
  /**
   * V20: the scenery it stands in — it goes down into the ground with the memory's objects of these tags as they sink
   * away behind the player (and comes up with them), like a door left open goes with its wall.
   */
  tags?: string[];
  /** V20: the sound it makes as it goes (default `clear`, a knock): `door`, `beep`, `gear`… */
  sound?: string;
}

export interface PlacedObjectConfig {
  id: string;
  asset: string;
  /** World anchor: node-relative path distance. Hand/player anchors: forward distance in the anchor frame. */
  s: number;
  x: number;
  h?: number;
  yaw?: number;
  /** Extra local rotation in degrees [x, y, z], applied after yaw. */
  rot?: number[];
scale?: number | number[];
  /**
   * `land`: a distant silhouette standing on the planet's hills (its h is measured from the land there); the scene's
   * own flat ground does not stretch to reach it. `planet`: its h is measured from the planet's surface, not from the
   * road (things on the ground under a stretch of road lifted off it: the desks under a plank bridge).
   */
  ground?: 'land' | 'planet';
  /**
   * A long straight model (a 25 m railway car) laid along the curving road: every part moves to the same distance
   * along the road at its line `x`, the same distance across and the same height over it, so the model follows a
   * track that bends sideways (and its vertical lines turn to the planet's centre). Its colliders' lengths along
   * the road are measured the same way. A number: how many metres the model reaches either side of its origin
   * (a whole platform's length; `true` is up to 16).
   */
  alongRoad?: boolean | number;
  /** false: it throws no shadow (something lying flat on the ground, whose shadow nobody would see). */
  castShadow?: boolean;
  /**
   * false: drawn as modelled, off the toon light's planet bend (which lowers a prop's far ends onto the round ground):
   * for things tilted away from standing upright, a street folded up over the road or a building hanging overhead.
   */
  bend?: boolean;
  color?: string;
  label?: string;
  tags?: string[];
  collide?: boolean;
  hidden?: boolean;
  collider?: ColliderConfig;
  /** Several shapes instead of the asset's (a car body either side of its open door). */
  colliders?: ColliderConfig[];
  /** A rope strung from this object's place to this node-relative point [s, x, h] (a clothesline from post to post). */
  to?: number[];
  /** How far a rope dips below its straight line in the middle, metres. */
  sag?: number;
  /** A rope of its own colour and radius (V19: overhead wires between the poles of a street, dark and thin). */
  lineColor?: string;
  lineWidth?: number;
  /** Hang on a rope: a placed rope (`to`) or a rig object's tether, by id. The object's top (asset `hangTop`) touches it. */
  hang?: string;
  /** Rig objects: a rope from this rig point [s, x, h] to the object, following it while it is dragged (a loose rope end). */
  tether?: {
    from: number[];
    sag?: number;
    tight?: number;
    /** A support the rope runs over on its way to the object [s, x, h] (a post's crossbar): things hang on the line before it. */
    via?: number[];
  };
  /** Rig objects: keep their place on this placed prop while effects move it (a hook on a wall that recedes). */
  follow?: string;
  /**
   * Placed props: ride on this placed prop, by id (V28: the last train's door leaf on its car). Its own effects (a
   * door sliding shut, pulling in flush) pose it as if the carrier stood where it was built; then it is taken along
   * however the carrier has moved, keeping its place and its turn against it. (It does not take its carrier's
   * effects as well: it would be moved twice.) Moved along the curving road by itself the same distance as a long
   * car, a part of the car 10 m from its middle comes away from it: the leaf slid out of its doorway as the train
   * pulled out.
   */
  rideOn?: string;
  /**
   * A structure (wall, gate, door frame) that never shrinks away for a data chart: the chart moves along the road
   * until it stands clear of it instead (default from the asset's own `fixed`).
   */
  fixed?: boolean;
  /** Idle motion of the prop (default from the asset's own `motion`), see systems/IdleMotion. */
  motion?: MotionConfig;
  /** A person: how they hold their arms and what they do now and then (a string sets both arms), see FigurePoseConfig. */
  pose?: ArmPose | FigurePoseConfig;
  /** Where a `fly` effect (B4: the city turned over) has it stand first, before it flies up to this place. */
  fly?: FlyConfig;
}

/**
 * How a placed person holds an arm (systems/FigureMotion), whatever pose their model was made in: `down` hangs at the
 * side, the elbow soft, and swings as they walk; `hips` rests the hand on the hip; `behind` clasps the hands behind the
 * back; `pocket` puts the hand in the trouser pocket; `rail` reaches up to a luggage rack or a rail overhead; `keep`
 * holds it as the model was made (something in that hand).
 */
export type ArmPose = 'down' | 'hips' | 'behind' | 'pocket' | 'rail' | 'keep';

/**
 * A person's arms (`arms` both, `L` / `R` one: L is the person's own left) and what they do now and then (`act`):
 * `watch` glances at the wristwatch on the left wrist, `wave` waves to the player who comes near and looks at them,
 * `point` points down the road now and then, `chat` talks with whoever stands nearest (a free hand moving, nods),
 * `doze` nods off (seated), `work` keeps the model's own work at a machine or a counter.
 */
export interface FigurePoseConfig {
  arms?: ArmPose;
  L?: ArmPose;
  R?: ArmPose;
  act?: 'watch' | 'wave' | 'point' | 'chat' | 'doze' | 'work';
}

/**
 * The place on the ground a prop of a `fly` effect stands at first (node-relative `s`, `x`; `h` over the land there,
 * `yaw` as a placement's), and when it goes: once the player has reached node-relative `at`, after `delay` seconds.
 * `arc` (V22): metres its way swings in toward the axis half way up (a parked car thrown up through the open middle
 * of the tube to the street overhead, clear of the buildings standing on its wall).
 */
export interface FlyConfig {
  s: number;
  x: number;
  h?: number;
  yaw?: number;
  at: number;
  delay?: number;
  arc?: number;
}

/**
 * A small idle motion that keeps a memory alive between interactions: `bob` (up and down, breathing, pecking),
 * `sway` (turning back and forth about the up axis), `tilt` (rocking about its own x axis: paper, a hanging sign),
 * `spin` (turning on: a fan), `shake` (a machine at work), `walk` (back and forth along the road: a passer-by),
 * `pulse` (a screen's light breathing), `flicker` (a lamp's light dipping now and then).
 */
export interface MotionConfig {
  type: 'bob' | 'sway' | 'tilt' | 'spin' | 'shake' | 'walk' | 'pulse' | 'flicker';
  /** Memory progress from which it stops for good (a rattling gearbox, fixed); never once the memory has been there. */
  until?: number;
  /** Metres (bob, shake, walk), degrees (sway, tilt) or a 0..1 share of the light (pulse, flicker). */
  amp?: number;
  /** Cycles per second (spin: turns per second). */
  speed?: number;
  /** 0..1 offset in the cycle (default: from the placement id, so copies do not move in step). */
  phase?: number;
}

export interface RigAction {
  show?: string;
  hide?: string;
  reset?: string;
  squash?: string;
  pulse?: string;
  /** A copy of `from` flies into `into` and stays there; `sound` as it lands (default `plop`). */
  deposit?: { from: string; into: string; sound?: string };
  /** Tween an object's morph scale multiplier. */
  morph?: { id: string; to: number; duration?: number };
  /** Move an object to rig coordinates [s, x, h] (or onto another rig object's home with `toward`); `walk` adds a stepping bob (NPCs). */
  move?: { id: string; to?: number[]; toward?: string; duration?: number; walk?: boolean; arc?: number };
  /** Rotate an object by degrees around a local axis. */
  turn?: { id: string; axis?: 'x' | 'y' | 'z'; by: number; duration?: number };
  /** Particle burst at an object. */
  burst?: { id: string; kind?: 'sparkle' | 'steam'; count?: number };
  /** Pull an object's tether tight (to its `tight` sag, or `sag`) over `duration` seconds: a rope tied off. */
  tighten?: { id: string; sag?: number; duration?: number };
  /**
   * Take an object of a world rig into the hands: it leaves its place and comes to `at` in front of the eyes
   * ([s, x, h]: metres ahead, right, up), turned `rot` (degrees, in the view: [90, 0, 0] turns a thing lying flat to
   * face the eyes) and scaled `scale`, and stays there as the view turns (a hidden one stays hidden: `show` it).
   * `pick: false`: it can no longer be clicked (something carried); otherwise a press anywhere works it when it is
   * the step's target. Taken again, it moves to the new spot.
   */
  hold?: {
    id: string; at: number[]; rot?: number[]; scale?: number; duration?: number; pick?: boolean;
    /** Added to `at` (and the 4th value, degrees, to the roll) once per cycle: things taken one by one fan out. */
    spread?: number[];
  };
  /** Put a held object down: onto another rig object (`into`, where it is hidden) or back to its own place. */
  stow?: { id: string; into?: string; duration?: number };
  /** Let a held object go: it fades out of the hands. */
  drop?: string;
  /** Put one object in another's place at once (an open case by the shut one): `from` and what is in it go, `to` lands. */
  swap?: { from: string; to: string };
  /** Trigger node narrative texts with this event name. */
  text?: string;
  sound?: string;
  delay?: number;
}

export interface StepDuringConfig {
  shrink?: string;
  grow?: string;
  to?: number;
}

export type StepType = 'click' | 'drag' | 'rotate' | 'hold' | 'trace' | 'wipe' | 'align' | 'slide' | 'sweep' | 'retie' | 'choose' | 'look';

/**
 * V21: a look asked for (the user: "在关闭电脑前，强制加入一个抬头看看的交互"): the eyes raised at least `pitch`
 * degrees above the horizon, and/or within `within` degrees (default 40) of the point `at` ([s, x, h], node-relative),
 * held for the step's `holdTime` (or the gate's `hold`) seconds.
 */
export interface LookConfig {
  at?: number[];
  pitch?: number;
  within?: number;
}

/**
 * V21: a look the player takes before walking on (the user: "b5场景结束前也加入一个回头看看的交互才能行走"): once the
 * memory's progress has reached `after`, they are held at `s` (node-relative) until they have looked as `look` asks for
 * `hold` seconds (default 1); `hint` asks for it at the bottom of the screen once they are within 3 m of `s`. The
 * memory's narrative event `looked` fires when it is done.
 */
export interface LookGateConfig extends LookConfig {
  s: number;
  after?: number;
  hold?: number;
  hint: string;
}

export interface RevealConfig {
  /** Seconds (default world.tuning.revealTime, 0 = straight to the data). */
  duration?: number;
  /** Metres the eye rises to take in the scene (0 under a ceiling). */
  rise?: number;
  /** Degrees the field of view widens. */
  fov?: number;
  /** Node-relative point [s, x, h] the view turns toward first (any mouse movement takes over). */
  look?: number[];
  /**
   * V18: a short look round the changed scene instead of one turn — node-relative points [s, x, h, hold seconds] the
   * view turns to one after another (any mouse movement takes over; then the player looks about freely).
   */
  tour?: number[][];
  /**
   * V21: walking this many metres on after its first seconds brings the pause to a close (a paced memory's always
   * does): a chart that follows the player then begins before they have walked out of its room.
   */
  walkOn?: number;
  /**
   * V21: how far (node-relative s) the player may walk during the pause: short of where a chart that follows them
   * would no longer fit before the gate (D00: the crowd stood out in the lane behind the yard's opened back gate).
   */
  stop?: number;
}

/**
 * V18: while the work changes the scene, a word to look up and about (the user: "建议在变化过程中适当提醒玩家观察周围")
 * when the memory's progress passes `at`; with `look` [s, x, h] (node-relative) the view also turns that way a little,
 * unless the hands are busy dragging.
 */
export interface LookCueConfig {
  at: number;
  text: string;
  look?: number[];
  /** A short look round instead: points [s, x, h, hold seconds] in turn (see RevealConfig.tour). */
  tour?: number[][];
  /** V21: said at the bottom of the screen, where the hints are, rather than at the top (D14). */
  bottom?: boolean;
}

export interface InteractionStepConfig {
  type: StepType;
  /** Rig object id; `{cycle}` is replaced with the current cycle index (`{prev}` in actions: the one before). */
  target: string;
  /** A click step: other rig objects a click on counts the same (V18: D08's whole lathe for its small blank). */
  accept?: string[];
  hint: string;
  /** Shorter hint once the player is proficient (see interaction.proficiency). */
  hintShort?: string;
  /** Meters the player must walk before this step becomes available. */
  requireWalk?: number;
  /** Node-relative arc length the player must have reached before this step becomes available (e.g. outside a gate). */
  requireS?: number;
  /** Aim tolerance in metres for a small VR prop carried along the controller ray. */
  vrCarryRadius?: number;
  walkHint?: string;
  /** Shown while the player is still far from this step's target (defaults to the interaction's approachHint). */
  approachHint?: string;
  /**
   * V18: said for a few seconds when the player presses this step's target before its turn (a later street lamp's
   * cord pulled while the first is still dark). Without it a press out of turn says the default for the step that is
   * waiting (`早了一步……`).
   */
  orderHint?: string;
  /**
   * Where the step leads, glowing faintly and blinking while it is the current step (brighter while it is worked):
   * rig object ids, ids of the node's placed objects (a building the signpost should point at), or `tag:` refs.
   * A drag's `to` blinks the same way while the object is carried.
   */
  beacons?: string[];
  /** Foley played while the step is worked (rotate / hold), e.g. crank, bite, sweep. */
  sound?: string;
  // drag
  to?: string;
  snapRadius?: number;
  // rotate
  turns?: number | number[];
  // hold (and look: how long the look is held)
  holdTime?: number | number[];
  // look (V21)
  look?: LookConfig;
  during?: StepDuringConfig[];
  // align
  axis?: 'x' | 'y' | 'z';
  startAngle?: number | number[];
  targetAngle?: number | number[];
  tolerance?: number;
  sensitivity?: number;
  // slide: rig coordinates [s, x, h] of the track start and end
  track?: number[][];
  /** Track points are offsets from the target's own placement (one track shape reused by every cycle). */
  trackRelative?: boolean;
  springBack?: boolean;
  // trace: strokes in the target's local XZ plane ([[x, z], ...] per stroke)
  strokes?: number[][][];
  surfaceY?: number;
  ink?: string;
  // wipe: rectangle on the target in local coordinates
  size?: number[];
  center?: number[];
  plane?: 'xy' | 'xz';
  brush?: number;
  threshold?: number;
  fog?: string;
  // sweep: pick up the target (a broom), then walk about to sweep these rig objects (leaf piles) away
  piles?: string[];
  /** How close (m) the broom head must pass a pile to sweep it. */
  radius?: number;
  /** Hint while carrying the broom; `{left}` is the number of piles still lying. */
  sweepHint?: string;
  // retie: a gust slips the target (the end of a tethered rope tied off on `to`); it falls loose and the player ties it back
  /** Seconds of calm before the gust, and from the gust until the rope slips. */
  calm?: number;
  gust?: number;
  /** Rope hanging loose below its support once it has slipped (m). */
  slack?: number;
  /** Seconds after the slip before the hint is shown (the scene shows what happened first). */
  hintAfter?: number;
  /** Actions run when the rope has slipped loose (e.g. the line about it). */
  onLoose?: RigAction[];
  // choose: a small puzzle. The `options` (rig object ids, `{cycle}` allowed) all glow alike and take a press; only
  // `target` is right. A wrong one shakes its head (the `nope` sound), runs its `wrong` actions and for a few seconds
  // the hint says `why` not (both keyed by option id, `*` for any other); after `clueAfter` wrong picks (default 2)
  // the hint becomes `clue` (per cycle when a list).
  options?: string[];
  wrong?: Record<string, RigAction[]>;
  why?: Record<string, string>;
  clue?: string | string[];
  clueAfter?: number;
  /** Actions run when the step begins (e.g. show this cycle's object). */
  onBegin?: RigAction[];
  onComplete?: RigAction[];
}

export type AnchorKind = 'world' | 'player' | 'hand';

export interface InteractionConfig {
  type: 'repeat' | 'walk' | 'auto' | 'none';
  /**
   * V18: the hand prompt (a ring round the thing to take, an arrow to where it goes) shows on it as soon as it is near
   * and in view, not only once it is pointed at (D00's rope end, small and easy to miss); a number: for that many
   * cycles only (the first ones, while the hands learn it).
   */
  marker?: boolean | number;
  /** Node-relative s from which the interaction becomes active. */
  startS?: number;
  cycles?: number;
  steps?: InteractionStepConfig[];
  /** Steps played once after all cycles (e.g. handing over a key). */
  finale?: InteractionStepConfig[];
  rig?: PlacedObjectConfig[];
  /** world: placed on the road; player: carried in front of the player; hand: held in view. */
  anchor?: AnchorKind;
  anchorOffset?: { s?: number; x?: number; h?: number };
  rhythm?: { turnsDecay?: number; minTurns?: number; snapGrow?: number; holdDecay?: number };
  /** After `short` cycles show hintShort, after `hide` cycles show no hint. */
  proficiency?: { short?: number; hide?: number };
  /** Walk driver range (node-relative). For repeat interactions it is combined with the rig. */
  from?: number;
  to?: number;
  /**
   * walk: something in the way that gives when the player walks into it (B5's last door). Once the player is within
   * `reach` metres (default 0.6) of node-relative `s`, the progress runs on by itself from where it is to `to` in `time`
   * seconds (default 3): what the memory does in that window plays out (the walls fall, the way opens). Then it follows
   * the walk again, never going back. The walk alone must not reach the window's effects before `s`.
   */
  bump?: { s: number; to: number; time?: number; reach?: number };
  walk?: { from: number; to: number };
  /** `then`: as `sequence`, but the walk counts only from where the player is once the rig is done. */
  combine?: 'average' | 'min' | 'sequence' | 'then';
  rigWeight?: number;
  /** Auto driver duration in seconds. */
  duration?: number;
  counterLabel?: string;
  /** False: no counter on screen (the scene shows how far the work has come). */
  counter?: boolean;
  approachHint?: string;
  /** The hint while the walk goes on after the work is done (default: “继续向前”). */
  walkHint?: string;
  completeActions?: RigAction[];
  reach?: number;
}

export interface AreaConfig {
  s0: number;
  s1: number;
  x0: number;
  x1: number;
  h0?: number;
  h1?: number;
  mirror?: boolean;
}

export interface AxisRepeatConfig {
  spacing: number;
  count: number;
  start?: number;
  mirror?: boolean;
}

export type EffectType = 'replace' | 'duplicate' | 'blend' | 'infinite' | 'fov' | 'particles' | 'stretch' | 'appear' | 'shift' | 'spin' | 'ambience' | 'lamps' | 'drive' | 'screen' | 'digitize' | 'ink' | 'fold' | 'topple' | 'fly';

/**
 * A look of the whole picture (the screen filter's settings): a node's own look (`SceneConfig.look`) or a
 * `screen` / `digitize` memory effect. Values are blended in from neutral by the player's position and the
 * memory progress, then layered with the player's own filter (see src/post/ScreenFilter.ts for the keys).
 */
export interface ScreenLookConfig {
  pixelSize?: number;
  posterize?: number;
  grain?: number;
  grainSize?: number;
  scanlines?: number;
  flicker?: number;
  exposure?: number;
  contrast?: number;
  saturation?: number;
  temperature?: number;
  tint?: number;
  fade?: number;
  sepia?: number;
  vignette?: number;
  aberration?: number;
  glow?: number;
  blur?: number;
  sharpen?: number;
  distortion?: number;
  /** Soft focus toward the edges of the frame (dreamy, tilt-shift like). */
  edgeBlur?: number;
  /** Zoom blur streaking out from the middle (speed). */
  radialBlur?: number;
  /** Digital glitches: torn rows, split colour bands. */
  glitch?: number;
  /** A bright refresh band rolling down the screen. */
  scanBar?: number;
  /** Fine pixel grid of a monitor. */
  lcd?: number;
  /** Colour pushed into the shadows (split toning) and how much. */
  shadowTint?: string;
  shadowTintAmount?: number;
}

/** Toon light of a node's props (blended by position like the atmosphere). */
export interface ToonLookConfig {
  shadowTint?: string;
  /** Light of the dark, middle and lit bands. */
  levels?: number[];
  /** Brush noise on the band edges. */
  brush?: number;
  rim?: number;
  /** Grass colour a dirt road frays into at its edges. */
  roadEdge?: string;
  /**
   * Mip bias of the models' colour maps (0 = as painted, 2-3 = their detail melts into a few large patches of
   * colour, so models read by their shapes).
   */
  mapBias?: number;
  /**
   * Where the light bands turn ([dark→middle, middle→lit] in half-lambert, softness). A wide softness (0.2-0.3) turns
   * the painted bands into the smooth light of clean geometric models.
   */
  edges?: number[];
}

export interface EffectConfig {
  type: EffectType;
  from: number;
  to: number;
  /** Optional reverse window: the effect fades back out between these progress values. */
  until?: number[];
  /** Stay at the furthest point reached when the memory winds back after its data (ropes stay tied). */
  keep?: boolean;
  /**
   * Stay at full strength after the interaction is complete (through the pause to look around) and wind back once
   * the node reaches this point: `data` (its chart begins) or `complete`, over `releaseTime` seconds (default 2.5).
   * `leave`: memory changes never wind back in the node; an ink redrawing gives the colour back for the data, then
   * draws the memory once more when it is complete and stays as the player walks on, fading with the node's
   * presence over the 10 m beyond its end (an afterglow into the road to the next memory).
   */
  release?: 'data' | 'complete' | 'leave';
  releaseTime?: number;
  id?: string;
  // replace / appear / shift / spin / stretch
  targets?: string;
  with?: string;
  order?: 'near' | 'far' | 'index' | 'random';
  fit?: boolean;
  scale?: number | number[];
  rise?: number;
  // duplicate / infinite
  asset?: string;
  count?: number;
  layout?: 'scatter' | 'line' | 'grid' | 'stack' | 'orbit' | 'rain' | 'stream' | 'drift' | 'points';
  /** points: every copy where it is set, node-relative [s, x, h?, yaw?, scale?]. */
  points?: number[][];
  area?: AreaConfig;
  seed?: number;
  spin?: number;
  /** stream: metres over which a copy grows out of the flow's start and shrinks into its end (no jump between them). */
  edge?: number;
  speed?: number;
  /**
   * stream: the copies evenly spaced and all at `speed` exactly, facing straight along the flow, without a bounce
   * (cars on one lane, one train, the container trucks along the quay).
   */
  steady?: boolean;
  /** duplicate / infinite: an extra local rotation of every copy in degrees [x, y, z], after its yaw (hung upside down). */
  rot?: number[];
  tags?: string[];
  stackHeight?: number;
  origin?: { s: number; x: number; h?: number };
  axes?: { s?: AxisRepeatConfig; x?: AxisRepeatConfig; h?: AxisRepeatConfig };
  /** duplicate / infinite: false = the copies cast no shadow (distant filler). */
  shadow?: boolean;
  /** duplicate / infinite: `planet` = heights from the planet's surface (copies on the ground under a lifted road). */
  ground?: 'planet';
  exclude?: AreaConfig[];
  yaw?: number;
  /**
   * blend / lamps with `order` (V22): each target turns as the player comes within `lead` metres of it instead of along
   * the progress, once the progress is at `from` (src/effects/types.ts AheadFront): a front that sweeps out at no more
   * than `speed` m/s (default 12); a target it reaches turns over `fade` seconds (default 0.4).
   */
  ahead?: { lead: number; speed?: number; fade?: number };
  // blend
  target?: string;
  color?: string;
  colors?: Partial<EnvColorsConfig>;
  scaleY?: number;
  emissive?: string;
  emissiveIntensity?: number;
  opacity?: number;
  stagger?: number;
  opacityFrom?: number;
  fadeLabels?: boolean;
  // shift
  offset?: { s?: number; x?: number; h?: number };
  // fov (and fold: the most the world bends, 0..1)
  value?: number;
  // fold (V13): the planet turns inside out around the player (src/world/WorldFold), up to `value`; the view lifts
  // by up to `lookUp` degrees toward the risen world while it is bent (any look of the player's own takes over)
  lookUp?: number;
  // spin: from `sync[0]` to `sync[1]` (progress) the targets stop turning on their own and turn with the interaction's
  // prop `follow` instead (every stroke of it, times `factor`)
  follow?: string;
  sync?: number[];
  // particles (`smoke`: a thin grey wisp from a chimney, rising slowly and leaning with the wind)
  kind?: 'steam' | 'sparkle' | 'dust' | 'smoke';
  at?: string[];
  rate?: number[];
  // fly: tagged objects with a `fly` place start there, on the ground; as the player reaches its `at`, each swings up
  // over `duration` seconds (default 4.5) into its own place, about an axis along the road `pivot` metres over it
  pivot?: number;
  duration?: number;
  // stretch
  axis?: 'h' | 's' | 'x';
  factor?: number;
  // topple: tagged objects turn about their own base line (local z: a wall falling flat, `angle` degrees, its sign the
  // side it falls to; `axis: "x"` about its width) one after another (`order`, `stagger`), like the sides of a box
  // opening, or a pop-up page
  angle?: number;
  // ambience: intensify an ambience profile (denser voices, louder machines) with progress
  profile?: string;
  // drive: tagged objects follow a value set from outside the memory (`showAt`: hidden until the value reaches it),
  // moved along the road (or across it with `axis: "x"`) by the value times `factor`
  channel?: string;
  showAt?: number;
  // screen / digitize: the look of the whole picture while the effect is on
  look?: ScreenLookConfig;
  // digitize: a scan front sweeping out from `point` (node-relative [s, x, h]) at `speed` m/s turns every surface
  // behind it into a glowing grid of `color`
  point?: number[];
  // ink: when the interaction is complete a front races out from the player's eyes (starting at `speed` m/s, default
  // 18, and speeding up) and redraws everything behind it as line art in `palette` (see INK_PALETTES), with `ink`
  // overriding single values and `color` the front's glow. It holds through the pause to look around; a second front
  // brings the colour back when the data begins (`release: complete`: after the data). `from` / `to` are not used.
  palette?: string;
  ink?: InkStyleConfig;
}

/** How the memory is redrawn behind the front (see post/InkPass). */
export type InkMode = 'ink' | 'pixel' | 'negative' | 'halftone' | 'thermal' | 'dither' | 'neon' | 'watercolor' | 'mosaic' | 'papercut' | 'glyph' | 'smear';

/** The line-art look of an ink effect: every value is optional over the palette; colours are display colours. */
export interface InkStyleConfig {
  /**
   * The redrawing: `ink` line art (Moebius), `pixel` big pixels in a few colours, `negative` a film negative,
   * `halftone` printed dots, `thermal` a heat camera, `dither` two inks in ordered dots, `neon` glowing lines in the
   * dark, `watercolor` washes on paper, `mosaic` stained glass, `papercut` cut paper, `glyph` characters, `smear` a long
   * exposure streaking past.
   */
  mode?: InkMode;
  /** What shows where nothing is drawn: the sky, and the moment after the lines and before the colour. */
  paper?: string;
  /** The lines and the hatching. */
  ink?: string;
  /** The glow of the front. */
  scan?: string;
  /** A third colour some modes use (the lighter paper of a paper cut, the second ink of a print). */
  accent?: string;
  /** 0 = lines on bare paper, 1 = flat washes of the scene's colours. */
  fill?: number;
  /** 0..1 hatching in the shadows. */
  hatch?: number;
  /** Flat lightness bands of the washes. */
  bands?: number;
  /** Line width, about in CSS pixels. */
  line?: number;
  /** Saturation of the washes (1 = the scene's own). */
  saturation?: number;
  /** 0..1 the washes take on the paper's hue. */
  warmth?: number;
  /** [darkest, lightest] lightness of the washes. */
  light?: number[];
  /** Cell size in CSS pixels (pixel blocks, dots, glass pieces, characters). */
  cell?: number;
}

/**
 * Atmosphere drifting in the air around the player while they walk through a node, crossfaded with the
 * neighbours (see art/Ambient). Every kind has its own look and motion; the numbers scale it.
 */
export interface AmbientLayerConfig {
  kind: 'motes' | 'dust' | 'fireflies' | 'snow' | 'catkins' | 'seeds' | 'bokeh' | 'pixels' | 'embers' | 'leaves' | 'petals' | 'paper' | 'streaks' | 'butterflies' | 'birds';
  /** How many float in the box around the player at full strength. */
  count?: number;
  /** One colour, or a few the particles pick from. */
  color?: string;
  colors?: string[];
  /** Size in metres. */
  size?: number;
  /** Height band above the ground, metres. */
  alt?: number[];
  /** Width of the box around the player, metres. */
  box?: number;
  /** Drift in metres per second: [right, up, forward] of the road. */
  wind?: number[];
  /** Falling (positive) or rising (negative) speed, metres per second. */
  fall?: number;
  /** 0..1 strength (opacity). */
  opacity?: number;
}

/** One kind of silhouette of a painted horizon: how many around the ring, their size and distance. */
export interface HorizonItemConfig {
  asset: string;
  count: number;
  /** [min, max] uniform scale. */
  scale?: number[];
  /** [min, max] distance from the eye, metres. */
  dist?: number[];
  /** Metres below the line of the horizon at that distance (how far the feet hide behind the planet). */
  sink?: number;
}

/** The painted horizons (src/world/Horizon.ts): skylines by name; nodes name theirs (`horizon`). */
export interface HorizonConfig {
  /** Haze of the skyline of the memory the player is in (0 clear … 1 lost in the sky's colour). */
  haze?: number;
  profiles: Record<string, HorizonItemConfig[]>;
}

export interface DataAnchorConfig {
  s: number;
  x: number;
  h?: number;
  /** Measured from the player when the data begins (otherwise from the node start). */
  follow?: boolean;
  /** Node-relative bounds the chart's anchor stays within (a yard's back wall, a room's door). */
  minS?: number;
  maxS?: number;
  /**
   * V21: the whole chart stays this side of the memory's gate while the gate holds the player, also when it is moved
   * clear of walls (D00: the crowd was fitted out in the lane behind the yard's back gate, seen only through it).
   */
  inside?: boolean;
}

/** What a bar is filled with: `cols` × `rows` items per layer (every other layer turned 90°, like a pallet). */
export interface BarStackConfig {
  asset: string;
  cols?: number;
  rows?: number;
}

export interface DataStageConfig {
  type: 'crowd' | 'proportion' | 'units' | 'bars' | 'dissipate' | 'pause';
  duration: number;
  dataset?: string;
  keys?: string[];
  key?: string;
  /**
   * Occupation look of the figures (a school bag, a hard hat, a mortarboard…): worn by all of them,
   * and what the highlighted share / the rest change into when the share lights up.
   */
  figure?: { all?: FigureRole; part?: FigureRole; rest?: FigureRole };
  /** Crowd / units: how much of the statistic one figure or object stands for. */
  unitValue?: number;
  unitLabel?: string;
  total?: number;
  scale?: number;
  columns?: number;
  maxHeight?: number;
  caption?: string;
  /** Proportion stage: small label floating above the first highlighted figure. */
  highlightLabel?: string;
  /** Bars: each column is a glass case filled with this asset, stacked in layers up to the bar's height. */
  stack?: BarStackConfig;
  /** Proportion / units: use registry assets instead of figures (environmental data). */
  asset?: string;
  assetOn?: string;
  /**
   * grid: rows on the ground; line: one row along the road; wall: stacked in a standing wall; ring: a clock face;
   * map: a standing dot map of China (one unit per dot, the total is the number of dots; `assetDecor` draws the
   * South China Sea inset).
   */
  layout?: 'grid' | 'line' | 'wall' | 'ring' | 'map';
  assetDecor?: string;
  spacing?: number;
  /** Wall layout: vertical distance between rows. */
  rowSpacing?: number;
  /** Wall / ring: height of the lowest row or of the ring centre. */
  base?: number;
  /** Ring layout: radius and number of positions on the full circle (e.g. 60 minutes). */
  radius?: number;
  ringUnits?: number;
  /** Distance from the anchor to the first row (metres along the road). */
  distance?: number;
  /** Units stage: highlighted part (a dataset key or a literal value in the same unit as `key`). */
  partKey?: string;
  partValue?: number;
  /** Which end of the units the highlighted part occupies. */
  partFrom?: 'start' | 'end';
  /** Units stage labels (templates: {value} {unit} {key} {part} {partValue} {count} {unitValue} {name}). */
  label?: string;
  partLabel?: string;
  legend?: string;
  /** Labels beside particular units, e.g. every 60 minute tiles. */
  marks?: Array<{ at: number; label: string }>;
  /** World line height of the main chart label (part labels and legends scale with it). */
  labelSize?: number;
  /**
   * People stages: how the figures arrive. `pop` (default) springs up in place (or flies in from the gathered
   * scene objects); `march` walks in from `from` (behind the player, ahead, left or right).
   */
  enter?: 'pop' | 'march';
  from?: 'behind' | 'ahead' | 'left' | 'right';
  /** People grid charts stand on bleachers (default true); a lit strip under every highlighted figure. */
  stands?: boolean;
  /**
   * Proportion / units with people: once the share lights up it walks off into its own group. `part`: `left` /
   * `right` (a block on that side), `front` (a row right in front of the player), `stairs` (up a staircase),
   * `up` (onto a floating platform), `leave` (marching away along the road into the distance). `rest`: where
   * the others go (`stay` on the bleachers by default). A following stage with the same split carries on from
   * there: only the newly highlighted figures cross over.
   */
  split?: { part: 'left' | 'right' | 'front' | 'stairs' | 'up' | 'leave'; rest?: 'left' | 'right' | 'stay'; partLabel?: string; restLabel?: string };
  /** Once everyone stands: `cheer` (hopping), `toss` (graduates throw their caps in the air). */
  act?: 'cheer' | 'toss';
  /** Dissipate: the figures walk off in every direction before they fade. */
  scatter?: boolean;
  /** Passed over when the show plays (kept with its data, to be switched back on in the console). */
  skip?: boolean;
  /**
   * Unit charts: a second figure of the same dataset (`asideKey`) named beside the chart, set apart from the share
   * the chart shows (a growth rate next to a share): `asideLabel` · its value; `asideCaption` follows the caption.
   */
  asideKey?: string;
  asideLabel?: string;
  asideCaption?: string;
}

export interface DataEventConfig {
  /** false: the memory goes on without its data show (switched off in the console's 数据展示 tab). */
  enabled?: boolean;
  trigger: 'complete' | 'enter';
  /** Node-relative s for 'enter' triggers. */
  at?: number;
  /** environmental: data becomes the scene; dramatic: objects regroup into charts; quiet: data settles into the place after the event. */
  kind?: 'environmental' | 'dramatic' | 'quiet';
  /** Later statistics looked back on from an earlier year: labelled “时代资料回看”. */
  retrospective?: boolean;
  /** follow: s is measured from the player's position when the event starts. */
  anchor: DataAnchorConfig;
  title: string;
  source?: string;
  gatherFrom?: string;
  focus?: boolean;
  slowWalk?: number;
  restoreDuration?: number;
  /**
   * When the memory winds back during the show: from its start (default), or `clear`: it stays as the work left it
   * while the charts stand (a yard whose walls receded keeps its room for the crowd) and winds back as they clear.
   */
  restoreAt?: 'start' | 'clear';
  palette?: { person?: string; highlight?: string; bars?: string[] };
  stages: DataStageConfig[];
}

export type RoadStyle = 'dirt' | 'cement' | 'asphalt' | 'brick' | 'factory' | 'platform' | 'tile' | 'wood' | 'carpet';

/**
 * The kinds of pacing a memory combines (see core/Pace): QuickData a short data show; EnvironmentalData the data takes
 * shape among the place's own things, the player walks on at full pace and the memory stays until the data clears;
 * InteractionDriven the work sets the pace (it quickens as the player learns, the hints fade); NarrativeFocus the
 * moment gets room (a gentler change, a longer look at the changed scene); Reflective quiet and slow (room between
 * the actions, the sound fades after the work); Climax up to a peak, then a sudden quiet.
 */
export type PaceMode = 'QuickData' | 'EnvironmentalData' | 'InteractionDriven' | 'NarrativeFocus' | 'Reflective' | 'Climax';

/** How a memory is paced: the kinds it combines and any knob set here rather than by them. */
export interface PaceConfig {
  /** Kinds combined, in order (a later one wins where two set the same knob); also "QuickData+Reflective". */
  pacePreset?: PaceMode[] | string;
  /** Data show, seconds: the chart takes shape, holds its numbers to be read, clears away. */
  dataEnterDuration?: number;
  dataHoldDuration?: number;
  dataExitDuration?: number;
  /** The repeated work: above 1 it starts slower and quickens cycle by cycle; below 1 it leaves room between actions. */
  interactionTempo?: number;
  /** How fast the scene follows the work and winds back (1 as authored, below 1 slower and more gradual). */
  transformationTempo?: number;
  /** Seconds to take in the changed scene after the work (the pause before the data); walking on ends it sooner. */
  narrativeBreathing?: number;
  /** The way into the next memory (sinking, rising, the thing in the hand changing): above 1 quicker, below 1 slower. */
  transitionTempo?: number;
}

export interface TransitionMorphConfig {
  from: string;
  to: string;
  anchor?: 'world' | 'hand';
  /** World anchor: position relative to this node's end. */
  at?: { s: number; x: number; h?: number; yaw?: number };
  /** Hand anchor: position in the view (x right, h up, s forward). */
  hand?: { x?: number; h?: number; s?: number; rot?: number[] };
  /** Range start relative to this node's end (negative = inside the node). */
  start?: number;
  /** Range end relative to the next node's start. */
  end?: number;
  scaleFrom?: number;
  scaleTo?: number;
  colorFrom?: string;
  colorTo?: string;
  fromLabel?: string;
  toLabel?: string;
  /**
   * Eaten on the way (a bun in the hand): `assets` take over from `from` one after another as the walk passes
   * each fraction in `at` (0..1 of the morph's range, before the change itself at 0.3), each with `sound`.
   */
  eat?: { assets: string[]; at: number[]; sound?: string };
}

export interface TransitionConfig {
  /** Which reusable components this transition uses (informative; components are created from the fields present). */
  types?: Array<'morph' | 'blend' | 'path'>;
  morph?: TransitionMorphConfig;
  /** Tags of this node that sink away as the player leaves. */
  sink?: string[];
  /** Tags of the next node that rise as the player arrives. */
  rise?: string[];
  /** Bridging line floating in the gap between the two nodes. */
  text?: string;
  /** The bridging line switched off (the console's 文本 tab). */
  textHidden?: boolean;
  /**
   * Where the bridging line floats: metres from the end of the node (default: the middle of the gap) and how high
   * (default 2.3). V15.1: below a sign standing just beyond (B5's line under D15's 2023 gate).
   */
  textAt?: { s?: number; h?: number };
  sounds?: Array<{ at: number; name: string }>;
}

export interface CompletionConfig {
  /** Interaction must be finished (default true). */
  interaction?: boolean;
  /** The player must also have reached this node-relative s. */
  reachS?: number;
}

export interface ArtPondConfig {
  /** Node-relative arc length and lateral offset of the pond centre. */
  s: number;
  x: number;
  /** Half extents across (rx) and along (rz) the road. */
  rx: number;
  rz: number;
  yaw?: number;
  seed?: number;
  /** Rocks around the shore, reed clumps on the far bank, lily pads on the water. */
  rocks?: number;
  reeds?: number;
  lilies?: number;
  /** Water colours: deep middle, shallow rim, and how strongly it mirrors the sky (default 0.85). */
  deep?: string;
  shallow?: string;
  reflect?: number;
}

/**
 * Opt-in stylized art for a node (src/art): every prop is drawn with toon
 * light, and the node is dressed with a painted meadow — wind-combed grass,
 * flowers, leafy trees, rocks, logs and ponds — scattered around its props.
 */
export interface ArtConfig {
  /** meadow: toon light plus the vegetation dressing; plain: toon light only (streets, rooms, stations). */
  style?: 'meadow' | 'plain';
  seed?: number;
  /** Metres dressed before the node start and after its end. */
  extend?: number[];
  /** Lateral half width of the dressing. */
  width?: number;
  /** Painted ground: dark, mid and light greens. */
  ground?: string[];
  /** Shader grass carpet; `clumps` scales the painted kit grass clumps along the road edges (0 = none). */
  grass?: { density?: number; root?: string; tip?: string; patch?: string; height?: number; clumps?: number };
  /** Kit flowers in drifts (`models`), open blooms in the grass (`blooms`); `colors` tints the petals. */
  flowers?: { density?: number; colors?: string[]; daisy?: string[]; models?: string[]; blooms?: string[] };
  /** Kit trees (`models`: nature kit names such as TreeA, OldTreeGreen, PineA, DeadTreeA); `tint` shifts the leaves (autumn). */
  trees?: { count?: number; near?: number; dark?: string; light?: string; models?: string[]; tint?: string };
  bushes?: number;
  bushModels?: string[];
  rocks?: number;
  rockModels?: string[];
  pebbles?: number;
  /** Ferns, clover, ground leaves and mushrooms (count; default about one per metre of road). */
  plants?: number;
  plantModels?: string[];
  logs?: number;
  stumps?: number;
  /** Model assets scattered as fallen logs and stumps. */
  logModel?: string;
  stumpModel?: string;
  ponds?: ArtPondConfig[];
  /** Keep-out areas (node-relative) where nothing tall is scattered. */
  clear?: AreaConfig[];
  /** Packed earth (node-relative areas: a yard, a threshing floor): no grass or scatter, the ground painted `bareColor`. */
  bare?: AreaConfig[];
  bareColor?: string;
}

export interface SceneConfig {
  id: string;
  /** Optional chapter-card code shown instead of the id (e.g. 序章). */
  label?: string;
  year: number;
  /**
   * An interlude spans years (the green train 1996–1998): the year it has reached as its walk goes on. The planet's
   * own growth (world/Development) follows this year.
   */
  yearEnd?: number;
  title: string;
  subtitle?: string;
  location?: string;
  /** Name of the skyline on this memory's horizon (world.horizon.profiles). */
  horizon?: string;
  /** [pathStart, pathEnd] on the planet road. */
  pathRange: [number, number];
  roadWidth?: number;
  roadColor?: string;
  roadStyle?: RoadStyle;
  groundColor?: string;
  groundWidth?: number;
  clearWidth?: number;
  /** Sky/fog/light of this era, blended continuously with its neighbours. */
  atmosphere?: Partial<EnvColorsConfig>;
  /** Picture look of this era (screen grade, lens, grain) and its toon light, blended by position like the atmosphere. */
  look?: { screen?: ScreenLookConfig; toon?: ToonLookConfig };
  /** Procedural ambience profile (village, city, school, factory, train, meeting…). */
  ambience?: string;
  /** Background-music track id (world.music.tracks), crossfaded with the neighbours by position. */
  music?: string;
  /** Once the memory is complete: another track, or null for silence (until the next node takes over). */
  musicComplete?: string | null;
  environment: { objects: PlacedObjectConfig[] };
  narrative: TextConfig[];
  interaction?: InteractionConfig;
  memoryEffects?: EffectConfig[];
  dataEvent?: DataEventConfig;
  transitionToNext?: TransitionConfig;
  completionCondition?: CompletionConfig;
  /** Memory progress the scene settles at after completion (0 = back to reality, 1 = stays transformed). */
  memoryHold?: number;
  /** The pause after the interaction, before the data: time to look at the changed scene. */
  reveal?: RevealConfig;
  /** Words to look about as the scene changes (V18). */
  lookCues?: LookCueConfig[];
  /** V21: a look taken before walking on (B5: back at the rooms of three years as they fall away). */
  lookGate?: LookGateConfig;
  /** How this memory is paced (its data, work, change, pause and way out); unset: as authored. */
  pace?: PaceConfig;
  /** A wider walkable area inside the node (a yard): node-relative s range and half width from the road centre. */
  /**
   * A wider walkable area (a yard: `half` either side of the road; or from `x0` to `x1`, a platform beside a train
   * up to its open door).
   */
  walkArea?: { s0: number; s1: number; half?: number; x0?: number; x1?: number };
  /**
   * `follow` (V20): the gate goes along the road with the objects of this tag as the memory's effects move them (a
   * yard's back gate receding as the yard grows: the barrier in it and the place the player is stopped).
   * `clearance` (V21): how far short of the gate the player is stopped while it is shut (default 0.8 m): further where
   * they push something ahead of them (D08's workbench, 1.25 m ahead, stops before the conveyor across the floor).
   * `growWith` (V22): the barrier grows in and shrinks away with the first object of this tag as the memory's effects
   * scale it (D04's partition, generated with the stacked rooms round it and gone with them after the data).
   */
  gate?: { s: number; text?: string; barrier?: GateBarrierConfig; follow?: string; clearance?: number; growWith?: string };
  /** The player may walk back to this node's start for as long as they are inside it (never into earlier nodes). */
  roam?: boolean;
  /** Stylized art for this node (toon props + meadow dressing). */
  art?: ArtConfig;
  /** Atmosphere in the air around the player (light motes, falling leaves, snow, fireflies…), crossfaded by position. */
  ambient?: AmbientLayerConfig[];
}

export interface ScenesConfig {
  nodes: SceneConfig[];
}

export interface DatasetConfig {
  name: string;
  unit: string;
  values: Record<string, number>;
  labels?: Record<string, string>;
  source?: string;
  note?: string;
}

export interface StatisticsConfig {
  datasets: Record<string, DatasetConfig>;
}

export interface AssetPartConfig {
  shape?: string;
  asset?: string;
  size?: number[];
  pos?: number[];
  rot?: number[];
  scale?: number[];
  color?: string;
  emissive?: string;
  emissiveIntensity?: number;
  roughness?: number;
  metalness?: number;
  opacity?: number;
  open?: boolean;
  segments?: number;
  text?: string;
  textColor?: string;
  /** Label look: `sign` (default) is a lit board with a background; any other text style floats like narrative text. */
  textStyle?: TextStyle;
  /** The label turns to face the camera (speech lines over a character). */
  billboard?: boolean;
  /** Sign labels ignore light and shade (characters painted on a model's board). */
  unlit?: boolean;
  /** Characters per line before the label wraps (1 = written top to bottom, a couplet on a door post). */
  maxChars?: number;
  bg?: string;
  name?: string;
  tint?: boolean;
  map?: string;
  shadow?: boolean;
  flat?: boolean;
}

export interface AssetConfig {
  /** composite: primitive parts; gltf: a model file with a composite fallback; procedural: a stylized generator in src/art. */
  type?: 'composite' | 'gltf' | 'procedural';
  label?: string;
  /** Composite parts; on a gltf asset these are drawn on top of the model (signs, labels, glow). */
  parts?: AssetPartConfig[];
  url?: string;
  /** Named model inside a kit file (models/kits/*.glb); omit for a single-model file. */
  node?: string;
  fallback?: string;
  /** Longest side in metres (model files only). */
  normalize?: number;
  /** Height in metres (model files only; wins over normalize). */
  height?: number;
  /** Uniform scale of the model (after normalize / height). */
  scale?: number;
  /** Turn of the model about its up axis, degrees (front should face +Z). */
  yaw?: number;
  /** Shift of the fitted model in the asset's frame, metres (e.g. a lamp's pole onto the origin). */
  offset?: number[];
  /** Leaves flutter, branches and plants sway with the wind (by material name: leaves / bark / grass / flowers). */
  wind?: boolean;
  /** Placed colour tints a model's texture (default: models keep their painted colours). */
  tintModel?: boolean;
  /** Emissive glow of a model's materials, e.g. a lantern or a lit screen: colour and strength. */
  glow?: [string, number];
  /** Height of the point a hanging thing hangs from (a shirt's shoulders), above its origin. */
  hangTop?: number;
  /** Washing on a line: it moves like cloth pinned along its top edge (see ToonMaterial.cloth). */
  cloth?: boolean;
  /** Procedural generator (tree, bush, rock, log, stump, haystack) and its parameters. */
  generator?: string;
  params?: Record<string, unknown>;
  collider?: ColliderConfig;
  /** Several blocking shapes where one would close the way (a gate's two pylons with the road between them). */
  colliders?: ColliderConfig[];
  slots?: number[][];
  footprint?: number[];
  /** A structure (wall, gate, door frame): never shrinks away for a data chart (see PlacedObjectConfig.fixed). */
  fixed?: boolean;
  /** Idle motion of every placement of this asset (a placement's own `motion` wins). */
  motion?: MotionConfig;
}

export interface AssetRegistryConfig {
  assets: Record<string, AssetConfig>;
}

export interface EnvColorsConfig {
  skyTop: string;
  skyHorizon: string;
  fogColor: string;
  fogNear: number;
  fogFar: number;
  sunColor: string;
  sunIntensity: number;
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  starAmount: number;
  exposure: number;
  /**
   * Height of the sun above the horizon and its bearing (degrees; bearing 0 = straight ahead along the road,
   * positive to the right). A low sun throws the long soft shadows of an evening yard. Default 51° / -48°.
   */
  sunElevation?: number;
  sunAzimuth?: number;
}

export interface PathSpec {
  turns: number;
  latStart: number;
  latEnd: number;
  lonStart: number;
  wiggleAmp: number;
  wiggleFreq: number;
  /**
   * Branch roads (支线): where the road leaves the spiral between two memories, loops out over the empty land between
   * its turns (or up off the ground) and comes back to the spiral a few metres on. Everything after a detour keeps
   * its place on the planet; its arc lengths grow by what the detour adds (see PlanetPath).
   */
  detours?: DetourSpec[];
}

/**
 * One branch road. `points`: [σ, x, lift] beside the spiral as it is laid without detours (σ its arc length, x metres
 * to its right, lift metres above the ground); the first and the last stand on the spiral (x 0, lift 0) where the
 * detour leaves it and joins it again, the curve runs smoothly through all of them (tools/map/detour.ts lays them).
 */
export interface DetourSpec {
  id: string;
  points: number[][];
  /** The structure under the road where it is lifted off the ground (a plank bridge, a viaduct, a gangway). */
  deck?: DeckSpec;
  /**
   * The junction reads as a fork (V15.1): the main road is drawn going straight on from where the branch leaves it to
   * where it comes back (not walked: the way on is the branch), the road past the branch is laid from the junction
   * on, and the memory after the branch is built from there, standing at the end of the main road.
   */
  fork?: boolean;
  /**
   * V18: at a fork, a barrier across the main road going straight on, `at` metres along it past where the branch leaves
   * it (on the spiral; its pieces' `ds` from there: a sign at the turn itself is a few metres back): the memory ahead can
   * be seen over it, but the way on is the branch first. It gets out of the way as the branch comes back to the junction.
   */
  barrier?: GateBarrierConfig & { at?: number };
}

export interface DeckSpec {
  /** plank: boards on thin stilts; concrete: a slab on piers; steel: a gangway of grey steel. */
  style?: 'plank' | 'concrete' | 'steel';
  /** Thickness of the deck under the road surface (m). */
  depth?: number;
  /** Railings along both edges: their height (m), false for none. */
  railing?: number | false;
  /** Metres between the supports down to the ground (0: none). */
  piers?: number;
}

export interface PlayerSettingsConfig {
  eyeHeight: number;
  walkSpeed: number;
  runSpeed: number;
  radius: number;
  backtrack: number;
  mouseSensitivity: number;
  fov: number;
  headBob: number;
  steerAssist: number;
}

/**
 * The main menu the game opens on: the little planet floating still in the middle of space, the `title` above it
 * and the way in below. `intro`: seconds of the planet coming out of the dark before they appear.
 */
export interface OpeningConfig {
  intro?: number;
  title: string;
}

/** The closing sequence: the camera flies from the platform out to the whole planet (seconds from its start). */
export interface EndingConfig {
  /** Total length; the end screen follows. */
  duration: number;
  /** Seconds of the flight out. */
  flight: number;
  /** When the last train starts to move. */
  trainAt: number;
  /** Where the camera first turns to look (absolute arc length, metres from the road centre, height): the departing train. */
  look?: { s: number; x: number; h: number };
  /**
   * Boarding: the journey ends as the player steps through the train's open door. For `time` seconds the view stays
   * inside the car: it steps over the sill (`through`) to `inside` (absolute s, x, eye height), glances into the car
   * (`glance`), turns back to the platform (`look`) while the door closes (`doorAt`: start and end) and the train
   * starts; then a blink, and the flight leaves from outside.
   */
  board?: { inside: number[]; look: number[]; time: number; doorAt?: number[]; through?: number[]; glance?: number[] };
  /** Start and end of the light running along the whole road. */
  wave: number[];
  /** Start and end of the light crossing the planet back to the road's start. */
  home: number[];
  title: string;
  subtitle: string;
  titleAt: number;
  /** Track that plays over it. */
  music?: string;
  lines: Array<{ text: string; at: number; dur: number; style?: string }>;
  /** One landmark per memory, rising beside the road as the light passes (`x`: metres from the road, `top`: its height). */
  landmarks: Array<{ node: string; asset: string; s?: number; x?: number; yaw?: number; scale?: number; top?: number; label?: string }>;
}

/**
 * The title card a new journey opens with (seconds): `quiet` of plain black, the line fading in over `fadeIn`,
 * held for `hold`, fading out over `fadeOut`; then the road shows through as the black lifts over `reveal`, the
 * player already in control. Continuing a saved journey skips it.
 */
export interface PrologueConfig {
  text: string;
  /** Its words switched off (the console's 文本 tab): the black plays as timed, empty. */
  hidden?: boolean;
  quiet: number;
  fadeIn: number;
  hold: number;
  fadeOut: number;
  reveal: number;
}

/**
 * The interactive opening of a new journey, after the black title card (src/prelude): a seat on the train home, an old
 * envelope on the seat beside it with a photograph inside; the photograph of the first memory's gate comes alive and
 * fills the view, and the view backs away from it down the road to where the journey begins, where the player takes
 * over. Places are [s, x, h] on the road (absolute arc length).
 */
export interface PreludeConfig {
  /** The first memory (its title labels the journey's first save). */
  node: string;
  /**
   * Where the photograph was taken: its eye and the point it looks at, [s, x, h], and its lens (vertical degrees,
   * default the game's own). Without it, the photograph is taken `back` metres ahead of the player's eyes.
   */
  photo?: { eye: number[]; look: number[]; fov?: number };
  /**
   * Where the player takes over, on the road: `at` [s, x] (absolute; default the spawn) and the point the view rests
   * on, `look` [s, x, h] (default: down the road, as at any start).
   */
  land: { at?: number[]; look?: number[] };
  /** Without `photo`: metres ahead of the player's eyes the photograph is taken from (along the view, at eye height). */
  back?: number;
  /** Seconds of the scripted moments (the player's own pace sets the rest); `step`: from the photograph to the eyes. */
  times?: { lift?: number; draw?: number; still?: number; alive?: number; enter?: number; step?: number };
}

/** How a figure of the end is drawn and moves (see EndingData). */
export type FinaleChartKind =
  | 'columns' | 'dots' | 'ring' | 'grid' | 'area' | 'bars' | 'nested' | 'stack' | 'growth' | 'slope' | 'kpi' | 'journey' | 'cards' | 'network'
  | 'liquid' | 'bubbles' | 'line' | 'gauge' | 'icons' | 'dumbbell' | 'radial' | 'flip' | 'clock';

/** Figures of one dataset in a chart of the end: its values by key, all read from statistics.json. */
export interface FinaleDataRef {
  dataset: string;
  keys: string[];
  /** The year line for keys that are not a time themselves (农村居民人均纯收入 → 1993). */
  year?: string;
  /** Year line per key (before `year`). */
  years?: Record<string, string>;
  /** What was measured, per key (default: the dataset's name, or the key when it names the measure). */
  labels?: Record<string, string>;
  /** Decimals to show (5 → 5.0). */
  digits?: number;
}

/**
 * One chart of the end, in the order of the journey. `timing`: seconds in, built, held, out (default by chart).
 * Chart options: `per` (dots: one dot is this many units; icons: one little figure), `legend`, `scale` / `tick`
 * (journey: minutes of the time scale and between its ticks; network: length of the scale), `from` / `to` (journey,
 * clock: the stations), `change` (kpi: the second dataset is the change, up or down; `note`: 同比 read from the
 * dataset's note), `settle` (columns: slowing down as they near their value).
 */
export interface FinaleSceneConfig {
  /** false: left out of the end (switched off in the console's 数据展示 tab). */
  enabled?: boolean;
  /** Memory that showed the figures. */
  node: string;
  chart: FinaleChartKind;
  data: FinaleDataRef[];
  title?: string;
  year?: string;
  /** false: no scope note; a string: these words instead of the datasets' notes (words only, no figures of their own). */
  note?: boolean | string;
  timing?: [number, number, number, number];
  per?: number;
  legend?: string;
  scale?: number;
  tick?: number;
  from?: string;
  to?: string;
  change?: 'up' | 'down' | 'note';
  settle?: boolean;
}

/**
 * The end after the player steps into the last train (seconds from boarding): the boarding plays, the view brightens
 * to pure white from `whiteAt` over `whiteFade`, after `creditsDelay` the figures of the journey play as moving
 * charts (`scenes`, their seconds times `pace`), the white rests `titleDelay`, the title fades in over `titleFade`
 * and stays `titleHold`, then the way back appears.
 */
export interface FinaleConfig {
  whiteAt: number;
  whiteFade: number;
  creditsDelay: number;
  /** All chart times multiplied by this (1: as set). */
  pace?: number;
  titleDelay: number;
  titleFade: number;
  titleHold: number;
  title: string;
  /** A faint rolling train under the white (a bed recording): in as the car moves off, out over `fadeOut` once the charts begin. */
  trainBed?: { sample: string; gain: number; fadeOut: number };
  /** Level of the end music while the charts play (0..1 of the music volume). */
  musicLevel?: number;
  scenes: FinaleSceneConfig[];
  /** Datasets a memory showed that the end leaves out on purpose (dataset → why). */
  skip?: Record<string, string>;
}

export interface WorldConfig {
  contentVersion: number;
  title: string;
  planet: { radius: number; detail: number; baseColor: string; colorVariance: number; seed: number };
  horizon?: HorizonConfig;
  path: PathSpec;
  road: { width: number; color: string; edgeColor: string; walkMargin: number; style?: RoadStyle };
  player: PlayerSettingsConfig;
  environment: EnvColorsConfig;
  spawnS: number;
  decorations: { trees: number; rocks: number; flowers: number; clouds: number; seed: number; clearance: number };
  texts: TextConfig[];
  opening: OpeningConfig;
  /** The title card a new journey opens with. */
  prologue: PrologueConfig;
  /** What follows the title card on a new journey: the train, the photograph, the flight into the first yard. */
  prelude?: PreludeConfig;
  /** Reaching `s` starts the closing sequence (`ending`); the end screen follows it. */
  /**
   * The end of the journey: reaching arc length `s` starts the ending, or, with `door`, stepping into it (from `s0`
   * to `s1`, beyond `x0`: the open door of the last train); the player can walk up to `s` - 2. `finale`: after
   * boarding, the white and the credits (the boarding's ride plays first); without it the older flight out to the
   * whole planet (`ending`) and the end panel (`title`, `body`).
   */
  end: { s: number; title: string; body?: string; ending: EndingConfig; finale?: FinaleConfig; door?: { s0: number; s1: number; x0: number } };
  /** Background music: the track of the opening and menus, and every track with its source and licence. */
  music?: { menu?: string; tracks: Record<string, MusicTrack> };
  tuning: { textScale: number; transformIntensity: number; textOpacity?: number; pixelate?: number; cullDistance?: number; revealTime?: number; revealRise?: number; revealFov?: number };
  /** Strength of the visual effects (editor “特效调试”), see effects/fxTuning. */
  fx?: { particles?: number; steam?: number; dust?: number; ambient?: number; lamps?: number };
  /**
   * What shows at all (the console's 文本 / 数据展示 tabs; each defaults to true): `data` the memories' data shows,
   * `charts` the end's moving charts, `texts` the 3D lines (the road's, the memories', the bridges between them),
   * `titles` the memory's title as it begins.
   */
  display?: { data?: boolean; charts?: boolean; texts?: boolean; titles?: boolean };
  /**
   * V24: the words of the prompts every memory shares (the console's 提示 tab, see core/Hints): `approach`, `walkOn`,
   * `walkWait`, `reveal`, `gate`, `order` at the foot of the screen; the opening's lessons (`walk`, `look`, `click`,
   * `drag`, each with a `…Touch` for fingers); `backtrack` at the top; `gesture.<kind>` beside a thing being worked.
   * A memory's own hints stay in its node.json.
   */
  hints?: Record<string, string>;
}

// ---- audio (src/data/audio.json, see systems/AudioManager) ---------------------------------------------

/** One playable sound: recordings picked at random (never twice in a row), or a synthesized palette sound. */
export interface SoundDef {
  /** Recording keys: public/audio/sfx/<key>.mp3. */
  samples?: string[];
  /** Synthesized sound used while a recording loads, or alone without recordings (AudioSystem palette name). */
  proc?: string;
  /** Also play the synthesized sound under the recording. */
  layer?: boolean;
  gain?: number;
  procGain?: number;
  /** Playback rate range picked at random each time (pitch variation). */
  pitch?: [number, number];
  rate?: number;
  /** Play a part of the recording: [start, duration] in seconds (start -1 = a random part). */
  slice?: [number, number];
  /** Seconds before the same sound may play again. */
  minInterval?: number;
  /** false: never placed in the world (a UI sound). */
  spatial?: boolean;
}

export interface BedConfig {
  sample: string;
  gain?: number;
}

/** A memory layer: its level follows the node's memory progress from `from` to `to`. */
export interface MemoryLayerConfig {
  /** A looping recording, or a synthesized layer: drone, hum, hiss (steam), rumble (stretching walls), noise, shimmer. */
  sample?: string;
  proc?: 'drone' | 'hum' | 'hiss' | 'rumble' | 'noise' | 'shimmer';
  from: number;
  to: number;
  gain?: number;
  /** Playback rate at `from` and `to` (a rhythm speeding up). */
  rate?: [number, number];
  /** Drone / hum pitch (Hz) at `from` and `to`. */
  freq?: [number, number];
  /** Filter cutoff (Hz) at `from` and `to`. */
  cutoff?: [number, number];
  /** Share sent into the reverb. */
  reverb?: number;
  /** Mixed with the ambience (default: with the effects). */
  bus?: 'ambient' | 'sfx';
}

/** A looping sound standing in the world (node-relative s, x, h), fading with distance. */
export interface SoundSourceConfig {
  sample?: string;
  proc?: 'hiss' | 'hum';
  s: number;
  x: number;
  h?: number;
  gain?: number;
  rate?: number;
  /** Distance (m) at full level and beyond which it no longer gets quieter. */
  ref?: number;
  max?: number;
  /** Only from this memory progress on (to `to`). */
  from?: number;
  to?: number;
  /** Silent for good once the memory has come this far (a rattling gearbox, fixed). */
  until?: number;
}

export interface NodeAudioConfig {
  /** Ambience beds of this node (default: the beds of its ambience profile). */
  beds?: BedConfig[];
  /** Sound names inside this node mapped to their own recordings (a sample key, a global name or a definition). */
  sounds?: Record<string, string | SoundDef>;
  memory?: MemoryLayerConfig[];
  sources?: SoundSourceConfig[];
  /** Reverb the memory adds to everything (an endless corridor), reached as the memory deepens. */
  reverb?: number;
}

export interface AudioConfig {
  /** Seconds the ambience beds take to crossfade. */
  crossfade: number;
  /** Level of the synthesized ambience loops under the recorded beds. */
  procedural: number;
  /** Most one-shots playing at once (the oldest stops). */
  voices: number;
  spatial: { ref: number; max: number; rolloff: number };
  /** Ambience profile (node `ambience`) → recorded beds. */
  profiles: Record<string, BedConfig[]>;
  sounds: Record<string, SoundDef>;
  nodes: Record<string, NodeAudioConfig>;
}

// ---- model review (src/data/review.json, editor “模型审查”) --------------------------------------------------

export type ReviewStatus = 'Pass' | 'NeedsFix' | 'Replaced' | 'Blocked';

export interface ReviewEntry {
  status: ReviewStatus;
  note?: string;
}

export interface ReviewConfig {
  /** Asset id → the result of its last check. */
  assets: Record<string, ReviewEntry>;
}

export interface GameConfig {
  world: WorldConfig;
  scenes: ScenesConfig;
  statistics: StatisticsConfig;
  assets: AssetRegistryConfig;
  audio: AudioConfig;
  review: ReviewConfig;
}

const OVERRIDE_KEY = 'life-planet.config-override.v1';

interface StoredOverride {
  baseContentVersion: number;
  /** Fingerprint of the shipped configuration the snapshot was edited from (a newer release makes it stale). */
  baseHash?: number;
  savedAt: number;
  config: GameConfig;
}

let shippedHash: number | null = null;

/** Fingerprint of the configuration shipped with this build (fixed at runtime, computed once). */
function baseHash(base: GameConfig): number {
  shippedHash ??= hashString(JSON.stringify(base));
  return shippedHash;
}

type RawNode = Partial<SceneConfig> & {
  pathStart?: number;
  pathEnd?: number;
  interactionType?: InteractionConfig['type'];
  interactionConfig?: Omit<InteractionConfig, 'type'> & { type?: InteractionConfig['type'] };
  memoryEffect?: EffectConfig[];
  narrativeTexts?: TextConfig[];
};

/**
 * Accept the StoryNode field names used in the design brief (pathStart/pathEnd,
 * interactionType/interactionConfig, memoryEffect, narrativeTexts) as aliases.
 */
export function normalizeNode(raw: RawNode): SceneConfig {
  const node = { ...raw } as RawNode;
  if (!node.pathRange && typeof node.pathStart === 'number' && typeof node.pathEnd === 'number') node.pathRange = [node.pathStart, node.pathEnd];
  if (!node.interaction && (node.interactionType || node.interactionConfig)) {
    node.interaction = { ...(node.interactionConfig ?? {}), type: node.interactionType ?? node.interactionConfig?.type ?? 'none' } as InteractionConfig;
  }
  if (!node.memoryEffects && node.memoryEffect) node.memoryEffects = node.memoryEffect;
  if (!node.narrative && node.narrativeTexts) node.narrative = node.narrativeTexts;
  delete node.pathStart;
  delete node.pathEnd;
  delete node.interactionType;
  delete node.interactionConfig;
  delete node.memoryEffect;
  delete node.narrativeTexts;
  node.environment = node.environment ?? { objects: [] };
  node.narrative = node.narrative ?? [];
  return node as SceneConfig;
}

export function defaultConfig(): GameConfig {
  const scenes = loadSceneModules();
  const assets = { ...(assetsJson as unknown as AssetRegistryConfig).assets, ...(scenes.assets as Record<string, AssetConfig>) };
  return deepClone({
    world: worldJson as unknown as WorldConfig,
    scenes: { nodes: scenes.nodes.map((n) => normalizeNode(n as RawNode)).sort((a, b) => a.pathRange[0] - b.pathRange[0]) },
    statistics: statisticsJson as unknown as StatisticsConfig,
    assets: { assets },
    audio: audioJson as unknown as AudioConfig,
    review: reviewJson as unknown as ReviewConfig,
  });
}

export interface LoadedConfig {
  config: GameConfig;
  overridden: boolean;
  staleOverride: boolean;
}

/** Load the default JSON configuration, applying an editor snapshot if one matches this content version. */
export function loadConfig(): LoadedConfig {
  const base = defaultConfig();
  try {
    const raw = window.localStorage.getItem(OVERRIDE_KEY);
    if (!raw) return { config: base, overridden: false, staleOverride: false };
    const stored = JSON.parse(raw) as StoredOverride;
    // A snapshot replaces the whole configuration: one edited from an older release would undo its content.
    if (stored.baseContentVersion !== base.world.contentVersion || stored.baseHash !== baseHash(base) || !isGameConfig(stored.config)) {
      return { config: base, overridden: false, staleOverride: true };
    }
    stored.config.scenes.nodes = stored.config.scenes.nodes.map((n) => normalizeNode(n as RawNode));
    stored.config.audio ??= base.audio;
    stored.config.review ??= base.review;
    return { config: stored.config, overridden: true, staleOverride: false };
  } catch {
    return { config: base, overridden: false, staleOverride: false };
  }
}

export function saveConfigOverride(config: GameConfig): boolean {
  try {
    const base = shippedHash === null ? defaultConfig() : null;
    const stored: StoredOverride = {
      baseContentVersion: (worldJson as unknown as WorldConfig).contentVersion,
      baseHash: base ? baseHash(base) : shippedHash!,
      savedAt: Date.now(),
      config,
    };
    window.localStorage.setItem(OVERRIDE_KEY, JSON.stringify(stored));
    return true;
  } catch {
    return false;
  }
}

export function clearConfigOverride(): void {
  try {
    window.localStorage.removeItem(OVERRIDE_KEY);
  } catch {
    /* storage unavailable */
  }
}

export function isGameConfig(value: unknown): value is GameConfig {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<GameConfig>;
  return Boolean(
    v.world && typeof v.world === 'object'
    && v.scenes && Array.isArray(v.scenes.nodes)
    && v.statistics && typeof v.statistics.datasets === 'object'
    && v.assets && typeof v.assets.assets === 'object',
  );
}

const KNOWN_STEPS = new Set<StepType>(['click', 'drag', 'rotate', 'hold', 'trace', 'wipe', 'align', 'slide', 'sweep', 'retie', 'choose', 'look']);
const KNOWN_EFFECTS = new Set<EffectType>(['replace', 'duplicate', 'blend', 'infinite', 'fov', 'particles', 'stretch', 'appear', 'shift', 'spin', 'ambience', 'lamps', 'drive', 'screen', 'digitize', 'ink', 'fold', 'topple', 'fly']);
const KNOWN_STAGES = new Set<DataStageConfig['type']>(['crowd', 'proportion', 'units', 'bars', 'dissipate', 'pause']);
const KNOWN_ROLES = new Set<FigureRole>(['pupil', 'student', 'graduate', 'worker', 'vendor', 'farmer', 'office', 'passenger', 'phone', 'none']);
const KNOWN_CLEARS = new Set<GateClear>(['collapse', 'scatter', 'slide', 'sink', 'lift', 'stay', 'swing', 'move', 'fold']);

/** A barrier's pieces: their models, and what each of the V20 ways out needs (a hinge, a glide, a gate's length). */
function checkBarrier(barrier: GateBarrierConfig, where: string, problems: string[], config: GameConfig, tags: ReadonlySet<string> | null): void {
  if (!KNOWN_CLEARS.has(barrier.clear)) problems.push(`${where}: 未知的障碍解除方式 ${barrier.clear}`);
  barrier.pieces.forEach((p, i) => {
    const what = `${where} 障碍第 ${i + 1} 件`;
    if (p.asset && !config.assets.assets[p.asset]) problems.push(`${what} 引用了不存在的资产 ${p.asset}`);
    if (!p.asset && !p.make) problems.push(`${what} 没有模型`);
    const clear = p.clear ?? (p.make === 'fold' ? 'fold' : barrier.clear);
    if (!KNOWN_CLEARS.has(clear)) problems.push(`${what}: 未知的解除方式 ${clear}`);
    if (clear === 'swing' && !(p.hinge && Number.isFinite(p.hinge.angle))) problems.push(`${what}: swing 需要 hinge`);
    if (clear === 'move' && !(Array.isArray(p.move) && p.move.length === 3)) problems.push(`${what}: move 需要 [右, 上, 前] 三个数`);
    if (p.make === 'fold' && !(p.width && p.width > 0.5)) problems.push(`${what}: 伸缩门需要 width`);
  });
  if (tags) for (const tag of barrier.tags ?? []) if (!tags.has(tag)) problems.push(`${where}: 障碍跟随下沉的标签 ${tag} 没有物体`);
}

/** Sanity checks reported to the editor; problems never throw at players. */
export function validateConfig(config: GameConfig): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  let lastEnd = -Infinity;
  let lastYear = -Infinity;
  for (const node of config.scenes.nodes) {
    if (ids.has(node.id)) problems.push(`节点 ${node.id} 重复`);
    ids.add(node.id);
    const [a, b] = node.pathRange;
    if (!(b > a)) problems.push(`${node.id}: pathRange 无效`);
    if (a < lastEnd) problems.push(`${node.id}: 与上一节点的路径范围重叠`);
    if (node.year < lastYear) problems.push(`${node.id}: 年份 ${node.year} 早于上一个节点`);
    lastEnd = b;
    lastYear = node.year;
    const checkAsset = (asset: string, where: string) => {
      if (!config.assets.assets[asset]) problems.push(`${node.id}: ${where} 引用了不存在的资产 ${asset}`);
    };
    for (const obj of node.environment.objects) checkAsset(obj.asset, obj.id);
    const rig = node.interaction?.rig ?? [];
    const rigIds = new Set(rig.map((o) => o.id));
    for (const obj of rig) {
      checkAsset(obj.asset, obj.id);
      if (obj.follow && !node.environment.objects.some((o) => o.id === obj.follow)) problems.push(`${node.id}: ${obj.id} 跟随的物体 ${obj.follow} 不存在`);
    }
    const steps = [...(node.interaction?.steps ?? []), ...(node.interaction?.finale ?? [])];
    const cycles = Math.max(1, node.interaction?.cycles ?? 1);
    const refs = (step: InteractionStepConfig): Array<[string, string]> => {
      const out: Array<[string, string]> = [['交互目标', step.target]];
      if (step.to) out.push(['拖放目标', step.to]);
      for (const option of step.options ?? []) out.push(['选项', option]);
      for (const [option, actions] of Object.entries(step.wrong ?? {})) {
        // (`*`: any other wrong option)
        if (option !== '*') out.push(['选项', option]);
        for (const action of actions) for (const id of [action.show, action.hide, action.pulse]) if (id) out.push(['动作', id]);
      }
      for (const d of step.during ?? []) {
        if (d.shrink) out.push(['during', d.shrink]);
        if (d.grow) out.push(['during', d.grow]);
      }
      for (const action of [...(step.onBegin ?? []), ...(step.onComplete ?? []), ...(step.onLoose ?? [])]) {
        for (const id of [action.show, action.hide, action.reset, action.squash, action.pulse, action.morph?.id, action.move?.id, action.move?.toward, action.turn?.id, action.burst?.id, action.deposit?.from, action.deposit?.into, action.tighten?.id, action.hold?.id, action.stow?.id, action.stow?.into, action.drop, action.swap?.from, action.swap?.to]) {
          if (id) out.push(['动作', id]);
        }
      }
      return out;
    };
    const placedIds = new Set(node.environment.objects.map((o) => o.id));
    const placedTags = new Set(node.environment.objects.flatMap((o) => o.tags ?? []));
    for (const step of steps) {
      if (!KNOWN_STEPS.has(step.type)) problems.push(`${node.id}: 未知交互类型 ${step.type}`);
      if (step.type === 'look' && !step.look?.at && step.look?.pitch === undefined) problems.push(`${node.id}: 看一看的步骤需要 look.at 或 look.pitch`);
      if (step.type === 'retie') {
        const line = rig.find((o) => o.id === step.target);
        if (!line?.tether?.via) problems.push(`${node.id}: 重新系绳的目标 ${step.target} 需要带 via 的 tether`);
        if (!step.to) problems.push(`${node.id}: 重新系绳缺少固定点 to`);
      }
      for (const [where, ref] of refs(step)) {
        for (let c = 0; c < cycles; c++) {
          // (`{prev}`: the object of the cycle before, none in the first)
          if (ref.includes('{prev}') && c === 0) continue;
          const id = ref.replace(/\{cycle\}/g, String(c)).replace(/\{prev\}/g, String(c - 1));
          if (!rigIds.has(id)) problems.push(`${node.id}: ${where} ${id} 不在 rig 中`);
          if (!ref.includes('{cycle}') && !ref.includes('{prev}')) break;
        }
      }
      for (const ref of step.beacons ?? []) {
        for (let c = 0; c < cycles; c++) {
          const id = ref.replace(/\{cycle\}/g, String(c));
          const found = id.startsWith('tag:') ? placedTags.has(id.slice(4)) : rigIds.has(id) || placedIds.has(id);
          if (!found) problems.push(`${node.id}: 提示发光的目标 ${id} 不存在`);
          if (!ref.includes('{cycle}')) break;
        }
      }
      if (step.requireWalk && node.gate && (node.interaction?.anchor ?? 'world') === 'world') {
        const target = rig.find((o) => o.id === step.target.replace(/\{cycle\}/g, '0'));
        if (target && target.s + step.requireWalk > node.gate.s) problems.push(`${node.id}: 步骤要求走 ${step.requireWalk} 米会越过关卡门`);
      }
    }
    if (node.interaction?.type === 'repeat' && steps.length === 0) problems.push(`${node.id}: 重复交互没有步骤`);
    const walkTo = node.interaction?.walk?.to ?? (node.interaction?.type === 'walk' ? node.interaction.to : undefined);
    if (node.gate && walkTo !== undefined && walkTo > node.gate.s - 0.5) problems.push(`${node.id}: 行走进度终点 ${walkTo} 在关卡门 ${node.gate.s} 之后，无法完成`);
    const reach = node.completionCondition?.reachS;
    if (node.gate && reach !== undefined && reach > node.gate.s - 0.5) problems.push(`${node.id}: completionCondition.reachS 在关卡门之后`);
    for (const fx of node.memoryEffects ?? []) {
      if (!KNOWN_EFFECTS.has(fx.type)) problems.push(`${node.id}: 未知变形类型 ${fx.type}`);
      if (fx.with) checkAsset(fx.with, `effect ${fx.type}`);
      if (fx.asset) checkAsset(fx.asset, `effect ${fx.type}`);
    }
    for (const stage of node.dataEvent?.stages ?? []) {
      const ds = stage.dataset ? config.statistics.datasets[stage.dataset] : undefined;
      if (stage.dataset && !ds) problems.push(`${node.id}: 数据集 ${stage.dataset} 不存在`);
      if (!KNOWN_STAGES.has(stage.type)) problems.push(`${node.id}: 未知数据阶段 ${stage.type}`);
      for (const key of [stage.key, stage.partKey, ...(stage.keys ?? [])]) {
        if (ds && key !== undefined && typeof ds.values[key] !== 'number') problems.push(`${node.id}: 数据集 ${stage.dataset} 没有 ${key}`);
      }
      if (stage.type === 'units' && !(stage.unitValue && stage.unitValue > 0)) problems.push(`${node.id}: units 阶段缺少 unitValue`);
      for (const role of [stage.figure?.all, stage.figure?.part, stage.figure?.rest]) {
        if (role && !KNOWN_ROLES.has(role)) problems.push(`${node.id}: 未知的人物职业 ${role}`);
      }
      if (stage.asset) checkAsset(stage.asset, 'data stage');
      if (stage.assetOn) checkAsset(stage.assetOn, 'data stage');
      if (ds && stage.asideKey !== undefined && typeof ds.values[stage.asideKey] !== 'number') problems.push(`${node.id}: 数据集 ${stage.dataset} 没有 ${stage.asideKey}`);
    }
    if (node.pace) {
      for (const mode of paceModes(node.pace)) if (!(PACE_MODES as readonly string[]).includes(mode)) problems.push(`${node.id}: 未知的节奏模式 ${mode}`);
      for (const key of PACE_KNOBS) {
        const v = node.pace[key];
        if (v === undefined) continue;
        const tempo = key.endsWith('Tempo');
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || (tempo && (v < 0.4 || v > 2.5))) problems.push(`${node.id}: 节奏参数 ${key} 应为${tempo ? ' 0.4–2.5 之间的倍数' : '不小于 0 的秒数'}`);
      }
    }
    if (node.dataEvent && !node.dataEvent.source) problems.push(`${node.id}: 数据事件缺少来源`);
    const morph = node.transitionToNext?.morph;
    if (morph) {
      checkAsset(morph.from, 'transition');
      checkAsset(morph.to, 'transition');
    }
    if (node.gate && (node.gate.s < 0 || node.gate.s > b - a + 0.01)) problems.push(`${node.id}: 关卡门不在节点范围内`);
    if (node.gate?.barrier) checkBarrier(node.gate.barrier, `${node.id} 关卡门`, problems, config, placedTags);
    if (node.gate?.follow && !placedTags.has(node.gate.follow)) problems.push(`${node.id}: 关卡门跟随的标签 ${node.gate.follow} 没有物体`);
    if (node.gate?.clearance !== undefined && (node.gate.clearance < 0.8 || node.gate.clearance > node.gate.s)) problems.push(`${node.id}: 关卡门的停步距离 ${node.gate.clearance} 不合理`);
    const look = node.lookGate;
    if (look) {
      if (look.s < 0 || look.s > b - a) problems.push(`${node.id}: 看一看的停步处不在节点范围内`);
      if (!look.at && look.pitch === undefined) problems.push(`${node.id}: 看一看需要 at 或 pitch`);
      if (!look.hint) problems.push(`${node.id}: 看一看缺少提示`);
    }
    const stop = node.reveal?.stop;
    if (stop !== undefined && node.gate && stop > node.gate.s) problems.push(`${node.id}: reveal.stop 在关卡门之后`);
  }
  for (const d of config.world.path.detours ?? []) if (d.barrier) checkBarrier(d.barrier, `岔路 ${d.id}`, problems, config, null);
  // The title card and the end: every time a number of seconds.
  const seconds = (what: string, v: unknown): void => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) problems.push(`${what} 应为不小于 0 的秒数`);
  };
  const prologue = config.world.prologue;
  if (prologue) {
    if (!prologue.text?.trim()) problems.push('开场黑屏字幕没有文字');
    for (const k of ['quiet', 'fadeIn', 'hold', 'fadeOut', 'reveal'] as const) seconds(`开场黑屏字幕 ${k}`, prologue[k]);
  }
  // The carriage before the first memory: its node, and its times in seconds.
  const prelude = config.world.prelude;
  if (prelude) {
    if (!config.scenes.nodes.some((n) => n.id === prelude.node)) problems.push(`列车序章：节点 ${prelude.node} 不存在`);
    for (const [k, v] of Object.entries(prelude.times ?? {})) seconds(`列车序章 ${k}`, v);
    if (prelude.back !== undefined && !(prelude.back >= 0 && prelude.back <= 6)) problems.push('列车序章 back（镜头后退距离）应在 0–6 米之间');
    if (!Array.isArray(prelude.land?.look) || prelude.land.look.length < 2) problems.push('列车序章 land.look 应为 [s, x, h]');
  }
  // The closing credits show every figure the memories showed (from statistics.json), each once.
  const finale = config.world.end.finale;
  if (finale) {
    for (const k of ['whiteAt', 'whiteFade', 'creditsDelay', 'titleDelay', 'titleFade', 'titleHold'] as const) seconds(`片尾 ${k}`, finale[k]);
    if (finale.pace !== undefined && !(finale.pace > 0)) problems.push('片尾 pace 应大于 0');
    const kinds = new Set(['columns', 'dots', 'ring', 'grid', 'area', 'bars', 'nested', 'stack', 'growth', 'slope', 'kpi', 'journey', 'cards', 'network', 'liquid', 'bubbles', 'line', 'gauge', 'icons', 'dumbbell', 'radial', 'flip', 'clock']);
    const shown = new Set<string>();
    for (const scene of finale.scenes ?? []) {
      if (!kinds.has(scene.chart)) problems.push(`片尾图表：${scene.node} 的图表类型 ${scene.chart} 不存在`);
      if (scene.timing) scene.timing.forEach((v, i) => seconds(`片尾图表 ${scene.node} timing[${i}]`, v));
      for (const e of scene.data) {
        const ds = config.statistics.datasets[e.dataset];
        if (!ds) { problems.push(`片尾图表：数据集 ${e.dataset} 不存在`); continue; }
        for (const key of e.keys) {
          if (typeof ds.values[key] !== 'number') problems.push(`片尾图表：数据集 ${e.dataset} 没有 ${key}`);
          if (shown.has(`${e.dataset}|${key}`)) problems.push(`片尾图表：${e.dataset} ${key} 重复`);
          shown.add(`${e.dataset}|${key}`);
        }
      }
    }
    for (const node of config.scenes.nodes) {
      for (const stage of node.dataEvent?.stages ?? []) {
        if (!stage.dataset || finale.skip?.[stage.dataset]) continue;
        for (const key of [stage.key, stage.partKey, ...(stage.keys ?? [])]) {
          if (key !== undefined && !shown.has(`${stage.dataset}|${key}`)) problems.push(`片尾图表缺少 ${node.id} 的 ${stage.dataset} ${key}`);
        }
      }
    }
  }
  for (const [key, ds] of Object.entries(config.statistics.datasets)) {
    // An index (e.g. 2024=100) has no unit; its name states the base instead.
    if (ds.unit === undefined || (!ds.unit && !/(=|＝|为)100/.test(ds.name))) problems.push(`数据集 ${key} 缺少单位`);
    if (!ds.source) problems.push(`数据集 ${key} 缺少来源`);
  }
  return problems;
}
