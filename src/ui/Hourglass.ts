import { uiTheme, type Corner } from './UiTheme';
import './hourglass.css';

const SVG = 'http://www.w3.org/2000/svg';

/*
 * Geometry of public/ui/hourglass.webp, in the units of the crop it was cut to (478 x 852; tools/ui/journal_assets.py):
 * the glass's neck and its outer half-widths every 6 units away from the neck, the same above and below (measured on
 * the image). The sand is drawn over the painted glass inside these walls.
 */
const VIEW_W = 478;
const VIEW_H = 852;
const NECK_X = 238;
const NECK_Y = 432;
const STEP = 6;
const OUTER = [59, 61, 64, 70, 80, 91, 103, 116, 128, 140, 151, 163, 173, 183, 193, 202, 210, 219, 227, 234, 241, 247, 253, 258, 263, 267, 271, 273, 275, 277, 279, 280, 280, 280, 278, 276, 274, 271, 266, 262, 255, 247].map((w) => w / 2);
/** The glass's wall and outline (inside them the sand). */
const WALL = 8;
/** The sand rests this far from the neck in the lower bulb. */
const FLOOR = 234;
/** Share of a bulb the sand fills. */
const SAND = 0.56;

/** Half the inside width of the glass `d` units from the neck. */
function hw(d: number): number {
  const i = Math.min(OUTER.length - 1.0001, Math.max(0, d / STEP));
  const i0 = Math.floor(i);
  const f = i - i0;
  return Math.max(3, OUTER[i0]! * (1 - f) + OUTER[i0 + 1]! * f - WALL);
}

/** AREA[d]: how much the glass holds from the neck out to `d` (unit steps). */
const AREA: number[] = [0];
for (let d = 0; d < FLOOR; d++) AREA.push(AREA[d]! + 2 * hw(d + 0.5));
const FULL = AREA[FLOOR]! * SAND;

/** Distance from the neck where sand piled from the neck outward reaches holding `amount`. */
function fromNeck(amount: number): number {
  if (amount <= 0) return 0;
  let d = 0;
  while (d < FLOOR && AREA[d + 1]! < amount) d++;
  const a0 = AREA[d]!;
  const a1 = AREA[Math.min(FLOOR, d + 1)]!;
  return Math.min(FLOOR, d + (a1 > a0 ? (amount - a0) / (a1 - a0) : 0));
}

/** Distance from the neck of the level of sand lying on the floor (FLOOR) holding `amount`. */
function fromFloor(amount: number): number {
  if (amount <= 0) return FLOOR;
  const goal = AREA[FLOOR]! - amount;
  return fromNeck(Math.max(0, goal));
}

const P = (x: number, y: number) => `${x.toFixed(1)},${y.toFixed(1)}`;

/**
 * Sand in the upper bulb between `dLow` (toward the neck) and `dHigh` (its free surface), the surface dipping `dip` in
 * the middle where it drains, its underside bulging `belly` toward the neck while it slumps after a turn.
 */
function upperSand(dLow: number, dHigh: number, dip: number, belly: number): string {
  if (dHigh - dLow < 0.5) return '';
  let path = `M${P(NECK_X - hw(dLow), NECK_Y - dLow)}`;
  for (let d = dLow + 3; d < dHigh; d += 3) path += ` L${P(NECK_X - hw(d), NECK_Y - d)}`;
  const yS = NECK_Y - dHigh;
  path += ` L${P(NECK_X - hw(dHigh), yS)} Q${P(NECK_X, yS + 2 * dip)} ${P(NECK_X + hw(dHigh), yS)}`;
  for (let d = dHigh - 3; d > dLow; d -= 3) path += ` L${P(NECK_X + hw(d), NECK_Y - d)}`;
  const yL = NECK_Y - dLow;
  path += ` L${P(NECK_X + hw(dLow), yL)} Q${P(NECK_X, yL + 2 * belly)} ${P(NECK_X - hw(dLow), yL)} Z`;
  return path;
}

/** Sand in the lower bulb from the floor up to its level `dSurf`, heaped `mound` in the middle where it falls. */
function lowerSand(dSurf: number, mound: number): string {
  if (FLOOR - dSurf < 0.3 && mound < 0.5) return '';
  let path = `M${P(NECK_X - hw(FLOOR), NECK_Y + FLOOR)}`;
  for (let d = FLOOR - 3; d > dSurf; d -= 3) path += ` L${P(NECK_X - hw(d), NECK_Y + d)}`;
  const yS = NECK_Y + dSurf;
  path += ` L${P(NECK_X - hw(dSurf), yS)} Q${P(NECK_X, yS - 2 * mound)} ${P(NECK_X + hw(dSurf), yS)}`;
  for (let d = dSurf + 3; d < FLOOR; d += 3) path += ` L${P(NECK_X + hw(d), NECK_Y + d)}`;
  path += ` L${P(NECK_X + hw(FLOOR), NECK_Y + FLOOR)} Q${P(NECK_X, NECK_Y + FLOOR + 12)} ${P(NECK_X - hw(FLOOR), NECK_Y + FLOOR)} Z`;
  return path;
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, parent: Element, attrs: Record<string, string> = {}): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  parent.appendChild(node);
  return node;
}

const smooth = (t: number) => t * t * (3 - 2 * t);
let ids = 0;

/** What the HUD tells the hourglass each frame. */
export interface HourglassState {
  /** The memory it measures (null: none here). */
  node: string | null;
  /** 0..1 of the memory done: the share of the sand run through. */
  progress: number;
  /** What it writes beside itself: the counter ("院子 20%") and the bare label ("院子"); null: nothing. */
  text: string | null;
  label: string | null;
  show: boolean;
}

/**
 * The hourglass in the HUD's corner (V14), in place of the counter's bar: its sand runs from the upper bulb into the
 * lower one as the memory the player is in is done, falling in a thin stream while it moves; when a memory is over it
 * turns over (`flip`), round its neck, and the full bulb is on top again for the next one. The glass is the
 * generated drawing (public/ui/hourglass.webp); the sand is drawn over it inside its walls (SVG). Its look —
 * corner, size, colours of the sand, how long it turns — is the console's 界面 tab (UiTheme).
 *
 * The sand is drawn upright on the screen: while the glass turns, the sand turns with it; turned, the glass keeps its
 * turn (its painted caps show it was turned) and the sand's layer is turned back by as much.
 */
export class Hourglass {
  readonly root: HTMLElement;
  /** The console: hold the sand at this share (null: the memory's). */
  preview: number | null = null;
  /** The console: shown whatever the game says. */
  pinned = false;
  private readonly lift: HTMLElement;
  private readonly glass: HTMLElement;
  private readonly frame: HTMLImageElement;
  private readonly sandLayer: HTMLElement;
  private readonly upper: SVGPathElement;
  private readonly upperGrain: SVGPathElement;
  private readonly lower: SVGPathElement;
  private readonly lowerGrain: SVGPathElement;
  private readonly stream: SVGPathElement;
  private readonly gradTop: SVGStopElement;
  private readonly gradBottom: SVGStopElement;
  private readonly textEl: HTMLElement;
  private turns = 0;
  private spinning: Animation | null = null;
  private lifting: Animation | null = null;
  private shown = 0;
  private target = 0;
  private flowing = 0;
  /** 1: settled; 0..1: the sand slumping from the cap to the neck after a turn. */
  private settle = 1;
  private streamOffset = 0;
  private wanted = false;
  private lingerLeft = 0;
  private node: string | null = null;
  private text = '';
  private label = '';
  private lastDraw = '';
  private loaded = false;

  constructor(parent: HTMLElement) {
    const id = `hg${++ids}`;
    this.root = document.createElement('div');
    this.root.className = 'hourglass';
    this.root.setAttribute('data-combos-ui-region', 'hud');
    this.root.setAttribute('data-combos-ui-id', 'memory-counter');
    this.textEl = document.createElement('div');
    this.textEl.className = 'hg-text';
    this.lift = document.createElement('div');
    this.lift.className = 'hg-lift';
    this.glass = document.createElement('div');
    this.glass.className = 'hg-glass';
    this.frame = document.createElement('img');
    this.frame.className = 'hg-frame';
    this.frame.alt = '';
    this.frame.decoding = 'async';
    this.frame.setAttribute('data-combos-asset-role', 'hud-hourglass');
    this.sandLayer = document.createElement('div');
    this.sandLayer.className = 'hg-sand';
    const sv = svg('svg', this.sandLayer, { viewBox: `0 0 ${VIEW_W} ${VIEW_H}`, 'aria-hidden': 'true' });
    const defs = svg('defs', sv);
    const grad = svg('linearGradient', defs, { id: `${id}-sand`, gradientUnits: 'userSpaceOnUse', x1: '0', y1: String(NECK_Y - FLOOR), x2: '0', y2: String(NECK_Y + FLOOR) });
    this.gradTop = svg('stop', grad, { offset: '0' });
    this.gradBottom = svg('stop', grad, { offset: '1' });
    // grains: a few darker and lighter specks over the colour
    const pattern = svg('pattern', defs, { id: `${id}-grain`, width: '36', height: '36', patternUnits: 'userSpaceOnUse' });
    const specks: Array<[number, number, number, string]> = [[4, 6, 2.2, '#7a4a26'], [17, 3, 1.8, '#fff3d6'], [28, 11, 2.4, '#7a4a26'], [9, 19, 1.6, '#fff3d6'], [22, 24, 2.1, '#7a4a26'], [33, 30, 1.7, '#fff3d6'], [3, 31, 2, '#7a4a26'], [14, 13, 1.4, '#7a4a26']];
    for (const [cx, cy, r, fill] of specks) svg('circle', pattern, { cx: String(cx), cy: String(cy), r: String(r), fill, opacity: '0.45' });
    const blur = svg('filter', defs, { id: `${id}-soft`, x: '-50%', y: '-50%', width: '200%', height: '200%' });
    svg('feGaussianBlur', blur, { stdDeviation: '5' });
    this.upper = svg('path', sv, { fill: `url(#${id}-sand)` });
    this.upperGrain = svg('path', sv, { fill: `url(#${id}-grain)` });
    this.lower = svg('path', sv, { fill: `url(#${id}-sand)` });
    this.lowerGrain = svg('path', sv, { fill: `url(#${id}-grain)` });
    this.stream = svg('path', sv, { class: 'hg-stream', fill: 'none', stroke: `url(#${id}-sand)`, 'stroke-width': '13', 'stroke-linecap': 'round', 'stroke-dasharray': '12 10' });
    // the glass's shine over the sand (the light comes from the left whichever way up it stands)
    svg('ellipse', sv, { cx: String(NECK_X - 66), cy: String(NECK_Y - 142), rx: '13', ry: '48', fill: '#ffffff', opacity: '0.42', filter: `url(#${id}-soft)`, transform: `rotate(10 ${NECK_X - 66} ${NECK_Y - 142})` });
    svg('ellipse', sv, { cx: String(NECK_X - 68), cy: String(NECK_Y + 146), rx: '12', ry: '44', fill: '#ffffff', opacity: '0.36', filter: `url(#${id}-soft)`, transform: `rotate(-10 ${NECK_X - 68} ${NECK_Y + 146})` });
    this.glass.append(this.frame, this.sandLayer);
    this.lift.append(this.glass);
    this.root.append(this.textEl, this.lift);
    parent.appendChild(this.root);
    this.applyLook();
    uiTheme.onChange(() => this.applyLook());
    this.draw(true);
  }

  /** The look from the console: its corner (mirrored right to left), the sand's colours. */
  applyLook(): void {
    const look = uiTheme.look.hourglass;
    let corner: Corner = look.corner;
    if (document.documentElement.dir === 'rtl') corner = corner.endsWith('right') ? (corner.replace('right', 'left') as Corner) : (corner.replace('left', 'right') as Corner);
    this.root.dataset.corner = corner;
    this.gradTop.setAttribute('stop-color', look.sandTop);
    this.gradBottom.setAttribute('stop-color', look.sandBottom);
    this.root.classList.toggle('no-text', !look.label);
    this.writeText();
  }

  set(state: HourglassState): void {
    if (state.node !== this.node) {
      this.node = state.node;
      this.text = '';
      this.label = '';
      if (state.node) this.root.classList.remove('turned');
    }
    // (the last thing written stays while the data plays and the memory closes)
    if (state.text) this.text = state.text;
    if (state.label) this.label = state.label;
    this.target = Math.min(1, Math.max(0, state.progress));
    this.wanted = state.show;
    this.writeText();
  }

  private writeText(): void {
    const look = uiTheme.look.hourglass;
    const text = !look.label ? '' : look.value ? this.text : this.label;
    if (this.textEl.textContent !== text) this.textEl.textContent = text;
  }

  /** Shown now (or still turning over, or lingering after it turned). */
  get visible(): boolean {
    return this.root.classList.contains('show');
  }

  /** It turned over a moment ago and stays a while, wherever the player is. */
  get lingering(): boolean {
    return this.lingerLeft > 0 || this.spinning !== null;
  }

  /** Off at once (the menu, the end, a new journey). */
  hide(): void {
    this.wanted = false;
    this.lingerLeft = 0;
    this.root.classList.remove('show');
  }

  /** Upright again with all the sand on top, nothing written (a new journey, a jump). */
  reset(): void {
    this.spinning?.cancel();
    this.lifting?.cancel();
    this.spinning = null;
    this.lifting = null;
    this.turns = 0;
    this.glass.style.transform = '';
    this.sandLayer.style.transform = '';
    this.shown = 0;
    this.target = 0;
    this.settle = 1;
    this.flowing = 0;
    this.node = null;
    this.text = '';
    this.label = '';
    this.root.classList.remove('turned');
    this.writeText();
    this.hide();
    this.draw(true);
  }

  /** The memory is over: the last grains run through, the hourglass turns over round its neck. */
  flip(): void {
    if (this.spinning) this.spinning.finish();
    const look = uiTheme.look.hourglass;
    this.shown = 1;
    this.target = 1;
    this.settle = 1;
    this.draw(true);
    this.lingerLeft = look.linger;
    this.root.classList.add('turned');
    this.ensureLoaded();
    this.root.classList.add('show');
    const from = this.turns * 180;
    const to = from + 180;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const duration = reduce ? 1 : Math.max(200, look.flipMs);
    // a little back, over, past and settle: a hand turning a small glass
    this.spinning = this.glass.animate([
      { transform: `rotate(${from}deg)`, offset: 0 },
      { transform: `rotate(${from - 10}deg)`, offset: 0.14 },
      { transform: `rotate(${to + 9}deg)`, offset: 0.8 },
      { transform: `rotate(${to}deg)`, offset: 1 },
    ], { duration, easing: 'cubic-bezier(0.42, 0, 0.3, 1)', fill: 'forwards' });
    this.lifting = this.lift.animate([
      { transform: 'translateY(0) scale(1)' },
      { transform: 'translateY(-9%) scale(1.07)', offset: 0.45 },
      { transform: 'translateY(0) scale(1)' },
    ], { duration, easing: 'ease-in-out' });
    const spin = this.spinning;
    spin.onfinish = () => {
      if (this.spinning !== spin) return;
      this.turns++;
      this.glass.style.transform = `rotate(${to}deg)`;
      this.sandLayer.style.transform = `rotate(${-to}deg)`;
      spin.cancel();
      this.spinning = null;
      this.lifting = null;
      // Upside down, the sand that lay on the floor hangs from the cap: it slumps to the neck and starts to run.
      this.shown = 0;
      this.target = 0;
      this.settle = 0;
      this.draw(true);
    };
  }

  update(dt: number): void {
    const goal = this.preview ?? this.target;
    const before = this.shown;
    if (!this.spinning) {
      this.shown += (goal - this.shown) * (1 - Math.exp(-dt * 5));
      if (Math.abs(goal - this.shown) < 0.0015) this.shown = goal;
    }
    const moving = !this.spinning && Math.abs(this.shown - before) > dt * 0.004;
    const want = moving || (this.settle < 1 && this.settle > 0.35) ? 1 : 0;
    this.flowing += (want - this.flowing) * (1 - Math.exp(-dt * (want ? 9 : 2.5)));
    if (this.settle < 1) this.settle = Math.min(1, this.settle + dt / 0.55);
    if (this.lingerLeft > 0 && !this.spinning) this.lingerLeft = Math.max(0, this.lingerLeft - dt);
    const show = uiTheme.look.hourglass.visible && (this.wanted || this.pinned || this.lingering);
    if (show) this.ensureLoaded();
    if (this.root.classList.contains('show') !== show) this.root.classList.toggle('show', show);
    if (this.flowing > 0.01) this.streamOffset = (this.streamOffset - dt * 520) % 2200;
    if (show) this.draw(false);
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    this.frame.src = new URL('ui/hourglass.webp', document.baseURI).href;
  }

  private draw(force: boolean): void {
    const p = this.shown;
    const settle = this.settle;
    const flow = this.flowing;
    const key = `${p.toFixed(4)}|${settle.toFixed(3)}|${flow.toFixed(2)}|${Math.round(this.streamOffset)}`;
    if (!force && key === this.lastDraw) return;
    this.lastDraw = key;
    const above = (1 - p) * FULL;
    const below = p * FULL;
    // the lower bulb: a level and its heap
    const dSurf = fromFloor(below);
    const mound = below > 0 ? Math.min(FLOOR - dSurf + 6, 6 + 20 * Math.sqrt(p)) : 0;
    // the upper bulb: settled on the neck (its surface dipping where it drains), or still slumping from the cap
    let dLow = 0;
    let dHigh = fromNeck(above);
    let belly = 0;
    if (settle < 1) {
      const e = smooth(settle);
      const hung = fromFloor(above);
      dLow = hung * (1 - e);
      dHigh = FLOOR + (dHigh - FLOOR) * e;
      belly = (6 + 20) * (1 - e);
    }
    const dip = flow * Math.min(9, above / FULL * 30);
    const upper = upperSand(dLow, dHigh, dip, belly);
    const lower = lowerSand(dSurf, mound);
    this.upper.setAttribute('d', upper);
    this.upperGrain.setAttribute('d', upper);
    this.lower.setAttribute('d', lower);
    this.lowerGrain.setAttribute('d', lower);
    // the stream: from the neck down onto the heap
    const top = NECK_Y - 2;
    const land = below > 0 ? NECK_Y + dSurf - mound : NECK_Y + FLOOR + 4;
    const running = flow > 0.02 && above > 1 && dLow < 1;
    this.stream.setAttribute('d', running ? `M${P(NECK_X, top)} L${P(NECK_X, land)}` : '');
    this.stream.setAttribute('opacity', running ? Math.min(1, flow * 1.4).toFixed(2) : '0');
    this.stream.setAttribute('stroke-dashoffset', this.streamOffset.toFixed(0));
  }
}
