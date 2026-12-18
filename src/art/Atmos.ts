import * as THREE from 'three';
import { ART } from './ArtShaders';

/*
 * Atmosphere you can stand in, for the quiet memories: shafts of light falling through the clouds onto the
 * road, the soft pool they leave on the ground and low mist lying over the grass. They are drawn as glowing
 * geometry (asset part shapes `beam`, `pool` and `mist`), fade with the scene's fog and cast no shadow.
 */

const FOG_FACTOR = /* glsl */ `
float atmosFog() {
  #ifdef USE_FOG
    #ifdef FOG_EXP2
      return 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
    #else
      return smoothstep( fogNear, fogFar, vFogDepth );
    #endif
  #else
    return 0.0;
  #endif
}
`;

const VERTEX = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewV;
varying vec3 vWorld;
void main() {
  vUv = uv;
  vec4 world = modelMatrix * vec4( position, 1.0 );
  vWorld = world.xyz;
  vec4 mvPosition = viewMatrix * world;
  vNormalV = normalize( normalMatrix * normal );
  vViewV = normalize( -mvPosition.xyz );
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const PARS = /* glsl */ `
#include <common>
#include <fog_pars_fragment>
uniform vec3 uColor;
uniform float uStrength;
uniform float uTime;
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewV;
varying vec3 vWorld;
${FOG_FACTOR}
float atmosHash( vec2 p ) {
  return fract( sin( dot( p, vec2( 41.3, 289.1 ) ) ) * 43758.5453 );
}
float atmosNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( atmosHash( i ), atmosHash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( atmosHash( i + vec2( 0.0, 1.0 ) ), atmosHash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}
`;

// A shaft (an open cylinder, uv.y 0 at its foot): soft at the rims, fading in from the sky and out toward the
// ground, with slow streaks of dust drifting down it.
const BEAM_FRAGMENT = /* glsl */ `
${PARS}
void main() {
  float facing = abs( dot( normalize( vNormalV ), normalize( vViewV ) ) );
  float along = smoothstep( 0.0, 0.4, vUv.y ) * ( 1.0 - smoothstep( 0.82, 1.0, vUv.y ) );
  float streaks = 0.75 + 0.25 * atmosNoise( vec2( vUv.x * 18.0, vUv.y * 3.0 + uTime * 0.12 ) );
  float a = pow( facing, 2.2 ) * along * streaks * uStrength * ( 1.0 - atmosFog() );
  gl_FragColor = vec4( uColor * a, a );
}
`;

// The light a shaft leaves on the ground (a disc, uv centred at 0.5).
const POOL_FRAGMENT = /* glsl */ `
${PARS}
void main() {
  float r = length( vUv - 0.5 ) * 2.0;
  float a = ( 1.0 - smoothstep( 0.15, 1.0, r ) ) * uStrength * ( 1.0 - atmosFog() );
  gl_FragColor = vec4( uColor * a, a );
}
`;

// Low mist (a plane lying on the grass): drifting soft patches, thinning out to its edges.
const MIST_FRAGMENT = /* glsl */ `
${PARS}
void main() {
  vec2 e = abs( vUv - 0.5 ) * 2.0;
  float edge = ( 1.0 - smoothstep( 0.45, 1.0, e.x ) ) * ( 1.0 - smoothstep( 0.45, 1.0, e.y ) );
  vec2 p = vWorld.xz * 0.22 + vec2( uTime * 0.035, uTime * 0.02 );
  float n = atmosNoise( p ) * 0.6 + atmosNoise( p * 2.3 + 7.1 ) * 0.4;
  float a = edge * smoothstep( 0.25, 0.85, n ) * uStrength * ( 1.0 - 0.6 * atmosFog() );
  gl_FragColor = vec4( uColor, a );
}
`;

export type AtmosShape = 'beam' | 'pool' | 'mist';

export function isAtmosShape(shape: string): shape is AtmosShape {
  return shape === 'beam' || shape === 'pool' || shape === 'mist';
}

const geometryCache = new Map<string, THREE.BufferGeometry>();

/** beam: [top radius, foot radius, length] (centred, foot down); pool: [radius]; mist: [width, depth]. */
function atmosGeometry(shape: AtmosShape, size: readonly number[] | undefined): THREE.BufferGeometry {
  const v = (i: number, d: number): number => (typeof size?.[i] === 'number' ? size[i]! : d);
  const key = `${shape}|${(size ?? []).join(',')}`;
  const hit = geometryCache.get(key);
  if (hit) return hit;
  let geo: THREE.BufferGeometry;
  if (shape === 'beam') {
    geo = new THREE.CylinderGeometry(v(0, 0.6), v(1, 1.2), v(2, 8), 28, 1, true);
  } else if (shape === 'pool') {
    geo = new THREE.CircleGeometry(v(0, 1.2), 36);
    geo.rotateX(-Math.PI / 2);
  } else {
    geo = new THREE.PlaneGeometry(v(0, 8), v(1, 8));
    geo.rotateX(-Math.PI / 2);
  }
  geometryCache.set(key, geo);
  return geo;
}

/** A shaft of light, its pool on the ground or a sheet of mist; `strength` 0..1 sets how much it shows. */
export function createAtmosMesh(shape: AtmosShape, size: readonly number[] | undefined, color: string, strength: number): THREE.Mesh {
  const fragment = shape === 'beam' ? BEAM_FRAGMENT : shape === 'pool' ? POOL_FRAGMENT : MIST_FRAGMENT;
  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: fragment,
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      { uColor: { value: new THREE.Color(color) }, uStrength: { value: strength } },
    ]),
    transparent: true,
    depthWrite: false,
    fog: true,
    side: THREE.DoubleSide,
    blending: shape === 'mist' ? THREE.NormalBlending : THREE.AdditiveBlending,
  });
  // The shared clock keeps the dust and the mist drifting.
  material.uniforms.uTime = ART.uTime;
  const mesh = new THREE.Mesh(atmosGeometry(shape, size), material);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = shape === 'mist' ? 2 : 5;
  mesh.name = shape;
  return mesh;
}
