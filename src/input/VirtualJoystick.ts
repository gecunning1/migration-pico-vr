/** The stick's frame: where it rests and how far the thumb takes it (CSS pixels from the game surface's corner). */
export interface StickLayout {
  /** Centre of the base at rest. */
  restX: number;
  restY: number;
  /** Radius of the base: the knob's full travel. */
  radius: number;
  /** The zone where a thumb takes the stick. */
  zone: { x0: number; y0: number; x1: number; y1: number };
}

/** Share of the travel ignored around the centre. */
const DEAD = 0.14;
/** The knob within this angle of straight ahead walks straight ahead (degrees). */
const SNAP = 13;
/** Pushed past the ring by this share of the radius (and mostly forward): the player hurries. */
const RUN = 1.22;
/** A thumb further than this (radii) from the base drags the base along. */
const FOLLOW = 1.55;

function el(className: string, parent: HTMLElement): HTMLDivElement {
  const d = document.createElement('div');
  d.className = className;
  parent.appendChild(d);
  return d;
}

/**
 * The movement stick at the lower left of a touch screen. It floats: the base centres where the thumb lands in the
 * stick's zone (the thumb need not find a fixed centre), the knob follows the thumb within the base, and a thumb that
 * strays far drags the base along. One finger owns it at a time. Released, the knob springs back and the base returns
 * to its place.
 *
 * Output: `x` (to the right) and `y` (ahead), -1..1: past a dead zone, the magnitude eased so a small push is a slow
 * step; within a few degrees of straight ahead it walks straight ahead. The game reads it through the unified input
 * (UnifiedInputController), never moving the player itself.
 */
export class VirtualJoystick {
  readonly root: HTMLDivElement;
  private readonly base: HTMLDivElement;
  private readonly knob: HTMLDivElement;
  x = 0;
  y = 0;
  /** Pushed past the ring, ahead: the player hurries. */
  run = false;
  pointerId: number | null = null;
  layout: StickLayout = { restX: 90, restY: 300, radius: 56, zone: { x0: 0, y0: 0, x1: 0, y1: 0 } };
  private cx = 0;
  private cy = 0;
  private kx = 0;
  private ky = 0;

  constructor(parent: HTMLElement) {
    this.root = el('touch-stick', parent);
    this.base = el('touch-stick-base', this.root);
    this.base.dataset.combosUiRegion = 'controls';
    this.base.dataset.combosUiId = 'move-stick';
    el('touch-stick-ring', this.base);
    this.knob = el('touch-stick-knob', this.base);
    this.root.setAttribute('aria-hidden', 'true');
  }

  get active(): boolean {
    return this.pointerId !== null;
  }

  /**
   * Place the stick in the viewport (`width` × `height`, CSS px; `left` / `bottom`: the safe-area insets). The zone
   * is the lower left: wide enough for a thumb to land anywhere near the stick, clear of the middle of the screen.
   */
  place(width: number, height: number, left: number, bottom: number): void {
    const short = Math.min(width, height);
    const radius = Math.round(Math.max(44, Math.min(68, short * 0.15)));
    const margin = Math.max(18, short * 0.05);
    const restX = left + margin + radius;
    const restY = height - bottom - margin - radius;
    const portrait = height > width;
    this.layout = {
      restX,
      restY,
      radius,
      zone: {
        x0: 0,
        y0: portrait ? height * 0.6 : height * 0.4,
        x1: Math.max(restX + radius * 2.2, width * (portrait ? 0.5 : 0.36)),
        y1: height,
      },
    };
    this.root.style.setProperty('--stick-r', `${radius}px`);
    if (!this.active) this.moveBase(restX, restY);
  }

  inZone(x: number, y: number): boolean {
    const z = this.layout.zone;
    return x >= z.x0 && x <= z.x1 && y >= z.y0 && y <= z.y1;
  }

  /** A thumb lands at (x, y): the stick is its own (unless another thumb has it). */
  start(id: number, x: number, y: number): boolean {
    if (this.active) return false;
    this.pointerId = id;
    const r = this.layout.radius;
    const z = this.layout.zone;
    // (the base stays whole on screen, however near the edge the thumb lands)
    this.moveBase(Math.max(z.x0 + r + 6, x), Math.min(z.y1 - r - 6, y));
    this.root.classList.add('held');
    this.drag(x, y);
    return true;
  }

  move(id: number, x: number, y: number): void {
    if (id !== this.pointerId) return;
    this.drag(x, y);
  }

  end(id: number): void {
    if (id !== this.pointerId) return;
    this.release();
  }

  /** Let go at once (a menu opened, the player lost control). */
  release(): void {
    this.pointerId = null;
    this.x = 0;
    this.y = 0;
    this.run = false;
    this.kx = 0;
    this.ky = 0;
    this.root.classList.remove('held', 'run');
    this.knob.style.transform = '';
    this.moveBase(this.layout.restX, this.layout.restY);
  }

  private moveBase(x: number, y: number): void {
    this.cx = x;
    this.cy = y;
    this.base.style.transform = `translate(${(x - this.layout.radius).toFixed(1)}px, ${(y - this.layout.radius).toFixed(1)}px)`;
  }

  private drag(x: number, y: number): void {
    const r = this.layout.radius;
    let dx = x - this.cx;
    let dy = y - this.cy;
    let dist = Math.hypot(dx, dy);
    if (dist > r * FOLLOW) {
      // the base comes after a thumb that has wandered off
      const pull = (dist - r * FOLLOW) / dist;
      this.moveBase(this.cx + dx * pull, this.cy + dy * pull);
      dx = x - this.cx;
      dy = y - this.cy;
      dist = Math.hypot(dx, dy);
    }
    const k = dist > r ? r / dist : 1;
    this.kx = dx * k;
    this.ky = dy * k;
    this.knob.style.transform = `translate(${this.kx.toFixed(1)}px, ${this.ky.toFixed(1)}px)`;
    const m = Math.min(1, dist / r);
    if (m < DEAD) {
      this.x = 0;
      this.y = 0;
      this.run = false;
    } else {
      const eased = Math.pow((m - DEAD) / (1 - DEAD), 1.25);
      let ax = dx / dist;
      let ay = -dy / dist;
      // within a few degrees of straight ahead: straight ahead
      if (ay > 0 && Math.abs(Math.atan2(ax, ay)) < (SNAP * Math.PI) / 180) {
        ax = 0;
        ay = 1;
      }
      this.x = ax * eased;
      this.y = ay * eased;
      this.run = dist > r * RUN && ay > 0.8;
    }
    this.root.classList.toggle('run', this.run);
  }
}
