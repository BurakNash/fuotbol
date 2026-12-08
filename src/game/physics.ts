import {
  BALL_RADIUS,
  GOAL_DEPTH,
  GOAL_HALF_W,
  GOAL_HEIGHT,
  GRAVITY,
  OFF_BALL_SPEED_MULTIPLIER,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PLAYER_JUMP_GRAVITY,
  SPRINT_SPEED_MULTIPLIER,
} from './constants';
import {
  ActionType,
  BallState,
  MatchEngineState,
  PlayerAnimAction,
  PlayerRole,
  PlayerState,
  TacticalIntent,
  TeamSide,
  Vec3,
} from './types';

export function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

export function distXZ(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

export function wrapAngle(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function getAttackDir(team: TeamSide): number {
  return team === TeamSide.HOME ? 1 : -1;
}

export function triggerPlayerAnim(
  player: PlayerState,
  action: PlayerAnimAction,
  duration: number
): void {
  player.animAction = action;
  player.animTimer = duration;
  player.animDuration = duration;
}

/** Updates dynamic player stamina & vertical jump physics */
export function updatePlayerStaminaAndVertical(player: PlayerState, dt: number): void {
  const speedSq = player.vel.x * player.vel.x + player.vel.z * player.vel.z;
  if (player.isSprinting && speedSq > 0.45 && player.slideTimer <= 0) {
    const roleEndurance =
      player.role === PlayerRole.CM || player.role === PlayerRole.FB ? 0.85 : 1.0;
    const massFactor = 0.86 + ((player.massKg - 68) / 24) * 0.22;
    player.stamina = clamp(player.stamina - 16.5 * roleEndurance * massFactor * dt, 0, 100);
  } else {
    const regenRate = speedSq < 1.1 ? 12.4 : 5.6;
    player.stamina = clamp(player.stamina + regenRate * dt, 0, 100);
  }

  if (player.trailingStamina > player.stamina) {
    player.trailingStamina = Math.max(
      player.stamina,
      player.trailingStamina - 20.0 * dt
    );
  } else {
    player.trailingStamina = player.stamina;
  }

  if (player.jostleImpulse > 0) {
    player.jostleImpulse = Math.max(0, player.jostleImpulse - 3.6 * dt);
  }
  if (player.stumbleTimer > 0) {
    player.stumbleTimer = Math.max(0, player.stumbleTimer - dt);
  }
  if (player.plantTimer > 0) {
    player.plantTimer = Math.max(0, player.plantTimer - dt);
  }
  if (player.scanTimer > 0) {
    player.scanTimer = Math.max(0, player.scanTimer - dt);
    player.scanPhase += dt * 4.4;
  }

  // Vertical 3D jump integration for headers & shot hops
  if (player.pos.y > 0 || player.jumpVelY !== 0) {
    player.pos.y += player.jumpVelY * dt;
    player.jumpVelY -= PLAYER_JUMP_GRAVITY * dt;
    if (player.pos.y <= 0) {
      player.pos.y = 0;
      player.jumpVelY = 0;
    }
  }
}

/**
 * FIFA-Calibrated Locomotion Speed:
 * - Without the ball (!hasBall), players run 20% faster (OFF_BALL_SPEED_MULTIPLIER = 1.20) than ball dribbling!
 * - Holding W (isSprinting) adds an explosive +38% sprint boost (SPRINT_SPEED_MULTIPLIER = 1.38) both when
 *   dribbling with the ball (fast knock-on sprint dribble!) and when sprinting off the ball!
 */
export function getEffectiveMaxSpeed(player: PlayerState, hasBall: boolean): number {
  const fatigueFactor =
    player.stamina >= 25 ? 1.0 : 0.78 + (player.stamina / 25) * 0.22;
  const canSprint =
    player.isSprinting &&
    player.stamina > 3 &&
    !player.isHoldingBall &&
    player.slideTimer <= 0;
  const sprintMult = canSprint ? SPRINT_SPEED_MULTIPLIER : 1.0;

  // Off-ball athletes run 20% faster than on-ball dribblers
  const possessionMult = player.isHoldingBall
    ? 0.82
    : hasBall
      ? 1.0
      : OFF_BALL_SPEED_MULTIPLIER;

  // Lowering center-of-gravity to physically shield the ball trades a bit of raw stride speed for balance
  const shieldPenalty = hasBall && !canSprint ? 1.0 - player.shielding * 0.14 : 1.0;
  const stumblePenalty = player.stumbleTimer > 0 ? 0.54 : 1.0;
  // Grounded body weight during plant-foot strike or first-touch trap prevents rapid arcade darting
  const plantWeightPenalty = player.plantTimer > 0 ? 0.42 : 1.0;
  const turnPenalty = 1.0 - Math.min(0.18, Math.abs(player.turnRate) * 0.02);

  return (
    player.baseSpeed *
    possessionMult *
    sprintMult *
    fatigueFactor *
    shieldPenalty *
    stumblePenalty *
    plantWeightPenalty *
    turnPenalty
  );
}

/** Checks whether the ball carrier's body is physically shielding the ball from a challenger's angle */
export function isBallProtectedByBodyShield(
  carrier: PlayerState,
  challenger: PlayerState,
  ballPos: Vec3
): boolean {
  if (carrier.shielding < 0.28 || carrier.isHoldingBall) return false;
  // Vector from challenger -> carrier vs carrier -> ball:
  // If > 0.24, carrier's hips & torso stand directly between challenger and the ball!
  const c2pX = carrier.pos.x - challenger.pos.x;
  const c2pZ = carrier.pos.z - challenger.pos.z;
  const c2pLen = Math.hypot(c2pX, c2pZ) || 1;

  const p2bX = ballPos.x - carrier.pos.x;
  const p2bZ = ballPos.z - carrier.pos.z;
  const p2bLen = Math.hypot(p2bX, p2bZ) || 1;

  const shieldDot = (c2pX / c2pLen) * (p2bX / p2bLen) + (c2pZ / c2pLen) * (p2bZ / p2bLen);
  return shieldDot > 0.24;
}

/**
 * Updates realistic close-quarters ball covering (shielding) for ANY ball carrier (User or AI):
 * When a rival defender closes within 2.4m, the carrier lowers their center of gravity, extends a feeler
 * arm toward the rival, and shifts the ball onto their safe far foot!
 */
export function updateBallCarrierShielding(
  carrier: PlayerState,
  players: PlayerState[],
  dt: number
): void {
  if (carrier.isHoldingBall || carrier.slideTimer > 0) {
    carrier.shielding = 0;
    return;
  }

  let closestRival: PlayerState | null = null;
  let closestDist = 2.45;
  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (opp.team === carrier.team || opp.slideTimer > 0.45) continue;
    const d = distXZ(carrier.pos, opp.pos);
    if (d < closestDist) {
      closestDist = d;
      closestRival = opp;
    }
  }

  if (closestRival) {
    const rivalAngle = Math.atan2(
      closestRival.pos.z - carrier.pos.z,
      closestRival.pos.x - carrier.pos.x
    );
    // Smooth angular tracking of rival pressure direction
    const angDiff = wrapAngle(rivalAngle - carrier.shieldRivalAngle);
    carrier.shieldRivalAngle = wrapAngle(
      carrier.shieldRivalAngle + angDiff * (1 - Math.exp(-14 * dt))
    );

    const proximity = clamp((2.45 - closestDist) / 1.45, 0, 1);
    const strengthBonus = 0.8 + carrier.strength * 0.25;
    // Sprinting flat-out forward reduces static shielding slightly compared to controlled close dribble
    const sprintScale = carrier.isSprinting ? 0.65 : 1.0;
    const targetShield = clamp(proximity * strengthBonus * sprintScale, 0, 1);
    carrier.shielding += (targetShield - carrier.shielding) * (1 - Math.exp(-12 * dt));
  } else {
    carrier.shielding *= Math.exp(-9 * dt);
    if (carrier.shielding < 0.01) carrier.shielding = 0;
  }
}

/** Evaluates how close an opponent defender stands to the passing lane segment A -> B */
export function evaluatePassLaneBlockPenalty(
  from: Vec3,
  to: Vec3,
  passerTeam: TeamSide,
  players: PlayerState[]
): { penalty: number; lateralClearSide: number } {
  const segX = to.x - from.x;
  const segZ = to.z - from.z;
  const segLenSq = segX * segX + segZ * segZ;
  if (segLenSq < 1) return { penalty: 0, lateralClearSide: 0 };

  const segLen = Math.sqrt(segLenSq);
  const perpX = -segZ / segLen;
  const perpZ = segX / segLen;

  let penalty = 0;
  let sideBias = 0;

  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (opp.team === passerTeam) continue;

    const relX = opp.pos.x - from.x;
    const relZ = opp.pos.z - from.z;
    const t = (relX * segX + relZ * segZ) / segLenSq;
    if (t < 0.08 || t > 0.95) continue;

    const projX = from.x + segX * t;
    const projZ = from.z + segZ * t;
    const perpDist = Math.hypot(opp.pos.x - projX, opp.pos.z - projZ);

    if (perpDist < 2.65) {
      penalty += (2.65 - perpDist) * 7.6;
      const signedSide = (opp.pos.x - projX) * perpX + (opp.pos.z - projZ) * perpZ;
      sideBias -= Math.sign(signedSide || 1) * (2.65 - perpDist);
    }
  }

  return { penalty, lateralClearSide: clamp(sideBias, -1.6, 1.6) };
}

/**
 * FIFA Power-Matched & Arrow-Directed Teammate Selector:
 * - Honors user's Arrow-key direction inside a strict 44° cone first (fallback 72° cone).
 * - Scales ideal receiver distance by charged `power01` (0..1) and `passer.passPower`!
 *   Light tap -> nearest short option; Heavy charge -> skips short player to hit far teammate along the lane!
 */
export function findBestPassTarget(
  passer: PlayerState,
  players: PlayerState[],
  aimDirX: number,
  aimDirZ: number,
  preferLong: boolean,
  power01 = 0.52
): PlayerState | null {
  const normLen = Math.hypot(aimDirX, aimDirZ) || 1;
  const ax = aimDirX / normLen;
  const az = aimDirZ / normLen;

  const pClamped = clamp(power01, 0.12, 1.0);
  const playerRangeMult = 0.8 + passer.passPower * 0.25;
  const idealDist = preferLong
    ? (10.0 + pClamped * 36.0) * playerRangeMult
    : (5.8 + pClamped * 28.0) * playerRangeMult;
  const maxRange = preferLong ? 56 * playerRangeMult : 44 * playerRangeMult;

  const searchWithMinDot = (minDot: number): PlayerState | null => {
    let bestScore = -Infinity;
    let bestTarget: PlayerState | null = null;

    for (let i = 0; i < players.length; i++) {
      const candidate = players[i];
      if (candidate.team !== passer.team || candidate.id === passer.id) continue;

      const dx = candidate.pos.x - passer.pos.x;
      const dz = candidate.pos.z - passer.pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 2.2 || dist > maxRange) continue;

      const dirDot = (dx / dist) * ax + (dz / dist) * az;
      if (dirDot < minDot) continue;

      const angleRad = Math.acos(clamp(dirDot, -1, 1));
      const { penalty } = evaluatePassLaneBlockPenalty(
        passer.pos,
        candidate.pos,
        passer.team,
        players
      );

      // Strong FIFA power-distance matching so light taps hit short & heavy charges skip short options to hit far teammates!
      const underReachPenalty =
        pClamped > 0.68 && dist < idealDist * 0.5 ? (idealDist * 0.5 - dist) * 1.85 : 0;
      const distPenalty = Math.abs(dist - idealDist) * 1.45 + underReachPenalty;
      const drivenLaneScale = preferLong ? 0.22 : 1.0 - pClamped * 0.38;
      const laneCost = penalty * drivenLaneScale;
      const callBonus = candidate.callForBallTimer > 0 ? 4.5 : 0;

      const score = dirDot * 66 - angleRad * 30 - distPenalty - laneCost + callBonus;
      if (score > bestScore) {
        bestScore = score;
        bestTarget = candidate;
      }
    }
    return bestTarget;
  };

  const strictMatch = searchWithMinDot(0.72);
  if (strictMatch) return strictMatch;

  return searchWithMinDot(0.28);
}

/** Finds arrow-aligned runner & power-scaled space lead point for Through Ball (E) */
export function computeThroughBallTarget(
  passer: PlayerState,
  players: PlayerState[],
  aimDirX: number,
  aimDirZ: number,
  power01 = 0.56
): { receiver: PlayerState | null; targetPoint: Vec3 } {
  const attackDir = getAttackDir(passer.team);
  const normLen = Math.hypot(aimDirX, aimDirZ) || 1;
  const ax = aimDirX / normLen;
  const az = aimDirZ / normLen;

  const pClamped = clamp(power01, 0.15, 1.0);
  const playerRangeMult = 0.8 + passer.passPower * 0.25;
  const fallbackReach = (8.0 + pClamped * 24.0) * playerRangeMult;

  let bestReceiver: PlayerState | null = null;
  let bestPoint: Vec3 = {
    x: clamp(passer.pos.x + ax * fallbackReach, -PITCH_HALF_L + 3.5, PITCH_HALF_L - 3.5),
    y: BALL_RADIUS,
    z: clamp(passer.pos.z + az * fallbackReach, -PITCH_HALF_W + 2.5, PITCH_HALF_W - 2.5),
  };
  let bestScore = -Infinity;

  const idealRunnerDist = (6.5 + pClamped * 26.0) * playerRangeMult;

  for (let i = 0; i < players.length; i++) {
    const mate = players[i];
    if (mate.team !== passer.team || mate.id === passer.id || mate.role === PlayerRole.GK) {
      continue;
    }

    const dx = mate.pos.x - passer.pos.x;
    const dz = mate.pos.z - passer.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 3.2 || dist > 48) continue;

    const dot = (dx / dist) * ax + (dz / dist) * az;
    if (dot < 0.22) continue;

    const baseLead =
      mate.role === PlayerRole.ST || mate.role === PlayerRole.WG ? 4.5 : 3.5;
    const powerLead = (baseLead + pClamped * 10.5) * playerRangeMult;

    const spaceDirX = attackDir * 0.7 + ax * 0.3;
    const spaceDirZ = az * 0.38;
    const leadX = clamp(
      mate.pos.x + spaceDirX * powerLead + mate.vel.x * 0.48,
      -PITCH_HALF_L + 3.2,
      PITCH_HALF_L - 3.2
    );
    const leadZ = clamp(
      mate.pos.z + spaceDirZ * powerLead + mate.vel.z * 0.48,
      -PITCH_HALF_W + 2.4,
      PITCH_HALF_W - 2.4
    );

    const candidatePt = { x: leadX, y: BALL_RADIUS, z: leadZ };
    const { penalty, lateralClearSide } = evaluatePassLaneBlockPenalty(
      passer.pos,
      candidatePt,
      passer.team,
      players
    );

    const safePoint: Vec3 = {
      x: leadX,
      y: BALL_RADIUS,
      z: clamp(leadZ + lateralClearSide * 1.1, -PITCH_HALF_W + 2.4, PITCH_HALF_W - 2.4),
    };

    const forwardGain = (leadX - passer.pos.x) * attackDir;
    const roleBonus =
      mate.role === PlayerRole.ST ? 9 : mate.role === PlayerRole.WG ? 7 : 3;
    const activeRunBonus =
      mate.tacticalIntent === TacticalIntent.RUN_THROUGH ||
      mate.tacticalIntent === TacticalIntent.OVERLAP_RUN
        ? 8.5
        : 0;
    const callBonus = mate.callForBallTimer > 0 ? 5.0 : 0;
    const distDiffCost = Math.abs(dist - idealRunnerDist) * 0.72;

    const score =
      dot * 56 +
      forwardGain * 0.55 +
      roleBonus +
      activeRunBonus +
      callBonus -
      distDiffCost -
      penalty * 0.65;

    if (score > bestScore) {
      bestScore = score;
      bestReceiver = mate;
      bestPoint = safePoint;
    }
  }

  return { receiver: bestReceiver, targetPoint: bestPoint };
}

/** Predicts where an airborne ball will first hit turf y = BALL_RADIUS */
export function predictAerialLandingPoint(ball: BallState): Vec3 | null {
  if (ball.pos.y <= BALL_RADIUS + 0.35 && Math.abs(ball.vel.y) < 1.8) {
    return null;
  }
  const dy = Math.max(0, ball.pos.y - BALL_RADIUS);
  const disc = ball.vel.y * ball.vel.y + 2 * GRAVITY * dy;
  if (disc <= 0) return null;
  const t = (ball.vel.y + Math.sqrt(disc)) / GRAVITY;
  if (t <= 0.05 || t > 3.5) return null;

  const dragFactor = (1 - Math.exp(-0.34 * t)) / 0.34;
  return {
    x: clamp(ball.pos.x + ball.vel.x * dragFactor, -PITCH_HALF_L + 1, PITCH_HALF_L - 1),
    y: BALL_RADIUS,
    z: clamp(ball.pos.z + ball.vel.z * dragFactor, -PITCH_HALF_W + 1, PITCH_HALF_W - 1),
  };
}

/** Executes 3D Jumping Header (Attacking Goal Header, Cushioned Header Pass, or Clearing Header) */
export function performHeaderAction(
  state: MatchEngineState,
  actor: PlayerState,
  mode: 'shot' | 'pass' | 'clear',
  aimX: number,
  aimZ: number,
  power01 = 0.65
): void {
  const { ball, players, stats, sounds } = state;
  const attackDir = getAttackDir(actor.team);

  const hasAim = Math.hypot(aimX, aimZ) > 0.15;
  const dirX = hasAim ? aimX : attackDir;
  const dirZ = hasAim ? aimZ : 0;
  const len = Math.hypot(dirX, dirZ) || 1;
  const nx = dirX / len;
  const nz = dirZ / len;

  if (actor.pos.y < 0.25) {
    actor.jumpVelY = 5.9;
  }
  actor.headerTimer = 0.44;
  triggerPlayerAnim(actor, PlayerAnimAction.HEADER, 0.46);

  ball.ownerId = null;
  ball.lastTouchTeam = actor.team;
  ball.lastTouchPlayerId = actor.id;
  ball.stealImmunityTimer = 0.22;
  ball.impactDeform = 1.0;
  ball.passOrigin = { ...ball.pos };

  const pClamped = clamp(power01, 0.2, 1.0);

  if (mode === 'shot') {
    const goalX = attackDir * PITCH_HALF_L;
    const cornerZ = hasAim ? clamp(nz * 3.3, -3.4, 3.4) : clamp(-actor.pos.z * 0.3, -2.5, 2.5);
    const dx = goalX - ball.pos.x;
    const dz = cornerZ - ball.pos.z;
    const d = Math.hypot(dx, dz) || 1;

    const headerSpeed = 15.5 + pClamped * 6.5;
    ball.vel.x = (dx / d) * headerSpeed;
    ball.vel.y = ball.pos.y > 1.7 ? -1.8 : 1.1;
    ball.vel.z = (dz / d) * headerSpeed;
    ball.spin = { x: 0, y: nz * 2.0, z: -3.5 * attackDir };
    ball.activePassType = ActionType.HEADER_SHOT;
    ball.passTarget = { x: goalX, y: 0.9, z: cornerZ };
    ball.passLineTimer = 0.55;
    ball.targetReceiverId = null;

    actor.facing = Math.atan2(dz, dx);
    state.cameraTrauma = Math.max(state.cameraTrauma, 0.14);
    if (actor.team === TeamSide.HOME) {
      stats.homeShots++;
      stats.homeHeaders++;
    } else {
      stats.awayShots++;
      stats.awayHeaders++;
    }
    sounds.headerThud = true;
    if (d < 22) sounds.crowdSwell = true;
    return;
  }

  if (mode === 'clear') {
    const clearX = attackDir;
    const clearZ = actor.pos.z >= 0 ? 0.55 : -0.55;
    const cl = Math.hypot(clearX, clearZ);
    const clearSpd = 14.0 + pClamped * 5.0;
    ball.vel.x = (clearX / cl) * clearSpd;
    ball.vel.y = 6.5;
    ball.vel.z = (clearZ / cl) * clearSpd;
    ball.spin = { x: 0, y: 0, z: 0 };
    ball.activePassType = ActionType.HEADER_PASS;
    ball.passTarget = {
      x: clamp(ball.pos.x + ball.vel.x * 0.9, -PITCH_HALF_L, PITCH_HALF_L),
      y: BALL_RADIUS,
      z: clamp(ball.pos.z + ball.vel.z * 0.9, -PITCH_HALF_W, PITCH_HALF_W),
    };
    ball.passLineTimer = 0.6;
    ball.targetReceiverId = null;
    actor.facing = Math.atan2(clearZ, clearX);
  } else {
    const target = findBestPassTarget(actor, players, nx, nz, false, pClamped);
    let tx = clamp(ball.pos.x + nx * (8 + pClamped * 10), -PITCH_HALF_L + 2, PITCH_HALF_L - 2);
    let tz = clamp(ball.pos.z + nz * (8 + pClamped * 10), -PITCH_HALF_W + 2, PITCH_HALF_W - 2);
    if (target) {
      tx = target.pos.x + target.vel.x * 0.35;
      tz = target.pos.z + target.vel.z * 0.35;
      ball.targetReceiverId = target.id;
      if (actor.team === TeamSide.HOME) {
        state.controlledPlayerId = target.id;
      }
    } else {
      ball.targetReceiverId = null;
    }

    const dx = tx - ball.pos.x;
    const dz = tz - ball.pos.z;
    const dist = Math.hypot(dx, dz) || 1;
    const spd = clamp(8.8 + pClamped * 9.5, 9.5, 18.5);
    ball.vel.x = (dx / dist) * spd;
    ball.vel.y = 1.6;
    ball.vel.z = (dz / dist) * spd;
    ball.spin = { x: 0, y: 0, z: 0 };
    ball.activePassType = ActionType.HEADER_PASS;
    ball.passTarget = { x: tx, y: BALL_RADIUS, z: tz };
    ball.passLineTimer = 0.65;
    actor.facing = Math.atan2(dz, dx);
  }

  if (actor.team === TeamSide.HOME) {
    stats.homePasses++;
    stats.homeHeaders++;
  } else {
    stats.awayPasses++;
    stats.awayHeaders++;
  }
  sounds.headerThud = true;
}

/**
 * Executes FIFA Power-Calibrated Ball Actions:
 * - LOW_PASS (S): Reach & ball velocity scale accurately with `power01` and `actor.passPower`!
 * - LOB_PASS (A): Aerial distance, arc height & flight reach scale accurately with `power01` & `actor.passPower`!
 * - THROUGH_BALL (E): Space lead & zip velocity scale accurately with `power01` & `actor.passPower`!
 * - SHOOT (D): Strike velocity, loft height & dip scale accurately with `power01` & `actor.shotPower`!
 */
export function performBallAction(
  state: MatchEngineState,
  actor: PlayerState,
  action: ActionType,
  aimX: number,
  aimZ: number,
  power01 = 0.55
): void {
  const { ball, players, stats, sounds } = state;
  const attackDir = getAttackDir(actor.team);

  const hasAim = Math.hypot(aimX, aimZ) > 0.15;
  const dirX = hasAim ? aimX : Math.cos(actor.facing);
  const dirZ = hasAim ? aimZ : Math.sin(actor.facing);
  const dirLen = Math.hypot(dirX, dirZ) || 1;
  const nx = dirX / dirLen;
  const nz = dirZ / dirLen;

  const clampedPower = clamp(power01, 0.14, 1.0);
  const passSkillMult = 0.78 + actor.passPower * 0.28; // ~0.99 .. 1.055 for elite passers
  const shotSkillMult = 0.8 + actor.shotPower * 0.24;

  actor.shielding = 0;
  ball.ownerId = null;
  ball.lastTouchTeam = actor.team;
  ball.lastTouchPlayerId = actor.id;
  ball.stealImmunityTimer = 0.2;
  ball.passOrigin = { x: ball.pos.x, y: ball.pos.y, z: ball.pos.z };
  ball.activePassType = action;

  if (action === ActionType.LOW_PASS) {
    // Grass friction mu = 1.58 => stopping reach D = v0 / 1.58!
    const rawPowerReach = (6.5 + clampedPower * 31.5) * passSkillMult;
    const target = findBestPassTarget(actor, players, nx, nz, false, clampedPower);

    let dirToTargetX = nx;
    let dirToTargetZ = nz;
    let curveSpinY = 0;
    let effectiveReach = rawPowerReach;

    if (target) {
      const { lateralClearSide } = evaluatePassLaneBlockPenalty(
        ball.pos,
        target.pos,
        actor.team,
        players
      );
      const rawDx = target.pos.x - ball.pos.x;
      const rawDz = target.pos.z - ball.pos.z;
      const rawLen = Math.hypot(rawDx, rawDz) || 1;
      const perpX = -rawDz / rawLen;
      const perpZ = rawDx / rawLen;

      const aimPtX =
        target.pos.x + target.vel.x * 0.34 + perpX * lateralClearSide * 0.75;
      const aimPtZ =
        target.pos.z + target.vel.z * 0.34 + perpZ * lateralClearSide * 0.75;
      const aimDx = aimPtX - ball.pos.x;
      const aimDz = aimPtZ - ball.pos.z;
      const targetDist = Math.hypot(aimDx, aimDz) || 1;

      dirToTargetX = aimDx / targetDist;
      dirToTargetZ = aimDz / targetDist;
      curveSpinY = -lateralClearSide * 1.35;

      // FIFA Semi-Assisted Pass Reach: 72% user power bar + 28% receiver distance assist,
      // plus crisp arrival zip when power >= receiver distance!
      effectiveReach = rawPowerReach * 0.72 + (targetDist + 3.2) * 0.28;

      ball.targetReceiverId = target.id;
      if (actor.team === TeamSide.HOME) {
        state.controlledPlayerId = target.id;
      }
    } else {
      ball.targetReceiverId = null;
    }

    // Exact initial speed solved from turf friction mu = 1.58 so ball travels `effectiveReach` meters!
    const speed = clamp(effectiveReach * 0.62 + 3.2, 7.2, 24.5 * passSkillMult);
    const tx = clamp(
      ball.pos.x + dirToTargetX * effectiveReach,
      -PITCH_HALF_L + 1.5,
      PITCH_HALF_L - 1.5
    );
    const tz = clamp(
      ball.pos.z + dirToTargetZ * effectiveReach,
      -PITCH_HALF_W + 1.5,
      PITCH_HALF_W - 1.5
    );

    ball.vel.x = dirToTargetX * speed;
    ball.vel.y = clampedPower > 0.8 ? 0.52 : 0.22; // driven passes skip slightly off turf
    ball.vel.z = dirToTargetZ * speed;
    ball.spin = { x: 0, y: curveSpinY, z: 0 };
    ball.impactDeform = 0.35 + clampedPower * 0.45;
    ball.passTarget = { x: tx, y: BALL_RADIUS, z: tz };
    ball.passLineTimer = 0.75;

    actor.facing = Math.atan2(dirToTargetZ, dirToTargetX);
    actor.kickTimer = 0.46;
    actor.plantTimer = 0.32 + clampedPower * 0.12;
    actor.scanTimer = 0;
    // Plant standing foot firmly into turf: brake cross-momentum & transfer weight forward
    const followStep = 0.85 + clampedPower * 0.75;
    actor.vel.x = actor.vel.x * 0.34 + dirToTargetX * followStep;
    actor.vel.z = actor.vel.z * 0.34 + dirToTargetZ * followStep;
    triggerPlayerAnim(
      actor,
      clampedPower > 0.82 ? PlayerAnimAction.SHOOT : PlayerAnimAction.PASS_LOW,
      0.52
    );

    if (actor.team === TeamSide.HOME) stats.homePasses++;
    else stats.awayPasses++;
    if (clampedPower > 0.78) sounds.kickHeavy = true;
    else sounds.kickLight = true;
    return;
  }

  if (action === ActionType.LOB_PASS) {
    const rawPowerReach = (9.5 + clampedPower * 40.5) * passSkillMult;
    const target = findBestPassTarget(actor, players, nx, nz, true, clampedPower);

    let dirToTargetX = nx;
    let dirToTargetZ = nz;
    let effectiveReach = rawPowerReach;

    if (target) {
      const leadX = target.pos.x + target.vel.x * 0.55;
      const leadZ = target.pos.z + target.vel.z * 0.55;
      const dx = leadX - ball.pos.x;
      const dz = leadZ - ball.pos.z;
      const targetDist = Math.hypot(dx, dz) || 1;
      dirToTargetX = dx / targetDist;
      dirToTargetZ = dz / targetDist;
      effectiveReach = rawPowerReach * 0.7 + targetDist * 0.3;

      ball.targetReceiverId = target.id;
      if (actor.team === TeamSide.HOME) {
        state.controlledPlayerId = target.id;
      }
    } else {
      ball.targetReceiverId = null;
    }

    const tx = clamp(
      ball.pos.x + dirToTargetX * effectiveReach,
      -PITCH_HALF_L + 1.8,
      PITCH_HALF_L - 1.8
    );
    const tz = clamp(
      ball.pos.z + dirToTargetZ * effectiveReach,
      -PITCH_HALF_W + 1.8,
      PITCH_HALF_W - 1.8
    );
    const actualDist = Math.hypot(tx - ball.pos.x, tz - ball.pos.z) || 1;

    // Solve 3D lofted projectile kinematics matching exact power-scaled landing distance!
    const flightTime = clamp(0.86 + actualDist * 0.029, 0.92, 2.08);
    // Compensate for airDrag = exp(-0.34 * t)
    const dragIntegral = (1 - Math.exp(-0.34 * flightTime)) / 0.34;
    const horizSpeed = actualDist / Math.max(0.35, dragIntegral);
    const vertSpeed = 0.5 * GRAVITY * flightTime;

    ball.vel.x = dirToTargetX * horizSpeed;
    ball.vel.y = clamp(vertSpeed, 6.8, 15.2);
    ball.vel.z = dirToTargetZ * horizSpeed;
    ball.spin = { x: 0, y: 0.65, z: -4.6 * Math.sign(dirToTargetX || 1) };
    ball.impactDeform = 0.48 + clampedPower * 0.38;
    ball.passTarget = { x: tx, y: BALL_RADIUS, z: tz };
    ball.passLineTimer = 1.25;

    actor.facing = Math.atan2(dirToTargetZ, dirToTargetX);
    actor.kickTimer = 0.56;
    actor.plantTimer = 0.42 + clampedPower * 0.12;
    actor.scanTimer = 0;
    const lobFollow = 0.95 + clampedPower * 0.85;
    actor.vel.x = actor.vel.x * 0.3 + dirToTargetX * lobFollow;
    actor.vel.z = actor.vel.z * 0.3 + dirToTargetZ * lobFollow;
    triggerPlayerAnim(actor, PlayerAnimAction.PASS_LOB, 0.6);

    if (actor.team === TeamSide.HOME) stats.homePasses++;
    else stats.awayPasses++;
    sounds.kickLob = true;
    return;
  }

  if (action === ActionType.THROUGH_BALL) {
    const { receiver, targetPoint } = computeThroughBallTarget(
      actor,
      players,
      nx,
      nz,
      clampedPower
    );
    ball.targetReceiverId = receiver ? receiver.id : null;
    if (receiver) {
      receiver.aiTargetPos = { ...targetPoint };
      receiver.isSprinting = true;
      if (actor.team === TeamSide.HOME) {
        state.controlledPlayerId = receiver.id;
      }
    }

    const dx = targetPoint.x - ball.pos.x;
    const dz = targetPoint.z - ball.pos.z;
    const dist = Math.hypot(dx, dz) || 1;
    const powerReach = (8.0 + clampedPower * 28.5) * passSkillMult;
    const effectiveReach = receiver ? powerReach * 0.65 + (dist + 3.0) * 0.35 : powerReach;
    const speed = clamp(effectiveReach * 0.64 + 3.4, 8.2, 23.2 * passSkillMult);

    ball.vel.x = (dx / dist) * speed;
    ball.vel.y = 0.32;
    ball.vel.z = (dz / dist) * speed;
    ball.spin = { x: 0, y: 1.65, z: 0 };
    ball.impactDeform = 0.45 + clampedPower * 0.35;
    ball.passTarget = {
      x: clamp(ball.pos.x + (dx / dist) * effectiveReach, -PITCH_HALF_L + 2, PITCH_HALF_L - 2),
      y: BALL_RADIUS,
      z: clamp(ball.pos.z + (dz / dist) * effectiveReach, -PITCH_HALF_W + 2, PITCH_HALF_W - 2),
    };
    ball.passLineTimer = 0.95;

    actor.facing = Math.atan2(dz, dx);
    actor.kickTimer = 0.48;
    actor.plantTimer = 0.34 + clampedPower * 0.12;
    actor.scanTimer = 0;
    const throughFollow = 0.9 + clampedPower * 0.8;
    actor.vel.x = actor.vel.x * 0.35 + (dx / dist) * throughFollow;
    actor.vel.z = actor.vel.z * 0.35 + (dz / dist) * throughFollow;
    triggerPlayerAnim(actor, PlayerAnimAction.PASS_LOW, 0.52);

    if (actor.team === TeamSide.HOME) stats.homePasses++;
    else stats.awayPasses++;
    sounds.kickLight = true;
    return;
  }

  if (action === ActionType.SHOOT) {
    const goalX = attackDir * PITCH_HALF_L;
    // Over-charging past 92% adds slight FIFA wildness/spread; controlled 30..85% hits razor corners!
    const overchargeSpread =
      clampedPower > 0.92 ? (clampedPower - 0.92) * 8.5 * (actor.index % 2 === 0 ? 1 : -1) : 0;
    const cornerBias = hasAim
      ? clamp(nz * 3.55 + overchargeSpread, -3.85, 3.85)
      : clamp(actor.pos.z * -0.25 + overchargeSpread, -2.75, 2.75);
    const targetZ = cornerBias;
    const dx = goalX - ball.pos.x;
    const dz = targetZ - ball.pos.z;
    const dist = Math.hypot(dx, dz) || 1;

    const shotSpeed = (14.6 + clampedPower * 13.6) * shotSkillMult;
    // Low tap = grass-skimming low driven shot; high power = rising top-bins / crossbar rocket!
    const loft = 0.42 + Math.pow(clampedPower, 1.32) * 4.5;

    ball.vel.x = (dx / dist) * shotSpeed;
    ball.vel.y = loft;
    ball.vel.z = (dz / dist) * shotSpeed;
    ball.spin = {
      x: 0,
      y: clamp(nz * 4.5, -4.8, 4.8),
      z: 5.4 * attackDir,
    };
    ball.impactDeform = 0.65 + clampedPower * 0.35;
    ball.targetReceiverId = null;
    ball.passTarget = { x: goalX, y: clamp(loft * 0.45, 0.3, 2.7), z: targetZ };
    ball.passLineTimer = 0.55;

    actor.facing = Math.atan2(dz, dx);
    actor.kickTimer = 0.62;
    actor.plantTimer = 0.46 + clampedPower * 0.14;
    actor.scanTimer = 0;
    const shotFollow = 1.05 + clampedPower * 1.1;
    actor.vel.x = actor.vel.x * 0.28 + (dx / dist) * shotFollow;
    actor.vel.z = actor.vel.z * 0.28 + (dz / dist) * shotFollow;
    if (clampedPower > 0.65 && actor.pos.y <= 0.02) {
      actor.jumpVelY = 1.35;
    }
    triggerPlayerAnim(actor, PlayerAnimAction.SHOOT, 0.64);

    state.cameraTrauma = Math.max(state.cameraTrauma, 0.05 + clampedPower * 0.08);
    if (actor.team === TeamSide.HOME) stats.homeShots++;
    else stats.awayShots++;
    sounds.kickHeavy = true;
    if (dist < 26) sounds.crowdSwell = true;
  }
}

/**
 * Executes Realistic FIFA Sliding Tackle (Off-Ball `A` Key or AI Last-Ditch Block!):
 * Commits player into a turf-skidding ground slide with extended sweeping leg reach and grass spray!
 */
export function performSlideTackle(
  state: MatchEngineState,
  actor: PlayerState,
  aimX: number,
  aimZ: number
): void {
  if (actor.tackleCooldown > 0 || actor.slideTimer > 0 || actor.role === PlayerRole.GK) {
    return;
  }

  const { ball } = state;
  const toBallX = ball.pos.x - actor.pos.x;
  const toBallZ = ball.pos.z - actor.pos.z;
  const distToBall = Math.hypot(toBallX, toBallZ);

  const hasInputAim = Math.hypot(aimX, aimZ) > 0.15;
  let dirX = hasInputAim ? aimX : Math.cos(actor.facing);
  let dirZ = hasInputAim ? aimZ : Math.sin(actor.facing);
  const dLen = Math.hypot(dirX, dirZ) || 1;
  dirX /= dLen;
  dirZ /= dLen;

  // Smart tackle assist: if sliding within 3.8m and generally facing the ball, snap-blend toward ball lead!
  if (distToBall > 0.15 && distToBall < 3.85) {
    const leadBallX = ball.pos.x + ball.vel.x * 0.14 - actor.pos.x;
    const leadBallZ = ball.pos.z + ball.vel.z * 0.14 - actor.pos.z;
    const lbLen = Math.hypot(leadBallX, leadBallZ) || 1;
    const alignDot = dirX * (leadBallX / lbLen) + dirZ * (leadBallZ / lbLen);
    if (!hasInputAim || alignDot > 0.18) {
      const bx = dirX * 0.28 + (leadBallX / lbLen) * 0.72;
      const bz = dirZ * 0.28 + (leadBallZ / lbLen) * 0.72;
      const bl = Math.hypot(bx, bz) || 1;
      dirX = bx / bl;
      dirZ = bz / bl;
    }
  }

  const currentSpd = Math.hypot(actor.vel.x, actor.vel.z);
  const slideInitialSpd = clamp(currentSpd * 1.14 + 4.0, 6.2, 8.5);

  actor.slideDirX = dirX;
  actor.slideDirZ = dirZ;
  actor.vel.x = dirX * slideInitialSpd;
  actor.vel.z = dirZ * slideInitialSpd;
  actor.facing = Math.atan2(dirZ, dirX);
  actor.slideTimer = 0.72;
  actor.plantTimer = 0.92; // includes grounded push-off-turf standing recovery weight!
  actor.tackleCooldown = 1.12;
  actor.isSprinting = false;
  actor.callForBallTimer = 0;

  triggerPlayerAnim(actor, PlayerAnimAction.SLIDE_TACKLE, 0.76);
  state.sounds.slideTurf = true;
  state.slideSprayEvent = { x: actor.pos.x, z: actor.pos.z, active: true };
}

/**
 * Evaluates active ground-slide leg sweep every frame while `slider.slideTimer > 0.18`:
 * Checks extended sweeping boot capsule in front of slider, respecting body-shielding rules!
 */
export function evaluateActiveSlideSweep(
  state: MatchEngineState,
  slider: PlayerState
): void {
  if (slider.slideTimer <= 0.18 || state.ball.stealImmunityTimer > 0) return;
  const { ball, players, stats, sounds } = state;

  const owner = ball.ownerId ? players.find((o) => o.id === ball.ownerId) || null : null;
  if (owner && (owner.team === slider.team || owner.isHoldingBall)) return;

  // Extended tackling boot sweeps ~0.92m ahead of sliding pelvis
  const bootX = slider.pos.x + slider.slideDirX * 0.92;
  const bootZ = slider.pos.z + slider.slideDirZ * 0.92;
  const distBoot = Math.hypot(ball.pos.x - bootX, ball.pos.z - bootZ);
  const distBody = distXZ(slider.pos, ball.pos);

  if ((distBoot <= 0.98 || distBody <= 0.92) && ball.pos.y <= 0.92) {
    // Check if carrier physically shielded the ball with their back & stronger body mass!
    if (owner && isBallProtectedByBodyShield(owner, slider, ball.pos)) {
      // Heavy slide into a shielding strong player's back bounces off into a heavy jostle instead of warping through!
      owner.jostleImpulse = Math.max(owner.jostleImpulse, 0.65);
      slider.vel.x *= 0.45;
      slider.vel.z *= 0.45;
      sounds.bodyThud = true;
      return;
    }

    if (owner) {
      owner.tackleCooldown = 0.85;
      owner.stumbleTimer = 0.52;
      owner.jostleImpulse = 0.85;
      owner.shielding = 0;
      sounds.bodyThud = true;
    }

    // Poke / hook ball decisively along slide sweep vector!
    ball.ownerId = null;
    ball.lastTouchTeam = slider.team;
    ball.lastTouchPlayerId = slider.id;
    ball.stealImmunityTimer = 0.28;
    ball.targetReceiverId = null;
    ball.vel.x = slider.slideDirX * 6.8 + slider.vel.x * 0.35;
    ball.vel.y = 0.55;
    ball.vel.z = slider.slideDirZ * 6.8 + slider.vel.z * 0.35;
    ball.impactDeform = 0.55;

    if (slider.team === TeamSide.HOME) stats.homeTackles++;
    else stats.awayTackles++;
    sounds.kickHeavy = true;
  }
}

/**
 * Executes Quick Balanced FIFA Light Standing Tackle (Off-Ball `D` Key or AI Standing Challenge!):
 * Fast standing foot poke / hook that keeps defender upright with minimal recovery cooldown!
 */
export function performLightStandingTackle(
  state: MatchEngineState,
  actor: PlayerState,
  aimX: number,
  aimZ: number
): boolean {
  if (actor.tackleCooldown > 0 || actor.slideTimer > 0 || actor.role === PlayerRole.GK) {
    return false;
  }

  const { ball, players, stats, sounds } = state;
  const owner = ball.ownerId ? players.find((o) => o.id === ball.ownerId) || null : null;
  if (owner?.isHoldingBall) return false;

  const distToBall = distXZ(actor.pos, ball.pos);
  const hasAim = Math.hypot(aimX, aimZ) > 0.15;
  let lungeX = hasAim ? aimX : Math.cos(actor.facing);
  let lungeZ = hasAim ? aimZ : Math.sin(actor.facing);
  const lLen = Math.hypot(lungeX, lungeZ) || 1;
  lungeX /= lLen;
  lungeZ /= lLen;

  if (distToBall > 0.1 && distToBall < 2.55) {
    lungeX = (ball.pos.x - actor.pos.x) / distToBall;
    lungeZ = (ball.pos.z - actor.pos.z) / distToBall;
  }

  actor.facing = Math.atan2(lungeZ, lungeX);
  actor.vel.x = actor.vel.x * 0.45 + lungeX * 3.4;
  actor.vel.z = actor.vel.z * 0.45 + lungeZ * 3.4;
  actor.kickTimer = 0.28;
  triggerPlayerAnim(actor, PlayerAnimAction.LIGHT_TACKLE, 0.34);

  // Reach check for standing foot-hook (1.76m)
  if (
    distToBall <= 1.76 &&
    ball.pos.y <= 1.25 &&
    ball.stealImmunityTimer <= 0 &&
    (!owner || owner.team !== actor.team)
  ) {
    // Respect physical ball shielding unless tackler out-muscles carrier from flank!
    if (
      owner &&
      isBallProtectedByBodyShield(owner, actor, ball.pos) &&
      owner.strength * owner.massKg > actor.strength * actor.massKg * 0.92
    ) {
      owner.jostleImpulse = Math.max(owner.jostleImpulse, 0.48);
      actor.jostleImpulse = Math.max(actor.jostleImpulse, 0.42);
      actor.tackleCooldown = 0.42;
      sounds.bodyThud = true;
      return false;
    }

    if (owner) {
      owner.tackleCooldown = 0.72;
      owner.stumbleTimer = 0.32;
      owner.jostleImpulse = 0.55;
      owner.shielding = 0;
    }

    ball.ownerId = actor.id;
    ball.lastTouchTeam = actor.team;
    ball.lastTouchPlayerId = actor.id;
    ball.stealImmunityTimer = 0.34;
    ball.targetReceiverId = null;
    actor.tackleCooldown = 0.32;

    if (actor.team === TeamSide.HOME) {
      stats.homeTackles++;
      state.controlledPlayerId = actor.id;
    } else {
      stats.awayTackles++;
    }
    sounds.kickLight = true;
    return true;
  }

  actor.tackleCooldown = 0.42;
  return false;
}

/**
 * Goalkeeper Hand Distribution:
 * Releases a caught ball via overarm throw or drop-kick punt scaled by `power01`.
 */
export function performGoalkeeperDistribution(
  state: MatchEngineState,
  gk: PlayerState,
  style: 'throw' | 'punt',
  aimX: number,
  aimZ: number,
  power01 = 0.65
): void {
  const { ball, players, stats, sounds } = state;
  const attackDir = getAttackDir(gk.team);
  const hasAim = Math.hypot(aimX, aimZ) > 0.15;
  const dirX = hasAim ? aimX : attackDir;
  const dirZ = hasAim ? aimZ : 0;
  const len = Math.hypot(dirX, dirZ) || 1;
  const nx = dirX / len;
  const nz = dirZ / len;
  const pClamped = clamp(power01, 0.2, 1.0);

  gk.isHoldingBall = false;
  gk.gkHoldTimer = 0;
  ball.ownerId = null;
  ball.lastTouchTeam = gk.team;
  ball.lastTouchPlayerId = gk.id;
  ball.stealImmunityTimer = 0.3;

  if (style === 'throw') {
    let target = findBestPassTarget(gk, players, nx, nz, false, pClamped);
    if (!target) {
      target =
        players.find(
          (m) =>
            m.team === gk.team &&
            m.id !== gk.id &&
            (m.role === PlayerRole.FB || m.role === PlayerRole.CM)
        ) || null;
    }

    const throwReach = 10 + pClamped * 18;
    const tx = target
      ? target.pos.x + target.vel.x * 0.35
      : clamp(gk.pos.x + nx * throwReach, -PITCH_HALF_L + 4, PITCH_HALF_L - 4);
    const tz = target
      ? target.pos.z + target.vel.z * 0.35
      : clamp(gk.pos.z + nz * throwReach, -PITCH_HALF_W + 3, PITCH_HALF_W - 3);

    if (target) {
      ball.targetReceiverId = target.id;
      if (gk.team === TeamSide.HOME) {
        state.controlledPlayerId = target.id;
      }
    } else {
      ball.targetReceiverId = null;
    }

    ball.pos.x = gk.pos.x + Math.cos(gk.facing) * 0.45;
    ball.pos.y = 1.48;
    ball.pos.z = gk.pos.z + Math.sin(gk.facing) * 0.45;
    ball.passOrigin = { ...ball.pos };

    const dx = tx - ball.pos.x;
    const dz = tz - ball.pos.z;
    const dist = Math.hypot(dx, dz) || 1;
    const throwSpd = clamp(8.5 + dist * 0.42 + pClamped * 3.5, 9.5, 17.5);

    ball.vel.x = (dx / dist) * throwSpd;
    ball.vel.y = 0.65;
    ball.vel.z = (dz / dist) * throwSpd;
    ball.spin = { x: 0, y: 0, z: 2.2 * attackDir };
    ball.activePassType = ActionType.LOW_PASS;
    ball.passTarget = { x: tx, y: BALL_RADIUS, z: tz };
    ball.passLineTimer = 0.85;

    gk.facing = Math.atan2(dz, dx);
    triggerPlayerAnim(gk, PlayerAnimAction.GK_THROW, 0.52);
    sounds.kickLight = true;
  } else {
    const target = findBestPassTarget(gk, players, nx, nz, true, pClamped);
    const puntReach = 24 + pClamped * 28;
    const tx = target
      ? clamp(target.pos.x + target.vel.x * 0.6, -PITCH_HALF_L + 3, PITCH_HALF_L - 3)
      : clamp(gk.pos.x + attackDir * puntReach, -PITCH_HALF_L + 4, PITCH_HALF_L - 4);
    const tz = target
      ? clamp(target.pos.z + target.vel.z * 0.6, -PITCH_HALF_W + 3, PITCH_HALF_W - 3)
      : clamp(nz * 16, -PITCH_HALF_W + 4, PITCH_HALF_W - 4);

    if (target) {
      ball.targetReceiverId = target.id;
      if (gk.team === TeamSide.HOME) {
        state.controlledPlayerId = target.id;
      }
    } else {
      ball.targetReceiverId = null;
    }

    ball.pos.x = gk.pos.x + Math.cos(gk.facing) * 0.48;
    ball.pos.y = 0.72;
    ball.pos.z = gk.pos.z + Math.sin(gk.facing) * 0.48;
    ball.passOrigin = { ...ball.pos };

    const dx = tx - ball.pos.x;
    const dz = tz - ball.pos.z;
    const dist = Math.hypot(dx, dz) || 1;
    const flightTime = clamp(1.2 + dist * 0.022, 1.3, 2.18);
    const dragIntegral = (1 - Math.exp(-0.34 * flightTime)) / 0.34;
    const horizSpeed = dist / Math.max(0.4, dragIntegral);
    const vertSpeed = 0.5 * GRAVITY * flightTime;

    ball.vel.x = (dx / dist) * horizSpeed;
    ball.vel.y = clamp(vertSpeed, 9.0, 15.6);
    ball.vel.z = (dz / dist) * horizSpeed;
    ball.spin = { x: 0, y: 0.4, z: -4.8 * attackDir };
    ball.impactDeform = 0.85;
    ball.activePassType = ActionType.LOB_PASS;
    ball.passTarget = { x: tx, y: BALL_RADIUS, z: tz };
    ball.passLineTimer = 1.3;

    gk.facing = Math.atan2(dz, dx);
    gk.kickTimer = 0.56;
    triggerPlayerAnim(gk, PlayerAnimAction.GK_PUNT, 0.58);
    sounds.kickHeavy = true;
  }

  if (gk.team === TeamSide.HOME) stats.homePasses++;
  else stats.awayPasses++;
}

export interface BallStepOutcome {
  scoredTeam: TeamSide | null;
  outOfBoundsReset: { pos: Vec3; team: TeamSide; label: string } | null;
}

/** Advances real-time 3D ball aerodynamics, knock-on sprint dribbling, shielding foot placement, Magnus curve & rules */
export function stepBallPhysics(state: MatchEngineState, dt: number): BallStepOutcome {
  const { ball, players, sounds } = state;

  if (ball.stealImmunityTimer > 0) {
    ball.stealImmunityTimer = Math.max(0, ball.stealImmunityTimer - dt);
  }
  if (ball.impactDeform > 0) {
    ball.impactDeform = Math.max(0, ball.impactDeform - 4.8 * dt);
  }
  if (ball.passLineTimer > 0) {
    ball.passLineTimer = Math.max(0, ball.passLineTimer - dt);
    if (ball.passLineTimer === 0) {
      ball.activePassType = null;
    }
  }

  // Close-control dribbling, W Knock-On Sprint Dribbling, Ball Shielding OR Goalkeeper Chest Hold!
  if (ball.ownerId) {
    const owner = players.find((p) => p.id === ball.ownerId);
    if (owner) {
      if (owner.isHoldingBall) {
        const holdDist = 0.39;
        const bob = Math.sin(owner.stridePhase) * 0.022;
        const targetX = owner.pos.x + Math.cos(owner.facing) * holdDist;
        const targetZ = owner.pos.z + Math.sin(owner.facing) * holdDist;
        const lerp = 1 - Math.exp(-26 * dt);
        ball.pos.x += (targetX - ball.pos.x) * lerp;
        ball.pos.z += (targetZ - ball.pos.z) * lerp;
        ball.pos.y += (1.13 + bob - ball.pos.y) * lerp;
        ball.vel.x = owner.vel.x;
        ball.vel.y = 0;
        ball.vel.z = owner.vel.z;
        ball.spin.x = 0;
        ball.spin.y = 0;
        ball.spin.z = 0;
        ball.aerialLandingPos = null;
        ball.targetReceiverId = null;
        return { scoredTeam: null, outOfBoundsReset: null };
      }

      const ownerSpd = Math.hypot(owner.vel.x, owner.vel.z);
      // When holding W (isSprinting), player pushes longer knock-on touches ahead at high speed;
      // when standing still / scanning, keep ball steady under right foot with zero artificial wiggle!
      const touchAmp = owner.isSprinting ? 0.25 : 0.12;
      const strideTouch = ownerSpd > 0.26 ? Math.max(0, Math.sin(owner.stridePhase)) * touchAmp : 0;
      const baseDribbleOffset = owner.isSprinting ? 0.64 : owner.trapTimer > 0 ? 0.34 : 0.41;
      const dribbleOffset = baseDribbleOffset + strideTouch;

      const lateralFoot =
        ownerSpd > 0.26 ? Math.cos(owner.stridePhase * 0.5) * 0.05 + 0.07 : 0.085;
      const cosF = Math.cos(owner.facing);
      const sinF = Math.sin(owner.facing);

      let stdOffX = cosF * dribbleOffset - sinF * lateralFoot;
      let stdOffZ = sinF * dribbleOffset + cosF * lateralFoot;

      // Realistic Ball Covering (Shielding): shift ball smoothly to safe outside foot opposite rival defender!
      if (owner.shielding > 0.06) {
        const safeAngle = owner.shieldRivalAngle + Math.PI;
        const shieldDist = 0.47;
        const safeOffX = Math.cos(safeAngle) * shieldDist;
        const safeOffZ = Math.sin(safeAngle) * shieldDist;
        const blend = clamp(owner.shielding * 0.85, 0, 0.85);
        stdOffX = stdOffX * (1 - blend) + safeOffX * blend;
        stdOffZ = stdOffZ * (1 - blend) + safeOffZ * blend;
      }

      const targetX = owner.pos.x + stdOffX;
      const targetZ = owner.pos.z + stdOffZ;
      const lerp = 1 - Math.exp(-(owner.trapTimer > 0 ? 13 : 19) * dt);
      ball.pos.x += (targetX - ball.pos.x) * lerp;
      ball.pos.z += (targetZ - ball.pos.z) * lerp;

      // Gravity-weighted first-touch drop for chest & thigh traps (never snaps instantaneously to turf!)
      if (owner.trapTimer > 0 && ball.pos.y > BALL_RADIUS + 0.01) {
        ball.vel.y -= GRAVITY * 0.85 * dt;
        ball.pos.y = Math.max(BALL_RADIUS, ball.pos.y + ball.vel.y * dt);
        if (ball.pos.y <= BALL_RADIUS) {
          ball.pos.y = BALL_RADIUS;
          ball.vel.y = 0;
        }
      } else {
        ball.pos.y = BALL_RADIUS;
        ball.vel.y = 0;
      }

      ball.vel.x = owner.vel.x;
      ball.vel.z = owner.vel.z;
      ball.aerialLandingPos = null;
      ball.targetReceiverId = null;
      return { scoredTeam: null, outOfBoundsReset: null };
    }
    ball.ownerId = null;
  }

  const prevX = ball.pos.x;
  const prevZ = ball.pos.z;

  // 3D Aerodynamic Magnus curve + Topspin/Backspin lift/dip
  if (ball.pos.y > BALL_RADIUS + 0.04) {
    const magnusX = -ball.spin.y * ball.vel.z * 0.05;
    const magnusZ = ball.spin.y * ball.vel.x * 0.05;
    const magnusY = -ball.spin.z * ball.vel.x * 0.022;
    ball.vel.x += magnusX * dt;
    ball.vel.z += magnusZ * dt;
    ball.vel.y += (magnusY - GRAVITY) * dt;

    const airDrag = Math.exp(-0.34 * dt);
    ball.vel.x *= airDrag;
    ball.vel.z *= airDrag;
  } else {
    const grassFriction = Math.exp(-1.58 * dt);
    ball.vel.x *= grassFriction;
    ball.vel.z *= grassFriction;
    if (Math.hypot(ball.vel.x, ball.vel.z) < 0.08) {
      ball.vel.x = 0;
      ball.vel.z = 0;
    }
    ball.vel.y -= GRAVITY * dt;
  }

  const spinDecay = Math.exp(-1.15 * dt);
  ball.spin.x *= spinDecay;
  ball.spin.y *= spinDecay;
  ball.spin.z *= spinDecay;

  ball.pos.x += ball.vel.x * dt;
  ball.pos.y += ball.vel.y * dt;
  ball.pos.z += ball.vel.z * dt;

  // Ground bounce with spin-check friction & elastic impact deformation
  if (ball.pos.y <= BALL_RADIUS) {
    ball.pos.y = BALL_RADIUS;
    if (ball.vel.y < -1.3) {
      ball.impactDeform = Math.min(0.85, Math.abs(ball.vel.y) * 0.08);
      ball.vel.y = -ball.vel.y * 0.54;
      ball.vel.x = ball.vel.x * 0.84 + ball.spin.z * 0.18;
      ball.vel.z *= 0.84;
      ball.spin.z *= 0.5;
    } else {
      ball.vel.y = 0;
    }
  }

  ball.aerialLandingPos = predictAerialLandingPoint(ball);

  // Goalpost & Crossbar physical 3D collisions
  const postPositions = [
    { x: -PITCH_HALF_L, z: -GOAL_HALF_W },
    { x: -PITCH_HALF_L, z: GOAL_HALF_W },
    { x: PITCH_HALF_L, z: -GOAL_HALF_W },
    { x: PITCH_HALF_L, z: GOAL_HALF_W },
  ];
  const postRadius = 0.14 + BALL_RADIUS;
  for (let i = 0; i < postPositions.length; i++) {
    const post = postPositions[i];
    if (ball.pos.y <= GOAL_HEIGHT + BALL_RADIUS) {
      const dx = ball.pos.x - post.x;
      const dz = ball.pos.z - post.z;
      const d = Math.hypot(dx, dz);
      if (d > 0 && d < postRadius) {
        const nx = dx / d;
        const nz = dz / d;
        ball.pos.x = post.x + nx * postRadius;
        ball.pos.z = post.z + nz * postRadius;
        const dot = ball.vel.x * nx + ball.vel.z * nz;
        if (dot < 0) {
          ball.vel.x -= 1.75 * dot * nx;
          ball.vel.z -= 1.75 * dot * nz;
          ball.impactDeform = 1.0;
          sounds.postHit = true;
          state.cameraTrauma = Math.max(state.cameraTrauma, 0.25);
        }
      }
    }
  }

  for (const gx of [-PITCH_HALF_L, PITCH_HALF_L]) {
    if (Math.abs(ball.pos.z) <= GOAL_HALF_W + BALL_RADIUS) {
      const dx = ball.pos.x - gx;
      const dy = ball.pos.y - GOAL_HEIGHT;
      const d = Math.hypot(dx, dy);
      if (d > 0 && d < postRadius) {
        const nx = dx / d;
        const ny = dy / d;
        ball.pos.x = gx + nx * postRadius;
        ball.pos.y = GOAL_HEIGHT + ny * postRadius;
        const dot = ball.vel.x * nx + ball.vel.y * ny;
        if (dot < 0) {
          ball.vel.x -= 1.75 * dot * nx;
          ball.vel.y -= 1.75 * dot * ny;
          ball.impactDeform = 1.0;
          sounds.postHit = true;
          state.cameraTrauma = Math.max(state.cameraTrauma, 0.25);
        }
      }
    }
  }

  // Goal Line crossing check
  if (
    ball.pos.x > PITCH_HALF_L + BALL_RADIUS * 0.4 &&
    Math.abs(ball.pos.z) < GOAL_HALF_W &&
    ball.pos.y < GOAL_HEIGHT
  ) {
    ball.pos.x = Math.min(ball.pos.x, PITCH_HALF_L + GOAL_DEPTH - BALL_RADIUS);
    ball.vel.x *= 0.25;
    ball.vel.z *= 0.4;
    return { scoredTeam: TeamSide.HOME, outOfBoundsReset: null };
  }

  if (
    ball.pos.x < -PITCH_HALF_L - BALL_RADIUS * 0.4 &&
    Math.abs(ball.pos.z) < GOAL_HALF_W &&
    ball.pos.y < GOAL_HEIGHT
  ) {
    ball.pos.x = Math.max(ball.pos.x, -PITCH_HALF_L - GOAL_DEPTH + BALL_RADIUS);
    ball.vel.x *= 0.25;
    ball.vel.z *= 0.4;
    return { scoredTeam: TeamSide.AWAY, outOfBoundsReset: null };
  }

  // Touchline Out-of-Bounds
  if (Math.abs(ball.pos.z) > PITCH_HALF_W + BALL_RADIUS) {
    const receivingTeam =
      ball.lastTouchTeam === TeamSide.HOME ? TeamSide.AWAY : TeamSide.HOME;
    const clampedX = clamp(prevX, -PITCH_HALF_L + 3, PITCH_HALF_L - 3);
    const clampedZ = Math.sign(ball.pos.z) * (PITCH_HALF_W - 0.8);
    return {
      scoredTeam: null,
      outOfBoundsReset: {
        pos: { x: clampedX, y: BALL_RADIUS, z: clampedZ },
        team: receivingTeam,
        label: 'Throw-In',
      },
    };
  }

  // Goal-line Out-of-Bounds
  if (Math.abs(ball.pos.x) > PITCH_HALF_L + BALL_RADIUS) {
    const exitedRight = ball.pos.x > 0;
    const defendingTeam = exitedRight ? TeamSide.AWAY : TeamSide.HOME;
    const attackingTeam = exitedRight ? TeamSide.HOME : TeamSide.AWAY;
    const isCorner = ball.lastTouchTeam === defendingTeam;

    if (isCorner) {
      const cornerX = exitedRight ? PITCH_HALF_L - 0.8 : -PITCH_HALF_L + 0.8;
      const cornerZ = (prevZ >= 0 ? 1 : -1) * (PITCH_HALF_W - 0.8);
      return {
        scoredTeam: null,
        outOfBoundsReset: {
          pos: { x: cornerX, y: BALL_RADIUS, z: cornerZ },
          team: attackingTeam,
          label: 'Corner Kick',
        },
      };
    } else {
      const gkX = exitedRight ? PITCH_HALF_L - 6.0 : -PITCH_HALF_L + 6.0;
      return {
        scoredTeam: null,
        outOfBoundsReset: {
          pos: { x: gkX, y: BALL_RADIUS, z: 0 },
          team: defendingTeam,
          label: 'Goal Kick',
        },
      };
    }
  }

  return { scoredTeam: null, outOfBoundsReset: null };
}
