import uiJson from '../data/ui.json';

/** The journal's handwriting: the bundled hand (LifeHand), the serif of the lines, or the sans of the controls. */
export type JournalFont = 'hand' | 'serif' | 'sans';
export type Corner = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';

/** The journal of the pause menu (Journal, Screens). */
export interface JournalLook {
  font: JournalFont;
  /** Size of its writing against the page's own. */
  textScale: number;
  /** Size of the book against the size that fits the window. */
  scale: number;
  /** Where the open book lies, from the middle of the window (CSS pixels). */
  offsetX: number;
  offsetY: number;
  /** How the open book lies turned (degrees). */
  tilt: number;
  /** Multiplied into the cover's kraft and the pages' paper (#ffffff: as drawn). */
  coverTint: string;
  paperTint: string;
  ink: string;
  /** The marker, the ticks and the rings drawn round a choice. */
  accent: string;
  noteColor: string;
  /** The photograph of the yard's gate inside the cover. */
  photo: boolean;
  photoTilt: number;
  /** 0: the photograph in its colours, 1: an old sepia print. */
  photoAge: number;
  /** The sticky note with the controls. */
  stickyNote: boolean;
  noteTilt: number;
  /** How dark and how blurred the world behind gets (0..1, pixels). */
  dim: number;
  blur: number;
  openMs: number;
  flipMs: number;
  closeMs: number;
  sounds: boolean;
}

/** The hourglass of the HUD (Hourglass). */
export interface HourglassLook {
  visible: boolean;
  corner: Corner;
  /** From its corner (CSS pixels). */
  x: number;
  y: number;
  /** Height of the hourglass (CSS pixels). */
  size: number;
  opacity: number;
  /** Write what the memory counts beside it (`value`: with its share, "院子 20%"). */
  label: boolean;
  value: boolean;
  sandTop: string;
  sandBottom: string;
  flipMs: number;
  /** Seconds it stays after turning over on the road between memories. */
  linger: number;
}

export interface UiLook {
  journal: JournalLook;
  hourglass: HourglassLook;
  /** The chapter card of a memory (top left; CSS pixels). */
  chapter: { x: number; y: number };
}

export interface UiLookPatch {
  journal?: Partial<JournalLook>;
  hourglass?: Partial<HourglassLook>;
  chapter?: Partial<UiLook['chapter']>;
}

const STORE_KEY = 'life-planet.ui.v2';
/** A look kept before V15.3, when the hourglass in the corner was taken away: it keeps everything else. */
const OLD_STORE_KEY = 'life-planet.ui.v1';

const DEFAULTS: UiLook = {
  journal: { ...uiJson.journal, font: uiJson.journal.font as JournalFont },
  hourglass: { ...uiJson.hourglass, corner: uiJson.hourglass.corner as Corner },
  chapter: { ...uiJson.chapter },
};

const FONTS: readonly JournalFont[] = ['hand', 'serif', 'sans'];
const CORNERS: readonly Corner[] = ['top-right', 'top-left', 'bottom-right', 'bottom-left'];
const COLOR = /^#[0-9a-f]{6}$/i;

/** `base` with every field `over` gives of the same kind (unknown fields, wrong types and bad values dropped). */
function overlay<T extends object>(base: T, over: unknown): T {
  const out = { ...base } as Record<string, unknown>;
  if (!over || typeof over !== 'object' || Array.isArray(over)) return out as T;
  for (const [key, value] of Object.entries(base)) {
    const next = (over as Record<string, unknown>)[key];
    if (value && typeof value === 'object') out[key] = overlay(value as object, next);
    else if (typeof value === 'number' && typeof next === 'number' && Number.isFinite(next)) out[key] = next;
    else if (typeof value === 'boolean' && typeof next === 'boolean') out[key] = next;
    else if (typeof value === 'string' && typeof next === 'string') {
      const ok = key === 'font' ? FONTS.includes(next as JournalFont) : key === 'corner' ? CORNERS.includes(next as Corner) : COLOR.test(value) ? COLOR.test(next) : true;
      if (ok) out[key] = next;
    }
  }
  return out as T;
}

function readStored(): unknown {
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    if (raw) return JSON.parse(raw) as unknown;
    const old = window.localStorage.getItem(OLD_STORE_KEY);
    if (!old) return null;
    const look = JSON.parse(old) as { hourglass?: { visible?: boolean } } | null;
    if (look?.hourglass) look.hourglass.visible = false;
    window.localStorage.setItem(STORE_KEY, JSON.stringify(look));
    window.localStorage.removeItem(OLD_STORE_KEY);
    return look;
  } catch {
    return null;
  }
}

/**
 * The look of the UI: src/data/ui.json, with what the console's 界面 tab changed on this device on top (kept at once,
 * like the other tabs; 导出 ui.json makes it the project's). Every change reaches the journal, the hourglass and the
 * HUD through `onChange`.
 */
export class UiTheme {
  readonly defaults: UiLook = DEFAULTS;
  look: UiLook;
  private readonly listeners = new Set<(look: UiLook) => void>();

  constructor() {
    this.look = overlay(DEFAULTS, readStored());
  }

  set(patch: UiLookPatch): void {
    this.look = overlay(this.look, {
      journal: { ...this.look.journal, ...patch.journal },
      hourglass: { ...this.look.hourglass, ...patch.hourglass },
      chapter: { ...this.look.chapter, ...patch.chapter },
    });
    this.store();
    this.emit();
  }

  /** A whole look (an imported ui.json): what it lacks is the default. */
  replace(look: unknown): void {
    this.look = overlay(DEFAULTS, look);
    this.store();
    this.emit();
  }

  reset(): void {
    this.look = overlay(DEFAULTS, null);
    try {
      window.localStorage.removeItem(STORE_KEY);
    } catch {
      // (storage blocked)
    }
    this.emit();
  }

  /** The look differs from the project's ui.json. */
  get changed(): boolean {
    return JSON.stringify(this.look) !== JSON.stringify(DEFAULTS);
  }

  toJson(): string {
    return `${JSON.stringify(this.look, null, 2)}\n`;
  }

  onChange(fn: (look: UiLook) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private store(): void {
    try {
      if (this.changed) window.localStorage.setItem(STORE_KEY, JSON.stringify(this.look));
      else window.localStorage.removeItem(STORE_KEY);
    } catch {
      // (storage blocked: the change holds for this visit)
    }
  }

  private emit(): void {
    for (const fn of [...this.listeners]) fn(this.look);
  }
}

export const uiTheme = new UiTheme();

/** #rrggbb with an alpha as rgba() (for the marker over the paper). */
export function rgba(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** An asset under public/ as a CSS url() (relative to the page: nested previews). */
export function assetUrl(path: string): string {
  return `url("${new URL(path, document.baseURI).href}")`;
}

/** The look as CSS custom properties on the game's root (read by journal.css, hourglass.css and the HUD's CSS). */
export function applyUiLook(root: HTMLElement, look: UiLook): void {
  const j = look.journal;
  const h = look.hourglass;
  const set = (name: string, value: string) => root.style.setProperty(name, value);
  set('--jr-ink', j.ink);
  set('--jr-accent', j.accent);
  set('--jr-mark', rgba(j.accent, 0.4));
  set('--jr-note', j.noteColor);
  set('--jr-cover-tint', j.coverTint);
  set('--jr-paper-tint', j.paperTint);
  set('--jr-dim', String(j.dim));
  set('--jr-blur', `${j.blur}px`);
  set('--jr-photo-tilt', `${j.photoTilt}deg`);
  set('--jr-photo-age', String(j.photoAge));
  set('--jr-note-tilt', `${j.noteTilt}deg`);
  set('--jr-text', String(j.textScale));
  set('--jr-font', j.font === 'hand' ? 'var(--hand)' : j.font === 'sans' ? 'var(--sans)' : 'var(--serif)');
  set('--hg-x', `${h.x}px`);
  set('--hg-y', `${h.y}px`);
  set('--hg-size', `${h.size}px`);
  set('--hg-opacity', String(h.opacity));
  set('--chapter-x', `${look.chapter.x}px`);
  set('--chapter-y', `${look.chapter.y}px`);
  root.classList.toggle('jr-no-photo', !j.photo);
  root.classList.toggle('jr-no-note', !j.stickyNote);
}
