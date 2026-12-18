export const DEG = Math.PI / 180;

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const clamp01 = (v: number): number => clamp(v, 0, 1);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export function inverseLerp(a: number, b: number, v: number): number {
  if (b === a) return v >= b ? 1 : 0;
  return clamp01((v - a) / (b - a));
}

export function smoothstep(a: number, b: number, v: number): number {
  const t = inverseLerp(a, b, v);
  return t * t * (3 - 2 * t);
}

export const easeOutCubic = (t: number): number => 1 - Math.pow(1 - t, 3);
export const easeInCubic = (t: number): number => t * t * t;
export const easeInOutCubic = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const easeInOutSine = (t: number): number => -(Math.cos(Math.PI * t) - 1) / 2;

export function easeOutBack(t: number, s = 1.70158): number {
  const u = t - 1;
  return 1 + (s + 1) * u * u * u + s * u * u;
}

/** Held upright, the view keeps at least this much width (degrees): the scenes were framed for a wide screen. */
const PORTRAIT_MIN_HFOV = 58;
const PORTRAIT_MAX_FOV = 100;

/**
 * The vertical lens (degrees) for a view of `aspect`: as given on a wide screen; on a tall one (a phone held upright)
 * widened until the view is at least PORTRAIT_MIN_HFOV wide, up to PORTRAIT_MAX_FOV.
 */
export function portraitFov(fov: number, aspect: number): number {
  if (aspect >= 1 || aspect <= 0) return fov;
  const need = (2 * Math.atan(Math.tan((PORTRAIT_MIN_HFOV * DEG) / 2) / aspect)) / DEG;
  return Math.min(PORTRAIT_MAX_FOV, Math.max(fov, need));
}

/** Frame-rate independent exponential approach. */
export const damp = (current: number, target: number, lambda: number, dt: number): number =>
  lerp(current, target, 1 - Math.exp(-lambda * dt));

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export const randRange = (rng: () => number, a: number, b: number): number => a + (b - a) * rng();

export function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length) % items.length] as T;
}

/** Smooth 0..1 window: 0 before `from`, 1 after `to`. */
export function windowT(p: number, from: number, to: number): number {
  return smoothstep(from, Math.max(from + 1e-4, to), p);
}

export function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function formatNumber(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return (Math.round(value * 100) / 100).toString();
}
