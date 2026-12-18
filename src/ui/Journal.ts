import { currentLanguage, localDigits, t, tr } from '../i18n';
import { createTitleMark, titleSubline } from './TitleMark';
import { assetUrl, uiTheme } from './UiTheme';
import './journal.css';

export type JournalSection = 'pause' | 'settings' | 'languages' | 'credits';
/** Where a page lies: the left or the right of the open book, or the one page of a narrow screen. */
export type PageSlot = 'left' | 'right' | 'single';
/** The book's shape: open on two pages, or one page at a time (a narrow screen, a phone held upright). */
export type JournalMode = 'spread' | 'single';

/** A piece of a section's writing: a heading, a line of the memo, a setting, a language, a credit, the photograph. */
export interface JournalBlock {
  el: HTMLElement;
  /** Begins a new page. */
  newPage?: boolean;
  /** A heading: never left at the foot of a page without what follows it. */
  keepWithNext?: boolean;
  /** May be drawn smaller (down to half) so that the pieces of its page fit together (the photograph). */
  shrink?: boolean;
}

/**
 * What a section writes, in the book's shape now (V33, the user: "这里的ui都不要滑动，如果放不下就翻页"): its pieces in
 * reading order, which the journal lays out on as many pages as they take, measured as they are written. A page never
 * scrolls: what does not fit goes on over the page, and the pages are turned at their foot.
 */
export interface JournalWriting {
  /** The section's own class on each of its pages (its look, and the probes'). */
  cls: string;
  blocks: JournalBlock[];
  /** Written at the foot of a page: the way out on each right-hand page, the sign-off under the memo (or nothing). */
  foot?(page: { index: number; slot: PageSlot }): HTMLElement | null;
  /** Opened at the page this piece is on (the language in use). */
  focus?: HTMLElement;
}

/** A section of the journal and how to write it. */
export interface JournalSpread {
  section: JournalSection;
  /** Two to an opening, its first page is the inside of the cover (kraft): the journal's first opening. */
  cover?: boolean;
  /** Its writing, built afresh (live: these very pieces are laid on the pages and used). */
  write(mode: JournalMode): JournalWriting;
}

/** A section laid out on its pages. */
interface Laid {
  spread: JournalSpread;
  mode: JournalMode;
  writing: JournalWriting;
  pages: HTMLElement[];
  /** The page each piece went on. */
  pageOf: Map<HTMLElement, number>;
}

/** The pages open at a place in a section: the left and the right one (one page at a time: `right`). */
interface View {
  left: HTMLElement | null;
  right: HTMLElement | null;
  /** The left page is the inside of the cover. */
  cover: boolean;
}

const NO_VIEW: View = { left: null, right: null, cover: false };

/** Deeper sections lie further into the book: going to one turns pages forward, coming back turns them back. */
const DEPTH: Record<JournalSection, number> = { pause: 0, settings: 1, languages: 2, credits: 2 };
const PAGE_EASE = 'cubic-bezier(0.45, 0.05, 0.3, 1)';

function div(cls: string, parent?: HTMLElement): HTMLDivElement {
  const node = document.createElement('div');
  node.className = cls;
  parent?.appendChild(node);
  return node;
}

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** A page turn's arrow, drawn in pencil (pointing on, to the next page; mirrored for the page before). */
const TURN_ARROW = '<svg viewBox="0 0 40 20" aria-hidden="true"><path d="M3 11.2C11 9.6 20 10.6 34.5 9.4"/><path d="M27.2 3.6C30.6 6.1 33 8 35.6 9.5C32.8 11.3 30.1 13.5 27.6 16.3"/></svg>';
/** Pages laid out for one section at most (a guard against a piece that can never fit). */
const MAX_PAGES = 40;

/**
 * The journal of the pause menu (V14): a worn kraft notebook — in the spirit of the one in What Remains of Edith
 * Finch — that rises into view and opens when the game pauses. Its sections (the pause memo, the settings, the
 * languages, the credits) are written on its pages by hand; going deeper turns a page forward, coming back turns it
 * back, and when nothing is asked of it any more it closes and drops away. Wide windows show it open on two pages (the
 * first opening's left page is the inside of the cover); narrow ones and phones held upright one page at a time.
 *
 * V33: a section is written on as many pages as it takes — its pieces measured on a page of the book's size as they
 * are laid down, what does not fit going on over the page — and nothing on a page ever scrolls. Its pages are turned
 * at their foot (the pencil arrows; PageUp / PageDown and ← / →), the leaf going over as between the sections.
 *
 * Screens says what should be open (`show`, `hide`); the journal gets there from what is open now, one animation at
 * a time (a request in the middle of one hurries it to its end). Its look and timings are the console's 界面 tab
 * (UiTheme): its size, place and tilt, the colours of ink, marker, paper and cover, the photograph and the note.
 */
export class Journal {
  readonly root: HTMLElement;
  /** The game's title (world.json `opening.title`) on the cover. */
  title = '';
  /** A page turned, the cover opened or closed (the game plays the sound). */
  onSound: ((name: 'journalOpen' | 'journalClose' | 'pageTurn') => void) | null = null;
  private readonly parent: HTMLElement;
  private readonly stage: HTMLElement;
  private readonly book: HTMLElement;
  private readonly left: HTMLElement;
  private readonly right: HTMLElement;
  private readonly leaf: HTMLElement;
  private readonly front: HTMLElement;
  private readonly back: HTMLElement;
  private readonly leftCast: HTMLElement;
  private readonly rightCast: HTMLElement;
  /** A page of the book out of sight, where the pieces are measured as they would be written. */
  private readonly measure: HTMLElement;
  private want: JournalSpread | null = null;
  private shown: JournalSpread | null = null;
  /** The section on show laid out on its pages, and the first of them open (two to an opening: an even one). */
  private laid: Laid | null = null;
  private at = 0;
  /** A page of the section on show asked for (turned to next). */
  private wantAt: number | null = null;
  /** The pages are laid out again once the animation under way is over (the window, the fonts changed meanwhile). */
  private dirty = false;
  /** Where the running animation is going (null: closing). */
  private heading: JournalSpread | null | undefined = undefined;
  private running = false;
  private scheduled = false;
  private anims: Animation[] = [];
  private mode: JournalMode = 'spread';
  private pw = 400;
  private ph = 560;
  private viewH = 720;
  /** The page's size and writing the pages were last laid out for (another lays them out again). */
  private sizeKey = '';

  constructor(parent: HTMLElement) {
    this.parent = parent;
    this.root = div('journal', parent);
    this.root.dataset.mode = this.mode;
    // (the world behind stays covered while it is open: a press there does nothing)
    div('journal-backdrop', this.root);
    this.stage = div('journal-stage', this.root);
    this.book = div('journal-book', this.stage);
    this.book.setAttribute('role', 'dialog');
    this.book.setAttribute('aria-modal', 'true');
    div('jr-shadow', this.book);
    div('jr-board jr-back jr-kraft', this.book);
    div('jr-block', this.book);
    div('jr-board jr-front jr-kraft', this.book);
    div('jr-block jr-block-l', this.book);
    this.left = div('jr-page jr-left', this.book);
    this.right = div('jr-page jr-right jr-paper', this.book);
    this.leftCast = div('jr-cast', this.left);
    this.rightCast = div('jr-cast', this.right);
    div('jr-gutter', this.book);
    this.leaf = div('jr-leaf', this.book);
    this.leaf.inert = true;
    this.front = div('jr-face front', this.leaf);
    this.back = div('jr-face back', this.leaf);
    div('jr-shade', this.front);
    div('jr-shade', this.back);
    this.measure = div('jr-page jr-measure', this.book);
    this.measure.setAttribute('aria-hidden', 'true');
    this.measure.inert = true;
    this.root.style.setProperty('--jr-img-cover', assetUrl('ui/journal/cover.webp'));
    this.root.style.setProperty('--jr-img-paper', assetUrl('ui/journal/paper.webp'));
    this.root.style.setProperty('--jr-img-kraft', assetUrl('ui/journal/kraft.webp'));
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.layout()).observe(parent);
    uiTheme.onChange(() => this.layout());
    // (the hand's letters arriving change the words' widths: the pages are laid out again)
    document.fonts?.addEventListener?.('loadingdone', () => this.reflow());
    this.layout();
  }

  // ---- what should be open -------------------------------------------------------------------------------------

  show(spread: JournalSpread): void {
    this.want = spread;
    this.schedule();
  }

  hide(section: JournalSection): void {
    if (this.want?.section !== section) return;
    this.want = null;
    this.schedule();
  }

  hideAll(): void {
    if (!this.want) return;
    this.want = null;
    this.schedule();
  }

  /** The section is open or opening (what Screens reports as visible). */
  isShowing(section: JournalSection): boolean {
    return this.want?.section === section;
  }

  get active(): boolean {
    return this.want !== null || this.shown !== null || this.running;
  }

  /** Open and at rest: nothing turning, nothing asked of it (the world behind may stop being drawn). */
  get settled(): boolean {
    return this.shown !== null && !this.running && this.want?.section === this.shown.section;
  }

  /**
   * Turn the pages of the section on show: on (1) or back (-1), an opening at a time (a page, one page at a time).
   * False when there is no page that way.
   */
  turnPage(step: 1 | -1): boolean {
    const laid = this.laid;
    if (!laid || !this.shown || this.want?.section !== this.shown.section) return false;
    const to = (this.wantAt ?? this.at) + step * (laid.mode === 'spread' ? 2 : 1);
    if (to < 0 || to >= laid.pages.length) return false;
    this.wantAt = to;
    // (a turn asked for while a leaf is still going over: that one lands at once)
    if (this.running) this.hurry();
    this.schedule();
    return true;
  }

  /** Where the section on show is open: its first page open, how many it has (probes, the console). */
  get pageInfo(): { at: number; pages: number; mode: JournalMode } | null {
    return this.laid ? { at: this.at, pages: this.laid.pages.length, mode: this.laid.mode } : null;
  }

  /**
   * What is written on the open section changed size (rows shown or hidden, the fonts arrived): its pages are laid out
   * again, open where `keep` is (else where they were).
   */
  reflow(keep: HTMLElement | null = null): void {
    if (!this.shown || !this.laid) return;
    if (this.running) {
      this.dirty = true;
      return;
    }
    this.relay(this.shown, keep);
  }

  /** Every image of the journal fetched and decoded (once the game is playable: the first pause opens at once). */
  async preload(): Promise<void> {
    const urls = ['cover', 'paper', 'kraft', 'photo'].map((name) => new URL(`ui/journal/${name}.webp`, document.baseURI).href);
    await Promise.all(urls.map(async (url) => {
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      try {
        await img.decode();
      } catch {
        // (shown as it comes)
      }
    }));
  }

  // ---- layout --------------------------------------------------------------------------------------------------

  /**
   * The book's size from the window: two pages side by side where they fit (wider pages on a short screen), else one
   * page; beside the console when it is open. The console's size, place and tilt on top. A new size lays the open
   * section's pages out again.
   */
  layout(): void {
    const W = this.parent.clientWidth || window.innerWidth;
    const H = this.parent.clientHeight || window.innerHeight;
    const css = getComputedStyle(this.parent);
    const safe = (side: string) => Number.parseFloat(css.getPropertyValue(`--surface-safe-${side}`)) || 0;
    const look = uiTheme.look.journal;
    const panel = document.querySelector('.ed-panel:not(.hidden)');
    const aside = panel && W > 900 ? 384 : 0;
    const l = safe('left') + 12;
    const r = safe('right') + 12 + aside;
    const t = safe('top') + 12;
    const b = safe('bottom') + 12;
    const availW = Math.max(200, W - l - r);
    const availH = Math.max(200, H - t - b);
    let ph = Math.min(availH * 0.94, 740);
    let pw = Math.min(ph * (availH < 520 ? 0.94 : 0.72), (availW * 0.96) / 2);
    if (pw < ph * 0.58) ph = pw / 0.58;
    let mode: JournalMode = 'spread';
    if (pw < 250 || ph < 270) {
      mode = 'single';
      pw = Math.min(availW * 0.95, 470);
      ph = Math.min(availH * 0.95, pw * 1.78);
    }
    pw *= look.scale;
    ph *= look.scale;
    this.pw = pw;
    this.ph = ph;
    this.viewH = H;
    const fs = Math.min(21, Math.max(12, ph / 33)) * look.textScale;
    const s = this.root.style;
    s.setProperty('--jr-pw', `${pw.toFixed(1)}px`);
    s.setProperty('--jr-ph', `${ph.toFixed(1)}px`);
    s.setProperty('--jr-bw', `${(mode === 'spread' ? 2 * pw : pw).toFixed(1)}px`);
    s.setProperty('--jr-cx', `${(l + availW / 2 + look.offsetX).toFixed(1)}px`);
    s.setProperty('--jr-cy', `${(t + availH / 2 + look.offsetY).toFixed(1)}px`);
    s.setProperty('--jr-fs', `${fs.toFixed(2)}px`);
    s.setProperty('--jr-tilt', `${look.tilt}deg`);
    s.setProperty('--jr-close-ms', `${Math.max(240, look.closeMs)}ms`);
    if (mode !== this.mode) {
      this.mode = mode;
      this.root.dataset.mode = mode;
    }
    // (written again for the new shape and size, where it is)
    const key = `${mode} ${pw.toFixed(1)} ${ph.toFixed(1)} ${fs.toFixed(2)} ${look.font}`;
    if (key !== this.sizeKey) {
      this.sizeKey = key;
      this.reflow();
    }
  }

  // ---- the pages: laid out, turned to ------------------------------------------------------------------------------

  /** Where page `index` of a section lies in the book's shape now. */
  private slotOf(index: number): PageSlot {
    if (this.mode === 'single') return 'single';
    return index % 2 === 0 ? 'left' : 'right';
  }

  /** Page `index` of `spread` is the inside of the cover (its first page, two to an opening). */
  private isCover(spread: JournalSpread, index: number): boolean {
    return this.mode === 'spread' && index === 0 && spread.cover === true;
  }

  /**
   * A page's frame: the area its pieces are written in and, at its foot, what the section writes there (the way out,
   * the sign-off) and, where the section has more pages than are open, the page turns and the page's number.
   */
  private frame(spread: JournalSpread, writing: JournalWriting, index: number, nav: boolean): { page: HTMLElement; body: HTMLElement } {
    const slot = this.slotOf(index);
    const page = div(`jp ${slot}${this.isCover(spread, index) ? ' cover' : ''} ${writing.cls}`.trim());
    const body = div('jp-body', page);
    const foot = writing.foot?.({ index, slot }) ?? null;
    // (a sign-off is written on a line of its own above the page turns; the way out sits with them at the corner)
    const sign = foot?.classList.contains('jp-sign') ? foot : null;
    const end = sign ? null : foot;
    if (sign) div('jp-signline', page).append(sign);
    if (end || nav) {
      const bottom = div('jp-bottom', page);
      if (nav && slot !== 'right') bottom.append(this.turnButton('prev'));
      if (nav) div('jp-folio', bottom);
      if (end) {
        end.classList.add('jp-end');
        bottom.append(end);
      }
      if (nav && slot !== 'left') bottom.append(this.turnButton('next'));
    }
    return { page, body };
  }

  /** The pencil arrow at the foot of a page that turns to the next page (or back to the one before). */
  private turnButton(dir: 'prev' | 'next'): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `jp-turn ${dir}`;
    b.innerHTML = TURN_ARROW;
    b.setAttribute('aria-label', dir === 'next' ? t('下一页') : t('上一页'));
    b.setAttribute('data-combos-ui-region', 'controls');
    b.setAttribute('data-combos-ui-id', dir === 'next' ? 'journal-next-page' : 'journal-prev-page');
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      this.turnPage(dir === 'next' ? 1 : -1);
    });
    return b;
  }

  /** The measuring page made like the page `index` will lie on (its size and padding are the slot's). */
  private measureAs(spread: JournalSpread, index: number): void {
    const slot = this.slotOf(index);
    const cover = this.isCover(spread, index);
    const side = slot === 'left' ? 'jr-left' : 'jr-right';
    this.measure.className = `jr-page jr-measure ${side}${cover ? ' cover jr-kraft' : ' jr-paper'}`;
  }

  /**
   * The pieces on a page reach past its writing area — as laid out: the tilt of a note or a photograph drawn over it
   * does not count. (Pieces not shown take no room.)
   */
  private over(body: HTMLElement): boolean {
    const room = body.clientHeight + 1;
    for (let el = body.lastElementChild as HTMLElement | null; el; el = el.previousElementSibling as HTMLElement | null) {
      const style = getComputedStyle(el);
      if (style.display === 'none') continue;
      return el.offsetTop + el.offsetHeight + (Number.parseFloat(style.marginBottom) || 0) > room;
    }
    return false;
  }

  /** The pieces of a page that may be drawn smaller are, a step at a time, until the page holds them all. */
  private shrinkToFit(body: HTMLElement, onPage: readonly JournalBlock[]): boolean {
    const shrink = onPage.filter((b) => b.shrink);
    if (!shrink.length) return false;
    for (let k = 0.94; k >= 0.5 - 1e-6; k -= 0.06) {
      for (const b of shrink) b.el.style.setProperty('--jr-shrink', k.toFixed(2));
      if (!this.over(body)) return true;
    }
    for (const b of shrink) b.el.style.removeProperty('--jr-shrink');
    return false;
  }

  /** A piece too tall for a page of its own (a long credit): its writing smaller, a step at a time, till it fits. */
  private fitText(body: HTMLElement, el: HTMLElement): void {
    el.dataset.jrFit = '1';
    for (let k = 0.94; k >= 0.6 - 1e-6; k -= 0.04) {
      el.style.fontSize = `${Math.round(k * 100)}%`;
      if (!this.over(body)) return;
    }
  }

  /**
   * The pieces laid down page by page on the measuring page, each page taking what fits: a piece that would reach
   * past the page goes on over it (the photograph is drawn smaller first, if that makes room); a heading left last
   * goes over with what follows it; a piece that begins a page begins one.
   */
  private flow(spread: JournalSpread, writing: JournalWriting, nav: boolean): { pages: HTMLElement[]; pageOf: Map<HTMLElement, number> } {
    const pages: HTMLElement[] = [];
    const pageOf = new Map<HTMLElement, number>();
    const blocks = writing.blocks;
    for (const b of blocks) {
      if (b.shrink) b.el.style.removeProperty('--jr-shrink');
      if (b.el.dataset.jrFit) {
        b.el.style.removeProperty('font-size');
        delete b.el.dataset.jrFit;
      }
    }
    let k = 0;
    while ((k < blocks.length || pages.length === 0) && pages.length < MAX_PAGES) {
      const index = pages.length;
      const { page, body } = this.frame(spread, writing, index, nav);
      this.measureAs(spread, index);
      this.measure.replaceChildren(page);
      const onPage: JournalBlock[] = [];
      while (k < blocks.length) {
        const b = blocks[k]!;
        if (b.newPage && onPage.length > 0) break;
        body.append(b.el);
        if (this.over(body)) {
          if (onPage.length > 0 && !this.shrinkToFit(body, [...onPage, b])) {
            b.el.remove();
            break;
          }
          // (alone on the page and still too tall: drawn smaller if it may be, else its writing made smaller)
          if (onPage.length === 0 && !this.shrinkToFit(body, [b])) this.fitText(body, b.el);
        }
        onPage.push(b);
        k++;
      }
      while (onPage.length > 1 && k < blocks.length && onPage[onPage.length - 1]!.keepWithNext) {
        onPage.pop()!.el.remove();
        k--;
      }
      for (const b of onPage) pageOf.set(b.el, index);
      this.measure.replaceChildren();
      pages.push(page);
    }
    return { pages, pageOf };
  }

  /**
   * `spread` laid out for the book's shape now (its writing as given, or written afresh): first on pages with only
   * their own foot; if it takes more pages than are open at once, again with the page turns at every page's foot.
   * Two to an opening, a last left-hand page gets its right-hand one (with the way out).
   */
  private lay(spread: JournalSpread, given?: JournalWriting): Laid {
    const mode = this.mode;
    const writing = given ?? spread.write(mode);
    const per = mode === 'spread' ? 2 : 1;
    let flowed = this.flow(spread, writing, false);
    const nav = flowed.pages.length > per;
    if (nav) flowed = this.flow(spread, writing, true);
    const pages = flowed.pages;
    if (mode === 'spread' && pages.length % 2 === 1) pages.push(this.frame(spread, writing, pages.length, nav).page);
    if (nav) {
      pages.forEach((page, i) => {
        const folio = page.querySelector<HTMLElement>('.jp-folio');
        if (folio) folio.textContent = localDigits(mode === 'single' ? `${i + 1} / ${pages.length}` : `${i + 1}`);
        const prev = page.querySelector<HTMLElement>('.jp-turn.prev');
        const next = page.querySelector<HTMLElement>('.jp-turn.next');
        // (back from any page but the first opening's; on from any page with one after it)
        if (prev) prev.hidden = i < per;
        if (next) next.hidden = i + 1 >= pages.length;
      });
    }
    return { spread, mode, writing, pages, pageOf: flowed.pageOf };
  }

  /** The pages open at `at`: the left and the right of the opening (one at a time: `right`). */
  private view(laid: Laid, at: number): View {
    if (laid.mode === 'single') return { left: null, right: laid.pages[at] ?? null, cover: false };
    return { left: laid.pages[at] ?? null, right: laid.pages[at + 1] ?? null, cover: at === 0 && laid.spread.cover === true };
  }

  /** The opening (or page) a page lies in. */
  private align(laid: Laid, page: number): number {
    const p = Math.max(0, Math.min(laid.pages.length - 1, page));
    return laid.mode === 'spread' ? p - (p % 2) : p;
  }

  /** Where a section opens: at the page of its focus (the language in use), else at its first. */
  private startAt(laid: Laid): number {
    const focus = laid.writing.focus;
    const page = focus ? laid.pageOf.get(focus) : undefined;
    return this.align(laid, page ?? 0);
  }

  /** The first piece written on page `at`. */
  private firstOn(laid: Laid, at: number): HTMLElement | null {
    for (const b of laid.writing.blocks) if (laid.pageOf.get(b.el) === at) return b.el;
    return null;
  }

  /** The pages at `at` written where they lie, live (the end of every animation). */
  private put(laid: Laid, at: number): void {
    const v = this.view(laid, at);
    this.fill(this.right, v.right);
    this.fill(this.left, laid.mode === 'single' ? null : v.left);
    this.setLeftCover(v.cover);
    this.root.classList.toggle('deep', laid.mode === 'spread' && !v.cover);
    this.book.setAttribute('data-combos-ui-region', 'modal');
    this.book.setAttribute('data-combos-ui-id', `journal-${laid.spread.section}`);
    this.book.setAttribute('aria-label', laid.spread.section);
    this.laid = laid;
    this.at = at;
  }

  /**
   * The open section laid out again where it is (a new size, a new shape, a new language, rows shown or hidden): open
   * where `keep` (or the first piece open) now lies; written afresh where the shape or the writing changed.
   */
  private relay(spread: JournalSpread, keep: HTMLElement | null): void {
    const old = this.laid;
    const same = old !== null && old.spread === spread && old.mode === this.mode;
    const anchor = keep ?? (same ? this.firstOn(old, this.at) : null);
    const laid = this.lay(spread, same ? old.writing : undefined);
    let page = anchor ? laid.pageOf.get(anchor) : undefined;
    if (page === undefined) page = old && old.spread.section === spread.section && old.mode === laid.mode ? this.at : this.startAt(laid);
    this.put(laid, this.align(laid, page));
  }

  private fill(slot: HTMLElement, content: HTMLElement | null): void {
    for (const child of [...slot.children]) if (!child.classList.contains('jr-cast')) child.remove();
    if (content) slot.prepend(content);
    slot.classList.toggle('has-page', content !== null);
  }

  // ---- getting there -------------------------------------------------------------------------------------------

  private schedule(): void {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      void this.reconcile();
    });
  }

  private async reconcile(): Promise<void> {
    if (this.running) {
      // (somewhere else is wanted now: the animation under way hurries to its end, then the journal goes on)
      if (this.heading !== undefined && (this.heading?.section ?? null) !== (this.want?.section ?? null)) this.hurry();
      return;
    }
    this.running = true;
    this.root.classList.add('busy');
    try {
      for (let guard = 0; guard < 24; guard++) {
        const want = this.want;
        const shown = this.shown;
        if (!want && !shown) break;
        if (want && shown && want.section === shown.section) {
          // the same pages asked for again (a new language, the touch screen's words): written again in place
          if (want !== shown || this.dirty) {
            this.dirty = false;
            this.relay(want, null);
            this.shown = want;
          }
          // a page of it asked for: turned to
          const to = this.wantAt;
          this.wantAt = null;
          if (to !== null && this.laid && to !== this.at && to >= 0 && to < this.laid.pages.length) {
            this.heading = want;
            await this.flip(to);
            continue;
          }
          break;
        }
        this.wantAt = null;
        this.heading = want;
        if (!shown) await this.openTo(want!);
        else if (!want) await this.closeFrom();
        else await this.turnTo(shown, want);
      }
    } finally {
      this.heading = undefined;
      this.running = false;
      this.root.classList.remove('busy');
    }
    // (laid out again for a size that changed while it turned)
    if (this.dirty && this.shown && this.laid) {
      this.dirty = false;
      this.relay(this.shown, null);
    }
  }

  private hurry(): void {
    for (const a of this.anims) {
      try {
        a.finish();
      } catch {
        // (already done)
      }
    }
  }

  private reduced(): boolean {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  }

  /** Run an animation (kept until it ends, so a new request can hurry it). */
  private run(el: Element, frames: Keyframe[], duration: number, easing = 'linear', delay = 0): Promise<void> {
    const a = el.animate(frames, { duration: Math.max(1, duration), easing, delay, fill: 'both' });
    this.anims.push(a);
    return a.finished.then(() => undefined, () => undefined);
  }

  /** The animations done with: their end kept as the elements' own style, the animations let go. */
  private settle(): void {
    for (const a of this.anims) {
      try {
        a.commitStyles();
      } catch {
        // (an element gone from the page)
      }
      a.cancel();
    }
    this.anims = [];
  }

  /** The book's own transform: centred on its cover while closed, on the open spread when open. */
  private bookTransform(open: boolean, y = 0, turn = open ? uiTheme.look.journal.tilt : -2, scale = 1): string {
    const x = this.mode === 'spread' && !open ? -this.pw / 2 : 0;
    return `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${turn}deg) scale(${scale})`;
  }

  /** The left page is the inside of the cover (kraft, the cover's size) or a page of paper on it. */
  private setLeftCover(cover: boolean): void {
    this.left.classList.toggle('cover', cover);
    this.left.classList.toggle('jr-kraft', cover);
    this.left.classList.toggle('jr-paper', !cover);
  }

  /** Ready the turning leaf: a page (paper), or the cover (`cover`). */
  private setLeaf(kind: 'page' | 'cover', front: HTMLElement | null, back: HTMLElement | null, backCover = false): void {
    this.leaf.className = `jr-leaf ${kind}`;
    this.front.className = `jr-face front ${kind === 'cover' ? 'jr-cover-art' : 'jr-paper'}`;
    this.back.className = `jr-face back ${kind === 'cover' && backCover ? 'jr-kraft' : kind === 'cover' ? 'jr-kraft inset' : 'jr-paper'}`;
    for (const face of [this.front, this.back]) for (const child of [...face.children]) if (!child.classList.contains('jr-shade')) child.remove();
    if (front) this.front.prepend(front);
    if (back) this.back.prepend(back);
  }

  /** The cover's face: the title in ink, the years (or the title in the player's language) on its label. */
  private coverFace(): HTMLElement {
    const face = div('jr-cover-face');
    const mark = div('jr-cover-title', face);
    mark.appendChild(createTitleMark({ tone: 'dark', draw: false }));
    const label = div('jr-cover-label', face);
    label.textContent = titleSubline(tr(this.title), this.title, currentLanguage());
    return face;
  }

  private async openTo(spread: JournalSpread): Promise<void> {
    this.layout();
    const look = uiTheme.look.journal;
    const single = this.mode === 'single';
    this.root.classList.add('on');
    this.root.classList.remove('opened');
    this.settle();
    // (laid out on pages of the book's size before it shows: the book must be on the page to be measured)
    const laid = this.lay(spread);
    const at = this.startAt(laid);
    const v = this.view(laid, at);
    this.onSound?.('journalOpen');
    if (this.reduced()) {
      this.put(laid, at);
      this.root.classList.add('opened');
      this.leaf.style.display = 'none';
      this.book.style.transform = this.bookTransform(true);
      await this.run(this.book, [{ opacity: 0 }, { opacity: 1 }], 180);
      this.settle();
      this.shown = spread;
      return;
    }
    // Under the cover the right page is already written; the cover's inside is its left page.
    this.fill(this.right, v.right);
    this.fill(this.left, null);
    this.setLeftCover(false);
    this.root.classList.toggle('deep', false);
    this.setLeaf('cover', this.coverFace(), single ? null : v.left, v.cover);
    this.leaf.style.display = 'block';
    this.leaf.style.transform = 'translateZ(1px) rotateY(0deg)';
    this.leaf.style.opacity = '1';
    const T = Math.max(240, look.openMs);
    const rise = T * 0.42;
    const swing = T * 0.66;
    const start = rise * 0.62;
    const total = start + swing;
    // It rises into view closed, a little turned, and comes to rest square; then, as the cover swings open over the
    // spine, the book slides so that the opening lies in the middle.
    const book = this.run(this.book, [
      { transform: this.bookTransform(false, this.viewH * 0.62, -9, 0.92), opacity: 0, offset: 0, easing: 'cubic-bezier(0.2, 0.75, 0.25, 1)' },
      { transform: this.bookTransform(false, -this.viewH * 0.012, -1.5, 1.01), opacity: 1, offset: (rise * 0.78) / total, easing: 'ease-out' },
      { transform: this.bookTransform(false, 0, -2, 1), opacity: 1, offset: rise / total, easing: PAGE_EASE },
      { transform: this.bookTransform(true), opacity: 1, offset: 1 },
    ], total);
    const turn = this.run(this.leaf, [
      { transform: 'translateZ(1px) rotateY(0deg)' },
      { transform: 'translateZ(1px) rotateY(-180deg)' },
    ], swing, PAGE_EASE, start);
    this.shade(swing, start, true);
    if (single) void this.run(this.leaf, [{ opacity: 1 }, { opacity: 1, offset: 0.42 }, { opacity: 0, offset: 0.72 }, { opacity: 0 }], swing, PAGE_EASE, start);
    await Promise.all([book, turn]);
    this.settle();
    this.book.style.transform = this.bookTransform(true);
    this.book.style.opacity = '1';
    this.leaf.style.display = 'none';
    this.setLeaf('page', null, null);
    this.root.classList.add('opened');
    this.put(laid, at);
    this.shown = spread;
  }

  private async closeFrom(): Promise<void> {
    const look = uiTheme.look.journal;
    const single = this.mode === 'single';
    const v = this.laid ? this.view(this.laid, this.at) : NO_VIEW;
    this.settle();
    this.onSound?.('journalClose');
    if (this.reduced()) {
      await this.run(this.book, [{ opacity: 1 }, { opacity: 0 }], 160);
      this.finishClose();
      return;
    }
    const T = Math.max(240, look.closeMs);
    // The cover (with what lies on the left of the opening) swings back over the pages...
    this.setLeaf('cover', this.coverFace(), single ? null : v.left, v.cover);
    this.fill(this.left, null);
    this.root.classList.remove('opened', 'deep');
    this.leaf.style.display = 'block';
    this.leaf.style.transform = 'translateZ(1px) rotateY(-180deg)';
    const swing = T * 0.5;
    const turn = this.run(this.leaf, [
      { transform: 'translateZ(1px) rotateY(-180deg)' },
      { transform: 'translateZ(1px) rotateY(0deg)' },
    ], swing, PAGE_EASE);
    this.shade(swing, 0, false);
    if (single) void this.run(this.leaf, [{ opacity: 0 }, { opacity: 0, offset: 0.3 }, { opacity: 1, offset: 0.6 }, { opacity: 1 }], swing, PAGE_EASE);
    // ...the book sliding back onto its cover, and the closed book drops away out of view.
    const book = this.run(this.book, [
      { transform: this.bookTransform(true), opacity: 1, offset: 0, easing: PAGE_EASE },
      { transform: this.bookTransform(false, 0, -2, 1), opacity: 1, offset: swing / T, easing: 'cubic-bezier(0.5, 0, 0.75, 0.3)' },
      { transform: this.bookTransform(false, this.viewH * 0.6, 7, 0.94), opacity: 0, offset: 1 },
    ], T);
    this.root.classList.add('leaving');
    await Promise.all([turn, book]);
    this.finishClose();
  }

  private finishClose(): void {
    this.settle();
    this.root.classList.remove('on', 'opened', 'deep', 'leaving');
    this.fill(this.left, null);
    this.fill(this.right, null);
    this.setLeaf('page', null, null);
    this.leaf.style.display = 'none';
    this.book.style.opacity = '0';
    this.book.removeAttribute('data-combos-ui-id');
    this.shown = null;
    this.laid = null;
    this.at = 0;
    this.wantAt = null;
  }

  /** From one section to another: its pages laid out, the leaf turned forward (deeper) or back. */
  private async turnTo(from: JournalSpread, to: JournalSpread): Promise<void> {
    const forward = DEPTH[to.section] >= DEPTH[from.section];
    const was = this.laid ? this.view(this.laid, this.at) : NO_VIEW;
    const laid = this.lay(to);
    const at = this.startAt(laid);
    await this.turnLeaf(forward, was, this.view(laid, at));
    this.put(laid, at);
    this.shown = to;
  }

  /** Within the section on show: to its page `to`. */
  private async flip(to: number): Promise<void> {
    const laid = this.laid!;
    await this.turnLeaf(to > this.at, this.view(laid, this.at), this.view(laid, to));
    this.put(laid, to);
  }

  /**
   * The leaf turned over from the pages `was` to `next` (both live: each piece is in one place at a time — on the
   * leaf while it turns, where it lies once it has landed): forward, the right page goes over to the left; back, the
   * left page comes back over to the right.
   */
  private async turnLeaf(forward: boolean, was: View, next: View): Promise<void> {
    const look = uiTheme.look.journal;
    const single = this.mode === 'single';
    this.settle();
    this.onSound?.('pageTurn');
    if (this.reduced()) {
      await this.run(this.book, [{ opacity: 1 }, { opacity: 0.4 }], 90);
      this.fill(this.right, next.right);
      this.fill(this.left, single ? null : next.left);
      this.setLeftCover(next.cover);
      await this.run(this.book, [{ opacity: 0.4 }, { opacity: 1 }], 120);
      this.settle();
      return;
    }
    const T = Math.max(200, look.flipMs);
    this.leaf.style.display = 'block';
    if (single) {
      // One page: the page goes over to the left and away, or the one before comes back over it from the left.
      if (forward) {
        this.fill(this.right, next.right);
        this.setLeaf('page', was.right, null);
      } else {
        this.fill(this.right, was.right);
        this.setLeaf('page', next.right, null);
      }
      const a = forward ? 0 : -180;
      const b = forward ? -180 : 0;
      const turn = this.run(this.leaf, [{ transform: `translateZ(1px) rotateY(${a}deg)` }, { transform: `translateZ(1px) rotateY(${b}deg)` }], T, PAGE_EASE);
      const fade = this.run(this.leaf, forward
        ? [{ opacity: 1 }, { opacity: 1, offset: 0.4 }, { opacity: 0, offset: 0.7 }, { opacity: 0 }]
        : [{ opacity: 0 }, { opacity: 0, offset: 0.3 }, { opacity: 1, offset: 0.6 }, { opacity: 1 }], T, PAGE_EASE);
      this.shade(T, 0, forward);
      await Promise.all([turn, fade]);
    } else if (forward) {
      // The right page turns over to the left: under it the next right page, on its back the next left one.
      this.fill(this.right, next.right);
      this.setLeaf('page', was.right, next.left);
      const turn = this.run(this.leaf, [{ transform: 'translateZ(1px) rotateY(0deg)' }, { transform: 'translateZ(1px) rotateY(-180deg)' }], T, PAGE_EASE);
      this.shade(T, 0, true);
      void this.run(this.rightCast, [{ opacity: 0 }, { opacity: 0.5, offset: 0.25 }, { opacity: 0, offset: 0.62 }, { opacity: 0 }], T, PAGE_EASE);
      void this.run(this.leftCast, [{ opacity: 0 }, { opacity: 0, offset: 0.45 }, { opacity: 0.45, offset: 0.82 }, { opacity: 0 }], T, PAGE_EASE);
      await turn;
    } else {
      // The left page turns back over to the right: under it the earlier left page, on its front the earlier right.
      this.fill(this.left, next.left);
      this.setLeftCover(next.cover);
      this.root.classList.toggle('deep', !next.cover);
      this.setLeaf('page', next.right, was.left);
      const turn = this.run(this.leaf, [{ transform: 'translateZ(1px) rotateY(-180deg)' }, { transform: 'translateZ(1px) rotateY(0deg)' }], T, PAGE_EASE);
      this.shade(T, 0, false);
      void this.run(this.leftCast, [{ opacity: 0 }, { opacity: 0.5, offset: 0.25 }, { opacity: 0, offset: 0.62 }, { opacity: 0 }], T, PAGE_EASE);
      void this.run(this.rightCast, [{ opacity: 0 }, { opacity: 0, offset: 0.45 }, { opacity: 0.45, offset: 0.82 }, { opacity: 0 }], T, PAGE_EASE);
      await turn;
    }
    this.settle();
    this.leaf.style.display = 'none';
    this.leaf.style.opacity = '1';
    // (what it carried is let go: put() writes the pages where they lie)
    this.setLeaf('page', null, null);
  }

  /** The leaf darkens as it turns away from the light and its other face brightens as it lands. */
  private shade(duration: number, delay: number, forward: boolean): void {
    const front = this.front.querySelector('.jr-shade');
    const back = this.back.querySelector('.jr-shade');
    const away = [{ opacity: 0 }, { opacity: 0.55, offset: 0.5 }, { opacity: 0.55 }];
    const land = [{ opacity: 0.55 }, { opacity: 0.55, offset: 0.5 }, { opacity: 0 }];
    if (front) void this.run(front, forward ? away : [...land].reverse(), duration, PAGE_EASE, delay);
    if (back) void this.run(back, forward ? land : [...away].reverse(), duration, PAGE_EASE, delay);
  }
}

/** A small wait between a tick and what it does (the pencil's mark is seen first). */
export function afterTick(fn: () => void, ms = 230): void {
  void wait(ms).then(fn);
}
