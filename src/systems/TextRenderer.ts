import * as THREE from 'three';
import type { TextStyle } from '../core/Config';
import { currentInfo, currentLanguage, tr } from '../i18n';
import type { LanguageInfo } from '../i18n/languages';

interface StyleDef {
  fontPx: number;
  weight: number;
  color: string;
  shadow: string | null;
  shadowBlur: number;
  bg: string | null;
  padX: number;
  padY: number;
  lineHeight: number;
  radius: number;
  defaultChars: number;
}

// Every style is set in the language's literary serif (LifeSerif for Chinese and English).
const STYLES: Record<TextStyle, StyleDef> = {
  narrative: { fontPx: 76, weight: 600, color: '#fffaf0', shadow: 'rgba(48,30,18,0.62)', shadowBlur: 16, bg: null, padX: 30, padY: 24, lineHeight: 1.42, radius: 0, defaultChars: 13 },
  guide: { fontPx: 60, weight: 500, color: '#fff3dc', shadow: 'rgba(48,30,18,0.55)', shadowBlur: 12, bg: null, padX: 26, padY: 20, lineHeight: 1.4, radius: 0, defaultChars: 16 },
  title: { fontPx: 120, weight: 700, color: '#fffaf0', shadow: 'rgba(40,24,14,0.6)', shadowBlur: 22, bg: null, padX: 40, padY: 30, lineHeight: 1.3, radius: 0, defaultChars: 10 },
  year: { fontPx: 150, weight: 700, color: '#fff6e6', shadow: 'rgba(40,24,14,0.55)', shadowBlur: 26, bg: null, padX: 40, padY: 30, lineHeight: 1.2, radius: 0, defaultChars: 8 },
  label: { fontPx: 72, weight: 700, color: '#fffdf6', shadow: 'rgba(30,22,40,0.7)', shadowBlur: 14, bg: null, padX: 24, padY: 18, lineHeight: 1.3, radius: 0, defaultChars: 12 },
  sign: { fontPx: 96, weight: 700, color: '#fff7e8', shadow: null, shadowBlur: 0, bg: '#b8473a', padX: 36, padY: 20, lineHeight: 1.25, radius: 14, defaultChars: 8 },
  // A person speaking (V18): dark words in a cream speech bubble with a tail pointing down at the speaker — read as a
  // voice in the scene, not as the narrator's line.
  bubble: { fontPx: 72, weight: 600, color: '#3a2a20', shadow: null, shadowBlur: 0, bg: '#fff8ea', padX: 38, padY: 24, lineHeight: 1.32, radius: 40, defaultChars: 10 },
};

/** Room under a speech bubble's box for its tail (px of the texture). */
const BUBBLE_TAIL = 34;

function drawBubble(ctx: CanvasRenderingContext2D, w: number, h: number, r: number, fill: string): void {
  const x = 4;
  const y = 4;
  const bw = w - 8;
  const bh = h - 8 - BUBBLE_TAIL;
  const cx = w * 0.5;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + bw, y, x + bw, y + bh, r);
  ctx.arcTo(x + bw, y + bh, cx + 30, y + bh, r);
  // the tail, a little to the left of the middle, down toward the one speaking
  ctx.lineTo(cx + 16, y + bh);
  ctx.lineTo(cx - 6, y + bh + BUBBLE_TAIL);
  ctx.lineTo(cx - 20, y + bh);
  ctx.arcTo(x, y + bh, x, y, r);
  ctx.arcTo(x, y, x + bw, y, r);
  ctx.closePath();
  ctx.shadowColor = 'rgba(40, 26, 16, 0.35)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 3;
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.lineWidth = 5;
  ctx.strokeStyle = 'rgba(92, 64, 44, 0.55)';
  ctx.stroke();
}

const OPENING_PUNCT = new Set([...'，。、！？；：”’）》」』…—,.!?;:)']);

/** Split into display lines: CJK characters wrap individually, ASCII runs stay whole, punctuation never starts a line. */
export function wrapText(text: string, maxChars: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split('\n')) {
    const tokens = paragraph.match(/[A-Za-z0-9.%+\-/:]+|\s+|./gu) ?? [];
    let line = '';
    let width = 0;
    for (const token of tokens) {
      const w = /^[\x00-\x7f]+$/.test(token) ? token.length * 0.55 : [...token].length;
      if (width + w > maxChars && line.trim().length > 0 && !OPENING_PUNCT.has(token)) {
        out.push(line.trimEnd());
        line = token.trimStart();
        width = /^\s+$/.test(token) ? 0 : w;
      } else {
        line += token;
        width += w;
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

let segmenter: { lang: string; seg: Intl.Segmenter | null } | null = null;

/** The pieces a line may break between: words with their following space; Thai words found by the browser. */
function breakUnits(paragraph: string, info: LanguageInfo): string[] {
  if (info.wrap === 'segment') {
    if (!segmenter || segmenter.lang !== info.intl) {
      segmenter = { lang: info.intl, seg: typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(info.intl, { granularity: 'word' }) : null };
    }
    if (segmenter.seg) return [...segmenter.seg.segment(paragraph)].map((s) => s.segment);
    return [...paragraph];
  }
  return paragraph.match(/\S+\s*|\s+/gu) ?? [];
}

let measureCtx: CanvasRenderingContext2D | null = null;

function measurer(font: string, dir: 'ltr' | 'rtl'): CanvasRenderingContext2D {
  if (!measureCtx) {
    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');
    measureCtx = ctx;
  }
  if (measureCtx.font !== font) measureCtx.font = font;
  measureCtx.direction = dir;
  return measureCtx;
}

/** Greedy lines no wider than `budget` px (a single word longer than that keeps its own line). */
function greedy(units: string[], budget: number, ctx: CanvasRenderingContext2D): string[] {
  const lines: string[] = [];
  let line = '';
  for (const unit of units) {
    const next = line + unit;
    if (line.trim() && ctx.measureText(next.trimEnd()).width > budget) {
      lines.push(line.trimEnd());
      line = unit.trimStart();
    } else {
      line = next;
    }
  }
  if (line.trim() || lines.length === 0) lines.push(line.trimEnd());
  return lines;
}

/**
 * Lines of a text in a language written with spaces (or Thai): measured in the font, at most `maxChars` Chinese
 * characters wide times the language's `widen`, then evened out — the same number of lines, as narrow as they go.
 */
function measuredLines(text: string, maxChars: number, font: string, fontPx: number, info: LanguageInfo): string[] {
  const ctx = measurer(font, info.dir);
  const budget = maxChars * fontPx * info.widen;
  const out: string[] = [];
  for (const paragraph of text.split('\n')) {
    const units = breakUnits(paragraph, info);
    let lines = greedy(units, budget, ctx);
    if (lines.length > 1) {
      let lo = budget * 0.4;
      let hi = budget;
      for (let i = 0; i < 9; i++) {
        const mid = (lo + hi) / 2;
        if (greedy(units, mid, ctx).length > lines.length) lo = mid;
        else hi = mid;
      }
      lines = greedy(units, hi, ctx);
    }
    out.push(...lines);
  }
  return out;
}

export interface TextTexture {
  texture: THREE.CanvasTexture;
  aspect: number;
  lines: number;
  /** Canvas height in font-size units, so world height = emHeight * size. */
  emHeight: number;
  /** The text as drawn (in the current language). */
  text: string;
  /** Cache key to release it by (it holds whatever the language is by then). */
  key: string;
}

interface CacheEntry extends TextTexture {
  refs: number;
}

const cache = new Map<string, CacheEntry>();
let maxAnisotropy = 4;

export function setTextAnisotropy(value: number): void {
  maxAnisotropy = Math.max(1, Math.min(8, value));
}

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export interface TextTextureOptions {
  style?: TextStyle;
  maxChars?: number;
  color?: string;
  bg?: string;
}

function cacheKey(text: string, o: TextTextureOptions): string {
  return `${currentLanguage()}|${o.style ?? 'narrative'}|${o.maxChars ?? ''}|${o.color ?? ''}|${o.bg ?? ''}|${text}`;
}

function fontOf(style: StyleDef, info: LanguageInfo): string {
  return `${style.weight} ${style.fontPx}px ${info.serif}`;
}

/** The display lines of `shown` (already translated) in the current language. */
function linesOf(shown: string, options: TextTextureOptions): string[] {
  const style = STYLES[options.style ?? 'narrative'];
  const maxChars = options.maxChars ?? style.defaultChars;
  const info = currentInfo();
  if (info.wrap === 'cjk') return wrapText(shown, maxChars);
  return measuredLines(shown, maxChars, fontOf(style, info), style.fontPx, info);
}

/** How many lines `text` (the Chinese original) takes in the current language. */
export function textLineCount(text: string, options: TextTextureOptions = {}): number {
  return linesOf(tr(text), options).length;
}

/** Width of the widest line of `text` (the Chinese original) in the current language, in font sizes (em). */
export function textWidthEm(text: string, options: TextTextureOptions = {}): number {
  const style = STYLES[options.style ?? 'narrative'];
  const info = currentInfo();
  const ctx = measurer(fontOf(style, info), info.dir);
  let widest = 0;
  for (const line of linesOf(tr(text), options)) widest = Math.max(widest, ctx.measureText(line).width);
  return widest / style.fontPx;
}

/**
 * Create (or reuse) a canvas texture for a text block — `text` is the Chinese original, drawn in the current
 * language. Release it with `releaseTextKey(tex.key)` when done.
 */
export function acquireTextTexture(text: string, options: TextTextureOptions = {}): TextTexture {
  const key = cacheKey(text, options);
  const hit = cache.get(key);
  if (hit) {
    hit.refs++;
    return hit;
  }
  const info = currentInfo();
  const shown = tr(text);
  const style = STYLES[options.style ?? 'narrative'];
  // A board laid out for Chinese written top to bottom (one character a line: door couplets, a school's name) takes
  // a language of letters turned on its side, read from the top like a book's spine.
  const vertical = (options.maxChars ?? style.defaultChars) <= 1 && info.wrap !== 'cjk';
  const lines = vertical ? measuredLines(shown, 9, fontOf(style, info), style.fontPx, info) : linesOf(shown, options);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  const font = fontOf(style, info);
  ctx.font = font;
  ctx.direction = info.dir;
  let maxWidth = 1;
  for (const line of lines) maxWidth = Math.max(maxWidth, ctx.measureText(line).width);
  const lineH = style.fontPx * style.lineHeight;
  const bubble = (options.style ?? 'narrative') === 'bubble';
  const width = Math.min(2048, Math.ceil(maxWidth + style.padX * 2));
  const height = Math.min(2048, Math.ceil(lines.length * lineH + style.padY * 2 + (bubble ? BUBBLE_TAIL : 0)));
  canvas.width = vertical ? height : width;
  canvas.height = vertical ? width : height;
  if (vertical) {
    ctx.translate(height, 0);
    ctx.rotate(Math.PI / 2);
  }
  ctx.font = font;
  ctx.direction = info.dir;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  const bg = options.bg ?? style.bg;
  if (bubble) {
    drawBubble(ctx, width, height, style.radius, bg && bg !== 'transparent' ? bg : '#fff8ea');
  } else if (bg && bg !== 'transparent') {
    // Characters painted straight onto a board (`bg: transparent`) get neither a plate nor its light frame.
    ctx.fillStyle = bg;
    drawRoundedRect(ctx, 2, 2, width - 4, height - 4, style.radius);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 4;
    drawRoundedRect(ctx, 10, 10, width - 20, height - 20, Math.max(2, style.radius - 6));
    ctx.stroke();
  }
  if (style.shadow) {
    ctx.shadowColor = style.shadow;
    ctx.shadowBlur = style.shadowBlur;
    ctx.shadowOffsetY = style.shadowBlur * 0.15;
  }
  ctx.fillStyle = options.color ?? style.color;
  const scale = Math.min(1, (width - style.padX * 2) / maxWidth);
  lines.forEach((line, i) => {
    const y = style.padY + lineH * (i + 0.5);
    if (scale < 1) {
      ctx.save();
      ctx.translate(width / 2, y);
      ctx.scale(scale, 1);
      ctx.fillText(line, 0, 0);
      ctx.restore();
    } else {
      ctx.fillText(line, width / 2, y);
    }
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy;
  texture.needsUpdate = true;
  const entry: CacheEntry = { texture, aspect: canvas.width / canvas.height, lines: lines.length, emHeight: canvas.height / style.fontPx, text: shown, key, refs: 1 };
  cache.set(key, entry);
  return entry;
}

export function releaseTextKey(key: string): void {
  const hit = cache.get(key);
  if (!hit) return;
  hit.refs--;
  if (hit.refs <= 0) {
    hit.texture.dispose();
    cache.delete(key);
  }
}

export function textLineHeightFactor(style: TextStyle = 'narrative'): number {
  const def = STYLES[style];
  return def.lineHeight;
}

/**
 * How long a line takes to write itself in, in Chinese characters' worth: a letter of a spaced language is about a
 * third of one, a Hangul syllable most of one.
 */
export function revealLength(shown: string): number {
  const chars = [...shown].length;
  const script = currentInfo().script;
  return script === 'cjk' ? chars : script === 'hangul' ? chars * 0.75 : chars * 0.38;
}
