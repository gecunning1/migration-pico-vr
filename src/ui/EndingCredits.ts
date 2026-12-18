import type { FinaleConfig, StatisticsConfig } from '../core/Config';
import { clamp, smoothstep } from '../core/math';
import { t, tr } from '../i18n';
import { EndingDataSequence } from './EndingData';
import { titleBlock } from './TitleBlock';

const SKIP_HOLD_MS = 1200;

function div(cls: string, parent: HTMLElement, text?: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = cls;
  if (text !== undefined) d.textContent = text;
  parent.appendChild(d);
  return d;
}

/** The screen brightening to pure white over the departing carriage (a full-screen layer, nothing in the 3D scene). */
export class EndingWhiteFade {
  constructor(private readonly layer: HTMLElement) {}

  /** k 0..1 of the fade: slow to begin, like light filling the view, then all white. */
  set(k: number): void {
    const e = smoothstep(0, 1, Math.pow(clamp(k, 0, 1), 1.35));
    this.layer.style.opacity = e.toFixed(4);
  }
}

/** The title alone on the white, then the way back (the buttons) and the music's credit. */
export class FinalTitleScreen {
  private readonly title: HTMLElement;
  private readonly actions: HTMLElement;
  private readonly foot: HTMLElement;
  private written = '';

  constructor(parent: HTMLElement) {
    this.title = div('final-title', parent);
    this.title.dataset.combosUiRegion = 'text';
    this.title.dataset.combosUiId = 'final-title';
    this.actions = div('final-actions', parent);
    this.foot = div('final-foot', parent);
  }

  /** The title mark is written onto the white as it begins to show (the brush sweeps it in while it fades up); its two characters drift with the mouse. */
  setTitle(text: string, k: number): void {
    if (k > 0 && this.written !== text) {
      titleBlock(this.title, text, 'dark', true, true);
      this.written = text;
    }
    this.title.style.opacity = smoothstep(0, 1, clamp(k, 0, 1)).toFixed(3);
  }

  showActions(onRestart: () => void, onMenu: () => void, credits?: string): void {
    this.actions.textContent = '';
    const make = (text: string, cls: string, id: string, fn: () => void): void => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `btn ${cls}`.trim();
      b.textContent = text;
      b.dataset.combosUiRegion = 'controls';
      b.dataset.combosUiId = id;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        fn();
      });
      this.actions.appendChild(b);
    };
    make(t('返回主菜单'), 'primary', 'menu-button', onMenu);
    make(t('再走一遍'), '', 'restart-button', onRestart);
    this.foot.textContent = credits ?? '';
    this.actions.classList.add('on');
    this.foot.classList.add('on');
  }

  clear(): void {
    this.title.textContent = '';
    this.written = '';
    this.title.style.opacity = '0';
    this.actions.textContent = '';
    this.actions.classList.remove('on');
    this.foot.textContent = '';
    this.foot.classList.remove('on');
  }
}

/** `credits`: the moving charts of the figures (EndingData). */
type Stage = 'idle' | 'ride' | 'white' | 'credits' | 'pause' | 'title' | 'end';

/**
 * The journey's end after the player steps into the last train (world.json `end.finale`, seconds from boarding):
 * the boarding plays on (EndingSequence rides the carriage out), the view brightens to pure white while the
 * carriage's sound thins to a faint rolling train, the figures of the journey play as moving charts (EndingData)
 * that end in a few dots gathering at the centre, the white rests, the title fades in, then the way back appears.
 * Never runs twice: start() only from idle.
 */
export class EndingFinale {
  private readonly layer: HTMLElement;
  private readonly white: EndingWhiteFade;
  /** The moving charts (the stage keeps the name of the credits they replaced). */
  readonly data: EndingDataSequence;
  private readonly final: FinalTitleScreen;
  private readonly skipButton: HTMLButtonElement;
  private readonly skipHoldLabel: HTMLSpanElement;
  private skipStarted: number | null = null;
  private skipPointer: number | null = null;
  private skipKey: string | null = null;
  private skipTimer = 0;
  private cfg: FinaleConfig | null = null;
  private stage: Stage = 'idle';
  private t = 0;
  /** When the credits began and ended (finale seconds; < 0: not yet). */
  private creditsAt = -1;
  private creditsEnd = -1;
  private hideTimer = 0;

  constructor(parent: HTMLElement) {
    this.layer = document.createElement('div');
    this.layer.className = 'film film-white';
    this.layer.dataset.combosUiRegion = 'modal';
    this.layer.dataset.combosUiId = 'ending-finale';
    this.layer.dataset.combosUiCritical = 'false';
    parent.appendChild(this.layer);
    this.white = new EndingWhiteFade(this.layer);
    this.data = new EndingDataSequence(this.layer);
    this.final = new FinalTitleScreen(this.layer);
    this.skipButton = document.createElement('button');
    this.skipButton.type = 'button';
    this.skipButton.className = 'ending-skip';
    this.skipButton.hidden = true;
    this.skipButton.dataset.combosUiRegion = 'controls';
    this.skipButton.dataset.combosUiId = 'ending-skip';
    const skipLabel = document.createElement('span');
    skipLabel.className = 'ending-skip-label';
    skipLabel.textContent = 'SKIP';
    this.skipHoldLabel = document.createElement('span');
    this.skipHoldLabel.className = 'ending-skip-hold';
    this.skipHoldLabel.textContent = t('长按跳过');
    this.skipButton.append(skipLabel, this.skipHoldLabel);
    this.skipButton.setAttribute('aria-label', t('长按跳过'));
    this.skipButton.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !event.isPrimary || !this.canSkipData || this.skipStarted !== null) return;
      event.preventDefault();
      event.stopPropagation();
      this.skipPointer = event.pointerId;
      this.skipButton.setPointerCapture(event.pointerId);
      this.beginSkipHold();
    });
    this.skipButton.addEventListener('pointermove', (event) => {
      if (event.pointerId !== this.skipPointer) return;
      const bounds = this.skipButton.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) this.cancelSkipHold();
    });
    for (const eventType of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      this.skipButton.addEventListener(eventType, (event) => {
        if (event.pointerId === this.skipPointer) this.cancelSkipHold();
      });
    }
    this.skipButton.addEventListener('keydown', (event) => {
      if (event.code !== 'Space' && event.code !== 'Enter') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || !this.canSkipData || this.skipStarted !== null) return;
      this.skipKey = event.code;
      this.beginSkipHold();
    });
    this.skipButton.addEventListener('keyup', (event) => {
      if (event.code !== this.skipKey) return;
      event.preventDefault();
      event.stopPropagation();
      this.cancelSkipHold();
    });
    this.skipButton.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    this.skipButton.addEventListener('contextmenu', (event) => event.preventDefault());
    this.skipButton.addEventListener('blur', () => this.cancelSkipHold());
    window.addEventListener('blur', this.onSkipBlur);
    document.addEventListener('visibilitychange', this.onSkipVisibility);
    this.layer.appendChild(this.skipButton);
  }

  private readonly onSkipBlur = (): void => this.cancelSkipHold();

  private readonly onSkipVisibility = (): void => {
    if (document.visibilityState === 'hidden') this.cancelSkipHold();
  };

  private get canSkipData(): boolean {
    return this.stage === 'credits';
  }

  private beginSkipHold(): void {
    this.skipStarted = performance.now();
    this.skipButton.classList.add('holding');
    this.skipButton.style.setProperty('--skip-progress', '0');
    this.skipTimer = window.setTimeout(() => {
      this.skipTimer = 0;
      if (this.canSkipData && this.skipStarted !== null && document.visibilityState !== 'hidden') this.skipData();
      else this.cancelSkipHold();
    }, SKIP_HOLD_MS);
  }

  private cancelSkipHold(): void {
    window.clearTimeout(this.skipTimer);
    this.skipTimer = 0;
    this.skipStarted = null;
    this.skipKey = null;
    const pointer = this.skipPointer;
    this.skipPointer = null;
    if (pointer !== null && this.skipButton.hasPointerCapture(pointer)) this.skipButton.releasePointerCapture(pointer);
    this.skipButton.classList.remove('holding');
    this.skipButton.style.setProperty('--skip-progress', '0');
  }

  private updateSkipControl(): void {
    this.skipButton.hidden = !this.canSkipData;
    if (!this.canSkipData) {
      if (this.skipStarted !== null) this.cancelSkipHold();
      return;
    }
    if (this.skipStarted !== null) this.skipButton.style.setProperty('--skip-progress', String(clamp((performance.now() - this.skipStarted) / SKIP_HOLD_MS, 0, 1)));
  }

  private skipData(): void {
    const cfg = this.cfg;
    if (!cfg || !this.canSkipData) return;
    this.cancelSkipHold();
    this.data.finish();
    this.data.root.style.visibility = 'hidden';
    this.white.set(1);
    this.creditsEnd = this.t - cfg.titleDelay;
    this.stage = 'title';
    this.final.setTitle(cfg.title, 0);
    this.updateSkipControl();
  }

  /** From boarding to the buttons. */
  get active(): boolean {
    return this.stage !== 'idle';
  }

  /** The white has covered the screen: nothing of the 3D scene needs to move or be drawn. */
  get covered(): boolean {
    const cfg = this.cfg;
    return this.active && cfg !== null && this.t >= cfg.whiteAt + cfg.whiteFade;
  }

  /** The memories' sound (the station around the train): whole while boarding, gone under the white. */
  get air(): number {
    const cfg = this.cfg;
    if (!this.active || !cfg) return 1;
    return 1 - smoothstep(cfg.whiteAt, cfg.whiteAt + cfg.whiteFade + 1, this.t);
  }

  /** Level of the faint rolling train: in as the car moves off, out over `fadeOut` once the charts begin. */
  get trainLevel(): number {
    const cfg = this.cfg;
    const bed = cfg?.trainBed;
    if (!this.active || !cfg || !bed) return 0;
    const rise = smoothstep(cfg.whiteAt - 0.6, cfg.whiteAt + 1.4, this.t);
    const start = this.creditsAt >= 0 ? this.creditsAt : Infinity;
    return bed.gain * rise * (1 - smoothstep(start, start + Math.max(0.5, bed.fadeOut), this.t));
  }

  /** The end music plays from the charts on. */
  get musicOn(): boolean {
    return this.creditsAt >= 0 && this.t >= this.creditsAt;
  }

  get musicLevel(): number {
    return this.cfg?.musicLevel ?? 0.6;
  }

  /** `charts` false: the white goes straight on to the title (the console's 数据展示 switch for the end's charts). */
  start(cfg: FinaleConfig, stats: StatisticsConfig, fromWhite = false, charts = true): void {
    if (this.active) return;
    window.clearTimeout(this.hideTimer);
    this.cfg = cfg;
    this.stage = 'ride';
    this.t = fromWhite ? cfg.whiteAt + cfg.whiteFade : 0;
    this.creditsAt = -1;
    this.creditsEnd = -1;
    this.cancelSkipHold();
    this.skipButton.hidden = true;
    this.skipHoldLabel.textContent = t('长按跳过');
    this.skipButton.setAttribute('aria-label', t('长按跳过'));
    this.final.clear();
    this.layer.style.transition = '';
    this.white.set(fromWhite ? 1 : 0);
    this.layer.classList.add('on');
    this.data.build(charts ? cfg : { ...cfg, scenes: [] }, stats);
  }

  /**
   * Returns false once, when the title has been shown long enough (the game then ends the journey and calls
   * showEnd); true while the finale still runs.
   */
  update(dt: number): boolean {
    const cfg = this.cfg;
    if (!cfg || this.stage === 'idle' || this.stage === 'end') return this.stage !== 'idle';
    this.t += dt;
    const t = this.t;
    const covered = cfg.whiteAt + cfg.whiteFade;
    this.white.set((t - cfg.whiteAt) / Math.max(0.1, cfg.whiteFade));
    if (this.stage === 'ride' && t >= cfg.whiteAt) this.stage = 'white';
    if (this.stage === 'white' && t >= covered + cfg.creditsDelay) {
      this.creditsAt = t;
      if (this.data.empty) {
        // (no chart to play: the white rests, then the title)
        this.stage = 'pause';
        this.creditsEnd = t;
      } else {
        this.stage = 'credits';
        this.data.begin();
      }
    }
    if (this.stage === 'credits' && this.data.update(dt)) {
      this.stage = 'pause';
      this.creditsEnd = t;
    }
    if (this.stage === 'pause' && t >= this.creditsEnd + cfg.titleDelay) this.stage = 'title';
    if (this.stage === 'title') {
      const k = (t - this.creditsEnd - cfg.titleDelay) / Math.max(0.1, cfg.titleFade);
      this.final.setTitle(cfg.title, k);
      if (t >= this.creditsEnd + cfg.titleDelay + cfg.titleFade + cfg.titleHold) {
        this.stage = 'end';
        this.updateSkipControl();
        return false;
      }
    }
    this.updateSkipControl();
    return true;
  }

  /** Straight to the title (the `victory` probe): the next update ends the journey. */
  skipToEnd(): void {
    const cfg = this.cfg;
    if (!cfg || this.stage === 'idle' || this.stage === 'end') return;
    this.cancelSkipHold();
    this.skipButton.hidden = true;
    this.white.set(1);
    this.data.finish();
    this.t = Math.max(this.t, cfg.whiteAt + cfg.whiteFade);
    if (this.creditsAt < 0) this.creditsAt = this.t;
    this.creditsEnd = this.t - cfg.titleDelay - cfg.titleFade - cfg.titleHold;
    this.stage = 'title';
  }

  /**
   * Editor: the charts at `fraction` of their length (0: replay from the first). From the white, the pause or the
   * title it goes back to the charts; the time after them follows as usual.
   */
  seekData(fraction: number): void {
    const cfg = this.cfg;
    if (!cfg || this.stage === 'idle' || this.stage === 'end' || this.stage === 'ride' || this.data.empty) return;
    this.cancelSkipHold();
    if (this.stage !== 'credits') {
      if (this.creditsAt < 0) this.creditsAt = this.t;
      this.stage = 'credits';
      this.white.set(1);
      this.final.clear();
      this.data.begin();
    }
    this.t = Math.max(this.t, cfg.whiteAt + cfg.whiteFade);
    this.data.seek(clamp(fraction, 0, 1) * this.data.duration);
    this.updateSkipControl();
  }

  showEnd(onRestart: () => void, onMenu: () => void, credits?: string): void {
    if (this.cfg) this.final.setTitle(this.cfg.title, 1);
    this.final.showActions(onRestart, onMenu, credits);
  }

  /** Back to the road: the white lifts (fading unless `instant`) and everything is cleared. */
  reset(instant = false): void {
    this.cancelSkipHold();
    this.skipButton.hidden = true;
    if (this.stage === 'idle') return;
    this.stage = 'idle';
    this.cfg = null;
    this.t = 0;
    this.creditsAt = -1;
    this.creditsEnd = -1;
    window.clearTimeout(this.hideTimer);
    const clear = (): void => {
      this.layer.classList.remove('on');
      this.layer.style.transition = '';
      this.final.clear();
      this.data.clear();
    };
    if (instant) {
      this.layer.style.opacity = '0';
      clear();
      return;
    }
    this.layer.style.transition = 'opacity 700ms ease';
    this.layer.style.opacity = '0';
    this.hideTimer = window.setTimeout(clear, 760);
  }

  dispose(): void {
    this.cancelSkipHold();
    window.clearTimeout(this.hideTimer);
    window.removeEventListener('blur', this.onSkipBlur);
    document.removeEventListener('visibilitychange', this.onSkipVisibility);
    this.data.clear();
    this.layer.remove();
  }
}
