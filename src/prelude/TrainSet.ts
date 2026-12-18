import * as THREE from 'three';
import type { AssetRegistry } from '../assets/AssetRegistry';
import { disposeObject } from '../assets/AssetRegistry';
import { toonify } from '../art/ArtModels';
import { DEG, mulberry32, portraitFov } from '../core/math';

/** Every model the carriage scene draws (loaded while the title card is on). */
export const TRAIN_ASSETS = [
  'geoCarSide', 'geoCarSideBlind', 'geoCarSideBlindLow', 'geoCarCeil', 'geoCarFloor', 'geoPreludeSeatPair', 'geoPreludeSeatPairTray',
  'geoCarEnd', 'geoCarDoorLeaf', 'geoPreludeLed', 'geoPreludeEndKit', 'geoPreludeCoat',
  'geoPreludePaxA', 'geoPreludePaxB', 'geoPreludePaxC', 'geoPreludePaxD',
  'geoPreludeSuitcase', 'geoPreludeBackpack', 'geoPreludeDuffel', 'geoPreludeGiftBox',
  'geoOldEnvelope', 'geoEnvelopeBack', 'geoEnvelopeFlap', 'geoCatenaryMast',
  'geoTreeRound', 'geoTreeSmall', 'geoTreePoplar', 'geoTreePersimmon', 'geoTreeFar', 'geoTreeRoundLo', 'geoTreePoplarLo', 'geoBush', 'geoFarmhouse',
  'geoRuralVillaFar', 'geoHaystack',
  'geoFarTrees', 'geoFarPoplars', 'geoFarFarmhouse', 'geoFarHillA', 'geoFarHillB',
  'geoCsHuiHouse', 'geoCsHuiHouseB', 'geoCsVilla', 'geoCsVillaB', 'geoCsPylon', 'geoCsPole', 'geoCsBridge', 'geoCsShed', 'geoCsBamboo',
  'geoCsFence', 'geoCsCloudA', 'geoCsCloudB', 'geoBuffalo', 'geoTruck', 'geoBoxTruck', 'geoBoxTruckB', 'geoHsrTrain',
] as const;

/** The seated eye's lens (degrees, vertical). */
const TRAIN_FOV = 66;

/** The haze the far land fades into: the sky's own colour at the horizon, so the land meets the sky without a seam. */
const HAZE = '#e7ddc8';
/** The ground the countryside stands on (the car's floor is at 0). */
const GROUND_Y = -1.3;

const SKY_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize((modelMatrix * vec4(position, 0.0)).xyz);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SKY_FRAGMENT = /* glsl */ `
uniform vec3 uTop;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  vec3 sky = mix(uHorizon, uTop, smoothstep(-0.02, 0.5, h));
  float sun = max(dot(d, uSunDir), 0.0);
  sky += uSunColor * (pow(sun, 5.0) * 0.28 + pow(sun, 300.0) * 1.6);
  sky = mix(sky, uHorizon * 0.95, smoothstep(0.0, -0.25, h));
  gl_FragColor = vec4(sky, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** One kind of scenery streaming past the windows: how many, how far out, how they repeat along the line. */
interface Band {
  assets: readonly string[];
  count: number;
  /** Distance from the track (metres, the window side positive; `both` puts every other copy on the far side). */
  x: [number, number];
  both?: boolean;
  /** Length of line one round of copies covers before it repeats. */
  span: number;
  scale: [number, number];
  /** Copies stand at even spacing (catenary masts, fence panels, poles) instead of scattered. */
  even?: boolean;
  yaw?: number;
  /** A copy's yaw is turned toward the line ± this many degrees (houses face the line, more or less). */
  facing?: number;
  sink?: number;
  /** Throws no shadow (the scenery beyond the near fields: the sun's shadow camera only covers the car). */
  noShadow?: boolean;
}

const BANDS: readonly Band[] = [
  { assets: ['geoCatenaryMast'], count: 12, x: [2.98, 2.98], span: 600, scale: [1, 1], even: true, yaw: 180 },
  // the line's own protective fence, both sides
  { assets: ['geoCsFence'], count: 60, x: [7.6, 7.6], span: 600, scale: [1, 1], even: true, yaw: 90, noShadow: true },
  { assets: ['geoCsFence'], count: 60, x: [-11.5, -11.5], span: 600, scale: [1, 1], even: true, yaw: 90, noShadow: true },
  // field trees, bushes and haystacks near the line
  { assets: ['geoTreeRound', 'geoTreePoplar', 'geoTreeSmall', 'geoBush', 'geoTreePoplar', 'geoTreePersimmon', 'geoBush', 'geoTreeRound'], count: 70, x: [11, 34], both: true, span: 680, scale: [0.9, 1.35] },
  { assets: ['geoHaystack', 'geoHaystack', 'geoCsShed'], count: 10, x: [16, 40], both: true, span: 820, scale: [0.9, 1.2], noShadow: true },
  { assets: ['geoBuffalo'], count: 5, x: [18, 46], both: true, span: 900, scale: [1, 1.1], noShadow: true },
  // the mid-distance: tree clumps, bamboo, farmhouses and villas standing alone between the villages (the lighter trees)
  { assets: ['geoTreeFar', 'geoCsBamboo', 'geoTreeRoundLo', 'geoFarmhouse', 'geoTreePoplarLo', 'geoCsVillaB', 'geoTreeFar', 'geoCsBamboo'], count: 56, x: [36, 110], both: true, span: 780, scale: [1, 1.5], facing: 30, noShadow: true },
  // the distance: silhouettes of tree lines, poplar rows and farmhouses, then the low hills
  { assets: ['geoFarTrees', 'geoFarPoplars', 'geoFarFarmhouse', 'geoFarTrees', 'geoFarPoplars'], count: 34, x: [120, 260], both: true, span: 1500, scale: [1.1, 1.8], sink: 0.2, noShadow: true },
  { assets: ['geoFarHillA', 'geoFarHillB'], count: 14, x: [320, 470], both: true, span: 2800, scale: [1.8, 2.8], sink: 12, noShadow: true },
  // a bank of clouds low over the hills
  { assets: ['geoCsCloudA', 'geoCsCloudB', 'geoCsCloudA', 'geoCsCloudB'], count: 16, x: [700, 1500], both: true, span: 4200, scale: [3.5, 6.5], noShadow: true },
];

/** A village: a cluster of houses round a few trees and a bamboo clump, set back from the line. */
const VILLAGE_HOUSES = ['geoCsHuiHouse', 'geoCsHuiHouseB', 'geoCsHuiHouse', 'geoFarmhouse', 'geoCsHuiHouseB', 'geoCsHuiHouse', 'geoCsVillaB', 'geoCsHuiHouseB', 'geoCsVilla'];
const VILLAGE_GREEN = ['geoTreeRoundLo', 'geoCsBamboo', 'geoTreePersimmon', 'geoTreeFar', 'geoTreePoplarLo'];

interface Piece {
  object: THREE.Object3D;
  z: number;
  span: number;
  /** Its own speed along the line (a vehicle on the road), metres per second toward +z. */
  drift?: number;
}

/** A line of masts and the wires between them (power lines and the field wires). */
interface WireLine {
  pieces: Piece[];
  /** Where the wires hang on a mast (in its own frame, x across the line, y up). */
  points: Array<[number, number]>;
  sag: number;
  geometry: THREE.BufferGeometry;
}

/** Fields seen from the train: rice (green and turning gold), flooded paddies catching the sky, vegetable rows, a
 * lotus pond, fish ponds, bare earth, with raised paths between them and irrigation ditches. */
function fieldTexture(): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext('2d')!;
  const rng = mulberry32(2026);
  const kinds = [
    { base: '#86ad57', rows: 'rgba(52, 80, 30, 0.16)', w: 3 },
    { base: '#97b85e', rows: 'rgba(52, 80, 30, 0.14)', w: 3 },
    { base: '#c5b85f', rows: 'rgba(120, 96, 40, 0.18)', w: 3 },
    { base: '#d6be63', rows: 'rgba(130, 100, 40, 0.18)', w: 4 },
    { base: '#7aa455', rows: 'rgba(40, 70, 30, 0.22)', w: 6 },
    { base: '#a38f62', rows: 'rgba(80, 60, 40, 0.25)', w: 5 },
    { base: '#9fbfc6', rows: 'rgba(255, 255, 255, 0.12)', w: 9 },
    { base: '#5f8a54', rows: 'rgba(30, 60, 30, 0.2)', w: 7 },
  ];
  g.fillStyle = '#8fae5c';
  g.fillRect(0, 0, size, size);
  let y = 0;
  while (y < size) {
    const h = 36 + Math.floor(rng() * 90);
    let x = 0;
    while (x < size) {
      const w = 80 + Math.floor(rng() * 220);
      const k = kinds[Math.floor(rng() * kinds.length)]!;
      g.fillStyle = k.base;
      g.fillRect(x, y, w, h);
      // rows of crops (or the shine of water in a flooded paddy)
      g.fillStyle = k.rows;
      for (let r = 2; r < h; r += k.w) g.fillRect(x + 2, y + r, w - 4, 1);
      if (k.base === '#9fbfc6') {
        // the paddy's water: the sky in it, rice seedlings in rows across it
        g.fillStyle = 'rgba(240, 236, 220, 0.35)';
        g.fillRect(x + 4, y + 3, w * 0.6, h * 0.35);
        g.fillStyle = 'rgba(80, 130, 60, 0.35)';
        for (let c = 4; c < w - 4; c += 5) for (let r = 4; r < h - 4; r += 5) g.fillRect(x + c, y + r, 1, 2);
      }
      if (k.base === '#5f8a54' && rng() < 0.6) {
        // a lotus pond: round leaves, a few pink flowers
        for (let n = 0; n < (w * h) / 90; n++) {
          g.fillStyle = rng() < 0.08 ? '#e5a2b4' : rng() < 0.5 ? '#4f7a46' : '#6b9a58';
          g.beginPath();
          g.arc(x + rng() * w, y + rng() * h, 2 + rng() * 3, 0, Math.PI * 2);
          g.fill();
        }
      }
      // the raised path round each field
      g.fillStyle = 'rgba(150, 128, 86, 0.75)';
      g.fillRect(x + w - 3, y, 3, h);
      x += w;
    }
    g.fillStyle = 'rgba(150, 128, 86, 0.8)';
    g.fillRect(0, y + h - 3, size, 3);
    // now and then an irrigation ditch across, its water the colour of the sky
    if (rng() < 0.3) {
      g.fillStyle = 'rgba(120, 150, 150, 0.9)';
      g.fillRect(0, y + h - 7, size, 4);
    }
    y += h;
  }
  // fish ponds: a few large blue-grey rectangles with an earth bank
  for (let n = 0; n < 5; n++) {
    const w = 120 + rng() * 160;
    const h = 60 + rng() * 80;
    const px = rng() * (size - w);
    const py = rng() * (size - h);
    g.fillStyle = '#9b8a62';
    g.fillRect(px - 5, py - 5, w + 10, h + 10);
    const grad = g.createLinearGradient(px, py, px, py + h);
    grad.addColorStop(0, '#b9cdd0');
    grad.addColorStop(1, '#8fa9ae');
    g.fillStyle = grad;
    g.fillRect(px, py, w, h);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** A strip of something running beside the line (the road, the canal, the ballast), its texture streaming past. */
function stripTexture(kind: 'road' | 'water' | 'ballast'): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 256;
  const g = canvas.getContext('2d')!;
  const rng = mulberry32(kind.length * 31);
  if (kind === 'road') {
    g.fillStyle = '#6f7275';
    g.fillRect(0, 0, 64, 256);
    for (let n = 0; n < 500; n++) {
      g.fillStyle = rng() < 0.5 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.06)';
      g.fillRect(rng() * 64, rng() * 256, 1, 1);
    }
    g.fillStyle = '#e8e4d8';
    g.fillRect(1, 0, 2, 256);
    g.fillRect(61, 0, 2, 256);
    g.fillStyle = '#e8c35a';
    for (let y = 0; y < 256; y += 64) g.fillRect(31, y, 2, 36);
  } else if (kind === 'water') {
    const grad = g.createLinearGradient(0, 0, 64, 0);
    grad.addColorStop(0, '#8aa5a6');
    grad.addColorStop(0.5, '#b7cbca');
    grad.addColorStop(1, '#8aa5a6');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 256);
    for (let n = 0; n < 60; n++) {
      g.fillStyle = 'rgba(255,255,255,0.25)';
      g.fillRect(8 + rng() * 48, rng() * 256, 6 + rng() * 10, 1);
    }
  } else {
    g.fillStyle = '#8c8781';
    g.fillRect(0, 0, 64, 256);
    for (let n = 0; n < 1400; n++) {
      g.fillStyle = rng() < 0.5 ? '#a19b93' : '#6f6a64';
      g.fillRect(rng() * 64, rng() * 256, 1, 1);
    }
    // sleepers and rails of the other track
    g.fillStyle = '#9a958d';
    for (let y = 0; y < 256; y += 16) g.fillRect(16, y, 32, 6);
    g.fillStyle = '#4b4d50';
    g.fillRect(20, 0, 3, 256);
    g.fillRect(41, 0, 3, 256);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * A range of mountains on the horizon: a long strip whose top is a jagged ridge line, hazed toward the sky's colour
 * (its own aerial perspective: the scene's fog would wash it out), repeating along the line every `period` metres.
 */
function mountainRange(x: number, height: number, period: number, seed: number, foot: string, ridgeColour: string): THREE.Mesh {
  const rng = mulberry32(seed);
  const steps = 160;
  const length = period * 3;
  // a periodic ridge: a sum of a few sine waves whose wavelengths divide the period, with jagged peaks
  const waves = [1, 2, 3, 5, 8, 13].map((k) => ({ k, a: rng() * (1 / Math.sqrt(k)), p: rng() * Math.PI * 2 }));
  const ridge = (t: number): number => {
    let h = 0;
    for (const w of waves) h += w.a * Math.sin(w.k * t * Math.PI * 2 + w.p);
    return 0.55 + 0.45 * h;
  };
  const pos: number[] = [];
  const col: number[] = [];
  // hazed at its foot (the air is thickest low down), its ridge a little deeper against the sky
  const cTop = new THREE.Color(ridgeColour);
  const cFoot = new THREE.Color(foot);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const z = -length / 2 + length * t;
    const top = height * Math.max(0.15, ridge((t * 3) % 1));
    pos.push(x, -40, z, x, GROUND_Y + top, z);
    col.push(cFoot.r, cFoot.g, cFoot.b, cTop.r, cTop.g, cTop.b);
  }
  const index: number[] = [];
  for (let i = 0; i < steps; i++) {
    const a = i * 2;
    index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(index);
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.userData.period = period;
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * The carriage the new journey opens in: a separate little scene drawn instead of the planet while the player sits on
 * the train (the photograph of the first yard is drawn into it by the prelude). The car (side bays — some with their
 * blinds down —, ceiling, floor, seats with their trays and pockets, both ends with their fittings and the information
 * strip over the doors) is built from the rail and prelude kits and sways gently; people ride home in the seats ahead,
 * coats and bags fill the racks, and a cup of tea stands on the tray in front of the player. Outside the windows the
 * Anhui countryside streams past: the line's fence and masts, fields of rice and ponds, buffalo, villages of white
 * houses round their bamboo, a road with its trucks, a canal and its stone bridges, power lines on their pylons, tree
 * lines and hills, a range of blue mountains and clouds; now and then a train passes on the other track. A low sun
 * throws the masts' shadows across the seats. Everything is drawn with the game's toon light, without the planet bend
 * (it is not on the planet).
 */
export class TrainSet {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(TRAIN_FOV, 1, 0.03, 4000);
  /** Everything that rides with the passenger: the car's shell, seats, the hands' props. Sways a little. */
  readonly car = new THREE.Group();
  /** The scenery outside (it stands still while the car moves through it). */
  readonly outside = new THREE.Group();
  readonly sun = new THREE.DirectionalLight('#ffe2b8', 2.35);
  readonly hemi = new THREE.HemisphereLight('#d9e4ef', '#9b8e7a', 0.95);
  /** The seat the player sits in (car space): the eye of a seated passenger in the aisle seat. */
  readonly eye = new THREE.Vector3(1.16, 1.3, 0.28);
  /** Where the envelope lies: the cushion of the window seat beside the player (car space). */
  readonly envelopeAt = new THREE.Vector3(1.8, 0.606, -0.08);
  /** Metres per second the train runs. */
  speed = 30;
  /** 0..1: the carriage's own light (it dims while the photograph comes alive, so the photograph holds the eye). */
  light = 1;
  private readonly pieces: Piece[] = [];
  private readonly wires: WireLine[] = [];
  private readonly mountains: THREE.Mesh[] = [];
  private readonly strips: THREE.CanvasTexture[] = [];
  private readonly sky: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private ground: THREE.Mesh<THREE.PlaneGeometry, THREE.Material> | null = null;
  private fields: THREE.CanvasTexture | null = null;
  private readonly owned: THREE.Object3D[] = [];
  private readonly extra: Array<THREE.Mesh | THREE.LineSegments> = [];
  /** The train on the other track (it comes by now and then), and when it next does. */
  private passing: THREE.Group | null = null;
  private passingZ = Infinity;
  private passingNext = 9;
  private time = 0;
  private travelled = 0;
  built = false;

  constructor() {
    this.scene.name = 'prelude-train';
    this.scene.fog = new THREE.Fog(HAZE, 110, 1700);
    this.scene.add(this.car, this.outside);
    this.car.add(this.camera);
    // The afternoon sun stands on the window side, a little ahead: it shines in across the seats.
    this.sun.position.set(26, 25, -19);
    this.sun.target.position.set(1.4, 0.6, 0);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const cam = this.sun.shadow.camera;
    cam.left = -7; cam.right = 7; cam.top = 7; cam.bottom = -7; cam.near = 1; cam.far = 80;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.02;
    this.scene.add(this.sun, this.sun.target, this.hemi);
    this.sky = new THREE.Mesh(
      new THREE.SphereGeometry(3000, 32, 16),
      new THREE.ShaderMaterial({
        vertexShader: SKY_VERTEX,
        fragmentShader: SKY_FRAGMENT,
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
        fog: false,
        uniforms: {
          uTop: { value: new THREE.Color('#7ea9d9') },
          uHorizon: { value: new THREE.Color(HAZE) },
          uSunDir: { value: this.sun.position.clone().normalize() },
          uSunColor: { value: new THREE.Color('#ffe0b0') },
        },
      }),
    );
    this.sky.renderOrder = -1000;
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);
  }

  /** A model of the registry in this scene's light: toon, unbent, its glass letting the sun through. */
  private make(registry: AssetRegistry, id: string, unique = false, shadow = true): THREE.Group {
    const object = registry.create(id, { toon: false, uniqueMaterials: unique, castShadow: shadow });
    const wind = registry.def(id)?.wind ?? false;
    const finish = (root: THREE.Object3D) => {
      toonify(root, unique, wind, false);
      root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const mat = mesh.material as THREE.Material;
        // Panes and lamp strips throw no shadow (the low sun comes in through the windows).
        if (!shadow || mat.transparent || (mat as THREE.MeshStandardMaterial).emissiveIntensity > 0.3) mesh.castShadow = false;
      });
    };
    finish(object);
    object.userData.onModel = (holder: THREE.Object3D) => finish(holder);
    this.owned.push(object);
    return object;
  }

  /** Build the car and its countryside (the models are loaded first). */
  async build(registry: AssetRegistry): Promise<void> {
    if (this.built) return;
    await registry.preloadAll(TRAIN_ASSETS);
    if (this.built) return;
    this.built = true;
    const add = (id: string, x: number, y: number, z: number, yaw = 0, parent: THREE.Object3D = this.car): THREE.Group => {
      const o = this.make(registry, id);
      o.position.set(x, y, z);
      o.rotation.y = yaw * DEG;
      parent.add(o);
      return o;
    };
    // The car: 2 m bays along its length, windows on both sides, the player's window beside their row (z = 0). A few
    // windows down the car have their blinds down (never the player's own, nor the one across the aisle).
    const blinds: Record<string, string> = { '1:-8': 'geoCarSideBlind', '-1:-6': 'geoCarSideBlindLow', '-1:6': 'geoCarSideBlind', '1:8': 'geoCarSideBlindLow', '-1:-10': 'geoCarSideBlind' };
    for (let k = -5; k <= 5; k++) {
      const z = k * 2;
      add(blinds[`1:${z}`] ?? 'geoCarSide', 2.2, 0, z);
      add(blinds[`-1:${z}`] ?? 'geoCarSide', -2.2, 0, z, 180);
      add('geoCarCeil', 0, 3.045, z);
      add('geoCarFloor', 0, 0, z);
    }
    // Rows of seats facing the way the train runs (-z), one under each window (the spacing of the D15 car), the
    // player's row at z = 0; the row in front of the player has its aisle seat's tray down (a cup of tea, water).
    for (let k = -4; k <= 4; k++) {
      add(k === -1 ? 'geoPreludeSeatPairTray' : 'geoPreludeSeatPair', 1.5, 0.02, k * 2, 180);
      add('geoPreludeSeatPair', -1.5, 0.02, k * 2, 180);
    }
    // People riding home in the seats ahead (seen from behind, over the seat backs) and one across the aisle behind.
    // A seat's centre: its pair's centre less (yaw 180) its offset in the pair (0.327 m: the rail seat's 0.3, fitted).
    const SEAT = 0.327;
    const riders: Array<[string, number, number, number]> = [
      ['geoPreludePaxA', 1.5, 1, -4], ['geoPreludePaxD', 1.5, -1, -6], ['geoPreludePaxB', -1.5, -1, -2], ['geoPreludePaxC', -1.5, 1, -4],
      ['geoPreludePaxA', -1.5, -1, -8], ['geoPreludePaxB', 1.5, 1, -8], ['geoPreludePaxC', 1.5, -1, 4], ['geoPreludePaxD', -1.5, 1, 2],
    ];
    for (const [id, pairX, side, z] of riders) add(id, pairX - side * SEAT, 0.02, z, 180);
    // Luggage on the racks over the seats (lying along the car), a coat on its hook by a window.
    const rng = mulberry32(88);
    const bags = ['geoPreludeSuitcase', 'geoPreludeBackpack', 'geoPreludeDuffel', 'geoPreludeGiftBox', 'geoPreludeSuitcase', 'geoPreludeDuffel'];
    for (let k = -5; k <= 5; k++) {
      for (const side of [1, -1]) {
        if (rng() < 0.35) continue;
        const id = bags[Math.floor(rng() * bags.length)]!;
        const bag = add(id, side * 1.97, 2.045, k * 2 + (rng() - 0.5) * 0.8, 90 + (rng() - 0.5) * 16);
        if (side < 0) bag.rotation.y += Math.PI;
      }
    }
    add('geoPreludeCoat', 2.135, 1.04, -3.0, -90);
    add('geoPreludeCoat', -2.135, 1.04, 5.0, 90);
    // Both ends of the car (their inside toward the seats) with their doors shut, the information strip over each door,
    // an extinguisher, a hammer box and a bin beside them.
    add('geoCarEnd', 0, 0, -11, 180);
    add('geoCarEnd', 0, 0, 11);
    for (const z of [-10.88, 10.88]) {
      add('geoCarDoorLeaf', -0.37, 0, z);
      add('geoCarDoorLeaf', 0.37, 0, z, 180);
    }
    add('geoPreludeLed', 0, 2.2, -10.93);
    add('geoPreludeLed', 0, 2.2, 10.93, 180);
    add('geoPreludeEndKit', 1.42, 0, -10.93);
    add('geoPreludeEndKit', -1.42, 0, 10.93, 180);
    this.buildOutside(registry);
  }

  private buildOutside(registry: AssetRegistry): void {
    this.fields = fieldTexture();
    const tile = 220;
    const size = 4200;
    this.fields.repeat.set(size / tile, size / tile);
    const mat = new THREE.MeshStandardMaterial({ map: this.fields, roughness: 1 });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat);
    toonify(ground, true, false, false);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = GROUND_Y;
    ground.receiveShadow = true;
    this.outside.add(ground);
    this.ground = ground;
    // Strips running beside the line: the other track's ballast, the road on the far side, the canal on the window side.
    this.strip('ballast', -5.2, 7.5, GROUND_Y + 0.03);
    this.strip('road', -30, 7.5, GROUND_Y + 0.02);
    this.strip('water', 62, 6, GROUND_Y + 0.015);
    const rng = mulberry32(1986);
    for (const band of BANDS) {
      for (let i = 0; i < band.count; i++) {
        const id = band.assets[i % band.assets.length]!;
        const side = band.both && i % 2 === 1 ? -1 : 1;
        const x = side * (band.x[0] + (band.x[1] - band.x[0]) * rng());
        const z = band.even ? -band.span / 2 + (i + 0.5) * (band.span / band.count) : -band.span / 2 + band.span * rng();
        const o = this.make(registry, id, false, !band.noShadow);
        const k = band.scale[0] + (band.scale[1] - band.scale[0]) * rng();
        o.scale.setScalar(k);
        o.position.set(x, GROUND_Y - (band.sink ?? 0) * k, z);
        o.rotation.y = (band.yaw !== undefined ? band.yaw : band.facing !== undefined ? (side > 0 ? -90 : 90) + (rng() - 0.5) * 2 * band.facing : rng() * 360) * DEG;
        // the far hills turn their long side to the line; clouds float
        if (id.startsWith('geoFarHill')) o.rotation.y = (side > 0 ? -90 : 90) * DEG + (rng() - 0.5) * 0.3;
        if (id.startsWith('geoCsCloud')) {
          o.position.y = 70 + 120 * rng();
          o.scale.y *= 0.6;
        }
        if (id === 'geoCatenaryMast') o.traverse((m) => { (m as THREE.Mesh).castShadow = (m as THREE.Mesh).isMesh; });
        this.outside.add(o);
        this.pieces.push({ object: o, z, span: band.span });
      }
    }
    this.buildVillages(registry, rng);
    // Power lines: pylons in a line across the fields on each side, wires slung between them.
    this.wireLine(registry, 'geoCsPylon', -78, 260, 9, [[-7, 22], [7, 22], [-5.2, 27], [5.2, 27], [0, 29.6]], 5.5);
    this.wireLine(registry, 'geoCsPylon', 150, 300, 8, [[-7, 22], [7, 22], [-5.2, 27], [5.2, 27], [0, 29.6]], 6);
    // The field road's wire poles on the window side.
    this.wireLine(registry, 'geoCsPole', 24, 48, 16, [[-0.7, 7.9], [0.7, 7.9]], 0.9);
    // Stone bridges over the canal, and the trucks on the road (each at its own speed, both ways).
    for (let i = 0; i < 4; i++) {
      const o = this.make(registry, 'geoCsBridge', false, false);
      o.position.set(62, GROUND_Y - 0.2, -700 + i * 350);
      this.outside.add(o);
      this.pieces.push({ object: o, z: o.position.z, span: 1400 });
    }
    const trucks = ['geoTruck', 'geoBoxTruck', 'geoTruck', 'geoBoxTruckB', 'geoTruck', 'geoBoxTruck'];
    trucks.forEach((id, i) => {
      const o = this.make(registry, id, false, false);
      const away = i % 2 === 0;
      // (the road's far lane carries traffic the train's way, the near lane against it)
      o.position.set(away ? -31.8 : -28.2, GROUND_Y + 0.03, -400 + i * 140);
      o.rotation.y = away ? Math.PI : 0;
      this.outside.add(o);
      this.pieces.push({ object: o, z: o.position.z, span: 840, drift: away ? -22 : 20 });
    });
    // The train on the other track (eight cars of the Fuxing), waiting out of sight until it comes by.
    const passing = new THREE.Group();
    for (let i = 0; i < 8; i++) {
      const car = this.make(registry, 'geoHsrTrain', false, false);
      car.rotation.y = Math.PI / 2;
      car.position.set(0, 0, i * 25.4);
      passing.add(car);
    }
    passing.position.set(-5.0, GROUND_Y + 0.35, 4000);
    passing.visible = false;
    this.outside.add(passing);
    this.passing = passing;
    // A range of low wooded hills, then the blue mountains behind them, on both sides of the line.
    for (const side of [1, -1]) {
      const near = mountainRange(side * 620, 60, 1900, side > 0 ? 11 : 12, '#bcc8b9', '#7d9784');
      const far = mountainRange(side * 1150, 150, 2600, side > 0 ? 21 : 22, '#d3dadc', '#97a9b6');
      far.renderOrder = -10;
      near.renderOrder = -9;
      this.outside.add(far, near);
      this.mountains.push(near, far);
    }
  }

  /** A strip `width` wide at `x` along the whole line (its texture streams past with the ground). */
  private strip(kind: 'road' | 'water' | 'ballast', x: number, width: number, y: number): void {
    const tex = stripTexture(kind);
    const length = 4200;
    tex.repeat.set(1, length / (kind === 'road' ? 24 : kind === 'water' ? 60 : 16));
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: kind === 'water' ? 0.35 : 1 });
    if (kind === 'water') {
      mat.emissive = new THREE.Color('#9fb7ba');
      mat.emissiveIntensity = 0.22;
    }
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, length), mat);
    toonify(mesh, true, false, false);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, y, 0);
    mesh.receiveShadow = true;
    mesh.userData.tile = length / tex.repeat.y;
    this.outside.add(mesh);
    this.extra.push(mesh);
    this.strips.push(tex);
  }

  /** Villages along the line: clusters of houses facing the line round their trees and bamboo, set back from it. */
  private buildVillages(registry: AssetRegistry, rng: () => number): void {
    const span = 1700;
    const villages = 10;
    for (let v = 0; v < villages; v++) {
      const side = v % 2 === 0 ? 1 : -1;
      const group = new THREE.Group();
      const cx = side * (70 + rng() * 160);
      const cz = -span / 2 + (v + 0.3 + rng() * 0.4) * (span / villages);
      group.position.set(cx, GROUND_Y, cz);
      const houses = 3 + Math.floor(rng() * 5);
      const far = Math.abs(cx) > 120;
      for (let h = 0; h < houses; h++) {
        const id = VILLAGE_HOUSES[Math.floor(rng() * VILLAGE_HOUSES.length)]!;
        const o = this.make(registry, id, false, false);
        // rows of houses along a lane, facing the line (more or less)
        const row = h % 2;
        o.position.set((rng() - 0.5) * 8 + row * side * 14, 0, (h - houses / 2) * 11 + (rng() - 0.5) * 4);
        o.rotation.y = ((side > 0 ? -90 : 90) + (rng() - 0.5) * 30) * DEG;
        o.scale.setScalar(far ? 1.15 : 1);
        group.add(o);
      }
      const green = 3 + Math.floor(rng() * 4);
      for (let t = 0; t < green; t++) {
        const id = VILLAGE_GREEN[Math.floor(rng() * VILLAGE_GREEN.length)]!;
        const o = this.make(registry, id, false, false);
        o.position.set((rng() - 0.5) * 26 + side * 8, 0, (rng() - 0.5) * houses * 12);
        o.rotation.y = rng() * Math.PI * 2;
        o.scale.setScalar(1 + rng() * 0.5);
        group.add(o);
      }
      this.outside.add(group);
      this.pieces.push({ object: group, z: cz, span });
    }
  }

  /** Masts of `id` at `x` every `step` metres along the line, `count` of them, with wires slung between (sagging `sag`). */
  private wireLine(registry: AssetRegistry, id: string, x: number, step: number, count: number, points: Array<[number, number]>, sag: number): void {
    const span = step * count;
    const pieces: Piece[] = [];
    for (let i = 0; i < count; i++) {
      const o = this.make(registry, id, false, false);
      const z = -span / 2 + (i + 0.5) * step;
      // (the crossarms stand across the line, the wires run along it)
      o.position.set(x, GROUND_Y, z);
      this.outside.add(o);
      const piece = { object: o, z, span };
      this.pieces.push(piece);
      pieces.push(piece);
    }
    const segs = 12;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(count * points.length * segs * 2 * 3), 3));
    const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: '#3f4448', fog: true }));
    lines.frustumCulled = false;
    this.outside.add(lines);
    this.extra.push(lines);
    this.wires.push({ pieces, points, sag, geometry });
  }

  /** The wires of a line for this frame: a sagging curve between each mast and the next one along (not across the wrap). */
  private hangWires(line: WireLine): void {
    const attr = line.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    const sorted = [...line.pieces].sort((a, b) => a.object.position.z - b.object.position.z);
    const segs = 12;
    let n = 0;
    for (let i = 0; i + 1 < sorted.length; i++) {
      const a = sorted[i]!.object.position;
      const b = sorted[i + 1]!.object.position;
      for (const [px, py] of line.points) {
        for (let s = 0; s < segs; s++) {
          for (const u of [s / segs, (s + 1) / segs]) {
            arr[n++] = a.x + px;
            arr[n++] = a.y + py - line.sag * 4 * u * (1 - u);
            arr[n++] = a.z + (b.z - a.z) * u;
          }
        }
      }
    }
    line.geometry.setDrawRange(0, n / 3);
    attr.needsUpdate = true;
  }

  /** Aspect of the drawing surface. */
  resize(aspect: number): void {
    this.camera.aspect = aspect;
    // (held upright the carriage keeps its width in view)
    this.camera.fov = portraitFov(TRAIN_FOV, aspect);
    this.camera.updateProjectionMatrix();
  }

  /**
   * One frame: the countryside streams past, the car sways and shivers on the rails (scaled by `motion`, the
   * player's camera-motion setting), and the carriage's light follows `light`.
   */
  update(dt: number, motion: number, immersive = false): void {
    if (!this.built) return;
    this.time += dt;
    this.sun.castShadow = !immersive;
    const travelDt = immersive ? dt * 0.2 : dt;
    const step = this.speed * travelDt;
    this.travelled += step;
    for (const p of this.pieces) {
      p.z += step + (p.drift ?? 0) * travelDt;
      if (p.z > p.span / 2) p.z -= p.span;
      if (p.z < -p.span / 2) p.z += p.span;
      p.object.position.z = p.z;
    }
    for (const line of this.wires) this.hangWires(line);
    for (const m of this.mountains) {
      const period = m.userData.period as number;
      m.position.z = this.travelled % period;
    }
    if (this.fields) this.fields.offset.y = (this.travelled / 220) % 1;
    for (const s of this.extra) {
      const tile = s.userData.tile as number | undefined;
      if (tile && (s as THREE.Mesh).material) {
        const map = ((s as THREE.Mesh).material as THREE.MeshStandardMaterial).map;
        if (map) map.offset.y = (this.travelled / tile) % 1;
      }
    }
    // The train on the other track: every half minute or so it rushes by against us.
    if (this.passing) {
      if (this.time > this.passingNext && this.passingZ === Infinity) this.passingZ = -900;
      if (this.passingZ !== Infinity) {
        this.passingZ += (this.speed + 55) * travelDt;
        this.passing.position.z = this.passingZ;
        this.passing.visible = true;
        if (this.passingZ > 700) {
          this.passingZ = Infinity;
          this.passing.visible = false;
          this.passingNext = this.time + 28 + 10 * Math.sin(this.time);
        }
      }
    }
    const t = this.time;
    // A slow roll and lateral sway, and the fine shiver of the bogies.
    const roll = (Math.sin(t * 0.83) * 0.22 + Math.sin(t * 2.1 + 1.3) * 0.07) * DEG;
    const lateral = Math.sin(t * 0.83 + 0.6) * 0.006 + Math.sin(t * 3.7) * 0.0015;
    const shiver = Math.sin(t * 23.0) * 0.0006 + Math.sin(t * 31.0 + 2) * 0.0004;
    this.car.rotation.z = roll * motion;
    this.car.position.x = lateral * motion;
    this.car.position.y = shiver * motion;
    this.sky.position.copy(this.camera.getWorldPosition(this.sky.position));
    const l = Math.max(0, Math.min(1, this.light));
    this.sun.intensity = 2.35 * (0.35 + 0.65 * l);
    this.hemi.intensity = 0.95 * (0.3 + 0.7 * l);
  }

  dispose(): void {
    for (const o of this.owned) {
      o.parent?.remove(o);
      disposeObject(o);
    }
    this.owned.length = 0;
    this.pieces.length = 0;
    for (const w of this.wires) w.geometry.dispose();
    this.wires.length = 0;
    for (const m of [...this.mountains, ...this.extra]) {
      m.parent?.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.mountains.length = 0;
    this.extra.length = 0;
    for (const s of this.strips) s.dispose();
    this.strips.length = 0;
    if (this.passing) {
      this.passing.parent?.remove(this.passing);
      this.passing = null;
    }
    if (this.ground) {
      this.ground.geometry.dispose();
      this.ground.material.dispose();
      this.ground = null;
    }
    this.fields?.dispose();
    this.fields = null;
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.built = false;
  }
}
