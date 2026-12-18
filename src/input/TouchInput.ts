import { fingerPointer } from './platform';

/** One finger on the game surface (CSS pixels from the surface's corner). */
export interface TouchPoint {
  readonly id: number;
  x: number;
  y: number;
  /** Where it landed, and when (ms). */
  readonly x0: number;
  readonly y0: number;
  readonly t0: number;
  /** Motion since the last event (px). */
  dx: number;
  dy: number;
  /** Length of the path so far (px). */
  travel: number;
  /** The browser event behind the last change. */
  event: PointerEvent;
}

/** What the fingers do, decided per finger as it lands (TouchInteractionAdapter). */
export interface TouchHandler {
  /** A finger lands. False: it is not the game's (nothing more is reported for it). */
  down(p: TouchPoint): boolean;
  move(p: TouchPoint): void;
  /** Lifted, or `cancelled` (the browser or the system took the touch over). */
  up(p: TouchPoint, cancelled: boolean): void;
}

/** A touch landing this close to the edge of the screen belongs to the system's edge gestures (back, home). */
const EDGE = 6;

/**
 * Raw touch input of the game surface: every finger tracked by its pointer id from where it lands to where it
 * lifts, its motion per event clamped against jumps (a stale position, a reused id), touches at the very edge of the
 * screen left to the system. Mouse and pen pointers stay with the keyboard-and-mouse input (InputManager), except
 * the mouse of the phone preview on a desktop, which plays as a finger (platform.ts).
 */
export class TouchInput {
  private readonly element: HTMLElement;
  private readonly handler: TouchHandler;
  private readonly points = new Map<number, TouchPoint>();
  private readonly disposers: Array<() => void> = [];
  enabled = true;

  constructor(element: HTMLElement, handler: TouchHandler) {
    this.element = element;
    this.handler = handler;
    const listen = <K extends keyof WindowEventMap>(target: Window | HTMLElement, type: K, fn: (e: WindowEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      target.addEventListener(type, fn as EventListener, opts);
      this.disposers.push(() => target.removeEventListener(type, fn as EventListener, opts));
    };
    listen(element, 'pointerdown', (e) => this.down(e), { passive: false });
    listen(window, 'pointermove', (e) => this.move(e));
    listen(window, 'pointerup', (e) => this.up(e, false));
    listen(window, 'pointercancel', (e) => this.up(e, true));
    // (a long press must not open the context menu or select text over the game)
    listen(element, 'contextmenu', (e) => { if (this.points.size) e.preventDefault(); });
    // (nor a pinch zoom the page: Safari's own gesture events)
    listen(window, 'gesturestart' as keyof WindowEventMap, (e) => e.preventDefault(), { passive: false });
  }

  /** Fingers on the surface now. */
  get count(): number {
    return this.points.size;
  }

  private local(e: PointerEvent): { x: number; y: number; w: number; h: number } {
    const r = this.element.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height };
  }

  private down(e: PointerEvent): void {
    // (in the phone preview on a desktop the mouse's left button is the finger)
    if (!fingerPointer(e) || (e.pointerType === 'mouse' && e.button !== 0) || !this.enabled) return;
    // (no compatibility mouse events, no focus change, no selection)
    e.preventDefault();
    const { x, y, w, h } = this.local(e);
    if (x < EDGE || y < EDGE || x > w - EDGE || y > h - EDGE) return;
    const p: TouchPoint = { id: e.pointerId, x, y, x0: x, y0: y, t0: performance.now(), dx: 0, dy: 0, travel: 0, event: e };
    if (this.handler.down(p)) this.points.set(e.pointerId, p);
  }

  private move(e: PointerEvent): void {
    const p = this.points.get(e.pointerId);
    if (!p || !fingerPointer(e)) return;
    const { x, y, w, h } = this.local(e);
    const limit = Math.max(60, Math.min(w, h) * 0.4);
    p.dx = Math.max(-limit, Math.min(limit, x - p.x));
    p.dy = Math.max(-limit, Math.min(limit, y - p.y));
    p.x = x;
    p.y = y;
    p.travel += Math.hypot(p.dx, p.dy);
    p.event = e;
    if (p.dx !== 0 || p.dy !== 0) this.handler.move(p);
  }

  private up(e: PointerEvent, cancelled: boolean): void {
    const p = this.points.get(e.pointerId);
    if (!p) return;
    this.points.delete(e.pointerId);
    const { x, y } = this.local(e);
    p.dx = 0;
    p.dy = 0;
    if (!cancelled) {
      p.x = x;
      p.y = y;
    }
    p.event = e;
    this.handler.up(p, cancelled);
  }

  /** Every finger let go at once (a menu opened, the game lost the focus). */
  cancelAll(): void {
    for (const p of [...this.points.values()]) {
      this.points.delete(p.id);
      this.handler.up(p, true);
    }
  }

  dispose(): void {
    this.cancelAll();
    for (const d of this.disposers.splice(0)) d();
  }
}
