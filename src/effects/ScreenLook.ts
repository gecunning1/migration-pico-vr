import * as THREE from 'three';
import { queueDigitize } from '../art/ArtDirector';
import type { EffectConfig } from '../core/Config';
import { clamp, smoothstep } from '../core/math';
import { INK_SKY, inkLook, resolveInkStyle, type InkStyle } from '../post/InkPass';
import { sceneLook } from '../post/ScreenFilter';
import { effectT, type MemoryEffect, type NodeContext } from './types';

/**
 * The look of the whole picture follows the memory: grain and sepia while old trips flash past, a zoom blur
 * at speed, a soft glow as the lamps come on. `look` holds screen-filter settings, blended in by the effect's
 * strength and the player's presence in the node.
 */
export class ScreenLookEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  private readonly ctx: NodeContext;

  constructor(cfg: EffectConfig, ctx: NodeContext) {
    this.cfg = cfg;
    this.ctx = ctx;
  }

  apply(progress: number): void {
    sceneLook.add(this.cfg.look, effectT(this.cfg, progress) * this.ctx.presence());
  }

  dispose(): void {}
}

/**
 * The memory turns digital: once the effect switches on, a scan front sweeps out from `point` at `speed` m/s
 * and every surface it passes becomes a glowing grid (the toon shader, see ArtShaders DIGITIZE), while the
 * screen takes on `look` (scanlines, a monitor's pixels, glitches). It stays digital while the memory holds
 * and fades as the player walks out of the node; when the memory winds back the front sweeps back in.
 */
export class DigitizeEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  private readonly ctx: NodeContext;
  private readonly origin = new THREE.Vector3();
  private readonly basis = new THREE.Matrix3();
  private readonly color: THREE.Color;
  private radius = 0;

  constructor(cfg: EffectConfig, ctx: NodeContext) {
    this.cfg = cfg;
    this.ctx = ctx;
    const [s = 0, x = 0, h = 1] = cfg.point ?? [];
    const frame = ctx.path.localFrame(ctx.start + s, x, h);
    this.origin.copy(frame.pos);
    // Columns: right, up and back (toward the incoming player), the axes the grid lines follow.
    this.basis.set(
      frame.right.x, frame.up.x, -frame.tangent.x,
      frame.right.y, frame.up.y, -frame.tangent.y,
      frame.right.z, frame.up.z, -frame.tangent.z,
    );
    this.color = new THREE.Color(cfg.color ?? '#6fe3ff');
  }

  apply(progress: number, dt: number): void {
    const on = effectT(this.cfg, progress) > 0.5;
    const speed = Math.max(0.5, this.cfg.speed ?? 6);
    // Out to the reach of the room and beyond; back in quickly when the memory lets go.
    this.radius = on ? Math.min(90, this.radius + speed * dt) : Math.max(0, this.radius - speed * 3 * dt);
    const strength = smoothstep(0, 1.2, this.radius) * clamp(this.ctx.presence(), 0, 1);
    if (strength <= 0.001) return;
    queueDigitize(this.origin, this.basis, this.radius, strength, this.color);
    // The screen goes digital as the front passes the player (about 3 m out), not at once.
    sceneLook.add(this.cfg.look, strength * smoothstep(1, 5, this.radius));
  }

  dispose(): void {}
}

/** Farthest the outer front goes: well past the sky (INK_SKY), so the whole picture is drawn. */
const INK_REACH = INK_SKY + 45;

/**
 * The memory is redrawn as a drawing: when the interaction is complete, a front races out from the player's eyes
 * (starting at `speed` m/s and speeding up, so the sky goes over within a second or two) and everything
 * behind it turns to ink lines and flat washes in `palette` (see post/InkPass). It holds through the pause
 * to look around; when the data begins (or the node completes, with `release: complete`) a second front races
 * out after the first and brings the colour back.
 */
export class InkEffect implements MemoryEffect {
  readonly cfg: EffectConfig;
  private readonly ctx: NodeContext;
  private readonly style: InkStyle;
  private outer = 0;
  private inner = 0;

  constructor(cfg: EffectConfig, ctx: NodeContext) {
    this.cfg = cfg;
    this.ctx = ctx;
    this.style = resolveInkStyle(cfg.palette, { ...cfg.ink, scan: cfg.ink?.scan ?? cfg.color });
  }

  private grow(r: number, dt: number): number {
    return r + (Math.max(1, this.cfg.speed ?? 18) + r * 1.4) * dt;
  }

  apply(_progress: number, dt: number): void {
    // From the moment the interaction is complete, through the pause to look around (and the data too when
    // released only at `complete`).
    const state = this.ctx.state;
    const rel = this.cfg.release;
    // (`leave`: the colour comes back for the data, then the memory redraws itself once more as the player walks on,
    // fading with the node's presence beyond its end)
    const on = state === 'reveal' || (state === 'data' && rel === 'complete') || (rel === 'leave' && (state === 'complete' || state === 'passed'));
    if (on) {
      // A new drawing starts at the eyes.
      if (this.inner > 0) this.outer = this.inner = 0;
      this.outer = Math.min(INK_REACH, this.grow(this.outer, dt));
    } else if (this.outer > 0) {
      this.inner = this.grow(this.inner, dt);
      if (this.inner >= this.outer) this.outer = this.inner = 0;
    }
    if (this.outer <= 0) return;
    inkLook.add(this.style, this.inner, this.outer, clamp(this.ctx.presence(), 0, 1));
  }

  dispose(): void {}
}
