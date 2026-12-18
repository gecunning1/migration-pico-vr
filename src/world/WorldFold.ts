import * as THREE from 'three';

/**
 * The world turned inside out (V13: the rail network's interlude). The little planet the player stands on bends,
 * as `amount` goes from 0 to 1, from the ball it is through a plain into the inside of a sphere of its own size
 * around them: the road ahead, the hills between the turns of the road and at last the far side of the planet rise
 * into the sky, until the whole world hangs overhead. Near the player nothing moves (the ground under the feet, the
 * road a few steps ahead), so walking, collisions and the interaction stay as they are: only the picture bends.
 *
 * A vertex mapping in three's shader chunks, patched once before anything compiles, so every built-in material
 * (and everything built on them: the toon props, the ground, the grass, the road, the lines in the world, the shadows)
 * bends alike. A point at geodesic distance d from the player's feet (bearing t, height h) goes to
 *   R·U + t·sin(c·d)/c − U·(1 − cos(c·d))/c + h·N,   N = U·cos(c·d) + t·sin(c·d),   c = (1 − 2·amount) / R
 * — at amount 0 exactly where it is. The two uniforms are one array each shared by every material, so setting them
 * once a frame (`setWorldFold`) reaches them all. Custom shader materials without the uniforms (the sky, the haze)
 * stay as they are; a material opts out with the define `WORLD_FOLD_OFF` (the stars).
 */

/** Up at the player's feet (x, y, z) and the amount (w). */
const FOLD_A = new Float32Array(4);
/** Planet radius, and the share of half a turn round the planet beyond which the far side is left out. */
const FOLD_B = new Float32Array([86, 0.97, 0, 0]);

const UNIFORMS = /* glsl */ `
#ifndef WORLD_FOLD_UNIFORMS
#define WORLD_FOLD_UNIFORMS
uniform vec4 uFoldA;
uniform vec4 uFoldB;
#endif
`;

const FUNCTIONS = /* glsl */ `
${UNIFORMS}
#ifndef WORLD_FOLD_FUNCTIONS
#define WORLD_FOLD_FUNCTIONS
vec3 worldFoldPoint( vec3 p, out float cut ) {
  float R = uFoldB.x;
  vec3 U = uFoldA.xyz;
  float r = length( p );
  vec3 n = p / max( r, 1e-4 );
  float c0 = dot( n, U );
  vec3 side = n - U * c0;
  float s0 = length( side );
  float theta = atan( s0, c0 );
  cut = theta * 0.31830989;
  vec3 t = s0 > 1e-7 ? side / s0 : vec3( 0.0 );
  float d = R * theta;
  float curv = ( 1.0 - 2.0 * uFoldA.w ) / R;
  float a = curv * d;
  float S = d;
  float D = 0.0;
  if ( abs( curv ) > 1e-7 ) {
    S = sin( a ) / curv;
    D = ( 1.0 - cos( a ) ) / curv;
  }
  vec3 N = U * cos( a ) + t * sin( a );
  return U * R + t * S - U * D + N * ( r - R );
}
vec3 worldFoldAxis( vec3 p, out float angle ) {
  vec3 U = uFoldA.xyz;
  vec3 n = normalize( p );
  vec3 axis = cross( U, n );
  float s0 = length( axis );
  angle = -2.0 * uFoldA.w * atan( s0, dot( n, U ) );
  return s0 > 1e-7 ? axis / s0 : vec3( 0.0, 1.0, 0.0 );
}
vec3 worldFoldRotate( vec3 v, vec3 axis, float angle ) {
  float cs = cos( angle );
  float sn = sin( angle );
  return v * cs + cross( axis, v ) * sn + axis * dot( axis, v ) * ( 1.0 - cs );
}
#endif
`;

const PROJECT = /* glsl */ `
vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
	mvPosition = batchingMatrix * mvPosition;
#endif
#ifdef USE_INSTANCING
	mvPosition = instanceMatrix * mvPosition;
#endif
#ifndef WORLD_FOLD_OFF
if ( uFoldA.w > 0.0 ) {
	vec4 foldWorld = modelMatrix * mvPosition;
	float foldCut;
	foldWorld.xyz = worldFoldPoint( foldWorld.xyz, foldCut );
	#ifdef WORLD_FOLD_CUT
	worldFoldCut = foldCut;
	#endif
	mvPosition = viewMatrix * foldWorld;
} else {
	mvPosition = modelViewMatrix * mvPosition;
}
#else
mvPosition = modelViewMatrix * mvPosition;
#endif
gl_Position = projectionMatrix * mvPosition;
`;

let installed = false;

/** Patch three's chunks and the uniforms of its built-in materials (once, before the first material compiles). */
export function installWorldFold(): void {
  if (installed) return;
  installed = true;
  const chunk = THREE.ShaderChunk as unknown as Record<string, string>;
  chunk.common = `${chunk.common}\n${FUNCTIONS}`;
  chunk.project_vertex = PROJECT;
  // The shadow maps and the lookups into them see the same bent world.
  chunk.worldpos_vertex = chunk.worldpos_vertex!.replace(
    'worldPosition = modelMatrix * worldPosition;',
    `worldPosition = modelMatrix * worldPosition;
	#ifndef WORLD_FOLD_OFF
	if ( uFoldA.w > 0.0 ) { float foldCutW; worldPosition.xyz = worldFoldPoint( worldPosition.xyz, foldCutW ); }
	#endif`,
  );
  // Normals turn with the ground they lie on (the light falls on the bent world as on the round one).
  chunk.defaultnormal_vertex = `${chunk.defaultnormal_vertex}
#ifndef WORLD_FOLD_OFF
if ( uFoldA.w > 0.0 ) {
	vec4 foldP = vec4( position, 1.0 );
	#ifdef USE_BATCHING
		foldP = batchingMatrix * foldP;
	#endif
	#ifdef USE_INSTANCING
		foldP = instanceMatrix * foldP;
	#endif
	float foldAngle;
	vec3 foldAxis = worldFoldAxis( ( modelMatrix * foldP ).xyz, foldAngle );
	transformedNormal = worldFoldRotate( transformedNormal, normalize( mat3( viewMatrix ) * foldAxis ), foldAngle );
}
#endif
`;
  // Near the far side's pole the bent world tears (its last ring of triangles spans the sky): it is left out.
  chunk.clipping_planes_pars_vertex = `${chunk.clipping_planes_pars_vertex}\n#define WORLD_FOLD_CUT\nvarying float vWorldFoldCut;\nfloat worldFoldCut = 0.0;\n`;
  chunk.clipping_planes_vertex = `${chunk.clipping_planes_vertex}\nvWorldFoldCut = worldFoldCut;\n`;
  chunk.clipping_planes_pars_fragment = `${chunk.clipping_planes_pars_fragment}\n${UNIFORMS}\nvarying float vWorldFoldCut;\n`;
  chunk.clipping_planes_fragment = `${chunk.clipping_planes_fragment}
#ifndef WORLD_FOLD_OFF
if ( uFoldA.w > 0.0 && vWorldFoldCut > uFoldB.y ) discard;
#endif
`;
  // Every built-in material clones its library's uniforms: an array value is passed on by reference, shared by all.
  for (const shader of Object.values(THREE.ShaderLib) as Array<{ uniforms: Record<string, THREE.IUniform> }>) {
    shader.uniforms.uFoldA = { value: FOLD_A };
    shader.uniforms.uFoldB = { value: FOLD_B };
  }
}

/** Uniforms for a custom shader material that bends with the world (it includes the patched chunks). */
export function worldFoldUniforms(): Record<string, THREE.IUniform> {
  return { uFoldA: { value: FOLD_A }, uFoldB: { value: FOLD_B } };
}

/** The bend of this frame: `up` at the player's feet, `amount` 0 (the planet as it is) .. 1 (inside out). */
export function setWorldFold(up: THREE.Vector3, amount: number, radius: number, cut = 0.97): void {
  FOLD_A[0] = up.x;
  FOLD_A[1] = up.y;
  FOLD_A[2] = up.z;
  FOLD_A[3] = amount > 1e-4 ? Math.min(1, amount) : 0;
  FOLD_B[0] = radius;
  FOLD_B[1] = cut;
}

export function worldFoldAmount(): number {
  return FOLD_A[3]!;
}

/** Draw without the bend for a moment (the things in the hands, in front of the eyes): returns the way back. */
export function suspendWorldFold(): () => void {
  const amount = FOLD_A[3]!;
  if (amount === 0) return () => {};
  FOLD_A[3] = 0;
  return () => {
    FOLD_A[3] = amount;
  };
}

/** Where a world point is drawn this frame (on the CPU, as the shaders bend it): for picking and labels. */
export function foldPoint(p: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  const k = FOLD_A[3]!;
  if (k <= 0) return out.copy(p);
  const R = FOLD_B[0]!;
  const ux = FOLD_A[0]!;
  const uy = FOLD_A[1]!;
  const uz = FOLD_A[2]!;
  const r = p.length();
  const nx = p.x / r;
  const ny = p.y / r;
  const nz = p.z / r;
  const c0 = nx * ux + ny * uy + nz * uz;
  const sx = nx - ux * c0;
  const sy = ny - uy * c0;
  const sz = nz - uz * c0;
  const s0 = Math.hypot(sx, sy, sz);
  const theta = Math.atan2(s0, c0);
  const tx = s0 > 1e-7 ? sx / s0 : 0;
  const ty = s0 > 1e-7 ? sy / s0 : 0;
  const tz = s0 > 1e-7 ? sz / s0 : 0;
  const d = R * theta;
  const curv = (1 - 2 * k) / R;
  const a = curv * d;
  const S = Math.abs(curv) > 1e-7 ? Math.sin(a) / curv : d;
  const D = Math.abs(curv) > 1e-7 ? (1 - Math.cos(a)) / curv : 0;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const h = r - R;
  return out.set(
    ux * R + tx * S - ux * D + (ux * ca + tx * sa) * h,
    uy * R + ty * S - uy * D + (uy * ca + ty * sa) * h,
    uz * R + tz * S - uz * D + (uz * ca + tz * sa) * h,
  );
}

/**
 * What the memories ask of the bend this frame (the strongest wins), taken once a frame by the game: `amount` 0..1,
 * and `lookUp` (radians) the view lifts toward the risen world unless the player looks elsewhere.
 */
export const foldLook = {
  amount: 0,
  lookUp: 0,
  add(amount: number, lookUp = 0): void {
    if (amount > this.amount) this.amount = amount;
    if (lookUp > this.lookUp) this.lookUp = lookUp;
  },
  take(): { amount: number; lookUp: number } {
    const out = { amount: this.amount, lookUp: this.lookUp };
    this.amount = 0;
    this.lookUp = 0;
    return out;
  },
};
