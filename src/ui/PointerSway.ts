/**
 * The pointer as a gentle lean (V15.9): where the mouse is in the window (or a finger moving on the screen), -1..1
 * across and down from the middle, followed a little behind; back to the middle when nothing holds it there (a finger
 * lifted, the mouse gone from the window). Read by the end: the view from the carriage turns a little toward it, the
 * charts on the white drift at their depths, the thread bends toward it, motes of dust give way to it.
 */
const FOLLOW = 3.2;

class PointerSway {
  /** Where the pointer is in the window (CSS px; null: none). */
  client: { x: number; y: number } | null = null;
  private readonly target = { x: 0, y: 0, here: 0 };
  /** The lean now, and how present the pointer is (0 gone .. 1 there). */
  private readonly now = { x: 0, y: 0, here: 0 };
  private last = 0;
  private attached = false;

  private attach(): void {
    if (this.attached || typeof window === 'undefined') return;
    this.attached = true;
    const set = (e: PointerEvent): void => {
      this.client = { x: e.clientX, y: e.clientY };
      this.target.x = Math.max(-1, Math.min(1, (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1));
      this.target.y = Math.max(-1, Math.min(1, (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1));
      this.target.here = 1;
    };
    const rest = (): void => {
      this.client = null;
      this.target.x = 0;
      this.target.y = 0;
      this.target.here = 0;
    };
    const opts = { capture: true, passive: true } as const;
    window.addEventListener('pointermove', set, opts);
    window.addEventListener('pointerdown', set, opts);
    // (a finger lifted lets go; a mouse stays where it is)
    window.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') rest(); }, opts);
    window.addEventListener('pointercancel', rest, opts);
    window.addEventListener('blur', rest);
    document.documentElement.addEventListener('mouseleave', rest);
  }

  /** The lean now, eased toward the pointer on the clock (several readers in one frame see the same). */
  read(): { readonly x: number; readonly y: number; readonly here: number } {
    this.attach();
    const t = performance.now();
    // (a slow frame catches up in steps of a quarter second: the lean keeps up even at a few frames a second)
    const dt = this.last ? Math.min(0.25, (t - this.last) / 1000) : 0;
    this.last = t;
    const k = 1 - Math.exp(-dt * FOLLOW);
    this.now.x += (this.target.x - this.now.x) * k;
    this.now.y += (this.target.y - this.now.y) * k;
    this.now.here += (this.target.here - this.now.here) * k;
    return this.now;
  }
}

export const pointerSway = new PointerSway();
