import { clamp } from '../core/math';

/** Progress sources that need no mouse input: walking through a space, or time passing inside it. */
export interface ProgressDriver {
  readonly progress: number;
  readonly done: boolean;
  update(dt: number, playerS: number): void;
  reset(): void;
}

/** Walk: memory progress follows how far the player has walked through the zone. */
export class WalkInteraction implements ProgressDriver {
  progress = 0;
  private from: number;
  private to: number;
  private readonly base: [number, number];
  /** Walking into this (absolute `at`) runs the progress on to `to` by itself (InteractionConfig.bump). */
  private readonly bump: { at: number; to: number; time: number; reach: number } | null;
  /** Where the progress was when the player walked into it, and how far it has run on since (0..1); -1: not yet. */
  private bumpFrom = 0;
  private bumpT = -1;

  constructor(fromS: number, toS: number, bump: { at: number; to: number; time: number; reach: number } | null = null) {
    this.from = fromS;
    this.to = Math.max(fromS + 0.5, toS);
    this.base = [this.from, this.to];
    this.bump = bump;
  }

  /** The walk counts from here on (no earlier than its start, and leaving at least a few metres to walk). */
  startFrom(s: number): void {
    const [from, to] = this.base;
    this.from = Math.min(Math.max(from, s), to - 4);
    this.to = to;
  }

  get done(): boolean {
    return this.progress >= 1;
  }

  update(dt: number, playerS: number): void {
    this.progress = Math.max(this.progress, clamp((playerS - this.from) / (this.to - this.from), 0, 1));
    const bump = this.bump;
    if (!bump) return;
    if (this.bumpT < 0 && playerS >= bump.at - bump.reach) {
      this.bumpT = 0;
      this.bumpFrom = this.progress;
    }
    if (this.bumpT < 0 || this.bumpT >= 1) return;
    this.bumpT = Math.min(1, this.bumpT + dt / bump.time);
    this.progress = Math.max(this.progress, this.bumpFrom + (bump.to - this.bumpFrom) * this.bumpT);
  }

  reset(): void {
    this.progress = 0;
    this.bumpT = -1;
    [this.from, this.to] = this.base;
  }
}

/** Auto: progress advances with time once the player is inside. */
export class AutoInteraction implements ProgressDriver {
  progress = 0;
  private readonly duration: number;

  constructor(duration: number) {
    this.duration = Math.max(0.5, duration);
  }

  get done(): boolean {
    return this.progress >= 1;
  }

  update(dt: number): void {
    this.progress = clamp(this.progress + dt / this.duration, 0, 1);
  }

  reset(): void {
    this.progress = 0;
  }
}
