import {
  computeMagnusLiftCoefficient,
  predictShotAtGoalPlaneZeroGC,
  runFixedTimestepBallSolver,
  updateBallAerialPredictionsZeroGC,
} from './ballPhysics6DOF';
import { injectCoMPerturbation, stepPelvisHeadingTorque } from './biomechanics';
import {
  BALL_SELF_HIT_GUARD_SEC,
  evaluateSweptTackleOrderZeroGC,
  getOrCreateCollisionRuntime,
  seedPlayerBootPosZeroGC,
} from './collision';
import {
  AIR_DENSITY,
  BALL_ADDED_FLUID_MASS,
  BALL_CROSS_SECTION_AREA,
  BALL_EFFECTIVE_GRAVITY,
  BALL_GRAVITY,
  BALL_MASS,
  PLAYER_RADIUS,
  PLAYER_SCALE,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
  AIRBORNE_BALL_SPEED_BOOST,
  BALL_OUT_OF_BOUNDS_MARGIN,
  BALL_RADIUS,
  BALL_SPEED_SCALE,
  BALL_VISUAL_SCALE,
  GAME_PACE_SCALE,
  GOAL_HALF_W,
  GOAL_HEIGHT,
  HIT_CONTROL_EFFORT_SCALE,
  JOG_CRUISE_SPEED_SCALE,
  OFF_BALL_SPEED_MULTIPLIER,
  PENALTY_BOX_DEPTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PLAYER_JUMP_GRAVITY,
  SPRINT_SPEED_MULTIPLIER,
  STATURE_LOCOMOTION_SCALE,
} from './constants';
import {
  getOrCreatePlayerRealismRuntime,
  getOrCreateRealismRuntime,
  getPlayerSlot,
  KickTechnique,
  KineticPitchVfxKind,
  pushKineticPitchEventZeroGC,
  pushVfxEventZeroGC,
  RealismRuntime,
  recordBallImpactNormal,
  setBootContactTargetZeroGC,
  surfaceTurfVfxKind,
  VfxKind,
} from './realismRuntime';
import {
  areLiveFoulsArchived,
  evaluateTackleContact,
  getMatchRng,
  isPlayerSentOff,
  onRefereeBallTouch,
  recordPassOffsideSnapshot,
} from './refereeFSM';
import {
  computeExplosiveDribbleSkill01,
  computePasserRunnerLeadScale,
  computePhysicalCombatPower,
  computeShieldHoldRetention,
  computeSkillBaseSpeedMps,
  computeStrengthDuelAdvantage,
  evaluatePassDispersionZeroGC,
  getGiftedSkillRankZeroGC,
  GiftedSkillId,
  readLiveSkillsZeroGC,
} from './skills';
import { stepDiscreteDribbleTouchZeroGC } from './touchPhysics';
import {
  ActionType,
  BallState,
  MatchEngineState,
  MatchPhase,
  PlayerAnimAction,
  PlayerRole,
  PlayerState,
  RestartType,
  SoundEvents,
  SweptTackleOrder,
  TacticalIntent,
  TeamSide,
  TurfSurfacePreset,
  Vec3,
} from './types';

function maybeTriggerCurveCinematicZeroGC(
  _state: MatchEngineState,
  realRt: RealismRuntime,
  _speedMps: number,
  _sidespinY: number,
  _targetX: number,
  _targetZ: number,
  _isEligibleCurveStrike: boolean
): void {
  // Keep zero slow-motion / hitstop freezes during live curved shots for responsive 60Hz/360Hz gameplay
  realRt.curveCinematicTimer = 0;
}

export { predictShotAtGoalPlaneZeroGC, updateBallAerialPredictionsZeroGC };

const _tackleOrderScratch: SweptTackleOrder = {
  hitBall: false,
  hitCarrier: false,
  uBall: 1,
  uCarrier: 1,
  ballFirst: false,
  minDistBall: 99,
  minDistCarrier: 99,
};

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

const _headerForeheadScratch: Vec3 = { x: 0, y: 0, z: 0 };

/**
 * Computes exact 3D world-space forehead sphere center for a player (zero GC),
 * accounting for +15% PLAYER_SCALE, archetype heightM, crouch drop, vertical jump pos.y,
 * and anatomical forward head/neck offset along facing orientation.
 */
export function getPlayerForeheadPosZeroGC(p: PlayerState, out: Vec3): Vec3 {
  const statureRatio = (p.heightM || 1.82) / 1.82;
  const hRatio = statureRatio * PLAYER_HEIGHT_SCALE;
  const crouchDrop =
    (p.brakingCutTimer > 0 ? 0.055 : p.plantTimer > 0 ? 0.025 : 0) * 0.6 +
    (p.headerTimer > 0 && p.pos.y < 0.05 ? 0.035 : 0);
  const headWorldYaw = wrapAngle(p.pelvisYaw + (p.torsoYaw || 0) + (p.headYaw || 0));
  const pitchRad = clamp(p.headPitch || 0, -0.78, 0.78);
  const pitchCos = Math.cos(pitchRad);
  const foreheadForward =
    (0.185 + Math.max(0, -pitchRad) * 0.065) * PLAYER_WIDTH_SCALE * statureRatio * (0.85 + 0.15 * pitchCos);
  out.x = p.pos.x + Math.cos(headWorldYaw) * foreheadForward;
  out.y = (1.74 + Math.sin(pitchRad) * 0.045) * hRatio + p.pos.y - crouchDrop;
  out.z = p.pos.z + Math.sin(headWorldYaw) * foreheadForward;
  return out;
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
      player.role === PlayerRole.CM || player.role === PlayerRole.FB ? 0.84 : 1.0;
    const massFactor = 0.86 + ((player.massKg - 68) / 24) * 0.18;
    player.stamina = clamp(player.stamina - 1.4 * roleEndurance * massFactor * dt, 0, 100);
  } else {
    const regenRate = speedSq < 1.1 ? 14.5 : 7.2;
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
    player.jostleImpulse = Math.max(0, player.jostleImpulse - 4.2 * dt);
  }
  if (player.stumbleTimer > 0) {
    player.stumbleTimer = Math.max(0, player.stumbleTimer - dt);
  }
  if (player.plantTimer > 0) {
    player.plantTimer = Math.max(0, player.plantTimer - 2.85 * dt);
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
/**
 * Computes normalized [0..1] physical effort recovery load during kicks, passes,
 * headers, traps, and aerial jump landings so hitting or controlling the ball
 * produces realistic momentary slower acting proportional to strike power and ball height/speed.
 */
export function computeActionEffortLoadZeroGC(player: PlayerState): number {
  const live = readLiveSkillsZeroGC(player);
  const trapSkillScale = clamp(1.06 - live.effBallControlNorm * 0.92, 0.10, 1.0);
  const plantLoad = player.plantTimer > 0 ? clamp(player.plantTimer / 0.36, 0, 1) : 0;
  const trapLoad =
    player.trapTimer > 0 ? clamp(player.trapTimer / 0.56, 0, 0.08) * trapSkillScale : 0;
  const kickLoad = player.kickTimer > 0 ? clamp(player.kickTimer / 0.50, 0, 1) * 0.82 : 0;
  const headerLoad = player.headerTimer > 0 ? clamp(player.headerTimer / 0.56, 0, 1) * 0.88 : 0;
  const airborneLoad = player.pos.y > 0.04 ? clamp(player.pos.y / 1.10, 0, 0.48) : 0;
  return clamp(Math.max(plantLoad, trapLoad, kickLoad, headerLoad, airborneLoad), 0, 1);
}

export function getEffectiveMaxSpeed(player: PlayerState, hasBall: boolean): number {
  const live = readLiveSkillsZeroGC(player);
  const fatigueAndBalanceFactor = live.effSpeedRatio;

  const canSprint =
    player.isSprinting &&
    player.anaerobicBuffer > 0.02 &&
    player.stamina > 2 &&
    !player.isHoldingBall &&
    player.slideTimer <= 0;
  // Realistic ~2.6x-2.95x speed separation between relaxed tactical jog/cruise and full explosive sprint
  const sprintMult = canSprint ? SPRINT_SPEED_MULTIPLIER : JOG_CRUISE_SPEED_SCALE;

  // Off-ball athletes run faster than on-ball dribblers; dribbling skill preserves high sprint-dribble pace
  const possessionMult = player.isHoldingBall
    ? 0.82
    : hasBall
      ? canSprint
        ? clamp(live.dribbleRetention * 0.99, 0.90, 0.99)
        : 0.98
      : OFF_BALL_SPEED_MULTIPLIER;

  // Science-based multi-skill sprint profile (speed, acceleration, stamina, balance, strength/mass)
  // Note: live anaerobicBuffer, matchStamina & player.balance are already applied strictly ONCE via live.effSpeedRatio above.
  let skillSprintMod = 1.0;
  if (canSprint) {
    const speedNorm = player.skills
      ? clamp(((player.skills.speed ?? 75) - 1) / 98, 0, 1)
      : clamp((player.baseSpeed - 2.92) / 1.46, 0, 1);
    const accelNorm = player.skills
      ? clamp(((player.skills.acceleration ?? player.skills.speed ?? 75) - 1) / 98, 0, 1)
      : speedNorm;
    const staminaSkillNorm = player.skills
      ? clamp(((player.skills.agility ?? 75) - 1) / 98, 0, 1)
      : 0.72;
    const balanceSkillNorm = player.skills
      ? clamp(((player.skills.balance ?? 75) - 1) / 98, 0, 1)
      : 0.72;
    const strengthSkillNorm = player.skills
      ? clamp(((player.skills.strength ?? 75) - 1) / 98, 0, 1)
      : clamp((player.strength - 0.55) / 0.45, 0, 1);
    const stamFactor = 0.94 + staminaSkillNorm * 0.065;
    const balFactor = 0.945 + balanceSkillNorm * 0.065;
    const strengthScalar = 0.72 + strengthSkillNorm * 0.56;
    const powerToWeight = clamp(
      strengthScalar / Math.max(0.76, (player.massKg || 78) / 78),
      0.62,
      1.32
    );
    const strengthDriveFactor = 0.94 + clamp((powerToWeight - 0.65) / 0.65, 0, 1) * 0.085;
    const paceFactor = 0.82 + speedNorm * 0.21 + accelNorm * 0.085;
    skillSprintMod = clamp(
      paceFactor * stamFactor * balFactor * strengthDriveFactor,
      0.73,
      1.15
    );
  }

  // Lowering center-of-gravity to physically shield the ball trades a bit of raw stride speed for balance
  const shieldPenalty = hasBall && !canSprint ? 1.0 - player.shielding * 0.14 : 1.0;
  const stumblePenalty = player.stumbleTimer > 0 ? 0.54 : 1.0;
  // Subtle, realistic action effort dip (~5-11%) from kicking, heading, or hitting without creating slow-down bugs
  const effortLoad = computeActionEffortLoadZeroGC(player);
  const actionEffortMult = 1.0 - 0.11 * effortLoad;
  const turnPenalty =
    live.fatigueImmunity >= 1
      ? 1.0
      : 1.0 - Math.min(0.05, Math.abs(player.turnRate) * (0.006 - clamp(live.effBalanceNorm, 0, 1) * 0.0025));

  const realRt = getOrCreatePlayerRealismRuntime(player);
  const slot = getPlayerSlot(player);
  const teamIdx = player.team === TeamSide.HOME ? 0 : 1;
  const knockOnActive =
    realRt.knockOnSurgeTimer[slot] > 0 || realRt.knockOnTouchTimer[slot] > 0;
  const rushActive =
    knockOnActive ||
    realRt.sprintLaunchTimer[slot] > 0 ||
    realRt.gapBreachTimer[slot] > 0;
  let kineticBurstMult = live.topSpeedSurgeMult;
  if (rushActive || (canSprint && realRt.turnoverSlingshotTimer[teamIdx] > 0)) {
    let explosiveRushMult = 1.0;
    if (canSprint && rushActive) {
      const sk = player.skills;
      const rawPace01 = sk
        ? clamp(
            (((sk.speed ?? 75) - 1) * 0.50 +
              ((sk.acceleration ?? sk.speed ?? 75) - 1) * 0.26 +
              ((sk.dribbling ?? sk.ballControl ?? sk.speed ?? 75) - 1) * 0.14) /
              98 +
              clamp(live.effBalanceNorm, 0, 1) * 0.10,
            0,
            1.1
          )
        : clamp((player.baseSpeed - 2.92) / 1.46, 0, 1);
      explosiveRushMult = 1.06 + rawPace01 * 0.08;
    }
    const knockOnMult = knockOnActive
      ? 1.09 + computeExplosiveDribbleSkill01(player) * 0.075
      : 1.0;
    kineticBurstMult = Math.min(
      1.18,
      knockOnMult *
        explosiveRushMult *
        (realRt.gapBreachTimer[slot] > 0 ? 1.06 : 1.0) *
        (canSprint && realRt.turnoverSlingshotTimer[teamIdx] > 0 ? 1.05 : 1.0) *
        live.topSpeedSurgeMult
    );
  }

  const effBaseSpeed = player.skills
    ? computeSkillBaseSpeedMps(player.skills.speed ?? 75)
    : player.baseSpeed;

  return (
    effBaseSpeed *
    STATURE_LOCOMOTION_SCALE *
    possessionMult *
    sprintMult *
    skillSprintMod *
    fatigueAndBalanceFactor *
    shieldPenalty *
    stumblePenalty *
    actionEffortMult *
    turnPenalty *
    kineticBurstMult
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
    carrier.shieldArmSide = 0;
    return;
  }

  const liveCarrier = readLiveSkillsZeroGC(carrier);
  const shieldScanRadius = 2.24 * Math.min(1.18, liveCarrier.shieldKeepOutMult);
  let closestRival: PlayerState | null = null;
  let closestDist = shieldScanRadius;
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
    const carrierSpd = Math.hypot(carrier.vel.x, carrier.vel.z);
    const atkDir = getAttackDir(carrier.team);
    const toGoalX = atkDir * PITCH_HALF_L - carrier.pos.x;
    const toGoalZ = -carrier.pos.z;
    const toGoalLen = Math.hypot(toGoalX, toGoalZ) || 1;
    const ugX = toGoalX / toGoalLen;
    const ugZ = toGoalZ / toGoalLen;

    // Check if any non-GK defender is actually blocking forward progress toward goal
    let hasDefenderAhead = false;
    for (let i = 0; i < players.length; i++) {
      const opp = players[i];
      if (opp.team === carrier.team || opp.role === PlayerRole.GK || opp.slideTimer > 0.45) continue;
      const rx = opp.pos.x - carrier.pos.x;
      const rz = opp.pos.z - carrier.pos.z;
      const proj = rx * ugX + rz * ugZ;
      if (proj > 0.25 && proj < 6.8) {
        const perp = Math.abs(-rx * ugZ + rz * ugX);
        if (perp < 3.4) {
          hasDefenderAhead = true;
          break;
        }
      }
    }

    const rDx = closestRival.pos.x - carrier.pos.x;
    const rDz = closestRival.pos.z - carrier.pos.z;
    const rLen = Math.hypot(rDx, rDz) || 1;
    const rivalGoalDot = (rDx / rLen) * ugX + (rDz / rLen) * ugZ;
    const rivalIsBehind = closestRival.role !== PlayerRole.GK && rivalGoalDot < -0.10;
    const isBreakawayOr1v1Gk =
      carrier.pos.x * atkDir > -4.0 && !hasDefenderAhead && toGoalLen < 58.0;

    // NEVER trigger paranoid static shielding when driving 1v1 against the GK or outrunning a defender chasing from behind!
    if (
      closestRival.role === PlayerRole.GK ||
      ((isBreakawayOr1v1Gk || (rivalIsBehind && !hasDefenderAhead)) &&
        (carrier.isSprinting || carrierSpd > 2.4))
    ) {
      carrier.shielding *= Math.exp(-16 * dt);
      if (carrier.shielding < 0.02) {
        carrier.shielding = 0;
        carrier.shieldArmSide = 0;
      }
      return;
    }

    const rivalAngle = Math.atan2(
      closestRival.pos.z - carrier.pos.z,
      closestRival.pos.x - carrier.pos.x
    );
    // Smooth angular tracking of rival pressure direction
    const angDiff = wrapAngle(rivalAngle - carrier.shieldRivalAngle);
    carrier.shieldRivalAngle = wrapAngle(
      carrier.shieldRivalAngle + angDiff * (1 - Math.exp(-16 * dt))
    );

    // Determine rival-facing arm side (+1 right arm, -1 left arm in right-handed Y-up pitch frame)
    const relRivalYaw = wrapAngle(rivalAngle - carrier.pelvisYaw);
    carrier.shieldArmSide = Math.sin(relRivalYaw) >= 0 ? 1 : -1;

    const proximity = clamp((shieldScanRadius - closestDist) / 1.28, 0, 1);
    const strengthBonus =
      computeShieldHoldRetention(liveCarrier.effStrengthScalar) * liveCarrier.shieldKeepOutMult;
    const balanceSkillBonus = 0.88 + liveCarrier.effBalanceNorm * 0.24;
    // Sprinting flat-out forward shifts from static hip-seal to compact shoulder-lean covering
    const sprintScale = carrier.isSprinting ? 0.52 : 1.0;
    const targetShield = clamp(proximity * strengthBonus * balanceSkillBonus * sprintScale, 0, 1);
    carrier.shielding += (targetShield - carrier.shielding) * (1 - Math.exp(-13 * dt));

    // Smooth forearm arm-bar shielding & controlled fend physics driven by Strength + Balance + Mass
    if (closestDist > 0.05 && closestDist < 1.54 && carrier.shielding > 0.20) {
      const liveRival = readLiveSkillsZeroGC(closestRival);
      const carrierPower =
        computePhysicalCombatPower(
          liveCarrier.effStrengthScalar,
          carrier.massKg,
          carrier.balance,
          liveCarrier.effBalanceNorm,
          carrier.matchStamina
        ) * liveCarrier.shieldKeepOutMult;
      const rivalPower = computePhysicalCombatPower(
        liveRival.effStrengthScalar,
        closestRival.massKg,
        closestRival.balance,
        liveRival.effBalanceNorm,
        closestRival.matchStamina
      );
      const adv = computeStrengthDuelAdvantage(carrierPower, rivalPower);

      // Smooth continuous arm-bar keep-out pressure driven by strength + mass advantage
      const nx = (closestRival.pos.x - carrier.pos.x) / closestDist;
      const nz = (closestRival.pos.z - carrier.pos.z) / closestDist;
      const holdBackAccel = clamp((3.4 + adv * 6.8) * carrier.shielding, 1.05, 9.2);
      closestRival.vel.x += nx * holdBackAccel * dt;
      closestRival.vel.z += nz * holdBackAccel * dt;

      // Controlled forearm fend pulse to hold hip space and trigger visible arm-fend pose
      if (carrier.pushOffTimer <= 0.02 && closestDist < 1.48) {
        const pushPower = clamp(0.58 + adv * 1.45, 0.30, 1.0);
        carrier.pushOffTimer = 0.38 + Math.max(0, adv) * 0.22;
        carrier.pushOffStrength = pushPower;

        const rivalToCarrierAngle = Math.atan2(-nz, -nx);
        closestRival.shieldArmSide =
          Math.sin(wrapAngle(rivalToCarrierAngle - closestRival.pelvisYaw)) >= 0 ? 1 : -1;
        if (closestRival.pushOffTimer <= 0.02) {
          closestRival.pushOffTimer = 0.30;
          closestRival.pushOffStrength = clamp(0.46 - adv * 0.90, 0.20, 0.94);
        }

        // Crisp, grounded separation pulse proportional to Strength + Mass advantage & rival Balance resistance
        const rivalBalRes = clamp(0.74 + liveRival.effBalanceNorm * 0.40, 0.74, 1.22);
        const shoveImpulse = (clamp(0.72 + Math.max(0, adv) * 1.90, 0.44, 2.25) * pushPower) / rivalBalRes;
        closestRival.vel.x += nx * shoveImpulse;
        closestRival.vel.z += nz * shoveImpulse;
        closestRival.jostleImpulse = Math.max(closestRival.jostleImpulse, (0.38 + pushPower * 0.48) / rivalBalRes);
        closestRival.balance = Math.max(
          0.32,
          closestRival.balance - clamp(0.07 + Math.max(0, adv) * 0.21, 0.05, 0.22) / rivalBalRes
        );
        injectCoMPerturbation(closestRival, nx * shoveImpulse * 0.28, nz * shoveImpulse * 0.28);
        const rivalStumbleThresh = 0.09 + Math.max(0, liveRival.effBalanceNorm - 0.55) * 0.09;
        if (adv > rivalStumbleThresh) {
          closestRival.stumbleTimer = Math.max(
            closestRival.stumbleTimer,
            clamp((0.18 + adv * 0.62) / rivalBalRes, 0.12, 0.40)
          );
        }

        // If rival is significantly stronger, carrier absorbs real physical overpower recoil & balance loss
        if (adv < -0.05) {
          const carrierBalRes = clamp(0.76 + liveCarrier.effBalanceNorm * 0.40, 0.76, 1.22);
          const recoil = clamp(-adv * 2.15, 0.36, 1.65) / carrierBalRes;
          carrier.vel.x -= nx * recoil;
          carrier.vel.z -= nz * recoil;
          carrier.jostleImpulse = Math.max(carrier.jostleImpulse, 0.38 + recoil * 0.32);
          carrier.balance = Math.max(0.38, carrier.balance - (recoil * 0.11) / carrierBalRes);
          carrier.shielding = Math.max(0.15, carrier.shielding - (recoil * 0.16) / carrierBalRes);
          injectCoMPerturbation(carrier, -nx * recoil * 0.28, -nz * recoil * 0.28);
          const carrierStumbleThresh = -0.12 - Math.max(0, liveCarrier.effBalanceNorm - 0.55) * 0.09;
          if (adv < carrierStumbleThresh) {
            carrier.stumbleTimer = Math.max(
              carrier.stumbleTimer,
              clamp((0.18 + -adv * 0.58) / carrierBalRes, 0.12, 0.38)
            );
          }
        }
      }
    }
  } else {
    carrier.shielding *= Math.exp(-9 * dt);
    if (carrier.shielding < 0.01) {
      carrier.shielding = 0;
      if (carrier.pushOffTimer <= 0) carrier.shieldArmSide = 0;
    }
  }
}

export interface CurvedPassSpinResult {
  spinY: number;
  curveSign: number;
  isCurved: boolean;
}

const _sharedCurvedPassSpinOut: CurvedPassSpinResult = {
  spinY: 0,
  curveSign: 0,
  isCurved: false,
};

/**
 * Computes normalized 0..1 curve/whip mastery for a player from their live passing
 * precision, passing skill rating, and pass power (zero-GC).
 */
export function computePlayerCurveSkill01(actor: PlayerState): number {
  const live = readLiveSkillsZeroGC(actor);
  const passRating01 = actor.skills
    ? clamp((actor.skills.passing - 45) / 50, 0, 1)
    : clamp((actor.passPower - 0.72) / 0.26, 0, 1);
  const prec01 = clamp(live.effPassPrecision, 0, 1);
  const power01 = clamp((actor.passPower - 0.74) / 0.24, 0, 1);
  return clamp(passRating01 * 0.52 + prec01 * 0.30 + power01 * 0.18, 0.08, 1.0);
}

/**
 * Skill-based, non-exaggerated curvy pass brain:
 * - Bends cleanly around lane blockers when `lateralClearSide !== 0`, scaled to player skill.
 * - On open medium/long lanes, intelligently varies between crisp straight passes and
 *   realistic inside/outside-boot bending passes based on player curve skill.
 */
export function computeSkillCurvedPassSpin(
  actor: PlayerState,
  action: ActionType,
  dist: number,
  clampedPower: number,
  lateralClearSide: number,
  isCross: boolean,
  curveRoll: number,
  magnusSpinMult = 1.0,
  passReverseMagnus = 0,
  preferredSignOverride = 0
): CurvedPassSpinResult {
  const skill01 = computePlayerCurveSkill01(actor);
  const distFactor = clamp((dist - 8.5) / 24.0, 0, 1);
  const envMult = clamp(magnusSpinMult * (1 + passReverseMagnus * 0.18), 0.75, 1.25);

  let capRad = 23.0;
  let shouldCurve = false;
  let baseMag = 0;

  if (action === ActionType.THROUGH_BALL) {
    capRad = 26.0;
    if (lateralClearSide !== 0 && dist >= 7.5) {
      shouldCurve = true;
      baseMag = 9.2 + skill01 * 11.4 + clampedPower * 3.8 + distFactor * 2.2;
    } else if (dist >= 10.0) {
      const varietyProb = 0.28 + skill01 * 0.34;
      if (curveRoll < varietyProb) {
        shouldCurve = true;
        baseMag = 7.8 + skill01 * 10.6 + clampedPower * 3.4 + distFactor * 2.0;
      }
    }
  } else if (action === ActionType.LOB_PASS) {
    capRad = 28.5;
    if (lateralClearSide !== 0 && dist >= 9.0) {
      shouldCurve = true;
      baseMag = 10.5 + skill01 * 12.2 + clampedPower * 4.2 + distFactor * 2.2;
    } else if (isCross || dist >= 13.0) {
      const varietyProb = isCross ? 0.72 + skill01 * 0.22 : 0.30 + skill01 * 0.32;
      if (curveRoll < varietyProb) {
        shouldCurve = true;
        baseMag = (isCross ? 11.0 : 9.2) + skill01 * 11.8 + clampedPower * 4.0 + distFactor * 2.0;
      }
    }
  } else {
    // LOW_PASS: crisp ground passes with intelligent curl around blockers or tasteful medium/long whip variety
    capRad = 23.0;
    if (lateralClearSide !== 0 && dist >= 7.0) {
      shouldCurve = true;
      baseMag = 7.4 + skill01 * 10.8 + clampedPower * 3.5 + distFactor * 1.8;
    } else if (dist >= 11.5) {
      const varietyProb = 0.20 + skill01 * 0.28;
      if (curveRoll < varietyProb) {
        shouldCurve = true;
        baseMag = 6.2 + skill01 * 9.6 + clampedPower * 3.0 + distFactor * 1.6;
      }
    }
  }

  if (!shouldCurve) {
    _sharedCurvedPassSpinOut.spinY = 0;
    _sharedCurvedPassSpinOut.curveSign = 0;
    _sharedCurvedPassSpinOut.isCurved = false;
    return _sharedCurvedPassSpinOut;
  }

  const rawSign =
    lateralClearSide !== 0
      ? Math.sign(lateralClearSide)
      : preferredSignOverride !== 0
        ? Math.sign(preferredSignOverride)
        : actor.pos.z >= 0
          ? -1
          : 1;
  const finalMag = clamp(baseMag * envMult, 5.8, capRad);
  _sharedCurvedPassSpinOut.curveSign = rawSign;
  _sharedCurvedPassSpinOut.spinY = rawSign * finalMag;
  _sharedCurvedPassSpinOut.isCurved = true;
  return _sharedCurvedPassSpinOut;
}

const _sharedLanePenaltyOut = { penalty: 0, lateralClearSide: 0 };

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
  if (segLenSq < 1) {
    _sharedLanePenaltyOut.penalty = 0;
    _sharedLanePenaltyOut.lateralClearSide = 0;
    return _sharedLanePenaltyOut;
  }

  const segLen = Math.sqrt(segLenSq);
  const perpX = -segZ / segLen;
  const perpZ = segX / segLen;

  const minX = (from.x < to.x ? from.x : to.x) - 2.65;
  const maxX = (from.x > to.x ? from.x : to.x) + 2.65;
  const minZ = (from.z < to.z ? from.z : to.z) - 2.65;
  const maxZ = (from.z > to.z ? from.z : to.z) + 2.65;

  let penalty = 0;
  let sideBias = 0;

  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (opp.team === passerTeam) continue;
    const ox = opp.pos.x;
    const oz = opp.pos.z;
    if (ox < minX || ox > maxX || oz < minZ || oz > maxZ) continue;

    const relX = ox - from.x;
    const relZ = oz - from.z;
    const t = (relX * segX + relZ * segZ) / segLenSq;
    if (t < 0.08 || t > 0.95) continue;

    const projX = from.x + segX * t;
    const projZ = from.z + segZ * t;
    const pdx = ox - projX;
    const pdz = oz - projZ;
    const perpDistSq = pdx * pdx + pdz * pdz;

    if (perpDistSq < 7.0225) {
      const perpDist = Math.sqrt(perpDistSq);
      penalty += (2.65 - perpDist) * 7.6;
      const signedSide = pdx * perpX + pdz * perpZ;
      sideBias -= Math.sign(signedSide || 1) * (2.65 - perpDist);
    }
  }

  _sharedLanePenaltyOut.penalty = penalty;
  _sharedLanePenaltyOut.lateralClearSide = clamp(sideBias, -1.6, 1.6);
  return _sharedLanePenaltyOut;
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
  const playerRangeMult = 0.82 + passer.passPower * 0.28;
  const idealDist = preferLong
    ? (10.5 + pClamped * 54.0) * playerRangeMult
    : (6.5 + pClamped * 44.5) * playerRangeMult;
  const maxRange = preferLong ? 78 * playerRangeMult : 66 * playerRangeMult;
  const attackDir = getAttackDir(passer.team);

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

      // Strong FIFA power-distance matching so light taps hit short, medium charges lock 14-30m mid-length options, & heavy charges hit far teammates!
      const underReachPenalty =
        pClamped > 0.42 && dist < idealDist * 0.62 ? (idealDist * 0.62 - dist) * 2.15 : 0;
      const distPenalty = Math.abs(dist - idealDist) * 1.48 + underReachPenalty;
      const midRangeSweetBonus =
        !preferLong && dist >= 14.0 && dist <= 38.0 && Math.abs(dist - idealDist) < 9.0 ? 3.4 : 0;
      const drivenLaneScale =
        preferLong ? 0.18 : dist >= 14.0 && dist <= 38.0 ? 0.54 - pClamped * 0.22 : 1.0 - pClamped * 0.38;
      const laneCost = penalty * Math.max(0.16, drivenLaneScale);
      const callBonus = candidate.callForBallTimer > 0 ? 4.5 : 0;
      const candFwdSpd = candidate.vel.x * attackDir;
      const strideFlowBonus =
        candFwdSpd > 1.4 && (dx * attackDir > -2.0 || candidate.isSprinting)
          ? Math.min(3.6, candFwdSpd * 0.62)
          : 0;

      const score =
        dirDot * 66 -
        angleRad * 30 -
        distPenalty -
        laneCost +
        callBonus +
        midRangeSweetBonus +
        strideFlowBonus;
      if (score > bestScore) {
        bestScore = score;
        bestTarget = candidate;
      }
    }
    return bestTarget;
  };

  const strictMatch = searchWithMinDot(0.72);
  if (strictMatch) return strictMatch;

  const midConeMatch = searchWithMinDot(0.28);
  if (midConeMatch) return midConeMatch;

  return searchWithMinDot(0.08);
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
  const playerRangeMult = 0.84 + passer.passPower * 0.28;
  const powerCurve = Math.pow(pClamped, 1.18);
  const fallbackReach = (9.5 + powerCurve * 54.0) * playerRangeMult;

  let bestReceiver: PlayerState | null = null;
  let bestPoint: Vec3 = {
    x: clamp(passer.pos.x + ax * fallbackReach, -PITCH_HALF_L + 3.5, PITCH_HALF_L - 3.5),
    y: BALL_RADIUS,
    z: clamp(passer.pos.z + az * fallbackReach, -PITCH_HALF_W + 2.5, PITCH_HALF_W - 2.5),
  };
  let bestScore = -Infinity;

  const idealRunnerDist = (7.2 + Math.pow(pClamped, 1.15) * 51.0) * playerRangeMult;
  const passerEffPassing = readLiveSkillsZeroGC(passer).effPassPrecision;

  for (let i = 0; i < players.length; i++) {
    const mate = players[i];
    if (mate.team !== passer.team || mate.id === passer.id || mate.role === PlayerRole.GK) {
      continue;
    }

    const dx = mate.pos.x - passer.pos.x;
    const dz = mate.pos.z - passer.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 3.2 || dist > 76) continue;

    const dot = (dx / dist) * ax + (dz / dist) * az;
    if (dot < 0.22) continue;

    const baseLead =
      mate.role === PlayerRole.ST || mate.role === PlayerRole.WG ? 6.4 : 4.8;
    const mateEffTopSpeed = readLiveSkillsZeroGC(mate).effTopSpeedMps;
    const leadScale = computePasserRunnerLeadScale(passerEffPassing, mateEffTopSpeed);
    const runnerFwdSpd = Math.max(0, mate.vel.x * attackDir);
    const paceLeadFactor = clamp(0.54 + 0.56 * clamp(runnerFwdSpd / 5.2, 0, 1.14), 0.54, 1.14);
    const powerLead = (baseLead + powerCurve * 25.5) * playerRangeMult * leadScale * paceLeadFactor;

    const spaceDirX = attackDir * 0.78 + ax * 0.22;
    const spaceDirZ = az * 0.34;
    const mateInBox = mate.pos.x * attackDir > PITCH_HALF_L - 28.0;
    const leadMinX = attackDir === 1 ? -PITCH_HALF_L + 3.2 : mateInBox ? -PITCH_HALF_L + 3.0 : -PITCH_HALF_L + 8.2;
    const leadMaxX = attackDir === 1 ? (mateInBox ? PITCH_HALF_L - 3.0 : PITCH_HALF_L - 8.2) : PITCH_HALF_L - 3.2;
    const leadX = clamp(
      mate.pos.x + spaceDirX * powerLead + mate.vel.x * 0.55,
      leadMinX,
      leadMaxX
    );
    const leadZ = clamp(
      mate.pos.z + spaceDirZ * powerLead + mate.vel.z * 0.45,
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
        ? 10.5
        : runnerFwdSpd > 1.2
          ? 6.5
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

/** Predicts where an airborne ball will first hit turf y = BALL_RADIUS using the 6-DOF aerodynamic solver */
export function predictAerialLandingPoint(ball: BallState): Vec3 | null {
  updateBallAerialPredictionsZeroGC(ball);
  return ball.aerialLandingPos;
}

/**
 * Executes 3D Jumping Header (Attacking Goal Header, Cushioned Header Pass, or Clearing Header)
 * with real-life distance calculation, redirected incoming ball momentum, contested balance accuracy,
 * and downward thumping topspin/glancing spin!
 */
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

  // Smooth momentum alignment toward aerial contact point (zero 1-frame position or vertical teleports!)
  const toBallDx = ball.pos.x - actor.pos.x;
  const toBallDz = ball.pos.z - actor.pos.z;
  const toBallDist = Math.hypot(toBallDx, toBallDz);
  if (toBallDist > 0.08) {
    const hdrYaw = Math.atan2(toBallDz, toBallDx);
    const hdrDiff = wrapAngle(hdrYaw - actor.pelvisYaw);
    actor.pelvisYaw = wrapAngle(actor.pelvisYaw + clamp(hdrDiff, -0.26, 0.26));
    actor.pelvisYawVel *= 0.35;
    actor.facing = actor.pelvisYaw;
  }
  getPlayerForeheadPosZeroGC(actor, _headerForeheadScratch);
  const fhDist = Math.hypot(
    ball.pos.x - _headerForeheadScratch.x,
    ball.pos.z - _headerForeheadScratch.z
  );
  if (toBallDist > 0.12 && toBallDist <= 0.95 && fhDist > 0.34 * PLAYER_WIDTH_SCALE) {
    actor.vel.x = actor.vel.x * 0.72 + (toBallDx / toBallDist) * 1.15;
    actor.vel.z = actor.vel.z * 0.72 + (toBallDz / toBallDist) * 1.15;
    const closeInStep = Math.min(0.24 * PLAYER_WIDTH_SCALE, Math.max(0, fhDist - 0.30 * PLAYER_WIDTH_SCALE));
    if (closeInStep > 0.005) {
      actor.pos.x += (toBallDx / toBallDist) * closeInStep;
      actor.pos.z += (toBallDz / toBallDist) * closeInStep;
    }
  }
  const standingForeheadY = 1.74 * ((actor.heightM || 1.82) / 1.82) * PLAYER_HEIGHT_SCALE;
  if (ball.pos.y > standingForeheadY + 0.06) {
    const reqJumpY = clamp(ball.pos.y - standingForeheadY, 0, 0.68 * PLAYER_HEIGHT_SCALE);
    if (actor.pos.y < reqJumpY) {
      actor.pos.y = reqJumpY;
    }
    if (actor.jumpVelY < 2.1) {
      actor.jumpVelY = Math.max(actor.jumpVelY, 2.35);
    }
  }
  getPlayerForeheadPosZeroGC(actor, _headerForeheadScratch);

  const inVx = ball.vel.x;
  const inVz = ball.vel.z;
  const inHorizSpd = Math.hypot(inVx, inVz);
  const headerPowerClamped = clamp(power01, 0.2, 1.0);
  const aerialEffortBonus =
    clamp(actor.pos.y / 0.85, 0, 1) * 0.16 +
    clamp(inHorizSpd / 24.0, 0, 1) * 0.14 +
    clamp((ball.pos.y - 1.1 * PLAYER_HEIGHT_SCALE) / (1.4 * PLAYER_HEIGHT_SCALE), 0, 1) * 0.12;
  actor.headerTimer = clamp((0.36 + headerPowerClamped * 0.20 + aerialEffortBonus) * 0.80 * HIT_CONTROL_EFFORT_SCALE, 0.35, 0.75);
  actor.plantTimer = Math.max(
    actor.plantTimer,
    clamp((0.20 + headerPowerClamped * 0.18 + aerialEffortBonus * 0.72) * 0.80 * HIT_CONTROL_EFFORT_SCALE, 0.22, 0.58)
  );
  // Very minor recoil effort damping (~7-14%) from heading without causing slow-down stalls
  const headerVelKeep = clamp(0.93 - headerPowerClamped * 0.06 - aerialEffortBonus * 0.08, 0.82, 0.93);
  actor.vel.x *= headerVelKeep;
  actor.vel.z *= headerVelKeep;
  triggerPlayerAnim(actor, PlayerAnimAction.HEADER, Math.max(0.56, actor.headerTimer + 0.14));

  // Measure aerial contest pressure from nearby opponents for real-life heading accuracy
  let closestContestDist = 99;
  let closestContestOpp: PlayerState | null = null;
  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (opp.team !== actor.team && opp.role !== PlayerRole.GK) {
      const dOpp = distXZ(actor.pos, opp.pos);
      if (dOpp < closestContestDist) {
        closestContestDist = dOpp;
        closestContestOpp = opp;
      }
    }
  }
  const liveHeader = readLiveSkillsZeroGC(actor);
  const skySovereignRank = getGiftedSkillRankZeroGC(liveHeader, GiftedSkillId.SKY_SOVEREIGN);
  let contestPowerRatio = 1.0;
  if (closestContestOpp) {
    const oppLive = readLiveSkillsZeroGC(closestContestOpp);
    const actorAirPow = computePhysicalCombatPower(
      liveHeader.effStrengthScalar,
      actor.massKg,
      actor.balance,
      liveHeader.effBalanceNorm,
      actor.matchStamina
    );
    const oppAirPow = computePhysicalCombatPower(
      oppLive.effStrengthScalar,
      closestContestOpp.massKg,
      closestContestOpp.balance,
      oppLive.effBalanceNorm,
      closestContestOpp.matchStamina
    );
    contestPowerRatio = clamp(oppAirPow / Math.max(0.45, actorAirPow), 0.55, 1.55);
  }
  const contestPenalty =
    closestContestDist < 1.6
      ? clamp((1.6 - closestContestDist) * (0.96 - actor.strength * 0.48) * contestPowerRatio, 0, 0.40) /
        liveHeader.aerialPoiseMult
      : 0;
  // Optimal forehead power height scales with player height
  const heightOptimality = 1.0 - clamp(Math.abs(ball.pos.y - _headerForeheadScratch.y) / 1.15, 0, 0.32);

  // Precision 3D forehead-to-visual-ball outer leather contact alignment (depenetrates skull overlap without distant air teleports)
  const visBallRHeader = BALL_RADIUS * BALL_VISUAL_SCALE;
  const craniumR = 0.095 * PLAYER_WIDTH_SCALE;
  const minForeheadSep = craniumR + visBallRHeader;
  const hDx = ball.pos.x - _headerForeheadScratch.x;
  const hDy = ball.pos.y - _headerForeheadScratch.y;
  const hDz = ball.pos.z - _headerForeheadScratch.z;
  const hDist3D = Math.hypot(hDx, hDy, hDz);
  if (hDist3D < minForeheadSep) {
    const pushDirX = hDist3D > 1e-4 ? hDx / hDist3D : nx;
    const pushDirY = hDist3D > 1e-4 ? hDy / hDist3D : 0;
    const pushDirZ = hDist3D > 1e-4 ? hDz / hDist3D : nz;
    ball.pos.x = _headerForeheadScratch.x + pushDirX * minForeheadSep;
    ball.pos.y = _headerForeheadScratch.y + pushDirY * minForeheadSep;
    ball.pos.z = _headerForeheadScratch.z + pushDirZ * minForeheadSep;
  } else if (hDist3D <= minForeheadSep + 0.14 * PLAYER_WIDTH_SCALE) {
    const pull = minForeheadSep / hDist3D;
    ball.pos.x = _headerForeheadScratch.x + hDx * pull;
    ball.pos.y = _headerForeheadScratch.y + hDy * pull;
    ball.pos.z = _headerForeheadScratch.z + hDz * pull;
  }
  setBootContactTargetZeroGC(
    getOrCreateRealismRuntime(state),
    actor,
    ball.pos.x,
    ball.pos.y,
    ball.pos.z,
    1.0
  );

  onRefereeBallTouch(state, actor, 'CONTROLLED_PLAY');
  recordPassOffsideSnapshot(state, actor, null);
  if (state.activeRestart) {
    state.activeRestart = null;
  }

  ball.ownerId = null;
  ball.inGoalNet = null;
  ball.lastTouchTeam = actor.team;
  ball.lastTouchPlayerId = actor.id;
  ball.stealImmunityTimer = 0.22;
  const colRt = getOrCreateCollisionRuntime(state);
  colRt.selfHitGuardTimer = BALL_SELF_HIT_GUARD_SEC;
  colRt.lastTrackedOwnerId = null;
  colRt.lastTrackedTouchPlayerId = actor.id;
  ball.impactDeform = 0.88;
  ball.passOrigin = { ...ball.pos };

  const pClamped = clamp(power01, 0.2, 1.0);

  if (mode === 'shot') {
    const goalX = attackDir * PITCH_HALF_L;
    const maxHeaderCornerZ = GOAL_HALF_W * 0.8;
    const rawCornerZ = hasAim
      ? clamp(nz * maxHeaderCornerZ, -maxHeaderCornerZ, maxHeaderCornerZ)
      : clamp(-actor.pos.z * 0.36, -GOAL_HALF_W * 0.68, GOAL_HALF_W * 0.68);

    const rawDx = goalX - ball.pos.x;
    const rawDz = rawCornerZ - ball.pos.z;
    const distToGoal = Math.hypot(rawDx, rawDz) || 1;
    const idealDirX = rawDx / distToGoal;
    const idealDirZ = rawDz / distToGoal;

    // Redirect angle efficiency: heading back across the cross (head-on) or glancing flick transfers cleaner pace
    const redirectCos =
      inHorizSpd > 1.5
        ? (-inVx * idealDirX - inVz * idealDirZ) / inHorizSpd
        : 0.35;
    const angleQuality = clamp(0.76 + redirectCos * 0.24, 0.52, 1.0);
    const distDifficulty = clamp((distToGoal - 8.0) / 22.0, 0, 0.35);

    const offBalanceHeaderPen =
      actor.balance < 0.65
        ? (((0.65 - actor.balance) / 0.65) * 0.34) / liveHeader.aerialPoiseMult
        : 0;
    const finSkillBonus = (clamp(liveHeader.effFinishingNorm, 0.2, 1.0) - 0.5) * 0.16;
    const accuracyQuality = clamp(
      heightOptimality * angleQuality + finSkillBonus - contestPenalty - offBalanceHeaderPen - distDifficulty * 0.42,
      0.30,
      1.0
    );
    // Deterministic biomechanical angular dispersion when contested / off-balance / far out
    const deterministicBias = ((actor.shirtNumber * 7 + Math.round(ball.pos.z * 10)) % 2 === 0 ? 1 : -1);
    const uncontestedScale = contestPenalty < 0.08 ? 0.54 : 0.94;
    const lateralError = (1.0 - accuracyQuality) * (0.32 + distToGoal * 0.046) * uncontestedScale * deterministicBias;
    const finalTargetZ = clamp(rawCornerZ + lateralError, -GOAL_HALF_W - 1.05, GOAL_HALF_W + 1.05);

    const dx = goalX - ball.pos.x;
    const dz = finalTargetZ - ball.pos.z;
    const d = Math.hypot(dx, dz) || 1;
    const hx = dx / d;
    const hz = dz / d;

    // Realistic human header ballistics: crisp downward slam headers, stooping diving headers & glancing flicks
    const redirectedPace = Math.max(0, -inVx * hx - inVz * hz) * 0.38;
    const glancePace = inHorizSpd > 3.5 ? Math.max(0, Math.abs(inVz) * 0.24) : 0;
    const runUpMomentum = Math.max(-0.3, actor.vel.x * hx + actor.vel.z * hz) * 0.62;
    const jumpApexBonus = actor.pos.y > 0.08 ? clamp(actor.pos.y * 1.50, 0.24, 1.35) : 0.18;
    const neckSnapBase =
      (11.8 + pClamped * 5.8) * (0.92 + actor.strength * 0.18) * liveHeader.headerPowerMult;
    const headerSpeed = clamp(
      (neckSnapBase + redirectedPace + glancePace + runUpMomentum + jumpApexBonus) * BALL_SPEED_SCALE,
      11.6 * BALL_SPEED_SCALE,
      Math.min(21.4, 24.2 * BALL_SPEED_SCALE)
    );

    // Slam & stooping header ballistics: drive downward toward turf/low corners or glance into far side-netting
    const kDrag = 0.020;
    const estFlightT = clamp((Math.exp(kDrag * d) - 1.0) / (kDrag * headerSpeed), 0.20, 1.65);
    const isSlamHeader = d <= 18.5 && ball.pos.y >= 1.16 * PLAYER_HEIGHT_SCALE;
    const isGlancingFlick = inHorizSpd > 6.5 && redirectCos < 0.25 && Math.abs(finalTargetZ) > GOAL_HALF_W * 0.45;
    const targetGoalY = isGlancingFlick
      ? clamp(0.68 + (1 - pClamped) * 0.62, 0.55, 1.45)
      : isSlamHeader
        ? clamp(0.14 + (1 - pClamped) * 0.34, 0.14, 0.56)
        : ball.pos.y > 1.24 * PLAYER_HEIGHT_SCALE
          ? skySovereignRank >= 2
            ? clamp(0.20 + (1 - pClamped) * 0.42, 0.18, 0.78)
            : clamp(0.30 + (1 - pClamped) * 0.56, 0.26, 0.98)
          : 0.82;
    const rawSolvedVy =
      (targetGoalY - ball.pos.y) / estFlightT + 0.5 * (BALL_GRAVITY + 1.6) * estFlightT;
    const solvedVy = isSlamHeader && !isGlancingFlick
      ? Math.min(rawSolvedVy, -0.70 + (d > 12.5 ? (d - 12.5) * 0.22 : 0))
      : rawSolvedVy;

    ball.vel.x = hx * headerSpeed;
    ball.vel.y = clamp(solvedVy, -6.4, isSlamHeader && !isGlancingFlick ? 1.15 : 2.15);
    ball.vel.z = hz * headerSpeed;

    // Forehead contact above center imparts heavy forward topspin so slam headers dip sharply & skip forward
    const topspinMag = (isSlamHeader ? 24.0 : 14.0) + pClamped * 10.0;
    const glanceSidespin = inHorizSpd > 2.0 ? ((inVx * hz - inVz * hx) / inHorizSpd) * 14.0 : 0;
    ball.spin = {
      x: hz * topspinMag,
      y: clamp(glanceSidespin, -18, 18),
      z: -hx * topspinMag,
    };

    ball.activePassType = ActionType.HEADER_SHOT;
    ball.passTarget = { x: goalX, y: targetGoalY, z: finalTargetZ };
    ball.passLineTimer = 0.55;
    ball.targetReceiverId = null;

    const hdrShotYaw = Math.atan2(dz, dx);
    actor.pelvisYaw = wrapAngle(actor.pelvisYaw + clamp(wrapAngle(hdrShotYaw - actor.pelvisYaw), -0.26, 0.26));
    actor.pelvisYawVel *= 0.35;
    actor.facing = actor.pelvisYaw;
    actor.headerAimAngle = hdrShotYaw;
    ball.pos.x = ball.pos.x * 0.35 + (_headerForeheadScratch.x + hx * minForeheadSep) * 0.65;
    ball.pos.z = ball.pos.z * 0.35 + (_headerForeheadScratch.z + hz * minForeheadSep) * 0.65;
    if (d <= 15.5) {
      state.cameraTrauma = Math.max(state.cameraTrauma, 0.07);
    }
    if (actor.team === TeamSide.HOME) {
      stats.homeShots++;
      stats.homeHeaders++;
    } else {
      stats.awayShots++;
      stats.awayHeaders++;
    }
    const realRt = getOrCreateRealismRuntime(state);
    recordBallImpactNormal(realRt, -hx, -0.1, -hz, clamp(0.1 + pClamped * 0.14, 0, 0.26));
    setBootContactTargetZeroGC(realRt, actor, ball.pos.x, ball.pos.y, ball.pos.z, 1.0);
    if (pClamped >= 0.65) {
      pushVfxEventZeroGC(
        realRt,
        VfxKind.BURST,
        ball.pos.x,
        ball.pos.y,
        ball.pos.z,
        hx * 1.4,
        0.9,
        hz * 1.4,
        0.75
      );
    }
    sounds.headerThud = true;
    if (d < 20) sounds.crowdSwell = true;
    return;
  }

  if (mode === 'clear') {
    const clearX = attackDir;
    const clearZ = actor.pos.z >= 0 ? 0.52 : -0.52;
    const cl = Math.hypot(clearX, clearZ);
    const cx = clearX / cl;
    const cz = clearZ / cl;
    const redirected = Math.max(0, -inVx * cx - inVz * cz) * 0.24;
    const clearRunUp = Math.max(0, actor.vel.x * cx + actor.vel.z * cz) * 0.36;
    const clearSpd = clamp((9.4 + pClamped * 4.2 + redirected + clearRunUp) * BALL_SPEED_SCALE, 9.2 * BALL_SPEED_SCALE, 16.0 * BALL_SPEED_SCALE);

    ball.vel.x = cx * clearSpd;
    ball.vel.y = (2.05 + pClamped * 0.95) / Math.sqrt(BALL_SPEED_SCALE);
    ball.vel.z = cz * clearSpd;
    // Defensive clearing header imparts natural lofted backspin (~12–20m crisp clearance forward)
    const backSpin = 10.5;
    ball.spin = { x: -cz * backSpin, y: 0, z: cx * backSpin };
    ball.activePassType = ActionType.HEADER_PASS;
    ball.passTarget = {
      x: clamp(ball.pos.x + ball.vel.x * 0.9, -PITCH_HALF_L, PITCH_HALF_L),
      y: BALL_RADIUS,
      z: clamp(ball.pos.z + ball.vel.z * 0.9, -PITCH_HALF_W, PITCH_HALF_W),
    };
    ball.passLineTimer = 0.6;
    ball.targetReceiverId = null;
    const hdrClrYaw = Math.atan2(clearZ, clearX);
    actor.pelvisYaw = wrapAngle(actor.pelvisYaw + clamp(wrapAngle(hdrClrYaw - actor.pelvisYaw), -0.26, 0.26));
    actor.pelvisYawVel *= 0.35;
    actor.facing = actor.pelvisYaw;
    actor.headerAimAngle = hdrClrYaw;
    ball.pos.x = ball.pos.x * 0.35 + (_headerForeheadScratch.x + cx * minForeheadSep) * 0.65;
    ball.pos.z = ball.pos.z * 0.35 + (_headerForeheadScratch.z + cz * minForeheadSep) * 0.65;
  } else {
    // Cushioned Header Pass / Knockdown: calibrated to realistic human heading range (~5..11.8m flight)
    const target = findBestPassTarget(actor, players, nx, nz, false, pClamped * 0.55);
    const fallbackReach = 4.5 + pClamped * 6.5;
    let tx = clamp(ball.pos.x + nx * fallbackReach, -PITCH_HALF_L + 2, PITCH_HALF_L - 2);
    let tz = clamp(ball.pos.z + nz * fallbackReach, -PITCH_HALF_W + 2, PITCH_HALF_W - 2);
    if (target && distXZ(ball.pos, target.pos) <= 16.0) {
      const leadT = clamp(distXZ(ball.pos, target.pos) / 10.2, 0.16, 0.58);
      tx = clamp(target.pos.x + target.vel.x * leadT, -PITCH_HALF_L + 1.8, PITCH_HALF_L - 1.8);
      tz = clamp(target.pos.z + target.vel.z * leadT, -PITCH_HALF_W + 1.8, PITCH_HALF_W - 1.8);
      ball.targetReceiverId = target.id;
      if (actor.team === TeamSide.HOME) {
        state.controlledPlayerId = target.id;
      }
    } else {
      ball.targetReceiverId = null;
    }

    // Subtle contest or off-balance accuracy spread
    const offBalPen = actor.balance < 0.65 ? ((0.65 - actor.balance) / 0.65) * 0.28 : 0;
    const totalHeaderSpread = contestPenalty + offBalPen;
    if (totalHeaderSpread > 0.05) {
      const sign = actor.index % 2 === 0 ? 1 : -1;
      tx = clamp(tx + totalHeaderSpread * 2.0 * sign, -PITCH_HALF_L + 1.8, PITCH_HALF_L - 1.8);
      tz = clamp(tz - totalHeaderSpread * 2.0 * sign, -PITCH_HALF_W + 1.8, PITCH_HALF_W - 1.8);
    }

    const dx = tx - ball.pos.x;
    const dz = tz - ball.pos.z;
    const dist = Math.hypot(dx, dz) || 1;
    const hx = dx / dist;
    const hz = dz / dist;

    // Header pass variety: cushioned soft knock-down vs glancing onward flick-on header for forward runners
    const targetIsForwardRunner =
      target !== null &&
      (target.pos.x - actor.pos.x) * attackDir > 3.2 &&
      target.vel.x * attackDir > 1.4 &&
      inHorizSpd > 5.0;
    const cappedHeaderDist = Math.min(dist, targetIsForwardRunner ? 13.8 : 11.4);
    const flightT =
      clamp(
        targetIsForwardRunner ? 0.36 + cappedHeaderDist * 0.042 : 0.44 + cappedHeaderDist * 0.050,
        0.38,
        1.05
      ) / BALL_SPEED_SCALE;
    const kDrag = 0.022;
    const horizSpd = clamp(
      (Math.exp(kDrag * cappedHeaderDist) - 1.0) / (kDrag * flightT),
      5.0 * BALL_SPEED_SCALE,
      (targetIsForwardRunner ? 12.6 : 10.4) * BALL_SPEED_SCALE
    );
    const targetReceiveY = targetIsForwardRunner ? 0.42 : cappedHeaderDist > 9.0 ? 0.30 : 0.48;
    const solvedVy = (targetReceiveY - ball.pos.y) / flightT + 0.5 * BALL_GRAVITY * flightT;

    ball.vel.x = hx * horizSpd;
    ball.vel.y = clamp(solvedVy, targetIsForwardRunner ? -1.8 : -2.6, targetIsForwardRunner ? 3.2 : 2.6);
    ball.vel.z = hz * horizSpd;
    // Glancing flick-on imparts subtle forward topspin/sidespin; cushioned knock-down uses soft backspin
    const passHeaderSpin = targetIsForwardRunner ? -7.5 : 9.2;
    ball.spin = {
      x: -hz * passHeaderSpin,
      y: targetIsForwardRunner ? clamp(((inVx * hz - inVz * hx) / Math.max(1, inHorizSpd)) * 9.0, -11, 11) : 0,
      z: hx * passHeaderSpin,
    };
    ball.activePassType = ActionType.HEADER_PASS;
    ball.passTarget = {
      x: ball.pos.x + hx * cappedHeaderDist,
      y: BALL_RADIUS,
      z: ball.pos.z + hz * cappedHeaderDist,
    };
    ball.passLineTimer = 0.65;
    const hdrPassYaw = Math.atan2(dz, dx);
    actor.pelvisYaw = wrapAngle(actor.pelvisYaw + clamp(wrapAngle(hdrPassYaw - actor.pelvisYaw), -0.26, 0.26));
    actor.pelvisYawVel *= 0.35;
    actor.facing = actor.pelvisYaw;
    actor.headerAimAngle = hdrPassYaw;
    ball.pos.x = ball.pos.x * 0.35 + (_headerForeheadScratch.x + hx * minForeheadSep) * 0.65;
    ball.pos.z = ball.pos.z * 0.35 + (_headerForeheadScratch.z + hz * minForeheadSep) * 0.65;
  }

  if (actor.team === TeamSide.HOME) {
    stats.homePasses++;
    stats.homeHeaders++;
  } else {
    stats.awayPasses++;
    stats.awayHeaders++;
  }
  const realRt = getOrCreateRealismRuntime(state);
  setBootContactTargetZeroGC(realRt, actor, ball.pos.x, ball.pos.y, ball.pos.z, 1.0);
  recordBallImpactNormal(realRt, -nx, -0.05, -nz, clamp(0.08 + pClamped * 0.12, 0, 0.22));
  setBootContactTargetZeroGC(realRt, actor, ball.pos.x, ball.pos.y, ball.pos.z, 0.9);
  sounds.headerThud = true;
}

export type LobRangeBand = 'short' | 'mid' | 'long';
export type LobTempoVariant = 'slow' | 'medium' | 'fast';
export type LobArcVariant = 'lower' | 'standard' | 'higher';

export interface CreativeLobProfile {
  rangeBand: LobRangeBand;
  tempo: LobTempoVariant;
  arc: LobArcVariant;
  isThroughStyle: boolean;
  speedScale: number;
  maxArcRatio: number;
  targetArrivalHeightScale: number;
}

const _lobProfileScratch: CreativeLobProfile = {
  rangeBand: 'mid',
  tempo: 'medium',
  arc: 'standard',
  isThroughStyle: false,
  speedScale: 1.0,
  maxArcRatio: 0.40,
  targetArrivalHeightScale: 0.42,
};

/**
 * Selects a creative short / mid / long lob trajectory profile with adjustable speed (slow/medium/fast)
 * and arc height (lower/standard/higher) tailored to reach a stationary target or project a through-ball
 * lead ahead of a moving runner without vertical up-and-down popups.
 */
export function selectCreativeLobTrajectoryProfile(
  distanceM: number,
  power01: number,
  isFlankCross: boolean,
  isThroughStyle: boolean,
  pressureRatio01: number,
  varietyRoll01: number
): CreativeLobProfile {
  const rangeBand: LobRangeBand =
    distanceM < 21.0 ? 'short' : distanceM <= 39.0 ? 'mid' : 'long';

  // Opportunity-adaptive speed: driven brisk tempo for tight windows, through-runners, or long switches;
  // controlled soft/medium cushion when dropping over close markers into pockets.
  let tempo: LobTempoVariant = 'medium';
  if (
    power01 <= 0.38 ||
    (rangeBand === 'short' && !isThroughStyle && power01 < 0.54 && varietyRoll01 < 0.44)
  ) {
    tempo = 'slow';
  } else if (
    power01 >= 0.62 ||
    (isThroughStyle && power01 >= 0.46) ||
    (rangeBand === 'long' && (power01 >= 0.54 || varietyRoll01 > 0.46))
  ) {
    tempo = 'fast';
  }

  // Distinct Low Lob vs Standard Lob vs High Lob across Short / Medium / Long bands:
  // - 'lower' (Low Lob): whipped knee-to-chest driven diagonals/crosses/through-chips over outstretched legs
  // - 'standard' (Lob): balanced natural parabolic trajectory
  // - 'higher' (High Lob): lofty high-arcing ball clearing compact press walls & dropping gently behind backlines
  let arc: LobArcVariant = 'standard';
  if (
    (tempo === 'fast' && pressureRatio01 < 0.50 && (power01 >= 0.64 || varietyRoll01 < 0.52)) ||
    (isThroughStyle && pressureRatio01 < 0.42 && varietyRoll01 < 0.48) ||
    (isFlankCross && varietyRoll01 < 0.34)
  ) {
    arc = 'lower';
  } else if (
    pressureRatio01 >= 0.42 ||
    (tempo === 'slow' && varietyRoll01 > 0.30) ||
    (rangeBand === 'short' && (power01 <= 0.42 || varietyRoll01 >= 0.64)) ||
    (rangeBand === 'mid' && varietyRoll01 >= 0.62) ||
    (rangeBand === 'long' && varietyRoll01 >= 0.62) ||
    (isFlankCross && varietyRoll01 >= 0.72)
  ) {
    arc = 'higher';
  }

  const speedScale =
    tempo === 'slow'
      ? rangeBand === 'short'
        ? 0.90
        : rangeBand === 'mid'
          ? 0.94
          : 0.97
      : tempo === 'fast'
        ? rangeBand === 'long'
          ? 1.26
          : rangeBand === 'mid'
            ? 1.20
            : 1.16
        : 1.05;

  const maxArcRatio = isFlankCross
    ? arc === 'lower'
      ? 0.30
      : arc === 'higher'
        ? 0.72
        : 0.50
    : rangeBand === 'short'
      ? arc === 'lower'
        ? 0.24
        : arc === 'higher'
          ? 0.66
          : 0.44
      : rangeBand === 'mid'
        ? arc === 'lower'
          ? 0.26
          : arc === 'higher'
            ? 0.72
            : 0.48
        : arc === 'lower'
          ? 0.28
          : arc === 'higher'
            ? 0.78
            : 0.52;

  const targetArrivalHeightScale =
    rangeBand === 'short'
      ? arc === 'lower'
        ? 0.30
        : arc === 'higher'
          ? 0.62
          : 0.46
      : isThroughStyle
        ? arc === 'lower'
          ? 0.30
          : arc === 'higher'
            ? 0.58
            : 0.44
        : arc === 'lower'
          ? 0.34
          : arc === 'higher'
            ? 0.66
            : 0.50;

  _lobProfileScratch.rangeBand = rangeBand;
  _lobProfileScratch.tempo = tempo;
  _lobProfileScratch.arc = arc;
  _lobProfileScratch.isThroughStyle = isThroughStyle;
  _lobProfileScratch.speedScale = speedScale;
  _lobProfileScratch.maxArcRatio = maxArcRatio;
  _lobProfileScratch.targetArrivalHeightScale = targetArrivalHeightScale;
  return _lobProfileScratch;
}

/**
 * Executes FIFA Power-Calibrated 6-DOF Ball Actions (SI Units: m = 0.43kg, r = 0.11m, g = 9.81 m/s^2):
 * - LOW_PASS (S): Calibrated to Task 5 Skid-to-Roll & anisotropic grass rolling resistance + curling sidespin!
 * - LOB_PASS (A): Calibrated to quadratic air drag + 360° backspin Magnus lift & turf-checking bounce!
 * - THROUGH_BALL (E): Incisive grass-cutting pace + checking spin holding up in space ahead of runner!
 * - SHOOT (D): Drag-crisis rockets (Cd -> 0.21), curling finesse topspin/sidespin & low-spin knuckleballs!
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

  // Realism Rule #5: Never foot-kick an airborne ball at head height or resting/hovering on the belly/chest!
  if (state.activeRestart === null && actor.role !== PlayerRole.GK && !actor.isHoldingBall) {
    const relBallY = ball.pos.y - actor.pos.y;
    const distTorsoXZ = distXZ(actor.pos, ball.pos);
    const isShotAct = action === ActionType.SHOOT || action === ActionType.FINESSE_SHOT;
    const canAcrobaticHighVolley =
      isShotAct &&
      ball.ownerId !== actor.id &&
      relBallY <= 1.32 * PLAYER_HEIGHT_SCALE &&
      distTorsoXZ >= 0.44 * PLAYER_WIDTH_SCALE;
    if (relBallY >= 1.16 * PLAYER_HEIGHT_SCALE && !canAcrobaticHighVolley) {
      const hdrMode: 'shot' | 'pass' | 'clear' = isShotAct
        ? 'shot'
        : action === ActionType.LOB_PASS && actor.pos.x * attackDir < -20.0
          ? 'clear'
          : 'pass';
      performHeaderAction(state, actor, hdrMode, nx, nz, clampedPower);
      return;
    }
    if (isBallAirborneOnBellyOrChestZeroGC(state, actor)) {
      cushionBellyOrChestBallAndQueueKickZeroGC(state, actor, action, nx, nz, clampedPower);
      return;
    }
  }

  const passSkillMult = 0.78 + actor.passPower * 0.28;
  const shotSkillMult = 0.8 + actor.shotPower * 0.24;

  // Task 5: When balance < 0.65, plant-foot instability proportionally reduces kick/pass angular precision!
  const offBalanceDeficit = actor.balance < 0.65 ? (0.65 - actor.balance) / 0.65 : 0;
  const offBalanceSign = (actor.shirtNumber + actor.index) % 2 === 0 ? 1 : -1;
  const offBalanceAngleErr = offBalanceDeficit * 0.22 * offBalanceSign;
  // Seeded anaerobic fatigue angular scatter (zero error at full stamina)
  const rng = getMatchRng(state);
  const fatigueConeRad = (1 - clamp(actor.stamina, 0, 100) / 100) * 0.055;
  const fatigueAngleErr = fatigueConeRad > 0.001 ? rng.range(-fatigueConeRad, fatigueConeRad) : 0;
  const totalAngleErr = offBalanceAngleErr + fatigueAngleErr;

  const live = readLiveSkillsZeroGC(actor);
  let passAngleErr = totalAngleErr;
  let nearbyPressCount = 0;
  let nearestPassDefDist = 99;
  const passTempo01 =
    action === ActionType.LOW_PASS ||
    action === ActionType.LOB_PASS ||
    action === ActionType.THROUGH_BALL
      ? clamp(((clampedPower - 0.18) / 0.78) * (0.74 + live.effPassPrecision * 0.36), 0, 1.25)
      : 0.5;
  const estPassDist =
    action === ActionType.LOB_PASS
      ? (6.5 + clampedPower * 44.0) * passSkillMult
      : action === ActionType.THROUGH_BALL
        ? (8.0 + Math.pow(clampedPower, 1.2) * 38.0) * passSkillMult
        : (6.5 + clampedPower * 35.0) * passSkillMult;
  if (
    action === ActionType.LOW_PASS ||
    action === ActionType.LOB_PASS ||
    action === ActionType.THROUGH_BALL
  ) {
    let nearestDefDist = 99;
    for (let i = 0; i < players.length; i++) {
      const opp = players[i];
      if (opp.team === actor.team || opp.role === PlayerRole.GK) continue;
      const dOpp = distXZ(actor.pos, opp.pos);
      if (dOpp < nearestDefDist) nearestDefDist = dOpp;
      if (dOpp < 3.0) nearbyPressCount++;
    }
    nearestPassDefDist = nearestDefDist;
    const aimAngle = Math.atan2(nz, nx);
    const bodyAngleRad = wrapAngle(aimAngle - actor.pelvisYaw);
    const passingRating = actor.skills
      ? actor.skills.passing
      : Math.round(((actor.passPower - 0.7) / 0.29) * 98 + 1);
    const pressureScale =
      live.pressResistMode >= 3 && nearbyPressCount >= 2
        ? 0.0
        : live.pressResistMode >= 1 && nearbyPressCount <= 1
          ? 0.0
          : 1.0;
    const crossBodyScale = 1.0 - Math.min(0.85, live.passDisguiseBonus);
    passAngleErr = evaluatePassDispersionZeroGC(
      passingRating,
      actor.matchStamina,
      actor.balance,
      nearestDefDist,
      bodyAngleRad,
      rng,
      pressureScale,
      crossBodyScale,
      passTempo01,
      estPassDist
    );
    if (live.pressResistMode >= 3 && nearbyPressCount >= 2) {
      // Metronome Pulse Gold/Platinum: thrives under double/triple press with surgical composure
      passAngleErr *= 0.72;
    }
    if (action === ActionType.THROUGH_BALL && live.pass4DThreading > 0) {
      // Chronos Vision Platinum: 4D trajectory threading accuracy
      passAngleErr *= 0.55;
    }
  }
  const passWindupScale =
    live.pressResistMode >= 3 && nearbyPressCount >= 2
      ? Math.min(live.backswingWindupMult, 0.82)
      : live.backswingWindupMult;

  const restartTypeForOffside =
    state.activeRestart && state.activeRestart.takerId === actor.id
      ? state.activeRestart.type
      : null;
  recordPassOffsideSnapshot(state, actor, restartTypeForOffside);
  if (state.activeRestart) {
    state.activeRestart = null;
  }

  // Capture pre-kick state for first-time strikes, approach momentum & leg-extension leverage (Task 1)
  const isFirstTimeStrike = ball.ownerId !== actor.id;
  const preBallVx = ball.vel.x;
  const preBallVy = ball.vel.y;
  const preBallVz = ball.vel.z;
  const preBallHeight = ball.pos.y;
  const preActorVx = actor.vel.x;
  const preActorVz = actor.vel.z;
  const isAerialVolley = preBallHeight - actor.pos.y > 0.35 * PLAYER_HEIGHT_SCALE;

  // Extended leg backswing leverage + approach speed + oncoming ball pace transfer helper
  const computeMomentumAndLegBonus = (
    strikeX: number,
    strikeZ: number,
    maxApproachAdd: number,
    maxOncomingAdd: number
  ): { speedMult: number; speedAdd: number } => {
    const approachAlong = clamp(preActorVx * strikeX + preActorVz * strikeZ, -1.8, 9.2);
    const approachAdd = approachAlong > 0 ? Math.min(maxApproachAdd, approachAlong * 0.44) : approachAlong * 0.18;
    const oncomingPace = isFirstTimeStrike
      ? Math.max(0, -(preBallVx * strikeX + preBallVz * strikeZ))
      : 0;
    const oncomingAdd = Math.min(maxOncomingAdd, oncomingPace * 0.24);
    const dropVolleyBoost =
      isAerialVolley && preBallVy < -1.0 ? Math.min(1.35, Math.abs(preBallVy) * 0.22) : 0;
    // Fuller leg-swing extension (power charge + stride reach) amplifies foot-head velocity
    const legExtMult = 1.0 + Math.pow(clampedPower, 1.35) * 0.12;
    return {
      speedMult: legExtMult,
      speedAdd: approachAdd + oncomingAdd + dropVolleyBoost,
    };
  };

  // Ensure kicking boot makes exact flush physical contact with the +7% visual ball leather surface
  // (depenetrate shin overlap if ball is too close, NEVER teleport a distant ball backward through air!)
  const preKickRealRt = getOrCreateRealismRuntime(state);
  const bRelX = ball.pos.x - actor.pos.x;
  const bRelZ = ball.pos.z - actor.pos.z;
  const bRelDist = Math.hypot(bRelX, bRelZ);
  const visBallR = BALL_RADIUS * BALL_VISUAL_SCALE;
  const minKickContactDist = 0.20 * PLAYER_WIDTH_SCALE + visBallR;
  if (bRelDist < minKickContactDist) {
    const outX = bRelDist > 1e-4 ? bRelX / bRelDist : nx;
    const outZ = bRelDist > 1e-4 ? bRelZ / bRelDist : nz;
    ball.pos.x = actor.pos.x + outX * minKickContactDist;
    ball.pos.z = actor.pos.z + outZ * minKickContactDist;
  }
  const strikeOriginX = ball.pos.x;
  const strikeOriginY = ball.pos.y;
  const strikeOriginZ = ball.pos.z;
  const recordFlushStrikeBootTarget = (
    rt: typeof preKickRealRt,
    strikeDirX: number,
    strikeDirZ: number,
    tech: KickTechnique
  ): void => {
    const isSidefoot =
      tech === KickTechnique.SIDEFOOT_PASS ||
      tech === KickTechnique.FIRST_TOUCH_PASS ||
      tech === KickTechnique.FINESSE_CURL ||
      tech === KickTechnique.OPEN_HIP_WRAP;
    const isBackheel = tech === KickTechnique.BACKHEEL_FLICK;
    const isTrivela = tech === KickTechnique.OUTSIDE_TRIVELA;
    const isChip = tech === KickTechnique.LOFTED_CHIP;
    const cleatDepth =
      (isBackheel ? 0.048 : isSidefoot ? 0.056 : isTrivela ? 0.066 : isChip ? 0.070 : 0.060) * PLAYER_WIDTH_SCALE;
    const ankleBack = visBallR + cleatDepth;
    const rawStrikeAlt = Math.max(0, strikeOriginY - BALL_RADIUS);
    const strikeVisualBallY =
      strikeOriginY + (visBallR - BALL_RADIUS) - 0.020 * Math.exp(-rawStrikeAlt * 16.0);
    const contactY = isChip
      ? Math.max(0.038, strikeVisualBallY - visBallR * 0.64)
      : Math.max(0.042, strikeVisualBallY - visBallR * (isSidefoot || isBackheel ? 0.44 : 0.36));
    const slotIdx = getPlayerSlot(actor);
    if (slotIdx >= 0) {
      rt.touchSensitivityPulse22[slotIdx] = 1.0;
    }
    setBootContactTargetZeroGC(
      rt,
      actor,
      strikeOriginX - strikeDirX * ankleBack,
      contactY,
      strikeOriginZ - strikeDirZ * ankleBack,
      1.0
    );
  };
  recordFlushStrikeBootTarget(preKickRealRt, nx, nz, KickTechnique.INSTEP_DRIVE);

  actor.shielding = 0;
  ball.ownerId = null;
  ball.inGoalNet = null;
  ball.knucklePhase = (actor.index * 1.37 + state.stats.halfClockSeconds) % (Math.PI * 2);
  ball.lastTouchTeam = actor.team;
  ball.lastTouchPlayerId = actor.id;
  ball.stealImmunityTimer = 0.2;
  const colRt = getOrCreateCollisionRuntime(state);
  colRt.selfHitGuardTimer = BALL_SELF_HIT_GUARD_SEC;
  colRt.lastTrackedOwnerId = null;
  colRt.lastTrackedTouchPlayerId = actor.id;
  ball.passOrigin = { x: ball.pos.x, y: ball.pos.y, z: ball.pos.z };
  ball.activePassType = action;

  if (action === ActionType.LOW_PASS) {
    const rawPowerReach = (7.0 + clampedPower * 43.0) * passSkillMult;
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

      // Skill-based, non-exaggerated curvy pass brain: curls around blockers OR deliberately whips an
      // inside-boot/outside-boot bending pass on medium/long lanes for authentic variety based on player skill!
      const curveRoll = rng.range(0, 1);
      const skilledCurve = computeSkillCurvedPassSpin(
        actor,
        ActionType.LOW_PASS,
        rawLen,
        clampedPower,
        lateralClearSide,
        false,
        curveRoll,
        live.magnusSpinMult,
        live.passReverseMagnus
      );
      curveSpinY = skilledCurve.spinY;
      const effCurveSign = skilledCurve.curveSign;
      const curveStrength01 = clamp(Math.abs(curveSpinY) / 24.0, 0, 1);

      const estLowT = clamp(rawLen / (16.0 + clampedPower * 12.0), 0.18, 1.25);
      const curveLateralLead =
        effCurveSign *
        curveStrength01 *
        (0.32 + 0.78 * estLowT) *
        (0.85 + clampedPower * 0.40);
      const aimPtX =
        target.pos.x + target.vel.x * 0.36 + perpX * curveLateralLead;
      const aimPtZ =
        target.pos.z + target.vel.z * 0.36 + perpZ * curveLateralLead;
      const aimDx = aimPtX - ball.pos.x;
      const aimDz = aimPtZ - ball.pos.z;
      const targetDist = Math.hypot(aimDx, aimDz) || 1;

      dirToTargetX = aimDx / targetDist;
      dirToTargetZ = aimDz / targetDist;

      effectiveReach = rawPowerReach * 0.72 + (targetDist + 3.4) * 0.28;

      ball.targetReceiverId = target.id;
      if (actor.team === TeamSide.HOME) {
        state.controlledPlayerId = target.id;
      }
    } else {
      ball.targetReceiverId = null;
    }

    if (passAngleErr !== 0) {
      const ca = Math.cos(passAngleErr);
      const sa = Math.sin(passAngleErr);
      const rx = dirToTargetX * ca - dirToTargetZ * sa;
      const rz = dirToTargetX * sa + dirToTargetZ * ca;
      dirToTargetX = rx;
      dirToTargetZ = rz;
    }

    // Crisp, zippy ground pass pace scaled by charge power, distance, & passing skill (never sluggish)
    const midZipBoost =
      effectiveReach >= 8.0 && effectiveReach <= 44.0
        ? 3.15 * Math.sin(((effectiveReach - 8.0) / 36.0) * Math.PI)
        : 0;
    const paceControlFactor = 0.98 + clampedPower * 0.48;
    const skillZipBoost = Math.max(0, passTempo01 - 0.20) * (1.8 + live.effPassPrecision * 4.2);
    const lowBonus = computeMomentumAndLegBonus(dirToTargetX, dirToTargetZ, 3.6, 3.8);
    const speed = clamp(
      (((Math.sqrt((effectiveReach + 8.5) / 0.112) + 3.6 + clampedPower * 9.8 + midZipBoost + skillZipBoost) *
        paceControlFactor *
        lowBonus.speedMult) +
        lowBonus.speedAdd) *
        GAME_PACE_SCALE *
        BALL_SPEED_SCALE,
      12.4 * BALL_SPEED_SCALE,
      39.5 * passSkillMult * BALL_SPEED_SCALE
    );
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
    ball.vel.y = isAerialVolley
      ? clamp(0.42 + (preBallHeight - BALL_RADIUS) * 0.22, 0.22, 1.25)
      : clampedPower > 0.72 || effectiveReach > 18.0
        ? 0.36
        : 0.12;
    ball.vel.z = dirToTargetZ * speed;
    // Slight initial skidding backspin check on crisp instep passes (converts smoothly into forward roll via Task 5!)
    const crispCheck = 6.5 * (1 - clampedPower * 0.5);
    ball.spin = {
      x: -dirToTargetZ * crispCheck,
      y: curveSpinY,
      z: dirToTargetX * crispCheck,
    };
    ball.impactDeform = 0.35 + clampedPower * 0.45;
    ball.passTarget = { x: tx, y: BALL_RADIUS, z: tz };
    ball.passLineTimer = 0.75;

    const realRt = getOrCreateRealismRuntime(state);
    const actSlot = getPlayerSlot(actor);
    const lowPassYaw = Math.atan2(dirToTargetZ, dirToTargetX);
    const lowYawDiff = wrapAngle(lowPassYaw - actor.pelvisYaw);
    const absLowDiff = Math.abs(lowYawDiff);
    const isRearBackheelLow = !isAerialVolley && absLowDiff > 2.15;
    const isOpenHipLow = !isAerialVolley && !isRearBackheelLow && absLowDiff > 1.05;
    const lowStep = isRearBackheelLow
      ? clamp(lowYawDiff, -0.07, 0.07)
      : clamp(lowYawDiff, -0.26, 0.26);
    actor.pelvisYaw = wrapAngle(actor.pelvisYaw + lowStep);
    actor.pelvisYawVel *= 0.25;
    actor.turnRate = actor.pelvisYawVel;
    actor.facing = actor.pelvisYaw;
    actor.brakingCutTimer = 0;
    realRt.pelvisWhipTimer[actSlot] = 0;
    realRt.outerBrakeTimer[actSlot] = 0;
    realRt.crossoverTimer[actSlot] = 0;
    realRt.momentumSlamTimer[actSlot] = 0;
    realRt.pelvisWhipLeadYaw[actSlot] = isRearBackheelLow
      ? actor.pelvisYaw
      : wrapAngle(actor.pelvisYaw + clamp(lowYawDiff, -0.28, 0.28));
    const passAerialEffort =
      clamp(Math.max(0, ball.pos.y - 0.35 * PLAYER_HEIGHT_SCALE) / (1.1 * PLAYER_HEIGHT_SCALE), 0, 1) *
        0.12 +
      clamp(actor.pos.y / 0.8, 0, 1) * 0.10;
    actor.kickTimer = (0.24 + clampedPower * 0.24 + passAerialEffort) * passWindupScale * 0.85 * HIT_CONTROL_EFFORT_SCALE;
    actor.plantTimer = (0.16 + clampedPower * 0.20 + passAerialEffort) * passWindupScale * 0.85 * HIT_CONTROL_EFFORT_SCALE;
    actor.scanTimer = 0;
    const passKeep = clamp(0.93 - clampedPower * 0.05 - passAerialEffort * 0.06, 0.85, 0.93);
    const followStep = (0.14 + clampedPower * 0.16) * 0.92;
    actor.vel.x = actor.vel.x * passKeep + dirToTargetX * followStep;
    actor.vel.z = actor.vel.z * passKeep + dirToTargetZ * followStep;
    const isHalfVolleyLow =
      !isAerialVolley &&
      preBallHeight > BALL_RADIUS + 0.075 &&
      preBallHeight <= 0.42 * PLAYER_HEIGHT_SCALE &&
      Math.abs(preBallVy) > 0.65;
    const isOutsideTrivelaLow =
      Math.abs(curveSpinY) >= 18.0 &&
      (actor.index % 2 === 0 ? curveSpinY > 0 : curveSpinY < 0);
    realRt.kickTechnique22[actSlot] = isAerialVolley
      ? KickTechnique.FULL_VOLLEY
      : isRearBackheelLow
        ? KickTechnique.BACKHEEL_FLICK
        : isHalfVolleyLow
          ? KickTechnique.HALF_VOLLEY
          : isOpenHipLow && !isOutsideTrivelaLow && clampedPower <= 0.78
            ? KickTechnique.OPEN_HIP_WRAP
            : isFirstTimeStrike
              ? KickTechnique.FIRST_TOUCH_PASS
              : isOutsideTrivelaLow
                ? KickTechnique.OUTSIDE_TRIVELA
                : Math.abs(curveSpinY) >= 18.0
                  ? KickTechnique.FINESSE_CURL
                  : clampedPower > 0.72
                    ? KickTechnique.INSTEP_DRIVE
                    : KickTechnique.SIDEFOOT_PASS;
    const lowPassAnim = isAerialVolley ? PlayerAnimAction.VOLLEY : clampedPower > 0.82 ? PlayerAnimAction.SHOOT : PlayerAnimAction.PASS_LOW;
    const lowPassAnimDur =
      lowPassAnim === PlayerAnimAction.VOLLEY
        ? Math.max(0.66, actor.kickTimer + 0.20)
        : lowPassAnim === PlayerAnimAction.SHOOT
          ? Math.max(0.64, actor.kickTimer + 0.19)
          : Math.max(0.54, actor.kickTimer + 0.16);
    triggerPlayerAnim(actor, lowPassAnim, lowPassAnimDur);
    maybeTriggerCurveCinematicZeroGC(
      state,
      realRt,
      speed,
      curveSpinY,
      tx,
      tz,
      Math.abs(curveSpinY) >= 24.5 && effectiveReach >= 17.5
    );

    if (actor.team === TeamSide.HOME) stats.homePasses++;
    else stats.awayPasses++;
    if (clampedPower > 0.78) sounds.kickHeavy = true;
    else sounds.kickLight = true;

    realRt.poseLockTimer[actSlot] = 0.028;
    realRt.thoracicCoil[actSlot] = 0.28 + clampedPower * 0.22;
    realRt.thoracicSnapVel[actSlot] = -9.5;
    if (clampedPower > 0.72) {
      realRt.hammerSwingTimer[actSlot] = 0.20;
    }
    recordBallImpactNormal(
      realRt,
      -dirToTargetX,
      -0.15,
      -dirToTargetZ,
      clamp(0.08 + clampedPower * 0.14, 0, 0.26)
    );
    recordFlushStrikeBootTarget(
      realRt,
      dirToTargetX,
      dirToTargetZ,
      realRt.kickTechnique22[actSlot] as KickTechnique
    );
    pushVfxEventZeroGC(
      realRt,
      clampedPower > 0.78
        ? VfxKind.BURST
        : surfaceTurfVfxKind(state.surface ?? TurfSurfacePreset.DRY_GRASS),
      ball.pos.x,
      0.06,
      ball.pos.z,
      -dirToTargetX * 1.8,
      1.3,
      -dirToTargetZ * 1.8,
      0.55 + clampedPower * 0.35
    );
    pushKineticPitchEventZeroGC(
      realRt,
      KineticPitchVfxKind.RESET_RING,
      ball.pos.x,
      ball.pos.z,
      actor.facing,
      0.64,
      0.24,
      0xe0f2fe
    );
    pushKineticPitchEventZeroGC(
      realRt,
      KineticPitchVfxKind.SKID_DECAL,
      actor.pos.x - dirToTargetZ * 0.18,
      actor.pos.z + dirToTargetX * 0.18,
      actor.facing,
      0.42,
      1.15,
      0x3a2c1c
    );
    return;
  }

  if (action === ActionType.LOB_PASS) {
    const rawPowerReach = (9.0 + clampedPower * 58.0) * passSkillMult;
    const target = findBestPassTarget(actor, players, nx, nz, true, clampedPower);

    let dirToTargetX = nx;
    let dirToTargetZ = nz;
    let effectiveReach = rawPowerReach;
    let isThroughStyleLob = false;

    if (target) {
      const rawDistEst = Math.hypot(target.pos.x - ball.pos.x, target.pos.z - ball.pos.z) || 1;
      const isLikelyCross =
        actor.pos.x * attackDir > PITCH_HALF_L - 56.0 &&
        Math.abs(actor.pos.z) > 14.5 &&
        target.pos.x * attackDir > PITCH_HALF_L - PENALTY_BOX_DEPTH - 6.0 &&
        Math.abs(target.pos.z) < 22.0;
      const targetFwdVel = target.vel.x * attackDir;
      const targetIsRunningForward =
        target.tacticalIntent === TacticalIntent.RUN_THROUGH ||
        target.tacticalIntent === TacticalIntent.OVERLAP_RUN ||
        targetFwdVel > 1.05;
      isThroughStyleLob =
        !isLikelyCross &&
        targetIsRunningForward &&
        (target.pos.x - actor.pos.x) * attackDir > 1.8 &&
        rawDistEst >= 7.5;

      // Synchronized airborne arrival lead (ball speed scales strictly untouched)
      const leadSec = isLikelyCross
        ? clamp(0.28 + rawDistEst * 0.017, 0.26, 0.76)
        : isThroughStyleLob
          ? clamp(0.38 + rawDistEst * 0.023, 0.36, 1.05)
          : clamp(0.28 + rawDistEst * 0.018, 0.24, 0.84);

      let throughExtraX = 0;
      let throughExtraZ = 0;
      if (isThroughStyleLob) {
        const runnerSpd = Math.hypot(target.vel.x, target.vel.z);
        const runDirX = runnerSpd > 0.8 ? target.vel.x / runnerSpd : attackDir;
        const runDirZ = runnerSpd > 0.8 ? target.vel.z / runnerSpd : 0;
        const extraLeadM = clamp(
          1.6 + Math.max(0, targetFwdVel) * 0.36 + (rawDistEst > 24 ? 2.6 : rawDistEst > 14 ? 1.4 : 0.5),
          1.4,
          8.2
        );
        throughExtraX = (runDirX * 0.65 + attackDir * 0.35) * extraLeadM;
        throughExtraZ = runDirZ * extraLeadM * 0.55;
      }

      const rawLeadX = target.pos.x + target.vel.x * leadSec + throughExtraX;
      const rawLeadZ = target.pos.z + target.vel.z * leadSec + throughExtraZ;
      // Keep crosses pinpoint inside the playable 6.8m..22.5m box danger zone (clear of the goal line & GK 3m catch pocket!)
      const leadX = isLikelyCross
        ? clamp(rawLeadX * attackDir, PITCH_HALF_L - 22.5, PITCH_HALF_L - 6.8) * attackDir
        : clamp(rawLeadX, -PITCH_HALF_L + 2.0, PITCH_HALF_L - 2.0);
      const leadZ = isLikelyCross
        ? clamp(rawLeadZ, -16.5, 16.5)
        : clamp(rawLeadZ, -PITCH_HALF_W + 1.8, PITCH_HALF_W - 1.8);
      const dx = leadX - ball.pos.x;
      const dz = leadZ - ball.pos.z;
      const targetDist = Math.hypot(dx, dz) || 1;
      dirToTargetX = dx / targetDist;
      dirToTargetZ = dz / targetDist;
      effectiveReach = isLikelyCross
        ? targetDist
        : targetDist * 0.95 + rawPowerReach * 0.05;

      ball.targetReceiverId = target.id;
      if (actor.team === TeamSide.HOME) {
        state.controlledPlayerId = target.id;
      }
    } else {
      ball.targetReceiverId = null;
    }

    // Skill- and pressure-calibrated accurate creative short/mid/long low-high lob passes, switches, through-lobs & pinpoint crosses:
    const passSkill01 = clamp(live.effPassPrecision, 0.2, 1.15);
    const iqSkill01 = clamp(live.effSpatialIqNorm, 0.2, 1.0);
    const lobSkillPrecision = clamp(0.45 + passSkill01 * 0.52 + iqSkill01 * 0.20, 0.45, 1.18);
    const skillDeficit01 = clamp(1.16 - lobSkillPrecision, 0.02, 0.72);
    const lobPressureRatio = clamp((3.4 - nearestPassDefDist) / 2.5, 0, 1);
    const isFlankCross =
      actor.pos.x * attackDir > PITCH_HALF_L - 56.0 &&
      Math.abs(actor.pos.z) > 14.5 &&
      Math.abs(dirToTargetZ) > 0.18;

    const lobVarietyRoll = rng.next();
    const lobProfile = selectCreativeLobTrajectoryProfile(
      effectiveReach,
      clampedPower,
      isFlankCross,
      isThroughStyleLob,
      lobPressureRatio,
      lobVarietyRoll
    );
    const isCloseSoftLobChip = !isFlankCross && lobProfile.rangeBand === 'short';
    const isMidRangeLob = !isFlankCross && lobProfile.rangeBand === 'mid';

    const longLobRatio = clamp((effectiveReach - 18.0) / 40.0, 0, 1);
    const arcDifficultyMult = lobProfile.arc === 'higher' ? 1.14 : lobProfile.arc === 'lower' ? 1.04 : 1.0;
    const skillErrorScale = isFlankCross
      ? clamp((0.016 + skillDeficit01 * 0.075 + lobPressureRatio * 0.04) * arcDifficultyMult, 0.012, 0.11)
      : isCloseSoftLobChip
        ? clamp((0.035 + skillDeficit01 * 0.22 + lobPressureRatio * 0.10) * arcDifficultyMult, 0.03, 0.26)
        : clamp((0.045 + skillDeficit01 * 0.32 + lobPressureRatio * 0.15) * arcDifficultyMult, 0.04, 0.38);
    const longLobExtraAng =
      (isFlankCross ? 0.003 : 0.006 + longLobRatio * 0.024) * rng.range(-1, 1) * skillErrorScale;
    const totalLobAngErr =
      passAngleErr * (isFlankCross ? 0.07 : isCloseSoftLobChip ? 0.22 : 0.34) * skillErrorScale +
      longLobExtraAng;
    if (totalLobAngErr !== 0) {
      const ca = Math.cos(totalLobAngErr);
      const sa = Math.sin(totalLobAngErr);
      const rx = dirToTargetX * ca - dirToTargetZ * sa;
      const rz = dirToTargetX * sa + dirToTargetZ * ca;
      dirToTargetX = rx;
      dirToTargetZ = rz;
    }
    const reachJitter =
      isFlankCross
        ? 1.0 + rng.range(-0.006, 0.006) * skillErrorScale
        : 1.0 + rng.range(-0.032, 0.032) * (0.40 + longLobRatio * 0.60) * skillErrorScale;
    effectiveReach = clamp(effectiveReach * reachJitter, 7.2, 74.0);

    const tx = isFlankCross && target
      ? clamp((ball.pos.x + dirToTargetX * effectiveReach) * attackDir, PITCH_HALF_L - 23.5, PITCH_HALF_L - 6.2) * attackDir
      : clamp(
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

    // Crisp +32% faster airborne flight profiles (whipped crosses & switches zip through airspace decisively)
    const lobBonus = computeMomentumAndLegBonus(dirToTargetX, dirToTargetZ, 3.0, 3.2);
    const paceVarFactor = clamp(
      (1.04 + clampedPower * 0.20 + (live.effPassPrecision - 0.65) * 0.08) * lobProfile.speedScale,
      0.94,
      1.42
    );
    const baseRawFlightTime = isFlankCross
      ? clamp((0.34 + actualDist * 0.036) / (0.98 + clampedPower * 0.18), 0.46, 1.38)
      : isCloseSoftLobChip
        ? clamp((0.34 + actualDist * 0.048) / paceVarFactor, 0.48, 1.24)
        : isMidRangeLob
          ? clamp((0.42 + actualDist * 0.042) / paceVarFactor, 0.64, 1.56)
          : clamp((0.48 + actualDist * 0.037) / paceVarFactor, 0.84, 2.02);
    const arcFlightDivisor =
      lobProfile.arc === 'higher'
        ? 0.84
        : lobProfile.arc === 'standard'
          ? 1.04
          : AIRBORNE_BALL_SPEED_BOOST * 1.10;
    const flightTime = baseRawFlightTime / arcFlightDivisor;
    const kDrag = 0.0135;
    const baseHorizSpeed = (Math.exp(kDrag * actualDist) - 1.0) / (kDrag * flightTime);
    const airScale = BALL_SPEED_SCALE * AIRBORNE_BALL_SPEED_BOOST * 1.10;
    const minHorizLob = (isCloseSoftLobChip ? 10.6 : isFlankCross ? 13.6 : isMidRangeLob ? 12.8 : 13.8) * airScale;
    const maxHorizLob =
      (isCloseSoftLobChip ? 21.8 : isMidRangeLob ? 27.0 : isFlankCross ? 29.8 : 32.0) * airScale;
    let horizSpeed = clamp(
      baseHorizSpeed * (isFlankCross || !isCloseSoftLobChip ? 1.0 + 0.04 * lobBonus.speedMult : 1.0) +
        (isFlankCross ? lobBonus.speedAdd * 0.20 * airScale : 0),
      minHorizLob,
      maxHorizLob
    );

    // Controlled undercut backspin + curve ball variety:
    // Mix in-swinging crosses (curling toward goal) and out-swinging crosses (curling away from keeper),
    // plus occasional outside-boot trivela diagonal switches when curving around pressure!
    const backspinBase =
      lobProfile.arc === 'higher'
        ? 18.0
        : lobProfile.arc === 'lower'
          ? 9.2
          : isFlankCross
            ? 12.8
            : 14.0 + clampedPower * 7.5;
    const backspinRad = backspinBase * (1 + (live.magnusSpinMult - 1) * 0.35);
    const isInSwingerCross = isFlankCross && lobVarietyRoll < 0.56;
    const isTrivelaSwitch =
      !isFlankCross &&
      !isCloseSoftLobChip &&
      actualDist >= 18.0 &&
      Math.abs(dirToTargetZ) > 0.22 &&
      lobVarietyRoll > 0.70;
    const crossCurlSign = isFlankCross
      ? (isInSwingerCross ? -1 : 1) * Math.sign(actor.pos.z || 1) * attackDir
      : isTrivelaSwitch
        ? Math.sign(dirToTargetZ || 1) * attackDir
        : Math.abs(actor.pos.z) > 10.0
          ? -Math.sign(actor.pos.z) * attackDir
          : 1;
    const lobCurveSkill01 = computePlayerCurveSkill01(actor);
    const lobSkillFactor = 0.62 + lobCurveSkill01 * 0.56; // Low-skill passers whip modest curl; elite playmakers bend decisively without exaggeration
    const crossCurlMag = (
      isFlankCross
        ? isInSwingerCross
          ? 18.5 + clampedPower * 8.5
          : 16.5 + clampedPower * 7.8
        : isCloseSoftLobChip
          ? 2.2
          : isTrivelaSwitch
            ? 19.0 + clampedPower * 8.0
            : Math.abs(actor.pos.z) > 10.0 && lobVarietyRoll < 0.58
              ? 13.5 + clampedPower * 7.0
              : 2.0
    ) * lobSkillFactor;
    const crossCurlY = clamp(
      crossCurlSign *
        crossCurlMag *
        live.magnusSpinMult *
        (1 + live.passReverseMagnus * 0.22),
      -30.0,
      30.0
    );

    // Solve exact aerodynamic flight time & ballistic vertical launch speed (accounting for reduced airborne drag & backspin lift)
    const isDrivenVolleyCross = isFlankCross && (lobProfile.arc === 'lower' || (clampedPower >= 0.64 && lobVarietyRoll < 0.44));
    const targetCrossHeight = isFlankCross
      ? (isDrivenVolleyCross
          ? clamp(0.84 + rng.range(0, 0.26), 0.84, 1.10)
          : clamp(1.25 + rng.range(0, 0.42), 1.25, 1.67)) * PLAYER_HEIGHT_SCALE
      : lobProfile.targetArrivalHeightScale * PLAYER_HEIGHT_SCALE;
    const maxArcRatio = isDrivenVolleyCross ? 0.34 : lobProfile.maxArcRatio;
    let actualFlightT = clamp(
      (Math.exp(kDrag * actualDist) - 1.0) / (kDrag * Math.max(6.5, horizSpeed)),
      0.34,
      2.35
    );
    const vAvgEst = Math.max(6.5, actualDist / actualFlightT);
    const totalOmegaEst = Math.hypot(backspinRad, crossCurlY);
    const clEst = computeMagnusLiftCoefficient(vAvgEst, totalOmegaEst);
    const effBallMass = BALL_MASS + BALL_ADDED_FLUID_MASS;
    const aMagnusTotal =
      (0.5 * AIR_DENSITY * BALL_CROSS_SECTION_AREA * clEst * vAvgEst * vAvgEst) / effBallMass;
    const aLiftY = totalOmegaEst > 1e-4 ? aMagnusTotal * (backspinRad / totalOmegaEst) * 0.85 : 0;
    const gEffLob = Math.max(6.9, BALL_EFFECTIVE_GRAVITY - aLiftY);
    let rawVertSpeed =
      (targetCrossHeight - preBallHeight) / actualFlightT + 0.5 * gEffLob * actualFlightT;

    // If the arc would exceed the profile's maxArcRatio (preventing weird up-and-down popups), boost horizSpeed to flatten cleanly onto target!
    if (rawVertSpeed > horizSpeed * maxArcRatio && horizSpeed < maxHorizLob) {
      const boostedHoriz = clamp(
        Math.sqrt(Math.max(0.1, (0.5 * gEffLob * actualDist) / maxArcRatio)),
        horizSpeed,
        maxHorizLob
      );
      horizSpeed = boostedHoriz;
      actualFlightT = clamp(
        (Math.exp(kDrag * actualDist) - 1.0) / (kDrag * Math.max(6.5, horizSpeed)),
        0.34,
        2.25
      );
      rawVertSpeed =
        (targetCrossHeight - preBallHeight) / actualFlightT + 0.5 * gEffLob * actualFlightT;
    }
    const vertCap = isFlankCross
      ? lobProfile.arc === 'higher'
        ? 11.4
        : 9.2
      : isCloseSoftLobChip
        ? lobProfile.arc === 'higher'
          ? 8.8
          : lobProfile.arc === 'standard'
            ? 7.2
            : 5.4
        : lobProfile.arc === 'higher'
          ? 13.8
          : lobProfile.arc === 'standard'
            ? 10.6
            : 8.2;
    const vertSpeed = clamp(
      Math.min(rawVertSpeed, Math.max(2.6, horizSpeed * maxArcRatio)),
      2.35,
      vertCap
    );

    // Exact 6-DOF Magnus lateral curl pre-aim compensation so whipped crosses & switches land DEAD ON target!
    const perpLobX = -dirToTargetZ;
    const perpLobZ = dirToTargetX;
    // cross(omega_y * up, dir) = (+dirZ * omegaY, 0, -dirX * omegaY) = -omegaY * perp
    const vAvgFinal = Math.max(6.0, actualDist / actualFlightT);
    const clFinal = computeMagnusLiftCoefficient(vAvgFinal, totalOmegaEst);
    const aMagnusFinal =
      (0.5 * AIR_DENSITY * BALL_CROSS_SECTION_AREA * clFinal * vAvgFinal * vAvgFinal) / effBallMass;
    const aLatCurl = totalOmegaEst > 1e-4 ? aMagnusFinal * (crossCurlY / totalOmegaEst) * 0.82 : 0;
    const curlOffset = clamp(0.5 * aLatCurl * actualFlightT * actualFlightT, -2.6, 2.6);
    const launchAimX = tx + perpLobX * curlOffset - ball.pos.x;
    const launchAimZ = tz + perpLobZ * curlOffset - ball.pos.z;
    const launchAimLen = Math.hypot(launchAimX, launchAimZ) || 1;
    const launchDirX = launchAimX / launchAimLen;
    const launchDirZ = launchAimZ / launchAimLen;

    ball.vel.x = launchDirX * horizSpeed;
    ball.vel.y = vertSpeed;
    ball.vel.z = launchDirZ * horizSpeed;
    ball.spin = {
      x: -launchDirZ * backspinRad,
      y: crossCurlY,
      z: launchDirX * backspinRad,
    };
    ball.impactDeform = 0.48 + clampedPower * 0.38;
    ball.passTarget = { x: tx, y: targetCrossHeight, z: tz };
    ball.passLineTimer = 1.25;

    const realRt = getOrCreateRealismRuntime(state);
    const actSlot = getPlayerSlot(actor);
    const lobPassYaw = Math.atan2(launchDirZ, launchDirX);
    const lobStep = clamp(wrapAngle(lobPassYaw - actor.pelvisYaw), -0.22, 0.22);
    actor.pelvisYaw = wrapAngle(actor.pelvisYaw + lobStep);
    actor.pelvisYawVel *= 0.20;
    actor.turnRate = actor.pelvisYawVel;
    actor.facing = actor.pelvisYaw;
    actor.brakingCutTimer = 0;
    realRt.pelvisWhipTimer[actSlot] = 0;
    realRt.outerBrakeTimer[actSlot] = 0;
    realRt.crossoverTimer[actSlot] = 0;
    realRt.momentumSlamTimer[actSlot] = 0;
    realRt.pelvisWhipLeadYaw[actSlot] = wrapAngle(
      actor.pelvisYaw + clamp(wrapAngle(lobPassYaw - actor.pelvisYaw), -0.28, 0.28)
    );
    const lobAerialEffort =
      clamp(Math.max(0, ball.pos.y - 0.35 * PLAYER_HEIGHT_SCALE) / (1.1 * PLAYER_HEIGHT_SCALE), 0, 1) *
        0.12 +
      clamp(actor.pos.y / 0.8, 0, 1) * 0.10;
    actor.kickTimer = (0.30 + clampedPower * 0.25 + lobAerialEffort) * passWindupScale * 0.84 * HIT_CONTROL_EFFORT_SCALE;
    actor.plantTimer = (0.20 + clampedPower * 0.22 + lobAerialEffort) * passWindupScale * 0.84 * HIT_CONTROL_EFFORT_SCALE;
    actor.scanTimer = 0;
    const lobKeep = clamp(0.92 - clampedPower * 0.06 - lobAerialEffort * 0.06, 0.84, 0.92);
    const lobFollow = (0.16 + clampedPower * 0.18) * 0.92;
    actor.vel.x = actor.vel.x * lobKeep + launchDirX * lobFollow;
    actor.vel.z = actor.vel.z * lobKeep + launchDirZ * lobFollow;
    const isHalfVolleyLob =
      !isAerialVolley &&
      preBallHeight > BALL_RADIUS + 0.08 &&
      preBallHeight <= 0.42 * PLAYER_HEIGHT_SCALE &&
      Math.abs(preBallVy) > 0.65;
    realRt.kickTechnique22[actSlot] = isAerialVolley
      ? KickTechnique.FULL_VOLLEY
      : isHalfVolleyLob
        ? KickTechnique.HALF_VOLLEY
        : isTrivelaSwitch
          ? KickTechnique.OUTSIDE_TRIVELA
          : isCloseSoftLobChip || lobProfile.arc === 'higher'
            ? KickTechnique.LOFTED_CHIP
            : Math.abs(crossCurlY) >= 20.0
              ? KickTechnique.FINESSE_CURL
              : KickTechnique.INSTEP_DRIVE;
    triggerPlayerAnim(
      actor,
      isAerialVolley ? PlayerAnimAction.VOLLEY : PlayerAnimAction.PASS_LOB,
      isAerialVolley ? Math.max(0.68, actor.kickTimer + 0.20) : Math.max(0.62, actor.kickTimer + 0.18)
    );
    maybeTriggerCurveCinematicZeroGC(
      state,
      realRt,
      Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z),
      crossCurlY,
      tx,
      tz,
      (isFlankCross || isTrivelaSwitch) && Math.abs(crossCurlY) >= 24.5 && actualDist >= 16.0
    );

    if (actor.team === TeamSide.HOME) stats.homePasses++;
    else stats.awayPasses++;
    sounds.kickLob = true;
    recordBallImpactNormal(
      realRt,
      -dirToTargetX,
      -0.25,
      -dirToTargetZ,
      clamp(0.1 + clampedPower * 0.16, 0, 0.26)
    );
    recordFlushStrikeBootTarget(
      realRt,
      launchDirX,
      launchDirZ,
      realRt.kickTechnique22[actSlot] as KickTechnique
    );
    pushVfxEventZeroGC(
      realRt,
      surfaceTurfVfxKind(state.surface ?? TurfSurfacePreset.DRY_GRASS),
      ball.pos.x,
      0.06,
      ball.pos.z,
      -dirToTargetX * 2.2,
      1.8,
      -dirToTargetZ * 2.2,
      0.7 + clampedPower * 0.4
    );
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
    let txDirX = dx / dist;
    let txDirZ = dz / dist;
    if (passAngleErr !== 0) {
      const ca = Math.cos(passAngleErr);
      const sa = Math.sin(passAngleErr);
      const rx = txDirX * ca - txDirZ * sa;
      const rz = txDirX * sa + txDirZ * ca;
      txDirX = rx;
      txDirZ = rz;
    }

    const powerReach = (10.0 + Math.pow(clampedPower, 1.16) * 51.0) * passSkillMult;
    const effectiveReach = receiver ? powerReach * 0.46 + dist * 0.54 : powerReach;
    const thrPaceFactor = 0.98 + clampedPower * 0.42;
    const thrZipBoost = Math.max(0, passTempo01 - 0.20) * (1.8 + live.effPassPrecision * 3.8);
    const throughBonus = computeMomentumAndLegBonus(txDirX, txDirZ, 3.6, 3.6);

    // Final-third GK cushion weighting: soften through-balls entering the opposing penalty area
    // so the ball checks up cleanly in the striker's stride pocket rather than rolling straight to the keeper!
    const atkDir = actor.team === TeamSide.HOME ? 1 : -1;
    let gkCushionScale = 1.0;
    let gkCheckBackspinBonus = 0.0;
    if (receiver && targetPoint.x * atkDir > PITCH_HALF_L - PENALTY_BOX_DEPTH - 10.0) {
      let oppGkDistToTarget = 99;
      for (let i = 0; i < players.length; i++) {
        const pl = players[i];
        if (pl.team !== actor.team && pl.role === PlayerRole.GK) {
          oppGkDistToTarget = Math.hypot(pl.pos.x - targetPoint.x, pl.pos.z - targetPoint.z);
          break;
        }
      }
      if (oppGkDistToTarget < 26.0) {
        gkCushionScale = clamp(0.76 + (oppGkDistToTarget / 26.0) * 0.20, 0.78, 0.96);
        gkCheckBackspinBonus = (1.0 - gkCushionScale) * 44.0;
      }
    }

    const speed = clamp(
      (((Math.sqrt((effectiveReach + 8.5) / 0.110) + 3.6 + clampedPower * 9.0 + thrZipBoost) *
        thrPaceFactor *
        throughBonus.speedMult *
        gkCushionScale) +
        throughBonus.speedAdd * gkCushionScale) *
        GAME_PACE_SCALE *
        BALL_SPEED_SCALE,
      12.4 * BALL_SPEED_SCALE,
      38.4 * passSkillMult * BALL_SPEED_SCALE
    );

    // Subtle backspin + skill-based realistic curling sidespin around defenders into runner's stride
    const checkSpin = (live.pass4DThreading > 0 ? 24.0 : 16.0) + gkCheckBackspinBonus;
    const { lateralClearSide: thrClearSide } = evaluatePassLaneBlockPenalty(
      ball.pos,
      targetPoint,
      actor.team,
      players
    );
    const thrCurveRoll = rng.range(0, 1);
    const thrPreferredSign =
      thrClearSide !== 0
        ? thrClearSide
        : receiver && Math.abs(targetPoint.z - receiver.pos.z) > 1.2
          ? Math.sign(targetPoint.z - receiver.pos.z)
          : actor.pos.z >= 0
            ? -1
            : 1;
    const thrSkilledCurve = computeSkillCurvedPassSpin(
      actor,
      ActionType.THROUGH_BALL,
      dist,
      clampedPower,
      thrClearSide,
      false,
      thrCurveRoll,
      live.magnusSpinMult,
      live.passReverseMagnus,
      thrPreferredSign
    );
    const bendY = thrSkilledCurve.spinY;
    const estThrT = clamp(effectiveReach / Math.max(12.0, speed), 0.28, 1.35);
    const perpThrX = -txDirZ;
    const perpThrZ = txDirX;
    const thrCurlComp =
      Math.abs(bendY) > 8.0
        ? Math.sign(bendY) * clamp(Math.abs(bendY) * 0.085, 0.8, 3.6) * 0.5 * estThrT * estThrT
        : 0;
    const thrAimX = targetPoint.x + perpThrX * thrCurlComp - ball.pos.x;
    const thrAimZ = targetPoint.z + perpThrZ * thrCurlComp - ball.pos.z;
    const thrAimLen = Math.hypot(thrAimX, thrAimZ) || 1;
    const launchThrX = thrAimX / thrAimLen;
    const launchThrZ = thrAimZ / thrAimLen;

    ball.vel.x = launchThrX * speed;
    ball.vel.y = 0.26 + clampedPower * 1.10;
    ball.vel.z = launchThrZ * speed;
    ball.spin = {
      x: -launchThrZ * checkSpin,
      y: bendY,
      z: launchThrX * checkSpin,
    };
    ball.impactDeform = 0.45 + clampedPower * 0.35;
    ball.passTarget = {
      x: clamp(ball.pos.x + txDirX * effectiveReach, -PITCH_HALF_L + 2, PITCH_HALF_L - 2),
      y: BALL_RADIUS,
      z: clamp(ball.pos.z + txDirZ * effectiveReach, -PITCH_HALF_W + 2, PITCH_HALF_W - 2),
    };
    ball.passLineTimer = 0.95;

    const realRt = getOrCreateRealismRuntime(state);
    const actSlot = getPlayerSlot(actor);
    const thrPassYaw = Math.atan2(launchThrZ, launchThrX);
    const thrYawDiff = wrapAngle(thrPassYaw - actor.pelvisYaw);
    const absThrDiff = Math.abs(thrYawDiff);
    const isRearBackheelThr = !isAerialVolley && absThrDiff > 2.15;
    const isOpenHipThr = !isAerialVolley && !isRearBackheelThr && absThrDiff > 1.05;
    const thrStep = isRearBackheelThr
      ? clamp(thrYawDiff, -0.07, 0.07)
      : clamp(thrYawDiff, -0.26, 0.26);
    actor.pelvisYaw = wrapAngle(actor.pelvisYaw + thrStep);
    actor.pelvisYawVel *= 0.25;
    actor.turnRate = actor.pelvisYawVel;
    actor.facing = actor.pelvisYaw;
    actor.brakingCutTimer = 0;
    realRt.pelvisWhipTimer[actSlot] = 0;
    realRt.outerBrakeTimer[actSlot] = 0;
    realRt.crossoverTimer[actSlot] = 0;
    realRt.momentumSlamTimer[actSlot] = 0;
    realRt.pelvisWhipLeadYaw[actSlot] = isRearBackheelThr
      ? actor.pelvisYaw
      : wrapAngle(actor.pelvisYaw + clamp(thrYawDiff, -0.28, 0.28));
    const throughAerialEffort =
      clamp(Math.max(0, ball.pos.y - 0.35 * PLAYER_HEIGHT_SCALE) / (1.1 * PLAYER_HEIGHT_SCALE), 0, 1) *
        0.12 +
      clamp(actor.pos.y / 0.8, 0, 1) * 0.10;
    actor.kickTimer = (0.24 + clampedPower * 0.24 + throughAerialEffort) * passWindupScale * 0.84 * HIT_CONTROL_EFFORT_SCALE;
    actor.plantTimer = (0.17 + clampedPower * 0.21 + throughAerialEffort) * passWindupScale * 0.84 * HIT_CONTROL_EFFORT_SCALE;
    actor.scanTimer = 0;
    const throughKeep = clamp(0.93 - clampedPower * 0.05 - throughAerialEffort * 0.06, 0.85, 0.93);
    const throughFollow = (0.15 + clampedPower * 0.16) * 0.92;
    actor.vel.x = actor.vel.x * throughKeep + launchThrX * throughFollow;
    actor.vel.z = actor.vel.z * throughKeep + launchThrZ * throughFollow;
    const isOutsideTrivelaThr =
      Math.abs(bendY) >= 18.0 && (actor.index % 2 === 0 ? bendY < 0 : bendY > 0);
    realRt.kickTechnique22[actSlot] = isAerialVolley
      ? KickTechnique.FULL_VOLLEY
      : isRearBackheelThr
        ? KickTechnique.BACKHEEL_FLICK
        : isOpenHipThr && !isOutsideTrivelaThr
          ? KickTechnique.OPEN_HIP_WRAP
          : isFirstTimeStrike
            ? KickTechnique.FIRST_TOUCH_PASS
            : isOutsideTrivelaThr
              ? KickTechnique.OUTSIDE_TRIVELA
              : Math.abs(bendY) >= 18.0
                ? KickTechnique.FINESSE_CURL
                : KickTechnique.INSTEP_DRIVE;
    triggerPlayerAnim(
      actor,
      isAerialVolley ? PlayerAnimAction.VOLLEY : PlayerAnimAction.PASS_LOW,
      isAerialVolley ? Math.max(0.68, actor.kickTimer + 0.20) : Math.max(0.56, actor.kickTimer + 0.16)
    );
    maybeTriggerCurveCinematicZeroGC(
      state,
      realRt,
      speed,
      bendY,
      targetPoint.x,
      targetPoint.z,
      Math.abs(bendY) >= 24.0 && effectiveReach >= 16.5
    );

    if (actor.team === TeamSide.HOME) stats.homePasses++;
    else stats.awayPasses++;
    sounds.kickLight = true;
    recordBallImpactNormal(
      realRt,
      -txDirX,
      -0.16,
      -txDirZ,
      clamp(0.09 + clampedPower * 0.15, 0, 0.26)
    );
    recordFlushStrikeBootTarget(
      realRt,
      launchThrX,
      launchThrZ,
      realRt.kickTechnique22[actSlot] as KickTechnique
    );
    pushVfxEventZeroGC(
      realRt,
      surfaceTurfVfxKind(state.surface ?? TurfSurfacePreset.DRY_GRASS),
      ball.pos.x,
      0.06,
      ball.pos.z,
      -txDirX * 1.9,
      1.4,
      -txDirZ * 1.9,
      0.6 + clampedPower * 0.35
    );
    return;
  }

  if (action === ActionType.SHOOT || action === ActionType.FINESSE_SHOT) {
    const isFinesse = action === ActionType.FINESSE_SHOT;
    const goalX = attackDir * PITCH_HALF_L;
    const rawGoalDx = goalX - ball.pos.x;
    const distToGoalCenter = Math.hypot(rawGoalDx, ball.pos.z) || 1;
    const oppGk = players.find((o) => o.team !== actor.team && o.role === PlayerRole.GK);

    // Measure defender pressure & body-approach alignment for realistic shooting angles & accuracy
    let nearestDefDist = 99;
    for (let i = 0; i < players.length; i++) {
      const opp = players[i];
      if (opp.team === actor.team || opp.role === PlayerRole.GK) continue;
      const dOpp = distXZ(actor.pos, opp.pos);
      if (dOpp < nearestDefDist) nearestDefDist = dOpp;
    }

    // Calibrate on-frame corner pockets dynamically to GOAL_HALF_W (supports 30% bigger goal!)
    const maxPocketZ = isFinesse ? GOAL_HALF_W * 0.86 : GOAL_HALF_W * 0.9;
    let idealCornerZ = 0;
    if (hasAim) {
      const forwardComp = nx * attackDir;
      const rayProjectedZ =
        forwardComp > 0.26
          ? clamp(
              ball.pos.z + (nz / forwardComp) * Math.abs(rawGoalDx),
              -GOAL_HALF_W + 0.28,
              GOAL_HALF_W - 0.28
            )
          : clamp(nz * maxPocketZ, -maxPocketZ, maxPocketZ);
      const closeCornerBias = distToGoalCenter < 13.5 && Math.abs(nz) > 0.14 ? 0.80 : 0.64;
      const aimPocketZ =
        distToGoalCenter < 13.5 && Math.abs(nz) > 0.18
          ? Math.sign(nz) * clamp(Math.abs(nz) * 2.4, 0.55, 0.92) * maxPocketZ
          : nz * maxPocketZ;
      idealCornerZ = clamp(
        aimPocketZ * closeCornerBias + rayProjectedZ * (1 - closeCornerBias),
        -GOAL_HALF_W + 0.3,
        GOAL_HALF_W - 0.3
      );
    } else {
      const gkZ = oppGk ? oppGk.pos.z : 0;
      const farCornerZ = GOAL_HALF_W * 0.8;
      const nearCornerZ = GOAL_HALF_W * 0.84;
      const openFarZ =
        gkZ >= 0.24 ? -farCornerZ : gkZ <= -0.24 ? farCornerZ : actor.pos.z >= 0 ? -farCornerZ * 0.96 : farCornerZ * 0.96;
      // From wide angles, choose near-post roof/gap if GK over-commits centrally, otherwise across-goal far corner
      const nearPostOpen =
        Math.abs(ball.pos.z) > 8.5 &&
        oppGk !== undefined &&
        Math.abs(oppGk.pos.z - Math.sign(ball.pos.z) * (GOAL_HALF_W * 0.58)) > 1.75;
      idealCornerZ = isFinesse
        ? openFarZ
        : nearPostOpen
          ? Math.sign(ball.pos.z) * nearCornerZ
          : openFarZ * 0.86;
    }

    // Skill-calibrated distance, acute-angle, pressure, first-time volley & subtle rare mistake dispersion:
    // Close-range finishes (< 12m) are significantly more clinical, while long shots & rare skill-dependent slips add realistic variance!
    const finNorm = clamp(live.effFinishingNorm, 0.15, 1.0);
    const skillInaccuracy = clamp(1.06 - actor.shotPower * 0.55 - finNorm * 0.45, 0.06, 0.42);
    const closePrecisionScale = clamp(distToGoalCenter / 12.5, 0.30, 1.0);
    const distFactor = clamp((distToGoalCenter - 13.0) / 16.0, 0, 1.85);
    const acuteSin = Math.abs(ball.pos.z) / distToGoalCenter;
    const acuteFactor = clamp((acuteSin - 0.52) * 1.32, 0, 0.76);
    const goalDirX = rawGoalDx / distToGoalCenter;
    const goalDirZ = -ball.pos.z / distToGoalCenter;
    const approachCos = Math.cos(actor.facing) * goalDirX + Math.sin(actor.facing) * goalDirZ;
    const bodyTurnFactor =
      clamp((1.0 - approachCos) * 0.26, 0, 0.44) * live.offBalanceShotPenaltyMult;
    const inPenaltyBox = distToGoalCenter <= 18.5;
    const rawPressureFactor =
      nearestDefDist < 2.35 ? clamp((2.35 - nearestDefDist) * 0.22, 0, 0.38) : 0;
    const pressureFactor =
      inPenaltyBox && live.boxComposureMult >= 1.35
        ? 0
        : rawPressureFactor / live.boxComposureMult;
    const overchargeFactor = clampedPower > 0.86 ? (clampedPower - 0.86) * 2.35 : 0;
    const isBicycleKick =
      isAerialVolley &&
      preBallHeight >= 0.84 * PLAYER_HEIGHT_SCALE &&
      distToGoalCenter <= 21.5 &&
      approachCos < 0.38;
    const volleyDispersion = isBicycleKick
      ? 0.10 * (1.12 - finNorm * 0.58)
      : isAerialVolley
        ? 0.11 * (1.12 - finNorm * 0.62)
        : isFirstTimeStrike
          ? 0.08
          : 0;

    // Farther shots progressively lose corner-finding precision & pick up realistic strike variance
    const scatterAmpZ =
      (0.11 * closePrecisionScale +
        distFactor * distFactor * 3.15 +
        acuteFactor * 1.18 +
        bodyTurnFactor * 0.82 +
        pressureFactor * 0.85 * closePrecisionScale +
        overchargeFactor * 1.42 +
        volleyDispersion) *
      (0.54 + skillInaccuracy * 1.82) *
      live.shotDispersionMult *
      (isFinesse ? 0.78 : 1.0);

    // Triangular-blended seeded scatter + subtle rare human slip (amplifies noticeably past 18m!)
    const randTriZ = rng.range(-1, 1) * 0.65 + rng.range(-1, 1) * 0.35;
    const rareMistakeProb = clamp(
      0.024 +
        (1.0 - finNorm) * 0.085 +
        (isAerialVolley ? 0.02 : 0) +
        (distToGoalCenter > 17.5 ? clamp((distToGoalCenter - 17.5) * 0.0085, 0, 0.10) : 0),
      0.022,
      0.21
    );
    const isRareSlip = rng.next() < rareMistakeProb;
    const rareSlipSign = rng.next() < 0.5 ? -1 : 1;
    const rareSlipZ = isRareSlip
      ? rareSlipSign * (0.65 + (1.0 - finNorm) * 0.75 + distFactor * 0.72) * clamp(0.65 + closePrecisionScale * 0.35, 0.65, 1.0)
      : 0;
    const randomMissZ = randTriZ * scatterAmpZ + rareSlipZ;
    const offBalanceShotSpreadZ =
      (offBalanceDeficit * 3.2 * offBalanceSign + fatigueAngleErr * 12.5) *
      live.offBalanceShotPenaltyMult *
      closePrecisionScale;

    const cornerPrecisionAtten =
      distToGoalCenter > 17.0 ? clamp(1.0 - (distToGoalCenter - 17.0) * (0.015 + (1 - finNorm) * 0.012), 0.58, 1.0) : 1.0;
    const targetZ = clamp(
      idealCornerZ * cornerPrecisionAtten + randomMissZ + offBalanceShotSpreadZ,
      -GOAL_HALF_W - 2.9,
      GOAL_HALF_W + 2.9
    );

    const rawDx = goalX - ball.pos.x;
    const rawDz = targetZ - ball.pos.z;
    const dist = Math.hypot(rawDx, rawDz) || 1;
    const shotDirX = rawDx / dist;
    const shotDirZ = rawDz / dist;

    // SI Shot Speed: approach speed + extended-leg windup + oncoming ball momentum genuinely supercharge strikes!
    const shotBonus = computeMomentumAndLegBonus(shotDirX, shotDirZ, 4.8, 5.2);
    const aerialStrikeBoost = isBicycleKick ? 2.1 : isAerialVolley ? 1.4 : 0;
    const longDistSpeedDecay =
      distToGoalCenter > 20.5 ? clamp(1.0 - (distToGoalCenter - 20.5) * 0.0085, 0.86, 1.0) : 1.0;
    const rawShotSpeed =
      ((isFinesse
        ? (17.2 + clampedPower * 9.8) * shotSkillMult * (1.0 - offBalanceDeficit * 0.08 * live.offBalanceShotPenaltyMult)
        : (16.2 + clampedPower * 14.2) * shotSkillMult * (1.0 - offBalanceDeficit * 0.1 * live.offBalanceShotPenaltyMult)) *
        shotBonus.speedMult +
        shotBonus.speedAdd +
        aerialStrikeBoost) *
      longDistSpeedDecay;
    const maxShotCap = (live.knuckleWobbleGain >= 1.1 ? 35.0 : 34.8) * BALL_SPEED_SCALE;
    const shotSpeed = clamp(rawShotSpeed * live.shotExitVelMult * BALL_SPEED_SCALE, 14.0 * BALL_SPEED_SCALE, maxShotCap);
    const isKnuckleStrike =
      !isFinesse &&
      !isAerialVolley &&
      ((clampedPower >= 0.78 && Math.abs(nz) < 0.22) ||
        (distToGoalCenter > 16.5 && clampedPower >= 0.65 && live.knuckleWobbleGain >= 0.75));

    // Estimate flight time under low-Cd drag crisis (k_d ~ 0.0135)
    const kShotDrag = 0.0135;
    const estFlightT = clamp((Math.exp(kShotDrag * dist) - 1.0) / (kShotDrag * shotSpeed), 0.20, 1.75);

    const isHalfVolleyShot =
      !isAerialVolley &&
      preBallHeight > BALL_RADIUS + 0.075 &&
      preBallHeight <= 0.42 * PLAYER_HEIGHT_SCALE &&
      Math.abs(preBallVy) > 0.65;
    const isOutsideTrivelaShot =
      !isAerialVolley &&
      !isKnuckleStrike &&
      distToGoalCenter >= 12.0 &&
      distToGoalCenter <= 29.0 &&
      Math.abs(ball.pos.z) >= 4.5 &&
      ((isFinesse && rng.next() < 0.30) || (!isFinesse && clampedPower >= 0.56 && rng.next() < 0.24));

    let sidespinY = 0;
    let topspinMag = 0;

    if (isOutsideTrivelaShot) {
      // Outside-of-the-boot trivela banana bend curling wickedly around the keeper into the far corner
      const curlDir =
        Math.abs(targetZ - ball.pos.z) > 0.35
          ? -Math.sign(targetZ - ball.pos.z) * attackDir
          : ball.pos.z >= 0
            ? attackDir
            : -attackDir;
      sidespinY = clamp(curlDir * (38.0 + clampedPower * 22.0) * live.magnusSpinMult, -84, 84);
      topspinMag = (18.0 + clampedPower * 20.0) * Math.min(1.42, live.magnusSpinMult);
    } else if (isFinesse) {
      // Dedicated whipped finesse curl: 42..86 rad/s sidespin bending around keeper
      const curlDir =
        Math.abs(targetZ - ball.pos.z) > 0.35
          ? -Math.sign(targetZ - ball.pos.z) * attackDir
          : ball.pos.z >= 0
            ? attackDir
            : -attackDir;
      sidespinY = clamp(curlDir * (42.0 + clampedPower * 18.0) * live.magnusSpinMult, -86, 86);
      topspinMag = (22.0 + clampedPower * 24.0) * Math.min(1.45, live.magnusSpinMult);
    } else if (isKnuckleStrike) {
      // Valve-center laces drive: |omega| < 4.5 rad/s at > 21 m/s triggers Knuckleball Vortex Wobble
      sidespinY = nz * (live.knuckleWobbleGain >= 1.1 ? 0.5 : 1.6);
      topspinMag = live.knuckleWobbleGain >= 1.1 ? 0.9 : 1.8;
    } else {
      // Driven instep / half-volley / volley / bicycle strike with natural sidespin & heavy dipping topspin
      const naturalSide = hasAim ? nz : clamp((targetZ - ball.pos.z) / 7.5, -1, 1);
      sidespinY = clamp(
        -naturalSide * attackDir * (26.0 + clampedPower * 28.0) * live.magnusSpinMult,
        -82,
        82
      );
      topspinMag =
        ((isAerialVolley ? 26.0 : isHalfVolleyShot ? 28.0 : 19.0) + clampedPower * 25.0) *
        Math.min(1.42, live.magnusSpinMult);
    }

    // Compensate initial horizontal launch angle for expected Magnus lateral curl deflection
    const estCurlAccelZ =
      Math.abs(sidespinY) > 2.0
        ? -Math.sign(sidespinY) *
          attackDir *
          (isFinesse ? 4.8 + clampedPower * 4.2 : 3.2 + clampedPower * 4.4) *
          Math.min(1.48, live.magnusSpinMult)
        : 0;
    const curlLeadZ = targetZ - 0.5 * estCurlAccelZ * estFlightT * estFlightT;
    const launchDx = goalX - ball.pos.x;
    const launchDz = curlLeadZ - ball.pos.z;
    const launchDist = Math.hypot(launchDx, launchDz) || 1;
    const sx = launchDx / launchDist;
    const sz = launchDz / launchDist;

    // Target goal elevation dynamically calibrated to GOAL_HEIGHT (subtle rare sky-lift on slips, clinical low/corner close finishes)
    const goalHeightScale = GOAL_HEIGHT / 2.44;
    const verticalScatterAmp =
      (0.05 * closePrecisionScale +
        distFactor * 0.68 +
        overchargeFactor * 0.95 +
        pressureFactor * 0.28 +
        (isAerialVolley ? 0.14 : 0)) *
      (0.58 + skillInaccuracy * 1.45) *
      live.shotDispersionMult;
    const rareSlipLiftY = isRareSlip && rng.next() < 0.35 ? 0.45 + (1.0 - finNorm) * 0.55 : 0;
    const randomLiftErr = rng.range(-0.42, 0.78) * verticalScatterAmp + rareSlipLiftY;
    const offBalanceLiftErr = offBalanceDeficit * 0.72 * live.offBalanceShotPenaltyMult * closePrecisionScale;
    const topCornerCeiling = Math.min(GOAL_HEIGHT - 0.36, (isFinesse ? 1.84 : 2.02) * (0.68 + 0.32 * goalHeightScale));
    const rawBaseTargetY =
      (isFinesse ? 0.34 : 0.22) +
      Math.pow(clampedPower, isFinesse ? 1.25 : 1.35) * topCornerCeiling;
    // Controlled downward instep/side-volley technique keeps inside-box aerial volleys dipping dangerously under the crossbar
    const baseTargetY =
      isAerialVolley && inPenaltyBox
        ? clamp(rawBaseTargetY * (0.72 + (1.0 - finNorm) * 0.18), 0.24, GOAL_HEIGHT - 0.48)
        : rawBaseTargetY;
    const targetGoalY = clamp(
      baseTargetY + randomLiftErr * (isAerialVolley && inPenaltyBox ? 0.78 : 1.0) + offBalanceLiftErr,
      BALL_RADIUS + 0.08,
      GOAL_HEIGHT + 1.15
    );

    const estTopspinDipAccel =
      topspinMag > 5
        ? 1.8 + clampedPower * 2.35
        : isKnuckleStrike && live.knuckleWobbleGain >= 0.75
          ? 0.55 + live.knuckleWobbleGain * 0.55
          : 0.2;
    const solvedVy =
      (targetGoalY - ball.pos.y) / estFlightT + 0.5 * (BALL_GRAVITY + estTopspinDipAccel) * estFlightT;

    ball.vel.x = sx * shotSpeed;
    ball.vel.y = clamp(solvedVy, isAerialVolley ? -2.2 : 0.28, 12.6);
    ball.vel.z = sz * shotSpeed;

    // 360° Topspin axis (+sz, 0, -sx) + Sidespin axis (0, sidespinY, 0)
    ball.spin = {
      x: sz * topspinMag,
      y: sidespinY,
      z: -sx * topspinMag,
    };
    ball.impactDeform = 0.65 + clampedPower * 0.35;
    ball.targetReceiverId = null;
    ball.passTarget = { x: goalX, y: targetGoalY, z: targetZ };
    ball.passLineTimer = 0.55;

    const realRt = getOrCreateRealismRuntime(state);
    const actSlot = getPlayerSlot(actor);
    const shotAimYaw = Math.atan2(launchDz, launchDx);
    const shotDiff = wrapAngle(shotAimYaw - actor.pelvisYaw);
    actor.pelvisYaw = wrapAngle(actor.pelvisYaw + clamp(shotDiff, -0.26, 0.26));
    actor.pelvisYawVel *= 0.25;
    actor.turnRate = actor.pelvisYawVel;
    actor.facing = actor.pelvisYaw;
    actor.brakingCutTimer = 0;
    realRt.pelvisWhipTimer[actSlot] = 0;
    realRt.outerBrakeTimer[actSlot] = 0;
    realRt.crossoverTimer[actSlot] = 0;
    realRt.momentumSlamTimer[actSlot] = 0;
    realRt.pelvisWhipLeadYaw[actSlot] = wrapAngle(
      actor.pelvisYaw + clamp(wrapAngle(shotAimYaw - actor.pelvisYaw), -0.28, 0.28)
    );
    const shotAerialEffort =
      clamp(Math.max(0, ball.pos.y - 0.35 * PLAYER_HEIGHT_SCALE) / (1.1 * PLAYER_HEIGHT_SCALE), 0, 1) *
        0.14 +
      clamp(actor.pos.y / 0.8, 0, 1) * 0.12;
    actor.kickTimer = (0.34 + clampedPower * 0.30 + shotAerialEffort) * live.backswingWindupMult * 0.82 * HIT_CONTROL_EFFORT_SCALE;
    actor.plantTimer = (0.22 + clampedPower * 0.26 + shotAerialEffort) * live.backswingWindupMult * 0.82 * HIT_CONTROL_EFFORT_SCALE;
    actor.scanTimer = 0;
    const shotKeep = clamp(0.91 - clampedPower * 0.06 - shotAerialEffort * 0.07, 0.82, 0.92);
    const shotFollow = (0.20 + clampedPower * 0.22) * 0.92;
    actor.vel.x = actor.vel.x * shotKeep + sx * shotFollow;
    actor.vel.z = actor.vel.z * shotKeep + sz * shotFollow;
    if (isBicycleKick && actor.pos.y <= 0.25) {
      actor.jumpVelY = Math.max(actor.jumpVelY, 2.85);
    } else if (clampedPower > 0.74 && actor.pos.y <= 0.02 && ball.pos.y > 0.55 * PLAYER_HEIGHT_SCALE) {
      actor.jumpVelY = 1.05 + clampedPower * 0.35;
    }
    realRt.kickTechnique22[actSlot] = isBicycleKick || isAerialVolley
      ? KickTechnique.FULL_VOLLEY
      : isHalfVolleyShot
        ? KickTechnique.HALF_VOLLEY
        : isOutsideTrivelaShot
          ? KickTechnique.OUTSIDE_TRIVELA
          : isFinesse
            ? KickTechnique.FINESSE_CURL
            : isKnuckleStrike
              ? KickTechnique.KNUCKLE_LACES
              : KickTechnique.INSTEP_DRIVE;
    const shotAnimAction = isBicycleKick
      ? PlayerAnimAction.BICYCLE_KICK
      : isAerialVolley
        ? PlayerAnimAction.VOLLEY
        : PlayerAnimAction.SHOOT;
    const shotAnimDur = isBicycleKick
      ? Math.max(0.76, actor.kickTimer + 0.24)
      : isAerialVolley
        ? Math.max(0.68, actor.kickTimer + 0.20)
        : Math.max(0.66, actor.kickTimer + 0.20);
    triggerPlayerAnim(actor, shotAnimAction, shotAnimDur);
    maybeTriggerCurveCinematicZeroGC(
      state,
      realRt,
      shotSpeed,
      sidespinY,
      goalX,
      targetZ,
      (isFinesse || isOutsideTrivelaShot || Math.abs(sidespinY) >= 34.0) && distToGoalCenter >= 12.0
    );

    const distToOppGk = oppGk ? distXZ(actor.pos, oppGk.pos) : 99;
    if (dist <= 16.5 || distToOppGk <= 12.5) {
      state.cameraTrauma = Math.max(state.cameraTrauma, 0.075 + clampedPower * 0.05);
    }
    if (actor.team === TeamSide.HOME) stats.homeShots++;
    else stats.awayShots++;
    sounds.kickHeavy = true;
    if (dist < 26) sounds.crowdSwell = true;

    // Snappy 2-frame Pose-Lock, Coiled Thoracic-Pelvic Whip & Ballistic Hammer-Swing Strike (zero slow-motion / hitstop freeze)
    realRt.poseLockTimer[actSlot] = 0.028;
    realRt.hammerSwingTimer[actSlot] = 0.22;
    realRt.thoracicCoil[actSlot] = 0.36 + clampedPower * 0.22;
    realRt.thoracicSnapVel[actSlot] = -12.0;
    realRt.fovPunch = Math.max(realRt.fovPunch, 0.18 + clampedPower * 0.22);

    recordBallImpactNormal(
      realRt,
      -sx,
      -0.18,
      -sz,
      clamp(0.12 + clampedPower * 0.14, 0, 0.26)
    );
    recordFlushStrikeBootTarget(
      realRt,
      sx,
      sz,
      realRt.kickTechnique22[actSlot] as KickTechnique
    );
    pushVfxEventZeroGC(
      realRt,
      clampedPower > 0.55
        ? VfxKind.BURST
        : surfaceTurfVfxKind(state.surface ?? TurfSurfacePreset.DRY_GRASS),
      ball.pos.x,
      0.08,
      ball.pos.z,
      -sx * 2.6,
      1.7,
      -sz * 2.6,
      0.75 + clampedPower * 0.45
    );
    if (clampedPower > 0.55 && ball.pos.y < 0.65) {
      pushVfxEventZeroGC(
        realRt,
        surfaceTurfVfxKind(state.surface ?? TurfSurfacePreset.DRY_GRASS),
        ball.pos.x - sx * 0.25,
        0.06,
        ball.pos.z - sz * 0.25,
        sx * (3.2 + clampedPower * 2.4),
        1.85 + clampedPower * 0.85,
        sz * (3.2 + clampedPower * 2.4),
        0.72 + clampedPower * 0.35
      );
    }
    pushKineticPitchEventZeroGC(
      realRt,
      KineticPitchVfxKind.SHOCK_RING,
      ball.pos.x,
      ball.pos.z,
      actor.facing,
      0.95 + clampedPower * 0.35,
      0.32,
      0xfef08a
    );
    pushKineticPitchEventZeroGC(
      realRt,
      KineticPitchVfxKind.SKID_DECAL,
      actor.pos.x - sz * 0.2,
      actor.pos.z + sx * 0.2,
      actor.facing,
      0.52,
      1.45,
      0x3a2b1b
    );
  }
}

const PENDING_KICK_ACTIONS: readonly ActionType[] = [
  ActionType.LOW_PASS,
  ActionType.LOB_PASS,
  ActionType.THROUGH_BALL,
  ActionType.SHOOT,
  ActionType.FINESSE_SHOT,
];

function encodePendingKickAction(action: ActionType): number {
  if (action === ActionType.LOB_PASS) return 1;
  if (action === ActionType.THROUGH_BALL) return 2;
  if (action === ActionType.SHOOT) return 3;
  if (action === ActionType.FINESSE_SHOT) return 4;
  return 0;
}

/**
 * True when an airborne ball is in the player's belly/stomach/rib/chest torso zone
 * (0.52..1.16 * PLAYER_HEIGHT_SCALE) where a foot kick is physically unrealistic and must
 * be cushioned down onto the turf before kicking.
 */
export function isBallAirborneOnBellyOrChestZeroGC(
  state: MatchEngineState,
  actor: PlayerState
): boolean {
  if (state.activeRestart !== null || actor.role === PlayerRole.GK || actor.isHoldingBall) {
    return false;
  }
  const relBallY = state.ball.pos.y - actor.pos.y;
  if (relBallY <= 0.52 * PLAYER_HEIGHT_SCALE) {
    return (
      state.ball.ownerId === actor.id &&
      relBallY > 0.34 * PLAYER_HEIGHT_SCALE &&
      actor.trapTimer > 0.03 &&
      (actor.trapStyle === 'chest' || actor.trapStyle === 'thigh')
    );
  }
  if (relBallY >= 1.16 * PLAYER_HEIGHT_SCALE) {
    return false;
  }
  const distTorsoXZ = distXZ(actor.pos, state.ball.pos);
  return (
    distTorsoXZ < 0.50 * PLAYER_WIDTH_SCALE ||
    state.ball.ownerId === actor.id ||
    (actor.trapTimer > 0.03 && (actor.trapStyle === 'chest' || actor.trapStyle === 'thigh'))
  );
}

/**
 * Cushions a belly/chest-height ball cleanly outward-and-down in front of the player's feet
 * (never sticking to the body!) and queues the requested kick to release once the ball drops
 * into anatomical foot-strike height.
 */
export function cushionBellyOrChestBallAndQueueKickZeroGC(
  state: MatchEngineState,
  actor: PlayerState,
  action: ActionType,
  nx: number,
  nz: number,
  power01: number
): void {
  const { ball } = state;
  const realRt = getOrCreateRealismRuntime(state);
  const slot = getPlayerSlot(actor);
  const visBallR = BALL_RADIUS * BALL_VISUAL_SCALE;
  const minTorsoOutDist = 0.27 * PLAYER_WIDTH_SCALE + visBallR;

  const actorSpd = Math.hypot(actor.vel.x, actor.vel.z);
  const guideX = actorSpd > 0.35 ? actor.vel.x / actorSpd : Math.cos(actor.facing);
  const guideZ = actorSpd > 0.35 ? actor.vel.z / actorSpd : Math.sin(actor.facing);
  const rawDx = ball.pos.x - actor.pos.x;
  const rawDz = ball.pos.z - actor.pos.z;
  const rawDist = Math.hypot(rawDx, rawDz);
  const outX = rawDist > 0.06 ? (rawDx / rawDist) * 0.55 + guideX * 0.45 : guideX * 0.65 + nx * 0.35;
  const outZ = rawDist > 0.06 ? (rawDz / rawDist) * 0.55 + guideZ * 0.45 : guideZ * 0.65 + nz * 0.35;
  const outLen = Math.hypot(outX, outZ) || 1;
  const ux = outX / outLen;
  const uz = outZ / outLen;

  if (rawDist < minTorsoOutDist) {
    ball.pos.x = actor.pos.x + ux * minTorsoOutDist;
    ball.pos.z = actor.pos.z + uz * minTorsoOutDist;
  }
  ball.vel.x = actor.vel.x * 0.80 + ux * 0.88;
  ball.vel.z = actor.vel.z * 0.80 + uz * 0.88;
  ball.vel.y = Math.min(ball.vel.y, -1.85);
  ball.ownerId = actor.id;
  ball.lastTouchPlayerId = actor.id;
  ball.lastTouchTeam = actor.team;

  const relY = ball.pos.y - actor.pos.y;
  actor.trapStyle = relY > 0.74 * PLAYER_HEIGHT_SCALE ? 'chest' : 'thigh';
  actor.trapTimer = Math.max(actor.trapTimer, 0.12);
  if (
    actor.animAction !== PlayerAnimAction.TRAP ||
    actor.animTimer <= 0.05
  ) {
    triggerPlayerAnim(actor, PlayerAnimAction.TRAP, 0.32);
  }

  const dropSettleDur = clamp((relY - 0.44 * PLAYER_HEIGHT_SCALE) / 3.4, 0.08, 0.24);
  realRt.pendingKickActive[slot] = 1;
  realRt.pendingKickTimer[slot] = Math.max(realRt.pendingKickTimer[slot], dropSettleDur);
  realRt.pendingKickAction[slot] = encodePendingKickAction(action);
  realRt.pendingKickDirXZ[slot * 2] = nx;
  realRt.pendingKickDirXZ[slot * 2 + 1] = nz;
  realRt.pendingKickPower[slot] = clamp(power01, 0.14, 1.0);
  realRt.pelvisWhipLeadYaw[slot] = Math.atan2(nz, nx);
  realRt.pelvisWhipTimer[slot] = 0;
}

/**
 * Queues a smooth biomechanical hip/torso body-turn pivot (0.09..0.18s) whenever a live ball carrier
 * initiates a pass or shot > 52.7 deg (0.92 rad) off their current pelvis heading, AND enforces
 * realistic belly/chest cushion drops so players never foot-kick balls hovering on their torso!
 */
export function queueOrPerformBallActionWithTurnZeroGC(
  state: MatchEngineState,
  actor: PlayerState,
  action: ActionType,
  aimX: number,
  aimZ: number,
  power01 = 0.55
): boolean {
  const realRt = getOrCreateRealismRuntime(state);
  const slot = getPlayerSlot(actor);

  // Set-piece restarts execute immediately with full kick animation
  if (state.activeRestart !== null) {
    realRt.pendingKickActive[slot] = 0;
    realRt.pendingKickTimer[slot] = 0;
    performBallAction(state, actor, action, aimX, aimZ, power01);
    return true;
  }

  const hasAim = Math.hypot(aimX, aimZ) > 0.15;
  const dirX = hasAim ? aimX : Math.cos(actor.facing);
  const dirZ = hasAim ? aimZ : Math.sin(actor.facing);
  const dirLen = Math.hypot(dirX, dirZ) || 1;
  const nx = dirX / dirLen;
  const nz = dirZ / dirLen;

  // Head-level aerial balls route cleanly to jumping headers; belly/chest balls cushion down first!
  if (actor.role !== PlayerRole.GK && !actor.isHoldingBall) {
    const relBallY = state.ball.pos.y - actor.pos.y;
    const distTorsoXZ = distXZ(actor.pos, state.ball.pos);
    const isShotAct = action === ActionType.SHOOT || action === ActionType.FINESSE_SHOT;
    const canAcrobaticHighVolley =
      isShotAct &&
      state.ball.ownerId !== actor.id &&
      relBallY <= 1.32 * PLAYER_HEIGHT_SCALE &&
      distTorsoXZ >= 0.44 * PLAYER_WIDTH_SCALE;
    if (relBallY >= 1.16 * PLAYER_HEIGHT_SCALE && !canAcrobaticHighVolley) {
      realRt.pendingKickActive[slot] = 0;
      realRt.pendingKickTimer[slot] = 0;
      const attackDir = getAttackDir(actor.team);
      const hdrMode: 'shot' | 'pass' | 'clear' = isShotAct
        ? 'shot'
        : action === ActionType.LOB_PASS && actor.pos.x * attackDir < -20.0
          ? 'clear'
          : 'pass';
      performHeaderAction(state, actor, hdrMode, nx, nz, power01);
      return true;
    }
    if (isBallAirborneOnBellyOrChestZeroGC(state, actor)) {
      cushionBellyOrChestBallAndQueueKickZeroGC(state, actor, action, nx, nz, power01);
      return false;
    }
  }

  // Loose-ball first-time strikes at valid foot/volley height execute immediately with full volley/strike animation
  if (state.ball.ownerId !== actor.id) {
    realRt.pendingKickActive[slot] = 0;
    realRt.pendingKickTimer[slot] = 0;
    performBallAction(state, actor, action, nx, nz, power01);
    return true;
  }

  const aimYaw = Math.atan2(nz, nx);
  const signedDiff = wrapAngle(aimYaw - actor.pelvisYaw);
  const absDiff = Math.abs(signedDiff);
  const isBallOnBellyOrChest = isBallAirborneOnBellyOrChestZeroGC(state, actor);

  // Turn Upgrade #6 — Natural open-hip instep/inside-foot arc (<= 95 deg open-hip wrap, short <=0.45-power
  // backheel flicks behind carrier, and <= 93 deg swivel snap-shot for SHOOT/FINESSE_SHOT; driven medium/long
  // backward passes >0.45 power queue a realistic biomechanical hip-turn pivot first!)
  const actorSpeed = Math.hypot(actor.vel.x, actor.vel.z);
  const isShotAction = action === ActionType.SHOOT || action === ActionType.FINESSE_SHOT;
  const isShortBackheelEligible = action === ActionType.LOW_PASS && power01 <= 0.45;
  const isDirectPassAction = action === ActionType.LOW_PASS || action === ActionType.THROUGH_BALL;
  const directArcMax = isShortBackheelEligible
    ? Math.PI + 0.05
    : isDirectPassAction
      ? 1.66
      : action === ActionType.LOB_PASS
        ? 1.72
        : isShotAction
          ? 1.62
          : actorSpeed < 0.65
            ? 1.48
            : 1.26;
  const visBallRQueue = BALL_RADIUS * BALL_VISUAL_SCALE;
  const carrierBallDistXZ = distXZ(actor.pos, state.ball.pos);
  const minFootToBallXZ = Math.min(
    distXZ(actor.leftFootWorldPos, state.ball.pos),
    distXZ(actor.rightFootWorldPos, state.ball.pos)
  );
  const maxDirectStrikeReach = 0.56 * PLAYER_WIDTH_SCALE + visBallRQueue;
  const isBallAheadOfBootReach =
    carrierBallDistXZ > maxDirectStrikeReach &&
    minFootToBallXZ > visBallRQueue + 0.22 * PLAYER_WIDTH_SCALE;

  if (absDiff <= directArcMax && !isBallOnBellyOrChest && !isBallAheadOfBootReach) {
    realRt.pendingKickActive[slot] = 0;
    realRt.pendingKickTimer[slot] = 0;
    performBallAction(state, actor, action, nx, nz, power01);
    return true;
  }

  // Closing-stride approach (when knock-on ball is ahead of boot reach) OR smooth hip-turn / belly-chest drop settle
  const closeGap = Math.max(0, carrierBallDistXZ - maxDirectStrikeReach);
  const closeDur = isBallAheadOfBootReach
    ? clamp(closeGap / Math.max(3.6, actorSpeed + 1.4), 0.045, 0.16)
    : 0;
  const turnDur =
    absDiff > directArcMax
      ? isShotAction
        ? 0.075 + ((absDiff - directArcMax) / Math.max(0.35, Math.PI - directArcMax)) * 0.085
        : 0.095 + ((absDiff - directArcMax) / Math.max(0.35, Math.PI - directArcMax)) * 0.165
      : 0;
  const pivotDur = clamp(
    Math.max(isBallOnBellyOrChest ? Math.max(actor.trapTimer, 0.10) : 0, closeDur, turnDur),
    0.045,
    isShotAction ? 0.20 : 0.28
  );
  realRt.pendingKickActive[slot] = 1;
  realRt.pendingKickTimer[slot] = pivotDur;
  realRt.pendingKickAction[slot] = encodePendingKickAction(action);
  realRt.pendingKickDirXZ[slot * 2] = nx;
  realRt.pendingKickDirXZ[slot * 2 + 1] = nz;
  realRt.pendingKickPower[slot] = clamp(power01, 0.14, 1.0);
  realRt.pelvisWhipLeadYaw[slot] = aimYaw;
  realRt.pelvisWhipTimer[slot] = 0;

  if (!isBallAheadOfBootReach) {
    actor.isSprinting = false;
    actor.plantTimer = Math.max(actor.plantTimer, pivotDur * 0.65);
    const pivotRetain = isShotAction ? 0.92 : 0.88;
    actor.vel.x *= pivotRetain;
    actor.vel.z *= pivotRetain;
  }
  return false;
}

/**
 * Advances an active carrier closing-stride or body-turn pivot using biomechanical torque
 * and releases the queued pass/shot cleanly once the boot closes within physical strike reach
 * and hips align within ~29 deg (0.52 rad) while ball settles below belly/chest height.
 */
export function stepPendingBallActionPivotZeroGC(
  state: MatchEngineState,
  actor: PlayerState,
  dt: number
): boolean {
  const realRt = getOrCreateRealismRuntime(state);
  const slot = getPlayerSlot(actor);
  if (realRt.pendingKickActive[slot] === 0) return false;

  if (state.ball.ownerId !== actor.id || isPlayerSentOff(state, actor.id)) {
    realRt.pendingKickActive[slot] = 0;
    realRt.pendingKickTimer[slot] = 0;
    return false;
  }

  const nx = realRt.pendingKickDirXZ[slot * 2];
  const nz = realRt.pendingKickDirXZ[slot * 2 + 1];
  const aimYaw = Math.atan2(nz, nx);

  const visBallRPend = BALL_RADIUS * BALL_VISUAL_SCALE;
  const toBallX = state.ball.pos.x - actor.pos.x;
  const toBallZ = state.ball.pos.z - actor.pos.z;
  const toBallDist = Math.hypot(toBallX, toBallZ);
  const minFootDist = Math.min(
    distXZ(actor.leftFootWorldPos, state.ball.pos),
    distXZ(actor.rightFootWorldPos, state.ball.pos)
  );
  const maxStrikeReach = 0.68 * PLAYER_WIDTH_SCALE + visBallRPend;
  const stillClosingToBall =
    toBallDist > maxStrikeReach && minFootDist > visBallRPend + 0.26 * PLAYER_WIDTH_SCALE;

  realRt.pendingKickTimer[slot] = Math.max(0, realRt.pendingKickTimer[slot] - dt);
  if (stillClosingToBall && toBallDist > 1e-3) {
    // Carrier actively strides onto the knocked-ahead ball so their striking boot touches it cleanly!
    const closeSpd = Math.max(Math.hypot(actor.vel.x, actor.vel.z), 4.6);
    const uBx = toBallX / toBallDist;
    const uBz = toBallZ / toBallDist;
    const blendClose = 1 - Math.exp(-16.0 * dt);
    actor.vel.x += (uBx * closeSpd - actor.vel.x) * blendClose;
    actor.vel.z += (uBz * closeSpd - actor.vel.z) * blendClose;
    const approachYaw = Math.atan2(uBz, uBx);
    stepPelvisHeadingTorque(actor, approachYaw, closeSpd, dt, true);
  } else {
    actor.isSprinting = false;
    const brakeDecay = Math.exp(-2.2 * dt);
    actor.vel.x *= brakeDecay;
    actor.vel.z *= brakeDecay;
    const spd = Math.hypot(actor.vel.x, actor.vel.z);
    stepPelvisHeadingTorque(actor, aimYaw, Math.max(0.35, spd * 0.20), dt, true);
  }

  const ballStillOnBellyOrChest = isBallAirborneOnBellyOrChestZeroGC(state, actor);
  if (ballStillOnBellyOrChest) {
    // Keep actively guiding the ball downward off the torso while waiting to strike!
    if (state.ball.vel.y > -1.35) {
      state.ball.vel.y = Math.min(state.ball.vel.y, -1.55);
    }
    const minOut = 0.26 * PLAYER_WIDTH_SCALE + visBallRPend;
    if (toBallDist < minOut) {
      const ox = toBallDist > 1e-4 ? toBallX / toBallDist : Math.cos(actor.facing);
      const oz = toBallDist > 1e-4 ? toBallZ / toBallDist : Math.sin(actor.facing);
      state.ball.pos.x = actor.pos.x + ox * minOut;
      state.ball.pos.z = actor.pos.z + oz * minOut;
    }
  }

  if (
    !ballStillOnBellyOrChest &&
    (!stillClosingToBall || realRt.pendingKickTimer[slot] <= 0) &&
    (realRt.pendingKickTimer[slot] <= 0 || Math.abs(wrapAngle(aimYaw - actor.pelvisYaw)) <= 0.50)
  ) {
    const actIdx = clamp(realRt.pendingKickAction[slot], 0, PENDING_KICK_ACTIONS.length - 1);
    const act = PENDING_KICK_ACTIONS[actIdx];
    const pwr = realRt.pendingKickPower[slot];
    realRt.pendingKickActive[slot] = 0;
    realRt.pendingKickTimer[slot] = 0;
    actor.pelvisYawVel = 0;
    actor.turnRate = 0;
    actor.facing = actor.pelvisYaw;
    performBallAction(state, actor, act, nx, nz, pwr);
  }
  return true;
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

  // Smart tackle assist: if sliding within 4.2m and facing/angling toward the ball, snap-blend toward ball lead (never snap 180 deg backward!)
  if (distToBall > 0.15 && distToBall < 4.2) {
    const leadBallX = ball.pos.x + ball.vel.x * 0.14 - actor.pos.x;
    const leadBallZ = ball.pos.z + ball.vel.z * 0.14 - actor.pos.z;
    const lbLen = Math.hypot(leadBallX, leadBallZ) || 1;
    const toLeadX = leadBallX / lbLen;
    const toLeadZ = leadBallZ / lbLen;
    const alignDot = dirX * toLeadX + dirZ * toLeadZ;
    const facingLeadDot = Math.cos(actor.pelvisYaw) * toLeadX + Math.sin(actor.pelvisYaw) * toLeadZ;
    if ((!hasInputAim && facingLeadDot > -0.25) || (hasInputAim && alignDot > 0.18)) {
      const bx = dirX * 0.22 + toLeadX * 0.78;
      const bz = dirZ * 0.22 + toLeadZ * 0.78;
      const bl = Math.hypot(bx, bz) || 1;
      dirX = bx / bl;
      dirZ = bz / bl;
    }
  }

  const liveSlide = readLiveSkillsZeroGC(actor);
  const currentSpd = Math.hypot(actor.vel.x, actor.vel.z);
  const slideInitialSpd = clamp(
    (currentSpd * 1.14 + 4.35) * Math.sqrt(liveSlide.slideReachMult),
    6.8,
    10.4
  );

  actor.slideDirX = dirX;
  actor.slideDirZ = dirZ;
  actor.vel.x = dirX * slideInitialSpd;
  actor.vel.z = dirZ * slideInitialSpd;
  // Strictly align pelvisYaw and facing to exact slide trajectory so 100% of slide tackles go FEET-FIRST (never head-first backwards!)
  const slideAimYaw = Math.atan2(dirZ, dirX);
  actor.pelvisYaw = slideAimYaw;
  actor.facing = slideAimYaw;
  actor.pelvisYawVel = 0;
  actor.turnRate = 0;
  actor.torsoYaw = 0;
  actor.slideTimer = 0.68 / Math.min(1.22, Math.sqrt(liveSlide.slideRecoveryMult));
  actor.plantTimer = 0.78 / liveSlide.slideRecoveryMult; // Surgical Guillotine faster knee-spring pop-up
  actor.tackleCooldown = 1.12 / liveSlide.slideRecoveryMult;
  actor.isSprinting = false;
  actor.callForBallTimer = 0;

  triggerPlayerAnim(actor, PlayerAnimAction.SLIDE_TACKLE, Math.max(0.72, actor.slideTimer + 0.04));
  const slideReach = 0.94 * PLAYER_WIDTH_SCALE * clamp(liveSlide.slideReachMult, 0.94, 1.12);
  seedPlayerBootPosZeroGC(state, actor, actor.pos.x + dirX * slideReach, actor.pos.z + dirZ * slideReach);
  state.sounds.slideTurf = true;
  state.slideSprayEvent = { x: actor.pos.x, z: actor.pos.z, active: true };
}

/**
 * Evaluates active ground-slide leg sweep every frame while `slider.slideTimer > 0.16`:
 * Checks extended sweeping boot capsule in front of slider, respecting body-shielding rules,
 * and triggers micro shock-shake strictly when the slide takes the ball or makes the opponent fall!
 */
export function evaluateActiveSlideSweep(
  state: MatchEngineState,
  slider: PlayerState
): void {
  if (slider.slideTimer <= 0.16 || state.ball.stealImmunityTimer > 0) return;
  if (isPlayerSentOff(state, slider.id)) return;
  const { ball, players, stats, sounds } = state;

  const owner = ball.ownerId ? players.find((o) => o.id === ball.ownerId) || null : null;
  if (owner && (owner.team === slider.team || owner.isHoldingBall)) return;

  const liveSlider = readLiveSkillsZeroGC(slider);
  const guillotineRank = getGiftedSkillRankZeroGC(liveSlider, GiftedSkillId.SURGICAL_GUILLOTINE);
  // Extended tackling boot sweeps along the real physical sliding leg length (~0.94m ahead of pelvis)
  const slideBootReach = 0.94 * PLAYER_WIDTH_SCALE * clamp(liveSlider.slideReachMult, 0.94, 1.12);
  const bootX = slider.pos.x + slider.slideDirX * slideBootReach;
  const bootZ = slider.pos.z + slider.slideDirZ * slideBootReach;
  const rt = getOrCreateCollisionRuntime(state);
  const slot = (slider.team === TeamSide.HOME ? 0 : 11) + slider.index;
  const prevBootX = rt.prevBootX[slot] || bootX;
  const prevBootZ = rt.prevBootZ[slot] || bootZ;

  // Exact 2D distance from ball center to the physical sliding leg segment [pelvis -> extended cleat tip]
  const segX = bootX - slider.pos.x;
  const segZ = bootZ - slider.pos.z;
  const segLenSq = segX * segX + segZ * segZ || 1e-6;
  const segU = clamp(
    ((ball.pos.x - slider.pos.x) * segX + (ball.pos.z - slider.pos.z) * segZ) / segLenSq,
    0,
    1
  );
  const closestLegX = slider.pos.x + segX * segU;
  const closestLegZ = slider.pos.z + segZ * segU;
  const distToSlideLeg = Math.hypot(ball.pos.x - closestLegX, ball.pos.z - closestLegZ);

  let distBoot = Math.hypot(ball.pos.x - bootX, ball.pos.z - bootZ);
  const distBody = distXZ(slider.pos, ball.pos);

  if (owner) {
    evaluateSweptTackleOrderZeroGC(slider, owner, ball, prevBootX, prevBootZ, bootX, bootZ, _tackleOrderScratch);
    rt.prevBootX[slot] = bootX;
    rt.prevBootZ[slot] = bootZ;
    distBoot = Math.min(distBoot, _tackleOrderScratch.minDistBall);
    if (!areLiveFoulsArchived(state)) {
      const distBootToCarrier = Math.min(
        Math.hypot(owner.pos.x - bootX, owner.pos.z - bootZ),
        _tackleOrderScratch.minDistCarrier
      );
      const distBodyToCarrier = distXZ(slider.pos, owner.pos);
      const evalRes = evaluateTackleContact(
        state,
        slider,
        owner,
        true,
        Math.min(distBoot, distToSlideLeg),
        distBootToCarrier,
        distBody,
        distBodyToCarrier,
        0.9 - slider.slideTimer
      );

      if (evalRes.isFoul) {
        owner.stumbleTimer = 0.72;
        owner.jostleImpulse = 0.94;
        injectCoMPerturbation(owner, slider.slideDirX * 0.56, slider.slideDirZ * 0.56);
        slider.vel.x *= 0.35;
        slider.vel.z *= 0.35;
        slider.slideTimer = Math.min(slider.slideTimer, 0.15);
        state.cameraTrauma = Math.max(state.cameraTrauma, 0.105);
        sounds.bodyThud = true;
        return;
      }
    }
  } else {
    _tackleOrderScratch.hitBall = false;
    rt.prevBootX[slot] = bootX;
    rt.prevBootZ[slot] = bootZ;
  }

  // Strict physical cleat/shin-to-ball contact radius (never win the ball from >~0.35m outside the sliding boot/leg!)
  const physicalLegContactRadius = BALL_RADIUS + 0.22 * PLAYER_WIDTH_SCALE;
  const physicalBodyContactRadius = PLAYER_RADIUS + BALL_RADIUS + 0.08;
  if (
    (distToSlideLeg <= physicalLegContactRadius ||
      _tackleOrderScratch.hitBall ||
      distBody <= physicalBodyContactRadius) &&
    ball.pos.y <= 0.62 * PLAYER_HEIGHT_SCALE
  ) {
    // Check if carrier physically shielded the ball with their back & stronger body mass!
    const ownerLiveSlide = owner ? readLiveSkillsZeroGC(owner) : null;
    const ownerSlidePow =
      owner && ownerLiveSlide
        ? computePhysicalCombatPower(
            ownerLiveSlide.effStrengthScalar,
            owner.massKg,
            owner.balance,
            ownerLiveSlide.effBalanceNorm,
            owner.matchStamina
          ) * ownerLiveSlide.shieldKeepOutMult
        : 0;
    const sliderPow = computePhysicalCombatPower(
      liveSlider.effStrengthScalar,
      slider.massKg,
      slider.balance,
      liveSlider.effBalanceNorm,
      slider.matchStamina
    );

    if (
      owner &&
      isBallProtectedByBodyShield(owner, slider, ball.pos) &&
      ownerSlidePow >= sliderPow * 0.84
    ) {
      const shieldResist = clamp(ownerSlidePow / Math.max(0.45, sliderPow), 0.85, 1.55);
      owner.jostleImpulse = Math.max(owner.jostleImpulse, clamp(0.76 / shieldResist, 0.36, 0.72));
      owner.stumbleTimer = Math.max(owner.stumbleTimer, clamp(0.32 / shieldResist, 0.14, 0.34));
      injectCoMPerturbation(owner, (slider.slideDirX * 0.32) / shieldResist, (slider.slideDirZ * 0.32) / shieldResist);
      slider.vel.x *= clamp(0.50 / shieldResist, 0.25, 0.52);
      slider.vel.z *= clamp(0.50 / shieldResist, 0.25, 0.52);
      state.cameraTrauma = Math.max(state.cameraTrauma, 0.075);
      sounds.bodyThud = true;
      return;
    }

    if (owner) {
      const overpowerRatio = clamp(sliderPow / Math.max(0.45, ownerSlidePow), 0.72, 1.45);
      owner.tackleCooldown = 0.9;
      owner.stumbleTimer = clamp(0.56 * overpowerRatio, 0.42, 0.74);
      owner.jostleImpulse = clamp(0.84 * overpowerRatio, 0.68, 0.98);
      owner.shielding = 0;
      injectCoMPerturbation(owner, slider.slideDirX * 0.52 * overpowerRatio, slider.slideDirZ * 0.52 * overpowerRatio);
      sounds.bodyThud = true;
    }

    if (guillotineRank >= 4) {
      // Surgical Guillotine Platinum — Vacuum Scythe: clamps ball cleanly under control & springs upright in one fluid motion
      ball.ownerId = slider.id;
      ball.lastTouchTeam = slider.team;
      ball.lastTouchPlayerId = slider.id;
      ball.stealImmunityTimer = 0.36;
      ball.targetReceiverId = null;
      ball.vel.x = slider.slideDirX * 2.2;
      ball.vel.y = 0;
      ball.vel.z = slider.slideDirZ * 2.2;
      slider.slideTimer = Math.min(slider.slideTimer, 0.14);
      slider.plantTimer = 0.08;
      slider.tackleCooldown = 0.36;
      if (slider.team === TeamSide.HOME) {
        state.controlledPlayerId = slider.id;
      }
    } else {
      // Poke / hook ball decisively along slide sweep vector + micro shock-shake!
      ball.ownerId = null;
      ball.lastTouchTeam = slider.team;
      ball.lastTouchPlayerId = slider.id;
      ball.stealImmunityTimer = 0.3;
      ball.targetReceiverId = null;
      ball.vel.x = slider.slideDirX * 7.2 + slider.vel.x * 0.35;
      ball.vel.y = 0.55;
      ball.vel.z = slider.slideDirZ * 7.2 + slider.vel.z * 0.35;
    }
    ball.impactDeform = 0.58;
    state.cameraTrauma = Math.max(state.cameraTrauma, 0.105);
    onRefereeBallTouch(state, slider, 'CONTROLLED_PLAY');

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
  if (
    actor.tackleCooldown > 0 ||
    actor.slideTimer > 0 ||
    actor.role === PlayerRole.GK ||
    isPlayerSentOff(state, actor.id)
  ) {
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

  if (distToBall > 0.1 && distToBall < 2.38) {
    lungeX = (ball.pos.x - actor.pos.x) / distToBall;
    lungeZ = (ball.pos.z - actor.pos.z) / distToBall;
  }

  const lungeAimYaw = Math.atan2(lungeZ, lungeX);
  const lungeDiff = wrapAngle(lungeAimYaw - actor.pelvisYaw);
  actor.pelvisYaw = wrapAngle(actor.pelvisYaw + clamp(lungeDiff, -0.58, 0.58));
  actor.facing = wrapAngle(actor.pelvisYaw + clamp(wrapAngle(lungeAimYaw - actor.pelvisYaw), -0.45, 0.45));
  const liveTackler = readLiveSkillsZeroGC(actor);
  const lungeDriveSpd = clamp(
    2.85 + liveTackler.effStrengthScalar * 0.55 + clamp(actor.balance, 0.3, 1.0) * 0.38,
    2.95,
    3.85
  );
  // Preserve sprinting tackler's momentum in stride instead of braking them!
  const curAlong = actor.vel.x * lungeX + actor.vel.z * lungeZ;
  const tangVx = actor.vel.x - lungeX * curAlong;
  const tangVz = actor.vel.z - lungeZ * curAlong;
  const nextAlong = Math.max(curAlong * 0.90, lungeDriveSpd + Math.max(0, curAlong) * 0.22);
  actor.vel.x = tangVx * 0.74 + lungeX * nextAlong;
  actor.vel.z = tangVz * 0.74 + lungeZ * nextAlong;
  actor.kickTimer = 0.22;
  triggerPlayerAnim(actor, PlayerAnimAction.LIGHT_TACKLE, 0.42);
  seedPlayerBootPosZeroGC(state, actor, actor.pos.x, actor.pos.z);

  // Visually lock defender's reaching foot IK toward the real ball position during the standing lunge
  const widthReachRatio = Math.sqrt(PLAYER_WIDTH_SCALE / 0.98);
  const sprintLungeStride = clamp((Math.max(0, curAlong) - 2.0) * 0.058, 0, 0.38);
  const bootReachM =
    clamp(0.78 * ((actor.heightM || 1.82) / 1.82) * widthReachRatio, 0.74, 1.04) + sprintLungeStride;
  const lungeBootX = actor.pos.x + lungeX * bootReachM;
  const lungeBootZ = actor.pos.z + lungeZ * bootReachM;
  const lungeBootDistToBall = Math.hypot(ball.pos.x - lungeBootX, ball.pos.z - lungeBootZ);
  const liveFootDistToBall = Math.min(
    Math.hypot(ball.pos.x - actor.leftFootWorldPos.x, ball.pos.z - actor.leftFootWorldPos.z),
    Math.hypot(ball.pos.x - actor.rightFootWorldPos.x, ball.pos.z - actor.rightFootWorldPos.z)
  );
  const effectiveBootDistToBall = Math.min(lungeBootDistToBall, liveFootDistToBall);

  if (distToBall <= 1.92) {
    const tackleRt = getOrCreateRealismRuntime(state);
    setBootContactTargetZeroGC(
      tackleRt,
      actor,
      ball.pos.x - lungeX * (BALL_RADIUS * BALL_VISUAL_SCALE * 0.72),
      clamp(ball.pos.y, 0.03, 0.36),
      ball.pos.z - lungeZ * (BALL_RADIUS * BALL_VISUAL_SCALE * 0.72),
      0.96
    );
  }

  if (owner && owner.team !== actor.team && ball.stealImmunityTimer <= 0) {
    const bootX = lungeBootX;
    const bootZ = lungeBootZ;
    const rt = getOrCreateCollisionRuntime(state);
    const slot = (actor.team === TeamSide.HOME ? 0 : 11) + actor.index;
    evaluateSweptTackleOrderZeroGC(
      actor,
      owner,
      ball,
      rt.prevBootX[slot] || actor.pos.x,
      rt.prevBootZ[slot] || actor.pos.z,
      bootX,
      bootZ,
      _tackleOrderScratch
    );
    rt.prevBootX[slot] = bootX;
    rt.prevBootZ[slot] = bootZ;

    if (!areLiveFoulsArchived(state)) {
      const evalRes = evaluateTackleContact(
        state,
        actor,
        owner,
        false,
        Math.min(Math.hypot(ball.pos.x - bootX, ball.pos.z - bootZ), _tackleOrderScratch.minDistBall),
        Math.min(Math.hypot(owner.pos.x - bootX, owner.pos.z - bootZ), _tackleOrderScratch.minDistCarrier),
        distToBall,
        distXZ(actor.pos, owner.pos),
        0.18
      );
      if (evalRes.isFoul) {
        owner.stumbleTimer = 0.46;
        owner.jostleImpulse = 0.74;
        injectCoMPerturbation(owner, lungeX * 0.38, lungeZ * 0.38);
        actor.tackleCooldown = 0.54;
        sounds.bodyThud = true;
        return false;
      }
    }
  }

  // Realistic anatomical leg-reach check (+ dynamic forward sprint stride lunge) scaled by stature, balance & standing poke skill
  const statureReachScale = clamp((actor.heightM || 1.82) / 1.82, 0.93, 1.08);
  const balanceReachFactor = 0.96 + clamp(actor.balance, 0.35, 1.0) * 0.07;
  const standingReach =
    clamp(
      1.16 * widthReachRatio * statureReachScale * balanceReachFactor * Math.min(1.08, liveTackler.standingPokePriority),
      1.08,
      1.46
    ) + sprintLungeStride * 0.80;
  const bootContactLimit = BALL_RADIUS * BALL_VISUAL_SCALE + 0.27 * PLAYER_WIDTH_SCALE;
  if (
    distToBall <= standingReach &&
    effectiveBootDistToBall <= bootContactLimit &&
    ball.pos.y <= 0.96 * PLAYER_HEIGHT_SCALE &&
    ball.stealImmunityTimer <= 0 &&
    (!owner || owner.team !== actor.team)
  ) {
    // Respect physical ball shielding & Strength Factor glancing-tackle absorption (sprinting carriers cannot full-shield!)
    const ownerLive = owner ? readLiveSkillsZeroGC(owner) : null;
    const ownerCombatPow =
      owner && ownerLive
        ? computePhysicalCombatPower(
            ownerLive.effStrengthScalar,
            owner.massKg,
            owner.balance,
            ownerLive.effBalanceNorm,
            owner.matchStamina
          )
        : 0;
    const actorCombatPow = computePhysicalCombatPower(
      liveTackler.effStrengthScalar,
      actor.massKg,
      actor.balance,
      liveTackler.effBalanceNorm,
      actor.matchStamina
    );
    const ownerShieldPow = ownerLive ? ownerCombatPow * ownerLive.shieldKeepOutMult : 0;
    const actorPokePow = actorCombatPow * liveTackler.standingPokePriority;

    const blockedByShield =
      owner !== null &&
      !owner.isSprinting &&
      isBallProtectedByBodyShield(owner, actor, ball.pos) &&
      ownerShieldPow > actorPokePow * 1.14;

    // Powerhouse carrier only shrugs off glancing outer-reach standing pokes from significantly weaker tacklers
    const shruggedGlancingPoke =
      owner !== null &&
      distToBall > standingReach * 0.64 &&
      owner.balance > 0.74 &&
      ownerCombatPow > actorPokePow * 1.31;

    if (owner && (blockedByShield || shruggedGlancingPoke)) {
      const strRatio = clamp(ownerCombatPow / Math.max(0.45, actorCombatPow), 0.9, 1.65);
      owner.jostleImpulse = Math.max(owner.jostleImpulse, clamp(0.46 / strRatio, 0.22, 0.52));
      actor.jostleImpulse = Math.max(actor.jostleImpulse, clamp(0.40 * strRatio, 0.34, 0.72));
      actor.vel.x -= lungeX * clamp(0.85 * strRatio, 0.65, 1.55);
      actor.vel.z -= lungeZ * clamp(0.85 * strRatio, 0.65, 1.55);
      actor.balance = Math.max(0.48, actor.balance - 0.05 * strRatio);
      injectCoMPerturbation(owner, (lungeX * 0.26) / strRatio, (lungeZ * 0.26) / strRatio);
      injectCoMPerturbation(actor, -lungeX * 0.18 * strRatio, -lungeZ * 0.18 * strRatio);
      actor.tackleCooldown = 0.26;
      sounds.bodyThud = true;
      return false;
    }

    if (owner) {
      const stripRatio = clamp(actorCombatPow / Math.max(0.45, ownerCombatPow), 0.75, 1.45);
      owner.tackleCooldown = 0.78;
      owner.stumbleTimer = clamp(0.36 * stripRatio, 0.28, 0.54);
      owner.jostleImpulse = clamp(0.60 * stripRatio, 0.46, 0.86);
      owner.shielding = 0;
      injectCoMPerturbation(owner, lungeX * 0.38 * stripRatio, lungeZ * 0.38 * stripRatio);
    }

    ball.ownerId = actor.id;
    ball.lastTouchTeam = actor.team;
    ball.lastTouchPlayerId = actor.id;
    ball.stealImmunityTimer = 0.36;
    ball.targetReceiverId = null;
    actor.tackleCooldown = 0.25;
    onRefereeBallTouch(state, actor, 'CONTROLLED_PLAY');

    if (actor.team === TeamSide.HOME) {
      stats.homeTackles++;
      state.controlledPlayerId = actor.id;
    } else {
      stats.awayTackles++;
    }
    sounds.kickLight = true;
    return true;
  }

  actor.tackleCooldown = 0.30;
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

  const restartTypeForOffside =
    state.activeRestart && state.activeRestart.takerId === gk.id
      ? state.activeRestart.type
      : null;
  recordPassOffsideSnapshot(state, gk, restartTypeForOffside);
  if (state.activeRestart) {
    state.activeRestart = null;
  }

  gk.isHoldingBall = false;
  gk.gkHoldTimer = 0;
  ball.ownerId = null;
  ball.inGoalNet = null;
  ball.lastTouchTeam = gk.team;
  ball.lastTouchPlayerId = gk.id;
  ball.stealImmunityTimer = 0.3;
  const colRt = getOrCreateCollisionRuntime(state);
  colRt.selfHitGuardTimer = BALL_SELF_HIT_GUARD_SEC;
  colRt.lastTrackedOwnerId = null;
  colRt.lastTrackedTouchPlayerId = gk.id;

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

    const throwReach = 10 + pClamped * 19;
    const tx = target
      ? target.pos.x + target.vel.x * 0.38
      : clamp(gk.pos.x + nx * throwReach, -PITCH_HALF_L + 4, PITCH_HALF_L - 4);
    const tz = target
      ? target.pos.z + target.vel.z * 0.38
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
    const hx = dx / dist;
    const hz = dz / dist;
    const throwSpd = clamp((Math.sqrt((dist + 4.5) / 0.21) + pClamped * 3.2) * BALL_SPEED_SCALE, 9.8 * BALL_SPEED_SCALE, 19.2 * BALL_SPEED_SCALE);

    ball.vel.x = hx * throwSpd;
    ball.vel.y = 0.92;
    ball.vel.z = hz * throwSpd;
    // Overarm bowling throw imparts smooth forward topspin so ball rolls smoothly out to fullback
    const rollSpin = 18.0;
    ball.spin = { x: hz * rollSpin, y: 0, z: -hx * rollSpin };
    ball.activePassType = ActionType.LOW_PASS;
    ball.passTarget = { x: tx, y: BALL_RADIUS, z: tz };
    ball.passLineTimer = 0.85;

    const throwYaw = Math.atan2(dz, dx);
    gk.pelvisYaw = wrapAngle(gk.pelvisYaw + clamp(wrapAngle(throwYaw - gk.pelvisYaw), -0.55, 0.55));
    gk.facing = gk.pelvisYaw;
    gk.pelvisYawVel = 0;
    triggerPlayerAnim(gk, PlayerAnimAction.GK_THROW, 0.54 * HIT_CONTROL_EFFORT_SCALE);
    sounds.kickLight = true;
  } else {
    const liveGkDist = readLiveSkillsZeroGC(gk);
    const target = findBestPassTarget(gk, players, nx, nz, true, pClamped);
    const puntReach = (24 + pClamped * 30) * liveGkDist.gkSideVolleyRangeMult;
    const tx = target
      ? clamp(target.pos.x + target.vel.x * 0.65, -PITCH_HALF_L + 3, PITCH_HALF_L - 3)
      : clamp(gk.pos.x + attackDir * puntReach, -PITCH_HALF_L + 4, PITCH_HALF_L - 4);
    const tz = target
      ? clamp(target.pos.z + target.vel.z * 0.65, -PITCH_HALF_W + 3, PITCH_HALF_W - 3)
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
    const hx = dx / dist;
    const hz = dz / dist;

    const isSideVolley = liveGkDist.gkSideVolleyRangeMult > 1.1;
    const flightTime = clamp(
      (isSideVolley ? 0.96 : 1.18) + dist * (isSideVolley ? 0.013 : 0.015),
      1.05,
      1.82
    ) / BALL_SPEED_SCALE;
    const kDrag = 0.021;
    const horizSpeed = clamp(
      (Math.exp(kDrag * dist) - 1.0) / (kDrag * flightTime),
      11.5 * BALL_SPEED_SCALE,
      32.0 * liveGkDist.gkSideVolleyRangeMult * BALL_SPEED_SCALE
    );
    const vertSpeed = Math.min(
      clamp(0.5 * (BALL_GRAVITY - 1.0) * flightTime, isSideVolley ? 5.2 : 6.2, 10.2),
      horizSpeed * 0.52
    );
    const puntBackspin = 24.0;

    ball.vel.x = hx * horizSpeed;
    ball.vel.y = vertSpeed;
    ball.vel.z = hz * horizSpeed;
    ball.spin = { x: -hz * puntBackspin, y: 3.5, z: hx * puntBackspin };
    ball.impactDeform = 0.85;
    ball.activePassType = ActionType.LOB_PASS;
    ball.passTarget = { x: tx, y: BALL_RADIUS, z: tz };
    ball.passLineTimer = 1.3;

    const puntYaw = Math.atan2(dz, dx);
    gk.pelvisYaw = wrapAngle(gk.pelvisYaw + clamp(wrapAngle(puntYaw - gk.pelvisYaw), -0.55, 0.55));
    gk.facing = gk.pelvisYaw;
    gk.pelvisYawVel = 0;
    gk.kickTimer = 0.56 * HIT_CONTROL_EFFORT_SCALE;
    triggerPlayerAnim(gk, PlayerAnimAction.GK_PUNT, 0.58 * HIT_CONTROL_EFFORT_SCALE);
    sounds.kickHeavy = true;
  }

  if (gk.team === TeamSide.HOME) stats.homePasses++;
  else stats.awayPasses++;
}

/**
 * Authentic IFAB Law 15 Two-Handed Overhead Throw-In:
 * Releases the ball from behind and over the head with both feet planted on the touchline,
 * targeting an inbounds teammate (clamped safely away from the touchline so throw-ins never drift out).
 */
export function performOverheadThrowIn(
  state: MatchEngineState,
  thrower: PlayerState,
  aimX: number,
  aimZ: number,
  power01 = 0.52,
  explicitTarget: PlayerState | null = null
): void {
  const { ball, players, sounds, stats } = state;
  const sideSign = Math.sign(thrower.pos.z || 1);
  const inwardZSign = -sideSign;
  const attackDir = getAttackDir(thrower.team);
  const rawLen = Math.hypot(aimX, aimZ);
  let nx = rawLen > 0.12 ? aimX / rawLen : attackDir * 0.65;
  let nz = rawLen > 0.12 ? aimZ / rawLen : inwardZSign * 0.76;
  // Enforce inward component away from the touchline so throw-ins never skim out of bounds
  if (nz * inwardZSign < 0.24) {
    nz = inwardZSign * 0.34;
    const nLen = Math.hypot(nx, nz) || 1;
    nx /= nLen;
    nz /= nLen;
  }
  const pClamped = clamp(power01, 0.22, 0.96);

  // IFAB Law 11: No offside offence if a player receives the ball directly from a throw-in
  recordPassOffsideSnapshot(state, thrower, RestartType.THROW_IN);
  if (state.activeRestart) {
    state.activeRestart = null;
  }

  thrower.isHoldingBall = false;
  thrower.gkHoldTimer = 0;
  thrower.vel.x = 0;
  thrower.vel.z = 0;
  ball.ownerId = null;
  ball.inGoalNet = null;
  ball.lastTouchTeam = thrower.team;
  ball.lastTouchPlayerId = thrower.id;
  ball.stealImmunityTimer = 0.32;

  const colRt = getOrCreateCollisionRuntime(state);
  colRt.selfHitGuardTimer = BALL_SELF_HIT_GUARD_SEC;
  colRt.lastTrackedOwnerId = null;
  colRt.lastTrackedTouchPlayerId = thrower.id;
  const throwRealRt = getOrCreateRealismRuntime(state);
  throwRealRt.restartDoubleTouchGuardSec = 1.05;
  throwRealRt.restartDoubleTouchPlayerId = thrower.id;

  let target = explicitTarget || findBestPassTarget(thrower, players, nx, nz, false, pClamped);
  if (!target || Math.abs(target.pos.z) > PITCH_HALF_W - 1.4) {
    let bestInward: PlayerState | null = null;
    let bestScore = -Infinity;
    for (let i = 0; i < players.length; i++) {
      const m = players[i];
      if (m.team !== thrower.team || m.id === thrower.id || m.role === PlayerRole.GK || isPlayerSentOff(state, m.id)) {
        continue;
      }
      const d = distXZ(thrower.pos, m.pos);
      if (d < 4.0 || d > 27.0) continue;
      const inwardMargin = PITCH_HALF_W - Math.abs(m.pos.z);
      if (inwardMargin < 2.2) continue;
      const align = ((m.pos.x - thrower.pos.x) * nx + (m.pos.z - thrower.pos.z) * nz) / Math.max(1, d);
      const sc = align * 4.5 + Math.min(8.0, inwardMargin) * 0.35 - Math.abs(d - 12.5) * 0.18;
      if (sc > bestScore) {
        bestScore = sc;
        bestInward = m;
      }
    }
    if (bestInward) target = bestInward;
  }

  const throwReach = 8.5 + pClamped * 15.5;
  const rawTx = target
    ? target.pos.x + target.vel.x * 0.34
    : thrower.pos.x + nx * throwReach;
  const rawTz = target
    ? target.pos.z + target.vel.z * 0.34
    : thrower.pos.z + nz * throwReach;
  const tx = clamp(rawTx, -PITCH_HALF_L + 3.2, PITCH_HALF_L - 3.2);
  const tz = clamp(rawTz, -PITCH_HALF_W + 3.0, PITCH_HALF_W - 3.0);

  if (target) {
    ball.targetReceiverId = target.id;
    if (thrower.team === TeamSide.HOME) {
      state.controlledPlayerId = target.id;
    }
  } else {
    ball.targetReceiverId = null;
  }

  const throwYaw = Math.atan2(tz - thrower.pos.z, tx - thrower.pos.x);
  thrower.pelvisYaw = throwYaw;
  thrower.facing = throwYaw;
  thrower.pelvisYawVel = 0;

  const heightRatio = (thrower.heightM || 1.80) / 1.80;
  ball.pos.x = thrower.pos.x + Math.cos(throwYaw) * (0.28 * PLAYER_WIDTH_SCALE);
  ball.pos.y = 1.84 * heightRatio * PLAYER_HEIGHT_SCALE;
  ball.pos.z = thrower.pos.z + Math.sin(throwYaw) * (0.28 * PLAYER_WIDTH_SCALE);
  ball.passOrigin = { ...ball.pos };

  const dx = tx - ball.pos.x;
  const dz = tz - ball.pos.z;
  const dist = Math.hypot(dx, dz) || 1;
  const hx = dx / dist;
  const hz = dz / dist;

  const flightTime = clamp(0.52 + dist * 0.032, 0.56, 1.24) / BALL_SPEED_SCALE;
  const kDrag = 0.020;
  const horizSpeed = clamp(
    (Math.exp(kDrag * dist) - 1.0) / (kDrag * flightTime),
    7.8 * BALL_SPEED_SCALE,
    18.4 * BALL_SPEED_SCALE
  );
  const dropY = ball.pos.y - (dist > 14.5 ? 0.55 : BALL_RADIUS + 0.15);
  const vertSpeed = clamp(
    0.5 * BALL_GRAVITY * flightTime - dropY / Math.max(0.35, flightTime),
    0.85,
    5.4
  );
  const backSpin = 11.5;

  ball.vel.x = hx * horizSpeed;
  ball.vel.y = vertSpeed;
  ball.vel.z = hz * horizSpeed;
  ball.spin = { x: -hz * backSpin, y: 0, z: hx * backSpin };
  ball.activePassType = dist > 15.5 ? ActionType.LOB_PASS : ActionType.LOW_PASS;
  ball.passTarget = { x: tx, y: BALL_RADIUS, z: tz };
  ball.passLineTimer = 0.95;

  updateBallAerialPredictionsZeroGC(ball);
  triggerPlayerAnim(thrower, PlayerAnimAction.GK_THROW, 0.52 * HIT_CONTROL_EFFORT_SCALE);
  sounds.kickLight = true;

  if (thrower.team === TeamSide.HOME) stats.homePasses++;
  else stats.awayPasses++;
}

export interface BallStepOutcome {
  scoredTeam: TeamSide | null;
  outOfBoundsReset: { pos: Vec3; team: TeamSide; label: string } | null;
}

/**
 * Advances real-time 120Hz 6-DOF ball aerodynamics, turf Coulomb bounce, anisotropic grass rolling,
 * cylindrical post ricochets, viscoelastic goal net damping, and dribble quaternion rolling!
 */
export function stepBallPhysics(state: MatchEngineState, dt: number): BallStepOutcome {
  const { ball, players } = state;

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

  // Close-control dribbling, W Knock-On Sprint Dribbling, Ball Shielding, Goalkeeper Chest Hold, OR Outfield Overhead Throw-In Hold!
  if (ball.ownerId) {
    const owner = players.find((p) => p.id === ball.ownerId);
    if (owner) {
      if (!owner.isHoldingBall && ball.pos.y > owner.pos.y + BALL_RADIUS + 0.20) {
        const rtRel = getOrCreateRealismRuntime(state);
        const ownerSlot = getPlayerSlot(owner);
        if (ownerSlot >= 0) {
          rtRel.knockOnTouchTimer[ownerSlot] = 0;
          rtRel.knockOnTouchKind[ownerSlot] = 0;
        }
        ball.ownerId = null;
        ball.targetReceiverId = owner.id;
      } else {
        ball.inGoalNet = null;
        state.physicsAccumulator = 0;
        getOrCreateRealismRuntime(state).prevBallPoseValid = 0;

        if (owner.isHoldingBall) {
        const isOutfieldThrowIn = owner.role !== PlayerRole.GK;
        const heightRatio = (owner.heightM || 1.80) / 1.80;
        const holdFwd = isOutfieldThrowIn ? -0.06 * PLAYER_WIDTH_SCALE : 0.36 * PLAYER_WIDTH_SCALE;
        const holdY = isOutfieldThrowIn
          ? 1.88 * heightRatio * PLAYER_HEIGHT_SCALE
          : 1.13 * PLAYER_HEIGHT_SCALE + Math.sin(owner.stridePhase) * 0.02;
        const targetX = owner.pos.x + Math.cos(owner.pelvisYaw) * holdFwd;
        const targetZ = owner.pos.z + Math.sin(owner.pelvisYaw) * holdFwd;
        const lerp = isOutfieldThrowIn ? 1 - Math.exp(-32 * dt) : 1 - Math.exp(-18 * dt);
        ball.pos.x += (targetX - ball.pos.x) * lerp;
        ball.pos.z += (targetZ - ball.pos.z) * lerp;
        ball.pos.y += (holdY - ball.pos.y) * lerp;
        ball.vel.x = isOutfieldThrowIn ? 0 : owner.vel.x;
        ball.vel.y = 0;
        ball.vel.z = isOutfieldThrowIn ? 0 : owner.vel.z;
        ball.spin.x = 0;
        ball.spin.y = 0;
        ball.spin.z = 0;
        ball.aerialLandingPos = null;
        ball.headerInterceptPos = null;
        ball.headerInterceptTime = 0;
        ball.targetReceiverId = null;
        return { scoredTeam: null, outOfBoundsReset: null };
      }

        stepDiscreteDribbleTouchZeroGC(state, owner, dt);

        ball.aerialLandingPos = null;
        ball.headerInterceptPos = null;
        ball.headerInterceptTime = 0;
        ball.targetReceiverId = null;
        return { scoredTeam: null, outOfBoundsReset: null };
      }
    } else {
      ball.ownerId = null;
    }
  }

  const prevX = ball.pos.x;
  const prevZ = ball.pos.z;

  // Execute 120Hz Fixed-Timestep 6-DOF RK2 + Swept-Sphere CCD Integration!
  const scoredTeam = runFixedTimestepBallSolver(state, dt);

  // Update 6-DOF aerial landing & 3D jumping-header intercept predictions
  updateBallAerialPredictionsZeroGC(ball);

  if (scoredTeam) {
    return { scoredTeam, outOfBoundsReset: null };
  }

  // While ball is contained inside goal net during celebration, let viscoelastic net & turf physics settle naturally!
  if (ball.inGoalNet !== null) {
    return { scoredTeam: null, outOfBoundsReset: null };
  }

  // Touchline Out-of-Bounds (Exact IFAB Law 9: 100% of sphere volume must clear outer edge of painted touchline, |z_b| > 34.1100 m)
  const touchlineOutLimit = PITCH_HALF_W + BALL_OUT_OF_BOUNDS_MARGIN;
  if (Math.abs(ball.pos.z) > touchlineOutLimit) {
    const receivingTeam =
      ball.lastTouchTeam === TeamSide.HOME ? TeamSide.AWAY : TeamSide.HOME;
    const zSign = Math.sign(ball.pos.z) || 1;
    const zBound = zSign * touchlineOutLimit;
    const dzStep = ball.pos.z - prevZ;
    const tCross =
      Math.abs(dzStep) > 1e-5 ? clamp((zBound - prevZ) / dzStep, 0, 1) : 1;
    const crossX = prevX + (ball.pos.x - prevX) * tCross;
    const clampedX = clamp(crossX, -PITCH_HALF_L + 3, PITCH_HALF_L - 3);
    const clampedZ = zSign * (PITCH_HALF_W - 0.8);
    return {
      scoredTeam: null,
      outOfBoundsReset: {
        pos: { x: clampedX, y: BALL_RADIUS, z: clampedZ },
        team: receivingTeam,
        label: 'Throw-In',
      },
    };
  }

  // Goal-line Out-of-Bounds (missed wide or over crossbar — whole ball clears outer edge of painted goal line)
  const goalLineOutLimit = PITCH_HALF_L + BALL_OUT_OF_BOUNDS_MARGIN;
  if (Math.abs(ball.pos.x) > goalLineOutLimit) {
    const exitedRight = ball.pos.x > 0;
    const xBound = (exitedRight ? 1 : -1) * goalLineOutLimit;
    const dxStep = ball.pos.x - prevX;
    const tCross =
      Math.abs(dxStep) > 1e-5 ? clamp((xBound - prevX) / dxStep, 0, 1) : 1;
    const crossZ = prevZ + (ball.pos.z - prevZ) * tCross;
    const defendingTeam = exitedRight ? TeamSide.AWAY : TeamSide.HOME;
    const attackingTeam = exitedRight ? TeamSide.HOME : TeamSide.AWAY;
    const isCorner = ball.lastTouchTeam === defendingTeam;

    if (isCorner) {
      const cornerX = exitedRight ? PITCH_HALF_L - 0.8 : -PITCH_HALF_L + 0.8;
      const cornerZ = (crossZ >= 0 ? 1 : -1) * (PITCH_HALF_W - 0.8);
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
