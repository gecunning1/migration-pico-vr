import * as THREE from 'three';
import type { AssetRegistry } from '../assets/AssetRegistry';
import type { EndingConfig, SceneConfig } from '../core/Config';
import { clamp, easeInOutSine, easeOutBack, smoothstep } from '../core/math';
import { driveChannels } from '../effects/Appear';
import { createFrame, type PathFrame, type PlanetPath } from '../player/PlanetPath';
import type { Environment } from '../world/Environment';
import type { Road } from '../world/Road';
import type { Hud } from './Hud';
import { pointerSway } from './PointerSway';

/** The player's eyes where the ending takes over: where they are, which way they look, and the road's frame there. */
export interface OpeningPose {
  eye: THREE.Vector3;
  forward: THREE.Vector3;
  up: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
}

/** How far the finished camera stands from the planet's centre, in planet radii. */
const FINAL_DISTANCE = 2.75;
/** Metres the last train runs (from the platform to the rails' end). */
const TRAIN_RUN = 30;

const ARC_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
}
`;

const ARC_FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uReveal;
varying vec2 vUv;
void main() {
  if ( vUv.x > uReveal ) discard;
  float head = exp( -( uReveal - vUv.x ) * 26.0 );
  float edge = 1.0 - abs( vUv.y - 0.5 ) * 1.4;
  float a = ( 0.5 + 1.5 * head ) * edge;
  gl_FragColor = vec4( uColor * a, a );
}
`;

interface Landmark {
  object: THREE.Group;
  beacon: THREE.Sprite;
  s: number;
  scale: number;
  /** Seconds since the light reached it (< 0: not yet). */
  age: number;
}

export interface EndingContext {
  path: PlanetPath;
  radius: number;
  scene: THREE.Scene;
  registry: AssetRegistry;
  hud: Hud;
  env: Environment;
  road: Road;
  nodes: readonly SceneConfig[];
  /** Nodes still standing around the player keep their real scenery. */
  isBuilt(id: string): boolean;
  /** A one-shot sound (the door's warning beeps, its slide and thud, the train pulling out). */
  sound?(name: string): void;
}

let glowTexture: THREE.CanvasTexture | null = null;

function glow(): THREE.CanvasTexture {
  if (glowTexture) return glowTexture;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.18, 'rgba(255,236,200,0.75)');
  g.addColorStop(0.5, 'rgba(255,200,130,0.16)');
  g.addColorStop(1, 'rgba(255,190,120,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  glowTexture = new THREE.CanvasTexture(canvas);
  glowTexture.colorSpace = THREE.SRGBColorSpace;
  return glowTexture;
}

function beacon(color: string): THREE.Sprite {
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow(), color: new THREE.Color(color), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  sprite.visible = false;
  return sprite;
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _look = new THREE.Vector3();
const _up = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _frame = createFrame();
const _yp0: [number, number] = [0, 0];
const _yp1: [number, number] = [0, 0];

/** A direction as yaw (from the road's tangent toward its right) and pitch (up) in a road frame. */
function yawPitch(dir: THREE.Vector3, f: PathFrame, out: [number, number]): [number, number] {
  const l = dir.length() || 1;
  out[0] = Math.atan2(dir.dot(f.right), dir.dot(f.tangent));
  out[1] = Math.asin(clamp(dir.dot(f.up) / l, -1, 1));
  return out;
}

/** An angle difference brought into (-pi, pi]: the shorter way round. */
function wrapAngle(a: number): number {
  return a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
}

/**
 * The ending, the opening played backwards: the last train pulls out and the
 * camera lifts off the platform, out of the sky, until the whole planet hangs
 * in space. A light runs along the road from 1986 to 2026, each memory's
 * landmark rising beside it as it passes, then one bright line crosses the
 * planet from the end of the road back to its start. Lines, timings and
 * landmarks come from world.json (`end.ending`).
 */
export class EndingSequence {
  playing = false;
  /** The camera belongs to the ending (also while the end screen is up). */
  active = false;
  t = 0;
  /** 1 = standing inside the atmosphere, 0 = deep space. */
  atmosphere = 1;
  private readonly ctx: EndingContext;
  private cfg: EndingConfig | null = null;
  private curve: THREE.CatmullRomCurve3 | null = null;
  private group: THREE.Group | null = null;
  private landmarks: Landmark[] = [];
  private arc: THREE.Mesh<THREE.TubeGeometry, THREE.ShaderMaterial> | null = null;
  private arcCurve: THREE.CatmullRomCurve3 | null = null;
  private runner: THREE.Sprite | null = null;
  private home: THREE.Sprite | null = null;
  private readonly finalPos = new THREE.Vector3();
  private readonly finalUp = new THREE.Vector3();
  private readonly localUp = new THREE.Vector3();
  private readonly groundLook = new THREE.Vector3();
  private readonly startLook = new THREE.Vector3();
  private readonly sun = new THREE.Vector3();
  /** Boarding: the eye where the player stepped in, and when the flight outside begins (0 = at once). */
  private readonly boardEye = new THREE.Vector3();
  private flightAt = 0;
  private blinked = false;
  private rideStarted = false;
  /** Where the player was looking as they stepped in (yaw, pitch in the road's frame inside the car). */
  private readonly lookStart: [number, number] = [0, 0];
  private readonly cued = new Set<string>();
  /** Only the boarding: the view stays in the carriage as it pulls out (the white and the credits follow, see EndingCredits). */
  private rideOnly = false;
  /** Less motion (the player's setting): the view does not lean toward the pointer. */
  reduced = false;

  constructor(ctx: EndingContext) {
    this.ctx = ctx;
  }

  start(cfg: EndingConfig, pose: OpeningPose, rideOnly = false): void {
    const { path, radius } = this.ctx;
    this.cfg = cfg;
    this.rideOnly = rideOnly && Boolean(cfg.board);
    this.t = 0;
    this.playing = true;
    this.active = true;
    this.atmosphere = 1;
    const first = path.localToWorld(0, 0, 0, new THREE.Vector3()).normalize();
    const last = path.localToWorld(path.length, 0, 0, new THREE.Vector3()).normalize();
    // Seen from between its two ends, the road's start lies at the bottom of the planet and its end at the top.
    const middle = first.clone().add(last).normalize();
    this.finalPos.copy(middle).multiplyScalar(radius * FINAL_DISTANCE);
    this.finalUp.copy(last).addScaledVector(middle, -last.dot(middle)).normalize();
    const side = new THREE.Vector3().crossVectors(this.finalUp, middle).normalize();
    this.sun.copy(middle).multiplyScalar(0.8).addScaledVector(this.finalUp, 0.42).addScaledVector(side, -0.42).normalize();
    this.localUp.copy(pose.up);
    this.boardEye.copy(pose.eye);
    this.blinked = false;
    this.rideStarted = false;
    this.cued.clear();
    // Boarding: the view rides inside the doorway first; the flight leaves from outside once it is over.
    this.flightAt = cfg.board ? Math.max(0.5, cfg.board.time) : 0;
    this.curve = null;
    this.ctx.hud.setFade(0, 400);
    if (this.rideOnly) return;
    if (!cfg.board) this.planFlight(pose);
    this.build(cfg, first, last);
    this.ctx.road.setFadeS(-100);
    this.ctx.road.setLife(0, 0);
  }

  /** The flight out: up over the rails beside the platform (clear of its canopies), the train below, then away. */
  private planFlight(pose: OpeningPose): void {
    const cfg = this.cfg!;
    const { path, radius } = this.ctx;
    const first = path.localToWorld(0, 0, 0, _a).normalize().clone();
    const last = path.localToWorld(path.length, 0, 0, _b).normalize().clone();
    const middle = first.clone().add(last).normalize();
    this.localUp.copy(pose.up);
    this.startLook.copy(pose.eye).addScaledVector(pose.forward, 10);
    if (cfg.look) path.localToWorld(cfg.look.s, cfg.look.x, cfg.look.h, this.groundLook);
    else this.groundLook.copy(pose.eye).addScaledVector(pose.forward, 34).addScaledVector(pose.up, 1.5);
    const right = new THREE.Vector3().crossVectors(pose.forward, pose.up).normalize();
    const back = pose.eye.clone().addScaledVector(pose.up, 7).addScaledVector(pose.forward, -4).addScaledVector(right, 3.5);
    const lift = last.clone().multiplyScalar(0.9).addScaledVector(middle, 0.34).normalize().multiplyScalar(radius + 48);
    const out = last.clone().multiplyScalar(0.5).addScaledVector(middle, 0.84).normalize().multiplyScalar(radius * 1.95);
    this.curve = new THREE.CatmullRomCurve3([pose.eye.clone(), back, lift, out, this.finalPos.clone()], false, 'centripetal', 0.5);
  }

  /**
   * Inside the doorway: the view steps over the sill (`through`) into the vestibule, glances into the car (`glance`),
   * turns round past the car's end to the platform (`look`) as the door closes, and rides with the train as it starts
   * to move; just before the flight a blink hides the cut to outside.
   */
  private ride(camera: THREE.PerspectiveCamera): void {
    const cfg = this.cfg!;
    const board = cfg.board!;
    const { path } = this.ctx;
    const shift = driveChannels.get('endingTrain') ?? 0;
    const [s = 0, x = 0, h = 1.6] = board.inside;
    path.localFrame(s + shift, x, h, _frame);
    if (!this.rideStarted) {
      // From wherever the player was looking as they stepped in.
      this.rideStarted = true;
      camera.getWorldDirection(_b);
      yawPitch(_b, _frame, this.lookStart);
    }
    // The step: a curve from where the player stood over the sill to the middle of the vestibule, lifting a little
    // onto the car's floor.
    const k = easeInOutSine(clamp(this.t / 1.4, 0, 1));
    path.localToWorld(s + shift, x, h, _a);
    if (board.through) {
      const [ts = s, tx = x, th = h] = board.through;
      path.localToWorld(ts + shift, tx, th, _c);
      camera.position.copy(this.boardEye).multiplyScalar((1 - k) * (1 - k)).addScaledVector(_c, 2 * k * (1 - k)).addScaledVector(_a, k * k);
    } else {
      camera.position.copy(this.boardEye).lerp(_a, k);
    }
    camera.position.addScaledVector(_frame.up, Math.sin(Math.PI * clamp(this.t / 0.9, 0, 1)) * 0.035);
    // The view turns at an even pace (by angle, not by sliding a target past the eye): into the car first, then
    // round to the platform through the doorway, where it stays as the train pulls away.
    const glance = board.glance;
    // (the platform seen through the doorway keeps its bearing from the car: it slides past once the train moves)
    const [ls = s, lx = 0, lh = 1.4] = board.look;
    path.localToWorld(ls + shift, lx, lh, _b);
    const out = yawPitch(_b.sub(camera.position), _frame, _yp1);
    let yaw = this.lookStart[0];
    let pitch = this.lookStart[1];
    if (glance) {
      path.localToWorld(glance[0] ?? s, glance[1] ?? x, glance[2] ?? h, _b);
      const g = yawPitch(_b.sub(camera.position), _frame, _yp0);
      const u = smoothstep(0.1, 0.75, this.t);
      yaw += wrapAngle(g[0] - yaw) * u;
      pitch += (g[1] - pitch) * u;
    }
    const v = smoothstep(glance ? 0.85 : 0.15, glance ? 2.0 : 1.5, this.t);
    yaw += wrapAngle(out[0] - yaw) * v;
    pitch += (out[1] - pitch) * v;
    // (V15.9: the view leans a little toward the pointer, a head turned as the platform slides past)
    if (!this.reduced) {
      const sway = pointerSway.read();
      yaw += sway.x * 0.075;
      pitch -= sway.y * 0.05;
    }
    _b.copy(_frame.tangent).multiplyScalar(Math.cos(yaw)).addScaledVector(_frame.right, Math.sin(yaw)).multiplyScalar(Math.cos(pitch))
      .addScaledVector(_frame.up, Math.sin(pitch));
    _look.copy(camera.position).add(_b);
    camera.up.copy(_frame.up);
    camera.lookAt(_look);
    if (!this.rideOnly && !this.blinked && this.t >= this.flightAt - 0.35) {
      this.blinked = true;
      this.ctx.hud.setFade(1, 280);
    }
  }

  private build(cfg: EndingConfig, first: THREE.Vector3, last: THREE.Vector3): void {
    const { path, radius, scene, registry, nodes } = this.ctx;
    this.group = new THREE.Group();
    this.group.name = 'ending';
    scene.add(this.group);
    const entries = cfg.landmarks.filter((m) => !this.ctx.isBuilt(m.node));
    void registry.preloadAll(entries.map((m) => m.asset)).then(() => {
      if (!this.group) return;
      for (const m of entries) {
        const node = nodes.find((n) => n.id === m.node);
        if (!node) continue;
        const s = (node.pathRange[0] + node.pathRange[1]) / 2 + (m.s ?? 0);
        const x = m.x ?? 9;
        const object = registry.create(m.asset, { toon: true, castShadow: false, label: m.label });
        path.localToWorld(s, x, -0.05, object.position);
        path.quaternionAt(s, x, m.yaw ?? 0, object.quaternion);
        object.visible = false;
        object.matrixAutoUpdate = true;
        const light = beacon('#ffdca8');
        path.localToWorld(s, x, 6 + (m.top ?? 8) * (m.scale ?? 1.5), light.position);
        this.group.add(object, light);
        this.landmarks.push({ object, beacon: light, s, scale: m.scale ?? 1.5, age: -1 });
      }
    });
    // The way home: from the end of the road straight across the planet to where it began.
    const pts: THREE.Vector3[] = [];
    const angle = last.angleTo(first);
    const axis = new THREE.Vector3().crossVectors(last, first).normalize();
    for (let i = 0; i <= 64; i++) {
      const t = i / 64;
      const h = 1.5 + Math.sin(t * Math.PI) * 15;
      pts.push(last.clone().applyAxisAngle(axis, angle * t).multiplyScalar(radius + h));
    }
    this.arcCurve = new THREE.CatmullRomCurve3(pts);
    this.arc = new THREE.Mesh(
      new THREE.TubeGeometry(this.arcCurve, 200, 0.6, 8, false),
      new THREE.ShaderMaterial({
        vertexShader: ARC_VERTEX,
        fragmentShader: ARC_FRAGMENT,
        uniforms: { uColor: { value: new THREE.Color('#ffe2b4') }, uReveal: { value: 0 } },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    this.arc.visible = false;
    this.arc.frustumCulled = false;
    this.runner = beacon('#fff0d4');
    this.home = beacon('#ffd9a0');
    this.home.position.copy(first).multiplyScalar(radius + 3);
    this.group.add(this.arc, this.runner, this.home);
  }

  skip(): void {
    if (this.playing && this.cfg) this.t = Math.max(this.t, this.cfg.duration);
  }

  /** Returns false once the sequence is over (the end screen takes over; the planet keeps turning behind it). */
  update(dt: number, camera: THREE.PerspectiveCamera): boolean {
    const cfg = this.cfg;
    if (!this.playing || !cfg) return false;
    this.t += dt;
    const time = this.t;
    this.fly(camera, dt);
    this.driveTrain(cfg, time);
    this.cues(cfg, time);
    // Riding only: no lines, no title, no end (the credits take over and end the journey).
    if (this.rideOnly) return true;
    this.lightRoad(cfg, time, dt);
    this.runHome(cfg, time);
    let active: { text: string; style: string } | null = null;
    for (const line of cfg.lines) {
      if (time >= line.at && time <= line.at + line.dur) active = { text: line.text, style: line.style ?? 'ending' };
    }
    const { hud } = this.ctx;
    hud.openingLine(active?.text ?? '', active?.style ?? 'ending', active !== null);
    hud.openingTitleCard(cfg.title, cfg.subtitle, time >= cfg.titleAt && time <= cfg.duration);
    hud.setSkipHint(time > 1.5 && time < cfg.duration);
    if (time >= cfg.duration) {
      this.playing = false;
      hud.openingLine('', 'ending', false);
      hud.openingTitleCard(cfg.title, cfg.subtitle, false);
      hud.setSkipHint(false);
      return false;
    }
    return true;
  }

  /** Behind the end screen the planet keeps turning. */
  idle(dt: number, camera: THREE.PerspectiveCamera): void {
    if (!this.active || !this.cfg || this.rideOnly) return;
    this.t += dt;
    this.fly(camera, dt);
    this.lightRoad(this.cfg, this.t, dt);
    this.runHome(this.cfg, this.t);
  }

  private fly(camera: THREE.PerspectiveCamera, dt: number): void {
    const cfg = this.cfg;
    if (!cfg) return;
    if (this.t < this.flightAt || this.rideOnly) {
      this.ride(camera);
      return;
    }
    if (!this.curve) {
      // Out of the blink: on the platform behind the departing train, looking along it.
      const { path } = this.ctx;
      const board = cfg.board!;
      const shift = driveChannels.get('endingTrain') ?? 0;
      path.localFrame((board.inside[0] ?? 0) + shift - 7, 1.2, 3.0, _frame);
      this.planFlight({ eye: _frame.pos.clone(), forward: _frame.tangent.clone(), up: _frame.up.clone(), tangent: _frame.tangent.clone(), right: _frame.right.clone() });
      this.ctx.hud.setFade(0, 650);
    }
    const curve = this.curve!;
    const t = this.t - this.flightAt;
    const k = clamp(t / Math.max(1, cfg.flight - this.flightAt), 0, 1);
    curve.getPointAt(easeInOutSine(Math.pow(k, 0.9)), camera.position);
    this.atmosphere = 1 - smoothstep(0.14, 0.52, k);
    this.ctx.env.sunOverride = this.sun;
    this.ctx.env.sunOverrideWeight = 1 - this.atmosphere;
    // First the view turns to the departing train, then it settles on the planet's centre.
    _look.copy(this.startLook).lerp(this.groundLook, smoothstep(0, 1.6, t));
    _look.lerp(_a.set(0, 0, 0), smoothstep(0.08, 0.5, k));
    _up.copy(this.localUp).lerp(this.finalUp, smoothstep(0.2, 0.75, k)).normalize();
    // The planet turns slowly once it is whole.
    const turn = (this.t - cfg.flight * 0.7) * 0.012;
    if (turn > 0) {
      _q.setFromAxisAngle(this.finalUp, -turn);
      camera.position.applyQuaternion(_q);
    }
    camera.up.copy(_up);
    camera.lookAt(_look);
    void dt;
  }

  /** The last train pulls out and rolls on to where the road ends (it stays on the rails left past the platform). */
  private driveTrain(cfg: EndingConfig, time: number): void {
    const k = clamp((time - cfg.trainAt) / 10, 0, 1);
    driveChannels.set('endingTrain', TRAIN_RUN * (1 - Math.cos(Math.PI * k)) / 2);
    // The plug door slides along the outside of the car, then pulls in flush for its last third of a second.
    const [d0, d1] = cfg.board?.doorAt ?? [0.5, 1.7];
    const plug = Math.min(0.35, (d1 - d0) * 0.3);
    driveChannels.set('endingDoor', easeInOutSine(clamp((time - d0) / Math.max(0.1, d1 - plug - d0), 0, 1)));
    driveChannels.set('endingDoorPlug', easeInOutSine(clamp((time - (d1 - plug)) / plug, 0, 1)));
  }

  /** The door's warning beeps, its slide and its thud, then the train pulling out (each once). */
  private cues(cfg: EndingConfig, time: number): void {
    if (!cfg.board) return;
    const [d0, d1] = cfg.board.doorAt ?? [0.5, 1.7];
    const cue = (name: string, at: number): void => {
      if (time < at || this.cued.has(name)) return;
      this.cued.add(name);
      this.ctx.sound?.(name);
    };
    cue('trainDoorBeeps', d0 - 0.8);
    cue('trainDoorSlide', d0);
    cue('trainDoorShut', d1);
    cue('trainRoll', cfg.trainAt);
  }

  private lightRoad(cfg: EndingConfig, time: number, dt: number): void {
    const { path, road } = this.ctx;
    const [from, to] = cfg.wave;
    const k = clamp((time - from) / Math.max(0.1, to - from), 0, 1);
    const s = easeInOutSine(k) * path.length;
    road.setLife(s + 2, smoothstep(from - 1, from + 1, time));
    for (const m of this.landmarks) {
      if (m.age < 0 && s >= m.s) m.age = 0;
      if (m.age < 0) continue;
      m.age += dt;
      const pop = easeOutBack(clamp(m.age / 0.9, 0, 1), 1.5);
      m.object.visible = true;
      m.object.scale.setScalar(Math.max(0.001, pop * m.scale));
      // Each memory flares as the light reaches it, then keeps burning low.
      const flare = Math.exp(-m.age * 1.4);
      m.beacon.visible = true;
      m.beacon.scale.setScalar(9 + 26 * flare);
      m.beacon.material.opacity = 0.5 + 0.5 * flare;
    }
  }

  private runHome(cfg: EndingConfig, time: number): void {
    const arc = this.arc;
    const curve = this.arcCurve;
    if (!arc || !curve || !this.runner || !this.home) return;
    const [from, to] = cfg.home;
    const k = clamp((time - from) / Math.max(0.1, to - from), 0, 1);
    arc.visible = k > 0;
    this.runner.visible = k > 0 && k < 1;
    if (k <= 0) return;
    const e = easeInOutSine(k);
    arc.material.uniforms.uReveal!.value = e;
    curve.getPointAt(e, this.runner.position);
    this.runner.scale.setScalar(18);
    // Where the road began, a light comes on and stays.
    const after = time - to;
    this.home.visible = after > 0;
    if (after > 0) this.home.scale.setScalar(24 + 46 * Math.exp(-after * 1.1));
  }

  /** Back to the road (a new journey). */
  reset(): void {
    this.playing = false;
    this.active = false;
    this.rideOnly = false;
    this.atmosphere = 1;
    this.t = 0;
    driveChannels.delete('endingTrain');
    driveChannels.delete('endingDoor');
    driveChannels.delete('endingDoorPlug');
    this.ctx.env.sunOverride = null;
    this.ctx.env.sunOverrideWeight = 0;
    this.ctx.road.setLife(0, 0);
    this.landmarks = [];
    if (this.group) {
      this.group.traverse((o) => {
        const sprite = o as THREE.Sprite;
        if (sprite.isSprite) sprite.material.dispose();
      });
      this.ctx.scene.remove(this.group);
      this.group = null;
    }
    this.arc?.geometry.dispose();
    this.arc?.material.dispose();
    this.arc = null;
    this.arcCurve = null;
    this.runner = null;
    this.home = null;
    this.curve = null;
  }
}
