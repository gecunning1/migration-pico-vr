import * as THREE from 'three';
import type { ScreenFilter } from '../post/ScreenFilter';
import type { VRQualityTier } from './VRQuality';

const EYE_RENDER_SCALE: Readonly<Record<VRQualityTier, number>> = {
  low: 0.50,
  balanced: 0.58,
  ultra: 0.65,
};

interface FramebufferProperties {
  __webglFramebuffer?: WebGLFramebuffer;
}

/** PICO's packed projection layer receives two color images rendered with separately cleared depth. */
export class VRPicoStereo {
  private readonly camera = new THREE.PerspectiveCamera();
  private readonly eyeTarget = Object.assign(
    new THREE.WebGLRenderTarget(1, 1, {
      internalFormat: 'RGBA8',
      depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType),
    }),
    { isXRRenderTarget: true },
  );
  private readonly postTarget = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  private readonly inkBuffer = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  private readonly textLayer = new THREE.Scene();

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    this.camera.matrixAutoUpdate = false;
    this.camera.matrixWorldAutoUpdate = false;
    this.eyeTarget.texture.colorSpace = renderer.outputColorSpace;
    this.textLayer.matrixWorldAutoUpdate = false;
  }

  render(
    scene: THREE.Scene,
    tier: VRQualityTier,
    worldText: THREE.Group,
    vrPanels: THREE.Group,
    filter: ScreenFilter | null,
    frameTime: number,
  ): boolean {
    const renderer = this.renderer;
    const { xr, shadowMap } = renderer;
    const target = renderer.getRenderTarget();
    const eyes = xr.getCamera().cameras;
    const layer = xr.getBaseLayer();
    if (!target || target.samples !== 0 || !layer?.ignoreDepthValues
      || !('textureWidth' in layer) || eyes.length !== 2) return false;

    const left = eyes[0]!.viewport;
    const right = eyes[1]!.viewport;
    if (left.z <= 0 || left.w <= 0 || right.z <= 0 || right.w <= 0
      || left.x < 0 || left.y < 0 || right.y < 0 || left.x + left.z > right.x
      || right.x + right.z > target.width || Math.max(left.y + left.w, right.y + right.w) > target.height) return false;

    const gl = renderer.getContext() as WebGL2RenderingContext;
    const destination = (renderer.properties.get(target) as FramebufferProperties).__webglFramebuffer;
    if (!destination) return false;
    const updateShadows = shadowMap.autoUpdate;
    const autoClear = renderer.autoClear;
    const updateMatrices = scene.matrixWorldAutoUpdate;
    const scale = EYE_RENDER_SCALE[tier];
    const roots: THREE.Object3D[] = [worldText, vrPanels].filter(root => {
      if (!root.children.some(child => child.visible)) return false;
      let object: THREE.Object3D | null = root;
      while (object && object !== scene && object.visible) object = object.parent;
      return object === scene;
    });
    const textMaterials: THREE.Material[] = [];
    const subtitleMaterials = new Set<THREE.Material>();
    if (roots.includes(worldText)) {
      worldText.traverseVisible(object => {
        const mesh = object as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
        if (!mesh.isMesh) return;
        textMaterials.push(mesh.material);
        if (mesh.userData.vrSubtitle && mesh.material.depthTest) subtitleMaterials.add(mesh.material);
      });
    }
    const lights: THREE.Light[] = [];
    let needsLabelLighting = false;
    scene.traverseVisible(object => {
      const mesh = object as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
      if (mesh.isMesh && mesh.userData.label) {
        roots.push(mesh);
        textMaterials.push(mesh.material);
        needsLabelLighting ||= !('isMeshBasicMaterial' in mesh.material);
      }
      const light = object as THREE.Light;
      if (light.isLight) lights.push(light);
    });
    const needsDepth = textMaterials.some(material => material.depthTest && !subtitleMaterials.has(material));
    const alphaMarkers = textMaterials.filter(material => material.blending === THREE.CustomBlending);
    this.textLayer.fog = scene.fog;
    this.textLayer.environment = scene.environment;
    // Draw these subtrees with their original world matrices and without redrawing the world.
    this.textLayer.children = needsLabelLighting ? [...roots, ...lights] : roots;
    try {
      xr.enabled = false;
      renderer.autoClear = true;
      // The two eyes use the same scene state and update their own view matrices below.
      if (updateMatrices) scene.updateMatrixWorld();
      scene.matrixWorldAutoUpdate = false;
      // World text marks desktop post effects in alpha. XR needs ordinary alpha compositing here.
      for (const material of alphaMarkers) material.blending = THREE.NormalBlending;
      for (const material of subtitleMaterials) material.depthTest = false;
      for (const [index, eye] of eyes.entries()) {
        const view = eye.viewport;
        const width = Math.max(1, Math.round(view.z * scale));
        const height = Math.max(1, Math.round(view.w * scale));
        this.eyeTarget.setSize(width, height);
        this.camera.matrixWorld.copy(eye.matrixWorld);
        this.camera.matrixWorldInverse.copy(eye.matrixWorldInverse);
        this.camera.projectionMatrix.copy(eye.projectionMatrix);
        this.camera.projectionMatrixInverse.copy(eye.projectionMatrixInverse);
        this.camera.layers.mask = eye.layers.mask;
        this.camera.near = eye.near;
        this.camera.far = eye.far;

        renderer.setRenderTarget(this.eyeTarget);
        renderer.autoClear = true;
        for (const root of roots) root.visible = false;
        renderer.render(scene, this.camera);
        for (const root of roots) root.visible = true;
        shadowMap.autoUpdate = false;

        const sceneBuffer = (renderer.properties.get(this.eyeTarget) as FramebufferProperties).__webglFramebuffer ?? null;
        let colorBuffer = sceneBuffer;
        if (filter) {
          renderer.autoClear = false;
          filter.drawEye(renderer, this.camera, this.eyeTarget, this.postTarget, this.inkBuffer, index === 0 ? frameTime : 0, scale);
          colorBuffer = (renderer.properties.get(this.postTarget) as FramebufferProperties).__webglFramebuffer ?? null;
        }
        renderer.setRenderTarget(target);
        renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, colorBuffer);
        gl.blitFramebuffer(0, 0, width, height, view.x, view.y, view.x + view.z, view.y + view.w, gl.COLOR_BUFFER_BIT, gl.LINEAR);
        renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, destination);
        if (roots.length) {
          if (needsDepth) {
            renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, sceneBuffer);
            gl.blitFramebuffer(0, 0, width, height, view.x, view.y, view.x + view.z, view.y + view.w, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
            renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, destination);
          }
          renderer.autoClear = false;
          renderer.state.viewport(view);
          renderer.render(this.textLayer, this.camera);
        }
      }
    } finally {
      for (const root of roots) root.visible = true;
      for (const material of subtitleMaterials) material.depthTest = true;
      for (const material of alphaMarkers) material.blending = THREE.CustomBlending;
      this.textLayer.children = [];
      scene.matrixWorldAutoUpdate = updateMatrices;
      renderer.setRenderTarget(target);
      renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, destination);
      renderer.autoClear = autoClear;
      shadowMap.autoUpdate = updateShadows;
      xr.enabled = true;
    }
    return true;
  }

  dispose(): void {
    this.eyeTarget.depthTexture?.dispose();
    this.eyeTarget.dispose();
    this.postTarget.dispose();
    this.inkBuffer.dispose();
  }
}
