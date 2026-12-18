import shippedJson from '../data/lookPackage.json';
import { DEFAULT_FILTER, sanitizeFilter, type FilterSettings } from '../post/ScreenFilter';

/**
 * 滤镜 + 文本 as one package (V26: the user, "将滤镜和文本一起打包上传").
 *
 * The screen filter is set in the console's 滤镜 tab and kept in this browser; the words rewritten and the switches
 * flipped in its 文本, 提示, 数据展示 and 节奏 tabs are kept in another. Until now each was handed over on its own —
 * a screen-filter.json, a 迁徙-显示修改.json — and neither could be published as it stood: the browser's storage is
 * not part of the build. This is the one file that carries both, and it is two things at once:
 *
 *   - what the creator exports, so a whole look-and-words pass leaves the console as a single handover;
 *   - what ships (src/data/lookPackage.json), so the game opens with those settings already in it. Each device's own
 *     edits lie over the shipped package exactly as they lie over the game's defaults, and "restore" goes back to the
 *     package, not under it.
 *
 * Written by `scripts/look-package.ts` into src/data/lookPackage.json (or imported in the console and exported again);
 * a package whose `filter` is null leaves the filter as DEFAULT_FILTER.
 */

export const PACKAGE_KIND = 'life-planet/look-package';

/** One thing the console changed: a key and its fields (see DisplayChoices), values as the JSON keeps them. */
export type PackageChanges = Record<string, Record<string, string | number | boolean>>;

export interface LookPackage {
  kind: typeof PACKAGE_KIND;
  version: 1;
  /** ISO time the package was written, or null for the empty one in the project. */
  savedAt: string | null;
  /** The filter as it plays (every setting, sanitized), or null: DEFAULT_FILTER. */
  filter: FilterSettings | null;
  changes: PackageChanges;
}

const EMPTY: LookPackage = { kind: PACKAGE_KIND, version: 1, savedAt: null, filter: null, changes: {} };

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** A value a choice keeps: a string, a finite number or a boolean. */
function isValue(v: unknown): v is string | number | boolean {
  return typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));
}

/** Changes as the console keeps them: known value types only, empty things dropped. */
export function sanitizeChanges(value: unknown): PackageChanges {
  const out: PackageChanges = {};
  if (!isRecord(value)) return out;
  for (const [key, fields] of Object.entries(value)) {
    if (!isRecord(fields)) continue;
    const kept: Record<string, string | number | boolean> = {};
    for (const [field, v] of Object.entries(fields)) if (isValue(v)) kept[field] = v;
    if (Object.keys(kept).length) out[key] = kept;
  }
  return out;
}

/** What the project ships (fresh copy each time, so a caller may keep and edit it). */
export function shippedPackage(): LookPackage {
  return parsePackage(shippedJson, false) ?? { ...EMPTY, changes: {} };
}

/** The filter the game opens with: the package's, else the built-in default. Always a fresh, sanitized copy. */
export function shippedFilter(pkg: LookPackage): FilterSettings {
  return sanitizeFilter(pkg.filter ?? DEFAULT_FILTER);
}

/** A package from anything (a file's JSON, the shipped file): null when it is not one. */
export function parsePackage(value: unknown, strict = true): LookPackage | null {
  if (!isRecord(value)) return null;
  // (the shipped file may be a bare object written by hand: its kind is not checked as strictly)
  if (strict && value.kind !== PACKAGE_KIND) return null;
  const filter = value.filter === null || value.filter === undefined ? null : sanitizeFilter(value.filter);
  return {
    kind: PACKAGE_KIND,
    version: 1,
    savedAt: typeof value.savedAt === 'string' ? value.savedAt : null,
    filter,
    changes: sanitizeChanges(value.changes),
  };
}

/** Package text, as the console writes it out. */
export function packageJson(pkg: LookPackage): string {
  return JSON.stringify({ ...pkg, kind: PACKAGE_KIND, version: 1, savedAt: pkg.savedAt ?? new Date().toISOString() }, null, 2);
}

/** The two halves counted, for the console's line about what is in the package. */
export function packageSummary(pkg: LookPackage): { filter: number; texts: number; keys: number } {
  let texts = 0;
  for (const fields of Object.values(pkg.changes)) texts += Object.keys(fields).length;
  const filter = pkg.filter ? Object.keys(pkg.filter).filter((k) => k !== 'enabled').length : 0;
  return { filter, texts, keys: Object.keys(pkg.changes).length };
}

/** Marks the package's lines in the game's runtime log (one package is written as numbered parts of PART chars). */
export const LOG_MARK = 'LIFE_PLANET_LOOK_PACKAGE';
const PART = 2400;

/**
 * V29, the console's 打包上传: the package of everything this device shows (the filter and every text, prompt and
 * switch, the shipped package's with this device's own over them), handed over every way there is: copied, saved as
 * a file, shown to copy by hand, and written into the game's runtime log, which the platform keeps for the project
 * (`combos observe logs`), so the developer can take it from there and build it in as the default for everyone.
 */
export function handOver(pkg: LookPackage, show?: (text: string) => void): { text: string; id: string } {
  const text = packageJson(pkg);
  const id = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  show?.(text);
  void navigator.clipboard?.writeText(text).catch(() => undefined);
  try {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `迁徙-默认包-${id}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch {
    /* (no downloads here: the other ways still hold) */
  }
  const parts = Math.max(1, Math.ceil(text.length / PART));
  for (let i = 0; i < parts; i++) {
    // (as warnings: the level the platform keeps of a game's own console)
    console.warn(`${LOG_MARK} ${id} ${i + 1}/${parts} ${text.slice(i * PART, (i + 1) * PART)}`);
  }
  return { text, id };
}
