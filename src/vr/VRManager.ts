import * as THREE from 'three';
import { ART_LAMPS } from '../art/ArtShaders';
import type { GameManager } from '../core/GameManager';
import { FX } from '../effects/fxTuning';
import type { AnchorPose } from '../interactions/RepeatInteraction';
import { createFrame } from '../player/PlanetPath';
import { setVRCullDistance } from '../systems/StoryNode';
import { VRComfort } from './VRComfort';
import { VRControllers } from './VRControllers';
import { VRDiagnostics } from './VRDiagnostics';
import { VRPicoStereo } from './VRPicoStereo';
import { detectVRRuntimeHint, loadVRQualityTier, saveVRQualityTier, VR_QUALITY_PROFILES, type VRQualityTier } from './VRQuality';
import { VRSpatialUI, type SpatialMenuMode } from './VRSpatialUI';
import { VRTestScene } from './VRTestScene';
import './vr-ui.css';

export interface VRSelfTestResult {
  passed: number;
  failed: number;
  checks: Array<{ name: string; ok: boolean; detail: string }>;
}

const XR_NEAR = 0.05;
const _frame = createFrame();
const _right = new THREE.Vector3();
const _back = new THREE.Vector3();
const _basis = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _eyeLocalPos = new THREE.Vector3();
const _eyeLocalDir = new THREE.Vector3();
const _camWorldPos = new THREE.Vector3();
const _raycaster = new THREE.Raycaster();
const _moveDir = new THREE.Vector3();
const _handOff = new THREE.Vector3();
const _handQuat = new THREE.Quaternion();
const _handTilt = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.42, 0, 0));

/**
 * Central WebXR & PICO 4 Ultra Enterprise VR Manager (Sections 01–12).
 *
 * Responsibilities:
 * - WebXR capability, HTTPS, and iframe xr-spatial-tracking diagnostics
 * - immersive-vr session lifecycle (Enter VR / Exit VR / graceful error recovery)
 * - Camera rig (vrRig) placement on the curved planet without overwriting XR head tracking
 * - Anti-black-screen protection (bypasses ScreenFilter/InkPass, provides VRTestScene & Safe Fallback)
 * - 6DoF dual-hand controller rays, haptics, and full gameplay interaction bridge
 * - Anti-motion-sickness locomotion (default Teleport + Snap Turn, optional Smooth, Standing/Seated, Recenter)
 * - World-space Spatial UI (Main Menu, Pause/Settings, Hint bar, In-VR Debug panel)
 * - Desktop VR Launcher Dock & Debug Log Exporter (Copy / Export JSON)
 */
export class VRManager {
  readonly rig = new THREE.Group();
  readonly trainRig = new THREE.Group();
  readonly diagnostics = new VRDiagnostics();
  readonly comfort = new VRComfort();
  readonly controllers: VRControllers;
  readonly spatialUI = new VRSpatialUI();
  readonly testScene = new VRTestScene(true);

  qualityTier: VRQualityTier = loadVRQualityTier();
  safeFallback = false;
  inTestScene = false;
  debugVisible = false;
  spatialMenuOpen = false;
  desktopSpatialPreview = false;

  private readonly game: GameManager;
  private readonly menuCamera = new THREE.PerspectiveCamera();
  private session: XRSession | null = null;
  private startingSession = false;
  private placeMenuOnNextFrame = false;
  private activeRigParent: 'world' | 'train' | 'test' = 'world';
  private desktopSavedPos = new THREE.Vector3();
  private desktopSavedQuat = new THREE.Quaternion();
  private desktopSavedFov = 68;
  private desktopSavedNear = 0.05;
  private desktopSavedFar = 3000;
  private readonly runtimeHint = detectVRRuntimeHint();
  private picoStereo: VRPicoStereo | null = null;
  private savedQuality: 'auto' | 'high' | 'low' = 'auto';
  private savedBackground: THREE.Color | THREE.Texture | null = null;

  // Desktop UI elements
  private readonly dockEl: HTMLElement;
  private readonly enterBtn: HTMLButtonElement;
  private readonly enterDot: HTMLElement;
  private readonly enterLabel: HTMLElement;
  private readonly testBtn: HTMLButtonElement;
  private readonly qualityBtn: HTMLButtonElement;
  private readonly debugBtn: HTMLButtonElement;
  private readonly fallbackBanner: HTMLElement;
  private readonly debugModal: HTMLElement;
  private readonly debugGrid: HTMLElement;
  private readonly debugLogs: HTMLElement;
  private readonly fallbackToggleBtn: HTMLButtonElement;
  private readonly previewSpatialBtn: HTMLButtonElement;
  private debugRefreshAcc = 0;

  private lastHoveredSpatialBtn: string | null = null;
  private lastHoveredPropId: string | null = null;
  private activeGrabSlot: number | null = null;
  private smoothMoving = false;
  private readonly disposers: Array<() => void> = [];

  constructor(game: GameManager, uiParent: HTMLElement) {
    this.game = game;
    this.rig.name = 'vr-player-rig';
    this.trainRig.name = 'vr-train-rig';

    this.game.scene.add(this.rig);
    this.game.scene.add(this.comfort.group);
    this.rig.add(this.spatialUI.root);

    this.game.renderer.xr.enabled = true;
    this.controllers = new VRControllers(this.game.renderer, this.rig);
    this.diagnostics.attachRenderer(this.game.renderer);
    this.diagnostics.qualityTier = this.qualityTier;
    this.diagnostics.info('INIT', `VRManager initialized | tier=${this.qualityTier} | secure=${window.isSecureContext}`);

    // Build Desktop VR Dock (positioned cleanly in bottom-right, non-overlapping)
    this.dockEl = document.createElement('div');
    this.dockEl.className = 'vr-dock';
    this.dockEl.setAttribute('data-combos-ui-region', 'controls');
    this.dockEl.setAttribute('data-combos-ui-id', 'vr-dock');
    this.dockEl.setAttribute('data-combos-ui-critical', 'false');

    this.enterBtn = document.createElement('button');
    this.enterBtn.type = 'button';
    this.enterBtn.className = 'vr-pill primary';
    this.enterBtn.setAttribute('data-combos-ui-region', 'controls');
    this.enterBtn.setAttribute('data-combos-ui-id', 'vr-enter-button');
    this.enterBtn.setAttribute('data-combos-ui-critical', 'false');
    this.enterDot = document.createElement('span');
    this.enterDot.className = 'vr-dot';
    this.enterLabel = document.createElement('span');
    this.enterLabel.textContent = '检测 WebXR...';
    this.enterBtn.append(this.enterDot, this.enterLabel);
    this.enterBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.toggleVR();
    });

    this.testBtn = document.createElement('button');
    this.testBtn.type = 'button';
    this.testBtn.className = 'vr-pill';
    this.testBtn.textContent = 'VR 测试场景';
    this.testBtn.title = '独立最小化防黑屏测试场景（支持直接进入 VR 验证）';
    this.testBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleTestScene();
    });

    this.qualityBtn = document.createElement('button');
    this.qualityBtn.type = 'button';
    this.qualityBtn.className = 'vr-pill';
    this.qualityBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cycleQualityTier();
    });

    this.debugBtn = document.createElement('button');
    this.debugBtn.type = 'button';
    this.debugBtn.className = 'vr-pill';
    this.debugBtn.textContent = 'VR Debug (F9)';
    this.debugBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setDebugVisible(!this.debugVisible);
    });

    this.dockEl.append(this.enterBtn, this.testBtn, this.qualityBtn, this.debugBtn);
    uiParent.appendChild(this.dockEl);

    // Anti-black-screen fallback banner
    this.fallbackBanner = document.createElement('div');
    this.fallbackBanner.className = 'vr-fallback-banner';
    this.fallbackBanner.setAttribute('data-combos-ui-region', 'text');
    this.fallbackBanner.setAttribute('data-combos-ui-id', 'vr-fallback-banner');
    this.fallbackBanner.setAttribute('data-combos-ui-critical', 'false');
    this.fallbackBanner.innerHTML = '<span>已启用 VR 基础防黑屏降级渲染模式</span>';
    const restoreBtn = document.createElement('button');
    restoreBtn.type = 'button';
    restoreBtn.className = 'vr-debug-btn';
    restoreBtn.textContent = '恢复标准渲染';
    restoreBtn.addEventListener('click', () => this.setSafeFallback(false));
    this.fallbackBanner.appendChild(restoreBtn);
    uiParent.appendChild(this.fallbackBanner);

    // Desktop VR Debug Console Drawer
    this.debugModal = document.createElement('div');
    this.debugModal.className = 'vr-debug-modal';
    this.debugModal.setAttribute('data-combos-ui-region', 'modal');
    this.debugModal.setAttribute('data-combos-ui-id', 'vr-debug-modal');
    this.debugModal.setAttribute('data-combos-ui-critical', 'false');

    const head = document.createElement('div');
    head.className = 'vr-debug-head';
    const title = document.createElement('div');
    title.className = 'vr-debug-title';
    title.textContent = 'VR 诊断与调试面板 (PICO 4 Ultra / WebXR)';
    const actions = document.createElement('div');
    actions.className = 'vr-debug-actions';

    const copyBtn = this.makeDebugBtn('复制日志', async () => {
      const ok = await this.diagnostics.copyReportToClipboard();
      this.game.hud.toast(ok ? 'VR 调试日志已复制到剪贴板' : '复制失败，请使用导出 JSON', 2200);
    });
    const exportBtn = this.makeDebugBtn('导出 JSON', () => {
      this.diagnostics.exportReportFile();
      this.game.hud.toast('已导出 VR 调试日志 JSON', 2200);
    });
    this.fallbackToggleBtn = this.makeDebugBtn('基础降级', () => {
      this.setSafeFallback(!this.safeFallback);
    });
    const selfTestBtn = this.makeDebugBtn('运行 VR 自检', () => {
      const res = this.runSelfTest();
      this.game.hud.toast(`VR 自检完成：${res.passed}/${res.passed + res.failed} 项通过`, 3200);
      this.updateDesktopDebugDom();
    });
    this.previewSpatialBtn = this.makeDebugBtn('预览空间菜单', () => {
      this.setDesktopSpatialPreview(!this.desktopSpatialPreview);
    });
    const standaloneBtn = this.makeDebugBtn('独立 VR 测试页', () => {
      const url = new URL('vr-test.html', document.baseURI).href;
      window.open(url, '_blank', 'noopener');
    });
    const closeBtn = this.makeDebugBtn('关闭', () => this.setDebugVisible(false));
    actions.append(copyBtn, exportBtn, selfTestBtn, this.previewSpatialBtn, this.fallbackToggleBtn, standaloneBtn, closeBtn);
    head.append(title, actions);

    this.debugGrid = document.createElement('div');
    this.debugGrid.className = 'vr-debug-grid';
    this.debugLogs = document.createElement('div');
    this.debugLogs.className = 'vr-debug-logs';
    this.debugModal.append(head, this.debugGrid, this.debugLogs);
    uiParent.appendChild(this.debugModal);

    // Keyboard shortcut F9 for VR Debug Overlay
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'F9') {
        e.preventDefault();
        this.setDebugVisible(!this.debugVisible);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    this.disposers.push(() => window.removeEventListener('keydown', onKeyDown));

    // Support URL params: ?vrtest=1 (start in VR Test Scene) and ?debug=1 (open VR Debug panel)
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('debug') === '1' || params.get('vrdebug') === '1') this.setDebugVisible(true);
      if (params.get('vrtest') === '1') this.setTestScene(true);
    } catch {
      /* ignore */
    }

    this.refreshDesktopButtons();
    void this.checkXRSupport();
  }

  private makeDebugBtn(label: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'vr-debug-btn';
    b.textContent = label;
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  get isPresenting(): boolean {
    return this.game.renderer.xr.isPresenting;
  }

  async checkXRSupport(): Promise<void> {
    this.diagnostics.xrSessionState = 'checking';
    if (!window.isSecureContext) {
      this.diagnostics.warn('XR-ENV', `Non-HTTPS context (${location.protocol}); WebXR requires HTTPS or localhost.`);
    }
    const policy = this.diagnostics.checkIframeSpatialPolicy();
    let inIframe = false;
    try {
      inIframe = window.self !== window.top;
    } catch {
      inIframe = true;
    }
    if (inIframe) {
      this.diagnostics.info('XR-ENV', `Running inside iframe | xr-spatial-tracking policy=${policy}`);
    }

    const xr = (navigator as Navigator & { xr?: XRSystem }).xr;
    if (!xr || typeof xr.isSessionSupported !== 'function') {
      this.diagnostics.immersiveVrSupported = false;
      this.diagnostics.xrSessionState = 'unsupported';
      this.diagnostics.warn('XR-ENV', 'navigator.xr not available (Desktop browser without WebXR runtime)');
      this.refreshDesktopButtons();
      return;
    }

    try {
      const supported = await xr.isSessionSupported('immersive-vr');
      this.diagnostics.immersiveVrSupported = supported;
      this.diagnostics.xrSessionState = supported ? 'idle' : 'unsupported';
      this.diagnostics.info('XR-ENV', `immersive-vr supported = ${supported}`);
    } catch (err) {
      this.diagnostics.immersiveVrSupported = false;
      this.diagnostics.xrSessionState = 'error';
      this.diagnostics.error('XR-ENV', `isSessionSupported error: ${String(err)}`);
    }
    this.refreshDesktopButtons();
  }

  async toggleVR(): Promise<void> {
    if (this.session) {
      await this.exitVR();
      return;
    }
    await this.enterVR();
  }

  async enterVR(): Promise<void> {
    const xr = (navigator as Navigator & { xr?: XRSystem }).xr;
    if (!xr) {
      this.game.hud.toast('当前浏览器不支持 WebXR，请在 PICO 浏览器或 PCVR 兼容浏览器（HTTPS）中打开', 4200);
      this.diagnostics.warn('XR-SESSION', 'Enter VR blocked: navigator.xr unavailable');
      this.setDebugVisible(true);
      return;
    }
    if (!window.isSecureContext) {
      this.game.hud.toast('WebXR 需要 HTTPS 安全上下文，请通过 HTTPS 访问', 4200);
      this.diagnostics.error('XR-SESSION', 'Enter VR blocked: insecure context');
      this.setDebugVisible(true);
      return;
    }
    if (this.session || this.startingSession) return;

    this.startingSession = true;
    this.diagnostics.xrSessionState = 'starting';
    this.diagnostics.consecutiveVrRenderErrors = 0;
    this.refreshDesktopButtons();

    let session: XRSession | null = null;
    let onSessionEnd: (() => void) | undefined;
    try {
      // The browser requires the click's transient activation for immersive-vr.
      // Three.js makes the GL context XR-compatible during setSession().
      const pendingSession = xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor'] });
      this.game.audio.unlock();
      session = await pendingSession;
      this.session = session;
      const activeSession = session;
      onSessionEnd = () => {
        // Let Three.js release the XR framebuffer before restoring the desktop.
        queueMicrotask(() => {
          if (this.session === activeSession) this.onSessionEnded();
        });
      };
      session.addEventListener('end', onSessionEnd, { once: true });

      this.desktopSavedPos.copy(this.game.camera.position);
      this.desktopSavedQuat.copy(this.game.camera.quaternion);
      this.desktopSavedFov = this.game.camera.fov;
      this.desktopSavedNear = this.game.camera.near;
      this.desktopSavedFar = this.game.camera.far;
      this.savedQuality = this.game.settings.quality;

      const refSpace = await session.requestReferenceSpace('local-floor').then(
        () => 'local-floor' as const,
        () => 'local' as const,
      );
      if (this.session !== session) return;
      const xrManager = this.game.renderer.xr;
      const profile = VR_QUALITY_PROFILES[this.qualityTier];
      // PICO Browser can report unscaled eye viewports even when it allocates a scaled framebuffer.
      const framebufferScale = this.runtimeHint === 'pico-standalone' ? 1 : profile.framebufferScale;
      xrManager.setFramebufferScaleFactor(framebufferScale);
      xrManager.setReferenceSpaceType(refSpace);
      this.diagnostics.framebufferScale = framebufferScale;
      this.diagnostics.referenceSpaceType = refSpace;
      await xrManager.setSession(session);
      if (this.session !== session) return;
      this.game.input.exitPointerLock();

      // Apply foveation level if supported by PICO 4 Ultra WebXR implementation (Section 08)
      try {
        const xrMgr = this.game.renderer.xr as THREE.WebXRManager & { setFoveation?: (level: number) => void };
        if (typeof xrMgr.setFoveation === 'function') {
          xrMgr.setFoveation(profile.foveation);
          this.diagnostics.foveation = profile.foveation;
        }
      } catch {
        this.diagnostics.foveation = 0;
      }

      // Mount camera cleanly under vrRig (local identity so HMD 6DoF drives camera exclusively!)
      this.game.camera.position.set(0, 0, 0);
      this.game.camera.quaternion.identity();
      this.game.camera.near = XR_NEAR;
      this.game.camera.updateProjectionMatrix();
      this.game.camera.scale.set(1, 1, 1);
      this.rig.add(this.game.camera);
      this.comfort.attachBlinkToCamera(this.game.camera);
      this.game.setVRHandRendering(true);

      // Apply VR quality profile immediately
      this.applyQualityTier(this.qualityTier);

      // Open Spatial Main Menu if starting from title screen
      this.spatialMenuOpen = this.game.phase === 'ready' || this.game.phase === 'opening' || this.game.phase === 'paused';

      this.placeMenuOnNextFrame = this.spatialMenuOpen;

      this.diagnostics.xrSessionState = 'presenting';
      this.diagnostics.renderMode = this.inTestScene
        ? 'VR-TestScene'
        : this.safeFallback
          ? 'VR-SafeFallback'
          : 'VR-Standard';
      this.diagnostics.info('XR-SESSION', `XR Session active | refSpace=${refSpace} | mode=${this.diagnostics.renderMode}`);

      // Sync initial rig pose and spatial menu
      this.syncRigPose();
      this.refreshSpatialMenu(false);
    } catch (err) {
      if (session && this.session === session) {
        if (onSessionEnd) session.removeEventListener('end', onSessionEnd);
        await session.end().catch(() => undefined);
        this.onSessionEnded();
      }
      this.diagnostics.xrSessionState = 'error';
      this.diagnostics.error('XR-SESSION', `Failed to enter VR: ${String(err)}`);
      this.game.hud.toast(`无法进入 VR：${err instanceof Error ? err.message : String(err)}`, 4500);
      this.setDebugVisible(true);
    } finally {
      this.startingSession = false;
      this.refreshDesktopButtons();
    }
  }

  async exitVR(): Promise<void> {
    if (!this.session) return;
    try {
      this.diagnostics.info('XR-SESSION', 'User requested Exit VR');
      await this.session.end();
    } catch (err) {
      this.diagnostics.warn('XR-SESSION', `Error ending XR session: ${String(err)}`);
      this.onSessionEnded();
    }
  }

  private onSessionEnded(): void {
    this.session = null;
    this.picoStereo?.dispose();
    this.picoStereo = null;
    this.placeMenuOnNextFrame = false;
    this.releaseVRGrab();
    this.comfort.cancelMovement();
    this.smoothMoving = false;
    this.spatialMenuOpen = false;
    this.spatialUI.menuMesh.visible = false;
    this.spatialUI.hudMesh.visible = false;
    this.spatialUI.narrativeMesh.visible = false;
    this.spatialUI.debugMesh.visible = false;

    // Detach camera back to top-level scene and restore desktop projection
    this.reparentRigContents('world');
    this.game.scene.add(this.game.camera);
    this.comfort.detachBlink();
    this.game.setVRHandRendering(false);
    this.game.camera.position.copy(this.desktopSavedPos);
    this.game.camera.quaternion.copy(this.desktopSavedQuat);
    this.game.camera.fov = this.desktopSavedFov;
    this.game.camera.near = this.game.menuView?.active ? this.desktopSavedNear : XR_NEAR;
    this.game.camera.far = this.desktopSavedFar;
    this.game.camera.updateProjectionMatrix();

    // Restore background if Safe Fallback modified it
    if (this.savedBackground !== null) {
      this.game.scene.background = this.savedBackground;
      this.savedBackground = null;
    }

    // Restore desktop quality settings, lamp cap, cull distance & canvas size
    this.game.art.maxLamps = ART_LAMPS;
    setVRCullDistance(null);
    this.game.settings.quality = this.savedQuality;
    this.game.applySettings();
    this.game.refreshResolution();

    this.diagnostics.xrSessionState = 'ended';
    this.diagnostics.renderMode = this.inTestScene ? 'VR-TestScene' : 'Desktop';
    this.diagnostics.info('XR-SESSION', 'XR Session ended; restored Desktop mode cleanly');
    this.refreshDesktopButtons();
  }

  setQualityTier(tier: VRQualityTier): void {
    this.qualityTier = tier;
    saveVRQualityTier(tier);
    this.diagnostics.qualityTier = tier;
    this.applyQualityTier(tier);
    this.refreshDesktopButtons();
    if (this.isPresenting) this.refreshSpatialMenu(false);
    this.diagnostics.info('QUALITY', `Switched VR quality tier to ${tier.toUpperCase()}`);
  }

  renderFrame(scene: THREE.Scene, frameTime = 0, applyLook = true): void {
    const renderer = this.game.renderer;
    if (this.usesPicoStereo) {
      this.picoStereo ??= new VRPicoStereo(renderer);
      const filter = this.game.filter;
      const applyFilter = applyLook && (filter.active || filter.ink);
      if (this.picoStereo.render(
        scene, this.qualityTier, this.game.texts.group, this.spatialUI.root,
        applyFilter ? filter : null, frameTime,
      )) return;
    }
    renderer.render(scene, this.game.camera);
  }

  get usesPicoStereo(): boolean {
    return this.isPresenting && this.runtimeHint === 'pico-standalone';
  }

  cycleQualityTier(): void {
    const next: VRQualityTier = this.qualityTier === 'low' ? 'balanced' : this.qualityTier === 'balanced' ? 'ultra' : 'low';
    this.setQualityTier(next);
    this.game.hud.toast(`VR 画质：${VR_QUALITY_PROFILES[next].labelZh}`, 2000);
  }

  applyQualityTier(tier: VRQualityTier): void {
    const profile = VR_QUALITY_PROFILES[tier];
    this.game.setShadowLevel(
      this.safeFallback ? 0 : profile.shadowLevel,
      this.isPresenting ? (this.safeFallback ? 0.25 : profile.artDensity) : undefined,
    );
    this.game.art.maxLamps = this.safeFallback ? 1 : profile.maxLamps;
    setVRCullDistance(this.isPresenting ? (this.safeFallback ? 55 : profile.cullDistance) : null);
    if (this.isPresenting) {
      const fx = this.game.config.world.fx ?? {};
      FX.particles = (fx.particles ?? 1) * profile.particleScale;
      FX.ambient = (fx.ambient ?? 1) * profile.particleScale;
    }
    try {
      const xrMgr = this.game.renderer.xr as THREE.WebXRManager & { setFoveation?: (level: number) => void };
      if (this.isPresenting && typeof xrMgr.setFoveation === 'function') {
        xrMgr.setFoveation(profile.foveation);
        this.diagnostics.foveation = profile.foveation;
      }
    } catch {
      /* ignore */
    }
  }

  /**
   * Dual-hand VR anchor pose for hand-held props (`anchor === 'hand'`: tickets, maps, phones, letters).
   * When the left controller is connected, holds the prop in the left hand angled naturally toward the eyes
   * so the right hand's controller ray manipulates it directly (Section 05 Dual-Hand Interaction).
   */
  getHandAnchorPose(offset: { s?: number; x?: number; h?: number }, out: AnchorPose): boolean {
    if (!this.isPresenting) return false;
    const left = this.controllers.left;
    if (left.connected && this.activeRigParent === 'world') {
      left.grip.updateMatrixWorld(true);
      left.grip.getWorldPosition(out.position);
      left.grip.getWorldQuaternion(_handQuat);
      out.quaternion.copy(_handQuat).multiply(_handTilt);
      _handOff.set(offset.x ?? 0, (offset.h ?? 0) + 0.08, -(offset.s ?? 0) * 0.22 - 0.06).applyQuaternion(out.quaternion);
      out.position.add(_handOff);
      return true;
    }
    // Single-controller fallback: hold comfortably in front of player chest in vrRig space (never rigidly glued to head roll)
    this.rig.updateMatrixWorld(true);
    this.game.camera.getWorldPosition(_camWorldPos);
    this.rig.getWorldQuaternion(out.quaternion);
    const dist = Math.max(0.46, (offset.s ?? 0.36) + 0.14);
    _handOff.set(offset.x ?? 0, (offset.h ?? -0.14), -dist).applyQuaternion(out.quaternion);
    out.position.copy(_camWorldPos).add(_handOff);
    return true;
  }

  /** Toggle Desktop 3D preview of the World-Space VR Pause/Settings Panel (for visual QA without a headset). */
  setDesktopSpatialPreview(on: boolean): void {
    this.desktopSpatialPreview = on && !this.isPresenting;
    this.previewSpatialBtn.classList.toggle('on', this.desktopSpatialPreview);
    if (this.desktopSpatialPreview) {
      this.game.camera.getWorldPosition(_camWorldPos);
      this.game.camera.getWorldDirection(_moveDir);
      this.rig.position.copy(_camWorldPos).addScaledVector(_moveDir, 0);
      this.rig.quaternion.copy(this.game.camera.quaternion);
      this.rig.updateMatrixWorld(true);
      this.spatialUI.placeComfortably(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1), false);
      this.spatialMenuOpen = true;
      this.refreshSpatialMenu(false);
      this.spatialUI.menuMesh.visible = true;
      this.spatialUI.debugMesh.visible = true;
      this.spatialUI.updateDebugPanel(1, this.diagnostics.snapshot());
      this.diagnostics.info('PREVIEW', 'Desktop 3D Spatial UI preview enabled');
    } else if (!this.isPresenting) {
      this.spatialMenuOpen = false;
      this.spatialUI.menuMesh.visible = false;
      this.spatialUI.debugMesh.visible = false;
      this.spatialUI.narrativeMesh.visible = false;
    }
  }

  /**
   * Executable 9-point automated VR self-test suite (Section 11 Step 9).
   * Verifies WebGL, XR setup, anti-black-screen guards, world-space camera math, 3 quality tiers,
   * comfort locomotion, Spatial UI raycasting, and dual-hand controller readiness.
   */
  runSelfTest(): VRSelfTestResult {
    const checks: VRSelfTestResult['checks'] = [];
    const add = (name: string, ok: boolean, detail: string) => {
      checks.push({ name, ok, detail });
      this.diagnostics.log(ok ? 'info' : 'error', 'SELFTEST', `${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`);
    };

    const gl = this.game.renderer.getContext();
    add('WebGL2 Context', gl instanceof WebGL2RenderingContext, `${this.diagnostics.webglVersion} | ${this.diagnostics.gpuRenderer}`);
    add('WebXR Manager Enabled', this.game.renderer.xr.enabled === true, `xr.enabled=${this.game.renderer.xr.enabled}`);
    add(
      'Anti-Black-Screen TestScene',
      this.testScene.scene.background instanceof THREE.Color && this.testScene.buttons.length >= 4,
      `bg=#${this.testScene.scene.background instanceof THREE.Color ? this.testScene.scene.background.getHexString() : 'none'} buttons=${this.testScene.buttons.length}`,
    );

    // Audit every Mesh in VRTestScene uses MeshBasicMaterial only
    let nonBasic = 0;
    this.testScene.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !(m.material instanceof THREE.MeshBasicMaterial)) nonBasic++;
    });
    add('TestScene MeshBasicMaterial Audit', nonBasic === 0, `nonBasicMeshes=${nonBasic}`);

    // Verify camera world position math works
    this.game.camera.getWorldPosition(_camWorldPos);
    add('World-Space Camera Read', Number.isFinite(_camWorldPos.length()) && _camWorldPos.length() > 1, `|camWorld|=${_camWorldPos.length().toFixed(2)}m`);

    // Verify all 3 quality tiers apply cleanly and restore current tier
    const prevTier = this.qualityTier;
    let tierOk = true;
    try {
      for (const tier of ['low', 'balanced', 'ultra'] as const) {
        this.applyQualityTier(tier);
        if (this.game.art.maxLamps !== VR_QUALITY_PROFILES[tier].maxLamps) tierOk = false;
      }
      this.applyQualityTier(prevTier);
    } catch {
      tierOk = false;
    }
    add('3-Tier Quality Switching (Low/Balanced/Ultra)', tierOk, `restored=${prevTier} maxLamps=${this.game.art.maxLamps}`);

    // Verify comfort snap turn & eye height offset
    const snap = this.comfort.processTurn(0.9, 0.016);
    const localY = this.comfort.eyeOffsetY('local');
    add('Comfort SnapTurn & EyeHeight', Math.abs(snap.yawDelta) > 0.1 && localY > 1.2, `yaw=${snap.yawDelta.toFixed(2)}rad localEyeY=${localY.toFixed(2)}m`);

    // Verify Spatial UI panel rendering & button hitboxes
    this.spatialUI.renderMenu({
      mode: 'pause',
      hasSave: true,
      chapterLabel: 'SelfTest',
      qualityTier: this.qualityTier,
      comfort: this.comfort.settings,
      safeFallback: this.safeFallback,
      debugVisible: false,
      inTestScene: false,
    });
    const menuReady = this.spatialUI.menuMesh.visible && this.spatialUI.menuMesh.material.map !== null;
    if (!this.isPresenting && !this.desktopSpatialPreview) this.spatialUI.menuMesh.visible = false;
    add('World-Space Spatial UI Render', menuReady, `menuTex=${Boolean(this.spatialUI.menuMesh.material.map)}`);

    add('Dual-Hand Controller Slots', this.controllers.slots.length === 2, `slots=2 active=${this.controllers.activeIndex}`);

    const passed = checks.filter((c) => c.ok).length;
    const failed = checks.length - passed;
    return { passed, failed, checks };
  }

  setSafeFallback(on: boolean, reason?: string): void {
    this.safeFallback = on;
    this.fallbackBanner.classList.toggle('show', on);
    this.fallbackToggleBtn.classList.toggle('on', on);
    if (on) {
      if (this.savedBackground === null) this.savedBackground = this.game.scene.background;
      this.game.scene.background = new THREE.Color('#7db5e8');
      this.game.setShadowLevel(0);
      this.diagnostics.renderMode = this.inTestScene ? 'VR-TestScene' : 'VR-SafeFallback';
      this.diagnostics.warn('FALLBACK', `Safe Fallback Render Mode ENABLED${reason ? `: ${reason}` : ''}`);
    } else {
      if (this.savedBackground !== null) {
        this.game.scene.background = this.savedBackground;
        this.savedBackground = null;
      }
      this.applyQualityTier(this.qualityTier);
      this.diagnostics.renderMode = this.inTestScene
        ? 'VR-TestScene'
        : this.isPresenting
          ? 'VR-Standard'
          : 'Desktop';
      this.diagnostics.info('FALLBACK', 'Restored standard render mode');
    }
    if (this.isPresenting) this.refreshSpatialMenu(false);
  }

  toggleTestScene(): void {
    this.setTestScene(!this.inTestScene);
  }

  setTestScene(on: boolean): void {
    if (this.inTestScene === on) return;
    this.inTestScene = on;
    this.testBtn.classList.toggle('active', on);
    this.testBtn.textContent = on ? '返回正式游戏' : 'VR 测试场景';
    this.diagnostics.renderMode = on
      ? 'VR-TestScene'
      : this.isPresenting
        ? (this.safeFallback ? 'VR-SafeFallback' : 'VR-Standard')
        : 'Desktop';
    this.diagnostics.info('TEST-SCENE', on ? 'Switched to Minimal Anti-Black-Screen VR Test Scene' : 'Returned to Migration Game Scene');

    if (this.isPresenting) {
      this.reparentRigContents(on ? 'test' : this.isTrainActive() ? 'train' : 'world');
      this.refreshSpatialMenu(true);
    }
  }

  setDebugVisible(on: boolean): void {
    this.debugVisible = on;
    this.debugBtn.classList.toggle('active', on);
    this.debugModal.classList.toggle('open', on && !this.isPresenting);
    this.spatialUI.debugMesh.visible = on && this.isPresenting;
    if (this.isPresenting) this.refreshSpatialMenu(false);
    if (on) this.updateDesktopDebugDom();
  }

  /** Recenter horizontal view direction to road forward and recalibrate seated/standing stance. */
  recenterView(): void {
    if (this.game.phase === 'playing' || this.game.phase === 'paused') {
      this.game.path.localFrame(this.game.player.s, this.game.player.x, 0, _frame);
      this.game.player.heading.copy(_frame.tangent);
      this.game.player.pitch = 0;
      this.game.player.refreshPose();
    }
    this.syncRigPose();
    this.placeSpatialUIInFront();
    this.controllers.pulse(0.3, 30);
    this.diagnostics.info('COMFORT', `View recentered | stance=${this.comfort.settings.stance}`);
  }

  /** Record a VR render exception; automatically triggers Safe Fallback after 3 consecutive errors (Section 04). */
  reportRenderError(error: unknown): void {
    this.diagnostics.error('RENDER', `Render error: ${String(error)}`);
    if (!this.isPresenting) return;
    this.diagnostics.consecutiveVrRenderErrors++;
    if (this.diagnostics.consecutiveVrRenderErrors >= 3 && !this.safeFallback) {
      this.setSafeFallback(true, '3 consecutive VR render exceptions');
    }
  }

  reportRenderSuccess(): void {
    this.diagnostics.consecutiveVrRenderErrors = 0;
  }

  private isTrainActive(): boolean {
    return Boolean(this.game.prelude?.active && this.game.prelude.showTrain);
  }

  private reparentRigContents(target: 'world' | 'train' | 'test'): void {
    if (this.activeRigParent === target) return;
    this.activeRigParent = target;

    const hostRig = target === 'test'
      ? this.testScene.rigAnchor
      : target === 'train'
        ? this.trainRig
        : this.rig;

    if (target === 'train' && this.trainRig.parent !== this.game.prelude.train.car) {
      this.game.prelude.train.car.add(this.trainRig);
    }
    if (this.isPresenting) hostRig.add(this.game.camera);
    this.controllers.reparentTo(hostRig);
    hostRig.add(this.spatialUI.root);
  }

  /** Sync vrRig pose cleanly to the planet road (or menu / train / test scene) without touching HMD tracking. */
  syncRigPose(): void {
    if (!this.isPresenting) return;

    if (this.inTestScene) {
      this.reparentRigContents('test');
      this.testScene.rigAnchor.position.set(0, this.comfort.eyeOffsetY(this.diagnostics.referenceSpaceType), 0);
      this.testScene.rigAnchor.quaternion.identity();
      this.testScene.rigAnchor.updateMatrixWorld(true);
      return;
    }

    if (this.isTrainActive()) {
      this.reparentRigContents('train');
      // Place seated VR viewer at exact TrainSet aisle seat eye coordinates inside the swaying car!
      const eye = this.game.prelude.train.eye;
      const seatedFloorOffset = this.diagnostics.referenceSpaceType === 'local' ? 0 : -1.18;
      this.trainRig.position.set(eye.x, eye.y + seatedFloorOffset, eye.z);
      this.trainRig.quaternion.identity();
      this.trainRig.updateMatrixWorld(true);
      return;
    }

    this.reparentRigContents('world');

    if (this.game.menuView?.active) {
      // Position vrRig at the space menu vantage point looking toward the floating planet
      const dummy = this.menuCamera;
      dummy.aspect = this.game.camera.aspect;
      this.game.menuView.update(0, dummy, false);
      this.rig.position.copy(dummy.position);
      this.rig.quaternion.copy(dummy.quaternion);
      // Offset rig down by standing eye height so HMD eye sits right on the framed viewpoint
      const shiftY = this.diagnostics.referenceSpaceType === 'local' ? 0 : -1.55;
      this.rig.translateY(shiftY);
      this.rig.updateMatrixWorld(true);
      return;
    }

    // Standard planet surface walk: place vrRig at player's feet with +Y = planet normal, -Z = player.heading
    const player = this.game.player;
    this.game.path.localFrame(player.s, player.x, 0, _frame);
    const eyeBoost = this.comfort.eyeOffsetY(this.diagnostics.referenceSpaceType);
    this.rig.position.copy(_frame.pos).addScaledVector(_frame.up, eyeBoost);

    // Build orthonormal right-handed basis: X = right (heading x up), Y = up, Z = -heading
    _right.crossVectors(player.heading, _frame.up).normalize();
    if (_right.lengthSq() < 1e-5) _right.copy(_frame.right);
    _back.copy(player.heading).negate().normalize();
    _basis.makeBasis(_right, _frame.up, _back);
    _q.setFromRotationMatrix(_basis);
    this.rig.quaternion.copy(_q);
    this.rig.updateMatrixWorld(true);
  }

  private placeSpatialUIInFront(onlyHud = false): void {
    _eyeLocalPos.copy(this.game.camera.position);
    _eyeLocalDir.set(0, 0, -1).applyQuaternion(this.game.camera.quaternion);
    this.spatialUI.placeComfortably(_eyeLocalPos, _eyeLocalDir, onlyHud);
  }

  private refreshSpatialMenu(reposition: boolean): void {
    const mode: SpatialMenuMode = this.inTestScene
      ? 'hidden'
      : !this.spatialMenuOpen
        ? 'hidden'
        : (this.game.phase === 'ready' || this.game.phase === 'opening')
          ? 'main'
          : 'pause';

    if (reposition && mode !== 'hidden') {
      this.placeSpatialUIInFront(false);
    }

    const node = this.game.streaming?.nodeAt(this.game.player.s);
    const chapterLabel = node ? `${node.cfg.year} · ${node.cfg.title} (${Math.round(node.progress * 100)}%)` : '路上 · 1986 – 2026';

    this.spatialUI.renderMenu({
      mode,
      hasSave: this.game.hasSave(),
      chapterLabel,
      qualityTier: this.qualityTier,
      comfort: this.comfort.settings,
      safeFallback: this.safeFallback,
      debugVisible: this.debugVisible,
      inTestScene: this.inTestScene,
    });
  }

  /**
   * Main per-frame VR update:
   * - Updates diagnostics & Desktop Debug UI
   * - If presenting in VR: polls 6DoF controllers, runs teleport/smooth locomotion & snap turns,
   *   routes laser rays to Spatial UI / VRTestScene / Prelude / MenuView / InteractionSystem!
   */
  update(dt: number, realDt: number): { moveForward: number; moveStrafe: number; moveRun: boolean } {
    const out = { moveForward: 0, moveStrafe: 0, moveRun: false };

    // Desktop VR Test Scene animation (non-VR preview of test scene)
    if (this.inTestScene && !this.isPresenting) {
      this.testScene.update(realDt, this.diagnostics.fps, '桌面预览模式 · 点击“进入 VR”开启双目验证');
    }

    if (this.debugVisible && !this.isPresenting) {
      this.debugRefreshAcc += realDt;
      if (this.debugRefreshAcc >= 0.35) {
        this.debugRefreshAcc = 0;
        this.updateDesktopDebugDom();
      }
    }

    if (!this.isPresenting) return out;

    this.comfort.updateBlink(realDt, this.runtimeHint !== 'pico-standalone' && this.smoothMoving);
    this.smoothMoving = false;
    // Update rig transform first so world rays & camera world positions are exact
    this.syncRigPose();
    // Desktop cinematics may restore their lens when they finish. The XR
    // camera needs to keep controllers and menus within its near plane.
    this.game.camera.near = XR_NEAR;
    this.game.renderer.xr.updateCamera(this.game.camera);
    this.controllers.update(this.game.camera);
    const refSpace = this.game.renderer.xr.getReferenceSpace();
    if (this.placeMenuOnNextFrame && refSpace && this.game.renderer.xr.getFrame()?.getViewerPose(refSpace)) {
      this.placeMenuOnNextFrame = false;
      this.refreshSpatialMenu(true);
    }
    this.diagnostics.leftController = this.controllers.debugSnapshot('left');
    this.diagnostics.rightController = this.controllers.debugSnapshot('right');

    const left = this.controllers.left;
    const right = this.controllers.right;
    const active = this.controllers.active;

    // B / Y button toggles VR Spatial Pause & Settings menu anywhere
    if (left.secondaryJustPressed || right.secondaryJustPressed) {
      this.controllers.pulse(0.3, 25);
      if (this.inTestScene) {
        this.setTestScene(false);
      } else if (this.game.phase === 'playing' || this.game.phase === 'prelude') {
        this.spatialMenuOpen = true;
        this.game.pause();
        this.refreshSpatialMenu(true);
      } else if (this.game.phase === 'paused') {
        this.spatialMenuOpen = false;
        this.game.resume();
        this.refreshSpatialMenu(false);
      } else {
        this.spatialMenuOpen = !this.spatialMenuOpen;
        this.refreshSpatialMenu(true);
      }
    }

    // Thumbstick click recenters view
    if (left.thumbstickJustPressed || right.thumbstickJustPressed) {
      this.recenterView();
    }

    // Update floating VR debug panel if enabled
    if (this.spatialUI.debugMesh.visible) this.spatialUI.updateDebugPanel(realDt, this.diagnostics.snapshot());

    // 1. Minimal VR Test Scene interaction loop
    if (this.inTestScene) {
      const summary = `L:${left.connected ? 'ON' : 'OFF'} R:${right.connected ? 'ON' : 'OFF'} | 扣动扳机点选下方按钮`;
      this.testScene.update(realDt, this.diagnostics.fps, summary);
      for (let i = 0; i < 2; i++) {
        const slot = this.controllers.slots[i]!;
        if (!slot.connected) continue;
        _raycaster.set(slot.ray.origin, slot.ray.direction);
        _raycaster.far = 12;
        const hit = this.testScene.intersectButtons(_raycaster);
        this.controllers.setRayVisual(i, hit ? hit.distance : 6, hit ? hit.point : null, Boolean(hit));
        if (hit && (slot.triggerJustPressed || slot.primaryJustPressed)) {
          this.controllers.pulse(0.45, 45, slot.hand);
          if (hit.id === 'enter-game') this.setTestScene(false);
          else if (hit.id === 'test-haptics') {
            this.controllers.pulse(0.85, 160, 'left');
            this.controllers.pulse(0.85, 160, 'right');
          } else if (hit.id === 'recenter') this.recenterView();
          else if (hit.id === 'exit-vr') void this.exitVR();
        }
      }
      return out;
    }

    // 2. Spatial Menu interaction (Main Menu or Pause/Settings Menu)
    const autoMain = this.game.phase === 'ready' || this.game.phase === 'opening';
    if (autoMain && !this.spatialMenuOpen) {
      this.spatialMenuOpen = true;
      this.refreshSpatialMenu(true);
    }

    if (this.spatialMenuOpen) {
      this.spatialUI.updateSpatialHud(null, null);
      this.spatialUI.updateNarrativeCard(null);
      this.comfort.cancelTeleportAim();
      this.releaseVRGrab();
      for (let i = 0; i < 2; i++) {
        const slot = this.controllers.slots[i]!;
        if (!slot.connected) continue;
        _raycaster.set(slot.ray.origin, slot.ray.direction);
        _raycaster.far = 10;
        const hit = this.spatialUI.intersectMenu(_raycaster);
        this.controllers.setRayVisual(i, hit ? hit.distance : 5, hit ? hit.point : null, Boolean(hit?.buttonId));
        if (hit?.buttonId && hit.buttonId !== this.lastHoveredSpatialBtn) {
          this.lastHoveredSpatialBtn = hit.buttonId;
          this.controllers.pulse(0.14, 16, slot.hand);
        }
        const fallbackAction = slot.primaryJustPressed
          ? autoMain ? (this.game.hasSave() ? 'continue' : 'new-journey') : 'resume'
          : null;
        const action = (slot.triggerJustPressed || slot.primaryJustPressed)
          ? hit?.buttonId ?? fallbackAction
          : null;
        if (action) {
          this.controllers.pulse(0.42, 35, slot.hand);
          this.handleSpatialMenuButton(action);
          break;
        }
      }
      // Allow spinning the main-menu planet with Grip and zooming with Right Thumbstick Y
      if (autoMain && this.game.menuView?.active) {
        if (left.gripDown || right.gripDown) {
          const hand = right.gripDown ? right : left;
          this.game.menuView.spinBy(hand.deltaX * 1.4, hand.deltaY * 1.4, 1280, 720, realDt);
        }
        if (right.connected && Math.abs(right.stickY) > 0.25) {
          this.game.menuView.zoomBy(right.stickY * 3.2 * realDt);
        }
      }
      return out;
    }

    // 3. Prelude (Train Carriage) VR Interaction (Direct 6DoF Envelope Raycast + Photograph Pull)
    if (this.game.phase === 'prelude' && this.game.prelude.active) {
      this.placeSpatialUIInFront(true);
      this.spatialUI.updateNarrativeCard(null);
      const stage = this.game.prelude.stage;
      const prompt = stage === 'seat'
        ? '用右手射线瞄准身旁窗座上的信封，扣动扳机拿起（或按 A/X 键）'
        : stage === 'hold'
          ? '按住扳机并向上抬起手柄拉出老照片（或按 A/X 继续）'
          : '沉浸在回乡列车与老照片之中…';
      this.spatialUI.updateSpatialHud('序幕 · 回乡列车', prompt);
      for (let i = 0; i < 2; i++) {
        const slot = this.controllers.slots[i]!;
        if (!slot.connected) continue;
        const hit = this.game.prelude.vrInteract(
          slot.ray,
          slot.triggerJustPressed || slot.gripJustPressed,
          slot.triggerDown || slot.gripDown,
          slot.triggerJustReleased || slot.gripJustReleased,
          slot.deltaX,
          slot.deltaY,
        );
        this.controllers.setRayVisual(i, hit ? hit.distance : 3.2, hit ? hit.hitPoint : null, Boolean(hit?.highlighted));
        if (hit && (slot.triggerJustPressed || slot.gripJustPressed)) {
          this.controllers.pulse(0.42, 38, slot.hand);
        } else if (slot.primaryJustPressed) {
          this.controllers.pulse(0.35, 30, slot.hand);
          this.game.prelude.advance();
        }
      }
      return out;
    }

    // 4. Prologue / Ending advance (mirror DOM prologue lines & ending credits into 3D world space!)
    if (this.game.phase === 'prologue' || this.game.phase === 'ending' || this.game.phase === 'ended') {
      const proLine = this.game.prologue.vrLine;
      if (this.game.phase === 'prologue' && proLine) {
        this.spatialUI.updateNarrativeCard({
          kind: 'prologue',
          body: proLine.text,
          opacity: proLine.opacity,
        });
      } else if (this.game.phase === 'ended' || (this.game.phase === 'ending' && this.game.finale.covered)) {
        this.spatialUI.updateNarrativeCard({
          kind: 'ending',
          title: this.game.config.world.end.title || '迁徙 · 1986 — 2026',
          body: this.game.config.world.end.body || '感谢走完这段四十年的旅程',
          footer: this.game.phase === 'ended' ? '扣动扳机返回主菜单' : '扣动扳机继续',
        });
      } else {
        this.spatialUI.updateNarrativeCard(null);
      }
      this.spatialUI.updateSpatialHud(
        this.game.phase === 'ended' ? '旅程终点 · 2026' : null,
        this.game.phase === 'ended' ? '扣动扳机返回主菜单' : null,
      );
      this.placeSpatialUIInFront(true);
      if (active.triggerJustPressed || active.primaryJustPressed) {
        this.controllers.pulse(0.35, 30);
        this.game.handleStartAction();
      }
      return out;
    }

    // 5. Core VR Playing State (Locomotion + Turning + Full 6DoF World Interaction)
    if (this.game.phase === 'playing') {
      // 5a. Turning (Right thumbstick X -> Snap 30° / 45° or Smooth Turn)
      const turn = this.comfort.processTurn(right.stickX, realDt);
      if (turn.snapped) {
        this.comfort.fadeTo(() => {
          if (this.game.phase === 'playing') this.game.player.turn(turn.yawDelta, 0);
        });
        this.controllers.pulse(0.2, 20, 'right');
      } else if (turn.yawDelta !== 0) {
        this.game.player.turn(turn.yawDelta, 0);
      }

      // 5b. Locomotion (Default: Teleport on Left thumbstick forward; Optional: Smooth walk)
      if (!left.connected || !this.game.player.enabled) {
        this.comfort.cancelTeleportAim();
      } else if (this.comfort.settings.locomotion === 'teleport') {
        const aiming = left.connected && left.stickY < -0.45 && !this.game.interaction.grabbing;
        this.comfort.updateTeleportAim(aiming, left.ray, this.game.path, this.game.player, () => {
          this.controllers.pulse(0.38, 40, 'left');
          this.game.audio.play('step');
        });
        // Small backwards nudge on left stick still lets player step gently if needed
        if (left.connected && left.stickY > 0.55) {
          out.moveForward = -0.5;
        }
      } else {
        this.comfort.updateTeleportAim(false, null, this.game.path, this.game.player);
        if (left.connected && (Math.abs(left.stickX) > 0.12 || Math.abs(left.stickY) > 0.12)) {
          // Move relative to HMD forward projected onto planet tangent plane
          this.game.camera.getWorldDirection(_moveDir);
          _moveDir.addScaledVector(this.game.player.up, -_moveDir.dot(this.game.player.up));
          if (_moveDir.lengthSq() > 1e-4) {
            _moveDir.normalize();
            // Compute alignment between head forward and player.heading
            const cos = _moveDir.dot(this.game.player.heading);
            _right.crossVectors(this.game.player.heading, this.game.player.up).normalize();
            const sin = _moveDir.dot(_right);
            const fwdIn = -left.stickY;
            const strafeIn = left.stickX;
            out.moveForward = fwdIn * cos - strafeIn * sin;
            out.moveStrafe = fwdIn * sin + strafeIn * cos;
            out.moveRun = left.gripDown;
            this.smoothMoving = true;
          }
        }
      }

      // 5c. Right thumbstick Y nudges hand-held/wheel interactions (flip ticket, turn dial, etc.)
      if (right.connected && Math.abs(right.stickY) > 0.25 && dt > 0) {
        this.game.interaction.nudge(-right.stickY * 3.8 * dt);
      }

      // 5d. Controller Ray & 3D Interaction Bridge (supports ALL 12 Migration interaction types!)
      this.updateVRWorldInteraction();

      // 5e. Subtle World-Space Hint Bar + Narrative Mirror (mirrors DOM chapter cards, data captions, toasts into VR!)
      const node = this.game.streaming.nodeAt(this.game.player.s);
      const nodeHeader = node
        ? `${node.cfg.year} · ${node.cfg.title}${node.state === 'interacting' ? ` · ${Math.round(node.driverProgress * 100)}%` : ''}`
        : null;
      const vrHint = this.computeVRHint(nodeHeader);
      this.spatialUI.updateSpatialHud(vrHint.title, vrHint.hint);

      const mirror = this.game.hud.vrMirror;
      if (mirror.caption) {
        this.spatialUI.updateNarrativeCard({
          kind: 'caption',
          title: mirror.caption.title,
          body: mirror.caption.body,
          footer: mirror.caption.source,
        });
      } else if (mirror.chapter) {
        this.spatialUI.updateNarrativeCard({
          kind: 'chapter',
          title: `${mirror.chapter.code} · ${mirror.chapter.year}`,
          body: mirror.chapter.title,
          footer: mirror.chapter.subtitle,
        });
      } else if (mirror.toast) {
        this.spatialUI.updateNarrativeCard({
          kind: 'toast',
          body: mirror.toast,
        });
      } else {
        this.spatialUI.updateNarrativeCard(null);
      }
      this.placeSpatialUIInFront(true);
    }

    return out;
  }

  private updateVRWorldInteraction(): void {
    const inter = this.game.interaction;
    const activeSlot = this.activeGrabSlot !== null ? this.controllers.slots[this.activeGrabSlot]! : this.controllers.active;

    // Update non-active controller ray visuals passively
    for (let i = 0; i < 2; i++) {
      const slot = this.controllers.slots[i]!;
      if (!slot.connected || slot === activeSlot) continue;
      this.controllers.setRayVisual(i, 4.5, null, false);
    }

    if (!activeSlot.connected) {
      this.releaseVRGrab();
      return;
    }

    const hitInfo = inter.updateFromRay(activeSlot.ray);
    const highlighted = inter.isTargetHovered || inter.grabbing;
    this.controllers.setRayVisual(
      activeSlot.index,
      hitInfo ? hitInfo.distance : Math.min(inter.reach, 4.5),
      hitInfo ? hitInfo.point : null,
      highlighted,
    );

    const hoveredId = inter.hovered?.id ?? null;
    if (hoveredId && hoveredId !== this.lastHoveredPropId && inter.isTargetHovered) {
      this.lastHoveredPropId = hoveredId;
      this.controllers.pulse(0.16, 18, activeSlot.hand);
    } else if (!hoveredId) {
      this.lastHoveredPropId = null;
    }

    // Trigger or Grip starts interaction
    const pressed = activeSlot.triggerJustPressed || activeSlot.gripJustPressed || activeSlot.primaryJustPressed;
    const held = activeSlot.triggerDown || activeSlot.gripDown || activeSlot.primaryDown;

    if (pressed) {
      if (inter.vrPointerDown(activeSlot.ray)) {
        this.activeGrabSlot = inter.grabbing ? activeSlot.index : null;
        this.controllers.pulse(0.45, 42, activeSlot.hand);
        this.game.gameplay.reportEvent('primary_input');
      } else if (inter.rig && inter.rig.anchor === 'world' && !inter.rig.done) {
        // Check if aiming at target beyond reach
        this.game.camera.getWorldPosition(_camWorldPos);
        const gap = inter.rig.outOfReach(_camWorldPos, inter.reach);
        if (gap !== null && gap > 0) {
          this.controllers.pulse(0.15, 25, activeSlot.hand);
        }
      }
    }

    if (inter.grabbing && (held || this.activeGrabSlot === activeSlot.index)) {
      inter.vrPointerMove(activeSlot.ray, activeSlot.deltaX, activeSlot.deltaY);
      if (!inter.grabbing) {
        this.activeGrabSlot = null;
        this.controllers.pulse(0.55, 65, activeSlot.hand);
      }
    }

    if (!held && this.activeGrabSlot === activeSlot.index) {
      if (inter.grabbing) {
        inter.vrPointerUp();
        this.controllers.pulse(0.22, 20, activeSlot.hand);
      }
      this.activeGrabSlot = null;
    }
  }

  private releaseVRGrab(): void {
    if (this.activeGrabSlot === null) return;
    this.game.interaction.vrPointerUp();
    this.activeGrabSlot = null;
  }

  private computeVRHint(nodeTitle: string | null): { title: string | null; hint: string | null } {
    const inter = this.game.interaction;
    if (this.game.data.playing) return { title: null, hint: null };
    if (inter.grabbing) {
      const carry = inter.rig?.currentStep?.cfg;
      if (carry?.vrCarryRadius) {
        return { title: nodeTitle, hint: `按住扳机或握持键 · ${carry.hint}` };
      }
      return { title: nodeTitle, hint: '移动手柄完成操作 · 松开扳机/握持键释放' };
    }
    if (inter.isTargetHovered) {
      return { title: nodeTitle, hint: '扣动扳机 / 握持键与发光物体交互' };
    }
    const rawHint = inter.hint;
    if (rawHint) {
      // Translate desktop mouse wording smoothly into VR controller wording
      const adapted = rawHint
        .replace(/按住鼠标左键|鼠标左键/g, '按住扳机/握持键')
        .replace(/点击鼠标|点击/g, '瞄准并扣动扳机')
        .replace(/滚动滚轮|滚轮 \/ Q E/g, '上下推右摇杆')
        .replace(/移动鼠标/g, '移动手柄')
        .replace(/按 W 向前移动/g, this.comfort.settings.locomotion === 'teleport' ? '前推左摇杆瞄准传送' : '推动左摇杆向前移动');
      return { title: nodeTitle, hint: adapted };
    }
    return { title: null, hint: null };
  }

  private handleSpatialMenuButton(id: string): void {
    if (id === 'continue') {
      this.spatialMenuOpen = false;
      this.refreshSpatialMenu(false);
      this.game.continueJourney();
    } else if (id === 'new-journey') {
      this.spatialMenuOpen = false;
      this.refreshSpatialMenu(false);
      this.game.newJourney();
    } else if (id === 'resume') {
      this.spatialMenuOpen = false;
      this.refreshSpatialMenu(false);
      this.game.resume();
    } else if (id === 'restart') {
      this.spatialMenuOpen = false;
      this.refreshSpatialMenu(false);
      this.game.restartJourney();
    } else if (id === 'main-menu') {
      this.game.returnToMainMenu();
      this.spatialMenuOpen = true;
      this.placeMenuOnNextFrame = true;
      this.refreshSpatialMenu(false);
    } else if (id === 'recenter') {
      this.recenterView();
    } else if (id === 'exit-vr') {
      void this.exitVR();
    } else if (id === 'toggle-test-scene') {
      this.toggleTestScene();
    } else if (id === 'toggle-fallback') {
      this.setSafeFallback(!this.safeFallback);
    } else if (id === 'toggle-debug') {
      this.setDebugVisible(!this.debugVisible);
    } else if (id.startsWith('quality:')) {
      const tier = id.split(':')[1] as VRQualityTier;
      if (tier === 'low' || tier === 'balanced' || tier === 'ultra') this.setQualityTier(tier);
    } else if (id.startsWith('locomotion:')) {
      const mode = id.split(':')[1] as 'teleport' | 'smooth';
      this.comfort.setSettings({ locomotion: mode });
      this.refreshSpatialMenu(false);
    } else if (id.startsWith('turn:')) {
      const turnMode = id.split(':')[1] as 'snap30' | 'snap45' | 'smooth';
      this.comfort.setSettings({ turnMode });
      this.refreshSpatialMenu(false);
    } else if (id.startsWith('stance:')) {
      const stance = id.split(':')[1] as 'standing' | 'seated';
      this.comfort.setSettings({ stance });
      this.syncRigPose();
      this.refreshSpatialMenu(false);
    }
  }

  private refreshDesktopButtons(): void {
    const presenting = this.isPresenting;
    const supported = this.diagnostics.immersiveVrSupported;

    this.enterBtn.disabled = this.startingSession;
    this.enterBtn.classList.toggle('presenting', presenting);
    this.enterDot.className = 'vr-dot';
    if (this.startingSession) {
      this.enterLabel.textContent = '正在进入 VR…';
    } else if (presenting) {
      this.enterDot.classList.add('presenting');
      this.enterLabel.textContent = '退出 VR (Exit VR)';
    } else if (supported === true) {
      this.enterDot.classList.add('ready');
      this.enterLabel.textContent = '进入 VR (Enter VR)';
    } else if (supported === false) {
      this.enterDot.classList.add('warn');
      this.enterLabel.textContent = 'VR 未就绪 (点击查看)';
    } else {
      this.enterLabel.textContent = '检测 WebXR...';
    }

    const qLabel = this.qualityTier === 'low' ? 'Low' : this.qualityTier === 'balanced' ? 'Balanced' : 'Ultra';
    this.qualityBtn.textContent = `画质: ${qLabel}`;
    this.qualityBtn.title = VR_QUALITY_PROFILES[this.qualityTier].description;
  }

  private updateDesktopDebugDom(): void {
    const s = this.diagnostics.snapshot();
    const errTotal = s.jsErrorCount + s.shaderErrorCount + s.assetErrorCount + s.contextLostCount;
    this.debugGrid.innerHTML = [
      `<div class="vr-debug-kv"><span>FPS:</span> ${s.fps.toFixed(1)} (${s.frameMs.toFixed(1)}ms)</div>`,
      `<div class="vr-debug-kv"><span>Calls/Tris:</span> ${s.drawCalls} / ${(s.triangles / 1000).toFixed(1)}k</div>`,
      `<div class="vr-debug-kv"><span>XR状态:</span> ${s.xrSessionState} (${s.referenceSpaceType})</div>`,
      `<div class="vr-debug-kv"><span>渲染模式:</span> ${s.renderMode}</div>`,
      `<div class="vr-debug-kv"><span>画质档位:</span> ${s.qualityTier.toUpperCase()} (FB:${s.framebufferScale.toFixed(2)})</div>`,
      `<div class="vr-debug-kv"><span>HTTPS/Iframe:</span> ${s.isSecureContext ? 'HTTPS' : 'HTTP'} / ${s.inIframe ? `iframe(${s.xrSpatialTrackingPolicy})` : 'Top'}</div>`,
      `<div class="vr-debug-kv"><span>WebGL:</span> ${s.webglVersion}</div>`,
      `<div class="vr-debug-kv"><span>手柄 L/R:</span> ${s.leftController.connected ? 'L:ON' : 'L:OFF'} | ${s.rightController.connected ? 'R:ON' : 'R:OFF'}</div>`,
      `<div class="vr-debug-kv" style="grid-column:1/-1"><span>GPU:</span> ${s.gpuRenderer}</div>`,
      `<div class="vr-debug-kv ${errTotal > 0 ? 'err' : ''}" style="grid-column:1/-1"><span>异常统计:</span> JS:${s.jsErrorCount} | Shader:${s.shaderErrorCount} | Asset:${s.assetErrorCount} | CtxLost:${s.contextLostCount}</div>`,
    ].join('');

    this.debugLogs.innerHTML = s.recentLogs
      .slice(-24)
      .reverse()
      .map((l) => `<div class="vr-debug-log-${l.level}">[${l.time}] [${l.tag}] ${l.message}</div>`)
      .join('');
  }

  dispose(): void {
    if (this.session) void this.session.end().catch(() => undefined);
    this.picoStereo?.dispose();
    this.picoStereo = null;
    for (const d of this.disposers.splice(0)) d();
    this.controllers.dispose();
    this.comfort.dispose();
    this.spatialUI.dispose();
    this.testScene.dispose();
    this.diagnostics.dispose();
    this.rig.removeFromParent();
    this.trainRig.removeFromParent();
    this.dockEl.remove();
    this.fallbackBanner.remove();
    this.debugModal.remove();
  }
}
