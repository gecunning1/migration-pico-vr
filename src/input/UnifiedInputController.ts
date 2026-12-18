import type { GyroTuning } from './GyroscopeInput';
import { GyroscopeInput } from './GyroscopeInput';
import type { InputManager } from '../player/InputManager';
import { TouchInput, type TouchHandler } from './TouchInput';
import { VirtualJoystick } from './VirtualJoystick';
import { MOUSE_AS_FINGER, fingerPointer, touchCapable, touchPrimary } from './platform';
import type { LookMode } from '../core/Settings';

/** The input the player is using now: keyboard and mouse, or a touch screen (its stick, swipes and the phone's motion). */
export type InputMethod = 'mouse' | 'touch';

/** Where the player wants to walk this frame: ahead (-1..1, the stick never backward), to the right, hurrying. */
export interface MoveIntent {
  forward: number;
  strafe: number;
  run: boolean;
}

/** The keys that walk (keyboard use switches a touch-capable device back to keyboard and mouse). */
const WALK_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
/** Seconds the stick's push takes to come up (a soft start) and to fall away (it stops promptly). */
const RISE = 0.09;
const FALL = 0.05;
/** In the mixed mode the phone's motion only nudges the view: this share of the ranges. */
const HYBRID_RANGE = 0.4;

export { MOUSE_AS_FINGER, fingerPointer, hostPlatform, touchCapable, touchPrimary } from './platform';

/**
 * The one place every input comes together before the game uses it. Keyboard and mouse (InputManager), the touch
 * stick (VirtualJoystick), swipes and presses (TouchInput, decided by the TouchInteractionAdapter) and the phone's
 * motion (GyroscopeInput) never move the player or turn the camera themselves: they leave a walking intent, a swipe to
 * look by and a view offset here, which the game hands on to the PlayerController (and the prelude's carriage) once a
 * frame. The method in use (mouse or touch) follows whatever the player last touched, so a touch laptop switches
 * between the two.
 */
export class UnifiedInputController {
  readonly keys: InputManager;
  readonly joystick: VirtualJoystick;
  readonly gyro = new GyroscopeInput();
  readonly capable = touchCapable();
  touch: TouchInput | null = null;
  method: InputMethod;
  onMethod: ((method: InputMethod) => void) | null = null;
  /** The walking intent of this frame (keys and stick together). */
  readonly move: MoveIntent = { forward: 0, strafe: 0, run: false };
  /** Seconds the stick has been pulled back (the road only goes on: the game says so after a moment). */
  pullBack = 0;
  private readonly eased = { forward: 0, strafe: 0 };
  private lookX = 0;
  private lookY = 0;
  private readonly disposers: Array<() => void> = [];

  constructor(keys: InputManager, layer: HTMLElement) {
    this.keys = keys;
    this.joystick = new VirtualJoystick(layer);
    this.method = touchPrimary() ? 'touch' : 'mouse';
    const element = keys.element;
    // The mouse (moved on purpose, or pressed) and the walking keys bring keyboard-and-mouse back (not in the phone
    // preview on a desktop: there the mouse is the finger, and the keys walk on with the phone's controls on screen).
    const onPointer = (e: PointerEvent) => {
      if (fingerPointer(e)) return;
      if (e.type === 'pointerdown' || Math.abs(e.movementX) + Math.abs(e.movementY) > 3) this.setMethod('mouse');
    };
    const onKey = (e: KeyboardEvent) => { if (WALK_KEYS.has(e.code) && !MOUSE_AS_FINGER) this.setMethod('mouse'); };
    element.addEventListener('pointerdown', onPointer);
    window.addEventListener('pointermove', onPointer);
    window.addEventListener('keydown', onKey);
    this.disposers.push(() => {
      element.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('keydown', onKey);
    });
  }

  /** Touches of the game surface go to `handler` (one finger landing switches to touch). */
  attachTouch(handler: TouchHandler): void {
    this.touch = new TouchInput(this.keys.element, {
      down: (p) => {
        this.setMethod('touch');
        return handler.down(p);
      },
      move: (p) => handler.move(p),
      up: (p, cancelled) => handler.up(p, cancelled),
    });
  }

  setMethod(method: InputMethod): void {
    if (method === this.method) return;
    this.method = method;
    if (method === 'mouse') this.release();
    this.onMethod?.(method);
  }

  get touchMode(): boolean {
    return this.method === 'touch';
  }

  /** A finger looked about by (dx, dy) CSS pixels. */
  addLook(dx: number, dy: number): void {
    this.lookX += dx;
    this.lookY += dy;
  }

  /** The swipe to look by since the last call (CSS pixels). */
  takeLook(): { dx: number; dy: number } {
    const out = { dx: this.lookX, dy: this.lookY };
    this.lookX = 0;
    this.lookY = 0;
    return out;
  }

  /** Every finger and the stick let go (a menu opened, the player lost control). */
  release(): void {
    this.touch?.cancelAll();
    this.joystick.release();
    this.lookX = 0;
    this.lookY = 0;
    this.eased.forward = 0;
    this.eased.strafe = 0;
    this.pullBack = 0;
  }

  /** The tuning of the phone's motion in a look mode (null: the motion is not used). */
  static gyroTuning(mode: LookMode, tuning: GyroTuning): GyroTuning | null {
    if (mode === 'touch') return null;
    if (mode === 'gyro') return tuning;
    return { ...tuning, rangeX: tuning.rangeX * HYBRID_RANGE, rangeY: tuning.rangeY * HYBRID_RANGE };
  }

  /**
   * One frame: the walking intent from the keys and the stick (the stick eased in and out), and the phone's motion
   * (`hold`: a drag or a turn is in progress, the view keeps still meanwhile).
   */
  update(dt: number, walking: boolean, tuning: GyroTuning | null, hold: boolean): void {
    const k = this.keys;
    const keyForward = (k.isDown('KeyW') || k.isDown('ArrowUp') ? 1 : 0) - (k.isDown('KeyS') || k.isDown('ArrowDown') ? 1 : 0);
    const keyStrafe = (k.isDown('KeyD') || k.isDown('ArrowRight') ? 1 : 0) - (k.isDown('KeyA') || k.isDown('ArrowLeft') ? 1 : 0);
    const stick = this.joystick;
    // The stick only walks on along the story's road: pulled back it does nothing (the game says why).
    const want = { forward: walking ? Math.max(0, stick.y) : 0, strafe: walking ? stick.x : 0 };
    for (const axis of ['forward', 'strafe'] as const) {
      const cur = this.eased[axis];
      const tau = Math.abs(want[axis]) > Math.abs(cur) ? RISE : FALL;
      this.eased[axis] = dt > 0 ? cur + (want[axis] - cur) * (1 - Math.exp(-dt / tau)) : want[axis];
      if (Math.abs(this.eased[axis]) < 1e-3 && want[axis] === 0) this.eased[axis] = 0;
    }
    this.pullBack = walking && stick.active && stick.y < -0.55 && Math.abs(stick.x) < 0.6 ? this.pullBack + dt : 0;
    this.move.forward = Math.max(-1, Math.min(1, keyForward + this.eased.forward));
    this.move.strafe = Math.max(-1, Math.min(1, keyStrafe + this.eased.strafe));
    this.move.run = k.isDown('ShiftLeft') || k.isDown('ShiftRight') || (walking && stick.run);
    this.gyro.update(dt, tuning, hold);
  }

  dispose(): void {
    this.touch?.dispose();
    this.gyro.dispose();
    for (const d of this.disposers.splice(0)) d();
  }
}
