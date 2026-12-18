export interface TriggerZone {
  id: string;
  owner: string;
  /** Absolute path range. */
  s0: number;
  s1: number;
  x0?: number;
  x1?: number;
  once?: boolean;
  onEnter?: () => void;
  onExit?: () => void;
  onInside?: (dt: number) => void;
}

interface ZoneState {
  zone: TriggerZone;
  inside: boolean;
  fired: boolean;
}

/**
 * Path-space trigger volumes. Because the road is one-way, a zone spanning
 * the full road width is guaranteed to fire before the player can pass it.
 */
export class TriggerSystem {
  private readonly zones = new Map<string, ZoneState>();

  add(zone: TriggerZone): void {
    this.zones.set(zone.id, { zone, inside: false, fired: false });
  }

  remove(id: string): void {
    this.zones.delete(id);
  }

  removeOwner(owner: string): void {
    for (const [id, state] of [...this.zones]) if (state.zone.owner === owner) this.zones.delete(id);
  }

  resetOwner(owner: string): void {
    for (const state of this.zones.values()) {
      if (state.zone.owner !== owner) continue;
      state.inside = false;
      state.fired = false;
    }
  }

  /** Mark zones entirely behind `s` as already fired (resume from a checkpoint). */
  skipBefore(s: number): void {
    for (const state of this.zones.values()) if (state.zone.s1 < s) state.fired = true;
  }

  update(s: number, x: number, dt: number): void {
    for (const state of this.zones.values()) {
      const z = state.zone;
      const inside = s >= z.s0 && s <= z.s1 && x >= (z.x0 ?? -Infinity) && x <= (z.x1 ?? Infinity);
      if (inside && !state.inside) {
        state.inside = true;
        if (!(z.once && state.fired)) {
          state.fired = true;
          z.onEnter?.();
        }
      } else if (!inside && state.inside) {
        state.inside = false;
        z.onExit?.();
      }
      if (inside) z.onInside?.(dt);
    }
  }

  list(): TriggerZone[] {
    return [...this.zones.values()].map((z) => z.zone);
  }
}
