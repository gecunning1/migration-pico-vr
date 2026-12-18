import * as THREE from 'three';

/**
 * off: not asked for; requesting: the browser is asking the player; waiting: listening, no reading yet; active: readings
 * arrive; denied: the player (or the page's host) refused; unsupported: no orientation sensor API; insecure: the page is
 * not in a secure context (HTTPS), where browsers withhold the sensor; nodata: listening, but no reading came.
 */
export type GyroStatus = 'off' | 'requesting' | 'waiting' | 'active' | 'denied' | 'unsupported' | 'insecure' | 'nodata';

/** How the phone's motion becomes a turn of the view. */
export interface GyroTuning {
  /** Degrees of view per degree the phone turns. */
  sensitivity: number;
  /** Degrees of motion ignored around the calibrated centre. */
  deadzone: number;
  /** 0..1 smoothing of the motion. */
  smoothing: number;
  /** Degrees the view may be turned to either side, and up or down. */
  rangeX: number;
  rangeY: number;
}

type PermissionState = 'granted' | 'denied' | 'default';
type OrientationEventClass = { requestPermission?: () => Promise<PermissionState> };

const DEG = Math.PI / 180;
/** Seconds to wait for the first reading before deciding there is none. */
const FIRST_READING = 1.8;
/** Seconds without a reading (page visible) before the sensor counts as gone. */
const SILENCE = 3;
/** A jump larger than this between readings closer than JUMP_MS is held back as a glitch (up to GLITCHES readings). */
const JUMP = 50 * DEG;
const JUMP_MS = 120;
const GLITCHES = 3;
/** Beyond this pitch the turn about the vertical is undefined (the phone points straight up or down): it is held. */
const GIMBAL = 82 * DEG;
/** Seconds the view takes to glide to where the phone points after a hold, a recentring or a change of mode. */
const EASE = 0.28;

const _euler = new THREE.Euler();
const _q = new THREE.Quaternion();
const _screen = new THREE.Quaternion();
const _ypr = new THREE.Euler();
const Z = new THREE.Vector3(0, 0, 1);
/** The camera looks out of the back of the phone, not out of its top: -90° about its x axis. */
const BACK = new THREE.Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2);

/** An angle in (-π, π] (a turn across the 0° / 360° line is the short way round). */
function wrap(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

function dead(v: number, zone: number): number {
  return Math.sign(v) * Math.max(0, Math.abs(v) - zone);
}

/** Linear up to 75 % of the range, then easing into it (no hard stop at the edge). */
function soft(v: number, range: number): number {
  const knee = range * 0.75;
  const a = Math.abs(v);
  if (a <= knee) return v;
  return Math.sign(v) * (knee + (range - knee) * Math.tanh((a - knee) / (range - knee)));
}

/** The screen's rotation from the phone's natural orientation, degrees (0, 90, 180, 270). */
function screenAngle(): number {
  const angle = screen.orientation?.angle;
  if (typeof angle === 'number') return angle;
  const legacy = (window as unknown as { orientation?: number }).orientation;
  return typeof legacy === 'number' ? legacy : 0;
}

/**
 * The phone's motion as a turn of the view, relative to how it was held when calibrated (never its absolute compass
 * heading, so switching it on never swings the view somewhere unexpected).
 *
 * Each reading of the DeviceOrientation API (alpha, beta, gamma: the device frame's Z-X'-Y'' angles against the
 * earth) becomes a quaternion of the screen's camera: the device's rotation, the camera out of its back, the screen's
 * own rotation (portrait, landscape either way). Its turn about the vertical and its tilt (YXZ) are measured against the
 * calibrated centre, the 360° line crossed the short way; jumps between two close readings are held back as glitches.
 * Then the dead zone, the sensitivity (the phone need not be turned as far as the view), a soft limit to the ranges and
 * the smoothing. While the player drags or turns something the offset is held still, and afterwards it glides back
 * to where the phone points.
 *
 * Reading the sensor may need the player's consent (iOS: DeviceOrientationEvent.requestPermission, from a tap) and a
 * secure context; a refusal, a missing sensor or a silent one leaves the status saying so, and the game falls back to
 * touch alone.
 */
export class GyroscopeInput {
  status: GyroStatus = 'off';
  /** The view's offset now (radians; yaw: to the left, pitch: up). */
  readonly offset = { yaw: 0, pitch: 0 };
  onStatus: ((status: GyroStatus) => void) | null = null;
  private listening = false;
  private sample: { yaw: number; pitch: number; at: number } | null = null;
  private center: { yaw: number; pitch: number } | null = null;
  private recenter = true;
  private suspect = 0;
  /**
   * Seconds of frames since listening began and since the last reading. Counted in the game's frames (each at most a
   * tenth of a second), not in clock time: a long stall of the page (a scene loading) is not a silent sensor.
   */
  private waited = 0;
  private sinceReading = 0;
  /** The offset the motion asks for, smoothed (before a hold). */
  private readonly live = { yaw: 0, pitch: 0 };
  private easing = false;
  private readonly disposers: Array<() => void> = [];

  constructor() {
    const reorient = () => this.calibrate();
    const visible = () => {
      if (document.visibilityState !== 'visible') return;
      this.calibrate();
      // (hidden, the page heard nothing: the silence counts from now)
      this.sinceReading = 0;
    };
    window.addEventListener('orientationchange', reorient);
    screen.orientation?.addEventListener?.('change', reorient);
    document.addEventListener('visibilitychange', visible);
    this.disposers.push(() => {
      window.removeEventListener('orientationchange', reorient);
      screen.orientation?.removeEventListener?.('change', reorient);
      document.removeEventListener('visibilitychange', visible);
    });
  }

  /** The browser offers an orientation sensor API at all. */
  static get available(): boolean {
    return typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;
  }

  /** Reading the sensor needs the player's consent, asked from a tap (iOS). */
  static get needsPermission(): boolean {
    return GyroscopeInput.available && typeof (window.DeviceOrientationEvent as unknown as OrientationEventClass).requestPermission === 'function';
  }

  /** Readings arrive (or are expected: listening, not yet decided). */
  get on(): boolean {
    return this.status === 'active' || this.status === 'waiting' || this.status === 'requesting';
  }

  /**
   * Ask for the sensor and start listening. Call from a tap when `needsPermission` (the request must be the tap's own
   * act: nothing is awaited before it). Resolves with the status (active comes with the first reading).
   */
  async enable(): Promise<GyroStatus> {
    if (this.listening) return this.status;
    if (!GyroscopeInput.available) return this.setStatus('unsupported');
    if (!window.isSecureContext) return this.setStatus('insecure');
    const api = window.DeviceOrientationEvent as unknown as OrientationEventClass;
    if (typeof api.requestPermission === 'function') {
      this.setStatus('requesting');
      let answer: PermissionState;
      try {
        answer = await api.requestPermission();
      } catch {
        // (not asked from a tap, or the host page withholds motion sensors)
        answer = 'denied';
      }
      if (answer !== 'granted') return this.setStatus('denied');
    }
    this.listen();
    return this.status;
  }

  /** Stop listening (the view glides back to where swipes left it); `status` says why (off: the player chose so). */
  disable(status: GyroStatus = 'off'): void {
    if (this.listening) {
      window.removeEventListener('deviceorientation', this.onOrientation);
      this.listening = false;
    }
    this.sample = null;
    this.easing = true;
    this.setStatus(status);
  }

  /** The way the phone is held now becomes the centre (the view glides back to it). */
  calibrate(): void {
    this.recenter = true;
    this.easing = true;
  }

  /** Glide to where the motion points (after a change of mode or of the tuning) instead of jumping there. */
  ease(): void {
    this.easing = true;
  }

  /** The motion now against the centre (degrees, before tuning): for playtests and the settings. */
  get raw(): { yaw: number; pitch: number } | null {
    if (!this.sample || !this.center) return null;
    return { yaw: wrap(this.sample.yaw - this.center.yaw) / DEG, pitch: (this.sample.pitch - this.center.pitch) / DEG };
  }

  private listen(): void {
    window.addEventListener('deviceorientation', this.onOrientation);
    this.listening = true;
    this.waited = 0;
    this.sinceReading = 0;
    this.sample = null;
    this.recenter = true;
    this.setStatus('waiting');
  }

  private readonly onOrientation = (e: DeviceOrientationEvent): void => {
    // (a desktop browser without the sensor sends one event with no angles)
    if (e.alpha === null || e.beta === null || e.gamma === null) return;
    const now = performance.now();
    _euler.set(e.beta * DEG, e.alpha * DEG, -e.gamma * DEG, 'YXZ');
    _q.setFromEuler(_euler).multiply(BACK).multiply(_screen.setFromAxisAngle(Z, -screenAngle() * DEG));
    _ypr.setFromQuaternion(_q, 'YXZ');
    const pitch = _ypr.x;
    const last = this.sample;
    let yaw = _ypr.y;
    if (Math.abs(pitch) > GIMBAL && last) yaw = last.yaw;
    if (last && now - last.at < JUMP_MS && this.suspect < GLITCHES) {
      const jump = Math.max(Math.abs(wrap(yaw - last.yaw)), Math.abs(pitch - last.pitch));
      if (jump > JUMP) {
        this.suspect++;
        return;
      }
    }
    this.suspect = 0;
    this.sample = { yaw, pitch, at: now };
    this.sinceReading = 0;
    if (this.recenter || !this.center) {
      this.center = { yaw, pitch };
      this.recenter = false;
    }
    if (this.status !== 'active') this.setStatus('active');
  };

  /**
   * One frame of `dt` seconds (at most 0.1): `tuning` null lets the view glide back to no offset (touch alone); `hold`
   * keeps the offset where it is (a drag in progress), after which it glides to where the phone points.
   */
  update(dt: number, tuning: GyroTuning | null, hold: boolean): void {
    if (this.listening && document.visibilityState === 'visible') {
      this.waited += Math.min(dt, 0.1);
      this.sinceReading += Math.min(dt, 0.1);
      if (this.status === 'waiting' && this.waited > FIRST_READING) this.setStatus('nodata');
      else if (this.status === 'active' && this.sinceReading > SILENCE) this.setStatus('nodata');
    }
    let yaw = 0;
    let pitch = 0;
    if (tuning && this.status === 'active' && this.sample && this.center) {
      const zone = tuning.deadzone * DEG;
      yaw = soft(dead(wrap(this.sample.yaw - this.center.yaw), zone) * tuning.sensitivity, tuning.rangeX * DEG);
      pitch = soft(dead(this.sample.pitch - this.center.pitch, zone) * tuning.sensitivity, tuning.rangeY * DEG);
    }
    const tau = 0.02 + (tuning?.smoothing ?? 0.5) * 0.2;
    const k = dt > 0 ? 1 - Math.exp(-dt / tau) : 0;
    this.live.yaw += (yaw - this.live.yaw) * k;
    this.live.pitch += (pitch - this.live.pitch) * k;
    if (hold) {
      this.easing = true;
      return;
    }
    if (!this.easing) {
      this.offset.yaw = this.live.yaw;
      this.offset.pitch = this.live.pitch;
      return;
    }
    const e = dt > 0 ? 1 - Math.exp(-dt / EASE) : 0;
    this.offset.yaw += (this.live.yaw - this.offset.yaw) * e;
    this.offset.pitch += (this.live.pitch - this.offset.pitch) * e;
    if (Math.abs(this.live.yaw - this.offset.yaw) + Math.abs(this.live.pitch - this.offset.pitch) < 0.002) this.easing = false;
  }

  private setStatus(status: GyroStatus): GyroStatus {
    if (status !== this.status) {
      this.status = status;
      this.onStatus?.(status);
    }
    return status;
  }

  dispose(): void {
    this.disable();
    for (const d of this.disposers.splice(0)) d();
  }
}
