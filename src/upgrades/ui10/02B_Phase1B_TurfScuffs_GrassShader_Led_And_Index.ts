import * as THREE from 'three';
import {
  PITCH_HALF_L,
  PITCH_HALF_W,
  PITCH_LENGTH,
  PITCH_WIDTH,
} from '../../game/constants';
import presetsJson from './01_00_ui10Phase1StaticPresets.json';
import { clampUi10 } from './designerCore';
import {
  LedBannerMode,
  ScuffStampKind,
  UI10_SCUFF_RING_CAPACITY,
  UI10_SCUFF_TEX_SIZE,
  Ui10VisualDynamicsRuntimeSoA,
} from './designerTypes';

// MODULE: src/upgrades/ui10/textures/turfScuffCanvas.ts
export interface TurfScuffCanvasController {
  texture: THREE.CanvasTexture;
  stampWorldScuff: (
    kind: ScuffStampKind,
    worldX: number,
    worldZ: number,
    dirX: number,
    dirZ: number,
    lengthM: number,
    widthM: number,
    intensity01: number
  ) => void;
  drainRuntimeRingZeroGC: (ui10Rt: Ui10VisualDynamicsRuntimeSoA) => void;
  flushGpuUploadOncePerFrame: () => void;
  clear: () => void;
  dispose: () => void;
}

export function createTurfScuffCanvasController(): TurfScuffCanvasController {
  const size = UI10_SCUFF_TEX_SIZE;
  const totalW = PITCH_LENGTH + 12.0;
  const totalH = PITCH_WIDTH + 12.0;

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const texture = new THREE.CanvasTexture(canvas);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;

  let dirty = false;

  const stampWorldScuff = (
    kind: ScuffStampKind,
    worldX: number,
    worldZ: number,
    dirX: number,
    dirZ: number,
    lengthM: number,
    widthM: number,
    intensity01: number
  ): void => {
    if (Math.abs(worldX) > PITCH_HALF_L + 3.0 || Math.abs(worldZ) > PITCH_HALF_W + 3.0) return;
    const u = (worldX + totalW * 0.5) / totalW;
    const v = (worldZ + totalH * 0.5) / totalH;
    const px = u * size;
    const py = v * size;
    const dLen = Math.hypot(dirX, dirZ) || 1.0;
    const ux = dirX / dLen;
    const uz = dirZ / dLen;
    const pxPerM = size / totalW;
    const halfLenPx = Math.max(1.2, lengthM * pxPerM * 0.5);
    const widthPx = Math.max(1.1, widthM * pxPerM);
    const alpha = clampUi10(intensity01, 0.08, 0.95);

    ctx.save();
    ctx.lineCap = 'round';
    if (kind === ScuffStampKind.SLIDE_TACKLE_TRENCH) {
      const nx = -uz * widthPx * 0.45;
      const ny = ux * widthPx * 0.45;
      ctx.strokeStyle = `rgba(235, 196, 172, ${(alpha * 0.72).toFixed(3)})`;
      ctx.lineWidth = widthPx * 0.62;
      for (const s of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(px - ux * halfLenPx + nx * s, py - uz * halfLenPx + ny * s);
        ctx.lineTo(px + ux * halfLenPx + nx * s, py + uz * halfLenPx + ny * s);
        ctx.stroke();
      }
    } else {
      const soilG = kind === ScuffStampKind.CLEAT_PIVOT_GOUGE ? 184 : 112;
      const wetB = kind === ScuffStampKind.GK_DIVE_SCRAPE ? 196 : 128;
      ctx.strokeStyle = `rgba(220, ${soilG}, ${wetB}, ${(alpha * 0.64).toFixed(3)})`;
      ctx.lineWidth = widthPx;
      ctx.beginPath();
      ctx.moveTo(px - ux * halfLenPx, py - uz * halfLenPx);
      ctx.lineTo(px + ux * halfLenPx, py + uz * halfLenPx);
      ctx.stroke();
    }
    ctx.restore();
    dirty = true;
  };

  return {
    texture,
    stampWorldScuff,
    drainRuntimeRingZeroGC(ui10Rt) {
      const ring = ui10Rt.scuffRing;
      while (ring.count > 0) {
        const idx = ring.head;
        stampWorldScuff(
          ring.kind[idx] as ScuffStampKind,
          ring.worldX[idx],
          ring.worldZ[idx],
          ring.dirX[idx],
          ring.dirZ[idx],
          ring.lengthM[idx],
          ring.widthM[idx],
          ring.intensity01[idx]
        );
        ring.head = (idx + 1) % UI10_SCUFF_RING_CAPACITY;
        ring.count--;
      }
    },
    flushGpuUploadOncePerFrame() {
      if (dirty) {
        texture.needsUpdate = true;
        dirty = false;
      }
    },
    clear() {
      ctx.clearRect(0, 0, size, size);
      texture.needsUpdate = true;
      dirty = false;
    },
    dispose() {
      texture.dispose();
    },
  };
}

// MODULE: src/upgrades/ui10/textures/stadiumCrowdAndLedTextures.ts
export interface DynamicLedPerimeterController {
  texture: THREE.CanvasTexture;
  material: THREE.MeshStandardMaterial;
  update: (ui10Rt: Ui10VisualDynamicsRuntimeSoA, dt: number, elapsed: number) => void;
  dispose: () => void;
}

export function createDynamicLedPerimeterController(maxAniso = 8): DynamicLedPerimeterController {
  const w = 1024;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.repeat.set(3, 1);
  texture.anisotropy = Math.max(1, maxAniso);

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: texture, emissive: new THREE.Color(0x0b2922),
    emissiveMap: texture, emissiveIntensity: 0.72, roughness: 0.32, metalness: 0.22,
  });

  const redrawBanner = (mode: LedBannerMode, homeScore: number, awayScore: number): void => {
    const theme = presetsJson.ledThemes[mode] || presetsJson.ledThemes.LIVE_BRANDING;
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = theme.topBar;
    ctx.fillRect(0, 0, w, 8);
    ctx.fillStyle = theme.botBar;
    ctx.fillRect(0, h - 8, w, 8);
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    for (let y = 8; y < h - 8; y += 6) ctx.fillRect(0, y, w, 2);

    ctx.font = '700 54px "Barlow Condensed", sans-serif';
    ctx.textBaseline = 'middle';
    if (mode === 'GOAL_EXPLOSION') {
      ctx.fillStyle = theme.topBar;
      ctx.fillText(`GOAL!  PULSE XI ${homeScore} - ${awayScore} ATHLETIC AI  ·  GOAL!`, 42, 66);
    } else if (mode === 'GEGENPRESS_ALERT') {
      ctx.fillStyle = theme.accent;
      ctx.fillText('HIGH PRESS ACTIVE  ·  FC IQ GEGENPRESS TRAP  ·  120HZ 6-DOF', 36, 66);
    } else {
      ctx.fillStyle = theme.accent;
      ctx.fillText(`PITCH PULSE XI  ·  LIVE ${homeScore}-${awayScore}  ·  PRO 11V11 BROADCAST`, 36, 66);
    }
    texture.needsUpdate = true;
  };

  redrawBanner('LIVE_BRANDING', 0, 0);

  return {
    texture,
    material,
    update(ui10Rt, dt, elapsed) {
      const led = ui10Rt.ledPerimeter;
      if (led.modeTimerSec > 0) {
        led.modeTimerSec = Math.max(0, led.modeTimerSec - dt);
        if (led.modeTimerSec <= 0) {
          led.mode = 'LIVE_BRANDING';
          led.dirtyCanvas = true;
        }
      }
      if (led.dirtyCanvas) {
        redrawBanner(led.mode, led.homeScore, led.awayScore);
        led.dirtyCanvas = false;
      }
      const speed = led.mode === 'GOAL_EXPLOSION' ? 0.28 : 0.065;
      led.scrollU = (led.scrollU + dt * speed) % 1.0;
      texture.offset.x = led.scrollU;
      material.emissiveIntensity = led.mode === 'GOAL_EXPLOSION' ? 0.85 + 0.35 * Math.sin(elapsed * 18.0) : 0.68;
    },
    dispose() {
      texture.dispose();
      material.dispose();
    },
  };
}

export interface AnimatedGrandstandHandle {
  material: THREE.MeshStandardMaterial;
  texture: THREE.CanvasTexture;
  uniforms: {
    uTime: { value: number };
    uCrowdExcitement: { value: number };
    uFlashbulbRate: { value: number };
  };
  dispose: () => void;
}

export function createAnimatedGrandstandMaterial(
  maxAniso = 8,
  isSoftwareGl = false
): AnimatedGrandstandHandle {
  const canvas = document.createElement('canvas');
  canvas.width = 512; canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0b1614';
  ctx.fillRect(0, 0, 512, 256);

  let seed = 9001;
  const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const palette = ['#059669', '#0f766e', '#e2e8f0', '#1e293b', '#e11d48', '#38bdf8', '#facc15'];
  for (let row = 0; row < 16; row++) {
    const y = row * 16;
    ctx.fillStyle = row % 2 === 0 ? '#11201d' : '#0d1a17';
    ctx.fillRect(0, y, 512, 15);
    for (let col = 0; col < 64; col++) {
      if (col % 16 === 0) {
        ctx.fillStyle = '#334155';
        ctx.fillRect(col * 8, y, 7, 15);
        continue;
      }
      if (rand() < 0.82) {
        ctx.fillStyle = palette[Math.floor(rand() * palette.length)];
        ctx.fillRect(col * 8 + 1, y + 3, 5, 9);
      }
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(14, 1);
  texture.anisotropy = Math.max(1, maxAniso);

  const uniforms = {
    uTime: { value: 0 },
    uCrowdExcitement: { value: 0.25 },
    uFlashbulbRate: { value: 0.1 },
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: texture, roughness: 0.82, metalness: 0.08,
  });

  if (!isSoftwareGl) {
    material.customProgramCacheKey = () => 'ui10-crowd-wave-v1';
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = uniforms.uTime;
      shader.uniforms.uCrowdExcitement = uniforms.uCrowdExcitement;
      shader.uniforms.uFlashbulbRate = uniforms.uFlashbulbRate;
      shader.fragmentShader =
        'uniform float uTime;\nuniform float uCrowdExcitement;\nuniform float uFlashbulbRate;\n' +
        'float crowdHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }\n' +
        shader.fragmentShader.replace(
          '#include <map_fragment>',
          `#include <map_fragment>
           vec2 waveUv = vMapUv + vec2(0.0, sin(vMapUv.x * 18.0 + uTime * (4.5 + uCrowdExcitement * 6.0)) * 0.012 * uCrowdExcitement);
           diffuseColor = texture2D(map, waveUv);
           vec2 cell = floor(vMapUv * vec2(224.0, 16.0));
           float flashSlot = crowdHash(cell + floor(uTime * 14.0));
           float glint = step(1.0 - 0.008 * uFlashbulbRate, flashSlot);
           diffuseColor.rgb += vec3(1.4, 1.45, 1.5) * glint;`
        );
    };
  }

  return {
    material,
    texture,
    uniforms,
    dispose() {
      texture.dispose();
      material.dispose();
    },
  };
}

// MODULE: src/upgrades/ui10/phase1Index.ts
export * from './01A_Phase1A_BilateralStrike_Kinematics_And_IK';
export * from './01B_Phase1A_SkillMoves_Jockey_And_Celebrations';
export * from './02A_Phase1B_AthletePbr_And_MatchBallPbr';
