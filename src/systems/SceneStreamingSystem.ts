import type { ScenesConfig } from '../core/Config';
import type { Obstacle } from '../player/PlayerController';
import { StoryNodeRuntime, type NodeServices } from './StoryNode';

/** Where the road stands this far off the ground its deck has railings (as RoadDeck builds them). */
const LIFTED = 0.04;
/** From the deck's edge to the inner face of its railings (m). */
const DECK_INSET = 0.1;

/**
 * Keeps only nearby story nodes in memory: the next node is built before the
 * player arrives (its tall landmarks already show through the fog as distant
 * silhouettes), the current one stays complete, and passed nodes unload —
 * releasing their props, effects and textures — once they are out of reach
 * behind the player.
 */
export class SceneStreamingSystem {
  nodes: StoryNodeRuntime[] = [];
  preload = 78;
  unloadBehind = 26;
  /** Extra metres ahead of `preload` where a node starts loading its model files. */
  prepareAhead = 70;
  /** Closer than this a node is built even if its files are still loading (their greybox stands in). */
  mustBuild = 30;
  /** Road width at an arc length (provided by the continuous path transition). */
  widthAt: (s: number) => number;
  private readonly services: NodeServices;
  private scenes: ScenesConfig;
  private readonly obstacleBuffer: Obstacle[] = [];

  constructor(services: NodeServices, scenes: ScenesConfig, widthAt: (s: number) => number) {
    this.services = services;
    this.scenes = scenes;
    this.widthAt = widthAt;
    this.nodes = scenes.nodes.map((cfg) => new StoryNodeRuntime(cfg, services));
  }

  setScenes(scenes: ScenesConfig): void {
    this.disposeAll();
    this.scenes = scenes;
    this.nodes = scenes.nodes.map((cfg) => new StoryNodeRuntime(cfg, this.services));
  }

  get config(): ScenesConfig {
    return this.scenes;
  }

  update(dt: number, playerS: number): void {
    for (const node of this.nodes) {
      const from = this.leadIn(node);
      const near = playerS > from - this.preload && playerS < node.end + this.unloadBehind;
      // Model files load well before the node is built, so its props appear as finished models.
      if (!node.built && node.state !== 'passed' && playerS > from - this.preload - this.prepareAhead && playerS < node.end + this.unloadBehind) void node.prepare();
      if (near && !node.built && node.state !== 'passed' && (node.prepared || playerS > from - this.mustBuild)) node.build();
      if (node.built && (!near || node.state === 'passed') && playerS > node.end + this.unloadBehind) node.unload();
      if (node.built && playerS < from - this.preload - 20) node.unload();
      node.update(dt, playerS);
    }
  }

  /**
   * Where a node counts as reached for loading: its start; for the memory just past a branch road whose junction
   * reads as a fork (`fork`), the junction, so it stands at the end of the main road seen from there (V15.1).
   */
  private leadIn(node: StoryNodeRuntime): number {
    const spec = this.services.world().path.detours;
    if (!spec?.length) return node.start;
    for (const d of this.services.path.detours) {
      if (node.start >= d.s1 - 0.5 && node.start <= d.s1 + 8 && spec.find((x) => x.id === d.id)?.fork) return d.s0;
    }
    return node.start;
  }

  nodeAt(s: number): StoryNodeRuntime | null {
    for (const node of this.nodes) if (s >= node.start && s <= node.end) return node;
    return null;
  }

  byId(id: string): StoryNodeRuntime | undefined {
    return this.nodes.find((n) => n.id === id);
  }

  /**
   * The furthest arc length the player may reach: where the nearest closed gate ahead holds them, or a look a memory
   * asks for before they walk on (V21, B5).
   */
  maxAllowedS(playerS: number): number {
    for (const node of this.nodes) {
      if (!node.built) continue;
      const look = node.lookHoldS;
      if (look >= playerS - 0.6 && look < Infinity) return look;
      if (!node.blocking) continue;
      if (node.gateS >= playerS - 0.6) return node.holdS;
    }
    return Infinity;
  }

  blockingNode(playerS: number): StoryNodeRuntime | null {
    for (const node of this.nodes) {
      if (node.built && node.blocking && node.gateS >= playerS - 0.6) return node;
    }
    return null;
  }

  /** Lateral range the player may walk at arc length s: the road, widened by the walkable areas of the nodes. */
  walkRange(s: number, out: [number, number] = [0, 0]): [number, number] {
    const width = this.widthAt(s);
    const half = width / 2 + this.services.world().road.walkMargin;
    out[0] = -half;
    out[1] = half;
    for (const node of this.nodes) {
      if (!node.built || s < node.start || s > node.end) continue;
      const r = node.walkAreaRange(s);
      if (!r) continue;
      out[0] = Math.min(out[0], r[0]);
      out[1] = Math.max(out[1], r[1]);
    }
    // A road lifted off the ground (a branch's bridge) has nothing beside it: no further than inside its railings.
    if (this.services.path.liftAt(s) > LIFTED) {
      const deck = Math.max(0.3, width / 2 - DECK_INSET);
      out[0] = Math.max(out[0], -deck);
      out[1] = Math.min(out[1], deck);
    }
    return out;
  }

  walkHalfWidth(s: number): number {
    const [lo, hi] = this.walkRange(s);
    return Math.max(-lo, hi);
  }

  /** Number of nodes currently built (performance panel). */
  get builtCount(): number {
    let n = 0;
    for (const node of this.nodes) if (node.built) n++;
    return n;
  }

  obstacles(playerS: number): readonly Obstacle[] {
    this.obstacleBuffer.length = 0;
    for (const node of this.nodes) {
      if (!node.built || playerS < node.start - 4 || playerS > node.end + 4) continue;
      for (const o of node.getObstacles()) this.obstacleBuffer.push(o);
    }
    return this.obstacleBuffer;
  }

  /** Re-seat the journey at `s`: earlier nodes become passed, later ones fresh. */
  resetFrom(s: number, completed: ReadonlySet<string> = new Set()): void {
    for (const node of this.nodes) {
      if (node.end < s || (completed.has(node.id) && node.end <= s + 0.5)) {
        if (node.built) node.unload();
        node.markPassed();
      } else {
        node.resetState();
        if (completed.has(node.id) && s >= node.start) {
          if (!node.built) node.build();
          node.complete(true);
        }
      }
    }
  }

  rebuild(id: string): void {
    const node = this.byId(id);
    if (!node) return;
    const wasBuilt = node.built;
    node.unload();
    node.resetState();
    if (wasBuilt) node.build();
  }

  disposeAll(): void {
    for (const node of this.nodes) node.unload();
  }
}
