import * as THREE from 'three';

export interface VRTestSceneButton {
  id: 'enter-game' | 'test-haptics' | 'recenter' | 'exit-vr';
  label: string;
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  baseColor: number;
  hoverColor: number;
}

/**
 * Independent Minimal Anti-Black-Screen WebXR Verification Scene (Section 04 & 11.2).
 *
 * Uses ONLY THREE.MeshBasicMaterial — zero lights required, zero post-processing,
 * zero custom shaders, zero external assets — to guarantee immediate visual proof
 * that WebXR stereo rendering, 6DoF head tracking, and controller rays work.
 */
export class VRTestScene {
  readonly scene = new THREE.Scene();
  readonly rigAnchor = new THREE.Group();
  readonly buttons: VRTestSceneButton[] = [];
  private readonly cubes: Array<{ mesh: THREE.Mesh; speed: number; baseY: number; phase: number }> = [];
  private readonly statusCanvas: HTMLCanvasElement;
  private readonly statusCtx: CanvasRenderingContext2D;
  private readonly statusTex: THREE.CanvasTexture;
  private elapsed = 0;
  private statusAcc = 0;
  private hoveredId: string | null = null;

  constructor(includeReturnToGame = true) {
    // Bright sky-blue background so stereo output is unmistakably visible (never mistaken for black screen).
    this.scene.background = new THREE.Color('#6ec6ff');
    this.scene.add(this.rigAnchor);

    // Bright ground plane + crisp 1-metre scale floor grid (20m x 20m).
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(24, 24),
      new THREE.MeshBasicMaterial({ color: '#d8ebf7', side: THREE.DoubleSide }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.005;
    this.scene.add(floor);

    const grid = new THREE.GridHelper(24, 24, '#245880', '#79a8c9');
    grid.position.y = 0;
    this.scene.add(grid);

    // Orientation compass markers at human scale (N / E / W / S)
    const pillars: Array<[number, number, string]> = [
      [0, -6, '#ff6b6b'],
      [6, 0, '#ffd93d'],
      [-6, 0, '#6bcb77'],
      [0, 6, '#a66cff'],
    ];
    for (const [x, z, color] of pillars) {
      const post = new THREE.Mesh(
        new THREE.BoxGeometry(0.28, 1.8, 0.28),
        new THREE.MeshBasicMaterial({ color }),
      );
      post.position.set(x, 0.9, z);
      this.scene.add(post);
    }

    // Colorful rotating reference cubes at 2.5m - 5m distance (real human eye scale ~1.6m).
    const cubeSpecs: Array<{ pos: [number, number, number]; size: number; color: string; speed: number }> = [
      { pos: [-1.8, 1.4, -3.2], size: 0.55, color: '#ff595e', speed: 0.7 },
      { pos: [0, 1.65, -4.0], size: 0.65, color: '#ffca3a', speed: -0.55 },
      { pos: [1.8, 1.4, -3.2], size: 0.55, color: '#8ac926', speed: 0.85 },
      { pos: [-2.6, 2.2, -5.2], size: 0.45, color: '#1982c4', speed: -0.9 },
      { pos: [2.6, 2.2, -5.2], size: 0.45, color: '#c77dff', speed: 0.65 },
    ];
    for (let i = 0; i < cubeSpecs.length; i++) {
      const spec = cubeSpecs[i]!;
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(spec.size, spec.size, spec.size),
        new THREE.MeshBasicMaterial({ color: spec.color }),
      );
      mesh.position.set(spec.pos[0], spec.pos[1], spec.pos[2]);
      // Thin wireframe border for crystal-clear depth perception in stereo VR
      const wire = new THREE.LineSegments(
        new THREE.EdgesGeometry(mesh.geometry),
        new THREE.LineBasicMaterial({ color: '#182433' }),
      );
      mesh.add(wire);
      this.scene.add(mesh);
      this.cubes.push({ mesh, speed: spec.speed, baseY: spec.pos[1], phase: i * 1.1 });
    }

    // Floating status billboard at comfortable distance (2.4m ahead, 2.35m high)
    this.statusCanvas = document.createElement('canvas');
    this.statusCanvas.width = 1024;
    this.statusCanvas.height = 256;
    this.statusCtx = this.statusCanvas.getContext('2d')!;
    this.statusTex = new THREE.CanvasTexture(this.statusCanvas);
    this.statusTex.colorSpace = THREE.SRGBColorSpace;
    const statusBoard = new THREE.Mesh(
      new THREE.PlaneGeometry(2.4, 0.6),
      new THREE.MeshBasicMaterial({ map: this.statusTex, side: THREE.DoubleSide }),
    );
    statusBoard.position.set(0, 2.45, -2.6);
    this.scene.add(statusBoard);
    this.drawStatus('VR 基础防黑屏测试场景就绪 · MeshBasicMaterial', '立体渲染正常 | 正在等待手柄射线', 0);

    // Interactive 3D buttons (at comfortable reach / ray height y = 1.05m, z = -2.1m)
    const buttonDefs: Array<{ id: VRTestSceneButton['id']; label: string; color: number }> = [
      ...(includeReturnToGame
        ? [{ id: 'enter-game' as const, label: '进入正式游戏 · Migration', color: 0x2a7b4f }]
        : [{ id: 'enter-game' as const, label: '打开完整 VR 游戏', color: 0x2a7b4f }]),
      { id: 'test-haptics', label: '手柄震动测试', color: 0x2c5f8a },
      { id: 'recenter', label: '重置视角', color: 0x8a642c },
      { id: 'exit-vr', label: '退出 VR', color: 0x8f3333 },
    ];

    const spacing = 0.62;
    const startX = -((buttonDefs.length - 1) * spacing) / 2;
    for (let i = 0; i < buttonDefs.length; i++) {
      const def = buttonDefs[i]!;
      const tex = this.makeButtonTexture(def.label, '#ffffff', `#${def.color.toString(16).padStart(6, '0')}`);
      const mat = new THREE.MeshBasicMaterial({ map: tex, color: 0xffffff, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.22), mat);
      mesh.position.set(startX + i * spacing, 1.05, -2.0);
      mesh.userData.vrTestButtonId = def.id;
      this.scene.add(mesh);
      this.buttons.push({
        id: def.id,
        label: def.label,
        mesh,
        baseColor: 0xffffff,
        hoverColor: 0xffe49e,
      });
    }
  }

  private makeButtonTexture(label: string, fg: string, bg: string): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 192;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.strokeStyle = '#fff5dc';
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, c.width - 16, c.height - 16);
    ctx.fillStyle = fg;
    ctx.font = 'bold 34px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, c.width / 2, c.height / 2);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  drawStatus(line1: string, line2: string, fps: number): void {
    const ctx = this.statusCtx;
    const w = this.statusCanvas.width;
    const h = this.statusCanvas.height;
    ctx.fillStyle = '#132436';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#ffd97d';
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, w - 16, h - 16);
    ctx.fillStyle = '#fff7ea';
    ctx.font = 'bold 38px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(line1, w / 2, 76);
    ctx.fillStyle = '#9fe2ff';
    ctx.font = '28px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(line2, w / 2, 146);
    ctx.fillStyle = '#ffd97d';
    ctx.font = 'bold 26px Consolas, monospace';
    ctx.fillText(`FPS: ${fps > 0 ? fps.toFixed(0) : '--'}  |  PICO 4 Ultra / WebXR Stereo Check`, w / 2, 206);
    this.statusTex.needsUpdate = true;
  }

  update(dt: number, fps: number, controllerSummary: string): void {
    this.elapsed += dt;
    for (const c of this.cubes) {
      c.mesh.rotation.y += dt * c.speed;
      c.mesh.rotation.x += dt * c.speed * 0.45;
      c.mesh.position.y = c.baseY + Math.sin(this.elapsed * 1.8 + c.phase) * 0.14;
    }
    this.statusAcc += dt;
    if (this.statusAcc >= 0.35) {
      this.statusAcc = 0;
      this.drawStatus('VR 基础防黑屏测试场景正常 · Stereo Active', controllerSummary, fps);
    }
  }

  intersectButtons(raycaster: THREE.Raycaster): { id: VRTestSceneButton['id']; point: THREE.Vector3; distance: number } | null {
    const meshes = this.buttons.map((b) => b.mesh);
    const hits = raycaster.intersectObjects(meshes, false);
    const hit = hits[0];
    const nextHover = hit ? (hit.object.userData.vrTestButtonId as VRTestSceneButton['id']) : null;
    if (nextHover !== this.hoveredId) {
      this.hoveredId = nextHover;
      for (const b of this.buttons) {
        b.mesh.material.color.setHex(b.id === nextHover ? b.hoverColor : b.baseColor);
        b.mesh.scale.setScalar(b.id === nextHover ? 1.07 : 1.0);
      }
    }
    if (!hit || !nextHover) return null;
    return { id: nextHover, point: hit.point.clone(), distance: hit.distance };
  }

  dispose(): void {
    this.statusTex.dispose();
    this.scene.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else if (mat) mat.dispose();
    });
  }
}
