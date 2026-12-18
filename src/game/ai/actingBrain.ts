import { computeDragCoefficient } from '../ballPhysics6DOF';
import {
  CAPSULES_PER_PLAYER,
  CapsulePartType,
  RECEIVER_TRAP_MAX_SPEED,
  TOTAL_ATHLETE_CAPSULES,
  getOrCreateCollisionRuntime,
} from '../collisionTypes';
import {
  BALL_RADIUS,
  GOAL_HALF_W,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PLAYER_JUMP_GRAVITY,
  TURF_SURFACE_PROFILES,
} from '../constants';
import { clamp, distXZ, getAttackDir } from '../physics';
import { Mulberry32 } from '../prng';
import { isPlayerSentOff } from '../refereeFSM';
import { ReplayRingBuffer } from '../replayBuffer';
import { readLiveSkillsZeroGC } from '../skills';
import {
  MatchEngineState,
  MatchPhase,
  PlayerRole,
  PlayerState,
  TeamSide,
  TurfSurfacePreset,
} from '../types';
import { evaluateStructuralPassTIVZeroGC } from './creativeSynthesis';
import {
  OpportunityCellSample,
  computeBiomechanicalCellInterceptZeroGC,
  estimateBallFlightAndTrapSecZeroGC,
  sampleOpportunity532ZeroGC,
} from './opportunitySensing';
import { computeExpectedGoals, isPlayerOffside } from './spatial';
import {
  AIBrainRuntime,
  ARCHETYPE_ORDER_LIST,
  AttackingBrainArchetype,
  OPP_TOP_K,
  getGlobalSlot,
  getOrCreateRuntime,
} from './types';

// ============================================================================
// PILLAR 3: PHYSICS-AWARE 2-PLY TACTICAL ACTING & REPLAY ATTRIBUTION (v6.0)
// ============================================================================

export enum CommitmentLeaseTier {
  NONE = 0,
  THIRD_MAN = 1,
  ONE_TWO_RUNNER = 2,
  REBOUND_CRASH = 3,
  RUSH_WAVE = 4,
  ROTATION_DOUBLE_MOVE = 5,
  CREATIVE_POSITIONAL = 6,
}

export enum RolloutActionKind {
  DRIVEN_PASS = 0,
  THROUGH_BALL = 1,
  LOB_SWITCH = 2,
  EXPLOSIVE_CARRY = 3,
  FINESSE_OR_POWER_SHOT = 4,
}

export interface CapsulePassCorridorResult {
  clearProbability: number;
  closestCapsuleMarginM: number;
  blockedByOpponentSlot: number;
  trapSafeArrivalSpeedMps: number;
}

export interface TwoPlyBestActionResult {
  count: number;
  bestIdx: number;
  bestAction: RolloutActionKind;
  bestTargetSlot: number;
  bestScore: number;
  bestPowerNorm: number;
  bestAimX: number;
  bestAimZ: number;
  strideSynced: boolean;
}

export interface CommitmentLeaseReadout {
  active: boolean;
  tier: CommitmentLeaseTier;
  ttl: number;
  targetX: number;
  targetZ: number;
}

const _corridorScratch: CapsulePassCorridorResult = {
  clearProbability: 1.0,
  closestCapsuleMarginM: 5.0,
  blockedByOpponentSlot: -1,
  trapSafeArrivalSpeedMps: 14.0,
};

const _twoPlyBestScratch: TwoPlyBestActionResult = {
  count: 0,
  bestIdx: -1,
  bestAction: RolloutActionKind.DRIVEN_PASS,
  bestTargetSlot: -1,
  bestScore: -999,
  bestPowerNorm: 0.5,
  bestAimX: 0,
  bestAimZ: 0,
  strideSynced: false,
};

const _leaseReadScratch: CommitmentLeaseReadout = {
  active: false,
  tier: CommitmentLeaseTier.NONE,
  ttl: 0,
  targetX: 0,
  targetZ: 0,
};

const _oppSampleActA: OpportunityCellSample = { ppcf: 0.5, epv: 0, obso: 0, deltaEpv: 0 };
const _oppSampleActB: OpportunityCellSample = { ppcf: 0.5, epv: 0, obso: 0, deltaEpv: 0 };

// Pre-allocated candidate screening buffers for K <= 6 2-ply micro-rollout (Zero-GC)
const _candKind = new Uint8Array(12);
const _candSlot = new Int8Array(12);
const _candAimX = new Float32Array(12);
const _candAimZ = new Float32Array(12);
const _candScreenScore = new Float32Array(12);
const _candOrder = new Int32Array(12);

// Pre-allocated CAR Shapley buffers (Zero-GC offline attribution)
const _carPerm = new Int32Array(11);
const _carCoalitionCredit = new Float32Array(22);
const _carPrevEpv = new Float32Array(2);
const _carRng = new Mulberry32(0x60c0ffee);

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/**
 * 1. Stride-Phase Synchronization (couples to v4.0 touchPhysics.ts sin(stridePhase) zero-crossings).
 * Returns true when the athlete's planted/swinging foot passes near the natural ball-strike phase,
 * avoiding mid-flight awkward stride reaches unless emergency defensive pressure overrides it.
 */
export function isNearStrideTouchWindowZeroGC(carrier: PlayerState, tolerance = 0.42): boolean {
  const spd = Math.hypot(carrier.vel.x, carrier.vel.z);
  if (spd < 1.15) return true; // Stationary/coiled split-step athletes strike immediately
  return Math.abs(Math.sin(carrier.stridePhase)) <= tolerance;
}

export function computeStrideTouchSyncGainZeroGC(
  carrier: PlayerState,
  closestDefDist: number
): number {
  const sinMag = Math.abs(Math.sin(carrier.stridePhase));
  const spd = Math.hypot(carrier.vel.x, carrier.vel.z);
  if (spd < 1.15) return 0.08;
  // Under tight pressure (< 2.2m), release urgency dampens stride-wait penalty
  const pressureScale = clamp((closestDefDist - 1.6) / 2.8, 0.25, 1.0);
  const alignment = 1.0 - clamp(sinMag / 0.85, 0, 1);
  return (alignment * 0.14 - (1.0 - alignment) * 0.05) * pressureScale;
}

/**
 * 2. Aerial Hurdle Jump over Sliding Tacklers (v5.0 110-Capsule Clearance Coupling).
 * Sliding tacklers in athleteCapsules.ts occupy y <= 0.55m (max capsule top ~0.52m).
 * Launching with jumpHeight >= 0.70m raises lower-leg capsule bottom (py + 0.01m) >= 0.65m,
 * cleanly clearing the slide tackle in 3D capsule CCD while preserving forward momentum.
 */
export function maybeTriggerSlideHurdleJumpZeroGC(
  runner: PlayerState,
  state: MatchEngineState
): boolean {
  if (runner.role === PlayerRole.GK) return false;
  if (runner.pos.y > 0.04 || runner.jumpVelY > 0.1 || runner.slideTimer > 0) return false;
  if (runner.stumbleTimer > 0 || isPlayerSentOff(state, runner.id)) return false;

  const rVx = runner.vel.x;
  const rVz = runner.vel.z;
  const rSpd = Math.hypot(rVx, rVz);
  if (rSpd < 1.8) return false;

  const colRt = getOrCreateCollisionRuntime(state);
  const capsules = colRt.capsules;
  const { players } = state;

  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (opp.team === runner.team || opp.slideTimer <= 0.05) continue;
    if (isPlayerSentOff(state, opp.id)) continue;

    // Verify opponent's active 5-capsule vertical ceiling is in low slide profile (<= 0.55m)
    const base = i * CAPSULES_PER_PLAYER;
    let oppMaxY = 0;
    for (let c = 0; c < CAPSULES_PER_PLAYER; c++) {
      const ci = base + c;
      if (!capsules.active[ci]) continue;
      const topY = Math.max(capsules.ay[ci], capsules.by[ci]) + capsules.radius[ci];
      if (topY > oppMaxY) oppMaxY = topY;
    }
    if (oppMaxY > 0.56 && opp.pos.y > 0.05) continue;

    // Relative closing kinematics in XZ plane — only hurdle imminent direct-path slide tackles!
    const relPx = opp.pos.x - runner.pos.x;
    const relPz = opp.pos.z - runner.pos.z;
    const dist = Math.hypot(relPx, relPz);
    if (dist > 1.85 || dist < 0.35) continue;

    const relVx = rVx - opp.vel.x;
    const relVz = rVz - opp.vel.z;
    const relSpdSq = relVx * relVx + relVz * relVz;
    if (relSpdSq < 6.0) continue;

    const tClosest = (relPx * relVx + relPz * relVz) / relSpdSq;
    if (tClosest < 0.04 || tClosest > 0.22) continue;

    const missX = relPx - relVx * tClosest;
    const missZ = relPz - relVz * tClosest;
    const missDist = Math.hypot(missX, missZ);

    if (missDist <= 0.48) {
      // Required peak height >= 0.70m guarantees lower-leg capsule bottom (py + 0.01) >= 0.65m
      const targetPeakHeightM = 0.72;
      const hurdleVelY = Math.sqrt(2.0 * PLAYER_JUMP_GRAVITY * targetPeakHeightM);
      runner.jumpVelY = Math.max(runner.jumpVelY, hurdleVelY);
      return true;
    }
  }
  return false;
}

/**
 * 3. 110-Capsule 3D Pass Corridor & v5.0 <22.5 m/s First-Touch Trap Ceiling Evaluator.
 * Sweeps the proposed ball flight ray across all opposing articulated athlete capsules
 * and guarantees arrival speed at receiver stays strictly below RECEIVER_TRAP_MAX_SPEED (22.5 m/s).
 */
export function calibrateTrapSafePassPowerZeroGC(
  distM: number,
  requestedLaunchSpeedMps: number,
  isLobbed: boolean
): number {
  const safeCeilingArrival = RECEIVER_TRAP_MAX_SPEED - 1.35; // 21.15 m/s clean trap margin (< 22.5 m/s)
  const cd = computeDragCoefficient(Math.max(8.0, requestedLaunchSpeedMps));
  // Aerodynamic exponential velocity decay v(d) ~= v0 * exp(-k_drag * d)
  const kDrag = 0.0115 * (cd / 0.25) * (isLobbed ? 0.92 : 1.08);
  const decayFactor = Math.exp(-kDrag * clamp(distM, 1.0, 68.0));
  const predictedArrival = requestedLaunchSpeedMps * decayFactor;

  if (predictedArrival <= safeCeilingArrival) {
    return requestedLaunchSpeedMps;
  }
  return safeCeilingArrival / Math.max(0.35, decayFactor);
}

export function evaluate110CapsulePassCorridorZeroGC(
  state: MatchEngineState,
  passer: PlayerState,
  targetX: number,
  targetZ: number,
  launchSpeedMps: number,
  isLobbed: boolean,
  out: CapsulePassCorridorResult = _corridorScratch
): CapsulePassCorridorResult {
  const ox = passer.pos.x;
  const oz = passer.pos.z;
  const dx = targetX - ox;
  const dz = targetZ - oz;
  const segLen = Math.hypot(dx, dz);

  out.clearProbability = 1.0;
  out.closestCapsuleMarginM = 5.0;
  out.blockedByOpponentSlot = -1;

  const safeLaunch = calibrateTrapSafePassPowerZeroGC(segLen, launchSpeedMps, isLobbed);
  const cd = computeDragCoefficient(Math.max(8.0, safeLaunch));
  const kDrag = 0.0115 * (cd / 0.25) * (isLobbed ? 0.92 : 1.08);
  out.trapSafeArrivalSpeedMps = Math.min(
    RECEIVER_TRAP_MAX_SPEED - 0.5,
    safeLaunch * Math.exp(-kDrag * Math.max(1.0, segLen))
  );

  if (segLen < 0.8) return out;

  const invLenSq = 1.0 / (segLen * segLen);
  const colRt = getOrCreateCollisionRuntime(state);
  const caps = colRt.capsules;
  const { players } = state;
  const peakArcY = isLobbed ? clamp(segLen * 0.13, 1.45, 4.4) : 0.16;

  let clearProb = 1.0;
  let minMargin = 5.0;
  let blockerSlot = -1;

  const maxCaps = Math.min(TOTAL_ATHLETE_CAPSULES, players.length * CAPSULES_PER_PLAYER);
  for (let ci = 0; ci < maxCaps; ci++) {
    if (!caps.active[ci]) continue;
    const pIdx = caps.playerIndex[ci];
    const opp = players[pIdx];
    if (!opp || opp.team === passer.team || isPlayerSentOff(state, opp.id)) continue;

    // Midpoint of capsule i
    const cx = (caps.ax[ci] + caps.bx[ci]) * 0.5;
    const cz = (caps.az[ci] + caps.bz[ci]) * 0.5;

    const t = ((cx - ox) * dx + (cz - oz) * dz) * invLenSq;
    if (t <= 0.04 || t >= 0.97) continue;

    // Flight time to fraction t and lead capsule by opponent velocity
    const tFlightAtT = (segLen * t) / Math.max(7.5, safeLaunch * 0.86);
    const predCx = cx + caps.vx[ci] * Math.min(0.45, tFlightAtT * 0.65);
    const predCz = cz + caps.vz[ci] * Math.min(0.45, tFlightAtT * 0.65);

    const rayX = ox + dx * t;
    const rayZ = oz + dz * t;
    const rayY = BALL_RADIUS + 4.0 * peakArcY * t * (1.0 - t);

    const capMinY = Math.min(caps.ay[ci], caps.by[ci]) - caps.radius[ci];
    const capMaxY = Math.max(caps.ay[ci], caps.by[ci]) + caps.radius[ci];

    // Check 3D vertical clearance over/under articulated capsule
    let vertGap = 0;
    if (rayY > capMaxY) vertGap = rayY - capMaxY;
    else if (rayY < capMinY) vertGap = capMinY - rayY;

    if (vertGap > BALL_RADIUS + 0.14) continue;

    const horizDist = Math.hypot(predCx - rayX, predCz - rayZ);
    const reachAllowance =
      caps.partType[ci] === CapsulePartType.ARM_GLOVE && opp.role !== PlayerRole.GK
        ? 0.0 // Outfielders do not legally block passes with hands (Law 12)
        : Math.min(0.85, tFlightAtT * 1.65);
    const effectiveRadius = caps.radius[ci] + BALL_RADIUS + reachAllowance;
    const margin = horizDist - effectiveRadius;

    if (margin < minMargin) {
      minMargin = margin;
      if (margin < 0.25) {
        blockerSlot = getGlobalSlot(opp);
      }
    }

    if (margin < 0.55) {
      const hitRisk = clamp((0.55 - margin) / 0.95, 0, 0.88);
      clearProb *= 1.0 - hitRisk * (vertGap > 0.02 ? 0.5 : 1.0);
    }
  }

  out.clearProbability = clamp(clearProb, 0.02, 1.0);
  out.closestCapsuleMarginM = minMargin;
  out.blockedByOpponentSlot = blockerSlot;
  return out;
}

/**
 * 4. Abortable Commitment Leases across the 6-Tier Off-Ball Precedence Hierarchy:
 *    1: thirdMan > 2: oneTwoRunners > 3: reboundCrash > 4: rushWave > 5: rotationPool/doubleMove > 6: creativeOffBall/positional
 */
export function tryAcquireCommitmentLeaseZeroGC(
  rt: AIBrainRuntime,
  slot: number,
  tier: CommitmentLeaseTier,
  targetX: number,
  targetZ: number,
  ttlSec: number,
  currentDeltaEpv: number
): boolean {
  if (slot < 0 || slot >= 22 || tier === CommitmentLeaseTier.NONE) return false;
  const opp = rt.opportunity;
  const curTier = opp.leaseTier22[slot] as CommitmentLeaseTier;
  const curTtl = opp.leaseTtl22[slot];

  // Higher precedence = strictly numerically smaller non-zero tier enum (1 beats 2 .. beats 6)
  if (curTier !== CommitmentLeaseTier.NONE && curTtl > 0.02 && curTier < tier) {
    return false;
  }

  opp.leaseTier22[slot] = tier;
  opp.leaseTtl22[slot] = clamp(ttlSec, 0.18, 2.4);
  opp.leaseTargetXZ22[slot * 2] = clamp(targetX, -PITCH_HALF_L + 1.2, PITCH_HALF_L - 1.2);
  opp.leaseTargetXZ22[slot * 2 + 1] = clamp(targetZ, -PITCH_HALF_W + 1.2, PITCH_HALF_W - 1.2);
  opp.leaseBaseEpv22[slot] = currentDeltaEpv;
  return true;
}

export function stepCommitmentLeasesZeroGC(
  state: MatchEngineState,
  rt: AIBrainRuntime,
  possessionTeam: TeamSide,
  dt: number
): void {
  const opp = rt.opportunity;
  const { players } = state;

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    const slot = getGlobalSlot(p);
    if (slot < 0) continue;

    const tier = opp.leaseTier22[slot] as CommitmentLeaseTier;
    if (tier === CommitmentLeaseTier.NONE || opp.leaseTtl22[slot] <= 0) {
      opp.leaseTier22[slot] = CommitmentLeaseTier.NONE;
      opp.leaseTtl22[slot] = 0;
      continue;
    }

    opp.leaseTtl22[slot] = Math.max(0, opp.leaseTtl22[slot] - dt);

    // Abort triggers:
    // (a) Team lost possession (unless Tier 3 ReboundCrash while shot is still loose)
    const teamHasBall = p.team === possessionTeam;
    if (!teamHasBall && !(tier === CommitmentLeaseTier.REBOUND_CRASH && !state.ball.ownerId)) {
      opp.leaseTier22[slot] = CommitmentLeaseTier.NONE;
      opp.leaseTtl22[slot] = 0;
      continue;
    }

    // (b) IFAB Law 11 Offside abort guard for progressive forward runs
    const dir = getAttackDir(p.team);
    const offsideLineX = p.team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
    const tx = opp.leaseTargetXZ22[slot * 2];
    const tz = opp.leaseTargetXZ22[slot * 2 + 1];

    if (isPlayerOffside(p, offsideLineX, rt) && tx * dir > p.pos.x * dir) {
      opp.leaseTier22[slot] = CommitmentLeaseTier.NONE;
      opp.leaseTtl22[slot] = 0;
      continue;
    }

    // Clamp leased target strictly onside if defensive line stepped up mid-lease
    const maxOnsideProj = Math.max(2.0, offsideLineX * dir - 0.72);
    if (tx * dir > maxOnsideProj) {
      opp.leaseTargetXZ22[slot * 2] = maxOnsideProj * dir;
    }

    // (c) Opportunity collapse abort: target cell Delta-EPV plunged > 0.16 below entry value
    const sample = sampleOpportunity532ZeroGC(
      opp.leaseTargetXZ22[slot * 2],
      tz,
      p.team,
      opp,
      _oppSampleActA
    );
    const baseEpv = opp.leaseBaseEpv22[slot];
    const reached = distXZ(p.pos, { x: opp.leaseTargetXZ22[slot * 2], y: 0, z: tz }) < 1.15;

    if (
      opp.leaseTtl22[slot] <= 0 ||
      reached ||
      p.stamina < 0.14 ||
      sample.deltaEpv < baseEpv - 0.16
    ) {
      opp.leaseTier22[slot] = CommitmentLeaseTier.NONE;
      opp.leaseTtl22[slot] = 0;
    }
  }
}

export function readActiveCommitmentLeaseZeroGC(
  rt: AIBrainRuntime,
  slot: number,
  maxAllowedTier: CommitmentLeaseTier = CommitmentLeaseTier.CREATIVE_POSITIONAL,
  out: CommitmentLeaseReadout = _leaseReadScratch
): CommitmentLeaseReadout {
  if (slot < 0 || slot >= 22) {
    out.active = false;
    out.tier = CommitmentLeaseTier.NONE;
    out.ttl = 0;
    return out;
  }
  const opp = rt.opportunity;
  const tier = opp.leaseTier22[slot] as CommitmentLeaseTier;
  const ttl = opp.leaseTtl22[slot];
  if (tier === CommitmentLeaseTier.NONE || ttl <= 0 || tier > maxAllowedTier) {
    out.active = false;
    out.tier = CommitmentLeaseTier.NONE;
    out.ttl = 0;
    return out;
  }
  out.active = true;
  out.tier = tier;
  out.ttl = ttl;
  out.targetX = opp.leaseTargetXZ22[slot * 2];
  out.targetZ = opp.leaseTargetXZ22[slot * 2 + 1];
  return out;
}

/**
 * 5. 2-Ply Level-k / Stackelberg Micro-Rollout Evaluator (K <= 6 under Lagrangian Compute Budget).
 * Ply 1: Carrier executes candidate action a_k (pass, through-ball, switch, carry, or shot);
 *        Level-1 opponents execute minimum-time biomechanical interception best response.
 * Ply 2: Receiver (or carrier after carry) executes optimal continuation (shot xG+, 1-touch layoff, or burst drive)
 *        accounting for v4.0 computeFirstTouchRecoilZeroGC trap duration and CAR learned priors.
 */
export function evaluate2PlyTacticalActingZeroGC(
  carrier: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  closestDefDist: number,
  frameStartMs = nowMs(),
  out: TwoPlyBestActionResult = _twoPlyBestScratch
): TwoPlyBestActionResult {
  const oppBuf = rt.opportunity;
  const teamIdx = carrier.team === TeamSide.HOME ? 0 : 1;
  const dir = getAttackDir(carrier.team);
  const oppGoalX = dir * PITCH_HALF_L;
  const offsideLineX = carrier.team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
  const carrierSlot = getGlobalSlot(carrier);
  const tivPrior = oppBuf.carTivPrior[teamIdx] || 1.0;
  const epvPrior = oppBuf.carEpvPrior[teamIdx] || 1.0;

  // Lagrangian dynamic K budget guard: K <= 6 normally, scales down to 3 if tick already > 0.50ms
  const elapsedMs = nowMs() - frameStartMs;
  const maxK = elapsedMs > 0.62 ? 2 : elapsedMs > 0.45 ? 4 : OPP_TOP_K;

  let candCount = 0;

  // Candidate A: Finishing Shot (if within 31.5m of opponent goal)
  const distGoal = Math.hypot(oppGoalX - carrier.pos.x, carrier.pos.z);
  if (distGoal < 31.5 && candCount < 12) {
    const xg = computeExpectedGoals(carrier, state);
    if (xg >= 0.035) {
      const aimZ = clamp(
        (carrier.pos.z > 0 ? -1 : 1) * (GOAL_HALF_W - 0.85),
        -(GOAL_HALF_W - 0.65),
        GOAL_HALF_W - 0.65
      );
      _candKind[candCount] = RolloutActionKind.FINESSE_OR_POWER_SHOT;
      _candSlot[candCount] = carrierSlot;
      _candAimX[candCount] = oppGoalX;
      _candAimZ[candCount] = aimZ;
      _candScreenScore[candCount] = xg * 2.35 + (distGoal < 19.5 ? 0.42 : 0.0);
      candCount++;
    }
  }

  // Candidate B: Explosive Open-Space Carry (4.5m ahead along clearest progressive lane)
  if (candCount < 12) {
    const carryX = clamp(carrier.pos.x + dir * 5.2, -PITCH_HALF_L + 2.5, PITCH_HALF_L - 2.5);
    const carryZ = clamp(carrier.pos.z * 0.92, -PITCH_HALF_W + 2.5, PITCH_HALF_W - 2.5);
    const carrySample = sampleOpportunity532ZeroGC(
      carryX,
      carryZ,
      carrier.team,
      oppBuf,
      _oppSampleActA
    );
    _candKind[candCount] = RolloutActionKind.EXPLOSIVE_CARRY;
    _candSlot[candCount] = carrierSlot;
    _candAimX[candCount] = carryX;
    _candAimZ[candCount] = carryZ;
    // Respect AC-004 shot-zone priority inside 20.5m so open-space carry never suppresses clear shots
    const shotZoneTaper = clamp((distGoal - 18.5) / 5.5, 0.0, 1.0);
    _candScreenScore[candCount] =
      (carrySample.deltaEpv * epvPrior + clamp((closestDefDist - 3.2) * 0.08, -0.1, 0.28)) *
      shotZoneTaper;
    candCount++;
  }

  // Candidates C..L: Teammate Passes / Through-Balls / Switches ranked by Pillar 1+2 (Delta-EPV + TIV)
  const { players } = state;
  for (let i = 0; i < players.length && candCount < 12; i++) {
    const mate = players[i];
    if (mate.team !== carrier.team || mate.id === carrier.id) continue;
    if (isPlayerSentOff(state, mate.id)) continue;
    if (isPlayerOffside(mate, offsideLineX, rt)) continue;

    const d = distXZ(carrier.pos, mate.pos);
    if (d < 3.2 || d > 61.0) continue;

    const mSlot = getGlobalSlot(mate);
    if (mSlot < 0) continue;

    // Decide driven feet pass vs progressive through-ball vs wide switch
    const mateFwdSpd = mate.vel.x * dir;
    const isThrough =
      mate.role !== PlayerRole.GK &&
      mate.role !== PlayerRole.CB &&
      (mateFwdSpd > 1.8 || mate.pos.x * dir > offsideLineX * dir - 5.5) &&
      mate.pos.x * dir > -6.0;
    const isSwitch = d > 22.0 && Math.abs(mate.pos.z - carrier.pos.z) > 19.5;

    let aimX = mate.pos.x + mate.vel.x * 0.38;
    let aimZ = mate.pos.z + mate.vel.z * 0.38;
    let kind = RolloutActionKind.DRIVEN_PASS;

    if (isSwitch) {
      kind = RolloutActionKind.LOB_SWITCH;
      aimX = clamp(mate.pos.x + dir * 3.2 + mate.vel.x * 0.48, -PITCH_HALF_L + 3, PITCH_HALF_L - 3);
      aimZ = clamp(mate.pos.z + mate.vel.z * 0.42, -PITCH_HALF_W + 2.5, PITCH_HALF_W - 2.5);
    } else if (isThrough) {
      kind = RolloutActionKind.THROUGH_BALL;
      const leadX = mate.pos.x + dir * 6.2 + mate.vel.x * 0.64;
      const maxOnsideX = Math.max(mate.pos.x * dir, offsideLineX * dir - 0.55);
      aimX = clamp(Math.min(leadX * dir, maxOnsideX + 4.4) * dir, -PITCH_HALF_L + 3, PITCH_HALF_L - 2.5);
      aimZ = clamp(mate.pos.z * 0.92 + mate.vel.z * 0.48, -PITCH_HALF_W + 2.5, PITCH_HALF_W - 2.5);
    }

    const val = evaluateStructuralPassTIVZeroGC(carrier, mate, aimX, aimZ, state, rt);
    const cellSample = sampleOpportunity532ZeroGC(aimX, aimZ, carrier.team, oppBuf, _oppSampleActA);

    _candKind[candCount] = kind;
    _candSlot[candCount] = mSlot;
    _candAimX[candCount] = aimX;
    _candAimZ[candCount] = aimZ;
    _candScreenScore[candCount] =
      cellSample.deltaEpv * epvPrior +
      val.totalCreativeBonus * tivPrior +
      (oppBuf.carPlayerCredit22[mSlot] || 0) * 0.15;
    candCount++;
  }

  // Insertion-sort candidate indices descending by Stage-1 screen score, keep Top-K (K <= 6)
  for (let i = 0; i < candCount; i++) _candOrder[i] = i;
  for (let i = 1; i < candCount; i++) {
    const key = _candOrder[i];
    const keyVal = _candScreenScore[key];
    let j = i - 1;
    while (j >= 0 && _candScreenScore[_candOrder[j]] < keyVal) {
      _candOrder[j + 1] = _candOrder[j];
      j--;
    }
    _candOrder[j + 1] = key;
  }

  const evalK = Math.min(maxK, candCount);
  const strideBonus = computeStrideTouchSyncGainZeroGC(carrier, closestDefDist);
  const strideSynced = isNearStrideTouchWindowZeroGC(carrier);

  oppBuf.rollout2PlyCount = evalK;
  let bestIdx = -1;
  let bestScore = -999;

  for (let r = 0; r < evalK; r++) {
    const ci = _candOrder[r];
    const kind = _candKind[ci] as RolloutActionKind;
    const tSlot = _candSlot[ci];
    const aimX = _candAimX[ci];
    const aimZ = _candAimZ[ci];
    let total2PlyUtility = 0;
    let powerNorm = 0.55;

    if (kind === RolloutActionKind.FINESSE_OR_POWER_SHOT) {
      // Ply 1: Shot corridor vs 110 capsules + GK Stackelberg dive margin
      const reqSpd = clamp(19.5 + distGoal * 0.42, 18.0, 31.0);
      const corr = evaluate110CapsulePassCorridorZeroGC(
        state,
        carrier,
        aimX,
        aimZ,
        reqSpd,
        false
      );
      const xg = computeExpectedGoals(carrier, state);
      powerNorm = clamp((reqSpd - 16.0) / 16.0, 0.38, 0.94);
      total2PlyUtility =
        xg * corr.clearProbability * 2.45 +
        strideBonus * 0.65 +
        (distGoal < 18.8 ? 0.38 : 0.0);
    } else if (kind === RolloutActionKind.EXPLOSIVE_CARRY) {
      // Ply 1: Carrier bursts 0.65s toward aim; Level-1 defender converges
      const carrySpd = Math.max(5.8, readLiveSkillsZeroGC(carrier).effTopSpeedMps * 0.9);
      const tCarry = distXZ(carrier.pos, { x: aimX, y: 0, z: aimZ }) / carrySpd;
      let minOppMargin = 3.5;
      for (let j = 0; j < players.length; j++) {
        const dOpp = players[j];
        if (dOpp.team === carrier.team || isPlayerSentOff(state, dOpp.id)) continue;
        const tDef = computeBiomechanicalCellInterceptZeroGC(dOpp, aimX, aimZ);
        const margin = tDef - tCarry;
        if (margin < minOppMargin) minOppMargin = margin;
      }
      const pCarrySafe = 1.0 / (1.0 + Math.exp(-3.4 * (minOppMargin - 0.12)));
      // Ply 2: Continuation EPV + shot threat from post-carry coordinate
      const s2 = sampleOpportunity532ZeroGC(aimX, aimZ, carrier.team, oppBuf, _oppSampleActB);
      const shotZoneTaper = clamp((distGoal - 18.5) / 5.5, 0.0, 1.0);
      powerNorm = 0.75;
      total2PlyUtility =
        (pCarrySafe * (s2.epv * 1.18 + 0.14) - (1.0 - pCarrySafe) * 0.42) * shotZoneTaper;
    } else {
      // Pass / Through-ball / Lob switch
      const dist = distXZ(carrier.pos, { x: aimX, y: 0, z: aimZ });
      const isLob = kind === RolloutActionKind.LOB_SWITCH;
      const rawSpd = isLob
        ? clamp(13.5 + dist * 0.36, 14.0, 26.5)
        : kind === RolloutActionKind.THROUGH_BALL
          ? clamp(12.5 + dist * 0.44, 12.0, 24.5)
          : clamp(13.0 + dist * 0.48, 12.5, 25.0);
      const safeLaunchSpd = calibrateTrapSafePassPowerZeroGC(dist, rawSpd, isLob);
      powerNorm = clamp((safeLaunchSpd - 10.5) / 16.5, 0.22, 0.95);

      // Ply 1: 110-capsule corridor + Stackelberg Level-1 defender intercept race
      const corr = evaluate110CapsulePassCorridorZeroGC(
        state,
        carrier,
        aimX,
        aimZ,
        safeLaunchSpd,
        isLob
      );
      const receiver =
        tSlot >= 0 && tSlot < players.length && getGlobalSlot(players[tSlot]) === tSlot
          ? players[tSlot]
          : players.find((pl) => getGlobalSlot(pl) === tSlot) || carrier;

      const surfProf =
        TURF_SURFACE_PROFILES[state.surface] ?? TURF_SURFACE_PROFILES[TurfSurfacePreset.DRY_GRASS];
      const tBall = estimateBallFlightAndTrapSecZeroGC(
        dist,
        isLob ? 16.0 : 8.0,
        surfProf.restitutionBase,
        0.18
      );
      const tRec = computeBiomechanicalCellInterceptZeroGC(receiver, aimX, aimZ);
      const tArrival = Math.max(tBall, tRec);

      // v4.0 first-touch recoil duration under defender proximity (pure analytical mirror of computeFirstTouchRecoilZeroGC)
      let minOppT = 9.9;
      let minOppDistAtCatch = 12.0;
      for (let j = 0; j < players.length; j++) {
        const dOpp = players[j];
        if (dOpp.team === carrier.team || isPlayerSentOff(state, dOpp.id)) continue;
        const tDef = computeBiomechanicalCellInterceptZeroGC(dOpp, aimX, aimZ);
        if (tDef < minOppT) minOppT = tDef;
        const dAtCatch = Math.hypot(
          dOpp.pos.x + dOpp.vel.x * Math.min(0.8, tArrival) - aimX,
          dOpp.pos.z + dOpp.vel.z * Math.min(0.8, tArrival) - aimZ
        );
        if (dAtCatch < minOppDistAtCatch) minOppDistAtCatch = dAtCatch;
      }

      const recSkills = readLiveSkillsZeroGC(receiver);
      const stamina01 = clamp(receiver.stamina / 100, 0, 1);
      const baseTrapDur = isLob
        ? 0.48
        : corr.trapSafeArrivalSpeedMps > 14.5
          ? 0.44
          : 0.34;
      const pressurePenalty =
        minOppDistAtCatch < 2.2 ? clamp(1.0 - minOppDistAtCatch / 2.2, 0, 1) * 0.08 : 0;
      const trapDur = clamp(
        baseTrapDur * (1.0 + (1.0 - stamina01) * 0.18 - recSkills.effPassPrecision * 0.12) +
          pressurePenalty,
        0.18,
        0.58
      );

      const controlMargin = minOppT - (tArrival + trapDur * 0.75);
      const pComplete =
        corr.clearProbability * (1.0 / (1.0 + Math.exp(-3.6 * (controlMargin + 0.08))));

      // Ply 2: Optimal receiver continuation (1-touch shot, progressive 3rd-man layoff, or burst drive)
      const s2Att = sampleOpportunity532ZeroGC(aimX, aimZ, carrier.team, oppBuf, _oppSampleActA);
      const oppSide = carrier.team === TeamSide.HOME ? TeamSide.AWAY : TeamSide.HOME;
      const s2Opp = sampleOpportunity532ZeroGC(aimX, aimZ, oppSide, oppBuf, _oppSampleActB);

      // Best 2nd-ply continuation in 8m forward arc from receiver
      const ply2FwdX = clamp(aimX + dir * 7.5, -PITCH_HALF_L + 2.5, PITCH_HALF_L - 2.5);
      const ply2FwdSample = sampleOpportunity532ZeroGC(
        ply2FwdX,
        aimZ * 0.78,
        carrier.team,
        oppBuf,
        _oppSampleActB
      );
      const ply2BestContinuation = Math.max(
        s2Att.epv,
        ply2FwdSample.epv * 0.94 + oppBuf.tivScore22[tSlot] * 0.35
      );

      total2PlyUtility =
        pComplete * (ply2BestContinuation * epvPrior + oppBuf.tivScore22[tSlot] * 0.42 * tivPrior) -
        (1.0 - pComplete) * (s2Opp.epv * 1.08 + 0.06) +
        strideBonus;
    }

    oppBuf.rollout2PlyScore6[r] = total2PlyUtility;
    oppBuf.rollout2PlyAction6[r] = kind;
    oppBuf.rollout2PlyTargetSlot6[r] = tSlot;
    oppBuf.rollout2PlyPower6[r] = powerNorm;
    oppBuf.rollout2PlyAimXZ6[r * 2] = aimX;
    oppBuf.rollout2PlyAimXZ6[r * 2 + 1] = aimZ;

    if (total2PlyUtility > bestScore) {
      bestScore = total2PlyUtility;
      bestIdx = r;
    }
  }

  out.count = evalK;
  out.bestIdx = bestIdx;
  if (bestIdx >= 0) {
    out.bestAction = oppBuf.rollout2PlyAction6[bestIdx] as RolloutActionKind;
    out.bestTargetSlot = oppBuf.rollout2PlyTargetSlot6[bestIdx];
    out.bestScore = bestScore;
    out.bestPowerNorm = oppBuf.rollout2PlyPower6[bestIdx];
    out.bestAimX = oppBuf.rollout2PlyAimXZ6[bestIdx * 2];
    out.bestAimZ = oppBuf.rollout2PlyAimXZ6[bestIdx * 2 + 1];
  } else {
    out.bestAction = RolloutActionKind.DRIVEN_PASS;
    out.bestTargetSlot = -1;
    out.bestScore = 0;
    out.bestPowerNorm = 0.5;
    out.bestAimX = carrier.pos.x + dir * 6.0;
    out.bestAimZ = carrier.pos.z;
  }
  out.strideSynced = strideSynced;
  return out;
}

/**
 * Evaluates fast deterministic team EPV snapshot on a reconstructed replay scratch frame
 * for offline Counterfactual Agent Replay (CAR) Shapley credit assignment.
 */
function evaluateOfflineScratchCoalitionValueZeroGC(
  scratch: MatchEngineState,
  team: TeamSide,
  activeCoalitionMask11: number
): number {
  const dir = getAttackDir(team);
  const bx = scratch.ball.pos.x;
  const bz = scratch.ball.pos.z;
  const ballProg = clamp((bx * dir + PITCH_HALF_L) / (2.0 * PITCH_HALF_L), 0, 1);
  const baseZoneVal = 0.04 + Math.pow(ballProg, 2.15) * 0.42;

  let attSupport = 0;
  let defCover = 0.25;
  const players = scratch.players;

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    const dBall = Math.hypot(p.pos.x - bx, p.pos.z - bz);
    if (p.team === team) {
      const bit = 1 << clamp(p.index, 0, 10);
      if ((activeCoalitionMask11 & bit) === 0) {
        // Counterfactual baseline replacement: freeze player back at deep neutral anchor (-22m * dir)
        const baseD = Math.hypot(-22.0 * dir - bx, p.pos.z * 0.7 - bz);
        attSupport += Math.exp(-baseD / 18.0) * 0.35;
      } else {
        const progWeight = 1.0 + clamp((p.pos.x * dir) / PITCH_HALF_L, -0.3, 0.85) * 0.55;
        attSupport += Math.exp(-dBall / 15.5) * progWeight;
      }
    } else {
      defCover += Math.exp(-dBall / 14.5);
    }
  }

  const pControl = attSupport / Math.max(0.15, attSupport + defCover);
  return baseZoneVal * pControl;
}

/**
 * 6. Strictly Offline Counterfactual Agent Replay (CAR) Attribution.
 * Executes Mulberry32-deterministic Monte-Carlo Shapley permutation credit assignment over
 * ReplayRingBuffer frames ONLY during non-LIVE phases (HALFTIME, FULLTIME, or offline tests)—
 * NEVER inside the live 120Hz stepMatchEngine loop.
 * Calibrates ADAPTIVE_HYBRID archetype weights and TIV/EPV priors in rt.opportunity.
 */
export function runOfflineCounterfactualReplayAttribution(
  replayBuffer: ReplayRingBuffer,
  targetState: MatchEngineState,
  scratchState: MatchEngineState,
  seed = 0x60c0ffee,
  allowOfflineOverride = false
): number {
  // Hard architectural guard: NEVER execute inside the live 120Hz simulation loop
  if (targetState.phase === MatchPhase.LIVE && !allowOfflineOverride) {
    return 0;
  }

  const totalFrames = replayBuffer.frameCount;
  if (totalFrames < 4) return 0;

  const rt = getOrCreateRuntime(targetState);
  const opp = rt.opportunity;
  _carRng.setState((seed ^ (totalFrames * 2654435761)) >>> 0);
  _carCoalitionCredit.fill(0);

  // Sample up to 16 evenly spaced frames across the ring buffer with 3 Mulberry32 permutations each
  const maxSamples = Math.min(16, totalFrames);
  const stride = Math.max(1, Math.floor(totalFrames / maxSamples));
  let evaluatedCount = 0;

  let progGainHome = 0;
  let wideGainHome = 0;
  let progGainAway = 0;
  let wideGainAway = 0;

  for (let s = 0; s < totalFrames && evaluatedCount < maxSamples; s += stride) {
    if (!replayBuffer.applyFrameOffsetToScratchState(s, targetState, scratchState)) continue;
    evaluatedCount++;

    for (let tIdx = 0; tIdx < 2; tIdx++) {
      const team = tIdx === 0 ? TeamSide.HOME : TeamSide.AWAY;
      const baseSlot = tIdx * 11;
      const dir = getAttackDir(team);

      // 2 deterministic Mulberry32 permutations per sampled frame for Shapley marginal contribution
      for (let permIter = 0; permIter < 2; permIter++) {
        for (let k = 0; k < 11; k++) _carPerm[k] = k;
        for (let k = 10; k > 0; k--) {
          const swapIdx = Math.floor(_carRng.next() * (k + 1));
          const tmp = _carPerm[k];
          _carPerm[k] = _carPerm[swapIdx];
          _carPerm[swapIdx] = tmp;
        }

        let mask = 0;
        let prevVal = evaluateOfflineScratchCoalitionValueZeroGC(scratchState, team, 0);
        for (let k = 0; k < 11; k++) {
          const pIdx = _carPerm[k];
          mask |= 1 << pIdx;
          const nextVal = evaluateOfflineScratchCoalitionValueZeroGC(scratchState, team, mask);
          const marginal = nextVal - prevVal;
          _carCoalitionCredit[baseSlot + pIdx] += marginal;
          prevVal = nextVal;
        }
      }

      if (evaluatedCount > 1) {
        const deltaEpv = prevValForTeamDelta(
          evaluateOfflineScratchCoalitionValueZeroGC(scratchState, team, 0x7ff),
          tIdx
        );
        if (Math.abs(scratchState.ball.pos.z) > 16.5) {
          if (tIdx === 0) wideGainHome += Math.max(0, deltaEpv);
          else wideGainAway += Math.max(0, deltaEpv);
        } else if (scratchState.ball.pos.x * dir > 4.0) {
          if (tIdx === 0) progGainHome += Math.max(0, deltaEpv);
          else progGainAway += Math.max(0, deltaEpv);
        }
      } else {
        _carPrevEpv[tIdx] = evaluateOfflineScratchCoalitionValueZeroGC(scratchState, team, 0x7ff);
      }
    }
  }

  if (evaluatedCount > 0) {
    const invNorm = 1.0 / (evaluatedCount * 2.0);
    for (let slot = 0; slot < 22; slot++) {
      const credit = clamp(_carCoalitionCredit[slot] * invNorm * 8.5, -0.5, 1.0);
      opp.carPlayerCredit22[slot] = opp.carPlayerCredit22[slot] * 0.55 + credit * 0.45;
    }

    // Calibrate team TIV / EPV priors and ADAPTIVE_HYBRID archetype weights in [0.75, 1.35]
    for (let tIdx = 0; tIdx < 2; tIdx++) {
      const progGain = tIdx === 0 ? progGainHome : progGainAway;
      const wideGain = tIdx === 0 ? wideGainHome : wideGainAway;
      opp.carTivPrior[tIdx] = clamp(1.0 + (progGain - 0.04) * 0.85, 0.82, 1.28);
      opp.carEpvPrior[tIdx] = clamp(1.0 + (progGain + wideGain - 0.05) * 0.65, 0.85, 1.25);

      const archBase = tIdx * ARCHETYPE_ORDER_LIST.length;
      for (let a = 0; a < ARCHETYPE_ORDER_LIST.length; a++) {
        const arch = ARCHETYPE_ORDER_LIST[a];
        let targetW = 1.0;
        if (
          arch === AttackingBrainArchetype.WING_OVERLOAD_CUTBACK ||
          arch === AttackingBrainArchetype.TOTAL_PROBE_CAROUSEL
        ) {
          targetW = clamp(0.95 + wideGain * 1.4, 0.78, 1.32);
        } else if (
          arch === AttackingBrainArchetype.VERTICAL_BLITZ_RUSH ||
          arch === AttackingBrainArchetype.CREATIVE_ILLUSIONIST
        ) {
          targetW = clamp(0.95 + progGain * 1.45, 0.78, 1.34);
        } else if (arch === AttackingBrainArchetype.PREDATORY_POACHER) {
          targetW = clamp(0.95 + opp.xgPlusAgg[tIdx] * 0.45, 0.80, 1.30);
        }
        opp.carArchetypeWeights[archBase + a] =
          opp.carArchetypeWeights[archBase + a] * 0.6 + targetW * 0.4;
      }
    }

    opp.carEvaluatedFrames += evaluatedCount;
  }

  return evaluatedCount;
}

function prevValForTeamDelta(currVal: number, teamIdx: number): number {
  const delta = currVal - _carPrevEpv[teamIdx];
  _carPrevEpv[teamIdx] = currVal;
  return delta;
}
