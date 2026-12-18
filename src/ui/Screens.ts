import type { GameSettings, LookMode } from '../core/Settings';
import type { GyroStatus } from '../input/GyroscopeInput';
import { LANGUAGES, currentInfo, currentLanguage, formatFixed, t, tr, type Lang } from '../i18n';
import { el } from './Hud';
import { Journal, afterTick, type JournalBlock, type JournalMode, type JournalSection, type JournalSpread, type JournalWriting } from './Journal';
import { titleBlock } from './TitleBlock';

interface StartOptions {
  hasSave: boolean;
  /** The game's title (world.json `opening.title`). */
  title: string;
  onStart(): void;
  onContinue?(): void;
}

/** One line of the credits: what it is, who made it, under which licence, where it comes from. */
export interface CreditEntry {
  group: string;
  title: string;
  author: string;
  license: string;
  url?: string;
  note?: string;
}

interface PauseOptions {
  label?: string;
  /** The photograph inside the journal's cover: what is written under it ("1986 · 小河湾村"). */
  photo?: { caption: string };
  onResume(): void;
  onSettings(): void;
  onMainMenu(): void;
  onRestart(): void;
}

interface SettingsOptions {
  settings: GameSettings;
  onChange(next: GameSettings): void;
  onClose(): void;
  /** Show where the music and models come from. */
  onCredits?(): void;
  /** Open the language picker. */
  onLanguage?(): void;
  /** How the view turns on a touch screen (offered on a device that takes touches). */
  touch?: TouchSettings;
}

/** The touch screen's look controls: swipes, the phone's motion (GyroscopeInput) or both. */
export interface TouchSettings {
  /** The look mode in effect (the gyroscope's modes only once its readings arrive). */
  lookMode(): LookMode;
  gyroStatus(): GyroStatus;
  /** Ask for the phone's motion for `mode` (from the tap itself: the browser may ask the player first). */
  enableGyro(mode: Exclude<LookMode, 'touch'>): void;
  /** Swipes alone (the sensor is let go). */
  useTouch(): void;
  /** The way the phone is held now becomes the view's centre. */
  recalibrate(): void;
}

/** What the settings say of the phone's motion. */
const GYRO_STATUS: Record<GyroStatus, string> = {
  off: '',
  requesting: '正在请求陀螺仪权限…',
  waiting: '正在等待陀螺仪数据…',
  active: '陀螺仪已开启',
  denied: '未获得陀螺仪权限，已改用触屏观察',
  unsupported: '此设备或浏览器不支持陀螺仪，已改用触屏观察',
  insecure: '需要 HTTPS 安全连接才能使用陀螺仪，已改用触屏观察',
  nodata: '没有收到陀螺仪数据，已改用触屏观察',
};

/** What the settings (and a toast) say of the phone's motion in this state ('' for none). */
export function gyroStatusText(status: GyroStatus): string {
  const text = GYRO_STATUS[status];
  return text ? t(text) : '';
}

/** A key of the keyboard as the note's labels write it: a letter, F2, Esc, the tilde. */
const KEYCAP = /^(?:[A-Za-z]|F\d{1,2}|Esc|~|～)$/;

/** The pencil dash between a control and what it does on the note (each row a little different, as drawn). */
const DASHES = ['M1 4.6C7 3.9 13 4.9 19 4.2', 'M1 4.1C6 4.8 12 3.8 19 4.6', 'M1 4.4C8 4.9 12 3.7 19 4.3'];

/**
 * A control's label on the sticky note: its keys and its other words, as written by hand — "滚轮 / Q E" is the word
 * 滚轮, a slash, then the keys Q and E (in every language: the catalogues keep the keys apart with spaces). V27: the
 * keys are no longer drawn as keycaps but written in a row ("QE", "WASD") with a highlighter stroke under them.
 */
function keyLabel(parent: HTMLElement, label: string): void {
  let words: string[] = [];
  let keys: string[] = [];
  const flush = () => {
    if (words.length) el('span', 'help-word', parent).textContent = words.join(' ');
    if (keys.length) el('span', 'help-keys', parent).textContent = keys.join(keys.every((k) => k.length === 1) ? '' : ' ');
    words = [];
    keys = [];
  };
  for (const token of label.split(/\s+/).filter(Boolean)) {
    if (KEYCAP.test(token)) {
      if (words.length) flush();
      keys.push(token);
    } else if (token === '/') {
      flush();
      el('span', 'help-or', parent).textContent = '/';
    } else {
      if (keys.length) flush();
      words.push(token);
    }
  }
  flush();
}

interface LanguageOptions {
  onPick(code: Lang): void;
  onClose(): void;
}

function button(parent: HTMLElement, text: string, cls: string, id: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', `btn ${cls}`.trim(), parent, { type: 'button', 'data-combos-ui-region': 'controls', 'data-combos-ui-id': id });
  b.textContent = text;
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}

// Drawn by hand: the box to tick and its tick, the pencil's underline, the ring round a choice, the wavy line under
// a date, the dot of a list, the globe of the language.
const BOX = '<svg class="jp-box" viewBox="0 0 24 24" aria-hidden="true"><path class="bx" d="M3.6 4.3C8.2 3.5 15.1 4 20.3 3.7C20.9 9.1 20.2 15 20.6 20.3C15.2 20.8 9.1 20.2 3.9 20.6C3.3 15.1 4 9 3.6 4.3Z"/><path class="tk" pathLength="1" d="M5.6 12.4L10.3 17.8L21.8 2.6"/></svg>';
const UNDER = '<svg class="jp-under" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d="M1 5.4C16 3.1 31 6.6 50 4.6S83 3.4 99 5.6"/></svg>';
const RING = '<svg class="ring" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d="M10 16C5 6 88 1 95 13C100 24 18 31 6 20C1 14 21 5 47 5"/></svg>';
const WAVE = '<svg viewBox="0 0 120 8" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d="M1 5Q8 1 15 5T29 5T43 5T57 5T71 5T85 5T99 5T113 5T119 5"/></svg>';
const DOT = '<svg class="dot" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6.2" r="4.4"/></svg>';
const GLOBE = '<svg class="globe" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.6 3.9 5.6 3.9 9s-1.3 6.4-3.9 9M12 3C9.4 5.6 8.1 8.6 8.1 12s1.3 6.4 3.9 9"/></svg>';

/** The torn, scalloped edge of an old print (a clip-path). */
const DECKLE = (() => {
  const pts: string[] = [];
  const n = 30;
  const edge = (x0: number, y0: number, x1: number, y1: number, nx: number, ny: number) => {
    for (let i = 0; i < n; i++) {
      const k = i / n;
      const w = i % 2 ? 0.9 : 0.15;
      pts.push(`${(x0 + (x1 - x0) * k + nx * w).toFixed(2)}% ${(y0 + (y1 - y0) * k + ny * w * 1.4).toFixed(2)}%`);
    }
  };
  edge(0, 0, 100, 0, 0, 1);
  edge(100, 0, 100, 100, -1, 0);
  edge(100, 100, 0, 100, 0, -1);
  edge(0, 100, 0, 0, 1, 0);
  return `polygon(${pts.join(', ')})`;
})();

/** A word that can be ringed (a choice, one side of a switch). */
function choiceWord(parent: HTMLElement, text: string, tag: 'span' | 'button' = 'span'): HTMLElement {
  const c = el(tag, 'jp-choice', parent, tag === 'button' ? { type: 'button' } : {});
  // (the words first, as a text node of their own: rewritten in place, the ring stays)
  c.append(document.createTextNode(text));
  c.insertAdjacentHTML('beforeend', RING);
  return c;
}

type PanelName = 'start' | 'end';

/**
 * Main menu, ending, and the pause menu's journal (V14): the pause, the settings, the languages and the credits are
 * written by hand on the pages of a notebook (Journal) — a memo to tick, settings drawn as pencil lines and ringed
 * choices, the photograph from the start of the journey inside the cover with the controls on a sticky note. Buttons
 * are real DOM controls for mouse, touch and probes alike (their ids as before). Every screen keeps how it was opened,
 * so a change of language writes it again in place.
 */
export class Screens {
  private readonly root: HTMLElement;
  /** The pause menu's notebook. */
  readonly journal: Journal;
  private readonly panels: Partial<Record<PanelName, HTMLElement>> = {};
  private readonly redraw: Partial<Record<PanelName, () => void>> = {};
  /** The journal's open section written again (a new language, a touch screen). */
  private journalRedraw: (() => void) | null = null;
  /** A redraw for a new language: the panel appears in place (without its entrance). */
  private again = false;
  /** A touch screen is in use: the help speaks of the stick and swipes, not of keys. */
  touch = false;
  /** Brings the settings' look controls up to date (the gyroscope's answer comes later than the tap). */
  private touchRefresh: (() => void) | null = null;
  /** A sound of the journal: a tick, a page, the cover (the game plays it). */
  onSound: ((name: string) => void) | null = null;
  /** A line of the memo was just ticked: what it does follows in a moment, no other line is taken meanwhile. */
  private ticking = false;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'screens', parent);
    this.journal = new Journal(this.root);
    this.journal.onSound = (name) => this.onSound?.(name);
  }

  /** The game's title, inked on the journal's cover. */
  setTitle(title: string): void {
    this.journal.title = title;
  }

  private panel(name: PanelName, cls: string, id: string, redraw: () => void): HTMLElement {
    this.hide(name);
    const panel = el('div', `screen ${cls}${this.again ? ' again' : ''}`, this.root, { 'data-combos-ui-region': 'modal', 'data-combos-ui-id': id });
    this.panels[name] = panel;
    this.redraw[name] = redraw;
    return panel;
  }

  private hide(name: PanelName): void {
    this.panels[name]?.remove();
    delete this.panels[name];
    delete this.redraw[name];
  }

  /** Open the journal at a section (or write it again where it is open). */
  private open(section: JournalSection, spread: Omit<JournalSpread, 'section'>, redraw: () => void): void {
    this.journalRedraw = redraw;
    this.journal.show({ section, ...spread });
  }

  private close(section: JournalSection): void {
    if (!this.journal.isShowing(section)) return;
    this.journalRedraw = null;
    this.journal.hide(section);
  }

  /**
   * V33: a key that turns the open journal's pages — PageDown / PageUp, and → / ← unless a slider has the keys —
   * turns them (once a press, not as the key repeats). True: the key was the journal's.
   */
  turnKey(code: string, repeat = false): boolean {
    const dir = code === 'PageDown' || code === 'ArrowRight' ? 1 : code === 'PageUp' || code === 'ArrowLeft' ? -1 : 0;
    if (!dir || !this.journal.active) return false;
    if ((code === 'ArrowRight' || code === 'ArrowLeft') && document.activeElement instanceof HTMLInputElement) return false;
    if (!repeat) this.journal.turnPage(dir);
    return true;
  }

  /** The language changed: every screen on show is drawn again in it. */
  relocalize(): void {
    this.again = true;
    try {
      for (const name of Object.keys(this.redraw) as PanelName[]) this.redraw[name]?.();
      this.journalRedraw?.();
    } finally {
      this.again = false;
    }
  }

  // ---- the journal's handwriting ---------------------------------------------------------------------------------

  /**
   * A line of the memo: its box, its words. Pointed at, a pencil line runs under the words; pressed, the box is ticked
   * and what it does follows a moment later. `confirm`: the first press only asks (the words change, in red pencil).
   */
  private item(parent: HTMLElement | null, text: string, cls: string, id: string, onClick: () => void, confirm?: string): HTMLButtonElement {
    const b = el('button', `jp-item ${cls}`.trim(), parent ?? undefined, { type: 'button' });
    b.innerHTML = BOX;
    const words = el('span', 'jp-text', b);
    const label = document.createTextNode(text);
    words.append(label);
    words.insertAdjacentHTML('beforeend', UNDER);
    b.setAttribute('data-combos-ui-region', 'controls');
    b.setAttribute('data-combos-ui-id', id);
    let armed = false;
    let timer = 0;
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (b.classList.contains('ticked')) return;
      if (confirm && !armed) {
        armed = true;
        b.classList.add('armed');
        label.textContent = confirm;
        this.onSound?.('scribble');
        timer = window.setTimeout(() => {
          armed = false;
          b.classList.remove('armed');
          label.textContent = text;
        }, 3200);
        return;
      }
      if (this.ticking) return;
      window.clearTimeout(timer);
      this.ticking = true;
      b.classList.add('ticked');
      this.onSound?.('pencilTick');
      afterTick(() => {
        this.ticking = false;
        onClick();
      });
    });
    return b;
  }

  /** The date at the top of a page, underlined with a wavy line. */
  private dateLine(text: string): HTMLElement {
    const date = el('div', 'jp-date');
    el('span', '', date).textContent = text;
    date.insertAdjacentHTML('beforeend', WAVE);
    return date;
  }

  /**
   * The controls, one per line, jotted on the sticky note (V27, the user: "我希望是随笔记下的小便签一样的感觉"): the
   * control, a pencil dash, what it does — a line of handwriting each, not a table; each line set a little off and
   * turned a little, as written in a hurry.
   */
  private controlsHelp(parent: HTMLElement): void {
    const help = el('div', 'controls-help', parent);
    // (V32, the user: "这里的介绍缩短": a word or two per control, each on one line of the narrow note; its characters are
    // all in the note's own brush subset, LifeNote)
    const rows: ReadonlyArray<readonly [string, string]> = this.touch
      ? [['左下摇杆', '行走'], ['滑动屏幕', '环顾四周'], ['轻触 / 拖动', '互动'], ['转动手机', '陀螺仪（设置中开启）'], ['暂停按钮', '暂停与设置']]
      : [['W A S D', '行走'], ['鼠标', '环顾四周'], ['点击 / 拖动', '互动'], ['滚轮 / Q E', '操作手中物'], ['～ / F2', '控制台'], ['Esc', '暂停与设置']];
    rows.forEach(([key, text], i) => {
      const row = el('div', 'help-row', help);
      row.style.setProperty('--row-tilt', `${[-0.7, 0.5, -0.3, 0.8, -0.6, 0.35][i % 6]}deg`);
      row.style.setProperty('--row-shift', `${[0.1, 0.55, 0, 0.35, 0.7, 0.2][i % 6]}em`);
      keyLabel(el('span', 'help-key', row), t(key));
      el('span', 'help-dash', row).innerHTML = `<svg viewBox="0 0 20 8" preserveAspectRatio="none" aria-hidden="true"><path d="${DASHES[i % DASHES.length]}"/></svg>`;
      el('span', 'help-text', row).textContent = t(text);
    });
  }

  /** The photograph from the start of the journey (the yard's gate), an old print taped in; pressed, it comes alive. */
  private photo(caption?: string): HTMLElement {
    const fig = el('figure', 'jp-photo');
    const print = el('div', 'jp-print', fig);
    const paper = el('div', 'jp-print-paper', print);
    paper.style.clipPath = DECKLE;
    const img = el('img', '', paper, { alt: caption ? tr(caption) : '', draggable: 'false', decoding: 'async' });
    img.src = new URL('ui/journal/photo.webp', document.baseURI).href;
    if (caption) el('figcaption', 'jp-caption', fig).textContent = tr(caption);
    {
      fig.tabIndex = 0;
      fig.setAttribute('role', 'button');
      fig.setAttribute('aria-pressed', 'false');
      fig.setAttribute('data-combos-ui-id', 'journal-photo');
      const toggle = () => {
        const alive = fig.classList.toggle('alive');
        fig.setAttribute('aria-pressed', String(alive));
        this.onSound?.(alive ? 'photoAlive' : 'pencilTick');
      };
      fig.addEventListener('click', (e) => {
        e.stopPropagation();
        toggle();
      });
      fig.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        toggle();
      });
    }
    return fig;
  }

  /** The sticky note with the controls, a strip of tape holding it to the cover. */
  private note(): HTMLElement {
    const note = el('div', 'jp-note');
    el('span', 'jp-note-tape', note).setAttribute('aria-hidden', 'true');
    this.controlsHelp(note);
    return note;
  }

  // ---- the main menu ---------------------------------------------------------------------------------------------

  /**
   * The main menu, over the little planet floating still in the middle of space (the 3D view, framed by MenuView):
   * the title above it, and below it the one way in (开始旅程, or 继续旅程 where it was left; Enter too).
   */
  showStart(opts: StartOptions): void {
    const panel = this.panel('start', 'start-screen menu-space', 'start-screen', () => this.showStart(opts));
    // (the whole window is the menu's, but only its words take the pointer: the planet is the 3D view behind)
    panel.dataset.combosUiCritical = 'false';
    const top = el('div', 'menu-band top', panel);
    titleBlock(el('h1', 'screen-title menu-title', top, { 'data-combos-ui-region': 'text', 'data-combos-ui-id': 'menu-title' }), opts.title, 'light', !this.again, true);
    // (the room the planet takes in the middle)
    el('div', 'menu-planet', panel);
    const bottom = el('div', 'menu-band bottom', panel);
    const actions = el('div', 'menu-actions', bottom, { 'data-combos-ui-region': 'modal', 'data-combos-ui-id': 'start-menu' });
    const resume = opts.hasSave && opts.onContinue ? opts.onContinue : null;
    const main = button(actions, '', 'menu-main', resume ? 'continue-button' : 'start-button', () => (resume ? resume() : opts.onStart()));
    el('span', 'menu-main-text', main).textContent = resume ? t('继续旅程') : t('开始旅程');
    // (how to look at the planet: turn it, draw it closer to see its little buildings, V19)
    el('div', 'menu-hint', bottom, { 'data-combos-ui-region': 'text', 'data-combos-ui-id': 'menu-hint', 'data-combos-ui-critical': 'false' }).textContent =
      this.touch ? t('拖动转动星球 · 双指放大') : t('拖动转动星球 · 滚轮放大');
  }

  /** The planet is drawn close in the menu (V19): the title and the way in step back. */
  setMenuZoomed(on: boolean): void {
    const panel = this.panels.start;
    if (panel && panel.classList.contains('zoomed') !== on) panel.classList.toggle('zoomed', on);
  }

  /** The menu's words go: at once, or fading out over `ms` (the planet already drawing away behind them). */
  hideStart(ms = 0): void {
    const panel = this.panels.start;
    if (!panel || ms <= 0) {
      this.hide('start');
      return;
    }
    delete this.panels.start;
    delete this.redraw.start;
    panel.style.setProperty('--menu-out', `${ms}ms`);
    panel.classList.add('leaving');
    window.setTimeout(() => panel.remove(), ms);
  }

  get startVisible(): boolean {
    return this.panels.start !== undefined;
  }

  // ---- the journal: pause ----------------------------------------------------------------------------------------

  /**
   * The pause, opened in the journal: inside the cover the photograph from the start of the journey and the controls
   * on a sticky note; on the first page the date (the memory's year and title) and the memo — 继续, 设置, 保存并返回主菜单,
   * 从头开始 (which asks twice) — signed off at the bottom. One page at a time, the memo comes first and the photograph
   * with the note on the page after it (V33: each on a page of its own, none of it squeezed or scrolled).
   */
  showPause(opts: PauseOptions): void {
    this.open('pause', { cover: true, write: (mode) => this.writePause(mode, opts) }, () => this.showPause(opts));
  }

  private writePause(mode: JournalMode, opts: PauseOptions): JournalWriting {
    const keepsake = (newPage: boolean): JournalBlock[] => [
      { el: this.photo(opts.photo?.caption), shrink: true, newPage },
      { el: this.note() },
    ];
    const memo: JournalBlock[] = [];
    const first = mode === 'spread';
    if (opts.label) memo.push({ el: this.dateLine(tr(opts.label)), keepWithNext: true });
    const title = el('h2', 'jp-title screen-title');
    title.textContent = t('暂停');
    memo.push({ el: title, keepWithNext: true });
    const list = el('div', 'jp-memo');
    this.item(list, t('继续'), 'primary', 'resume-button', () => opts.onResume());
    this.item(list, t('设置'), '', 'settings-button', () => opts.onSettings());
    this.item(list, t('保存并返回主菜单'), '', 'menu-button', () => opts.onMainMenu());
    this.item(list, t('从头开始'), 'ghost', 'restart-button', () => opts.onRestart(), t('再点一次：清除进度并从头开始'));
    memo.push({ el: list });
    // (two to an opening the memo begins the right-hand page, after the inside of the cover)
    memo[0]!.newPage = first;
    const memoPage = first ? 1 : 0;
    return {
      cls: 'pause-screen',
      blocks: first ? [...keepsake(false), ...memo] : [...memo, ...keepsake(true)],
      foot: ({ index }) => {
        if (index !== memoPage) return null;
        const sign = el('div', 'jp-sign');
        sign.textContent = t('回忆停在这里，等你回来');
        return sign;
      },
    };
  }

  hidePause(): void {
    this.close('pause');
  }

  get pauseVisible(): boolean {
    return this.journal.isShowing('pause');
  }

  // ---- the journal: settings -------------------------------------------------------------------------------------

  /**
   * The settings, a page further in: sound (and a touch screen's view) on the left, the view, the words and the
   * picture on the right; sliders are pencil lines with a marker filling them, switches and choices ring their word.
   */
  showSettings(opts: SettingsOptions): void {
    const s: GameSettings = { ...opts.settings };
    const commit = () => opts.onChange({ ...s });
    // (a redraw shows the settings as last changed)
    this.open('settings', { write: () => this.writeSettings(s, opts, commit) }, () => this.showSettings({ ...opts, settings: s }));
  }

  /**
   * The settings, one per line, in the order they are read (V33: laid out by the journal over as many pages as they
   * take — sound, a touch screen's view, the view, the words and the picture — with 完成 at the foot of each
   * right-hand page).
   */
  private writeSettings(s: GameSettings, opts: SettingsOptions, commit: () => void): JournalWriting {
    const blocks: JournalBlock[] = [];
    const heading = el('h2', 'jp-title screen-title');
    heading.textContent = t('设置');
    blocks.push({ el: heading, keepWithNext: true });
    /** Every row and line is a piece of its own: it goes on wherever the page before is full. */
    const add = <T extends HTMLElement>(row: T): T => {
      blocks.push({ el: row });
      return row;
    };
    const off = t('关');
    const pct = (v: number) => t('{value}%', { value: Math.round(v * 100) });
    const label = (row: HTMLElement, text: string) => { el('span', 'jp-label set-label', row).textContent = t(text); };
    const range = (text: string, id: string, min: number, max: number, step: number, get: () => number, set: (v: number) => void, fmt: (v: number) => string): HTMLElement => {
      const row = add(el('label', 'jp-row'));
      label(row, text);
      const input = el('input', 'jp-range', row, { type: 'range', min: String(min), max: String(max), step: String(step) });
      input.value = String(get());
      const value = el('span', 'jp-value', row);
      value.textContent = fmt(get());
      const paint = () => input.style.setProperty('--fill', `${(((Number(input.value) - min) / (max - min)) * 100).toFixed(1)}%`);
      paint();
      input.setAttribute('data-combos-ui-region', 'controls');
      input.setAttribute('data-combos-ui-id', id);
      input.addEventListener('input', () => {
        set(Number(input.value));
        value.textContent = fmt(get());
        paint();
        commit();
      });
      input.addEventListener('pointerdown', (e) => e.stopPropagation());
      return row;
    };
    /** A switch: both words written, the one in effect ringed; a press anywhere on it turns it over. */
    const toggle = (text: string, id: string, get: () => boolean, set: (v: boolean) => void, on: string, offText: string) => {
      const row = add(el('div', 'jp-row'));
      label(row, text);
      const b = el('button', 'jp-toggle', row, { type: 'button' });
      const yes = choiceWord(b, t(on));
      const no = choiceWord(b, t(offText));
      const paint = () => {
        yes.classList.toggle('on', get());
        no.classList.toggle('on', !get());
        b.setAttribute('aria-pressed', String(get()));
      };
      paint();
      b.setAttribute('data-combos-ui-region', 'controls');
      b.setAttribute('data-combos-ui-id', id);
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        set(!get());
        paint();
        commit();
        this.onSound?.('pencilTick');
      });
    };
    /** A choice of several: each word a button, the chosen one ringed. */
    const choices = <T extends string>(text: string, idOf: (v: T) => string, list: Array<[T, string]>, get: () => T, pick: (v: T) => void): { row: HTMLElement; paint: () => void } => {
      const row = add(el('div', 'jp-row'));
      label(row, text);
      const box = el('span', 'jp-choices set-choices', row);
      const words = list.map(([value, word]) => {
        const c = choiceWord(box, t(word), 'button');
        c.setAttribute('data-combos-ui-region', 'controls');
        c.setAttribute('data-combos-ui-id', idOf(value));
        c.addEventListener('click', (e) => {
          e.stopPropagation();
          pick(value);
          paint();
          this.onSound?.('pencilTick');
        });
        return c;
      });
      const paint = () => words.forEach((c, i) => c.classList.toggle('on', list[i]![0] === get()));
      paint();
      return { row, paint };
    };
    /** A word to follow elsewhere (the languages, the credits), underlined. */
    const link = (text: string, id: string, words: string, onClick: () => void, icon = '') => {
      const row = add(el('div', 'jp-row'));
      label(row, text);
      const b = el('button', 'jp-link', row, { type: 'button' });
      if (icon) b.insertAdjacentHTML('beforeend', icon);
      const span = el('span', 'jp-text', b);
      span.append(document.createTextNode(words));
      span.insertAdjacentHTML('beforeend', UNDER);
      b.setAttribute('data-combos-ui-region', 'controls');
      b.setAttribute('data-combos-ui-id', id);
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this.onSound?.('pencilTick');
        onClick();
      });
      return b;
    };
    const factor = (v: number) => t('{value}×', { value: formatFixed(v, 2) });
    const degrees = (v: number) => t('{value}°', { value: formatFixed(v, v % 1 === 0 ? 0 : 1) });

    {
      if (opts.onLanguage) {
        const b = link('语言', 'language-open', currentInfo().native, () => opts.onLanguage?.(), GLOBE);
        b.setAttribute('aria-label', `${t('语言')} · Language · ${currentInfo().native}`);
      }
      range('音量', 'volume-range', 0, 1, 0.05, () => s.volume, (v) => { s.volume = v; }, pct);
      range('音乐', 'music-range', 0, 1, 0.05, () => s.musicVolume, (v) => { s.musicVolume = v; }, (v) => (v <= 0 ? off : pct(v)));
      range('环境音', 'ambient-range', 0, 1, 0.05, () => s.ambientVolume, (v) => { s.ambientVolume = v; }, (v) => (v <= 0 ? off : pct(v)));
      range('交互音效', 'sfx-range', 0, 1, 0.05, () => s.sfxVolume, (v) => { s.sfxVolume = v; }, (v) => (v <= 0 ? off : pct(v)));
      toggle('声音', 'mute-toggle', () => !s.muted, (v) => { s.muted = !v; }, '开', '关');
      if (opts.touch) {
        const touch = opts.touch;
        range('触屏灵敏度', 'touch-sensitivity-range', 0.3, 2.5, 0.05, () => s.touchSensitivity, (v) => { s.touchSensitivity = v; }, factor);
        // How the view turns: swipes, the phone's motion, or both (the motion asks for the sensor from this tap).
        const modes = choices<LookMode>('视角控制', (m) => `look-mode-${m}`, [['touch', '触屏'], ['gyro', '陀螺仪'], ['hybrid', '混合']], () => s.lookMode, (mode) => {
          if (mode === 'touch') touch.useTouch();
          else if (touch.gyroStatus() === 'active') {
            s.lookMode = mode;
            commit();
          } else touch.enableGyro(mode);
          refresh();
        });
        const gRow = add(el('div', 'jp-row'));
        label(gRow, '陀螺仪');
        const gyroButton = choiceWord(gRow, '', 'button');
        gyroButton.classList.add('on');
        gyroButton.setAttribute('data-combos-ui-region', 'controls');
        gyroButton.setAttribute('data-combos-ui-id', 'gyro-toggle');
        gyroButton.addEventListener('click', (e) => {
          e.stopPropagation();
          if (touch.gyroStatus() === 'active' || touch.gyroStatus() === 'waiting') touch.useTouch();
          else touch.enableGyro(s.lookMode === 'gyro' ? 'gyro' : 'hybrid');
          refresh(gyroButton);
        });
        const status = add(el('div', 'jp-line', undefined, { 'data-combos-ui-region': 'text', 'data-combos-ui-id': 'gyro-status', 'aria-live': 'polite' }));
        const cRow = add(el('div', 'jp-row'));
        label(cRow, '校准');
        const recenter = choiceWord(cRow, t('重新校准视角'), 'button');
        recenter.setAttribute('data-combos-ui-region', 'controls');
        recenter.setAttribute('data-combos-ui-id', 'gyro-recenter');
        recenter.addEventListener('click', (e) => {
          e.stopPropagation();
          touch.recalibrate();
        });
        const tuning = [
          range('陀螺仪灵敏度', 'gyro-sensitivity-range', 0.5, 3, 0.05, () => s.gyroSensitivity, (v) => { s.gyroSensitivity = v; }, factor),
          range('陀螺仪死区', 'gyro-deadzone-range', 0, 8, 0.5, () => s.gyroDeadzone, (v) => { s.gyroDeadzone = v; }, degrees),
          range('平滑', 'gyro-smoothing-range', 0, 1, 0.05, () => s.gyroSmoothing, (v) => { s.gyroSmoothing = v; }, pct),
          range('水平范围', 'gyro-range-x', 20, 150, 5, () => s.gyroRangeX, (v) => { s.gyroRangeX = v; }, degrees),
          range('垂直范围', 'gyro-range-y', 10, 75, 5, () => s.gyroRangeY, (v) => { s.gyroRangeY = v; }, degrees),
        ];
        let written = false;
        const refresh = (keep: HTMLElement = modes.row) => {
          const st = touch.gyroStatus();
          const on = st === 'active' || st === 'waiting' || st === 'requesting';
          const shown = [status, cRow, ...tuning].map((row) => !row.hidden).join();
          s.lookMode = touch.lookMode();
          modes.paint();
          const words = gyroButton.firstChild;
          if (words) words.textContent = on ? t('关闭陀螺仪') : t('启用陀螺仪');
          status.textContent = gyroStatusText(st);
          status.hidden = !GYRO_STATUS[st];
          cRow.hidden = st !== 'active';
          for (const row of tuning) row.hidden = !on;
          // (rows shown or hidden: the pages are laid out again, open where the player is working)
          if (written && shown !== [status, cRow, ...tuning].map((row) => !row.hidden).join()) this.journal.reflow(keep);
        };
        this.touchRefresh = () => refresh();
        refresh();
        written = true;
      }
    }
    {
      if (!this.touch) range('鼠标灵敏度', 'sensitivity-range', 0.3, 2.5, 0.05, () => s.sensitivity, (v) => { s.sensitivity = v; }, factor);
      toggle('垂直反转', 'invert-toggle', () => s.invertY, (v) => { s.invertY = v; }, '开', '关');
      range('文字大小', 'text-size-range', 0.7, 1.5, 0.05, () => s.textSize, (v) => { s.textSize = v; }, pct);
      range('文字透明度', 'text-opacity-range', 0.4, 1, 0.05, () => s.textOpacity, (v) => { s.textOpacity = v; }, pct);
      range('视野', 'fov-range', -10, 20, 1, () => s.fovOffset, (v) => { s.fovOffset = v; }, (v) => (v === 0 ? t('默认') : t('{value}°', { value: `${v > 0 ? '+' : ''}${v}` })));
      toggle('操作提示', 'hints-toggle', () => s.showHints, (v) => { s.showHints = v; }, '显示', '隐藏');
      toggle('镜头晃动', 'camera-motion-toggle', () => s.cameraMotion, (v) => { s.cameraMotion = v; }, '开', '关（防晕）');
      range('特效强度', 'effects-range', 0, 1, 0.05, () => s.effectsIntensity, (v) => { s.effectsIntensity = v; }, (v) => (v <= 0 ? t('最弱') : pct(v)));
      choices<GameSettings['quality']>('画质', (q) => `quality-${q}`, [['auto', '自动'], ['high', '高'], ['low', '低']], () => s.quality, (q) => { s.quality = q; commit(); });
      if (opts.onCredits) link('致谢', 'credits-open', t('音乐与模型来源'), () => opts.onCredits?.());
    }
    return {
      cls: 'settings-screen',
      blocks,
      // (the way out at the foot of every right-hand page, so it is never a page away)
      foot: ({ slot }) => (slot === 'left' ? null : this.item(null, t('完成'), 'primary', 'settings-close', () => opts.onClose())),
    };
  }

  hideSettings(): void {
    this.close('settings');
    this.touchRefresh = null;
  }

  /** The phone's motion answered (or fell silent): the settings show it. */
  refreshTouch(): void {
    if (this.journal.isShowing('settings')) this.touchRefresh?.();
  }

  get settingsVisible(): boolean {
    return this.journal.isShowing('settings');
  }

  // ---- the journal: languages ------------------------------------------------------------------------------------

  /**
   * The language picker, a list down the pages: every language by its own name (and its English one), the current one
   * filled in and marked; the journal opens at the page it is on. A choice applies at once.
   */
  showLanguages(opts: LanguageOptions): void {
    this.open('languages', { write: () => this.writeLanguages(opts) }, () => this.showLanguages(opts));
  }

  private writeLanguages(opts: LanguageOptions): JournalWriting {
    const blocks: JournalBlock[] = [];
    const heading = el('h2', 'jp-title screen-title');
    heading.textContent = t('语言');
    blocks.push({ el: heading, keepWithNext: true });
    // (the English word too, for a player who does not read the language the game opened in)
    if (currentLanguage() !== 'en') {
      const sub = el('div', 'jp-sub');
      sub.textContent = 'Language';
      blocks.push({ el: sub, keepWithNext: true });
    }
    const current = currentLanguage();
    let focus: HTMLElement | undefined;
    for (const l of LANGUAGES) {
      const card = el('button', `jp-lang lang-card${l.code === current ? ' current' : ''}`, undefined, { type: 'button', 'aria-pressed': String(l.code === current), lang: l.code, dir: l.dir, 'data-lang': l.code });
      card.innerHTML = DOT;
      const name = el('span', 'lang-native', card);
      name.textContent = l.native;
      // (in the hand where it writes the whole name: letters, Cyrillic, 简体中文; else the language's own face)
      name.style.fontFamily = l.script === 'latin' || l.code === 'zh-CN' ? `"LifeHand", ${l.sans}` : l.sans;
      el('span', 'lang-english', card, { lang: 'en', dir: 'ltr' }).textContent = l.english;
      card.setAttribute('data-combos-ui-region', 'controls');
      card.setAttribute('data-combos-ui-id', `language-${l.code}`);
      card.setAttribute('aria-label', `${l.native} · ${l.english}`);
      card.addEventListener('click', (e) => {
        e.stopPropagation();
        this.onSound?.('pencilTick');
        opts.onPick(l.code);
      });
      if (l.code === current) focus = card;
      blocks.push({ el: card });
    }
    return {
      cls: 'language-screen',
      blocks,
      focus,
      foot: ({ slot }) => (slot === 'left' ? null : this.item(null, t('返回'), 'primary', 'language-close', () => opts.onClose())),
    };
  }

  hideLanguages(): void {
    this.close('languages');
  }

  get languagesVisible(): boolean {
    return this.journal.isShowing('languages');
  }

  // ---- the journal: credits --------------------------------------------------------------------------------------

  /** Sources and licences of the music and models (CC BY tracks must be credited where players can see it). */
  showCredits(entries: readonly CreditEntry[], onClose: () => void): void {
    this.open('credits', { write: () => this.writeCredits(entries, onClose) }, () => this.showCredits(entries, onClose));
  }

  /** The credits down the pages, group by group (a group's name never left alone at the foot of a page). */
  private writeCredits(entries: readonly CreditEntry[], onClose: () => void): JournalWriting {
    const blocks: JournalBlock[] = [];
    const heading = el('h2', 'jp-title screen-title');
    heading.textContent = t('音乐与模型来源');
    blocks.push({ el: heading, keepWithNext: true });
    let group = '';
    for (const e of entries) {
      if (e.group !== group) {
        group = e.group;
        const g = el('div', 'credits-group');
        g.textContent = tr(group);
        blocks.push({ el: g, keepWithNext: true });
      }
      const row = el('div', 'credits-row');
      el('div', 'credits-title', row).textContent = tr(e.title);
      el('div', 'credits-meta', row).textContent = `${tr(e.author)} · ${tr(e.license)}`;
      if (e.note) el('div', 'credits-note', row).textContent = tr(e.note);
      if (e.url) {
        const a = el('a', 'credits-link', row, { href: e.url, target: '_blank', rel: 'noopener', dir: 'ltr' }) as HTMLAnchorElement;
        a.textContent = e.url.replace(/^https?:\/\//, '');
        a.addEventListener('click', (ev) => ev.stopPropagation());
      }
      blocks.push({ el: row });
    }
    return {
      cls: 'credits-screen jp-credits',
      blocks,
      foot: ({ slot }) => (slot === 'left' ? null : this.item(null, t('返回'), 'primary', 'credits-close', () => {
        this.hideCredits();
        onClose();
      })),
    };
  }

  hideCredits(): void {
    this.close('credits');
  }

  get creditsVisible(): boolean {
    return this.journal.isShowing('credits');
  }

  // ---- the end ---------------------------------------------------------------------------------------------------

  showEnd(title: string, body: string, onRestart: () => void, onMainMenu: () => void, credits?: string): void {
    const panel = this.panel('end', 'end-screen', 'end-screen', () => this.showEnd(title, body, onRestart, onMainMenu, credits));
    titleBlock(el('div', 'screen-title end-title', panel), title, 'light', false);
    const bodyEl = el('div', 'screen-body', panel);
    for (const line of tr(body).split('\n')) el('p', '', bodyEl).textContent = line;
    const buttons = el('div', 'screen-buttons', panel);
    button(buttons, t('再走一遍'), 'primary', 'restart-button', () => onRestart());
    button(buttons, t('返回主菜单'), '', 'menu-button', () => onMainMenu());
    if (credits) el('div', 'screen-foot', panel).textContent = credits;
  }

  hideEnd(): void {
    this.hide('end');
  }

  hideAll(): void {
    this.hideStart();
    this.hideEnd();
    this.touchRefresh = null;
    this.journalRedraw = null;
    this.journal.hideAll();
  }
}
