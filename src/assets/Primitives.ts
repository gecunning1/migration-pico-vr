import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/*
 * Procedural placeholder geometry. Everything in the prototype is built from
 * these shapes (per the graybox plan); final GLB art can replace any asset via
 * the registry without touching gameplay code.
 */

const geometryCache = new Map<string, THREE.BufferGeometry>();

function num(size: readonly number[] | undefined, i: number, fallback: number): number {
  const v = size?.[i];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function buildingGeometry(w: number, h: number, d: number): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(w, h, d);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  const bay = 2.3;
  const floor = 2.7;
  for (let i = 0; i < pos.count; i++) {
    const nx = nrm.getX(i);
    const ny = nrm.getY(i);
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    if (Math.abs(ny) > 0.5) {
      uv.setXY(i, 0.02, 0.02);
      continue;
    }
    const along = Math.abs(nx) > 0.5 ? z : x;
    const span = Math.abs(nx) > 0.5 ? d : w;
    const bays = Math.max(1, Math.round(span / bay));
    const floors = Math.max(1, Math.round(h / floor));
    uv.setXY(i, ((along + span / 2) / span) * bays, ((y + h / 2) / h) * floors);
  }
  uv.needsUpdate = true;
  return geo;
}

function roofGeometry(w: number, h: number, d: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-d / 2, 0);
  shape.lineTo(d / 2, 0);
  shape.lineTo(0, h);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: w, bevelEnabled: false });
  geo.rotateY(Math.PI / 2);
  geo.translate(-w / 2, -h / 2, 0);
  return geo;
}

/** A steamed bun: flattened dome with pleats twisting toward a pinched top. */
function baoziGeometry(r: number, h: number, segments: number): THREE.BufferGeometry {
  const profile: THREE.Vector2[] = [new THREE.Vector2(0.0001, 0), new THREE.Vector2(r * 0.96, 0), new THREE.Vector2(r, h * 0.07)];
  const steps = 14;
  for (let i = 1; i <= steps; i++) {
    const t = 0.08 + (i / steps) * 0.85;
    const angle = t * Math.PI * 0.5;
    profile.push(new THREE.Vector2(Math.max(0.0001, r * Math.pow(Math.cos(angle), 0.8)), h * 0.9 * Math.sin(angle)));
  }
  profile.push(new THREE.Vector2(r * 0.09, h * 0.95), new THREE.Vector2(0.0001, h));
  const geo = new THREE.LatheGeometry(profile, segments);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const pleats = 14;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const t = y / h;
    const theta = Math.atan2(z, x);
    const fold = Math.sin(theta * pleats + t * 3.2) * Math.pow(Math.max(0, (t - 0.32) / 0.68), 1.4);
    const k = 1 + fold * 0.07;
    const knot = t > 0.9 ? 1 + 0.18 * Math.sin(theta * 5) * (t - 0.9) * 10 : 1;
    pos.setXYZ(i, x * k * knot, y + Math.max(0, fold) * h * 0.035, z * k * knot);
  }
  geo.computeVertexNormals();
  geo.translate(0, -h / 2, 0);
  return geo;
}

function bowlGeometry(r: number, h: number, segments: number): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    pts.push(new THREE.Vector2(r * (0.45 + 0.55 * Math.sin(t * Math.PI * 0.5)), h * t));
  }
  for (let i = 10; i >= 0; i--) {
    const t = i / 10;
    pts.push(new THREE.Vector2(r * 0.9 * (0.4 + 0.6 * Math.sin(t * Math.PI * 0.5)), h * 0.15 + h * 0.8 * t));
  }
  const geo = new THREE.LatheGeometry(pts, segments);
  geo.translate(0, -h / 2, 0);
  return geo;
}

/** A simple standing figure (body + head) used for data crowds and passers-by. */
function personGeometry(height: number): THREE.BufferGeometry {
  const s = height / 1.15;
  const body = new THREE.CapsuleGeometry(0.21 * s, 0.42 * s, 4, 10);
  body.translate(0, 0.42 * s, 0);
  const head = new THREE.SphereGeometry(0.17 * s, 14, 10);
  head.translate(0, 0.98 * s, 0);
  const merged = mergeGeometries([body.toNonIndexed(), head.toNonIndexed()]);
  body.dispose();
  head.dispose();
  merged.translate(0, -height / 2, 0);
  return merged;
}

/**
 * A direction sign's arrow board (V27): the shaft and the head one flat piece, pointing along -z, its thickness
 * across x, centred on the shaft's middle. `size`: [shaft length, board height, thickness, head length, head height];
 * the back end is cut square, the corners and the tip chamfered a little and the edges bevelled (a stamped and
 * painted metal board, not a box with a cone stuck on). `rim` > 0 gives the outline only: the same shape less the same
 * shape inset by `rim`, the raised border round the board's face.
 */
function arrowBoardGeometry(size: readonly number[] | undefined, rim: number): THREE.BufferGeometry {
  const len = num(size, 0, 1);
  const h = num(size, 1, 0.34);
  const t = num(size, 2, 0.06);
  const headLen = num(size, 3, 0.34);
  const headH = num(size, 4, h * 1.7);
  const k = Math.min(h, headH) * 0.07;
  // In the shape's plane: u along the board toward the tip (-z once laid), v up; counter-clockwise.
  const back = -len / 2;
  const neck = len / 2;
  const tip = len / 2 + headLen;
  const ho = headH / 2;
  const hh = h / 2;
  // (a unit step along the head's lower edge, from its barb toward the tip; the upper edge mirrors it)
  const sl = Math.hypot(headLen, ho);
  const a = headLen / sl;
  const b = ho / sl;
  const pts: Array<[number, number]> = [
    [back + k, -hh], [neck, -hh],
    [neck, -ho + k], [neck + k * a, -ho + k * b],
    [tip - k * a, -k * b], [tip - k * a, k * b],
    [neck + k * a, ho - k * b], [neck, ho - k],
    [neck, hh], [back + k, hh], [back, hh - k], [back, -hh + k],
  ];
  const outline = pts.map(([u, v]) => new THREE.Vector2(u, v));
  // (the border wraps the board's edge: its outside a little beyond the board's, so no two faces lie in one place;
  // its inside follows the arrow with sharp corners: moved in by the border's width, the little chamfers would turn
  // inside out)
  const sharp = ([[back, -hh], [neck, -hh], [neck, -ho], [tip, 0], [neck, ho], [neck, hh], [back, hh]] as Array<[number, number]>).map(([u, v]) => new THREE.Vector2(u, v));
  const shape = new THREE.Shape(rim > 0 ? insetPolygon(outline, -0.003) : outline);
  if (rim > 0) shape.holes.push(new THREE.Path(insetPolygon(sharp, rim)));
  const bevel = Math.min(t * 0.18, 0.008);
  const geo = new THREE.ExtrudeGeometry(shape, { depth: t, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1 });
  // Extruded along +z: centre it on its thickness, lay the thickness across x and the arrow along -z.
  geo.translate(0, 0, -t / 2);
  geo.rotateY(Math.PI / 2);
  return geo;
}

/** A counter-clockwise polygon moved in by `r` (each edge offset inward, neighbours met at the mitre). */
function insetPolygon(pts: readonly THREE.Vector2[], r: number): THREE.Vector2[] {
  const n = pts.length;
  return pts.map((p, i) => {
    const a = pts[(i + n - 1) % n]!;
    const b = pts[(i + 1) % n]!;
    const d1 = new THREE.Vector2().subVectors(p, a).normalize();
    const d2 = new THREE.Vector2().subVectors(b, p).normalize();
    // (inside is on the left of a counter-clockwise edge)
    const n1 = new THREE.Vector2(-d1.y, d1.x);
    const n2 = new THREE.Vector2(-d2.y, d2.x);
    const m = n1.clone().add(n2).multiplyScalar(r / Math.max(0.2, 1 + n1.dot(n2)));
    return p.clone().add(m);
  });
}

export function getShapeGeometry(shape: string, size: readonly number[] | undefined, segments?: number, open?: boolean): THREE.BufferGeometry {
  const key = `${shape}|${(size ?? []).join(',')}|${segments ?? ''}|${open ? 1 : 0}`;
  const hit = geometryCache.get(key);
  if (hit) return hit;
  let geo: THREE.BufferGeometry;
  const seg = segments ?? 16;
  switch (shape) {
    case 'box':
      geo = new THREE.BoxGeometry(num(size, 0, 1), num(size, 1, 1), num(size, 2, 1));
      break;
    case 'slab': {
      // a big flat piece (a quay apron, the sea): divided every 1.5 m so it bends down onto the planet with the ground
      const w = num(size, 0, 10);
      const d = num(size, 2, 10);
      geo = new THREE.BoxGeometry(w, num(size, 1, 0.02), d, Math.max(1, Math.ceil(w / 1.5)), 1, Math.max(1, Math.ceil(d / 1.5)));
      break;
    }
    case 'roadSlab':
      geo = new THREE.BoxGeometry(num(size, 0, 3.1), num(size, 1, 0.025), num(size, 2, 10), 2, 1, segments ?? 40);
      break;
    case 'building':
      geo = buildingGeometry(num(size, 0, 4), num(size, 1, 6), num(size, 2, 4));
      break;
    case 'cylinder': {
      const hasTop = (size?.length ?? 0) >= 3;
      const rTop = num(size, 0, 0.5);
      const rBottom = hasTop ? num(size, 1, rTop) : rTop;
      const h = hasTop ? num(size, 2, 1) : num(size, 1, 1);
      geo = new THREE.CylinderGeometry(rTop, rBottom, h, segments ?? 20, 1, Boolean(open));
      break;
    }
    case 'cone':
      geo = new THREE.ConeGeometry(num(size, 0, 0.5), num(size, 1, 1), segments ?? 12);
      break;
    case 'sphere':
      geo = new THREE.SphereGeometry(num(size, 0, 0.5), segments ?? 20, Math.max(8, Math.round((segments ?? 20) * 0.66)));
      break;
    case 'ico':
      geo = new THREE.IcosahedronGeometry(num(size, 0, 0.5), segments ?? 0);
      break;
    case 'dodeca':
      geo = new THREE.DodecahedronGeometry(num(size, 0, 0.5), 0);
      break;
    case 'roof':
      geo = roofGeometry(num(size, 0, 4), num(size, 1, 1.4), num(size, 2, 4));
      break;
    case 'baozi':
      geo = baoziGeometry(num(size, 0, 0.12), num(size, 1, 0.12), segments ?? 40);
      break;
    case 'bowl':
      geo = bowlGeometry(num(size, 0, 0.14), num(size, 1, 0.08), segments ?? 24);
      break;
    case 'torus':
      geo = new THREE.TorusGeometry(num(size, 0, 0.5), num(size, 1, 0.05), 8, segments ?? 24);
      geo.rotateX(Math.PI / 2);
      break;
    case 'capsule':
      geo = new THREE.CapsuleGeometry(num(size, 0, 0.3), num(size, 1, 1), 4, segments ?? 10);
      break;
    case 'person':
      geo = personGeometry(num(size, 0, 1.15));
      break;
    case 'arrowBoard':
      geo = arrowBoardGeometry(size, 0);
      break;
    case 'arrowRim':
      // (the board's raised border: `size` as arrowBoard, then the border's width)
      geo = arrowBoardGeometry(size, num(size, 5, 0.03));
      break;
    case 'disc':
      geo = new THREE.CircleGeometry(num(size, 0, 0.5), segments ?? 24);
      geo.rotateX(-Math.PI / 2);
      break;
    case 'plane':
      geo = new THREE.PlaneGeometry(num(size, 0, 1), num(size, 1, 1));
      geo.rotateX(-Math.PI / 2);
      break;
    case 'label':
      geo = new THREE.PlaneGeometry(1, 1);
      break;
    default:
      geo = new THREE.BoxGeometry(num(size, 0, 1), num(size, 1, 1), num(size, 2, 1));
      break;
  }
  if (!geo.getAttribute('normal')) geo.computeVertexNormals();
  geo.computeBoundingSphere();
  geometryCache.set(key, geo);
  return geo;
}

let windowTexture: THREE.CanvasTexture | null = null;

/** Shared tiling facade texture: warm wall with a window per bay/floor. Tinted by the material colour. */
export function getWindowTexture(): THREE.CanvasTexture {
  if (windowTexture) return windowTexture;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = '#e9e4dc';
  ctx.fillRect(0, 118, 128, 10);
  ctx.fillStyle = '#5d6c80';
  ctx.fillRect(30, 34, 68, 62);
  ctx.fillStyle = '#8fa4bd';
  ctx.fillRect(34, 38, 28, 54);
  ctx.fillStyle = '#7b90aa';
  ctx.fillRect(66, 38, 28, 54);
  ctx.fillStyle = '#f2eee8';
  ctx.fillRect(26, 96, 76, 6);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  windowTexture = tex;
  return tex;
}

/** A small seeded random for painted textures (the same picture every load). */
function painter(seed: number): () => number {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return ((x >>> 0) % 100000) / 100000;
  };
}

/** A peony with layered petals (a quilt cover's pattern). */
function peony(g: CanvasRenderingContext2D, x: number, y: number, r: number, rnd: () => number, colours: string[]): void {
  for (let layer = 0; layer < 4; layer++) {
    const rr = r * (1 - layer * 0.22);
    const petals = 7 + layer;
    g.fillStyle = colours[Math.min(layer, colours.length - 1)]!;
    for (let i = 0; i < petals; i++) {
      const a = (i / petals) * Math.PI * 2 + layer * 0.4 + rnd() * 0.3;
      g.beginPath();
      g.ellipse(x + Math.cos(a) * rr * 0.45, y + Math.sin(a) * rr * 0.45, rr * 0.55, rr * 0.38, a, 0, Math.PI * 2);
      g.fill();
    }
  }
  g.fillStyle = '#f3c24e';
  g.beginPath();
  g.arc(x, y, r * 0.16, 0, Math.PI * 2);
  g.fill();
}

const painted = new Map<string, THREE.CanvasTexture>();

/**
 * Painted textures for composite parts (`map` on a part): a red satin quilt cover with peonies and its white
 * cotton edge, the layered edge of a folded quilt, and an old courtyard gate's planks with worn red paint and
 * iron studs.
 */
function paintedTexture(name: string): THREE.CanvasTexture | null {
  const hit = painted.get(name);
  if (hit) return hit;
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d');
  if (!g) return null;
  const rnd = painter(name.length * 7919 + name.charCodeAt(0));
  if (name === 'quiltFace') {
    canvas.width = 512;
    canvas.height = 384;
    const sat = g.createLinearGradient(0, 0, 512, 384);
    sat.addColorStop(0, '#9c1521');
    sat.addColorStop(0.5, '#bd2534');
    sat.addColorStop(1, '#8e121d');
    g.fillStyle = sat;
    g.fillRect(0, 0, 512, 384);
    // Satin sheen: soft diagonal bands.
    for (let i = -6; i < 14; i++) {
      g.fillStyle = `rgba(255,214,214,${0.03 + rnd() * 0.04})`;
      g.beginPath();
      g.moveTo(i * 48, 0);
      g.lineTo(i * 48 + 24, 0);
      g.lineTo(i * 48 - 160, 384);
      g.lineTo(i * 48 - 184, 384);
      g.fill();
    }
    // Leaves under the flowers, then the peonies, then small gold sprigs.
    const flowers: Array<[number, number, number]> = [[128, 112, 62], [372, 96, 54], [250, 230, 70], [96, 290, 50], [410, 286, 58]];
    for (const [x, y, r] of flowers) {
      for (let i = 0; i < 6; i++) {
        const a = rnd() * Math.PI * 2;
        g.fillStyle = i % 2 ? '#2f6b45' : '#3f8452';
        g.beginPath();
        g.ellipse(x + Math.cos(a) * r * 0.95, y + Math.sin(a) * r * 0.95, r * 0.5, r * 0.2, a, 0, Math.PI * 2);
        g.fill();
      }
    }
    for (const [x, y, r] of flowers) peony(g, x, y, r, rnd, ['#e9798b', '#d94f68', '#f2aab5', '#f8d2d7']);
    g.fillStyle = '#e8b64a';
    for (let i = 0; i < 70; i++) {
      g.beginPath();
      g.arc(rnd() * 512, rnd() * 384, 1.5 + rnd() * 2, 0, Math.PI * 2);
      g.fill();
    }
    // The white cotton of the cover showing round the satin.
    g.strokeStyle = '#efe7d6';
    g.lineWidth = 34;
    g.strokeRect(0, 0, 512, 384);
    g.strokeStyle = 'rgba(120,90,70,0.25)';
    g.lineWidth = 2;
    g.strokeRect(17, 17, 478, 350);
  } else if (name === 'quiltFold') {
    // A folded quilt seen from the side: red satin and white cotton in layers, softly rounded.
    canvas.width = 128;
    canvas.height = 128;
    const layers = 6;
    for (let i = 0; i < layers; i++) {
      const y0 = (i / layers) * 128;
      const h = 128 / layers;
      const grad = g.createLinearGradient(0, y0, 0, y0 + h);
      const base = i % 2 === 0 ? ['#a81d29', '#d13a45', '#9a1a25'] : ['#d9cfbb', '#f1eadb', '#cfc4ae'];
      grad.addColorStop(0, base[0]!);
      grad.addColorStop(0.5, base[1]!);
      grad.addColorStop(1, base[2]!);
      g.fillStyle = grad;
      g.fillRect(0, y0, 128, h);
    }
  } else if (name === 'woodGate') {
    // An old gate leaf: four planks, red paint worn down to grey wood, two battens, rows of iron studs.
    canvas.width = 256;
    canvas.height = 512;
    g.fillStyle = '#6f2f24';
    g.fillRect(0, 0, 256, 512);
    for (let p = 0; p < 4; p++) {
      const x0 = p * 64;
      const tone = 0.85 + rnd() * 0.25;
      g.fillStyle = `rgb(${Math.round(122 * tone)},${Math.round(50 * tone)},${Math.round(38 * tone)})`;
      g.fillRect(x0 + 2, 0, 60, 512);
      // Grain.
      for (let i = 0; i < 14; i++) {
        g.strokeStyle = `rgba(40,16,10,${0.12 + rnd() * 0.18})`;
        g.lineWidth = 1 + rnd() * 1.5;
        g.beginPath();
        const gx = x0 + 6 + rnd() * 52;
        g.moveTo(gx, 0);
        g.bezierCurveTo(gx + (rnd() - 0.5) * 10, 170, gx + (rnd() - 0.5) * 10, 340, gx + (rnd() - 0.5) * 8, 512);
        g.stroke();
      }
      // Paint worn through to the grey wood.
      for (let i = 0; i < 5; i++) {
        g.fillStyle = `rgba(150,136,116,${0.45 + rnd() * 0.4})`;
        g.beginPath();
        g.ellipse(x0 + 10 + rnd() * 44, rnd() * 512, 4 + rnd() * 10, 8 + rnd() * 30, 0, 0, Math.PI * 2);
        g.fill();
      }
      g.fillStyle = 'rgba(25,10,6,0.6)';
      g.fillRect(x0, 0, 2, 512);
    }
    for (const y of [70, 430]) {
      g.fillStyle = '#5c261c';
      g.fillRect(0, y - 14, 256, 28);
      g.fillStyle = 'rgba(255,220,200,0.08)';
      g.fillRect(0, y - 14, 256, 4);
      for (let i = 0; i < 7; i++) {
        g.fillStyle = '#2a2420';
        g.beginPath();
        g.arc(20 + i * 36, y, 5.5, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = 'rgba(200,190,170,0.35)';
        g.beginPath();
        g.arc(18.5 + i * 36, y - 1.5, 2, 0, Math.PI * 2);
        g.fill();
      }
    }
  } else {
    return null;
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  painted.set(name, tex);
  return tex;
}

export interface MaterialSpec {
  color?: string;
  emissive?: string;
  emissiveIntensity?: number;
  roughness?: number;
  metalness?: number;
  opacity?: number;
  flat?: boolean;
  map?: string;
}

const materialCache = new Map<string, THREE.MeshStandardMaterial>();

export function getMaterial(spec: MaterialSpec): THREE.MeshStandardMaterial {
  const key = JSON.stringify([spec.color, spec.emissive, spec.emissiveIntensity, spec.roughness, spec.metalness, spec.opacity, spec.flat, spec.map]);
  const hit = materialCache.get(key);
  if (hit) return hit;
  const opacity = spec.opacity ?? 1;
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(spec.color ?? '#dddddd'),
    roughness: spec.roughness ?? 0.85,
    metalness: spec.metalness ?? 0,
    flatShading: spec.flat ?? false,
    transparent: opacity < 1,
    opacity,
  });
  if (spec.emissive) {
    mat.emissive = new THREE.Color(spec.emissive);
    mat.emissiveIntensity = spec.emissiveIntensity ?? 1;
  }
  if (spec.map === 'windows') mat.map = getWindowTexture();
  else if (spec.map) mat.map = paintedTexture(spec.map);
  materialCache.set(key, mat);
  return mat;
}

export function disposeSharedResources(): void {
  for (const geo of geometryCache.values()) geo.dispose();
  geometryCache.clear();
  for (const mat of materialCache.values()) mat.dispose();
  materialCache.clear();
  windowTexture?.dispose();
  windowTexture = null;
  for (const tex of painted.values()) tex.dispose();
  painted.clear();
}
