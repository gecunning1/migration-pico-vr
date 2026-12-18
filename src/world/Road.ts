import * as THREE from 'three';
import { patchToon } from '../art/ArtShaders';
import type { PlanetPath } from '../player/PlanetPath';

export interface RoadSample {
  width: number;
  color: THREE.Color;
  styleA: number;
  styleB: number;
  styleMix: number;
  /** 0..1 where the road crosses packed earth (a yard): its edges do not fray into grass there. */
  bare?: number;
}

/**
 * A stretch of road drawn that is not walked (V15.1): at a branch road's fork, the main road going straight on from
 * where the branch leaves it to where the branch comes back. It is laid along `path` (the spiral as it runs without
 * its branch roads) from σ0 to σ1, a few millimetres under the road proper where the two meet, and counts for the
 * road's shader (what is laid ahead, what fades behind) as the road just before `s1`, where the branch rejoins it.
 */
export interface RoadSpur {
  path: PlanetPath;
  sigma0: number;
  sigma1: number;
  /** Arc lengths on the road where the branch leaves it (at σ0) and comes back (at σ1). */
  s0: number;
  s1: number;
  /** Its look along it (t 0 at σ0 … 1 at σ1). */
  sample: (t: number) => RoadSample;
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _up = new THREE.Vector3();

/**
 * Where two segments of a road's edge cross (seen from above, on the plane touching the planet at `a0`): the point,
 * or null.
 */
function crossing(a0: THREE.Vector3, a1: THREE.Vector3, b0: THREE.Vector3, b1: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 | null {
  _up.copy(a0).normalize();
  _e1.copy(a1).sub(a0);
  _e1.addScaledVector(_up, -_e1.dot(_up));
  const len = _e1.length();
  if (len < 1e-5) return null;
  _e1.divideScalar(len);
  _e2.crossVectors(_up, _e1);
  const bx0 = _a.copy(b0).sub(a0).dot(_e1);
  const by0 = _a.dot(_e2);
  const bx1 = _b.copy(b1).sub(a0).dot(_e1);
  const by1 = _b.dot(_e2);
  // (a runs along x from 0 to len; b must cross y = 0 inside it)
  if ((by0 > 0 && by1 > 0) || (by0 < 0 && by1 < 0) || by0 === by1) return null;
  const t = by0 / (by0 - by1);
  const x = bx0 + (bx1 - bx0) * t;
  if (x <= 0 || x >= len) return null;
  return out.copy(a0).addScaledVector(_e1, x);
}

/**
 * Where the road turns tighter than half its width (the sharp bends where a branch road leaves the spiral or comes
 * back to it), its inner edge loops back on itself and the ribbon folds over: two layers of road in one place, the
 * edge's stripes poking through in triangles. Every edge point inside such a loop is moved to where the edge crosses
 * itself, so the road fans round that corner instead (V15.2). `rows` of `across` vertices; `edge` / `half` the
 * columns of the side's edge and of the vertex half way in, `centre` the middle one. Returns the rows changed.
 */
function untangleSide(positions: Float32Array, rows: number, across: number, edge: number, half: number, centre: number): number[] {
  const at = (k: number, j: number, out: THREE.Vector3) => out.fromArray(positions, (k * across + j) * 3);
  const p0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const q0 = new THREE.Vector3();
  const q1 = new THREE.Vector3();
  const hit = new THREE.Vector3();
  const changed: number[] = [];
  // (a loop of a sharp bend is a few metres of road; further along, edges are other stretches of the road)
  const window = 40;
  for (let k = 0; k < rows - 3; k++) {
    at(k, edge, p0);
    at(k + 1, edge, p1);
    let found = -1;
    for (let m = Math.min(rows - 2, k + window); m >= k + 2; m--) {
      at(m, edge, q0);
      if (q0.distanceToSquared(p0) > 400) continue;
      at(m + 1, edge, q1);
      if (crossing(p0, p1, q0, q1, hit)) {
        found = m;
        break;
      }
    }
    if (found < 0) continue;
    for (let i = k + 1; i <= found; i++) {
      // the corner, at the edge's own height
      const r = at(i, edge, q0).length();
      q0.copy(hit).setLength(r).toArray(positions, (i * across + edge) * 3);
      // the vertex half way in, between the middle of the road and the corner
      const rh = at(i, half, q1).length();
      at(i, centre, p1).add(q0).setLength(rh).toArray(positions, (i * across + half) * 3);
      changed.push(i);
    }
    k = found;
  }
  return changed;
}

const STYLE_GLSL = /* glsl */ `
uniform float uFadeS;
uniform float uAheadS;
uniform float uLifeS;
uniform float uLife;
uniform float uTime;
uniform vec3 uEdgeColor;
uniform vec3 uGlowColor;
uniform vec3 uArtRoadEdge;
varying float vS;
varying float vU;
varying float vX;
varying float vStyleA;
varying float vStyleB;
varying float vStyleMix;
varying float vBare;
varying float vCover;
float roadHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float thinLine(float v, float w) { return 1.0 - smoothstep(0.0, w, v); }

vec3 roadStyle(float style, vec3 base, float s, float u, float x) {
  float au = abs(u);
  if (style < 0.5) {
    // 0 dirt: rutted, uneven, soft edges
    float n = roadHash(floor(vec2(s * 3.0, x * 3.0)));
    float n2 = roadHash(floor(vec2(s * 0.7, x * 0.9)) + 4.0);
    float ruts = (1.0 - smoothstep(0.0, 0.16, abs(au - 0.42))) * 0.16;
    vec3 c = base * (0.86 + 0.12 * n + 0.08 * n2) * (1.0 - ruts);
    return mix(c, base * 0.74, smoothstep(0.7, 1.0, au + (n2 - 0.5) * 0.2));
  } else if (style < 1.5) {
    // 1 cement: 4 m slabs with seams
    float seamS = thinLine(min(fract(s / 4.0), 1.0 - fract(s / 4.0)) * 4.0, 0.05);
    float seamX = thinLine(abs(x), 0.03);
    float n = roadHash(floor(vec2(s * 6.0, x * 6.0)));
    vec3 c = base * (0.95 + 0.06 * n);
    c = mix(c, base * 0.72, max(seamS, seamX) * 0.8);
    return mix(c, base * 0.85, smoothstep(0.88, 1.0, au));
  } else if (style < 2.5) {
    // 2 asphalt: dark, dashed centre line, edge lines
    float n = roadHash(floor(vec2(s * 10.0, x * 10.0)));
    vec3 c = base * (0.9 + 0.12 * n);
    float dash = step(0.5, fract(s / 3.0)) * thinLine(abs(x), 0.07);
    float edge = thinLine(abs(au - 0.9), 0.025);
    return mix(c, vec3(0.93, 0.92, 0.86), max(dash, edge) * 0.9);
  } else if (style < 3.5) {
    // 3 brick pavers (campus paths)
    float row = floor(s / 0.25);
    float off = mod(row, 2.0) * 0.25;
    float col = floor((x + off) / 0.5);
    float mortar = max(thinLine(min(fract(s / 0.25), 1.0 - fract(s / 0.25)) * 0.25, 0.018), thinLine(min(fract((x + off) / 0.5), 1.0 - fract((x + off) / 0.5)) * 0.5, 0.018));
    float j = roadHash(vec2(row, col));
    vec3 c = base * (0.86 + 0.2 * j);
    return mix(c, vec3(0.86, 0.83, 0.78), mortar);
  } else if (style < 4.5) {
    // 4 factory floor: concrete grid with hazard stripes at the edges
    float seam = max(thinLine(min(fract(s / 3.0), 1.0 - fract(s / 3.0)) * 3.0, 0.04), thinLine(abs(x), 0.03));
    float n = roadHash(floor(vec2(s * 5.0, x * 5.0)));
    vec3 c = base * (0.92 + 0.08 * n);
    c = mix(c, base * 0.7, seam * 0.7);
    float hazardZone = smoothstep(0.78, 0.8, au);
    float stripe = step(0.5, fract((s + x * 1.4) * 1.1));
    vec3 hazard = mix(vec3(0.16, 0.15, 0.14), vec3(0.95, 0.76, 0.18), stripe);
    return mix(c, hazard, hazardZone);
  } else if (style < 5.5) {
    // 5 platform / carriage floor: panels and a tactile yellow strip
    float seam = thinLine(min(fract(s / 1.2), 1.0 - fract(s / 1.2)) * 1.2, 0.025);
    vec3 c = base * (0.95 + 0.05 * roadHash(floor(vec2(s * 4.0, x * 4.0))));
    c = mix(c, base * 0.75, seam * 0.6);
    float strip = smoothstep(0.58, 0.6, u) * (1.0 - smoothstep(0.74, 0.76, u));
    float dots = step(0.55, length(fract(vec2(s, x) * 6.0) - 0.5) * 2.0);
    return mix(c, mix(vec3(0.96, 0.8, 0.22), vec3(0.88, 0.72, 0.18), dots), strip);
  } else if (style < 6.5) {
    // 6 polished floor tiles (corridors, halls)
    vec2 g = vec2(s, x) / 0.6;
    vec2 f = fract(g);
    float grout = thinLine(min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y)) * 0.6, 0.012);
    float check = mod(floor(g.x) + floor(g.y), 2.0);
    vec3 c = base * (0.96 + 0.05 * check);
    return mix(c, base * 0.68, grout * 0.85);
  } else if (style < 7.5) {
    // 7 wooden floor planks
    float plank = floor(x / 0.18);
    float joint = thinLine(min(fract(x / 0.18), 1.0 - fract(x / 0.18)) * 0.18, 0.008);
    float endJoint = thinLine(min(fract(s / 1.6 + roadHash(vec2(plank, 2.0))), 1.0 - fract(s / 1.6 + roadHash(vec2(plank, 2.0)))) * 1.6, 0.01);
    float grain = 0.5 + 0.5 * sin(s * 18.0 + roadHash(vec2(plank, 5.0)) * 40.0 + sin(s * 3.0) * 2.0);
    vec3 c = base * (0.86 + 0.12 * roadHash(vec2(plank, 9.0)) + 0.05 * grain);
    return mix(c, base * 0.62, max(joint, endJoint) * 0.8);
  }
  // 8 carpet: soft fine texture with faint stripes
  float n = roadHash(floor(vec2(s * 30.0, x * 30.0)));
  float stripes = 0.5 + 0.5 * sin(x * 9.0);
  return base * (0.93 + 0.05 * n + 0.03 * stripes);
}
`;

/** Inside the toon range (art nodes) the dirt is painted: soft patches, worn tracks, grit, and edges fraying into grass. */
const ART_DIRT = /* glsl */ `
{
  // Only a dirt road (style 0) is painted and frays into the meadow; campus bricks or cement stay as they are.
  float artDirt = mix( step( floor( vStyleA + 0.5 ), 0.5 ), step( floor( vStyleB + 0.5 ), 0.5 ), clamp( vStyleMix, 0.0, 1.0 ) );
  float artW = artMeadowWeight( vS ) * artDirt;
  if ( artW > 0.001 ) {
    float n1 = artNoise( vArtWorld * 0.45 );
    float n2 = artNoise( vArtWorld * 1.7 );
    float n3 = artNoise( vArtWorld * 5.3 );
    vec3 dirt = roadBase * ( 0.9 + 0.16 * n1 + 0.06 * n3 );
    float track = 1.0 - smoothstep( 0.06, 0.2, abs( abs( roadU ) - 0.42 ) + ( n2 - 0.5 ) * 0.08 );
    dirt *= 1.0 + 0.07 * track;
    float grit = step( 0.962, artHash( floor( vArtWorld * 11.0 ) ) );
    dirt = mix( dirt, roadBase * 1.2, grit * 0.55 );
    float edge = smoothstep( 0.68, 0.97, abs( roadU ) + ( n2 - 0.5 ) * 0.36 ) * ( 1.0 - vBare );
    vec3 fringe = mix( uArtRoadEdge * 0.8, uArtRoadEdge * 1.05, n3 );
    diffuseColor.rgb = mix( diffuseColor.rgb, mix( dirt, fringe, edge ), artW );
  }
}
`;

/**
 * The single one-way road ribbon. Each vertex carries two era materials and a
 * mix factor, so the surface changes continuously between story nodes. A
 * dissolve shader removes the road behind the player's progress. Where art
 * nodes are dressed, the road takes their toon light and painted dirt.
 */
export class Road {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private readonly uniforms = {
    uFadeS: { value: -100 },
    /** The road shows only so far ahead of the player's progress (the turns and branches still to come stay unbuilt). */
    uAheadS: { value: 1e9 },
    uTime: { value: 0 },
    uEdgeColor: { value: new THREE.Color('#c8b38c') },
    uGlowColor: { value: new THREE.Color('#ffd9a0') },
    /** The ending lights the road from its start up to this arc length (strength 0 = off). */
    uLifeS: { value: 0 },
    uLife: { value: 0 },
  };

  constructor(path: PlanetPath, sample: (s: number) => RoadSample, edgeColor: string, spurs: readonly RoadSpur[] = []) {
    this.uniforms.uEdgeColor.value.set(edgeColor);
    const step = 0.5;
    // Several vertices across, so wide roads follow the planet's curvature instead of sagging below the ground.
    const cols = 4;
    const across = cols + 1;
    const n = Math.floor(path.length / step) + 1;
    // (rows of the spurs after those of the road: each its own strip)
    const spurRows = spurs.map((sp) => Math.max(2, Math.ceil((sp.sigma1 - sp.sigma0) / step) + 1));
    const rows = n + spurRows.reduce((a, b) => a + b, 0);
    const positions = new Float32Array(rows * across * 3);
    const normals = new Float32Array(rows * across * 3);
    const colors = new Float32Array(rows * across * 3);
    const aS = new Float32Array(rows * across);
    const aU = new Float32Array(rows * across);
    const aX = new Float32Array(rows * across);
    const aStyle = new Float32Array(rows * across * 3);
    const aBare = new Float32Array(rows * across);
    const p = new THREE.Vector3();
    const row = (k: number, along: PlanetPath, at: number, s: number, h: number, r: RoadSample): void => {
      for (let j = 0; j < across; j++) {
        const u = -1 + (2 * j) / cols;
        const idx = k * across + j;
        const x = (u * r.width) / 2;
        along.localToWorld(at, x, h, p);
        positions[idx * 3] = p.x; positions[idx * 3 + 1] = p.y; positions[idx * 3 + 2] = p.z;
        p.normalize();
        normals[idx * 3] = p.x; normals[idx * 3 + 1] = p.y; normals[idx * 3 + 2] = p.z;
        colors[idx * 3] = r.color.r; colors[idx * 3 + 1] = r.color.g; colors[idx * 3 + 2] = r.color.b;
        aS[idx] = s;
        aU[idx] = u;
        aX[idx] = x;
        aStyle[idx * 3] = r.styleA;
        aStyle[idx * 3 + 1] = r.styleB;
        aStyle[idx * 3 + 2] = r.styleMix;
        aBare[idx] = r.bare ?? 0;
      }
    };
    for (let k = 0; k < n; k++) {
      const s = Math.min(k * step, path.length);
      row(k, path, s, s, 0.035, sample(s));
    }
    // (the sharp bends of the branch roads: no folds; round the corner the edge's stripes would fan out, so that side
    // has no edge there, `aCover` below, the two edges meeting at the corner)
    const fanned: Array<[number, number, number]> = [];
    for (const k of untangleSide(positions, n, across, 0, 1, 2)) fanned.push([k, 0, 1]);
    for (const k of untangleSide(positions, n, across, cols, cols - 1, 2)) fanned.push([k, cols, cols - 1]);
    for (const [k] of fanned) {
      for (let j = 0; j < across; j++) {
        const idx = (k * across + j) * 3;
        p.fromArray(positions, idx).normalize().toArray(normals, idx);
      }
    }
    // At a fork the branch road crosses the main road going straight on (the spur under it): its edge is no edge there
    // (V15.2: its stripes cut across the main road), so where a side of the road lies inside the spur, that side's
    // edge is not drawn (on a lifted deck it is a bridge's edge again). `aCover` is how far inside the spur's edge a
    // vertex lies (metres, OUTSIDE where it is not); the shader fades the edge out by fragment from 0.15 m in, so it
    // ends on the spur's own line, not in steps from row to row (they left slivers of stripes at the fork).
    const OUTSIDE = -10;
    const aCover = new Float32Array(rows * across).fill(OUTSIDE);
    for (const [k, edge, half] of fanned) aCover[k * across + edge] = aCover[k * across + half] = -OUTSIDE;
    for (const sp of spurs) {
      const k0 = Math.max(0, Math.floor((sp.s0 - 0.5) / step));
      const k1 = Math.min(n - 1, Math.ceil((sp.s1 + 0.5) / step));
      for (let k = k0; k <= k1; k++) {
        const s = Math.min(k * step, path.length);
        if (s > sp.s0 + 20 && s < sp.s1 - 20) continue;
        if (path.liftAt(s) > 0.3) continue;
        const hint = s < (sp.s0 + sp.s1) / 2 ? sp.sigma0 : sp.sigma1;
        for (const [edge, half] of [[0, 1], [cols, cols - 1]] as const) {
          for (const j of [edge, half]) {
            const local = sp.path.worldToLocal(p.fromArray(positions, (k * across + j) * 3), hint);
            if (local.s <= sp.sigma0 + 0.05 || local.s >= sp.sigma1 - 0.05) continue;
            const w = sp.sample((local.s - sp.sigma0) / (sp.sigma1 - sp.sigma0)).width / 2;
            aCover[k * across + j] = Math.max(aCover[k * across + j]!, w - Math.abs(local.x));
          }
        }
      }
    }
    // Where a branch road leaves the spiral or comes back to it, it turns about 150 degrees within 4 m, far tighter than
    // the road is wide: round that bend one edge folds and the other sweeps a fan, and their stripes were left as
    // slivers and wedges on the ground (V15.2). The edges break off there, as a road's edge lines do at a junction.
    for (const d of path.detours) {
      for (const [from, to] of [[d.s0 - 1, d.s0 + 4.5], [d.s1 - 4.5, d.s1 + 1]] as const) {
        for (let k = Math.max(0, Math.floor(from / step)); k <= Math.min(n - 1, Math.ceil(to / step)); k++) {
          if (path.liftAt(k * step) > 0.3) continue;
          for (const j of [0, 1, cols - 1, cols]) aCover[k * across + j] = -OUTSIDE;
        }
      }
    }
    const index: number[] = [];
    const strip = (first: number, count: number): void => {
      for (let k = first; k < first + count - 1; k++) {
        for (let j = 0; j < cols; j++) {
          const a = k * across + j;
          const b = a + across;
          index.push(a, a + 1, b, a + 1, b + 1, b);
        }
      }
    };
    strip(0, n);
    let first = n;
    spurs.forEach((sp, i) => {
      const count = spurRows[i]!;
      for (let k = 0; k < count; k++) {
        const t = k / (count - 1);
        const sigma = sp.sigma0 + (sp.sigma1 - sp.sigma0) * t;
        row(first + k, sp.path, sigma, sp.s1 - (sp.sigma1 - sigma), 0.03, sp.sample(t));
      }
      strip(first, count);
      first += count;
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aS', new THREE.BufferAttribute(aS, 1));
    geo.setAttribute('aU', new THREE.BufferAttribute(aU, 1));
    geo.setAttribute('aX', new THREE.BufferAttribute(aX, 1));
    geo.setAttribute('aStyle', new THREE.BufferAttribute(aStyle, 3));
    geo.setAttribute('aBare', new THREE.BufferAttribute(aBare, 1));
    geo.setAttribute('aCover', new THREE.BufferAttribute(aCover, 1));
    geo.setIndex(index);
    geo.computeBoundingSphere();

    const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
    material.onBeforeCompile = (shader) => {
      // Toon first, so the road keeps its own time uniform for the dissolve glow.
      patchToon(shader, { rim: false, weight: 'artRoadWeight( vS )' });
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
attribute float aS;
attribute float aU;
attribute float aX;
attribute vec3 aStyle;
attribute float aBare;
attribute float aCover;
varying float vBare;
varying float vCover;
varying float vS;
varying float vU;
varying float vX;
varying float vStyleA;
varying float vStyleB;
varying float vStyleMix;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
vS = aS; vU = aU; vX = aX; vStyleA = aStyle.x; vStyleB = aStyle.y; vStyleMix = aStyle.z; vBare = aBare; vCover = aCover;`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${STYLE_GLSL}`)
        .replace('#include <color_fragment>', `#include <color_fragment>
vec3 roadBase = diffuseColor.rgb;
// (across the road, drawn as its middle where it lies over the main road at a fork: no edge there)
float roadU = vU * (1.0 - smoothstep(0.15, 0.45, vCover));
vec3 styleA = roadStyle(floor(vStyleA + 0.5), roadBase, vS, roadU, vX);
vec3 styleB = roadStyle(floor(vStyleB + 0.5), roadBase, vS, roadU, vX);
diffuseColor.rgb = mix(styleA, styleB, clamp(vStyleMix, 0.0, 1.0));
${ART_DIRT}
float behind = uFadeS - vS;
float cutNoise = roadHash(floor(vec2(vS * 2.0, vU * 4.0)) + 3.1);
float cut = behind - cutNoise * 3.0;
if (cut > 0.0) discard;
if (vS - uAheadS - roadHash(floor(vec2(vS * 1.7, vU * 4.0)) + 9.3) * 4.0 > 0.0) discard;
float roadGlow = smoothstep(-1.6, 0.0, cut) * (0.6 + 0.4 * sin(uTime * 3.0 + vS * 2.0));
float lifeBehind = uLifeS - vS;
roadGlow += uLife * (1.0 - smoothstep(-2.0, 0.0, -lifeBehind)) * (0.55 + 1.6 * exp(-max(lifeBehind, 0.0) / 26.0));`)
        .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += uGlowColor * roadGlow * 1.3;');
    };
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.receiveShadow = true;
    this.mesh.name = 'road';
  }

  /** Road behind this arc length dissolves. */
  setFadeS(s: number): void {
    this.uniforms.uFadeS.value = s;
  }

  /** Road beyond this arc length is not laid yet (1e9: all of it, seen from space). */
  setAheadS(s: number): void {
    this.uniforms.uAheadS.value = s;
  }

  /** Light the road from its start up to arc length `s`; the newest stretch burns brightest. */
  setLife(s: number, strength: number): void {
    this.uniforms.uLifeS.value = s;
    this.uniforms.uLife.value = strength;
  }

  update(dt: number): void {
    this.uniforms.uTime.value += dt;
  }
}
