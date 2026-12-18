import * as THREE from 'three';
import type { AssetRegistry } from '../assets/AssetRegistry';
import type { AnchorKind, SceneConfig, TextConfig, WorldConfig } from '../core/Config';
import type { AnchorPose } from '../interactions/RepeatInteraction';
import type { PlanetPath } from '../player/PlanetPath';
import { ContinuousPathTransition } from '../transitions/ContinuousPathTransition';
import { EnvironmentBlendTransition, type AtmosphereLayer } from '../transitions/EnvironmentBlendTransition';
import { ObjectMorphTransition } from '../transitions/ObjectMorphTransition';
import type { Environment } from '../world/Environment';
import type { SpatialTextSystem } from './SpatialTextSystem';

export interface TransitionServices {
  registry: AssetRegistry;
  path: PlanetPath;
  scene: THREE.Scene;
  handScene: THREE.Scene;
  texts: SpatialTextSystem;
  env: Environment;
  world(): WorldConfig;
  anchorPose(kind: AnchorKind, offset: { s?: number; x?: number; h?: number }, out: AnchorPose): void;
  burst(world: THREE.Vector3, kind: 'sparkle' | 'steam', count: number): void;
  sound(name: string): void;
  setAmbience(weights: Record<string, number>): void;
  /** True while an interaction or a data sequence owns the hand/overlay. */
  handBusy(): boolean;
}

export interface TransitionState {
  from: string | null;
  to: string | null;
  /** 0..1 position inside the gap. */
  t: number;
  kinds: string[];
  morph: number | null;
}

const OWNER = 'transition';

/**
 * One place for every node-to-node transition, so they share one state and
 * never compete for the camera or the controls. Three reusable components:
 *  - ContinuousPathTransition: road surface, width and ambience change with position;
 *  - EnvironmentBlendTransition: era atmosphere crossfades, objects sink / rise;
 *  - ObjectMorphTransition: one object turns into the next memory's object.
 * Everything is driven by the player's arc length only.
 */
export class TransitionSystem {
  readonly path: ContinuousPathTransition;
  state: TransitionState = { from: null, to: null, t: 0, kinds: [], morph: null };
  private readonly services: TransitionServices;
  private nodes: SceneConfig[] = [];
  private blends: EnvironmentBlendTransition[] = [];
  private readonly morphs = new Map<number, ObjectMorphTransition>();
  private readonly fired = new Set<string>();
  private readonly layers: AtmosphereLayer[] = [];
  private readonly activeKeys = new Set<string>();
  private lastS = -Infinity;

  constructor(services: TransitionServices, nodes: readonly SceneConfig[]) {
    this.services = services;
    this.path = new ContinuousPathTransition(nodes);
    this.setNodes(nodes);
  }

  setNodes(nodes: readonly SceneConfig[]): void {
    this.disposeMorphs();
    this.nodes = [...nodes].sort((a, b) => a.pathRange[0] - b.pathRange[0]);
    this.path.setNodes(this.nodes);
    this.blends = [];
    for (let i = 0; i + 1 < this.nodes.length; i++) this.blends.push(new EnvironmentBlendTransition(this.nodes[i]!, this.nodes[i + 1]!));
    this.services.texts.removeOwner(OWNER);
    for (const blend of this.blends) {
      const text = blend.from.transitionToNext?.text;
      if (!text) continue;
      const gap = Math.max(0, blend.gapEnd - blend.gapStart);
      const at = blend.from.transitionToNext?.textAt;
      const cfg: TextConfig = { id: `bridge:${blend.from.id}`, text, s: at?.s ?? gap * 0.5, x: 0, h: at?.h ?? 2.3, style: 'guide', mode: 'float', appear: 14, hidden: blend.from.transitionToNext?.textHidden };
      this.services.texts.add(cfg, blend.gapStart, OWNER);
    }
    this.fired.clear();
    this.lastS = -Infinity;
  }

  /** A memory's pace changed in the console: its way out follows it. */
  refreshPace(): void {
    for (const blend of this.blends) blend.refreshPace();
  }

  /** Incoming and outgoing environment blends of a node (for sink / rise tags). */
  forNode(id: string): { incoming: EnvironmentBlendTransition | null; outgoing: EnvironmentBlendTransition | null } {
    return {
      incoming: this.blends.find((b) => b.to.id === id) ?? null,
      outgoing: this.blends.find((b) => b.from.id === id) ?? null,
    };
  }

  /** Re-seat (load / dev jump): cues behind `s` count as already played. */
  reset(s: number): void {
    this.disposeMorphs();
    this.fired.clear();
    for (const blend of this.blends) {
      for (const cue of blend.from.transitionToNext?.sounds ?? []) {
        if (blend.gapStart + cue.at < s) this.fired.add(`${blend.from.id}:${cue.at}:${cue.name}`);
      }
    }
    this.services.texts.resetOwner(OWNER);
    this.services.texts.skipBefore(s - 0.5);
    this.lastS = s;
  }

  update(playerS: number): void {
    const { env } = this.services;
    // Era atmosphere: the pair the player is in (or the node they stand in).
    this.layers.length = 0;
    const blend = this.pairAt(playerS);
    if (blend) {
      blend.atmosphere(playerS, this.layers);
    } else {
      for (const n of this.nodes) {
        if (playerS >= n.pathRange[0] - 10 && playerS <= n.pathRange[1] + 10 && n.atmosphere) {
          const edge = Math.min(1, (playerS - (n.pathRange[0] - 10)) / 10, (n.pathRange[1] + 10 - playerS) / 10);
          this.layers.push({ key: `atmo:${n.id}`, colors: n.atmosphere, weight: Math.max(0, edge), priority: 0 });
        }
      }
    }
    const keep = new Set<string>();
    for (const layer of this.layers) {
      env.setOverride(layer.key, layer.colors, layer.weight, layer.priority);
      keep.add(layer.key);
    }
    for (const key of this.activeKeys) if (!keep.has(key)) env.removeOverride(key);
    this.activeKeys.clear();
    for (const key of keep) this.activeKeys.add(key);

    this.services.setAmbience(this.path.ambienceWeights(playerS));

    // Object morphs exist only around their gap.
    const busy = this.services.handBusy();
    let morphT: number | null = null;
    this.blends.forEach((b, i) => {
      const cfg = b.from.transitionToNext?.morph;
      if (!cfg) return;
      const s0 = b.gapStart + (cfg.start ?? -6);
      const s1 = b.gapEnd + (cfg.end ?? 4);
      const near = playerS > s0 - 40 && playerS < s1 + 12;
      let morph = this.morphs.get(i);
      if (near && !morph) {
        morph = new ObjectMorphTransition(cfg, b.from, b.to, {
          registry: this.services.registry,
          path: this.services.path,
          world: this.services.scene,
          handScene: this.services.handScene,
          anchorPose: (kind, offset, out) => this.services.anchorPose(kind, offset, out),
          burst: (w, kind, count) => this.services.burst(w, kind, count),
          sound: (name) => this.services.sound(name),
        });
        this.morphs.set(i, morph);
      } else if (!near && morph) {
        morph.dispose();
        this.morphs.delete(i);
        morph = undefined;
      }
      if (morph) {
        morph.update(playerS, busy);
        if (playerS >= morph.s0 && playerS <= morph.s1) morphT = morph.t;
      }
    });

    // Sound cues inside gaps fire once when crossed.
    if (playerS > this.lastS) {
      for (const b of this.blends) {
        for (const cue of b.from.transitionToNext?.sounds ?? []) {
          const at = b.gapStart + cue.at;
          const key = `${b.from.id}:${cue.at}:${cue.name}`;
          if (!this.fired.has(key) && playerS >= at && this.lastS < at + 6) {
            this.fired.add(key);
            this.services.sound(cue.name);
          }
        }
      }
    }
    this.lastS = Math.max(this.lastS, playerS);

    const active = blend && playerS > blend.gapStart - 8 && playerS < blend.gapEnd + 4 ? blend : null;
    const kinds: string[] = [];
    if (active) {
      const tr = active.from.transitionToNext;
      kinds.push('path');
      if (tr?.sink?.length || tr?.rise?.length || active.from.atmosphere || active.to.atmosphere) kinds.push('blend');
      if (tr?.morph) kinds.push('morph');
    }
    this.state = {
      from: active?.from.id ?? null,
      to: active?.to.id ?? null,
      t: active ? active.t(playerS) : 0,
      kinds,
      morph: morphT,
    };
  }

  /** The node pair whose gap (with some margin on both sides) contains `s`. */
  private pairAt(s: number): EnvironmentBlendTransition | null {
    for (const b of this.blends) {
      if (s > b.gapStart && s < b.gapEnd) return b;
    }
    for (const b of this.blends) {
      // Inside a node: the earlier half belongs to the incoming pair, the later half to the outgoing one.
      const [a0, a1] = b.from.pathRange;
      if (s >= a0 && s <= a1 && s >= (a0 + a1) / 2) return b;
      const [c0, c1] = b.to.pathRange;
      if (s >= c0 && s <= c1 && s < (c0 + c1) / 2) return b;
    }
    return null;
  }

  private disposeMorphs(): void {
    for (const m of this.morphs.values()) m.dispose();
    this.morphs.clear();
  }

  dispose(): void {
    this.disposeMorphs();
    this.services.env.clearOverrides('atmo:');
    this.services.texts.removeOwner(OWNER);
  }
}
