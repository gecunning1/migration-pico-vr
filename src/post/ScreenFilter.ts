import * as THREE from 'three';
import type { ScreenLookConfig } from '../core/Config';
import lookPackageJson from '../data/lookPackage.json';
import type { EmotionGrade } from '../systems/EmotionalVisualSystem';
import { InkPass, type InkLook } from './InkPass';

/*
 * Screen filter: a full-screen pass over the finished frame (scene, hand-held
 * props and floating texts; the DOM HUD stays crisp). While a filter is on,
 * the frame is drawn into an offscreen buffer that holds exactly what the
 * screen would show (same tone mapping and sRGB output, antialiased), then
 * redrawn through pixelation, colour grading, film grain, scanlines, vignette
 * and lens effects. At neutral settings nothing changes: the game draws
 * straight to the screen and the filter costs nothing.
 *
 * Two layers feed it: the player's own settings (the filter editor) and the
 * scene's look of the moment (an era's grade, a memory turning digital, a
 * train at speed), which is mixed fresh every frame (LookMixer) and lies
 * under the player's settings.
 *
 * Under both lies the chapter's emotional look (EmotionalVisualSystem): a grade of its own (exposure, contrast, colour
 * temperature, split toning, an accent colour kept alive, a vignette) and a thin ink outline found in the depth
 * buffer. Both leave out what the frame's alpha marks: text (drawn lowering it) and the data show (marked by
 * `protect`), which keep exactly their own look; grass and leaf cards take no outline.
 */

export interface FilterSettings {
  enabled: boolean;
  /** Pixel block size in screen pixels (1 = off). */
  pixelSize: number;
  /** Colour levels per channel (0 = off). */
  posterize: number;
  /** Ordered dithering between levels (0..1). */
  dither: number;
  /** Film grain amount (0..1), grain size in pixels, animated or still. */
  grain: number;
  grainSize: number;
  grainAnimated: boolean;
  /** CRT scanlines (0..1). */
  scanlines: number;
  /** Old film brightness flicker (0..1). */
  flicker: number;
  /** Exposure in stops (-1.5..1.5). */
  exposure: number;
  contrast: number;
  saturation: number;
  /** Warm (+) / cool (-) white balance, green (-) / magenta (+) tint. */
  temperature: number;
  tint: number;
  /** Faded film: lifted blacks, softer whites (0..1). */
  fade: number;
  sepia: number;
  vignette: number;
  /** Colour fringes toward the edges (0..1). */
  aberration: number;
  /** Soft bloom around bright areas (0..1). */
  glow: number;
  blur: number;
  sharpen: number;
  /** Barrel lens distortion (0..1). */
  distortion: number;
  /** Soft focus growing toward the edges (0..1). */
  edgeBlur: number;
  /** Zoom blur streaking out from the middle (0..1). */
  radialBlur: number;
  /** Digital glitches: torn rows and split colours (0..1). */
  glitch: number;
  /** A refresh band rolling down the screen (0..1). */
  scanBar: number;
  /** Fine pixel grid of a monitor (0..1). */
  lcd: number;
  /** Split toning: colour pushed into the shadows, and how much (0..1). */
  shadowTint: string;
  shadowTintAmount: number;
}

export const NEUTRAL_FILTER: Readonly<FilterSettings> = {
  enabled: true,
  pixelSize: 1,
  posterize: 0,
  dither: 0.5,
  grain: 0,
  grainSize: 1,
  grainAnimated: true,
  scanlines: 0,
  flicker: 0,
  exposure: 0,
  contrast: 1,
  saturation: 1,
  temperature: 0,
  tint: 0,
  fade: 0,
  sepia: 0,
  vignette: 0,
  aberration: 0,
  glow: 0,
  blur: 0,
  sharpen: 0,
  distortion: 0,
  edgeBlur: 0,
  radialBlur: 0,
  glitch: 0,
  scanBar: 0,
  lcd: 0,
  shadowTint: '#000000',
  shadowTintAmount: 0,
};

export const DEFAULT_FILTER: Readonly<FilterSettings> = {
  enabled: true,
  pixelSize: 2,
  // (V10: 8 levels a channel, not 5: the deeper shadows and the chapters' colours keep their gradation instead of
  // breaking into black blotches and pink-green bands; the pixels, scanlines and grain are as they were)
  posterize: 8,
  dither: 0.3,
  grain: 0.12,
  grainSize: 1.5,
  grainAnimated: false,
  scanlines: 0.69,
  flicker: 0.08,
  exposure: 0.05,
  contrast: 1.02,
  saturation: 0.9,
  temperature: 0,
  tint: 0,
  fade: 0.02,
  sepia: 0,
  vignette: 0.13,
  aberration: 0.14,
  glow: 0.03,
  blur: 0,
  sharpen: 0.03,
  distortion: 0,
  edgeBlur: 0,
  radialBlur: 0,
  glitch: 0,
  scanBar: 0,
  lcd: 0,
  shadowTint: '#000000',
  shadowTintAmount: 0,
};

export interface FilterPreset {
  id: string;
  label: string;
  settings: Partial<FilterSettings>;
}

export const FILTER_PRESETS: readonly FilterPreset[] = [
  { id: 'none', label: '原画', settings: {} },
  { id: 'film', label: '胶片', settings: { grain: 0.32, grainSize: 1.5, fade: 0.14, vignette: 0.38, contrast: 1.06, saturation: 0.9, temperature: 0.18, flicker: 0.12 } },
  { id: 'nostalgia', label: '怀旧 1986', settings: { sepia: 0.6, grain: 0.36, grainSize: 2, fade: 0.22, vignette: 0.55, contrast: 0.96, flicker: 0.25, temperature: 0.12 } },
  { id: 'pixel', label: '像素复古', settings: { pixelSize: 4, posterize: 10, dither: 0.6, saturation: 1.15, contrast: 1.05, scanlines: 0.18 } },
  { id: 'crt', label: '老电视', settings: { scanlines: 0.55, aberration: 0.55, distortion: 0.35, vignette: 0.5, grain: 0.22, flicker: 0.18, saturation: 1.1, glow: 0.25 } },
  { id: 'silent', label: '黑白默片', settings: { saturation: 0, contrast: 1.22, grain: 0.45, grainSize: 2, vignette: 0.65, flicker: 0.4, fade: 0.1 } },
  { id: 'dream', label: '梦境柔光', settings: { glow: 0.65, blur: 0.18, saturation: 1.12, fade: 0.16, temperature: 0.1, vignette: 0.28, exposure: 0.1 } },
  { id: 'comic', label: '色块漫画', settings: { posterize: 5, dither: 0, sharpen: 0.6, saturation: 1.35, contrast: 1.12 } },
];

const STORAGE_KEY = 'life-planet.screen-filter.v2';
/** Effects measured 0..1 that layer like light through two filters (1 - (1 - a)(1 - b)). */
const UNIT_KEYS = ['grain', 'scanlines', 'flicker', 'fade', 'sepia', 'vignette', 'aberration', 'glow', 'blur', 'sharpen', 'distortion', 'edgeBlur', 'radialBlur', 'glitch', 'scanBar', 'lcd'] as const;

const NUMERIC_KEYS = Object.keys(NEUTRAL_FILTER).filter((k) => typeof NEUTRAL_FILTER[k as keyof FilterSettings] === 'number') as Array<keyof FilterSettings>;

/** Valid settings from anything (stored or pasted JSON): unknown keys dropped, numbers clamped. */
export function sanitizeFilter(value: unknown): FilterSettings {
  const out: FilterSettings = { ...NEUTRAL_FILTER };
  if (!value || typeof value !== 'object') return out;
  const v = value as Record<string, unknown>;
  for (const key of NUMERIC_KEYS) {
    const n = Number(v[key]);
    if (Number.isFinite(n)) (out as unknown as Record<string, number>)[key] = n;
  }
  if (typeof v.enabled === 'boolean') out.enabled = v.enabled;
  if (typeof v.grainAnimated === 'boolean') out.grainAnimated = v.grainAnimated;
  if (typeof v.shadowTint === 'string' && /^#[0-9a-f]{6}$/i.test(v.shadowTint)) out.shadowTint = v.shadowTint;
  const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
  out.pixelSize = clamp(Math.round(out.pixelSize), 1, 16);
  out.posterize = out.posterize < 2 ? 0 : clamp(Math.round(out.posterize), 2, 32);
  out.grainSize = clamp(out.grainSize, 1, 6);
  out.exposure = clamp(out.exposure, -1.5, 1.5);
  out.contrast = clamp(out.contrast, 0.5, 1.6);
  out.saturation = clamp(out.saturation, 0, 2);
  out.temperature = clamp(out.temperature, -1, 1);
  out.tint = clamp(out.tint, -1, 1);
  for (const key of [...UNIT_KEYS, 'dither', 'shadowTintAmount'] as const) out[key] = clamp(out[key], 0, 1);
  return out;
}

/** True when every effect is at its neutral value (the pass can be skipped). */
export function isNeutralFilter(f: FilterSettings): boolean {
  return f.pixelSize <= 1 && f.posterize < 2 && f.grain <= 0.001 && f.scanlines <= 0.001 && f.flicker <= 0.001
    && Math.abs(f.exposure) <= 0.001 && Math.abs(f.contrast - 1) <= 0.001 && Math.abs(f.saturation - 1) <= 0.001
    && Math.abs(f.temperature) <= 0.001 && Math.abs(f.tint) <= 0.001 && f.fade <= 0.001 && f.sepia <= 0.001
    && f.vignette <= 0.001 && f.aberration <= 0.001 && f.glow <= 0.001 && f.blur <= 0.001 && f.sharpen <= 0.001 && f.distortion <= 0.001
    && f.edgeBlur <= 0.001 && f.radialBlur <= 0.001 && f.glitch <= 0.001 && f.scanBar <= 0.001 && f.lcd <= 0.001 && f.shadowTintAmount <= 0.001;
}

const screenMix = (a: number, b: number): number => 1 - (1 - a) * (1 - b);

/** The player's own filter layered over the scene's look. */
export function combineFilters(user: FilterSettings, scene: FilterSettings): FilterSettings {
  const out: FilterSettings = { ...user, enabled: true };
  out.pixelSize = Math.max(user.pixelSize, scene.pixelSize);
  out.posterize = user.posterize >= 2 && scene.posterize >= 2 ? Math.min(user.posterize, scene.posterize) : Math.max(user.posterize, scene.posterize);
  if (user.posterize < 2) out.dither = scene.dither;
  out.grainSize = Math.max(user.grainSize, scene.grainSize);
  for (const key of UNIT_KEYS) out[key] = screenMix(user[key], scene[key]);
  out.exposure = user.exposure + scene.exposure;
  out.contrast = user.contrast * scene.contrast;
  out.saturation = user.saturation * scene.saturation;
  out.temperature = Math.max(-1, Math.min(1, user.temperature + scene.temperature));
  out.tint = Math.max(-1, Math.min(1, user.tint + scene.tint));
  if (scene.shadowTintAmount > user.shadowTintAmount) {
    out.shadowTint = scene.shadowTint;
    out.shadowTintAmount = scene.shadowTintAmount;
  }
  return out;
}

/**
 * The scene's look for one frame: every contribution (the era of the road the player stands on, a memory
 * effect at its strength) is blended in from neutral by its weight. `take` hands the result over and starts
 * the next frame from neutral.
 */
export class LookMixer {
  private value: FilterSettings = { ...NEUTRAL_FILTER };
  /** Player setting “特效强度”: scales the looks of memory effects (not the eras' own grading). */
  strength = 1;

  add(look: ScreenLookConfig | undefined, weight: number, scaled = true): void {
    const w = Math.max(0, Math.min(1, weight * (scaled ? this.strength : 1)));
    if (!look || w <= 0.001) return;
    const v = this.value;
    for (const key of UNIT_KEYS) {
      const target = look[key];
      if (typeof target === 'number') v[key] = screenMix(v[key], Math.max(0, Math.min(1, target)) * w);
    }
    if (typeof look.pixelSize === 'number') v.pixelSize = Math.max(v.pixelSize, 1 + (look.pixelSize - 1) * w);
    if (typeof look.posterize === 'number' && look.posterize >= 2) {
      const levels = 48 + (look.posterize - 48) * w;
      v.posterize = v.posterize >= 2 ? Math.min(v.posterize, levels) : levels;
    }
    if (typeof look.grainSize === 'number') v.grainSize = Math.max(v.grainSize, look.grainSize);
    if (typeof look.exposure === 'number') v.exposure += look.exposure * w;
    if (typeof look.contrast === 'number') v.contrast *= 1 + (look.contrast - 1) * w;
    if (typeof look.saturation === 'number') v.saturation *= 1 + (look.saturation - 1) * w;
    if (typeof look.temperature === 'number') v.temperature += look.temperature * w;
    if (typeof look.tint === 'number') v.tint += look.tint * w;
    const amount = (look.shadowTintAmount ?? 0) * w;
    if (look.shadowTint && amount > v.shadowTintAmount) {
      v.shadowTint = look.shadowTint;
      v.shadowTintAmount = amount;
    }
  }

  take(): FilterSettings {
    const out = this.value;
    this.value = { ...NEUTRAL_FILTER };
    return out;
  }
}

/** The scene's look of the current frame (eras and memory effects add to it; the game hands it to the filter). */
export const sceneLook = new LookMixer();

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
uniform sampler2D tFrame;
uniform vec2 uResolution;
uniform float uTime;
uniform float uPixel;
uniform float uPosterize;
uniform float uDither;
uniform float uGrain;
uniform float uGrainSize;
uniform float uGrainSeed;
uniform float uScanlines;
uniform float uFlicker;
uniform float uExposure;
uniform float uContrast;
uniform float uSaturation;
uniform float uTemperature;
uniform float uTint;
uniform float uFade;
uniform float uSepia;
uniform float uVignette;
uniform float uAberration;
uniform float uGlow;
uniform float uBlur;
uniform float uSharpen;
uniform float uDistortion;
uniform float uEdgeBlur;
uniform float uRadialBlur;
uniform float uGlitch;
uniform float uScanBar;
uniform float uLcd;
uniform vec3 uShadowTint;
uniform float uShadowAmt;
uniform float uDpr;
uniform float uStereo;
uniform sampler2D tDepth;
uniform float uNear;
uniform float uFar;
uniform float uPixelAngle;
uniform vec2 uTan;
uniform vec2 uProjectionOffset;
uniform vec3 uUpView;
uniform float uOutline;
uniform vec3 uOutlineColor;
uniform float uEmoOn;
uniform float uEmoExposure;
uniform float uEmoContrast;
uniform float uEmoSat;
uniform float uEmoTemp;
uniform float uEmoTint;
uniform vec3 uEmoShadow;
uniform float uEmoShadowAmt;
uniform vec3 uEmoHigh;
uniform float uEmoHighAmt;
uniform vec3 uEmoAccent;
uniform float uEmoAccentAmt;
uniform float uEmoVignette;
varying vec2 vUv;

float hash12( vec2 p ) {
  vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
  p3 += dot( p3, p3.yzx + 33.33 );
  return fract( ( p3.x + p3.y ) * p3.z );
}
float bayer2( vec2 a ) {
  a = floor( a );
  return fract( a.x / 2.0 + a.y * a.y * 0.75 );
}
float bayer4( vec2 a ) {
  return bayer2( 0.5 * a ) * 0.25 + bayer2( a );
}
vec3 frame( vec2 uv ) {
  return texture2D( tFrame, clamp( uv, vec2( 0.0 ), vec2( 1.0 ) ) ).rgb;
}
float lumaOf( vec3 c ) {
  return dot( c, vec3( 0.299, 0.587, 0.114 ) );
}
vec3 rgb2hsv( vec3 c ) {
  vec4 K = vec4( 0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0 );
  vec4 p = mix( vec4( c.bg, K.wz ), vec4( c.gb, K.xy ), step( c.b, c.g ) );
  vec4 q = mix( vec4( p.xyw, c.r ), vec4( c.r, p.yzx ), step( p.x, c.r ) );
  float d = q.x - min( q.w, q.y );
  return vec3( abs( q.z + ( q.w - q.y ) / ( 6.0 * d + 1.0e-10 ) ), d / ( q.x + 1.0e-10 ), q.x );
}
// 1 / view depth from the stored depth.
float invZ( float d ) {
  return ( 1.0 - d ) / uNear + d / uFar;
}
// Where in the view a pixel's surface is, from its 1 / depth.
vec3 viewPos( vec2 uv, float w ) {
  float z = 1.0 / w;
  return vec3( ( uv * 2.0 - 1.0 + uProjectionOffset ) * uTan * z, -z );
}
// The ink outline at uv (taps stepPx apart). Silhouettes fall on the nearer side of a jump in depth (a blade of grass
// or a figure in front of a wall leaves the wall clean); creases where a continuous surface folds, but not on the
// ground and floors (the round planet is laid in flat strips: every seam would draw a line across the road). Fades out
// far away.
float outlineAt( vec2 uv, float stepPx ) {
  float d0 = texture2D( tDepth, uv ).x;
  if ( d0 >= 0.99999 ) return 0.0;
  vec2 t = stepPx / uResolution;
  float w0 = invZ( d0 );
  float wl = invZ( texture2D( tDepth, uv - vec2( t.x, 0.0 ) ).x );
  float wr = invZ( texture2D( tDepth, uv + vec2( t.x, 0.0 ) ).x );
  float wd = invZ( texture2D( tDepth, uv - vec2( 0.0, t.y ) ).x );
  float wu = invZ( texture2D( tDepth, uv + vec2( 0.0, t.y ) ).x );
  float wFar = min( min( wl, wr ), min( wd, wu ) );
  float sil = smoothstep( 0.2, 0.5, w0 / max( wFar, 1.0e-6 ) - 1.0 );
  float spread = max( max( abs( wl - w0 ), abs( wr - w0 ) ), max( abs( wd - w0 ), abs( wu - w0 ) ) ) / w0;
  float lap = abs( wl + wr + wd + wu - 4.0 * w0 );
  float scale = 1.0 / ( w0 * stepPx * uPixelAngle );
  float t0 = 0.9 + 1.5e-5 * scale;
  float crease = smoothstep( t0, t0 + 0.9, lap * scale ) * ( 1.0 - smoothstep( 0.03, 0.07, spread ) );
  if ( crease > 0.001 ) {
    vec3 n = normalize( cross( viewPos( uv + vec2( t.x, 0.0 ), wr ) - viewPos( uv - vec2( t.x, 0.0 ), wl ), viewPos( uv + vec2( 0.0, t.y ), wu ) - viewPos( uv - vec2( 0.0, t.y ), wd ) ) );
    crease *= 1.0 - smoothstep( 0.86, 0.95, abs( dot( n, uUpView ) ) );
  }
  float z0 = 1.0 / w0;
  return max( sil, crease * 0.75 ) * ( 1.0 - smoothstep( 16.0, 46.0, z0 ) );
}
// The chapter's grade (see EmotionalVisualSystem).
vec3 emoGrade( vec3 c ) {
  vec3 c0 = c;
  float l00 = lumaOf( c0 );
  c *= exp2( uEmoExposure );
  c *= vec3( 1.0 + uEmoTemp * 0.1 + uEmoTint * 0.03, 1.0 - uEmoTint * 0.06, 1.0 - uEmoTemp * 0.13 + uEmoTint * 0.03 );
  // Contrast as an S-curve of the luminance (steeper mid tones; the darks ease toward black instead of being cut off,
  // so the posterized retro picture keeps detail in its shadows).
  float l0 = clamp( lumaOf( c ), 0.0, 1.0 );
  float la = pow( l0, uEmoContrast );
  float l1 = la / max( la + pow( 1.0 - l0, uEmoContrast ), 1.0e-5 );
  c *= l1 / max( l0, 1.0e-4 );
  float l = lumaOf( c );
  // Split toning: a colour pushed into the shadows, another into the lights (each at its own luminance).
  vec3 shTone = uEmoShadow / max( 0.04, lumaOf( uEmoShadow ) );
  vec3 hiTone = uEmoHigh / max( 0.04, lumaOf( uEmoHigh ) );
  c = mix( c, c * shTone, ( 1.0 - smoothstep( 0.04, 0.5, l ) ) * uEmoShadowAmt );
  c = mix( c, c * hiTone, smoothstep( 0.45, 0.95, l ) * uEmoHighAmt );
  // Saturation, except the colours near the accent's hue: those stay alive (and a little brighter).
  l = lumaOf( c );
  vec3 hsv = rgb2hsv( clamp( c, 0.0, 1.0 ) );
  float ah = rgb2hsv( uEmoAccent ).x;
  float dh = abs( hsv.x - ah );
  dh = min( dh, 1.0 - dh );
  float near = ( 1.0 - smoothstep( 0.035, 0.11, dh ) ) * smoothstep( 0.1, 0.3, hsv.y ) * uEmoAccentAmt;
  float sat = mix( uEmoSat, max( uEmoSat, 1.0 ) * 1.3, near );
  c = mix( vec3( l ), c, sat ) * ( 1.0 + 0.12 * near );
  // Near-white stays white (a tinted white breaks into coloured bands in the posterized picture, and blows out).
  float white = smoothstep( 0.82, 0.97, l00 );
  c = mix( c, c0, white * 0.75 );
  // A vignette of the mood's own (aspect corrected).
  vec2 vc = vUv - 0.5;
  vc.x *= uResolution.x / uResolution.y;
  c *= 1.0 - uEmoVignette * smoothstep( 0.3, 1.05, length( vc ) );
  return c;
}

void main() {
  vec2 uv = vUv;
  // Glitch: now and then a few rows tear sideways for a frame or two, their colours split apart.
  float tear = 0.0;
  if ( uGlitch > 0.0 ) {
    float gFrame = floor( uTime * 14.0 );
    float gBurst = step( 1.0 - uGlitch * 0.5, hash12( vec2( gFrame, 1.37 ) ) );
    float gRow = floor( uv.y * mix( 10.0, 46.0, hash12( vec2( gFrame, 7.13 ) ) ) );
    tear = step( 0.7, hash12( vec2( gRow, gFrame ) ) ) * gBurst;
    uv.x += ( hash12( vec2( gRow, gFrame + 3.1 ) ) - 0.5 ) * 0.1 * uGlitch * tear;
  }
  // Barrel lens: the middle bulges toward the viewer, the corners stay put.
  vec2 c = uv - 0.5;
  float k = uDistortion * 0.45;
  uv = 0.5 + c * ( 1.0 + k * dot( c, c ) ) / ( 1.0 + k * 0.5 );
  // Pixel blocks: every block shows the colour at its centre.
  float px = max( uPixel, 1.0 );
  vec2 blocks = uResolution / px;
  if ( px > 1.5 ) uv = ( floor( uv * blocks ) + 0.5 ) / blocks;
  vec2 texel = 1.0 / uResolution;
  // Chromatic aberration: red and blue drift apart toward the edges.
  vec2 fringe = ( uv - 0.5 ) * uAberration * 0.018 + vec2( 0.014 * uGlitch * tear, 0.0 );
  vec4 center = texture2D( tFrame, clamp( uv, vec2( 0.0 ), vec2( 1.0 ) ) );
  vec3 col = center.rgb;
  if ( uAberration > 0.0 || tear > 0.0 ) col.rb = vec2( frame( uv + fringe ).r, frame( uv - fringe ).b );
  // Speed: a zoom blur streaking out from the middle, the centre stays sharp.
  if ( uRadialBlur > 0.001 ) {
    vec2 dir = uv - 0.5;
    float reach = 0.1 * uRadialBlur * smoothstep( 0.05, 0.45, length( dir ) );
    vec3 streak = col;
    if ( uStereo > 0.5 ) {
      for ( int i = 1; i < 4; i++ ) streak += frame( uv - dir * reach * ( float( i ) / 3.0 ) );
      col = streak * 0.25;
    } else {
      for ( int i = 1; i < 9; i++ ) streak += frame( uv - dir * reach * ( float( i ) / 8.0 ) );
      col = streak / 9.0;
    }
  }
  // Soft focus toward the edges of the frame (aspect corrected), a dreamy lens.
  vec2 ec = vUv - 0.5;
  ec.x *= uResolution.x / uResolution.y;
  float blurAmt = max( uBlur, uEdgeBlur * smoothstep( 0.2, 0.85, length( ec ) ) );
  if ( blurAmt > 0.001 || uGlow > 0.001 || uSharpen > 0.001 ) {
    vec3 near = vec3( 0.0 );
    vec3 wide = vec3( 0.0 );
    // Blur radii follow the frame height, so a look reads the same in a small window and full screen.
    float scale = max( 1.0, uResolution.y / 720.0 );
    float r1 = mix( 1.5, 8.0, blurAmt ) * px * scale;
    float r2 = 13.0 * max( px * 0.6, 1.0 ) * scale;
    if ( uStereo > 0.5 || ( uBlur <= 0.001 && uEdgeBlur <= 0.001 && uGlow <= 0.08 && uSharpen <= 0.08 ) ) {
      vec2 innerOffset = texel * r1 * 0.56;
      vec2 outerOffset = texel * r2 * 0.80;
      if ( uSharpen > 0.001 || blurAmt > 0.001 ) {
        near = 0.25 * ( frame( uv + innerOffset ) + frame( uv - innerOffset )
                      + frame( uv + vec2( innerOffset.x, -innerOffset.y ) ) + frame( uv + vec2( -innerOffset.x, innerOffset.y ) ) );
      } else { near = col; }
      if ( uGlow > 0.001 ) {
        wide = 0.25 * ( frame( uv + vec2( outerOffset.x, 0.0 ) ) + frame( uv - vec2( outerOffset.x, 0.0 ) )
                      + frame( uv + vec2( 0.0, outerOffset.y ) ) + frame( uv - vec2( 0.0, outerOffset.y ) ) );
      }
    } else {
      for ( int i = 0; i < 8; i++ ) {
        float a = float( i ) * 0.7853982;
        vec2 d = vec2( cos( a ), sin( a ) );
        // Two rings (the inner one turned half a step) keep a wide blur smooth.
        vec2 d2 = vec2( cos( a + 0.3927 ), sin( a + 0.3927 ) );
        near += frame( uv + d * r1 * texel ) + frame( uv + d2 * r1 * 0.5 * texel );
        wide += frame( uv + d.yx * vec2( 1.0, -1.0 ) * r2 * texel ) + frame( uv + d * r2 * 0.55 * texel );
      }
      near /= 16.0;
      wide /= 16.0;
    }
    vec3 sharp = col + ( col - near ) * uSharpen * 1.8;
    col = mix( sharp, near, blurAmt );
    col += max( wide - 0.55, 0.0 ) * 1.8 * uGlow + wide * 0.1 * uGlow;
  }
  // The chapter's look: an ink outline and its grade, except where the frame marks text (alpha low), the data show
  // (0.75) or grass (0.92, no outline).
  if ( uOutline > 0.001 || uEmoOn > 0.001 ) {
    float fa = center.a;
    float own = 1.0 - smoothstep( 0.8, 0.88, fa );
    if ( uOutline > 0.001 ) {
      float lineable = smoothstep( 0.95, 0.985, fa );
      float edge = outlineAt( uv, max( px, uDpr ) ) * lineable;
      col = mix( col, uOutlineColor, edge * uOutline );
    }
    if ( uEmoOn > 0.001 ) col = mix( col, emoGrade( col ), uEmoOn * ( 1.0 - own ) );
  }
  // Exposure and white balance.
  col *= exp2( uExposure );
  col *= vec3( 1.0 + uTemperature * 0.12 + uTint * 0.04, 1.0 - uTint * 0.07, 1.0 - uTemperature * 0.15 + uTint * 0.04 );
  // Contrast around mid grey, then saturation.
  col = ( col - 0.5 ) * uContrast + 0.5;
  float luma = dot( col, vec3( 0.299, 0.587, 0.114 ) );
  col = mix( vec3( luma ), col, uSaturation );
  vec3 sepia = vec3( dot( col, vec3( 0.393, 0.769, 0.189 ) ), dot( col, vec3( 0.349, 0.686, 0.168 ) ), dot( col, vec3( 0.272, 0.534, 0.131 ) ) );
  col = mix( col, sepia, uSepia );
  // Split toning: the shadows take on a colour (slate blue, teal…), the highlights stay clean.
  float shadowW = 1.0 - smoothstep( 0.02, 0.6, dot( col, vec3( 0.299, 0.587, 0.114 ) ) );
  col = mix( col, col * 0.55 + uShadowTint * 0.5, shadowW * uShadowAmt );
  // Faded print: lifted blacks and softer whites.
  col = mix( col, col * 0.84 + 0.1, uFade );
  // Old film flicker.
  col *= 1.0 + ( hash12( vec2( floor( uTime * 16.0 ), 3.7 ) ) - 0.5 ) * 0.16 * uFlicker;
  // Vignette (aspect corrected).
  vec2 vc = vUv - 0.5;
  vc.x *= uResolution.x / uResolution.y;
  col *= 1.0 - uVignette * smoothstep( 0.32, 1.05, length( vc ) );
  // Scanlines every second pixel row (or every block row when pixelated).
  float rowPx = max( 2.0, px );
  float scan = 0.5 + 0.5 * cos( 6.2831853 * gl_FragCoord.y / rowPx );
  col *= 1.0 - uScanlines * 0.42 * scan;
  // A brighter refresh band rolls down the screen.
  float barY = 1.0 - fract( uTime * 0.11 );
  col *= 1.0 + uScanBar * 0.22 * exp( -pow( ( vUv.y - barY ) * 14.0, 2.0 ) );
  // Torn rows flash a little brighter.
  col *= 1.0 + tear * uGlitch * 0.25;
  // A monitor's pixel grid: dark gaps between cells and red / green / blue stripes.
  if ( uLcd > 0.001 ) {
    float cellPx = 3.0 * uDpr;
    vec2 cell = mod( gl_FragCoord.xy, cellPx );
    float gap = max( step( cellPx - uDpr, cell.x ), step( cellPx - uDpr, cell.y ) );
    float sub = floor( cell.x / max( uDpr, 1.0 ) );
    vec3 mask = sub < 0.5 ? vec3( 1.25, 0.85, 0.85 ) : sub < 1.5 ? vec3( 0.85, 1.25, 0.85 ) : vec3( 0.85, 0.85, 1.25 );
    col *= mix( vec3( 1.0 ), mask * ( 1.0 - 0.35 * gap ), uLcd );
  }
  // Film grain, strongest in the mid tones.
  vec2 gcell = px > 1.5 ? floor( uv * blocks ) : floor( gl_FragCoord.xy / max( uGrainSize, 1.0 ) );
  float noise = hash12( gcell + uGrainSeed ) - 0.5;
  col += noise * uGrain * 0.34 * ( 0.35 + 0.65 * ( 1.0 - abs( luma - 0.5 ) * 2.0 ) );
  // Posterize with ordered dithering.
  if ( uPosterize > 1.5 ) {
    float d = ( bayer4( gl_FragCoord.xy / px ) - 0.5 ) * uDither;
    col = floor( clamp( col, 0.0, 1.0 ) * ( uPosterize - 1.0 ) + 0.5 + d ) / ( uPosterize - 1.0 );
  }
  gl_FragColor = vec4( clamp( col, 0.0, 1.0 ), 1.0 );
}
`;

const _size = new THREE.Vector2();

export class ScreenFilter {
  settings: FilterSettings;
  /** Hold-to-compare: show the frame without the player's filter (the scene's own look stays). */
  bypass = false;
  /**
   * The frame as it is, without any look (V15.3): paused under the journal, none of the memory's look, its line art,
   * the chapter's grade or the player's filter reaches the pause screen.
   */
  plain = false;
  /** The scene's look for this frame (see LookMixer), under the player's settings. */
  scene: FilterSettings = { ...NEUTRAL_FILTER };
  /** The memory redrawn as line art this frame (see InkPass), drawn before the filter; null when not. */
  ink: InkLook | null = null;
  /** The chapter's emotional grade and outline this frame (see EmotionalVisualSystem); null: none. */
  emotion: EmotionGrade | null = null;
  private readonly protectMaterial: THREE.MeshBasicMaterial;
  private readonly inkPass = new InkPass();
  private handDrawn = false;
  private readonly material: THREE.ShaderMaterial;
  private readonly quadScene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly target: THREE.WebGLRenderTarget;
  private capturing = false;
  private time = 0;

  constructor() {
    this.settings = ScreenFilter.load();
    // (the depth is kept for the outline: see outlineAt)
    const depth = new THREE.DepthTexture(1, 1);
    depth.type = THREE.UnsignedIntType;
    this.target = new THREE.WebGLRenderTarget(1, 1, { samples: 4, type: THREE.UnsignedByteType, depthBuffer: true, depthTexture: depth, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    // Render like the screen: renderer tone mapping and sRGB output (three applies both only to the
    // screen and XR targets), stored in a plain 8-bit buffer so the values are exactly the displayed ones.
    this.target.texture.colorSpace = THREE.SRGBColorSpace;
    this.target.texture.internalFormat = 'RGBA8';
    (this.target as unknown as { isXRRenderTarget: boolean }).isXRRenderTarget = true;
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        tFrame: { value: null },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uTime: { value: 0 },
        uPixel: { value: 1 },
        uPosterize: { value: 0 },
        uDither: { value: 0.5 },
        uGrain: { value: 0 },
        uGrainSize: { value: 1 },
        uGrainSeed: { value: 0 },
        uScanlines: { value: 0 },
        uFlicker: { value: 0 },
        uExposure: { value: 0 },
        uContrast: { value: 1 },
        uSaturation: { value: 1 },
        uTemperature: { value: 0 },
        uTint: { value: 0 },
        uFade: { value: 0 },
        uSepia: { value: 0 },
        uVignette: { value: 0 },
        uAberration: { value: 0 },
        uGlow: { value: 0 },
        uBlur: { value: 0 },
        uSharpen: { value: 0 },
        uDistortion: { value: 0 },
        uEdgeBlur: { value: 0 },
        uRadialBlur: { value: 0 },
        uGlitch: { value: 0 },
        uScanBar: { value: 0 },
        uLcd: { value: 0 },
        uShadowTint: { value: new THREE.Color() },
        uShadowAmt: { value: 0 },
        uDpr: { value: 1 },
        uStereo: { value: 0 },
        tDepth: { value: null },
        uNear: { value: 0.05 },
        uFar: { value: 3000 },
        uPixelAngle: { value: 0.001 },
        uTan: { value: new THREE.Vector2(1, 1) },
        uProjectionOffset: { value: new THREE.Vector2() },
        uUpView: { value: new THREE.Vector3(0, 1, 0) },
        uOutline: { value: 0 },
        uOutlineColor: { value: new THREE.Color() },
        uEmoOn: { value: 0 },
        uEmoExposure: { value: 0 },
        uEmoContrast: { value: 1 },
        uEmoSat: { value: 1 },
        uEmoTemp: { value: 0 },
        uEmoTint: { value: 0 },
        uEmoShadow: { value: new THREE.Color() },
        uEmoShadowAmt: { value: 0 },
        uEmoHigh: { value: new THREE.Color(1, 1, 1) },
        uEmoHighAmt: { value: 0 },
        uEmoAccent: { value: new THREE.Color(1, 1, 1) },
        uEmoAccentAmt: { value: 0 },
        uEmoVignette: { value: 0 },
      },
    });
    // Drawn over the data show's solid parts after the frame: leaves the colour as it is and writes 0.75 into the
    // alpha (see protect). Pulled a hair toward the eye so it lands on the same surfaces drawn by another program.
    this.protectMaterial = new THREE.MeshBasicMaterial({
      color: 0x000000, transparent: true, opacity: 0.75, depthWrite: false, depthTest: true, fog: false, toneMapped: false,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.ZeroFactor, blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.ZeroFactor,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    quad.frustumCulled = false;
    this.quadScene.add(quad);
  }

  /**
   * The filter this device starts with: its own, once the console has set one here; else the one the game ships
   * (V29: src/data/lookPackage.json, the creator's package, see core/LookPackage); else the built-in default.
   */
  static load(): FilterSettings {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) return sanitizeFilter(JSON.parse(raw));
    } catch {
      /* storage unavailable: the shipped filter */
    }
    return ScreenFilter.shipped();
  }

  /** The filter as the game ships it: the package's, else the built-in default. */
  static shipped(): FilterSettings {
    const filter = (lookPackageJson as { filter?: unknown }).filter;
    return filter && typeof filter === 'object' ? sanitizeFilter(filter) : { ...DEFAULT_FILTER };
  }

  /** Replace the settings (sanitized) and remember them for the next visit. */
  set(next: FilterSettings): void {
    this.settings = sanitizeFilter(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      /* storage unavailable */
    }
  }

  /** What is drawn this frame: the scene's look with the player's filter over it. */
  get effective(): FilterSettings {
    if (this.plain) return NEUTRAL_FILTER;
    const f = this.settings.enabled && !this.bypass ? combineFilters(this.settings, this.scene) : this.scene;
    if (!this.emotion?.artPreview) return f;
    // Art preview (editor): the picture without the strong retro filter, to judge light, material and colour.
    return { ...f, pixelSize: 1, posterize: 0, scanlines: 0, grain: 0, flicker: 0, aberration: 0, lcd: 0, scanBar: 0, glitch: 0, distortion: 0 };
  }

  /** The chapter's grade or outline is drawn this frame. */
  private get emotionOn(): boolean {
    const e = this.emotion;
    return !this.plain && Boolean(e && (e.on > 0.001 || e.outline > 0.001));
  }

  get active(): boolean {
    return !isNeutralFilter(this.effective) || this.emotionOn;
  }

  /**
   * Call before drawing the frame: while a filter is on, the frame is drawn
   * offscreen. Returns true when `end` must follow.
   */
  begin(renderer: THREE.WebGLRenderer): boolean {
    this.capturing = this.active || this.ink !== null;
    this.handDrawn = false;
    if (!this.capturing) {
      // (A frame that failed half-way must not leave an offscreen buffer bound.)
      const bound = renderer.getRenderTarget();
      if (bound === this.target || bound === this.inkPass.target || bound === this.inkPass.hand) renderer.setRenderTarget(null);
      return false;
    }
    renderer.getDrawingBufferSize(_size);
    const w = Math.max(1, Math.floor(_size.x));
    const h = Math.max(1, Math.floor(_size.y));
    if (this.active && (this.target.width !== w || this.target.height !== h)) this.target.setSize(w, h);
    // (the depth is only read back for the outline)
    this.target.resolveDepthBuffer = (this.emotion?.outline ?? 0) > 0.001 && !this.ink;
    if (this.ink) {
      this.inkPass.setSize(renderer);
      renderer.setRenderTarget(this.inkPass.target);
    } else {
      renderer.setRenderTarget(this.target);
    }
    return true;
  }

  /**
   * Call before drawing the hand-held props over the frame. While the frame is inked they go on a layer of
   * their own (the line art reads the scene's depth, which drawing them would clear): returns true then;
   * otherwise the caller clears the depth and draws them over the frame as usual.
   */
  beginHand(renderer: THREE.WebGLRenderer): boolean {
    if (!this.capturing || !this.ink) return false;
    this.inkPass.bindHand(renderer);
    this.handDrawn = true;
    return true;
  }

  /**
   * Mark the solid parts of `group` (the data show: its figures, stage and bars) in the frame's alpha, so the
   * chapter's grade and outline leave them exactly as drawn: they are drawn again over themselves, writing nothing but
   * the alpha. Call right after the scene is drawn, while the frame is still bound.
   */
  protect(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, group: THREE.Object3D): void {
    if (!this.capturing || !this.emotionOn || !group.visible || group.parent !== scene) return;
    const shown: THREE.Object3D[] = [];
    for (const child of scene.children) {
      if (child !== group && child.visible) {
        child.visible = false;
        shown.push(child);
      }
    }
    const hidden: THREE.Object3D[] = [];
    group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !mesh.visible) return;
      const m = mesh.material as THREE.Material | THREE.Material[];
      // (light and glow drawn through: a beam over the stage, a pool on the ground; a bar dissolving is still the chart)
      if (Array.isArray(m) || m.blending === THREE.AdditiveBlending || (m.transparent && !m.depthWrite)) {
        mesh.visible = false;
        hidden.push(mesh);
      }
    });
    const override = scene.overrideMaterial;
    const autoClear = renderer.autoClear;
    const shadows = renderer.shadowMap.autoUpdate;
    scene.overrideMaterial = this.protectMaterial;
    renderer.autoClear = false;
    renderer.shadowMap.autoUpdate = false;
    try {
      renderer.render(scene, camera);
    } finally {
      scene.overrideMaterial = override;
      renderer.autoClear = autoClear;
      renderer.shadowMap.autoUpdate = shadows;
      for (const o of shown) o.visible = true;
      for (const o of hidden) o.visible = true;
    }
  }

  /** Redraw the captured frame on screen: inked, then through the filter. */
  end(renderer: THREE.WebGLRenderer, dt: number, camera: THREE.PerspectiveCamera): void {
    if (!this.capturing) return;
    this.capturing = false;
    this.time += dt;
    if (this.ink) {
      const filtered = this.active;
      renderer.setRenderTarget(filtered ? this.target : null);
      this.inkPass.render(renderer, this.ink, camera, this.handDrawn, dt);
      if (!filtered) return;
    }
    renderer.setRenderTarget(null);
    this.draw(renderer, camera, this.target, this.target.texture, renderer.getPixelRatio(), false);
  }

  /** Redraw one eye in its own buffers. The caller composites the readable text afterwards. */
  drawEye(
    renderer: THREE.WebGLRenderer,
    camera: THREE.PerspectiveCamera,
    source: THREE.WebGLRenderTarget,
    output: THREE.WebGLRenderTarget,
    inkBuffer: THREE.WebGLRenderTarget,
    dt: number,
    scale: number,
  ): void {
    this.time += dt;
    const ink = this.ink;
    output.setSize(source.width, source.height);
    if (ink) {
      const filtered = this.active;
      if (filtered) inkBuffer.setSize(source.width, source.height);
      renderer.setRenderTarget(filtered ? inkBuffer : output);
      this.inkPass.render(renderer, ink, camera, false, dt, source, scale);
      if (!filtered) return;
    }
    renderer.setRenderTarget(output);
    this.draw(renderer, camera, source, ink ? inkBuffer.texture : source.texture, scale, true);
  }

  private draw(
    renderer: THREE.WebGLRenderer,
    camera: THREE.PerspectiveCamera,
    source: THREE.WebGLRenderTarget,
    color: THREE.Texture,
    dpr: number,
    stereo: boolean,
  ): void {
    const { width: w, height: h } = source;
    const f = this.effective;
    const strength = stereo ? 0.55 : 1;
    const u = this.material.uniforms;
    u.tFrame!.value = color;
    (u.uResolution!.value as THREE.Vector2).set(w, h);
    u.uTime!.value = this.time;
    // Block sizes are given in CSS pixels; the frame may be drawn at a higher pixel ratio.
    u.uPixel!.value = f.pixelSize < 1.5 ? 1 : Math.max(1, Math.round(f.pixelSize) * dpr);
    u.uPosterize!.value = f.posterize >= 2 ? Math.round(f.posterize) : 0;
    u.uDither!.value = f.dither;
    u.uGrain!.value = f.grain;
    u.uGrainSize!.value = f.grainSize * dpr;
    u.uGrainSeed!.value = f.grainAnimated ? Math.floor(this.time * 24) * 17.31 % 1000 : 0;
    u.uScanlines!.value = f.scanlines;
    u.uFlicker!.value = f.flicker * strength;
    u.uExposure!.value = f.exposure;
    u.uContrast!.value = f.contrast;
    u.uSaturation!.value = f.saturation;
    u.uTemperature!.value = f.temperature;
    u.uTint!.value = f.tint;
    u.uFade!.value = f.fade;
    u.uSepia!.value = f.sepia;
    u.uVignette!.value = stereo ? Math.min(0.30, f.vignette) : f.vignette;
    u.uAberration!.value = f.aberration * strength;
    u.uGlow!.value = f.glow;
    u.uBlur!.value = f.blur;
    u.uSharpen!.value = f.sharpen;
    u.uDistortion!.value = f.distortion * strength;
    u.uEdgeBlur!.value = f.edgeBlur;
    u.uRadialBlur!.value = f.radialBlur * strength;
    u.uGlitch!.value = f.glitch * strength;
    u.uScanBar!.value = f.scanBar;
    u.uLcd!.value = f.lcd;
    // The frame holds display values: the tint is taken as written, not converted to linear light.
    (u.uShadowTint!.value as THREE.Color).setStyle(f.shadowTint, THREE.LinearSRGBColorSpace);
    u.uShadowAmt!.value = f.shadowTintAmount;
    u.uDpr!.value = dpr;
    u.uStereo!.value = Number(stereo);
    const e = this.emotion;
    u.uEmoOn!.value = e ? e.on : 0;
    // (an inked memory draws its own lines)
    u.uOutline!.value = e && !this.ink ? e.outline : 0;
    if (e) {
      u.uEmoExposure!.value = e.exposure;
      u.uEmoContrast!.value = e.contrast;
      u.uEmoSat!.value = e.saturation;
      u.uEmoTemp!.value = e.temperature;
      u.uEmoTint!.value = e.tint;
      (u.uEmoShadow!.value as THREE.Color).copy(e.shadowColor);
      u.uEmoShadowAmt!.value = e.shadowAmount;
      (u.uEmoHigh!.value as THREE.Color).copy(e.highlightColor);
      u.uEmoHighAmt!.value = e.highlightAmount;
      (u.uEmoAccent!.value as THREE.Color).copy(e.accent);
      u.uEmoAccentAmt!.value = e.accentAmount;
      u.uEmoVignette!.value = e.vignette;
      (u.uOutlineColor!.value as THREE.Color).copy(e.outlineColor);
    }
    u.tDepth!.value = source.depthTexture;
    u.uNear!.value = camera.near;
    u.uFar!.value = camera.far;
    const projection = camera.projectionMatrix.elements;
    const tanY = 1 / projection[5]!;
    u.uPixelAngle!.value = (2 * tanY) / h;
    (u.uTan!.value as THREE.Vector2).set(1 / projection[0]!, tanY);
    (u.uProjectionOffset!.value as THREE.Vector2).set(projection[8]!, projection[9]!);
    // (the ground's up where the eyes are: away from the planet's centre, in the view's own axes)
    camera.updateMatrixWorld();
    (u.uUpView!.value as THREE.Vector3).setFromMatrixPosition(camera.matrixWorld).normalize().transformDirection(camera.matrixWorldInverse);
    renderer.render(this.quadScene, this.camera);
  }

  dispose(): void {
    this.target.depthTexture?.dispose();
    this.target.dispose();
    this.inkPass.dispose();
    this.material.dispose();
    this.protectMaterial.dispose();
  }
}
