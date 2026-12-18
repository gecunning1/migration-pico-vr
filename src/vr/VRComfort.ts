import * as THREE from 'three';
import { clamp } from '../core/math';
import type { PlanetPath } from '../player/PlanetPath';
import type { PlayerController } from '../player/PlayerController';

export type VRLocomotionMode = 'teleport' | 'smooth';
export type VRTurnMode = 'snap30' | 'snap45' | 'smooth';
export type VRStanceMode = 'standing' | 'seated';

export interface VRComfortSettings {
  locomotion: VRLocomotionMode;
  turnMode: VRTurnMode;
  stance: VRStanceMode;
  /** Extra vertical eye offset in metres when seated (default +0.42m over seated height, or 0 for standing). */
  seatedHeightOffset: number;
  /** Comfort vignette opacity during smooth locomotion (0..1). */
  comfortVignette: boolean;
}

const COMFORT_KEY = 'life-planet.vr.comfort.v1';

export const DEFAULT_VR_COMFORT: VRComfortSettings = {
  locomotion: 'teleport',
  turnMode: 'snap30',
  stance: 'standing',
  seatedHeightOffset: 0.42,
  comfortVignette: true,
};

export function loadVRComfort(): VRComfortSettings {
  try {
    const raw = window.localStorage.getItem(COMFORT_KEY);
    if (!raw) return { ...DEFAULT_VR_COMFORT };
    const parsed = JSON.parse(raw) as Partial<VRComfortSettings>;
    return {
      locomotion: parsed.locomotion === 'smooth' ? 'smooth' : 'teleport',
      turnMode: parsed.turnMode === 'snap45' || parsed.turnMode === 'smooth' ? parsed.turnMode : 'snap30',
      stance: parsed.stance === 'seated' ? 'seated' : 'standing',
      seatedHeightOffset: typeof parsed.seatedHeightOffset === 'number' && Number.isFinite(parsed.seatedHeightOffset)
        ? clamp(parsed.seatedHeightOffset, -0.5, 0.8)
        : 0.42,
      comfortVignette: parsed.comfortVignette !== false,
    };
  } catch {
    return { ...DEFAULT_VR_COMFORT };
  }
}

export function saveVRComfort(s: VRComfortSettings): void {
  try {
    window.localStorage.setItem(COMFORT_KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

const ARC_SEGMENTS = 24;
const _origin = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _pt = new THREE.Vector3();
const _up = new THREE.Vector3();
const _local = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _upY = new THREE.Vector3(0, 1, 0);

/**
 * Anti-Motion-Sickness & Comfort System (Section 09).
 *
 * - Default Teleport locomotion constrained to the walkable road / yard bounds (respects gates & backtrack limits)
 * - Optional Smooth locomotion with peripheral comfort vignette
 * - Default 30° / 45° Snap Turning (never forces pitch/roll or unwanted head rotation)
 * - Standing & Seated height support + View Recenter
 * - Short blink fade on teleport to eliminate disorientation
 */
export class VRComfort {
  settings: VRComfortSettings;
  readonly group = new THREE.Group();
  /** Blink fade intensity (0 = clear, 1 = brief dark blink during teleport). */
  blinkAlpha = 0;

  private readonly arcPositions = new Float32Array((ARC_SEGMENTS + 1) * 3);
  private readonly arcGeo: THREE.BufferGeometry;
  private readonly arcLine: THREE.Line;
  private readonly reticle: THREE.Mesh;
  private readonly reticleRing: THREE.Mesh;
  private readonly blinkMesh: THREE.Mesh;
  private readonly blinkMat: THREE.MeshBasicMaterial;

  private aiming = false;
  private validTarget = false;
  private targetS = 0;
  private targetX = 0;
  private readonly targetWorld = new THREE.Vector3();
  private readonly targetUp = new THREE.Vector3(0, 1, 0);
  private snapLatched = false;
  private blinkPhase: 'idle' | 'in' | 'out' = 'idle';
  private pendingCut: (() => void) | null = null;
  private onTeleportLand: (() => void) | null = null;

  constructor() {
    this.settings = loadVRComfort();
    this.group.name = 'vr-comfort';

    this.arcGeo = new THREE.BufferGeometry();
    this.arcGeo.setAttribute('position', new THREE.BufferAttribute(this.arcPositions, 3));
    const arcMat = new THREE.LineBasicMaterial({ color: 0xffd59a, transparent: true, opacity: 0.9, depthTest: true });
    this.arcLine = new THREE.Line(this.arcGeo, arcMat);
    this.arcLine.frustumCulled = false;
    this.arcLine.visible = false;
    this.group.add(this.arcLine);

    const discGeo = new THREE.CircleGeometry(0.28, 24);
    discGeo.rotateX(-Math.PI / 2);
    this.reticle = new THREE.Mesh(
      discGeo,
      new THREE.MeshBasicMaterial({ color: 0xffd59a, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false }),
    );
    this.reticle.visible = false;
    this.group.add(this.reticle);

    const ringGeo = new THREE.RingGeometry(0.26, 0.34, 28);
    ringGeo.rotateX(-Math.PI / 2);
    this.reticleRing = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({ color: 0xfff3d4, transparent: true, opacity: 0.92, side: THREE.DoubleSide, depthWrite: false }),
    );
    this.reticle.add(this.reticleRing);

    // Subtle blink sphere attached near camera during teleport transition
    this.blinkMat = new THREE.MeshBasicMaterial({
      color: 0x05060f,
      transparent: true,
      opacity: 0,
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
    });
    Object.assign(this.blinkMat, { defines: { WORLD_FOLD_OFF: '' } });
    this.blinkMesh = new THREE.Mesh(new THREE.SphereGeometry(0.35, 16, 12), this.blinkMat);
    this.blinkMesh.renderOrder = 9999;
    this.blinkMesh.visible = false;
    this.blinkMesh.frustumCulled = false;
  }

  /** Attach blink sphere to camera so teleport blink covers both eyes cleanly without post-processing. */
  attachBlinkToCamera(camera: THREE.Camera): void {
    if (this.blinkMesh.parent !== camera) {
      camera.add(this.blinkMesh);
    }
  }

  setSettings(next: Partial<VRComfortSettings>): void {
    this.settings = { ...this.settings, ...next };
    saveVRComfort(this.settings);
  }

  /** Height offset to apply to the camera inside vrRig (for seated mode or local-only reference space). */
  eyeOffsetY(referenceSpaceType: string): number {
    if (referenceSpaceType === 'local') {
      // 'local' places origin at initial head position (eye height), whereas vrRig sits at feet.
      return this.settings.stance === 'seated' ? 1.45 + this.settings.seatedHeightOffset * 0.25 : 1.62;
    }
    // 'local-floor' / 'bounded-floor' places y=0 on physical floor.
    return this.settings.stance === 'seated' ? this.settings.seatedHeightOffset : 0;
  }

  /** Handle right thumbstick horizontal axis for Snap Turn / Smooth Turn. Returns yaw radians to add to player heading. */
  processTurn(stickX: number, dt: number): { yawDelta: number; snapped: boolean } {
    const deadzone = 0.35;
    if (Math.abs(stickX) < deadzone) {
      if (Math.abs(stickX) < 0.2) this.snapLatched = false;
      return { yawDelta: 0, snapped: false };
    }
    if (this.settings.turnMode === 'smooth') {
      const rate = 1.65; // rad/s
      return { yawDelta: -stickX * rate * dt, snapped: false };
    }
    if (this.snapLatched) return { yawDelta: 0, snapped: false };
    const deg = this.settings.turnMode === 'snap45' ? 45 : 30;
    this.snapLatched = true;
    return { yawDelta: (stickX > 0 ? -1 : 1) * THREE.MathUtils.degToRad(deg), snapped: true };
  }

  /** Update teleport aiming arc from controller ray while aiming (e.g. left stick pushed forward). */
  updateTeleportAim(
    active: boolean,
    ray: THREE.Ray | null,
    path: PlanetPath,
    player: PlayerController,
    onLand?: () => void,
  ): void {
    if (onLand) this.onTeleportLand = onLand;
    if (!active || !ray || this.settings.locomotion !== 'teleport' || !player.enabled) {
      if (this.aiming && this.validTarget) {
        // Released after valid aim -> execute comfort-blink teleport!
        const { targetS, targetX, onTeleportLand } = this;
        this.fadeTo(() => {
          if (!player.enabled) return;
          player.s = targetS;
          player.x = targetX;
          player.maxS = Math.max(player.maxS, player.s);
          player.refreshPose();
          onTeleportLand?.();
        });
      }
      this.cancelTeleportAim();
      return;
    }

    this.aiming = true;
    _origin.copy(ray.origin);
    _dir.copy(ray.direction).normalize();
    const radius = path.radius;
    _up.copy(_origin).normalize();

    // Sample a smooth parabolic arc relative to planet local gravity (-_up)
    const speed = 7.8;
    const gravity = 9.8;
    let hitFound = false;
    let hitT = 1.0;

    for (let i = 0; i <= ARC_SEGMENTS; i++) {
      const t = (i / ARC_SEGMENTS) * 1.15;
      _pt.copy(_origin)
        .addScaledVector(_dir, speed * t)
        .addScaledVector(_up, -0.5 * gravity * t * t);

      if (!hitFound && i > 0 && _pt.length() <= radius + 0.08) {
        hitFound = true;
        hitT = t;
        _pt.setLength(radius + 0.04);
      } else if (hitFound) {
        _pt.copy(_origin)
          .addScaledVector(_dir, speed * hitT)
          .addScaledVector(_up, -0.5 * gravity * hitT * hitT);
        _pt.setLength(radius + 0.04);
      }

      this.arcPositions[i * 3] = _pt.x;
      this.arcPositions[i * 3 + 1] = _pt.y;
      this.arcPositions[i * 3 + 2] = _pt.z;
    }

    const posAttr = this.arcGeo.getAttribute('position') as THREE.BufferAttribute;
    posAttr.needsUpdate = true;

    this.validTarget = false;
    if (hitFound) {
      _pt.set(
        this.arcPositions[ARC_SEGMENTS * 3]!,
        this.arcPositions[ARC_SEGMENTS * 3 + 1]!,
        this.arcPositions[ARC_SEGMENTS * 3 + 2]!,
      );
      const local = path.worldToLocal(_pt, player.s);
      const minS = Math.min(player.minS, player.s);
      const maxS = player.devUnlocked ? path.length - 0.5 : Math.min(player.maxAllowedS - player.settings.radius, path.length - 0.5);
      const clampedS = clamp(local.s, minS, Math.max(minS, maxS));
      const [loX, hiX] = player.getWalkRange(clampedS);
      const r = player.settings.radius;
      const clampedX = clamp(local.x, Math.min(-0.2, loX + r), Math.max(0.2, hiX - r));

      // Check step distance (max 9m per teleport so triggers/story lines along the road are never skipped!)
      const distAlong = Math.abs(clampedS - player.s);
      const stepS = distAlong > 8.5 ? player.s + Math.sign(clampedS - player.s) * 8.5 : clampedS;
      const clampedStepS = clamp(stepS, minS, Math.max(minS, maxS));

      // Verify not inside obstacle
      const blocked = player.getObstacles().some((o) => {
        if (o.kind === 'circle') return Math.hypot(o.s - clampedStepS, o.x - clampedX) < o.r + r;
        return clampedStepS > o.s0 - r && clampedStepS < o.s1 + r && clampedX > o.x0 - r && clampedX < o.x1 + r;
      });

      if (!blocked && Math.hypot(clampedStepS - player.s, clampedX - player.x) > 0.35) {
        this.validTarget = true;
        this.targetS = clampedStepS;
        this.targetX = clampedX;
        path.localToWorld(clampedStepS, clampedX, 0.05, this.targetWorld);
        this.targetUp.copy(this.targetWorld).normalize();
      }
    }

    const lineMat = this.arcLine.material as THREE.LineBasicMaterial;
    lineMat.color.setHex(this.validTarget ? 0xffd59a : 0xff6b6b);
    this.arcLine.visible = true;

    if (this.validTarget) {
      this.reticle.position.copy(this.targetWorld);
      _q.setFromUnitVectors(_upY, this.targetUp);
      this.reticle.quaternion.copy(_q);
      this.reticle.visible = true;
    } else {
      this.reticle.visible = false;
    }
  }

  cancelTeleportAim(): void {
    this.aiming = false;
    this.validTarget = false;
    this.onTeleportLand = null;
    this.arcLine.visible = false;
    this.reticle.visible = false;
  }

  cancelMovement(): void {
    this.cancelTeleportAim();
    this.pendingCut = null;
    this.snapLatched = false;
    this.blinkPhase = 'idle';
    this.blinkAlpha = 0;
    this.blinkMesh.visible = false;
  }

  detachBlink(): void {
    this.blinkMesh.removeFromParent();
  }

  /** Briefly dim both eyes while making a discrete change of viewpoint. */
  fadeTo(cut: () => void): void {
    const precedingCut = this.pendingCut;
    this.pendingCut = precedingCut ? () => {
      precedingCut();
      cut();
    } : cut;
    this.blinkPhase = 'in';
  }

  updateBlink(dt: number, smoothMoving: boolean): void {
    const step = Math.min(0.05, dt);
    const cutOpacity = 0.32;
    if (this.blinkPhase === 'in') {
      this.blinkAlpha = Math.min(cutOpacity, this.blinkAlpha + step * cutOpacity / 0.10);
      if (this.blinkAlpha >= cutOpacity) {
        const cut = this.pendingCut;
        this.pendingCut = null;
        this.blinkPhase = 'out';
        cut?.();
      }
    } else if (this.blinkPhase === 'out') {
      this.blinkAlpha = Math.max(0, this.blinkAlpha - step * cutOpacity / 0.16);
      if (this.blinkAlpha <= 0) this.blinkPhase = 'idle';
    } else if (smoothMoving && this.settings.comfortVignette) {
      // Very gentle dimming edge cue during continuous walking if enabled
      this.blinkAlpha = Math.min(0.06, this.blinkAlpha + step * 0.6);
    } else if (this.blinkAlpha > 0) {
      this.blinkAlpha = Math.max(0, this.blinkAlpha - step * 1.6);
    }

    this.blinkMat.opacity = this.blinkAlpha;
    this.blinkMesh.visible = this.blinkAlpha > 0.005;
  }

  get isAimingTeleport(): boolean {
    return this.aiming;
  }

  dispose(): void {
    this.arcGeo.dispose();
    (this.arcLine.material as THREE.Material).dispose();
    this.reticle.geometry.dispose();
    (this.reticle.material as THREE.Material).dispose();
    this.reticleRing.geometry.dispose();
    (this.reticleRing.material as THREE.Material).dispose();
    this.blinkMesh.geometry.dispose();
    this.blinkMat.dispose();
    this.blinkMesh.removeFromParent();
    this.group.removeFromParent();
  }
}

export { _local };
