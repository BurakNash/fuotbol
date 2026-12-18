import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { BroadcastPostFXState } from '../upgrades/ui10/designerTypes';
import { BroadcastGradeShader } from '../upgrades/ui10/03C_Phase2A_CatenaryGoalNet_Floodlights_And_BroadcastPostFx';

export interface PostFXHandle {
  readonly enabled: boolean;
  updateGrade: (state: Readonly<BroadcastPostFXState>) => void;
  render: () => void;
  resize: (width: number, height: number) => void;
  dispose: () => void;
}

/**
 * SoftwareGL-safe ACES Filmic + selective floodlight/spark UnrealBloom + BroadcastGradeShaderPass pipeline.
 * - Uses HalfFloatType render target (fallback UnsignedByteType) to prevent HDR banding.
 * - Single-pass BroadcastGradeShaderPass after UnrealBloomPass (anamorphic vignette, trauma radial chromatic micro-fringe, curveCinematic speed pulse, luma sharpen).
 * - Hard-bypasses EffectComposer on SoftwareGL (0 extra FBOs, 0 WebGL errors).
 */
export function createPostFXPipeline(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  isSoftwareGl: boolean,
  width: number,
  height: number
): PostFXHandle {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);

  if (isSoftwareGl) {
    return {
      enabled: false,
      updateGrade() {
        // SoftwareGL 0-FBO bypass
      },
      render() {
        renderer.render(scene, camera);
      },
      resize() {
        // Direct renderer resize handled by StadiumScene ResizeObserver
      },
      dispose() {
        // No FBOs allocated in SoftwareGL bypass mode
      },
    };
  }

  const gl = renderer.getContext();
  const supportsHalfFloat =
    renderer.capabilities.isWebGL2 || Boolean(gl.getExtension('OES_texture_half_float'));
  const rtType = supportsHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;

  const renderTarget = new THREE.WebGLRenderTarget(safeW, safeH, {
    type: rtType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    samples: renderer.capabilities.isWebGL2 ? 4 : 0,
  });

  const composer = new EffectComposer(renderer, renderTarget);
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.setSize(safeW, safeH);

  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);

  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(safeW, safeH),
    0.12, // subtle atmospheric bloom for stadium floodlights & sparks only
    0.30, // radius
    1.36 // high HDR threshold so turf grass and chalk lines never bloom or glare
  );
  if (bloomPass.materialHighPassFilter?.fragmentShader) {
    bloomPass.materialHighPassFilter.fragmentShader =
      bloomPass.materialHighPassFilter.fragmentShader.replace(
        'vec4 texel = texture2D( tDiffuse, vUv );',
        `vec4 texel = texture2D( tDiffuse, vUv );
        texel.r = (texel.r >= 0.0 && texel.r < 65000.0) ? texel.r : 0.0;
        texel.g = (texel.g >= 0.0 && texel.g < 65000.0) ? texel.g : 0.0;
        texel.b = (texel.b >= 0.0 && texel.b < 65000.0) ? texel.b : 0.0;
        texel.a = (texel.a >= 0.0 && texel.a <= 1.0) ? texel.a : 1.0;`
      );
  }
  composer.addPass(bloomPass);

  const gradePass = new ShaderPass(BroadcastGradeShader);
  gradePass.uniforms.uResolution.value.set(
    safeW * renderer.getPixelRatio(),
    safeH * renderer.getPixelRatio()
  );
  composer.addPass(gradePass);

  const outputPass = new OutputPass();
  composer.addPass(outputPass);

  return {
    enabled: true,
    updateGrade(state: Readonly<BroadcastPostFXState>) {
      gradePass.uniforms.uVignetteIntensity.value = state.vignetteIntensity;
      gradePass.uniforms.uChromaticTrauma.value = state.chromaticTrauma;
      gradePass.uniforms.uSpeedRadialStrength.value = state.speedRadialStrength;
      gradePass.uniforms.uExposureBoost.value = state.exposureBoost;
      gradePass.uniforms.uLumaSharpenStrength.value = state.lumaSharpenStrength;
    },
    render() {
      composer.render();
    },
    resize(w: number, h: number) {
      const nw = Math.max(1, w);
      const nh = Math.max(1, h);
      const pr = renderer.getPixelRatio();
      composer.setSize(nw, nh);
      bloomPass.setSize(nw, nh);
      gradePass.uniforms.uResolution.value.set(nw * pr, nh * pr);
    },
    dispose() {
      bloomPass.dispose();
      gradePass.dispose();
      outputPass.dispose();
      renderPass.dispose();
      composer.dispose();
      renderTarget.dispose();
    },
  };
}
