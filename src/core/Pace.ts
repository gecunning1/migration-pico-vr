import type { PaceConfig, PaceMode, SceneConfig } from './Config';
import { clamp } from './math';

/**
 * Pacing (V9.3): instead of one template for every memory (walk in, a fixed number of actions, a fixed change, a
 * fixed data show, on to the next), each memory names the kinds of pacing it combines and may set any knob itself.
 * A memory without a pace plays exactly as authored before.
 */

/** Every kind of pacing, in the order the console lists them. */
export const PACE_MODES: readonly PaceMode[] = ['QuickData', 'EnvironmentalData', 'InteractionDriven', 'NarrativeFocus', 'Reflective', 'Climax'];

/** What the sound does once the work is done: drop away at once (the silence after a climax) or fade through the pause. */
export type AfterSound = 'drop' | 'fade';

/** The knobs a kind of pacing sets (where the memory sets nothing itself). */
export interface PaceKnobs {
  dataEnterDuration?: number;
  dataHoldDuration?: number;
  dataExitDuration?: number;
  interactionTempo?: number;
  transformationTempo?: number;
  narrativeBreathing?: number;
  transitionTempo?: number;
  /** The data takes shape in the place: the player walks on at full pace, the memory stays until the chart clears. */
  dataInPlace?: boolean;
  /** Hints shorten after this many cycles and go after that many (where the interaction sets no proficiency). */
  hintsShort?: number;
  hintsHide?: number;
  afterSound?: AfterSound;
}

/** The knobs a memory may set itself (the console's fields), in the order it lists them. */
export const PACE_KNOBS = ['dataEnterDuration', 'dataHoldDuration', 'dataExitDuration', 'interactionTempo', 'transformationTempo', 'narrativeBreathing', 'transitionTempo'] as const;
export type PaceKnob = (typeof PACE_KNOBS)[number];

export const MODE_KNOBS: Record<PaceMode, PaceKnobs> = {
  // A short show: the chart forms in a moment, its numbers stay to be read, it clears quickly.
  QuickData: { dataEnterDuration: 1.2, dataHoldDuration: 2, dataExitDuration: 0.7 },
  // The numbers appear among the things of the place while the memory is still there.
  EnvironmentalData: { dataInPlace: true },
  // The player's own hands set the pace: slower at first, quicker as they learn; the hints fall away.
  InteractionDriven: { interactionTempo: 1.1, hintsShort: 2, hintsHide: 5 },
  // Room for the moment: the scene changes more gently and is held longer to be looked at.
  NarrativeFocus: { narrativeBreathing: 10, transformationTempo: 0.8 },
  // Quiet and slow: room between the actions, the sound thins as the work ends, a long look back.
  Reflective: { narrativeBreathing: 12, transformationTempo: 0.65, interactionTempo: 0.85, transitionTempo: 0.85, afterSound: 'fade' },
  // Up to a peak (quickening work, a scene that answers at once), then a sudden quiet.
  Climax: { interactionTempo: 1.2, transformationTempo: 1.15, narrativeBreathing: 7, afterSound: 'drop' },
};

/** The pacing of a memory as it plays: its kinds and every knob (null: as authored). */
export interface Pace {
  /** The memory sets a pace at all (an unpaced memory plays exactly as before). */
  paced: boolean;
  modes: PaceMode[];
  /** Data show seconds (null: the stages' own durations and schedule). */
  dataEnter: number | null;
  dataHold: number | null;
  dataExit: number | null;
  dataInPlace: boolean;
  interactionTempo: number;
  transformationTempo: number;
  /** Seconds of the pause after the work (null: `reveal.duration` or the world's). */
  breathing: number | null;
  transitionTempo: number;
  hintsShort?: number;
  hintsHide?: number;
  afterSound: AfterSound | null;
}

export const NEUTRAL_PACE: Readonly<Pace> = Object.freeze({
  paced: false, modes: [], dataEnter: null, dataHold: null, dataExit: null, dataInPlace: false,
  interactionTempo: 1, transformationTempo: 1, breathing: null, transitionTempo: 1, afterSound: null,
}) as Pace;

/** The kinds a pace names: an array, or "QuickData+Reflective" as the console keeps it (unknown names are kept, for validation). */
export function paceModes(pace: PaceConfig | undefined): string[] {
  const p = pace?.pacePreset;
  if (!p) return [];
  const list = Array.isArray(p) ? p : String(p).split(/[+,\s]+/);
  return list.map((m) => String(m).trim()).filter(Boolean);
}

/** The knobs of a list of kinds, merged in order. */
export function modeKnobs(modes: readonly string[]): PaceKnobs {
  const out: PaceKnobs = {};
  for (const m of modes) if ((PACE_MODES as readonly string[]).includes(m)) Object.assign(out, MODE_KNOBS[m as PaceMode]);
  return out;
}

function own(pace: PaceConfig, key: PaceKnob): number | undefined {
  const v = pace[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/**
 * A memory's pacing: its kinds' knobs in order, then its own. The pause after the work is, in order, the memory's own
 * `narrativeBreathing`, its authored `reveal.duration`, its kinds', or the world's.
 */
export function resolvePace(cfg: Pick<SceneConfig, 'pace' | 'reveal'> | undefined): Pace {
  const pace = cfg?.pace;
  // (an empty pace, e.g. everything set back in the console, is no pace)
  if (!pace || (paceModes(pace).length === 0 && PACE_KNOBS.every((key) => own(pace, key) === undefined))) return NEUTRAL_PACE;
  const modes = paceModes(pace).filter((m): m is PaceMode => (PACE_MODES as readonly string[]).includes(m));
  const k = modeKnobs(modes);
  for (const key of PACE_KNOBS) {
    const v = own(pace, key);
    if (v !== undefined) k[key] = v;
  }
  const data = k.dataEnterDuration !== undefined || k.dataHoldDuration !== undefined || k.dataExitDuration !== undefined;
  const tempo = (v: number | undefined, lo: number, hi: number) => (v !== undefined && v > 0 ? clamp(v, lo, hi) : 1);
  const breathing = own(pace, 'narrativeBreathing') ?? cfg?.reveal?.duration ?? k.narrativeBreathing;
  return {
    paced: true,
    modes,
    dataEnter: data ? Math.max(0.3, k.dataEnterDuration ?? MODE_KNOBS.QuickData.dataEnterDuration!) : null,
    dataHold: data ? Math.max(0.5, k.dataHoldDuration ?? MODE_KNOBS.QuickData.dataHoldDuration!) : null,
    dataExit: data ? Math.max(0.3, k.dataExitDuration ?? MODE_KNOBS.QuickData.dataExitDuration!) : null,
    dataInPlace: k.dataInPlace === true,
    interactionTempo: tempo(k.interactionTempo, 0.4, 2.5),
    transformationTempo: tempo(k.transformationTempo, 0.25, 3),
    breathing: breathing === undefined ? null : Math.max(0, breathing),
    transitionTempo: tempo(k.transitionTempo, 0.4, 2.5),
    hintsShort: k.hintsShort,
    hintsHide: k.hintsHide,
    afterSound: k.afterSound ?? null,
  };
}

/** Seconds the figures of a chart take to fade away (their own animation, see DataVisualizationSystem). */
const FIGURE_EXIT = 1.85;
/** Seconds into a figures' chart when it names its numbers (as authored), and a paced label takes to show. */
const FIGURE_LABELS = 1.7;
const LABEL_WRITE = 0.35;

/**
 * Seconds a memory's data show takes: as paced (each chart its shaping and its hold, the clearing; charts of figures
 * at least that, the figures walking in at their own pace), or as authored (the stages' durations). Stages passed over
 * do not count. `atLeast`: figures may take longer.
 */
export function dataSeconds(cfg: SceneConfig): { seconds: number; atLeast: boolean } {
  const data = cfg.dataEvent;
  if (!data) return { seconds: 0, atLeast: false };
  const p = resolvePace(cfg);
  let seconds = 0;
  let atLeast = false;
  let figures = false;
  for (const st of data.stages) {
    if (st.skip) continue;
    const people = !st.asset && (st.type === 'units' || st.type === 'proportion' || st.type === 'crowd');
    if (people) figures = true;
    if (p.dataEnter === null || p.dataHold === null || p.dataExit === null || st.type === 'pause') {
      seconds += Math.max(0.5, st.duration);
    } else if (st.type === 'dissipate') {
      seconds += figures ? Math.max(p.dataExit, FIGURE_EXIT) : p.dataExit;
    } else if (people) {
      // (figures walking in arrive within half the stage's authored duration, then stand a moment)
      seconds += Math.max(FIGURE_LABELS + LABEL_WRITE + p.dataHold, st.enter === 'march' ? st.duration * 0.5 + 0.5 : 2.3);
      atLeast = true;
    } else {
      seconds += p.dataEnter * 0.85 + LABEL_WRITE + p.dataHold;
    }
  }
  return { seconds, atLeast };
}
