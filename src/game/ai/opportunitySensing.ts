import {
  computeDragCoefficient,
  computeFlightAccelerationZeroGC,
  predictShotAtGoalPlaneZeroGC,
} from '../ballPhysics6DOF';
import {
  computeDirectionalPropulsionEnvelope,
  computeEffectiveCleatFriction,
} from '../biomechanics';
import {
  GRID_CELL_SIZE,
  GRID_CELL_SIZE_X,
  GRID_COLS,
  GRID_MIN_X,
  GRID_MIN_Z,
  GRID_ROWS,
  GRID_TOTAL_CELLS,
} from '../collisionTypes';
import {
  GOAL_HALF_W,
  GOAL_HEIGHT,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
  TURF_SURFACE_PROFILES,
} from '../constants';
import { clamp, getAttackDir } from '../physics';
import { isPlayerSentOff } from '../refereeFSM';
import { computeAthleteYawInertiaIyy } from '../rigidBodySolver';
import { readLiveSkillsZeroGC } from '../skills';
import {
  BallState,
  MatchEngineState,
  PlayerRole,
  PlayerState,
  TeamSide,
  TurfSurfacePreset,
  Vec3,
} from '../types';
import { computeExpectedGoals, isPlayerOffside, sampleXT } from './spatial';
import {
  AIBrainRuntime,
  OPP_TOP_K,
  OpportunityBrainBuffers,
  getReadOnlyOpportunityRuntime,
} from './types';

export { getReadOnlyOpportunityRuntime };

// ============================================================================
// PRE-ALLOCATED STAGE-1 AERODYNAMIC DRAG-CRISIS + MAGNUS LUT & PLAYER SOA CACHE
// ============================================================================
const LUT_SIZE = 64;
const LUT_MAX_SPEED = 38.0;
const _dragCrisisLut = new Float32Array(LUT_SIZE);
const _invAvgBallSpeedLut = new Float32Array(LUT_SIZE);

(function initAerodynamicLut(): void {
  for (let i = 0; i < LUT_SIZE; i++) {
    const v = Math.max(1.0, (i / (LUT_SIZE - 1)) * LUT_MAX_SPEED);
    const cd = computeDragCoefficient(v);
    _dragCrisisLut[i] = cd;
    // Effective mean horizontal speed retention over typical 14..30m pass flight with drag crisis
    const decelScale = 1.0 - clamp(cd * 0.34, 0.06, 0.22);
    _invAvgBallSpeedLut[i] = 1.0 / Math.max(4.5, v * decelScale);
  }
})();

const LOGISTIC_K_OPP = Math.PI / (Math.sqrt(3) * 0.45);
const NEXCP_GAMMA = 0.92;
const NEXCP_ALPHA = 0.18;

// Static 532-cell pitch geometry & xT LUTs pre-computed once at module load (0 runtime cost)
const _cellWx532 = new Float32Array(GRID_TOTAL_CELLS);
const _cellWz532 = new Float32Array(GRID_TOTAL_CELLS);
const _cellPlayable532 = new Uint8Array(GRID_TOTAL_CELLS);
const _cellInHomeBox532 = new Uint8Array(GRID_TOTAL_CELLS);
const _cellInAwayBox532 = new Uint8Array(GRID_TOTAL_CELLS);
const _cellXtHome532 = new Float32Array(GRID_TOTAL_CELLS);
const _cellXtAway532 = new Float32Array(GRID_TOTAL_CELLS);
const _cellShotConvHome532 = new Float32Array(GRID_TOTAL_CELLS);
const _cellShotConvAway532 = new Float32Array(GRID_TOTAL_CELLS);

(function initStaticOpportunityGrid532(): void {
  for (let row = 0; row < GRID_ROWS; row++) {
    const wz = GRID_MIN_Z + (row + 0.5) * GRID_CELL_SIZE;
    const inZ = Math.abs(wz) <= PITCH_HALF_W - 0.5;
    for (let col = 0; col < GRID_COLS; col++) {
      const idx = row * GRID_COLS + col;
      const wx = GRID_MIN_X + (col + 0.5) * GRID_CELL_SIZE_X;
      _cellWx532[idx] = wx;
      _cellWz532[idx] = wz;
      if (!inZ || Math.abs(wx) > PITCH_HALF_L - 0.5) {
        _cellPlayable532[idx] = 0;
        continue;
      }
      _cellPlayable532[idx] = 1;
      _cellInHomeBox532[idx] =
        wx <= -PITCH_HALF_L + PENALTY_BOX_DEPTH && Math.abs(wz) <= PENALTY_BOX_WIDTH * 0.5 ? 1 : 0;
      _cellInAwayBox532[idx] =
        wx >= PITCH_HALF_L - PENALTY_BOX_DEPTH && Math.abs(wz) <= PENALTY_BOX_WIDTH * 0.5 ? 1 : 0;
      _cellXtHome532[idx] = sampleXT(wx, wz, TeamSide.HOME);
      _cellXtAway532[idx] = sampleXT(wx, wz, TeamSide.AWAY);

      const dGoalH = Math.hypot(PITCH_HALF_L - wx, wz);
      const dGoalA = Math.hypot(-PITCH_HALF_L - wx, wz);
      _cellShotConvHome532[idx] =
        dGoalH < 30.0
          ? Math.exp(-dGoalH * 0.115) *
            (0.35 + 0.65 * Math.max(0, (PITCH_HALF_L - wx) / Math.max(1, dGoalH)))
          : 0.004;
      _cellShotConvAway532[idx] =
        dGoalA < 30.0
          ? Math.exp(-dGoalA * 0.115) *
            (0.35 + 0.65 * Math.max(0, (wx + PITCH_HALF_L) / Math.max(1, dGoalA)))
          : 0.004;
    }
  }
})();

// Flat O(22) pre-cached athlete biomechanical parameters per 10Hz refresh (0 heap allocations)
const _pActive = new Uint8Array(22);
const _pIsHome = new Uint8Array(22);
const _pIsGk = new Uint8Array(22);
const _pOffside = new Uint8Array(22);
const _pX = new Float32Array(22);
const _pZ = new Float32Array(22);
const _pVx = new Float32Array(22);
const _pVz = new Float32Array(22);
const _pPelvisYaw = new Float32Array(22);
const _pCosPelvis = new Float32Array(22);
const _pSinPelvis = new Float32Array(22);
const _pSpd = new Float32Array(22);
const _pInvVmax = new Float32Array(22);
const _pVmaxSq = new Float32Array(22);
const _pReactionBase = new Float32Array(22);
const _pTurnInertiaScale = new Float32Array(22);
const _pTrapRecoilBase = new Float32Array(22);
const _pLambdaControl = new Float32Array(22);
const _activeOrder22 = new Int32Array(22);

const _nexcpOrder = new Int32Array(32);
const _stage2VelScratch: Vec3 = { x: 0, y: 0, z: 0 };
const _stage2SpinScratch: Vec3 = { x: 0, y: 0, z: 0 };
const _stage2AccScratch: Vec3 = { x: 0, y: 0, z: 0 };
const _stage2BallScratch: BallState = {
  pos: { x: 0, y: 0.11, z: 0 },
  vel: { x: 0, y: 0, z: 0 },
  spin: { x: 0, y: 0, z: 0 },
  orientation: { x: 0, y: 0, z: 0, w: 1 },
  knucklePhase: 0,
  ownerId: null,
  lastTouchTeam: TeamSide.HOME,
  lastTouchPlayerId: null,
  targetReceiverId: null,
  stealImmunityTimer: 0,
  inGoalNet: null,
  activePassType: null,
  passOrigin: { x: 0, y: 0, z: 0 },
  passTarget: { x: 0, y: 0, z: 0 },
  passLineTimer: 0,
  impactDeform: 0,
  aerialLandingPos: null,
  headerInterceptPos: null,
  headerInterceptTime: 0,
};

export interface OpportunityCellSample {
  ppcf: number;
  epv: number;
  obso: number;
  deltaEpv: number;
}

const _sampleScratch: OpportunityCellSample = {
  ppcf: 0.5,
  epv: 0.04,
  obso: 0.01,
  deltaEpv: 0,
};

/**
 * Fast Stage-1 aerodynamic ball travel time + v4.0 first-touch trapDur estimator (Zero-GC).
 * Uses pre-allocated drag-crisis LUT (Cd: 0.47 -> 0.21) + Magnus backspin lift factor.
 */
export function estimateBallFlightAndTrapSecZeroGC(
  distM: number,
  spinBackRadPerSec: number,
  restitution: number,
  receiverTrapBaseSec: number
): number {
  if (distM <= 0.35) return 0.04;
  // Calibrated driven/lofted pass launch speed capped strictly under RECEIVER_TRAP_MAX_SPEED (22.5 m/s)
  const vLaunch = clamp(10.5 + distM * 0.44, 10.5, 22.2);
  const lutIdx = Math.min(
    LUT_SIZE - 1,
    Math.max(0, Math.round((vLaunch / LUT_MAX_SPEED) * (LUT_SIZE - 1)))
  );
  const magnusHangMult = 1.0 + clamp(Math.abs(spinBackRadPerSec) * 0.0022, 0, 0.085);
  const tFlight = distM * _invAvgBallSpeedLut[lutIdx] * magnusHangMult;
  const arrivalSpd = vLaunch * (1.0 - clamp(_dragCrisisLut[lutIdx] * 0.36, 0.08, 0.25));
  const speedRatio = clamp(arrivalSpd / 22.5, 0, 1);
  // Mirror touchPhysics.ts computeFirstTouchRecoilZeroGC trapDur [0.16..0.52s]
  const trapDur = clamp(
    receiverTrapBaseSec + speedRatio * 0.16 + Math.max(0, restitution - 0.6) * 0.12,
    0.14,
    0.52
  );
  return tFlight + trapDur * 0.55;
}

/**
 * Biomechanical & skill-coupled player arrival time at world coordinate (wx, wz).
 * Couples computeDirectionalPropulsionEnvelope (1.00 / 0.78 / 0.58), computeEffectiveCleatFriction,
 * dual-reservoir anaerobicBuffer/stamina, Player_Skills_Core live Speed/Passing, and I_yy yaw inertia.
 */
export function computeBiomechanicalCellInterceptZeroGC(
  player: PlayerState,
  wx: number,
  wz: number
): number {
  const dx = wx - player.pos.x;
  const dz = wz - player.pos.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 0.22) return 0.04;

  const live = readLiveSkillsZeroGC(player);
  const moveAngle = Math.atan2(dz, dx);
  const dirEnvelope = computeDirectionalPropulsionEnvelope(moveAngle - player.pelvisYaw);
  const muCleat = computeEffectiveCleatFriction(player.balance);
  const tractionRatio = clamp(muCleat / 0.88, 0.52, 1.0);
  const fatigueBoost = 0.86 + 0.14 * clamp(player.anaerobicBuffer, 0, 1);

  const effVmax = Math.max(3.4, live.effTopSpeedMps * (0.72 + 0.28 * dirEnvelope) * tractionRatio * fatigueBoost);

  // Velocity alignment & braking-turn latency coupled to v5.0 I_yy rotational inertia
  const curSpd = Math.hypot(player.vel.x, player.vel.z);
  let turnBrakePenalty = 0;
  if (curSpd > 0.35) {
    const cosTheta = clamp((player.vel.x * dx + player.vel.z * dz) / (curSpd * dist), -1, 1);
    const aBrake = Math.max(4.2, 6.5 * tractionRatio);
    turnBrakePenalty = (curSpd * (1.0 - cosTheta)) / (2.0 * aBrake);
  }
  const iyy = computeAthleteYawInertiaIyy(player.massKg);
  const yawDelta = Math.abs(Math.atan2(Math.sin(moveAngle - player.pelvisYaw), Math.cos(moveAngle - player.pelvisYaw)));
  const iyyTurnDelay = (yawDelta / Math.PI) * 0.16 * (iyy / 3.66);

  const plantDelay =
    Math.max(0, player.plantTimer) +
    Math.max(0, player.brakingCutTimer) * 0.7 +
    Math.max(0, player.stumbleTimer) +
    (player.slideTimer > 0 ? 0.65 : 0);

  const tauAccel = live.sprintTauSec * (1.15 - 0.15 * dirEnvelope);
  return tauAccel + plantDelay + turnBrakePenalty + iyyTurnDelay + dist / effVmax;
}

function insertTopKCandidateZeroGC(
  idxArr: Int32Array,
  valArr: Float32Array,
  currentCount: number,
  cellIdx: number,
  deltaEpv: number
): number {
  let count = currentCount;
  if (count < OPP_TOP_K) {
    let pos = count;
    while (pos > 0 && deltaEpv > valArr[pos - 1]) {
      valArr[pos] = valArr[pos - 1];
      idxArr[pos] = idxArr[pos - 1];
      pos--;
    }
    valArr[pos] = deltaEpv;
    idxArr[pos] = cellIdx;
    return count + 1;
  }
  if (deltaEpv <= valArr[OPP_TOP_K - 1]) {
    return count;
  }
  let pos = OPP_TOP_K - 1;
  while (pos > 0 && deltaEpv > valArr[pos - 1]) {
    valArr[pos] = valArr[pos - 1];
    idxArr[pos] = idxArr[pos - 1];
    pos--;
  }
  valArr[pos] = deltaEpv;
  idxArr[pos] = cellIdx;
  return OPP_TOP_K;
}

function updateNexCPConformalThresholdZeroGC(
  opp: OpportunityBrainBuffers,
  teamIdx: 0 | 1,
  peakScore: number
): void {
  const hist = teamIdx === 0 ? opp.nexcpHistoryHome : opp.nexcpHistoryAway;
  const head = opp.nexcpHead[teamIdx];
  hist[head] = peakScore;
  opp.nexcpHead[teamIdx] = (head + 1) & 31;
  const count = Math.min(32, opp.nexcpCount[teamIdx] + 1);
  opp.nexcpCount[teamIdx] = count;

  if (count < 4) {
    opp.nexcpThreshold[teamIdx] = 0.08;
    opp.opportunityAlertActive[teamIdx] = peakScore >= 0.08 ? 1 : 0;
    return;
  }

  // Sort indices [0..count-1] by ascending conformity score (insertion sort on pre-allocated _nexcpOrder)
  for (let i = 0; i < count; i++) {
    _nexcpOrder[i] = i;
  }
  for (let i = 1; i < count; i++) {
    const key = _nexcpOrder[i];
    const keyVal = hist[key];
    let j = i - 1;
    while (j >= 0 && hist[_nexcpOrder[j]] > keyVal) {
      _nexcpOrder[j + 1] = _nexcpOrder[j];
      j--;
    }
    _nexcpOrder[j + 1] = key;
  }

  const newestSlot = (opp.nexcpHead[teamIdx] + 31) & 31;
  let totalWeight = 0;
  for (let i = 0; i < count; i++) {
    const age = (newestSlot - i + 32) & 31;
    if (age < count) {
      totalWeight += Math.pow(NEXCP_GAMMA, age);
    }
  }

  const targetQuantileWeight = (1.0 - NEXCP_ALPHA) * totalWeight;
  let accumW = 0;
  let threshold = hist[_nexcpOrder[count - 1]];
  for (let k = 0; k < count; k++) {
    const slot = _nexcpOrder[k];
    const age = (newestSlot - slot + 32) & 31;
    accumW += Math.pow(NEXCP_GAMMA, age);
    if (accumW >= targetQuantileWeight) {
      threshold = hist[slot];
      break;
    }
  }

  opp.nexcpThreshold[teamIdx] = clamp(threshold, 0.04, 0.72);
  opp.opportunityAlertActive[teamIdx] = peakScore >= opp.nexcpThreshold[teamIdx] ? 1 : 0;
}

/**
 * Stage 2 Exact 120Hz 6-DOF Rollout Verification strictly bounded to Top-K (K <= 6) candidate cells.
 * Evaluates true drag-crisis + Magnus pass trajectory & shot-plane conversion probability.
 */
function runStage2Exact6DofTopKZeroGC(
  state: MatchEngineState,
  opp: OpportunityBrainBuffers,
  team: TeamSide
): void {
  const isHome = team === TeamSide.HOME;
  const teamIdx = isHome ? 0 : 1;
  const count = opp.topKCount[teamIdx];
  const idxArr = isHome ? opp.topKCellIdxHome : opp.topKCellIdxAway;
  const baseArr = isHome ? opp.topKDeltaEpvHome : opp.topKDeltaEpvAway;
  const outArr = isHome ? opp.topKVerified6DofHome : opp.topKVerified6DofAway;
  const dir = getAttackDir(team);
  const oppGoalX = dir * PITCH_HALF_L;

  outArr.fill(0);
  const bx = state.ball.pos.x;
  const bz = state.ball.pos.z;

  for (let k = 0; k < count; k++) {
    const cellIdx = idxArr[k];
    if (cellIdx < 0 || cellIdx >= GRID_TOTAL_CELLS) continue;
    const row = Math.floor(cellIdx / GRID_COLS);
    const col = cellIdx - row * GRID_COLS;
    const wx = GRID_MIN_X + (col + 0.5) * GRID_CELL_SIZE_X;
    const wz = GRID_MIN_Z + (row + 0.5) * GRID_CELL_SIZE;

    // 1. Sub-stepped 6-DOF aerodynamic pass flight check (4 sub-steps over flight horizon)
    const dx = wx - bx;
    const dz = wz - bz;
    const dist = Math.hypot(dx, dz);
    let passReachFactor = 1.0;
    if (dist > 2.5) {
      const v0 = clamp(11.0 + dist * 0.42, 11.0, 21.8); // strictly < 22.5 m/s trap ceiling
      const ux = dx / dist;
      const uz = dz / dist;
      _stage2VelScratch.x = ux * v0;
      _stage2VelScratch.y = dist > 20 ? 3.8 : 0.9;
      _stage2VelScratch.z = uz * v0;
      _stage2SpinScratch.x = -uz * 14.0;
      _stage2SpinScratch.y = 0;
      _stage2SpinScratch.z = ux * 14.0;

      const totalT = dist / Math.max(8.0, v0 * 0.86);
      const subDt = totalT * 0.25;
      let px = bx;
      let py = 0.18;
      let pz = bz;
      for (let s = 0; s < 4; s++) {
        computeFlightAccelerationZeroGC(
          py,
          _stage2VelScratch.x,
          _stage2VelScratch.y,
          _stage2VelScratch.z,
          _stage2SpinScratch.x,
          _stage2SpinScratch.y,
          _stage2SpinScratch.z,
          0,
          _stage2AccScratch
        );
        _stage2VelScratch.x += _stage2AccScratch.x * subDt;
        _stage2VelScratch.y += _stage2AccScratch.y * subDt;
        _stage2VelScratch.z += _stage2AccScratch.z * subDt;
        px += _stage2VelScratch.x * subDt;
        py = Math.max(0.11, py + _stage2VelScratch.y * subDt);
        pz += _stage2VelScratch.z * subDt;
      }
      const arrivalSpd = Math.hypot(_stage2VelScratch.x, _stage2VelScratch.z);
      const driftErr = Math.hypot(px - wx, pz - wz);
      const trapSafe = arrivalSpd < 22.5 ? 1.0 : 0.72;
      passReachFactor = clamp(1.0 - driftErr * 0.035, 0.65, 1.05) * trapSafe;
    }

    // 2. Exact 6-DOF goal-plane shot predictor on top-2 candidate cells within 28.5m shooting range
    const distGoal = Math.hypot(oppGoalX - wx, wz);
    let shotPlaneBonus = 0;
    if (distGoal < 28.5) {
      if (k < 2) {
        const aimZ = clamp(wz * 0.35, -GOAL_HALF_W + 0.45, GOAL_HALF_W - 0.45);
        const gDx = oppGoalX - wx;
        const gDz = aimZ - wz;
        const gLen = Math.hypot(gDx, gDz) || 1;
        const shotSpd = 24.5;
        _stage2BallScratch.pos.x = wx;
        _stage2BallScratch.pos.y = 0.14;
        _stage2BallScratch.pos.z = wz;
        _stage2BallScratch.vel.x = (gDx / gLen) * shotSpd;
        _stage2BallScratch.vel.y = clamp(1.45 + distGoal * 0.08, 1.45, 3.6);
        _stage2BallScratch.vel.z = (gDz / gLen) * shotSpd;
        _stage2BallScratch.spin.x = 0;
        _stage2BallScratch.spin.y = wz >= 0 ? -18 : 18;
        _stage2BallScratch.spin.z = 0;

        const pred = predictShotAtGoalPlaneZeroGC(_stage2BallScratch, oppGoalX, -dir);
        if (
          pred.willCross &&
          Math.abs(pred.z) <= GOAL_HALF_W - 0.12 &&
          pred.y >= 0.08 &&
          pred.y <= GOAL_HEIGHT - 0.12
        ) {
          shotPlaneBonus = 0.085 * clamp(pred.speedAtPlane / 24.0, 0.6, 1.15);
        }
      } else {
        shotPlaneBonus = 0.075 * clamp((28.5 - distGoal) / 20.0, 0.2, 0.95);
      }
    }

    outArr[k] = baseArr[k] * passReachFactor + shotPlaneBonus;
  }
}

/**
 * 10Hz Biomechanical Pitch Control, EPV, OBSO, Turnover-Adjusted Delta-EPV & 1-Second xG+ Surface Update.
 * Evaluates on the 28x19 (532-cell, 4.0m) grid aligned with CollisionRigidBodyRuntime under a <0.8ms two-stage budget guard.
 */
export function stepOpportunitySensing10HzZeroGC(
  state: MatchEngineState,
  rt: AIBrainRuntime,
  possessionTeam: TeamSide
): void {
  const t0 =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : 0;

  const opp = rt.opportunity;
  const { players, ball } = state;
  const surfProf =
    TURF_SURFACE_PROFILES[state.surface] ?? TURF_SURFACE_PROFILES[TurfSurfacePreset.DRY_GRASS];
  const restitution = surfProf.restitutionBase;

  // 1. Pre-cache O(22) player biomechanical & skill parameters into flat TypedArrays
  const pCount = Math.min(22, players.length);
  for (let i = 0; i < 22; i++) _pActive[i] = 0;

  for (let i = 0; i < pCount; i++) {
    const p = players[i];
    if (isPlayerSentOff(state, p.id) || Math.abs(p.pos.z) > PITCH_HALF_W + 1.8) {
      continue;
    }
    _pActive[i] = 1;
    const isHome = p.team === TeamSide.HOME;
    _pIsHome[i] = isHome ? 1 : 0;
    _pIsGk[i] = p.role === PlayerRole.GK ? 1 : 0;
    const offLine = isHome ? rt.awayOffsideLineX : rt.homeOffsideLineX;
    _pOffside[i] =
      p.team === possessionTeam &&
      p.id !== ball.ownerId &&
      isPlayerOffside(p, offLine, rt)
        ? 1
        : 0;

    _pX[i] = p.pos.x;
    _pZ[i] = p.pos.z;
    _pVx[i] = p.vel.x;
    _pVz[i] = p.vel.z;
    _pSpd[i] = Math.sqrt(p.vel.x * p.vel.x + p.vel.z * p.vel.z);
    _pPelvisYaw[i] = p.pelvisYaw;
    _pCosPelvis[i] = Math.cos(p.pelvisYaw);
    _pSinPelvis[i] = Math.sin(p.pelvisYaw);

    const live = readLiveSkillsZeroGC(p);
    const muCleat = computeEffectiveCleatFriction(p.balance);
    const tractionRatio = clamp(muCleat / 0.88, 0.52, 1.0);
    const fatigueBoost = 0.86 + 0.14 * clamp(p.anaerobicBuffer, 0, 1);
    const baseVmax = Math.max(3.6, live.effTopSpeedMps * tractionRatio * fatigueBoost);
    _pInvVmax[i] = 1.0 / baseVmax;
    _pVmaxSq[i] = baseVmax * baseVmax;

    const plantDelay =
      Math.max(0, p.plantTimer) +
      Math.max(0, p.brakingCutTimer) * 0.7 +
      Math.max(0, p.stumbleTimer) +
      (p.slideTimer > 0 ? 0.65 : 0);
    _pReactionBase[i] = live.sprintTauSec + plantDelay;
    _pTurnInertiaScale[i] = 0.15 * (computeAthleteYawInertiaIyy(p.massKg) / 3.66);
    _pTrapRecoilBase[i] = 0.24 - live.effPassPrecision * 0.08 + (1.0 - clamp(p.matchStamina, 0.3, 1.0)) * 0.08;
    _pLambdaControl[i] = p.role === PlayerRole.GK ? 12.9 : 4.3;
  }

  let activeCount = 0;
  for (let step = 0; step < pCount; step++) {
    const idx = step < 11 ? 10 - step : 32 - step;
    if (idx < pCount && _pActive[idx] === 1 && _pOffside[idx] === 0) {
      _activeOrder22[activeCount++] = idx;
    }
  }

  const bx = ball.pos.x;
  const bz = ball.pos.z;
  const ballBackSpin = Math.hypot(ball.spin.x, ball.spin.z);
  const invTwoSigmaSq = 1.0 / (2.0 * 23.9 * 23.9);

  opp.topKCount[0] = 0;
  opp.topKCount[1] = 0;
  let peakDeltaHome = -1.0;
  let peakDeltaAway = -1.0;
  let usedCheckerboardFallback = false;

  const epvPriorHome = opp.carEpvPrior[0] || 1.0;
  const epvPriorAway = opp.carEpvPrior[1] || 1.0;

  // 2. Stage 1: Screen 28x19 (532-cell) opportunity grid with deterministic D2-symmetric temporal subgrid
  const warmCheckerReady = opp.nexcpCount[0] >= 1;
  const useQuarterSubgrid = opp.nexcpCount[0] >= 2;
  const subgridPhase = opp.checkerboardPhase & 3;
  for (let row = 0; row < GRID_ROWS; row++) {
    const wz = GRID_MIN_Z + (row + 0.5) * GRID_CELL_SIZE;
    const symRow = row < 9 ? row : 18 - row;

    if (!usedCheckerboardFallback && warmCheckerReady) {
      usedCheckerboardFallback = true;
    }

    for (let col = 0; col < GRID_COLS; col++) {
      const cellIdx = row * GRID_COLS + col;
      if (_cellPlayable532[cellIdx] === 0) {
        if (!warmCheckerReady) {
          opp.ppcf532Home[cellIdx] = 0.5;
          opp.ppcf532Away[cellIdx] = 0.5;
          opp.epv532Home[cellIdx] = 0;
          opp.epv532Away[cellIdx] = 0;
          opp.obso532Home[cellIdx] = 0;
          opp.obso532Away[cellIdx] = 0;
          opp.deltaEpv532Home[cellIdx] = 0;
          opp.deltaEpv532Away[cellIdx] = 0;
        }
        continue;
      }

      const wx = _cellWx532[cellIdx];
      const dBallSq = (wx - bx) * (wx - bx) + (wz - bz) * (wz - bz);
      const uBall = dBallSq * invTwoSigmaSq;
      const transKernel = 1.0 / (1.0 + uBall + 0.48 * uBall * uBall);

      const symCol = col < 14 ? col : 27 - col;
      const skipSubgridCell = useQuarterSubgrid
        ? ((((symRow & 1) << 1) | (symCol & 1))) !== subgridPhase
        : usedCheckerboardFallback && ((symRow + symCol + (subgridPhase & 1)) & 1) === 1;
      if (skipSubgridCell) {
        const cachedHome = opp.deltaEpv532Home[cellIdx] * (0.45 + 0.55 * transKernel);
        const cachedAway = opp.deltaEpv532Away[cellIdx] * (0.45 + 0.55 * transKernel);
        if (wx > -32.0) {
          opp.topKCount[0] = insertTopKCandidateZeroGC(
            opp.topKCellIdxHome,
            opp.topKDeltaEpvHome,
            opp.topKCount[0],
            cellIdx,
            cachedHome
          );
          if (cachedHome > peakDeltaHome) peakDeltaHome = cachedHome;
        }
        if (wx < 32.0) {
          opp.topKCount[1] = insertTopKCandidateZeroGC(
            opp.topKCellIdxAway,
            opp.topKDeltaEpvAway,
            opp.topKCount[1],
            cellIdx,
            cachedAway
          );
          if (cachedAway > peakDeltaAway) peakDeltaAway = cachedAway;
        }
        continue;
      }

      const dBall = Math.sqrt(dBallSq);
      const tBall = estimateBallFlightAndTrapSecZeroGC(dBall, ballBackSpin, restitution, 0.2);

      let minHomeTau = 99.0;
      let secondHomeTau = 99.0;
      let minAwayTau = 99.0;
      let secondAwayTau = 99.0;
      let homeGkInBox = false;
      let awayGkInBox = false;

      const inHomePenBox = _cellInHomeBox532[cellIdx] === 1;
      const inAwayPenBox = _cellInAwayBox532[cellIdx] === 1;

      for (let k = 0; k < activeCount; k++) {
        const i = _activeOrder22[k];
        const isHomeP = _pIsHome[i] === 1;
        const dx = wx - _pX[i];
        const dz = wz - _pZ[i];
        const distSq = dx * dx + dz * dz;

        if (_pIsGk[i] === 1 && distSq < 196.0) {
          if (isHomeP && inHomePenBox) homeGkInBox = true;
          else if (!isHomeP && inAwayPenBox) awayGkInBox = true;
        }

        // Exact lower-bound cull: tau >= _pReactionBase[i] + _pTrapRecoilBase[i]*0.25 + sqrt(distSq)*_pInvVmax[i]
        const curSecondTau = isHomeP ? secondHomeTau : secondAwayTau;
        if (curSecondTau < 90.0 && distSq >= 0.0625) {
          const slack = curSecondTau - _pReactionBase[i] - _pTrapRecoilBase[i] * 0.25;
          if (slack <= 0 || distSq >= slack * slack * _pVmaxSq[i]) continue;
        }

        let tau: number;
        if (distSq < 0.0625) {
          tau = 0.05;
        } else {
          const dist = Math.sqrt(distSq);
          const invDist = 1.0 / dist;
          const cosRel = (dx * _pCosPelvis[i] + dz * _pSinPelvis[i]) * invDist;
          const dirEnv = cosRel >= 0.866025 ? 1.0 : cosRel >= -0.5 ? 0.78 : 0.58;
          const invSpd = _pInvVmax[i] / (0.72 + 0.28 * dirEnv);

          const spd = _pSpd[i];
          let brakeTurn = 0;
          if (spd > 0.4) {
            const cosT = ((_pVx[i] * dx + _pVz[i] * dz) * invDist) / spd;
            brakeTurn = spd * (1.0 - cosT) * 0.0769;
          }
          const turnDelay = (1.0 - cosRel) * 0.5 * _pTurnInertiaScale[i];
          tau = _pReactionBase[i] + brakeTurn + turnDelay + dist * invSpd + _pTrapRecoilBase[i] * 0.25;
        }

        if (isHomeP) {
          if (tau < minHomeTau) {
            secondHomeTau = minHomeTau;
            minHomeTau = tau;
          } else if (tau < secondHomeTau) {
            secondHomeTau = tau;
          }
        } else {
          if (tau < minAwayTau) {
            secondAwayTau = minAwayTau;
            minAwayTau = tau;
          } else if (tau < secondAwayTau) {
            secondAwayTau = tau;
          }
        }
      }

      const effHomeTau =
        Math.max(tBall, minHomeTau) -
        (secondHomeTau < minHomeTau + 0.85 ? 0.08 : 0) -
        (homeGkInBox ? 0.24 : 0);
      const effAwayTau =
        Math.max(tBall, minAwayTau) -
        (secondAwayTau < minAwayTau + 0.85 ? 0.08 : 0) -
        (awayGkInBox ? 0.24 : 0);
      const ppcfHome = 1.0 / (1.0 + Math.exp(-LOGISTIC_K_OPP * (effAwayTau - effHomeTau)));
      const ppcfAway = 1.0 - ppcfHome;

      opp.ppcf532Home[cellIdx] = ppcfHome;
      opp.ppcf532Away[cellIdx] = ppcfAway;

      const xtH = _cellXtHome532[cellIdx];
      const xtA = _cellXtAway532[cellIdx];
      const shotConvHome = _cellShotConvHome532[cellIdx];
      const shotConvAway = _cellShotConvAway532[cellIdx];

      const epvHome = (xtH * 0.68 + shotConvHome * 0.48) * ppcfHome * epvPriorHome;
      const epvAway = (xtA * 0.68 + shotConvAway * 0.48) * ppcfAway * epvPriorAway;

      const ppcfHomeAlpha = ppcfHome * (0.96 + 0.04 * ppcfHome);
      const ppcfAwayAlpha = ppcfAway * (0.96 + 0.04 * ppcfAway);
      const obsoHome = transKernel * ppcfHomeAlpha * (xtH * 0.5 + shotConvHome * 0.65);
      const obsoAway = transKernel * ppcfAwayAlpha * (xtA * 0.5 + shotConvAway * 0.65);

      // Turnover-adjusted valuation: Delta-EPV = EPV_att - EPV_opp_counter
      const counterRiskOnHomeTurnover = ppcfAway * (xtA * 0.74 + shotConvAway * 0.52);
      const counterRiskOnAwayTurnover = ppcfHome * (xtH * 0.74 + shotConvHome * 0.52);
      const deltaEpvHome = epvHome - counterRiskOnHomeTurnover * 0.58;
      const deltaEpvAway = epvAway - counterRiskOnAwayTurnover * 0.58;

      opp.epv532Home[cellIdx] = epvHome;
      opp.epv532Away[cellIdx] = epvAway;
      opp.obso532Home[cellIdx] = obsoHome;
      opp.obso532Away[cellIdx] = obsoAway;
      opp.deltaEpv532Home[cellIdx] = deltaEpvHome;
      opp.deltaEpv532Away[cellIdx] = deltaEpvAway;

      // Track Top-K (K <= 6) forward/playable opportunity candidates per team
      const scoreHome = deltaEpvHome * (0.45 + 0.55 * transKernel);
      const scoreAway = deltaEpvAway * (0.45 + 0.55 * transKernel);
      if (wx > -32.0) {
        opp.topKCount[0] = insertTopKCandidateZeroGC(
          opp.topKCellIdxHome,
          opp.topKDeltaEpvHome,
          opp.topKCount[0],
          cellIdx,
          scoreHome
        );
        if (scoreHome > peakDeltaHome) peakDeltaHome = scoreHome;
      }
      if (wx < 32.0) {
        opp.topKCount[1] = insertTopKCandidateZeroGC(
          opp.topKCellIdxAway,
          opp.topKDeltaEpvAway,
          opp.topKCount[1],
          cellIdx,
          scoreAway
        );
        if (scoreAway > peakDeltaAway) peakDeltaAway = scoreAway;
      }
    }
  }

  opp.checkerboardPhase = (opp.checkerboardPhase + 1) & 3;
  const t1 =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : 0;
  opp.lastStage1Ms = t1 - t0;

  // 3. Stage 2: Exact 120Hz 6-DOF Rollouts strictly on Top-K (K <= 6) for active possession team (and loose-ball opponent counter)
  runStage2Exact6DofTopKZeroGC(state, opp, possessionTeam);
  const otherTeam = possessionTeam === TeamSide.HOME ? TeamSide.AWAY : TeamSide.HOME;
  if (state.ball.ownerId === null && (opp.checkerboardPhase & 1) === 1) {
    runStage2Exact6DofTopKZeroGC(state, opp, otherTeam);
  }
  const t2 =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : 0;
  opp.lastStage2Ms = t2 - t1;

  // 4. 1-Second Joint Shot-Occurrence Probability xG+ = 1 - Prod_{t=0..9}(1 - xS_t * xG_t)
  updateJointXgPlus1SecZeroGC(state, rt, possessionTeam);

  // 5. NexCP Exponentially Weighted Non-Exchangeable Conformal Quantiles
  updateNexCPConformalThresholdZeroGC(opp, 0, Math.max(0, peakDeltaHome));
  updateNexCPConformalThresholdZeroGC(opp, 1, Math.max(0, peakDeltaAway));
}

/**
 * Updates 1-second rolling joint shot-occurrence probability xG+ = 1 - Prod(1 - xS_t * xG_t),
 * eliminating v3.0's 2.2s rebound double-counting.
 */
export function updateJointXgPlus1SecZeroGC(
  state: MatchEngineState,
  rt: AIBrainRuntime,
  possessionTeam: TeamSide
): void {
  const opp = rt.opportunity;
  const possIdx: 0 | 1 = possessionTeam === TeamSide.HOME ? 0 : 1;
  const defIdx: 0 | 1 = possIdx === 0 ? 1 : 0;

  // Clear defending team's rolling possession shot window on turnover so rebounds/turnovers never double-count
  const defWin = defIdx === 0 ? opp.xgPlusWindowHome : opp.xgPlusWindowAway;
  defWin.fill(0);
  opp.xgPlusAgg[defIdx] = 0;

  let hazard = 0;
  if (state.ball.ownerId !== null) {
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      if (p.id === state.ball.ownerId && p.team === possessionTeam) {
        const dir = getAttackDir(p.team);
        const dGoal = Math.hypot(dir * PITCH_HALF_L - p.pos.x, p.pos.z);
        if (dGoal < 30.0) {
          const xg = computeExpectedGoals(p, state);
          // Instantaneous 0.1s shot-attempt occurrence probability xS_t in [0..0.38]
          const ppcf = sampleOpportunity532ZeroGC(p.pos.x, p.pos.z, p.team, opp, _sampleScratch).ppcf;
          const xS = clamp((30.0 - dGoal) / 30.0, 0, 1) * (0.14 + 0.24 * ppcf);
          hazard = clamp(xS * xg, 0, 0.96);
        }
        break;
      }
    }
  }

  const win = possIdx === 0 ? opp.xgPlusWindowHome : opp.xgPlusWindowAway;
  const cur = opp.xgPlusCursor[possIdx] % 10;
  win[cur] = hazard;
  opp.xgPlusCursor[possIdx] = (cur + 1) % 10;

  let survivalProd = 1.0;
  for (let k = 0; k < 10; k++) {
    survivalProd *= 1.0 - clamp(win[k], 0, 0.99);
  }
  opp.xgPlusAgg[possIdx] = clamp(1.0 - survivalProd, 0, 0.999);
}

/**
 * Pure analytical 1-second joint xG+ helper for testing and multi-step possession rollouts:
 * xG+ = 1 - Prod_{t}(1 - xS_t * xG_t). Guaranteed bounded in [0, 1] without additive rebound inflation.
 */
export function aggregateJointXgPlusZeroGC(
  shotProbs: ArrayLike<number>,
  xgValues: ArrayLike<number>,
  length: number
): number {
  const n = Math.min(length, shotProbs.length, xgValues.length);
  let survival = 1.0;
  for (let i = 0; i < n; i++) {
    const xs = clamp(shotProbs[i], 0, 1);
    const xg = clamp(xgValues[i], 0, 1);
    survival *= 1.0 - xs * xg;
  }
  return clamp(1.0 - survival, 0, 1);
}

/**
 * O(1) Zero-GC bilinear sampler over the 28x19 (532-cell) Opportunity Brain surface.
 */
export function sampleOpportunity532ZeroGC(
  wx: number,
  wz: number,
  team: TeamSide,
  opp: Readonly<OpportunityBrainBuffers>,
  out: OpportunityCellSample = _sampleScratch
): OpportunityCellSample {
  const fx = clamp((wx - GRID_MIN_X) / GRID_CELL_SIZE_X - 0.5, 0, GRID_COLS - 1.001);
  const fz = clamp((wz - GRID_MIN_Z) / GRID_CELL_SIZE - 0.5, 0, GRID_ROWS - 1.001);
  const c0 = Math.floor(fx);
  const r0 = Math.floor(fz);
  const c1 = Math.min(GRID_COLS - 1, c0 + 1);
  const r1 = Math.min(GRID_ROWS - 1, r0 + 1);
  const tx = fx - c0;
  const tz = fz - r0;

  const isHome = team === TeamSide.HOME;
  const ppcfArr = isHome ? opp.ppcf532Home : opp.ppcf532Away;
  const epvArr = isHome ? opp.epv532Home : opp.epv532Away;
  const obsoArr = isHome ? opp.obso532Home : opp.obso532Away;
  const dEpvArr = isHome ? opp.deltaEpv532Home : opp.deltaEpv532Away;

  const i00 = r0 * GRID_COLS + c0;
  const i10 = r0 * GRID_COLS + c1;
  const i01 = r1 * GRID_COLS + c0;
  const i11 = r1 * GRID_COLS + c1;

  const w00 = (1 - tx) * (1 - tz);
  const w10 = tx * (1 - tz);
  const w01 = (1 - tx) * tz;
  const w11 = tx * tz;

  out.ppcf = ppcfArr[i00] * w00 + ppcfArr[i10] * w10 + ppcfArr[i01] * w01 + ppcfArr[i11] * w11;
  out.epv = epvArr[i00] * w00 + epvArr[i10] * w10 + epvArr[i01] * w01 + epvArr[i11] * w11;
  out.obso = obsoArr[i00] * w00 + obsoArr[i10] * w10 + obsoArr[i01] * w01 + obsoArr[i11] * w11;
  out.deltaEpv =
    dEpvArr[i00] * w00 + dEpvArr[i10] * w10 + dEpvArr[i01] * w01 + dEpvArr[i11] * w11;
  return out;
}
