import * as THREE from 'three';
import type { AssetRegistry } from '../assets/AssetRegistry';
import { disposeObject } from '../assets/AssetRegistry';
import type { AnchorKind, SceneConfig, TransitionMorphConfig } from '../core/Config';
import { clamp, DEG, easeInOutCubic, easeOutBack, smoothstep } from '../core/math';
import { resolvePace } from '../core/Pace';
import type { AnchorPose } from '../interactions/RepeatInteraction';
import type { PlanetPath } from '../player/PlanetPath';

export interface MorphContext {
  registry: AssetRegistry;
  path: PlanetPath;
  /** Parent for world-anchored morphs. */
  world: THREE.Object3D;
  /** Overlay scene for hand-held morphs. */
  handScene: THREE.Scene;
  anchorPose(kind: AnchorKind, offset: { s?: number; x?: number; h?: number }, out: AnchorPose): void;
  burst(world: THREE.Vector3, kind: 'sparkle' | 'steam', count: number): void;
  sound(name: string): void;
}

const _pose: AnchorPose = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() };
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _w = new THREE.Vector3();
const _yAxis = new THREE.Vector3(0, 1, 0);
const _zAxis = new THREE.Vector3(0, 0, 1);

/**
 * ObjectMorphTransition: one object becomes another while the player walks
 * from one memory into the next — an admission letter folds into a train
 * ticket, a school desk stretches into a workbench. The morph is a pure
 * function of the player's position (it never takes the camera or the
 * controls), held in the hand or standing on the road.
 */
export class ObjectMorphTransition {
  readonly cfg: TransitionMorphConfig;
  readonly fromId: string;
  readonly toId: string;
  readonly s0: number;
  readonly s1: number;
  t = 0;
  private readonly ctx: MorphContext;
  private readonly root = new THREE.Group();
  private readonly holder = new THREE.Group();
  private readonly fromObj: THREE.Group;
  private readonly toObj: THREE.Group;
  /** What is left of `from` after each bite (cfg.eat), and how many bites have been taken. */
  private readonly eaten: THREE.Group[] = [];
  private bites = 0;
  private readonly hand: boolean;
  private readonly baseQuat = new THREE.Quaternion();
  private crossed = false;

  constructor(cfg: TransitionMorphConfig, from: SceneConfig, to: SceneConfig, ctx: MorphContext) {
    this.cfg = cfg;
    this.ctx = ctx;
    this.fromId = from.id;
    this.toId = to.id;
    this.hand = cfg.anchor === 'hand';
    // The pace of the memory being left: a quicker way out changes over a shorter walk, a slower one over a longer.
    const tempo = resolvePace(from).transitionTempo;
    this.s0 = from.pathRange[1] + (cfg.start ?? -6) / tempo;
    this.s1 = Math.max(this.s0 + 1, to.pathRange[0] + (cfg.end ?? 4) / tempo);
    const shadows = !this.hand;
    this.fromObj = ctx.registry.create(cfg.from, { color: cfg.colorFrom, label: cfg.fromLabel, uniqueMaterials: true, castShadow: shadows });
    this.toObj = ctx.registry.create(cfg.to, { color: cfg.colorTo, label: cfg.toLabel, uniqueMaterials: true, castShadow: shadows });
    this.root.name = `morph:${from.id}->${to.id}`;
    this.holder.add(this.fromObj, this.toObj);
    for (const id of cfg.eat?.assets ?? []) {
      const obj = ctx.registry.create(id, { color: cfg.colorFrom, uniqueMaterials: true, castShadow: shadows });
      obj.visible = false;
      this.eaten.push(obj);
      this.holder.add(obj);
    }
    this.root.add(this.holder);
    if (this.hand) {
      const h = cfg.hand ?? {};
      this.holder.position.set(h.x ?? 0.17, h.h ?? -0.15, -(h.s ?? 0.5));
      const r = h.rot ?? [-35, 0, 0];
      _e.set((r[0] ?? 0) * DEG, (r[1] ?? 0) * DEG, (r[2] ?? 0) * DEG);
      this.baseQuat.setFromEuler(_e);
      this.root.visible = false;
      ctx.handScene.add(this.root);
    } else {
      const at = cfg.at ?? { s: 0, x: 0 };
      const s = from.pathRange[1] + at.s;
      ctx.path.localToWorld(s, at.x, at.h ?? 0, this.root.position);
      ctx.path.quaternionAt(s, at.x, at.yaw ?? 0, this.root.quaternion);
      ctx.world.add(this.root);
    }
    this.apply(0);
  }

  /** `suppressed`: something else holds the hand (an interaction or a data sequence). */
  update(playerS: number, suppressed: boolean): void {
    const t = clamp((playerS - this.s0) / (this.s1 - this.s0), 0, 1);
    this.t = t;
    if (this.hand) {
      const visible = !suppressed && t > 0 && t < 1;
      this.root.visible = visible;
      if (!visible) return;
      this.ctx.anchorPose('hand', {}, _pose);
      this.root.position.copy(_pose.position);
      this.root.quaternion.copy(_pose.quaternion);
    }
    this.eat(t);
    this.apply(t);
    if (!this.crossed && t >= 0.5) {
      this.crossed = true;
      this.root.updateMatrixWorld(true);
      this.ctx.burst(this.holder.getWorldPosition(_w), 'sparkle', this.hand ? 10 : 24);
      this.ctx.sound('transform');
    } else if (this.crossed && t < 0.3) {
      this.crossed = false;
    }
  }

  /** Bites taken as the walk passes the `eat` fractions (walking back does not un-eat, the morph resets at 0). */
  private eat(t: number): void {
    const eat = this.cfg.eat;
    if (!eat || this.eaten.length === 0) return;
    if (t <= 0) {
      this.bites = 0;
      return;
    }
    let n = 0;
    for (const at of eat.at) if (t >= at) n++;
    n = Math.min(n, this.eaten.length);
    if (n > this.bites) {
      this.bites = n;
      this.ctx.sound(eat.sound ?? 'bite');
    }
  }

  private apply(t: number): void {
    const m = smoothstep(0.3, 0.7, t);
    const envelope = this.hand ? smoothstep(0, 0.1, t) * (1 - smoothstep(0.9, 1, t)) : 1;
    const kFrom = envelope * (1 - easeInOutCubic(clamp(m * 1.7, 0, 1)));
    const kTo = envelope * (m <= 0.35 ? 0 : easeOutBack(clamp((m - 0.35) / 0.65, 0, 1), 1.7));
    // The bun as it is now: whole, or what the last bite left.
    const current = this.bites > 0 ? this.eaten[this.bites - 1]! : this.fromObj;
    for (const obj of [this.fromObj, ...this.eaten]) {
      obj.visible = obj === current && kFrom > 0.003;
      obj.scale.setScalar(Math.max(1e-4, (this.cfg.scaleFrom ?? 1) * kFrom));
    }
    this.toObj.scale.setScalar(Math.max(1e-4, (this.cfg.scaleTo ?? 1) * kTo));
    this.toObj.visible = kTo > 0.003;
    // A gentle turn while it changes, so the swap reads as one object turning over (it stays standing on the road).
    const twist = Math.sin(m * Math.PI) * 0.7;
    this.holder.quaternion.copy(this.baseQuat).multiply(_q.setFromAxisAngle(this.hand ? _zAxis : _yAxis, this.hand ? Math.sin(m * Math.PI) * 0.5 : twist));
    if (this.hand) this.holder.position.y = (this.cfg.hand?.h ?? -0.15) + Math.sin(m * Math.PI) * 0.04;
  }

  dispose(): void {
    this.root.parent?.remove(this.root);
    disposeObject(this.fromObj);
    disposeObject(this.toObj);
    for (const obj of this.eaten) disposeObject(obj);
    this.root.clear();
  }
}
