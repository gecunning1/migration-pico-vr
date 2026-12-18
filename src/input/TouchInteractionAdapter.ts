import type { GamePhase } from '../core/GameManager';
import type { PointerInfo } from '../player/InputManager';
import type { PreludeSequence } from '../prelude/PreludeSequence';
import type { InteractionSystem } from '../systems/InteractionSystem';
import type { TouchHandler, TouchPoint } from './TouchInput';
import type { UnifiedInputController } from './UnifiedInputController';

/** What the game offers the fingers (implemented by the GameManager). */
export interface TouchHost {
  readonly controls: UnifiedInputController;
  phase(): GamePhase;
  /** The prelude's carriage, while it runs and is not paused. */
  prelude(): PreludeSequence | null;
  /** The interaction system while the player walks (null: nothing can be taken now). */
  interaction(): InteractionSystem | null;
  /** The player may walk now (the stick takes thumbs). */
  walking(): boolean;
  /** Where the prop held in the hand for the current step is on the surface (CSS px; null: none waiting). */
  handRect(): { x0: number; y0: number; x1: number; y1: number } | null;
  /** A tap where nothing is to be taken: skips the opening's flight, or the boarding at the end. */
  tapScreen(): void;
  /** Any finger landed on the game (the sound may start now). */
  touched(): void;
  /** A finger pressed something of the game (its primary input; the sound may start now). */
  pressed(): void;
  /** V32: a finger landed on the step's thing from too far away to take it (the game says to come closer). */
  tooFar(): void;
  /** A swipe in the prelude's carriage (CSS px). */
  lookPrelude(dx: number, dy: number): void;
}

/**
 * The touch wording of the hints that name the mouse or the wheel (keyed by the Chinese they replace): the same
 * act, done with a finger. Shown while the touch screen is in use.
 */
const TOUCH_HINTS: Readonly<Record<string, string>> = {
  '③ 按住面皮，来回移动鼠标捏褶子': '③ 按住面皮，来回拖动捏褶子',
  '滚动滚轮，让红色路线朝前': '左右拖动地图，让红色路线朝前',
  '滚动滚轮转地图，对准前方的路': '左右拖动转地图，对准前方的路',
  '滚动滚轮，把“上海”拉向“杭州”': '按住向右拖，把“上海”拉向“杭州”',
  '按住鼠标，在蒙着灰的玻璃上来回擦': '手指按住，在蒙着灰的玻璃上来回擦',
  '滚动滚轮，翻到上一张车票': '向左拖动车票，翻到上一张',
  '滚动滚轮，再往回翻一张': '按住向左拖，再往回翻一张',
};

/** A hint as it reads on a touch screen (most need no change). */
export function touchHint(text: string): string {
  return TOUCH_HINTS[text] ?? text;
}

/** How far a tap may wander (CSS px) before it is a swipe. */
const TAP_MOVE = 14;
/** A fingertip covers more than the pixel under it: the current step's target is taken this near (CSS px). */
const SLOP = 22;
/** A prop held in the hand is taken by a finger this near its outline (CSS px). */
const HAND_SLOP = 36;
/** Twists and turns (abstract sweeps, not a thing following the finger) come a little faster from a small screen. */
const SWEEP_GAIN = 1.3;

type Role =
  | { kind: 'stick' }
  | { kind: 'look' }
  | { kind: 'tap'; on: 'world' | 'envelope' }
  | { kind: 'act' }
  | { kind: 'pull' }
  | { kind: 'skip' };

/**
 * Turns touches into the game's own commands (TouchHandler of the UnifiedInputController). Each finger is given its
 * part as it lands, and keeps it until it lifts:
 *   - in the stick's corner (lower left) it walks (VirtualJoystick) — the thumb's corner is always the stick's (a prop
 *     held in the hand is taken there only by a finger right on it, off the stick's base);
 *   - on the current step's target (a little around it too) it works it through the InteractionSystem, as a mouse
 *     press, drag and release would: a step done by a click waits for the finger to lift without wandering (a tap), a
 *     drag, a twist or a hold begins at once; a prop held in the hand is taken by a finger on it;
 *   - anywhere else it looks about (swipes into the unified input; on the train, the carriage's own view);
 *   - the opening's flight and the boarding at the end are skipped by a tap, as by a click.
 * So the left thumb walks while the right hand looks or works. A second finger never takes a second thing.
 */
export class TouchInteractionAdapter implements TouchHandler {
  private readonly host: TouchHost;
  private readonly roles = new Map<number, Role>();
  private readonly points = new Map<number, TouchPoint>();
  private looker: number | null = null;
  /** Rect of the surface (CSS px) the touches are read against. */
  size = { width: 1, height: 1 };

  constructor(host: TouchHost) {
    this.host = host;
  }

  /** A finger is working something (a drag, a twist, the photograph): the phone's motion holds the view still. */
  get acting(): boolean {
    for (const role of this.roles.values()) if (role.kind === 'act' || role.kind === 'pull') return true;
    return false;
  }

  /** Where the finger working (or about to tap) something is, in NDC (null: none). */
  get aim(): { x: number; y: number } | null {
    for (const [id, role] of this.roles) {
      if (role.kind !== 'act' && role.kind !== 'tap') continue;
      const p = this.points.get(id);
      if (p) return this.ndc(p.x, p.y);
    }
    return null;
  }

  private get busy(): boolean {
    for (const role of this.roles.values()) if (role.kind === 'act' || role.kind === 'pull' || role.kind === 'tap') return true;
    return false;
  }

  private ndc(x: number, y: number): { x: number; y: number } {
    return { x: (x / this.size.width) * 2 - 1, y: -((y / this.size.height) * 2 - 1) };
  }

  /** The finger as the mouse's pointer record (the interaction steps read the same fields). */
  private info(p: TouchPoint, gain = 1): PointerInfo {
    const n = this.ndc(p.x, p.y);
    return { x: p.x, y: p.y, ndcX: n.x, ndcY: n.y, dx: p.dx * gain, dy: p.dy * gain, button: 0, locked: false, event: p.event };
  }

  private set(p: TouchPoint, role: Role): true {
    this.roles.set(p.id, role);
    this.points.set(p.id, p);
    if (role.kind === 'look') this.looker ??= p.id;
    return true;
  }

  down(p: TouchPoint): boolean {
    const host = this.host;
    host.touched();
    const phase = host.phase();
    if (phase === 'opening' || phase === 'ending') {
      host.tapScreen();
      return this.set(p, { kind: 'skip' });
    }
    const n = this.ndc(p.x, p.y);
    if (phase === 'prelude') {
      const pre = host.prelude();
      if (!pre) return false;
      const hit = this.busy ? null : pre.touchHit(n.x, n.y);
      if (hit === 'photo' && pre.touchPress(n.x, n.y)) {
        host.pressed();
        return this.set(p, { kind: 'pull' });
      }
      if (hit === 'envelope') return this.set(p, { kind: 'tap', on: 'envelope' });
      return this.set(p, this.looker === null ? { kind: 'look' } : { kind: 'skip' });
    }
    if (phase !== 'playing') return false;
    const stick = host.controls.joystick;
    const inStick = host.walking() && !stick.active && stick.inZone(p.x, p.y);
    const it = host.interaction();
    const hand = it?.rig?.anchor === 'hand';
    if (it && !this.busy && (!inStick || hand)) {
      let target = null;
      if (hand) {
        const r = host.handRect();
        // (in the stick's corner a prop in the hand is taken only by a finger on it, never on the stick's own base)
        const pad = inStick ? 0 : HAND_SLOP;
        const onBase = inStick && Math.hypot(p.x - stick.layout.restX, p.y - stick.layout.restY) < stick.layout.radius * 1.25;
        if (r && !onBase && p.x >= r.x0 - pad && p.x <= r.x1 + pad && p.y >= r.y0 - pad && p.y <= r.y1 + pad) target = it.touchPick(n.x, n.y, 0, 0);
      } else {
        target = it.touchPick(n.x, n.y, (SLOP * 2) / this.size.width, (SLOP * 2) / this.size.height);
      }
      if (target) {
        if (it.isTargetHovered && !it.tapStep) {
          if (it.pointerDown(this.info(p))) {
            host.pressed();
            buzz();
            return this.set(p, { kind: 'act' });
          }
        } else {
          // A click (or a press on a prop that is not the one): done when the finger lifts without wandering off.
          return this.set(p, { kind: 'tap', on: 'world' });
        }
      } else if (!hand && it.pointsBeyondReach(n.x, n.y, (SLOP * 2) / this.size.width, (SLOP * 2) / this.size.height)) {
        // (on the thing, but too far from it to take it: the game says to come closer; the finger looks about)
        host.tooFar();
      }
    }
    if (inStick && stick.start(p.id, p.x, p.y)) return this.set(p, { kind: 'stick' });
    return this.set(p, this.looker === null ? { kind: 'look' } : { kind: 'skip' });
  }

  move(p: TouchPoint): void {
    const role = this.roles.get(p.id);
    if (!role) return;
    switch (role.kind) {
      case 'stick':
        this.host.controls.joystick.move(p.id, p.x, p.y);
        return;
      case 'look':
        this.look(p.dx, p.dy);
        return;
      case 'tap':
        if (Math.hypot(p.x - p.x0, p.y - p.y0) > TAP_MOVE) {
          // it was a swipe after all: it looks about from where it landed
          if (this.looker === null) {
            this.roles.set(p.id, { kind: 'look' });
            this.looker = p.id;
            this.look(p.x - p.x0, p.y - p.y0);
          } else {
            this.roles.set(p.id, { kind: 'skip' });
          }
        }
        return;
      case 'pull':
        this.host.prelude()?.touchDrag(p.dx, p.dy);
        return;
      case 'act': {
        const it = this.host.interaction();
        if (!it) return;
        const type = it.rig?.currentStep?.cfg.type;
        const gain = type === 'rotate' || type === 'align' ? SWEEP_GAIN : 1;
        // (a press-and-hold leaves the finger free to look about, as it leaves the mouse)
        if (it.grabbing && it.capturesPointer) it.pointerMove(this.info(p, gain));
        else if (it.grabbing) this.look(p.dx, p.dy);
        return;
      }
      default:
        return;
    }
  }

  up(p: TouchPoint, cancelled: boolean): void {
    const role = this.roles.get(p.id);
    this.roles.delete(p.id);
    this.points.delete(p.id);
    if (this.looker === p.id) this.looker = null;
    if (!role) return;
    const host = this.host;
    switch (role.kind) {
      case 'stick':
        host.controls.joystick.end(p.id);
        return;
      case 'tap': {
        if (cancelled || Math.hypot(p.x - p.x0, p.y - p.y0) > TAP_MOVE) return;
        const n = this.ndc(p.x0, p.y0);
        if (role.on === 'envelope') {
          const pre = host.prelude();
          if (pre?.touchPress(n.x, n.y)) {
            host.pressed();
            buzz();
          }
          return;
        }
        const it = host.interaction();
        if (!it || host.phase() !== 'playing') return;
        it.touchPick(n.x, n.y, (SLOP * 2) / this.size.width, (SLOP * 2) / this.size.height);
        if (it.pointerDown(this.info(p))) {
          host.pressed();
          if (it.isTargetHovered) buzz();
        }
        it.pointerUp();
        return;
      }
      case 'act':
        host.interaction()?.pointerUp();
        return;
      case 'pull':
        host.prelude()?.pointerUp();
        return;
      default:
        return;
    }
  }

  private look(dx: number, dy: number): void {
    if (this.host.phase() === 'prelude') this.host.lookPrelude(dx, dy);
    else this.host.controls.addLook(dx, dy);
  }
}

/** A light tick under the finger where the device can (taking something, a tap that took). */
function buzz(): void {
  try {
    navigator.vibrate?.(8);
  } catch {
    /* not offered */
  }
}
