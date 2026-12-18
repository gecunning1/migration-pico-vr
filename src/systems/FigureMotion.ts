import * as THREE from 'three';
import type { ArmPose, FigurePoseConfig } from '../core/Config';
import { clamp, damp, hashString, mulberry32, smoothstep } from '../core/math';

/*
 * FigureMotion: the body of every ordinary person in the scenes (tools/geo-kit/figure.py builds them jointed: thighs
 * on the hips, shins on the knees, shoes on the ankles, the torso on the waist, the head on the neck, upper arms on the
 * shoulders, forearms with the hands on the elbows). The data charts' little people are a separate system and never pass here.
 *
 * Whatever moves a figure (its patrol in IdleMotion, an interaction walking it somewhere, a memory effect), the legs
 * follow the ground it actually covers: the step cycle advances by the distance walked (so the feet do not slide),
 * the body is held at the height where the lower sole just touches the ground (it sinks between strides and rises
 * onto the heel as it lands: the feet neither sink in nor float), the sole stays flat through the stance, turning on
 * the spot is a few short steps. Standing, a figure breathes, shifts its weight from leg to leg now and then, looks
 * around, at the player who comes near, or at the person beside it; seated figures breathe and look around; and the
 * hands do what the figure is there for (picking beans, reading the paper, working the machine, the phone, kneading
 * dough, holding out the tablet). Arms that hold something keep their pose. What is carried hangs on the hand that
 * carries it, so hand and handle never part: a bag hangs straight down and swings a little with the step, a suitcase
 * tilts about the hand so its wheels stay on the ground, and they roll with the ground covered. Every person has a
 * stride, an arm swing, a posture and a breath of their own, and starts on a step of their own: nobody moves in unison.
 *
 * V11, the face (tools/geo-kit/human.py builds it a mesh of its own with blend shapes, FACE_MORPHS): the eyes blink
 * (now and then, sometimes twice, and as the gaze jumps), lead the head to whatever it turns to and dart about it a
 * little; a person who has noticed the player looks at them with a lift of the brows, glances away now and then
 * instead of staring, tilts the head, and smiles as warmly as they are (PersonRole.warm). Busy hands draw the brows
 * together (focus). What an interaction does with a person gives them a mood for a while (figureExpress): the lost
 * freshman asks his way with a worried brow and a moving mouth, then thanks the player with a smile and a nod. And
 * every person stands in a soft contact shadow of their own (one instanced draw for all of them).
 *
 * V11.1, the people generated with Tripo (tools/geo-kit/kits/tripo_npc.py): one skinned surface each with a painted
 * face (no blend shapes, so the face above is skipped for them); they look, nod, tilt the head, talk with the free
 * hand and take the moods of an interaction with the body as before.
 */

const SEGMENTS = ['torso', 'head', 'armL', 'armR', 'foreL', 'foreR', 'thighL', 'thighR', 'shinL', 'shinR', 'footL', 'footR', 'bagL', 'bagR', 'case', 'wheels'] as const;
type Seg = (typeof SEGMENTS)[number];
const SEG_SET = new Set<string>(SEGMENTS);

/** What a figure does with its body (by model; L is the figure's -x side, as in the kit). */
export interface PersonRole {
  /** Sitting: the legs belong to the seat (no steps, no weight shifts). */
  seated?: boolean;
  steadyPose?: boolean;
  /** Arms that hold something (a hoe on the shoulder, a suitcase handle, a tablet): they keep their pose. */
  hold?: ReadonlyArray<'L' | 'R'>;
  /** Arms that swing only a little (a bag hanging at that side). */
  short?: ReadonlyArray<'L' | 'R'>;
  /** What the hands do: picking beans, reading the paper, working a machine, a phone, kneading dough, showing a tablet. */
  act?: 'pick' | 'read' | 'work' | 'phone' | 'knead' | 'show';
  /** A child: livelier. */
  kid?: boolean;
  /** How readily they smile at the player who comes to them (0..1, default 0.3). */
  warm?: number;
  /** Busy hands draw the brows together (0..1). */
  focus?: number;
}

/** The people of the scenes, by kit model. */
export const FIGURE_ROLES: Record<string, PersonRole> = {
  geoGrandma: { seated: true, act: 'pick', steadyPose: true, warm: 0.7 },
  geoDormKeeper: { seated: true, act: 'read', hold: ['L', 'R'], warm: 0.3, focus: 0.35 },
  geoPassengerSit: { seated: true, hold: ['L', 'R'], warm: 0.2 },
  geoFarmer: { hold: ['R'], warm: 0.6 },
  geoPupil: { kid: true, warm: 0.8 },
  geoPupilGirl: { kid: true, warm: 0.85 },
  geoTownsmanC: { short: ['L'], warm: 0.3 },
  geoTownswomanB: { short: ['R'], warm: 0.5 },
  geoTownswomanD: { short: ['L'], warm: 0.45 },
  geoOfficeMan: { short: ['R'], warm: 0.2 },
  geoVillagerUni: { short: ['R'], warm: 0.35 },
  geoMomVendor: { hold: ['L', 'R'], act: 'knead', warm: 0.8 },
  geoLeaver: { hold: ['R'] },
  geoStudentWalk: { hold: ['R'], warm: 0.45 },
  geoFreshman: { hold: ['R'], short: ['L'], warm: 0.5 },
  geoPassenger: { hold: ['R'], warm: 0.2 },
  geoPhoneUser: { hold: ['L', 'R'], act: 'phone', warm: 0.15, focus: 0.15 },
  geoWorker: { hold: ['L', 'R'], act: 'work', warm: 0.35, focus: 0.45 },
  geoColleague: { hold: ['L', 'R'], act: 'show', warm: 0.65 },
  geoOfficeWorker: { hold: ['L'], warm: 0.25 },
};

/** The face's blend shapes (tools/geo-kit/human.py FACE_MORPHS), in the kit's order. */
const FACE_MORPHS = ['blink', 'lookL', 'lookR', 'lookUp', 'lookDown', 'browUp', 'browSad', 'browFrown', 'smile', 'open'] as const;
type FaceMorph = (typeof FACE_MORPHS)[number];

/** A mood an interaction gives a person for a while (see figureExpress). */
export type FigureMood = 'neutral' | 'worried' | 'happy';

interface Face {
  mesh: THREE.Mesh;
  index: Record<FaceMorph, number>;
}

/** The face mesh of a figure and where each of its blend shapes is (by the names the kit keeps, else in kit order). */
function makeFace(mesh: THREE.Mesh): Face | null {
  const inf = mesh.morphTargetInfluences;
  if (!inf || inf.length < FACE_MORPHS.length) return null;
  const dict = mesh.morphTargetDictionary ?? {};
  const index = {} as Record<FaceMorph, number>;
  FACE_MORPHS.forEach((name, i) => { index[name] = dict[name] ?? i; });
  return { mesh, index };
}

interface Joint {
  node: THREE.Object3D;
  rest: THREE.Quaternion;
}

interface Rig {
  /** The model's own node (its segments hang under it): it carries the body's sink and sway. */
  root: THREE.Object3D;
  rootRest: THREE.Vector3;
  /** The frame the figure is placed in (not moved by this system): motion is measured on it. */
  frame: THREE.Object3D;
  key: string;
  joints: Partial<Record<Seg, Joint>>;
  /** Hip height (the leg's length) and the head's height, in the model's units. */
  leg: number;
  headY: number;
  /** The leg's measures (when the model has ankles): the body is held so the lower sole just touches the ground. */
  legGeo: LegGeo | null;
  /** The suitcase's measures (when it pulls one). */
  caseGeo: CaseGeo | null;
  /** The face with its blend shapes (V11 people; null for the faceless). */
  face: Face | null;
  /** V16: the arms a placement poses (see FigurePoseConfig), by side; the body's landmarks the poses are put by. */
  arms: Partial<Record<'L' | 'R', ArmState>>;
  body: BodyGeo | null;
}

/** An arm at rest, in the model's frame (its root's, which is the frame its skin was bound in): shoulder, elbow, wrist. */
interface ArmGeo {
  shoulder: THREE.Vector3;
  elbow: THREE.Vector3;
  wrist: THREE.Vector3;
  upper: number;
  fore: number;
}

/** Where the body is at rest (model frame), for putting a hand on a hip or behind the back. */
interface BodyGeo {
  waist: THREE.Vector3;
  /** The hip joints' height and half their spread. */
  hipY: number;
  hipX: number;
  /** How far behind the waist joint the back is (the torso's depth there, roughly). */
  back: number;
}

/** An arm held some way: the upper arm's and the forearm's turns in the torso's frame (identity: as the model was made). */
interface ArmPoseQ {
  arm: THREE.Quaternion;
  fore: THREE.Quaternion;
}

/** A posed arm: its measures, the pose it stands in and the one an act lifts it to now and then. */
interface ArmState {
  geo: ArmGeo;
  kind: ArmPose;
  base: ArmPoseQ;
  act: ArmPoseQ | null;
}

/** A leg at rest (model units): thigh (hip to knee), shin (knee to ankle), and the sole about the ankle: its depth
 * below the ankle, how far the heel reaches back and the toe forward. */
interface LegGeo {
  thigh: number;
  shin: number;
  sole: number;
  heel: number;
  toe: number;
}

/** A suitcase on its wheels: from the hand on its handle to the axle, how far off vertical that line is, and the axle's height. */
interface CaseGeo {
  reach: number;
  tilt: number;
  axle: number;
}

/** How far below the hip the lowest point of a sole is, for the thigh, knee and ankle pitches (radians, + = back). */
function soleDrop(g: LegGeo, thigh: number, knee: number, ankle: number): number {
  const shin = thigh + knee;
  const foot = shin + ankle;
  const sn = Math.sin(foot);
  return g.thigh * Math.cos(thigh) + g.shin * Math.cos(shin) + g.sole * Math.cos(foot) + Math.max(g.toe * sn, -g.heel * sn);
}

/** The leg's measures from the model's left thigh, shin and shoe at rest (null without ankles). */
function measureLeg(J: Partial<Record<Seg, Joint>>): LegGeo | null {
  const thigh = J.thighL?.node;
  const shin = J.shinL?.node;
  const foot = J.footL?.node;
  if (!thigh || !shin || !foot || shin.parent !== thigh || foot.parent !== shin) return null;
  // (a skinned shoe has no mesh of its own on the ankle: the kit gives its sole's measures, tools/geo-kit/rigged_glb.py)
  const sole = foot.userData as { sole?: number; heel?: number; toe?: number };
  if (typeof sole.sole === 'number') return { thigh: shin.position.length(), shin: foot.position.length(), sole: sole.sole, heel: sole.heel ?? 0, toe: sole.toe ?? 0 };
  const box = new THREE.Box3();
  const part = new THREE.Box3();
  foot.updateWorldMatrix(true, true);
  const inv = foot.matrixWorld.clone().invert();
  foot.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    part.copy(mesh.geometry.boundingBox!).applyMatrix4(_m.multiplyMatrices(inv, mesh.matrixWorld));
    box.union(part);
  });
  if (box.isEmpty()) return null;
  return { thigh: shin.position.length(), shin: foot.position.length(), sole: -box.min.y, heel: Math.max(0, -box.min.z), toe: Math.max(0, box.max.z) };
}

/** Where a joint is in its figure's frame, from the joints as they stand now (kit segments carry no scale). */
function inFrame(rig: Rig, node: THREE.Object3D, pos: THREE.Vector3, rot: THREE.Quaternion): void {
  pos.set(0, 0, 0);
  rot.identity();
  for (let o: THREE.Object3D | null = node; o && o !== rig.frame; o = o.parent) {
    pos.applyQuaternion(o.quaternion).add(o.position);
    rot.premultiply(o.quaternion);
  }
}

/** The suitcase's measures at rest (null without one). */
function measureCase(rig: Rig): CaseGeo | null {
  const wheels = rig.joints.wheels?.node;
  if (!wheels || !rig.joints.case) return null;
  inFrame(rig, wheels, _v, _q);
  return { reach: Math.hypot(wheels.position.y, wheels.position.z), tilt: Math.atan2(-wheels.position.z, -wheels.position.y), axle: _v.y };
}

// ---- V16: arms posed by the placement ---------------------------------------------------------------------------

/** The skin a figure's body was bound in (the Tripo people: one skinned surface on the joints), or null. */
function skinOf(rig: Rig): THREE.SkinnedMesh | null {
  const torso = rig.joints.torso?.node;
  let found: THREE.SkinnedMesh | null = null;
  rig.root.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh;
    if (!found && mesh.isSkinnedMesh && torso && mesh.skeleton.bones.includes(torso as THREE.Bone)) found = mesh;
  });
  return found;
}

/** Where a joint stood when the skin was bound (the model's frame), or false if it is not one of the skin's bones. */
function bindPos(skin: THREE.SkinnedMesh, node: THREE.Object3D | undefined, out: THREE.Vector3): boolean {
  const i = node ? skin.skeleton.bones.indexOf(node as THREE.Bone) : -1;
  if (i < 0) return false;
  out.setFromMatrixPosition(_m.copy(skin.skeleton.boneInverses[i]!).invert());
  return true;
}

/**
 * An arm's shoulder, elbow and wrist at rest. The wrist has no joint of its own: it is found on the skin. The forearm's
 * axis runs from the elbow through the middle of its own vertices (6–20 cm out); its reach is how far the vertices
 * within a slim cylinder round that axis go (the fingertips), the wrist three quarters of the way there. (Generated
 * bodies give the forearm a few vertices of the trouser leg by the hand: they lie off the axis and are left out.)
 */
function measureArm(rig: Rig, skin: THREE.SkinnedMesh, side: 'L' | 'R'): ArmGeo | null {
  const shoulder = new THREE.Vector3();
  const elbow = new THREE.Vector3();
  const foreNode = rig.joints[`fore${side}`]?.node;
  if (!bindPos(skin, rig.joints[`arm${side}`]?.node, shoulder) || !bindPos(skin, foreNode, elbow)) return null;
  const pts = boneVertices(skin, foreNode!, 0.5);
  if (pts.length < 8) return null;
  const mid = new THREE.Vector3();
  let n = 0;
  for (const q of pts) {
    const d = q.distanceTo(elbow);
    if (d > 0.06 && d < 0.2) { mid.add(q); n++; }
  }
  if (n < 4) return null;
  const dir = mid.divideScalar(n).sub(elbow).normalize();
  const along: number[] = [];
  for (const q of pts) {
    _t.subVectors(q, elbow);
    const a = _t.dot(dir);
    if (a > 0 && _t.addScaledVector(dir, -a).length() < 0.075) along.push(a);
  }
  if (along.length < 6) return null;
  along.sort((x, y) => x - y);
  const reachTo = along[Math.floor(along.length * 0.97)]!;
  const wrist = elbow.clone().addScaledVector(dir, reachTo * 0.76);
  return { shoulder, elbow, wrist, upper: shoulder.distanceTo(elbow), fore: elbow.distanceTo(wrist) };
}

/** The skin's vertices (bind space) whose weight on `bone` is at least `min`. */
function boneVertices(skin: THREE.SkinnedMesh, bone: THREE.Object3D, min: number): THREE.Vector3[] {
  const b = skin.skeleton.bones.indexOf(bone as THREE.Bone);
  const pos = skin.geometry.getAttribute('position');
  const idx = skin.geometry.getAttribute('skinIndex');
  const wgt = skin.geometry.getAttribute('skinWeight');
  const out: THREE.Vector3[] = [];
  if (b < 0 || !pos || !idx || !wgt) return out;
  for (let i = 0; i < pos.count; i++) {
    let w = 0;
    for (let k = 0; k < 4; k++) if (idx.getComponent(i, k) === b) w += wgt.getComponent(i, k);
    if (w >= min) out.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(skin.bindMatrix));
  }
  return out;
}

/** The waist, the hips and the back at rest (model frame), from the skin. */
function measureBody(rig: Rig, skin: THREE.SkinnedMesh): BodyGeo | null {
  const waist = new THREE.Vector3();
  const hipL = new THREE.Vector3();
  const hipR = new THREE.Vector3();
  if (!bindPos(skin, rig.joints.torso?.node, waist) || !bindPos(skin, rig.joints.thighL?.node, hipL) || !bindPos(skin, rig.joints.thighR?.node, hipR)) return null;
  // the back: the farthest skin behind the waist joint at its height (the body's own vertices, not an arm's)
  const pos = skin.geometry.getAttribute('position');
  const p = new THREE.Vector3();
  let back = 0.12;
  for (let i = 0; i < pos.count; i += 3) {
    p.fromBufferAttribute(pos, i).applyMatrix4(skin.bindMatrix);
    if (Math.abs(p.y - waist.y) < 0.05 && Math.abs(p.x - waist.x) < 0.08) back = Math.max(back, waist.z - p.z);
  }
  return { waist, hipY: (hipL.y + hipR.y) / 2, hipX: Math.abs(hipL.x - hipR.x) / 2, back: Math.min(back, 0.24) };
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _t = new THREE.Vector3();

/**
 * Two-bone reach: the elbow that puts the wrist at `target` (or as near as the arm reaches), bent toward `pole` (a
 * direction from the shoulder), and the arm's pose for it (turns in the torso's frame, from the arm as it was made).
 */
function reach(geo: ArmGeo, target: THREE.Vector3, pole: THREE.Vector3): ArmPoseQ {
  const S = geo.shoulder;
  const l1 = geo.upper;
  const l2 = geo.fore;
  _t.subVectors(target, S);
  const d = clamp(_t.length(), Math.abs(l1 - l2) + 1e-3, l1 + l2 - 1e-3);
  _t.normalize();
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  _b.copy(pole).addScaledVector(_t, -pole.dot(_t)).normalize();
  const elbow = _a.copy(S).addScaledVector(_t, a).addScaledVector(_b, h);
  const u1 = elbow.clone().sub(S).normalize();
  const f1 = _t.multiplyScalar(d).add(S).sub(elbow).normalize();
  return armTurns(geo, u1, f1);
}

/** The turns that lay the upper arm along `u1` and the forearm along `f1` (unit directions, torso frame). */
function armTurns(geo: ArmGeo, u1: THREE.Vector3, f1: THREE.Vector3): ArmPoseQ {
  const u0 = geo.elbow.clone().sub(geo.shoulder).normalize();
  const f0 = geo.wrist.clone().sub(geo.elbow).normalize();
  const arm = new THREE.Quaternion().setFromUnitVectors(u0, u1);
  const fore = new THREE.Quaternion().setFromUnitVectors(f0.applyQuaternion(arm), f1).multiply(arm);
  return { arm, fore };
}

/** An arm's pose of a kind (L = the person's -x side). */
function armPose(kind: ArmPose | 'watch' | 'wave' | 'point', side: 'L' | 'R', geo: ArmGeo, body: BodyGeo): ArmPoseQ {
  const sx = side === 'L' ? -1 : 1;
  const S = geo.shoulder;
  const w = body.waist;
  const T = new THREE.Vector3();
  const P = new THREE.Vector3();
  switch (kind) {
    case 'keep':
      return { arm: new THREE.Quaternion(), fore: new THREE.Quaternion() };
    case 'down':
      // hanging a little away from the body, the elbow soft and the hand a little forward
      return armTurns(geo, new THREE.Vector3(sx * 0.15, -1, 0.03).normalize(), new THREE.Vector3(sx * 0.05, -1, 0.26).normalize());
    case 'hips':
      T.set(sx * (body.hipX + 0.1), w.y + 0.03, w.z - 0.02);
      P.set(sx, -0.15, -0.55);
      break;
    case 'behind':
      T.set(sx * 0.05, body.hipY + 0.1, w.z - body.back - 0.05);
      P.set(sx * 0.7, -0.3, -1);
      break;
    case 'pocket':
      T.set(sx * (body.hipX + 0.06), body.hipY - 0.02, w.z + 0.05);
      P.set(sx, 0, -0.45);
      break;
    case 'rail':
      T.set(sx * (Math.abs(S.x) + 0.22), S.y + 0.52, S.z + 0.04);
      P.set(sx, -0.35, 0.1);
      break;
    case 'watch':
      // the left wrist brought up in front of the chest, its face turned up to the eyes
      T.set(sx * 0.04, S.y - 0.17, S.z + 0.3);
      P.set(sx, -1, -0.1);
      break;
    case 'wave':
      T.set(sx * (Math.abs(S.x) + 0.16), S.y + 0.4, S.z + 0.12);
      P.set(sx, -0.45, -0.35);
      break;
    case 'point':
      // the arm out straight, a little up, toward the road ahead of them on that side
      T.copy(S).add(_a.set(sx * 0.22, 0.1, 0.62));
      P.set(sx * 0.5, -1, 0);
      break;
  }
  return reach(geo, T, P);
}

/** A placement's pose, written as a string (both arms) or an object. */
function poseConfig(v: unknown): FigurePoseConfig | null {
  if (typeof v === 'string') return { arms: v as ArmPose };
  return v && typeof v === 'object' ? (v as FigurePoseConfig) : null;
}

class Figure {
  rig: Rig | null = null;
  role: PersonRole = {};
  retry = 0;
  /** Seconds out of the scene graph (created and not added yet, or dropped without being released). */
  orphan = 0;
  seed = 0;
  phase = 0;
  /** Their own way of walking and standing: stride, arm swing, posture and breath. */
  stride = 1;
  armSwing = 1;
  stoop = 0;
  breath = 1;
  /** How far the suitcase's wheels have turned. */
  roll = 0;
  walk = 0;
  turn = 0;
  speed = 0;
  fwdSpeed = 0;
  yawRate = 0;
  hasLast = false;
  readonly lastPos = new THREE.Vector3();
  readonly lastFwd = new THREE.Vector3();
  readonly pos = new THREE.Vector3();
  readonly fwd = new THREE.Vector3();
  headYaw = 0;
  headPitch = 0;
  lookSlot = Number.NaN;
  lookKind: 'around' | 'player' | 'figure' = 'around';
  lookYaw = 0;
  lookPitch = 0;
  other: Figure | null = null;
  near = Infinity;
  // ---- the face (V11) ----
  rand: () => number = Math.random;
  /** Seconds to the next blink; time into the one under way (-1: none), and whether it closes twice. */
  blinkAt = 3;
  blinkT = -1;
  blinkTwice = false;
  /** The eyes' turn off the head's (radians: + toward the figure's +x, + up) and a small dart about the target. */
  eyeYaw = 0;
  eyePitch = 0;
  dartYaw = 0;
  dartPitch = 0;
  dartAt = 0;
  brow = 0;
  sad = 0;
  frown = 0;
  smile = 0;
  open = 0;
  /** Brows lifted on noticing the player (1 .. 0 as it fades), the head's tilt. */
  greet = 0;
  tilt = 0;
  mood: FigureMood = 'neutral';
  moodUntil = 0;
  talkUntil = 0;
  /** When the last nod began (-1: none). */
  nodAt = -1;
  lastKind: 'around' | 'player' | 'figure' = 'around';
  // ---- V16: what the placement has them do now and then (FigurePoseConfig.act) ----
  gesture: FigurePoseConfig['act'] | null = null;
  /** The arm the gesture uses, how far into it they are (0..1), when it began (-1: none) and when the next may. */
  gestureSide: 'L' | 'R' = 'L';
  gestureW = 0;
  gestureAt = -1;
  gestureNext = 0;
  /** Where the act has them look this frame (radians, as headYaw / headPitch) and how much (0: as they would). */
  gazeYaw = 0;
  gazePitch = 0;
  gazeW = 0;

  constructor(readonly object: THREE.Object3D, readonly id: string) {
    this.personalize(id);
  }

  /** Who this is (the placed object's own id: two people of the same model are still two people). */
  personalize(key: string): void {
    this.seed = (hashString(key) % 1000) / 1000;
    this.phase = this.seed * TAU;
    this.stride = 0.9 + 0.2 * slotHash(this.seed, 0, 11);
    this.armSwing = 0.75 + 0.5 * slotHash(this.seed, 0, 12);
    this.stoop = 0.04 * slotHash(this.seed, 0, 13) - 0.01;
    this.breath = 0.88 + 0.24 * slotHash(this.seed, 0, 14);
    this.rand = mulberry32(hashString(key) ^ 0x5bd1e995);
    this.blinkAt = 0.5 + 3.5 * this.rand();
  }
}

export interface FigureHooks {
  /** A walking figure's heel strikes the ground near the camera (world position of the foot, 0..1 how much it walks). */
  step?(at: THREE.Vector3, weight: number): void;
  /** A busy hand near the camera does its work: presses the dough, drops a bean in the tray (world position of the hand). */
  act?(at: THREE.Vector3, kind: 'knead' | 'pick'): void;
}

/** Whether a cycle `rate` (per second) passed its phase `at` (radians) between times t0 and t1. */
function passed(t0: number, t1: number, rate: number, at: number): boolean {
  return Math.floor((TAU * rate * t1 - at) / TAU) !== Math.floor((TAU * rate * t0 - at) / TAU);
}

const _q = new THREE.Quaternion();
const _r = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _up = new THREE.Vector3();
const _cam = new THREE.Vector3();
const _m = new THREE.Matrix4();
const X_AXIS = new THREE.Vector3(1, 0, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const _qa = new THREE.Quaternion();
const _qf = new THREE.Quaternion();
const TAU = Math.PI * 2;

/** Stride shape of a leg at its phase: forward and back (+1 front, -1 back); the stance part is even (the foot stays). */
function legShape(phase: number): number {
  const p = ((phase % TAU) + TAU) % TAU;
  // swing: from the back (-PI/2) through the middle (0) to the front (PI/2); stance: from the front back again
  if (p <= Math.PI / 2) return Math.sin(p);
  if (p >= (3 * Math.PI) / 2) return Math.sin(p);
  return 1 - (2 * (p - Math.PI / 2)) / Math.PI;
}

/** Knee bend of a leg at its phase: lifted through the swing, nearly straight through the stance. */
function kneeShape(phase: number): number {
  const c = Math.cos(phase);
  return c > 0 ? Math.pow(c, 1.3) : 0.08 * -c;
}

/**
 * The shoe's pitch off flat at a leg's phase (+ toe down): pointed as the knee lifts the foot off the ground, level
 * through the middle of the swing, toe up reaching for the heel strike, and back to flat early in the stance.
 */
function footShape(phase: number): number {
  const p = ((phase % TAU) + TAU) % TAU;
  const c = Math.cos(p);
  if (c > 0) {
    const s = Math.sin(p);
    // the back half of the swing points the toe only as far as the knee has lifted the foot (it never digs in)
    return s < 0 ? 0.3 * -s * Math.pow(c, 0.7) : -0.15 * s;
  }
  return -0.15 * Math.max(0, 1 - (p - Math.PI / 2) / 0.6);
}

function slotHash(seed: number, slot: number, k: number): number {
  return (hashString(`${seed.toFixed(3)}:${slot}:${k}`) % 10000) / 10000;
}

function findRig(object: THREE.Object3D): Rig | null {
  const joints: Partial<Record<Seg, Joint>> = {};
  let root: THREE.Object3D | null = null;
  let faceMesh: THREE.Mesh | null = null;
  object.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && mesh.morphTargetInfluences && o.name.endsWith('-face')) faceMesh = mesh;
    const cut = o.name.lastIndexOf('_');
    if (cut <= 0) return;
    const seg = o.name.slice(cut + 1);
    if (!SEG_SET.has(seg)) return;
    joints[seg as Seg] = { node: o, rest: o.quaternion.clone() };
    if (seg === 'torso' && o.parent) root = o.parent;
  });
  const r = root as THREE.Object3D | null;
  if (!joints.torso || !r || !r.parent) return null;
  const leg = joints.thighL ? joints.thighL.node.position.y : joints.torso.node.position.y;
  const head = joints.head ? joints.head.node.getWorldPosition(new THREE.Vector3()) : null;
  const headY = head ? r.worldToLocal(head).y + 0.1 : leg * 1.8;
  const rig: Rig = { root: r, rootRest: r.position.clone(), frame: r.parent, key: r.name, joints, leg, headY, legGeo: measureLeg(joints), caseGeo: null, face: null, arms: {}, body: null };
  rig.caseGeo = measureCase(rig);
  const fm = faceMesh as THREE.Mesh | null;
  rig.face = fm ? makeFace(fm) : null;
  // (the features lie on the face: they throw no shadow worth a draw of its own)
  if (fm) fm.castShadow = false;
  return rig;
}

function setJoint(j: Joint | undefined, x: number, y: number, z: number): void {
  if (!j) return;
  _e.set(x, y, z, 'YXZ');
  j.node.quaternion.copy(j.rest).multiply(_q.setFromEuler(_e));
}

/** Turn something carried to `pitch` off how it was built, whatever the arm that carries it is doing. */
function level(rig: Rig, j: Joint | undefined, pitch: number): void {
  if (!j?.node.parent) return;
  inFrame(rig, j.node.parent, _w, _r);
  j.node.quaternion.copy(_r.invert()).multiply(_q.setFromAxisAngle(X_AXIS, pitch));
}

const SHADOW_VERTEX = /* glsl */ `
attribute float aStrength;
varying vec2 vUv;
varying float vStrength;
#include <fog_pars_vertex>
void main() {
  vUv = uv;
  vStrength = aStrength;
  vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4( position, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const SHADOW_FRAGMENT = /* glsl */ `
varying vec2 vUv;
varying float vStrength;
#include <fog_pars_fragment>
void main() {
  float d = length( ( vUv - 0.5 ) * 2.0 );
  float a = vStrength * ( 1.0 - smoothstep( 0.18, 1.0, d ) ) * ( 1.0 - 0.35 * d );
  gl_FragColor = vec4( 0.07, 0.06, 0.09, a );
  #include <fog_fragment>
}
`;

/**
 * A soft contact shadow under every person near the camera (darkest under the feet, fading out at a little more than
 * a stride): one instanced draw, no depth written (no outline), the frame's alpha left as it is (the screen filter's
 * marks). It grounds people in the scenes whose sun casts no shadow of them (low quality, indoors, at night).
 */
class ContactShadows {
  readonly mesh: THREE.InstancedMesh;
  private readonly strength: THREE.InstancedBufferAttribute;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();
  private readonly p = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly fwd = new THREE.Vector3();
  private readonly side = new THREE.Vector3();
  private readonly basis = new THREE.Matrix4();
  private n = 0;

  constructor(readonly max = 48) {
    const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.strength = new THREE.InstancedBufferAttribute(new Float32Array(max), 1);
    this.strength.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aStrength', this.strength);
    const mat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      vertexShader: SHADOW_VERTEX,
      fragmentShader: SHADOW_FRAGMENT,
      transparent: true,
      depthWrite: false,
      fog: true,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.name = 'figure-contact-shadows';
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.count = 0;
    this.mesh.renderOrder = 1;
  }

  begin(): void {
    this.n = 0;
  }

  /** One person's shadow: on the ground under their frame (`at`, facing `fwd`), `size` across, `alpha` dark. */
  add(at: THREE.Vector3, fwd: THREE.Vector3, size: number, alpha: number): void {
    if (this.n >= this.max || alpha <= 0.002) return;
    this.up.copy(at).normalize();
    this.fwd.copy(fwd).addScaledVector(this.up, -fwd.dot(this.up)).normalize();
    this.side.crossVectors(this.up, this.fwd).normalize();
    this.basis.makeBasis(this.side, this.up, this.fwd);
    this.q.setFromRotationMatrix(this.basis);
    this.p.copy(at).addScaledVector(this.up, 0.008);
    this.s.set(size * 0.9, 1, size);
    this.m.compose(this.p, this.q, this.s);
    this.mesh.setMatrixAt(this.n, this.m);
    this.strength.setX(this.n, alpha);
    this.n++;
  }

  end(): void {
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.strength.needsUpdate = true;
  }
}

/** Every figure being animated, by object (for figureExpress). */
let active: FigureMotion | null = null;

/**
 * Give the person `object` (or the person inside it) a mood for `seconds`: worried (the inner brows up, the smile gone)
 * or happy (a smile, lifted brows); `talk` seconds of a moving mouth, `nod` a nod. Interactions call it when they do
 * something to a person (see RepeatInteraction).
 */
export function figureExpress(object: THREE.Object3D, mood: FigureMood, opts: { seconds?: number; talk?: number; nod?: boolean } = {}): boolean {
  return active?.express(object, mood, opts) ?? false;
}

/**
 * Animates the jointed figures of the built scenes (see the file comment). Figures register as they are placed and
 * drop out when their object is released; one that is still waiting for its model is looked at again now and then.
 */
export class FigureMotion {
  private figures: Figure[] = [];
  private time = 0;
  /** The people's contact shadows (add `shadows.mesh` to the scene). */
  readonly shadows = new ContactShadows();

  constructor() {
    active = this;
  }

  /** See figureExpress. */
  express(object: THREE.Object3D, mood: FigureMood, opts: { seconds?: number; talk?: number; nod?: boolean }): boolean {
    const f = this.figures.find((g) => g.object === object || isUnder(g.object, object) || isUnder(object, g.object));
    if (!f) return false;
    f.mood = mood;
    f.moodUntil = this.time + (opts.seconds ?? 5);
    if (opts.talk) f.talkUntil = this.time + opts.talk;
    if (opts.nod) f.nodAt = this.time;
    // (a change of heart is seen in the eyes first)
    f.blinkAt = Math.min(f.blinkAt, 0.12);
    return true;
  }
  /** How many figures were added under each id (people made without an id of their own are told apart by it). */
  private added = new Map<string, number>();
  hooks: FigureHooks = {};

  /** Animate `object` (a placed prop or an interaction's object) if it is (or becomes, when its model arrives) a figure. */
  add(object: THREE.Object3D, id: string): void {
    if (this.figures.some((f) => f.object === object)) return;
    const n = this.added.get(id) ?? 0;
    this.added.set(id, n + 1);
    this.figures.push(new Figure(object, n ? `${id}#${n}` : id));
  }

  remove(object: THREE.Object3D): void {
    this.figures = this.figures.filter((f) => f.object !== object);
  }

  get size(): number {
    return this.figures.length;
  }

  update(dt: number, camera: THREE.Camera): void {
    if (dt <= 0) {
      // (a held clock: nobody moves, but whoever was put somewhere new stands in their shadow there)
      this.placeShadows(camera);
      return;
    }
    this.time += dt;
    camera.getWorldPosition(_cam);
    let pruned = false;
    for (const f of this.figures) {
      f.orphan = f.object.parent ? 0 : f.orphan + dt;
      if (f.object.userData.disposed || f.orphan > 10) { pruned = true; continue; }
      if (!f.rig) {
        f.retry -= dt;
        if (f.retry > 0) continue;
        f.retry = 0.5;
        f.rig = findRig(f.object);
        if (!f.rig) continue;
        f.role = FIGURE_ROLES[f.rig.key] ?? {};
        // placed by a scene, it has an id of its own by now
        const placed = f.object.userData.placedId as string | undefined;
        if (placed) f.personalize(`${f.object.userData.nodeId ?? ''}:${placed}`);
        this.applyPose(f, poseConfig(f.object.userData.figurePose));
        f.object.userData.figure = true;
        // its joints move: none of it may keep a frozen matrix
        f.object.traverse((o) => { o.matrixAutoUpdate = true; });
      }
      this.measure(f, dt);
    }
    if (pruned) this.figures = this.figures.filter((f) => !f.object.userData.disposed && f.orphan <= 10);
    this.shadows.begin();
    for (const f of this.figures) {
      if (!f.rig || f.near > 70 || !visible(f.object)) continue;
      this.chooseLook(f);
      this.pose(f, dt);
      if (f.near < 34) {
        const seated = Boolean(f.role.seated) || !f.rig.joints.thighL;
        this.shadows.add(f.pos, f.fwd, seated ? 0.92 : 0.78, (f.role.kid ? 0.42 : 0.5) * (1 - smoothstep(24, 34, f.near)));
      }
    }
    this.shadows.end();
  }

  /** The contact shadows where the people stand now, without moving them. */
  private placeShadows(camera: THREE.Camera): void {
    camera.getWorldPosition(_cam);
    this.shadows.begin();
    for (const f of this.figures) {
      if (!f.rig || !f.object.parent || !visible(f.object)) continue;
      f.rig.frame.updateWorldMatrix(true, false);
      _v.setFromMatrixPosition(f.rig.frame.matrixWorld);
      _w.setFromMatrixColumn(f.rig.frame.matrixWorld, 2);
      const near = _v.distanceTo(_cam);
      if (near >= 34) continue;
      const seated = Boolean(f.role.seated) || !f.rig.joints.thighL;
      this.shadows.add(_v, _w, seated ? 0.92 : 0.78, (f.role.kid ? 0.42 : 0.5) * (1 - smoothstep(24, 34, near)));
    }
    this.shadows.end();
  }

  /**
   * V16: the placement's pose (FigurePoseConfig). An arm posed otherwise than its model was made is measured on the
   * skin and turned there: `down` arms swing as the person walks, the others keep their place; an arm with something
   * hanging from its hand (a basket, a bag, a suitcase) carries it as the model was made. Posed arms drop the model's
   * own busy hands (its act moved the arms it was made with); `work` keeps them. The act's arm is measured too.
   */
  private applyPose(f: Figure, cfg: FigurePoseConfig | null): void {
    const rig = f.rig!;
    if (!cfg) return;
    const base = f.role;
    const hold = new Set(base.hold ?? []);
    const short = new Set(base.short ?? []);
    const skin = skinOf(rig);
    // (the poses are turns from the joints as the skin was bound: every joint of these models is axis-aligned at rest)
    const aligned = (['armL', 'armR', 'foreL', 'foreR'] as const).every((k) => !rig.joints[k] || Math.abs(rig.joints[k]!.rest.w) > 0.9999);
    const body = skin && aligned ? measureBody(rig, skin) : null;
    rig.body = body;
    const carries = (side: 'L' | 'R'): boolean => Boolean(rig.joints[`bag${side}`] || (side === 'R' && rig.joints.case));
    let posed = false;
    for (const side of ['L', 'R'] as const) {
      const kind = cfg[side] ?? cfg.arms;
      if (!kind || kind === 'keep' || !skin || !body || carries(side)) continue;
      const geo = measureArm(rig, skin, side);
      if (!geo) continue;
      rig.arms[side] = { geo, kind, base: armPose(kind, side, geo, body), act: null };
      posed = true;
      if (kind === 'down') hold.delete(side);
      else hold.add(side);
      short.delete(side);
    }
    const act = cfg.act;
    f.role = { ...base, hold: [...hold], short: [...short], act: act === 'work' || !posed ? base.act : undefined };
    if (!act || act === 'work') return;
    f.gesture = act;
    f.gestureNext = 1.5 + 7 * f.seed;
    if (act !== 'watch' && act !== 'wave' && act !== 'point') return;
    // the arm that does it: the watch is on the left wrist; a wave or a pointing hand is the right, unless it is full
    const first = act === 'watch' ? 'L' : 'R';
    const side = !carries(first) ? first : !carries(first === 'L' ? 'R' : 'L') ? (first === 'L' ? 'R' : 'L') : null;
    if (!side || !skin || !body) { f.gesture = null; return; }
    let st = rig.arms[side];
    if (!st) {
      const geo = measureArm(rig, skin, side);
      if (!geo) { f.gesture = null; return; }
      st = { geo, kind: 'keep', base: armPose('keep', side, geo, body), act: null };
      rig.arms[side] = st;
    }
    st.act = armPose(act, side, st.geo, body);
    f.gestureSide = side;
  }

  /** V16: the placement's act this frame: whether it has come round, how far into it they are, where it has them look. */
  private gestureStep(f: Figure): void {
    const kind = f.gesture;
    f.gazeW = 0;
    if (!kind) return;
    const now = this.time;
    if (kind === 'chat') {
      // a few words with whoever stands nearest, now and then a nod
      if (now >= f.gestureNext) {
        f.gestureNext = now + 3 + 4.5 * f.rand();
        if (f.other && f.other.pos.distanceTo(f.pos) < 3.5) {
          f.talkUntil = now + 1.2 + 2.4 * f.rand();
          if (f.rand() < 0.4) f.nodAt = now + 0.4;
          f.lookKind = 'figure';
        }
      }
      return;
    }
    if (kind === 'doze') {
      // nodding off on the seat: the head sinks; now and then it jerks up and slowly sinks again
      if (f.gestureAt < 0 && now >= f.gestureNext) f.gestureAt = now;
      const tau = f.gestureAt >= 0 ? now - f.gestureAt : 99;
      if (f.gestureAt >= 0 && tau > 7) {
        f.gestureAt = -1;
        f.gestureNext = now + 9 + 13 * f.rand();
      }
      const awake = tau < 0.3 ? tau / 0.3 : 1 - smoothstep(1.4, 6.5, tau);
      f.gazeW = 1;
      f.gazeYaw = 0.12 * Math.sin(0.09 * now + f.seed * 7) * awake;
      f.gazePitch = -0.44 * (1 - awake) + 0.035 * Math.sin(0.8 * now) * (1 - awake);
      return;
    }
    // the watch, a wave, pointing: an arm comes up for a few seconds
    const D = kind === 'watch' ? 2.7 : kind === 'wave' ? 2.4 : 3.0;
    if (f.gestureAt < 0 && now >= f.gestureNext && (kind !== 'wave' || (f.lookKind === 'player' && f.near < 9 && f.walk < 0.3))) f.gestureAt = now;
    if (f.gestureAt >= 0) {
      const tau = now - f.gestureAt;
      f.gestureW = smoothstep(0, 0.55, tau) * (1 - smoothstep(D - 0.6, D, tau));
      if (tau >= D) {
        f.gestureAt = -1;
        f.gestureW = 0;
        f.gestureNext = now + (kind === 'wave' ? 6 : 8) + 9 * f.rand();
      }
    }
    const sx = f.gestureSide === 'L' ? -1 : 1;
    if (kind === 'watch') {
      f.gazeW = f.gestureW;
      f.gazeYaw = sx * 0.1;
      f.gazePitch = -0.52;
    } else if (kind === 'point') {
      f.gazeW = f.gestureW * 0.85;
      f.gazeYaw = sx * 0.34;
      f.gazePitch = 0.04;
    }
  }

  /** V16: posed arms this frame: their pose blended toward the act's, turned into the joints' rests (see setJoint). */
  private poseArms(f: Figure, t: number): void {
    const rig = f.rig!;
    for (const side of ['L', 'R'] as const) {
      const st = rig.arms[side];
      const arm = rig.joints[`arm${side}`];
      const fore = rig.joints[`fore${side}`];
      if (!st || !arm || !fore) continue;
      const w = st.act && f.gestureSide === side ? f.gestureW : 0;
      _qa.copy(st.base.arm);
      _qf.copy(st.base.fore);
      if (w > 0 && st.act) {
        _qa.slerp(st.act.arm, w);
        _qf.slerp(st.act.fore, w);
        // a wave: the forearm rocks side to side about the elbow
        if (f.gesture === 'wave') _qf.premultiply(_q.setFromAxisAngle(Z_AXIS, 0.38 * Math.sin(TAU * 2.2 * t) * w));
      }
      arm.rest.copy(_qa);
      fore.rest.copy(_qa).invert().multiply(_qf);
    }
  }

  /** Where the figure is and how it moves (on its unanimated frame), how near the camera. */
  private measure(f: Figure, dt: number): void {
    const rig = f.rig!;
    rig.frame.updateWorldMatrix(true, false);
    f.pos.setFromMatrixPosition(rig.frame.matrixWorld);
    _up.copy(f.pos).normalize();
    f.fwd.setFromMatrixColumn(rig.frame.matrixWorld, 2);
    f.fwd.addScaledVector(_up, -f.fwd.dot(_up));
    if (f.fwd.lengthSq() < 1e-8) f.fwd.set(0, 0, 1);
    f.fwd.normalize();
    f.near = f.pos.distanceTo(_cam);
    if (!f.hasLast) {
      f.lastPos.copy(f.pos);
      f.lastFwd.copy(f.fwd);
      f.hasLast = true;
      return;
    }
    _v.subVectors(f.pos, f.lastPos);
    _v.addScaledVector(_up, -_v.dot(_up));
    const d = _v.length();
    // A jump (a memory moving everything, a teleport) is no walk.
    if (d > 1.2 || dt > 0.3) {
      f.lastPos.copy(f.pos);
      f.lastFwd.copy(f.fwd);
      return;
    }
    const fwd = _v.dot(f.fwd);
    _w.crossVectors(f.lastFwd, f.fwd);
    const yaw = Math.atan2(_w.dot(_up), clamp(f.lastFwd.dot(f.fwd), -1, 1));
    f.speed = damp(f.speed, d / dt, 9, dt);
    f.fwdSpeed = damp(f.fwdSpeed, fwd / dt, 9, dt);
    f.yawRate = damp(f.yawRate, yaw / dt, 7, dt);
    f.lastPos.copy(f.pos);
    f.lastFwd.copy(f.fwd);
  }

  /** Every few seconds: look around, at the player coming near, or at the person beside. */
  private chooseLook(f: Figure): void {
    const len = f.role.kid ? 2.3 : 3.4 + f.seed * 1.6;
    const slot = Math.floor((this.time + f.seed * 13) / len);
    if (slot === f.lookSlot) return;
    f.lookSlot = slot;
    const r = slotHash(f.seed, slot, 1);
    f.other = null;
    let best = 4;
    for (const o of this.figures) {
      if (o === f || !o.rig) continue;
      const dd = o.pos.distanceTo(f.pos);
      if (dd < best) { best = dd; f.other = o; }
    }
    // (close by, a person looks round over the shoulder too; someone talking to the player looks at them)
    const player = f.near < 6.5 && this.facing(f, _cam) > (f.near < 3.5 ? -0.55 : -0.2);
    const before = f.lookKind;
    // (someone close in front is looked at: never two turns in a row without, and mostly again after)
    const chance = f.near < 3.5 ? (before === 'player' ? 0.8 : 1) : 0.7;
    if (player && (r < chance || (f.mood !== 'neutral' && this.time < f.moodUntil))) f.lookKind = 'player';
    else if (f.other && r < 0.85) f.lookKind = 'figure';
    else {
      f.lookKind = 'around';
      const range = f.walk > 0.5 ? 0.45 : f.role.seated ? 0.8 : 1.05;
      f.lookYaw = (slotHash(f.seed, slot, 2) - 0.5) * range;
      f.lookPitch = (slotHash(f.seed, slot, 3) - 0.55) * 0.22;
    }
    // a new thing looked at: often a blink with the turn of the eyes
    if (f.lookKind !== before || f.lookKind === 'around') if (slotHash(f.seed, slot, 4) < 0.55) f.blinkAt = Math.min(f.blinkAt, 0.04);
  }

  /** Cosine between the figure's forward and the direction to a point. */
  private facing(f: Figure, at: THREE.Vector3): number {
    _w.subVectors(at, f.pos);
    _w.addScaledVector(_up.copy(f.pos).normalize(), -_w.dot(_up));
    const l = _w.length();
    return l < 1e-4 ? 1 : _w.dot(f.fwd) / l;
  }

  /** Head yaw and pitch toward a world point, in the figure's frame (null: behind it). */
  private aim(f: Figure, at: THREE.Vector3, out: [number, number]): [number, number] | null {
    const rig = f.rig!;
    _m.copy(rig.frame.matrixWorld).invert();
    _v.copy(at).applyMatrix4(_m);
    const yaw = Math.atan2(_v.x, _v.z);
    if (Math.abs(yaw) > 1.75) return null;
    out[0] = clamp(yaw, -1.05, 1.05);
    out[1] = clamp(Math.atan2(_v.y - rig.headY, Math.hypot(_v.x, _v.z)), -0.45, 0.4);
    return out;
  }

  private pose(f: Figure, dt: number): void {
    const rig = f.rig!;
    const role = f.role;
    const t = this.time + f.seed * 37;
    const J = rig.joints;
    const L = Math.max(0.3, rig.leg);
    const seated = Boolean(role.seated) || !J.thighL;
    this.gestureStep(f);

    // ---- walking: the step cycle follows the ground covered -----------------------------------------------------
    const walkTarget = seated ? 0 : smoothstep(0.05, 0.28, f.speed);
    const turnTarget = seated ? 0 : smoothstep(0.35, 1.3, Math.abs(f.yawRate)) * (1 - walkTarget);
    f.walk = damp(f.walk, walkTarget, 7, dt);
    f.turn = damp(f.turn, turnTarget, 6, dt);
    const amp = (0.24 + 0.14 * smoothstep(0.4, 1.4, f.speed)) * f.stride;
    // one stride: as far as the planted foot travels back under the hip (hip to ankle, the sole rides with the ankle)
    const lever = rig.legGeo ? rig.legGeo.thigh + rig.legGeo.shin : L;
    const cycle = 4 * lever * Math.sin(amp);
    const before = f.phase;
    f.phase += (TAU * f.fwdSpeed * dt) / Math.max(0.2, cycle) * f.walk + TAU * 1.3 * dt * f.turn;
    const w = f.walk;
    const tw = f.turn;
    const a = amp * w + 0.12 * tw;
    const ph = f.phase;
    const legL = legShape(ph);
    const legR = legShape(ph + Math.PI);
    const knee = 0.72 * w + 0.5 * tw;
    // heel strikes (each leg reaching the front of its swing)
    if (w > 0.4 && this.hooks.step && f.near < 14) {
      for (const off of [0, Math.PI]) {
        const k0 = Math.floor((before + off - Math.PI / 2) / TAU);
        const k1 = Math.floor((ph + off - Math.PI / 2) / TAU);
        if (k1 !== k0) {
          const shin = off === 0 ? J.shinL : J.shinR;
          if (shin) this.hooks.step(shin.node.getWorldPosition(_w), w);
        }
      }
    }
    // the body leans over the stance leg (the legs lean in under it: the feet stay where they are)
    let rootX = 0.016 * Math.cos(ph) * w;

    // ---- standing: breathing, weight shifts, a child's bounce ---------------------------------------------------
    const idle = 1 - Math.max(w, tw);
    const breath = Math.sin((TAU * t * f.breath) / (role.kid ? 3.1 : 4.2));
    let shift = 0;
    if (!seated) {
      const len = 7 + f.seed * 3;
      const s0 = Math.floor(t / len);
      const val = (k: number): number => (slotHash(f.seed, k, 7) * 2 - 1) * (0.55 + 0.45 * slotHash(f.seed, k, 8));
      shift = (val(s0 - 1) + (val(s0) - val(s0 - 1)) * smoothstep(0, 1.6, t - s0 * len)) * idle;
      rootX += 0.02 * shift;
    }

    // ---- the legs: hip, knee and ankle pitches (+ = back) -------------------------------------------------------
    // weight on one leg: the hips go over it, the unloaded leg (the other side) bends a little at the knee
    const easeL = Math.max(0, shift);
    const easeR = Math.max(0, -shift);
    // The stance leg keeps its foot where it was put down: the hip passes over it at the body's pace (the thigh's
    // sweep follows the ankle's straight path back, not an even angle), and the knee's give is taken up at the hip.
    const geo = rig.legGeo;
    const kneeShare = geo ? geo.shin / (geo.thigh + geo.shin) : 0.5;
    const sa = Math.sin(a);
    const thighAt = (phase: number, shape: number): number => {
      const p = ((phase % TAU) + TAU) % TAU;
      if (p <= Math.PI / 2 || p >= (3 * Math.PI) / 2) return -a * shape;
      return -Math.asin(clamp(sa * shape, -1, 1)) - kneeShare * knee * kneeShape(p);
    };
    const thighL = thighAt(ph, legL) - 0.05 * easeL;
    const shinL = knee * kneeShape(ph) + 0.1 * easeL;
    const thighR = thighAt(ph + Math.PI, legR) - 0.05 * easeR;
    const shinR = knee * kneeShape(ph + Math.PI) + 0.1 * easeR;
    // the soles level with the ground (the leg's tilt undone at the ankle), rolling through a step
    const footL = -(thighL + shinL) + footShape(ph) * w;
    const footR = -(thighR + shinR) + footShape(ph + Math.PI) * w;
    // The body's height: the lower sole just touches the ground (it sinks between strides, rises onto a heel).
    let rootY = 0;
    if (!seated) {
      const g = rig.legGeo;
      if (g) {
        const rest = g.thigh + g.shin + g.sole;
        rootY = Math.max(soleDrop(g, thighL, shinL, footL), soleDrop(g, thighR, shinR, footR)) - rest;
      } else {
        // no ankles: as far as the straight stance leg tilts it
        rootY = L * (Math.cos(a * (Math.cos(ph) < 0 ? legL : legR)) - 1);
      }
      if (role.kid) rootY += 0.012 * Math.max(0, Math.sin(TAU * 1.7 * t)) * smoothstep(0.6, 0.8, slotHash(f.seed, Math.floor(t / 3), 9)) * idle;
    }
    rig.root.position.set(rig.rootRest.x + rootX, rig.rootRest.y + rootY, rig.rootRest.z);

    // ---- what the hands do --------------------------------------------------------------------------------------
    const act = role.act;
    let torsoX = role.steadyPose ? 0.004 * breath : 0.05 * w + 0.012 * breath + f.stoop;
    let headPitchBias = 0;
    let foreL = 0;
    let foreR = 0;
    // the hand's sound when it reaches the work (the deepest point of its dip), heard only close by
    const hear = this.hooks.act && f.near < 9 ? this.hooks.act : null;
    if (act === 'pick') {
      const busy = smoothstep(0.25, 0.4, slotHash(f.seed, Math.floor(t / 5), 4));
      foreL = -0.07 * Math.max(0, Math.sin(TAU * 1.1 * t)) * busy;
      foreR = -0.07 * Math.max(0, Math.sin(TAU * 1.1 * t + Math.PI)) * busy;
      headPitchBias = 0.3 * (0.4 + 0.6 * busy);
      if (hear && busy > 0.6) {
        if (passed(t - dt, t, 1.1, Math.PI / 2) && J.foreL) hear(J.foreL.node.getWorldPosition(_w), 'pick');
        if (passed(t - dt, t, 1.1, -Math.PI / 2) && J.foreR) hear(J.foreR.node.getWorldPosition(_w), 'pick');
      }
    } else if (act === 'read') {
      headPitchBias = 0.16;
    } else if (act === 'work') {
      foreL = 0.07 * Math.sin(TAU * 0.8 * t);
      foreR = 0.07 * Math.sin(TAU * 0.8 * t + 2);
      torsoX += 0.04 + 0.015 * Math.sin(TAU * 0.8 * t);
      headPitchBias = 0.26;
    } else if (act === 'phone') {
      foreL = 0.015 * Math.sin(TAU * 2.2 * t);
      foreR = 0.015 * Math.sin(TAU * 2.2 * t + 1.3);
      headPitchBias = 0.36 * smoothstep(0.15, 0.3, slotHash(f.seed, Math.floor(t / 4.5), 5));
    } else if (act === 'knead') {
      foreL = -0.12 * Math.max(0, Math.sin(TAU * 1.1 * t));
      foreR = -0.12 * Math.max(0, Math.sin(TAU * 1.1 * t + Math.PI));
      torsoX += 0.06 + 0.02 * Math.max(0, Math.sin(TAU * 2.2 * t));
      headPitchBias = 0.24;
      if (hear) {
        if (passed(t - dt, t, 1.1, Math.PI / 2) && J.foreL) hear(J.foreL.node.getWorldPosition(_w), 'knead');
        if (passed(t - dt, t, 1.1, -Math.PI / 2) && J.foreR) hear(J.foreR.node.getWorldPosition(_w), 'knead');
      }
    }
    // busy hands keep the eyes down on the work (unless the player has come near)
    const busy = act && act !== 'show' ? idle : 0;

    // ---- the gaze ------------------------------------------------------------------------------------------------
    const look: [number, number] = [f.lookYaw, f.lookPitch];
    if (f.lookKind === 'player') {
      if (!this.aim(f, _cam, look)) { look[0] = f.lookYaw; look[1] = f.lookPitch; }
    } else if (f.lookKind === 'figure' && f.other?.rig) {
      _v.copy(f.other.pos).addScaledVector(_up.copy(f.other.pos).normalize(), f.other.rig.headY);
      if (!this.aim(f, _v, look)) { look[0] = f.lookYaw; look[1] = f.lookPitch; }
    }
    // walking, the eyes stay mostly ahead
    const atPlayer = f.lookKind === 'player';
    let lookYawT = role.steadyPose ? clamp(look[0], -0.2, 0.2) : look[0] * (1 - 0.6 * w) * (atPlayer ? 1 : 1 - 0.7 * busy);
    let lookPitchT = role.steadyPose ? clamp(atPlayer ? look[1] : -headPitchBias * busy, -0.08, 0.08) : atPlayer ? look[1] : look[1] * (1 - 0.5 * w) * (1 - busy) - headPitchBias * busy;
    // (an act of the placement's: the eyes on the wristwatch, down the road where the hand points, nodding off)
    if (f.gazeW > 0) {
      lookYawT += (f.gazeYaw - lookYawT) * f.gazeW;
      lookPitchT += (f.gazePitch - lookPitchT) * f.gazeW;
    }
    f.headYaw = damp(f.headYaw, lookYawT, role.kid ? 6 : 3.6, dt);
    f.headPitch = damp(f.headPitch, lookPitchT, f.gesture === 'doze' ? 2.2 : 3.6, dt);
    const turnShare = role.steadyPose ? 0 : (act === 'show' ? 0.4 : 0.25) * (1 - w);
    const twist = -0.07 * Math.sin(ph) * w;

    // ---- the face, a nod, the tilt of the head, the talking hand ------------------------------------------------------
    // (where the eyes want to be: the target itself, even where the head may not turn so far)
    const wantYaw = role.steadyPose && atPlayer ? look[0] : lookYawT;
    const wantPitch = role.steadyPose && atPlayer ? look[1] : lookPitchT;
    const talking = this.time < f.talkUntil;
    if (rig.face) this.face(f, rig.face, dt, wantYaw, wantPitch, atPlayer, busy, talking);
    const nodT = f.nodAt >= 0 ? this.time - f.nodAt : -1;
    const nod = nodT >= 0 && nodT < 0.75 ? 0.17 * Math.sin((Math.PI * nodT) / 0.75) : 0;
    if (nodT >= 0.75) f.nodAt = -1;
    f.tilt = damp(f.tilt, atPlayer && !role.steadyPose ? (slotHash(f.seed, f.lookSlot, 23) - 0.5) * 0.14 : 0, 2.2, dt);
    // a person at rest is never quite still above the hips
    const sway = 0.012 * Math.sin(0.37 * t + f.seed * 9) * idle * (seated ? 0.5 : 1);
    // a free hand moves while they talk
    let gesture = 0;
    let gestureSide: 'L' | 'R' | null = null;
    if (talking) {
      for (const side of ['R', 'L'] as const) {
        if (!(role.hold ?? []).includes(side) && !(role.short ?? []).includes(side)) { gestureSide = side; break; }
      }
      gesture = gestureSide ? 0.5 + 0.5 * Math.sin(TAU * 0.9 * t) : 0;
    }

    // ---- the segments ----------------------------------------------------------------------------------------------
    // weight on one leg: the hips go over it, the shoulders lean back toward the middle, the head stays upright
    setJoint(J.torso, torsoX, twist + f.headYaw * turnShare, 0.03 * shift + sway);
    setJoint(J.head, -f.headPitch - 0.006 * breath + nod, f.headYaw * (1 - turnShare) - twist, -0.03 * shift - sway * 0.6 + f.tilt);
    if (!seated) {
      const tilt = -rootX / L;
      setJoint(J.thighL, thighL, 0, tilt);
      setJoint(J.shinL, shinL, 0, 0);
      setJoint(J.thighR, thighR, 0, tilt);
      setJoint(J.shinR, shinR, 0, 0);
      setJoint(J.footL, footL, 0, -tilt);
      setJoint(J.footR, footR, 0, -tilt);
    }
    const hold = role.hold ?? [];
    const small = role.short ?? [];
    this.poseArms(f, t);
    for (const side of ['L', 'R'] as const) {
      const sign = side === 'L' ? 1 : -1;
      const fore = side === 'L' ? foreL : foreR;
      if (hold.includes(side)) {
        // the arm pulling a suitcase gives a little with each step
        const pull = rig.caseGeo && side === 'R' ? 0.05 * w * sign * Math.sin(ph) : 0;
        setJoint(J[`arm${side}`], 0.006 * breath + pull, 0, 0);
        setJoint(J[`fore${side}`], fore, 0, 0);
        continue;
      }
      // (an arm brought up for an act does not swing with the step)
      const still = side === f.gestureSide ? 1 - f.gestureW : 1;
      const k = (small.includes(side) ? 0.35 : 1) * still;
      const swing = 0.85 * amp * w * k * f.armSwing * sign * Math.sin(ph);
      const armSway = 0.025 * Math.sin(0.7 * t + (side === 'L' ? 0 : 1.7)) * idle * still;
      const talk = side === gestureSide ? gesture * idle : 0;
      // arms a little away from the body (more on a breath in), elbows soft; the talking hand comes up and forward
      setJoint(J[`arm${side}`], swing + armSway - 0.22 * talk, 0, -sign * (0.035 + 0.012 * breath + 0.05 * talk) * (seated ? 0 : 1) * still);
      setJoint(J[`fore${side}`], fore - (0.12 + 0.14 * Math.max(0, -sign * Math.sin(ph)) * w) * (seated ? 0 : 1) * still - 0.55 * talk, 0, 0);
    }

    // ---- what is carried -----------------------------------------------------------------------------------------------
    const bagSwing = 0.09 * w * Math.sin(ph + 0.9);
    level(rig, J.bagL, bagSwing);
    level(rig, J.bagR, -bagSwing);
    const g = rig.caseGeo;
    if (g && J.case) {
      // the axle stays at its height whatever the hand's: the case tilts about the hand, the handle never leaves it
      inFrame(rig, J.case.node, _v, _r);
      level(rig, J.case, Math.acos(clamp((_v.y - g.axle) / g.reach, -1, 1)) - g.tilt);
      f.roll += (f.fwdSpeed * dt) / g.axle;
      J.wheels?.node.quaternion.setFromAxisAngle(X_AXIS, f.roll);
    }
  }

  /**
   * The face for this frame: blinks, the eyes ahead of the head (they reach the target first, the head catches up)
   * with small darts about it, glances away from the player now and then (nobody stares), the brows (a lift on noticing
   * the player, a worried or a focused brow), the smile and the talking mouth.
   */
  private face(f: Figure, face: Face, dt: number, wantYaw: number, wantPitch: number, atPlayer: boolean, busy: number, talking: boolean): void {
    const inf = face.mesh.morphTargetInfluences!;
    const ix = face.index;
    const t = this.time;
    const role = f.role;
    if (f.near > 30) {
      inf[ix.blink] = 0;
      return;
    }
    if (t > f.moodUntil) f.mood = 'neutral';
    // ---- blinks: every few seconds, now and then twice
    f.blinkAt -= dt;
    if (f.blinkT < 0 && f.blinkAt <= 0) {
      f.blinkT = 0;
      f.blinkTwice = f.rand() < 0.14;
      f.blinkAt = 2.2 + 4.2 * f.rand();
    }
    let blink = 0;
    if (f.blinkT >= 0) {
      // (a slow frame never skips a blink: it is seen closing and opening whatever the frame rate)
      f.blinkT += Math.min(dt, 0.045);
      const b = f.blinkT;
      blink = b < 0.06 ? b / 0.06 : b < 0.1 ? 1 : b < 0.21 ? 1 - (b - 0.1) / 0.11 : 0;
      if (b >= 0.21) {
        f.blinkT = f.blinkTwice ? 0 : -1;
        f.blinkTwice = false;
      }
    }
    // ---- where the eyes look: the target off the head's own turn, a dart now and then, a glance away from the player
    f.dartAt -= dt;
    if (f.dartAt <= 0) {
      f.dartAt = 0.35 + 1.4 * f.rand();
      const k = atPlayer ? 0.5 : 1;
      f.dartYaw = (f.rand() - 0.5) * 0.14 * k;
      f.dartPitch = (f.rand() - 0.5) * 0.08 * k;
    }
    const gc = Math.floor(t / 3.1 + f.seed * 5);
    const gp = t / 3.1 + f.seed * 5 - gc;
    const away = atPlayer && !talking ? smoothstep(0.66, 0.72, gp) * (1 - smoothstep(0.86, 0.92, gp)) : 0;
    const awayYaw = (slotHash(f.seed, gc, 21) - 0.5) * 0.8;
    const awayPitch = -0.1 - 0.14 * slotHash(f.seed, gc, 22);
    const eyeYawT = clamp(wantYaw - f.headYaw + f.dartYaw + away * awayYaw, -0.45, 0.45);
    const eyePitchT = clamp(wantPitch - f.headPitch + f.dartPitch + away * awayPitch + (f.mood === 'worried' ? -0.06 : 0), -0.3, 0.3);
    f.eyeYaw = damp(f.eyeYaw, eyeYawT, 24, dt);
    f.eyePitch = damp(f.eyePitch, eyePitchT, 24, dt);
    // ---- brows, smile, mouth
    if (atPlayer && f.lastKind !== 'player') f.greet = 1;
    f.lastKind = f.lookKind;
    f.greet = Math.max(0, f.greet - dt * 1.2);
    const greet = Math.sin(Math.PI * f.greet);
    const syll = talking ? Math.max(0, 0.6 * Math.sin(TAU * 4.3 * t) + 0.4 * Math.sin(TAU * 2.1 * t + 1.3)) : 0;
    const warm = role.warm ?? 0.3;
    const browT = 0.4 * greet + 0.22 * syll + (f.mood === 'happy' ? 0.25 : 0);
    const sadT = f.mood === 'worried' ? 0.7 : 0;
    const frownT = f.mood === 'neutral' && !atPlayer ? (role.focus ?? 0) * busy : 0;
    const smileT = f.mood === 'happy' ? 0.85 : f.mood === 'worried' ? 0 : atPlayer ? warm * (1 - 0.4 * away) : 0.08 + 0.1 * warm;
    f.brow = damp(f.brow, browT, 7, dt);
    f.sad = damp(f.sad, sadT, 3.5, dt);
    f.frown = damp(f.frown, frownT, 2, dt);
    f.smile = damp(f.smile, smileT, 2.6, dt);
    f.open = damp(f.open, 0.55 * syll, 20, Math.min(dt, 0.1));
    inf[ix.blink] = blink;
    inf[ix.lookL] = clamp(-f.eyeYaw / 0.45, 0, 1);
    inf[ix.lookR] = clamp(f.eyeYaw / 0.45, 0, 1);
    inf[ix.lookUp] = clamp(f.eyePitch / 0.3, 0, 1);
    inf[ix.lookDown] = clamp(-f.eyePitch / 0.3, 0, 1);
    inf[ix.browUp] = f.brow;
    inf[ix.browSad] = f.sad;
    inf[ix.browFrown] = f.frown;
    inf[ix.smile] = f.smile;
    inf[ix.open] = f.open;
  }
}

/** Whether `o` is `ancestor` or hangs somewhere under it. */
function isUnder(o: THREE.Object3D, ancestor: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === ancestor) return true;
  return false;
}

function visible(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}
