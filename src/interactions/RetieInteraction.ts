import * as THREE from 'three';
import { WIND } from '../art/ArtShaders';
import type { InteractionStepConfig } from '../core/Config';
import { clamp, lerp, smoothstep } from '../core/math';
import type { PointerResult, RigHost, RigObject, RigTether, StepRuntime } from './types';

/**
 * tied: as it was hung (before the step begins, and in a memory already lived); calm → gust → slipping: the wind comes
 * and works the knot loose; free: the end hangs and swings from the support; held: in the player's hand; tying → done.
 */
type Phase = 'tied' | 'calm' | 'gust' | 'slipping' | 'free' | 'held' | 'tying' | 'done';

const _k = new THREE.Vector3();
const _h = new THREE.Vector3();
const _base = new THREE.Vector3();
const _n = new THREE.Vector3();
const _g = new THREE.Vector3();
const _w = new THREE.Vector3();
const _t = new THREE.Vector3();
const _v = new THREE.Vector3();
const _d = new THREE.Vector3();
const _up = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _y = new THREE.Vector3(0, 1, 0);

/** Where the rope's loop sits on the hook, in the hook's own frame (its -x points out of the wall). */
const TIE_AT = new THREE.Vector3(-0.1, 0.012, 0);
/** The jerks of the knot working loose: how far the end slides toward the support (share of the tail) and when. */
const SLIPS: ReadonlyArray<readonly [number, number]> = [[0.05, 0], [0.11, 0.42], [0.17, 0.78]];
const SLIP_TIME = 1.05;

/**
 * Retie: a clothesline runs over a post and is tied off on a hook in the wall. A gust comes through the yard, the knot
 * works loose in three jerks and the end falls free: the line sags, the washing drops and swings. The player takes the
 * hanging end and draws it back to the hook; the line takes up its slack as it is pulled (the washing rises with it),
 * the hook lights as the end comes near, and let go there the rope is tied off, the line pulled taut, the wind dies.
 *
 * The line's sag follows how much rope hangs below the post (the tail), so what the player pulls and what the
 * washing does are one motion.
 */
export class RetieInteraction implements StepRuntime {
  readonly cfg: InteractionStepConfig;
  readonly followsView = true;
  partial = 0;
  complete = false;
  private readonly rig: RigHost;
  private phase: Phase = 'tied';
  private t = 0;
  private sinceLoose = 0;
  /** The end of the rope and where it was last step (world; Verlet). */
  private readonly end = new THREE.Vector3();
  private readonly prev = new THREE.Vector3();
  private placed = false;
  /** Rope hanging below the support now (m): the line's slack. */
  private length = 0;
  private slipFrom = 0;
  private slipStep = -1;
  private grabDepth = 1;
  private readonly ray = new THREE.Ray();
  private hasRay = false;
  private wind = 0;
  private settle = 0;
  private hookGlow = 0;
  private flash = 0;

  constructor(cfg: InteractionStepConfig, rig: RigHost) {
    this.cfg = cfg;
    this.rig = rig;
  }

  get grabbing(): boolean {
    return this.phase === 'held';
  }

  /** Nothing to say until the rope has fallen, and a while after (the scene shows it). */
  get quiet(): boolean {
    if (this.phase === 'free' || this.phase === 'held') return this.sinceLoose < (this.cfg.hintAfter ?? 10);
    return this.phase !== 'tying' && this.phase !== 'done';
  }

  private line(): RigObject | undefined {
    return this.rig.get(this.cfg.target);
  }

  private hook(): RigObject | undefined {
    return this.rig.get(this.cfg.to);
  }

  private tether(): RigTether | undefined {
    return this.rig.tether(this.cfg.target);
  }

  private get slack(): number {
    return this.cfg.slack ?? 1.05;
  }

  /** The support (k), the tie point on the hook (h) and the hook's base on the wall with the wall's normal (world). */
  private frame(): boolean {
    const tether = this.tether();
    const hook = this.hook();
    const line = this.line();
    if (!tether?.via || !hook || !line) return false;
    const parent = line.object.parent;
    _k.copy(tether.via);
    if (parent) parent.localToWorld(_k);
    hook.object.updateMatrixWorld();
    hook.object.localToWorld(_h.copy(TIE_AT));
    hook.object.getWorldPosition(_base);
    hook.object.localToWorld(_n.set(-1, 0, 0)).sub(_base).normalize();
    return true;
  }

  /** Taut rope between the support and the hook. */
  private get reach(): number {
    return _k.distanceTo(_h);
  }

  /** Slack below the support → sag of the line: loose with the end hanging, taut with it tied off. */
  private sagOf(length: number): number {
    const tether = this.tether();
    if (!tether) return 0;
    return lerp(tether.loose, tether.tight, smoothstep(this.slack, this.reach, length));
  }

  begin(): void {
    this.reset();
    this.phase = 'calm';
  }

  accepts(obj: RigObject): boolean {
    return obj.id === this.rig.resolve(this.cfg.target) && (this.phase === 'free' || this.phase === 'held');
  }

  pointerDown(obj: RigObject, ray: THREE.Ray | null): PointerResult {
    if (!this.accepts(obj) || this.phase !== 'free') return 'reject';
    this.phase = 'held';
    const cam = this.rig.camera.getWorldPosition(_t);
    if (ray) {
      this.ray.copy(ray);
      this.hasRay = true;
      this.grabDepth = Math.max(0.4, _v.copy(this.end).sub(ray.origin).dot(ray.direction));
    } else {
      this.grabDepth = Math.max(0.4, cam.distanceTo(this.end));
    }
    this.rig.sound('pick');
    return 'grab';
  }

  drag(_dx: number, _dy: number, ray: THREE.Ray | null): void {
    if (this.phase !== 'held' || !ray) return;
    this.ray.copy(ray);
    this.hasRay = true;
  }

  pointerUp(): void {
    if (this.phase !== 'held') return;
    this.hasRay = false;
    if (!this.frame()) return;
    const near = this.cfg.snapRadius ?? 0.38;
    if (this.end.distanceTo(_h) < near * 1.15) {
      this.phase = 'tying';
      this.t = 0;
      return;
    }
    // Let go short of the hook: the line's weight draws the rope back over the post and the end swings down.
    this.phase = 'free';
    this.t = 0;
    this.prev.copy(this.end);
  }

  update(): void { /* the rope moves every frame, current or not: animate */ }

  glowOf(obj: RigObject): number {
    return obj.id === this.rig.resolve(this.cfg.to) ? this.hookGlow : 0;
  }

  animate(dt: number): void {
    const line = this.line();
    const tether = this.tether();
    if (!line || !tether || !this.frame()) return;
    const reach = this.reach;
    if (!this.placed) {
      this.end.copy(_h);
      this.prev.copy(_h);
      this.length = reach;
      this.placed = true;
    }
    this.t += dt;
    const W = this.windNow(dt);
    switch (this.phase) {
      case 'tied':
      case 'done':
        this.end.copy(_h);
        this.prev.copy(_h);
        this.length = reach;
        break;
      case 'calm':
        this.end.copy(_h);
        this.prev.copy(_h);
        this.length = reach;
        if (this.t >= (this.cfg.calm ?? 1.4)) {
          this.phase = 'gust';
          this.t = 0;
          this.rig.sound('gust');
        }
        break;
      case 'gust':
        this.end.copy(_h);
        this.prev.copy(_h);
        this.length = reach;
        if (this.t >= (this.cfg.gust ?? 1.3)) {
          this.phase = 'slipping';
          this.t = 0;
          this.slipStep = -1;
          this.slipFrom = 0;
          this.rig.sound('slip');
        }
        break;
      case 'slipping':
        this.slip();
        break;
      case 'free':
        this.sinceLoose += dt;
        // The line's weight draws the rope over the post until only the slack hangs.
        this.length = this.slack + (this.length - this.slack) * Math.exp(-3.2 * dt);
        this.swing(dt, W);
        break;
      case 'held':
        this.sinceLoose += dt;
        this.hold(dt);
        break;
      case 'tying': {
        const k = clamp(this.t / 0.16, 0, 1);
        this.end.lerp(_h, 1 - Math.exp(-28 * dt));
        if (k >= 1) {
          this.end.copy(_h);
          this.phase = 'done';
          this.complete = true;
          this.partial = 1;
          this.settle = 0;
          this.flash = 1;
        }
        this.prev.copy(this.end);
        this.length = lerp(this.length, reach, k);
        break;
      }
    }

    // The line and its tail.
    const d = this.end.distanceTo(_k);
    let sag = this.sagOf(this.length);
    if (this.phase === 'done') {
      // pulled taut, it bounces once or twice and rests
      this.settle += dt;
      sag = tether.tight + (tether.loose - tether.tight) * 0.18 * Math.exp(-4 * this.settle) * Math.cos(18 * this.settle);
    }
    tether.sag = Math.max(0.005, sag);
    const droop = this.length > d ? Math.sqrt((3 * d * (this.length - d)) / 8) : 0;
    tether.tailSag = clamp(0.015 + droop, 0.015, 0.5);
    if (this.phase === 'held' || this.phase === 'free' || this.phase === 'slipping') {
      this.partial = this.phase === 'held' ? smoothstep(this.slack, reach, d) * 0.5 : 0;
    }

    // The end turns along the rope it hangs from (its pick volume reaches up the rope).
    const parent = line.object.parent;
    _t.copy(this.end);
    if (parent) parent.worldToLocal(_t);
    line.object.position.copy(_t);
    _d.copy(_k).sub(this.end);
    if (_d.lengthSq() > 1e-6) {
      _d.normalize();
      _up.copy(_y).applyQuaternion(line.homeQuat);
      line.pose ??= new THREE.Quaternion();
      line.pose.setFromUnitVectors(_up, _d).multiply(line.homeQuat);
    }

    // The hook shows where the rope goes as the end comes near, and lights once when it is tied.
    const near = this.phase === 'held' ? 1 - smoothstep(0.15, 1.2, this.end.distanceTo(_h)) : 0;
    const want = this.phase === 'held' ? 0.12 + 0.7 * near : this.phase === 'free' ? 0.08 : 0;
    this.flash = Math.max(0, this.flash - dt / 0.7);
    this.hookGlow = Math.max(lerp(this.hookGlow, want, 1 - Math.exp(-10 * dt)), this.flash * 0.9);
  }

  /** The gust that loosens the knot, the breeze while the line hangs loose, and the calm once it is tied again. */
  private windNow(dt: number): number {
    let want = 0;
    if (this.phase === 'gust') want = smoothstep(0, 0.8, this.t);
    else if (this.phase === 'slipping') want = 1;
    else if (this.phase === 'free' || this.phase === 'held') want = lerp(1, 0.38, smoothstep(0.5, 4, this.sinceLoose)) + 0.12 * Math.sin(this.sinceLoose * 1.3);
    const rate = this.phase === 'done' || this.phase === 'tying' ? 0.9 : 3.2;
    this.wind += (want - this.wind) * (1 - Math.exp(-rate * dt));
    if (this.phase !== 'tied') WIND.rope = clamp(this.wind, 0, 1);
    return this.wind;
  }

  /** Three jerks along the tail toward the post; on the last the end comes off the hook and falls. */
  private slip(): void {
    const reach = this.reach;
    while (this.slipStep + 1 < SLIPS.length && this.t >= SLIPS[this.slipStep + 1]![1]) {
      this.slipStep++;
      this.slipFrom = this.slipStep > 0 ? SLIPS[this.slipStep - 1]![0] : 0;
      // (the knot creaks as it starts to give, and again as it lets go)
      if (this.slipStep === SLIPS.length - 1) this.rig.sound('slip');
    }
    const [to, at] = SLIPS[Math.max(0, this.slipStep)]!;
    const k = smoothstep(0, 0.09, this.t - at);
    const slide = lerp(this.slipFrom, to, k);
    this.prev.copy(this.end);
    this.end.copy(_h).lerp(_k, slide);
    this.length = reach * (1 - slide);
    if (this.t >= SLIP_TIME) {
      // off the hook: it drops away from the wall
      this.phase = 'free';
      this.t = 0;
      this.sinceLoose = 0;
      this.prev.copy(this.end).addScaledVector(_n, -0.012);
      this.rig.run(this.cfg.onLoose);
    }
  }

  /** The end swings from the post on the rope left below it: gravity, the wind across the yard, the wall and ground. */
  private swing(dt: number, wind: number): void {
    _g.copy(_k).normalize().multiplyScalar(-9.8);
    // the wind blows across the line from the wall toward the yard
    _w.copy(_k).sub(_h);
    _up.copy(_k).normalize();
    _w.addScaledVector(_up, -_w.dot(_up)).normalize().multiplyScalar(wind * (2.2 + 0.9 * Math.sin(this.sinceLoose * 2.3)));
    const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / steps;
    // (the rope running over the post brakes the first swings hard)
    const drag = 1.4 + 2.6 * Math.exp(-1.2 * this.t);
    for (let i = 0; i < steps; i++) {
      _v.copy(this.end).sub(this.prev).multiplyScalar(Math.max(0, 1 - drag * h));
      this.prev.copy(this.end);
      this.end.add(_v).addScaledVector(_g, h * h).addScaledVector(_w, h * h);
      this.constrain(this.length);
    }
  }

  /** In the hand: the end follows the pointer, toward the hook's depth as the pointer comes onto it, harder as it pulls. */
  private hold(dt: number): void {
    const reach = this.reach;
    const pullMax = reach + 0.12;
    if (this.hasRay) {
      const o = this.ray.origin;
      const dir = this.ray.direction;
      const hookDepth = Math.max(0.3, _v.copy(_h).sub(o).dot(dir));
      const onHook = 1 - smoothstep(0.2, 0.9, this.ray.distanceToPoint(_h));
      _t.copy(o).addScaledVector(dir, lerp(this.grabDepth, hookDepth, onHook));
    } else {
      _t.copy(this.end);
    }
    // no further than the rope reaches, not into the wall or the ground
    _d.copy(_t).sub(_k);
    if (_d.length() > pullMax) _t.copy(_k).addScaledVector(_d.normalize(), pullMax);
    this.keepClear(_t);
    const tension = smoothstep(this.slack, reach, this.end.distanceTo(_k));
    this.prev.copy(this.end);
    this.end.lerp(_t, 1 - Math.exp(-lerp(20, 7, tension) * dt));
    // close to the hook the loop finds it
    const near = this.cfg.snapRadius ?? 0.38;
    const gap = this.end.distanceTo(_h);
    if (gap < near) this.end.lerp(_h, (1 - Math.exp(-9 * dt)) * (1 - gap / near));
    this.length = Math.max(this.slack, this.end.distanceTo(_k));
  }

  private constrain(length: number): void {
    _d.copy(this.end).sub(_k);
    const d = _d.length();
    if (d > length) this.end.copy(_k).addScaledVector(_d, length / d);
    this.keepClear(this.end);
  }

  /** Off the wall's face and above the ground. */
  private keepClear(p: THREE.Vector3): void {
    const off = _v.copy(p).sub(_base).dot(_n);
    if (off < 0.05) p.addScaledVector(_n, 0.05 - off);
    const tether = this.tether();
    const ground = tether ? _k.length() - this.viaHeight() : 0;
    const height = p.length() - ground;
    if (tether && height < 0.08) p.setLength(ground + 0.08);
  }

  /** Height of the support above the ground (the rig places it [s, x, h]). */
  private viaHeight(): number {
    return this.line()?.cfg.tether?.via?.[2] ?? 1.8;
  }

  private reset(): void {
    this.phase = 'tied';
    this.t = 0;
    this.sinceLoose = 0;
    this.partial = 0;
    this.complete = false;
    this.placed = false;
    this.hasRay = false;
    this.wind = 0;
    this.settle = 0;
    this.hookGlow = 0;
    this.flash = 0;
    this.slipStep = -1;
    const line = this.line();
    if (line) line.pose = null;
  }

  dispose(): void {
    this.reset();
    WIND.rope = 0;
  }
}
