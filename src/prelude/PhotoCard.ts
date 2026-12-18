import * as THREE from 'three';
import { toonify } from '../art/ArtModels';
import { mulberry32 } from '../core/math';

/** The print: 6 × 4 inches with a deckled white border (a photograph of the 1980s). */
export const PHOTO_W = 0.152;
export const PHOTO_H = 0.104;
const BORDER = 0.007;
export const PAPER_HALF_HEIGHT = PHOTO_H / 2 + BORDER;

const IMAGE_VERTEX = /* glsl */ `
uniform float uCurl;
varying vec2 vUv;
varying vec3 vViewPos;
varying vec3 vViewNormal;
void main() {
  vUv = uv;
  // The paper has curled a little across its width (it has been held many times): its sheen bends with it.
  vec3 n = normalize(vec3(-8.0 * uCurl * position.x, 0.0, 1.0));
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vViewPos = mv.xyz;
  vViewNormal = normalize(normalMatrix * n);
  gl_Position = projectionMatrix * mv;
}
`;

const IMAGE_FRAGMENT = /* glsl */ `
uniform sampler2D tPhoto;
uniform float uAge;
uniform float uReveal;
uniform float uLight;
uniform float uLife;
uniform float uGloss;
uniform float uEdge;
uniform float uFade;
uniform vec3 uGlossDir;
uniform vec3 uTint;
varying vec2 vUv;
varying vec3 vViewPos;
varying vec3 vViewNormal;

float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}

void main() {
  vec3 c = texture2D(tPhoto, vUv).rgb;
  // An old black-and-white print: warm tone, lifted blacks, creamy whites, the contrast of a small camera.
  float l = dot(c, vec3(0.299, 0.587, 0.114));
  l = smoothstep(0.02, 0.98, l);
  vec3 print = mix(vec3(0.16, 0.13, 0.11), vec3(0.94, 0.9, 0.81), l) * vec3(1.03, 1.0, 0.93);
  // The colour seeps back from the middle of the picture, its front soft and uneven.
  float d = distance(vUv, vec2(0.52, 0.5)) * 1.3 + (noise(vUv * 7.0) - 0.5) * 0.22;
  float alive = smoothstep(d - 0.12, d + 0.12, uReveal * 1.35 - 0.05);
  float age = uAge * (1.0 - alive);
  vec3 col = mix(c, print, age);
  // Grain, a few dust specks and two fine scratches of an old print.
  col += (hash(floor(vUv * vec2(520.0, 360.0))) - 0.5) * 0.07 * age;
  float speck = step(0.9972, hash(floor(vUv * vec2(260.0, 180.0)) + 7.0));
  col = mix(col, vec3(0.96, 0.94, 0.88), speck * 0.5 * age);
  float s1 = 1.0 - smoothstep(0.0006, 0.0016, abs(vUv.x - 0.27 - vUv.y * 0.06));
  float s2 = 1.0 - smoothstep(0.0005, 0.0014, abs(vUv.y - 0.71 + vUv.x * 0.04)) * step(0.55, vUv.x);
  col = mix(col, vec3(0.92, 0.9, 0.84), (s1 * 0.35 + s2 * 0.25) * age * step(vUv.y, 0.86));
  // The print darkens a little toward its edges.
  vec2 q = vUv - 0.5;
  col *= 1.0 - dot(q, q) * 0.85 * age;
  // Lit by the carriage while it is a print; once it lives it shines with its own light.
  col *= mix(uLight, 1.0, uLife) * uTint;
  // The gloss of the paper catching the window as it tilts (fading as the picture opens up).
  vec3 r = reflect(normalize(vViewPos), normalize(vViewNormal));
  float g = pow(max(dot(r, uGlossDir), 0.0), 5.0);
  col += vec3(1.0, 0.97, 0.9) * g * uGloss * 0.22;
  // Its edges melt into the scene behind as the photograph opens up.
  float edge = 1.0;
  if (uEdge > 0.0) {
    vec2 e = min(vUv, 1.0 - vUv);
    float m = min(e.x, e.y) + (noise(vUv * 9.0) - 0.5) * uEdge * 0.16;
    edge = smoothstep(0.0, uEdge, m);
  }
  gl_FragColor = vec4(col, edge * uFade);
}
`;

/** The deckled outline of the print: a rectangle whose edges wave in small scallops. */
function deckledShape(w: number, h: number, amp: number, step: number): THREE.Shape {
  const shape = new THREE.Shape();
  const rng = mulberry32(1986);
  const pts: THREE.Vector2[] = [];
  const edge = (x0: number, y0: number, x1: number, y1: number, nx: number, ny: number) => {
    const len = Math.hypot(x1 - x0, y1 - y0);
    const n = Math.max(2, Math.round(len / step) * 2);
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const wave = Math.abs(Math.sin(t * Math.PI * (n / 2))) * amp * (0.85 + rng() * 0.3);
      pts.push(new THREE.Vector2(x0 + (x1 - x0) * t + nx * wave, y0 + (y1 - y0) * t + ny * wave));
    }
  };
  const x = w / 2;
  const y = h / 2;
  edge(-x, -y, x, -y, 0, 1);
  edge(x, -y, x, y, -1, 0);
  edge(x, y, -x, y, 0, -1);
  edge(-x, y, -x, -y, 1, 0);
  shape.setFromPoints(pts);
  return shape;
}

/**
 * The old photograph of the first memory's yard: a deckled card of aged paper and, on it, the picture, which is the
 * real yard on the planet drawn from where the photograph was taken (`target`, rendered by the prelude). As a print it
 * is a faded black-and-white photo; `reveal` lets the colour seep back, `life` makes it shine with its own light,
 * `edge` melts its border away, and `stretch` widens the picture (and its render) to the screen's shape so it can fill
 * the view exactly when the player falls into it.
 */
export class PhotoCard {
  readonly group = new THREE.Group();
  /** Pick volume (the card and a margin). */
  readonly collider: THREE.Mesh;
  readonly target: THREE.WebGLRenderTarget;
  private readonly paper: THREE.Mesh<THREE.ShapeGeometry, THREE.Material>;
  private readonly back: THREE.Mesh<THREE.ShapeGeometry, THREE.Material>;
  private readonly image: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly paperMats: THREE.Material[] = [];
  /** Width / height of the picture now (3:2 as a print, the screen's shape when it fills the view). */
  aspect = PHOTO_W / PHOTO_H;
  /** Height of the picture now (metres). */
  height = PHOTO_H;

  constructor() {
    this.group.name = 'prelude-photo';
    this.target = new THREE.WebGLRenderTarget(768, 524, { samples: 4, type: THREE.UnsignedByteType, depthBuffer: true, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    // Drawn like the screen (tone mapping and sRGB output) into a plain 8-bit buffer: the values are the displayed ones.
    this.target.texture.colorSpace = THREE.SRGBColorSpace;
    this.target.texture.internalFormat = 'RGBA8';
    (this.target as unknown as { isXRRenderTarget: boolean }).isXRRenderTarget = true;

    const shape = deckledShape(PHOTO_W + BORDER * 2, PHOTO_H + BORDER * 2, 0.0011, 0.0042);
    // (the paper is lit a little from within: held up against the window its face would otherwise go grey)
    const front = new THREE.MeshStandardMaterial({ color: '#f2ead6', roughness: 0.75, side: THREE.FrontSide, transparent: true, emissive: '#f2ead6', emissiveIntensity: 0.34 });
    const backMat = new THREE.MeshStandardMaterial({ color: '#e2d6b8', roughness: 0.9, side: THREE.FrontSide, transparent: true, emissive: '#e2d6b8', emissiveIntensity: 0.25 });
    this.paper = new THREE.Mesh(new THREE.ShapeGeometry(shape, 2), front);
    this.back = new THREE.Mesh(new THREE.ShapeGeometry(shape, 2), backMat);
    this.back.rotation.y = Math.PI;
    this.back.position.z = -0.0003;
    for (const m of [this.paper, this.back]) {
      toonify(m, true, false, false);
      m.receiveShadow = true;
      m.castShadow = true;
      this.paperMats.push(m.material as THREE.Material);
      this.group.add(m);
    }
    this.image = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1, 8, 4),
      new THREE.ShaderMaterial({
        vertexShader: IMAGE_VERTEX,
        fragmentShader: IMAGE_FRAGMENT,
        transparent: true,
        depthWrite: true,
        toneMapped: false,
        uniforms: {
          tPhoto: { value: this.target.texture },
          uAge: { value: 1 },
          uReveal: { value: 0 },
          uLight: { value: 0.8 },
          uLife: { value: 0 },
          uGloss: { value: 0.5 },
          uEdge: { value: 0 },
          uFade: { value: 1 },
          uCurl: { value: 0.09 },
          uGlossDir: { value: new THREE.Vector3(0.4, 0.5, 0.75).normalize() },
          uTint: { value: new THREE.Color(1, 1, 1) },
        },
      }),
    );
    this.image.position.z = 0.0002;
    this.image.renderOrder = 2;
    this.group.add(this.image);
    this.collider = new THREE.Mesh(new THREE.BoxGeometry(PHOTO_W + 0.05, PHOTO_H + 0.05, 0.04), new THREE.MeshBasicMaterial({ visible: false }));
    this.collider.name = 'collider:photo';
    this.group.add(this.collider);
    this.setSize(PHOTO_H, PHOTO_W / PHOTO_H);
  }

  get uniforms(): Record<string, THREE.IUniform> {
    return this.image.material.uniforms;
  }

  /** Picture height (metres) and shape; the paper border follows the print's size while it is still a print. */
  setSize(height: number, aspect: number): void {
    this.height = height;
    this.aspect = aspect;
    const w = height * aspect;
    this.image.scale.set(w, height, 1);
    const k = height / PHOTO_H;
    this.paper.scale.set((w + BORDER * 2 * k) / (PHOTO_W + BORDER * 2), k, 1);
    this.back.scale.copy(this.paper.scale);
  }

  /** 0..1 how much of the paper border is left (it fades as the picture opens up). */
  setPaper(alpha: number): void {
    for (const m of this.paperMats) {
      m.opacity = alpha;
      m.visible = alpha > 0.002;
      m.depthWrite = alpha > 0.98;
    }
  }

  /** The picture's render target follows the shape of the picture (and, filling the screen, the screen's resolution). */
  ensureTarget(width: number, height: number): void {
    const w = Math.max(16, Math.round(width));
    const h = Math.max(16, Math.round(height));
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);
  }

  dispose(): void {
    this.target.dispose();
    this.paper.geometry.dispose();
    this.back.geometry.dispose();
    for (const m of this.paperMats) m.dispose();
    this.image.geometry.dispose();
    this.image.material.dispose();
    this.collider.geometry.dispose();
    (this.collider.material as THREE.Material).dispose();
  }
}
