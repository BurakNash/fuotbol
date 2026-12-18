import {
  FREE_KICK_WALL_DISTANCE,
  GOAL_HALF_W,
  PENALTY_ARC_RADIUS,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
} from '../constants';
import { clamp, getAttackDir } from '../physics';
import {
  ActionType,
  MatchEngineState,
  PlayerRole,
  PlayerState,
  RestartType,
  TacticalIntent,
  TeamSide,
  Vec3,
} from '../types';
import {
  computeAttackingSetPieceTarget,
  computeFluidAttackingTarget,
} from './attacking';
import { computePlayerArrivalTime } from './spatial';
import {
  AIBrainRuntime,
  BuildUpStyle,
  LineHeightRegime,
  MacroPhase,
  SetPieceKind,
  TeamTacticalProfile,
  regimeFromLineHeight,
} from './types';

export function updateSetPieceLatch(state: MatchEngineState, rt: AIBrainRuntime, dt: number): void {
  const ar = state.activeRestart;
  if (ar) {
    const kindMap: Record<RestartType, SetPieceKind> = {
      [RestartType.KICKOFF]: 'THROW_IN',
      [RestartType.THROW_IN]: 'THROW_IN',
      [RestartType.CORNER]: 'CORNER',
      [RestartType.GOAL_KICK]: 'GOAL_KICK',
      [RestartType.DFK]: 'DFK',
      [RestartType.IDFK]: 'IDFK',
      [RestartType.PK]: 'PK',
    };
    const kind = kindMap[ar.type];
    if (ar.type !== RestartType.KICKOFF) {
      rt.activeSetPiece = {
        kind,
        team: ar.team,
        takerId: ar.takerId,
        spot: { x: ar.spot.x, y: 0, z: ar.spot.z },
        timer: Math.max(0.25, ar.timer),
        restartType: ar.type,
      };
      rt.prevBanner = state.stats.lastEventBanner;
      return;
    }
  }

  const banner = state.stats.lastEventBanner;
  if (banner && banner !== rt.prevBanner) {
    let kind: SetPieceKind | null = null;
    if (banner.startsWith('Corner Kick')) kind = 'CORNER';
    else if (banner.startsWith('Throw-In')) kind = 'THROW_IN';
    else if (banner.startsWith('Goal Kick')) kind = 'GOAL_KICK';

    if (kind) {
      const team = banner.includes('Pulse XI') ? TeamSide.HOME : TeamSide.AWAY;
      rt.activeSetPiece = {
        kind,
        team,
        takerId: state.ball.ownerId,
        spot: { x: state.ball.pos.x, y: 0, z: state.ball.pos.z },
        timer: 1.65,
      };
      if (state.ball.ownerId) {
        const taker = state.players.find((p) => p.id === state.ball.ownerId);
        if (taker && taker.team === TeamSide.AWAY) {
          taker.aiDecisionTimer = Math.max(taker.aiDecisionTimer, 1.45);
        }
      }
    }
  }
  rt.prevBanner = banner;

  if (rt.activeSetPiece) {
    rt.activeSetPiece.timer -= dt;
    if (rt.activeSetPiece.timer <= 0 || state.ball.ownerId !== rt.activeSetPiece.takerId) {
      rt.activeSetPiece = null;
    }
  }
}

export function updateGegenpressState(state: MatchEngineState, rt: AIBrainRuntime, dt: number): void {
  const owner = state.ball.ownerId ? state.players.find((p) => p.id === state.ball.ownerId) || null : null;
  const currentTeam = owner ? owner.team : state.ball.lastTouchTeam;

  if (owner && currentTeam !== rt.prevPossessionTeam) {
    const lostTeam = rt.prevPossessionTeam;
    const lostDir = getAttackDir(lostTeam);
    const lostTac = lostTeam === TeamSide.HOME ? rt.homeTactics : rt.awayTactics;
    const triggerDepth = lostTac.pressMode === 'GEGENPRESS' ? -PITCH_HALF_L * 0.35 : PITCH_HALF_L * 0.2;

    // Attacking-40% (or opponent-half under GEGENPRESS) turnover triggers 5.5s collective counter-press
    if (state.ball.pos.x * lostDir > triggerDepth) {
      rt.gegenpressTeam = lostTeam;
      rt.gegenpressTimer = 5.5;
      rt.gegenpressOrigin.x = state.ball.pos.x;
      rt.gegenpressOrigin.z = state.ball.pos.z;
    }

    if (currentTeam !== TeamSide.HOME) {
      rt.playerLockedId = null;
    }
  }
  rt.prevPossessionTeam = currentTeam;

  if (rt.gegenpressTimer > 0) {
    rt.gegenpressTimer = Math.max(0, rt.gegenpressTimer - dt);
    if (rt.gegenpressTimer === 0 || (owner && owner.team === rt.gegenpressTeam)) {
      rt.gegenpressTeam = null;
      rt.gegenpressTimer = 0;
    }
  }
}

export function updateAdaptiveCoach(state: MatchEngineState, rt: AIBrainRuntime, dt: number): void {
  const ut = rt.userTendency;
  ut.windowTimer += dt;
  ut.totalTicks++;

  const owner = state.ball.ownerId ? state.players.find((p) => p.id === state.ball.ownerId) || null : null;
  if (owner && owner.team === TeamSide.HOME) {
    if (owner.pos.z < -12) ut.flankLeftSamples++;
    else if (owner.pos.z > 12) ut.flankRightSamples++;
    else ut.centralSamples++;
  }
  if (state.ball.lastTouchTeam === TeamSide.HOME && state.ball.passLineTimer > 0.7) {
    if (state.ball.activePassType === ActionType.THROUGH_BALL) ut.throughBallCount++;
    if (state.ball.activePassType === ActionType.LOB_PASS) ut.lobPassCount++;
  }

  if (ut.windowTimer < 15.0) return;

  const scoreDiffAway = state.stats.awayScore - state.stats.homeScore;
  const lateGame = state.stats.half === 2 && state.stats.halfClockSeconds > 180;
  const awayTac = rt.awayTactics;

  let targetHeight = 56;
  if (scoreDiffAway < 0) {
    targetHeight = lateGame ? 86 : 74;
    awayTac.buildUp = BuildUpStyle.COUNTER;
  } else if (scoreDiffAway > 0) {
    targetHeight = lateGame ? 28 : 42;
    awayTac.buildUp = BuildUpStyle.SHORT_PASSING;
  }

  if (ut.throughBallCount >= 4) targetHeight = Math.max(25, targetHeight - 12);

  if (ut.flankLeftSamples > ut.flankRightSamples * 1.45 && ut.flankLeftSamples > 40) {
    awayTac.pressTrapSide = -1;
  } else if (ut.flankRightSamples > ut.flankLeftSamples * 1.45 && ut.flankRightSamples > 40) {
    awayTac.pressTrapSide = 1;
  } else {
    awayTac.pressTrapSide = 0;
  }

  awayTac.lineHeight = clamp(targetHeight, 20, 92);
  awayTac.regime = regimeFromLineHeight(awayTac.lineHeight);

  if (ut.windowTimer >= 60.0) {
    ut.windowTimer = 0;
    ut.flankLeftSamples = 0;
    ut.flankRightSamples = 0;
    ut.centralSamples = 0;
    ut.throughBallCount = 0;
    ut.lobPassCount = 0;
  }
}

export function determineMacroPhase(
  team: TeamSide,
  teamHasBall: boolean,
  state: MatchEngineState,
  rt: AIBrainRuntime
): MacroPhase {
  if (rt.activeSetPiece) return MacroPhase.SET_PIECE;
  const dir = getAttackDir(team);
  const ballAtt = state.ball.pos.x * dir;

  if (teamHasBall) {
    if (ballAtt > PITCH_HALF_L * 0.32) return MacroPhase.FINAL_THIRD;
    return MacroPhase.BUILD_UP;
  }

  const tac = team === TeamSide.HOME ? rt.homeTactics : rt.awayTactics;
  if (rt.gegenpressTeam === team && rt.gegenpressTimer > 0) return MacroPhase.GEGENPRESS;
  if (tac.pressMode === 'GEGENPRESS' && ballAtt < PITCH_HALF_L * 0.35) return MacroPhase.GEGENPRESS;
  if (
    tac.pressMode === 'HIGH_PRESS' ||
    tac.pressMode === 'GEGENPRESS' ||
    tac.regime === LineHeightRegime.HIGH ||
    tac.regime === LineHeightRegime.AGGRESSIVE
  ) {
    return MacroPhase.HIGH_PRESS;
  }
  return MacroPhase.MID_BLOCK;
}

export function computeSetPieceTarget(
  p: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  out: Vec3
): boolean {
  const sp = rt.activeSetPiece;
  if (!sp || p.id === sp.takerId || p.role === PlayerRole.GK) return false;

  const isAttacking = p.team === sp.team;
  if (isAttacking && sp.kind !== 'PK') {
    if (computeAttackingSetPieceTarget(p, state, rt, out)) return true;
  }

  const dir = getAttackDir(p.team);
  const oppGoalX = dir * PITCH_HALF_L;
  const ownGoalX = -dir * PITCH_HALF_L;
  const sideSign = Math.sign(sp.spot.z || 1);

  if (sp.kind === 'CORNER') {
    if (isAttacking) {
      if (p.shirtNumber === 9) { out.x = oppGoalX - dir * 6.2; out.z = sideSign * 3.8; }
      else if (p.shirtNumber === 4) { out.x = oppGoalX - dir * 8.4; out.z = 0.0; }
      else if (p.shirtNumber === 5) { out.x = oppGoalX - dir * 7.8; out.z = -sideSign * 4.4; }
      else if (p.shirtNumber === 10) { out.x = oppGoalX - dir * 13.5; out.z = sideSign * 2.5; }
      else if (p.shirtNumber === 8) { out.x = oppGoalX - dir * 17.5; out.z = -sideSign * 2.5; }
      else if (p.shirtNumber === 7 || p.shirtNumber === 11) {
        out.x = oppGoalX - dir * 11.5;
        out.z = -sideSign * 8.5;
      } else if (p.shirtNumber === 2) {
        out.x = oppGoalX - dir * 18.0;
        out.z = sideSign * 11.0;
      } else {
        out.x = dir * 2.0;
        out.z = p.shirtNumber === 6 ? 5.5 : -5.5;
      }
    } else {
      if (p.shirtNumber === 4) { out.x = ownGoalX + dir * 5.2; out.z = sideSign * 3.2; }
      else if (p.shirtNumber === 5) { out.x = ownGoalX + dir * 5.4; out.z = -sideSign * 1.4; }
      else if (p.shirtNumber === 6) { out.x = ownGoalX + dir * 6.2; out.z = sideSign * 0.8; }
      else if (p.shirtNumber === 2 || p.shirtNumber === 3) {
        out.x = ownGoalX + dir * 8.8;
        out.z = (p.shirtNumber === 2 ? 1 : -1) * 4.6;
      } else if (p.shirtNumber === 8 || p.shirtNumber === 10) {
        out.x = ownGoalX + dir * 16.5;
        out.z = p.shirtNumber === 8 ? 3.5 : -3.5;
      } else if (p.shirtNumber === 9) {
        out.x = ownGoalX + dir * 34.0;
        out.z = 0;
      } else {
        out.x = ownGoalX + dir * 11.5;
        out.z = -sideSign * 6.5;
      }
    }
    return true;
  }

  if (sp.kind === 'GOAL_KICK' && isAttacking) {
    if (p.shirtNumber === 4 || p.shirtNumber === 5) {
      out.x = ownGoalX + dir * 13.5;
      out.z = (p.shirtNumber === 4 ? 1 : -1) * 11.0;
      return true;
    }
    if (p.shirtNumber === 6) {
      out.x = ownGoalX + dir * 21.0;
      out.z = 0;
      return true;
    }
  }

  if (sp.kind === 'THROW_IN' && isAttacking) {
    if (p.shirtNumber === 6 || p.shirtNumber === 8 || p.shirtNumber === 10) {
      out.x = clamp(sp.spot.x + dir * (p.shirtNumber === 6 ? -5.5 : 6.0), -PITCH_HALF_L + 4, PITCH_HALF_L - 4);
      out.z = clamp(sp.spot.z - sideSign * (p.shirtNumber === 6 ? 9.5 : 6.8), -PITCH_HALF_W + 3, PITCH_HALF_W - 3);
      return true;
    }
    if (p.role === PlayerRole.WG || p.role === PlayerRole.ST) {
      if (Math.sign(p.pos.z || 1) === sideSign || p.role === PlayerRole.ST) {
        out.x = clamp(sp.spot.x + dir * 13.0, -PITCH_HALF_L + 4, PITCH_HALF_L - 4);
        out.z = clamp(sp.spot.z - sideSign * 5.2, -PITCH_HALF_W + 2.5, PITCH_HALF_W - 2.5);
        return true;
      }
    }
  }

  if (sp.kind === 'DFK' || sp.kind === 'IDFK') {
    const atkDir = getAttackDir(sp.team);
    const targetGoalX = atkDir * PITCH_HALF_L;
    const toGoalX = targetGoalX - sp.spot.x;
    const toGoalZ = -sp.spot.z;
    const distGoal = Math.hypot(toGoalX, toGoalZ) || 1;
    const ux = toGoalX / distGoal;
    const uz = toGoalZ / distGoal;
    const px = -uz;
    const pz = ux;

    if (!isAttacking) {
      const wallIdx = state.activeRestart?.wallPlayerIds.indexOf(p.id) ?? -1;
      if (wallIdx >= 0) {
        const lateral = (wallIdx - 1.5) * 0.62;
        out.x = clamp(
          sp.spot.x + ux * FREE_KICK_WALL_DISTANCE + px * lateral,
          -PITCH_HALF_L + 1,
          PITCH_HALF_L - 1
        );
        out.z = clamp(
          sp.spot.z + uz * FREE_KICK_WALL_DISTANCE + pz * lateral,
          -PITCH_HALF_W + 1,
          PITCH_HALF_W - 1
        );
        return true;
      }
      // Enforce >= 9.15m standoff from free-kick spot
      const dx = p.pos.x - sp.spot.x;
      const dz = p.pos.z - sp.spot.z;
      const d = Math.hypot(dx, dz);
      if (d < FREE_KICK_WALL_DISTANCE + 0.6) {
        const pushX = d > 0.1 ? dx / d : ux;
        const pushZ = d > 0.1 ? dz / d : uz;
        out.x = clamp(sp.spot.x + pushX * (FREE_KICK_WALL_DISTANCE + 1.0), -PITCH_HALF_L + 1.5, PITCH_HALF_L - 1.5);
        out.z = clamp(sp.spot.z + pushZ * (FREE_KICK_WALL_DISTANCE + 1.0), -PITCH_HALF_W + 1.5, PITCH_HALF_W - 1.5);
        return true;
      }
      out.x = clamp(ownGoalX + dir * 13.0, -PITCH_HALF_L + 3, PITCH_HALF_L - 3);
      out.z = clamp(p.anchorZ * PITCH_HALF_W * 0.7 * dir, -PITCH_HALF_W + 2.5, PITCH_HALF_W - 2.5);
      return true;
    } else if (distGoal < 34.0) {
      if (p.shirtNumber === 9) { out.x = oppGoalX - dir * 10.5; out.z = 2.8; }
      else if (p.shirtNumber === 4) { out.x = oppGoalX - dir * 11.2; out.z = -3.0; }
      else if (p.shirtNumber === 5) { out.x = oppGoalX - dir * 12.0; out.z = 0; }
      else if (p.shirtNumber === 7 || p.shirtNumber === 11) {
        out.x = oppGoalX - dir * 13.5;
        out.z = p.shirtNumber === 7 ? 8.2 : -8.2;
      } else {
        out.x = clamp(sp.spot.x - dir * 6.5, -PITCH_HALF_L + 4, PITCH_HALF_L - 4);
        out.z = clamp(p.anchorZ * PITCH_HALF_W * 0.65 * dir, -PITCH_HALF_W + 2.5, PITCH_HALF_W - 2.5);
      }
      return true;
    }
  }

  if (sp.kind === 'PK') {
    const atkDir = getAttackDir(sp.team);
    const boxEdgeX = atkDir * (PITCH_HALF_L - PENALTY_BOX_DEPTH - 1.4);
    const laneZ = clamp(p.anchorZ * PITCH_HALF_W * 0.72 * dir, -14.5, 14.5);
    const distFromSpot = Math.hypot(boxEdgeX - sp.spot.x, laneZ - sp.spot.z);
    out.x =
      distFromSpot < PENALTY_ARC_RADIUS + 0.6
        ? sp.spot.x - atkDir * Math.sqrt(Math.max(1, (PENALTY_ARC_RADIUS + 1.0) ** 2 - laneZ ** 2))
        : boxEdgeX;
    out.z = laneZ;
    return true;
  }

  return false;
}

export function computeSweeperGKPosition(
  gk: PlayerState,
  state: MatchEngineState,
  _rt: AIBrainRuntime,
  out: Vec3
): void {
  const { ball, players } = state;
  const dir = getAttackDir(gk.team);
  const ownGoalX = -dir * PITCH_HALF_L;
  const bx = ball.pos.x;
  const bz = ball.pos.z;

  const vLx = ownGoalX - bx;
  const vLz = -GOAL_HALF_W - bz;
  const vRx = ownGoalX - bx;
  const vRz = GOAL_HALF_W - bz;
  const dL = Math.hypot(vLx, vLz) || 1;
  const dR = Math.hypot(vRx, vRz) || 1;
  const bisX = vLx / dL + vRx / dR;
  const bisZ = vLz / dL + vRz / dR;
  const bisLen = Math.hypot(bisX, bisZ) || 1;
  const bHatX = bisX / bisLen;
  const bHatZ = bisZ / bisLen;

  const ballDepthFromOwnGoal = (bx - ownGoalX) * dir;
  const owner = ball.ownerId ? players.find((p) => p.id === ball.ownerId) || null : null;
  const teamHasBall = owner ? owner.team === gk.team : ball.lastTouchTeam === gk.team;

  // Claim loose rebounds inside own penalty area (0.2..14.2m) OR sweep through-balls (14.2..26m) when GK arrives first
  const ballHorizSpd = Math.hypot(ball.vel.x, ball.vel.z);
  const inCloseBoxRebound =
    ballDepthFromOwnGoal >= 0.2 &&
    ballDepthFromOwnGoal <= 14.2 &&
    Math.abs(bz) < PENALTY_BOX_WIDTH * 0.44 &&
    ballHorizSpd < 12.5;
  if (
    ball.ownerId === null &&
    ball.pos.y <= 1.65 &&
    (inCloseBoxRebound || (ballDepthFromOwnGoal > 14.2 && ballDepthFromOwnGoal < 26.0))
  ) {
    const tGk = computePlayerArrivalTime(gk, bx, bz, state);
    let minOppT = 99;
    for (let i = 0; i < players.length; i++) {
      const opp = players[i];
      if (opp.team === gk.team) continue;
      const tOpp = computePlayerArrivalTime(opp, bx, bz, state);
      if (tOpp < minOppT) minOppT = tOpp;
    }
    const margin = inCloseBoxRebound ? -0.10 : 0.35;
    if (tGk < minOppT - margin || (inCloseBoxRebound && Math.hypot(bx - gk.pos.x, bz - gk.pos.z) < 4.2)) {
      out.x = bx;
      out.z = bz;
      return;
    }
  }

  let advance = 2.4;
  if (teamHasBall) {
    advance = clamp(3.5 + (ballDepthFromOwnGoal / PITCH_HALF_L) * 5.2, 3.0, 14.2);
  } else if (ballDepthFromOwnGoal > 40) {
    advance = clamp(3.2 + (ballDepthFromOwnGoal - 40) * 0.18, 3.2, 11.2);
  } else if (ballDepthFromOwnGoal < 22) {
    advance = clamp(2.0 + (22 - ballDepthFromOwnGoal) * 0.16, 2.0, 4.8);
  }

  const zIntersect = GOAL_HALF_W * ((dR - dL) / (dR + dL));
  let targetX = ownGoalX + dir * advance;
  let targetZ = clamp(
    zIntersect - (bHatZ / (Math.abs(bHatX) || 0.25)) * advance,
    -GOAL_HALF_W + 0.45,
    GOAL_HALF_W - 0.45
  );

  // Back-post 2/3 blend during wide final-third attacks (|z| > 16m)
  if (!teamHasBall && ballDepthFromOwnGoal < 24 && Math.abs(bz) > 16.0) {
    const backPostZ = -Math.sign(bz) * 0.65;
    targetZ = targetZ * 0.35 + backPostZ * 0.65;
    targetX = ownGoalX + dir * 2.5;
  }

  out.x = targetX;
  out.z = targetZ;
}

export function computeFCIQPositionalTarget(
  p: PlayerState,
  teamHasBall: boolean,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  out: Vec3
): { wantSprint: boolean; intent: TacticalIntent; candidateForCall: boolean } {
  if (teamHasBall) {
    return computeFluidAttackingTarget(p, state, rt, out);
  }

  const { ball } = state;
  const dir = getAttackDir(p.team);
  const tac: TeamTacticalProfile = p.team === TeamSide.HOME ? rt.homeTactics : rt.awayTactics;
  const ballNormX = (ball.pos.x / PITCH_HALF_L) * dir;
  const lineShiftNorm = (tac.lineHeight - 50) * 0.22;

  let tx =
    p.anchorX * PITCH_HALF_L * 0.88 * dir +
    dir * (ballNormX * 21.5 + lineShiftNorm);
  let tz = p.anchorZ * PITCH_HALF_W * 0.95 * dir;

  const pressDepthShift =
    tac.pressMode === 'LOW_BLOCK'
      ? -9.5
      : tac.pressMode === 'HIGH_PRESS'
        ? 5.5
        : tac.pressMode === 'GEGENPRESS'
          ? 7.8
          : 0;
  tx += dir * pressDepthShift;
  const trapBias = tac.pressTrapSide * 3.0;
  // Preserve wide lateral formation spread across 100.53m pitch while shifting intelligently with ball awareness
  tz = clamp(tz * 0.91 + ball.pos.z * 0.09 + trapBias, -PITCH_HALF_W + 2.4, PITCH_HALF_W - 2.4);
  if (tac.regime === LineHeightRegime.AGGRESSIVE && p.stamina < 35) {
    tx -= dir * 8.0;
  }

  out.x = clamp(tx, -PITCH_HALF_L + 2.5, PITCH_HALF_L - 2.5);
  out.z = clamp(tz, -PITCH_HALF_W + 2.0, PITCH_HALF_W - 2.0);
  return { wantSprint: false, intent: TacticalIntent.POSITIONAL, candidateForCall: false };
}
