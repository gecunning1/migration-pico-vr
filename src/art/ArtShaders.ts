import * as THREE from 'three';
import { artTexture } from './ArtTextures';

/*
 * Stylized ("painted meadow") rendering for nodes that opt into an art style:
 * soft three-band toon light whose terminator is broken up like brush strokes,
 * cool tinted shadows instead of black ones, wind that combs grass and sways
 * crowns, and water that mirrors the sky. Every material here extends
 * MeshStandardMaterial, so effects, transitions and the editor keep working on
 * stylized props unchanged.
 */

/** Number of separate road stretches the toon light and the meadow paint can cover. */
export const ART_RANGES = 8;
/** Street lamps that light the scene at once (the nearest ones to the player). */
export const ART_LAMPS = 6;

/** Uniforms shared by every stylized material (one object per uniform: updating `.value` updates them all). */
export const ART = {
  uToonShadowTint: { value: new THREE.Color('#9fb3e4') },
  /** Light level of the dark, middle and lit bands. */
  uToonLevels: { value: new THREE.Vector3(0.32, 0.64, 1.0) },
  /** Half-lambert thresholds of the two band edges and their softness. */
  uToonEdges: { value: new THREE.Vector3(0.47, 0.66, 0.05) },
  /** How far brush noise wanders the band edges. */
  uToonBrush: { value: 0.17 },
  uToonRim: { value: 0.14 },
  uToonRimColor: { value: new THREE.Color('#fff4de') },
  /**
   * The people's own light (V11, materials marked `figure`: tools/geo-kit/kits/npc.py): 1 on, 0 lit like everything
   * else (for comparisons). Softer, wider steps from light to shade over the sculpted planes of a face, a shade that
   * keeps some light (faces and dark cloth stay readable), a cool edge light and a little fill of their own.
   */
  uFigureLook: { value: 1 },
  /**
   * Mip bias of the models' colour maps: above 0 their painted detail melts into the few large patches of
   * colour of a smaller mip, so a model reads by its shape (an era's look sets it, see ToonLookConfig.mapBias).
   */
  uToonMapBias: { value: 0 },
  uTime: { value: 0 },
  /**
   * The wind's bearing on the ground (east, north): fixed on the planet, so it never turns with the player (a wind
   * that turned with every step made the gusts jump and the trees shiver while walking).
   */
  uWindBearing: { value: new THREE.Vector2(0.57, -0.82) },
  /** cos / sin of the two gust layers' turn about the planet's axis (ArtDirector winds them on with the clock). */
  uWindSpin: { value: new THREE.Vector4(1, 0, 1, 0) },
  uWindStrength: { value: 1 },
  /** 0..1 how hard a gust is blowing the washing (see WIND). */
  uClothWind: { value: 0 },
  /** Feet of the player: grass within uPushRadius leans away. */
  uPusher: { value: new THREE.Vector3(0, 1e4, 0) },
  uPushRadius: { value: 0.9 },
  uPlanetRadius: { value: 86 },
  uSkyTop: { value: new THREE.Color('#7fb0e8') },
  uSkyHorizon: { value: new THREE.Color('#e8f2e6') },
  /** Road arc-length ranges drawn with toon light (s0, s1; s0 > s1 = unused), faded over 5 m at both ends. */
  uToonRanges: { value: Array.from({ length: ART_RANGES }, () => new THREE.Vector2(1, 0)) },
  /** Ranges where a dirt road is painted and frays into the meadow's grass. */
  uMeadowRanges: { value: Array.from({ length: ART_RANGES }, () => new THREE.Vector2(1, 0)) },
  /** Grass colour the dirt road frays into inside the toon range. */
  uArtRoadEdge: { value: new THREE.Color('#5a983c') },
  /** Lit street lamps: world position of the lamp head and strength (see ArtDirector.queueLamp). */
  uLamps: { value: Array.from({ length: ART_LAMPS }, () => new THREE.Vector4()) },
  uLampCount: { value: 0 },
  uLampColor: { value: new THREE.Color('#ffd49a') },
  /**
   * A memory turning digital (see effects/Digitize): every toon surface within `uDigitalRadius` of the origin
   * becomes a glowing grid in `uDigitalColor`, with a bright scan front at the radius. `uDigitalBasis` holds
   * the local right / up / back axes there, so the grid lines run with the room.
   */
  uDigital: { value: 0 },
  uDigitalOrigin: { value: new THREE.Vector3() },
  uDigitalRadius: { value: 0 },
  uDigitalBasis: { value: new THREE.Matrix3() },
  uDigitalColor: { value: new THREE.Color('#6fe3ff') },
  uDigitalTime: { value: 0 },
  /*
   * The chapter's emotional look on the scene's own surfaces (see systems/EmotionalVisualSystem): the colour and
   * strength of the main light and of the fill, the darkening at the foot of walls and things, the air, and a local
   * warmth spreading from a point. Neutral values change nothing. Data charts keep their own light (`digital: false`).
   */
  uEmoKey: { value: new THREE.Color(1, 1, 1) },
  uEmoAmbient: { value: new THREE.Color(1, 1, 1) },
  uEmoAmbientFloor: { value: 0 },
  uEmoContact: { value: 0 },
  uEmoGround: { value: 86 },
  uEmoFogColor: { value: new THREE.Color(1, 1, 1) },
  uEmoFogAmount: { value: 0 },
  uEmoFogScale: { value: 1 },
  /** Centre (world) and radius of the local warmth (radius 0: none), its soft edge, its light, fill and saturation. */
  uEmoBubble: { value: new THREE.Vector4(0, 0, 0, 0) },
  uEmoBubbleSoft: { value: 5 },
  uEmoBubbleKey: { value: new THREE.Color(1, 1, 1) },
  uEmoBubbleAmbient: { value: new THREE.Color(1, 1, 1) },
  uEmoBubbleSat: { value: 1 },
};

/**
 * The toon light of the era alone, without the chapter's emotional look (see EmotionalVisualSystem): what the data
 * charts' own surfaces (`digital: false`) are lit with, so a chapter's mood never changes how a chart is drawn.
 */
export const ART_ERA = {
  uToonShadowTint: { value: new THREE.Color('#9fb3e4') },
  uToonLevels: { value: new THREE.Vector3(0.32, 0.64, 1.0) },
  uToonEdges: { value: new THREE.Vector3(0.47, 0.66, 0.05) },
  uToonRim: { value: 0.14 },
  uLampColor: { value: new THREE.Color('#ffd49a') },
};

/** Keep the era's toon light for the data charts (call before the chapter's look changes ART). */
export function keepEraLight(): void {
  ART_ERA.uToonShadowTint.value.copy(ART.uToonShadowTint.value);
  ART_ERA.uToonLevels.value.copy(ART.uToonLevels.value);
  ART_ERA.uToonEdges.value.copy(ART.uToonEdges.value);
  ART_ERA.uToonRim.value = ART.uToonRim.value;
  ART_ERA.uLampColor.value.copy(ART.uLampColor.value);
}

/**
 * A gust blowing right now (0..1), by who raises it: the wind that loosens the yard's clothesline, the breeze in the
 * photograph of that yard. The strongest moves the grass, the crowns and the washing (ArtDirector).
 */
export const WIND = { rope: 0, prelude: 0 };

const NOISE = /* glsl */ `
float artHash( vec3 p ) {
  p = fract( p * 0.3183099 + vec3( 0.71, 0.113, 0.419 ) );
  p *= 17.0;
  return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) );
}
float artNoise( vec3 x ) {
  vec3 i = floor( x );
  vec3 f = fract( x );
  f = f * f * ( 3.0 - 2.0 * f );
  float a = artHash( i );
  float b = artHash( i + vec3( 1.0, 0.0, 0.0 ) );
  float c = artHash( i + vec3( 0.0, 1.0, 0.0 ) );
  float d = artHash( i + vec3( 1.0, 1.0, 0.0 ) );
  float e = artHash( i + vec3( 0.0, 0.0, 1.0 ) );
  float g = artHash( i + vec3( 1.0, 0.0, 1.0 ) );
  float h = artHash( i + vec3( 0.0, 1.0, 1.0 ) );
  float k = artHash( i + vec3( 1.0, 1.0, 1.0 ) );
  return mix( mix( mix( a, b, f.x ), mix( c, d, f.x ), f.y ), mix( mix( e, g, f.x ), mix( h, k, f.x ), f.y ), f.z );
}
`;

const WIND_PARS = /* glsl */ `
uniform float uTime;
uniform vec2 uWindBearing;
uniform vec4 uWindSpin;
uniform float uWindStrength;
uniform vec3 uPusher;
uniform float uPushRadius;
// The wind on the ground at a point of the planet: a fixed bearing (east along the road's spiral, north toward the
// end of the road), the same wherever the player stands.
vec3 artWindDir( vec3 up ) {
  vec3 east = vec3( up.z, 0.0, -up.x );
  float l = length( east );
  if ( l < 1e-4 ) return vec3( 0.0 );
  east /= l;
  return normalize( east * uWindBearing.x + cross( up, east ) * uWindBearing.y );
}
// Gusts travel east across the meadow, the noise turning about the planet's axis: 0 calm .. 1 strong.
float artGust( vec3 p ) {
  vec3 p1 = vec3( p.x * uWindSpin.x - p.z * uWindSpin.y, p.y, p.x * uWindSpin.y + p.z * uWindSpin.x );
  vec3 p2 = vec3( p.x * uWindSpin.z - p.z * uWindSpin.w, p.y, p.x * uWindSpin.w + p.z * uWindSpin.z );
  float g = artNoise( p1 * 0.12 ) * 0.7 + artNoise( p2 * 0.41 ) * 0.3;
  return smoothstep( 0.3, 0.8, g );
}
`;

const VERTEX_WORLD = /* glsl */ `
{
  vec4 artP = vec4( transformed, 1.0 );
  #ifdef USE_BATCHING
    artP = batchingMatrix * artP;
  #endif
  #ifdef USE_INSTANCING
    artP = instanceMatrix * artP;
  #endif
  vArtWorld = ( modelMatrix * artP ).xyz;
}
`;

const FRAGMENT_PARS = /* glsl */ `
uniform float uToonMapBias;
uniform vec3 uToonShadowTint;
uniform vec3 uToonLevels;
uniform vec3 uToonEdges;
uniform float uToonBrush;
uniform float uToonRim;
uniform vec3 uToonRimColor;
uniform float uFigureLook;
uniform vec2 uToonRanges[ ${ART_RANGES} ];
uniform vec2 uMeadowRanges[ ${ART_RANGES} ];
uniform vec4 uLamps[ ${ART_LAMPS} ];
uniform int uLampCount;
uniform vec3 uLampColor;
uniform float uDigitalTime;
uniform float uDigital;
uniform vec3 uDigitalOrigin;
uniform float uDigitalRadius;
uniform mat3 uDigitalBasis;
uniform vec3 uDigitalColor;
uniform vec3 uEmoKey;
uniform vec3 uEmoAmbient;
uniform float uEmoAmbientFloor;
uniform float uEmoContact;
uniform float uEmoGround;
uniform vec3 uEmoFogColor;
uniform float uEmoFogAmount;
uniform float uEmoFogScale;
uniform vec4 uEmoBubble;
uniform float uEmoBubbleSoft;
uniform vec3 uEmoBubbleKey;
uniform vec3 uEmoBubbleAmbient;
uniform float uEmoBubbleSat;
varying vec3 vArtWorld;
float toonShadow = 1.0;
float toonWeight = 1.0;
/** Inside the local warmth (0..1) and the main light's colour here (see EMOTION_SURFACE). */
float emoBubble = 0.0;
vec3 emoKey = vec3( 1.0 );
${NOISE}
float artRangeWeight( vec2 r, float s ) {
  if ( r.x > r.y ) return 0.0;
  return smoothstep( r.x - 5.0, r.x, s ) * ( 1.0 - smoothstep( r.y, r.y + 5.0, s ) );
}
float artRoadWeight( float s ) {
  float w = 0.0;
  for ( int i = 0; i < ${ART_RANGES}; i++ ) w = max( w, artRangeWeight( uToonRanges[ i ], s ) );
  return w;
}
float artMeadowWeight( float s ) {
  float w = 0.0;
  for ( int i = 0; i < ${ART_RANGES}; i++ ) w = max( w, artRangeWeight( uMeadowRanges[ i ], s ) );
  return w;
}
`;

/** Replaces the physical direct light: banded diffuse, no specular; `toonWeight` < 1 blends back to the standard model. */
const TOON_DIRECT = /* glsl */ `
void RE_Direct_Toon( const in IncidentLight sourceLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
  IncidentLight directLight = sourceLight;
  #ifdef ART_EMOTION
    directLight.color *= emoKey;
  #endif
  float shade = toonShadow;
  toonShadow = 1.0;
  if ( toonWeight < 0.999 ) {
    vec3 diffuse0 = reflectedLight.directDiffuse;
    vec3 specular0 = reflectedLight.directSpecular;
    IncidentLight shaded = directLight;
    shaded.color *= shade;
    RE_Direct_Physical( shaded, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
    reflectedLight.directDiffuse = mix( diffuse0, reflectedLight.directDiffuse, 1.0 - toonWeight );
    reflectedLight.directSpecular = mix( specular0, reflectedLight.directSpecular, 1.0 - toonWeight );
  }
  if ( toonWeight > 0.001 ) {
    float ndl = dot( geometryNormal, directLight.direction );
    float brush = ( artNoise( vArtWorld * 1.9 ) * 0.62 + artNoise( vArtWorld * 6.1 ) * 0.38 - 0.5 ) * uToonBrush;
    float soft = uToonEdges.z;
    vec3 levels = uToonLevels;
    #ifdef ART_FIGURE
      // people: hardly any brush on a face, wide soft steps over its planes, the shade side lifted toward the middle
      brush *= mix( 1.0, 0.25, uFigureLook );
      soft = mix( soft, max( soft, 0.11 ), uFigureLook );
      levels.x = mix( levels.x, mix( levels.x, levels.y, 0.18 ), uFigureLook );
    #endif
    float halfLambert = ndl * 0.5 + 0.5 + brush;
    float sunlit = smoothstep( 0.3, 0.7, shade + brush * 1.5 );
    float x = min( halfLambert, mix( uToonEdges.x - 2.5 * soft, 2.0, sunlit ) );
    float b1 = smoothstep( uToonEdges.x - soft, uToonEdges.x + soft, x );
    float b2 = smoothstep( uToonEdges.y - soft, uToonEdges.y + soft, x );
    float level = mix( levels.x, mix( levels.y, levels.z, b2 ), b1 );
    vec3 tint = mix( uToonShadowTint, vec3( 1.0 ), b1 );
    reflectedLight.directDiffuse += toonWeight * level * tint * directLight.color * BRDF_Lambert( material.diffuseColor );
  }
}
#undef RE_Direct
#define RE_Direct RE_Direct_Toon
`;

/**
 * Street lamps shine straight down from their heads in a wide cone. The pool of light is brightest under the lamp
 * and fades smoothly into the night between the poles (no hard rings across the road), and lights everything it
 * touches; overlapping pools never add up to a glare.
 */
const LAMP_LIGHT = /* glsl */ `
if ( uLampCount > 0 ) {
  float artLampBrush = ( artNoise( vArtWorld * 1.7 ) - 0.5 ) * 0.04;
  float artLampSum = 0.0;
  #ifdef ART_EMOTION
    float artLampSoftSum = 0.0;
  #endif
  for ( int i = 0; i < uLampCount; i++ ) {
    // (the lamps of a chapter's mood, marked by a negative strength, light the scene's surfaces, not the charts)
    #ifndef ART_EMOTION
      if ( uLamps[ i ].w < 0.0 ) continue;
    #endif
    vec3 artToLamp = uLamps[ i ].xyz - vArtWorld;
    float artLampD = length( artToLamp );
    vec3 artLampDir = artToLamp / max( artLampD, 0.001 );
    float artCone = smoothstep( 0.25, 0.9, dot( artLampDir, normalize( uLamps[ i ].xyz ) ) );
    float artFall = 1.0 - clamp( artLampD / 11.0, 0.0, 1.0 );
    float artPool = artCone * artFall * artFall;
    float artBand = smoothstep( 0.0, 0.5, artPool + artLampBrush * step( 0.004, artPool ) );
    vec3 artLampV = normalize( ( viewMatrix * vec4( artLampDir, 0.0 ) ).xyz );
    float artWrap = saturate( dot( geometryNormal, artLampV ) * 0.55 + 0.45 );
    #ifdef ART_EMOTION
      if ( uLamps[ i ].w > 0.0 ) {
        float artSoftFall = 1.0 - smoothstep( 1.5, 13.0, artLampD );
        artLampSoftSum += uLamps[ i ].w * artCone * artSoftFall * artSoftFall * artWrap;
      } else {
        artLampSum += abs( uLamps[ i ].w ) * artBand * artWrap;
      }
    #else
      artLampSum += abs( uLamps[ i ].w ) * artBand * artWrap;
    #endif
  }
  reflectedLight.directDiffuse += uLampColor * ( 1.0 - exp( -artLampSum * 1.4 ) ) * 3.0 * BRDF_Lambert( material.diffuseColor );
  #ifdef ART_EMOTION
    reflectedLight.directDiffuse += uLampColor * ( 1.0 - exp( -artLampSoftSum * 1.6 ) ) * 4.2 * BRDF_Lambert( material.diffuseColor );
  #endif
}
`;

/**
 * Digitized: behind the scan front the surface turns into its digital twin, flat bands of the scene's light in
 * the scan colour with a fine grid (25 cm, along the room's own axes) and a slow line climbing the walls.
 */
const DIGITIZE = /* glsl */ `
if ( uDigital > 0.001 ) {
  vec3 dRel = vArtWorld - uDigitalOrigin;
  float dDist = length( dRel );
  vec3 dLocal = dRel * uDigitalBasis;
  float dBehind = 1.0 - smoothstep( uDigitalRadius - 0.9, uDigitalRadius, dDist );
  float dFront = exp( -pow( ( dDist - uDigitalRadius ) * 2.4, 2.0 ) ) * step( 0.05, uDigitalRadius );
  vec3 dCell = dLocal * 4.0;
  vec3 dLine = abs( fract( dCell - 0.5 ) - 0.5 ) / max( fwidth( dCell ), vec3( 1e-4 ) );
  // Lines only run along a surface: the axis it faces draws none (a wall tilted by the planet keeps clean squares).
  vec3 dFacing = abs( inverseTransformDirection( normal, viewMatrix ) * uDigitalBasis );
  dLine += smoothstep( 0.45, 0.8, dFacing ) * 8.0;
  float dGrid = 1.0 - clamp( min( min( dLine.x, dLine.y ), dLine.z ), 0.0, 1.0 );
  float dLum = dot( outgoingLight, vec3( 0.299, 0.587, 0.114 ) );
  float dBand = floor( clamp( dLum, 0.0, 1.0 ) * 5.0 + 0.5 ) / 5.0;
  vec3 dColor = uDigitalColor * ( 0.06 + dBand * 0.62 ) + uDigitalColor * dGrid * 0.8;
  dColor += uDigitalColor * smoothstep( 0.93, 1.0, fract( dLocal.y * 0.7 - uDigitalTime * 0.3 ) ) * 0.3;
  outgoingLight = mix( outgoingLight, dColor, dBehind * uDigital * 0.9 );
  outgoingLight += uDigitalColor * dFront * uDigital * 1.3;
}
`;

/**
 * The chapter's mood on the surface, before it is lit: inside the local warmth the colours come back to life (a
 * saturation of their own) and the main light takes the warmth's colour.
 */
const EMOTION_SURFACE = /* glsl */ `
#ifdef ART_EMOTION
{
  if ( uEmoBubble.w > 0.0 ) emoBubble = 1.0 - smoothstep( uEmoBubble.w - uEmoBubbleSoft, uEmoBubble.w, distance( vArtWorld, uEmoBubble.xyz ) );
  float emoLuma = dot( diffuseColor.rgb, vec3( 0.299, 0.587, 0.114 ) );
  diffuseColor.rgb = max( mix( vec3( emoLuma ), diffuseColor.rgb, mix( 1.0, uEmoBubbleSat, emoBubble ) ), 0.0 );
  emoKey = mix( uEmoKey, uEmoBubbleKey, emoBubble );
}
#endif
`;

/**
 * After the lights: the fill takes the mood's colour and strength (low fill, deep shadows), and the foot of walls and
 * things darkens where the ground is near (a contact shadow without a pass of its own: vertical faces within half a
 * metre of the ground).
 */
const EMOTION_LIGHT = /* glsl */ `
#ifdef ART_EMOTION
{
  vec3 emoUp = normalize( vArtWorld );
  float emoH = length( vArtWorld ) - uEmoGround;
  vec3 emoN = inverseTransformDirection( normal, viewMatrix );
  float emoWall = 1.0 - smoothstep( 0.5, 0.85, abs( dot( emoN, emoUp ) ) );
  float emoAO = 1.0 - uEmoContact * emoWall * ( 1.0 - smoothstep( 0.02, 0.55, emoH ) );
  #ifdef ART_FIGURE
    // (a person's legs are no wall: only a little of the contact darkening)
    emoAO = mix( emoAO, 1.0 - 0.35 * ( 1.0 - emoAO ), uFigureLook );
  #endif
  vec3 emoFill = mix( uEmoAmbient, uEmoBubbleAmbient, emoBubble );
  reflectedLight.indirectDiffuse *= emoFill * emoAO;
  reflectedLight.indirectDiffuse += emoFill * uEmoAmbientFloor * mix( 0.35, 1.0, saturate( dot( emoN, emoUp ) ) ) * emoAO * BRDF_Lambert( material.diffuseColor );
  #ifdef ART_FIGURE
    // a little fill of their own: faces and dark cloth keep their shape in the deepest shade
    reflectedLight.indirectDiffuse *= 1.0 + 0.12 * uFigureLook;
    reflectedLight.indirectDiffuse += emoFill * 0.15 * uFigureLook * BRDF_Lambert( material.diffuseColor );
  #endif
  reflectedLight.directDiffuse *= mix( 1.0, emoAO, 0.45 );
}
#endif
`;

/** The scene's fog with the mood's air: its colour mixed in, nearer or farther (the fog of the data figures is not). */
const EMOTION_FOG = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth / ( uEmoFogScale * uEmoFogScale ) );
  #else
    float fogFactor = smoothstep( fogNear * uEmoFogScale, fogFar * uEmoFogScale, vFogDepth );
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, mix( fogColor, uEmoFogColor, uEmoFogAmount * ( 1.0 - 0.7 * emoBubble ) ), fogFactor );
#endif
`;

/**
 * Grass blades, flowers and leaf cards mark the frame's alpha (0.92): the screen filter draws no outline on them (a
 * meadow outlined blade by blade is noise). Text lowers the alpha further and the data figures are marked 0.75 (see
 * ScreenFilter): those keep their own look.
 */
const NO_OUTLINE = /* glsl */ `
gl_FragColor.a = 0.92;
`;

const TOON_RIM = /* glsl */ `
{
  float artFacing = saturate( dot( normal, normalize( vViewPosition ) ) );
  #ifdef ART_FIGURE
    // people: a cooler, slightly stronger edge light, which also finds the edges of dark cloth and hair
    vec3 artRimCol = mix( uToonRimColor, mix( uToonRimColor, vec3( 0.8, 0.88, 1.0 ), 0.3 ), uFigureLook );
    float artRimK = mix( 1.0, 1.45, uFigureLook );
    float artRimP = mix( 3.0, 2.6, uFigureLook );
    vec3 artAlbedo = mix( diffuseColor.rgb, max( diffuseColor.rgb, vec3( 0.1 ) ), uFigureLook );
    totalEmissiveRadiance += toonWeight * uToonRim * artRimK * pow( 1.0 - artFacing, artRimP ) * artRimCol * artAlbedo;
  #else
    totalEmissiveRadiance += toonWeight * uToonRim * pow( 1.0 - artFacing, 3.0 ) * uToonRimColor * diffuseColor.rgb;
  #endif
}
`;

/** Back faces of grass blades and leaf cards keep the outward normal instead of the flipped one. */
const UNFLIP_NORMAL = /* glsl */ `
#ifdef DOUBLE_SIDED
  normal *= faceDirection;
#endif
`;

let lightsBegin: string | null = null;

/** The standard light loop, except the directional shadow is handed to the toon ramp instead of dimming the light. */
function toonLightsBegin(): string {
  lightsBegin ??= THREE.ShaderChunk.lights_fragment_begin.replace(
    'directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap',
    'toonShadow = ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap',
  );
  return lightsBegin;
}

export interface ToonPatch {
  rim?: boolean;
  /** false: the surface stays as it is when a memory turns digital, and through the chapters' moods (data charts). */
  digital?: boolean;
  /** GLSL expression (fragment) choosing toon (1) or standard (0) light, e.g. by road arc length. */
  weight?: string;
  /** Grass and leaf cards: no outline drawn on them (see NO_OUTLINE). */
  noOutline?: boolean;
  /** The people (V11): their own light (see ART.uFigureLook). */
  figure?: boolean;
}

/** The colour map, sampled with the shared mip bias (the people's painted faces and clothes, ART_FIGURE, at their own
 * sharpness: their texture is what they look like). */
const MAP_BIASED = THREE.ShaderChunk.map_fragment.replace(
  'texture2D( map, vMapUv )',
  'texture2D( map, vMapUv,\n#ifdef ART_FIGURE\n0.0\n#else\nuToonMapBias\n#endif\n)',
);

/** Turn a MeshStandardMaterial shader into the toon model. Safe to combine with other onBeforeCompile edits. */
export function patchToon(shader: THREE.WebGLProgramParametersWithUniforms, opts: ToonPatch = {}): void {
  Object.assign(shader.uniforms, ART);
  // (the charts keep the era's light, see ART_ERA)
  if (opts.digital === false) Object.assign(shader.uniforms, ART_ERA);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\nvarying vec3 vArtWorld;\n${NOISE}\n${WIND_PARS}`)
    .replace('#include <project_vertex>', `#include <project_vertex>\n${VERTEX_WORLD}`);
  shader.fragmentShader = (opts.digital === false ? '' : '#define ART_EMOTION\n') + (opts.figure ? '#define ART_FIGURE\n' : '') + shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
    .replace('#include <map_fragment>', MAP_BIASED)
    .replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>\n${TOON_DIRECT}`)
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${opts.rim === false ? '' : TOON_RIM}`)
    .replace('#include <lights_physical_fragment>', `${EMOTION_SURFACE}\n#include <lights_physical_fragment>`)
    .replace('#include <lights_fragment_begin>', `${opts.weight ? `toonWeight = ${opts.weight};` : ''}\n${toonLightsBegin()}\n${LAMP_LIGHT}`)
    .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${EMOTION_LIGHT}`)
    .replace('#include <opaque_fragment>', `${opts.digital === false ? '' : DIGITIZE}\n#include <opaque_fragment>${opts.noOutline ? NO_OUTLINE : ''}`)
    .replace('#include <fog_fragment>', opts.digital === false ? '#include <fog_fragment>' : EMOTION_FOG);
}

/**
 * The mood's air on a plain lit surface (the planet's land between the chapters), so the far land and the chapters'
 * ground fade into the same air.
 */
export function patchEmotionFog(shader: THREE.WebGLProgramParametersWithUniforms): void {
  shader.uniforms.uEmoFogColor = ART.uEmoFogColor;
  shader.uniforms.uEmoFogAmount = ART.uEmoFogAmount;
  shader.uniforms.uEmoFogScale = ART.uEmoFogScale;
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\nuniform vec3 uEmoFogColor;\nuniform float uEmoFogAmount;\nuniform float uEmoFogScale;\nconst float emoBubble = 0.0;')
    .replace('#include <fog_fragment>', EMOTION_FOG);
}

/** Per-material sway strength (1 for trees; plants a few decimetres tall need far more to move visibly). */
const SWAY_PARS = /* glsl */ `
uniform float uSwayAmp;
`;

/** Crowns (and the trunks holding them) lean with the gusts; leaves flutter on top. Height is the object-space y. */
const SWAY = /* glsl */ `
{
  mat4 artModel = modelMatrix;
  #ifdef USE_INSTANCING
    artModel = modelMatrix * instanceMatrix;
  #endif
  vec3 artRoot = ( artModel * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
  vec3 artUp = normalize( artRoot );
  vec3 artWd = artWindDir( artUp );
  float artG = artGust( artRoot );
  float artHgt = max( position.y, 0.0 );
  float artSlow = sin( uTime * 1.1 + dot( artRoot, vec3( 0.31, 0.23, 0.37 ) ) ) * 0.5 + 0.5;
  vec3 artOff = artWd * uWindStrength * uSwayAmp * artHgt * artHgt * 0.0085 * ( 0.45 + 1.7 * artG + 0.45 * artSlow );
  #ifdef ART_FLUTTER
    float artFl = sin( uTime * 3.7 + dot( position, vec3( 4.3, 3.1, 5.7 ) ) ) * ( 0.02 + 0.045 * artG ) * smoothstep( 0.5, 2.2, artHgt );
    artOff += normalize( mat3( artModel ) * normal ) * artFl;
  #endif
  transformed += inverse( mat3( artModel ) ) * artOff;
}
`;

const CLOTH_PARS = /* glsl */ `
uniform float uHangTop;
uniform float uClothWind;
`;

/**
 * Washing on a line (front toward model +z, pinned along its top edge): the further below that edge a point hangs, the
 * more it moves. It stirs a little in any air; in a gust it blows out in one direction, ripples and snaps.
 */
const CLOTH = /* glsl */ `
{
  vec3 artRoot = ( modelMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
  float artPhase = dot( artRoot, vec3( 1.3, 0.7, 1.1 ) );
  float artDrop = max( uHangTop - position.y, 0.0 );
  float artRate = 1.0 + 1.6 * uClothWind;
  float artGustNow = artGust( artRoot ) * 0.5 + 0.5;
  float artRip = sin( uTime * 3.1 * artRate + position.x * 6.0 + position.y * 4.0 + artPhase )
    + 0.5 * sin( uTime * 5.3 * artRate - position.x * 11.0 + position.y * 3.0 + artPhase * 1.7 );
  float artAmp = 0.015 + 0.02 * artGustNow + 0.07 * uClothWind;
  transformed.z += artDrop * ( artAmp * artRip + 0.15 * uClothWind );
  transformed.x += artDrop * ( 0.01 + 0.035 * uClothWind ) * sin( uTime * 2.3 * artRate + position.y * 5.0 + artPhase * 0.6 );
}
`;

/**
 * Props are built flat but stand on a small round planet: every vertex drops by its distance from the prop's origin
 * (along the ground) squared over 2R, so a wide hall or a long wall meets the curved ground at its corners instead of
 * floating there. Meshes whose origin is the planet centre (ground, road) are left alone.
 */
const PLANET_BEND_PARS = /* glsl */ `
uniform float uPlanetRadius;
`;

const PLANET_BEND = /* glsl */ `
{
  mat4 bendModel = modelMatrix;
  #ifdef USE_INSTANCING
    bendModel = modelMatrix * instanceMatrix;
  #endif
  vec3 bendRoot = ( bendModel * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
  if ( dot( bendRoot, bendRoot ) > 1.0 ) {
    vec3 bendUp = normalize( bendRoot );
    vec3 bendRel = ( bendModel * vec4( transformed, 1.0 ) ).xyz - bendRoot;
    vec3 bendFlat = bendRel - bendUp * dot( bendRel, bendUp );
    // (a prop on a road lifted well off the ground bends to the sphere it stands on)
    float bendR = length( bendRoot );
    float bendDrop = dot( bendFlat, bendFlat ) / ( 2.0 * ( bendR > uPlanetRadius + 4.0 ? bendR : uPlanetRadius ) );
    transformed -= inverse( mat3( bendModel ) ) * ( bendUp * bendDrop );
  }
}
`;

/** Add the planet bend to a shader whose vertex stage has the standard begin_vertex chunk (props and their shadows). */
export function patchPlanetBend(shader: THREE.WebGLProgramParametersWithUniforms): void {
  shader.uniforms.uPlanetRadius = ART.uPlanetRadius;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${PLANET_BEND_PARS}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\n${PLANET_BEND}`);
}

const bentDepth = new WeakMap<THREE.Material, THREE.MeshDepthMaterial>();

/** The shadow-pass material of a bent prop material: casts its shadow from the same bent shape. */
export function bentDepthMaterial(source: THREE.Material): THREE.MeshDepthMaterial {
  let depth = bentDepth.get(source);
  if (!depth) {
    depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    depth.onBeforeCompile = patchPlanetBend;
    depth.customProgramCacheKey = () => 'planet-bend-depth';
    bentDepth.set(source, depth);
    source.addEventListener('dispose', () => {
      depth!.dispose();
      bentDepth.delete(source);
    });
  }
  return depth;
}

const swayDepth = new WeakMap<THREE.Material, THREE.MeshDepthMaterial>();

/**
 * The shadow-pass material of a swaying crown: the shadow map holds the crown where it is drawn this frame. (A still
 * shadow under a moving crown slides across its own surface: bands of self-shadow crawl over the leaves.)
 */
export function swayDepthMaterial(source: ToonMaterial): THREE.MeshDepthMaterial {
  let depth = swayDepth.get(source);
  if (!depth) {
    const flutter = source.flutter;
    const bend = source.bend;
    const cloth = source.cloth;
    depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    depth.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, ART);
      shader.uniforms.uSwayAmp = source.swayAmp;
      shader.uniforms.uHangTop = source.hangTop;
      if (bend) patchPlanetBend(shader);
      shader.vertexShader = (flutter ? '#define ART_FLUTTER\n' : '') + shader.vertexShader
        .replace('#include <common>', `#include <common>\n${NOISE}\n${WIND_PARS}\n${SWAY_PARS}\n${CLOTH_PARS}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n${cloth ? CLOTH : SWAY}`);
    };
    depth.customProgramCacheKey = () => `sway-depth|${flutter ? 1 : 0}|${bend ? 1 : 0}|${cloth ? 1 : 0}`;
    swayDepth.set(source, depth);
    source.addEventListener('dispose', () => {
      depth!.dispose();
      swayDepth.delete(source);
    });
  }
  return depth;
}

/**
 * Shadows of bent props come from the bent shape too: a mesh drawn with a plain ToonMaterial falls back to its bent
 * depth material when nothing else is set (three.js reads `customDepthMaterial` for every shadow-casting mesh), and a
 * swaying one (crowns, trunks) to a depth material that sways with it.
 */
function installBentShadows(): void {
  type Holder = THREE.Mesh & { __customDepth?: THREE.Material };
  Object.defineProperty(THREE.Mesh.prototype, 'customDepthMaterial', {
    configurable: true,
    get(this: Holder): THREE.Material | undefined {
      if (this.__customDepth) return this.__customDepth;
      const m = this.material;
      if (Array.isArray(m) || !m || !(m as ToonMaterial).isToonMaterial) return undefined;
      const toon = m as ToonMaterial;
      // (Foliage cards are cut by their leaf texture's alpha: the plain depth pass keeps their own material.)
      if (toon.sway && !toon.alphaTest) return swayDepthMaterial(toon);
      if (Object.getPrototypeOf(m) !== ToonMaterial.prototype || !toon.bend) return undefined;
      return bentDepthMaterial(m);
    },
    set(this: Holder, value: THREE.Material | undefined) {
      this.__customDepth = value;
    },
  });
}

/**
 * Toon-shaded standard material. `sway` lets the geometry lean with the wind
 * by height (tree trunks, so they move with their crowns).
 */
export class ToonMaterial extends THREE.MeshStandardMaterial {
  readonly isToonMaterial = true;
  sway = false;
  /** Leaves also flutter on top of the sway (leaf textures of model kits). */
  flutter = false;
  /** Lit from both sides like a leaf card: back faces keep the outward normal. */
  card = false;
  /**
   * Bent down onto the planet around the mesh's own origin. Off for the boards and banners laid over a model: they are
   * lowered with the facade where they sit, and a box with only corner vertices would drop as a whole by the drop of
   * its corners (through the letters 2 mm in front of it).
   */
  bend = true;
  /** Turns into the glowing grid when a memory goes digital (off for the data charts, which keep their colours). */
  digital = true;
  readonly swayAmp = { value: 1 };
  /** A person's clothes, skin and face (V11): lit with the people's own light (see ART.uFigureLook). */
  figure = false;
  /** Washing on a line: moves like cloth pinned at its top (`hangTop`, in the model's own height) instead of like a tree. */
  cloth = false;
  readonly hangTop = { value: 0 };

  constructor(params: THREE.MeshStandardMaterialParameters & { sway?: boolean; flutter?: boolean; card?: boolean; swayAmp?: number; bend?: boolean } = {}) {
    const { sway, flutter, card, swayAmp, bend, ...rest } = params;
    super({ roughness: 1, metalness: 0, ...rest });
    this.sway = Boolean(sway || flutter);
    this.flutter = Boolean(flutter);
    this.card = Boolean(card);
    this.bend = bend !== false;
    if (swayAmp !== undefined) this.swayAmp.value = swayAmp;
  }

  override onBeforeCompile(shader: THREE.WebGLProgramParametersWithUniforms): void {
    // (leaf cards cut by their texture with alpha to coverage keep their alpha: it is their coverage)
    patchToon(shader, { digital: this.digital, noOutline: this.card && !this.alphaToCoverage, figure: this.figure });
    // Inserted first, so it runs after the sway below (each chunk goes right after begin_vertex).
    if (this.bend) patchPlanetBend(shader);
    if (this.sway) {
      shader.uniforms.uSwayAmp = this.swayAmp;
      shader.uniforms.uHangTop = this.hangTop;
      shader.vertexShader = (this.flutter ? '#define ART_FLUTTER\n' : '') + shader.vertexShader
        .replace('#include <common>', `#include <common>\n${SWAY_PARS}\n${CLOTH_PARS}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n${this.cloth ? CLOTH : SWAY}`);
    }
    if (this.card) shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>\n${UNFLIP_NORMAL}`);
  }

  override customProgramCacheKey(): string {
    return `toon|${this.sway ? 1 : 0}|${this.flutter ? 1 : 0}|${this.card ? 1 : 0}|${this.bend ? 1 : 0}|${this.digital ? 1 : 0}|${this.cloth ? 1 : 0}|${this.alphaToCoverage ? 1 : 0}|${this.figure ? 1 : 0}`;
  }

  override copy(source: ToonMaterial): this {
    super.copy(source);
    this.sway = source.sway;
    this.flutter = source.flutter;
    this.card = source.card;
    this.bend = source.bend !== false;
    this.digital = source.digital !== false;
    this.swayAmp.value = source.swayAmp?.value ?? 1;
    this.cloth = source.cloth === true;
    this.figure = source.figure === true;
    this.hangTop.value = source.hangTop?.value ?? 0;
    return this;
  }
}

installBentShadows();

const GRASS_VERTEX_PARS = /* glsl */ `
varying float vGrassT;
varying float vGrassRand;
#ifdef ART_ROOT_ATTR
  attribute vec3 aRoot;
#endif
`;

/** Grass is lit like the ground it covers (normal = surface up), so the meadow reads as one painted surface. */
const GRASS_NORMAL = /* glsl */ `
vec3 objectNormal = normalize( mix( vec3( 0.0, 1.0, 0.0 ), normal, 0.15 ) );
#ifdef USE_TANGENT
  vec3 objectTangent = vec3( tangent.xyz );
#endif
`;

/** Blades bend from the root (uv.y = 0) to the tip with gusts, and lean away from the player's feet. */
const GRASS_BEND = /* glsl */ `
{
  mat4 artModel = modelMatrix;
  #ifdef USE_INSTANCING
    artModel = modelMatrix * instanceMatrix;
  #endif
  #ifdef ART_ROOT_ATTR
    vec3 artRoot = ( artModel * vec4( aRoot, 1.0 ) ).xyz;
  #else
    vec3 artRoot = ( artModel * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
  #endif
  vec3 artUp = normalize( artRoot );
  vec3 artVert = ( artModel * vec4( transformed, 1.0 ) ).xyz;
  float artH = max( dot( artVert - artRoot, artUp ), 0.0 );
  float artRand = artHash( floor( artRoot * 9.0 ) + 0.5 );
  vec3 artWd = artWindDir( artUp );
  float artG = artGust( artRoot );
  float artFlutter = sin( uTime * ( 2.2 + artRand * 1.4 ) + artRand * 6.2831 + dot( artRoot, artWd ) * 1.1 );
  float artBend = uWindStrength * ( 0.14 + 0.7 * artG + 0.08 * artFlutter );
  vec3 artOff = artWd * artBend * artH * artH;
  vec3 artPd = artRoot - uPusher;
  artPd -= artUp * dot( artPd, artUp );
  float artPl = length( artPd );
  float artPush = 1.0 - smoothstep( 0.12, uPushRadius, artPl );
  artOff += ( artPl > 1e-3 ? artPd / artPl : artWd ) * artPush * 0.95 * artH;
  float artLean = length( artOff );
  artOff -= artUp * ( min( artLean * artLean / max( 2.0 * artH, 0.04 ), artH * 0.85 ) + artPush * 0.25 * artH );
  transformed += inverse( mat3( artModel ) ) * artOff;
  vGrassT = clamp( uv.y, 0.0, 1.0 );
  vGrassRand = artRand;
}
`;

const GRASS_FRAGMENT_PARS = /* glsl */ `
uniform vec3 uGrassRoot;
uniform vec3 uGrassTip;
uniform vec3 uGrassPatch;
varying float vGrassT;
varying float vGrassRand;
`;

const GRASS_COLOR = /* glsl */ `
{
  float t = vGrassT;
  vec3 g = mix( uGrassRoot, uGrassTip, smoothstep( 0.0, 1.0, pow( t, 0.8 ) ) );
  float pn = artNoise( vArtWorld * 0.09 ) * 0.65 + artNoise( vArtWorld * 0.33 ) * 0.35;
  g = mix( g * uGrassPatch, g, smoothstep( 0.3, 0.6, pn ) );
  g = mix( g, g * 1.12 + vec3( 0.025, 0.035, 0.0 ), smoothstep( 0.6, 0.85, pn ) * t );
  g *= 0.9 + 0.2 * vGrassRand;
  diffuseColor.rgb *= g;
}
`;

/** Flowers: the instance colour only tints petals (uv.x >= 2), never the stem. */
const FLOWER_COLOR_VERTEX = /* glsl */ `
#if defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR )
  vColor = vec3( 1.0 );
#endif
#ifdef USE_COLOR
  vColor *= color;
#endif
#ifdef USE_INSTANCING_COLOR
  vColor *= mix( vec3( 1.0 ), instanceColor, step( 1.5, uv.x ) );
#endif
`;

export interface GrassColors {
  root: string;
  tip: string;
  patch?: string;
}

/**
 * Wind-combed grass (instanced tufts, crop rows, flowers). uv.y runs from the
 * root (0) to the tip (1). `rootAttr` reads each tuft's root from an `aRoot`
 * attribute (merged, non-instanced geometry); `flower` colours by vertex
 * colour instead of the root-to-tip gradient.
 */
export class GrassMaterial extends ToonMaterial {
  readonly grassUniforms = {
    uGrassRoot: { value: new THREE.Color('#2f6a2e') },
    uGrassTip: { value: new THREE.Color('#b9e070') },
    uGrassPatch: { value: new THREE.Color('#7f9a74') },
  };
  rootAttr = false;
  flower = false;

  constructor(colors?: GrassColors, opts: { rootAttr?: boolean; flower?: boolean } = {}) {
    super({ side: THREE.DoubleSide, vertexColors: Boolean(opts.flower) });
    this.rootAttr = Boolean(opts.rootAttr);
    this.flower = Boolean(opts.flower);
    if (colors) this.setColors(colors);
  }

  setColors(colors: GrassColors): void {
    this.grassUniforms.uGrassRoot.value.set(colors.root);
    this.grassUniforms.uGrassTip.value.set(colors.tip);
    if (colors.patch) this.grassUniforms.uGrassPatch.value.set(colors.patch);
  }

  override onBeforeCompile(shader: THREE.WebGLProgramParametersWithUniforms): void {
    patchToon(shader, { rim: false, noOutline: true });
    Object.assign(shader.uniforms, this.grassUniforms);
    const defines = this.rootAttr ? '#define ART_ROOT_ATTR\n' : '';
    shader.vertexShader = defines + shader.vertexShader
      .replace('#include <common>', `#include <common>\n${GRASS_VERTEX_PARS}`)
      .replace('#include <beginnormal_vertex>', GRASS_NORMAL)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${GRASS_BEND}`);
    if (this.flower) shader.vertexShader = shader.vertexShader.replace('#include <color_vertex>', FLOWER_COLOR_VERTEX);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${GRASS_FRAGMENT_PARS}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${this.flower ? 'diffuseColor.rgb *= 0.92 + 0.16 * vGrassRand;' : GRASS_COLOR}`)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>\n${UNFLIP_NORMAL}`);
  }

  override customProgramCacheKey(): string {
    return `grass|${this.rootAttr ? 1 : 0}|${this.flower ? 1 : 0}`;
  }

  override copy(source: GrassMaterial): this {
    super.copy(source);
    this.rootAttr = source.rootAttr;
    this.flower = source.flower;
    for (const key of Object.keys(this.grassUniforms) as Array<keyof GrassMaterial['grassUniforms']>) {
      this.grassUniforms[key].value.copy(source.grassUniforms[key].value);
    }
    return this;
  }
}

/** Leaves glow a little when the sun shines through them toward the camera. */
const LEAF_GLOW = /* glsl */ `
#if NUM_DIR_LIGHTS > 0
{
  float artBack = saturate( dot( -normalize( vViewPosition ), directionalLights[ 0 ].direction ) );
  totalEmissiveRadiance += diffuseColor.rgb * directionalLights[ 0 ].color * pow( artBack, 3.0 ) * 0.09;
}
#endif
`;

/**
 * Foliage: alpha-cut leaf-cluster cards whose normals point out of the crown,
 * so the whole crown takes soft, volumetric toon light; it sways like the trunk.
 */
export class FoliageMaterial extends ToonMaterial {
  constructor(params: THREE.MeshStandardMaterialParameters = {}) {
    super({ ...params, sway: true });
    this.side = THREE.DoubleSide;
    this.vertexColors = true;
    this.alphaTest = 0.42;
    this.alphaToCoverage = true;
    this.map = artTexture('leaf');
  }

  override onBeforeCompile(shader: THREE.WebGLProgramParametersWithUniforms): void {
    patchToon(shader);
    shader.uniforms.uSwayAmp = this.swayAmp;
    shader.vertexShader = '#define ART_FLUTTER\n' + shader.vertexShader
      .replace('#include <common>', `#include <common>\n${SWAY_PARS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${SWAY}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>\n${UNFLIP_NORMAL}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${LEAF_GLOW}`);
  }

  override customProgramCacheKey(): string {
    return 'foliage';
  }
}

const WATER_VERTEX = /* glsl */ `
attribute float aRadial;
uniform float uPlanetRadius;
varying float vWaterEdge;
varying vec2 vWaterUv;
`;

const WATER_FRAGMENT_PARS = /* glsl */ `
uniform float uTime;
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform vec3 uWaterShallow;
uniform vec3 uWaterFoam;
uniform float uWaterReflect;
uniform float uWaterRipple;
varying float vWaterEdge;
varying vec2 vWaterUv;
float waterFoam = 0.0;
`;

const WATER_COLOR = /* glsl */ `
{
  float edge = clamp( vWaterEdge, 0.0, 1.0 );
  vec2 p = vWaterUv;
  float depth = 1.0 - smoothstep( 0.05, 0.92, edge );
  vec3 c = mix( uWaterShallow, diffuseColor.rgb, depth );
  float r1 = artNoise( vec3( p * 1.3, uTime * 0.32 ) );
  float r2 = artNoise( vec3( p * 3.1 + 7.0, uTime * 0.55 ) );
  float ripple = smoothstep( 0.6, 0.68, r1 * 0.55 + r2 * 0.45 ) * uWaterRipple;
  c = mix( c, mix( c, uWaterFoam, 0.4 ), ripple * ( 0.35 + 0.45 * depth ) );
  float fn = artNoise( vec3( p * 3.6, uTime * 0.6 ) );
  waterFoam = smoothstep( 0.8 + fn * 0.1, 0.92 + fn * 0.05, edge );
  c = mix( c, uWaterFoam, waterFoam );
  diffuseColor.rgb = c;
}
`;

const WATER_REFLECT = /* glsl */ `
{
  vec3 artV = normalize( vViewPosition );
  float fres = pow( 1.0 - saturate( dot( normal, artV ) ), 2.5 );
  vec2 p = vWaterUv;
  float cloud = smoothstep( 0.52, 0.8, artNoise( vec3( p * 0.38 + vec2( uTime * 0.04, uTime * 0.015 ), 2.7 ) ) );
  vec3 sky = mix( uSkyTop, uSkyHorizon, 0.35 + 0.45 * fres );
  sky = mix( sky, vec3( 1.0 ), cloud * 0.7 );
  totalEmissiveRadiance += sky * ( 0.14 + 0.5 * fres ) * ( 1.0 - waterFoam ) * uWaterReflect;
  #if NUM_DIR_LIGHTS > 0
    vec3 artR = reflect( -artV, normal );
    float glint = pow( saturate( dot( artR, directionalLights[ 0 ].direction ) ), 90.0 );
    totalEmissiveRadiance += directionalLights[ 0 ].color * glint * 0.5 * ( 1.0 - waterFoam );
  #endif
}
`;

export interface WaterLook {
  shallow: string;
  foam: string;
  reflect?: number;
  ripple?: number;
}

/**
 * Stylized water on a flat blob (`aRadial`: 0 centre → 1 shore): shallow rim,
 * drifting ripples, a foam line, the sky and passing clouds mirrored by a
 * fresnel term, and a sun glint. The surface bends with the planet.
 */
export class WaterMaterial extends ToonMaterial {
  readonly waterUniforms = {
    uWaterShallow: { value: new THREE.Color('#79c3d8') },
    uWaterFoam: { value: new THREE.Color('#f2fbff') },
    uWaterReflect: { value: 1 },
    uWaterRipple: { value: 1 },
  };

  constructor(params: THREE.MeshStandardMaterialParameters = {}, look?: WaterLook) {
    super(params);
    if (look) {
      this.waterUniforms.uWaterShallow.value.set(look.shallow);
      this.waterUniforms.uWaterFoam.value.set(look.foam);
      this.waterUniforms.uWaterReflect.value = look.reflect ?? 1;
      this.waterUniforms.uWaterRipple.value = look.ripple ?? 1;
    }
  }

  override onBeforeCompile(shader: THREE.WebGLProgramParametersWithUniforms): void {
    patchToon(shader, { rim: false });
    Object.assign(shader.uniforms, this.waterUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${WATER_VERTEX}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vWaterEdge = aRadial;
vWaterUv = position.xz;
transformed.y -= dot( transformed.xz, transformed.xz ) / ( 2.0 * uPlanetRadius );`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${WATER_FRAGMENT_PARS}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${WATER_COLOR}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${WATER_REFLECT}`);
  }

  override customProgramCacheKey(): string {
    return 'water';
  }

  override copy(source: WaterMaterial): this {
    super.copy(source);
    this.waterUniforms.uWaterShallow.value.copy(source.waterUniforms.uWaterShallow.value);
    this.waterUniforms.uWaterFoam.value.copy(source.waterUniforms.uWaterFoam.value);
    this.waterUniforms.uWaterReflect.value = source.waterUniforms.uWaterReflect.value;
    this.waterUniforms.uWaterRipple.value = source.waterUniforms.uWaterRipple.value;
    return this;
  }
}

const GROUND_COLOR = /* glsl */ `
{
  float n1 = artNoise( vArtWorld * 0.11 );
  float n2 = artNoise( vArtWorld * 0.42 );
  float n3 = artNoise( vArtWorld * 1.6 );
  vec3 c = mix( uGroundA, uGroundB, smoothstep( 0.32, 0.68, n1 * 0.7 + n2 * 0.3 ) );
  c = mix( c, uGroundC, smoothstep( 0.6, 0.82, n2 * 0.5 + n3 * 0.5 ) * 0.55 );
  // Packed earth of a yard: swept dust in two tones, darker where feet have worn it.
  vec3 earth = uGroundBare * ( 0.88 + 0.12 * smoothstep( 0.3, 0.7, n2 ) + 0.06 * n3 );
  float earthEdge = smoothstep( 0.0, 1.0, vBare + ( n3 - 0.5 ) * 0.5 * vBare * ( 1.0 - vBare ) * 4.0 );
  c = mix( c, earth, earthEdge );
  diffuseColor.rgb *= c;
}
`;

/** Painted ground under the grass: broad patches of two greens with lighter strokes. */
export class GroundMaterial extends ToonMaterial {
  readonly groundUniforms = {
    uGroundA: { value: new THREE.Color('#3f7a35') },
    uGroundB: { value: new THREE.Color('#5f9a43') },
    uGroundC: { value: new THREE.Color('#8fbf5a') },
    uGroundBare: { value: new THREE.Color('#b39873') },
  };

  constructor(params: THREE.MeshStandardMaterialParameters = {}, colors?: readonly string[], bare?: string) {
    super(params);
    if (colors?.[0]) this.groundUniforms.uGroundA.value.set(colors[0]);
    if (colors?.[1]) this.groundUniforms.uGroundB.value.set(colors[1]);
    if (colors?.[2]) this.groundUniforms.uGroundC.value.set(colors[2]);
    if (bare) this.groundUniforms.uGroundBare.value.set(bare);
  }

  override onBeforeCompile(shader: THREE.WebGLProgramParametersWithUniforms): void {
    patchToon(shader, { rim: false });
    Object.assign(shader.uniforms, this.groundUniforms);
    // aBare: 0..1 packed earth (yards), written per vertex by the node ground.
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aBare;\nvarying float vBare;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBare = aBare;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uGroundA;\nuniform vec3 uGroundB;\nuniform vec3 uGroundC;\nuniform vec3 uGroundBare;\nvarying float vBare;')
      .replace('#include <color_fragment>', `#include <color_fragment>\n${GROUND_COLOR}`);
  }

  override customProgramCacheKey(): string {
    return 'ground';
  }

  override copy(source: GroundMaterial): this {
    super.copy(source);
    this.groundUniforms.uGroundA.value.copy(source.groundUniforms.uGroundA.value);
    this.groundUniforms.uGroundB.value.copy(source.groundUniforms.uGroundB.value);
    this.groundUniforms.uGroundC.value.copy(source.groundUniforms.uGroundC.value);
    this.groundUniforms.uGroundBare.value.copy(source.groundUniforms.uGroundBare.value);
    return this;
  }
}

/** Build-time density of grass, flowers and background trees (1 = full; quality settings lower it). */
export const ART_QUALITY = { density: 1 };
