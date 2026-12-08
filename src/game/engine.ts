import {
  BALL_RADIUS,
  DIFFICULTY_CONFIGS,
  FORMATION_433,
  GOAL_HALF_W,
  HALF_DURATION_SECONDS,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PLAYER_RADIUS,
} from './constants';
import {
  clamp,
  distXZ,
  evaluateActiveSlideSweep,
  evaluatePassLaneBlockPenalty,
  findBestPassTarget,
  getAttackDir,
  getEffectiveMaxSpeed,
  isBallProtectedByBodyShield,
  performBallAction,
  performGoalkeeperDistribution,
  performHeaderAction,
  performLightStandingTackle,
  performSlideTackle,
  stepBallPhysics,
  triggerPlayerAnim,
  updateBallCarrierShielding,
  updatePlayerStaminaAndVertical,
  wrapAngle,
} from './physics';
import {
  ActionType,
  BallState,
  DifficultyLevel,
  InputSnapshot,
  MatchEngineState,
  MatchPhase,
  PlayerAnimAction,
  PlayerRole,
  PlayerState,
  SoundEvents,
  TacticalIntent,
  TeamSide,
  Vec3,
} from './types';

function createEmptySounds(): SoundEvents {
  return {
    kickLight: false,
    kickHeavy: false,
    kickLob: false,
    headerThud: false,
    slideTurf: false,
    bodyThud: false,
    whistleShort: false,
    whistleLong: false,
    postHit: false,
    goalCheer: false,
    crowdSwell: false,
  };
}

export function createTeamPlayers(team: TeamSide): PlayerState[] {
  const dir = getAttackDir(team);
  const isHome = team === TeamSide.HOME;
  return FORMATION_433.map((slot, idx) => {
    const worldX = slot.normX * (PITCH_HALF_L * 0.96) * dir;
    const worldZ = slot.normZ * (PITCH_HALF_W * 0.88) * dir;
    return {
      id: `${team}_${slot.shirtNumber}`,
      index: idx,
      shirtNumber: slot.shirtNumber,
      name: isHome ? slot.homeName : slot.awayName,
      role: slot.role,
      team,
      anchorX: slot.normX,
      anchorZ: slot.normZ,
      pos: { x: worldX, y: 0, z: worldZ },
      vel: { x: 0, y: 0, z: 0 },
      jumpVelY: 0,
      facing: dir === 1 ? 0 : Math.PI,
      turnRate: 0,
      baseSpeed: slot.baseSpeed,
      massKg: isHome ? slot.homeMassKg : slot.awayMassKg,
      strength: isHome ? slot.homeStrength : slot.awayStrength,
      passPower: slot.passPower,
      shotPower: slot.shotPower,
      stamina: 100,
      trailingStamina: 100,
      isSprinting: false,
      isHoldingBall: false,
      gkHoldTimer: 0,
      shielding: 0,
      shieldRivalAngle: dir === 1 ? Math.PI : 0,
      jostleImpulse: 0,
      slideTimer: 0,
      slideDirX: dir,
      slideDirZ: 0,
      stumbleTimer: 0,
      tacticalIntent: TacticalIntent.POSITIONAL,
      callForBallTimer: 0,
      callArmSide: idx % 2 === 0 ? 1 : -1,
      runCooldownTimer: (idx * 0.45) % 2.4,
      trackedOpponentId: null,
      scanTimer: 0,
      scanPhase: idx * 1.15,
      plantTimer: 0,
      trapStyle: 'foot',
      settledAtTarget: true,
      stridePhase: (idx * 0.7) % (Math.PI * 2),
      animAction: PlayerAnimAction.NONE,
      animTimer: 0,
      animDuration: 0.4,
      kickTimer: 0,
      headerTimer: 0,
      trapTimer: 0,
      tackleCooldown: 0,
      diveTimer: 0,
      diveDir: 0,
      aiDecisionTimer: (idx * 0.08) % 0.36,
      aiTargetPos: { x: worldX, y: 0, z: worldZ },
    };
  });
}

export function arrangeKickoffPositions(state: MatchEngineState): void {
  const { players, kickoffTeam, ball } = state;
  ball.pos = { x: 0, y: BALL_RADIUS, z: 0 };
  ball.vel = { x: 0, y: 0, z: 0 };
  ball.spin = { x: 0, y: 0, z: 0 };
  ball.impactDeform = 0;
  ball.ownerId = null;
  ball.targetReceiverId = null;
  ball.aerialLandingPos = null;
  ball.activePassType = null;
  ball.passLineTimer = 0;

  state.chargeIndicator = {
    activeAction: null,
    power: 0,
    lockedPower: 0,
    flashTimer: 0,
  };

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    const dir = getAttackDir(p.team);
    let x = p.anchorX * (PITCH_HALF_L * 0.94) * dir;
    let z = p.anchorZ * (PITCH_HALF_W * 0.85) * dir;

    if (dir === 1 && x > -1.5) {
      x = p.team === kickoffTeam && p.role === PlayerRole.ST ? -0.4 : -3.5 - (p.index % 3) * 2.2;
    } else if (dir === -1 && x < 1.5) {
      x = p.team === kickoffTeam && p.role === PlayerRole.ST ? 0.4 : 3.5 + (p.index % 3) * 2.2;
    }

    if (p.team === kickoffTeam && p.role === PlayerRole.ST) {
      z = 0;
      ball.ownerId = p.id;
      ball.lastTouchTeam = p.team;
      ball.lastTouchPlayerId = p.id;
    }

    p.pos = { x, y: 0, z };
    p.vel = { x: 0, y: 0, z: 0 };
    p.jumpVelY = 0;
    p.facing = dir === 1 ? 0 : Math.PI;
    p.turnRate = 0;
    p.isSprinting = false;
    p.isHoldingBall = false;
    p.gkHoldTimer = 0;
    p.shielding = 0;
    p.jostleImpulse = 0;
    p.slideTimer = 0;
    p.stumbleTimer = 0;
    p.tacticalIntent = TacticalIntent.POSITIONAL;
    p.callForBallTimer = 0;
    p.trackedOpponentId = null;
    p.scanTimer = p.team === kickoffTeam && p.role === PlayerRole.ST ? 0.55 : 0;
    p.plantTimer = 0;
    p.trapStyle = 'foot';
    p.settledAtTarget = true;
    p.animAction = PlayerAnimAction.NONE;
    p.animTimer = 0;
    p.kickTimer = 0;
    p.headerTimer = 0;
    p.trapTimer = 0;
    p.diveTimer = 0;
    p.aiTargetPos = { x, y: 0, z };
  }

  const homeSt = players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST);
  if (homeSt) {
    state.controlledPlayerId = homeSt.id;
  }
}

export function createInitialMatchState(
  difficulty: DifficultyLevel = DifficultyLevel.SEMI_PRO
): MatchEngineState {
  const homePlayers = createTeamPlayers(TeamSide.HOME);
  const awayPlayers = createTeamPlayers(TeamSide.AWAY);
  const players = [...homePlayers, ...awayPlayers];

  const ball: BallState = {
    pos: { x: 0, y: BALL_RADIUS, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    spin: { x: 0, y: 0, z: 0 },
    impactDeform: 0,
    ownerId: null,
    lastTouchTeam: TeamSide.HOME,
    lastTouchPlayerId: null,
    stealImmunityTimer: 0,
    activePassType: null,
    passLineTimer: 0,
    passOrigin: { x: 0, y: BALL_RADIUS, z: 0 },
    passTarget: { x: 0, y: BALL_RADIUS, z: 0 },
    aerialLandingPos: null,
    targetReceiverId: null,
  };

  const state: MatchEngineState = {
    players,
    ball,
    stats: {
      homeScore: 0,
      awayScore: 0,
      half: 1,
      halfClockSeconds: 0,
      homePossessionTicks: 1,
      awayPossessionTicks: 1,
      homeShots: 0,
      awayShots: 0,
      homePasses: 0,
      awayPasses: 0,
      homeHeaders: 0,
      awayHeaders: 0,
      homeTackles: 0,
      awayTackles: 0,
      lastEventBanner: 'Kick Off — 1st Half',
      bannerTimer: 1.2,
    },
    phase: MatchPhase.LIVE,
    phaseTimer: 0,
    kickoffTeam: TeamSide.HOME,
    controlledPlayerId: homePlayers[10].id,
    bestPassTargetId: null,
    chargeIndicator: {
      activeAction: null,
      power: 0,
      lockedPower: 0,
      flashTimer: 0,
    },
    difficulty,
    hitstopTimer: 0,
    cameraTrauma: 0,
    goalNetRipple: { side: null, timer: 0 },
    slideSprayEvent: { x: 0, z: 0, active: false },
    sounds: createEmptySounds(),
  };

  arrangeKickoffPositions(state);
  state.sounds.whistleShort = true;
  return state;
}

export function startSecondHalf(state: MatchEngineState): void {
  state.stats.half = 2;
  state.stats.halfClockSeconds = 0;
  state.kickoffTeam = TeamSide.AWAY;
  state.phase = MatchPhase.LIVE;
  state.phaseTimer = 0;
  for (let i = 0; i < state.players.length; i++) {
    state.players[i].stamina = clamp(state.players[i].stamina + 28, 0, 100);
    state.players[i].trailingStamina = state.players[i].stamina;
  }
  arrangeKickoffPositions(state);
  state.stats.lastEventBanner = 'Kick Off — 2nd Half';
  state.stats.bannerTimer = 1.4;
  state.sounds.whistleShort = true;
}

/** Smoothly rotates player facing with realistic angular momentum & banking turnRate */
function updatePlayerFacingSmooth(p: PlayerState, desiredAngle: number, dt: number): void {
  const diff = wrapAngle(desiredAngle - p.facing);
  const maxTurnSpeed = 8.4;
  const step = clamp(diff * 9.0, -maxTurnSpeed, maxTurnSpeed);
  p.turnRate += (step - p.turnRate) * (1 - Math.exp(-11 * dt));
  p.facing = wrapAngle(p.facing + p.turnRate * dt);
}

interface TacticalContext {
  homeOffsideLineX: number;
  awayOffsideLineX: number;
  gkHoldingTeam: TeamSide | null;
  homePrimaryPresserId: string | null;
  homeSecondaryMarkerId: string | null;
  awayPrimaryPresserId: string | null;
  awaySecondaryMarkerId: string | null;
  /** Maps defenderId -> opponentRunnerId for defenders tracking run-throughs & hand-raising callers! */
  defenderRunnerMap: Map<string, string>;
  /** Tracks whether a flank fullback is actively overlapping so wingers/CMs logically rotate! */
  homeOverlapFlankSign: number; // -1, 0, or 1
  awayOverlapFlankSign: number; // -1, 0, or 1
}

/**
 * Builds the global symmetric Tactical Brain snapshot for BOTH teams:
 * - Computes live offside lines
 * - Assigns 1st Presser & 2nd Passing-Lane Cutter
 * - Detects opponents making RUN_THROUGH / OVERLAP_RUN or raising their hand (callForBallTimer > 0),
 *   assigning responsible defenders to track those dangerous runs!
 * - Tracks overlapping fullbacks so same-side wingers & midfielders dynamically interchange positions!
 */
function buildTacticalContext(
  state: MatchEngineState,
  controlledId: string
): TacticalContext {
  const { players, ball } = state;
  let homeDeepestX = 0;
  let awayDeepestX = 0;
  let gkHoldingTeam: TeamSide | null = null;
  let homeOverlapFlankSign = 0;
  let awayOverlapFlankSign = 0;

  const ballOwner = ball.ownerId ? players.find((o) => o.id === ball.ownerId) || null : null;
  const possessionTeam = ballOwner ? ballOwner.team : ball.lastTouchTeam;

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.isHoldingBall && p.role === PlayerRole.GK) {
      gkHoldingTeam = p.team;
    }
    if (p.role === PlayerRole.GK) continue;
    if (p.team === TeamSide.HOME) {
      if (p.pos.x < homeDeepestX) homeDeepestX = p.pos.x;
      if (p.role === PlayerRole.FB && p.pos.x > 4) {
        homeOverlapFlankSign = Math.sign(p.pos.z || p.anchorZ);
      }
    } else {
      if (p.pos.x > awayDeepestX) awayDeepestX = p.pos.x;
      if (p.role === PlayerRole.FB && p.pos.x < -4) {
        awayOverlapFlankSign = Math.sign(p.pos.z || -p.anchorZ);
      }
    }
  }

  const refPt = ball.aerialLandingPos || ball.pos;

  const rankDefenders = (team: TeamSide, excludeId: string | null): string[] => {
    const list: { id: string; score: number }[] = [];
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (p.team !== team || p.role === PlayerRole.GK || p.id === excludeId || p.slideTimer > 0) {
        continue;
      }
      const d = distXZ(p.pos, refPt);
      const dir = getAttackDir(team);
      const isGoalSide = (p.pos.x - refPt.x) * dir < 1.5 ? -1.4 : 1.2;
      list.push({ id: p.id, score: d + isGoalSide });
    }
    list.sort((a, b) => a.score - b.score);
    return list.map((item) => item.id);
  };

  const homeRanked = rankDefenders(TeamSide.HOME, controlledId);
  const awayRanked = rankDefenders(TeamSide.AWAY, null);

  // Defensive Brain: Detect active opponent runners & hand-raising callers and assign trackers!
  const defenderRunnerMap = new Map<string, string>();
  const defendingTeam = possessionTeam === TeamSide.HOME ? TeamSide.AWAY : TeamSide.HOME;
  const primaryPresserId =
    defendingTeam === TeamSide.HOME ? homeRanked[0] || null : awayRanked[0] || null;

  const dangerousRunners = players.filter(
    (att) =>
      att.team === possessionTeam &&
      att.id !== ball.ownerId &&
      att.role !== PlayerRole.GK &&
      (att.tacticalIntent === TacticalIntent.RUN_THROUGH ||
        att.tacticalIntent === TacticalIntent.OVERLAP_RUN ||
        att.callForBallTimer > 0 ||
        Math.hypot(att.vel.x, att.vel.z) > 4.9)
  );

  const usedDefenders = new Set<string>();
  if (primaryPresserId) usedDefenders.add(primaryPresserId);
  if (defendingTeam === TeamSide.HOME) usedDefenders.add(controlledId);

  for (let r = 0; r < dangerousRunners.length; r++) {
    const runner = dangerousRunners[r];
    let bestDef: PlayerState | null = null;
    let bestDist = 13.5;

    for (let i = 0; i < players.length; i++) {
      const def = players[i];
      if (
        def.team !== defendingTeam ||
        usedDefenders.has(def.id) ||
        def.role === PlayerRole.GK ||
        def.slideTimer > 0
      ) {
        continue;
      }
      // Defenders (CB, FB, #6 DM) prioritize tracking runners in behind!
      if (
        def.role !== PlayerRole.CB &&
        def.role !== PlayerRole.FB &&
        def.shirtNumber !== 6 &&
        def.role !== PlayerRole.CM
      ) {
        continue;
      }
      const d = distXZ(def.pos, runner.pos);
      if (d < bestDist) {
        bestDist = d;
        bestDef = def;
      }
    }

    if (bestDef) {
      usedDefenders.add(bestDef.id);
      defenderRunnerMap.set(bestDef.id, runner.id);
    }
  }

  return {
    homeOffsideLineX: Math.min(-6, homeDeepestX),
    awayOffsideLineX: Math.max(6, awayDeepestX),
    gkHoldingTeam,
    homePrimaryPresserId: homeRanked[0] || null,
    homeSecondaryMarkerId: homeRanked[1] || null,
    awayPrimaryPresserId: awayRanked[0] || null,
    awaySecondaryMarkerId: awayRanked[1] || null,
    defenderRunnerMap,
    homeOverlapFlankSign,
    awayOverlapFlankSign,
  };
}

/** Measures nearest opponent distance around a pitch coordinate (space openness) */
function measureOpenSpaceAt(pt: Vec3, friendlyTeam: TeamSide, players: PlayerState[]): number {
  let minOppDist = 99;
  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (opp.team === friendlyTeam) continue;
    const d = Math.hypot(opp.pos.x - pt.x, opp.pos.z - pt.z);
    if (d < minOppDist) minOppDist = d;
  }
  return minOppDist;
}

/** Computes closest intercept point on a moving loose ball's trajectory if reachable */
function computePassRayIntercept(p: PlayerState, ball: BallState): Vec3 | null {
  const bSpd = Math.hypot(ball.vel.x, ball.vel.z);
  if (bSpd < 3.0 || ball.pos.y > 1.9) return null;

  const dirX = ball.vel.x / bSpd;
  const dirZ = ball.vel.z / bSpd;
  const relX = p.pos.x - ball.pos.x;
  const relZ = p.pos.z - ball.pos.z;
  const proj = relX * dirX + relZ * dirZ;
  if (proj < 0.8 || proj > 22) return null;

  const closestX = ball.pos.x + dirX * proj;
  const closestZ = ball.pos.z + dirZ * proj;
  const perpDist = Math.hypot(p.pos.x - closestX, p.pos.z - closestZ);

  const timeBall = proj / bSpd;
  const timePlayer = perpDist / (p.baseSpeed * 1.42);
  if (perpDist < 5.2 && timePlayer <= timeBall + 0.28) {
    return {
      x: clamp(closestX, -PITCH_HALF_L + 1.5, PITCH_HALF_L - 1.5),
      y: 0,
      z: clamp(closestZ, -PITCH_HALF_W + 1.5, PITCH_HALF_W - 1.5),
    };
  }
  return null;
}

/**
 * Symmetric High-IQ Football Brain for AI Ball Carrier:
 * - Handles Goalkeeper hand-cradle scanning & throw/punt distribution
 * - Engages realistic body-weight Ball Covering (shielding) when pressed closely by a rival!
 * - Uses W-equivalent explosive sprint dribbling when breaking into open turf corridors
 * - Reads teammates raising their hand (`callForBallTimer > 0`) or making `RUN_THROUGH` runs,
 *   checks if opposing defenders tracked them, and delivers accurately weighted FIFA power passes!
 */
function updateAIBallCarrier(
  p: PlayerState,
  state: MatchEngineState,
  dt: number
): void {
  const { players } = state;
  const cfg = DIFFICULTY_CONFIGS[state.difficulty];
  const dir = getAttackDir(p.team);
  const ownGoalX = -dir * PITCH_HALF_L;
  const oppGoalX = dir * PITCH_HALF_L;

  p.callForBallTimer = 0;
  p.tacticalIntent = TacticalIntent.POSITIONAL;

  // 1. Goalkeeper Holding Ball in Both Hands inside 18-Yard Box!
  if (p.role === PlayerRole.GK && p.isHoldingBall) {
    p.gkHoldTimer -= dt;
    p.animAction = PlayerAnimAction.GK_HOLD;
    p.animTimer = Math.max(0.2, p.gkHoldTimer);
    p.animDuration = 1.6;

    const boxEdgeX = ownGoalX + dir * 12.2;
    const targetZ = clamp(p.pos.z * 0.7, -8, 8);
    steerPlayerToward(p, boxEdgeX, targetZ, false, 0.85, dt);
    updatePlayerFacingSmooth(p, dir === 1 ? 0 : Math.PI, dt);

    if (p.gkHoldTimer <= 0) {
      let bestThrowMate: PlayerState | null = null;
      let bestThrowScore = -Infinity;
      for (let i = 0; i < players.length; i++) {
        const mate = players[i];
        if (mate.team !== p.team || mate.id === p.id) continue;
        const d = distXZ(p.pos, mate.pos);
        if (d < 7 || d > 28) continue;
        const space = measureOpenSpaceAt(mate.pos, p.team, players);
        const { penalty } = evaluatePassLaneBlockPenalty(p.pos, mate.pos, p.team, players);
        const callBonus = mate.callForBallTimer > 0 ? 4.0 : 0;
        const score = space * 3.2 - penalty * 2.5 - Math.abs(d - 16) * 0.4 + callBonus;
        if (space > 5.0 && penalty < 2.0 && score > bestThrowScore) {
          bestThrowScore = score;
          bestThrowMate = mate;
        }
      }

      if (bestThrowMate) {
        const d = distXZ(p.pos, bestThrowMate.pos);
        performGoalkeeperDistribution(
          state,
          p,
          'throw',
          bestThrowMate.pos.x - p.pos.x,
          bestThrowMate.pos.z - p.pos.z,
          clamp(d / 26, 0.3, 0.9)
        );
      } else {
        performGoalkeeperDistribution(
          state,
          p,
          'punt',
          dir,
          (p.index % 2 === 0 ? 1 : -1) * 0.25,
          0.82
        );
      }
    }
    return;
  }

  p.aiDecisionTimer -= dt;
  const distToOppGoal = Math.hypot(oppGoalX - p.pos.x, p.pos.z);

  // 2. Evaluate Dribble Corridors + Close-Quarters Ball Covering & Composed "Control & Look Around" Tempo!
  const baseGoalAngle = Math.atan2(-p.pos.z * 0.35, oppGoalX - p.pos.x);
  const candidateOffsets = [0, 0.48, -0.48, 0.98, -0.98, 1.55, -1.55];
  let bestCorridorAngle = baseGoalAngle;
  let bestCorridorScore = -Infinity;
  let closestDefDist = 99;
  let closestDef: PlayerState | null = null;

  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (opp.team === p.team) continue;
    const d = distXZ(p.pos, opp.pos);
    if (d < closestDefDist) {
      closestDefDist = d;
      closestDef = opp;
    }
  }

  for (let c = 0; c < candidateOffsets.length; c++) {
    const ang = baseGoalAngle + candidateOffsets[c];
    const probeX = p.pos.x + Math.cos(ang) * 4.5;
    const probeZ = p.pos.z + Math.sin(ang) * 4.5;
    if (Math.abs(probeZ) > PITCH_HALF_W - 2.2 || Math.abs(probeX) > PITCH_HALF_L - 1.8) {
      continue;
    }
    const clearance = measureOpenSpaceAt({ x: probeX, y: 0, z: probeZ }, p.team, players);
    const forwardProgress = Math.cos(ang) * dir * 2.5;
    const turnCost = Math.abs(wrapAngle(ang - p.facing)) * 0.95;
    let shieldSafetyBonus = 0;
    if (closestDef && closestDefDist < 2.35) {
      const awayAng = Math.atan2(p.pos.z - closestDef.pos.z, p.pos.x - closestDef.pos.x);
      shieldSafetyBonus = Math.cos(wrapAngle(ang - awayAng)) * 4.4 * p.strength;
    }
    const corridorScore =
      Math.min(clearance, 9) * 2.2 + forwardProgress - turnCost + shieldSafetyBonus;
    if (corridorScore > bestCorridorScore) {
      bestCorridorScore = corridorScore;
      bestCorridorAngle = ang;
    }
  }

  // Real-Soccer Composure: When settling a first-touch trap OR actively scanning the pitch ("look around"),
  // players don't sprint non-stop — they cushion the ball, slow down/pause on planted cleats, and survey!
  const inSafeBuildUpZone = closestDefDist > 2.55 && distToOppGoal > 14.5;
  if ((p.trapTimer > 0 || p.scanTimer > 0.08) && inSafeBuildUpZone) {
    p.isSprinting = false;
    // Gentle composed walking touch or stationary pivot while looking around left & right
    const composeSpd = p.trapTimer > 0.12 ? 0.35 : 0.95;
    const targetVx = Math.cos(bestCorridorAngle) * composeSpd;
    const targetVz = Math.sin(bestCorridorAngle) * composeSpd;
    const settleK = 1 - Math.exp(-9.5 * dt);
    p.vel.x += (targetVx - p.vel.x) * settleK;
    p.vel.z += (targetVz - p.vel.z) * settleK;
    updatePlayerFacingSmooth(p, bestCorridorAngle, dt);
    // Hold decision until player finishes controlling the ball & looking up!
    if (p.trapTimer > 0.05 || p.scanTimer > 0.22) {
      return;
    }
  } else {
    const shouldSprint =
      closestDefDist > 3.2 &&
      bestCorridorScore > 12.2 &&
      p.stamina > 30 &&
      p.plantTimer <= 0 &&
      p.role !== PlayerRole.GK &&
      (p.role === PlayerRole.WG ||
        p.role === PlayerRole.ST ||
        (p.role === PlayerRole.FB && Math.abs(p.pos.z) > 16) ||
        bestCorridorScore > 16.5);

    p.isSprinting = shouldSprint;
    const tempoPace =
      !shouldSprint && (p.role === PlayerRole.CB || p.role === PlayerRole.CM) && closestDefDist > 4.2
        ? 0.76
        : 1.0;
    const maxSpd =
      getEffectiveMaxSpeed(p, true) *
      tempoPace *
      (p.team === TeamSide.AWAY ? cfg.aiSpeedMultiplier : 1.0);

    const massInertia = clamp(78 / p.massKg, 0.84, 1.12);
    const accel = 1 - Math.exp(-5.8 * massInertia * dt);
    p.vel.x += (Math.cos(bestCorridorAngle) * maxSpd - p.vel.x) * accel;
    p.vel.z += (Math.sin(bestCorridorAngle) * maxSpd - p.vel.z) * accel;
    if (Math.hypot(p.vel.x, p.vel.z) > 0.18) {
      updatePlayerFacingSmooth(p, Math.atan2(p.vel.z, p.vel.x), dt);
    }
  }

  if (p.aiDecisionTimer > 0) return;
  p.aiDecisionTimer = cfg.aiReactionInterval * (0.95 + (p.index % 4) * 0.16);

  if (p.role === PlayerRole.GK) {
    performBallAction(state, p, ActionType.LOB_PASS, dir, p.pos.z >= 0 ? -0.3 : 0.3, 0.76);
    return;
  }

  // 3. Clinical Power-Calibrated Far-Corner Strike
  if (distToOppGoal <= cfg.aiShootRange && Math.abs(p.pos.z) < 15.0) {
    const oppGk = players.find((o) => o.team !== p.team && o.role === PlayerRole.GK);
    const cornerZ = oppGk && oppGk.pos.z >= 0 ? -3.0 : 3.0;
    const { penalty } = evaluatePassLaneBlockPenalty(
      p.pos,
      { x: oppGoalX, y: 0, z: cornerZ },
      p.team,
      players
    );
    if (penalty < 5.5 || distToOppGoal < 13.5) {
      const aimVecX = oppGoalX - p.pos.x;
      const aimVecZ = cornerZ - p.pos.z;
      const idealShotPower = clamp(0.36 + (distToOppGoal / 28) * 0.5, 0.38, 0.88);
      performBallAction(state, p, ActionType.SHOOT, aimVecX, aimVecZ, idealShotPower);
      return;
    }
  }

  // 4. Whipped Aerial Cross when wide in final third!
  if (
    (p.role === PlayerRole.WG || p.role === PlayerRole.FB) &&
    (oppGoalX - p.pos.x) * dir < 21 &&
    Math.abs(p.pos.z) > 12.5
  ) {
    const crossDist = Math.abs(p.pos.z) + 6;
    const crossPower = clamp(crossDist / 38, 0.45, 0.82);
    performBallAction(
      state,
      p,
      ActionType.LOB_PASS,
      dir * 0.32,
      -Math.sign(p.pos.z) * 0.94,
      crossPower
    );
    return;
  }

  // 5. 360° Symmetric Tactical Pass Brain (recognizes hand-raising callers & checks defender tracking!)
  let bestMate: PlayerState | null = null;
  let bestPassStyle: ActionType = ActionType.LOW_PASS;
  let bestPassScore = -Infinity;
  let bestPassPower = 0.55;

  for (let i = 0; i < players.length; i++) {
    const mate = players[i];
    if (mate.team !== p.team || mate.id === p.id || mate.role === PlayerRole.GK) continue;
    const d = distXZ(p.pos, mate.pos);
    if (d < 4.0 || d > 44) continue;

    const forwardGain = (mate.pos.x - p.pos.x) * dir;
    const mateSpace = Math.min(12, measureOpenSpaceAt(mate.pos, p.team, players));
    const { penalty } = evaluatePassLaneBlockPenalty(p.pos, mate.pos, p.team, players);
    const askingBonus = mate.callForBallTimer > 0 && mateSpace > 4.2 ? 5.8 : 0;

    // Switch of Play (long diagonal lob to unmarked wide player asking for ball on opposite flank!)
    if (d > 20 && Math.abs(mate.pos.z - p.pos.z) > 18 && mateSpace > 8.2) {
      const switchScore = forwardGain * 0.9 + mateSpace * 2.5 - penalty * 0.25 + askingBonus;
      if (switchScore > bestPassScore) {
        bestPassScore = switchScore;
        bestMate = mate;
        bestPassStyle = ActionType.LOB_PASS;
        bestPassPower = clamp((d - 8) / 38, 0.48, 0.96);
      }
    }

    // Incisive Through Ball to teammate making RUN_THROUGH / OVERLAP_RUN & raising hand!
    if (
      (mate.role === PlayerRole.ST ||
        mate.role === PlayerRole.WG ||
        mate.shirtNumber === 10 ||
        mate.tacticalIntent === TacticalIntent.RUN_THROUGH ||
        mate.tacticalIntent === TacticalIntent.OVERLAP_RUN) &&
      forwardGain > 5.5 &&
      d < 33
    ) {
      const leadPt = { x: mate.pos.x + dir * 7.2, y: 0, z: mate.pos.z };
      const leadSpace = Math.min(11, measureOpenSpaceAt(leadPt, p.team, players));
      const { penalty: throughPen } = evaluatePassLaneBlockPenalty(p.pos, leadPt, p.team, players);
      const runBonus =
        mate.tacticalIntent === TacticalIntent.RUN_THROUGH ||
        mate.tacticalIntent === TacticalIntent.OVERLAP_RUN
          ? 6.5
          : 2.0;
      const throughScore =
        forwardGain * 1.25 + leadSpace * 2.5 - throughPen * 2.2 + runBonus + askingBonus;
      if (throughPen < 3.0 && leadSpace > 4.4 && throughScore > bestPassScore) {
        bestPassScore = throughScore;
        bestMate = mate;
        bestPassStyle = ActionType.THROUGH_BALL;
        bestPassPower = clamp((d - 4) / 28, 0.34, 0.92);
      }
    }

    // Crisp Ground Pass (calibrated power based on exact distance to receiver!)
    const groundScore =
      forwardGain * 1.05 +
      mateSpace * 2.25 -
      penalty * 2.65 -
      Math.abs(d - 14.0) * 0.32 +
      askingBonus * 0.7;
    if (penalty < 3.4 && groundScore > bestPassScore) {
      bestPassScore = groundScore;
      bestMate = mate;
      bestPassStyle = ActionType.LOW_PASS;
      bestPassPower = clamp((d - 5.5) / 28, 0.2, 0.95);
    }
  }

  const underPressure = closestDefDist < 3.4;
  const shouldReleasePass =
    bestMate !== null &&
    ((underPressure && bestPassScore > 3.5) ||
      bestPassScore > 16.5 ||
      ((p.role === PlayerRole.CB || p.role === PlayerRole.CM) && bestPassScore > 12.2));

  if (shouldReleasePass && bestMate) {
    performBallAction(
      state,
      p,
      bestPassStyle,
      bestMate.pos.x - p.pos.x,
      bestMate.pos.z - p.pos.z,
      bestPassPower
    );
    return;
  }

  // 6. Real-Soccer Hold-Up & Look-Around Logic: if unpressured in midfield/build-up and waiting for
  // teammates to make runs, pause & scan the pitch instead of charging non-stop into traffic!
  if (
    closestDefDist > 4.4 &&
    distToOppGoal > 24 &&
    bestPassScore < 13.5 &&
    p.scanTimer <= 0 &&
    (p.role === PlayerRole.CM || p.role === PlayerRole.CB || p.role === PlayerRole.FB)
  ) {
    p.scanTimer = 0.68;
    p.aiDecisionTimer = 0.48;
  }
}

/**
 * Symmetric Off-Ball Tactical Soccer Brain for ALL 21 Non-Controlled Players
 * (User's 10 AI Teammates AND Opponent's 11 AI Players!):
 * - Dynamic position interchanges (winger/fullback/CM triangle rotations, false-9 drop & runner burst)
 * - Onside channel run-throughs + realistic "Ask for Ball" raised-hand signaling (`callForBallTimer > 0`)
 * - Defensive runner recognition & goal-side tracking (`TRACK_RUNNER`), active lane-cutting (`CUT_PASS_LANE`),
 *   body-contact pressing, standing `D`-style tackles & timed `A`-style sliding tackles!
 */
function updateTacticalSoccerBrain(
  p: PlayerState,
  state: MatchEngineState,
  ctx: TacticalContext,
  controlled: PlayerState,
  dt: number
): void {
  const { ball, players } = state;
  const cfg = DIFFICULTY_CONFIGS[state.difficulty];
  const dir = getAttackDir(p.team);
  const ownGoalX = -dir * PITCH_HALF_L;
  const oppGoalX = dir * PITCH_HALF_L;
  const ballOwner = ball.ownerId ? players.find((o) => o.id === ball.ownerId) || null : null;
  const teamHasBall = ballOwner ? ballOwner.team === p.team : ball.lastTouchTeam === p.team;

  if (p.runCooldownTimer > 0) p.runCooldownTimer = Math.max(0, p.runCooldownTimer - dt);
  if (p.callForBallTimer > 0) p.callForBallTimer = Math.max(0, p.callForBallTimer - dt);

  // Sliding player continues locked turf skid until slideTimer finishes!
  if (p.slideTimer > 0) {
    return;
  }

  // 1. Player currently possesses the ball
  if (ball.ownerId === p.id) {
    updateAIBallCarrier(p, state, dt);
    return;
  }

  // 2. If opposing Goalkeeper is holding the ball in hands, retreat outside penalty box & reset shape!
  if (ctx.gkHoldingTeam && ctx.gkHoldingTeam !== p.team && p.role !== PlayerRole.GK) {
    p.tacticalIntent = TacticalIntent.POSITIONAL;
    p.callForBallTimer = 0;
    const safeLineX = oppGoalX - dir * 19.5;
    let tx = p.anchorX * (PITCH_HALF_L * 0.75) * dir;
    if ((tx - safeLineX) * dir > 0) tx = safeLineX;
    const tz = p.anchorZ * (PITCH_HALF_W * 0.8) * dir;
    steerPlayerToward(p, tx, tz, false, cfg.aiSpeedMultiplier, dt);
    return;
  }

  // 3. Goalkeeper Positioning, Angle Narrowing & Diving
  if (p.role === PlayerRole.GK) {
    const defendX = ownGoalX + dir * 2.2;
    const ballDistGoal = Math.hypot(ball.pos.x - ownGoalX, ball.pos.z);
    const advance =
      ballDistGoal < 20 && !teamHasBall ? clamp((20 - ballDistGoal) * 0.22, 0, 4.0) : 0;
    const targetX = defendX + dir * advance;
    const targetZ = clamp(ball.pos.z * 0.42, -GOAL_HALF_W + 0.45, GOAL_HALF_W - 0.45);

    const ballMovingToGoal = ball.vel.x * -dir > 8.2 && Math.abs(ball.pos.x - ownGoalX) < 19;
    if (ballMovingToGoal && p.diveTimer <= 0) {
      const timeToLine = Math.abs((ownGoalX - ball.pos.x) / (ball.vel.x || 1));
      if (timeToLine > 0 && timeToLine < 1.05) {
        const predictedZ = ball.pos.z + ball.vel.z * timeToLine;
        if (Math.abs(predictedZ) < GOAL_HALF_W + 1.1) {
          const dz = predictedZ - p.pos.z;
          if (Math.abs(dz) > 0.55) {
            p.diveTimer = 0.48;
            p.diveDir = Math.sign(dz);
            p.vel.z = p.diveDir * cfg.gkReflexSpeed * 1.15;
            p.vel.x = dir * 0.9;
          }
        }
      }
    }

    if (p.diveTimer > 0) {
      p.diveTimer = Math.max(0, p.diveTimer - dt);
      p.vel.z *= Math.exp(-3.2 * dt);
      p.vel.x *= Math.exp(-3.2 * dt);
    } else {
      const dx = targetX - p.pos.x;
      const dz = targetZ - p.pos.z;
      const d = Math.hypot(dx, dz);
      const gkSpd = p.team === TeamSide.AWAY ? cfg.gkReflexSpeed : 5.3;
      if (d > 0.16) {
        p.vel.x = clamp((dx / d) * Math.min(gkSpd, d * 5.0), -gkSpd, gkSpd);
        p.vel.z = clamp((dz / d) * Math.min(gkSpd, d * 6.0), -gkSpd, gkSpd);
      } else {
        p.vel.x = 0;
        p.vel.z = 0;
      }
      updatePlayerFacingSmooth(
        p,
        Math.atan2(ball.pos.z - p.pos.z, ball.pos.x - p.pos.x),
        dt
      );
    }
    p.isSprinting = false;
    return;
  }

  const isPrimaryPresser =
    p.team === TeamSide.HOME
      ? ctx.homePrimaryPresserId === p.id
      : ctx.awayPrimaryPresserId === p.id;
  const isSecondaryMarker =
    p.team === TeamSide.HOME
      ? ctx.homeSecondaryMarkerId === p.id
      : ctx.awaySecondaryMarkerId === p.id;

  // 4. Loose-Ball / Pass-Flight Interception, Desperate Loose-Ball Slide Clearances & Receiver Tracking!
  if (ball.ownerId === null) {
    if (ball.targetReceiverId === p.id || (isPrimaryPresser && distXZ(p.pos, ball.pos) < 12.5)) {
      const dLoose = distXZ(p.pos, ball.pos);
      // Desperate defender slide hook on dangerous loose through-ball in own defensive third!
      if (
        !teamHasBall &&
        isPrimaryPresser &&
        dLoose > 1.55 &&
        dLoose < 2.65 &&
        ball.pos.y < 0.65 &&
        (ball.pos.x - ownGoalX) * dir < 26 &&
        p.tackleCooldown <= 0 &&
        p.runCooldownTimer <= 0
      ) {
        let rivalCloser = false;
        for (let k = 0; k < players.length; k++) {
          const opp = players[k];
          if (opp.team !== p.team && distXZ(opp.pos, ball.pos) < dLoose + 0.85) {
            rivalCloser = true;
            break;
          }
        }
        if (rivalCloser) {
          p.runCooldownTimer = 3.2;
          performSlideTackle(state, p, ball.pos.x - p.pos.x, ball.pos.z - p.pos.z);
          return;
        }
      }

      const interceptPt = ball.aerialLandingPos || {
        x: clamp(ball.pos.x + ball.vel.x * 0.28, -PITCH_HALF_L + 1, PITCH_HALF_L - 1),
        y: 0,
        z: clamp(ball.pos.z + ball.vel.z * 0.28, -PITCH_HALF_W + 1, PITCH_HALF_W - 1),
      };
      steerPlayerToward(p, interceptPt.x, interceptPt.z, true, cfg.aiSpeedMultiplier, dt, true);
      return;
    }

    const rayCut = computePassRayIntercept(p, ball);
    if (rayCut) {
      steerPlayerToward(p, rayCut.x, rayCut.z, true, cfg.aiSpeedMultiplier, dt, true);
      return;
    }
  }

  // 5. SYMMETRIC DEFENSIVE BRAIN: Pressing, Intelligent Standing/Sliding Tackles & Runner Tracking!
  if (!teamHasBall) {
    p.callForBallTimer = 0;

    // 5A. Heroic Shot-Block Slide Tackle by ANY nearby defender when carrier winds up / charges a shot!
    if (
      ballOwner &&
      !ballOwner.isHoldingBall &&
      p.tackleCooldown <= 0 &&
      p.runCooldownTimer <= 0 &&
      (ballOwner.pos.x - ownGoalX) * dir < 23
    ) {
      const carrierShooting =
        ballOwner.animAction === PlayerAnimAction.SHOOT ||
        (ballOwner.id === state.controlledPlayerId &&
          state.chargeIndicator.activeAction === ActionType.SHOOT &&
          state.chargeIndicator.power > 0.12);
      const dToShooterBall = distXZ(p.pos, ball.pos);
      const isGoalSideOfShot = (p.pos.x - ballOwner.pos.x) * dir < 0.85;
      if (carrierShooting && isGoalSideOfShot && dToShooterBall > 1.35 && dToShooterBall < 3.05) {
        p.runCooldownTimer = 2.8;
        performSlideTackle(state, p, ball.pos.x - p.pos.x, ball.pos.z - p.pos.z);
        return;
      }
    }

    // 5B. Assigned Runner Tracker: sees opponent's RUN_THROUGH or raised hand & tracks goal-side!
    const assignedRunnerId = ctx.defenderRunnerMap.get(p.id) || null;
    p.trackedOpponentId = assignedRunnerId;
    if (assignedRunnerId) {
      const runner = players.find((r) => r.id === assignedRunnerId);
      if (runner) {
        p.tacticalIntent = TacticalIntent.TRACK_RUNNER;
        const toBallZ = Math.sign(ball.pos.z - runner.pos.z) * 0.55;
        const trackX = clamp(
          runner.pos.x + runner.vel.x * 0.36 - dir * 1.45,
          -PITCH_HALF_L + 3.0,
          PITCH_HALF_L - 3.0
        );
        const trackZ = clamp(
          runner.pos.z + runner.vel.z * 0.32 + toBallZ,
          -PITCH_HALF_W + 2.0,
          PITCH_HALF_W - 2.0
        );
        const needSprint =
          (distXZ(p.pos, { x: trackX, y: 0, z: trackZ }) > 1.6 || runner.isSprinting) &&
          p.stamina > 18;
        steerPlayerToward(p, trackX, trackZ, needSprint, cfg.aiSpeedMultiplier, dt, true);
        return;
      }
    }

    const userAlreadyPressing =
      p.team === TeamSide.HOME && distXZ(controlled.pos, ball.pos) < 6.5;

    // 5C. Primary Ball Presser: Intelligent Angle Containment, Standing Poke Tackles & Realistic Slide Tackles!
    if (
      isPrimaryPresser &&
      !userAlreadyPressing &&
      distXZ(p.pos, ball.pos) < cfg.aiPressingRadius * 1.55
    ) {
      p.tacticalIntent = TacticalIntent.PRESS_BALL;
      const dBall = distXZ(p.pos, ball.pos);

      if (ballOwner && !ballOwner.isHoldingBall && p.tackleCooldown <= 0) {
        const shielded = isBallProtectedByBodyShield(ballOwner, p, ball.pos);
        const dOwner = distXZ(p.pos, ballOwner.pos);
        const carrierSpeed = Math.hypot(ballOwner.vel.x, ballOwner.vel.z);

        // Vector from carrier to defender vs carrier facing: > -0.25 means front or flank challenge (not blind foul from behind!)
        const c2dX = (p.pos.x - ballOwner.pos.x) / (dOwner || 1);
        const c2dZ = (p.pos.z - ballOwner.pos.z) / (dOwner || 1);
        const approachFrontOrSide =
          c2dX * Math.cos(ballOwner.facing) + c2dZ * Math.sin(ballOwner.facing) > -0.32;
        const ballExposedAhead = dBall <= dOwner + 0.16 || ballOwner.isSprinting;
        const distFromOwnGoal = (ballOwner.pos.x - ownGoalX) * dir;
        const insideOwnPenaltyBox = distFromOwnGoal < 16.2 && Math.abs(ballOwner.pos.z) < 19.5;

        // 1) Smart Standing Light Tackle in close 1v1 range (1.68m)
        if (dBall <= 1.68 && (!shielded || (approachFrontOrSide && p.strength > 0.84))) {
          performLightStandingTackle(
            state,
            p,
            ball.pos.x - p.pos.x,
            ball.pos.z - p.pos.z
          );
          return;
        }

        // 2) Realistic Tactical AI Sliding Tackle Brain:
        // Slides when attacker pushes W sprint knock-on touch, bursts down flank/channel, or enters dangerous zone
        // with ball exposed on front/side angle (extra disciplined inside own penalty box!).
        const slideCooldownBase =
          state.difficulty === DifficultyLevel.WORLD_CLASS
            ? 2.0
            : state.difficulty === DifficultyLevel.SEMI_PRO
              ? 3.1
              : 4.8;
        const slideSituation =
          (ballOwner.isSprinting && carrierSpeed > 3.9) ||
          (carrierSpeed > 4.2 && distFromOwnGoal < 38) ||
          (distFromOwnGoal < 26 && Math.abs(ballOwner.pos.z) > 9.5 && carrierSpeed > 3.2);

        const safeBoxDiscipline = !insideOwnPenaltyBox || (approachFrontOrSide && ballExposedAhead);

        if (
          slideSituation &&
          safeBoxDiscipline &&
          approachFrontOrSide &&
          ballExposedAhead &&
          !shielded &&
          dBall >= 1.62 &&
          dBall <= 3.05 &&
          p.runCooldownTimer <= 0
        ) {
          p.runCooldownTimer = slideCooldownBase;
          const leadAimX = ball.pos.x + ball.vel.x * 0.16 - p.pos.x;
          const leadAimZ = ball.pos.z + ball.vel.z * 0.16 - p.pos.z;
          performSlideTackle(state, p, leadAimX, leadAimZ);
          return;
        }
      }

      // If carrier is shielding or defender is on tackle cooldown, jockey at 1.08m containment distance
      // curving around their shoulder toward the exposed ball side instead of pushing through their spine!
      if (
        ballOwner &&
        (isBallProtectedByBodyShield(ballOwner, p, ball.pos) || p.tackleCooldown > 0)
      ) {
        const flankSign =
          Math.abs(ball.pos.z - ballOwner.pos.z) > 0.08
            ? Math.sign(ball.pos.z - ballOwner.pos.z)
            : p.pos.z >= ballOwner.pos.z
              ? 1
              : -1;
        const jockeyX = ballOwner.pos.x + dir * 0.78;
        const jockeyZ = ballOwner.pos.z + flankSign * 0.82;
        const dJockey = distXZ(p.pos, { x: jockeyX, y: 0, z: jockeyZ });
        steerPlayerToward(
          p,
          jockeyX,
          jockeyZ,
          dJockey > 2.2 && p.stamina > 18,
          cfg.aiSpeedMultiplier,
          dt,
          dJockey > 0.55
        );
        return;
      }

      const goalSideOffset = dBall < 3.2 ? dir * 0.42 : 0;
      const leadX = ball.pos.x + ball.vel.x * 0.16 + goalSideOffset;
      const leadZ = ball.pos.z + ball.vel.z * 0.16;
      const sprint = dBall > 1.8 && dBall < cfg.aiPressingRadius && p.stamina > 18;
      steerPlayerToward(p, leadX, leadZ, sprint, cfg.aiSpeedMultiplier, dt, true);
      return;
    }

    // 5D. Secondary Lane-Cutting Defender: prioritizes blocking opponent asking for ball!
    if ((isPrimaryPresser && userAlreadyPressing) || isSecondaryMarker) {
      let dangerReceiver: PlayerState | null = null;
      let bestDangerScore = -Infinity;
      for (let i = 0; i < players.length; i++) {
        const opp = players[i];
        if (opp.team === p.team || opp.id === ball.ownerId || opp.role === PlayerRole.GK) continue;
        const dToBall = distXZ(opp.pos, ball.pos);
        const dToMe = distXZ(opp.pos, p.pos);
        if (dToBall < 22 && dToMe < 13) {
          const handRaiseAlert = opp.callForBallTimer > 0 ? 7.5 : 0;
          const forwardThreat = (opp.pos.x - ownGoalX) * -dir * 0.25;
          const score = handRaiseAlert + forwardThreat - dToMe * 1.1;
          if (score > bestDangerScore) {
            bestDangerScore = score;
            dangerReceiver = opp;
          }
        }
      }
      if (dangerReceiver) {
        p.tacticalIntent = TacticalIntent.CUT_PASS_LANE;
        const toBallX = ball.pos.x - dangerReceiver.pos.x;
        const toBallZ = ball.pos.z - dangerReceiver.pos.z;
        const len = Math.hypot(toBallX, toBallZ) || 1;
        const markX = dangerReceiver.pos.x + (toBallX / len) * 2.1 - dir * 0.65;
        const markZ = dangerReceiver.pos.z + (toBallZ / len) * 2.1;
        const dMark = distXZ(p.pos, { x: markX, y: 0, z: markZ });
        steerPlayerToward(
          p,
          markX,
          markZ,
          dMark > 2.8 && p.stamina > 26,
          cfg.aiSpeedMultiplier,
          dt,
          true
        );
        return;
      }
    }
  }

  // 6. SYMMETRIC ATTACKING & POSITIONAL BRAIN: Fluid Rotations, Run-Throughs & Hand-Raising Ball Calls!
  p.trackedOpponentId = null;
  const ballNormX = (ball.pos.x / PITCH_HALF_L) * dir;
  const oppOffsideLineNorm =
    (p.team === TeamSide.HOME ? ctx.awayOffsideLineX : -ctx.homeOffsideLineX) / PITCH_HALF_L;
  const teamOverlapSign =
    p.team === TeamSide.HOME ? ctx.homeOverlapFlankSign : ctx.awayOverlapFlankSign;

  let targetX = p.anchorX * (PITCH_HALF_L * 0.86) * dir;
  let targetZ = p.anchorZ * (PITCH_HALF_W * 0.82) * dir;
  let wantSprint = false;
  let candidateForBallCall = false;
  p.tacticalIntent = TacticalIntent.POSITIONAL;

  const wideFinalThirdAttack =
    teamHasBall && ballNormX > 0.34 && Math.abs(ball.pos.z) > 10.5;

  if (p.role === PlayerRole.CB) {
    const lineShift = teamHasBall ? (ballNormX + 0.32) * 16.5 : (ballNormX - 0.2) * 16.0;
    targetX += dir * clamp(lineShift, -18, 18);
    targetZ = targetZ * 0.74 + ball.pos.z * 0.24;

    if (!teamHasBall) {
      for (let i = 0; i < players.length; i++) {
        const opp = players[i];
        if (opp.team !== p.team && (opp.role === PlayerRole.ST || opp.role === PlayerRole.WG)) {
          if (distXZ(p.pos, opp.pos) < 10.0) {
            targetX = opp.pos.x - dir * 1.55;
            targetZ = targetZ * 0.42 + opp.pos.z * 0.58;
            wantSprint = p.stamina > 28 && distXZ(p.pos, { x: targetX, y: 0, z: targetZ }) > 2.8;
            break;
          }
        }
      }
    }
  } else if (p.role === PlayerRole.FB) {
    const myFlankSign = Math.sign(targetZ);
    const sameFlankAsBall = Math.sign(ball.pos.z) === myFlankSign && Math.abs(ball.pos.z) > 5;
    const lineShift = teamHasBall ? (ballNormX + 0.35) * 19 : (ballNormX - 0.16) * 15;
    targetX += dir * clamp(lineShift, -16, 23);

    if (teamHasBall && sameFlankAsBall && ballNormX > -0.12) {
      // Overlapping Fullback Run down the touchline + raises hand asking for wide pass!
      p.tacticalIntent = TacticalIntent.OVERLAP_RUN;
      targetX = Math.max(targetX * dir, ball.pos.x * dir + 8.5) * dir;
      targetZ = myFlankSign * (PITCH_HALF_W - 3.0);
      wantSprint = p.stamina > 38 && distXZ(p.pos, { x: targetX, y: 0, z: targetZ }) > 3.5;
      candidateForBallCall = true;
    } else if (teamHasBall && !sameFlankAsBall) {
      // Inverted rest-defense tuck
      p.tacticalIntent = TacticalIntent.COVER_ROTATION;
      targetZ *= 0.62;
      targetX -= dir * 3.5;
    } else {
      targetZ = targetZ * 0.78 + ball.pos.z * 0.18;
    }
  } else if (p.role === PlayerRole.CM) {
    if (p.shirtNumber === 6) {
      // #6 Pivot: drops & shifts laterally to cover overlapping fullback's vacated flank!
      const pivotX = teamHasBall ? ball.pos.x - dir * 10.5 : ball.pos.x * 0.48 - dir * 12.5;
      targetX = clamp(pivotX * dir, -34, 18) * dir;
      targetZ = clamp(ball.pos.z * 0.4 + teamOverlapSign * 5.5, -16, 16);
      if (teamOverlapSign !== 0 && teamHasBall) {
        p.tacticalIntent = TacticalIntent.COVER_ROTATION;
      }
      candidateForBallCall = teamHasBall && distXZ(p.pos, ball.pos) > 9 && distXZ(p.pos, ball.pos) < 22;
    } else {
      // #8 & #10 Dynamic Midfield Creators: third-man run-throughs & pocket rotations!
      const supportShift = teamHasBall ? ballNormX * 24 + 6.5 : ballNormX * 18 - 5.5;
      targetX += dir * clamp(supportShift, -22, 27);
      targetZ = targetZ * 0.7 + ball.pos.z * 0.3;

      if (wideFinalThirdAttack) {
        if (p.shirtNumber === 10) {
          p.tacticalIntent = TacticalIntent.RUN_THROUGH;
          targetX = oppGoalX - dir * 11.2;
          targetZ = -Math.sign(ball.pos.z) * 2.0;
          wantSprint = p.stamina > 35;
          candidateForBallCall = true;
        } else {
          p.tacticalIntent = TacticalIntent.SUPPORT_POCKET;
          targetX = oppGoalX - dir * 18.5;
          targetZ = Math.sign(ball.pos.z) * 3.5;
          candidateForBallCall = true;
        }
      } else if (teamHasBall && ballNormX > 0.05 && p.shirtNumber === 10) {
        // #10 darts into half-space run-through behind opponent midfield!
        p.tacticalIntent = TacticalIntent.RUN_THROUGH;
        const onsideCapX = clamp(oppOffsideLineNorm * PITCH_HALF_L - 0.9, 4, PITCH_HALF_L - 6) * dir;
        const desiredRunX = targetX + dir * 9.0;
        targetX = (desiredRunX - onsideCapX) * dir > 0 ? onsideCapX : desiredRunX;
        wantSprint = p.stamina > 40 && Math.abs(targetX - p.pos.x) > 4.2;
        candidateForBallCall = true;
      } else if (teamHasBall) {
        p.tacticalIntent = TacticalIntent.SUPPORT_POCKET;
        candidateForBallCall = true;
      }
    }
  } else if (p.role === PlayerRole.WG) {
    const myFlankSign = Math.sign(targetZ);
    const onsideCapX = clamp(oppOffsideLineNorm * PITCH_HALF_L - 0.75, 4, PITCH_HALF_L - 5.2) * dir;

    if (wideFinalThirdAttack && myFlankSign !== Math.sign(ball.pos.z)) {
      // Back-post diagonal run-through!
      p.tacticalIntent = TacticalIntent.RUN_THROUGH;
      targetX = oppGoalX - dir * 6.5;
      targetZ = -Math.sign(ball.pos.z) * 4.8;
      wantSprint = p.stamina > 34;
      candidateForBallCall = true;
    } else if (teamHasBall) {
      const attackShift = Math.max(0, ballNormX + 0.22) * 27 + 5.5;
      targetX += dir * clamp(attackShift, -16, 31);
      if ((targetX - onsideCapX) * dir > 0) targetX = onsideCapX;

      // Logical Position Rotation: if same-side Fullback overlaps wide, Winger tucks into interior half-space!
      if (teamOverlapSign === myFlankSign) {
        p.tacticalIntent = TacticalIntent.SUPPORT_POCKET;
        targetZ = myFlankSign * 11.5;
      } else if (ballNormX > 0.16) {
        p.tacticalIntent = TacticalIntent.RUN_THROUGH;
        targetZ = targetZ * 0.62;
      } else {
        targetZ = myFlankSign * (PITCH_HALF_W - 4.8);
      }
      wantSprint = ballNormX > 0.08 && p.stamina > 36 && distXZ(p.pos, { x: targetX, y: 0, z: targetZ }) > 4.2;
      candidateForBallCall = true;
    } else {
      targetX += dir * clamp(ballNormX * 16 - 6, -18, 16);
      targetZ = targetZ * 0.78 + ball.pos.z * 0.18;
    }
  } else if (p.role === PlayerRole.ST) {
    const onsideCapX = clamp(oppOffsideLineNorm * PITCH_HALF_L - 0.65, 2, PITCH_HALF_L - 4.8) * dir;
    if (wideFinalThirdAttack) {
      p.tacticalIntent = TacticalIntent.RUN_THROUGH;
      targetX = oppGoalX - dir * 7.2;
      targetZ = Math.sign(ball.pos.z) * 3.2;
      wantSprint = p.stamina > 32;
      candidateForBallCall = true;
    } else if (teamHasBall) {
      // Dynamic alternation: check short as false-9 when build-up is deep, or burst in behind!
      const checkShortPhase =
        ballNormX < -0.18 && Math.sin(state.stats.halfClockSeconds * 0.55 + p.index) > 0.35;
      if (checkShortPhase) {
        p.tacticalIntent = TacticalIntent.SUPPORT_POCKET;
        targetX = ball.pos.x + dir * 13.5;
        targetZ = clamp(ball.pos.z * 0.45, -10, 10);
        candidateForBallCall = true;
      } else {
        p.tacticalIntent = TacticalIntent.RUN_THROUGH;
        const desiredHighX = Math.max(0.16, ballNormX + 0.32) * 40 * dir;
        targetX = (desiredHighX - onsideCapX) * dir > 0 ? onsideCapX : desiredHighX;
        const channelWave = Math.sin(state.stats.halfClockSeconds * 0.85 + p.index) * 5.8;
        targetZ = clamp(ball.pos.z * 0.34 + channelWave, -13.0, 13.0);
        wantSprint =
          ballNormX > -0.05 &&
          p.stamina > 36 &&
          distXZ(p.pos, { x: targetX, y: 0, z: targetZ }) > 4.0;
        candidateForBallCall = true;
      }
    } else {
      targetX = dir * clamp(ballNormX * 15 + 4, -10, 24);
      targetZ = clamp(ball.pos.z * 0.35, -11, 11);
    }
  }

  // 7. Trigger Realistic "Ask for the Ball" Hand-Raising Gesture when unmarked & in passing range!
  if (
    teamHasBall &&
    candidateForBallCall &&
    ballOwner &&
    p.callForBallTimer <= 0 &&
    p.runCooldownTimer <= 0
  ) {
    const dToCarrier = distXZ(p.pos, ballOwner.pos);
    if (dToCarrier >= 7.5 && dToCarrier <= 33.0) {
      const spaceHere = measureOpenSpaceAt(p.pos, p.team, players);
      const { penalty } = evaluatePassLaneBlockPenalty(ballOwner.pos, p.pos, p.team, players);
      if (spaceHere >= 5.2 && penalty < 2.8) {
        p.callForBallTimer = 1.45;
        p.runCooldownTimer = 3.1 + (p.index % 3) * 0.8;
        p.callArmSide = p.pos.z >= ballOwner.pos.z ? -1 : 1;
      }
    }
  }

  // 8. Anti-Clumping Spacing + Step-Out-Of-Cover-Shadow Intelligence!
  for (let i = 0; i < players.length; i++) {
    const mate = players[i];
    if (mate.team !== p.team || mate.id === p.id || mate.role === PlayerRole.GK) continue;
    const dx = targetX - mate.pos.x;
    const dz = targetZ - mate.pos.z;
    const d = Math.hypot(dx, dz);
    const minSep = mate.id === controlled.id ? 8.4 : 6.8;
    if (d < minSep && d > 0.05) {
      const push = (minSep - d) * 0.65;
      targetX += (dx / d) * push;
      targetZ += (dz / d) * push;
    }
  }

  if (teamHasBall && ballOwner && distXZ(p.pos, ballOwner.pos) < 28) {
    const { lateralClearSide, penalty } = evaluatePassLaneBlockPenalty(
      ballOwner.pos,
      { x: targetX, y: 0, z: targetZ },
      p.team,
      players
    );
    if (penalty > 2.0) {
      targetZ += lateralClearSide * 2.9;
    }
  }

  targetX = clamp(targetX, -PITCH_HALF_L + 2.5, PITCH_HALF_L - 2.5);
  targetZ = clamp(targetZ, -PITCH_HALF_W + 2.0, PITCH_HALF_W - 2.0);
  const urgentRun =
    p.tacticalIntent === TacticalIntent.RUN_THROUGH ||
    p.tacticalIntent === TacticalIntent.OVERLAP_RUN;
  steerPlayerToward(p, targetX, targetZ, wantSprint, cfg.aiSpeedMultiplier, dt, urgentRun);

  if (Math.hypot(p.vel.x, p.vel.z) < 0.85) {
    updatePlayerFacingSmooth(
      p,
      Math.atan2(ball.pos.z - p.pos.z, ball.pos.x - p.pos.x),
      dt
    );
  }
}

function steerPlayerToward(
  p: PlayerState,
  tx: number,
  tz: number,
  sprint: boolean,
  teamMult: number,
  dt: number,
  urgentChase = false
): void {
  const dx = tx - p.pos.x;
  const dz = tz - p.pos.z;
  const dist = Math.hypot(dx, dz);

  // Hysteresis Positional Deadzone: once a player arrives in their tactical zone, they plant their cleats
  // cleanly on the grass and watch the match instead of micro-drifting / sliding!
  if (!urgentChase) {
    if (p.settledAtTarget) {
      if (dist < 1.25) {
        p.isSprinting = false;
        const brake = Math.exp(-18 * dt);
        p.vel.x *= brake;
        p.vel.z *= brake;
        if (Math.hypot(p.vel.x, p.vel.z) < 0.22) {
          p.vel.x = 0;
          p.vel.z = 0;
          p.turnRate = 0;
        }
        return;
      }
      p.settledAtTarget = false;
    } else if (dist < 0.46) {
      p.settledAtTarget = true;
      p.isSprinting = false;
      p.vel.x = 0;
      p.vel.z = 0;
      p.turnRate = 0;
      return;
    }
  } else {
    p.settledAtTarget = false;
  }

  p.isSprinting = sprint && dist > 1.6 && p.stamina > 8 && p.plantTimer <= 0;

  const mult = p.team === TeamSide.AWAY ? teamMult : 1.0;
  const maxSpd = getEffectiveMaxSpeed(p, false) * mult;

  if (dist > 0.16) {
    const dirX = dx / dist;
    const dirZ = dz / dist;
    const curSpd = Math.hypot(p.vel.x, p.vel.z);

    // Body-Weight Inertia Plant on Hard Cuts (> 105 deg at speed): brake onto cleats before re-accelerating!
    if (curSpd > 2.3) {
      const moveDot = (p.vel.x / curSpd) * dirX + (p.vel.z / curSpd) * dirZ;
      if (moveDot < -0.26) {
        const plantBrake = Math.exp(-13.5 * dt);
        p.vel.x *= plantBrake;
        p.vel.z *= plantBrake;
        p.plantTimer = Math.max(p.plantTimer, 0.14);
        updatePlayerFacingSmooth(p, Math.atan2(dz, dx), dt);
        return;
      }
    }

    const desiredSpeed = dist < 2.2 ? Math.max(0.85, maxSpd * (dist / 2.2)) : maxSpd;
    const vx = dirX * desiredSpeed;
    const vz = dirZ * desiredSpeed;
    const massInertia = clamp(78 / p.massKg, 0.84, 1.12);
    const accel = 1 - Math.exp(-6.4 * massInertia * dt);
    p.vel.x += (vx - p.vel.x) * accel;
    p.vel.z += (vz - p.vel.z) * accel;
    if (desiredSpeed > 0.4) {
      updatePlayerFacingSmooth(p, Math.atan2(dz, dx), dt);
    }
  } else {
    const brake = Math.exp(-16 * dt);
    p.vel.x *= brake;
    p.vel.z *= brake;
    if (Math.hypot(p.vel.x, p.vel.z) < 0.22) {
      p.vel.x = 0;
      p.vel.z = 0;
      p.turnRate = 0;
    }
  }
}

function updateAutoPlayerSwitch(state: MatchEngineState, manualSwitch: boolean): void {
  const { players, ball } = state;
  const current = players.find((p) => p.id === state.controlledPlayerId);

  // Never auto-switch away while player has ball or is mid-slide tackle!
  if (current && (ball.ownerId === current.id || current.slideTimer > 0) && !manualSwitch) {
    return;
  }

  if (ball.targetReceiverId && !manualSwitch) {
    const rec = players.find((p) => p.id === ball.targetReceiverId);
    if (rec && rec.team === TeamSide.HOME) {
      state.controlledPlayerId = rec.id;
      return;
    }
  }

  const refPt = ball.aerialLandingPos || ball.pos;
  let bestCandidate: PlayerState | null = null;
  let bestDist = Infinity;

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.team !== TeamSide.HOME || p.role === PlayerRole.GK) continue;
    if (manualSwitch && p.id === state.controlledPlayerId) continue;
    const d = distXZ(p.pos, refPt);
    if (d < bestDist) {
      bestDist = d;
      bestCandidate = p;
    }
  }

  if (!bestCandidate) return;
  if (manualSwitch || !current || (current.role === PlayerRole.GK && !current.isHoldingBall)) {
    state.controlledPlayerId = bestCandidate.id;
    return;
  }

  const currentDist = distXZ(current.pos, refPt);
  if (ball.ownerId === null && bestDist < currentDist - 3.2) {
    state.controlledPlayerId = bestCandidate.id;
  } else if (
    ball.ownerId !== null &&
    players.find((p) => p.id === ball.ownerId)?.team === TeamSide.AWAY &&
    bestDist < currentDist - 2.8
  ) {
    state.controlledPlayerId = bestCandidate.id;
  }
}

/** Resolves Goalkeeper two-handed catches/holds, 3D aerial headers, chest/foot traps & body-shielded challenges */
function resolveBallInteractions(state: MatchEngineState): void {
  const { players, ball, sounds } = state;
  if (ball.stealImmunityTimer > 0) return;

  const cfg = DIFFICULTY_CONFIGS[state.difficulty];

  if (ball.ownerId) {
    const currentOwner = players.find((o) => o.id === ball.ownerId);
    if (currentOwner?.isHoldingBall) {
      return;
    }
  }

  // 1. Priority Check: Goalkeeper Catch & Hold inside Own 18-Yard Penalty Box!
  if (ball.ownerId === null) {
    for (let i = 0; i < players.length; i++) {
      const gk = players[i];
      if (gk.role !== PlayerRole.GK) continue;

      const ownGoalX = -getAttackDir(gk.team) * PITCH_HALF_L;
      const inOwnPenaltyArea =
        Math.abs(gk.pos.x - ownGoalX) < 16.4 && Math.abs(gk.pos.z) < 20.0;
      if (!inOwnPenaltyArea) continue;

      const reach = gk.team === TeamSide.AWAY ? cfg.gkReach : 1.85;
      const dXZ = distXZ(gk.pos, ball.pos);
      if (dXZ <= reach && ball.pos.y <= 2.62) {
        const ballSpeed = Math.hypot(ball.vel.x, ball.vel.z);

        if (ballSpeed > 23.2 && dXZ > 1.28 && gk.diveTimer > 0) {
          ball.vel.x = getAttackDir(gk.team) * 7.5;
          ball.vel.z = (gk.diveDir || 1) * 9.5;
          ball.vel.y = 2.0;
          ball.impactDeform = 0.7;
          ball.lastTouchTeam = gk.team;
          ball.lastTouchPlayerId = gk.id;
          ball.stealImmunityTimer = 0.26;
          sounds.kickHeavy = true;
          return;
        }

        ball.ownerId = gk.id;
        ball.lastTouchTeam = gk.team;
        ball.lastTouchPlayerId = gk.id;
        ball.targetReceiverId = null;
        ball.aerialLandingPos = null;
        ball.activePassType = null;
        ball.passLineTimer = 0;
        ball.vel = { x: 0, y: 0, z: 0 };
        ball.spin = { x: 0, y: 0, z: 0 };

        gk.isHoldingBall = true;
        gk.gkHoldTimer = 1.65;
        gk.diveTimer = 0;
        gk.vel.x *= 0.25;
        gk.vel.z *= 0.25;
        triggerPlayerAnim(gk, PlayerAnimAction.GK_HOLD, 1.65);
        sounds.headerThud = true;

        if (gk.team === TeamSide.HOME) {
          state.controlledPlayerId = gk.id;
        }
        return;
      }
    }
  }

  // 2. Check Automatic Aerial Duel Headers when ball is high (1.28m .. 2.75m)
  if (ball.ownerId === null && ball.pos.y >= 1.28 && ball.pos.y <= 2.75) {
    let bestJumper: PlayerState | null = null;
    let bestJumpScore = -Infinity;
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (p.role === PlayerRole.GK || p.tackleCooldown > 0 || p.slideTimer > 0) continue;
      if (p.id === state.controlledPlayerId) continue;
      const d = distXZ(p.pos, ball.pos);
      if (d < 1.44) {
        // Physical strength & mass give an edge in contested 50/50 aerial header duels!
        const duelScore = (1.44 - d) * 4.0 + p.strength * 0.9 + (p.massKg - 75) * 0.02;
        if (duelScore > bestJumpScore) {
          bestJumpScore = duelScore;
          bestJumper = p;
        }
      }
    }

    if (bestJumper) {
      const dir = getAttackDir(bestJumper.team);
      const distToOppGoal = Math.hypot(dir * PITCH_HALF_L - bestJumper.pos.x, bestJumper.pos.z);
      const inOwnThird = bestJumper.pos.x * dir < -18;
      if (distToOppGoal < 19) {
        performHeaderAction(state, bestJumper, 'shot', dir, -bestJumper.pos.z * 0.15);
      } else if (inOwnThird) {
        performHeaderAction(state, bestJumper, 'clear', dir, 0);
      } else {
        performHeaderAction(state, bestJumper, 'pass', dir, 0);
      }
      return;
    }
  }

  // 3. Outfield Ground / Chest-Height Traps & Body-Shield-Aware Close Challenges
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.tackleCooldown > 0 || p.slideTimer > 0) continue;

    const dXZ = distXZ(p.pos, ball.pos);
    const reachRadius = PLAYER_RADIUS + BALL_RADIUS + 0.28;
    const maxBallHeight = 1.48 + p.pos.y;

    if (dXZ <= reachRadius && ball.pos.y <= maxBallHeight) {
      if (ball.ownerId === null) {
        const ballSpeed = Math.hypot(ball.vel.x, ball.vel.z);
        const incomingY = ball.pos.y;
        p.trapStyle = incomingY >= 0.96 ? 'chest' : incomingY >= 0.46 ? 'thigh' : 'foot';

        if (ballSpeed > 3.8 || incomingY > 0.45) {
          // Real Body-Weight & Gravity First-Touch Control:
          // Receiver plants standing leg, absorbs incoming ball momentum, and settles before sprinting!
          const trapDur =
            p.trapStyle === 'chest'
              ? 0.54
              : p.trapStyle === 'thigh'
                ? 0.48
                : ballSpeed > 14.5
                  ? 0.44
                  : 0.34;
          p.trapTimer = trapDur;
          p.plantTimer = trapDur * 0.88;
          triggerPlayerAnim(p, PlayerAnimAction.TRAP, trapDur + 0.04);

          // Absorb kinetic energy with grounded body mass
          const absorbKeep = clamp(0.36 + (82 - p.massKg) * 0.004, 0.28, 0.46);
          p.vel.x = p.vel.x * absorbKeep + ball.vel.x * 0.05;
          p.vel.z = p.vel.z * absorbKeep + ball.vel.z * 0.05;

          // AI receiver enters composed "control & look around" scan phase unless right on doorstep of goal
          if (p.id !== state.controlledPlayerId) {
            const nearestOpp = measureOpenSpaceAt(p.pos, p.team, players);
            const oppGoalX = getAttackDir(p.team) * PITCH_HALF_L;
            const distOppGoal = Math.hypot(oppGoalX - p.pos.x, p.pos.z);
            if (nearestOpp > 2.5 && distOppGoal > 13.5) {
              p.scanTimer = clamp(0.45 + (nearestOpp - 2.5) * 0.1, 0.45, 0.92);
              p.aiDecisionTimer = Math.max(p.aiDecisionTimer, p.scanTimer * 0.75);
            }
          }
        }

        ball.ownerId = p.id;
        ball.lastTouchTeam = p.team;
        ball.lastTouchPlayerId = p.id;
        ball.targetReceiverId = null;
        ball.aerialLandingPos = null;
        ball.vel = {
          x: p.vel.x,
          y: p.trapStyle === 'chest' ? -0.35 : p.trapStyle === 'thigh' ? -0.25 : 0,
          z: p.vel.z,
        };
        ball.pos.y =
          p.trapStyle === 'chest'
            ? Math.max(1.06, Math.min(1.22, incomingY))
            : p.trapStyle === 'thigh'
              ? Math.max(0.62, Math.min(0.82, incomingY))
              : BALL_RADIUS;
        p.callForBallTimer = 0;
        if (p.team === TeamSide.HOME) {
          state.controlledPlayerId = p.id;
        }
        return;
      }

      if (ball.ownerId !== p.id) {
        const owner = players.find((o) => o.id === ball.ownerId);
        if (
          owner &&
          !owner.isHoldingBall &&
          owner.team !== p.team &&
          dXZ <= PLAYER_RADIUS + BALL_RADIUS + 0.14
        ) {
          // Realistic Ball Covering Check: cannot auto-pickpocket through a shielding carrier's back!
          if (isBallProtectedByBodyShield(owner, p, ball.pos)) {
            owner.jostleImpulse = Math.max(owner.jostleImpulse, 0.35);
            p.jostleImpulse = Math.max(p.jostleImpulse, 0.35);
            continue;
          }

          owner.tackleCooldown = 0.74;
          owner.shielding = 0;
          triggerPlayerAnim(p, PlayerAnimAction.LIGHT_TACKLE, 0.34);
          ball.ownerId = p.id;
          ball.lastTouchTeam = p.team;
          ball.lastTouchPlayerId = p.id;
          ball.stealImmunityTimer = 0.36;
          if (p.team === TeamSide.HOME) {
            state.stats.homeTackles++;
            state.controlledPlayerId = p.id;
          } else {
            state.stats.awayTackles++;
          }
          sounds.kickLight = true;
          return;
        }
      }
    }
  }
}

/**
 * Realistic Body-Weight, Strength & Momentum Collision Dynamics:
 * - Inverse-mass weighted separation (88kg Haaland / 86kg Araujo holds ground vs 67kg winger!)
 * - Low center-of-gravity shielding posture adds +24% effective anchor stability
 * - Inelastic normal momentum impulse + shoulder-to-shoulder rubbing friction & visible jostle lean!
 */
export function resolvePlayerCollisions(
  players: PlayerState[],
  ballOwnerId: string | null = null,
  sounds?: SoundEvents
): void {
  const minDist = PLAYER_RADIUS * 2.04;
  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      const a = players[i];
      const b = players[j];
      const dx = b.pos.x - a.pos.x;
      const dz = b.pos.z - a.pos.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.001 && d < minDist) {
        const nx = dx / d;
        const nz = dz / d;
        const overlap = minDist - d;

        const spdA = Math.hypot(a.vel.x, a.vel.z);
        const spdB = Math.hypot(b.vel.x, b.vel.z);
        const aPlantedStill = spdA < 0.05 && a.slideTimer <= 0 && b.slideTimer <= 0;
        const bPlantedStill = spdB < 0.05 && b.slideTimer <= 0 && a.slideTimer <= 0;

        const effMassA =
          a.massKg *
          (0.78 + a.strength * 0.36) *
          (a.id === ballOwnerId ? 1 + a.shielding * 0.24 : 1.0);
        const effMassB =
          b.massKg *
          (0.78 + b.strength * 0.36) *
          (b.id === ballOwnerId ? 1 + b.shielding * 0.24 : 1.0);

        const invA = aPlantedStill && !bPlantedStill ? 0 : 1 / effMassA;
        const invB = bPlantedStill && !aPlantedStill ? 0 : 1 / effMassB;
        const invSum = invA + invB || 1;
        const shareA = aPlantedStill && !bPlantedStill ? 0 : invA / invSum;
        const shareB = bPlantedStill && !aPlantedStill ? 0 : invB / invSum;

        a.pos.x -= nx * overlap * shareA;
        a.pos.z -= nz * overlap * shareA;
        b.pos.x += nx * overlap * shareB;
        b.pos.z += nz * overlap * shareB;

        // Relative velocity along collision normal (b relative to a)
        const rvx = b.vel.x - a.vel.x;
        const rvz = b.vel.z - a.vel.z;
        const velAlongNormal = rvx * nx + rvz * nz;

        if (velAlongNormal < 0) {
          const restitution = aPlantedStill || bPlantedStill ? 0.0 : 0.22;
          const jImpulse = (-(1 + restitution) * velAlongNormal) / invSum;
          const impX = jImpulse * nx;
          const impZ = jImpulse * nz;

          a.vel.x -= impX * invA;
          a.vel.z -= impZ * invA;
          b.vel.x += impX * invB;
          b.vel.z += impZ * invB;

          // Shoulder-to-shoulder tangential jostle drag between rivals
          if (a.team !== b.team) {
            const tx = -nz;
            const tz = nx;
            const relTang = rvx * tx + rvz * tz;
            const frictionJ = (-relTang * 0.16) / invSum;
            a.vel.x -= frictionJ * tx * invA;
            a.vel.z -= frictionJ * tz * invA;
            b.vel.x += frictionJ * tx * invB;
            b.vel.z += frictionJ * tz * invB;

            const clashIntensity = clamp(Math.abs(velAlongNormal) * 0.24, 0.16, 0.9);
            a.jostleImpulse = Math.max(a.jostleImpulse, clashIntensity * shareA * 1.8);
            b.jostleImpulse = Math.max(b.jostleImpulse, clashIntensity * shareB * 1.8);
            if (sounds && Math.abs(velAlongNormal) > 2.1) {
              sounds.bodyThud = true;
            }
          }
        }
      }
    }
  }
}

export function stepMatchEngine(
  state: MatchEngineState,
  input: InputSnapshot,
  rawDt: number
): void {
  const dt = Math.min(rawDt, 0.05);
  state.sounds = createEmptySounds();
  state.slideSprayEvent.active = false;

  if (state.cameraTrauma > 0) {
    state.cameraTrauma = Math.max(0, state.cameraTrauma - 1.6 * dt);
  }
  if (state.goalNetRipple.timer > 0) {
    state.goalNetRipple.timer = Math.max(0, state.goalNetRipple.timer - dt);
  }
  if (state.stats.bannerTimer > 0) {
    state.stats.bannerTimer = Math.max(0, state.stats.bannerTimer - dt);
    if (state.stats.bannerTimer === 0) {
      state.stats.lastEventBanner = null;
    }
  }
  if (state.chargeIndicator.flashTimer > 0) {
    state.chargeIndicator.flashTimer = Math.max(0, state.chargeIndicator.flashTimer - dt);
    if (state.chargeIndicator.flashTimer === 0 && !state.chargeIndicator.activeAction) {
      state.chargeIndicator.lockedPower = 0;
    }
  }

  if (state.hitstopTimer > 0) {
    state.hitstopTimer = Math.max(0, state.hitstopTimer - dt);
    return;
  }

  if (state.phase === MatchPhase.GOAL_CELEBRATION) {
    state.phaseTimer -= dt;
    stepBallPhysics(state, dt);
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      p.vel.x *= Math.exp(-3.8 * dt);
      p.vel.z *= Math.exp(-3.8 * dt);
      p.pos.x += p.vel.x * dt;
      p.pos.z += p.vel.z * dt;
      updatePlayerStaminaAndVertical(p, dt);
    }
    if (state.phaseTimer <= 0) {
      state.phase = MatchPhase.LIVE;
      arrangeKickoffPositions(state);
      state.sounds.whistleShort = true;
    }
    return;
  }

  if (state.phase === MatchPhase.HALFTIME || state.phase === MatchPhase.FULLTIME) {
    return;
  }

  // Advance 5-minute half clock
  state.stats.halfClockSeconds += dt;
  if (state.stats.halfClockSeconds >= HALF_DURATION_SECONDS) {
    state.stats.halfClockSeconds = HALF_DURATION_SECONDS;
    state.sounds.whistleLong = true;
    if (state.stats.half === 1) {
      state.phase = MatchPhase.HALFTIME;
      state.stats.lastEventBanner = 'Half-Time';
      state.stats.bannerTimer = 3.0;
    } else {
      state.phase = MatchPhase.FULLTIME;
      state.stats.lastEventBanner = 'Full-Time';
      state.stats.bannerTimer = 4.0;
    }
    return;
  }

  if (state.ball.ownerId) {
    const owner = state.players.find((p) => p.id === state.ball.ownerId);
    if (owner) {
      if (owner.team === TeamSide.HOME) state.stats.homePossessionTicks++;
      else state.stats.awayPossessionTicks++;
      // Update realistic Ball Covering (shielding) for whoever carries the ball (User OR AI!)
      updateBallCarrierShielding(owner, state.players, dt);
    }
  }

  // Reset shielding on non-carriers
  for (let i = 0; i < state.players.length; i++) {
    if (state.players[i].id !== state.ball.ownerId && state.players[i].shielding > 0) {
      state.players[i].shielding = Math.max(0, state.players[i].shielding - 8 * dt);
    }
  }

  updateAutoPlayerSwitch(state, input.switchJustPressed);

  const controlled =
    state.players.find((p) => p.id === state.controlledPlayerId) || state.players[0];
  const controlledHasBall = state.ball.ownerId === controlled.id;

  // User Controlled Player Movement + Minor Automatic Ball Collection Assist!
  const inputLen = Math.hypot(input.moveX, input.moveZ);
  let moveDirX = inputLen > 0.05 ? input.moveX / inputLen : 0;
  let moveDirZ = inputLen > 0.05 ? input.moveZ / inputLen : 0;
  let autoCollecting = false;

  if (controlled.slideTimer <= 0) {
    if (state.ball.ownerId === null) {
      const collectTarget = state.ball.aerialLandingPos || {
        x: state.ball.pos.x + state.ball.vel.x * 0.22,
        y: 0,
        z: state.ball.pos.z + state.ball.vel.z * 0.22,
      };
      const distToCollect = distXZ(controlled.pos, collectTarget);

      const looseBallSpd = Math.hypot(state.ball.vel.x, state.ball.vel.z);
      if (
        inputLen <= 0.05 &&
        ((state.ball.targetReceiverId === controlled.id && distToCollect < 3.6) ||
          (distToCollect < 2.1 && looseBallSpd > 1.3))
      ) {
        if (distToCollect > 0.22) {
          moveDirX = (collectTarget.x - controlled.pos.x) / distToCollect;
          moveDirZ = (collectTarget.z - controlled.pos.z) / distToCollect;
          autoCollecting = true;
        }
      } else if (inputLen > 0.05 && distToCollect < 3.0 && distToCollect > 0.15) {
        const toBallX = (collectTarget.x - controlled.pos.x) / distToCollect;
        const toBallZ = (collectTarget.z - controlled.pos.z) / distToCollect;
        const alignDot = moveDirX * toBallX + moveDirZ * toBallZ;
        if (alignDot > 0.15) {
          const bx = moveDirX * 0.7 + toBallX * 0.3;
          const bz = moveDirZ * 0.7 + toBallZ * 0.3;
          const bl = Math.hypot(bx, bz) || 1;
          moveDirX = bx / bl;
          moveDirZ = bz / bl;
        }
      }
    }

    const isMoving = inputLen > 0.05 || autoCollecting;
    controlled.isSprinting =
      input.sprintHeld &&
      isMoving &&
      controlled.stamina > 3 &&
      !controlled.isHoldingBall &&
      controlled.plantTimer <= 0;
    const maxHumanSpeed = getEffectiveMaxSpeed(controlled, controlledHasBall);

    if (isMoving) {
      const curSpd = Math.hypot(controlled.vel.x, controlled.vel.z);
      // Real Body-Weight Cut Inertia: planting cleat when reversing direction > 105° at speed!
      if (curSpd > 2.4 && (controlled.vel.x / curSpd) * moveDirX + (controlled.vel.z / curSpd) * moveDirZ < -0.26) {
        const cutBrake = Math.exp(-14.0 * dt);
        controlled.vel.x *= cutBrake;
        controlled.vel.z *= cutBrake;
        controlled.plantTimer = Math.max(controlled.plantTimer, 0.13);
        updatePlayerFacingSmooth(controlled, Math.atan2(moveDirZ, moveDirX), dt);
      } else {
        const speedScale = autoCollecting && !input.sprintHeld ? 0.9 : 1.0;
        const targetVx = moveDirX * maxHumanSpeed * speedScale;
        const targetVz = moveDirZ * maxHumanSpeed * speedScale;
        const massInertia = clamp(78 / controlled.massKg, 0.85, 1.12);
        const accelRate = (controlled.isSprinting ? 8.6 : 7.2) * massInertia;
        const accel = 1 - Math.exp(-accelRate * dt);
        controlled.vel.x += (targetVx - controlled.vel.x) * accel;
        controlled.vel.z += (targetVz - controlled.vel.z) * accel;
        updatePlayerFacingSmooth(controlled, Math.atan2(moveDirZ, moveDirX), dt);
      }
    } else {
      // Firm Turf-Cleat Stopping Friction + Static Lock so stationary players NEVER slide!
      const decel = Math.exp(-16.5 * dt);
      controlled.vel.x *= decel;
      controlled.vel.z *= decel;
      controlled.turnRate *= decel;
      if (Math.hypot(controlled.vel.x, controlled.vel.z) < 0.25) {
        controlled.vel.x = 0;
        controlled.vel.z = 0;
        controlled.turnRate = 0;
      }
      // Stationary ball carrier naturally scans / looks around the pitch
      if (controlledHasBall && controlled.kickTimer <= 0) {
        controlled.scanTimer = Math.max(controlled.scanTimer, 0.18);
      }
    }
  }

  // Clamp Goalkeeper inside 18-yard box while holding ball in hands
  if (controlled.isHoldingBall && controlled.role === PlayerRole.GK) {
    const ownGoalX = -getAttackDir(controlled.team) * PITCH_HALF_L;
    controlled.pos.x = clamp(
      controlled.pos.x,
      Math.min(ownGoalX + 0.8, ownGoalX + getAttackDir(controlled.team) * 15.2),
      Math.max(ownGoalX - 0.8, ownGoalX + getAttackDir(controlled.team) * 15.2)
    );
    controlled.pos.z = clamp(controlled.pos.z, -18.8, 18.8);
    controlled.animAction = PlayerAnimAction.GK_HOLD;
    controlled.animTimer = 0.5;
    controlled.animDuration = 1.0;
    controlled.gkHoldTimer -= dt;
  }

  // Exact Arrow-Key Directional Aim Vector + Live FIFA Power Indicator State!
  const aimX = inputLen > 0.05 ? input.moveX : Math.cos(controlled.facing);
  const aimZ = inputLen > 0.05 ? input.moveZ : Math.sin(controlled.facing);

  const distToBallXZ = distXZ(controlled.pos, state.ball.pos);
  const ballInHeaderZone =
    state.ball.ownerId === null &&
    state.ball.pos.y >= 1.0 &&
    state.ball.pos.y <= 2.95 &&
    distToBallXZ <= 2.45;

  // Live Charge Indicator tracking for ALL Passes (S, A, E) & Shots (D) when in possession or header zone!
  const canShowPowerBar =
    controlledHasBall ||
    ballInHeaderZone ||
    (state.ball.ownerId === null && state.ball.targetReceiverId === controlled.id);

  if (canShowPowerBar) {
    if (input.shootHeld) {
      state.chargeIndicator.activeAction = ActionType.SHOOT;
      state.chargeIndicator.power = input.shootCharge;
    } else if (input.lobHeld) {
      state.chargeIndicator.activeAction = ActionType.LOB_PASS;
      state.chargeIndicator.power = input.lobCharge;
    } else if (input.throughHeld) {
      state.chargeIndicator.activeAction = ActionType.THROUGH_BALL;
      state.chargeIndicator.power = input.throughCharge;
    } else if (input.lowPassHeld) {
      state.chargeIndicator.activeAction = ActionType.LOW_PASS;
      state.chargeIndicator.power = input.lowPassCharge;
    } else {
      state.chargeIndicator.activeAction = null;
      state.chargeIndicator.power = 0;
    }
  } else {
    state.chargeIndicator.activeAction = null;
    state.chargeIndicator.power = 0;
  }

  const previewPower =
    state.chargeIndicator.activeAction === ActionType.LOW_PASS
      ? input.lowPassCharge
      : state.chargeIndicator.activeAction === ActionType.LOB_PASS
        ? input.lobCharge
        : 0.5;
  const previewTarget = controlledHasBall
    ? findBestPassTarget(
        controlled,
        state.players,
        aimX,
        aimZ,
        state.chargeIndicator.activeAction === ActionType.LOB_PASS,
        Math.max(0.22, previewPower)
      )
    : null;
  state.bestPassTargetId = previewTarget ? previewTarget.id : null;

  const lockChargeFlash = (action: ActionType, pwr: number) => {
    state.chargeIndicator.activeAction = null;
    state.chargeIndicator.power = 0;
    state.chargeIndicator.lockedPower = clamp(pwr, 0.16, 1.0);
    state.chargeIndicator.flashTimer = 0.34;
  };

  // Execute Dual-Context FIFA Actions:
  // 1. Goalkeeper Hand Distribution (Charged Throw / Punt)
  if (controlledHasBall && controlled.isHoldingBall && controlled.role === PlayerRole.GK) {
    if (input.lowPassJustReleased) {
      const pwr = Math.max(0.22, input.lowPassCharge);
      lockChargeFlash(ActionType.LOW_PASS, pwr);
      performGoalkeeperDistribution(state, controlled, 'throw', aimX, aimZ, pwr);
    } else if (input.throughJustReleased) {
      const pwr = Math.max(0.26, input.throughCharge);
      lockChargeFlash(ActionType.THROUGH_BALL, pwr);
      performGoalkeeperDistribution(state, controlled, 'throw', aimX, aimZ, pwr);
    } else if (input.lobJustReleased) {
      const pwr = Math.max(0.3, input.lobCharge);
      lockChargeFlash(ActionType.LOB_PASS, pwr);
      performGoalkeeperDistribution(state, controlled, 'punt', aimX, aimZ, pwr);
    } else if (input.shootJustReleased) {
      const pwr = Math.max(0.35, input.shootCharge);
      lockChargeFlash(ActionType.SHOOT, pwr);
      performGoalkeeperDistribution(state, controlled, 'punt', aimX, aimZ, pwr);
    } else if (controlled.gkHoldTimer <= -0.6 && inputLen <= 0.05) {
      performGoalkeeperDistribution(
        state,
        controlled,
        'throw',
        getAttackDir(controlled.team),
        0,
        0.6
      );
    }
  }
  // 2. Outfield Ball Possession: Charged Low Pass (S), Lob Pass (A), Through Ball (E), Shoot (D)!
  else if (controlledHasBall) {
    if (input.lowPassJustReleased) {
      const pwr = Math.max(0.18, input.lowPassCharge);
      lockChargeFlash(ActionType.LOW_PASS, pwr);
      performBallAction(state, controlled, ActionType.LOW_PASS, aimX, aimZ, pwr);
    } else if (input.lobJustReleased) {
      const pwr = Math.max(0.22, input.lobCharge);
      lockChargeFlash(ActionType.LOB_PASS, pwr);
      performBallAction(state, controlled, ActionType.LOB_PASS, aimX, aimZ, pwr);
    } else if (input.throughJustReleased) {
      const pwr = Math.max(0.22, input.throughCharge);
      lockChargeFlash(ActionType.THROUGH_BALL, pwr);
      performBallAction(state, controlled, ActionType.THROUGH_BALL, aimX, aimZ, pwr);
    } else if (input.shootJustReleased) {
      const pwr = Math.max(0.24, input.shootCharge);
      lockChargeFlash(ActionType.SHOOT, pwr);
      performBallAction(state, controlled, ActionType.SHOOT, aimX, aimZ, pwr);
    }
  }
  // 3. Airborne Header Duel Zone
  else if (ballInHeaderZone) {
    if (input.shootJustReleased || input.shootJustPressed) {
      const pwr = Math.max(0.45, input.shootCharge);
      lockChargeFlash(ActionType.SHOOT, pwr);
      performHeaderAction(state, controlled, 'shot', aimX, aimZ, pwr);
    } else if (input.lowPassJustReleased || input.throughJustReleased) {
      const pwr = Math.max(0.35, input.lowPassCharge || input.throughCharge);
      lockChargeFlash(ActionType.LOW_PASS, pwr);
      performHeaderAction(state, controlled, 'pass', aimX, aimZ, pwr);
    } else if (input.lobJustReleased || input.lobJustPressed) {
      lockChargeFlash(ActionType.LOB_PASS, 0.72);
      performHeaderAction(state, controlled, 'clear', aimX, aimZ, 0.72);
    }
  }
  // 4. Off-Ball Defensive Actions: `A` = Realistic Sliding Tackle! `D` (or `S`) = Quick Light Standing Tackle!
  else if (controlled.slideTimer <= 0 && controlled.tackleCooldown <= 0) {
    if (input.lobJustPressed) {
      performSlideTackle(state, controlled, aimX, aimZ);
    } else if (input.shootJustPressed || input.lowPassJustReleased) {
      performLightStandingTackle(state, controlled, aimX, aimZ);
    }
  }

  // Build Live Symmetric Tactical Snapshot & Drive ALL 21 Non-Controlled Players
  const tacticalCtx = buildTacticalContext(state, controlled.id);

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.kickTimer > 0) p.kickTimer = Math.max(0, p.kickTimer - dt);
    if (p.headerTimer > 0) p.headerTimer = Math.max(0, p.headerTimer - dt);
    if (p.trapTimer > 0) p.trapTimer = Math.max(0, p.trapTimer - dt);
    if (p.tackleCooldown > 0) p.tackleCooldown = Math.max(0, p.tackleCooldown - dt);
    if (p.animTimer > 0 && !p.isHoldingBall) {
      p.animTimer = Math.max(0, p.animTimer - dt);
      if (p.animTimer === 0) p.animAction = PlayerAnimAction.NONE;
    }

    // Advance realistic ground-sliding tackle turf friction, active boot sweep & grounded stop!
    if (p.slideTimer > 0) {
      p.slideTimer = Math.max(0, p.slideTimer - dt);
      const slideFriction = Math.exp(-(p.slideTimer < 0.22 ? 9.5 : 3.4) * dt);
      p.vel.x *= slideFriction;
      p.vel.z *= slideFriction;
      if (p.slideTimer === 0 && Math.hypot(p.vel.x, p.vel.z) < 0.45) {
        p.vel.x = 0;
        p.vel.z = 0;
      }
      evaluateActiveSlideSweep(state, p);
      if (p.slideTimer > 0.25 && Math.hypot(p.vel.x, p.vel.z) > 3.2) {
        state.slideSprayEvent = { x: p.pos.x, z: p.pos.z, active: true };
      }
    } else if (p.id !== controlled.id) {
      updateTacticalSoccerBrain(p, state, tacticalCtx, controlled, dt);
    }

    p.pos.x = clamp(p.pos.x + p.vel.x * dt, -PITCH_HALF_L - 1.5, PITCH_HALF_L + 1.5);
    p.pos.z = clamp(p.pos.z + p.vel.z * dt, -PITCH_HALF_W - 1.5, PITCH_HALF_W + 1.5);

    // Distance-locked stride cadence: stride phase advances 1:1 with ground distance traveled
    // so boots NEVER skate on turf during slow walks, jogs, or decelerations!
    const speed = Math.hypot(p.vel.x, p.vel.z);
    if (speed > 0.12 && p.pos.y < 0.15 && p.slideTimer <= 0) {
      const stepStrideMeters = p.isSprinting ? 0.84 : 0.62;
      p.stridePhase = (p.stridePhase + (speed * dt) / stepStrideMeters * Math.PI) % (Math.PI * 2);
    }

    updatePlayerStaminaAndVertical(p, dt);
  }

  resolvePlayerCollisions(state.players, state.ball.ownerId, state.sounds);
  resolveBallInteractions(state);

  const outcome = stepBallPhysics(state, dt);

  if (outcome.scoredTeam) {
    if (outcome.scoredTeam === TeamSide.HOME) {
      state.stats.homeScore++;
      state.kickoffTeam = TeamSide.AWAY;
    } else {
      state.stats.awayScore++;
      state.kickoffTeam = TeamSide.HOME;
    }
    const scorer = state.players.find((p) => p.id === state.ball.lastTouchPlayerId);
    const viaHeader =
      state.ball.activePassType === ActionType.HEADER_SHOT ||
      (scorer && scorer.headerTimer > 0);
    const scorerLabel = scorer
      ? `${scorer.name} (#${scorer.shirtNumber})${viaHeader ? ' · Header!' : ''}`
      : outcome.scoredTeam;
    state.stats.lastEventBanner = `GOAL! ${scorerLabel}`;
    state.stats.bannerTimer = 2.8;
    state.phase = MatchPhase.GOAL_CELEBRATION;
    state.phaseTimer = 2.2;
    state.hitstopTimer = 0.05;
    state.cameraTrauma = 0.14;
    state.goalNetRipple = {
      side: outcome.scoredTeam === TeamSide.HOME ? TeamSide.AWAY : TeamSide.HOME,
      timer: 1.4,
    };
    state.sounds.goalCheer = true;
    state.sounds.whistleShort = true;
    return;
  }

  if (outcome.outOfBoundsReset) {
    const { pos, team, label } = outcome.outOfBoundsReset;
    state.ball.pos = { ...pos };
    state.ball.vel = { x: 0, y: 0, z: 0 };
    state.ball.spin = { x: 0, y: 0, z: 0 };
    state.ball.ownerId = null;
    state.ball.aerialLandingPos = null;

    for (let i = 0; i < state.players.length; i++) {
      state.players[i].isHoldingBall = false;
      state.players[i].gkHoldTimer = 0;
      state.players[i].slideTimer = 0;
    }

    let taker: PlayerState | null = null;
    let bestD = Infinity;
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      if (p.team !== team) continue;
      if (label !== 'Goal Kick' && p.role === PlayerRole.GK) continue;
      if (label === 'Goal Kick' && p.role !== PlayerRole.GK) continue;
      const d = distXZ(p.pos, pos);
      if (d < bestD) {
        bestD = d;
        taker = p;
      }
    }

    if (taker) {
      taker.pos.x = pos.x;
      taker.pos.y = 0;
      taker.pos.z = pos.z;
      taker.vel = { x: 0, y: 0, z: 0 };
      taker.facing = Math.atan2(-pos.z, getAttackDir(team) * 15);
      state.ball.ownerId = taker.id;
      state.ball.lastTouchTeam = team;
      state.ball.lastTouchPlayerId = taker.id;
      state.ball.stealImmunityTimer = 0.45;
      if (team === TeamSide.HOME) {
        state.controlledPlayerId = taker.id;
      } else {
        taker.aiDecisionTimer = 0.55;
      }
    }

    state.stats.lastEventBanner = `${label} — ${team === TeamSide.HOME ? 'Pulse XI' : 'Athletic AI'}`;
    state.stats.bannerTimer = 1.5;
    state.sounds.whistleShort = true;
  }
}
