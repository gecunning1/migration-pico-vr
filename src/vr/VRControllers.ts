import * as THREE from 'three';
import type { ControllerDebugSnapshot } from './VRDiagnostics';

export type VRHandSide = 'left' | 'right';

interface ControllerActions {
  selecting: boolean;
  squeezed: boolean;
  selectStarted: boolean;
  squeezeStarted: boolean;
}

export interface VRControllerState {
  index: number;
  hand: VRHandSide;
  connected: boolean;
  inputSource: XRInputSource | null;
  controller: THREE.XRTargetRaySpace;
  grip: THREE.XRGripSpace;
  ray: THREE.Ray;
  /** World-space controller position this frame & last frame. */
  worldPos: THREE.Vector3;
  prevWorldPos: THREE.Vector3;
  worldQuat: THREE.Quaternion;
  prevWorldQuat: THREE.Quaternion;
  /** Synthesized 2D drag deltas (in pixel-equivalent units) from 3D hand motion while holding trigger/grip. */
  deltaX: number;
  deltaY: number;
  /** Button states */
  triggerValue: number;
  triggerDown: boolean;
  triggerJustPressed: boolean;
  triggerJustReleased: boolean;
  gripValue: number;
  gripDown: boolean;
  gripJustPressed: boolean;
  gripJustReleased: boolean;
  primaryDown: boolean;
  primaryJustPressed: boolean;
  secondaryDown: boolean;
  secondaryJustPressed: boolean;
  thumbstickPressed: boolean;
  thumbstickJustPressed: boolean;
  stickX: number;
  stickY: number;
  rayLength: number;
  rayHit: boolean;
}

const _mat = new THREE.Matrix4();
const _dir = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _deltaW = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _camUp = new THREE.Vector3();
const _qDiff = new THREE.Quaternion();
const _euler = new THREE.Euler();

/**
 * Dual-Hand 6DoF WebXR Controller System (Section 05).
 *
 * Designed for PICO 4 Ultra Enterprise controllers & standard OpenXR `xr-standard` gamepads:
 * - Full 6DoF tracking for Left & Right controllers
 * - Procedural PICO-inspired ringless ergonomic controller visuals (zero external asset failures)
 * - Dual laser rays + glowing hit reticles
 * - Trigger, Grip/Squeeze, Thumbsticks, A/X, B/Y, Thumbstick Click
 * - Haptic pulse feedback where supported by device
 * - Computes 3D-to-2D gesture deltas so all narrative interactions work naturally with hand motion
 */
export class VRControllers {
  readonly slots: [VRControllerState, VRControllerState];
  activeIndex = 1; // Prefer right hand as default laser pointer until left hand interacts
  private readonly actions: [ControllerActions, ControllerActions];
  private readonly rayLines: [THREE.Line, THREE.Line];
  private readonly reticles: [THREE.Mesh, THREE.Mesh];
  private readonly triggerIndicators: [THREE.Mesh, THREE.Mesh];
  private readonly disposers: Array<() => void> = [];

  constructor(renderer: THREE.WebGLRenderer, rig: THREE.Group) {
    const makeSlot = (index: number, fallbackHand: VRHandSide) => {
      const controller = renderer.xr.getController(index);
      const grip = renderer.xr.getControllerGrip(index);
      rig.add(controller);
      rig.add(grip);

      // Procedural PICO 4 Ultra-inspired ringless controller body
      const { group: model, triggerMesh } = this.buildControllerMesh(fallbackHand);
      grip.add(model);

      // Laser pointer ray (origin -> -Z)
      const rayGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, -0.02),
        new THREE.Vector3(0, 0, -5.0),
      ]);
      const rayMat = new THREE.LineBasicMaterial({
        color: fallbackHand === 'right' ? 0xffd59a : 0x9fd8ff,
        transparent: true,
        opacity: 0.78,
      });
      const rayLine = new THREE.Line(rayGeo, rayMat);
      rayLine.name = `vr-ray-${index}`;
      controller.add(rayLine);

      // Glowing reticle sphere at ray endpoint
      const reticle = new THREE.Mesh(
        new THREE.SphereGeometry(0.016, 12, 10),
        new THREE.MeshBasicMaterial({ color: 0xfff5dc }),
      );
      const unbent = { defines: { WORLD_FOLD_OFF: '' } };
      Object.assign(rayMat, unbent);
      Object.assign(reticle.material, unbent);
      model.traverse(object => {
        const mesh = object as THREE.Mesh;
        if (mesh.isMesh) Object.assign(mesh.material, unbent);
      });
      reticle.visible = false;
      rig.add(reticle);

      const state: VRControllerState = {
        index,
        hand: fallbackHand,
        connected: false,
        inputSource: null,
        controller,
        grip,
        ray: new THREE.Ray(),
        worldPos: new THREE.Vector3(),
        prevWorldPos: new THREE.Vector3(),
        worldQuat: new THREE.Quaternion(),
        prevWorldQuat: new THREE.Quaternion(),
        deltaX: 0,
        deltaY: 0,
        triggerValue: 0,
        triggerDown: false,
        triggerJustPressed: false,
        triggerJustReleased: false,
        gripValue: 0,
        gripDown: false,
        gripJustPressed: false,
        gripJustReleased: false,
        primaryDown: false,
        primaryJustPressed: false,
        secondaryDown: false,
        secondaryJustPressed: false,
        thumbstickPressed: false,
        thumbstickJustPressed: false,
        stickX: 0,
        stickY: 0,
        rayLength: 5.0,
        rayHit: false,
      };

      const actions: ControllerActions = {
        selecting: false,
        squeezed: false,
        selectStarted: false,
        squeezeStarted: false,
      };
      const onConnected = (ev: { data: XRInputSource }) => {
        const src = ev.data ?? null;
        state.connected = true;
        state.inputSource = src;
        if (src?.handedness === 'left' || src?.handedness === 'right') {
          state.hand = src.handedness;
          (rayLine.material as THREE.LineBasicMaterial).color.setHex(
            src.handedness === 'right' ? 0xffd59a : 0x9fd8ff,
          );
        }
        grip.visible = true;
        rayLine.visible = true;
      };
      const onDisconnected = () => {
        actions.selecting = actions.selectStarted = false;
        actions.squeezed = actions.squeezeStarted = false;
        state.connected = false;
        state.inputSource = null;
        state.hand = fallbackHand;
        state.worldPos.set(0, 0, 0);
        state.triggerValue = 0;
        state.triggerDown = false;
        state.gripValue = 0;
        state.gripDown = false;
        state.primaryDown = false;
        state.secondaryDown = false;
        state.thumbstickPressed = false;
        state.stickX = 0;
        state.stickY = 0;
        grip.visible = false;
        rayLine.visible = false;
        reticle.visible = false;
      };
      const onSelectStart = () => {
        actions.selecting = actions.selectStarted = true;
      };
      const onSelectEnd = () => { actions.selecting = false; };
      const onSqueezeStart = () => {
        actions.squeezed = actions.squeezeStarted = true;
      };
      const onSqueezeEnd = () => { actions.squeezed = false; };

      controller.addEventListener('connected', onConnected);
      controller.addEventListener('disconnected', onDisconnected);
      controller.addEventListener('selectstart', onSelectStart);
      controller.addEventListener('selectend', onSelectEnd);
      controller.addEventListener('squeezestart', onSqueezeStart);
      controller.addEventListener('squeezeend', onSqueezeEnd);

      grip.visible = false;
      rayLine.visible = false;

      this.disposers.push(() => {
        controller.removeEventListener('connected', onConnected);
        controller.removeEventListener('disconnected', onDisconnected);
        controller.removeEventListener('selectstart', onSelectStart);
        controller.removeEventListener('selectend', onSelectEnd);
        controller.removeEventListener('squeezestart', onSqueezeStart);
        controller.removeEventListener('squeezeend', onSqueezeEnd);
        rayGeo.dispose();
        rayMat.dispose();
        reticle.geometry.dispose();
        (reticle.material as THREE.Material).dispose();
        reticle.removeFromParent();
      });

      return { state, actions, rayLine, reticle, triggerMesh };
    };

    const s0 = makeSlot(0, 'left');
    const s1 = makeSlot(1, 'right');
    this.slots = [s0.state, s1.state];
    this.actions = [s0.actions, s1.actions];
    this.rayLines = [s0.rayLine, s1.rayLine];
    this.reticles = [s0.reticle, s1.reticle];
    this.triggerIndicators = [s0.triggerMesh, s1.triggerMesh];
  }

  private buildControllerMesh(hand: VRHandSide): { group: THREE.Group; triggerMesh: THREE.Mesh } {
    const group = new THREE.Group();
    const bodyMat = new THREE.MeshBasicMaterial({ color: 0xeae6df });
    const darkMat = new THREE.MeshBasicMaterial({ color: 0x252830 });
    const accentMat = new THREE.MeshBasicMaterial({ color: hand === 'right' ? 0xf5b963 : 0x7bc8f6 });

    // Ergonomic handle
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.014, 0.115, 12), bodyMat);
    handle.rotation.x = -0.35;
    handle.position.set(0, -0.025, 0.025);
    group.add(handle);

    // Flat top faceplate (PICO 4 Ultra ringless style)
    const face = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.021, 0.018, 16), darkMat);
    face.rotation.x = 0.25;
    face.position.set(0, 0.018, -0.008);
    group.add(face);

    // Accent LED ring around faceplate
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.023, 0.0022, 8, 24), accentMat);
    ring.rotation.x = Math.PI / 2 + 0.25;
    ring.position.set(0, 0.026, -0.006);
    group.add(ring);

    // Thumbstick nub
    const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.005, 0.012, 10), bodyMat);
    stick.position.set(hand === 'right' ? -0.006 : 0.006, 0.032, -0.012);
    group.add(stick);

    // Trigger indicator
    const triggerMesh = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.022, 0.014), accentMat.clone());
    triggerMesh.position.set(0, -0.006, -0.026);
    triggerMesh.rotation.x = 0.4;
    group.add(triggerMesh);

    return { group, triggerMesh };
  }

  /** Attach controllers/rays temporarily to another scene rig (e.g. VRTestScene or TrainScene). */
  reparentTo(targetRig: THREE.Group): void {
    for (let i = 0; i < 2; i++) {
      const s = this.slots[i]!;
      targetRig.add(s.controller);
      targetRig.add(s.grip);
      targetRig.add(this.reticles[i]!);
    }
  }

  get left(): VRControllerState {
    return this.slots[1].connected && this.slots[1].hand === 'left' ||
      this.slots[0].connected && this.slots[0].hand === 'right' ? this.slots[1] : this.slots[0];
  }

  get right(): VRControllerState {
    return this.left === this.slots[0] ? this.slots[1] : this.slots[0];
  }

  get active(): VRControllerState {
    const a = this.slots[this.activeIndex]!;
    if (a.connected) return a;
    const other = this.slots[1 - this.activeIndex]!;
    return other.connected ? other : a;
  }

  /** Trigger haptic pulse on a specific hand (or active hand) if supported by the headset/controller. */
  pulse(intensity = 0.35, durationMs = 35, hand?: VRHandSide): void {
    const targets = hand
      ? this.slots.filter((s) => s.hand === hand && s.connected)
      : [this.active];
    for (const s of targets) {
      const gp = s.inputSource?.gamepad as (Gamepad & {
        hapticActuators?: Array<{ pulse?: (val: number, dur: number) => Promise<boolean> }>;
        vibrationActuator?: { playEffect?: (type: string, params: Record<string, number>) => Promise<void> };
      }) | undefined;
      if (!gp) continue;
      try {
        const actuator = gp.hapticActuators?.[0];
        if (actuator && typeof actuator.pulse === 'function') {
          void actuator.pulse(Math.min(1, Math.max(0, intensity)), durationMs).catch(() => undefined);
          continue;
        }
        if (gp.vibrationActuator && typeof gp.vibrationActuator.playEffect === 'function') {
          void gp.vibrationActuator.playEffect('dual-rumble', {
            startDelay: 0,
            duration: durationMs,
            weakMagnitude: intensity * 0.7,
            strongMagnitude: intensity,
          }).catch(() => undefined);
        }
      } catch {
        /* haptics optional */
      }
    }
  }

  /** Poll XR gamepads, update world rays, and compute 3D hand deltas relative to camera axes. */
  update(camera: THREE.Camera): void {
    camera.updateMatrixWorld();
    _camRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    _camUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();

    for (let i = 0; i < 2; i++) {
      const s = this.slots[i]!;
      s.triggerJustPressed = false;
      s.triggerJustReleased = false;
      s.gripJustPressed = false;
      s.gripJustReleased = false;
      s.primaryJustPressed = false;
      s.secondaryJustPressed = false;
      s.thumbstickJustPressed = false;
      s.deltaX = 0;
      s.deltaY = 0;

      if (!s.connected) continue;

      s.controller.updateMatrixWorld(true);
      s.prevWorldPos.copy(s.worldPos);
      s.prevWorldQuat.copy(s.worldQuat);

      _mat.identity().extractRotation(s.controller.matrixWorld);
      _pos.setFromMatrixPosition(s.controller.matrixWorld);
      _dir.set(0, 0, -1).applyMatrix4(_mat).normalize();
      s.ray.origin.copy(_pos);
      s.ray.direction.copy(_dir);
      s.worldPos.copy(_pos);
      s.controller.getWorldQuaternion(s.worldQuat);

      // Compute pixel-equivalent 2D drag deltas from 3D hand movement + wrist twist
      if (s.prevWorldPos.lengthSq() > 1e-6) {
        _deltaW.copy(s.worldPos).sub(s.prevWorldPos);
        const moveX = _deltaW.dot(_camRight) * 950;
        const moveY = -_deltaW.dot(_camUp) * 950;
        _qDiff.copy(s.prevWorldQuat).invert().multiply(s.worldQuat);
        _euler.setFromQuaternion(_qDiff, 'YXZ');
        const twistX = -_euler.y * 280 - _euler.z * 160;
        const twistY = -_euler.x * 260;
        s.deltaX = moveX + twistX;
        s.deltaY = moveY + twistY;
      }

      const gp = s.inputSource?.gamepad;
      const buttons = gp?.buttons;
      const actions = this.actions[i]!;
      // Motion controllers can expose a gamepad, WebXR action events, or both.
      // Preserve a press and release that both arrive between render frames.
      const trigger = buttons?.[0];
      const triggerDown = actions.selecting || Boolean(trigger?.pressed) || (trigger?.value ?? 0) > 0.55;
      s.triggerJustPressed = !s.triggerDown && (triggerDown || actions.selectStarted);
      s.triggerJustReleased = !triggerDown && (s.triggerDown || s.triggerJustPressed);
      s.triggerDown = triggerDown;
      s.triggerValue = Math.max(trigger?.value ?? 0, actions.selecting ? 1 : 0);
      actions.selectStarted = false;

      const grip = buttons?.[1];
      const gripDown = actions.squeezed || Boolean(grip?.pressed) || (grip?.value ?? 0) > 0.55;
      s.gripJustPressed = !s.gripDown && (gripDown || actions.squeezeStarted);
      s.gripJustReleased = !gripDown && (s.gripDown || s.gripJustPressed);
      s.gripDown = gripDown;
      s.gripValue = Math.max(grip?.value ?? 0, actions.squeezed ? 1 : 0);
      actions.squeezeStarted = false;

      const stick = Boolean(buttons?.[3]?.pressed);
      s.thumbstickJustPressed = stick && !s.thumbstickPressed;
      s.thumbstickPressed = stick;
      const primary = Boolean(buttons?.[4]?.pressed);
      s.primaryJustPressed = primary && !s.primaryDown;
      s.primaryDown = primary;
      const secondary = Boolean(buttons?.[5]?.pressed);
      s.secondaryJustPressed = secondary && !s.secondaryDown;
      s.secondaryDown = secondary;

      // The PICO 4 Ultra reports xr-standard joystick axes in slots 2 and 3.
      const axes = gp?.axes;
      const stickIndex = (axes?.length ?? 0) >= 4 ? 2 : 0;
      const x = axes?.[stickIndex] ?? 0;
      const y = axes?.[stickIndex + 1] ?? 0;
      s.stickX = Math.abs(x) > 0.08 ? x : 0;
      s.stickY = Math.abs(y) > 0.08 ? y : 0;

      if (s.triggerJustPressed || s.gripJustPressed || s.primaryJustPressed) this.activeIndex = i;

      // Visual feedback on trigger mesh
      const trigMat = this.triggerIndicators[i]!.material as THREE.MeshBasicMaterial;
      trigMat.color.setHex(s.triggerDown || s.gripDown ? 0xffffff : s.hand === 'right' ? 0xf5b963 : 0x7bc8f6);
    }
  }

  /** Update laser length and hit reticle dot in rig-local space. */
  setRayVisual(slotIndex: number, distance: number, hitWorldPoint: THREE.Vector3 | null, highlighted: boolean): void {
    const line = this.rayLines[slotIndex];
    const reticle = this.reticles[slotIndex];
    const slot = this.slots[slotIndex];
    if (!line || !reticle || !slot) return;
    slot.rayLength = distance;
    slot.rayHit = hitWorldPoint !== null;
    line.scale.z = Math.max(0.05, Math.min(distance, 10) / 5.0);
    const mat = line.material as THREE.LineBasicMaterial;
    mat.opacity = highlighted ? 0.98 : 0.62;
    mat.color.setHex(highlighted ? 0xffe49e : slot.hand === 'right' ? 0xffd59a : 0x9fd8ff);
    if (hitWorldPoint && reticle.parent) {
      reticle.position.copy(hitWorldPoint);
      reticle.parent.worldToLocal(reticle.position);
      reticle.visible = true;
      (reticle.material as THREE.MeshBasicMaterial).color.setHex(highlighted ? 0xffd97d : 0xffffff);
    } else {
      reticle.visible = false;
    }
  }

  debugSnapshot(hand: VRHandSide): ControllerDebugSnapshot {
    const s = hand === 'left' ? this.left : this.right;
    const gp = s.inputSource?.gamepad as (Gamepad & { hapticActuators?: unknown[]; vibrationActuator?: unknown }) | undefined;
    return {
      connected: s.connected,
      handedness: s.hand,
      profiles: s.inputSource?.profiles ? [...s.inputSource.profiles] : [],
      trigger: s.triggerValue,
      grip: s.gripValue,
      axes: [s.stickX, s.stickY],
      haptics: Boolean((gp?.hapticActuators && gp.hapticActuators.length > 0) || gp?.vibrationActuator),
    };
  }

  dispose(): void {
    for (const d of this.disposers.splice(0)) d();
  }
}
