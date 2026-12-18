import {
  BALL_GRAVITY,
  BALL_RADIUS,
  DIFFICULTY_CONFIGS,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
  TURF_SURFACE_PROFILES,
} from '../constants';
import {
  clamp,
  distXZ,
  getAttackDir,
  isBallProtectedByBodyShield,
  performLightStandingTackle,
  performSlideTackle,
  wrapAngle,
} from '../physics';
import { getOrCreatePlayerRealismRuntime, getPlayerSlot } from '../realismRuntime';
import { isPlayerSentOff } from '../refereeFSM';
import { readLiveSkillsZeroGC } from '../skills';
import {
  ActionType,
  BallState,
  DifficultyLevel,
  MatchEngineState,
  PlayerAnimAction,
  PlayerRole,
  PlayerState,
  TacticalIntent,
  TeamSide,
  TurfSurfacePreset,
  Vec3,
} from '../types';
import { computePlayerArrivalTime, sampleXT } from './spatial';
import {
  AIBrainRuntime,
  BacklineState,
  FCIQRole,
  GameplayPreset,
  LineHeightRegime,
  LooseBallInterceptState,
  PressingState,
  TeamTacticalProfile,
} from './types';

// ============================================================================
// PRE-ALLOCATED ZERO-GC SCRATCH BUFFERS (0 HEAP ALLOCS PER TICK)
// ============================================================================
const INTERCEPT_HORIZONS: readonly number[] = [0.06, 0.18, 0.36, 0.58, 0.71, 0.85, 1.15, 1.5];
const _scratchSamplePt: Vec3 = { x: 0, y: 0, z: 0 };
const _scratchArcOut: Vec3 = { x: 0, y: 0, z: 0 };
const _scratchPressPt: Vec3 = { x: 0, y: 0, z: 0 };

// Max turn angle at >4.05 m/s: 92 deg (cos = -0.0349 > -0.2588 BRAKING_CUT_COS_THRESHOLD)
const ARC_SAFE_SPEED_THRESHOLD = 4.05;
const ARC_SAFE_DOT_TRIGGER = -0.18;
const ARC_SAFE_MAX_RAD = (92 * Math.PI) / 180;
const COVER_SHADOW_HALF_ANGLE_RAD = 0.314159; // ~18 degrees

export function getTeamBackline(rt: AIBrainRuntime, team: TeamSide): BacklineState {
  return team === TeamSide.HOME ? rt.homeBackline : rt.awayBackline;
}

export function getTeamPressing(rt: AIBrainRuntime, team: TeamSide): PressingState {
  return team === TeamSide.HOME ? rt.homePress : rt.awayPress;
}

export function getTeamIntercept(rt: AIBrainRuntime, team: TeamSide): LooseBallInterceptState {
  return team === TeamSide.HOME ? rt.homeIntercept : rt.awayIntercept;
}

function getTeamTactics(rt: AIBrainRuntime, team: TeamSide): TeamTacticalProfile {
  return team === TeamSide.HOME ? rt.homeTactics : rt.awayTactics;
}

function countActiveFieldPlayers(state: MatchEngineState, team: TeamSide): number {
  let count = 0;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.team === team && p.role !== PlayerRole.GK && !isPlayerSentOff(state, p.id)) {
      count++;
    }
  }
  return count;
}

// ============================================================================
// 1. ANALYTICAL 6-DOF GROUND / AERIAL BALL PREDICTOR (ZERO-GC, IMMUNE TO KICK SPIKES)
// ============================================================================
export function predictAnalyticalBallAtZeroGC(
  ball: BallState,
  surface: TurfSurfacePreset,
  tSec: number,
  out: Vec3
): Vec3 {
  const t = clamp(tSec, 0, 1.8);

  if (ball.ownerId !== null) {
    out.x = clamp(ball.pos.x + ball.vel.x * t, -PITCH_HALF_L + 1, PITCH_HALF_L - 1);
    out.y = ball.pos.y;
    out.z = clamp(ball.pos.z + ball.vel.z * t, -PITCH_HALF_W + 1, PITCH_HALF_W - 1);
    return out;
  }

  // Airborne trajectory: blend toward exact 6-DOF header/landing coordinates
  const isAirborne = ball.pos.y > BALL_RADIUS + 0.38 || ball.vel.y > 1.8;
  if (isAirborne) {
    if (
      ball.headerInterceptPos &&
      ball.headerInterceptTime > 0.05 &&
      Math.abs(t - ball.headerInterceptTime) <= 0.24
    ) {
      out.x = ball.headerInterceptPos.x;
      out.y = ball.headerInterceptPos.y;
      out.z = ball.headerInterceptPos.z;
      return out;
    }
    if (ball.aerialLandingPos && t >= 0.55) {
      const blend = clamp((t - 0.55) / 0.65, 0, 1);
      const kAir = 0.021;
      const vHoriz = Math.hypot(ball.vel.x, ball.vel.z);
      const travel =
        vHoriz > 0.2 ? Math.log(1 + kAir * vHoriz * t) / kAir : vHoriz * t;
      const ux = vHoriz > 0.05 ? ball.vel.x / vHoriz : 0;
      const uz = vHoriz > 0.05 ? ball.vel.z / vHoriz : 0;
      const dragX = ball.pos.x + ux * travel;
      const dragZ = ball.pos.z + uz * travel;
      out.x = clamp(dragX + (ball.aerialLandingPos.x - dragX) * blend, -PITCH_HALF_L + 1, PITCH_HALF_L - 1);
      out.z = clamp(dragZ + (ball.aerialLandingPos.z - dragZ) * blend, -PITCH_HALF_W + 1, PITCH_HALF_W - 1);
      out.y = Math.max(BALL_RADIUS, ball.pos.y + ball.vel.y * t - 0.5 * BALL_GRAVITY * t * t);
      return out;
    }

    const kAir = 0.021;
    const vHoriz = Math.hypot(ball.vel.x, ball.vel.z);
    const travel = vHoriz > 0.2 ? Math.log(1 + kAir * vHoriz * t) / kAir : vHoriz * t;
    const ux = vHoriz > 0.05 ? ball.vel.x / vHoriz : 0;
    const uz = vHoriz > 0.05 ? ball.vel.z / vHoriz : 0;
    out.x = clamp(ball.pos.x + ux * travel, -PITCH_HALF_L + 1, PITCH_HALF_L - 1);
    out.y = Math.max(BALL_RADIUS, ball.pos.y + ball.vel.y * t - 0.5 * BALL_GRAVITY * t * t);
    out.z = clamp(ball.pos.z + uz * travel, -PITCH_HALF_W + 1, PITCH_HALF_W - 1);
    return out;
  }

  // Grounded / rolling pass: closed-form turf deceleration from active TurfSurfacePreset
  const profile = TURF_SURFACE_PROFILES[surface] || TURF_SURFACE_PROFILES[TurfSurfacePreset.DRY_GRASS];
  const rollDecel = profile.rollDecel;
  const v0 = Math.hypot(ball.vel.x, ball.vel.z);
  if (v0 < 0.08) {
    out.x = clamp(ball.pos.x, -PITCH_HALF_L + 1, PITCH_HALF_L - 1);
    out.y = BALL_RADIUS;
    out.z = clamp(ball.pos.z, -PITCH_HALF_W + 1, PITCH_HALF_W - 1);
    return out;
  }

  const tStop = v0 / rollDecel;
  const effT = Math.min(t, tStop);
  const dist = v0 * effT - 0.5 * rollDecel * effT * effT;
  const ux = ball.vel.x / v0;
  const uz = ball.vel.z / v0;

  out.x = clamp(ball.pos.x + ux * dist, -PITCH_HALF_L + 1, PITCH_HALF_L - 1);
  out.y = BALL_RADIUS;
  out.z = clamp(ball.pos.z + uz * dist, -PITCH_HALF_W + 1, PITCH_HALF_W - 1);
  return out;
}

// ============================================================================
// 2. DUAL-TEAM MULTI-HORIZON LOOSE-BALL & PASS-RAY INTERCEPTION SOLVER
// ============================================================================
export function updateLooseBallInterceptorsZeroGC(
  team: TeamSide,
  state: MatchEngineState,
  rt: AIBrainRuntime
): void {
  const ic = getTeamIntercept(rt, team);
  const { ball, players } = state;
  // RoboCup Single-Chaser Hysteresis: preserve previous claimant so equidistant teammates never flip-flop
  const prevPrimaryId = ic.active ? ic.primaryId : null;

  ic.active = false;
  ic.primaryId = null;
  ic.secondaryId = null;
  ic.arrivalTime = 99;
  ic.horizonSec = 0;

  if (ball.ownerId !== null || ball.inGoalNet !== null) return;

  const cfg = DIFFICULTY_CONFIGS[state.difficulty];
  const interceptMargin =
    team === TeamSide.AWAY
      ? state.difficulty === DifficultyLevel.WORLD_CLASS
        ? 0.16
        : state.difficulty === DifficultyLevel.SEMI_PRO
          ? 0.12
          : 0.04
      : 0.14;

  // Locate intended pass receiver (if teammate pass is reachable by intendedRec, do NOT dispatch a 2nd teammate!)
  let intendedRec: PlayerState | null = null;
  if (ball.targetReceiverId) {
    for (let i = 0; i < players.length; i++) {
      if (players[i].id === ball.targetReceiverId) {
        intendedRec = players[i];
        break;
      }
    }
  }
  const ballSpdNow = Math.hypot(ball.vel.x, ball.vel.z);
  const ballStalledLoose = ballSpdNow < 2.1 && ball.pos.y < 0.35;
  if (
    intendedRec !== null &&
    intendedRec.team === team &&
    intendedRec.role !== PlayerRole.GK &&
    intendedRec.slideTimer <= 0 &&
    !isPlayerSentOff(state, intendedRec.id)
  ) {
    const refTarget = ball.headerInterceptPos || ball.aerialLandingPos || ball.pos;
    // Never dispatch a 2nd teammate on any active targeted pass (< 54m), unless the ball has stalled >3.0m away from intendedRec
    if (distXZ(intendedRec.pos, refTarget) < 54.0 && !(ballStalledLoose && distXZ(intendedRec.pos, refTarget) > 3.0)) {
      return;
    }
  }

  // If human user on HOME is actively close to a loose ball or aerial drop, yield to them instead of crashing an AI teammate into them
  if (team === TeamSide.HOME && !state.aiAutoPlayActive && state.controlledPlayerId) {
    const looseRef = ball.headerInterceptPos || ball.aerialLandingPos || ball.pos;
    let ctrlPlayer: PlayerState | null = null;
    let minAiHomeDist = Infinity;
    for (let i = 0; i < players.length; i++) {
      const pl = players[i];
      if (pl.team !== TeamSide.HOME || pl.role === PlayerRole.GK || isPlayerSentOff(state, pl.id)) continue;
      const dPl = distXZ(pl.pos, looseRef);
      if (pl.id === state.controlledPlayerId) {
        ctrlPlayer = pl;
      } else if (dPl < minAiHomeDist) {
        minAiHomeDist = dPl;
      }
    }
    if (ctrlPlayer && ctrlPlayer.role !== PlayerRole.GK && ctrlPlayer.slideTimer <= 0) {
      const dCtrl = distXZ(ctrlPlayer.pos, looseRef);
      if (dCtrl < 13.5 && dCtrl <= minAiHomeDist + 3.0) {
        return;
      }
    }
  }

  const isOpponentPass = intendedRec !== null && intendedRec.team !== team;

  let bestPrimaryId: string | null = null;
  let bestPrimaryScore = Infinity;
  let bestPrimaryTau = 99;
  let bestHorizon = 0;
  let bestPtX = ball.pos.x;
  let bestPtY = ball.pos.y;
  let bestPtZ = ball.pos.z;

  for (let h = 0; h < INTERCEPT_HORIZONS.length; h++) {
    const horizon = INTERCEPT_HORIZONS[h];
    predictAnalyticalBallAtZeroGC(ball, state.surface, horizon, _scratchSamplePt);

    // Skip unreachable sky-high points above standing/jumping header reach
    if (_scratchSamplePt.y > 2.48) continue;

    const tauRec =
      isOpponentPass && intendedRec
        ? computePlayerArrivalTime(intendedRec, _scratchSamplePt.x, _scratchSamplePt.z, state)
        : 99;

    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (
        p.team !== team ||
        p.role === PlayerRole.GK ||
        p.slideTimer > 0 ||
        isPlayerSentOff(state, p.id)
      ) {
        continue;
      }
      if (p.id === ball.targetReceiverId) continue;
      if (team === TeamSide.HOME && !state.aiAutoPlayActive && p.id === state.controlledPlayerId) {
        continue;
      }

      const liveDef = readLiveSkillsZeroGC(p);
      const rawTau = computePlayerArrivalTime(p, _scratchSamplePt.x, _scratchSamplePt.z, state);
      // Bloodhound Instinct & Anticipation shave loose-ball / deflection reaction latency (lower mult = faster)
      const reactionEdge = 1.0 - liveDef.looseBallReactionMult;
      const tau = Math.max(0.05, rawTau - reactionEdge * 0.22);
      const lungeAllowance =
        (isOpponentPass ? 0.07 * liveDef.interceptConeMult : Math.max(0, reactionEdge) * 0.14) +
        (liveDef.interceptLungeMult - 1.0) * 0.18;
      const isPrevClaimant = prevPrimaryId !== null && p.id === prevPrimaryId;
      const canReachBall = tau <= horizon + interceptMargin + lungeAllowance + (isPrevClaimant ? 0.08 : 0);
      if (!canReachBall) continue;

      // For opponent passes, jump the pass lane if defender beats or matches receiver arrival
      if (isOpponentPass && tau > tauRec - 0.08 && tau > horizon + 0.04 * liveDef.interceptConeMult) continue;

      // Prefer earliest clean interception; slight preference for midfielders/FBs over pulling CBs far out
      const roleCost =
        p.role === PlayerRole.CB && distXZ(p.pos, _scratchSamplePt) > 13.5 ? 0.28 : 0;
      const anticipationEdge = (liveDef.effAnticipationNorm - 0.5) * 0.14;
      // RoboCup hysteresis advantage (-0.24s equivalent) prevents two teammates from trading chase ownership
      const hysteresisBonus = isPrevClaimant ? -0.24 : 0;
      const score = horizon * 0.72 + tau * 0.45 + roleCost - anticipationEdge + hysteresisBonus;

      if (score < bestPrimaryScore) {
        bestPrimaryScore = score;
        bestPrimaryId = p.id;
        bestPrimaryTau = tau;
        bestHorizon = horizon;
        bestPtX = _scratchSamplePt.x;
        bestPtY = _scratchSamplePt.y;
        bestPtZ = _scratchSamplePt.z;
      }
    }

    // Early exit once a fast, clean early-horizon intercept is locked
    if (bestPrimaryId !== null && bestHorizon <= 0.38) break;
  }

  // Fallback for loose balls / deflections within pressing radius regardless of speed (no <8.5 m/s blind spot)
  if (bestPrimaryId === null) {
    // Use very short 0.10s lead so player turns straight toward the loose ball rather than chasing far ahead
    predictAnalyticalBallAtZeroGC(ball, state.surface, 0.10, _scratchSamplePt);
    let nearestId: string | null = null;
    let nearestD = ballStalledLoose ? Math.max(24.0, cfg.aiPressingRadius * 2.2) : cfg.aiPressingRadius * 1.65;
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (
        p.team !== team ||
        p.role === PlayerRole.GK ||
        p.slideTimer > 0 ||
        isPlayerSentOff(state, p.id) ||
        p.id === ball.targetReceiverId
      ) {
        continue;
      }
      if (team === TeamSide.HOME && !state.aiAutoPlayActive && p.id === state.controlledPlayerId) {
        continue;
      }
      const rawD = distXZ(p.pos, _scratchSamplePt);
      const effD = rawD - (prevPrimaryId !== null && p.id === prevPrimaryId ? 2.0 : 0);
      if (effD < nearestD) {
        nearestD = effD;
        nearestId = p.id;
      }
    }
    if (nearestId) {
      bestPrimaryId = nearestId;
      bestPrimaryTau = Math.max(0.1, nearestD) / 5.5;
      bestHorizon = 0.12;
      bestPtX = _scratchSamplePt.x;
      bestPtY = _scratchSamplePt.y;
      bestPtZ = _scratchSamplePt.z;
    }
  }

  if (bestPrimaryId === null) return;

  // Select secondary safety cover defender (nearest non-primary defender within 14m of intercept point)
  let bestSecondaryId: string | null = null;
  let bestSecD = 14.5;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (
      p.team !== team ||
      p.role === PlayerRole.GK ||
      p.slideTimer > 0 ||
      p.id === bestPrimaryId ||
      p.id === ball.targetReceiverId ||
      isPlayerSentOff(state, p.id)
    ) {
      continue;
    }
    if (team === TeamSide.HOME && !state.aiAutoPlayActive && p.id === state.controlledPlayerId) {
      continue;
    }
    const d = Math.hypot(p.pos.x - bestPtX, p.pos.z - bestPtZ);
    if (d < bestSecD) {
      bestSecD = d;
      bestSecondaryId = p.id;
    }
  }

  ic.active = true;
  ic.primaryId = bestPrimaryId;
  ic.secondaryId = bestSecondaryId;
  ic.interceptPt.x = bestPtX;
  ic.interceptPt.y = bestPtY;
  ic.interceptPt.z = bestPtZ;
  ic.arrivalTime = bestPrimaryTau;
  ic.horizonSec = bestHorizon;
}

// ============================================================================
// 3. BACKLINE COORDINATOR (OPEN vs CLOSED BALL, OFFSIDE TRAP, CUTBACK ALERT)
// ============================================================================
export function updateBacklineCoordinatorZeroGC(
  team: TeamSide,
  teamHasBall: boolean,
  owner: PlayerState | null,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  dt: number
): void {
  const bl = getTeamBackline(rt, team);
  const tac = getTeamTactics(rt, team);
  const dir = getAttackDir(team); // +1 for HOME (defends -52.5), -1 for AWAY (defends +52.5)
  const ownGoalX = -dir * PITCH_HALF_L;

  const ballAtt = state.ball.pos.x * dir; // negative = own half, positive = opp half
  const ballDistFromOwnGoal = (state.ball.pos.x - ownGoalX) * dir;

  // Detect wide final-third cutback danger
  bl.cutbackAlert =
    !teamHasBall && ballDistFromOwnGoal < 23.0 && Math.abs(state.ball.pos.z) > 9.5;

  // Classify Open vs Closed Ball when opponent controls possession
  if (!teamHasBall && owner && owner.team !== team) {
    let minDefDist = 99;
    for (let i = 0; i < state.players.length; i++) {
      const dPl = state.players[i];
      if (dPl.team !== team || dPl.role === PlayerRole.GK || isPlayerSentOff(state, dPl.id)) {
        continue;
      }
      const d = distXZ(dPl.pos, owner.pos);
      if (d < minDefDist) minDefDist = d;
    }

    const oppAttackAngle = dir === 1 ? Math.PI : 0;
    const facingTowardOwnGoalCos = Math.cos(wrapAngle(owner.facing - oppAttackAngle));

    if (
      minDefDist > 2.65 &&
      facingTowardOwnGoalCos > 0.22 &&
      owner.trapTimer <= 0.08
    ) {
      bl.ballPressure = 'OPEN';
    } else if (
      minDefDist <= 2.45 ||
      facingTowardOwnGoalCos < -0.1 ||
      owner.shielding > 0.35
    ) {
      bl.ballPressure = 'CLOSED';
    } else {
      bl.ballPressure = 'NEUTRAL';
    }
  } else {
    bl.ballPressure = 'NEUTRAL';
  }

  // Check if any opponent runner is actively threatening space in behind
  let runnerThreat = 0;
  if (!teamHasBall) {
    for (let i = 0; i < state.players.length; i++) {
      const opp = state.players[i];
      if (opp.team === team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) {
        continue;
      }
      if (
        opp.tacticalIntent === TacticalIntent.RUN_THROUGH ||
        opp.tacticalIntent === TacticalIntent.OVERLAP_RUN ||
        (opp.isSprinting && opp.vel.x * -dir > 3.2)
      ) {
        const oppDistFromOwnGoal = (opp.pos.x - ownGoalX) * dir;
        if (oppDistFromOwnGoal < 46.0) {
          runnerThreat = Math.max(runnerThreat, opp.isSprinting ? 1.0 : 0.65);
        }
      }
    }
  }

  // Compute desired targetLineX in team-attacking coordinates (signed X * dir)
  // Logical Defensive Line Pushing & Offside Trap Brain:
  // Pushes opponents away from our goalkeeper cleanly whenever safe (ball cleared, moving out, held outside box, or pressured),
  // while NEVER making suicidal step-ups against active unpressured runners in behind!
  const heightNorm = clamp((tac.lineHeight - 20) / 75, 0, 1);
  const baseLineAtt = -31.5 + heightNorm * 21.0;
  const pressOffset =
    tac.pressMode === 'LOW_BLOCK'
      ? -3.5
      : tac.pressMode === 'HIGH_PRESS'
        ? 3.0
        : tac.pressMode === 'GEGENPRESS'
          ? 4.0
          : 0.4;

  const ballMovingOut = state.ball.vel.x * dir > 3.0;
  const ballLooseOutsideBox = state.ball.ownerId === null && ballDistFromOwnGoal > 14.0;
  const ballOutsideBox = ballDistFromOwnGoal > 18.0;
  const carrierFacingAway =
    !teamHasBall &&
    owner !== null &&
    owner.team !== team &&
    Math.cos(wrapAngle(owner.facing - (dir === 1 ? Math.PI : 0))) < -0.15;

  // Maintain realistic ~17-22m defensive depth cushion behind the ball in open midfield
  let desiredLineAtt = baseLineAtt * 0.40 + (ballAtt - 19.0) * 0.56 + pressOffset;

  if (teamHasBall) {
    // Hold connected buildup / rest-defense depth ~24m behind the ball (never flooding midfield line)
    desiredLineAtt = clamp(ballAtt - 24.0, -PITCH_HALF_L + 15.5, 2.0);
    bl.dropUrgency = 0;
    bl.offsideTrapTimer = Math.max(0, bl.offsideTrapTimer - dt);
  } else {
    const dangerBreakaway = bl.ballPressure === 'OPEN' && runnerThreat > 0.55;
    const safeToPushUp =
      !dangerBreakaway &&
      ballDistFromOwnGoal > 14.0 &&
      (bl.ballPressure === 'CLOSED' || ballMovingOut || ballLooseOutsideBox || carrierFacingAway);

    if (bl.ballPressure === 'OPEN') {
      // Measured drop-off when ball carrier is unpressured & facing our goal (denies easy balls in behind)
      const dropAmt = 2.6 + runnerThreat * 2.6;
      desiredLineAtt -= dropAmt;
      bl.dropUrgency = clamp(0.42 + runnerThreat * 0.52, 0, 1);
      bl.offsideTrapTimer = Math.max(0, bl.offsideTrapTimer - dt * 2.5);
    } else if (safeToPushUp) {
      // Synchronized logical push-up: squeezes space & uses Law 11 offside line without marching to halfway blindly
      const pushBoost =
        (ballMovingOut || ballLooseOutsideBox ? 3.8 : 2.6) +
        (tac.regime === LineHeightRegime.HIGH || tac.regime === LineHeightRegime.AGGRESSIVE ? 1.4 : 0);
      desiredLineAtt += pushBoost;
      bl.dropUrgency = 0;
      bl.offsideTrapTimer = 0.95;
    } else {
      bl.dropUrgency = Math.max(0, bl.dropUrgency - dt * 1.8);
      bl.offsideTrapTimer = Math.max(0, bl.offsideTrapTimer - dt);
    }

    // Never push backline onto the ball's toes in midfield (scales from 2.8m near own box to 9.5m in midfield/opp half)
    const minBallCushion = clamp(2.8 + (ballDistFromOwnGoal - 14.0) * 0.16, 2.8, 9.5);
    desiredLineAtt = Math.min(desiredLineAtt, ballAtt - minBallCushion);
  }

  // Dynamic GK-area protection floor calibrated to official penalty box & goal area
  const dynamicMinDistFromGoal = teamHasBall
    ? 15.5
    : ballOutsideBox
      ? 14.0
      : ballDistFromOwnGoal > 11.5
        ? 11.0
        : 8.5;
  const minLineAtt = -PITCH_HALF_L + dynamicMinDistFromGoal;
  // Hold defensive line behind the halfway line unless opponent is trapped deep inside their own half
  const maxLineAtt = teamHasBall ? 2.0 : ballAtt > 16.0 ? 2.0 : -4.0;
  const targetWorldX = clamp(desiredLineAtt, minLineAtt, maxLineAtt) * dir;

  // Smooth, rate-limited damping so the back 4 steps up & drops cohesively with ZERO erratic jitter or weird reversals,
  // while immediately catching up if an attack is already deep in the final 30m behind a stale upfield line coordinate.
  if (!teamHasBall && ballDistFromOwnGoal < 30.0 && (targetWorldX - bl.targetLineX) * dir < -14.0) {
    bl.targetLineX = targetWorldX;
  } else {
    const alpha = 1 - Math.exp(-5.2 * Math.max(0.001, dt));
    const rawDelta = (targetWorldX - bl.targetLineX) * alpha;
    const isSteppingUp = rawDelta * dir > 0;
    const maxStepPerTick = (isSteppingUp ? 5.6 : 7.8) * Math.max(0.001, dt);
    bl.targetLineX += clamp(rawDelta, -maxStepPerTick, maxStepPerTick);
  }
}

// ============================================================================
// 4. ROLE-GATED PRESSING, SINGLE-CB STOPPER CAP & COVER-SHADOW TRAPS
// ============================================================================
export function updateRoleGatedPressingZeroGC(
  team: TeamSide,
  owner: PlayerState | null,
  refPt: Vec3,
  state: MatchEngineState,
  rt: AIBrainRuntime
): void {
  const pr = getTeamPressing(rt, team);
  const bl = getTeamBackline(rt, team);
  const { players } = state;
  const dir = getAttackDir(team);
  const ownGoalX = -dir * PITCH_HALF_L;

  // RoboCup Role Hysteresis: remember previous 1st (Pressure) & 2nd (Cover) defenders to prevent flip-flop collisions
  const prevPrimaryId = pr.primaryId;
  const prevCoverId = pr.coverDefenderId;
  const prevSecondaryId = pr.secondaryId;

  pr.primaryId = null;
  pr.secondaryId = null;
  pr.shadowTargetId = null;
  pr.coverDefenderId = null;
  bl.activeStopperId = null;

  // 1. Check if human user on HOME is already pressing with controlledPlayerId
  let manualHomeCBPressing = false;
  let manualHomePresser: PlayerState | null = null;
  if (team === TeamSide.HOME && !state.aiAutoPlayActive) {
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (p.id === state.controlledPlayerId && p.role !== PlayerRole.GK && !isPlayerSentOff(state, p.id)) {
        const dCtrl = distXZ(p.pos, refPt);
        if (dCtrl < 11.8) {
          manualHomePresser = p;
          if (p.role === PlayerRole.CB) {
            manualHomeCBPressing = true;
            bl.activeStopperId = p.id;
          }
        }
        break;
      }
    }
  }

  // Detect if opponent carrier is a free dribbler (nobody closing within 2.8m)
  let minDefDistToCarrier = 99;
  for (let i = 0; i < players.length; i++) {
    const dp = players[i];
    if (dp.team !== team || dp.role === PlayerRole.GK || dp.slideTimer > 0 || isPlayerSentOff(state, dp.id)) continue;
    const dCar = distXZ(dp.pos, refPt);
    if (dCar < minDefDistToCarrier) minDefDistToCarrier = dCar;
  }
  const freeDribbler = owner !== null && !owner.isHoldingBall && minDefDistToCarrier > 2.6;

  // 2. Role-Gated Primary Presser Selection (rush decisively whenever opponent dribbles freely!)
  let bestPrimary: PlayerState | null = manualHomePresser;
  let bestPrimaryScore = Infinity;

  if (!manualHomePresser) {
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (
        p.team !== team ||
        p.role === PlayerRole.GK ||
        p.slideTimer > 0 ||
        isPlayerSentOff(state, p.id)
      ) {
        continue;
      }
      if (team === TeamSide.HOME && !state.aiAutoPlayActive && p.id === state.controlledPlayerId) {
        continue;
      }

      const d = distXZ(p.pos, refPt);
      const isGoalSide = (p.pos.x - refPt.x) * dir <= 0.85;
      const goalSideCost = isGoalSide ? -2.4 : freeDribbler ? 3.2 : 5.4;
      const ballFromOwnGoal = (refPt.x - ownGoalX) * dir;
      const cbShapeCost =
        p.role === PlayerRole.CB
          ? freeDribbler
            ? ballFromOwnGoal > 48.0
              ? 0.9
              : 0
            : ballFromOwnGoal > 36.0
              ? 2.8
              : ballFromOwnGoal > 24.0
                ? 1.1
                : 0
          : 0;

      // RoboCup Hysteresis Band (-1.85m) prevents adjacent teammates from swapping presser ownership & colliding
      const primaryHyst = prevPrimaryId !== null && p.id === prevPrimaryId ? -1.85 : 0;
      const score = d + goalSideCost + cbShapeCost + primaryHyst;
      if (score < bestPrimaryScore) {
        bestPrimaryScore = score;
        bestPrimary = p;
      }
    }
  }

  if (bestPrimary) {
    pr.primaryId = bestPrimary.id;
    if (bestPrimary.role === PlayerRole.CB) {
      bl.activeStopperId = bestPrimary.id;
    }
  }

  // 3. Pressure-Cover-Balance (PCB) 2nd Defender: Mandatory diagonal goal-side Cover whenever pressing is active
  if (bestPrimary !== null || bl.activeStopperId !== null || freeDribbler) {
    let coverCand: PlayerState | null = null;
    let bestCoverCost = Infinity;
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (
        p.team !== team ||
        p.id === pr.primaryId ||
        p.id === bl.activeStopperId ||
        p.role === PlayerRole.GK ||
        p.slideTimer > 0 ||
        isPlayerSentOff(state, p.id)
      ) {
        continue;
      }
      if (team === TeamSide.HOME && !state.aiAutoPlayActive && p.id === state.controlledPlayerId) {
        continue;
      }
      if (p.role !== PlayerRole.CB && p.shirtNumber !== 6 && p.role !== PlayerRole.FB && p.shirtNumber !== 8) continue;
      const roleBias =
        p.role === PlayerRole.CB ? 0 : p.shirtNumber === 6 ? 1.1 : p.role === PlayerRole.FB ? 2.8 : 4.2;
      const coverHyst = prevCoverId !== null && p.id === prevCoverId ? -1.4 : 0;
      const goalSideBonus = (p.pos.x - refPt.x) * dir <= 0.5 ? -1.2 : 1.6;
      const d = distXZ(p.pos, refPt) + roleBias + goalSideBonus + coverHyst;
      if (d < bestCoverCost) {
        bestCoverCost = d;
        coverCand = p;
      }
    }
    if (coverCand) {
      pr.coverDefenderId = coverCand.id;
      // True diagonal PCB Cover vertex: 5.4m..7.0m goal-side & tucked inside toward goal center
      const coverDepth = freeDribbler ? 5.4 : 6.6;
      let covX = clamp(refPt.x - dir * coverDepth, -PITCH_HALF_L + 4.5, PITCH_HALF_L - 4.5);
      let covZ = clamp(refPt.z * 0.62, -20.5, 20.5);
      // Enforce strict >= 5.8m separation from Primary Presser so 1st & 2nd Defenders NEVER collapse together
      if (bestPrimary) {
        const pdx = covX - bestPrimary.pos.x;
        const pdz = covZ - bestPrimary.pos.z;
        const pDist = Math.hypot(pdx, pdz);
        if (pDist < 5.8) {
          const pushGoalX = -dir;
          const pushInsideZ = Math.abs(refPt.z) > 2.5 ? -Math.sign(refPt.z) : coverCand.index % 2 === 0 ? 1 : -1;
          const len = Math.hypot(pushGoalX * 0.85, pushInsideZ * 0.55) || 1;
          covX = clamp(
            bestPrimary.pos.x + (pushGoalX * 0.85 / len) * 6.0,
            -PITCH_HALF_L + 4.5,
            PITCH_HALF_L - 4.5
          );
          covZ = clamp(
            bestPrimary.pos.z + (pushInsideZ * 0.55 / len) * 6.0,
            -PITCH_HALF_W + 3.0,
            PITCH_HALF_W - 3.0
          );
        }
      }
      pr.coverTargetPos.x = covX;
      pr.coverTargetPos.z = covZ;
    }
  }

  // 4. Identify Highest-Value Central Pivot / Escape Receiver for Cover-Shadow & 2nd Presser
  let bestShadowOpp: PlayerState | null = null;
  let bestShadowThreat = -Infinity;
  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (
      opp.team === team ||
      opp.role === PlayerRole.GK ||
      (owner && opp.id === owner.id) ||
      isPlayerSentOff(state, opp.id)
    ) {
      continue;
    }
    const dBall = distXZ(refPt, opp.pos);
    if (dBall < 4.5 || dBall > 32.0) continue;

    // Weight by opponent xT + centrality (Zone-14 / pivot threat) + progression toward own goal
    const oppXT = sampleXT(opp.pos.x, opp.pos.z, opp.team);
    const centrality = 1.0 - clamp(Math.abs(opp.pos.z) / PITCH_HALF_W, 0, 1);
    const forwardThreat = (refPt.x - opp.pos.x) * dir > -2.0 ? 0.25 : 0;
    const threat = oppXT * 12.0 + centrality * 0.55 + forwardThreat - dBall * 0.025;
    if (threat > bestShadowThreat) {
      bestShadowThreat = threat;
      bestShadowOpp = opp;
    }
  }

  if (bestShadowOpp) {
    pr.shadowTargetId = bestShadowOpp.id;
    // Escape-lane midpoint shifted toward receiver so 2nd defender seals lane without crowding carrier
    pr.escapeLaneMid.x = clamp(
      refPt.x * 0.36 + bestShadowOpp.pos.x * 0.64,
      -PITCH_HALF_L + 4,
      PITCH_HALF_L - 4
    );
    pr.escapeLaneMid.z = clamp(
      refPt.z * 0.36 + bestShadowOpp.pos.z * 0.64,
      -PITCH_HALF_W + 3,
      PITCH_HALF_W - 3
    );
  } else {
    pr.escapeLaneMid.x = clamp(refPt.x - dir * 5.4, -PITCH_HALF_L + 4, PITCH_HALF_L - 4);
    pr.escapeLaneMid.z = clamp(refPt.z * 0.76, -PITCH_HALF_W + 3, PITCH_HALF_W - 3);
  }

  // Secondary lane-cutter holds a 3.8m..5.0m passing-lane screen so two defenders never crowd the same ball
  const ballDistOwnGoal = (refPt.x - ownGoalX) * dir;
  const inTrapOrDanger = ballDistOwnGoal < 34.0 || Math.abs(refPt.z) > PITCH_HALF_W - 8.5;
  const minSecondaryStandoff = inTrapOrDanger ? 3.8 : 5.0;
  const laneDx = pr.escapeLaneMid.x - refPt.x;
  const laneDz = pr.escapeLaneMid.z - refPt.z;
  const laneDist = Math.hypot(laneDx, laneDz);
  if (laneDist < minSecondaryStandoff) {
    const pushUx = laneDist > 0.15 ? laneDx / laneDist : -dir;
    const pushUz = laneDist > 0.15 ? laneDz / laneDist : 0;
    pr.escapeLaneMid.x = clamp(
      refPt.x + pushUx * minSecondaryStandoff,
      -PITCH_HALF_L + 3.0,
      PITCH_HALF_L - 3.0
    );
    pr.escapeLaneMid.z = clamp(
      refPt.z + pushUz * minSecondaryStandoff,
      -PITCH_HALF_W + 2.2,
      PITCH_HALF_W - 2.2
    );
  }

  // Ensure PCB 3rd Defender (Balance / Lane-Cutter) stays >= 5.2m away from Cover Defender vertex too!
  if (pr.coverDefenderId !== null) {
    const cdx = pr.escapeLaneMid.x - pr.coverTargetPos.x;
    const cdz = pr.escapeLaneMid.z - pr.coverTargetPos.z;
    const cDist = Math.hypot(cdx, cdz);
    if (cDist < 5.2) {
      const ux = cDist > 0.1 ? cdx / cDist : dir * 0.4;
      const uz = cDist > 0.1 ? cdz / cDist : refPt.z >= 0 ? -0.9 : 0.9;
      const uLen = Math.hypot(ux, uz) || 1;
      pr.escapeLaneMid.x = clamp(
        pr.coverTargetPos.x + (ux / uLen) * 5.4,
        -PITCH_HALF_L + 3.5,
        PITCH_HALF_L - 3.5
      );
      pr.escapeLaneMid.z = clamp(
        pr.coverTargetPos.z + (uz / uLen) * 5.4,
        -PITCH_HALF_W + 2.5,
        PITCH_HALF_W - 2.5
      );
    }
  }

  // 5. Secondary Presser / Balance Lane-Cutter Selection (never a second CB if INV-DEF-1 stopper cap is active!)
  let bestSec: PlayerState | null = null;
  let bestSecDist = Infinity;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (
      p.team !== team ||
      p.role === PlayerRole.GK ||
      p.slideTimer > 0 ||
      p.id === pr.primaryId ||
      p.id === pr.coverDefenderId ||
      isPlayerSentOff(state, p.id)
    ) {
      continue;
    }
    if (team === TeamSide.HOME && !state.aiAutoPlayActive && p.id === state.controlledPlayerId) {
      continue;
    }
    // Enforce INV-DEF-1: never pull a second CB to press
    if (p.role === PlayerRole.CB && (bl.activeStopperId !== null || manualHomeCBPressing)) {
      continue;
    }
    const dLane = distXZ(p.pos, pr.escapeLaneMid);
    const cbPen = p.role === PlayerRole.CB ? 5.5 : 0;
    const secHyst = prevSecondaryId !== null && p.id === prevSecondaryId ? -1.4 : 0;
    if (dLane + cbPen + secHyst < bestSecDist) {
      bestSecDist = dLane + cbPen + secHyst;
      bestSec = p;
    }
  }

  if (bestSec) {
    pr.secondaryId = bestSec.id;
  }
}

// ============================================================================
// 5. CURVED +/-18 DEG COVER-SHADOW APPROACH GEOMETRY
// ============================================================================
export function computeCoverShadowApproachZeroGC(
  presser: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  out: Vec3
): Vec3 {
  const dir = getAttackDir(presser.team);
  const pr = getTeamPressing(rt, presser.team);
  const tac = getTeamTactics(rt, presser.team);
  let owner: PlayerState | null = null;
  if (state.ball.ownerId !== null) {
    for (let i = 0; i < state.players.length; i++) {
      if (state.players[i].id === state.ball.ownerId) {
        owner = state.players[i];
        break;
      }
    }
  }
  const dBall = distXZ(presser.pos, state.ball.pos);
  const ownerSpd = owner ? Math.hypot(owner.vel.x, owner.vel.z) : 0;
  // Predictive intercept lead: cut across a sprinting dribbler's path ahead of them instead of chasing their heel!
  const interceptLead = owner
    ? clamp(dBall / Math.max(9.5, ownerSpd + 6.5), 0.10, owner.isSprinting ? 0.34 : 0.24)
    : 0.10;
  const bx = state.ball.pos.x + (owner ? owner.vel.x * interceptLead : state.ball.vel.x * 0.08);
  const bz = state.ball.pos.z + (owner ? owner.vel.z * interceptLead : state.ball.vel.z * 0.08);

  // Active, non-passive engagement: step directly goal-side into the dribbler's path (0.08m..0.32m)
  const engagementDepth = dBall < 2.2 ? 0.08 : dBall < 4.5 ? 0.20 : 0.32;
  let targetX = bx - dir * engagementDepth;
  let targetZ = bz;

  // Curved +/-16 deg Cover-Shadow Press: shade the most dangerous central escape lane while closing down,
  // transitioning straight onto the ball inside 2.4m so pressing remains decisive AND blocks central pivots.
  let shadowOpp: PlayerState | null = null;
  if (pr.shadowTargetId && dBall >= 3.2) {
    for (let i = 0; i < state.players.length; i++) {
      if (state.players[i].id === pr.shadowTargetId) {
        shadowOpp = state.players[i];
        break;
      }
    }
  }

  if (shadowOpp && dBall >= 3.2) {
    const rayX = shadowOpp.pos.x - bx;
    const rayZ = shadowOpp.pos.z - bz;
    const rayLen = Math.hypot(rayX, rayZ) || 1;
    const uX = rayX / rayLen;
    const uZ = rayZ / rayLen;

    const movingDribblerDamp = owner !== null && !owner.isHoldingBall && ownerSpd > 3.2 ? 0.52 : 1.0;
    const shadowStep = clamp(dBall * 0.14, 0.28, 0.95) * movingDribblerDamp;
    const coneBias = Math.sin(COVER_SHADOW_HALF_ANGLE_RAD) * shadowStep;
    targetX = bx + uX * shadowStep * 0.42 - dir * 0.28;
    targetZ = bz + uZ * shadowStep * 0.52;

    // Touchline Pressing Trap: curve slightly from the inside to herd carrier toward the sideline!
    if (tac.pressTrapSide !== 0) {
      targetZ -= tac.pressTrapSide * coneBias * 0.65;
    } else if (Math.abs(bz) > PITCH_HALF_W * 0.42) {
      targetZ -= Math.sign(bz) * coneBias * 0.55;
    }
  } else if (dBall >= 1.8) {
    // Herd carrier outward away from goal center (Zone 14 protection)
    const blockInsideZ = -Math.sign(bz || 1) * clamp(dBall * 0.08, 0.08, 0.34);
    targetZ = bz + blockInsideZ;
  }

  out.x = clamp(targetX, -PITCH_HALF_L + 1.8, PITCH_HALF_L - 1.8);
  out.z = clamp(targetZ, -PITCH_HALF_W + 1.4, PITCH_HALF_W - 1.4);
  return out;
}

// ============================================================================
// 6. LAW-12 FOUL-SAFE TACKLE & SHOT-BLOCK ENGINE (SYMMETRIC HOME & AWAY)
// ============================================================================
export function evaluateLaw12SafeTackleZeroGC(
  p: PlayerState,
  owner: PlayerState | null,
  state: MatchEngineState,
  rt: AIBrainRuntime
): boolean {
  if (!owner || owner.isHoldingBall || p.tackleCooldown > 0 || p.slideTimer > 0) {
    return false;
  }

  const dir = getAttackDir(p.team);
  const ownGoalX = -dir * PITCH_HALF_L;
  const tac = getTeamTactics(rt, p.team);
  const dBall = distXZ(p.pos, state.ball.pos);
  const dOwner = distXZ(p.pos, owner.pos);
  const distFromOwnGoal = (owner.pos.x - ownGoalX) * dir;
  const insideOwnBox =
    distFromOwnGoal <= PENALTY_BOX_DEPTH + 0.2 &&
    Math.abs(owner.pos.z) <= PENALTY_BOX_WIDTH * 0.5 + 0.2;

  // Mirror refereeFSM.evaluateTackleContact behindDot geometry exactly:
  // behindDot > 0.58 => approaching from behind carrier's facing vector
  const toCarrierX = owner.pos.x - p.pos.x;
  const toCarrierZ = owner.pos.z - p.pos.z;
  const toCarrierLen = Math.hypot(toCarrierX, toCarrierZ) || 1;
  const behindDot =
    (toCarrierX / toCarrierLen) * Math.cos(owner.facing) +
    (toCarrierZ / toCarrierLen) * Math.sin(owner.facing);

  const shielded = isBallProtectedByBodyShield(owner, p, state.ball.pos);
  const ballExposedAhead =
    dBall <= dOwner + 0.18 || owner.isSprinting || owner.trapTimer > 0.1;

  // Check if human user on HOME is already making contact right on the carrier (never hesitate on free runners!)
  let userCoPressingOutsideBox = false;
  if (
    p.team === TeamSide.HOME &&
    !state.aiAutoPlayActive &&
    tac.preset === GameplayPreset.COMPETITIVE &&
    distFromOwnGoal > 18.0 &&
    dBall > 2.1 &&
    Math.hypot(owner.vel.x, owner.vel.z) <= 3.0
  ) {
    for (let i = 0; i < state.players.length; i++) {
      if (state.players[i].id === state.controlledPlayerId) {
        if (distXZ(state.players[i].pos, owner.pos) < 2.2) {
          userCoPressingOutsideBox = true;
        }
        break;
      }
    }
  }

  // Prioritize clean upright sprinting + Light Standing Tackle (96%+ of defensive challenges);
  // Slide tackles are reserved strictly for high-probability frontal shot blocks or desperate breakaway stops!
  const liveTackler = readLiveSkillsZeroGC(p);
  const inDangerZone = distFromOwnGoal <= PENALTY_BOX_DEPTH + 6.0;
  const standingRange = (inDangerZone ? 2.38 : 2.28) * Math.min(1.18, liveTackler.standingPokePriority);

  let teamSlidingCount = 0;
  for (let i = 0; i < state.players.length; i++) {
    const mate = state.players[i];
    if (mate.team === p.team && mate.slideTimer > 0) {
      teamSlidingCount++;
    }
  }

  const toBallUnitX = (state.ball.pos.x - p.pos.x) / Math.max(0.1, dBall);
  const toBallUnitZ = (state.ball.pos.z - p.pos.z) / Math.max(0.1, dBall);
  const defFacingBallDot =
    Math.cos(p.pelvisYaw) * toBallUnitX + Math.sin(p.pelvisYaw) * toBallUnitZ;

  // A. Heroic Frontal Shot-Block Slide Tackle (inside penalty-box danger zone when attacker winds up a shot!)
  const carrierShooting =
    owner.animAction === PlayerAnimAction.SHOOT ||
    (!state.aiAutoPlayActive &&
      owner.id === state.controlledPlayerId &&
      state.chargeIndicator.activeAction === ActionType.SHOOT &&
      state.chargeIndicator.power > 0.16);

  if (
    carrierShooting &&
    teamSlidingCount === 0 &&
    p.runCooldownTimer <= 0 &&
    defFacingBallDot >= 0.72 &&
    distFromOwnGoal < PENALTY_BOX_DEPTH + 2.5 &&
    (p.pos.x - owner.pos.x) * dir < 0.75 &&
    behindDot <= 0.12 &&
    dBall >= 1.35 &&
    dBall < 2.55
  ) {
    const blockLeadT = clamp(dBall / 10.0, 0.04, 0.14);
    p.runCooldownTimer = 8.5;
    performSlideTackle(
      state,
      p,
      state.ball.pos.x + owner.vel.x * blockLeadT - p.pos.x,
      state.ball.pos.z + owner.vel.z * blockLeadT - p.pos.z
    );
    return true;
  }

  // B. Primary Responsive Standing Tackle (upright sprint + crisp boot poke without sacrificing balance or whiffing on turf!)
  const canAttemptStanding =
    !userCoPressingOutsideBox &&
    dBall <= standingRange &&
    behindDot <= 0.72 &&
    (!shielded || owner.isSprinting || (behindDot < 0.44 && p.strength > 0.54 && ballExposedAhead));

  if (canAttemptStanding) {
    const pokeLeadT = clamp(dBall / 18.0, 0.03, 0.09);
    performLightStandingTackle(
      state,
      p,
      state.ball.pos.x + owner.vel.x * pokeLeadT - p.pos.x,
      state.ball.pos.z + owner.vel.z * pokeLeadT - p.pos.z
    );
    return true;
  }

  if (teamSlidingCount > 0 || p.runCooldownTimer > 0) return false;
  // Never dive into a ground slide while the carrier is already mid-kick/passing (causes whiff-slides past the ball!)
  if (owner.kickTimer > 0.02) return false;
  // Defender must be clearly facing the ball within ~42 deg to launch an open-field feet-first slide
  if (defFacingBallDot < 0.74) return false;

  // C. Rare Last-Ditch Breakaway Slide Tackle (INV-DEF-3 strict behindDot & box gates, accurate velocity lead)
  if (userCoPressingOutsideBox) return false;
  if (behindDot > 0.04 || (shielded && !owner.isSprinting) || !ballExposedAhead) return false;
  if (insideOwnBox && behindDot >= -0.05) return false;

  const carrierSpeed = Math.hypot(owner.vel.x, owner.vel.z);
  const tacklerSpeed = Math.hypot(p.vel.x, p.vel.z);
  const carrierBreakingTowardOwnGoal = (owner.vel.x * -dir) > 3.8;
  // Only slide if carrier is sprinting clear toward goal in final 28m AND defender cannot close upright!
  const desperateBreakawayEmergency =
    owner.isSprinting &&
    carrierBreakingTowardOwnGoal &&
    carrierSpeed > 7.4 &&
    distFromOwnGoal < PENALTY_BOX_DEPTH + 7.5 &&
    tacklerSpeed < carrierSpeed * 0.98;

  if (
    desperateBreakawayEmergency &&
    dBall > standingRange + 0.05 &&
    dBall <= 2.68 * Math.min(1.06, liveTackler.slideReachMult)
  ) {
    const slideCooldownBase =
      (state.difficulty === DifficultyLevel.WORLD_CLASS
        ? 10.5
        : state.difficulty === DifficultyLevel.SEMI_PRO
          ? 12.0
          : 14.0) / liveTackler.slideRecoveryMult;
    const slideLeadT = clamp(dBall / 9.2, 0.06, 0.19);
    p.runCooldownTimer = slideCooldownBase;
    performSlideTackle(
      state,
      p,
      state.ball.pos.x + owner.vel.x * slideLeadT - p.pos.x,
      state.ball.pos.z + owner.vel.z * slideLeadT - p.pos.z
    );
    return true;
  }

  return false;
}

// ============================================================================
// 7. ARC-SAFE BIOMECHANICAL STEERING (INV-DEF-2 & TG-1 ANTI-STALL + TIE-BREAK)
// ============================================================================
export function steerArcSafeZeroGC(
  p: PlayerState,
  targetX: number,
  targetZ: number,
  wantSprint: boolean,
  ballPos: Vec3,
  outTarget: Vec3
): { tx: number; tz: number; desiredPelvisYawOverride: number | undefined } {
  const dx = targetX - p.pos.x;
  const dz = targetZ - p.pos.z;
  const dist = Math.hypot(dx, dz);
  const speed = Math.hypot(p.vel.x, p.vel.z);

  let finalTx = targetX;
  let finalTz = targetZ;

  // Prevent >105 deg plant-and-cut brakingCutTimer stall when transitioning at >4.05 m/s
  if (speed > ARC_SAFE_SPEED_THRESHOLD && dist > 0.35 && p.brakingCutTimer <= 0) {
    const vHatX = p.vel.x / speed;
    const vHatZ = p.vel.z / speed;
    const dHatX = dx / dist;
    const dHatZ = dz / dist;
    const dot = vHatX * dHatX + vHatZ * dHatZ;

    if (dot < ARC_SAFE_DOT_TRIGGER) {
      // Turn Upgrade #8: Defensive Arc-Safe Turn-Direction Latch — prevents left/right arc alternation
      const realRt = getOrCreatePlayerRealismRuntime(p);
      const pSlot = getPlayerSlot(p);
      const cross = vHatX * dHatZ - vHatZ * dHatX;
      let turnSign: number;
      if (
        realRt.arcLatchTimer22[pSlot] > 0 &&
        realRt.arcSignLatch22[pSlot] !== 0 &&
        Math.abs(cross) < 0.42
      ) {
        turnSign = realRt.arcSignLatch22[pSlot];
      } else if (Math.abs(cross) > 1e-4) {
        turnSign = cross > 0 ? 1 : -1;
      } else {
        // Deterministic goal-side / center-field turn bias (zero per-tick chatter)
        const toCenterZ = -p.pos.z;
        const rightNormalZ = vHatX; // right-hand normal of (vHatX, vHatZ) is (-vHatZ, vHatX)
        turnSign = toCenterZ * rightNormalZ >= 0 ? 1 : -1;
      }
      realRt.arcSignLatch22[pSlot] = turnSign as -1 | 1;
      realRt.arcLatchTimer22[pSlot] = Math.max(realRt.arcLatchTimer22[pSlot], 0.24);

      const velAng = Math.atan2(vHatZ, vHatX);
      const clampedAng = velAng + turnSign * ARC_SAFE_MAX_RAD;
      const stepDist = dist < 3.6 ? Math.max(dist, 1.45) : Math.max(dist, 3.6);
      finalTx = clamp(p.pos.x + Math.cos(clampedAng) * stepDist, -PITCH_HALF_L + 1.8, PITCH_HALF_L - 1.8);
      finalTz = clamp(p.pos.z + Math.sin(clampedAng) * stepDist, -PITCH_HALF_W + 1.5, PITCH_HALF_W - 1.5);
    }
  }

  outTarget.x = finalTx;
  outTarget.y = 0;
  outTarget.z = finalTz;

  // Smooth ball-watching / side-on jockeying pelvis yaw when moving below sprint speed
  // Never force sideways pelvis while full-sprinting (preserves 100% propulsion envelope)
  let desiredPelvisYawOverride: number | undefined;
  if (!wantSprint && speed <= 3.8 && dist < 4.2) {
    const toBallAng = Math.atan2(ballPos.z - p.pos.z, ballPos.x - p.pos.x);
    const dir = getAttackDir(p.team);
    const retreatAng = dir === 1 ? Math.PI : 0;
    // Open hips smoothly between the ball (primary gaze) and retreat vector without jitter
    desiredPelvisYawOverride = wrapAngle(
      toBallAng + clamp(wrapAngle(retreatAng - toBallAng), -0.95, 0.95) * 0.34
    );
  }

  return { tx: finalTx, tz: finalTz, desiredPelvisYawOverride };
}

// ============================================================================
// 8. ZONAL COMPACTNESS, CUTBACK SCREEN, BACKLINE COHESION & REST-DEFENSE HOOK
// ============================================================================
export function updateSetPieceRecoveryTimers(
  state: MatchEngineState,
  rt: AIBrainRuntime,
  dt: number
): void {
  const sp = rt.activeSetPiece;
  if (sp) {
    if (sp.kind === 'CORNER' || sp.kind === 'DFK' || sp.kind === 'IDFK') {
      if (sp.team === TeamSide.HOME) rt.awaySetPieceRecoveryTimer = 2.2;
      else rt.homeSetPieceRecoveryTimer = 2.2;
    }
    return;
  }

  if (rt.homeSetPieceRecoveryTimer > 0) {
    const ballDistHome = state.ball.pos.x - -PITCH_HALF_L;
    if (ballDistHome > 24.0) rt.homeSetPieceRecoveryTimer = 0;
    else rt.homeSetPieceRecoveryTimer = Math.max(0, rt.homeSetPieceRecoveryTimer - dt);
  }
  if (rt.awaySetPieceRecoveryTimer > 0) {
    const ballDistAway = PITCH_HALF_L - state.ball.pos.x;
    if (ballDistAway > 24.0) rt.awaySetPieceRecoveryTimer = 0;
    else rt.awaySetPieceRecoveryTimer = Math.max(0, rt.awaySetPieceRecoveryTimer - dt);
  }
}

export function applyCompactnessCutbackAndRestDefenseZeroGC(
  p: PlayerState,
  teamHasBall: boolean,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  target: Vec3
): { intentOverride?: TacticalIntent; wantSprintOverride?: boolean } {
  const dir = getAttackDir(p.team);
  const ownGoalX = -dir * PITCH_HALF_L;
  const bl = getTeamBackline(rt, p.team);
  const tac = getTeamTactics(rt, p.team);
  const roleCfg = tac.rolesByShirt[p.shirtNumber];

  // A. IN-POSSESSION REST-DEFENSE (2+3 / 3+2 preventive counter-attack marking in FINAL_THIRD)
  if (teamHasBall) {
    const ballAtt = state.ball.pos.x * dir;
    const isRestDefender =
      p.role === PlayerRole.CB ||
      p.shirtNumber === 6 ||
      roleCfg?.role === FCIQRole.WIDE_BACK ||
      roleCfg?.role === FCIQRole.HOLDING ||
      roleCfg?.role === FCIQRole.DEEP_LYING_PLAYMAKER;

    if (isRestDefender && ballAtt > 24.0) {
      // Find nearest high-staying opponent counter-attack outlet (#9, #7, #11)
      let outlet: PlayerState | null = null;
      let bestDist = 18.0;
      for (let i = 0; i < state.players.length; i++) {
        const opp = state.players[i];
        if (opp.team === p.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) {
          continue;
        }
        // Only lock onto outlets staying high near halfway or in our half
        if (opp.pos.x * dir > 20.0) continue;
        const d = distXZ(target, opp.pos);
        if (d < bestDist) {
          bestDist = d;
          outlet = opp;
        }
      }

      if (outlet) {
        // Hold tight 2.6m goal-side preventive marking on the counter outlet without dragging past halfway+8.0m
        const restMinX = dir === 1 ? -PITCH_HALF_L + 8 : -8.0;
        const restMaxX = dir === 1 ? 8.0 : PITCH_HALF_L - 8;
        target.x = clamp(outlet.pos.x - dir * 2.6, restMinX, restMaxX);
        target.z = clamp(outlet.pos.z * 0.85 + state.ball.pos.z * 0.15, -PITCH_HALF_W + 3, PITCH_HALF_W - 3);
        return { intentOverride: TacticalIntent.COVER_ROTATION };
      }
    }
    return {};
  }

  // B. OUT-OF-POSSESSION: 1. Wide Horizontal Pitch Spread across 100.53m pitch with high ball-side awareness
  const activeFieldCount = countActiveFieldPlayers(state, p.team);
  const shortHandedScale = activeFieldCount < 10 ? 0.88 : 1.0;
  const maxHalfBlockW = 44.0 * shortHandedScale;
  const ballSideCenterZ = clamp(state.ball.pos.z * 0.18, -14.5, 14.5);
  const widthHoldScale = Math.abs(state.ball.pos.z) < 14.0 ? 0.98 : 0.94;
  const compactZ = clamp(
    ballSideCenterZ + (target.z - ballSideCenterZ) * (widthHoldScale * shortHandedScale),
    ballSideCenterZ - maxHalfBlockW,
    ballSideCenterZ + maxHalfBlockW
  );
  target.z = clamp(compactZ, -PITCH_HALF_W + 2.2, PITCH_HALF_W - 2.2);

  // 2. Backline Synchronization & Wide Cross-Expectation Alert
  const lineDistFromOwnGoal = (bl.targetLineX - ownGoalX) * dir;
  const ballDistFromOwnGoal = (state.ball.pos.x - ownGoalX) * dir;
  const isBacklineMember = p.role === PlayerRole.CB || p.role === PlayerRole.FB;
  const crossExpectAlert =
    bl.cutbackAlert || (ballDistFromOwnGoal <= 58.0 && Math.abs(state.ball.pos.z) > 15.0);

  if (
    ballDistFromOwnGoal > 28.0 &&
    Math.abs(state.ball.pos.z) < 16.0 &&
    (p.role === PlayerRole.WG || p.role === PlayerRole.FB) &&
    Math.abs(p.anchorZ) > 0.25
  ) {
    const sideSign = Math.sign(p.anchorZ * dir);
    const minDefWideZ = p.role === PlayerRole.WG ? 31.5 : 26.5;
    if (Math.abs(target.z) < minDefWideZ && !crossExpectAlert) {
      target.z = sideSign * (Math.abs(target.z) * 0.38 + minDefWideZ * 0.62);
    }
  }

  // 3. Early Defensive Cross-Expectation & Waiting in Box (CBs, far-side FB & #6 pre-position goal-side for crosses!)
  if (crossExpectAlert) {
    const ballFlank = Math.sign(state.ball.pos.z || 1);
    if (p.shirtNumber === 6 || roleCfg?.role === FCIQRole.HOLDING || roleCfg?.role === FCIQRole.DEEP_LYING_PLAYMAKER) {
      // #6 screens & waits in the penalty-spot / cutback danger pocket (14..16.5m from own goal)
      target.x = ownGoalX + dir * (bl.cutbackAlert ? 14.0 : 15.6);
      target.z = clamp(ballFlank * 2.6, -7.5, 7.5);
      const distSlot = Math.hypot(p.pos.x - target.x, p.pos.z - target.z);
      return {
        intentOverride: TacticalIntent.CUT_PASS_LANE,
        wantSprintOverride: distSlot > 2.6 && p.stamina > 22,
      };
    }
    if (p.role === PlayerRole.FB && p.id !== bl.activeStopperId) {
      const myFlank = Math.sign(p.anchorZ * dir);
      if (myFlank !== ballFlank) {
        // Far-side FB tucks in & waits at far-post goal-side of weak-side winger!
        let markX = ownGoalX + dir * 9.4;
        let markZ = -ballFlank * 6.6;
        for (let i = 0; i < state.players.length; i++) {
          const opp = state.players[i];
          if (opp.team === p.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
          if ((opp.pos.x - ownGoalX) * dir < 23.5 && opp.pos.z * (-ballFlank) > 2.5 && opp.pos.z * (-ballFlank) < 16.5) {
            markX = clamp(opp.pos.x - dir * 1.15, ownGoalX + dir * 6.8, ownGoalX + dir * 15.0);
            markZ = clamp(opp.pos.z * 0.85, -13.5, 13.5);
            break;
          }
        }
        target.x = markX;
        target.z = markZ;
        const distSlot = Math.hypot(p.pos.x - target.x, p.pos.z - target.z);
        return {
          intentOverride: TacticalIntent.COVER_ROTATION,
          wantSprintOverride: distSlot > 2.6 && p.stamina > 24,
        };
      }
    }
    if (p.role === PlayerRole.CB && p.id !== bl.activeStopperId) {
      // Near-post & central CBs track box striker/crashers goal-side and wait poised for incoming crosses!
      const mySign = p.shirtNumber === 4 ? 1 : -1;
      const isNearPostCb = mySign === ballFlank;
      let slotX = ownGoalX + dir * (isNearPostCb ? 8.6 : 10.2);
      let slotZ = isNearPostCb ? ballFlank * 3.8 : -ballFlank * 1.8;
      let bestOppDist = 7.8;
      for (let i = 0; i < state.players.length; i++) {
        const opp = state.players[i];
        if (opp.team === p.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
        const oppGoalDist = (opp.pos.x - ownGoalX) * dir;
        if (oppGoalDist > 23.0 || Math.abs(opp.pos.z) > 15.0) continue;
        const dZone = Math.hypot(opp.pos.x - slotX, opp.pos.z - slotZ);
        if (dZone < bestOppDist) {
          bestOppDist = dZone;
          slotX = clamp(opp.pos.x - dir * 1.15, ownGoalX + dir * 6.6, ownGoalX + dir * 15.5);
          slotZ = clamp(opp.pos.z + ballFlank * 0.35, -11.5, 11.5);
        }
      }
      target.x = slotX;
      target.z = slotZ;
      const distSlot = Math.hypot(p.pos.x - target.x, p.pos.z - target.z);
      return {
        intentOverride: TacticalIntent.COVER_ROTATION,
        wantSprintOverride: distSlot > 2.5 && p.stamina > 22,
      };
    }
  }

  if (isBacklineMember && lineDistFromOwnGoal > 12.0 && p.id !== bl.activeStopperId) {
    const lineAtt = bl.targetLineX * dir;
    const minAtt = lineAtt - (bl.offsideTrapTimer > 0.1 ? 0.85 : 1.15);
    const maxAtt = lineAtt + 1.45;
    const curAtt = target.x * dir;
    target.x = clamp(curAtt, minAtt, maxAtt) * dir;
    return {
      wantSprintOverride:
        bl.dropUrgency > 0.55 ||
        (bl.offsideTrapTimer > 0.25 && (target.x - p.pos.x) * dir > 2.8) ||
        Math.abs(p.pos.x - target.x) > 3.6,
    };
  }

  // 4. Vertical Inter-Line Separation & Anti-Box-Crowding Role Floors:
  // Preserves distinct Defense -> Midfield (#6 screening, #8/#10 staggered) -> Front 3 counter-outlet spacing!
  const lineAtt = bl.targetLineX * dir;
  if (p.role === PlayerRole.CM) {
    const isPivot6 = p.shirtNumber === 6 || roleCfg?.role === FCIQRole.HOLDING || roleCfg?.role === FCIQRole.DEEP_LYING_PLAYMAKER;
    const minMidFromGoalAtt = -PITCH_HALF_L + (ballDistFromOwnGoal > 18.0 ? 20.5 : 15.5);
    const minMidAtt = Math.max(lineAtt + (isPivot6 ? 6.2 : 9.2), minMidFromGoalAtt);
    const maxMidAtt = Math.max(minMidAtt + 4.5, lineAtt + (isPivot6 ? 12.0 : 16.5));
    const curAtt = target.x * dir;
    if (curAtt > maxMidAtt || curAtt < minMidAtt) {
      target.x = clamp(curAtt, minMidAtt, maxMidAtt) * dir;
    }
  } else if (p.role === PlayerRole.ST || p.role === PlayerRole.WG) {
    // Attackers stay higher ahead of the midfield line for counter outlets without dropping into a midfield pile
    const minFwdDistFromGoal = p.role === PlayerRole.ST ? 32.0 : 25.5;
    const minFwdAtt = Math.max(lineAtt + (p.role === PlayerRole.ST ? 16.0 : 13.5), -PITCH_HALF_L + minFwdDistFromGoal);
    const maxFwdAtt = Math.max(minFwdAtt + 2.0, lineAtt + 24.5);
    const curAtt = target.x * dir;
    if (curAtt < minFwdAtt || curAtt > maxFwdAtt) {
      target.x = clamp(curAtt, minFwdAtt, maxFwdAtt) * dir;
    }
  }

  // 5. Set-Piece Second-Ball Chaos Hold (prevent instant mass retreat to halfway)
  const spTimer =
    p.team === TeamSide.HOME ? rt.homeSetPieceRecoveryTimer : rt.awaySetPieceRecoveryTimer;
  if (spTimer > 0 && (p.role === PlayerRole.CB || p.role === PlayerRole.FB || p.shirtNumber === 6)) {
    const maxClearAtt = -PITCH_HALF_L + 17.5;
    if (target.x * dir > maxClearAtt) {
      target.x = maxClearAtt * dir;
    }
  }

  return {};
}

export function getSharedPressPointScratch(): Vec3 {
  return _scratchPressPt;
}

export function getSharedArcScratch(): Vec3 {
  return _scratchArcOut;
}
