import { computePlayerTopSprintSpeedMps } from '../biomechanics';
import { GOAL_HALF_W, PENALTY_BOX_WIDTH, PITCH_HALF_L, PITCH_HALF_W } from '../constants';
import { clamp, getAttackDir, wrapAngle } from '../physics';
import { getOrCreateRealismRuntime, getPlayerSlot } from '../realismRuntime';
import { isPlayerSentOff } from '../refereeFSM';
import { readLiveSkillsZeroGC } from '../skills';
import { MatchEngineState, PlayerRole, PlayerState, TeamSide } from '../types';
import { computeDynamicEPV } from './creativity';
import { sampleCachedPPCF } from './spatial';
import { AIBrainRuntime, getGlobalSlot } from './types';

export const SCAN_SECTOR_COUNT = 16;
const SECTOR_RAD = (Math.PI * 2) / SCAN_SECTOR_COUNT;
const INV_SECTOR_RAD = 1.0 / SECTOR_RAD;

const _sectorCos = new Float32Array(SCAN_SECTOR_COUNT);
const _sectorSin = new Float32Array(SCAN_SECTOR_COUNT);
for (let s = 0; s < SCAN_SECTOR_COUNT; s++) {
  const ang = -Math.PI + s * SECTOR_RAD;
  _sectorCos[s] = Math.cos(ang);
  _sectorSin[s] = Math.sin(ang);
}

/**
 * Zero-GC 22-Player x 16-Sector Mathematical & Physical Spatial Perception Brain:
 * Grounded in peer-reviewed football science & sports analytics:
 * 1. Geir Jordet Visual Exploratory Activity ("Scanning"):
 *    - Role-, congestion-, & duel-pressure-calibrated head-turn frequency (0.38..0.92 Hz; central CM/CB scan
 *      most frequently in 360° traffic), scaled by player `spatialIq`.
 *    - Strict Jordet Pass-Trigger Timing Law: players scan BEFORE the pass is struck, and immediately
 *      lock foveal gaze onto the ball whenever a teammate winds up a kick or a fast pass travels toward
 *      their zone, accumulating `preReceiveScanQuality22` [0..1].
 * 2. Spearman Potential Pitch Control Field (PPCF) & Off-Ball Scoring Opportunity (OBSO) +
 *    Fernández & Bornn (2018) Anisotropic Velocity-Elongated Space Creation:
 *    - Evaluates `sectorOBSO352 = P(Transition) * P(Control | PPCF) * P(Score | EPV)` across all 16
 *      polar sectors with binocular foveal FOV (±62°), peripheral awareness (±102°), and memory decay.
 *    - Cover-shadow cone detection + blind-side dismarking escape angle + Guardiola "perfilarse" open-hip yaw.
 * 3. Kinematic Time-to-Intercept (`T_exp`), 1v1 Goalkeeper Angle-Bisector Breakaway & 2v1 "Sweaty Goal" Solver:
 *    - Computes defender reaction + COD turn deceleration + sprint intercept times (`T_exp,def` vs
 *      `T_exp,carrier`), post-to-post angle-bisector uncovered goal windows, and unblocked 2v1 square tap-in xG
 *      so breakaway attackers NEVER turn back or pass backward when only the goalkeeper remains ahead.
 */
export interface ScanningPerceptionSoA {
  initialized: boolean;
  sectorFreeDist352: Float32Array;
  sectorThreat352: Float32Array;
  sectorEPV352: Float32Array;
  sectorOBSO352: Float32Array;
  sectorFreshness352: Float32Array;

  saccadeTimer22: Float32Array;
  targetHeadYaw22: Float32Array;
  targetHeadPitch22: Float32Array;
  worldGazeYaw22: Float32Array;
  scanFrequencyHz22: Float32Array;
  preReceiveScanQuality22: Float32Array;

  bestOpenSpaceYaw22: Float32Array;
  bestOpenSpaceDist22: Float32Array;
  bestOpenSpaceScore22: Float32Array;

  bestOBSOYaw22: Float32Array;
  bestOBSODist22: Float32Array;
  bestOBSOScore22: Float32Array;

  // 4-Probe Scanned Opportunity Pockets: 0=NONE, 1=BLIND_SIDE_SEAM, 2=HALF_SPACE, 3=WEAK_SIDE_SWITCH, 4=ZONE14_CUTBACK
  bestOppPocketX22: Float32Array;
  bestOppPocketZ22: Float32Array;
  bestOppPocketScore22: Float32Array;
  bestOppPocketKind22: Uint8Array;

  inCoverShadow22: Uint8Array;
  coverShadowEscapeYaw22: Float32Array;
  perfilarseOpenYaw22: Float32Array;

  outfieldBlockersToGoal22: Uint8Array;
  isBreakaway1v1Gk22: Uint8Array;
  optimalBreakawayAimYaw22: Float32Array;
  distToOppGk22: Float32Array;
  gkRushOutDepth22: Float32Array;
  openGoalSolidAngle22: Float32Array;
  gkAngleBisectorOffset22: Float32Array;
  preferNearOrFarCornerSign22: Int8Array;
  sweatySquareMateSlot22: Int8Array;
  sweatySquareExpectedXG22: Float32Array;
  updateEpoch: number;
}

const _scanningByRuntime = new WeakMap<AIBrainRuntime, ScanningPerceptionSoA>();

// Zero-GC scratch buffers for Fernández & Bornn (2018) anisotropic opponent influence kernels
const _oppMuX22 = new Float32Array(22);
const _oppMuZ22 = new Float32Array(22);
const _oppDirX22 = new Float32Array(22);
const _oppDirZ22 = new Float32Array(22);
const _oppInvSigParSq22 = new Float32Array(22);
const _oppInvSigPerpSq22 = new Float32Array(22);
const _oppActive22 = new Uint8Array(22);
const _nearOppSlots = new Uint8Array(11);

export function getScanningPerceptionZeroGC(rt: AIBrainRuntime): ScanningPerceptionSoA {
  let s = _scanningByRuntime.get(rt);
  if (!s) {
    s = {
      initialized: false,
      sectorFreeDist352: new Float32Array(22 * SCAN_SECTOR_COUNT),
      sectorThreat352: new Float32Array(22 * SCAN_SECTOR_COUNT),
      sectorEPV352: new Float32Array(22 * SCAN_SECTOR_COUNT),
      sectorOBSO352: new Float32Array(22 * SCAN_SECTOR_COUNT),
      sectorFreshness352: new Float32Array(22 * SCAN_SECTOR_COUNT),
      saccadeTimer22: new Float32Array(22),
      targetHeadYaw22: new Float32Array(22),
      targetHeadPitch22: new Float32Array(22),
      worldGazeYaw22: new Float32Array(22),
      scanFrequencyHz22: new Float32Array(22),
      preReceiveScanQuality22: new Float32Array(22),
      bestOpenSpaceYaw22: new Float32Array(22),
      bestOpenSpaceDist22: new Float32Array(22),
      bestOpenSpaceScore22: new Float32Array(22),
      bestOBSOYaw22: new Float32Array(22),
      bestOBSODist22: new Float32Array(22),
      bestOBSOScore22: new Float32Array(22),
      bestOppPocketX22: new Float32Array(22),
      bestOppPocketZ22: new Float32Array(22),
      bestOppPocketScore22: new Float32Array(22),
      bestOppPocketKind22: new Uint8Array(22),
      inCoverShadow22: new Uint8Array(22),
      coverShadowEscapeYaw22: new Float32Array(22),
      perfilarseOpenYaw22: new Float32Array(22),
      outfieldBlockersToGoal22: new Uint8Array(22),
      isBreakaway1v1Gk22: new Uint8Array(22),
      optimalBreakawayAimYaw22: new Float32Array(22),
      distToOppGk22: new Float32Array(22),
      gkRushOutDepth22: new Float32Array(22),
      openGoalSolidAngle22: new Float32Array(22),
      gkAngleBisectorOffset22: new Float32Array(22),
      preferNearOrFarCornerSign22: new Int8Array(22),
      sweatySquareMateSlot22: new Int8Array(22),
      sweatySquareExpectedXG22: new Float32Array(22),
      updateEpoch: 0,
    };
    s.sectorFreeDist352.fill(16.0);
    s.sectorFreshness352.fill(0.75);
    s.preReceiveScanQuality22.fill(0.55);
    s.scanFrequencyHz22.fill(0.65);
    s.distToOppGk22.fill(40.0);
    s.preferNearOrFarCornerSign22.fill(1);
    s.sweatySquareMateSlot22.fill(-1);
    _scanningByRuntime.set(rt, s);
  }
  return s;
}

function computeSectorBoundaryDist(
  px: number,
  pz: number,
  cx: number,
  cz: number,
  attackDir: number,
  maxProbe: number
): number {
  let maxDist = maxProbe;
  const marginX = PITCH_HALF_L - 2.8;
  const marginZ = PITCH_HALF_W - 2.8;

  if (cx > 0.04) {
    const rawToLine = (PITCH_HALF_L - px) / cx;
    const zAtGoal = pz + cz * Math.max(0, rawToLine);
    if (attackDir > 0 && Math.abs(zAtGoal) <= GOAL_HALF_W + 2.8) {
      maxDist = Math.min(maxDist, Math.max(0, (PITCH_HALF_L + 2.5 - px) / cx));
    } else {
      maxDist = Math.min(maxDist, Math.max(0, (marginX - px) / cx));
    }
  } else if (cx < -0.04) {
    const rawToLine = (-PITCH_HALF_L - px) / cx;
    const zAtGoal = pz + cz * Math.max(0, rawToLine);
    if (attackDir < 0 && Math.abs(zAtGoal) <= GOAL_HALF_W + 2.8) {
      maxDist = Math.min(maxDist, Math.max(0, (-PITCH_HALF_L - 2.5 - px) / cx));
    } else {
      maxDist = Math.min(maxDist, Math.max(0, (-marginX - px) / cx));
    }
  }

  if (cz > 0.04) {
    maxDist = Math.min(maxDist, Math.max(0, (marginZ - pz) / cz));
  } else if (cz < -0.04) {
    maxDist = Math.min(maxDist, Math.max(0, (-marginZ - pz) / cz));
  }

  return clamp(maxDist, 0, maxProbe);
}

/**
 * Evaluates Spearman kinematic Time-to-Intercept (`T_exp`) breakaway topology,
 * 1v1 Goalkeeper Post-to-Post Angle-Bisector geometry, and 2v1 "Sweaty Goal" square-pass xG (Zero-GC).
 */
export function evaluateTopologicalBreakawayZeroGC(
  p: PlayerState,
  state: MatchEngineState,
  scanOut?: ScanningPerceptionSoA,
  slotOverride = -1,
  evaluateSquarePass = true
): boolean {
  const slot = slotOverride >= 0 ? slotOverride : getGlobalSlot(p);
  if (p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) {
    if (scanOut && slot >= 0 && slot < 22) {
      scanOut.outfieldBlockersToGoal22[slot] = 9;
      scanOut.isBreakaway1v1Gk22[slot] = 0;
    }
    return false;
  }

  const dir = getAttackDir(p.team);
  const oppGoalX = dir * PITCH_HALF_L;
  if (p.pos.x * dir < -18.0) {
    if (scanOut && slot >= 0 && slot < 22) {
      scanOut.outfieldBlockersToGoal22[slot] = 9;
      scanOut.isBreakaway1v1Gk22[slot] = 0;
    }
    return false;
  }

  const dgx = oppGoalX - p.pos.x;
  const distGoalCenter = Math.sqrt(dgx * dgx + p.pos.z * p.pos.z);
  const finishDepth = Math.min(12.2, Math.max(3.8, Math.abs(dgx) * 0.34));
  const finishSpotX = oppGoalX - dir * finishDepth;
  const finishSpotZ = clamp(p.pos.z * 0.26, -GOAL_HALF_W * 0.72, GOAL_HALF_W * 0.72);
  const dxPath = finishSpotX - p.pos.x;
  const dzPath = finishSpotZ - p.pos.z;
  const pathLen = Math.sqrt(dxPath * dxPath + dzPath * dzPath);
  const uPx = pathLen > 0.25 ? dxPath / pathLen : dir;
  const uPz = pathLen > 0.25 ? dzPath / pathLen : 0;

  const carrierVmax = Math.max(5.8, computePlayerTopSprintSpeedMps(p, state.ball.ownerId === p.id));
  const carrierCurAlong = Math.max(0, p.vel.x * uPx + p.vel.z * uPz);
  const carrierAccelPenalty = Math.max(0, (carrierVmax - carrierCurAlong) * 0.045);

  let interceptableOutfieldOpps = 0;
  let oppGk: PlayerState | null = null;
  let nearestTrailingChaserZ = 0;
  let hasTrailingChaser = false;

  for (let i = 0; i < state.players.length; i++) {
    const opp = state.players[i];
    if (opp.team === p.team || isPlayerSentOff(state, opp.id)) continue;
    if (opp.role === PlayerRole.GK) {
      oppGk = opp;
      continue;
    }

    const rx = opp.pos.x - p.pos.x;
    const rz = opp.pos.z - p.pos.z;
    const proj = rx * uPx + rz * uPz;
    const signedPerp = -rx * uPz + rz * uPx;
    const perp = Math.abs(signedPerp);

    if (proj < -0.35) {
      const rearDistSq = rx * rx + rz * rz;
      if (rearDistSq < 1.15 * 1.15) {
        const closingAlong = (opp.vel.x - p.vel.x) * uPx + (opp.vel.z - p.vel.z) * uPz;
        if (closingAlong > 0.90) interceptableOutfieldOpps++;
      } else if (rearDistSq < 5.5 * 5.5) {
        hasTrailingChaser = true;
        nearestTrailingChaserZ = signedPerp;
      }
      continue;
    }

    if (proj > pathLen + 2.0) continue;

    const interceptS = clamp(proj + Math.min(3.4, perp * 0.42), 0.75, Math.max(0.85, pathLen));
    if (perp > 4.2 + Math.max(0, interceptS) * 0.34) continue;
    const intX = p.pos.x + uPx * interceptS;
    const intZ = p.pos.z + uPz * interceptS;
    const defDx = intX - opp.pos.x;
    const defDz = intZ - opp.pos.z;
    const defDist = Math.sqrt(defDx * defDx + defDz * defDz);

    const defLive = readLiveSkillsZeroGC(opp);
    const defVmax = Math.max(5.8, opp.topSpeedMps || computePlayerTopSprintSpeedMps(opp, false));
    const tReact = 0.23 - 0.09 * clamp(defLive.effAnticipationNorm, 0, 1);

    const defSpd = Math.sqrt(opp.vel.x * opp.vel.x + opp.vel.z * opp.vel.z);
    let tTurn = 0;
    if (defDist > 0.35 && defSpd > 0.85) {
      const alignCos = (opp.vel.x * defDx + opp.vel.z * defDz) / (defSpd * defDist);
      tTurn = ((1.0 - alignCos) * defSpd) / 12.2;
    } else if (defDist > 0.35) {
      const faceCos =
        (Math.cos(opp.pelvisYaw) * defDx + Math.sin(opp.pelvisYaw) * defDz) / defDist;
      tTurn = Math.max(0, (0.5 - faceCos) * 0.14);
    }

    const tackleReachM = 1.28;
    const tDef = tReact + tTurn + Math.max(0, defDist - tackleReachM) / defVmax;
    const tCarrier = carrierAccelPenalty + interceptS / carrierVmax;

    if (tDef <= tCarrier + 0.16) {
      interceptableOutfieldOpps++;
    }
  }

  // Exact 1v1 Goalkeeper Post-to-Post Angle-Bisector Analysis
  const postNegZ = -GOAL_HALF_W + 0.36;
  const postPosZ = GOAL_HALF_W - 0.36;
  const dNeg = Math.max(0.5, Math.hypot(oppGoalX - p.pos.x, postNegZ - p.pos.z));
  const dPos = Math.max(0.5, Math.hypot(oppGoalX - p.pos.x, postPosZ - p.pos.z));
  const uNegX = (oppGoalX - p.pos.x) / dNeg;
  const uNegZ = (postNegZ - p.pos.z) / dNeg;
  const uPosX = (oppGoalX - p.pos.x) / dPos;
  const uPosZ = (postPosZ - p.pos.z) / dPos;

  const bisRawX = uNegX + uPosX;
  const bisRawZ = uNegZ + uPosZ;
  const bisLen = Math.max(1e-4, Math.hypot(bisRawX, bisRawZ));
  const bisectorYaw = Math.atan2(bisRawZ / bisLen, bisRawX / bisLen);
  const totalGoalSolidAngle = Math.acos(clamp(uNegX * uPosX + uNegZ * uPosZ, -1, 1));

  let gkDist = distGoalCenter;
  let gkRushOutDepth = 1.5;
  let gkBisectorOffset = 0;
  let openCornerSign: -1 | 1 = p.pos.z >= 0 ? -1 : 1;
  let bestOpenWindowRad = totalGoalSolidAngle * 0.5;

  if (oppGk) {
    gkRushOutDepth = Math.max(0, Math.abs(oppGoalX - oppGk.pos.x));
    const gkDx = oppGk.pos.x + oppGk.vel.x * 0.12 - p.pos.x;
    const gkDz = oppGk.pos.z + oppGk.vel.z * 0.12 - p.pos.z;
    gkDist = Math.max(0.5, Math.sqrt(gkDx * gkDx + gkDz * gkDz));
    const gkYaw = Math.atan2(gkDz, gkDx);
    const yawNeg = Math.atan2(uNegZ, uNegX);
    const yawPos = Math.atan2(uPosZ, uPosX);
    const gkHalfCoverRad = Math.atan2(0.96, Math.max(1.2, gkDist));
    gkBisectorOffset = wrapAngle(gkYaw - bisectorYaw);

    const spanToNeg = Math.max(0, Math.abs(wrapAngle(gkYaw - yawNeg)) - gkHalfCoverRad);
    const spanToPos = Math.max(0, Math.abs(wrapAngle(yawPos - gkYaw)) - gkHalfCoverRad);
    if (spanToNeg >= spanToPos) {
      openCornerSign = -1;
      bestOpenWindowRad = spanToNeg;
    } else {
      openCornerSign = 1;
      bestOpenWindowRad = spanToPos;
    }
  }

  // 2v1 "Sweaty Goal" Unblocked Square-Pass Solver
  let bestSquareSlot = -1;
  let bestSquareXG = 0;
  if (evaluateSquarePass && p.pos.x * dir > PITCH_HALF_L - 28.5 && distGoalCenter <= 27.5) {
    let secondLastOppAttX = -PITCH_HALF_L;
    let lastOppAttX = -PITCH_HALF_L;
    for (let i = 0; i < state.players.length; i++) {
      const opp = state.players[i];
      if (opp.team === p.team || isPlayerSentOff(state, opp.id)) continue;
      const attX = opp.pos.x * dir;
      if (attX >= lastOppAttX) {
        secondLastOppAttX = lastOppAttX;
        lastOppAttX = attX;
      } else if (attX > secondLastOppAttX) {
        secondLastOppAttX = attX;
      }
    }
    const liveOnsideLineAttX = Math.max(secondLastOppAttX, state.ball.pos.x * dir, p.pos.x * dir);

    for (let i = 0; i < state.players.length; i++) {
      const mate = state.players[i];
      if (
        mate.team !== p.team ||
        mate.id === p.id ||
        mate.role === PlayerRole.GK ||
        isPlayerSentOff(state, mate.id)
      ) {
        continue;
      }
      const mateAttX = mate.pos.x * dir;
      if (mateAttX > liveOnsideLineAttX + 0.10) continue;
      const fwdDelta = (mate.pos.x - p.pos.x) * dir;
      if (fwdDelta < -2.2) continue;

      const mgx = oppGoalX - mate.pos.x;
      const mateGoalDist = Math.sqrt(mgx * mgx + mate.pos.z * mate.pos.z);
      if (mateGoalDist > 21.5 || Math.abs(mate.pos.z) > GOAL_HALF_W + 7.5) continue;

      const sDx = mate.pos.x - p.pos.x;
      const sDz = mate.pos.z - p.pos.z;
      const passDist = Math.sqrt(sDx * sDx + sDz * sDz);
      if (passDist < 3.6 || passDist > 22.5) continue;
      const uSx = sDx / passDist;
      const uSz = sDz / passDist;

      let laneBlocked = false;
      let mateNearestDef = 99;
      for (let j = 0; j < state.players.length; j++) {
        const opp = state.players[j];
        if (opp.team === p.team || isPlayerSentOff(state, opp.id)) continue;
        const ox = opp.pos.x + opp.vel.x * 0.14 - p.pos.x;
        const oz = opp.pos.z + opp.vel.z * 0.14 - p.pos.z;
        const proj = ox * uSx + oz * uSz;
        const perp = Math.abs(-ox * uSz + oz * uSx);
        const minClear = opp.role === PlayerRole.GK ? 1.85 : 1.75 + Math.max(0, proj) * 0.05;
        if (proj > 0.35 && proj < passDist + 0.45 && perp < minClear) {
          laneBlocked = true;
          break;
        }
        if (opp.role !== PlayerRole.GK) {
          const dm = Math.hypot(opp.pos.x - mate.pos.x, opp.pos.z - mate.pos.z);
          if (dm < mateNearestDef) mateNearestDef = dm;
        }
      }
      if (laneBlocked || mateNearestDef < 3.4) continue;

      const gkToMateDist = oppGk
        ? Math.hypot(oppGk.pos.x - mate.pos.x, oppGk.pos.z - mate.pos.z)
        : mateGoalDist;
      if (gkToMateDist < 3.8) continue;

      const centralFactor = clamp(1.0 - Math.abs(mate.pos.z) / (GOAL_HALF_W + 8.5), 0.25, 1.0);
      const gkDisplacementFactor = clamp((gkToMateDist - 3.4) / 5.2, 0.15, 1.0);
      const distFactor = clamp(1.0 - (mateGoalDist - 5.5) / 20.0, 0.30, 1.0);
      const tapInXG = clamp(
        0.44 + 0.22 * centralFactor + 0.14 * gkDisplacementFactor + 0.11 * distFactor,
        0,
        0.89
      );
      if (tapInXG >= 0.62 && tapInXG > bestSquareXG) {
        bestSquareXG = tapInXG;
        bestSquareSlot = getGlobalSlot(mate);
      }
    }
  }

  const shieldBiasZ = hasTrailingChaser ? clamp(-Math.sign(nearestTrailingChaserZ || 1) * 0.85, -1, 1) : 0;
  const aimTargetX = pathLen > 8.5 ? finishSpotX : oppGoalX;
  const aimTargetZ =
    pathLen > 8.5
      ? clamp(
          finishSpotZ + openCornerSign * 1.25 + shieldBiasZ,
          -PENALTY_BOX_WIDTH * 0.30,
          PENALTY_BOX_WIDTH * 0.30
        )
      : clamp(openCornerSign * (GOAL_HALF_W * 0.62), -GOAL_HALF_W + 0.62, GOAL_HALF_W - 0.62);
  const optimalYaw = Math.atan2(aimTargetZ - p.pos.z, aimTargetX - p.pos.x);

  const isBreakaway =
    interceptableOutfieldOpps === 0 &&
    Math.abs(p.pos.z) <= PENALTY_BOX_WIDTH * 0.68 &&
    distGoalCenter <= 62.0;

  if (scanOut && slot >= 0 && slot < 22) {
    scanOut.outfieldBlockersToGoal22[slot] = Math.min(15, interceptableOutfieldOpps);
    scanOut.isBreakaway1v1Gk22[slot] = isBreakaway ? 1 : 0;
    scanOut.optimalBreakawayAimYaw22[slot] = optimalYaw;
    scanOut.distToOppGk22[slot] = gkDist;
    scanOut.gkRushOutDepth22[slot] = gkRushOutDepth;
    scanOut.openGoalSolidAngle22[slot] = bestOpenWindowRad;
    scanOut.gkAngleBisectorOffset22[slot] = gkBisectorOffset;
    scanOut.preferNearOrFarCornerSign22[slot] = openCornerSign;
    scanOut.sweatySquareMateSlot22[slot] = bestSquareSlot;
    scanOut.sweatySquareExpectedXG22[slot] = bestSquareXG;
  }

  return isBreakaway;
}

/**
 * Steps the 22-player 360° Polar Spatial Scanning, Fernández-Bornn Anisotropic Space Influence,
 * Spearman OBSO Field, Cover-Shadow / Perfilarse Off-Ball Geometry & Jordet Head-Orientation Brain (Zero-GC).
 */
export function stepSpatialScanningBrainZeroGC(
  state: MatchEngineState,
  rt: AIBrainRuntime,
  dt: number
): ScanningPerceptionSoA {
  const scan = getScanningPerceptionZeroGC(rt);
  scan.updateEpoch = (scan.updateEpoch + 1) | 0;
  const players = state.players;
  const nPlayers = players.length;
  const ball = state.ball;
  const ballX = ball.pos.x;
  const ballZ = ball.pos.z;
  const ballY = ball.pos.y;
  const ballHorizSpd = Math.sqrt(ball.vel.x * ball.vel.x + ball.vel.z * ball.vel.z);
  const ownerId = ball.ownerId;
  const realRt = getOrCreateRealismRuntime(state);

  let ownerPlayer: PlayerState | null = null;
  let ownerIsWindingUpPass = false;
  if (ownerId !== null) {
    for (let i = 0; i < nPlayers; i++) {
      if (players[i].id === ownerId) {
        ownerPlayer = players[i];
        const oSlot = getPlayerSlot(ownerPlayer);
        ownerIsWindingUpPass =
          ownerPlayer.kickTimer > 0 ||
          ownerPlayer.headerTimer > 0 ||
          realRt.pendingKickActive[oSlot] !== 0 ||
          (ownerId === state.controlledPlayerId && state.chargeIndicator.activeAction !== null);
        break;
      }
    }
  }

  // Precompute Fernández & Bornn (2018) Anisotropic Velocity-Elongated Gaussian Kernels at 30Hz
  if (!scan.initialized || (scan.updateEpoch & 1) === 0) {
    _oppActive22.fill(0);
    for (let i = 0; i < nPlayers; i++) {
      const pl = players[i];
      const gSlot = getGlobalSlot(pl);
      if (gSlot < 0 || gSlot >= 22 || pl.role === PlayerRole.GK || isPlayerSentOff(state, pl.id)) {
        continue;
      }
      _oppActive22[gSlot] = 1;
      _oppMuX22[gSlot] = pl.pos.x + pl.vel.x * 0.50;
      _oppMuZ22[gSlot] = pl.pos.z + pl.vel.z * 0.50;
      const spd = Math.sqrt(pl.vel.x * pl.vel.x + pl.vel.z * pl.vel.z);
      if (spd > 0.25) {
        _oppDirX22[gSlot] = pl.vel.x / spd;
        _oppDirZ22[gSlot] = pl.vel.z / spd;
      } else {
        _oppDirX22[gSlot] = Math.cos(pl.pelvisYaw);
        _oppDirZ22[gSlot] = Math.sin(pl.pelvisYaw);
      }
      const dbx = pl.pos.x - ballX;
      const dbz = pl.pos.z - ballZ;
      const dBall = Math.sqrt(dbx * dbx + dbz * dbz);
      const r0 = clamp(4.2 + dBall * 0.16, 4.2, 9.6);
      const sRatio = clamp(spd / 9.2, 0, 1);
      const sigPar = r0 * (1.0 + 0.85 * sRatio * sRatio);
      const sigPerp = Math.max(2.1, r0 * (1.0 - 0.26 * sRatio));
      _oppInvSigParSq22[gSlot] = 1.0 / (sigPar * sigPar);
      _oppInvSigPerpSq22[gSlot] = 1.0 / (sigPerp * sigPerp);
    }
  }

  const scanQualDecay = Math.exp(-dt / 5.2);
  const neckAlpha = 1.0 - Math.exp(-13.8 * dt);

  for (let i = 0; i < nPlayers; i++) {
    const p = players[i];
    const slot = getGlobalSlot(p);
    if (slot < 0 || slot >= 22) continue;

    if (isPlayerSentOff(state, p.id)) {
      scan.isBreakaway1v1Gk22[slot] = 0;
      scan.inCoverShadow22[slot] = 0;
      continue;
    }

    const dir = getAttackDir(p.team);
    const oppGoalX = dir * PITCH_HALF_L;
    const liveSkills = readLiveSkillsZeroGC(p);
    const spatialIq = clamp(liveSkills.effSpatialIqNorm, 0.25, 1.0);
    const isCarrier = ownerId === p.id;
    const isIncomingReceiver = ball.targetReceiverId === p.id;
    const offsideLineX = p.team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
    const onsideCeilAttX = Math.max(offsideLineX * dir - 0.55, ballX * dir - 0.35);

    scan.preReceiveScanQuality22[slot] = clamp(
      scan.preReceiveScanQuality22[slot] * scanQualDecay,
      0.22,
      1.0
    );

    // 1. Evaluate kinematic breakaway, GK angle-bisector & 2v1 square-pass topology
    if (
      p.role !== PlayerRole.GK &&
      (isCarrier || isIncomingReceiver || ((slot + scan.updateEpoch) & 3) === 0 || !scan.initialized)
    ) {
      evaluateTopologicalBreakawayZeroGC(p, state, scan, slot, isCarrier || isIncomingReceiver);
    }

    const worldGaze = wrapAngle(p.pelvisYaw + (p.torsoYaw || 0) * 0.35 + (p.headYaw || 0));
    scan.worldGazeYaw22[slot] = worldGaze;

    // 2. Refresh 16-sector polar spatial perception + Fernández-Bornn Anisotropic Threat + Spearman OBSO
    const fullSectorRefresh =
      !scan.initialized ||
      (isCarrier ? (scan.updateEpoch & 1) === 0 : ((slot + scan.updateEpoch) & 7) === 0);
    const baseIdx = slot * SCAN_SECTOR_COUNT;
    const memTau = 1.45 + spatialIq * 2.35;
    const decayFactor = fullSectorRefresh ? Math.exp((-dt * (isCarrier ? 2 : 8)) / memTau) : 1.0;

    let localCongestionCount = 0;
    let nearestOppDistSq = 99.0 * 99.0;
    if (fullSectorRefresh) {
      const maxProbe = 24.0;
      for (let s = 0; s < SCAN_SECTOR_COUNT; s++) {
        const idx = baseIdx + s;
        const ang = -Math.PI + s * SECTOR_RAD;
        const angFromGaze = Math.abs(wrapAngle(ang - worldGaze));
        const inFovealCone = angFromGaze <= 1.08;
        const inPeripheralCone = angFromGaze <= 1.78;

        if (inFovealCone || !scan.initialized) {
          scan.sectorFreshness352[idx] = 1.0;
        } else if (inPeripheralCone) {
          scan.sectorFreshness352[idx] = Math.max(0.60, scan.sectorFreshness352[idx] * decayFactor);
        } else {
          scan.sectorFreshness352[idx] = Math.max(0.14, scan.sectorFreshness352[idx] * decayFactor);
        }

        if (inPeripheralCone || !scan.initialized) {
          scan.sectorFreeDist352[idx] = computeSectorBoundaryDist(
            p.pos.x,
            p.pos.z,
            _sectorCos[s],
            _sectorSin[s],
            dir,
            maxProbe
          );
          scan.sectorThreat352[idx] = 0;
        }
      }

      for (let j = 0; j < nPlayers; j++) {
        const opp = players[j];
        if (opp.team === p.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) {
          continue;
        }
        const rawDx = opp.pos.x - p.pos.x;
        const rawDz = opp.pos.z - p.pos.z;
        const rawDSq = rawDx * rawDx + rawDz * rawDz;
        if (rawDSq < nearestOppDistSq) nearestOppDistSq = rawDSq;

        const ox = opp.pos.x + opp.vel.x * 0.22 - p.pos.x;
        const oz = opp.pos.z + opp.vel.z * 0.22 - p.pos.z;
        const dSq = ox * ox + oz * oz;
        if (dSq < 11.0 * 11.0) localCongestionCount++;
        if (dSq > 25.0 * 25.0 || dSq < 1e-4) continue;
        const d = Math.sqrt(dSq);
        const ang = Math.atan2(oz, ox);
        const angFromGaze = Math.abs(wrapAngle(ang - worldGaze));
        if (angFromGaze > 1.82 && scan.initialized) continue;

        const rawSector = Math.round((ang + Math.PI) * INV_SECTOR_RAD) & (SCAN_SECTOR_COUNT - 1);
        for (let ds = -1; ds <= 1; ds++) {
          const sIdx = (rawSector + ds + SCAN_SECTOR_COUNT) & (SCAN_SECTOR_COUNT - 1);
          const cell = baseIdx + sIdx;
          const weight = ds === 0 ? 1.0 : 0.45;
          const blockDist = Math.max(0, d - (ds === 0 ? 0.75 : 1.65));
          if (ds === 0 && blockDist < scan.sectorFreeDist352[cell]) {
            scan.sectorFreeDist352[cell] = blockDist;
          }
          const threatAdd = clamp((1.0 - d / 14.0) * weight, 0, 1);
          if (threatAdd > scan.sectorThreat352[cell]) {
            scan.sectorThreat352[cell] = threatAdd;
          }
        }
      }

      let bestSpaceYaw = Math.atan2(-p.pos.z, oppGoalX - p.pos.x);
      let bestSpaceDist = 0;
      let bestSpaceScore = -999;

      let bestOBSOYaw = bestSpaceYaw;
      let bestOBSODist = 0;
      let bestOBSOScore = -1;

      const toGoalX = oppGoalX - p.pos.x;
      const toGoalZ = -p.pos.z;
      const toGoalLen = Math.max(0.5, Math.sqrt(toGoalX * toGoalX + toGoalZ * toGoalZ));
      const oppBaseSlot = p.team === TeamSide.HOME ? 11 : 0;

      let nearOppCount = 0;
      for (let k = 0; k < 11; k++) {
        const oSlot = oppBaseSlot + k;
        if (_oppActive22[oSlot] === 0) continue;
        const dpx = _oppMuX22[oSlot] - p.pos.x;
        const dpz = _oppMuZ22[oSlot] - p.pos.z;
        if (dpx <= 17.5 && dpx >= -17.5 && dpz <= 17.5 && dpz >= -17.5) {
          _nearOppSlots[nearOppCount++] = oSlot;
        }
      }

      for (let s = 0; s < SCAN_SECTOR_COUNT; s++) {
        const cell = baseIdx + s;
        const cx = _sectorCos[s];
        const cz = _sectorSin[s];
        const freeDist = scan.sectorFreeDist352[cell];
        const freshness = scan.sectorFreshness352[cell];

        const probeR = clamp(freeDist * 0.68, 2.2, 10.5);
        const sampleX = clamp(p.pos.x + cx * probeR, -PITCH_HALF_L + 2.0, PITCH_HALF_L - 2.0);
        const sampleZ = clamp(p.pos.z + cz * probeR, -PITCH_HALF_W + 2.0, PITCH_HALF_W - 2.0);

        let anisoThreat = 0;
        for (let k = 0; k < nearOppCount; k++) {
          const oSlot = _nearOppSlots[k];
          const dxM = sampleX - _oppMuX22[oSlot];
          const dzM = sampleZ - _oppMuZ22[oSlot];
          if (dxM > 14.5 || dxM < -14.5 || dzM > 14.5 || dzM < -14.5) continue;
          const dPar = dxM * _oppDirX22[oSlot] + dzM * _oppDirZ22[oSlot];
          const dPerp = -dxM * _oppDirZ22[oSlot] + dzM * _oppDirX22[oSlot];
          const rearCompress = dPar < 0 ? 1.55 : 1.0;
          const q =
            dPar * dPar * _oppInvSigParSq22[oSlot] * rearCompress +
            dPerp * dPerp * _oppInvSigPerpSq22[oSlot];
          if (q < 4.0) {
            const hq = 0.5 * q;
            const inf = 1.0 / (1.0 + hq * (1.0 + hq * (0.5 + hq * 0.166667)));
            if (inf > anisoThreat) anisoThreat = inf;
          }
        }
        const threat = Math.max(scan.sectorThreat352[cell], anisoThreat * 0.92);
        scan.sectorThreat352[cell] = threat;

        const ppcfControl = sampleCachedPPCF(sampleX, sampleZ, p.team, rt);
        const epvScore = computeDynamicEPV(sampleX, sampleZ, p.team, ppcfControl);
        scan.sectorEPV352[cell] = epvScore;

        const isSampleOffside = !isCarrier && sampleX * dir > onsideCeilAttX;
        const sbx = sampleX - ballX;
        const sbz = sampleZ - ballZ;
        const distFromBall = Math.sqrt(sbx * sbx + sbz * sbz);
        const pTransition = isSampleOffside
          ? 0.0
          : clamp(Math.exp(-Math.max(0, distFromBall - 8.0) / 34.0) * (1.0 - threat * 0.44), 0.05, 1.0);
        const obso = pTransition * ppcfControl * (0.28 + 0.72 * epvScore) * (0.65 + 0.35 * freshness);
        scan.sectorOBSO352[cell] = obso;

        if (obso > bestOBSOScore && freeDist >= 3.0) {
          bestOBSOScore = obso;
          bestOBSOYaw = -Math.PI + s * SECTOR_RAD;
          bestOBSODist = Math.min(freeDist, probeR);
        }

        const goalAlign = (cx * toGoalX + cz * toGoalZ) / toGoalLen;
        const confidenceScale = 0.60 + 0.40 * freshness;
        const sectorScore =
          ((freeDist / 24.0) * 1.45 + epvScore * 1.25 + goalAlign * 1.15 + obso * 0.78 - threat * 0.98) *
          confidenceScale;

        if (sectorScore > bestSpaceScore) {
          bestSpaceScore = sectorScore;
          bestSpaceYaw = -Math.PI + s * SECTOR_RAD;
          bestSpaceDist = freeDist;
        }
      }

      scan.bestOpenSpaceYaw22[slot] = bestSpaceYaw;
      scan.bestOpenSpaceDist22[slot] = bestSpaceDist;
      scan.bestOpenSpaceScore22[slot] = bestSpaceScore;
      scan.bestOBSOYaw22[slot] = bestOBSOYaw;
      scan.bestOBSODist22[slot] = bestOBSODist;
      scan.bestOBSOScore22[slot] = Math.max(0, bestOBSOScore);

      // Cover-Shadow Cone & Blind-Side Dismarking Solver
      scan.inCoverShadow22[slot] = 0;
      if (!isCarrier && p.role !== PlayerRole.GK && (ownerPlayer === null || ownerPlayer.team === p.team)) {
        const laneDx = p.pos.x - ballX;
        const laneDz = p.pos.z - ballZ;
        const laneLen = Math.sqrt(laneDx * laneDx + laneDz * laneDz);
        if (laneLen > 3.2 && laneLen < 38.0) {
          const uLx = laneDx / laneLen;
          const uLz = laneDz / laneLen;
          let worstShadowRatio = 1.0;
          let blockerOpp: PlayerState | null = null;
          let blockerSignedPerp = 0;

          for (let j = 0; j < nPlayers; j++) {
            const opp = players[j];
            if (opp.team === p.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
            const ox = opp.pos.x + opp.vel.x * 0.16 - ballX;
            const oz = opp.pos.z + opp.vel.z * 0.16 - ballZ;
            const proj = ox * uLx + oz * uLz;
            if (proj <= 0.85 || proj >= laneLen - 0.45) continue;
            const signedPerp = -ox * uLz + oz * uLx;
            const shadowHalfW = 1.12 + (proj / laneLen) * 1.48;
            const ratio = Math.abs(signedPerp) / shadowHalfW;
            if (ratio < worstShadowRatio) {
              worstShadowRatio = ratio;
              blockerOpp = opp;
              blockerSignedPerp = signedPerp;
            }
          }

          if (blockerOpp !== null) {
            scan.inCoverShadow22[slot] = 1;
            const bSlot = getGlobalSlot(blockerOpp);
            const blockerGaze =
              bSlot >= 0 && bSlot < 22 ? scan.worldGazeYaw22[bSlot] : blockerOpp.pelvisYaw;
            const gCos = Math.cos(blockerGaze);
            const gSin = Math.sin(blockerGaze);
            const escAX = -uLz;
            const escAZ = uLx;
            const escBX = uLz;
            const escBZ = -uLx;
            const blindScoreA =
              -(escAX * gCos + escAZ * gSin) * 0.65 +
              (blockerSignedPerp > 0.15 ? -0.45 : 0.45) -
              (Math.abs(p.pos.z + escAZ * 2.4) > PITCH_HALF_W - 3.2 ? 1.5 : 0);
            const blindScoreB =
              -(escBX * gCos + escBZ * gSin) * 0.65 +
              (blockerSignedPerp < -0.15 ? -0.45 : 0.45) -
              (Math.abs(p.pos.z + escBZ * 2.4) > PITCH_HALF_W - 3.2 ? 1.5 : 0);
            const chosenX = (blindScoreA >= blindScoreB ? escAX : escBX) + dir * 0.22;
            const chosenZ = blindScoreA >= blindScoreB ? escAZ : escBZ;
            scan.coverShadowEscapeYaw22[slot] = Math.atan2(chosenZ, chosenX);
          }
        }
      }

      // Guardiola "Perfilarse" Pre-Reception Open-Hip Orientation
      const toBallWorldYaw = Math.atan2(ballZ - p.pos.z, ballX - p.pos.x);
      const goalDirectYaw = Math.atan2(-p.pos.z, oppGoalX - p.pos.x);
      const progOutletYaw =
        scan.bestOBSOScore22[slot] > 0.16
          ? wrapAngle(goalDirectYaw + wrapAngle(bestOBSOYaw - goalDirectYaw) * 0.45)
          : goalDirectYaw;
      const openGain = 0.34 + 0.20 * scan.preReceiveScanQuality22[slot];
      const openDelta = clamp(wrapAngle(progOutletYaw - toBallWorldYaw) * openGain, -1.06, 1.06);
      scan.perfilarseOpenYaw22[slot] = wrapAngle(toBallWorldYaw + openDelta);

      // 4-Probe Scanned Opportunity-Seeking Pocket Brain (Zero-GC, Spearman OBSO + Juego de Posicion):
      // Evaluates Blind-Side Shoulder Seam (1), Half-Space Between Lines (2), Weak-Side Switch (3), and Zone-14 Cutback (4)
      let bestPocketScore = 0;
      let bestPocketX = p.pos.x;
      let bestPocketZ = p.pos.z;
      let bestPocketKind = 0;
      if (p.role !== PlayerRole.GK && p.role !== PlayerRole.CB && !isCarrier) {
        const rawOffsideX = p.team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
        const offsideAtt = Math.abs(rawOffsideX) < 0.01 ? PITCH_HALF_L - 8.0 : rawOffsideX * dir;
        const maxOnsideAtt = clamp(Math.max(offsideAtt - 0.65, ballX * dir), 0.0, PITCH_HALF_L - 4.0);
        const maxOnsideX = maxOnsideAtt * dir;
        const ballSideSign = Math.abs(ballZ) > 3.5 ? Math.sign(ballZ) : p.pos.z >= 0 ? 1 : -1;
        const mySideSign = Math.abs(p.pos.z) > 2.5 ? Math.sign(p.pos.z) : p.index % 2 === 0 ? 1 : -1;

        for (let probe = 1; probe <= 4; probe++) {
          let candX = p.pos.x;
          let candZ = p.pos.z;
          let roleFit = 0;
          if (probe === 1) {
            // Probe 1: Blind-Side Shoulder Seam (channel run behind or diagonally across nearest defender)
            const seamX = clamp((p.pos.x + dir * 9.5) * dir, -PITCH_HALF_L + 10, maxOnsideX * dir) * dir;
            const seamZ = clamp(p.pos.z + mySideSign * 4.2, -PITCH_HALF_W + 4.5, PITCH_HALF_W - 4.5);
            candX = seamX;
            candZ = seamZ;
            roleFit = p.role === PlayerRole.ST || p.role === PlayerRole.WG ? 0.14 : p.shirtNumber === 10 || p.shirtNumber === 8 ? 0.08 : -0.05;
          } else if (probe === 2) {
            // Probe 2: Half-Space Pocket Between Lines (Juego de Posicion +/-40% width corridor)
            const hsX = clamp((ballX + dir * 13.5) * dir, -PITCH_HALF_L + 14, maxOnsideX * dir) * dir;
            const hsZ = mySideSign * (PITCH_HALF_W * 0.40);
            candX = p.pos.x * 0.35 + hsX * 0.65;
            candZ = p.pos.z * 0.30 + hsZ * 0.70;
            roleFit = p.shirtNumber === 10 || p.shirtNumber === 8 || p.role === PlayerRole.WG ? 0.13 : 0.04;
          } else if (probe === 3) {
            // Probe 3: Weak-Side Switch Pocket (stretch opposite flank when ball is on crowded side)
            if (Math.abs(ballZ) < 6.0 || Math.sign(p.pos.z || mySideSign) === ballSideSign) continue;
            const wsX = clamp((ballX + dir * 10.0) * dir, -PITCH_HALF_L + 14, maxOnsideX * dir) * dir;
            const wsZ = -ballSideSign * (PITCH_HALF_W * 0.68);
            candX = p.pos.x * 0.40 + wsX * 0.60;
            candZ = p.pos.z * 0.35 + wsZ * 0.65;
            roleFit = p.role === PlayerRole.WG || p.role === PlayerRole.FB ? 0.16 : 0.0;
          } else {
            // Probe 4: Zone-14 / Cutback Edge-of-Box Pocket when ball enters attacking half
            if (ballX * dir < -4.0) continue;
            const z14X = clamp((oppGoalX - dir * 19.5) * dir, -PITCH_HALF_L + 16, maxOnsideX * dir) * dir;
            const z14Z = clamp(p.pos.z * 0.45 - ballSideSign * 4.5, -13.5, 13.5);
            candX = p.pos.x * 0.40 + z14X * 0.60;
            candZ = p.pos.z * 0.35 + z14Z * 0.65;
            roleFit = p.shirtNumber === 10 || p.shirtNumber === 8 || p.role === PlayerRole.ST ? 0.12 : 0.02;
          }

          const distMove = Math.hypot(candX - p.pos.x, candZ - p.pos.z);
          if (distMove < 2.2 || distMove > 26.0) continue;

          // Measure defender clearance & teammate non-crowding (both current pos AND already-claimed scanned pockets!)
          let minOppD = 99;
          let minMateD = 99;
          for (let j = 0; j < players.length; j++) {
            const other = players[j];
            if (other.id === p.id || other.role === PlayerRole.GK || isPlayerSentOff(state, other.id)) continue;
            const dOther = Math.hypot(other.pos.x - candX, other.pos.z - candZ);
            if (other.team !== p.team) {
              if (dOther < minOppD) minOppD = dOther;
            } else {
              if (dOther < minMateD) minMateD = dOther;
              const oSlot = getGlobalSlot(other);
              if (oSlot >= 0 && scan.bestOppPocketKind22[oSlot] > 0) {
                const dClaimed = Math.hypot(scan.bestOppPocketX22[oSlot] - candX, scan.bestOppPocketZ22[oSlot] - candZ);
                if (dClaimed < 7.5) {
                  minMateD = Math.min(minMateD, 3.0);
                }
              }
            }
          }
          if (minMateD < 6.0) continue; // Never claim an opportunity pocket already occupied or claimed by a teammate!

          const ppcf = sampleCachedPPCF(candX, candZ, p.team, rt);
          const epv = computeDynamicEPV(candX, candZ, p.team, ppcf);
          const oppClearance = clamp((minOppD - 2.0) / 8.0, 0, 1);
          const travelCost = clamp((distMove - 12.0) / 22.0, 0, 0.25);
          const probeScore =
            ppcf * 0.40 +
            epv * 1.45 +
            oppClearance * 0.34 +
            roleFit +
            spatialIq * 0.08 -
            travelCost;

          if (probeScore > bestPocketScore) {
            bestPocketScore = probeScore;
            bestPocketX = candX;
            bestPocketZ = candZ;
            bestPocketKind = probe;
          }
        }
      }
      scan.bestOppPocketX22[slot] = bestPocketX;
      scan.bestOppPocketZ22[slot] = bestPocketZ;
      scan.bestOppPocketScore22[slot] = bestPocketScore;
      scan.bestOppPocketKind22[slot] = bestPocketKind;

      // Jordet Role-, Congestion- & Duel-Pressure-Calibrated Scanning Frequency
      const isCentral360Role =
        p.role === PlayerRole.CM || p.role === PlayerRole.CB || p.shirtNumber === 6 || p.shirtNumber === 8 || p.shirtNumber === 10;
      const roleBaseHz = isCentral360Role ? 0.65 : p.role === PlayerRole.GK ? 0.40 : 0.52;
      const congestionHzBoost = Math.min(0.14, localCongestionCount * 0.035);
      const nearestOppDist = Math.sqrt(nearestOppDistSq);
      const duelPressureScale = clamp((nearestOppDist - 1.3) / 2.0, 0.56, 1.0);
      scan.scanFrequencyHz22[slot] = clamp(
        (roleBaseHz + spatialIq * 0.23 + congestionHzBoost) * duelPressureScale,
        0.38,
        0.92
      );
    }

    // 3. Jordet-Calibrated Saccadic Head/Neck Controller (`p.headYaw` & `p.headPitch`)
    scan.saccadeTimer22[slot] -= dt;
    const ballDx = ballX - p.pos.x;
    const ballDz = ballZ - p.pos.z;
    const distToBall = Math.sqrt(ballDx * ballDx + ballDz * ballDz);
    const ballWorldYaw = distToBall > 0.25 ? Math.atan2(ballDz, ballDx) : p.pelvisYaw;
    const isBreakaway = scan.isBreakaway1v1Gk22[slot] === 1;

    const ballClosingCos =
      ballHorizSpd > 3.5 && distToBall > 0.4
        ? (-ball.vel.x * ballDx - ball.vel.z * ballDz) / (ballHorizSpd * distToBall)
        : 0;
    const jordetBallFixationLock =
      isIncomingReceiver ||
      (ownerPlayer !== null &&
        ownerPlayer.team === p.team &&
        !isCarrier &&
        ownerIsWindingUpPass &&
        distToBall < 34.0) ||
      (ownerId === null && (distToBall < 9.5 || (ballHorizSpd > 4.2 && ballClosingCos > 0.34 && distToBall < 24.0)));

    if (isBreakaway && isCarrier) {
      const goalLookYaw = scan.optimalBreakawayAimYaw22[slot];
      scan.targetHeadYaw22[slot] = clamp(wrapAngle(goalLookYaw - p.pelvisYaw), -0.68, 0.68);
      scan.targetHeadPitch22[slot] = -0.06;
      p.scanTimer = 0;
    } else if (jordetBallFixationLock) {
      scan.targetHeadYaw22[slot] = clamp(wrapAngle(ballWorldYaw - p.pelvisYaw), -1.16, 1.16);
      const elevAng = Math.atan2(ballY - 1.55, Math.max(0.8, distToBall));
      scan.targetHeadPitch22[slot] = clamp(-elevAng * 0.78, -0.44, 0.18);
      p.scanTimer = 0;
    } else if (scan.saccadeTimer22[slot] <= 0) {
      const freqHz = Math.max(0.42, scan.scanFrequencyHz22[slot]);
      const halfCycleSec = 0.5 / freqHz;
      scan.saccadeTimer22[slot] = halfCycleSec * (0.84 + ((slot * 7 + scan.updateEpoch) % 5) * 0.08);

      const doExploratoryScan =
        (!isCarrier && distToBall > 4.4 && ((slot + scan.updateEpoch) & 1) === 0) ||
        (isCarrier && !p.isSprinting && Math.hypot(oppGoalX - p.pos.x, p.pos.z) > 30.0);

      if (doExploratoryScan) {
        let bestScanAng = scan.bestOBSOYaw22[slot];
        let bestInfoGain = -999;
        for (let s = 0; s < SCAN_SECTOR_COUNT; s++) {
          const ang = -Math.PI + s * SECTOR_RAD;
          const relNeck = wrapAngle(ang - p.pelvisYaw);
          if (Math.abs(relNeck) > 1.22) continue;
          const cell = baseIdx + s;
          const staleness = 1.0 - scan.sectorFreshness352[cell];
          const upfieldBias = Math.cos(ang) * dir * 0.32;
          const infoGain =
            staleness * (0.95 + scan.sectorThreat352[cell] * 0.45) +
            scan.sectorOBSO352[cell] * 1.10 +
            scan.sectorEPV352[cell] * 0.65 +
            upfieldBias;
          if (infoGain > bestInfoGain) {
            bestInfoGain = infoGain;
            bestScanAng = ang;
          }
        }
        scan.targetHeadYaw22[slot] = clamp(wrapAngle(bestScanAng - p.pelvisYaw), -1.15, 1.15);
        scan.targetHeadPitch22[slot] = -0.02;
        p.scanTimer = Math.max(p.scanTimer, 0.24);
        p.scanPhase += 0.85;
        if (!isCarrier) {
          scan.preReceiveScanQuality22[slot] = clamp(
            scan.preReceiveScanQuality22[slot] + 0.24 + spatialIq * 0.14,
            0.22,
            1.0
          );
        }
      } else {
        const lookYaw = isCarrier ? scan.bestOpenSpaceYaw22[slot] : ballWorldYaw;
        scan.targetHeadYaw22[slot] = clamp(wrapAngle(lookYaw - p.pelvisYaw), -1.12, 1.12);
        const elevAng = !isCarrier ? Math.atan2(ballY - 1.55, Math.max(1.2, distToBall)) : -0.05;
        scan.targetHeadPitch22[slot] = clamp(-elevAng * 0.55, -0.35, 0.16);
      }
    }

    p.headYaw = (p.headYaw || 0) + (scan.targetHeadYaw22[slot] - (p.headYaw || 0)) * neckAlpha;
    p.headPitch = (p.headPitch || 0) + (scan.targetHeadPitch22[slot] - (p.headPitch || 0)) * neckAlpha;
  }

  scan.initialized = true;
  return scan;
}
