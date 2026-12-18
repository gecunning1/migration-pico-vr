import type * as THREE from 'three';
import { detectVRRuntimeHint, type VRQualityTier, type VRRuntimeHint } from './VRQuality';

export type VRRenderMode = 'Desktop' | 'VR-Standard' | 'VR-SafeFallback' | 'VR-TestScene';
export type XRSessionState = 'idle' | 'checking' | 'starting' | 'presenting' | 'ended' | 'unsupported' | 'error';

export interface VRLogEntry {
  time: string;
  ts: number;
  level: 'info' | 'warn' | 'error';
  tag: string;
  message: string;
}

export interface ControllerDebugSnapshot {
  connected: boolean;
  handedness: string;
  profiles: string[];
  trigger: number;
  grip: number;
  axes: [number, number];
  haptics: boolean;
}

export interface VRDiagnosticSnapshot {
  timestamp: string;
  userAgent: string;
  runtimeHint: VRRuntimeHint;
  isSecureContext: boolean;
  protocol: string;
  inIframe: boolean;
  xrSpatialTrackingPolicy: 'allowed' | 'disallowed' | 'unknown';
  navigatorXrPresent: boolean;
  immersiveVrSupported: boolean | null;
  xrSessionState: XRSessionState;
  referenceSpaceType: string;
  framebufferScale: number;
  foveation: number;
  renderMode: VRRenderMode;
  qualityTier: VRQualityTier;
  fps: number;
  frameMs: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  webglVersion: string;
  gpuVendor: string;
  gpuRenderer: string;
  maxTextureSize: number;
  contextLostCount: number;
  contextLostNow: boolean;
  shaderErrorCount: number;
  assetErrorCount: number;
  jsErrorCount: number;
  consecutiveVrRenderErrors: number;
  leftController: ControllerDebugSnapshot;
  rightController: ControllerDebugSnapshot;
  recentLogs: VRLogEntry[];
}

const MAX_LOGS = 240;

function emptyController(): ControllerDebugSnapshot {
  return {
    connected: false,
    handedness: 'none',
    profiles: [],
    trigger: 0,
    grip: 0,
    axes: [0, 0],
    haptics: false,
  };
}

function nowLabel(): string {
  const d = new Date();
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/**
 * Comprehensive VR & WebGL Diagnostics System (Section 04 & Section 10).
 * Tracks FPS, frame time, draw calls, triangles, GPU/WebGL info, XR session state,
 * controller state, shader/asset/context-lost/JS errors, and exports diagnostic logs.
 */
export class VRDiagnostics {
  readonly logs: VRLogEntry[] = [];
  xrSessionState: XRSessionState = 'checking';
  immersiveVrSupported: boolean | null = null;
  referenceSpaceType = 'none';
  framebufferScale = 1.0;
  foveation = 0;
  renderMode: VRRenderMode = 'Desktop';
  qualityTier: VRQualityTier = 'balanced';
  fps = 0;
  frameMs = 0;
  drawCalls = 0;
  triangles = 0;
  geometries = 0;
  textures = 0;
  webglVersion = 'unknown';
  gpuVendor = 'unknown';
  gpuRenderer = 'unknown';
  maxTextureSize = 0;
  contextLostCount = 0;
  contextLostNow = false;
  shaderErrorCount = 0;
  assetErrorCount = 0;
  jsErrorCount = 0;
  consecutiveVrRenderErrors = 0;
  leftController: ControllerDebugSnapshot = emptyController();
  rightController: ControllerDebugSnapshot = emptyController();

  private readonly disposers: Array<() => void> = [];
  private fpsAcc = 0;
  private fpsFrames = 0;
  private originalConsoleError: typeof console.error | null = null;

  constructor() {
    this.installGlobalHooks();
  }

  log(level: VRLogEntry['level'], tag: string, message: string): void {
    const entry: VRLogEntry = {
      time: nowLabel(),
      ts: Date.now(),
      level,
      tag,
      message,
    };
    this.logs.push(entry);
    if (this.logs.length > MAX_LOGS) this.logs.splice(0, this.logs.length - MAX_LOGS);
  }

  info(tag: string, message: string): void {
    this.log('info', tag, message);
  }

  warn(tag: string, message: string): void {
    this.log('warn', tag, message);
  }

  error(tag: string, message: string): void {
    this.log('error', tag, message);
  }

  attachRenderer(renderer: THREE.WebGLRenderer): void {
    try {
      const gl = renderer.getContext();
      this.webglVersion = gl instanceof WebGL2RenderingContext ? 'WebGL 2.0' : 'WebGL 1.0';
      this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (ext) {
        this.gpuVendor = String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) ?? 'unknown');
        this.gpuRenderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? 'unknown');
      } else {
        this.gpuVendor = String(gl.getParameter(gl.VENDOR) ?? 'unknown');
        this.gpuRenderer = String(gl.getParameter(gl.RENDERER) ?? 'unknown');
      }
      this.info('WEBGL', `${this.webglVersion} | GPU: ${this.gpuRenderer} | MaxTex: ${this.maxTextureSize}`);

      const canvas = renderer.domElement;
      const onLost = (e: Event) => {
        e.preventDefault();
        this.contextLostCount++;
        this.contextLostNow = true;
        this.error('WEBGL', `WebGL Context Lost (#${this.contextLostCount})`);
      };
      const onRestored = () => {
        this.contextLostNow = false;
        this.info('WEBGL', 'WebGL Context Restored');
      };
      canvas.addEventListener('webglcontextlost', onLost, false);
      canvas.addEventListener('webglcontextrestored', onRestored, false);
      this.disposers.push(() => {
        canvas.removeEventListener('webglcontextlost', onLost, false);
        canvas.removeEventListener('webglcontextrestored', onRestored, false);
      });
    } catch (err) {
      this.error('WEBGL', `Failed to inspect WebGL context: ${String(err)}`);
    }
  }

  updateFrameStats(dtSeconds: number, frameMs: number, renderer: THREE.WebGLRenderer): void {
    if (dtSeconds > 0 && dtSeconds < 1.0) {
      this.fpsAcc += dtSeconds;
      this.fpsFrames++;
      this.frameMs = this.frameMs === 0 ? frameMs : this.frameMs * 0.88 + frameMs * 0.12;
      if (this.fpsAcc >= 0.5) {
        this.fps = this.fpsFrames / this.fpsAcc;
        this.fpsAcc = 0;
        this.fpsFrames = 0;
      }
    }
    const info = renderer.info;
    this.drawCalls = info.render.calls;
    this.triangles = info.render.triangles;
    this.geometries = info.memory.geometries;
    this.textures = info.memory.textures;
  }

  checkIframeSpatialPolicy(): 'allowed' | 'disallowed' | 'unknown' {
    try {
      const doc = document as Document & {
        featurePolicy?: { allowsFeature?: (f: string) => boolean };
        permissionsPolicy?: { allowsFeature?: (f: string) => boolean };
      };
      const policy = doc.permissionsPolicy ?? doc.featurePolicy;
      if (policy && typeof policy.allowsFeature === 'function') {
        return policy.allowsFeature('xr-spatial-tracking') ? 'allowed' : 'disallowed';
      }
    } catch {
      /* ignore */
    }
    return 'unknown';
  }

  snapshot(): VRDiagnosticSnapshot {
    let inIframe = false;
    try {
      inIframe = window.self !== window.top;
    } catch {
      inIframe = true;
    }
    return {
      timestamp: new Date().toISOString(),
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      runtimeHint: detectVRRuntimeHint(),
      isSecureContext: typeof window !== 'undefined' ? window.isSecureContext : false,
      protocol: typeof location !== 'undefined' ? location.protocol : '',
      inIframe,
      xrSpatialTrackingPolicy: this.checkIframeSpatialPolicy(),
      navigatorXrPresent: typeof navigator !== 'undefined' && 'xr' in navigator,
      immersiveVrSupported: this.immersiveVrSupported,
      xrSessionState: this.xrSessionState,
      referenceSpaceType: this.referenceSpaceType,
      framebufferScale: this.framebufferScale,
      foveation: this.foveation,
      renderMode: this.renderMode,
      qualityTier: this.qualityTier,
      fps: Math.round(this.fps * 10) / 10,
      frameMs: Math.round(this.frameMs * 10) / 10,
      drawCalls: this.drawCalls,
      triangles: this.triangles,
      geometries: this.geometries,
      textures: this.textures,
      webglVersion: this.webglVersion,
      gpuVendor: this.gpuVendor,
      gpuRenderer: this.gpuRenderer,
      maxTextureSize: this.maxTextureSize,
      contextLostCount: this.contextLostCount,
      contextLostNow: this.contextLostNow,
      shaderErrorCount: this.shaderErrorCount,
      assetErrorCount: this.assetErrorCount,
      jsErrorCount: this.jsErrorCount,
      consecutiveVrRenderErrors: this.consecutiveVrRenderErrors,
      leftController: { ...this.leftController, axes: [...this.leftController.axes] as [number, number] },
      rightController: { ...this.rightController, axes: [...this.rightController.axes] as [number, number] },
      recentLogs: this.logs.slice(-80),
    };
  }

  formatTextReport(): string {
    const s = this.snapshot();
    const lines = [
      '=== Migration VR Diagnostic Report ===',
      `Time: ${s.timestamp}`,
      `Runtime Hint: ${s.runtimeHint} | SecureContext(HTTPS): ${s.isSecureContext} (${s.protocol})`,
      `Iframe: ${s.inIframe} | xr-spatial-tracking policy: ${s.xrSpatialTrackingPolicy}`,
      `WebXR: navigator.xr=${s.navigatorXrPresent} | immersive-vr=${String(s.immersiveVrSupported)} | Session=${s.xrSessionState} | RefSpace=${s.referenceSpaceType}`,
      `Render: mode=${s.renderMode} | quality=${s.qualityTier} | fbScale=${s.framebufferScale.toFixed(2)} | foveation=${s.foveation.toFixed(2)}`,
      `Perf: FPS=${s.fps.toFixed(1)} | frame=${s.frameMs.toFixed(1)}ms | calls=${s.drawCalls} | tris=${(s.triangles / 1000).toFixed(1)}k | geo=${s.geometries} | tex=${s.textures}`,
      `GPU: ${s.webglVersion} | ${s.gpuVendor} / ${s.gpuRenderer} | maxTex=${s.maxTextureSize}`,
      `Controllers: L=${s.leftController.connected ? `ON(trig:${s.leftController.trigger.toFixed(2)},grip:${s.leftController.grip.toFixed(2)})` : 'OFF'} | R=${s.rightController.connected ? `ON(trig:${s.rightController.trigger.toFixed(2)},grip:${s.rightController.grip.toFixed(2)})` : 'OFF'}`,
      `Errors: JS=${s.jsErrorCount} | Shader=${s.shaderErrorCount} | Asset=${s.assetErrorCount} | ContextLost=${s.contextLostCount} | VRRenderErr=${s.consecutiveVrRenderErrors}`,
      '--- Recent Logs ---',
      ...s.recentLogs.map((l) => `[${l.time}] [${l.level.toUpperCase()}] [${l.tag}] ${l.message}`),
    ];
    return lines.join('\n');
  }

  async copyReportToClipboard(): Promise<boolean> {
    const text = this.formatTextReport();
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        this.info('DEBUG', 'Diagnostic log copied to clipboard');
        return true;
      }
    } catch {
      /* fallback below */
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      this.info('DEBUG', ok ? 'Diagnostic log copied (fallback)' : 'Clipboard copy unavailable');
      return ok;
    } catch {
      return false;
    }
  }

  exportReportFile(): void {
    const payload = JSON.stringify(this.snapshot(), null, 2);
    const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `migration-vr-debug-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    this.info('DEBUG', 'Exported diagnostic JSON file');
  }

  private installGlobalHooks(): void {
    const onError = (e: ErrorEvent) => {
      this.jsErrorCount++;
      this.error('JS', `${e.message} (${e.filename || 'inline'}:${e.lineno || 0})`);
    };
    const onRejection = (e: PromiseRejectionEvent) => {
      const msg = e.reason instanceof Error ? e.reason.message : String(e.reason);
      if (/fetch|load|glb|gltf|audio|texture|404|network/i.test(msg)) {
        this.assetErrorCount++;
        this.error('ASSET', `Unhandled asset rejection: ${msg}`);
      } else {
        this.jsErrorCount++;
        this.error('PROMISE', msg);
      }
    };
    const onResourceError = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (!target || target === (window as unknown as HTMLElement)) return;
      const src = (target as HTMLImageElement).src || (target as HTMLLinkElement).href;
      if (src) {
        this.assetErrorCount++;
        this.error('ASSET', `Failed to load resource: ${src}`);
      }
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    window.addEventListener('error', onResourceError, true);

    // Non-destructive console.error tap to capture Three.js WebGL shader/program errors.
    this.originalConsoleError = console.error;
    const orig = this.originalConsoleError;
    console.error = (...args: unknown[]) => {
      const joined = args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ');
      if (/THREE\.WebGLProgram|Shader Error|GL_INVALID|FRAGMENT|VERTEX|compile/i.test(joined)) {
        this.shaderErrorCount++;
        this.error('SHADER', joined.slice(0, 260));
      } else if (/Failed to load|GLTFLoader|Audio|model/i.test(joined)) {
        this.assetErrorCount++;
        this.error('ASSET', joined.slice(0, 240));
      }
      orig.apply(console, args);
    };

    this.disposers.push(() => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
      window.removeEventListener('error', onResourceError, true);
      if (this.originalConsoleError) {
        console.error = this.originalConsoleError;
        this.originalConsoleError = null;
      }
    });
  }

  dispose(): void {
    for (const d of this.disposers.splice(0)) d();
  }
}
