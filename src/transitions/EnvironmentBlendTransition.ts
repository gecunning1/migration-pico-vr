import type { EnvColorsConfig, SceneConfig } from '../core/Config';
import { smoothstep } from '../core/math';
import { resolvePace } from '../core/Pace';

export interface AtmosphereLayer {
  key: string;
  colors: Partial<EnvColorsConfig>;
  weight: number;
  priority: number;
}

/**
 * EnvironmentBlendTransition: between two memories the old place recedes
 * while the next one assembles itself. Tagged objects of the earlier node
 * sink into the planet, tagged objects of the next node rise out of it, and
 * the era atmosphere (sky, fog, light) crossfades — all as a function of
 * where the player stands, so the change happens under their feet instead of
 * behind a cut.
 */
export class EnvironmentBlendTransition {
  readonly from: SceneConfig;
  readonly to: SceneConfig;
  readonly sinkTags: readonly string[];
  readonly riseTags: readonly string[];
  /** The pace of the memory being left (core/Pace): above 1 the old place goes and the next comes over a shorter walk. */
  private tempo = 1;

  constructor(from: SceneConfig, to: SceneConfig) {
    this.from = from;
    this.to = to;
    this.sinkTags = from.transitionToNext?.sink ?? [];
    this.riseTags = from.transitionToNext?.rise ?? [];
    this.refreshPace();
  }

  refreshPace(): void {
    this.tempo = resolvePace(this.from).transitionTempo;
  }

  get gapStart(): number {
    return this.from.pathRange[1];
  }

  get gapEnd(): number {
    return this.to.pathRange[0];
  }

  /** 0 → 1 while the player walks out of the earlier node. */
  sinkT(playerS: number): number {
    return smoothstep(this.gapStart - 8 / this.tempo, this.gapEnd + 2 / this.tempo, playerS);
  }

  /** 0 → 1 while the player approaches the next node. */
  riseT(playerS: number): number {
    return smoothstep(this.gapStart - 12 / this.tempo, this.gapEnd + 1 / this.tempo, playerS);
  }

  /** Overall crossfade across the gap. */
  t(playerS: number): number {
    return smoothstep(this.gapStart, this.gapEnd, playerS);
  }

  /**
   * Atmosphere layers for a position inside or around this pair: the earlier
   * era fully, then the next era layered on top by the crossfade, so the base
   * world colour never leaks through the middle of the blend.
   */
  atmosphere(playerS: number, out: AtmosphereLayer[]): void {
    const t = this.t(playerS);
    const a = this.from.atmosphere;
    const b = this.to.atmosphere;
    if (a) out.push({ key: `atmo:${this.from.id}`, colors: a, weight: b ? 1 : 1 - t, priority: 0 });
    if (b) out.push({ key: `atmo:${this.to.id}`, colors: b, weight: t, priority: 0.5 });
  }
}
