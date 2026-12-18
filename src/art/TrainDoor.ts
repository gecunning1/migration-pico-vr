import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ToonMaterial } from './ArtShaders';

/*
 * The end of a high-speed train car with its side door open, built to the measure of a CR400-type car: a white
 * body with a slight tumblehome and rounded roof shoulders, the red ribbon of the livery running along it, a
 * 0.96 m by 1.98 m doorway with rounded corners, a rubber seal around it and a deep reveal, a threshold plate with
 * a yellow edge and a deployed step bridging the gap to the platform, the door lamp, the outside door button, the
 * car number and the orange destination display; inside, the vestibule: anti-slip floor, a lit ceiling, stainless
 * grab bars beside the doorway, a gangway door at the end and a frosted glass door to the saloon with its screen.
 *
 * Local frame (as every prop): +X to the right of the road, +Y up, +Z back along the road. The model stands on the
 * track centre line; the platform is on its -X side. The door opening is centred on z = 0; the car end with its
 * gangway faces +Z. The door leaf (trainDoorLeafCR) is a separate prop that slides along the car's side.
 */

const HALF = 1.7; // half width of the body at the waist
const FLOOR = 0; // floor of the car, level with the platform
const SIDE_TOP = 2.25; // where the roof shoulder begins
const ROOF = 3.1; // roof height
const END = 1.1; // car end (gangway face), +Z
const TAIL = -2.7; // where the module runs into the next car body
const DOOR_W = 0.96;
const DOOR_H = 1.98;
const DOOR_R = 0.13;
const WALL = 0.15; // depth of the door reveal
const STRIPE: [number, number] = [0.9, 1.01];

/** A rounded rectangle path (centre cx, cy; width w, height h; corner radius r), counter-clockwise. */
function roundedRect(path: THREE.Path, cx: number, cy: number, w: number, h: number, r: number, clockwise = false): void {
  const x0 = cx - w / 2;
  const x1 = cx + w / 2;
  const y0 = cy - h / 2;
  const y1 = cy + h / 2;
  if (!clockwise) {
    path.moveTo(x0 + r, y0);
    path.lineTo(x1 - r, y0);
    path.quadraticCurveTo(x1, y0, x1, y0 + r);
    path.lineTo(x1, y1 - r);
    path.quadraticCurveTo(x1, y1, x1 - r, y1);
    path.lineTo(x0 + r, y1);
    path.quadraticCurveTo(x0, y1, x0, y1 - r);
    path.lineTo(x0, y0 + r);
    path.quadraticCurveTo(x0, y0, x0 + r, y0);
  } else {
    path.moveTo(x0 + r, y0);
    path.quadraticCurveTo(x0, y0, x0, y0 + r);
    path.lineTo(x0, y1 - r);
    path.quadraticCurveTo(x0, y1, x0 + r, y1);
    path.lineTo(x1 - r, y1);
    path.quadraticCurveTo(x1, y1, x1, y1 - r);
    path.lineTo(x1, y0 + r);
    path.quadraticCurveTo(x1, y0, x1 - r, y0);
    path.lineTo(x0 + r, y0);
  }
}

function roundedShape(cx: number, cy: number, w: number, h: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  roundedRect(s, cx, cy, w, h, r);
  return s;
}

/** A flat shape (drawn in u = z, v = y) laid on the car's platform side at x, facing -X. */
function onSide(shape: THREE.Shape, x: number, segments = 6): THREE.BufferGeometry {
  const geo = new THREE.ShapeGeometry(shape, segments);
  // Shape X -> +Z, shape Y -> Y, its +Z normal -> -X.
  geo.rotateY(-Math.PI / 2);
  geo.translate(x, 0, 0);
  return geo;
}

/** The inside of an opening: a band between two depths along the opening's outline (normals into the opening). */
function reveal(points: THREE.Vector2[], xOuter: number, xInner: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const nrm: number[] = [];
  const n = points.length;
  const cx = points.reduce((a, p) => a + p.x, 0) / n;
  const cy = points.reduce((a, p) => a + p.y, 0) / n;
  for (let i = 0; i < n; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % n]!;
    if (a.distanceTo(b) < 1e-5) continue;
    // Normal of this edge in the (z, y) plane, turned toward the middle of the opening.
    let nz = -(b.y - a.y);
    let ny = b.x - a.x;
    const len = Math.hypot(nz, ny) || 1;
    nz /= len;
    ny /= len;
    if ((cx - a.x) * nz + (cy - a.y) * ny < 0) { nz = -nz; ny = -ny; }
    const quad = [[xOuter, a], [xInner, a], [xInner, b], [xOuter, a], [xInner, b], [xOuter, b]] as const;
    for (const [x, p] of quad) {
      pos.push(x, p.y, p.x);
      nrm.push(0, ny, nz);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  return geo;
}

/** Half widths of the body cross-section from the skirt over the roof, as (half width, height) pairs. */
function profile(): THREE.Vector2[] {
  const pts: THREE.Vector2[] = [new THREE.Vector2(1.58, -0.35), new THREE.Vector2(HALF, -0.05), new THREE.Vector2(HALF, SIDE_TOP)];
  // The roof shoulder: a quarter round from the top of the side to the roof.
  const cx = 0.95;
  const cy = SIDE_TOP;
  const rx = HALF - cx;
  const ry = ROOF - SIDE_TOP;
  for (let i = 1; i <= 9; i++) {
    const a = (i / 9) * Math.PI * 0.5;
    pts.push(new THREE.Vector2(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry));
  }
  pts.push(new THREE.Vector2(0, ROOF));
  return pts;
}

/** The body shell from z0 to z1 above the side (the roof and the far side), as a surface of revolution-free sweep. */
function shell(z0: number, z1: number, fromIndex: number): THREE.BufferGeometry {
  const prof = profile();
  // Both sides: the platform side (-X) from `fromIndex` (its flat part is drawn with the doorway), the far side whole.
  const rings: THREE.Vector3[][] = [];
  const left = prof.slice(fromIndex).map((p) => new THREE.Vector3(-p.x, p.y, 0));
  const right = [...prof].reverse().map((p) => new THREE.Vector3(p.x, p.y, 0));
  const line = [...left, ...right.slice(1)];
  for (const z of [z0, z1]) rings.push(line.map((p) => new THREE.Vector3(p.x, p.y, z)));
  const pos: number[] = [];
  // The line runs over the top from the platform side to the far side: this winding faces outward.
  for (let i = 0; i < line.length - 1; i++) {
    const a0 = rings[0]![i]!;
    const a1 = rings[0]![i + 1]!;
    const b0 = rings[1]![i]!;
    const b1 = rings[1]![i + 1]!;
    pos.push(a0.x, a0.y, a0.z, b1.x, b1.y, b1.z, b0.x, b0.y, b0.z, a0.x, a0.y, a0.z, a1.x, a1.y, a1.z, b1.x, b1.y, b1.z);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  return geo;
}

/** The end of the car body facing the gangway: the cross-section filled, with the gangway opening left out. */
function endWall(z: number): THREE.BufferGeometry {
  const prof = profile();
  const s = new THREE.Shape();
  s.moveTo(-prof[0]!.x, prof[0]!.y);
  for (const p of prof) s.lineTo(-p.x, p.y);
  for (const p of [...prof].reverse()) s.lineTo(p.x, p.y);
  s.closePath();
  const hole = new THREE.Path();
  roundedRect(hole, 0, 1.05, 1.05, 2.1, 0.12, true);
  s.holes.push(hole);
  const geo = new THREE.ShapeGeometry(s, 4);
  geo.translate(0, 0, z);
  return geo;
}

function box(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  return new THREE.BoxGeometry(w, h, d).translate(x, y, z);
}

function cylinder(r: number, h: number, x: number, y: number, z: number, axis: 'x' | 'y' | 'z' = 'y', seg = 12): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, h, seg);
  if (axis === 'x') g.rotateZ(Math.PI / 2);
  if (axis === 'z') g.rotateX(Math.PI / 2);
  return g.translate(x, y, z);
}

function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const clean = parts.map((g) => {
    const ng = g.index ? g.toNonIndexed() : g;
    if (!ng.getAttribute('uv')) ng.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(ng.getAttribute('position').count * 2), 2));
    for (const name of Object.keys(ng.attributes)) if (!['position', 'normal', 'uv'].includes(name)) ng.deleteAttribute(name);
    return ng;
  });
  return mergeGeometries(clean) ?? new THREE.BufferGeometry();
}

let ribTexture: THREE.CanvasTexture | null = null;

/** Rubber flooring with fine ribs. */
function ribs(): THREE.CanvasTexture {
  if (ribTexture) return ribTexture;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#5b6168';
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#4a4f55';
  for (let i = 0; i < 8; i++) g.fillRect(0, i * 8 + 5, 64, 2);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  ribTexture = t;
  return t;
}

/** Floor geometry with uvs in metres / 0.5 (the rib texture repeats every half metre). */
function floorPlate(w: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, d);
  g.rotateX(-Math.PI / 2);
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * w * 2, uv.getY(i) * d * 2);
  return g.translate(x, y, z);
}

function mat(color: string, extra: THREE.MeshStandardMaterialParameters = {}): ToonMaterial {
  return new ToonMaterial({ color, ...extra });
}

function mesh(geo: THREE.BufferGeometry, material: THREE.Material, shadow = true, receive = true): THREE.Mesh {
  const m = new THREE.Mesh(geo, material);
  m.castShadow = shadow;
  m.receiveShadow = receive;
  return m;
}

/** Outline points of the doorway (for its reveal and seal). */
function doorOutline(grow = 0): THREE.Vector2[] {
  const s = roundedShape(0, FLOOR + DOOR_H / 2, DOOR_W + grow * 2, DOOR_H + grow * 2, DOOR_R + grow);
  return s.getPoints(6);
}

/** The car end with its open doorway and lit vestibule (see the file comment). */
export function trainDoorwayModel(): THREE.Group {
  const group = new THREE.Group();
  const white = mat('#f1f3f2');
  const grey = mat('#d7dcdf');
  const rubber = mat('#2b2e31');
  const red = mat('#c9262a');
  const steel = mat('#c6ccd1', { metalness: 0 });
  // The vestibule and saloon are lit from within: a warm glow lifts their shadows.
  const interior = mat('#efebe4', { emissive: new THREE.Color('#5a5246'), emissiveIntensity: 0.5 });
  const yellow = mat('#f0c33c');
  const lamp = new THREE.MeshBasicMaterial({ color: '#fff4dd' });
  const amber = new THREE.MeshBasicMaterial({ color: '#ffb23a' });
  const green = new THREE.MeshBasicMaterial({ color: '#59f08a' });
  const glass = new ToonMaterial({ color: '#cfe2ea', transparent: true, opacity: 0.55, depthWrite: false });
  const floor = mat('#ffffff', { map: ribs(), emissive: new THREE.Color('#2a2a2c'), emissiveIntensity: 0.5 });

  // The platform side of the body around the doorway (flat from the skirt to the top of the side).
  const side = new THREE.Shape();
  side.moveTo(TAIL, -0.3);
  side.lineTo(END, -0.3);
  side.lineTo(END, SIDE_TOP);
  side.lineTo(TAIL, SIDE_TOP);
  side.closePath();
  const hole = new THREE.Path();
  roundedRect(hole, 0, FLOOR + DOOR_H / 2, DOOR_W, DOOR_H, DOOR_R, true);
  side.holes.push(hole);
  const sideGeo = onSide(side, -HALF);
  // The rest of the shell: roof shoulders, roof, far side; the end wall facing the gangway.
  const shellGeo = shell(END, TAIL, 2);
  const endGeo = endWall(END);
  group.add(mesh(merged([sideGeo, shellGeo, endGeo]), white));

  // The livery's red ribbon, interrupted by the doorway (and continued on the far side).
  const stripes: THREE.BufferGeometry[] = [];
  const band = (z0: number, z1: number): THREE.Shape => {
    const s = new THREE.Shape();
    s.moveTo(z0, STRIPE[0]);
    s.lineTo(z1, STRIPE[0]);
    s.lineTo(z1, STRIPE[1]);
    s.lineTo(z0, STRIPE[1]);
    s.closePath();
    return s;
  };
  stripes.push(onSide(band(TAIL, -DOOR_W / 2 - 0.05), -HALF - 0.004), onSide(band(DOOR_W / 2 + 0.05, END), -HALF - 0.004));
  // Turned half round to face +X, the far band's z runs the other way: drawn from -END to -TAIL it lands on TAIL..END.
  const far = onSide(band(-END, -TAIL), 0);
  far.rotateY(Math.PI);
  far.translate(HALF + 0.004, 0, 0);
  stripes.push(far);
  group.add(mesh(merged(stripes), red, false));

  // Rubber seal around the doorway, and the reveal into the vestibule.
  const seal = roundedShape(0, FLOOR + DOOR_H / 2, DOOR_W + 0.1, DOOR_H + 0.1, DOOR_R + 0.05);
  const sealHole = new THREE.Path();
  roundedRect(sealHole, 0, FLOOR + DOOR_H / 2, DOOR_W, DOOR_H, DOOR_R, true);
  seal.holes.push(sealHole);
  group.add(mesh(onSide(seal, -HALF - 0.008), rubber, false));
  group.add(mesh(reveal(doorOutline(), -HALF, -HALF + WALL), grey));

  // Threshold plate with its yellow edge, and the step deployed over the gap to the platform.
  const sill: THREE.BufferGeometry[] = [
    box(WALL + 0.06, 0.04, DOOR_W - 0.04, -HALF + WALL / 2 - 0.03, FLOOR + 0.02, 0),
    box(0.4, 0.025, DOOR_W - 0.1, -HALF - 0.23, FLOOR + 0.0125, 0),
  ];
  group.add(mesh(merged(sill), steel));
  group.add(mesh(merged([box(0.05, 0.028, DOOR_W - 0.1, -HALF - 0.41, FLOOR + 0.016, 0), box(0.04, 0.044, DOOR_W - 0.04, -HALF - 0.02, FLOOR + 0.022, 0)]), yellow, false));

  // Outside: the door lamp above the doorway, the door button beside it, the car number.
  group.add(mesh(box(0.03, 0.06, 0.16, -HALF - 0.015, FLOOR + DOOR_H + 0.13, DOOR_W / 2 - 0.12), amber, false));
  // (On the gangway side of the doorway: the open leaf covers the other side.)
  group.add(mesh(cylinder(0.042, 0.02, -HALF - 0.01, 1.18, DOOR_W / 2 + 0.2, 'x', 16), rubber, false));
  group.add(mesh(cylinder(0.03, 0.026, -HALF - 0.012, 1.18, DOOR_W / 2 + 0.2, 'x', 16), green, false));
  group.add(mesh(box(0.012, 0.14, 0.44, -HALF - 0.006, 1.72, DOOR_W / 2 + 0.36), mat('#15171b'), false));

  // The vestibule: floor, lit ceiling, walls, end gangway door, glass door to the saloon.
  const inner = -HALF + WALL;
  const depthIn = HALF - 0.25 - inner;
  const zEnd = END - 0.12;
  const zSaloon = -1.32;
  const roomLen = zEnd - zSaloon;
  const zMid = (zEnd + zSaloon) / 2;
  // The inside is lit by its own lamps: the roof's shadow does not fall on it.
  group.add(mesh(floorPlate(depthIn, roomLen, inner + depthIn / 2, FLOOR + 0.028, zMid), floor, false, false));
  const walls: THREE.BufferGeometry[] = [
    // Ceiling and the inner wall opposite the doorway.
    box(depthIn, 0.05, roomLen, inner + depthIn / 2, 2.22, zMid),
    box(0.05, 2.2, roomLen, HALF - 0.25, 1.1, zMid),
    // Inner skin around the doorway (beside and above it).
    box(0.04, 2.2, zEnd - DOOR_W / 2 - 0.04, inner + 0.02, 1.1, (zEnd + DOOR_W / 2 + 0.04) / 2),
    box(0.04, 2.2, DOOR_W / 2 + 0.04 - zSaloon, inner + 0.02, 1.1, (-DOOR_W / 2 - 0.04 + zSaloon) / 2),
    box(0.04, 2.2 - DOOR_H - 0.02, DOOR_W + 0.1, inner + 0.02, (DOOR_H + 2.2) / 2 + 0.01, 0),
    // End wall with the gangway door frame, the saloon partition either side of its glass door.
    box(depthIn, 2.2, 0.05, inner + depthIn / 2 - 0.0, 1.1, zEnd),
    box(0.55, 2.2, 0.05, inner + 0.275, 1.1, zSaloon),
    box(depthIn - 0.55 - 0.9, 2.2, 0.05, HALF - 0.25 - (depthIn - 1.45) / 2, 1.1, zSaloon),
    box(0.9, 0.24, 0.05, inner + 0.55 + 0.45, 2.1, zSaloon),
  ];
  group.add(mesh(merged(walls), interior, false, false));
  // Gangway door (stainless, closed) and the saloon's frosted glass door, its destination screen above it.
  group.add(mesh(merged([box(0.86, 1.9, 0.03, inner + depthIn / 2, 0.98, zEnd - 0.04), box(0.04, 0.3, 0.05, inner + depthIn / 2 + 0.3, 1.0, zEnd - 0.07)]), steel, false, false));
  group.add(mesh(box(0.88, 1.96, 0.02, inner + 1.0, 0.98, zSaloon), glass, false, false));
  group.add(mesh(box(0.5, 0.12, 0.02, inner + 1.0, 2.1, zSaloon + 0.035), mat('#1a1d22'), false, false));
  // Ceiling light panel, warm white.
  group.add(mesh(box(depthIn - 0.5, 0.02, roomLen - 0.5, inner + depthIn / 2, 2.19, zMid), lamp, false, false));

  // Through the glass door, the saloon: lit ceiling, window band, rows of blue seats.
  const zBack = TAIL + 0.1;
  const saloonLen = zSaloon - zBack;
  const zs = (zSaloon + zBack) / 2;
  group.add(mesh(floorPlate(depthIn, saloonLen, inner + depthIn / 2, FLOOR + 0.028, zs), floor, false, false));
  group.add(mesh(merged([
    box(depthIn, 0.05, saloonLen, inner + depthIn / 2, 2.22, zs),
    box(0.05, 2.2, saloonLen, inner + 0.02, 1.1, zs),
    box(0.05, 2.2, saloonLen, HALF - 0.25, 1.1, zs),
    box(depthIn, 2.2, 0.05, inner + depthIn / 2, 1.1, zBack),
  ]), interior, false, false));
  group.add(mesh(merged([box(0.02, 0.55, saloonLen - 0.2, inner + 0.05, 1.35, zs), box(0.02, 0.55, saloonLen - 0.2, HALF - 0.28, 1.35, zs)]), mat('#2c3a44'), false, false));
  group.add(mesh(box(0.5, 0.02, saloonLen - 0.3, inner + depthIn / 2, 2.19, zs), lamp, false, false));
  const seats: THREE.BufferGeometry[] = [];
  for (const z of [zSaloon - 0.55, zSaloon - 1.25]) {
    for (const x of [inner + 0.35, inner + 0.85, inner + 1.95, inner + 2.45]) {
      seats.push(box(0.46, 0.12, 0.48, x, 0.45, z), box(0.46, 0.72, 0.1, x, 0.86, z - 0.22), box(0.3, 0.14, 0.06, x, 1.28, z - 0.24));
    }
  }
  group.add(mesh(merged(seats), mat('#2f4d7a'), false, false));

  // Stainless grab bars either side of the doorway, inside, on short stand-offs.
  const bars: THREE.BufferGeometry[] = [];
  for (const z of [DOOR_W / 2 + 0.09, -DOOR_W / 2 - 0.09]) {
    bars.push(cylinder(0.017, 1.05, inner + 0.08, 1.12, z));
    bars.push(cylinder(0.012, 0.08, inner + 0.04, 0.62, z, 'x'));
    bars.push(cylinder(0.012, 0.08, inner + 0.04, 1.62, z, 'x'));
  }
  group.add(mesh(merged(bars), steel, false, false));

  // The gangway bellows toward the next car: rubber folds round the passage, every other one a little smaller.
  const folds: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 7; i++) {
    const grow = i % 2 === 0 ? 0 : -0.07;
    const ring = roundedShape(0, 1.3, 2.74 + grow * 2, 2.86 + grow * 2, 0.42 + grow);
    const inside = new THREE.Path();
    roundedRect(inside, 0, 1.3, 2.5, 2.62, 0.34, true);
    ring.holes.push(inside);
    const fold = new THREE.ExtrudeGeometry(ring, { depth: 0.055, bevelEnabled: false, curveSegments: 5 });
    fold.translate(0, 0, END + 0.02 + i * 0.058);
    folds.push(fold);
  }
  group.add(mesh(merged(folds), rubber));
  group.name = 'trainDoorway';
  return group;
}

/**
 * The plug door leaf: a panel matching the body (white outside with the red ribbon, light grey inside), rounded
 * corners, a rubber edge, a tinted window with a frame, the inside handle. Its origin is the middle of its foot.
 */
export function trainDoorLeafModel(): THREE.Group {
  const group = new THREE.Group();
  const w = DOOR_W + 0.04;
  const h = DOOR_H + 0.03;
  const t = 0.045;
  const outer = roundedShape(0, h / 2, w, h, DOOR_R + 0.02);
  const win = new THREE.Path();
  roundedRect(win, 0, 1.44, 0.44, 0.66, 0.07, true);
  outer.holes.push(win);
  // The leaf as a slab: shape in (z, y), extruded across x.
  const slab = new THREE.ExtrudeGeometry(outer, { depth: t, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.008, bevelSegments: 2, curveSegments: 6 });
  slab.rotateY(-Math.PI / 2);
  slab.translate(t / 2, 0, 0);
  group.add(mesh(slab, mat('#f1f3f2')));
  // The red ribbon across the outside face, a darker edge seal round the leaf.
  const band = new THREE.Shape();
  band.moveTo(-w / 2 + 0.03, STRIPE[0]);
  band.lineTo(w / 2 - 0.03, STRIPE[0]);
  band.lineTo(w / 2 - 0.03, STRIPE[1]);
  band.lineTo(-w / 2 + 0.03, STRIPE[1]);
  band.closePath();
  group.add(mesh(onSide(band, -t / 2 - 0.0095), mat('#c9262a'), false));
  const edge = roundedShape(0, h / 2, w + 0.02, h + 0.02, DOOR_R + 0.03);
  const edgeHole = new THREE.Path();
  roundedRect(edgeHole, 0, h / 2, w - 0.03, h - 0.03, DOOR_R + 0.005, true);
  edge.holes.push(edgeHole);
  group.add(mesh(onSide(edge, -t / 2 - 0.009), mat('#3a3d40'), false));
  // Window: tinted glass set in a black frame, flush on both faces.
  const frame = roundedShape(0, 1.44, 0.5, 0.72, 0.09);
  const frameHole = new THREE.Path();
  roundedRect(frameHole, 0, 1.44, 0.44, 0.66, 0.07, true);
  frame.holes.push(frameHole);
  const frameMat = mat('#1d2024');
  group.add(mesh(onSide(frame, -t / 2 - 0.01), frameMat, false));
  const frameIn = onSide(frame, 0);
  frameIn.rotateY(Math.PI);
  frameIn.translate(t / 2 + 0.01, 0, 0);
  group.add(mesh(frameIn, frameMat, false));
  group.add(mesh(onSide(roundedShape(0, 1.44, 0.44, 0.66, 0.07), 0), new ToonMaterial({ color: '#4d6470', transparent: true, opacity: 0.72, side: THREE.DoubleSide }), false));
  // Inside: a grey lining and a recessed handle.
  const lining = onSide(roundedShape(0, 0.62, w - 0.12, 1.0, 0.06), 0);
  lining.rotateY(Math.PI);
  lining.translate(t / 2 + 0.006, 0, 0);
  group.add(mesh(lining, mat('#d9dee1'), false));
  group.add(mesh(box(0.02, 0.22, 0.035, t / 2 + 0.012, 1.05, -w / 2 + 0.12), mat('#9aa2a8'), false));
  group.name = 'trainDoorLeaf';
  return group;
}
