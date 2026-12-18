import * as THREE from 'three';
import { ART } from '../art/ArtShaders';
import { queueLamp } from '../art/ArtDirector';
import type { SceneConfig } from '../core/Config';
import { clamp, damp, lerp, smoothstep } from '../core/math';
import emotionJson from '../data/emotion.json';

/*
 * The emotional look of the journey (V10): every chapter has a mood made of light, shadow and colour — the colour
 * and strength of the main light on the scene's surfaces, how deep and how cool their shadows are, the air, the grade
 * of the picture, a restrained ink outline — and the mood moves with the memory: as the work goes on the look follows
 * keys set along the memory's progress (a street turning orange-red as the buns pile up, a room taken over by the cold
 * light of screens), and winds back with it.
 *
 * What it never touches is what the data shows are made of: the real lights of the scene (the data figures and their
 * stage are lit by them exactly as before), the fog those see, their materials. The mood reaches the scene's own toon
 * surfaces through their uniforms, the sky through the environment, and the picture through a grade the screen filter
 * leaves out wherever text or data is drawn (see ScreenFilter: the frame's alpha marks them).
 */

/** A look: any subset of the knobs (absent knobs come from the defaults, or from the key before). */
export type EmotionLook = Partial<Record<EmotionNumber, number> & Record<EmotionColor, string>>;

export interface EmotionKey {
  /** Memory progress (0..1) at which the look is reached. */
  at: number;
  look: EmotionLook;
}

/** A local warmth spreading from a point as the memory deepens (the old shop coming back in the present street). */
export interface EmotionBubble {
  /** Node-relative [s, x, h]. */
  at: number[];
  /** Radius (m) at `from` and at `to` (memory progress). */
  radius: number[];
  from: number;
  to: number;
  /** Width (m) of its soft edge. */
  soft?: number;
  /** Main light and fill inside (multipliers as colours), and the saturation of the surfaces there. */
  key?: string;
  ambient?: string;
  saturation?: number;
}

/** Lamps the mood hangs over a place: industrial lights coming into a rhythm, the glow of screens. */
export interface EmotionLights {
  /** Node-relative [s, x, h] of each lamp head. */
  at: number[][];
  /** Memory progress over which they come on. */
  from: number;
  to: number;
  /** steady: on; pulse: breathing together; chase: one after the other; flicker: unsteady like screens. */
  pattern?: 'steady' | 'pulse' | 'chase' | 'flicker';
  /** Beats per second (chase, pulse), or the rig prop whose turns drive the beat (`follow`: one beat a turn). */
  rate?: number;
  follow?: string;
  strength?: number;
}

export interface EmotionChapter {
  /** The mood in words (editor). */
  mood?: string;
  base: EmotionLook;
  keys?: EmotionKey[];
  /** 0..1: how far the memory's keys move the look (editor: 情绪变化程度). */
  memory?: number;
  /** Seconds to ease into a new look (keys, a jump between chapters). */
  transition?: number;
  bubble?: EmotionBubble;
  lights?: EmotionLights;
}

export interface EmotionData {
  version: number;
  defaults: EmotionLook;
  chapters: Record<string, EmotionChapter>;
}

export type EmotionNumber =
  | 'keyIntensity' | 'ambient' | 'ambientFloor' | 'shadowDepth' | 'shadowEdge' | 'contact' | 'rim'
  | 'exposure' | 'contrast' | 'saturation' | 'temperature' | 'tint' | 'shadowAmount' | 'highlightAmount' | 'accentAmount' | 'vignette'
  | 'fogAmount' | 'fogScale' | 'skyAmount' | 'outline' | 'sunElevation' | 'sunAzimuth';
export type EmotionColor = 'keyColor' | 'ambientColor' | 'shadowTint' | 'shadowColor' | 'highlightColor' | 'accent' | 'fogColor' | 'skyColor' | 'outlineColor' | 'lampColor';

export interface KnobDef {
  key: EmotionNumber | EmotionColor;
  group: 'light' | 'shadow' | 'grade' | 'air' | 'line';
  /** Numbers: range, step and the value that changes nothing. Colours: the colour that changes nothing. */
  min?: number;
  max?: number;
  step?: number;
  neutral: number | string;
}

/**
 * Every knob, in the editor's order (its names and explanations are the editor's: see LookTab). `neutral` reproduces
 * the look before V10 (with the era's own toon light).
 */
export const EMOTION_KNOBS: readonly KnobDef[] = [
  { key: 'keyColor', group: 'light', neutral: '#ffffff' },
  { key: 'keyIntensity', group: 'light', min: 0.2, max: 2, step: 0.01, neutral: 1 },
  { key: 'sunElevation', group: 'light', min: 4, max: 80, step: 1, neutral: NaN },
  { key: 'sunAzimuth', group: 'light', min: -180, max: 180, step: 1, neutral: NaN },
  { key: 'ambient', group: 'light', min: 0, max: 2, step: 0.01, neutral: 1 },
  { key: 'ambientFloor', group: 'light', min: 0, max: 0.6, step: 0.01, neutral: 0 },
  { key: 'ambientColor', group: 'light', neutral: '#ffffff' },
  { key: 'lampColor', group: 'light', neutral: '#ffd49a' },
  { key: 'shadowDepth', group: 'shadow', min: 0, max: 1, step: 0.01, neutral: 0.4545 },
  { key: 'shadowTint', group: 'shadow', neutral: '#9fa3c6' },
  { key: 'shadowEdge', group: 'shadow', min: 0.02, max: 0.3, step: 0.01, neutral: 0.24 },
  { key: 'contact', group: 'shadow', min: 0, max: 1, step: 0.01, neutral: 0 },
  { key: 'rim', group: 'shadow', min: 0, max: 0.5, step: 0.01, neutral: 0.07 },
  { key: 'exposure', group: 'grade', min: -1.5, max: 1.5, step: 0.01, neutral: 0 },
  { key: 'contrast', group: 'grade', min: 0.5, max: 1.6, step: 0.01, neutral: 1 },
  { key: 'saturation', group: 'grade', min: 0, max: 2, step: 0.01, neutral: 1 },
  { key: 'temperature', group: 'grade', min: -1, max: 1, step: 0.01, neutral: 0 },
  { key: 'tint', group: 'grade', min: -1, max: 1, step: 0.01, neutral: 0 },
  { key: 'shadowColor', group: 'grade', neutral: '#000000' },
  { key: 'shadowAmount', group: 'grade', min: 0, max: 1, step: 0.01, neutral: 0 },
  { key: 'highlightColor', group: 'grade', neutral: '#ffffff' },
  { key: 'highlightAmount', group: 'grade', min: 0, max: 1, step: 0.01, neutral: 0 },
  { key: 'accent', group: 'grade', neutral: '#ffffff' },
  { key: 'accentAmount', group: 'grade', min: 0, max: 1, step: 0.01, neutral: 0 },
  { key: 'vignette', group: 'grade', min: 0, max: 1, step: 0.01, neutral: 0 },
  { key: 'fogColor', group: 'air', neutral: '#ffffff' },
  { key: 'fogAmount', group: 'air', min: 0, max: 1, step: 0.01, neutral: 0 },
  { key: 'fogScale', group: 'air', min: 0.2, max: 2, step: 0.01, neutral: 1 },
  { key: 'skyColor', group: 'air', neutral: '#ffffff' },
  { key: 'skyAmount', group: 'air', min: 0, max: 1, step: 0.01, neutral: 0 },
  { key: 'outline', group: 'line', min: 0, max: 1, step: 0.01, neutral: 0 },
  { key: 'outlineColor', group: 'line', neutral: '#2a2236' },
];

const NUMBER_KEYS = EMOTION_KNOBS.filter((k) => typeof k.neutral === 'number').map((k) => k.key as EmotionNumber);
const COLOR_KEYS = EMOTION_KNOBS.filter((k) => typeof k.neutral === 'string').map((k) => k.key as EmotionColor);

/** Layout of a look as numbers: one slot per number, three per colour (linear RGB); `sunW` the weight of a set sun. */
const SLOT = new Map<string, number>();
{
  let i = 0;
  for (const k of NUMBER_KEYS) SLOT.set(k, i++);
  for (const k of COLOR_KEYS) {
    SLOT.set(k, i);
    i += 3;
  }
  SLOT.set('sunW', i++);
  SLOT.set('size', i);
}
const SIZE = SLOT.get('size')!;
const slot = (k: string): number => SLOT.get(k)!;

const _c = new THREE.Color();
const _w = new THREE.Vector3();

/** A light's colour at the luminance of white (its hue alone: how bright it is, is its strength's). */
function normalized(c: THREE.Color): THREE.Color {
  const l = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  c.multiplyScalar(1 / Math.max(0.05, l));
  c.setRGB(Math.min(c.r, 2.2), Math.min(c.g, 2.2), Math.min(c.b, 2.2));
  return c;
}

const STORAGE_KEY = 'life-planet.emotion.v1';

/** What the editor keeps on this device: chapter overrides and the dev switches. */
export interface EmotionStored {
  chapters: Record<string, EmotionChapter>;
  defaults?: EmotionLook;
  /** Dev: draw the picture without the strong retro filter (scanlines, pixels) to judge light and colour. */
  artPreview?: boolean;
  /** Dev: the system off (the look before V10), for comparison. */
  disabled?: boolean;
  /** Dev: outlines off (to compare). */
  noOutline?: boolean;
}

function vectorOf(look: EmotionLook, into: Float32Array, from: Float32Array): Float32Array {
  into.set(from);
  for (const k of NUMBER_KEYS) {
    const v = look[k];
    if (typeof v === 'number' && Number.isFinite(v)) into[slot(k)] = v;
  }
  if (typeof look.sunElevation === 'number' || typeof look.sunAzimuth === 'number') into[slot('sunW')] = 1;
  for (const k of COLOR_KEYS) {
    const v = look[k];
    if (typeof v !== 'string' || !/^#[0-9a-f]{6}$/i.test(v)) continue;
    _c.set(v);
    const i = slot(k);
    into[i] = _c.r;
    into[i + 1] = _c.g;
    into[i + 2] = _c.b;
  }
  return into;
}

function mixVectors(a: Float32Array, b: Float32Array, t: number, out: Float32Array): Float32Array {
  for (let i = 0; i < SIZE; i++) out[i] = a[i]! + (b[i]! - a[i]!) * t;
  return out;
}

/** The values that change nothing (the look before V10). */
function neutralVector(): Float32Array {
  const v = new Float32Array(SIZE);
  for (const k of EMOTION_KNOBS) {
    if (typeof k.neutral === 'number') v[slot(k.key)] = Number.isFinite(k.neutral) ? k.neutral : 0;
    else {
      _c.set(k.neutral);
      const i = slot(k.key);
      v[i] = _c.r;
      v[i + 1] = _c.g;
      v[i + 2] = _c.b;
    }
  }
  return v;
}

/** A chapter's resolved keys: full vectors at their progress (the base at 0). */
interface Resolved {
  at: number[];
  vectors: Float32Array[];
  memory: number;
  transition: number;
}

/** The screen grade and the outline of this frame (handed to the screen filter). */
export interface EmotionGrade {
  on: number;
  exposure: number;
  contrast: number;
  saturation: number;
  temperature: number;
  tint: number;
  shadowColor: THREE.Color;
  shadowAmount: number;
  highlightColor: THREE.Color;
  highlightAmount: number;
  accent: THREE.Color;
  accentAmount: number;
  vignette: number;
  outline: number;
  outlineColor: THREE.Color;
  /** Dev: no strong retro filter this frame. */
  artPreview: boolean;
}

/** Where the system reads the journey from (the game manager). */
export interface EmotionHost {
  nodes(): ReadonlyArray<{ id: string; cfg: SceneConfig; built: boolean; progress: number; start: number; rigSpin(id: string): number | null }>;
  blendAt(s: number): { a: SceneConfig | null; b: SceneConfig | null; t: number };
  localToWorld(s: number, x: number, h: number, out: THREE.Vector3): THREE.Vector3;
  /** The environment's emotional sky and sun (see Environment.emotion). */
  env: { emotion: { sky: THREE.Color; skyAmount: number; sunElevation: number; sunAzimuth: number; sunWeight: number } };
}

/**
 * The emotional visual system: resolves each chapter's look at its memory's progress, blends the chapters across the
 * road between them like the atmosphere, eases toward it over the chapter's transition time, and applies it.
 */
export class EmotionalVisualSystem {
  /** Shipped looks (src/data/emotion.json) with this device's edits over them. */
  data: EmotionData;
  stored: EmotionStored;
  /** 0..1 strength of the outline the device can afford (quality: 0 off, 0.6 cheap, 1 full). */
  outlineQuality = 1;
  readonly grade: EmotionGrade = {
    on: 0, exposure: 0, contrast: 1, saturation: 1, temperature: 0, tint: 0,
    shadowColor: new THREE.Color(), shadowAmount: 0, highlightColor: new THREE.Color(1, 1, 1), highlightAmount: 0,
    accent: new THREE.Color(1, 1, 1), accentAmount: 0, vignette: 0, outline: 0, outlineColor: new THREE.Color(), artPreview: false,
  };
  /** Dev (tests): the look before V10 for this moment (not kept on the device, unlike `enabled`). */
  bypass = false;
  /** Dev (editor): the progress the look is shown at for one chapter (the memory itself is left alone). */
  preview: { id: string; progress: number } | null = null;
  /** The chapter whose look leads right now (editor). */
  current = '';
  currentProgress = 0;
  private readonly host: EmotionHost;
  private readonly resolved = new Map<string, Resolved>();
  private neutral = neutralVector();
  private defaults = new Float32Array(SIZE);
  private readonly state = new Float32Array(SIZE);
  private readonly target = new Float32Array(SIZE);
  private readonly tmpA = new Float32Array(SIZE);
  private readonly tmpB = new Float32Array(SIZE);
  private readonly tmpK = new Float32Array(SIZE);
  private fresh = true;
  private time = 0;
  /** Strength of the whole system (eases to 0 when switched off, so comparing never pops). */
  private weight = 1;

  constructor(host: EmotionHost) {
    this.host = host;
    this.stored = EmotionalVisualSystem.load();
    this.data = this.merged();
    this.rebuild();
  }

  static load(): EmotionStored {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      const v = raw ? (JSON.parse(raw) as EmotionStored) : null;
      if (v && typeof v === 'object' && v.chapters && typeof v.chapters === 'object') return v;
    } catch {
      /* storage unavailable */
    }
    return { chapters: {} };
  }

  /** The shipped looks (a fresh copy). */
  static shipped(): EmotionData {
    return JSON.parse(JSON.stringify(emotionJson)) as EmotionData;
  }

  private merged(): EmotionData {
    const base = EmotionalVisualSystem.shipped();
    if (this.stored.defaults) base.defaults = { ...base.defaults, ...this.stored.defaults };
    for (const [id, ch] of Object.entries(this.stored.chapters)) base.chapters[id] = ch;
    return base;
  }

  /** Apply edits made to `stored` at once (the editor's sliders), without writing them to the device yet. */
  touch(): void {
    this.data = this.merged();
    this.rebuild();
    // (an edit shows as it is, not eased in over the chapter's transition)
    this.fresh = true;
    this.grade.artPreview = Boolean(this.stored.artPreview);
  }

  /** Keep the device's edits (and the dev switches) and apply them. */
  save(): void {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.stored));
    } catch {
      /* storage unavailable */
    }
    this.touch();
  }

  /** A chapter as it plays now (shipped or edited). */
  chapter(id: string): EmotionChapter | undefined {
    return this.data.chapters[id];
  }

  /** Edit a chapter (the editor): a copy of it becomes this device's own. */
  editChapter(id: string): EmotionChapter {
    let own = this.stored.chapters[id];
    if (!own) {
      own = JSON.parse(JSON.stringify(this.data.chapters[id] ?? { base: {} })) as EmotionChapter;
      this.stored.chapters[id] = own;
    }
    return own;
  }

  resetChapter(id: string | null): void {
    if (id === null) this.stored.chapters = {};
    else delete this.stored.chapters[id];
    this.save();
  }

  /** Everything as it plays now, to replace src/data/emotion.json. */
  exportJson(): string {
    return JSON.stringify(this.data, null, 2);
  }

  importJson(text: string): boolean {
    try {
      const v = JSON.parse(text) as EmotionData;
      if (!v || typeof v !== 'object' || !v.chapters) return false;
      this.stored.chapters = v.chapters;
      if (v.defaults) this.stored.defaults = v.defaults;
      this.save();
      return true;
    } catch {
      return false;
    }
  }

  get enabled(): boolean {
    return !this.stored.disabled;
  }

  set enabled(on: boolean) {
    this.stored.disabled = !on;
    this.save();
  }

  /** Resolve every chapter's keys into full looks (after an edit). */
  rebuild(): void {
    this.neutral = neutralVector();
    vectorOf(this.data.defaults ?? {}, this.defaults, this.neutral);
    this.defaults[slot('sunW')] = 0;
    this.resolved.clear();
    for (const [id, ch] of Object.entries(this.data.chapters)) {
      const base = vectorOf(ch.base ?? {}, new Float32Array(SIZE), this.defaults);
      const at = [0];
      const vectors = [base];
      const keys = [...(ch.keys ?? [])].filter((k) => k && typeof k.at === 'number').sort((p, q) => p.at - q.at);
      for (const key of keys) {
        const prev = vectors[vectors.length - 1]!;
        if (key.at <= at[at.length - 1]! + 1e-4) {
          vectorOf(key.look ?? {}, prev, prev);
          continue;
        }
        at.push(clamp(key.at, 0, 1));
        vectors.push(vectorOf(key.look ?? {}, new Float32Array(SIZE), prev));
      }
      this.resolved.set(id, { at, vectors, memory: clamp(ch.memory ?? 1, 0, 1), transition: Math.max(0.05, ch.transition ?? 1.2) });
    }
  }

  /** A chapter's look at a memory progress, into `out` (the defaults for a chapter without a look). */
  lookAt(id: string | undefined, progress: number, out: Float32Array): Float32Array {
    const r = id ? this.resolved.get(id) : undefined;
    if (!r) {
      out.set(this.defaults);
      return out;
    }
    const { at, vectors } = r;
    let i = 0;
    while (i < at.length - 1 && progress > at[i + 1]!) i++;
    if (i >= at.length - 1) out.set(vectors[vectors.length - 1]!);
    else {
      const t = smoothstep(at[i]!, at[i + 1]!, progress);
      mixVectors(vectors[i]!, vectors[i + 1]!, t, out);
    }
    // (the memory's own changes, scaled: 0 keeps the chapter at its base look)
    if (r.memory < 0.999) mixVectors(vectors[0]!, out, r.memory, out);
    return out;
  }

  private progressOf(id: string): number {
    if (this.preview?.id === id) return this.preview.progress;
    const node = this.host.nodes().find((n) => n.id === id);
    return node && node.built ? clamp(node.progress, 0, 1) : 0;
  }

  /**
   * The look of this frame at arc length `s`: the chapters around the player at their memories' progress, blended
   * by position, eased by time; then written to the toon surfaces, the sky and the screen grade.
   */
  update(dt: number, s: number, active: boolean): void {
    this.time += dt;
    const { a, b, t } = this.host.blendAt(s);
    const pa = a ? this.progressOf(a.id) : 0;
    const pb = b ? this.progressOf(b.id) : 0;
    this.lookAt(a?.id, pa, this.tmpA);
    this.lookAt(b?.id, pb, this.tmpB);
    // (outside the chapters the sun keeps its authored course: a set sun counts only inside its chapter)
    if (!a) this.tmpA[slot('sunW')] = 0;
    if (!b) this.tmpB[slot('sunW')] = 0;
    mixVectors(this.tmpA, this.tmpB, t, this.target);
    const lead = t < 0.5 ? a : b;
    this.current = lead?.id ?? '';
    this.currentProgress = lead === a ? pa : pb;
    const rate = 3 / (this.resolved.get(this.current)?.transition ?? 1.2);
    if (this.fresh) {
      this.state.set(this.target);
      this.fresh = false;
    } else {
      const k = 1 - Math.exp(-rate * dt);
      for (let i = 0; i < SIZE; i++) this.state[i]! += (this.target[i]! - this.state[i]!) * k;
    }
    const on = this.enabled && active && !this.bypass ? 1 : 0;
    this.weight = damp(this.weight, on, 4, dt || 0.016);
    // (switched off at once when comparing in a still frame)
    if (dt === 0) this.weight = on;
    this.apply(this.weight);
    this.applyBubble(a, pa, b, pb, t);
    this.applyLights(a, pa, b, pb, t);
  }

  /** Snap to the target look at once (a jump, a new journey). */
  snap(): void {
    this.fresh = true;
  }

  private v(k: EmotionNumber): number {
    return this.state[slot(k)]!;
  }

  private color(k: EmotionColor, out: THREE.Color): THREE.Color {
    const i = slot(k);
    return out.setRGB(this.state[i]!, this.state[i + 1]!, this.state[i + 2]!);
  }

  /** Write the look (at strength `w` from the old look) to the toon uniforms, the environment and the grade. */
  private apply(w: number): void {
    const n = this.neutral;
    const mixN = (k: EmotionNumber): number => lerp(n[slot(k)]!, this.v(k), w);
    const mixC = (k: EmotionColor, out: THREE.Color): THREE.Color => {
      const i = slot(k);
      return out.setRGB(lerp(n[i]!, this.state[i]!, w), lerp(n[i + 1]!, this.state[i + 1]!, w), lerp(n[i + 2]!, this.state[i + 2]!, w));
    };
    // Main light and fill of the scene's own surfaces (the real lights stay as authored). A light's colour is only its
    // hue (its brightness is its strength): taken at the luminance of white.
    normalized(mixC('keyColor', ART.uEmoKey.value)).multiplyScalar(mixN('keyIntensity'));
    normalized(mixC('ambientColor', ART.uEmoAmbient.value)).multiplyScalar(mixN('ambient'));
    ART.uEmoAmbientFloor.value = mixN('ambientFloor');
    ART.uEmoContact.value = mixN('contact');
    // The toon bands: the era's own light at w = 0.
    if (w > 0.001) {
      const depth = this.v('shadowDepth');
      const levels = ART.uToonLevels.value;
      levels.set(lerp(levels.x, 1 - 0.88 * depth, w), lerp(levels.y, 1 - 0.374 * depth, w), lerp(levels.z, 1, w));
      const soft = this.v('shadowEdge');
      const crisp = clamp((soft - 0.04) / 0.2, 0, 1);
      const edges = ART.uToonEdges.value;
      edges.set(lerp(edges.x, lerp(0.45, 0.36, crisp), w), lerp(edges.y, lerp(0.63, 0.7, crisp), w), lerp(edges.z, soft, w));
      ART.uToonShadowTint.value.lerp(this.color('shadowTint', _c), w);
      ART.uToonRim.value = lerp(ART.uToonRim.value, this.v('rim'), w);
      ART.uLampColor.value.lerp(this.color('lampColor', _c), w);
    }
    // The air of the scene's surfaces (the fog the data figures see stays as authored) and the sky.
    mixC('fogColor', ART.uEmoFogColor.value);
    ART.uEmoFogAmount.value = mixN('fogAmount');
    ART.uEmoFogScale.value = mixN('fogScale');
    const sky = this.host.env.emotion;
    this.color('skyColor', sky.sky);
    sky.skyAmount = this.v('skyAmount') * w;
    sky.sunWeight = this.state[slot('sunW')]! * w;
    sky.sunElevation = this.v('sunElevation');
    sky.sunAzimuth = this.v('sunAzimuth');
    // The grade of the picture (left out where text or data is drawn) and the outline.
    const g = this.grade;
    g.on = w;
    g.exposure = mixN('exposure');
    g.contrast = mixN('contrast');
    g.saturation = mixN('saturation');
    g.temperature = mixN('temperature');
    g.tint = mixN('tint');
    // (the frame the grade works on holds display values: its colours are taken as written, like the filter's own)
    this.color('shadowColor', g.shadowColor).convertLinearToSRGB();
    g.shadowAmount = mixN('shadowAmount');
    this.color('highlightColor', g.highlightColor).convertLinearToSRGB();
    g.highlightAmount = mixN('highlightAmount');
    this.color('accent', g.accent).convertLinearToSRGB();
    g.accentAmount = mixN('accentAmount');
    g.vignette = mixN('vignette');
    g.outline = this.stored.noOutline ? 0 : mixN('outline') * this.outlineQuality;
    this.color('outlineColor', g.outlineColor).convertLinearToSRGB();
    g.artPreview = Boolean(this.stored.artPreview);
  }

  /** The local warmth of the leading chapter (only one at a time: the nearer chapter's). */
  private applyBubble(a: SceneConfig | null, pa: number, b: SceneConfig | null, pb: number, t: number): void {
    const pick = t < 0.5 ? a : b;
    const p = t < 0.5 ? pa : pb;
    const presence = t < 0.5 ? 1 - t : t;
    const bub = pick ? this.data.chapters[pick.id]?.bubble : undefined;
    const u = ART.uEmoBubble.value;
    if (!pick || !bub || this.weight <= 0.001) {
      u.w = 0;
      return;
    }
    const k = smoothstep(bub.from, bub.to, p);
    const r = lerp(bub.radius[0] ?? 0, bub.radius[1] ?? 20, k) * smoothstep(0.5, 1, presence) * this.weight;
    const node = this.host.nodes().find((nd) => nd.id === pick.id);
    if (!node || r <= 0.01) {
      u.w = 0;
      return;
    }
    const [s = 0, x = 0, h = 0] = bub.at;
    this.host.localToWorld(node.start + s, x, h, _w);
    u.set(_w.x, _w.y, _w.z, r);
    ART.uEmoBubbleSoft.value = Math.max(0.5, bub.soft ?? 5);
    // (its own colours, at the strength of the chapter's light: a warm memory inside a cold street)
    normalized(ART.uEmoBubbleKey.value.set(bub.key ?? '#ffffff')).multiplyScalar(this.v('keyIntensity'));
    normalized(ART.uEmoBubbleAmbient.value.set(bub.ambient ?? '#ffffff')).multiplyScalar(this.v('ambient'));
    ART.uEmoBubbleSat.value = bub.saturation ?? 1;
  }

  /** The mood's own lamps around the player (they light the toon surfaces like street lamps, see ArtShaders). */
  private applyLights(a: SceneConfig | null, pa: number, b: SceneConfig | null, pb: number, t: number): void {
    if (this.weight <= 0.001) return;
    // (inside a chapter both sides are the same chapter: its lamps once, at full weight)
    const sides = a === b ? ([[a, pa, 1]] as const) : ([[a, pa, 1 - t], [b, pb, t]] as const);
    for (const [cfg, p, wgt] of sides) {
      if (!cfg || wgt <= 0.01) continue;
      const lights = this.data.chapters[cfg.id]?.lights;
      if (!lights || lights.at.length === 0) continue;
      const on = smoothstep(lights.from, lights.to, p) * wgt * this.weight;
      if (on <= 0.001) continue;
      const node = this.host.nodes().find((nd) => nd.id === cfg.id);
      if (!node) continue;
      const spin = lights.follow ? node.rigSpin(lights.follow) : null;
      const beat = spin !== null ? spin / (Math.PI * 2) : this.time * (lights.rate ?? 0.8);
      const n = lights.at.length;
      const strength = lights.strength ?? 1;
      lights.at.forEach((pt, i) => {
        let k = 1;
        switch (lights.pattern) {
          case 'pulse': k = 0.55 + 0.45 * Math.sin(beat * Math.PI * 2); break;
          case 'chase': {
            // One lamp after another down the hall; the chase sharpens as the memory deepens (at first all glow dimly).
            const ph = ((beat - i / n) % 1 + 1) % 1;
            const pulse = Math.exp(-Math.pow(Math.min(ph, 1 - ph) * 5.5, 2));
            k = lerp(0.5, 0.25 + 0.75 * pulse, smoothstep(0, 1, on));
            break;
          }
          case 'flicker': k = 0.7 + 0.3 * Math.sin(this.time * (7 + i * 1.7) + i * 2.1) * Math.sin(this.time * (2.3 + i * 0.9)); break;
          default: break;
        }
        const [s = 0, x = 0, h = 4] = pt;
        this.host.localToWorld(node.start + s, x, h, _w);
        queueLamp(_w, clamp(on * k * strength, 0, 1), true);
      });
    }
  }
}
