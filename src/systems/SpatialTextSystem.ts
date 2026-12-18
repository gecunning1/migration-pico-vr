import * as THREE from 'three';
import type { TextConfig, TextMode, TextStyle } from '../core/Config';
import { clamp, damp, smoothstep } from '../core/math';
import type { PlanetPath } from '../player/PlanetPath';
import { createFrame } from '../player/PlanetPath';
import { currentInfo } from '../i18n';
import { acquireTextTexture, releaseTextKey, revealLength, textLineCount, type TextTextureOptions } from './TextRenderer';

const DEFAULT_SIZE: Record<TextStyle, number> = {
  narrative: 0.36,
  guide: 0.26,
  title: 0.7,
  year: 0.95,
  label: 0.34,
  sign: 0.3,
  bubble: 0.3,
};

type ItemState = 'hidden' | 'showing' | 'fading' | 'done';

/** Owner of the data shows' own labels (DataVisualizationSystem): part of the data, not of the lines. */
export const DATA_OWNER = 'data-viz';

interface TextItem {
  cfg: TextConfig;
  baseS: number;
  owner: string;
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> | null;
  /** The texture's cache key and the text as drawn (in the language of the moment it was made). */
  tex: { key: string; shown: string } | null;
  uniforms: { uReveal: { value: number }; uLines: { value: number }; uInk: { value: number }; uRtl: { value: number } };
  state: ItemState;
  reveal: number;
  opacity: number;
  shownTime: number;
  lift: number;
  basePos: THREE.Vector3;
  baseUp: THREE.Vector3;
  fixedQuat: THREE.Quaternion;
  triggered: boolean;
  announced: boolean;
  manualPos: boolean;
  /** 1 = drawn normally, 0 = held back while a data chart owns the view. */
  quiet: number;
  /** 0 = drawn normally, 1 = held back while a nearer line stands over it on screen (V18). */
  veil: number;
  /** A nearer line stands over it this frame (see separate). */
  veiled: boolean;
  /** The node's data line, moved to float above its chart (shown like a billboard). */
  zoneFloat: boolean;
  /** How far an interaction line has dipped to stay in view while the player looks down. */
  dip: number;
  /** `follow: work` lines: smoothed position beyond the work point (valid once placed). */
  followPos: THREE.Vector3;
  followPlaced: boolean;
  /**
   * A `follow: work` line triggered while the one before is still being read: its turn in the queue (0: not
   * waiting). It takes over once that one has been on screen long enough to read.
   */
  queued: number;
}

/**
 * Seconds a line needs on screen to be read (written in, then read), in the language shown: about 0.14 s a Chinese
 * character, 0.33 s a word.
 */
function readTime(item: TextItem): number {
  const text = item.tex?.shown ?? item.cfg.text;
  const cjk = /[぀-ヿ㐀-鿿가-힯]/u.test(text);
  const n = cjk ? [...text.replace(/\s+/g, '')].length * 0.14 : text.split(/\s+/).filter(Boolean).length * 0.33;
  const hold = item.cfg.hold ?? 7;
  return clamp(1.5 + n, 2.5, hold > 0 ? Math.min(hold, 9) : 9);
}

/** Area a data sequence occupies: other texts stay out of it, the node's data line floats above it. */
export interface DataTextZone {
  s0: number;
  s1: number;
  top: number;
  owner: string;
}

export interface TextHandle {
  readonly id: string;
}

const PLANE = new THREE.PlaneGeometry(1, 1);
/** Metres a line in a room keeps clear of its walls. */
const ROOM_MARGIN = 0.1;
const _frame = createFrame();
const _m = new THREE.Matrix4();
const _x = new THREE.Vector3();
const _z = new THREE.Vector3();
const _p = new THREE.Vector3();
const _v = new THREE.Vector3();
const _camUp = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _corner = new THREE.Vector3();

/** Where a text plane is drawn on screen this frame: [x0, y0, x1, y1] in normalised device units (null: behind). */
function screenBox(mesh: THREE.Mesh, camera: THREE.Camera): [number, number, number, number] | null {
  mesh.updateMatrixWorld();
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [u, v] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] as const) {
    _corner.set(u, v, 0).applyMatrix4(mesh.matrixWorld).project(camera);
    if (_corner.z > 1) return null;
    x0 = Math.min(x0, _corner.x);
    x1 = Math.max(x1, _corner.x);
    y0 = Math.min(y0, _corner.y);
    y1 = Math.max(y1, _corner.y);
  }
  return [x0, y0, x1, y1];
}

/** How much of the smaller of two screen boxes the other covers (0..1). */
function overlap(a: [number, number, number, number], b: [number, number, number, number]): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const area = Math.min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1]));
  return area > 0 ? (w * h) / area : 0;
}

function revealPatch(material: THREE.MeshBasicMaterial, uniforms: TextItem['uniforms']): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uReveal = uniforms.uReveal;
    shader.uniforms.uLines = uniforms.uLines;
    shader.uniforms.uInk = uniforms.uInk;
    shader.uniforms.uRtl = uniforms.uRtl;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uReveal;\nuniform float uLines;\nuniform float uInk;\nuniform float uRtl;')
      .replace('#include <map_fragment>', `#include <map_fragment>
{
  float lineIdx = floor(clamp(1.0 - vMapUv.y, 0.0, 0.999) * uLines);
  float lr = clamp(uReveal * uLines - lineIdx, 0.0, 1.0);
  float edgeX = lr * 1.25 - 0.12;
  // (right to left in Arabic, Persian and Hebrew: the pen starts at the right)
  float penX = mix(vMapUv.x, 1.0 - vMapUv.x, uRtl);
  // Handwritten lines: a hard pen edge with wet ink just behind it, drying to the text's colour.
  float soft = mix(0.1, 0.025, uInk);
  diffuseColor.a *= 1.0 - smoothstep(edgeX - soft, edgeX + 0.02, penX);
  float wet = uInk * (1.0 - smoothstep(0.0, 0.16, edgeX - penX)) * step(penX, edgeX) * step(lr, 0.999);
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.42, 0.38, 0.36), wet * 0.8);
}`);
  };
}

/**
 * Spatial narrative text. Location texts write themselves in as the player
 * approaches, then drift up and fade once passed. Triggered texts (memory
 * progress thresholds, events, node entry) appear on demand and fade after
 * their hold time.
 */
export class SpatialTextSystem {
  readonly group = new THREE.Group();
  textScale = 1;
  /** Global opacity multiplier (world tuning × player setting). */
  opacity = 1;
  /** The console's switch for the lines (world.json `display.texts`): off, none shows but the data's own labels. */
  linesOn = true;
  onShown: ((id: string) => void) | null = null;
  /** A handwritten line (`write`) starts writing itself in: the pencil of its node (`owner`). */
  onWrite: ((owner: string) => void) | null = null;
  private readonly items = new Map<string, TextItem>();
  private readonly path: PlanetPath;
  private zone: DataTextZone | null = null;
  /** Object each node's interaction is working on right now (for `follow: work` lines). */
  private readonly work = new Map<string, THREE.Vector3>();
  /** Last turn handed out to a waiting `follow: work` line. */
  private queueTurn = 0;

  constructor(path: PlanetPath) {
    this.path = path;
    this.group.name = 'spatial-text';
  }

  add(cfg: TextConfig, baseS: number, owner: string): TextHandle {
    const key = `${owner}:${cfg.id}`;
    this.removeKey(key);
    const uniforms = { uReveal: { value: 0 }, uLines: { value: 1 }, uInk: { value: cfg.write ? 1 : 0 }, uRtl: { value: 0 } };
    const item: TextItem = {
      cfg,
      baseS,
      owner,
      mesh: null,
      tex: null,
      uniforms,
      state: 'hidden',
      reveal: 0,
      opacity: 0,
      shownTime: 0,
      lift: 0,
      basePos: new THREE.Vector3(),
      baseUp: new THREE.Vector3(),
      fixedQuat: new THREE.Quaternion(),
      triggered: false,
      announced: false,
      manualPos: false,
      quiet: 1,
      veil: 0,
      veiled: false,
      zoneFloat: false,
      dip: 0,
      followPos: new THREE.Vector3(),
      followPlaced: false,
      queued: 0,
    };
    this.placeItem(item);
    this.items.set(key, item);
    return { id: key };
  }

  /** Place a text at an explicit world position (data labels). */
  addAt(cfg: TextConfig, world: THREE.Vector3, owner: string): TextHandle {
    const handle = this.add({ ...cfg, trigger: cfg.trigger ?? { type: 'manual' } }, 0, owner);
    const item = this.items.get(handle.id);
    if (item) {
      item.manualPos = true;
      item.basePos.copy(world);
      item.baseUp.copy(world).normalize();
    }
    return handle;
  }

  setWorldPosition(handle: TextHandle, world: THREE.Vector3): void {
    const item = this.items.get(handle.id);
    if (!item) return;
    item.basePos.copy(world);
    item.baseUp.copy(world).normalize();
  }

  /**
   * Where a line stands across the road. One floating in a room (`room`) keeps its whole width inside the walls, as
   * drawn in the current language: a billboard turns to the eye, so its full width may lie across the room.
   */
  private lateral(item: TextItem): number {
    const x = item.cfg.x ?? 0;
    const room = item.cfg.room;
    if (room === undefined || !item.mesh) return x;
    const reach = room - ROOM_MARGIN - item.mesh.scale.x / 2;
    return reach <= 0 ? 0 : clamp(x, -reach, reach);
  }

  private placeItem(item: TextItem): void {
    const cfg = item.cfg;
    const s = item.baseS + cfg.s;
    const x = this.lateral(item);
    const mode = cfg.mode ?? 'path';
    const h = mode === 'ground' ? 0.06 : cfg.h ?? 2;
    this.path.localFrame(s, x, h, _frame);
    item.basePos.copy(_frame.pos);
    item.baseUp.copy(_frame.up);
    if (mode === 'ground') {
      _m.makeBasis(_frame.right, _frame.tangent, _frame.up);
      item.fixedQuat.setFromRotationMatrix(_m);
    } else {
      this.path.quaternionAt(s, x, cfg.yaw ?? 0, item.fixedQuat);
    }
  }

  private ensureMesh(item: TextItem): void {
    if (item.mesh) return;
    const style = item.cfg.style ?? 'narrative';
    const options: TextTextureOptions = { style, maxChars: item.cfg.maxChars, color: item.cfg.color };
    const tex = acquireTextTexture(item.cfg.text, options);
    item.tex = { key: tex.key, shown: tex.text };
    item.uniforms.uLines.value = tex.lines;
    item.uniforms.uRtl.value = currentInfo().dir === 'rtl' ? 1 : 0;
    const material = new THREE.MeshBasicMaterial({
      map: tex.texture,
      transparent: true,
      depthWrite: false,
      // A line that follows the work floats beyond it, often behind the stall or the shop front being worked on:
      // it is drawn over them so it can always be read (as is one asked to be, `over`).
      depthTest: !item.cfg.follow && !item.cfg.over,
      side: THREE.DoubleSide,
      toneMapped: false,
      opacity: 0,
      // Blended as usual, but the frame's alpha drops by the text's coverage: the line-art pass (post/InkPass)
      // finds the text by it and leaves it as written, so it stays readable.
      blending: THREE.CustomBlending,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    revealPatch(material, item.uniforms);
    const mesh = new THREE.Mesh(PLANE, material);
    const size = (item.cfg.size ?? DEFAULT_SIZE[style]) * this.textScale;
    const height = tex.emHeight * size;
    mesh.scale.set(height * tex.aspect, height, 1);
    mesh.userData.baseHeight = tex.emHeight * (item.cfg.size ?? DEFAULT_SIZE[style]);
    mesh.userData.aspect = tex.aspect;
    mesh.renderOrder = 10;
    mesh.frustumCulled = false;
    mesh.name = `text:${item.cfg.id}`;
    mesh.userData.vrSubtitle = item.cfg.mode !== 'ground' && (style === 'narrative' || style === 'guide');
    item.mesh = mesh;
    this.group.add(mesh);
    // Its width is known now (in this language): a line in a room is set inside the walls by it.
    if (item.cfg.room !== undefined && !item.manualPos && !item.zoneFloat && !item.cfg.follow) this.placeItem(item);
  }

  private releaseMesh(item: TextItem): void {
    if (!item.mesh) return;
    this.group.remove(item.mesh);
    item.mesh.material.dispose();
    item.mesh = null;
    if (item.tex) releaseTextKey(item.tex.key);
    item.tex = null;
  }

  private removeKey(key: string): void {
    const item = this.items.get(key);
    if (!item) return;
    this.releaseMesh(item);
    this.items.delete(key);
  }

  remove(handle: TextHandle): void {
    this.removeKey(handle.id);
  }

  removeOwner(owner: string): void {
    for (const [key, item] of [...this.items]) if (item.owner === owner) this.removeKey(key);
  }

  trigger(handle: TextHandle): void {
    const item = this.items.get(handle.id);
    if (item) this.triggerItem(item);
  }

  private triggerItem(item: TextItem): void {
    if (item.triggered) return;
    item.triggered = true;
    // Lines following the work share one spot: a new one takes over from the one before, once that one has been read
    // (a quick hand does not wipe a line away half read, nor lays two over each other): until then it waits its turn.
    if (item.cfg.follow && this.workLineBusy(item)) {
      item.queued = ++this.queueTurn;
      return;
    }
    this.showItem(item);
  }

  /** A triggered line appears (a `follow: work` line takes the spot over from the one before). */
  private showItem(item: TextItem): void {
    item.queued = 0;
    if (item.cfg.follow) {
      for (const other of this.items.values()) {
        if (other !== item && other.owner === item.owner && other.cfg.follow === item.cfg.follow && other.state === 'showing') other.state = 'fading';
      }
    }
    item.state = 'showing';
    item.shownTime = 0;
    item.reveal = 0;
    item.lift = 0;
    item.dip = 0;
  }

  /**
   * Another `follow: work` line of the same memory is still being read, or is waiting ahead of this one. With more
   * lines waiting behind, the one on screen gives way a little sooner (the words catch up with the hands).
   */
  private workLineBusy(item: TextItem): boolean {
    let showing: TextItem | null = null;
    let behind = 1;
    for (const other of this.items.values()) {
      if (other === item || other.owner !== item.owner || other.cfg.follow !== item.cfg.follow) continue;
      if (other.queued > 0 && other.state === 'hidden') {
        if (other.queued < (item.queued || Infinity)) return true;
        behind++;
      }
      if (other.state === 'showing') showing = other;
    }
    return showing !== null && showing.shownTime < readTime(showing) * (behind > 1 ? 0.7 : 1);
  }

  /** Waiting `follow: work` lines take their turn, one at a time per memory, in the order they were triggered. */
  private promoteQueued(): void {
    for (const item of this.items.values()) {
      if (item.queued <= 0) continue;
      if (item.state !== 'hidden') {
        item.queued = 0;
        continue;
      }
      if (!this.workLineBusy(item)) this.showItem(item);
    }
  }

  /** Fire progress-threshold texts for an owner. */
  triggerProgress(owner: string, progress: number): void {
    for (const item of this.items.values()) {
      if (item.owner !== owner || item.triggered) continue;
      const t = item.cfg.trigger;
      if (t?.type === 'progress' && progress >= (t.at ?? 0)) this.triggerItem(item);
    }
  }

  triggerEvent(owner: string, name: string): void {
    for (const item of this.items.values()) {
      if (item.owner !== owner || item.triggered) continue;
      const t = item.cfg.trigger;
      if ((t?.type === 'event' && t.name === name) || (name === 'enter' && t?.type === 'enter')) this.triggerItem(item);
    }
  }

  /**
   * While a data chart plays, every other text is held back (bridge lines,
   * road texts, signs never overlap the chart) and the node's own data line
   * floats above it. Data labels themselves are unaffected.
   */
  setDataZone(zone: DataTextZone | null): void {
    this.zone = zone;
    if (!zone) return;
    // Wherever the line was written, it accompanies the chart: resting just above it, facing the player.
    for (const item of this.items.values()) {
      if (!this.isDataLine(item)) continue;
      const style = item.cfg.style ?? 'narrative';
      const lines = textLineCount(item.cfg.text, { style, maxChars: item.cfg.maxChars ?? 13 });
      const height = (item.cfg.size ?? DEFAULT_SIZE[style]) * this.textScale * (lines * 1.42 + 0.63);
      this.path.localFrame((zone.s0 + zone.s1) / 2, 0, zone.top + 0.1 + height / 2, _frame);
      item.basePos.copy(_frame.pos);
      item.baseUp.copy(_frame.up);
      item.zoneFloat = true;
    }
  }

  /** The node's line that introduces its data (`trigger: data`). */
  private isDataLine(item: TextItem): boolean {
    const t = item.cfg.trigger;
    return Boolean(this.zone && item.owner === this.zone.owner && t?.type === 'event' && t.name === 'data');
  }

  /** The object a node's interaction works on (null: none); `follow: work` lines float just beyond it. */
  setWorkPoint(owner: string, world: THREE.Vector3 | null): void {
    if (!world) {
      this.work.delete(owner);
      return;
    }
    const point = this.work.get(owner);
    if (point) point.copy(world);
    else this.work.set(owner, world.clone());
  }

  /** Fade a text early (e.g. a data label at the end of its stage). */
  fade(handle: TextHandle): void {
    const item = this.items.get(handle.id);
    if (item && item.state !== 'done') item.state = 'fading';
  }

  /** Reset texts of an owner (dev jumps / node reset). */
  resetOwner(owner: string): void {
    for (const item of this.items.values()) {
      if (item.owner !== owner) continue;
      item.state = 'hidden';
      item.triggered = false;
      item.queued = 0;
      item.announced = false;
      item.reveal = 0;
      item.opacity = 0;
      item.lift = 0;
      if ((item.zoneFloat || item.followPlaced) && !item.manualPos) this.placeItem(item);
      item.zoneFloat = false;
      item.dip = 0;
      item.followPlaced = false;
      this.releaseMesh(item);
    }
  }

  /** The journey is over: every line still showing fades out and none appears any more. */
  retireAll(): void {
    for (const item of this.items.values()) {
      item.queued = 0;
      if (item.state === 'showing') item.state = 'fading';
      else if (item.state === 'hidden') {
        item.state = 'done';
        item.opacity = 0;
        this.releaseMesh(item);
      }
    }
  }

  /** Mark location texts before `s` as already read. */
  skipBefore(s: number): void {
    for (const item of this.items.values()) {
      if (item.cfg.trigger || item.manualPos) continue;
      if (item.baseS + item.cfg.s < s) {
        item.state = 'done';
        item.opacity = 0;
        this.releaseMesh(item);
      }
    }
  }

  relayout(): void {
    for (const item of this.items.values()) {
      if (item.mesh) {
        const h = (item.mesh.userData.baseHeight as number) * this.textScale;
        item.mesh.scale.set(h * (item.mesh.userData.aspect as number), h, 1);
      }
      // (after the new size: a line in a room is set inside its walls by its width)
      if (!item.manualPos) this.placeItem(item);
    }
  }

  /**
   * Lines never pile up on each other (V18, the user: "玩家在同一位置反复触发文字时，会出现多段文字重叠"). Measured where they
   * are drawn this frame (their screen boxes): when a line that came with something done (a trigger) comes up over an
   * older one of the same kind, the older gives way and fades; a line laid along the road is only held back (veiled)
   * while a nearer one stands over it, and comes back when they part.
   */
  private separate(camera: THREE.Camera): void {
    const shown: Array<{ item: TextItem; box: [number, number, number, number]; dist: number }> = [];
    for (const item of this.items.values()) {
      item.veiled = false;
      if (item.state !== 'showing' || item.owner === DATA_OWNER || item.manualPos) continue;
      // (the year written on the road and the titles keep their place: they are not read over one another)
      const style = item.cfg.style ?? 'narrative';
      if (item.cfg.mode === 'ground' || style === 'year' || style === 'title') continue;
      const mesh = item.mesh;
      // (a veiled line is still measured where it stands, or it would come and go each frame)
      if (!mesh || (item.veil < 0.02 && (!mesh.visible || mesh.material.opacity < 0.05))) continue;
      const box = screenBox(mesh, camera);
      if (box) shown.push({ item, box, dist: mesh.position.distanceTo(camera.getWorldPosition(_camPos)) });
    }
    if (shown.length < 2) return;
    // newest first: it keeps its place
    shown.sort((a, b) => a.item.shownTime - b.item.shownTime);
    for (let i = 0; i < shown.length; i++) {
      const a = shown[i]!;
      if (a.item.state !== 'showing' || a.item.veiled) continue;
      for (let j = i + 1; j < shown.length; j++) {
        const b = shown[j]!;
        if (b.item.state !== 'showing' || b.item.veiled) continue;
        if (overlap(a.box, b.box) <= 0.18) continue;
        if (a.item.cfg.trigger && b.item.cfg.trigger) b.item.state = 'fading';
        else (a.dist > b.dist ? a : b).item.veiled = true;
      }
    }
  }

  update(dt: number, camera: THREE.Camera, playerS: number): void {
    this.promoteQueued();
    for (const item of this.items.values()) {
      const cfg = item.cfg;
      const absS = item.baseS + cfg.s;
      const ahead = absS - playerS;
      const appear = cfg.appear ?? 16;
      const off = item.owner !== DATA_OWNER && (!this.linesOn || cfg.hidden === true);
      if (!cfg.trigger && !item.manualPos) {
        if (item.state === 'hidden' && ahead < appear && ahead > -1.5) {
          item.state = 'showing';
          item.shownTime = 0;
        } else if (item.state === 'showing' && ahead < -2.6) {
          item.state = 'fading';
        }
        if (item.state === 'hidden' && !off && ahead < appear + 24 && ahead > -1.5) this.ensureMesh(item);
      } else if (item.state === 'showing') {
        const hold = cfg.hold ?? 7;
        if (hold > 0 && item.shownTime > hold) item.state = 'fading';
      }

      if (item.state === 'hidden' || item.state === 'done') {
        if (item.mesh && item.state === 'done') this.releaseMesh(item);
        if (item.mesh) item.mesh.visible = false;
        continue;
      }

      // Switched off in the console: its time passes as if it were shown (it is never seen nor heard), so switched
      // on again it comes back as the story stands, not all at once.
      if (off) {
        if (item.state === 'showing') {
          item.announced = true;
          item.shownTime += dt;
        } else {
          item.state = 'done';
          item.opacity = 0;
        }
        if (item.mesh) this.releaseMesh(item);
        continue;
      }

      const held = this.zone !== null && item.owner !== 'data-viz' && !this.isDataLine(item);
      item.quiet = damp(item.quiet, held ? 0 : 1, held ? 9 : 3, dt);
      if (held && item.quiet < 0.01 && item.state === 'showing') {
        // Wait (unread) until the chart is gone.
        if (item.mesh) item.mesh.visible = false;
        continue;
      }
      this.ensureMesh(item);
      const mesh = item.mesh!;
      mesh.visible = true;
      if (item.state === 'showing') {
        if (!item.announced) {
          item.announced = true;
          if (cfg.write) this.onWrite?.(item.owner);
          else this.onShown?.(cfg.id);
        }
        item.shownTime += dt;
        const chars = item.tex ? revealLength(item.tex.shown) : [...cfg.text].length;
        // Handwriting takes its time (a pencil, not a chime).
        item.reveal = clamp(item.reveal + dt / (cfg.writeTime ?? (0.45 + chars * 0.05) * (cfg.write ? 1.8 : 1)), 0, 1);
        item.opacity = damp(item.opacity, 1, 5, dt);
      } else {
        item.opacity = damp(item.opacity, 0, 3.2, dt);
        item.lift += dt * 0.45;
        if (item.opacity < 0.01) {
          item.state = 'done';
          this.releaseMesh(item);
          continue;
        }
      }
      item.uniforms.uReveal.value = item.reveal;
      if (cfg.follow === 'work' && !item.zoneFloat) this.followWork(item, camera, dt);
      else if (cfg.follow === 'view' && !item.zoneFloat) this.followView(item, camera, dt);
      const mode = item.zoneFloat || item.followPlaced ? 'billboard' : cfg.mode ?? 'path';
      const bob = mode === 'float' ? Math.sin(performance.now() * 0.0011 + absS) * 0.04 : 0;
      _p.copy(item.basePos).addScaledVector(item.baseUp, item.lift + bob);
      this.dipIntoView(item, mode, camera, dt);
      // Texts are read from a few metres away; fade them when the camera walks into them.
      camera.getWorldPosition(_camPos);
      const near = mode === 'ground' ? 1 : smoothstep(1.4, 3.4, _camPos.distanceTo(_p));
      item.veil = damp(item.veil, item.veiled ? 1 : 0, item.veiled ? 8 : 3, dt);
      mesh.material.opacity = item.opacity * near * item.quiet * (1 - item.veil) * (cfg.opacity ?? 1) * this.opacity;
      mesh.visible = mesh.material.opacity > 0.002;
      mesh.position.copy(_p);
      if (mode === 'billboard' || mode === 'float' || item.manualPos) {
        _z.copy(_camPos).sub(_p);
        _z.addScaledVector(item.baseUp, -_z.dot(item.baseUp));
        if (_z.lengthSq() < 1e-6) _z.set(0, 0, 1);
        _z.normalize();
        _x.crossVectors(item.baseUp, _z).normalize();
        _m.makeBasis(_x, item.baseUp, _z);
        mesh.quaternion.setFromRotationMatrix(_m);
      } else {
        mesh.quaternion.copy(item.fixedQuat);
      }
    }
    this.separate(camera);
  }

  /**
   * `follow: work`: the line floats just beyond the object the player is
   * working on, on the far side from the camera and a little above it, so it
   * sits in the upper part of the view while the player looks down at their
   * hands — from the front of a stall, its side or behind it. It glides when
   * the work moves to the next object; once the work stops it stays put.
   */
  private followWork(item: TextItem, camera: THREE.Camera, dt: number): void {
    const work = this.work.get(item.owner);
    if (!work) return;
    const up = _camUp.copy(work).normalize();
    _z.copy(work).sub(camera.getWorldPosition(_camPos));
    _z.addScaledVector(up, -_z.dot(up));
    const reach = _z.length();
    if (reach < 1e-3) return;
    _z.multiplyScalar(1 / reach);
    // Far enough from the eye that the line is not faded as "too close" (see `near` in update).
    const beyond = Math.max(1.6, 3.8 - reach);
    _v.copy(work).addScaledVector(_z, beyond).addScaledVector(up, 0.6);
    if (!item.followPlaced) {
      item.followPos.copy(_v);
      item.followPlaced = true;
    } else {
      item.followPos.lerp(_v, 1 - Math.exp(-3 * dt));
    }
    item.basePos.copy(item.followPos);
    item.baseUp.copy(item.followPos).normalize();
  }

  /**
   * V18 `follow: view`: the line floats before the eyes at reading distance, a little above the middle of the view
   * (what was just taken in the hand shows below it), easing after the view as it turns — D17's letters: the line of
   * the letter just picked up is read where the eyes are, not over the next one still on the floor.
   */
  private followView(item: TextItem, camera: THREE.Camera, dt: number): void {
    camera.getWorldDirection(_z);
    _camUp.setFromMatrixColumn(camera.matrixWorld, 1);
    _v.copy(camera.getWorldPosition(_camPos)).addScaledVector(_z, 2.8).addScaledVector(_camUp, 0.46);
    if (!item.followPlaced) {
      item.followPos.copy(_v);
      item.followPlaced = true;
    } else {
      item.followPos.lerp(_v, 1 - Math.exp(-3.5 * dt));
    }
    item.basePos.copy(item.followPos);
    item.baseUp.copy(item.followPos).normalize();
  }

  /**
   * Lines that accompany an interaction (event / progress triggers) keep to
   * the top of the frame while the player looks down at their hands — at a
   * counter, a desk, a suitcase — instead of hanging above the edge of the
   * view; they float back up once the player looks up again. Works on `_p`.
   */
  private dipIntoView(item: TextItem, mode: TextMode, camera: THREE.Camera, dt: number): void {
    const t = item.cfg.trigger;
    const cam = camera as THREE.PerspectiveCamera;
    let want = 0;
    if (item.mesh && cam.isPerspectiveCamera && !item.manualPos && !item.zoneFloat && mode !== 'ground' && (t?.type === 'event' || t?.type === 'progress')) {
      _v.copy(_p).applyMatrix4(cam.matrixWorldInverse);
      const depth = -_v.z;
      if (depth > 0.8) {
        const halfView = (cam.fov * Math.PI) / 360;
        const halfText = Math.atan((item.mesh.scale.y * 0.5) / depth);
        const limit = Math.tan(Math.max(0.05, halfView * 0.9 - halfText)) * depth;
        const over = _v.y - limit;
        if (over > 0) {
          // Sinking along the local up moves the text down the frame by up · camera-up.
          _camUp.setFromMatrixColumn(cam.matrixWorld, 1);
          want = over / Math.max(0.35, item.baseUp.dot(_camUp));
        }
      }
      // Never down into the props: at least 0.6 m above the ground.
      want = Math.min(want, Math.max(0, _p.length() - this.path.radius - 0.6));
    }
    item.dip = damp(item.dip, want, 6, dt);
    if (item.dip > 1e-4) _p.addScaledVector(item.baseUp, -item.dip);
  }

  /**
   * The language changed: every line on show is drawn again in it, where it is and as far written as it was (the
   * others take it up when they appear).
   */
  relocalize(): void {
    for (const item of this.items.values()) this.redrawItem(item);
  }

  /**
   * The console rewrote a line (`owner:id`) or switched it on or off: its words drawn again where it stands, as far
   * written as it was. `change` is for lines made from another setting (a bridge between memories); the others
   * already read the configuration's own line.
   */
  redraw(key: string, change: { text?: string; hidden?: boolean } = {}): void {
    const item = this.items.get(key);
    if (!item) return;
    if (change.text !== undefined) item.cfg.text = change.text;
    if (change.hidden !== undefined) item.cfg.hidden = change.hidden || undefined;
    this.redrawItem(item);
  }

  private redrawItem(item: TextItem): void {
    const old = item.mesh;
    if (!old) return;
    const { visible, position, quaternion } = old;
    const opacity = old.material.opacity;
    this.releaseMesh(item);
    this.ensureMesh(item);
    const mesh = item.mesh!;
    mesh.position.copy(position);
    mesh.quaternion.copy(quaternion);
    mesh.material.opacity = opacity;
    mesh.visible = visible;
  }

  /** Number of text meshes currently alive (performance panel). */
  get liveMeshes(): number {
    let n = 0;
    for (const item of this.items.values()) if (item.mesh) n++;
    return n;
  }

  dispose(): void {
    for (const key of [...this.items.keys()]) this.removeKey(key);
  }
}
