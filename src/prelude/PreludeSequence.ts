import * as THREE from 'three';
import type { AssetRegistry } from '../assets/AssetRegistry';
import { toonify } from '../art/ArtModels';
import type { PreludeConfig } from '../core/Config';
import { clamp, DEG, damp, easeInOutCubic, easeInOutSine, easeOutCubic, lerp, portraitFov, smoothstep } from '../core/math';
import type { CrosshairMode } from '../ui/Hud';
import { createFrame, type PlanetPath } from '../player/PlanetPath';
import { PhotoCard, PHOTO_H, PHOTO_W, PAPER_HALF_HEIGHT } from './PhotoCard';
import { TrainSet } from './TrainSet';
import { t } from '../i18n';

/**
 * Stages of the prelude: on the seat (the envelope waits), lifted into the hands, held (the photograph waits to be
 * drawn out), drawn out, the still print, the print coming alive, the photograph filling the view, and the view
 * stepping out of it (backing away down the road) into the player's eyes where the journey begins.
 */
export type PreludeStage = 'off' | 'seat' | 'lift' | 'hold' | 'draw' | 'still' | 'alive' | 'enter' | 'step';

/** Where the player takes over: arc length, lateral offset, the way they face and their pitch. */
export interface PreludeLanding {
  s: number;
  x: number;
  heading: THREE.Vector3;
  pitch: number;
}

/** The player's own view where they take over (they stand there already): the landing and its camera pose. */
export interface PreludeView extends PreludeLanding {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
}

export interface PreludeHost {
  registry: AssetRegistry;
  path: PlanetPath;
  /** The planet's camera: the photograph is drawn with it, and it steps out of the photograph into the player's eyes. */
  camera: THREE.PerspectiveCamera;
  /** Where the player takes over and the camera pose they will have there (PlayerController). */
  view(): PreludeView;
  sound(name: string, gain?: number): void;
  /** The player acted (input) or something visible changed (visual): the gameplay reports. */
  report(kind: 'input' | 'visual'): void;
  /** 0..1 the player's camera-motion setting (the carriage's sway, the hands' tremor). */
  motion(): number;
  immersive(): boolean;
  fadeTo(transition: () => void): void;
  /** The game's field of view now (degrees): the photograph is taken with it and the view lands on it. */
  fov(): number;
  yardReady(id: string): boolean;
}

/** A word floating over the thing the hands can take (one at a time), in the carriage. */
export interface PreludeTag {
  text: string;
  world: THREE.Vector3;
}

const DEFAULT_TIMES = { lift: 0.9, draw: 1.0, still: 1.1, alive: 4.2, enter: 1.4, step: 9.5 };
/** Seconds of the step when the photograph was taken just ahead of the eyes (no `photo`: a short back-out, no turn). */
const STEP_AHEAD = 2.6;
const XR_PHOTO_DISTANCE = 0.65;
/** A step that turns the view round (more than this, radians) walks this share of the way before it starts turning. */
const TURN_AT = 0.2;
const TURN_FROM = 0.28;
const HIGHLIGHT = new THREE.Color('#ffc978');

/** Where the envelope is held: a little below the eyes, at reading distance (metres in the view). */
const HAND_AT = new THREE.Vector3(0.02, -0.105, -0.36);
const MOUTH_Z = 0.08;
const POCKET_GAP = 0.004;
/** Degrees of looking about (with the mouse) that count as having looked round the carriage. */
const LOOKED = 14;
/** On a touch screen the envelope's word shows after the first look about, or after these seconds on the seat. */
const TOUCH_TAG_AFTER = 5;
/** Around a fingertip (NDC, both axes): the envelope is taken by a finger landing this near it. */
const TOUCH_SLOP = 0.07;

const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _r = new THREE.Vector3();
const _u = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _m = new THREE.Matrix4();
const _ndc = new THREE.Vector2();
const _ray = new THREE.Raycaster();
const _x = new THREE.Vector3(1, 0, 0);
const _frame = createFrame();

interface Pose {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
}

function pose(): Pose {
  return { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() };
}

/** A view in the road's terms: along it (s), aside (x), above it (h), and turned by yaw (toward its right) / pitch. */
interface RoadView {
  s: number;
  x: number;
  h: number;
  yaw: number;
  pitch: number;
}

function roadView(): RoadView {
  return { s: 0, x: 0, h: 0, yaw: 0, pitch: 0 };
}

/** Rotation from Euler angles in degrees (x, y, z, order XYZ). */
function rot(x: number, y: number, z: number, out = new THREE.Quaternion()): THREE.Quaternion {
  return out.setFromEuler(new THREE.Euler(x * DEG, y * DEG, z * DEG));
}

/** A soft dark oval: the shadow the envelope lays on the seat. */
function contactShadow(): THREE.Mesh {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 6, 32, 32, 32);
  grad.addColorStop(0, 'rgba(0,0,0,0.85)');
  grad.addColorStop(0.6, 'rgba(0,0,0,0.5)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.27, 0.19), new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.42, depthWrite: false }));
  mesh.rotation.x = -Math.PI / 2;
  mesh.name = 'prelude-envelope-shadow';
  return mesh;
}

/**
 * The prelude of a new journey (after the black title card): the player sits on the train home with an old
 * envelope on the seat beside them. One simple act, picking it up and drawing the photograph out, then the photograph
 * of grandmother's gate comes alive in their hands: the leaves start to move, the colour seeps back, the rattle of the
 * train turns into the wind of the countryside, the picture deepens as they tilt it; the photograph comes up and fills
 * the view. It was taken on the road in front of the gate (world.json `prelude.photo`): the view backs away from it,
 * down the road at eye height, still looking at home as it sinks over the curve of the little planet, to where the
 * journey begins, into the player's own eyes, where they take over (no flight, no cut).
 *
 * The carriage is a scene of its own (TrainSet); the photograph is the planet itself, drawn with the planet's camera
 * (whose pose and lens the prelude sets) into a render target shown on the print. The game's guide (TutorialGuide)
 * reads what the hands are doing here (`looked`, `hovered`, `pulling`, `tag`) to teach the mouse.
 */
export class PreludeSequence {
  readonly train = new TrainSet();
  readonly photo = new PhotoCard();
  stage: PreludeStage = 'off';
  /** Seconds into the current stage. */
  t = 0;
  /** True from start until the player has landed (or it was cancelled). */
  active = false;
  paused = false;
  onLand: ((landing: PreludeLanding) => void) | null = null;
  /** Landing before the view reached the journey's first line (skipped): it shows all the same. */
  onArrive: (() => void) | null = null;

  // ---- what the game reads each frame ----
  /** The carriage is on screen (else the planet's own view). */
  showTrain = true;
  /** While the view steps out of the photograph: the road under it (arc length, lateral offset); null otherwise. */
  roadS: number | null = null;
  private landingFadePending = false;
  roadX = 0;
  /** Draw the planet into the photograph this frame. */
  photoDirty = false;
  /** Level of the planet's own sound (the yard's beds) 0..1. */
  worldSound = 0;
  trainSound = 0;
  windSound = 0;
  /** 0..1 how far the music has crossed from the menu's track to the yard's. */
  musicMemory = 0;
  musicDuck = 0.3;
  /** A breeze through the yard (0..1): the washing and the leaves stir as the photograph comes alive. */
  breeze = 0;
  /** Degrees the player has looked about the carriage with the mouse (the guide's first lesson). */
  looked = 0;
  cursor = '';
  crosshair: CrosshairMode = 'hidden';
  /**
   * Played on a touch screen: no cursor (the view stays where swipes leave it, nothing is hovered), the envelope's word
   * shows once the player has looked about, swipes and the phone's motion turn the view.
   */
  touch = false;

  private readonly host: PreludeHost;
  private cfg: PreludeConfig | null = null;
  private times = { ...DEFAULT_TIMES };
  // where the photograph was taken (its eye, turn and lens) and the player's eyes the view steps into
  private readonly photoEye = new THREE.Vector3();
  private readonly photoQuat = new THREE.Quaternion();
  private readonly photoUp = new THREE.Vector3();
  private readonly photoRight = new THREE.Vector3();
  private photoFov = 60;
  private readonly landEye = new THREE.Vector3();
  private readonly landQuat = new THREE.Quaternion();
  private landing: PreludeLanding | null = null;
  // the step from the one to the other, in the road's terms
  private readonly stepFrom = roadView();
  private readonly stepTo = roadView();
  // the carriage: the envelope, its flap, the view
  private readonly envelope = new THREE.Group();
  private readonly flapHinge = new THREE.Group();
  private readonly envelopeCollider: THREE.Mesh;
  private readonly envelopeShadow: THREE.Mesh;
  private readonly envelopeMats: THREE.MeshStandardMaterial[] = [];
  private readonly photoMats: THREE.MeshStandardMaterial[] = [];
  private readonly seatPose = pose();
  private readonly liftFrom = pose();
  private readonly envelopePose = pose();
  private readonly photoPose = pose();
  private readonly photoFrom = pose();
  private readonly squarePose = pose();
  private envelopeBuilt = false;
  private look = { yaw: 0, pitch: 0 };
  private lookOff = { yaw: 0, pitch: 0 };
  private tilt = { x: 0, y: 0 };
  private tiltSmooth = { x: 0, y: 0 };
  private hover: 'envelope' | 'photo' | null = null;
  private highlight = 0;
  private pull = 0;
  private drawFromPull = 0;
  private pulling = false;
  private pressMoved = 0;
  private idle = 0;
  private locked = false;
  private readonly cursorNdc = new THREE.Vector2();
  private cursorSeen = false;
  private flapOpen = 0;
  private enterAspect = 16 / 9;
  private screenAspect = 16 / 9;
  private drawW = 1280;
  private drawH = 720;
  private printSettled = false;
  private time = 0;
  private readonly tagAt = new THREE.Vector3();
  /** The phone's motion (degrees; yaw to the left, pitch up): a little turn of the view, the photograph's tilt. */
  private readonly gyro = { yaw: 0, pitch: 0 };

  constructor(host: PreludeHost) {
    this.host = host;
    this.envelope.name = 'prelude-envelope';
    this.envelopeCollider = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.07, 0.22), new THREE.MeshBasicMaterial({ visible: false }));
    this.envelopeCollider.position.y = 0.01;
    this.envelopeCollider.name = 'collider:envelope';
    this.envelopeShadow = contactShadow();
  }

  /** Load the carriage's models (call when a new journey starts: the title card covers the wait). */
  prepare(): Promise<void> {
    return this.train.build(this.host.registry).then(() => this.buildEnvelope());
  }

  private buildEnvelope(): void {
    if (this.envelopeBuilt) return;
    this.envelopeBuilt = true;
    const registry = this.host.registry;
    const make = (id: string): THREE.Group => {
      const o = registry.create(id, { toon: false, uniqueMaterials: true });
      toonify(o, true, false, false);
      o.traverse((m) => {
        const mesh = m as THREE.Mesh;
        if (!mesh.isMesh) return;
        const mat = mesh.material as THREE.MeshStandardMaterial;
        if (mat.isMeshStandardMaterial && !this.envelopeMats.includes(mat)) {
          mat.userData.baseEmissive = mat.emissive.clone();
          mat.userData.baseEmissiveIntensity = mat.emissiveIntensity;
          this.envelopeMats.push(mat);
        }
      });
      return o;
    };
    // The keepsake envelope lies front up; its back (the same paper and border) is glued under it, the top flap
    // hinged along the back's top edge.
    const front = make('geoOldEnvelope');
    const back = make('geoEnvelopeBack');
    back.rotation.z = Math.PI;
    back.position.y = -POCKET_GAP;
    this.flapHinge.position.set(0, -0.014, MOUTH_Z);
    const flap = make('geoEnvelopeFlap');
    flap.rotation.z = Math.PI;
    this.flapHinge.add(flap);
    this.envelope.add(front, back, this.flapHinge, this.envelopeCollider);
    // The photograph waits inside, its top edge just showing at the mouth.
    this.envelope.add(this.photo.group);
    this.photo.group.rotation.set(Math.PI / 2, 0, 0);
    this.photo.group.traverse((m) => {
      const mat = (m as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (mat?.isMeshStandardMaterial) {
        mat.userData.baseEmissive = mat.emissive.clone();
        mat.userData.baseEmissiveIntensity = mat.emissiveIntensity;
        this.photoMats.push(mat);
      }
    });
    // (it lays a soft shadow on the cushion: the pale paper reads against the dark seat)
    this.train.car.add(this.envelope);
    this.seatPose.position.copy(this.train.envelopeAt);
    this.seatPose.quaternion.copy(rot(0, -14, 0));
    this.envelopeShadow.position.copy(this.seatPose.position).add(_v.set(0, -0.006, 0));
    this.envelopeShadow.rotation.set(-Math.PI / 2, 0, -14 * DEG);
    this.train.car.add(this.envelopeShadow);
  }

  get ready(): boolean {
    return this.train.built && this.envelopeBuilt;
  }

  /** The drawing surface's size (CSS pixels) and the drawing buffer's (backing pixels). */
  resize(width: number, height: number, bufferW: number, bufferH: number): void {
    this.screenAspect = width / Math.max(1, height);
    this.drawW = bufferW;
    this.drawH = bufferH;
    this.train.resize(this.screenAspect);
  }

  // ---- lifecycle ---------------------------------------------------------------

  /** Begin on the seat (the title card's black is lifting over the carriage). */
  start(cfg: PreludeConfig): boolean {
    if (!this.ready) return false;
    this.cfg = cfg;
    this.times = { ...DEFAULT_TIMES, ...(cfg.times ?? {}) };
    if (!cfg.photo && cfg.times?.step === undefined) this.times.step = STEP_AHEAD;
    this.planLanding(cfg);
    this.active = true;
    this.paused = false;
    this.stage = 'seat';
    this.t = 0;
    this.time = 0;
    this.roadS = null;
    this.pull = 0;
    this.drawFromPull = 0;
    this.pulling = false;
    this.idle = 0;
    this.flapOpen = 0;
    this.hover = null;
    this.highlight = 0;
    this.lookOff = { yaw: 0, pitch: 0 };
    this.tilt = { x: 0, y: 0 };
    this.tiltSmooth = { x: 0, y: 0 };
    this.looked = 0;
    this.cursorSeen = false;
    this.envelope.visible = true;
    this.shadowLevel(1);
    this.envelope.position.copy(this.seatPose.position);
    this.envelope.quaternion.copy(this.seatPose.quaternion);
    this.flapHinge.rotation.x = 0;
    this.flapHinge.position.y = -0.014;
    if (this.photo.group.parent !== this.envelope) this.envelope.add(this.photo.group);
    this.photo.group.visible = true;
    this.photo.group.rotation.set(Math.PI / 2, 0, 0);
    this.placePhotoInEnvelope();
    this.photo.setSize(PHOTO_H, PHOTO_W / PHOTO_H);
    this.photo.setPaper(1);
    this.photo.ensureTarget(768, Math.round(768 / (PHOTO_W / PHOTO_H)));
    const u = this.photo.uniforms;
    u.uAge!.value = 1;
    u.uReveal!.value = 0;
    u.uLife!.value = 0;
    u.uEdge!.value = 0;
    u.uFade!.value = 1;
    u.uGloss!.value = 0.55;
    this.train.light = 1;
    this.look = { yaw: 57, pitch: -23 };
    this.showTrain = true;
    this.photoDirty = true;
    this.printSettled = false;
    this.worldSound = 0;
    this.trainSound = 0.85;
    this.windSound = 0;
    this.musicMemory = 0;
    this.musicDuck = 0.3;
    this.breeze = 0;
    this.photoCamera(0, 0);
    return true;
  }

  /** Stop at once (a dev jump, the editor, the way back to the menu): no landing. */
  cancel(): void {
    if (this.active) {
      // The planet's camera gets the game's own lens back (the photograph's may still be on it).
      this.setLens(this.host.fov(), this.screenAspect);
      this.host.camera.up.copy(this.host.camera.position).normalize();
    }
    this.active = false;
    this.landingFadePending = false;
    this.stage = 'off';
    this.showTrain = false;
    this.roadS = null;
    this.photoDirty = false;
    this.pulling = false;
    this.hover = null;
    this.breeze = 0;
    this.cursor = '';
    this.crosshair = 'hidden';
  }

  /** Dev: straight to the landing (where the journey begins, control handed over). */
  skip(): void {
    if (!this.active) return;
    this.finish();
  }

  /**
   * The player's eyes where they take over (the PlayerController's own view there), and where the photograph was
   * taken: world.json `prelude.photo` (on the road, looking at the yard's gate), else `back` metres ahead of the eyes,
   * looking the same way. The step between the two is planned in the road's terms, turning the shorter way round.
   */
  private planLanding(cfg: PreludeConfig): void {
    const { path } = this.host;
    const view = this.host.view();
    this.landing = { s: view.s, x: view.x, heading: view.heading.clone(), pitch: view.pitch };
    this.landEye.copy(view.position);
    this.landQuat.copy(view.quaternion);
    const to = this.stepTo;
    to.s = view.s;
    to.x = view.x;
    to.h = view.position.length() - path.radius;
    this.aim(to, _v.set(0, 0, -1).applyQuaternion(this.landQuat));
    const from = this.stepFrom;
    const photo = cfg.photo;
    if (photo) {
      from.s = photo.eye[0] ?? to.s;
      from.x = photo.eye[1] ?? 0;
      from.h = photo.eye[2] ?? to.h;
      path.localToWorld(from.s, from.x, from.h, _r);
      path.localToWorld(photo.look[0] ?? from.s, photo.look[1] ?? 0, photo.look[2] ?? from.h, _w);
      this.aim(from, _w.sub(_r).normalize());
      this.photoFov = photo.fov ?? this.host.fov();
    } else {
      const ahead = Math.max(0, cfg.back ?? 2.5);
      from.s = to.s + Math.cos(to.yaw) * ahead;
      from.x = to.x + Math.sin(to.yaw) * ahead;
      from.h = to.h;
      from.yaw = to.yaw;
      from.pitch = to.pitch;
      this.photoFov = this.host.fov();
    }
    this.viewAt(from.s, from.x, from.h, from.yaw, from.pitch, this.photoEye, this.photoQuat);
    this.photoUp.set(0, 1, 0).applyQuaternion(this.photoQuat);
    this.photoRight.set(1, 0, 0).applyQuaternion(this.photoQuat);
    const turn = to.yaw - from.yaw;
    to.yaw = from.yaw + Math.atan2(Math.sin(turn), Math.cos(turn));
  }

  /** The yaw (from the road's way toward its right) and the pitch of a direction `dir`, seen from `at` on the road. */
  private aim(at: RoadView, dir: THREE.Vector3): void {
    this.host.path.localFrame(at.s, at.x, 0, _frame);
    at.yaw = Math.atan2(dir.dot(_frame.right), dir.dot(_frame.tangent));
    at.pitch = Math.asin(clamp(dir.dot(_frame.up), -1, 1));
  }

  /** An upright view at (s, x, h) on the road, turned by `yaw` / `pitch` there: its position and turn. */
  private viewAt(s: number, x: number, h: number, yaw: number, pitch: number, position: THREE.Vector3, quaternion: THREE.Quaternion): void {
    const f = this.host.path.localFrame(s, x, h, _frame);
    position.copy(f.pos);
    const c = Math.cos(pitch);
    _w.copy(f.tangent).multiplyScalar(c * Math.cos(yaw)).addScaledVector(f.right, c * Math.sin(yaw)).addScaledVector(f.up, Math.sin(pitch));
    _m.lookAt(position, _u.copy(position).add(_w), f.up);
    quaternion.setFromRotationMatrix(_m);
  }

  /** The photograph's camera: where it was taken, moved a little sideways and up by the hands' tilt (`px`, `py`). */
  private photoCamera(px: number, py: number): void {
    const cam = this.host.camera;
    cam.position.copy(this.photoEye).addScaledVector(this.photoRight, px * 0.14).addScaledVector(this.photoUp, py * 0.07);
    cam.quaternion.copy(this.photoQuat);
    cam.up.copy(this.photoEye).normalize();
    this.setLens(this.photoFov, this.photo.aspect);
  }

  private setLens(fov: number, aspect: number): void {
    const cam = this.host.camera;
    // (on a screen held upright the lens widens as the game's own does: the view lands exactly on the player's)
    fov = portraitFov(fov, aspect);
    if (Math.abs(cam.fov - fov) > 1e-4 || Math.abs(cam.aspect - aspect) > 1e-4) {
      cam.fov = fov;
      cam.aspect = aspect;
      cam.updateProjectionMatrix();
    }
  }

  // ---- input ----------------------------------------------------------------------

  /** A press on the canvas (`ndc`: where; `locked`: the crosshair aims). True when it was taken. */
  pointerDown(ndcX: number, ndcY: number, locked: boolean): boolean {
    if (!this.active || this.paused) return false;
    this.locked = locked;
    this.cursorNdc.set(ndcX, ndcY);
    this.idle = 0;
    this.updateHover();
    if (this.stage === 'seat' && this.hover === 'envelope') {
      this.beginLift();
      return true;
    }
    if (this.stage === 'hold' && this.hover !== null) {
      this.pulling = true;
      this.pressMoved = 0;
      this.host.sound('pick', 0.6);
      this.host.report('input');
      return true;
    }
    return false;
  }

  /** Mouse motion: looks round the carriage, tilts the photograph, or draws it out while pressed. */
  pointerMove(ndcX: number, ndcY: number, dx: number, dy: number, locked: boolean): void {
    if (!this.active || this.paused) return;
    // (how far the player has looked about: the turn of a locked mouse, or how far the free cursor leans the view —
    // measured from where the cursor was first seen in the carriage, not from where a previous journey left it)
    if (this.stage === 'seat' || this.stage === 'lift' || this.stage === 'hold') {
      if (locked) this.looked += (Math.abs(dx) + Math.abs(dy)) * 0.09;
      else if (this.cursorSeen) this.looked += Math.abs(ndcX - this.cursorNdc.x) * 11 + Math.abs(ndcY - this.cursorNdc.y) * 7;
    }
    this.cursorSeen = true;
    this.locked = locked;
    this.cursorNdc.set(ndcX, ndcY);
    if (Math.abs(dx) + Math.abs(dy) > 0.5) this.idle = 0;
    if (this.pulling) {
      this.movePrint(dx, dy);
      return;
    }
    if (locked && this.stage !== 'enter' && this.stage !== 'step') {
      const range = this.stage === 'seat' ? 1 : 0.35;
      this.lookOff.yaw = clamp(this.lookOff.yaw + dx * 0.09, -42 * range, 42 * range);
      this.lookOff.pitch = clamp(this.lookOff.pitch - dy * 0.09, -26 * range, 26 * range);
      this.tilt.x = clamp(this.tilt.x + dx * 0.006, -1, 1);
      this.tilt.y = clamp(this.tilt.y - dy * 0.006, -1, 1);
    }
  }

  pointerUp(): void {
    if (!this.pulling) return;
    this.pulling = false;
    // Drawn far enough, or simply clicked: it comes out the rest of the way.
    if (this.pull > 0.4 || this.pressMoved < 6) this.beginDraw();
  }

  /**
   * 6DoF VR controller ray interaction in the train carriage:
   * - Aiming at the envelope on the window seat highlights it; pulling trigger picks it up.
   * - While holding the envelope, holding trigger and lifting/moving the hand draws the photograph out.
   */
  vrInteract(
    ray: THREE.Ray,
    triggerJustPressed: boolean,
    triggerHeld: boolean,
    triggerJustReleased: boolean,
    deltaX: number,
    deltaY: number,
  ): { hitPoint: THREE.Vector3; distance: number; highlighted: boolean } | null {
    if (!this.active || this.paused) return null;
    this.idle = 0;

    if (this.stage === 'seat') {
      this.envelope.updateMatrixWorld(true);
      _ray.set(ray.origin, ray.direction);
      _ray.far = 4.0;
      const hits = _ray.intersectObject(this.envelopeCollider, false);
      const hit = hits[0];
      this.hover = hit ? 'envelope' : null;
      if (triggerJustPressed && hit) {
        this.beginLift();
      }
      return hit ? { hitPoint: hit.point.clone(), distance: hit.distance, highlighted: true } : null;
    }

    if (this.stage === 'hold') {
      this.hover = 'photo';
      if (triggerJustPressed) {
        this.pulling = true;
        this.pressMoved = 0;
        this.host.sound('pick', 0.6);
        this.host.report('input');
      }
      if (this.pulling && triggerHeld) {
        this.movePrint(deltaX, deltaY);
      }
      if (triggerJustReleased && this.pulling) {
        this.pointerUp();
      }
      return null;
    }

    return null;
  }

  // ---- touch ----------------------------------------------------------------------

  /** What a finger landing at (ndcX, ndcY) would take: the envelope on the seat (a little around it too), the photograph. */
  touchHit(ndcX: number, ndcY: number): 'envelope' | 'photo' | null {
    if (!this.active || this.paused) return null;
    // (held in the hands it moves with the view: a press anywhere takes the photograph, as with the mouse)
    if (this.stage === 'hold') return 'photo';
    if (this.stage !== 'seat') return null;
    const cam = this.train.camera;
    cam.updateMatrixWorld();
    this.envelope.updateMatrixWorld(true);
    for (let i = -1; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      _ndc.set(ndcX + (i < 0 ? 0 : Math.cos(a) * TOUCH_SLOP), ndcY + (i < 0 ? 0 : Math.sin(a) * TOUCH_SLOP));
      _ray.setFromCamera(_ndc, cam);
      _ray.far = 2.2;
      if (_ray.intersectObject(this.envelopeCollider, false).length > 0) return 'envelope';
    }
    return null;
  }

  /** A finger takes what it is on: a tap lifts the envelope, a press on the photograph begins to draw it out. */
  touchPress(ndcX: number, ndcY: number): boolean {
    const hit = this.touchHit(ndcX, ndcY);
    this.idle = 0;
    if (hit === 'envelope' && this.stage === 'seat') {
      this.beginLift();
      return true;
    }
    if (hit === 'photo' && this.stage === 'hold') {
      this.pulling = true;
      this.pressMoved = 0;
      this.host.sound('pick', 0.6);
      this.host.report('input');
      return true;
    }
    return false;
  }

  /** A finger drawing the photograph out moves by (dx, dy) CSS pixels (up draws it). */
  touchDrag(dx: number, dy: number): void {
    if (!this.active || this.paused || !this.pulling) return;
    this.idle = 0;
    this.movePrint(dx, dy);
  }

  private movePrint(dx: number, dy: number): void {
    this.pressMoved += Math.abs(dx) + Math.abs(dy);
    this.pull = clamp(this.pull - dy / 150, 0, 1);
    this.placePhotoInEnvelope();
    if (this.pull >= 1) this.beginDraw();
  }

  /** A swipe looks about the carriage (and tilts the photograph in the hands) by (dx, dy) CSS pixels. */
  touchLook(dx: number, dy: number, speed = 1): void {
    if (!this.active || this.paused) return;
    if (Math.abs(dx) + Math.abs(dy) > 0.5) this.idle = 0;
    if (this.stage === 'seat' || this.stage === 'lift' || this.stage === 'hold') this.looked += (Math.abs(dx) + Math.abs(dy)) * 0.09 * speed;
    if (this.stage === 'enter' || this.stage === 'step') return;
    const range = this.stage === 'seat' ? 1 : 0.35;
    this.lookOff.yaw = clamp(this.lookOff.yaw + dx * 0.12 * speed, -42 * range, 42 * range);
    this.lookOff.pitch = clamp(this.lookOff.pitch - dy * 0.12 * speed, -26 * range, 26 * range);
    this.tilt.x = clamp(this.tilt.x + dx * 0.008 * speed, -1, 1);
    this.tilt.y = clamp(this.tilt.y - dy * 0.008 * speed, -1, 1);
  }

  /** The phone's motion now (radians; yaw to the left, pitch up). */
  setGyro(yaw: number, pitch: number): void {
    this.gyro.yaw = (yaw * 180) / Math.PI;
    this.gyro.pitch = (pitch * 180) / Math.PI;
  }

  /** The mouse has looked about the carriage enough to count as having looked round it. */
  get lookedAround(): boolean {
    return this.looked >= LOOKED;
  }

  /** What the pointer rests on now (the envelope on the seat, the photograph in the hands). */
  get hovered(): 'envelope' | 'photo' | null {
    return this.hover;
  }

  /** The photograph is being drawn out of the envelope by the player's drag. */
  get drawing(): boolean {
    return this.pulling && this.pressMoved > 6;
  }

  /** The word over the thing the hands can take now, where it floats (carriage space; null: none). */
  tag(): PreludeTag | null {
    if (!this.active || this.paused) return null;
    if (this.stage === 'seat' && (this.touch ? this.looked >= LOOKED || this.t > TOUCH_TAG_AFTER : this.hover === 'envelope')) {
      this.envelope.getWorldPosition(this.tagAt).y += 0.075;
      return { text: t('拿起'), world: this.tagAt };
    }
    if (this.stage === 'hold' && !this.pulling) {
      // over the photograph's edge showing at the envelope's mouth
      this.photo.group.localToWorld(this.tagAt.set(0, PAPER_HALF_HEIGHT + 0.012, 0));
      return { text: t('查看'), world: this.tagAt };
    }
    return null;
  }

  /** Space / Enter / W (and the gameplay probes): the next thing to do with the hands. */
  advance(): void {
    if (!this.active || this.paused) return;
    this.idle = 0;
    if (this.stage === 'seat') this.beginLift();
    else if (this.stage === 'hold') this.beginDraw();
  }

  private beginLift(): void {
    if (this.stage !== 'seat') return;
    this.liftFrom.position.copy(this.envelope.position);
    this.liftFrom.quaternion.copy(this.envelope.quaternion);
    this.setStage('lift');
    this.host.sound('letter', 0.8);
    this.host.report('input');
    // The planet is drawn into the photograph now (the models of the yard have had time to load), and kept still.
    this.photoDirty = true;
    this.printSettled = !!this.cfg && this.host.yardReady(this.cfg.node);
  }

  private beginDraw(): void {
    if (this.stage !== 'hold') return;
    this.drawFromPull = this.pull;
    this.pulling = false;
    this.setStage('draw');
    this.host.sound('slide', 0.85);
    this.host.report('input');
  }

  private setStage(stage: PreludeStage): void {
    this.stage = stage;
    this.t = 0;
    this.host.report('visual');
  }

  /** What the pointer rests on: a ray from the carriage's camera through the cursor (or the crosshair). */
  private updateHover(): void {
    this.hover = null;
    if (this.stage !== 'seat' && this.stage !== 'hold') return;
    const cam = this.train.camera;
    cam.updateMatrixWorld();
    _ndc.set(this.locked ? 0 : this.cursorNdc.x, this.locked ? 0 : this.cursorNdc.y);
    _ray.setFromCamera(_ndc, cam);
    _ray.far = 2.2;
    // (held in the hands it moves with the view, so the pointer cannot miss it: a press anywhere takes the photograph)
    if (this.stage === 'hold') {
      this.hover = 'photo';
      return;
    }
    // (a finger rests nowhere: nothing is hovered)
    if (this.touch) return;
    this.envelope.updateMatrixWorld(true);
    if (_ray.intersectObject(this.envelopeCollider, false).length > 0) this.hover = 'envelope';
  }

  // ---- frame ------------------------------------------------------------------------

  update(dt: number): void {
    if (!this.active || this.paused) return;
    this.time += dt;
    this.t += dt;
    this.idle += dt;
    const immersive = this.host.immersive();
    this.train.update(dt, this.host.motion(), immersive);
    if (immersive && (this.stage === 'enter' || this.stage === 'step')) {
      if (!this.landingFadePending) {
        this.landingFadePending = true;
        this.host.fadeTo(() => {
          if (this.active) this.finish();
        });
      }
      return;
    }
    this.landingFadePending = false;
    switch (this.stage) {
      case 'seat': this.updateSeat(dt); break;
      case 'lift': this.updateLift(dt); break;
      case 'hold': this.updateHold(dt); break;
      case 'draw': this.updateDraw(dt); break;
      case 'still': this.updateStill(dt); break;
      case 'alive': this.updateAlive(dt); break;
      case 'enter': this.updateEnter(dt); break;
      case 'step': this.updateStep(dt); break;
      default: break;
    }
    this.updateHighlight(dt);
    this.updateFeedback();
  }

  /** The carriage's camera: the seated eye, looking where the stage wants, turned a little by the player. */
  private aimTrainCamera(yaw: number, pitch: number, dt: number, offScale: number): void {
    const lerpK = 1 - Math.exp(-dt * 3.2);
    this.look.yaw += (yaw - this.look.yaw) * lerpK;
    this.look.pitch += (pitch - this.look.pitch) * lerpK;
    if (!this.host.immersive() && !this.locked && !this.touch) {
      // Free cursor: the view leans a little toward it.
      const ky = 1 - Math.exp(-dt * 2.5);
      this.lookOff.yaw += (this.cursorNdc.x * 11 * offScale - this.lookOff.yaw) * ky;
      this.lookOff.pitch += (this.cursorNdc.y * 7 * offScale - this.lookOff.pitch) * ky;
      this.tilt.x = this.cursorNdc.x;
      this.tilt.y = this.cursorNdc.y;
    } else if (offScale < 1) {
      this.lookOff.yaw *= Math.exp(-dt * (1 - offScale) * 2.5);
      this.lookOff.pitch *= Math.exp(-dt * (1 - offScale) * 2.5);
    }
    const cam = this.train.camera;
    const breathe = Math.sin(this.time * 1.7) * 0.0025 * this.host.motion();
    cam.position.copy(this.train.eye);
    cam.position.y += breathe;
    // (the phone's motion turns the view as far as the stage lets the player look about)
    const gyaw = clamp(this.gyro.yaw, -42 * offScale, 42 * offScale);
    const gpitch = clamp(this.gyro.pitch, -26 * offScale, 26 * offScale);
    _e.set((this.look.pitch + this.lookOff.pitch + gpitch) * DEG, -(this.look.yaw + this.lookOff.yaw - gyaw) * DEG, 0, 'YXZ');
    cam.quaternion.setFromEuler(_e);
    cam.updateMatrixWorld();
  }

  /** A pose held in the hands: `offset` in the view (metres), `q` the turn relative to the view. */
  private handPose(offset: THREE.Vector3, q: THREE.Quaternion, out: Pose): Pose {
    const cam = this.train.camera;
    out.position.copy(offset).applyQuaternion(cam.quaternion).add(cam.position);
    out.quaternion.copy(cam.quaternion).multiply(q);
    return out;
  }

  private placePhotoInEnvelope(): void {
    // Inside the envelope, its top edge showing above the mouth; drawn out along its own up.
    const peek = lerp(-0.006, 0.012, smoothstep(0.6, 1, this.flapOpen));
    const tucked = MOUTH_Z - PAPER_HALF_HEIGHT + peek;
    const clear = MOUTH_Z + PAPER_HALF_HEIGHT + 0.005;
    this.photo.group.position.set(0, -POCKET_GAP / 2, lerp(tucked, clear, this.pull));
  }

  private updateSeat(dt: number): void {
    this.aimTrainCamera(57, -23, dt, 1);
    // Every few seconds of nothing, the train lurches and the envelope shifts a little on the cushion.
    const nudge = this.idle > 8 ? Math.max(0, Math.sin(((this.idle - 8) % 7) / 7 * Math.PI * 2)) : 0;
    // The draft from the window lifts its open end now and then, a few degrees about the far edge (more when waited on).
    const gust = Math.pow(Math.max(0, Math.sin(this.time * 1.15)), 3);
    const lift = gust * ((this.idle > 6 ? 3.2 : 2.2) + 0.5 * Math.sin(this.time * 8.3)) * DEG;
    _q.setFromAxisAngle(_x, -lift);
    _r.set(0, 0, -0.07);
    this.envelope.quaternion.copy(this.seatPose.quaternion).multiply(_q);
    this.envelope.position.copy(_r).sub(_v.copy(_r).applyQuaternion(_q)).applyQuaternion(this.seatPose.quaternion).add(this.seatPose.position);
    this.envelope.position.z += nudge * 0.008;
    this.envelopeShadow.position.z = this.seatPose.position.z + nudge * 0.008;
    this.updateHover();
  }

  private updateLift(dt: number): void {
    const k = clamp(this.t / this.times.lift, 0, 1);
    this.aimTrainCamera(lerp(57, 50, easeInOutCubic(k)), lerp(-23, -11, easeInOutCubic(k)), dt, 1 - k * 0.65);
    // Up off the seat, turned over to its back, into the hands; the flap comes open.
    this.handPose(HAND_AT, rot(-102, 0, 3, _q), this.envelopePose);
    const e = easeInOutCubic(k);
    this.envelope.position.lerpVectors(this.liftFrom.position, this.envelopePose.position, e);
    this.envelope.position.y += Math.sin(k * Math.PI) * 0.07;
    this.envelope.quaternion.slerpQuaternions(this.liftFrom.quaternion, this.envelopePose.quaternion, e);
    this.flapOpen = smoothstep(0.45, 1, k);
    this.flapHinge.rotation.x = -184 * DEG * easeOutCubic(this.flapOpen);
    this.flapHinge.position.y = lerp(-0.014, 0.004, this.flapOpen);
    this.placePhotoInEnvelope();
    this.shadowLevel(1 - smoothstep(0, 0.35, k));
    if (k >= 1) this.setStage('hold');
  }

  private updateHold(dt: number): void {
    this.aimTrainCamera(50, -11, dt, 0.35);
    this.handPose(HAND_AT, rot(-102, 0, 3, _q), this.envelopePose);
    this.envelope.position.lerp(this.envelopePose.position, 1 - Math.exp(-dt * 14));
    this.envelope.quaternion.slerp(this.envelopePose.quaternion, 1 - Math.exp(-dt * 14));
    // While nobody draws it, the photograph rides up a little now and then (it wants to be drawn out).
    if (!this.pulling) {
      const peek = this.idle > 2.5 ? Math.max(0, Math.sin((this.idle - 2.5) * 1.6)) * 0.018 : 0;
      this.pull += (peek - this.pull) * (1 - Math.exp(-dt * 5));
    }
    this.placePhotoInEnvelope();
    this.updateHover();
    if (!this.printSettled && this.cfg && this.host.yardReady(this.cfg.node)) {
      this.printSettled = true;
      this.photoCamera(0, 0);
      this.photoDirty = true;
    }
  }

  private updateDraw(dt: number): void {
    const T = this.times.draw * (1 - 0.45 * this.drawFromPull);
    const k = clamp(this.t / T, 0, 1);
    this.aimTrainCamera(lerp(50, 60, smoothstep(0.3, 1, k)), lerp(-11, -5, smoothstep(0.3, 1, k)), dt, 0.3);
    const releaseAt = 0.62 * (1 - this.drawFromPull);
    if (this.photo.group.parent === this.envelope) {
      this.pull = lerp(this.drawFromPull, 1, smoothstep(0, releaseAt, k));
      this.placePhotoInEnvelope();
      this.handPose(HAND_AT, rot(-102, 0, 3, _q), this.envelopePose);
      this.envelope.position.lerp(this.envelopePose.position, 1 - Math.exp(-dt * 14));
      this.envelope.quaternion.slerp(this.envelopePose.quaternion, 1 - Math.exp(-dt * 14));
      if (k >= releaseAt) {
        this.train.car.attach(this.photo.group);
        this.photoFrom.position.copy(this.photo.group.position);
        this.photoFrom.quaternion.copy(this.photo.group.quaternion);
      }
    }
    if (this.photo.group.parent === this.train.car) {
      const u = smoothstep(releaseAt, 1, k);
      this.viewPose(0.27, -0.016, this.photoPose);
      this.photo.group.position.lerpVectors(this.photoFrom.position, this.photoPose.position, u);
      this.photo.group.quaternion.slerpQuaternions(this.photoFrom.quaternion, this.photoPose.quaternion, u);
      this.handPose(_v.set(HAND_AT.x + 0.02 * u, HAND_AT.y - 0.3 * u, HAND_AT.z + 0.05 * u), rot(-102 + 30 * u, 0, 3, _q), this.envelopePose);
      this.envelope.position.copy(this.envelopePose.position);
      this.envelope.quaternion.copy(this.envelopePose.quaternion);
      this.envelope.visible = u < 0.98;
    }
    if (k >= 1) this.setStage('still');
  }

  /** The photograph held up before the eyes at `dist`, tilted by the hands. */
  private viewPose(dist: number, drop: number, out: Pose): Pose {
    const tx = this.tiltSmooth.x;
    const ty = this.tiltSmooth.y;
    const tremor = this.host.motion();
    const sx = Math.sin(this.time * 1.3) * 0.0012 * tremor;
    const sy = Math.sin(this.time * 1.7 + 1) * 0.001 * tremor;
    const distance = this.host.immersive() ? XR_PHOTO_DISTANCE : dist;
    return this.handPose(_v.set(sx, drop + sy, -distance), rot(-6 + ty * 7, tx * 9, 1.5 - tx * 1.5, _q), out);
  }

  private holdPhoto(dt: number, dist: number, drop: number): void {
    const k = 1 - Math.exp(-dt * 4);
    // (turning the phone tilts the photograph in the hands too: its depth shows)
    const tx = clamp(this.tilt.x - this.gyro.yaw / 20, -1, 1);
    const ty = clamp(this.tilt.y + this.gyro.pitch / 14, -1, 1);
    this.tiltSmooth.x += (tx - this.tiltSmooth.x) * k;
    this.tiltSmooth.y += (ty - this.tiltSmooth.y) * k;
    this.viewPose(dist, drop, this.photoPose);
    this.photo.group.position.lerp(this.photoPose.position, 1 - Math.exp(-dt * 12));
    this.photo.group.quaternion.slerp(this.photoPose.quaternion, 1 - Math.exp(-dt * 12));
  }

  private updateStill(dt: number): void {
    this.aimTrainCamera(60, -5, dt, 0.25);
    this.holdPhoto(dt, 0.27, -0.016);
    this.photoCamera(0, 0);
    if (this.t >= this.times.still) this.setStage('alive');
  }

  private updateAlive(dt: number): void {
    const T = this.times.alive;
    const k = clamp(this.t / T, 0, 1);
    this.aimTrainCamera(60, -5, dt, 0.25);
    this.holdPhoto(dt, lerp(0.27, 0.235, easeInOutSine(k)), lerp(-0.016, -0.008, k));
    // In VR reuse the photograph texture as its colours change, saving an offscreen scene render.
    const immersive = this.host.immersive();
    if (!immersive) this.photoDirty = true;
    const u = this.photo.uniforms;
    u.uReveal!.value = smoothstep(0.08, 0.7, k);
    u.uAge!.value = 1;
    u.uLife!.value = smoothstep(0.2, 0.85, k);
    u.uGloss!.value = lerp(0.55, 0.25, k);
    // Its depth shows: the picture's camera drifts sideways by itself, more with the hands' tilt, and settles back to
    // where the photograph was taken as it opens up.
    const depth = smoothstep(0.25, 0.9, k) * (1 - smoothstep(0.85, 1, k));
    const drift = Math.sin(k * Math.PI * 1.5) * 0.8;
    if (!immersive) this.photoCamera((this.tiltSmooth.x + drift) * depth, this.tiltSmooth.y * depth);
    this.breeze = smoothstep(0.02, 0.3, k) * 0.55;
    this.train.light = lerp(1, 0.72, smoothstep(0.3, 1, k));
    if (k >= 1) {
      this.enterAspect = this.photo.aspect;
      if (!immersive) this.photo.ensureTarget(this.drawW, this.drawH);
      this.setStage('enter');
    }
  }

  private updateEnter(dt: number): void {
    const T = this.times.enter;
    const k = clamp(this.t / T, 0, 1);
    const e = easeInOutCubic(k);
    this.aimTrainCamera(60, -5, dt, 0);
    // The photograph comes up to the eyes, square to the view, and widens to the screen's shape until the picture
    // is all there is; its paper border and its edges give way as it opens up.
    const cam = this.train.camera;
    const near = 0.12;
    const fullH = 2 * near * Math.tan((cam.fov * DEG) / 2);
    const aspect = lerp(this.enterAspect, this.screenAspect, e);
    this.photo.setSize(lerp(PHOTO_H, fullH, e), aspect);
    this.tiltSmooth.x *= 1 - e;
    this.tiltSmooth.y *= 1 - e;
    this.viewPose(lerp(0.235, near, e), lerp(-0.008, 0, e), this.photoPose);
    const square = this.handPose(_v.set(0, 0, -near), _q.identity(), this.squarePose);
    this.photo.group.position.lerpVectors(this.photoPose.position, square.position, e);
    this.photo.group.quaternion.slerpQuaternions(this.photoPose.quaternion, square.quaternion, e);
    if (k >= 1) {
      this.photo.group.position.copy(square.position);
      this.photo.group.quaternion.copy(square.quaternion);
    }
    this.photo.setPaper(1 - smoothstep(0.1, 0.7, k));
    this.photoDirty = true;
    const u = this.photo.uniforms;
    u.uEdge!.value = 0.07 * smoothstep(0, 0.3, k) * (1 - smoothstep(0.55, 1, k));
    u.uGloss!.value = lerp(0.25, 0, smoothstep(0, 0.6, k));
    // The picture's camera stays where the photograph was taken: what fills the view is the yard itself.
    this.photoCamera(0, 0);
    this.setLens(this.photoFov, aspect);
    this.train.light = lerp(0.72, 0.4, e);
    this.breeze = lerp(0.55, 0.38, k);
    if (k >= 1) this.beginStep();
  }

  /** The picture is the place itself now: the carriage is gone, the view steps out of the photograph's viewpoint. */
  private beginStep(): void {
    this.showTrain = false;
    this.setLens(this.photoFov, this.screenAspect);
    this.roadS = this.stepFrom.s;
    this.roadX = this.stepFrom.x;
    this.setStage('step');
  }

  /**
   * From where the photograph was taken to the player's eyes where the journey begins, along the road at eye height,
   * eased in and out; the lens goes from the photograph's to the game's own. Looking the same way at both ends (backing
   * away from the gate) the view keeps looking ahead all the way; a view that turns round to look the other way first
   * walks a share of the way, then turns the shorter way. Ends exactly on the player's view. The game reads where on the
   * road the view is (`roadS`): the world is drawn around it, and the journey's first line shows once it is passed.
   */
  private updateStep(dt: number): void {
    const T = this.times.step;
    const k = clamp(this.t / T, 0, 1);
    const m = easeInOutSine(k);
    const a = this.stepFrom;
    const b = this.stepTo;
    const turn = Math.abs(b.yaw - a.yaw) > TURN_AT ? easeInOutSine(clamp((k - TURN_FROM) / (1 - TURN_FROM), 0, 1)) : m;
    const cam = this.host.camera;
    this.roadS = lerp(a.s, b.s, m);
    this.roadX = lerp(a.x, b.x, m);
    this.viewAt(this.roadS, this.roadX, lerp(a.h, b.h, m), lerp(a.yaw, b.yaw, turn), lerp(a.pitch, b.pitch, turn), cam.position, cam.quaternion);
    cam.up.copy(cam.position).normalize();
    this.setLens(lerp(this.photoFov, this.host.fov(), smoothstep(0.1, 0.8, k)), this.screenAspect);
    this.breeze = lerp(0.38, 0.2, k);
    if (dt > 0 && k >= 1) this.finish();
  }

  private finish(): void {
    const cam = this.host.camera;
    cam.position.copy(this.landEye);
    cam.quaternion.copy(this.landQuat);
    cam.up.copy(this.landEye).normalize();
    this.setLens(this.host.fov(), this.screenAspect);
    const landing = this.landing ?? this.host.view();
    // (skipped before the view reached it: the first line still greets the player)
    this.onArrive?.();
    this.cancel();
    this.onLand?.({ s: landing.s, x: landing.x, heading: landing.heading.clone(), pitch: landing.pitch });
  }

  /** The envelope's shadow on the seat (0..1: it lifts with it). */
  private shadowLevel(level: number): void {
    const mat = this.envelopeShadow.material as THREE.MeshBasicMaterial;
    mat.opacity = 0.42 * level;
    this.envelopeShadow.visible = level > 0.01;
  }

  /**
   * The paper waiting to be taken has a soft light of its own (a little stronger after a long wait), and lights up where
   * the pointer rests on it; nothing blinks.
   */
  private updateHighlight(dt: number): void {
    const waiting = this.stage === 'seat' || this.stage === 'hold';
    const hovered = this.hover !== null;
    const longWait = this.idle > 9 ? 0.07 + 0.05 * Math.sin(this.time * 2.1) : 0;
    // (no pointer rests on a touch screen: the envelope glows a little more while it waits, from the start)
    const resting = this.touch ? 0.3 : 0.12;
    const want = !waiting ? 0 : this.stage === 'hold' ? (this.pulling ? 0.3 : 0.42) : hovered ? 0.62 : resting + longWait;
    this.highlight = damp(this.highlight, want, 10, dt);
    const h = this.highlight;
    const mats = this.stage === 'hold' ? this.photoMats.concat(this.envelopeMats) : this.envelopeMats;
    for (const mat of this.envelopeMats.concat(this.photoMats)) {
      const base = mat.userData.baseEmissive as THREE.Color | undefined;
      if (!base) continue;
      const k = mats.includes(mat) ? h : 0;
      mat.emissive.copy(base).lerp(HIGHLIGHT, clamp(k * 0.9, 0, 1));
      mat.emissiveIntensity = Math.max((mat.userData.baseEmissiveIntensity as number | undefined) ?? 0, k * 0.42);
    }
  }

  /** The pointer's look and the levels of sound, music and the breeze for this moment. */
  private updateFeedback(): void {
    const s = this.stage;
    const handsBusy = s === 'seat' || s === 'hold' || s === 'lift' || s === 'draw';
    if (this.locked) {
      this.cursor = '';
      this.crosshair = s === 'seat' || s === 'hold' ? (this.pulling ? 'grab' : this.hover ? 'target' : 'dot') : 'hidden';
    } else {
      this.crosshair = 'hidden';
      this.cursor = s === 'seat' ? (this.hover ? 'pointer' : 'default') : s === 'hold' ? (this.pulling ? 'grabbing' : this.hover ? 'grab' : 'default') : handsBusy ? 'default' : 'none';
    }
    // Sound: the train, the wind of the countryside, the yard itself.
    let train = 0.85;
    let wind = 0;
    let world = 0;
    let memory = 0;
    let duck = 0.32;
    if (s === 'alive') {
      const k = clamp(this.t / this.times.alive, 0, 1);
      train = 0.85 * (1 - smoothstep(0.05, 0.75, k));
      wind = 0.75 * smoothstep(0.1, 0.7, k);
      world = 0.5 * smoothstep(0.3, 1, k);
      memory = smoothstep(0.15, 0.85, k);
      duck = lerp(0.32, 0.8, smoothstep(0.1, 1, k));
    } else if (s === 'enter') {
      const k = clamp(this.t / this.times.enter, 0, 1);
      train = 0;
      wind = lerp(0.75, 0.55, k);
      world = lerp(0.5, 0.8, k);
      memory = 1;
      duck = lerp(0.8, 0.9, k);
    } else if (s === 'step') {
      const k = clamp(this.t / this.times.step, 0, 1);
      train = 0;
      wind = lerp(0.55, 0.42, k);
      world = lerp(0.8, 1, k);
      memory = 1;
      duck = lerp(0.9, 1, k);
    }
    this.trainSound = train;
    this.windSound = wind;
    this.worldSound = world;
    this.musicMemory = memory;
    this.musicDuck = duck;
  }

  dispose(): void {
    this.cancel();
    this.photo.dispose();
    this.train.dispose();
    this.envelopeCollider.geometry.dispose();
    (this.envelopeCollider.material as THREE.Material).dispose();
    const shadow = this.envelopeShadow.material as THREE.MeshBasicMaterial;
    shadow.map?.dispose();
    shadow.dispose();
    this.envelopeShadow.geometry.dispose();
  }
}
