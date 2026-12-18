import type { InteractionStepConfig } from '../core/Config';
import type { PointerResult, RigHost, RigObject, StepRuntime } from './types';

/** Seconds the reason a pick was wrong stays in the hint. */
const WHY_TIME = 3.2;

/**
 * Choose: a small puzzle. Several props glow alike (the `options`) and any of them takes a press, but only the
 * step's `target` is the right one: the scene, the lines read so far or the player's own memory of the road tell
 * which. A wrong pick is refused (the rig shakes it, `nope`), runs that option's `wrong` actions and for a few seconds
 * the hint says why not (`why`); after `clueAfter` wrong picks the hint gives a clue. Nothing points at the answer:
 * there is no gesture prompt for the target, and it glows no more than the others.
 */
export class ChooseInteraction implements StepRuntime {
  readonly cfg: InteractionStepConfig;
  partial = 0;
  complete = false;
  readonly grabbing = false;
  private readonly rig: RigHost;
  /** Wrong picks in this cycle (the clue comes after `clueAfter`). */
  mistakes = 0;
  /** Why the last pick was wrong, and for how many more seconds it is shown. */
  private why: string | null = null;
  private whyLeft = 0;

  constructor(cfg: InteractionStepConfig, rig: RigHost) {
    this.cfg = cfg;
    this.rig = rig;
  }

  begin(): void {
    this.partial = 0;
    this.complete = false;
    this.mistakes = 0;
    this.why = null;
    this.whyLeft = 0;
  }

  /** Every option still lying there (not one already taken up into the hands) takes a press. */
  accepts(obj: RigObject): boolean {
    if (!obj.shown || obj.pose !== null) return false;
    const ids = this.cfg.options ?? [this.cfg.target];
    return ids.some((id) => this.rig.resolve(id) === obj.id);
  }

  pointerDown(obj: RigObject): PointerResult {
    if (this.complete || !this.accepts(obj)) return 'reject';
    if (obj.id !== this.rig.resolve(this.cfg.target)) {
      this.mistakes++;
      const wrong = this.cfg.wrong ?? {};
      const key = Object.keys(wrong).find((id) => this.rig.resolve(id) === obj.id);
      this.rig.run(key ? wrong[key] : wrong['*']);
      const why = this.cfg.why ?? {};
      const said = Object.keys(why).find((id) => this.rig.resolve(id) === obj.id);
      this.why = (said ? why[said] : why['*']) ?? null;
      this.whyLeft = WHY_TIME;
      return 'reject';
    }
    this.complete = true;
    this.partial = 1;
    this.rig.sound('click');
    return 'click';
  }

  hintText(): string | null {
    if (this.why && this.whyLeft > 0) return this.why;
    const clue = this.cfg.clue;
    if (!clue || this.mistakes < (this.cfg.clueAfter ?? 2)) return null;
    if (typeof clue === 'string') return clue;
    const i = Math.min(this.rig.cycle, clue.length - 1);
    return clue[i] ?? null;
  }

  drag(): void { /* not draggable */ }
  pointerUp(): void { /* completes on press */ }
  update(dt: number): void {
    this.whyLeft = Math.max(0, this.whyLeft - dt);
  }
}
