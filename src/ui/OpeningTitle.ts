import type { PrologueConfig } from '../core/Config';
import { clamp, smoothstep } from '../core/math';
import { tr } from '../i18n';

/**
 * The title card a new journey opens with (world.json `prologue`): the screen is black at once (or, begun from the
 * menu in space, the black comes down over the planet drawing away into the dark), a moment of quiet, one line fades
 * in, stays, fades out; then the road shows through as the black lifts, the player already in control.
 * A DOM overlay above everything; the 3D scene underneath is the player's first view at the start of the road and
 * keeps loading while it is black. Driven by the game clock (`update`), so it stops with the game and never runs twice.
 */
export class OpeningTitleSequence {
  private readonly root: HTMLElement;
  private readonly line: HTMLElement;
  private cfg: PrologueConfig | null = null;
  private onDone: (() => void) | null = null;
  private t = 0;
  /** Seconds since the line has gone and the black began to lift (< 0: not yet). */
  private revealT = -1;
  /** The black coming down (seconds into it; < 0: down already), how long it takes, and what follows once it is down. */
  private coverT = -1;
  private coverSeconds = 0;
  private coverFrom = 0.3;
  private onCovered: (() => void) | null = null;
  /** From start until the black has fully lifted. */
  active = false;
  /** While this answers false the black stays down after the line (what it lifts onto is not ready yet). */
  holdUntil: (() => boolean) | null = null;

  /** Read-only state mirrored into VR world-space UI so the prologue line is visible inside headsets. */
  get vrLine(): { text: string; opacity: number } | null {
    if (!this.active) return null;
    const text = this.line.textContent ?? '';
    const opacity = Number(this.line.style.opacity || '0');
    return text ? { text, opacity: Number.isFinite(opacity) ? opacity : 0 } : null;
  }

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'film film-black';
    this.root.dataset.combosUiRegion = 'text';
    this.root.dataset.combosUiId = 'opening-title';
    this.root.dataset.combosUiCritical = 'false';
    this.line = document.createElement('div');
    this.line.className = 'film-line';
    this.root.appendChild(this.line);
    parent.appendChild(this.root);
  }

  /**
   * `cover`: the black comes down over `seconds` first (from `from` of the way: what is behind shows until then; then
   * `onCovered`), instead of at once.
   */
  start(cfg: PrologueConfig, onDone: () => void, cover?: { seconds: number; from?: number; onCovered: () => void }): void {
    this.cfg = cfg;
    this.onDone = onDone;
    this.t = 0;
    this.revealT = -1;
    this.active = true;
    this.coverSeconds = Math.max(0.05, cover?.seconds ?? 0);
    this.coverFrom = clamp(cover?.from ?? 0.3, 0, 0.95);
    this.coverT = cover ? 0 : -1;
    this.onCovered = cover?.onCovered ?? null;
    // (its words switched off in the console: the black plays as timed, empty)
    this.line.textContent = cfg.hidden ? '' : tr(cfg.text);
    this.line.style.opacity = '0';
    this.root.style.opacity = cover ? '0' : '1';
    this.root.classList.add('on');
  }

  /** 0..1 how much of the world is heard: silent under the line, rising as the picture comes back. */
  get air(): number {
    const cfg = this.cfg;
    if (!this.active || !cfg) return 1;
    const fadeOutAt = cfg.quiet + cfg.fadeIn + cfg.hold;
    if (this.revealT < 0) return 0.5 * smoothstep(fadeOutAt, fadeOutAt + cfg.fadeOut, this.t);
    return 0.5 + 0.5 * smoothstep(0, Math.max(0.1, cfg.reveal), this.revealT);
  }

  update(dt: number): void {
    const cfg = this.cfg;
    if (!this.active || !cfg) return;
    if (this.coverT >= 0) {
      // (the first part of what is behind shows; the black closes over the rest)
      this.coverT += dt;
      this.root.style.opacity = smoothstep(this.coverFrom, 1, this.coverT / this.coverSeconds).toFixed(3);
      if (this.coverT < this.coverSeconds) return;
      this.coverT = -1;
      this.root.style.opacity = '1';
      const covered = this.onCovered;
      this.onCovered = null;
      covered?.();
    }
    if (this.revealT >= 0) {
      if (this.holdUntil && !this.holdUntil()) return;
      this.revealT += dt;
      const k = smoothstep(0, Math.max(0.1, cfg.reveal), this.revealT);
      this.root.style.opacity = String(1 - k);
      if (k >= 1) this.finish();
      return;
    }
    this.t += dt;
    const t = this.t;
    const inAt = cfg.quiet;
    const outAt = cfg.quiet + cfg.fadeIn + cfg.hold;
    const end = outAt + cfg.fadeOut;
    const shown = t < outAt ? smoothstep(inAt, inAt + Math.max(0.05, cfg.fadeIn), t) : 1 - smoothstep(outAt, end, t);
    this.line.style.opacity = shown.toFixed(3);
    if (t >= end) {
      this.line.style.opacity = '0';
      this.revealT = 0;
      const done = this.onDone;
      this.onDone = null;
      done?.();
    }
  }

  /** Stop at once (a dev jump, the editor): no callback, no overlay. */
  cancel(): void {
    this.onDone = null;
    this.finish();
  }

  private finish(): void {
    this.active = false;
    this.holdUntil = null;
    this.revealT = -1;
    this.coverT = -1;
    this.onCovered = null;
    this.root.classList.remove('on');
    this.root.style.opacity = '0';
    this.line.style.opacity = '0';
  }
}
