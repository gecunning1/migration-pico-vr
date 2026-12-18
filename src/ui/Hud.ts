import { hint } from '../core/Hints';
import { localDigits, t, tr } from '../i18n';
import { Hourglass } from './Hourglass';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, parent?: HTMLElement, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  parent?.appendChild(node);
  return node;
}

export { el };

export type CrosshairMode = 'hidden' | 'dot' | 'target' | 'grab';

/** On-screen prompt for a hand-held prop: where it is and how to work it without aiming. */
export interface GesturePrompt {
  /** Viewport position of the prop (CSS pixels). */
  x: number;
  y: number;
  /**
   * slide: arrow along `angle`; turn: drag sideways / wheel; press: hold the button; sweep: hold it and move the mouse
   * back and forth (V18); closer: it is marked but still out of reach, walk up to it first (V32).
   */
  kind: 'slide' | 'turn' | 'press' | 'sweep' | 'drag' | 'click' | 'closer';
  /** Screen direction of a slide in degrees (0 = right, 90 = down). */
  angle: number;
  grabbing: boolean;
}

const GESTURE_TEXT: Record<GesturePrompt['kind'], string> = {
  slide: '按住鼠标拖 · 或滚动滚轮 / Q E',
  turn: '按住鼠标左右拖 · 或滚动滚轮 / Q E',
  press: '按住鼠标左键',
  sweep: '按住它，来回移动鼠标',
  drag: '按住它，拖到发光的地方',
  click: '点击它',
  closer: '再走近一些',
};
/** The same gestures with a finger. */
const GESTURE_TOUCH: Record<GesturePrompt['kind'], string> = {
  slide: '按住拖动',
  turn: '按住左右拖动',
  press: '按住',
  sweep: '按住它，手指来回滑动',
  drag: '按住它，拖到发光的地方',
  click: '点一下它',
  closer: '再走近一些',
};

/**
 * Minimal, literary HUD: almost everything the player reads lives in the 3D world. Texts come in as written (the
 * Chinese of the data and the code) and are shown in the current language; `relocalize` redraws them in a new one.
 */
export class Hud {
  readonly root: HTMLElement;
  private readonly crosshair: HTMLElement;
  private readonly letterbox: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly caption: HTMLElement;
  private readonly captionTitle: HTMLElement;
  private readonly captionBody: HTMLElement;
  private readonly captionSource: HTMLElement;
  private readonly chapter: HTMLElement;
  /** The hourglass in the corner: how much of the memory is done; it turns over when the memory is over. */
  readonly hourglass: Hourglass;
  private readonly toastEl: HTMLElement;
  private readonly fadeEl: HTMLElement;
  private readonly openingEl: HTMLElement;
  private readonly openingTitle: HTMLElement;
  private readonly openingSub: HTMLElement;
  private readonly skipEl: HTMLElement;
  private readonly perfEl: HTMLElement;
  private readonly gestureEl: HTMLElement;
  private readonly gestureArrow: HTMLElement;
  private readonly gestureText: HTMLElement;
  private readonly tagEl: HTMLElement;
  private readonly tagLabel: HTMLElement;
  private tagText = '';
  private gestureKind = '';
  /** A touch screen is in use: the prompts speak of fingers, not of the mouse and the keys. */
  private touch = false;
  private chapterTimer = 0;
  private toastTimer = 0;
  private toastText = '';
  private hintText = '';
  /** What is on show, as given (redrawn by `relocalize`). */
  private shown: {
    caption: [string, string, string | undefined] | null;
    chapter: [string, number, string, string | undefined] | null;
    opening: [string, string] | null;
    title: [string, string] | null;
  } = { caption: null, chapter: null, opening: null, title: null };
  /** The console holds the chapter card on screen (to place it). */
  private chapterPinned = false;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'ui-layer', parent);
    el('div', 'vignette', this.root, { 'data-combos-ui-region': 'decorative', 'data-combos-ui-critical': 'false' });
    this.letterbox = el('div', 'letterbox', this.root, { 'data-combos-ui-region': 'decorative', 'data-combos-ui-id': 'letterbox', 'data-combos-ui-critical': 'false' });
    el('div', 'letterbox-bar top', this.letterbox);
    el('div', 'letterbox-bar bottom', this.letterbox);
    this.fadeEl = el('div', 'fade', this.root);
    this.crosshair = el('div', 'crosshair hidden', this.root, { 'data-combos-ui-region': 'decorative', 'data-combos-ui-id': 'crosshair', 'data-combos-ui-critical': 'false' });
    this.gestureEl = el('div', 'gesture', this.root, { 'data-combos-ui-region': 'hud', 'data-combos-ui-id': 'hand-gesture', 'data-combos-ui-critical': 'false' });
    el('div', 'gesture-ring', this.gestureEl);
    this.gestureArrow = el('div', 'gesture-arrow', this.gestureEl);
    el('span', '', this.gestureArrow);
    // (back and forth: a double arrow rocking from side to side)
    el('span', '', el('div', 'gesture-sweep', this.gestureEl));
    this.gestureText = el('div', 'gesture-text', this.gestureEl);
    this.tagEl = el('div', 'guide-tag', this.root, { 'data-combos-ui-region': 'text', 'data-combos-ui-id': 'guide-tag', 'data-combos-ui-critical': 'false' });
    this.tagLabel = el('span', '', this.tagEl);
    this.chapter = el('div', 'chapter', this.root, { 'data-combos-ui-region': 'hud', 'data-combos-ui-id': 'chapter-card', 'data-combos-ui-critical': 'false' });
    this.hourglass = new Hourglass(this.root);
    this.toastEl = el('div', 'toast', this.root, { 'data-combos-ui-region': 'text', 'data-combos-ui-id': 'toast', 'data-combos-ui-critical': 'false' });
    this.caption = el('div', 'caption', this.root, { 'data-combos-ui-region': 'text', 'data-combos-ui-id': 'data-caption' });
    this.captionTitle = el('div', 'caption-title', this.caption);
    this.captionBody = el('div', 'caption-body', this.caption);
    this.captionSource = el('div', 'caption-source', this.caption);
    this.hint = el('div', 'hint', this.root, { 'data-combos-ui-region': 'text', 'data-combos-ui-id': 'interaction-hint' });
    this.openingEl = el('div', 'opening-line', this.root, { 'data-combos-ui-region': 'text', 'data-combos-ui-id': 'opening-line', 'data-combos-ui-critical': 'false' });
    this.openingTitle = el('div', 'opening-title', this.root, { 'data-combos-ui-region': 'text', 'data-combos-ui-id': 'opening-title', 'data-combos-ui-critical': 'false' });
    this.openingSub = el('div', 'opening-sub', this.root, { 'data-combos-ui-region': 'text', 'data-combos-ui-id': 'opening-subtitle', 'data-combos-ui-critical': 'false' });
    this.skipEl = el('div', 'skip-hint', this.root, { 'data-combos-ui-region': 'text', 'data-combos-ui-id': 'skip-hint', 'data-combos-ui-critical': 'false' });
    this.skipEl.textContent = this.skipText();
    this.perfEl = el('div', 'perf-panel', this.root, { 'data-combos-ui-region': 'decorative', 'data-combos-ui-id': 'perf-panel', 'data-combos-ui-critical': 'false' });
  }

  private skipText(): string {
    return this.touch ? t('轻触画面跳过') : t('点击画面 或 按空格键 跳过');
  }

  /** Keyboard and mouse, or a touch screen: the prompts follow. */
  setTouch(on: boolean): void {
    if (on === this.touch) return;
    this.touch = on;
    this.skipEl.textContent = this.skipText();
    this.gestureKind = '';
  }

  /** Performance monitor overlay (F3); null hides it. */
  setPerf(text: string | null): void {
    this.perfEl.classList.toggle('show', text !== null);
    if (text !== null && this.perfEl.textContent !== text) this.perfEl.textContent = text;
  }

  /** Cinematic bars while a finished memory is shown. */
  setLetterbox(on: boolean): void {
    if (this.letterbox.classList.contains('show') !== on) this.letterbox.classList.toggle('show', on);
  }

  setCrosshair(mode: CrosshairMode): void {
    this.crosshair.className = `crosshair ${mode}`;
  }

  /** Prompt beside a hand-held prop (null hides it). */
  setGesture(g: GesturePrompt | null): void {
    this.gestureEl.classList.toggle('show', g !== null);
    if (!g) return;
    this.gestureEl.style.transform = `translate(${g.x.toFixed(1)}px, ${g.y.toFixed(1)}px)`;
    this.gestureArrow.style.transform = `rotate(${g.angle.toFixed(1)}deg)`;
    const kind = `${g.kind}${g.grabbing ? ':grab' : ''}`;
    if (kind !== this.gestureKind) {
      this.gestureKind = kind;
      this.gestureEl.dataset.kind = g.kind;
      this.gestureEl.classList.toggle('grabbing', g.grabbing);
      // (V24: the words as the console has them, world.json hints `gesture.<kind>`; V32: too far yet, the bottom's
      // own word to come closer, `closer`, for mouse and fingers alike)
      this.gestureText.textContent = g.kind === 'closer'
        ? hint('closer', GESTURE_TEXT.closer)
        : hint(`gesture.${g.kind}${this.touch ? 'Touch' : ''}`, (this.touch ? GESTURE_TOUCH : GESTURE_TEXT)[g.kind]);
    }
  }

  /** The word floating over the thing that can be taken, at its point on screen (null hides it where it was). */
  setTag(tag: { text: string; x: number; y: number } | null): void {
    this.tagEl.classList.toggle('show', tag !== null);
    if (!tag) return;
    if (tag.text !== this.tagText) {
      this.tagText = tag.text;
      this.tagLabel.textContent = tr(tag.text);
    }
    this.tagEl.style.transform = `translate(${tag.x.toFixed(1)}px, ${tag.y.toFixed(1)}px)`;
  }

  setHint(text: string | null): void {
    const next = text ?? '';
    if (next === this.hintText) return;
    this.hintText = next;
    // (a hint going away fades out with its words on it; they change only when the next one comes)
    if (next) this.hint.textContent = tr(next);
    this.hint.classList.toggle('show', next.length > 0);
  }

  /** The hint at the foot of the screen now, as given ('' for none): the console's 提示 tab finds its words by it. */
  get currentHint(): string {
    return this.hintText === '\u0000' ? '' : this.hintText;
  }

  showCaption(title: string, body: string, source?: string): void {
    this.shown.caption = [title, body, source];
    this.captionTitle.textContent = tr(title);
    this.captionBody.textContent = tr(body);
    this.captionSource.textContent = source ? tr(source) : '';
    this.caption.classList.add('show');
  }

  hideCaption(): void {
    this.shown.caption = null;
    this.caption.classList.remove('show');
  }

  showChapter(code: string, year: number, title: string, subtitle?: string, again = false): void {
    this.shown.chapter = [code, year, title, subtitle];
    this.chapter.innerHTML = '';
    el('div', 'chapter-code', this.chapter).textContent = `${tr(code)} · ${localDigits(String(year))}`;
    el('div', 'chapter-title', this.chapter).textContent = tr(title);
    if (subtitle) el('div', 'chapter-sub', this.chapter).textContent = tr(subtitle);
    if (again) return;
    this.chapter.classList.add('show');
    window.clearTimeout(this.chapterTimer);
    this.chapterTimer = window.setTimeout(() => {
      if (this.chapterPinned) return;
      this.chapter.classList.remove('show');
      this.shown.chapter = null;
    }, 5200);
  }

  /** The chapter card held on screen (the console places it), or let go to fade as it does. */
  pinChapter(on: boolean): void {
    this.chapterPinned = on;
    this.chapter.classList.toggle('pinned', on);
    if (on) this.chapter.classList.add('show');
  }

  toast(text: string, ms = 2600): void {
    this.toastText = tr(text);
    this.toastEl.textContent = this.toastText;
    this.toastEl.classList.add('show');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastText = '';
      this.toastEl.classList.remove('show');
    }, ms);
  }

  /** Read-only mirror of active DOM HUD overlays so VR world-space UI displays every caption, chapter, and toast. */
  get vrMirror(): {
    caption: { title: string; body: string; source?: string } | null;
    chapter: { code: string; year: number; title: string; subtitle?: string } | null;
    toast: string | null;
  } {
    const c = this.shown.caption;
    const ch = this.shown.chapter;
    return {
      caption: c ? { title: tr(c[0]), body: tr(c[1]), source: c[2] ? tr(c[2]) : undefined } : null,
      chapter: ch ? { code: tr(ch[0]), year: ch[1], title: tr(ch[2]), subtitle: ch[3] ? tr(ch[3]) : undefined } : null,
      toast: this.toastText || null,
    };
  }

  setFade(alpha: number, ms = 600, color?: string): void {
    this.fadeEl.style.transitionDuration = `${ms}ms`;
    this.fadeEl.style.opacity = String(alpha);
    if (color) this.fadeEl.style.background = color;
  }

  openingLine(text: string, style: string, visible: boolean): void {
    if (visible) {
      if (this.shown.opening?.[0] !== text) {
        this.shown.opening = [text, style];
        this.openingEl.textContent = tr(text);
      }
      this.openingEl.dataset.style = style;
    }
    this.openingEl.classList.toggle('show', visible);
  }

  openingTitleCard(title: string, subtitle: string, visible: boolean): void {
    if (this.shown.title?.[0] !== title || this.shown.title[1] !== subtitle) {
      this.shown.title = [title, subtitle];
      this.openingTitle.textContent = tr(title);
      this.openingSub.textContent = tr(subtitle);
    }
    this.openingTitle.classList.toggle('show', visible);
    this.openingSub.classList.toggle('show', visible);
  }

  /** The language changed: everything on show is written again in it. */
  relocalize(): void {
    this.skipEl.textContent = this.skipText();
    const hint = this.hintText;
    this.hintText = '\u0000';
    this.setHint(hint || null);
    this.tagText = '';
    this.gestureKind = '';
    const { caption, chapter, opening, title } = this.shown;
    if (caption) {
      this.captionTitle.textContent = tr(caption[0]);
      this.captionBody.textContent = tr(caption[1]);
      this.captionSource.textContent = caption[2] ? tr(caption[2]) : '';
    }
    if (chapter) this.showChapter(...chapter, true);
    this.hourglass.applyLook();
    if (opening) this.openingEl.textContent = tr(opening[0]);
    if (title) {
      this.openingTitle.textContent = tr(title[0]);
      this.openingSub.textContent = tr(title[1]);
    }
  }

  setSkipHint(visible: boolean): void {
    this.skipEl.classList.toggle('show', visible);
  }

  setPlayingClass(playing: boolean): void {
    this.root.classList.toggle('playing', playing);
  }
}
