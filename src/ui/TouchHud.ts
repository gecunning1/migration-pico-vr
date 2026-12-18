import { t } from '../i18n';
import { el } from './Hud';

/** What the touch layer shows this frame. */
export interface TouchHudState {
  /** The movement stick (the player walks). */
  stick: boolean;
  /** The pause button (on the road, on the train). */
  pause: boolean;
  /** The button that makes the way the phone is held the view's centre (its motion turns the view). */
  recenter: boolean;
  /** The suggestion to turn the phone sideways (held upright while playing). */
  rotate: boolean;
}

const PAUSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="5" width="3.6" height="14" rx="1.2"/><rect x="13.9" y="5" width="3.6" height="14" rx="1.2"/></svg>';
const RECENTER_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7.2"/><circle cx="12" cy="12" r="2.2"/><path d="M12 1.8v3.4M12 18.8v3.4M1.8 12h3.4M18.8 12h3.4"/></svg>';
const ROTATE_ICON = '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="17" y="6" width="14" height="25" rx="2.6"/><rect x="9" y="25" width="25" height="14" rx="2.6" transform="rotate(0)"/><path d="M38 14a10 10 0 0 1 2 11"/><path d="M41.6 21.8 40 25.4l-3.4-1.8"/></svg>';

/**
 * The few controls a touch screen needs over the world (DOM over the canvas, safe-area aware): the pause button and,
 * while the phone's motion turns the view, the button that recentres it, top left (clear of the host's corner at the
 * top right); the movement stick (VirtualJoystick, placed in this layer) at the lower left; and, held upright, a
 * suggestion to turn the phone sideways. Everything else of the touch screen is the world itself.
 */
export class TouchHud {
  readonly root: HTMLDivElement;
  private readonly pauseButton: HTMLButtonElement;
  private readonly recenterButton: HTMLButtonElement;
  private readonly rotateTip: HTMLDivElement;
  private readonly rotateText: HTMLSpanElement;
  private readonly rotateOk: HTMLButtonElement;
  private readonly rotateFull: HTMLButtonElement;
  private state: TouchHudState = { stick: false, pause: false, recenter: false, rotate: false };
  /** The player waved the suggestion away (for this visit). */
  rotateDismissed = false;
  onPause: (() => void) | null = null;
  onRecenter: (() => void) | null = null;
  onFullscreen: (() => void) | null = null;

  constructor(parent: HTMLElement) {
    this.root = el('div', 'touch-ui', parent);
    this.pauseButton = this.button('touch-btn touch-pause', 'pause-button', PAUSE_ICON, () => this.onPause?.());
    this.recenterButton = this.button('touch-btn touch-recenter', 'recenter-button', RECENTER_ICON, () => this.onRecenter?.());
    this.rotateTip = el('div', 'rotate-tip', this.root, { 'data-combos-ui-region': 'text', 'data-combos-ui-id': 'rotate-tip', 'data-combos-ui-critical': 'false' });
    const icon = el('span', 'rotate-icon', this.rotateTip);
    icon.innerHTML = ROTATE_ICON;
    this.rotateText = el('span', 'rotate-text', this.rotateTip);
    this.rotateFull = el('button', 'btn small rotate-full', this.rotateTip, { type: 'button', 'data-combos-ui-region': 'controls', 'data-combos-ui-id': 'rotate-fullscreen', 'data-combos-ui-critical': 'false' });
    this.rotateFull.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onFullscreen?.();
    });
    this.rotateOk = el('button', 'btn small rotate-ok', this.rotateTip, { type: 'button', 'data-combos-ui-region': 'controls', 'data-combos-ui-id': 'rotate-dismiss', 'data-combos-ui-critical': 'false' });
    this.rotateOk.addEventListener('click', (e) => {
      e.stopPropagation();
      this.rotateDismissed = true;
      this.set({ ...this.state, rotate: false });
    });
    this.relocalize();
  }

  private button(cls: string, id: string, icon: string, onTap: () => void): HTMLButtonElement {
    const b = el('button', cls, this.root, { type: 'button', 'data-combos-ui-region': 'controls', 'data-combos-ui-id': id });
    b.innerHTML = icon;
    // (on the finger's lift, like any button; the press never reaches the world under it)
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      onTap();
    });
    return b;
  }

  /** The stick's root goes in this layer (created by the UnifiedInputController). */
  set(state: TouchHudState): void {
    const s = this.state;
    if (s.stick === state.stick && s.pause === state.pause && s.recenter === state.recenter && s.rotate === state.rotate) return;
    this.state = { ...state };
    this.root.classList.toggle('show-stick', state.stick);
    this.root.classList.toggle('show-pause', state.pause);
    this.root.classList.toggle('show-recenter', state.recenter);
    this.root.classList.toggle('show-rotate', state.rotate && !this.rotateDismissed);
  }

  /** The fullscreen-and-sideways button is offered where the browser can do it (Android browsers). */
  setFullscreenOffered(on: boolean): void {
    this.rotateFull.hidden = !on;
  }

  relocalize(): void {
    this.pauseButton.setAttribute('aria-label', t('暂停'));
    this.recenterButton.setAttribute('aria-label', t('重新校准视角'));
    this.rotateText.textContent = t('横屏游玩，体验更完整');
    this.rotateOk.textContent = t('知道了');
    this.rotateFull.textContent = t('全屏横屏');
  }
}
