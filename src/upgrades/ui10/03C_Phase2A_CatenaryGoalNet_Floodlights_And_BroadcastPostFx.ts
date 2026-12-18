import * as THREE from 'three';
import {
  GOAL_DEPTH,
  GOAL_HALF_W,
  GOAL_HEIGHT,
  GOAL_WIDTH,
  GOALPOST_RADIUS,
  PITCH_HALF_L,
  PITCH_HALF_W,
} from '../../game/constants';
import { clampUi10 } from './designerCore';
import { BroadcastPostFXState, Ui10VisualDynamicsRuntimeSoA } from './designerTypes';

// MODULE: src/upgrades/ui10/vfx/catenaryGoalNet.ts
export interface ViscoelasticGoalAssembly {
  group: THREE.Group;
  frameGroup: THREE.Group;
  netUniforms: {
    uRipple: { value: number };
    uTime: { value: number };
    uImpactPos: { value: THREE.Vector3 };
    uImpactEnergy: { value: number };
    uCatenarySag: { value: number };
  };
  update: (
    elapsed: number,
    dt: number,
    rippleTimer: number,
    impactX: number,
    impactY: number,
    impactZ: number,
    impactEnergy: number,
    ui10Rt?: Ui10VisualDynamicsRuntimeSoA
  ) => void;
  dispose: () => void;
}

export function createViscoelasticGoalAssembly(
  side: -1 | 1,
  castShadow = false
): ViscoelasticGoalAssembly {
  const group = new THREE.Group();
  const frameGroup = new THREE.Group();
  group.add(frameGroup);

  const goalLineX = side * PITCH_HALF_L;
  const postAxisX = side * (PITCH_HALF_L - GOALPOST_RADIUS); // +-52.440m (outer face flush with +-52.500m outer goal line)
  const postAxisZ = GOAL_HALF_W + GOALPOST_RADIUS; // 3.720m (inner face at +-3.660m -> 7.320m aperture)
  const crossbarAxisY = GOAL_HEIGHT + GOALPOST_RADIUS; // 2.500m (soffit at 2.440m)
  const backNetX = goalLineX + side * GOAL_DEPTH; // +-54.500m (2.000m World Cup box-suspended net depth)
  const extPoleX = backNetX + side * 1.0; // >= 1.00m external support poles behind stanchion-free net box
  const netFullWidth = (GOAL_HALF_W + GOALPOST_RADIUS) * 2; // 7.440m across post centers
  const netFullHeight = GOAL_HEIGHT + GOALPOST_RADIUS; // 2.500m up to crossbar axis
  const netDepthSpan = GOAL_DEPTH + GOALPOST_RADIUS; // 2.060m from postAxisX to backNetX

  const postMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    roughness: 0.18,
    metalness: 0.62,
  });
  const stanchionMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.42,
    metalness: 0.76,
  });

  const postGeo = new THREE.CylinderGeometry(
    GOALPOST_RADIUS,
    GOALPOST_RADIUS,
    crossbarAxisY,
    20
  );
  const backPostGeo = new THREE.CylinderGeometry(0.044, 0.044, crossbarAxisY + 0.12, 10);
  const topBarGeo = new THREE.CylinderGeometry(0.016, 0.016, 1.04, 6);
  const groundBarGeo = new THREE.CylinderGeometry(0.036, 0.036, netDepthSpan, 8);

  for (const zSign of [-1, 1]) {
    const post = new THREE.Mesh(postGeo, postMat);
    post.position.set(postAxisX, crossbarAxisY / 2, zSign * postAxisZ);
    post.castShadow = castShadow;
    frameGroup.add(post);

    // External World Cup net-suspension poles (>= 1.00m behind stanchion-free internal box)
    const backPost = new THREE.Mesh(backPostGeo, stanchionMat);
    backPost.position.set(extPoleX, (crossbarAxisY + 0.12) / 2, zSign * (postAxisZ + 0.1));
    frameGroup.add(backPost);

    // Tension guy-cord from top of external support pole to top corner of box net
    const topBar = new THREE.Mesh(topBarGeo, stanchionMat);
    topBar.rotation.z = Math.PI / 2;
    topBar.position.set(
      (backNetX + extPoleX) * 0.5,
      crossbarAxisY + 0.02,
      zSign * (postAxisZ + 0.05)
    );
    frameGroup.add(topBar);

    const groundBar = new THREE.Mesh(groundBarGeo, stanchionMat);
    groundBar.rotation.z = Math.PI / 2;
    groundBar.position.set((postAxisX + backNetX) * 0.5, 0.036, zSign * postAxisZ);
    frameGroup.add(groundBar);
  }

  const crossbarGeo = new THREE.CylinderGeometry(
    GOALPOST_RADIUS,
    GOALPOST_RADIUS,
    GOAL_WIDTH + GOALPOST_RADIUS * 4, // spans z in [-3.780, +3.780]m outer-to-outer
    20
  );
  const crossbar = new THREE.Mesh(crossbarGeo, postMat);
  crossbar.rotation.x = Math.PI / 2;
  crossbar.position.set(postAxisX, crossbarAxisY, 0);
  crossbar.castShadow = castShadow;
  frameGroup.add(crossbar);

  const backGroundBarGeo = new THREE.CylinderGeometry(0.04, 0.04, netFullWidth, 8);
  const backGroundBar = new THREE.Mesh(backGroundBarGeo, stanchionMat);
  backGroundBar.rotation.x = Math.PI / 2;
  backGroundBar.position.set(backNetX, 0.04, 0);
  frameGroup.add(backGroundBar);

  const netUniforms = {
    uRipple: { value: 0 },
    uTime: { value: 0 },
    uImpactPos: { value: new THREE.Vector3(0, 0, 0) },
    uImpactEnergy: { value: 0 },
    uCatenarySag: { value: 0.08 },
  };

  const netMat = new THREE.ShaderMaterial({
    uniforms: netUniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: `
      uniform float uRipple;
      uniform float uTime;
      uniform vec3 uImpactPos;
      uniform float uImpactEnergy;
      uniform float uCatenarySag;
      varying vec2 vUv;
      varying float vStrain;
      void main() {
        vUv = uv;
        vec3 pos = position;
        float edgePin = sin(clamp(uv.x, 0.0, 1.0) * 3.14159265) * sin(clamp(uv.y, 0.0, 1.0) * 3.14159265);
        pos.y -= edgePin * uCatenarySag;
        vec3 wPos = (modelMatrix * vec4(pos, 1.0)).xyz;
        float dist = length(wPos - uImpactPos);
        float radialWave = exp(-dist * 0.95) * sin(dist * 8.5 - uTime * 28.0) * uImpactEnergy;
        float pocketPush = exp(-dist * 1.35) * uImpactEnergy * 0.42;
        float ambientWave = sin(uv.x * 16.0 + uTime * 15.0) * cos(uv.y * 11.0 - uTime * 13.0) * uRipple;
        float disp = (radialWave * 0.36 + pocketPush + ambientWave * 0.18) * (0.25 + 0.75 * edgePin);
        pos += normal * disp;
        vStrain = clamp(abs(disp) * 2.2, 0.0, 1.0);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      varying float vStrain;
      void main() {
        vec2 hexUv = vUv * vec2(88.0, 30.0);
        vec2 g1 = abs(fract(hexUv - 0.5) - 0.5);
        vec2 g2 = abs(fract(hexUv + vec2(0.5, 0.25) - 0.5) - 0.5);
        float d1 = min(g1.x, g1.y);
        float d2 = abs((g2.x + g2.y) * 0.7071 - 0.35);
        float lineDist = min(d1, d2);
        float fw = max(fwidth(lineDist), 0.018);
        float cord = 1.0 - smoothstep(0.055, 0.055 + fw * 1.35, lineDist);
        if (cord < 0.06) discard;
        vec3 baseCol = mix(vec3(0.90, 0.94, 0.93), vec3(0.22, 0.96, 0.78), vStrain * 0.40);
        gl_FragColor = vec4(baseCol, cord * (0.54 + vStrain * 0.28));
      }
    `,
  });

  // World Cup 2.000m top & base depth box-suspended 100mm-pitch net meshes
  const backNetGeo = new THREE.PlaneGeometry(netFullWidth, netFullHeight, 32, 18);
  const backNet = new THREE.Mesh(backNetGeo, netMat);
  backNet.rotation.y = side === -1 ? Math.PI / 2 : -Math.PI / 2;
  backNet.position.set(backNetX, netFullHeight / 2, 0);
  group.add(backNet);

  const roofNetGeo = new THREE.PlaneGeometry(netDepthSpan, netFullWidth, 16, 32);
  const roofNet = new THREE.Mesh(roofNetGeo, netMat);
  roofNet.rotation.x = Math.PI / 2;
  roofNet.position.set((postAxisX + backNetX) * 0.5, crossbarAxisY - 0.02, 0);
  group.add(roofNet);

  const sideNetGeo = new THREE.PlaneGeometry(netDepthSpan, netFullHeight, 16, 18);
  for (const zSign of [-1, 1]) {
    const sideNet = new THREE.Mesh(sideNetGeo, netMat);
    sideNet.rotation.y = zSign === 1 ? Math.PI : 0;
    sideNet.position.set(
      (postAxisX + backNetX) * 0.5,
      netFullHeight / 2,
      zSign * postAxisZ
    );
    group.add(sideNet);
  }

  return {
    group,
    frameGroup,
    netUniforms,
    update(elapsed, dt, rippleTimer, impactX, impactY, impactZ, impactEnergy, ui10Rt) {
      netUniforms.uTime.value = elapsed;
      netUniforms.uRipple.value = rippleTimer;
      netUniforms.uImpactPos.value.set(impactX, impactY, impactZ);
      netUniforms.uImpactEnergy.value = impactEnergy;

      if (ui10Rt) {
        const gNet = ui10Rt.goalNet;
        const isLeft = side === -1;
        const nearImpact =
          impactEnergy > 0.18 &&
          Math.abs(impactX - goalLineX) < 1.15 &&
          Math.abs(impactZ) <= GOAL_HALF_W + 0.45;
        if (nearImpact) {
          if (isLeft) gNet.leftPostClangAmp = Math.max(gNet.leftPostClangAmp, Math.min(1.0, impactEnergy));
          else gNet.rightPostClangAmp = Math.max(gNet.rightPostClangAmp, Math.min(1.0, impactEnergy));
        }

        const amp = isLeft ? gNet.leftPostClangAmp : gNet.rightPostClangAmp;
        if (amp > 0.002) {
          const decay = Math.exp(-6.5 * dt);
          const nextAmp = amp * decay;
          if (isLeft) gNet.leftPostClangAmp = nextAmp;
          else gNet.rightPostClangAmp = nextAmp;
          const vib = Math.sin(elapsed * 64.0) * nextAmp * 0.012;
          frameGroup.rotation.z = vib;
          frameGroup.rotation.x = Math.cos(elapsed * 58.0) * nextAmp * 0.008;
        } else {
          frameGroup.rotation.set(0, 0, 0);
        }
      }
    },
    dispose() {
      postGeo.dispose();
      backPostGeo.dispose();
      topBarGeo.dispose();
      groundBarGeo.dispose();
      crossbarGeo.dispose();
      backGroundBarGeo.dispose();
      backNetGeo.dispose();
      roofNetGeo.dispose();
      sideNetGeo.dispose();
      postMat.dispose();
      stanchionMat.dispose();
      netMat.dispose();
    },
  };
}

// MODULE: src/upgrades/ui10/vfx/stadiumFloodlightAtmosphere.ts
export interface StadiumAtmosphericFloodlightsHandle {
  group: THREE.Group;
  update: (elapsed: number, goalFlash01: number) => void;
  dispose: () => void;
}

export function createStadiumAtmosphericFloodlights(
  isSoftwareGl: boolean
): StadiumAtmosphericFloodlightsHandle {
  const group = new THREE.Group();

  const pylonMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.45,
    metalness: 0.75,
  });
  const lampGlowMat = new THREE.MeshBasicMaterial({ color: 0xfff7ed });

  const pylonCorners: readonly [number, number][] = [
    [-PITCH_HALF_L - 14, -PITCH_HALF_W - 13],
    [PITCH_HALF_L + 14, -PITCH_HALF_W - 13],
    [-PITCH_HALF_L - 14, PITCH_HALF_W + 13],
    [PITCH_HALF_L + 14, PITCH_HALF_W + 13],
  ];

  const mastGeo = new THREE.CylinderGeometry(0.45, 0.95, 28, 8);
  const headFrameGeo = new THREE.BoxGeometry(4.6, 2.6, 1.0);
  const lampFaceGeo = new THREE.PlaneGeometry(4.0, 2.0);

  for (const [px, pz] of pylonCorners) {
    const pylonGroup = new THREE.Group();
    pylonGroup.position.set(px, 0, pz);

    const mast = new THREE.Mesh(mastGeo, pylonMat);
    mast.position.y = 14;
    pylonGroup.add(mast);

    const headFrame = new THREE.Mesh(headFrameGeo, pylonMat);
    headFrame.position.y = 28.5;
    headFrame.lookAt(0, 0, 0);
    pylonGroup.add(headFrame);

    const lampFace = new THREE.Mesh(lampFaceGeo, lampGlowMat);
    lampFace.position.y = 28.5;
    lampFace.lookAt(0, 4, 0);
    pylonGroup.add(lampFace);

    group.add(pylonGroup);
  }

  let coneGeo: THREE.ConeGeometry | null = null;
  let coneMat: THREE.ShaderMaterial | null = null;
  const coneUniforms = {
    uColor: { value: new THREE.Color(0xfff7ed) },
    uOpacity: { value: 0.055 },
    uTime: { value: 0 },
  };

  if (!isSoftwareGl) {
    coneGeo = new THREE.ConeGeometry(16, 46, 20, 1, true);
    coneGeo.translate(0, -23, 0);
    coneMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: coneUniforms,
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vViewPosition;
        varying float vHeight;
        void main() {
          vNormal = normalize(normalMatrix * normal);
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vViewPosition = -mvPos.xyz;
          vHeight = clamp(-position.y / 46.0, 0.0, 1.0);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform float uOpacity;
        uniform float uTime;
        varying vec3 vNormal;
        varying vec3 vViewPosition;
        varying float vHeight;
        void main() {
          vec3 n = normalize(vNormal);
          vec3 v = normalize(vViewPosition);
          float fresnel = pow(1.0 - abs(dot(n, v)), 1.5);
          float fade = (1.0 - vHeight) * (1.0 - vHeight);
          float shimmer = 0.94 + 0.06 * sin(vHeight * 12.0 - uTime * 2.2);
          gl_FragColor = vec4(uColor, fresnel * fade * uOpacity * shimmer);
        }
      `,
    });

    const targetAim: readonly [number, number, number][] = [
      [-22, 0, -10],
      [22, 0, -10],
      [-22, 0, 10],
      [22, 0, 10],
    ];

    pylonCorners.forEach(([px, pz], idx) => {
      const cone = new THREE.Mesh(coneGeo!, coneMat!);
      cone.position.set(px, 28.5, pz);
      const [tx, ty, tz] = targetAim[idx]!;
      cone.lookAt(tx, ty, tz);
      cone.rotateX(Math.PI / 2);
      group.add(cone);
    });
  }

  return {
    group,
    update(elapsed, goalFlash01) {
      coneUniforms.uTime.value = elapsed;
      coneUniforms.uOpacity.value = 0.055 + clampUi10(goalFlash01, 0, 1) * 0.035;
    },
    dispose() {
      mastGeo.dispose();
      headFrameGeo.dispose();
      lampFaceGeo.dispose();
      pylonMat.dispose();
      lampGlowMat.dispose();
      coneGeo?.dispose();
      coneMat?.dispose();
    },
  };
}

// MODULE: src/upgrades/ui10/vfx/broadcastGradeShader.ts
export const BroadcastGradeShader = {
  name: 'Ui10BroadcastGradeShader',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uVignetteIntensity: { value: 0.0 },
    uChromaticTrauma: { value: 0.0 },
    uSpeedRadialStrength: { value: 0.0 },
    uExposureBoost: { value: 0.0 },
    uLumaSharpenStrength: { value: 0.0 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform vec2 uResolution;
    uniform float uVignetteIntensity;
    uniform float uChromaticTrauma;
    uniform float uSpeedRadialStrength;
    uniform float uExposureBoost;
    uniform float uLumaSharpenStrength;
    varying vec2 vUv;

    vec3 sanitizeHdr(vec3 c) {
      return vec3(
        (c.r >= 0.0 && c.r < 65000.0) ? c.r : 0.0,
        (c.g >= 0.0 && c.g < 65000.0) ? c.g : 0.0,
        (c.b >= 0.0 && c.b < 65000.0) ? c.b : 0.0
      );
    }

    void main() {
      vec2 centerOffset = vUv - vec2(0.5);
      float radialDist = length(centerOffset * vec2(1.18, 0.92));

      // Radial chromatic micro-fringe on heavy strike / post clang trauma or curveCinematic speed pulse
      float caShift = (uChromaticTrauma * 0.0045 + uSpeedRadialStrength * 0.0022) * smoothstep(0.18, 0.85, radialDist);
      vec2 caVec = centerOffset * caShift;

      float r = texture2D(tDiffuse, vUv + caVec).r;
      vec4 baseSample = texture2D(tDiffuse, vUv);
      float g = baseSample.g;
      float b = texture2D(tDiffuse, vUv - caVec).b;
      vec3 col = sanitizeHdr(vec3(r, g, b));

      // Gentle 5-tap luma micro-sharpen when enabled
      if (uLumaSharpenStrength > 0.001) {
        vec2 texel = 1.0 / max(uResolution, vec2(1.0));
        vec3 n = sanitizeHdr(texture2D(tDiffuse, vUv + vec2(0.0, texel.y)).rgb);
        vec3 s = sanitizeHdr(texture2D(tDiffuse, vUv - vec2(0.0, texel.y)).rgb);
        vec3 e = sanitizeHdr(texture2D(tDiffuse, vUv + vec2(texel.x, 0.0)).rgb);
        vec3 w = sanitizeHdr(texture2D(tDiffuse, vUv - vec2(texel.x, 0.0)).rgb);
        vec3 highPass = col * 4.0 - (n + s + e + w);
        float lumaDelta = clamp(dot(highPass, vec3(0.299, 0.587, 0.114)), -0.18, 0.14);
        col = clamp(col + vec3(lumaDelta * uLumaSharpenStrength * 0.30), 0.0, 12.0);
      }

      // Goal flash / floodlight exposure boost
      col *= (1.0 + uExposureBoost * 0.28);

      // Anamorphic broadcast vignette (zero in standard gameplay)
      float vig = smoothstep(0.98, 0.30, radialDist * (0.86 + uSpeedRadialStrength * 0.14));
      col *= mix(1.0, vig, clamp(uVignetteIntensity, 0.0, 0.55));

      float outA = (baseSample.a >= 0.0 && baseSample.a <= 1.0) ? baseSample.a : 1.0;
      gl_FragColor = vec4(sanitizeHdr(col), outA);
    }
  `,
};

export function stepBroadcastPostFXStateZeroGC(
  postFxState: BroadcastPostFXState,
  cameraTrauma: number,
  _curveEnv01: number,
  _ballSpeedMps: number,
  goalCelebrationActive: boolean,
  dt: number
): void {
  const targetTrauma = clampUi10(cameraTrauma * 0.45, 0, 0.28);
  const targetExposure = goalCelebrationActive ? 0.16 : 0.0;
  const targetSharpen = 0.24;
  const blend = 1.0 - Math.exp(-14.0 * Math.max(0.001, dt));

  postFxState.chromaticTrauma += (targetTrauma - postFxState.chromaticTrauma) * blend;
  postFxState.speedRadialStrength = 0.0;
  postFxState.exposureBoost += (targetExposure - postFxState.exposureBoost) * blend;
  postFxState.lumaSharpenStrength += (targetSharpen - postFxState.lumaSharpenStrength) * blend;
  postFxState.vignetteIntensity = 0.0;
}
