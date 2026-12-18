import * as THREE from 'three';
import type { BarStackConfig, DataEventConfig, DataStageConfig, DatasetConfig, FigureRole, StatisticsConfig, TextConfig } from '../core/Config';
import { clamp, DEG, easeInOutCubic, easeOutBack, easeOutCubic, lerp, mulberry32, smoothstep } from '../core/math';
import { fill as fillSlots, formatQuantity, formatYear, isCJK, t as localize, tr, type Vars } from '../i18n';
import type { AssetRegistry } from '../assets/AssetRegistry';
import { getShapeGeometry } from '../assets/Primitives';
import { InstancedSet } from '../effects/InstancedSet';
import type { ParticleSystem } from '../effects/Particles';
import { createFrame, type PlanetPath } from '../player/PlanetPath';
import { CHINA_DOTS } from '../data/chinaDots';
import { FIGURE_ROLES, figureAccessoryGeometry } from './DataFigures';
import { DataStageProps, type StageBlock } from './DataStage';
import { DATA_OWNER, type SpatialTextSystem, type TextHandle } from './SpatialTextSystem';
import { textLineCount, textWidthEm } from './TextRenderer';

const PERSON_H = 1.0;
const CAPACITY = 180;
const ASSET_CAPACITY = 400;
/** Width of a chart column. */
const BAR_W = 1.3;
/** Height of the lowest bleacher row (the rows above rise by half the figure spacing each). */
const STAND_BASE = 0.14;
/** Walking pace of the figures (m/s) and their gait. */
const WALK_SPEED = 1.9;
/** A share that walks off into its own group: block columns and spacing on the ground. */
const BLOCK_COLS = 8;
const BLOCK_SPACING = 0.52;
const OWNER = DATA_OWNER;
/**
 * Paced shows (see core/Pace): a chart is taken away no sooner than this after its figures stand; a player still
 * looking at the numbers when their time is up keeps them up to READ_GRACE seconds more; figures fade away in about
 * FIGURE_EXIT seconds (their own animation, never hurried).
 */
const SETTLE_HOLD = 0.5;
const READ_GRACE = 2.5;
const FIGURE_EXIT = 1.85;
/** Seconds a paced chart's label takes to show (the hold counts from when it is there to be read). */
const LABEL_WRITE = 0.35;

/** The data timing a memory's pace sets (seconds), see core/Pace. */
export interface DataPace {
  /** The chart takes shape. */
  enter: number;
  /** Its numbers stay to be read. */
  hold: number;
  /** It clears away. */
  exit: number;
  /** In the place: the player is not slowed, and the memory stays until the chart clears. */
  inPlace: boolean;
}

/** Seconds to read a caption in the language shown (a paced chart stays up until then: see stageDone). */
function readingTime(text: string): number {
  const n = isCJK() ? [...text.replace(/\s+/g, '')].length : text.split(/\s+/).filter(Boolean).length * 2.4;
  return clamp(1.5 + n * 0.14, 2.5, 12);
}

interface Person {
  active: boolean;
  fromS: number; fromX: number; fromH: number;
  toS: number; toX: number; toH: number;
  s: number; x: number; h: number;
  t: number; dur: number; delay: number; arc: number;
  scale: number; scaleFrom: number; scaleTo: number;
  color: THREE.Color; colorFrom: THREE.Color; colorTo: THREE.Color; colorT: number; colorDelay: number;
  hop: number; phase: number;
  /** Occupation accessory worn (index into FIGURE_ROLES, -1 none), the next one and when it switches. */
  role: number; nextRole: number; roleDelay: number; rolePop: number;
  /** The current move is a walk (gait, facing the way it goes) rather than a hop through the air. */
  walk: boolean;
  /** Pop-in of a figure that walks in (0..1). */
  grow: number;
  /** Facing (degrees; 0 = toward the player) and the facing it turns to when it stands. */
  yaw: number; faceYaw: number;
  /** Gait phase, and when a cheer started (-1: not cheering). */
  step: number; cheer: number;
}

interface Bar {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  s: number;
  x: number;
  height: number;
  cur: number;
  delay: number;
  value: number;
  /** Seconds the column takes to rise. */
  rise: number;
  /** The themed objects stacked in the column, from the bottom up. */
  stack: InstancedSet | null;
  /** Layers of the stack already at rest (each landing sounds once). */
  landed?: number;
}

/** Ground area (absolute arc length / lateral offset) a data sequence occupies; scene props there make way. */
export interface DataFootprint {
  s0: number;
  s1: number;
  x0: number;
  x1: number;
  /** Highest point of the charts (metres above the ground). */
  top: number;
}

export interface DataHooks {
  caption(title: string, body: string, source?: string): void;
  hideCaption(): void;
  sound(name: string): void;
  focus(world: THREE.Vector3): void;
  setSlowWalk(scale: number): void;
  stage(index: number, type: string): void;
  /** The player is looking toward this point (reading what stands there). */
  looking?(world: THREE.Vector3): boolean;
}

export interface DataPlayRequest {
  nodeId: string;
  nodeStart: number;
  /** Absolute arc length of the anchor (defaults to nodeStart + cfg.anchor.s). */
  anchorS?: number;
  /** Player position when the sequence starts (keeps the viewing stop in front of the player). */
  playerS?: number;
  cfg: DataEventConfig;
  gather: THREE.Vector3[];
  onRestore?: (t: number) => void;
  /** Scene props inside the area step aside while the charts are shown (null: they may return). */
  makeRoom?: (area: DataFootprint | null) => void;
  /**
   * How far along the road (metres, either way) the charts should move so their area stands clear of the scene's
   * fixed structures (a yard's walls, a doorway); 0 keeps them where the anchor puts them.
   */
  fitAnchor?: (area: DataFootprint) => number;
  /** The memory's pace for its data (null: the stages' own durations and schedule). */
  pace?: DataPace | null;
  onDone: () => void;
}

/** One unit position of a pictograph (absolute path coordinates, optional explicit orientation). */
interface UnitSlot {
  s: number;
  x: number;
  h: number;
  q: THREE.Quaternion | null;
  /** 0..1 when the unit appears (default: its place in the list). */
  order?: number;
}

/** Unit positions plus the chart extents relative to the anchor (ds forward, |dx| sideways, h up). */
interface UnitLayout {
  slots: UnitSlot[];
  /** Drawn with the chart but not counted (the South China Sea inset of a map). */
  decor?: UnitSlot[];
  front: number;
  back: number;
  halfWidth: number;
  top: number;
  bottom: number;
  cols: number;
  rows: number;
  spacing: number;
  /** People grids: height of the lowest bleacher row (0 = standing on the ground). */
  base: number;
}

interface UnitCounts {
  ds: DatasetConfig | undefined;
  key: string;
  value: number;
  /** Number of units, possibly fractional (the last unit is drawn partly). */
  count: number;
  /** Highlighted units, possibly fractional. */
  part: number;
  partValue: number;
}

/** A data text (the Chinese of node.json) in the current language, its `{slots}` filled — numbers the language's way. */
function fill(template: string | undefined, vars: Vars): string {
  if (!template) return '';
  return fillSlots(localize(template), vars);
}

function valueOf(ds: DatasetConfig | undefined, key: string | undefined): number {
  if (!ds || key === undefined) return 0;
  const v = ds.values[key];
  return typeof v === 'number' ? v : 0;
}

function labelOf(ds: DatasetConfig | undefined, key: string): string {
  return tr(ds?.labels?.[key] ?? key);
}

function yearLabel(ds: DatasetConfig | undefined, key: string): string {
  const label = ds?.labels?.[key];
  if (label !== undefined) return tr(label);
  return /^\d{4}$/.test(key) ? formatYear(key) : tr(key);
}

/**
 * Lines and width (in its size) of a 3D label of 16 characters a line: counted as the Chinese was laid out, measured
 * in a language written with spaces.
 */
function labelLines(text: string): number {
  return isCJK() ? Math.max(1, Math.ceil([...text].length / 16)) : textLineCount(text, { style: 'label', maxChars: 16 });
}

function labelWidth(text: string): number {
  return isCJK() ? Math.min(16, [...text].length) * 0.95 : textWidthEm(text, { style: 'label', maxChars: 16 });
}

/** Highlighted units: the first `part` (start) or the last `part` (end) of `n` slots. */
function inPart(i: number, n: number, part: number, from: 'start' | 'end'): boolean {
  if (from === 'end') return i >= n - Math.round(part);
  return i < Math.floor(part) || (i === Math.floor(part) && part - Math.floor(part) > 0.01);
}

/** Environmental data: units drawn with scene assets (containers, screens, plots, clock ticks) instead of figures. */
interface AssetGrid {
  signature: string;
  /** Stage that last laid the chart out (only it writes the chart's labels). */
  stage: number;
  total: number;
  off: InstancedSet;
  on: InstancedSet;
  decor: InstancedSet | null;
  /** Appearance and switch timers per unit. */
  appear: number[];
  switchAt: number[];
  /** Unit size (the last unit of a fractional count is smaller) and highlight size. */
  size: number[];
  onScale: number[];
  t: number;
  part: number;
  labels: Array<{ text: string; ds: number; dx: number; h: number; style: TextConfig['style']; size: number }>;
  fade: number;
  /** The chart folds away smoothly when a later stage (bars) takes over. */
  fadeTo: number;
  /** Seconds a unit takes to pop up and to switch on; when the decor shows (and over how long), and the labels. */
  grow: number;
  switchDur: number;
  decorAt: number;
  decorDur: number;
  labelAt: number;
}

const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _qRoll = new THREE.Quaternion();
const _zAxis = new THREE.Vector3(0, 0, 1);
const _s = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _vel = new THREE.Vector3();
const _jit = new THREE.Vector3();
const _radial = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _back = new THREE.Vector3();
const _xAxis = new THREE.Vector3();
const _frame = createFrame();
const _pop = new THREE.Matrix4();
const _acc = new THREE.Matrix4();
const SPARK = new THREE.Color('#ffe2b0');

function roleIndex(role: FigureRole | undefined): number {
  return role ? (FIGURE_ROLES as readonly string[]).indexOf(role) : -1;
}

/** Signed shortest turn from angle a to b (degrees). */
function turn(a: number, b: number): number {
  return ((((b - a) % 360) + 540) % 360) - 180;
}

/** A position in path coordinates (absolute arc length, lateral offset, height). */
interface Spot {
  s: number;
  x: number;
  h: number;
}

/** The figures of a split share: where each one walks to, where the rest go, the furniture and the group labels. */
interface SplitPlan {
  signature: string;
  /** Targets of figure i of the share (i < part) and of figure i of the rest (indexed n - 1 - i, stable as the share grows). */
  partSlots: Spot[];
  restSlots: Spot[];
  /** Figures that walk away into the distance instead of standing in a group. */
  leave: boolean;
  /** The share rises into the air above its seats. */
  lift: boolean;
  /** Bleachers stay up (the rest keep their seats). */
  keepStands: boolean;
  steps: StageBlock[];
  /** Figures of the share that have already crossed over. */
  done: number;
}

/**
 * Turns a memory into numbers: transformed objects become people (one figure
 * per unit of a real statistic), people regroup into proportion grids and
 * merge into 3D bars, scene objects stack into unit charts (containers, video
 * windows, clock ticks, land plots), then everything dissolves into light
 * while the scene returns to reality. Stages, datasets and captions all come
 * from config; every chart stands in the world in front of the player.
 */
export class DataVisualizationSystem {
  readonly group = new THREE.Group();
  private readonly path: PlanetPath;
  private readonly texts: SpatialTextSystem;
  private readonly particles: ParticleSystem;
  private readonly hooks: DataHooks;
  private readonly registry: AssetRegistry;
  private stats: StatisticsConfig;
  private readonly mesh: THREE.InstancedMesh;
  /** One instanced accessory mesh per occupation, posed with the figures that wear it. */
  private readonly roleMeshes: THREE.InstancedMesh[] = [];
  private readonly roleCounts: number[] = [];
  private readonly people: Person[] = [];
  /** Bleachers, staircase, platform, spotlight and thrown caps of the people charts. */
  private readonly props: DataStageProps;
  private stands: { signature: string } | null = null;
  private split: SplitPlan | null = null;
  /** "Me" among the figures: a spotlight and the label follow it. */
  private me = -1;
  private meLabel: TextHandle | null = null;
  /** Labels over the groups of a split, shown once the share has walked over. */
  private splitLabels: Array<{ text: string; at: Spot; size: number }> = [];
  private readonly bars: Bar[] = [];
  private labels: TextHandle[] = [];
  private req: DataPlayRequest | null = null;
  private stageIndex = -1;
  private stageTime = 0;
  private stageFlags = new Set<string>();
  private restoreT = 0;
  private time = 0;
  private gatherPool: Array<{ s: number; x: number; h: number }> = [];
  private crowdSlots: Array<{ s: number; x: number; h: number }> = [];
  private crowdInfo: { nA: number; nB: number; back: number; half: number; textA: string; textB: string; legend: string } | null = null;
  private crowdLabel: TextHandle | null = null;
  private proportionInfo: {
    total: number; part: number; from: 'start' | 'end'; cols: number;
    labels: Array<{ text: string; ds: number; dx: number; h: number; size: number; style: TextConfig['style'] }>;
    /** Split of this stage (and whether it carries on the previous one), the share that walks, when the walk starts and its labels show. */
    plan: SplitPlan | null; carry: boolean; share: number; highlightEnd: number; labelsAt: number;
    /** Label of "me" (the first highlighted figure), or ''. */
    meText: string;
  } | null = null;
  private barInfo: { keys: string[]; unit: string; ds: DatasetConfig | undefined } | null = null;
  private grid: AssetGrid | null = null;
  private anchorAbs = 0;
  /** While a sequence plays the player stops in front of it instead of walking through the chart. */
  private viewStopS = Infinity;
  private area: DataFootprint | null = null;
  private personColor = new THREE.Color('#f3e9da');
  private highlightColor = new THREE.Color('#f0875a');
  private barColors: string[] = ['#efe2cd', '#f6b787', '#ef8259'];
  private readonly assetTops = new Map<string, number>();
  /** The memory's pace for this show (null: every stage its own duration and schedule, as authored). */
  private pace: DataPace | null = null;
  /** Seconds since the show began, and from when the memory winds back (in place: once the chart clears). */
  private showTime = 0;
  private restoreFrom = 0;
  /** A paced chart: when its numbers showed and its figures stood (stage time), how long the player has looked at it. */
  private labelsAt = Infinity;
  private settledAt = Infinity;
  private seen = 0;
  /** The caption on screen: when it showed, and how long the last one stays up once its chart has gone. */
  private captionAt = 0;
  private captionBody = '';
  private captionLeft = 0;
  /** A paced show's closing words (a dissipate's caption), shown once the caption before them has been read. */
  private queuedCaption: { title: string; body: string; source?: string } | null = null;
  /** The memory whose ended show left its caption up (see captionLingering). */
  private lingerNode = '';

  constructor(path: PlanetPath, texts: SpatialTextSystem, particles: ParticleSystem, stats: StatisticsConfig, registry: AssetRegistry, hooks: DataHooks) {
    this.path = path;
    this.registry = registry;
    this.texts = texts;
    this.particles = particles;
    this.stats = stats;
    this.hooks = hooks;
    this.group.name = 'data-viz';
    const geo = getShapeGeometry('person', [PERSON_H]);
    const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.55, emissive: new THREE.Color('#fff0dd'), emissiveIntensity: 0.32 });
    // The soft glow takes each figure's own colour: a highlighted share stays its colour even in bright sun.
    mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n#ifdef USE_COLOR\n  totalEmissiveRadiance *= vColor;\n#endif');
    };
    mat.customProgramCacheKey = () => 'data-figure';
    this.mesh = new THREE.InstancedMesh(geo, mat, CAPACITY);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    for (let i = 0; i < CAPACITY; i++) {
      this.people.push({
        active: false, fromS: 0, fromX: 0, fromH: 0, toS: 0, toX: 0, toH: 0, s: 0, x: 0, h: 0,
        t: 1, dur: 1, delay: 0, arc: 0, scale: 0, scaleFrom: 0, scaleTo: 0,
        color: new THREE.Color(), colorFrom: new THREE.Color(), colorTo: new THREE.Color(), colorT: 1, colorDelay: 0,
        hop: 0, phase: Math.random() * 6.28,
        role: -1, nextRole: -1, roleDelay: 0, rolePop: 0,
        walk: false, grow: 1, yaw: 0, faceYaw: 0, step: Math.random() * 6.28, cheer: -1,
      });
      this.mesh.setColorAt(i, this.personColor);
    }
    this.group.add(this.mesh);
    const accessories = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.65 });
    const screen = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, emissive: new THREE.Color('#9fdcff'), emissiveIntensity: 1.4 });
    for (const role of FIGURE_ROLES) {
      const acc = new THREE.InstancedMesh(figureAccessoryGeometry(role), role === 'phone' ? screen : accessories, CAPACITY);
      acc.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      acc.castShadow = true;
      acc.receiveShadow = true;
      acc.frustumCulled = false;
      acc.count = 0;
      acc.name = `figure:${role}`;
      this.roleMeshes.push(acc);
      this.roleCounts.push(0);
      this.group.add(acc);
    }
    this.props = new DataStageProps(path);
    this.group.add(this.props.group);
  }

  setStatistics(stats: StatisticsConfig): void {
    this.stats = stats;
  }

  get playing(): boolean {
    return this.req !== null;
  }

  /** Furthest arc length the player may walk while a sequence plays (Infinity otherwise). */
  get holdS(): number {
    return this.viewStopS;
  }

  get currentNode(): string | null {
    return this.req?.nodeId ?? null;
  }

  /** Ground area of the sequence that is playing (null when idle). */
  get footprint(): DataFootprint | null {
    return this.area;
  }

  play(req: DataPlayRequest): void {
    this.stop(true);
    this.req = req;
    this.stageIndex = -1;
    this.restoreT = req.onRestore ? 0 : 1;
    this.pace = req.pace ?? null;
    this.showTime = 0;
    // In place: the memory is still there while its numbers show, and winds back as the chart clears.
    this.restoreFrom = this.pace?.inPlace || req.cfg.restoreAt === 'clear' ? Infinity : 0;
    if (this.captionLeft > 0) this.hooks.hideCaption();
    this.captionLeft = 0;
    this.captionBody = '';
    this.queuedCaption = null;
    const palette = req.cfg.palette;
    this.personColor.set(palette?.person ?? '#f3e9da');
    this.highlightColor.set(palette?.highlight ?? '#f0875a');
    this.barColors = palette?.bars ?? ['#efe2cd', '#f6b787', '#ef8259'];
    this.anchorAbs = req.anchorS ?? req.nodeStart + req.cfg.anchor.s;
    this.area = this.computeFootprint(req.cfg);
    // Walls and gates stay where they are: the charts move until they stand clear of them.
    const shift = req.fitAnchor?.(this.area) ?? 0;
    if (shift !== 0) {
      this.anchorAbs += shift;
      this.area = this.computeFootprint(req.cfg);
    }
    const anchorS = this.anchorAbs;
    this.viewStopS = req.playerS === undefined ? Infinity : Math.max(anchorS - 1.2, req.playerS + 0.8);
    req.makeRoom?.(this.area);
    this.texts.setDataZone({ s0: this.area.s0, s1: this.area.s1, top: this.area.top, owner: req.nodeId });
    this.gatherPool = req.gather.map((w) => this.path.worldToLocal(w, anchorS));
    for (const w of req.gather.slice(0, 40)) {
      for (let k = 0; k < 3; k++) {
        _vel.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(1.4).addScaledVector(w.clone().normalize(), 0.8);
        this.particles.emit(w, _vel, 1.2 + Math.random(), 0.18, 0.04, SPARK, 1, 1.2);
      }
    }
    if (req.cfg.focus) {
      this.path.localToWorld(anchorS + 2.5, req.cfg.anchor.x, 1.2, _p);
      this.hooks.focus(_p.clone());
    }
    this.hooks.setSlowWalk(this.pace?.inPlace ? 1 : req.cfg.slowWalk ?? 1);
    this.hooks.sound(req.gather.length > 0 ? 'gather' : 'reveal');
    this.nextStage();
  }

  /** `keepCaption`: the show ran its course and its caption stays a little longer to be read (see finish). */
  stop(silent = false, keepCaption = false): void {
    const req = this.req;
    for (const handle of this.labels) this.texts.remove(handle);
    this.labels = [];
    for (const bar of this.bars) {
      this.group.remove(bar.mesh);
      bar.mesh.material.dispose();
      bar.stack?.dispose();
    }
    this.bars.length = 0;
    this.disposeGrid();
    for (const p of this.people) {
      p.active = false;
      p.scale = 0;
      p.role = -1;
      p.nextRole = -1;
      p.cheer = -1;
    }
    this.mesh.count = 0;
    for (const acc of this.roleMeshes) acc.count = 0;
    this.props.clear();
    this.stands = null;
    this.split = null;
    this.me = -1;
    this.meLabel = null;
    this.splitLabels = [];
    this.req = null;
    this.stageIndex = -1;
    this.viewStopS = Infinity;
    this.area = null;
    this.texts.setDataZone(null);
    this.hooks.setSlowWalk(1);
    req?.makeRoom?.(null);
    // A sequence cut short (the node unloads, a save is resumed) never leaves its caption behind.
    if (req && !keepCaption) {
      this.captionLeft = 0;
      this.queuedCaption = null;
      this.hooks.hideCaption();
    }
    if (req && !silent) req.onRestore?.(1);
  }

  /** Show a caption (the stage's words), noting when, for the time it takes to read. */
  private caption(body: string): void {
    const req = this.req;
    if (!req) return;
    this.showCaption({ title: this.captionTitle, body, source: req.cfg.source });
  }

  private showCaption(c: { title: string; body: string; source?: string }): void {
    this.captionAt = this.time;
    this.captionBody = tr(c.body);
    this.captionLeft = 0;
    this.hooks.caption(c.title, c.body, c.source);
  }

  /** Seconds the caption on screen still needs to be read. */
  private captionRemaining(): number {
    return this.captionBody ? readingTime(this.captionBody) - (this.time - this.captionAt) : 0;
  }

  private dataset(stage: DataStageConfig): DatasetConfig | undefined {
    return stage.dataset ? this.stats.datasets[stage.dataset] : undefined;
  }

  private get anchorS(): number {
    return this.anchorAbs;
  }

  /** Caption title; later statistics are marked as looked back on. */
  private get captionTitle(): string {
    const cfg = this.req?.cfg;
    if (!cfg) return '';
    return cfg.retrospective ? localize('时代资料回看 · {title}', { title: tr(cfg.title) }) : cfg.title;
  }

  private get anchorX(): number {
    return this.req?.cfg.anchor.x ?? 0;
  }

  private label(text: string, ds: number, dx: number, h: number, style: TextConfig['style'], size?: number): TextHandle {
    this.path.localToWorld(this.anchorS + ds, this.anchorX + dx, h, _p);
    // A paced chart's numbers are there at once, to be read for as long as the show holds them (not written in).
    const writeTime = this.pace ? LABEL_WRITE : undefined;
    const handle = this.texts.addAt({ id: `L${this.labels.length}-${Math.random().toString(36).slice(2, 7)}`, text, s: 0, style, size, hold: 0, maxChars: 16, writeTime }, _p, OWNER);
    this.texts.trigger(handle);
    this.labels.push(handle);
    return handle;
  }

  /** Height of a label's centre so that it sits just below another label centred at `h`. */
  private below(aboveText: string, aboveSize: number, h: number, size: number): number {
    const lines = labelLines(aboveText);
    return h - lines * aboveSize * 0.72 - size * 0.85;
  }

  private fadeLabels(): void {
    for (const handle of this.labels) this.texts.fade(handle);
  }

  private nextStage(): void {
    const req = this.req;
    if (!req) return;
    this.stageIndex++;
    // (stages switched off in the console are passed over)
    while (req.cfg.stages[this.stageIndex]?.skip) this.stageIndex++;
    this.stageTime = 0;
    this.stageFlags.clear();
    this.labelsAt = Infinity;
    this.settledAt = Infinity;
    this.seen = 0;
    const stage = req.cfg.stages[this.stageIndex];
    if (!stage) {
      this.finish();
      return;
    }
    if (stage.type === 'dissipate' && this.restoreFrom === Infinity) this.restoreFrom = this.showTime;
    this.hooks.stage(this.stageIndex, stage.type);
    switch (stage.type) {
      case 'crowd': this.enterCrowd(stage); break;
      case 'proportion': if (stage.asset) this.enterAssetUnits(stage, this.proportionCounts(stage)); else this.enterPeopleUnits(stage, this.proportionCounts(stage)); break;
      case 'units': if (stage.asset) this.enterAssetUnits(stage, this.unitCounts(stage)); else this.enterPeopleUnits(stage, this.unitCounts(stage)); break;
      case 'bars': this.enterBars(stage); break;
      case 'dissipate': this.enterDissipate(stage); break;
      default: if (stage.caption) this.caption(stage.caption); break;
    }
  }

  private finish(): void {
    const req = this.req;
    if (!req) return;
    // A paced show is short: its caption (the whole sentence, the source) stays up until it can have been read,
    // while the player walks on; the next caption, or anything cut short, takes it away.
    const linger = this.pace ? this.captionRemaining() : 0;
    const keep = linger > 0.3 || this.queuedCaption !== null;
    this.stop(true, keep);
    if (keep) {
      this.captionLeft = Math.max(0.01, linger);
      this.lingerNode = req.nodeId;
    } else this.hooks.hideCaption();
    req.onRestore?.(1);
    req.onDone();
  }

  /** The console: the show playing now ends here, as if it had run its course (its memory carries on). */
  endNow(): void {
    this.finish();
  }

  /** The caption of a paced show that has ended is still up to be read (or its closing words wait their turn). */
  get captionLingering(): boolean {
    return this.req === null && (this.captionLeft > 0 || this.queuedCaption !== null);
  }

  /** The memory whose show left that caption. */
  get captionNode(): string {
    return this.lingerNode;
  }

  /** The player has moved on into the next memory: the last show's caption makes way for what is there. */
  dropCaption(): void {
    if (!this.captionLingering) return;
    this.captionLeft = 0;
    this.queuedCaption = null;
    this.captionBody = '';
    this.hooks.hideCaption();
  }

  // ---- counts & layouts ----------------------------------------------------------

  /** Proportion stage: `total` units, the share `value × scale` of them highlighted. */
  private proportionCounts(stage: DataStageConfig): UnitCounts {
    const ds = this.dataset(stage);
    const key = stage.key ?? Object.keys(ds?.values ?? {})[0] ?? '';
    const value = valueOf(ds, key);
    const total = clamp(Math.round(stage.layout === 'map' ? CHINA_DOTS.cells.length : stage.total ?? 100), 1, stage.asset ? ASSET_CAPACITY : CAPACITY);
    const part = clamp(value * (stage.scale ?? 1) * total, 0, total);
    return { ds, key, value, count: total, part, partValue: value };
  }

  /** Units stage: one unit per `unitValue` of the statistic; `partKey` / `partValue` is highlighted. */
  private unitCounts(stage: DataStageConfig): UnitCounts {
    const ds = this.dataset(stage);
    const key = stage.key ?? Object.keys(ds?.values ?? {})[0] ?? '';
    const value = valueOf(ds, key);
    const unit = Math.max(1e-6, stage.unitValue ?? 1);
    const cap = stage.asset ? ASSET_CAPACITY : CAPACITY;
    const count = clamp(value / unit, 0.01, cap);
    const partValue = stage.partValue ?? (stage.partKey !== undefined ? valueOf(ds, stage.partKey) : value);
    return { ds, key, value, count, part: clamp(partValue / unit, 0, count), partValue };
  }

  /** Slots to draw: whole figures for people; for objects a last unit (smaller, but on a wall) shows a fraction of at least 0.2. */
  private slotCount(c: UnitCounts, people: boolean): number {
    if (people) return Math.max(1, Math.round(c.count));
    const whole = Math.floor(c.count + 1e-6);
    return Math.max(1, c.count - whole >= 0.2 ? whole + 1 : whole);
  }

  /** Height of an asset's top (unit charts stand their labels above it). */
  private assetTop(id: string): number {
    let top = this.assetTops.get(id);
    if (top === undefined) {
      top = 0.3;
      for (const part of this.registry.instancedParts(id)) {
        if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
        top = Math.max(top, part.geometry.boundingBox?.max.y ?? 0);
      }
      if (this.registry.ready([id])) this.assetTops.set(id, top);
    }
    return top;
  }

  private countsFor(stage: DataStageConfig): UnitCounts | null {
    if (stage.type === 'proportion') return this.proportionCounts(stage);
    if (stage.type === 'units') return this.unitCounts(stage);
    return null;
  }

  /** Orientation of a clock-face tick: +Y points outward from the centre, +Z faces the player. */
  private ringQuaternion(s: number, x: number, theta: number, out: THREE.Quaternion): THREE.Quaternion {
    this.path.localFrame(s, x, 0, _frame);
    _radial.copy(_frame.right).multiplyScalar(Math.sin(theta)).addScaledVector(_frame.up, Math.cos(theta));
    _back.copy(_frame.tangent).negate();
    _xAxis.crossVectors(_radial, _back).normalize();
    _m.makeBasis(_xAxis, _radial, _back);
    return out.setFromRotationMatrix(_m);
  }

  /** Unit positions for a pictograph of `n` units (people stand on bleacher rows; assets follow the stage layout). */
  private unitLayout(n: number, stage: DataStageConfig, people: boolean, shift = 0): UnitLayout {
    const layout = people ? 'grid' : stage.layout ?? 'grid';
    const spacing = stage.spacing ?? (people ? 0.78 : 1.1);
    const d0 = (stage.distance ?? (people ? 1.0 : 1.2)) + shift;
    const slots: UnitSlot[] = [];
    const aS = this.anchorS;
    const aX = this.anchorX;
    if (layout === 'ring') {
      const ring = Math.max(n, stage.ringUnits ?? n);
      const R = stage.radius ?? 1.5;
      const base = stage.base ?? R + 0.45;
      for (let i = 0; i < n; i++) {
        const theta = (i / ring) * Math.PI * 2;
        const x = aX + Math.sin(theta) * R;
        slots.push({ s: aS + d0, x, h: base + Math.cos(theta) * R, q: this.ringQuaternion(aS + d0, aX, theta, new THREE.Quaternion()) });
      }
      return { slots, front: d0 - 0.4, back: d0 + 0.4, halfWidth: R + 0.3, top: base + R + 0.3, bottom: base - R - 0.3, cols: n, rows: 1, spacing, base: 0 };
    }
    if (layout === 'map') {
      // A dot map standing like a wall: the dots light in a scattered order (a share of the whole country, not
      // where), appearing from the top down.
      const map = CHINA_DOTS;
      const rowSpacing = stage.rowSpacing ?? spacing;
      const base = stage.base ?? 0.5;
      const at = (c: number, r: number): UnitSlot => ({
        s: aS + d0,
        x: aX + (c - (map.cols - 1) / 2) * spacing,
        h: base + (map.rows - 1 - r) * rowSpacing,
        q: null,
        order: r / map.rows,
      });
      const rng = mulberry32(2025);
      const cells = map.cells.map(([c, r]) => ({ c, r, k: rng() }));
      cells.sort((a, b) => a.k - b.k);
      for (let i = 0; i < Math.min(n, cells.length); i++) slots.push(at(cells[i]!.c, cells[i]!.r));
      const decor = map.decor.map(([c, r]) => at(c, r));
      return {
        slots, decor, front: d0 - 0.6, back: d0 + 0.6,
        halfWidth: ((map.cols - 1) / 2) * spacing + spacing * 0.6,
        top: base + map.rows * rowSpacing, bottom: base, cols: map.cols, rows: map.rows, spacing, base: 0,
      };
    }
    if (layout === 'wall') {
      const cols = Math.max(1, stage.columns ?? Math.ceil(Math.sqrt(n)));
      const rowSpacing = stage.rowSpacing ?? spacing;
      const base = stage.base ?? 0;
      for (let i = 0; i < n; i++) {
        const r = Math.floor(i / cols);
        const c = i % cols;
        slots.push({ s: aS + d0, x: aX + (c - (cols - 1) / 2) * spacing, h: base + r * rowSpacing, q: null });
      }
      const rows = Math.ceil(n / cols);
      return { slots, front: d0 - 0.6, back: d0 + 0.6, halfWidth: ((cols - 1) / 2) * spacing + spacing * 0.6, top: base + rows * rowSpacing, bottom: base, cols, rows, spacing, base: 0 };
    }
    const cols = layout === 'line' ? n : Math.max(1, stage.columns ?? Math.ceil(Math.sqrt(n)));
    const base = people && this.standsOn(stage) ? STAND_BASE : 0;
    for (let i = 0; i < n; i++) {
      const r = layout === 'line' ? i : Math.floor(i / cols);
      const c = layout === 'line' ? 0 : i % cols;
      slots.push({
        s: aS + d0 + r * spacing,
        x: layout === 'line' ? aX : aX + (c - (cols - 1) / 2) * spacing,
        h: people ? base + r * spacing * 0.5 : 0,
        q: null,
      });
    }
    const rows = layout === 'line' ? n : Math.ceil(n / cols);
    const depth = (rows - 1) * spacing;
    return {
      slots,
      front: d0 - spacing * 0.6,
      back: d0 + depth + spacing * 0.6,
      halfWidth: layout === 'line' ? spacing * 0.6 : ((cols - 1) / 2) * spacing + spacing * 0.6,
      top: people ? base + depth * 0.5 + PERSON_H : stage.asset ? this.assetTop(stage.asset) : 0.3,
      bottom: 0,
      cols,
      rows,
      spacing,
      base,
    };
  }

  /** People grids stand on bleachers unless the stage says otherwise. */
  private standsOn(stage: DataStageConfig): boolean {
    return !stage.asset && stage.stands !== false;
  }

  /** Largest share of this stage and the following stages that carry the same split (the destination is sized for it). */
  private maxShare(stages: readonly DataStageConfig[], index: number): number {
    const first = stages[index];
    if (!first?.split) return 0;
    const key = JSON.stringify(first.split);
    let share = 0;
    for (let k = index; k < stages.length; k++) {
      const st = stages[k]!;
      if (st.skip) continue;
      if (k > index && (st.type !== first.type || JSON.stringify(st.split) !== key)) break;
      const c = this.countsFor(st);
      if (c) share = Math.max(share, Math.round(c.part));
    }
    return share;
  }

  /** Extra distance the bleachers keep from the player when the share steps out in front of them. */
  private splitShift(stage: DataStageConfig, n: number, share: number, cols: number): number {
    if (stage.split?.part !== 'front') return 0;
    const perRow = Math.max(1, Math.min(cols, n));
    return 1.1 + 0.55 * (Math.ceil(share / perRow) - 1);
  }

  /**
   * Destinations of a split, relative to the bleachers: `share` places for the highlighted figures (filled in
   * order as later stages add more) and `n` places for the rest when they move as well.
   */
  private splitPlan(stage: DataStageConfig, lay: UnitLayout, n: number, share: number): SplitPlan {
    const split = stage.split!;
    const aX = this.anchorX;
    const partSlots: Spot[] = [];
    const restSlots: Spot[] = [];
    const steps: StageBlock[] = [];
    const sp = lay.spacing;
    const frontS = this.anchorS + lay.front + sp * 0.6;
    const restMoves = split.rest === 'left' || split.rest === 'right';
    // With everyone moving the bleachers fold and the two groups take either side of the road; otherwise the
    // share's block stands beside the bleachers.
    const sideStart = restMoves ? 1.0 : lay.halfWidth + 0.75;
    const block = (side: number, count: number, out: Spot[]) => {
      for (let k = 0; k < count; k++) {
        const r = Math.floor(k / BLOCK_COLS);
        const c = k % BLOCK_COLS;
        out.push({ s: frontS + r * BLOCK_SPACING, x: aX + side * (sideStart + c * BLOCK_SPACING), h: 0 });
      }
    };
    switch (split.part) {
      case 'left':
      case 'right':
        block(split.part === 'left' ? -1 : 1, Math.max(share, 1), partSlots);
        break;
      case 'front': {
        const perRow = Math.max(1, Math.min(lay.cols, n));
        for (let k = 0; k < share; k++) {
          const r = Math.floor(k / perRow);
          const inRow = Math.min(perRow, share - r * perRow);
          const c = k % perRow;
          partSlots.push({ s: frontS - 1.1 - r * 0.55, x: aX + (c - (inRow - 1) / 2) * sp * 0.95, h: 0 });
        }
        break;
      }
      case 'stairs': {
        const per = 6;
        const count = Math.max(1, Math.ceil(share / per));
        const rise = 0.27;
        const depth = 0.52;
        const width = per * 0.46 + 0.3;
        const cx = aX + sideStart + width / 2;
        for (let k = 0; k < count; k++) steps.push({ s: frontS + k * depth, x: cx, width, depth, height: rise * (k + 1) });
        // The first to leave climb to the top; the share fills the staircase downward.
        for (let k = 0; k < share; k++) {
          const step = count - 1 - Math.floor(k / per);
          const c = k % per;
          partSlots.push({ s: frontS + step * depth, x: cx + (c - (per - 1) / 2) * 0.46, h: rise * (step + 1) });
        }
        break;
      }
      case 'up':
        // Lifted above their own seats, over the heads of the row behind.
        for (let k = 0; k < share; k++) {
          const seat = lay.slots[k];
          if (seat) partSlots.push({ s: seat.s, x: seat.x, h: seat.h + 1.3 });
        }
        break;
      case 'leave':
        break;
    }
    if (restMoves) block(split.rest === 'left' ? -1 : 1, n, restSlots);
    return {
      signature: `${JSON.stringify(split)}|${n}|${share}`,
      partSlots,
      restSlots,
      leave: split.part === 'leave',
      lift: split.part === 'up',
      keepStands: !restMoves,
      steps,
      done: 0,
    };
  }

  /** Ground extent of a split's destinations relative to the anchor (front, back, half width, top). */
  private splitExtent(plan: SplitPlan): { front: number; back: number; half: number; top: number } {
    let front = Infinity; let back = -Infinity; let half = 0; let top = 0;
    const add = (s: number, x: number, h: number, r = 0.4) => {
      front = Math.min(front, s - this.anchorS - r);
      back = Math.max(back, s - this.anchorS + r);
      half = Math.max(half, Math.abs(x - this.anchorX) + r);
      top = Math.max(top, h);
    };
    for (const p of [...plan.partSlots, ...plan.restSlots]) add(p.s, p.x, p.h + PERSON_H);
    for (const b of plan.steps) add(b.s, b.x, b.height + PERSON_H, Math.max(b.width, b.depth) / 2);
    return { front, back, half, top };
  }

  private crowdColumns(n: number): number {
    return clamp(Math.ceil(Math.sqrt(n * 1.4)), 3, 12);
  }

  /** Height of the top of a label centred at `h` (lines wrap at 16 characters). */
  private labelTop(text: string, size: number, h: number): number {
    return h + labelLines(text) * size * 0.72;
  }

  /**
   * Ground extent of one stage relative to the anchor (front / back along the road, half width) and the
   * top of its chart including its labels; null for stages without a chart (dissipate, pause).
   */
  private stageExtent(stage: DataStageConfig, index: number, stages: readonly DataStageConfig[]): { front: number; back: number; half: number; top: number } | null {
    const ds = this.dataset(stage);
    if (stage.type === 'crowd') {
      const keys = stage.keys ?? [];
      const unit = Math.max(1e-6, stage.unitValue ?? 1);
      const nA = clamp(Math.round(valueOf(ds, keys[0]) / unit), 1, CAPACITY);
      const n = clamp(Math.round(valueOf(ds, keys[keys.length - 1]) / unit), nA, CAPACITY);
      const cols = this.crowdColumns(n);
      const back = 1.2 + Math.ceil(n / cols) * 0.85;
      return { front: 0.8, back: back + 0.6, half: ((cols - 1) / 2) * 0.85 + 0.6, top: this.labelTop('0000年 · 0000万人', 0.46, 2.4 + back * 0.3) };
    }
    if (stage.type === 'proportion' || stage.type === 'units') {
      const counts = this.countsFor(stage)!;
      const people = !stage.asset;
      const n = this.slotCount(counts, people);
      let lay = this.unitLayout(n, stage, people);
      let front = lay.front;
      let back = lay.back;
      let half = lay.halfWidth;
      let chartTop = lay.top;
      if (people && stage.split) {
        const share = this.maxShare(stages, index);
        const shift = this.splitShift(stage, n, share, lay.cols);
        if (shift) lay = this.unitLayout(n, stage, true, shift);
        const e = this.splitExtent(this.splitPlan(stage, lay, n, share));
        front = Math.min(lay.front, e.front);
        back = Math.max(lay.back, e.back);
        half = Math.max(lay.halfWidth, e.half);
        chartTop = Math.max(lay.top, e.top + 0.9);
      }
      const standing = stage.layout === 'wall' || stage.layout === 'map';
      const size = stage.labelSize ?? (people ? 0.44 : standing || stage.layout === 'ring' ? 0.36 : 0.42);
      const main = stage.label ?? '0000年 · 约 00.0 / 100';
      const h = people ? lay.top + 1.1 : stage.layout === 'ring' ? lay.top + 0.35 : standing ? lay.top + 0.95 : Math.max(2.1, lay.top + 1.2);
      return { front, back, half, top: Math.max(chartTop, this.labelTop(main, size, h)) };
    }
    if (stage.type === 'bars') {
      const n = (stage.keys ?? Object.keys(ds?.values ?? {})).length;
      const spacing = n > 3 ? 1.9 : 2.4;
      return { front: 2.2, back: 4.6, half: ((n - 1) / 2) * spacing + 0.8, top: (stage.maxHeight ?? 5.2) + 1.0 };
    }
    return null;
  }

  /**
   * Union of the areas every stage of a sequence will occupy (relative extents mapped onto the road). `top`
   * is the first chart's top, where the node's narrated data line floats while that chart is being read.
   */
  private computeFootprint(cfg: DataEventConfig): DataFootprint {
    let front = Infinity;
    let back = -Infinity;
    let half = 0.8;
    let top = -Infinity;
    // (stages passed over still count: the charts that do play stand exactly where they stood with them)
    cfg.stages.forEach((stage, i) => {
      const e = this.stageExtent(stage, i, cfg.stages);
      if (!e) return;
      front = Math.min(front, e.front);
      back = Math.max(back, e.back);
      half = Math.max(half, e.half);
      if (top === -Infinity) top = e.top;
    });
    if (!Number.isFinite(front)) { front = 1; back = 4; }
    const margin = 0.35;
    return {
      s0: this.anchorS + front - margin,
      s1: this.anchorS + back + margin,
      x0: this.anchorX - half - margin,
      x1: this.anchorX + half + margin,
      top: Number.isFinite(top) ? top : 2,
    };
  }

  // ---- people -------------------------------------------------------------

  private personAt(i: number): Person {
    return this.people[i]!;
  }

  private activeCount(): number {
    let n = 0;
    for (const p of this.people) if (p.active) n++;
    return n;
  }

  private spawn(i: number, toS: number, toX: number, toH: number, delay: number, fromGather: boolean, scaleTo = 1): void {
    const p = this.personAt(i);
    const g = fromGather ? this.gatherPool.shift() : undefined;
    p.active = true;
    p.toS = toS; p.toX = toX; p.toH = toH;
    if (g) {
      p.fromS = g.s; p.fromX = g.x; p.fromH = g.h;
      p.dur = 1.5 + Math.random() * 0.7;
      p.arc = 1.5 + Math.random() * 2;
      p.scaleFrom = 0.25;
    } else {
      p.fromS = toS; p.fromX = toX; p.fromH = toH;
      p.dur = 0.55;
      p.arc = 0.6;
      p.scaleFrom = 0;
    }
    p.s = p.fromS; p.x = p.fromX; p.h = p.fromH;
    p.t = 0;
    p.delay = delay;
    p.scaleTo = scaleTo;
    p.scale = p.scaleFrom;
    this.resetLook(p);
    p.walk = false;
    p.grow = 1;
  }

  /** A figure that walks in from `from` (path coordinates) to its place, hurrying to arrive within `maxDur` seconds. */
  private spawnWalking(i: number, from: Spot, toS: number, toX: number, toH: number, delay: number, speed = WALK_SPEED, maxDur = Infinity): void {
    const p = this.personAt(i);
    p.active = true;
    p.fromS = from.s; p.fromX = from.x; p.fromH = from.h;
    p.s = from.s; p.x = from.x; p.h = from.h;
    p.toS = toS; p.toX = toX; p.toH = toH;
    p.t = 0;
    p.delay = delay;
    p.dur = Math.max(0.6, Math.min(maxDur, Math.hypot(toS - from.s, toX - from.x) / speed));
    p.arc = 0;
    p.scaleFrom = 1;
    p.scaleTo = 1;
    p.scale = 1;
    this.resetLook(p);
    p.walk = true;
    p.grow = 0;
    // Facing the way it comes from the start.
    p.yaw = Math.atan2(toX - from.x, -(toS - from.s)) / DEG;
  }

  private resetLook(p: Person): void {
    p.colorFrom.copy(this.personColor);
    p.colorTo.copy(this.personColor);
    p.color.copy(this.personColor);
    p.colorT = 1;
    p.role = -1;
    p.nextRole = -1;
    p.roleDelay = 0;
    p.faceYaw = 0;
    p.cheer = -1;
    p.hop = 9;
  }

  private moveTo(i: number, toS: number, toX: number, toH: number, delay: number, dur: number, arc: number, scaleTo = 1): void {
    const p = this.personAt(i);
    if (!p.active) return;
    p.fromS = p.s; p.fromX = p.x; p.fromH = p.h;
    p.toS = toS; p.toX = toX; p.toH = toH;
    p.scaleFrom = p.scale;
    p.scaleTo = scaleTo;
    p.t = 0;
    p.delay = delay;
    p.dur = dur;
    p.arc = arc;
    p.walk = false;
  }

  /** Walk (rather than hop) to a place; `vanish` fades the figure out over the last stretch, as if into the distance. */
  private walkTo(i: number, to: Spot, delay: number, speed = WALK_SPEED, vanish = false): void {
    const p = this.personAt(i);
    if (!p.active) return;
    this.moveTo(i, to.s, to.x, to.h, delay, Math.max(0.5, Math.hypot(to.s - p.s, to.x - p.x, (to.h - p.h) * 1.5) / speed), 0, vanish ? 0 : p.scaleTo || 1);
    p.walk = true;
  }

  private tint(i: number, color: THREE.Color, delay: number, hop = true): void {
    const p = this.personAt(i);
    p.colorFrom.copy(p.color);
    p.colorTo.copy(color);
    p.colorT = 0;
    p.colorDelay = delay;
    if (hop) p.hop = -delay;
  }

  /** Put on (or take off) an occupation accessory after `delay` seconds. */
  private dress(i: number, role: FigureRole | undefined, delay: number): void {
    const p = this.personAt(i);
    p.nextRole = roleIndex(role);
    p.roleDelay = delay;
  }

  private crowdLayout(n: number): Array<{ s: number; x: number; h: number }> {
    const cols = this.crowdColumns(n);
    const rng = mulberry32(n * 7919 + 3);
    const slots: Array<{ s: number; x: number; h: number; key: number }> = [];
    for (let i = 0; i < n; i++) {
      const r = Math.floor(i / cols);
      const c = i % cols;
      const ds = 1.2 + r * 0.85 + (rng() - 0.5) * 0.2;
      const dx = (c - (cols - 1) / 2) * 0.85 + (r % 2) * 0.28 + (rng() - 0.5) * 0.2;
      // A crowd stands on the ground (seen from eye height the rows behind show over the heads in front).
      slots.push({ s: ds, x: dx, h: 0, key: Math.hypot(dx * 0.8, ds - 1.2) + rng() * 0.5 });
    }
    slots.sort((a, b) => a.key - b.key);
    return slots.map(({ s, x, h }) => ({ s: this.anchorS + s, x: this.anchorX + x, h }));
  }

  /** Where marching figures set off: behind the player (walking past on both sides of them), ahead or at a side. */
  private marchStart(from: DataStageConfig['from'], k: number, back: number, half: number): Spot {
    const rng = mulberry32(k * 7919 + 17);
    const side = k % 2 === 0 ? -1 : 1;
    switch (from) {
      case 'ahead': return { s: this.anchorS + back + 5 + rng() * 4, x: this.anchorX + (rng() - 0.5) * 3, h: 0 };
      case 'left': return { s: this.anchorS + 1 + rng() * back, x: this.anchorX - half - 5 - rng() * 2, h: 0 };
      case 'right': return { s: this.anchorS + 1 + rng() * back, x: this.anchorX + half + 5 + rng() * 2, h: 0 };
      default: {
        // Out of sight behind the player, in two files along the road that pass them a step to either side
        // (the road is clear of props, the roadsides often are not).
        const player = this.req?.playerS ?? this.anchorS - 5;
        return { s: player - 2.5 - rng() * 3, x: this.anchorX + side * (0.75 + rng() * 0.8), h: 0 };
      }
    }
  }

  // ---- stages -------------------------------------------------------------

  private enterCrowd(stage: DataStageConfig): void {
    const req = this.req!;
    const ds = this.dataset(stage);
    const keys = stage.keys ?? [];
    const kA = keys[0] ?? '';
    const kB = keys[keys.length - 1] ?? kA;
    const a = valueOf(ds, kA);
    const b = valueOf(ds, kB);
    const unit = Math.max(1e-6, stage.unitValue ?? 1);
    const nA = clamp(Math.round(a / unit), 1, CAPACITY);
    const nB = clamp(Math.round(b / unit), nA, CAPACITY);
    this.crowdSlots = this.crowdLayout(nB);
    const existing = this.activeCount();
    const rows = Math.ceil(nB / this.crowdColumns(nB));
    const back = 1.2 + rows * 0.85;
    const half = ((this.crowdColumns(nB) - 1) / 2) * 0.85;
    const march = stage.enter === 'march' && this.gatherPool.length === 0;
    for (let i = 0; i < nA; i++) {
      const slot = this.crowdSlots[i]!;
      if (i < existing) this.moveTo(i, slot.s, slot.x, slot.h, i * 0.02, 1, 0.5);
      else if (march) this.spawnWalking(i, this.marchStart(stage.from, i, back, half), slot.s, slot.x, slot.h, Math.min(2, i * 0.06), WALK_SPEED * 1.35, Math.max(1.2, stage.duration * 0.38 - Math.min(2, i * 0.06)));
      else this.spawn(i, slot.s, slot.x, slot.h, Math.min(1.4, i * 0.05), true);
      if (stage.figure) this.dress(i, stage.figure.all, Math.min(1.4, i * 0.05) + 0.3);
    }
    const vars = { 'a.key': kA, 'a.value': a, 'b.key': kB, 'b.value': b, unit: tr(ds?.unit ?? ''), name: tr(ds?.name ?? ''), unitValue: unit };
    this.caption(fill(stage.caption, vars));
    const textA = `${yearLabel(ds, kA)} · ${formatQuantity(a, ds?.unit ?? '')}`;
    this.crowdInfo = { nA, nB, back, half, textA: stage.label ? fill(stage.label, { ...vars, value: a, key: yearLabel(ds, kA) }) : textA, textB: `${yearLabel(ds, kB)} · ${formatQuantity(b, ds?.unit ?? '')}`, legend: stage.unitLabel ?? '' };
  }

  private updateCrowd(stage: DataStageConfig): void {
    const info = this.crowdInfo;
    if (!info) return;
    const d = stage.duration;
    if (this.stageTime > 0.5 && !this.stageFlags.has('labelA')) {
      this.stageFlags.add('labelA');
      this.labelsAt = this.stageTime;
      this.crowdLabel = this.label(info.textA, info.back + 0.6, 0, 2.4 + info.back * 0.3, 'label', 0.42);
      if (info.legend) this.label(info.legend, 0.2, 0, 0.55, 'guide', 0.2);
    }
    if (this.stageTime > d * 0.4 && !this.stageFlags.has('waveB') && info.nB > info.nA) {
      this.stageFlags.add('waveB');
      if (this.crowdLabel) this.texts.fade(this.crowdLabel);
      // The newcomers walk in past the player (or spring up among the others).
      const march = stage.enter === 'march' || stage.from !== undefined;
      for (let i = info.nA; i < info.nB; i++) {
        const slot = this.crowdSlots[i]!;
        const k = i - info.nA;
        const delay = Math.min(1.8, k * 0.045);
        // Everyone is in place well before the stage ends.
        if (march) this.spawnWalking(i, this.marchStart(stage.from, k, info.back, info.half), slot.s, slot.x, slot.h, delay, WALK_SPEED * 1.45, Math.max(1.2, d * 0.33 - delay));
        else this.spawn(i, slot.s, slot.x, slot.h, k * 0.045, true);
        if (stage.figure) this.dress(i, stage.figure.all, (march ? 0 : k * 0.045) + 0.3);
      }
      this.crowdLabel = this.label(info.textB, info.back + 0.6, 0, 2.4 + info.back * 0.3, 'label', 0.46);
      this.hooks.sound('reveal');
    }
    if (stage.act && this.stageTime > Math.min(d * 0.45, 3.4) && !this.stageFlags.has('act')) {
      this.stageFlags.add('act');
      this.celebrate(stage.act, null);
    }
  }

  /**
   * Everyone (or only the highlighted share) celebrates: a few hops, or, for graduates, one big jump that
   * throws every cap into the air. The caps tumble down and lie around them on the ground.
   */
  private celebrate(act: 'cheer' | 'toss', only: ((i: number) => boolean) | null): void {
    const heads: Spot[] = [];
    let k = 0;
    for (let i = 0; i < CAPACITY; i++) {
      const p = this.personAt(i);
      if (!p.active || p.scaleTo <= 0 || (only && !only(i))) continue;
      const delay = (k++ % 9) * 0.03;
      p.cheer = this.time + delay;
      if (act === 'toss' && p.role === roleIndex('graduate')) {
        // The cap leaves the head as it is thrown.
        heads.push({ s: p.s, x: p.x, h: p.h });
        this.dress(i, undefined, 0);
      }
    }
    if (heads.length) {
      this.props.toss(heads, heads.length * 31 + 5);
      this.hooks.sound('reveal');
    }
  }

  /** Template variables shared by proportion / units captions and labels. */
  private unitVars(stage: DataStageConfig, c: UnitCounts): Vars {
    const unit = c.ds?.unit ?? '';
    // (numbers stay numbers: the template writes them the language's way)
    return {
      key: labelOf(c.ds, c.key),
      year: yearLabel(c.ds, c.key),
      value: c.value,
      unit: tr(unit),
      name: tr(c.ds?.name ?? ''),
      part: Math.round(c.part * 10) / 10,
      partRound: Math.round(c.part),
      partValue: c.partValue,
      rest: Math.round((c.count - c.part) * 10) / 10,
      restRound: Math.round(c.count) - Math.round(c.part),
      count: Math.round(c.count * 10) / 10,
      countRound: Math.round(c.count),
      total: Math.round(c.count),
      unitValue: stage.unitValue ?? 1,
    };
  }

  /** Default label for a proportion chart (`1995年 · 约 48.3 / 100`). */
  private proportionText(c: UnitCounts): string {
    return localize('{year} · 约 {part} / {count}', { year: yearLabel(c.ds, c.key), part: Math.round(c.part * 10) / 10, count: Math.round(c.count) });
  }

  /** Figures standing on bleacher rows, the highlighted share tinted (proportion) or one figure per unit (units). */
  private enterPeopleUnits(stage: DataStageConfig, c: UnitCounts): void {
    const req = this.req!;
    const n = this.slotCount(c, true);
    const share = stage.split ? this.maxShare(req.cfg.stages, this.stageIndex) : 0;
    let lay = this.unitLayout(n, stage, true);
    const shift = stage.split ? this.splitShift(stage, n, share, lay.cols) : 0;
    if (shift) lay = this.unitLayout(n, stage, true, shift);
    const plan = stage.split ? this.splitPlan(stage, lay, n, share) : null;
    // A stage carrying on the previous split leaves everyone where they are: only the newly lit ones cross over.
    const carry = plan !== null && this.split !== null && this.split.signature === plan.signature;
    const existing = this.activeCount();
    const rng = mulberry32(n * 31 + 7);
    // An object chart of the previous stage folds away; the figures take its place.
    if (this.grid) this.grid.fadeTo = 0;
    if (!carry) {
      this.split = null;
      this.raiseStands(stage, lay, shift);
      const march = stage.enter === 'march' && this.gatherPool.length === 0;
      for (let i = 0; i < n; i++) {
        const slot = lay.slots[i]!;
        const delay = i < existing ? rng() * 0.6 : march ? Math.min(1.2, i * 0.025) : 0.4 + rng() * 0.8;
        if (i < existing) this.moveTo(i, slot.s, slot.x, slot.h, delay, 1.1, 0.7);
        else if (march) this.spawnWalking(i, this.marchStart(stage.from, i, lay.back, lay.halfWidth), slot.s, slot.x, slot.h, delay, WALK_SPEED * 1.45, Math.max(1.2, stage.duration * 0.5 - delay));
        else this.spawn(i, slot.s, slot.x, slot.h, delay, this.gatherPool.length > 0);
        // Everyone's occupation shows from the start; the highlighted share may change into another one.
        if (stage.figure?.all !== undefined) this.dress(i, stage.figure.all, delay + 0.4);
      }
      for (let i = n; i < existing; i++) this.moveTo(i, this.personAt(i).s, this.personAt(i).x, this.personAt(i).h, rng() * 0.3, 0.5, 0.3, 0);
    }
    if (req.cfg.focus) {
      // Look at the middle of the rows (and the groups of a split), so the whole chart and its labels are in view.
      const e = plan ? this.splitExtent(plan) : null;
      const front = Math.min(lay.front, e?.front ?? Infinity);
      const back = Math.max(lay.back, e?.back ?? -Infinity);
      this.path.localToWorld(this.anchorS + (front + back) / 2, this.anchorX, Math.max(lay.top, e?.top ?? 0) * 0.45, _p);
      this.hooks.focus(_p.clone());
    }
    const vars = this.unitVars(stage, c);
    this.caption(fill(stage.caption, vars));
    const from = stage.partFrom ?? 'start';
    const size = stage.labelSize ?? 0.44;
    const legendSize = Math.max(0.2, size * 0.6);
    const labels: Array<{ text: string; ds: number; dx: number; h: number; size: number; style: TextConfig['style'] }> = [];
    const main = stage.label ? fill(stage.label, vars) : this.proportionText(c);
    const mainH = lay.top + 1.1;
    labels.push({ text: main, ds: lay.back + 0.4, dx: 0, h: mainH, size, style: 'label' });
    if (stage.partLabel && c.part > 0.01) {
      const idx = from === 'end' ? n - 1 : 0;
      const p = lay.slots[idx]!;
      labels.push({ text: fill(stage.partLabel, vars), ds: p.s - this.anchorS, dx: p.x - this.anchorX, h: p.h + PERSON_H + 0.6, size: size * 0.7, style: 'label' });
    }
    if (stage.legend) labels.push({ text: fill(stage.legend, vars), ds: lay.back + 0.4, dx: 0, h: this.below(main, size, mainH, legendSize), size: legendSize, style: 'guide' });
    // Group labels of a split: over the share where it ends up and over the rest.
    this.splitLabels = [];
    if (plan) {
      const shareNow = Math.min(share, Math.round(c.part));
      const partSpots = plan.leave ? [] : plan.partSlots.slice(0, shareNow);
      const restSpots = plan.restSlots.length ? plan.restSlots.slice(0, n - shareNow) : lay.slots.slice(shareNow, n);
      const over = (spots: Spot[]): Spot | null => {
        if (!spots.length) return null;
        let s = 0; let x = 0; let h = 0;
        for (const p of spots) { s += p.s; x += p.x; h = Math.max(h, p.h); }
        return { s: s / spots.length, x: x / spots.length, h: h + PERSON_H + 0.55 };
      };
      const partAt = over(partSpots);
      const restAt = over(restSpots);
      if (stage.split!.partLabel && partAt) this.splitLabels.push({ text: fill(stage.split!.partLabel, vars), at: partAt, size: size * 0.78 });
      if (stage.split!.restLabel && restAt && n - shareNow > 0) this.splitLabels.push({ text: fill(stage.split!.restLabel, vars), at: restAt, size: size * 0.7 });
    }
    this.proportionInfo = { total: n, part: c.part, from, cols: lay.cols, labels, plan, carry, share: Math.round(c.part), highlightEnd: 2.2, labelsAt: Infinity, meText: c.part > 0.01 ? stage.highlightLabel ?? '' : '' };
  }

  /** Bleacher rows under a people grid (kept when the next chart uses the same rows). */
  private raiseStands(stage: DataStageConfig, lay: UnitLayout, shift: number): void {
    const signature = `${lay.slots.length}|${lay.cols}|${lay.spacing}|${lay.base}|${shift}|${this.anchorS}|${this.anchorX}`;
    if (!this.standsOn(stage)) {
      if (this.stands) this.props.foldStands();
      this.stands = null;
      return;
    }
    if (this.stands?.signature === signature) return;
    const rows: StageBlock[] = [];
    for (let r = 0; r < lay.rows; r++) {
      const first = lay.slots[r * lay.cols];
      if (!first) break;
      rows.push({ s: first.s, x: this.anchorX, width: lay.cols * lay.spacing + 0.2, depth: lay.spacing, height: first.h });
    }
    this.props.setStands(rows, lay.slots, lay.spacing);
    this.stands = { signature };
  }

  private updatePeopleUnits(): void {
    const info = this.proportionInfo;
    if (!info) return;
    const stage = this.req?.cfg.stages[this.stageIndex];
    if (this.stageTime > 1.7 && !this.stageFlags.has('highlight')) {
      this.stageFlags.add('highlight');
      const figure = stage?.figure;
      const n = info.total;
      // The light spreads like a ripple from "me" (or the middle of the front row).
      const me = info.meText ? (info.from === 'end' ? n - 1 : 0) : -1;
      const center = this.personAt(me >= 0 ? me : Math.min(n - 1, Math.floor((stage?.columns ?? 10) / 2)));
      let maxD = 0.01;
      for (let i = 0; i < n; i++) maxD = Math.max(maxD, Math.hypot(this.personAt(i).toS - center.toS, this.personAt(i).toX - center.toX));
      const lit = Array.from({ length: n }, (_, i) => inPart(i, n, info.part, info.from)).filter(Boolean).length;
      const spread = Math.min(1.6, 0.05 * lit + 0.3);
      for (let i = 0; i < n; i++) {
        const p = this.personAt(i);
        const on = inPart(i, n, info.part, info.from);
        const delay = (Math.hypot(p.toS - center.toS, p.toX - center.toX) / maxD) * spread;
        if (on) {
          const whole = Math.floor(info.part);
          const partial = info.from === 'start' && i === whole && info.part - whole > 0.01;
          const color = partial ? new THREE.Color().copy(this.personColor).lerp(this.highlightColor, info.part - whole) : this.highlightColor;
          // Figures already lit (carried over from the previous stage) keep still.
          if (!(info.carry && p.color.equals(color))) this.tint(i, color, delay);
          // The highlighted share takes on its occupation as it lights up (a school bag, a hard hat…).
          if (figure && (figure.part !== undefined || figure.rest !== undefined)) this.dress(i, figure.part ?? figure.all, delay);
          this.props.markStrip(i, partial ? null : this.highlightColor);
        } else {
          // A following stage starts from neutral figures.
          if (!p.color.equals(this.personColor)) this.tint(i, this.personColor, 0, false);
          if (figure && (figure.part !== undefined || figure.rest !== undefined)) this.dress(i, figure.rest ?? figure.all, 0);
          this.props.markStrip(i, null);
        }
      }
      info.highlightEnd = 1.7 + spread + 0.45;
      this.labelsAt = this.stageTime;
      for (const l of info.labels) this.label(l.text, l.ds, l.dx, l.h, l.style, l.size);
      if (me >= 0 && info.meText) {
        this.me = me;
        const p = this.personAt(me);
        this.meLabel = this.label(info.meText, p.s - this.anchorS, p.x - this.anchorX, p.h + PERSON_H + 0.5, 'label', 0.3);
      }
      this.hooks.sound('reveal');
    }
    const plan = info.plan;
    if (plan && this.stageFlags.has('highlight') && this.stageTime > info.highlightEnd && !this.stageFlags.has('split')) {
      this.stageFlags.add('split');
      this.walkSplit(plan, info);
    }
    if (plan && this.stageFlags.has('split') && this.stageTime > info.labelsAt && !this.stageFlags.has('splitLabels')) {
      this.stageFlags.add('splitLabels');
      for (const l of this.splitLabels) this.label(l.text, l.at.s - this.anchorS, l.at.x - this.anchorX, l.at.h, 'label', l.size);
      if (this.splitLabels.length) this.hooks.sound('reveal');
      if (stage?.act) this.celebrate(stage.act, plan.leave ? null : (i) => i < info.share);
    } else if (!plan && stage?.act && this.stageTime > info.highlightEnd + 0.3 && !this.stageFlags.has('act')) {
      this.stageFlags.add('act');
      this.celebrate(stage.act, stage.type === 'proportion' ? (i) => inPart(i, info.total, info.part, info.from) : null);
    }
  }

  /**
   * The share walks off into its own group (and the rest into theirs): down the bleachers and across the road,
   * up a staircase, up into the air, or away along the road. With a carried-over split only the newly lit
   * figures cross.
   */
  private walkSplit(plan: SplitPlan, info: NonNullable<DataVisualizationSystem['proportionInfo']>): void {
    const n = info.total;
    const share = Math.min(info.share, plan.leave ? n : plan.partSlots.length);
    const prev = info.carry && this.split ? this.split.done : 0;
    const rows = Math.max(1, Math.ceil(n / info.cols));
    let latest = 0;
    if (!plan.keepStands && this.stands) {
      this.props.foldStands();
      this.stands = null;
    }
    if (plan.steps.length && !info.carry) this.props.setSteps(plan.steps);
    for (let i = prev; i < share; i++) {
      const p = this.personAt(i);
      if (!p.active) continue;
      if (plan.leave) {
        // Back rows first, a little column marching off along the road and fading into the distance.
        const r = Math.floor(i / info.cols);
        const delay = (rows - 1 - r) * 0.28 + (i % info.cols) * 0.04;
        const far = { s: this.anchorS + 13 + (i % 7) * 0.35, x: this.anchorX + ((i % 2) - 0.5) * 0.8, h: 0 };
        this.walkTo(i, far, delay, WALK_SPEED * 1.25, true);
        latest = Math.max(latest, delay + 2);
      } else {
        const to = plan.partSlots[i]!;
        const delay = (i - prev) * 0.05;
        // Lifted into the air above their seats, or walking over.
        if (plan.lift) this.moveTo(i, to.s, to.x, to.h, delay, 1.3, 0);
        else this.walkTo(i, to, delay);
        p.faceYaw = 0;
        latest = Math.max(latest, delay + this.personAt(i).dur);
      }
    }
    if (plan.restSlots.length && !info.carry) {
      for (let i = share; i < n; i++) {
        const delay = (i - share) * 0.025;
        this.walkTo(i, plan.restSlots[n - 1 - i]!, delay);
        latest = Math.max(latest, delay + this.personAt(i).dur);
      }
    }
    this.split = { ...plan, done: share };
    // New groups are named once they have formed; groups carried over keep their names, updated at once.
    info.labelsAt = this.stageTime + (info.carry ? 0.5 : Math.min(3.2, latest) + 0.2);
    this.hooks.sound('gather');
  }

  /** "Me" keeps its spotlight and its label wherever it walks; both go out when it fades away. */
  private updateMe(): void {
    if (this.me < 0) {
      this.props.spotlight(null);
      return;
    }
    const p = this.personAt(this.me);
    if (!p.active || p.scale < 0.35) {
      this.props.spotlight(null);
      if (this.meLabel) this.texts.fade(this.meLabel);
      this.meLabel = null;
      this.me = -1;
      return;
    }
    this.props.spotlight({ s: p.s, x: p.x, h: p.h });
    if (this.meLabel) this.texts.setWorldPosition(this.meLabel, this.path.localToWorld(p.s, p.x, p.h + PERSON_H + 0.5, _p));
  }

  private enterBars(stage: DataStageConfig): void {
    const req = this.req!;
    const ds = this.dataset(stage);
    const keys = stage.keys ?? Object.keys(ds?.values ?? {});
    const values = keys.map((k) => valueOf(ds, k));
    const max = Math.max(1e-6, ...values);
    const maxH = stage.maxHeight ?? 5.2;
    const n = keys.length;
    const spacing = n > 3 ? 1.9 : 2.4;
    const barGeo = barUnitGeometry();
    keys.forEach((key, i) => {
      const x = this.anchorX + (i - (n - 1) / 2) * spacing;
      const s = this.anchorS + 3.4;
      const colorHex = this.barColors[Math.round((i / Math.max(1, n - 1)) * (this.barColors.length - 1))] ?? '#f2b483';
      const height = (values[i]! / max) * maxH;
      // A stacked column is just the objects piled up to the value: its box only drives the rise and is not drawn.
      const material = new THREE.MeshStandardMaterial({ color: new THREE.Color(colorHex), roughness: 0.45, emissive: new THREE.Color(colorHex), emissiveIntensity: 0.34 });
      const mesh = new THREE.Mesh(barGeo, material);
      mesh.visible = !stage.stack;
      mesh.castShadow = !stage.stack;
      mesh.receiveShadow = true;
      this.path.localToWorld(s, x, 0, mesh.position);
      this.path.quaternionAt(s, x, 0, mesh.quaternion);
      mesh.scale.set(BAR_W, 0.0001, BAR_W);
      this.group.add(mesh);
      const bar: Bar = {
        mesh, s, x, height, cur: 0, value: values[i]!, stack: null,
        // Paced: every column up within the time the chart takes shape (as authored: one after another, in about 3 s).
        delay: this.pace ? 0.05 + i * this.pace.enter * 0.15 : 0.7 + i * 0.3,
        rise: this.pace ? this.pace.enter * 0.7 : stage.stack ? 2.1 : 1.5,
      };
      if (stage.stack) bar.stack = this.fillBar(s, x, height, stage.stack);
      this.bars.push(bar);
    });
    const active = this.activeCount();
    const totalV = values.reduce((a, b) => a + b, 0) || 1;
    let cursor = 0;
    for (let b = 0; b < n; b++) {
      const share = Math.round((values[b]! / totalV) * active);
      for (let k = 0; k < share && cursor < active; k++, cursor++) this.moveTo(cursor, this.bars[b]!.s, this.bars[b]!.x + (Math.random() - 0.5) * 0.6, 0, Math.random() * 0.5, 1.0, 1.2, 0);
    }
    for (; cursor < active; cursor++) this.moveTo(cursor, this.bars[n - 1]!.s, this.bars[n - 1]!.x, 0, Math.random() * 0.5, 1.0, 1.2, 0);
    // Unit charts and the figures' bleachers fold away into the bars.
    if (this.grid) this.grid.fadeTo = 0;
    this.foldPeopleProps();
    if (req.cfg.focus) {
      this.path.localToWorld(this.anchorS + 3.4, this.anchorX, maxH * 0.42, _p);
      this.hooks.focus(_p.clone());
    }
    const first = values[0] ?? 0;
    const last = values[n - 1] ?? 0;
    const vars = { name: tr(ds?.name ?? ''), unit: tr(ds?.unit ?? ''), 'first.key': keys[0] ?? '', 'last.key': keys[n - 1] ?? '', ratio: Math.round((last / Math.max(1e-6, first)) * 10) / 10 };
    this.caption(fill(stage.caption, vars));
    this.barInfo = { keys, unit: ds?.unit ?? '', ds };
  }

  /** Stack a column with `cfg.asset`, layer on layer up to exactly `height`, every other layer turned like a pallet. */
  private fillBar(s: number, x: number, height: number, cfg: BarStackConfig): InstancedSet {
    const box = new THREE.Box3();
    for (const part of this.registry.instancedParts(cfg.asset)) {
      if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
      if (part.geometry.boundingBox) box.union(part.geometry.boundingBox);
    }
    const size = box.getSize(new THREE.Vector3());
    const cols = Math.max(1, cfg.cols ?? 1);
    const rows = Math.max(1, cfg.rows ?? 1);
    const inner = BAR_W * 0.94;
    const fit = Math.min(inner / cols / Math.max(0.01, size.x), inner / rows / Math.max(0.01, size.z));
    const layers = Math.max(1, Math.round(height / Math.max(0.02, size.y * fit)));
    // Layers fill the column exactly: the data is the height of the stack.
    const scale = height / layers / Math.max(0.01, size.y);
    const count = layers * cols * rows;
    const set = new InstancedSet(this.registry, cfg.asset, count, this.group, true).realOnly();
    const rng = mulberry32(Math.round(s * 13 + x * 7));
    let i = 0;
    for (let layer = 0; layer < layers; layer++) {
      const turned = layer % 2 === 1;
      const h = height * (layer / layers) - box.min.y * scale;
      for (let c = 0; c < cols; c++) {
        for (let r = 0; r < rows; r++) {
          const u = ((c + 0.5) / cols - 0.5) * inner;
          const v = ((r + 0.5) / rows - 0.5) * inner;
          const px = (turned ? v : u) + (rng() - 0.5) * 0.03 - box.getCenter(_v3).x * scale;
          const ps = (turned ? u : v) + (rng() - 0.5) * 0.03;
          this.path.localToWorld(s - ps, x + px, h, set.positions[i]!);
          this.path.quaternionAt(s - ps, x + px, (turned ? 90 : 0) + (rng() - 0.5) * 7, set.quaternions[i]!);
          set.scales[i] = scale;
          i++;
        }
      }
    }
    return set;
  }

  /** Objects drop into the column from the bottom up as it rises; `k` 1..0 packs them away again. */
  private poseStack(bar: Bar, k: number): void {
    const set = bar.stack!;
    const n = set.count;
    let landed = 0;
    for (let i = 0; i < n; i++) {
      const start = (i / n) * 0.88;
      const local = clamp((k - start) / 0.12, 0, 1);
      if (local <= 0) {
        set.setScale(i, 0);
        continue;
      }
      if (local >= 1) {
        set.setScale(i, 1);
        landed++;
        continue;
      }
      _p.copy(set.positions[i]!);
      _p.addScaledVector(_vel.copy(_p).normalize(), (1 - easeOutCubic(local)) * 0.7);
      set.setPose(i, _p, set.quaternions[i]!, set.scales[i]! * clamp(local * 2.2, 0, 1));
    }
    set.commit();
    // Each layer that comes to rest knocks on the one below (a steamer, a bag, a book: see the node's sounds).
    if (landed > (bar.landed ?? 0)) this.hooks.sound('stack');
    bar.landed = landed;
  }

  private updateBars(dt: number): void {
    for (const bar of this.bars) {
      bar.delay -= dt;
      if (bar.delay > 0) continue;
      if (bar.cur >= 1) continue;
      bar.cur = Math.min(1, bar.cur + dt / bar.rise);
      const h = Math.max(0.0001, bar.height * easeOutBack(bar.cur, bar.stack ? 0 : 1.2));
      bar.mesh.scale.set(BAR_W, h, BAR_W);
      if (bar.stack) this.poseStack(bar, bar.cur);
    }
    if (this.stageTime > (this.pace ? this.pace.enter * 0.85 : 2.2) && !this.stageFlags.has('barLabels') && this.barInfo) {
      this.stageFlags.add('barLabels');
      this.labelsAt = this.stageTime;
      this.hooks.sound('bar');
      this.bars.forEach((bar, i) => {
        const key = this.barInfo!.keys[i] ?? '';
        const ds = bar.s - this.anchorS;
        const dx = bar.x - this.anchorX;
        this.label(formatQuantity(bar.value, this.barInfo!.unit), ds, dx, bar.height + 0.75, 'label', 0.34);
        this.label(yearLabel(this.barInfo!.ds, key), ds - 1.1, dx, 0.32, 'guide', 0.26);
      });
    }
  }

  // ---- environmental units (scene assets as units) -----------------------------

  private disposeGrid(): void {
    if (!this.grid) return;
    this.grid.off.dispose();
    this.grid.on.dispose();
    this.grid.decor?.dispose();
    this.grid = null;
  }

  private enterAssetUnits(stage: DataStageConfig, c: UnitCounts): void {
    const req = this.req!;
    const pace = this.pace;
    const n = this.slotCount(c, false);
    // Figures of a previous stage step back into the light; the objects take their place.
    for (let i = 0; i < CAPACITY; i++) {
      const p = this.personAt(i);
      if (p.active) this.moveTo(i, p.s, p.x, p.h, Math.random() * 0.4, 0.9, 0.6, 0);
    }
    this.foldPeopleProps();
    const asset = stage.asset!;
    const assetOn = stage.assetOn ?? asset;
    const from = stage.partFrom ?? 'start';
    const lay = this.unitLayout(n, stage, false);
    const signature = `${asset}|${assetOn}|${n}|${stage.layout ?? 'grid'}|${stage.columns ?? ''}|${stage.spacing ?? ''}`;
    const frac = c.count - Math.floor(c.count);
    // On a wall of tiles (D14's video windows) every unit is the same size, the last of a fractional count too (V15.1:
    // a smaller tile in the corner read as a mistake). Elsewhere (stacks, piles) the last is a smaller unit.
    const even = stage.layout === 'wall' || stage.layout === 'map';
    // Units carry over between consecutive stages that use the same assets and layout.
    let grid = this.grid;
    let prevPart = 0;
    if (!grid || grid.signature !== signature) {
      this.disposeGrid();
      // Charts keep their own colours when the memory around them has turned digital (D14).
      const off = new InstancedSet(this.registry, asset, n, this.group, false).realOnly();
      const on = new InstancedSet(this.registry, assetOn, n, this.group, false).realOnly();
      for (let i = 0; i < n; i++) {
        const slot = lay.slots[i]!;
        for (const set of [off, on]) {
          this.path.localToWorld(slot.s, slot.x, slot.h, set.positions[i]!);
          if (slot.q) set.quaternions[i]!.copy(slot.q);
          else this.path.quaternionAt(slot.s, slot.x, 0, set.quaternions[i]!);
          set.scales[i] = 1;
        }
      }
      let decor: InstancedSet | null = null;
      if (lay.decor?.length) {
        decor = new InstancedSet(this.registry, stage.assetDecor ?? asset, lay.decor.length, this.group, false).realOnly();
        lay.decor.forEach((slot, i) => {
          this.path.localToWorld(slot.s, slot.x, slot.h, decor!.positions[i]!);
          this.path.quaternionAt(slot.s, slot.x, 0, decor!.quaternions[i]!);
          decor!.scales[i] = 1;
        });
      }
      // Paced: the units pop up and light within the time the chart takes shape (as authored: about 2 s, then the labels).
      grid = {
        signature, stage: this.stageIndex, total: n, off, on, decor,
        appear: Array.from({ length: n }, (_, i) => (pace ? 0.05 + (lay.slots[i]!.order ?? i / n) * pace.enter * 0.35 : 0.2 + (lay.slots[i]!.order ?? i / n) * 1.2)),
        switchAt: new Array<number>(n).fill(Infinity),
        size: Array.from({ length: n }, (_, i) => (i === n - 1 && frac > 0.01 && !even ? Math.max(0.3, frac) : 1)),
        onScale: new Array<number>(n).fill(0),
        t: 0, part: 0, labels: [], fade: 1, fadeTo: 1,
        grow: 0.4, switchDur: 0.35, decorAt: 1.2, decorDur: 0.5, labelAt: 2.2,
      };
      this.grid = grid;
    } else {
      grid.appear.fill(-1);
      prevPart = grid.part;
    }
    grid.t = 0;
    grid.stage = this.stageIndex;
    grid.part = c.part;
    grid.fade = 1;
    grid.fadeTo = 1;
    if (pace) {
      grid.grow = Math.min(0.4, pace.enter * 0.25);
      grid.switchDur = Math.min(0.35, pace.enter * 0.2);
      grid.decorAt = pace.enter * 0.3;
      grid.decorDur = pace.enter * 0.25;
      grid.labelAt = pace.enter * 0.85;
    }
    const whole = Math.floor(c.part);
    const prevWhole = Math.floor(prevPart);
    const newOn = Math.max(1, (from === 'end' ? Math.round(c.part) : whole) - prevWhole);
    const spread = pace ? Math.min(0.05, (pace.enter * 0.3) / newOn) : Math.min(0.08, 2.4 / newOn);
    const lightAt = pace ? pace.enter * 0.45 : 1.8;
    let k = 0;
    for (let i = 0; i < n; i++) {
      const on = inPart(i, n, c.part, from);
      // Units already switched on in the previous stage stay on; only the new ones light up.
      if (!on) grid.switchAt[i] = Infinity;
      else if (from === 'start' && inPart(i, n, prevPart, 'start')) grid.switchAt[i] = -10;
      else grid.switchAt[i] = lightAt + k++ * spread;
      grid.onScale[i] = from === 'end' || i < whole ? 1 : i === whole ? c.part - whole : 0;
    }
    const vars = this.unitVars(stage, c);
    this.caption(this.withAside(fill(stage.caption, vars), stage));
    const ring = stage.layout === 'ring';
    const wallLike = stage.layout === 'wall' || stage.layout === 'map' || ring;
    const midDs = (lay.front + lay.back) / 2;
    const main = stage.label ? fill(stage.label, vars) : this.proportionText(c);
    const size = stage.labelSize ?? (wallLike ? 0.36 : 0.42);
    const labels: AssetGrid['labels'] = [];
    const partText = stage.partLabel && c.part > 0.01 ? fill(stage.partLabel, vars) : '';
    // Centroid of the highlighted units.
    let cs = 0; let cx = 0; let ch = 0; let cn = 0;
    for (let i = 0; i < n; i++) {
      if (!inPart(i, n, c.part, from)) continue;
      const sl = lay.slots[i]!;
      cs += sl.s; cx += sl.x; ch += sl.h; cn++;
    }
    if (cn > 0) { cs /= cn; cx /= cn; ch /= cn; }
    const partSize = size * 0.72;
    const legendSize = Math.max(0.19, size * 0.62);
    if (ring) {
      labels.push({ text: main, ds: midDs, dx: 0, h: lay.top + 0.35, style: 'label', size });
      // A clock face reads its value in the middle.
      if (stage.partLabel) labels.push({ text: fill(stage.partLabel, vars), ds: midDs - 0.05, dx: 0, h: (lay.top + lay.bottom) / 2 - size * 0.4, style: 'label', size: size * 1.2 });
    } else if (stage.layout === 'map') {
      // A map is named above it, its legend just under the name (people pass in front of its base).
      labels.push({ text: main, ds: midDs, dx: 0, h: lay.top + 0.85, style: 'label', size });
      if (stage.legend) labels.push({ text: fill(stage.legend, vars), ds: midDs - 0.05, dx: 0, h: lay.top + 0.35, style: 'guide', size: legendSize });
    } else if (wallLike) {
      // The highlighted rows are named above the wall when they are its top, beside it when they are its base.
      const upper = cn > 0 && ch > (lay.top + lay.bottom) / 2;
      const partAbove = partText !== '' && upper;
      labels.push({ text: main, ds: midDs, dx: 0, h: lay.top + (partAbove ? 0.95 : 0.4), style: 'label', size });
      if (partText && partAbove) labels.push({ text: partText, ds: midDs - 0.05, dx: cx - this.anchorX, h: lay.top + 0.22, style: 'label', size: partSize });
      else if (partText && cn > 0) {
        const width = labelWidth(partText) * partSize;
        const side = cx - this.anchorX >= 0 ? 1 : -1;
        labels.push({ text: partText, ds: midDs - 0.05, dx: side * (lay.halfWidth + width / 2 + 0.15), h: ch, style: 'label', size: partSize });
      }
    } else {
      const mainH = Math.max(2.1, lay.top + 1.2);
      labels.push({ text: main, ds: lay.back + 0.3, dx: 0, h: mainH, style: 'label', size });
      if (partText && cn > 0) labels.push({ text: partText, ds: cs - this.anchorS, dx: cx - this.anchorX, h: lay.top + 0.6, style: 'label', size: partSize });
      if (stage.legend) labels.push({ text: fill(stage.legend, vars), ds: lay.back + 0.3, dx: 0, h: this.below(main, size, mainH, legendSize), style: 'guide', size: legendSize });
    }
    if (!stage.partLabel && stage.highlightLabel && c.part > 0.01) {
      const first = lay.slots[from === 'end' ? n - 1 : 0]!;
      labels.push({ text: stage.highlightLabel, ds: first.s - this.anchorS, dx: first.x - this.anchorX, h: first.h + 1.2, style: 'label', size: size * 0.72 });
    }
    if (stage.legend && wallLike && stage.layout !== 'map') {
      const legend = fill(stage.legend, vars);
      if (ring || lay.bottom > 0.5) {
        labels.push({ text: legend, ds: midDs - 0.1, dx: 0, h: ring ? lay.bottom : lay.bottom - 0.22, style: 'guide', size: legendSize });
      } else {
        // A wall standing on the floor: the legend stands beside its base, away from the part label.
        const width = labelWidth(legend) * legendSize;
        const side = labels.some((l) => l.dx > lay.halfWidth) ? -1 : 1;
        labels.push({ text: legend, ds: midDs - 0.1, dx: side * (lay.halfWidth + width / 2 + 0.15), h: lay.bottom + 0.3, style: 'guide', size: legendSize });
      }
    }
    for (const mark of stage.marks ?? []) {
      const slot = lay.slots[clamp(mark.at, 1, n) - 1];
      if (!slot) continue;
      // Beside the unit that completes the mark (the end of a row on a ground chart).
      const side = (stage.layout ?? 'grid') === 'grid' ? (stage.spacing ?? 1.1) * 0.5 + size * 0.9 : 0;
      labels.push({ text: mark.label, ds: slot.s - this.anchorS, dx: slot.x - this.anchorX + side, h: slot.h + size * 0.5, style: 'guide', size: Math.max(0.16, size * 0.6) });
    }
    const aside = this.asideText(stage, c.ds);
    if (aside) {
      // Another figure of the same year, apart from the share: high on the side away from the part label.
      const width = labelWidth(aside) * partSize;
      const side = labels.some((l) => l.style === 'label' && l.dx > lay.halfWidth) ? -1 : 1;
      labels.push({ text: aside, ds: midDs - 0.05, dx: side * (lay.halfWidth + width / 2 + 0.15), h: Math.max(lay.bottom + 0.9, lay.top - partSize * 0.8), style: 'label', size: partSize });
    }
    grid.labels = labels;
    if (req.cfg.focus) {
      this.path.localToWorld(this.anchorS + midDs, this.anchorX, wallLike ? (lay.top + lay.bottom) / 2 : 0.8, _p);
      this.hooks.focus(_p.clone());
    }
  }

  private updateAssetUnits(dt: number): void {
    const g = this.grid;
    if (!g) return;
    const before = g.t;
    g.t += dt;
    // A soft sound as units appear and as the counted share lights up (rails clack, lamps switch on, gears catch).
    let appeared = false;
    let lit = false;
    for (let i = 0; i < g.total; i++) {
      const a = g.appear[i]!;
      if (a >= 0 && before < a && g.t >= a) appeared = true;
      const sw = g.switchAt[i]!;
      if (Number.isFinite(sw) && before < sw && g.t >= sw) lit = true;
    }
    if (lit) this.hooks.sound('unit');
    else if (appeared) this.hooks.sound('unitIn');
    if (g.fadeTo < g.fade) g.fade = Math.max(g.fadeTo, g.fade - dt / 0.6);
    for (let i = 0; i < g.total; i++) {
      const a = g.appear[i]!;
      const kAppear = a < 0 ? 1 : clamp((g.t - a) / g.grow, 0, 1);
      const kSwitch = clamp((g.t - g.switchAt[i]!) / g.switchDur, 0, 1);
      const off = kAppear * (1 - kSwitch) * g.fade;
      const on = kAppear * kSwitch * g.fade;
      const size = g.size[i]!;
      g.off.setScale(i, off <= 0 ? 0 : easeOutBack(Math.min(1, off), 1.6) * size);
      g.on.setScale(i, on <= 0 ? 0 : easeOutBack(Math.min(1, on), 1.6) * Math.max(0.35, g.onScale[i]!) * size);
    }
    g.off.commit();
    g.on.commit();
    if (g.decor) {
      const k = clamp((g.t - g.decorAt) / g.decorDur, 0, 1) * g.fade;
      for (let i = 0; i < g.decor.positions.length; i++) g.decor.setScale(i, k <= 0 ? 0 : easeOutBack(Math.min(1, k), 1.6) * 0.8);
      g.decor.commit();
    }
    if (g.stage === this.stageIndex && this.stageTime > g.labelAt && !this.stageFlags.has('gridLabel')) {
      this.stageFlags.add('gridLabel');
      this.labelsAt = this.stageTime;
      for (const l of g.labels) this.label(l.text, l.ds, l.dx, l.h, l.style, l.size);
      this.hooks.sound('reveal');
    }
  }

  /** The second figure a unit chart names beside it (`asideLabel` · the value of `asideKey`), or ''. */
  private asideText(stage: DataStageConfig, ds: DatasetConfig | undefined): string {
    if (!stage.asideKey || !stage.asideLabel || typeof ds?.values[stage.asideKey] !== 'number') return '';
    return `${tr(stage.asideLabel)} · ${formatQuantity(valueOf(ds, stage.asideKey), ds.unit)}`;
  }

  /** A caption followed by the sentence about the second figure (both in the language shown). */
  private withAside(caption: string, stage: DataStageConfig): string {
    if (!stage.asideCaption) return caption;
    const more = fill(stage.asideCaption, {});
    return caption ? `${caption}\n${more}` : more;
  }

  private enterDissipate(stage: DataStageConfig): void {
    this.fadeLabels();
    // (a paced show's chart caption is read to the end first: its closing words wait their turn)
    const req = this.req;
    if (stage.caption && req) {
      if (this.pace && this.captionRemaining() > 0.3) this.queuedCaption = { title: this.captionTitle, body: stage.caption, source: req.cfg.source };
      else this.caption(stage.caption);
    }
    this.hooks.sound('dissolve');
    // Scattering: everyone walks off, away from the middle of the chart, and fades on the way.
    let cs = 0; let cx = 0; let cn = 0;
    for (const p of this.people) if (p.active) { cs += p.s; cx += p.x; cn++; }
    cs /= Math.max(1, cn); cx /= Math.max(1, cn);
    const rng = mulberry32(cn * 13 + 1);
    for (let i = 0; i < CAPACITY; i++) {
      const p = this.personAt(i);
      if (!p.active) continue;
      if (stage.scatter) {
        const a = Math.atan2(p.x - cx, p.s - cs) + (rng() - 0.5) * 0.9;
        const d = 4 + rng() * 3;
        this.walkTo(i, { s: p.s + Math.cos(a) * d, x: p.x + Math.sin(a) * d, h: 0 }, rng() * 0.5, WALK_SPEED * 1.3, true);
      } else {
        this.moveTo(i, p.s, p.x, p.h, Math.random() * 0.6, 1.2, 0.9, 0);
      }
    }
    this.foldPeopleProps();
  }

  /** The bleachers, stairs, spotlight and caps of the figure charts go (the next chart has no figures). */
  private foldPeopleProps(): void {
    this.props.fold();
    this.stands = null;
    this.split = null;
    if (this.meLabel) this.texts.fade(this.meLabel);
    this.meLabel = null;
    this.me = -1;
  }

  private updateDissipate(stage: DataStageConfig, dt: number): void {
    const k = clamp(this.stageTime / (this.pace ? Math.max(0.3, this.exitTime() * 0.85) : Math.max(0.5, stage.duration * 0.8)), 0, 1);
    if (this.grid) {
      const before = this.grid.fade;
      this.grid.fade = Math.min(before, 1 - easeInOutCubic(k));
      if (before > 0.05 && Math.random() < dt * 30) {
        const i = Math.floor(Math.random() * this.grid.total);
        _p.copy(this.grid.off.positions[i]!).addScaledVector(_vel.copy(this.grid.off.positions[i]!).normalize(), 0.6);
        _vel.multiplyScalar(0.9);
        this.particles.emit(_p, _vel, 1.5, 0.16, 0.03, SPARK, 0.9, 0.4);
      }
    }
    for (const bar of this.bars) {
      const h = Math.max(0.0001, bar.height * (1 - easeInOutCubic(k)));
      bar.mesh.scale.set(BAR_W * (1 - k * 0.4), h, BAR_W * (1 - k * 0.4));
      if (bar.stack) {
        this.poseStack(bar, 1 - k);
      } else {
        bar.mesh.material.opacity = 1 - k;
        bar.mesh.material.transparent = true;
      }
      const emit = Math.round(dt * 70);
      for (let e = 0; e < emit; e++) {
        this.path.localToWorld(bar.s + (Math.random() - 0.5) * 1.2, bar.x + (Math.random() - 0.5) * 1.2, Math.random() * h, _p);
        _vel.copy(_p).normalize().multiplyScalar(0.8 + Math.random() * 1.2);
        _jit.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.6);
        _vel.add(_jit);
        this.particles.emit(_p, _vel, 1.4 + Math.random() * 1.2, 0.16, 0.03, bar.mesh.material.color, 0.9, 0.5);
      }
    }
  }

  // ---- frame update ---------------------------------------------------------

  update(dt: number): void {
    this.time += dt;
    const req = this.req;
    if (!req) {
      // The caption of the show that just ended, still up to be read (then its closing words, if any).
      if (this.captionLeft > 0) {
        this.captionLeft -= dt;
        if (this.captionLeft <= 0) {
          const next = this.queuedCaption;
          this.queuedCaption = null;
          if (next) {
            this.showCaption(next);
            this.captionLeft = readingTime(this.captionBody);
          } else {
            this.captionLeft = 0;
            this.hooks.hideCaption();
          }
        }
      }
      return;
    }
    if (this.queuedCaption && this.captionRemaining() <= 0) {
      this.showCaption(this.queuedCaption);
      this.queuedCaption = null;
    }
    this.showTime += dt;
    if (req.onRestore && this.restoreT < 1 && this.showTime >= this.restoreFrom) {
      this.restoreT = clamp(this.restoreT + dt / this.restoreSeconds(), 0, 1);
      req.onRestore(easeInOutCubic(this.restoreT));
    }
    const stage = req.cfg.stages[this.stageIndex];
    if (!stage) {
      this.finish();
      return;
    }
    this.stageTime += dt;
    switch (stage.type) {
      case 'crowd': this.updateCrowd(stage); break;
      case 'proportion':
      case 'units':
        if (!stage.asset) this.updatePeopleUnits();
        break;
      case 'bars': this.updateBars(dt); break;
      case 'dissipate': this.updateDissipate(stage, dt); break;
      default: break;
    }
    this.updateAssetUnits(dt);
    this.updatePeople(dt, stage.type === 'dissipate');
    this.updateMe();
    this.props.update(dt);
    if (this.pace) this.watchChart(dt, stage);
    if (this.stageDone(stage)) {
      if (stage.type !== 'dissipate') {
        for (const handle of this.labels) this.texts.fade(handle);
        this.labels = [];
        this.meLabel = null;
        this.me = -1;
      }
      this.nextStage();
    }
  }

  /** Seconds the memory takes to wind back during the show. */
  private restoreSeconds(): number {
    const authored = Math.max(0.5, this.req?.cfg.restoreDuration ?? 3.5);
    const pace = this.pace;
    // In place it begins as the chart clears, at its own pace: what is left once the show is over eases on as the
    // memory completes. Otherwise within the show.
    if (!pace || pace.inPlace) return authored;
    return Math.min(authored, pace.enter + pace.hold + pace.exit);
  }

  /** Paced: seconds the show takes to clear (figures leave at their own pace: until the last has gone). */
  private exitTime(): number {
    const exit = this.pace?.exit ?? 0.7;
    for (const p of this.people) if (p.active) return Math.max(exit, FIGURE_EXIT);
    return exit;
  }

  /**
   * Whether a stage has run its course. As authored: its duration. Paced: a chart once it has formed and its numbers
   * have been held (`hold`) — a player still looking at them keeps them a moment longer (but never has to wait for
   * them: looking away, or once read, the show goes on); the clearing in `exit`. A chart and its caption go together:
   * it stays until the caption under it can have been read (clearing as the reading ends), and the clearing lasts
   * until its own closing words have been read; nothing is left on screen once the show is over.
   */
  private stageDone(stage: DataStageConfig): boolean {
    const t = this.stageTime;
    const pace = this.pace;
    if (!pace || stage.type === 'pause') return t >= Math.max(0.5, stage.duration);
    if (stage.type === 'dissipate') return t >= this.exitTime() && !this.queuedCaption && this.captionRemaining() <= 0.15;
    if (this.captionRemaining() > this.exitTime()) return false;
    // (a chart that never showed its numbers ends where it was authored to, and later)
    if (t >= Math.max(0.5, stage.duration) + 8) return true;
    const due = Math.max(this.labelsAt + LABEL_WRITE + pace.hold, this.settledAt + SETTLE_HOLD);
    if (t < due) return false;
    return !(this.seen < pace.hold * 0.8 && t < due + READ_GRACE && this.lookingAtChart());
  }

  /** Paced charts: when the chart stood complete, and how long the player has had its numbers in view. */
  private watchChart(dt: number, stage: DataStageConfig): void {
    if (stage.type === 'dissipate' || stage.type === 'pause') return;
    if (this.settledAt === Infinity && this.chartSettled(stage)) this.settledAt = this.stageTime;
    if (this.stageTime >= this.labelsAt && this.lookingAtChart()) this.seen += dt;
  }

  /** The chart stands complete: objects once they have taken shape; figures once every one has arrived and lit. */
  private chartSettled(stage: DataStageConfig): boolean {
    if (stage.asset || stage.type === 'bars') return this.stageTime >= (this.pace?.enter ?? 0);
    if (stage.type === 'crowd') {
      const info = this.crowdInfo;
      if (!this.stageFlags.has('labelA') || (info && info.nB > info.nA && !this.stageFlags.has('waveB'))) return false;
    } else {
      if (!this.stageFlags.has('highlight')) return false;
      if (this.proportionInfo?.plan && !this.stageFlags.has('splitLabels')) return false;
    }
    if (stage.act && !this.stageFlags.has('act') && !this.stageFlags.has('splitLabels')) return false;
    for (const p of this.people) if (p.active && (p.delay > 0 || p.t < 1 || p.colorT < 1 || p.cheer >= 0)) return false;
    return true;
  }

  /** The player is looking toward the middle of the chart (no way to tell: as if they were). */
  private lookingAtChart(): boolean {
    const area = this.area;
    if (!area || !this.hooks.looking) return true;
    this.path.localToWorld((area.s0 + area.s1) / 2, (area.x0 + area.x1) / 2, Math.max(0.6, area.top * 0.5), _p);
    return this.hooks.looking(_p);
  }

  private updatePeople(dt: number, dissolving: boolean): void {
    let maxIndex = -1;
    this.roleCounts.fill(0);
    const turnK = 1 - Math.exp(-dt * 7);
    for (let i = 0; i < CAPACITY; i++) {
      const p = this.people[i]!;
      if (!p.active) continue;
      let walking = false;
      let heading = p.faceYaw;
      if (p.delay > 0) {
        p.delay -= dt;
      } else if (p.t < 1) {
        p.t = Math.min(1, p.t + dt / p.dur);
        if (p.walk) {
          // On foot: an even pace with soft starts and stops, facing the way it goes.
          const e = smoothstep(0, 1, p.t);
          p.s = lerp(p.fromS, p.toS, e);
          p.x = lerp(p.fromX, p.toX, e);
          p.h = lerp(p.fromH, p.toH, e);
          // A walker leaving for good fades over the last stretch, as if into the distance.
          p.scale = p.scaleTo <= 0 ? p.scaleFrom * (1 - smoothstep(0.55, 1, p.t)) : lerp(p.scaleFrom, p.scaleTo, e);
          const ds = p.toS - p.fromS;
          const dx = p.toX - p.fromX;
          if (ds * ds + dx * dx > 0.01) heading = Math.atan2(dx, -ds) / DEG;
          walking = p.t < 0.97;
        } else {
          const e = easeInOutCubic(p.t);
          p.s = lerp(p.fromS, p.toS, e);
          p.x = lerp(p.fromX, p.toX, e);
          p.h = lerp(p.fromH, p.toH, easeOutCubic(p.t)) + Math.sin(p.t * Math.PI) * p.arc;
          p.scale = p.scaleFrom === 0 && p.scaleTo > 0 ? easeOutBack(p.t, 2.2) * p.scaleTo : lerp(p.scaleFrom, p.scaleTo, e);
        }
        if (dissolving && Math.random() < dt * 6) {
          this.path.localToWorld(p.s, p.x, p.h + 0.6, _p);
          _vel.copy(_p).normalize().multiplyScalar(0.9);
          this.particles.emit(_p, _vel, 1.4, 0.14, 0.02, p.color, 0.9, 0.4);
        }
        if (p.t >= 1 && p.scaleTo <= 0) {
          p.active = false;
          p.scale = 0;
        }
      }
      if (p.colorT < 1) {
        if (p.colorDelay > 0) p.colorDelay -= dt;
        else {
          p.colorT = Math.min(1, p.colorT + dt / 0.35);
          p.color.copy(p.colorFrom).lerp(p.colorTo, p.colorT);
        }
      }
      let hopH = 0;
      if (p.hop < 0) p.hop += dt;
      else if (p.hop < 0.45 && p.hop >= 0) {
        p.hop += dt;
        hopH = Math.sin((p.hop / 0.45) * Math.PI) * 0.45;
        if (p.hop >= 0.45) p.hop = 9;
      }
      // Cheering: a few happy hops, each a little lower.
      if (p.cheer >= 0) {
        const el = this.time - p.cheer;
        if (el > 2.8) p.cheer = -1;
        else if (el > 0) hopH = Math.max(hopH, Math.abs(Math.sin(el * 6.5)) * 0.34 * (1 - el / 2.8));
      }
      if (p.grow < 1) p.grow = Math.min(1, p.grow + dt / 0.35);
      // Standing figures breathe; figures lifted into the air drift up and down.
      const lifted = p.t >= 1 && this.split?.lift === true && i < this.split.done;
      const idle = p.t >= 1 ? (lifted ? Math.sin(this.time * 1.7 + p.phase) * 0.09 : Math.abs(Math.sin(this.time * 2.2 + p.phase)) * 0.04) : 0;
      p.yaw += turn(p.yaw, heading) * turnK;
      let gait = 0;
      let roll = 0;
      if (walking) {
        p.step += dt * 11;
        gait = Math.abs(Math.sin(p.step)) * 0.06;
        roll = Math.sin(p.step) * 6 * DEG;
      }
      const sc = Math.max(0.0001, p.scale * (p.grow < 1 ? easeOutBack(p.grow, 1.8) : 1));
      if (p.roleDelay > 0) p.roleDelay -= dt;
      else if (p.nextRole !== p.role) {
        p.role = p.nextRole;
        p.rolePop = 0;
      }
      this.path.localFrame(p.s, p.x, p.h + hopH + idle + gait + (PERSON_H / 2) * sc, _frame);
      this.path.quaternionAt(p.s, p.x, p.yaw, _q);
      // A slight waddle from foot to foot.
      if (roll !== 0) _q.multiply(_qRoll.setFromAxisAngle(_zAxis, roll));
      _m.compose(_frame.pos, _q, _s.set(sc, sc, sc));
      this.mesh.setMatrixAt(i, _m);
      this.mesh.setColorAt(i, p.color);
      maxIndex = i;
      if (p.role >= 0 && p.active) {
        // The accessory pops on with a little overshoot.
        p.rolePop = Math.min(1, p.rolePop + dt / 0.32);
        const pop = Math.max(0.0001, easeOutBack(p.rolePop, 2.4));
        _acc.multiplyMatrices(_m, _pop.makeScale(pop, pop, pop));
        this.roleMeshes[p.role]!.setMatrixAt(this.roleCounts[p.role]!++, _acc);
      }
    }
    this.mesh.count = maxIndex + 1;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.roleMeshes.forEach((acc, r) => {
      const count = this.roleCounts[r]!;
      if (count > 0 || acc.count > 0) acc.instanceMatrix.needsUpdate = true;
      acc.count = count;
    });
  }
}

let barGeometry: THREE.BufferGeometry | null = null;

/** Unit box with its base at y = 0, scaled per bar. */
function barUnitGeometry(): THREE.BufferGeometry {
  if (!barGeometry) {
    barGeometry = new THREE.BoxGeometry(1, 1, 1);
    barGeometry.translate(0, 0.5, 0);
  }
  return barGeometry;
}
