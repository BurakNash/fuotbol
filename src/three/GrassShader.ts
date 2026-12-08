import * as THREE from 'three';
import {
  CENTER_CIRCLE_RADIUS,
  GOAL_AREA_DEPTH,
  GOAL_AREA_WIDTH,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_LENGTH,
  PITCH_WIDTH,
} from '../game/constants';

export interface GrassPitchHandle {
  group: THREE.Group;
  update: (elapsed: number, ballPos: { x: number; y: number; z: number }) => void;
  dispose: () => void;
}

/**
 * Generates an ultra-detailed 1024x1024 botanical stadium turf PBR texture set:
 * 1. sRGB Albedo (`bladeColorTex`): humic soil, sub-turf thatch, micro-clover & 56,000 multi-species ryegrass blades
 * 2. Linear Roughness (`roughnessTex`): damp soil pores (matte) vs waxy sunlit chlorophyll leaf tips
 * 3. True Tangent-Space RGB Normal Map (`normalTex` DataTexture): wrapped 3x3 Sobel gradient derived from
 *    per-blade elevation buffer so floodlights catch crisp 3D blade relief at close zoom (~560 px/meter).
 */
function createTurfDetailTextures(maxAnisotropy: number): {
  bladeColorTex: THREE.CanvasTexture;
  roughnessTex: THREE.CanvasTexture;
  normalTex: THREE.DataTexture;
} {
  const size = 1024;
  const mask = size - 1;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;

  const colCanvas = document.createElement('canvas');
  colCanvas.width = size;
  colCanvas.height = size;
  const cCtx = colCanvas.getContext('2d')!;

  // Roughness: brighter = rougher (soil = very rough 232, waxy leaf tip = 148)
  rCtx.fillStyle = 'rgb(232,232,232)';
  rCtx.fillRect(0, 0, size, size);

  // Layer 0: Deep loamy soil & dark emerald root bed
  cCtx.fillStyle = '#0e2c15';
  cCtx.fillRect(0, 0, size, size);

  let seed = 202609;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Layer 1: Organic soil pores, sand top-dressing & root-zone micro-shadows
  for (let i = 0; i < 11000; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 0.9 + rand() * 2.8;

    const roughVal = Math.floor(215 + rand() * 36);
    rCtx.fillStyle = `rgb(${roughVal},${roughVal},${roughVal})`;
    rCtx.beginPath();
    rCtx.arc(x, y, r, 0, Math.PI * 2);
    rCtx.fill();

    const p = rand();
    cCtx.fillStyle =
      p > 0.34
        ? 'rgba(5, 19, 9, 0.66)'
        : p > 0.1
          ? 'rgba(36, 28, 16, 0.46)'
          : 'rgba(68, 58, 36, 0.28)';
    cCtx.beginPath();
    cCtx.arc(x, y, r * 1.18, 0, Math.PI * 2);
    cCtx.fill();
  }

  // Layer 2: Criss-crossing dry olive thatch sub-fibers
  cCtx.lineWidth = 0.85;
  rCtx.lineWidth = 0.85;
  for (let i = 0; i < 10000; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const ang = rand() * Math.PI * 2;
    const len = 3.2 + rand() * 5.4;
    cCtx.strokeStyle = rand() > 0.45 ? '#173a1b' : '#28431c';
    cCtx.beginPath();
    cCtx.moveTo(x, y);
    cCtx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    cCtx.stroke();
  }

  // Height canvas rendered concurrently so we can read exact anti-aliased quadratic blade elevation
  const heightCanvas = document.createElement('canvas');
  heightCanvas.width = size;
  heightCanvas.height = size;
  const hCtx = heightCanvas.getContext('2d')!;
  hCtx.fillStyle = 'rgb(28,28,28)';
  hCtx.fillRect(0, 0, size, size);

  // Soil dimples in height map
  for (let i = 0; i < 6500; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 1.1 + rand() * 2.6;
    const h = Math.floor(8 + rand() * 18);
    hCtx.fillStyle = `rgb(${h},${h},${h})`;
    hCtx.beginPath();
    hCtx.arc(x, y, r, 0, Math.PI * 2);
    hCtx.fill();
  }

  // Layer 3: 56,000 individual tapered grass blades grown in natural rosette tufts across 4 depth & species passes!
  const layerPalettes = [
    ['#0b2e14', '#103a1b', '#144520'], // Deep shaded Kentucky bluegrass under-blades
    ['#185227', '#1e612f', '#246f36', '#28793b'], // Dense perennial stadium ryegrass base
    ['#2e8541', '#369247', '#409e4d', '#49a852'], // Upper bent ryegrass mid-tips
    ['#54b357', '#62bd5e', '#72c765', '#4ba653'], // Dewy sunlit fresh chlorophyll tips
  ];

  cCtx.lineCap = 'round';
  rCtx.lineCap = 'round';
  hCtx.lineCap = 'round';

  const passTuftCounts = [4600, 4800, 3800, 2600];
  const passBaseHeights = [72, 126, 178, 224];
  const passBaseRough = [204, 184, 166, 148];

  for (let pass = 0; pass < 4; pass++) {
    const palette = layerPalettes[pass];
    const tuftCount = passTuftCounts[pass];
    const baseH = passBaseHeights[pass];
    const baseR = passBaseRough[pass];

    for (let t = 0; t < tuftCount; t++) {
      const cx = rand() * size;
      const cy = rand() * size;
      const bladesInTuft = 3 + Math.floor(rand() * 3);

      for (let b = 0; b < bladesInTuft; b++) {
        const bx = (cx + (rand() - 0.5) * 4.6 + size) % size;
        const by = (cy + (rand() - 0.5) * 4.6 + size) % size;
        const dx = (rand() - 0.5) * 7.6;
        const dy = -4.0 - rand() * 8.8;
        const lw = (1.68 - pass * 0.24) * (0.76 + rand() * 0.52);

        const ctrlX = bx + dx * 0.44;
        const ctrlY = by + dy * 0.52;
        const endX = bx + dx;
        const endY = by + dy;

        const hVal = Math.min(255, Math.floor(baseH + rand() * 31));
        hCtx.strokeStyle = `rgb(${hVal},${hVal},${hVal})`;
        hCtx.lineWidth = lw;
        hCtx.beginPath();
        hCtx.moveTo(bx, by);
        hCtx.quadraticCurveTo(ctrlX, ctrlY, endX, endY);
        hCtx.stroke();

        const rVal = Math.max(120, Math.floor(baseR + (rand() - 0.5) * 20));
        rCtx.strokeStyle = `rgb(${rVal},${rVal},${rVal})`;
        rCtx.lineWidth = lw;
        rCtx.beginPath();
        rCtx.moveTo(bx, by);
        rCtx.quadraticCurveTo(ctrlX, ctrlY, endX, endY);
        rCtx.stroke();

        cCtx.strokeStyle = palette[Math.floor(rand() * palette.length)];
        cCtx.lineWidth = lw;
        cCtx.beginPath();
        cCtx.moveTo(bx, by);
        cCtx.quadraticCurveTo(ctrlX, ctrlY, endX, endY);
        cCtx.stroke();
      }
    }
  }

  // Convert anti-aliased height buffer into a wrapped 3x3 Sobel Tangent-Space RGB Normal Map
  const hPixels = hCtx.getImageData(0, 0, size, size).data;
  const normalData = new Uint8Array(size * size * 4);
  const strength = 2.65;

  const sampleH = (x: number, y: number): number => {
    const wx = x & mask;
    const wy = y & mask;
    return hPixels[(wy * size + wx) * 4] / 255.0;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = sampleH(x - 1, y - 1);
      const tc = sampleH(x, y - 1);
      const tr = sampleH(x + 1, y - 1);
      const ml = sampleH(x - 1, y);
      const mr = sampleH(x + 1, y);
      const bl = sampleH(x - 1, y + 1);
      const bc = sampleH(x, y + 1);
      const br = sampleH(x + 1, y + 1);

      const dX = (tr + 2.0 * mr + br - (tl + 2.0 * ml + bl)) * strength;
      const dY = (bl + 2.0 * bc + br - (tl + 2.0 * tc + tr)) * strength;

      let nx = -dX;
      let ny = dY; // OpenGL +Y tangent normal convention
      let nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 4;
      normalData[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      normalData[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normalData[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      normalData[idx + 3] = 255;
    }
  }

  const normalTex = new THREE.DataTexture(normalData, size, size, THREE.RGBAFormat);
  // Leave normal map in linear NoColorSpace (default)
  normalTex.wrapS = THREE.RepeatWrapping;
  normalTex.wrapT = THREE.RepeatWrapping;
  normalTex.repeat.set(64, 42);
  normalTex.generateMipmaps = true;
  normalTex.minFilter = THREE.LinearMipmapLinearFilter;
  normalTex.magFilter = THREE.LinearFilter;
  normalTex.anisotropy = maxAnisotropy;
  normalTex.needsUpdate = true;

  const roughnessTex = new THREE.CanvasTexture(roughCanvas);
  roughnessTex.wrapS = THREE.RepeatWrapping;
  roughnessTex.wrapT = THREE.RepeatWrapping;
  roughnessTex.repeat.set(64, 42);
  roughnessTex.anisotropy = maxAnisotropy;

  const bladeColorTex = new THREE.CanvasTexture(colCanvas);
  bladeColorTex.colorSpace = THREE.SRGBColorSpace;
  bladeColorTex.wrapS = THREE.RepeatWrapping;
  bladeColorTex.wrapT = THREE.RepeatWrapping;
  bladeColorTex.repeat.set(64, 42);
  bladeColorTex.anisotropy = maxAnisotropy;

  return { bladeColorTex, roughnessTex, normalTex };
}

/** Generates high-resolution painted white chalk FIFA stadium lines */
function createPitchLinesTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const marginX = 6;
  const marginZ = 6;
  const totalW = PITCH_LENGTH + marginX * 2; // 116m
  const totalH = PITCH_WIDTH + marginZ * 2; // 80m

  const pxPerMeter = 24;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(totalW * pxPerMeter);
  canvas.height = Math.round(totalH * pxPerMeter);
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const toX = (meterX: number) => (meterX + totalW / 2) * pxPerMeter;
  const toY = (meterZ: number) => (meterZ + totalH / 2) * pxPerMeter;
  const m = (meters: number) => meters * pxPerMeter;

  ctx.strokeStyle = 'rgba(248, 252, 250, 0.96)';
  ctx.fillStyle = 'rgba(248, 252, 250, 0.96)';
  ctx.lineWidth = m(0.13);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const halfL = PITCH_LENGTH / 2;
  const halfW = PITCH_WIDTH / 2;

  ctx.strokeRect(toX(-halfL), toY(-halfW), m(PITCH_LENGTH), m(PITCH_WIDTH));

  ctx.beginPath();
  ctx.moveTo(toX(0), toY(-halfW));
  ctx.lineTo(toX(0), toY(halfW));
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(toX(0), toY(0), m(CENTER_CIRCLE_RADIUS), 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(toX(0), toY(0), m(0.24), 0, Math.PI * 2);
  ctx.fill();

  for (const side of [-1, 1]) {
    const goalLineX = side * halfL;
    const penBoxInnerX = goalLineX - side * PENALTY_BOX_DEPTH;
    const goalAreaInnerX = goalLineX - side * GOAL_AREA_DEPTH;
    const penSpotX = goalLineX - side * 11.0;

    const boxLeft = Math.min(goalLineX, penBoxInnerX);
    ctx.strokeRect(
      toX(boxLeft),
      toY(-PENALTY_BOX_WIDTH / 2),
      m(PENALTY_BOX_DEPTH),
      m(PENALTY_BOX_WIDTH)
    );

    const gaLeft = Math.min(goalLineX, goalAreaInnerX);
    ctx.strokeRect(
      toX(gaLeft),
      toY(-GOAL_AREA_WIDTH / 2),
      m(GOAL_AREA_DEPTH),
      m(GOAL_AREA_WIDTH)
    );

    ctx.beginPath();
    ctx.arc(toX(penSpotX), toY(0), m(0.2), 0, Math.PI * 2);
    ctx.fill();

    const dx = PENALTY_BOX_DEPTH - 11.0;
    const maxAngle = Math.acos(dx / CENTER_CIRCLE_RADIUS);
    ctx.beginPath();
    if (side === -1) {
      ctx.arc(toX(penSpotX), toY(0), m(CENTER_CIRCLE_RADIUS), -maxAngle, maxAngle);
    } else {
      ctx.arc(
        toX(penSpotX),
        toY(0),
        m(CENTER_CIRCLE_RADIUS),
        Math.PI - maxAngle,
        Math.PI + maxAngle
      );
    }
    ctx.stroke();
  }

  const cornerR = m(1.0);
  const corners = [
    { x: -halfL, z: -halfW, a0: 0, a1: Math.PI * 0.5 },
    { x: halfL, z: -halfW, a0: Math.PI * 0.5, a1: Math.PI },
    { x: halfL, z: halfW, a0: Math.PI, a1: Math.PI * 1.5 },
    { x: -halfL, z: halfW, a0: Math.PI * 1.5, a1: Math.PI * 2 },
  ];
  for (const c of corners) {
    ctx.beginPath();
    ctx.arc(toX(c.x), toY(c.z), cornerR, c.a0, c.a1);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/**
 * Builds a single merged 3-blade rosette grass tuft BufferGeometry (3 curved, tapered grass blades
 * splayed outward at 120° intervals from a common root crown) for rich close-up 3D grass parallax.
 */
function createThreeBladeTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];

  const bladeAngles = [0, (Math.PI * 2) / 3, (Math.PI * 4) / 3];
  const baseHalfW = 0.017;
  const midHalfW = 0.011;
  const height = 0.135;

  for (let b = 0; b < 3; b++) {
    const yaw = bladeAngles[b];
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const leanOut = 0.036 + b * 0.005;

    const toWorld = (lx: number, ly: number, lz: number): [number, number, number] => [
      lx * cosY - lz * sinY,
      ly,
      lx * sinY + lz * cosY,
    ];

    // 2-segment curved tapered blade (lower quad + upper triangle tip = 3 triangles per blade)
    const p0L = toWorld(-baseHalfW, 0.0, 0.006);
    const p0R = toWorld(baseHalfW, 0.0, 0.006);
    const p1L = toWorld(-midHalfW, height * 0.54, 0.006 + leanOut * 0.42);
    const p1R = toWorld(midHalfW, height * 0.54, 0.006 + leanOut * 0.42);
    const tip = toWorld(0.0, height * (0.94 + b * 0.05), 0.006 + leanOut);

    const n = toWorld(0, 0.42, 0.91);

    const pushTri = (
      a: [number, number, number],
      c: [number, number, number],
      d: [number, number, number]
    ) => {
      positions.push(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]);
      normals.push(n[0], n[1], n[2], n[0], n[1], n[2], n[0], n[1], n[2]);
    };

    pushTri(p0L, p0R, p1R);
    pushTri(p0L, p1R, p1L);
    pushTri(p1L, p1R, tip);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geo;
}

/**
 * Builds the close-up 3D stadium turf combining:
 * - 1024x1024 56k-blade multi-species botanical CanvasTexture
 * - True tangent-space Sobel RGB DataTexture normal map + per-pixel roughness map
 * - Dual-scale clumping, anisotropic mower-stripe sheen, cleat wear & chalk bristles
 * - 4,800 instanced 3-blade 3D grass rosette tufts swaying in the stadium breeze
 */
export function createGrassPitch(
  renderer: THREE.WebGLRenderer,
  isSoftwareGl: boolean
): GrassPitchHandle {
  const group = new THREE.Group();
  const maxAniso = renderer.capabilities.getMaxAnisotropy();

  const totalW = PITCH_LENGTH + 12;
  const totalH = PITCH_WIDTH + 12;

  const { bladeColorTex, roughnessTex, normalTex } = createTurfDetailTextures(maxAniso);
  const linesTex = createPitchLinesTexture(maxAniso);

  const grassUniforms = {
    uTime: { value: 0 },
    uBallPos: { value: new THREE.Vector3(0, 0.175, 0) },
    uLinesMap: { value: linesTex },
  };

  const turfGeo = new THREE.PlaneGeometry(totalW, totalH, 1, 1);
  turfGeo.rotateX(-Math.PI / 2);
  turfGeo.computeTangents();

  const turfMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: bladeColorTex,
    normalMap: normalTex,
    normalScale: new THREE.Vector2(0.88, 0.88),
    roughnessMap: roughnessTex,
    roughness: 0.88,
    metalness: 0.0,
    envMapIntensity: 0.14,
  });

  turfMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = grassUniforms.uTime;
    shader.uniforms.uBallPos = grassUniforms.uBallPos;
    shader.uniforms.uLinesMap = grassUniforms.uLinesMap;

    shader.vertexShader =
      `
      varying vec3 vPitchWorldPos;
      varying vec2 vPitchUv;
      ` +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `
        #include <begin_vertex>
        vPitchUv = uv;
        vPitchWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        `
      );

    shader.fragmentShader =
      `
      uniform float uTime;
      uniform vec3 uBallPos;
      uniform sampler2D uLinesMap;
      varying vec3 vPitchWorldPos;
      varying vec2 vPitchUv;

      float turfHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float turfNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(turfHash(i + vec2(0.0, 0.0)), turfHash(i + vec2(1.0, 0.0)), u.x),
          mix(turfHash(i + vec2(0.0, 1.0)), turfHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }
      ` +
      shader.fragmentShader.replace(
        '#include <map_fragment>',
        `
        #include <map_fragment>

        vec2 wp = vPitchWorldPos.xz;

        // 1. Dual-axis UEFA Champions-stadium mower bands with crisp roller edge transition
        float stripeWidth = 5.777;
        float stripeWave = sin((wp.x + 52.0) * (3.14159265 / stripeWidth));
        float mowLong = smoothstep(-0.065, 0.065, stripeWave);

        float crossWave = sin((wp.y + 34.0) * (3.14159265 / 5.666));
        float mowCross = smoothstep(-0.11, 0.11, crossWave);

        // 2. Dual-scale botanical clumping & organic moisture/fertility variation
        float macroFertility = turfNoise(wp * 0.15);
        float mesoClump      = turfNoise(wp * 1.45);
        float tuftCluster    = turfNoise(wp * 4.2);
        float bladeFiberA    = turfNoise(wp * vec2(26.0, 38.0));
        float bladeFiberB    = turfNoise(wp * vec2(64.0, 82.0));

        // 3. Subtle stadium breeze ripple across grass tips
        float windPhase = wp.x * 0.18 + wp.y * 0.12 - uTime * 1.25;
        float windGust = turfNoise(wp * 0.12 - vec2(uTime * 0.28, uTime * 0.14));
        float windShimmer = (0.5 + 0.5 * sin(windPhase + windGust * 2.8)) * windGust;

        float inPitch = step(abs(wp.x), 52.2) * step(abs(wp.y), 34.2);

        // Anisotropic roller blade-lay reflection: blades bent away from camera look lighter/warmer,
        // blades bent toward camera expose deep forest chlorophyll interior
        vec3 darkCutTint  = vec3(0.66, 0.77, 0.70);
        vec3 lightCutTint = vec3(1.25, 1.30, 1.04);
        float mowMix = mowLong * 0.78 + mowCross * 0.22;
        vec3 mowerTint = mix(darkCutTint, lightCutTint, mowMix);

        vec3 grassCol = diffuseColor.rgb * mowerTint;

        // Multi-scale blade-to-root micro-contrast + dual-scale clumping so turf looks lush & natural
        float microShadow = 0.60 + 0.74 * (bladeFiberA * 0.50 + bladeFiberB * 0.50);
        float clumpShade = 0.85 + macroFertility * 0.14 + mesoClump * 0.11 + tuftCluster * 0.09;
        grassCol *= microShadow * clumpShade;

        // Dewy floodlit chlorophyll sheen along rolled mower bands & wind-bent tips
        float tipGlint = smoothstep(0.68, 0.95, bladeFiberB) * (0.35 + 0.65 * mowMix);
        grassCol += vec3(0.016, 0.048, 0.013) * (windShimmer * 0.42 + tipGlint * 0.46);

        // Realistic cleat traffic wear in 6-yard goalmouths, penalty spots & central midfield corridor
        float leftMouth = exp(-length((wp - vec2(-50.2, 0.0)) * vec2(0.28, 0.15)));
        float rightMouth = exp(-length((wp - vec2(50.2, 0.0)) * vec2(0.28, 0.15)));
        float leftPenSpot = exp(-length((wp - vec2(-41.0, 0.0)) * 0.85)) * 0.45;
        float rightPenSpot = exp(-length((wp - vec2(41.0, 0.0)) * 0.85)) * 0.45;
        float centerWear = exp(-length(wp * vec2(0.055, 0.12))) * 0.28;
        float divotScuff = smoothstep(0.52, 0.85, tuftCluster * bladeFiberA * 1.95);
        vec3 loamySoil = vec3(0.038, 0.029, 0.016);
        float wearMask = clamp(
          (leftMouth + rightMouth) * 0.54 +
          (leftPenSpot + rightPenSpot) * 0.42 +
          centerWear * divotScuff * 0.52,
          0.0,
          0.64
        );
        grassCol = mix(grassCol, loamySoil, wearMask);

        // Darker un-mowed outer touchline grass apron
        grassCol = mix(diffuseColor.rgb * 0.52 * microShadow, grassCol, inPitch);

        // 4. Crisp painted chalk lines with fine grass-bristle edge texture
        vec4 chalk = texture2D(uLinesMap, vPitchUv);
        float chalkBristle = chalk.a * (0.79 + 0.21 * bladeFiberB);
        vec3 linearChalk = vec3(0.85, 0.89, 0.88);
        grassCol = mix(grassCol, linearChalk, chalkBristle);

        // 5. Tight contact ambient occlusion beneath the 0.175m match ball
        float ballDist = length(wp - uBallPos.xz);
        float ballHeightAtten = clamp(1.0 - uBallPos.y * 0.22, 0.12, 1.0);
        float ballAO = smoothstep(0.0, 0.52 + uBallPos.y * 0.22, ballDist);
        grassCol *= mix(1.0 - 0.54 * ballHeightAtten, 1.0, ballAO);

        diffuseColor.rgb = grassCol;
        `
      );
  };

  const turfMesh = new THREE.Mesh(turfGeo, turfMat);
  turfMesh.receiveShadow = !isSoftwareGl;
  group.add(turfMesh);

  // 4,800 Instanced 3-Blade Crossed Grass Rosette Tufts for true 3D silhouette & grazing relief
  const tuftCount = 4800;
  const tuftGeo = createThreeBladeTuftGeometry();

  const tuftMat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    side: THREE.DoubleSide,
  });

  tuftMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = grassUniforms.uTime;
    shader.vertexShader =
      `uniform float uTime;\n` +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `
        #include <begin_vertex>
        vec4 instWorld = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float sway = sin(uTime * 1.85 + instWorld.x * 0.26 + instWorld.z * 0.21) * 0.032;
        transformed.x += sway * (position.y * 5.2);
        `
      );
  };

  const tufts = new THREE.InstancedMesh(tuftGeo, tuftMat, tuftCount);
  tufts.frustumCulled = false;

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  let s = 4242;
  const nextRand = () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };

  for (let i = 0; i < tuftCount; i++) {
    const x = (nextRand() - 0.5) * (PITCH_LENGTH + 6);
    const z = (nextRand() - 0.5) * (PITCH_WIDTH + 6);
    const scaleXZ = 0.78 + nextRand() * 0.56;
    const scaleY = 0.72 + nextRand() * 0.66;
    dummy.position.set(x, 0.002, z);
    dummy.rotation.set(
      (nextRand() - 0.5) * 0.22,
      nextRand() * Math.PI * 2,
      (nextRand() - 0.5) * 0.22
    );
    dummy.scale.set(scaleXZ, scaleY, scaleXZ);
    dummy.updateMatrix();
    tufts.setMatrixAt(i, dummy.matrix);

    const stripeIdx = Math.floor((x + 52) / 5.777);
    const isLight = stripeIdx % 2 === 0;
    color.setHSL(
      0.345 + (nextRand() - 0.5) * 0.032,
      0.72 + (nextRand() - 0.5) * 0.08,
      (isLight ? 0.23 : 0.165) + (nextRand() - 0.5) * 0.032
    );
    tufts.setColorAt(i, color);
  }
  tufts.instanceMatrix.needsUpdate = true;
  if (tufts.instanceColor) tufts.instanceColor.needsUpdate = true;
  group.add(tufts);

  return {
    group,
    update(elapsed, ballPos) {
      grassUniforms.uTime.value = elapsed;
      grassUniforms.uBallPos.value.set(ballPos.x, ballPos.y, ballPos.z);
    },
    dispose() {
      turfGeo.dispose();
      turfMat.dispose();
      tuftGeo.dispose();
      tuftMat.dispose();
      normalTex.dispose();
      roughnessTex.dispose();
      bladeColorTex.dispose();
      linesTex.dispose();
    },
  };
}
