import * as THREE from 'three';
import {
  ChargeIndicatorState,
  PlayerAnimAction,
  PlayerRole,
  PlayerState,
  TeamSide,
  Vec3,
} from '../game/types';

export interface ArticulatedArm {
  claviclePivot: THREE.Group;
  shoulderPivot: THREE.Group;
  elbowPivot: THREE.Group;
  wristPivot: THREE.Group;
  fingersPivot: THREE.Group;
}

export interface ArticulatedLeg {
  hipPivot: THREE.Group;
  kneePivot: THREE.Group;
  anklePivot: THREE.Group;
  toePivot: THREE.Group;
}

export interface PlayerRig {
  root: THREE.Group;
  pelvisGroup: THREE.Group;
  waistPivot: THREE.Group;
  chestPivot: THREE.Group;
  neckPivot: THREE.Group;
  headPivot: THREE.Group;
  leftArm: ArticulatedArm;
  rightArm: ArticulatedArm;
  leftLeg: ArticulatedLeg;
  rightLeg: ArticulatedLeg;
  shadowPlane: THREE.Mesh;
  overheadArrow: THREE.Group;
  overheadPowerGroup: THREE.Group;
  overheadPowerFill: THREE.Mesh;
  overheadPowerMat: THREE.MeshBasicMaterial;
}

const kitBackTexCache = new Map<string, THREE.CanvasTexture>();
const kitFrontTexCache = new Map<string, THREE.CanvasTexture>();
const shortsTexCache = new Map<string, THREE.CanvasTexture>();
const sockTexCache = new Map<string, THREE.CanvasTexture>();
const faceTexCache = new Map<string, THREE.CanvasTexture>();
let sharedFabricBumpTex: THREE.CanvasTexture | null = null;
const _powerBarColor = new THREE.Color();

/** 256x256 Micro-knit breathable mesh weave + diagonal draped cloth tension folds bump map */
function getFabricWeaveBumpTexture(): THREE.CanvasTexture {
  if (sharedFabricBumpTex) return sharedFabricBumpTex;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);

  // Soft diagonal jersey tension folds & rib creases
  for (let i = 0; i < 14; i++) {
    const y0 = (i / 14) * size;
    const grad = ctx.createLinearGradient(0, y0, size, y0 + 42);
    grad.addColorStop(0, 'rgba(128,128,128,0)');
    grad.addColorStop(0.45, 'rgba(182,182,182,0.28)');
    grad.addColorStop(0.65, 'rgba(72,72,72,0.30)');
    grad.addColorStop(1, 'rgba(128,128,128,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, y0 - 16, size, 54);
  }

  // Fine breathable honeycomb interlock micro-pores
  for (let y = 0; y < size; y += 4) {
    for (let x = 0; x < size; x += 4) {
      const offset = (y / 4) % 2 === 0 ? 0 : 2;
      ctx.fillStyle = 'rgba(176,176,176,0.55)';
      ctx.fillRect((x + offset) % size, y, 2, 2);
      ctx.fillStyle = 'rgba(64,64,64,0.55)';
      ctx.fillRect((x + offset + 1) % size, (y + 1) % size, 1, 1);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  sharedFabricBumpTex = tex;
  return tex;
}

function getSurname(fullName: string): string {
  const parts = fullName.split(' ');
  return (parts[parts.length - 1] || fullName).toUpperCase();
}

function drawFabricDrapeCreases(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  // Subtle natural garment folds from shoulder blades & waist tuck
  const folds = [
    [w * 0.16, h * 0.18, w * 0.36, h * 0.56],
    [w * 0.84, h * 0.18, w * 0.64, h * 0.56],
    [w * 0.22, h * 0.68, w * 0.48, h * 0.88],
    [w * 0.78, h * 0.66, w * 0.52, h * 0.9],
  ];
  ctx.save();
  ctx.lineCap = 'round';
  for (const [x0, y0, x1, y1] of folds) {
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.16)';
    ctx.lineWidth = w * 0.028;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo((x0 + x1) * 0.5, (y0 + y1) * 0.5 + 12, x1, y1);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = w * 0.012;
    ctx.beginPath();
    ctx.moveTo(x0, y0 - 3);
    ctx.quadraticCurveTo((x0 + x1) * 0.5, (y0 + y1) * 0.5 + 8, x1, y1 - 3);
    ctx.stroke();
  }

  // Subtle upper-back / chest perspiration sheen
  const sweat = ctx.createRadialGradient(w * 0.5, h * 0.28, 8, w * 0.5, h * 0.3, w * 0.34);
  sweat.addColorStop(0, 'rgba(0, 0, 0, 0.15)');
  sweat.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = sweat;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

function getJerseyBackTexture(
  num: number,
  playerName: string,
  primaryHex: string,
  secondaryHex: string,
  trimHex: string
): THREE.CanvasTexture {
  const surname = getSurname(playerName);
  const key = `back512_${num}_${surname}_${primaryHex}_${trimHex}`;
  const cached = kitBackTexCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = primaryHex;
  ctx.fillRect(0, 0, 512, 512);

  // Breathable darker mesh flank panels
  ctx.fillStyle = secondaryHex;
  ctx.fillRect(0, 0, 46, 512);
  ctx.fillRect(466, 0, 46, 512);

  // Subtle jacquard vertical tonal stripes
  ctx.globalAlpha = 0.22;
  for (let x = 84; x < 430; x += 68) {
    ctx.fillRect(x, 0, 30, 512);
  }
  ctx.globalAlpha = 1.0;

  drawFabricDrapeCreases(ctx, 512, 512);

  // Tailored shoulder & hem piping + stitched seam lines
  ctx.fillStyle = trimHex;
  ctx.fillRect(0, 0, 512, 16);
  ctx.fillRect(0, 496, 512, 16);
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.setLineDash([6, 5]);
  ctx.lineWidth = 2;
  ctx.strokeRect(48, 20, 416, 472);
  ctx.setLineDash([]);

  // Arched/crisp Surname
  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 54px "Barlow Condensed", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 6;
  ctx.strokeStyle = 'rgba(6, 12, 15, 0.65)';
  ctx.strokeText(surname, 256, 94);
  ctx.fillText(surname, 256, 94);

  // Pro Broadcast Squad Number with double outline
  ctx.font = '700 262px "Barlow Condensed", sans-serif';
  ctx.lineWidth = 16;
  ctx.strokeStyle = 'rgba(6, 12, 15, 0.78)';
  ctx.strokeText(String(num), 256, 304);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(String(num), 256, 304);

  ctx.lineWidth = 3;
  ctx.strokeStyle = trimHex;
  ctx.strokeText(String(num), 256, 304);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  kitBackTexCache.set(key, tex);
  return tex;
}

function getJerseyFrontTexture(
  num: number,
  primaryHex: string,
  secondaryHex: string,
  trimHex: string
): THREE.CanvasTexture {
  const key = `front512_${num}_${primaryHex}_${trimHex}`;
  const cached = kitFrontTexCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = primaryHex;
  ctx.fillRect(0, 0, 512, 512);

  // Breathable mesh side inserts
  ctx.fillStyle = secondaryHex;
  ctx.fillRect(0, 0, 42, 512);
  ctx.fillRect(470, 0, 42, 512);

  // Engineered jacquard chest chevrons
  ctx.strokeStyle = secondaryHex;
  ctx.lineWidth = 38;
  ctx.globalAlpha = 0.34;
  for (let y = 135; y <= 355; y += 95) {
    ctx.beginPath();
    ctx.moveTo(40, y - 42);
    ctx.lineTo(256, y + 42);
    ctx.lineTo(472, y - 42);
    ctx.stroke();
  }
  ctx.globalAlpha = 1.0;

  drawFabricDrapeCreases(ctx, 512, 512);

  // Ribbed V-neck collar detail
  ctx.strokeStyle = trimHex;
  ctx.lineWidth = 18;
  ctx.beginPath();
  ctx.moveTo(172, 6);
  ctx.lineTo(256, 82);
  ctx.lineTo(340, 6);
  ctx.stroke();

  // Embroidered Club Shield Crest (left chest)
  ctx.fillStyle = '#071513';
  ctx.strokeStyle = trimHex;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(352, 108);
  ctx.lineTo(382, 118);
  ctx.lineTo(378, 158);
  ctx.lineTo(352, 174);
  ctx.lineTo(326, 158);
  ctx.lineTo(322, 118);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = trimHex;
  ctx.beginPath();
  ctx.arc(352, 140, 8, 0, Math.PI * 2);
  ctx.fill();

  // Front squad number (right chest)
  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 68px "Barlow Condensed", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(num), 158, 146);

  // Chest sponsor wordmark graphic
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.fillRect(132, 246, 248, 22);
  ctx.fillStyle = trimHex;
  ctx.fillRect(172, 278, 168, 9);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  kitFrontTexCache.set(key, tex);
  return tex;
}

function getShortsTexture(
  num: number,
  shortsHex: string,
  trimHex: string
): THREE.CanvasTexture {
  const key = `shorts256_${num}_${shortsHex}_${trimHex}`;
  const cached = shortsTexCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = shortsHex;
  ctx.fillRect(0, 0, 256, 256);

  drawFabricDrapeCreases(ctx, 256, 256);

  // Elastic waistband ribbing
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.fillRect(0, 0, 256, 26);

  // Side athletic stripes & bottom hem trim
  ctx.fillStyle = trimHex;
  ctx.fillRect(18, 0, 20, 256);
  ctx.fillRect(218, 0, 20, 256);
  ctx.fillRect(0, 234, 256, 14);

  // Thigh squad number
  ctx.fillStyle = '#f8fafc';
  ctx.font = '700 48px "Barlow Condensed", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(num), 178, 194);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  shortsTexCache.set(key, tex);
  return tex;
}

function getSockTexture(sockHex: string, trimHex: string): THREE.CanvasTexture {
  const key = `sock256_${sockHex}_${trimHex}`;
  const cached = sockTexCache.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = sockHex;
  ctx.fillRect(0, 0, 128, 256);

  // Turnover top cuff bands
  ctx.fillStyle = trimHex;
  ctx.fillRect(0, 10, 128, 22);
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 40, 128, 11);

  // Subtle shin-guard molded contour shading along anterior shin
  const guardGrad = ctx.createLinearGradient(28, 65, 100, 65);
  guardGrad.addColorStop(0, 'rgba(0,0,0,0.18)');
  guardGrad.addColorStop(0.5, 'rgba(255,255,255,0.14)');
  guardGrad.addColorStop(1, 'rgba(0,0,0,0.18)');
  ctx.fillStyle = guardGrad;
  ctx.fillRect(26, 68, 76, 112);

  // Compression ankle ribbing
  ctx.fillStyle = 'rgba(0,0,0,0.20)';
  for (let y = 172; y < 212; y += 9) {
    ctx.fillRect(0, y, 128, 4);
  }

  // Authentic white athletic ankle tape wrap above boot collar!
  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(0, 212, 128, 34);
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, 224);
  ctx.lineTo(128, 229);
  ctx.moveTo(0, 236);
  ctx.lineTo(128, 232);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  sockTexCache.set(key, tex);
  return tex;
}

/**
 * Generates a realistic 256x256 spherical head & facial texture mapped around +X (u = 0.5, v = 0.5):
 * - Skin tone shading, cheekbone highlights, jawline & temple contour
 * - Expressive eyes (sclera, dark iris, pupil, floodlight catchlight), eyebrows, nostril shadows & lips
 * - Distinct facial hair / stubble / goatee variants so players look human up close
 */
function getAthleteFaceTexture(
  skinColorHex: number,
  hairColorHex: number,
  beardVariant: number
): THREE.CanvasTexture {
  const key = `face_${skinColorHex.toString(16)}_${hairColorHex.toString(16)}_${beardVariant}`;
  const cached = faceTexCache.get(key);
  if (cached) return cached;

  const w = 256;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const baseCol = new THREE.Color(skinColorHex);
  const darkSkin = baseCol.clone().multiplyScalar(0.74);
  const lightSkin = baseCol.clone().lerp(new THREE.Color(0xffffff), 0.16);
  const hairCol = new THREE.Color(hairColorHex);

  ctx.fillStyle = `#${baseCol.getHexString()}`;
  ctx.fillRect(0, 0, w, h);

  // Forehead & cheekbone warm studio highlight centered at u=0.5 (x=128)
  const cheekGlow = ctx.createRadialGradient(128, 118, 6, 128, 124, 58);
  cheekGlow.addColorStop(0, `#${lightSkin.getHexString()}`);
  cheekGlow.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = cheekGlow;
  ctx.fillRect(64, 58, 128, 130);

  // Jawline & under-chin shadow
  const jawGrad = ctx.createLinearGradient(0, 152, 0, 235);
  jawGrad.addColorStop(0, 'rgba(0,0,0,0)');
  jawGrad.addColorStop(1, 'rgba(24, 12, 8, 0.34)');
  ctx.fillStyle = jawGrad;
  ctx.fillRect(0, 152, w, 104);

  // Optional athletic stubble / trimmed beard (centered around x=128, y=148..198)
  if (beardVariant === 1 || beardVariant === 2) {
    ctx.save();
    ctx.fillStyle = `#${hairCol.getHexString()}`;
    ctx.globalAlpha = beardVariant === 1 ? 0.24 : 0.56;
    ctx.beginPath();
    ctx.ellipse(128, 168, 31, 28, 0, 0.12, Math.PI - 0.12);
    ctx.fill();
    // Mustache arch
    ctx.beginPath();
    ctx.ellipse(128, 154, 15, 4.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Eyebrows (x = 112 and x = 144, y = 108)
  ctx.strokeStyle = `#${hairCol.getHexString()}`;
  ctx.lineWidth = 4.2;
  ctx.lineCap = 'round';
  for (const side of [-1, 1]) {
    const ex = 128 + side * 15;
    ctx.beginPath();
    ctx.moveTo(ex - side * 8, 109);
    ctx.quadraticCurveTo(ex, 105.5, ex + side * 8, 108.5);
    ctx.stroke();

    // Upper eyelid shadow & crisp sclera
    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.ellipse(ex, 117, 6.4, 3.8, 0, 0, Math.PI * 2);
    ctx.fill();

    // Iris + pupil
    ctx.fillStyle = '#291d16';
    ctx.beginPath();
    ctx.arc(ex, 117, 3.2, 0, Math.PI * 2);
    ctx.fill();

    // Crisp stadium floodlight eye catchlight
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(ex - 1.1, 115.8, 1.05, 0, Math.PI * 2);
    ctx.fill();

    // Upper lash line
    ctx.strokeStyle = 'rgba(20, 12, 10, 0.78)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(ex, 118.5, 6.6, Math.PI * 1.12, Math.PI * 1.88);
    ctx.stroke();
    ctx.strokeStyle = `#${hairCol.getHexString()}`;
    ctx.lineWidth = 4.2;
  }

  // Nose bridge shading & nostrils
  ctx.fillStyle = `#${darkSkin.getHexString()}`;
  ctx.globalAlpha = 0.45;
  ctx.beginPath();
  ctx.arc(124.2, 141, 2.2, 0, Math.PI * 2);
  ctx.arc(131.8, 141, 2.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1.0;

  // Sculpted upper & lower lips
  const lipCol = baseCol.clone().lerp(new THREE.Color(0x9f463e), 0.36);
  ctx.fillStyle = `#${lipCol.getHexString()}`;
  ctx.beginPath();
  ctx.ellipse(128, 159, 10.5, 3.8, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(35, 12, 10, 0.45)';
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.moveTo(118, 159);
  ctx.quadraticCurveTo(128, 160.2, 138, 159);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  faceTexCache.set(key, tex);
  return tex;
}

let sharedContactShadowTex: THREE.CanvasTexture | null = null;
export function getSharedContactShadowTexture(): THREE.CanvasTexture {
  if (sharedContactShadowTex) return sharedContactShadowTex;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 3, 32, 32, 28);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.58)');
  grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.24)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  sharedContactShadowTex = new THREE.CanvasTexture(canvas);
  return sharedContactShadowTex;
}

/** Frame-rate independent exponential Euler damping for silky-smooth human movement */
function dampEuler(
  rot: THREE.Euler,
  tx: number,
  ty: number,
  tz: number,
  lambda: number,
  dt: number
): void {
  const k = 1 - Math.exp(-lambda * dt);
  rot.x += (tx - rot.x) * k;
  rot.y += (ty - rot.y) * k;
  rot.z += (tz - rot.z) * k;
}

/**
 * Builds an anatomically sculpted 24-joint articulated 3D football athlete:
 * - Sculpted elliptical pelvis/glutes, trim lumbar waist, V-taper athletic ribcage & pectoral/back jersey panels
 * - 256x256 facial texture + sculpted brow/nose/jaw/ears + 5 distinct 3D hairstyles
 * - 5-joint muscular arms with metacarpal palm, thumb & 4 curled fingers (or padded GK gloves)
 * - 4-joint muscular legs with gastrocnemius calf contour, ankle tape & 6 molded 3D cleat studs
 * - Zero ground circles; single floating overhead arrow + compact 3D overhead FIFA power gauge when charging!
 */
export function createPlayerRig(
  player: PlayerState,
  castShadows: boolean
): PlayerRig {
  const root = new THREE.Group();
  const pelvisGroup = new THREE.Group();
  pelvisGroup.position.set(0, 0.87, 0);
  root.add(pelvisGroup);

  const isHome = player.team === TeamSide.HOME;
  const isGK = player.role === PlayerRole.GK;

  const primaryHex = isGK
    ? isHome
      ? '#d97706'
      : '#7e22ce'
    : isHome
      ? '#047857'
      : '#be123c';
  const secondaryHex = isGK
    ? isHome
      ? '#92400e'
      : '#581c87'
    : isHome
      ? '#064e3b'
      : '#881337';
  const shortsHex = isGK ? '#0f172a' : isHome ? '#071f1a' : '#18101c';
  const trimHex = isHome ? '#22d3ee' : '#fbbf24';
  const sockHex = isHome ? '#059669' : '#e11d48';

  const fabricBump = getFabricWeaveBumpTexture();

  const jerseyBackMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: getJerseyBackTexture(
      player.shirtNumber,
      player.name,
      primaryHex,
      secondaryHex,
      trimHex
    ),
    bumpMap: fabricBump,
    bumpScale: 0.018,
    roughness: 0.76,
    metalness: 0.03,
  });

  const jerseyFrontMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: getJerseyFrontTexture(player.shirtNumber, primaryHex, secondaryHex, trimHex),
    bumpMap: fabricBump,
    bumpScale: 0.018,
    roughness: 0.76,
    metalness: 0.03,
  });

  const jerseySideMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(primaryHex),
    bumpMap: fabricBump,
    bumpScale: 0.018,
    roughness: 0.78,
    metalness: 0.03,
  });

  const shortsMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: getShortsTexture(player.shirtNumber, shortsHex, trimHex),
    bumpMap: fabricBump,
    bumpScale: 0.014,
    roughness: 0.64,
    metalness: 0.04,
  });

  const trimMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(trimHex),
    roughness: 0.32,
    metalness: 0.3,
  });

  const skinChoices = [0xf1c27d, 0xe0ac69, 0xc68642, 0x8d5524, 0xffdbac];
  const skinColor = skinChoices[(player.shirtNumber + (isHome ? 0 : 2)) % skinChoices.length];
  const hairChoices = [0x18181b, 0x3f2a1d, 0x713f12, 0x09090b, 0x92400e];
  const hairColor = hairChoices[(player.index * 3 + (isHome ? 1 : 0)) % hairChoices.length];
  const beardVariant = (player.shirtNumber + player.index) % 3;

  const skinMat = new THREE.MeshStandardMaterial({
    color: skinColor,
    roughness: 0.52,
    metalness: 0.02,
  });

  const headFaceMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: getAthleteFaceTexture(skinColor, hairColor, beardVariant),
    roughness: 0.52,
    metalness: 0.02,
  });

  const glovePalmMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    roughness: 0.44,
    metalness: 0.05,
  });
  const gloveBackMat = new THREE.MeshStandardMaterial({
    color: isHome ? 0x10b981 : 0xf43f5e,
    roughness: 0.34,
    metalness: 0.14,
  });

  const hairMat = new THREE.MeshStandardMaterial({
    color: hairColor,
    roughness: 0.86,
    metalness: 0.02,
  });

  const sockMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: getSockTexture(sockHex, trimHex),
    roughness: 0.72,
    metalness: 0.03,
  });

  const cleatUpperMat = new THREE.MeshStandardMaterial({
    color: isHome ? 0x06b6d4 : 0xfbbf24,
    roughness: 0.22,
    metalness: 0.32,
  });
  const cleatSoleMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.36,
    metalness: 0.56,
  });

  // Slightly scale build by player mass (67kg lean winger vs 88kg powerhouse striker/CB)
  const buildWidthScale = THREE.MathUtils.clamp(0.94 + (player.massKg - 75) * 0.006, 0.91, 1.07);

  // 1. Anatomically Contoured Elliptical Pelvis & Glutes Shorts Hull (no boxy sharp corners!)
  const pelvisGeo = new THREE.CylinderGeometry(0.168, 0.176, 0.2, 16);
  const pelvisMesh = new THREE.Mesh(pelvisGeo, shortsMat);
  pelvisMesh.scale.set(0.84, 1.0, 1.24 * buildWidthScale);
  pelvisMesh.position.set(-0.006, -0.04, 0);
  pelvisMesh.castShadow = castShadows;
  pelvisGroup.add(pelvisMesh);

  // Sculpted gluteal athletic contour
  for (const zSign of [-1, 1]) {
    const glute = new THREE.Mesh(new THREE.SphereGeometry(0.098, 10, 8), shortsMat);
    glute.scale.set(0.95, 0.92, 0.96);
    glute.position.set(-0.055, -0.055, zSign * 0.095 * buildWidthScale);
    pelvisGroup.add(glute);
  }

  // 2. Trim Lumbar Waist Pivot (tapered V-silhouette transition)
  const waistPivot = new THREE.Group();
  waistPivot.position.set(0, 0.04, 0);
  pelvisGroup.add(waistPivot);

  const abdomenMesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.172, 0.158, 0.21, 16),
    jerseySideMat
  );
  abdomenMesh.scale.set(0.84, 1.0, 1.22 * buildWidthScale);
  abdomenMesh.position.set(0, 0.095, 0);
  abdomenMesh.castShadow = castShadows;
  waistPivot.add(abdomenMesh);

  // 3. Sculpted V-Taper Thoracic Ribcage + Crisp Front/Back Jersey Panels
  const chestPivot = new THREE.Group();
  chestPivot.position.set(0, 0.17, 0);
  waistPivot.add(chestPivot);

  // Rounded anatomical ribcage & latissimus dorsi silhouette
  const ribcageCore = new THREE.Mesh(
    new THREE.CylinderGeometry(0.205, 0.172, 0.36, 16),
    jerseySideMat
  );
  ribcageCore.scale.set(0.76, 1.0, 1.24 * buildWidthScale);
  ribcageCore.position.set(0, 0.18, 0);
  ribcageCore.castShadow = castShadows;
  chestPivot.add(ribcageCore);

  // Sculpted upper trapezius / shoulder slope
  const trapSlope = new THREE.Mesh(
    new THREE.SphereGeometry(0.19, 14, 10),
    jerseySideMat
  );
  trapSlope.scale.set(0.72, 0.42, 1.24 * buildWidthScale);
  trapSlope.position.set(-0.005, 0.345, 0);
  chestPivot.add(trapSlope);

  // Tailored front pectoral & back squad-number jersey plates flush on the sculpted ribcage
  const torsoPanelW = 0.42 * buildWidthScale;
  const frontJerseyPlate = new THREE.Mesh(
    new THREE.BoxGeometry(0.055, 0.35, torsoPanelW),
    [
      jerseyFrontMat, // +X chest crest, number & folds
      jerseySideMat,
      jerseySideMat,
      jerseySideMat,
      jerseySideMat,
      jerseySideMat,
    ]
  );
  frontJerseyPlate.position.set(0.128, 0.182, 0);
  frontJerseyPlate.castShadow = castShadows;
  chestPivot.add(frontJerseyPlate);

  const backJerseyPlate = new THREE.Mesh(
    new THREE.BoxGeometry(0.055, 0.35, torsoPanelW),
    [
      jerseySideMat,
      jerseyBackMat, // -X surname & crisp squad number
      jerseySideMat,
      jerseySideMat,
      jerseySideMat,
      jerseySideMat,
    ]
  );
  backJerseyPlate.position.set(-0.128, 0.182, 0);
  backJerseyPlate.castShadow = castShadows;
  chestPivot.add(backJerseyPlate);

  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.165, 0.06, 14), trimMat);
  collar.scale.set(0.92, 1.0, 1.08);
  collar.position.set(0.005, 0.372, 0);
  chestPivot.add(collar);

  // 4. Cervical Neck Pivot + 5. Realistic Textured & Sculpted Head Pivot
  const neckPivot = new THREE.Group();
  neckPivot.position.set(0, 0.39, 0);
  chestPivot.add(neckPivot);

  const neckMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.066, 0.078, 0.1, 12), skinMat);
  neckMesh.position.set(0, 0.042, 0);
  neckPivot.add(neckMesh);

  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.082, 0);
  neckPivot.add(headPivot);

  const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.164, 20, 16), headFaceMat);
  headMesh.scale.set(1.05, 1.1, 0.94);
  headMesh.position.set(0.01, 0.112, 0);
  headMesh.castShadow = castShadows;
  headPivot.add(headMesh);

  // Sculpted jawline/chin, brow ridge, nose & ears
  const jawChin = new THREE.Mesh(new THREE.SphereGeometry(0.088, 12, 10), skinMat);
  jawChin.scale.set(1.18, 0.85, 0.92);
  jawChin.position.set(0.058, 0.032, 0);
  headPivot.add(jawChin);

  const browRidge = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.024, 0.125), skinMat);
  browRidge.position.set(0.162, 0.145, 0);
  headPivot.add(browRidge);

  const noseBridge = new THREE.Mesh(new THREE.ConeGeometry(0.024, 0.056, 5), skinMat);
  noseBridge.rotation.z = -Math.PI * 0.38;
  noseBridge.position.set(0.18, 0.106, 0);
  headPivot.add(noseBridge);

  for (const zSign of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 6), skinMat);
    ear.scale.set(0.68, 1.16, 0.5);
    ear.position.set(-0.008, 0.106, zSign * 0.158);
    headPivot.add(ear);
  }

  // 5 Distinct 3D Hairstyles so squad athletes have recognizable silhouettes!
  const hairStyle = (player.shirtNumber + (isHome ? 0 : 3)) % 5;
  const baseHairCap = new THREE.Mesh(
    new THREE.SphereGeometry(0.171, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.56),
    hairMat
  );
  baseHairCap.scale.set(1.05, 1.07, 0.96);
  baseHairCap.position.set(-0.012, 0.125, 0);
  baseHairCap.rotation.z = 0.22;
  headPivot.add(baseHairCap);

  if (hairStyle === 1) {
    // Swept forward quiff / textured crest
    const quiff = new THREE.Mesh(new THREE.SphereGeometry(0.085, 10, 8), hairMat);
    quiff.scale.set(1.45, 0.72, 0.95);
    quiff.position.set(0.085, 0.255, 0);
    quiff.rotation.z = -0.22;
    headPivot.add(quiff);
  } else if (hairStyle === 2) {
    // Textured curly/afro volume crown
    const curls = new THREE.Mesh(
      new THREE.SphereGeometry(0.186, 14, 12, 0, Math.PI * 2, 0, Math.PI * 0.6),
      hairMat
    );
    curls.scale.set(1.06, 1.12, 1.04);
    curls.position.set(-0.015, 0.142, 0);
    curls.rotation.z = 0.2;
    headPivot.add(curls);
  } else if (hairStyle === 3) {
    // Athletic headband + longer back flow
    const band = new THREE.Mesh(
      new THREE.TorusGeometry(0.163, 0.014, 8, 20),
      trimMat
    );
    band.rotation.x = Math.PI / 2;
    band.rotation.y = 0.18;
    band.scale.set(1.04, 0.95, 1.0);
    band.position.set(0.004, 0.175, 0);
    headPivot.add(band);

    const backFlow = new THREE.Mesh(new THREE.SphereGeometry(0.105, 10, 8), hairMat);
    backFlow.scale.set(0.95, 1.25, 1.15);
    backFlow.position.set(-0.115, 0.095, 0);
    headPivot.add(backFlow);
  } else if (hairStyle === 4) {
    // High top knot / striker bun
    const bun = new THREE.Mesh(new THREE.SphereGeometry(0.056, 10, 8), hairMat);
    bun.position.set(-0.125, 0.235, 0);
    headPivot.add(bun);
  }

  // 6 & 7. 5-Joint Muscular Arms + Sculpted Realistic 3D Hands
  const buildArticulatedArm = (isLeft: boolean): ArticulatedArm => {
    const sideSign = isLeft ? -1 : 1;

    const claviclePivot = new THREE.Group();
    claviclePivot.position.set(0, 0.32, sideSign * 0.18 * buildWidthScale);
    chestPivot.add(claviclePivot);

    const shoulderPivot = new THREE.Group();
    shoulderPivot.position.set(0, 0, sideSign * 0.11);
    claviclePivot.add(shoulderPivot);

    // Sculpted deltoid sleeve cap
    const deltoidCap = new THREE.Mesh(new THREE.SphereGeometry(0.088, 12, 10), jerseySideMat);
    deltoidCap.scale.set(1.02, 1.08, 0.96);
    shoulderPivot.add(deltoidCap);

    const upperSleeve = new THREE.Mesh(
      new THREE.CylinderGeometry(0.078, 0.068, 0.165, 12),
      jerseySideMat
    );
    upperSleeve.position.set(0, -0.088, 0);
    upperSleeve.castShadow = castShadows;
    shoulderPivot.add(upperSleeve);

    const isCaptain = player.shirtNumber === 8 && isLeft;
    const sleeveCuff = new THREE.Mesh(
      new THREE.CylinderGeometry(0.07, 0.068, isCaptain ? 0.058 : 0.026, 12),
      isCaptain
        ? new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.38 })
        : trimMat
    );
    sleeveCuff.position.set(0, -0.165, 0);
    shoulderPivot.add(sleeveCuff);

    // Sculpted lower biceps/triceps skin exposure below short sleeve
    const lowerBicep = new THREE.Mesh(
      new THREE.CylinderGeometry(0.064, 0.056, 0.075, 10),
      isGK ? jerseySideMat : skinMat
    );
    lowerBicep.position.set(0, -0.198, 0);
    shoulderPivot.add(lowerBicep);

    const elbowPivot = new THREE.Group();
    elbowPivot.position.set(0, -0.23, 0);
    shoulderPivot.add(elbowPivot);

    const elbowJoint = new THREE.Mesh(
      new THREE.SphereGeometry(0.055, 8, 8),
      isGK ? jerseySideMat : skinMat
    );
    elbowPivot.add(elbowJoint);

    // Muscular brachioradialis forearm taper
    const forearm = new THREE.Mesh(
      new THREE.CylinderGeometry(0.06, 0.042, 0.23, 12),
      isGK ? jerseySideMat : skinMat
    );
    forearm.position.set(0, -0.115, 0);
    forearm.castShadow = castShadows;
    elbowPivot.add(forearm);

    const wristPivot = new THREE.Group();
    wristPivot.position.set(0, -0.235, 0);
    elbowPivot.add(wristPivot);

    if (isGK) {
      const strap = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.052, 0.036, 10), trimMat);
      strap.position.set(0, -0.01, 0);
      wristPivot.add(strap);
    }

    const handMat = isGK ? glovePalmMat : skinMat;
    const backHandMat = isGK ? gloveBackMat : skinMat;
    const handScale = isGK ? 1.24 : 1.0;

    const palmMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.034 * handScale, 0.072 * handScale, 0.068 * handScale),
      backHandMat
    );
    palmMesh.position.set(0, -0.042 * handScale, 0);
    wristPivot.add(palmMesh);

    const thumbPivot = new THREE.Group();
    thumbPivot.position.set(
      0.018 * handScale,
      -0.028 * handScale,
      -sideSign * 0.026 * handScale
    );
    thumbPivot.rotation.set(sideSign * 0.32, 0, 0.48);
    const thumbProx = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.012 * handScale, 0.032 * handScale, 4, 6),
      handMat
    );
    thumbProx.position.set(0.012 * handScale, -0.022 * handScale, 0);
    thumbPivot.add(thumbProx);
    wristPivot.add(thumbPivot);

    const fingersPivot = new THREE.Group();
    fingersPivot.position.set(0, -0.076 * handScale, 0);
    wristPivot.add(fingersPivot);

    const fingerOffsetsZ = [-0.024, -0.008, 0.008, 0.023];
    const fingerLengths = [0.048, 0.054, 0.05, 0.039];
    for (let f = 0; f < 4; f++) {
      const fLen = fingerLengths[f] * handScale;
      const finger = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.0085 * handScale, fLen * 0.68, 4, 6),
        handMat
      );
      finger.position.set(0.006 * handScale, -fLen * 0.52, fingerOffsetsZ[f] * handScale);
      finger.rotation.z = 0.22;
      fingersPivot.add(finger);
    }

    return { claviclePivot, shoulderPivot, elbowPivot, wristPivot, fingersPivot };
  };

  const leftArm = buildArticulatedArm(true);
  const rightArm = buildArticulatedArm(false);

  // 8 & 9. 4-Joint Muscular Legs + Studded Pro Football Boots
  const studGeo = new THREE.ConeGeometry(0.011, 0.022, 6);
  studGeo.rotateX(Math.PI); // tip pointing downward into turf

  const buildArticulatedLeg = (zOffset: number): ArticulatedLeg => {
    const hipPivot = new THREE.Group();
    hipPivot.position.set(0, -0.08, zOffset * buildWidthScale);

    const shortsLeg = new THREE.Mesh(
      new THREE.CylinderGeometry(0.118, 0.106, 0.185, 14),
      shortsMat
    );
    shortsLeg.position.set(0, -0.076, 0);
    shortsLeg.castShadow = castShadows;
    hipPivot.add(shortsLeg);

    // Muscular quadriceps & hamstring contour
    const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.102, 0.078, 0.24, 14), skinMat);
    thigh.scale.set(1.06, 1.0, 0.96);
    thigh.position.set(0.004, -0.24, 0);
    thigh.castShadow = castShadows;
    hipPivot.add(thigh);

    const kneePivot = new THREE.Group();
    kneePivot.position.set(0, -0.365, 0);
    hipPivot.add(kneePivot);

    const kneeCap = new THREE.Mesh(new THREE.SphereGeometry(0.074, 10, 8), skinMat);
    kneeCap.scale.set(1.04, 1.0, 0.94);
    kneePivot.add(kneeCap);

    // Lower shin & ankle sock shaft
    const shinSock = new THREE.Mesh(
      new THREE.CylinderGeometry(0.078, 0.054, 0.34, 14),
      sockMat
    );
    shinSock.position.set(0, -0.18, 0);
    shinSock.castShadow = castShadows;
    kneePivot.add(shinSock);

    // Sculpted posterior gastrocnemius calf muscle belly + anterior shin guard ridge
    const calfMuscle = new THREE.Mesh(new THREE.SphereGeometry(0.074, 10, 8), sockMat);
    calfMuscle.scale.set(0.96, 1.48, 0.88);
    calfMuscle.position.set(-0.018, -0.125, 0);
    kneePivot.add(calfMuscle);

    const anklePivot = new THREE.Group();
    anklePivot.position.set(0, -0.35, 0);
    kneePivot.add(anklePivot);

    // Contoured Boot Heel Counter & Ankle Collar
    const heelCup = new THREE.Mesh(
      new THREE.CylinderGeometry(0.056, 0.062, 0.086, 12),
      cleatUpperMat
    );
    heelCup.scale.set(1.32, 1.0, 0.94);
    heelCup.position.set(0.004, -0.026, 0);
    heelCup.castShadow = castShadows;
    anklePivot.add(heelCup);

    const heelSole = new THREE.Mesh(new THREE.BoxGeometry(0.145, 0.022, 0.112), cleatSoleMat);
    heelSole.position.set(0.005, -0.072, 0);
    anklePivot.add(heelSole);

    // 2 Rear Heel Conical Studs
    for (const sz of [-0.036, 0.036]) {
      const stud = new THREE.Mesh(studGeo, cleatSoleMat);
      stud.position.set(-0.038, -0.088, sz);
      anklePivot.add(stud);
    }

    // Metatarsal Forefoot / Toe Pivot
    const toePivot = new THREE.Group();
    toePivot.position.set(0.078, -0.052, 0);
    anklePivot.add(toePivot);

    const forefootVamp = new THREE.Mesh(
      new THREE.CylinderGeometry(0.052, 0.056, 0.12, 12),
      cleatUpperMat
    );
    forefootVamp.rotation.z = Math.PI / 2;
    forefootVamp.scale.set(0.68, 1.0, 1.02);
    forefootVamp.position.set(0.055, 0.016, 0);
    forefootVamp.castShadow = castShadows;
    toePivot.add(forefootVamp);

    const toeCap = new THREE.Mesh(new THREE.SphereGeometry(0.054, 10, 8), cleatUpperMat);
    toeCap.scale.set(1.22, 0.64, 0.94);
    toeCap.position.set(0.112, 0.008, 0);
    toePivot.add(toeCap);

    const foreSole = new THREE.Mesh(new THREE.BoxGeometry(0.122, 0.02, 0.11), cleatSoleMat);
    foreSole.position.set(0.056, -0.02, 0);
    toePivot.add(foreSole);

    // 4 Forefoot Molded Studs
    for (const sx of [0.025, 0.092]) {
      for (const sz of [-0.035, 0.035]) {
        const stud = new THREE.Mesh(studGeo, cleatSoleMat);
        stud.position.set(sx, -0.036, sz);
        toePivot.add(stud);
      }
    }

    return { hipPivot, kneePivot, anklePivot, toePivot };
  };

  const leftLeg = buildArticulatedLeg(-0.135);
  const rightLeg = buildArticulatedLeg(0.135);
  pelvisGroup.add(leftLeg.hipPivot, rightLeg.hipPivot);

  // 10. Soft Grounded Contact Shadow Under Feet (NO circles or rings under players!)
  const shadowPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(1.18, 1.18),
    new THREE.MeshBasicMaterial({
      map: getSharedContactShadowTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 0.62,
    })
  );
  shadowPlane.rotation.x = -Math.PI / 2;
  shadowPlane.position.y = 0.014;
  root.add(shadowPlane);

  // 11. Small Crisp 3D Overhead Arrow ONLY above the Controlled Player!
  const overheadArrow = new THREE.Group();
  overheadArrow.position.set(0, 2.28, 0);

  const arrowCone = new THREE.Mesh(
    new THREE.ConeGeometry(0.2, 0.35, 4),
    new THREE.MeshBasicMaterial({ color: 0x22f5b8 })
  );
  arrowCone.rotation.x = Math.PI;
  overheadArrow.add(arrowCone);

  const arrowCap = new THREE.Mesh(
    new THREE.ConeGeometry(0.215, 0.062, 4),
    new THREE.MeshBasicMaterial({ color: 0xffffff })
  );
  arrowCap.position.y = 0.19;
  overheadArrow.add(arrowCap);

  overheadArrow.visible = false;
  root.add(overheadArrow);

  // 12. Compact In-World 3D Overhead FIFA Power Gauge (visible ONLY while charging/releasing on controlled player)
  const overheadPowerGroup = new THREE.Group();
  overheadPowerGroup.position.set(0, 1.98, 0);

  const powerBg = new THREE.Mesh(
    new THREE.PlaneGeometry(0.76, 0.11),
    new THREE.MeshBasicMaterial({
      color: 0x050e0c,
      transparent: true,
      opacity: 0.88,
      depthTest: false,
    })
  );
  powerBg.renderOrder = 10;
  overheadPowerGroup.add(powerBg);

  const fillGeo = new THREE.PlaneGeometry(0.7, 0.068);
  fillGeo.translate(0.35, 0, 0); // anchor left edge at x = 0 so scale.x grows left-to-right!
  const overheadPowerMat = new THREE.MeshBasicMaterial({
    color: 0x10b981,
    depthTest: false,
  });
  const overheadPowerFill = new THREE.Mesh(fillGeo, overheadPowerMat);
  overheadPowerFill.position.set(-0.35, 0, 0.004);
  overheadPowerFill.scale.set(0.01, 1, 1);
  overheadPowerFill.renderOrder = 11;
  overheadPowerGroup.add(overheadPowerFill);

  overheadPowerGroup.visible = false;
  root.add(overheadPowerGroup);

  return {
    root,
    pelvisGroup,
    waistPivot,
    chestPivot,
    neckPivot,
    headPivot,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    shadowPlane,
    overheadArrow,
    overheadPowerGroup,
    overheadPowerFill,
    overheadPowerMat,
  };
}

interface LegPoseTarget {
  hipX: number;
  hipY: number;
  hipZ: number;
  kneeZ: number;
  ankleY: number;
  ankleZ: number;
  toeZ: number;
}

function computeRunningLegTarget(
  phase: number,
  moveFactor: number,
  isSprinting: boolean
): LegPoseTarget {
  const s = Math.sin(phase);
  const c = Math.cos(phase);

  const hipAmp = (isSprinting ? 0.86 : 0.62) * moveFactor;
  const hipBias = (isSprinting ? 0.12 : 0.05) * moveFactor;
  const hipZ = s * hipAmp + hipBias;

  // Crisp hamstring heel-fold during swing recovery so cleats lift cleanly off the grass (zero skating!)
  const recoveryFold = Math.max(0, c) * (isSprinting ? 1.38 : 0.98);
  const stanceAbsorb = Math.max(0, -s) * 0.25;
  const idleKnee = (1 - moveFactor) * 0.085;
  const kneeZ = -(recoveryFold + stanceAbsorb) * moveFactor - idleKnee;

  // Ankle push-off & metatarsal forefoot bend on turf drive
  const ankleZ = (c * 0.28 - Math.max(0, -s) * 0.22) * moveFactor;
  const pushOff = Math.max(0, -s - 0.14) * (isSprinting ? 0.6 : 0.4) * moveFactor;
  const toeZ = pushOff;

  return {
    hipX: 0,
    hipY: 0,
    hipZ,
    kneeZ,
    ankleY: 0,
    ankleZ,
    toeZ,
  };
}

/**
 * Updates all 24 articulated joints with grounded body weight, gravity, and real-soccer composure:
 * - Non-linear gait curve + cleat lock so stationary players stand planted flat and walkers lift feet cleanly
 * - Active pitch head-scanning ("look around"), ball-shielding feeler arm, shoulder-jostle roll & raised-hand ball calls
 * - Grounded plant-leg knee flexion & gravity drop on passes, shots, and 'foot'/'thigh'/'chest' first-touch traps
 * - Full turf-skidding sliding tackle with push-off-turf standing recovery + quick standing poke tackle
 */
export function updatePlayerRig(
  rig: PlayerRig,
  player: PlayerState,
  ballPos: Vec3,
  isControlled: boolean,
  chargeIndicator: ChargeIndicatorState,
  dt: number,
  elapsed: number
): void {
  rig.root.position.set(player.pos.x, 0, player.pos.z);
  rig.root.rotation.y = -player.facing;

  const speed = Math.hypot(player.vel.x, player.vel.z);
  // Non-linear gait curve: dead-still below 0.08 m/s (planted cleats), brisk knee lift even on slow walks
  const moveFactor =
    speed < 0.08 ? 0 : Math.min(1, Math.pow(speed / 3.2, 0.65));
  const jumpH = player.pos.y;

  // Overhead indicator arrow + In-World 3D FIFA Power Gauge strictly on user-controlled player
  rig.overheadArrow.visible = isControlled;
  if (isControlled) {
    rig.overheadArrow.position.y = 2.28 + jumpH + Math.sin(elapsed * 4.4) * 0.04;
    rig.overheadArrow.rotation.y = elapsed * 1.7;

    const activePower =
      chargeIndicator.power > 0.015
        ? chargeIndicator.power
        : chargeIndicator.flashTimer > 0
          ? chargeIndicator.lockedPower
          : 0;

    if (activePower > 0.015) {
      rig.overheadPowerGroup.visible = true;
      rig.overheadPowerGroup.position.y = 1.98 + jumpH;
      // Cancel root yaw so bar always faces straight toward the broadcast camera (+Z)
      rig.overheadPowerGroup.rotation.set(-0.52, player.facing, 0);
      rig.overheadPowerFill.scale.x = THREE.MathUtils.clamp(activePower, 0.02, 1.0);
      if (activePower < 0.55) {
        _powerBarColor.setHex(0x10b981).lerp(new THREE.Color(0xf59e0b), activePower / 0.55);
      } else {
        _powerBarColor
          .setHex(0xf59e0b)
          .lerp(new THREE.Color(0xf43f5e), (activePower - 0.55) / 0.45);
      }
      rig.overheadPowerMat.color.copy(_powerBarColor);
    } else {
      rig.overheadPowerGroup.visible = false;
    }
  } else {
    rig.overheadPowerGroup.visible = false;
  }

  // Contact shadow grounding (widens when sliding on turf!)
  const isSlidingNow =
    player.animAction === PlayerAnimAction.SLIDE_TACKLE || player.slideTimer > 0;
  const shadowScaleX = isSlidingNow ? 1.48 : 1.0 - Math.min(0.32, jumpH * 0.24);
  const shadowScaleY = isSlidingNow ? 1.05 : 1.0 - Math.min(0.32, jumpH * 0.24);
  rig.shadowPlane.scale.set(shadowScaleX, shadowScaleY, 1);
  (rig.shadowPlane.material as THREE.MeshBasicMaterial).opacity = Math.max(
    0.25,
    (isSlidingNow ? 0.74 : 0.62) - jumpH * 0.3
  );

  // 1. Goalkeeper Full Lateral Dive Pose
  if (player.diveTimer > 0) {
    const diveProgress = Math.sin((1 - player.diveTimer / 0.48) * Math.PI);
    const k = 1 - Math.exp(-22 * dt);
    rig.pelvisGroup.position.y += (0.87 + diveProgress * 0.26 - rig.pelvisGroup.position.y) * k;
    dampEuler(rig.pelvisGroup.rotation, player.diveDir * diveProgress * 1.22, 0, 0, 22, dt);
    dampEuler(rig.waistPivot.rotation, player.diveDir * 0.16, 0, -0.08, 22, dt);
    dampEuler(rig.chestPivot.rotation, player.diveDir * 0.12, 0, -0.1, 22, dt);
    dampEuler(rig.leftArm.claviclePivot.rotation, 0, 0, 0.22, 22, dt);
    dampEuler(rig.rightArm.claviclePivot.rotation, 0, 0, 0.22, 22, dt);
    dampEuler(rig.leftArm.shoulderPivot.rotation, -player.diveDir * 0.28, 0, 2.45, 22, dt);
    dampEuler(rig.rightArm.shoulderPivot.rotation, -player.diveDir * 0.28, 0, 2.45, 22, dt);
    dampEuler(rig.leftArm.elbowPivot.rotation, 0, 0, 0.22, 22, dt);
    dampEuler(rig.rightArm.elbowPivot.rotation, 0, 0, 0.22, 22, dt);
    dampEuler(rig.leftArm.wristPivot.rotation, 0, 0, -0.15, 22, dt);
    dampEuler(rig.rightArm.wristPivot.rotation, 0, 0, -0.15, 22, dt);
    dampEuler(rig.leftArm.fingersPivot.rotation, 0, 0, -0.1, 22, dt);
    dampEuler(rig.rightArm.fingersPivot.rotation, 0, 0, -0.1, 22, dt);
    return;
  }

  // 2. Base Locomotion, Grounded Body Weight & Multi-Segment Spine Kinematics
  const strideSin = Math.sin(player.stridePhase);
  const strideCos = Math.cos(player.stridePhase);
  const idleBreath = Math.sin(elapsed * 2.2 + player.index * 1.3);

  const strideBounce =
    moveFactor > 0.04
      ? Math.abs(strideCos) * 0.056 * moveFactor - 0.024 * moveFactor
      : idleBreath * 0.006;

  // Gravity & plant-foot knee bend weight drop (hard stops, shielding, stumble, post-kick anchor)
  const plantDrop = Math.min(0.058, player.plantTimer * 0.13);
  const shieldDrop = player.shielding * 0.058;
  const stumbleDrop = Math.min(0.065, player.stumbleTimer * 0.18);

  const bankAngle = THREE.MathUtils.clamp(-player.turnRate * 0.046 * moveFactor, -0.24, 0.24);
  const jostleRoll = THREE.MathUtils.clamp(player.jostleImpulse * 0.42, -0.28, 0.28);

  let targetPelvisY = 0.87 + jumpH + strideBounce - plantDrop - shieldDrop - stumbleDrop;
  let pelvisRx = bankAngle + jostleRoll * 0.55 + strideSin * 0.046 * moveFactor;
  let pelvisRy = -strideSin * 0.1 * moveFactor;
  let pelvisRz = 0;

  const forwardLean =
    -moveFactor * (player.isSprinting ? 0.26 : 0.13) -
    (player.shielding * 0.12 + Math.min(0.14, player.stumbleTimer * 0.35));
  let waistRx = -bankAngle * 0.25 + jostleRoll * 0.45 - strideSin * 0.03 * moveFactor;
  let waistRy = strideSin * 0.09 * moveFactor;
  let waistRz = forwardLean * 0.46;

  let chestRx = jostleRoll * 0.35 - strideSin * 0.035 * moveFactor;
  let chestRy = strideSin * 0.13 * moveFactor;
  let chestRz = forwardLean * 0.56 - (1 - moveFactor) * idleBreath * 0.016;

  // Neck & 3D Head Gaze Tracking OR Composed "Look Around" Pitch Scanning!
  let neckRz = -forwardLean * 0.36;
  let headRy = 0;
  let headRz = -forwardLean * 0.25;

  if (player.scanTimer > 0) {
    // Player physically looks left & right across the pitch surveying passing lanes!
    const scanSweep = Math.sin(player.scanPhase);
    headRy = scanSweep * 0.56;
    chestRy += scanSweep * 0.13;
    headRz = -0.05;
  } else {
    const dxBall = ballPos.x - player.pos.x;
    const dzBall = ballPos.z - player.pos.z;
    const distBall = Math.hypot(dxBall, dzBall);
    if (distBall > 0.25 && distBall < 34) {
      let relYaw = Math.atan2(dzBall, dxBall) - player.facing;
      while (relYaw > Math.PI) relYaw -= Math.PI * 2;
      while (relYaw < -Math.PI) relYaw += Math.PI * 2;
      headRy = THREE.MathUtils.clamp(-relYaw * 0.65, -0.64, 0.64);
      const dyBall = ballPos.y - (1.56 + jumpH);
      headRz += THREE.MathUtils.clamp(Math.atan2(dyBall, distBall) * 0.72, -0.36, 0.48);
    }
  }

  // Default 5-Joint Arm, Wrist & Finger Targets
  const armAmp = (player.isSprinting ? 0.78 : 0.48) * moveFactor;
  const leftSwing = -strideSin * armAmp;
  const rightSwing = strideSin * armAmp;
  const baseElbow = 0.34 + moveFactor * (player.isSprinting ? 0.8 : 0.52);

  let lClavX = 0;
  let lClavY = -leftSwing * 0.14;
  let rClavX = 0;
  let rClavY = rightSwing * 0.14;

  let lShX = -0.12 - moveFactor * 0.06;
  let lShY = 0;
  let lShZ = leftSwing;

  let rShX = 0.12 + moveFactor * 0.06;
  let rShY = 0;
  let rShZ = rightSwing;

  let lElbY = 0;
  let lElbZ = baseElbow + Math.max(0, leftSwing) * 0.38;
  let rElbY = 0;
  let rElbZ = baseElbow + Math.max(0, rightSwing) * 0.38;

  let lWristX = 0.08;
  let lWristZ = leftSwing * 0.18;
  let rWristX = -0.08;
  let rWristZ = rightSwing * 0.18;

  let lFingerCurl = 0.38 + moveFactor * 0.25;
  let rFingerCurl = 0.38 + moveFactor * 0.25;

  // Default 4-Joint Leg Targets (+ extra knee flexion when grounded under plant/shield weight)
  let leftLegT = computeRunningLegTarget(player.stridePhase, moveFactor, player.isSprinting);
  let rightLegT = computeRunningLegTarget(
    player.stridePhase + Math.PI,
    moveFactor,
    player.isSprinting
  );

  const extraWeightKnee = (plantDrop + shieldDrop) * 3.4;
  if (extraWeightKnee > 0.01) {
    leftLegT.kneeZ -= extraWeightKnee;
    rightLegT.kneeZ -= extraWeightKnee;
    leftLegT.hipZ += extraWeightKnee * 0.48;
    rightLegT.hipZ += extraWeightKnee * 0.48;
  }

  // Close-Quarters Ball Covering / Shielding Arm Bar (extends feeler arm toward rival!)
  if (player.shielding > 0.1) {
    const sh = player.shielding;
    let relRival = player.shieldRivalAngle - player.facing;
    while (relRival > Math.PI) relRival -= Math.PI * 2;
    while (relRival < -Math.PI) relRival += Math.PI * 2;

    // Wide protective leg base
    leftLegT.hipX -= 0.14 * sh;
    rightLegT.hipX += 0.14 * sh;

    if (relRival < 0) {
      // Rival on left (-Z) -> extend left feeler arm bar outward & lean right
      lShX = THREE.MathUtils.lerp(lShX, -0.92, sh);
      lShZ = THREE.MathUtils.lerp(lShZ, 0.24, sh);
      lElbZ = THREE.MathUtils.lerp(lElbZ, 0.45, sh);
      lFingerCurl = 0.16;
      chestRx += 0.12 * sh;
    } else {
      // Rival on right (+Z) -> extend right feeler arm bar outward & lean left
      rShX = THREE.MathUtils.lerp(rShX, 0.92, sh);
      rShZ = THREE.MathUtils.lerp(rShZ, 0.24, sh);
      rElbZ = THREE.MathUtils.lerp(rElbZ, 0.45, sh);
      rFingerCurl = 0.16;
      chestRx -= 0.12 * sh;
    }
  }

  // Tactical "Ask for the Ball" Raised-Hand Wave Gesture!
  if (
    player.callForBallTimer > 0 &&
    !player.isHoldingBall &&
    player.animAction === PlayerAnimAction.NONE
  ) {
    const wave = Math.sin(elapsed * 9.5 + player.index) * 0.16;
    if (player.callArmSide < 0) {
      lShX = -0.26;
      lShZ = 2.48 + wave;
      lElbZ = 0.22;
      lWristZ = -0.12;
      lFingerCurl = 0.06; // open hand asking for through-ball!
    } else {
      rShX = 0.26;
      rShZ = 2.48 + wave;
      rElbZ = 0.22;
      rWristZ = -0.12;
      rFingerCurl = 0.06;
    }
  }

  let smoothRate = 16.0;

  // 3. Bespoke Multi-Joint Football, Weighted Kick, Trap, Tackle & Goalkeeper Kinematics!
  if (player.isHoldingBall && player.role === PlayerRole.GK) {
    smoothRate = 18.0;
    waistRz = -0.06;
    chestRz = -0.08;
    lClavY = -0.22;
    rClavY = 0.22;
    lShX = 0.34;
    lShY = 0.26;
    lShZ = 0.78;
    rShX = -0.34;
    rShY = -0.26;
    rShZ = 0.78;
    lElbY = 0.42;
    lElbZ = 0.96;
    rElbY = -0.42;
    rElbZ = 0.96;
    lWristX = 0.45;
    lWristZ = 0.18;
    rWristX = -0.45;
    rWristZ = 0.18;
    lFingerCurl = 0.55;
    rFingerCurl = 0.55;
  } else if (player.animAction !== PlayerAnimAction.NONE && player.animTimer > 0) {
    const progress = 1 - player.animTimer / Math.max(0.05, player.animDuration);
    smoothRate = 22.0;

    if (player.animAction === PlayerAnimAction.GK_THROW) {
      const windup = progress < 0.38 ? progress / 0.38 : 1 - (progress - 0.38) / 0.62;
      if (progress < 0.38) {
        const e = Math.sin((progress / 0.38) * (Math.PI / 2));
        waistRy = -0.35 * e;
        chestRy = -0.42 * e;
        chestRz = 0.16 * e;
        rShX = 0.25 * e;
        rShZ = -1.15 * e;
        rElbZ = 0.85 * e;
        rFingerCurl = 0.55;
        lShZ = 1.05 * e;
        lElbZ = 0.25;
        leftLegT = {
          hipX: 0,
          hipY: 0,
          hipZ: 0.45 * e,
          kneeZ: -0.38 * e,
          ankleY: 0,
          ankleZ: 0.1,
          toeZ: 0,
        };
      } else {
        const t = (progress - 0.38) / 0.62;
        const whip = Math.sin(Math.min(1, t * 1.4) * (Math.PI / 2));
        waistRy = THREE.MathUtils.lerp(-0.35, 0.28, whip);
        chestRy = THREE.MathUtils.lerp(-0.42, 0.36, whip);
        chestRz = THREE.MathUtils.lerp(0.16, -0.22, whip);
        rShX = 0.14;
        rShZ = THREE.MathUtils.lerp(-1.15, 1.95, whip);
        rElbZ = THREE.MathUtils.lerp(0.85, 0.16, whip);
        rWristZ = -0.45 * whip;
        rFingerCurl = 0.05;
        lShZ = 0.4 * (1 - t);
        leftLegT = {
          hipX: 0,
          hipY: 0,
          hipZ: 0.52 * windup,
          kneeZ: -0.4 * windup,
          ankleY: 0,
          ankleZ: 0,
          toeZ: 0.2,
        };
      }
    } else if (
      player.animAction === PlayerAnimAction.GK_PUNT ||
      player.animAction === PlayerAnimAction.SHOOT
    ) {
      // Grounded Body-Weight Laces Drive / Volley Punt:
      // Deep standing left-leg plant into turf (-0.58 rad knee bend + -0.068m gravity drop),
      // lateral hip/torso counter-lean (-0.22 rad), eyes down on ball through impact!
      const isPunt = player.animAction === PlayerAnimAction.GK_PUNT;
      if (progress < 0.36) {
        const e = Math.sin((progress / 0.36) * (Math.PI / 2));
        targetPelvisY -= 0.068 * e;
        pelvisRx = -0.2 * e;
        pelvisRy = -0.28 * e;
        waistRx = -0.14 * e;
        waistRy = -0.24 * e;
        chestRy = -0.32 * e;
        chestRz = (isPunt ? 0.14 : -0.12) * e;
        headRz = -0.32 * e; // eyes locked down on ball at plant foot!

        rightLegT = {
          hipX: 0.12 * e,
          hipY: -0.18 * e,
          hipZ: -1.12 * e,
          kneeZ: -1.58 * e,
          ankleY: 0,
          ankleZ: -0.44 * e,
          toeZ: -0.28 * e,
        };
        leftLegT = {
          hipX: -0.16 * e,
          hipY: 0,
          hipZ: 0.52 * e,
          kneeZ: -0.58 * e,
          ankleY: 0,
          ankleZ: 0.24 * e,
          toeZ: 0.18 * e,
        };
        lShX = -0.96 * e;
        lShZ = (isPunt ? 0.94 : 0.72) * e;
        lElbZ = 0.42 * e;
        lWristZ = -0.22 * e;
        lFingerCurl = 0.08;
        rShX = 0.42 * e;
        rShZ = -0.52 * e;
      } else {
        const t = (progress - 0.36) / 0.64;
        const whip = Math.sin(Math.min(1, t * 1.55) * (Math.PI / 2));
        const settle = 1 - Math.max(0, (t - 0.54) / 0.46) * 0.68;

        // Weight transfers over standing leg then absorbs landing step
        targetPelvisY -= 0.052 * (1 - t * 0.65);
        pelvisRx = THREE.MathUtils.lerp(-0.2, -0.08, whip) * settle;
        pelvisRy = THREE.MathUtils.lerp(-0.28, 0.3, whip) * settle;
        waistRy = THREE.MathUtils.lerp(-0.24, 0.24, whip) * settle;
        waistRz = 0.14 * whip * settle;
        chestRy = THREE.MathUtils.lerp(-0.32, 0.36, whip) * settle;
        chestRz = 0.18 * whip * settle;
        headRz = THREE.MathUtils.lerp(-0.32, 0.06, Math.min(1, t * 1.6));

        rightLegT = {
          hipX: -0.16 * whip * settle,
          hipY: 0.3 * whip * settle,
          hipZ: THREE.MathUtils.lerp(-1.12, isPunt ? 1.36 : 1.24, whip) * settle,
          kneeZ: THREE.MathUtils.lerp(-1.58, -0.08, Math.min(1, t * 2.2)) * settle,
          ankleY: 0,
          ankleZ: -0.48 * settle,
          toeZ: -0.28 * settle,
        };
        leftLegT = {
          hipX: -0.1 * settle,
          hipY: 0,
          hipZ: THREE.MathUtils.lerp(0.52, -0.16, whip) * settle,
          kneeZ: THREE.MathUtils.lerp(-0.58, -0.34, whip),
          ankleY: 0,
          ankleZ: -0.16 * whip * settle,
          toeZ: 0.34 * whip * settle,
        };
        lShX = -0.78 * settle;
        lShZ = -0.38 * whip * settle;
        lFingerCurl = 0.12;
        rShX = 0.36 * settle;
        rShZ = -0.56 * whip * settle;
      }
    } else if (player.animAction === PlayerAnimAction.PASS_LOW) {
      // Weighted Inside-of-Foot Driven Pass: firm planted standing knee bend + hip drop
      const env = Math.sin(progress * Math.PI);
      const legArc =
        progress < 0.32
          ? -0.58 * (progress / 0.32)
          : Math.sin(((progress - 0.32) / 0.68) * Math.PI) * 0.98;

      targetPelvisY -= 0.048 * env;
      pelvisRx = -0.11 * env;
      pelvisRy = 0.18 * env;
      waistRy = 0.15 * env;
      chestRy = 0.2 * env;
      chestRz = -0.1 * env;
      if (progress < 0.55) headRz = -0.24 * env;

      rightLegT = {
        hipX: 0.16 * env,
        hipY: -0.66 * env,
        hipZ: legArc,
        kneeZ: -0.48 * env,
        ankleY: 0.34 * env,
        ankleZ: 0.2 * env,
        toeZ: 0.1 * env,
      };
      leftLegT = {
        hipX: -0.12 * env,
        hipY: 0,
        hipZ: 0.34 * env,
        kneeZ: -0.48 * env,
        ankleY: 0,
        ankleZ: 0.18 * env,
        toeZ: 0.14 * env,
      };
      lShX = -0.66 * env;
      lShZ = 0.36 * env;
      lFingerCurl = 0.14;
      rShX = 0.38 * env;
      rShZ = -0.3 * env;
    } else if (player.animAction === PlayerAnimAction.PASS_LOB) {
      // Weighted Whipped Cross / Lofted Pass: deep standing-leg anchor & lateral counter-tilt
      const arc = Math.sin(progress * Math.PI);
      const legSwing =
        progress < 0.34
          ? -0.84 * (progress / 0.34)
          : THREE.MathUtils.lerp(
              -0.84,
              1.18,
              Math.sin(((progress - 0.34) / 0.66) * (Math.PI / 2))
            ) *
            (1 - Math.max(0, (progress - 0.74) / 0.26));

      targetPelvisY -= 0.064 * arc;
      pelvisRx = -0.22 * arc;
      waistRx = -0.16 * arc;
      waistRz = 0.15 * arc;
      chestRy = 0.28 * arc;
      chestRz = 0.2 * arc;
      if (progress < 0.52) headRz = -0.22 * arc;

      rightLegT = {
        hipX: -0.12 * arc,
        hipY: 0.24 * arc,
        hipZ: legSwing,
        kneeZ: progress < 0.45 ? -1.18 * arc : -0.18 * arc,
        ankleY: 0.16 * arc,
        ankleZ: -0.28 * arc,
        toeZ: -0.16 * arc,
      };
      leftLegT = {
        hipX: -0.18 * arc,
        hipY: 0,
        hipZ: 0.42 * arc,
        kneeZ: -0.58 * arc,
        ankleY: 0,
        ankleZ: 0.24 * arc,
        toeZ: 0.16 * arc,
      };
      lShX = -0.92 * arc;
      lShZ = 0.54 * arc;
      lFingerCurl = 0.1;
    } else if (player.animAction === PlayerAnimAction.HEADER) {
      const snap =
        progress < 0.36
          ? -progress / 0.36
          : Math.sin(((progress - 0.36) / 0.64) * Math.PI);
      const airEnv = Math.sin(progress * Math.PI);

      waistRz = -snap * 0.24;
      chestRz = -snap * 0.32;
      neckRz = -snap * 0.35;
      headRz = -snap * 0.45;

      leftLegT = {
        hipX: -0.08 * airEnv,
        hipY: 0,
        hipZ: -0.2 * airEnv,
        kneeZ: -0.94 * airEnv,
        ankleY: 0,
        ankleZ: -0.25 * airEnv,
        toeZ: -0.15 * airEnv,
      };
      rightLegT = {
        hipX: 0.08 * airEnv,
        hipY: 0,
        hipZ: -0.28 * airEnv,
        kneeZ: -1.02 * airEnv,
        ankleY: 0,
        ankleZ: -0.25 * airEnv,
        toeZ: -0.15 * airEnv,
      };
      lShX = -0.74 * airEnv;
      rShX = 0.74 * airEnv;
      lShZ = -snap * 0.52;
      rShZ = -snap * 0.52;
      lElbZ = 0.68 * airEnv;
      rElbZ = 0.68 * airEnv;
      lFingerCurl = 0.15;
      rFingerCurl = 0.15;
    } else if (player.animAction === PlayerAnimAction.TRAP) {
      // Gravity-Weighted First-Touch Cushion Control ('foot' | 'thigh' | 'chest')
      const cushion = Math.sin(progress * Math.PI);
      // Recoil absorption: foot/body gives backward slightly with ball momentum!
      const absorb = progress < 0.45 ? Math.sin((progress / 0.45) * (Math.PI / 2)) : 1 - (progress - 0.45) / 0.55;

      if (player.trapStyle === 'chest') {
        // Thoracic chest cushion: knees bend into turf, chest arches back to deaden aerial ball
        targetPelvisY -= 0.054 * cushion;
        waistRz = 0.2 * absorb;
        chestRz = 0.3 * absorb;
        headRz = 0.18 * absorb;
        leftLegT = {
          hipX: -0.12 * cushion,
          hipY: 0,
          hipZ: 0.32 * cushion,
          kneeZ: -0.44 * cushion,
          ankleY: 0,
          ankleZ: 0.18 * cushion,
          toeZ: 0.1,
        };
        rightLegT = {
          hipX: 0.12 * cushion,
          hipY: 0,
          hipZ: 0.18 * cushion,
          kneeZ: -0.38 * cushion,
          ankleY: 0,
          ankleZ: 0.14 * cushion,
          toeZ: 0.1,
        };
        lShX = -0.82 * cushion;
        rShX = 0.82 * cushion;
        lShZ = -0.28 * absorb;
        rShZ = -0.28 * absorb;
        lFingerCurl = 0.12;
        rFingerCurl = 0.12;
      } else if (player.trapStyle === 'thigh') {
        // Mid-height thigh trap: anchored left plant leg, lifted right thigh cushions ball downward
        targetPelvisY -= 0.042 * cushion;
        waistRz = -0.1 * cushion;
        chestRz = -0.12 * cushion;
        headRz = -0.24 * cushion;
        rightLegT = {
          hipX: 0.08 * cushion,
          hipY: -0.14 * cushion,
          hipZ: (1.02 - 0.18 * absorb) * cushion,
          kneeZ: -1.24 * cushion,
          ankleY: 0,
          ankleZ: -0.16 * cushion,
          toeZ: 0,
        };
        leftLegT = {
          hipX: -0.1 * cushion,
          hipY: 0,
          hipZ: 0.26 * cushion,
          kneeZ: -0.42 * cushion,
          ankleY: 0,
          ankleZ: 0.18 * cushion,
          toeZ: 0.12,
        };
        lShX = -0.64 * cushion;
        rShX = 0.56 * cushion;
        lFingerCurl = 0.14;
        rFingerCurl = 0.14;
      } else {
        // Grounded medial-boot cushion trap: soft knee drop & yielding receiving ankle
        targetPelvisY -= 0.045 * cushion;
        waistRz = -0.06 * cushion;
        chestRz = -0.08 * cushion;
        headRz = -0.26 * cushion;
        rightLegT = {
          hipX: 0.12 * cushion,
          hipY: -0.44 * cushion,
          hipZ: (0.48 - 0.22 * absorb) * cushion,
          kneeZ: -0.68 * cushion,
          ankleY: 0.26 * cushion,
          ankleZ: 0.18 * cushion,
          toeZ: 0.08 * cushion,
        };
        leftLegT = {
          hipX: -0.1 * cushion,
          hipY: 0,
          hipZ: 0.28 * cushion,
          kneeZ: -0.44 * cushion,
          ankleY: 0,
          ankleZ: 0.18 * cushion,
          toeZ: 0.12 * cushion,
        };
        lShX = -0.52 * cushion;
        rShX = 0.46 * cushion;
        lFingerCurl = 0.18;
        rFingerCurl = 0.18;
      }
    } else if (player.animAction === PlayerAnimAction.SLIDE_TACKLE) {
      // Two-Phase Ground Sliding Tackle + Weighted Push-Off-Turf Standing Recovery!
      // Phase 1 (0..0.70): Full hip-drop turf skid, extended sweeping right boot, tucked left leg, turf brace hand
      // Phase 2 (0.70..1.0): Hand & trail-knee push torso forward and drive hips up off the grass under gravity!
      smoothRate = 24.0;
      if (progress < 0.7) {
        const slideIn = Math.min(1, progress / 0.18);
        targetPelvisY = THREE.MathUtils.lerp(0.85, 0.24, slideIn);
        pelvisRx = -0.52 * slideIn;
        pelvisRy = 0.24 * slideIn;
        pelvisRz = 0.96 * slideIn; // recline torso back onto hip!
        waistRz = 0.14 * slideIn;
        chestRz = -0.22 * slideIn; // crunch upper chest & head forward watching ball
        headRz = -0.35 * slideIn;

        // Extended sweeping lead right leg skimming across grass
        rightLegT = {
          hipX: 0.18 * slideIn,
          hipY: -0.28 * slideIn,
          hipZ: 0.34 * slideIn,
          kneeZ: -0.08 * slideIn,
          ankleY: 0.22 * slideIn,
          ankleZ: 0.24 * slideIn,
          toeZ: 0.12 * slideIn,
        };
        // Tucked figure-4 trail left leg underneath hip
        leftLegT = {
          hipX: -0.32 * slideIn,
          hipY: 0.35 * slideIn,
          hipZ: -0.12 * slideIn,
          kneeZ: -1.52 * slideIn,
          ankleY: 0,
          ankleZ: -0.32 * slideIn,
          toeZ: -0.15 * slideIn,
        };
        // Left hand braces down toward turf; right arm sweeps high for balance
        lShX = -0.78 * slideIn;
        lShZ = -0.62 * slideIn;
        lElbZ = 0.28 * slideIn;
        lFingerCurl = 0.05;
        rShX = 0.85 * slideIn;
        rShZ = 0.72 * slideIn;
        rElbZ = 0.52 * slideIn;
        rFingerCurl = 0.12;
      } else {
        // Weighted Get-Up Recovery: plant palm & knee, pitch chest forward over knees to stand up
        const upT = (progress - 0.7) / 0.3;
        const rise = upT * upT * (3 - 2 * upT);
        targetPelvisY = THREE.MathUtils.lerp(0.24, 0.81, rise);
        pelvisRx = -0.52 * (1 - rise);
        pelvisRy = 0.24 * (1 - rise);
        pelvisRz = THREE.MathUtils.lerp(0.96, -0.14, rise);
        waistRz = THREE.MathUtils.lerp(0.14, -0.24 * (1 - rise * 0.5), rise);
        chestRz = -0.28 * Math.sin(upT * Math.PI);

        rightLegT = {
          hipX: 0.1 * (1 - rise),
          hipY: 0,
          hipZ: THREE.MathUtils.lerp(0.34, 0.52 * (1 - rise * 0.6), rise),
          kneeZ: THREE.MathUtils.lerp(-0.08, -0.78 * (1 - rise * 0.65), rise),
          ankleY: 0,
          ankleZ: 0.22 * (1 - rise),
          toeZ: 0.18 * (1 - rise),
        };
        leftLegT = {
          hipX: -0.2 * (1 - rise),
          hipY: 0,
          hipZ: -0.22 * (1 - rise),
          kneeZ: THREE.MathUtils.lerp(-1.52, -0.38, rise),
          ankleY: 0,
          ankleZ: -0.15 * (1 - rise),
          toeZ: 0.28 * (1 - rise),
        };
        lShX = -0.55 * (1 - rise * 0.7);
        lShZ = -0.45 * (1 - rise);
        rShX = 0.55 * (1 - rise * 0.7);
      }
    } else if (player.animAction === PlayerAnimAction.LIGHT_TACKLE) {
      // Quick Standing Poke / Block Tackle Lunge
      const lunge = Math.sin(progress * Math.PI);
      targetPelvisY -= 0.15 * lunge;
      waistRz = -0.18 * lunge;
      chestRz = -0.2 * lunge;
      headRz = -0.2 * lunge;
      rightLegT = {
        hipX: 0.06 * lunge,
        hipY: -0.24 * lunge,
        hipZ: 0.94 * lunge,
        kneeZ: -0.18 * lunge,
        ankleY: 0.22 * lunge,
        ankleZ: 0.26 * lunge,
        toeZ: 0.14 * lunge,
      };
      leftLegT = {
        hipX: -0.1 * lunge,
        hipY: 0,
        hipZ: -0.52 * lunge,
        kneeZ: -0.88 * lunge,
        ankleY: 0,
        ankleZ: -0.18 * lunge,
        toeZ: 0.34 * lunge,
      };
      lShX = -0.68 * lunge;
      rShX = 0.58 * lunge;
      lFingerCurl = 0.15;
      rFingerCurl = 0.15;
    }
  }

  // 4. Apply Frame-Rate-Independent Smooth Damping Across All 24 Articulated Joints!
  const posK = 1 - Math.exp(-smoothRate * dt);
  rig.pelvisGroup.position.y += (targetPelvisY - rig.pelvisGroup.position.y) * posK;

  dampEuler(rig.pelvisGroup.rotation, pelvisRx, pelvisRy, pelvisRz, smoothRate, dt);
  dampEuler(rig.waistPivot.rotation, waistRx, waistRy, waistRz, smoothRate, dt);
  dampEuler(rig.chestPivot.rotation, chestRx, chestRy, chestRz, smoothRate, dt);
  dampEuler(rig.neckPivot.rotation, 0, 0, neckRz, smoothRate, dt);
  dampEuler(rig.headPivot.rotation, 0, headRy, headRz, 14.5, dt);

  dampEuler(rig.leftArm.claviclePivot.rotation, lClavX, lClavY, 0, smoothRate, dt);
  dampEuler(rig.rightArm.claviclePivot.rotation, rClavX, rClavY, 0, smoothRate, dt);
  dampEuler(rig.leftArm.shoulderPivot.rotation, lShX, lShY, lShZ, smoothRate, dt);
  dampEuler(rig.rightArm.shoulderPivot.rotation, rShX, rShY, rShZ, smoothRate, dt);
  dampEuler(rig.leftArm.elbowPivot.rotation, 0, lElbY, lElbZ, smoothRate, dt);
  dampEuler(rig.rightArm.elbowPivot.rotation, 0, rElbY, rElbZ, smoothRate, dt);
  dampEuler(rig.leftArm.wristPivot.rotation, lWristX, 0, lWristZ, smoothRate, dt);
  dampEuler(rig.rightArm.wristPivot.rotation, rWristX, 0, rWristZ, smoothRate, dt);
  dampEuler(rig.leftArm.fingersPivot.rotation, 0, 0, lFingerCurl, smoothRate, dt);
  dampEuler(rig.rightArm.fingersPivot.rotation, 0, 0, rFingerCurl, smoothRate, dt);

  dampEuler(
    rig.leftLeg.hipPivot.rotation,
    leftLegT.hipX,
    leftLegT.hipY,
    leftLegT.hipZ,
    smoothRate,
    dt
  );
  dampEuler(rig.leftLeg.kneePivot.rotation, 0, 0, leftLegT.kneeZ, smoothRate, dt);
  dampEuler(
    rig.leftLeg.anklePivot.rotation,
    0,
    leftLegT.ankleY,
    leftLegT.ankleZ,
    smoothRate,
    dt
  );
  dampEuler(rig.leftLeg.toePivot.rotation, 0, 0, leftLegT.toeZ, smoothRate, dt);

  dampEuler(
    rig.rightLeg.hipPivot.rotation,
    rightLegT.hipX,
    rightLegT.hipY,
    rightLegT.hipZ,
    smoothRate,
    dt
  );
  dampEuler(rig.rightLeg.kneePivot.rotation, 0, 0, rightLegT.kneeZ, smoothRate, dt);
  dampEuler(
    rig.rightLeg.anklePivot.rotation,
    0,
    rightLegT.ankleY,
    rightLegT.ankleZ,
    smoothRate,
    dt
  );
  dampEuler(rig.rightLeg.toePivot.rotation, 0, 0, rightLegT.toeZ, smoothRate, dt);
}
