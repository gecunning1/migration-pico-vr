/**
 * The game's languages: which one the player reads, the translations of its texts, and how numbers are written.
 *
 * The game is written in Simplified Chinese. Every text, in the code (`t('设置')`) and in the data (node.json lines,
 * signs, captions), is its own key; each other language is a catalog of those keys (src/i18n/locales/<code>.json,
 * loaded when the language is chosen). A text a catalog lacks falls back to English (to the Chinese itself for
 * 繁體中文), then to itself. Data texts are translated where they are shown — the HUD, the menus, the 3D lines and
 * signs — so the language can change while the game runs (`onLanguageChange`).
 */
import { formatNumber as plainNumber } from '../core/math';
import { LANGUAGE_KEY, SOURCE_LANG, detectLanguage, languageInfo, type Lang, type LanguageInfo, type LanguageSource } from './languages';
import { EAST_ASIAN_UNITS, nounFor, splitUnit } from './units';

export { LANGUAGES, LANGUAGE_KEY, detectLanguage, languageInfo, matchLanguage, type Lang, type LanguageInfo, type LanguageSource } from './languages';

type Catalog = Record<string, string>;
export type Vars = Record<string, string | number>;

const loaders = import.meta.glob<Catalog>('./locales/*.json', { import: 'default' });

let lang: Lang = SOURCE_LANG;
let info: LanguageInfo = languageInfo(SOURCE_LANG);
let source: LanguageSource = 'default';
let catalog: Catalog = {};
let fallback: Catalog = {};
let version = 0;
let pending = 0;
const listeners = new Set<(lang: Lang) => void>();
const loading = new Map<Lang, Promise<Catalog>>();

function load(code: Lang): Promise<Catalog> {
  if (code === SOURCE_LANG) return Promise.resolve({});
  let p = loading.get(code);
  if (!p) {
    const loader = loaders[`./locales/${code}.json`];
    p = loader
      ? loader().catch((error: unknown) => {
          // (not kept: a later choice of the same language tries again)
          loading.delete(code);
          console.warn(`[i18n] ${code} unavailable`, error);
          return {};
        })
      : Promise.resolve({});
    loading.set(code, p);
  }
  return p;
}

/** Languages that fall back to English for a missing text (Traditional Chinese reads the Simplified original). */
function fallsBackToEnglish(code: Lang): boolean {
  return code !== 'en' && code !== 'zh-CN' && code !== 'zh-TW';
}

/** Open in the detected language (the saved choice, the URL, the system, else English). */
export async function initI18n(): Promise<void> {
  const found = detectLanguage();
  source = found.from;
  await setLanguage(found.lang);
}

/**
 * Switch to `code`: its catalog is loaded, the page and every listener follow at once. `persist` keeps it as the
 * player's own choice for the next start (only a choice made in the menu is kept).
 */
export async function setLanguage(code: Lang, opts: { persist?: boolean } = {}): Promise<void> {
  const ticket = ++pending;
  const [own, english] = await Promise.all([load(code), fallsBackToEnglish(code) ? load('en') : Promise.resolve({})]);
  // (a later choice made while this one loaded wins)
  if (ticket !== pending) return;
  if (opts.persist) {
    source = 'saved';
    try {
      window.localStorage.setItem(LANGUAGE_KEY, code);
    } catch {
      // (storage blocked: the choice holds for this visit)
    }
  }
  const changed = code !== lang || version === 0;
  lang = code;
  info = languageInfo(code);
  catalog = own;
  fallback = english;
  version++;
  applyDocument();
  if (changed) for (const fn of [...listeners]) fn(code);
}

export function onLanguageChange(fn: (lang: Lang) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function currentLanguage(): Lang {
  return lang;
}

export function currentInfo(): LanguageInfo {
  return info;
}

/** Where the current language came from (the menu's choice, the URL, the system, the default). */
export function languageSource(): LanguageSource {
  return source;
}

/** Changes with every switch of language (for caches of translated text). */
export function languageVersion(): number {
  return version;
}

/** Chinese and Japanese: lines break between characters and the letters are spaced wide. */
export function isCJK(): boolean {
  return info.wrap === 'cjk';
}

/** The game's own language (Simplified Chinese): every text and number exactly as written. */
export function isSourceLanguage(): boolean {
  return lang === SOURCE_LANG;
}

/**
 * A text kept in its own direction inside a left-to-right layout (the SVG charts): Arabic, Persian and Hebrew are
 * isolated right to left, so their words and numbers stay in reading order.
 */
export function isolate(text: string): string {
  return info.dir === 'rtl' && text ? `\u2067${text}\u2069` : text;
}

function applyDocument(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.lang = lang;
  root.dir = info.dir;
  root.dataset.script = info.script;
  root.style.setProperty('--serif', info.serif);
  root.style.setProperty('--sans', info.sans);
  document.title = t('迁徙');
}

// ---- texts --------------------------------------------------------------------------------------------------------

function lookup(text: string): string | undefined {
  return catalog[text] ?? fallback[text];
}

/** The text in the current language (`text` is the Chinese original), `vars` filled into its `{slots}`. */
export function t(text: string, vars?: Vars): string {
  const out = lang === SOURCE_LANG ? text : lookup(text) ?? text;
  return vars ? fill(out, vars) : out;
}

const LETTERS = /\p{L}/u;

/**
 * A data text as shown (a 3D line, a sign, a caption): the whole text if it has a translation, else its parts —
 * lines, and the pieces of "1986 · 春" or "D03 · 包子铺" — each translated on its own. Untranslated text (a name,
 * a number) is kept as written.
 */
export function tr(text: string): string {
  if (lang === SOURCE_LANG || !text) return text;
  const whole = lookup(text);
  if (whole !== undefined) return whole;
  if (text.includes('\n')) return text.split('\n').map(tr).join('\n');
  if (text.includes(' · ')) return text.split(' · ').map(tr).join(' · ');
  if (text.includes('|')) return text.split('|').map(tr).join('|');
  return LETTERS.test(text) ? text : localDigits(text);
}

const SLOT = /\{([\w.]+)(?:\|([^{}]+))?\}/g;

/**
 * Fill the `{name}` slots of a template: numbers in the language's own way (`{value}` → "48,3"), and a number with
 * its Chinese unit as a quantity (`{value|万人}` → "6.57 million people", "657万人", "657만 명").
 */
export function fill(template: string, vars: Vars): string {
  return template.replace(SLOT, (all, key: string, unit: string | undefined) => {
    if (!(key in vars)) return all;
    const v = vars[key]!;
    const n = typeof v === 'number' ? v : unit !== undefined && v.trim() !== '' ? Number(v) : NaN;
    if (unit !== undefined) return Number.isFinite(n) ? formatQuantity(n, unit) : `${localDigits(String(v))}${tr(unit)}`;
    return typeof v === 'number' ? formatNumber(v) : localDigits(v);
  });
}

const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/** Persian writes its own digits; every other language here keeps 0–9. */
export function localDigits(text: string): string {
  if (lang !== 'fa') return text;
  return text.replace(/[0-9]/g, (d) => PERSIAN_DIGITS[Number(d)]!);
}

// ---- numbers ------------------------------------------------------------------------------------------------------

const formats = new Map<string, Intl.NumberFormat>();

function numberFormat(options: Intl.NumberFormatOptions, locale = info.intl): Intl.NumberFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let f = formats.get(key);
  if (!f) {
    f = new Intl.NumberFormat(locale, options);
    formats.set(key, f);
  }
  return f;
}

/** A plain number (up to `digits` decimals) as the language writes it: "1,960.5", "1.960,5", "۱٬۹۶۰٫۵". */
export function formatNumber(value: number, digits = 2): string {
  if (lang === SOURCE_LANG) return plainNumber(value);
  return numberFormat({ maximumFractionDigits: digits }).format(value);
}

/** A number with exactly `digits` decimals: "1.00", "1,00", "۱٫۰۰". */
export function formatFixed(value: number, digits: number): string {
  if (lang === SOURCE_LANG) return value.toFixed(digits);
  return numberFormat(fixed(digits)).format(value);
}

/** Names in a row: "A、B、C" in Chinese, "A, B, and C" in English, "A, B und C" in German. */
export function formatList(items: readonly string[]): string {
  if (lang === SOURCE_LANG) return items.join('、');
  try {
    return new Intl.ListFormat(info.intl, { style: 'long', type: 'conjunction' }).format(items);
  } catch {
    return items.join(', ');
  }
}

/**
 * A length of time in minutes as the language reads it on a timetable: "2 hr 8 min", "2 Std. 8 Min.", "2 ساعة 8 دقائق"
 * (`long`: "2 hours, 8 minutes"). (Chinese keeps its own form, written where it is shown.)
 */
export function formatDuration(minutes: number, display: 'short' | 'long' = 'short'): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes - h * 60);
  const unit = (value: number, name: 'hour' | 'minute') => numberFormat({ style: 'unit', unit: name, unitDisplay: display }).format(value);
  const parts = [h > 0 ? unit(h, 'hour') : '', m > 0 || h === 0 ? unit(m, 'minute') : ''].filter(Boolean);
  if (parts.length < 2) return parts[0] ?? '';
  try {
    return new Intl.ListFormat(info.intl, { type: 'unit', style: display === 'long' ? 'long' : 'narrow' }).format(parts);
  } catch {
    return parts.join(' ');
  }
}

/**
 * Lines of at most `maxChars` Chinese characters' width (a long note on the white): Chinese and Japanese as they are,
 * other languages at the spaces, about twice as many letters to a line, split near a pause in the middle.
 */
export function wrapWords(text: string, maxChars: number): string[] {
  const limit = Math.round(maxChars * 2);
  if ([...text].length <= limit) return [text];
  const words = text.split(/(?<=\s)/u);
  let best = -1;
  let at = 0;
  const half = text.length / 2;
  let score = Infinity;
  for (let i = 0; i < words.length - 1; i++) {
    at += words[i]!.length;
    const pause = /[,;:，、。؛،]\s*$/u.test(words[i]!) ? 0.6 : 1;
    const d = Math.abs(at - half) * pause;
    if (d < score) {
      score = d;
      best = at;
    }
  }
  if (best <= 0) return [text];
  return [...wrapWords(text.slice(0, best).trimEnd(), maxChars), ...wrapWords(text.slice(best).trimStart(), maxChars)];
}

/** A year (a data key such as "1986") as a label: "1986年", "1986", "1986년". */
export function formatYear(year: string): string {
  return t('{year}年', { year });
}

/** How one figure is written with its unit: the number at any value on its way up, and what stands around it. */
export interface QuantityFormat {
  /** Before the number (Turkish %48, a direction mark) — usually empty. */
  before: string;
  /** After it: the unit as the language says it ("万人", " million people", " %"). */
  after: string;
  /** The number at `v` (in the source unit), scaled like the final figure and with its decimals. */
  num(v: number): string;
  /** An axis value (in the source unit) in the same scale, without the unit. */
  tick(v: number): string;
}

const NUMBER_PARTS = new Set(['integer', 'group', 'decimal', 'fraction', 'minusSign', 'plusSign']);

/** The text around the number in Intl parts: what comes before its first digit and after its last. */
function around(parts: Intl.NumberFormatPart[]): { before: string; after: string } {
  const first = parts.findIndex((p) => NUMBER_PARTS.has(p.type));
  let last = -1;
  parts.forEach((p, i) => { if (NUMBER_PARTS.has(p.type)) last = i; });
  if (first < 0) return { before: '', after: parts.map((p) => p.value).join('') };
  return {
    before: parts.slice(0, first).map((p) => p.value).join(''),
    after: parts.slice(last + 1).map((p) => p.value).join(''),
  };
}

function fractionDigits(parts: Intl.NumberFormatPart[]): number {
  return parts.find((p) => p.type === 'fraction')?.value.length ?? 0;
}

function fixed(digits: number): Intl.NumberFormatOptions {
  return { minimumFractionDigits: digits, maximumFractionDigits: digits };
}

/**
 * How the figure `final` in the Chinese `unit` (statistics.json: 万人, 亿美元, 元, %, 分钟…) is written in the current
 * language. `decimals` are the Chinese figure's own (kept where the unit is kept).
 */
export function quantityFormat(final: number, unit: string, decimals?: number): QuantityFormat {
  const tick = (v: number) => formatNumber(Math.round(v * 1000) / 1000);
  if (lang === SOURCE_LANG) {
    return { before: '', after: unit, num: (v) => (decimals !== undefined ? v.toFixed(decimals) : plainNumber(v)), tick };
  }
  const east = EAST_ASIAN_UNITS[lang];
  if (east) {
    const after = unit ? east[unit] ?? tr(unit) : '';
    return { before: '', after, num: (v) => (decimals !== undefined ? numberFormat(fixed(decimals)).format(v) : formatNumber(v)), tick };
  }
  if (unit === '%') {
    const parts = numberFormat({ style: 'percent', maximumFractionDigits: 2 }).formatToParts(final / 100);
    const d = decimals ?? fractionDigits(parts);
    return { ...around(parts), num: (v) => numberFormat(fixed(d)).format(v), tick };
  }
  if (unit === '分钟') {
    const parts = numberFormat({ style: 'unit', unit: 'minute', unitDisplay: 'long' }).formatToParts(final);
    return { ...around(parts), num: (v) => numberFormat(fixed(decimals ?? 0)).format(v), tick };
  }
  const { pow, base } = splitUnit(unit);
  const known = nounFor(lang, base);
  if (base && !known) {
    // (a unit without words of its own: shown translated after the number)
    const after = ` ${tr(base)}`;
    const scale = 10 ** pow;
    return { before: '', after, num: (v) => formatNumber(v * scale), tick: (v) => formatNumber(v * scale) };
  }
  const absolute = final * 10 ** pow;
  if (absolute >= 1e6) {
    const compact: Intl.NumberFormatOptions = { notation: 'compact', compactDisplay: 'long', maximumSignificantDigits: 4 };
    const parts = numberFormat(compact).formatToParts(absolute);
    // The scale of the compact form, read from its Western-digit twin (million → 10⁶, Milliarden → 10⁹, ล้าน → 10⁶).
    const latin = numberFormat(compact, `${info.intl.split('-u-')[0]}-u-nu-latn`).formatToParts(absolute);
    const shown = Number(latin.filter((p) => p.type === 'integer' || p.type === 'fraction' || p.type === 'decimal').map((p) => (p.type === 'decimal' ? '.' : p.value)).join(''));
    const divisor = shown > 0 ? 10 ** Math.round(Math.log10(absolute / shown)) : 1;
    const d = fractionDigits(parts);
    const { before, after } = around(parts);
    const tail = known ? `${after}${after.endsWith(' ') || after === '' ? '' : known.join}${known.noun.scaled}` : after;
    const scale = 10 ** pow / divisor;
    return {
      before,
      after: tail,
      num: (v) => numberFormat(fixed(d)).format(v * scale),
      tick: (v) => formatNumber(Math.round(v * scale * 1000) / 1000),
    };
  }
  const scale = 10 ** pow;
  const d = Number.isInteger(absolute) ? 0 : fractionDigits(numberFormat({ maximumFractionDigits: 2 }).formatToParts(absolute));
  let after = '';
  if (known) {
    const forms = known.noun.plain;
    after = `${known.join}${forms[new Intl.PluralRules(info.intl).select(absolute)] ?? forms.other}`;
  }
  return { before: '', after, num: (v) => numberFormat(fixed(d)).format(v * scale), tick: (v) => formatNumber(Math.round(v * scale * 1000) / 1000) };
}

/** A figure with its unit, as one text: "657万人", "6.57 million people", "48,3 %". */
export function formatQuantity(value: number, unit: string, decimals?: number): string {
  const q = quantityFormat(value, unit, decimals);
  return `${q.before}${q.num(value)}${q.after}`;
}
