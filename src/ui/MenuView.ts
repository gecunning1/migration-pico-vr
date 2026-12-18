import * as THREE from 'three';
import { clamp, damp, DEG, easeInOutSine, lerp, smoothstep } from '../core/math';

/** A view on the road: where the eyes are, which way they look, and the lens. */
export interface ViewPose {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  fov: number;
}

/** The menu's lens: long, so the planet floats whole and round in the middle of the screen. */
const MENU_FOV = 34;
/** Where the camera stands over the planet (it does not go round it): its latitude, and its longitude (the start of
 * the road, longitude 0, turned a little toward it). */
const ORBIT_LAT = 9 * DEG;
const ORBIT_LON = 0.35;
/** The planet's axis leans a little on the screen. */
const TILT = -16 * DEG;
/** The planet with its hills, as framed (its clouds float a little beyond). */
const BODY = 1.12;
/** Leaving the menu the camera draws back until the planet is this many times smaller: a point in the dark. */
const LEAVE_REACH = 40;
/** How far the player may turn the planet toward a pole (the camera's latitude stays inside this). */
const SPIN_LAT_LIMIT = 62 * DEG;
/** A turn let go spins on and slows down: its speed falls by e every this many seconds; and never faster than this. */
const SPIN_SETTLE = 0.45;
const SPIN_MAX_SPEED = 7;
/**
 * V19: the planet can be drawn closer (the wheel, two fingers) to look at its little buildings: at most this many times
 * its framed size on the screen; each wheel notch by this factor.
 */
const ZOOM_MAX = 2.8;
const ZOOM_STEP = 1.16;
/**
 * V21: how far above the ground anything on the planet can reach (hills, towers, the clouds at 20–32 m with their
 * puffs), and the farthest the near plane goes (the stars are 1200 m from the camera).
 */
const NEAR_CLEAR = 60;
const NEAR_MAX = 600;

const _v = new THREE.Vector3();
const _up = new THREE.Vector3();
const _right = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _origin = new THREE.Vector3();
const _back = new THREE.Vector3(0, 0, -1);
const _yAxis = new THREE.Vector3(0, 1, 0);
const _still = new THREE.Quaternion();
const _framed = new THREE.Quaternion();
const _framedPos = new THREE.Vector3();

/**
 * Where the planet stands on the screen in the menu: its centre in normalized device coordinates and its radius as a
 * share of half the screen's height. A little below the middle (V15.5: larger, the title above it wants more room than
 * the way in below), small enough to leave the title room above it and the way in below (the CSS of `.menu-space`
 * places them there); held upright, narrower than the screen.
 */
export function menuFraming(aspect: number): { x: number; y: number; r: number } {
  return { x: 0, y: -0.08, r: Math.min(0.48, 0.7 * aspect) };
}

/** Back up from the road to the menu's view (返回主菜单). */
interface Rise {
  curve: THREE.CatmullRomCurve3;
  t: number;
  seconds: number;
  /** The views at the two ends: the menu's (in space) and the one on the road. */
  space: THREE.Quaternion;
  road: THREE.Quaternion;
  spaceUp: THREE.Vector3;
  roadUp: THREE.Vector3;
  spaceFov: number;
  roadFov: number;
  /** The stars' turn at the menu's end (they come round to it on the way up). */
  turn: THREE.Quaternion;
  onDone: (() => void) | null;
}

/** Away from the planet (a journey begins or goes on): straight back from its centre, the view unturned. */
interface Leave {
  t: number;
  seconds: number;
  /** The view it began from (held while it goes: the road may be readied under it, the player seated). */
  from: THREE.Vector3;
  quaternion: THREE.Quaternion;
  up: THREE.Vector3;
  fov: number;
  /** The atmosphere then (begun on the way up from the road, the air thins out as it goes). */
  air: number;
  onDone: (() => void) | null;
}

/**
 * The main menu's camera: the little planet floating still in the middle of space, lit from the upper left as seen.
 * From there the camera draws straight back until the planet is a point in the dark (a journey begins or goes on: the
 * black comes down over it), and flies back up to it from the road (back to the menu). While it is `active` it owns
 * the camera and its lens; `atmosphere` (0 deep space, 1 on the ground) and `sun` give the sky and the light their
 * part.
 */
export class MenuView {
  /** The camera is the menu's (its position, its view, its lens). */
  active = false;
  /** 0 = deep space, 1 = on the road. */
  atmosphere = 0;
  /** Toward the sun, as seen from the planet. */
  readonly sun = new THREE.Vector3(0, 1, 0);
  private readonly radius: number;
  private flight: Rise | null = null;
  private away: Leave | null = null;
  /** The camera's near and far planes before a leave pushed them out (given back when the camera is let go). */
  private clipped: { camera: THREE.PerspectiveCamera; near: number; far: number } | null = null;
  private readonly orbitPos = new THREE.Vector3();
  private readonly orbitQuat = new THREE.Quaternion();
  private readonly orbitUp = new THREE.Vector3();
  /**
   * The planet as the player has turned it in the menu (V15.2, dragged with the mouse or a finger): the camera goes
   * round it by this much from the menu's own view (longitude, latitude), the sun staying where it is on the screen,
   * so the planet seems to turn in its light. Kept for the session.
   */
  private spinLon = 0;
  private spinLat = 0;
  private spinSpeedLon = 0;
  private spinSpeedLat = 0;
  private spinHeld = false;
  /** How much closer the planet is drawn than framed (V19): eased toward `zoomTarget`. */
  private zoom = 1;
  private zoomTarget = 1;
  /**
   * The turn of the view from the menu's own to the turned one: the stars are turned with it, so they keep still
   * while the planet turns.
   */
  readonly turn = new THREE.Quaternion();

  constructor(radius: number) {
    this.radius = radius;
  }

  /** In the menu's view (a flight under way is dropped). */
  show(): void {
    this.active = true;
    this.flight = null;
    this.away = null;
    this.atmosphere = 0;
    this.unclip();
  }

  /** Let the camera go (to the player's eyes). */
  stop(): void {
    this.active = false;
    this.flight = null;
    this.away = null;
    this.atmosphere = 1;
    this.unclip();
  }

  get flying(): boolean {
    return this.flight !== null || this.away !== null;
  }

  /** The player takes hold of the planet (a spin still going stops under the hand). */
  grab(): void {
    this.spinHeld = true;
    this.spinSpeedLon = 0;
    this.spinSpeedLat = 0;
  }

  /**
   * The planet dragged by (dx, dy) CSS pixels on a screen `width` x `height` pixels, `dt` seconds after the last move:
   * the ground under the pointer goes with it (in the middle of the planet's face, exactly).
   */
  spinBy(dx: number, dy: number, width: number, height: number, dt: number): void {
    // (the planet's ground, as framed: `menuFraming` sizes the planet with its hills)
    const k = BODY / Math.max(60, (menuFraming(width / Math.max(1, height)).r * this.zoom * height) / 2);
    const lon = -dx * k;
    const lat = this.spinLat;
    this.spinLon += lon;
    this.spinLat = clamp(this.spinLat + dy * k, -SPIN_LAT_LIMIT - ORBIT_LAT, SPIN_LAT_LIMIT - ORBIT_LAT);
    if (dt <= 0.001) return;
    // (the speed of the last moves, a little smoothed: the spin it is let go with)
    this.spinSpeedLon = clamp(lerp(this.spinSpeedLon, lon / dt, 0.6), -SPIN_MAX_SPEED, SPIN_MAX_SPEED);
    this.spinSpeedLat = clamp(lerp(this.spinSpeedLat, (this.spinLat - lat) / dt, 0.6), -SPIN_MAX_SPEED, SPIN_MAX_SPEED);
  }

  /** The wheel turned by `notches` (up, negative: closer). */
  zoomBy(notches: number): void {
    this.zoomTarget = clamp(this.zoomTarget * Math.pow(ZOOM_STEP, -notches), 1, ZOOM_MAX);
  }

  /** Two fingers spread by `ratio` (> 1 closer). */
  zoomScale(ratio: number): void {
    this.zoomTarget = clamp(this.zoomTarget * ratio, 1, ZOOM_MAX);
  }

  /** How much closer than framed the planet is drawn now (1: as framed). */
  get zoomed(): number {
    return this.zoom;
  }

  /** Let go `still` seconds after the last move: it spins on as fast as it went then (not at all after a pause). */
  letGo(still: number): void {
    this.spinHeld = false;
    if (still > 0.08) {
      this.spinSpeedLon = 0;
      this.spinSpeedLat = 0;
    }
  }

  /** How far a flight has come (0..1; 1 without one). */
  get flightK(): number {
    const f = this.flight ?? this.away;
    return f ? clamp(f.t / f.seconds, 0, 1) : 1;
  }

  /**
   * Away from the planet, in `seconds`, from the menu's view (or, on the way up from the road, from where the rise
   * has come): it shrinks to a point in the dark.
   */
  leave(camera: THREE.PerspectiveCamera, seconds: number, onDone: (() => void) | null = null): void {
    this.active = true;
    const rising = this.flight !== null;
    if (!rising) this.orbit(camera.aspect);
    this.flight = null;
    this.away = {
      t: 0,
      seconds: Math.max(0.1, seconds),
      from: (rising ? camera.position : this.orbitPos).clone(),
      quaternion: (rising ? camera.quaternion : this.orbitQuat).clone(),
      up: (rising ? camera.up : this.orbitUp).clone(),
      fov: rising ? camera.fov : MENU_FOV,
      air: this.atmosphere,
      onDone,
    };
  }

  /** Up from the view on the road the camera has now to the menu's view, in `seconds`. */
  rise(camera: THREE.PerspectiveCamera, seconds: number, onDone: (() => void) | null = null): void {
    this.active = true;
    this.away = null;
    this.unclip();
    this.orbit(camera.aspect);
    const road: ViewPose = { position: camera.position.clone(), quaternion: camera.quaternion.clone(), fov: camera.fov };
    this.flight = this.plan(this.orbitPos, this.orbitQuat, this.orbitUp, MENU_FOV, road, seconds, onDone);
    this.atmosphere = 1;
  }

  /** The flight ends now (a click, a key): its view is reached at once. */
  finish(camera: THREE.PerspectiveCamera): void {
    const f = this.flight ?? this.away;
    if (!f) return;
    f.t = f.seconds;
    this.update(0, camera);
  }

  update(dt: number, camera: THREE.PerspectiveCamera, clipPlanet = true): void {
    if (!this.active) return;
    const away = this.away;
    if (away) {
      away.t = Math.min(away.seconds, away.t + dt);
      const k = away.t / away.seconds;
      // Gently at first, then ever faster: straight back along the line through the planet's centre, which keeps
      // its place on the screen while it shrinks toward it.
      const reach = Math.pow(LEAVE_REACH, k * k);
      camera.position.copy(away.from).multiplyScalar(reach);
      camera.quaternion.copy(away.quaternion);
      camera.up.copy(away.up);
      this.lens(camera, away.fov);
      if (clipPlanet) this.clip(camera, camera.position.length());
      this.atmosphere = away.air * (1 - smoothstep(0, 0.3, k));
      if (away.t >= away.seconds) {
        this.away = null;
        // (the next time the menu shows, the planet is framed again as it was)
        this.zoom = this.zoomTarget = 1;
        const done = away.onDone;
        away.onDone = null;
        done?.();
      }
      return;
    }
    const f = this.flight;
    if (!f) {
      if (!this.spinHeld && (this.spinSpeedLon !== 0 || this.spinSpeedLat !== 0)) {
        this.spinLon += this.spinSpeedLon * dt;
        this.spinLat = clamp(this.spinLat + this.spinSpeedLat * dt, -SPIN_LAT_LIMIT - ORBIT_LAT, SPIN_LAT_LIMIT - ORBIT_LAT);
        const settle = Math.exp(-dt / SPIN_SETTLE);
        this.spinSpeedLon = Math.abs(this.spinSpeedLon * settle) < 0.002 ? 0 : this.spinSpeedLon * settle;
        this.spinSpeedLat = Math.abs(this.spinSpeedLat * settle) < 0.002 ? 0 : this.spinSpeedLat * settle;
      }
      this.zoom = Math.abs(this.zoom - this.zoomTarget) < 1e-4 ? this.zoomTarget : damp(this.zoom, this.zoomTarget, 7, dt);
      this.orbit(camera.aspect);
      camera.position.copy(this.orbitPos);
      camera.quaternion.copy(this.orbitQuat);
      camera.up.copy(this.orbitUp);
      this.lens(camera, MENU_FOV);
      if (clipPlanet) this.clip(camera, camera.position.length());
      this.atmosphere = 0;
      return;
    }
    f.t = Math.min(f.seconds, f.t + dt);
    // k: how far down toward the road (the rise flies the curve from its end back to its start).
    const k = 1 - f.t / f.seconds;
    f.curve.getPointAt(easeInOutSine(k), camera.position);
    if (clipPlanet) this.clip(camera, camera.position.length());
    // Near the road the view is the road's; higher up it turns to the planet's centre, then to the menu's framing.
    _up.copy(f.spaceUp).lerp(f.roadUp, smoothstep(0.2, 0.9, k)).normalize();
    _m.lookAt(camera.position, _origin, _up);
    _q.setFromRotationMatrix(_m);
    _q2.copy(f.space).slerp(_q, smoothstep(0, 0.35, k));
    _q2.slerp(f.road, smoothstep(0.55, 0.98, k));
    camera.quaternion.copy(_q2);
    camera.up.copy(_up);
    this.turn.copy(f.turn).slerp(_still, smoothstep(0, 0.6, k));
    this.lens(camera, lerp(f.spaceFov, f.roadFov, smoothstep(0.25, 0.9, k)));
    this.atmosphere = smoothstep(0.5, 0.93, k);
    this.light(camera.position, _up);
    if (f.t >= f.seconds) {
      this.flight = null;
      const done = f.onDone;
      f.onDone = null;
      this.atmosphere = 0;
      done?.();
    }
  }

  /**
   * The menu's view: the camera's place, its view (the planet framed in the middle), its up, the sun; turned round the
   * planet as far as the player has turned it (`turn`: from the menu's own view to this one).
   */
  private orbit(aspect: number): void {
    this.frame(aspect, 0, 0, _framedPos, _framed);
    this.frame(aspect, this.spinLat, this.spinLon, this.orbitPos, this.orbitQuat);
    this.orbitUp.copy(_up);
    this.turn.copy(this.orbitQuat).multiply(_framed.invert());
    this.light(this.orbitPos, _up);
  }

  /** The camera framing the planet from latitude/longitude turned by (lat, lon) from the menu's own (its up in `_up`). */
  private frame(aspect: number, lat: number, lon: number, pos: THREE.Vector3, quat: THREE.Quaternion): void {
    const la = ORBIT_LAT + lat;
    const lo = ORBIT_LON + lon;
    _v.set(Math.cos(la) * Math.cos(lo), Math.sin(la), -Math.cos(la) * Math.sin(lo));
    // The axis leans on the screen: up turned about the line of sight, square to it.
    _up.copy(_yAxis).applyAxisAngle(_v, TILT);
    _up.addScaledVector(_v, -_up.dot(_v)).normalize();
    const frame = menuFraming(aspect);
    const tan = Math.tan((MENU_FOV * DEG) / 2);
    // Far enough for the planet to fill its circle on the screen (drawn closer as far as the player has zoomed in;
    // the closer it comes, the nearer its middle comes to the middle of the screen).
    const r = frame.r * this.zoom;
    frame.y *= 1 - smoothstep(1, ZOOM_MAX, this.zoom);
    const angle = Math.atan(r * tan);
    const distance = (this.radius * BODY) / Math.sin(angle);
    pos.copy(_v).multiplyScalar(distance);
    _m.lookAt(pos, _origin, _up);
    quat.setFromRotationMatrix(_m);
    // Turned so the planet's centre is seen at the framing's point.
    _a.set(frame.x * aspect * tan, frame.y * tan, -1).normalize();
    _q.setFromUnitVectors(_back, _a).invert();
    quat.multiply(_q);
  }

  /** The sun stands at the upper left of the view, a little in front of the planet. */
  private light(eye: THREE.Vector3, up: THREE.Vector3): void {
    _b.copy(eye).normalize();
    _right.crossVectors(_a.copy(_b).negate(), up).normalize();
    this.sun.copy(_b).multiplyScalar(0.62).addScaledVector(up, 0.52).addScaledVector(_right, -0.58).normalize();
  }

  private lens(camera: THREE.PerspectiveCamera, fov: number): void {
    if (Math.abs(camera.fov - fov) < 0.001) return;
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }

  /**
   * Far away the planet must stay inside the far plane; the near one moves out with it, so the depth keeps its
   * precision (nothing is near the camera in space; the sky and the stars stay well beyond it). `distance`: the
   * camera's from the planet's centre. V21: the menu's view at rest and the flight up to it are clipped too; with the
   * road's 5 cm near plane the depth over 700 m was coarser than half a metre, and the little buildings on the planet,
   * its road and its land flickered through each other. The near plane stays at half the way to the nearest thing that
   * can be there (the hills, the tallest towers and the clouds stay within NEAR_CLEAR of the ground), short of the
   * stars.
   */
  private clip(camera: THREE.PerspectiveCamera, distance: number): void {
    const c = (this.clipped ??= { camera, near: camera.near, far: camera.far });
    const far = Math.max(c.far, distance * 1.5);
    const near = clamp((distance - this.radius - NEAR_CLEAR) * 0.5, c.near, NEAR_MAX);
    if (camera.far === far && camera.near === near) return;
    camera.far = far;
    camera.near = near;
    camera.updateProjectionMatrix();
  }

  private unclip(): void {
    const c = this.clipped;
    if (!c) return;
    this.clipped = null;
    c.camera.near = c.near;
    c.camera.far = c.far;
    c.camera.updateProjectionMatrix();
  }

  /**
   * The way between the menu's view and one on the road: around the planet (never through it) at a height falling
   * from the orbit's, then in from behind and above the eyes, along their way.
   */
  private plan(
    spacePos: THREE.Vector3,
    space: THREE.Quaternion,
    spaceUp: THREE.Vector3,
    spaceFov: number,
    road: ViewPose,
    seconds: number,
    onDone: (() => void) | null,
  ): Rise {
    const R = this.radius;
    const eye = road.position.clone();
    const up = eye.clone().normalize();
    // The eyes' way along the ground.
    const fwd = _back.clone().applyQuaternion(road.quaternion);
    fwd.addScaledVector(up, -fwd.dot(up));
    if (fwd.lengthSq() < 1e-6) fwd.crossVectors(up, _yAxis);
    if (fwd.lengthSq() < 1e-6) fwd.set(1, 0, 0);
    fwd.normalize();
    const near = eye.clone().addScaledVector(up, 22).addScaledVector(fwd, -26);
    const low = eye.clone().addScaledVector(up, 3.2).addScaledVector(fwd, -6.5);
    const from = spacePos.clone();
    const points = [from];
    // Two points on the great circle from the orbit toward `near`, high enough that no chord cuts the planet.
    const a = from.clone().normalize();
    const b = near.clone().normalize();
    const axis = new THREE.Vector3().crossVectors(a, b);
    const total = a.angleTo(b);
    if (axis.lengthSq() < 1e-8) axis.copy(spaceUp).cross(a);
    if (axis.lengthSq() < 1e-8) axis.set(0, 1, 0);
    axis.normalize();
    for (const [share, floor] of [[1 / 3, 1.85], [2 / 3, 1.5]] as const) {
      const r = Math.max(R * floor, lerp(from.length(), near.length(), share));
      points.push(a.clone().applyAxisAngle(axis, total * share).multiplyScalar(r));
    }
    points.push(near, low, eye);
    return {
      curve: new THREE.CatmullRomCurve3(points, false, 'centripetal', 0.5),
      t: 0,
      seconds: Math.max(0.1, seconds),
      space: space.clone(),
      road: road.quaternion.clone(),
      spaceUp: spaceUp.clone(),
      roadUp: up,
      spaceFov,
      roadFov: road.fov,
      turn: this.turn.clone(),
      onDone,
    };
  }
}
