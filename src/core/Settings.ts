import { clamp } from './math';

/**
 * How the view turns on a touch screen: swipes only; the phone's own motion (the gyroscope) with swipes as the fallback;
 * or both, the motion giving a light offset and swipes the larger turns (see src/input/GyroscopeInput).
 */
export type LookMode = 'touch' | 'gyro' | 'hybrid';

/** Player-facing options, stored separately from journey saves. */
export interface GameSettings {
  /** 0..1 master volume. */
  volume: number;
  /** 0..1 background-music volume (under the master volume). */
  musicVolume: number;
  /** 0..1 ambience beds and the era's sound events. */
  ambientVolume: number;
  /** 0..1 interaction foley, memory and data sounds. */
  sfxVolume: number;
  muted: boolean;
  /** Mouse sensitivity multiplier. */
  sensitivity: number;
  invertY: boolean;
  /** Narrative text size multiplier. */
  textSize: number;
  /** Narrative text opacity multiplier. */
  textOpacity: number;
  /** Field of view offset in degrees. */
  fovOffset: number;
  /** auto: lower shadows when frames are slow; high / low: fixed. */
  quality: 'auto' | 'high' | 'low';
  showHints: boolean;
  /** Head bob while walking and the gentle sway of the view (off for players prone to motion sickness). */
  cameraMotion: boolean;
  /** 0..1 strength of the screen effects of memories (line-art sweeps, glitches, colour shifts, particles). */
  effectsIntensity: number;
  /** Look speed of a swipe on a touch screen (multiplier). */
  touchSensitivity: number;
  /** The look mode chosen on a touch screen (the gyroscope needs the player's consent each visit, see GyroscopeInput). */
  lookMode: LookMode;
  /** Degrees of view per degree the phone turns. */
  gyroSensitivity: number;
  /** Degrees of the phone's motion ignored around the calibrated centre. */
  gyroDeadzone: number;
  /** 0..1 smoothing of the phone's motion (0: raw, 1: slow and soft). */
  gyroSmoothing: number;
  /** How far (degrees) the phone's motion may turn the view to either side, and up or down. */
  gyroRangeX: number;
  gyroRangeY: number;
}

const KEY = 'life-planet.settings.v1';

export const DEFAULT_SETTINGS: GameSettings = {
  volume: 0.8,
  musicVolume: 0.6,
  ambientVolume: 0.9,
  sfxVolume: 0.9,
  muted: false,
  sensitivity: 1,
  invertY: false,
  textSize: 1,
  textOpacity: 1,
  fovOffset: 0,
  quality: 'auto',
  showHints: true,
  cameraMotion: true,
  effectsIntensity: 1,
  touchSensitivity: 1,
  lookMode: 'touch',
  gyroSensitivity: 1.6,
  gyroDeadzone: 1.5,
  gyroSmoothing: 0.5,
  gyroRangeX: 80,
  gyroRangeY: 45,
};

/** A finite number from a stored value, else the default (0 is a valid setting). */
function num(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function loadSettings(): GameSettings {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const v = JSON.parse(raw) as Partial<GameSettings>;
    return sanitizeSettings({ ...DEFAULT_SETTINGS, ...v });
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function sanitizeSettings(v: GameSettings): GameSettings {
  return {
    volume: clamp(Number(v.volume) || 0, 0, 1),
    musicVolume: clamp(Number.isFinite(Number(v.musicVolume)) ? Number(v.musicVolume) : 0.6, 0, 1),
    ambientVolume: clamp(Number.isFinite(Number(v.ambientVolume)) ? Number(v.ambientVolume) : 0.9, 0, 1),
    sfxVolume: clamp(Number.isFinite(Number(v.sfxVolume)) ? Number(v.sfxVolume) : 0.9, 0, 1),
    muted: Boolean(v.muted),
    sensitivity: clamp(Number(v.sensitivity) || 1, 0.3, 2.5),
    invertY: Boolean(v.invertY),
    textSize: clamp(Number(v.textSize) || 1, 0.7, 1.5),
    textOpacity: clamp(Number(v.textOpacity) || 1, 0.4, 1),
    fovOffset: clamp(Number(v.fovOffset) || 0, -10, 20),
    quality: v.quality === 'high' || v.quality === 'low' ? v.quality : 'auto',
    showHints: v.showHints !== false,
    cameraMotion: v.cameraMotion !== false,
    effectsIntensity: clamp(Number.isFinite(Number(v.effectsIntensity)) ? Number(v.effectsIntensity) : 1, 0, 1),
    touchSensitivity: clamp(num(v.touchSensitivity, 1), 0.3, 2.5),
    lookMode: v.lookMode === 'gyro' || v.lookMode === 'hybrid' ? v.lookMode : 'touch',
    gyroSensitivity: clamp(num(v.gyroSensitivity, 1.6), 0.5, 3),
    gyroDeadzone: clamp(num(v.gyroDeadzone, 1.5), 0, 8),
    gyroSmoothing: clamp(num(v.gyroSmoothing, 0.5), 0, 1),
    gyroRangeX: clamp(num(v.gyroRangeX, 80), 20, 150),
    gyroRangeY: clamp(num(v.gyroRangeY, 45), 10, 75),
  };
}

export function saveSettings(settings: GameSettings): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* storage unavailable */
  }
}
