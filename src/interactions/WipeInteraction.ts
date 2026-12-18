import * as THREE from 'three';
import type { InteractionStepConfig } from '../core/Config';
import { clamp } from '../core/math';
import { SurfacePen } from './SurfacePen';
import type { PointerResult, RigHost, RigObject, StepRuntime } from './types';

interface WipeVisuals {
  owner: THREE.Object3D;
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
}

const _w = new THREE.Vector3();

/**
 * Wipe: rub a fogged surface clean (a shop window, a mirror). Brushing erases
 * the fog layer; progress is the share of the surface uncovered, and what lies
 * behind (driven by memory effects) appears as the glass clears.
 */
export class WipeInteraction implements StepRuntime {
  readonly cfg: InteractionStepConfig;
  partial = 0;
  complete = false;
  grabbing = false;
  private readonly rig: RigHost;
  private readonly w: number;
  private readonly h: number;
  private readonly center: THREE.Vector3;
  private readonly xz: boolean;
  private readonly pen: SurfacePen;
  private readonly cols: number;
  private readonly rows: number;
  private cleared: Uint8Array;
  private clearedCount = 0;
  private visuals: WipeVisuals | null = null;
  private dirty = false;
  private fade = 0;
  private soundAcc = 0;
  private last = new THREE.Vector3();

  constructor(cfg: InteractionStepConfig, rig: RigHost) {
    this.cfg = cfg;
    this.rig = rig;
    this.w = cfg.size?.[0] ?? 1;
    this.h = cfg.size?.[1] ?? 1;
    this.center = new THREE.Vector3(cfg.center?.[0] ?? 0, cfg.center?.[1] ?? this.h / 2, cfg.center?.[2] ?? 0);
    this.xz = cfg.plane === 'xz';
    this.pen = new SurfacePen(this.xz ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1), this.center);
    this.cols = 24;
    this.rows = Math.max(4, Math.round((24 * this.h) / this.w));
    this.cleared = new Uint8Array(this.cols * this.rows);
  }

  private target(): RigObject | undefined {
    return this.rig.get(this.rig.resolve(this.cfg.target));
  }

  private ensureVisuals(): WipeVisuals | null {
    const target = this.target();
    if (!target) return null;
    if (this.visuals?.owner === target.object) return this.visuals;
    this.disposeVisuals();
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = Math.max(32, Math.round((256 * this.h) / this.w));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(this.w, this.h),
      new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }),
    );
    mesh.position.copy(this.center);
    if (this.xz) mesh.rotation.x = -Math.PI / 2;
    else mesh.position.z += 0.004;
    mesh.renderOrder = 6;
    mesh.name = 'wipe-fog';
    target.object.add(mesh);
    this.visuals = { owner: target.object, mesh, canvas, ctx, texture };
    return this.visuals;
  }

  private paintFog(v: WipeVisuals): void {
    const { ctx, canvas } = v;
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = this.cfg.fog ?? '#dfe6ea';
    ctx.globalAlpha = 0.94;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // Condensation streaks and droplets.
    ctx.globalAlpha = 0.25;
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 70; i++) {
      const x = Math.random() * canvas.width;
      const y = Math.random() * canvas.height;
      ctx.beginPath();
      ctx.arc(x, y, 1 + Math.random() * 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 0.18;
    ctx.fillStyle = '#9fb0bb';
    for (let i = 0; i < 18; i++) {
      const x = Math.random() * canvas.width;
      ctx.fillRect(x, Math.random() * canvas.height * 0.5, 1.5, 20 + Math.random() * 60);
    }
    ctx.globalAlpha = 1;
    v.texture.needsUpdate = true;
  }

  begin(): void {
    this.partial = 0;
    this.complete = false;
    this.grabbing = false;
    this.fade = 0;
    this.cleared.fill(0);
    this.clearedCount = 0;
    const v = this.ensureVisuals();
    if (v) {
      v.mesh.visible = true;
      v.mesh.material.opacity = 1;
      this.paintFog(v);
    }
  }

  accepts(obj: RigObject): boolean {
    return obj.id === this.rig.resolve(this.cfg.target);
  }

  pointerDown(obj: RigObject, ray: THREE.Ray | null): PointerResult {
    if (this.complete || !this.accepts(obj)) return 'reject';
    this.grabbing = true;
    if (ray) this.pen.fromRay(obj.object, ray);
    else if (!this.pen.active) this.pen.local.copy(this.center);
    this.last.copy(this.pen.local);
    this.brush();
    return 'grab';
  }

  drag(dx: number, dy: number, ray: THREE.Ray | null): void {
    if (!this.grabbing || this.complete) return;
    const target = this.target();
    if (!target) return;
    if (ray) this.pen.fromRay(target.object, ray);
    else this.pen.fromDelta(target.object, this.rig.camera, dx, dy);
    // Brush along the path so fast strokes leave no gaps.
    const dist = this.last.distanceTo(this.pen.local);
    const brush = this.cfg.brush ?? 0.12;
    const steps = Math.min(12, Math.ceil(dist / (brush * 0.4)));
    const end = this.pen.local.clone();
    for (let i = 1; i <= steps; i++) {
      this.pen.local.lerpVectors(this.last, end, i / steps);
      this.brush();
    }
    this.pen.local.copy(end);
    this.last.copy(end);
    this.soundAcc += dist;
    if (this.soundAcc > 0.25) {
      this.soundAcc = 0;
      this.rig.sound('wipe');
    }
  }

  private brush(): void {
    const v = this.visuals;
    if (!v) return;
    const p = this.pen.local;
    const u = (p.x - (this.center.x - this.w / 2)) / this.w;
    const vv = this.xz ? 1 - (p.z - (this.center.z - this.h / 2)) / this.h : (p.y - (this.center.y - this.h / 2)) / this.h;
    if (u < -0.1 || u > 1.1 || vv < -0.1 || vv > 1.1) return;
    const brush = this.cfg.brush ?? 0.12;
    const px = u * v.canvas.width;
    const py = (1 - vv) * v.canvas.height;
    const r = (brush / this.w) * v.canvas.width;
    const g = v.ctx.createRadialGradient(px, py, r * 0.2, px, py, r);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    v.ctx.globalCompositeOperation = 'destination-out';
    v.ctx.fillStyle = g;
    v.ctx.beginPath();
    v.ctx.arc(px, py, r, 0, Math.PI * 2);
    v.ctx.fill();
    this.dirty = true;
    const cr = (brush * 0.8) / this.w;
    for (let row = 0; row < this.rows; row++) {
      for (let col = 0; col < this.cols; col++) {
        const i = row * this.cols + col;
        if (this.cleared[i]) continue;
        const cu = (col + 0.5) / this.cols;
        const cv = (row + 0.5) / this.rows;
        if (Math.hypot(cu - u, (cv - vv) * (this.h / this.w)) < cr) {
          this.cleared[i] = 1;
          this.clearedCount++;
        }
      }
    }
    const share = this.clearedCount / (this.cols * this.rows);
    const threshold = this.cfg.threshold ?? 0.8;
    this.partial = clamp(share / threshold, 0, 0.99);
    if (share >= threshold) {
      this.complete = true;
      this.grabbing = false;
      this.partial = 1;
      this.fade = 0.001;
      this.rig.sound('snap');
      this.rig.burst(v.mesh.getWorldPosition(_w), 'sparkle', 12);
    }
  }

  pointerUp(): void {
    this.grabbing = false;
  }

  update(): void { /* driven by pointer input */ }

  animate(dt: number): void {
    const v = this.visuals;
    if (!v) return;
    if (this.dirty) {
      this.dirty = false;
      v.texture.needsUpdate = true;
    }
    if (this.fade > 0) {
      this.fade = Math.min(1, this.fade + dt / 0.7);
      v.mesh.material.opacity = 1 - this.fade;
      if (this.fade >= 1) v.mesh.visible = false;
    }
  }

  private disposeVisuals(): void {
    const v = this.visuals;
    if (!v) return;
    v.mesh.parent?.remove(v.mesh);
    v.mesh.geometry.dispose();
    v.mesh.material.dispose();
    v.texture.dispose();
    this.visuals = null;
  }

  dispose(): void {
    this.disposeVisuals();
  }
}
