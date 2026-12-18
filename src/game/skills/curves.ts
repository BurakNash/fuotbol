import {
  OFF_BALL_SPEED_MULTIPLIER,
  SPRINT_SPEED_MULTIPLIER,
  STATURE_LOCOMOTION_SCALE,
} from '../constants';
import { Mulberry32 } from '../prng';
import { clampSkillRating } from './registry';

function clampNum(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/** Normalizes integer rating [1..99] -> [0.0..1.0]. */
export function normalizeSkillRating(rating: number): number {
  return (clampSkillRating(rating, 75) - 1) / 98;
}

/**
 * Base controlled-dribble speed (m/s): 3.04 (r=1) .. 4.54 (r=99).
 * With OFF_BALL * SPRINT * STATURE_LOCOMOTION_SCALE (2.1954), topSpeedMps spans 6.67..9.97 m/s.
 */
export function computeSkillBaseSpeedMps(speedRating: number): number {
  return 3.04 + normalizeSkillRating(speedRating) * 1.50;
}

/** Top off-ball sprint speed (m/s) derived directly from Speed rating. */
export function computeSkillTopSpeedMps(speedRating: number): number {
  return (
    computeSkillBaseSpeedMps(speedRating) *
    OFF_BALL_SPEED_MULTIPLIER *
    SPRINT_SPEED_MULTIPLIER *
    STATURE_LOCOMOTION_SCALE
  );
}

/**
 * Acceleration envelope calibrated strictly below turf cleat traction cap (8.6328 m/s^2)
 * so Acceleration & Speed differentiate 0-to-sprint launch without clipping traction.
 */
export function computeAccelMps2Envelope(
  normSpeedOrAccel: number,
  normStrength: number,
  heightM: number,
  normAccelOptional?: number
): number {
  const clampedH = clampNum(heightM, 1.7, 1.94);
  const driveNorm =
    typeof normAccelOptional === 'number' && Number.isFinite(normAccelOptional)
      ? clampNum(normAccelOptional * 0.72 + clampNum(normSpeedOrAccel, 0, 1) * 0.28, 0, 1)
      : clampNum(normSpeedOrAccel, 0, 1);
  const raw =
    5.80 +
    driveNorm * 2.35 +
    clampNum(normStrength, 0, 1) * 0.30 -
    (clampedH - 1.80) * 0.25;
  return clampNum(raw, 5.75, 8.48);
}

/**
 * Sprint velocity response time constant tau (s): 0.22s (r=1) down to 0.14s (r=99).
 * Driven directly by Acceleration rating (falls back to Speed if only one rating supplied).
 */
export function computeSprintTauSec(accelOrSpeedRating: number): number {
  return 0.22 - normalizeSkillRating(accelOrSpeedRating) * 0.08;
}

/** Sprint-dribble velocity retention multiplier [0.94..1.00]. */
export function computeDribbleRetention(speedRating: number, ballControlRating?: number): number {
  const nSpd = normalizeSkillRating(speedRating);
  if (typeof ballControlRating === 'number' && Number.isFinite(ballControlRating)) {
    const nCtl = normalizeSkillRating(ballControlRating);
    return 0.935 + nSpd * 0.035 + nCtl * 0.030;
  }
  return 0.94 + nSpd * 0.06;
}

/**
 * Single unified Speed fatigue & balance multiplier (floor >= 0.65).
 */
export function computeEffectiveSpeedRatio(
  anaerobicBuffer: number,
  matchStamina: number,
  balance: number
): number {
  const ana = clampNum(anaerobicBuffer, 0, 1);
  const stam = clampNum(matchStamina, 0.25, 1);
  const bal = clampNum(balance, 0, 1);
  const balMult = bal < 0.65 ? 0.90 + (bal / 0.65) * 0.10 : 1.0;
  const raw = (1.0 - 0.18 * (1.0 - ana)) * (1.0 - 0.10 * (1.0 - stam)) * balMult;
  return raw < 0.65 ? 0.65 : raw > 1.0 ? 1.0 : raw;
}

/** Legacy PlayerState.strength scalar [0.55..0.99] synchronized from Strength rating. */
export function computeLegacyStrengthFromSkill(strengthRating: number): number {
  return 0.55 + normalizeSkillRating(strengthRating) * 0.44;
}

/** Live Strength fatigue & balance multiplier (floor >= 0.65). */
export function computeEffectiveStrengthRatio(
  matchStamina: number,
  balance: number
): number {
  const stam = clampNum(matchStamina, 0.25, 1);
  const bal = clampNum(balance, 0, 1);
  const balMult = bal < 0.50 ? 0.78 + (bal / 0.50) * 0.22 : 1.0;
  const raw = (1.0 - 0.15 * (1.0 - stam)) * balMult;
  return raw < 0.65 ? 0.65 : raw > 1.0 ? 1.0 : raw;
}

/** CoM perturbation resistance divisor in injectCoMPerturbation (Strength + Balance + Mass). */
export function computeComPerturbationResistance(
  effStrengthScalar: number,
  massKg: number,
  effBalanceNorm = 0.75
): number {
  const clampedMass = clampNum(massKg, 68, 96);
  const balTerm = (clampNum(effBalanceNorm, 0, 1.25) - 0.5) * 0.28;
  return (
    0.66 +
    clampNum(effStrengthScalar, 0.35, 1.25) * 0.54 +
    ((clampedMass - 68) / 28) * 0.24 +
    balTerm
  );
}

/** Spring stiffness kSpring (N/m) in stepDynamicCoMStability [22..46] (Strength + Balance). */
export function computeComRecoverySpringK(
  effStrengthScalar: number,
  effBalanceNorm = 0.75
): number {
  const balBoost = (clampNum(effBalanceNorm, 0, 1.25) - 0.5) * 8.0;
  return clampNum(22.0 + clampNum(effStrengthScalar, 0.35, 1.15) * 14.0 + balBoost, 18.0, 46.0);
}

/** Effective mass multiplier for shoulder-to-shoulder player collisions [0.65..1.62]. */
export function computeCollisionEffMassMult(effStrengthScalar: number): number {
  return clampNum(0.42 + clampNum(effStrengthScalar, 0.35, 1.25) * 0.96, 0.65, 1.62);
}

/**
 * Unified zero-GC physical combat power factor [0.42..1.72] governing shoulder barges,
 * arm-bar shielding duels, standing/slide tackle absorption, and aerial box-outs.
 * Synthesizes live Strength, body mass (kg), dynamic balance, and match stamina leverage.
 */
export function computePhysicalCombatPower(
  effStrengthScalar: number,
  massKg: number,
  balance: number,
  effBalanceNorm = 0.75,
  matchStamina = 1.0
): number {
  const strNorm = clampNum((effStrengthScalar - 0.50) / 0.52, 0.08, 1.38);
  const strTerm = 0.30 + strNorm * 1.18;
  const massTerm = clampNum(0.62 + ((massKg || 78) - 60.0) / 28.0, 0.62, 1.62);
  const balTerm =
    clampNum(balance, 0.2, 1.0) * (0.72 + clampNum(effBalanceNorm, 0, 1.25) * 0.38);
  const stamTerm = 0.74 + clampNum(matchStamina, 0.25, 1.0) * 0.26;
  const raw = (strTerm * 0.50 + massTerm * 0.34 + balTerm * 0.16) * stamTerm;
  return clampNum(raw, 0.42, 1.72);
}

/** Signed physical duel leverage ratio [-0.65..0.65] between two athletes' combat powers. */
export function computeStrengthDuelAdvantage(powerA: number, powerB: number): number {
  const denom = Math.max(0.25, powerA + powerB);
  return clampNum((powerA - powerB) / denom, -0.65, 0.65);
}

/** Shielding hold-up retention multiplier [0.76..1.38]. */
export function computeShieldHoldRetention(effStrengthScalar: number): number {
  return 0.68 + clampNum(effStrengthScalar, 0.35, 1.25) * 0.56;
}

/** Legacy PlayerState.passPower scalar [0.70..0.99] synchronized from Passing rating. */
export function computeLegacyPassPowerFromSkill(passingRating: number): number {
  return 0.70 + normalizeSkillRating(passingRating) * 0.29;
}

/** Unpressured angular dispersion half-cone (degrees): ~0.45 deg at 99 -> ~6.95 deg at 1. */
export function computeBaseDispersionDeg(normPassing: number): number {
  const n = clampNum(normPassing, 0, 1);
  return 7.4 * Math.pow(1.0 - n, 1.45) + 0.35;
}

/** Live Passing fatigue & balance multiplier (floor >= 0.65). */
export function computeEffectivePassingRatio(
  matchStamina: number,
  balance: number
): number {
  const stam = clampNum(matchStamina, 0.25, 1);
  const bal = clampNum(balance, 0, 1);
  const balMult = bal < 0.65 ? 0.80 + (bal / 0.65) * 0.20 : 1.0;
  const raw = (1.0 - 0.15 * (1.0 - stam)) * balMult;
  return raw < 0.65 ? 0.65 : raw > 1.0 ? 1.0 : raw;
}

/**
 * Deterministic zero-GC passing angular error sampler (radians) using match Mulberry32 PRNG.
 * Accuracy scales strongly with passing skill, adjustable pass tempo/speed, and distance.
 */
export function evaluatePassDispersionZeroGC(
  passingRating: number,
  matchStamina: number,
  balance: number,
  nearestDefDist: number,
  bodyAngleRad: number,
  rng: Mulberry32,
  pressureScale = 1.0,
  crossBodyScale = 1.0,
  passTempo01 = 0.5,
  passDistM = 16.0
): number {
  const normPassing = normalizeSkillRating(passingRating);
  const baseDeg = computeBaseDispersionDeg(normPassing);
  const pressureDeg =
    nearestDefDist < 2.5
      ? ((2.5 - Math.max(0, nearestDefDist)) / 2.5) *
        4.2 *
        (1.20 - normPassing * 0.80) *
        Math.max(0, pressureScale)
      : 0;
  const bodyAngleDeg = (Math.abs(bodyAngleRad) * 180) / Math.PI;
  const crossBodyDeg =
    bodyAngleDeg > 60
      ? (Math.min(120, bodyAngleDeg - 60) / 120) *
        3.6 *
        (1.20 - normPassing * 0.80) *
        Math.max(0, crossBodyScale)
      : 0;
  // Skill-based fast-pass & long-distance tradeoff: elite passers zip fast passes cleanly; weaker passers spray high-tempo or long passes
  const tempoExcess = clampNum((passTempo01 - 0.48) / 0.52, 0, 1.45);
  const tempoDeg = tempoExcess * 3.85 * (1.30 - normPassing * 0.90);
  const distExcess = clampNum((passDistM - 16.0) / 28.0, 0, 1.35);
  const distDeg = distExcess * (2.65 + tempoExcess * 1.15) * (1.26 - normPassing * 0.88);
  const stam = clampNum(matchStamina, 0.25, 1);
  const bal = clampNum(balance, 0, 1);
  const fatBalMult =
    1.0 + (1.0 - stam) * 0.25 + (bal < 0.65 ? ((0.65 - bal) / 0.65) * 0.35 : 0);
  const totalConeDeg = Math.min(
    16.5,
    (baseDeg + pressureDeg + crossBodyDeg + tempoDeg + distDeg) * fatBalMult
  );
  const totalConeRad = totalConeDeg * (Math.PI / 180);

  return (
    rng.range(-totalConeRad, totalConeRad) * 0.65 +
    rng.range(-totalConeRad, totalConeRad) * 0.35
  );
}

/**
 * Cross-skill passer-runner through-ball lead scale, strictly clamped to [0.75, 1.28].
 */
export function computePasserRunnerLeadScale(
  passerEffPassing: number,
  receiverEffTopSpeedMps: number
): number {
  const raw =
    (0.80 + 0.30 * clampNum(passerEffPassing, 0, 1.15)) * (receiverEffTopSpeedMps / 8.4);
  return clampNum(raw, 0.75, 1.28);
}

// ---------------------------------------------------------------------------
// 7 New Core Attribute Physical & AI Curves (Zero-GC Pure Math)
// ---------------------------------------------------------------------------

/** 4. Acceleration: first-3-stride front-loaded torque multiplier [0.88..1.20]. */
export function computeFirstThreeStrideTorqueMult(normAccel: number): number {
  return 0.88 + clampNum(normAccel, 0, 1.25) * 0.28;
}

/** 5. Agility: pelvis-first whip rotation speed multiplier [0.78..1.35]. */
export function computePelvisWhipRateMult(normAgility: number): number {
  return 0.78 + clampNum(normAgility, 0, 1.25) * 0.46;
}

/** 5. Agility: outer-cleat braking spike multiplier [0.85..1.25]. */
export function computeBrakingSpikeMult(normAgility: number): number {
  return 0.85 + clampNum(normAgility, 0, 1.25) * 0.32;
}

/** 5. Agility: crossover cut horizontal velocity retention [0.68..0.96]. */
export function computeCrossoverVelRetention(normAgility: number): number {
  return clampNum(0.68 + clampNum(normAgility, 0, 1.25) * 0.24, 0.68, 0.98);
}

/** 6. Ball Control: first-touch rebound recoil multiplier [1.22 (low) .. 0.62 (elite)], amplified on blistered passes. */
export function computeFirstTouchRecoilScale(normBallControl: number, passSpeed01 = 0.5): number {
  const normCtrl = clampNum(normBallControl, 0, 1.25);
  const baseScale = clampNum(1.22 - normCtrl * 0.52, 0.42, 1.25);
  const highPaceDemand = clampNum((passSpeed01 - 0.5) / 0.65, 0, 1.15) * (0.28 - normCtrl * 0.22);
  return clampNum(baseScale + Math.max(0, highPaceDemand), 0.42, 1.45);
}

/** 6. Ball Control: micro-dribble tap frequency multiplier [0.85..1.30]. */
export function computeMicroDribbleCadenceMult(normBallControl: number): number {
  return clampNum(0.85 + clampNum(normBallControl, 0, 1.25) * 0.38, 0.85, 1.65);
}

/** 7. Finishing: foot-to-ball strike exit velocity multiplier [0.86..1.14]. */
export function computeFinishingExitVelMult(normFinishing: number): number {
  return clampNum(0.86 + clampNum(normFinishing, 0, 1.25) * 0.24, 0.86, 1.18);
}

/** 7. Finishing: shot angular dispersion cone scale [1.55 (low) .. 0.45 (elite)]. */
export function computeFinishingDispersionScale(normFinishing: number): number {
  return clampNum(1.55 - clampNum(normFinishing, 0, 1.25) * 0.95, 0.32, 1.60);
}

/** 8. Spatial IQ: procedural head-scan frequency multiplier [0.70..1.45]. */
export function computeHeadScanRateMult(normSpatialIq: number): number {
  return clampNum(0.70 + clampNum(normSpatialIq, 0, 1.25) * 0.62, 0.70, 1.85);
}

/** 8. Spatial IQ: offside line cushion precision (meters: 1.10m low -> 0.28m elite). */
export function computeOffsidePrecisionMeters(normSpatialIq: number): number {
  return clampNum(1.10 - clampNum(normSpatialIq, 0, 1.25) * 0.72, 0.16, 1.15);
}

/** 9. Anticipation: loose-ball & intercept reaction latency multiplier [1.28 (slow) .. 0.62 (elite)]. */
export function computeAnticipationLatencyMult(normAnticipation: number): number {
  return clampNum(1.28 - clampNum(normAnticipation, 0, 1.25) * 0.56, 0.40, 1.30);
}

/** 10. Balance: stumble catch-step recovery speed multiplier [0.75..1.35]. */
export function computeBalanceStumbleRecoveryMult(normBalance: number): number {
  return clampNum(0.75 + clampNum(normBalance, 0, 1.25) * 0.48, 0.75, 1.65);
}
