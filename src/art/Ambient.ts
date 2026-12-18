import * as THREE from 'three';
import type { AmbientLayerConfig, SceneConfig } from '../core/Config';
import { FX } from '../effects/fxTuning';
import type { PathFrame } from '../player/PlanetPath';
import type { Environment } from '../world/Environment';

/*
 * What drifts in the air of a memory: motes of light, dust in a sunbeam, fireflies, snow, willow catkins, dandelion
 * seeds, the soft discs of city lights out of focus, the squares of a screen, sparks, falling leaves and petals,
 * scraps of paper, the streaks of a train at speed, butterflies, and birds wheeling high over the fields.
 *
 * Every layer lives in a box around the player and is drawn entirely on the GPU: each particle has a fixed place in
 * a world-space lattice that the box wraps around the camera, so walking through the air leaves the particles where
 * they are, while the wind moves the whole lattice. Each particle stands on the planet at its own height (falling,
 * rising or bobbing within the layer's band) and fades out before it reaches an edge of the box or its band, so
 * nothing pops. A node's layers fade in and out with the node, across the gaps like the sky.
 */

type Kind = AmbientLayerConfig['kind'];

/** Shapes of the two particle programs. */
const enum Shape {
  Glow = 0,
  Speck = 1,
  Soft = 2,
  Fluff = 3,
  Seed = 4,
  Bokeh = 5,
  Square = 6,
  Leaf = 10,
  Petal = 11,
  Paper = 12,
  Streak = 13,
  Butterfly = 14,
  Bird = 15,
}

interface KindSpec {
  /** A point sprite (true) or a turning card. */
  sprite: boolean;
  additive: boolean;
  shape: Shape;
  count: number;
  size: number;
  alt: [number, number];
  box: number;
  wind: [number, number, number];
  fall: number;
  opacity: number;
  colors: string[];
  /** Wandering loops (metres) and bobbing (metres). */
  sway: number;
  bob: number;
  /** 0..1 twinkling (motes), blinking (fireflies), flicker (embers, pixels). */
  twinkle: number;
  /** Cards: turns per second and how far the halves fold (leaves curl, butterflies flap). */
  spin: number;
  fold: number;
}

const KINDS: Readonly<Record<Kind, KindSpec>> = {
  motes: { sprite: true, additive: true, shape: Shape.Glow, count: 90, size: 0.055, alt: [0.3, 4.5], box: 22, wind: [0.06, 0.02, 0.03], fall: 0, opacity: 0.8, colors: ['#fff4cf', '#ffe6a6'], sway: 0.35, bob: 0.18, twinkle: 0.45, spin: 0, fold: 0 },
  dust: { sprite: true, additive: true, shape: Shape.Speck, count: 170, size: 0.02, alt: [0.2, 3.2], box: 12, wind: [0.02, 0.0, 0.01], fall: 0.004, opacity: 0.75, colors: ['#fff8e6'], sway: 0.18, bob: 0.08, twinkle: 0.6, spin: 0, fold: 0 },
  fireflies: { sprite: true, additive: true, shape: Shape.Glow, count: 60, size: 0.08, alt: [0.25, 2.4], box: 26, wind: [0, 0, 0], fall: 0, opacity: 1, colors: ['#d6ff74', '#f2ff9a'], sway: 0.9, bob: 0.35, twinkle: 1, spin: 0, fold: 0 },
  snow: { sprite: true, additive: false, shape: Shape.Soft, count: 260, size: 0.045, alt: [0, 9], box: 24, wind: [0.25, 0, 0.1], fall: 0.7, opacity: 0.9, colors: ['#ffffff', '#eef3ff'], sway: 0.22, bob: 0, twinkle: 0, spin: 0, fold: 0 },
  catkins: { sprite: true, additive: false, shape: Shape.Fluff, count: 90, size: 0.065, alt: [0.3, 5], box: 24, wind: [0.5, 0.03, 0.2], fall: 0.05, opacity: 0.85, colors: ['#fbfaf3'], sway: 0.5, bob: 0.25, twinkle: 0, spin: 0, fold: 0 },
  seeds: { sprite: true, additive: false, shape: Shape.Seed, count: 50, size: 0.1, alt: [0.4, 5], box: 24, wind: [0.35, 0.06, 0.15], fall: -0.04, opacity: 0.9, colors: ['#fdfcf6'], sway: 0.45, bob: 0.3, twinkle: 0, spin: 0, fold: 0 },
  bokeh: { sprite: true, additive: true, shape: Shape.Bokeh, count: 26, size: 0.5, alt: [0.8, 6], box: 26, wind: [0.04, 0.01, 0], fall: 0, opacity: 0.3, colors: ['#ffd9a0', '#ffb98a', '#fff1d0'], sway: 0.3, bob: 0.2, twinkle: 0.2, spin: 0, fold: 0 },
  pixels: { sprite: true, additive: true, shape: Shape.Square, count: 80, size: 0.065, alt: [0.2, 4], box: 18, wind: [0, 0, 0], fall: -0.12, opacity: 0.85, colors: ['#7fe7ff', '#b9f4ff'], sway: 0.15, bob: 0, twinkle: 0.8, spin: 0, fold: 0 },
  embers: { sprite: true, additive: true, shape: Shape.Glow, count: 60, size: 0.035, alt: [0.2, 4.5], box: 18, wind: [0.08, 0, 0.03], fall: -0.35, opacity: 1, colors: ['#ffb347', '#ff7a2a'], sway: 0.25, bob: 0, twinkle: 0.7, spin: 0, fold: 0 },
  leaves: { sprite: false, additive: false, shape: Shape.Leaf, count: 60, size: 0.13, alt: [0, 8], box: 24, wind: [0.4, 0, 0.1], fall: 0.55, opacity: 1, colors: ['#d9a441', '#c4672c', '#e8c766'], sway: 0.6, bob: 0, twinkle: 0, spin: 0.35, fold: 0.35 },
  petals: { sprite: false, additive: false, shape: Shape.Petal, count: 70, size: 0.05, alt: [0, 6], box: 22, wind: [0.45, 0, 0.15], fall: 0.35, opacity: 1, colors: ['#ffd6e4', '#fff2f6'], sway: 0.45, bob: 0, twinkle: 0, spin: 0.5, fold: 0.3 },
  paper: { sprite: false, additive: false, shape: Shape.Paper, count: 14, size: 0.2, alt: [0.2, 5], box: 26, wind: [0.25, 0.02, 0.1], fall: 0.12, opacity: 1, colors: ['#f6f1e4', '#efe6d0'], sway: 0.6, bob: 0.2, twinkle: 0, spin: 0.12, fold: 0.15 },
  streaks: { sprite: false, additive: true, shape: Shape.Streak, count: 36, size: 0.025, alt: [0.4, 4], box: 30, wind: [0, 0, -9], fall: 0, opacity: 0.45, colors: ['#ffffff'], sway: 0, bob: 0, twinkle: 0, spin: 0, fold: 0 },
  butterflies: { sprite: false, additive: false, shape: Shape.Butterfly, count: 10, size: 0.1, alt: [0.4, 2.2], box: 22, wind: [0.15, 0, 0.1], fall: 0, opacity: 1, colors: ['#ffffff', '#f6d14a', '#f29a3a'], sway: 1.1, bob: 0.35, twinkle: 0, spin: 0, fold: 1 },
  // a few birds far up, each on its own wide loop: flapping in bursts, gliding between
  birds: { sprite: false, additive: false, shape: Shape.Bird, count: 9, size: 0.75, alt: [7, 15], box: 90, wind: [0.5, 0, 0.25], fall: 0, opacity: 1, colors: ['#3d3a37', '#4b4741'], sway: 7, bob: 1.2, twinkle: 0, spin: 0, fold: 1 },
};

const COMMON = /* glsl */ `
uniform vec3 uCam;
uniform vec3 uDrift;
uniform float uBox;
uniform float uR;
uniform vec2 uAlt;
uniform float uFallOff;
uniform float uFallSign;
uniform float uTime;
uniform float uShare;
uniform float uOpacity;
uniform float uSize;
uniform float uSway;
uniform float uBob;
uniform float uTwinkle;
uniform vec3 uColors[3];
uniform float uColorCount;
attribute vec4 aSeed;
attribute float aPick;
varying float vAlpha;
varying vec3 vColor;

vec3 ambientHome( out float fade ) {
  float ph = aSeed.w * 6.2831853;
  vec3 p = aSeed.xyz * uBox + uDrift;
  p += vec3( sin( uTime * 0.37 + ph ), sin( uTime * 0.29 + ph * 1.7 ), cos( uTime * 0.33 + ph * 2.3 ) ) * uSway;
  vec3 rel = mod( p - uCam + 0.5 * uBox, uBox ) - 0.5 * uBox;
  vec3 dir = normalize( uCam + rel );
  float span = max( 0.01, uAlt.y - uAlt.x );
  float f = fract( aSeed.w * 7.13 + aPick * 3.7 + uFallOff / span );
  float alt = uFallSign > 0.0 ? uAlt.y - f * span : uFallSign < 0.0 ? uAlt.x + f * span : uAlt.x + fract( aSeed.w * 7.13 + aPick * 3.7 ) * span;
  alt += sin( uTime * 0.8 + ph * 3.0 ) * uBob;
  vec3 pos = dir * ( uR + max( 0.02, alt ) );
  float edge = 1.0 - smoothstep( 0.34, 0.5, max( abs( rel.x ), max( abs( rel.y ), abs( rel.z ) ) ) / uBox );
  float band = uFallSign != 0.0 ? smoothstep( 0.0, 0.07, f ) * ( 1.0 - smoothstep( 0.9, 1.0, f ) ) : 1.0;
  float near = smoothstep( 0.25, 1.0, distance( pos, cameraPosition ) );
  // The layer's strength thins the crowd (the first share of the particles stay) as well as fading it.
  float share = step( aPick, uShare );
  fade = edge * band * near * share;
  int ci = int( min( uColorCount - 1.0, floor( fract( aPick * 13.37 ) * uColorCount ) ) );
  vColor = ci == 0 ? uColors[ 0 ] : ci == 1 ? uColors[ 1 ] : uColors[ 2 ];
  return pos;
}

float ambientTwinkle() {
  float t = 0.5 + 0.5 * sin( uTime * ( 1.4 + aSeed.x * 2.1 ) + aSeed.w * 56.5 );
  return mix( 1.0, t, uTwinkle );
}
`;

const SPRITE_VERTEX = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
uniform float uScale;
uniform float uShape;
${COMMON}
varying float vShape;
void main() {
  float fade;
  vec3 pos = ambientHome( fade );
  float tw = ambientTwinkle();
  // Fireflies blink: long dark, a soft flash.
  if ( uShape < 0.5 && uTwinkle > 0.95 ) tw = smoothstep( 0.55, 1.0, sin( uTime * ( 0.9 + aSeed.y ) + aSeed.w * 40.0 ) * 0.5 + 0.5 ) * 0.95 + 0.05;
  // Screen squares and sparks flicker on and off.
  if ( uShape > 5.5 ) tw = step( 0.25 * uTwinkle, fract( uTime * ( 0.7 + aSeed.y ) + aSeed.w * 5.0 ) );
  vAlpha = fade * tw * uOpacity;
  vShape = uShape;
  vec4 mvPosition = viewMatrix * vec4( pos, 1.0 );
  gl_PointSize = uSize * ( 0.7 + 0.6 * aSeed.y ) * uScale / max( 0.05, -mvPosition.z );
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const SPRITE_FRAGMENT = /* glsl */ `
#include <common>
#include <fog_pars_fragment>
varying float vAlpha;
varying vec3 vColor;
varying float vShape;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float r = length( c ) * 2.0;
  float a;
  if ( vShape < 0.5 ) a = exp( -r * r * 9.0 ) * 0.85 + exp( -r * r * 40.0 ) * 0.6;
  else if ( vShape < 1.5 ) a = 1.0 - smoothstep( 0.3, 1.0, r );
  else if ( vShape < 2.5 ) a = 1.0 - smoothstep( 0.55, 1.0, r );
  else if ( vShape < 3.5 ) {
    float ang = atan( c.y, c.x );
    float tuft = 0.62 + 0.25 * sin( ang * 9.0 ) * sin( ang * 4.0 + 1.3 );
    a = ( 1.0 - smoothstep( tuft * 0.6, tuft, r ) ) * 0.85;
  } else if ( vShape < 4.5 ) {
    // A dandelion seed: fine rays over a short stem with a grain at its foot.
    vec2 q = c * 2.0 + vec2( 0.0, -0.3 );
    float ang = atan( q.y, q.x );
    float rays = pow( abs( cos( ang * 7.0 ) ), 24.0 ) * step( length( q ), 0.75 ) * smoothstep( 0.05, 0.25, length( q ) );
    float halo = ( 1.0 - smoothstep( 0.5, 0.78, length( q ) ) ) * 0.18;
    float stem = ( 1.0 - smoothstep( 0.02, 0.05, abs( c.x ) ) ) * step( c.y, 0.15 ) * step( -0.42, c.y );
    float grain = 1.0 - smoothstep( 0.04, 0.08, length( c - vec2( 0.0, -0.42 ) ) );
    a = max( max( rays, halo ), max( stem, grain ) );
  } else if ( vShape < 5.5 ) {
    a = ( 1.0 - smoothstep( 0.82, 1.0, r ) ) * ( 0.55 + 0.45 * smoothstep( 0.55, 0.92, r ) );
  } else {
    vec2 q = abs( c ) * 2.0;
    float m = max( q.x, q.y );
    a = ( 1.0 - step( 0.78, m ) ) * ( 0.65 + 0.35 * ( 1.0 - m ) ) + ( 1.0 - smoothstep( 0.78, 1.0, m ) ) * 0.25;
  }
  a *= vAlpha;
  if ( a < 0.004 ) discard;
  gl_FragColor = vec4( vColor, a );
  #include <fog_fragment>
}
`;

const CARD_VERTEX = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
uniform float uShape;
uniform float uSpin;
uniform float uFold;
uniform vec3 uFwd;
uniform vec3 uSunDir;
attribute float aWing;
${COMMON}
varying vec2 vUv;
varying float vLight;
varying float vShape;

mat3 axisAngle( vec3 a, float t ) {
  float c = cos( t );
  float s = sin( t );
  float k = 1.0 - c;
  return mat3(
    c + a.x * a.x * k, a.y * a.x * k + a.z * s, a.z * a.x * k - a.y * s,
    a.x * a.y * k - a.z * s, c + a.y * a.y * k, a.z * a.y * k + a.x * s,
    a.x * a.z * k + a.y * s, a.y * a.z * k - a.x * s, c + a.z * a.z * k
  );
}

void main() {
  float fade;
  vec3 centre = ambientHome( fade );
  vec3 up = normalize( centre );
  float ph = aSeed.w * 6.2831853;
  vec3 local = position * uSize * ( 0.75 + 0.5 * aSeed.y );
  // The two halves fold about the middle line (a curled leaf, a butterfly's wings, a bird's wings: beating in bursts,
  // held a little raised in the glides between).
  float glide = smoothstep( -0.25, 0.35, sin( uTime * 0.42 + ph * 2.0 ) );
  float flap = uShape > 14.5 ? 0.14 + 0.6 * ( 0.5 + 0.5 * sin( uTime * 7.5 + ph * 4.0 ) ) * glide
    : uShape > 13.5 ? 0.25 + 1.05 * ( 0.5 + 0.5 * sin( uTime * 13.0 + ph * 4.0 ) ) : uFold * ( 0.6 + 0.4 * sin( uTime * 2.3 + ph ) );
  local = vec3( local.x * cos( flap ), local.y, abs( local.x ) * sin( flap ) * aWing * aWing );
  vec3 world;
  vec3 normal;
  if ( uShape > 12.5 && uShape < 13.5 ) {
    // A streak lies along the road and turns its face to the eye.
    vec3 along = normalize( uFwd - up * dot( uFwd, up ) );
    vec3 side = normalize( cross( along, normalize( cameraPosition - centre ) ) );
    world = centre + along * position.y * 2.4 * ( 0.6 + aSeed.y ) + side * position.x * uSize * 2.0;
    normal = up;
  } else if ( uShape > 14.5 ) {
    // A bird heads the way its loop carries it (the loop of ambientHome: its velocity, flattened onto the sky).
    vec3 v = vec3( 0.37 * cos( uTime * 0.37 + ph ), 0.29 * cos( uTime * 0.29 + ph * 1.7 ), -0.33 * sin( uTime * 0.33 + ph * 2.3 ) );
    vec3 head = v - up * dot( v, up );
    head = length( head ) > 1e-4 ? normalize( head ) : normalize( cross( up, vec3( 0.37, 0.0, 1.0 ) ) );
    vec3 wingDir = cross( up, head );
    world = centre + wingDir * local.x + head * local.y + up * local.z;
    normal = up;
  } else if ( uShape > 13.5 ) {
    // A butterfly keeps level and slowly changes its heading.
    vec3 east = normalize( cross( up, vec3( 0.0, 0.0, 1.0 ) + vec3( 0.37, 0.0, 0.0 ) ) );
    vec3 north = cross( east, up );
    float hd = ph + uTime * 0.4 * ( aSeed.x - 0.5 );
    vec3 head = east * cos( hd ) + north * sin( hd );
    vec3 wingDir = cross( up, head );
    world = centre + wingDir * local.x + head * local.y + up * local.z;
    normal = up;
  } else {
    // Leaves, petals and paper tumble about their own axis.
    vec3 axis = normalize( vec3( aSeed.x - 0.5, aSeed.z - 0.5, aSeed.y - 0.45 ) + 0.001 );
    mat3 rot = axisAngle( axis, ph + uTime * uSpin * 6.2831853 * ( 0.6 + aSeed.x ) );
    vec3 east = normalize( cross( up, vec3( 0.0, 0.0, 1.0 ) + vec3( 0.37, 0.0, 0.0 ) ) );
    vec3 north = cross( east, up );
    mat3 frame = mat3( east, north, up );
    world = centre + frame * ( rot * local );
    normal = frame * ( rot * vec3( 0.0, 0.0, 1.0 ) );
  }
  vAlpha = fade * uOpacity;
  vShape = uShape;
  vUv = position.xy + 0.5;
  vLight = 0.55 + 0.45 * abs( dot( normalize( normal ), uSunDir ) );
  vec4 mvPosition = viewMatrix * vec4( world, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const CARD_FRAGMENT = /* glsl */ `
#include <common>
#include <fog_pars_fragment>
uniform float uLight;
varying float vAlpha;
varying vec3 vColor;
varying vec2 vUv;
varying float vLight;
varying float vShape;
void main() {
  vec2 p = vUv;
  float a;
  vec3 col = vColor;
  if ( vShape < 10.5 ) {
    // A leaf: almond outline, a stalk, a darker midrib and a few veins.
    float v = p.y;
    float w = pow( max( 0.0, sin( 3.14159 * clamp( ( v - 0.12 ) / 0.88, 0.0, 1.0 ) ) ), 0.75 ) * 0.42;
    float d = abs( p.x - 0.5 );
    a = 1.0 - smoothstep( w - 0.03, w, d );
    a = max( a, ( 1.0 - smoothstep( 0.012, 0.03, d ) ) * step( v, 0.16 ) );
    float rib = 1.0 - smoothstep( 0.008, 0.022, d );
    float vein = ( 1.0 - smoothstep( 0.01, 0.025, abs( fract( v * 6.0 - d * 4.0 ) - 0.5 ) * 0.2 ) ) * step( 0.18, v ) * step( d, w * 0.8 );
    col *= 1.0 - 0.28 * max( rib, vein * 0.6 );
  } else if ( vShape < 11.5 ) {
    // A petal: a soft teardrop with a little notch at its tip.
    vec2 q = ( p - vec2( 0.5, 0.42 ) ) * vec2( 2.2, 1.6 );
    float drop = length( q ) - 0.62 + q.y * 0.18;
    float notch = 1.0 - smoothstep( 0.02, 0.08, length( p - vec2( 0.5, 0.98 ) ) - 0.06 );
    a = ( 1.0 - smoothstep( -0.04, 0.02, drop ) ) * ( 1.0 - notch );
    col *= 0.9 + 0.12 * p.y;
  } else if ( vShape < 12.5 ) {
    // A torn scrap of exercise paper with faint lines.
    float edge = 0.04 + 0.03 * sin( p.y * 41.0 ) * sin( p.x * 23.0 );
    a = step( edge, p.x ) * step( p.x, 1.0 - edge ) * step( edge, p.y ) * step( p.y, 1.0 - edge * 0.6 );
    col *= 1.0 - 0.16 * ( 1.0 - smoothstep( 0.01, 0.03, abs( fract( p.y * 7.0 ) - 0.5 ) * 0.14 ) );
  } else if ( vShape < 13.5 ) {
    float across = 1.0 - smoothstep( 0.0, 0.5, abs( p.x - 0.5 ) );
    a = across * across * smoothstep( 0.0, 0.35, p.y ) * ( 1.0 - smoothstep( 0.55, 1.0, p.y ) );
  } else if ( vShape < 14.5 ) {
    // A butterfly: two rounded wings each side of a dark body.
    vec2 q = vec2( abs( p.x - 0.5 ) * 2.0, p.y - 0.5 );
    float upper = length( ( q - vec2( 0.45, 0.16 ) ) * vec2( 1.0, 1.25 ) ) - 0.4;
    float lower = length( ( q - vec2( 0.36, -0.2 ) ) * vec2( 1.2, 1.4 ) ) - 0.3;
    float wing = 1.0 - smoothstep( -0.03, 0.02, min( upper, lower ) );
    float body = ( 1.0 - smoothstep( 0.03, 0.06, q.x ) ) * ( 1.0 - smoothstep( 0.32, 0.4, abs( q.y ) ) );
    a = max( wing, body );
    col = mix( col, vec3( 0.12, 0.1, 0.09 ), max( body, ( 1.0 - smoothstep( 0.0, 0.05, -min( upper, lower ) ) ) * 0.7 ) );
  } else {
    // A bird far up: long wings tapering to the tips and swept back a little, a small body and tail.
    vec2 q = vec2( abs( p.x - 0.5 ) * 2.0, p.y - 0.5 );
    float sweep = -0.2 * q.x * q.x;
    float chord = 0.13 * ( 1.0 - q.x ) + 0.025;
    float wing = ( 1.0 - smoothstep( chord - 0.025, chord, abs( q.y - sweep ) ) ) * ( 1.0 - smoothstep( 0.9, 0.98, q.x ) );
    float body = 1.0 - smoothstep( 0.06, 0.09, length( vec2( q.x * 2.4, q.y - 0.02 ) ) );
    float tail = ( 1.0 - smoothstep( 0.02 + 0.08 * ( -q.y - 0.05 ), 0.05 + 0.08 * ( -q.y - 0.05 ), q.x ) ) * step( q.y, -0.04 ) * step( -0.3, q.y );
    a = max( max( wing, body ), tail );
  }
  a *= vAlpha;
  if ( a < 0.02 ) discard;
  // (a bird against the sky is a silhouette, whatever the sun does)
  float light = vShape > 12.5 && vShape < 13.5 ? 1.0 : vShape > 14.5 ? 1.0 : vLight * uLight;
  gl_FragColor = vec4( col * light, a );
  #include <fog_fragment>
}
`;

/** Two quads side by side, folding about their shared middle line (aWing marks the outer edges). */
function cardGeometry(count: number): THREE.InstancedBufferGeometry {
  const geo = new THREE.InstancedBufferGeometry();
  const pos = [-0.5, -0.5, 0, 0, -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, 0, 0.5, 0, 0.5, 0.5, 0];
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aWing', new THREE.Float32BufferAttribute([1, 0, 1, 1, 0, 1], 1));
  geo.setIndex([0, 1, 4, 0, 4, 3, 1, 2, 5, 1, 5, 4]);
  geo.instanceCount = count;
  return geo;
}

function seeds(count: number, seed: number): { seed: Float32Array; pick: Float32Array } {
  let x = (seed * 9301 + 49297) % 233280;
  const rnd = (): number => {
    x = (x * 9301 + 49297) % 233280;
    return x / 233280;
  };
  const s = new Float32Array(count * 4);
  const pick = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < 4; k++) s[i * 4 + k] = rnd();
    // Evenly spread shares: thinning the layer keeps an even scatter.
    pick[i] = (i + rnd()) / count;
  }
  return { seed: s, pick };
}

const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _wind = new THREE.Vector3();

/** One drifting layer of one node. */
class AmbientLayer {
  readonly key: string;
  readonly object: THREE.Points | THREE.Mesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly spec: KindSpec & { wind: [number, number, number] };
  private readonly drift = new THREE.Vector3();
  private fallOff = 0;
  weight = 0;
  idle = 0;

  constructor(key: string, cfg: AmbientLayerConfig, seed: number) {
    this.key = key;
    const base = KINDS[cfg.kind] ?? KINDS.motes;
    const alt = cfg.alt && cfg.alt.length === 2 ? [cfg.alt[0]!, cfg.alt[1]!] as [number, number] : base.alt;
    const wind = cfg.wind && cfg.wind.length === 3 ? [cfg.wind[0]!, cfg.wind[1]!, cfg.wind[2]!] as [number, number, number] : base.wind;
    this.spec = {
      ...base,
      count: Math.max(1, Math.min(600, Math.round(cfg.count ?? base.count))),
      size: cfg.size ?? base.size,
      alt,
      box: cfg.box ?? base.box,
      wind,
      fall: cfg.fall ?? base.fall,
      opacity: cfg.opacity ?? base.opacity,
      colors: cfg.colors?.length ? cfg.colors : cfg.color ? [cfg.color] : base.colors,
    };
    const spec = this.spec;
    const colors = spec.colors.slice(0, 3);
    const uniforms = THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uCam: { value: new THREE.Vector3() },
        uDrift: { value: new THREE.Vector3() },
        uBox: { value: spec.box },
        uR: { value: 86 },
        uAlt: { value: new THREE.Vector2(spec.alt[0], spec.alt[1]) },
        uFallOff: { value: 0 },
        uFallSign: { value: Math.sign(spec.fall) },
        uTime: { value: 0 },
        uShare: { value: 0 },
        uOpacity: { value: spec.opacity },
        uSize: { value: spec.size },
        uSway: { value: spec.sway },
        uBob: { value: spec.bob },
        uTwinkle: { value: spec.twinkle },
        uColors: { value: [0, 1, 2].map((i) => new THREE.Color(colors[Math.min(i, colors.length - 1)])) },
        uColorCount: { value: colors.length },
        uShape: { value: spec.shape },
        uScale: { value: 600 },
        uSpin: { value: spec.spin },
        uFold: { value: spec.fold },
        uFwd: { value: new THREE.Vector3(0, 0, 1) },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uLight: { value: 1 },
      },
    ]);
    this.material = new THREE.ShaderMaterial({
      vertexShader: spec.sprite ? SPRITE_VERTEX : CARD_VERTEX,
      fragmentShader: spec.sprite ? SPRITE_FRAGMENT : CARD_FRAGMENT,
      uniforms,
      transparent: true,
      depthWrite: false,
      fog: true,
      side: THREE.DoubleSide,
      blending: spec.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    const { seed: s, pick } = seeds(spec.count, seed);
    if (spec.sprite) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(spec.count * 3), 3));
      geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(s, 4));
      geo.setAttribute('aPick', new THREE.Float32BufferAttribute(pick, 1));
      this.object = new THREE.Points(geo, this.material);
    } else {
      const geo = cardGeometry(spec.count);
      geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(s, 4));
      geo.setAttribute('aPick', new THREE.InstancedBufferAttribute(pick, 1));
      this.object = new THREE.Mesh(geo, this.material);
    }
    this.object.frustumCulled = false;
    this.object.renderOrder = spec.additive ? 6 : 4;
    this.object.name = `ambient:${cfg.kind}`;
    this.object.visible = false;
  }

  update(dt: number, weight: number, camera: THREE.Camera, frame: PathFrame, env: Environment, radius: number, time: number, viewHeight: number): void {
    this.weight = weight;
    this.object.visible = weight > 0.002;
    if (!this.object.visible) return;
    const u = this.material.uniforms;
    const spec = this.spec;
    // The wind blows across the road where the player stands; the drift adds up so the lattice moves smoothly.
    _right.copy(frame.right);
    _up.copy(frame.up);
    _fwd.copy(frame.tangent);
    _wind.set(0, 0, 0).addScaledVector(_right, spec.wind[0]).addScaledVector(_up, spec.wind[1]).addScaledVector(_fwd, spec.wind[2]);
    this.drift.addScaledVector(_wind, dt);
    const box = spec.box;
    this.drift.set(((this.drift.x % box) + box) % box, ((this.drift.y % box) + box) % box, ((this.drift.z % box) + box) % box);
    const span = Math.max(0.01, spec.alt[1] - spec.alt[0]);
    this.fallOff = (this.fallOff + Math.abs(spec.fall) * dt) % span;
    camera.getWorldPosition(u.uCam!.value as THREE.Vector3);
    (u.uDrift!.value as THREE.Vector3).copy(this.drift);
    u.uFallOff!.value = this.fallOff;
    u.uR!.value = radius;
    u.uTime!.value = time;
    // Thin the layer in by its weight, and fade it a little too.
    u.uShare!.value = Math.min(1, weight * 1.15);
    u.uOpacity!.value = spec.opacity * Math.min(1, 0.35 + weight * 0.65);
    u.uScale!.value = viewHeight * 0.9;
    (u.uFwd!.value as THREE.Vector3).copy(frame.tangent);
    (u.uSunDir!.value as THREE.Vector3).copy(env.sunDirection);
    const cur = env.current;
    u.uLight!.value = Math.min(1.15, Math.max(0.2, cur.sunIntensity / 2.4 * 0.7 + cur.hemiIntensity * 0.3));
  }

  dispose(): void {
    this.object.geometry.dispose();
    this.material.dispose();
  }
}

/**
 * The air of every memory: each node's `ambient` layers follow the player and fade with the node's share of the
 * place where the player stands (and over the gaps between nodes, like the sky).
 */
export class AmbientSystem {
  readonly group = new THREE.Group();
  private readonly layers = new Map<string, AmbientLayer>();
  private time = 0;
  private viewHeight = 720;

  constructor() {
    this.group.name = 'ambient';
  }

  setViewportHeight(px: number): void {
    this.viewHeight = Math.max(100, px);
  }

  /**
   * One frame: `nodes` are the nodes around the player with their weights (as the path transition blends them);
   * `strength` scales everything (0 while the opening and the ending fly the camera far away).
   */
  update(dt: number, nodes: ReadonlyArray<readonly [SceneConfig | null, number]>, strength: number, camera: THREE.Camera, frame: PathFrame, env: Environment, radius: number): void {
    this.time = (this.time + dt) % 10000;
    const wanted = new Map<string, number>();
    strength *= FX.ambient;
    for (const [node, w] of nodes) {
      if (!node?.ambient || w * strength <= 0.002) continue;
      node.ambient.forEach((cfg, i) => {
        const key = `${node.id}:${i}:${cfg.kind}`;
        wanted.set(key, (wanted.get(key) ?? 0) + w * strength * (cfg.kind === 'dust' ? FX.dust : 1));
        if (!this.layers.has(key)) {
          const layer = new AmbientLayer(key, cfg, hashKey(key));
          this.layers.set(key, layer);
          this.group.add(layer.object);
        }
      });
    }
    for (const [key, layer] of this.layers) {
      const target = Math.min(1, wanted.get(key) ?? 0);
      // Ease toward the target so a jump (a teleport, the end of a data sequence) does not flash the layer.
      const w = layer.weight + (target - layer.weight) * Math.min(1, dt * 2.5);
      layer.update(dt, w < 0.002 && target === 0 ? 0 : w, camera, frame, env, radius, this.time, this.viewHeight);
      layer.idle = target === 0 && w < 0.002 ? layer.idle + dt : 0;
      // Layers of nodes left far behind are freed after a while.
      if (layer.idle > 8) {
        this.group.remove(layer.object);
        layer.dispose();
        this.layers.delete(key);
      }
    }
  }

  /** Drop every layer (the configuration changed). */
  clear(): void {
    for (const layer of this.layers.values()) {
      this.group.remove(layer.object);
      layer.dispose();
    }
    this.layers.clear();
  }

  dispose(): void {
    this.clear();
  }
}

function hashKey(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return (h >>> 0) % 100000;
}
