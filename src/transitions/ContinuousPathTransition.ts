import type { EnvColorsConfig, RoadStyle, SceneConfig, WorldConfig } from '../core/Config';
import { lerp, smoothstep } from '../core/math';

export const ROAD_STYLES: readonly RoadStyle[] = ['dirt', 'cement', 'asphalt', 'brick', 'factory', 'platform', 'tile', 'wood', 'carpet'];

export function roadStyleIndex(style: RoadStyle | undefined, fallback: RoadStyle = 'cement'): number {
  const i = ROAD_STYLES.indexOf(style ?? fallback);
  return i < 0 ? ROAD_STYLES.indexOf(fallback) : i;
}

/** Which two story nodes surround an arc length, and how far the walk has blended from one to the other. */
export interface NodeBlend {
  a: SceneConfig | null;
  b: SceneConfig | null;
  /** 0 = fully `a`, 1 = fully `b`. */
  t: number;
}

const EDGE_BLEND = 10;

/**
 * ContinuousPathTransition: the world changes underfoot while the player keeps
 * walking. Inside a node its road, ground, atmosphere and ambience apply fully;
 * across the gap to the next node every property is interpolated by position,
 * so dirt becomes cement, a campus path becomes a city street, or a factory
 * floor becomes a station platform without any cut or loading screen.
 */
export class ContinuousPathTransition {
  private nodes: readonly SceneConfig[];

  constructor(nodes: readonly SceneConfig[]) {
    this.nodes = [...nodes].sort((p, q) => p.pathRange[0] - q.pathRange[0]);
  }

  setNodes(nodes: readonly SceneConfig[]): void {
    this.nodes = [...nodes].sort((p, q) => p.pathRange[0] - q.pathRange[0]);
  }

  blendAt(s: number): NodeBlend {
    const nodes = this.nodes;
    if (nodes.length === 0) return { a: null, b: null, t: 0 };
    const first = nodes[0]!;
    if (s < first.pathRange[0]) return { a: null, b: first, t: smoothstep(first.pathRange[0] - EDGE_BLEND, first.pathRange[0], s) };
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]!;
      const [a, b] = node.pathRange;
      if (s >= a && s <= b) return { a: node, b: node, t: 0 };
      const next = nodes[i + 1];
      if (next && s > b && s < next.pathRange[0]) return { a: node, b: next, t: smoothstep(b, next.pathRange[0], s) };
    }
    const last = nodes[nodes.length - 1]!;
    return { a: last, b: null, t: smoothstep(last.pathRange[1], last.pathRange[1] + EDGE_BLEND, s) };
  }

  /** Interpolated numeric property (falls back to the world default outside nodes). */
  number(s: number, get: (n: SceneConfig) => number | undefined, fallback: number): number {
    const { a, b, t } = this.blendAt(s);
    const va = (a && get(a)) ?? fallback;
    const vb = (b && get(b)) ?? fallback;
    return lerp(va, vb, t);
  }

  roadWidth(world: WorldConfig, s: number): number {
    return this.number(s, (n) => n.roadWidth, world.road.width);
  }

  /** Road material pair and mix factor for the road shader. */
  roadStyle(world: WorldConfig, s: number): { a: number; b: number; t: number } {
    const { a, b, t } = this.blendAt(s);
    const fallback = world.road.style ?? 'cement';
    return { a: roadStyleIndex(a?.roadStyle, fallback), b: roadStyleIndex(b?.roadStyle, fallback), t };
  }

  roadColor(world: WorldConfig, s: number): { a: string; b: string; t: number } {
    const { a, b, t } = this.blendAt(s);
    return { a: a?.roadColor ?? world.road.color, b: b?.roadColor ?? world.road.color, t };
  }

  /** Per-node weights of the era atmosphere at the player's position. */
  atmosphereWeights(s: number): Array<{ id: string; colors: Partial<EnvColorsConfig>; weight: number }> {
    const { a, b, t } = this.blendAt(s);
    const out: Array<{ id: string; colors: Partial<EnvColorsConfig>; weight: number }> = [];
    if (a?.atmosphere) out.push({ id: a.id, colors: a.atmosphere, weight: a === b ? 1 : 1 - t });
    if (b?.atmosphere && b !== a) out.push({ id: b.id, colors: b.atmosphere, weight: t });
    return out;
  }

  /** Per-track background-music weights at the player's position (tracks shared by neighbours just continue). */
  musicWeights(s: number): Record<string, number> {
    const { a, b, t } = this.blendAt(s);
    const out: Record<string, number> = {};
    const add = (n: SceneConfig | null, w: number) => {
      if (!n?.music || w <= 0) return;
      out[n.music] = (out[n.music] ?? 0) + w;
    };
    if (a === b) add(a, 1);
    else {
      add(a, 1 - t);
      add(b, t);
    }
    return out;
  }

  /** Per-profile ambience weights at the player's position. */
  ambienceWeights(s: number): Record<string, number> {
    const { a, b, t } = this.blendAt(s);
    const out: Record<string, number> = {};
    const add = (n: SceneConfig | null, w: number) => {
      if (!n?.ambience || w <= 0) return;
      out[n.ambience] = (out[n.ambience] ?? 0) + w;
    };
    if (a === b) add(a, 1);
    else {
      add(a, 1 - t);
      add(b, t);
    }
    return out;
  }
}
