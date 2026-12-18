import * as THREE from 'three';
import { BALL_RADIUS, BALL_VISUAL_SCALE } from '../../game/constants';
import { ActionType, MatchEngineState, Vec3 } from '../../game/types';
import { getSharedContactShadowTexture } from '../../three/PlayerMesh';
import { classifyBallSpinRegimeZeroGC } from './designerCore';
import {
  BallAerodynamicVisualState,
  UI10_BALL_RIBBON_SEGMENTS,
  Ui10VisualDynamicsRuntimeSoA,
} from './designerTypes';

/**
 * Computes normalized wind-animation intensity (0..1) behind a curved pass/cross/shot strictly from
 * the degree of Magnus curve (|spinY|) and ball flight speed. Returns 0 for owned, slow, or straight balls.
 */
export function computeCurvedPassWindIntensity01(
  spinY: number,
  speedMps: number,
  activePassType: ActionType | null,
  isOwned: boolean
): number {
  if (isOwned) return 0;
  const absSpin = Math.abs(spinY);
  if (absSpin < 5.5 || speedMps < 7.5) return 0;
  if (
    activePassType !== ActionType.LOW_PASS &&
    activePassType !== ActionType.THROUGH_BALL &&
    activePassType !== ActionType.LOB_PASS
  ) {
    return 0;
  }
  const spinT = Math.min(1, Math.max(0, (absSpin - 5.5) / 20.5));
  const speedT = Math.min(1, Math.max(0, (speedMps - 7.5) / 7.5));
  // Smooth ease-in curve so gentle curves produce a whisper-light breeze and big bends show clean sleek wind ribbons
  const easedSpin = spinT * spinT * (3 - 2 * spinT);
  return easedSpin * (0.35 + 0.65 * speedT);
}

// MODULE: src/upgrades/ui10/vfx/aerodynamicBallRibbon.ts
export class AerodynamicBallRibbonVfx {
  public readonly group = new THREE.Group();
  public readonly coreRibbonMesh: THREE.Mesh;
  public readonly vortexFilamentsMesh: THREE.Mesh;
  public readonly ballContactShadow: THREE.Mesh;

  private readonly segCount = UI10_BALL_RIBBON_SEGMENTS;
  private readonly histX = new Float32Array(UI10_BALL_RIBBON_SEGMENTS);
  private readonly histY = new Float32Array(UI10_BALL_RIBBON_SEGMENTS);
  private readonly histZ = new Float32Array(UI10_BALL_RIBBON_SEGMENTS);
  private readonly spinSignHist = new Float32Array(UI10_BALL_RIBBON_SEGMENTS);

  private readonly corePositions: Float32Array;
  private readonly coreGeo: THREE.BufferGeometry;
  private readonly coreMat: THREE.ShaderMaterial;

  private readonly filPositions: Float32Array;
  private readonly filGeo: THREE.BufferGeometry;
  private readonly filMat: THREE.ShaderMaterial;

  private readonly shadowMat: THREE.MeshBasicMaterial;
  private initialized = false;
  private smoothedWindOpacity = 0;

  private readonly uniforms = {
    uTime: { value: 0 },
    uOpacity: { value: 0 },
    uPrimaryColor: { value: new THREE.Color(0xf1f5f9) },
    uSecondaryColor: { value: new THREE.Color(0xdbeafe) },
    uRegime: { value: 0 },
  };

  constructor() {
    const N = this.segCount;
    this.corePositions = new Float32Array(N * 2 * 3);
    const coreUvs = new Float32Array(N * 2 * 2);
    const coreIndices: number[] = [];

    for (let i = 0; i < N; i++) {
      const u = i / (N - 1);
      coreUvs[i * 4] = u;
      coreUvs[i * 4 + 1] = 0.0;
      coreUvs[i * 4 + 2] = u;
      coreUvs[i * 4 + 3] = 1.0;
      if (i < N - 1) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        coreIndices.push(a, b, c, b, d, c);
      }
    }

    this.coreGeo = new THREE.BufferGeometry();
    const corePosAttr = new THREE.BufferAttribute(this.corePositions, 3);
    corePosAttr.setUsage(THREE.DynamicDrawUsage);
    this.coreGeo.setAttribute('position', corePosAttr);
    this.coreGeo.setAttribute('uv', new THREE.BufferAttribute(coreUvs, 2));
    this.coreGeo.setIndex(coreIndices);

    this.coreMat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uOpacity;
        uniform vec3 uPrimaryColor;
        uniform vec3 uSecondaryColor;
        uniform float uRegime;
        varying vec2 vUv;
        void main() {
          if (uOpacity <= 0.004) discard;
          float headFade = smoothstep(0.0, 0.16, vUv.x);
          float tailFade = pow(clamp(1.0 - vUv.x, 0.0, 1.0), 2.15);
          float crossDist = abs(vUv.y * 2.0 - 1.0);
          // Delicate translucent air-slipstream wisps (subtle hollow wake center + feathered aerodynamic edges)
          float outerWisp = pow(clamp(1.0 - crossDist, 0.0, 1.0), 1.45);
          float airShear = 0.70 + 0.30 * sin(vUv.x * 16.0 - uTime * 20.0 + crossDist * 4.5);
          float wakeSplit = 0.56 + 0.44 * smoothstep(0.10, 0.58, crossDist);
          vec3 col = mix(uPrimaryColor, uSecondaryColor, clamp(vUv.x * 1.05, 0.0, 1.0));
          float alpha = uOpacity * headFade * tailFade * outerWisp * airShear * wakeSplit;
          if (alpha <= 0.003) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    this.coreRibbonMesh = new THREE.Mesh(this.coreGeo, this.coreMat);
    this.coreRibbonMesh.frustumCulled = false;
    this.coreRibbonMesh.renderOrder = 4;

    this.filPositions = new Float32Array(N * 4 * 3);
    const filUvs = new Float32Array(N * 4 * 2);
    const filIndices: number[] = [];

    for (let strand = 0; strand < 2; strand++) {
      const baseVert = strand * N * 2;
      for (let i = 0; i < N; i++) {
        const u = i / (N - 1);
        const vIdx = (baseVert + i * 2) * 2;
        filUvs[vIdx] = u;
        filUvs[vIdx + 1] = 0.0;
        filUvs[vIdx + 2] = u;
        filUvs[vIdx + 3] = 1.0;
        if (i < N - 1) {
          const a = baseVert + i * 2;
          const b = a + 1;
          const c = a + 2;
          const d = a + 3;
          filIndices.push(a, b, c, b, d, c);
        }
      }
    }

    this.filGeo = new THREE.BufferGeometry();
    const filPosAttr = new THREE.BufferAttribute(this.filPositions, 3);
    filPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.filGeo.setAttribute('position', filPosAttr);
    this.filGeo.setAttribute('uv', new THREE.BufferAttribute(filUvs, 2));
    this.filGeo.setIndex(filIndices);

    this.filMat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uOpacity;
        uniform vec3 uSecondaryColor;
        varying vec2 vUv;
        void main() {
          if (uOpacity <= 0.006) discard;
          float along = smoothstep(0.0, 0.16, vUv.x) * pow(clamp(1.0 - vUv.x, 0.0, 1.0), 1.95);
          float across = 1.0 - abs(vUv.y * 2.0 - 1.0);
          float wisp = 0.72 + 0.28 * sin(vUv.x * 22.0 - uTime * 24.0);
          float alpha = uOpacity * 0.74 * along * pow(clamp(across, 0.0, 1.0), 1.55) * wisp;
          if (alpha <= 0.003) discard;
          gl_FragColor = vec4(mix(uSecondaryColor, vec3(0.98, 0.99, 1.0), 0.62), alpha);
        }
      `,
    });

    this.vortexFilamentsMesh = new THREE.Mesh(this.filGeo, this.filMat);
    this.vortexFilamentsMesh.frustumCulled = false;
    this.vortexFilamentsMesh.renderOrder = 5;

    this.shadowMat = new THREE.MeshBasicMaterial({
      map: getSharedContactShadowTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 0.56,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -3,
    });
    this.ballContactShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(BALL_RADIUS * 2.85, BALL_RADIUS * 2.85),
      this.shadowMat
    );
    this.ballContactShadow.rotation.x = -Math.PI * 0.5;
    this.ballContactShadow.position.y = 0.016;
    this.ballContactShadow.renderOrder = 1;

    this.coreRibbonMesh.visible = false;
    this.vortexFilamentsMesh.visible = false;
    this.ballContactShadow.visible = false;
    this.group.add(this.coreRibbonMesh, this.vortexFilamentsMesh, this.ballContactShadow);
    this.group.visible = false;
  }

  public resetHistory(ballPos: Vec3): void {
    const visualYOffset = BALL_RADIUS * (BALL_VISUAL_SCALE - 1);
    const by = ballPos.y + visualYOffset;
    for (let i = 0; i < this.segCount; i++) {
      this.histX[i] = ballPos.x;
      this.histY[i] = by;
      this.histZ[i] = ballPos.z;
      this.spinSignHist[i] = 1.0;
    }
    this.initialized = true;
  }

  public update(
    state: MatchEngineState,
    ui10Rt: Ui10VisualDynamicsRuntimeSoA,
    cameraWorldPos: THREE.Vector3,
    elapsed: number,
    _isReplayMode = false
  ): BallAerodynamicVisualState {
    const vis = classifyBallSpinRegimeZeroGC(state, ui10Rt.ballVisuals);
    const ball = state.ball;
    const visualYOffset = BALL_RADIUS * (BALL_VISUAL_SCALE - 1);
    const headX = ball.pos.x;
    const headY = ball.pos.y + visualYOffset;
    const headZ = ball.pos.z;

    if (!this.initialized) {
      this.resetHistory(ball.pos);
    }

    const jumpDistSq =
      (headX - this.histX[0]) * (headX - this.histX[0]) +
      (headY - this.histY[0]) * (headY - this.histY[0]) +
      (headZ - this.histZ[0]) * (headZ - this.histZ[0]);
    if (jumpDistSq > 16.0 || ball.ownerId !== null) {
      this.resetHistory(ball.pos);
    } else if (jumpDistSq > 0.0025) {
      for (let i = this.segCount - 1; i >= 1; i--) {
        this.histX[i] = this.histX[i - 1];
        this.histY[i] = this.histY[i - 1];
        this.histZ[i] = this.histZ[i - 1];
        this.spinSignHist[i] = this.spinSignHist[i - 1];
      }
      this.histX[0] = headX;
      this.histY[0] = headY;
      this.histZ[0] = headZ;
      this.spinSignHist[0] = ball.spin.y >= 0 ? 1.0 : -1.0;
    }

    const speedMps = Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z);
    const windDegree01 = computeCurvedPassWindIntensity01(
      ball.spin.y,
      speedMps,
      ball.activePassType,
      ball.ownerId !== null
    );
    const targetOpacity = windDegree01 > 0.01 ? 0.048 + windDegree01 * 0.22 : 0;
    const blendRate = targetOpacity > this.smoothedWindOpacity ? 0.24 : 0.20;
    this.smoothedWindOpacity += (targetOpacity - this.smoothedWindOpacity) * blendRate;
    if (this.smoothedWindOpacity < 0.005) this.smoothedWindOpacity = 0;

    this.uniforms.uOpacity.value = this.smoothedWindOpacity;
    this.uniforms.uTime.value = elapsed;
    this.uniforms.uRegime.value = vis.regime;
    this.ballContactShadow.visible = false;

    if (this.smoothedWindOpacity <= 0.005) {
      this.coreRibbonMesh.visible = false;
      this.vortexFilamentsMesh.visible = false;
      this.group.visible = false;
      return vis;
    }

    // Build camera-facing tapered wind slipstream & subtle dual curling air wisps scaled to curve degree
    const N = this.segCount;
    const activeTrailFrac = 0.34 + windDegree01 * 0.62; // Mild curve = compact wisp; big curve = graceful longer stream
    const baseHalfW = (0.072 + windDegree01 * 0.082) * (BALL_VISUAL_SCALE / 1.7);
    const filHalfW = (0.015 + windDegree01 * 0.014) * (BALL_VISUAL_SCALE / 1.7);
    const filSwirlAmp = (0.064 + windDegree01 * 0.115) * (BALL_VISUAL_SCALE / 1.7);

    for (let i = 0; i < N; i++) {
      const u = i / (N - 1);
      // Compress history sampling into activeTrailFrac so mild curves have naturally shorter trails
      const srcF = u * (N - 1) * activeTrailFrac;
      const idx0 = Math.min(N - 1, Math.floor(srcF));
      const idx1 = Math.min(N - 1, idx0 + 1);
      const frac = srcF - idx0;

      const px = this.histX[idx0] + (this.histX[idx1] - this.histX[idx0]) * frac;
      const py = this.histY[idx0] + (this.histY[idx1] - this.histY[idx0]) * frac;
      const pz = this.histZ[idx0] + (this.histZ[idx1] - this.histZ[idx0]) * frac;

      const prevIdx = Math.max(0, idx0 - 1);
      const nextIdx = Math.min(N - 1, idx0 + 1);
      let tx = this.histX[prevIdx] - this.histX[nextIdx];
      let ty = this.histY[prevIdx] - this.histY[nextIdx];
      let tz = this.histZ[prevIdx] - this.histZ[nextIdx];
      const tLen = Math.hypot(tx, ty, tz);
      if (tLen > 1e-4) {
        tx /= tLen;
        ty /= tLen;
        tz /= tLen;
      } else {
        tx = 1;
        ty = 0;
        tz = 0;
      }

      // Cross tangent with view vector so the delicate wind ribbon faces broadcast & close-up cameras cleanly
      let vx = cameraWorldPos.x - px;
      let vy = cameraWorldPos.y - py;
      let vz = cameraWorldPos.z - pz;
      const vLen = Math.hypot(vx, vy, vz) || 1;
      vx /= vLen;
      vy /= vLen;
      vz /= vLen;

      let sx = ty * vz - tz * vy;
      let sy = tz * vx - tx * vz;
      let sz = tx * vy - ty * vx;
      const sLen = Math.hypot(sx, sy, sz);
      if (sLen > 1e-4) {
        sx /= sLen;
        sy /= sLen;
        sz /= sLen;
      } else {
        sx = 0;
        sy = 1;
        sz = 0;
      }

      // Up vector perpendicular to tangent & side for helical air-vortex filaments
      const ux = sy * tz - sz * ty;
      const uy = sz * tx - sx * tz;
      const uz = sx * ty - sy * tx;

      const taper = Math.sin(Math.min(1, u * 4.5) * Math.PI * 0.5) * Math.pow(1.0 - u, 0.72);
      const halfW = baseHalfW * taper;
      const cOff = i * 6;
      this.corePositions[cOff] = px - sx * halfW;
      this.corePositions[cOff + 1] = Math.max(0.03, py - sy * halfW);
      this.corePositions[cOff + 2] = pz - sz * halfW;
      this.corePositions[cOff + 3] = px + sx * halfW;
      this.corePositions[cOff + 4] = Math.max(0.03, py + sy * halfW);
      this.corePositions[cOff + 5] = pz + sz * halfW;

      const spinSign = this.spinSignHist[idx0] || 1.0;
      const filTaper = taper * (0.45 + 0.55 * u);
      const fw = filHalfW * taper;
      for (let strand = 0; strand < 2; strand++) {
        const angle =
          u * (5.2 + windDegree01 * 5.0) * spinSign -
          elapsed * (10.0 + windDegree01 * 6.0) +
          strand * Math.PI;
        const radial = filSwirlAmp * filTaper;
        const ox = (sx * Math.cos(angle) + ux * Math.sin(angle)) * radial;
        const oy = (sy * Math.cos(angle) + uy * Math.sin(angle)) * radial;
        const oz = (sz * Math.cos(angle) + uz * Math.sin(angle)) * radial;
        const cx = px + ox;
        const cy = Math.max(0.04, py + oy);
        const cz = pz + oz;
        const fOff = (strand * N + i) * 6;
        this.filPositions[fOff] = cx - sx * fw;
        this.filPositions[fOff + 1] = Math.max(0.03, cy - sy * fw);
        this.filPositions[fOff + 2] = cz - sz * fw;
        this.filPositions[fOff + 3] = cx + sx * fw;
        this.filPositions[fOff + 4] = Math.max(0.03, cy + sy * fw);
        this.filPositions[fOff + 5] = cz + sz * fw;
      }
    }

    (this.coreGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.filGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    this.coreRibbonMesh.visible = true;
    this.vortexFilamentsMesh.visible = windDegree01 >= 0.16;
    this.group.visible = true;
    return vis;
  }

  public dispose(): void {
    this.coreGeo.dispose();
    this.coreMat.dispose();
    this.filGeo.dispose();
    this.filMat.dispose();
    this.ballContactShadow.geometry.dispose();
    this.shadowMat.dispose();
  }
}

// MODULE: src/upgrades/ui10/vfx/diegeticPitchReticles.ts
export class DiegeticPassAndAerialReticles {
  public readonly group = new THREE.Group();

  private readonly passRibbonMesh: THREE.Mesh;
  private readonly passUniforms = {
    uTime: { value: 0 },
    uOpacity: { value: 0 },
    uColor: { value: new THREE.Color(0x00f5d4) },
  };

  private readonly outerDropRing: THREE.Mesh;
  private readonly innerTimingRing: THREE.Mesh;
  private readonly headerBeaconMesh: THREE.Mesh;
  private readonly outerDropMat: THREE.MeshBasicMaterial;
  private readonly innerTimingMat: THREE.MeshBasicMaterial;
  private readonly beaconUniforms = {
    uOpacity: { value: 0 },
    uColor: { value: new THREE.Color(0x38bdf8) },
  };

  constructor() {
    const passGeo = new THREE.PlaneGeometry(1, 1);
    passGeo.translate(0.5, 0, 0);
    passGeo.rotateX(-Math.PI * 0.5);

    const passMat = new THREE.ShaderMaterial({
      uniforms: this.passUniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uOpacity;
        uniform vec3 uColor;
        varying vec2 vUv;
        void main() {
          if (uOpacity <= 0.005) discard;
          float across = 1.0 - abs(vUv.y * 2.0 - 1.0);
          float chevronFlow = 0.55 + 0.45 * sin(vUv.x * 28.0 - uTime * 14.0);
          float ends = smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.88, vUv.x);
          float alpha = uOpacity * pow(clamp(across, 0.0, 1.0), 1.35) * chevronFlow * ends;
          if (alpha <= 0.004) discard;
          gl_FragColor = vec4(uColor, alpha);
        }
      `,
    });
    this.passRibbonMesh = new THREE.Mesh(passGeo, passMat);
    this.passRibbonMesh.frustumCulled = false;
    this.passRibbonMesh.renderOrder = 2;
    this.passRibbonMesh.visible = false;

    const outerGeo = new THREE.RingGeometry(0.52, 0.68, 36);
    outerGeo.rotateX(-Math.PI * 0.5);
    this.outerDropMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.outerDropRing = new THREE.Mesh(outerGeo, this.outerDropMat);
    this.outerDropRing.position.y = 0.026;
    this.outerDropRing.renderOrder = 3;
    this.outerDropRing.visible = false;

    const innerGeo = new THREE.RingGeometry(0.16, 0.26, 28);
    innerGeo.rotateX(-Math.PI * 0.5);
    this.innerTimingMat = new THREE.MeshBasicMaterial({
      color: 0x22f5b8,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.innerTimingRing = new THREE.Mesh(innerGeo, this.innerTimingMat);
    this.innerTimingRing.position.y = 0.028;
    this.innerTimingRing.renderOrder = 3;
    this.innerTimingRing.visible = false;

    const beaconGeo = new THREE.CylinderGeometry(0.24, 0.36, 1.85, 20, 1, true);
    beaconGeo.translate(0, 0.925, 0);
    const beaconMat = new THREE.ShaderMaterial({
      uniforms: this.beaconUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uOpacity;
        uniform vec3 uColor;
        varying vec2 vUv;
        void main() {
          float fadeY = pow(clamp(1.0 - vUv.y, 0.0, 1.0), 1.85);
          gl_FragColor = vec4(uColor, uOpacity * fadeY);
        }
      `,
    });
    this.headerBeaconMesh = new THREE.Mesh(beaconGeo, beaconMat);
    this.headerBeaconMesh.renderOrder = 3;
    this.headerBeaconMesh.visible = false;

    this.group.add(
      this.passRibbonMesh,
      this.outerDropRing,
      this.innerTimingRing,
      this.headerBeaconMesh
    );
    this.group.visible = false;
  }

  public update(_state: MatchEngineState, _elapsed: number): void {
    // Ground pass laser lines, aerial drop laser circles, and header beacons removed per user request;
    // ball aerodynamic trail ribbon & vortex effects remain active in AerodynamicBallRibbonVfx.
    this.group.visible = false;
    this.passRibbonMesh.visible = false;
    this.outerDropRing.visible = false;
    this.innerTimingRing.visible = false;
    this.headerBeaconMesh.visible = false;
  }

  public dispose(): void {
    this.passRibbonMesh.geometry.dispose();
    (this.passRibbonMesh.material as THREE.Material).dispose();
    this.outerDropRing.geometry.dispose();
    this.outerDropMat.dispose();
    this.innerTimingRing.geometry.dispose();
    this.innerTimingMat.dispose();
    this.headerBeaconMesh.geometry.dispose();
    (this.headerBeaconMesh.material as THREE.Material).dispose();
  }
}
