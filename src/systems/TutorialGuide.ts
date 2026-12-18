import * as THREE from 'three';

/** The lessons of the opening, in the order they come: look about, take the paper, draw the photograph, walk. */
export type LessonId = 'look' | 'click' | 'drag' | 'walk';

const LESSONS: readonly LessonId[] = ['look', 'click', 'drag', 'walk'];
/** Lessons this device has seen completed on any journey (they come back later, and only when needed). */
const LEARNED_KEY = 'life-planet.tutorial.v1';
/** Seconds a lesson learned on an earlier journey waits before its tip shows (a player who knows simply does it). */
const KNOWN_WAIT = 4;
/** Seconds between checks whether something stands between the eye and the floating word's thing. */
const OCCLUSION_EVERY = 0.2;

export interface LessonOffer {
  /** Its tip may show now. */
  show: boolean;
  /** The player has done what it teaches: it is over for this journey. */
  done: boolean;
  /** Once shown it stays until done (shown when the player first aims at the thing, kept while they work it). */
  latch?: boolean;
}

export interface FloatOptions {
  /** Hidden beyond this distance from the eye (metres). */
  maxDistance?: number;
  /** What can stand in the way (searched for hits between the eye and the thing). */
  occluders?: THREE.Object3D[] | null;
  /** Objects that never count as in the way (the thing itself, its pick volumes). */
  ignore?: (object: THREE.Object3D) => boolean;
}

export interface GuideTag {
  text: string;
  x: number;
  y: number;
}

const _p = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _cam = new THREE.Vector3();
const _ray = new THREE.Raycaster();

function shown(o: THREE.Object3D): boolean {
  for (let n: THREE.Object3D | null = o; n; n = n.parent) if (!n.visible) return false;
  return true;
}

/**
 * The one guide of the opening: at most one tip at the foot of the screen, teaching the mouse and the keys as each
 * comes up, and at most one short word floating over the thing that can be taken, following it on screen (gone when it
 * is far, behind something or off screen). A lesson is offered while it applies and marked done once the player has
 * done what it teaches; done lessons never come back in this journey (they are saved with it). On a later journey the
 * lessons this device has already learned wait a few seconds before their tips show, so a player who knows is not
 * told, and one who hesitates still is.
 */
export class TutorialGuide {
  /** The tip to show now (null: none). */
  tip: string | null = null;
  /** The floating word and where it stands on screen now (null: none). */
  tag: GuideTag | null = null;
  private readonly done = new Set<LessonId>();
  private readonly learned = new Set<LessonId>();
  private readonly waiting = new Map<LessonId, number>();
  private readonly latched = new Set<LessonId>();
  private offers: Array<{ id: LessonId; text: string }> = [];
  private want: { text: string; world: THREE.Vector3; camera: THREE.Camera; opts: FloatOptions } | null = null;
  private occlusion = { key: '', t: 0, blocked: false };

  constructor() {
    try {
      const raw = window.localStorage.getItem(LEARNED_KEY);
      const list = raw ? (JSON.parse(raw) as unknown) : [];
      if (Array.isArray(list)) for (const id of list) if (LESSONS.includes(id as LessonId)) this.learned.add(id as LessonId);
    } catch {
      /* storage unavailable */
    }
  }

  /** Lessons done in this journey (saved with it). */
  get completed(): LessonId[] {
    return LESSONS.filter((id) => this.done.has(id));
  }

  isDone(id: LessonId): boolean {
    return this.done.has(id);
  }

  /** A saved journey continues: its lessons are as they were (a save from before the lessons is past all of them). */
  restore(list: readonly string[] | undefined): void {
    this.reset();
    for (const id of list ?? LESSONS) if (LESSONS.includes(id as LessonId)) this.done.add(id as LessonId);
  }

  /** A new journey: every lesson again (those learned before wait a little, see KNOWN_WAIT). */
  reset(): void {
    this.done.clear();
    this.waiting.clear();
    this.latched.clear();
    this.tip = null;
    this.tag = null;
  }

  /** Start of a frame: the game then offers the lessons and the floating word that apply now, and calls `end`. */
  begin(): void {
    this.offers = [];
    this.want = null;
  }

  /** A lesson that applies now. Offered first, shown first: one tip at a time. */
  offer(id: LessonId, text: string, o: LessonOffer): void {
    if (this.done.has(id)) return;
    if (o.done) {
      this.complete(id);
      return;
    }
    if (o.show && o.latch) this.latched.add(id);
    if (!o.show && !this.latched.has(id)) {
      this.waiting.delete(id);
      return;
    }
    this.offers.push({ id, text });
  }

  /** The player has done what the lesson teaches. */
  complete(id: LessonId): void {
    this.done.add(id);
    this.waiting.delete(id);
    this.latched.delete(id);
    if (this.learned.has(id)) return;
    this.learned.add(id);
    try {
      window.localStorage.setItem(LEARNED_KEY, JSON.stringify([...this.learned]));
    } catch {
      /* storage unavailable */
    }
  }

  /** The word over a thing that can be taken (world point, seen by `camera`); the first asked for in a frame shows. */
  float(text: string, world: THREE.Vector3, camera: THREE.Camera, opts: FloatOptions = {}): void {
    if (this.want) return;
    this.want = { text, world: world.clone(), camera, opts };
  }

  /** End of the frame: the tip and the floating word to show (`rect`: the canvas on the page; `on`: hints enabled). */
  end(dt: number, rect: { left: number; top: number; width: number; height: number }, on = true): void {
    let tip: string | null = null;
    const offered = new Set<LessonId>();
    for (const offer of this.offers) {
      offered.add(offer.id);
      const t = (this.waiting.get(offer.id) ?? 0) + dt;
      this.waiting.set(offer.id, t);
      if (!tip && t >= (this.learned.has(offer.id) ? KNOWN_WAIT : 0)) tip = offer.text;
    }
    for (const id of [...this.waiting.keys()]) if (!offered.has(id)) this.waiting.delete(id);
    this.tip = on ? tip : null;
    this.tag = on && this.want ? this.place(this.want, dt, rect) : null;
    if (!this.tag) this.occlusion.key = '';
  }

  private place(want: NonNullable<TutorialGuide['want']>, dt: number, rect: { left: number; top: number; width: number; height: number }): GuideTag | null {
    const { world, camera, opts } = want;
    camera.getWorldPosition(_cam);
    const dist = _cam.distanceTo(world);
    if (dist > (opts.maxDistance ?? Infinity)) return null;
    _p.copy(world).project(camera);
    if (_p.z > 1 || Math.abs(_p.x) > 0.95 || Math.abs(_p.y) > 0.95) return null;
    // (a wall or a post between the eye and the thing hides its word: checked a few times a second)
    if (opts.occluders) {
      const key = want.text;
      this.occlusion.t -= dt;
      if (this.occlusion.key !== key || this.occlusion.t <= 0) {
        this.occlusion.key = key;
        this.occlusion.t = OCCLUSION_EVERY;
        _ray.set(_cam, _dir.copy(world).sub(_cam).normalize());
        _ray.far = Math.max(0, dist - 0.25);
        this.occlusion.blocked = _ray.intersectObjects(opts.occluders, true).some((hit) => {
          const mesh = hit.object as THREE.Mesh;
          if (!mesh.isMesh || !shown(mesh) || opts.ignore?.(mesh)) return false;
          const m = mesh.material as THREE.Material | THREE.Material[];
          return !(Array.isArray(m) ? m.every((x) => x.transparent && x.opacity < 0.5) : m.transparent && m.opacity < 0.5);
        });
      }
      if (this.occlusion.blocked) return null;
    }
    return { text: want.text, x: rect.left + ((_p.x + 1) / 2) * rect.width, y: rect.top + ((1 - _p.y) / 2) * rect.height };
  }
}
