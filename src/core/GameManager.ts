import * as THREE from 'three';
import type { CombosGameplayTestApi } from '../../template-contracts';
import type { SurfaceMetrics, SurfaceTemplateApi } from '../../surface-template';
import { AmbientSystem } from '../art/Ambient';
import { ArtDirector } from '../art/ArtDirector';
import { GateBarrier, raiseDust } from '../art/GateBarrier';
import { ART, keepEraLight, WIND } from '../art/ArtShaders';
import { AssetRegistry, relabelObject } from '../assets/AssetRegistry';
import { clearAssetHeightCache } from '../effects/InfiniteRepeat';
import { FX } from '../effects/fxTuning';
import { currentLanguage, detectLanguage, formatList, formatQuantity, languageSource, matchLanguage, onLanguageChange, setLanguage, t, tr, type Lang } from '../i18n';
import { ParticleSystem } from '../effects/Particles';
import type { AnchorPose } from '../interactions/RepeatInteraction';
import { InputManager, type PointerInfo } from '../player/InputManager';
import type { GyroStatus, GyroTuning } from '../input/GyroscopeInput';
import { GyroscopeInput } from '../input/GyroscopeInput';
import { TouchInteractionAdapter, touchHint, type TouchHost } from '../input/TouchInteractionAdapter';
import { UnifiedInputController, touchPrimary, type InputMethod } from '../input/UnifiedInputController';
import { ScreenFilter, sceneLook } from '../post/ScreenFilter';
import { inkLook } from '../post/InkPass';
import { createFrame, PlanetPath, type DetourRange, type PathFrame } from '../player/PlanetPath';
import { PlayerController } from '../player/PlayerController';
import { AudioManager } from '../systems/AudioManager';
import type { StepSurface } from '../systems/AudioSystem';
import { MusicSystem } from '../systems/MusicSystem';
import creditsJson from '../data/credits.json';
import developmentJson from '../data/development.json';
import miniatureJson from '../data/miniature.json';
import { DataVisualizationSystem } from '../systems/DataVisualizationSystem';
import { EmotionalVisualSystem } from '../systems/EmotionalVisualSystem';
import { FigureMotion } from '../systems/FigureMotion';
import { InteractionSystem } from '../systems/InteractionSystem';
import { SceneStreamingSystem } from '../systems/SceneStreamingSystem';
import { SpatialTextSystem, type TextHandle } from '../systems/SpatialTextSystem';
import type { NodeServices, StoryNodeRuntime } from '../systems/StoryNode';
import { setTextAnisotropy } from '../systems/TextRenderer';
import { TransitionSystem } from '../systems/TransitionSystem';
import { TriggerSystem } from '../systems/TriggerSystem';
import { TutorialGuide } from '../systems/TutorialGuide';
import { FilterEditor } from '../ui/FilterEditor';
import { Hud, type GesturePrompt } from '../ui/Hud';
import { EndingSequence } from '../ui/Ending';
import { EndingFinale } from '../ui/EndingCredits';
import { MenuView } from '../ui/MenuView';
import { OpeningTitleSequence } from '../ui/OpeningTitle';
import { PreludeSequence, type PreludeLanding, type PreludeView } from '../prelude/PreludeSequence';
import { Screens, gyroStatusText, type CreditEntry, type TouchSettings } from '../ui/Screens';
import { TouchHud } from '../ui/TouchHud';
import { applyUiLook, uiTheme } from '../ui/UiTheme';
import { loadHandFont } from '../ui/fonts';
import { ROAD_STYLES } from '../transitions/ContinuousPathTransition';
import { Environment } from '../world/Environment';
import { Horizon } from '../world/Horizon';
import { KeepOut } from '../world/KeepOut';
import { Planet } from '../world/Planet';
import { Road, type RoadSample, type RoadSpur } from '../world/Road';
import { RoadDeck } from '../world/RoadDeck';
import { loadConfig, type AnchorKind, type GameConfig, type PreludeConfig, type SceneConfig } from './Config';
import { EventBus, type GameEvents } from './EventBus';
import { clamp, damp, DEG, lerp, portraitFov, smoothstep } from './math';
import { DisplayChoices } from './DisplayChoices';
import { bindHints, hint as sharedHint } from './Hints';
import { SaveManager, type SaveReason } from './SaveManager';
import { foldLook, installWorldFold, setWorldFold, suspendWorldFold } from '../world/WorldFold';
import { Development, type DevelopmentData } from '../world/Development';
import { Miniature, type MiniatureData } from '../world/Miniature';
import { loadSettings, sanitizeSettings, saveSettings, type GameSettings, type LookMode } from './Settings';
import { VRManager } from '../vr/VRManager';

/**
 * `prologue`: the title card of a new journey (black, one line), before the player takes control. `prelude`: after
 * it, the train, the photograph and the view backing down the road to where the journey begins (src/prelude).
 */
export type GamePhase = 'loading' | 'opening' | 'ready' | 'prologue' | 'prelude' | 'playing' | 'paused' | 'ending' | 'ended';

/** Dev switch (editor, localStorage): new journeys go straight from the title card to the start of the road. */
const SKIP_PRELUDE_KEY = 'life-planet.dev.skip-prelude';
/**
 * The main menu's flights (seconds): away from the planet until it is a point in the dark (开始 / 继续旅程: the black
 * comes down over its last part, from `MENU_BLACK_FROM` of the way), and back up into space (返回主菜单). The menu's
 * words fade out in `MENU_WORDS_OUT` ms as the planet begins to draw away.
 */
const MENU_LEAVE = 3.2;
/** Metres of road shown ahead of the furthest point reached (see Road.setAheadS). */
const ROAD_AHEAD = 66;
const MENU_BLACK_FROM = 0.4;
const MENU_WORDS_OUT = 600;
const MENU_RISE = 3.2;
/** Bed of the wind of the countryside the photograph's yard brings with it (the prelude), and of the train. */
const PRELUDE_WIND = 'amb-country-wind';
const PRELUDE_TRAIN = 'amb-train';

export interface GameManagerOptions {
  root: HTMLElement;
  surface: Readonly<SurfaceTemplateApi>;
  gameplay: Readonly<CombosGameplayTestApi>;
}

/** Editor hooks implemented by the lazily loaded scene editor. */
export interface EditorModule {
  readonly active: boolean;
  readonly ownsCamera: boolean;
  toggle(): void;
  showFilterTab(): void;
  update(dt: number): void;
  handlePointerDown(info: PointerInfo): boolean;
  handlePointerMove(info: PointerInfo): boolean;
  handlePointerUp(info: PointerInfo): boolean;
  capturesKey(code: string): boolean;
}

export type ConfigScope = 'world' | 'node' | 'scenes' | 'statistics' | 'assets' | 'audio' | 'all';

const _vel = new THREE.Vector3();
const _jit = new THREE.Vector3();
const _off = new THREE.Vector3();
const _gp = new THREE.Vector3();
const _gq = new THREE.Vector3();
const _gesture = { world: new THREE.Vector3(), axis: new THREE.Vector3(), type: '', hasAxis: false, grabbing: false };
const _eye = new THREE.Vector3();
/** V32: how long a press that fell short leaves the word to come closer in the hint line (seconds of the game's clock). */
const CLOSER_S = 2.4;
const SPARK = new THREE.Color('#ffd89a');
/** The picture inside a memory: slightly warmer and brighter than the present. */
const MEMORY_LOOK = { exposure: 0.05, temperature: 0.06, glow: 0.05 };
const STEAM = new THREE.Color('#fff8ef');

/**
 * GameManager: owns the renderer and every system, runs the frame loop and
 * the journey phases (opening, main menu, playing, pause, ending), routes
 * input, and writes autosave checkpoints. Content comes exclusively from the
 * unified JSON configuration; story nodes never get their own managers.
 */
const _landDir = new THREE.Vector3();
const _faceAt = new THREE.Vector3();
const _faceDir = new THREE.Vector3();
const _hazeColor = new THREE.Color();
const _foldUp = new THREE.Vector3();
const _box = new THREE.Box3();
const _corner = new THREE.Vector3();
const _lookDir = new THREE.Vector3();
const _lookFwd = new THREE.Vector3();
const _camWorld = new THREE.Vector3();
const _camQuat = new THREE.Quaternion();
const _sunT = new THREE.Vector3();
const _sunR = new THREE.Vector3();
/** A chart within about 32° of the view's centre is being looked at (read). */
const LOOK_COS = Math.cos(32 * DEG);
/** On a phone or a tablet the frame is drawn at no more than this many pixels per CSS pixel (then lower if slow). */
const TOUCH_MAX_RATIO = 1.5;
/** Steps of the touch device's resolution when frames stay slow with the shadows already off. */
const TOUCH_RATIO_STEPS = [1, 0.85, 0.72];
const DESKTOP_AUTO_PIXELS = 1920 * 1080;
const DESKTOP_RATIO_STEPS = [1, 0.86, 0.74];
/** The eyes' near plane, and where it moves while the world is turned inside out (see updateFold). */
const CAMERA_NEAR = 0.05;
const FOLD_NEAR = 0.6;

export class GameManager {
  phase: GamePhase = 'loading';
  config: GameConfig;
  configOverridden: boolean;
  staleOverride: boolean;
  readonly bus = new EventBus<GameEvents>();
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  /** Hand-held props are drawn in a second pass over the world (never clipped by walls). */
  readonly handScene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly input: InputManager;
  /** Every input comes together here: keys and mouse, the touch stick, swipes, the phone's motion. */
  readonly controls: UnifiedInputController;
  /** The pause button, the stick and the rest of the touch screen's layer. */
  readonly touchHud: TouchHud;
  readonly hud: Hud;
  readonly screens: Screens;
  /** The black title card a new journey opens with (world.json `prologue`). */
  readonly prologue: OpeningTitleSequence;
  /** The white, the credits and the title after the last train (world.json `end.finale`). */
  readonly finale: EndingFinale;
  readonly audio: AudioManager;
  music!: MusicSystem;
  readonly saves = new SaveManager();
  /** What the creator switched on and off and rewrote in the console (文本 / 数据展示), kept in this browser. */
  readonly display = new DisplayChoices();
  /** The opening's one guide: its tips and its floating word (the lessons of a journey are saved with it). */
  readonly guide = new TutorialGuide();
  readonly registry: AssetRegistry;
  readonly triggers = new TriggerSystem();
  /** The bodies of the people in the scenes (walking on their own legs, breathing, looking around). */
  readonly figures = new FigureMotion();
  /** Post-processing screen filter (pixels, grain, grading…) and its editor panel (F4). */
  readonly filter = new ScreenFilter();
  /** Toon light as authored in ArtShaders; an era's look bends it while the player is there. */
  private readonly toonBase = {
    shadowTint: ART.uToonShadowTint.value.clone(),
    levels: ART.uToonLevels.value.clone(),
    brush: ART.uToonBrush.value,
    rim: ART.uToonRim.value,
    roadEdge: ART.uArtRoadEdge.value.clone(),
    mapBias: ART.uToonMapBias.value,
    edges: ART.uToonEdges.value.clone(),
  };
  private readonly toonColor = new THREE.Color();
  private readonly toonLevels = new THREE.Vector3();
  readonly filterEditor: FilterEditor;
  readonly steam = new ParticleSystem(700, false);
  readonly sparks = new ParticleSystem(1400, true);
  /** The air of each memory: motes, leaves, snow, fireflies… around the player (see art/Ambient). */
  readonly ambient = new AmbientSystem();
  settings: GameSettings = loadSettings();
  path!: PlanetPath;
  env!: Environment;
  art!: ArtDirector;
  /** The chapters' emotional light, shadow and colour (V10). */
  emotion!: EmotionalVisualSystem;
  /** The shared uniforms of the stylized surfaces (for playtests and the editor). */
  readonly artUniforms = ART;
  planet!: Planet;
  /** The painted skylines on the horizon of every memory. */
  horizon!: Horizon;
  /** The planet's own growth over the years (world/Development). */
  development!: Development;
  /** The memories in miniature, seen from space (V19, world/Miniature). */
  miniature!: Miniature;
  /** The year the menu's planet shows (as far as the saved journey has come). */
  private menuYear = 1986;
  private devYearLast = -1;
  road!: Road;
  /** The structure under the branch roads lifted off the ground. */
  deck!: RoadDeck;
  /** V18: across the main road at each fork, a barrier (the way on is the branch first; it opens as the branch comes back). */
  private junctionBarriers: Array<{ d: DetourRange; barrier: GateBarrier }> = [];
  /** The spiral as it runs without its branch roads (the planet's growth, the main road drawn on past a fork). */
  spiral!: PlanetPath;
  texts!: SpatialTextSystem;
  interaction!: InteractionSystem;
  data!: DataVisualizationSystem;
  streaming!: SceneStreamingSystem;
  transitions!: TransitionSystem;
  player!: PlayerController;
  /** The main menu's view of the planet in space, and the flights between it and the road. */
  menuView!: MenuView;
  ending!: EndingSequence;
  /** The train, the photograph and the view backing down the road into the player's eyes (a new journey). */
  prelude!: PreludeSequence;
  /** WebXR & PICO 4 Ultra Enterprise VR subsystem (stereo rendering, 6DoF controllers, comfort, diagnostics). */
  vr!: VRManager;
  editor: EditorModule | null = null;
  readonly completed = new Set<string>();
  fps = 60;
  frameMs = 16;
  /** Dev time scale (editor): 0 freezes the world, >1 fast-forwards sequences. */
  timeScale = 1;
  /** Last safe resume position written to the save. */
  resumeS = 0;
  perfVisible = false;

  private readonly root: HTMLElement;
  private readonly surface: Readonly<SurfaceTemplateApi>;
  readonly gameplay: Readonly<CombosGameplayTestApi>;
  private readonly disposers: Array<() => void> = [];
  private readonly handHemi = new THREE.HemisphereLight('#ffffff', '#888888', 1);
  private readonly handSun = new THREE.DirectionalLight('#ffffff', 1);
  private raf = 0;
  private lastTime = 0;
  private dragLook = false;
  private releasingLock = false;
  /** Seconds left of the planet coming out of the dark before the menu's words appear (the game's opening). */
  private introLeft = 0;
  /** The menu's view lights the planet from space (its sun is given back once it lets the camera go). */
  private menuLit = false;
  private saveTimer = 0;
  private movedSinceStart = 0;
  private walkedStartS = 0;
  private fovCurrent = 68;
  /** 0..1 how much the view narrows toward the object being worked. */
  private focusCurrent = 0;
  /** Metres the view is lifted during the pause after a memory (eased, lowered under roofs). */
  private liftCurrent = 0;
  /** The world's bend (a memory's fold) as it eases, and whether culling by the view is off for it. */
  private foldCurrent = 0;
  /** A bend held from the console (0..1; null: the memories' own), to look at the world turned inside out. */
  foldPreview: number | null = null;
  /** The road lit along its whole length by the bend (given back when it lets go). */
  private roadLit = false;
  private foldCull = false;
  private foldCullTimer = 0;
  /** The near plane is out (and the road drawn in front of the land) for the bend. */
  private foldNear = false;
  private lastVisualReport = 0;
  private lastAudioReport = 0;
  /** The memory whose sound the player hears (in it, or just out of it), its quiet after the work and the music's. */
  private paceNode: StoryNodeRuntime | null = null;
  private paceSound = 1;
  private paceMusic = 1;
  /** Seconds of play in the game's own time (paused: not counted), for the pace record. */
  private gameTime = 0;
  private dataWasPlaying = false;
  private dataNode = '';
  /**
   * When each memory changed state and its data show went from stage to stage, in game time: the console's 节奏 tab
   * shows it, the playtests time whole journeys with it.
   */
  readonly paceLog: Array<{ t: number; node: string; what: string }> = [];
  private perfAcc = 0;
  private perfFrames = 0;
  private perfText = 0;
  private slowSeconds = 0;
  private shadowLevel = 2;
  private editorLoading = false;
  private sessionActive = false;
  /** The language machinery, for playtests and the editor (window.__lifePlanet.i18n). */
  readonly i18n = { currentLanguage, detectLanguage, languageSource, matchLanguage, setLanguage, formatQuantity, t, tr };
  private settingsReturn: 'start' | 'pause' | null = null;
  /** Where the language picker goes back to (the main menu, the settings). */
  private languageReturn: (() => void) | null = null;
  private metrics: SurfaceMetrics | null = null;
  private readonly audioPrefetched = new Set<string>();
  /** The prelude waits for its carriage to load (the title card's black stays down meanwhile). */
  private preludePending: PreludeConfig | null = null;
  private preludeWait = 0;
  /** What a pause interrupted (the prelude pauses like the road). */
  private pausedFrom: 'playing' | 'prelude' = 'playing';
  /** The countryside's wind, still blowing as the player takes over, fades over these seconds. */
  private windTail = 0;
  /** Seconds of the game's own clock (real time), and when the player last took over where the journey begins. */
  private clock = 0;
  private landedAt = -Infinity;
  /** The line written as the journey begins (world.json texts, trigger `arrive`) and where on the road it stands: it is
   * written once the opening's view has backed past it, and fades once the player sets off. */
  private arrivalLine: TextHandle | null = null;
  private arrivalS = -Infinity;
  private readonly landCam = new THREE.PerspectiveCamera();
  /** Stand-in camera used by EndingSequence in VR so HMD head tracking on `this.camera` is never overwritten. */
  private readonly vrEndingCam = new THREE.PerspectiveCamera();
  private readonly vrPreludeCam = new THREE.PerspectiveCamera();
  /** The road's frame where the branch the player is on left it (see sunFrame). */
  private readonly sunBase = createFrame();
  /** A stand-in for the player where the prelude hands over (its camera pose is worked out on it). */
  private landProbe: PlayerController | null = null;
  /** What the fingers do (TouchHandler of the controls). */
  private readonly touch: TouchInteractionAdapter;
  /** The look mode asked for in the settings while the gyroscope's answer is awaited. */
  private gyroWanted: Exclude<LookMode, 'touch'> | null = null;
  /** When the stick last said the road only goes on (clock seconds). */
  private pullBackTold = -10;
  /** The touch device's resolution step (TOUCH_RATIO_STEPS) after slow frames. */
  private touchRatioStep = 0;
  private desktopRatioStep = 0;
  /** The memories the hourglass has turned over for (each once: when it was done, or left behind). */
  private readonly hourglassTurned = new Set<string>();
  /** Real seconds of this frame (the HUD's hourglass runs on it). */
  private frameDt = 0;
  /** The size the still world was last drawn at under the open journal ('' while the world moves). */
  private stillDrawn = '';

  constructor(opts: GameManagerOptions) {
    // (before any material compiles: every built-in shader learns to bend the world inside out)
    installWorldFold();
    this.root = opts.root;
    this.surface = opts.surface;
    this.gameplay = opts.gameplay;
    const loaded = loadConfig();
    this.config = loaded.config;
    this.configOverridden = loaded.overridden;
    this.staleOverride = loaded.staleOverride;
    this.display.applyAll(this.config);
    // (the shared prompts are read from the configuration as it is now: the editor may replace it, the console rewrites them)
    bindHints(() => this.config.world.hints);
    this.registry = new AssetRegistry(this.config.assets);
    AssetRegistry.onFigure = (object, id) => this.figures.add(object, id);
    this.audio = new AudioManager(this.config.audio);

    // (a phone draws the frame through the screen filter most of the time, where multisampling does not reach: it is spared)
    this.renderer = new THREE.WebGLRenderer({ antialias: !this.touchDevice, powerPreference: 'high-performance', alpha: false });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.info.autoReset = false;
    this.renderer.domElement.setAttribute('data-combos-ui-region', 'gameplay');
    this.renderer.domElement.setAttribute('data-combos-ui-id', 'world-canvas');
    this.renderer.domElement.tabIndex = 0;
    this.root.appendChild(this.renderer.domElement);
    setTextAnisotropy(this.renderer.capabilities.getMaxAnisotropy());

    this.camera = new THREE.PerspectiveCamera(this.config.world.player.fov, 1, CAMERA_NEAR, 3000);
    this.fovCurrent = this.config.world.player.fov;
    this.input = new InputManager(this.renderer.domElement);
    this.hud = new Hud(this.root);
    this.touchHud = new TouchHud(this.hud.root);
    this.controls = new UnifiedInputController(this.input, this.touchHud.root);
    this.touch = new TouchInteractionAdapter(this.touchHost());
    this.controls.attachTouch(this.touch);
    this.screens = new Screens(this.root);
    this.screens.setTitle(this.config.world.opening.title);
    // The journal's paper: the cover, its pages, the pencil's ticks (the console can silence them).
    this.screens.onSound = (name) => {
      if (uiTheme.look.journal.sounds) this.audio.play(name);
    };
    // The look of the journal, the hourglass and the chapter card (the console's 界面 tab), kept up to date.
    applyUiLook(this.root, uiTheme.look);
    this.disposers.push(uiTheme.onChange((look) => applyUiLook(this.root, look)));
    // The film layers above everything: the black title card of a new journey, the white and the credits at its end.
    this.finale = new EndingFinale(this.root);
    this.finale.data.onSound = (name, gain) => this.audio.play(name, { gain });
    this.prologue = new OpeningTitleSequence(this.root);
    this.filterEditor = new FilterEditor(this.filter);
    this.handScene.add(this.handHemi, this.handSun, this.handSun.target);
  }

  // ---- startup -------------------------------------------------------------

  /**
   * How far a node's scene reaches to either side of the road: its props with their footprints, the areas its
   * memory copies fill and how far its memory moves things sideways. The planet's land stays flat that far.
   */
  private nodeReach(node: SceneConfig): number {
    let reach = 0;
    for (const o of node.environment.objects) {
      if (o.ground === 'land') continue;
      const def = this.registry.def(o.asset);
      const c = def?.collider;
      const fp = def?.footprint
        ?? (c?.type === 'box' && c.size ? [c.size[0] ?? 2, c.size[2] ?? 2] : c?.type === 'sphere' ? [2 * (c.radius ?? 1), 2 * (c.radius ?? 1)] : [3, 3]);
      const sc = typeof o.scale === 'number' ? o.scale : Array.isArray(o.scale) ? Math.max(...o.scale) : 1;
      reach = Math.max(reach, Math.abs(o.x) + 0.5 * Math.hypot(fp[0] ?? 3, fp[1] ?? 3) * sc);
    }
    let shift = 0;
    for (const fx of node.memoryEffects ?? []) {
      if (fx.area) reach = Math.max(reach, Math.abs(fx.area.x0), Math.abs(fx.area.x1));
      if (fx.type === 'shift' && fx.offset?.x) shift = Math.max(shift, Math.abs(fx.offset.x));
      const ax = fx.type === 'infinite' ? fx.axes?.x : undefined;
      if (ax) reach = Math.max(reach, (ax.start ?? 0) + ax.spacing * ax.count);
    }
    return reach + shift;
  }

  /** The skyline of the memory the player is in (in a gap: the memory just behind). */
  private horizonProfile(): string | null {
    const s = this.player?.s ?? 0;
    let best: SceneConfig | null = null;
    for (const n of this.config.scenes.nodes) {
      if (n.pathRange[0] - 4 <= s) best = n;
    }
    return best?.horizon ?? null;
  }

  async init(signal: AbortSignal): Promise<void> {
    this.gameplay.reportState({ phase: 'loading' });
    const world = this.config.world;
    this.path = new PlanetPath(world.planet.radius, world.path);
    this.env = new Environment(this.scene, this.renderer, world.environment);
    this.art = new ArtDirector(world.planet.radius);
    this.art.setNodes(this.config.scenes.nodes);
    this.emotion = new EmotionalVisualSystem({
      nodes: () => this.streaming?.nodes ?? [],
      blendAt: (s) => this.transitions.path.blendAt(s),
      localToWorld: (s, x, h, out) => this.path.localToWorld(s, x, h, out),
      env: this.env,
    });
    this.applyEmotionQuality();
    // (art debugging: ?look=model opens in Model Preview, ?look=final in the final look, for this visit only)
    const look = new URLSearchParams(window.location.search).get('look');
    if (look === 'model' || look === 'final') {
      this.emotion.stored.artPreview = look === 'model';
      this.emotion.touch();
    }
    const keepOut = new KeepOut(world.planet.radius, this.path, this.config.scenes.nodes, (asset) => this.registry.def(asset));
    this.planet = new Planet(world, this.path, this.config.scenes.nodes, (node) => this.nodeReach(node), keepOut);
    this.scene.add(this.planet.group);
    this.horizon = new Horizon(this.registry, world.horizon, world.planet.radius);
    this.scene.add(this.horizon.group);
    // The planet's own growth: what the years build on the land between the turns (loaded once the game is playable),
    // laid out along the spiral as it runs without its branch roads (σ: tools/map/development.ts).
    this.spiral = world.path.detours?.length ? new PlanetPath(world.planet.radius, { ...world.path, detours: [] }) : this.path;
    this.development = new Development(this.registry, this.spiral, (dir) => this.planet.terrain.heightAt(dir), developmentJson as DevelopmentData);
    this.scene.add(this.development.group);
    this.miniature = new Miniature(this.registry, this.path, (dir) => this.planet.terrain.heightAt(dir), miniatureJson as MiniatureData);
    this.scene.add(this.miniature.group);
    this.texts = new SpatialTextSystem(this.path);
    this.texts.onShown = () => {
      this.audio.play('chime');
      this.reportVisual();
    };
    this.texts.onWrite = (nodeId) => this.audio.play('write', { node: nodeId });
    this.scene.add(this.texts.group);
    this.transitions = new TransitionSystem({
      registry: this.registry,
      path: this.path,
      scene: this.scene,
      handScene: this.handScene,
      texts: this.texts,
      env: this.env,
      world: () => this.config.world,
      anchorPose: (kind, offset, out) => this.anchorPose(kind, offset, out),
      burst: (w, kind, count) => this.burst(w, kind, count),
      sound: (name) => this.audio.play(name),
      // The station falls quiet as the ending lifts the camera out of the atmosphere; on the train of the prelude the
      // carriage's own rumble plays while the yard's ambience waits in the photograph.
      setAmbience: (weights) => {
        const prelude = this.prelude?.active ? this.prelude : null;
        const k = (prelude ? prelude.worldSound : this.ending?.active ? this.ending.atmosphere : 1) * this.paceSound;
        const out = k >= 1 ? { ...weights } : Object.fromEntries(Object.entries(weights).map(([key, w]) => [key, w * k]));
        if (prelude && prelude.trainSound > 0) out.train = Math.max(out.train ?? 0, prelude.trainSound);
        this.audio.setAmbience(out);
      },
      handBusy: () => this.handBusy(),
    }, this.config.scenes.nodes);
    this.road = this.buildRoad();
    this.scene.add(this.road.mesh);
    this.deck = new RoadDeck(this.path, world.path, (s) => this.transitions.path.roadWidth(world, s));
    this.scene.add(this.deck.group);
    this.buildJunctionBarriers();
    this.scene.add(this.steam.points);
    this.scene.add(this.sparks.points);
    this.scene.add(this.ambient.group);
    // (the people's contact shadows: one instanced draw, see FigureMotion)
    this.scene.add(this.figures.shadows.mesh);
    this.interaction = new InteractionSystem(this.camera);
    this.data = new DataVisualizationSystem(this.path, this.texts, this.sparks, this.config.statistics, this.registry, {
      caption: (title, body, source) => this.hud.showCaption(title, body, source),
      hideCaption: () => this.hud.hideCaption(),
      // Data sounds come from the things the chart is made of (the node's own recordings: steamers, rails, gears).
      sound: (name) => this.audio.play(name, { node: this.data.currentNode }),
      focus: (p) => this.player.focusOn(p, 1.5),
      setSlowWalk: (k) => { this.player.speedScale = k; },
      stage: (index, type) => {
        const nodeId = this.data.currentNode ?? '';
        this.bus.emit('data:stage', { nodeId, index, type });
        this.reportVisual();
      },
      // Reading a chart: it is within ~32° of where the view points.
      looking: (p) => _lookDir.copy(p).sub(this.camera.getWorldPosition(_camWorld)).normalize().dot(this.camera.getWorldDirection(_lookFwd)) > LOOK_COS,
    });
    this.scene.add(this.data.group);

    const services: NodeServices = {
      scene: this.scene,
      path: this.path,
      spiral: this.spiral,
      registry: this.registry,
      texts: this.texts,
      triggers: this.triggers,
      interaction: this.interaction,
      data: this.data,
      env: this.env,
      particles: this.steam,
      camera: this.camera,
      bus: this.bus,
      handScene: this.handScene,
      world: () => this.config.world,
      intensity: () => this.config.world.tuning.transformIntensity,
      sound: (name, at, node) => this.audio.play(name, { at, node }),
      chapter: (node) => this.showChapter(node),
      playerS: () => this.player.s,
      anchorPose: (kind, offset, out) => this.anchorPose(kind, offset, out),
      burst: (w, kind, count) => this.burst(w, kind, count),
      ambience: (key, profile, boost) => this.audio.setBoost(key, profile, boost),
      transitions: (id) => this.transitions.forNode(id),
      roadWidth: (s) => this.transitions.path.roadWidth(this.config.world, s),
      land: (s, x) => this.planet.terrain.heightAt(this.path.localToWorld(s, x, 0, _landDir).normalize()),
    };
    this.streaming = new SceneStreamingSystem(services, this.config.scenes, (s) => this.transitions.path.roadWidth(this.config.world, s));

    this.music = new MusicSystem(world.music?.tracks ?? {});
    this.player = new PlayerController(this.path, world.player);
    this.player.getWalkHalfWidth = (s) => this.streaming.walkHalfWidth(s);
    const range: [number, number] = [0, 0];
    this.player.getWalkRange = (s) => this.streaming.walkRange(s, range);
    this.player.getObstacles = () => this.streaming.obstacles(this.player.s);
    this.player.onStep = () => this.audio.play('step', { surface: this.surfaceAt(this.player.s) });
    // The people walking about: their steps, soft, where their feet land.
    this.figures.hooks.step = (at, weight) => {
      const s = this.path.nearestS(at, this.player.s, 30);
      this.audio.play('npcStep', { at: at.clone(), gain: 0.45 * weight, surface: this.surfaceAt(s) });
    };
    // and their hands at work: the dough pressed on the board, beans dropping into the tray
    this.figures.hooks.act = (at, kind) => this.audio.play(kind === 'knead' ? 'npcKnead' : 'npcPick', { at: at.clone() });
    this.audio.prefetch(this.audio.globalSamples());
    this.ending = new EndingSequence({
      path: this.path,
      radius: world.planet.radius,
      scene: this.scene,
      registry: this.registry,
      hud: this.hud,
      env: this.env,
      road: this.road,
      nodes: this.config.scenes.nodes,
      isBuilt: (id) => this.streaming.byId(id)?.built ?? false,
      sound: (name) => this.audio.play(name),
    });
    const game = this;
    this.prelude = new PreludeSequence({
      registry: this.registry,
      path: this.path,
      get camera() { return game.vr?.isPresenting ? game.vrPreludeCam : game.camera; },
      view: () => this.landView(),
      sound: (name, gain) => this.audio.play(name, { node: 'PRELUDE', gain }),
      report: (kind) => {
        if (kind === 'input') this.gameplay.reportEvent('primary_input');
        else this.reportVisual();
      },
      motion: () => !this.vr?.isPresenting && this.settings.cameraMotion ? 1 : 0,
      immersive: () => this.vr?.isPresenting === true,
      fadeTo: (transition) => this.vr.comfort.fadeTo(transition),
      fov: () => this.config.world.player.fov + this.settings.fovOffset,
      yardReady: (id) => {
        const yard = this.streaming.byId(id);
        return !!yard?.built && yard.prepared;
      },
    });
    this.prelude.onLand = (landing) => this.onPreludeLanded(landing);
    // (landing before the view had backed past the journey's first line: it writes itself in all the same)
    this.prelude.onArrive = () => this.texts.triggerEvent('world', 'arrive');
    this.player.onBlocked = (reason) => this.onBlocked(reason);
    this.player.teleport(world.spawnS);
    this.walkedStartS = world.spawnS;
    this.resumeS = world.spawnS;
    this.applySettings();
    // A phone or a tablet starts with lighter shadows (lowered further, then the resolution, if frames are slow).
    if (this.touchDevice && this.settings.quality === 'auto') this.setShadowLevel(1);
    this.wireTouch();

    this.addWorldTexts();
    this.addEndTrigger();
    this.addSaveTriggers();
    this.wireEvents();
    this.wireInput();
    this.wireLanguage();
    this.vr = new VRManager(this, this.root);

    const metricsUnsub = this.surface.subscribe((m) => this.resize(m));
    this.disposers.push(metricsUnsub);

    this.setupOpening();
    this.streaming.update(0, this.player.s);
    this.transitions.update(this.player.s);
    if (signal.aborted) throw new DOMException('Startup cancelled', 'AbortError');

    // First interactive frame: compile shaders and draw the planet in space where the main menu shows it.
    this.menuView.update(0, this.camera);
    this.updateEnvironment(0);
    this.renderer.compile(this.scene, this.camera);
    this.renderer.render(this.scene, this.camera);
    this.phase = 'opening';
    document.getElementById('boot-loading')?.remove();
    this.registerProbes();
    this.gameplay.reportEvent('loading_complete');
    (window as unknown as { __lifePlanet?: GameManager }).__lifePlanet = this;
    if (this.staleOverride) window.setTimeout(() => this.hud.toast('本地编辑配置与当前版本不一致，已使用默认配置', 4200), 1500);
    this.lastTime = performance.now();
    // Unified animation loop: drives window RAF on Desktop and XRSession RAF in WebXR without duplicate loops (Section 03).
    this.renderer.setAnimationLoop(this.frame);
  }

  private buildRoad(): Road {
    const world = this.config.world;
    const tp = this.transitions.path;
    const a = new THREE.Color();
    const b = new THREE.Color();
    // Yards of packed earth the road runs across (art `bare` areas over the road centre), absolute s.
    const yards: Array<[number, number]> = [];
    for (const node of this.config.scenes.nodes) {
      for (const r of node.art?.bare ?? []) {
        if ((r.x0 <= 0 && r.x1 >= 0) || (r.mirror && -r.x1 <= 0 && -r.x0 >= 0)) yards.push([node.pathRange[0] + r.s0, node.pathRange[0] + r.s1]);
      }
    }
    const sample = (s: number): RoadSample => {
      const style = tp.roadStyle(world, s);
      const color = tp.roadColor(world, s);
      let bare = 0;
      for (const [s0, s1] of yards) bare = Math.max(bare, THREE.MathUtils.clamp(Math.min(s - s0, s1 - s) / 0.8 + 0.5, 0, 1));
      return { width: tp.roadWidth(world, s), color: a.set(color.a).lerp(b.set(color.b), color.t), styleA: style.a, styleB: style.b, styleMix: style.t, bare };
    };
    // At a fork the main road goes straight on, from the memory before the branch (its road, 2.5 m short of the
    // junction) to the memory after it (its road just past where the branch comes back).
    const spurs: RoadSpur[] = this.forks.map((d) => {
      const before = { ...sample(d.s0 - 2.5), color: sample(d.s0 - 2.5).color.clone() };
      const after = { ...sample(d.s1 + 2.5), color: sample(d.s1 + 2.5).color.clone() };
      const look = (r: RoadSample): number => (r.styleMix < 0.5 ? r.styleA : r.styleB);
      const out: RoadSample = { width: 0, color: new THREE.Color(), styleA: look(before), styleB: look(after), styleMix: 0, bare: 0 };
      return {
        path: this.spiral, sigma0: d.sigma0, sigma1: d.sigma1, s0: d.s0, s1: d.s1,
        sample: (t) => {
          const k = THREE.MathUtils.smoothstep(t, 0.2, 0.8);
          out.width = THREE.MathUtils.lerp(before.width, after.width, k);
          out.color.copy(before.color).lerp(after.color, k);
          out.styleMix = k;
          out.bare = THREE.MathUtils.lerp(before.bare ?? 0, after.bare ?? 0, k);
          return out;
        },
      };
    });
    return new Road(this.path, sample, world.road.edgeColor, spurs);
  }

  /** The branch roads whose junction reads as a fork (`fork` in world.json path.detours), in order along the road. */
  get forks(): DetourRange[] {
    const spec = this.config.world.path.detours ?? [];
    return this.path.detours.filter((d) => spec.find((x) => x.id === d.id)?.fork);
  }

  rebuildRoad(): void {
    this.scene.remove(this.road.mesh);
    this.road.mesh.geometry.dispose();
    this.road.mesh.material.dispose();
    this.road = this.buildRoad();
    this.scene.add(this.road.mesh);
    this.scene.remove(this.deck.group);
    this.deck.dispose();
    this.deck = new RoadDeck(this.path, this.config.world.path, (s) => this.transitions.path.roadWidth(this.config.world, s));
    this.scene.add(this.deck.group);
    this.buildJunctionBarriers();
  }

  /**
   * V18 (the user: "障碍物需要阻止玩家进入错误路线，但不能完全遮挡后续场景"): at each fork a low barrier across the main road
   * just past where the branch comes back — the memory ahead stands in view over it, an arrow points the way round.
   */
  private buildJunctionBarriers(): void {
    for (const j of this.junctionBarriers) j.barrier.dispose();
    this.junctionBarriers = [];
    const spec = this.config.world.path.detours ?? [];
    for (const d of this.forks) {
      const cfg = spec.find((x) => x.id === d.id)?.barrier;
      if (!cfg) continue;
      // (laid on the spiral, `at` metres past where the branch leaves it: the main road straight on, or past where the
      // branch comes back, the road on)
      const barrier = new GateBarrier(this.spiral, d.sigma0 + (cfg.at ?? 3), cfg, this.registry, (at, amount) => raiseDust(this.steam, at, amount * FX.particles));
      barrier.setShown(false);
      this.scene.add(barrier.group);
      this.junctionBarriers.push({ d, barrier });
    }
  }

  /** V18: a short guided look round a changed scene (reveal.tour); any look of the player's own ends it. */
  private tour: { points: THREE.Vector3[]; holds: number[]; i: number; wait: number } | null = null;
  /** V21: a memory's word to look about shown in the hint line until `until` (performance.now). */
  private cueHint: { text: string; until: number } | null = null;
  /** V32: a press fell on the step's thing from too far away: the hint line says to come closer until then (clock s). */
  private closerUntil = -Infinity;

  /** V32: a press (the mouse's, a finger's) on the step's thing from too far away to take it: say to come closer. */
  private sayCloser(): void {
    this.closerUntil = this.clock + CLOSER_S;
  }

  private startTour(start: number, stops: number[][]): void {
    this.tour = {
      points: stops.map((p) => this.path.localToWorld(start + (p[0] ?? 0), p[1] ?? 0, p[2] ?? 1.6, new THREE.Vector3())),
      holds: stops.map((p) => p[3] ?? 0.9),
      i: 0,
      wait: 0,
    };
  }

  private updateTour(dt: number): void {
    const tour = this.tour;
    if (!tour) return;
    if (this.player.focusCut || this.phase !== 'playing' || this.data.playing) {
      this.tour = null;
      return;
    }
    if (this.player.focusing) return;
    tour.wait -= dt;
    if (tour.wait > 0) return;
    if (tour.i >= tour.points.length) {
      this.tour = null;
      return;
    }
    this.player.focusOn(tour.points[tour.i]!, 1.5);
    tour.wait = tour.holds[tour.i]!;
    tour.i++;
  }

  /** Shown on the way to a fork; opened as the branch comes back to it (at once when already past). */
  private updateJunctionBarriers(dt: number, onRoad: boolean): void {
    for (const { d, barrier } of this.junctionBarriers) {
      // (open once the branch comes back toward the junction: on the way to it and along it, it stands)
      const open = this.player.maxS > d.s1 - 22;
      if (barrier.standing && open) {
        const past = this.player.s > d.s1 - 4;
        barrier.clear(past);
        if (!past) this.audio.play('clear', { at: this.spiral.localToWorld(d.sigma1 + 1, 0, 1, new THREE.Vector3()) });
      } else if (!barrier.standing && !open) {
        barrier.reset();
      }
      barrier.setShown(onRoad && this.player.s > d.s0 - 90 && this.player.s < d.s1 + 40);
      barrier.update(dt);
    }
  }

  addWorldTexts(): void {
    this.texts.removeOwner('world');
    this.arrivalLine = null;
    this.arrivalS = -Infinity;
    for (const text of this.config.world.texts) {
      const handle = this.texts.add(text, 0, 'world');
      if (text.trigger?.type === 'event' && text.trigger.name === 'arrive') {
        this.arrivalLine = handle;
        this.arrivalS = text.s;
      }
    }
  }

  addEndTrigger(): void {
    this.triggers.removeOwner('end');
    const end = this.config.world.end;
    // Stepping through the last train's open door, or (without one) walking to the end of the road.
    const zone = end.door ? { s0: end.door.s0, s1: end.door.s1, x0: end.door.x0 } : { s0: end.s, s1: this.path.length + 10 };
    this.triggers.add({ id: 'journey-end', owner: 'end', ...zone, once: true, onEnter: () => this.beginEnding() });
  }

  /** Autosave just before each memory is entered. */
  addSaveTriggers(): void {
    this.triggers.removeOwner('saves');
    for (const node of this.config.scenes.nodes) {
      const start = node.pathRange[0];
      this.triggers.add({ id: `save:${node.id}`, owner: 'saves', s0: start - 4, s1: start - 1, once: true, onEnter: () => this.checkpoint('pre-entry', start - 2.5, node) });
    }
  }

  /**
   * The game opens on its main menu: the little planet floats still in the middle of space, the title above it and
   * the way in below. It comes out of the dark first (world.json `opening.intro` seconds), then the words appear.
   */
  private setupOpening(): void {
    this.menuView = new MenuView(this.config.world.planet.radius);
    this.menuView.show();
    this.introLeft = Math.max(0, this.config.world.opening.intro ?? 1.4);
    this.hud.setFade(1, 0);
    window.setTimeout(() => this.hud.setFade(0, 1600), 60);
  }

  private resize(m: SurfaceMetrics): void {
    this.metrics = m;
    // Never mutate canvas drawing buffer or camera aspect while WebXR owns the stereo framebuffer.
    if (this.renderer.xr.isPresenting) return;
    const w = Math.max(1, Math.round(m.surfaceWidth));
    const h = Math.max(1, Math.round(m.surfaceHeight));
    const pixelate = Math.max(1, this.config.world.tuning.pixelate ?? 1);
    const quality = this.settings.quality === 'low' ? 0.75 : 1;
    let ratio = (m.renderScale * quality) / pixelate;
    // A phone or a tablet draws no more than TOUCH_MAX_RATIO pixels per CSS pixel (its small, dense screen hides the
    // rest), and steps lower while frames stay slow.
    if (this.touchDevice) ratio = (Math.min(ratio, (TOUCH_MAX_RATIO * quality) / pixelate) * TOUCH_RATIO_STEPS[this.touchRatioStep]!);
    else if (this.settings.quality === 'auto') {
      ratio = Math.min(ratio, Math.sqrt(DESKTOP_AUTO_PIXELS / (w * h))) * DESKTOP_RATIO_STEPS[this.desktopRatioStep]!;
    }
    if (this.renderer.getPixelRatio() !== ratio || this.renderer.domElement.width !== Math.floor(w * ratio) || this.renderer.domElement.height !== Math.floor(h * ratio)) {
      this.renderer.setDrawingBufferSize(w, h, ratio);
    }
    this.renderer.domElement.style.imageRendering = pixelate > 1 ? 'pixelated' : '';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const buffer = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.prelude?.resize(w, h, buffer.x, buffer.y);
    // The touch layer: the fingers are read against the surface, the stick sits in its safe lower-left corner.
    this.touch.size = { width: w, height: h };
    const stick = this.controls.joystick;
    stick.place(w, h, m.safeAreaInsets.left, m.safeAreaInsets.bottom);
    this.root.style.setProperty('--stick-space', `${Math.round(stick.layout.restX + stick.layout.radius + 16)}px`);
    this.root.style.setProperty('--stick-top', `${Math.round(h - stick.layout.restY + stick.layout.radius + 12)}px`);
    this.root.classList.toggle('portrait', h > w);
    this.steam.setViewportHeight(h * ratio);
    this.sparks.setViewportHeight(h * ratio);
    this.ambient.setViewportHeight(h * ratio);
  }

  /** The screen's short side (CSS px). */
  private get shortSide(): number {
    return this.metrics ? Math.min(this.metrics.surfaceWidth, this.metrics.surfaceHeight) : 720;
  }

  /** Re-apply resolution (pixelation / quality changes). */
  refreshResolution(): void {
    if (this.metrics) this.resize(this.metrics);
  }

  // ---- shared services ---------------------------------------------------------

  /** Pose of a moving interaction anchor: in front of the player on the road, or the view itself. */
  anchorPose(kind: AnchorKind, offset: { s?: number; x?: number; h?: number }, out: AnchorPose): void {
    if (kind === 'hand') {
      // In VR hold hand-held props cleanly in the off-hand controller (dual-hand interaction) or chest space.
      if (this.vr?.getHandAnchorPose(offset, out)) return;
      this.camera.getWorldQuaternion(_camQuat);
      this.camera.getWorldPosition(_camWorld);
      out.quaternion.copy(_camQuat);
      out.position.copy(_camWorld).add(_off.set(offset.x ?? 0, offset.h ?? 0, -(offset.s ?? 0)).applyQuaternion(_camQuat));
      return;
    }
    if (kind === 'player') {
      const s = clamp(this.player.s + (offset.s ?? 1.6), 0, this.path.length);
      const x = this.player.x * 0.5 + (offset.x ?? 0);
      this.path.localToWorld(s, x, offset.h ?? 0, out.position);
      this.path.quaternionAt(s, x, 0, out.quaternion);
      return;
    }
    out.position.set(0, 0, 0);
    out.quaternion.identity();
  }

  burst(world: THREE.Vector3, kind: 'sparkle' | 'steam', count: number): void {
    const steam = kind === 'steam';
    count = Math.round(count * FX.particles * (steam ? FX.steam : 1));
    const sys = steam ? this.steam : this.sparks;
    for (let i = 0; i < count; i++) {
      _jit.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(steam ? 0.6 : 1.6);
      _vel.copy(world).normalize().multiplyScalar(steam ? 0.5 : 0.7).add(_jit);
      sys.emit(world, _vel, steam ? 2 + Math.random() : 0.8 + Math.random() * 0.7, steam ? 0.25 : 0.1, steam ? 1 : 0.02, steam ? STEAM : SPARK, steam ? 0.3 : 0.95, steam ? 0.4 : 1.4);
    }
  }

  /** An interaction or a data sequence owns the hand / overlay right now. */
  private handBusy(): boolean {
    if (this.data?.playing) return true;
    for (const node of this.streaming?.nodes ?? []) {
      if (node.rig && node.rig.anchor === 'hand' && node.rig.anchorVisible) return true;
    }
    return false;
  }

  // ---- settings -----------------------------------------------------------------

  applySettings(): void {
    const s = this.settings;
    const world = this.config.world;
    this.audio.setVolume(s.volume);
    this.audio.setMuted(s.muted);
    this.audio.setCategoryVolume('ambient', s.ambientVolume);
    this.audio.setCategoryVolume('sfx', s.sfxVolume);
    this.music.setVolume(s.musicVolume);
    this.player.bobScale = s.cameraMotion ? 1 : 0;
    sceneLook.strength = s.effectsIntensity;
    inkLook.strength = s.effectsIntensity;
    // The editor's effect tuning, thinned by the player's effects setting.
    const fx = world.fx ?? {};
    const e = s.effectsIntensity;
    FX.particles = (fx.particles ?? 1) * lerp(0.3, 1, e);
    FX.steam = fx.steam ?? 1;
    FX.dust = fx.dust ?? 1;
    FX.ambient = (fx.ambient ?? 1) * lerp(0.5, 1, e);
    FX.lamps = fx.lamps ?? 1;
    this.player.sensitivityScale = s.sensitivity;
    this.player.invertY = s.invertY;
    this.texts.textScale = world.tuning.textScale * s.textSize;
    this.texts.relayout();
    this.texts.opacity = (world.tuning.textOpacity ?? 1) * s.textOpacity;
    // (a new tuning of the phone's motion glides into place)
    this.controls.gyro.ease();
    if (s.quality === 'high') this.setShadowLevel(2);
    else if (s.quality === 'low') this.setShadowLevel(0);
    else this.applyArtDensity();
    this.applyEmotionQuality();
    this.refreshResolution();
  }

  /**
   * What the chapters' look costs on this device: everything that is light and colour always (it is in the surfaces'
   * own shading, free); the outline (a few extra reads of the depth per pixel) is dropped on low quality and thinned
   * on a phone whose frames are already slow.
   */
  private applyEmotionQuality(): void {
    if (!this.emotion) return;
    const low = this.settings.quality === 'low';
    this.emotion.outlineQuality = low ? 0 : this.touchDevice && this.shadowLevel === 0 ? 0.6 : 1;
  }

  /** Grass and flower density of the stylized meadows follows the quality setting and the shadow fallback. */
  private applyArtDensity(override?: number): void {
    const density = ArtDirector.density(this.settings.quality, this.shadowLevel, override);
    for (const node of this.streaming?.nodes ?? []) node.setArtDensity(density);
  }

  updateSettings(next: GameSettings): void {
    this.settings = sanitizeSettings(next);
    saveSettings(this.settings);
    this.applySettings();
  }

  private openSettings(from: 'start' | 'pause'): void {
    this.settingsReturn = from;
    this.screens.hideStart();
    this.screens.hidePause();
    this.screens.showSettings({
      settings: this.settings,
      touch: this.controls.capable ? this.touchSettings() : undefined,
      onChange: (next) => this.updateSettings(next),
      onClose: () => this.closeSettings(),
      onCredits: () => {
        const back = this.settingsReturn;
        this.screens.hideSettings();
        this.showCredits(() => {
          this.settingsReturn = null;
          if (back) this.openSettings(back);
        });
      },
      onLanguage: () => {
        const back = this.settingsReturn;
        this.screens.hideSettings();
        this.openLanguages(() => {
          this.settingsReturn = null;
          if (back) this.openSettings(back);
        });
      },
    });
  }

  /**
   * The language picker, over the menu it was opened from (`back` returns there). A choice applies at once and is
   * kept for the next start; the picker stays open, written in the new language, until the player goes back.
   */
  private openLanguages(back: () => void): void {
    this.languageReturn = back;
    this.screens.showLanguages({
      onPick: (code: Lang) => {
        void setLanguage(code, { persist: true });
      },
      onClose: () => this.closeLanguages(),
    });
  }

  private closeLanguages(): void {
    const back = this.languageReturn;
    this.languageReturn = null;
    this.screens.hideLanguages();
    back?.();
  }

  /** A new language: the menus, the HUD, the lines in the world and every sign are written again in it. */
  private wireLanguage(): void {
    this.disposers.push(onLanguageChange((code) => {
      // (the journal's hand in the new language's characters, if it adds any)
      void loadHandFont(code);
      this.screens.relocalize();
      this.hud.relocalize();
      this.texts.relocalize();
      relabelObject(this.scene);
      relabelObject(this.handScene);
      this.reportVisual();
    }));
  }

  /** Music and model sources with their licences (credits for the CC BY tracks). */
  private showCredits(onClose: () => void): void {
    const entries: CreditEntry[] = [];
    const titles: Record<string, string> = {};
    for (const node of this.config.scenes.nodes) {
      if (node.music && !titles[node.music]) titles[node.music] = `${tr(node.label ?? node.id)} ${node.year} ${tr(node.title)}`;
    }
    for (const [id, track] of Object.entries(this.config.world.music?.tracks ?? {})) {
      entries.push({ group: t('背景音乐'), title: t('“{title}”', { title: track.title }), author: track.artist, license: track.license, url: track.source, note: titles[id] ? t('用于 {title}', { title: titles[id] }) : id === this.config.world.music?.menu ? t('用于开场与主菜单') : undefined });
    }
    for (const m of (creditsJson as { models: Array<{ name: string; author: string; license: string; url: string; use: string; group?: string }> }).models) {
      entries.push({ group: m.group ?? t('3D 模型'), title: m.name, author: m.author, license: m.license, url: m.url || undefined, note: m.use });
    }
    this.screens.showCredits(entries, onClose);
  }

  async openFilterEditor(): Promise<void> {
    if (this.phase === 'loading') return;
    if (!this.editor?.active) await this.toggleEditor();
    if (this.editor?.active) this.editor.showFilterTab();
  }

  toggleFilterEditor(): void {
    if (this.filterEditor.visible) void this.toggleEditor();
    else void this.openFilterEditor();
  }

  private closeSettings(): void {
    this.screens.hideSettings();
    const back = this.settingsReturn;
    this.settingsReturn = null;
    if (back === 'pause' && this.phase === 'paused') this.showPauseMenu();
    else if (back === 'start' && this.phase === 'ready') this.showMainMenu();
  }

  // ---- events ----------------------------------------------------------------

  private wireEvents(): void {
    this.bus.on('node:enter', ({ id }) => {
      const node = this.streaming.byId(id);
      if (node && !this.player.devUnlocked) this.player.checkpointS = Math.max(this.player.checkpointS, node.start - 2.5);
    });
    this.bus.on('node:complete', ({ id }) => {
      this.completed.add(id);
      const node = this.streaming.byId(id);
      if (node?.cfg.gate) this.audio.play('open');
      if (node) this.checkpoint('complete', this.safeAfter(node), node.cfg);
      // A memory done with the hands: the hourglass turns over as it closes (one done on entering, when it is left).
      if (node && this.hourglassCounts(node) && (node.cfg.interaction?.type ?? 'none') !== 'none') this.turnHourglass(node.id);
      this.reportVisual();
    });
    this.bus.on('node:passed', ({ id }) => {
      const node = this.streaming.byId(id);
      if (!node) return;
      if (!this.player.devUnlocked) this.player.checkpointS = Math.max(this.player.checkpointS, node.end);
      this.checkpoint('passed', this.safeAfter(node), node.cfg);
      if (this.hourglassCounts(node)) this.turnHourglass(node.id);
    });
    this.bus.on('node:state', ({ id, state }) => {
      if (state !== 'reveal') return;
      // The memory is done: turn toward what changed (if the node says where), then let the player look around —
      // or a short look round it (V18: D14's meeting windows filling the room).
      const node = this.streaming.byId(id);
      const tour = node?.cfg.reveal?.tour;
      if (!this.vr?.isPresenting) {
        if (node && tour?.length && !this.player.devUnlocked) this.startTour(node.start, tour);
        else {
          const look = node?.revealLook(new THREE.Vector3());
          if (look && !this.player.devUnlocked) this.player.focusOn(look, 1.8);
        }
      }
      this.reportVisual();
    });
    // V18: the scene is changing: a word to look about, and the view turns that way a little (not while dragging)
    this.bus.on('node:look', ({ id, text, look, tour, bottom }) => {
      const node = this.streaming.byId(id);
      if (!node || this.data.playing || this.phase !== 'playing') return;
      // (V21: D14's words to look about are said down where its hints are, not over the room at the top)
      if (bottom) this.cueHint = { text, until: performance.now() + (tour ? 5200 : 3800) };
      else this.hud.toast(text, tour ? 5200 : 3800);
      if (!this.vr?.isPresenting) {
        if (tour?.length && !this.interaction.grabbing && !this.player.devUnlocked) this.startTour(node.start, tour);
        else if (look && !this.interaction.grabbing && !this.player.devUnlocked && !this.tour) {
          this.player.focusOn(this.path.localToWorld(node.start + (look[0] ?? 0), look[1] ?? 0, look[2] ?? 1.6, new THREE.Vector3()), 2.0);
        }
      }
    });
    this.bus.on('interaction:cycle', () => this.reportVisual());
    this.bus.on('node:state', ({ id, state }) => this.notePace(id, state));
    this.bus.on('data:stage', ({ nodeId, index, type }) => this.notePace(nodeId, `stage:${index}:${type}`));
    this.audio.onPlay = () => {
      const now = performance.now();
      if (now - this.lastAudioReport > 1000) {
        this.lastAudioReport = now;
        this.gameplay.reportEvent('audio_feedback');
      }
    };
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden') return;
      this.persist('checkpoint', true);
      // (a phone leaves the game by switching apps: it waits paused, every finger let go)
      if (this.controls.touchMode) {
        this.controls.release();
        this.pause();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    this.disposers.push(() => document.removeEventListener('visibilitychange', onVisibility));
  }

  private wireInput(): void {
    this.disposers.push(
      this.input.onKey((code, e) => this.onKey(code, e)),
      this.input.onPointerDown((info) => this.onPointerDown(info)),
      this.input.onPointerMove((info) => this.onPointerMove(info)),
      this.input.onPointerUp((info) => this.onPointerUp(info)),
      this.input.onWheel((notches) => this.onWheel(notches)),
      this.input.onLockChange((locked) => this.onLockChange(locked)),
    );
    this.wireMenuSpin();
  }

  /** The main menu's planet can be taken hold of now (still in space, the menu's words up, nothing flying). */
  private get menuSpinnable(): boolean {
    return this.phase === 'ready' && this.menuView.active && !this.menuView.flying && this.screens.startVisible && !this.editor?.active;
  }

  /** The pointer held on the menu's planet (its id), and where and when it last moved. */
  private menuGrip: { id: number; x: number; y: number; t: number } | null = null;
  private menuCursor = '';

  /**
   * The planet in the main menu turns under the mouse or a finger (V15.2): dragged, the ground under the pointer goes
   * with it; let go, it spins on and slows down (MenuView). The menu's words keep their clicks: only the planet's
   * place, the 3D view behind them, takes the drag.
   */
  private wireMenuSpin(): void {
    const canvas = this.renderer.domElement;
    // (two fingers on the planet draw it closer or let it go back, V19: the fingers down, and how far apart they were)
    const fingers = new Map<number, { x: number; y: number }>();
    let pinch: number | null = null;
    const spread = (): number => {
      const [a, b] = [...fingers.values()];
      return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
    };
    const down = (e: PointerEvent) => {
      if (e.pointerType === 'touch' && this.menuSpinnable) {
        fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (fingers.size === 2) {
          // a second finger: the turning stops, the pinch begins
          if (this.menuGrip) {
            this.menuGrip = null;
            this.menuView.letGo(1);
          }
          try {
            canvas.setPointerCapture(e.pointerId);
          } catch {
            // (a pointer already gone)
          }
          pinch = Math.max(1, spread());
          return;
        }
        if (fingers.size > 2) return;
      }
      if (this.menuGrip || !this.menuSpinnable || (e.pointerType === 'mouse' && e.button !== 0)) return;
      this.menuGrip = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() };
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // (a pointer already gone: the drag ends with its up)
      }
      this.menuView.grab();
    };
    const move = (e: PointerEvent) => {
      const finger = fingers.get(e.pointerId);
      if (finger) {
        finger.x = e.clientX;
        finger.y = e.clientY;
        if (pinch !== null && fingers.size === 2) {
          const d = Math.max(1, spread());
          if (this.menuSpinnable) this.menuView.zoomScale(d / pinch);
          pinch = d;
          return;
        }
      }
      const grip = this.menuGrip;
      if (!grip || e.pointerId !== grip.id) return;
      const now = performance.now();
      this.menuView.spinBy(e.clientX - grip.x, e.clientY - grip.y, canvas.clientWidth, canvas.clientHeight, (now - grip.t) / 1000);
      grip.x = e.clientX;
      grip.y = e.clientY;
      grip.t = now;
    };
    const up = (e: PointerEvent) => {
      if (fingers.delete(e.pointerId) && fingers.size < 2) pinch = null;
      const grip = this.menuGrip;
      if (!grip || e.pointerId !== grip.id) return;
      this.menuGrip = null;
      this.menuView.letGo((performance.now() - grip.t) / 1000);
    };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    this.disposers.push(() => {
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
    });
  }

  /** The hand over the menu's planet: open to take hold of it, closed while turning it. */
  private updateMenuCursor(): void {
    if (this.menuGrip && !this.menuSpinnable) {
      this.menuGrip = null;
      this.menuView.letGo(1);
    }
    // (drawn close, the title and the way in step back so the little planet can be looked at)
    this.screens.setMenuZoomed(this.menuView.active && this.menuView.zoomed > 1.15);
    const cursor = this.menuGrip ? 'grabbing' : this.menuSpinnable && !this.controls.touchMode ? 'grab' : '';
    if (cursor === this.menuCursor) return;
    this.menuCursor = cursor;
    this.renderer.domElement.style.cursor = cursor;
  }

  // ---- touch screens ------------------------------------------------------------

  /** A phone or a tablet (its main pointer is a finger): lighter rendering from the start. */
  private readonly touchDevice = touchPrimary();

  /** What the fingers may do in the game (the TouchInteractionAdapter's host). */
  private touchHost(): TouchHost {
    return {
      controls: this.controls,
      phase: () => this.phase,
      prelude: () => (this.phase === 'prelude' && this.prelude?.active ? this.prelude : null),
      interaction: () => (this.phase === 'playing' && !this.editor?.active ? this.interaction : null),
      walking: () => this.phase === 'playing' && this.player?.enabled === true && !this.editor?.active,
      handRect: () => this.handRect(),
      touched: () => this.audio.unlock(),
      tapScreen: () => {
        this.audio.unlock();
        if (this.phase === 'opening') this.skipOpening(false);
        else if (this.phase === 'ending' && !this.finale.active) this.ending.skip();
      },
      pressed: () => {
        this.audio.unlock();
        this.gameplay.reportEvent('primary_input');
      },
      tooFar: () => this.sayCloser(),
      lookPrelude: (dx, dy) => this.prelude.touchLook(dx, dy, this.settings.touchSensitivity),
    };
  }

  /** The touch layer's buttons, the method in use, and the phone's motion if the player chose it before. */
  private wireTouch(): void {
    // The game never scrolls: a focus moving into a panel, the on-screen keyboard or a scrollIntoView could shift the
    // whole page inside its clipped frame (the panels scroll themselves).
    const frames = [document.scrollingElement, this.surface.viewport, this.root].filter((e): e is HTMLElement => e instanceof HTMLElement);
    const pin = (e: Event) => {
      const el = e.target === document ? document.scrollingElement : e.target;
      if (el instanceof HTMLElement && frames.includes(el) && (el.scrollTop !== 0 || el.scrollLeft !== 0)) el.scrollTo(0, 0);
    };
    document.addEventListener('scroll', pin, true);
    this.disposers.push(() => document.removeEventListener('scroll', pin, true));
    this.controls.onMethod = () => this.applyInputMethod();
    this.controls.gyro.onStatus = (status) => this.onGyroStatus(status);
    this.touchHud.onPause = () => {
      this.audio.unlock();
      this.pause();
    };
    this.touchHud.onRecenter = () => {
      this.controls.gyro.calibrate();
      this.hud.toast(t('视角已校准'), 1400);
    };
    const doc = document.documentElement as HTMLElement & { requestFullscreen?: () => Promise<void> };
    const orientation = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    this.touchHud.setFullscreenOffered(document.fullscreenEnabled === true && typeof orientation?.lock === 'function');
    this.touchHud.onFullscreen = () => {
      void doc.requestFullscreen?.().then(() => orientation.lock?.('landscape')).catch(() => undefined);
    };
    this.applyInputMethod();
    // The phone's motion, as chosen on an earlier visit: read at once where no consent is asked (Android), else from
    // the player's first tap (iOS asks then); until it answers the view turns by swipes.
    const mode = this.settings.lookMode;
    if (!this.controls.capable || mode === 'touch') return;
    if (!GyroscopeInput.needsPermission) {
      this.enableGyro(mode);
      return;
    }
    const ask = () => {
      window.removeEventListener('touchend', ask);
      window.removeEventListener('click', ask);
      if (this.settings.lookMode !== 'touch' && !this.controls.gyro.on) this.enableGyro(this.settings.lookMode as Exclude<LookMode, 'touch'>);
    };
    window.addEventListener('touchend', ask);
    window.addEventListener('click', ask);
    this.disposers.push(() => {
      window.removeEventListener('touchend', ask);
      window.removeEventListener('click', ask);
    });
  }

  /** Keyboard and mouse, or the touch screen: the controls on screen, the prompts and the help follow. */
  private applyInputMethod(): void {
    const touch = this.controls.touchMode;
    this.root.classList.toggle('touch', touch);
    this.hud.setTouch(touch);
    this.prelude.touch = touch;
    if (this.screens.touch !== touch) {
      this.screens.touch = touch;
      this.screens.relocalize();
    }
    if (touch) this.releaseLock();
  }

  /** The tuning of the phone's motion, from the settings. */
  private gyroTuning(): GyroTuning {
    const s = this.settings;
    return { sensitivity: s.gyroSensitivity, deadzone: s.gyroDeadzone, smoothing: s.gyroSmoothing, rangeX: s.gyroRangeX, rangeY: s.gyroRangeY };
  }

  /** Ask for the phone's motion for `mode` (call from a tap: the browser may ask the player for it then). */
  private enableGyro(mode: Exclude<LookMode, 'touch'>): void {
    this.gyroWanted = mode;
    void this.controls.gyro.enable();
    this.screens.refreshTouch();
  }

  /** Swipes alone: the sensor is let go. */
  private useTouchLook(): void {
    this.gyroWanted = null;
    this.controls.gyro.disable();
    if (this.settings.lookMode !== 'touch') this.updateSettings({ ...this.settings, lookMode: 'touch' });
    this.screens.refreshTouch();
  }

  /**
   * The phone's motion answered: its readings arrive (the mode asked for applies, centred on the way the phone is held
   * now), or there are none to read — refused, missing, insecure, silent — and swipes alone turn the view, the player
   * told why. A refusal never stops the game.
   */
  private onGyroStatus(status: GyroStatus): void {
    if (status === 'active') {
      const mode = this.gyroWanted ?? this.settings.lookMode;
      this.gyroWanted = null;
      if (mode === 'touch') {
        this.controls.gyro.disable();
      } else {
        this.controls.gyro.calibrate();
        if (this.settings.lookMode !== mode) this.updateSettings({ ...this.settings, lookMode: mode });
      }
    } else if (status === 'denied' || status === 'unsupported' || status === 'insecure' || status === 'nodata') {
      this.gyroWanted = null;
      if (status === 'nodata') this.controls.gyro.disable('nodata');
      if (this.settings.lookMode !== 'touch') this.updateSettings({ ...this.settings, lookMode: 'touch' });
      if (!this.screens.settingsVisible) this.hud.toast(gyroStatusText(status), 3600);
    }
    this.screens.refreshTouch();
  }

  /** The settings' look controls of a touch screen. */
  private touchSettings(): TouchSettings {
    return {
      lookMode: () => this.settings.lookMode,
      gyroStatus: () => this.controls.gyro.status,
      enableGyro: (mode) => this.enableGyro(mode),
      useTouch: () => this.useTouchLook(),
      recalibrate: () => {
        this.controls.gyro.calibrate();
        this.hud.toast(t('视角已校准'), 1400);
      },
    };
  }

  /** Where the prop held in the hand for the current step is on the surface (CSS px), for a finger to take it. */
  private handRect(): { x0: number; y0: number; x1: number; y1: number } | null {
    const rig = this.interaction?.rig;
    if (!rig || !this.interaction.handActive) return null;
    const obj = rig.primaryTarget();
    if (!obj) return null;
    _box.setFromObject(obj.object);
    if (_box.isEmpty()) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < 8; i++) {
      _corner.set(i & 1 ? _box.max.x : _box.min.x, i & 2 ? _box.max.y : _box.min.y, i & 4 ? _box.max.z : _box.min.z).project(this.camera);
      if (_corner.z > 1) continue;
      const x = ((_corner.x + 1) / 2) * rect.width;
      const y = ((1 - _corner.y) / 2) * rect.height;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
    return x0 <= x1 ? { x0, y0, x1, y1 } : null;
  }

  /** The wheel works hand-held props (flip a ticket, turn a map) without having to aim at them. */
  private onWheel(notches: number): void {
    // (in the main menu the wheel draws the little planet closer, to look at its buildings, V19)
    if (this.menuSpinnable) {
      this.menuView.zoomBy(notches);
      return;
    }
    if (this.phase !== 'playing' || this.editor?.active) return;
    if (this.interaction.nudge(notches)) this.gameplay.reportEvent('primary_input');
  }

  private onKey(code: string, e: KeyboardEvent): void {
    if (this.editor?.capturesKey(code)) return;
    // V33: the open journal's pages are turned by the keys too
    if (this.screens.turnKey(code, e.repeat)) {
      e.preventDefault();
      return;
    }
    switch (code) {
      case 'Space':
      case 'Enter':
        if (!this.screens.settingsVisible && !this.screens.languagesVisible) this.handleStartAction();
        break;
      case 'KeyW':
      case 'ArrowUp':
        if (this.phase === 'playing' && !e.repeat) {
          this.player.tapForward();
          this.gameplay.reportEvent('primary_input');
        } else if (this.phase === 'prelude' && !e.repeat) {
          this.prelude.advance();
        }
        break;
      case 'KeyM':
        this.updateSettings({ ...this.settings, muted: !this.settings.muted });
        this.hud.toast(this.settings.muted ? t('声音已关闭') : t('声音已打开'), 1400);
        break;
      case 'F3':
        e.preventDefault();
        this.perfVisible = !this.perfVisible;
        if (!this.perfVisible) this.hud.setPerf(null);
        break;
      case 'F4':
        e.preventDefault();
        if (!e.repeat && this.phase !== 'loading') this.toggleFilterEditor();
        break;
      case 'F8':
        // Art debugging: Model Preview (the strong retro filter off: no pixels, scanlines, grain) / Final Look
        e.preventDefault();
        if (!e.repeat) this.setModelPreview(!this.emotion.stored.artPreview, true);
        break;
      case 'Backquote':
      case 'F2':
        e.preventDefault();
        if (!e.repeat) void this.toggleEditor();
        break;
      case 'Escape':
      case 'KeyP':
        if (this.editor?.active && code === 'Escape') { if (!e.repeat) void this.toggleEditor(); }
        else if (this.screens.languagesVisible) this.closeLanguages();
        else if (this.screens.settingsVisible) this.closeSettings();
        else if ((this.phase === 'playing' || (this.phase === 'prelude' && this.prelude.active)) && !this.input.pointerLocked && !this.editor?.active) this.pause();
        else if (this.phase === 'paused' && code === 'KeyP') this.resume();
        break;
      default:
        break;
    }
  }

  /**
   * Model Preview (true): the picture without the strong retro filter (pixels, posterize, scanlines, grain, flicker,
   * fringes), to judge the models, light and colour; Final Look (false): the game as it plays. The chapter's light,
   * grade and outline stay in both. `keep`: remembered on this device (F8, the look editor); `?look=model` opens with it.
   */
  setModelPreview(on: boolean, keep = false): void {
    this.emotion.stored.artPreview = on;
    if (keep) this.emotion.save();
    else this.emotion.touch();
    this.hud.toast(on ? '模型预览 Model Preview（F8 切换）' : '正式画面 Final Look（F8 切换）', 1600);
  }

  private onPointerDown(info: PointerInfo): void {
    this.audio.unlock();
    if (this.editor?.active && this.editor.handlePointerDown(info)) return;
    switch (this.phase) {
      case 'opening':
        // (the planet coming out of the dark: the menu appears; the planet drawing away: the black is down at once)
        this.skipOpening(false);
        return;
      case 'prelude':
        // The envelope and the photograph are taken with the mouse (a press anywhere else just keeps looking).
        this.prelude.pointerDown(info.ndcX, info.ndcY, info.locked);
        return;
      case 'ending':
        // The boarding, the white and the credits play through: input is locked until the way back appears.
        if (!this.finale.active) this.ending.skip();
        return;
      case 'playing':
        break;
      default:
        return;
    }
    // (what is under the mouse at the moment of the press, not at the last frame: a click right after the mouse arrived
    // on a slow frame must not be lost; a finger aims through the touch layer instead)
    if (info.event?.pointerType !== 'touch' && !this.interaction.grabbing) {
      this.interaction.update(info.locked ? 0 : info.ndcX, info.locked ? 0 : info.ndcY, info.locked, true);
    }
    if (this.interaction.pointerDown(info)) {
      this.gameplay.reportEvent('primary_input');
      // Press-and-hold steps (eating, sweeping) leave the mouse free to keep looking around.
      if (!this.interaction.capturesPointer && !this.input.pointerLocked) {
        if (!this.editor?.active && !this.filterEditor.visible) void this.requestLock();
        this.dragLook = true;
      }
      return;
    }
    // V32: pressed on the step's thing, but too far away to take it: say to come closer (and the press looks about)
    if (info.button === 0 && !this.editor?.active && this.interaction.pointsBeyondReach(info.locked ? 0 : info.ndcX, info.locked ? 0 : info.ndcY)) this.sayCloser();
    if (!this.input.pointerLocked) {
      if (!this.editor?.active && !this.filterEditor.visible) void this.requestLock();
      this.dragLook = true;
    }
  }

  private onPointerMove(info: PointerInfo): void {
    if (this.editor?.active && this.editor.handlePointerMove(info)) return;
    if (this.phase === 'prelude') {
      this.prelude.pointerMove(info.ndcX, info.ndcY, info.dx, info.dy, info.locked);
      return;
    }
    if (this.phase !== 'playing') return;
    if (this.interaction.pointerMove(info)) return;
    if (this.input.pointerLocked || this.dragLook) this.player.look(info.dx, info.dy);
  }

  private onPointerUp(info: PointerInfo): void {
    if (this.editor?.active && this.editor.handlePointerUp(info)) return;
    this.prelude.pointerUp();
    this.interaction.pointerUp();
    this.dragLook = false;
  }

  private onLockChange(locked: boolean): void {
    const running = this.phase === 'playing' || (this.phase === 'prelude' && this.prelude.active);
    if (!locked && running && !this.vr?.isPresenting && !this.releasingLock && !this.editor?.active) this.pause();
    if (!locked) this.releasingLock = false;
    this.renderer.domElement.style.cursor = locked ? 'none' : '';
  }

  private async requestLock(): Promise<void> {
    // (a touch screen has no pointer to lock: the fingers look about)
    if (this.controls.touchMode || this.vr?.isPresenting) return;
    await this.input.requestPointerLock();
  }

  private releaseLock(): void {
    if (!this.input.pointerLocked) return;
    this.releasingLock = true;
    this.input.exitPointerLock();
  }

  private onBlocked(reason: 'backtrack' | 'gate'): void {
    this.bus.emit('player:blocked', { reason });
    // (walked into the barrier across the way: it gives a little, with a knock, V18)
    if (reason === 'gate' && this.streaming.blockingNode(this.player.s)?.bumpGate()) this.audio.play('blocked');
    if (reason === 'backtrack') {
      this.hud.toast(sharedHint('backtrack', '回忆只能向前，走过的路不会再回来'), 2400);
      this.audio.play('blocked');
    }
  }

  private showChapter(node: SceneConfig): void {
    // (the memories' titles switched off in the console)
    if (this.config.world.display?.titles === false) return;
    const sub = [node.location, node.subtitle].filter(Boolean).join(' · ');
    this.hud.showChapter(node.label ?? node.id, node.year, node.title, sub || undefined);
  }

  // ---- journey phases -----------------------------------------------------------

  hasSave(): boolean {
    return this.saves.load(this.config.world.contentVersion) !== null;
  }

  /** Production handler for Space / Enter and the `start` probe. */
  handleStartAction(): void {
    this.audio.unlock();
    switch (this.phase) {
      case 'opening': this.skipOpening(true); break;
      case 'ready': if (this.sessionActive || this.hasSave()) this.continueJourney(); else this.newJourney(); break;
      case 'prelude': this.prelude.advance(); break;
      case 'paused': this.resume(); break;
      case 'ending':
        if (!this.finale.active) this.ending.skip();
        else if (this.vr?.isPresenting && this.finale.covered) this.finale.skipToEnd();
        break;
      // (after the credits the first button is the way back to the menu)
      case 'ended': if (this.finale.active) this.returnToMainMenu(); else this.restartJourney(); break;
      default: break;
    }
  }

  /** Production handler for a forward step and the `primary` probe. */
  handlePrimaryAction(): void {
    if (this.phase === 'opening' || this.phase === 'ready') this.handleStartAction();
    if (this.phase === 'prelude') {
      this.prelude.advance();
      return;
    }
    if (this.phase !== 'playing') return;
    this.player.tapForward();
    this.input.pressVirtual('KeyW', 420);
    this.gameplay.reportEvent('primary_input');
  }

  /**
   * The opening hurried (`startNow`: Space or Enter): the planet drawing away is gone at once; the planet coming out
   * of the dark gives way to the menu (or, with nothing saved and `startNow`, a journey begins straight away).
   */
  private skipOpening(startNow: boolean): void {
    if (this.phase !== 'opening') return;
    if (this.menuView.flying) {
      this.menuView.finish(this.camera);
      return;
    }
    this.introLeft = 0;
    if (startNow && !this.hasSave()) this.newJourney();
    else this.onOpeningDone();
  }

  private onOpeningDone(): void {
    this.phase = 'ready';
    this.gameplay.reportState({ phase: 'ready' });
    this.showMainMenu();
  }

  private showMainMenu(): void {
    const canContinue = this.sessionActive || this.hasSave();
    // (the planet in space as built up as far as the journey has come: bare for a new one)
    const save = this.saves.load(this.config.world.contentVersion);
    this.menuYear = this.sessionActive ? this.journeyYearAt(this.player.s) : save ? this.journeyYearAt(save.resumeS) : 1986;
    this.screens.showStart({
      hasSave: canContinue,
      title: this.config.world.opening.title,
      onStart: () => this.newJourney(),
      onContinue: () => this.continueJourney(),
    });
  }

  /** `announce`: report the start of a session (not when the title card of a new journey has already done so). */
  private beginPlaying(announce = true): void {
    this.screens.hideAll();
    this.menuView.stop();
    this.phase = 'playing';
    this.sessionActive = true;
    this.player.enabled = true;
    this.hud.setPlayingClass(true);
    this.audio.unlock();
    void this.requestLock();
    this.gameplay.reportState({ phase: 'playing' });
    if (announce) this.gameplay.reportEvent('game_started');
  }

  /**
   * From the menu in space the planet draws away into the dark and the black comes down; under it the view is the
   * player's own, then `then` and the black lifts (a click or a key hurries it). Anywhere else `then` at once.
   */
  private landThen(then: () => void): void {
    if (!this.menuView.active || this.vr?.isPresenting) {
      this.menuView.stop();
      then();
      return;
    }
    this.screens.hideStart(MENU_WORDS_OUT);
    this.screens.hideAll();
    this.phase = 'opening';
    this.introLeft = 0;
    this.audio.unlock();
    // (the click on 继续 is the gesture a pointer lock needs: taken now, it is there when the black lifts)
    void this.requestLock();
    this.menuView.leave(this.camera, MENU_LEAVE, () => {
      this.hud.setFade(1, 0);
      this.menuView.stop();
      this.player.applyCamera(this.camera);
      then();
      // (all black for a moment, then the road where it was left shows through)
      window.setTimeout(() => this.hud.setFade(0, 1400), 60);
    });
  }

  newJourney(): void {
    if (this.hasSave() || this.sessionActive) this.resetJourneyState();
    this.playPrologue();
  }

  /**
   * A new journey opens on black: one line (world.json `prologue`) fades in and out, then the black lifts. With a
   * prelude (world.json `prelude`) it lifts onto the train: the envelope, the photograph of the yard's gate, the view
   * backing down the road to its start, where the player takes over (see startPrelude). Without one, the road shows
   * through at the start with the player already in control: the view waits at the spawn under the black (no flight,
   * no cut), and nothing but the line answers input until then.
   */
  private playPrologue(): void {
    const cfg = this.config.world.prologue;
    const prelude = this.preludeConfig();
    const after = (): void => {
      if (!prelude) this.beginPlaying(false);
      else if (this.skipPreludeFlag) this.landWithoutPrelude(prelude);
      else this.startPrelude(prelude);
    };
    if (!cfg) {
      this.menuView.stop();
      after();
      return;
    }
    // From the menu in space the planet draws away into the dark while the black comes down over it.
    const leaving = this.menuView.active && !this.vr?.isPresenting;
    if (this.vr?.isPresenting) this.menuView.stop();
    if (leaving) {
      this.screens.hideStart(MENU_WORDS_OUT);
      this.menuView.leave(this.camera, MENU_LEAVE);
    }
    this.screens.hideAll();
    this.phase = 'prologue';
    this.player.enabled = false;
    this.controls.release();
    this.interaction.pointerUp();
    this.dragLook = false;
    this.input.clearKeys();
    this.hud.setPlayingClass(false);
    this.hud.setHint(null);
    this.audio.unlock();
    // (the click on 开始 is the gesture a pointer lock needs: taken now, it is there when control returns)
    void this.requestLock();
    if (prelude) {
      // Under the black the carriage loads, and the world settles where the photograph is taken (drawn from the real
      // place) — or, the train skipped, where the journey begins.
      if (!this.skipPreludeFlag) {
        void this.prelude.prepare();
        // (the carriage's hum and the yard's wind are decoded before the black lifts)
        this.audio.prefetch([PRELUDE_TRAIN, PRELUDE_WIND]);
        this.seatForPrelude(prelude);
      } else {
        this.seatAtLanding(prelude);
      }
    }
    if (!leaving) this.player.applyCamera(this.camera);
    // (for the platform the journey has begun: the card is its first moment)
    this.gameplay.reportState({ phase: 'playing' });
    this.gameplay.reportEvent('game_started');
    // (once the black is down the view is the player's: the menu's view lets the camera go there)
    const cover = { seconds: MENU_LEAVE, from: MENU_BLACK_FROM, onCovered: () => this.menuView.stop() };
    this.prologue.start(cfg, after, leaving ? cover : undefined);
  }

  /** The prelude of new journeys (world.json `prelude`), when its yard exists. */
  private preludeConfig(): PreludeConfig | null {
    const cfg = this.config.world.prelude;
    return cfg && this.streaming.byId(cfg.node) ? cfg : null;
  }

  /** The train is on, waiting to load, or about to follow the title card now showing. */
  private get preludeAhead(): boolean {
    if (this.prelude?.active || this.preludePending) return true;
    return this.phase === 'prologue' && this.preludeConfig() !== null && !this.skipPreludeFlag;
  }

  /** The carriage is worth loading ahead: a journey that has not begun yet will start on the train. */
  get preludeLikely(): boolean {
    return this.preludeConfig() !== null && !this.skipPreludeFlag && !this.hasSave();
  }

  /** Dev: new journeys skip the train and start on the road (editor switch; `?prelude=skip` in a dev build). */
  get skipPreludeFlag(): boolean {
    try {
      if (import.meta.env.DEV && new URLSearchParams(window.location.search).get('prelude') === 'skip') return true;
      return window.localStorage.getItem(SKIP_PRELUDE_KEY) === '1';
    } catch {
      return false;
    }
  }

  set skipPreludeFlag(on: boolean) {
    try {
      if (on) window.localStorage.setItem(SKIP_PRELUDE_KEY, '1');
      else window.localStorage.removeItem(SKIP_PRELUDE_KEY);
    } catch {
      /* storage unavailable */
    }
  }

  /**
   * Where the journey begins (world.json `prelude.land`: at the start of the road): the player stands there facing down
   * the road (or toward `land.look`), as at any start.
   */
  private seatAtLanding(cfg: PreludeConfig): void {
    const at = cfg.land.at ?? [];
    const s = at[0] ?? this.config.world.spawnS;
    this.player.teleport(s, at[1] ?? 0);
    // (the road's lines are read from the start again: the first comes with the arrival, the others as the player walks)
    this.texts.resetOwner('world');
    const look = cfg.land.look;
    if (look) this.faceToward(this.path.localToWorld(look[0] ?? s + 16, look[1] ?? 0, look[2] ?? 1.4, _faceAt));
    this.player.applyCamera(this.camera);
    this.walkedStartS = s;
    this.movedSinceStart = 0;
  }

  /**
   * While the train rolls the player stands (unseen) where the photograph is taken, so the place it shows is built and
   * lit; the view steps out of it into the eyes where the journey begins (see landView).
   */
  private seatForPrelude(cfg: PreludeConfig): void {
    this.seatAtLanding(cfg);
    const eye = cfg.photo?.eye;
    if (!eye) return;
    this.player.teleport(eye[0] ?? this.player.s, eye[1] ?? 0);
    this.player.applyCamera(this.camera);
  }

  /**
   * Just after the journey begins its first line is read alone: the lines placed along the road (the yard's own) wait
   * until the player walks on (or the line has faded).
   */
  private get roadLinesWait(): boolean {
    if (!this.preludeConfig()) return false;
    // (before the journey: the flight to the planet and the main menu behind it, the title card, the train)
    if (this.phase === 'loading' || this.phase === 'opening' || (this.phase === 'ready' && !this.sessionActive)) return true;
    if (this.phase === 'prologue' || this.phase === 'prelude' || this.prelude.active || this.preludePending) return true;
    return (this.phase === 'playing' || this.phase === 'paused') && this.clock - this.landedAt < 7.5 && !this.walkedOn;
  }

  /** The player has set off from where the journey began (the first line gives way to the yard's own). */
  private get walkedOn(): boolean {
    return this.movedSinceStart > 1;
  }

  /**
   * The player's own view where the prelude hands over (world.json `prelude.land`), as the PlayerController will have it
   * there: worked out on a stand-in, the player meanwhile standing where the photograph is taken.
   */
  private landView(): PreludeView {
    const cfg = this.preludeConfig();
    const p = (this.landProbe ??= new PlayerController(this.path, this.config.world.player));
    p.settings = this.config.world.player;
    const at = cfg?.land.at ?? [];
    p.teleport(at[0] ?? this.config.world.spawnS, at[1] ?? 0);
    const look = cfg?.land.look;
    if (look) this.faceToward(this.path.localToWorld(look[0] ?? p.s + 16, look[1] ?? 0, look[2] ?? 1.4, _faceAt), p);
    p.applyCamera(this.landCam);
    return { s: p.s, x: p.x, heading: p.heading.clone(), pitch: p.pitch, position: this.landCam.position.clone(), quaternion: this.landCam.quaternion.clone() };
  }

  /** The black lifts onto the carriage (or stays down a little longer while the carriage finishes loading). */
  private startPrelude(cfg: PreludeConfig): void {
    this.phase = 'prelude';
    this.player.enabled = false;
    this.input.clearKeys();
    this.seatForPrelude(cfg);
    if (!this.prelude.ready) {
      this.preludePending = cfg;
      this.preludeWait = 0;
      this.prologue.holdUntil = () => this.prelude.ready || this.preludeWait > 10;
      return;
    }
    this.preludePending = null;
    if (!this.prelude.start(cfg)) this.landWithoutPrelude(cfg);
  }

  /** The carriage could not be shown (or the train is skipped): the black lifts onto where the journey begins. */
  private landWithoutPrelude(cfg: PreludeConfig): void {
    this.preludePending = null;
    this.prologue.holdUntil = null;
    this.seatAtLanding(cfg);
    this.triggers.skipBefore(this.player.s - 0.5);
    this.texts.skipBefore(this.player.s - 0.5);
    this.texts.triggerEvent('world', 'arrive');
    this.beginPlaying(false);
    this.landedAt = this.clock;
    this.saveJourneyStart(cfg);
  }

  /** The journey is saved from here on: continuing starts where it began, never on the train again. */
  private saveJourneyStart(cfg: PreludeConfig): void {
    const node = this.streaming.byId(cfg.node);
    if (node) this.checkpoint('pre-entry', this.player.s, node.cfg);
  }

  /** Turn the view (the player's, or a stand-in's) toward a world point: the heading along the ground, the pitch to it. */
  private faceToward(world: THREE.Vector3, p: PlayerController = this.player): void {
    _faceDir.copy(world).sub(p.position);
    const vertical = _faceDir.dot(p.up);
    _faceDir.addScaledVector(p.up, -vertical);
    const flat = _faceDir.length();
    if (flat > 1e-4) p.heading.copy(_faceDir.divideScalar(flat));
    p.pitch = clamp(Math.atan2(vertical, Math.max(0.05, flat)), -1.3, 1.3);
    p.refreshPose();
  }

  /** The view has stepped out of the photograph into the player's eyes: they take over from exactly there. */
  private onPreludeLanded(landing: PreludeLanding): void {
    this.player.teleport(landing.s, landing.x, false);
    this.player.heading.copy(landing.heading);
    this.player.pitch = landing.pitch;
    this.player.refreshPose();
    this.player.applyCamera(this.camera);
    this.walkedStartS = landing.s;
    this.movedSinceStart = 0;
    this.windTail = 1;
    this.triggers.skipBefore(landing.s - 0.5);
    this.texts.skipBefore(landing.s - 0.5);
    this.beginPlaying(false);
    this.landedAt = this.clock;
    const cfg = this.config.world.prelude;
    if (cfg) this.saveJourneyStart(cfg);
  }

  /** Dev / tests: past the title card and the train, where the journey begins with control (as when the view lands). */
  skipIntro(): void {
    if (this.phase !== 'prologue' && this.phase !== 'prelude') return;
    if (this.prologue.active) this.prologue.cancel();
    if (this.prelude.active) this.prelude.cancel();
    this.preludePending = null;
    this.pausedFrom = 'playing';
    const cfg = this.preludeConfig();
    if (cfg) this.landWithoutPrelude(cfg);
    else this.beginPlaying(false);
  }

  /** Dev (editor): the train, the photograph and the flight on their own, as for a fresh journey (saves untouched). */
  previewPrelude(): void {
    const cfg = this.preludeConfig();
    this.closeEditorForPreview();
    if (!cfg || this.phase === 'ending' || this.phase === 'loading' || this.phase === 'opening') return;
    if (this.prologue.active) this.prologue.cancel();
    if (this.prelude.active) this.prelude.cancel();
    this.menuView.stop();
    this.screens.hideAll();
    this.completed.clear();
    this.seatAt(this.config.world.spawnS, 0);
    this.resumeS = this.config.world.spawnS;
    this.interaction.pointerUp();
    this.hud.setPlayingClass(false);
    this.hud.setHint(null);
    this.hud.hourglass.hide();
    void this.prelude.prepare();
    this.startPrelude(cfg);
  }

  continueJourney(): void {
    // Back from the in-session main menu: the world is exactly where it was left (the view flies back down into it).
    if (this.sessionActive) {
      this.landThen(() => this.beginPlaying());
      return;
    }
    const save = this.saves.load(this.config.world.contentVersion);
    if (!save) {
      this.newJourney();
      return;
    }
    this.completed.clear();
    for (const id of save.completed) this.completed.add(id);
    this.guide.restore(save.tutorial);
    this.seatAt(save.resumeS, Math.min(save.checkpointS, save.resumeS - 0.5));
    this.resumeS = save.resumeS;
    this.gameplay.reportEvent('state_restored');
    this.landThen(() => {
      this.beginPlaying();
      this.hud.toast(t('已从上次的回忆继续'), 2200);
    });
  }

  private seatAt(s: number, checkpoint: number): void {
    this.hourglassTurned.clear();
    this.hud.hourglass.reset();
    this.data.stop(true);
    this.hud.hideCaption();
    this.hud.setFade(0, 300, '#05060f');
    this.ending.reset();
    this.finale.reset();
    this.streaming.resetFrom(s, this.completed);
    this.texts.resetOwner('world');
    this.texts.skipBefore(s - 0.5);
    this.triggers.resetOwner('end');
    this.triggers.resetOwner('saves');
    this.triggers.skipBefore(s - 0.5);
    this.transitions.reset(s);
    this.emotion?.snap();
    this.player.teleport(s);
    this.player.checkpointS = checkpoint;
    this.player.speedScale = 1;
    this.walkedStartS = s;
    this.movedSinceStart = 0;
    this.streaming.update(0, s);
    // Never resume inside an object: step forward along the road centre until free.
    const safe = this.findFreeS(s);
    if (safe !== s) {
      this.player.teleport(safe);
      this.streaming.update(0, safe);
    }
    this.transitions.update(this.player.s);
  }

  /** First arc length at or after `s` whose road centre is free of obstacles. */
  private findFreeS(s: number): number {
    const r = this.config.world.player.radius + 0.1;
    for (let k = 0; k < 40; k++) {
      const probe = s + k * 0.5;
      const blocked = this.streaming.obstacles(probe).some((o) => (o.kind === 'circle'
        ? Math.hypot(o.s - probe, o.x) < o.r + r
        : probe > o.s0 - r && probe < o.s1 + r && 0 > o.x0 - r && 0 < o.x1 + r));
      if (!blocked) return probe;
    }
    return s;
  }

  /** Safe resume point after a node: in the quiet gap behind it. */
  private safeAfter(node: StoryNodeRuntime): number {
    const next = this.streaming.nodes.find((n) => n.start > node.start);
    const limit = next ? next.start - 2.5 : this.config.world.end.s - 2;
    return Math.max(node.start, Math.min(node.end + 1.2, limit));
  }

  private resetJourneyState(): void {
    if (this.prelude?.active) this.prelude.cancel();
    this.preludePending = null;
    this.prologue.holdUntil = null;
    this.pausedFrom = 'playing';
    this.saves.clear();
    this.completed.clear();
    this.guide.reset();
    this.resumeS = this.config.world.spawnS;
    this.seatAt(this.config.world.spawnS, 0);
  }

  restartJourney(): void {
    this.resetJourneyState();
    this.screens.hideAll();
    this.gameplay.reportEvent('retry');
    this.playPrologue();
  }

  /** The last steps: the player stops on the platform and the camera leaves for the whole planet. */
  beginEnding(): void {
    if (this.phase === 'ending' || this.phase === 'ended') return;
    // (only the `victory` probe can end a journey under its title card: the card then never hands control back)
    this.prologue.cancel();
    if (this.prelude.active) this.prelude.cancel();
    this.preludePending = null;
    this.phase = 'ending';
    this.player.enabled = false;
    this.controls.release();
    this.interaction.pointerUp();
    this.releaseLock();
    this.saves.clear();
    this.sessionActive = false;
    this.hud.setHint(null);
    this.hud.hourglass.hide();
    this.hud.hideCaption();
    this.hud.setPlayingClass(false);
    this.texts.retireAll();
    const frame = this.path.localFrame(this.player.s, this.player.x, this.config.world.player.eyeHeight);
    // With a finale only the boarding plays in the world: the carriage pulls out, the white and the credits follow.
    const finale = this.config.world.end.finale;
    this.ending.reduced = this.reducedMotion;
    this.ending.start(this.config.world.end.ending, { eye: this.camera.getWorldPosition(_camWorld).clone(), forward: frame.tangent.clone(), up: frame.up.clone(), tangent: frame.tangent.clone(), right: frame.right.clone() }, Boolean(finale));
    if (finale) {
      this.finale.data.reduced = this.reducedMotion;
      this.finale.start(finale, this.config.statistics, false, this.config.world.display?.charts !== false);
    }
  }

  /** Less motion on screen: the player turned the view's sway off, or the effects down (the end's charts move less). */
  get reducedMotion(): boolean {
    return !this.settings.cameraMotion || this.settings.effectsIntensity < 0.35;
  }

  /** Dev (editor): the end's charts at `fraction` of their length (0: from the first again). */
  seekFinale(fraction: number): void {
    this.finale.seekData(fraction);
  }

  completeJourney(): void {
    if (this.phase === 'ended') return;
    this.phase = 'ended';
    // (the CC BY tracks' artists: the project's own generated tracks are listed with their licence in the credits)
    const artists = [...new Set(Object.values(this.config.world.music?.tracks ?? {}).filter((t) => t.license === 'CC BY 4.0').map((t) => t.artist.replace(/\s*\(.*\)$/, '')))];
    const credits = artists.length ? t('音乐：{artists}（CC BY 4.0） · 模型：本作搭建的几何模型、Quaternius 植被（CC0），以及 sloumod、PolyLabs、Second Studio 和 Joan Tieu 的模型（CC BY 4.0）', { artists: formatList(artists) }) : undefined;
    if (this.finale.active) this.finale.showEnd(() => this.restartJourney(), () => this.returnToMainMenu(), credits);
    else this.screens.showEnd(this.config.world.end.title, this.config.world.end.body ?? '', () => this.restartJourney(), () => this.returnToMainMenu(), credits);
    this.gameplay.reportEvent('victory');
  }

  pause(): void {
    const fromPrelude = this.phase === 'prelude' && this.prelude.active;
    if (this.phase !== 'playing' && !fromPrelude) return;
    this.pausedFrom = fromPrelude ? 'prelude' : 'playing';
    this.phase = 'paused';
    this.controls.release();
    this.interaction.pointerUp();
    this.prelude.pointerUp();
    this.dragLook = false;
    this.input.clearKeys();
    // (on the train nothing of the journey is kept yet: the first save is written where the flight lands)
    if (!fromPrelude) this.persist('pause', true);
    this.showPauseMenu();
    this.gameplay.reportState({ phase: 'paused' });
  }

  private showPauseMenu(): void {
    const node = this.pausedFrom === 'prelude' ? null : this.streaming.nodeAt(this.player.s);
    this.screens.showPause({
      label: node ? `${node.cfg.year} · ${node.cfg.title}` : undefined,
      photo: this.journalPhoto(),
      onResume: () => this.resume(),
      onSettings: () => this.openSettings('pause'),
      onMainMenu: () => this.returnToMainMenu(),
      onRestart: () => this.restartJourney(),
    });
  }

  resume(): void {
    if (this.phase !== 'paused') return;
    this.screens.hidePause();
    this.screens.hideSettings();
    this.phase = this.pausedFrom === 'prelude' && this.prelude.active ? 'prelude' : 'playing';
    this.pausedFrom = 'playing';
    this.gameplay.reportState({ phase: 'playing' });
    // (with the console open the pointer stays free for it)
    if (!this.editor?.active) void this.requestLock();
  }

  /** Save and go back to the main menu; “继续旅程” picks up where the player stood. */
  returnToMainMenu(): void {
    // (from the road the view rises back into space; from the end's white or the train it is there at once)
    const onRoad = this.phase === 'paused' && this.pausedFrom === 'playing';
    if (this.phase === 'ended') {
      this.resetJourneyState();
      this.sessionActive = false;
    } else if (this.phase === 'paused' && this.pausedFrom === 'prelude') {
      // Left on the train: nothing of the journey was kept yet; 开始 begins it again from the title card.
      this.prelude.cancel();
      this.preludePending = null;
      this.pausedFrom = 'playing';
      this.completed.clear();
      this.guide.reset();
      this.seatAt(this.config.world.spawnS, 0);
      this.resumeS = this.config.world.spawnS;
      this.sessionActive = false;
    } else {
      this.persist('menu', true);
    }
    this.controls.release();
    this.interaction.pointerUp();
    this.releaseLock();
    this.screens.hideAll();
    this.hud.setHint(null);
    this.hud.hourglass.hide();
    this.hud.hideCaption();
    this.hud.setPlayingClass(false);
    this.phase = 'ready';
    this.gameplay.reportState({ phase: 'ready' });
    if (onRoad && !this.vr?.isPresenting) {
      // (the words come once the planet floats whole in the middle; Enter meanwhile goes back through the black)
      this.menuView.rise(this.camera, MENU_RISE, () => {
        if (this.phase === 'ready') this.showMainMenu();
      });
      return;
    }
    this.menuView.show();
    this.hud.setFade(1, 0);
    window.setTimeout(() => this.hud.setFade(0, 1200), 60);
    this.showMainMenu();
  }

  /** Write a checkpoint with an explicit safe resume position. */
  checkpoint(reason: SaveReason, resumeS: number, node?: SceneConfig): void {
    if (this.phase === 'loading' || this.phase === 'opening' || this.phase === 'prologue' || this.phase === 'prelude' || this.phase === 'ending' || this.phase === 'ended' || this.player.devUnlocked) return;
    this.resumeS = resumeS;
    this.persist(reason, true, node);
  }

  persist(reason: SaveReason = 'checkpoint', force = false, nodeCfg?: SceneConfig): void {
    if (this.phase === 'loading' || this.phase === 'opening' || this.phase === 'prologue' || this.phase === 'prelude' || this.phase === 'ending' || this.phase === 'ended' || this.player.devUnlocked || !this.sessionActive) return;
    const node = nodeCfg ?? this.streaming.nodeAt(this.player.s)?.cfg ?? this.streaming.nodes.find((n) => n.start > this.player.s)?.cfg;
    const resumeS = Math.max(this.resumeS, 0);
    this.saves.save({
      contentVersion: this.config.world.contentVersion,
      checkpointS: Math.min(this.player.checkpointS, resumeS),
      resumeS,
      maxS: this.player.maxS,
      completed: [...this.completed],
      currentNode: node?.id ?? null,
      label: node ? `${node.year} · ${node.title}` : undefined,
      reason,
      tutorial: this.guide.completed,
    }, force);
  }

  private registerProbes(): void {
    const g = this.gameplay;
    this.disposers.push(
      g.registerAction('start', () => this.handleStartAction(), { type: 'keyboard', key: 'Space' }),
      g.registerAction('primary', () => this.handlePrimaryAction(), { type: 'keyboard', key: 'KeyW' }),
      g.registerAction('victory', () => {
        this.beginEnding();
        if (this.finale.active) this.finale.skipToEnd();
        else this.ending.skip();
      }, { type: 'callback' }),
      g.registerAction('retry', () => this.restartJourney(), { type: 'callback' }),
    );
  }

  private reportVisual(): void {
    const now = performance.now();
    if (now - this.lastVisualReport < 800) return;
    this.lastVisualReport = now;
    this.gameplay.reportEvent('visual_feedback');
  }

  // ---- editor -------------------------------------------------------------------

  /** Dev/timeline jump: `D03`, `start` or `end`. Earlier nodes count as completed. */
  devJump(target: string): void {
    const world = this.config.world;
    let s = world.spawnS;
    if (target === 'end') s = Math.max(world.spawnS, world.end.s - 8);
    else if (target !== 'start') {
      const node = this.streaming.byId(target);
      if (!node) return;
      s = Math.max(0.5, node.start - 2.5);
    }
    this.completed.clear();
    for (const node of this.streaming.nodes) if (node.end < s) this.completed.add(node.id);
    if (this.phase === 'opening') this.skipOpening(true);
    if (this.phase === 'prologue') this.prologue.cancel();
    if (this.prelude.active) this.prelude.cancel();
    this.preludePending = null;
    this.pausedFrom = 'playing';
    if (this.phase === 'ready' || this.phase === 'paused' || this.phase === 'prologue' || this.phase === 'prelude' || this.phase === 'ending' || this.phase === 'ended') this.beginPlaying();
    this.seatAt(s, s - 0.5);
  }

  /** Dev (editor): the black title card of a new journey, over the road where the player stands. */
  previewPrologue(): void {
    const cfg = this.config.world.prologue;
    this.closeEditorForPreview();
    if (!cfg || this.phase !== 'playing') return;
    this.phase = 'prologue';
    this.player.enabled = false;
    this.input.clearKeys();
    this.hud.setHint(null);
    this.prologue.start(cfg, () => this.beginPlaying(false));
  }

  /**
   * Dev (editor): the end. With `boarding`, from the last platform: the last memory done, the player at the open door
   * of the train, stepping in; without, straight to the white and the credits.
   */
  previewEnding(boarding: boolean): void {
    const end = this.config.world.end;
    if (!end.finale || this.phase === 'ending') return;
    this.closeEditorForPreview();
    const last = this.streaming.nodes[this.streaming.nodes.length - 1];
    if (!boarding || !end.door || !last) {
      this.devJump('end');
      this.beginEnding();
      this.finale.reset(true);
      this.finale.data.reduced = this.reducedMotion;
      this.finale.start(end.finale, this.config.statistics, true, this.config.world.display?.charts !== false);
      return;
    }
    const door = end.door;
    this.devJump(last.id);
    last.complete(true);
    this.player.teleport((door.s0 + door.s1) / 2, door.x0 - Math.sign(door.x0) * 0.4);
    this.player.applyCamera(this.camera);
    // (a moment on the platform for the carriage to stand built at the door, then the step in, unless the player has
    // been moved away meanwhile)
    const at = this.player.s;
    window.setTimeout(() => { if (this.phase === 'playing' && Math.abs(this.player.s - at) < 2) this.beginEnding(); }, 1200);
  }

  /** A preview is watched as the player sees it: the editor's panel (and its free camera) steps aside. */
  private closeEditorForPreview(): void {
    if (!this.editor?.active) return;
    this.editor.toggle();
    this.onEditorToggled();
  }

  /** Dev: scrub a node's memory progress (null releases it back to the interaction). */
  setNodeProgress(id: string, value: number | null): void {
    const node = this.streaming.byId(id);
    if (node) node.overrideProgress = value === null ? null : clamp(value, 0, 1);
  }

  /**
   * The console changed what shows (DisplayChoices, `key` as named there): what is on screen follows at once — a line
   * rewritten or switched is drawn again where it stands, a data show switched off while it plays ends there.
   */
  displayChanged(key: string): void {
    const [kind, id = '', sub = ''] = key.split(':');
    const node = this.config.scenes.nodes.find((n) => n.id === id);
    switch (kind) {
      case 'display':
        if (this.config.world.display?.data === false && this.data.playing) this.data.endNow();
        break;
      case 'text':
        this.texts.redraw(`world:${id}`);
        break;
      case 'line':
        this.texts.redraw(`${id}:${sub}`);
        break;
      case 'bridge':
        this.texts.redraw(`transition:bridge:${id}`, { text: node?.transitionToNext?.text, hidden: node?.transitionToNext?.textHidden === true });
        break;
      case 'data':
        if (node?.dataEvent?.enabled === false && this.data.currentNode === id) this.data.endNow();
        break;
      case 'pace':
        // (the work's rhythm follows at once; a pause, a data show or a way out starting later plays at the new pace)
        this.streaming.byId(id)?.refreshPace();
        this.transitions.refreshPace();
        break;
      case 'hints':
        // (the hints at the foot of the screen are read every frame; the word beside a thing is written when it changes)
        this.hud.relocalize();
        break;
      default:
        break;
    }
  }

  private notePace(node: string, what: string): void {
    if (this.paceLog.length >= 4000) this.paceLog.splice(0, 1000);
    this.paceLog.push({ t: Math.round(this.gameTime * 100) / 100, node, what });
  }

  /** Dev (console): just before a memory, its data show played at once (switched off or not). */
  previewData(id: string): void {
    if (!this.streaming.byId(id)?.cfg.dataEvent || this.phase === 'ending' || this.phase === 'ended') return;
    this.closeEditorForPreview();
    this.devJump(id);
    // (once the memory has been built around the player: a few frames, longer on a slow device)
    const started = performance.now();
    const play = (): void => {
      const node = this.streaming.byId(id);
      if (!node || this.phase !== 'playing') return;
      if (node.built) node.forceData();
      else if (performance.now() - started < 20000) window.setTimeout(play, 200);
    };
    window.setTimeout(play, 200);
  }

  /** Re-apply edited configuration to the running world. */
  applyConfigChange(scope: ConfigScope, nodeId?: string): void {
    const world = this.config.world;
    if (scope === 'audio' || scope === 'all') {
      this.audio.setConfig(this.config.audio);
      this.audioPrefetched.clear();
      if (scope === 'audio') return;
    }
    if (scope === 'statistics' || scope === 'all') this.data.setStatistics(this.config.statistics);
    if (scope === 'assets' || scope === 'all') {
      this.registry.setDefinitions(this.config.assets);
      clearAssetHeightCache();
    }
    if (scope === 'world' || scope === 'all') {
      this.player.settings = world.player;
      this.env.setBase(world.environment);
      this.applySettings();
      this.addWorldTexts();
      this.texts.skipBefore(this.player.s - 0.5);
      this.addEndTrigger();
    }
    if (scope === 'scenes' || scope === 'all' || scope === 'node') {
      this.transitions.setNodes(this.config.scenes.nodes);
      this.art.setNodes(this.config.scenes.nodes);
      this.ambient.clear();
    }
    if (scope === 'scenes' || scope === 'all') {
      this.streaming.setScenes(this.config.scenes);
      this.addSaveTriggers();
      this.completed.clear();
      for (const node of this.streaming.nodes) if (node.end < this.player.s) this.completed.add(node.id);
      const s = this.player.s;
      const x = this.player.x;
      const heading = this.player.heading.clone();
      const pitch = this.player.pitch;
      this.seatAt(s, Math.min(this.player.checkpointS, s));
      this.player.x = x;
      this.player.heading.copy(heading);
      this.player.pitch = pitch;
    } else if (scope === 'node' && nodeId) {
      this.streaming.rebuild(nodeId);
    } else if (scope === 'assets') {
      for (const node of this.streaming.nodes) if (node.built) this.streaming.rebuild(node.id);
    }
    if (scope !== 'statistics') this.rebuildRoad();
    this.bus.emit('config:changed', { scope: scope === 'scenes' ? 'all' : scope, nodeId });
  }

  async toggleEditor(): Promise<void> {
    if (this.phase === 'loading') return;
    if (this.editor) {
      this.editor.toggle();
      this.onEditorToggled();
      return;
    }
    if (this.editorLoading) return;
    this.editorLoading = true;
    try {
      const mod = await import('../editor/SceneEditor');
      this.editor = new mod.SceneEditor(this);
      this.editor.toggle();
      this.onEditorToggled();
    } catch (error) {
      console.error('Editor failed to load', error);
      this.hud.toast('编辑器加载失败', 2000);
    } finally {
      this.editorLoading = false;
    }
  }

  private onEditorToggled(): void {
    const active = this.editor?.active ?? false;
    this.player.devUnlocked = active;
    if (active) {
      this.releaseLock();
      if (this.phase === 'opening') this.skipOpening(true);
      // (the title card and the train step aside for the editor: the journey goes on from where it begins)
      if (this.phase === 'paused' && this.pausedFrom === 'prelude') this.phase = 'prelude';
      if (this.phase === 'prologue' || this.phase === 'prelude') this.skipIntro();
      if (this.phase === 'ready' || this.phase === 'paused') this.beginPlaying();
      this.releaseLock();
    } else {
      this.player.maxS = Math.max(this.player.maxS, this.player.s);
      this.player.checkpointS = Math.min(this.player.checkpointS, this.player.s);
    }
    // (an open journal moves aside for the console, and back)
    this.screens.journal.layout();
  }

  // ---- frame ----------------------------------------------------------------------

  private readonly frame = (): void => {
    // XR's callback timestamp is the predicted display time, not CPU start time.
    const frameStart = performance.now();
    const frameGap = (frameStart - this.lastTime) / 1000;
    const raw = Math.min(0.1, frameGap);
    this.lastTime = frameStart;
    try {
      const vrPresenting = this.vr?.isPresenting === true;
      this.update(raw * this.timeScale, raw);
      this.renderer.info.reset();

      // Anti-Black-Screen Minimal VR Test Scene (Section 04): direct MeshBasicMaterial stereo render
      if (this.vr?.inTestScene) {
        if (!vrPresenting) {
          this.camera.position.set(0, 1.6, 0.5);
          this.camera.up.set(0, 1, 0);
          this.camera.lookAt(0, 1.5, -3.5);
          this.camera.updateMatrixWorld();
        }
        const restoreFold = suspendWorldFold();
        try {
          this.vr.renderFrame(this.vr.testScene.scene, raw, false);
        } finally {
          restoreFold();
        }
        this.vr.reportRenderSuccess();
        this.input.endFrame();
        if (!document.hidden && frameGap < 2) this.trackPerformance(frameGap, performance.now() - frameStart);
        return;
      }

      // The scene's look of this frame (eras, memory effects) lies under the player's own filter; with
      // either on, or the memory being redrawn as line art, the frame is drawn offscreen and shown through them.
      this.filter.scene = sceneLook.take();
      this.filter.ink = inkLook.take();
      // (paused, the journal opens over the world as it is: no look of the memory, no line art, no grade, V15.3)
      this.filter.plain = this.phase === 'paused';
      if (this.filter.plain) this.filter.ink = null;
      // (under the full white of the end nothing of the world is seen, and nothing is drawn; paused under the open
      // journal the world stands still: drawn once, then left as it is until it moves or the window changes size)
      const still = !vrPresenting && this.phase === 'paused' && this.screens.journal.settled;
      const size = `${this.renderer.domElement.width}x${this.renderer.domElement.height}`;
      if ((vrPresenting || !this.finale.covered) && !(still && this.stillDrawn === size)) {
        this.stillDrawn = still ? size : '';
        // On the train the carriage is on screen, and the planet is drawn into the photograph in the hands.
        const train = this.prelude.active && this.prelude.showTrain;
        if (train && this.prelude.photoDirty) this.renderPhotograph();
        // Desktop post effects bind their own full frame. PICO handles them inside each eye.
        const filtered = vrPresenting ? false : this.filter.begin(this.renderer);
        if (train) {
          if (vrPresenting) this.vr.renderFrame(this.prelude.train.scene, raw);
          else this.renderer.render(this.prelude.train.scene, this.prelude.train.camera);
        } else {
          if (vrPresenting) this.handScene.visible = !this.vr.safeFallback && this.phase !== 'ready' && this.phase !== 'opening';
          if (vrPresenting) this.vr.renderFrame(this.scene, raw);
          else this.renderer.render(this.scene, this.camera);
          if (!vrPresenting) {
            if (this.data.playing) this.filter.protect(this.renderer, this.scene, this.camera, this.data.group);
            if (this.phase !== 'ready' && this.phase !== 'opening' && this.handVisible()) {
              // The desktop prop layer reserves a sliver of the depth range.
              this.renderer.autoClear = false;
              const layered = this.filter.beginHand(this.renderer);
              const gl = this.renderer.getContext();
              const unbend = suspendWorldFold();
              if (!layered) gl.depthRange(0, 0.0005);
              try {
                this.renderer.render(this.handScene, this.camera);
              } finally {
                unbend();
                if (!layered) gl.depthRange(0, 1);
                this.renderer.autoClear = true;
              }
            }
          }
        }
        if (filtered) this.filter.end(this.renderer, raw, train ? this.prelude.train.camera : this.camera);
        if (vrPresenting) this.vr.reportRenderSuccess();
      }
    } catch (error) {
      console.error('[frame]', error);
      this.vr?.reportRenderError(error);
    }
    this.input.endFrame();
    if (!document.hidden && frameGap < 2) this.trackPerformance(frameGap, performance.now() - frameStart);
  };

  /** Draw nearby props with both eyes in the world pass during WebXR. */
  setVRHandRendering(active: boolean): void {
    if (active) this.scene.add(this.handScene);
    else this.handScene.removeFromParent();
    this.handScene.visible = true;
    this.handHemi.visible = !active;
    this.handSun.visible = !active;
  }

  private handVisible(): boolean {
    for (const child of this.handScene.children) {
      if (child.visible && !(child as THREE.Light).isLight && child.children.length > 0) return true;
    }
    return false;
  }

  /**
   * The prelude this frame: start it once its carriage has loaded (the black waits up to 10 s, then the journey
   * begins without it), run it, and let the countryside's wind die away after the landing.
   */
  private updatePrelude(step: number, realDt: number): void {
    const pending = this.preludePending;
    if (pending && this.phase === 'prelude') {
      this.preludeWait += realDt;
      if (this.prelude.ready) {
        this.preludePending = null;
        if (!this.prelude.start(pending)) this.landWithoutPrelude(pending);
      } else if (this.preludeWait > 10) {
        this.landWithoutPrelude(pending);
      }
    }
    if (this.prelude.active) {
      this.prelude.paused = this.phase === 'paused';
      this.prelude.setGyro(this.controls.gyro.offset.yaw, this.controls.gyro.offset.pitch);
      this.prelude.update(step);
      // Backing down the road, the world around the view is drawn as if the player stood under it; once the view has
      // backed past the journey's first line, it writes itself in on the road ahead.
      const roadS = this.prelude.roadS;
      if (roadS !== null) {
        this.player.s = roadS;
        this.player.x = this.prelude.roadX;
        this.player.refreshPose();
        if (roadS < this.arrivalS - 1) this.texts.triggerEvent('world', 'arrive');
      }
    }
    if (this.windTail > 0) this.windTail = Math.max(0, this.windTail - realDt / 7);
    // The breeze in the photograph moves the yard's washing and crowns, and dies down a while after the landing.
    WIND.prelude = this.prelude.active ? this.prelude.breeze : 0.2 * this.windTail;
  }

  /** The planet drawn from the photograph's camera into the photograph (the texts and the hands' props stay out). */
  private renderPhotograph(): void {
    const texts = this.texts.group.visible;
    const prevXr = this.renderer.xr.enabled;
    const previousTarget = this.renderer.getRenderTarget();
    const showHand = this.handScene.visible;
    const photoCamera = this.vr?.isPresenting ? this.vrPreludeCam : this.camera;
    this.texts.group.visible = false;
    this.handScene.visible = false;
    // Temporarily disable XR stereo mode when rendering to an offscreen RenderTarget so the XR framebuffer is untouched!
    this.renderer.xr.enabled = false;
    try {
      this.renderer.setRenderTarget(this.prelude.photo.target);
      this.renderer.render(this.scene, photoCamera);
    } finally {
      this.renderer.setRenderTarget(previousTarget);
      this.renderer.xr.enabled = prevXr;
      this.texts.group.visible = texts;
      this.handScene.visible = showHand;
    }
    this.prelude.photoDirty = false;
  }

  private update(dt: number, realDt: number): void {
    this.frameDt = realDt;
    const playing = this.phase === 'playing';
    const paused = this.phase === 'paused';
    const step = paused ? 0 : dt;
    this.clock += realDt;
    this.gameTime += step;

    const vrPresenting = this.vr?.isPresenting === true;
    const vrMove = this.vr ? this.vr.update(step, realDt) : { moveForward: 0, moveStrafe: 0, moveRun: false };
    if (this.vr?.inTestScene) return;

    // The menu in space and the flights to and from it hold the camera; in VR we never overwrite HMD camera pose directly.
    if (this.menuView.active && !vrPresenting) this.menuView.update(dt, this.camera);
    // (the planet turned in the menu: the stars keep still behind it)
    if (this.menuView.active) this.env.starTurn.copy(this.menuView.turn);
    else this.env.starTurn.identity();
    this.updateMenuCursor();
    // (继续旅程: the black comes down over the planet drawing away, as the title card's does for a new journey)
    if (this.phase === 'opening' && this.menuView.flying) this.hud.setFade(smoothstep(MENU_BLACK_FROM, 1, this.menuView.flightK), 0);
    if (this.phase === 'opening' && this.introLeft > 0 && !this.menuView.flying) {
      this.introLeft -= dt;
      if (this.introLeft <= 0) this.onOpeningDone();
    }
    this.prologue.update(dt);
    this.updatePrelude(step, realDt);
    // (no pointer over the black card, the white and the credits: it comes back with the way back)
    this.root.classList.toggle('film-running', this.prologue.active || (this.phase === 'ending' && this.finale.active));
    // The end: with a finale the carriage rides out until the white has covered it, then only the credits move.
    const covered = this.finale.covered;
    const endCam = vrPresenting ? this.vrEndingCam : this.camera;
    if (this.phase === 'ending' && this.finale.active) {
      if (!covered) this.ending.update(step, endCam);
      if (!this.finale.update(step)) this.completeJourney();
    } else if (this.phase === 'ending') {
      if (!this.ending.update(step, endCam)) this.completeJourney();
    } else if (this.phase === 'ended' && !this.finale.active) {
      this.ending.idle(step, endCam);
    }

    const editorCamera = this.editor?.active && this.editor.ownsCamera;
    // The input of the frame, together: the walking intent (keys, the stick), the swipes, the phone's motion (held
    // still while a finger works something).
    const touchMode = this.controls.touchMode;
    const walking = playing && this.player.enabled && !(this.editor?.active ?? false);
    const tuning = touchMode ? UnifiedInputController.gyroTuning(this.settings.lookMode, this.gyroTuning()) : null;
    this.controls.update(realDt, walking, tuning, this.touch.acting || this.interaction.grabbing);
    const swipe = this.controls.takeLook();
    if (!walking && this.controls.joystick.active) this.controls.joystick.release();
    if (playing && !editorCamera) {
      this.player.maxAllowedS = Math.min(this.streaming.maxAllowedS(this.player.s), this.data.holdS);
      const blocker = this.streaming.blockingNode(this.player.s);
      const here = this.streaming.nodeAt(this.player.s);
      const roaming = here?.cfg.roam && here.state !== 'passed' ? here : null;
      // (inside an unfinished memory the way back opens only as far as what is still to be done there)
      this.player.roamFloor = blocker && this.player.s >= blocker.start ? blocker.reachBackS() : roaming ? roaming.start : null;
      if (swipe.dx !== 0 || swipe.dy !== 0) {
        // a swipe across the screen's short side turns the view about 70° (at the default sensitivity)
        const k = (this.settings.touchSensitivity * 1.25) / Math.max(320, this.shortSide);
        this.player.lookBy(-swipe.dx * k, -swipe.dy * k * (this.settings.invertY ? -1 : 1));
      }
      this.player.viewYaw = vrPresenting ? 0 : this.controls.gyro.offset.yaw;
      this.player.viewPitch = vrPresenting ? 0 : this.controls.gyro.offset.pitch;
      this.player.bobScale = vrPresenting ? 0 : (this.settings.cameraMotion ? 1 : 0);
      const moveIntent = vrPresenting
        ? { forward: vrMove.moveForward, strafe: vrMove.moveStrafe, run: vrMove.moveRun }
        : this.controls.move;
      this.player.update(step, moveIntent, true);
      // (the stick pulled back: the road only goes on, the game says so as for a step back with the keys)
      if (!vrPresenting && this.controls.pullBack > 0.35 && this.clock - this.pullBackTold > 4) {
        this.pullBackTold = this.clock;
        this.onBlocked('backtrack');
      }
      if (vrPresenting) this.vr.syncRigPose();
      else this.player.applyCamera(this.camera);
      this.triggers.update(this.player.s, this.player.x, step);
      this.movedSinceStart = Math.max(this.movedSinceStart, this.player.s - this.walkedStartS);
    } else if (this.menuView.active) {
      if (vrPresenting) this.vr.syncRigPose();
    } else if (this.phase === 'ready' || this.phase === 'prologue' || (this.phase === 'ended' && !this.ending.active)) {
      if (vrPresenting) this.vr.syncRigPose();
      else this.player.applyCamera(this.camera);
    } else if (this.phase === 'prelude' && !this.prelude.active) {
      if (vrPresenting) this.vr.syncRigPose();
      else this.player.applyCamera(this.camera);
    }
    this.camera.updateMatrixWorld();

    if (covered) {
      // The world rests under the white: only sound, music and the editor go on.
      this.updateAudio(realDt);
      this.updateMusic(realDt);
      this.editor?.update(realDt);
      this.updateHud();
      return;
    }
    this.streaming.update(step, this.player.s);
    this.updateFold(step, this.menuView?.active === true);
    this.figures.update(step, this.camera);
    this.transitions.update(this.player.s);
    this.data.update(step);
    if (this.data.playing !== this.dataWasPlaying) {
      if (this.data.playing) this.dataNode = this.data.currentNode ?? '';
      this.notePace(this.dataNode, this.data.playing ? 'data:start' : 'data:end');
      this.dataWasPlaying = this.data.playing;
    }
    // (a caption left up to be read gives way once the player is inside the next memory, with its own guidance)
    if (this.data.captionLingering) {
      const inside = this.streaming.nodeAt(this.player.s);
      if (inside && inside.id !== this.data.captionNode) this.data.dropCaption();
    }
    if (playing && !vrPresenting) {
      // (on a touch screen the pointer is the finger working something, and there is none while no finger is down)
      const aim = touchMode ? this.touch.aim : null;
      const ndcX = touchMode ? aim?.x ?? 0 : this.input.pointerLocked ? 0 : this.input.mouse.ndcX;
      const ndcY = touchMode ? aim?.y ?? 0 : this.input.pointerLocked ? 0 : this.input.mouse.ndcY;
      // Without pointer lock a carried object cannot turn the view with the mouse: holding it at an edge of the
      // screen turns the view that way (the key from the dormitory door to the warden's window), up and down too.
      if (!this.input.pointerLocked && this.interaction.carrying && !editorCamera && (!touchMode || aim)) {
        const ex = Math.max(0, Math.abs(ndcX) - 0.82) / 0.16;
        const ey = Math.max(0, Math.abs(ndcY) - 0.82) / 0.16;
        if (ex > 0 || ey > 0) this.player.turn(-Math.sign(ndcX) * Math.min(1, ex) * 1.5 * step, Math.sign(ndcY) * Math.min(1, ey) * 0.9 * step);
      }
      this.interaction.update(ndcX, ndcY, this.input.pointerLocked, !touchMode || aim !== null);
      // Q / E work the same props as the wheel (E forward / clockwise, Q back).
      const q = this.input.isDown('KeyQ');
      const e = this.input.isDown('KeyE');
      if (q !== e && !editorCamera && step > 0) this.interaction.nudge((e ? 1 : -1) * 3.5 * step);
    }
    // (the road's lines wait under the title card, on the train and while its first line is read at the start)
    if (this.arrivalLine && playing && this.walkedOn && this.clock - this.landedAt < 30) this.texts.fade(this.arrivalLine);
    this.texts.linesOn = this.config.world.display?.texts !== false;
    this.texts.update(step, this.camera, this.roadLinesWait ? -1e9 : this.player.s);
    this.steam.update(step);
    this.sparks.update(step);
    const roamLimit = this.player.roamFloor !== null ? this.player.roamFloor - 6 : Infinity;
    // At the end every metre walked comes back: the road is whole again (and from space at the start, all of it shows).
    const back = this.foldCurrent > 0.02 && !this.ending.active ? smoothstep(0.05, 0.45, this.foldCurrent) : 0;
    if (this.prelude.active || this.preludePending) this.road.setFadeS(-10);
    else if (this.foldCurrent > 0.02 && !this.ending.active) {
      // The world turned inside out: the whole road shows again, the way already walked lit up to here.
      const fade = Math.max(-10, Math.min(this.player.maxS - 18, roamLimit), this.player.checkpointS - 6);
      this.road.setFadeS(fade + (-10 - fade) * back);
      this.road.setLife(this.player.s, back * 1.2);
      this.roadLit = true;
    } else if (!this.ending.active) {
      this.road.setFadeS(Math.max(-10, Math.min(this.player.maxS - 18, roamLimit), this.player.checkpointS - 6));
      if (this.roadLit) {
        this.road.setLife(0, 0);
        this.roadLit = false;
      }
    }
    // On the road the way ahead is laid only so far (a branch road's return, the turns to come); from space, all of
    // it; while the world is turned inside out it is laid on to the end (and the branch roads' decks show with it).
    const onRoad = (playing || paused) && !this.ending.active && !this.prelude.active && !this.preludePending && !editorCamera;
    let ahead = this.player.maxS + ROAD_AHEAD;
    // (at a fork the road past the branch is laid from the junction on: the main road goes on to the next memory)
    for (const d of this.forks) if (this.player.maxS > d.s0 - ROAD_AHEAD && this.player.maxS < d.s1) ahead = Math.max(ahead, d.s1 + 40);
    this.road.setAheadS(onRoad ? ahead + (this.path.length + 10 - ahead) * back : 1e9);
    this.deck.update(this.player.s, this.ending.active || !onRoad || back > 0.3);
    this.updateJunctionBarriers(step, onRoad && back < 0.3);
    this.updateTour(step);
    this.road.update(step);
    this.updateEnvironment(step);
    this.updateAudio(realDt);
    this.updateMusic(realDt);
    this.editor?.update(realDt);
    if (!vrPresenting) this.updateGuide(step);
    this.updateHud();

    if (playing) {
      this.saveTimer += dt;
      if (this.saveTimer > 8) {
        this.saveTimer = 0;
        this.persist('checkpoint');
      }
    }
  }

  private updateEnvironment(dt: number): void {
    const world = this.config.world;
    const menu = this.menuView?.active === true;
    let atmosphere = 1;
    if (menu) atmosphere = this.menuView.atmosphere;
    else if (this.phase === 'loading') atmosphere = 0;
    else if (this.ending.active) atmosphere = this.ending.atmosphere;
    this.env.atmosphere = atmosphere;
    // Seen from the menu in space the planet is lit as the menu's view turns (its sun given back once it is left).
    if (menu) {
      this.env.sunOverride = this.menuView.sun;
      this.env.sunOverrideWeight = 1 - atmosphere;
      this.menuLit = true;
    } else if (this.menuLit) {
      this.menuLit = false;
      if (!this.ending.active) {
        this.env.sunOverride = null;
        this.env.sunOverrideWeight = 0;
      }
    }
    const s = this.player.s;
    const frame = this.path.localFrame(s, this.player.x, 0);
    const focus = menu ? frame.pos : this.player.position;
    const sun = this.sunFrame(s, frame);
    this.env.update(dt, this.camera, focus, frame.up, sun.tangent, sun.right);
    this.updateDevelopment(dt);
    this.applyEraLook(s);
    keepEraLight();
    // The chapter's mood over the era's look (only inside the atmosphere: the flights from and back to space keep
    // theirs; and the opening's train carriage stays as it was).
    const train = this.prelude?.active && this.prelude.showTrain;
    this.emotion.update(dt, s, atmosphere > 0.6 && !menu && this.phase !== 'loading' && !train);
    this.filter.emotion = this.emotion.grade;
    this.art.update(dt, this.path, s, this.player.x, frame, this.env);
    // The air of the memories around the player, faded out while the menu's view and the ending fly the camera away.
    const blend = this.transitions.path.blendAt(s);
    const airLayers: Array<[SceneConfig | null, number]> = blend.a === blend.b ? [[blend.a, 1]] : [[blend.a, 1 - blend.t], [blend.b, blend.t]];
    const air = this.phase === 'loading' || menu ? 0 : this.ending.active ? this.ending.atmosphere * this.ending.atmosphere : this.prelude?.active ? atmosphere : 1;
    this.ambient.update(dt, airLayers, air, this.camera, frame, this.env, this.path.radius);
    this.camera.getWorldPosition(_camWorld);
    this.planet.update(dt, 1 - atmosphere, _camWorld);
    // (the far skylines fade into the chapter's air too)
    _hazeColor.copy(this.env.current.skyHorizon).lerp(this.env.current.fogColor, 0.35).lerp(ART.uEmoFogColor.value, ART.uEmoFogAmount.value * 0.6);
    // (the painted skylines would bend into the sky with the world: they draw back while it is bent)
    this.horizon.update(dt, this.camera, this.horizonProfile(), _hazeColor, Math.max(1 - atmosphere, this.foldCurrent * 4));

    // Hand overlay lights follow the world's.
    this.handHemi.color.copy(this.env.hemi.color);
    this.handHemi.groundColor.copy(this.env.hemi.groundColor);
    this.handHemi.intensity = this.env.hemi.intensity;
    this.handSun.color.copy(this.env.sun.color);
    this.handSun.intensity = this.env.sun.intensity * 0.9;
    this.handSun.position.copy(_camWorld).addScaledVector(this.env.sunDirection, 6);
    this.handSun.target.position.copy(_camWorld);
    this.handSun.target.updateMatrixWorld();

    let fovOffset = 0;
    let memory = 0;
    let reveal = 0;
    let rise = 0;
    for (const node of this.streaming.nodes) {
      if (!node.built) continue;
      fovOffset += node.fovOffset;
      memory = Math.max(memory, node.progress);
      // The pause after a memory: the view stays at the character's own eyes unless a node (or the world tuning)
      // asks it to lift and widen a little.
      const r = node.revealWeight;
      if (r > reveal) {
        reveal = r;
        rise = node.cfg.reveal?.rise ?? world.tuning.revealRise ?? 0;
        fovOffset += r * (node.cfg.reveal?.fov ?? world.tuning.revealFov ?? 0);
      }
    }
    // Never up into a roof: under a gateway or a low crown of leaves the view stays at eye height.
    const eye = world.player.eyeHeight;
    const here = reveal > 0.001 ? this.streaming.nodeAt(this.player.s) : null;
    const covered = here?.overheadAt(this.player.s, this.player.x, eye, eye + rise + 0.35) ?? false;
    const vrActive = this.vr?.isPresenting === true;
    this.liftCurrent = damp(this.liftCurrent, covered || vrActive ? 0 : reveal * rise, 7, dt || 0.016);
    this.player.eyeLift = vrActive ? 0 : this.liftCurrent;
    this.player.speedLimit = 1 - 0.55 * reveal;
    this.hud.setLetterbox(!vrActive && reveal > 0.02 && this.phase === 'playing');
    // Stepping into a memory warms and brightens the picture a little; it cools back as the memory winds back to
    // the present (after its data). Gentle, and scaled by the player's effects setting.
    sceneLook.add(MEMORY_LOOK, smoothstep(0.05, 0.9, memory));
    // A light focus while working an object: the view narrows a little toward it.
    const working = this.phase === 'playing' && this.interaction ? (this.interaction.grabbing ? 1 : this.interaction.isTargetHovered ? 0.4 : 0) : 0;
    this.focusCurrent = damp(this.focusCurrent, working, 4, dt || 0.016);
    if (vrActive) {
      // Never override WebXR camera FOV / projection matrix while presenting!
    } else if (this.prelude?.active) {
      // The prelude sets the lens itself (the photograph's, then the flight's down to the game's own).
      this.fovCurrent = this.camera.fov;
    } else if (menu) {
      // The menu's view sets its long lens itself, and lands on the eyes' own (eased on from there).
      this.fovCurrent = world.player.fov + this.settings.fovOffset;
    } else {
      const targetFov = world.player.fov + this.settings.fovOffset + fovOffset - this.focusCurrent * 2.4;
      this.fovCurrent = damp(this.fovCurrent, targetFov, 3, dt || 0.016);
      // (held upright the lens widens at once with the screen's shape, not eased like the memories' own changes)
      const fov = portraitFov(this.fovCurrent, this.camera.aspect);
      if (Math.abs(this.camera.fov - fov) > 0.01) {
        this.camera.fov = fov;
        this.camera.updateProjectionMatrix();
      }
    }
    this.audio.setMemoryLevel(memory);
  }

  /**
   * The year the journey has reached at road position `s`: a memory's own year; across an interlude its years go by as
   * it is walked; in the gap before a memory, from the last one's year to its own. It never goes back (V15: the green
   * train's 1996–1998 come after the plank bridge's, a ride of 1998 through the years before it).
   */
  journeyYearAt(s: number): number {
    let prev: SceneConfig | null = null;
    let reached = -Infinity;
    for (const n of this.sortedNodes()) {
      const [a, b] = n.pathRange;
      if (s < a) {
        if (!prev) return n.year;
        const from = prev.yearEnd ?? prev.year;
        return Math.max(reached, from + (n.year - from) * smoothstep(prev.pathRange[1], a, s));
      }
      if (s <= b) return Math.max(reached, n.year + ((n.yearEnd ?? n.year) - n.year) * clamp((s - a) / Math.max(1, b - a), 0, 1));
      prev = n;
      reached = Math.max(reached, n.yearEnd ?? n.year);
    }
    return prev ? Math.max(reached, prev.yearEnd ?? prev.year) : 1986;
  }

  private sortedCache: { from: readonly SceneConfig[]; sorted: SceneConfig[] } | null = null;
  private sortedNodes(): SceneConfig[] {
    const nodes = this.config.scenes.nodes;
    if (this.sortedCache?.from !== nodes) this.sortedCache = { from: nodes, sorted: [...nodes].sort((p, q) => p.pathRange[0] - q.pathRange[0]) };
    return this.sortedCache.sorted;
  }

  /** The planet's growth as seen now: the journey's year, the saved one from the menu in space, all of it at the end. */
  private updateDevelopment(dt: number): void {
    const year = this.ending?.active || this.phase === 'ending' || this.phase === 'ended' ? 2026
      : this.menuView?.active ? this.menuYear : this.journeyYearAt(this.player.s);
    // (a jump in the years — a journey continued, a jump in the console — stands at once; walking on, it rises)
    this.development.update(dt, year, this.devYearLast < 0 || Math.abs(year - this.devYearLast) > 1.6);
    this.devYearLast = year;
    // the memories in miniature, while the eye is in space (each one's pieces left out while it stands built)
    this.builtNow.clear();
    for (const node of this.streaming.nodes) if (node.built) this.builtNow.add(node.id);
    this.miniature.update(dt, this.camera.getWorldPosition(_camWorld), (id) => this.builtNow.has(id));
  }

  private readonly builtNow = new Set<string>();

  /**
   * The world turned inside out (a memory's `fold`, see world/WorldFold): the bend of this frame about the player's
   * feet, eased; the view lifts toward the risen world as the memory asks. While bent, nothing is culled by the view
   * (the far side of the planet comes into it from below the horizon).
   */
  private updateFold(dt: number, menu: boolean): void {
    const fold = foldLook.take();
    const vrActive = this.vr?.isPresenting === true;
    const allowed = !menu && !this.ending.active && (this.phase === 'playing' || this.phase === 'paused');
    const target = (vrActive ? null : this.foldPreview) ?? (allowed ? fold.amount : 0);
    const step = dt || 0.016;
    this.foldCurrent = damp(this.foldCurrent, target, 2.2, step);
    if (target === 0 && this.foldCurrent < 0.002) this.foldCurrent = 0;
    // Anchor both eyes' geometry to the same point on the road as the headset moves.
    if (vrActive) this.path.localToWorld(this.player.s, this.player.x, 0, _foldUp);
    else this.camera.getWorldPosition(_foldUp);
    setWorldFold(_foldUp.normalize(), this.foldCurrent, this.path.radius);
    this.player.pitchBias = damp(this.player.pitchBias, !vrActive && target > 0 ? fold.lookUp : 0, 1.4, step);
    const bent = smoothstep(0, 0.12, this.foldCurrent);
    if (bent > 0 || this.foldNear) {
      this.foldNear = bent > 0;
      const near = CAMERA_NEAR + (FOLD_NEAR - CAMERA_NEAR) * bent;
      if (!vrActive && Math.abs(this.camera.near - near) > 1e-4) {
        this.camera.near = near;
        this.camera.updateProjectionMatrix();
      }
      const road = this.road.mesh.material;
      road.polygonOffset = bent > 0;
      road.polygonOffsetFactor = -2 * bent;
      road.polygonOffsetUnits = -40 * bent;
    }
    const on = this.foldCurrent > 0;
    if (!on && !this.foldCull) return;
    this.foldCullTimer -= step;
    if (on && this.foldCull && this.foldCullTimer > 0) return;
    this.foldCullTimer = 0.5;
    this.foldCull = on;
    this.scene.traverse((o) => {
      if (on) {
        if (o.frustumCulled) {
          o.userData.foldUnculled = true;
          o.frustumCulled = false;
        }
      } else if (o.userData.foldUnculled) {
        o.frustumCulled = true;
        delete o.userData.foldUnculled;
      }
    });
  }

  /**
   * The bearing the sun is measured from: the road ahead, except on a branch road (支线), whose loop would swing the
   * sun and every shadow round with it: there the road's bearing where the branch left it (eased in over its ends).
   */
  private sunFrame(s: number, frame: PathFrame): { tangent: THREE.Vector3; right: THREE.Vector3 } {
    const d = this.path.detourAt(s);
    if (!d) return frame;
    const k = smoothstep(0, 6, Math.min(s - d.s0, d.s1 - s));
    this.path.frameAt(d.s0, this.sunBase);
    _sunT.copy(this.sunBase.tangent).addScaledVector(frame.up, -this.sunBase.tangent.dot(frame.up)).normalize();
    _sunT.lerp(frame.tangent, 1 - k).normalize();
    _sunR.crossVectors(_sunT, frame.up).normalize();
    return { tangent: _sunT, right: _sunR };
  }

  /**
   * The picture look of the era the player walks through (screen grade and lens, toon light of the props),
   * crossfaded across the gap between two nodes like the atmosphere.
   */
  private applyEraLook(s: number): void {
    const base = this.toonBase;
    ART.uToonShadowTint.value.copy(base.shadowTint);
    ART.uToonLevels.value.copy(base.levels);
    ART.uToonBrush.value = base.brush;
    ART.uToonRim.value = base.rim;
    ART.uArtRoadEdge.value.copy(base.roadEdge);
    ART.uToonMapBias.value = base.mapBias;
    ART.uToonEdges.value.copy(base.edges);
    const { a, b, t } = this.transitions.path.blendAt(s);
    const layers: Array<[SceneConfig | null, number]> = a === b ? [[a, 1]] : [[a, 1 - t], [b, t]];
    for (const [node, w] of layers) {
      const look = node?.look;
      if (!look || w <= 0.001) continue;
      sceneLook.add(look.screen, w, false);
      const toon = look.toon;
      if (!toon) continue;
      if (toon.shadowTint) ART.uToonShadowTint.value.lerp(this.toonColor.set(toon.shadowTint), w);
      if (toon.levels) ART.uToonLevels.value.lerp(this.toonLevels.set(toon.levels[0] ?? 0.32, toon.levels[1] ?? 0.64, toon.levels[2] ?? 1), w);
      if (toon.brush !== undefined) ART.uToonBrush.value = lerp(ART.uToonBrush.value, toon.brush, w);
      if (toon.rim !== undefined) ART.uToonRim.value = lerp(ART.uToonRim.value, toon.rim, w);
      if (toon.roadEdge) ART.uArtRoadEdge.value.lerp(this.toonColor.set(toon.roadEdge), w);
      if (toon.mapBias !== undefined) ART.uToonMapBias.value = lerp(ART.uToonMapBias.value, toon.mapBias, w);
      if (toon.edges) ART.uToonEdges.value.lerp(this.toonLevels.set(toon.edges[0] ?? 0.47, toon.edges[1] ?? 0.66, toon.edges[2] ?? 0.05), w);
    }
  }

  /** Footstep surface: the road style under the player. */
  private surfaceAt(s: number): StepSurface {
    const style = this.transitions?.path.roadStyle(this.config.world, s);
    if (!style) return 'cement';
    return (ROAD_STYLES[style.t < 0.5 ? style.a : style.b] ?? 'cement') as StepSurface;
  }

  /**
   * Sound of the frame: the recorded beds of the memories around the player (crossfaded across the gaps like
   * the sky, quiet while the opening and the ending fly the camera away), every built memory's layers and 3D
   * sources at its progress, the listener at the camera.
   */
  private updateAudio(dt: number): void {
    const s = this.player.s;
    // A memory's pace may quiet its sound after the work: at once (a climax), or slowly (looking back). It stays
    // with the memory until the player is well out of it; it falls fast and comes back gently.
    const here = this.phase === 'playing' || this.phase === 'paused' ? this.streaming.nodeAt(s) : null;
    if (here) this.paceNode = here;
    else if (this.paceNode && (s > this.paceNode.end + 10 || s < this.paceNode.start)) this.paceNode = null;
    // (the end has its own sound: the boarding, the white, the credits)
    const own = this.paceNode?.built && !this.ending.active && !this.finale.active ? this.paceNode : null;
    const sound = own ? own.soundLevel() : 1;
    const music = own ? own.soundLevel(true) : 1;
    this.paceSound = damp(this.paceSound, sound, sound < this.paceSound ? 14 : 2.5, dt);
    this.paceMusic = damp(this.paceMusic, music, music < this.paceMusic ? 14 : 2.5, dt);
    const blend = this.transitions.path.blendAt(s);
    this.audio.setNodeMix(blend.a === blend.b ? [[blend.a, 1]] : [[blend.a, 1 - blend.t], [blend.b, blend.t]]);
    let air = this.phase === 'loading' ? 0 : this.menuView?.active ? this.menuView.atmosphere : this.ending.active ? this.ending.atmosphere : 1;
    if (this.prologue.active) air = this.prologue.air;
    // Before and on the train the yard is only heard through the photograph: the title card fades up the carriage.
    const ahead = this.preludeAhead;
    if (ahead) air = this.prelude.active ? this.prelude.worldSound : 0;
    if (this.finale.active) air *= this.finale.air;
    this.audio.setAtmosphere(air * this.paceSound);
    const train = this.finale.active ? this.config.world.end.finale?.trainBed : undefined;
    this.audio.setExtraBed(train ? train.sample : null, this.finale.trainLevel);
    // (the carriage's rattle comes up with the picture as the title card's black lifts)
    const lift = this.prologue.active ? this.prologue.air : 1;
    this.audio.setMomentBed(PRELUDE_TRAIN, ahead ? (this.prelude.active ? this.prelude.trainSound : 0.85) * lift : 0);
    this.audio.setMomentBed(PRELUDE_WIND, this.prelude.active ? this.prelude.windSound : 0.42 * this.windTail * this.windTail);
    for (const node of this.streaming.nodes) {
      // Recordings of the memories ahead are fetched before the player gets there.
      if (!this.audioPrefetched.has(node.id) && s > node.start - 70 && s < node.end + 20) {
        this.audioPrefetched.add(node.id);
        this.audio.prefetch(this.audio.nodeSamples(node.cfg));
      }
      if (!node.built) continue;
      this.audio.updateNode(node.id, node.progress, node.presence() * (node === this.paceNode ? this.paceSound : 1), (ls, x, h, out) => this.path.localToWorld(node.start + ls, x, h, out), node.peak);
    }
    this.audio.sweepNodes();
    this.audio.update(dt, this.camera);
  }

  /**
   * Background music follows the road like the ambiences: each node's track,
   * crossfaded across the gaps between nodes. The main menu in space (and the
   * flights to and from it) plays the menu track; pausing ducks it; a node may
   * go quiet once complete.
   */
  private updateMusic(dt: number): void {
    const ctx = this.audio.context;
    const out = this.audio.output;
    if (ctx && out) this.music.attach(ctx, out);
    const world = this.config.world;
    const menu = world.music?.menu;
    const endTrack = world.end.ending.music ?? menu;
    let mix: Record<string, number>;
    if (this.phase === 'opening' || this.phase === 'loading' || (this.phase === 'ready' && (!this.sessionActive || this.menuView.active))) {
      mix = menu ? { [menu]: 1 } : {};
    } else if (this.preludeAhead) {
      // Under the title card and on the train the menu's track plays on, softly; as the photograph comes alive it
      // gives way to the music of the place where the journey begins (the player stands there already).
      const own = this.transitions.path.musicWeights(this.player.s);
      const k = this.prelude.active ? this.prelude.musicMemory : 0;
      mix = {};
      if (menu) mix[menu] = Object.keys(own).length > 0 ? 1 - k : 1;
      for (const [track, w] of Object.entries(own)) mix[track] = (mix[track] ?? 0) + w * k;
    } else if (this.finale.active) {
      // The end music comes in under the credits, not before (the white is quiet).
      mix = this.finale.musicOn && endTrack ? { [endTrack]: 1 } : {};
    } else if (this.ending.active) {
      mix = endTrack ? { [endTrack]: 1 } : {};
    } else {
      const s = this.player.s;
      mix = this.transitions.path.musicWeights(s);
      const node = this.streaming.nodeAt(s);
      if (node && node.cfg.musicComplete !== undefined && (node.state === 'complete' || node.state === 'passed')) {
        // e.g. 2020: when the meeting ends every screen goes dark and the room is quiet.
        mix = node.cfg.musicComplete ? { [node.cfg.musicComplete]: 1 } : {};
      }
      // The next memory's track starts buffering before the player gets there.
      for (const n of this.streaming.nodes) {
        if (n.cfg.music && s > n.start - 60 && s < n.start) this.music.prefetch(n.cfg.music);
      }
    }
    this.music.setMix(mix);
    let duck = this.phase === 'paused' ? 0.4 : this.phase === 'ready' && this.sessionActive && !this.menuView.active ? 0.5 : 1;
    // Under the line on black the music all but rests, and comes back as the road shows through.
    if (this.prologue.active) duck = 0.15 + 0.85 * this.prologue.air * this.prologue.air;
    if (this.prelude.active) duck = Math.min(duck, this.prelude.musicDuck * (this.prologue.active ? 0.5 + 0.5 * this.prologue.air : 1));
    else if (this.preludePending) duck = 0.15;
    if (this.finale.active) duck = this.finale.musicLevel;
    this.music.setDuck(duck);
    this.music.setHush(this.finale.active || this.ending.active ? 1 : this.paceMusic);
    this.music.update(dt);
  }

  private updateHud(): void {
    if (this.vr?.isPresenting) {
      if (this.phase === 'playing' || this.phase === 'paused') this.updateHourglass(this.streaming.nodeAt(this.player.s), null);
      else this.hud.hourglass.hide();
      this.hud.hourglass.update(this.frameDt);
      return;
    }
    const locked = this.input.pointerLocked;
    this.updateTouchHud();
    if (this.phase === 'prelude' && this.prelude.active) {
      // On the train only the guide speaks: how to look about, take the envelope, draw the photograph out.
      this.hud.setCrosshair(locked ? this.prelude.crosshair : 'hidden');
      this.hud.hourglass.hide();
      this.hud.hourglass.update(this.frameDt);
      this.hud.setHint(this.guide.tip);
      this.hud.setTag(this.guide.tag);
      this.hud.setGesture(null);
      if (!locked) this.renderer.domElement.style.cursor = this.prelude.cursor;
      return;
    }
    if (this.phase !== 'playing') {
      this.hud.setCrosshair('hidden');
      if (this.phase !== 'paused') this.hud.hourglass.hide();
      else this.updateHourglass(this.streaming.nodeAt(this.player.s), null);
      this.hud.hourglass.update(this.frameDt);
      this.hud.setHint(null);
      this.hud.setTag(null);
      return;
    }
    const grabbing = this.interaction.grabbing;
    const target = this.interaction.isTargetHovered;
    // A hand-held prop can never sit under the crosshair: show how to work it right beside it instead.
    const gesture = this.data.playing ? null : this.handGesture();
    this.hud.setGesture(gesture);
    // (the crosshair stays for things in the world: a prompt beside them does not take the aim away, V18)
    this.hud.setCrosshair(locked && !(gesture && this.interaction.handActive) ? (grabbing ? 'grab' : target ? 'target' : 'dot') : 'hidden');
    if (!locked) this.renderer.domElement.style.cursor = grabbing ? 'grabbing' : target ? 'pointer' : this.dragLook ? 'grabbing' : 'grab';

    let hint: string | null = null;
    let counter: string | null = null;
    const node = this.streaming.nodeAt(this.player.s);
    const label = tr(node?.cfg.interaction?.counterLabel ?? t('回忆'));
    const share = (k: number) => `${label} ${t('{value}%', { value: Math.round(k * 100) })}`;
    if (node && node.state === 'interacting') {
      const rig = node.rig;
      if (rig) {
        counter = rig.cycles > 1 ? t('{label} {done} / {all}', { label, done: Math.min(rig.cycle, rig.cycles), all: rig.cycles }) : share(node.driverProgress);
        const reach = node.cfg.interaction?.reach ?? 3.4;
        const near = rig.anchor !== 'world' || rig.settling || rig.targetDistance(this.player.position) < reach + 1.6;
        hint = near ? this.interaction.hint : rig.approachText() ?? node.cfg.interaction?.approachHint ?? sharedHint('approach', '走近发光的物体');
        // V32 (the user: "一开始的绳子没有距离的提醒，加一个靠近一些的提醒"): near enough to be told what to do, still
        // too far for a press to take it — or a press just fell short of it: come closer first.
        if (!this.interaction.grabbing && !this.interaction.isTargetHovered) {
          const gap = rig.outOfReach(this.camera.getWorldPosition(_eye), reach);
          // (a press that fell short is answered for a moment, unless the player has come within reach since)
          const short = this.clock < this.closerUntil && gap !== 0;
          if (short || (near && hint !== null && gap !== null && gap > 0)) hint = sharedHint('closer', '再走近一些');
        }
        // (the scene shows what to do first: the wind loosens the clothesline, it falls)
        if (rig.quiet) hint = null;
        // (the work in the hands done, the walk goes on: say so at once, not how to begin, V18)
        if (rig.done && node.walkDriver && !node.walkDriver.done) hint = node.cfg.interaction?.walkHint ?? sharedHint('walkOn', '继续向前');
      } else {
        counter = share(node.driverProgress);
        hint = node.driverProgress < 0.05 ? node.cfg.interaction?.approachHint ?? null : null;
      }
    } else if (node && node.state === 'reveal') {
      // Nothing to do for a moment but look: the bars and the lifted view say so, and a word to look about (V18).
      hint = sharedHint('reveal', '环顾四周，看看这里的变化');
      const rig = node.rig;
      counter = rig && rig.cycles > 1 ? t('{label} {done} / {all}', { label, done: rig.cycles, all: rig.cycles }) : share(1);
      if (node.cfg.interaction?.counter === false) counter = null;
    } else if (node && node.state === 'active' && node.cfg.interaction?.approachHint) {
      hint = node.cfg.interaction.approachHint;
    }
    if (node?.state === 'interacting' && node.cfg.interaction?.counter === false) counter = null;
    if (this.data.playing) hint = null;
    if (!hint && node?.state !== 'reveal') {
      const blocker = this.streaming.blockingNode(this.player.s);
      if (blocker && blocker.gateS - this.player.s < 4 && !this.data.playing) hint = blocker.gateText ?? sharedHint('gate', '这段回忆还没有结束');
    }
    if (!this.settings.showHints && !(node?.state === 'interacting')) hint = null;
    // (a look the memory asks for before the player walks on: said even with the hints off, it holds them, V21)
    const lookHint = node?.lookHint;
    if (lookHint && !this.data.playing) hint = lookHint;
    // (on a touch screen a hint that names the mouse or the wheel says how with a finger)
    if (hint && this.controls.touchMode) hint = touchHint(hint);
    // A memory's word to look about, said at the bottom (LookCueConfig.bottom), for its few seconds.
    if (this.cueHint && !this.data.playing) {
      if (performance.now() < this.cueHint.until) hint = this.cueHint.text;
      else this.cueHint = null;
    }
    // The opening's lessons (walking, the first drag) come first: one tip at a time.
    if (this.guide.tip && !this.data.playing) hint = this.guide.tip;
    this.hud.setHint(hint);
    this.hud.setTag(this.data.playing ? null : this.guide.tag);
    this.updateHourglass(node, counter);
    this.hud.hourglass.update(this.frameDt);
  }

  /** The memory counts on the hourglass: something is done or shown in it (not the prologue's empty start). */
  private hourglassCounts(node: StoryNodeRuntime): boolean {
    return (node.cfg.interaction?.type ?? 'none') !== 'none' || node.cfg.dataEvent !== undefined;
  }

  /**
   * The hourglass this frame (see Hourglass): inside a memory that counts, its sand has run through as far as the
   * memory is done — with the hands, or, where nothing is done, as far as the player has walked through it; once it
   * turned over for the memory, all of it is on top again. Beside it the counter's words ("院子 20%").
   */
  private updateHourglass(node: StoryNodeRuntime | null, counter: string | null): void {
    const here = node && this.hourglassCounts(node) ? node : null;
    let progress = 0;
    if (here && !this.hourglassTurned.has(here.id)) {
      const type = here.cfg.interaction?.type ?? 'none';
      if (type === 'none') progress = clamp((this.player.s - here.start) / Math.max(1, here.end - here.start), 0, 1);
      else if (here.state === 'interacting') progress = here.driverProgress;
      else if (here.state === 'reveal' || here.state === 'data' || here.state === 'complete' || here.state === 'passed') progress = 1;
    }
    const words = here?.cfg.interaction?.counter !== false ? here?.cfg.interaction?.counterLabel : undefined;
    this.hud.hourglass.set({
      node: here?.id ?? null,
      progress,
      text: words && !this.hourglassTurned.has(here!.id) ? counter : null,
      label: words ? tr(words) : null,
      show: here !== null && (this.phase === 'playing' || this.phase === 'paused'),
    });
  }

  /** A memory is over: the hourglass turns over (once for each), with the knock of its wood on the table. */
  private turnHourglass(id: string): void {
    if (this.hourglassTurned.has(id) || (this.phase !== 'playing' && this.phase !== 'paused')) return;
    this.hourglassTurned.add(id);
    this.hud.hourglass.flip();
    if (uiTheme.look.journal.sounds) this.audio.play('hourglass');
  }

  /** What is written under the journal's photograph: the year and place of the memory it was taken in. */
  private journalPhoto(): { caption: string } | undefined {
    const id = this.config.world.prelude?.node;
    const node = this.config.scenes.nodes.find((n) => n.id === id);
    if (!node) return undefined;
    return { caption: [String(node.year), node.location].filter(Boolean).join(' · ') };
  }

  /** Once the game is playable: the journal's hand, its paper and its sounds, so the first pause opens at once. */
  async preloadUi(): Promise<void> {
    this.audio.prefetch(['sfx-envelope', 'sfx-map-unfold', 'sfx-calendar-pen', 'sfx-pack-letters', 'data-wood-knock']);
    await Promise.all([loadHandFont(currentLanguage()), this.screens.journal.preload()]);
  }

  /**
   * Dev (console 界面): the journal open at a section as the pause menu does it (pausing the road first), or closed
   * (`null`: back to the road).
   */
  previewJournal(section: 'pause' | 'settings' | 'languages' | 'credits' | null): void {
    if (section === null) {
      if (this.phase === 'paused') this.resume();
      return;
    }
    if (this.phase === 'playing') this.pause();
    if (this.phase !== 'paused') return;
    if (section === 'pause') {
      this.screens.hideSettings();
      this.screens.hideLanguages();
      this.screens.hideCredits();
      this.showPauseMenu();
    } else if (section === 'settings') {
      this.screens.hideLanguages();
      this.screens.hideCredits();
      this.openSettings('pause');
    } else if (section === 'languages') {
      this.screens.hidePause();
      this.screens.hideSettings();
      this.screens.hideCredits();
      this.settingsReturn = 'pause';
      this.openLanguages(() => {
        this.settingsReturn = null;
        this.openSettings('pause');
      });
    } else {
      this.screens.hidePause();
      this.screens.hideSettings();
      this.screens.hideLanguages();
      this.settingsReturn = 'pause';
      this.showCredits(() => {
        this.settingsReturn = null;
        this.openSettings('pause');
      });
    }
  }

  /**
   * The touch screen's own controls this frame: the stick while the player walks, the pause button on the road and on
   * the train, the recentring while the phone's motion turns the view, and (held upright while playing) the suggestion
   * to turn the phone sideways. Nothing of it over the title card or the end.
   */
  private updateTouchHud(): void {
    const touch = this.controls.touchMode;
    const playing = this.phase === 'playing';
    // (not over the title card's black: only once the carriage shows)
    const onTrain = this.phase === 'prelude' && this.prelude.active && !this.prologue.active;
    const m = this.metrics;
    const upright = m !== null && m.surfaceHeight > m.surfaceWidth;
    this.touchHud.set({
      stick: touch && playing && this.player.enabled && !(this.editor?.active ?? false),
      pause: touch && (playing || onTrain),
      recenter: touch && (playing || onTrain) && this.controls.gyro.status === 'active' && this.settings.lookMode !== 'touch',
      rotate: touch && upright && (playing || onTrain),
    });
  }

  /**
   * The lessons of the opening, each while it applies and until it is done: on the train looking about, taking the
   * envelope (a click) and drawing the photograph out (a drag), each with its word over the thing; on the road walking
   * once the player has control. (The fallen clothesline teaches itself: its end glows, and its hint comes later.)
   */
  private updateGuide(dt: number): void {
    const g = this.guide;
    g.begin();
    // (on a touch screen the same lessons, of fingers: swipe, tap, drag up, the stick)
    const touch = this.controls.touchMode;
    if (this.phase === 'prelude' && this.prelude.active && !this.prologue.active) {
      const p = this.prelude;
      const seat = p.stage === 'seat';
      const drawn = !seat && p.stage !== 'lift' && p.stage !== 'hold';
      if (touch) {
        // (no pointer rests on the envelope: its word and the tap's tip come once the player has looked about)
        const ready = p.tag() !== null;
        // (it gives way to the tap after a few seconds on the seat: taking the envelope matters more than looking about)
        g.offer('look', sharedHint('lookTouch', '滑动屏幕，观察周围'), { show: seat && p.t < 5, done: p.lookedAround || !seat });
        g.offer('click', sharedHint('clickTouch', '轻触 · 交互'), { show: seat && ready, done: !seat });
        g.offer('drag', sharedHint('dragTouch', '按住向上拖动'), { show: p.stage === 'hold', done: p.drawing || drawn });
      } else {
        g.offer('look', sharedHint('look', '移动鼠标，观察周围'), { show: seat, done: p.lookedAround || p.hovered === 'envelope' || !seat });
        g.offer('click', sharedHint('click', '鼠标左键 · 交互'), { show: seat && p.hovered === 'envelope', done: !seat });
        g.offer('drag', sharedHint('drag', '按住鼠标左键拖动'), { show: p.stage === 'hold', done: p.drawing || drawn });
      }
      const tag = p.tag();
      if (tag) g.float(tag.text, tag.world, p.train.camera);
    } else if (this.phase === 'playing') {
      g.offer('walk', touch ? sharedHint('walkTouch', '推动左下摇杆，向前移动') : sharedHint('walk', '按 W 向前移动'), { show: this.player.enabled && !this.data.playing && !(this.editor?.active ?? false), done: this.movedSinceStart > 1.2 });
    }
    g.end(dt, this.renderer.domElement.getBoundingClientRect(), this.settings.showHints);
  }

  /** Screen prompt for the hand-held prop of the current step (null when none is waiting). */
  private handGesture(): GesturePrompt | null {
    const rig = this.interaction.rig;
    if (!rig || rig.done || !rig.gesture(_gesture)) return null;
    // V18: a thing on the table worked by sweeping the mouse back and forth (D03's pleats) says so beside it while it
    // is pointed at or held (the user: "需要明确告诉玩家可以通过前后移动鼠标完成对应操作").
    // (and a sign or a knob turned by dragging from side to side, D06's signposts, D16's dial: how, beside it)
    const pointed = !this.interaction.handActive && (this.interaction.isTargetHovered || this.interaction.grabbing);
    const sweep = pointed && _gesture.type === 'rotate';
    const twist = pointed && _gesture.type === 'align';
    // (and on a small thing easy to miss, as soon as it is near: D00's rope end, with an arrow to the hook)
    const marker = rig.cfg.marker;
    const markOn = marker === true || (typeof marker === 'number' && rig.cycle < marker);
    const reach = rig.cfg.reach ?? 3.4;
    const near = markOn && rig.anchor !== 'hand' && !this.interaction.handActive && !this.interaction.grabbing
      && rig.targetDistance(this.player.position) < reach + 3.5;
    const marked = near && (_gesture.type === 'drag' || _gesture.type === 'click');
    // V32: marked from afar, but not yet within reach: the ring says to come closer (no arrow to drag along yet)
    const closer = marked && !this.interaction.isTargetHovered && (rig.outOfReach(this.camera.getWorldPosition(_eye), reach) ?? 0) > 0;
    if (!this.interaction.handActive && !sweep && !twist && !marked) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    _gp.copy(_gesture.world).project(this.camera);
    if (_gp.z > 1) return null;
    const x = (_gp.x + 1) * 0.5 * rect.width;
    const y = (1 - _gp.y) * 0.5 * rect.height;
    let angle = 180;
    if (_gesture.hasAxis) {
      _gq.copy(_gesture.world).add(_gesture.axis).project(this.camera);
      const dx = (_gq.x - _gp.x) * rect.width;
      const dy = -(_gq.y - _gp.y) * rect.height;
      if (dx * dx + dy * dy > 1) angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    }
    const kind: GesturePrompt['kind'] = closer ? 'closer' : sweep ? 'sweep' : marked && _gesture.type === 'drag' ? 'drag' : marked && _gesture.type === 'click' ? 'click'
      : _gesture.type === 'slide' || _gesture.type === 'drag' ? 'slide' : _gesture.type === 'hold' || _gesture.type === 'click' ? 'press' : 'turn';
    return {
      x: clamp(x, 140, Math.max(140, rect.width - 140)),
      y: clamp(y, 90, Math.max(90, rect.height - 40)),
      kind,
      angle,
      grabbing: _gesture.grabbing,
    };
  }

  private trackPerformance(dt: number, frameMs: number): void {
    if (dt <= 0) return;
    this.vr?.diagnostics.updateFrameStats(dt, frameMs, this.renderer);
    this.perfAcc += dt;
    this.perfFrames++;
    this.frameMs = this.frameMs * 0.9 + frameMs * 0.1;
    if (this.perfAcc >= 1) {
      this.fps = this.perfFrames / this.perfAcc;
      this.perfAcc = 0;
      this.perfFrames = 0;
      const adaptivePhase = !this.vr?.isPresenting
        && (this.phase === 'playing' || (!this.touchDevice && this.phase === 'prelude'));
      if (adaptivePhase && this.settings.quality === 'auto' && this.fps < (this.touchDevice ? 34 : 42)) this.slowSeconds++;
      else this.slowSeconds = Math.max(0, this.slowSeconds - 1);
      if (adaptivePhase && this.settings.quality === 'auto' && this.slowSeconds >= (this.touchDevice ? 4 : 3)) {
        this.slowSeconds = 0;
        if (this.shadowLevel === 2 || (this.shadowLevel === 1 && (this.touchDevice || this.desktopRatioStep > 0))) {
          this.setShadowLevel(this.shadowLevel - 1);
        } else if (this.touchDevice && this.touchRatioStep < TOUCH_RATIO_STEPS.length - 1) {
          this.touchRatioStep++;
          this.refreshResolution();
        } else if (!this.touchDevice && this.desktopRatioStep < DESKTOP_RATIO_STEPS.length - 1) {
          this.desktopRatioStep++;
          this.refreshResolution();
        }
      }
    }
    this.perfText += dt;
    if (this.perfVisible && this.perfText > 0.5) {
      this.perfText = 0;
      this.hud.setPerf(this.performanceReport());
    }
  }

  /** Performance monitor text (F3). */
  performanceReport(): string {
    const info = this.renderer.info;
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    const node = this.streaming.nodeAt(this.player.s);
    const lines = [
      `FPS ${this.fps.toFixed(0)}  帧耗时 ${this.frameMs.toFixed(1)} ms`,
      `Draw calls ${info.render.calls}  三角形 ${(info.render.triangles / 1000).toFixed(1)}k`,
      `几何体 ${info.memory.geometries}  纹理 ${info.memory.textures}`,
      `已加载节点 ${this.streaming.builtCount}/${this.streaming.nodes.length}  文字 ${this.texts.liveMeshes}`,
      `阴影 ${['关', '低', '高'][this.shadowLevel]}  像素比 ${this.renderer.getPixelRatio().toFixed(2)}`,
      `位置 s=${this.player.s.toFixed(1)}  ${node ? `${node.id} ${node.state} ${(node.progress * 100).toFixed(0)}%` : '路上'}`,
    ];
    if (mem) lines.push(`JS 堆 ${(mem.usedJSHeapSize / 1048576).toFixed(0)} MB`);
    return lines.join('\n');
  }

  /** 2 = full, 1 = reduced map, 0 = off. Lowered automatically when frames are slow. */
  setShadowLevel(level: number, artDensity?: number): void {
    const shadowsWereEnabled = this.renderer.shadowMap.enabled;
    this.shadowLevel = clamp(Math.round(level), 0, 2);
    const enabled = this.shadowLevel !== 0;
    this.renderer.shadowMap.enabled = enabled;
    const size = this.shadowLevel === 2 ? 2048 : 1024;
    for (const sun of [this.env.sun, this.prelude.train.sun]) {
      sun.castShadow = enabled;
      if (enabled && sun.shadow.mapSize.x !== size) {
        sun.shadow.mapSize.set(size, size);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
      }
    }
    if (enabled !== shadowsWereEnabled) this.scene.traverse((o) => {
      const mat = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (!mat) return;
      for (const m of Array.isArray(mat) ? mat : [mat]) m.needsUpdate = true;
    });
    this.applyArtDensity(artDensity);
    this.applyEmotionQuality();
  }

  get shadowQuality(): number {
    return this.shadowLevel;
  }

  dispose(): void {
    this.renderer.setAnimationLoop(null);
    cancelAnimationFrame(this.raf);
    this.vr?.dispose();
    for (const d of this.disposers.splice(0)) d();
    this.streaming?.disposeAll();
    this.prelude?.dispose();
    this.finale.dispose();
    this.music?.dispose();
    this.transitions?.dispose();
    this.texts?.dispose();
    this.controls.dispose();
    this.input.dispose();
    this.filter.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.hud.root.remove();
  }
}
