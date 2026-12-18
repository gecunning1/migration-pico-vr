import { TITLE_MARK } from './titleMarkData';

/**
 * The title mark 「迁徙」 (V15.6): two characters standing apart, the same size, each drawn with a few long thin lines
 * (a round dot for the 丶 of 辶) that start and end where the standard forms have them, after the creator's reference (a
 * hand-drawn display face; see tools/title/title_lines.py). White on the dark of space
 * (`tone`: `light`), ink on the white of the end (`dark`). An inline SVG: crisp at any size, coloured by CSS. `draw`: the
 * strokes are written in one after another in their order, the dots landing in their turn (shown at once when the
 * player asks for less motion). `float`: each character drifts a little with the mouse, the second further than the
 * first, as if they stood at different depths (the main menu).
 */
export type TitleTone = 'light' | 'dark';

const SVG = 'http://www.w3.org/2000/svg';

/** How far each character drifts with the mouse at the edge of the window: mark units across and down, degrees. */
const DRIFT = [
  { x: 18, y: 11, turn: -1.2 },
  { x: 30, y: 18, turn: 1.6 },
] as const;

function node<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent?: Element): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  parent?.appendChild(e);
  return e;
}

/** `label`: the name it reads as (without one the mark is decoration, the name given in text beside it). */
export function createTitleMark(opts: { tone: TitleTone; label?: string; draw?: boolean; float?: boolean }): SVGSVGElement {
  const [, , w, h] = TITLE_MARK.viewBox;
  const svg = node('svg', {
    class: `title-mark tone-${opts.tone}${opts.draw ? ' drawing' : ''}`,
    viewBox: TITLE_MARK.viewBox.join(' '),
    ...(opts.label ? { role: 'img', 'aria-label': opts.label } : { 'aria-hidden': 'true' }),
    focusable: 'false',
  });
  svg.style.aspectRatio = `${w} / ${h}`;
  // (`--i`: the place in the writing order; every path is one unit long, so a dash of 1 draws it in)
  let order = 0;
  const chars = TITLE_MARK.chars.map((items) => {
    const char = node('g', { class: 'tm-char' }, svg);
    const lines = node('g', { class: 'tm-lines', 'stroke-width': TITLE_MARK.stroke }, char);
    for (const item of items) {
      if ('d' in item) node('path', { class: 'tm-line', d: item.d, pathLength: 1, style: `--i:${order++}` }, lines);
      else node('circle', { class: 'tm-dot', cx: item.dot[0], cy: item.dot[1], r: item.dot[2], style: `--i:${order++}` }, char);
    }
    return char;
  });
  if (opts.float) floatWithPointer(svg, chars);
  return svg;
}

/**
 * The characters drift toward the mouse (eased, a little behind it) while the mark is on the page; still for touch and
 * for players who ask for less motion.
 */
function floatWithPointer(svg: SVGSVGElement, chars: SVGGElement[]): void {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const target = { x: 0, y: 0 };
  const now = { x: 0, y: 0 };
  let frame = 0;
  let last = 0;
  const move = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    target.x = Math.max(-1, Math.min(1, (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1));
    target.y = Math.max(-1, Math.min(1, (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1));
    if (!frame) {
      last = performance.now();
      frame = requestAnimationFrame(step);
    }
  };
  const step = (t: number) => {
    frame = 0;
    if (!svg.isConnected) {
      window.removeEventListener('pointermove', move, true);
      return;
    }
    const k = 1 - Math.exp(-Math.min(0.1, (t - last) / 1000) * 3.2);
    last = t;
    now.x += (target.x - now.x) * k;
    now.y += (target.y - now.y) * k;
    chars.forEach((g, i) => {
      const d = DRIFT[i] ?? DRIFT[DRIFT.length - 1]!;
      g.style.transform = `translate(${(now.x * d.x).toFixed(2)}px, ${(now.y * d.y).toFixed(2)}px) rotate(${(now.x * d.turn).toFixed(3)}deg)`;
    });
    if (Math.abs(target.x - now.x) + Math.abs(target.y - now.y) > 0.002) frame = requestAnimationFrame(step);
  };
  window.addEventListener('pointermove', move, { capture: true, passive: true });
}

/**
 * The words under the mark: the years of the journey in Chinese (the mark is the name), elsewhere the name in the
 * player's language, so the drawn characters are understood.
 */
export function titleSubline(localizedTitle: string, sourceTitle: string, lang: string): string {
  if (lang === 'zh-CN' || lang === 'zh-TW' || localizedTitle === sourceTitle) return '1986 — 2026';
  return localizedTitle;
}
