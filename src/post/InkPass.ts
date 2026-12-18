import * as THREE from 'three';
import type { InkMode, InkStyleConfig } from '../core/Config';

/*
 * The memory redrawn: a front races out from the player's eyes; ahead of it the world is as it was, at the front a
 * band of light, behind it the memory turns into something drawn. A second front brings the colour back.
 *
 * The default redrawing is in the manner of Moebius: clean ink lines along every silhouette and crease, flat washes
 * of colour in a few lightness bands, hatching in the shadows, paper where nothing is drawn. Other modes redraw the
 * same world as big pixels, a film negative, printed dots, a heat camera, two inks in ordered dots, glowing lines in
 * the dark, watercolour, stained glass, cut paper, characters or a long exposure streaking past (see INK_PALETTES).
 *
 * The lines come from the depth buffer: on a flat surface 1/z changes evenly across the screen, so its
 * second difference is zero there and large where the surface folds (a crease) or breaks off (a silhouette).
 * Scaled by z over the pixel's angle it measures the change of the surface's slope, the same at any distance.
 */

/** A redrawn look with every value set (colours are display colours). */
export interface InkStyle {
  mode: InkMode;
  paper: string;
  ink: string;
  scan: string;
  accent: string;
  fill: number;
  hatch: number;
  bands: number;
  line: number;
  saturation: number;
  warmth: number;
  light: [number, number];
  /** Cell size in CSS pixels (pixel blocks, printed dots, glass pieces, characters). */
  cell: number;
}

type Palette = Omit<InkStyle, 'accent' | 'cell' | 'mode'> & Partial<Pick<InkStyle, 'accent' | 'cell' | 'mode'>>;

const PALETTES: Readonly<Record<string, Palette>> = {
  // Warm paper, brown-black ink, soft pastel washes.
  moebius: { paper: '#f7f0dc', ink: '#2b231d', scan: '#fff3cf', fill: 0.85, hatch: 0.7, bands: 4, line: 1, saturation: 0.85, warmth: 0.12, light: [0.46, 0.97] },
  // An old photograph traced in sepia: few colours, much paper.
  sepia: { paper: '#f2e4c6', ink: '#3d2b1d', scan: '#ffe6b5', fill: 0.6, hatch: 0.85, bands: 3, line: 1, saturation: 0.35, warmth: 0.5, light: [0.5, 0.96] },
  // Engineering drawing: blue ink on pale paper, cool washes.
  blueprint: { paper: '#eef3f3', ink: '#1d3a5c', scan: '#c9f4ff', fill: 0.55, hatch: 0.6, bands: 3, line: 1, saturation: 0.55, warmth: 0.25, light: [0.52, 0.97] },
  // Evening: rosy paper, plum ink, fuller colour.
  dusk: { paper: '#f6e3d3', ink: '#2e1f2c', scan: '#ffd9b3', fill: 0.92, hatch: 0.7, bands: 4, line: 1, saturation: 0.95, warmth: 0.1, light: [0.36, 0.95] },
  // Night: deep blue paper, deep washes, the lit places in the top band.
  night: { paper: '#39436a', ink: '#0b0d1a', scan: '#bfe1ff', fill: 1, hatch: 0.45, bands: 4, line: 1, saturation: 0.72, warmth: 0.08, light: [0.1, 0.8] },
  // A paper cut on rice paper: the shadows solid red, the mid tones cut into crescents, the light cut away.
  papercut: { mode: 'papercut', paper: '#f4e7cf', ink: '#b5221e', accent: '#d8503f', scan: '#ffd9a6', fill: 1, hatch: 0, bands: 3, line: 1.4, saturation: 1, warmth: 0, light: [0.36, 0.64], cell: 6 },
  // The same cut years later: the red faded on yellowed paper.
  papercutFaded: { mode: 'papercut', paper: '#ece2cf', ink: '#a2594c', accent: '#c4907f', scan: '#fff0da', fill: 1, hatch: 0, bands: 3, line: 1.4, saturation: 1, warmth: 0, light: [0.4, 0.66], cell: 6 },
  // Big pixels of an early-nineties game console: five levels a channel, ordered dithering, a warm cast.
  pixel: { mode: 'pixel', paper: '#fff0d4', ink: '#2a1a12', scan: '#ffe28a', fill: 1, hatch: 0, bands: 5, line: 1, saturation: 1.25, warmth: 0.18, light: [0, 1], cell: 5 },
  // Two inks in ordered dots, like a cheap print (and the endless dorm in black and white).
  dither: { mode: 'dither', paper: '#eee8da', ink: '#1b1918', accent: '#8f8a82', scan: '#ffffff', fill: 1, hatch: 0, bands: 3, line: 1, saturation: 0, warmth: 0, light: [0.08, 0.92], cell: 2 },
  // The faded blue of an old train ticket, every edge outlined in its printing ink over lighter dots.
  ticket: { mode: 'dither', paper: '#e2eaf0', ink: '#1d2635', accent: '#90a5bb', scan: '#dcebf5', fill: 0.55, hatch: 0, bands: 3, line: 1.5, saturation: 0, warmth: 0, light: [0.1, 0.9], cell: 2 },
  // A colour print in four screens of dots, outlined like a comic.
  halftone: { mode: 'halftone', paper: '#f8f2e4', ink: '#1d1b22', scan: '#fff6d2', fill: 1, hatch: 0, bands: 4, line: 1, saturation: 1.1, warmth: 0, light: [0, 1], cell: 6 },
  // Newsprint: one screen of black dots.
  newsprint: { mode: 'halftone', paper: '#ece6d8', ink: '#25221e', scan: '#ffffff', fill: 0, hatch: 0, bands: 4, line: 1, saturation: 0, warmth: 0, light: [0, 1], cell: 5 },
  // A film negative: the colours turned over, amber highlights, teal shadows, the edges light.
  negative: { mode: 'negative', paper: '#ffd39a', ink: '#f4fbff', accent: '#0d3f4c', scan: '#ffffff', fill: 1, hatch: 0, bands: 4, line: 1, saturation: 0.8, warmth: 0.55, light: [0, 1], cell: 1 },
  // A heat camera: the near, the bright and the edges glow hot.
  thermal: { mode: 'thermal', paper: '#05021a', ink: '#ffffff', scan: '#fff3a0', fill: 1, hatch: 0, bands: 8, line: 1, saturation: 1, warmth: 0, light: [0, 1], cell: 1 },
  // Night lines: the scene sinks into deep blue, every edge glows (warm close by, cool far away), lit things shine.
  neon: { mode: 'neon', paper: '#0a0f2e', ink: '#ffcf6a', accent: '#62d8ff', scan: '#ffe6a6', fill: 1, hatch: 0, bands: 4, line: 1, saturation: 1, warmth: 0, light: [0, 1], cell: 1 },
  // Watercolour on rough paper: soft washes, pigment pooling at their edges, the paper showing in the light.
  watercolor: { mode: 'watercolor', paper: '#f8f2e6', ink: '#3a3846', scan: '#fff3d8', fill: 0.92, hatch: 0, bands: 5, line: 1, saturation: 1.08, warmth: 0.08, light: [0, 1], cell: 1 },
  // Stained glass: pieces of the colour behind each, held in dark lead.
  mosaic: { mode: 'mosaic', paper: '#f4efe4', ink: '#231f1b', scan: '#fff0c6', fill: 1, hatch: 0, bands: 4, line: 1, saturation: 1.35, warmth: 0, light: [0, 1], cell: 17 },
  // Characters on a terminal: the denser the brighter.
  glyph: { mode: 'glyph', paper: '#03130e', ink: '#62ffb4', scan: '#c2ffe4', fill: 1, hatch: 0, bands: 10, line: 1, saturation: 0.3, warmth: 0, light: [0, 1], cell: 9 },
  // A long exposure: everything streaks out to the sides, the middle stays.
  smear: { mode: 'smear', paper: '#e4edff', ink: '#ffffff', scan: '#e9f4ff', fill: 1, hatch: 0, bands: 4, line: 1, saturation: 1.12, warmth: 0.12, light: [0, 1], cell: 2 },
};

export const INK_PALETTES: Readonly<Record<string, InkStyle>> = Object.fromEntries(
  Object.entries(PALETTES).map(([k, p]) => [k, { mode: 'ink', accent: p.paper, cell: 4, ...p } as InkStyle]),
);

const MODES: readonly InkMode[] = ['ink', 'pixel', 'negative', 'halftone', 'thermal', 'dither', 'neon', 'watercolor', 'mosaic', 'papercut', 'glyph', 'smear'];

/** The palette named by an effect, with its own values over it. */
export function resolveInkStyle(palette: string | undefined, over: InkStyleConfig | undefined): InkStyle {
  const base = INK_PALETTES[palette ?? 'moebius'] ?? INK_PALETTES.moebius!;
  const num = (v: unknown, lo: number, hi: number, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
  const light = over?.light;
  return {
    mode: over?.mode && MODES.includes(over.mode) ? over.mode : base.mode,
    paper: over?.paper ?? base.paper,
    ink: over?.ink ?? base.ink,
    scan: over?.scan ?? base.scan,
    accent: over?.accent ?? base.accent,
    fill: num(over?.fill, 0, 1, base.fill),
    hatch: num(over?.hatch, 0, 1, base.hatch),
    bands: Math.round(num(over?.bands, 2, 12, base.bands)),
    line: num(over?.line, 0.5, 3, base.line),
    saturation: num(over?.saturation, 0, 2, base.saturation),
    warmth: num(over?.warmth, 0, 1, base.warmth),
    light: Array.isArray(light) && light.length === 2 ? [num(light[0], 0, 1, base.light[0]), num(light[1], 0, 1, base.light[1])] : base.light,
    cell: num(over?.cell, 1, 40, base.cell),
  };
}

/** One frame's ink: inked between the `inner` and `outer` fronts (metres from the eyes), at `amount`. */
export interface InkLook {
  amount: number;
  inner: number;
  outer: number;
  style: InkStyle;
}

/** The ink of the current frame: the strongest contribution wins (only one memory is inked at a time). */
export class InkMixer {
  private best: InkLook | null = null;
  /** Player setting “特效强度”: the line-art sweep of a finished memory fades with it. */
  strength = 1;

  add(style: InkStyle, inner: number, outer: number, weight: number): void {
    const w = Math.max(0, Math.min(1, weight * this.strength));
    if (w <= 0.001 || outer <= inner) return;
    if (!this.best || w > this.best.amount) this.best = { amount: w, inner, outer, style };
  }

  take(): InkLook | null {
    const out = this.best;
    this.best = null;
    return out;
  }
}

export const inkLook = new InkMixer();

/** Distance the sky counts as: the planet is small, nothing drawn stands farther away. */
export const INK_SKY = 95;

/** Characters of the glyph mode, from empty to dense. */
const GLYPHS = ' .:-=+*#%@';

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4( position.xy, 0.0, 1.0 );
}
`;

const FRAGMENT = /* glsl */ `
uniform sampler2D tFrame;
uniform sampler2D tDepth;
uniform sampler2D tHand;
uniform sampler2D tGlyph;
uniform float uHand;
uniform vec2 uResolution;
uniform vec2 uTan;
uniform vec2 uProjectionOffset;
uniform float uNear;
uniform float uFar;
uniform float uPixelAngle;
uniform float uStep;
uniform float uInner;
uniform float uOuter;
uniform float uAmount;
uniform vec3 uPaper;
uniform vec3 uInk;
uniform vec3 uScan;
uniform vec3 uAccent;
uniform float uFill;
uniform float uHatch;
uniform float uBands;
uniform float uSat;
uniform float uWarmth;
uniform vec2 uLight;
uniform float uDpr;
uniform float uMode;
uniform float uCell;
uniform float uTime;
varying vec2 vUv;

#define SKY ${INK_SKY.toFixed(1)}
#define GLYPH_COUNT ${GLYPHS.length.toFixed(1)}

// 1 / view depth from the stored depth, without losing the precision near 1.
float invZ( float d ) {
  return ( 1.0 - d ) / uNear + d / uFar;
}

float luma( vec3 c ) {
  return dot( c, vec3( 0.299, 0.587, 0.114 ) );
}

vec3 rgb2hsv( vec3 c ) {
  vec4 K = vec4( 0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0 );
  vec4 p = mix( vec4( c.bg, K.wz ), vec4( c.gb, K.xy ), step( c.b, c.g ) );
  vec4 q = mix( vec4( p.xyw, c.r ), vec4( c.r, p.yzx ), step( p.x, c.r ) );
  float d = q.x - min( q.w, q.y );
  return vec3( abs( q.z + ( q.w - q.y ) / ( 6.0 * d + 1.0e-10 ) ), d / ( q.x + 1.0e-10 ), q.x );
}

vec3 hsv2rgb( vec3 c ) {
  vec3 p = abs( fract( c.xxx + vec3( 1.0, 2.0 / 3.0, 1.0 / 3.0 ) ) * 6.0 - 3.0 );
  return c.z * mix( vec3( 1.0 ), clamp( p - 1.0, 0.0, 1.0 ), c.y );
}

float hash( vec2 p ) {
  return fract( sin( dot( p, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
}

vec2 hash2( vec2 p ) {
  return fract( sin( vec2( dot( p, vec2( 127.1, 311.7 ) ), dot( p, vec2( 269.5, 183.3 ) ) ) ) * 43758.5453 );
}

float noise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( hash( i ), hash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( hash( i + vec2( 0.0, 1.0 ) ), hash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}

float bayer2( vec2 a ) {
  a = floor( a );
  return fract( a.x / 2.0 + a.y * a.y * 0.75 );
}
float bayer4( vec2 a ) {
  return bayer2( 0.5 * a ) * 0.25 + bayer2( a );
}
float bayer8( vec2 a ) {
  return bayer4( 0.5 * a ) * 0.25 + bayer2( a );
}

vec3 saturate3( vec3 c, float s ) {
  return clamp( mix( vec3( luma( c ) ), c, s ), 0.0, 1.0 );
}

// Distance from the eyes to what the pixel shows.
float eyeDistance( vec2 uv, float d ) {
  if ( d >= 0.999999 ) return SKY;
  return length( vec3( ( uv * 2.0 - 1.0 + uProjectionOffset ) * uTan, 1.0 ) ) / invZ( d );
}

// A flat wash: the colour's hue, its lightness in a few bands lifted toward the paper.
vec3 wash( vec3 c ) {
  float x = clamp( luma( c ), 0.0, 0.999 ) * uBands;
  float q = ( floor( x ) + smoothstep( 0.38, 0.62, fract( x ) ) ) / uBands;
  float target = mix( uLight.x, uLight.y, q );
  vec3 hsv = rgb2hsv( c );
  vec3 hue = hsv2rgb( vec3( hsv.x, clamp( hsv.y * uSat, 0.0, 1.0 ), 1.0 ) );
  vec3 col = clamp( hue * ( target / max( 0.05, luma( hue ) ) ), 0.0, 1.0 );
  vec3 paperTone = clamp( uPaper * ( target / max( 0.05, luma( uPaper ) ) ), 0.0, 1.0 );
  return mix( col, paperTone, uWarmth );
}

// Diagonal hatching, lines about a pixel wide every few pixels.
float hatchLines( vec2 fc, float spacing, float dir ) {
  float u = ( fc.x * dir + fc.y ) * 0.7071;
  float d = abs( fract( u / spacing ) - 0.5 ) * spacing;
  return 1.0 - smoothstep( 0.35, 0.95, d );
}

float shadeHatch( vec2 fc, float v ) {
  float one = hatchLines( fc, 6.0, 1.0 ) * ( 1.0 - smoothstep( 0.12, 0.24, v ) );
  float cross = hatchLines( fc, 6.0, -1.0 ) * ( 1.0 - smoothstep( 0.04, 0.09, v ) );
  return max( one, cross ) * uHatch;
}

// Inked between the two fronts (with a soft edge growing with distance, so far fronts stay smooth).
float inked( float D ) {
  float aa = 0.2 + D * 0.012;
  float m = smoothstep( uOuter + aa, uOuter - aa, D );
  if ( uInner > 0.0 ) m *= smoothstep( uInner - aa, uInner + aa, D );
  return m;
}

// Silhouettes and creases from the depth around uv, sampled stepPx texels apart.
float depthEdge( vec2 uv, float d0, float stepPx, float D ) {
  vec2 t = stepPx / uResolution;
  float wl = invZ( texture2D( tDepth, uv - vec2( t.x, 0.0 ) ).x );
  float wr = invZ( texture2D( tDepth, uv + vec2( t.x, 0.0 ) ).x );
  float wd = invZ( texture2D( tDepth, uv - vec2( 0.0, t.y ) ).x );
  float wu = invZ( texture2D( tDepth, uv + vec2( 0.0, t.y ) ).x );
  float w1 = invZ( texture2D( tDepth, uv + t ).x );
  float w2 = invZ( texture2D( tDepth, uv - t ).x );
  float w3 = invZ( texture2D( tDepth, uv + vec2( t.x, -t.y ) ).x );
  float w4 = invZ( texture2D( tDepth, uv + vec2( -t.x, t.y ) ).x );
  float w0 = invZ( d0 );
  float lap = max( abs( wl + wr + wd + wu - 4.0 * w0 ), abs( w1 + w2 + w3 + w4 - 4.0 * w0 ) * 0.5 );
  float scale = 1.0 / ( w0 * stepPx * uPixelAngle );
  // Above the depth buffer's own steps, which grow with distance.
  float t0 = 0.55 + 1.5e-5 * scale;
  float edge = smoothstep( t0, t0 + 0.7, lap * scale );
  // Lines thin out far away, where the drawing would turn to a smudge.
  return edge * ( 1.0 - 0.55 * smoothstep( 35.0, 90.0, D ) );
}

// A round dot of a printing screen turned by angle, sized by the ink v (0..1) it carries.
float screenDot( vec2 p, float cell, float angle, float v ) {
  float c = cos( angle );
  float s = sin( angle );
  vec2 q = mat2( c, -s, s, c ) * p / cell;
  vec2 f = fract( q ) - 0.5;
  float r = length( f );
  float rad = sqrt( clamp( v, 0.0, 1.0 ) ) * 0.72;
  return 1.0 - smoothstep( rad - 0.08, rad + 0.08, r );
}

// Black, indigo, purple, red, orange, yellow, white: the colours of a heat camera.
vec3 heatRamp( float t ) {
  t = clamp( t, 0.0, 1.0 );
  vec3 c = mix( vec3( 0.02, 0.01, 0.1 ), vec3( 0.16, 0.05, 0.42 ), smoothstep( 0.0, 0.2, t ) );
  c = mix( c, vec3( 0.55, 0.1, 0.56 ), smoothstep( 0.2, 0.4, t ) );
  c = mix( c, vec3( 0.91, 0.25, 0.16 ), smoothstep( 0.4, 0.6, t ) );
  c = mix( c, vec3( 1.0, 0.6, 0.1 ), smoothstep( 0.6, 0.76, t ) );
  c = mix( c, vec3( 1.0, 0.91, 0.3 ), smoothstep( 0.76, 0.9, t ) );
  return mix( c, vec3( 1.0 ), smoothstep( 0.9, 1.0, t ) );
}

// The colour of one look applied to a colour alone (the hand-held things, drawn on their own layer).
vec3 lookColour( vec3 c, vec2 fc ) {
  float l = luma( c );
  if ( uMode < 0.5 ) {
    vec3 hw = mix( uPaper, wash( c ), uFill );
    return mix( hw, uInk, shadeHatch( fc, l ) * 0.4 * uFill );
  }
  if ( uMode < 1.5 ) {
    float lv = max( 2.0, uBands );
    vec3 q = floor( saturate3( c, uSat ) * ( lv - 1.0 ) + 0.5 ) / ( lv - 1.0 );
    return mix( q, q * uPaper, uWarmth );
  }
  if ( uMode < 2.5 ) {
    vec3 n = 1.0 - c;
    vec3 tone = mix( uAccent, uPaper, smoothstep( 0.05, 0.95, luma( n ) ) );
    return mix( saturate3( n, uSat ), tone * ( 0.4 + 0.8 * luma( n ) ), uWarmth );
  }
  if ( uMode < 3.5 ) return mix( uPaper, uInk, screenDot( fc, uCell, 0.785, 1.0 - l ) );
  if ( uMode < 4.5 ) return heatRamp( l * 0.8 + 0.15 );
  if ( uMode < 5.5 ) return mix( mix( uAccent, uInk, uFill ), uPaper, step( bayer8( fc / max( 1.0, uCell ) ), l ) );
  if ( uMode < 6.5 ) return mix( uPaper, c, 0.5 + 0.5 * l );
  if ( uMode < 7.5 ) return mix( uPaper, saturate3( c, uSat ), 0.85 );
  if ( uMode < 8.5 ) return saturate3( c, uSat );
  if ( uMode < 9.5 ) return l < uLight.x ? uInk : l < uLight.y ? uAccent : uPaper;
  if ( uMode < 10.5 ) return mix( uPaper, uInk, l );
  return c;
}

void main() {
  vec2 texel = uStep / uResolution;
  vec2 fc = gl_FragCoord.xy / uDpr;
  vec2 uv = vUv;
  float d0 = texture2D( tDepth, uv ).x;
  float D = eyeDistance( uv, d0 );
  vec4 frame = texture2D( tFrame, uv );
  vec3 base = frame.rgb;
  // Text lowers the frame's alpha where it is drawn (see SpatialTextSystem): it is left as written.
  float text = smoothstep( 0.3, 0.8, 1.0 - frame.a );
  vec4 hand = uHand > 0.5 ? texture2D( tHand, uv ) : vec4( 0.0 );

  // Pixels: the region and the colour come from whole blocks, coarser right behind the front.
  vec2 suv = uv;
  float sD = D;
  float blockPx = max( 2.0, uCell ) * uDpr;
  if ( uMode > 0.5 && uMode < 1.5 ) {
    float big = blockPx * 3.0;
    vec2 buv = ( floor( gl_FragCoord.xy / big ) + 0.5 ) * big / uResolution;
    float bD = eyeDistance( buv, texture2D( tDepth, buv ).x );
    if ( uOuter - bD < 4.0 + uOuter * 0.06 ) blockPx = big;
    suv = ( floor( gl_FragCoord.xy / blockPx ) + 0.5 ) * blockPx / uResolution;
    sD = eyeDistance( suv, texture2D( tDepth, suv ).x );
  }

  float k = inked( sD ) * uAmount;
  // The hand-held things are at arm's length.
  float kh = inked( 0.45 ) * uAmount * step( 0.001, hand.a );

  // The fronts: a band of light where each passes (the sky lights up all at once as the front goes by).
  float fw = 0.5 + uOuter * 0.035;
  float glow = uOuter > 0.0 ? exp( -pow( ( sD - uOuter ) / fw, 2.0 ) ) : 0.0;
  float rim = uOuter > 0.0 ? exp( -pow( ( sD - uOuter ) / ( fw * 0.18 ), 2.0 ) ) : 0.0;
  float iw = 0.5 + uInner * 0.035;
  float back = uInner > 0.0 ? exp( -pow( ( sD - uInner ) / iw, 2.0 ) ) * 0.6 : 0.0;

  vec3 sceneCol = base;
  if ( k > 0.001 ) {
    float sd0 = texture2D( tDepth, suv ).x;
    float edge = depthEdge( suv, sd0, uStep, sD );
    vec3 cl = texture2D( tFrame, uv - vec2( texel.x, 0.0 ) ).rgb;
    vec3 cr = texture2D( tFrame, uv + vec2( texel.x, 0.0 ) ).rgb;
    vec3 cd = texture2D( tFrame, uv - vec2( 0.0, texel.y ) ).rgb;
    vec3 cu = texture2D( tFrame, uv + vec2( 0.0, texel.y ) ).rgb;
    // Strong changes of colour close by are drawn too (painted signs, window frames, the shapes of the
    // shading), lighter than the outlines.
    float g = abs( luma( cr ) - luma( cl ) ) + abs( luma( cu ) - luma( cd ) );
    float colourEdge = smoothstep( 0.24, 0.42, g ) * ( 1.0 - smoothstep( 6.0, 16.0, D ) );
    vec3 soft = ( base * 2.0 + cl + cr + cd + cu ) / 6.0;
    float l = luma( soft );
    vec3 col;

    if ( uMode < 0.5 ) {
      // Moebius: lines first, the washes run in after them.
      edge = max( edge, colourEdge * 0.6 );
      col = wash( soft );
      float fillK = uFill * smoothstep( uOuter - 1.0, uOuter - 16.0, D );
      col = mix( uPaper, col, fillK );
      if ( D < SKY - 1.0 ) col = mix( col, uInk, shadeHatch( fc, l ) * 0.4 * fillK );
      col *= 0.975 + 0.05 * hash( floor( fc / 1.5 ) );
      col = mix( col, uInk, edge * 0.92 );
    } else if ( uMode < 1.5 ) {
      // Pixels: the block's colour in a few levels per channel, dithered block by block, a dark seam on two sides.
      vec3 c = saturate3( texture2D( tFrame, suv ).rgb, uSat );
      float lv = max( 2.0, uBands );
      vec2 blk = floor( gl_FragCoord.xy / blockPx );
      c = floor( clamp( c + ( bayer4( blk ) - 0.5 ) / lv, 0.0, 1.0 ) * ( lv - 1.0 ) + 0.5 ) / ( lv - 1.0 );
      c = mix( c, c * uPaper, uWarmth );
      vec2 f = fract( gl_FragCoord.xy / blockPx );
      float seam = max( step( f.x, 1.0 / blockPx ), step( 1.0 - f.y, 1.0 / blockPx ) );
      col = mix( c, c * 0.82, seam * 0.6 );
      col = mix( col, uInk, edge * 0.55 );
    } else if ( uMode < 2.5 ) {
      // Film negative: the colours turned over, toned amber in the light and teal in the dark, light edges, grain.
      vec3 n = 1.0 - soft;
      float nl = luma( n );
      vec3 tone = mix( uAccent, uPaper, smoothstep( 0.05, 0.95, nl ) );
      col = mix( saturate3( n, uSat ), tone * ( 0.4 + 0.8 * nl ), uWarmth );
      col += ( hash( floor( fc ) + fract( uTime * 7.0 ) * 61.0 ) - 0.5 ) * 0.07;
      col = mix( col, uInk, max( edge, colourEdge * 0.5 ) * 0.8 );
    } else if ( uMode < 3.5 ) {
      // Printed dots: four turned screens (cyan, magenta, yellow, black) over the paper, or one black one.
      vec2 p = gl_FragCoord.xy;
      float cell = uCell * uDpr;
      float kk = 1.0 - max( soft.r, max( soft.g, soft.b ) );
      if ( uFill > 0.5 ) {
        vec3 cmy = ( 1.0 - soft - kk ) / max( 1e-3, 1.0 - kk );
        cmy = clamp( mix( vec3( dot( cmy, vec3( 0.333 ) ) ), cmy, uSat ), 0.0, 1.0 );
        col = uPaper;
        col *= mix( vec3( 1.0 ), vec3( 0.0, 0.64, 0.88 ), screenDot( p, cell, 0.2618, cmy.r ) );
        col *= mix( vec3( 1.0 ), vec3( 0.9, 0.12, 0.55 ), screenDot( p, cell, 1.309, cmy.g ) );
        col *= mix( vec3( 1.0 ), vec3( 1.0, 0.9, 0.08 ), screenDot( p, cell, 0.0, cmy.b ) );
        col = mix( col, uInk, screenDot( p, cell, 0.7854, kk * 0.85 ) );
      } else {
        col = mix( uPaper, uInk, screenDot( p, cell, 0.7854, 1.0 - l ) );
      }
      col = mix( col, uInk, max( edge, colourEdge * 0.5 ) * 0.9 );
    } else if ( uMode < 4.5 ) {
      // Heat camera: bright and near is hot, the sky cold; edges a little hotter; a faint sensor shimmer.
      float heat = l * 0.6 + ( 1.0 - smoothstep( 1.5, 28.0, D ) ) * 0.3 + edge * 0.18;
      heat += ( noise( fc * 0.15 + uTime * 0.6 ) - 0.5 ) * 0.05;
      if ( D > SKY - 1.0 ) heat = 0.04 + l * 0.08;
      col = heatRamp( heat );
      col *= 0.94 + 0.06 * sin( fc.y * 3.14159 );
    } else if ( uMode < 5.5 ) {
      // Two inks and the paper in ordered dots; with the fill below 1 the darkest dots stay lighter than the ink, so
      // the outlines drawn in it stand out.
      float v = clamp( ( l - uLight.x ) / max( 0.05, uLight.y - uLight.x ), 0.0, 1.0 );
      float t = bayer8( fc / max( 1.0, uCell ) );
      float q = floor( v * 2.0 + t );
      col = q < 0.5 ? mix( uAccent, uInk, uFill ) : q < 1.5 ? uAccent : uPaper;
      col = mix( col, uInk, max( edge, colourEdge * 0.6 ) );
    } else if ( uMode < 6.5 ) {
      // Night lines: everything sinks into the dark, the edges glow (warm near, cool far), lit things keep shining.
      float wide = depthEdge( suv, sd0, uStep * 2.5, D );
      vec3 lineCol = mix( uInk, uAccent, smoothstep( 4.0, 36.0, D ) );
      float lit = smoothstep( 0.62, 0.95, luma( base ) );
      col = uPaper * ( 0.55 + 0.9 * l );
      col += lineCol * ( edge * 1.15 + wide * 0.45 + colourEdge * 0.35 );
      col += base * lit * 0.85;
      col += uAccent * 0.05 * noise( fc * 0.02 + uTime * 0.1 );
    } else if ( uMode < 7.5 ) {
      // Watercolour: wobbling soft washes, granulation in the paper, pigment pooling at the edges of each wash.
      vec2 wob = ( vec2( noise( fc * 0.035 ), noise( fc * 0.035 + 17.3 ) ) - 0.5 ) * 7.0 * uDpr / uResolution;
      vec2 r = 3.0 * uDpr / uResolution;
      vec3 w = texture2D( tFrame, uv + wob ).rgb * 2.0;
      w += texture2D( tFrame, uv + wob + vec2( r.x, 0.0 ) ).rgb + texture2D( tFrame, uv + wob - vec2( r.x, 0.0 ) ).rgb;
      w += texture2D( tFrame, uv + wob + vec2( 0.0, r.y ) ).rgb + texture2D( tFrame, uv + wob - vec2( 0.0, r.y ) ).rgb;
      w /= 6.0;
      float lv = max( 3.0, uBands );
      vec3 pig = saturate3( w, uSat );
      pig = mix( pig, floor( pig * lv + 0.5 ) / lv, 0.35 );
      float grain = noise( fc * 0.45 ) * 0.6 + noise( fc * 1.3 ) * 0.4;
      float paint = smoothstep( 0.0, 0.35, 1.0 - luma( pig ) + 0.12 ) * uFill;
      col = mix( uPaper, pig * ( 0.9 + 0.16 * grain ), paint );
      col = mix( col, col * col, colourEdge * 0.5 );
      col = mix( col, col * 0.62, edge * 0.55 * step( 0.35, noise( fc * 0.25 ) ) );
      col = mix( col, uPaper, uWarmth * 0.5 * ( 1.0 - paint ) );
    } else if ( uMode < 8.5 ) {
      // Stained glass: each piece the colour behind its centre, brighter in the middle, held in dark lead.
      float cell = uCell * uDpr;
      vec2 gp = gl_FragCoord.xy / cell;
      vec2 gi = floor( gp );
      vec2 best = gi;
      float d1 = 8.0;
      float d2 = 8.0;
      for ( int j = -1; j <= 1; j++ ) {
        for ( int i = -1; i <= 1; i++ ) {
          vec2 o = gi + vec2( float( i ), float( j ) );
          vec2 pt = o + 0.15 + hash2( o ) * 0.7;
          float dd = length( gp - pt );
          if ( dd < d1 ) { d2 = d1; d1 = dd; best = pt; } else if ( dd < d2 ) { d2 = dd; }
        }
      }
      vec3 glass = saturate3( texture2D( tFrame, clamp( best * cell / uResolution, 0.0, 1.0 ) ).rgb, uSat );
      glass *= 0.86 + 0.3 * ( 1.0 - smoothstep( 0.0, 0.75, d1 ) );
      float lead = 1.0 - smoothstep( 0.05, 0.1, d2 - d1 );
      col = mix( glass, uInk, max( lead, edge * 0.7 ) );
    } else if ( uMode < 9.5 ) {
      // Paper cut: dark is solid red, the mid tones cut into crescents, the light cut away to the paper; a soft
      // shadow where the red lies over the paper, the outlines cut through.
      float cut = uCell * uDpr;
      vec2 sh = vec2( -2.0, 2.0 ) * uDpr / uResolution;
      float ls = luma( texture2D( tFrame, uv + sh ).rgb );
      float solid = step( l, uLight.x );
      float mid = step( l, uLight.y ) * ( 1.0 - solid );
      vec2 m = mod( gl_FragCoord.xy, cut ) - cut * 0.5;
      float crescent = step( length( m ), cut * 0.42 ) * ( 1.0 - step( length( m + vec2( 0.0, cut * 0.18 ) ), cut * 0.36 ) );
      float red = max( solid, mid * ( 1.0 - crescent ) );
      col = mix( uPaper, mix( uAccent, uInk, solid ), red );
      float shade = step( ls, uLight.y ) * ( 1.0 - red );
      col *= 1.0 - 0.22 * shade;
      col = mix( col, red > 0.5 ? uPaper : uInk, max( edge, colourEdge * 0.5 ) * 0.85 );
      col *= 0.95 + 0.07 * noise( fc * vec2( 0.8, 0.25 ) );
    } else if ( uMode < 10.5 ) {
      // Characters: each cell the character as dense as its light, in the scene's colour washed toward the ink.
      vec2 cellPx = vec2( uCell, uCell * 1.3 ) * uDpr;
      vec2 ci = floor( gl_FragCoord.xy / cellPx );
      vec3 c = texture2D( tFrame, ( ci + 0.5 ) * cellPx / uResolution ).rgb;
      float cl0 = luma( c );
      // Just behind the front the characters still flicker.
      float flick = smoothstep( 10.0, 0.0, uOuter - sD ) * step( 0.5, hash( ci + floor( uTime * 18.0 ) ) );
      float gi = min( GLYPH_COUNT - 1.0, floor( clamp( cl0 + flick * 0.3, 0.0, 0.999 ) * GLYPH_COUNT ) );
      vec2 f = fract( gl_FragCoord.xy / cellPx );
      float mask = texture2D( tGlyph, vec2( ( gi + f.x ) / GLYPH_COUNT, f.y ) ).a;
      vec3 inkCol = mix( uInk, saturate3( c, 1.2 ) * 1.3, uSat ) * ( 0.55 + 0.6 * cl0 );
      col = mix( uPaper, inkCol, mask );
    } else {
      // Long exposure: streaks running out to the sides (the middle stays), the bright leaving long trails.
      float row = floor( gl_FragCoord.y / ( 2.0 * uDpr ) );
      float side = vUv.x < 0.5 ? -1.0 : 1.0;
      float len = ( 0.03 + 0.14 * hash( vec2( row, 3.1 ) ) ) * smoothstep( 0.04, 0.42, abs( vUv.x - 0.5 ) );
      vec3 acc = vec3( 0.0 );
      vec3 hi = vec3( 0.0 );
      for ( int i = 0; i < 12; i++ ) {
        vec3 c = texture2D( tFrame, clamp( uv - vec2( side * len * float( i ) / 11.0, 0.0 ), 0.0, 1.0 ) ).rgb;
        acc += c;
        hi = max( hi, c * ( 1.0 - float( i ) / 14.0 ) );
      }
      col = mix( acc / 12.0, hi, 0.35 );
      col = saturate3( col, uSat );
      col = mix( col, col * uPaper, uWarmth );
      col += uScan * step( 0.992, hash( vec2( row, floor( uTime * 10.0 ) ) ) ) * 0.35;
    }
    sceneCol = mix( base, clamp( col, 0.0, 1.0 ), k * ( 1.0 - text ) );
  }

  vec3 outCol = sceneCol;
  if ( hand.a > 0.001 ) {
    vec3 hc = hand.rgb / hand.a;
    vec3 handCol = hc;
    if ( kh > 0.001 ) handCol = mix( hc, lookColour( hc, fc ), kh );
    outCol = mix( sceneCol, handCol, hand.a );
  }
  if ( uHand > 0.5 ) {
    // The outline of the hand and what it holds, from its coverage.
    float al = texture2D( tHand, uv - vec2( texel.x, 0.0 ) ).a;
    float ar = texture2D( tHand, uv + vec2( texel.x, 0.0 ) ).a;
    float ad = texture2D( tHand, uv - vec2( 0.0, texel.y ) ).a;
    float au = texture2D( tHand, uv + vec2( 0.0, texel.y ) ).a;
    float hEdge = clamp( max( abs( ar - al ), abs( au - ad ) ) * 1.6, 0.0, 1.0 );
    vec3 lineCol = uMode > 3.5 && uMode < 4.5 ? vec3( 1.0 ) : uInk;
    outCol = mix( outCol, lineCol, hEdge * 0.92 * inked( 0.45 ) * uAmount );
  }

  outCol += uScan * ( glow * 0.55 + rim * 0.6 + back * 0.4 ) * uAmount;
  // (the frame's marks go on to the screen filter: text and data keep their own look there; the hand's things are plain)
  gl_FragColor = vec4( clamp( outCol, 0.0, 1.0 ), mix( frame.a, 1.0, hand.a ) );
}
`;

const _size = new THREE.Vector2();
const _clear = new THREE.Color();

/** A target drawn like the screen (tone mapped, sRGB) into plain 8-bit storage; see ScreenFilter. */
function screenLikeTarget(depthTexture: THREE.DepthTexture | null): THREE.WebGLRenderTarget {
  const target = new THREE.WebGLRenderTarget(1, 1, {
    samples: 4,
    type: THREE.UnsignedByteType,
    depthBuffer: true,
    depthTexture,
    generateMipmaps: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });
  target.texture.colorSpace = THREE.SRGBColorSpace;
  target.texture.internalFormat = 'RGBA8';
  (target as unknown as { isXRRenderTarget: boolean }).isXRRenderTarget = true;
  return target;
}

/** The characters of the glyph mode in one row of cells (white on transparent, read from the alpha). */
function glyphAtlas(): THREE.Texture {
  const w = 32;
  const h = 42;
  const canvas = document.createElement('canvas');
  canvas.width = w * GLYPHS.length;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `bold ${Math.round(h * 0.8)}px "DejaVu Sans Mono", "Menlo", "Consolas", monospace`;
    [...GLYPHS].forEach((ch, i) => ctx.fillText(ch, i * w + w / 2, h * 0.52));
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = true;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

/**
 * The redrawing pass. While a frame is inked the scene is drawn into `target` (colour and depth) and the
 * hand-held props into `hand` (they are drawn after the depth is cleared, so they need their own layer);
 * `render` draws the redrawn picture into whatever target is bound.
 */
export class InkPass {
  readonly target: THREE.WebGLRenderTarget;
  readonly hand: THREE.WebGLRenderTarget;
  private readonly material: THREE.ShaderMaterial;
  private readonly quadScene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private glyphs: THREE.Texture | null = null;
  private time = 0;

  constructor() {
    const depth = new THREE.DepthTexture(1, 1);
    depth.type = THREE.UnsignedIntType;
    this.target = screenLikeTarget(depth);
    this.hand = screenLikeTarget(null);
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        tFrame: { value: null },
        tDepth: { value: null },
        tHand: { value: null },
        tGlyph: { value: null },
        uHand: { value: 0 },
        uResolution: { value: new THREE.Vector2(1, 1) },
        uTan: { value: new THREE.Vector2(1, 1) },
        uProjectionOffset: { value: new THREE.Vector2() },
        uNear: { value: 0.05 },
        uFar: { value: 3000 },
        uPixelAngle: { value: 0.001 },
        uStep: { value: 1 },
        uInner: { value: 0 },
        uOuter: { value: 0 },
        uAmount: { value: 0 },
        uPaper: { value: new THREE.Color() },
        uInk: { value: new THREE.Color() },
        uScan: { value: new THREE.Color() },
        uAccent: { value: new THREE.Color() },
        uFill: { value: 1 },
        uHatch: { value: 0 },
        uBands: { value: 4 },
        uSat: { value: 1 },
        uWarmth: { value: 0 },
        uLight: { value: new THREE.Vector2(0.4, 0.97) },
        uDpr: { value: 1 },
        uMode: { value: 0 },
        uCell: { value: 4 },
        uTime: { value: 0 },
      },
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    quad.frustumCulled = false;
    this.quadScene.add(quad);
  }

  /** Size both layers to the drawing buffer. */
  setSize(renderer: THREE.WebGLRenderer): void {
    renderer.getDrawingBufferSize(_size);
    const w = Math.max(1, Math.floor(_size.x));
    const h = Math.max(1, Math.floor(_size.y));
    if (this.target.width !== w || this.target.height !== h) {
      this.target.setSize(w, h);
      this.hand.setSize(w, h);
    }
  }

  /** Bind the hand layer, cleared to transparent. */
  bindHand(renderer: THREE.WebGLRenderer): void {
    renderer.setRenderTarget(this.hand);
    renderer.getClearColor(_clear);
    const alpha = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, true, false);
    renderer.setClearColor(_clear, alpha);
  }

  /** Draw the redrawn frame into the bound target. */
  render(
    renderer: THREE.WebGLRenderer,
    look: InkLook,
    camera: THREE.PerspectiveCamera,
    withHand: boolean,
    dt = 0,
    source = this.target,
    dpr = renderer.getPixelRatio(),
  ): void {
    const u = this.material.uniforms;
    const s = look.style;
    const projection = camera.projectionMatrix.elements;
    const tanY = 1 / projection[5]!;
    this.time = (this.time + dt) % 1000;
    if (s.mode === 'glyph' && !this.glyphs) this.glyphs = glyphAtlas();
    u.tFrame!.value = source.texture;
    u.tDepth!.value = source.depthTexture;
    u.tHand!.value = this.hand.texture;
    u.tGlyph!.value = this.glyphs;
    u.uHand!.value = withHand ? 1 : 0;
    (u.uResolution!.value as THREE.Vector2).set(source.width, source.height);
    (u.uTan!.value as THREE.Vector2).set(1 / projection[0]!, tanY);
    (u.uProjectionOffset!.value as THREE.Vector2).set(projection[8]!, projection[9]!);
    u.uNear!.value = camera.near;
    u.uFar!.value = camera.far;
    u.uPixelAngle!.value = (2 * tanY) / source.height;
    u.uStep!.value = Math.max(1, Math.round(s.line * dpr));
    u.uInner!.value = look.inner;
    u.uOuter!.value = look.outer;
    u.uAmount!.value = look.amount;
    // The frame holds display values: the colours are taken as written.
    (u.uPaper!.value as THREE.Color).setStyle(s.paper, THREE.LinearSRGBColorSpace);
    (u.uInk!.value as THREE.Color).setStyle(s.ink, THREE.LinearSRGBColorSpace);
    (u.uScan!.value as THREE.Color).setStyle(s.scan, THREE.LinearSRGBColorSpace);
    (u.uAccent!.value as THREE.Color).setStyle(s.accent, THREE.LinearSRGBColorSpace);
    u.uFill!.value = s.fill;
    u.uHatch!.value = s.hatch;
    u.uBands!.value = s.bands;
    u.uSat!.value = s.saturation;
    u.uWarmth!.value = s.warmth;
    (u.uLight!.value as THREE.Vector2).set(s.light[0], s.light[1]);
    u.uDpr!.value = dpr;
    u.uMode!.value = Math.max(0, MODES.indexOf(s.mode));
    u.uCell!.value = s.cell;
    u.uTime!.value = this.time;
    renderer.render(this.quadScene, this.camera);
  }

  dispose(): void {
    this.target.depthTexture?.dispose();
    this.target.dispose();
    this.hand.dispose();
    this.glyphs?.dispose();
    this.material.dispose();
  }
}
