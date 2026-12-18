import { defaultConfig, type GameConfig } from './Config';
import lookPackageJson from '../data/lookPackage.json';

/** A field's value as the console sets it. */
export type ChoiceValue = string | number | boolean;

/** Picks changes by their key and field (a tab's own, a memory's). */
export type ChoiceFilter = (key: string, field: string) => boolean;

type Fields = Record<string, ChoiceValue>;
type Target = Record<string, unknown>;

const STORE_KEY = 'life-planet.display.v1';

/**
 * V29: the creator's choices the game ships (src/data/lookPackage.json `changes`, see core/LookPackage): on every
 * device they are part of the game as shipped — what it starts with, what "恢复原文" goes back to.
 */
function shippedChanges(): Record<string, Fields> {
  const raw = (lookPackageJson as { changes?: unknown }).changes;
  const out: Record<string, Fields> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, fields] of Object.entries(raw as Record<string, unknown>)) {
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) continue;
    const kept: Fields = {};
    for (const [field, v] of Object.entries(fields as Record<string, unknown>)) {
      if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) kept[field] = v;
    }
    if (Object.keys(kept).length) out[key] = kept;
  }
  return out;
}

/** A switch left unset means the thing shows. */
const DEFAULTS: Record<string, ChoiceValue> = { enabled: true, data: true, charts: true, texts: true, titles: true, hidden: false, textHidden: false, skip: false };

/**
 * The thing a choice changes, by key (null: not in this configuration, e.g. removed in a newer release):
 *   display                      world.display (data, charts, texts, titles)
 *   prologue                     the black title card (text, hidden)
 *   text:<id>                    a line of the road, world.json texts (text, hidden)
 *   node:<node>                  a memory's title (title, location, subtitle)
 *   line:<node>:<id>             a line of a memory (text, hidden)
 *   bridge:<node>                the line between a memory and the next (text, textHidden)
 *   gate:<node>                  what the memory's gate says while it is shut (text)
 *   data:<node>                  a memory's data show (enabled, title, source)
 *   stage:<node>:<index>         a stage of that show (skip, duration, caption, label, partLabel, legend, highlightLabel)
 *   split:<node>:<index>         the groups that stage splits into (partLabel, restLabel)
 *   finale                       the end (title)
 *   chart:<index>                a chart of the end (enabled, title)
 *   pace:<node>                  how a memory is paced (pacePreset as "QuickData+Reflective", and its knobs, see core/Pace)
 *   hints                        the prompts every memory shares, world.hints (a field per prompt, see core/Hints)
 *   interaction:<node>           a memory's own prompts before and after its work (approachHint, walkHint)
 *   step:<node>:<index>          a step of its work (hint, hintShort, walkHint, approachHint, orderHint, sweepHint, clue)
 *   finalstep:<node>:<index>     a step done once after all the rounds (the same fields)
 *   why:<node>:<index>           what a choosing step says when the wrong one is picked (a field per choice, * for any)
 *   lookgate:<node>              the look it asks for before the player walks on (hint)
 *   cue:<node>:<index>           a word to look about as it changes (text)
 */
function target(config: GameConfig, key: string, create = false): Target | null {
  const [kind, a = '', b = ''] = key.split(':');
  const world = config.world;
  const node = (): GameConfig['scenes']['nodes'][number] | undefined => config.scenes.nodes.find((n) => n.id === a);
  switch (kind) {
    case 'display':
      if (!world.display && create) world.display = {};
      return (world.display as Target | undefined) ?? null;
    case 'prologue':
      return world.prologue as unknown as Target;
    case 'text':
      return (world.texts.find((t) => t.id === a) as unknown as Target | undefined) ?? null;
    case 'node':
      return (node() as unknown as Target | undefined) ?? null;
    case 'line':
      return (node()?.narrative.find((t) => t.id === b) as unknown as Target | undefined) ?? null;
    case 'bridge':
      return (node()?.transitionToNext as Target | undefined) ?? null;
    case 'gate':
      return (node()?.gate as Target | undefined) ?? null;
    case 'data':
      return (node()?.dataEvent as unknown as Target | undefined) ?? null;
    case 'stage':
      return (node()?.dataEvent?.stages[Number(b)] as unknown as Target | undefined) ?? null;
    case 'split':
      return (node()?.dataEvent?.stages[Number(b)]?.split as Target | undefined) ?? null;
    case 'finale':
      return (world.end.finale as unknown as Target | undefined) ?? null;
    case 'chart':
      return (world.end.finale?.scenes[Number(a)] as unknown as Target | undefined) ?? null;
    case 'pace': {
      const n = node();
      if (!n) return null;
      if (!n.pace && create) n.pace = {};
      return (n.pace as Target | undefined) ?? null;
    }
    case 'hints':
      if (!world.hints && create) world.hints = {};
      return (world.hints as Target | undefined) ?? null;
    case 'interaction':
      return (node()?.interaction as unknown as Target | undefined) ?? null;
    case 'step':
      return (node()?.interaction?.steps?.[Number(b)] as unknown as Target | undefined) ?? null;
    case 'finalstep':
      return (node()?.interaction?.finale?.[Number(b)] as unknown as Target | undefined) ?? null;
    case 'why':
      return (node()?.interaction?.steps?.[Number(b)]?.why as Target | undefined) ?? null;
    case 'lookgate':
      return (node()?.lookGate as unknown as Target | undefined) ?? null;
    case 'cue':
      return (node()?.lookCues?.[Number(b)] as unknown as Target | undefined) ?? null;
    default:
      return null;
  }
}

/** A list (a pace's kinds) as the console keeps it: "QuickData+Reflective". */
function flat(v: unknown): unknown {
  return Array.isArray(v) ? v.join('+') : v;
}

function same(field: string, x: unknown, y: unknown): boolean {
  return (flat(x) ?? DEFAULTS[field]) === (flat(y) ?? DEFAULTS[field]);
}

/**
 * What the creator switches on and off and rewrites in the console (the editor's 文本, 数据展示 and 提示 tabs): whether the
 * memories show their data and the end its charts, which lines show and what they say, the title card's words, the
 * memories' titles, the prompts at the foot of the screen. Each choice is a field of one thing of the configuration, kept by that thing's id in this
 * browser (localStorage), so the choices survive reloads and newer releases of the game (a thing no longer there is
 * passed over). They are applied to the configuration as it loads, and at once as they are made; `exportJson`
 * writes them out, to be built into the game itself.
 */
export class DisplayChoices {
  private changes: Record<string, Fields> = {};
  private shipped: GameConfig | null = null;
  /** The browser kept the choices (false: storage is blocked, they hold for this visit only). */
  stored = true;

  constructor() {
    try {
      const raw = window.localStorage.getItem(STORE_KEY);
      const parsed = raw ? (JSON.parse(raw) as { changes?: unknown }) : null;
      if (parsed && parsed.changes && typeof parsed.changes === 'object') this.changes = parsed.changes as Record<string, Fields>;
    } catch {
      this.changes = {};
    }
  }

  /** Every kept choice onto a freshly loaded configuration: the shipped package's first, then this device's own. */
  applyAll(config: GameConfig): void {
    for (const changes of [shippedChanges(), this.changes]) {
      for (const [key, fields] of Object.entries(changes)) {
        const to = target(config, key, true);
        if (to) Object.assign(to, fields);
      }
    }
  }

  /** The field as it is now in `config` (switches read as their default when unset). */
  value(config: GameConfig, key: string, field: string): ChoiceValue | undefined {
    const v = flat(target(config, key)?.[field]);
    return (v as ChoiceValue | undefined) ?? DEFAULTS[field];
  }

  /** The configuration as the game ships it: its data files, and the creator's package over them (V29). */
  private shippedConfig(): GameConfig {
    if (!this.shipped) {
      const config = defaultConfig();
      for (const [key, fields] of Object.entries(shippedChanges())) {
        const to = target(config, key, true);
        if (to) Object.assign(to, fields);
      }
      this.shipped = config;
    }
    return this.shipped;
  }

  /** The field as the game ships it. */
  original(key: string, field: string): ChoiceValue | undefined {
    const v = flat(target(this.shippedConfig(), key)?.[field]);
    return (v as ChoiceValue | undefined) ?? DEFAULTS[field];
  }

  /** Whether a thing (or one of its fields) has been changed in the console. */
  changed(key: string, field?: string): boolean {
    const fields = this.changes[key];
    return field ? fields !== undefined && field in fields : fields !== undefined;
  }

  /** Set a field, in `config` at once and for later visits; `null` (or the shipped value) puts it back as shipped. */
  set(config: GameConfig, key: string, field: string, value: ChoiceValue | null): void {
    const to = target(config, key, true);
    if (!to) return;
    const original = this.original(key, field);
    if (value === null || same(field, value, original)) {
      if (this.changes[key]) {
        delete this.changes[key]![field];
        if (Object.keys(this.changes[key]!).length === 0) delete this.changes[key];
      }
      const shipped = target(this.shippedConfig(), key)?.[field];
      if (shipped === undefined) delete to[field];
      else to[field] = shipped;
    } else {
      (this.changes[key] ??= {})[field] = value;
      to[field] = value;
    }
    this.save();
  }

  /** Put back as shipped the fields `which` picks (every one without it). Returns the keys changed. */
  reset(config: GameConfig, which: ChoiceFilter = () => true): string[] {
    const keys: string[] = [];
    for (const key of Object.keys(this.changes)) {
      const fields = Object.keys(this.changes[key] ?? {}).filter((field) => which(key, field));
      for (const field of fields) this.set(config, key, field, null);
      if (fields.length) keys.push(key);
    }
    return keys;
  }

  /** Number of fields changed (of those `which` picks). */
  count(which: ChoiceFilter = () => true): number {
    let n = 0;
    for (const [key, fields] of Object.entries(this.changes)) for (const field of Object.keys(fields)) if (which(key, field)) n++;
    return n;
  }

  /** The choices as a file (to hand over, or to build into the game's own JSON). */
  exportJson(): string {
    return JSON.stringify({ version: 1, savedAt: new Date().toISOString(), changes: this.changes }, null, 2);
  }

  /**
   * Everything this game shows differently from its data files, as this device has it: the shipped package's choices
   * with this device's own over them (V29: what the console's 打包 hands over to become the game's default).
   */
  allChanges(): Record<string, Fields> {
    const out: Record<string, Fields> = {};
    for (const changes of [shippedChanges(), this.changes]) {
      for (const [key, fields] of Object.entries(changes)) out[key] = { ...out[key], ...fields };
    }
    return out;
  }

  private save(): void {
    try {
      if (Object.keys(this.changes).length === 0) window.localStorage.removeItem(STORE_KEY);
      else window.localStorage.setItem(STORE_KEY, JSON.stringify({ version: 1, changes: this.changes }));
      this.stored = true;
    } catch {
      this.stored = false;
    }
  }
}
