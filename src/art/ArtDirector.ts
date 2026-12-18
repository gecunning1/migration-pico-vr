import type { SceneConfig } from '../core/Config';
import type { PathFrame, PlanetPath } from '../player/PlanetPath';
import type { Environment } from '../world/Environment';
import * as THREE from 'three';
import { ART, ART_LAMPS, ART_QUALITY, ART_RANGES, WIND } from './ArtShaders';

/** Sorted ranges with touching or overlapping neighbours joined, at most ART_RANGES (the last ones absorb the rest). */
function merge(ranges: Array<[number, number]>): Array<[number, number]> {
  const sorted = ranges.sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + 10) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  while (out.length > ART_RANGES) {
    const b = out.pop()!;
    out[out.length - 1]![1] = b[1];
  }
  return out;
}

function fill(target: THREE.Vector2[], ranges: Array<[number, number]>): void {
  target.forEach((v, i) => {
    const r = ranges[i];
    if (r) v.set(r[0], r[1]);
    else v.set(1, 0);
  });
}

const lampQueue: THREE.Vector4[] = [];
let lampCount = 0;
const _lamp = new THREE.Vector3();

/**
 * A street lamp shining this frame (head position, strength 0..1); the nearest ones light the scene. `mood`: a lamp of
 * a chapter's emotional look (it lights the scene's own surfaces, not the data charts).
 */
export function queueLamp(world: THREE.Vector3, strength: number, mood = false): void {
  const lamp = lampQueue[lampCount] ?? (lampQueue[lampCount] = new THREE.Vector4());
  lamp.set(world.x, world.y, world.z, mood ? -Math.max(strength, 1e-4) : strength);
  lampCount++;
}

const digital = { strength: 0, radius: 0, origin: new THREE.Vector3(), basis: new THREE.Matrix3(), color: new THREE.Color() };

/**
 * A memory turning digital this frame: surfaces within `radius` of `origin` become a glowing grid (`basis`:
 * local right / up / back axes there). The strongest request of the frame wins.
 */
export function queueDigitize(origin: THREE.Vector3, basis: THREE.Matrix3, radius: number, strength: number, color: THREE.Color): void {
  if (strength <= digital.strength) return;
  digital.strength = strength;
  digital.radius = radius;
  digital.origin.copy(origin);
  digital.basis.copy(basis);
  digital.color.copy(color);
}

/**
 * Drives the shared uniforms of the stylized art every frame: shader time,
 * the gusts of a wind blowing diagonally across the road (fixed on the
 * planet, see uWindBearing), the player's feet parting the grass, the current sky mirrored by water, the stretch of
 * road drawn with toon light (the dressed nodes plus their margins) and the
 * street lamps shining nearby.
 */
export class ArtDirector {
  /** Turn of the two gust layers about the planet's axis (radians). */
  private readonly spin = [0, 0];
  /** Dynamic cap on simultaneous street lamps (adjusted by VR 3-tier quality presets). */
  maxLamps = ART_LAMPS;

  constructor(planetRadius: number) {
    ART.uPlanetRadius.value = planetRadius;
    ART.uEmoGround.value = planetRadius;
  }

  setNodes(nodes: readonly SceneConfig[]): void {
    const toon: Array<[number, number]> = [];
    const meadow: Array<[number, number]> = [];
    for (const node of nodes) {
      // Every node is drawn in toon light (props default to it); only meadows paint their dirt road into grass.
      const ext = node.art?.extend ?? [6, 6];
      const range: [number, number] = [node.pathRange[0] - (ext[0] ?? 6) + 5, node.pathRange[1] + (ext[1] ?? 6) - 5];
      toon.push(range);
      if (node.art && (node.art.style ?? 'meadow') === 'meadow') meadow.push([...range]);
    }
    fill(ART.uToonRanges.value, merge(toon));
    fill(ART.uMeadowRanges.value, merge(meadow));
  }

  update(dt: number, path: PlanetPath, s: number, x: number, frame: PathFrame, env: Environment): void {
    ART.uTime.value += dt;
    const gust = Math.max(WIND.rope, WIND.prelude);
    ART.uWindStrength.value = 1 + 1.7 * gust;
    ART.uClothWind.value = gust;
    path.localToWorld(s, x, 0, ART.uPusher.value);
    // The gusts sweep east about the planet's axis (~7 and ~4.6 m/s on the equator), angles kept small for precision.
    this.spin[0] = (this.spin[0] + dt * 0.0826) % (Math.PI * 2);
    this.spin[1] = (this.spin[1] + dt * 0.0535) % (Math.PI * 2);
    ART.uWindSpin.value.set(Math.cos(this.spin[0]), Math.sin(this.spin[0]), Math.cos(this.spin[1]), Math.sin(this.spin[1]));
    ART.uSkyTop.value.copy(env.current.skyTop);
    ART.uSkyHorizon.value.copy(env.current.skyHorizon);
    this.uploadLamps(frame.pos);
    this.uploadDigital();
  }

  private uploadDigital(): void {
    ART.uDigitalTime.value = ART.uTime.value;
    ART.uDigital.value = digital.strength;
    if (digital.strength > 0) {
      ART.uDigitalRadius.value = digital.radius;
      ART.uDigitalOrigin.value.copy(digital.origin);
      ART.uDigitalBasis.value.copy(digital.basis);
      ART.uDigitalColor.value.copy(digital.color);
    }
    digital.strength = 0;
  }

  private uploadLamps(focus: THREE.Vector3): void {
    const near = lampQueue.slice(0, lampCount).sort((a, b) => _lamp.set(a.x, a.y, a.z).distanceToSquared(focus) - _lamp.set(b.x, b.y, b.z).distanceToSquared(focus));
    const n = Math.min(near.length, ART_LAMPS, Math.max(0, this.maxLamps));
    for (let i = 0; i < n; i++) ART.uLamps.value[i]!.copy(near[i]!);
    ART.uLampCount.value = n;
    lampCount = 0;
  }

  /** Share of grass, flowers and crops drawn: the quality setting, lowered with the shadows when frames are slow. */
  static density(quality: 'auto' | 'high' | 'low', shadowLevel: number, override?: number): number {
    const d = override ?? (quality === 'low' ? 0.5 : shadowLevel <= 0 ? 0.6 : shadowLevel === 1 ? 0.8 : 1);
    ART_QUALITY.density = d;
    return d;
  }
}
