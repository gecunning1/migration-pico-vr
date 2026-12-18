import * as THREE from 'three';
import type { InteractionStepConfig } from '../core/Config';
import { clamp } from '../core/math';
import { SurfacePen } from './SurfacePen';
import type { PointerResult, RigHost, RigObject, StepRuntime } from './types';

interface TraceVisuals {
  owner: THREE.Object3D;
  root: THREE.Group;
  ink: THREE.InstancedMesh;
  guide: THREE.InstancedMesh;
  start: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  pen: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _w = new THREE.Vector3();
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const NEXT = new THREE.Color('#f08a3c');
const LATER = new THREE.Color('#c9c2b8');

/**
 * Trace (draw): follow stroke guides on a surface while holding the mouse —
 * writing a name in a notebook, crossing out a line on a schedule. Ink is laid
 * down where the pen passes over the guide, stroke by stroke, and progress is
 * the share of the guide that has been inked.
 */
export class DrawInteraction implements StepRuntime {
  readonly cfg: InteractionStepConfig;
  partial = 0;
  complete = false;
  grabbing = false;
  private readonly rig: RigHost;
  private readonly strokes: THREE.Vector3[][];
  private readonly total: number;
  private readonly surfaceY: number;
  private readonly tolerance: number;
  private readonly pen: SurfacePen;
  private visuals: TraceVisuals | null = null;
  private stroke = 0;
  private index = 0;
  private covered = 0;
  private time = 0;

  constructor(cfg: InteractionStepConfig, rig: RigHost) {
    this.cfg = cfg;
    this.rig = rig;
    this.surfaceY = cfg.surfaceY ?? 0.01;
    this.tolerance = cfg.tolerance ?? 0.03;
    const spacing = Math.max(0.004, this.tolerance * 0.55);
    this.strokes = (cfg.strokes ?? []).map((stroke) => {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < stroke.length; i++) {
        const a = stroke[i]!;
        const pa = new THREE.Vector3(a[0] ?? 0, this.surfaceY, a[1] ?? 0);
        if (i === 0) pts.push(pa);
        const b = stroke[i + 1];
        if (!b) continue;
        const pb = new THREE.Vector3(b[0] ?? 0, this.surfaceY, b[1] ?? 0);
        const steps = Math.max(1, Math.ceil(pa.distanceTo(pb) / spacing));
        for (let k = 1; k <= steps; k++) pts.push(pa.clone().lerp(pb, k / steps));
      }
      return pts;
    }).filter((s) => s.length > 1);
    this.total = this.strokes.reduce((n, s) => n + s.length, 0);
    this.pen = new SurfacePen(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, this.surfaceY, 0));
  }

  private target(): RigObject | undefined {
    return this.rig.get(this.rig.resolve(this.cfg.target));
  }

  private ensureVisuals(): TraceVisuals | null {
    const target = this.target();
    if (!target) return null;
    if (this.visuals?.owner === target.object) return this.visuals;
    this.disposeVisuals();
    const root = new THREE.Group();
    root.name = 'trace';
    const inkGeo = new THREE.BoxGeometry(this.tolerance * 0.9, 0.004, this.tolerance * 0.9);
    const ink = new THREE.InstancedMesh(inkGeo, new THREE.MeshStandardMaterial({ color: this.cfg.ink ?? '#2a2c35', roughness: 0.6 }), Math.max(1, this.total));
    ink.count = 0;
    ink.frustumCulled = false;
    const guideGeo = new THREE.CylinderGeometry(this.tolerance * 0.22, this.tolerance * 0.22, 0.002, 8);
    const guide = new THREE.InstancedMesh(guideGeo, new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false }), Math.max(1, this.total));
    guide.frustumCulled = false;
    let k = 0;
    for (const stroke of this.strokes) {
      for (const p of stroke) {
        _m.makeTranslation(p.x, p.y + 0.001, p.z);
        guide.setMatrixAt(k, _m);
        guide.setColorAt(k, LATER);
        k++;
      }
    }
    const start = new THREE.Mesh(new THREE.TorusGeometry(this.tolerance * 0.9, this.tolerance * 0.12, 6, 20), new THREE.MeshBasicMaterial({ color: '#f08a3c', toneMapped: false }));
    start.rotation.x = Math.PI / 2;
    const pen = new THREE.Mesh(new THREE.SphereGeometry(this.tolerance * 0.35, 10, 8), new THREE.MeshBasicMaterial({ color: '#30333d' }));
    pen.visible = false;
    root.add(ink, guide, start, pen);
    target.object.add(root);
    this.visuals = { owner: target.object, root, ink, guide, start, pen };
    return this.visuals;
  }

  private refreshGuide(): void {
    const v = this.visuals;
    if (!v) return;
    let k = 0;
    this.strokes.forEach((stroke, si) => {
      stroke.forEach((p, pi) => {
        const done = si < this.stroke || (si === this.stroke && pi < this.index);
        if (done) v.guide.setMatrixAt(k, ZERO);
        else {
          _m.makeTranslation(p.x, p.y + 0.001, p.z);
          v.guide.setMatrixAt(k, _m);
        }
        v.guide.setColorAt(k, si === this.stroke ? NEXT : LATER);
        k++;
      });
    });
    v.guide.instanceMatrix.needsUpdate = true;
    if (v.guide.instanceColor) v.guide.instanceColor.needsUpdate = true;
  }

  begin(): void {
    this.partial = 0;
    this.complete = false;
    this.grabbing = false;
    this.stroke = 0;
    this.index = 0;
    this.covered = 0;
    const v = this.ensureVisuals();
    if (v) {
      v.ink.count = 0;
      v.root.visible = true;
    }
    this.refreshGuide();
  }

  accepts(obj: RigObject): boolean {
    return obj.id === this.rig.resolve(this.cfg.target);
  }

  pointerDown(obj: RigObject, ray: THREE.Ray | null): PointerResult {
    if (this.complete || !this.accepts(obj)) return 'reject';
    this.grabbing = true;
    if (ray) this.pen.fromRay(obj.object, ray);
    this.advance();
    return 'grab';
  }

  drag(dx: number, dy: number, ray: THREE.Ray | null): void {
    if (!this.grabbing || this.complete) return;
    const target = this.target();
    if (!target) return;
    if (ray) this.pen.fromRay(target.object, ray);
    else this.pen.fromDelta(target.object, this.rig.camera, dx, dy);
    this.advance();
  }

  private advance(): void {
    const v = this.visuals;
    if (!v || !this.pen.active) return;
    let moved = false;
    const tol = this.tolerance;
    while (this.stroke < this.strokes.length) {
      const pts = this.strokes[this.stroke]!;
      let hit = -1;
      for (let k = 0; k < 4 && this.index + k < pts.length; k++) {
        const p = pts[this.index + k]!;
        if (Math.hypot(p.x - this.pen.local.x, p.z - this.pen.local.z) < tol) hit = k;
      }
      if (hit < 0) break;
      for (let k = 0; k <= hit; k++) {
        const p = pts[this.index]!;
        _m.compose(_w.set(p.x, p.y + 0.003, p.z), _q.identity(), _s.set(1, 1, 1));
        v.ink.setMatrixAt(this.covered, _m);
        this.covered++;
        this.index++;
      }
      moved = true;
      if (this.index >= pts.length) {
        this.stroke++;
        this.index = 0;
        this.rig.sound('stroke');
        const last = pts[pts.length - 1]!;
        this.rig.burst(v.root.localToWorld(_w.copy(last)), 'sparkle', 6);
      }
    }
    if (moved) {
      v.ink.count = this.covered;
      v.ink.instanceMatrix.needsUpdate = true;
      this.refreshGuide();
      this.partial = clamp(this.covered / Math.max(1, this.total), 0, 1);
      if (this.stroke >= this.strokes.length) {
        this.complete = true;
        this.grabbing = false;
        this.partial = 1;
      }
    }
  }

  pointerUp(): void {
    this.grabbing = false;
  }

  update(): void { /* driven by pointer input */ }

  animate(dt: number): void {
    this.time += dt;
    const v = this.visuals;
    if (!v) return;
    const pts = this.strokes[this.stroke];
    const next = pts?.[this.index];
    v.start.visible = Boolean(next) && !this.complete;
    if (next) {
      v.start.position.set(next.x, next.y + 0.002, next.z);
      const k = 1 + Math.sin(this.time * 6) * 0.18;
      v.start.scale.set(k, k, k);
    }
    v.pen.visible = this.grabbing && this.pen.active;
    if (v.pen.visible) v.pen.position.copy(this.pen.local).setY(this.surfaceY + 0.01);
  }

  private disposeVisuals(): void {
    const v = this.visuals;
    if (!v) return;
    v.root.parent?.remove(v.root);
    v.ink.geometry.dispose();
    (v.ink.material as THREE.Material).dispose();
    v.guide.geometry.dispose();
    (v.guide.material as THREE.Material).dispose();
    v.start.geometry.dispose();
    v.start.material.dispose();
    v.pen.geometry.dispose();
    v.pen.material.dispose();
    this.visuals = null;
  }

  dispose(): void {
    this.disposeVisuals();
  }
}
