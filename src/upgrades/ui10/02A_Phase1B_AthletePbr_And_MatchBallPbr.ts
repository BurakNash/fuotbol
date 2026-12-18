import * as THREE from 'three';
import { PlayerRole, PlayerState, TeamSide } from '../../game/types';
import presetsJson from './01_00_ui10Phase1StaticPresets.json';
import { clampUi10 } from './designerCore';
import {
  BallAerodynamicVisualState,
  BootColorwayPreset,
  ExtendedAthleteWearUniforms,
  KitPatternArchetype,
} from './designerTypes';

// MODULE: src/upgrades/ui10/textures/sobelNormalHelper.ts
const hdSize = 2048;
  const w = 4096;
  const h = 2048;
  const rw = 2048;
  const rh = 1024;
const fhCanvas: any = { width: 512, height: 512 };
fhCanvas.width = 512; fhCanvas.height = 512;
const sideCanvas: any = { width: 1024, height: 1024 };
sideCanvas.width = 1024; sideCanvas.height = 1024;
const shCanvas: any = { width: 1024, height: 1024 };
shCanvas.width = 1024; shCanvas.height = 1024;
const skCanvas: any = { width: 1024, height: 2048 };
skCanvas.width = 1024; skCanvas.height = 2048;
const canvas: any = { width: 512, height: 512 };
canvas.width = 512; canvas.height = 512;
function drawRoundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.max(0, Math.min(r, Math.min(w, h) * 0.5));
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, rad);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function buildSobelNormalTextureFromHeightArray(
  heightGray: Uint8Array,
  w: number,
  h: number,
  strength: number,
  repeatU: number,
  repeatV: number,
  maxAniso: number
): THREE.DataTexture {
  const out = new Uint8Array(w * h * 4);
  const inv255 = 1.0 / 255.0;
  const wMinus1 = w - 1;
  const hMinus1 = h - 1;

  for (let y = 0; y < h; y++) {
    const ym1 = (y === 0 ? hMinus1 : y - 1) * w;
    const y0 = y * w;
    const yp1 = (y === hMinus1 ? 0 : y + 1) * w;

    for (let x = 0; x < w; x++) {
      const xm1 = x === 0 ? wMinus1 : x - 1;
      const xp1 = x === wMinus1 ? 0 : x + 1;

      const tl = heightGray[ym1 + xm1] * inv255;
      const tc = heightGray[ym1 + x] * inv255;
      const tr = heightGray[ym1 + xp1] * inv255;
      const ml = heightGray[y0 + xm1] * inv255;
      const mr = heightGray[y0 + xp1] * inv255;
      const bl = heightGray[yp1 + xm1] * inv255;
      const bc = heightGray[yp1 + x] * inv255;
      const br = heightGray[yp1 + xp1] * inv255;

      const dx = (tr + 2.0 * mr + br - (tl + 2.0 * ml + bl)) * strength;
      const dy = (bl + 2.0 * bc + br - (tl + 2.0 * tc + tr)) * strength;
      const nx = -dx;
      const ny = -dy;
      const inv = 1.0 / (Math.sqrt(nx * nx + ny * ny + 1.0) || 1.0);
      const idx = (y0 + x) << 2;
      out[idx] = ((nx * inv * 0.5 + 0.5) * 255 + 0.5) | 0;
      out[idx + 1] = ((ny * inv * 0.5 + 0.5) * 255 + 0.5) | 0;
      out[idx + 2] = ((inv * 0.5 + 0.5) * 255 + 0.5) | 0;
      out[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(out, w, h, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatU, repeatV);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.max(1, maxAniso);
  tex.needsUpdate = true;
  return tex;
}

function buildSobelNormalTextureFromHeight(
  hCtx: CanvasRenderingContext2D,
  w: number,
  h: number,
  strength: number,
  repeatU: number,
  repeatV: number,
  maxAniso: number
): THREE.DataTexture {
  const src = hCtx.getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(w * h);
  for (let i = 0, n = w * h; i < n; i++) {
    gray[i] = src[i << 2];
  }
  return buildSobelNormalTextureFromHeightArray(gray, w, h, strength, repeatU, repeatV, maxAniso);
}

// MODULE: src/upgrades/ui10/textures/kitPbrGen.ts
export interface ProKitTextureBundle {
  frontAlbedo: THREE.CanvasTexture;
  backAlbedo: THREE.CanvasTexture;
  sideAlbedo: THREE.CanvasTexture;
  shortsAlbedo: THREE.CanvasTexture;
  sockAlbedo: THREE.CanvasTexture;
  frontNormal: THREE.DataTexture;
  backNormal: THREE.DataTexture;
  shortsNormal: THREE.DataTexture;
  sockNormal: THREE.DataTexture;
  fabricNormal: THREE.DataTexture;
  roughnessMap: THREE.CanvasTexture;
  trimColor: THREE.Color;
}

const _kitBundleCache = new Map<string, ProKitTextureBundle>();
interface PaletteSharedKitMaps {
  frontAlbedo: THREE.CanvasTexture;
  sideAlbedo: THREE.CanvasTexture;
  shortsAlbedo: THREE.CanvasTexture;
  sockAlbedo: THREE.CanvasTexture;
  frontNormal: THREE.DataTexture;
  backNormal: THREE.DataTexture;
  backBaseCanvas: HTMLCanvasElement;
}
const _paletteSharedCache = new Map<string, PaletteSharedKitMaps>();
let _sharedFabricNormal: THREE.DataTexture | null = null;
let _sharedShortsNormal: THREE.DataTexture | null = null;
let _sharedSockNormal: THREE.DataTexture | null = null;
let _sharedKitRoughness: THREE.CanvasTexture | null = null;

function ensureSharedFabricMaps(maxAniso: number): {
  fabricNormal: THREE.DataTexture;
  shortsNormal: THREE.DataTexture;
  sockNormal: THREE.DataTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  if (_sharedFabricNormal && _sharedShortsNormal && _sharedSockNormal && _sharedKitRoughness) {
    return {
      fabricNormal: _sharedFabricNormal,
      shortsNormal: _sharedShortsNormal,
      sockNormal: _sharedSockNormal,
      roughnessMap: _sharedKitRoughness,
    };
  }
  const s = 512;
  const hCanvas = document.createElement('canvas');
  hCanvas.width = s;
  hCanvas.height = s;
  const hCtx = hCanvas.getContext('2d')!;
  hCtx.fillStyle = '#808080';
  hCtx.fillRect(0, 0, s, s);

  const rCanvas = document.createElement('canvas');
  rCanvas.width = s;
  rCanvas.height = s;
  const rCtx = rCanvas.getContext('2d')!;
  rCtx.fillStyle = 'rgb(162,162,162)';
  rCtx.fillRect(0, 0, s, s);

  // Tiled 512x512 (7x7 repeat = 3584px effective) engineered jacquard technical interlock knit + hexagonal aero-pore micro-ventilation
  const hImg = hCtx.createImageData(s, s);
  const hData = hImg.data;
  for (let y = 0; y < s; y++) {
    const row = y * s;
    const knitV = y & 3;
    const hexY = y & 15;
    for (let x = 0; x < s; x++) {
      const idx = (row + x) << 2;
      const knitU = (x + ((y >> 1) & 1)) & 3;
      const hexX = (x + ((y >> 4) & 1) * 8) & 15;
      const isPore = hexX <= 2 && hexY <= 2;
      const wale = Math.sin((x * Math.PI) / 2) * 18 + Math.cos((y * Math.PI) / 2) * 14;
      let val = 128 + wale;
      if (knitU === 0 && knitV < 2) val += 26;
      if (isPore) val = 48;
      const c = Math.max(24, Math.min(242, val | 0));
      hData[idx] = c;
      hData[idx + 1] = c;
      hData[idx + 2] = c;
      hData[idx + 3] = 255;
    }
  }
  hCtx.putImageData(hImg, 0, 0);
  // Subtle micro-ribbed technical stretch channels (batched single stroke)
  hCtx.strokeStyle = 'rgba(244,244,244,0.24)';
  hCtx.lineWidth = 1.15;
  hCtx.beginPath();
  for (let i = -s; i < s * 2; i += 10) {
    hCtx.moveTo(i, 0);
    hCtx.lineTo(i + s * 0.45, s);
  }
  hCtx.stroke();

  rCtx.fillStyle = 'rgb(220,220,220)';
  for (let y = 8; y < s; y += 8) {
    for (let x = 8; x < 64; x += 8) {
      rCtx.fillRect(x - 1.5, y - 1.5, 3, 3);
      rCtx.fillRect(s - x - 1.5, y - 1.5, 3, 3);
    }
  }
  rCtx.strokeStyle = 'rgba(124,124,124,0.26)';
  rCtx.lineWidth = 1.2;
  rCtx.beginPath();
  for (let y = 0; y < s; y += 14) {
    rCtx.moveTo(56, y);
    rCtx.lineTo(s - 56, y + 6);
  }
  rCtx.stroke();

  // Dedicated 256x256 Shorts Normal Map: ribbed elastic waistband pleating, flatlock side seams & natural athletic drape folds
  const shNCanvas = document.createElement('canvas');
  shNCanvas.width = 256;
  shNCanvas.height = 256;
  const shNCtx = shNCanvas.getContext('2d')!;
  shNCtx.save();
  shNCtx.scale(0.5, 0.5);
  shNCtx.fillStyle = '#808080';
  shNCtx.fillRect(0, 0, 512, 512);
  for (let x = 4; x < 512; x += 6) {
    shNCtx.fillStyle = (x / 6) % 2 === 0 ? '#bcbcbc' : '#585858';
    shNCtx.fillRect(x, 2, 2.4, 50);
  }
  shNCtx.strokeStyle = 'rgba(218,218,218,0.45)';
  shNCtx.lineWidth = 5.5;
  shNCtx.beginPath();
  for (const [x0, y0, cx, cy, x1, y1] of [
    [96, 86, 178, 132, 246, 196],
    [416, 92, 332, 138, 268, 202],
    [82, 210, 168, 244, 232, 294],
    [430, 216, 344, 248, 276, 300],
  ]) {
    shNCtx.moveTo(x0, y0);
    shNCtx.quadraticCurveTo(cx, cy, x1, y1);
  }
  shNCtx.stroke();
  shNCtx.strokeStyle = '#d4d4d4';
  shNCtx.lineWidth = 3.0;
  shNCtx.beginPath();
  shNCtx.moveTo(0, 466);
  shNCtx.lineTo(512, 466);
  shNCtx.moveTo(74, 48);
  shNCtx.lineTo(74, 466);
  shNCtx.moveTo(438, 48);
  shNCtx.lineTo(438, 466);
  shNCtx.stroke();
  shNCtx.restore();

  // Dedicated 256x512 Sock Normal Map: vertical compression-knit ribbing, molded shin-guard shell relief & ankle tape wraps
  const skNCanvas = document.createElement('canvas');
  skNCanvas.width = 256;
  skNCanvas.height = 512;
  const skNCtx = skNCanvas.getContext('2d')!;
  skNCtx.save();
  skNCtx.scale(0.5, 0.5);
  skNCtx.fillStyle = '#808080';
  skNCtx.fillRect(0, 0, 512, 1024);
  for (let x = 0; x < 512; x += 5) {
    skNCtx.fillStyle = x % 10 === 0 ? '#9e9e9e' : '#686868';
    skNCtx.fillRect(x, 120, 2, 720);
  }
  skNCtx.fillStyle = '#b8b8b8';
  skNCtx.fillRect(0, 24, 512, 92);
  skNCtx.fillStyle = '#4e4e4e';
  skNCtx.fillRect(0, 116, 512, 10);
  const drawShinPadRelief = (cx: number): void => {
    const padGrad = skNCtx.createRadialGradient(cx, 480, 18, cx, 480, 128);
    padGrad.addColorStop(0, 'rgba(238,238,238,0.75)');
    padGrad.addColorStop(0.72, 'rgba(196,196,196,0.45)');
    padGrad.addColorStop(1, 'rgba(128,128,128,0)');
    skNCtx.fillStyle = padGrad;
    drawRoundRectPath(skNCtx, cx - 88, 275, 176, 410, 56);
    skNCtx.fill();
    skNCtx.strokeStyle = 'rgba(245,245,245,0.55)';
    skNCtx.lineWidth = 5;
    skNCtx.stroke();
  };
  drawShinPadRelief(0);
  drawShinPadRelief(512);
  skNCtx.fillStyle = '#c8c8c8';
  skNCtx.fillRect(0, 842, 512, 150);
  skNCtx.strokeStyle = '#5a5a5a';
  skNCtx.lineWidth = 4;
  skNCtx.beginPath();
  for (const ty of [844, 886, 932, 988]) {
    skNCtx.moveTo(0, ty);
    skNCtx.lineTo(512, ty + 3);
  }
  skNCtx.stroke();
  skNCtx.restore();

  _sharedFabricNormal = buildSobelNormalTextureFromHeight(hCtx, s, s, 3.55, 7, 7, maxAniso);
  _sharedShortsNormal = buildSobelNormalTextureFromHeight(shNCtx, 256, 256, 2.65, 1, 1, maxAniso);
  _sharedSockNormal = buildSobelNormalTextureFromHeight(skNCtx, 256, 512, 2.85, 1, 1, maxAniso);
  _sharedKitRoughness = new THREE.CanvasTexture(rCanvas);
  _sharedKitRoughness.wrapS = THREE.RepeatWrapping;
  _sharedKitRoughness.wrapT = THREE.RepeatWrapping;
  _sharedKitRoughness.anisotropy = Math.max(1, maxAniso);
  return {
    fabricNormal: _sharedFabricNormal,
    shortsNormal: _sharedShortsNormal,
    sockNormal: _sharedSockNormal,
    roughnessMap: _sharedKitRoughness,
  };
}

function drawKitPatternBase(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  pattern: KitPatternArchetype,
  primaryHex: string,
  secondaryHex: string
): void {
  ctx.fillStyle = primaryHex;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = secondaryHex;

  if (pattern === KitPatternArchetype.CLASSIC_VERTICAL_STRIPES) {
    const stripes = [[0, 104], [212, 128], [448, 128], [684, 128], [920, 104]];
    for (const [sx, sw] of stripes) {
      ctx.fillRect(sx, 0, sw, h);
      // Pinstripe jacquard edge accent along each vertical stripe
      ctx.fillStyle = 'rgba(255,255,255,0.14)';
      ctx.fillRect(sx + 4, 0, 3, h);
      ctx.fillRect(sx + sw - 7, 0, 3, h);
      ctx.fillStyle = secondaryHex;
    }
  } else if (pattern === KitPatternArchetype.JACQUARD_CHEVRON_WEAVE) {
    ctx.fillRect(0, 0, 88, h);
    ctx.fillRect(w - 88, 0, 88, h);
    ctx.strokeStyle = secondaryHex;
    ctx.lineWidth = 68;
    ctx.globalAlpha = 0.44;
    for (let y = 240; y <= 820; y += 170) {
      ctx.beginPath();
      ctx.moveTo(76, y - 84);
      ctx.lineTo(w * 0.5, y + 84);
      ctx.lineTo(w - 76, y - 84);
      ctx.stroke();
    }
    ctx.globalAlpha = 1.0;
  } else if (pattern === KitPatternArchetype.DIAGONAL_SASH_ELITE) {
    ctx.beginPath();
    ctx.moveTo(140, 0);
    ctx.lineTo(360, 0);
    ctx.lineTo(w - 120, h);
    ctx.lineTo(w - 340, h);
    ctx.closePath();
    ctx.fill();
  } else if (pattern === KitPatternArchetype.HOOPED_TECH_KNIT) {
    for (let y = 120; y < h; y += 180) ctx.fillRect(0, y, w, 84);
  } else {
    ctx.fillRect(0, 0, w * 0.5, h);
  }

  // Engineered body-mapped tonal knit weave, anatomical chest/lat shading & laser-cut side ventilation pores
  ctx.save();
  const bodyShade = ctx.createLinearGradient(0, 0, w, 0);
  bodyShade.addColorStop(0, 'rgba(0,0,0,0.16)');
  bodyShade.addColorStop(0.14, 'rgba(255,255,255,0.03)');
  bodyShade.addColorStop(0.5, 'rgba(255,255,255,0.07)');
  bodyShade.addColorStop(0.86, 'rgba(255,255,255,0.03)');
  bodyShade.addColorStop(1, 'rgba(0,0,0,0.16)');
  ctx.fillStyle = bodyShade;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(255,255,255,0.055)';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  for (let y = 12; y < h; y += 14) {
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  ctx.stroke();

  ctx.strokeStyle = 'rgba(0,0,0,0.045)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (let x = 16; x < w; x += 20) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
  }
  ctx.stroke();

  // Laser-perforated side aero-vent mesh zones (batched)
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.beginPath();
  for (let y = 180; y < h - 90; y += 16) {
    for (let x = 14; x <= 58; x += 11) {
      const py = y + ((x % 2) * 6);
      ctx.rect(x - 2.1, py - 2.1, 4.2, 4.2);
      ctx.rect(w - x - 2.1, py - 2.1, 4.2, 4.2);
    }
  }
  ctx.fill();
  ctx.restore();
}

export function getProKitTexturesPBR(
  player: PlayerState,
  pattern: KitPatternArchetype,
  maxAniso = 8
): ProKitTextureBundle {
  const isHome = player.team === TeamSide.HOME;
  const isGK = player.role === PlayerRole.GK;
  const palIdx = isGK ? (isHome ? 2 : 3) : isHome ? 0 : 1;
  const pal = presetsJson.kitPalettes[palIdx];
  const surname = (player.name.split(' ').pop() || player.name).toUpperCase();
  const cacheKey = `${pal.code}_${pattern}_${player.shirtNumber}_${surname}`;
  const existing = _kitBundleCache.get(cacheKey);
  if (existing) return existing;

  const { fabricNormal, shortsNormal, sockNormal, roughnessMap } = ensureSharedFabricMaps(maxAniso);
  const wrapSrgb = (c: HTMLCanvasElement): THREE.CanvasTexture => {
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = Math.max(1, maxAniso);
    return t;
  };

  const palKey = `${pal.code}_${pattern}`;
  let sharedPal = _paletteSharedCache.get(palKey);
  if (!sharedPal) {
    // Sculpted 512x512 front jersey normal map (3D embroidered crest bevel, collar rib, raglan stitching & natural athletic drape creases)
    const fhCanvas = document.createElement('canvas');
    fhCanvas.width = 512;
    fhCanvas.height = 512;
    const fhCtx = fhCanvas.getContext('2d')!;
    fhCtx.save();
    fhCtx.scale(0.5, 0.5);
    fhCtx.fillStyle = '#808080';
    fhCtx.fillRect(0, 0, 1024, 1024);

    fhCtx.strokeStyle = 'rgba(154,154,154,0.34)';
    fhCtx.lineWidth = 1.5;
    fhCtx.beginPath();
    for (let y = 0; y < 1024; y += 6) {
      fhCtx.moveTo(0, y);
      fhCtx.lineTo(1024, y);
    }
    fhCtx.stroke();

    const drawSoftFold = (ctx: CanvasRenderingContext2D, x0: number, y0: number, cx: number, cy: number, x1: number, y1: number, w: number): void => {
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(196,196,196,0.42)';
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo(cx, cy, x1, y1);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(84,84,84,0.36)';
      ctx.lineWidth = w * 0.65;
      ctx.beginPath();
      ctx.moveTo(x0, y0 + w * 0.55);
      ctx.quadraticCurveTo(cx, cy + w * 0.55, x1, y1 + w * 0.55);
      ctx.stroke();
    };
    drawSoftFold(fhCtx, 120, 310, 260, 345, 390, 325, 18);
    drawSoftFold(fhCtx, 904, 315, 764, 348, 634, 328, 18);
    drawSoftFold(fhCtx, 150, 690, 360, 735, 520, 712, 22);
    drawSoftFold(fhCtx, 874, 704, 680, 748, 490, 726, 20);
    drawSoftFold(fhCtx, 210, 845, 512, 882, 814, 850, 24);

    // Raised ribbed V-neck collar & double-needle raglan shoulder seams
    fhCtx.strokeStyle = '#dadada';
    fhCtx.lineWidth = 22;
    fhCtx.beginPath();
    fhCtx.moveTo(344, 12); fhCtx.lineTo(512, 166); fhCtx.lineTo(680, 12);
    fhCtx.stroke();
    fhCtx.strokeStyle = '#bcbcbc';
    fhCtx.lineWidth = 10;
    fhCtx.beginPath();
    fhCtx.moveTo(74, 240); fhCtx.lineTo(310, 14);
    fhCtx.moveTo(950, 240); fhCtx.lineTo(714, 14);
    fhCtx.stroke();
    fhCtx.strokeStyle = '#f2f2f2';
    fhCtx.lineWidth = 4;
    fhCtx.setLineDash([9, 7]);
    fhCtx.beginPath();
    fhCtx.moveTo(364, 16); fhCtx.lineTo(512, 150); fhCtx.lineTo(660, 16);
    fhCtx.moveTo(82, 244); fhCtx.lineTo(318, 18);
    fhCtx.moveTo(942, 244); fhCtx.lineTo(706, 18);
    fhCtx.stroke();
    fhCtx.setLineDash([]);

    // 3D Embroidered Club Crest Shield, Championship Star & Kitmaker Chevron Relief
    fhCtx.fillStyle = '#d4d4d4';
    fhCtx.strokeStyle = '#f6f6f6';
    fhCtx.lineWidth = 10;
    fhCtx.beginPath();
    fhCtx.moveTo(704, 212); fhCtx.lineTo(768, 234); fhCtx.lineTo(758, 320);
    fhCtx.lineTo(704, 354); fhCtx.lineTo(650, 320); fhCtx.lineTo(640, 234);
    fhCtx.closePath();
    fhCtx.fill();
    fhCtx.stroke();
    fhCtx.beginPath();
    fhCtx.arc(704, 186, 16, 0, Math.PI * 2);
    fhCtx.fill();
    fhCtx.strokeStyle = '#ebebeb';
    fhCtx.lineWidth = 11;
    fhCtx.beginPath();
    fhCtx.moveTo(270, 286); fhCtx.lineTo(316, 254); fhCtx.lineTo(362, 286);
    fhCtx.moveTo(286, 306); fhCtx.lineTo(316, 284); fhCtx.lineTo(346, 306);
    fhCtx.stroke();
    fhCtx.fillStyle = '#9c9c9c';
    drawRoundRectPath(fhCtx, 222, 462, 580, 134, 20);
    fhCtx.fill();
    fhCtx.restore();

    // Sculpted 512x512 back jersey normal map (raglan seams, upper-back laser mesh vent pores & lumbar drape folds)
    const bhCanvas = document.createElement('canvas');
    bhCanvas.width = 512;
    bhCanvas.height = 512;
    const bhCtx = bhCanvas.getContext('2d')!;
    bhCtx.save();
    bhCtx.scale(0.5, 0.5);
    bhCtx.fillStyle = '#808080';
    bhCtx.fillRect(0, 0, 1024, 1024);
    bhCtx.strokeStyle = 'rgba(154,154,154,0.34)';
    bhCtx.lineWidth = 1.5;
    bhCtx.beginPath();
    for (let y = 0; y < 1024; y += 6) {
      bhCtx.moveTo(0, y);
      bhCtx.lineTo(1024, y);
    }
    bhCtx.stroke();
    drawSoftFold(bhCtx, 180, 290, 360, 330, 480, 310, 16);
    drawSoftFold(bhCtx, 844, 294, 664, 332, 544, 312, 16);
    drawSoftFold(bhCtx, 170, 760, 512, 810, 854, 766, 22);
    bhCtx.strokeStyle = '#c8c8c8';
    bhCtx.lineWidth = 12;
    bhCtx.beginPath();
    bhCtx.moveTo(78, 224); bhCtx.lineTo(318, 16);
    bhCtx.moveTo(946, 224); bhCtx.lineTo(706, 16);
    bhCtx.stroke();
    bhCtx.fillStyle = '#484848';
    bhCtx.beginPath();
    for (let py = 36; py <= 104; py += 12) {
      for (let px = 420; px <= 604; px += 12) {
        bhCtx.rect(px - 2.6, py - 2.6, 5.2, 5.2);
      }
    }
    bhCtx.fill();
    bhCtx.restore();

    // 1024x1024 HD sleeve/side jersey albedo
    const sideCanvas = document.createElement('canvas');
    sideCanvas.width = 1024;
    sideCanvas.height = 1024;
    const sideCtx = sideCanvas.getContext('2d')!;
    drawKitPatternBase(sideCtx, 1024, 1024, pattern, pal.primaryHex, pal.secondaryHex);
    sideCtx.fillStyle = 'rgba(11, 17, 32, 0.88)';
    sideCtx.strokeStyle = pal.trimHex;
    sideCtx.lineWidth = 8;
    drawRoundRectPath(sideCtx, 432, 490, 160, 180, 28);
    sideCtx.fill();
    sideCtx.stroke();
    sideCtx.fillStyle = '#fde047';
    sideCtx.beginPath();
    sideCtx.arc(512, 580, 38, 0, Math.PI * 2);
    sideCtx.fill();

    sideCtx.fillStyle = pal.trimHex;
    sideCtx.fillRect(0, 916, 1024, 48);
    sideCtx.fillStyle = 'rgba(255,255,255,0.22)';
    sideCtx.fillRect(0, 888, 1024, 18);
    sideCtx.strokeStyle = 'rgba(0,0,0,0.22)';
    sideCtx.lineWidth = 3.5;
    sideCtx.setLineDash([12, 8]);
    sideCtx.beginPath();
    sideCtx.moveTo(0, 912); sideCtx.lineTo(1024, 912);
    sideCtx.stroke();
    sideCtx.setLineDash([]);

    // 1024x1024 HD shorts albedo (ribbed waistband, micro-weave, side speed-stripe panel, squad crest tab & double-stitched hem)
    const shCanvas = document.createElement('canvas');
    shCanvas.width = 1024;
    shCanvas.height = 1024;
    const shCtx = shCanvas.getContext('2d')!;
    shCtx.scale(2, 2);
    shCtx.fillStyle = pal.shortsHex;
    shCtx.fillRect(0, 0, 512, 512);
    const shShade = shCtx.createLinearGradient(0, 0, 512, 512);
    shShade.addColorStop(0, 'rgba(255,255,255,0.06)');
    shShade.addColorStop(0.5, 'rgba(0,0,0,0)');
    shShade.addColorStop(1, 'rgba(0,0,0,0.12)');
    shCtx.fillStyle = shShade;
    shCtx.fillRect(0, 0, 512, 512);
    shCtx.fillStyle = 'rgba(0,0,0,0.22)';
    shCtx.fillRect(0, 0, 512, 50);
    shCtx.fillStyle = 'rgba(255,255,255,0.07)';
    for (let x = 4; x < 512; x += 8) {
      shCtx.fillRect(x, 2, 3, 46);
    }
    shCtx.fillStyle = pal.shortsTrimHex;
    shCtx.fillRect(32, 0, 36, 512);
    shCtx.fillRect(444, 0, 36, 512);
    shCtx.fillRect(0, 464, 512, 28);
    shCtx.fillStyle = '#071513';
    shCtx.strokeStyle = pal.shortsTrimHex;
    shCtx.lineWidth = 4;
    drawRoundRectPath(shCtx, 356, 366, 46, 56, 10);
    shCtx.fill();
    shCtx.stroke();
    shCtx.strokeStyle = 'rgba(255,255,255,0.22)';
    shCtx.lineWidth = 3.5;
    shCtx.beginPath();
    shCtx.moveTo(74, 50); shCtx.lineTo(74, 464);
    shCtx.moveTo(438, 50); shCtx.lineTo(438, 464);
    shCtx.stroke();

    // 512x1024 sock albedo (engineered calf ventilation bands, shin-guard highlight & pro ankle tape wrap)
    const skCanvas = document.createElement('canvas');
    skCanvas.width = 512;
    skCanvas.height = 1024;
    const skCtx = skCanvas.getContext('2d')!;
    skCtx.fillStyle = pal.sockHex;
    skCtx.fillRect(0, 0, 512, 1024);
    skCtx.fillStyle = 'rgba(255,255,255,0.045)';
    for (let x = 0; x < 512; x += 8) {
      skCtx.fillRect(x, 128, 3, 712);
    }
    skCtx.fillStyle = 'rgba(0,0,0,0.065)';
    for (let y = 152; y < 820; y += 24) {
      skCtx.fillRect(0, y, 512, 7);
    }
    const calfGrad = skCtx.createLinearGradient(120, 320, 392, 320);
    calfGrad.addColorStop(0, 'rgba(255,255,255,0.08)');
    calfGrad.addColorStop(0.5, 'rgba(0,0,0,0.12)');
    calfGrad.addColorStop(1, 'rgba(255,255,255,0.08)');
    skCtx.fillStyle = calfGrad;
    skCtx.fillRect(0, 220, 512, 520);
    skCtx.fillStyle = pal.sockTrimHex;
    skCtx.fillRect(0, 32, 512, 74);
    skCtx.fillStyle = '#ffffff';
    skCtx.globalAlpha = 0.88;
    skCtx.fillRect(0, 122, 512, 22);
    skCtx.fillRect(224, 340, 64, 14);
    skCtx.fillRect(236, 364, 40, 10);
    skCtx.globalAlpha = 1.0;
    skCtx.fillStyle = '#f8fafc';
    skCtx.fillRect(0, 842, 512, 152);
    skCtx.fillStyle = 'rgba(100,116,139,0.34)';
    for (const ty of [844, 886, 932, 988]) {
      skCtx.fillRect(0, ty, 512, 5);
    }

    // Crisp 1024x1024 front jersey texture shared per team palette
    const size = 1024;
    const fCanvas = document.createElement('canvas');
    fCanvas.width = size;
    fCanvas.height = size;
    const fCtx = fCanvas.getContext('2d')!;
    drawKitPatternBase(fCtx, size, size, pattern, pal.primaryHex, pal.secondaryHex);

    const pecHighlight = fCtx.createRadialGradient(360, 310, 20, 360, 320, 210);
    pecHighlight.addColorStop(0, 'rgba(255,255,255,0.11)');
    pecHighlight.addColorStop(1, 'rgba(255,255,255,0)');
    fCtx.fillStyle = pecHighlight;
    fCtx.fillRect(140, 110, 440, 420);
    const pecHighlightR = fCtx.createRadialGradient(664, 310, 20, 664, 320, 210);
    pecHighlightR.addColorStop(0, 'rgba(255,255,255,0.11)');
    pecHighlightR.addColorStop(1, 'rgba(255,255,255,0)');
    fCtx.fillStyle = pecHighlightR;
    fCtx.fillRect(444, 110, 440, 420);

    fCtx.strokeStyle = 'rgba(255,255,255,0.20)';
    fCtx.lineWidth = 10;
    fCtx.beginPath();
    fCtx.moveTo(74, 240); fCtx.lineTo(310, 14);
    fCtx.moveTo(950, 240); fCtx.lineTo(714, 14);
    fCtx.stroke();

    fCtx.strokeStyle = pal.trimHex;
    fCtx.lineWidth = 36;
    fCtx.beginPath();
    fCtx.moveTo(344, 12); fCtx.lineTo(512, 166); fCtx.lineTo(680, 12);
    fCtx.stroke();
    fCtx.strokeStyle = '#f8fafc';
    fCtx.lineWidth = 9;
    fCtx.beginPath();
    fCtx.moveTo(366, 12); fCtx.lineTo(512, 146); fCtx.lineTo(658, 12);
    fCtx.stroke();

    fCtx.fillStyle = '#071513';
    fCtx.strokeStyle = pal.trimHex;
    fCtx.lineWidth = 12;
    fCtx.beginPath();
    fCtx.moveTo(704, 212); fCtx.lineTo(768, 234); fCtx.lineTo(758, 320);
    fCtx.lineTo(704, 354); fCtx.lineTo(650, 320); fCtx.lineTo(640, 234);
    fCtx.closePath();
    fCtx.fill();
    fCtx.stroke();
    fCtx.save();
    fCtx.clip();
    fCtx.fillStyle = pal.trimHex;
    fCtx.globalAlpha = 0.78;
    fCtx.beginPath();
    fCtx.moveTo(632, 316); fCtx.lineTo(768, 224); fCtx.lineTo(780, 256); fCtx.lineTo(644, 348);
    fCtx.closePath();
    fCtx.fill();
    fCtx.strokeStyle = '#ffffff';
    fCtx.lineWidth = 4;
    fCtx.stroke();
    fCtx.restore();

    fCtx.fillStyle = '#fde047';
    fCtx.beginPath();
    for (let k = 0; k < 10; k++) {
      const r = k % 2 === 0 ? 19 : 8.5;
      const a = (k * Math.PI) / 5 - Math.PI * 0.5;
      const sx = 704 + Math.cos(a) * r;
      const sy = 185 + Math.sin(a) * r;
      if (k === 0) fCtx.moveTo(sx, sy);
      else fCtx.lineTo(sx, sy);
    }
    fCtx.closePath();
    fCtx.fill();

    fCtx.strokeStyle = pal.isStriped ? '#ffffff' : pal.trimHex;
    fCtx.lineWidth = 11;
    fCtx.lineCap = 'round';
    fCtx.lineJoin = 'round';
    fCtx.beginPath();
    fCtx.moveTo(270, 286); fCtx.lineTo(316, 254); fCtx.lineTo(362, 286);
    fCtx.moveTo(286, 306); fCtx.lineTo(316, 284); fCtx.lineTo(346, 306);
    fCtx.stroke();

    fCtx.fillStyle = 'rgba(11, 17, 32, 0.92)';
    drawRoundRectPath(fCtx, 222, 462, 580, 134, 20);
    fCtx.fill();
    fCtx.strokeStyle = pal.trimHex;
    fCtx.lineWidth = 6;
    fCtx.stroke();
    fCtx.fillStyle = '#f8fafc';
    fCtx.fillRect(272, 494, 480, 36);
    fCtx.fillStyle = pal.trimHex;
    fCtx.fillRect(344, 548, 336, 18);

    fCtx.fillStyle = '#0f172a';
    fCtx.strokeStyle = '#fde047';
    fCtx.lineWidth = 3;
    drawRoundRectPath(fCtx, 142, 876, 118, 52, 8);
    fCtx.fill();
    fCtx.stroke();
    fCtx.fillStyle = '#f8fafc';
    fCtx.fillRect(158, 892, 86, 8);
    fCtx.fillStyle = pal.trimHex;
    fCtx.fillRect(158, 908, 54, 6);

    fCtx.fillStyle = 'rgba(0,0,0,0.16)';
    fCtx.fillRect(0, 968, size, 18);

    const backBaseCanvas = document.createElement('canvas');
    backBaseCanvas.width = size;
    backBaseCanvas.height = size;
    const bbCtx = backBaseCanvas.getContext('2d')!;
    drawKitPatternBase(bbCtx, size, size, pattern, pal.primaryHex, pal.secondaryHex);
    bbCtx.strokeStyle = 'rgba(255,255,255,0.18)';
    bbCtx.lineWidth = 8;
    bbCtx.beginPath();
    bbCtx.moveTo(78, 224); bbCtx.lineTo(318, 16);
    bbCtx.moveTo(946, 224); bbCtx.lineTo(706, 16);
    bbCtx.stroke();
    if (pal.isStriped) {
      bbCtx.fillStyle = 'rgba(11, 17, 32, 0.92)';
      drawRoundRectPath(bbCtx, 176, 112, 672, 144, 20);
      bbCtx.fill();
      bbCtx.fillStyle = 'rgba(248, 250, 252, 0.94)';
      drawRoundRectPath(bbCtx, 236, 308, 552, 572, 34);
      bbCtx.fill();
    }

    sharedPal = {
      frontAlbedo: wrapSrgb(fCanvas),
      sideAlbedo: wrapSrgb(sideCanvas),
      shortsAlbedo: wrapSrgb(shCanvas),
      sockAlbedo: wrapSrgb(skCanvas),
      frontNormal: buildSobelNormalTextureFromHeight(fhCtx, 512, 512, 3.35, 1, 1, maxAniso),
      backNormal: buildSobelNormalTextureFromHeight(bhCtx, 512, 512, 3.25, 1, 1, maxAniso),
      backBaseCanvas,
    };
    _paletteSharedCache.set(palKey, sharedPal);
  }

  // Unique per-player 1024x1024 HD back jersey blitted from shared palette base + crisp surname & laser-perforated shirt number
  const bSize = 1024;
  const bCanvas = document.createElement('canvas');
  bCanvas.width = bSize;
  bCanvas.height = bSize;
  const bCtx = bCanvas.getContext('2d')!;
  bCtx.drawImage(sharedPal.backBaseCanvas, 0, 0);

  bCtx.font = '700 108px "Barlow Condensed", sans-serif';
  bCtx.textAlign = 'center';
  bCtx.textBaseline = 'middle';
  bCtx.lineWidth = 12;
  bCtx.strokeStyle = 'rgba(6, 12, 15, 0.76)';
  bCtx.strokeText(surname, 512, 188);
  bCtx.fillStyle = '#ffffff';
  bCtx.fillText(surname, 512, 188);

  const numStr = String(player.shirtNumber);
  bCtx.font = '700 520px "Barlow Condensed", sans-serif';
  bCtx.lineWidth = 30;
  bCtx.strokeStyle = pal.isStriped ? '#ffffff' : pal.numberStrokeHex;
  bCtx.strokeText(numStr, 512, 608);
  bCtx.fillStyle = pal.numberHex;
  bCtx.fillText(numStr, 512, 608);

  // Single batched path for laser-perforated breathable micro-dots clipped to shirt numerals
  bCtx.save();
  bCtx.globalCompositeOperation = 'source-atop';
  bCtx.fillStyle = 'rgba(128, 138, 152, 0.15)';
  bCtx.beginPath();
  for (let py = 360; py <= 840; py += 16) {
    const shift = ((py >> 4) & 1) * 8;
    for (let px = 260; px <= 764; px += 16) {
      bCtx.rect(px + shift - 2.2, py - 2.2, 4.4, 4.4);
    }
  }
  bCtx.fill();
  bCtx.restore();
  bCtx.lineWidth = 5;
  bCtx.strokeStyle = 'rgba(255,255,255,0.28)';
  bCtx.strokeText(numStr, 512, 608);

  const bundle: ProKitTextureBundle = {
    frontAlbedo: sharedPal.frontAlbedo,
    backAlbedo: wrapSrgb(bCanvas),
    sideAlbedo: sharedPal.sideAlbedo,
    shortsAlbedo: sharedPal.shortsAlbedo,
    sockAlbedo: sharedPal.sockAlbedo,
    frontNormal: sharedPal.frontNormal,
    backNormal: sharedPal.backNormal,
    shortsNormal,
    sockNormal,
    fabricNormal,
    roughnessMap,
    trimColor: new THREE.Color(pal.trimHex),
  };
  _kitBundleCache.set(cacheKey, bundle);
  return bundle;
}

// MODULE: src/upgrades/ui10/textures/cleatGlovePbrGen.ts
export interface ProCleatTextureBundle {
  upperAlbedo: THREE.CanvasTexture;
  upperNormal: THREE.DataTexture;
  soleAlbedo: THREE.CanvasTexture;
}

export interface ProGloveTextureBundle {
  palmAlbedo: THREE.CanvasTexture;
  backAlbedo: THREE.CanvasTexture;
  gloveNormal: THREE.DataTexture;
}

export interface FaceAndHairTextureBundle {
  faceAlbedo: THREE.CanvasTexture;
  hairAlbedo: THREE.CanvasTexture;
  skinMicroNormal: THREE.DataTexture;
  hairStrandNormal: THREE.DataTexture;
  skinHex: number;
  hairHex: number;
}

const _cleatCache = new Map<number, ProCleatTextureBundle>();
const _gloveCache = new Map<string, ProGloveTextureBundle>();
const _faceCache = new Map<string, FaceAndHairTextureBundle>();
const _hairAlbedoCache = new Map<number, THREE.CanvasTexture>();
let _skinMicroNormal: THREE.DataTexture | null = null;
let _hairStrandNormal: THREE.DataTexture | null = null;

export function getProCleatTexturesPBR(
  preset: BootColorwayPreset,
  maxAniso = 8
): ProCleatTextureBundle {
  const cached = _cleatCache.get(preset);
  if (cached) return cached;
  const cw = presetsJson.bootColorways[preset % presetsJson.bootColorways.length];
  const s = 1024;
  const hSize = 512;

  const uCanvas = document.createElement('canvas');
  uCanvas.width = s;
  uCanvas.height = s;
  const uCtx = uCanvas.getContext('2d')!;
  uCtx.scale(2, 2);
  const grad = uCtx.createLinearGradient(0, 0, 512, 512);
  grad.addColorStop(0, cw.upperHex);
  grad.addColorStop(0.65, cw.knitHex);
  grad.addColorStop(1, cw.upperHex);
  uCtx.fillStyle = grad;
  uCtx.fillRect(0, 0, 512, 512);

  uCtx.strokeStyle = 'rgba(0,0,0,0.16)';
  uCtx.lineWidth = 1.0;
  uCtx.beginPath();
  for (let y = 6; y < 512; y += 6) {
    uCtx.moveTo(0, y);
    uCtx.lineTo(512, y);
  }
  uCtx.stroke();

  const hCanvas = document.createElement('canvas');
  hCanvas.width = hSize;
  hCanvas.height = hSize;
  const hCtx = hCanvas.getContext('2d')!;
  hCtx.scale(2, 2);
  hCtx.fillStyle = '#808080';
  hCtx.fillRect(0, 0, 256, 256);

  uCtx.fillStyle = 'rgba(15,23,42,0.52)';
  uCtx.fillRect(0, 352, 512, 160);
  uCtx.strokeStyle = cw.accentHex;
  uCtx.lineWidth = 16;
  uCtx.beginPath();
  for (let i = 36; i < 512; i += 44) {
    uCtx.moveTo(i, 56);
    uCtx.quadraticCurveTo(i + 50, 256, i - 16, 456);
  }
  uCtx.stroke();

  uCtx.strokeStyle = 'rgba(255,255,255,0.36)';
  uCtx.lineCap = 'round';
  uCtx.lineWidth = 4.5;
  uCtx.beginPath();
  for (let ry = 20; ry < 164; ry += 11) {
    uCtx.moveTo(34, ry);
    uCtx.quadraticCurveTo(118, ry + 12, 190, ry - 5);
    uCtx.moveTo(322, ry - 5);
    uCtx.quadraticCurveTo(394, ry + 12, 478, ry);
  }
  uCtx.stroke();

  uCtx.fillStyle = 'rgba(15,23,42,0.64)';
  drawRoundRectPath(uCtx, 196, 44, 120, 236, 18);
  uCtx.fill();
  uCtx.strokeStyle = '#f8fafc';
  uCtx.lineWidth = 9;
  uCtx.beginPath();
  for (let ly = 70; ly <= 234; ly += 30) {
    uCtx.moveTo(210, ly); uCtx.lineTo(302, ly + 20);
    uCtx.moveTo(302, ly); uCtx.lineTo(210, ly + 20);
  }
  uCtx.stroke();
  uCtx.fillStyle = '#e2e8f0';
  uCtx.beginPath();
  for (let ly = 70; ly <= 234; ly += 30) {
    uCtx.moveTo(211.6, ly + 2);
    uCtx.arc(207, ly + 2, 4.6, 0, Math.PI * 2);
    uCtx.moveTo(309.6, ly + 2);
    uCtx.arc(305, ly + 2, 4.6, 0, Math.PI * 2);
  }
  uCtx.fill();

  hCtx.fillStyle = '#a4a4a4';
  hCtx.fillRect(0, 176, 256, 80);
  hCtx.strokeStyle = '#e2e2e2';
  hCtx.lineWidth = 3.8;
  hCtx.beginPath();
  for (let i = 10; i < 256; i += 9) {
    hCtx.moveTo(i, 12);
    hCtx.lineTo(i + 24, 244);
  }
  hCtx.stroke();

  hCtx.strokeStyle = '#ffffff';
  hCtx.lineCap = 'round';
  hCtx.lineWidth = 2.8;
  hCtx.beginPath();
  for (let ry = 10; ry < 84; ry += 5.5) {
    hCtx.moveTo(18, ry);
    hCtx.quadraticCurveTo(59, ry + 6, 95, ry - 2.5);
    hCtx.moveTo(161, ry - 2.5);
    hCtx.quadraticCurveTo(197, ry + 6, 238, ry);
  }
  for (let ly = 35; ly <= 117; ly += 15) {
    hCtx.moveTo(105, ly); hCtx.lineTo(151, ly + 10);
    hCtx.moveTo(151, ly); hCtx.lineTo(105, ly + 10);
  }
  hCtx.stroke();

  const soleCanvas = document.createElement('canvas');
  soleCanvas.width = hSize;
  soleCanvas.height = hSize;
  const sCtx = soleCanvas.getContext('2d')!;
  sCtx.scale(2, 2);
  sCtx.fillStyle = cw.soleHex;
  sCtx.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 4) {
    for (let x = 0; x < 256; x += 4) {
      const diag = ((x + y) >> 2) & 1;
      sCtx.fillStyle = diag ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.22)';
      sCtx.fillRect(x, y, 3, 2);
    }
  }
  sCtx.strokeStyle = cw.accentHex;
  sCtx.globalAlpha = 0.48;
  sCtx.lineWidth = 5;
  sCtx.beginPath();
  sCtx.moveTo(36, 20); sCtx.lineTo(128, 236); sCtx.lineTo(220, 20);
  sCtx.stroke();
  sCtx.globalAlpha = 1.0;

  const upperAlbedo = new THREE.CanvasTexture(uCanvas);
  upperAlbedo.colorSpace = THREE.SRGBColorSpace;
  upperAlbedo.anisotropy = Math.max(1, maxAniso);

  const soleAlbedo = new THREE.CanvasTexture(soleCanvas);
  soleAlbedo.colorSpace = THREE.SRGBColorSpace;
  soleAlbedo.anisotropy = Math.max(1, maxAniso);

  const bundle: ProCleatTextureBundle = {
    upperAlbedo,
    upperNormal: buildSobelNormalTextureFromHeight(hCtx, hSize, hSize, 3.45, 1, 1, maxAniso),
    soleAlbedo,
  };
  _cleatCache.set(preset, bundle);
  return bundle;
}

export function getProGloveTexturesPBR(team: TeamSide, maxAniso = 8): ProGloveTextureBundle {
  const key = team;
  const cached = _gloveCache.get(key);
  if (cached) return cached;
  const gc = team === TeamSide.HOME ? presetsJson.gloveColorways[0] : presetsJson.gloveColorways[1];

  const pCanvas = document.createElement('canvas');
  pCanvas.width = 512; pCanvas.height = 512;
  const pCtx = pCanvas.getContext('2d')!;
  pCtx.scale(4, 4);
  pCtx.fillStyle = gc.palmHex;
  pCtx.fillRect(0, 0, 128, 128);
  // Embossed pro contact-latex grip flex channels & wrist strap
  pCtx.strokeStyle = 'rgba(15,23,42,0.20)';
  pCtx.lineWidth = 1.8;
  for (let gy = 18; gy < 94; gy += 12) {
    pCtx.beginPath();
    pCtx.moveTo(12, gy); pCtx.quadraticCurveTo(64, gy + 5, 116, gy + 2);
    pCtx.stroke();
  }
  pCtx.fillStyle = gc.punchZoneHex;
  pCtx.fillRect(0, 100, 128, 28);

  const bCanvas = document.createElement('canvas');
  bCanvas.width = 512; bCanvas.height = 512;
  const bCtx = bCanvas.getContext('2d')!;
  bCtx.scale(2, 2);
  bCtx.fillStyle = gc.backhandHex;
  bCtx.fillRect(0, 0, 256, 256);
  bCtx.fillStyle = gc.punchZoneHex;
  bCtx.fillRect(20, 64, 216, 82);
  bCtx.strokeStyle = 'rgba(255,255,255,0.35)';
  bCtx.lineWidth = 3;
  for (let y = 74; y <= 136; y += 14) {
    bCtx.beginPath();
    bCtx.moveTo(28, y); bCtx.lineTo(228, y);
    bCtx.stroke();
  }
  bCtx.fillStyle = '#f8fafc';
  bCtx.fillRect(0, 200, 256, 44);
  bCtx.fillStyle = gc.punchZoneHex;
  bCtx.fillRect(156, 208, 72, 28);

  const hCanvas = document.createElement('canvas');
  hCanvas.width = 256; hCanvas.height = 256;
  const hCtx = hCanvas.getContext('2d')!;
  hCtx.fillStyle = '#808080';
  hCtx.fillRect(0, 0, 256, 256);
  hCtx.fillStyle = '#e4e4e4';
  for (let y = 68; y < 146; y += 12) {
    hCtx.fillRect(24, y, 208, 7);
  }
  hCtx.fillRect(0, 202, 256, 36);

  const palmAlbedo = new THREE.CanvasTexture(pCanvas);
  palmAlbedo.colorSpace = THREE.SRGBColorSpace;
  palmAlbedo.anisotropy = Math.max(1, maxAniso);
  const backAlbedo = new THREE.CanvasTexture(bCanvas);
  backAlbedo.colorSpace = THREE.SRGBColorSpace;
  backAlbedo.anisotropy = Math.max(1, maxAniso);

  const bundle: ProGloveTextureBundle = {
    palmAlbedo,
    backAlbedo,
    gloveNormal: buildSobelNormalTextureFromHeight(hCtx, 256, 256, 2.75, 1, 1, maxAniso),
  };
  _gloveCache.set(key, bundle);
  return bundle;
}

export function getUpgradedFaceAndHairTexturesPBR(
  player: PlayerState,
  maxAniso = 8
): FaceAndHairTextureBundle {
  const isHome = player.team === TeamSide.HOME;
  const tones = presetsJson.skinAndHairTones;
  const skinHex = tones.skinHex[(player.shirtNumber + (isHome ? 0 : 2)) % tones.skinHex.length];
  const hairHex = tones.hairHex[(player.index * 3 + (isHome ? 1 : 0)) % tones.hairHex.length];
  const beard = (player.shirtNumber + player.index) % 3;
  const key = `${skinHex}_${hairHex}_${beard}`;
  const cached = _faceCache.get(key);
  if (cached) return cached;

  if (!_skinMicroNormal || !_hairStrandNormal) {
    const smSize = 256;
    const sGray = new Uint8Array(smSize * smSize);
    sGray.fill(128);
    // Organic dermal micro-cell & fine pore relief (tiled 8x8 = 2048px effective density)
    let pSeed = 918273;
    const pRand = (): number => {
      pSeed = (pSeed * 16807) % 2147483647;
      return (pSeed - 1) / 2147483646;
    };
    for (let y = 2; y < smSize - 2; y += 3) {
      const r0 = y * smSize;
      const r1 = (y + 1) * smSize;
      for (let x = 2; x < smSize - 2; x += 3) {
        const jx = x + (pRand() > 0.5 ? 1 : 0);
        sGray[r0 + jx] = (94 + pRand() * 18) | 0;
        sGray[r1 + jx] = (138 + pRand() * 14) | 0;
      }
    }
    _skinMicroNormal = buildSobelNormalTextureFromHeightArray(sGray, smSize, smSize, 2.05, 8, 8, maxAniso);

    const hc = document.createElement('canvas');
    hc.width = smSize;
    hc.height = smSize;
    const hCtx = hc.getContext('2d')!;
    hCtx.fillStyle = '#808080';
    hCtx.fillRect(0, 0, smSize, smSize);
    let hSeed = 51423;
    const hRand = (): number => {
      hSeed = (hSeed * 16807) % 2147483647;
      return (hSeed - 1) / 2147483646;
    };
    hCtx.strokeStyle = 'rgba(182,182,182,0.55)';
    hCtx.lineWidth = 4.0;
    hCtx.beginPath();
    for (let x = -16; x < smSize + 16; x += 8) {
      const sway = (hRand() - 0.5) * 18;
      hCtx.moveTo(x, 0);
      hCtx.quadraticCurveTo(x + sway, smSize * 0.5, x + sway * 1.4, smSize);
    }
    hCtx.stroke();

    for (let pass = 0; pass < 2; pass++) {
      hCtx.strokeStyle = pass === 0 ? '#eaeaea' : '#4a4a4a';
      hCtx.lineWidth = 1.4;
      hCtx.beginPath();
      for (let x = pass * 3; x < smSize; x += 6) {
        const fineSway = (hRand() - 0.5) * 12;
        hCtx.moveTo(x, 0);
        hCtx.quadraticCurveTo(x + fineSway, smSize * 0.5, x + fineSway * 1.3, smSize);
      }
      hCtx.stroke();
    }
    _hairStrandNormal = buildSobelNormalTextureFromHeight(hCtx, smSize, smSize, 3.25, 5, 5, maxAniso);
  }

  let hairAlbedo = _hairAlbedoCache.get(hairHex);
  if (!hairAlbedo) {
    const hAlbCanvas = document.createElement('canvas');
    hAlbCanvas.width = 1024;
    hAlbCanvas.height = 1024;
    const haCtx = hAlbCanvas.getContext('2d')!;
    haCtx.scale(2, 2);
    const hBase = new THREE.Color(hairHex);
    const hRoot = hBase.clone().multiplyScalar(0.58);
    const hTip = hBase.clone().multiplyScalar(1.28).offsetHSL(0, 0.04, 0.025);
    const hGrad = haCtx.createLinearGradient(0, 0, 0, 512);
    hGrad.addColorStop(0, `#${hTip.getHexString()}`);
    hGrad.addColorStop(0.50, `#${hBase.getHexString()}`);
    hGrad.addColorStop(1, `#${hRoot.getHexString()}`);
    haCtx.fillStyle = hGrad;
    haCtx.fillRect(0, 0, 512, 512);
    let hs = 7731 + (hairHex & 0xffff);
    const hr = (): number => {
      hs = (hs * 16807) % 2147483647;
      return (hs - 1) / 2147483646;
    };
    for (let pass = 0; pass < 3; pass++) {
      haCtx.strokeStyle =
        pass === 0
          ? `#${hTip.clone().multiplyScalar(1.25).getHexString()}`
          : pass === 1
            ? 'rgba(0,0,0,0.38)'
            : 'rgba(255,245,228,0.11)';
      haCtx.lineWidth = pass === 2 ? 1.2 : 2.2;
      haCtx.beginPath();
      for (let i = 0; i < 320; i++) {
        const sx = hr() * 512;
        const drift = (hr() - 0.5) * 28;
        haCtx.moveTo(sx, 0);
        haCtx.quadraticCurveTo(sx + drift * 0.5, 256, sx + drift, 512);
      }
      haCtx.stroke();
    }
    hairAlbedo = new THREE.CanvasTexture(hAlbCanvas);
    hairAlbedo.colorSpace = THREE.SRGBColorSpace;
    hairAlbedo.wrapS = THREE.RepeatWrapping;
    hairAlbedo.wrapT = THREE.RepeatWrapping;
    hairAlbedo.repeat.set(3, 2);
    hairAlbedo.anisotropy = Math.max(1, maxAniso);
    _hairAlbedoCache.set(hairHex, hairAlbedo);
  }

  // Sculpted 1024x1024 HD athlete face & cranial skin albedo
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(4, 4);
  const baseCol = new THREE.Color(skinHex);
  const hairCol = new THREE.Color(hairHex);
  const shadeCol = baseCol.clone().multiplyScalar(0.79);
  const highlightCol = baseCol.clone().lerp(new THREE.Color(0xfff3eb), 0.18);
  const warmCol = baseCol.clone().lerp(new THREE.Color(0xd96b4c), 0.19);
  ctx.fillStyle = `#${baseCol.getHexString()}`;
  ctx.fillRect(0, 0, 256, 256);

  // Sculpted forehead, zygomatic cheekbone arch, jawline & temple contour
  const faceGrad = ctx.createRadialGradient(128, 120, 14, 128, 134, 102);
  faceGrad.addColorStop(0, `#${highlightCol.getHexString()}`);
  faceGrad.addColorStop(0.58, `#${baseCol.getHexString()}`);
  faceGrad.addColorStop(1, `#${shadeCol.getHexString()}`);
  ctx.globalAlpha = 0.55;
  ctx.fillStyle = faceGrad;
  ctx.fillRect(0, 0, 256, 256);
  ctx.globalAlpha = 1.0;

  // Subsurface vascular cheek/nose/ear warmth + cheekbone highlights
  ctx.fillStyle = `#${warmCol.getHexString()}`;
  ctx.globalAlpha = 0.25;
  ctx.beginPath();
  ctx.ellipse(103, 136, 14, 8.5, -0.22, 0, Math.PI * 2);
  ctx.ellipse(153, 136, 14, 8.5, 0.22, 0, Math.PI * 2);
  ctx.ellipse(128, 134, 7, 11, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = `#${highlightCol.getHexString()}`;
  ctx.globalAlpha = 0.22;
  ctx.beginPath();
  ctx.ellipse(128, 96, 24, 9, 0, 0, Math.PI * 2);
  ctx.ellipse(128, 128, 3.2, 11, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1.0;

  // Sculpted nose wings, nostrils & subtle nasolabial folds
  ctx.fillStyle = `#${shadeCol.getHexString()}`;
  ctx.globalAlpha = 0.44;
  ctx.beginPath();
  ctx.ellipse(128, 139, 6.4, 9.2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = `#${shadeCol.getHexString()}`;
  ctx.lineWidth = 1.6;
  ctx.globalAlpha = 0.28;
  ctx.beginPath();
  ctx.moveTo(118, 139); ctx.quadraticCurveTo(113, 149, 115, 158);
  ctx.moveTo(138, 139); ctx.quadraticCurveTo(143, 149, 141, 158);
  ctx.stroke();
  ctx.globalAlpha = 1.0;
  ctx.fillStyle = 'rgba(28, 16, 12, 0.42)';
  ctx.beginPath();
  ctx.ellipse(124.4, 143, 2.2, 1.4, -0.2, 0, Math.PI * 2);
  ctx.ellipse(131.6, 143, 2.2, 1.4, 0.2, 0, Math.PI * 2);
  ctx.fill();

  // Natural barbered temple/sideburn & beard follicle texture
  if (beard > 0) {
    ctx.fillStyle = `#${hairCol.getHexString()}`;
    ctx.globalAlpha = beard === 1 ? 0.24 : 0.54;
    ctx.beginPath();
    ctx.ellipse(128, 168, 33, 29, 0, 0.08, Math.PI - 0.08);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(128, 152, 14.5, 3.8, 0, 0, Math.PI * 2);
    ctx.fill();
    // Crisp follicle micro-stippling along jawline & upper lip
    ctx.globalAlpha = beard === 1 ? 0.22 : 0.38;
    for (let a = 0.15; a < Math.PI - 0.15; a += 0.09) {
      for (let r = 18; r <= 31; r += 3.5) {
        ctx.fillRect(128 + Math.cos(a) * r, 164 + Math.sin(a) * (r * 0.88), 1.1, 1.1);
      }
    }
    ctx.globalAlpha = 1.0;
  }

  const irisPalette = ['#2c1d14', '#3d2f22', '#264239', '#243a52'];
  const irisHex = irisPalette[(player.shirtNumber + player.index) % irisPalette.length];

  for (const side of [-1, 1]) {
    const ex = 128 + side * 15.2;
    ctx.fillStyle = `#${shadeCol.getHexString()}`;
    ctx.globalAlpha = 0.36;
    ctx.beginPath();
    ctx.ellipse(ex, 117, 10.2, 6.6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1.0;

    // Layered natural hair-stroke eyebrows
    ctx.strokeStyle = `#${hairCol.getHexString()}`;
    ctx.lineWidth = 4.0;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(ex - side * 8.8, 109.6);
    ctx.quadraticCurveTo(ex - side * 1.2, 104.8, ex + side * 8.6, 108.4);
    ctx.stroke();

    // Sclera with subtle ocular edge shading, upper crease, detailed iris, pupil & dual catchlight
    ctx.fillStyle = '#f4f6f9';
    ctx.beginPath();
    ctx.ellipse(ex, 117, 6.4, 3.8, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = irisHex;
    ctx.beginPath();
    ctx.arc(ex, 117, 3.25, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.arc(ex, 117, 2.2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#0d0907';
    ctx.beginPath();
    ctx.arc(ex, 117, 1.55, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#1a120e';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(ex, 118.3, 5.9, Math.PI * 1.14, Math.PI * 1.86);
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(ex - 1.15, 115.75, 1.05, 0, Math.PI * 2);
    ctx.arc(ex + 1.0, 118.0, 0.45, 0, Math.PI * 2);
    ctx.fill();
  }

  const lipUpper = baseCol.clone().lerp(new THREE.Color(0x8e3c35), 0.42);
  const lipLower = baseCol.clone().lerp(new THREE.Color(0xad4e45), 0.36);
  ctx.fillStyle = `#${lipLower.getHexString()}`;
  ctx.beginPath();
  ctx.ellipse(128, 160.2, 10.2, 3.2, 0, 0, Math.PI);
  ctx.fill();
  ctx.fillStyle = `#${lipUpper.getHexString()}`;
  ctx.beginPath();
  ctx.ellipse(128, 158.8, 10.6, 2.8, 0, Math.PI, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(42, 16, 14, 0.38)';
  ctx.lineWidth = 1.15;
  ctx.beginPath();
  ctx.moveTo(118.2, 159.2);
  ctx.quadraticCurveTo(128, 159.9, 137.8, 159.2);
  ctx.stroke();

  const faceAlbedo = new THREE.CanvasTexture(canvas);
  faceAlbedo.colorSpace = THREE.SRGBColorSpace;
  faceAlbedo.anisotropy = Math.max(1, maxAniso);

  const bundle: FaceAndHairTextureBundle = {
    faceAlbedo,
    hairAlbedo,
    skinMicroNormal: _skinMicroNormal!,
    hairStrandNormal: _hairStrandNormal!,
    skinHex,
    hairHex,
  };
  _faceCache.set(key, bundle);
  return bundle;
}

// MODULE: src/upgrades/ui10/textures/athleteWearShader.ts
export function applyUpgradedAthleteWearShader(
  mat: THREE.MeshStandardMaterial,
  wearUniforms: ExtendedAthleteWearUniforms,
  partKind: 'kit' | 'shorts' | 'skin'
): void {
  mat.customProgramCacheKey = () =>
    `ui10-4d-v3-${partKind}-m${Boolean(mat.map)}-n${Boolean(mat.normalMap)}-r${Boolean(mat.roughnessMap)}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = wearUniforms.uTime;
    shader.uniforms.uSpeed = wearUniforms.uSpeed;
    shader.uniforms.uSweat = wearUniforms.uSweat;
    shader.uniforms.uMud = wearUniforms.uMud;
    shader.uniforms.uMudSplashSeed = wearUniforms.uMudSplashSeed;
    shader.uniforms.uMuscleTension = wearUniforms.uMuscleTension;
    shader.uniforms.uRainWetness = wearUniforms.uRainWetness;

    shader.vertexShader =
      'uniform float uTime;\nuniform float uSpeed;\nuniform float uMuscleTension;\nvarying vec3 vUi10LocalPos;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vUi10LocalPos = position;
        ${
          partKind === 'kit'
            ? `float spdClamped = min(uSpeed, 13.0);
               float aeroFreq = 8.4 + spdClamped * 2.65;
               float waveA = sin(uTime * aeroFreq + position.y * 18.0 + position.z * 10.5);
               float waveB = cos(uTime * (aeroFreq * 1.38) - position.y * 25.0 + position.x * 13.0);
               float waveC = sin(uTime * (aeroFreq * 1.92) + (position.x + position.z) * 29.0);
               float hemMask = clamp(1.0 - position.y * 1.95, 0.16, 1.0);
               float flutter = (waveA * 0.54 + waveB * 0.30 + waveC * 0.16) * (0.0020 + spdClamped * 0.00062) * hemMask;
               float chestPump = sin(uTime * (2.6 + spdClamped * 0.35)) * 0.0012 * clamp(position.y * 2.4, 0.0, 1.0);
               transformed += normal * (flutter + chestPump + uMuscleTension * 0.0026 * clamp(position.y * 2.7, 0.0, 1.0));`
            : partKind === 'shorts'
              ? `float spdClamped = min(uSpeed, 13.0);
                 float cuffMask = clamp(-position.y * 4.6 + 0.38, 0.0, 1.0);
                 float shWaveA = sin(uTime * (9.0 + spdClamped * 2.65) + position.z * 17.5 - position.x * 13.0);
                 float shWaveB = cos(uTime * (12.4 + spdClamped * 3.1) - position.y * 28.0 + position.x * 19.0);
                 transformed += normal * ((shWaveA * 0.68 + shWaveB * 0.32) * (0.0016 + spdClamped * 0.00052) * cuffMask);`
              : `float flexMask = smoothstep(0.015, 0.13, abs(position.y));
                 float tendonPulse = uMuscleTension * (0.0029 + 0.0006 * sin(position.y * 34.0));
                 transformed += normal * (tendonPulse * flexMask);`
        }`
      );

    shader.fragmentShader =
      'uniform float uTime;\nuniform float uSpeed;\nuniform float uSweat;\nuniform float uMud;\nuniform float uMudSplashSeed;\nuniform float uMuscleTension;\nuniform float uRainWetness;\nvarying vec3 vUi10LocalPos;\n' +
      'float ui10SplashHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }\n' +
      shader.fragmentShader
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          float wetFactor = clamp(uSweat * 0.82 + uRainWetness * 0.58 + uMuscleTension * 0.15, 0.0, 1.0);
          roughnessFactor = mix(roughnessFactor, ${partKind === 'skin' ? '0.21' : '0.33'}, wetFactor);`
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          ${
            partKind === 'skin'
              ? `// 4D Muscle-Flex Striation, Gastrocnemius/Quad Tendon Definition & Micro-Relief under Sprint/Strike Effort
                 if (uMuscleTension > 0.015) {
                   float striation = sin(vUi10LocalPos.y * 56.0 + vUi10LocalPos.z * 40.0) * cos(vUi10LocalPos.x * 48.0 - vUi10LocalPos.y * 30.0);
                   float tendonRidge = sin(vUi10LocalPos.x * 26.0) * smoothstep(0.02, 0.16, abs(vUi10LocalPos.y));
                   vec3 flexPerturb = vec3(striation * 0.8 + tendonRidge * 0.45, striation * 0.5, -striation * 0.85) * (uMuscleTension * 0.105);
                   vec3 nextN = normal + flexPerturb;
                   normal = dot(nextN, nextN) > 1e-6 ? normalize(nextN) : normal;
                 }`
              : `// 4D Dynamic Aerodynamic & Joint/Torso-Twist Fabric Tension Wrinkles
                 float foldActivity = clamp(uMuscleTension * 0.82 + min(uSpeed, 11.0) * 0.052, 0.08, 1.0);
                 float diagCrease = sin(vUi10LocalPos.y * 38.0 + vUi10LocalPos.z * 28.0 - uTime * (3.4 + min(uSpeed, 11.0) * 0.95));
                 float crossCrease = cos(vUi10LocalPos.y * 58.0 - vUi10LocalPos.x * 34.0 + uTime * 2.6);
                 float microWeave = sin((vUi10LocalPos.x + vUi10LocalPos.y) * 120.0) * 0.22;
                 vec3 wrinklePerturb = vec3(diagCrease * 0.68 + crossCrease * 0.32, diagCrease * 0.52 + microWeave, crossCrease * 0.62) * (foldActivity * 0.115);
                 vec3 nextN = normal + wrinklePerturb;
                 normal = dot(nextN, nextN) > 1e-6 ? normalize(nextN) : normal;`
          }`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          vec3 sCol = pow(clamp(diffuseColor.rgb, vec3(1e-4), vec3(4.0)), vec3(1.0 / 2.2));
          sCol = clamp(mix(sCol, sCol * sCol * (3.0 - 2.0 * sCol), 0.20), vec3(1e-4), vec3(1.0));
          diffuseColor.rgb = pow(sCol, vec3(2.2));
          ${
            partKind === 'skin'
              ? `// Warm dermal subsurface blood-flow & exertion sheen
                 diffuseColor.rgb += vec3(0.028, 0.008, 0.005) * clamp(0.35 + uMuscleTension * 0.65, 0.0, 1.0);`
              : `// Subtle grazing-angle technical fabric micro-sheen lift
                 float kitCreaseContrast = 1.0 + sin(vUi10LocalPos.y * 28.0 + vUi10LocalPos.z * 18.0) * (0.025 * clamp(uMuscleTension + min(uSpeed, 10.0) * 0.04, 0.1, 1.0));
                 diffuseColor.rgb *= kitCreaseContrast;`
          }`
        );
  };
}

// MODULE: src/upgrades/ui10/textures/matchBallPbrTextures.ts
export interface MatchBallShaderUniforms {
  uSpinRimIntensity: { value: number };
  uSpinRimColor: { value: THREE.Color };
  uBallAlt?: { value: number };
}

export interface ProMatchBallPbrSuite {
  material: THREE.MeshPhysicalMaterial;
  albedo: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  normalMap: THREE.DataTexture;
  uniforms: MatchBallShaderUniforms;
  dispose: () => void;
}

const _BALL_SIN_LUT_SIZE = 4096;
const _BALL_SIN_LUT_MASK = _BALL_SIN_LUT_SIZE - 1;
const _BALL_RAD_TO_LUT = _BALL_SIN_LUT_SIZE / (Math.PI * 2.0);
let _ballSinLut: Float32Array | null = null;
function ensureBallSinLut(): Float32Array {
  if (_ballSinLut) return _ballSinLut;
  const lut = new Float32Array(_BALL_SIN_LUT_SIZE);
  for (let i = 0; i < _BALL_SIN_LUT_SIZE; i++) {
    lut[i] = Math.sin((i / _BALL_SIN_LUT_SIZE) * Math.PI * 2.0);
  }
  _ballSinLut = lut;
  return lut;
}

interface SharedMatchBallMaps {
  albedo: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  normalMap: THREE.DataTexture;
}
let _sharedMatchBallMaps: SharedMatchBallMaps | null = null;

function ensureSharedMatchBallMaps(maxAniso: number): SharedMatchBallMaps {
  if (_sharedMatchBallMaps) {
    const aniso = Math.max(1, maxAniso);
    if (_sharedMatchBallMaps.albedo.anisotropy < aniso) {
      _sharedMatchBallMaps.albedo.anisotropy = aniso;
      _sharedMatchBallMaps.roughnessMap.anisotropy = aniso;
      _sharedMatchBallMaps.normalMap.anisotropy = aniso;
    }
    return _sharedMatchBallMaps;
  }
  const sinLut = ensureBallSinLut();
  // True 3D unit-sphere 32-panel sculpted tournament match ball (12 pentagons + 20 hexagons)
  // Ultra-HD 2048x1024 equirectangular spherical bake with 8-octant panel acceleration (zero pole pinching!)
  const rw = 2048;
  const rh = 1024;

  // Build exact 32 truncated-icosahedron panel centers on the unit sphere (12 pentagons + 20 hexagons)
  const phi = (1 + Math.sqrt(5)) * 0.5;
  const rawPent: [number, number, number][] = [
    [0, 1, phi], [0, -1, phi], [0, 1, -phi], [0, -1, -phi],
    [1, phi, 0], [-1, phi, 0], [1, -phi, 0], [-1, -phi, 0],
    [phi, 0, 1], [-phi, 0, 1], [phi, 0, -1], [-phi, 0, -1],
  ];
  const pentCenters = new Float32Array(12 * 3);
  for (let i = 0; i < 12; i++) {
    const [x, y, z] = rawPent[i];
    const inv = 1 / Math.hypot(x, y, z);
    pentCenters[i * 3] = x * inv;
    pentCenters[i * 3 + 1] = y * inv;
    pentCenters[i * 3 + 2] = z * inv;
  }

  // Find the 20 equilateral triangular faces of the icosahedron -> hexagon centers
  const hexList: [number, number, number][] = [];
  for (let a = 0; a < 12; a++) {
    const ax = pentCenters[a * 3], ay = pentCenters[a * 3 + 1], az = pentCenters[a * 3 + 2];
    for (let b = a + 1; b < 12; b++) {
      const bx = pentCenters[b * 3], by = pentCenters[b * 3 + 1], bz = pentCenters[b * 3 + 2];
      const dab = ax * bx + ay * by + az * bz;
      if (dab < 0.38 || dab > 0.52) continue;
      for (let c = b + 1; c < 12; c++) {
        const cx = pentCenters[c * 3], cy = pentCenters[c * 3 + 1], cz = pentCenters[c * 3 + 2];
        const dac = ax * cx + ay * cy + az * cz;
        const dbc = bx * cx + by * cy + bz * cz;
        if (dac < 0.38 || dac > 0.52 || dbc < 0.38 || dbc > 0.52) continue;
        const mx = ax + bx + cx;
        const my = ay + by + cy;
        const mz = az + bz + cz;
        const inv = 1 / Math.hypot(mx, my, mz);
        hexList.push([mx * inv, my * inv, mz * inv]);
      }
    }
  }
  const totalPanels = 12 + hexList.length; // 32 panels
  const panelCenters = new Float32Array(totalPanels * 3);
  const panelIsPent = new Uint8Array(totalPanels);
  for (let i = 0; i < 12; i++) {
    panelCenters[i * 3] = pentCenters[i * 3];
    panelCenters[i * 3 + 1] = pentCenters[i * 3 + 1];
    panelCenters[i * 3 + 2] = pentCenters[i * 3 + 2];
    panelIsPent[i] = 1;
  }
  for (let i = 0; i < hexList.length; i++) {
    const off = (12 + i) * 3;
    panelCenters[off] = hexList[i][0];
    panelCenters[off + 1] = hexList[i][1];
    panelCenters[off + 2] = hexList[i][2];
    panelIsPent[12 + i] = 0;
  }

  // Precompute 8 octant candidate lists -> 3x fewer dot products!
  const octantPanels: Uint8Array[] = [];
  for (let oct = 0; oct < 8; oct++) {
    const sxSign = oct & 1 ? 1 : -1;
    const sySign = oct & 2 ? 1 : -1;
    const szSign = oct & 4 ? 1 : -1;
    const list: number[] = [];
    for (let p = 0; p < totalPanels; p++) {
      const po = p * 3;
      if (
        panelCenters[po] * sxSign > -0.62 &&
        panelCenters[po + 1] * sySign > -0.62 &&
        panelCenters[po + 2] * szSign > -0.62
      ) {
        list.push(p);
      }
    }
    octantPanels.push(new Uint8Array(list));
  }

  const cCanvas = document.createElement('canvas');
  cCanvas.width = rw;
  cCanvas.height = rh;
  const ctx = cCanvas.getContext('2d')!;
  const cImg = ctx.createImageData(rw, rh);
  const cBuf = cImg.data;

  const rCanvas = document.createElement('canvas');
  rCanvas.width = rw;
  rCanvas.height = rh;
  const rCtx = rCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(rw, rh);
  const rBuf = rImg.data;

  const hGray = new Uint8Array(rw * rh);

  const cosLon = new Float32Array(rw);
  const sinLon = new Float32Array(rw);
  for (let x = 0; x < rw; x++) {
    const lon = ((x + 0.5) / rw) * Math.PI * 2.0;
    cosLon[x] = Math.cos(lon);
    sinLon[x] = Math.sin(lon);
  }

  for (let y = 0; y < rh; y++) {
    const lat = ((y + 0.5) / rh) * Math.PI;
    const sinLat = Math.sin(lat);
    const sy = Math.cos(lat);
    const yBit = sy >= 0 ? 2 : 0;
    const rowOff = y * rw;

    for (let x = 0; x < rw; x++) {
      const sx = sinLat * cosLon[x];
      const sz = sinLat * sinLon[x];
      const cands = octantPanels[(sx >= 0 ? 1 : 0) | yBit | (sz >= 0 ? 4 : 0)];

      let bestScore = -2.0;
      let secondScore = -2.0;
      let bestIdx = 0;
      for (let ci = 0; ci < cands.length; ci++) {
        const p = cands[ci];
        const po = p * 3;
        const dot = sx * panelCenters[po] + sy * panelCenters[po + 1] + sz * panelCenters[po + 2];
        const sc = panelIsPent[p] === 1 ? dot - 0.0115 : dot;
        if (sc > bestScore) {
          secondScore = bestScore;
          bestScore = sc;
          bestIdx = p;
        } else if (sc > secondScore) {
          secondScore = sc;
        }
      }

      const isPent = panelIsPent[bestIdx] === 1;
      const edgeGap = bestScore - secondScore;
      const pOx = panelCenters[bestIdx * 3];
      const pOy = panelCenters[bestIdx * 3 + 1];
      const pOz = panelCenters[bestIdx * 3 + 2];
      const centerDot = sx * pOx + sy * pOy + sz * pOz;
      const radialFromCenter = Math.sqrt(Math.max(0, 1.0 - centerDot * centerDot));

      const seamWidth = 0.0148;
      const bevelWidth = 0.041;
      let seamMask = 0.0;
      let pillowH = 1.0;
      if (edgeGap < seamWidth) {
        const t = edgeGap / seamWidth;
        seamMask = 1.0 - t * t;
        pillowH = 0.005 + 0.28 * t * t;
      } else if (edgeGap < bevelWidth) {
        const t = (edgeGap - seamWidth) / (bevelWidth - seamWidth);
        const smoothT = t * t * (3.0 - 2.0 * t);
        pillowH = 0.32 + 0.58 * smoothT;
      } else {
        const crown01 = Math.max(0, 1.0 - radialFromCenter * 2.05);
        pillowH = 0.90 + 0.10 * crown01;
      }

      // Dual-scale Ultra-HD 3D spherical micro-dimpled polyurethane grip grain + fine aero-speed ribs + thermal seam stitch beads
      const dFreq = 132.0;
      const g1 =
        sinLut[((sx * dFreq + sy * 23.0) * _BALL_RAD_TO_LUT) & _BALL_SIN_LUT_MASK] *
        sinLut[(((sz * dFreq - sx * 19.0) * _BALL_RAD_TO_LUT) + 1024) & _BALL_SIN_LUT_MASK];
      const g2 =
        sinLut[((sy * dFreq * 1.08 + sz * 27.0) * _BALL_RAD_TO_LUT) & _BALL_SIN_LUT_MASK] *
        sinLut[(((sx * dFreq * 0.95 + sy * 15.0) * _BALL_RAD_TO_LUT) + 1024) & _BALL_SIN_LUT_MASK];
      const dimpleRaw = (g1 + g2) * 0.5;
      const dimplePit = dimpleRaw > 0.20 ? -((dimpleRaw - 0.20) / 0.80) : dimpleRaw * 0.28;
      const microAeroRib =
        sinLut[(((sx * pOz - sz * pOx) * 296.0 + radialFromCenter * 116.0) * _BALL_RAD_TO_LUT) & _BALL_SIN_LUT_MASK] *
        0.036;
      const seamWeldBead =
        edgeGap >= seamWidth * 0.72 && edgeGap <= seamWidth * 1.24
          ? sinLut[((sx * 190.0 + sy * 175.0 - sz * 185.0) * _BALL_RAD_TO_LUT) & _BALL_SIN_LUT_MASK] * 0.024
          : 0.0;
      const surfaceFade = Math.min(1.0, Math.max(0.0, (edgeGap - seamWidth * 0.62) / 0.011));

      // Crisp 3D aerodynamic tournament swoosh bands + fine inner filigree lines that showcase real-time spin & curve
      const waveCoordA =
        sinLut[((sx * 4.8 + sy * 3.6) * _BALL_RAD_TO_LUT) & _BALL_SIN_LUT_MASK] +
        sinLut[(((sz * 5.0 - sy * 3.1) * _BALL_RAD_TO_LUT) + 1024) & _BALL_SIN_LUT_MASK];
      const waveCoordB =
        sinLut[(((sx * 4.4 - sz * 4.2) * _BALL_RAD_TO_LUT) + 1024) & _BALL_SIN_LUT_MASK] +
        sinLut[((sy * 4.9 + sx * 2.7) * _BALL_RAD_TO_LUT) & _BALL_SIN_LUT_MASK];
      const absWaveA = waveCoordA < 0 ? -waveCoordA : waveCoordA;
      const absWaveB = waveCoordB < 0 ? -waveCoordB : waveCoordB;
      const ribBand = absWaveA < 0.235 ? 1.0 - absWaveA / 0.235 : 0.0;
      const accentWing = absWaveB < 0.195 ? 1.0 - absWaveB / 0.195 : 0.0;
      const subGroove = Math.abs(edgeGap - 0.024) < 0.0024 ? 1.0 : 0.0;

      // Tangent-plane 5-point star emblem + concentric championship micro-ring inside each pentagon
      let pentStarMask = 0.0;
      if (isPent && radialFromCenter < 0.172) {
        const refX = Math.abs(pOy) < 0.9 ? 0 : 1;
        const refY = Math.abs(pOy) < 0.9 ? 1 : 0;
        const refZ = 0;
        let t1x = refY * pOz - refZ * pOy;
        let t1y = refZ * pOx - refX * pOz;
        let t1z = refX * pOy - refY * pOx;
        const t1Inv = 1 / Math.max(1e-5, Math.sqrt(t1x * t1x + t1y * t1y + t1z * t1z));
        t1x *= t1Inv; t1y *= t1Inv; t1z *= t1Inv;
        const t2x = pOy * t1z - pOz * t1y;
        const t2y = pOz * t1x - pOx * t1z;
        const t2z = pOx * t1y - pOy * t1x;
        const locU = sx * t1x + sy * t1y + sz * t1z;
        const locV = sx * t2x + sy * t2y + sz * t2z;
        const ang = Math.atan2(locV, locU);
        const starR = 0.080 + 0.045 * Math.cos(ang * 5.0);
        if (radialFromCenter < starR) {
          pentStarMask = Math.min(1.0, (starR - radialFromCenter) / 0.011);
        } else if (Math.abs(radialFromCenter - 0.144) < 0.0065) {
          pentStarMask = 0.55;
        }
      }

      const hNorm =
        pillowH * 0.77 +
        seamWeldBead +
        (0.12 + dimplePit * 0.146 + microAeroRib - ribBand * 0.054 - subGroove * 0.078 + pentStarMask * 0.070) *
          surfaceFade;
      const hVal = Math.max(3, Math.min(253, (hNorm * 255 + 0.5) | 0));

      let r = 0;
      let g = 0;
      let b = 0;
      let roughVal = 40;

      const edgeAo = 0.64 + 0.36 * Math.min(1.0, Math.max(0.0, (edgeGap - seamWidth) / 0.048));
      const crownLift = 1.0 + Math.max(0, 0.12 - radialFromCenter * 0.28);

      if (isPent) {
        const carbonWeave =
          0.90 +
          0.10 *
            (sinLut[(((sx - sz) * 196.0) * _BALL_RAD_TO_LUT) & _BALL_SIN_LUT_MASK] *
              sinLut[((((sy + sx) * 196.0) * _BALL_RAD_TO_LUT) + 1024) & _BALL_SIN_LUT_MASK] *
              0.5 +
              0.5);
        const isChampagneBorder = edgeGap >= 0.0155 && edgeGap <= 0.0265;
        const isRubyMicroRing = edgeGap >= 0.0365 && edgeGap <= 0.0445;
        if (pentStarMask > 0.35) {
          // Bright metallic silver-red star centerpiece for clear spin read
          const starGloss = 0.94 + 0.06 * pentStarMask;
          r = 255 * edgeAo * starGloss;
          g = 232 * edgeAo * starGloss;
          b = 228 * edgeAo * starGloss;
          roughVal = 12;
        } else if (isChampagneBorder) {
          r = 255 * edgeAo;
          g = 198 * edgeAo;
          b = 186 * edgeAo;
          roughVal = 14;
        } else if (isRubyMicroRing) {
          r = 255 * edgeAo;
          g = 72 * edgeAo;
          b = 84 * edgeAo;
          roughVal = 15;
        } else {
          // Deep glossy ruby-crimson metallic pentagon so entire ball stays vivid shiny red while keeping clear spin markers
          r = 186 * carbonWeave * edgeAo;
          g = 8 * carbonWeave * edgeAo;
          b = 16 * carbonWeave * edgeAo;
          roughVal = Math.round(14 + (1.0 - carbonWeave) * 10 + (dimplePit < 0 ? 6 : 0));
        }
      } else {
        // Super shiny Ferrari-candy red match ball hexagons with sleek darker-ruby spin chevrons
        const isDeepRubyChevron = ribBand > 0.28 && edgeGap > 0.0175 && bestIdx % 2 === 0;
        const isScarletChevron = accentWing > 0.32 && edgeGap > 0.0205 && bestIdx % 2 === 1;
        const isPearlRedTrim =
          (ribBand > 0.14 && ribBand <= 0.28 && edgeGap > 0.0175 && bestIdx % 2 === 0) ||
          (accentWing > 0.17 && accentWing <= 0.32 && edgeGap > 0.0205 && bestIdx % 2 === 1) ||
          (edgeGap >= 0.0148 && edgeGap <= 0.0195 && bestIdx % 4 === 0);
        const isFineContour = edgeGap >= 0.0265 && edgeGap <= 0.0315;
        const dimpleShade = 1.0 + dimplePit * 0.075;
        if (isDeepRubyChevron) {
          r = 198 * edgeAo * dimpleShade;
          g = 8 * edgeAo * dimpleShade;
          b = 18 * edgeAo * dimpleShade;
          roughVal = 14;
        } else if (isScarletChevron) {
          r = 255 * edgeAo * dimpleShade;
          g = 46 * edgeAo * dimpleShade;
          b = 42 * edgeAo * dimpleShade;
          roughVal = 13;
        } else if (isPearlRedTrim) {
          r = 255 * edgeAo * dimpleShade;
          g = 218 * edgeAo * dimpleShade;
          b = 214 * edgeAo * dimpleShade;
          roughVal = 12;
        } else if (isFineContour) {
          r = 210 * edgeAo;
          g = 16 * edgeAo;
          b = 26 * edgeAo;
          roughVal = 20;
        } else {
          // Vivid luminous lacquered candy-red polyurethane panels
          r = Math.min(255, 250 * edgeAo * crownLift * dimpleShade);
          g = Math.min(34, 14 * edgeAo * crownLift * dimpleShade);
          b = Math.min(40, 22 * edgeAo * crownLift * dimpleShade);
          roughVal = Math.round(12 + (dimplePit < -0.15 ? 10 : 0) + (1.0 - edgeAo) * 14);
        }
      }

      if (seamMask > 0.01) {
        const seamKeep = 1.0 - seamMask * 0.72;
        r *= seamKeep;
        g *= seamKeep;
        b *= seamKeep;
        roughVal = Math.round(roughVal * (1.0 - seamMask) + 84 * seamMask);
      }

      const idx = (rowOff + x) << 2;
      cBuf[idx] = Math.max(0, Math.min(255, Math.round(r)));
      cBuf[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      cBuf[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      cBuf[idx + 3] = 255;

      const rv = Math.max(12, Math.min(210, roughVal));
      rBuf[idx] = rv;
      rBuf[idx + 1] = rv;
      rBuf[idx + 2] = rv;
      rBuf[idx + 3] = 255;

      hGray[rowOff + x] = hVal;
    }
  }

  ctx.putImageData(cImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const albedo = new THREE.CanvasTexture(cCanvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.ClampToEdgeWrapping;
  albedo.anisotropy = Math.max(1, maxAniso);

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.ClampToEdgeWrapping;
  roughnessMap.anisotropy = Math.max(1, maxAniso);

  const normalMap = buildSobelNormalTextureFromHeightArray(hGray, rw, rh, 6.85, 1, 1, maxAniso);
  normalMap.colorSpace = THREE.NoColorSpace;
  normalMap.wrapT = THREE.ClampToEdgeWrapping;

  _sharedMatchBallMaps = { albedo, roughnessMap, normalMap };
  return _sharedMatchBallMaps;
}

export function createProMatchBallMaterialsPBR(maxAniso = 8): ProMatchBallPbrSuite {
  const { albedo, roughnessMap, normalMap } = ensureSharedMatchBallMaps(maxAniso);

  const uBallAltUniform = { value: 0 };
  const uniforms: MatchBallShaderUniforms = {
    uSpinRimIntensity: { value: 0 },
    uSpinRimColor: { value: new THREE.Color(0xfacc15) },
    uBallAlt: uBallAltUniform,
  };

  const material = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: albedo,
    roughnessMap,
    normalMap,
    normalScale: new THREE.Vector2(1.45, 1.45),
    roughness: 0.78,
    metalness: 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.012,
    clearcoatNormalMap: normalMap,
    clearcoatNormalScale: new THREE.Vector2(0.55, 0.55),
    envMapIntensity: 3.45,
    ior: 1.66,
    reflectivity: 1.0,
  });
  material.customProgramCacheKey = () => 'ui10-pro-ball-3d-shiny-red-v15-2k';
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSpinRimIntensity = uniforms.uSpinRimIntensity;
    shader.uniforms.uSpinRimColor = uniforms.uSpinRimColor;
    shader.uniforms.uBallAlt = uBallAltUniform;
    shader.vertexShader =
      'varying vec3 vBallWorldNormal;\n' +
      shader.vertexShader.replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec3 rawBallWN = mat3(modelMatrix) * normal;
        vBallWorldNormal = dot(rawBallWN, rawBallWN) > 1e-6 ? normalize(rawBallWN) : vec3(0.0, 1.0, 0.0);`
      );
    shader.fragmentShader =
      'uniform float uSpinRimIntensity;\nuniform vec3 uSpinRimColor;\nuniform float uBallAlt;\nvarying vec3 vBallWorldNormal;\n' +
      shader.fragmentShader
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          // Vivid super-shiny candy red contrast curve
          vec3 bSrgb = pow(max(diffuseColor.rgb, vec3(1e-4)), vec3(1.0 / 2.2));
          vec3 bCurve = bSrgb * bSrgb * (3.0 - 2.0 * bSrgb);
          bSrgb = clamp(mix(bSrgb, bCurve, 0.24), vec3(0.018), vec3(1.0));
          diffuseColor.rgb = pow(bSrgb, vec3(2.2));`
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          // Crisp spherical gloss shading + gentle underside AO + bright glossy specular Fresnel rim
          vec3 bN = normalize(vNormal);
          vec3 bV = normalize(vViewPosition);
          float bNdotV = clamp(abs(dot(bN, bV)), 0.0, 1.0);
          float bLimbDark = mix(0.74, 1.06, smoothstep(0.04, 0.65, bNdotV));
          float grassProx = exp(-max(uBallAlt, 0.0) * 4.2);
          float downFacing = clamp(-vBallWorldNormal.y, 0.0, 1.0);
          float turfBaseAo = mix(1.0, 0.80, pow(downFacing, 1.45) * grassProx);
          diffuseColor.rgb *= bLimbDark * turfBaseAo;
          float grassBounceBand = smoothstep(0.05, 0.76, downFacing) * (1.0 - 0.52 * pow(downFacing, 2.4)) * grassProx;
          totalEmissiveRadiance += vec3(0.045, 0.11, 0.03) * (grassBounceBand * 0.16);
          float bFresnel = pow(1.0 - bNdotV, 3.2);
          totalEmissiveRadiance += vec3(1.0, 0.28, 0.28) * (bFresnel * 0.13) + uSpinRimColor * (bFresnel * uSpinRimIntensity);`
        );
  };

  return {
    material,
    albedo,
    roughnessMap,
    normalMap,
    uniforms,
    dispose() {
      material.dispose();
    },
  };
}

export function updateMatchBallSpinShaderUniforms(
  suite: ProMatchBallPbrSuite,
  _ballVis: Readonly<BallAerodynamicVisualState>
): void {
  // Ball laser / rim glow permanently disabled
  suite.uniforms.uSpinRimIntensity.value = 0;
}
