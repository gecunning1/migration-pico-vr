import type { DatasetConfig, FinaleChartKind, FinaleConfig, FinaleSceneConfig, StatisticsConfig } from '../core/Config';
import { clamp01, easeInCubic, easeInOutCubic, easeOutBack, easeOutCubic, formatNumber, lerp, mulberry32 } from '../core/math';
import { currentInfo, formatDuration, formatNumber as localNumber, formatQuantity, isCJK, isSourceLanguage, isolate, quantityFormat, t as localize, tr, wrapWords, type QuantityFormat } from '../i18n';
import { pointerSway } from './PointerSway';

/**
 * The figures of the journey as motion graphics on the white (world.json `end.finale.scenes`): one chart after
 * another, each built by its own motion (columns rising, a ring filling, cells lighting, a line drawn point to point,
 * a train running a time scale), its figure counting with its shape, held to be read, then folded back into one black
 * thread that turns into the next chart's base: an axis, a ring, a field of dots. At the very end the thread breaks
 * into dots that drift out to the edges, gather at the centre and are gone.
 *
 * Every value, unit, note and source is read from statistics.json; every height, length and filled share is computed
 * from the value on a zero-based scale. Nothing moves by itself: the picture is a function of the sequence's time, so
 * it pauses, resumes, seeks and replays with the game clock.
 *
 * V15.9: the white follows the pointer a little (PointerSway): the charts drift at their depths (the words behind the
 * figures), the thread bends toward it, motes of dust drifting over the white give way to it, a glass of water leans
 * with it. A click (a tap) on the white sends a ripple out from it: the column, figure or dial under it bounces, the
 * things near it are pushed away and spring back, a wave runs along the thread, the motes are blown aside. Only the
 * place of things moves, never a figure or a share; with less motion only the ripple shows.
 */

const NS = 'http://www.w3.org/2000/svg';
/** The design space of the charts: the SVG scales it into the window, whole (never cropped). */
export const VIEW_W = 1600;
export const VIEW_H = 900;
const CX = VIEW_W / 2;
/** Widest line of the notes and sources at the foot. */
const FOOT_W = 1300;
const INK = '#151515';
const SOFT = '#4d4d4d';
const GREY = '#8f8f8f';
const TRACK = '#dedede';
const FAINT = '#ececec';
/** The one accent of the end (a share within a total, an increase, a second series, a change). */
const ACCENT = '#c0502e';

type Attrs = Record<string, string | number>;
type Pt = [number, number];

function el<K extends keyof SVGElementTagNameMap>(tag: K, parent: Element, attrs: Attrs = {}, text?: string): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  put(e, attrs);
  if (text !== undefined) e.textContent = text;
  parent.appendChild(e);
  return e;
}

function put(e: Element, attrs: Attrs): void {
  for (const k in attrs) {
    const v = attrs[k]!;
    e.setAttribute(k, typeof v === 'number' ? String(Number.isFinite(v) ? Math.round(v * 100) / 100 : 0) : v);
  }
}

// ---- motion presets -------------------------------------------------------------------------------------------

/** Seconds of each part of a chart: in, built, held to be read, out. */
export type ChartTiming = [enter: number, build: number, hold: number, exit: number];

export const ChartMotionPresets = {
  /** 0..1 through a window of the build (from `a`, `d` long), eased. */
  span(k: number, a: number, d: number, ease: (v: number) => number = easeInOutCubic): number {
    return ease(clamp01((k - a) / Math.max(1e-4, d)));
  },
  /** Columns and bars out of their base line: smooth, no bounce. */
  grow: easeOutCubic,
  /** Slowing down as it nears its value. */
  settle: (k: number): number => 1 - Math.pow(1 - clamp01(k), 4),
  /** A train: away gently, in gently. */
  travel: easeInOutCubic,
  /** The figure at k of its build, with the decimals of the final figure (the final figure exactly at 1). */
  count(value: number, k: number, decimals: number): string {
    return (k >= 1 ? value : value * clamp01(k)).toFixed(decimals);
  },
  /** A stroke drawn on along its length. */
  draw(e: Element, length: number, k: number): void {
    put(e, { 'stroke-dasharray': `${Math.max(0.01, length)} ${length + 1}`, 'stroke-dashoffset': length * (1 - clamp01(k)) });
  },
  /** Default seconds by chart: quick single figures, longer comparisons, the longest at the network. */
  timing: {
    columns: [1.0, 2.4, 3.2, 1.0],
    dots: [1.0, 2.8, 3.4, 1.0],
    ring: [1.0, 2.2, 3.0, 1.0],
    grid: [0.9, 2.0, 3.0, 0.9],
    area: [0.9, 2.2, 3.4, 0.9],
    bars: [0.9, 2.3, 3.2, 0.9],
    nested: [0.9, 2.5, 3.4, 0.9],
    stack: [0.9, 2.4, 3.2, 0.9],
    growth: [0.9, 2.6, 3.4, 0.9],
    slope: [0.9, 2.3, 3.2, 0.9],
    kpi: [0.8, 2.0, 3.0, 0.9],
    journey: [1.0, 2.8, 3.2, 1.0],
    cards: [1.0, 3.0, 3.6, 1.0],
    network: [1.2, 4.4, 3.2, 1.0],
    liquid: [1.0, 2.6, 3.2, 1.0],
    bubbles: [1.0, 2.4, 3.2, 1.0],
    line: [0.9, 2.6, 3.2, 0.9],
    gauge: [0.9, 2.4, 3.0, 0.9],
    icons: [0.9, 2.6, 3.2, 0.9],
    dumbbell: [0.9, 2.6, 3.4, 0.9],
    radial: [0.9, 2.6, 3.4, 0.9],
    flip: [0.9, 2.8, 3.2, 0.9],
    clock: [1.0, 3.0, 3.2, 1.0],
  } as Record<FinaleChartKind, ChartTiming>,
};

const P = ChartMotionPresets;

function decimalsOf(v: number, digits?: number): number {
  if (digits !== undefined) return digits;
  const s = formatNumber(v);
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
}

/** Zero-based scale with round steps above `v` (shares above 30 % run to 100 %). */
function niceScale(v: number, unit: string): { max: number; step: number } {
  if (unit === '%' && v > 30) return { max: 100, step: 20 };
  const raw = (v * 1.04) / 5;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / p;
  const step = (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
  return { max: Math.ceil((v * 1.04) / step) * step, step };
}

/** Minutes as read on a timetable: 45分钟, 2小时8分钟 (in another language its own short form). */
function duration(min: number): string {
  if (!isSourceLanguage()) return formatDuration(min, 'short');
  if (min < 60) return `${min}分钟`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}小时${m}分钟` : `${h}小时`;
}

/** Split a long note at a pause near its middle (two lines on the white); a spaced language at its spaces. */
function wrap(text: string, max: number): string[] {
  if (!isCJK()) return wrapWords(text, max);
  if (text.length <= max) return [text];
  let best = -1;
  for (let i = 0; i < text.length; i++) {
    if ('；，、。：'.includes(text[i]!) && Math.abs(i - text.length / 2) < Math.abs(best - text.length / 2)) best = i;
  }
  const at = best > 0 ? best + 1 : Math.ceil(text.length / 2);
  return [text.slice(0, at), ...wrap(text.slice(at), max)];
}

// ---- fitting the words: the charts are laid out for Chinese, other languages may run longer ----------------------

const BIDI = /[\u2066-\u2069]/g;
let measure: CanvasRenderingContext2D | null | undefined;

/** Letter spacing of the chart texts in em, as index.html sets it (wide in Chinese titles, slight in letters, none in joined scripts). */
function spacingEm(cls: string): number {
  const script = currentInfo().script;
  if (script === 'arabic' || script === 'thai' || script === 'hebrew') return 0;
  if (script !== 'cjk') return 0.02;
  return cls.includes('dv-year') ? 0.16 : cls.includes('dv-title') ? 0.08 : 0;
}

/** Width of `text` at `size` in the chart font of `cls` (chart units). */
function textWidth(text: string, size: number, cls: string): number {
  const plain = text.replace(BIDI, '');
  if (measure === undefined) measure = document.createElement('canvas').getContext('2d');
  if (!measure) return [...plain].length * size * (isCJK() ? 1 : 0.55);
  const info = currentInfo();
  measure.font = `${size}px ${cls.includes('dv-serif') ? info.serif : info.sans}`;
  return measure.measureText(plain).width + spacingEm(cls) * size * [...plain].length;
}

/** Where a line may break: between words (with their spaces), Thai words as the browser finds them, any two Chinese characters. */
function breakUnits(text: string): string[] {
  const info = currentInfo();
  if (info.wrap === 'cjk') return [...text];
  if (info.wrap === 'segment' && typeof Intl.Segmenter === 'function') return [...new Intl.Segmenter(info.intl, { granularity: 'word' }).segment(text)].map((s) => s.segment);
  return text.match(/\S+\s*|\s+/gu) ?? [text];
}

/** Lines of `text` at most `max` wide at `size` (a word longer than that keeps a line of its own), as even as they go. */
function measuredLines(text: string, size: number, cls: string, max: number): string[] {
  const units = breakUnits(text);
  const lay = (budget: number): string[] => {
    const lines: string[] = [];
    let line = '';
    for (const unit of units) {
      if (line.trim() && textWidth((line + unit).trimEnd(), size, cls) > budget) {
        lines.push(line.trimEnd());
        line = unit.trimStart();
      } else {
        line += unit;
      }
    }
    if (line.trim() || !lines.length) lines.push(line.trimEnd());
    return lines;
  };
  let lines = lay(max);
  if (lines.length > 1) {
    let lo = max * 0.4;
    let hi = max;
    for (let i = 0; i < 8; i++) {
      const mid = (lo + hi) / 2;
      if (lay(mid).length > lines.length) lo = mid;
      else hi = mid;
    }
    lines = lay(hi);
  }
  return lines;
}

/**
 * Keep a label of a chart within `max` (chart units): a little smaller first, then on more lines (`lines` at most,
 * down from where it stands, or up from it), smaller again only if that is not enough. Returns its lines and their
 * spacing. (Texts that already fit, as every Chinese one, are left as they are.)
 */
function fitLabel(t: SVGTextElement, max: number, opts: { lines?: number; up?: boolean; minScale?: number } = {}): { lines: number; step: number } {
  const text = (t.textContent ?? '').replace(BIDI, '');
  const cls = t.getAttribute('class') ?? '';
  const size = Number(t.getAttribute('font-size'));
  const width = textWidth(text, size, cls);
  if (width <= max) return { lines: 1, step: size * 1.3 };
  const minScale = opts.minScale ?? 0.84;
  const maxLines = opts.lines ?? 1;
  if (width * minScale <= max || maxLines === 1) {
    t.setAttribute('font-size', (size * Math.max(0.5, max / width)).toFixed(1));
    return { lines: 1, step: size * 1.3 };
  }
  let s = size;
  let lines = measuredLines(text, s, cls, max);
  while ((lines.length > maxLines || lines.some((l) => textWidth(l, s, cls) > max)) && s > size * 0.6) {
    s *= 0.92;
    lines = measuredLines(text, s, cls, max);
  }
  const widest = Math.max(...lines.map((l) => textWidth(l, s, cls)));
  if (widest > max) s *= max / widest;
  const step = s * 1.25;
  t.setAttribute('font-size', s.toFixed(1));
  t.textContent = '';
  const x = t.getAttribute('x') ?? '0';
  lines.forEach((line, i) => el('tspan', t, { x, dy: i === 0 ? (opts.up ? -(lines.length - 1) * step : 0) : step }, isolate(line)));
  return { lines: lines.length, step };
}

// ---- the thread (ChartMorphTransition) ------------------------------------------------------------------------

const N = 100;

/** The thread's points (N + 1: a ring closes on itself), how much of it is a line, how much dots. */
export interface ThreadShape {
  pts: Pt[];
  line: number;
  dots: number;
}

export const Shapes = {
  hline(x0: number, x1: number, y: number): ThreadShape {
    return { pts: Array.from({ length: N + 1 }, (_, i) => [lerp(x0, x1, i / N), y] as Pt), line: 1, dots: 0 };
  },
  vline(x: number, y0: number, y1: number): ThreadShape {
    return { pts: Array.from({ length: N + 1 }, (_, i) => [x, lerp(y0, y1, i / N)] as Pt), line: 1, dots: 0 };
  },
  /** From the top, clockwise. */
  ring(cx: number, cy: number, r: number): ThreadShape {
    return { pts: Array.from({ length: N + 1 }, (_, i) => { const a = -Math.PI / 2 + (2 * Math.PI * i) / N; return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as Pt; }), line: 1, dots: 0 };
  },
  /** A cols × rows field of dots (the extra points sit on the last). */
  grid(x0: number, y0: number, cols: number, rows: number, step: number): ThreadShape {
    const n = cols * rows;
    return { pts: Array.from({ length: N + 1 }, (_, i) => { const j = Math.min(i, n - 1); return [x0 + (j % cols) * step, y0 + Math.floor(j / cols) * step] as Pt; }), line: 0, dots: 1 };
  },
  /** Out at the edges of the screen. */
  scatter(seed: number): ThreadShape {
    const rnd = mulberry32(seed);
    return { pts: Array.from({ length: N + 1 }, () => { const a = rnd() * Math.PI * 2; const r = 0.62 + rnd() * 0.3; return [CX + Math.cos(a) * r * VIEW_W * 0.62, VIEW_H / 2 + Math.sin(a) * r * VIEW_H * 0.62] as Pt; }), line: 0, dots: 1 };
  },
  point(x: number, y: number): ThreadShape {
    return { pts: Array.from({ length: N + 1 }, () => [x, y] as Pt), line: 0, dots: 0 };
  },
  /** Along a circle from angle a0 to a1 (radians; 0 = right, growing clockwise on the screen). */
  arc(cx: number, cy: number, r: number, a0: number, a1: number): ThreadShape {
    return { pts: Array.from({ length: N + 1 }, (_, i) => { const a = lerp(a0, a1, i / N); return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as Pt; }), line: 1, dots: 0 };
  },
};

/** Distance (chart units) within which the thread bends toward the pointer, and how far it goes of the way. */
const PULL_R = 110;
const PULL = 0.16;

/**
 * One black thread through the whole end: every chart stands on it (its axis, its ring, its field of dots) and folds
 * back into it, and between two charts it moves from one shape into the next, point by point along its length.
 * A visual carrier only: no figure rides on it from one chart to the next.
 */
export class ChartMorphTransition {
  private readonly g: SVGGElement;
  private readonly path: SVGPathElement;
  private readonly dots: SVGCircleElement[] = [];
  private readonly streaks: SVGLineElement[] = [];
  /** The pointer the thread bends toward (chart units, in the thread's own frame) and how much (0: not at all). */
  readonly pull = { x: 0, y: 0, s: 0 };
  /** Clicks on the white (in the thread's frame, seconds ago): a wave runs out from each along the thread. */
  waves: Array<{ x: number; y: number; age: number }> = [];

  constructor(parent: SVGElement) {
    this.g = el('g', parent, { class: 'dv-thread' });
    this.path = el('path', this.g, { fill: 'none', stroke: INK, 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    for (let i = 0; i <= N; i++) {
      this.streaks.push(el('line', this.g, { stroke: INK, 'stroke-width': 1.4, 'stroke-linecap': 'round', opacity: 0 }));
      this.dots.push(el('circle', this.g, { r: 3.4, fill: INK, opacity: 0 }));
    }
  }

  /** The thread between `a` and `b` at k (each point a little after the one before it), `fade` its opacity. */
  show(a: ThreadShape, b: ThreadShape, k: number, fade = 1, reduced = false, streak = 0): void {
    if (reduced && a !== b) {
      // (less motion: the one shape fades out, the next fades in where it stands)
      const first = k < 0.5;
      this.draw(first ? a : b, first ? a : b, 1, fade * (first ? 1 - k * 2 : k * 2 - 1), 0);
      return;
    }
    this.draw(a, b, k, fade, streak);
  }

  hide(): void {
    this.g.setAttribute('opacity', '0');
  }

  /** Where the thread stands (it drifts with the charts it carries). */
  offset(x: number, y: number): void {
    this.g.setAttribute('transform', `translate(${x.toFixed(2)} ${y.toFixed(2)})`);
  }

  private draw(a: ThreadShape, b: ThreadShape, k: number, fade: number, streak: number): void {
    this.g.setAttribute('opacity', String(Math.round(clamp01(fade) * 1000) / 1000));
    const lag = 0.35;
    let d = '';
    const line = lerp(a.line, b.line, easeInOutCubic(k));
    const dots = lerp(a.dots, b.dots, easeInOutCubic(k));
    for (let i = 0; i <= N; i++) {
      const ki = easeInOutCubic(clamp01((k - (lag * i) / N) / (1 - lag)));
      const pa = a.pts[i]!;
      const pb = b.pts[i]!;
      let x = lerp(pa[0], pb[0], ki);
      let y = lerp(pa[1], pb[1], ki);
      const pull = this.pull;
      if (pull.s > 0.001) {
        // (the stretch of thread near the pointer leans toward it, the more the nearer)
        const dx = pull.x - x;
        const dy = pull.y - y;
        const w = Math.exp(-(dx * dx + dy * dy) / (2 * PULL_R * PULL_R)) * pull.s * PULL;
        x += dx * w;
        y += dy * w;
      }
      for (const wave of this.waves) {
        // (a ripple running outward from the click: it reaches farther as it ages and dies down)
        const dx = x - wave.x;
        const dy = y - wave.y;
        const dist = Math.hypot(dx, dy) || 1;
        if (dist > 30 + wave.age * 640) continue;
        const amp = 15 * Math.exp(-wave.age * 2.8) * Math.exp(-dist / 380) * Math.sin(dist / 24 - wave.age * 15);
        x += (dx / dist) * amp;
        y += (dy / dist) * amp;
      }
      d += `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
      const dot = this.dots[i]!;
      put(dot, { cx: x, cy: y, opacity: dots });
      const s = this.streaks[i]!;
      if (streak > 0 && ki > 0 && ki < 1) {
        const kb = easeInOutCubic(clamp01((k - streak - (lag * i) / N) / (1 - lag)));
        put(s, { x1: x, y1: y, x2: lerp(pa[0], pb[0], kb), y2: lerp(pa[1], pb[1], kb), opacity: 0.55 });
      } else s.setAttribute('opacity', '0');
    }
    this.path.setAttribute('d', d);
    this.path.setAttribute('opacity', String(Math.round(line * 1000) / 1000));
  }
}

// ---- the charts (AnimatedChartRenderer) -----------------------------------------------------------------------

/** One figure of a chart, as read from statistics.json. */
export interface Datum {
  dataset: string;
  key: string;
  value: number;
  unit: string;
  label: string;
  year: string;
  decimals: number;
  /** The figure as finally shown (in Chinese, the number of statistics.json). */
  text: string;
  /** How the figure and its unit are written in the current language. */
  fmt: QuantityFormat;
  /** The figure with its unit, as one text in the current language ("657万人", "6.57 million people"). */
  shown: string;
}

interface ChartEnv {
  reduced: boolean;
  /** A sound once per play of the chart (`id` unique within it). */
  cue(id: string, sound: string, gain: number): void;
  /** The pointer's lean now (-1..1 across and down; 0 with less motion). */
  sway(): { readonly x: number; readonly y: number; readonly here: number };
}

/**
 * A number and its unit (the unit smaller), anchored at a point. The unit is as the language writes it around the
 * number (`QuantityFormat`: after it, or before it as Turkish %48); in a right-to-left language it stands at the
 * number's left, where it is read after it.
 */
class Figure {
  readonly text: SVGTextElement;
  private readonly num: SVGTSpanElement;
  private readonly unitSpan: SVGTSpanElement | null;
  private readonly leadSpan: SVGTSpanElement | null = null;
  private readonly rtl: boolean;
  private readonly size: number;
  /** Scale that keeps the final figure within its room (`limit`). */
  private fit = 1;

  constructor(parent: Element, size: number, unit: Pick<QuantityFormat, 'before' | 'after'> | string, anchor: 'start' | 'middle' | 'end' = 'middle', color = INK) {
    this.size = size;
    this.text = el('text', parent, { class: 'dv-serif dv-figure', 'font-size': size, fill: color, 'text-anchor': anchor, opacity: 0 });
    const { before, after } = typeof unit === 'string' ? { before: '', after: unit } : unit;
    const small = (text: string, gap: 'dx-before' | 'dx-after') => el('tspan', this.text, { 'font-size': Math.round(size * 0.34), ...(gap === 'dx-before' ? { dx: Math.round(size * 0.12) } : {}), fill: color === INK ? SOFT : color, class: 'dv-sans' }, text);
    this.rtl = isolate('x') !== 'x';
    const lead = before.trim();
    const tail = after.trim();
    if (this.rtl && tail) {
      // (right to left: the unit at the left, isolated so each part keeps its own order)
      this.unitSpan = small(isolate(tail), 'dx-after');
      this.num = el('tspan', this.text, { dx: Math.round(size * 0.12) });
    } else {
      if (lead) this.leadSpan = small(lead, 'dx-after');
      this.num = el('tspan', this.text, lead ? { dx: Math.round(size * 0.06) } : {});
      this.unitSpan = tail ? small(tail, 'dx-before') : null;
    }
  }

  /** Keep the figure, at its final `value`, within `max` (chart units): a long unit ("Millionen Menschen") draws it smaller. */
  limit(max: number, value: string): this {
    const small = Math.round(this.size * 0.34);
    let width = textWidth(value, this.size, 'dv-serif');
    for (const span of [this.leadSpan, this.unitSpan]) if (span) width += textWidth(span.textContent ?? '', small, 'dv-sans') + this.size * 0.12;
    this.fit = width > max ? Math.max(0.45, max / width) : 1;
    return this;
  }

  set(value: string, x: number, y: number, opacity: number, scale = 1): void {
    this.num.textContent = this.rtl ? `\u2066${value}\u2069` : value;
    put(this.text, { x, y, opacity: clamp01(opacity) });
    const s = scale * this.fit;
    if (s !== 1) this.text.setAttribute('transform', `translate(${x} ${y}) scale(${s.toFixed(3)}) translate(${-x} ${-y})`);
    else this.text.removeAttribute('transform');
  }

  get shown(): string {
    return `${this.num.textContent ?? ''}${this.unitSpan?.textContent ?? ''}`;
  }
}

/** What a click does to one mark of a chart: a push away from it (`A` chart units at most), and a bounce for the one under it. */
interface Kick {
  i: number;
  ux: number;
  uy: number;
  A: number;
  bounce: number;
  cx: number;
  cy: number;
}

/** Seconds a click's ripple, push and wave last. */
const POKE_LIFE = 1.9;

/** A text of the chart (the Chinese of the data), shown in the current language. */
function label(parent: Element, x: number, y: number, size: number, text: string, anchor: 'start' | 'middle' | 'end' = 'middle', color = SOFT, cls = 'dv-sans'): SVGTextElement {
  return el('text', parent, { class: cls, x, y, 'font-size': size, fill: color, 'text-anchor': anchor, opacity: 0 }, isolate(tr(text)));
}

/** The figure of `d` at k of its build, with the decimals of the final figure (the final figure exactly at 1). */
function counted(d: Datum, k: number): string {
  return d.fmt.num(k >= 1 ? d.value : d.value * clamp01(k));
}

function fade(e: Element, o: number): void {
  e.setAttribute('opacity', String(Math.round(clamp01(o) * 1000) / 1000));
}

abstract class Chart {
  readonly g: SVGGElement;
  readonly timing: ChartTiming;
  abstract readonly thread: ThreadShape;
  protected readonly figures: Figure[] = [];
  private readonly head: SVGElement[] = [];
  private readonly foot: SVGElement[] = [];
  /** The year and title, and the notes at the foot: a little behind the chart (they drift less with the pointer). */
  private readonly headG: SVGGElement;
  private readonly footG: SVGGElement;

  constructor(parent: SVGElement, readonly cfg: FinaleSceneConfig, readonly data: Datum[], readonly sets: DatasetConfig[], pace: number, protected readonly env: ChartEnv) {
    this.g = el('g', parent, { class: `dv-chart dv-${cfg.chart}`, 'data-node': cfg.node, display: 'none' });
    this.headG = el('g', this.g, { class: 'dv-head' });
    this.footG = el('g', this.g, { class: 'dv-foot' });
    const t = cfg.timing ?? P.timing[cfg.chart];
    this.timing = t.map((v) => v * pace) as ChartTiming;
    const years = [...new Set(data.map((d) => d.year).filter(Boolean))];
    const year = cfg.year ?? (years.length > 1 ? `${tr(years[0]!)} — ${tr(years[years.length - 1]!)}` : years[0] ?? '');
    if (year) {
      const yearText = label(this.headG, CX, 118, 40, year, 'middle', INK, 'dv-serif dv-year');
      fitLabel(yearText, 1400);
      this.head.push(yearText);
    }
    const title = label(this.headG, CX, 170, 29, cfg.title ?? sets[0]?.name ?? '', 'middle', SOFT, 'dv-sans dv-title');
    fitLabel(title, 1440, { lines: 2, minScale: 0.86 });
    this.head.push(title);
    // The scope notes and the sources at the foot (each once), a line no wider than the white.
    const notes = (typeof cfg.note === 'string' ? [cfg.note] : cfg.note === false ? [] : [...new Set(sets.map((s) => s.note).filter((n): n is string => Boolean(n)))]).map(tr);
    const sources = [...new Set(sets.map((s) => s.source).filter((n): n is string => Boolean(n)))].map((s) => localize('资料来源：{source}', { source: tr(s) }));
    const footLines = (text: string, size: number, chars: number): string[] => {
      const lines = isCJK() ? wrap(text, chars) : [text];
      return lines.some((l) => textWidth(l, size, 'dv-sans') > FOOT_W) ? measuredLines(text, size, 'dv-sans', FOOT_W) : lines;
    };
    const lines = [
      ...notes.flatMap((n) => footLines(n, 21, 46).map((text) => ({ text, size: 21, color: SOFT }))),
      ...sources.flatMap((n) => footLines(n, 19, 200).map((text) => ({ text, size: 19, color: GREY }))),
    ];
    let y = 790 - (lines.length - 1) * 30;
    for (const line of lines) { this.foot.push(label(this.footG, CX, y, line.size, line.text, 'middle', line.color)); y += 30; }
  }

  /**
   * Keep the notes and sources at the foot clear of the chart above them (`floor`: the lowest point it reaches):
   * lower on the white if need be, closer together if that is not enough.
   */
  protected footClear(floor: number): void {
    const n = this.foot.length;
    if (!n) return;
    const ys = this.foot.map((e) => Number(e.getAttribute('y')));
    const top = floor + 14 + 21;
    if (ys[0]! >= top) return;
    const last = 872;
    const step = n > 1 ? Math.min(30, Math.max(22, (last - top) / (n - 1))) : 30;
    this.foot.forEach((e, i) => e.setAttribute('y', String(Math.round(top + i * step))));
  }

  get duration(): number {
    return this.timing[0] + this.timing[1] + this.timing[2] + this.timing[3];
  }

  /** When the build is complete (seconds into the chart). */
  get builtAt(): number {
    return this.timing[0] + this.timing[1];
  }

  /**
   * The marks a click can push (each picture and figure of the chart, its parts that must stay together as one): every
   * child of the chart but its words and its frames (grids, axes, scales: those stay put), each in a group of its own.
   */
  private marks: Array<{ wrap: SVGGElement; moved: boolean }> | null = null;

  collectMarks(): void {
    if (this.marks) return;
    this.marks = [];
    for (const child of [...this.g.children]) {
      if (child === this.headG || child === this.footG || child.tagName === 'defs' || child.classList.contains('dv-frame')) continue;
      const wrap = document.createElementNS(NS, 'g');
      this.g.insertBefore(wrap, child);
      wrap.appendChild(child);
      this.marks.push({ wrap, moved: false });
    }
  }

  /** What a click at (x, y) (chart units) does to each mark now: those near it pushed away, the one under it bouncing. */
  kicks(x: number, y: number): Kick[] {
    const out: Kick[] = [];
    (this.marks ?? []).forEach((m, i) => {
      let b: DOMRect;
      try {
        b = m.wrap.getBBox();
      } catch {
        return;
      }
      if (b.width <= 0 && b.height <= 0) return;
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      const edge = Math.hypot(Math.max(b.x - x, 0, x - (b.x + b.width)), Math.max(b.y - y, 0, y - (b.y + b.height)));
      const inside = edge < 6;
      const A = inside ? 8 : 46 * Math.exp(-((edge / 210) ** 2));
      if (!inside && A < 0.6) return;
      const d = Math.hypot(cx - x, cy - y);
      const [ux, uy] = d < 1 ? [0, -1] : [(cx - x) / d, (cy - y) / d];
      out.push({ i, ux, uy, A, bounce: inside ? (Math.max(b.width, b.height) > 300 ? 0.1 : 0.22) : 0, cx, cy });
    });
    return out;
  }

  /** The marks as the clicks of the last moments leave them: pushed out and springing back, bouncing; at rest without. */
  shake(pokes: ReadonlyArray<{ age: number; kicks: readonly Kick[] }>): void {
    const marks = this.marks;
    if (!marks) return;
    const n = marks.length;
    const tx = new Float32Array(n);
    const ty = new Float32Array(n);
    const sc = new Float32Array(n);
    const cxs = new Float32Array(n);
    const cys = new Float32Array(n);
    for (const p of pokes) {
      const spring = Math.exp(-p.age * 4.2) * Math.sin(p.age * 12.5);
      const bounce = Math.exp(-p.age * 5.5) * Math.sin(p.age * 17);
      for (const k of p.kicks) {
        tx[k.i] += k.ux * k.A * spring;
        ty[k.i] += k.uy * k.A * spring;
        if (k.bounce) {
          sc[k.i] += k.bounce * bounce;
          cxs[k.i] = k.cx;
          cys[k.i] = k.cy;
        }
      }
    }
    marks.forEach((m, i) => {
      const s = 1 + sc[i]!;
      if (Math.abs(tx[i]!) > 0.05 || Math.abs(ty[i]!) > 0.05 || Math.abs(s - 1) > 0.002) {
        let t = `translate(${tx[i]!.toFixed(2)} ${ty[i]!.toFixed(2)})`;
        if (Math.abs(s - 1) > 0.002) t += ` translate(${cxs[i]!.toFixed(1)} ${cys[i]!.toFixed(1)}) scale(${s.toFixed(3)}) translate(${(-cxs[i]!).toFixed(1)} ${(-cys[i]!).toFixed(1)})`;
        m.wrap.setAttribute('transform', t);
        m.moved = true;
      } else if (m.moved) {
        m.wrap.removeAttribute('transform');
        m.moved = false;
      }
    });
  }

  /** The words stand a little behind the chart: of the chart's drift `(dx, dy)` with the pointer they keep only part. */
  lean(dx: number, dy: number): void {
    this.headG.setAttribute('transform', `translate(${(-dx * 0.45).toFixed(2)} ${(-dy * 0.45).toFixed(2)})`);
    this.footG.setAttribute('transform', `translate(${(-dx * 0.6).toFixed(2)} ${(-dy * 0.6).toFixed(2)})`);
  }

  /** The chart at `t` seconds into it. */
  render(t: number): void {
    const [enter, build, hold, exit] = this.timing;
    const inK = clamp01(t / Math.max(1e-3, enter));
    const b = clamp01((t - enter) / Math.max(1e-3, build));
    const out = clamp01((t - enter - build - hold) / Math.max(1e-3, exit));
    const words = easeInOutCubic(clamp01((inK - 0.25) / 0.75)) * (1 - easeInOutCubic(clamp01(out / 0.7)));
    for (const e of this.head) fade(e, words);
    for (const e of this.foot) fade(e, words * easeInOutCubic(clamp01(b * 2.5)));
    this.draw(inK, b, out, t - enter - build);
  }

  /** inK 0..1 of the way in, b 0..1 of the build, out 0..1 of the way out; `after` seconds since the build ended. */
  protected abstract draw(inK: number, b: number, out: number, after: number): void;

  /** The figures as shown now (the checks read them at the hold). */
  shown(): string[] {
    return this.figures.map((f) => f.shown);
  }
}

/** Columns out of a base line, one after another, each figure riding its top (1982 → 1990 …). */
class ColumnsChart extends Chart {
  readonly thread: ThreadShape;
  private readonly cols: SVGRectElement[] = [];
  private readonly years: SVGTextElement[] = [];
  private readonly grid: SVGGElement;
  private readonly heights: number[];
  private readonly xs: number[];
  private readonly w: number;
  private readonly base = 640;

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const n = this.data.length;
    this.w = n === 1 ? 170 : 120;
    const gap = n > 2 ? 120 : 170;
    const total = n * this.w + (n - 1) * gap;
    const x0 = CX - total / 2;
    const { max, step } = niceScale(Math.max(...this.data.map((d) => d.value)), this.data[0]!.unit);
    const Hmax = 360;
    this.thread = Shapes.hline(x0 - 110, x0 + total + 110, this.base);
    this.grid = el('g', this.g, { class: 'dv-frame', opacity: 0 });
    for (let v = step; v <= max + 1e-9; v += step) {
      const y = this.base - (v / max) * Hmax;
      el('line', this.grid, { x1: x0 - 110, x2: x0 + total + 110, y1: y, y2: y, stroke: FAINT, 'stroke-width': 2 });
      el('text', this.grid, { class: 'dv-sans', x: x0 - 122, y: y + 6, 'font-size': 17, fill: GREY, 'text-anchor': 'end' }, this.data[0]!.fmt.tick(v));
    }
    this.heights = this.data.map((d) => (d.value / max) * Hmax);
    this.xs = this.data.map((_, i) => x0 + i * (this.w + gap));
    // (each column's words within its share of the width)
    const room = n === 1 ? 560 : this.w + gap - 24;
    let low = this.base + 54;
    for (let i = 0; i < n; i++) {
      const datum = this.data[i]!;
      this.cols.push(el('rect', this.g, { x: this.xs[i]!, width: this.w, y: this.base, height: 0, fill: INK }));
      const name = label(this.g, this.xs[i]! + this.w / 2, this.base + 46, 27, datum.year || datum.label, 'middle', INK, 'dv-serif');
      const fit = fitLabel(name, room, { lines: 2 });
      low = Math.max(low, this.base + 54 + (fit.lines - 1) * fit.step);
      this.years.push(name);
      this.figures.push(new Figure(this.g, n === 1 ? 64 : 52, datum.fmt).limit(room, datum.fmt.num(datum.value)));
    }
    this.footClear(low);
  }

  protected draw(inK: number, b: number, out: number): void {
    const n = this.data.length;
    const lag = n > 1 ? 0.62 / (n - 1) : 0;
    const d = 1 - lag * (n - 1);
    const shrink = 1 - easeInCubic(out);
    fade(this.grid, clamp01(inK * 1.6 - 0.6) * (1 - out));
    for (let i = 0; i < n; i++) {
      const raw = clamp01((b - i * lag) / d);
      if (raw > 0) this.env.cue(`col${i}`, 'bar', 0.32);
      const k = this.cfg.settle ? P.settle(raw) : P.grow(raw);
      const h = this.heights[i]! * k * shrink;
      put(this.cols[i]!, { y: this.base - h, height: Math.max(0, h) });
      fade(this.years[i]!, clamp01(raw * 4) * (1 - out));
      const datum = this.data[i]!;
      this.figures[i]!.set(counted(datum, k), this.xs[i]! + this.w / 2, this.base - h - 20, clamp01(raw * 5) * (1 - clamp01(out * 2)));
    }
  }
}

/** Two fields of dots, each dot a fixed number of people, filling row by row (1990 · 2000). */
class DotsChart extends Chart {
  readonly thread: ThreadShape;
  private readonly blocks: Array<{ dots: SVGCircleElement[]; radii: number[]; count: number; x: number; top: number; year: SVGTextElement }> = [];
  private readonly legend: SVGTextElement;
  private readonly base = 640;

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const per = this.cfg.per ?? 10;
    const cols = 20;
    const step = 19;
    const r = 6.6;
    const width = cols * step;
    const gap = 150;
    const x0 = CX - (this.data.length * width + (this.data.length - 1) * gap) / 2;
    this.thread = Shapes.hline(x0 - 60, x0 + this.data.length * width + (this.data.length - 1) * gap + 60, this.base);
    this.data.forEach((datum, i) => {
      const count = datum.value / per;
      const bx = x0 + i * (width + gap);
      const dots: SVGCircleElement[] = [];
      const radii: number[] = [];
      const n = Math.ceil(count - 1e-9);
      for (let j = 0; j < n; j++) {
        const cx = bx + step / 2 + (j % cols) * step;
        const cy = this.base - 22 - Math.floor(j / cols) * step;
        // (the last dot is as large, by area, as the part of it that is counted)
        radii.push(r * Math.sqrt(Math.min(1, count - j)));
        dots.push(el('circle', this.g, { cx, cy, r: 0, fill: i === this.data.length - 1 ? INK : SOFT }));
      }
      const rows = Math.ceil(n / cols);
      const year = label(this.g, bx + width / 2, this.base + 46, 27, datum.year, 'middle', INK, 'dv-serif');
      fitLabel(year, width + gap - 24);
      this.blocks.push({ dots, radii, count, x: bx + width / 2, top: this.base - 22 - (rows - 1) * step - 34, year });
      this.figures.push(new Figure(this.g, 50, datum.fmt).limit(width + gap - 24, datum.fmt.num(datum.value)));
    });
    const unit = this.data[0]!.unit;
    this.legend = label(this.g, CX, 712, 22, this.cfg.legend ?? (isSourceLanguage() ? `每个圆点代表 ${per} ${unit}` : localize('每个圆点代表 {amount}', { amount: formatQuantity(per, unit) })), 'middle', GREY);
    fitLabel(this.legend, 1400);
    this.footClear(720);
  }

  protected draw(inK: number, b: number, out: number): void {
    const n = this.blocks.length;
    const lag = n > 1 ? 0.4 / (n - 1) : 0;
    const d = 1 - lag * (n - 1);
    fade(this.legend, clamp01(inK * 2 - 1) * (1 - out));
    this.blocks.forEach((blk, i) => {
      const raw = clamp01((b - i * lag) / d);
      if (raw > 0) this.env.cue(`dots${i}`, 'unitIn', 0.3);
      const k = easeInOutCubic(raw);
      const lit = k * blk.count;
      const shrink = 1 - easeInCubic(out);
      blk.dots.forEach((dot, j) => {
        const p = easeOutCubic(clamp01((lit - j) * 1.5 + (lit >= blk.count - 1e-6 ? 1 : 0)));
        dot.setAttribute('r', (blk.radii[j]! * p * shrink).toFixed(2));
      });
      fade(blk.year, clamp01(raw * 4) * (1 - out));
      const datum = this.data[i]!;
      this.figures[i]!.set(counted(datum, k), blk.x, blk.top, clamp01(raw * 5) * (1 - clamp01(out * 2)));
    });
  }
}

/** A ring filling clockwise to its share, the unfilled part kept; the figure counts in the middle, swells once. */
class RingChart extends Chart {
  readonly thread: ThreadShape;
  private readonly track: SVGCircleElement;
  private readonly arc: SVGCircleElement;
  private readonly C: number;

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const cx = CX;
    const cy = 468;
    const r = 182;
    this.C = 2 * Math.PI * r;
    this.thread = Shapes.ring(cx, cy, r);
    this.track = el('circle', this.g, { cx, cy, r, fill: 'none', stroke: TRACK, 'stroke-width': 0 });
    this.arc = el('circle', this.g, { cx, cy, r, fill: 'none', stroke: INK, 'stroke-width': 26, transform: `rotate(-90 ${cx} ${cy})`, 'stroke-dasharray': `0 ${this.C}` });
    // (the figure inside the ring)
    const datum = this.data[0]!;
    this.figures.push(new Figure(this.g, 112, datum.fmt).limit(2 * (r - 13) - 36, datum.fmt.num(datum.value)));
    this.footClear(cy + r + 17);
  }

  protected draw(inK: number, b: number, out: number, after: number): void {
    const datum = this.data[0]!;
    const width = 26 * easeInOutCubic(clamp01(inK * 2 - 1)) * (1 - easeInCubic(out));
    this.track.setAttribute('stroke-width', width.toFixed(2));
    if (b > 0) this.env.cue('fill', 'gather', 0.32);
    const k = P.settle(b) * (1 - easeInCubic(clamp01(out * 1.4)));
    const len = (datum.value / 100) * this.C * k;
    put(this.arc, { 'stroke-dasharray': `${len} ${this.C}`, 'stroke-width': Math.max(width, 0.01) });
    // (the figure swells a little as it arrives, then rests)
    const swell = after > 0 && after < 0.7 ? 1 + 0.07 * Math.sin((after / 0.7) * Math.PI) : 1;
    this.figures[0]!.set(counted(datum, P.settle(b)), CX, 468 + 38, clamp01(b * 4) * (1 - clamp01(out * 2)), swell);
  }
}

/** A hundred cells: lit one by one (grid) or filled like water from the bottom (area), to the share. */
class GridChart extends Chart {
  readonly thread: ThreadShape;
  private readonly cells: Array<{ back: SVGRectElement; fill: SVGRectElement }> = [];
  private readonly legend: SVGTextElement;
  private readonly x0 = 440;
  private readonly y0 = 262;
  private readonly cell = 34;
  private readonly step = 42;

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    this.thread = Shapes.grid(this.x0 + this.cell / 2, this.y0 + this.cell / 2, 10, 10, this.step);
    for (let j = 0; j < 100; j++) {
      const [x, y] = this.cellAt(j);
      const back = el('rect', this.g, { x, y, width: this.cell, height: this.cell, fill: TRACK, opacity: 0 });
      const fill = el('rect', this.g, { x, y, width: 0, height: this.cell, fill: this.cfg.chart === 'area' ? ACCENT : INK });
      this.cells.push({ back, fill });
    }
    const datum = this.data[0]!;
    this.figures.push(new Figure(this.g, 124, datum.fmt, 'start').limit(VIEW_W - 44 - 1004, datum.fmt.num(datum.value)));
    this.legend = label(this.g, 1010, 584, 22, this.cfg.legend ?? localize('每一格代表 1%'), 'start', GREY);
    // (the legend under the figure, on lines down the right of the cells)
    const fit = fitLabel(this.legend, VIEW_W - 44 - 1010, { lines: 3 });
    this.footClear(Math.max(this.y0 + 9 * this.step + this.cell + 6, 584 + (fit.lines - 1) * fit.step + 8));
  }

  /** Cell j: reading order for the grid, from the bottom row up for the area. */
  private cellAt(j: number): Pt {
    const col = j % 10;
    const row = Math.floor(j / 10);
    return [this.x0 + col * this.step, this.y0 + (this.cfg.chart === 'area' ? 9 - row : row) * this.step];
  }

  protected draw(inK: number, b: number, out: number): void {
    const datum = this.data[0]!;
    const v = datum.value;
    if (b > 0) this.env.cue('fill', 'unitIn', 0.3);
    const k = this.cfg.chart === 'area' ? easeInOutCubic(b) : b < 1 ? b : 1;
    const lit = v * k;
    const back = easeInOutCubic(clamp01(inK * 1.8 - 0.8));
    const shrink = 1 - easeInCubic(out);
    this.cells.forEach((c, j) => {
      const s = this.cell * back * shrink;
      const [x, y] = this.cellAt(j);
      const off = (this.cell - s) / 2;
      put(c.back, { x: x + off, y: y + off, width: s, height: s, opacity: back * shrink });
      const share = Math.min(1, Math.max(0, v - j));
      // grid: a cell lights whole as its turn comes (the last one only as far as the share); area: a continuous fill
      const f = this.cfg.chart === 'area' ? clamp01(lit - j) : clamp01((lit - j) / Math.max(0.05, share)) > 0.5 ? share : 0;
      put(c.fill, { x: x + off, y: y + off, width: s * f, height: s });
    });
    fade(this.legend, clamp01(inK * 2 - 1) * (1 - out));
    this.figures[0]!.set(counted(datum, k), 1004, 512, clamp01(b * 5) * (1 - clamp01(out * 2)));
  }
}

/** Bars from a left base line, each figure riding its end (also: one inside another, shares of a whole, an increase). */
class BarsChart extends Chart {
  readonly thread: ThreadShape;
  private readonly x0 = 430;
  private readonly L = 800;
  private readonly rows: Array<{ y: number; bar: SVGRectElement; track: SVGRectElement | null; name: SVGTextElement; len: number }> = [];
  private readonly extra: SVGElement[] = [];
  private part: { bar: SVGRectElement; len: number; text: SVGTextElement | null; bracket: SVGPathElement | null; bracketLen: number } | null = null;

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const kind = this.cfg.chart;
    const shown = kind === 'nested' || kind === 'growth' ? [this.data[0]!] : this.data;
    const n = shown.length;
    const t = 54;
    const gapY = 150;
    const yc = 450;
    const max = kind === 'stack' ? 100 : Math.max(...shown.map((d) => d.value));
    const y0 = yc - ((n - 1) * gapY) / 2;
    this.thread = Shapes.vline(this.x0, y0 - 80, y0 + (n - 1) * gapY + 80);
    // (where the increase of a growth is bracketed above the bar: the name of the bar ends before it)
    const sub = (kind === 'nested' || kind === 'growth') ? this.data[1] : undefined;
    const growthFrom = kind === 'growth' && sub ? this.x0 + (shown[0]!.value / max) * this.L - (sub.value / max) * this.L : Infinity;
    shown.forEach((datum, i) => {
      const y = y0 + i * gapY;
      const len = (datum.value / max) * this.L;
      const track = kind === 'stack' ? el('rect', this.g, { x: this.x0, y: y - t / 2, width: 0, height: t, fill: TRACK }) : null;
      const bar = el('rect', this.g, { x: this.x0, y: y - t / 2, width: 0, height: t, fill: INK });
      const name = label(this.g, kind === 'stack' ? this.x0 - 22 : this.x0 + 2, kind === 'stack' ? y + 10 : y - t / 2 - 18, kind === 'stack' ? 30 : 25, kind === 'stack' ? datum.year : datum.label, kind === 'stack' ? 'end' : 'start', kind === 'stack' ? INK : SOFT, kind === 'stack' ? 'dv-serif' : 'dv-sans');
      // A bar's name above it stops short of the figure riding the bar's end (a short bar: on two lines, upward).
      if (kind === 'stack') fitLabel(name, this.x0 - 60);
      else fitLabel(name, Math.max(300, Math.min(len + 20, growthFrom - this.x0 - 26) - 24), { lines: 2, up: true });
      this.rows.push({ y, bar, track, name, len });
      const fig = new Figure(this.g, kind === 'stack' ? 46 : 60, datum.fmt, kind === 'stack' ? 'middle' : 'start');
      this.figures.push(kind === 'stack' ? fig : fig.limit(VIEW_W - 30 - (this.x0 + len + 20), datum.fmt.num(datum.value)));
    });
    const lastY = y0 + (n - 1) * gapY;
    let low = lastY + 40;
    if (kind === 'stack') {
      const note = label(this.g, this.x0 + this.L + 18, lastY + 70, 19, localize('整条代表全部就业人员（100%）'), 'end', GREY);
      fitLabel(note, this.x0 + this.L + 18 - 40);
      this.extra.push(note);
      low = lastY + 78;
    }
    if (sub) {
      const row = this.rows[0]!;
      if (kind === 'nested') {
        const len = (sub.value / max) * this.L;
        const bar = el('rect', this.g, { x: this.x0, y: row.y - t / 2, width: 0, height: t, fill: ACCENT });
        this.part = { bar, len, text: null, bracket: null, bracketLen: 0 };
        this.figures.push(new Figure(this.g, 44, sub.fmt, 'start', ACCENT).limit(VIEW_W - 30 - this.x0, sub.fmt.num(sub.value)));
        const name = label(this.g, this.x0 + 2, row.y + t / 2 + 40, 24, sub.label, 'start', ACCENT);
        fitLabel(name, VIEW_W - 30 - this.x0);
        this.extra.push(name);
        low = Math.max(low, row.y + 27 + 112 + 12);
      } else {
        // the increase: the end of the bar, bracketed from above
        const len = (sub.value / max) * this.L;
        const bar = el('rect', this.g, { x: this.x0 + row.len - len, y: row.y - t / 2, width: 0, height: t, fill: ACCENT });
        const xa = this.x0 + row.len - len;
        const xb = this.x0 + row.len;
        const yb = row.y - t / 2 - 16;
        const bracket = el('path', this.g, { d: `M${xa} ${yb + 8} L${xa} ${yb} L${xb} ${yb} L${xb} ${yb + 8}`, fill: 'none', stroke: ACCENT, 'stroke-width': 2.5 });
        const text = label(this.g, (xa + xb) / 2, yb - 84, 23, sub.label, 'middle', ACCENT);
        fitLabel(text, 2 * Math.min((xa + xb) / 2 - (growthFrom - 6), VIEW_W - 30 - (xa + xb) / 2), { lines: 2, up: true });
        this.part = { bar, len, text, bracket, bracketLen: len + 16 };
        this.figures.push(new Figure(this.g, 40, sub.fmt, 'middle', ACCENT).limit(2 * Math.min((xa + xb) / 2 - (growthFrom - 6), VIEW_W - 30 - (xa + xb) / 2), sub.fmt.num(sub.value)));
      }
    }
    this.footClear(low);
  }

  protected draw(inK: number, b: number, out: number, after: number): void {
    const kind = this.cfg.chart;
    const n = this.rows.length;
    const span = kind === 'nested' || kind === 'growth' ? 0.62 : 1;
    const lag = n > 1 ? (0.5 * span) / (n - 1) : 0;
    const d = span - lag * (n - 1);
    const shrink = 1 - easeInCubic(out);
    for (const e of this.extra) fade(e, clamp01(inK * 2 - 1) * (1 - out));
    this.rows.forEach((row, i) => {
      const raw = clamp01((b - i * lag) / d);
      if (raw > 0) this.env.cue(`bar${i}`, 'bar', 0.3);
      const k = P.grow(raw);
      const len = row.len * k * shrink;
      row.bar.setAttribute('width', Math.max(0, len).toFixed(2));
      if (row.track) row.track.setAttribute('width', (this.L * easeInOutCubic(clamp01(inK * 1.6 - 0.6)) * shrink).toFixed(2));
      fade(row.name, clamp01(inK * 2 - 0.8) * (1 - out));
      const datum = this.data[i]!;
      const x = kind === 'stack' ? this.x0 + len : this.x0 + len + 20;
      const y = kind === 'stack' ? row.y - 46 : row.y + 22;
      this.figures[i]!.set(counted(datum, k), x, y, clamp01(raw * 5) * (1 - clamp01(out * 2)));
    });
    const part = this.part;
    const sub = this.data[1];
    if (part && sub) {
      const raw = clamp01((b - span - 0.04) / (1 - span - 0.04));
      if (raw > 0) this.env.cue('part', kind === 'nested' ? 'bar' : 'stroke', 0.3);
      const k = P.grow(raw);
      const row = this.rows[0]!;
      if (kind === 'nested') {
        const len = part.len * k * shrink;
        part.bar.setAttribute('width', Math.max(0, len).toFixed(2));
        this.figures[1]!.set(counted(sub, k), this.x0 + 2, row.y + 27 + 112, clamp01(raw * 5) * (1 - clamp01(out * 2)));
      } else {
        // (the increase is the end of the bar already drawn: it turns to the accent as the bracket is drawn over it)
        const grown = P.grow(clamp01(b / span));
        const xa = this.x0 + row.len - part.len;
        const visible = Math.max(0, Math.min(part.len, row.len * grown * shrink - (row.len - part.len)));
        put(part.bar, { x: xa, width: visible * k });
        if (part.bracket) P.draw(part.bracket, part.bracketLen, k * (1 - out));
        if (part.text) fade(part.text, clamp01(raw * 3 - 1) * (1 - out));
        this.figures[1]!.set(counted(sub, k), xa + part.len / 2, row.y - 27 - 26, clamp01(raw * 3 - 0.5) * (1 - clamp01(out * 2)));
      }
    }
    void after;
  }
}

/** Two years on a time axis: the first point, the line along the real positions, the second point (one or two series). */
class SlopeChart extends Chart {
  readonly thread: ThreadShape;
  private readonly base = 640;
  private readonly xa = 640;
  private readonly xb = 960;
  private readonly series: Array<{ a: SVGCircleElement; b: SVGCircleElement; line: SVGLineElement; len: number; ya: number; yb: number; color: string; la: number; lb: number }> = [];
  private readonly frame: SVGGElement;
  private readonly legend: SVGTextElement[] = [];

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const pairs = this.cfg.data.map((ref) => this.data.filter((d) => d.dataset === ref.dataset));
    const all = this.data.map((d) => d.value);
    const { max, step } = niceScale(Math.max(...all), this.data[0]!.unit);
    const Hmax = 340;
    const yOf = (v: number): number => this.base - (v / max) * Hmax;
    this.thread = Shapes.hline(this.xa - 240, this.xb + 240, this.base);
    this.frame = el('g', this.g, { class: 'dv-frame', opacity: 0 });
    for (let v = step; v <= max + 1e-9; v += step) {
      el('line', this.frame, { x1: this.xa - 240, x2: this.xb + 240, y1: yOf(v), y2: yOf(v), stroke: FAINT, 'stroke-width': 2 });
      el('text', this.frame, { class: 'dv-sans', x: this.xa - 252, y: yOf(v) + 6, 'font-size': 17, fill: GREY, 'text-anchor': 'end' }, isSourceLanguage() ? formatNumber(v) : this.data[0]!.fmt.tick(v));
    }
    const ya0 = pairs[0]?.[0]?.year ?? '';
    const yb0 = pairs[0]?.[1]?.year ?? '';
    for (const [x, y] of [[this.xa, ya0], [this.xb, yb0]] as Array<[number, string]>) {
      el('line', this.frame, { x1: x, x2: x, y1: this.base, y2: this.base + 10, stroke: INK, 'stroke-width': 3 });
      el('text', this.frame, { class: 'dv-serif', x, y: this.base + 48, 'font-size': 28, fill: INK, 'text-anchor': 'middle' }, isolate(tr(y)));
    }
    pairs.forEach((pair, s) => {
      const [da, db] = pair;
      if (!da || !db) return;
      const color = s === 0 ? INK : ACCENT;
      const ya = yOf(da.value);
      const yb = yOf(db.value);
      const line = el('line', this.g, { x1: this.xa, y1: ya, x2: this.xb, y2: yb, stroke: color, 'stroke-width': 4, 'stroke-linecap': 'round' });
      const a = el('circle', this.g, { cx: this.xa, cy: ya, r: 0, fill: color });
      const b = el('circle', this.g, { cx: this.xb, cy: yb, r: 0, fill: color });
      this.series.push({ a, b, line, len: Math.hypot(this.xb - this.xa, yb - ya), ya, yb, color, la: ya + 14, lb: yb + 14 });
      this.figures.push(new Figure(this.g, 40, da.fmt, 'end', color).limit(this.xa - 24 - 50, da.fmt.num(da.value)));
      this.figures.push(new Figure(this.g, 40, db.fmt, 'start', color).limit(VIEW_W - 50 - (this.xb + 24), db.fmt.num(db.value)));
      if (pairs.length > 1) {
        const name = this.cfg.data[s]?.labels?.[da.key] ?? this.sets[s]?.name ?? '';
        const legend = label(this.g, CX, 214 + s * 32, 22, `— ${tr(name)}`, 'middle', color);
        fitLabel(legend, 1400);
        this.legend.push(legend);
      }
    });
    this.footClear(this.base + 56);
    // (two series: labels on the same side kept a line apart, around their middle)
    if (this.series.length === 2) {
      const [s0, s1] = this.series as [typeof this.series[0], typeof this.series[0]];
      for (const side of ['la', 'lb'] as const) {
        const gap = 58;
        if (Math.abs(s0[side] - s1[side]) < gap) {
          const mid = (s0[side] + s1[side]) / 2;
          const up = s0[side] <= s1[side] ? s0 : s1;
          const down = up === s0 ? s1 : s0;
          up[side] = mid - gap / 2;
          down[side] = mid + gap / 2;
        }
      }
    }
  }

  protected draw(inK: number, b: number, out: number): void {
    fade(this.frame, clamp01(inK * 1.6 - 0.6) * (1 - out));
    for (const l of this.legend) fade(l, clamp01(inK * 2 - 1) * (1 - out));
    const n = this.series.length;
    const lag = n > 1 ? 0.45 : 0;
    const d = 1 - lag * (n - 1);
    const shrink = 1 - easeInCubic(out);
    this.series.forEach((s, i) => {
      const raw = clamp01((b - i * lag) / d);
      if (raw > 0) this.env.cue(`line${i}`, 'stroke', 0.3);
      const pa = P.span(raw, 0, 0.22, easeOutCubic);
      const pl = P.span(raw, 0.22, 0.58);
      const pb = P.span(raw, 0.76, 0.24, easeOutCubic);
      s.a.setAttribute('r', (9 * pa * shrink).toFixed(2));
      s.b.setAttribute('r', (9 * pb * shrink).toFixed(2));
      P.draw(s.line, s.len, pl * shrink);
      const pair = this.data.filter((x) => x.dataset === this.cfg.data[i]!.dataset);
      this.figures[i * 2]!.set(counted(pair[0]!, 1), this.xa - 24, s.la, pa * (1 - clamp01(out * 2)));
      this.figures[i * 2 + 1]!.set(counted(pair[1]!, 1), this.xb + 24, s.lb, pb * (1 - clamp01(out * 2)));
    });
  }
}

/** One large figure counting up over a ruler whose ticks grow with it; then, where given, its change and an arrow. */
class KpiChart extends Chart {
  readonly thread: ThreadShape;
  private readonly ticks: SVGLineElement[] = [];
  private readonly change: { arrow: SVGPathElement; len: number; text: SVGTextElement } | null = null;
  private readonly y = 520;

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const x0 = 520;
    const x1 = 1080;
    this.thread = Shapes.hline(x0, x1, 580);
    for (let i = 0; i <= 40; i++) this.ticks.push(el('line', this.g, { x1: lerp(x0, x1, i / 40), x2: lerp(x0, x1, i / 40), y1: 580, y2: 580, stroke: INK, 'stroke-width': i % 10 === 0 ? 3 : 1.6 }));
    const datum = this.data[0]!;
    this.figures.push(new Figure(this.g, 150, datum.fmt).limit(1480, datum.fmt.num(datum.value)));
    const change = this.changeText();
    if (change) {
      const up = change.dir === 'up';
      const arrow = el('path', this.g, { d: up ? 'M654 706 L716 660 M694 660 L716 660 L716 682' : 'M654 660 L716 706 M694 706 L716 706 L716 684', fill: 'none', stroke: ACCENT, 'stroke-width': 4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
      const text = el('text', this.g, { class: 'dv-sans', x: 740, y: 696, 'font-size': 36, fill: ACCENT, 'text-anchor': 'start', opacity: 0 }, isolate(change.text));
      fitLabel(text, VIEW_W - 40 - 740);
      this.change = { arrow, len: 130, text };
    }
    this.footClear(change ? 712 : 590);
  }

  /** The change shown under the figure: a second dataset (mechElecExportChange2009), or 同比 in the dataset's note. */
  private changeText(): { text: string; dir: 'up' | 'down' } | null {
    const c = this.cfg.change;
    if (!c) return null;
    if (c === 'note') {
      const m = /同比(增长|下降)\s*([\d.]+)\s*%/.exec(this.sets[0]?.note ?? '');
      if (!m) return null;
      const up = m[1] === '增长';
      const value = `${up ? '+' : '−'}${formatQuantity(Number(m[2]), '%', m[2]!.split('.')[1]?.length ?? 0)}`;
      return { text: localize(up ? '同比增长 {value}' : '同比下降 {value}', { value }), dir: up ? 'up' : 'down' };
    }
    const d = this.data[1];
    return d ? { text: `${tr(d.label)} ${d.shown}`, dir: c } : null;
  }

  shown(): string[] {
    return [...super.shown(), ...(this.change ? [this.change.text.textContent ?? ''] : [])];
  }

  protected draw(inK: number, b: number, out: number, after: number): void {
    const datum = this.data[0]!;
    if (b > 0) this.env.cue('count', 'tick', 0.28);
    const k = P.settle(b);
    const shrink = 1 - easeInCubic(out);
    this.ticks.forEach((t, i) => {
      const h = (i % 10 === 0 ? 26 : 13) * clamp01(k * 40 - i + 1) * shrink;
      put(t, { y1: 580 - h, y2: 580 });
    });
    this.figures[0]!.set(counted(datum, k), CX, this.y, clamp01(b * 5) * (1 - clamp01(out * 2)));
    if (this.change) {
      const kc = P.span(after, 0.1, 0.9);
      if (after > 0.1) this.env.cue('change', 'snap', 0.28);
      P.draw(this.change.arrow, this.change.len, kc * (1 - out));
      fade(this.change.text, clamp01(kc * 1.4 - 0.3) * (1 - clamp01(out * 2)));
    }
  }
}

/** A train along a time scale, from one station to the other, the clock counting the minutes of that one train. */
class JourneyChart extends Chart {
  readonly thread: ThreadShape;
  private readonly x0 = 330;
  private readonly x1 = 1270;
  private readonly y = 590;
  private readonly xv: number;
  private readonly ride: SVGLineElement;
  private readonly train: SVGRectElement;
  private readonly frame: SVGGElement;
  private readonly to: SVGTextElement;
  private readonly toDot: SVGCircleElement;
  private readonly clock: SVGTextElement;
  private readonly exact: SVGTextElement | null;

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const datum = this.data[0]!;
    const S = this.cfg.scale ?? 60;
    const tick = this.cfg.tick ?? 15;
    const xOf = (m: number): number => lerp(this.x0, this.x1, m / S);
    this.xv = xOf(datum.value);
    this.thread = Shapes.hline(this.x0, this.x1, this.y);
    this.frame = el('g', this.g, { class: 'dv-frame', opacity: 0 });
    for (let m = 0; m <= S + 1e-9; m += tick) {
      el('line', this.frame, { x1: xOf(m), x2: xOf(m), y1: this.y, y2: this.y + 12, stroke: INK, 'stroke-width': 2 });
      const tickText = !isSourceLanguage() ? (m === 0 ? formatQuantity(0, '') : formatDuration(m, 'short')) : m === 0 ? '0' : m % 60 === 0 ? `${m / 60}小时` : m > 60 ? `${Math.floor(m / 60)}小时${m % 60}分` : `${m}分钟`;
      el('text', this.frame, { class: 'dv-sans', x: xOf(m), y: this.y + 44, 'font-size': 19, fill: GREY, 'text-anchor': 'middle' }, isolate(tickText));
    }
    el('circle', this.frame, { cx: this.x0, cy: this.y, r: 8, fill: INK });
    fitLabel(el('text', this.frame, { class: 'dv-sans', x: this.x0, y: this.y - 34, 'font-size': 28, fill: INK, 'text-anchor': 'middle' }, isolate(tr(this.cfg.from ?? ''))), 2 * (this.x0 - 30));
    this.ride = el('line', this.g, { x1: this.x0, y1: this.y, x2: this.x0, y2: this.y, stroke: INK, 'stroke-width': 10, 'stroke-linecap': 'round' });
    this.train = el('rect', this.g, { x: this.x0 - 30, y: this.y - 11, width: 60, height: 22, rx: 11, fill: ACCENT, opacity: 0 });
    this.toDot = el('circle', this.g, { cx: this.xv, cy: this.y, r: 0, fill: INK });
    this.to = label(this.g, this.xv, this.y - 34, 28, this.cfg.to ?? '', 'middle', INK);
    fitLabel(this.to, 2 * Math.min(this.xv - 30, VIEW_W - 30 - this.xv));
    this.clock = el('text', this.g, { class: 'dv-serif dv-figure', x: CX, y: 430, 'font-size': 120, fill: INK, 'text-anchor': 'middle', opacity: 0 });
    this.exact = datum.value >= 60 ? label(this.g, CX, 504, 26, isSourceLanguage() ? `${datum.text} ${datum.unit}` : datum.shown, 'middle', SOFT) : null;
    this.footClear(this.y + 52);
  }


  protected draw(inK: number, b: number, out: number): void {
    const datum = this.data[0]!;
    fade(this.frame, clamp01(inK * 1.6 - 0.6) * (1 - out));
    if (b > 0) this.env.cue('run', 'trainRoll', 0.2);
    const k = P.travel(b);
    const shrink = 1 - easeInCubic(out);
    const x = lerp(this.x0, this.xv, k);
    put(this.ride, { x2: lerp(this.x0, x, shrink) });
    put(this.train, { x: x - 30, opacity: clamp01(b * 6) * (1 - clamp01(out * 2.5)) });
    const arrived = clamp01((b - 0.97) / 0.03);
    this.toDot.setAttribute('r', (8 * arrived * shrink).toFixed(2));
    fade(this.to, arrived * (1 - out));
    writeDuration(this.clock, Math.round(datum.value * k));
    fade(this.clock, clamp01(b * 5) * (1 - clamp01(out * 2)));
    if (this.exact) fade(this.exact, arrived * (1 - clamp01(out * 2)));
  }

  shown(): string[] {
    return [this.clock.textContent ?? '', ...(this.exact ? [this.exact.textContent ?? ''] : [])];
  }
}

/** Two figures side by side, built one after the other: a change with its arrow, a share as a ring. */
class CardsChart extends Chart {
  readonly thread: ThreadShape;
  private readonly arrow: SVGPathElement;
  private readonly track: SVGCircleElement;
  private readonly arc: SVGCircleElement;
  private readonly names: SVGTextElement[] = [];
  private readonly C: number;
  private readonly rc = { x: 1060, y: 440, r: 150 };

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const { x, y, r } = this.rc;
    this.C = 2 * Math.PI * r;
    this.thread = Shapes.ring(x, y, r);
    const [change, share] = this.data;
    this.arrow = el('path', this.g, { d: 'M372 540 L438 474 M410 474 L438 474 L438 502', fill: 'none', stroke: ACCENT, 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    // (each card's figure and name within its half of the white)
    const room = x - 600 - 30;
    const changeFig = new Figure(this.g, 104, change?.fmt ?? '', 'middle', INK);
    this.figures.push(change ? changeFig.limit(room, change.fmt.num(change.value)) : changeFig);
    this.names.push(label(this.g, 600, 652, 23, change?.label ?? '', 'middle', SOFT));
    this.track = el('circle', this.g, { cx: x, cy: y, r, fill: 'none', stroke: TRACK, 'stroke-width': 0 });
    this.arc = el('circle', this.g, { cx: x, cy: y, r, fill: 'none', stroke: INK, 'stroke-width': 22, transform: `rotate(-90 ${x} ${y})`, 'stroke-dasharray': `0 ${this.C}` });
    const shareFig = new Figure(this.g, 76, share?.fmt ?? '');
    this.figures.push(share ? shareFig.limit(2 * (r - 11) - 30, share.fmt.num(share.value)) : shareFig);
    this.names.push(label(this.g, x, 652, 23, share?.label ?? '', 'middle', SOFT));
    let low = 660;
    for (const name of this.names) {
      const fit = fitLabel(name, room, { lines: 3 });
      low = Math.max(low, 660 + (fit.lines - 1) * fit.step);
    }
    this.footClear(low);
  }

  protected draw(inK: number, b: number, out: number): void {
    const [change, share] = this.data;
    if (!change || !share) return;
    const kc = P.span(b, 0, 0.42, P.settle);
    const ks = P.span(b, 0.5, 0.5, P.settle);
    if (b > 0) this.env.cue('change', 'tick', 0.28);
    if (b > 0.5) this.env.cue('ring', 'gather', 0.3);
    const o = 1 - clamp01(out * 2);
    this.figures[0]!.set(counted(change, kc), 600, 470 + 36, clamp01(b * 8) * o);
    P.draw(this.arrow, 160, P.span(b, 0.3, 0.2) * (1 - out));
    fade(this.names[0]!, clamp01(b * 6) * o);
    const width = 22 * easeInOutCubic(clamp01(inK * 2 - 1)) * (1 - easeInCubic(out));
    this.track.setAttribute('stroke-width', width.toFixed(2));
    const len = (share.value / 100) * this.C * ks * (1 - easeInCubic(clamp01(out * 1.4)));
    put(this.arc, { 'stroke-dasharray': `${len} ${this.C}`, 'stroke-width': Math.max(width, 0.01) });
    this.figures[1]!.set(counted(share, ks), this.rc.x, this.rc.y + 26, clamp01((b - 0.5) * 8) * o);
    fade(this.names[1]!, clamp01((b - 0.5) * 6) * o);
  }
}

/**
 * A line from the left that branches into a rail network, gathers back into one line and becomes a length scale:
 * the scale's highlighted length is the figure (the network itself is a picture, not data).
 */
class NetworkChart extends Chart {
  readonly thread: ThreadShape;
  private readonly x0 = 250;
  private readonly x1 = 1350;
  private readonly y = 600;
  private readonly branches: Array<{ path: SVGPathElement; len: number }> = [];
  private readonly scale: SVGGElement;
  private readonly fill: SVGLineElement;
  private readonly xv: number;

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const datum = this.data[0]!;
    const S = this.cfg.scale ?? 6;
    const xOf = (v: number): number => lerp(this.x0, this.x1, v / S);
    this.xv = xOf(datum.value);
    this.thread = Shapes.hline(this.x0, this.x1, this.y);
    const rnd = mulberry32(2025);
    for (let i = 0; i < 9; i++) {
      // rail-like: away from the line at 45°, along, across, along
      let x = lerp(this.x0 + 40, this.x1 - 260, rnd());
      let y = this.y;
      const dir = i % 2 ? -1 : 1;
      let d = `M${x.toFixed(1)} ${y}`;
      let len = 0;
      for (let s = 0; s < 4; s++) {
        const run = 60 + rnd() * 140;
        const rise = s % 2 === 0 ? (40 + rnd() * 110) * (dir < 0 || rnd() < 0.25 ? -1 : 1) * (i % 3 === 0 ? 1 : 1) : 0;
        x += run;
        y = Math.max(240, Math.min(720, y + rise));
        d += ` L${x.toFixed(1)} ${y.toFixed(1)}`;
        len += Math.hypot(run, rise);
      }
      this.branches.push({ path: el('path', this.g, { d, fill: 'none', stroke: INK, 'stroke-width': 2.2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', opacity: 0.85 }), len });
    }
    this.scale = el('g', this.g, { class: 'dv-frame', opacity: 0 });
    for (let v = 0; v <= S + 1e-9; v += 1) {
      el('line', this.scale, { x1: xOf(v), x2: xOf(v), y1: this.y, y2: this.y + 16, stroke: INK, 'stroke-width': 2 });
      el('text', this.scale, { class: 'dv-sans', x: xOf(v), y: this.y + 48, 'font-size': 19, fill: GREY, 'text-anchor': 'middle' }, isSourceLanguage() ? `${v}` : datum.fmt.tick(v));
    }
    el('text', this.scale, { class: 'dv-sans', x: this.x1, y: this.y + 82, 'font-size': 19, fill: GREY, 'text-anchor': 'end' }, isSourceLanguage() ? datum.unit : isolate(datum.fmt.after.trim()));
    this.fill = el('line', this.g, { x1: this.x0, y1: this.y, x2: this.x0, y2: this.y, stroke: INK, 'stroke-width': 12, 'stroke-linecap': 'butt' });
    this.figures.push(new Figure(this.g, 140, datum.fmt).limit(1440, datum.fmt.num(datum.value)));
    this.footClear(this.y + 90);
  }

  protected draw(inK: number, b: number, out: number): void {
    const datum = this.data[0]!;
    const reduced = this.env.reduced;
    // A: branch out (0–0.38); B: gather back (0.38–0.62); C: the scale and its length (0.62–1)
    const kA = reduced ? 0 : P.span(b, 0, 0.38);
    const kB = reduced ? 1 : P.span(b, 0.38, 0.24);
    const kC = P.span(b, reduced ? 0 : 0.62, reduced ? 1 : 0.38, P.settle);
    if (b > 0) this.env.cue('branch', 'stroke', 0.3);
    if (b > 0.38) this.env.cue('gather', 'join', 0.28);
    for (const br of this.branches) {
      // (drawn out from the line, then drawn back into it)
      P.draw(br.path, br.len, kA * (1 - kB));
    }
    fade(this.scale, kC * (1 - out));
    put(this.fill, { x2: lerp(this.x0, this.xv, kC * (1 - easeInCubic(out))) });
    this.figures[0]!.set(counted(datum, kC), CX, 452, clamp01((b - (reduced ? 0 : 0.6)) * 6) * (1 - clamp01(out * 2)));
  }
}

/** The time `min` read out as on a timetable into `text`: the numbers large, the units of time small. */
function writeDuration(text: SVGTextElement, min: number): void {
  text.textContent = '';
  for (const part of isolate(duration(min)).match(/\p{Nd}+|\P{Nd}+/gu) ?? []) el('tspan', text, /\p{Nd}/u.test(part) ? {} : { 'font-size': 40, fill: SOFT, class: 'dv-sans' }, part);
}

/** Ids of the clip paths of the charts (each unique in the page). */
let clipSerial = 0;

/** A little standing figure (a head and a body with arms and legs), its feet at (x, feet), 100 units tall. */
function person(parent: Element, x: number, feet: number, fill: string): void {
  el('circle', parent, { cx: x, cy: feet - 88, r: 12, fill });
  el('path', parent, {
    d: `M${x - 19} ${feet - 40}V${feet - 60}Q${x - 19} ${feet - 72} ${x - 7} ${feet - 72}H${x + 7}Q${x + 19} ${feet - 72} ${x + 19} ${feet - 60}V${feet - 40}H${x + 12}V${feet}H${x + 2}V${feet - 32}H${x - 2}V${feet}H${x - 12}V${feet - 40}Z`,
    fill,
  });
}

/**
 * A round glass of water filled to the share (1986: 入学率), the level where the water's area is that share of the
 * glass's; its surface ripples and leans as the pointer leans the glass. The figure in the middle turns white where
 * the water covers it.
 */
class LiquidChart extends Chart {
  readonly thread: ThreadShape;
  private readonly cx = CX;
  private readonly cy = 470;
  private readonly r = 190;
  private readonly inner: number;
  private readonly level: number;
  private readonly rim: SVGCircleElement;
  private readonly water: SVGPathElement;
  private readonly clip: SVGPathElement;
  private readonly light: Figure;

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const id = `dv-liquid-${++clipSerial}`;
    const R = (this.inner = this.r - 9);
    this.thread = Shapes.ring(this.cx, this.cy, this.r);
    const defs = el('defs', this.g);
    el('circle', el('clipPath', defs, { id: `${id}-glass` }), { cx: this.cx, cy: this.cy, r: R });
    this.clip = el('path', el('clipPath', defs, { id: `${id}-water` }), { d: '' });
    // (the glass with its water and its figure is one thing: pushed, it moves as one)
    const glass = el('g', this.g);
    this.water = el('path', el('g', glass, { 'clip-path': `url(#${id}-glass)` }), { d: '', fill: INK });
    this.rim = el('circle', glass, { cx: this.cx, cy: this.cy, r: this.r, fill: 'none', stroke: INK, 'stroke-width': 0 });
    const datum = this.data[0]!;
    const room = 2 * R - 44;
    this.figures.push(new Figure(glass, 100, datum.fmt).limit(room, datum.fmt.num(datum.value)));
    this.light = new Figure(el('g', glass, { 'clip-path': `url(#${id}-water)` }), 100, datum.fmt, 'middle', '#ffffff').limit(room, datum.fmt.num(datum.value));
    // (the height whose segment of the circle holds the share of its area)
    const share = clamp01(datum.value / 100);
    let lo = 0;
    let hi = 2 * R;
    for (let i = 0; i < 40; i++) {
      const h = (lo + hi) / 2;
      const area = R * R * Math.acos((R - h) / R) - (R - h) * Math.sqrt(Math.max(0, 2 * R * h - h * h));
      if (area / (Math.PI * R * R) < share) lo = h;
      else hi = h;
    }
    this.level = (lo + hi) / 2;
    this.footClear(this.cy + this.r + 17);
  }

  protected draw(inK: number, b: number, out: number, after: number): void {
    const datum = this.data[0]!;
    const R = this.inner;
    this.rim.setAttribute('stroke-width', (6 * easeInOutCubic(clamp01(inK * 2 - 1)) * (1 - easeInCubic(out))).toFixed(2));
    if (b > 0) this.env.cue('pour', 'gather', 0.3);
    const k = P.settle(b) * (1 - easeInCubic(clamp01(out * 1.3)));
    const t = after + this.timing[0] + this.timing[1];
    const lean = this.env.sway().x;
    const surface = this.cy + R - this.level * k;
    let d = '';
    if (k > 0.001) {
      const x0 = this.cx - R - 30;
      const x1 = this.cx + R + 30;
      for (let x = x0; x <= x1 + 0.1; x += 10) {
        const y = surface + Math.sin(x / 34 + t * 2.3) * 5 * Math.min(1, k * 4) + (x - this.cx) * lean * 0.14;
        d += `${x === x0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
      }
      d += `L${x1} ${this.cy + R + 30}L${x0} ${this.cy + R + 30}Z`;
    }
    this.water.setAttribute('d', d);
    this.clip.setAttribute('d', d);
    const o = clamp01(b * 4) * (1 - clamp01(out * 2));
    const shown = counted(datum, P.settle(b));
    this.figures[0]!.set(shown, this.cx, this.cy + 36, o);
    this.light.set(shown, this.cx, this.cy + 36, o);
  }
}

/**
 * Circles whose areas are the figures (1993: two incomes as two coins), side by side on a base line and grown in
 * turn; the first circle's outline is then drawn inside the last, to compare.
 */
class BubblesChart extends Chart {
  readonly thread: ThreadShape;
  private readonly base = 690;
  private readonly items: Array<{ circle: SVGCircleElement; r: number; x: number; name: SVGTextElement }> = [];
  private readonly ghost: SVGCircleElement | null = null;

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const n = this.data.length;
    const max = Math.max(...this.data.map((d) => d.value));
    const rs = this.data.map((d) => 180 * Math.sqrt(d.value / max));
    const gap = 150;
    const total = rs.reduce((a, r) => a + 2 * r, 0) + gap * (n - 1);
    let x = CX - total / 2;
    this.thread = Shapes.hline(CX - total / 2 - 90, CX + total / 2 + 90, this.base);
    let low = this.base + 54;
    this.data.forEach((datum, i) => {
      const r = rs[i]!;
      const cx = x + r;
      x += 2 * r + gap;
      const circle = el('circle', this.g, { cx, cy: this.base, r: 0, fill: i === n - 1 ? INK : SOFT });
      const room = 2 * r + gap - 30;
      const name = label(this.g, cx, this.base + 46, 25, datum.year && isTimeKey(datum.key) ? datum.year : datum.label, 'middle', INK);
      const fit = fitLabel(name, room, { lines: 2 });
      low = Math.max(low, this.base + 54 + (fit.lines - 1) * fit.step);
      this.items.push({ circle, r, x: cx, name });
      this.figures.push(new Figure(this.g, 52, datum.fmt).limit(room, datum.fmt.num(datum.value)));
    });
    const last = this.items[n - 1];
    if (n > 1 && last) this.ghost = el('circle', this.g, { cx: last.x, cy: this.base - rs[0]!, r: rs[0]!, fill: 'none', stroke: '#ffffff', 'stroke-width': 2.5, 'stroke-dasharray': '7 7', opacity: 0 });
    this.footClear(low);
  }

  protected draw(inK: number, b: number, out: number): void {
    const n = this.items.length;
    const lag = n > 1 ? 0.5 / (n - 1) : 0;
    const d = 1 - lag * (n - 1);
    const shrink = 1 - easeInCubic(out);
    this.items.forEach((it, i) => {
      const raw = clamp01((b - i * lag) / d);
      if (raw > 0) this.env.cue(`coin${i}`, 'gather', 0.3);
      const k = P.settle(raw);
      // (the area grows with the figure: the radius with its square root)
      const r = it.r * Math.sqrt(k) * shrink;
      put(it.circle, { r: Math.max(0, r), cy: this.base - r });
      fade(it.name, clamp01(raw * 4) * (1 - out));
      this.figures[i]!.set(counted(this.data[i]!, k), it.x, this.base - 2 * r - 22, clamp01(raw * 5) * (1 - clamp01(out * 2)));
    });
    if (this.ghost) fade(this.ghost, P.span(b, 0.86, 0.14) * (1 - clamp01(out * 3)) * 0.9);
  }
}

/**
 * Points on a real time axis (the years as far apart as they were, a tick for every year), joined by a line drawn
 * from year to year, the ground under it shaded as it goes; each figure over its point (1993 → 1995 → 1996).
 */
class LineChart extends Chart {
  readonly thread: ThreadShape;
  private readonly base = 640;
  private readonly x0 = 420;
  private readonly x1 = 1180;
  private readonly pts: Pt[];
  private readonly cum: number[] = [0];
  private readonly total: number;
  private readonly line: SVGPathElement;
  private readonly shade: SVGPathElement;
  private readonly cut: SVGRectElement;
  private readonly points: SVGCircleElement[] = [];
  private readonly years: SVGTextElement[] = [];
  private readonly frame: SVGGElement;

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const id = `dv-line-${++clipSerial}`;
    const yrs = this.data.map((d) => Number.parseInt(d.year, 10) || 0);
    const y0 = Math.min(...yrs);
    const y1 = Math.max(...yrs);
    const xOf = (y: number): number => (y1 > y0 ? lerp(this.x0, this.x1, (y - y0) / (y1 - y0)) : CX);
    const { max, step } = niceScale(Math.max(...this.data.map((d) => d.value)), this.data[0]!.unit);
    const yOf = (v: number): number => this.base - (v / max) * 330;
    this.thread = Shapes.hline(this.x0 - 90, this.x1 + 90, this.base);
    this.frame = el('g', this.g, { class: 'dv-frame', opacity: 0 });
    for (let v = step; v <= max + 1e-9; v += step) {
      el('line', this.frame, { x1: this.x0 - 90, x2: this.x1 + 90, y1: yOf(v), y2: yOf(v), stroke: FAINT, 'stroke-width': 2 });
      el('text', this.frame, { class: 'dv-sans', x: this.x0 - 102, y: yOf(v) + 6, 'font-size': 17, fill: GREY, 'text-anchor': 'end' }, this.data[0]!.fmt.tick(v));
    }
    // (a tick for every year on the axis, those without a figure too)
    for (let y = y0; y <= y1; y++) el('line', this.frame, { x1: xOf(y), x2: xOf(y), y1: this.base, y2: this.base + 10, stroke: INK, 'stroke-width': 2 });
    this.pts = this.data.map((d, i) => [xOf(yrs[i]!), yOf(d.value)] as Pt);
    for (let i = 1; i < this.pts.length; i++) this.cum.push(this.cum[i - 1]! + Math.hypot(this.pts[i]![0] - this.pts[i - 1]![0], this.pts[i]![1] - this.pts[i - 1]![1]));
    this.total = this.cum[this.cum.length - 1]!;
    const dLine = this.pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('');
    this.cut = el('rect', el('clipPath', el('defs', this.g), { id: `${id}-cut` }), { x: this.x0 - 10, y: 0, width: 0, height: VIEW_H });
    const first = this.pts[0]!;
    const last = this.pts[this.pts.length - 1]!;
    this.shade = el('path', this.g, { d: `${dLine}L${last[0]} ${this.base}L${first[0]} ${this.base}Z`, fill: ACCENT, opacity: 0, 'clip-path': `url(#${id}-cut)` });
    this.line = el('path', this.g, { d: dLine, fill: 'none', stroke: INK, 'stroke-width': 4, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' });
    // (each figure within the room to its neighbours)
    const gaps = this.pts.slice(1).map((p, i) => p[0] - this.pts[i]![0]);
    const room = Math.max(160, Math.min(320, ...gaps) - 20);
    this.data.forEach((datum, i) => {
      const [x, y] = this.pts[i]!;
      this.points.push(el('circle', this.g, { cx: x, cy: y, r: 0, fill: INK }));
      const year = label(this.g, x, this.base + 46, 27, datum.year, 'middle', INK, 'dv-serif');
      fitLabel(year, room);
      this.years.push(year);
      this.figures.push(new Figure(this.g, 44, datum.fmt).limit(room, datum.fmt.num(datum.value)));
    });
    this.footClear(this.base + 56);
  }

  protected draw(inK: number, b: number, out: number): void {
    fade(this.frame, clamp01(inK * 1.6 - 0.6) * (1 - out));
    for (const y of this.years) fade(y, clamp01(inK * 2 - 1) * (1 - out));
    if (b > 0) this.env.cue('line', 'stroke', 0.3);
    const k = P.span(b, 0, 0.92);
    const shrink = 1 - easeInCubic(out);
    const drawn = this.total * k * shrink;
    P.draw(this.line, this.total, k * shrink);
    // (the shade reaches as far as the line has come)
    let head = this.pts[0]![0];
    for (let i = 1; i < this.pts.length; i++) {
      const a = this.cum[i - 1]!;
      const c = this.cum[i]!;
      if (drawn >= c) head = this.pts[i]![0];
      else {
        if (drawn > a) head = lerp(this.pts[i - 1]![0], this.pts[i]![0], (drawn - a) / Math.max(1e-6, c - a));
        break;
      }
    }
    this.cut.setAttribute('width', Math.max(0, head - (this.x0 - 10)).toFixed(1));
    this.shade.setAttribute('opacity', (0.1 * clamp01(k * 3) * shrink).toFixed(3));
    this.data.forEach((datum, i) => {
      const p = b > 0 ? clamp01((drawn - this.cum[i]! + 24) / 24) : 0;
      if (p > 0) this.env.cue(`pt${i}`, 'tick', 0.22);
      const [x, y] = this.pts[i]!;
      this.points[i]!.setAttribute('r', Math.max(0, 9 * easeOutBack(p, 2) * shrink).toFixed(2));
      this.figures[i]!.set(counted(datum, 1), x, y - 28, p * (1 - clamp01(out * 2)));
    });
  }
}

/** A dial over half a circle (1995: 升学率): its arc filling from the left to the share, the needle swinging past it and settling there. */
class GaugeChart extends Chart {
  readonly thread: ThreadShape;
  private readonly cx = CX;
  private readonly cy = 600;
  private readonly r = 290;
  private readonly len: number;
  private readonly track: SVGPathElement;
  private readonly fill: SVGPathElement;
  private readonly scale: SVGGElement;
  private readonly needle: SVGLineElement;
  private readonly hub: SVGCircleElement;

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const { cx, cy, r } = this;
    const arc = `M${cx - r} ${cy}A${r} ${r} 0 0 1 ${cx + r} ${cy}`;
    this.len = Math.PI * r;
    this.thread = Shapes.arc(cx, cy, r, Math.PI, 2 * Math.PI);
    const dial = el('g', this.g);
    this.track = el('path', dial, { d: arc, fill: 'none', stroke: TRACK, 'stroke-width': 0 });
    this.fill = el('path', dial, { d: arc, fill: 'none', stroke: INK, 'stroke-width': 34, 'stroke-dasharray': `0 ${this.len + 1}` });
    this.scale = el('g', dial, { opacity: 0 });
    const datum = this.data[0]!;
    for (const v of [0, 25, 50, 75, 100]) {
      const a = Math.PI + (v / 100) * Math.PI;
      const c = Math.cos(a);
      const s = Math.sin(a);
      el('line', this.scale, { x1: cx + c * (r + 24), y1: cy + s * (r + 24), x2: cx + c * (r + 38), y2: cy + s * (r + 38), stroke: INK, 'stroke-width': 3 });
      el('text', this.scale, { class: 'dv-sans', x: cx + c * (r + 62), y: cy + s * (r + 62) + 7, 'font-size': 19, fill: GREY, 'text-anchor': v === 50 ? 'middle' : v < 50 ? 'end' : 'start' }, isolate(datum.fmt.tick(v)));
    }
    this.needle = el('line', dial, { x1: cx, y1: cy, x2: cx - r + 52, y2: cy, stroke: INK, 'stroke-width': 6, 'stroke-linecap': 'round', opacity: 0 });
    this.hub = el('circle', dial, { cx, cy, r: 0, fill: ACCENT });
    this.figures.push(new Figure(this.g, 96, datum.fmt).limit(2 * r - 60, datum.fmt.num(datum.value)));
    this.footClear(cy + 120);
  }

  protected draw(inK: number, b: number, out: number): void {
    const datum = this.data[0]!;
    const { cx, cy, r } = this;
    const show = easeInOutCubic(clamp01(inK * 2 - 1)) * (1 - easeInCubic(out));
    this.track.setAttribute('stroke-width', (34 * show).toFixed(2));
    fade(this.scale, show);
    if (b > 0) this.env.cue('sweep', 'stroke', 0.3);
    const share = clamp01(datum.value / 100);
    const k = P.settle(b);
    put(this.fill, { 'stroke-dasharray': `${this.len * share * k * (1 - easeInCubic(clamp01(out * 1.4)))} ${this.len + 1}`, 'stroke-width': Math.max(34 * show, 0.01) });
    // (the needle swings a little past the share and settles back on it)
    const a = Math.PI * (1 + share * (b < 1 ? easeOutBack(b, 1.6) : 1));
    put(this.needle, { x2: cx + Math.cos(a) * (r - 52), y2: cy + Math.sin(a) * (r - 52), opacity: clamp01(b * 6) * (1 - out) });
    this.hub.setAttribute('r', (14 * clamp01(b * 6) * (1 - easeInCubic(out))).toFixed(2));
    this.figures[0]!.set(counted(datum, k), cx, cy + 112, clamp01(b * 5) * (1 - clamp01(out * 2)));
  }
}

/**
 * Little figures in rows, each a fixed number of people (2002: the graduates, walking in one after another); the last
 * inked only as far as it is counted. They walk on out to the right as the chart goes.
 */
class IconsChart extends Chart {
  readonly thread: ThreadShape;
  private readonly icons: SVGGElement[] = [];
  private readonly legend: SVGTextElement;
  private readonly count: number;
  private readonly figY: number;

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const datum = this.data[0]!;
    this.count = datum.value / (this.cfg.per ?? 10);
    const n = Math.max(1, Math.ceil(this.count - 1e-9));
    const cols = Math.min(14, n);
    const rows = Math.ceil(n / cols);
    const stepX = 64;
    const stepY = 122;
    const x0 = CX - ((cols - 1) * stepX) / 2;
    const bottom = 650;
    this.thread = Shapes.hline(x0 - 80, x0 + (cols - 1) * stepX + 80, bottom);
    const id = `dv-icons-${++clipSerial}`;
    for (let j = 0; j < n; j++) {
      const x = x0 + (j % cols) * stepX;
      const feet = bottom - (rows - 1 - Math.floor(j / cols)) * stepY;
      const part = Math.min(1, this.count - j);
      const g = el('g', this.g, { opacity: 0 });
      if (part < 1) {
        // (grey where it is not counted, ink as far as it is)
        person(g, x, feet, TRACK);
        el('rect', el('clipPath', el('defs', g), { id: `${id}-part` }), { x: x - 22, y: feet - 104, width: 44 * part, height: 108 });
        person(el('g', g, { 'clip-path': `url(#${id}-part)` }), x, feet, INK);
      } else person(g, x, feet, INK);
      this.icons.push(g);
    }
    this.figY = bottom - (rows - 1) * stepY - 100 - 44;
    this.figures.push(new Figure(this.g, 96, datum.fmt).limit(1400, datum.fmt.num(datum.value)));
    this.legend = label(this.g, CX, bottom + 52, 22, this.cfg.legend ?? '', 'middle', GREY);
    fitLabel(this.legend, 1400);
    this.footClear(bottom + 60);
  }

  protected draw(inK: number, b: number, out: number): void {
    const datum = this.data[0]!;
    const n = this.icons.length;
    if (b > 0) this.env.cue('walk', 'unitIn', 0.3);
    const lit = P.span(b, 0, 0.9) * n;
    const leave = easeInCubic(out);
    this.icons.forEach((g, j) => {
      const e = easeOutCubic(clamp01(lit - j));
      // (each walks in a little from the left and stands; at the end they walk on out to the right)
      put(g, { opacity: e * (1 - leave), transform: `translate(${((1 - e) * -26 + leave * 44).toFixed(1)} 0)` });
    });
    this.figures[0]!.set(counted(datum, Math.min(1, lit / Math.max(1e-6, this.count))), CX, this.figY, clamp01(b * 5) * (1 - clamp01(out * 2)));
    fade(this.legend, clamp01(inK * 2 - 1) * (1 - out));
  }
}

/**
 * Two years of each series on one scale (2006 → 2016: villages with street lights, with cement roads): the first year
 * a ring, the second a dot, the change the bar drawn between them.
 */
class DumbbellChart extends Chart {
  readonly thread: ThreadShape;
  private readonly x0 = 430;
  private readonly L = 800;
  private readonly axisY = 690;
  private readonly rows: Array<{ y: number; xa: number; xb: number; track: SVGLineElement; bar: SVGLineElement; ring: SVGCircleElement; dot: SVGCircleElement; name: SVGTextElement; da: Datum; db: Datum }> = [];
  private readonly frame: SVGGElement;
  private readonly key: SVGGElement;

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const pairs = this.cfg.data.map((ref) => this.data.filter((d) => d.dataset === ref.dataset));
    const { max, step } = niceScale(Math.max(...this.data.map((d) => d.value)), this.data[0]!.unit);
    const xOf = (v: number): number => this.x0 + (v / max) * this.L;
    this.thread = Shapes.hline(this.x0, this.x0 + this.L, this.axisY);
    this.frame = el('g', this.g, { class: 'dv-frame', opacity: 0 });
    for (let v = 0; v <= max + 1e-9; v += step) {
      el('line', this.frame, { x1: xOf(v), x2: xOf(v), y1: 300, y2: this.axisY, stroke: FAINT, 'stroke-width': 2 });
      el('line', this.frame, { x1: xOf(v), x2: xOf(v), y1: this.axisY, y2: this.axisY + 10, stroke: INK, 'stroke-width': 2 });
      el('text', this.frame, { class: 'dv-sans', x: xOf(v), y: this.axisY + 38, 'font-size': 17, fill: GREY, 'text-anchor': 'middle' }, isolate(this.data[0]!.fmt.tick(v)));
    }
    const n = pairs.length;
    pairs.forEach((pair, s) => {
      const [da, db] = pair;
      if (!da || !db) return;
      const y = n > 1 ? 400 + s * (190 / (n - 1)) : 500;
      const xa = xOf(da.value);
      const xb = xOf(db.value);
      const track = el('line', this.g, { x1: this.x0, x2: this.x0, y1: y, y2: y, stroke: TRACK, 'stroke-width': 6, 'stroke-linecap': 'round' });
      const bar = el('line', this.g, { x1: xa, x2: xa, y1: y, y2: y, stroke: INK, 'stroke-width': 12, 'stroke-linecap': 'round' });
      const ring = el('circle', this.g, { cx: xa, cy: y, r: 0, fill: '#ffffff', stroke: SOFT, 'stroke-width': 4 });
      const dot = el('circle', this.g, { cx: xb, cy: y, r: 0, fill: INK });
      const name = label(this.g, this.x0, y - 46, 25, this.cfg.data[s]?.labels?.[da.key] ?? this.sets[s]?.name ?? '', 'start', SOFT);
      fitLabel(name, this.L, { lines: 2, up: true });
      this.rows.push({ y, xa, xb, track, bar, ring, dot, name, da, db });
      const left = Math.min(xa, xb);
      const right = Math.max(xa, xb);
      this.figures.push(new Figure(this.g, 36, da.fmt, xa <= xb ? 'end' : 'start', SOFT).limit(xa <= xb ? left - 26 - 40 : VIEW_W - 40 - (right + 26), da.fmt.num(da.value)));
      this.figures.push(new Figure(this.g, 44, db.fmt, xa <= xb ? 'start' : 'end', INK).limit(xa <= xb ? VIEW_W - 40 - (right + 26) : left - 26 - 40, db.fmt.num(db.value)));
    });
    // the key: a ring for the first year, a dot for the second
    const ya = pairs[0]?.[0]?.year ?? '';
    const yb = pairs[0]?.[1]?.year ?? '';
    this.key = el('g', this.g, { opacity: 0 });
    const kx = this.x0 + this.L;
    const ky = 282;
    const wb = textWidth(tr(yb), 24, 'dv-serif');
    const wa = textWidth(tr(ya), 24, 'dv-serif');
    el('circle', this.key, { cx: kx - wb - 26, cy: ky - 8, r: 9, fill: INK });
    el('text', this.key, { class: 'dv-serif', x: kx, y: ky, 'font-size': 24, fill: INK, 'text-anchor': 'end' }, isolate(tr(yb)));
    el('circle', this.key, { cx: kx - wb - 26 - 46 - wa - 26, cy: ky - 8, r: 9, fill: '#ffffff', stroke: SOFT, 'stroke-width': 3.5 });
    el('text', this.key, { class: 'dv-serif', x: kx - wb - 26 - 46, y: ky, 'font-size': 24, fill: SOFT, 'text-anchor': 'end' }, isolate(tr(ya)));
    this.footClear(this.axisY + 46);
  }

  protected draw(inK: number, b: number, out: number): void {
    fade(this.frame, clamp01(inK * 1.6 - 0.6) * (1 - out));
    fade(this.key, clamp01(inK * 2 - 1) * (1 - out));
    const n = this.rows.length;
    const lag = n > 1 ? 0.3 / (n - 1) : 0;
    const d = 1 - lag * (n - 1);
    const shrink = 1 - easeInCubic(out);
    this.rows.forEach((row, i) => {
      const raw = clamp01((b - i * lag) / d);
      if (raw > 0) this.env.cue(`row${i}`, 'stroke', 0.3);
      const pt = P.span(raw, 0, 0.3);
      const pa = P.span(raw, 0.15, 0.2, easeOutCubic);
      const pl = P.span(raw, 0.32, 0.46);
      const pb = P.span(raw, 0.74, 0.26, easeOutCubic);
      put(row.track, { x2: this.x0 + this.L * pt * shrink });
      put(row.bar, { x2: lerp(row.xa, row.xb, pl * shrink) });
      row.ring.setAttribute('r', (13 * pa * shrink).toFixed(2));
      row.dot.setAttribute('r', (14 * pb * shrink).toFixed(2));
      fade(row.name, clamp01(inK * 2 - 0.8) * (1 - out));
      const up = row.xa <= row.xb;
      this.figures[i * 2]!.set(counted(row.da, 1), row.xa + (up ? -26 : 26), row.y + 13, pa * (1 - clamp01(out * 2)));
      this.figures[i * 2 + 1]!.set(counted(row.db, 1), row.xb + (up ? 26 : -26), row.y + 15, pb * (1 - clamp01(out * 2)));
    });
  }
}

/**
 * Concentric arcs, one for each year, sweeping clockwise from the top to their shares, the later year outside
 * (2015 → 2020: 城镇化率); in the middle each year with its figure.
 */
class RadialChart extends Chart {
  readonly thread: ThreadShape;
  private readonly cx = CX;
  private readonly cy = 480;
  private readonly arcs: Array<{ track: SVGCircleElement; arc: SVGCircleElement; C: number; datum: Datum; year: SVGTextElement; figY: number }> = [];

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const n = this.data.length;
    const outer = 230;
    const gap = 56;
    const innerR = outer - (n - 1) * gap - 15;
    this.thread = Shapes.ring(this.cx, this.cy, outer);
    const top = this.cy - 85 - ((n - 2) * 112) / 2;
    this.data.forEach((datum, i) => {
      const r = outer - (n - 1 - i) * gap;
      const C = 2 * Math.PI * r;
      const latest = i === n - 1;
      const color = latest ? INK : SOFT;
      const track = el('circle', this.g, { cx: this.cx, cy: this.cy, r, fill: 'none', stroke: TRACK, 'stroke-width': 0 });
      const arc = el('circle', this.g, { cx: this.cx, cy: this.cy, r, fill: 'none', stroke: color, 'stroke-width': 30, transform: `rotate(-90 ${this.cx} ${this.cy})`, 'stroke-dasharray': `0 ${C}` });
      const yy = top + i * 112;
      const year = label(this.g, this.cx, yy, 22, datum.year, 'middle', latest ? INK : GREY, 'dv-serif');
      fitLabel(year, 2 * innerR - 60);
      this.arcs.push({ track, arc, C, datum, year, figY: yy + (latest ? 72 : 58) });
      this.figures.push(new Figure(this.g, latest ? 56 : 42, datum.fmt, 'middle', color).limit(2 * innerR - 70, datum.fmt.num(datum.value)));
    });
    this.footClear(this.cy + outer + 17);
  }

  protected draw(inK: number, b: number, out: number): void {
    const show = easeInOutCubic(clamp01(inK * 2 - 1)) * (1 - easeInCubic(out));
    const n = this.arcs.length;
    const lag = n > 1 ? 0.35 / (n - 1) : 0;
    const d = 1 - lag * (n - 1);
    this.arcs.forEach((a, i) => {
      a.track.setAttribute('stroke-width', (30 * show).toFixed(2));
      const raw = clamp01((b - i * lag) / d);
      if (raw > 0) this.env.cue(`arc${i}`, 'gather', 0.28);
      const k = P.settle(raw);
      put(a.arc, { 'stroke-dasharray': `${clamp01(a.datum.value / 100) * a.C * k * (1 - easeInCubic(clamp01(out * 1.4)))} ${a.C}`, 'stroke-width': Math.max(30 * show, 0.01) });
      fade(a.year, clamp01(raw * 4) * (1 - out));
      this.figures[i]!.set(counted(a.datum, k), this.cx, a.figY, clamp01(raw * 5) * (1 - clamp01(out * 2)));
    });
  }
}

/** A station's split-flap board (2025: 旅客发送量): every digit spins through the numbers and stops on the figure in its turn. */
class FlipChart extends Chart {
  readonly thread: ThreadShape;
  private readonly cells: Array<{ flap: SVGGElement; text: SVGTextElement; digit: boolean; final: string; stop: number; mid: number }> = [];
  private readonly glyphs: string[];
  private readonly board: SVGRectElement;
  private readonly unit: SVGTextElement;

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const datum = this.data[0]!;
    const chars = [...datum.fmt.num(datum.value).replace(/[\u2066-\u2069\u200e\u200f\u061c]/g, '')];
    this.glyphs = Array.from({ length: 10 }, (_, d) => localNumber(d));
    const isDigit = (c: string): boolean => /\p{Nd}/u.test(c);
    const TW = 112;
    const TH = 168;
    const SW = 46;
    const GAP = 12;
    const PAD = 22;
    const widths = chars.map((c) => (isDigit(c) ? TW : SW));
    const bw = widths.reduce((a, w) => a + w, 0) + GAP * (chars.length - 1) + 2 * PAD;
    const bh = TH + 2 * PAD;
    const bx = CX - bw / 2;
    const by = 470 - bh / 2;
    this.thread = Shapes.hline(bx - 60, bx + bw + 60, by + bh + 16);
    const panel = el('g', this.g);
    this.board = el('rect', panel, { x: bx, y: by, width: bw, height: bh, rx: 16, fill: '#262626', opacity: 0 });
    const digits = chars.filter(isDigit).length;
    let x = bx + PAD;
    let j = 0;
    const mid = by + PAD + TH / 2;
    chars.forEach((c, i) => {
      const w = widths[i]!;
      const digit = isDigit(c);
      const flap = el('g', panel, { opacity: 0 });
      if (digit) {
        el('rect', flap, { x, y: by + PAD, width: w, height: TH, rx: 10, fill: '#121212' });
        el('line', flap, { x1: x, x2: x + w, y1: mid, y2: mid, stroke: '#3a3a3a', 'stroke-width': 3 });
      }
      const text = el('text', flap, { class: 'dv-serif dv-figure', x: x + w / 2, y: mid + 46, 'font-size': 132, fill: '#f4f1ea', 'text-anchor': 'middle' }, c);
      // (each digit stops in its turn, left to right)
      this.cells.push({ flap, text, digit, final: c, stop: digit ? 0.32 + 0.6 * (digits > 1 ? j / (digits - 1) : 1) : 0, mid });
      if (digit) j++;
      x += w + GAP;
    });
    this.unit = el('text', this.g, { class: 'dv-sans', x: CX, y: by + bh + 70, 'font-size': 34, fill: SOFT, 'text-anchor': 'middle', opacity: 0 }, isolate(`${datum.fmt.before}${datum.fmt.after}`.trim()));
    fitLabel(this.unit, 1400);
    this.footClear(by + bh + 80);
  }

  protected draw(inK: number, b: number, out: number, after: number): void {
    const show = easeInOutCubic(clamp01(inK * 2 - 1)) * (1 - easeInCubic(out));
    fade(this.board, show);
    const t = after + this.timing[1];
    if (b > 0) this.env.cue('flip', 'tick', 0.26);
    this.cells.forEach((c, i) => {
      fade(c.flap, show);
      if (!c.digit) return;
      if (b >= c.stop || out > 0) {
        if (b > 0) this.env.cue(`stop${i}`, 'snap', 0.16);
        c.text.textContent = c.final;
        c.text.removeAttribute('transform');
        return;
      }
      // spinning: a new digit every 70 ms, each folding down from the top
      const f = b > 0 ? t / 0.07 + i * 3 : 0;
      c.text.textContent = this.glyphs[((Math.floor(f) % 10) + 10) % 10]!;
      const fold = b > 0 ? 0.72 + 0.28 * (f - Math.floor(f)) : 1;
      c.text.setAttribute('transform', `translate(0 ${c.mid}) scale(1 ${fold.toFixed(3)}) translate(0 ${-c.mid})`);
    });
    fade(this.unit, clamp01((b - 0.85) * 6) * (1 - clamp01(out * 2)));
  }

  shown(): string[] {
    return [`${this.cells.map((c) => c.text.textContent ?? '').join('')} ${this.unit.textContent ?? ''}`];
  }
}

/**
 * A clock face for the minutes of one train (2020: 合肥南—杭州东, the first train): the minute hand runs them round and
 * round with the hour hand, the minutes into the hour shaded, a dot under the face for every full hour; beside it the
 * time read out over the two stations.
 */
class ClockChart extends Chart {
  readonly thread: ThreadShape;
  private readonly fx = CX - 290;
  private readonly fy = 470;
  private readonly r = 200;
  private readonly face: SVGCircleElement;
  private readonly ticks: SVGGElement;
  private readonly sector: SVGPathElement;
  private readonly minute: SVGLineElement;
  private readonly hour: SVGLineElement;
  private readonly hub: SVGCircleElement;
  private readonly laps: SVGCircleElement[] = [];
  private readonly clock: SVGTextElement;
  private readonly exact: SVGTextElement | null;
  private readonly route: SVGGElement;

  constructor(...args: ConstructorParameters<typeof Chart>) {
    super(...args);
    const datum = this.data[0]!;
    const { fx, fy, r } = this;
    this.thread = Shapes.ring(fx, fy, r);
    const dial = el('g', this.g);
    this.face = el('circle', dial, { cx: fx, cy: fy, r, fill: 'none', stroke: INK, 'stroke-width': 0 });
    this.ticks = el('g', dial, { opacity: 0 });
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * Math.PI * 2 - Math.PI / 2;
      const long = i % 5 === 0;
      const r0 = r - (long ? 30 : 16);
      el('line', this.ticks, { x1: fx + Math.cos(a) * r0, y1: fy + Math.sin(a) * r0, x2: fx + Math.cos(a) * (r - 7), y2: fy + Math.sin(a) * (r - 7), stroke: long ? INK : GREY, 'stroke-width': long ? 4 : 2 });
    }
    this.sector = el('path', dial, { d: '', fill: ACCENT, opacity: 0 });
    this.hour = el('line', dial, { x1: fx, y1: fy, x2: fx, y2: fy, stroke: INK, 'stroke-width': 11, 'stroke-linecap': 'round', opacity: 0 });
    this.minute = el('line', dial, { x1: fx, y1: fy, x2: fx, y2: fy, stroke: INK, 'stroke-width': 6, 'stroke-linecap': 'round', opacity: 0 });
    this.hub = el('circle', dial, { cx: fx, cy: fy, r: 0, fill: ACCENT });
    const hours = Math.floor(datum.value / 60);
    for (let i = 0; i < hours; i++) this.laps.push(el('circle', dial, { cx: fx - ((hours - 1) * 28) / 2 + i * 28, cy: fy + r + 42, r: 0, fill: INK }));
    const rx = CX + 20;
    this.clock = el('text', this.g, { class: 'dv-serif dv-figure', x: rx, y: 460, 'font-size': 110, fill: INK, 'text-anchor': 'start', opacity: 0 });
    this.exact = datum.value >= 60 ? label(this.g, rx, 520, 26, isSourceLanguage() ? `${datum.text} ${datum.unit}` : datum.shown, 'start', SOFT) : null;
    // the stations, a line between them
    this.route = el('g', this.g, { opacity: 0 });
    const from = tr(this.cfg.from ?? '');
    const to = tr(this.cfg.to ?? '');
    const wf = textWidth(from, 26, 'dv-sans');
    const wt = textWidth(to, 26, 'dv-sans');
    const x2 = Math.min(VIEW_W - 40, rx + Math.max(wf + wt + 170, 500));
    el('text', this.route, { class: 'dv-sans', x: rx, y: 612, 'font-size': 26, fill: INK, 'text-anchor': 'start' }, isolate(from));
    el('text', this.route, { class: 'dv-sans', x: x2, y: 612, 'font-size': 26, fill: INK, 'text-anchor': 'end' }, isolate(to));
    const la = rx + wf + 20;
    const lb = x2 - wt - 20;
    el('line', this.route, { x1: la, x2: lb, y1: 603, y2: 603, stroke: INK, 'stroke-width': 3 });
    el('circle', this.route, { cx: la, cy: 603, r: 6, fill: INK });
    el('circle', this.route, { cx: lb, cy: 603, r: 6, fill: INK });
    this.footClear(fy + r + 56);
  }

  protected draw(inK: number, b: number, out: number): void {
    const datum = this.data[0]!;
    const { fx, fy, r } = this;
    const show = easeInOutCubic(clamp01(inK * 2 - 1)) * (1 - easeInCubic(out));
    this.face.setAttribute('stroke-width', (5 * show).toFixed(2));
    fade(this.ticks, show);
    fade(this.route, show);
    if (b > 0) this.env.cue('run', 'trainRoll', 0.2);
    const m = datum.value * P.travel(b);
    const o = clamp01(b * 6) * (1 - clamp01(out * 2));
    const am = (m / 60) * Math.PI * 2 - Math.PI / 2;
    const ah = (m / 720) * Math.PI * 2 - Math.PI / 2;
    put(this.minute, { x2: fx + Math.cos(am) * (r - 40), y2: fy + Math.sin(am) * (r - 40), opacity: o });
    put(this.hour, { x2: fx + Math.cos(ah) * r * 0.52, y2: fy + Math.sin(ah) * r * 0.52, opacity: o });
    this.hub.setAttribute('r', (12 * o).toFixed(2));
    // (the minutes into the hour, a sector from twelve o'clock)
    const into = m % 60;
    const a1 = (into / 60) * Math.PI * 2 - Math.PI / 2;
    const R2 = r - 34;
    this.sector.setAttribute('d', into > 0.05 && o > 0 ? `M${fx} ${fy}L${fx} ${fy - R2}A${R2} ${R2} 0 ${into > 30 ? 1 : 0} 1 ${(fx + Math.cos(a1) * R2).toFixed(1)} ${(fy + Math.sin(a1) * R2).toFixed(1)}Z` : '');
    this.sector.setAttribute('opacity', (0.16 * o).toFixed(3));
    this.laps.forEach((dot, i) => {
      const p = clamp01((m - (i + 1) * 60) / 4);
      if (p > 0) this.env.cue(`lap${i}`, 'snap', 0.2);
      dot.setAttribute('r', (8 * easeOutCubic(p) * (1 - easeInCubic(out))).toFixed(2));
    });
    writeDuration(this.clock, Math.round(m));
    fade(this.clock, clamp01(b * 5) * (1 - clamp01(out * 2)));
    if (this.exact) fade(this.exact, clamp01((b - 0.97) / 0.03) * (1 - clamp01(out * 2)));
  }

  shown(): string[] {
    return [this.clock.textContent ?? '', ...(this.exact ? [this.exact.textContent ?? ''] : [])];
  }
}

function createChart(kind: FinaleChartKind, ...args: ConstructorParameters<typeof Chart>): Chart {
  switch (kind) {
    case 'columns': return new ColumnsChart(...args);
    case 'dots': return new DotsChart(...args);
    case 'ring': return new RingChart(...args);
    case 'grid':
    case 'area': return new GridChart(...args);
    case 'bars':
    case 'nested':
    case 'stack':
    case 'growth': return new BarsChart(...args);
    case 'slope': return new SlopeChart(...args);
    case 'kpi': return new KpiChart(...args);
    case 'journey': return new JourneyChart(...args);
    case 'cards': return new CardsChart(...args);
    case 'network': return new NetworkChart(...args);
    case 'liquid': return new LiquidChart(...args);
    case 'bubbles': return new BubblesChart(...args);
    case 'line': return new LineChart(...args);
    case 'gauge': return new GaugeChart(...args);
    case 'icons': return new IconsChart(...args);
    case 'dumbbell': return new DumbbellChart(...args);
    case 'radial': return new RadialChart(...args);
    case 'flip': return new FlipChart(...args);
    case 'clock': return new ClockChart(...args);
  }
}

/** Keys that are a time themselves ("1986", "2025年末", "2026年1—8月", "2015—2016"). */
function isTimeKey(key: string): boolean {
  return /^\d{4}/.test(key);
}

/** A scene's figures from statistics.json (entries naming a missing dataset or key are left out; the config check reports them). */
export function sceneData(scene: FinaleSceneConfig, stats: StatisticsConfig): { data: Datum[]; sets: DatasetConfig[] } {
  const data: Datum[] = [];
  const sets: DatasetConfig[] = [];
  for (const ref of scene.data) {
    const ds = stats.datasets[ref.dataset];
    if (!ds) continue;
    sets.push(ds);
    for (const key of ref.keys) {
      const value = ds.values[key];
      if (typeof value !== 'number') continue;
      const decimals = decimalsOf(value, ref.digits);
      const unit = ds.unit ?? '';
      const fmt = quantityFormat(value, unit, decimals);
      data.push({
        dataset: ref.dataset,
        key,
        value,
        unit,
        label: ref.labels?.[key] ?? (isTimeKey(key) ? ds.name : key),
        year: ref.years?.[key] ?? (isTimeKey(key) ? key : ref.year ?? scene.year ?? ''),
        decimals,
        text: value.toFixed(decimals),
        fmt,
        shown: `${fmt.before}${fmt.num(value)}${fmt.after}`,
      });
    }
  }
  return { data, sets };
}

// ---- the sequence ---------------------------------------------------------------------------------------------

/** The end of the figures: the thread breaks into dots drifting out to the edges, gathers at the centre, is gone. */
const OUTRO: [drift: number, gather: number, vanish: number] = [2.6, 2.4, 0.9];

/** The pointer at rest (less motion, or none yet). */
const STILL = { x: 0, y: 0, here: 0 } as const;
/** How far the charts drift with the pointer (chart units at the window's edge), and the motes behind them the other way. */
const DRIFT: Pt = [16, 10];
const MOTE_DRIFT: Pt = [-11, -7];
/** Motes of dust over the white: how many, and how near the pointer pushes them aside (chart units). */
const MOTES = 70;
const MOTE_REACH = 240;

/**
 * The charts in the order of the journey, back to back on the thread, then the outro. `update` advances it with the
 * game clock; `seek` / `replay` for the editor.
 */
export class EndingDataSequence {
  readonly root: HTMLDivElement;
  private readonly svg: SVGSVGElement;
  private readonly layer: SVGGElement;
  private readonly thread: ChartMorphTransition;
  /** Motes of dust drifting over the white (behind everything), giving way to the pointer. */
  private readonly motes: SVGGElement;
  private readonly moteDots: Array<{ c: SVGCircleElement; u: number; v: number; vx: number; vy: number; ph: number }> = [];
  /** The pointer's lean this frame (read once per picture). */
  private sway: { readonly x: number; readonly y: number; readonly here: number } = STILL;
  /** Clicks on the white in the last moments (chart units, real seconds), with what each did to the chart then shown. */
  private readonly ripples: SVGGElement;
  private readonly pokes: Array<{ x: number; y: number; t0: number; chart: Chart | null; kicks: Kick[]; rings: SVGCircleElement[]; dot: SVGCircleElement }> = [];
  private charts: Chart[] = [];
  private starts: number[] = [];
  private total = 0;
  private current = -1;
  private readonly fired = new Set<string>();
  t = 0;
  /** Less motion (a player's setting): the thread fades between charts instead of moving, the network does not branch. */
  reduced = false;
  onSound: ((name: string, gain: number) => void) | null = null;

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'data-stage';
    this.root.dataset.combosUiRegion = 'text';
    this.root.dataset.combosUiId = 'ending-data';
    this.root.dataset.combosUiCritical = 'false';
    parent.appendChild(this.root);
    this.svg = document.createElementNS(NS, 'svg');
    put(this.svg, { viewBox: `0 0 ${VIEW_W} ${VIEW_H}`, preserveAspectRatio: 'xMidYMid meet' });
    this.root.appendChild(this.svg);
    this.motes = el('g', this.svg, { class: 'dv-motes', opacity: 0 });
    const rnd = mulberry32(1986);
    for (let i = 0; i < MOTES; i++) {
      this.moteDots.push({ c: el('circle', this.motes, { r: 1.3 + rnd() * 2.1, fill: '#c9c2b6' }), u: rnd(), v: rnd(), vx: 3 + rnd() * 7, vy: 5 + rnd() * 9, ph: rnd() * Math.PI * 2 });
    }
    this.ripples = el('g', this.svg, { class: 'dv-ripples' });
    this.thread = new ChartMorphTransition(this.svg);
    // (a click or a tap anywhere on the white while the figures play; the skip button keeps its own)
    window.addEventListener('pointerdown', (e) => {
      if (!this.playing || (e.pointerType === 'mouse' && e.button !== 0) || !e.isPrimary) return;
      if ((e.target as Element | null)?.closest?.('.ending-skip')) return;
      const m = this.svg.getScreenCTM();
      if (!m) return;
      const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
      this.poke(p.x, p.y);
    }, { capture: true, passive: true });
    this.layer = el('g', this.svg, {});
    // (the ripples over everything: a click on a dark column or the glass shows its ring too)
    this.svg.appendChild(this.ripples);
    this.thread.hide();
  }

  build(cfg: FinaleConfig, stats: StatisticsConfig): void {
    this.layer.textContent = '';
    this.charts = [];
    this.starts = [];
    const env: ChartEnv = { reduced: this.reduced, cue: (id, sound, gain) => this.cue(id, sound, gain), sway: () => this.sway };
    const pace = cfg.pace ?? 1;
    let at = 0;
    cfg.scenes.forEach((scene, i) => {
      // (a chart switched off in the console is left out)
      if (scene.enabled === false) return;
      const { data, sets } = sceneData(scene, stats);
      if (!data.length) return;
      const chart = createChart(scene.chart, this.layer, scene, data, sets, pace, { ...env, cue: (id, sound, gain) => this.cue(`${i}:${id}`, sound, gain) });
      chart.collectMarks();
      this.charts.push(chart);
      this.starts.push(at);
      at += chart.duration;
    });
    this.total = at + (OUTRO[0] + OUTRO[1] + OUTRO[2]) * pace;
    this.t = 0;
    this.current = -1;
    this.fired.clear();
    this.root.style.visibility = 'hidden';
    this.thread.hide();
  }

  /** Seconds from the first chart to the empty white. */
  get duration(): number {
    return this.total;
  }

  /** No chart to play (all of them switched off). */
  get empty(): boolean {
    return this.charts.length === 0;
  }

  get playing(): boolean {
    return this.root.style.visibility === 'visible';
  }

  begin(): void {
    this.root.style.visibility = 'visible';
    this.seek(0);
  }

  /** Returns true once the last dot is gone. */
  update(dt: number): boolean {
    if (!this.playing) return false;
    this.t = Math.min(this.total, this.t + dt);
    this.render();
    return this.t >= this.total;
  }

  /** Go to `t` seconds (the editor's scrub; a replay is seek(0)). Sounds behind the new time are not played again. */
  seek(t: number): void {
    const back = t < this.t;
    this.t = Math.max(0, Math.min(this.total, t));
    if (back) this.fired.clear();
    this.mute = true;
    this.render();
    this.mute = false;
  }

  finish(): void {
    this.seek(this.total);
  }

  clear(): void {
    this.layer.textContent = '';
    this.charts = [];
    this.starts = [];
    this.total = 0;
    this.root.style.visibility = 'hidden';
    this.thread.hide();
    this.motes.setAttribute('opacity', '0');
    while (this.pokes.length) this.dropPoke(0);
  }

  /**
   * A click at (x, y) on the white (chart units): a ripple goes out from it; unless with less motion, the chart on
   * screen is pushed (see Chart.kicks), the thread waves and the motes are blown aside, for POKE_LIFE seconds.
   */
  poke(x: number, y: number): void {
    while (this.pokes.length >= 8) this.dropPoke(0);
    const rings = [0, 1].map((j) => el('circle', this.ripples, { cx: x, cy: y, r: 0, fill: 'none', stroke: j ? INK : ACCENT, 'stroke-width': 2, opacity: 0 }));
    const dot = el('circle', this.ripples, { cx: x, cy: y, r: 0, fill: ACCENT });
    const chart = this.current >= 0 ? this.charts[this.current] ?? null : null;
    const kicks = chart && !this.reduced ? chart.kicks(x - this.sway.x * DRIFT[0], y - this.sway.y * DRIFT[1]) : [];
    this.pokes.push({ x, y, t0: performance.now() / 1000, chart, kicks, rings, dot });
    this.onSound?.(kicks.some((k) => k.bounce) ? 'tick' : 'snap', 0.2);
  }

  private dropPoke(i: number): void {
    const p = this.pokes[i];
    if (!p) return;
    for (const ring of p.rings) ring.remove();
    p.dot.remove();
    this.pokes.splice(i, 1);
  }

  /** The ripples of the clicks now, and what is pushed: the chart on screen, the thread (waves). */
  private drawPokes(chart: Chart | null, ox: number, oy: number): void {
    const now = performance.now() / 1000;
    for (let i = this.pokes.length - 1; i >= 0; i--) if (now - this.pokes[i]!.t0 > POKE_LIFE) this.dropPoke(i);
    for (const p of this.pokes) {
      const a = now - p.t0;
      p.rings.forEach((ring, j) => {
        const q = clamp01((a - j * 0.14) / 1.25);
        put(ring, { r: 14 + easeOutCubic(q) * 420, opacity: q > 0 && q < 1 ? (1 - q) * (j ? 0.22 : 0.4) : 0, 'stroke-width': 0.6 + (1 - q) * 2.6 });
      });
      p.dot.setAttribute('r', (9 * Math.sin(clamp01(a / 0.45) * Math.PI)).toFixed(2));
    }
    if (chart) chart.shake(this.pokes.filter((p) => p.chart === chart).map((p) => ({ age: now - p.t0, kicks: p.kicks })));
    this.thread.waves = this.reduced ? [] : this.pokes.map((p) => ({ x: p.x - ox, y: p.y - oy, age: now - p.t0 }));
  }

  /** For the checks: each chart's kind, figures as read from the data, and as shown at the end of its build. */
  probe(): Array<{ chart: string; node: string; start: number; builtAt: number; duration: number; data: Array<{ dataset: string; key: string; text: string; num: string; unit: string }>; shown: string[] }> {
    const keep = this.t;
    const out = this.charts.map((c, i) => {
      this.seek(this.starts[i]! + c.builtAt + c.timing[2] * 0.5);
      return { chart: c.cfg.chart, node: c.cfg.node, start: this.starts[i]!, builtAt: c.builtAt, duration: c.duration, data: c.data.map((d) => ({ dataset: d.dataset, key: d.key, text: d.text, num: d.fmt.num(d.value), unit: d.unit })), shown: c.shown() };
    });
    this.seek(keep);
    return out;
  }

  /** Where each chart starts (seconds), for the editor and the checks. */
  get timeline(): number[] {
    return [...this.starts];
  }

  private mute = false;

  private cue(id: string, sound: string, gain: number): void {
    if (this.fired.has(id)) return;
    this.fired.add(id);
    if (!this.mute) this.onSound?.(sound, gain);
  }

  /** The pointer in chart units (the white is the whole window, the charts fitted into it whole). */
  private pointerAt(sway: { x: number; y: number; here: number }): { x: number; y: number; here: number } {
    const w = this.root.clientWidth || window.innerWidth;
    const h = this.root.clientHeight || window.innerHeight;
    const scale = Math.min(w / VIEW_W, h / VIEW_H) || 1;
    return { x: CX + (sway.x * w) / (2 * scale), y: VIEW_H / 2 + (sway.y * h) / (2 * scale), here: sway.here };
  }

  /** The motes at `t`: drifting slowly up and across the white (a function of time), pushed aside near the pointer. */
  private drawMotes(t: number, p: { x: number; y: number; here: number }): void {
    const o = 0.55 * clamp01(t / 2) * (1 - clamp01((t - (this.total - 2.2)) / 2));
    this.motes.setAttribute('opacity', o.toFixed(3));
    const [mx, my] = MOTE_DRIFT;
    this.motes.setAttribute('transform', `translate(${(this.sway.x * mx).toFixed(2)} ${(this.sway.y * my).toFixed(2)})`);
    if (o <= 0.001) return;
    const W = VIEW_W + 80;
    const H = VIEW_H + 80;
    const now = performance.now() / 1000;
    // (the pointer in the motes' own frame)
    const px = p.x - this.sway.x * mx;
    const py = p.y - this.sway.y * my;
    for (const m of this.moteDots) {
      let x = ((((m.u * W + m.vx * t + 16 * Math.sin(t * 0.4 + m.ph)) % W) + W) % W) - 40;
      let y = ((((m.v * H - m.vy * t) % H) + H) % H) - 40;
      if (p.here > 0.01) {
        const dx = x - px;
        const dy = y - py;
        const d = Math.hypot(dx, dy);
        if (d < MOTE_REACH && d > 0.01) {
          const f = (1 - d / MOTE_REACH) ** 2 * 64 * p.here;
          x += (dx / d) * f;
          y += (dy / d) * f;
        }
      }
      if (!this.reduced) {
        for (const k of this.pokes) {
          // (a click blows the motes near it outward; they drift back)
          const a = now - k.t0;
          const dx = x - (k.x - this.sway.x * mx);
          const dy = y - (k.y - this.sway.y * my);
          const d = Math.hypot(dx, dy) || 1;
          const f = 150 * Math.exp(-((d / 300) ** 2)) * (1 - Math.exp(-a * 12)) * Math.exp(-a * 1.7);
          x += (dx / d) * f;
          y += (dy / d) * f;
        }
      }
      put(m.c, { cx: x, cy: y });
    }
  }

  private render(): void {
    const t = this.t;
    // The white follows the pointer a little: the charts (with their thread) drift, their words less, the motes the
    // other way; the thread bends toward it.
    this.sway = this.reduced ? STILL : pointerSway.read();
    const ox = this.sway.x * DRIFT[0];
    const oy = this.sway.y * DRIFT[1];
    this.layer.setAttribute('transform', `translate(${ox.toFixed(2)} ${oy.toFixed(2)})`);
    this.thread.offset(ox, oy);
    const p = this.pointerAt(this.sway);
    this.drawMotes(t, p);
    this.thread.pull.x = p.x - ox;
    this.thread.pull.y = p.y - oy;
    this.thread.pull.s = p.here;
    let i = this.charts.length - 1;
    while (i > 0 && this.starts[i]! > t) i--;
    const outroAt = this.charts.length ? this.starts[this.charts.length - 1]! + this.charts[this.charts.length - 1]!.duration : 0;
    const inOutro = t >= outroAt;
    const show = inOutro ? -1 : i;
    if (show !== this.current) {
      this.charts.forEach((c, j) => {
        c.g.setAttribute('display', j === show ? 'inline' : 'none');
        if (j !== show) c.shake([]);
      });
      this.current = show;
    }
    if (!this.charts.length) return;
    if (inOutro) {
      const pace = (this.total - outroAt) / (OUTRO[0] + OUTRO[1] + OUTRO[2]);
      const [drift, gather, vanish] = OUTRO.map((v) => v * pace) as [number, number, number];
      const local = t - outroAt;
      const last = this.charts[this.charts.length - 1]!.thread;
      const edge = Shapes.scatter(7);
      const centre = Shapes.point(CX, VIEW_H / 2);
      if (local > 0) this.cue('outro', 'dissolve', 0.3);
      this.drawPokes(null, ox, oy);
      if (this.reduced) {
        this.thread.show(last, last, 1, 1 - clamp01(local / (drift + gather + vanish)));
      } else if (local < drift) {
        this.thread.show(last, edge, local / drift, 1, false, 0.08);
      } else {
        const k = clamp01((local - drift) / gather);
        // (gathering: the dots shrink to the centre and the last of them fades)
        this.thread.show(edge, { ...centre, dots: 0.7 }, k, 1 - clamp01((local - drift - gather) / vanish), false, 0.06);
      }
      return;
    }
    const chart = this.charts[i]!;
    const local = t - this.starts[i]!;
    const prev = i > 0 ? this.charts[i - 1]!.thread : Shapes.point(CX, VIEW_H / 2);
    const enter = chart.timing[0];
    // (the thread carrying a chart only leans toward the pointer; between two charts it follows it more)
    if (local >= enter) this.thread.pull.s *= 0.25;
    if (local < enter) this.thread.show(prev, chart.thread, local / enter, 1, this.reduced);
    else this.thread.show(chart.thread, chart.thread, 1, 1);
    chart.lean(ox, oy);
    chart.render(local);
    this.drawPokes(chart, ox, oy);
  }
}
