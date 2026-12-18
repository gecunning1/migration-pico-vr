/**
 * VR 3-Tier Quality & Performance Configuration (Section 07 & 08).
 *
 * - low:      PICO Standalone Compatibility Mode (max stability, 72/90 FPS priority)
 * - balanced: PICO 4 Ultra Enterprise Standalone Default Mode (unified art + smooth FPS)
 * - ultra:    PCVR / High-Performance Mode (full shadows, full meadow density, high res)
 */

export type VRQualityTier = 'low' | 'balanced' | 'ultra';

export interface VRQualityProfile {
  readonly tier: VRQualityTier;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly description: string;
  /** WebXR XRWebGLLayer framebufferScaleFactor (applied before session start). */
  readonly framebufferScale: number;
  /** Fixed foveated rendering intensity (0 = off, 1 = max, supported on PICO 4 Ultra). */
  readonly foveation: number;
  /** Shadow level mapped to GameManager.setShadowLevel (0 = off, 1 = 1024, 2 = 2048). */
  readonly shadowLevel: 0 | 1 | 2;
  /** Meadow / grass / flower instancing density multiplier (0..1). */
  readonly artDensity: number;
  /** Particle & ambient air multiplier (0..1). */
  readonly particleScale: number;
  /** Static object cull distance in metres. */
  readonly cullDistance: number;
  /** Maximum simultaneous dynamic street lamps in ArtShaders. */
  readonly maxLamps: number;
  /** Whether WorldFold vertex shader curvature runs at full strength in VR. */
  /** Preferred target frame rate for diagnostics (72 base, 90 advanced). */
  readonly targetFps: number;
}

export const VR_QUALITY_PROFILES: Readonly<Record<VRQualityTier, VRQualityProfile>> = {
  low: {
    tier: 'low',
    labelZh: 'Low · 一体机兼容',
    labelEn: 'Low (Standalone Compat)',
    description: '关闭实时阴影、降低粒子与植被密度并启用最大注视点渲染，优先保证 PICO 一体机稳定帧率。',
    framebufferScale: 0.7,
    foveation: 1.0,
    shadowLevel: 0,
    artDensity: 0.35,
    particleScale: 0.3,
    cullDistance: 68,
    maxLamps: 2,
    targetFps: 72,
  },
  balanced: {
    tier: 'balanced',
    labelZh: 'Balanced · 平衡',
    labelEn: 'Balanced',
    description: '保留风格化材质、轻量化阴影与氛围粒子，兼顾 PICO 4 Ultra 画质统一性与流畅度。',
    framebufferScale: 0.85,
    foveation: 0.65,
    shadowLevel: 1,
    artDensity: 0.7,
    particleScale: 0.65,
    cullDistance: 92,
    maxLamps: 4,
    targetFps: 72,
  },
  ultra: {
    tier: 'ultra',
    labelZh: 'Ultra · 高性能 / PCVR',
    labelEn: 'Ultra (PCVR / High)',
    description: '全精度阴影、完整植被密度与高分辨率渲染，适用于 PCVR OpenXR 企业串流及高性能设备。',
    framebufferScale: 1.2,
    foveation: 0.2,
    shadowLevel: 2,
    artDensity: 1.0,
    particleScale: 1.0,
    cullDistance: 130,
    maxLamps: 6,
    targetFps: 90,
  },
};

const QUALITY_STORAGE_KEY = 'life-planet.vr.quality.v1';

export type VRRuntimeHint = 'pico-standalone' | 'standalone-vr' | 'pcvr-or-desktop';

export function detectVRRuntimeHint(): VRRuntimeHint {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  if (/PICO|PicoBrowser|ByteDance.*VR|A9210|A8110|A8210|A9410/i.test(ua)) return 'pico-standalone';
  if (/OculusBrowser|Quest|Mobile VR|Vive|Focus/i.test(ua)) return 'standalone-vr';
  return 'pcvr-or-desktop';
}

export function defaultVRQualityTier(): VRQualityTier {
  const hint = detectVRRuntimeHint();
  if (hint === 'pico-standalone') return 'low';
  return 'balanced';
}

export function loadVRQualityTier(): VRQualityTier {
  try {
    const raw = window.localStorage.getItem(QUALITY_STORAGE_KEY);
    if (raw === 'low' || raw === 'balanced' || raw === 'ultra') return raw;
  } catch {
    /* ignore storage failures */
  }
  return defaultVRQualityTier();
}

export function saveVRQualityTier(tier: VRQualityTier): void {
  try {
    window.localStorage.setItem(QUALITY_STORAGE_KEY, tier);
  } catch {
    /* ignore storage failures */
  }
}

export function nextVRQualityTier(tier: VRQualityTier): VRQualityTier {
  return tier === 'low' ? 'balanced' : tier === 'balanced' ? 'ultra' : 'low';
}
