import { fingerPointer } from '../input/platform';

export interface PointerInfo {
  /** Position relative to the canvas, CSS pixels. */
  x: number;
  y: number;
  ndcX: number;
  ndcY: number;
  dx: number;
  dy: number;
  button: number;
  locked: boolean;
  event: PointerEvent;
}

type PointerHandler = (info: PointerInfo) => void;
type KeyHandler = (code: string, event: KeyboardEvent) => void;
/** Wheel motion in notches (one click of a mouse wheel ≈ 1; trackpads give fractions). */
type WheelHandler = (notches: number, event: WheelEvent) => void;

const PREVENT_DEFAULT_KEYS = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab']);

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/**
 * Keyboard, mouse and pointer-lock state shared by the player, interaction system and editor: the keyboard-and-mouse
 * input. Touches are not the mouse: they go to the touch input (src/input), and everything meets in the
 * UnifiedInputController.
 */
export class InputManager {
  readonly element: HTMLElement;
  pointerLocked = false;
  readonly mouse = { x: 0, y: 0, ndcX: 0, ndcY: 0, inside: false };
  private readonly keys = new Set<string>();
  private readonly pressed = new Set<string>();
  private readonly virtualUntil = new Map<string, number>();
  private readonly downHandlers = new Set<PointerHandler>();
  private readonly moveHandlers = new Set<PointerHandler>();
  private readonly upHandlers = new Set<PointerHandler>();
  private readonly keyHandlers = new Set<KeyHandler>();
  private readonly wheelHandlers = new Set<WheelHandler>();
  private readonly lockHandlers = new Set<(locked: boolean) => void>();
  private readonly disposers: Array<() => void> = [];
  private lastLockAttempt = 0;

  constructor(element: HTMLElement) {
    this.element = element;
    const listen = <K extends keyof WindowEventMap>(target: Window | Document | HTMLElement, type: K, fn: (e: WindowEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      target.addEventListener(type, fn as EventListener, opts);
      this.disposers.push(() => target.removeEventListener(type, fn as EventListener, opts));
    };

    listen(window, 'keydown', (e) => {
      if (isTypingTarget(e.target)) return;
      if (PREVENT_DEFAULT_KEYS.has(e.code)) e.preventDefault();
      if (!e.repeat) this.pressed.add(e.code);
      this.keys.add(e.code);
      for (const handler of [...this.keyHandlers]) handler(e.code, e);
    });
    listen(window, 'keyup', (e) => {
      this.keys.delete(e.code);
    });
    listen(window, 'blur', () => this.keys.clear());

    listen(element, 'pointerdown', (e) => {
      if (fingerPointer(e)) return;
      this.updateMouse(e);
      const info = this.info(e);
      for (const handler of [...this.downHandlers]) handler(info);
    });
    listen(window, 'pointermove', (e) => {
      if (fingerPointer(e)) return;
      this.updateMouse(e);
      const info = this.info(e);
      for (const handler of [...this.moveHandlers]) handler(info);
    });
    listen(window, 'pointerup', (e) => {
      if (fingerPointer(e)) return;
      this.updateMouse(e);
      const info = this.info(e);
      for (const handler of [...this.upHandlers]) handler(info);
    });
    listen(element, 'contextmenu', (e) => e.preventDefault());
    listen(element, 'wheel', (e) => {
      e.preventDefault();
      const raw = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      const notches = e.deltaMode === 1 ? raw / 3 : e.deltaMode === 2 ? raw : raw / 100;
      if (notches === 0) return;
      for (const handler of [...this.wheelHandlers]) handler(Math.max(-3, Math.min(3, notches)), e);
    }, { passive: false });
    const onLockChange = () => {
      const locked = document.pointerLockElement === this.element;
      if (locked === this.pointerLocked) return;
      this.pointerLocked = locked;
      for (const handler of [...this.lockHandlers]) handler(locked);
    };
    const onLockError = () => {
      this.pointerLocked = false;
    };
    document.addEventListener('pointerlockchange', onLockChange);
    document.addEventListener('pointerlockerror', onLockError);
    this.disposers.push(() => {
      document.removeEventListener('pointerlockchange', onLockChange);
      document.removeEventListener('pointerlockerror', onLockError);
    });
  }

  private updateMouse(e: PointerEvent): void {
    const rect = this.element.getBoundingClientRect();
    this.mouse.x = e.clientX - rect.left;
    this.mouse.y = e.clientY - rect.top;
    this.mouse.inside = this.mouse.x >= 0 && this.mouse.y >= 0 && this.mouse.x <= rect.width && this.mouse.y <= rect.height;
    this.mouse.ndcX = rect.width > 0 ? (this.mouse.x / rect.width) * 2 - 1 : 0;
    this.mouse.ndcY = rect.height > 0 ? -((this.mouse.y / rect.height) * 2 - 1) : 0;
  }

  private info(e: PointerEvent): PointerInfo {
    return {
      x: this.mouse.x,
      y: this.mouse.y,
      ndcX: this.pointerLocked ? 0 : this.mouse.ndcX,
      ndcY: this.pointerLocked ? 0 : this.mouse.ndcY,
      dx: e.movementX || 0,
      dy: e.movementY || 0,
      button: e.button,
      locked: this.pointerLocked,
      event: e,
    };
  }

  isDown(code: string): boolean {
    if (this.keys.has(code)) return true;
    const until = this.virtualUntil.get(code);
    return until !== undefined && performance.now() < until;
  }

  /** Edge-triggered key press, consumed once per frame. */
  wasPressed(code: string): boolean {
    return this.pressed.has(code);
  }

  /** Hold a key virtually (used by gameplay probes that call production handlers). */
  pressVirtual(code: string, ms: number): void {
    this.virtualUntil.set(code, performance.now() + ms);
    this.pressed.add(code);
  }

  async requestPointerLock(): Promise<boolean> {
    if (this.pointerLocked) return true;
    const now = performance.now();
    if (now - this.lastLockAttempt < 250) return false;
    this.lastLockAttempt = now;
    const el = this.element as HTMLElement & { requestPointerLock?: () => Promise<void> | void };
    if (typeof el.requestPointerLock !== 'function') return false;
    try {
      await el.requestPointerLock();
      return document.pointerLockElement === this.element;
    } catch {
      return false;
    }
  }

  exitPointerLock(): void {
    if (document.pointerLockElement === this.element) {
      try { document.exitPointerLock(); } catch { /* ignore */ }
    }
  }

  onPointerDown(handler: PointerHandler): () => void { this.downHandlers.add(handler); return () => this.downHandlers.delete(handler); }
  onPointerMove(handler: PointerHandler): () => void { this.moveHandlers.add(handler); return () => this.moveHandlers.delete(handler); }
  onPointerUp(handler: PointerHandler): () => void { this.upHandlers.add(handler); return () => this.upHandlers.delete(handler); }
  onKey(handler: KeyHandler): () => void { this.keyHandlers.add(handler); return () => this.keyHandlers.delete(handler); }
  onWheel(handler: WheelHandler): () => void { this.wheelHandlers.add(handler); return () => this.wheelHandlers.delete(handler); }
  onLockChange(handler: (locked: boolean) => void): () => void { this.lockHandlers.add(handler); return () => this.lockHandlers.delete(handler); }

  endFrame(): void {
    this.pressed.clear();
  }

  clearKeys(): void {
    this.keys.clear();
    this.virtualUntil.clear();
  }

  dispose(): void {
    for (const dispose of this.disposers.splice(0)) dispose();
    this.downHandlers.clear();
    this.moveHandlers.clear();
    this.upHandlers.clear();
    this.keyHandlers.clear();
    this.wheelHandlers.clear();
    this.lockHandlers.clear();
  }
}
