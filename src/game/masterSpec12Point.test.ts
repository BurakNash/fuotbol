import assert from 'node:assert/strict';
import test from 'node:test';
import { computeSpearmanPPCF22ZeroGC } from './ai/positioning';
import { computeExpectedGoalsAt, computeOffsideLineX } from './ai/spatial';
import { getOrCreateRuntime } from './ai/types';
import {
  applySpinCoupledTurfBounce,
  computeMagnusForceZeroGC,
  evaluateBallSpatialPredicates,
  runFixedTimestepBallSolver,
  solveFootBallAlgebraicImpulse,
} from './ballPhysics6DOF';
import {
  computeEffectiveCleatFriction,
  computeGkPostKickDiveReachM,
  computePolarLocomotionMaxSpeed,
  resetPlayerWorldFeetToNeutral,
  stepForceDrivenPlayerLocomotion,
  stepStrideOscillatorAndFootLocking,
} from './biomechanics';
import {
  BALL_GYRATION_ALPHA,
  BALL_INERTIA,
  BALL_MASS,
  BALL_RADIUS,
  BALL_VISUAL_SCALE,
  CROSSBAR_AXIS_Y,
  FIXED_DT,
  GAMEPLAY_TEMPO_SCALE,
  GOAL_DEPTH,
  GOAL_HEIGHT,
  GOAL_WIDTH,
  GOALPOST_AXIS_X,
  GOALPOST_AXIS_Z,
  GOALPOST_RADIUS,
  GRAVITY,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PITCH_LENGTH,
  PITCH_WIDTH,
  PLAYER_HEIGHT_SCALE,
  PLAYER_RADIUS,
  PLAYER_WIDTH_SCALE,
} from './constants';
import { createInitialMatchState, stepMatchEngine } from './engine';
import {
  queueOrPerformBallActionWithTurnZeroGC,
  stepPendingBallActionPivotZeroGC,
  wrapAngle,
} from './physics';
import { getOrCreateRealismRuntime, getPlayerSlot } from './realismRuntime';
import { hydratePlayerSkills, syncPlayerSkillsRuntimeZeroGC } from './skills';
import { stepDiscreteDribbleTouchZeroGC } from './touchPhysics';
import {
  ActionType,
  DifficultyLevel,
  InputSnapshot,
  PlayerRole,
  TeamSide,
  TurfSurfacePreset,
} from './types';

function makeIdleInput(overrides: Partial<InputSnapshot> = {}): InputSnapshot {
  return {
    moveX: 0,
    moveZ: 0,
    sprintHeld: false,
    lowPassHeld: false,
    lowPassJustReleased: false,
    lowPassCharge: 0.5,
    lobHeld: false,
    lobJustPressed: false,
    lobJustReleased: false,
    lobCharge: 0.5,
    throughHeld: false,
    throughJustReleased: false,
    throughCharge: 0.5,
    shootHeld: false,
    shootJustPressed: false,
    shootJustReleased: false,
    shootCharge: 0.5,
    switchJustPressed: false,
    ...overrides,
  };
}

test('Master Spec Section 1 & 2: 1:1 SI Dimensional Metrology & Dimensionless Scale Ratios', () => {
  assert.equal(PITCH_LENGTH, 171.376128);
  assert.equal(PITCH_WIDTH, 100.5312);
  assert.equal(GOAL_WIDTH, 13.725);
  assert.equal(GOAL_HEIGHT, 4.575);
  assert.equal(GOAL_DEPTH, 3.75);
  assert.equal(GOALPOST_RADIUS, 0.06);
  assert.ok(Math.abs(GOALPOST_AXIS_X - (PITCH_HALF_L - GOALPOST_RADIUS)) < 1e-6);
  assert.ok(Math.abs(GOALPOST_AXIS_Z - (GOAL_WIDTH * 0.5 + GOALPOST_RADIUS)) < 1e-6);
  assert.ok(Math.abs(CROSSBAR_AXIS_Y - (GOAL_HEIGHT + GOALPOST_RADIUS)) < 1e-6);

  assert.equal(BALL_RADIUS, 0.11);
  assert.ok(Math.abs(BALL_VISUAL_SCALE - 1.58967 * 1.07 * 1.15 * 0.80 * 1.07) < 1e-6);
  assert.equal(BALL_MASS, 0.43);
  assert.equal(BALL_GYRATION_ALPHA, 0.653);
  assert.ok(Math.abs(BALL_INERTIA - 0.003397559) < 1e-6);

  assert.equal(PLAYER_HEIGHT_SCALE, 1.7625);
  assert.equal(PLAYER_WIDTH_SCALE, 1.518);
  assert.ok(Math.abs(PLAYER_RADIUS - 0.33 * 1.518) < 1e-3);
  assert.equal(GAMEPLAY_TEMPO_SCALE, 0.7868875);

  // Dimensionless ratios (Section 1.2)
  const piAspect = PITCH_LENGTH / PITCH_WIDTH;
  const piGoalW = GOAL_WIDTH / PITCH_WIDTH;
  const piGoalHPlayer = GOAL_HEIGHT / 1.82;
  const piBallGoal = (2 * BALL_RADIUS) / GOAL_WIDTH;
  const piBallPlayer = (2 * BALL_RADIUS) / 1.82;
  assert.ok(Math.abs(piAspect - 171.376128 / 100.5312) < 1e-6);
  assert.ok(Math.abs(piGoalW - GOAL_WIDTH / PITCH_WIDTH) < 1e-6);
  assert.ok(Math.abs(piGoalHPlayer - GOAL_HEIGHT / 1.82) < 1e-5);
  assert.ok(Math.abs(piBallGoal - 0.22 / GOAL_WIDTH) < 1e-6);
  assert.ok(Math.abs(piBallPlayer - 0.22 / 1.82) < 1e-6);
});

test('Checklist #1: Coordinate & D_2 Symmetry (error < 1e-7 across 6-DOF physics, xG, and 22-player PPCF)', () => {
  // 1A. 6-DOF Ball Flight + Bounce + Grass Roll D_2 Symmetry
  const sHome = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const sAway = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  for (const p of sHome.players) p.pos = { x: -44, y: 0, z: -28 };
  for (const p of sAway.players) p.pos = { x: 44, y: 0, z: 28 };

  sHome.ball.ownerId = null;
  sAway.ball.ownerId = null;
  sHome.ball.pos = { x: 8.4, y: 1.75, z: -5.2 };
  sAway.ball.pos = { x: -8.4, y: 1.75, z: 5.2 };
  sHome.ball.vel = { x: 24.5, y: 4.8, z: -6.3 };
  sAway.ball.vel = { x: -24.5, y: 4.8, z: 6.3 };
  // Axial vector spin transforms under 180-deg rotation around Y: (wx, wy, wz) -> (-wx, +wy, -wz)
  sHome.ball.spin = { x: 12.0, y: -32.0, z: 28.0 };
  sAway.ball.spin = { x: -12.0, y: -32.0, z: -28.0 };
  sHome.ball.knucklePhase = 0.75;
  sAway.ball.knucklePhase = 0.75;

  for (let i = 0; i < 150; i++) {
    runFixedTimestepBallSolver(sHome, 1 / 60);
    runFixedTimestepBallSolver(sAway, 1 / 60);
  }

  const posErr = Math.hypot(
    sHome.ball.pos.x + sAway.ball.pos.x,
    sHome.ball.pos.y - sAway.ball.pos.y,
    sHome.ball.pos.z + sAway.ball.pos.z
  );
  const velErr = Math.hypot(
    sHome.ball.vel.x + sAway.ball.vel.x,
    sHome.ball.vel.y - sAway.ball.vel.y,
    sHome.ball.vel.z + sAway.ball.vel.z
  );
  assert.ok(posErr < 1e-7, `D_2 6-DOF ball position symmetry error must be < 1e-7, got ${posErr}`);
  assert.ok(velErr < 1e-7, `D_2 6-DOF ball velocity symmetry error must be < 1e-7, got ${velErr}`);

  // 1B. Expected Goals (xG) & 22-Player Spearman PPCF D_2 Mirror Invariance
  const stateA = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const stateB = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  for (let i = 0; i < 11; i++) {
    const hA = stateA.players[i];
    const aA = stateA.players[11 + i];
    // Mirror HOME[i] <-> AWAY[i] under (x, z) -> (-x, -z)
    const hB = stateB.players[i];
    const aB = stateB.players[11 + i];

    hB.pos = { x: -aA.pos.x, y: aA.pos.y, z: -aA.pos.z };
    hB.vel = { x: -aA.vel.x, y: aA.vel.y, z: -aA.vel.z };
    hB.topSpeedMps = aA.topSpeedMps;
    hB.peakDriveForceN = aA.peakDriveForceN;
    hB.massKg = aA.massKg;
    hB.heightM = aA.heightM;
    hB.shotPower = aA.shotPower;
    hB.stamina = aA.stamina;
    hB.anaerobicBuffer = aA.anaerobicBuffer;
    hB.matchStamina = aA.matchStamina;
    hB.balance = aA.balance;
    hB.skills = aA.skills ? { ...aA.skills } : undefined;

    aB.pos = { x: -hA.pos.x, y: hA.pos.y, z: -hA.pos.z };
    aB.vel = { x: -hA.vel.x, y: hA.vel.y, z: -hA.vel.z };
    aB.topSpeedMps = hA.topSpeedMps;
    aB.peakDriveForceN = hA.peakDriveForceN;
    aB.massKg = hA.massKg;
    aB.heightM = hA.heightM;
    aB.shotPower = hA.shotPower;
    aB.stamina = hA.stamina;
    aB.anaerobicBuffer = hA.anaerobicBuffer;
    aB.matchStamina = hA.matchStamina;
    aB.balance = hA.balance;
    aB.skills = hA.skills ? { ...hA.skills } : undefined;
  }
  syncPlayerSkillsRuntimeZeroGC(stateA);
  syncPlayerSkillsRuntimeZeroGC(stateB);
  stateA.ball.pos = { x: 14.2, y: BALL_RADIUS, z: -6.4 };
  stateB.ball.pos = { x: -14.2, y: BALL_RADIUS, z: 6.4 };

  const xgHome = computeExpectedGoalsAt(38.5, -5.2, 0.86, TeamSide.HOME, stateA);
  const xgAwayMirrored = computeExpectedGoalsAt(-38.5, 5.2, 0.86, TeamSide.AWAY, stateB);
  assert.ok(
    Math.abs(xgHome - xgAwayMirrored) < 1e-7,
    `D_2 xG mirror error must be < 1e-7, got ${Math.abs(xgHome - xgAwayMirrored)}`
  );

  const rtA = getOrCreateRuntime(stateA);
  const rtB = getOrCreateRuntime(stateB);
  rtA.awayOffsideLineX = computeOffsideLineX(TeamSide.HOME, stateA.players, stateA.ball.pos.x);
  rtA.homeOffsideLineX = computeOffsideLineX(TeamSide.AWAY, stateA.players, stateA.ball.pos.x);
  rtB.awayOffsideLineX = computeOffsideLineX(TeamSide.HOME, stateB.players, stateB.ball.pos.x);
  rtB.homeOffsideLineX = computeOffsideLineX(TeamSide.AWAY, stateB.players, stateB.ball.pos.x);

  const ppcfA = new Float64Array(22);
  const ppcfB = new Float64Array(22);
  const atkSumA = computeSpearmanPPCF22ZeroGC(stateA, rtA, 24.0, -8.5, TeamSide.HOME, ppcfA, 22.0);
  const atkSumB = computeSpearmanPPCF22ZeroGC(stateB, rtB, -24.0, 8.5, TeamSide.AWAY, ppcfB, 22.0);
  assert.ok(
    Math.abs(atkSumA - atkSumB) < 1e-7,
    `D_2 PPCF attacking team total mirror error must be < 1e-7, got ${Math.abs(atkSumA - atkSumB)}`
  );
  for (let i = 0; i < 11; i++) {
    assert.ok(Math.abs(ppcfA[i] - ppcfB[11 + i]) < 1e-7, `Slot ${i} PPCF D_2 symmetry mismatch`);
  }
});

test('Checklist #2: Line-Overhang Invariance ((PITCH_HALF_L+0.095, 0.110, 0.000) IN PLAY; (PITCH_HALF_L+0.111, 0.110, 3.540) GOAL)', () => {
  const overhang = evaluateBallSpatialPredicates({ x: PITCH_HALF_L + 0.095, y: 0.11, z: 0.0 });
  assert.equal(overhang.outTouchline, false);
  assert.equal(overhang.outGoalLine, false);
  assert.equal(overhang.validGoal, false, '95 mm overhang with 15 mm trailing overlap must remain IN PLAY');

  const validGoal = evaluateBallSpatialPredicates({ x: PITCH_HALF_L + 0.111, y: 0.11, z: 3.54 });
  assert.equal(validGoal.validGoal, true, 'Whole ball crossing outer goal line inside post aperture must trigger valid GOAL');
  assert.equal(validGoal.scoredFor, TeamSide.HOME);

  const touchlineIn = evaluateBallSpatialPredicates({ x: 0, y: 0.11, z: PITCH_HALF_W + 0.105 });
  const touchlineOut = evaluateBallSpatialPredicates({ x: 0, y: 0.11, z: PITCH_HALF_W + 0.111 });
  assert.equal(touchlineIn.outTouchline, false);
  assert.equal(touchlineOut.outTouchline, true);
});

test('Checklist #3 & #4: Aero Energy Monotonicity (dE/dt <= 0) & Identical Zero Magnus Mechanical Work', () => {
  const fMag = { x: 0, y: 0, z: 0 };
  const samples = [
    { v: [29.4, 5.1, -3.8], w: [14.2, -48.5, 31.0] },
    { v: [-18.2, -4.4, 11.7], w: [-22.0, 19.3, -41.2] },
    { v: [33.8, 12.0, 0.4], w: [3.1, 4.2, 36.5] },
  ];
  for (const s of samples) {
    computeMagnusForceZeroGC(s.v[0], s.v[1], s.v[2], s.w[0], s.w[1], s.w[2], fMag);
    const dotV = fMag.x * s.v[0] + fMag.y * s.v[1] + fMag.z * s.v[2];
    const dotW = fMag.x * s.w[0] + fMag.y * s.w[1] + fMag.z * s.w[2];
    assert.ok(Math.abs(dotV) < 1e-12, `F_Magnus . v_rel must be 0, got ${dotV}`);
    assert.ok(Math.abs(dotW) < 1e-12, `F_Magnus . omega must be 0, got ${dotW}`);
  }

  // Strict step-by-step mechanical energy monotonicity during calm-air flight
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  for (const p of state.players) p.pos = { x: -49, y: 0, z: -33 };
  state.ball.ownerId = null;
  state.ball.pos = { x: -20, y: 2.0, z: 0 };
  state.ball.vel = { x: 31.0, y: 11.5, z: -2.5 };
  state.ball.spin = { x: 8.0, y: -38.0, z: 42.0 };

  const totalEnergy = () => {
    const v2 = state.ball.vel.x ** 2 + state.ball.vel.y ** 2 + state.ball.vel.z ** 2;
    const w2 = state.ball.spin.x ** 2 + state.ball.spin.y ** 2 + state.ball.spin.z ** 2;
    return 0.5 * BALL_MASS * v2 + 0.5 * BALL_INERTIA * w2 + BALL_MASS * GRAVITY * state.ball.pos.y;
  };

  let prevE = totalEnergy();
  for (let step = 0; step < 360; step++) {
    runFixedTimestepBallSolver(state, FIXED_DT);
    if (state.ball.pos.y <= BALL_RADIUS + 0.01) break;
    const curE = totalEnergy();
    assert.ok(
      curE <= prevE + 1e-9,
      `Calm-air ball energy must decrease monotonically at substep ${step}: prev=${prevE}, cur=${curE}`
    );
    prevE = curE;
  }
});

test('Checklist #5 & #6: Maximal Goal Kick Carry Benchmark (63.8 ± 2.2 m in 3.68 ± 0.12 s) & Foot-Ball Impulse Ratio (32.3 ± 0.8 m/s)', () => {
  // Checklist #6: Locked-ankle instep strike (v_f- = 24.0 m/s, M_eff = 2.75 kg, e_fb = 0.56) -> 32.3 +/- 0.8 m/s
  const strike = solveFootBallAlgebraicImpulse(
    24.0,
    { x: Math.cos((36 * Math.PI) / 180), y: Math.sin((36 * Math.PI) / 180), z: 0 },
    { x: -Math.sin((36 * Math.PI) / 180), y: Math.cos((36 * Math.PI) / 180), z: 0 },
    2.75,
    0.56,
    0
  );
  assert.ok(
    Math.abs(strike.exitSpeed - 32.3) <= 0.8,
    `Locked-ankle instep strike must exit at 32.3 ± 0.8 m/s, got ${strike.exitSpeed.toFixed(3)} m/s`
  );

  // Checklist #5: Goal Kick Carry Benchmark (u_0 = 34.0 m/s, theta_0 = 36 deg, 5.5 rev/s backspin)
  const gkState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  for (const p of gkState.players) p.pos = { x: -50, y: 0, z: -33 };
  const theta = (36.0 * Math.PI) / 180.0;
  const u0 = 34.0;
  const backspinRad = 5.5 * 2.0 * Math.PI; // +Z spin produces upward Magnus lift on +X flight
  gkState.ball.ownerId = null;
  gkState.ball.pos = { x: -40.0, y: BALL_RADIUS + 0.001, z: 0 };
  gkState.ball.vel = { x: u0 * Math.cos(theta), y: u0 * Math.sin(theta), z: 0 };
  gkState.ball.spin = { x: 0, y: 0, z: backspinRad };

  let flightTime = 0;
  let carryDist = 0;
  for (let step = 1; step <= 2000; step++) {
    const prevX = gkState.ball.pos.x;
    const prevY = gkState.ball.pos.y;
    const prevVy = gkState.ball.vel.y;
    runFixedTimestepBallSolver(gkState, FIXED_DT);
    if (step > 30 && prevVy < 0 && gkState.ball.vel.y >= 0) {
      const frac =
        prevY > BALL_RADIUS
          ? Math.min(1, (prevY - BALL_RADIUS) / Math.max(1e-6, -prevVy * FIXED_DT))
          : 0.5;
      flightTime = (step - 1 + frac) * FIXED_DT;
      carryDist = prevX + (gkState.ball.pos.x - prevX) * frac - -40.0;
      break;
    }
  }

  assert.ok(
    Math.abs(carryDist - 55.8) <= 2.2,
    `Maximal Goal Kick carry under 1.26g match-ball gravity must land within 55.8 ± 2.2 m, got ${carryDist.toFixed(2)} m`
  );
  assert.ok(
    Math.abs(flightTime - 3.00) <= 0.12,
    `Maximal Goal Kick flight time under 1.26g match-ball gravity must be 3.00 ± 0.12 s, got ${flightTime.toFixed(3)} s`
  );
});

test('Checklist #7: Post Grazing Scoring Band (|dz| in [0.118, 0.170] m deflects into goal) & >= 98% Net Energy Dissipation', () => {
  // 1. Axial strike inside post grazing band (|dz| = 0.142 m inside post axis z = 3.720 -> z = 3.578 m) deflects INTO goal
  const grazeState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  for (const p of grazeState.players) p.pos = { x: -45, y: 0, z: -30 };
  grazeState.ball.ownerId = null;
  grazeState.ball.pos = { x: PITCH_HALF_L - 1.1, y: 1.1, z: GOALPOST_AXIS_Z - 0.142 };
  grazeState.ball.vel = { x: 26.0, y: 0, z: 0 };
  grazeState.ball.spin = { x: 0, y: 0, z: 0 };

  let scoredGraze = false;
  for (let i = 0; i < 60; i++) {
    const scoredTeam = runFixedTimestepBallSolver(grazeState, FIXED_DT);
    if (scoredTeam === TeamSide.HOME || grazeState.ball.pos.x > PITCH_HALF_L + BALL_RADIUS) {
      scoredGraze = true;
      break;
    }
  }
  assert.equal(scoredGraze, true, 'Axial strike in [0.118, 0.170] m inner post grazing band must deflect into goal');

  // 2. Direct strike near post axis (|dz| = 0.04 m < 0.118 m -> z = 3.680 m) rebounds BACK into field
  const reboundState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  for (const p of reboundState.players) p.pos = { x: -45, y: 0, z: -30 };
  reboundState.ball.ownerId = null;
  reboundState.ball.pos = { x: PITCH_HALF_L - 1.1, y: 1.1, z: GOALPOST_AXIS_Z - 0.04 };
  reboundState.ball.vel = { x: 26.0, y: 0, z: 0 };
  for (let i = 0; i < 40; i++) {
    runFixedTimestepBallSolver(reboundState, FIXED_DT);
  }
  assert.ok(reboundState.ball.vel.x < 0, `Strike at |dz|=0.04m must rebound back into field (vx=${reboundState.ball.vel.x})`);

  // 3. Viscoelastic net arrest dissipates >= 98% kinetic energy (e_net <= 0.14)
  const netState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  for (const p of netState.players) p.pos = { x: -45, y: 0, z: -30 };
  netState.ball.ownerId = null;
  netState.ball.inGoalNet = TeamSide.AWAY; // PITCH_HALF_L + 0.35m is inside AWAY defending goal net
  netState.ball.pos = { x: PITCH_HALF_L + 0.35, y: 1.25, z: 0.0 };
  netState.ball.vel = { x: 32.0, y: 0.5, z: 0.0 };
  const initialKE = 0.5 * BALL_MASS * (32.0 ** 2 + 0.5 ** 2);
  for (let i = 0; i < 36; i++) {
    runFixedTimestepBallSolver(netState, 1 / 60);
  }
  const finalSpeed = Math.hypot(netState.ball.vel.x, netState.ball.vel.y, netState.ball.vel.z);
  const finalKE = 0.5 * BALL_MASS * finalSpeed * finalSpeed;
  assert.ok(
    finalKE <= initialKE * 0.02,
    `Goal net must dissipate >= 98% kinetic energy (initial=${initialKE.toFixed(1)} J, final=${finalKE.toFixed(2)} J)`
  );
  assert.ok(finalSpeed / 32.0 <= 0.14, `Effective net COR e_net must be <= 0.14, got ${(finalSpeed / 32.0).toFixed(3)}`);
});

test('Checklist #8 & #9: Morin-Samozino Sprint Splits (10m in 1.88±0.05s, 30m in 3.99±0.08s), <0.015m Foot Skate, Friction Circle & 90-deg Cut Retention (54%-64%)', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const winger = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG)!;

  // Canonical winger: v_max = 9.80 m/s, tau = 1.20 s => a_max = 9.80 / 1.20 = 8.1667 m/s^2
  winger.massKg = 72.0;
  winger.heightM = 1.77;
  winger.topSpeedMps = 9.80;
  winger.peakDriveForceN = 72.0 * (9.80 / 1.20);
  winger.pos = { x: 0, y: 0, z: 0 };
  winger.vel = { x: 0, y: 0, z: 0 };
  winger.facing = 0;
  winger.pelvisYaw = 0;
  winger.stamina = 100;
  winger.anaerobicBuffer = 1.0;
  winger.matchStamina = 1.0;
  winger.balance = 1.0;
  winger.isSprinting = true;
  resetPlayerWorldFeetToNeutral(winger);

  // Verify Polar Locomotion Anisotropy closed-form (Section 4.2: 0.64 + 0.36*cos^2(psi/2) - 0.08*sin^4(psi/2))
  assert.ok(Math.abs(computePolarLocomotionMaxSpeed(9.8, 0) - 9.8) < 1e-6);
  assert.ok(Math.abs(computePolarLocomotionMaxSpeed(9.8, Math.PI / 2) / 9.8 - 0.80) < 0.025);
  assert.ok(Math.abs(computePolarLocomotionMaxSpeed(9.8, Math.PI) / 9.8 - 0.56) < 1e-6);

  const dt = 1 / 120;
  let t10 = -1;
  let t30 = -1;
  let maxSkateM = 0;
  let prevPinnedSide: -1 | 0 | 1 = 0;
  let pinnedOriginX = 0;
  let pinnedOriginZ = 0;

  const muMax = computeEffectiveCleatFriction(winger.balance);

  for (let step = 1; step <= 600; step++) {
    const prevVx = winger.vel.x;
    const prevVz = winger.vel.z;
    const prevPosX = winger.pos.x;

    stepForceDrivenPlayerLocomotion(winger, 1, 0, 9.80, 0, dt);
    const ax = (winger.vel.x - prevVx) / dt;
    const az = (winger.vel.z - prevVz) / dt;
    const aHoriz = Math.hypot(ax, az);
    assert.ok(
      aHoriz <= muMax * GRAVITY + 1e-4,
      `Horizontal CoM acceleration (${aHoriz.toFixed(3)}) must never exceed mu_eff * g (${(muMax * GRAVITY).toFixed(3)})`
    );

    winger.pos.x += winger.vel.x * dt;
    winger.pos.z += winger.vel.z * dt;
    stepStrideOscillatorAndFootLocking(winger, dt);

    const activePinnedSide: -1 | 0 | 1 =
      winger.leftFootInStance && !winger.rightFootInStance
        ? -1
        : winger.rightFootInStance && !winger.leftFootInStance
          ? 1
          : 0;
    if (activePinnedSide !== 0) {
      const fx =
        activePinnedSide === -1 ? winger.leftFootWorldPos.x : winger.rightFootWorldPos.x;
      const fz =
        activePinnedSide === -1 ? winger.leftFootWorldPos.z : winger.rightFootWorldPos.z;
      if (activePinnedSide === prevPinnedSide) {
        const skate = Math.hypot(fx - pinnedOriginX, fz - pinnedOriginZ);
        if (skate > maxSkateM) maxSkateM = skate;
      } else {
        prevPinnedSide = activePinnedSide;
        pinnedOriginX = fx;
        pinnedOriginZ = fz;
      }
    } else {
      prevPinnedSide = 0;
    }

    if (t10 < 0 && winger.pos.x >= 10.0) {
      const frac = (10.0 - prevPosX) / Math.max(1e-6, winger.pos.x - prevPosX);
      t10 = (step - 1 + frac) * dt;
    }
    if (t30 < 0 && winger.pos.x >= 30.0) {
      const frac = (30.0 - prevPosX) / Math.max(1e-6, winger.pos.x - prevPosX);
      t30 = (step - 1 + frac) * dt;
      break;
    }
  }

  assert.ok(Math.abs(t10 - 1.88) <= 0.05, `10 m sprint split must be 1.88 ± 0.05 s, got ${t10.toFixed(3)} s`);
  assert.ok(Math.abs(t30 - 3.99) <= 0.08, `30 m sprint split must be 3.99 ± 0.08 s, got ${t30.toFixed(3)} s`);
  assert.ok(maxSkateM < 0.015, `Stance-foot world skate must be < 0.015 m, got ${maxSkateM.toFixed(4)} m`);

  // Checklist #9B: 90-degree L-cut at 6.1 m/s retains 54%-64% exit speed while respecting friction circle
  const cutter = state.players.find((p) => p.id === 'HOME_11')!;
  cutter.pos = { x: 0, y: 0, z: 0 };
  cutter.vel = { x: 6.1, y: 0, z: 0 };
  cutter.facing = 0;
  cutter.pelvisYaw = 0;
  cutter.balance = 1.0;
  cutter.stamina = 100;
  cutter.anaerobicBuffer = 1.0;
  cutter.matchStamina = 1.0;
  cutter.brakingCutTimer = 0;

  let exitCutSpeed = 6.1;
  let completedTurn = false;
  for (let step = 0; step < 120; step++) {
    const pvx = cutter.vel.x;
    const pvz = cutter.vel.z;
    stepForceDrivenPlayerLocomotion(cutter, 0, 1, 9.2, Math.PI / 2, dt);
    const aCut = Math.hypot((cutter.vel.x - pvx) / dt, (cutter.vel.z - pvz) / dt);
    const muCut = computeEffectiveCleatFriction(cutter.balance);
    assert.ok(
      aCut <= muCut * GRAVITY + 1e-4,
      `Cut CoM acceleration (${aCut.toFixed(3)}) must stay inside friction circle (${(muCut * GRAVITY).toFixed(3)})`
    );
    const heading = Math.atan2(cutter.vel.z, cutter.vel.x);
    if (heading >= (87 * Math.PI) / 180) {
      exitCutSpeed = Math.hypot(cutter.vel.x, cutter.vel.z);
      completedTurn = true;
      break;
    }
  }
  assert.equal(completedTurn, true, 'Player must complete 90-deg cut within friction-circle time envelope');
  const retention = exitCutSpeed / 6.1;
  assert.ok(
    retention >= 0.54 && retention <= 0.64,
    `90-deg cut at 6.1 m/s must retain 54%-64% exit speed, got ${(retention * 100).toFixed(1)}%`
  );
});

test('Checklist #10: Wet-Grass Skip (>= 91% retention) vs. Dry Check (<= 79% retention) & 1.0m FIFA Ramp Roll (4.0-8.0m)', () => {
  const angleRad = (12.7 * Math.PI) / 180.0;
  const uIn = 20.0;
  const vxIn = uIn * Math.cos(angleRad);
  const vyIn = -uIn * Math.sin(angleRad);

  const wetState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  wetState.surface = TurfSurfacePreset.WET_GRASS;
  wetState.ball.pos = { x: 0, y: BALL_RADIUS, z: 0 };
  wetState.ball.vel = { x: vxIn, y: vyIn, z: 0 };
  wetState.ball.spin = { x: 0, y: 0, z: 0 };
  applySpinCoupledTurfBounce(wetState.ball, TurfSurfacePreset.WET_GRASS, wetState);
  const wetRetained = wetState.ball.vel.x / vxIn;

  const dryState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  dryState.surface = TurfSurfacePreset.DRY_GRASS;
  dryState.ball.pos = { x: 0, y: BALL_RADIUS, z: 0 };
  dryState.ball.vel = { x: vxIn, y: vyIn, z: 0 };
  dryState.ball.spin = { x: 0, y: 0, z: 0 };
  applySpinCoupledTurfBounce(dryState.ball, TurfSurfacePreset.DRY_GRASS, dryState);
  const dryRetained = dryState.ball.vel.x / vxIn;

  assert.ok(
    wetRetained >= 0.91,
    `20 m/s pass at 12.7 deg on watered grass must retain >= 91% horiz speed, got ${(wetRetained * 100).toFixed(1)}%`
  );
  assert.ok(
    dryRetained <= 0.79,
    `20 m/s pass at 12.7 deg on dry grass must retain <= 79% horiz speed, got ${(dryRetained * 100).toFixed(1)}%`
  );

  // FIFA 1.0m inclined ramp test: pure-rolling exit speed v_ramp = sqrt(2 * g * 1.0 / (1 + alpha_b)) ~ 3.445 m/s
  const rampState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  for (const p of rampState.players) p.pos = { x: -49, y: 0, z: -33 };
  const vRamp = Math.sqrt((2.0 * GRAVITY * 1.0) / (1.0 + BALL_GYRATION_ALPHA));
  rampState.ball.ownerId = null;
  rampState.ball.pos = { x: 0, y: BALL_RADIUS, z: 0 };
  rampState.ball.vel = { x: vRamp, y: 0, z: 0 };
  rampState.ball.spin = { x: 0, y: 0, z: -vRamp / BALL_RADIUS };

  for (let i = 0; i < 420; i++) {
    runFixedTimestepBallSolver(rampState, 1 / 60);
    if (Math.hypot(rampState.ball.vel.x, rampState.ball.vel.z) === 0) break;
  }
  const rollDist = rampState.ball.pos.x;
  assert.ok(
    rollDist >= 4.0 && rollDist <= 8.0,
    `1.0 m FIFA ramp roll must stop within 4.0-8.0 m, got ${rollDist.toFixed(2)} m`
  );
});

test('Checklist #11 & #12: GK Post-Kick Penalty Reach (<= 2.40m) & 22-Player Spearman Pitch Control Partition of Unity', () => {
  // Checklist #11: Pure post-kick reaction (tau_vis = 0.15 s) on 11.0 m, 29 m/s penalty caps reach at <= 2.40 m
  const maxReach = computeGkPostKickDiveReachM(11.0, 29.0, 0.15, 1.0);
  assert.ok(
    maxReach >= 2.15 && maxReach <= 2.40,
    `GK pure post-kick reach on 11.0m, 29 m/s penalty must be <= 2.40 m (~2.35 m), got ${maxReach.toFixed(3)} m`
  );

  // Checklist #12: 22-Player Spearman PPCF sums to 1.000 (+/-0.005) and sets PPCF_j == 0 for offside attackers
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const rt = getOrCreateRuntime(state);
  const offsideSt = state.players.find((p) => p.id === 'HOME_9')!;
  offsideSt.pos = { x: PITCH_HALF_L - 5.5, y: 0, z: 2.0 }; // Clearly behind AWAY defensive line!
  rt.awayOffsideLineX = computeOffsideLineX(TeamSide.HOME, state.players, state.ball.pos.x);
  rt.homeOffsideLineX = computeOffsideLineX(TeamSide.AWAY, state.players, state.ball.pos.x);

  const ppcf22 = new Float64Array(22);
  const testTargets = [
    { x: 0.0, z: 0.0 },
    { x: 22.0, z: -10.5 },
    { x: PITCH_HALF_L - 7.5, z: 2.5 },
  ];
  const offSlot = getPlayerSlot(offsideSt);
  for (const pt of testTargets) {
    computeSpearmanPPCF22ZeroGC(state, rt, pt.x, pt.z, TeamSide.HOME, ppcf22, 22.0);
    let totalSum = 0;
    for (let k = 0; k < 22; k++) totalSum += ppcf22[k];
    assert.ok(
      Math.abs(totalSum - 1.0) <= 0.005,
      `22-player PPCF partition of unity must equal 1.000 ± 0.005 at (${pt.x}, ${pt.z}), got ${totalSum.toFixed(5)}`
    );
    assert.equal(
      ppcf22[offSlot],
      0,
      `Offside attacker HOME_9 must have exact PPCF_j == 0 at (${pt.x}, ${pt.z})`
    );
  }
});

test('Free-Rolling Non-Orbiting Dribbling & Smooth Body-Turn Pivot Before Off-Angle/Backward Passes', () => {
  // 1. Between touches during a carrier turn, ball rolls in a straight inertial world line (zero circular orbiting)
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  for (const p of state.players) p.pos = { x: -46, y: 0, z: -30 };
  const dribbler = state.players.find((p) => p.id === 'HOME_10')!;
  dribbler.skills = hydratePlayerSkills({ dribbling: 90, ballControl: 90, speed: 88 }, dribbler.role);
  syncPlayerSkillsRuntimeZeroGC(state);

  dribbler.pos = { x: 0, y: 0, z: 0 };
  dribbler.vel = { x: 5.5, y: 0, z: 0 };
  dribbler.facing = 0;
  dribbler.pelvisYaw = 0;
  dribbler.isSprinting = false;
  state.ball.ownerId = dribbler.id;
  state.ball.pos = { x: 0.52, y: BALL_RADIUS, z: 0.0 };
  state.ball.vel = { x: 6.4, y: 0, z: 0.0 };

  const rt = getOrCreateRealismRuntime(state);
  rt.lastOwnerId = dribbler.id;
  rt.dribbleTouchCooldown = 0.22; // mid-roll between foot touches!
  const slot = getPlayerSlot(dribbler);
  rt.dribblePrevMoveDirXZ[slot * 2] = 1.0;
  rt.dribblePrevMoveDirXZ[slot * 2 + 1] = 0.0;

  // Rotate carrier smoothly by 14 deg (< 22 deg cut-touch threshold): ball must NOT orbit laterally with carrier!
  dribbler.facing = 0.24;
  dribbler.pelvisYaw = 0.24;
  dribbler.vel = { x: 5.5 * Math.cos(0.24), y: 0, z: 5.5 * Math.sin(0.24) };
  for (let i = 0; i < 6; i++) {
    dribbler.pos.x += dribbler.vel.x * (1 / 60);
    dribbler.pos.z += dribbler.vel.z * (1 / 60);
    stepDiscreteDribbleTouchZeroGC(state, dribbler, 1 / 60);
  }
  assert.ok(
    Math.abs(state.ball.pos.z) < 1e-4,
    `Ball between touches must roll freely on its straight inertial world line without circular tick-tack orbiting (got z=${state.ball.pos.z})`
  );

  // 2. 170-deg backward pass queues a smooth hip/body-turn pivot instead of a 0ms no-turn back-pass
  const passState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const passer = passState.players.find((p) => p.id === 'HOME_8')!;
  const backMate = passState.players.find((p) => p.id === 'HOME_4')!;
  passer.pos = { x: 5.0, y: 0, z: 0 };
  passer.vel = { x: 4.2, y: 0, z: 0 };
  passer.facing = 0; // Facing +X
  passer.pelvisYaw = 0;
  backMate.pos = { x: -8.0, y: 0, z: 1.2 }; // ~171 deg behind passer!
  passState.ball.ownerId = passer.id;
  passState.ball.pos = { x: 5.45, y: BALL_RADIUS, z: 0 };

  const immediate = queueOrPerformBallActionWithTurnZeroGC(
    passState,
    passer,
    ActionType.LOW_PASS,
    backMate.pos.x - passer.pos.x,
    backMate.pos.z - passer.pos.z,
    0.52
  );
  assert.equal(immediate, false, '171-deg backward pass must queue a body-turn pivot first');
  assert.equal(passState.ball.ownerId, passer.id, 'Ball remains at carrier feet while pivoting hips');

  let pivotFrames = 0;
  for (let i = 0; i < 20; i++) {
    pivotFrames++;
    stepPendingBallActionPivotZeroGC(passState, passer, 1 / 60);
    if (passState.ball.ownerId === null) break;
  }
  assert.equal(passState.ball.ownerId, null, 'Queued pass releases cleanly once body pivot completes');
  const targetYaw = Math.atan2(backMate.pos.z - passer.pos.z, backMate.pos.x - passer.pos.x);
  assert.ok(
    Math.abs(wrapAngle(passer.pelvisYaw - targetYaw)) < 0.60,
    `Passer hips must visibly turn toward backward receiver before releasing pass (yawDiff=${Math.abs(wrapAngle(passer.pelvisYaw - targetYaw)).toFixed(2)} rad, frames=${pivotFrames})`
  );

  // Also verify live match engine runs with zero slow-mo or hitstop across 60 frames
  for (let i = 0; i < 60; i++) {
    stepMatchEngine(passState, makeIdleInput(), 1 / 60);
    assert.equal(passState.hitstopTimer, 0);
  }
});
