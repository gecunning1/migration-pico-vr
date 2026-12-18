import * as THREE from 'three';
import type { PlayerSettingsConfig } from '../core/Config';
import { clamp, damp, easeInOutCubic } from '../core/math';
import type { MoveIntent } from '../input/UnifiedInputController';
import { createFrame, type PlanetPath } from './PlanetPath';

export type Obstacle =
  | { kind: 'circle'; s: number; x: number; r: number }
  | { kind: 'box'; s0: number; s1: number; x0: number; x1: number };

interface FocusState {
  target: THREE.Vector3;
  t: number;
  duration: number;
  fromHeading: THREE.Vector3;
  fromPitch: number;
}

const _wish = new THREE.Vector3();
const _rightH = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _look = new THREE.Vector3();
const _frame = createFrame();
const _q = new THREE.Quaternion();
const _view = new THREE.Vector3();

/**
 * First-person controller constrained to the planet road. The player looks
 * freely, but movement is resolved in path-local coordinates so progress can
 * only increase: a checkpoint plus a small backtrack allowance forms an
 * invisible wall behind, gates of unfinished memories block ahead, the road
 * width clamps the sides, and props collide as circles/boxes in (s, x).
 */
export class PlayerController {
  readonly path: PlanetPath;
  settings: PlayerSettingsConfig;
  s = 0;
  x = 0;
  maxS = 0;
  checkpointS = 0;
  maxAllowedS = Infinity;
  speedScale = 1;
  /** Further walking-speed factor (slow steps while a finished memory is shown). */
  speedLimit = 1;
  /** Metres the eye is lifted above its normal height (the view rises to take in a changed scene). */
  eyeLift = 0;
  /** Player settings: mouse sensitivity multiplier and vertical inversion. */
  sensitivityScale = 1;
  invertY = false;
  /** Player setting “镜头晃动”: 0 keeps the view still while walking (no head bob). */
  bobScale = 1;
  enabled = false;
  devUnlocked = false;
  /**
   * While a memory is unfinished the player may walk back this far: to what is still to be done there, once they
   * have walked past it (never into completed areas).
   */
  roamFloor: number | null = null;
  readonly heading = new THREE.Vector3(1, 0, 0);
  pitch = 0;
  /**
   * The phone's motion (GyroscopeInput): a turn of the view alone, left and up (radians), like a head turning on a
   * walking body. Walking keeps to the heading.
   */
  viewYaw = 0;
  viewPitch = 0;
  /** A lift of the view the story asks for (radians, added to the player's own pitch): the world risen overhead. */
  pitchBias = 0;
  readonly position = new THREE.Vector3();
  readonly up = new THREE.Vector3(0, 1, 0);
  readonly forward = new THREE.Vector3(0, 0, -1);
  getWalkHalfWidth: (s: number) => number = () => 2.4;
  /** Lateral range the player may walk at s (the road, a yard, a platform up to a train's door). */
  getWalkRange: (s: number) => readonly [number, number] = (s) => {
    const half = this.getWalkHalfWidth(s);
    return [-half, half];
  };
  getObstacles: () => readonly Obstacle[] = () => [];
  onStep: (() => void) | null = null;
  onBlocked: ((reason: 'backtrack' | 'gate') => void) | null = null;
  private velS = 0;
  private velX = 0;
  private tapTime = 0;
  private bobPhase = 0;
  private bobAmount = 0;
  private pendingYaw = 0;
  private pendingPitch = 0;
  private lastLookTime = -10;
  private elapsed = 0;
  private focus: FocusState | null = null;
  private blockedCooldown = 0;

  constructor(path: PlanetPath, settings: PlayerSettingsConfig) {
    this.path = path;
    this.settings = settings;
  }

  teleport(s: number, x = 0, faceForward = true): void {
    this.s = clamp(s, 0, this.path.length);
    this.x = x;
    this.maxS = this.s;
    this.velS = 0;
    this.velX = 0;
    this.focus = null;
    if (faceForward) {
      this.path.localFrame(this.s, this.x, 0, _frame);
      this.heading.copy(_frame.tangent);
      this.pitch = -0.04;
    }
    this.refreshPose();
  }

  /**
   * Mouse look. The turn is applied over a few frames (a light inertia, ~40 ms), never all at once on a frame
   * boundary, so fast flicks stay smooth on uneven frame times.
   */
  look(dx: number, dy: number): void {
    if (Math.abs(dx) + Math.abs(dy) > 0.5) this.lastLookTime = this.elapsed;
    if (this.focus && Math.abs(dx) + Math.abs(dy) > 6) {
      this.focus = null;
      this.focusCut = true;
    }
    const sens = this.settings.mouseSensitivity * this.sensitivityScale;
    this.pendingYaw += -dx * sens;
    this.pendingPitch += -dy * sens * (this.invertY ? -1 : 1);
  }

  /** A swipe on a touch screen: turn by `yaw` radians (to the left) and `pitch` (up), eased like mouse look. */
  lookBy(yaw: number, pitch: number): void {
    if (Math.abs(yaw) + Math.abs(pitch) > 0.001) this.lastLookTime = this.elapsed;
    if (this.focus && Math.abs(yaw) + Math.abs(pitch) > 0.013) {
      this.focus = null;
      this.focusCut = true;
    }
    this.pendingYaw += yaw;
    this.pendingPitch += pitch;
  }

  /** Turn the view by `yaw` radians (to the left for positive) and tilt it by `pitch` (up), eased like mouse look. */
  turn(yaw: number, pitch = 0): void {
    this.pendingYaw += yaw;
    this.pendingPitch += pitch;
  }

  private applyLook(dt: number): void {
    if (this.pendingYaw === 0 && this.pendingPitch === 0) return;
    const k = dt > 0 ? 1 - Math.exp(-dt / 0.04) : 1;
    const yaw = Math.abs(this.pendingYaw) < 1e-5 ? this.pendingYaw : this.pendingYaw * k;
    const pitch = Math.abs(this.pendingPitch) < 1e-5 ? this.pendingPitch : this.pendingPitch * k;
    this.pendingYaw -= yaw;
    this.pendingPitch -= pitch;
    _q.setFromAxisAngle(this.up, yaw);
    this.heading.applyQuaternion(_q);
    this.pitch = clamp(this.pitch + pitch, -1.35, 1.35);
  }

  /**
   * Smoothly turn the view toward a world point (cancelled by deliberate mouse movement). The view is never swung
   * round: a point far to the side or behind is only turned toward by 70°, and the turn takes longer the further
   * it goes.
   */
  /** The last guided turn was cut short by the player looking for themselves (V18: a look round stops there). */
  focusCut = false;

  /** A guided turn is under way. */
  get focusing(): boolean {
    return this.focus !== null;
  }

  focusOn(target: THREE.Vector3, duration = 1.4): void {
    this.focusCut = false;
    _tmp.copy(target).sub(this.position);
    _tmp.addScaledVector(this.up, -_tmp.dot(this.up));
    let goal = target.clone();
    if (_tmp.lengthSq() > 1e-6) {
      _tmp.normalize();
      const angle = Math.acos(clamp(_tmp.dot(this.heading), -1, 1));
      const max = (70 * Math.PI) / 180;
      if (angle > max) {
        // Aim at a point 70° round toward the target, at the target's height and distance.
        _wish.crossVectors(this.heading, _tmp);
        const sign = Math.sign(_wish.dot(this.up)) || 1;
        _q.setFromAxisAngle(this.up, sign * max);
        const dist = target.clone().sub(this.position).length();
        const vertical = target.clone().sub(this.position).dot(this.up);
        goal = this.position.clone().addScaledVector(this.heading.clone().applyQuaternion(_q), Math.sqrt(Math.max(0.01, dist * dist - vertical * vertical))).addScaledVector(this.up, vertical);
      }
      duration = Math.max(duration, 1.1 + Math.min(angle, max) * 0.9);
    }
    this.focus = { target: goal, t: 0, duration, fromHeading: this.heading.clone(), fromPitch: this.pitch };
  }

  /** A single tap of the forward key still produces a visible step. */
  tapForward(): void {
    this.tapTime = 0.32;
  }

  get minS(): number {
    if (this.devUnlocked) return 0;
    if (this.roamFloor !== null) return Math.max(this.checkpointS, Math.min(this.roamFloor, this.maxS - this.settings.backtrack));
    return Math.max(this.checkpointS, this.maxS - this.settings.backtrack);
  }

  /** `move`: the walking intent of the frame (keys and the touch stick, see UnifiedInputController). */
  update(dt: number, move: MoveIntent | null, inputEnabled: boolean): void {
    this.elapsed += dt;
    this.applyLook(dt);
    this.blockedCooldown = Math.max(0, this.blockedCooldown - dt);
    let fwd = 0;
    let strafe = 0;
    let run = false;
    if (move && inputEnabled && this.enabled) {
      fwd = move.forward;
      strafe = move.strafe;
      run = move.run;
    }
    if (this.tapTime > 0 && this.enabled) {
      this.tapTime -= dt;
      fwd = Math.max(fwd, 1);
    }

    this.path.localFrame(this.s, this.x, 0, _frame);
    this.up.copy(_frame.up);
    this.reorthogonalizeHeading(_frame.tangent);

    _rightH.crossVectors(this.heading, this.up).normalize();
    _wish.set(0, 0, 0).addScaledVector(this.heading, fwd).addScaledVector(_rightH, strafe);
    if (_wish.lengthSq() > 1) _wish.normalize();
    const speed = (run ? this.settings.runSpeed : this.settings.walkSpeed) * this.speedScale * this.speedLimit;
    _wish.multiplyScalar(speed);
    const targetVs = _wish.dot(_frame.tangent);
    const targetVx = _wish.dot(_frame.right);
    this.velS = damp(this.velS, targetVs, 9, dt);
    this.velX = damp(this.velX, targetVx, 9, dt);

    let ns = this.s + this.velS * dt;
    let nx = this.x + this.velX * dt;
    const r = this.settings.radius;

    for (let iter = 0; iter < 2; iter++) {
      for (const o of this.getObstacles()) {
        if (o.kind === 'circle') {
          if (Math.abs(o.s - ns) > o.r + 2) continue;
          const ds = ns - o.s;
          const dx = nx - o.x;
          const d = Math.hypot(ds, dx);
          const minD = o.r + r;
          if (d < minD) {
            if (d < 1e-5) { nx += minD; continue; }
            ns += (ds / d) * (minD - d);
            nx += (dx / d) * (minD - d);
          }
        } else {
          if (ns < o.s0 - r - 1 || ns > o.s1 + r + 1) continue;
          const cs = clamp(ns, o.s0, o.s1);
          const cx = clamp(nx, o.x0, o.x1);
          const ds = ns - cs;
          const dx = nx - cx;
          const d = Math.hypot(ds, dx);
          if (d > 1e-5 && d < r) {
            ns += (ds / d) * (r - d);
            nx += (dx / d) * (r - d);
            // Walking square into the end of something narrow (a ticket gate, a post): slide off to its nearer side
            // instead of standing stuck against it.
            if (dx === 0 && ds < 0 && this.velS > 0.2 && o.x1 - o.x0 <= 0.9 && iter === 0) {
              const left = nx - o.x0 + r;
              const right = o.x1 - nx + r;
              nx += (left < right ? -1 : 1) * Math.min(this.velS * dt * 0.9, Math.min(left, right));
            }
          } else if (d <= 1e-5) {
            const pens: Array<[number, number, number]> = [
              [o.s0 - r - ns, 0, Math.abs(o.s0 - r - ns)],
              [o.s1 + r - ns, 0, Math.abs(o.s1 + r - ns)],
              [0, o.x0 - r - nx, Math.abs(o.x0 - r - nx)],
              [0, o.x1 + r - nx, Math.abs(o.x1 + r - nx)],
            ];
            pens.sort((a, b) => a[2] - b[2]);
            const best = pens[0]!;
            ns += best[0];
            nx += best[1];
          }
        }
      }
    }

    const minS = this.minS;
    // The floor only stops backward motion; if it moved up past the player (a memory finished while they
    // stood further back) they are not pushed forward — they just cannot go further back.
    const floor = Math.min(minS, this.s);
    if (ns < floor) {
      if (this.velS < -0.4 && this.blockedCooldown <= 0) {
        this.blockedCooldown = 4;
        this.onBlocked?.('backtrack');
      }
      ns = floor;
      this.velS = Math.max(0, this.velS);
    }
    const limit = this.devUnlocked ? this.path.length - 0.5 : Math.min(this.maxAllowedS - r, this.path.length - 0.5);
    if (ns > limit) {
      if (this.velS > 0.4 && this.blockedCooldown <= 0) {
        this.blockedCooldown = 3;
        this.onBlocked?.('gate');
      }
      ns = Math.max(floor, limit);
      this.velS = Math.min(0, this.velS);
    }
    const [lo, hi] = this.getWalkRange(ns);
    nx = clamp(nx, Math.min(-0.2, lo + r), Math.max(0.2, hi - r));

    const moved = Math.hypot(ns - this.s, nx - this.x);
    this.s = ns;
    this.x = nx;
    this.maxS = Math.max(this.maxS, this.s);

    if (fwd > 0 && Math.abs(strafe) < 0.05 && this.elapsed - this.lastLookTime > 0.6 && !this.focus) {
      this.steerTowardPath(dt);
    }

    const walking = moved > 0.002;
    this.bobAmount = damp(this.bobAmount, walking ? 1 : 0, 6, dt);
    if (walking) {
      const before = Math.floor(this.bobPhase / Math.PI);
      this.bobPhase += moved * 2.1;
      if (Math.floor(this.bobPhase / Math.PI) !== before) this.onStep?.();
    }

    if (this.focus) this.updateFocus(dt);
    this.refreshPose();
  }

  private reorthogonalizeHeading(fallback: THREE.Vector3): void {
    this.heading.addScaledVector(this.up, -this.heading.dot(this.up));
    if (this.heading.lengthSq() < 1e-6) this.heading.copy(fallback);
    this.heading.normalize();
  }

  private steerTowardPath(dt: number): void {
    const assist = this.settings.steerAssist;
    if (assist <= 0) return;
    // (a branch road turns hard where it leaves the spiral and where it joins it again — a hairpin either end of its
    // loop — and runs through narrow places, a bridge between railings, a row of doorways: there the view is helped
    // toward the middle of the road a few steps ahead, round the whole bend, and sooner)
    const branch = this.path.detourAt(this.s) !== null;
    if (branch) {
      this.path.localToWorld(Math.min(this.path.length, this.s + 2.4), 0, 0, _look);
      _look.sub(this.position);
      _look.addScaledVector(this.up, -_look.dot(this.up));
      if (_look.lengthSq() < 1e-4) return;
      _look.normalize();
    } else {
      this.path.frameAt(this.s, _frame);
      _look.copy(_frame.tangent);
    }
    const dot = clamp(this.heading.dot(_look), -1, 1);
    _tmp.crossVectors(_look, this.heading);
    const angle = Math.atan2(_tmp.dot(this.up), dot);
    if (Math.abs(angle) > (branch ? 2.6 : 0.7)) return;
    const correction = -angle * (1 - Math.exp(-assist * (branch ? 3.2 : 1.6) * dt));
    _q.setFromAxisAngle(this.up, correction);
    this.heading.applyQuaternion(_q);
  }

  private updateFocus(dt: number): void {
    const f = this.focus;
    if (!f) return;
    f.t += dt;
    const k = easeInOutCubic(clamp(f.t / f.duration, 0, 1));
    _tmp.copy(f.target).sub(this.position);
    const vertical = _tmp.dot(this.up);
    _tmp.addScaledVector(this.up, -vertical);
    const horizontal = _tmp.length();
    if (horizontal > 1e-4) {
      _tmp.normalize();
      this.heading.copy(f.fromHeading).lerp(_tmp, k).normalize();
      const targetPitch = Math.atan2(vertical, horizontal);
      this.pitch = f.fromPitch + (clamp(targetPitch, -1.2, 1.2) - f.fromPitch) * k;
    }
    if (f.t >= f.duration) this.focus = null;
  }

  refreshPose(): void {
    const bob = Math.sin(this.bobPhase) * 0.035 * this.settings.headBob * this.bobScale * this.bobAmount;
    this.path.localFrame(this.s, this.x, this.settings.eyeHeight + bob + this.eyeLift, _frame);
    this.position.copy(_frame.pos);
    this.up.copy(_frame.up);
    this.reorthogonalizeHeading(_frame.tangent);
    const pitch = clamp(this.pitch + this.viewPitch + this.pitchBias, -1.45, 1.45);
    _view.copy(this.heading);
    if (this.viewYaw !== 0) _view.applyQuaternion(_q.setFromAxisAngle(this.up, this.viewYaw));
    this.forward.copy(_view).multiplyScalar(Math.cos(pitch)).addScaledVector(this.up, Math.sin(pitch)).normalize();
  }

  applyCamera(camera: THREE.PerspectiveCamera): void {
    camera.position.copy(this.position);
    camera.up.copy(this.up);
    _look.copy(this.position).add(this.forward);
    camera.lookAt(_look);
  }
}
