import { computeFlightAccelerationZeroGC } from '../../ballPhysics6DOF';
import { computeEffectiveCleatFriction } from '../../biomechanics';
import {
  GRID_CELL_SIZE,
  GRID_CELL_SIZE_X,
  GRID_COLS,
  GRID_MIN_X,
  GRID_MIN_Z,
  GRID_ROWS,
  RECEIVER_TRAP_MAX_SPEED,
} from '../../collisionTypes';
import {
  BALL_RADIUS,
  DIFFICULTY_CONFIGS,
  GOAL_HALF_W,
  GRAVITY,
  MU_CLEAT_BASE,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PITCH_LENGTH,
  PITCH_WIDTH,
  PLAYER_WIDTH_SCALE,
  TURF_SURFACE_PROFILES,
} from '../../constants';
import { distXZ } from '../../physics';
import {
  getOrCreateRealismRuntime,
  getPlayerSlot,
  RealismRuntime,
} from '../../realismRuntime';
import { isPlayerSentOff } from '../../refereeFSM';
import { readLiveSkillsZeroGC } from '../../skills';
import {
  MatchEngineState,
  PlayerRole,
  PlayerState,
  TeamSide,
  TurfSurfacePreset,
  Vec3,
} from '../../types';
import {
  computeOffsideLineX,
  isPlayerOffside,
  sampleXT,
} from '../spatial';
import { AIBrainRuntime } from '../types';
import { computeLayer1SpatialSkillHooksZeroGC } from './designerActions';
import {
  clampCog,
  computeBallisticDragDecayPP11,
  getCanonicalSlot22,
  pushCognitiveOverlayZeroGC,
  wrapAnglePiFast,
} from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  COGNITIVE_CORRIDOR_HALF_SPACE_Z,
  COGNITIVE_CORRIDOR_WING_Z,
  COGNITIVE_PLAYABLE_BOUND_X,
  COGNITIVE_PLAYABLE_BOUND_Z,
  COGNITIVE_PLAYER_SLOTS,
  CognitiveOverlayVfxKind,
  L1_BASE_CELLS,
  L1_CARRIER_FACING_BOOST_MAX,
  L1_COARSE_CELLS,
  L1_MAX_PASS_RANGE_M,
  L1_SPEARMAN_LOGISTIC_K,
  L1_ZONE14_HALF_W_Z,
  L1_ZONE14_MAX_ATT_X,
  L1_ZONE14_MIN_ATT_X,
  SpatialGridResolutionTier,
} from './designerTypes';

// MODULE: src/game/ai/cognitive/layer1PitchControlGrid.ts
export const L1_COARSE_COLS = 12;
export const L1_COARSE_ROWS = 8;
export const L1_FINE_COLS = 56;
export const L1_FINE_ROWS = 38;
const FINE_W = (GRID_COLS * GRID_CELL_SIZE_X) / L1_FINE_COLS;
const FINE_H = (GRID_ROWS * GRID_CELL_SIZE) / L1_FINE_ROWS;
const COARSE_W = PITCH_LENGTH / L1_COARSE_COLS;
const COARSE_H = PITCH_WIDTH / L1_COARSE_ROWS;

const _ballInvSpd64 = new Float32Array(64);
const _ballLobSec64 = new Float32Array(64);
const _wx532 = new Float32Array(L1_BASE_CELLS);
const _wz532 = new Float32Array(L1_BASE_CELLS);
const _play532 = new Uint8Array(L1_BASE_CELLS);
const _xtH532 = new Float32Array(L1_BASE_CELLS);
const _xtA532 = new Float32Array(L1_BASE_CELLS);
const _z14H532 = new Float32Array(L1_BASE_CELLS);
const _z14A532 = new Float32Array(L1_BASE_CELLS);
const _sightH532 = new Float32Array(L1_BASE_CELLS);
const _sightA532 = new Float32Array(L1_BASE_CELLS);
const _coarse96 = new Float32Array(L1_COARSE_CELLS);
const _finePlay2128 = new Uint8Array(L1_FINE_COLS * L1_FINE_ROWS);
const _fineWx2128 = new Float32Array(L1_FINE_COLS * L1_FINE_ROWS);
const _fineWz2128 = new Float32Array(L1_FINE_COLS * L1_FINE_ROWS);
const _fineXtZfH2128 = new Float32Array(L1_FINE_COLS * L1_FINE_ROWS);
const _fineXtZfA2128 = new Float32Array(L1_FINE_COLS * L1_FINE_ROWS);
const _lutAcc: Vec3 = { x: 0, y: 0, z: 0 };

(function initL1TablesPP11(): void {
  for (let i = 0; i < 64; i++) {
    const dRef = 1.0 + (i / 63) * (L1_MAX_PASS_RANGE_M - 1.0);
    const v0 = clampCog(11.4 + dRef * 0.42, 10.8, RECEIVER_TRAP_MAX_SPEED - 0.75);
    const dec = computeBallisticDragDecayPP11(dRef, v0, false);
    _ballInvSpd64[i] = 1.0 / Math.max(5.8, v0 * (0.52 + 0.48 * dec));
    const vL = clampCog(13.2 + dRef * 0.34, 13.0, 26.2);
    let px = 0, py = BALL_RADIUS + 0.02, vx = Math.cos(0.32) * vL, vy = Math.sin(0.32) * vL;
    let tLob = dRef / Math.max(8.5, vx);
    for (let s = 1; s <= 104; s++) {
      computeFlightAccelerationZeroGC(py, vx, vy, 0, 0, 0, -28.0, 0, _lutAcc);
      vx += _lutAcc.x * 0.025; vy += _lutAcc.y * 0.025;
      px += vx * 0.025; py = Math.max(BALL_RADIUS, py + vy * 0.025);
      if (px >= dRef || (s > 8 && py <= BALL_RADIUS + 0.005 && vy <= 0)) {
        tLob = s * 0.025 + Math.max(0, dRef - px) / Math.max(6.0, vx);
        break;
      }
    }
    _ballLobSec64[i] = clampCog(tLob, 0.16, 2.85);
  }
  for (let r = 0; r < GRID_ROWS; r++) {
    const wz = GRID_MIN_Z + (r + 0.5) * GRID_CELL_SIZE;
    const absZ = Math.abs(wz);
    const okZ = absZ <= PITCH_HALF_W - 0.45;
    const inHS = absZ >= COGNITIVE_CORRIDOR_HALF_SPACE_Z * 0.85 && absZ <= COGNITIVE_CORRIDOR_WING_Z * 0.96;
    for (let c = 0; c < GRID_COLS; c++) {
      const idx = r * GRID_COLS + c;
      const wx = GRID_MIN_X + (c + 0.5) * GRID_CELL_SIZE_X;
      _wx532[idx] = wx; _wz532[idx] = wz;
      if (!okZ || Math.abs(wx) > PITCH_HALF_L - 0.45) continue;
      _play532[idx] = 1;
      _xtH532[idx] = sampleXT(wx, wz, TeamSide.HOME);
      _xtA532[idx] = sampleXT(wx, wz, TeamSide.AWAY);
      _z14H532[idx] = wx >= L1_ZONE14_MIN_ATT_X && wx <= L1_ZONE14_MAX_ATT_X && absZ <= L1_ZONE14_HALF_W_Z ? 1.21 : inHS && wx > L1_ZONE14_MIN_ATT_X - 8.0 && wx < PITCH_HALF_L - 6.0 ? 1.11 : 1.0;
      _z14A532[idx] = -wx >= L1_ZONE14_MIN_ATT_X && -wx <= L1_ZONE14_MAX_ATT_X && absZ <= L1_ZONE14_HALF_W_Z ? 1.21 : inHS && -wx > L1_ZONE14_MIN_ATT_X - 8.0 && -wx < PITCH_HALF_L - 6.0 ? 1.11 : 1.0;
      const dxH = Math.max(1.5, PITCH_HALF_L - wx);
      _sightH532[idx] = 1.0 + clampCog(Math.abs(Math.atan2(GOAL_HALF_W - wz, dxH) - Math.atan2(-GOAL_HALF_W - wz, dxH)) / 1.05, 0, 0.26);
      const dxA = Math.max(1.5, PITCH_HALF_L + wx);
      _sightA532[idx] = 1.0 + clampCog(Math.abs(Math.atan2(GOAL_HALF_W - wz, dxA) - Math.atan2(-GOAL_HALF_W - wz, dxA)) / 1.05, 0, 0.26);
    }
  }
  for (let fr = 0; fr < L1_FINE_ROWS; fr++) {
    const wz = GRID_MIN_Z + (fr + 0.5) * FINE_H;
    const absZ = Math.abs(wz);
    const okZ = absZ <= PITCH_HALF_W - 0.4;
    for (let fc = 0; fc < L1_FINE_COLS; fc++) {
      const fi = fr * L1_FINE_COLS + fc;
      const wx = GRID_MIN_X + (fc + 0.5) * FINE_W;
      _fineWx2128[fi] = wx;
      _fineWz2128[fi] = wz;
      if (!okZ || Math.abs(wx) > PITCH_HALF_L - 0.4) continue;
      _finePlay2128[fi] = 1;
      const zfH = wx >= L1_ZONE14_MIN_ATT_X && wx <= L1_ZONE14_MAX_ATT_X && absZ <= L1_ZONE14_HALF_W_Z ? 1.21 : 1.0;
      const zfA = -wx >= L1_ZONE14_MIN_ATT_X && -wx <= L1_ZONE14_MAX_ATT_X && absZ <= L1_ZONE14_HALF_W_Z ? 1.21 : 1.0;
      _fineXtZfH2128[fi] = sampleXT(wx, wz, TeamSide.HOME) * zfH;
      _fineXtZfA2128[fi] = sampleXT(wx, wz, TeamSide.AWAY) * zfA;
    }
  }
})();

const _pAct = new Uint8Array(COGNITIVE_PLAYER_SLOTS);
const _pHome = new Uint8Array(COGNITIVE_PLAYER_SLOTS);
const _pGk = new Uint8Array(COGNITIVE_PLAYER_SLOTS);
const _pOff = new Uint8Array(COGNITIVE_PLAYER_SLOTS);
const _pSlide = new Uint8Array(COGNITIVE_PLAYER_SLOTS);
const _pX = new Float32Array(COGNITIVE_PLAYER_SLOTS);
const _pZ = new Float32Array(COGNITIVE_PLAYER_SLOTS);
const _pVx = new Float32Array(COGNITIVE_PLAYER_SLOTS);
const _pVz = new Float32Array(COGNITIVE_PLAYER_SLOTS);
const _pSpd = new Float32Array(COGNITIVE_PLAYER_SLOTS);
const _pCos = new Float32Array(COGNITIVE_PLAYER_SLOTS);
const _pSin = new Float32Array(COGNITIVE_PLAYER_SLOTS);
const _pInvV = new Float32Array(COGNITIVE_PLAYER_SLOTS);
const _pBrkInv = new Float32Array(COGNITIVE_PLAYER_SLOTS);
const _pReact = new Float32Array(COGNITIVE_PLAYER_SLOTS);
const _pLam = new Float32Array(COGNITIVE_PLAYER_SLOTS);

export interface ProgressionPocketSample {
  found: boolean; worldX: number; worldZ: number; rsvScore: number; ppcf: number;
}
const _pocketOut: ProgressionPocketSample = { found: false, worldX: 0, worldZ: 0, rsvScore: 0, ppcf: 0.5 };

export function estimateLayer1BallTravelSecZeroGC(
  distM: number, prec01: number, surface: TurfSurfacePreset, isLobbed = false
): number {
  if (distM <= 0.35) return 0.035;
  const prof = TURF_SURFACE_PROFILES[surface] ?? TURF_SURFACE_PROFILES[TurfSurfacePreset.DRY_GRASS];
  const li = clampCog(Math.round(((distM - 1.0) / (L1_MAX_PASS_RANGE_M - 1.0)) * 63), 0, 63);
  if (isLobbed) return _ballLobSec64[li] * (1.04 - prec01 * 0.08) + (surface === TurfSurfacePreset.WET_GRASS ? 0.24 : 0.19);
  const turfF = surface === TurfSurfacePreset.WET_GRASS ? 0.93 : 1.0 + (prof.rollDecel - 1.48) * 0.065;
  return (distM * _ballInvSpd64[li] * turfF) / (0.94 + prec01 * 0.11) + clampCog(0.105 + (distM / L1_MAX_PASS_RANGE_M) * 0.12, 0.1, 0.24);
}

export function computeOuterCleatBrakingPenaltySecZeroGC(
  p: PlayerState, realRt: RealismRuntime, dirX: number, dirZ: number, surface: TurfSurfacePreset
): number {
  const rSlot = getPlayerSlot(p);
  const live = readLiveSkillsZeroGC(p);
  const prof = TURF_SURFACE_PROFILES[surface] ?? TURF_SURFACE_PROFILES[TurfSurfacePreset.DRY_GRASS];
  const aBrake = Math.max(3.8, computeEffectiveCleatFriction(p.balance) * prof.cleatGripScale * GRAVITY * live.brakingSpikeMult);
  const spd = Math.hypot(p.vel.x, p.vel.z);
  const momPen = spd > 0.32 ? (spd * (1.0 - clampCog((p.vel.x * dirX + p.vel.z * dirZ) / spd, -1, 1))) / (2.0 * aBrake) : 0;
  const cutPen = Math.max(0, p.brakingCutTimer) * 0.64 + Math.max(0, realRt.outerBrakeTimer[rSlot]) * 0.42 + Math.max(0, realRt.momentumSlamTimer[rSlot]) * 0.55 + Math.max(0, p.slideTimer) * 0.88 + Math.max(0, realRt.jostleBraceTimer[rSlot]) * 0.18 + (realRt.cleatAnchorSide[rSlot] !== 0 ? 0.035 : 0);
  const hipPen = Math.abs(wrapAnglePiFast(Math.atan2(dirZ, dirX) - p.pelvisYaw)) / Math.max(5.6, 11.6 * live.pelvisWhipMult);
  return clampCog(momPen + cutPen + hipPen, 0, 0.72);
}

export function computeCarrierDirectionalRelevanceBoostZeroGC(
  wx: number, wz: number, cx: number, cz: number, gazeYaw: number, maxBoost: number
): number {
  const dx = wx - cx, dz = wz - cz, dSq = dx * dx + dz * dz;
  if (dSq < 1.0) return 1.0;
  const d = Math.sqrt(dSq);
  const cosA = (dx * Math.cos(gazeYaw) + dz * Math.sin(gazeYaw)) / d;
  if (cosA <= -0.35) return 0.84;
  const lobe = clampCog((cosA + 0.35) / 1.35, 0, 1);
  return 1.0 + clampCog(maxBoost * lobe * lobe * (0.46 + 0.54 * Math.exp(-d / 44.0)), 0, L1_CARRIER_FACING_BOOST_MAX);
}

function evalCellPpcfHome(wx: number, wz: number, tBall: number, hBox: boolean, aBox: boolean, n: number): number {
  let hRate = 0, aRate = 0;
  for (let i = 0; i < n; i++) {
    if (_pAct[i] === 0 || _pOff[i] === 1) continue;
    const dx = wx - _pX[i], dz = wz - _pZ[i], dSq = dx * dx + dz * dz;
    let tau = 0.042;
    if (dSq >= 0.09) {
      const d = Math.sqrt(dSq), ux = dx / d, uz = dz / d;
      const cosP = ux * _pCos[i] + uz * _pSin[i];
      const env = cosP >= 0.866 ? 1.0 : cosP >= -0.5 ? 0.78 : 0.58;
      const brk = _pSpd[i] > 0.35 ? _pSpd[i] * (1.0 - (_pVx[i] * ux + _pVz[i] * uz) / _pSpd[i]) * _pBrkInv[i] : 0;
      tau = d * (_pInvV[i] / (0.72 + 0.28 * env)) + brk + (1.0 - cosP) * 0.052 + (_pSlide[i] === 1 && d > 1.85 ? 0.34 : 0);
    }
    const tot = tau + _pReact[i];
    if (tot - tBall > 2.45) continue;
    const f = 1.0 / (1.0 + Math.exp(-L1_SPEARMAN_LOGISTIC_K * (tBall - tot)));
    const isH = _pHome[i] === 1;
    const lam = _pGk[i] === 1 && ((isH && hBox) || (!isH && aBox)) ? 13.4 : _pLam[i];
    if (isH) hRate += f * lam; else aRate += f * lam;
  }
  const s = hRate + aRate;
  return s < 1e-4 ? 0.5 : hRate / s;
}

function computeCarrierDirBoostFast(
  wx: number, wz: number, cx: number, cz: number, cosYaw: number, sinYaw: number, maxBoost: number
): number {
  const dx = wx - cx, dz = wz - cz, dSq = dx * dx + dz * dz;
  if (dSq < 1.0) return 1.0;
  const d = Math.sqrt(dSq);
  const cosA = (dx * cosYaw + dz * sinYaw) / d;
  if (cosA <= -0.35) return 0.84;
  const lobe = clampCog((cosA + 0.35) / 1.35, 0, 1);
  const uD = d * 0.02272727;
  const expApprox = 1.0 / (1.0 + uD + 0.48 * uD * uD);
  return 1.0 + clampCog(maxBoost * lobe * lobe * (0.46 + 0.54 * expApprox), 0, L1_CARRIER_FACING_BOOST_MAX);
}

export function stepLayer1PitchControlAndRsvZeroGC(
  state: MatchEngineState, brainRt: AIBrainRuntime, pipe: AttackingCognitivePipelineSoA, possessionTeam: TeamSide
): void {
  const l1s = pipe.layer1Spatial;
  const realRt = getOrCreateRealismRuntime(state);
  const surface = state.surface ?? TurfSurfacePreset.DRY_GRASS;
  const prof = TURF_SURFACE_PROFILES[surface] ?? TURF_SURFACE_PROFILES[TurfSurfacePreset.DRY_GRASS];
  const cfg = DIFFICULTY_CONFIGS[state.difficulty];
  const { players, ball } = state;

  brainRt.homeOffsideLineX = computeOffsideLineX(TeamSide.AWAY, players, ball.pos.x);
  brainRt.awayOffsideLineX = computeOffsideLineX(TeamSide.HOME, players, ball.pos.x);

  let hCar: PlayerState | null = null, aCar: PlayerState | null = null, bestHD = 999, bestAD = 999;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (isPlayerSentOff(state, p.id)) continue;
    const d = p.id === ball.ownerId ? -1 : distXZ(p.pos, ball.pos);
    if (p.team === TeamSide.HOME && d < bestHD) { bestHD = d; hCar = p; }
    else if (p.team === TeamSide.AWAY && d < bestAD) { bestAD = d; aCar = p; }
  }

  const hHk = hCar ? computeLayer1SpatialSkillHooksZeroGC(hCar) : null;
  const hTier = hHk ? hHk.gridTier : SpatialGridResolutionTier.STANDARD_28X19;
  const hGain = hHk ? hHk.directionalRelevanceGain : 0.24;
  const aHk = aCar ? computeLayer1SpatialSkillHooksZeroGC(aCar) : null;
  const aTier = aHk ? aHk.gridTier : SpatialGridResolutionTier.STANDARD_28X19;
  const aGain = aHk ? aHk.directionalRelevanceGain : 0.24;
  l1s.activeGridTier2[0] = hTier; l1s.activeGridTier2[1] = aTier;

  const hYaw = hCar ? wrapAnglePiFast(hCar.pelvisYaw + hCar.torsoYaw * 0.55 + hCar.headYaw * 0.35) : 0;
  const aYaw = aCar ? wrapAnglePiFast(aCar.pelvisYaw + aCar.torsoYaw * 0.55 + aCar.headYaw * 0.35) : Math.PI;
  l1s.carrierFacingYaw2[0] = hYaw; l1s.carrierFacingYaw2[1] = aYaw;
  const cosHYaw = Math.cos(hYaw), sinHYaw = Math.sin(hYaw);
  const cosAYaw = Math.cos(aYaw), sinAYaw = Math.sin(aYaw);

  _pAct.fill(0);
  const pCount = Math.min(COGNITIVE_PLAYER_SLOTS, players.length);
  for (let i = 0; i < pCount; i++) {
    const p = players[i];
    const slot = getCanonicalSlot22(p);
    if (isPlayerSentOff(state, p.id) || Math.abs(p.pos.z) > PITCH_HALF_W + 2.2) continue;
    const live = readLiveSkillsZeroGC(p);
    l1s.lookaheadHorizon22[slot] = computeLayer1SpatialSkillHooksZeroGC(p).lookaheadHorizonSec;
    const react = clampCog(
      (p.team === TeamSide.AWAY ? cfg.aiReactionInterval * 0.54 : 0.15) * live.looseBallReactionMult * live.startupDelayMult +
      live.sprintTauSec * 0.4 + Math.max(0, live.defenderFreezeTimer) + Math.max(0, p.stumbleTimer) * 0.75, 0.032, 0.58
    );
    l1s.effReactionLatency22[slot] = react;
    const dbx = ball.pos.x - p.pos.x, dbz = ball.pos.z - p.pos.z, db = Math.hypot(dbx, dbz) || 1;
    l1s.outerCleatBrakePenalty22[slot] = computeOuterCleatBrakingPenaltySecZeroGC(p, realRt, dbx / db, dbz / db, surface);

    _pAct[i] = 1;
    const isH = p.team === TeamSide.HOME;
    _pHome[i] = isH ? 1 : 0; _pGk[i] = p.role === PlayerRole.GK ? 1 : 0; _pSlide[i] = p.slideTimer > 0.04 ? 1 : 0;
    const offL = isH ? brainRt.awayOffsideLineX : brainRt.homeOffsideLineX;
    _pOff[i] = p.team === possessionTeam && p.id !== ball.ownerId && isPlayerOffside(p, offL, brainRt) ? 1 : 0;
    _pX[i] = p.pos.x; _pZ[i] = p.pos.z; _pVx[i] = p.vel.x; _pVz[i] = p.vel.z;
    _pSpd[i] = Math.hypot(p.vel.x, p.vel.z); _pCos[i] = Math.cos(p.pelvisYaw); _pSin[i] = Math.sin(p.pelvisYaw);
    const mu = computeEffectiveCleatFriction(p.balance) * prof.cleatGripScale;
    const vTop = Math.max(3.8, live.effTopSpeedMps * (isH ? 1.0 : cfg.aiSpeedMultiplier) * clampCog(mu / MU_CLEAT_BASE, 0.54, 1.08) * live.topSpeedSurgeMult);
    _pInvV[i] = 1.0 / vTop;
    _pBrkInv[i] = 1.0 / Math.max(7.2, 2.0 * mu * GRAVITY * live.brakingSpikeMult);
    _pReact[i] = react + Math.max(0, p.plantTimer) * 0.45;
    _pLam[i] = (4.35 * (0.9 + 0.2 * live.effBallControlNorm)) / Math.max(0.88, PLAYER_WIDTH_SCALE);
  }

  const bx = ball.pos.x, bz = ball.pos.z;
  const hCx = hCar ? hCar.pos.x : bx, hCz = hCar ? hCar.pos.z : bz;
  const aCx = aCar ? aCar.pos.x : bx, aCz = aCar ? aCar.pos.z : bz;
  const passPrec = possessionTeam === TeamSide.HOME ? (hCar ? readLiveSkillsZeroGC(hCar).effPassingNorm : 0.75) : (aCar ? readLiveSkillsZeroGC(aCar).effPassingNorm : 0.75);

  const hasAniso = brainRt.positioning.gridEpoch > 1;
  const hasFusedLive532 = brainRt.positioning.gridEpoch > 0 && brainRt.opportunity.nexcpCount[0] > 0;
  const posPpcfH = brainRt.positioning.ppcfHome532;
  const oppPpcfH = brainRt.opportunity.ppcf532Home;

  const coarseOnly = !hasFusedLive532 && hTier === SpatialGridResolutionTier.COARSE_12X8 && aTier === SpatialGridResolutionTier.COARSE_12X8;
  if (coarseOnly) {
    for (let r = 0; r < L1_COARSE_ROWS; r++) {
      const wz = -PITCH_HALF_W + (r + 0.5) * COARSE_H, inBZ = Math.abs(wz) <= PENALTY_BOX_WIDTH * 0.5;
      for (let c = 0; c < L1_COARSE_COLS; c++) {
        const wx = -PITCH_HALF_L + (c + 0.5) * COARSE_W, dC = Math.hypot(wx - bx, wz - bz);
        _coarse96[r * L1_COARSE_COLS + c] = evalCellPpcfHome(wx, wz, estimateLayer1BallTravelSecZeroGC(dC, passPrec, surface, dC > 34.0), inBZ && wx <= -PITCH_HALF_L + PENALTY_BOX_DEPTH, inBZ && wx >= PITCH_HALF_L - PENALTY_BOX_DEPTH, pCount);
      }
    }
  }

  let peakIdx = -1, peakRsv = -1;
  const possH = possessionTeam === TeamSide.HOME;

  for (let idx = 0; idx < L1_BASE_CELLS; idx++) {
    if (_play532[idx] === 0) {
      l1s.ppcfHome532[idx] = 0.5; l1s.ppcfAway532[idx] = 0.5; l1s.rsvHome532[idx] = 0; l1s.rsvAway532[idx] = 0;
      continue;
    }
    const wx = _wx532[idx], wz = _wz532[idx];
    const dbxCell = wx - bx, dbzCell = wz - bz;
    const dBallSq = dbxCell * dbxCell + dbzCell * dbzCell;
    const dBall = Math.sqrt(dBallSq);
    let pHome: number;
    if (hasFusedLive532) {
      pHome = oppPpcfH[idx] * 0.64 + posPpcfH[idx] * 0.36;
    } else if (coarseOnly) {
      const u = clampCog((wx + PITCH_HALF_L) / COARSE_W - 0.5, 0, L1_COARSE_COLS - 1.001);
      const v = clampCog((wz + PITCH_HALF_W) / COARSE_H - 0.5, 0, L1_COARSE_ROWS - 1.001);
      const c0 = Math.floor(u), r0 = Math.floor(v), tx = u - c0, tz = v - r0, k = r0 * L1_COARSE_COLS + c0;
      pHome = (_coarse96[k] * (1 - tx) + _coarse96[k + 1] * tx) * (1 - tz) + (_coarse96[k + L1_COARSE_COLS] * (1 - tx) + _coarse96[k + L1_COARSE_COLS + 1] * tx) * tz;
    } else {
      const inBZ = Math.abs(wz) <= PENALTY_BOX_WIDTH * 0.5;
      const rawP = evalCellPpcfHome(wx, wz, estimateLayer1BallTravelSecZeroGC(dBall, passPrec, surface, dBall > 34.0), inBZ && wx <= -PITCH_HALF_L + PENALTY_BOX_DEPTH, inBZ && wx >= PITCH_HALF_L - PENALTY_BOX_DEPTH, pCount);
      pHome = hasAniso ? rawP * 0.84 + posPpcfH[idx] * 0.16 : rawP;
    }
    l1s.ppcfHome532[idx] = pHome; l1s.ppcfAway532[idx] = 1.0 - pHome;

    const rk = 0.5 + 0.5 / (1.0 + dBallSq / 1225.0);
    const clH = 0.75 + 0.25 * (brainRt.positioning.boxXgClaimHome532[idx] || 1.0);
    const clA = 0.75 + 0.25 * (brainRt.positioning.boxXgClaimAway532[idx] || 1.0);
    const rsvH = pHome * _xtH532[idx] * _z14H532[idx] * _sightH532[idx] * clH * rk * computeCarrierDirBoostFast(wx, wz, hCx, hCz, cosHYaw, sinHYaw, hGain);
    const rsvA = (1.0 - pHome) * _xtA532[idx] * _z14A532[idx] * _sightA532[idx] * clA * rk * computeCarrierDirBoostFast(wx, wz, aCx, aCz, cosAYaw, sinAYaw, aGain);
    l1s.rsvHome532[idx] = rsvH; l1s.rsvAway532[idx] = rsvA;
    const cur = possH ? rsvH : rsvA;
    if (dBall > 7.2 && dBall < 42.0 && cur > peakRsv) { peakRsv = cur; peakIdx = idx; }
  }

  const fineH = hTier === SpatialGridResolutionTier.CHRONOS_FINE_56X38;
  const fineA = aTier === SpatialGridResolutionTier.CHRONOS_FINE_56X38;
  if (fineH || fineA) {
    const pArrH = l1s.ppcfHome532;
    for (let fr = 0; fr < L1_FINE_ROWS; fr++) {
      const wz = _fineWz2128[fr * L1_FINE_COLS];
      const dbzF = wz - bz, dbzFSq = dbzF * dbzF;
      const fz = clampCog((wz - GRID_MIN_Z) / GRID_CELL_SIZE - 0.5, 0, GRID_ROWS - 1.001);
      const r0 = Math.floor(fz), tz = fz - r0, rowOff0 = r0 * GRID_COLS, rowOff1 = rowOff0 + GRID_COLS;
      const inBZ = Math.abs(wz) <= PENALTY_BOX_WIDTH * 0.5;
      for (let fc = 0; fc < L1_FINE_COLS; fc++) {
        const fi = fr * L1_FINE_COLS + fc;
        if (_finePlay2128[fi] === 0) { l1s.fineRsvHome2128[fi] = 0; l1s.fineRsvAway2128[fi] = 0; continue; }
        const wx = _fineWx2128[fi];
        const dbxF = wx - bx, dBallSq = dbxF * dbxF + dbzFSq, bi = (fr >> 1) * GRID_COLS + (fc >> 1);
        if (dBallSq > 324.0) { l1s.fineRsvHome2128[fi] = l1s.rsvHome532[bi]; l1s.fineRsvAway2128[fi] = l1s.rsvAway532[bi]; continue; }
        let pH: number;
        if (hasFusedLive532) {
          const fx = clampCog((wx - GRID_MIN_X) / GRID_CELL_SIZE_X - 0.5, 0, GRID_COLS - 1.001);
          const c0 = Math.floor(fx), tx = fx - c0;
          pH = (pArrH[rowOff0 + c0] * (1 - tx) + pArrH[rowOff0 + c0 + 1] * tx) * (1 - tz) +
               (pArrH[rowOff1 + c0] * (1 - tx) + pArrH[rowOff1 + c0 + 1] * tx) * tz;
        } else {
          const dBall = Math.sqrt(dBallSq);
          pH = evalCellPpcfHome(wx, wz, estimateLayer1BallTravelSecZeroGC(dBall, passPrec, surface, false), inBZ && wx <= -PITCH_HALF_L + PENALTY_BOX_DEPTH, inBZ && wx >= PITCH_HALF_L - PENALTY_BOX_DEPTH, pCount);
        }
        const rk = 0.5 + 0.5 / (1.0 + dBallSq / 1225.0);
        l1s.fineRsvHome2128[fi] = fineH ? pH * _fineXtZfH2128[fi] * rk * computeCarrierDirBoostFast(wx, wz, hCx, hCz, cosHYaw, sinHYaw, hGain) : l1s.rsvHome532[bi];
        l1s.fineRsvAway2128[fi] = fineA ? (1.0 - pH) * _fineXtZfA2128[fi] * rk * computeCarrierDirBoostFast(wx, wz, aCx, aCz, cosAYaw, sinAYaw, aGain) : l1s.rsvAway532[bi];
      }
    }
  }

  if (peakIdx >= 0) {
    const cSlot = possH ? (hCar ? getCanonicalSlot22(hCar) : 0) : (aCar ? getCanonicalSlot22(aCar) : 11);
    pushCognitiveOverlayZeroGC(pipe, CognitiveOverlayVfxKind.RSV_GLOW, possH ? 0 : 1, cSlot, bx, BALL_RADIUS, bz, _wx532[peakIdx], 0.04, _wz532[peakIdx], peakRsv, 0.16, possH ? 0x10b981 : 0xf59e0b);
  }
}

export function sampleCognitivePpcfAtWorldXZ(wx: number, wz: number, team: TeamSide, pipe: Readonly<AttackingCognitivePipelineSoA>): number {
  const arr = team === TeamSide.HOME ? pipe.layer1Spatial.ppcfHome532 : pipe.layer1Spatial.ppcfAway532;
  const fx = clampCog((wx - GRID_MIN_X) / GRID_CELL_SIZE_X - 0.5, 0, GRID_COLS - 1.001);
  const fz = clampCog((wz - GRID_MIN_Z) / GRID_CELL_SIZE - 0.5, 0, GRID_ROWS - 1.001);
  const c0 = Math.floor(fx), r0 = Math.floor(fz), tx = fx - c0, tz = fz - r0, i = r0 * GRID_COLS + c0;
  return (arr[i] * (1 - tx) + arr[i + 1] * tx) * (1 - tz) + (arr[i + GRID_COLS] * (1 - tx) + arr[i + GRID_COLS + 1] * tx) * tz;
}

export function sampleCognitiveRsvAtWorldXZ(wx: number, wz: number, team: TeamSide, pipe: Readonly<AttackingCognitivePipelineSoA>): number {
  const isH = team === TeamSide.HOME;
  if (pipe.layer1Spatial.activeGridTier2[isH ? 0 : 1] === SpatialGridResolutionTier.CHRONOS_FINE_56X38) {
    const f = isH ? pipe.layer1Spatial.fineRsvHome2128 : pipe.layer1Spatial.fineRsvAway2128;
    const ux = clampCog((wx - GRID_MIN_X) / FINE_W - 0.5, 0, L1_FINE_COLS - 1.001);
    const uz = clampCog((wz - GRID_MIN_Z) / FINE_H - 0.5, 0, L1_FINE_ROWS - 1.001);
    const c0 = Math.floor(ux), r0 = Math.floor(uz), tx = ux - c0, tz = uz - r0, k = r0 * L1_FINE_COLS + c0;
    const v = (f[k] * (1 - tx) + f[k + 1] * tx) * (1 - tz) + (f[k + L1_FINE_COLS] * (1 - tx) + f[k + L1_FINE_COLS + 1] * tx) * tz;
    if (v > 0) return v;
  }
  const arr = isH ? pipe.layer1Spatial.rsvHome532 : pipe.layer1Spatial.rsvAway532;
  const fx = clampCog((wx - GRID_MIN_X) / GRID_CELL_SIZE_X - 0.5, 0, GRID_COLS - 1.001);
  const fz = clampCog((wz - GRID_MIN_Z) / GRID_CELL_SIZE - 0.5, 0, GRID_ROWS - 1.001);
  const c0 = Math.floor(fx), r0 = Math.floor(fz), tx = fx - c0, tz = fz - r0, i = r0 * GRID_COLS + c0;
  return (arr[i] * (1 - tx) + arr[i + 1] * tx) * (1 - tz) + (arr[i + GRID_COLS] * (1 - tx) + arr[i + GRID_COLS + 1] * tx) * tz;
}

export function findPeakRsvProgressionPocketZeroGC(
  cx: number, cz: number, radiusM: number, team: TeamSide, pipe: Readonly<AttackingCognitivePipelineSoA>, out: ProgressionPocketSample = _pocketOut
): ProgressionPocketSample {
  out.found = false; out.rsvScore = -1;
  const rSq = radiusM * radiusM;
  for (let i = 0; i < L1_BASE_CELLS; i++) {
    if (_play532[i] === 0) continue;
    const wx = _wx532[i], wz = _wz532[i];
    if (Math.abs(wx) > COGNITIVE_PLAYABLE_BOUND_X || Math.abs(wz) > COGNITIVE_PLAYABLE_BOUND_Z) continue;
    if ((wx - cx) * (wx - cx) + (wz - cz) * (wz - cz) > rSq) continue;
    const rsv = sampleCognitiveRsvAtWorldXZ(wx, wz, team, pipe);
    if (rsv > out.rsvScore) {
      out.found = true; out.worldX = wx; out.worldZ = wz; out.rsvScore = rsv;
      out.ppcf = sampleCognitivePpcfAtWorldXZ(wx, wz, team, pipe);
    }
  }
  return out;
}
