import {
  applyExteriorNetReflectionZeroGC,
  checkSweptBallRigidBodyCCD,
  checkSweptExteriorGoalNetZeroGC,
  CollisionRigidBodyRuntime,
  enforceBallPerimeterBarriers,
  getOrCreateCollisionRuntime,
  resolveBallPlayerDeflectionZeroGC,
  resolveBallRigidBodyCCDImpact,
  resolvePostSubstepBallPlayerOverlapZeroGC,
  stepCornerFlagsFixedDt,
  sweepBallAgainstPlayersZeroGC,
} from './collision';
import { BALL_SELF_HIT_GUARD_SEC } from './collisionTypes';
import {
  AIR_DENSITY,
  BALL_ADDED_FLUID_MASS,
  BALL_CROSS_SECTION_AREA,
  BALL_GRAVITY,
  BALL_GYRATION_ALPHA,
  BALL_INERTIA,
  BALL_MASS,
  BALL_OUT_OF_BOUNDS_MARGIN,
  BALL_RADIUS,
  COLLISION_MAX_SUBSTEP_BOUNCES,
  CROSSBAR_AXIS_Y,
  FIXED_DT,
  GOAL_DEPTH,
  GOAL_HALF_W,
  GOAL_HEIGHT,
  GOALPOST_AXIS_X,
  GOALPOST_AXIS_Z,
  GOALPOST_RADIUS,
  GOALPOST_RESTITUTION,
  MAX_PHYSICS_SUBSTEPS,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PITCH_LENGTH,
  PLAYER_HEIGHT_SCALE,
  TURF_BOUNCE_FRICTION,
  TURF_ROLL_DECEL,
  TURF_STOP_SPEED,
  TURF_SURFACE_PROFILES,
} from './constants';
import {
  getOrCreateRealismRuntime,
  pushVfxEventZeroGC,
  recordBallImpactNormal,
  recordNetImpactZeroGC,
  surfaceTurfVfxKind,
  VfxKind,
} from './realismRuntime';
import {
  BallState,
  MatchEngineState,
  MatchPhase,
  Quat,
  SweptBallPlayerHit,
  SweptExteriorNetHit,
  TeamSide,
  TurfSurfacePreset,
  Vec3,
} from './types';

function clampScalar(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

const BALL_EFFECTIVE_INERTIAL_MASS = BALL_MASS + BALL_ADDED_FLUID_MASS; // 0.433415 kg
const SEA_LEVEL_RE_PER_MPS = 1.4885e4; // rho * D_b / mu at 15 C sea level
const CD_SUB = 0.435;
const CD_MIN = 0.166;
const RE_CRISIS_MID = 1.65e5;
const DRE_CRISIS_WIDTH = 1.85e4;
const RE_TRANS_MID = 2.4e5;
const DRE_TRANS_WIDTH = 8.0e4;
const K_TRANS_RECOVERY = 0.016;
const CD_SPIN_BROADENING = 0.34;
const CD_SPIN_GAMMA = 1.35;
const REVERSE_MAGNUS_AMP = 0.05;
const SPIN_DECAY_CM = 0.01;

// ============================================================================
// PRE-ALLOCATED MODULE-SCOPED SCRATCH BUFFERS (ZERO GC CHURN IN 360HZ SOLVER)
// ============================================================================
const _accel1 = { x: 0, y: 0, z: 0 };
const _accel2 = { x: 0, y: 0, z: 0 };
const _magnusScratch = { x: 0, y: 0, z: 0 };

const _capsuleHit = {
  hit: false,
  u: 1.0,
  nx: 0,
  ny: 0,
  nz: 0,
  qx: 0,
  qy: 0,
  qz: 0,
};

const _bestCapsuleHit = {
  hit: false,
  u: 1.0,
  nx: 0,
  ny: 0,
  nz: 0,
  qx: 0,
  qy: 0,
  qz: 0,
};

export interface GoalPlanePrediction {
  willCross: boolean;
  time: number;
  y: number;
  z: number;
  speedAtPlane: number;
}

const _sharedGoalPlanePred: GoalPlanePrediction = {
  willCross: false,
  time: 0,
  y: 0,
  z: 0,
  speedAtPlane: 0,
};

const _playerHit: SweptBallPlayerHit = {
  hit: false,
  u: 1,
  playerIndex: -1,
  zone: 'TORSO',
  nx: 0,
  ny: 0,
  nz: 0,
  qx: 0,
  qy: 0,
  qz: 0,
};

const _extNetHit: SweptExteriorNetHit = {
  hit: false,
  u: 1,
  nx: 0,
  ny: 0,
  nz: 0,
  qx: 0,
  qy: 0,
  qz: 0,
};

function hasActiveAthleteCapsules(rt: CollisionRigidBodyRuntime): boolean {
  const active = rt.capsules.active;
  for (let i = 0; i < active.length; i++) {
    if (active[i] !== 0) return true;
  }
  return false;
}

// ============================================================================
// EXACT BOOLEAN SPATIAL PREDICATES (IFAB LAW 9, 10, 12/14, 17 — SECTION 2.3)
// ============================================================================

export interface BallSpatialPredicates {
  outTouchline: boolean;
  outGoalLine: boolean;
  validGoal: boolean;
  scoredFor: TeamSide | null;
}

/**
 * Evaluates exact 1:1 SI boolean spatial predicates for ball center `pos` (`R_b = 0.1100 m`):
 * - Law 9 Touchline Out: `|z| > 34.1100 m`
 * - Law 9 Goal-Line Out: `|x| > 52.6100 m` (ball at `x = 52.5950 m` overhangs by 95 mm and remains IN PLAY)
 * - Law 10 Valid Goal: `|x| > 52.6100 m && |z| <= 3.5500 m && y <= 2.3300 m`
 */
export function evaluateBallSpatialPredicates(pos: Vec3): BallSpatialPredicates {
  const touchThreshold = PITCH_HALF_W + BALL_OUT_OF_BOUNDS_MARGIN; // 34.1100 m
  const goalThreshold = PITCH_HALF_L + BALL_OUT_OF_BOUNDS_MARGIN; // 52.6100 m
  const goalMaxZ = GOAL_HALF_W - BALL_RADIUS; // 3.5500 m
  const goalMaxY = GOAL_HEIGHT - BALL_RADIUS; // 2.3300 m

  const outTouchline = Math.abs(pos.z) > touchThreshold;
  const pastGoalPlane = Math.abs(pos.x) > goalThreshold;
  const insideGoalAperture =
    Math.abs(pos.z) <= goalMaxZ + 1e-6 && pos.y <= goalMaxY + 1e-6 && pos.y >= 0;
  const validGoal = !outTouchline && pastGoalPlane && insideGoalAperture;
  const outGoalLine = pastGoalPlane && !validGoal;
  const scoredFor = validGoal ? (pos.x > 0 ? TeamSide.HOME : TeamSide.AWAY) : null;

  return {
    outTouchline,
    outGoalLine,
    validGoal,
    scoredFor,
  };
}

// ============================================================================
// SECTION 3.2: 6-DOF AERODYNAMIC DRAG CRISIS, MAGNUS LIFT & KNUCKLEBALL
// ============================================================================

function sigmaTurbulent(re: number): number {
  const arg = clampScalar(-(re - RE_CRISIS_MID) / DRE_CRISIS_WIDTH, -60, 60);
  return 1.0 / (1.0 + Math.exp(arg));
}

/**
 * Universal Boltzmann-Recovery Drag-Crisis Law `C_d(Re, S)` (Master Spec Section 3.2, 6/20-panel Pro ball):
 * Drops from laminar subcritical `~0.435` through the `Re_m = 1.65e5` (`~11.1 m/s`) boundary-layer trip
 * down to `~0.15-0.19` at high shot speeds, with spin-broadening `0.32 * S^1.35`.
 */
export function computeDragCoefficient(speed: number, spinRatio = 0): number {
  const u = Math.max(0, speed);
  const re = SEA_LEVEL_RE_PER_MPS * u;
  const crisisExp = Math.exp(clampScalar((re - RE_CRISIS_MID) / DRE_CRISIS_WIDTH, -60, 60));
  const uTrans = (re - RE_TRANS_MID) / DRE_TRANS_WIDTH;
  const transRecovery = uTrans > 30 ? uTrans : Math.log1p(Math.exp(Math.max(-60, uTrans)));
  const sClamped = Math.max(0, spinRatio);
  const spinTerm = sClamped > 0 ? CD_SPIN_BROADENING * Math.pow(sClamped, CD_SPIN_GAMMA) : 0;
  return (CD_SUB - CD_MIN) / (1.0 + crisisExp) + CD_MIN + K_TRANS_RECOVERY * transRecovery + spinTerm;
}

/**
 * Supercritical Saturating Lift Curve + Unified Reverse-Magnus Transition `C_L(Re, S_perp)` (Section 3.2):
 * `C_L_turb(S_perp) = (0.385 * S_perp) / (0.260^1.65 + S_perp^1.65)^(1/1.65)`.
 */
export function computeMagnusLiftCoefficient(speed: number, omegaPerpMag: number): number {
  const u = Math.max(speed, 0.1);
  const sPerp = Math.max(0, (BALL_RADIUS * Math.max(0, omegaPerpMag)) / u);
  if (sPerp <= 1e-8) return 0;

  const p = 1.65;
  const s5 = Math.pow(sPerp, 5);
  const lowSpinSymmetryOnset = s5 / (0.0002819506 + s5); // 0.195^5 = 0.0002819506
  const cLTurb =
    ((0.385 * sPerp) / Math.pow(Math.pow(0.26, p) + Math.pow(sPerp, p), 1.0 / p)) *
    lowSpinSymmetryOnset;

  const re = SEA_LEVEL_RE_PER_MPS * u;
  const sigRet = sigmaTurbulent(re * (1.0 - sPerp));
  const sigAdv = sigmaTurbulent(re * (1.0 + sPerp));
  return sigRet * cLTurb - REVERSE_MAGNUS_AMP * (sigAdv - sigRet);
}

/**
 * Computes exact 3D Magnus force vector (Newtons) in calm air (`v_rel = v`):
 * `F_Magnus = 0.5 * rho * A_b * C_L(Re, S_perp) * u^2 * ((omega x v) / ||omega x v||)`.
 * Identically orthogonal to BOTH `v` and `omega` (`F_Magnus . v == 0` and `F_Magnus . omega == 0`).
 */
export function computeMagnusForceZeroGC(
  vx: number,
  vy: number,
  vz: number,
  wx: number,
  wy: number,
  wz: number,
  outForce: { x: number; y: number; z: number }
): void {
  outForce.x = 0;
  outForce.y = 0;
  outForce.z = 0;

  const speed = Math.hypot(vx, vy, vz);
  const omegaMag = Math.hypot(wx, wy, wz);
  if (speed <= 1e-5 || omegaMag <= 1e-5) return;

  let cx = wy * vz - wz * vy;
  let cy = wz * vx - wx * vz;
  let cz = wx * vy - wy * vx;
  let crossLen = Math.hypot(cx, cy, cz);
  if (crossLen <= 1e-9) return;

  // One pass of double Gram-Schmidt re-orthogonalization removes IEEE-754 rounding so
  // F_Magnus . v === 0 and F_Magnus . omega === 0 to machine precision (~1e-16).
  let nx = cx / crossLen;
  let ny = cy / crossLen;
  let nz = cz / crossLen;
  const invV2 = 1.0 / (speed * speed);
  const dotV = (nx * vx + ny * vy + nz * vz) * invV2;
  nx -= dotV * vx;
  ny -= dotV * vy;
  nz -= dotV * vz;
  const wPerpX = wx - ((wx * vx + wy * vy + wz * vz) * invV2) * vx;
  const wPerpY = wy - ((wx * vx + wy * vy + wz * vz) * invV2) * vy;
  const wPerpZ = wz - ((wx * vx + wy * vy + wz * vz) * invV2) * vz;
  const wPerp2 = wPerpX * wPerpX + wPerpY * wPerpY + wPerpZ * wPerpZ;
  if (wPerp2 > 1e-12) {
    const dotW = (nx * wPerpX + ny * wPerpY + nz * wPerpZ) / wPerp2;
    nx -= dotW * wPerpX;
    ny -= dotW * wPerpY;
    nz -= dotW * wPerpZ;
  }
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen <= 1e-9) return;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;

  // Effective transverse spin omega_perp = ||omega|| * sin(psi) = ||omega x v|| / ||v||
  const omegaPerpMag = crossLen / speed;
  const cl = computeMagnusLiftCoefficient(speed, omegaPerpMag);
  const fMag = 0.5 * AIR_DENSITY * BALL_CROSS_SECTION_AREA * cl * speed * speed;

  outForce.x = nx * fMag;
  outForce.y = ny * fMag;
  outForce.z = nz * fMag;
}

/**
 * Computes viscous spin-decay rate `lambda_omega` (s^-1) from airspeed `u` (Section 3.2):
 * `I_b * d_omega/dt = -0.5 * rho * A_b * D_b^2 * C_M * u * omega`, giving `tau_omega ~ 11.1 s` at 27 m/s.
 */
export function computeViscousSpinDecayRate(speed: number): number {
  const dSq = 4.0 * BALL_RADIUS * BALL_RADIUS;
  return (0.5 * AIR_DENSITY * BALL_CROSS_SECTION_AREA * dSq * SPIN_DECAY_CM * Math.max(0, speed)) / BALL_INERTIA;
}

/**
 * Computes full 3D free-flight acceleration (gravity + drag-crisis + 3D Magnus + Kármán knuckleball)
 * writing directly into `outAccel` with zero object allocations.
 */
export function computeFlightAccelerationZeroGC(
  py: number,
  vx: number,
  vy: number,
  vz: number,
  wx: number,
  wy: number,
  wz: number,
  knucklePhase: number,
  outAccel: { x: number; y: number; z: number }
): void {
  outAccel.x = 0;
  outAccel.y = -BALL_GRAVITY;
  outAccel.z = 0;

  const speed = Math.hypot(vx, vy, vz);
  if (speed < 1e-5) return;

  const omegaMag = Math.hypot(wx, wy, wz);
  const spinRatio = (BALL_RADIUS * omegaMag) / speed;
  const dynFactor = 0.5 * AIR_DENSITY * BALL_CROSS_SECTION_AREA;

  // 1. Quadratic Aerodynamic Drag with Boltzmann-Recovery Drag-Crisis Cd(Re, S)
  // Relieve heavy subcritical laminar air-braking during airborne match passes/lobs/crosses so the ball does not stall in mid-air,
  // transitioning smoothly back to 1.0 above 17.8 m/s where supercritical Cd is already low (~0.16)
  const isAirborneFlight = py > BALL_RADIUS + 0.004;
  const airDragRelief = isAirborneFlight
    ? speed <= 14.5
      ? 0.56
      : speed >= 17.8
        ? 1.0
        : 0.56 + ((speed - 14.5) / 3.3) * 0.44
    : 1.0;
  const cd = computeDragCoefficient(speed, spinRatio) * airDragRelief;
  const dragCoeffOverMass = (dynFactor * cd * speed) / BALL_EFFECTIVE_INERTIAL_MASS;
  outAccel.x -= dragCoeffOverMass * vx;
  outAccel.y -= dragCoeffOverMass * vy;
  outAccel.z -= dragCoeffOverMass * vz;

  // Only apply aerodynamic lift & vortex shedding when airborne off the grass blades
  if (py <= BALL_RADIUS + 0.004) {
    return;
  }

  // 2. Full 3D Magnus Lift & Reverse-Magnus Force Tensor (strictly orthogonal to v and omega)
  if (omegaMag > 1e-4 && speed > 0.1) {
    computeMagnusForceZeroGC(vx, vy, vz, wx, wy, wz, _magnusScratch);
    const invMass = 1.0 / BALL_EFFECTIVE_INERTIAL_MASS;
    outAccel.x += _magnusScratch.x * invMass;
    outAccel.y += _magnusScratch.y * invMass;
    outAccel.z += _magnusScratch.z * invMass;
  }

  // 3. Unsteady Kármán Knuckleball Vortex Shedding (Section 3.2 & 3.3: high-speed transcritical shots > 22.8 m/s, S < 0.08)
  if (speed > 22.8 && spinRatio < 0.08) {
    const speedOnset = Math.min(1.0, (speed - 22.8) / 3.5);
    const cVortex = 0.19 * speedOnset * Math.exp(-Math.pow(spinRatio / 0.055, 2));
    const knuckleAccelMag = (dynFactor * cVortex * speed * speed) / BALL_EFFECTIVE_INERTIAL_MASS;

    const invSpd = 1.0 / speed;
    const vhx = vx * invSpd;
    const vhy = vy * invSpd;
    const vhz = vz * invSpd;

    const lHoriz = Math.hypot(vhx, vhz);
    if (lHoriz > 1e-5) {
      // Orthonormal basis (e_1, e_2) strictly perpendicular to v_hat AND D_2 symmetric under (x, z) -> (-x, -z)
      const e1x = -vhz / lHoriz;
      const e1z = vhx / lHoriz;
      const e2x = -vhy * e1z;
      const e2y = vhz * e1x - vhx * e1z;
      const e2z = vhy * e1x;

      const latWave = Math.cos(knucklePhase);
      const vertWave = Math.sin(knucklePhase * 1.37);

      outAccel.x += knuckleAccelMag * (e1x * latWave + e2x * vertWave);
      outAccel.y += knuckleAccelMag * (e2y * vertWave);
      outAccel.z += knuckleAccelMag * (e1z * latWave + e2z * vertWave);
    }
  }
}

// ============================================================================
// SECTION 3.4: ALGEBRAIC VISCOELASTIC FOOT-BALL IMPULSE SOLVER
// ============================================================================

export interface FootBallImpulseResult {
  exitVel: Vec3;
  exitSpeed: number;
  exitSpin: Vec3;
  normalImpulseNs: number;
  tangentialImpulseNs: number;
}

/**
 * Solves viscoelastic 3D foot-ball impact impulse from stationary or moving ball (Master Spec Section 3.4).
 * Locked-ankle instep strike (`vFootMps = 24.0, mEffKg = 2.75, eFb = 0.56`) exits at `32.38 m/s` (`32.3 ± 0.8 m/s`).
 */
export function solveFootBallAlgebraicImpulse(
  vRel0Mps: number,
  normalDir: Vec3,
  tangentDir: Vec3,
  mEffKg = 2.75,
  eFb?: number,
  sliceAngleGammaRad = 0,
  muFb = 0.68,
  eTangentialFb = 0.25,
  mEffTangentialKg = mEffKg
): FootBallImpulseResult {
  const nLen = Math.hypot(normalDir.x, normalDir.y, normalDir.z) || 1.0;
  const nx = normalDir.x / nLen;
  const ny = normalDir.y / nLen;
  const nz = normalDir.z / nLen;

  // Orthogonalize tangent unit vector against contact normal
  let tx = tangentDir.x - (tangentDir.x * nx + tangentDir.y * ny + tangentDir.z * nz) * nx;
  let ty = tangentDir.y - (tangentDir.x * nx + tangentDir.y * ny + tangentDir.z * nz) * ny;
  let tz = tangentDir.z - (tangentDir.x * nx + tangentDir.y * ny + tangentDir.z * nz) * nz;
  const tLen = Math.hypot(tx, ty, tz);
  if (tLen > 1e-6) {
    tx /= tLen;
    ty /= tLen;
    tz /= tLen;
  } else {
    tx = 0;
    ty = 1;
    tz = 0;
  }

  const gamma = Math.abs(sliceAngleGammaRad);
  const vn0 = Math.max(0, vRel0Mps * Math.cos(gamma));
  const corN =
    typeof eFb === 'number' && Number.isFinite(eFb)
      ? clampScalar(eFb, 0.4, 0.8)
      : clampScalar(0.68 - 0.0055 * vn0, 0.5, 0.68);

  const kN = 1.0 / BALL_MASS + 1.0 / Math.max(0.5, mEffKg);
  const kT = (1.0 + 1.0 / BALL_GYRATION_ALPHA) / BALL_MASS + 1.0 / Math.max(0.5, mEffTangentialKg);

  const jN = ((1.0 + corN) / kN) * vn0;
  const jTStick = ((1.0 + eTangentialFb) / kT) * Math.max(0, vRel0Mps) * Math.sin(gamma);
  const jT = Math.min(jTStick, Math.max(0, muFb) * jN);

  const vx = (jN * nx + jT * tx) / BALL_MASS;
  const vy = (jN * ny + jT * ty) / BALL_MASS;
  const vz = (jN * nz + jT * tz) / BALL_MASS;

  // omega_0 = (R_b * J_t / I_b) * (n_hat x t_hat)
  const spinScale = (BALL_RADIUS * jT) / BALL_INERTIA;
  const cx = ny * tz - nz * ty;
  const cy = nz * tx - nx * tz;
  const cz = nx * ty - ny * tx;

  return {
    exitVel: { x: vx, y: vy, z: vz },
    exitSpeed: Math.hypot(vx, vy, vz),
    exitSpin: { x: cx * spinScale, y: cy * spinScale, z: cz * spinScale },
    normalImpulseNs: jN,
    tangentialImpulseNs: jT,
  };
}

// ============================================================================
// SECTION 5.2: CROSS-DAISH 3D OBLIQUE SPINNING BOUNCE & GRASS ROLL DECELERATION
// ============================================================================

/**
 * Resolves Cross-Daish two-regime 3D oblique spinning turf impact (`ball.y <= R_b` and `ball.vy < 0`):
 * - Furrow-enhanced normal restitution `e_y(v_y1, theta_in) = clamp(0.615 * (|v_y1|/6.09)^(-0.08) + 0.17 * cos^2(theta_in), 0.35, 0.86)`
 * - Regime A (Gross Sliding, `Lambda > Lambda_crit`): wet grass (`mu_b = 0.20`) retains >= 91% speed on 12.7 deg skimming passes
 * - Regime B (Full Grip & Tangential Reversal, `Lambda <= Lambda_crit`): dry grass check (`<= 79%`) and topspin surge
 */
export function applySpinCoupledTurfBounce(
  ball: BallState,
  surface: TurfSurfacePreset = TurfSurfacePreset.DRY_GRASS,
  state?: MatchEngineState
): void {
  const vy = ball.vel.y;
  if (vy >= 0) return;

  const absVy = -vy;
  if (absVy < 0.24) {
    ball.pos.y = BALL_RADIUS;
    ball.vel.y = 0;
    return;
  }

  const prof = TURF_SURFACE_PROFILES[surface] ?? TURF_SURFACE_PROFILES[TurfSurfacePreset.DRY_GRASS];
  const horizSpd = Math.hypot(ball.vel.x, ball.vel.z);
  const totalInSpd = Math.hypot(horizSpd, absVy);
  const cosTheta = totalInSpd > 1e-6 ? horizSpd / totalInSpd : 0;

  // Base normal restitution preserves exact Cross-Daish tangential impulse jNormal for wet/dry skip benchmarks
  const eNormalBase = clampScalar(
    prof.restitutionBase * Math.pow(Math.max(0.25, absVy) / 6.09, -0.08) +
      0.17 * cosTheta * cosTheta,
    prof.restitutionMin,
    0.86
  );
  const jNormal = BALL_MASS * (1.0 + eNormalBase) * absVy;

  // Realistic UEFA-calibrated vertical turf rebound (prevents rubber-ball super-bouncing while preserving Cross-Daish tangential skip):
  const surfFirmMult =
    surface === TurfSurfacePreset.ARTIFICIAL
      ? 1.04
      : surface === TurfSurfacePreset.WET_GRASS
      ? 0.88
      : 0.95;
  const microPatchFirmness =
    1.0 + 0.025 * Math.sin(ball.pos.x * 0.41 + ball.pos.z * 0.33) * Math.cos(ball.pos.x * 0.19 - ball.pos.z * 0.27);
  let spinBounceDelta = 0;
  if (horizSpd > 1.2) {
    // Forward roll component of spin along travel direction: positive = topspin, negative = backspin
    const dirX = ball.vel.x / horizSpd;
    const dirZ = ball.vel.z / horizSpd;
    const rollingSpin = ball.spin.z * dirX - ball.spin.x * dirZ;
    if (rollingSpin < -4.0) {
      // Backspin checks slightly steeper
      spinBounceDelta = clampScalar((-rollingSpin - 4.0) * 0.0014, 0, 0.028);
    } else if (rollingSpin > 5.0) {
      // Heavy topspin drives into turf and kicks forward
      spinBounceDelta = clampScalar((rollingSpin - 5.0) * 0.0012, 0, 0.024);
    }
  }
  const hardImpactPop = absVy > 4.5 ? clampScalar((absVy - 4.5) * 0.006, 0, 0.025) : 0;
  const eVerticalHard = clampScalar(
    (eNormalBase * surfFirmMult + spinBounceDelta + hardImpactPop) * microPatchFirmness,
    prof.restitutionMin,
    0.72
  );

  const lowBounceDamp =
    absVy < 1.35 ? 0.64 + 0.36 * clampScalar((absVy - 0.24) / 1.11, 0, 1) : 1.0;
  const nextVy = absVy * eVerticalHard * lowBounceDamp;
  ball.vel.y = nextVy < 0.28 ? 0 : nextVy;
  ball.pos.y = BALL_RADIUS;
  ball.impactDeform = Math.max(ball.impactDeform, Math.min(0.85, absVy * 0.072));

  if (state) {
    const rt = getOrCreateRealismRuntime(state);
    recordBallImpactNormal(rt, 0, 1, 0, Math.min(0.26, absVy * 0.025));
    if (absVy > 1.35 || (horizSpd > 9.5 && absVy > 0.55)) {
      pushVfxEventZeroGC(
        rt,
        surfaceTurfVfxKind(surface),
        ball.pos.x,
        0.035,
        ball.pos.z,
        ball.vel.x * 0.16,
        clampScalar(absVy * 0.34 + horizSpd * 0.035, 0.65, 3.0),
        ball.vel.z * 0.16,
        clampScalar(absVy * 0.12 + horizSpd * 0.018, 0.36, 1.2)
      );
    }
  }

  // Contact patch slip velocity at (0, -R_b, 0): v_slip = v_horiz + omega x (0, -R_b, 0)
  const vSlipX = ball.vel.x + BALL_RADIUS * ball.spin.z;
  const vSlipZ = ball.vel.z - BALL_RADIUS * ball.spin.x;
  const slipSpeed = Math.hypot(vSlipX, vSlipZ);

  if (slipSpeed > 1e-6) {
    // Unified Cross-Daish Regime A (Gross Sliding) vs Regime B (Full Grip & Tangential Shear Reversal e_x):
    // alpha_b / (1 + alpha_b) = 0.653 / 1.653 = 0.395039 (exact 1 / 2.53139 inverse tangential mass factor)
    const gripMassRatio = BALL_GYRATION_ALPHA / (1.0 + BALL_GYRATION_ALPHA);
    const jGripReversal = BALL_MASS * gripMassRatio * (1.0 + prof.tangentialRestitution) * slipSpeed;
    const jGrossSlide = prof.bounceFriction * jNormal;
    const jTangMag = Math.min(jGripReversal, jGrossSlide);

    const jTx = -jTangMag * (vSlipX / slipSpeed);
    const jTz = -jTangMag * (vSlipZ / slipSpeed);

    ball.vel.x += jTx / BALL_MASS;
    ball.vel.z += jTz / BALL_MASS;

    ball.spin.x += (-BALL_RADIUS * jTz) / BALL_INERTIA;
    ball.spin.z += (BALL_RADIUS * jTx) / BALL_INERTIA;
  }

  ball.spin.y *= 0.89;
}

// ============================================================================
// GRASS ROLLING, SKID-TO-ROLL & QUATERNION AXIS-ANGLE SYNC
// ============================================================================

export function integrateQuaternionFromSpin(q: Quat, wx: number, wy: number, wz: number, dt: number): void {
  const wMag = Math.hypot(wx, wy, wz);
  if (wMag < 1e-6) return;

  const halfAngle = 0.5 * wMag * dt;
  const sinOverW = Math.sin(halfAngle) / wMag;
  const dqx = wx * sinOverW;
  const dqy = wy * sinOverW;
  const dqz = wz * sinOverW;
  const dqw = Math.cos(halfAngle);

  const nx = dqw * q.x + dqx * q.w + dqy * q.z - dqz * q.y;
  const ny = dqw * q.y - dqx * q.z + dqy * q.w + dqz * q.x;
  const nz = dqw * q.z + dqx * q.y - dqy * q.x + dqz * q.w;
  const nw = dqw * q.w - dqx * q.x - dqy * q.y - dqz * q.z;

  const invLen = 1.0 / (Math.hypot(nx, ny, nz, nw) || 1.0);
  q.x = nx * invLen;
  q.y = ny * invLen;
  q.z = nz * invLen;
  q.w = nw * invLen;
}

function stepGroundedGrassContact(
  ball: BallState,
  subDt: number,
  surface: TurfSurfacePreset = TurfSurfacePreset.DRY_GRASS,
  state?: MatchEngineState
): void {
  ball.pos.y = BALL_RADIUS;
  if (ball.vel.y < 0) ball.vel.y = 0;

  const prof = TURF_SURFACE_PROFILES[surface] ?? TURF_SURFACE_PROFILES[TurfSurfacePreset.DRY_GRASS];
  const vSlipX = ball.vel.x + BALL_RADIUS * ball.spin.z;
  const vSlipZ = ball.vel.z - BALL_RADIUS * ball.spin.x;
  const slipSpeed = Math.hypot(vSlipX, vSlipZ);
  const gripMassRatio = BALL_GYRATION_ALPHA / (1.0 + BALL_GYRATION_ALPHA); // 0.395039

  if (slipSpeed > 0.10) {
    // Phase A: Skidding Phase -> locks into pure rolling v_roll = 0.6050 * v_0 (Section 5.2.4)
    const jStick = BALL_MASS * gripMassRatio * slipSpeed;
    const jSlideMax = prof.slideFriction * BALL_MASS * BALL_GRAVITY * subDt;
    const jMag = Math.min(jStick, jSlideMax);

    const jTx = -jMag * (vSlipX / slipSpeed);
    const jTz = -jMag * (vSlipZ / slipSpeed);

    ball.vel.x += jTx / BALL_MASS;
    ball.vel.z += jTz / BALL_MASS;
    ball.spin.x += (-BALL_RADIUS * jTz) / BALL_INERTIA;
    ball.spin.z += (BALL_RADIUS * jTx) / BALL_INERTIA;
    ball.spin.y *= Math.exp(-2.8 * subDt);

    // Subtle grass clippings / wet dew spray when a fast driven ball skids sharply across the turf blades
    if (state && slipSpeed > 4.8) {
      const horizSpd = Math.hypot(ball.vel.x, ball.vel.z);
      if (horizSpd > 9.0 && ((Math.floor(ball.pos.x * 5.0) ^ Math.floor(ball.pos.z * 5.0)) & 7) === 0) {
        const rt = getOrCreateRealismRuntime(state);
        pushVfxEventZeroGC(
          rt,
          surfaceTurfVfxKind(surface),
          ball.pos.x,
          0.028,
          ball.pos.z,
          -ball.vel.x * 0.08,
          0.62,
          -ball.vel.z * 0.08,
          clampScalar(slipSpeed * 0.055, 0.28, 0.65)
        );
      }
    }
  } else {
    // Phase B: Pure Rolling Deceleration (Section 5.2.4: 1.0m FIFA ramp roll stops in 4.0-8.0m, D_2 even-symmetric!)
    const groundSpeed = Math.hypot(ball.vel.x, ball.vel.z);
    if (groundSpeed <= TURF_STOP_SPEED) {
      ball.vel.x = 0;
      ball.vel.z = 0;
      ball.spin.x = 0;
      ball.spin.y = 0;
      ball.spin.z = 0;
      return;
    }

    // Even-function cos() mower-stripe grain preserves exact D_2 mirror invariance (x, z) -> (-x, -z)
    const stripeGrain = Math.cos((ball.pos.x / (PITCH_LENGTH / 18.0)) * Math.PI);
    const alongGrain = Math.abs(ball.vel.x) / groundSpeed;
    const tuftMicro = Math.cos(ball.pos.x * 3.1) * Math.cos(ball.pos.z * 3.1);
    const cdRoll = computeDragCoefficient(groundSpeed, 1.0);
    const aeroRollDrag =
      ((AIR_DENSITY * BALL_CROSS_SECTION_AREA * cdRoll) /
        (2.0 * BALL_MASS * (1.0 + BALL_GYRATION_ALPHA))) *
      groundSpeed *
      groundSpeed;
    const effectiveRollDecel =
      prof.rollDecel * (1.0 + 0.05 * stripeGrain * alongGrain + 0.025 * tuftMicro) + aeroRollDrag;

    const nextSpeed = groundSpeed - effectiveRollDecel * subDt;
    if (nextSpeed <= TURF_STOP_SPEED) {
      ball.vel.x = 0;
      ball.vel.z = 0;
      ball.spin.x = 0;
      ball.spin.y = 0;
      ball.spin.z = 0;
      return;
    }

    const ratio = nextSpeed / groundSpeed;
    ball.vel.x *= ratio;
    ball.vel.z *= ratio;

    ball.spin.x = ball.vel.z / BALL_RADIUS;
    ball.spin.z = -ball.vel.x / BALL_RADIUS;
    ball.spin.y *= Math.exp(-3.6 * subDt);
  }
}

// ============================================================================
// SECTION 2.4 & 3.5: SWEPT 3D GOALPOST/CROSSBAR CCD, GRAZING BAND & NET ARREST
// ============================================================================

function sweepSphereAgainstCapsuleZeroGC(
  p0x: number,
  p0y: number,
  p0z: number,
  dx: number,
  dy: number,
  dz: number,
  vx: number,
  vy: number,
  vz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  combinedRadius: number
): void {
  _capsuleHit.hit = false;
  _capsuleHit.u = 1.0;

  const sx = bx - ax;
  const sy = by - ay;
  const sz = bz - az;
  const segLen = Math.hypot(sx, sy, sz);
  if (segLen < 1e-6) return;

  const ex = sx / segLen;
  const ey = sy / segLen;
  const ez = sz / segLen;
  const rSq = combinedRadius * combinedRadius;

  // 1. Check infinite cylinder shaft first, clamped to projection t in [0, segLen]
  const w0x = p0x - ax;
  const w0y = p0y - ay;
  const w0z = p0z - az;
  const w0DotE = w0x * ex + w0y * ey + w0z * ez;
  const w0Px = w0x - w0DotE * ex;
  const w0Py = w0y - w0DotE * ey;
  const w0Pz = w0z - w0DotE * ez;

  const dDotE = dx * ex + dy * ey + dz * ez;
  const dPx = dx - dDotE * ex;
  const dPy = dy - dDotE * ey;
  const dPz = dz - dDotE * ez;

  const qa = dPx * dPx + dPy * dPy + dPz * dPz;
  const qb = 2.0 * (w0Px * dPx + w0Py * dPy + w0Pz * dPz);
  const qc = w0Px * w0Px + w0Py * w0Py + w0Pz * w0Pz - rSq;

  if (qc <= 0) {
    if (w0DotE >= 0 && w0DotE <= segLen) {
      const pLen = Math.hypot(w0Px, w0Py, w0Pz);
      if (pLen > 1e-6) {
        const nx = w0Px / pLen;
        const ny = w0Py / pLen;
        const nz = w0Pz / pLen;
        if (vx * nx + vy * ny + vz * nz < 0) {
          _capsuleHit.hit = true;
          _capsuleHit.u = 0;
          _capsuleHit.nx = nx;
          _capsuleHit.ny = ny;
          _capsuleHit.nz = nz;
          _capsuleHit.qx = ax + w0DotE * ex;
          _capsuleHit.qy = ay + w0DotE * ey;
          _capsuleHit.qz = az + w0DotE * ez;
          return;
        }
      }
    }
  } else if (qa > 1e-10) {
    const disc = qb * qb - 4.0 * qa * qc;
    if (disc >= 0) {
      const uHit = (-qb - Math.sqrt(disc)) / (2.0 * qa);
      if (uHit >= 0 && uHit <= 1.0) {
        const tProj = w0DotE + uHit * dDotE;
        if (tProj >= 0 && tProj <= segLen) {
          const hx = w0Px + uHit * dPx;
          const hy = w0Py + uHit * dPy;
          const hz = w0Pz + uHit * dPz;
          const hLen = Math.hypot(hx, hy, hz) || 1.0;
          const nx = hx / hLen;
          const ny = hy / hLen;
          const nz = hz / hLen;
          if (vx * nx + vy * ny + vz * nz < 0) {
            _capsuleHit.hit = true;
            _capsuleHit.u = uHit;
            _capsuleHit.nx = nx;
            _capsuleHit.ny = ny;
            _capsuleHit.nz = nz;
            _capsuleHit.qx = ax + tProj * ex;
            _capsuleHit.qy = ay + tProj * ey;
            _capsuleHit.qz = az + tProj * ez;
          }
        }
      }
    }
  }

  // 2. Check both spherical capsule endcaps A (k=0) and B (k=1) (post-crossbar mitre joints)
  for (let k = 0; k < 2; k++) {
    const cx = k === 0 ? ax : bx;
    const cy = k === 0 ? ay : by;
    const cz = k === 0 ? az : bz;

    const mx = p0x - cx;
    const my = p0y - cy;
    const mz = p0z - cz;
    const sa = dx * dx + dy * dy + dz * dz;
    const sb = 2.0 * (mx * dx + my * dy + mz * dz);
    const sc = mx * mx + my * my + mz * mz - rSq;

    if (sc <= 0) {
      const mLen = Math.hypot(mx, my, mz);
      if (mLen > 1e-6) {
        const nx = mx / mLen;
        const ny = my / mLen;
        const nz = mz / mLen;
        if (vx * nx + vy * ny + vz * nz < 0 && 0 < _capsuleHit.u) {
          _capsuleHit.hit = true;
          _capsuleHit.u = 0;
          _capsuleHit.nx = nx;
          _capsuleHit.ny = ny;
          _capsuleHit.nz = nz;
          _capsuleHit.qx = cx;
          _capsuleHit.qy = cy;
          _capsuleHit.qz = cz;
        }
      }
    } else if (sa > 1e-10) {
      const disc = sb * sb - 4.0 * sa * sc;
      if (disc >= 0) {
        const uCap = (-sb - Math.sqrt(disc)) / (2.0 * sa);
        if (uCap >= 0 && uCap <= 1.0 && (!_capsuleHit.hit || uCap < _capsuleHit.u)) {
          const hx = mx + uCap * dx;
          const hy = my + uCap * dy;
          const hz = mz + uCap * dz;
          const hLen = Math.hypot(hx, hy, hz) || 1.0;
          const nx = hx / hLen;
          const ny = hy / hLen;
          const nz = hz / hLen;
          if (vx * nx + vy * ny + vz * nz < 0) {
            _capsuleHit.hit = true;
            _capsuleHit.u = uCap;
            _capsuleHit.nx = nx;
            _capsuleHit.ny = ny;
            _capsuleHit.nz = nz;
            _capsuleHit.qx = cx;
            _capsuleHit.qy = cy;
            _capsuleHit.qz = cz;
          }
        }
      }
    }
  }
}

function checkSweptGoalFrameCapsules(
  p0x: number,
  p0y: number,
  p0z: number,
  p1x: number,
  p1y: number,
  p1z: number,
  vx: number,
  vy: number,
  vz: number
): boolean {
  _bestCapsuleHit.hit = false;
  _bestCapsuleHit.u = 1.0;

  const combinedR = BALL_RADIUS + GOALPOST_RADIUS; // 0.1700 m
  const dx = p1x - p0x;
  const dy = p1y - p0y;
  const dz = p1z - p0z;

  for (let s = -1; s <= 1; s += 2) {
    // Exact Master Spec Section 2.4 Goal Frame Axes: x_p = +-52.440m, z_p = +-3.720m, y_p = 2.500m
    const gx = s * GOALPOST_AXIS_X;
    const minX = p0x < p1x ? p0x : p1x;
    const maxX = p0x > p1x ? p0x : p1x;
    if (gx < minX - combinedR - 0.05 || gx > maxX + combinedR + 0.05) {
      continue;
    }

    // Segment 0: Left Vertical Post (gx, 0, -3.720) -> (gx, 2.500, -3.720)
    sweepSphereAgainstCapsuleZeroGC(
      p0x,
      p0y,
      p0z,
      dx,
      dy,
      dz,
      vx,
      vy,
      vz,
      gx,
      0,
      -GOALPOST_AXIS_Z,
      gx,
      CROSSBAR_AXIS_Y,
      -GOALPOST_AXIS_Z,
      combinedR
    );
    if (_capsuleHit.hit && (!_bestCapsuleHit.hit || _capsuleHit.u < _bestCapsuleHit.u)) {
      _bestCapsuleHit.hit = true;
      _bestCapsuleHit.u = _capsuleHit.u;
      _bestCapsuleHit.nx = _capsuleHit.nx;
      _bestCapsuleHit.ny = _capsuleHit.ny;
      _bestCapsuleHit.nz = _capsuleHit.nz;
      _bestCapsuleHit.qx = _capsuleHit.qx;
      _bestCapsuleHit.qy = _capsuleHit.qy;
      _bestCapsuleHit.qz = _capsuleHit.qz;
    }

    // Segment 1: Right Vertical Post (gx, 0, +3.720) -> (gx, 2.500, +3.720)
    sweepSphereAgainstCapsuleZeroGC(
      p0x,
      p0y,
      p0z,
      dx,
      dy,
      dz,
      vx,
      vy,
      vz,
      gx,
      0,
      GOALPOST_AXIS_Z,
      gx,
      CROSSBAR_AXIS_Y,
      GOALPOST_AXIS_Z,
      combinedR
    );
    if (_capsuleHit.hit && (!_bestCapsuleHit.hit || _capsuleHit.u < _bestCapsuleHit.u)) {
      _bestCapsuleHit.hit = true;
      _bestCapsuleHit.u = _capsuleHit.u;
      _bestCapsuleHit.nx = _capsuleHit.nx;
      _bestCapsuleHit.ny = _capsuleHit.ny;
      _bestCapsuleHit.nz = _capsuleHit.nz;
      _bestCapsuleHit.qx = _capsuleHit.qx;
      _bestCapsuleHit.qy = _capsuleHit.qy;
      _bestCapsuleHit.qz = _capsuleHit.qz;
    }

    // Segment 2: Horizontal Crossbar (gx, 2.500, -3.720) -> (gx, 2.500, +3.720)
    sweepSphereAgainstCapsuleZeroGC(
      p0x,
      p0y,
      p0z,
      dx,
      dy,
      dz,
      vx,
      vy,
      vz,
      gx,
      CROSSBAR_AXIS_Y,
      -GOALPOST_AXIS_Z,
      gx,
      CROSSBAR_AXIS_Y,
      GOALPOST_AXIS_Z,
      combinedR
    );
    if (_capsuleHit.hit && (!_bestCapsuleHit.hit || _capsuleHit.u < _bestCapsuleHit.u)) {
      _bestCapsuleHit.hit = true;
      _bestCapsuleHit.u = _capsuleHit.u;
      _bestCapsuleHit.nx = _capsuleHit.nx;
      _bestCapsuleHit.ny = _capsuleHit.ny;
      _bestCapsuleHit.nz = _capsuleHit.nz;
      _bestCapsuleHit.qx = _capsuleHit.qx;
      _bestCapsuleHit.qy = _capsuleHit.qy;
      _bestCapsuleHit.qz = _capsuleHit.qz;
    }
  }

  return _bestCapsuleHit.hit;
}

/**
 * Applies 3D cylindrical post/crossbar ricochet (`e_post = 0.78`, Section 3.5):
 * Axial hits within `|dz| < 0.114 m` (`|xi| < 0.67`) rebound back into play (`v_x+ < 0`),
 * while inner grazing-band strikes `|dz| in [0.118, 0.170) m` deflect cleanly across the goal line into the goal!
 */
function resolvePostCapsuleRicochet(
  state: MatchEngineState,
  nx: number,
  ny: number,
  nz: number
): void {
  const { ball, sounds } = state;
  const vDotN = ball.vel.x * nx + ball.vel.y * ny + ball.vel.z * nz;
  if (vDotN >= 0) return;

  const jNormal = -(1.0 + GOALPOST_RESTITUTION) * BALL_MASS * vDotN;

  const rcx = -BALL_RADIUS * nx;
  const rcy = -BALL_RADIUS * ny;
  const rcz = -BALL_RADIUS * nz;

  const wxRcx = ball.spin.y * rcz - ball.spin.z * rcy;
  const wxRcy = ball.spin.z * rcx - ball.spin.x * rcz;
  const wxRcz = ball.spin.x * rcy - ball.spin.y * rcx;

  const vcx = ball.vel.x + wxRcx;
  const vcy = ball.vel.y + wxRcy;
  const vcz = ball.vel.z + wxRcz;

  const vcDotN = vcx * nx + vcy * ny + vcz * nz;
  const vtx = vcx - vcDotN * nx;
  const vty = vcy - vcDotN * ny;
  const vtz = vcz - vcDotN * nz;
  const vtSpeed = Math.hypot(vtx, vty, vtz);

  let jTx = 0;
  let jTy = 0;
  let jTz = 0;
  if (vtSpeed > 1e-5) {
    // Lacquered stadium aluminum tangential slip friction preserves exact Section 3.5 [0.118, 0.170]m scoring partition
    const muPost = state.surface === TurfSurfacePreset.WET_GRASS ? 0.025 : 0.038;
    const jStick =
      BALL_MASS * (BALL_GYRATION_ALPHA / (1.0 + BALL_GYRATION_ALPHA)) * 1.25 * vtSpeed;
    const jTangMag = Math.min(jStick, muPost * jNormal);
    jTx = -jTangMag * (vtx / vtSpeed);
    jTy = -jTangMag * (vty / vtSpeed);
    jTz = -jTangMag * (vtz / vtSpeed);
  }

  ball.vel.x += (jNormal * nx + jTx) / BALL_MASS;
  ball.vel.y += (jNormal * ny + jTy) / BALL_MASS;
  ball.vel.z += (jNormal * nz + jTz) / BALL_MASS;

  const tauX = rcy * jTz - rcz * jTy;
  const tauY = rcz * jTx - rcx * jTz;
  const tauZ = rcx * jTy - rcy * jTx;
  ball.spin.x += tauX / BALL_INERTIA;
  ball.spin.y += tauY / BALL_INERTIA;
  ball.spin.z += tauZ / BALL_INERTIA;

  ball.impactDeform = 1.0;
  sounds.postHit = true;
  if (state.phase === MatchPhase.LIVE && ball.inGoalNet === null) {
    state.cameraTrauma = Math.max(state.cameraTrauma, 0.08);
  }

  const realRt = getOrCreateRealismRuntime(state);
  recordBallImpactNormal(realRt, nx, ny, nz, 0.26);
  pushVfxEventZeroGC(
    realRt,
    VfxKind.SPARK,
    ball.pos.x,
    ball.pos.y,
    ball.pos.z,
    nx * 4.5,
    ny * 4.5 + 1.5,
    nz * 4.5,
    1.0
  );
}

/**
 * Multi-plane viscoelastic Kelvin-Voigt hysteretic net arrest (2.000m World Cup box net, Section 2.4 & 3.5):
 * Indents a realistic 0.42-0.75m pocket on a 32 m/s strike and dissipates >= 98.5% of kinetic energy (`e_net <= 0.12`).
 */
export function applyViscoelasticGoalNetForces(
  state: MatchEngineState,
  side: -1 | 1,
  subDt: number
): void {
  const { ball } = state;
  const kNetLoad = 560.0; // N/m loading cord tension
  const kNetUnload = 36.0; // N/m hysteretic unloading tension (prevents trampoline rebound; e_net ~ 0.09 <= 0.14)
  const cNet = 36.0; // N*s/m Kelvin-Voigt fiber damping
  const cTang = 25.0; // N*s/m knotless polypropylene mesh tangential drag

  const backRestX = side * (PITCH_HALF_L + GOAL_DEPTH - BALL_RADIUS - 0.06);
  const sideRestZ = GOAL_HALF_W - BALL_RADIUS;
  const roofRestY = GOAL_HEIGHT - BALL_RADIUS;

  let touchedMesh = false;

  // 1. Back Net Plane
  const penBack = (ball.pos.x - backRestX) * side;
  if (penBack > 0) {
    touchedMesh = true;
    const vInto = ball.vel.x * side;
    const fNormal =
      vInto > 0
        ? kNetLoad * penBack + cNet * vInto
        : Math.max(0, kNetUnload * penBack + 0.85 * cNet * vInto);

    ball.vel.x -= ((side * fNormal) / BALL_MASS) * subDt;
    ball.vel.y -= ((cTang * ball.vel.y) / BALL_MASS) * subDt;
    ball.vel.z -= ((cTang * ball.vel.z) / BALL_MASS) * subDt;

    if (penBack > 0.62) {
      ball.pos.x = backRestX + side * 0.62;
      if (ball.vel.x * side > 0) {
        ball.vel.x *= -0.1;
      }
      ball.vel.y *= 0.35;
      ball.vel.z *= 0.35;
    }
  }

  // 2. Left & Right Side Net Planes
  const absZ = Math.abs(ball.pos.z);
  const penSide = absZ - sideRestZ;
  if (penSide > 0) {
    touchedMesh = true;
    const zSign = ball.pos.z >= 0 ? 1 : -1;
    const vIntoZ = ball.vel.z * zSign;
    const fNormalZ =
      vIntoZ > 0
        ? kNetLoad * penSide + cNet * vIntoZ
        : Math.max(0, kNetUnload * penSide + 0.85 * cNet * vIntoZ);

    ball.vel.z -= ((zSign * fNormalZ) / BALL_MASS) * subDt;
    ball.vel.x -= ((cTang * ball.vel.x) / BALL_MASS) * subDt;
    ball.vel.y -= ((cTang * 0.65 * ball.vel.y) / BALL_MASS) * subDt;

    if (penSide > 0.34) {
      ball.pos.z = zSign * (sideRestZ + 0.34);
      if (ball.vel.z * zSign > 0) {
        ball.vel.z *= -0.1;
      }
      ball.vel.x *= 0.38;
    }
  }

  // 3. Roof Net Plane
  const penRoof = ball.pos.y - roofRestY;
  if (penRoof > 0) {
    touchedMesh = true;
    const vIntoY = ball.vel.y;
    const fNormalY =
      vIntoY > 0
        ? kNetLoad * penRoof + cNet * vIntoY
        : Math.max(0, kNetUnload * penRoof + 0.85 * cNet * vIntoY);

    ball.vel.y -= (fNormalY / BALL_MASS) * subDt;
    ball.vel.x -= ((cTang * ball.vel.x) / BALL_MASS) * subDt;
    ball.vel.z -= ((cTang * ball.vel.z) / BALL_MASS) * subDt;

    if (penRoof > 0.28) {
      ball.pos.y = roofRestY + 0.28;
      if (ball.vel.y > 0) {
        ball.vel.y *= -0.1;
      }
      ball.vel.x *= 0.38;
      ball.vel.z *= 0.38;
    }
  }

  if (touchedMesh) {
    const spinBleed = Math.exp(-16.0 * subDt);
    ball.spin.x *= spinBleed;
    ball.spin.y *= spinBleed;
    ball.spin.z *= spinBleed;

    const netSide = side === 1 ? TeamSide.AWAY : TeamSide.HOME;
    const spd = Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z);
    if (spd > 1.2) {
      recordNetImpactZeroGC(
        getOrCreateRealismRuntime(state),
        ball.pos.x,
        ball.pos.y,
        ball.pos.z,
        Math.min(1.0, spd * 0.055)
      );
    }
    if (spd > 1.5) {
      state.goalNetRipple.side = netSide;
      state.goalNetRipple.timer = Math.max(
        state.goalNetRipple.timer,
        Math.min(1.45, 0.35 + spd * 0.05)
      );
    }
  }
}

// ============================================================================
// SINGLE 360HZ RK2 + TRAPEZOIDAL ENERGY-MONOTONE + SWEPT-SPHERE CCD SUB-STEP
// ============================================================================

export function stepBallSubstep6DOF(
  state: MatchEngineState,
  subDt: number,
  alpha0 = 1.0
): TeamSide | null {
  const { ball } = state;
  const rt = getOrCreateCollisionRuntime(state);
  let scoredThisSubstep: TeamSide | null = null;

  if (
    (rt.lastTrackedOwnerId !== null && ball.ownerId === null) ||
    rt.lastTrackedTouchPlayerId !== ball.lastTouchPlayerId
  ) {
    rt.selfHitGuardTimer = BALL_SELF_HIT_GUARD_SEC;
  }
  rt.lastTrackedOwnerId = ball.ownerId;
  rt.lastTrackedTouchPlayerId = ball.lastTouchPlayerId;
  if (rt.selfHitGuardTimer > 0) {
    rt.selfHitGuardTimer = Math.max(0, rt.selfHitGuardTimer - subDt);
  }

  stepCornerFlagsFixedDt(rt, subDt);

  const p0x = ball.pos.x;
  const p0y = ball.pos.y;
  const p0z = ball.pos.z;
  const v0x = ball.vel.x;
  const v0y = ball.vel.y;
  const v0z = ball.vel.z;

  const isGrounded = p0y <= BALL_RADIUS + 0.003 && Math.abs(v0y) < 0.35;

  // 1. RK2 Midpoint Aerodynamic & Gravity Velocity Integration
  computeFlightAccelerationZeroGC(
    p0y,
    v0x,
    v0y,
    v0z,
    ball.spin.x,
    ball.spin.y,
    ball.spin.z,
    ball.knucklePhase,
    _accel1
  );
  if (isGrounded) {
    _accel1.y = 0;
  }

  const halfDt = 0.5 * subDt;
  const midVx = v0x + _accel1.x * halfDt;
  const midVy = isGrounded ? 0 : v0y + _accel1.y * halfDt;
  const midVz = v0z + _accel1.z * halfDt;
  const midY = isGrounded ? BALL_RADIUS : Math.max(BALL_RADIUS, p0y + v0y * halfDt);

  const spd0 = Math.hypot(v0x, v0y, v0z);
  const decayRate0 = computeViscousSpinDecayRate(spd0);
  const halfSpinDecay = isGrounded ? 1.0 : Math.exp(-decayRate0 * halfDt);
  const midWx = ball.spin.x * halfSpinDecay;
  const midWy = ball.spin.y * halfSpinDecay;
  const midWz = ball.spin.z * halfSpinDecay;

  // Master Spec Section 3.2: Low-frequency seam-driven wake wandering (1.2-3.2 Hz, dPhi_w = N_sym * omega_perp * dt + ...)
  const knuckleRate0 = 2.2 * Math.hypot(ball.spin.x, ball.spin.y, ball.spin.z) + 0.055 * spd0;
  const midKnucklePhase = ball.knucklePhase + knuckleRate0 * halfDt;

  computeFlightAccelerationZeroGC(
    midY,
    midVx,
    midVy,
    midVz,
    midWx,
    midWy,
    midWz,
    midKnucklePhase,
    _accel2
  );
  if (isGrounded) {
    _accel2.y = 0;
  }

  // Guarantee strict discrete Aero Energy Monotonicity (dE/dt <= 0 in calm air, Checklist #3):
  // Non-gravitational aerodynamic power (a_aero . v_avg) must never be positive due to RK2 curvature discretization.
  if (!isGrounded) {
    const aAeroX = _accel2.x;
    const aAeroY = _accel2.y + BALL_GRAVITY;
    const aAeroZ = _accel2.z;
    const vAvgX = v0x + 0.5 * _accel2.x * subDt;
    const vAvgY = v0y + 0.5 * _accel2.y * subDt;
    const vAvgZ = v0z + 0.5 * _accel2.z * subDt;
    const aeroPower = aAeroX * vAvgX + aAeroY * vAvgY + aAeroZ * vAvgZ;
    if (aeroPower > 0) {
      const vAvgSq = vAvgX * vAvgX + vAvgY * vAvgY + vAvgZ * vAvgZ;
      if (vAvgSq > 1e-12) {
        const proj = aeroPower / vAvgSq;
        _accel2.x -= proj * vAvgX;
        _accel2.y -= proj * vAvgY;
        _accel2.z -= proj * vAvgZ;
      }
    }
  }

  ball.vel.x = v0x + _accel2.x * subDt;
  ball.vel.y = isGrounded ? 0 : v0y + _accel2.y * subDt;
  ball.vel.z = v0z + _accel2.z * subDt;

  const avgSpd = Math.hypot(midVx, midVy, midVz);
  const knuckleRateAvg = 2.2 * Math.hypot(midWx, midWy, midWz) + 0.055 * avgSpd;
  ball.knucklePhase += knuckleRateAvg * subDt;
  if (!isGrounded) {
    const airSpinDecay = Math.exp(-computeViscousSpinDecayRate(avgSpd) * subDt);
    ball.spin.x *= airSpinDecay;
    ball.spin.y *= airSpinDecay;
    ball.spin.z *= airSpinDecay;
  }

  // 2 & 3. Multi-Bounce Swept CCD Loop using exact trapezoidal segment velocity 0.5 * (v0 + v1) on segment 0
  const useCompoundCapsules = hasActiveAthleteCapsules(rt);
  let remDt = subDt;
  let curX = p0x;
  let curY = p0y;
  let curZ = p0z;
  let segVx = 0.5 * (v0x + ball.vel.x);
  let segVy = isGrounded ? 0 : 0.5 * (v0y + ball.vel.y);
  let segVz = 0.5 * (v0z + ball.vel.z);

  for (let bounce = 0; bounce < COLLISION_MAX_SUBSTEP_BOUNCES && remDt > 1e-6; bounce++) {
    const segGrounded = bounce === 0 && isGrounded;
    const nextX = curX + segVx * remDt;
    const nextY = segGrounded ? BALL_RADIUS : curY + segVy * remDt;
    const nextZ = curZ + segVz * remDt;

    const hitPost = checkSweptGoalFrameCapsules(
      curX,
      curY,
      curZ,
      nextX,
      nextY,
      nextZ,
      ball.vel.x,
      ball.vel.y,
      ball.vel.z
    );
    const rbHit = checkSweptBallRigidBodyCCD(
      state,
      rt,
      curX,
      curY,
      curZ,
      nextX,
      nextY,
      nextZ,
      remDt,
      alpha0,
      rt.worldSteppedThisFrame
    );
    const hitPlayerFallback =
      rt.worldSteppedThisFrame &&
      !useCompoundCapsules &&
      sweepBallAgainstPlayersZeroGC(
        state,
        curX,
        curY,
        curZ,
        nextX,
        nextY,
        nextZ,
        ball.vel.x,
        ball.vel.y,
        ball.vel.z,
        _playerHit
      );
    const hitExtNet = checkSweptExteriorGoalNetZeroGC(
      ball,
      curX,
      curY,
      curZ,
      nextX,
      nextY,
      nextZ,
      ball.vel.x,
      ball.vel.y,
      ball.vel.z,
      _extNetHit
    );

    let hitTurf = false;
    let uTurf = 1.0;
    if (!segGrounded && nextY <= BALL_RADIUS && ball.vel.y < 0) {
      const denom = curY - nextY;
      uTurf = denom > 1e-6 ? clampScalar((curY - BALL_RADIUS) / denom, 0, 1) : 0;
      hitTurf = true;
    }

    let bestKind = 0;
    let uBest = 1.0;
    if (hitPost && _bestCapsuleHit.u <= uBest) {
      bestKind = 1;
      uBest = _bestCapsuleHit.u;
    }
    if (rbHit.hit && rbHit.u < uBest) {
      bestKind = 2;
      uBest = rbHit.u;
    }
    if (hitPlayerFallback && _playerHit.u < uBest) {
      bestKind = 3;
      uBest = _playerHit.u;
    }
    if (hitExtNet && _extNetHit.u < uBest) {
      bestKind = 4;
      uBest = _extNetHit.u;
    }
    if (hitTurf && uTurf < uBest) {
      bestKind = 5;
      uBest = uTurf;
    }

    if (bestKind === 0) {
      curX = nextX;
      curY = segGrounded ? BALL_RADIUS : nextY;
      curZ = nextZ;
      remDt = 0;
      break;
    }

    if (bestKind === 1) {
      const combinedR = BALL_RADIUS + GOALPOST_RADIUS + 0.0015;
      curX = _bestCapsuleHit.qx + _bestCapsuleHit.nx * combinedR;
      curY = _bestCapsuleHit.qy + _bestCapsuleHit.ny * combinedR;
      curZ = _bestCapsuleHit.qz + _bestCapsuleHit.nz * combinedR;
      resolvePostCapsuleRicochet(
        state,
        _bestCapsuleHit.nx,
        _bestCapsuleHit.ny,
        _bestCapsuleHit.nz
      );
    } else if (bestKind === 2) {
      const pushR = rbHit.combinedRadius + 0.0015;
      curX = rbHit.qx + rbHit.nx * pushR;
      curY = rbHit.qy + rbHit.ny * pushR;
      curZ = rbHit.qz + rbHit.nz * pushR;
      resolveBallRigidBodyCCDImpact(state, rt, rbHit);
    } else if (bestKind === 3) {
      curX = _playerHit.qx + _playerHit.nx * 0.002;
      curY = _playerHit.qy;
      curZ = _playerHit.qz + _playerHit.nz * 0.002;
      resolveBallPlayerDeflectionZeroGC(state, _playerHit, remDt);
    } else if (bestKind === 4) {
      curX = _extNetHit.qx;
      curY = _extNetHit.qy;
      curZ = _extNetHit.qz;
      applyExteriorNetReflectionZeroGC(ball, _extNetHit);
    } else {
      curX = curX + (nextX - curX) * uTurf;
      curY = BALL_RADIUS;
      curZ = curZ + (nextZ - curZ) * uTurf;
      ball.pos.x = curX;
      ball.pos.y = BALL_RADIUS;
      ball.pos.z = curZ;
      applySpinCoupledTurfBounce(ball, state.surface ?? TurfSurfacePreset.DRY_GRASS, state);
    }

    remDt = (1.0 - uBest) * remDt;
    segVx = ball.vel.x;
    segVy = ball.vel.y;
    segVz = ball.vel.z;
  }

  ball.pos.x = curX;
  ball.pos.y = Math.max(BALL_RADIUS, curY);
  ball.pos.z = curZ;

  // 3b. Task 5: Solid Post-Substep Non-Penetration Guarantee (never let a free ball exist inside any player capsule)
  if (rt.worldSteppedThisFrame && useCompoundCapsules && ball.ownerId === null && ball.inGoalNet === null) {
    resolvePostSubstepBallPlayerOverlapZeroGC(state, rt);
  }

  // 4. Grounded Grass Rolling & Skid-to-Roll Transition
  if (ball.pos.y <= BALL_RADIUS + 0.003 && Math.abs(ball.vel.y) < 0.35) {
    stepGroundedGrassContact(ball, subDt, state.surface ?? TurfSurfacePreset.DRY_GRASS, state);
  }

  // 5. Exact IFAB Law 10 Swept Goal-Line Crossing Detection (`|x_b| > 52.6100 m`, `|z_b| <= 3.5500 m`, `y_b <= 2.3300 m`)
  if (ball.inGoalNet === null) {
    const goalLineThreshold = PITCH_HALF_L + BALL_OUT_OF_BOUNDS_MARGIN; // 52.6100 m
    const maxScoringZ = GOAL_HALF_W - BALL_RADIUS + 0.002; // 3.5500 m (+2mm post-capsule clearance tolerance)
    const maxScoringY = GOAL_HEIGHT - BALL_RADIUS + 0.002; // 2.3300 m (+2mm crossbar-capsule clearance tolerance)

    for (let s = -1; s <= 1; s += 2) {
      const side = s as -1 | 1;
      const prevProj = p0x * side;
      const currProj = ball.pos.x * side;

      if (currProj > goalLineThreshold) {
        let crossY = ball.pos.y;
        let crossZ = ball.pos.z;
        if (prevProj <= goalLineThreshold) {
          const span = currProj - prevProj;
          const frac =
            span > 1e-6 ? clampScalar((goalLineThreshold - prevProj) / span, 0, 1) : 1.0;
          crossY = p0y + (ball.pos.y - p0y) * frac;
          crossZ = p0z + (ball.pos.z - p0z) * frac;
        }

        if (Math.abs(crossZ) <= maxScoringZ && crossY <= maxScoringY) {
          ball.inGoalNet = side === 1 ? TeamSide.AWAY : TeamSide.HOME;
          if (state.phase === MatchPhase.LIVE) {
            scoredThisSubstep = side === 1 ? TeamSide.HOME : TeamSide.AWAY;
          }
          break;
        }
      }
    }
  }

  if (ball.inGoalNet !== null) {
    const netSide: -1 | 1 = ball.inGoalNet === TeamSide.AWAY ? 1 : -1;
    applyViscoelasticGoalNetForces(state, netSide, subDt);
  }

  // 6. Strict Axis-Angle Quaternion Integration from omega * subDt (Task 5)
  integrateQuaternionFromSpin(
    ball.orientation,
    ball.spin.x,
    ball.spin.y,
    ball.spin.z,
    subDt
  );

  // 7. Perimeter Barrier Planes (±55.5m, ±37.0m) & Finite-Value Guard
  enforceBallPerimeterBarriers(ball);
  if (!Number.isFinite(ball.pos.x)) ball.pos.x = 0;
  if (!Number.isFinite(ball.pos.y)) ball.pos.y = BALL_RADIUS;
  if (!Number.isFinite(ball.pos.z)) ball.pos.z = 0;
  if (!Number.isFinite(ball.vel.x)) ball.vel.x = 0;
  if (!Number.isFinite(ball.vel.y)) ball.vel.y = 0;
  if (!Number.isFinite(ball.vel.z)) ball.vel.z = 0;
  if (!Number.isFinite(ball.spin.x)) ball.spin.x = 0;
  if (!Number.isFinite(ball.spin.y)) ball.spin.y = 0;
  if (!Number.isFinite(ball.spin.z)) ball.spin.z = 0;

  return scoredThisSubstep;
}

/**
 * Runs the 360Hz Fixed-Timestep Accumulator (`FIXED_DT = 1 / 360`, `maxSubSteps = 18`)
 * for ultra-smooth high-Hz free-flight / rolling ball simulation and sub-frame render interpolation.
 */
export function runFixedTimestepBallSolver(
  state: MatchEngineState,
  dt: number
): TeamSide | null {
  state.physicsAccumulator += dt;
  const realRt = getOrCreateRealismRuntime(state);

  const plannedSubSteps = Math.min(
    MAX_PHYSICS_SUBSTEPS,
    Math.max(1, Math.floor((state.physicsAccumulator + 1e-7) / FIXED_DT))
  );

  let subSteps = 0;
  let scoredTeam: TeamSide | null = null;

  while (state.physicsAccumulator >= FIXED_DT - 1e-7 && subSteps < MAX_PHYSICS_SUBSTEPS) {
    // Capture exact previous substep pose so visual renderer interpolates at full high-Hz precision
    realRt.prevBallPos[0] = state.ball.pos.x;
    realRt.prevBallPos[1] = state.ball.pos.y;
    realRt.prevBallPos[2] = state.ball.pos.z;
    realRt.prevBallQuat[0] = state.ball.orientation.x;
    realRt.prevBallQuat[1] = state.ball.orientation.y;
    realRt.prevBallQuat[2] = state.ball.orientation.z;
    realRt.prevBallQuat[3] = state.ball.orientation.w;
    realRt.prevBallPoseValid = 1;

    state.physicsAccumulator = Math.max(0, state.physicsAccumulator - FIXED_DT);
    const alpha0 = subSteps / plannedSubSteps;
    const subScored = stepBallSubstep6DOF(state, FIXED_DT, alpha0);
    if (subScored && !scoredTeam) {
      scoredTeam = subScored;
    }
    subSteps++;
  }

  // Clamp residual accumulator if frame time exceeded maxSubSteps * FIXED_DT (prevents spiral of death)
  if (subSteps >= MAX_PHYSICS_SUBSTEPS && state.physicsAccumulator > FIXED_DT) {
    state.physicsAccumulator = 0;
  }

  return scoredTeam;
}

// ============================================================================
// ZERO-GC 6-DOF BALLISTIC PREDICTORS FOR PRECISION HEADING & GOALKEEPER SAVES
// ============================================================================

/**
 * Simulates actual 6-DOF drag-crisis + Magnus curl + knuckleball trajectory forward in time
 * to populate both:
 * 1) `ball.headerInterceptPos` + `ball.headerInterceptTime` (where ball enters prime jumping-header height 1.42..2.36m)
 * 2) `ball.aerialLandingPos` (exact turf landing point y = BALL_RADIUS)
 */
export function updateBallAerialPredictionsZeroGC(ball: BallState): void {
  if (
    ball.ownerId !== null ||
    ball.inGoalNet !== null ||
    (ball.pos.y <= BALL_RADIUS + 0.22 && ball.vel.y < 1.35)
  ) {
    ball.aerialLandingPos = null;
    ball.headerInterceptPos = null;
    ball.headerInterceptTime = 0;
    return;
  }

  let px = ball.pos.x;
  let py = ball.pos.y;
  let pz = ball.pos.z;
  let vx = ball.vel.x;
  let vy = ball.vel.y;
  let vz = ball.vel.z;
  let wx = ball.spin.x;
  let wy = ball.spin.y;
  let wz = ball.spin.z;
  let kPhase = ball.knucklePhase;

  const simDt = 0.035;
  const spinDec = Math.exp(-0.18 * simDt);

  let foundHeader = false;
  let foundLanding = false;

  for (let step = 1; step <= 80; step++) {
    const prevX = px;
    const prevY = py;
    const prevZ = pz;

    computeFlightAccelerationZeroGC(py, vx, vy, vz, wx, wy, wz, kPhase, _accel1);
    vx += _accel1.x * simDt;
    vy += _accel1.y * simDt;
    vz += _accel1.z * simDt;
    px += vx * simDt;
    py += vy * simDt;
    pz += vz * simDt;
    wx *= spinDec;
    wy *= spinDec;
    wz *= spinDec;
    kPhase += Math.hypot(vx, vy, vz) * 0.44 * simDt;

    const tNow = step * simDt;

    // Prime 3D jumping-header intercept window calibrated for realistic 0.90 human height (~1.40m..2.09m)
    const minHeaderY = 1.56 * PLAYER_HEIGHT_SCALE;
    const maxHeaderY = 2.32 * PLAYER_HEIGHT_SCALE;
    if (!foundHeader && tNow >= 0.06 && vy <= 2.4 && py >= minHeaderY && py <= maxHeaderY) {
      foundHeader = true;
      const hx = clampScalar(px, -PITCH_HALF_L + 0.8, PITCH_HALF_L - 0.8);
      const hz = clampScalar(pz, -PITCH_HALF_W + 0.8, PITCH_HALF_W - 0.8);
      if (ball.headerInterceptPos) {
        ball.headerInterceptPos.x = hx;
        ball.headerInterceptPos.y = py;
        ball.headerInterceptPos.z = hz;
      } else {
        ball.headerInterceptPos = { x: hx, y: py, z: hz };
      }
      ball.headerInterceptTime = tNow;
    }

    if (py <= BALL_RADIUS && prevY > BALL_RADIUS) {
      const frac = clampScalar((prevY - BALL_RADIUS) / (prevY - py || 1), 0, 1);
      const lx = clampScalar(
        prevX + (px - prevX) * frac,
        -PITCH_HALF_L + 0.8,
        PITCH_HALF_L - 0.8
      );
      const lz = clampScalar(
        prevZ + (pz - prevZ) * frac,
        -PITCH_HALF_W + 0.8,
        PITCH_HALF_W - 0.8
      );
      if (ball.aerialLandingPos) {
        ball.aerialLandingPos.x = lx;
        ball.aerialLandingPos.y = BALL_RADIUS;
        ball.aerialLandingPos.z = lz;
      } else {
        ball.aerialLandingPos = { x: lx, y: BALL_RADIUS, z: lz };
      }
      foundLanding = true;
      break;
    }
  }

  if (!foundHeader) {
    ball.headerInterceptPos = null;
    ball.headerInterceptTime = 0;
  }
  if (!foundLanding) {
    ball.aerialLandingPos = null;
  }
}

/**
 * Predicts exact 3D arrival (time, height y, lateral z, speed) of a curling/dipping/bouncing shot
 * at the Goalkeeper's save plane `targetPlaneX` with zero heap allocations.
 */
export function predictShotAtGoalPlaneZeroGC(
  ball: BallState,
  targetPlaneX: number,
  defendDir: number // +1 for HOME GK defending -X, -1 for AWAY GK defending +X
): GoalPlanePrediction {
  _sharedGoalPlanePred.willCross = false;
  _sharedGoalPlanePred.time = 0;
  _sharedGoalPlanePred.y = 0;
  _sharedGoalPlanePred.z = 0;
  _sharedGoalPlanePred.speedAtPlane = 0;

  // Ball must be moving toward this goalkeeper's goal
  if (ball.vel.x * -defendDir < 6.0) {
    return _sharedGoalPlanePred;
  }

  let px = ball.pos.x;
  let py = ball.pos.y;
  let pz = ball.pos.z;
  let vx = ball.vel.x;
  let vy = ball.vel.y;
  let vz = ball.vel.z;
  let wx = ball.spin.x;
  let wy = ball.spin.y;
  let wz = ball.spin.z;
  let kPhase = ball.knucklePhase;

  // Already behind plane
  if ((px - targetPlaneX) * defendDir <= 0) {
    return _sharedGoalPlanePred;
  }

  const simDt = 0.025;
  const spinDec = Math.exp(-0.18 * simDt);

  for (let step = 1; step <= 52; step++) {
    const prevX = px;
    const prevY = py;
    const prevZ = pz;

    const grounded = py <= BALL_RADIUS + 0.003 && Math.abs(vy) < 0.35;
    computeFlightAccelerationZeroGC(py, vx, vy, vz, wx, wy, wz, kPhase, _accel1);
    if (grounded) _accel1.y = 0;

    vx += _accel1.x * simDt;
    vy = grounded ? 0 : vy + _accel1.y * simDt;
    vz += _accel1.z * simDt;

    if (grounded) {
      const gSpd = Math.hypot(vx, vz);
      if (gSpd > 0.1) {
        const nextS = Math.max(0, gSpd - TURF_ROLL_DECEL * simDt);
        vx *= nextS / gSpd;
        vz *= nextS / gSpd;
      }
    } else {
      wx *= spinDec;
      wy *= spinDec;
      wz *= spinDec;
    }

    px += vx * simDt;
    py += vy * simDt;
    pz += vz * simDt;
    kPhase += Math.hypot(vx, vy, vz) * 0.44 * simDt;

    // Simulate spin-coupled turf bounce on skimming / bouncing shots!
    if (py <= BALL_RADIUS && vy < -0.35) {
      const absVy = -vy;
      const eN = clampScalar(0.66 - 0.006 * absVy, 0.48, 0.66);
      const jN = BALL_MASS * (1.0 + eN) * absVy;
      vy = absVy * eN;
      py = BALL_RADIUS;

      const sx = vx + BALL_RADIUS * wz;
      const sz = vz - BALL_RADIUS * wx;
      const sLen = Math.hypot(sx, sz);
      if (sLen > 1e-5) {
        const jM = Math.min((BALL_MASS / 3.5) * sLen, TURF_BOUNCE_FRICTION * jN);
        const jx = -jM * (sx / sLen);
        const jz = -jM * (sz / sLen);
        vx += jx / BALL_MASS;
        vz += jz / BALL_MASS;
        wx += (-BALL_RADIUS * jz) / BALL_INERTIA;
        wz += (BALL_RADIUS * jx) / BALL_INERTIA;
      }
    } else if (py < BALL_RADIUS) {
      py = BALL_RADIUS;
      vy = 0;
    }

    // Check if trajectory crossed targetPlaneX
    if ((px - targetPlaneX) * defendDir <= 0) {
      const denom = Math.abs(prevX - px) || 1e-5;
      const frac = clampScalar(Math.abs(prevX - targetPlaneX) / denom, 0, 1);
      _sharedGoalPlanePred.willCross = true;
      _sharedGoalPlanePred.time = (step - 1 + frac) * simDt;
      _sharedGoalPlanePred.y = Math.max(BALL_RADIUS, prevY + (py - prevY) * frac);
      _sharedGoalPlanePred.z = prevZ + (pz - prevZ) * frac;
      _sharedGoalPlanePred.speedAtPlane = Math.hypot(vx, vy, vz);
      return _sharedGoalPlanePred;
    }
  }

  return _sharedGoalPlanePred;
}
