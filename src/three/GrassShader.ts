import * as THREE from 'three';
import {
  CENTER_CIRCLE_RADIUS,
  GOAL_AREA_DEPTH,
  GOAL_AREA_WIDTH,
  PENALTY_ARC_RADIUS,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PENALTY_SPOT_DISTANCE,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PITCH_LENGTH,
  PITCH_LINE_WIDTH,
  PITCH_WIDTH,
} from '../game/constants';
import { createTurfScuffCanvasController } from '../upgrades/ui10/02B_Phase1B_TurfScuffs_GrassShader_Led_And_Index';
import {
  ScuffStampKind,
  Ui10VisualDynamicsRuntimeSoA,
} from '../upgrades/ui10/designerTypes';

export interface GrassPitchPlayerSample {
  pos: { x: number; y: number; z: number };
  vel?: { x: number; y: number; z: number };
  leftFootWorldPos?: { x: number; y: number; z: number };
  rightFootWorldPos?: { x: number; y: number; z: number };
}

export interface GrassPitchHandle {
  group: THREE.Group;
  update: (
    elapsed: number,
    ballPos: { x: number; y: number; z: number },
    surfacePreset?: number,
    players?: ReadonlyArray<GrassPitchPlayerSample>,
    isReplayMode?: boolean,
    ui10Rt?: Ui10VisualDynamicsRuntimeSoA,
    ballVel?: { x: number; y: number; z: number }
  ) => void;
  stampScuff: (
    worldX: number,
    worldZ: number,
    dirX: number,
    dirZ: number,
    intensity: number
  ) => void;
  clearScuffs: () => void;
  dispose: () => void;
}

interface TurfDetailTextureSet {
  bladeColorTex: THREE.CanvasTexture;
  roughnessTex: THREE.CanvasTexture;
  normalTex: THREE.DataTexture;
}

let _cachedTurfDetailHw: TurfDetailTextureSet | null = null;
let _cachedTurfDetailSw: TurfDetailTextureSet | null = null;
let _cachedPitchLinesHw: THREE.CanvasTexture | null = null;
let _cachedPitchLinesSw: THREE.CanvasTexture | null = null;

function createTurfDetailTextures(
  maxAnisotropy: number,
  isSoftwareGl = false
): TurfDetailTextureSet {
  const cached = isSoftwareGl ? _cachedTurfDetailSw : _cachedTurfDetailHw;
  if (cached) return cached;

  const size = isSoftwareGl ? 512 : 1024;
  const resScale = size / 512;
  const densityScale = isSoftwareGl ? 0.36 : 0.72;
  const mask = size - 1;
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;

  const colCanvas = document.createElement('canvas');
  colCanvas.width = size;
  colCanvas.height = size;
  const cCtx = colCanvas.getContext('2d')!;

  const heightCanvas = document.createElement('canvas');
  heightCanvas.width = size;
  heightCanvas.height = size;
  const hCtx = heightCanvas.getContext('2d')!;

  rCtx.fillStyle = 'rgb(226,226,226)';
  rCtx.fillRect(0, 0, size, size);
  cCtx.fillStyle = '#2b6822';
  cCtx.fillRect(0, 0, size, size);
  hCtx.fillStyle = 'rgb(88,88,88)';
  hCtx.fillRect(0, 0, size, size);

  let seed = 202609;
  const rand = (): number => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // 1. Sub-canopy root-thatch & championship hybrid Desso fiber weave (mean-centered on #2b6822, batched per hue bucket)
  const clumpColors = ['#1f5318', '#255d1d', '#2b6822', '#317227', '#367a2b'];
  const clumpHeights = [74, 88, 102, 116, 128];
  const clumpRoughs = [236, 230, 224, 218, 212];
  const clumpPerBucket = Math.round(148 * resScale);
  cCtx.globalAlpha = 0.30;
  hCtx.globalAlpha = 0.28;
  rCtx.globalAlpha = 0.24;
  for (let bIdx = 0; bIdx < clumpColors.length; bIdx++) {
    cCtx.fillStyle = clumpColors[bIdx];
    const hVal = clumpHeights[bIdx];
    const rVal = clumpRoughs[bIdx];
    hCtx.fillStyle = `rgb(${hVal},${hVal},${hVal})`;
    rCtx.fillStyle = `rgb(${rVal},${rVal},${rVal})`;
    cCtx.beginPath();
    hCtx.beginPath();
    rCtx.beginPath();
    for (let c = 0; c < clumpPerBucket; c++) {
      const cx = rand() * size;
      const cy = rand() * size;
      const rad = (5.2 + rand() * 16.5) * resScale;
      const rot = rand() * Math.PI;
      const rx = rad * (0.72 + rand() * 0.48);
      const ry = rad * (0.58 + rand() * 0.42);
      for (let ox = -1; ox <= 1; ox++) {
        const wx = cx + ox * size;
        if (wx + rad < 0 || wx - rad > size) continue;
        for (let oy = -1; oy <= 1; oy++) {
          const wy = cy + oy * size;
          if (wy + rad < 0 || wy - rad > size) continue;
          cCtx.moveTo(wx + rx, wy);
          cCtx.ellipse(wx, wy, rx, ry, rot, 0, Math.PI * 2);
          hCtx.moveTo(wx + rx * 0.84, wy);
          hCtx.ellipse(wx, wy, rx * 0.84, ry * 0.84, rot, 0, Math.PI * 2);
          rCtx.moveTo(wx + rad * 0.74, wy);
          rCtx.arc(wx, wy, rad * 0.74, 0, Math.PI * 2);
        }
      }
    }
    cCtx.fill();
    hCtx.fill();
    rCtx.fill();
  }
  cCtx.globalAlpha = 1.0;
  hCtx.globalAlpha = 1.0;
  rCtx.globalAlpha = 1.0;

  // 2. Six-tier botanical perennial ryegrass & fine fescue sward (deep sub-canopy root sheaths, 360° rosette clusters,
  // tapered curved leaf blades, raised central vascular mid-rib & dewy waxy cuticle specular tips; mean hue locked to #2b6822)
  const rootPalettes = [
    ['#194914', '#1d5017', '#21571a'],
    ['#1f5318', '#235a1b', '#27611f'],
    ['#255e1d', '#296521', '#2d6c24'],
    ['#2b6822', '#307026', '#347729'],
    ['#327428', '#377c2c', '#3c8430'],
    ['#39802d', '#3f8832', '#449136'],
  ];
  const tipPalettes = [
    ['#21571a', '#255e1e', '#296521'],
    ['#296521', '#2e6d24', '#337428'],
    ['#337528', '#387d2c', '#3e8530'],
    ['#3d832f', '#438c34', '#489438'],
    ['#469237', '#4c9b3c', '#52a341'],
    ['#4fa040', '#56a946', '#5db24b'],
  ];
  const counts = [
    Math.round(1450 * resScale * densityScale),
    Math.round(1620 * resScale * densityScale),
    Math.round(1680 * resScale * densityScale),
    Math.round(1520 * resScale * densityScale),
    Math.round(1320 * resScale * densityScale),
    Math.round(1080 * resScale * densityScale),
  ];
  const baseH = [86, 114, 144, 174, 204, 234];
  const baseR = [234, 220, 206, 192, 176, 160];
  const wrapPad = 22 * resScale;
  const maxInner = size - wrapPad;

  const appendCurvedBladeWrapped = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    by: number,
    cx1: number,
    cy1: number,
    ex: number,
    ey: number
  ): void => {
    if (bx > wrapPad && bx < maxInner && by > wrapPad && by < maxInner) {
      ctx.moveTo(bx, by);
      ctx.quadraticCurveTo(cx1, cy1, ex, ey);
      return;
    }
    const dcx = cx1 - bx;
    const dcy = cy1 - by;
    const dex = ex - bx;
    const dey = ey - by;
    for (let ox = -1; ox <= 1; ox++) {
      const sx = bx + ox * size;
      if (sx < -wrapPad || sx > size + wrapPad) continue;
      for (let oy = -1; oy <= 1; oy++) {
        const sy = by + oy * size;
        if (sy < -wrapPad || sy > size + wrapPad) continue;
        ctx.moveTo(sx, sy);
        ctx.quadraticCurveTo(sx + dcx, sy + dcy, sx + dex, sy + dey);
      }
    }
  };

  const maxBladesPerPass = Math.round(1700 * resScale * densityScale) * 7 + 16;
  const bxBuf = new Float32Array(maxBladesPerPass);
  const byBuf = new Float32Array(maxBladesPerPass);
  const mxBuf = new Float32Array(maxBladesPerPass);
  const myBuf = new Float32Array(maxBladesPerPass);
  const txBuf = new Float32Array(maxBladesPerPass);
  const tyBuf = new Float32Array(maxBladesPerPass);
  const colBucketBuf = new Uint8Array(maxBladesPerPass);

  cCtx.lineCap = 'butt';
  rCtx.lineCap = 'butt';
  hCtx.lineCap = 'butt';

  for (let pass = 0; pass < 6; pass++) {
    const rPal = rootPalettes[pass];
    const tPal = tipPalettes[pass];
    const passCount = counts[pass];
    let bladeTotal = 0;

    for (let t = 0; t < passCount; t++) {
      const tuftX = rand() * size;
      const tuftY = rand() * size;
      const blades = 3 + Math.floor(rand() * 4);
      const tuftSwirl = (rand() - 0.5) * 1.28;
      for (let b = 0; b < blades; b++) {
        const bx = (tuftX + (rand() - 0.5) * 5.4 * resScale + size) % size;
        const by = (tuftY + (rand() - 0.5) * 5.4 * resScale + size) % size;
        const angle = rand() * Math.PI * 2;
        const bladeLen = (5.0 + rand() * 9.2 - pass * 0.30) * resScale;
        const bend = ((rand() - 0.5) * 0.62 + tuftSwirl * 0.28) * bladeLen;
        const dirX = Math.cos(angle) * 0.84;
        const dirY = Math.sin(angle) * 0.84 - 0.32;
        const dx = dirX * bladeLen;
        const dy = dirY * bladeLen;

        bxBuf[bladeTotal] = bx;
        byBuf[bladeTotal] = by;
        mxBuf[bladeTotal] = bx + dx * 0.48 - dirY * bend * 0.46;
        myBuf[bladeTotal] = by + dy * 0.48 + dirX * bend * 0.46;
        txBuf[bladeTotal] = bx + dx;
        tyBuf[bladeTotal] = by + dy;
        colBucketBuf[bladeTotal] = Math.floor(rand() * 3);
        bladeTotal++;
      }
    }

    const lwBase = (2.15 - pass * 0.22) * (0.76 + 0.16 * resScale);
    const lwTip = lwBase * 0.52;

    for (let bucket = 0; bucket < 3; bucket++) {
      const hv = Math.min(255, baseH[pass] + bucket * 7);
      const rv = Math.max(138, baseR[pass] - bucket * 6);

      const strokeBladeBatch = (
        targetCtx: CanvasRenderingContext2D,
        startFrac: number,
        ctrlFrac: number
      ): void => {
        targetCtx.beginPath();
        let inBatch = 0;
        for (let i = 0; i < bladeTotal; i++) {
          if (colBucketBuf[i] !== bucket) continue;
          const bx = bxBuf[i];
          const by = byBuf[i];
          const mx = mxBuf[i];
          const my = myBuf[i];
          const tx = txBuf[i];
          const ty = tyBuf[i];
          if (startFrac === 0) {
            appendCurvedBladeWrapped(targetCtx, bx, by, mx, my, tx, ty);
          } else {
            appendCurvedBladeWrapped(
              targetCtx,
              bx + (mx - bx) * startFrac,
              by + (my - by) * startFrac,
              mx + (tx - mx) * ctrlFrac,
              my + (ty - my) * ctrlFrac,
              tx,
              ty
            );
          }
          inBatch++;
          if (inBatch >= 640) {
            targetCtx.stroke();
            targetCtx.beginPath();
            inBatch = 0;
          }
        }
        if (inBatch > 0) {
          targetCtx.stroke();
        }
      };

      // Height map: full blade sheath + elevated upper tip & crisp central vascular mid-rib
      hCtx.strokeStyle = `rgb(${hv},${hv},${hv})`;
      hCtx.lineWidth = lwBase;
      strokeBladeBatch(hCtx, 0, 0);

      if (pass >= 1) {
        const ribH = Math.min(255, hv + 22);
        hCtx.strokeStyle = `rgb(${ribH},${ribH},${ribH})`;
        hCtx.lineWidth = lwTip * 0.64;
        strokeBladeBatch(hCtx, 0.30, 0.22);
      }

      // Roughness map: waxy cuticle gloss along upper blade half
      rCtx.strokeStyle = `rgb(${rv},${rv},${rv})`;
      rCtx.lineWidth = lwBase;
      strokeBladeBatch(rCtx, 0, 0);

      if (pass >= 2) {
        const tipR = Math.max(124, rv - 22);
        rCtx.strokeStyle = `rgb(${tipR},${tipR},${tipR})`;
        rCtx.lineWidth = lwTip;
        strokeBladeBatch(rCtx, 0.40, 0.28);
      }

      // Albedo map: deeper chlorophyll root sheath transitioning to sunlit emerald blade tip (exact #2b6822 average!)
      cCtx.strokeStyle = rPal[bucket];
      cCtx.lineWidth = lwBase;
      strokeBladeBatch(cCtx, 0, 0);

      cCtx.strokeStyle = tPal[bucket];
      cCtx.lineWidth = lwTip;
      strokeBladeBatch(cCtx, 0.32, 0.22);
    }
  }

  // Seamless Tile Band-Removal Equalization: subtract residual low-frequency row/column mean drift so 52x33 tiling never produces subtle grid lines
  const colImg = cCtx.getImageData(0, 0, size, size);
  const cData = colImg.data;
  const rowMeanR = new Float32Array(size);
  const rowMeanG = new Float32Array(size);
  const rowMeanB = new Float32Array(size);
  const colMeanR = new Float32Array(size);
  const colMeanG = new Float32Array(size);
  const colMeanB = new Float32Array(size);
  let globR = 0;
  let globG = 0;
  let globB = 0;
  for (let y = 0; y < size; y++) {
    const yOff = y * size;
    for (let x = 0; x < size; x++) {
      const idx = (yOff + x) << 2;
      const r = cData[idx];
      const g = cData[idx + 1];
      const b = cData[idx + 2];
      rowMeanR[y] += r;
      rowMeanG[y] += g;
      rowMeanB[y] += b;
      colMeanR[x] += r;
      colMeanG[x] += g;
      colMeanB[x] += b;
      globR += r;
      globG += g;
      globB += b;
    }
  }
  const totalPx = size * size;
  globR /= totalPx;
  globG /= totalPx;
  globB /= totalPx;
  const invSize = 1.0 / size;
  for (let i = 0; i < size; i++) {
    rowMeanR[i] *= invSize;
    rowMeanG[i] *= invSize;
    rowMeanB[i] *= invSize;
    colMeanR[i] *= invSize;
    colMeanG[i] *= invSize;
    colMeanB[i] *= invSize;
  }
  // Exact #2b6822 base chlorophyll target RGB(43, 104, 34)
  const targetMeanR = 43.0;
  const targetMeanG = 104.0;
  const targetMeanB = 34.0;
  for (let y = 0; y < size; y++) {
    const yOff = y * size;
    const drRow = (rowMeanR[y] - globR) * 0.85;
    const dgRow = (rowMeanG[y] - globG) * 0.85;
    const dbRow = (rowMeanB[y] - globB) * 0.85;
    for (let x = 0; x < size; x++) {
      const idx = (yOff + x) << 2;
      const drCol = (colMeanR[x] - globR) * 0.85;
      const dgCol = (colMeanG[x] - globG) * 0.85;
      const dbCol = (colMeanB[x] - globB) * 0.85;
      cData[idx] = Math.max(0, Math.min(255, Math.round(cData[idx] - drRow - drCol + (targetMeanR - globR))));
      cData[idx + 1] = Math.max(0, Math.min(255, Math.round(cData[idx + 1] - dgRow - dgCol + (targetMeanG - globG))));
      cData[idx + 2] = Math.max(0, Math.min(255, Math.round(cData[idx + 2] - dbRow - dbCol + (targetMeanB - globB))));
    }
  }
  cCtx.putImageData(colImg, 0, 0);

  // High-definition Scharr 3x3 normal-map synthesis + packed 8-bit canopy height in Alpha channel for 4D parallax relief
  const hPixels = hCtx.getImageData(0, 0, size, size).data;
  const hRowMean = new Float32Array(size);
  const hColMean = new Float32Array(size);
  let hGlob = 0;
  for (let y = 0; y < size; y++) {
    const yOff = y * size;
    for (let x = 0; x < size; x++) {
      const hv = hPixels[(yOff + x) << 2];
      hRowMean[y] += hv;
      hColMean[x] += hv;
      hGlob += hv;
    }
  }
  hGlob /= totalPx;
  for (let i = 0; i < size; i++) {
    hRowMean[i] *= invSize;
    hColMean[i] *= invSize;
  }
  const hEq = new Float32Array(totalPx);
  for (let y = 0; y < size; y++) {
    const yOff = y * size;
    const hRowDrift = (hRowMean[y] - hGlob) * 0.85;
    for (let x = 0; x < size; x++) {
      const pIdx = yOff + x;
      const hColDrift = (hColMean[x] - hGlob) * 0.85;
      hEq[pIdx] = Math.max(0, Math.min(255, hPixels[pIdx << 2] - hRowDrift - hColDrift));
    }
  }

  const normalData = new Uint8Array(size * size * 4);
  const inv255 = 1.0 / 255.0;
  for (let y = 0; y < size; y++) {
    const ym1 = ((y - 1) & mask) * size;
    const y0 = y * size;
    const yp1 = ((y + 1) & mask) * size;
    for (let x = 0; x < size; x++) {
      const xm1 = (x - 1) & mask;
      const xp1 = (x + 1) & mask;
      const tl = hEq[ym1 + xm1] * inv255;
      const tc = hEq[ym1 + x] * inv255;
      const tr = hEq[ym1 + xp1] * inv255;
      const ml = hEq[y0 + xm1] * inv255;
      const mc = hEq[y0 + x] | 0;
      const mr = hEq[y0 + xp1] * inv255;
      const bl = hEq[yp1 + xm1] * inv255;
      const bc = hEq[yp1 + x] * inv255;
      const br = hEq[yp1 + xp1] * inv255;
      // Rotational-invariant Scharr weights (3, 10, 3) / 16 * crisp 3D vascular blade relief
      const dX = (3.0 * tr + 10.0 * mr + 3.0 * br - (3.0 * tl + 10.0 * ml + 3.0 * bl)) * 1.16;
      const dY = (3.0 * bl + 10.0 * bc + 3.0 * br - (3.0 * tl + 10.0 * tc + 3.0 * tr)) * 1.16;
      const inv = 1.0 / Math.sqrt(dX * dX + dY * dY + 1.0);
      const idx = (y0 + x) << 2;
      normalData[idx] = ((-dX * inv * 0.5 + 0.5) * 255 + 0.5) | 0;
      normalData[idx + 1] = ((dY * inv * 0.5 + 0.5) * 255 + 0.5) | 0;
      normalData[idx + 2] = ((inv * 0.5 + 0.5) * 255 + 0.5) | 0;
      normalData[idx + 3] = mc;
    }
  }

  const tileX = 52;
  const tileY = 33;
  const normalTex = new THREE.DataTexture(normalData, size, size, THREE.RGBAFormat);
  normalTex.wrapS = THREE.RepeatWrapping;
  normalTex.wrapT = THREE.RepeatWrapping;
  normalTex.repeat.set(tileX, tileY);
  normalTex.generateMipmaps = true;
  normalTex.minFilter = THREE.LinearMipmapLinearFilter;
  normalTex.magFilter = THREE.LinearFilter;
  normalTex.anisotropy = maxAnisotropy;
  normalTex.needsUpdate = true;

  const roughnessTex = new THREE.CanvasTexture(roughCanvas);
  roughnessTex.wrapS = THREE.RepeatWrapping;
  roughnessTex.wrapT = THREE.RepeatWrapping;
  roughnessTex.repeat.set(tileX, tileY);
  roughnessTex.anisotropy = maxAnisotropy;

  const bladeColorTex = new THREE.CanvasTexture(colCanvas);
  bladeColorTex.colorSpace = THREE.SRGBColorSpace;
  bladeColorTex.wrapS = THREE.RepeatWrapping;
  bladeColorTex.wrapT = THREE.RepeatWrapping;
  bladeColorTex.repeat.set(tileX, tileY);
  bladeColorTex.anisotropy = maxAnisotropy;

  const result: TurfDetailTextureSet = { bladeColorTex, roughnessTex, normalTex };
  if (isSoftwareGl) _cachedTurfDetailSw = result;
  else _cachedTurfDetailHw = result;
  return result;
}

function createPitchLinesTexture(
  maxAnisotropy: number,
  isSoftwareGl = false
): THREE.CanvasTexture {
  const cachedLines = isSoftwareGl ? _cachedPitchLinesSw : _cachedPitchLinesHw;
  if (cachedLines) return cachedLines;

  const totalW = PITCH_LENGTH + 12;
  const totalH = PITCH_WIDTH + 12;
  const pxPerM = isSoftwareGl ? 14 : 26;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(totalW * pxPerM);
  canvas.height = Math.round(totalH * pxPerM);
  const ctx = canvas.getContext('2d')!;
  const toX = (mx: number) => (mx / totalW + 0.5) * canvas.width;
  const toY = (mz: number) => (mz / totalH + 0.5) * canvas.height;
  const mX = (meters: number) => (meters / totalW) * canvas.width;
  const mY = (meters: number) => (meters / totalH) * canvas.height;

  // IFAB Law 1 / Master Spec Section 2.2 Boundary Inclusion Axiom:
  // Every 0.120m line belongs wholly to the area it bounds (stroke center inset by hw = 0.060m).
  const hw = PITCH_LINE_WIDTH * 0.5;
  const baseLineW = Math.max(2.4, mY(PITCH_LINE_WIDTH));
  ctx.lineJoin = 'miter';

  const drawAllMarkings = (lineWidthPx: number, strokeCol: string, fillCol: string): void => {
    ctx.strokeStyle = strokeCol;
    ctx.fillStyle = fillCol;
    ctx.lineWidth = lineWidthPx;

    ctx.strokeRect(
      toX(-PITCH_HALF_L + hw),
      toY(-PITCH_HALF_W + hw),
      mX(PITCH_LENGTH - PITCH_LINE_WIDTH),
      mY(PITCH_WIDTH - PITCH_LINE_WIDTH)
    );

    ctx.beginPath();
    ctx.moveTo(toX(0), toY(-PITCH_HALF_W + hw));
    ctx.lineTo(toX(0), toY(PITCH_HALF_W - hw));
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(toX(0), toY(0), mX(CENTER_CIRCLE_RADIUS - hw), 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(toX(0), toY(0), mX(0.11), 0, Math.PI * 2);
    ctx.fill();

    for (const side of [-1, 1]) {
      const spotX = side * (PITCH_HALF_L - PENALTY_SPOT_DISTANCE);
      const penBoxXMin = side === -1 ? -PITCH_HALF_L + hw : PITCH_HALF_L - PENALTY_BOX_DEPTH + hw;
      const goalAreaXMin = side === -1 ? -PITCH_HALF_L + hw : PITCH_HALF_L - GOAL_AREA_DEPTH + hw;

      ctx.strokeRect(
        toX(penBoxXMin),
        toY(-PENALTY_BOX_WIDTH * 0.5 + hw),
        mX(PENALTY_BOX_DEPTH - PITCH_LINE_WIDTH),
        mY(PENALTY_BOX_WIDTH - PITCH_LINE_WIDTH)
      );
      ctx.strokeRect(
        toX(goalAreaXMin),
        toY(-GOAL_AREA_WIDTH * 0.5 + hw),
        mX(GOAL_AREA_DEPTH - PITCH_LINE_WIDTH),
        mY(GOAL_AREA_WIDTH - PITCH_LINE_WIDTH)
      );

      ctx.beginPath();
      ctx.arc(toX(spotX), toY(0), mX(0.11), 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.beginPath();
      const boxOuterX = PITCH_HALF_L - PENALTY_BOX_DEPTH;
      ctx.rect(toX(-boxOuterX), toY(-PITCH_HALF_W), mX(boxOuterX * 2), mY(PITCH_WIDTH));
      ctx.clip();
      ctx.beginPath();
      ctx.arc(toX(spotX), toY(0), mX(PENALTY_ARC_RADIUS - hw), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(
      toX(-PITCH_HALF_L + PITCH_LINE_WIDTH),
      toY(-PITCH_HALF_W + PITCH_LINE_WIDTH),
      mX(PITCH_LENGTH - PITCH_LINE_WIDTH * 2),
      mY(PITCH_WIDTH - PITCH_LINE_WIDTH * 2)
    );
    ctx.clip();
    const cornerStrokeR = mX(1.0 - hw);
    const corners: readonly [number, number, number, number][] = [
      [-PITCH_HALF_L, -PITCH_HALF_W, 0, Math.PI * 0.5],
      [PITCH_HALF_L, -PITCH_HALF_W, Math.PI * 0.5, Math.PI],
      [PITCH_HALF_L, PITCH_HALF_W, Math.PI, Math.PI * 1.5],
      [-PITCH_HALF_L, PITCH_HALF_W, Math.PI * 1.5, Math.PI * 2],
    ];
    for (const [cx, cz, a0, a1] of corners) {
      ctx.beginPath();
      ctx.arc(toX(cx), toY(cz), cornerStrokeR, a0, a1);
      ctx.stroke();
    }
    ctx.restore();
  };

  // Dual-pass stadium spray-chalk profile: feathered mist halo on grass edges + dense lime-chalk core
  drawAllMarkings(baseLineW * 1.32, 'rgba(202, 214, 200, 0.24)', 'rgba(202, 214, 200, 0.28)');
  drawAllMarkings(baseLineW * 0.88, 'rgba(206, 216, 204, 0.66)', 'rgba(214, 224, 212, 0.72)');

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  if (isSoftwareGl) _cachedPitchLinesSw = tex;
  else _cachedPitchLinesHw = tex;
  return tex;
}

function createThreeBladeTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const angles = [0, (Math.PI * 2) / 3, (Math.PI * 4) / 3];
  for (let b = 0; b < 3; b++) {
    const c = Math.cos(angles[b]);
    const s = Math.sin(angles[b]);
    const lean = 0.028 + b * 0.004;
    const w = (lx: number, ly: number, lz: number): [number, number, number] => [lx * c - lz * s, ly, lx * s + lz * c];
    const p0L = w(-0.015, 0, 0.005); const p0R = w(0.015, 0, 0.005);
    const p1L = w(-0.010, 0.052, 0.005 + lean * 0.42); const p1R = w(0.010, 0.052, 0.005 + lean * 0.42);
    const tip = w(0, 0.095 * (0.94 + b * 0.05), 0.005 + lean);
    const n = w(0, 0.92, 0.39);
    const tri = (a: [number, number, number], d: [number, number, number], e: [number, number, number]) => {
      positions.push(a[0], a[1], a[2], d[0], d[1], d[2], e[0], e[1], e[2]);
      normals.push(n[0], n[1], n[2], n[0], n[1], n[2], n[0], n[1], n[2]);
    };
    tri(p0L, p0R, p1R); tri(p0L, p1R, p1L); tri(p1L, p1R, tip);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geo;
}

export function createGrassPitch(
  renderer: THREE.WebGLRenderer,
  isSoftwareGl: boolean
): GrassPitchHandle {
  const group = new THREE.Group();
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const totalW = PITCH_LENGTH + 12;
  const totalH = PITCH_WIDTH + 12;

  const { bladeColorTex, roughnessTex, normalTex } = createTurfDetailTextures(maxAniso, isSoftwareGl);
  const linesTex = createPitchLinesTexture(maxAniso, isSoftwareGl);
  const scuffCtrl = createTurfScuffCanvasController();

  // Zero-GC 44-cleat 4D footstep interaction buffer (left & right boot individually for all 22 athletes):
  // (cleatWorldX, cleatWorldZ, velX * groundedWeight, velZ * groundedWeight)
  const cleatTurfVecs: THREE.Vector4[] = [];
  for (let i = 0; i < 44; i++) {
    cleatTurfVecs.push(new THREE.Vector4(9999, 9999, 0, 0));
  }

  const grassUniforms = {
    uTime: { value: 0 },
    uBallPos: { value: new THREE.Vector3(0, 0.11, 0) },
    uBallVelXZ: { value: new THREE.Vector2(0, 0) },
    uLinesMap: { value: linesTex },
    uSurfacePreset: { value: 0 },
    uScuffTex: { value: scuffCtrl.texture },
    uCleatTurf: { value: cleatTurfVecs },
  };

  const turfGeo = new THREE.PlaneGeometry(totalW, totalH, 1, 1);
  turfGeo.rotateX(-Math.PI * 0.5);

  const turfMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: bladeColorTex,
    normalMap: normalTex,
    normalScale: new THREE.Vector2(1.94, 1.94),
    roughnessMap: roughnessTex,
    roughness: 0.77,
    metalness: 0.02,
    envMapIntensity: 0.28,
  });
  turfMat.customProgramCacheKey = () =>
    `ui10-turf-4d-botanical-v30-seamless-deepblade-${isSoftwareGl ? 'sw' : 'hw'}`;

  turfMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = grassUniforms.uTime;
    shader.uniforms.uBallPos = grassUniforms.uBallPos;
    shader.uniforms.uBallVelXZ = grassUniforms.uBallVelXZ;
    shader.uniforms.uLinesMap = grassUniforms.uLinesMap;
    shader.uniforms.uSurfacePreset = grassUniforms.uSurfacePreset;
    shader.uniforms.uScuffTex = grassUniforms.uScuffTex;
    shader.uniforms.uCleatTurf = grassUniforms.uCleatTurf;

    shader.vertexShader =
      'varying vec3 vPitchWorldPos;\nvarying vec2 vPitchUv;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvPitchUv = uv;\nvPitchWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'
      );

    shader.fragmentShader =
      `uniform float uTime;
       uniform vec3 uBallPos;
       uniform vec2 uBallVelXZ;
       uniform sampler2D uLinesMap;
       uniform float uSurfacePreset;
       uniform sampler2D uScuffTex;
       ${isSoftwareGl ? '' : 'uniform vec4 uCleatTurf[44];'}
       varying vec3 vPitchWorldPos;
       varying vec2 vPitchUv;
       float turfHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
       float turfNoise(vec2 p){
         vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
         return mix(mix(turfHash(i), turfHash(i + vec2(1.0, 0.0)), u.x), mix(turfHash(i + vec2(0.0, 1.0)), turfHash(i + vec2(1.0, 1.0)), u.x), u.y);
       }
       float turfFbm(vec2 p){
         float v = 0.0;
         float a = 0.55;
         mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
         for (int i = 0; i < ${isSoftwareGl ? 2 : 3}; i++) {
           v += a * turfNoise(p);
           p = rot * p * 2.13 + vec2(17.3, 9.1);
           a *= 0.5;
         }
         return v;
       }\n` +
      shader.fragmentShader
        .replace(
          '#include <map_fragment>',
          isSoftwareGl
            ? `#include <map_fragment>
           vec2 wp = vPitchWorldPos.xz;
           float pxFootprint = max(length(fwidth(wp)), 0.001);
           float midFade = 1.0 - smoothstep(0.22, 0.72, pxFootprint);
           vec3 viewDirW = normalize(cameraPosition - vPitchWorldPos);
           float breezeWave = sin(uTime * 1.35 + wp.x * 0.14 + wp.y * 0.11) * 0.64 + sin(uTime * 2.85 - wp.x * 0.19 + wp.y * 0.27) * 0.36;

           mat2 antiTileRot = mat2(0.766, -0.643, 0.643, 0.766);
           vec2 altBladeUv = antiTileRot * (vPitchUv * vec2(21.7, 13.9)) + vec2(0.37, 0.71);
           vec3 altBladeSample = texture2D(map, altBladeUv).rgb;
           diffuseColor.rgb = mix(diffuseColor.rgb, altBladeSample, 0.34 * midFade);

           float stripePhase = (wp.x + ${(PITCH_HALF_L).toFixed(4)}) / ${(PITCH_LENGTH / 22.0).toFixed(6)};
           float stripeWave = sin(stripePhase * 3.14159265);
           float stripeEdgeAA = max(0.055, pxFootprint * 0.42);
           float mowLong = smoothstep(-stripeEdgeAA, stripeEdgeAA, stripeWave);
           float insidePitch = (1.0 - smoothstep(${(PITCH_HALF_L - 0.04).toFixed(4)}, ${(PITCH_HALF_L + 0.06).toFixed(4)}, abs(wp.x))) * (1.0 - smoothstep(${(PITCH_HALF_W - 0.04).toFixed(4)}, ${(PITCH_HALF_W + 0.06).toFixed(4)}, abs(wp.y)));
           float apronBand = (1.0 - insidePitch);
           float mowSheen = ((mowLong - 0.5) * 0.18 + breezeWave * 0.018 * midFade) * insidePitch - apronBand * 0.03;

           vec2 toFragFromBall = wp - uBallPos.xz;
           float ballGroundContact = 1.0 - smoothstep(0.11, 0.38, uBallPos.y);
           float ballRingPart = ballGroundContact * exp(-dot(toFragFromBall, toFragFromBall) * 15.0);

           vec3 rootChlorophyll = diffuseColor.rgb * vec3(0.84, 0.90, 0.80);
           vec3 sunlitTip = diffuseColor.rgb * vec3(1.24, 1.22, 1.10);
           float lushMix = clamp(0.54 + mowSheen * 1.12 + ballRingPart * 0.08, 0.08, 0.99);
           vec3 grassCol = mix(rootChlorophyll, sunlitTip, lushMix);

           float grazingFresnel = pow(1.0 - clamp(viewDirW.y, 0.0, 1.0), 2.4);
           grassCol *= 1.0 + grazingFresnel * (0.055 + breezeWave * 0.018 * midFade);

           vec3 reverseMownTint = vec3(0.95, 0.98, 0.94);
           vec3 forwardMownTint = vec3(1.13, 1.12, 1.04);
           vec3 bandTint = mix(reverseMownTint, forwardMownTint, mowLong);
           grassCol *= mix(vec3(0.96, 0.99, 0.95), bandTint, insidePitch);

           vec4 chalk = texture2D(uLinesMap, vPitchUv);
           float effectiveChalkAlpha = clamp(chalk.a * 0.94, 0.0, 0.78);
           vec3 softChalkCol = vec3(0.63, 0.67, 0.62);
           grassCol = mix(grassCol, softChalkCol, effectiveChalkAlpha);
           diffuseColor.rgb = grassCol;`
            : `#include <map_fragment>
           vec2 wp = vPitchWorldPos.xz;
           float pxFootprint = max(length(fwidth(wp)), 0.001);
           float fineFade = 1.0 - smoothstep(0.068, 0.30, pxFootprint);
           float midFade = 1.0 - smoothstep(0.22, 0.72, pxFootprint);
           vec3 viewDirW = normalize(cameraPosition - vPitchWorldPos);

           // 4D Traveling Stadium Wind-Gust Field (anisotropic wave packets sweeping across grass tips, mean-zero hue)
           float gustMacro = sin(uTime * 1.35 + wp.x * 0.14 + wp.y * 0.11 + turfNoise(wp * 0.09 - vec2(uTime * 0.18, 0.0)) * 2.2);
           float gustMicro = sin(uTime * 2.85 - wp.x * 0.19 + wp.y * 0.27);
           float breezeWave = gustMacro * 0.64 + gustMicro * 0.36;

           // 4D View-Ray Volumetric Canopy Parallax Relief (reads botanical height from normalMap.a to separate upper tips from deeper sheaths)
           vec2 tileUv = vPitchUv * vec2(52.0, 33.0);
           float baseCanopyH = texture2D(normalMap, tileUv).a;
           vec2 raySlopeXZ = viewDirW.xz / max(viewDirW.y, 0.26);
           vec2 parallaxOff = (raySlopeXZ * ((baseCanopyH - 0.52) * 0.021) + vec2(breezeWave * 0.0048, gustMacro * 0.0034)) * fineFade;
           vec3 parallaxTipSample = texture2D(map, tileUv + parallaxOff).rgb;
           float upperCanopyH = texture2D(normalMap, tileUv + parallaxOff * 1.35).a;
           float canopyDepthRelief = ((upperCanopyH - 0.56) * 0.27 + (upperCanopyH - baseCanopyH) * 0.36) * fineFade;
           diffuseColor.rgb = mix(diffuseColor.rgb, parallaxTipSample, 0.48 * fineFade);

           // Dual-scale rotated + tertiary irrational grass-blade cross-sampling eliminates any tile repetition or rectilinear lines
           mat2 antiTileRot = mat2(0.766, -0.643, 0.643, 0.766);
           vec2 altBladeUv = antiTileRot * (vPitchUv * vec2(21.7, 13.9)) + vec2(0.37, 0.71);
           vec3 altBladeSample = texture2D(map, altBladeUv).rgb;
           mat2 antiTileRot2 = mat2(-0.469, 0.883, -0.883, -0.469);
           vec2 thirdBladeUv = antiTileRot2 * (vPitchUv * vec2(34.3, 22.1)) + vec2(0.61, 0.19);
           vec3 thirdBladeSample = texture2D(map, thirdBladeUv).rgb;
           diffuseColor.rgb = mix(diffuseColor.rgb, mix(altBladeSample, thirdBladeSample, 0.44), 0.36 * midFade);

           // Multi-scale combed perennial ryegrass blade fibers + 4D wind tip sway
           vec2 windBendOff = vec2(breezeWave * 0.058, gustMacro * 0.038);
           float fiberA = turfNoise(vec2(wp.x * 28.0 + wp.y * 5.4, wp.y * 38.0 - wp.x * 4.0) + windBendOff);
           float fiberB = turfNoise(vec2(wp.x * 42.0 - wp.y * 6.2, wp.y * 25.0 + wp.x * 5.0) - windBendOff * 0.7);
           float microBladeTip = turfNoise(wp * 94.0 + windBendOff * 1.45);
           float fineFibers = ((fiberA * 0.41 + fiberB * 0.31 + microBladeTip * 0.28) - 0.5) * fineFade;

           // Decimeter-to-meter living ryegrass sod tuft detail
           vec2 warpedWp = wp + vec2(turfNoise(wp * 0.88) - 0.5, turfNoise(wp * 0.88 + vec2(11.7, 5.3)) - 0.5) * 0.48;
           float sodTufts = (turfFbm(warpedWp * 2.65) - 0.48) * midFade;
           float meadowGrain = (turfFbm(warpedWp * 0.76 + vec2(4.2, 8.6)) - 0.48);

           // Classic realistic 22-band stadium mower stripes (NO horizontal/diagonal lateralRoll grid lines!)
           float stripePhase = (wp.x + ${(PITCH_HALF_L).toFixed(4)}) / ${(PITCH_LENGTH / 22.0).toFixed(6)};
           float stripeWave = sin(stripePhase * 3.14159265);
           float stripeEdgeAA = max(0.055, pxFootprint * 0.42);
           float mowLong = smoothstep(-stripeEdgeAA, stripeEdgeAA, stripeWave);
           float insidePitch = (1.0 - smoothstep(${(PITCH_HALF_L - 0.04).toFixed(4)}, ${(PITCH_HALF_L + 0.06).toFixed(4)}, abs(wp.x))) * (1.0 - smoothstep(${(PITCH_HALF_W - 0.04).toFixed(4)}, ${(PITCH_HALF_W + 0.06).toFixed(4)}, abs(wp.y)));
           float apronBand = (1.0 - insidePitch);
           float mowSheen = ((mowLong - 0.5) * 0.18 + breezeWave * 0.018 * midFade) * insidePitch - apronBand * 0.03;

           // Pure isotropic circular ball-contact turf parting only (zero linear trail/wake streaks, zero shadow!)
           vec2 toFragFromBall = wp - uBallPos.xz;
           float ballDistXZ = length(toFragFromBall);
           float ballGroundContact = 1.0 - smoothstep(0.11, 0.38, uBallPos.y);
           float ballRingPart = ballGroundContact * exp(-ballDistXZ * ballDistXZ * 15.0);

           float cleatCombedSheen = 0.0;
           if (fineFade > 0.02) {
             for (int cIdx = 0; cIdx < 44; cIdx++) {
               vec4 cTurf = uCleatTurf[cIdx];
               vec2 cDelta = wp - cTurf.xy;
               float cDistSq = dot(cDelta, cDelta);
               if (cDistSq < 0.36) {
                 cleatCombedSheen = max(cleatCombedSheen, exp(-cDistSq * 21.0) * 0.58);
               }
             }
           }

           // Lighter natural multi-tone stadium emerald sward (preserves #2b6822 base with crisp botanical contrast)
           vec3 rootChlorophyll = diffuseColor.rgb * vec3(0.84, 0.90, 0.80);
           vec3 sunlitTip = diffuseColor.rgb * vec3(1.24, 1.22, 1.10);
           float lushMix = clamp(0.54 + fineFibers * 0.78 + canopyDepthRelief * 1.38 + sodTufts * 0.46 + meadowGrain * 0.17 + mowSheen * 1.12 + (ballRingPart * 0.08 + cleatCombedSheen * 0.06) * fineFade, 0.08, 0.99);
           vec3 grassCol = mix(rootChlorophyll, sunlitTip, lushMix);

           // Grazing-angle chlorophyll leaf-cuticle backlight sheen
           float grazingFresnel = pow(1.0 - clamp(viewDirW.y, 0.0, 1.0), 2.4);
           grassCol *= 1.0 + grazingFresnel * (0.055 + breezeWave * 0.018 * midFade);

           // Crisp forward-mown vs reverse-mown natural stadium stripes
           vec3 reverseMownTint = vec3(0.95, 0.98, 0.94);
           vec3 forwardMownTint = vec3(1.13, 1.12, 1.04);
           vec3 bandTint = mix(reverseMownTint, forwardMownTint, mowLong);
           grassCol *= mix(vec3(0.96, 0.99, 0.95), bandTint, insidePitch);

           // Crisp weathered lime-chalk markings where grass blade tips poke naturally through chalk borders
           vec4 chalk = texture2D(uLinesMap, vPitchUv);
           float bladeBreakthrough = smoothstep(-0.32, 0.28, fineFibers + canopyDepthRelief * 0.5 + sodTufts * 0.35);
           float effectiveChalkAlpha = clamp(chalk.a * (0.86 + 0.24 * bladeBreakthrough), 0.0, 0.78);
           float chalkBladeTex = clamp(0.89 + fineFibers * 0.22 + sodTufts * 0.09, 0.80, 1.05);
           vec3 softChalkCol = vec3(0.63, 0.67, 0.62) * chalkBladeTex;
           grassCol = mix(grassCol, softChalkCol, effectiveChalkAlpha);
           diffuseColor.rgb = grassCol;`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          isSoftwareGl
            ? `#include <roughnessmap_fragment>
           float mowRoughStripe = smoothstep(-0.10, 0.10, sin((vPitchWorldPos.x + ${(PITCH_HALF_L).toFixed(4)}) * (3.14159265 / ${(PITCH_LENGTH / 22.0).toFixed(6)})));
           roughnessFactor = clamp(roughnessFactor * (0.91 - 0.10 * mowRoughStripe), 0.44, 0.94);`
            : `#include <roughnessmap_fragment>
           float mowRoughStripe = smoothstep(-0.10, 0.10, sin((vPitchWorldPos.x + ${(PITCH_HALF_L).toFixed(4)}) * (3.14159265 / ${(PITCH_LENGTH / 22.0).toFixed(6)})));
           float sheenRough = turfNoise(vPitchWorldPos.xz * 3.4);
           float cuticleMicroRough = (turfNoise(vPitchWorldPos.xz * 52.0) - 0.5) * 0.14 * (1.0 - smoothstep(0.06, 0.34, max(length(fwidth(vPitchWorldPos.xz)), 0.001)));
           vec2 bOffR = vPitchWorldPos.xz - uBallPos.xz;
           float bGroundR = 1.0 - smoothstep(0.11, 0.38, uBallPos.y);
           float cleatFlattenSheen = 0.0;
           for (int cIdx = 0; cIdx < 44; cIdx++) {
             vec4 cTurfR = uCleatTurf[cIdx];
             vec2 cOffR = vPitchWorldPos.xz - cTurfR.xy;
             float cSqR = dot(cOffR, cOffR);
             if (cSqR < 0.36) {
               cleatFlattenSheen = max(cleatFlattenSheen, exp(-cSqR * 21.0) * 0.10);
             }
           }
           float bFlattenSheen = (bGroundR * exp(-dot(bOffR, bOffR) * 15.0) * 0.15 + cleatFlattenSheen);
           roughnessFactor = clamp(roughnessFactor * (0.87 + 0.09 * sheenRough + cuticleMicroRough - 0.10 * mowRoughStripe - bFlattenSheen), 0.44, 0.94);`
        )
        .replace(
          '#include <normal_fragment_maps>',
          isSoftwareGl
            ? `#include <normal_fragment_maps>`
            : `#include <normal_fragment_maps>
           // 4D Botanical Micro-Blade Rib Relief + Decimeter Sward Tuft Relief + Wind-Gust Lean + Isotropic Ball/Cleat Parting (zero wakes, zero shadows)
           float pxFpN = max(length(fwidth(vPitchWorldPos.xz)), 0.001);
           float detailWeightN = 1.0 - smoothstep(0.078, 0.38, pxFpN);
           if (detailWeightN > 0.01) {
             float gustN = sin(uTime * 1.35 + vPitchWorldPos.x * 0.14 + vPitchWorldPos.z * 0.11) * 0.65 + sin(uTime * 2.85 - vPitchWorldPos.x * 0.19 + vPitchWorldPos.z * 0.27) * 0.35;
             float ribNx = turfNoise(vec2(vPitchWorldPos.x * 68.0 + gustN * 0.08, vPitchWorldPos.z * 46.0)) - 0.5;
             float ribNz = turfNoise(vec2(vPitchWorldPos.x * 46.0, vPitchWorldPos.z * 68.0 + gustN * 0.06)) - 0.5;
             float clumpNx = turfNoise(vPitchWorldPos.xz * 14.5 + vec2(3.1, 7.4)) - 0.5;
             float clumpNz = turfNoise(vPitchWorldPos.xz * 14.5 + vec2(11.8, 2.3)) - 0.5;
             vec3 totalWorldTilt = vec3(gustN * 0.09 + ribNx * 0.37 + clumpNx * 0.21, 0.0, gustN * 0.055 + ribNz * 0.37 + clumpNz * 0.21);

             vec2 ballDeltaXZ = vPitchWorldPos.xz - uBallPos.xz;
             float ballDistSq = dot(ballDeltaXZ, ballDeltaXZ);
             float ballGnd01 = 1.0 - smoothstep(0.11, 0.36, uBallPos.y);
             float ballNear01 = ballGnd01 * exp(-ballDistSq * 16.5);
             if (ballNear01 > 0.004 && ballDistSq > 1e-6) {
               vec2 pushDirXZ = ballDeltaXZ * inversesqrt(ballDistSq);
               totalWorldTilt += vec3(pushDirXZ.x, 0.0, pushDirXZ.y) * (ballNear01 * 0.50);
             }

             for (int cIdx = 0; cIdx < 44; cIdx++) {
               vec4 cTurfN = uCleatTurf[cIdx];
               vec2 cDeltaN = vPitchWorldPos.xz - cTurfN.xy;
               float cDistSqN = dot(cDeltaN, cDeltaN);
               if (cDistSqN < 0.52 && cDistSqN > 1e-6) {
                 float cNear01 = exp(-cDistSqN * 20.0);
                 vec2 cPushXZ = cDeltaN * inversesqrt(cDistSqN);
                 totalWorldTilt += vec3(cPushXZ.x, 0.0, cPushXZ.y) * (cNear01 * 0.36);
               }
             }

             vec3 viewTilt = (viewMatrix * vec4(totalWorldTilt * detailWeightN, 0.0)).xyz;
             normal = normalize(normal + viewTilt);
           }`
        );
  };

  const turfMesh = new THREE.Mesh(turfGeo, turfMat);
  // Strictly zero cast shadows on grass per user requirement
  turfMesh.receiveShadow = false;
  group.add(turfMesh);
  void createThreeBladeTuftGeometry;

  return {
    group,
    update(elapsed, ballPos, surfacePreset = 0, players, _isReplayMode = false, _ui10Rt, ballVel) {
      grassUniforms.uTime.value = elapsed;
      grassUniforms.uBallPos.value.set(ballPos.x, ballPos.y, ballPos.z);
      if (ballVel) {
        grassUniforms.uBallVelXZ.value.set(ballVel.x, ballVel.z);
      } else {
        grassUniforms.uBallVelXZ.value.set(0, 0);
      }
      grassUniforms.uSurfacePreset.value = surfacePreset;
      const pCount = players ? Math.min(22, players.length) : 0;
      for (let i = 0; i < 22; i++) {
        const dstL = cleatTurfVecs[i * 2];
        const dstR = cleatTurfVecs[i * 2 + 1];
        if (i < pCount) {
          const pl = players![i];
          const vx = pl.vel ? pl.vel.x : 0;
          const vz = pl.vel ? pl.vel.z : 0;
          const lf = pl.leftFootWorldPos;
          const rf = pl.rightFootWorldPos;
          if (lf && lf.y <= 0.15 && pl.pos.y <= 0.24) {
            dstL.set(lf.x, lf.z, vx, vz);
          } else if (!lf && pl.pos.y <= 0.14) {
            dstL.set(pl.pos.x, pl.pos.z, vx, vz);
          } else {
            dstL.set(9999, 9999, 0, 0);
          }
          if (rf && rf.y <= 0.15 && pl.pos.y <= 0.24) {
            dstR.set(rf.x, rf.z, vx, vz);
          } else {
            dstR.set(9999, 9999, 0, 0);
          }
        } else {
          dstL.set(9999, 9999, 0, 0);
          dstR.set(9999, 9999, 0, 0);
        }
      }
      void ScuffStampKind;
    },
    stampScuff(_worldX, _worldZ, _dirX, _dirZ, _intensity) {
      // Grass stays clean uniform light green without dark mud/scuff marks
    },
    clearScuffs() {
      scuffCtrl.clear();
    },
    dispose() {
      turfGeo.dispose(); turfMat.dispose();
      scuffCtrl.dispose();
    },
  };
}
