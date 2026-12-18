import * as THREE from 'three';
import type { PointerInfo } from '../player/InputManager';
import type { InteractionRig } from '../interactions/RepeatInteraction';
import type { RigObject } from '../interactions/types';

const _ndc = new THREE.Vector2();
const _vrTarget = new THREE.Vector3();
/** Rings of rays around a finger (share of the slop): a fingertip covers more than the pixel under it. */
const RINGS = [0.45, 1];
const AROUND = 8;
/** How far off a press on the step's thing still counts as meant for it, though out of reach (metres, V32). */
const FAR_SIGHT = 60;

/**
 * Routes the mouse between free look and object manipulation. While nothing
 * is held the mouse looks around; pressing on the highlighted object switches
 * to manipulation (mouse deltas twist / slide it) while W still walks. Carried
 * objects (drags) are the exception: the mouse keeps turning the view and the
 * object follows the crosshair, so the player looks where it should go.
 * Releasing returns to free look, so the two never fight over the mouse. On a touch screen there is no hover: a
 * finger aims where it lands (touchPick), and only while it is down.
 */
export class InteractionSystem {
  readonly camera: THREE.PerspectiveCamera;
  rig: InteractionRig | null = null;
  hovered: RigObject | null = null;
  grabbing = false;
  reach = 3.4;
  enabled = true;
  private readonly raycaster = new THREE.Raycaster();
  /** (its own: a press too far away is looked into without touching the hover's ray) */
  private readonly farRaycaster = new THREE.Raycaster();
  private readonly hoverRay = new THREE.Ray();
  private hoverRayValid = false;

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
  }

  setRig(rig: InteractionRig | null, reach = 3.4): void {
    if (this.rig === rig) return;
    if (this.grabbing) this.rig?.pointerUp();
    this.rig = rig;
    this.reach = reach;
    this.grabbing = false;
    this.hovered = null;
  }

  /** `aim` false: no pointer rests anywhere (a touch screen with no finger down). */
  update(ndcX: number, ndcY: number, locked = false, aim = true): void {
    const rig = this.rig;
    if (!rig || !this.enabled || rig.done) {
      this.hovered = null;
      rig?.setHover(null);
      return;
    }
    if (this.grabbing) {
      if (rig.followsView) {
        // Carried along the crosshair (or under the free cursor): follow the view every frame (turning at the edge of
        // the screen, walking), not only on mouse motion.
        _ndc.set(locked ? 0 : ndcX, locked ? 0 : ndcY);
        this.raycaster.setFromCamera(_ndc, this.camera);
        rig.drag(0, 0, this.raycaster.ray);
      }
      if (!rig.grabbing) this.grabbing = false;
      return;
    }
    if (!aim) {
      // (a prop in the hand is worked from anywhere, as with the mouse)
      this.hovered = rig.anchor === 'hand' ? rig.primaryTarget() : null;
      rig.setHover(this.hovered);
      return;
    }
    _ndc.set(ndcX, ndcY);
    this.raycaster.setFromCamera(_ndc, this.camera);
    this.raycaster.far = this.reach;
    this.hoverRay.copy(this.raycaster.ray);
    this.hoverRayValid = true;
    const hits = this.raycaster.intersectObjects(rig.colliders(), false);
    // Prefer the current step's target anywhere along the ray; otherwise the nearest prop.
    let found: RigObject | null = null;
    for (const hit of hits) {
      const obj = rig.objectForCollider(hit.object);
      if (!obj) continue;
      if (rig.isTarget(obj)) {
        found = obj;
        break;
      }
      found ??= obj;
    }
    // Something held in the hand moves with the view, so the crosshair can never be aimed at one of its parts
    // (it may rest on the phone instead of the card): a press anywhere acts on the hand-held object of the current step.
    if (rig.anchor === 'hand') found = rig.primaryTarget();
    else found = rig.heldTarget() ?? found;
    this.hovered = found;
    rig.setHover(found);
  }

  /**
   * What a finger landing at (ndcX, ndcY) aims at: what it is on (the current step's target first), else the step's
   * target if it lies within `slopX` / `slopY` (NDC) of the finger — a neighbouring prop is never taken by the slop.
   * Becomes the hover (the press that follows acts on it); the finger's own ray is the one the step works with.
   */
  touchPick(ndcX: number, ndcY: number, slopX: number, slopY: number): RigObject | null {
    const rig = this.rig;
    this.hovered = null;
    if (!rig || !this.enabled || rig.done) {
      rig?.setHover(null);
      return null;
    }
    _ndc.set(ndcX, ndcY);
    this.raycaster.setFromCamera(_ndc, this.camera);
    this.raycaster.far = this.reach;
    this.hoverRay.copy(this.raycaster.ray);
    this.hoverRayValid = true;
    const colliders = rig.colliders();
    let found: RigObject | null = null;
    for (const hit of this.raycaster.intersectObjects(colliders, false)) {
      const obj = rig.objectForCollider(hit.object);
      if (!obj) continue;
      if (rig.isTarget(obj)) {
        found = obj;
        break;
      }
      found ??= obj;
    }
    if (!(found && rig.isTarget(found)) && (slopX > 0 || slopY > 0)) {
      search: for (const k of RINGS) {
        for (let i = 0; i < AROUND; i++) {
          const a = (i / AROUND) * Math.PI * 2;
          _ndc.set(ndcX + Math.cos(a) * slopX * k, ndcY + Math.sin(a) * slopY * k);
          this.raycaster.setFromCamera(_ndc, this.camera);
          for (const hit of this.raycaster.intersectObjects(colliders, false)) {
            const obj = rig.objectForCollider(hit.object);
            if (obj && rig.isTarget(obj)) {
              found = obj;
              break search;
            }
          }
        }
      }
    }
    if (rig.anchor === 'hand') found = rig.primaryTarget();
    else found = rig.heldTarget() ?? found;
    this.hovered = found;
    rig.setHover(found);
    return found;
  }

  /** The current step is worked by a single press (a click, taking up a tool): on a touch screen, a tap. */
  get tapStep(): boolean {
    const type = this.rig?.currentStep?.cfg.type;
    return type === 'click' || type === 'sweep' || type === 'choose';
  }

  /**
   * V32: a press at (ndcX, ndcY) — or a finger's, within `slopX` / `slopY` of it — falls on the current step's target,
   * but beyond reach: it cannot be taken from here (the game says to come closer). What is hovered stays as it was.
   */
  pointsBeyondReach(ndcX: number, ndcY: number, slopX = 0, slopY = 0): boolean {
    const rig = this.rig;
    if (!rig || !this.enabled || rig.done || this.grabbing || rig.anchor !== 'world') return false;
    const colliders = rig.colliders();
    if (!colliders.length) return false;
    const ray = this.farRaycaster;
    ray.far = FAR_SIGHT;
    const beyond = (x: number, y: number): boolean => {
      _ndc.set(x, y);
      ray.setFromCamera(_ndc, this.camera);
      for (const hit of ray.intersectObjects(colliders, false)) {
        const obj = rig.objectForCollider(hit.object);
        if (obj && rig.isTarget(obj)) return hit.distance > this.reach;
      }
      return false;
    };
    if (beyond(ndcX, ndcY)) return true;
    if (slopX <= 0 && slopY <= 0) return false;
    for (const k of RINGS) {
      for (let i = 0; i < AROUND; i++) {
        const a = (i / AROUND) * Math.PI * 2;
        if (beyond(ndcX + Math.cos(a) * slopX * k, ndcY + Math.sin(a) * slopY * k)) return true;
      }
    }
    return false;
  }

  /** Returns true when the press was consumed by an interactive object. */
  pointerDown(info: PointerInfo): boolean {
    if (!this.rig || !this.enabled || info.button !== 0) return false;
    if (!this.hovered) return false;
    const result = this.rig.pointerDown(this.hovered, this.hoverRayValid ? this.hoverRay : null);
    if (result === 'grab') this.grabbing = true;
    return true;
  }

  /** Something is being carried that follows the view (a drag in the world): the view may turn while it is held. */
  get carrying(): boolean {
    return this.grabbing && Boolean(this.rig?.followsView);
  }

  /** Whether the current grab takes over mouse motion (false for press-and-hold steps). */
  get capturesPointer(): boolean {
    return this.rig?.capturesPointer ?? true;
  }

  pointerMove(info: PointerInfo): boolean {
    if (!this.grabbing || !this.rig) return false;
    // A carried object follows the view (see update): let the mouse keep looking around.
    if (info.locked && this.rig.followsView) return false;
    let ray: THREE.Ray | null = null;
    if (!info.locked) {
      _ndc.set(info.ndcX, info.ndcY);
      this.raycaster.setFromCamera(_ndc, this.camera);
      ray = this.raycaster.ray;
    }
    const captures = this.rig.capturesPointer;
    this.rig.drag(info.dx, info.dy, ray);
    if (!this.rig.grabbing) this.grabbing = false;
    return captures;
  }

  pointerUp(): void {
    if (this.grabbing) this.rig?.pointerUp();
    this.grabbing = false;
  }

  /**
   * VR controller ray hover & carry update: uses the 6DoF controller's world-space ray directly
   * so all 12 interaction types work naturally with VR laser pointers and hand motion.
   */
  updateFromRay(ray: THREE.Ray): { point: THREE.Vector3; distance: number } | null {
    const rig = this.rig;
    if (!rig || !this.enabled || rig.done) {
      this.hovered = null;
      rig?.setHover(null);
      return null;
    }
    this.hoverRay.copy(ray);
    this.hoverRayValid = true;
    if (this.grabbing) {
      if (!rig.grabbing) this.grabbing = false;
      return null;
    }
    this.raycaster.set(ray.origin, ray.direction);
    this.raycaster.far = Math.max(this.reach + 1.2, 4.8);
    const hits = this.raycaster.intersectObjects(rig.colliders(), false);
    let found: RigObject | null = null;
    let hitResult: { point: THREE.Vector3; distance: number } | null = null;
    for (const hit of hits) {
      const obj = rig.objectForCollider(hit.object);
      if (!obj) continue;
      if (rig.isTarget(obj)) {
        found = obj;
        hitResult = { point: hit.point.clone(), distance: hit.distance };
        break;
      }
      if (!found) {
        found = obj;
        hitResult = { point: hit.point.clone(), distance: hit.distance };
      }
    }
    const radius = rig.currentStep?.cfg.vrCarryRadius;
    if (radius && !(found && rig.isTarget(found))) {
      const target = rig.primaryTarget();
      if (target) {
        target.collider.getWorldPosition(_vrTarget);
        const distance = _vrTarget.dot(ray.direction) - ray.origin.dot(ray.direction);
        const close = ray.origin.distanceToSquared(_vrTarget) <= radius * radius;
        const aimed = distance > 0 && distance <= this.reach && ray.distanceToPoint(_vrTarget) <= radius;
        if (close || aimed) {
          found = target;
          hitResult = { point: _vrTarget.clone(), distance: Math.max(0.05, distance) };
        }
      }
    }
    if (rig.anchor === 'hand') found = rig.primaryTarget();
    else found = rig.heldTarget() ?? found;
    this.hovered = found;
    rig.setHover(found);
    return hitResult;
  }

  vrPointerDown(ray: THREE.Ray): boolean {
    if (!this.rig || !this.enabled) return false;
    if (!this.hovered) return false;
    this.hoverRay.copy(ray);
    this.hoverRayValid = true;
    const result = this.rig.pointerDown(this.hovered, ray, true);
    if (result === 'grab') this.grabbing = true;
    return result !== 'reject';
  }

  vrPointerMove(ray: THREE.Ray, dx: number, dy: number): boolean {
    if (!this.grabbing || !this.rig) return false;
    this.rig.drag(dx, dy, ray);
    if (!this.rig.grabbing) this.grabbing = false;
    return true;
  }

  vrPointerUp(): void {
    this.pointerUp();
  }

  /**
   * Mouse wheel / Q / E. Hand-held props (a phone, a ticket, a map) sit below the
   * crosshair, so they take these inputs directly; props in the world take them
   * while the crosshair rests on them.
   */
  nudge(amount: number): boolean {
    const rig = this.rig;
    if (!rig || !this.enabled || rig.done || this.grabbing) return false;
    if (rig.anchor !== 'hand' && !this.isTargetHovered) return false;
    return rig.nudge(amount);
  }

  /** True while a hand-held prop is waiting for input (the HUD shows a gesture prompt instead of the crosshair). */
  get handActive(): boolean {
    return Boolean(this.rig && this.enabled && !this.rig.done && this.rig.anchor === 'hand' && this.rig.primaryTarget());
  }

  get hint(): string | null {
    if (!this.rig || this.rig.done) return null;
    return this.rig.hintText();
  }

  get isTargetHovered(): boolean {
    return Boolean(this.hovered && this.rig?.isTarget(this.hovered));
  }
}
