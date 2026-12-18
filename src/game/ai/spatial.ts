import {
  BALL_RADIUS,
  DIFFICULTY_CONFIGS,
  GOAL_HALF_W,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PITCH_LENGTH,
  PITCH_WIDTH,
  STATURE_LOCOMOTION_SCALE,
} from '../constants';
import {
  clamp,
  distXZ,
  evaluatePassLaneBlockPenalty,
  getAttackDir,
  getEffectiveMaxSpeed,
  wrapAngle,
} from '../physics';
import { isPlayerSentOff } from '../refereeFSM';
import {
  BallState,
  DifficultyLevel,
  MatchEngineState,
  PlayerRole,
  PlayerState,
  TacticalIntent,
  TeamSide,
  Vec3,
} from '../types';
import { AIBrainRuntime } from './types';

export const XT_COLS = 12;
export const XT_ROWS = 8;
export const CELL_W = PITCH_LENGTH / XT_COLS; // 8.6667m
export const CELL_H = PITCH_WIDTH / XT_ROWS; // 8.5000m

export const KARUN_XT_12X8: readonly (readonly number[])[] = [
  [0.00638303, 0.00779616, 0.00844854, 0.00977659, 0.01126267, 0.01248344, 0.01473596, 0.01745060, 0.02122129, 0.02756312, 0.03485072, 0.03792590],
  [0.00750072, 0.00878589, 0.00942382, 0.01059490, 0.01214719, 0.01384540, 0.01611813, 0.01870347, 0.02401521, 0.02953272, 0.04066992, 0.04647721],
  [0.00887990, 0.00977745, 0.01001304, 0.01110462, 0.01269174, 0.01429128, 0.01685596, 0.01935132, 0.02412240, 0.02855202, 0.05491138, 0.06442595],
  [0.00941056, 0.01082722, 0.01016549, 0.01132376, 0.01262646, 0.01484598, 0.01689528, 0.01997070, 0.02385149, 0.03511326, 0.10805102, 0.25745362],
  [0.00941056, 0.01082722, 0.01016549, 0.01132376, 0.01262646, 0.01484598, 0.01689528, 0.01997070, 0.02385149, 0.03511326, 0.10805102, 0.25745362],
  [0.00887990, 0.00977745, 0.01001304, 0.01110462, 0.01269174, 0.01429128, 0.01685596, 0.01935132, 0.02412240, 0.02855202, 0.05491138, 0.06442595],
  [0.00750072, 0.00878589, 0.00942382, 0.01059490, 0.01214719, 0.01384540, 0.01611813, 0.01870347, 0.02401521, 0.02953272, 0.04066992, 0.04647721],
  [0.00638303, 0.00779616, 0.00844854, 0.00977659, 0.01126267, 0.01248344, 0.01473596, 0.01745060, 0.02122129, 0.02756312, 0.03485072, 0.03792590],
];

// Pre-allocated zero-GC scratch buffers for IMPECT packing & 2-ply Bellman solver
const _oppXScratch = new Float64Array(11);
const _teamMatesScratch: PlayerState[] = [];
const _leadScratchA: Vec3 = { x: 0, y: 0, z: 0 };

export function sampleXT(worldX: number, worldZ: number, team: TeamSide): number {
  const dir = getAttackDir(team);
  const attX = clamp(worldX * dir, -PITCH_HALF_L, PITCH_HALF_L);
  const attZ = clamp(worldZ * dir, -PITCH_HALF_W, PITCH_HALF_W);

  const u = (attX + PITCH_HALF_L) / CELL_W - 0.5;
  const v = (attZ + PITCH_HALF_W) / CELL_H - 0.5;

  const r0 = clamp(Math.floor(v), 0, XT_ROWS - 2);
  const r1 = r0 + 1;
  const ty = clamp(v - r0, 0, 1);

  if (u > XT_COLS - 1) {
    const extra = u - (XT_COLS - 1);
    const v0 =
      KARUN_XT_12X8[r0][XT_COLS - 1] +
      (KARUN_XT_12X8[r0][XT_COLS - 1] - KARUN_XT_12X8[r0][XT_COLS - 2]) * extra * 0.45;
    const v1 =
      KARUN_XT_12X8[r1][XT_COLS - 1] +
      (KARUN_XT_12X8[r1][XT_COLS - 1] - KARUN_XT_12X8[r1][XT_COLS - 2]) * extra * 0.45;
    return clamp(v0 + (v1 - v0) * ty, 0.005, 0.42);
  }

  const c0 = clamp(Math.floor(u), 0, XT_COLS - 2);
  const c1 = c0 + 1;
  const tx = clamp(u - c0, 0, 1);

  const q00 = KARUN_XT_12X8[r0][c0];
  const q10 = KARUN_XT_12X8[r0][c1];
  const q01 = KARUN_XT_12X8[r1][c0];
  const q11 = KARUN_XT_12X8[r1][c1];

  const top = q00 + (q10 - q00) * tx;
  const bot = q01 + (q11 - q01) * tx;
  return top + (bot - top) * ty;
}

export function updateBallRolloutObserver(rt: AIBrainRuntime, ball: BallState, dt: number): void {
  if (dt < 0.001) return;
  const justReleased = rt.prevBallOwnerId !== null && ball.ownerId === null;
  rt.prevBallOwnerId = ball.ownerId;

  if (ball.ownerId !== null || justReleased) {
    rt.ballAccelEst.x = 0;
    rt.ballAccelEst.y = 0;
    rt.ballAccelEst.z = 0;
  } else {
    const rawAx = (ball.vel.x - rt.prevBallVel.x) / dt;
    const rawAy = (ball.vel.y - rt.prevBallVel.y) / dt;
    const rawAz = (ball.vel.z - rt.prevBallVel.z) / dt;
    const rawHorizMag = Math.hypot(rawAx, rawAz);

    // Reject kick/header/post-ricochet velocity discontinuities (> 28 m/s^2)
    if (rawHorizMag > 28.0) {
      rt.ballAccelEst.x = 0;
      rt.ballAccelEst.y = 0;
      rt.ballAccelEst.z = 0;
    } else {
      const clampedAx = clamp(rawAx, -22, 22);
      const clampedAy = clamp(rawAy, -22, 22);
      const clampedAz = clamp(rawAz, -22, 22);
      const alpha = 1 - Math.exp(-14 * dt);
      rt.ballAccelEst.x += (clampedAx - rt.ballAccelEst.x) * alpha;
      rt.ballAccelEst.y += (clampedAy - rt.ballAccelEst.y) * alpha;
      rt.ballAccelEst.z += (clampedAz - rt.ballAccelEst.z) * alpha;
    }
  }
  rt.prevBallVel.x = ball.vel.x;
  rt.prevBallVel.y = ball.vel.y;
  rt.prevBallVel.z = ball.vel.z;
}

export function predictBallPositionAt(
  rt: AIBrainRuntime,
  ball: BallState,
  tSec: number,
  out: Vec3
): Vec3 {
  if (ball.ownerId !== null) {
    out.x = ball.pos.x + ball.vel.x * tSec;
    out.y = ball.pos.y;
    out.z = ball.pos.z + ball.vel.z * tSec;
    return out;
  }
  if (ball.aerialLandingPos && ball.pos.y > BALL_RADIUS + 0.45 && tSec >= 0.45) {
    out.x = ball.aerialLandingPos.x;
    out.y = BALL_RADIUS;
    out.z = ball.aerialLandingPos.z;
    return out;
  }
  const t = clamp(tSec, 0, 1.8);
  const halfT2 = 0.5 * t * t;
  out.x = clamp(ball.pos.x + ball.vel.x * t + rt.ballAccelEst.x * halfT2, -PITCH_HALF_L, PITCH_HALF_L);
  out.y = Math.max(BALL_RADIUS, ball.pos.y + ball.vel.y * t + rt.ballAccelEst.y * halfT2);
  out.z = clamp(ball.pos.z + ball.vel.z * t + rt.ballAccelEst.z * halfT2, -PITCH_HALF_W, PITCH_HALF_W);
  return out;
}

export function computeOffsideLineX(
  attackingTeam: TeamSide,
  players: PlayerState[],
  ballPosX: number
): number {
  const dir = getAttackDir(attackingTeam);
  let deepest1 = -Infinity;
  let deepest2 = -Infinity;

  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (opp.team === attackingTeam || Math.abs(opp.pos.z) > PITCH_HALF_W + 1.8) continue;
    const xAtt = opp.pos.x * dir;
    if (xAtt > deepest1) {
      deepest2 = deepest1;
      deepest1 = xAtt;
    } else if (xAtt > deepest2) {
      deepest2 = xAtt;
    }
  }
  const ballAtt = ballPosX * dir;
  const lineAtt = Math.max(0, deepest2, ballAtt);
  return lineAtt * dir;
}

export function isPlayerOffside(
  p: PlayerState,
  offsideLineX: number,
  rt: AIBrainRuntime
): boolean {
  if (
    rt.activeSetPiece &&
    rt.activeSetPiece.team === p.team &&
    (rt.activeSetPiece.kind === 'CORNER' ||
      rt.activeSetPiece.kind === 'THROW_IN' ||
      rt.activeSetPiece.kind === 'GOAL_KICK')
  ) {
    return false;
  }
  const dir = getAttackDir(p.team);
  const pAtt = p.pos.x * dir;
  if (pAtt <= 0) return false;
  return pAtt > offsideLineX * dir + 0.12;
}

export function computePlayerArrivalTime(
  p: PlayerState,
  targetX: number,
  targetZ: number,
  state: MatchEngineState
): number {
  const cfg = DIFFICULTY_CONFIGS[state.difficulty];
  const tReact = p.team === TeamSide.AWAY ? cfg.aiReactionInterval * 0.72 : 0.24;
  const coastX = p.pos.x + p.vel.x * tReact;
  const coastZ = p.pos.z + p.vel.z * tReact;
  const remDist = Math.hypot(targetX - coastX, targetZ - coastZ);

  const mult = p.team === TeamSide.AWAY ? cfg.aiSpeedMultiplier : 1.0;
  const vMax = Math.max(3.2, getEffectiveMaxSpeed(p, false) * mult);
  const massInertia = clamp(78 / p.massKg, 0.84, 1.12);
  const aMax = 6.4 * STATURE_LOCOMOTION_SCALE * massInertia;

  const tAccel = vMax / aMax;
  const dAccel = 0.5 * aMax * tAccel * tAccel;
  if (remDist <= dAccel) {
    return tReact + Math.sqrt((2 * remDist) / aMax);
  }
  return tReact + tAccel + (remDist - dAccel) / vMax;
}

const LOGISTIC_K = Math.PI / (Math.sqrt(3) * 0.45);

export function evaluatePitchControlAt(
  worldX: number,
  worldZ: number,
  ballFlightTime: number,
  attackingTeam: TeamSide,
  state: MatchEngineState,
  rt: AIBrainRuntime
): number {
  const { players } = state;
  const offsideLine = attackingTeam === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
  let attRate = 0;
  let defRate = 0;

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.slideTimer > 0.2 || Math.abs(p.pos.z) > PITCH_HALF_W + 1.8) continue;
    const isAtt = p.team === attackingTeam;
    if (isAtt && isPlayerOffside(p, offsideLine, rt)) continue;

    const tau = computePlayerArrivalTime(p, worldX, worldZ, state);
    if (tau - ballFlightTime > 2.2) continue;

    const f = 1 / (1 + Math.exp(-LOGISTIC_K * (ballFlightTime - tau)));
    let lambda = 4.3;
    if (p.role === PlayerRole.GK) {
      const ownGoalX = -getAttackDir(p.team) * PITCH_HALF_L;
      const inBox =
        Math.abs(worldX - ownGoalX) < PENALTY_BOX_DEPTH &&
        Math.abs(worldZ) < PENALTY_BOX_WIDTH * 0.5;
      if (inBox) lambda = 12.9;
    }
    if (isAtt) attRate += f * lambda;
    else defRate += f * lambda;
  }

  const total = attRate + defRate;
  if (total < 1e-4) return 0.5;
  return attRate / total;
}

const _gridEligible = new Uint8Array(22);
const _gridIsHome = new Uint8Array(22);
const _gridIsGk = new Uint8Array(22);
const _gridOwnGoalX = new Float64Array(22);
const _gridTReact = new Float64Array(22);
const _gridCoastX = new Float64Array(22);
const _gridCoastZ = new Float64Array(22);
const _gridInvVMax = new Float64Array(22);
const _gridTwoOverAMax = new Float64Array(22);
const _gridTAccel = new Float64Array(22);
const _gridDAccel = new Float64Array(22);

export function updateSpatialGrids(state: MatchEngineState, rt: AIBrainRuntime): void {
  const { players } = state;
  rt.homeOffsideLineX = computeOffsideLineX(TeamSide.AWAY, players, state.ball.pos.x);
  rt.awayOffsideLineX = computeOffsideLineX(TeamSide.HOME, players, state.ball.pos.x);

  const cfg = DIFFICULTY_CONFIGS[state.difficulty];
  const offsideLine = rt.awayOffsideLineX;
  const nPlayers = Math.min(players.length, 22);

  for (let i = 0; i < nPlayers; i++) {
    const p = players[i];
    if (p.slideTimer > 0.2 || Math.abs(p.pos.z) > PITCH_HALF_W + 1.8) {
      _gridEligible[i] = 0;
      continue;
    }
    const isHome = p.team === TeamSide.HOME;
    if (isHome && isPlayerOffside(p, offsideLine, rt)) {
      _gridEligible[i] = 0;
      continue;
    }
    _gridEligible[i] = 1;
    _gridIsHome[i] = isHome ? 1 : 0;
    _gridIsGk[i] = p.role === PlayerRole.GK ? 1 : 0;
    _gridOwnGoalX[i] = -getAttackDir(p.team) * PITCH_HALF_L;

    const tReact = p.team === TeamSide.AWAY ? cfg.aiReactionInterval * 0.72 : 0.24;
    _gridTReact[i] = tReact;
    _gridCoastX[i] = p.pos.x + p.vel.x * tReact;
    _gridCoastZ[i] = p.pos.z + p.vel.z * tReact;

    const mult = p.team === TeamSide.AWAY ? cfg.aiSpeedMultiplier : 1.0;
    const vMax = Math.max(3.2, getEffectiveMaxSpeed(p, false) * mult);
    const massInertia = clamp(78 / p.massKg, 0.84, 1.12);
    const aMax = 6.4 * STATURE_LOCOMOTION_SCALE * massInertia;
    const tAccel = vMax / aMax;
    _gridInvVMax[i] = 1 / vMax;
    _gridTwoOverAMax[i] = 2 / aMax;
    _gridTAccel[i] = tAccel;
    _gridDAccel[i] = 0.5 * aMax * tAccel * tAccel;
  }

  const bx = state.ball.pos.x;
  const bz = state.ball.pos.z;
  const halfBoxW = PENALTY_BOX_WIDTH * 0.5;

  for (let r = 0; r < XT_ROWS; r++) {
    const wz = -PITCH_HALF_W + (r + 0.5) * CELL_H;
    const zInBox = Math.abs(wz) < halfBoxW;
    for (let c = 0; c < XT_COLS; c++) {
      const wx = -PITCH_HALF_L + (c + 0.5) * CELL_W;
      const idx = r * XT_COLS + c;
      const dbx = wx - bx;
      const dbz = wz - bz;
      const dBall = Math.sqrt(dbx * dbx + dbz * dbz);
      const tFlight = clamp(dBall / 19.5, 0.22, 2.0);

      let attRate = 0;
      let defRate = 0;
      for (let i = 0; i < nPlayers; i++) {
        if (_gridEligible[i] === 0) continue;
        const rdx = wx - _gridCoastX[i];
        const rdz = wz - _gridCoastZ[i];
        const remDist = Math.sqrt(rdx * rdx + rdz * rdz);
        const dAccel = _gridDAccel[i];
        const tau =
          remDist <= dAccel
            ? _gridTReact[i] + Math.sqrt(remDist * _gridTwoOverAMax[i])
            : _gridTReact[i] + _gridTAccel[i] + (remDist - dAccel) * _gridInvVMax[i];
        if (tau - tFlight > 2.2) continue;

        const f = 1 / (1 + Math.exp(-LOGISTIC_K * (tFlight - tau)));
        let lambda = 4.3;
        if (_gridIsGk[i] === 1 && zInBox && Math.abs(wx - _gridOwnGoalX[i]) < PENALTY_BOX_DEPTH) {
          lambda = 12.9;
        }
        if (_gridIsHome[i] === 1) attRate += f * lambda;
        else defRate += f * lambda;
      }

      const total = attRate + defRate;
      const pHome = total < 1e-4 ? 0.5 : attRate / total;
      rt.ppcfHome[idx] = pHome;
      rt.ppcfAway[idx] = 1 - pHome;
      rt.xtHome[idx] = sampleXT(wx, wz, TeamSide.HOME);
      rt.xtAway[idx] = sampleXT(wx, wz, TeamSide.AWAY);
    }
  }
}

/** AC-001: Continuous Bilinear PPCF Sampler across the locked 12x8 grid */
export function sampleCachedPPCF(
  worldX: number,
  worldZ: number,
  team: TeamSide,
  rt: AIBrainRuntime
): number {
  const grid = team === TeamSide.HOME ? rt.ppcfHome : rt.ppcfAway;
  const u = (clamp(worldX, -PITCH_HALF_L, PITCH_HALF_L) + PITCH_HALF_L) / CELL_W - 0.5;
  const v = (clamp(worldZ, -PITCH_HALF_W, PITCH_HALF_W) + PITCH_HALF_W) / CELL_H - 0.5;

  const c0 = clamp(Math.floor(u), 0, XT_COLS - 2);
  const c1 = c0 + 1;
  const r0 = clamp(Math.floor(v), 0, XT_ROWS - 2);
  const r1 = r0 + 1;

  const tx = clamp(u - c0, 0, 1);
  const ty = clamp(v - r0, 0, 1);

  const q00 = grid[r0 * XT_COLS + c0];
  const q10 = grid[r0 * XT_COLS + c1];
  const q01 = grid[r1 * XT_COLS + c0];
  const q11 = grid[r1 * XT_COLS + c1];

  const top = q00 + (q10 - q00) * tx;
  const bot = q01 + (q11 - q01) * tx;
  return top + (bot - top) * ty;
}

export function computeExpectedGoalsAt(
  worldX: number,
  worldZ: number,
  shotPower: number,
  team: TeamSide,
  state: MatchEngineState
): number {
  const dir = getAttackDir(team);
  const goalX = dir * PITCH_HALF_L;
  const dx = goalX - worldX;
  const dist = Math.hypot(dx, worldZ);
  if (dist > 44) return 0.01;

  const vLx = goalX - worldX;
  const vLz = -GOAL_HALF_W - worldZ;
  const vRx = goalX - worldX;
  const vRz = GOAL_HALF_W - worldZ;
  const lenL = Math.hypot(vLx, vLz) || 1;
  const lenR = Math.hypot(vRx, vRz) || 1;
  const cosTheta = clamp((vLx * vRx + vLz * vRz) / (lenL * lenR), -1, 1);
  const theta = Math.acos(cosTheta);

  let ctx = (shotPower - 0.85) * 1.4;
  let oppGk: PlayerState | null = null;
  let blockers = 0;
  for (let i = 0; i < state.players.length; i++) {
    const opp = state.players[i];
    if (opp.team === team || Math.abs(opp.pos.z) > PITCH_HALF_W + 1.5) continue;
    if (opp.role === PlayerRole.GK) {
      oppGk = opp;
      continue;
    }
    const dOpp = Math.hypot(opp.pos.x - worldX, opp.pos.z - worldZ);
    if (dOpp < 4.0 && (opp.pos.x - worldX) * dir > 0) blockers++;
  }
  if (oppGk) {
    const gkCoverSpan = Math.max(3.2, GOAL_HALF_W * 0.62);
    const gkOffCenter = Math.abs(oppGk.pos.z - clamp(worldZ * 0.38, -gkCoverSpan, gkCoverSpan));
    ctx += clamp(gkOffCenter * 0.14, 0, 0.48);
  }
  ctx -= blockers * 0.38;

  const boxEdgeRef = Math.max(16.5, PENALTY_BOX_DEPTH * 0.88);
  const farDistPenalty =
    dist > boxEdgeRef
      ? (dist - boxEdgeRef) * 0.055 + Math.pow((dist - boxEdgeRef) / 10.0, 1.5) * 0.30
      : 0;
  const logit = -1.12 - 0.054 * dist - farDistPenalty + 1.38 * theta + ctx;
  return 1 / (1 + Math.exp(-logit));
}

export function computeExpectedGoals(shooter: PlayerState, state: MatchEngineState): number {
  return computeExpectedGoalsAt(shooter.pos.x, shooter.pos.z, shooter.shotPower, shooter.team, state);
}

export function computeNormalizedPacking(
  fromX: number,
  toX: number,
  team: TeamSide,
  players: PlayerState[]
): number {
  const dir = getAttackDir(team);
  const startAtt = fromX * dir;
  const endAtt = toX * dir;
  if (endAtt <= startAtt + 2.0) return 0;

  let count = 0;
  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (opp.team === team || opp.role === PlayerRole.GK || Math.abs(opp.pos.z) > PITCH_HALF_W + 1.5) {
      continue;
    }
    if (count < _oppXScratch.length) {
      _oppXScratch[count++] = opp.pos.x * dir;
    }
  }
  // Descending in-place insertion sort on up to 10 values (zero GC)
  for (let i = 1; i < count; i++) {
    const key = _oppXScratch[i];
    let j = i - 1;
    while (j >= 0 && _oppXScratch[j] < key) {
      _oppXScratch[j + 1] = _oppXScratch[j];
      j--;
    }
    _oppXScratch[j + 1] = key;
  }

  const fifthDeepestThreshold = count >= 5 ? _oppXScratch[4] : -Infinity;
  let packingPts = 0;
  for (let i = 0; i < count; i++) {
    const xAtt = _oppXScratch[i];
    if (xAtt > startAtt && xAtt < endAtt) {
      packingPts += xAtt >= fifthDeepestThreshold ? 2 : 1;
    }
  }
  return Math.min(1, packingPts / 10) * 0.06;
}

export function computeDynamicPassLeadPoint(
  passer: PlayerState,
  receiver: PlayerState,
  isThrough: boolean,
  _state: MatchEngineState,
  rt: AIBrainRuntime,
  out: Vec3
): Vec3 {
  const dir = getAttackDir(passer.team);
  const d = distXZ(passer.pos, receiver.pos);
  const tFlight = clamp(d / (isThrough ? 22.8 : 18.8), 0.18, 1.35);
  const leadScale = isThrough ? 0.90 : 0.36;
  const extraSpace =
    isThrough &&
    (receiver.tacticalIntent === TacticalIntent.RUN_THROUGH ||
      receiver.tacticalIntent === TacticalIntent.OVERLAP_RUN ||
      receiver.role === PlayerRole.ST ||
      receiver.role === PlayerRole.WG)
      ? 6.2
      : isThrough && receiver.vel.x * dir > 1.2
        ? 3.6
        : 0;

  let lx = receiver.pos.x + receiver.vel.x * (tFlight * leadScale) + dir * extraSpace;
  const lz = receiver.pos.z + receiver.vel.z * (tFlight * leadScale);

  const offsideLine = passer.team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
  const exempt =
    rt.activeSetPiece !== null &&
    rt.activeSetPiece.team === passer.team &&
    (rt.activeSetPiece.kind === 'CORNER' ||
      rt.activeSetPiece.kind === 'THROW_IN' ||
      rt.activeSetPiece.kind === 'GOAL_KICK');
  if (!exempt && !isThrough) {
    const safeCapAtt = Math.max(0, offsideLine * dir - 0.75);
    if (lx * dir > safeCapAtt && receiver.pos.x * dir <= safeCapAtt + 0.5) {
      lx = safeCapAtt * dir;
    }
  }

  out.x = clamp(lx, -PITCH_HALF_L + 2.2, PITCH_HALF_L - 2.2);
  out.y = BALL_RADIUS;
  out.z = clamp(lz, -PITCH_HALF_W + 2.0, PITCH_HALF_W - 2.0);
  return out;
}

/** 10Hz Zero-GC 2-Ply Bellman Continuation Solver (AC-001, HIGH-03) */
export function updateTwoPlyBellmanValues(
  team: TeamSide,
  state: MatchEngineState,
  rt: AIBrainRuntime
): void {
  const vals = team === TeamSide.HOME ? rt.bellmanValHome : rt.bellmanValAway;
  const nextMates = team === TeamSide.HOME ? rt.bestNextMateIdxHome : rt.bestNextMateIdxAway;
  vals.fill(0);
  nextMates.fill(-1);

  _teamMatesScratch.length = 0;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.team === team && p.role !== PlayerRole.GK && !isPlayerSentOff(state, p.id)) {
      _teamMatesScratch.push(p);
    }
  }

  const dir = getAttackDir(team);
  const oppGoalX = dir * PITCH_HALF_L;
  const offsideLine = team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
  const cfg = DIFFICULTY_CONFIGS[state.difficulty];

  // Hoist and sort opponent attacking-X positions once per Bellman solve (zero GC)
  let oppCount = 0;
  for (let i = 0; i < state.players.length; i++) {
    const opp = state.players[i];
    if (opp.team === team || opp.role === PlayerRole.GK || Math.abs(opp.pos.z) > PITCH_HALF_W + 1.5) {
      continue;
    }
    if (oppCount < _oppXScratch.length) {
      _oppXScratch[oppCount++] = opp.pos.x * dir;
    }
  }
  for (let i = 1; i < oppCount; i++) {
    const key = _oppXScratch[i];
    let k = i - 1;
    while (k >= 0 && _oppXScratch[k] < key) {
      _oppXScratch[k + 1] = _oppXScratch[k];
      k--;
    }
    _oppXScratch[k + 1] = key;
  }
  const fifthDeepestThreshold = oppCount >= 5 ? _oppXScratch[4] : -Infinity;

  for (let i = 0; i < _teamMatesScratch.length; i++) {
    const b = _teamMatesScratch[i];
    const bSlot = clamp(b.index, 0, 10);
    if (isPlayerOffside(b, offsideLine, rt)) {
      vals[bSlot] = 0;
      continue;
    }

    const bXT = sampleXT(b.pos.x, b.pos.z, team);
    const bPPCF = sampleCachedPPCF(b.pos.x, b.pos.z, team, rt);
    const distGoalB = Math.hypot(oppGoalX - b.pos.x, b.pos.z);

    let bestV = bXT * bPPCF;
    let bestCIdx = -1;
    if (distGoalB <= cfg.aiShootRange + 3.5 && Math.abs(b.pos.z) < 22.0) {
      const shotVal = computeExpectedGoalsAt(b.pos.x, b.pos.z, b.shotPower, team, state) * 0.92;
      if (shotVal > bestV) {
        bestV = shotVal;
        bestCIdx = -1;
      }
    }

    const carryX = clamp(b.pos.x + dir * 5.2, -PITCH_HALF_L + 3, PITCH_HALF_L - 3);
    const carryZ = clamp(b.pos.z * 0.88, -PITCH_HALF_W + 3, PITCH_HALF_W - 3);
    const carryVal = sampleXT(carryX, carryZ, team) * sampleCachedPPCF(carryX, carryZ, team, rt) * 1.05;
    if (carryVal > bestV) {
      bestV = carryVal;
      bestCIdx = -1;
    }

    const bStartAtt = b.pos.x * dir;
    for (let j = 0; j < _teamMatesScratch.length; j++) {
      if (i === j) continue;
      const c = _teamMatesScratch[j];
      if (isPlayerOffside(c, offsideLine, rt)) continue;
      const dBC = distXZ(b.pos, c.pos);
      if (dBC < 4.5 || dBC > 48.0) continue;

      computeDynamicPassLeadPoint(b, c, false, state, rt, _leadScratchA);
      const pCompBC = sampleCachedPPCF(_leadScratchA.x, _leadScratchA.z, team, rt);
      if (pCompBC < 0.44) continue;

      const { penalty } = evaluatePassLaneBlockPenalty(b.pos, _leadScratchA, team, state.players);
      const distDecay = dBC > 24.0 ? clamp(1.0 - (dBC - 24.0) * 0.018, 0.52, 1.0) : 1.0;
      const effBC = pCompBC * distDecay * clamp(1 - penalty * 0.13, 0.18, 1.0);
      const cXT = sampleXT(_leadScratchA.x, _leadScratchA.z, team);
      const cEndAtt = _leadScratchA.x * dir;
      let packBC = 0;
      if (cEndAtt > bStartAtt + 0.5) {
        let packingPts = 0;
        for (let m = 0; m < oppCount; m++) {
          const xAtt = _oppXScratch[m];
          if (xAtt > bStartAtt && xAtt < cEndAtt) {
            packingPts += xAtt >= fifthDeepestThreshold ? 2 : 1;
          }
        }
        packBC = Math.min(1, packingPts / 10) * 0.06;
      }
      const runBonus =
        c.tacticalIntent === TacticalIntent.RUN_THROUGH ||
        c.tacticalIntent === TacticalIntent.OVERLAP_RUN
          ? 0.045
          : 0;
      const nextVal = effBC * (cXT * 1.18 + packBC * 1.35 + runBonus);
      if (nextVal > bestV) {
        bestV = nextVal;
        bestCIdx = clamp(c.index, 0, 10);
      }
    }

    vals[bSlot] = clamp(bestV, 0, 0.95);
    nextMates[bSlot] = bestCIdx;
  }
}

export function getBellmanGamma(difficulty: DifficultyLevel): number {
  if (difficulty === DifficultyLevel.WORLD_CLASS) return 0.68;
  if (difficulty === DifficultyLevel.SEMI_PRO) return 0.52;
  return 0.36;
}

/** Fernandez-Bornn Space Generation Gain (SGG) for decoy defender-dragging runs */
export function computeSpaceGenerationGain(
  runner: PlayerState,
  candX: number,
  candZ: number,
  carrier: PlayerState | null,
  state: MatchEngineState,
  rt: AIBrainRuntime
): number {
  if (!carrier) return 0;
  let nearestDef: PlayerState | null = null;
  let minDefD = 6.5;
  for (let i = 0; i < state.players.length; i++) {
    const opp = state.players[i];
    if (opp.team === runner.team || opp.role === PlayerRole.GK || Math.abs(opp.pos.z) > PITCH_HALF_W + 1.5) {
      continue;
    }
    const d = distXZ(runner.pos, opp.pos);
    if (d < minDefD) {
      minDefD = d;
      nearestDef = opp;
    }
  }
  if (!nearestDef) return 0;

  const dir = getAttackDir(runner.team);
  const pocketX = clamp(carrier.pos.x + dir * 10.5, -PITCH_HALF_L + 8, PITCH_HALF_L - 8);
  const pocketZ = clamp(carrier.pos.z * 0.45, -10, 10);
  const curDefDistToPocket = Math.hypot(nearestDef.pos.x - pocketX, nearestDef.pos.z - pocketZ);
  const candDistToPocket = Math.hypot(candX - pocketX, candZ - pocketZ);
  const pullDelta = candDistToPocket - curDefDistToPocket;
  if (pullDelta <= 1.2) return 0;

  const pocketXT = sampleXT(pocketX, pocketZ, runner.team);
  const pocketPPCF = sampleCachedPPCF(pocketX, pocketZ, runner.team, rt);
  const contestNeed = clamp(1.0 - Math.abs(pocketPPCF - 0.5) * 2.0, 0.2, 1.0);
  return clamp((pullDelta / 12.0) * pocketXT * contestNeed * 2.4, 0, 0.14);
}

export const ZONE_LANES = 5; // 0=Left Wing, 1=Left Half-Space, 2=Central, 3=Right Half-Space, 4=Right Wing
export const ZONE_STRATA = 4; // 0=Build Base, 1=Progression Mid, 2=Zone-14 Pockets, 3=Box Line
const LANE_BOUNDS_Z: readonly number[] = [
  -PITCH_HALF_W,
  -PITCH_HALF_W * 0.6,
  -PITCH_HALF_W * 0.2,
  PITCH_HALF_W * 0.2,
  PITCH_HALF_W * 0.6,
  PITCH_HALF_W,
];
const STRATUM_BOUNDS_X: readonly number[] = [
  -PITCH_HALF_L,
  -PITCH_HALF_L / 3,
  PITCH_HALF_L / 6,
  PITCH_HALF_L * 0.6,
  PITCH_HALF_L,
];

export function computeZone20(
  worldX: number,
  worldZ: number,
  team: TeamSide
): { zoneId: number; lane: number; stratum: number } {
  const dir = getAttackDir(team);
  const attX = clamp(worldX * dir, -PITCH_HALF_L, PITCH_HALF_L);
  const attZ = clamp(worldZ * dir, -PITCH_HALF_W, PITCH_HALF_W);
  let lane = 4;
  for (let l = 0; l < ZONE_LANES; l++) {
    if (attZ < LANE_BOUNDS_Z[l + 1]) {
      lane = l;
      break;
    }
  }
  let stratum = 3;
  for (let s = 0; s < ZONE_STRATA; s++) {
    if (attX < STRATUM_BOUNDS_X[s + 1]) {
      stratum = s;
      break;
    }
  }
  return { zoneId: stratum * ZONE_LANES + lane, lane, stratum };
}

export function zoneCenterWorld(zoneId: number, team: TeamSide, out: Vec3): Vec3 {
  const clamped = clamp(zoneId | 0, 0, 19);
  const stratum = Math.floor(clamped / ZONE_LANES);
  const lane = clamped % ZONE_LANES;
  const dir = getAttackDir(team);
  const midAttX = 0.5 * (STRATUM_BOUNDS_X[stratum] + STRATUM_BOUNDS_X[stratum + 1]);
  const midAttZ = 0.5 * (LANE_BOUNDS_Z[lane] + LANE_BOUNDS_Z[lane + 1]);
  out.x = midAttX * dir;
  out.y = 0;
  out.z = midAttZ * dir;
  return out;
}

export function isDefenderBallWatching(
  defender: PlayerState,
  ballPos: Vec3
): boolean {
  const dx = ballPos.x - defender.pos.x;
  const dz = ballPos.z - defender.pos.z;
  if (dx * dx + dz * dz < 0.25) return true;
  const ballYaw = Math.atan2(dz, dx);
  const gazeYaw = wrapAngle(defender.pelvisYaw + defender.torsoYaw + defender.headYaw);
  return Math.abs(wrapAngle(ballYaw - gazeYaw)) < 0.6632; // < 38 deg
}

export function computeHalfTurnPelvisYaw(
  p: PlayerState,
  ballPos: Vec3
): number {
  const dir = getAttackDir(p.team);
  const oppGoalX = dir * PITCH_HALF_L;
  const angleToBall = Math.atan2(ballPos.z - p.pos.z, ballPos.x - p.pos.x);
  const angleToGoal = Math.atan2(-p.pos.z * 0.45, oppGoalX - p.pos.x);
  const bx = Math.cos(angleToBall);
  const bz = Math.sin(angleToBall);
  const gx = Math.cos(angleToGoal);
  const gz = Math.sin(angleToGoal);
  // Turn Upgrade #5: Continuous open-interior orthogonal bias prevents 180-deg opposition singularity with zero branch jumps
  const openSign = p.pos.z >= 0 ? -1 : 1;
  const perpX = -bz * openSign;
  const perpZ = bx * openSign;
  const ux = bx * 1.28 + gx * 0.88 + perpX * 0.34;
  const uz = bz * 1.28 + gz * 0.88 + perpZ * 0.34;
  return Math.atan2(uz, ux);
}
