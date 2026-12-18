import * as THREE from 'three';
import { VRControllers } from './VRControllers';
import { VRDiagnostics } from './VRDiagnostics';
import { VRTestScene } from './VRTestScene';

/**
 * Standalone Minimal Anti-Black-Screen WebXR Verification Entry (`vr-test.html`).
 *
 * Completely independent of iframes, post-processing, custom shaders, or game assets.
 * Designed for immediate PICO 4 Ultra Enterprise / PCVR OpenXR stereo verification.
 */

const root = document.getElementById('vr-test-app')!;
const statusEl = document.getElementById('vr-status')!;
const enterBtn = document.getElementById('btn-enter-vr') as HTMLButtonElement;
const hapticsBtn = document.getElementById('btn-haptics') as HTMLButtonElement;
const copyBtn = document.getElementById('btn-copy-log') as HTMLButtonElement;
const exportBtn = document.getElementById('btn-export-log') as HTMLButtonElement;
const diagEl = document.getElementById('vr-diag')!;

const diagnostics = new VRDiagnostics();
diagnostics.renderMode = 'VR-TestScene';
diagnostics.info('STANDALONE', 'Standalone VR Test Entry booted');

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.xr.enabled = true;
root.appendChild(renderer.domElement);
diagnostics.attachRenderer(renderer);

const testScene = new VRTestScene(false);
const camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.05, 100);
camera.position.set(0, 1.6, 0.5);
testScene.rigAnchor.add(camera);

const controllers = new VRControllers(renderer, testScene.rigAnchor);
const raycaster = new THREE.Raycaster();
let session: XRSession | null = null;
let startingSession = false;
let lastTime = performance.now();
let diagAcc = 0;

function updateUI(): void {
  const s = diagnostics.snapshot();
  statusEl.textContent = session
    ? `XR 沉浸立体渲染中 | ${s.referenceSpaceType} | FPS ${s.fps.toFixed(0)}`
    : s.immersiveVrSupported
      ? 'WebXR immersive-vr 就绪 — 点击下方按钮进入 VR 验证'
      : s.navigatorXrPresent
        ? '检测到 navigator.xr，但未发现沉浸式 VR 设备（桌面预览模式）'
        : '未检测到 navigator.xr（请使用 PICO 浏览器或支持 WebXR 的 PCVR 浏览器并通过 HTTPS 访问）';

  enterBtn.disabled = startingSession;
  enterBtn.textContent = startingSession ? '正在进入 VR…' : session ? '退出 VR (Exit VR)' : '进入最小化 VR 测试场景 (Enter VR)';
  diagEl.textContent = diagnostics.formatTextReport();
}

async function checkXR(): Promise<void> {
  const xr = (navigator as Navigator & { xr?: XRSystem }).xr;
  if (!xr) {
    diagnostics.immersiveVrSupported = false;
    diagnostics.xrSessionState = 'unsupported';
    updateUI();
    return;
  }
  try {
    const ok = await xr.isSessionSupported('immersive-vr');
    diagnostics.immersiveVrSupported = ok;
    diagnostics.xrSessionState = ok ? 'idle' : 'unsupported';
    diagnostics.info('XR-ENV', `immersive-vr supported = ${ok}`);
  } catch (err) {
    diagnostics.immersiveVrSupported = false;
    diagnostics.xrSessionState = 'error';
    diagnostics.error('XR-ENV', String(err));
  }
  updateUI();
}

async function toggleVR(): Promise<void> {
  if (session) {
    await session.end();
    return;
  }
  const xr = (navigator as Navigator & { xr?: XRSystem }).xr;
  if (!xr) {
    alert('当前浏览器未提供 navigator.xr，请在 PICO 浏览器或 PCVR OpenXR 浏览器中通过 HTTPS 打开此页面。');
    return;
  }
  if (startingSession) return;
  startingSession = true;
  updateUI();
  let pending: XRSession | null = null;
  try {
    diagnostics.xrSessionState = 'starting';
    pending = await xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor'] });
    const refSpace = await pending.requestReferenceSpace('local-floor').then(
      () => 'local-floor' as const,
      () => 'local' as const,
    );
    renderer.xr.setReferenceSpaceType(refSpace);
    diagnostics.referenceSpaceType = refSpace;
    await renderer.xr.setSession(pending);
    session = pending;
    testScene.rigAnchor.position.y = refSpace === 'local' ? 1.6 : 0;
    diagnostics.xrSessionState = 'presenting';
    diagnostics.info('XR-SESSION', `Standalone VR Test active (${refSpace})`);
    session.addEventListener('end', () => {
      session = null;
      testScene.rigAnchor.position.set(0, 0, 0);
      camera.position.set(0, 1.6, 0.5);
      camera.quaternion.identity();
      diagnostics.xrSessionState = 'ended';
      diagnostics.info('XR-SESSION', 'Standalone VR Test ended');
      updateUI();
    }, { once: true });
  } catch (err) {
    if (pending) await pending.end().catch(() => undefined);
    diagnostics.xrSessionState = 'error';
    diagnostics.error('XR-SESSION', String(err));
  } finally {
    startingSession = false;
    updateUI();
  }
}

enterBtn.addEventListener('click', () => void toggleVR());
hapticsBtn.addEventListener('click', () => {
  controllers.pulse(0.8, 120, 'left');
  controllers.pulse(0.8, 120, 'right');
});
copyBtn.addEventListener('click', async () => {
  const ok = await diagnostics.copyReportToClipboard();
  copyBtn.textContent = ok ? '已复制!' : '复制失败';
  window.setTimeout(() => { copyBtn.textContent = '复制调试日志'; }, 1600);
});
exportBtn.addEventListener('click', () => diagnostics.exportReportFile());

window.addEventListener('resize', () => {
  if (renderer.xr.isPresenting) return;
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

renderer.setAnimationLoop((now) => {
  const dt = Math.min(0.1, Math.max(0, (now - lastTime) / 1000));
  const frameStart = performance.now();
  lastTime = now;

  if (renderer.xr.isPresenting) {
    controllers.update(camera);
    diagnostics.leftController = controllers.debugSnapshot('left');
    diagnostics.rightController = controllers.debugSnapshot('right');
    const summary = `L:${controllers.left.connected ? 'ON' : 'OFF'}  R:${controllers.right.connected ? 'ON' : 'OFF'} | 扣动扳机测试按钮`;
    testScene.update(dt, diagnostics.fps, summary);

    for (let i = 0; i < 2; i++) {
      const slot = controllers.slots[i]!;
      if (!slot.connected) continue;
      raycaster.set(slot.ray.origin, slot.ray.direction);
      raycaster.far = 12;
      const hit = testScene.intersectButtons(raycaster);
      controllers.setRayVisual(i, hit ? hit.distance : 6, hit ? hit.point : null, Boolean(hit));
      if (hit && (slot.triggerJustPressed || slot.primaryJustPressed)) {
        controllers.pulse(0.5, 50, slot.hand);
        if (hit.id === 'enter-game') {
          window.location.href = new URL('index.html', document.baseURI).href;
        } else if (hit.id === 'test-haptics') {
          controllers.pulse(0.85, 160, 'left');
          controllers.pulse(0.85, 160, 'right');
        } else if (hit.id === 'recenter') {
          testScene.rigAnchor.position.set(0, diagnostics.referenceSpaceType === 'local' ? 1.6 : 0, 0);
        } else if (hit.id === 'exit-vr') {
          void session?.end();
        }
      }
    }
  } else {
    testScene.update(dt, diagnostics.fps, '桌面预览中 · 明亮背景+彩色方块+地面网格+控制器射线');
    camera.lookAt(0, 1.5, -3.5);
  }

  renderer.info.reset();
  renderer.render(testScene.scene, camera);
  diagnostics.updateFrameStats(dt, performance.now() - frameStart, renderer);

  diagAcc += dt;
  if (diagAcc >= 0.4) {
    diagAcc = 0;
    updateUI();
  }
});

void checkXR();
