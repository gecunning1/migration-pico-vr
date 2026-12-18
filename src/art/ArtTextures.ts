import * as THREE from 'three';
import { mulberry32 } from '../core/math';

/*
 * Small procedural textures for the stylized art: drawn once on a canvas at
 * first use and shared by every material that needs them.
 */

export type ArtTextureName = 'leaf';

const cache = new Map<ArtTextureName, THREE.Texture>();

/**
 * A cluster of pointed leaves fanning out from the centre, like brush strokes.
 * Grey levels only (vertex / instance colours tint it); the alpha channel cuts
 * the ragged leafy outline of a crown card.
 */
function leafTexture(): THREE.Texture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const tex = new THREE.CanvasTexture(canvas);
  if (!ctx) return tex;
  const rng = mulberry32(7331);
  const c = size / 2;
  const reach = size * 0.43;
  for (let i = 0; i < 92; i++) {
    const a = rng() * Math.PI * 2;
    const r = Math.sqrt(rng()) * reach * 0.8;
    const len = size * (0.11 + rng() * 0.08) * (1 - (0.28 * r) / reach);
    const wid = len * (0.32 + rng() * 0.14);
    const g = 214 + Math.floor(rng() * 41);
    ctx.save();
    ctx.translate(c + Math.cos(a) * r, c + Math.sin(a) * r);
    // Leaves point away from the cluster centre, so the card edge reads as leaf tips.
    ctx.rotate(a + (rng() - 0.5) * 1.2);
    const grad = ctx.createLinearGradient(-len * 0.2, 0, len, 0);
    const dark = Math.floor(g * 0.84);
    grad.addColorStop(0, `rgb(${dark},${dark},${dark})`);
    grad.addColorStop(1, `rgb(${g},${g},${g})`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(-len * 0.2, 0);
    ctx.quadraticCurveTo(len * 0.32, -wid, len, (rng() - 0.5) * wid * 0.4);
    ctx.quadraticCurveTo(len * 0.32, wid, -len * 0.2, 0);
    ctx.fill();
    ctx.restore();
  }
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export function artTexture(name: ArtTextureName): THREE.Texture {
  let tex = cache.get(name);
  if (!tex) {
    tex = leafTexture();
    cache.set(name, tex);
  }
  return tex;
}
