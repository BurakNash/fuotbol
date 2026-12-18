import {
  ANAEROBIC_RECOVERY_PER_SEC,
  BRAKING_CUT_COS_THRESHOLD,
  BRAKING_CUT_MIN_SPEED,
  GRAVITY,
  MAX_CENTRIPETAL_LEAN_RAD,
  MAX_HEAD_PITCH_RAD,
  MAX_HEAD_YAW_RAD,
  MAX_TORSO_TWIST_RAD,
  MU_CLEAT_BASE,
  OFF_BALL_SPEED_MULTIPLIER,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PLAYER_JUMP_GRAVITY,
  PLAYER_SCALE,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
  SPRINT_SPEED_MULTIPLIER,
  STATURE_LOCOMOTION_SCALE,
  WORK_FATIGUE_PER_JOULE,
} from './constants';
import {
  ArmCoverMode,
  getOrCreatePlayerRealismRuntime,
  getPlayerSlot,
  getPlayerSurfacePreset,
  KineticPitchVfxKind,
  pushKineticPitchEventZeroGC,
  pushVfxEventZeroGC,
  surfaceTurfVfxKind,
  VfxKind,
} from './realismRuntime';
import type { RealismRuntime } from './realismRuntime';
import {
  computeAccelMps2Envelope,
  computeComPerturbationResistance,
  computeComRecoverySpringK,
  computeExplosiveDribbleSkill01,
  computeSkillBaseSpeedMps,
  getGiftedSkillRankZeroGC,
  GiftedSkillId,
  normalizeSkillRating,
  readLiveSkillsZeroGC,
} from './skills';
import type { PlayerLiveSkills } from './skills';
import {
  BallState,
  BodyGestureType,
  OffBallAttitude,
  OffBallTemperament,
  PlayerRole,
  PlayerState,
  Vec3,
} from './types';

function clampScalar(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

export function wrapAngleRad(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

// ============================================================================
// PRE-ALLOCATED ZERO-GC SCRATCH RESULTS FOR 22-PLAYER BIOMECHANICS & 2-BONE IK
// ============================================================================
export interface TwoBoneLegIKResult {
  hipX: number;
  hipY: number;
  hipZ: number;
  kneeZ: number;
  ankleX: number;
  ankleY: number;
  ankleZ: number;
  toeZ: number;
}

const _sharedIKOut: TwoBoneLegIKResult = {
  hipX: 0,
  hipY: 0,
  hipZ: 0,
  kneeZ: 0,
  ankleX: 0,
  ankleY: 0,
  ankleZ: 0,
  toeZ: 0,
};

// ============================================================================
// TASK 1: ARCHETYPE PROPERTIES & DIRECTIONAL PELVIS PROPULSION ENVELOPES
// ============================================================================

/**
 * Computes physical archetype top sprint speed (m/s) and peak Newtonian ground reaction
 * propulsion force (N) from massKg (70..88 kg), heightM (1.70..1.94 m), and baseSpeed.
 */
export function computeArchetypeBiomechanicalStats(
  massKg: number,
  heightM: number,
  baseSpeed: number,
  strength: number,
  speedRating?: number,
  strengthRating?: number,
  accelRating?: number
): { topSpeedMps: number; peakDriveForceN: number } {
  const clampedMass = clampScalar(massKg, 70, 88);
  const clampedHeight = clampScalar(heightM, 1.7, 1.94);
  const topSpeedMps =
    baseSpeed * OFF_BALL_SPEED_MULTIPLIER * SPRINT_SPEED_MULTIPLIER * STATURE_LOCOMOTION_SCALE;

  const normSpeed =
    speedRating !== undefined
      ? normalizeSkillRating(speedRating)
      : clampScalar((baseSpeed - 2.92) / 1.46, 0, 1);
  const normStrength =
    strengthRating !== undefined
      ? normalizeSkillRating(strengthRating)
      : clampScalar((strength - 0.55) / 0.44, 0, 1);
  const normAccel =
    accelRating !== undefined ? normalizeSkillRating(accelRating) : undefined;

  const accelMps2 = computeAccelMps2Envelope(normSpeed, normStrength, clampedHeight, normAccel);
  const sprintForceScale = 3.105 / 2.0;
  // +10% faster acceleration on top of baseline (+15% * 1.10 = 1.265x peak horizontal propulsion force, decoupled from SPRINT_SPEED_MULTIPLIER so launch acceleration increases by exact +10%)
  const peakDriveForceN = Math.round(clampedMass * accelMps2 * sprintForceScale * 1.15 * 1.10);

  return { topSpeedMps, peakDriveForceN };
}

// ============================================================================
// SMOOTH 8-STAGE RUNNING / LOCOMOTION SYSTEM (Individualized %Vmax Curve)
// 0=STANDING (0%), 1=WALK (13%), 2=BRISK_WALK (26%), 3=JOG (40%),
// 4=CRUISE_RUN (54%), 5=STRIDING_RUN (69%), 6=HIGH_SPEED_RUN (85%), 7=MAX_SPRINT (100%)
// Skill-driven: `speed` scales each stage's top pace, `acceleration` governs smooth
// non-robotic transition responsiveness between stages.
// ============================================================================
export enum LocomotionStage {
  STANDING = 0, // 0%
  WALK = 1, // 13%
  SLOW_WALK = 1, // Backward-compatible alias for Stage 1
  BRISK_WALK = 2, // 26%
  JOG = 3, // 40%
  LIGHT_JOG = 3, // Backward-compatible alias for Stage 3
  CRUISE_RUN = 4, // 54%
  STRIDING_RUN = 5, // 69%
  FAST_RUN = 5, // Backward-compatible alias for Stage 5
  HIGH_SPEED_RUN = 6, // 85%
  MAX_SPRINT = 7, // 100%
  FULL_SPRINT = 7, // Backward-compatible alias for Stage 7
}

export const LOCOMOTION_STAGE_RATIOS = [0.0, 0.13, 0.26, 0.4, 0.54, 0.69, 0.85, 1.0] as const;

/**
 * Maps a continuous locomotion stage in [0, 7] to its individualized %Vmax speed ratio in [0, 1]
 * using piecewise-linear interpolation across LOCOMOTION_STAGE_RATIOS.
 */
export function getLocomotionStageRatio(continuousStage: number): number {
  const s = clampScalar(continuousStage, 0, 7);
  const lo = Math.floor(s);
  const hi = lo < 7 ? lo + 1 : 7;
  const frac = s - lo;
  return LOCOMOTION_STAGE_RATIOS[lo] + (LOCOMOTION_STAGE_RATIOS[hi] - LOCOMOTION_STAGE_RATIOS[lo]) * frac;
}

/**
 * Computes a player's true 100% (Stage 5) top sprint speed (m/s), faithfully preserving all locked
 * global speed constants and scaling cleanly with the player's `speed` & physical skills.
 */
export function computePlayerTopSprintSpeedMps(player: PlayerState, hasBall: boolean): number {
  const live = readLiveSkillsZeroGC(player);
  const fatigueAndBalanceFactor = live.effSpeedRatio;
  const possessionMult = player.isHoldingBall
    ? 0.82
    : hasBall
      ? clampScalar(live.dribbleRetention * 0.96, 0.86, 0.98)
      : OFF_BALL_SPEED_MULTIPLIER;

  const speedNorm = player.skills
    ? clampScalar(((player.skills.speed ?? 75) - 1) / 98, 0, 1)
    : clampScalar((player.baseSpeed - 2.92) / 1.46, 0, 1);
  const accelNorm = player.skills
    ? clampScalar(((player.skills.acceleration ?? player.skills.speed ?? 75) - 1) / 98, 0, 1)
    : speedNorm;
  const staminaSkillNorm = player.skills
    ? clampScalar(((player.skills.agility ?? 75) - 1) / 98, 0, 1)
    : 0.72;
  const balanceSkillNorm = player.skills
    ? clampScalar(((player.skills.balance ?? 75) - 1) / 98, 0, 1)
    : 0.72;
  const strengthSkillNorm = player.skills
    ? clampScalar(((player.skills.strength ?? 75) - 1) / 98, 0, 1)
    : clampScalar((player.strength - 0.55) / 0.45, 0, 1);
  const stamFactor = 0.94 + staminaSkillNorm * 0.065;
  const balFactor = 0.945 + balanceSkillNorm * 0.065;
  const strengthScalar = 0.72 + strengthSkillNorm * 0.56;
  const powerToWeight = clampScalar(
    strengthScalar / Math.max(0.76, (player.massKg || 78) / 78),
    0.62,
    1.32
  );
  const strengthDriveFactor = 0.94 + clampScalar((powerToWeight - 0.65) / 0.65, 0, 1) * 0.085;
  const paceFactor = 0.82 + speedNorm * 0.21 + accelNorm * 0.085;
  const skillSprintMod = clampScalar(
    paceFactor * stamFactor * balFactor * strengthDriveFactor,
    0.78,
    1.22
  );

  const effBaseSpeed = player.skills
    ? computeSkillBaseSpeedMps(player.skills.speed ?? 75)
    : player.baseSpeed;

  return (
    effBaseSpeed *
    SPRINT_SPEED_MULTIPLIER *
    possessionMult *
    fatigueAndBalanceFactor *
    skillSprintMod *
    STATURE_LOCOMOTION_SCALE
  );
}

/**
 * Returns the exact target speed (m/s) for a given locomotion stage (integer 0..5 or continuous float).
 */
export function getLocomotionStageSpeedMps(
  player: PlayerState,
  stageOrContinuous: number,
  hasBall: boolean
): number {
  const ratio = getLocomotionStageRatio(stageOrContinuous);
  if (ratio <= 1e-5) return 0;
  return computePlayerTopSprintSpeedMps(player, hasBall) * ratio;
}

/**
 * Smoothly transitions a player's continuous locomotion stage (0..7) toward `targetStage`,
 * governed by their `acceleration` skill so stage shifts are silky-smooth and never robotic.
 * Returns the smoothly blended target speed in m/s (Zero-GC).
 */
export function stepSmoothLocomotionStageZeroGC(
  player: PlayerState,
  targetStage: LocomotionStage,
  hasBall: boolean,
  dt: number,
  urgentBoost = false,
  cachedTopSprintSpd?: number
): number {
  const rt = getOrCreatePlayerRealismRuntime(player);
  const slot = getPlayerSlot(player);

  const clampedTarget = clampScalar(targetStage, LocomotionStage.STANDING, LocomotionStage.MAX_SPRINT);
  const topSprintSpd =
    cachedTopSprintSpd !== undefined && cachedTopSprintSpd > 0
      ? cachedTopSprintSpd
      : computePlayerTopSprintSpeedMps(player, hasBall);
  let curStage = rt.smoothLocomotionStage22[slot];
  const actualSpd = Math.hypot(player.vel.x, player.vel.z);
  if (curStage <= 0.01 && actualSpd > 0.45 && topSprintSpd > 0.5) {
    curStage = clampScalar((actualSpd / topSprintSpd) * 7.0, 0, 7);
  }

  const accelNorm = player.skills
    ? clampScalar(((player.skills.acceleration ?? player.skills.speed ?? 75) - 1) / 98, 0, 1)
    : clampScalar((player.baseSpeed - 2.92) / 1.46, 0, 1);

  const safeDt = clampScalar(dt, 0.0001, 0.1);
  const delta = clampedTarget - curStage;

  let nextStage = curStage;
  if (Math.abs(delta) > 1e-4) {
    const isAccelerating = delta > 0;
    const staminaRatio = clampScalar(0.82 + (player.stamina / 100) * 0.22, 0.78, 1.04);
    const hasPostControlLaunch =
      rt.sprintLaunchTimer[slot] > 0 || rt.knockOnSurgeTimer[slot] > 0;
    const stageBurstMult = hasPostControlLaunch ? 1.95 : urgentBoost ? 1.28 : 1.0;
    // Acceleration skill drives ramp-up responsiveness across 0..7 smoothly (no robotic jumps)
    const baseRate = isAccelerating
      ? (3.08 + accelNorm * 3.55) * stageBurstMult * staminaRatio
      : (3.95 + accelNorm * 2.55);
    const x = baseRate * safeDt;
    const expAlpha = x < 0.25 ? x * (1.0 - 0.5 * x + 0.1666667 * x * x) : 1.0 - Math.exp(-x);
    let step = delta * expAlpha;
    // Rate-limit maximum per-step stage jump so 0 -> 7 transitions glide crisply through all 8 gears
    const maxStageRate = isAccelerating
      ? (4.6 + accelNorm * 5.2) * stageBurstMult
      : (5.8 + accelNorm * 4.0);
    const maxStep = maxStageRate * safeDt;
    if (step > maxStep) step = maxStep;
    else if (step < -maxStep) step = -maxStep;
    nextStage = clampScalar(curStage + step, 0, 7);
  } else {
    nextStage = clampedTarget;
  }

  rt.smoothLocomotionStage22[slot] = nextStage;
  rt.targetLocomotionStage22[slot] = Math.round(clampedTarget);

  return getLocomotionStageRatio(nextStage) * topSprintSpd;
}

/**
 * Asymmetric Biomechanical Propulsion Envelope based on movement direction relative to Pelvis Heading:
 * - Forward sprint cone (±30°): 100% (1.00) drive force
 * - Lateral strafe / defensive jockey envelope (30°–120°): 78% (0.78) drive force
 * - Backpedaling envelope (> 120°): 58% (0.58) drive force
 * Smooth C1 Hermite micro-transitions (±1.5°) around 30° and 120° prevent force step-chatter.
 */
export function computeDirectionalPropulsionEnvelope(angleFromPelvisRad: number): number {
  const absDeg = (Math.abs(wrapAngleRad(angleFromPelvisRad)) * 180) / Math.PI;
  if (absDeg <= 28.5) return 1.0;
  if (absDeg < 31.5) {
    const u = (absDeg - 28.5) / 3.0;
    const s = u * u * (3 - 2 * u);
    return 1.0 + (0.78 - 1.0) * s;
  }
  if (absDeg <= 118.5) return 0.78;
  if (absDeg < 121.5) {
    const u = (absDeg - 118.5) / 3.0;
    const s = u * u * (3 - 2 * u);
    return 0.78 + (0.58 - 0.78) * s;
  }
  return 0.58;
}

/**
 * Master Spec Section 4.2 Polar Locomotion Anisotropy:
 * v_max(psi_move) = v_max0 * [0.64 + 0.36 * cos^2(psi_move / 2) - 0.08 * sin^4(psi_move / 2)]
 * - Forward (0 deg): 1.00 * v_max0
 * - Open-hip (45 deg): 0.91 * v_max0
 * - Pure backpedal (180 deg): 0.56 * v_max0
 */
export function computePolarLocomotionMaxSpeed(vMax0: number, psiMoveRad: number): number {
  const halfPsi = 0.5 * wrapAngleRad(psiMoveRad);
  const cosH = Math.cos(halfPsi);
  const sinH = Math.sin(halfPsi);
  const sinH2 = sinH * sinH;
  return vMax0 * (0.64 + 0.36 * (cosH * cosH) - 0.08 * (sinH2 * sinH2));
}

/**
 * Master Spec Section 4.4 & Checklist #11 Goalkeeper Post-Kick 3D Dive Envelope:
 * Given shot distance `shotDistM`, launch/mean speed `shotSpeedMps`, and post-kick visual reaction
 * latency `tauVisSec` (0.150 s canonical), computes maximum lateral fingertip save reach (meters)
 * from ready-stance goal center without pre-cue anticipation.
 * On an 11.00 m penalty kick at 29.0 m/s (T_shot = 0.415 s, t_m = 0.265 s), caps reach at 2.35 m (<= 2.40 m).
 */
export function computeGkPostKickDiveReachM(
  shotDistM: number,
  shotSpeedMps: number,
  tauVisSec = 0.15,
  gkSkillScale = 1.0
): number {
  const d = Math.max(0.5, shotDistM);
  const u0 = Math.max(4.0, shotSpeedMps);
  // Aerodynamic deceleration flight time over distance d (k_drag ~ 0.0168 m^-1 for Size 5 ball)
  const kAero = 0.0168;
  const tShot = (Math.exp(kAero * d) - 1.0) / (kAero * u0);
  const tMove = Math.max(0, tShot - Math.max(0, tauVisSec));
  if (tMove <= 0.005) {
    return 0.45 * clampScalar(gkSkillScale, 0.88, 1.08);
  }
  // Contralateral + ipsilateral push-off over dt_push = 0.36 s reaching v_TO = 4.25 m/s
  const dtPush = 0.36;
  const vTakeoffZ = 4.25 * clampScalar(gkSkillScale, 0.88, 1.06);
  const aPushZ = vTakeoffZ / dtPush;
  const dzCom =
    tMove <= dtPush
      ? 0.5 * aPushZ * tMove * tMove
      : 0.5 * aPushZ * dtPush * dtPush + vTakeoffZ * (tMove - dtPush);
  // Stance offset + progressive trunk lateral tilt + outstretched arm & fingertip span
  const extRamp = clampScalar(tMove / 0.265, 0.24, 1.04);
  const anatomicalSpan = (0.375 + 1.56 * extRamp) * clampScalar(gkSkillScale, 0.90, 1.02);
  return dzCom + anatomicalSpan;
}

// ============================================================================
// TASK 5: DYNAMIC COM STABILITY, SUPPORT-BASE PERTURBATION & TRACTION COUPLING
// ============================================================================

/**
 * Effective turf-cleat friction coefficient `mu_cleat`:
 * Base `0.88`, proportionally reduced when `balance < 0.65`.
 */
export function computeEffectiveCleatFriction(balance: number): number {
  if (balance >= 0.65) return MU_CLEAT_BASE;
  const ratio = clampScalar(balance / 0.65, 0, 1);
  return MU_CLEAT_BASE * (0.46 + 0.54 * ratio);
}

/**
 * Injects an external or inertial Center-of-Mass displacement impulse (meters/sec or meters)
 * outside the player's stance-foot support polygon (from sharp cuts, jump landings, or shoulder clashes).
 */
export function injectCoMPerturbation(
  player: PlayerState,
  impulseWorldX: number,
  impulseWorldZ: number
): void {
  const live = readLiveSkillsZeroGC(player);
  const aerialResistance = player.pos.y > 0.2 ? live.aerialPoiseMult : 1.0;
  const resistance =
    computeComPerturbationResistance(live.effStrengthScalar, player.massKg, live.effBalanceNorm) *
    live.comStabilityMult *
    aerialResistance;
  const scale = 1.0 / Math.max(0.5, resistance);
  player.comOffsetX = clampScalar(player.comOffsetX + impulseWorldX * scale * 0.46, -0.34, 0.34);
  player.comOffsetZ = clampScalar(player.comOffsetZ + impulseWorldZ * scale * 0.46, -0.34, 0.34);
  player.comVelX = clampScalar(player.comVelX + impulseWorldX * scale * 0.92, -1.8, 1.8);
  player.comVelZ = clampScalar(player.comVelZ + impulseWorldZ * scale * 0.92, -1.8, 1.8);

  // Phantom Gravity Platinum (Event Horizon Dribble): elastic catch-step converts light trip into forward burst
  if (getGiftedSkillRankZeroGC(live, GiftedSkillId.PHANTOM_GRAVITY) >= 4 && player.isSprinting) {
    const impMag = Math.hypot(impulseWorldX, impulseWorldZ);
    if (impMag > 0.12 && impMag < 0.72) {
      player.comOffsetX *= 0.55;
      player.comOffsetZ *= 0.55;
      player.stumbleTimer = Math.min(player.stumbleTimer, 0.12);
      const fwdX = Math.cos(player.pelvisYaw);
      const fwdZ = Math.sin(player.pelvisYaw);
      player.vel.x += fwdX * impMag * 0.45;
      player.vel.z += fwdZ * impMag * 0.45;
    }
  }

  const comMag = Math.hypot(player.comOffsetX, player.comOffsetZ);
  player.balance = clampScalar(
    1.0 - comMag / 0.36 - Math.min(0.18, player.stumbleTimer * 0.28),
    0.18,
    1.0
  );
}

/**
 * Advances 2D Center-of-Mass support-polygon spring-damper recovery and updates continuous `balance` (0..1).
 */
export function stepDynamicCoMStability(player: PlayerState, dt: number): void {
  const live = readLiveSkillsZeroGC(player);
  const kSpring = computeComRecoverySpringK(live.effStrengthScalar, live.effBalanceNorm) * 1.45;
  const cDamp = 13.0 * (0.94 + live.effBalanceNorm * 0.18);

  const ax = -kSpring * player.comOffsetX - cDamp * player.comVelX;
  const az = -kSpring * player.comOffsetZ - cDamp * player.comVelZ;

  player.comVelX += ax * dt;
  player.comVelZ += az * dt;
  player.comOffsetX = clampScalar(player.comOffsetX + player.comVelX * dt, -0.32, 0.32);
  player.comOffsetZ = clampScalar(player.comOffsetZ + player.comVelZ * dt, -0.32, 0.32);

  if (
    Math.hypot(player.comOffsetX, player.comOffsetZ) < 0.002 &&
    Math.hypot(player.comVelX, player.comVelZ) < 0.01
  ) {
    player.comOffsetX = 0;
    player.comOffsetZ = 0;
    player.comVelX = 0;
    player.comVelZ = 0;
  }

  const comMag = Math.hypot(player.comOffsetX, player.comOffsetZ);
  const stumblePen = Math.min(0.20, player.stumbleTimer * 0.30);
  player.balance = clampScalar(1.0 - comMag / 0.36 - stumblePen, 0.18, 1.0);
}

// ============================================================================
// TASK 6: DUAL-RESERVOIR PHYSIOLOGICAL FATIGUE (ANAEROBIC + MATCH CEILING)
// ============================================================================

/**
 * Peak ground reaction force multiplier from `anaerobicBuffer` (up to -22% when depleted)
 * and `matchStamina` long-term ceiling.
 */
export function computeFatigueForceMultiplier(player: PlayerState): number {
  const live = readLiveSkillsZeroGC(player);
  if (live.fatigueImmunity >= 2) {
    return 1.0;
  }
  const anaerobicFactor = 1.0 - 0.22 * (1.0 - clampScalar(player.anaerobicBuffer, 0, 1));
  const ceilingFactor = 0.84 + 0.16 * clampScalar(player.matchStamina, 0.25, 1.0);
  return anaerobicFactor * ceilingFactor;
}

/**
 * Braking-cut recovery time multiplier: low `anaerobicBuffer` widens braking-cut duration by up to +30%.
 * Relentless Engine Gold/Platinum eliminates turn-radius widening under fatigue.
 */
export function computeBrakingCutFatigueMultiplier(player: PlayerState): number {
  const live = readLiveSkillsZeroGC(player);
  if (live.fatigueImmunity >= 1) {
    return 1.0;
  }
  return 1.0 + 0.3 * (1.0 - clampScalar(player.anaerobicBuffer, 0, 1));
}

/**
 * Advances Dual-Reservoir Physiological Fatigue (`anaerobicBuffer` + `matchStamina`),
 * vertical jump kinematics (injecting landing CoM perturbation), and HUD stamina synchronization.
 */
export function stepDualReservoirFatigueAndVertical(
  player: PlayerState,
  workDoneJoules: number,
  dt: number
): void {
  const live = readLiveSkillsZeroGC(player);

  // 1. Cumulative Mechanical Work (Force * Distance) lowers long-term Match Stamina Ceiling
  if (workDoneJoules > 0) {
    player.cumulativeWorkJ += workDoneJoules;
    const roleWorkEff =
      player.role === PlayerRole.CM || player.role === PlayerRole.FB ? 0.86 : 1.0;
    player.matchStamina = clampScalar(
      player.matchStamina -
        workDoneJoules * WORK_FATIGUE_PER_JOULE * roleWorkEff * live.staminaDrainMult,
      0.74,
      1.0
    );
  }

  // 2. Anaerobic Burst Buffer: gentle all-game energy modulation during intense sprints,
  //    regenerates smoothly during walking, jogging, or holding position.
  const groundSpeed = Math.hypot(player.vel.x, player.vel.z);
  const inHighIntensityBurst =
    player.slideTimer <= 0 &&
    ((player.isSprinting && groundSpeed > 2.30) ||
      (workDoneJoules > 0 && groundSpeed > 0.85 * player.topSpeedMps));

  if (inHighIntensityBurst) {
    const roleEndurance =
      player.role === PlayerRole.CM || player.role === PlayerRole.FB ? 0.86 : 1.0;
    const massCost = 0.9 + ((player.massKg - 70) / 18) * 0.2;
    const intensity = clampScalar(groundSpeed / Math.max(4.5, player.topSpeedMps), 0.65, 1.15);
    const drainRate = 0.022 * intensity * roleEndurance * massCost * live.staminaDrainMult;
    player.anaerobicBuffer = clampScalar(player.anaerobicBuffer - drainRate * dt, 0.0, 1.0);
  } else {
    player.anaerobicBuffer = clampScalar(
      player.anaerobicBuffer + ANAEROBIC_RECOVERY_PER_SEC * dt,
      0.0,
      1.0
    );
  }

  // Synchronize effective 0..100 stamina for existing HUD & AI thresholds:
  // Stamina is all-game match energy (does not plummet on single sprints)
  const effectivePct =
    player.matchStamina * (0.88 + 0.12 * player.anaerobicBuffer) * 100.0;
  player.stamina = clampScalar(effectivePct, 0, 100);

  if (player.trailingStamina > player.stamina) {
    player.trailingStamina = Math.max(
      player.stamina,
      player.trailingStamina - 20.0 * dt
    );
  } else {
    player.trailingStamina = player.stamina;
  }

  // Timers & Vertical 3D Jump Integration
  if (player.jostleImpulse > 0) {
    player.jostleImpulse = Math.max(0, player.jostleImpulse - 3.6 * dt);
  }
  if (player.pushOffTimer > 0) {
    player.pushOffTimer = Math.max(0, player.pushOffTimer - dt);
    if (player.pushOffTimer === 0) {
      player.pushOffStrength = 0;
      if (player.shielding < 0.08) player.shieldArmSide = 0;
    }
  }
  if (player.stumbleTimer > 0) {
    player.stumbleTimer = Math.max(0, player.stumbleTimer - dt * live.stumbleRecoveryMult);
  }
  if (player.plantTimer > 0) {
    player.plantTimer = Math.max(0, player.plantTimer - dt);
  }
  if (player.scanTimer > 0) {
    player.scanTimer = Math.max(0, player.scanTimer - dt);
    player.scanPhase += dt * 4.4 * live.headScanRateMult;
  }

  if (player.pos.y > 0 || player.jumpVelY !== 0) {
    const prevY = player.pos.y;
    const landingVy = player.jumpVelY;
    player.pos.y += player.jumpVelY * dt;
    // Sky Sovereign Silver+: extended apex hang-time poise near peak jump elevation
    const skyRank = getGiftedSkillRankZeroGC(live, GiftedSkillId.SKY_SOVEREIGN);
    const apexHangScale =
      skyRank >= 2 && Math.abs(player.jumpVelY) < 1.9 && player.pos.y > 0.32
        ? skyRank >= 4
          ? 0.72
          : skyRank === 3
          ? 0.80
          : 0.88
        : 1.0;
    player.jumpVelY -= PLAYER_JUMP_GRAVITY * apexHangScale * dt;
    if (player.pos.y <= 0) {
      player.pos.y = 0;
      player.jumpVelY = 0;
      // Task 5: Landing from aerial jump injects vertical-to-horizontal CoM stability perturbation
      if (prevY > 0.02 && landingVy < -2.2) {
        const impactMag = clampScalar((Math.abs(landingVy) - 2.2) * 0.055, 0.02, 0.24);
        const latAngle = player.pelvisYaw + (player.index % 2 === 0 ? 1.1 : -1.1);
        injectCoMPerturbation(
          player,
          Math.cos(latAngle) * impactMag + player.vel.x * 0.025,
          Math.sin(latAngle) * impactMag + player.vel.z * 0.025
        );
        player.plantTimer = Math.max(player.plantTimer, 0.16);
      }
    }
  }
}

// ============================================================================
// TASK 1 & TASK 2 + INSTANT PLANT-AND-SNAP TURNING & EXPLOSIVE BURST SPRINTING
// ============================================================================

/**
 * Advances horizontal CoM velocity `(vel.x, vel.z)` via Newtonian ground reaction forces:
 * - Zero-Deadzone Input Override, Zero-Radius Outer-Foot Brake, 180-Degree Momentum-Cancel Slam
 * - Pelvis-First Whip Rotation, Crossover Thrust Conversion (45-92 deg), Micro-Hop Direction Reset
 * - Pre-Loaded Split-Step Launch, Front-Loaded Exponential Torque Curve, Discrete Cleat-Push Spikes
 * - Strict Turf Friction-Circle limit `|a_long + a_lat| <= mu_cleat * g`
 */
export function stepForceDrivenPlayerLocomotion(
  player: PlayerState,
  desiredDirX: number,
  desiredDirZ: number,
  desiredTargetSpeed: number,
  desiredPelvisYaw: number,
  dt: number
): number {
  if (dt <= 0) return 0;

  const rt = getOrCreatePlayerRealismRuntime(player);
  const slot = getPlayerSlot(player);
  const surface = getPlayerSurfacePreset(player);

  let curVx = player.vel.x;
  let curVz = player.vel.z;
  let curSpd = Math.hypot(curVx, curVz);

  const dirLen = Math.hypot(desiredDirX, desiredDirZ);
  const hasInput = dirLen > 0.05 && desiredTargetSpeed > 0.05;
  const normDirX = hasInput ? desiredDirX / dirLen : 0;
  const normDirZ = hasInput ? desiredDirZ / dirLen : 0;

  const muCleat = computeEffectiveCleatFriction(player.balance);
  const verticalSupportAccel =
    player.pos.y > 0.02 ? 0 : Math.max(0, player.jumpVelY * 0.25);
  const maxTractionAccel = muCleat * (GRAVITY + verticalSupportAccel);

  const inKickFollowThrough = player.kickTimer > 0.05 || player.headerTimer > 0.05;

  // --- Zero-Deadzone Input Override & Pelvis-First Whip Detection ---
  const dirBase = slot * 2;
  const prevDirX = rt.prevTargetDirXZ[dirBase];
  const prevDirZ = rt.prevTargetDirXZ[dirBase + 1];
  const hadPrevDir = prevDirX * prevDirX + prevDirZ * prevDirZ > 0.25;
  if (hasInput) {
    const moveAngle = Math.atan2(normDirZ, normDirX);
    if (hadPrevDir && !inKickFollowThrough && curSpd > 1.55) {
      const inputDot = prevDirX * normDirX + prevDirZ * normDirZ;
      const inputCross = prevDirX * normDirZ - prevDirZ * normDirX;
      if (inputDot < 0.22) {
        // Sharp reversal (>77 deg) at real running speed: coil spine smoothly without locking a stale whip yaw
        player.settledAtTarget = false;
        rt.poseLockTimer[slot] = Math.max(rt.poseLockTimer[slot], 0.020);
        rt.pelvisWhipLeadYaw[slot] = desiredPelvisYaw;
        rt.pelvisWhipTimer[slot] = 0.08;
        const coilDir = inputCross >= 0 ? 1 : -1;
        rt.thoracicCoil[slot] = clampScalar(
          rt.thoracicCoil[slot] - coilDir * 0.20,
          -0.38,
          0.38
        );
        if (curSpd > 1.8) {
          pushKineticPitchEventZeroGC(
            rt,
            KineticPitchVfxKind.PIVOT_CHEVRON,
            player.pos.x,
            player.pos.z,
            moveAngle,
            0.85,
            0.28,
            0x38bdf8
          );
        }
      }
    }
    rt.prevTargetDirXZ[dirBase] = normDirX;
    rt.prevTargetDirXZ[dirBase + 1] = normDirZ;
  } else {
    rt.prevTargetDirXZ[dirBase] = 0;
    rt.prevTargetDirXZ[dirBase + 1] = 0;
  }

  // --- Pre-Loaded Split-Step Launch & Aggressive Explosive First Sprint Steps ---
  const prevSprinting = rt.wasSprinting22[slot] === 1;
  const inHeavyTrap = player.trapTimer > 0.055 || (player.trapTimer > 0 && player.trapStyle === 'chest');
  const inBusyAnim =
    player.diveTimer > 0 ||
    player.slideTimer > 0 ||
    player.kickTimer > 0 ||
    player.headerTimer > 0 ||
    inHeavyTrap;
  if (!hasInput || !player.isSprinting || inBusyAnim) {
    if (rt.sprintLaunchTimer[slot] > 0 && (!player.isSprinting || inBusyAnim)) {
      rt.sprintLaunchTimer[slot] = 0;
    }
  } else {
    const isFreshSprintStart = curSpd < 3.85 && (!prevSprinting || rt.wasIdleReady[slot] === 1);
    if (isFreshSprintStart && rt.sprintLaunchTimer[slot] <= 0.10) {
      const launchDur = curSpd < 1.85 ? 0.96 : 0.80;
      rt.wasIdleReady[slot] = 0;
      rt.sprintLaunchTimer[slot] = launchDur;
      rt.sprintLaunchDuration22[slot] = launchDur;
      rt.sprintLaunchStepCount22[slot] = 0;
      rt.cleatPushPulse[slot] = 1.0;
      rt.fovPunch = Math.max(rt.fovPunch, 0.30);
      const launchYaw = Math.atan2(normDirZ, normDirX);
      const sideX = -normDirZ;
      const sideZ = normDirX;
      pushVfxEventZeroGC(
        rt,
        surfaceTurfVfxKind(surface),
        player.pos.x - normDirX * 0.22 + sideX * 0.08,
        0.04,
        player.pos.z - normDirZ * 0.22 + sideZ * 0.08,
        -normDirX * 2.25 + sideX * 0.28,
        1.22,
        -normDirZ * 2.25 + sideZ * 0.28,
        0.58
      );
      pushVfxEventZeroGC(
        rt,
        surfaceTurfVfxKind(surface),
        player.pos.x - normDirX * 0.14 - sideX * 0.08,
        0.03,
        player.pos.z - normDirZ * 0.14 - sideZ * 0.08,
        -normDirX * 1.75 - sideX * 0.24,
        0.90,
        -normDirZ * 1.75 - sideZ * 0.24,
        0.44
      );
      pushKineticPitchEventZeroGC(
        rt,
        KineticPitchVfxKind.RESET_RING,
        player.pos.x,
        player.pos.z,
        launchYaw,
        0.78,
        0.28,
        0xffffff
      );
    }
  }
  rt.wasSprinting22[slot] = hasInput && player.isSprinting && !inBusyAnim ? 1 : 0;

  // --- Check Cut Regimes: 180-Deg Momentum-Cancel Slam, Zero-Radius Outer-Foot Brake, Crossover Thrust & Micro-Hop ---
  if (hasInput && !inKickFollowThrough && player.brakingCutTimer <= 0 && curSpd > 2.2) {
    const vHatX = curVx / curSpd;
    const vHatZ = curVz / curSpd;
    const alignCos = vHatX * normDirX + vHatZ * normDirZ;
    const crossSign = vHatX * normDirZ - vHatZ * normDirX >= 0 ? 1 : -1;
    const exitYaw = Math.atan2(normDirZ, normDirX);

    if (curSpd > BRAKING_CUT_MIN_SPEED && alignCos < BRAKING_CUT_COS_THRESHOLD) {
      // Crisp Real-Life Plant & Sharp Cut (> 100 deg reversal at speed) — fast outside-cleat brake & explosive redirection
      const baseCutDur = clampScalar(0.075 + (curSpd - BRAKING_CUT_MIN_SPEED) * 0.006, 0.075, 0.105);
      const cutDur = baseCutDur * computeBrakingCutFatigueMultiplier(player);
      player.brakingCutTimer = cutDur;
      player.brakingCutDuration = cutDur;
      player.cutExitAngle = exitYaw;
      player.settledAtTarget = false;

      rt.momentumSlamTimer[slot] = cutDur;
      rt.microHopTimer[slot] = 0;
      rt.poseLockTimer[slot] = 0;
      rt.pelvisWhipLeadYaw[slot] = desiredPelvisYaw;
      rt.pelvisWhipTimer[slot] = cutDur + 0.22;
      rt.thoracicCoil[slot] = clampScalar(-crossSign * 0.36, -0.46, 0.46);

      const cutSeverity = clampScalar((curSpd - 2.6) / 4.2, 0.16, 0.78) * (1.0 - alignCos) * 0.5;
      injectCoMPerturbation(
        player,
        (vHatX - normDirX * 0.35) * cutSeverity * 0.18,
        (vHatZ - normDirZ * 0.35) * cutSeverity * 0.18
      );

      // Tear up turf particles, spawn grass-skid decal + contracting shock ring + white micro-hop reset ring
      pushVfxEventZeroGC(
        rt,
        surfaceTurfVfxKind(surface),
        player.pos.x + vHatX * 0.22,
        0.06,
        player.pos.z + vHatZ * 0.22,
        vHatX * 1.9,
        1.5,
        vHatZ * 1.9,
        0.85
      );
      pushKineticPitchEventZeroGC(
        rt,
        KineticPitchVfxKind.SKID_DECAL,
        player.pos.x,
        player.pos.z,
        Math.atan2(vHatZ, vHatX),
        0.92,
        1.65,
        0x3f2e1e,
        player.pos.x + vHatX * 0.55,
        player.pos.z + vHatZ * 0.55
      );
      pushKineticPitchEventZeroGC(
        rt,
        KineticPitchVfxKind.SHOCK_RING,
        player.pos.x,
        player.pos.z,
        exitYaw,
        1.12,
        0.34,
        0x38bdf8
      );
      pushKineticPitchEventZeroGC(
        rt,
        KineticPitchVfxKind.RESET_RING,
        player.pos.x,
        player.pos.z,
        exitYaw,
        0.62,
        0.24,
        0xffffff
      );
    } else if (alignCos >= BRAKING_CUT_COS_THRESHOLD && alignCos < 0.20 && rt.outerBrakeTimer[slot] <= 0) {
      // Zero-Radius Outer-Foot Brake (~78 deg .. 100 deg sharp L-cut)
      rt.outerBrakeTimer[slot] = player.isSprinting ? 0.10 : 0.07;
      rt.cutEntrySpeed[slot] = curSpd;
      rt.poseLockTimer[slot] = 0;
      rt.pelvisWhipLeadYaw[slot] = desiredPelvisYaw;
      rt.pelvisWhipTimer[slot] = 0.15;
      rt.thoracicCoil[slot] = clampScalar(-crossSign * 0.34, -0.5, 0.5);

      pushVfxEventZeroGC(
        rt,
        surfaceTurfVfxKind(surface),
        player.pos.x,
        0.05,
        player.pos.z,
        vHatX * 1.6,
        1.3,
        vHatZ * 1.6,
        0.68
      );
      pushKineticPitchEventZeroGC(
        rt,
        KineticPitchVfxKind.PIVOT_CHEVRON,
        player.pos.x,
        player.pos.z,
        exitYaw,
        0.95,
        0.3,
        0xfacc15
      );
      pushKineticPitchEventZeroGC(
        rt,
        KineticPitchVfxKind.SKID_DECAL,
        player.pos.x,
        player.pos.z,
        exitYaw,
        0.65,
        1.35,
        0x423321,
        player.pos.x + vHatX * 0.36,
        player.pos.z + vHatZ * 0.36
      );
    } else if (curSpd > 2.4 && alignCos >= 0.20 && alignCos < 0.78 && rt.crossoverTimer[slot] <= 0) {
      // Crossover Thrust Conversion (38 deg .. 78 deg high-speed cut)
      rt.crossoverTimer[slot] = 0.11;
      rt.cutEntrySpeed[slot] = curSpd;
      rt.crossoverSign[slot] = crossSign;
      rt.pelvisWhipLeadYaw[slot] = desiredPelvisYaw;
      rt.pelvisWhipTimer[slot] = 0.11;
      rt.thoracicCoil[slot] = clampScalar(-crossSign * 0.30, -0.46, 0.46);

      pushKineticPitchEventZeroGC(
        rt,
        KineticPitchVfxKind.AIR_RIBBON,
        player.pos.x - vHatX * 0.35,
        player.pos.z - vHatZ * 0.35,
        exitYaw,
        1.05,
        0.32,
        0xe0f2fe,
        player.pos.x + normDirX * 0.75,
        player.pos.z + normDirZ * 0.75
      );
    } else if (alignCos < -0.55 && rt.pelvisWhipTimer[slot] <= 0) {
      // Grounded sharp-reversal pivot (feet stay planted on turf, zero micro-hop)
      rt.microHopTimer[slot] = 0;
      rt.pelvisWhipLeadYaw[slot] = desiredPelvisYaw;
      rt.pelvisWhipTimer[slot] = 0.10;
      pushKineticPitchEventZeroGC(
        rt,
        KineticPitchVfxKind.RESET_RING,
        player.pos.x,
        player.pos.z,
        exitYaw,
        0.66,
        0.24,
        0xffffff
      );
    }
  }

  let fDriveX = 0;
  let fDriveZ = 0;
  const airAndLimbDragCoeff = 0.38 * curSpd + 13.5;
  const fResistX = airAndLimbDragCoeff * curVx;
  const fResistZ = airAndLimbDragCoeff * curVz;

  if (player.brakingCutTimer > 0) {
    // Real-Life Sharp Plant & Cut: dynamically track live steering, kill old-direction drift FIRST via outside-cleat bite, then drive cleanly out
    player.brakingCutTimer = Math.max(0, player.brakingCutTimer - dt);
    if (hasInput) {
      player.cutExitAngle = Math.atan2(normDirZ, normDirX);
    }
    const exitX = Math.cos(player.cutExitAngle);
    const exitZ = Math.sin(player.cutExitAngle);
    const exitProj = curVx * exitX + curVz * exitZ;
    const latX = curVx - exitX * exitProj;
    const latZ = curVz - exitZ * exitProj;
    const latSpd = Math.hypot(latX, latZ);

    if (exitProj > 0.45 && latSpd < 0.75) {
      // Old-direction drift cancelled and velocity aligned cleanly onto new cut angle -> release plant cut!
      player.brakingCutTimer = 0;
      if (player.isSprinting && curSpd < 4.8 && rt.sprintLaunchTimer[slot] < 0.55) {
        const postCutLaunchDur = 0.84;
        rt.sprintLaunchTimer[slot] = postCutLaunchDur;
        rt.sprintLaunchDuration22[slot] = postCutLaunchDur;
        rt.sprintLaunchStepCount22[slot] = 0;
        rt.cleatPushPulse[slot] = 1.0;
      }
    }

    const stepDt = Math.max(dt, 0.012);
    // Dedicated outside-cleat braking kills perpendicular slide & reverse momentum rapidly (NEVER inflates forward top speed!)
    const maxLatBrake = maxTractionAccel * 2.55;
    let aLatX = 0;
    let aLatZ = 0;
    if (latSpd > 1e-4) {
      const reqLatKill = Math.min(latSpd / stepDt, maxLatBrake);
      aLatX = -(latX / latSpd) * reqLatKill;
      aLatZ = -(latZ / latSpd) * reqLatKill;
    }
    const cutExitTargetSpd = Math.min(desiredTargetSpeed, Math.max(3.35, desiredTargetSpeed * 0.95));
    const maxFwdPush = exitProj < 0 ? maxTractionAccel * 2.52 : maxTractionAccel * 2.05;
    const aAlong = clampScalar((cutExitTargetSpd - exitProj) / Math.max(stepDt, 0.032), -maxTractionAccel * 1.75, maxFwdPush);
    const reqBrakeAx = aLatX + exitX * aAlong;
    const reqBrakeAz = aLatZ + exitZ * aAlong;
    fDriveX = player.massKg * reqBrakeAx + fResistX;
    fDriveZ = player.massKg * reqBrakeAz + fResistZ;
    stepPelvisHeadingTorque(player, player.cutExitAngle, curSpd * 0.22, dt, true, rt);
  } else if (hasInput) {
    // Master Spec Sections 4.2 & 4.3: Morin-Samozino Non-Linear Sprint Kinetics + Friction-Circle Centripetal Cutting.
    // Zero hidden velocity rotation: 100% of CoM velocity change comes from Newtonian acceleration bounded by mu_eff * (g + a_y).
    const live = readLiveSkillsZeroGC(player);
    const freezeTurnDamp = live.defenderFreezeTimer > 0 ? 0.42 : 1.0;

    const moveAngle = Math.atan2(normDirZ, normDirX);
    // Use live player.pelvisYaw when explicitly holding a backpedal/jockey stance (>66 deg from movement)
    const pelvisVsMove = Math.abs(wrapAngleRad(desiredPelvisYaw - moveAngle));
    const effectivePelvisRef = curSpd < 0.45 || pelvisVsMove < 1.15 ? moveAngle : player.pelvisYaw;
    const psiFromPelvis = moveAngle - effectivePelvisRef;
    const envelope = computeDirectionalPropulsionEnvelope(psiFromPelvis);
    const polarCapSpeed = computePolarLocomotionMaxSpeed(desiredTargetSpeed, psiFromPelvis);
    const fatigueMult = computeFatigueForceMultiplier(player);

    rt.cleatPushPulse[slot] = Math.max(0, rt.cleatPushPulse[slot] - dt * 7.5);
    const pushSpike = 1.0 + rt.cleatPushPulse[slot] * 0.015;
    const predatorLaunchBoost =
      (rt.predatorCrouch[slot] > 0.35 || live.splitStepPreload > 0) && curSpd < 3.2 ? 1.04 : 1.0;
    const effortMult =
      (player.isSprinting ? 1.135 : 0.96) *
      pushSpike *
      predatorLaunchBoost *
      live.accelEnvelopeMult;

    const trapSkillPenaltyScale = clampScalar(0.55 - live.effBallControlNorm * 0.45, 0.05, 0.55);
    const actionEffortLoad = clampScalar(
      Math.max(
        player.plantTimer / 0.24,
        (player.trapTimer / 0.48) * trapSkillPenaltyScale,
        player.kickTimer / 0.24,
        player.headerTimer / 0.26
      ),
      0,
      1
    );
    // Very minor realistic physical effort dip during active strike/header without blocking rapid post-control sprint acceleration
    const effortDrag = player.isSprinting ? 0.065 : 0.085;
    const effortDriveScale = 1.0 - effortDrag * actionEffortLoad;
    const carrierPostControlBurst =
      rt.isBallCarrier22[slot] === 1 &&
      player.isSprinting &&
      (rt.sprintLaunchTimer[slot] > 0 || rt.knockOnSurgeTimer[slot] > 0)
        ? 1.22
        : 1.0;
    const maxDriveForceN =
      player.peakDriveForceN *
      envelope *
      fatigueMult *
      effortMult *
      effortDriveScale *
      carrierPostControlBurst;
    const curHeading = curSpd > 0.25 ? Math.atan2(curVz, curVx) : moveAngle;
    const headingErr = curSpd > 0.25 ? wrapAngleRad(moveAngle - curHeading) : 0;
    const absErr = Math.abs(headingErr);
    if (absErr < 0.045) {
      rt.cutEntrySpeed[slot] = 0;
    } else if (rt.cutEntrySpeed[slot] <= 0 && absErr > 0.65 && curSpd > 2.4) {
      // Only latch eccentric cut-braking on genuine sharp cuts (> 37 deg), never on smooth curved sprints
      rt.cutEntrySpeed[slot] = curSpd;
    }

    const isTurningNow = curSpd > 0.35 && (absErr > 0.07 || rt.cutEntrySpeed[slot] > 0);
    const isSharpCutRedirection =
      isTurningNow && (absErr > 0.36 || rt.cutEntrySpeed[slot] > 0 || player.brakingCutTimer > 0);

    // Preserve athletic turn drive without crushing cappedTargetSpeed into slow motion during sharp cuts
    const cappedTargetSpeed = Math.min(
      polarCapSpeed,
      desiredTargetSpeed *
        (isSharpCutRedirection
          ? 0.68 + 0.32 * envelope
          : desiredTargetSpeed <= 3.4
            ? 0.62 + 0.38 * envelope
            : 0.42 + 0.58 * envelope)
    );

    // Morin-Samozino sprint time constant derived from athlete mass & peak horizontal drive force (+10% faster launch),
    // paired with +10% faster non-sprint agility time constant (steady-state non-sprint top speed strictly unchanged)
    const skillTauRatio = clampScalar(live.sprintTauSec / 0.15, 0.88, 1.32);
    const carrierPostControlTauScale =
      rt.isBallCarrier22[slot] === 1 &&
      player.isSprinting &&
      (rt.sprintLaunchTimer[slot] > 0 || rt.knockOnSurgeTimer[slot] > 0)
        ? 0.68
        : 1.0;
    const tauMorin = (player.isSprinting
      ? (player.massKg * Math.max(2.5, cappedTargetSpeed)) / Math.max(120, maxDriveForceN)
      : ((0.126 / 1.10) * skillTauRatio) / Math.max(0.62, envelope)) * carrierPostControlTauScale;
    const morinAsympSpeed = player.isSprinting ? cappedTargetSpeed * 1.028 : cappedTargetSpeed;

    // +50% sharper/faster turning strictly when turning/chasing off-ball to catch a loose or incoming ball (NEVER when kicking!)
    const inKickActionNow =
      player.kickTimer > 0 ||
      player.headerTimer > 0 ||
      rt.pendingKickActive[slot] !== 0;
    const isCatchingBallTurn =
      rt.isCatchingBallTurn22[slot] === 1 &&
      rt.isBallCarrier22[slot] === 0 &&
      !inKickActionNow;
    const catchBallTurnMult = isCatchingBallTurn ? 1.50 : 1.0;

    // Dos'Santos Penultimate Foot Contact (PFC) off-ball COD advantage:
    // Off-ball athletes utilize full athletic cut grip when sprinting & changing direction cleanly, whereas high-speed
    // ball carriers (> 5.0 m/s) balance dribble control around corners.
    const isOffBallCodCut =
      rt.isBallCarrier22[slot] === 0 && !inKickActionNow && isTurningNow && absErr > 0.16;
    const isOffBallSprintCut = isOffBallCodCut && player.isSprinting && curSpd > 2.4 && absErr > 0.20;
    const isCarrierHeavyCut =
      rt.isBallCarrier22[slot] === 1 && isTurningNow && absErr > 0.30 && curSpd > 5.05;
    const codLateralMult = isCarrierHeavyCut ? 0.80 : 1.0;

    // Sharp-cut cleat-bite traction boost applies ONLY to lateral/braking redirection (NEVER straight-line sprint speed!)
    const baseSharpCutTractionMult = isSharpCutRedirection
      ? clampScalar(1.95 + Math.min(absErr, 1.57) * 0.68, 1.95, 2.95)
      : isTurningNow && absErr > 0.10
        ? isOffBallSprintCut
          ? clampScalar(1.92 + absErr * 0.45, 1.92, 2.48)
          : 1.56
        : 1.0;
    const offBallCutTractionBoost = isOffBallSprintCut ? 1.48 : isOffBallCodCut ? 1.32 : 1.0;
    const sharpCutTractionMult = isTurningNow
      ? baseSharpCutTractionMult * catchBallTurnMult * codLateralMult * offBallCutTractionBoost
      : baseSharpCutTractionMult;
    const effectiveTractionLimit = maxTractionAccel * sharpCutTractionMult;

    let reqAx = 0;
    let reqAz = 0;

    if (isTurningNow) {
      const turnAuthority = effectiveTractionLimit * freezeTurnDamp;
      const fwdSpeedAlongNew = curVx * normDirX + curVz * normDirZ;
      const latVelX = curVx - normDirX * fwdSpeedAlongNew;
      const latVelZ = curVz - normDirZ * fwdSpeedAlongNew;
      const latVelSpd = Math.hypot(latVelX, latVelZ);

      const carveCutoffErr = isOffBallSprintCut ? 0.30 : 0.48;
      if (absErr <= carveCutoffErr && rt.cutEntrySpeed[slot] <= 0 && player.brakingCutTimer <= 0) {
        // Sharper steering curve (not in active sharp cut): high-authority Frenet-frame centripetal carve
        const vHatX = curVx / curSpd;
        const vHatZ = curVz / curSpd;
        const nHatX = -vHatZ;
        const nHatZ = vHatX;
        const carveGain = isOffBallSprintCut ? 1.45 : 1.0;
        const aCent = clampScalar(
          (headingErr / Math.max(dt, 0.014)) * curSpd * catchBallTurnMult * carveGain * Math.max(0.80, codLateralMult),
          -turnAuthority * 0.99,
          turnAuthority * 0.99
        );
        const aTanMax = Math.sqrt(Math.max(0, turnAuthority * turnAuthority - aCent * aCent));
        const rawATan =
          curSpd >= cappedTargetSpeed
            ? (cappedTargetSpeed - curSpd) / Math.max(dt, 0.58)
            : (morinAsympSpeed - curSpd) / tauMorin;
        const aTan = clampScalar(rawATan, -aTanMax * 0.78, aTanMax);
        reqAx = vHatX * aTan + nHatX * aCent;
        reqAz = vHatZ * aTan + nHatZ * aCent;
      } else {
        // Real-Life Sharp Cut Turn (> 27.5 deg or off-ball sprint cut > 17 deg or latched cutEntrySpeed):
        // Decompose into (1) rapid outside-cleat cancellation of old perpendicular/reverse drift + (2) crisp exit drive!
        const stepDt = Math.max(dt, 0.014);
        const angleCut01 =
          rt.cutEntrySpeed[slot] > 0
            ? 1.0
            : clampScalar((Math.max(absErr, player.brakingCutTimer > 0 ? 1.25 : absErr) - 0.36) / (Math.PI * 0.5 - 0.36), 0.0, 1.0);
        const entryRefSpeed = rt.cutEntrySpeed[slot] > 0 ? rt.cutEntrySpeed[slot] : curSpd;
        const cornerRetention = Math.min(
          0.95,
          0.84 -
            angleCut01 * 0.25 +
            (isCatchingBallTurn ? 0.08 : 0) +
            (isOffBallSprintCut ? 0.07 : isOffBallCodCut ? 0.04 : isCarrierHeavyCut ? -0.02 : 0)
        );
        const desiredCornerSpeed = Math.min(
          cappedTargetSpeed,
          fwdSpeedAlongNew < -0.15
            ? Math.max(2.65, entryRefSpeed * (isCatchingBallTurn ? 0.68 : isOffBallCodCut ? 0.64 : 0.60))
            : Math.max(Math.min(cappedTargetSpeed, 2.25), entryRefSpeed * cornerRetention)
        );
        // 1. Kill perpendicular slide rapidly with outside-cleat lateral grip inside physical friction circle!
        const carrierCutGrip = codLateralMult;
        const sprintLatCutBoost = isOffBallSprintCut ? 1.65 : 1.0;
        const maxLatCancel =
          maxTractionAccel * catchBallTurnMult * carrierCutGrip * offBallCutTractionBoost * sprintLatCutBoost * freezeTurnDamp;
        let aLatX = 0;
        let aLatZ = 0;
        if (latVelSpd > 1e-4) {
          const killLat = Math.min(latVelSpd / stepDt, maxLatCancel);
          aLatX = -(latVelX / latVelSpd) * killLat;
          aLatZ = -(latVelZ / latVelSpd) * killLat;
        }
        // 2. Reverse-brake if moving opposite, otherwise crisp cut-exit push up to desiredCornerSpeed (NEVER above cappedTargetSpeed!)
        const exitDriveBoost = isCatchingBallTurn ? 1.55 : isOffBallSprintCut ? 1.52 : isOffBallCodCut ? 1.24 : isCarrierHeavyCut ? 0.92 : 1.08;
        const maxAlongAccel =
          fwdSpeedAlongNew < 0
            ? maxTractionAccel * 2.85 * catchBallTurnMult * carrierCutGrip * freezeTurnDamp
            : maxTractionAccel * 2.35 * exitDriveBoost * freezeTurnDamp;
        const alongTau =
          (fwdSpeedAlongNew < 0 ? 0.014 : 0.021) /
          (isCatchingBallTurn ? 1.58 : isOffBallSprintCut ? 1.50 : isOffBallCodCut ? 1.24 : isCarrierHeavyCut ? 0.94 : 1.08);
        const aAlong = clampScalar(
          (desiredCornerSpeed - fwdSpeedAlongNew) / alongTau,
          -maxTractionAccel * 2.05 * catchBallTurnMult * carrierCutGrip * freezeTurnDamp,
          maxAlongAccel
        );
        reqAx = aLatX + normDirX * aAlong;
        reqAz = aLatZ + normDirZ * aAlong;
        const rawMag = Math.hypot(reqAx, reqAz);
        if (rawMag > turnAuthority && rawMag > 1e-5) {
          const s = turnAuthority / rawMag;
          reqAx *= s;
          reqAz *= s;
        }
      }
    } else {
      // Straight / aligned Morin-Samozino force-velocity acceleration: dv/dt = (v_asymp - v) / tau_morin
      const fwdSpeedAlongNew = curVx * normDirX + curVz * normDirZ;
      const latDriftX = curVx - normDirX * fwdSpeedAlongNew;
      const latDriftZ = curVz - normDirZ * fwdSpeedAlongNew;
      const aFwd =
        fwdSpeedAlongNew < 0
          ? maxTractionAccel * freezeTurnDamp
          : fwdSpeedAlongNew >= cappedTargetSpeed
            ? (cappedTargetSpeed - fwdSpeedAlongNew) / Math.max(dt, 0.58)
            : (morinAsympSpeed - fwdSpeedAlongNew) / tauMorin;
      const latKillRate = 30.0 * freezeTurnDamp;
      reqAx = normDirX * aFwd - latDriftX * latKillRate;
      reqAz = normDirZ * aFwd - latDriftZ * latKillRate;
    }

    fDriveX = player.massKg * reqAx + fResistX;
    fDriveZ = player.massKg * reqAz + fResistZ;
    const driveMag = Math.hypot(fDriveX, fDriveZ);
    const resistMag = Math.hypot(fResistX, fResistZ);
    const forceCap = player.massKg * effectiveTractionLimit + resistMag;

    if (driveMag > forceCap && driveMag > 1e-5) {
      const scale = forceCap / driveMag;
      fDriveX *= scale;
      fDriveZ *= scale;
    }

    const whipTargetYaw = inKickFollowThrough ? rt.pelvisWhipLeadYaw[slot] : desiredPelvisYaw;
    const pelvisYawGap = Math.abs(wrapAngleRad(whipTargetYaw - player.pelvisYaw));
    const sharpPivotGapThresh =
      rt.isBallCarrier22[slot] === 1 ||
      rt.pendingKickActive[slot] === 1 ||
      player.brakingCutTimer > 0 ||
      rt.cutEntrySpeed[slot] > 0
        ? 0.34
        : 0.42;
    const isGenuineSharpPivot =
      !inKickFollowThrough &&
      (pelvisYawGap > sharpPivotGapThresh ||
        (pelvisYawGap > 0.18 && (rt.cutEntrySpeed[slot] > 0 || rt.pelvisWhipTimer[slot] > 0)) ||
        rt.microHopTimer[slot] > 0 ||
        rt.outerBrakeTimer[slot] > 0 ||
        rt.crossoverTimer[slot] > 0);
    stepPelvisHeadingTorque(
      player,
      whipTargetYaw,
      curSpd,
      dt,
      isGenuineSharpPivot,
      rt,
      live
    );
  } else {
    // Active Cleat Stopping Braking Force (no movement input)
    rt.cutEntrySpeed[slot] = 0;
    if (curSpd <= 0.28) {
      player.vel.x = 0;
      player.vel.z = 0;
      player.accel.x = 0;
      player.accel.z = 0;
      if (Math.abs(wrapAngleRad(desiredPelvisYaw - player.pelvisYaw)) > 0.015) {
        stepPelvisHeadingTorque(player, desiredPelvisYaw, 0, dt, false, rt);
      } else {
        player.pelvisYawVel *= Math.exp(-22 * dt);
        if (Math.abs(player.pelvisYawVel) < 0.02) player.pelvisYawVel = 0;
        player.turnRate = player.pelvisYawVel;
      }
      player.centripetalLean *= Math.exp(-16 * dt);
      if (Math.abs(player.centripetalLean) < 0.002) player.centripetalLean = 0;
      return 0;
    }

    const stopDecelScale = clampScalar((maxTractionAccel * 1.0 * Math.max(dt, 0.012)) / Math.max(0.01, curSpd), 0.12, 0.96);
    const exactStopAx = (-curVx / Math.max(dt, 0.012)) * stopDecelScale;
    const exactStopAz = (-curVz / Math.max(dt, 0.012)) * stopDecelScale;
    fDriveX = player.massKg * exactStopAx + fResistX;
    fDriveZ = player.massKg * exactStopAz + fResistZ;
    stepPelvisHeadingTorque(player, desiredPelvisYaw, curSpd, dt, false, rt);
  }

  // Newtonian CoM Horizontal Acceleration: a = (F_drive - F_resist) / massKg
  let ax = (fDriveX - fResistX) / player.massKg;
  let az = (fDriveZ - fResistZ) / player.massKg;

  // Enforce Physical Turf Friction Circle: single-stance sprints & <=100 deg cuts stay strictly inside mu_eff * g,
  // while >100 deg dual-cleat plant-and-cut reversals (brakingCutTimer > 0) or +50% off-ball ball-catch cuts apply rapid cleat-bite redirection
  const curHeadingForCap = curSpd > 0.35 ? Math.atan2(curVz, curVx) : 0;
  const turnErrForCap =
    hasInput && curSpd > 0.35
      ? Math.abs(wrapAngleRad(Math.atan2(normDirZ, normDirX) - curHeadingForCap))
      : 0;
  const isCancellingReverseDrift =
    hasInput && curSpd > 0.5 && curVx * normDirX + curVz * normDirZ < -0.15;
  const isCatchBallActiveCut =
    hasInput &&
    rt.isCatchingBallTurn22[slot] === 1 &&
    rt.isBallCarrier22[slot] === 0 &&
    player.kickTimer <= 0 &&
    player.headerTimer <= 0 &&
    rt.pendingKickActive[slot] === 0 &&
    curSpd > 0.35 &&
    turnErrForCap > 0.12;
  const isOffBallSprintCutCap =
    hasInput &&
    player.isSprinting &&
    rt.isBallCarrier22[slot] === 0 &&
    player.kickTimer <= 0 &&
    player.headerTimer <= 0 &&
    rt.pendingKickActive[slot] === 0 &&
    curSpd > 2.4 &&
    turnErrForCap > 0.20;
  const isCarrierHeavyCutCap =
    hasInput &&
    rt.isBallCarrier22[slot] === 1 &&
    curSpd > 5.05 &&
    turnErrForCap > 0.30;
  const finalTractionCap =
    player.brakingCutTimer > 0 || isCancellingReverseDrift
      ? maxTractionAccel * (isCatchBallActiveCut ? 2.95 : 2.65)
      : isCatchBallActiveCut
        ? maxTractionAccel * 1.95
        : isOffBallSprintCutCap
          ? maxTractionAccel * clampScalar(1.98 + Math.min(turnErrForCap, 1.57) * 0.34, 1.98, 2.50)
          : isCarrierHeavyCutCap
            ? maxTractionAccel * 0.92
            : maxTractionAccel;
  const aMag = Math.hypot(ax, az);
  if (aMag > finalTractionCap && aMag > 1e-6) {
    const clampScale = finalTractionCap / aMag;
    ax *= clampScale;
    az *= clampScale;
  }

  // Decompose into longitudinal and lateral/centripetal components for body banking
  let aLateral = 0;
  if (curSpd > 0.35) {
    const vHatX = curVx / curSpd;
    const vHatZ = curVz / curSpd;
    aLateral = ax * -vHatZ + az * vHatX;

    if (Math.abs(aLateral) > maxTractionAccel * 0.82 && curSpd > 5.0) {
      const latSign = Math.sign(aLateral);
      player.comVelX += vHatZ * latSign * 0.14 * dt;
      player.comVelZ += -vHatX * latSign * 0.14 * dt;
    }
  }

  // Integrate CoM Velocity
  const nextVx = curVx + ax * dt;
  const nextVz = curVz + az * dt;

  if (
    !hasInput &&
    (nextVx * curVx + nextVz * curVz <= 0.02 || Math.hypot(nextVx, nextVz) <= 0.24)
  ) {
    player.vel.x = 0;
    player.vel.z = 0;
    player.accel.x = 0;
    player.accel.z = 0;
  } else {
    player.vel.x = nextVx;
    player.vel.z = nextVz;
    player.accel.x = ax;
    player.accel.z = az;
  }

  curVx = player.vel.x;
  curVz = player.vel.z;
  curSpd = Math.hypot(curVx, curVz);

  // Rigid Upright Centripetal Banking Lean Angle (only when actively carving/turning at speed, never during straight stopping!)
  const pelvisRightX = -Math.sin(player.pelvisYaw);
  const pelvisRightZ = Math.cos(player.pelvisYaw);
  const pelvisLatAccel = player.accel.x * pelvisRightX + player.accel.z * pelvisRightZ;
  const activeCarveWeight =
    hasInput || player.brakingCutTimer > 0
      ? clampScalar((curSpd - 0.9) / 2.2, 0, 1)
      : 0;
  const targetLean =
    activeCarveWeight > 0.01
      ? clampScalar(
          Math.atan2(pelvisLatAccel, GRAVITY) * 0.56 * activeCarveWeight,
          -MAX_CENTRIPETAL_LEAN_RAD,
          MAX_CENTRIPETAL_LEAN_RAD
        )
      : 0;
  const leanK = 1 - Math.exp((targetLean === 0 ? -20.0 : -24.0) * dt);
  player.centripetalLean += (targetLean - player.centripetalLean) * leanK;
  if (targetLean === 0 && Math.abs(player.centripetalLean) < 0.002) {
    player.centripetalLean = 0;
  }

  const avgSpd = 0.5 * (curSpd + Math.hypot(player.vel.x, player.vel.z));
  const driveMag = hasInput || player.brakingCutTimer > 0 ? Math.hypot(fDriveX, fDriveZ) : 0;
  return driveMag * avgSpd * dt;
}

// ============================================================================
// TASK 4: TRI-PARTITE ANGULAR DECOUPLING + PELVIS-FIRST WHIP & COILED THORACIC SNAP
// ============================================================================

/**
 * Torque-limited Pelvis Heading (`pelvisYaw`) spring-damper solver.
 * Pelvis-First Whip & Micro-Hop Direction Reset bypass slow rotational lag by snapping
 * hip & chest orientation ~100ms ahead of leg cycle completion.
 */
export function stepPelvisHeadingTorque(
  player: PlayerState,
  desiredPelvisYaw: number,
  groundSpeed: number,
  dt: number,
  isPlantCut: boolean,
  rtIn?: RealismRuntime,
  liveIn?: PlayerLiveSkills
): void {
  const rt = rtIn !== undefined ? rtIn : getOrCreatePlayerRealismRuntime(player);
  const slot = getPlayerSlot(player);
  const live = liveIn !== undefined ? liveIn : readLiveSkillsZeroGC(player);

  const inKickFollowThrough = player.kickTimer > 0.05 || player.headerTimer > 0.05;
  const isInKickAction =
    player.kickTimer > 0 ||
    player.headerTimer > 0 ||
    player.trapTimer > 0 ||
    player.slideTimer > 0 ||
    player.diveTimer > 0;
  const isActivePivotSnap = isPlantCut && !inKickFollowThrough;
  const isQueuedPassPivot = isActivePivotSnap && rt.pendingKickActive[slot] === 1;

  const targetYaw = wrapAngleRad(desiredPelvisYaw);
  const err = wrapAngleRad(targetYaw - player.pelvisYaw);
  const absErr = Math.abs(err);
  const inWhip = isPlantCut || absErr > 0.35 || rt.pelvisWhipTimer[slot] > 0 || rt.microHopTimer[slot] > 0;
  const freezeDamp = live.defenderFreezeTimer > 0 ? 0.42 : 1.0;

  // Anti-Spin Upgrade #1 — Low-speed & settled deadband eliminates idle micro-pirouettes and jitter
  const settleEps =
    groundSpeed < 0.35 && player.settledAtTarget
      ? 0.055
      : groundSpeed < 0.70
        ? 0.036
        : 0.014;
  if (absErr < settleEps && Math.abs(player.pelvisYawVel) < 0.78) {
    player.pelvisYaw = targetYaw;
    player.pelvisYawVel = 0;
    player.facing = player.pelvisYaw;
    player.turnRate = 0;
    rt.turnSignLatch22[slot] = 0;
    rt.turnLatchTimer22[slot] = 0;
    rt.prevTurnSign22[slot] = 0;
    return;
  }

  // Anti-Spin Upgrade #2 — Strict +-180 deg seam hysteresis latch (only triggers near 150-180 deg and releases below 137 deg so non-reversing turns always take the shortest path!)
  if (absErr < 1.50) {
    rt.turnSignLatch22[slot] = 0;
    rt.turnLatchTimer22[slot] = 0;
  } else if (absErr > 2.62) {
    if (rt.turnSignLatch22[slot] === 0 || rt.turnLatchTimer22[slot] <= 0) {
      const initSign =
        Math.abs(player.pelvisYawVel) > 0.45
          ? Math.sign(player.pelvisYawVel)
          : rt.prevTurnSign22[slot] !== 0
            ? rt.prevTurnSign22[slot]
            : err >= 0
              ? 1
              : -1;
      rt.turnSignLatch22[slot] = initSign >= 0 ? 1 : -1;
    }
    rt.turnLatchTimer22[slot] = 0.20;
  }

  const isOffBall = rt.isBallCarrier22[slot] === 0 && !isInKickAction;
  // +50% sharper & faster turning strictly to catch/intercept the ball off-ball (NEVER for kicking or queued pass pivots!)
  const isCatchingBallTurn =
    rt.isCatchingBallTurn22[slot] === 1 &&
    isOffBall &&
    !isQueuedPassPivot &&
    !inKickFollowThrough &&
    player.kickTimer <= 0 &&
    player.headerTimer <= 0 &&
    rt.pendingKickActive[slot] === 0;
  const catchTurnRateMult = isCatchingBallTurn ? 1.15 : 1.0;
  const catchTurnAccelMult = isCatchingBallTurn ? 3.2 : 1.0;

  const effortTurnScale =
    inKickFollowThrough
      ? 0.24
      : isActivePivotSnap
        ? 1.0
        : player.plantTimer > 0 || player.kickTimer > 0 || player.headerTimer > 0
          ? 0.88
          : player.trapTimer > 0
            ? 0.98
            : 1.0;
  const lowSpeedPoiseScale =
    !isActivePivotSnap && groundSpeed < 1.2 && (player.stumbleTimer > 0.04 || player.jostleImpulse > 0.25) ? 0.65 : 1.0;
  const speedDamp = isOffBall
    ? clampScalar(1.0 - (groundSpeed / 36.0) * 0.06, 0.92, 1.0)
    : inWhip
    ? clampScalar(1.0 - (groundSpeed / 32.0) * 0.08, 0.90, 1.0)
    : clampScalar(1.0 - (groundSpeed / 28.0) * 0.10, 0.88, 1.0);

  // Only keep latched turn direction while genuinely near +-PI (absErr > 2.40 rad / 137 deg)
  const latchedSign = absErr > 2.40 && rt.turnLatchTimer22[slot] > 0 ? rt.turnSignLatch22[slot] : 0;
  const turnDir = latchedSign !== 0 ? latchedSign : (err >= 0 ? 1 : -1);
  const effectiveErr =
    latchedSign !== 0 && Math.sign(err) !== latchedSign && absErr > 0.01
      ? Math.PI * 2 - absErr
      : absErr;

  // Micro-chatter damper strictly on rapid <= 44 deg AI steering wobble (never blocks genuine >= 45 deg cuts or first reversals!)
  let chatterDamp = 1.0;
  const prevTurnSign = rt.prevTurnSign22[slot];
  if (
    prevTurnSign !== 0 &&
    turnDir !== prevTurnSign &&
    player.brakingCutTimer <= 0 &&
    !isQueuedPassPivot
  ) {
    if (rt.turnReversalCooldown22[slot] > 0 && effectiveErr < 0.78) {
      chatterDamp = 0.10;
      player.pelvisYawVel *= 0.10;
    }
    rt.turnReversalCooldown22[slot] = 0.28;
  }
  if (
    rt.turnReversalCooldown22[slot] > 0 &&
    !isQueuedPassPivot &&
    player.brakingCutTimer <= 0 &&
    effectiveErr < 0.72
  ) {
    chatterDamp = Math.min(chatterDamp, 0.12);
  }
  rt.prevTurnSign22[slot] = turnDir;

  const isIdleNonPivot = !isActivePivotSnap && !isQueuedPassPivot && groundSpeed < 0.85 && absErr < 1.35;
  // Off-ball athletes pivot sharply unencumbered (up to 9.55 rad/s), while high-speed ball carriers (> 4.90 m/s)
  // execute crisp dribble cuts up to 7.66 rad/s (retaining >= 1.24x off-ball advantage & full speed <= 4.90 m/s)
  const isCarrierControlledTurn = !isOffBall && !isQueuedPassPivot && !inKickFollowThrough && groundSpeed > 4.90;
  const isOffBallSprintTurn =
    isOffBall && !isQueuedPassPivot && !inKickFollowThrough && player.isSprinting && groundSpeed > 2.4 && absErr > 0.18;
  const rawRateCap =
    (inKickFollowThrough
      ? 3.85
      : isQueuedPassPivot
        ? 11.2
        : isActivePivotSnap || isOffBallSprintTurn
          ? isCarrierControlledTurn
            ? 7.66
            : 9.52
          : isIdleNonPivot
            ? 7.2
            : isCarrierControlledTurn
              ? inWhip
                ? 7.66
                : 7.45
              : inWhip
                ? 8.35
                : 8.05) * catchTurnRateMult;
  const absRateCap = isQueuedPassPivot
    ? rawRateCap
    : Math.min(9.55, rawRateCap);
  const maxTurnRate =
    Math.min(
      absRateCap,
      (isQueuedPassPivot
        ? 11.2
        : isActivePivotSnap || isOffBallSprintTurn
          ? isCarrierControlledTurn
            ? 7.66
            : 9.52
          : isIdleNonPivot
            ? 7.2
            : isCarrierControlledTurn
              ? inWhip
                ? 7.66
                : 7.45
              : inWhip
                ? 8.35
                : 8.05) *
        catchTurnRateMult *
        (isActivePivotSnap || isOffBallSprintTurn ? 1.0 : speedDamp * live.pelvisWhipMult * freezeDamp * effortTurnScale * lowSpeedPoiseScale)
    ) * chatterDamp;
  const maxAngularAccel =
    (isQueuedPassPivot
      ? 168.0
      : isActivePivotSnap
        ? isCarrierControlledTurn
          ? 212.0
          : 350.0
        : isOffBallSprintTurn
          ? 285.0
          : isIdleNonPivot
            ? 84.0
            : isCarrierControlledTurn
              ? inWhip
                ? 124.0
                : 108.0
              : inWhip
                ? 94.0
                : 86.0) *
    catchTurnAccelMult *
    (isActivePivotSnap || isOffBallSprintTurn ? freezeDamp : live.pelvisWhipMult * freezeDamp * effortTurnScale * lowSpeedPoiseScale) *
    chatterDamp;

  // Monotonic overdamped kinematic braking curve — zero overshoot, and smooth proportional tracking on small <14 deg wiggles
  const isReversingSpin = turnDir * player.pelvisYawVel < 0 && effectiveErr > 0.20;
  const effTurnAccel = isReversingSpin ? maxAngularAccel * 1.48 : maxAngularAccel;
  const brakingVel = Math.sqrt(2.0 * effTurnAccel * 0.90 * effectiveErr);
  const smoothMicroCap =
    !isActivePivotSnap && !isQueuedPassPivot && !inWhip && !isCatchingBallTurn && effectiveErr < 0.24
      ? effectiveErr * 8.5
      : maxTurnRate;
  const desiredSpeed = Math.min(maxTurnRate, smoothMicroCap, brakingVel, effectiveErr / Math.max(dt, 0.010));
  const targetVel = turnDir * desiredSpeed;

  const dv = targetVel - player.pelvisYawVel;
  const maxDv = effTurnAccel * dt;
  player.pelvisYawVel = clampScalar(
    player.pelvisYawVel + clampScalar(dv, -maxDv, maxDv),
    -maxTurnRate,
    maxTurnRate
  );

  let stepAngle = player.pelvisYawVel * dt;
  if (Math.sign(stepAngle) === turnDir && Math.abs(stepAngle) >= effectiveErr) {
    stepAngle = turnDir * effectiveErr;
    player.pelvisYawVel = 0;
  }
  player.pelvisYaw = wrapAngleRad(player.pelvisYaw + stepAngle);
  player.facing = player.pelvisYaw;
  player.turnRate = player.pelvisYawVel;
}

/**
 * Updates decoupled Upper-Torso Twist (`torsoYaw`, clamped ±42°), Coiled Thoracic-Pelvic Whip,
 * Gap-Breach Acceleration seam detection, and Head-Scan Gimbal (`headYaw` ±65°, `headPitch` ±42°).
 */
export function stepTriPartiteTorsoAndHeadGimbal(
  player: PlayerState,
  ball: BallState,
  players: PlayerState[],
  hasBall: boolean,
  dt: number
): void {
  const rt = getOrCreatePlayerRealismRuntime(player);
  const slot = getPlayerSlot(player);

  // Lock sliding player's pelvis strictly feet-first along their slide trajectory (never twist backwards head-first!)
  if (player.slideTimer > 0 && (Math.abs(player.slideDirX) > 0.05 || Math.abs(player.slideDirZ) > 0.05)) {
    const slideYaw = Math.atan2(player.slideDirZ, player.slideDirX);
    player.pelvisYaw = slideYaw;
    player.facing = slideYaw;
    player.pelvisYawVel = 0;
    player.turnRate = 0;
    player.torsoYaw *= Math.exp(-16.0 * dt);
  } else {
    // Only reconcile explicit facing overrides during active kicks/headers/tackles/dives, capped smoothly so pelvis never spins wildly
    const facingDiff = wrapAngleRad(player.facing - player.pelvisYaw);
    const inExplicitAction =
      player.kickTimer > 0 ||
      player.headerTimer > 0 ||
      player.diveTimer > 0 ||
      player.trapTimer > 0;
    if (Math.abs(facingDiff) > 0.001) {
      if (inExplicitAction) {
        const maxActionSlew = (player.kickTimer > 0.05 ? 4.37 : 11.23) * dt;
        const stepYaw = clampScalar(facingDiff, -maxActionSlew, maxActionSlew);
        player.pelvisYaw = wrapAngleRad(player.pelvisYaw + stepYaw);
        player.facing = player.pelvisYaw;
        player.pelvisYawVel *= Math.exp(-18.0 * dt);
        player.turnRate = player.pelvisYawVel;
      } else {
        player.facing = player.pelvisYaw;
      }
    }
  }

  // Gap-Breach Acceleration Boost: detect sprinting player exploding through a < 4.2m seam between 2 defenders
  const pSpd = Math.hypot(player.vel.x, player.vel.z);
  if (
    player.isSprinting &&
    pSpd > 3.6 &&
    rt.gapBreachCooldown[slot] <= 0 &&
    player.role !== PlayerRole.GK
  ) {
    const vDirX = player.vel.x / pSpd;
    const vDirZ = player.vel.z / pSpd;
    let leftOpp: PlayerState | null = null;
    let rightOpp: PlayerState | null = null;
    let bestLeftLat = 4.2;
    let bestRightLat = 4.2;

    for (let i = 0; i < players.length; i++) {
      const opp = players[i];
      if (opp.team === player.team || opp.role === PlayerRole.GK) continue;
      const rx = opp.pos.x - player.pos.x;
      if (rx > 4.5 || rx < -4.5) continue;
      const rz = opp.pos.z - player.pos.z;
      if (rz > 4.5 || rz < -4.5) continue;
      const fwd = rx * vDirX + rz * vDirZ;
      if (fwd < -0.4 || fwd > 4.2) continue;
      const lat = -rx * vDirZ + rz * vDirX;
      const absLat = Math.abs(lat);
      if (absLat > 2.4) continue;
      if (lat >= 0 && absLat < bestLeftLat) {
        bestLeftLat = absLat;
        leftOpp = opp;
      } else if (lat < 0 && absLat < bestRightLat) {
        bestRightLat = absLat;
        rightOpp = opp;
      }
    }

    if (leftOpp && rightOpp) {
      const seamWidth = Math.hypot(
        leftOpp.pos.x - rightOpp.pos.x,
        leftOpp.pos.z - rightOpp.pos.z
      );
      if (seamWidth >= 1.35 && seamWidth <= 4.25) {
        rt.gapBreachTimer[slot] = 0.65;
        rt.gapBreachCooldown[slot] = 1.85;
        const midX = 0.5 * (leftOpp.pos.x + rightOpp.pos.x);
        const midZ = 0.5 * (leftOpp.pos.z + rightOpp.pos.z);
        pushKineticPitchEventZeroGC(
          rt,
          KineticPitchVfxKind.TACTICAL_ARC,
          player.pos.x,
          player.pos.z,
          Math.atan2(vDirZ, vDirX),
          seamWidth * 0.45,
          0.42,
          0x34d399,
          midX + vDirX * 2.2,
          midZ + vDirZ * 2.2
        );
      }
    }
  }

  const dxBall = ball.pos.x - player.pos.x;
  const dzBall = ball.pos.z - player.pos.z;
  const distBall = Math.hypot(dxBall, dzBall);
  const worldAngleToBall = distBall > 0.08 ? Math.atan2(dzBall, dxBall) : player.pelvisYaw;

  // Locate marked opponent (zero-GC linear scan) so defenders realistically watch both ball and opponent they defend
  let markedOpp: PlayerState | null = null;
  if (player.trackedOpponentId) {
    for (let i = 0; i < players.length; i++) {
      if (players[i].id === player.trackedOpponentId) {
        markedOpp = players[i];
        break;
      }
    }
  }
  const worldAngleToMarked =
    markedOpp !== null
      ? Math.atan2(markedOpp.pos.z - player.pos.z, markedOpp.pos.x - player.pos.x)
      : worldAngleToBall;
  const distMarked =
    markedOpp !== null
      ? Math.hypot(markedOpp.pos.x - player.pos.x, markedOpp.pos.z - player.pos.z)
      : 999;

  // 1. Desired Upper-Torso Twist relative to Pelvis (±42° max) + Coiled Thoracic-Pelvic Whip
  let desiredTorsoTwist = rt.thoracicCoil[slot];

  if (player.shielding > 0.12 && hasBall) {
    // Interpose near shoulder / back cleanly between rival and far-foot ball
    const relRival = wrapAngleRad(player.shieldRivalAngle - player.pelvisYaw);
    const rivalSide = Math.sin(relRival) >= 0 ? 1 : -1;
    const behindWeight = Math.cos(relRival) < -0.15 ? 0.88 : 1.05;
    desiredTorsoTwist += clampScalar(
      -rivalSide * (0.40 + player.shielding * 0.30) * behindWeight,
      -MAX_TORSO_TWIST_RAD,
      MAX_TORSO_TWIST_RAD
    );
  } else if (
    !hasBall &&
    rt.armCoverMode22[slot] === ArmCoverMode.LOOSE_BALL_SCREEN &&
    rt.armCoverIntensity22[slot] > 0.14
  ) {
    // Off-ball loose-ball body screen: turn upper shoulder subtly across rival's inside lane
    const relScreenRival = wrapAngleRad(rt.armCoverRivalAngle22[slot] - player.pelvisYaw);
    const screenSide = Math.sin(relScreenRival) >= 0 ? 1 : -1;
    desiredTorsoTwist += clampScalar(
      -screenSide * (0.28 + rt.armCoverIntensity22[slot] * 0.26),
      -MAX_TORSO_TWIST_RAD,
      MAX_TORSO_TWIST_RAD
    );
  } else if (hasBall && player.scanTimer > 0) {
    desiredTorsoTwist += clampScalar(
      Math.sin(player.scanPhase) * 0.34,
      -MAX_TORSO_TWIST_RAD,
      MAX_TORSO_TWIST_RAD
    );
  } else if (!hasBall && markedOpp !== null && distMarked < 9.5 && distBall > 6.0) {
    // Subtle upper-chest open angle while head turns do the primary ball-and-man tracking (no pelvis spin!)
    const relBall = wrapAngleRad(worldAngleToBall - player.pelvisYaw);
    const relMan = wrapAngleRad(worldAngleToMarked - player.pelvisYaw);
    const blendedRel = relBall * 0.68 + relMan * 0.32;
    desiredTorsoTwist += clampScalar(blendedRel * 0.24, -0.38, 0.38);
  } else if (!hasBall && distBall < 48) {
    const relBall = wrapAngleRad(worldAngleToBall - player.pelvisYaw);
    desiredTorsoTwist += clampScalar(relBall * 0.24, -0.38, 0.38);
  }
  desiredTorsoTwist = clampScalar(desiredTorsoTwist, -MAX_TORSO_TWIST_RAD, MAX_TORSO_TWIST_RAD);

  const kTorso = 140.0;
  const cTorso = 25.0;
  const torsoAcc =
    kTorso * (desiredTorsoTwist - player.torsoYaw) - cTorso * player.torsoYawVel;
  player.torsoYawVel += torsoAcc * dt;
  player.torsoYaw = clampScalar(
    player.torsoYaw + player.torsoYawVel * dt,
    -MAX_TORSO_TWIST_RAD,
    MAX_TORSO_TWIST_RAD
  );

  // 2. Head-First Ball Tracking (~86% of time) + Brief Surround Glances (0.18-0.24s every 1.4-2.3s)
  // Players turn their HEAD smoothly to watch the live ball and check surroundings briefly instead of spinning their body!
  const liveHead = readLiveSkillsZeroGC(player);
  player.nextHeadScanTimer -= dt * liveHead.headScanRateMult;
  if (player.activeHeadScanTimer > 0) {
    player.activeHeadScanTimer = Math.max(0, player.activeHeadScanTimer - dt);
  } else if (player.nextHeadScanTimer <= 0) {
    const pseudo = Math.abs(Math.sin(player.index * 12.9898 + ball.pos.x * 0.37 + ball.pos.z * 0.23));
    const highScanCadence =
      player.temperament === OffBallTemperament.CREATIVE_MAESTRO ||
      player.temperament === OffBallTemperament.VOCAL_CAPTAIN ||
      player.attitudeState === OffBallAttitude.PROWLING ||
      player.attitudeState === OffBallAttitude.URGENT_COVER;
    const scanMin = highScanCadence ? 1.25 : 1.55;
    const scanSpan = highScanCadence ? 0.65 : 0.85;
    player.nextHeadScanTimer = (scanMin + pseudo * scanSpan) / Math.max(0.75, liveHead.headScanRateMult);

    const torsoWorldYaw = wrapAngleRad(player.pelvisYaw + player.torsoYaw);
    let bestScanRelYaw = (player.index % 2 === 0 ? 1 : -1) * 0.48;
    let bestInterest = -Infinity;
    let bestMateX = player.pos.x;
    let bestMateZ = player.pos.z;
    const maxScanArc = Math.min(2.55, 1.9 * liveHead.headScanArcMult);

    // Defenders marking a runner briefly check their man's blindside shoulder run
    if (markedOpp !== null && distMarked < 13.0) {
      const relMarked = wrapAngleRad(worldAngleToMarked - torsoWorldYaw);
      bestScanRelYaw = clampScalar(relMarked, -MAX_HEAD_YAW_RAD, MAX_HEAD_YAW_RAD);
      bestInterest = 7.2;
      bestMateX = markedOpp.pos.x;
      bestMateZ = markedOpp.pos.z;
    } else {
      for (let i = 0; i < players.length; i++) {
        const other = players[i];
        if (other.id === player.id) continue;
        const d = Math.hypot(other.pos.x - player.pos.x, other.pos.z - player.pos.z);
        if (d < 4.2 || d > 26) continue;
        const ang = Math.atan2(other.pos.z - player.pos.z, other.pos.x - player.pos.x);
        const rel = wrapAngleRad(ang - torsoWorldYaw);
        if (Math.abs(rel) > maxScanArc) continue;
        const isDirectingMate =
          other.team === player.team &&
          other.gestureType >= BodyGestureType.DIRECT_TEAMMATE_SPACE &&
          other.gestureType <= BodyGestureType.CALM_HOLD_SHAPE;
        const isCloseMarker = other.team !== player.team && d < 6.5;
        const bonus =
          (isDirectingMate ? 8.5 : 0) +
          (isCloseMarker ? 5.4 : 0) +
          (other.team === player.team && other.callForBallTimer > 0 ? 6.0 : 0) +
          (hasBall && other.team === player.team ? 3.8 : 1.5) -
          d * 0.12;
        if (bonus > bestInterest) {
          bestInterest = bonus;
          bestScanRelYaw = clampScalar(rel, -MAX_HEAD_YAW_RAD, MAX_HEAD_YAW_RAD);
          bestMateX = other.pos.x;
          bestMateZ = other.pos.z;
        }
      }
    }

    // Never look away from an imminent ball within 9.5m or an aerial ball nearby — eyes stay locked on the ball!
    if (!(distBall < 9.5 || (ball.pos.y > 0.75 && distBall < 14.5))) {
      // Brief natural surround check (0.18s - 0.24s) before snapping gaze right back to the ball
      player.activeHeadScanTimer = 0.18 + pseudo * 0.06;
      player.headScanTargetYaw = bestScanRelYaw;
      if (hasBall && bestInterest > 3.5) {
        pushKineticPitchEventZeroGC(
          rt,
          KineticPitchVfxKind.TACTICAL_ARC,
          player.pos.x,
          player.pos.z,
          torsoWorldYaw + bestScanRelYaw,
          0.65,
          0.32,
          0x38bdf8,
          player.pos.x + (bestMateX - player.pos.x) * 0.32,
          player.pos.z + (bestMateZ - player.pos.z) * 0.32
        );
      }
    }
  }

  const torsoWorldYaw = wrapAngleRad(player.pelvisYaw + player.torsoYaw);
  let desiredHeadYaw = 0;
  let desiredHeadPitch = 0;

  if (player.scanTimer > 0 && distBall >= 8.5) {
    desiredHeadYaw = clampScalar(Math.sin(player.scanPhase) * 0.78, -MAX_HEAD_YAW_RAD, MAX_HEAD_YAW_RAD);
    desiredHeadPitch = -0.04;
  } else if (player.activeHeadScanTimer > 0 && distBall >= 9.0) {
    desiredHeadYaw = clampScalar(player.headScanTargetYaw, -MAX_HEAD_YAW_RAD, MAX_HEAD_YAW_RAD);
    desiredHeadPitch = -0.03 + Math.sin(player.activeHeadScanTimer * 18.0) * 0.015;
  } else if (distBall > 0.12 && distBall < 62) {
    // Primary behavior: crisp head-turn tracking onto the live ball (with 0.10s ocular velocity lead) across full ±76° cervical arc
    const leadT = clampScalar(distBall * 0.012, 0.02, 0.11);
    const leadDx = dxBall + ball.vel.x * leadT;
    const leadDz = dzBall + ball.vel.z * leadT;
    const leadAngle = leadDx * leadDx + leadDz * leadDz > 0.006 ? Math.atan2(leadDz, leadDx) : worldAngleToBall;
    const relBallToTorso = wrapAngleRad(leadAngle - torsoWorldYaw);
    desiredHeadYaw = clampScalar(relBallToTorso, -MAX_HEAD_YAW_RAD, MAX_HEAD_YAW_RAD);
    const eyeHeight = player.heightM * PLAYER_HEIGHT_SCALE * 0.88 + player.pos.y;
    const leadBallY = Math.max(0.11, ball.pos.y + ball.vel.y * (leadT * 0.65));
    const dyBall = leadBallY - eyeHeight;
    desiredHeadPitch = clampScalar(
      Math.atan2(dyBall, Math.max(0.42, distBall)) * 0.86,
      -MAX_HEAD_PITCH_RAD,
      MAX_HEAD_PITCH_RAD
    );
  }

  const kHead = 225.0;
  const cHead = 28.5;
  const headYawAcc = kHead * (desiredHeadYaw - player.headYaw) - cHead * player.headYawVel;
  const headPitchAcc =
    kHead * (desiredHeadPitch - player.headPitch) - cHead * player.headPitchVel;

  player.headYawVel += headYawAcc * dt;
  player.headPitchVel += headPitchAcc * dt;

  player.headYaw = clampScalar(
    player.headYaw + player.headYawVel * dt,
    -MAX_HEAD_YAW_RAD,
    MAX_HEAD_YAW_RAD
  );
  player.headPitch = clampScalar(
    player.headPitch + player.headPitchVel * dt,
    -MAX_HEAD_PITCH_RAD,
    MAX_HEAD_PITCH_RAD
  );
}

// ============================================================================
// TASK 3: CONTINUOUS STRIDE OSCILLATOR, DISCRETE CLEAT-PUSH & WORLD-LOCKED ANCHORING
// ============================================================================

/**
 * Velocity-dependent biomechanical full stride-cycle length (2 steps = 2π rad) in meters.
 */
export function computeFullStrideCycleLengthM(groundSpeed: number, heightM: number): number {
  // Horizontal foot positions & step spans scale with PLAYER_WIDTH_SCALE (world XZ rig scale).
  // Calibrated to exact human biomechanical cadence:
  //   Walk   (1.6 m/s) -> ~1.72m cycle (~1.86 steps/s, calm 100% grounded)
  //   Jog    (4.2 m/s) -> ~2.76m cycle (~3.04 steps/s, 182 spm athletic run)
  //   Sprint (9.5 m/s) -> ~4.63m cycle (~4.10 steps/s, elite pro sprinter)
  const statureScale = clampScalar(heightM / 1.82, 0.93, 1.07) * PLAYER_WIDTH_SCALE;
  const walkRunBlend = clampScalar((groundSpeed - 1.2) / 3.2, 0, 1);
  const sprintExt = clampScalar((groundSpeed - 5.0) / 6.0, 0, 1);
  const baseCycleLocal =
    1.12 +
    groundSpeed * (0.275 + walkRunBlend * 0.045 - sprintExt * 0.032) +
    sprintExt * 0.24;
  return clampScalar(
    baseCycleLocal * statureScale,
    1.18 * PLAYER_WIDTH_SCALE,
    4.65 * PLAYER_WIDTH_SCALE
  );
}

/**
 * Computes default standing neutral world-space foot coordinates under the player's hips.
 */
export function resetPlayerWorldFeetToNeutral(player: PlayerState): void {
  const hipHalfWidth = 0.135 * PLAYER_SCALE;
  const rightX = -Math.sin(player.pelvisYaw);
  const rightZ = Math.cos(player.pelvisYaw);

  player.leftFootWorldPos.x = player.pos.x - rightX * hipHalfWidth;
  player.leftFootWorldPos.y = 0;
  player.leftFootWorldPos.z = player.pos.z - rightZ * hipHalfWidth;

  player.rightFootWorldPos.x = player.pos.x + rightX * hipHalfWidth;
  player.rightFootWorldPos.y = 0;
  player.rightFootWorldPos.z = player.pos.z + rightZ * hipHalfWidth;

  player.leftFootInStance = true;
  player.rightFootInStance = true;
  player.stanceFoot = 'BOTH';
}

/**
 * Advances continuous speed-proportional stride oscillator (`dPhase/dt = 2π * |v| / strideLength(v)`),
 * enforces World-Locked Cleat Anchoring on planted cleats until exact toe-off, and fires
 * Discrete Cleat-Push Impulse Spikes + Piston-Drive Knee Punch lift during explosive acceleration.
 */
export function stepStrideOscillatorAndFootLocking(player: PlayerState, dt: number): void {
  const rt = getOrCreatePlayerRealismRuntime(player);
  const slot = getPlayerSlot(player);
  const surface = getPlayerSurfacePreset(player);

  const groundSpeed = Math.hypot(player.vel.x, player.vel.z);
  const airborne = player.pos.y > 0.08 || player.slideTimer > 0 || player.diveTimer > 0;

  const fwdX = Math.cos(player.pelvisYaw);
  const fwdZ = Math.sin(player.pelvisYaw);
  const rightX = -fwdZ;
  const rightZ = fwdX;

  const instability = player.balance < 0.65 ? (0.65 - player.balance) / 0.65 : 0;
  const crouchWidening = rt.predatorCrouch[slot] * 0.025;
  const recoveryStepX = player.comOffsetX * (0.42 + instability * 0.35);
  const recoveryStepZ = player.comOffsetZ * (0.42 + instability * 0.35);
  const baseHipHalfW = (0.128 + instability * 0.055 + crouchWidening) * PLAYER_WIDTH_SCALE;

  if (airborne) {
    rt.cleatAnchorSide[slot] = 0;
    player.leftFootInStance = false;
    player.rightFootInStance = false;
    player.stanceFoot = 'BOTH';
    player.leftFootWorldPos.x = player.pos.x - rightX * baseHipHalfW;
    player.leftFootWorldPos.y = player.pos.y;
    player.leftFootWorldPos.z = player.pos.z - rightZ * baseHipHalfW;
    player.rightFootWorldPos.x = player.pos.x + rightX * baseHipHalfW;
    player.rightFootWorldPos.y = player.pos.y;
    player.rightFootWorldPos.z = player.pos.z + rightZ * baseHipHalfW;
    return;
  }

  // Stationary / Cleat-Locked Double-Support Athletic Ready Stance (smoothly gathers out-of-balance wide split strides!)
  if (groundSpeed < 0.08 && player.brakingCutTimer <= 0) {
    rt.cleatAnchorSide[slot] = 0;
    const maxIdleDrift = 0.10 * PLAYER_WIDTH_SCALE;
    const readyStagger = 0.032 * PLAYER_WIDTH_SCALE;
    const readyLat = baseHipHalfW * 0.96;
    const neutralLX = player.pos.x - rightX * readyLat + fwdX * readyStagger + recoveryStepX;
    const neutralLZ = player.pos.z - rightZ * readyLat + fwdZ * readyStagger + recoveryStepZ;
    const neutralRX = player.pos.x + rightX * readyLat - fwdX * readyStagger + recoveryStepX;
    const neutralRZ = player.pos.z + rightZ * readyLat - fwdZ * readyStagger + recoveryStepZ;

    if (dt > 0) {
      const settleAlpha = 1.0 - Math.exp(-12.0 * dt);
      if (
        !player.leftFootInStance ||
        Math.hypot(player.leftFootWorldPos.x - neutralLX, player.leftFootWorldPos.z - neutralLZ) > 0.38 * PLAYER_WIDTH_SCALE
      ) {
        player.leftFootWorldPos.x = neutralLX;
        player.leftFootWorldPos.z = neutralLZ;
      } else {
        player.leftFootWorldPos.x += (neutralLX - player.leftFootWorldPos.x) * settleAlpha;
        player.leftFootWorldPos.z += (neutralLZ - player.leftFootWorldPos.z) * settleAlpha;
      }
      if (
        !player.rightFootInStance ||
        Math.hypot(player.rightFootWorldPos.x - neutralRX, player.rightFootWorldPos.z - neutralRZ) > 0.38 * PLAYER_WIDTH_SCALE
      ) {
        player.rightFootWorldPos.x = neutralRX;
        player.rightFootWorldPos.z = neutralRZ;
      } else {
        player.rightFootWorldPos.x += (neutralRX - player.rightFootWorldPos.x) * settleAlpha;
        player.rightFootWorldPos.z += (neutralRZ - player.rightFootWorldPos.z) * settleAlpha;
      }
    } else {
      if (
        !player.leftFootInStance ||
        Math.hypot(player.leftFootWorldPos.x - neutralLX, player.leftFootWorldPos.z - neutralLZ) > maxIdleDrift
      ) {
        player.leftFootWorldPos.x = neutralLX;
        player.leftFootWorldPos.z = neutralLZ;
      }
      if (
        !player.rightFootInStance ||
        Math.hypot(player.rightFootWorldPos.x - neutralRX, player.rightFootWorldPos.z - neutralRZ) > maxIdleDrift
      ) {
        player.rightFootWorldPos.x = neutralRX;
        player.rightFootWorldPos.z = neutralRZ;
      }
    }
    player.leftFootWorldPos.y = 0;
    player.rightFootWorldPos.y = 0;
    player.leftFootInStance = true;
    player.rightFootInStance = true;
    player.stanceFoot = 'BOTH';
    return;
  }

  // Compute smooth explosive first-sprint-steps envelope (peak across steps 1-3, smooth upright unfold on step 4)
  const launchRem = rt.sprintLaunchTimer[slot];
  const launchDurSafe = Math.max(0.55, rt.sprintLaunchDuration22[slot] || 0.90);
  let launchIntensity = 0;
  if (launchRem > 0 && player.isSprinting && groundSpeed > 0.35) {
    const launchProg = clampScalar(1.0 - launchRem / launchDurSafe, 0, 1);
    const unfoldU = clampScalar((launchProg - 0.45) / 0.55, 0, 1);
    const unfoldFade = 1.0 - unfoldU * unfoldU * (3.0 - 2.0 * unfoldU);
    launchIntensity = unfoldFade * clampScalar((groundSpeed - 0.35) / 1.4, 0, 1);
  }

  const statureScale = clampScalar((player.heightM || 1.82) / 1.82, 0.93, 1.07);
  const moveDirX = groundSpeed > 0.05 ? player.vel.x / groundSpeed : fwdX;
  const moveDirZ = groundSpeed > 0.05 ? player.vel.z / groundSpeed : fwdZ;
  const fwdAlign = moveDirX * fwdX + moveDirZ * fwdZ;
  const sideAlign = moveDirX * rightX + moveDirZ * rightZ;
  const sideMoveAmt = Math.abs(sideAlign);
  const latCadenceScale =
    1.0 - 0.36 * clampScalar((sideMoveAmt - 0.30) / 0.55, 0, 1) * clampScalar(1.0 - (groundSpeed - 3.8) / 2.2, 0, 1);

  // Aggressive explosive first sprint steps cover MORE ground cleanly within anatomical IK leg reach
  let fullCycleLen = computeFullStrideCycleLengthM(groundSpeed, player.heightM) * latCadenceScale;
  if (launchIntensity > 0.02) {
    fullCycleLen *= 1.0 + 0.08 * launchIntensity;
  } else if (rt.knockOnSurgeTimer[slot] > 0) {
    fullCycleLen *= 1.12;
  }

  const dPhase = ((Math.PI * 2.0 * groundSpeed) / Math.max(0.65, fullCycleLen)) * dt;
  player.stridePhase = (player.stridePhase + dPhase) % (Math.PI * 2.0);
  const phi = player.stridePhase;

  // Slightly wider athletic push-off track width on explosive launch steps 1-2 without breaking hip IK reach
  const launchHipWiden = launchIntensity * 0.026 * PLAYER_WIDTH_SCALE;
  const effHipHalfW = baseHipHalfW + launchHipWiden;

  const walk01 = clampScalar(1.0 - (groundSpeed - 1.8) / 1.4, 0, 1) * (1.0 - launchIntensity * 0.75);
  const run01 = Math.max(clampScalar((groundSpeed - 2.0) / 3.0, 0, 1), launchIntensity * 0.72);
  const sprintStrideRatio = clampScalar(
    Math.max(
      player.isSprinting ? (groundSpeed - 3.8) / 7.2 : 0,
      (groundSpeed - 5.2) / 6.8,
      launchIntensity * 0.58
    ),
    0,
    1
  );
  const isPivotingTurn =
    Math.abs(player.turnRate) > 2.0 ||
    player.brakingCutTimer > 0 ||
    rt.crossoverTimer[slot] > 0 ||
    rt.outerBrakeTimer[slot] > 0;

  // Stay strictly inside anatomical 2-bone leg reach so cleats NEVER over-extend into straight-leg splits or clip turf!
  const maxAnatomicalSpan =
    (0.385 + run01 * 0.08 + sprintStrideRatio * 0.065) *
    (1.0 + 0.04 * launchIntensity) *
    statureScale *
    PLAYER_WIDTH_SCALE;
  const effectiveMaxSpan = isPivotingTurn
    ? 0.38 * statureScale * PLAYER_WIDTH_SCALE
    : maxAnatomicalSpan;
  const stepReachFrac = 0.228 - run01 * 0.025 - sprintStrideRatio * 0.020 + launchIntensity * 0.018;
  const surgeReachMult =
    (rt.knockOnSurgeTimer[slot] > 0 ? 1.04 : 1.0) * (1.0 + 0.06 * launchIntensity);
  const onsetT = clampScalar((groundSpeed - 0.06) / 0.64, 0, 1);
  const lowSpeedStrideOnset = Math.max(
    launchIntensity * 0.85,
    onsetT * onsetT * (3.0 - 2.0 * onsetT)
  );
  const rawStepReach = clampScalar(
    fullCycleLen * stepReachFrac * surgeReachMult * (isPivotingTurn ? 0.78 : 1.0),
    (0.14 + 0.05 * launchIntensity) * statureScale * PLAYER_WIDTH_SCALE,
    effectiveMaxSpan * 0.78
  );
  const stepReach = rawStepReach * (0.18 + 0.82 * lowSpeedStrideOnset);

  // Authentic gait duty-factor: pure speed-gated sprint flight so low-speed players NEVER hover or plunge swing feet
  const sprintFlight01 = isPivotingTurn
    ? 0
    : clampScalar((groundSpeed - 5.2) / 6.8, 0, 1);
  const naturalGroundedFrac = clampScalar(
    (stepReach + effectiveMaxSpan * 0.94) / Math.max(0.55, 0.5 * fullCycleLen),
    0.42,
    1.0
  );
  const stanceFrac = 1.0 - sprintFlight01 * (1.0 - naturalGroundedFrac);
  const stanceArc = Math.PI * stanceFrac;
  const walkDoubleSupportArc = !isPivotingTurn ? walk01 * 0.16 * Math.PI : 0;

  const inRightHalfCycle = phi < Math.PI;
  const halfCycleSign = inRightHalfCycle ? 1 : -1;

  // Clear early-flight latch whenever below sprint-flight threshold, crossing half-cycles, or entering a fresh unplanted stance
  if (
    sprintFlight01 <= 0 ||
    (inRightHalfCycle && (rt.cleatAnchorSide[slot] === -2 || (!player.rightFootInStance && phi < stanceArc * 0.75))) ||
    (!inRightHalfCycle && (rt.cleatAnchorSide[slot] === 2 || (!player.leftFootInStance && phi - Math.PI < stanceArc * 0.75)))
  ) {
    if (Math.abs(rt.cleatAnchorSide[slot]) === 2) {
      rt.cleatAnchorSide[slot] = 0;
    }
  }

  let effRightStance = inRightHalfCycle && phi < stanceArc && rt.cleatAnchorSide[slot] !== 2;
  let effLeftStance = !inRightHalfCycle && phi - Math.PI < stanceArc && rt.cleatAnchorSide[slot] !== -2;

  // Natural walk double-support overlap: trailing foot stays planted briefly after front heel strikes!
  let leftTrailDoubleSupport = false;
  let rightTrailDoubleSupport = false;
  if (walkDoubleSupportArc > 0.02) {
    if (inRightHalfCycle && phi < walkDoubleSupportArc && player.leftFootInStance) {
      const trailDistL = Math.hypot(
        player.leftFootWorldPos.x - (player.pos.x - rightX * baseHipHalfW),
        player.leftFootWorldPos.z - (player.pos.z - rightZ * baseHipHalfW)
      );
      if (trailDistL <= effectiveMaxSpan * 1.06) {
        effLeftStance = true;
        leftTrailDoubleSupport = true;
      }
    } else if (!inRightHalfCycle && phi - Math.PI < walkDoubleSupportArc && player.rightFootInStance) {
      const trailDistR = Math.hypot(
        player.rightFootWorldPos.x - (player.pos.x + rightX * baseHipHalfW),
        player.rightFootWorldPos.z - (player.pos.z + rightZ * baseHipHalfW)
      );
      if (trailDistR <= effectiveMaxSpan * 1.06) {
        effRightStance = true;
        rightTrailDoubleSupport = true;
      }
    }
  }

  // Discrete Cleat-Push Impulse Spike on half-cycle alternation edge (with rich explosive launch turf kickback!)
  const prevToeSign = rt.prevStrideToeSign[slot];
  if (dt > 0 && prevToeSign !== 0 && prevToeSign !== halfCycleSign) {
    rt.cleatPushPulse[slot] = 1.0;
    const pushFoot = prevToeSign === -1 ? player.leftFootWorldPos : player.rightFootWorldPos;
    if (launchIntensity > 0.14 && groundSpeed > 0.85) {
      rt.sprintLaunchStepCount22[slot] = Math.min(6, rt.sprintLaunchStepCount22[slot] + 1);
      const spraySpd = 1.9 + launchIntensity * 0.95;
      pushVfxEventZeroGC(
        rt,
        surfaceTurfVfxKind(surface),
        pushFoot.x,
        0.035,
        pushFoot.z,
        -moveDirX * spraySpd + rightX * prevToeSign * 0.24,
        1.20 + launchIntensity * 0.28,
        -moveDirZ * spraySpd + rightZ * prevToeSign * 0.24,
        0.68 + launchIntensity * 0.18
      );
    } else if ((player.isSprinting || groundSpeed > 5.4) && groundSpeed > 3.6) {
      pushVfxEventZeroGC(
        rt,
        surfaceTurfVfxKind(surface),
        pushFoot.x,
        0.03,
        pushFoot.z,
        -moveDirX * 1.65,
        1.15,
        -moveDirZ * 1.65,
        0.54
      );
    }
  }
  rt.prevStrideToeSign[slot] = halfCycleSign;

  const anchorBase = slot * 2;
  const pistonLiftBoost = 1.0 + 0.24 * launchIntensity;
  const crossoverLatShift =
    rt.crossoverTimer[slot] > 0 ? rt.crossoverSign[slot] * 0.14 * PLAYER_WIDTH_SCALE : 0;

  // Early anatomical toe-off release into aerial flight ONLY when sprinting/fast-running and hip has passed
  // well ahead of the planted cleat (never unpins walking or calm jogging feet into mid-air!)
  if (effLeftStance && !leftTrailDoubleSupport && player.leftFootInStance && rt.cleatAnchorSide[slot] === -1) {
    const relLX = rt.cleatAnchorWorldXZ[anchorBase] - (player.pos.x - rightX * effHipHalfW);
    const relLZ = rt.cleatAnchorWorldXZ[anchorBase + 1] - (player.pos.z - rightZ * effHipHalfW);
    const distL = Math.hypot(relLX, relLZ);
    if (relLX * moveDirX + relLZ * moveDirZ < 0 && distL > effectiveMaxSpan * 1.04) {
      effLeftStance = false;
      rt.cleatAnchorSide[slot] = -2;
    }
  } else if (effRightStance && !rightTrailDoubleSupport && player.rightFootInStance && rt.cleatAnchorSide[slot] === 1) {
    const relRX = rt.cleatAnchorWorldXZ[anchorBase] - (player.pos.x + rightX * effHipHalfW);
    const relRZ = rt.cleatAnchorWorldXZ[anchorBase + 1] - (player.pos.z + rightZ * effHipHalfW);
    const distR = Math.hypot(relRX, relRZ);
    if (relRX * moveDirX + relRZ * moveDirZ < 0 && distR > effectiveMaxSpan * 1.04) {
      effRightStance = false;
      rt.cleatAnchorSide[slot] = 2;
    }
  }

  const effectiveStanceArc = stanceArc + walkDoubleSupportArc;
  const swingTotalArc = Math.max(0.35, Math.PI * 2.0 - effectiveStanceArc);
  const backSpanReach = Math.min(
    effectiveMaxSpan * 0.80,
    stepReach * (0.96 + run01 * 0.10 + sprintStrideRatio * 0.10 + launchIntensity * 0.10)
  );
  const lowSpeedLiftScale = Math.max(
    launchIntensity * 0.45,
    lowSpeedStrideOnset * Math.pow(clampScalar(groundSpeed / 1.9, 0.14, 1.0), 1.08)
  );
  // Gait-authentic foot swing clearance: calm low turf skim when walking, athletic heel fold when running/sprinting, higher knee-lift clearance on launch!
  const liftPeak =
    (0.085 + run01 * 0.145 + sprintStrideRatio * 0.21 + launchIntensity * 0.075) *
    pistonLiftBoost *
    PLAYER_HEIGHT_SCALE *
    lowSpeedLiftScale;
  const activePawBackAmp =
    (0.045 * run01 + 0.065 * sprintStrideRatio + 0.032 * launchIntensity) *
    statureScale *
    PLAYER_WIDTH_SCALE;

  // Decompose movement onto pelvis forward & lateral axes so sideways/diagonal shuffling
  // plants & recovers cleanly on each foot's anatomical side without ankles/shins crossing!
  const latShuffleBlend =
    clampScalar((sideMoveAmt - 0.25) / 0.45, 0, 1) * (1.0 - sprintStrideRatio);
  const sideTravelSign = sideAlign >= 0 ? 1 : -1;
  const latStepAmp = Math.min(stepReach, 0.26 * statureScale * PLAYER_WIDTH_SCALE) * (0.65 + 0.45 * sideMoveAmt);
  const minMidlineLat = 0.045 * PLAYER_WIDTH_SCALE;

  // LEFT FOOT: World-Locked Cleat Anchoring vs Asymmetric Athletic Swing Arc (non-crossing under sideways shuffles)
  if (effLeftStance) {
    if (leftTrailDoubleSupport) {
      // Hold trailing foot strictly at its existing planted world XZ during walk double-support weight transfer
      if (latShuffleBlend > 0.15) {
        const rAx = player.leftFootWorldPos.x - player.pos.x;
        const rAz = player.leftFootWorldPos.z - player.pos.z;
        const curLatL = rAx * rightX + rAz * rightZ;
        if (curLatL > -minMidlineLat) {
          const pushShift = -minMidlineLat - curLatL;
          player.leftFootWorldPos.x += rightX * pushShift;
          player.leftFootWorldPos.z += rightZ * pushShift;
        }
      }
      player.leftFootWorldPos.y = 0;
    } else {
      if (!player.leftFootInStance || rt.cleatAnchorSide[slot] !== -1) {
        const cutLead = player.brakingCutTimer > 0 || rt.outerBrakeTimer[slot] > 0 ? 1.04 : 1.0;
        const stdFwdL = fwdAlign * stepReach * cutLead;
        const stdLatL = -effHipHalfW + sideAlign * stepReach * cutLead;
        const shufLatL =
          sideTravelSign > 0
            ? -(effHipHalfW * 0.72)
            : -(effHipHalfW * 0.72 + latStepAmp);
        const targetFwdL = stdFwdL;
        let targetLatL = stdLatL * (1.0 - latShuffleBlend) + shufLatL * latShuffleBlend;
        if (latShuffleBlend > 0.15) targetLatL = Math.min(targetLatL, -minMidlineLat);
        let pinX = clampScalar(
          player.pos.x + fwdX * targetFwdL + rightX * targetLatL + recoveryStepX,
          -PITCH_HALF_L - 2,
          PITCH_HALF_L + 2
        );
        let pinZ = clampScalar(
          player.pos.z + fwdZ * targetFwdL + rightZ * targetLatL + recoveryStepZ,
          -PITCH_HALF_W - 2,
          PITCH_HALF_W + 2
        );
        if (latShuffleBlend > 0.15) {
          const curLatL = (pinX - player.pos.x) * rightX + (pinZ - player.pos.z) * rightZ;
          if (curLatL > -minMidlineLat) {
            const pushShift = -minMidlineLat - curLatL;
            pinX += rightX * pushShift;
            pinZ += rightZ * pushShift;
          }
        }
        rt.cleatAnchorWorldXZ[anchorBase] = pinX;
        rt.cleatAnchorWorldXZ[anchorBase + 1] = pinZ;
        rt.cleatAnchorSide[slot] = -1;
      } else if (latShuffleBlend > 0.15) {
        // Keep lateral stance cleat on its anatomical side if hip rotation or reversal tries to pull it across the right leg
        const rAx = rt.cleatAnchorWorldXZ[anchorBase] - player.pos.x;
        const rAz = rt.cleatAnchorWorldXZ[anchorBase + 1] - player.pos.z;
        const curLatL = rAx * rightX + rAz * rightZ;
        if (curLatL > -minMidlineLat) {
          const pushShift = -minMidlineLat - curLatL;
          rt.cleatAnchorWorldXZ[anchorBase] += rightX * pushShift;
          rt.cleatAnchorWorldXZ[anchorBase + 1] += rightZ * pushShift;
        }
      }
      // Rigidly hold exact world-locked (x, z) cleat coordinate until toe-off
      player.leftFootWorldPos.x = rt.cleatAnchorWorldXZ[anchorBase];
      player.leftFootWorldPos.z = rt.cleatAnchorWorldXZ[anchorBase + 1];
      player.leftFootWorldPos.y = 0;
    }
  } else {
    const elapsedSwingL =
      phi >= Math.PI
        ? Math.max(0, phi - (Math.PI + stanceArc))
        : Math.max(0, phi + (Math.PI - effectiveStanceArc));
    const swingU = clampScalar(elapsedSwingL / swingTotalArc, 0, 1);
    // C2 quintic smootherstep progression with late active ground-speed paw-back into exact stepReach touchdown
    const smoothSwingU = swingU * swingU * swingU * (swingU * (swingU * 6.0 - 15.0) + 10.0);
    const pawWindow = swingU > 0.62 ? Math.sin(((swingU - 0.62) / 0.38) * Math.PI) : 0;
    const swingOffset = -backSpanReach + smoothSwingU * (backSpanReach + stepReach) + pawWindow * activePawBackAmp;
    // Asymmetric vertical lift peaks around u=0.42 (early hamstring heel fold) and settles softly onto grass at u=1.0
    const uLiftSkew = Math.pow(swingU, 0.84);
    const crossWhip = Math.sin(swingU * Math.PI) * crossoverLatShift;
    const stdFwdL = fwdAlign * swingOffset;
    const stdLatL = -(effHipHalfW - crossWhip) + sideAlign * swingOffset;
    const shufLatL =
      sideTravelSign > 0
        ? -(effHipHalfW * 0.72 + (1.0 - smoothSwingU) * latStepAmp)
        : -(effHipHalfW * 0.72 + smoothSwingU * latStepAmp);
    let targetLatL = stdLatL * (1.0 - latShuffleBlend) + shufLatL * latShuffleBlend;
    if (latShuffleBlend > 0.15) targetLatL = Math.min(targetLatL, -minMidlineLat);
    let swingLX =
      player.pos.x +
      fwdX * stdFwdL +
      rightX * targetLatL +
      recoveryStepX * smoothSwingU;
    let swingLZ =
      player.pos.z +
      fwdZ * stdFwdL +
      rightZ * targetLatL +
      recoveryStepZ * smoothSwingU;
    if (latShuffleBlend > 0.15) {
      const curLatL = (swingLX - player.pos.x) * rightX + (swingLZ - player.pos.z) * rightZ;
      if (curLatL > -minMidlineLat) {
        const pushShift = -minMidlineLat - curLatL;
        swingLX += rightX * pushShift;
        swingLZ += rightZ * pushShift;
      }
    }
    player.leftFootWorldPos.x = swingLX;
    player.leftFootWorldPos.z = swingLZ;
    player.leftFootWorldPos.y = Math.pow(Math.max(0, Math.sin(uLiftSkew * Math.PI)), 1.18) * liftPeak;
  }

  // RIGHT FOOT: World-Locked Cleat Anchoring vs Asymmetric Athletic Swing Arc (non-crossing under sideways shuffles)
  if (effRightStance) {
    if (rightTrailDoubleSupport) {
      if (latShuffleBlend > 0.15) {
        const rAx = player.rightFootWorldPos.x - player.pos.x;
        const rAz = player.rightFootWorldPos.z - player.pos.z;
        const curLatR = rAx * rightX + rAz * rightZ;
        if (curLatR < minMidlineLat) {
          const pushShift = minMidlineLat - curLatR;
          player.rightFootWorldPos.x += rightX * pushShift;
          player.rightFootWorldPos.z += rightZ * pushShift;
        }
      }
      player.rightFootWorldPos.y = 0;
    } else {
      if (!player.rightFootInStance || rt.cleatAnchorSide[slot] !== 1) {
        const cutLead = player.brakingCutTimer > 0 || rt.outerBrakeTimer[slot] > 0 ? 1.04 : 1.0;
        const stdFwdR = fwdAlign * stepReach * cutLead;
        const stdLatR = effHipHalfW + sideAlign * stepReach * cutLead;
        const shufLatR =
          sideTravelSign > 0
            ? effHipHalfW * 0.72 + latStepAmp
            : effHipHalfW * 0.72;
        const targetFwdR = stdFwdR;
        let targetLatR = stdLatR * (1.0 - latShuffleBlend) + shufLatR * latShuffleBlend;
        if (latShuffleBlend > 0.15) targetLatR = Math.max(targetLatR, minMidlineLat);
        let pinX = clampScalar(
          player.pos.x + fwdX * targetFwdR + rightX * targetLatR + recoveryStepX,
          -PITCH_HALF_L - 2,
          PITCH_HALF_L + 2
        );
        let pinZ = clampScalar(
          player.pos.z + fwdZ * targetFwdR + rightZ * targetLatR + recoveryStepZ,
          -PITCH_HALF_W - 2,
          PITCH_HALF_W + 2
        );
        if (latShuffleBlend > 0.15) {
          const curLatR = (pinX - player.pos.x) * rightX + (pinZ - player.pos.z) * rightZ;
          if (curLatR < minMidlineLat) {
            const pushShift = minMidlineLat - curLatR;
            pinX += rightX * pushShift;
            pinZ += rightZ * pushShift;
          }
        }
        rt.cleatAnchorWorldXZ[anchorBase] = pinX;
        rt.cleatAnchorWorldXZ[anchorBase + 1] = pinZ;
        rt.cleatAnchorSide[slot] = 1;
      } else if (latShuffleBlend > 0.15) {
        const rAx = rt.cleatAnchorWorldXZ[anchorBase] - player.pos.x;
        const rAz = rt.cleatAnchorWorldXZ[anchorBase + 1] - player.pos.z;
        const curLatR = rAx * rightX + rAz * rightZ;
        if (curLatR < minMidlineLat) {
          const pushShift = minMidlineLat - curLatR;
          rt.cleatAnchorWorldXZ[anchorBase] += rightX * pushShift;
          rt.cleatAnchorWorldXZ[anchorBase + 1] += rightZ * pushShift;
        }
      }
      player.rightFootWorldPos.x = rt.cleatAnchorWorldXZ[anchorBase];
      player.rightFootWorldPos.z = rt.cleatAnchorWorldXZ[anchorBase + 1];
      player.rightFootWorldPos.y = 0;
    }
  } else {
    const elapsedSwingR =
      phi >= Math.PI
        ? Math.max(0, phi - Math.PI + (Math.PI - effectiveStanceArc))
        : Math.max(0, phi - stanceArc);
    const swingU = clampScalar(elapsedSwingR / swingTotalArc, 0, 1);
    const smoothSwingU = swingU * swingU * swingU * (swingU * (swingU * 6.0 - 15.0) + 10.0);
    const pawWindow = swingU > 0.62 ? Math.sin(((swingU - 0.62) / 0.38) * Math.PI) : 0;
    const swingOffset = -backSpanReach + smoothSwingU * (backSpanReach + stepReach) + pawWindow * activePawBackAmp;
    const uLiftSkew = Math.pow(swingU, 0.84);
    const crossWhip = Math.sin(swingU * Math.PI) * crossoverLatShift;
    const stdFwdR = fwdAlign * swingOffset;
    const stdLatR = effHipHalfW + crossWhip + sideAlign * swingOffset;
    const shufLatR =
      sideTravelSign > 0
        ? effHipHalfW * 0.72 + smoothSwingU * latStepAmp
        : effHipHalfW * 0.72 + (1.0 - smoothSwingU) * latStepAmp;
    let targetLatR = stdLatR * (1.0 - latShuffleBlend) + shufLatR * latShuffleBlend;
    if (latShuffleBlend > 0.15) targetLatR = Math.max(targetLatR, minMidlineLat);
    let swingRX =
      player.pos.x +
      fwdX * stdFwdR +
      rightX * targetLatR +
      recoveryStepX * smoothSwingU;
    let swingRZ =
      player.pos.z +
      fwdZ * stdFwdR +
      rightZ * targetLatR +
      recoveryStepZ * smoothSwingU;
    if (latShuffleBlend > 0.15) {
      const curLatR = (swingRX - player.pos.x) * rightX + (swingRZ - player.pos.z) * rightZ;
      if (curLatR < minMidlineLat) {
        const pushShift = minMidlineLat - curLatR;
        swingRX += rightX * pushShift;
        swingRZ += rightZ * pushShift;
      }
    }
    player.rightFootWorldPos.x = swingRX;
    player.rightFootWorldPos.z = swingRZ;
    player.rightFootWorldPos.y = Math.pow(Math.max(0, Math.sin(uLiftSkew * Math.PI)), 1.18) * liftPeak;
  }

  player.leftFootInStance = effLeftStance;
  player.rightFootInStance = effRightStance;
  player.stanceFoot =
    effLeftStance && effRightStance
      ? 'BOTH'
      : effLeftStance
        ? 'LEFT'
        : effRightStance
          ? 'RIGHT'
          : inRightHalfCycle
            ? 'RIGHT'
            : 'LEFT';
}

/**
 * Analytical 2-Bone Inverse Kinematics solver (Hip -> Knee -> Ankle) in Pelvis local space (zero GC!).
 * Exact law-of-cosines triangle solution for `thighLen = 0.460m`, `shinLen = 0.440m`, `soleHeight = 0.088m`
 * (+10% taller standing height achieved strictly through longer athletic legs).
 */
export function solveLegTwoBoneIKZeroGC(
  player: PlayerState,
  footWorldPos: Vec3,
  isLeft: boolean,
  inStance: boolean,
  pelvisLocalY: number,
  pelvisRollRx: number,
  hipLateralOffsetZ: number,
  pelvisYawRy = 0,
  pelvisPitchRz = 0,
  renderRootX = player.pos.x,
  renderRootZ = player.pos.z,
  renderPelvisYaw = player.pelvisYaw
): TwoBoneLegIKResult {
  const thighLen = 0.46;
  const shinLen = 0.44;
  // soleHeight = 0.112 keeps natural knee bend at pelvisY = 0.98 while PlayerMesh floor guard holds cleats visibly above grass
  const soleHeight = 0.112;

  const heightScale = clampScalar(player.heightM / 1.82, 0.93, 1.07);

  // Transform world foot contact point -> rig.root local space (cancelling rendered root position & yaw,
  // and dividing by root scale: horizontal X and Z by heightScale * PLAYER_WIDTH_SCALE, vertical Y by heightScale * PLAYER_HEIGHT_SCALE)
  const relWorldX = (footWorldPos.x - renderRootX) / (heightScale * PLAYER_WIDTH_SCALE);
  const relWorldY =
    (footWorldPos.y + soleHeight * heightScale * PLAYER_HEIGHT_SCALE) /
    (heightScale * PLAYER_HEIGHT_SCALE);
  const relWorldZ = (footWorldPos.z - renderRootZ) / (heightScale * PLAYER_WIDTH_SCALE);

  const cosYaw = Math.cos(renderPelvisYaw);
  const sinYaw = Math.sin(renderPelvisYaw);

  // Root local frame: +X is forward (cosYaw, sinYaw), +Z is right (-sinYaw, cosYaw)
  const rootLocalX = relWorldX * cosYaw + relWorldZ * sinYaw;
  const rootLocalY = relWorldY;
  const rootLocalZ = -relWorldX * sinYaw + relWorldZ * cosYaw;

  // Offset from pelvisGroup origin (0, pelvisLocalY, 0) & invert full 'XYZ' Euler (Rz(-rz) * Ry(-ry) * Rx(-rx))
  const pRelX = rootLocalX;
  const pRelY = rootLocalY - pelvisLocalY;
  const pRelZ = rootLocalZ;

  const cosR = Math.cos(-pelvisRollRx);
  const sinR = Math.sin(-pelvisRollRx);
  const cosPy = Math.cos(-pelvisYawRy);
  const sinPy = Math.sin(-pelvisYawRy);
  const cosPz = Math.cos(-pelvisPitchRz);
  const sinPz = Math.sin(-pelvisPitchRz);

  let effectiveSoleHeight = soleHeight;
  let solvedHipX = 0;
  let solvedHipY = 0;
  let solvedHipZ = 0;
  let solvedKneeZ = -0.065;
  let solvedPushOff = 0;
  let solvedHeelStrike = 0;
  let solvedSwingAnkleZ = 0;
  let solvedSwingToeZ = 0;

  // Compute subtle 360° directional hip transverse turnout so lateral/diagonal strides point naturally
  const spd360 = Math.hypot(player.vel.x, player.vel.z);
  if (spd360 > 0.35) {
    const velLocalZ = (-player.vel.x * sinYaw + player.vel.z * cosYaw) / spd360;
    const sideTurnout = clampScalar(-velLocalZ * 0.22, -0.22, 0.22);
    // Keep external/internal rotation symmetric without twisting knees inward
    solvedHipY = isLeft ? Math.max(-0.14, sideTurnout) : Math.min(0.14, sideTurnout);
  }

  // Two-pass vertical sole pitch compensation in rotated root-local coordinates (rootLocalX, rootLocalZ):
  // Guarantees exact 360° world-foot targeting at ALL headings (0..2π) and keeps studs flush above grass y=0!
  for (let pass = 0; pass < 2; pass++) {
    const passRelWorldY =
      (footWorldPos.y + effectiveSoleHeight * heightScale * PLAYER_HEIGHT_SCALE) /
      (heightScale * PLAYER_HEIGHT_SCALE);
    const pRelX = rootLocalX;
    const pRelY = passRelWorldY - pelvisLocalY;
    const pRelZ = rootLocalZ;

    const r1y = pRelY * cosR - pRelZ * sinR;
    const r1z = pRelY * sinR + pRelZ * cosR;
    const r2x = pRelX * cosPy + r1z * sinPy;
    const r2z = -pRelX * sinPy + r1z * cosPy;
    const pelvLocalX = r2x * cosPz - r1y * sinPz;
    const pelvLocalY = r2x * sinPz + r1y * cosPz;
    const pelvLocalZ = r2z;

    const dx = pelvLocalX;
    const dy = pelvLocalY - -0.08;
    const dz = pelvLocalZ - hipLateralOffsetZ;

    const yzDist = Math.max(0.08, Math.hypot(dy, dz));
    solvedHipX = clampScalar(Math.atan2(-dz, -dy), -0.62, 0.62);

    const xs = dx;
    const ys = -yzDist;
    const maxReach = thighLen + shinLen - 0.004;
    const dist = clampScalar(Math.hypot(xs, ys), 0.18, maxReach);

    const cosKneeInterior = clampScalar(
      (thighLen * thighLen + shinLen * shinLen - dist * dist) / (2.0 * thighLen * shinLen),
      -1.0,
      1.0
    );
    solvedKneeZ = Math.min(-0.065, -(Math.PI - Math.acos(cosKneeInterior)));

    const cosHipAlpha = clampScalar(
      (thighLen * thighLen + dist * dist - shinLen * shinLen) / (2.0 * thighLen * dist),
      -1.0,
      1.0
    );
    const alpha = Math.acos(cosHipAlpha);
    const chordAngle = Math.atan2(xs, -ys);
    solvedHipZ = clampScalar(chordAngle + alpha, -1.35, 1.45);

    const shinPitch = solvedHipZ + solvedKneeZ;
    if (inStance) {
      solvedHeelStrike = xs > 0.08 ? clampScalar((xs - 0.08) * 1.15, 0, 0.24) : 0;
      solvedPushOff = xs < -0.04 ? clampScalar((-xs - 0.04) * 1.55, 0, 0.60) : 0;
      if (pass === 0) {
        // Compensate downward drop of toePivot (0.078, -0.034) + rear heel strike & lateral edge roll so cleats never bury in grass
        const pitchDrop = solvedPushOff * 0.42;
        const toePivotDrop = 0.082 * Math.sin(pitchDrop) + 0.044 * (1.0 - Math.cos(pitchDrop));
        const heelDrop = 0.038 * Math.sin(solvedHeelStrike);
        const heelRollDrop = Math.abs(Math.sin(pelvisRollRx + solvedHipX)) * 0.044;
        effectiveSoleHeight = soleHeight + Math.max(toePivotDrop, heelDrop) + heelRollDrop + 0.012;
      }
    } else {
      const swingProgress01 = clampScalar((xs + 0.42) / 0.84, 0, 1);
      const rearToeRelax = (1.0 - swingProgress01) * 0.18;
      const frontDorsiPrep = swingProgress01 * 0.28;
      const nearGrassMaxPlantar = footWorldPos.y < 0.28 ? -0.06 : -0.44;
      solvedSwingAnkleZ = clampScalar(
        -shinPitch * 0.58 + frontDorsiPrep - rearToeRelax,
        nearGrassMaxPlantar,
        0.52
      );
      solvedSwingToeZ = (1.0 - swingProgress01) * 0.12;
      if (pass === 0) {
        const netAnklePitch = shinPitch + pelvisPitchRz + solvedSwingAnkleZ;
        const toeDipComp = Math.max(0, -Math.sin(netAnklePitch)) * 0.175;
        const heelDipComp = Math.max(0, Math.sin(netAnklePitch)) * 0.052;
        const rollComp = Math.abs(Math.sin(pelvisRollRx + solvedHipX)) * 0.042;
        effectiveSoleHeight = soleHeight + Math.max(toeDipComp, heelDipComp) + rollComp + 0.014;
      }
    }
  }

  const shinPitchFinal = solvedHipZ + solvedKneeZ;
  if (inStance) {
    const ankleX = clampScalar(-(pelvisRollRx + solvedHipX), -0.42, 0.42);
    const ankleY = clampScalar(-pelvisYawRy - solvedHipY * 0.45, -0.35, 0.35);
    const baseFlatAnkleZ = clampScalar(-(shinPitchFinal + pelvisPitchRz), -0.62, 0.62);
    _sharedIKOut.hipX = solvedHipX;
    _sharedIKOut.hipY = solvedHipY;
    _sharedIKOut.hipZ = solvedHipZ;
    _sharedIKOut.kneeZ = solvedKneeZ;
    _sharedIKOut.ankleX = ankleX;
    _sharedIKOut.ankleY = ankleY;
    _sharedIKOut.ankleZ = clampScalar(baseFlatAnkleZ + solvedHeelStrike - solvedPushOff * 0.42, -0.72, 0.64);
    _sharedIKOut.toeZ = solvedPushOff;
  } else {
    _sharedIKOut.hipX = solvedHipX;
    _sharedIKOut.hipY = solvedHipY * 0.7;
    _sharedIKOut.hipZ = solvedHipZ;
    _sharedIKOut.kneeZ = solvedKneeZ;
    _sharedIKOut.ankleX = clampScalar(-(pelvisRollRx + solvedHipX) * 0.42, -0.24, 0.24);
    _sharedIKOut.ankleY = clampScalar(-solvedHipY * 0.35, -0.22, 0.22);
    _sharedIKOut.ankleZ = solvedSwingAnkleZ;
    _sharedIKOut.toeZ = solvedSwingToeZ;
  }

  return _sharedIKOut;
}
