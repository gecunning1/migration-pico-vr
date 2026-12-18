import * as THREE from 'three';
import type { VRComfortSettings } from './VRComfort';
import type { VRDiagnosticSnapshot } from './VRDiagnostics';
import { VR_QUALITY_PROFILES, type VRQualityTier } from './VRQuality';

export type SpatialMenuMode = 'hidden' | 'main' | 'pause';

export interface SpatialButtonRect {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  accent?: boolean;
  active?: boolean;
  danger?: boolean;
}

export interface SpatialMenuState {
  mode: SpatialMenuMode;
  hasSave: boolean;
  chapterLabel: string;
  qualityTier: VRQualityTier;
  comfort: VRComfortSettings;
  safeFallback: boolean;
  debugVisible: boolean;
  inTestScene: boolean;
}

/**
 * World-Space VR UI System (Section 06 & Section 10).
 *
 * Preserves the literary travel-journal visual language of Migration (warm cream paper,
 * sepia ink, amber accents, readable serif/sans typography) while rendering crisp
 * world-space panels at comfortable VR distance (~1.85m) with ray hover & click feedback.
 */
export class VRSpatialUI {
  readonly root = new THREE.Group();
  readonly menuMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  readonly hudMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  readonly narrativeMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  readonly debugMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;

  private readonly menuCanvas: HTMLCanvasElement;
  private readonly menuCtx: CanvasRenderingContext2D;
  private readonly menuTex: THREE.CanvasTexture;
  private buttons: SpatialButtonRect[] = [];
  private hoveredButtonId: string | null = null;
  private lastMenuState: SpatialMenuState | null = null;

  private readonly hudCanvas: HTMLCanvasElement;
  private readonly hudCtx: CanvasRenderingContext2D;
  private readonly hudTex: THREE.CanvasTexture;
  private lastHudKey = '';

  private readonly narrativeCanvas: HTMLCanvasElement;
  private readonly narrativeCtx: CanvasRenderingContext2D;
  private readonly narrativeTex: THREE.CanvasTexture;
  private lastNarrativeKey = '';
  private placeNarrative = true;

  private readonly debugCanvas: HTMLCanvasElement;
  private readonly debugCtx: CanvasRenderingContext2D;
  private readonly debugTex: THREE.CanvasTexture;
  private debugTimer = 0;

  constructor() {
    this.root.name = 'vr-spatial-ui';

    // 1. Main / Pause / Settings World-Space Menu Panel (1.38m x 0.92m at ~1.85m distance)
    this.menuCanvas = document.createElement('canvas');
    this.menuCanvas.width = 1120;
    this.menuCanvas.height = 760;
    this.menuCtx = this.menuCanvas.getContext('2d')!;
    this.menuTex = new THREE.CanvasTexture(this.menuCanvas);
    this.menuTex.colorSpace = THREE.SRGBColorSpace;
    this.menuTex.anisotropy = 4;
    this.menuMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1.38, 0.94),
      new THREE.MeshBasicMaterial({ map: this.menuTex, transparent: true, side: THREE.DoubleSide, depthTest: false }),
    );
    this.menuMesh.position.set(0, 1.48, -1.85);
    this.menuMesh.renderOrder = 900;
    this.menuMesh.visible = false;
    this.root.add(this.menuMesh);

    // 2. Floating interaction prompt.
    this.hudCanvas = document.createElement('canvas');
    this.hudCanvas.width = 1024;
    this.hudCanvas.height = 180;
    this.hudCtx = this.hudCanvas.getContext('2d')!;
    this.hudTex = new THREE.CanvasTexture(this.hudCanvas);
    this.hudTex.colorSpace = THREE.SRGBColorSpace;
    this.hudMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1.25, 0.22),
      new THREE.MeshBasicMaterial({ map: this.hudTex, transparent: true, depthTest: false, depthWrite: false, toneMapped: false }),
    );
    this.hudMesh.position.set(0, 0.96, -1.95);
    this.hudMesh.rotation.x = -0.16;
    this.hudMesh.renderOrder = 880;
    this.hudMesh.visible = false;
    this.root.add(this.hudMesh);

    // 2b. Floating narrative text for content that normally appears in the HTML interface.
    this.narrativeCanvas = document.createElement('canvas');
    this.narrativeCanvas.width = 1024;
    this.narrativeCanvas.height = 340;
    this.narrativeCtx = this.narrativeCanvas.getContext('2d')!;
    this.narrativeTex = new THREE.CanvasTexture(this.narrativeCanvas);
    this.narrativeTex.colorSpace = THREE.SRGBColorSpace;
    this.narrativeMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1.42, 0.47),
      new THREE.MeshBasicMaterial({ map: this.narrativeTex, transparent: true, depthTest: false, depthWrite: false, toneMapped: false }),
    );
    this.narrativeMesh.position.set(0, 1.78, -2.05);
    this.narrativeMesh.renderOrder = 885;
    this.narrativeMesh.visible = false;
    this.root.add(this.narrativeMesh);

    // 3. In-VR Floating Debug Telemetry Panel (off to upper-left at 1.9m so player can inspect FPS & logs live)
    this.debugCanvas = document.createElement('canvas');
    this.debugCanvas.width = 760;
    this.debugCanvas.height = 640;
    this.debugCtx = this.debugCanvas.getContext('2d')!;
    this.debugTex = new THREE.CanvasTexture(this.debugCanvas);
    this.debugTex.colorSpace = THREE.SRGBColorSpace;
    this.debugMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.88, 0.74),
      new THREE.MeshBasicMaterial({ map: this.debugTex, transparent: true, side: THREE.DoubleSide, depthTest: false }),
    );
    this.debugMesh.position.set(-1.18, 1.56, -1.72);
    this.debugMesh.rotation.y = 0.42;
    this.debugMesh.renderOrder = 890;
    this.debugMesh.visible = false;
    this.root.add(this.debugMesh);
    for (const panel of [this.menuMesh, this.hudMesh, this.narrativeMesh, this.debugMesh]) {
      Object.assign(panel.material, { defines: { WORLD_FOLD_OFF: '' } });
    }
  }

  /** Keep reading panels within the gaze while the player looks down at a prop. */
  placeComfortably(eyeLocalPos: THREE.Vector3, eyeLocalForward: THREE.Vector3, onlyHud = false): void {
    const yaw = Math.hypot(eyeLocalForward.x, eyeLocalForward.z) > 1e-4
      ? Math.atan2(-eyeLocalForward.x, -eyeLocalForward.z)
      : this.narrativeMesh.rotation.y;
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const baseY = eyeLocalPos.y;

    if (!onlyHud) {
      const dist = 1.85;
      this.menuMesh.position.set(
        eyeLocalPos.x - sin * dist,
        baseY - 0.06,
        eyeLocalPos.z - cos * dist,
      );
      this.menuMesh.rotation.set(0, yaw, 0);

      // Place debug panel neatly to the left of the menu
      const leftAngle = yaw + 0.56;
      this.debugMesh.position.set(
        eyeLocalPos.x - Math.sin(leftAngle) * 1.92,
        baseY + 0.04,
        eyeLocalPos.z - Math.cos(leftAngle) * 1.92,
      );
      this.debugMesh.rotation.set(0, leftAngle - 0.14, 0);
    }

    const pitch = Math.asin(THREE.MathUtils.clamp(eyeLocalForward.y, -1, 1));
    const cosPitch = Math.cos(pitch);
    const sinPitch = Math.sin(pitch);
    const place = (panel: THREE.Mesh, distance: number, offset: number, lateral = 0) => {
      const forward = distance * cosPitch - offset * sinPitch;
      panel.position.set(
        eyeLocalPos.x - sin * forward + cos * lateral,
        baseY + distance * sinPitch + offset * cosPitch,
        eyeLocalPos.z - cos * forward - sin * lateral,
      );
      panel.rotation.set(pitch, yaw, 0, 'YXZ');
    };
    place(this.hudMesh, 2.05, -1.25);

    if (!this.narrativeMesh.visible) return;
    const dx = this.narrativeMesh.position.x - eyeLocalPos.x;
    const dy = this.narrativeMesh.position.y - baseY;
    const dz = this.narrativeMesh.position.z - eyeLocalPos.z;
    const along = -sin * dx - cos * dz;
    const forward = along * cosPitch + dy * sinPitch;
    const below = dy * cosPitch - along * sinPitch;
    const lateral = cos * dx - sin * dz;
    if (this.placeNarrative || !onlyHud || forward < 1.4 || forward > 3
      || below > -0.28 * forward || below < -0.70 * forward || Math.abs(lateral) > 0.48 * forward) {
      place(this.narrativeMesh, 2.10, -0.88, -0.23);
      this.placeNarrative = false;
    }
  }

  renderMenu(state: SpatialMenuState): void {
    this.lastMenuState = state;
    this.menuMesh.visible = state.mode !== 'hidden';
    this.debugMesh.visible = state.debugVisible;
    if (state.mode === 'hidden') {
      this.buttons = [];
      this.hoveredButtonId = null;
      return;
    }

    const ctx = this.menuCtx;
    const W = this.menuCanvas.width;
    const H = this.menuCanvas.height;
    ctx.clearRect(0, 0, W, H);

    // Warm travel-journal paper card background
    this.roundRect(ctx, 14, 14, W - 28, H - 28, 28);
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, 'rgba(249, 241, 224, 0.96)');
    grad.addColorStop(1, 'rgba(235, 221, 196, 0.96)');
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#7c5c3e';
    ctx.stroke();

    // Inner hairline border
    this.roundRect(ctx, 30, 30, W - 60, H - 60, 18);
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(124, 92, 62, 0.35)';
    ctx.stroke();

    // Header
    ctx.fillStyle = '#2b2118';
    ctx.font = 'bold 46px "LifeSerif", "Songti SC", "PingFang SC", serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(state.mode === 'main' ? '迁徙 · MIGRATION VR' : '旅途手记 · VR 暂停菜单', 64, 88);

    ctx.fillStyle = '#6f5238';
    ctx.font = '24px "PingFang SC", "Microsoft YaHei", sans-serif';
    const sub = state.mode === 'main'
      ? '扳机选择 · A/X 开始或继续 · 按下摇杆重置菜单'
      : state.chapterLabel || '按手柄 B / Y 键随时开关此面板';
    ctx.fillText(sub, 64, 134);

    // Divider line
    ctx.strokeStyle = 'rgba(124, 92, 62, 0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(60, 166);
    ctx.lineTo(W - 60, 166);
    ctx.stroke();

    const btns: SpatialButtonRect[] = [];

    // Left column: Primary Actions
    ctx.fillStyle = '#5c432d';
    ctx.font = 'bold 24px "PingFang SC", sans-serif';
    ctx.fillText('旅程控制', 64, 204);

    if (state.mode === 'main') {
      let y = 232;
      if (state.hasSave) {
        btns.push({ id: 'continue', label: '继续旅程 · Continue', x: 64, y, w: 430, h: 74, accent: true });
        y += 92;
      }
      btns.push({ id: 'new-journey', label: '开始新旅程 · New Journey', x: 64, y, w: 430, h: 74, accent: !state.hasSave });
      y += 92;
      btns.push({ id: 'toggle-test-scene', label: state.inTestScene ? '返回正式游戏世界' : '进入 VR 防黑屏测试场景', x: 64, y, w: 430, h: 68 });
      y += 86;
      btns.push({ id: 'recenter', label: '重置视角 / 校准高度', x: 64, y, w: 430, h: 68 });
      y += 86;
      btns.push({ id: 'exit-vr', label: '退出 VR 返回桌面模式', x: 64, y, w: 430, h: 68, danger: true });
    } else {
      btns.push({ id: 'resume', label: '继续前进 · Resume', x: 64, y: 232, w: 430, h: 74, accent: true });
      btns.push({ id: 'recenter', label: '重置视角 / 校准高度', x: 64, y: 324, w: 430, h: 66 });
      btns.push({ id: 'restart', label: '重新开始旅程 · Restart', x: 64, y: 406, w: 430, h: 66 });
      btns.push({ id: 'main-menu', label: '返回主菜单 · Main Menu', x: 64, y: 488, w: 430, h: 66 });
      btns.push({ id: 'exit-vr', label: '退出 VR · Exit VR', x: 64, y: 570, w: 430, h: 66, danger: true });
    }

    // Right column: Quality, Comfort & Anti-Black-Screen
    const rx = 540;
    ctx.fillStyle = '#5c432d';
    ctx.font = 'bold 24px "PingFang SC", sans-serif';
    ctx.fillText('画质分级（三档）', rx, 204);

    const tiers: VRQualityTier[] = ['low', 'balanced', 'ultra'];
    const tierW = 164;
    tiers.forEach((tier, i) => {
      const label = tier === 'low' ? 'Low 兼容' : tier === 'balanced' ? 'Balanced' : 'Ultra 高';
      btns.push({
        id: `quality:${tier}`,
        label,
        x: rx + i * (tierW + 12),
        y: 232,
        w: tierW,
        h: 64,
        active: state.qualityTier === tier,
      });
    });

    ctx.fillStyle = '#6f5238';
    ctx.font = '19px "PingFang SC", sans-serif';
    ctx.fillText(VR_QUALITY_PROFILES[state.qualityTier].labelZh, rx, 316);

    ctx.fillStyle = '#5c432d';
    ctx.font = 'bold 24px "PingFang SC", sans-serif';
    ctx.fillText('防眩晕与舒适设置', rx, 362);

    btns.push({
      id: 'locomotion:teleport',
      label: '传送移动 (推荐)',
      x: rx,
      y: 388,
      w: 252,
      h: 60,
      active: state.comfort.locomotion === 'teleport',
    });
    btns.push({
      id: 'locomotion:smooth',
      label: '连续移动 (摇杆)',
      x: rx + 264,
      y: 388,
      w: 252,
      h: 60,
      active: state.comfort.locomotion === 'smooth',
    });

    btns.push({
      id: 'turn:snap30',
      label: '分段转向 30°',
      x: rx,
      y: 462,
      w: 164,
      h: 58,
      active: state.comfort.turnMode === 'snap30',
    });
    btns.push({
      id: 'turn:snap45',
      label: '分段转向 45°',
      x: rx + 176,
      y: 462,
      w: 164,
      h: 58,
      active: state.comfort.turnMode === 'snap45',
    });
    btns.push({
      id: 'turn:smooth',
      label: '平滑转向',
      x: rx + 352,
      y: 462,
      w: 164,
      h: 58,
      active: state.comfort.turnMode === 'smooth',
    });

    btns.push({
      id: 'stance:standing',
      label: '站姿游玩',
      x: rx,
      y: 534,
      w: 252,
      h: 56,
      active: state.comfort.stance === 'standing',
    });
    btns.push({
      id: 'stance:seated',
      label: '坐姿游玩 (+视角高度)',
      x: rx + 264,
      y: 534,
      w: 252,
      h: 56,
      active: state.comfort.stance === 'seated',
    });

    // Bottom diagnostic & fallback toggles
    btns.push({
      id: 'toggle-fallback',
      label: state.safeFallback ? '降级基础渲染: 已开启' : '降级基础渲染: 关闭',
      x: rx,
      y: 606,
      w: 252,
      h: 56,
      active: state.safeFallback,
    });
    btns.push({
      id: 'toggle-debug',
      label: state.debugVisible ? 'Debug 面板: 显示中' : 'Debug 面板: 隐藏',
      x: rx + 264,
      y: 606,
      w: 252,
      h: 56,
      active: state.debugVisible,
    });

    // Controls footer
    ctx.fillStyle = '#6f5238';
    ctx.font = '20px "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('扳机键：点击/交互  |  握持键：抓取物体  |  左摇杆：传送/移动  |  右摇杆：转向  |  B/Y键：菜单', W / 2, H - 46);

    // Render all buttons
    this.buttons = btns;
    for (const b of btns) {
      const hovered = b.id === this.hoveredButtonId;
      this.roundRect(ctx, b.x, b.y, b.w, b.h, 14);
      if (b.danger) {
        ctx.fillStyle = hovered ? '#b84038' : '#94352f';
      } else if (b.accent) {
        ctx.fillStyle = hovered ? '#c97f32' : '#a86422';
      } else if (b.active) {
        ctx.fillStyle = hovered ? '#3e7a57' : '#2d6143';
      } else {
        ctx.fillStyle = hovered ? '#e6d3b1' : '#f3e7cf';
      }
      ctx.fill();
      ctx.lineWidth = hovered ? 4 : 2;
      ctx.strokeStyle = hovered ? '#ffd97d' : b.accent || b.active || b.danger ? '#fff5dc' : '#9c7b57';
      ctx.stroke();

      ctx.fillStyle = b.accent || b.active || b.danger ? '#fff9ef' : '#2b2118';
      ctx.font = 'bold 23px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.label, b.x + b.w / 2, b.y + b.h / 2);
    }

    this.menuTex.needsUpdate = true;
  }

  private drawFloatingText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color = '#fff7ea'): void {
    ctx.lineJoin = 'round';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(26, 20, 16, 0.88)';
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  /** Update floating hints and chapter names. */
  updateSpatialHud(title: string | null, hint: string | null): void {
    const key = `${title ?? ''}|${hint ?? ''}`;
    if (key === this.lastHudKey) return;
    this.lastHudKey = key;
    if (!title && !hint) {
      this.hudMesh.visible = false;
      return;
    }
    this.hudMesh.visible = true;
    const ctx = this.hudCtx;
    const W = this.hudCanvas.width;
    const H = this.hudCanvas.height;
    ctx.clearRect(0, 0, W, H);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (title && hint) {
      ctx.font = 'bold 30px "LifeSerif", "PingFang SC", serif';
      this.drawFloatingText(ctx, title, W / 2, 64, '#ffd9a3');
      ctx.font = '26px "PingFang SC", "Microsoft YaHei", sans-serif';
      this.drawFloatingText(ctx, hint, W / 2, 118);
    } else {
      ctx.font = 'bold 30px "PingFang SC", "Microsoft YaHei", sans-serif';
      this.drawFloatingText(ctx, hint || title || '', W / 2, H / 2);
    }
    this.hudTex.needsUpdate = true;
  }

  /**
   * World-space narrative mirror for DOM-only content invisible inside WebXR immersive-vr:
   * Prologue poetic title lines, Chapter cards, Data visualization captions, Toasts, and Ending credits.
   */
  updateNarrativeCard(
    card: {
      kind: 'prologue' | 'chapter' | 'caption' | 'toast' | 'ending';
      title?: string;
      body: string;
      footer?: string;
      opacity?: number;
    } | null,
  ): void {
    if (!card || (card.opacity ?? 1) <= 0.02) {
      this.narrativeMesh.visible = false;
      return;
    }
    if (!this.narrativeMesh.visible) this.placeNarrative = true;
    this.narrativeMesh.visible = true;
    this.narrativeMesh.material.opacity = Math.min(1, Math.max(0, card.opacity ?? 1));
    const key = `${card.kind}|${card.title ?? ''}|${card.body}|${card.footer ?? ''}`;
    if (key === this.lastNarrativeKey) return;
    this.lastNarrativeKey = key;
    this.placeNarrative = true;

    const ctx = this.narrativeCtx;
    const W = this.narrativeCanvas.width;
    const H = this.narrativeCanvas.height;
    ctx.clearRect(0, 0, W, H);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    if (card.title) {
      ctx.font = 'bold 34px "LifeSerif", "Songti SC", "PingFang SC", serif';
      this.drawFloatingText(ctx, card.title, W / 2, 74, '#ffd9a3');
    }

    // Automatic CJK/Latin line wrap for body text
    const literary = card.kind === 'prologue' || card.kind === 'chapter';
    const size = literary ? 36 : 29;
    const font = (pixels: number) => literary
      ? `bold ${pixels}px "LifeSerif", "Songti SC", "PingFang SC", serif`
      : `${pixels}px "PingFang SC", "Microsoft YaHei", sans-serif`;
    ctx.font = font(size);
    const maxW = W - 110;
    const lines: string[] = [];
    let current = '';
    for (const ch of card.body) {
      const test = current + ch;
      if (ctx.measureText(test).width > maxW && current.length > 0) {
        lines.push(current);
        current = ch;
      } else {
        current = test;
      }
    }
    if (current) lines.push(current);
    const top = card.title ? 108 : 32;
    const bottom = H - (card.footer ? 72 : 32);
    const lineHeight = Math.min(literary ? 48 : 40, (bottom - top) / Math.max(1, lines.length));
    ctx.font = font(Math.min(size, Math.floor(lineHeight * 0.86)));
    const startY = (top + bottom - (lines.length - 1) * lineHeight) / 2;
    for (let i = 0; i < lines.length; i++) {
      this.drawFloatingText(ctx, lines[i]!, W / 2, startY + i * lineHeight);
    }

    if (card.footer) {
      ctx.font = '21px "PingFang SC", "Microsoft YaHei", sans-serif';
      this.drawFloatingText(ctx, card.footer, W / 2, H - 50, '#ffe0b8');
    }

    this.narrativeTex.needsUpdate = true;
  }

  /** Refresh floating in-VR debug telemetry panel at ~4 Hz. */
  updateDebugPanel(dt: number, snap: VRDiagnosticSnapshot): void {
    if (!this.debugMesh.visible) return;
    this.debugTimer += dt;
    if (this.debugTimer < 0.25) return;
    this.debugTimer = 0;

    const ctx = this.debugCtx;
    const W = this.debugCanvas.width;
    const H = this.debugCanvas.height;
    ctx.clearRect(0, 0, W, H);

    this.roundRect(ctx, 8, 8, W - 16, H - 16, 18);
    ctx.fillStyle = 'rgba(10, 16, 24, 0.90)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#6ec6ff';
    ctx.stroke();

    ctx.fillStyle = '#ffd97d';
    ctx.font = 'bold 26px Consolas, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('VR DEBUG TELEMETRY (PICO / WebXR)', 28, 26);

    const lines = [
      `FPS: ${snap.fps.toFixed(1)}  |  Frame: ${snap.frameMs.toFixed(1)} ms`,
      `DrawCalls: ${snap.drawCalls}  |  Tris: ${(snap.triangles / 1000).toFixed(1)}k`,
      `Geo: ${snap.geometries}  |  Tex: ${snap.textures}`,
      `Mode: ${snap.renderMode}  |  Quality: ${snap.qualityTier.toUpperCase()}`,
      `XR: ${snap.xrSessionState}  |  Ref: ${snap.referenceSpaceType}`,
      `FBScale: ${snap.framebufferScale.toFixed(2)}  |  Foveation: ${snap.foveation.toFixed(2)}`,
      `GPU: ${snap.webglVersion} ${snap.gpuRenderer.slice(0, 34)}`,
      `L-Ctrl: ${snap.leftController.connected ? `OK T:${snap.leftController.trigger.toFixed(1)} G:${snap.leftController.grip.toFixed(1)}` : 'DISCONNECTED'}`,
      `R-Ctrl: ${snap.rightController.connected ? `OK T:${snap.rightController.trigger.toFixed(1)} G:${snap.rightController.grip.toFixed(1)}` : 'DISCONNECTED'}`,
      `Errs: JS:${snap.jsErrorCount} Shdr:${snap.shaderErrorCount} Asset:${snap.assetErrorCount} CtxLost:${snap.contextLostCount}`,
      '--- Recent Events ---',
      ...snap.recentLogs.slice(-7).map((l) => `[${l.tag}] ${l.message.slice(0, 52)}`),
    ];

    ctx.font = '20px Consolas, "PingFang SC", monospace';
    let y = 68;
    for (const line of lines) {
      ctx.fillStyle = line.startsWith('Errs:') && (snap.jsErrorCount + snap.shaderErrorCount + snap.contextLostCount > 0)
        ? '#ff7b7b'
        : line.startsWith('---')
          ? '#6ec6ff'
          : '#e6f2ff';
      ctx.fillText(line, 28, y);
      y += 30;
    }
    this.debugTex.needsUpdate = true;
  }

  /** Raycast against the spatial menu panel; updates hover highlight and returns hit info. */
  intersectMenu(raycaster: THREE.Raycaster): { buttonId: string | null; point: THREE.Vector3; distance: number } | null {
    if (!this.menuMesh.visible) return null;
    this.menuMesh.updateWorldMatrix(true, false);
    const hits = raycaster.intersectObject(this.menuMesh, false);
    const hit = hits[0];
    if (!hit || !hit.uv) {
      if (this.hoveredButtonId !== null && this.lastMenuState) {
        this.hoveredButtonId = null;
        this.renderMenu(this.lastMenuState);
      }
      return null;
    }
    const cx = hit.uv.x * this.menuCanvas.width;
    const cy = (1 - hit.uv.y) * this.menuCanvas.height;
    let found: string | null = null;
    for (const b of this.buttons) {
      if (cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h) {
        found = b.id;
        break;
      }
    }
    if (found !== this.hoveredButtonId && this.lastMenuState) {
      this.hoveredButtonId = found;
      this.renderMenu(this.lastMenuState);
    }
    return { buttonId: found, point: hit.point.clone(), distance: hit.distance };
  }

  private roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  dispose(): void {
    this.menuTex.dispose();
    this.hudTex.dispose();
    this.narrativeTex.dispose();
    this.debugTex.dispose();
    this.menuMesh.geometry.dispose();
    this.menuMesh.material.dispose();
    this.hudMesh.geometry.dispose();
    this.hudMesh.material.dispose();
    this.narrativeMesh.geometry.dispose();
    this.narrativeMesh.material.dispose();
    this.debugMesh.geometry.dispose();
    this.debugMesh.material.dispose();
    this.root.removeFromParent();
  }
}
