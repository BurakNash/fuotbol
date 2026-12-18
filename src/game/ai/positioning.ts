import {
  GRID_CELL_SIZE,
  GRID_CELL_SIZE_X,
  GRID_MAX_X,
  GRID_MAX_Z,
  GRID_MIN_X,
  GRID_MIN_Z,
} from '../collisionTypes';
import {
  GOAL_HALF_W,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
} from '../constants';
import { clamp, distXZ, evaluatePassLaneBlockPenalty, getAttackDir } from '../physics';
import { isPlayerSentOff } from '../refereeFSM';
import { getOrCreateSkillsRuntime, getSkillSlot22, readLiveSkillsZeroGC } from '../skills';
import {
  MatchEngineState,
  PlayerRole,
  PlayerState,
  TacticalIntent,
  TeamSide,
  Vec3,
} from '../types';
import { codeToArchetype } from './attacking';
import { getTeamBackline, getTeamPressing } from './defense';
import { computeExpectedGoals, computeZone20, isPlayerOffside, sampleXT } from './spatial';
import {
  AIBrainRuntime,
  AttackingBrainArchetype,
  FCIQRole,
  PositioningSmartBrainRuntime,
  getGlobalSlot,
} from './types';

export type { PositioningSmartBrainRuntime };

// ============================================================================
// LOCKED ZERO-GC 28x19 (532-CELL) CONSTANTS & PLAYABLE BOUNDS
// ============================================================================
export const GRID_COLS_28 = 28; // [-56.0, +56.0]m, 4.0m cells
export const GRID_ROWS_19 = 19; // [-38.0, +38.0]m, 4.0m cells
export const GRID_CELLS_532 = 532;

export const PLAYABLE_BOUND_X = PITCH_HALF_L - 2.5; // Strictly inside [-57.5, +57.5]m
export const PLAYABLE_BOUND_Z = PITCH_HALF_W - 2.0; // Strictly inside [-32.0, +32.0]m
export const SACCHI_MAX_BLOCK_DEPTH_M = 29.0;

const SPEARMAN_SIGMA_M = 23.9;
const SPEARMAN_ALPHA = 1.04;
const SPEARMAN_S_SEC = 0.45;
const SPEARMAN_LOGISTIC_K = Math.PI / (Math.sqrt(3) * SPEARMAN_S_SEC);
const BRAKE_ACCEL_MPS2 = 6.5;

const HYSTERESIS_HOLD_RADIUS_M = 0.48;
const HYSTERESIS_SETTLE_RADIUS_M = 0.05;

// Pre-allocated flat O(22) athlete kinematic cache for 10Hz 532-cell refresh (0 heap allocations)
const _posAct = new Uint8Array(22);
const _posHome = new Uint8Array(22);
const _posGk = new Uint8Array(22);
const _posOffside = new Uint8Array(22);
const _posX = new Float32Array(22);
const _posZ = new Float32Array(22);
const _posVx = new Float32Array(22);
const _posVz = new Float32Array(22);
const _posSpd = new Float32Array(22);
const _posPlant = new Uint8Array(22);
const _posInvVmax = new Float32Array(22);
const _posTauSprint = new Float32Array(22);
const _posInfRadius = new Float32Array(22);
const _posLambda = new Float32Array(22);
const _posMuX = new Float32Array(22);
const _posMuZ = new Float32Array(22);
const _posHx = new Float32Array(22);
const _posHz = new Float32Array(22);
const _posInvSxFwdSq = new Float32Array(22);
const _posInvSxRearSq = new Float32Array(22);
const _posInvSySq = new Float32Array(22);

const _mateX = new Float32Array(11);
const _mateZ = new Float32Array(11);
const _mateMinSep = new Float32Array(11);
const _mateMinSepSq = new Float32Array(11);

// Static 532-cell pitch geometry LUTs pre-computed once at module load
const _staticPlayable532 = new Uint8Array(GRID_CELLS_532);
const _staticBaseXtHome532 = new Float32Array(GRID_CELLS_532);
const _staticBaseXtAway532 = new Float32Array(GRID_CELLS_532);
const _staticOpenAngHome532 = new Float32Array(GRID_CELLS_532);
const _staticOpenAngAway532 = new Float32Array(GRID_CELLS_532);
const _staticWFieldHome532 = new Float32Array(GRID_CELLS_532);
const _staticWFieldAway532 = new Float32Array(GRID_CELLS_532);

(function initStaticPositioningTables532(): void {
  for (let row = 0; row < GRID_ROWS_19; row++) {
    const cz = GRID_MIN_Z + (row + 0.5) * GRID_CELL_SIZE;
    for (let col = 0; col < GRID_COLS_28; col++) {
      const idx = row * GRID_COLS_28 + col;
      const cx = GRID_MIN_X + (col + 0.5) * GRID_CELL_SIZE_X;
      if (Math.abs(cx) > PLAYABLE_BOUND_X || Math.abs(cz) > PLAYABLE_BOUND_Z) {
        _staticPlayable532[idx] = 0;
        continue;
      }
      _staticPlayable532[idx] = 1;
      _staticBaseXtHome532[idx] = sampleXT(cx, cz, TeamSide.HOME);
      _staticBaseXtAway532[idx] = sampleXT(cx, cz, TeamSide.AWAY);

      const dxH = Math.max(1.2, Math.abs(PITCH_HALF_L - cx));
      const angLH = Math.atan2(-GOAL_HALF_W - cz, dxH);
      const angRH = Math.atan2(GOAL_HALF_W - cz, dxH);
      _staticOpenAngHome532[idx] = clamp(Math.abs(angRH - angLH) / 0.95, 0, 1.0);

      const dxA = Math.max(1.2, Math.abs(-PITCH_HALF_L - cx));
      const angLA = Math.atan2(-GOAL_HALF_W - cz, dxA);
      const angRA = Math.atan2(GOAL_HALF_W - cz, dxA);
      _staticOpenAngAway532[idx] = clamp(Math.abs(angRA - angLA) / 0.95, 0, 1.0);

      _staticWFieldHome532[idx] = 1.0 / (1.0 + Math.exp(-(cx + 15.0) / 12.0));
      _staticWFieldAway532[idx] = 1.0 / (1.0 + Math.exp(-(-cx + 15.0) / 12.0));
    }
  }
})();

// Precomputed 12x8 (96-cell) -> 28x19 (532-cell) index & static xT projection LUTs
const _legacy96To532Idx = new Int32Array(96);
const _legacy96XtHome = new Float32Array(96);
const _legacy96XtAway = new Float32Array(96);
(function initLegacy96ProjectionLut(): void {
  const cellW = (PITCH_HALF_L * 2) / 12;
  const cellH = (PITCH_HALF_W * 2) / 8;
  for (let r = 0; r < 8; r++) {
    const wz = -PITCH_HALF_W + (r + 0.5) * cellH;
    const r532 = Math.max(0, Math.min(GRID_ROWS_19 - 1, Math.floor((wz - GRID_MIN_Z) / GRID_CELL_SIZE)));
    for (let c = 0; c < 12; c++) {
      const wx = -PITCH_HALF_L + (c + 0.5) * cellW;
      const c532 = Math.max(0, Math.min(GRID_COLS_28 - 1, Math.floor((wx - GRID_MIN_X) / GRID_CELL_SIZE_X)));
      const idx96 = r * 12 + c;
      _legacy96To532Idx[idx96] = r532 * GRID_COLS_28 + c532;
      _legacy96XtHome[idx96] = sampleXT(wx, wz, TeamSide.HOME);
      _legacy96XtAway[idx96] = sampleXT(wx, wz, TeamSide.AWAY);
    }
  }
})();

function signNonZero(v: number): number {
  return v >= 0 ? 1 : -1;
}

export function isWithinPlayableBounds532(x: number, z: number): boolean {
  return Math.abs(x) <= PLAYABLE_BOUND_X && Math.abs(z) <= PLAYABLE_BOUND_Z;
}

export function worldToGrid28x19Col(x: number): number {
  const c = Math.floor((clamp(x, GRID_MIN_X, GRID_MAX_X - 0.001) - GRID_MIN_X) / GRID_CELL_SIZE_X);
  return c < 0 ? 0 : c >= GRID_COLS_28 ? GRID_COLS_28 - 1 : c;
}

export function worldToGrid28x19Row(z: number): number {
  const r = Math.floor((clamp(z, GRID_MIN_Z, GRID_MAX_Z - 0.001) - GRID_MIN_Z) / GRID_CELL_SIZE);
  return r < 0 ? 0 : r >= GRID_ROWS_19 ? GRID_ROWS_19 - 1 : r;
}

export function gridColToWorldX(col: number): number {
  return GRID_MIN_X + (col + 0.5) * GRID_CELL_SIZE_X;
}

export function gridRowToWorldZ(row: number): number {
  return GRID_MIN_Z + (row + 0.5) * GRID_CELL_SIZE;
}

const CORRIDOR_WING_Z = 18.5 * (PITCH_HALF_W / 34.0);
const CORRIDOR_HALF_SPACE_Z = 6.2 * (PITCH_HALF_W / 34.0);

/**
 * 5-Corridor Juego de Posicion Mapping (D2-symmetric around z = 0, dynamically scaled to PITCH_HALF_W):
 * 0 = Left Wing, 1 = Left Half-Space, 2 = Central, 3 = Right Half-Space, 4 = Right Wing.
 */
export function computeFiveCorridorIndex(z: number): number {
  if (z < -CORRIDOR_WING_Z) return 0;
  if (z < -CORRIDOR_HALF_SPACE_Z) return 1;
  if (z <= CORRIDOR_HALF_SPACE_Z) return 2;
  if (z <= CORRIDOR_WING_Z) return 3;
  return 4;
}

/**
 * 4-Stratum Horizontal Line Mapping synchronized with computeZone20:
 * 0 = Build Base, 1 = Progression Mid, 2 = Zone-14 Pockets, 3 = Box Line.
 */
export function computeFourStratumIndex(x: number, team: TeamSide): number {
  return computeZone20(x, 0, team).stratum;
}

/**
 * Pillar 1.2: Anisotropic Velocity-Stretched Influence with Oblique Drop-Shaped Rear Contraction
 * (Fernandez & Bornn 2018 + Brefeld, Lasek & Mair 2019 / Martens et al. 2021).
 * Eliminates backward-reach inflation behind sprinting defenders.
 */
export function computeAnisotropicInfluenceZeroGC(
  px: number,
  pz: number,
  vx: number,
  vz: number,
  plantActive: boolean,
  distToBall: number,
  effSpeedRatio: number,
  rx: number,
  rz: number
): number {
  const spd = Math.hypot(vx, vz);
  const mux = px + 0.5 * vx;
  const muz = pz + 0.5 * vz;
  const scaledBallDist = (3.0 / 200.0) * distToBall;
  const ri = Math.min(4.0 + scaledBallDist * scaledBallDist, 10.0) * clamp(effSpeedRatio, 0.85, 1.15);

  const sRat = clamp((spd * spd) / 169.0, 0, 0.78); // 13^2 = 169
  const sxFwd = Math.max(1.2, (ri * (1.0 + sRat)) * 0.5);
  const sy = Math.max(0.95, (ri * (1.0 - sRat)) * 0.5);
  const plantSkew = plantActive ? 0.65 : 1.0; // (1 - 0.35 * I[plantTimer > 0])
  const sxRear = Math.max(0.75, sxFwd * Math.exp((-0.42 * spd) / 13.0) * plantSkew);

  const dx = rx - mux;
  const dz = rz - muz;

  let localFwd: number;
  let localLat: number;
  if (spd > 0.25) {
    const invSpd = 1.0 / spd;
    const hx = vx * invSpd;
    const hz = vz * invSpd;
    localFwd = dx * hx + dz * hz;
    localLat = -dx * hz + dz * hx;
  } else {
    localFwd = dx;
    localLat = dz;
  }

  const sigmaLong = localFwd >= 0 ? sxFwd : sxRear;
  const normSq =
    (localFwd * localFwd) / (sigmaLong * sigmaLong) + (localLat * localLat) / (sy * sy);
  if (normSq > 14.0) return 0;
  return Math.exp(-0.5 * normSq);
}

/**
 * Pillar 1.2: Expected Arrival Time with Explicit Braking-Turn Latency
 * Delta_tau_turn = ||s_i||(1 - cos Delta_theta) / (2 * a_brake), a_brake = 6.5 m/s^2.
 */
export function computePositioningArrivalTimeZeroGC(
  p: PlayerState,
  rx: number,
  rz: number,
  state: MatchEngineState
): number {
  const dx = rx - p.pos.x;
  const dz = rz - p.pos.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 0.12) return 0.05;

  const sk = readLiveSkillsZeroGC(p);
  const fatigueScale = p.stamina < 30 ? 0.84 + (p.stamina / 30.0) * 0.16 : 1.0;
  const vMax = Math.max(5.4, sk.effTopSpeedMps * fatigueScale);

  const vx = p.vel.x;
  const vz = p.vel.z;
  const spd = Math.hypot(vx, vz);

  let turnLatency = 0;
  if (spd > 0.25) {
    const cosTheta = clamp((vx * dx + vz * dz) / (spd * dist), -1.0, 1.0);
    turnLatency = (spd * (1.0 - cosTheta)) / (2.0 * BRAKE_ACCEL_MPS2);
  }

  const reaction = sk.sprintTauSec + (p.plantTimer > 0 ? 0.05 : 0);
  return reaction + turnLatency + dist / vMax;
}

/**
 * Pillar 1.1: Dynamic Expected Threat (DxT_r) — Karun Singh 12x8 Markov xT conditioned by
 * Hassani, Ramdani & Lotfi (2025) real-time defender density, goalkeeper lateral offset,
 * and open-goal post-to-post sightline angle.
 */
function evaluateDynamicExpectedThreatZeroGC(
  rx: number,
  rz: number,
  team: TeamSide,
  oppGkZ: number,
  oppDefDensity: number
): number {
  const baseXt = sampleXT(rx, rz, team);
  const dir = getAttackDir(team);
  const goalX = dir * PITCH_HALF_L;
  const dxGoal = Math.max(1.2, Math.abs(goalX - rx));

  // Open-goal sightline angle subtended by posts [-GOAL_HALF_W, +GOAL_HALF_W]
  const angL = Math.atan2(-GOAL_HALF_W - rz, dxGoal);
  const angR = Math.atan2(GOAL_HALF_W - rz, dxGoal);
  const openAngleNorm = clamp(Math.abs(angR - angL) / 0.95, 0, 1.0);

  // GK lateral displacement exposure
  const gkOffsetBonus =
    dxGoal < 26.0 ? clamp(Math.abs(oppGkZ - rz * 0.38) / (GOAL_HALF_W + 1.0), 0, 0.35) : 0;

  // Off-ball defender density suppression vs open pocket amplification
  const densityMod = clamp(1.16 - oppDefDensity * 0.28, 0.58, 1.24);
  const sightMod = 1.0 + openAngleNorm * 0.34 + gkOffsetBonus * 0.24;

  return clamp(baseXt * densityMod * sightMod, 0, 0.65);
}

/**
 * Pillar 3.1: Refreshes 5-Corridor (<= 2) and 4-Stratum (<= 3) Juego de Posicion counters.
 */
export function updateFiveCorridorAndStratumCountersZeroGC(
  state: MatchEngineState,
  rt: AIBrainRuntime
): void {
  const pos = rt.positioning;
  pos.corridorCountHome.fill(0);
  pos.corridorCountAway.fill(0);
  pos.stratumCountHome.fill(0);
  pos.stratumCountAway.fill(0);

  const { players } = state;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) continue;
    const corr = computeFiveCorridorIndex(p.pos.z);
    const strat = computeFourStratumIndex(p.pos.x, p.team);
    if (p.team === TeamSide.HOME) {
      pos.corridorCountHome[corr]++;
      pos.stratumCountHome[strat]++;
    } else {
      pos.corridorCountAway[corr]++;
      pos.stratumCountAway[strat]++;
    }
  }
}

/**
 * Pillar 1 + Pillar 2: 10Hz Zero-GC 28x19 (532-cell) Anisotropic PPCF, OBPV, DxT & Box xG+ Refresh.
 * Enforces mandatory 0.0 out-of-bounds masking outside [-50.0, +50.0]m x [-32.0, +32.0]m for OBPV & DxT.
 */
export function updatePositioningGridsZeroGC(
  state: MatchEngineState,
  rt: AIBrainRuntime
): void {
  const pos = rt.positioning;
  pos.gridEpoch = (pos.gridEpoch + 1) | 0;
  const { players, ball } = state;
  const n = Math.min(22, players.length);
  const bx = ball.pos.x;
  const bz = ball.pos.z;

  updateFiveCorridorAndStratumCountersZeroGC(state, rt);

  let homeGkZ = 0;
  let awayGkZ = 0;
  let ownerHome: PlayerState | null = null;
  let ownerAway: PlayerState | null = null;

  if (ball.ownerId) {
    for (let i = 0; i < n; i++) {
      if (players[i].id === ball.ownerId) {
        if (players[i].team === TeamSide.HOME) ownerHome = players[i];
        else ownerAway = players[i];
        break;
      }
    }
  }

  // Pre-cache O(22) athlete biomechanical parameters + penalty-box xG+ diminishing-returns claims
  pos.boxXgClaimHome532.fill(1.0);
  pos.boxXgClaimAway532.fill(1.0);

  for (let i = 0; i < n; i++) {
    const p = players[i];
    if (isPlayerSentOff(state, p.id)) {
      _posAct[i] = 0;
      continue;
    }
    _posAct[i] = 1;
    const isHome = p.team === TeamSide.HOME;
    _posHome[i] = isHome ? 1 : 0;
    const isGk = p.role === PlayerRole.GK;
    _posGk[i] = isGk ? 1 : 0;
    if (isGk) {
      if (isHome) homeGkZ = p.pos.z;
      else awayGkZ = p.pos.z;
    }

    const offLine = isHome ? rt.awayOffsideLineX : rt.homeOffsideLineX;
    const flaggedOff = !isGk && isPlayerOffside(p, offLine, rt);
    _posOffside[i] = flaggedOff ? 1 : 0;

    _posX[i] = p.pos.x;
    _posZ[i] = p.pos.z;
    _posVx[i] = p.vel.x;
    _posVz[i] = p.vel.z;
    _posSpd[i] = Math.hypot(p.vel.x, p.vel.z);
    _posPlant[i] = p.plantTimer > 0 ? 1 : 0;

    const sk = readLiveSkillsZeroGC(p);
    const fat = p.stamina < 30 ? 0.84 + (p.stamina / 30.0) * 0.16 : 1.0;
    _posInvVmax[i] = 1.0 / Math.max(5.4, sk.effTopSpeedMps * fat);
    _posTauSprint[i] = sk.sprintTauSec + (p.plantTimer > 0 ? 0.05 : 0);

    const dBall = Math.hypot(p.pos.x - bx, p.pos.z - bz);
    const dScaled = (3.0 / 200.0) * dBall;
    const ri =
      Math.min(4.0 + dScaled * dScaled, 10.0) * clamp(sk.effSpeedRatio, 0.85, 1.15);
    _posInfRadius[i] = ri;
    _posLambda[i] = isGk ? 12.9 : 4.15;

    // Pre-cache anisotropic drop-shaped Gaussian basis once per 10Hz refresh
    const spd = _posSpd[i];
    _posMuX[i] = p.pos.x + 0.5 * p.vel.x;
    _posMuZ[i] = p.pos.z + 0.5 * p.vel.z;
    if (spd > 0.25) {
      _posHx[i] = p.vel.x / spd;
      _posHz[i] = p.vel.z / spd;
    } else {
      _posHx[i] = isHome ? 1.0 : -1.0;
      _posHz[i] = 0.0;
    }
    const sRat = clamp((spd * spd) / 169.0, 0, 0.78);
    const sxFwd = Math.max(1.2, ri * (1.0 + sRat) * 0.5);
    const sy = Math.max(0.95, ri * (1.0 - sRat) * 0.5);
    const sxRear = Math.max(
      0.75,
      sxFwd * Math.exp((-0.42 * spd) / 13.0) * (_posPlant[i] === 1 ? 0.65 : 1.0)
    );
    _posInvSxFwdSq[i] = 1.0 / (sxFwd * sxFwd);
    _posInvSxRearSq[i] = 1.0 / (sxRear * sxRear);
    _posInvSySq[i] = 1.0 / (sy * sy);

    // Penalty-box xG+ claim registration (Pipping-Gamon, Feng & Sabin 2026)
    if (!isGk && !flaggedOff) {
      const dir = isHome ? 1 : -1;
      const projX = (p.pos.x + p.vel.x * 0.35) * dir;
      const projZ = p.pos.z + p.vel.z * 0.35;
      if (projX > PITCH_HALF_L - PENALTY_BOX_DEPTH - 2.0 && Math.abs(projZ) < PENALTY_BOX_WIDTH * 0.5) {
        const xgHere = clamp(computeExpectedGoals(p, state), 0, 0.82);
        if (xgHere > 0.04) {
          const cCol = worldToGrid28x19Col(projX * dir);
          const cRow = worldToGrid28x19Row(projZ);
          const claimArr = isHome ? pos.boxXgClaimHome532 : pos.boxXgClaimAway532;
          for (let dr = -1; dr <= 1; dr++) {
            const rr = cRow + dr;
            if (rr < 0 || rr >= GRID_ROWS_19) continue;
            for (let dc = -1; dc <= 1; dc++) {
              const cc = cCol + dc;
              if (cc < 0 || cc >= GRID_COLS_28) continue;
              const kernel = dr === 0 && dc === 0 ? 0.85 : 0.42;
              const idx = rr * GRID_COLS_28 + cc;
              // Stores remaining unclaimed factor Prod(1 - xG+_k(r))
              claimArr[idx] *= 1.0 - clamp(xgHere * kernel, 0, 0.78);
            }
          }
        }
      }
    }
  }

  const invTwoSigmaSq = 1.0 / (2.0 * SPEARMAN_SIGMA_M * SPEARMAN_SIGMA_M);
  const lastTouchIsHome = ball.lastTouchTeam === TeamSide.HOME;

  const useTemporalChecker = pos.gridEpoch > 2 && pos.gridEpoch <= 5;
  const useTemporalQuarter = pos.gridEpoch > 5;
  const checkerParity = pos.gridEpoch & 1;
  const quarterPhase = pos.gridEpoch & 3;

  for (let row = 0; row < GRID_ROWS_19; row++) {
    const cz = gridRowToWorldZ(row);
    const rowBase = row * GRID_COLS_28;
    const symRow = row < 9 ? row : 18 - row;

    for (let col = 0; col < GRID_COLS_28; col++) {
      const cellIdx = rowBase + col;

      // Pillar 2 Mandatory Out-of-Bounds Masking: strictly 0.0 outside [-50.0, +50.0]m x [-32.0, +32.0]m!
      if (_staticPlayable532[cellIdx] === 0) {
        if (pos.gridEpoch <= 2) {
          pos.ppcfHome532[cellIdx] = 0.5;
          pos.ppcfAway532[cellIdx] = 0.5;
          pos.dxtHome532[cellIdx] = 0.0;
          pos.dxtAway532[cellIdx] = 0.0;
          pos.obpvHome532[cellIdx] = 0.0;
          pos.obpvAway532[cellIdx] = 0.0;
          pos.utilityHome532[cellIdx] = 0.0;
          pos.utilityAway532[cellIdx] = 0.0;
        }
        continue;
      }

      const symCol = col < 14 ? col : 27 - col;
      if (useTemporalQuarter) {
        if (((((symRow & 1) << 1) | (symCol & 1))) !== quarterPhase) {
          continue;
        }
      } else if (useTemporalChecker && ((symRow + symCol + checkerParity) & 1) === 1) {
        continue;
      }

      const cx = gridColToWorldX(col);

      let minHomeT = 99.0;
      let minAwayT = 99.0;
      let homeSumRate = 0.001;
      let awaySumRate = 0.001;
      let homeAnisoDensity = 0.0;
      let awayAnisoDensity = 0.0;
      let bypassedAwayDefs = 0;
      let bypassedHomeDefs = 0;

      // Visit outfielders (midfielders/forwards first, GK last) so minHomeT/minAwayT tighten immediately for far-athlete culling
      for (let step = 0; step < n; step++) {
        const i = step < 11 ? 10 - step : 32 - step;
        if (i >= n || !_posAct[i]) continue;
        const isHome = _posHome[i] === 1;
        const isGk = _posGk[i] === 1;

        const px = _posX[i];
        const pz = _posZ[i];
        const dx = cx - px;
        const dz = cz - pz;
        const distSq = dx * dx + dz * dz;

        // Bypassed-defender Packing count (Rein, Raabe & Memmert 2017)
        if (!isGk) {
          if (!isHome && px > Math.min(bx, cx) && px < cx) bypassedAwayDefs++;
          if (isHome && px < Math.max(bx, cx) && px > cx) bypassedHomeDefs++;
        }

        // Strictly zeroed control rate & influence (lambda_j = 0) for offside attackers in opponent half
        if (_posOffside[i] === 1) {
          if ((isHome && cx > 0) || (!isHome && cx < 0)) {
            continue;
          }
        }

        // Fast pre-cached anisotropic drop-shaped influence accumulation
        if (distSq < 256.0) {
          const mdx = cx - _posMuX[i];
          const mdz = cz - _posMuZ[i];
          const hx = _posHx[i];
          const hz = _posHz[i];
          const localFwd = mdx * hx + mdz * hz;
          const localLat = -mdx * hz + mdz * hx;
          const invLongSq = localFwd >= 0 ? _posInvSxFwdSq[i] : _posInvSxRearSq[i];
          const normSq = localFwd * localFwd * invLongSq + localLat * localLat * _posInvSySq[i];
          if (normSq <= 12.0) {
            const halfN = 0.5 * normSq;
            const inf = 1.0 / (1.0 + halfN + 0.48 * halfN * halfN);
            if (isHome) homeAnisoDensity += inf;
            else awayAnisoDensity += inf;
          }
        }

        // Conservative far-athlete arrival cull (>17m when team already has <2.2s arrival)
        if (distSq > 289.0) {
          if (isHome && minHomeT < 2.2) continue;
          if (!isHome && minAwayT < 2.2) continue;
        }

        const dist = Math.sqrt(distSq);
        const spd = _posSpd[i];
        let turnLat = 0;
        if (spd > 0.25 && dist > 0.12) {
          const cosT = clamp((_posVx[i] * dx + _posVz[i] * dz) / (spd * dist), -1.0, 1.0);
          turnLat = (spd * (1.0 - cosT)) * 0.076923;
        }
        const tau = _posTauSprint[i] + turnLat + dist * _posInvVmax[i];

        let lambda = 4.3;
        if (isGk) {
          const ownGoalX = isHome ? -PITCH_HALF_L : PITCH_HALF_L;
          const inOwnBox =
            Math.abs(ownGoalX - cx) <= PENALTY_BOX_DEPTH &&
            Math.abs(cz) <= PENALTY_BOX_WIDTH * 0.5;
          lambda = inOwnBox ? 12.9 : 2.1;
        } else if ((isHome && lastTouchIsHome) || (!isHome && !lastTouchIsHome)) {
          lambda = 3.99;
        }

        const uTau = 0.55 * tau;
        const expTau = 1.0 / (1.0 + uTau + 0.48 * uTau * uTau);
        if (isHome) {
          if (tau < minHomeT) minHomeT = tau;
          homeSumRate += lambda * expTau;
        } else {
          if (tau < minAwayT) minAwayT = tau;
          awaySumRate += lambda * expTau;
        }
      }

      // Spearman Potential Pitch Control Field (PPCF) blended with anisotropic drop-shaped reach
      const deltaT = clamp(minAwayT - minHomeT, -6.0, 6.0);
      const logisticHome = 1.0 / (1.0 + Math.exp(-SPEARMAN_LOGISTIC_K * deltaT));
      const rateShareHome = homeSumRate / (homeSumRate + awaySumRate);
      const anisoBias = clamp((homeAnisoDensity - awayAnisoDensity) * 0.11, -0.16, 0.16);
      const ppcfHome = clamp(logisticHome * 0.62 + rateShareHome * 0.38 + anisoBias, 0.01, 0.99);
      const ppcfAway = 1.0 - ppcfHome;

      pos.ppcfHome532[cellIdx] = ppcfHome;
      pos.ppcfAway532[cellIdx] = ppcfAway;

      const gkOffH =
        PITCH_HALF_L - cx < 26.0
          ? clamp(Math.abs(awayGkZ - cz * 0.38) / (GOAL_HALF_W + 1.0), 0, 0.35)
          : 0;
      const gkOffA =
        cx + PITCH_HALF_L < 26.0
          ? clamp(Math.abs(homeGkZ - cz * 0.38) / (GOAL_HALF_W + 1.0), 0, 0.35)
          : 0;
      const dxtHome = clamp(
        _staticBaseXtHome532[cellIdx] *
          clamp(1.16 - awayAnisoDensity * 0.28, 0.58, 1.24) *
          (1.0 + _staticOpenAngHome532[cellIdx] * 0.34 + gkOffH * 0.24),
        0,
        0.65
      );
      const dxtAway = clamp(
        _staticBaseXtAway532[cellIdx] *
          clamp(1.16 - homeAnisoDensity * 0.28, 0.58, 1.24) *
          (1.0 + _staticOpenAngAway532[cellIdx] * 0.34 + gkOffA * 0.24),
        0,
        0.65
      );
      pos.dxtHome532[cellIdx] = dxtHome;
      pos.dxtAway532[cellIdx] = dxtAway;

      // Transition kernel T(t, r | sigma=23.9m, alpha=1.04)
      const dBallSq = (cx - bx) * (cx - bx) + (cz - bz) * (cz - bz);
      const uBall = dBallSq * invTwoSigmaSq;
      const ballGauss = 1.0 / (1.0 + uBall + 0.48 * uBall * uBall);
      const transHome = ballGauss * ppcfHome * (0.96 + 0.04 * ppcfHome);
      const transAway = ballGauss * ppcfAway * (0.96 + 0.04 * ppcfAway);

      // Pillar 1.3: Deep Build-Up Progression Blend (OBPV + Packing + xPass) for x * dir < -15m
      const wFieldHome = _staticWFieldHome532[cellIdx];
      const wFieldAway = _staticWFieldAway532[cellIdx];

      const dFromBall = Math.sqrt(dBallSq);
      // Wide short-to-long pass window: plateau across 12.5m..34.0m with smooth long-ball tail to 48m
      const dExcess =
        dFromBall < 12.5 ? 12.5 - dFromBall : dFromBall > 34.0 ? dFromBall - 34.0 : 0.0;
      const dWindowNorm = dExcess * (dFromBall < 12.5 ? 0.095 : 0.068);
      const uWin = dWindowNorm * dWindowNorm;
      const xPassWindow =
        dFromBall < 3.5 ? 0.45 : 1.0 / (1.0 + uWin + 0.42 * uWin * uWin);

      let xPassHome = xPassWindow * clamp(1.05 - awayAnisoDensity * 0.28, 0.22, 1.0);
      if (ownerHome && cx < -15.0 && dFromBall > 3.0 && dFromBall < 38.0) {
        const segDx = cx - ownerHome.pos.x;
        const segDz = cz - ownerHome.pos.z;
        const invSegSq = 1.0 / (segDx * segDx + segDz * segDz);
        let lanePen = 0;
        for (let i = 0; i < n; i++) {
          if (!_posAct[i] || _posHome[i] === 1) continue;
          const rx = _posX[i] - ownerHome.pos.x;
          const rz = _posZ[i] - ownerHome.pos.z;
          const t = (rx * segDx + rz * segDz) * invSegSq;
          if (t > 0.08 && t < 0.94) {
            const perpSq = (rx - segDx * t) * (rx - segDx * t) + (rz - segDz * t) * (rz - segDz * t);
            if (perpSq < 6.25) lanePen += (2.5 - Math.sqrt(perpSq)) * 0.45;
          }
        }
        xPassHome *= clamp(1.0 - lanePen * 0.14, 0.22, 1.0);
      }

      let xPassAway = xPassWindow * clamp(1.05 - homeAnisoDensity * 0.28, 0.22, 1.0);
      if (ownerAway && cx > 15.0 && dFromBall > 3.0 && dFromBall < 38.0) {
        const segDx = cx - ownerAway.pos.x;
        const segDz = cz - ownerAway.pos.z;
        const invSegSq = 1.0 / (segDx * segDx + segDz * segDz);
        let lanePen = 0;
        for (let i = 0; i < n; i++) {
          if (!_posAct[i] || _posHome[i] === 0) continue;
          const rx = _posX[i] - ownerAway.pos.x;
          const rz = _posZ[i] - ownerAway.pos.z;
          const t = (rx * segDx + rz * segDz) * invSegSq;
          if (t > 0.08 && t < 0.94) {
            const perpSq = (rx - segDx * t) * (rx - segDx * t) + (rz - segDz * t) * (rz - segDz * t);
            if (perpSq < 6.25) lanePen += (2.5 - Math.sqrt(perpSq)) * 0.45;
          }
        }
        xPassAway *= clamp(1.0 - lanePen * 0.14, 0.22, 1.0);
      }

      const buildUpHome =
        Math.max(0.18, wFieldHome) *
        ppcfHome *
        (dxtHome + 0.035 + 0.06 * Math.min(4, bypassedAwayDefs)) *
        xPassHome;
      const buildUpAway =
        Math.max(0.18, wFieldAway) *
        ppcfAway *
        (dxtAway + 0.035 + 0.06 * Math.min(4, bypassedHomeDefs)) *
        xPassAway;

      pos.obpvHome532[cellIdx] = buildUpHome;
      pos.obpvAway532[cellIdx] = buildUpAway;

      // Diminishing marginal utility in penalty box via unclaimed xG+ factor
      const obsoHome = transHome * ppcfHome * dxtHome * pos.boxXgClaimHome532[cellIdx];
      const obsoAway = transAway * ppcfAway * dxtAway * pos.boxXgClaimAway532[cellIdx];

      pos.utilityHome532[cellIdx] =
        cx < -15.0 ? buildUpHome * 0.72 + obsoHome * 0.28 : obsoHome * 0.65 + buildUpHome * 0.35;
      pos.utilityAway532[cellIdx] =
        -cx < -15.0 ? buildUpAway * 0.72 + obsoAway * 0.28 : obsoAway * 0.65 + buildUpAway * 0.35;
    }
  }

  // Project 28x19 anisotropic PPCF onto rt.ppcfHome / rt.ppcfAway (96 cells, O(96) Zero-GC)
  for (let idx96 = 0; idx96 < 96; idx96++) {
    const idx532 = _legacy96To532Idx[idx96];
    rt.ppcfHome[idx96] = pos.ppcfHome532[idx532];
    rt.ppcfAway[idx96] = pos.ppcfAway532[idx532];
    rt.xtHome[idx96] = _legacy96XtHome[idx96];
    rt.xtAway[idx96] = _legacy96XtAway[idx96];
  }
}

const _odeTIntercept22 = new Float64Array(22);
const _odeLambda22 = new Float64Array(22);

/**
 * Master Spec Section 6.1 & Checklist #12 Exact 22-Player Spearman Coupled Pitch Control ODE:
 * Integrates d(PPCF_j)/d_tau = (1 - sum_{k=1..22} PPCF_k) * f_j(r, tau) * lambda_j over tau >= T_ball.
 * Enforces exact partition of unity sum_{k=1..22} PPCF_k(r) -> 1.000 (+/-0.005), PPCF_j == 0 for offside attackers,
 * and strict D_2 symmetry under (x, z) -> (-x, -z), d_att -> -d_att.
 */
export function computeSpearmanPPCF22ZeroGC(
  state: MatchEngineState,
  rt: AIBrainRuntime,
  targetX: number,
  targetZ: number,
  attackingTeam: TeamSide,
  outPpcf22: Float64Array,
  passSpeedMps = 22.0
): number {
  const players = state.players;
  const n = Math.min(22, players.length);
  outPpcf22.fill(0.0);
  if (n === 0) return 0;

  const bx = state.ball.pos.x;
  const bz = state.ball.pos.z;
  const dPass = Math.hypot(targetX - bx, targetZ - bz);
  const u0 = Math.max(6.0, passSpeedMps);
  const tBall = dPass > 1e-4 ? (Math.exp(0.011 * dPass) - 1.0) / (0.011 * u0) : 0.0;

  // Compute each player's biomechanical time-to-intercept T_i(r) and Poisson touch rate lambda_i
  const muEffG = 1.15 * 9.80665;
  let minT = 99.0;
  for (let i = 0; i < n; i++) {
    const p = players[i];
    if (isPlayerSentOff(state, p.id)) {
      _odeLambda22[i] = 0.0;
      _odeTIntercept22[i] = 99.0;
      continue;
    }
    const isAttacker = p.team === attackingTeam;
    const isGk = p.role === PlayerRole.GK;
    const offLine = p.team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
    const isOff = isAttacker && !isGk && isPlayerOffside(p, offLine, rt);
    if (isOff) {
      _odeLambda22[i] = 0.0;
      _odeTIntercept22[i] = 99.0;
      continue;
    }

    const tauReact = 0.22;
    const rReactX = p.pos.x + p.vel.x * tauReact;
    const rReactZ = p.pos.z + p.vel.z * tauReact;
    const rCtrl = isGk ? 1.45 : 0.95;
    const dx = targetX - rReactX;
    const dz = targetZ - rReactZ;
    const rawDist = Math.hypot(dx, dz);
    const remDist = Math.max(0.0, rawDist - rCtrl);

    const spd = Math.hypot(p.vel.x, p.vel.z);
    let dtTurn = 0.0;
    if (spd > 0.15 && rawDist > 1e-4) {
      const cosPsi = clamp((p.vel.x * dx + p.vel.z * dz) / (spd * rawDist), -1.0, 1.0);
      const sinHalfSq = 0.5 * (1.0 - cosPsi);
      dtTurn = ((spd * (1.0 - cosPsi)) / (2.0 * muEffG)) * (1.0 + 0.35 * sinHalfSq);
    }

    const sk = readLiveSkillsZeroGC(p);
    const vMax = Math.max(5.8, sk.effTopSpeedMps);
    const tauA = 1.18;
    // Morin-Samozino asymptotic transit time approximation matching Lambert-W_0 branch
    const uD = remDist / (vMax * tauA);
    const transitT = tauA * (uD + 1.0 - Math.exp(-uD * (1.0 + 0.36 * uD)));
    const tArr = tauReact + dtTurn + transitT;

    _odeTIntercept22[i] = tArr;
    _odeLambda22[i] = isAttacker ? 4.30 : 5.20;
    if (tArr < minT) minT = tArr;
  }

  // Integrate coupled ODE over tau in [tBall, max(tBall, minT) + 7.0s] with d_tau = 0.04s
  const tStart = tBall;
  const tEnd = Math.max(tBall, minT) + 7.0;
  const dTau = 0.04;
  let sumAll = 0.0;

  for (let tau = tStart; tau <= tEnd && sumAll < 0.99985; tau += dTau) {
    const remProb = 1.0 - sumAll;
    let stepRateSum = 0.0;
    // Midpoint sample tauMid = tau + 0.5 * dTau for high-accuracy partition of unity
    const tauMid = tau + 0.5 * dTau;
    for (let i = 0; i < n; i++) {
      const lam = _odeLambda22[i];
      if (lam <= 0.0) continue;
      const fCdf = 1.0 / (1.0 + Math.exp(-4.0306 * (tauMid - _odeTIntercept22[i])));
      stepRateSum += fCdf * lam;
    }
    if (stepRateSum <= 1e-12) continue;
    // Exact exponential survival decay across dTau prevents discrete overshoot > 1.0
    const absorbed = remProb * (1.0 - Math.exp(-stepRateSum * dTau));
    const invRate = absorbed / stepRateSum;
    for (let i = 0; i < n; i++) {
      const lam = _odeLambda22[i];
      if (lam <= 0.0) continue;
      const fCdf = 1.0 / (1.0 + Math.exp(-4.0306 * (tauMid - _odeTIntercept22[i])));
      outPpcf22[i] += fCdf * lam * invRate;
    }
    sumAll += absorbed;
  }

  let attShare = 0.0;
  for (let i = 0; i < n; i++) {
    if (players[i].team === attackingTeam) {
      attShare += outPpcf22[i];
    }
  }
  return attShare;
}

/**
 * Pillar 3.3: Singularity-Free Perfilarse Half-Turn Pelvis Bisector Yaw.
 * psi* = arg(u_ball + u_goal + I[||u_ball + u_goal|| < 0.25] * 0.45 * [0, -sign(p_z - 0.15 * ball.z + 1e-4 * dir)]^T).
 * Guarantees finite, smooth D2-equivariant orientation even at p_z = 0 colinear alignment.
 */
export function computePerfilarsePelvisYawZeroGC(
  p: PlayerState,
  ballPos: Vec3,
  team: TeamSide = p.team
): number {
  const dir = getAttackDir(team);
  const oppGoalX = dir * PITCH_HALF_L;

  const bDx = ballPos.x - p.pos.x;
  const bDz = ballPos.z - p.pos.z;
  const bLen = Math.hypot(bDx, bDz);
  const uBallX = bLen > 1e-5 ? bDx / bLen : -dir;
  const uBallZ = bLen > 1e-5 ? bDz / bLen : 0;

  const gDx = oppGoalX - p.pos.x;
  const gDz = -p.pos.z;
  const gLen = Math.hypot(gDx, gDz);
  const uGoalX = gLen > 1e-5 ? gDx / gLen : dir;
  const uGoalZ = gLen > 1e-5 ? gDz / gLen : 0;

  let sumX = uBallX + uGoalX;
  let sumZ = uBallZ + uGoalZ;
  const norm = Math.hypot(sumX, sumZ);

  if (norm < 0.25) {
    const interiorBiasSign = -signNonZero(p.pos.z - 0.15 * ballPos.z + 1e-4 * dir);
    sumZ += 0.45 * interiorBiasSign;
    // Slight progressive open-hip bias toward opponent goal so atan2 is strictly non-degenerate
    if (Math.abs(sumX) < 0.08) {
      sumX += 0.12 * dir;
    }
  }

  return Math.atan2(sumZ, sumX);
}

/**
 * Determines whether `p` is the highest central forward eligible for Fijar CB-pinning.
 */
function isHighestCentralForwardZeroGC(p: PlayerState, state: MatchEngineState): boolean {
  if (p.role !== PlayerRole.ST && p.shirtNumber !== 9) return false;
  const dir = getAttackDir(p.team);
  const myProj = p.pos.x * dir;
  for (let i = 0; i < state.players.length; i++) {
    const m = state.players[i];
    if (m.team !== p.team || m.id === p.id || isPlayerSentOff(state, m.id)) continue;
    if ((m.role === PlayerRole.ST || m.role === PlayerRole.WG) && Math.abs(m.pos.z) < 11.0) {
      if (m.pos.x * dir > myProj + 1.5) return false;
    }
  }
  return true;
}

/**
 * Pillar 2 + Pillar 3 + Pillar 5: <0.18ms 3x3 Local Stencil Refinement & Deadband Hysteresis.
 * Evaluates ONLY the 3x3 neighborhood around computeFCIQPositionalTarget's _scratchTarget,
 * enforcing:
 *   - Mandatory [-50.0, +50.0]m x [-32.0, +32.0]m playable bounds
 *   - Guardiola <= 2 players/vertical corridor and <= 3 players/horizontal stratum
 *   - Teammate separation penalty (replacing brain.ts's legacy post-hoc 6.8m/8.4m radial repulsion)
 *   - Fijar centre-back pinning at x_pin = clamp(offsideLineX * dir - 0.72, 2.0, PITCH_HALF_L - 4.5) * dir
 *   - Attacking Smart Brain v3.0 archetype & emotional drive modulation
 *   - 0.46m..1.25m deadband hysteresis synchronized with p.settledAtTarget
 */
export function refineOffBallPositionStencilZeroGC(
  p: PlayerState,
  teamHasBall: boolean,
  owner: PlayerState | null,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  ioTarget: Vec3
): void {
  // Clamp base target strictly to playable bounds first
  ioTarget.x = clamp(ioTarget.x, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
  ioTarget.z = clamp(ioTarget.z, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);

  if (p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) return;
  const slot = getGlobalSlot(p);
  if (slot < 0) return;

  const pos = rt.positioning;
  const isHome = p.team === TeamSide.HOME;
  const teamIdx = isHome ? 0 : 1;
  const dir = getAttackDir(p.team);

  // Out-of-possession positional shape: compact playable clamp without freezing agile defenders onto stale dots
  if (!teamHasBall) {
    if (p.settledAtTarget && pos.pinnedTargetValid22[slot] === 1) {
      const lx = pos.pinnedTargetXZ22[slot * 2];
      const lz = pos.pinnedTargetXZ22[slot * 2 + 1];
      if (Math.hypot(ioTarget.x - lx, ioTarget.z - lz) < 0.28) {
        ioTarget.x = lx;
        ioTarget.z = lz;
        return;
      }
    }
    pos.pinnedTargetXZ22[slot * 2] = ioTarget.x;
    pos.pinnedTargetXZ22[slot * 2 + 1] = ioTarget.z;
    pos.pinnedTargetValid22[slot] = 1;
    return;
  }

  // Pre-stencil settled deadband hysteresis hold: only hold micro-shifts (<0.48m) when explicitly settled and not sprinting
  if (pos.pinnedTargetValid22[slot] === 1 && p.settledAtTarget && !p.isSprinting) {
    const prevX = pos.pinnedTargetXZ22[slot * 2];
    const prevZ = pos.pinnedTargetXZ22[slot * 2 + 1];
    if (
      Math.hypot(p.pos.x - prevX, p.pos.z - prevZ) < HYSTERESIS_HOLD_RADIUS_M &&
      Math.hypot(ioTarget.x - prevX, ioTarget.z - prevZ) < HYSTERESIS_HOLD_RADIUS_M
    ) {
      ioTarget.x = clamp(prevX, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
      ioTarget.z = clamp(prevZ, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
      return;
    }
  }

  // Fast 120Hz memoization: reuse latched cell only when anchor moved < 0.18m within the same 10Hz epoch
  if (
    pos.pinnedTargetValid22[slot] === 1 &&
    state.ball.ownerId !== null &&
    pos.stencilMemoEpoch22[slot] === pos.gridEpoch &&
    Math.abs(ioTarget.x - pos.stencilMemoAnchorXZ22[slot * 2]) < 0.18 &&
    Math.abs(ioTarget.z - pos.stencilMemoAnchorXZ22[slot * 2 + 1]) < 0.18
  ) {
    ioTarget.x = clamp(pos.pinnedTargetXZ22[slot * 2], -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
    ioTarget.z = clamp(pos.pinnedTargetXZ22[slot * 2 + 1], -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
    return;
  }
  pos.stencilMemoEpoch22[slot] = pos.gridEpoch;
  pos.stencilMemoAnchorXZ22[slot * 2] = ioTarget.x;
  pos.stencilMemoAnchorXZ22[slot * 2 + 1] = ioTarget.z;

  const baseCol = worldToGrid28x19Col(ioTarget.x);
  const baseRow = worldToGrid28x19Row(ioTarget.z);

  const utilGrid = isHome ? pos.utilityHome532 : pos.utilityAway532;
  const ppcfGrid = isHome ? pos.ppcfHome532 : pos.ppcfAway532;
  const dxtGrid = isHome ? pos.dxtHome532 : pos.dxtAway532;
  const corrCounts = isHome ? pos.corridorCountHome : pos.corridorCountAway;
  const stratCounts = isHome ? pos.stratumCountHome : pos.stratumCountAway;

  const ownCorr = computeFiveCorridorIndex(p.pos.z);
  const ownStrat = computeFourStratumIndex(p.pos.x, p.team);

  const arch = codeToArchetype(rt.attacking.effectiveArchetype[teamIdx]);
  const ambition = rt.attacking.ambition[slot];
  const hunger = rt.attacking.hungerToScore[slot];
  const passion = rt.attacking.passion[slot];
  const aggression = rt.attacking.aggression[slot];
  const sk = readLiveSkillsZeroGC(p);
  const ballWideForCross = state.ball.pos.x * dir > 17.5 && Math.abs(state.ball.pos.z) > 12.0;
  const hasOpenSeam = rt.attacking.bestSeamWidth[teamIdx] >= 3.4;
  const seamTargetX = rt.attacking.bestSeamX[teamIdx];
  const seamTargetZ = rt.attacking.bestSeamZ[teamIdx];

  const tac = isHome ? rt.homeTactics : rt.awayTactics;

  // Shorten scanTimer using Spatial IQ / Chronos Vision / Metronome Pulse headScanRateMult & blitz archetypes
  const scanLimit =
    tac.attackingBrain === AttackingBrainArchetype.VERTICAL_BLITZ_RUSH ||
    tac.attackingBrain === AttackingBrainArchetype.CHAOS_GEGEN_ATTACK
      ? 0.24 / clamp(sk.effSpeedRatio * sk.headScanRateMult, 0.9, 1.55)
      : sk.headScanRateMult > 1.08
        ? 0.34 / clamp(sk.headScanRateMult, 1.0, 1.65)
        : 99;
  if (p.scanTimer > scanLimit) {
    p.scanTimer = scanLimit;
  }

  const offsideLineX = isHome ? rt.awayOffsideLineX : rt.homeOffsideLineX;
  const effectiveOffsideMargin = clamp(sk.offsidePrecisionM, 0.24, 0.72);
  const onsideCeilingProj = clamp(offsideLineX * dir - effectiveOffsideMargin, 2.0, PITCH_HALF_L - 4.5);
  const xPin = onsideCeilingProj * dir;
  const ownerGravityBonus =
    owner && owner.team === p.team
      ? Math.max(0, readLiveSkillsZeroGC(owner).aggroGravityMult - 1.0)
      : 0;
  const roleCfg = tac.rolesByShirt[p.shirtNumber];
  const isFijarStriker =
    isHighestCentralForwardZeroGC(p, state) ||
    roleCfg?.role === FCIQRole.FALSE_9 ||
    roleCfg?.role === FCIQRole.TARGET_FORWARD;

  // v5.0 5-capsule 88kg physical ground-retention advantage for Fijar CB pinning
  const fijarStrengthFactor =
    clamp((p.massKg || 78) / 88.0, 0.82, 1.12) * clamp(sk.effStrengthScalar, 0.75, 1.25);

  const widthBonusScale =
    tac.attackingBrain === AttackingBrainArchetype.TOTAL_PROBE_CAROUSEL ||
    tac.attackingBrain === AttackingBrainArchetype.WING_OVERLOAD_CUTBACK
      ? 1.35
      : 1.0;
  const seamDxtScale =
    tac.attackingBrain === AttackingBrainArchetype.VERTICAL_BLITZ_RUSH ||
    tac.attackingBrain === AttackingBrainArchetype.CHAOS_GEGEN_ATTACK
      ? 1.4
      : 1.0;
  const poacherBoxScale =
    tac.attackingBrain === AttackingBrainArchetype.PREDATORY_POACHER ? 1.0 + hunger * 0.55 : 1.0;

  // Pre-collect same-team outfield teammates once (O(10)) instead of inside each of the 9 stencil cells
  let mateCount = 0;
  for (let j = 0; j < state.players.length; j++) {
    const mate = state.players[j];
    if (mate.team !== p.team || mate.id === p.id || mate.role === PlayerRole.GK) continue;
    if (isPlayerSentOff(state, mate.id)) continue;
    const isFocal =
      (owner !== null && mate.id === owner.id) || state.ball.targetReceiverId === mate.id;
    const minSep = isFocal ? 6.6 : 5.8;
    _mateX[mateCount] = mate.pos.x;
    _mateZ[mateCount] = mate.pos.z;
    _mateMinSep[mateCount] = minSep;
    _mateMinSepSq[mateCount] = minSep * minSep;
    mateCount++;
  }

  let bestScore = -1e9;
  let bestX = ioTarget.x;
  let bestZ = ioTarget.z;

  for (let dr = -1; dr <= 1; dr++) {
    const r = baseRow + dr;
    if (r < 0 || r >= GRID_ROWS_19) continue;
    const candZ =
      dr === 0
        ? clamp(ioTarget.z, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z)
        : clamp(gridRowToWorldZ(r), -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);

    for (let dc = -1; dc <= 1; dc++) {
      const c = baseCol + dc;
      if (c < 0 || c >= GRID_COLS_28) continue;
      let candX =
        dc === 0
          ? clamp(ioTarget.x, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X)
          : clamp(gridColToWorldX(c), -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);

      // Strict playable bounds & IFAB Law 11 onside guard
      if (!isWithinPlayableBounds532(candX, candZ)) continue;
      if (candX * dir > onsideCeilingProj && candX * dir > state.ball.pos.x * dir) {
        candX = xPin;
      }

      const cellIdx = r * GRID_COLS_28 + c;
      const baseUtil = utilGrid[cellIdx];
      const cellPpcf = ppcfGrid[cellIdx];
      const cellDxt = dxtGrid[cellIdx];

      // 1. Guardiola 5-Corridor (<= 2) & 4-Stratum (<= 3) Spacing Invariants
      const candCorr = computeFiveCorridorIndex(candZ);
      const candStrat = computeFourStratumIndex(candX, p.team);
      const effCorrCount = corrCounts[candCorr] - (candCorr === ownCorr ? 1 : 0);
      const effStratCount = stratCounts[candStrat] - (candStrat === ownStrat ? 1 : 0);

      let spacingPenalty = 0;
      if (effCorrCount >= 2) spacingPenalty += 0.22 * (effCorrCount - 1);
      if (effStratCount >= 3) spacingPenalty += 0.18 * (effStratCount - 2);

      // 2. Smooth Teammate Separation inside Stencil (replaces naive post-hoc 6.8m/8.4m radial push)
      for (let m = 0; m < mateCount; m++) {
        const mdx = candX - _mateX[m];
        const mdz = candZ - _mateZ[m];
        const dSq = mdx * mdx + mdz * mdz;
        if (dSq < _mateMinSepSq[m]) {
          const minSep = _mateMinSep[m];
          spacingPenalty += ((minSep - Math.sqrt(dSq)) / minSep) * 0.28;
        }
      }

      // 3. Fijar CB-Pinning Reward for highest central forward
      let fijarBonus = 0;
      if (isFijarStriker && Math.abs(candZ) <= 10.5) {
        const pinErr = Math.abs(candX - xPin);
        if (pinErr < 4.2) {
          fijarBonus = (1.0 - pinErr / 4.2) * 0.14 * fijarStrengthFactor;
        }
      }

      // 4. Archetype, Wide Field Stretch, Passion Box-Crashing & Defensive-Gap Pocket Modulation
      let archBonus = 0;
      if (candCorr === 0 || candCorr === 4) {
        const isWeakOrCentralBall =
          Math.sign(candZ) !== Math.sign(state.ball.pos.z) || Math.abs(state.ball.pos.z) < 11.5;
        if (isWeakOrCentralBall) {
          const wideRoleBoost =
            (p.role === PlayerRole.WG || p.role === PlayerRole.FB) && Math.abs(candZ) >= 23.0
              ? 0.175
              : 0.068;
          archBonus += (cellPpcf * 0.18 + wideRoleBoost) * widthBonusScale;
        } else if ((p.role === PlayerRole.WG || p.role === PlayerRole.FB) && Math.abs(candZ) >= 24.0) {
          // Strong-side touchline width stretch to open interior half-space & crossing lanes
          archBonus += (cellPpcf * 0.13 + 0.075) * widthBonusScale;
        }
      } else if (
        (p.role === PlayerRole.WG || p.role === PlayerRole.FB) &&
        Math.abs(candZ) < 14.5 &&
        state.ball.pos.x * dir < PITCH_HALF_L - PENALTY_BOX_DEPTH - 2.0
      ) {
        // Discourage wingers and fullbacks from drifting into a crowded central lane outside the box
        spacingPenalty += 0.135;
      }
      const progDelta = (candX - state.ball.pos.x) * dir;
      if (progDelta > 2.5) {
        archBonus += cellDxt * 0.24 * seamDxtScale * (0.75 + 0.45 * ambition + 0.2 * aggression);
      }
      if (candX * dir > PITCH_HALF_L - PENALTY_BOX_DEPTH && Math.abs(candZ) < 14.5) {
        const crossPassionBoost = ballWideForCross ? passion * 0.20 + hunger * 0.18 : passion * 0.06;
        archBonus += cellDxt * (0.18 * (poacherBoxScale - 1.0) + crossPassionBoost);
      }
      if (hasOpenSeam && teamHasBall && progDelta > 1.5) {
        const dSeam = Math.hypot(candX - seamTargetX, candZ - seamTargetZ);
        if (dSeam < 7.5) {
          archBonus += (1.0 - dSeam / 7.5) * 0.075 * (0.6 + 0.4 * aggression);
        }
      }
      // Gifted Skill off-ball intelligence: Ghost in the Blindspot, Slingshot Transition, Conductor's Gravity
      if (sk.blindspotDriftBonus > 0 && progDelta > 2.0) {
        archBonus += sk.blindspotDriftBonus * 0.22 * cellPpcf;
      }
      if (sk.postTurnoverSurgeTimer > 0 && progDelta > 3.0) {
        archBonus += 0.14 * cellDxt;
      }
      if (ownerGravityBonus > 0 && teamHasBall && progDelta > 1.0) {
        archBonus += ownerGravityBonus * 0.14 * cellPpcf;
      }

      // Anchor tether to READ-ONLY computeFCIQPositionalTarget output so tactical role identity holds
      const anchorDrift = Math.hypot(candX - ioTarget.x, candZ - ioTarget.z);
      const anchorCost = anchorDrift * 0.016;
      const prevContinuityBonus =
        pos.pinnedTargetValid22[slot] === 1
          ? 0.085 *
            clamp(
              1.0 - Math.hypot(candX - pos.pinnedTargetXZ22[slot * 2], candZ - pos.pinnedTargetXZ22[slot * 2 + 1]) / 6.0,
              0,
              1
            )
          : 0;

      const totalCellScore =
        baseUtil * 2.4 +
        cellPpcf * 0.16 +
        fijarBonus +
        archBonus +
        prevContinuityBonus -
        spacingPenalty -
        anchorCost;

      if (totalCellScore > bestScore) {
        bestScore = totalCellScore;
        bestX = candX;
        bestZ = candZ;
      }
    }
  }

  bestX = clamp(bestX, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
  bestZ = clamp(bestZ, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);

  // Pillar 2.4: Deadband hysteresis holds ONLY when explicitly settled; active players stay fluid and mobile
  if (pos.pinnedTargetValid22[slot] === 1) {
    const prevX = pos.pinnedTargetXZ22[slot * 2];
    const prevZ = pos.pinnedTargetXZ22[slot * 2 + 1];
    const shiftFromLatched = Math.hypot(bestX - prevX, bestZ - prevZ);
    const distPlayerToLatched = Math.hypot(p.pos.x - prevX, p.pos.z - prevZ);

    if (
      p.settledAtTarget &&
      !p.isSprinting &&
      ((distPlayerToLatched < HYSTERESIS_HOLD_RADIUS_M && shiftFromLatched < 0.72) ||
        shiftFromLatched < HYSTERESIS_SETTLE_RADIUS_M)
    ) {
      ioTarget.x = clamp(prevX, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
      ioTarget.z = clamp(prevZ, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
      return;
    }

    // Smooth non-set-piece grid-cell border crossings so players glide smoothly without reversing 5m every 4 ticks
    if (!p.settledAtTarget && shiftFromLatched > 2.1 && shiftFromLatched < 11.5) {
      bestX = clamp(prevX + (bestX - prevX) * 0.42, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
      bestZ = clamp(prevZ + (bestZ - prevZ) * 0.42, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
    }
  }

  pos.pinnedTargetXZ22[slot * 2] = bestX;
  pos.pinnedTargetXZ22[slot * 2 + 1] = bestZ;
  pos.pinnedTargetValid22[slot] = 1;
  ioTarget.x = bestX;
  ioTarget.z = bestZ;
}

/**
 * Pillar 4.1 + 4.2: Updates Velocity-Occluded Cover-Shadow Cones, Forcher et al. (2023)
 * Rest-Defense Invariants, Bauer & Anzer (2021) 5.0s Counterpress-vs-Fallback Gate,
 * and Arrigo Sacchi <= 25.0m Longitudinal Block Depth Telemetry.
 */
export function updateTransitionAndSacchiCompactnessZeroGC(
  state: MatchEngineState,
  rt: AIBrainRuntime,
  possessionTeam: TeamSide,
  defendingTeam: TeamSide,
  owner: PlayerState | null,
  dt: number
): void {
  const pos = rt.positioning;
  const { players, ball } = state;

  for (let tIdx = 0; tIdx < 2; tIdx++) {
    const team = tIdx === 0 ? TeamSide.HOME : TeamSide.AWAY;
    const dir = getAttackDir(team);
    const ownGoalX = -dir * PITCH_HALF_L;
    const bl = getTeamBackline(rt, team);
    const pr = getTeamPressing(rt, team);

    // 1. Velocity-Occluded Cover-Shadow Cone behind pr.primaryId (skips occluded opposing #6 in Hungarian marking)
    let occMask = 0;
    if (team === defendingTeam && pr.primaryId) {
      let presser: PlayerState | null = null;
      for (let i = 0; i < players.length; i++) {
        if (players[i].id === pr.primaryId) {
          presser = players[i];
          break;
        }
      }
      if (presser) {
        // Effective shadow axis shifted slightly along presser velocity vector
        const shadowOriginX = presser.pos.x + presser.vel.x * 0.14;
        const shadowOriginZ = presser.pos.z + presser.vel.z * 0.14;
        const axisX = shadowOriginX - ball.pos.x;
        const axisZ = shadowOriginZ - ball.pos.z;
        const axisLen = Math.hypot(axisX, axisZ);

        if (axisLen > 0.6 && axisLen < 14.0) {
          const ux = axisX / axisLen;
          const uz = axisZ / axisLen;
          for (let i = 0; i < players.length; i++) {
            const opp = players[i];
            if (opp.team === team || opp.id === ball.ownerId || isPlayerSentOff(state, opp.id)) {
              continue;
            }
            // Specifically check central pivot (#6 or central CM) occluded behind presser
            if (opp.shirtNumber !== 6 && !(opp.role === PlayerRole.CM && Math.abs(opp.pos.z) < 9.5)) {
              continue;
            }
            const boX = opp.pos.x - ball.pos.x;
            const boZ = opp.pos.z - ball.pos.z;
            const boLen = Math.hypot(boX, boZ);
            if (boLen <= axisLen + 1.2 || boLen > 28.0) continue;

            const cosCone = (boX * ux + boZ * uz) / boLen;
            // ~18-deg half-cone angle (cos >= 0.948)
            if (cosCone >= 0.948) {
              occMask |= 1 << clamp(opp.index, 0, 10);
            }
          }
        }
      }
    }
    pos.occludedOppMask[tIdx] = occMask >>> 0;

    // 2. Forcher et al. (2023) Rest-Defense Numerical Superiority & Opponent Deep-Space PPCF Share
    const restLineX = bl.targetLineX;
    let restDefCount = 0;
    let oppCounterAttackers = 0;
    for (let i = 0; i < players.length; i++) {
      const pl = players[i];
      if (pl.role === PlayerRole.GK || isPlayerSentOff(state, pl.id)) continue;
      if (pl.team === team) {
        if ((pl.pos.x - restLineX) * dir <= 4.5) restDefCount++;
      } else {
        if ((pl.pos.x - restLineX) * dir <= 6.5) oppCounterAttackers++;
      }
    }
    const superiority = restDefCount - oppCounterAttackers;
    pos.restDefenseSuperiority[tIdx] = superiority;

    const oppPpcfGrid = tIdx === 0 ? pos.ppcfAway532 : pos.ppcfHome532;
    const minDeepX = Math.max(-PLAYABLE_BOUND_X, Math.min(ownGoalX, restLineX));
    const maxDeepX = Math.min(PLAYABLE_BOUND_X, Math.max(ownGoalX, restLineX));
    const colStart = worldToGrid28x19Col(minDeepX);
    const colEnd = worldToGrid28x19Col(maxDeepX);
    let deepCells = 0;
    let oppControlledDeepSum = 0;
    if (maxDeepX > minDeepX + 0.5) {
      // Playable Z rows [-32, +32] correspond to rows 2..16
      for (let row = 2; row <= 16; row++) {
        const rowOff = row * GRID_COLS_28;
        for (let col = colStart; col <= colEnd; col++) {
          deepCells++;
          oppControlledDeepSum += oppPpcfGrid[rowOff + col];
        }
      }
    }
    const deepShare = deepCells > 0 ? oppControlledDeepSum / deepCells : 0;
    pos.oppDeepSpaceShare[tIdx] = deepShare;

    // 3. Bauer & Anzer (2021) Deterministic Transition Gate (5.0s Counterpress Swarm vs Central Fallback)
    if (team === defendingTeam) {
      if (rt.gegenpressTeam === team && rt.gegenpressTimer > 0 && pos.transitionTimerSec[tIdx] <= 0) {
        // Fresh possession loss detected: evaluate first-2s transition gate
        const flankTurnover = Math.abs(ball.pos.z) > 18.0;
        if (!flankTurnover && deepShare > 0.18) {
          // Force immediate central fallback!
          pos.counterpressActive[tIdx] = 0;
          pos.transitionTimerSec[tIdx] = 3.5;
        } else if (flankTurnover || superiority >= 1.5) {
          // Trigger 5.0s Counterpress Swarm (<= 12m turnover radius)
          pos.counterpressActive[tIdx] = 1;
          pos.transitionTimerSec[tIdx] = 5.0;
        } else {
          pos.counterpressActive[tIdx] = 0;
          pos.transitionTimerSec[tIdx] = 2.5;
        }
      } else if (pos.transitionTimerSec[tIdx] > 0) {
        pos.transitionTimerSec[tIdx] = Math.max(0, pos.transitionTimerSec[tIdx] - dt);
        // Abort active counterpress immediately if opponent breaks deep-space PPCF > 18% centrally
        if (pos.counterpressActive[tIdx] === 1 && deepShare > 0.21 && Math.abs(ball.pos.z) <= 16.0) {
          pos.counterpressActive[tIdx] = 0;
        }
        if (pos.transitionTimerSec[tIdx] === 0) {
          pos.counterpressActive[tIdx] = 0;
        }
      }

      // Touchline Pressing Trap: |ball.z| > 22m + carrierClosedBack (bl.ballPressure === 'CLOSED')
      const carrierClosedBack =
        bl.ballPressure === 'CLOSED' ||
        (owner !== null && owner.team !== team && Math.cos(owner.facing) * dir > 0.35);
      pos.touchlineTrapSide[tIdx] =
        Math.abs(ball.pos.z) > 22.0 && carrierClosedBack
          ? (signNonZero(ball.pos.z) as -1 | 1)
          : 0;
    } else {
      pos.transitionTimerSec[tIdx] = 0;
      pos.counterpressActive[tIdx] = 0;
      pos.touchlineTrapSide[tIdx] = 0;
    }

    // 4. Arrigo Sacchi Longitudinal Block Depth Telemetry (clamped <= 25.0m)
    let maxFwdProj = restLineX * dir;
    for (let i = 0; i < players.length; i++) {
      const pl = players[i];
      if (pl.team !== team || pl.role === PlayerRole.GK || isPlayerSentOff(state, pl.id)) continue;
      if (pl.id === pr.primaryId) continue;
      const proj = pl.pos.x * dir;
      if (proj > maxFwdProj) maxFwdProj = proj;
    }
    pos.sacchiBlockDepthM[tIdx] = clamp(
      Math.max(0, maxFwdProj - restLineX * dir),
      0,
      SACCHI_MAX_BLOCK_DEPTH_M
    );
  }
}

/**
 * Pillar 4.1 + 4.2: Sacchi <= 25.0m Longitudinal Block Clamp, Counterfactual DRSO / Contextual-xT
 * Marking Target & Bauer-Anzer Counterpress Swarm / Central Fallback / Le et al. Role-Aligned Ghosting.
 * Replaces brain.ts's static 0.18/0.82 (0.28/0.72) ball-to-opponent marking blend.
 */
export function computeSacchiMarkingTargetZeroGC(
  p: PlayerState,
  opp: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  outTarget: Vec3
): void {
  const isHome = p.team === TeamSide.HOME;
  const tIdx = isHome ? 0 : 1;
  const dir = getAttackDir(p.team);
  const ownGoalX = -dir * PITCH_HALF_L;
  const bl = getTeamBackline(rt, p.team);
  const pos = rt.positioning;
  const skillsRt = getOrCreateSkillsRuntime(state);

  const oppDistFromOwnGoal = (opp.pos.x - ownGoalX) * dir;
  const oppPredX = opp.pos.x + opp.vel.x * 0.25;
  const oppPredZ = opp.pos.z + opp.vel.z * 0.22;

  let trackX: number;
  let trackZ: number;

  const oppDistGoal01 = clamp((oppDistFromOwnGoal - 24.0) / 8.0, 0, 1);
  if (
    pos.counterpressActive[tIdx] === 1 &&
    pos.transitionTimerSec[tIdx] > 0 &&
    distXZ(p.pos, state.ball.pos) <= 12.0 &&
    p.role !== PlayerRole.CB
  ) {
    // Bauer-Anzer 5.0s Counterpress Swarm (<= 12m turnover radius): suffocate immediate passing outlets!
    trackX = state.ball.pos.x * 0.34 + oppPredX * 0.66 - dir * 0.55;
    trackZ = state.ball.pos.z * 0.32 + oppPredZ * 0.68;
  } else if (oppDistFromOwnGoal <= 24.0) {
    // Final 24m: tight goal-side / ball-side box marking
    trackX = oppPredX - dir * 1.15;
    trackZ = oppPredZ + Math.sign(state.ball.pos.z - opp.pos.z || 1) * 0.45;
  } else {
    // Counterfactual DRSO / Contextual-xT dynamic ball-to-opponent blend weighted by opponent DxT threat
    const oppCol = worldToGrid28x19Col(oppPredX);
    const oppRow = worldToGrid28x19Row(oppPredZ);
    const oppDxt = (isHome ? pos.dxtAway532 : pos.dxtHome532)[oppRow * GRID_COLS_28 + oppCol];
    const atkSpdProj = opp.vel.x * -dir;
    const oppThreatRun01 = clamp((atkSpdProj - 1.6) / 3.4, 0, 1) * (opp.isSprinting ? 1.0 : 0.65);
    const threatTightness = clamp(0.58 + oppThreatRun01 * 0.14 + oppDxt * 0.95, 0.56, 0.88);

    // Role-aligned defensive ghosting anchor (Le et al. MIT Sloan 2017) keeps 3-line depth & width across pitch
    const ghostX = bl.targetLineX + dir * clamp((p.anchorX + 0.58) * 19.5, 0, SACCHI_MAX_BLOCK_DEPTH_M);
    const ghostZ = clamp(p.anchorZ * PITCH_HALF_W * 0.86 * dir + state.ball.pos.z * 0.14, -30, 30);

    const centralFallbackCollapse =
      pos.transitionTimerSec[tIdx] > 0 && pos.counterpressActive[tIdx] === 0;
    const rawMarkX =
      state.ball.pos.x * (1.0 - threatTightness) + oppPredX * threatTightness - dir * 1.45;
    const rawMarkZ =
      state.ball.pos.z * (1.0 - threatTightness) + oppPredZ * threatTightness;

    if (centralFallbackCollapse && p.role !== PlayerRole.CB) {
      // Fall back cohesively while preserving lateral lane spread
      trackX = rawMarkX * 0.50 + ghostX * 0.50 - dir * 2.0;
      trackZ = rawMarkZ * 0.56 + ghostZ * 0.44;
    } else {
      // Smooth continuous blend between midfield zonal cushion and tight attacking-sprint marking (zero threshold snaps!)
      const zoneTightBlend = Math.max(oppThreatRun01, 1.0 - oppDistGoal01);
      const wMarkX = 0.56 + zoneTightBlend * 0.22;
      const wMarkZ = 0.60 + zoneTightBlend * 0.20;
      trackX = rawMarkX * wMarkX + ghostX * (1.0 - wMarkX);
      trackZ = rawMarkZ * wMarkZ + ghostZ * (1.0 - wMarkZ);
    }
  }

  // Touchline trap interior seal bias when |ball.z| > 22m & carrier closed backward
  const trapSide = pos.touchlineTrapSide[tIdx];
  if (trapSide !== 0 && p.role !== PlayerRole.CB && Math.sign(opp.pos.z) === trapSide) {
    trackZ -= trapSide * 1.15; // Seal interior escape lane, trapping carrier against touchline
  }

  // Speed-delta cushion for slower defenders
  const defSlot = getSkillSlot22(p);
  const oppSlot = getSkillSlot22(opp);
  const speedDelta = skillsRt.baseSpeed[oppSlot] - skillsRt.baseSpeed[defSlot];
  if (speedDelta >= 10) {
    trackX -= dir * clamp((speedDelta - 8) * 0.12, 0.8, 3.2);
  }

  // Arrigo Sacchi Longitudinal Block Clamp BEFORE final standoff (<= 25.0m between bl.targetLineX and front block)
  const lineProj = bl.targetLineX * dir;
  const isBacklineRole = p.role === PlayerRole.CB || p.role === PlayerRole.FB;
  if (isBacklineRole && (bl.targetLineX - ownGoalX) * dir > 14.0) {
    trackX = clamp(trackX * dir, lineProj - 1.15, lineProj + 1.45) * dir;
  } else {
    trackX = clamp(trackX * dir, lineProj - 1.5, lineProj + SACCHI_MAX_BLOCK_DEPTH_M) * dir;
  }

  // Enforce goal-side/lateral marking standoff AFTER clamping with smooth distance ramp (extra cushion far from ball prevents off-ball wrestling)
  const ballToOppDist = distXZ(opp.pos, state.ball.pos);
  const farFromBallCushion = ballToOppDist > 15.0 ? 0.55 : 0.0;
  const minMarkStandoff = 1.95 + farFromBallCushion + clamp((oppDistFromOwnGoal - 24.0) / 10.0, 0, 1) * 1.30;
  const markDx = trackX - opp.pos.x;
  const markDz = trackZ - opp.pos.z;
  const markDist = Math.hypot(markDx, markDz);
  if (markDist < minMarkStandoff) {
    const goalSideX = -dir;
    const goalSideZ = clamp((state.ball.pos.z - opp.pos.z) * 0.12, -0.55, 0.55);
    const gsLen = Math.hypot(goalSideX, goalSideZ) || 1.0;
    const pushX = markDist > 0.25 ? (markDx / markDist) * 0.40 + (goalSideX / gsLen) * 0.60 : goalSideX / gsLen;
    const pushZ = markDist > 0.25 ? (markDz / markDist) * 0.40 + (goalSideZ / gsLen) * 0.60 : goalSideZ / gsLen;
    const pLen = Math.hypot(pushX, pushZ) || 1.0;
    const candX = opp.pos.x + (pushX / pLen) * minMarkStandoff;
    const candZ = opp.pos.z + (pushZ / pLen) * minMarkStandoff;

    if (isBacklineRole && (bl.targetLineX - ownGoalX) * dir > 14.0) {
      // Hold horizontal backline cohesion while sliding laterally around mark for clear standoff
      trackX = clamp(candX * dir, lineProj - 1.15, lineProj + 1.45) * dir;
      const latSign = markDist > 0.1 && Math.abs(markDz) > 0.15 ? signNonZero(markDz) : signNonZero(p.pos.z - opp.pos.z);
      const xOff = trackX - opp.pos.x;
      const remZ = Math.sqrt(Math.max(0, minMarkStandoff * minMarkStandoff - xOff * xOff));
      trackZ = Math.abs(candZ - opp.pos.z) >= remZ ? candZ : opp.pos.z + latSign * remZ;
    } else {
      // Never step forward past Sacchi block ceiling due to standoff push
      const minAllowProj = lineProj - 1.5;
      const maxAllowProj = lineProj + SACCHI_MAX_BLOCK_DEPTH_M;
      trackX = clamp(candX * dir, minAllowProj, maxAllowProj) * dir;
      trackZ = candZ;
    }
  }

  outTarget.x = clamp(trackX, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
  outTarget.y = 0;
  outTarget.z = clamp(trackZ, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
}

/**
 * Pillar 4.1: Enforces Arrigo Sacchi's <= 25.0m longitudinal block ceiling on non-pressing
 * out-of-possession positional targets (midfielders & forwards sliding as a compact 25m unit).
 */
export function enforceSacchiOutOfPossessionClampZeroGC(
  p: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  ioTarget: Vec3
): void {
  if (p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) return;
  const pr = getTeamPressing(rt, p.team);
  if (p.id === pr.primaryId) return;

  const bl = getTeamBackline(rt, p.team);
  const dir = getAttackDir(p.team);
  const lineProj = bl.targetLineX * dir;
  const maxAllowedProj = lineProj + SACCHI_MAX_BLOCK_DEPTH_M;

  if (ioTarget.x * dir > maxAllowedProj) {
    ioTarget.x = maxAllowedProj * dir;
  }

  const tIdx = p.team === TeamSide.HOME ? 0 : 1;
  if (
    rt.positioning.transitionTimerSec[tIdx] > 0 &&
    rt.positioning.counterpressActive[tIdx] === 0 &&
    p.role !== PlayerRole.CB
  ) {
    // Immediate central fallback: modest lateral tuck without collapsing midfield spacing
    ioTarget.z *= 0.88;
  }

  ioTarget.x = clamp(ioTarget.x, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
  ioTarget.z = clamp(ioTarget.z, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
}

/**
 * Pillar 4.3: READ-ONLY-Safe Sweeper Goalkeeper Angle-Bisector Wrapper (tactics.ts READ-ONLY).
 * Anchors GK on the post-to-post angle bisector b = (u_PL + u_PR) / ||u_PL + u_PR||
 * (Lamas, Drezner, Otranto & Barrera, PLOS One 2018) with chip-safe depth bounds.
 */
export function refineSweeperGKBisectorZeroGC(
  gk: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  ioTarget: Vec3
): boolean {
  const dir = getAttackDir(gk.team);
  const ownGoalX = -dir * PITCH_HALF_L;
  const bx = state.ball.pos.x;
  const bz = state.ball.pos.z;

  const ballDistFromGoal = Math.max(0.5, (bx - ownGoalX) * dir);

  // Unit vectors from ball to Left Post (ownGoalX, -GOAL_HALF_W) and Right Post (ownGoalX, +GOAL_HALF_W)
  const plX = bx - ownGoalX;
  const plZ = bz - -GOAL_HALF_W;
  const plLen = Math.hypot(plX, plZ) || 1.0;

  const prX = bx - ownGoalX;
  const prZ = bz - GOAL_HALF_W;
  const prLen = Math.hypot(prX, prZ) || 1.0;

  const sumX = plX / plLen + prX / prLen;
  const sumZ = plZ / plLen + prZ / prLen;
  const bLen = Math.hypot(sumX, sumZ) || 1.0;
  const bisX = sumX / bLen; // Points from goal center along bisector toward ball
  const bisZ = sumZ / bLen;

  // Chip-safe depth along bisector relative to bl.targetLineX and ball speed
  const bl = getTeamBackline(rt, gk.team);
  const backlineDistFromGoal = Math.max(6.0, (bl.targetLineX - ownGoalX) * dir);
  const ballSpd = Math.hypot(state.ball.vel.x, state.ball.vel.z);

  let ballOwner: PlayerState | null = null;
  if (state.ball.ownerId !== null) {
    for (let i = 0; i < state.players.length; i++) {
      if (state.players[i].id === state.ball.ownerId) {
        ballOwner = state.players[i];
        break;
      }
    }
  }
  const teamHasBall = ballOwner
    ? ballOwner.team === gk.team
    : state.ball.lastTouchTeam === gk.team && state.ball.vel.x * dir > 2.0;

  // Task 9: Skill-based GK Rush-Out AI (distance/time-to-ball solver with realistic possible mistakes)
  if (
    !teamHasBall &&
    state.ball.inGoalNet === null &&
    state.ball.pos.y < 3.4 &&
    ballDistFromGoal < PENALTY_BOX_DEPTH + 9.5 &&
    Math.abs(bz) < PENALTY_BOX_WIDTH * 0.64
  ) {
    const liveGk = readLiveSkillsZeroGC(gk);
    const gkRushSpd = clamp(gk.topSpeedMps * 0.96, 6.7, 9.2);
    const gkDecisionIQ = clamp(
      0.45 * liveGk.effAnticipationNorm +
        0.40 * liveGk.effSpatialIqNorm +
        0.15 * liveGk.gkReflexMult,
      0.35,
      1.25
    );
    // Deterministic per-1.8s judgment pulse: elite keepers misjudge rarely; weaker keepers can rush late or hesitate
    const windowIdx = Math.floor(state.tickCount / 108);
    const hash = Math.sin((windowIdx + 1) * 12.9898 + (gk.index + 3) * 78.233) * 43758.5453;
    const pulse01 = hash - Math.floor(hash);
    const signedNoise = pulse01 * 2.0 - 1.0; // [-1, +1]
    const errorSec = signedNoise * clamp(0.28 - gkDecisionIQ * 0.19, 0.045, 0.22);

    const isLoose = ballOwner === null;
    const leadT = isLoose ? clamp(0.24 + ballSpd * 0.015, 0.18, 0.48) : 0.22;
    const leadVx = ballOwner !== null ? ballOwner.vel.x : state.ball.vel.x;
    const leadVz = ballOwner !== null ? ballOwner.vel.z : state.ball.vel.z;
    const predBx = clamp(
      bx + leadVx * leadT,
      -PITCH_HALF_L + 0.85,
      PITCH_HALF_L - 0.85
    );
    const predBz = clamp(
      bz + leadVz * leadT,
      -PITCH_HALF_W + 1.2,
      PITCH_HALF_W - 1.2
    );
    const predDistFromGoal = (predBx - ownGoalX) * dir;

    let closestOppDist = 999;
    let closestOppSpd = 7.4;
    let coveringDefenders = 0;
    const targetDistGoal = Math.max(0.5, predDistFromGoal);
    for (let i = 0; i < state.players.length; i++) {
      const pl = state.players[i];
      if (pl.id === gk.id || isPlayerSentOff(state, pl.id)) continue;
      if (pl.team !== gk.team) {
        const dOpp = Math.hypot(pl.pos.x - predBx, pl.pos.z - predBz);
        if (dOpp < closestOppDist) {
          closestOppDist = dOpp;
          closestOppSpd = clamp(pl.topSpeedMps, 6.8, 9.8);
        }
      } else if (pl.role !== PlayerRole.GK) {
        const defDistGoal = (pl.pos.x - ownGoalX) * dir;
        if (
          defDistGoal < targetDistGoal - 0.8 &&
          Math.abs(pl.pos.z - predBz) < 4.5
        ) {
          coveringDefenders++;
        }
      }
    }

    const gkDistToPred = Math.hypot(predBx - gk.pos.x, predBz - gk.pos.z);
    const tGk = gkDistToPred / gkRushSpd;
    const tOpp = closestOppDist / closestOppSpd;
    const perceivedMargin = tOpp - tGk + errorSec;

    // Case A: Sweeper Rush on Loose Ball / Through-Ball (including box-edge sweeping)
    const canSweepLoose =
      isLoose &&
      predDistFromGoal > 0.6 &&
      predDistFromGoal < PENALTY_BOX_DEPTH + 7.5 &&
      Math.abs(predBz) < PENALTY_BOX_WIDTH * 0.56 &&
      !(ballSpd > 14.5 && state.ball.vel.x * dir < -10.5 && Math.abs(bz) < GOAL_HALF_W + 2.5) && // don't sprint into an active shot on target
      gkDistToPred < 21.0 &&
      (perceivedMargin > -0.05 || (predDistFromGoal < 9.5 && gkDistToPred < closestOppDist + 1.2));

    // Case B: 1v1 Smother Rush when attacker breaks clean through with no covering defender
    const canSmother1v1 =
      !isLoose &&
      ballOwner !== null &&
      coveringDefenders === 0 &&
      predDistFromGoal > 2.2 &&
      predDistFromGoal < PENALTY_BOX_DEPTH + 0.5 &&
      Math.abs(predBz) < GOAL_HALF_W + 7.5 &&
      gkDistToPred < 14.5 &&
      (perceivedMargin > -0.22 || predDistFromGoal < 12.0);

    if (canSweepLoose || canSmother1v1) {
      if (canSmother1v1 && !canSweepLoose) {
        // Close down the 1v1 angle rapidly toward the carrier's front foot
        const smotherX = predBx - dir * 0.95;
        const smotherZ = predBz * 0.92;
        ioTarget.x = clamp(smotherX, -PITCH_HALF_L + 0.85, PITCH_HALF_L - 0.85);
        ioTarget.z = clamp(smotherZ, -PENALTY_BOX_WIDTH * 0.48, PENALTY_BOX_WIDTH * 0.48);
      } else {
        ioTarget.x = predBx;
        ioTarget.z = predBz;
      }
      return true;
    }
  }

  let desiredAdvance: number;
  if (ballDistFromGoal < PENALTY_BOX_DEPTH + 1.5 && !teamHasBall) {
    // Pre-shot bisector depth (1.2m..5.5m off goal line, retreating slightly against fast chip trajectories)
    const chipGuard = ballSpd > 14.0 && ballDistFromGoal > 15.0 ? 0.78 : 1.0;
    desiredAdvance = clamp(ballDistFromGoal * 0.21 * chipGuard, 1.05, 5.5);
  } else {
    // Sweeper-keeper depth blended with READ-ONLY tactics.ts output, chip-clamped behind backline
    const rawAdvance = Math.max(1.2, (ioTarget.x - ownGoalX) * dir);
    const chipSafeCeiling = Math.min(PENALTY_BOX_DEPTH - 2.0, backlineDistFromGoal * 0.44, ballDistFromGoal * 0.36);
    desiredAdvance = clamp(rawAdvance, 1.2, Math.max(2.2, chipSafeCeiling));
  }

  const bisectorX = ownGoalX + bisX * desiredAdvance;
  const bisectorZ = clamp(bisZ * desiredAdvance, -GOAL_HALF_W + 0.25, GOAL_HALF_W - 0.25);

  // Blend smoothly (80% exact bisector in shot zone, 60% in deep sweeper build-up)
  const wBis = ballDistFromGoal < 26.0 ? 0.82 : 0.58;
  ioTarget.x = clamp(
    ioTarget.x * (1.0 - wBis) + bisectorX * wBis,
    -PITCH_HALF_L + 0.75,
    PITCH_HALF_L - 0.75
  );
  ioTarget.z = clamp(
    ioTarget.z * (1.0 - wBis) + bisectorZ * wBis,
    -PENALTY_BOX_WIDTH * 0.42,
    PENALTY_BOX_WIDTH * 0.42
  );
  return false;
}

/**
 * Pillar 4.3 + Pillar 3.3: READ-ONLY-Safe Set-Piece Hybrid Wrapper (tactics.ts READ-ONLY).
 * Enforces DeepMind TacticAI D2-dihedral-symmetric near-post / far-post / edge-of-box positioning
 * for corners and wide free kicks across HOME/AWAY and left/right flanks.
 */
export function refineSetPieceHybridZeroGC(
  p: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  ioTarget: Vec3
): void {
  const sp = rt.activeSetPiece;
  if (!sp || p.role === PlayerRole.GK || p.id === sp.takerId || isPlayerSentOff(state, p.id)) {
    ioTarget.x = clamp(ioTarget.x, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
    ioTarget.z = clamp(ioTarget.z, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
    return;
  }

  // IFAB Law 16 Goal Kick: EVERY opponent MUST stay strictly outside the kicking team's entire penalty area!
  if (sp.kind === 'GOAL_KICK') {
    const kickDir = getAttackDir(sp.team);
    const kickGoalX = -kickDir * PITCH_HALF_L;
    if (p.team !== sp.team) {
      const distFromKickGoal = (ioTarget.x - kickGoalX) * kickDir;
      const inBoxWidth = Math.abs(ioTarget.z) < PENALTY_BOX_WIDTH * 0.5 + 1.8;
      if (distFromKickGoal < PENALTY_BOX_DEPTH + 2.4 && inBoxWidth) {
        ioTarget.x = kickGoalX + kickDir * (PENALTY_BOX_DEPTH + 2.8);
      }
    }
    ioTarget.x = clamp(ioTarget.x, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
    ioTarget.z = clamp(ioTarget.z, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
    return;
  }

  const isWideDelivery =
    sp.kind === 'CORNER' ||
    ((sp.kind === 'DFK' || sp.kind === 'IDFK') && Math.abs(sp.spot.z) > 15.0);

  if (!isWideDelivery) {
    ioTarget.x = clamp(ioTarget.x, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
    ioTarget.z = clamp(ioTarget.z, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
    return;
  }

  // D2-equivariant coordinate signs:
  // attDir = +1 when attacking +X, -1 when attacking -X
  // flankSign = +1 when kick is from +Z touchline, -1 when from -Z touchline
  const attTeam = sp.team;
  const attDir = getAttackDir(attTeam);
  const targetGoalX = attDir * PITCH_HALF_L;
  const flankSign = signNonZero(sp.spot.z);
  const isAttackingTeam = p.team === attTeam;

  if (isAttackingTeam) {
    // D2-symmetric attacking corner/wide-FK structure (near-post flick, central 6yd, far-post crash, edge-of-box)
    if (p.shirtNumber === 9) {
      ioTarget.x = targetGoalX - attDir * 6.8;
      ioTarget.z = flankSign * 3.4; // Near-post primary run
    } else if (p.shirtNumber === 4) {
      ioTarget.x = targetGoalX - attDir * 7.6;
      ioTarget.z = 0.0; // Central 6-yard aerial target
    } else if (p.shirtNumber === 5) {
      ioTarget.x = targetGoalX - attDir * 8.4;
      ioTarget.z = -flankSign * 3.8; // Far-post back-zone crash
    } else if (p.shirtNumber === 8 || p.shirtNumber === 10) {
      const sideMult = p.shirtNumber === 8 ? 1 : -1;
      ioTarget.x = targetGoalX - attDir * 17.8;
      ioTarget.z = flankSign * sideMult * 5.2; // Edge-of-box second-ball rebound arc
    }
  } else {
    // Hybrid Zonal (near-post + 6-yard central zone) + Hungarian man-marking inside box
    if (p.shirtNumber === 4) {
      ioTarget.x = targetGoalX - attDir * 5.4;
      ioTarget.z = flankSign * 2.9; // Zonal near-post protector
    } else if (p.shirtNumber === 5) {
      ioTarget.x = targetGoalX - attDir * 5.8;
      ioTarget.z = 0.0; // Zonal central six-yard clearer
    } else {
      const markMap = p.team === TeamSide.HOME ? rt.homeMarkingMap : rt.awayMarkingMap;
      const markedId = markMap.get(p.id);
      if (markedId && markedId !== sp.takerId) {
        for (let i = 0; i < state.players.length; i++) {
          const opp = state.players[i];
          if (opp.id === markedId && Math.abs(targetGoalX - opp.pos.x) < 22.0) {
            ioTarget.x = opp.pos.x + attDir * 0.95; // Goal-side of attacker
            ioTarget.z = opp.pos.z * 0.92;
            break;
          }
        }
      }
    }
  }

  ioTarget.x = clamp(ioTarget.x, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
  ioTarget.z = clamp(ioTarget.z, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
}

/**
 * Helper used in brain.ts to record active Commitment Leases from higher-precedence tiers
 * while syncing Perfilarse half-turn orientation.
 */
export function shouldUsePerfilarseOrientationZeroGC(
  p: PlayerState,
  teamHasBall: boolean,
  wantSprint: boolean,
  target: Vec3
): boolean {
  if (!teamHasBall || p.role === PlayerRole.GK) return false;
  if (
    p.tacticalIntent === TacticalIntent.SUPPORT_POCKET ||
    p.tacticalIntent === TacticalIntent.POSITIONAL
  ) {
    return !wantSprint || distXZ(p.pos, target) < 3.6;
  }
  return distXZ(p.pos, target) < 2.4;
}
