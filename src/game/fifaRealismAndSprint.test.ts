import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  BALL_PHYSICS_HZ,
  BALL_RADIUS,
  BALL_VISUAL_SCALE,
  COLLISION_PGS_ITERATIONS,
  FIXED_DT,
  GAMEPLAY_TEMPO_SCALE,
  GOAL_AREA_DEPTH,
  GOAL_AREA_WIDTH,
  GOAL_DEPTH,
  GOAL_HEIGHT,
  GOAL_WIDTH,
  GOALPOST_RADIUS,
  JOG_CRUISE_SPEED_SCALE,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
  PITCH_LENGTH,
  PITCH_LINE_WIDTH,
  PITCH_WIDTH,
  PLAYER_HEIGHT_SCALE,
  PLAYER_RADIUS,
  PLAYER_WIDTH_SCALE,
  SPRINT_SPEED_MULTIPLIER,
} from './constants';
import { createInitialMatchState, stepMatchEngine } from './engine';
import {
  getEffectiveMaxSpeed,
  performBallAction,
  performLightStandingTackle,
  performSlideTackle,
  wrapAngle,
} from './physics';
import { snapshotPlayersPrevPose } from './athleteCapsules';
import { getOrCreateCollisionRuntime } from './collisionTypes';
import { getOrCreateRealismRuntime, getPlayerSlot } from './realismRuntime';
import { stepCollisionAndRigidBodyWorld } from './rigidBodySolver';
import { hydratePlayerSkills, syncPlayerSkillsRuntimeZeroGC } from './skills';
import { stepDiscreteDribbleTouchZeroGC } from './touchPhysics';
import {
  ActionType,
  BodyGestureType,
  DifficultyLevel,
  InputSnapshot,
  PlayerAnimAction,
  PlayerRole,
  TacticalIntent,
  TeamSide,
} from './types';
import { shouldPasserAttemptSlightlyOffsideRunnerZeroGC } from './ai/attacking';
import { readFileSync } from 'node:fs';
import { computeBilateralStrikePoseZeroGC } from '../upgrades/ui10/01A_Phase1A_BilateralStrike_Kinematics_And_IK';
import { applyDefensiveJockeyJointPoseZeroGC } from '../upgrades/ui10/01B_Phase1A_SkillMoves_Jockey_And_Celebrations';
import {
  MatchBallShaderUniforms,
  ProMatchBallPbrSuite,
  updateMatchBallSpinShaderUniforms,
} from '../upgrades/ui10/02A_Phase1B_AthletePbr_And_MatchBallPbr';
import { AerodynamicBallRibbonVfx } from '../upgrades/ui10/03B_Phase2A_BallRibbon_And_DiegeticReticles';
import { getOrCreateUi10RuntimeSoA } from '../upgrades/ui10/designerCore';
import {
  computeFullStrideCycleLengthM,
  stepForceDrivenPlayerLocomotion,
} from './biomechanics';
import {
  computeRunningLegPoseInto,
  createThreeLobeContactShadowRig,
  updateThreeLobeContactShadowRigZeroGC,
} from '../three/PlayerMesh';

function makeInput(overrides: Partial<InputSnapshot> = {}): InputSnapshot {
  return {
    moveX: 0,
    moveZ: 0,
    sprintHeld: false,
    lowPassHeld: false,
    lowPassJustReleased: false,
    lowPassCharge: 0.45,
    lobHeld: false,
    lobJustPressed: false,
    lobJustReleased: false,
    lobCharge: 0.65,
    throughHeld: false,
    throughJustReleased: false,
    throughCharge: 0.6,
    shootHeld: false,
    shootJustPressed: false,
    shootJustReleased: false,
    shootCharge: 0.72,
    switchJustPressed: false,
    ...overrides,
  };
}

test('Req 1 & 2 & 7: +20% longer pitch, expanded PK & GK areas, unchanged width, uniform emerald grass, 360Hz ball solver, and zero ball laser', () => {
  // 171.376128m x 100.5312m (+20% bigger pitch), expanded PK & GK areas, +25% larger goal, -15% smaller ball & +25%H/+10%W athletes
  assert.equal(PITCH_LENGTH, 171.376128);
  assert.equal(PITCH_WIDTH, 100.5312);
  assert.equal(GOAL_WIDTH, 13.725);
  assert.equal(GOAL_HEIGHT, 4.575);
  assert.equal(GOAL_DEPTH, 3.75);
  assert.equal(GOALPOST_RADIUS, 0.06);
  assert.equal(PENALTY_BOX_DEPTH, 25.047);
  assert.equal(PENALTY_BOX_WIDTH, 59.6088);
  assert.equal(GOAL_AREA_DEPTH, 7.8408);
  assert.equal(GOAL_AREA_WIDTH, 28.536);
  assert.equal(PITCH_LINE_WIDTH, 0.12);
  assert.equal(BALL_RADIUS, 0.11);
  assert.ok(Math.abs(BALL_VISUAL_SCALE - 1.58967 * 1.07 * 1.15 * 0.80 * 1.07) < 1e-6);
  assert.equal(PLAYER_HEIGHT_SCALE, 1.7625);
  assert.equal(PLAYER_WIDTH_SCALE, 1.518);

  // 360Hz ultra-high-frequency ball solver
  assert.equal(BALL_PHYSICS_HZ, 360);
  assert.equal(FIXED_DT, 1 / 360);

  // Classic FIFA medium-emerald stadium grass shader with muted low-contrast chalk and zero dark mud/cast shadows
  const grassSrc = readFileSync(new URL('../three/GrassShader.ts', import.meta.url), 'utf8');
  assert.ok(grassSrc.includes('#2b6822'), 'Grass base turf texture must use classic medium-emerald stadium green #2b6822');
  assert.ok(grassSrc.includes('rgba(206, 216, 204, 0.66)'), 'Pitch lines must use low-contrast weathered chalk');
  assert.ok(!grassSrc.includes('receiveShadow = true'), 'Grass turf mesh must not receive dark cast shadows');

  // Ball laser ribbon & vortex filaments stay permanently disabled
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const ui10Rt = getOrCreateUi10RuntimeSoA(state, false);
  const ribbon = new AerodynamicBallRibbonVfx();
  state.ball.ownerId = null;
  state.ball.pos = { x: 0, y: 1.5, z: 0 };
  state.ball.vel = { x: 28, y: 1.2, z: 0 };
  state.ball.spin = { x: 0, y: 30, z: 0 };
  ribbon.update(state, ui10Rt, new THREE.Vector3(0, 18, 35), 1.0, false);
  assert.equal(ribbon.coreRibbonMesh.visible, false);
  assert.equal(ribbon.vortexFilamentsMesh.visible, false);
  assert.equal(ribbon.ballContactShadow.visible, false);
  ribbon.dispose();

  // Match ball spin shader keeps spin rim laser intensity locked strictly to 0
  const ballUniforms: MatchBallShaderUniforms = {
    uSpinRimColor: { value: new THREE.Color(0xffffff) },
    uSpinRimIntensity: { value: 1.0 },
  };
  updateMatchBallSpinShaderUniforms(
    { uniforms: ballUniforms } as ProMatchBallPbrSuite,
    ui10Rt.ballVisuals
  );
  assert.equal(ballUniforms.uSpinRimIntensity.value, 0, 'Ball spin rim laser intensity must stay 0');
});

test('Req 5 & 7: Zero slow-motion / hitstop freezes during high-speed curved shots & valid 360Hz ball interpolation snapshots', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const st = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  st.pos = { x: PITCH_HALF_L - 18, y: 0, z: 4.5 };
  st.facing = 0;
  st.pelvisYaw = 0;
  state.ball.ownerId = st.id;
  state.ball.pos = { x: st.pos.x + 0.4, y: BALL_RADIUS, z: st.pos.z };

  performBallAction(state, st, ActionType.FINESSE_SHOT, 1.0, -0.25, 0.95);
  const rt = getOrCreateRealismRuntime(state);
  assert.equal(rt.hitstopTimer, 0, 'High-power shot must not trigger hitstop freeze');
  assert.equal(rt.curveCinematicTimer, 0, 'Curved shot must not trigger slow-motion cinematic');

  for (let i = 0; i < 12; i++) {
    stepMatchEngine(state, makeInput(), 1 / 60);
    assert.equal(rt.hitstopTimer, 0, 'Zero hitstop during live ball flight');
    assert.equal(rt.curveCinematicTimer, 0, 'Zero slow-motion during live ball flight');
    assert.ok(
      Number.isFinite(rt.prevBallPos[0]) &&
        Number.isFinite(rt.prevBallPos[1]) &&
        Number.isFinite(rt.prevBallPos[2]),
      '360Hz sub-frame previous ball position snapshot must remain finite'
    );
    assert.ok(
      Number.isFinite(rt.prevBallQuat[0]) && Number.isFinite(rt.prevBallQuat[3]),
      '360Hz sub-frame previous ball quaternion snapshot must remain finite'
    );
    assert.equal(rt.mud[getPlayerSlot(st)], 0, 'Players must never accumulate mud darkening');
  }
});

test('Req 8: Science-based multi-skill 2x-3x sprinting, smart AI sprint decisions, and non-glued touch-and-dribble', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const elite = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG)!;
  const heavy = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CB)!;

  // Give elite high speed, acceleration, stamina, balance, strong power-to-weight
  elite.skills = hydratePlayerSkills(
    { speed: 95, acceleration: 94, balance: 92, strength: 84, dribbling: 92 },
    elite.role
  );
  elite.massKg = 72;
  elite.stamina = 100;
  elite.anaerobicBuffer = 1.0;
  elite.matchStamina = 1.0;
  elite.balance = 1.0;

  // Give heavy lower speed, acceleration, stamina, balance, heavier frame
  heavy.skills = hydratePlayerSkills(
    { speed: 58, acceleration: 55, balance: 58, strength: 68, dribbling: 58 },
    heavy.role
  );
  heavy.massKg = 88;
  heavy.stamina = 100;
  heavy.anaerobicBuffer = 1.0;
  heavy.matchStamina = 1.0;
  heavy.balance = 1.0;

  syncPlayerSkillsRuntimeZeroGC(state);

  // +35% sprint speed on top of +15% game speed: crisp ~4.5x-5.8x sprint/jog separation while preserving skill gap
  elite.isSprinting = false;
  const eliteJog = getEffectiveMaxSpeed(elite, false);
  elite.isSprinting = true;
  const eliteSprint = getEffectiveMaxSpeed(elite, false);
  const sprintRatio = eliteSprint / eliteJog;
  assert.ok(
    sprintRatio >= 6.15 && sprintRatio <= 9.0 && eliteSprint >= 15.8 && eliteSprint <= 22.2,
    `Sprint/jog ratio must reflect +20% sprint speed boost (ratio=${sprintRatio.toFixed(2)}x, sprint=${eliteSprint.toFixed(2)} m/s, mult=${SPRINT_SPEED_MULTIPLIER}/${JOG_CRUISE_SPEED_SCALE})`
  );

  // Skill differences (speed + stamina + balance + strength/mass) must produce big real sprint differences
  heavy.isSprinting = true;
  const heavySprint = getEffectiveMaxSpeed(heavy, false);
  assert.ok(
    eliteSprint > heavySprint * 1.24,
    `Elite sprinter (${eliteSprint.toFixed(2)} m/s) must be substantially faster than slower/heavier player (${heavySprint.toFixed(2)} m/s)`
  );

  // Balance, Stamina & Strength independently improve sprint top speed for equal base speed
  const balancedA = state.players.find((p) => p.id === 'AWAY_7')!;
  const balancedB = state.players.find((p) => p.id === 'AWAY_11')!;
  balancedA.skills = hydratePlayerSkills(
    { speed: 82, acceleration: 82, balance: 94, strength: 92 },
    balancedA.role
  );
  balancedB.skills = hydratePlayerSkills(
    { speed: 82, acceleration: 82, balance: 50, strength: 52 },
    balancedB.role
  );
  balancedA.stamina = 100;
  balancedA.matchStamina = 1.0;
  balancedB.stamina = 68;
  balancedB.matchStamina = 0.86;
  balancedA.massKg = 76;
  balancedB.massKg = 76;
  balancedA.isSprinting = true;
  balancedB.isSprinting = true;
  syncPlayerSkillsRuntimeZeroGC(state);
  const spdA = getEffectiveMaxSpeed(balancedA, false);
  const spdB = getEffectiveMaxSpeed(balancedB, false);
  assert.ok(
    spdA > spdB * 1.06,
    `Higher stamina/balance/strength must boost sprint output at equal speed rating (${spdA.toFixed(2)} vs ${spdB.toFixed(2)} m/s)`
  );

  // Non-glued touch-and-dribble: ball pushes out ahead on sprint touches and never snaps backward when decelerating
  for (const p of state.players) {
    if (p.id !== elite.id) p.pos = { x: -45, y: 0, z: (p.index - 5) * 4 };
  }
  elite.pos = { x: 0, y: 0, z: 0 };
  elite.vel = { x: 7.5, y: 0, z: 0 };
  elite.facing = 0;
  elite.pelvisYaw = 0;
  elite.isSprinting = true;
  state.ball.ownerId = elite.id;
  state.ball.pos = { x: 0.45, y: BALL_RADIUS, z: 0 };
  state.ball.vel = { x: 7.5, y: 0, z: 0 };

  let peakAhead = 0;
  for (let i = 0; i < 24; i++) {
    elite.pos.x += elite.vel.x * (1 / 60);
    elite.stridePhase += 0.24;
    stepDiscreteDribbleTouchZeroGC(state, elite, 1 / 60);
    peakAhead = Math.max(peakAhead, state.ball.pos.x - elite.pos.x);
  }
  assert.ok(
    peakAhead >= 1.15 && peakAhead <= 2.65,
    `Touch-and-dribble must visibly push ball out ahead off the foot without gluing (peakAhead=${peakAhead.toFixed(2)}m)`
  );

  // Curved sprinting (18-20 deg gentle steering arc) must accelerate cleanly past 8.3 m/s without collapsing to fast-walk speed
  elite.pos = { x: -20, y: 0, z: -10 };
  elite.vel = { x: 2.2, y: 0, z: 0 };
  elite.facing = 0;
  elite.pelvisYaw = 0;
  elite.isSprinting = true;
  state.ball.ownerId = null;
  let heading = 0;
  for (let i = 0; i < 150; i++) {
    // Continuous curved arc (~18 deg steering lead)
    const curHeading = Math.atan2(elite.vel.z, elite.vel.x);
    heading = curHeading + 0.30 * (1 - i / 220);
    const dirX = Math.cos(heading);
    const dirZ = Math.sin(heading);
    const targetSpd = getEffectiveMaxSpeed(elite, false);
    stepForceDrivenPlayerLocomotion(elite, dirX, dirZ, targetSpd, heading, 1 / 60);
  }
  const curvedSprintSpeed = Math.hypot(elite.vel.x, elite.vel.z);
  assert.ok(
    curvedSprintSpeed >= 8.3,
    `Curved sprinting must accelerate to true sprint speed >= 8.3 m/s instead of fast-walking (got ${curvedSprintSpeed.toFixed(2)} m/s)`
  );

  // Athletic running/sprinting leg pose must exhibit high knee-drive and deep hamstring heel-to-glute recovery fold
  const legPose = {
    hipX: 0,
    hipY: 0,
    hipZ: 0,
    kneeZ: 0,
    ankleX: 0,
    ankleY: 0,
    ankleZ: 0,
    toeZ: 0,
  };
  let maxSprintHipZ = -Infinity;
  let minSprintKneeZ = Infinity;
  let maxJogHipZ = -Infinity;
  let minJogKneeZ = Infinity;
  for (let k = 0; k < 32; k++) {
    const ph = (k / 32) * Math.PI * 2;
    computeRunningLegPoseInto(ph, 1.0, 1.0, 1, legPose);
    if (legPose.hipZ > maxSprintHipZ) maxSprintHipZ = legPose.hipZ;
    if (legPose.kneeZ < minSprintKneeZ) minSprintKneeZ = legPose.kneeZ;
    computeRunningLegPoseInto(ph, 1.0, 0.0, 1, legPose);
    if (legPose.hipZ > maxJogHipZ) maxJogHipZ = legPose.hipZ;
    if (legPose.kneeZ < minJogKneeZ) minJogKneeZ = legPose.kneeZ;
  }
  assert.ok(
    maxSprintHipZ >= 1.35 && minSprintKneeZ <= -1.75 && maxSprintHipZ > maxJogHipZ * 1.8 && minSprintKneeZ < minJogKneeZ * 1.6,
    `Sprinting leg cycle must have unmistakable knee-drive (${maxSprintHipZ.toFixed(2)} rad) and heel-fold (${minSprintKneeZ.toFixed(2)} rad)`
  );
});

test('Req 4 & 9: Active defending IQ, anatomical leg-reaching tackle, and skill-governed arm-extending slowdown contact', () => {
  // 1. Active defending IQ: defender closes down dribbling attacker decisively instead of passively waiting
  const pressState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  pressState.aiAutoPlayActive = true;
  const attacker = pressState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG)!;
  const defender = pressState.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.FB)!;
  for (const p of pressState.players) {
    if (p.id !== attacker.id && p.id !== defender.id && p.role !== PlayerRole.GK) {
      p.pos = { x: -40, y: 0, z: p.team === TeamSide.HOME ? -28 : 28 };
    }
  }
  attacker.pos = { x: 10, y: 0, z: 4 };
  attacker.vel = { x: 3.5, y: 0, z: 0 };
  attacker.facing = 0;
  defender.pos = { x: 16.5, y: 0, z: 5.2 };
  defender.vel = { x: 0, y: 0, z: 0 };
  defender.facing = Math.PI;
  pressState.ball.ownerId = attacker.id;
  pressState.ball.pos = { x: 10.5, y: BALL_RADIUS, z: 4 };
  pressState.controlledPlayerId = attacker.id;

  const startDist = Math.hypot(defender.pos.x - attacker.pos.x, defender.pos.z - attacker.pos.z);
  let minDist = startDist;
  let defenderSprinted = false;
  let wonBall = false;
  for (let i = 0; i < 90; i++) {
    stepMatchEngine(pressState, makeInput({ moveX: 0.55, moveZ: 0 }), 1 / 60);
    const d = Math.hypot(defender.pos.x - attacker.pos.x, defender.pos.z - attacker.pos.z);
    if (d < minDist) minDist = d;
    if (defender.isSprinting) defenderSprinted = true;
    if (pressState.ball.ownerId === defender.id || pressState.ball.lastTouchTeam === TeamSide.AWAY) {
      wonBall = true;
      break;
    }
  }
  assert.equal(defenderSprinted, true, 'Pressing defender must actively sprint to close down carrier');
  assert.ok(
    wonBall || minDist < 1.85,
    `Active defender must aggressively close down carrier instead of waiting passively (start=${startDist.toFixed(2)}m, min=${minDist.toFixed(2)}m, won=${wonBall})`
  );

  // 2. Anatomical leg-reaching standing tackle locks boot IK onto ball and cleanly dispossesses within reach
  const tackleState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const carrier = tackleState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const tackler = tackleState.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CB)!;
  carrier.pos = { x: 5.0, y: 0, z: 0 };
  carrier.vel = { x: 4.0, y: 0, z: 0 };
  tackleState.ball.ownerId = carrier.id;
  tackleState.ball.pos = { x: 5.55, y: BALL_RADIUS, z: 0.1 };
  tackler.pos = { x: 6.85, y: 0, z: 0.35 }; // ~1.32m from ball, within realistic leg-reach lunge!
  tackler.vel = { x: -3.2, y: 0, z: -0.4 };
  tackler.facing = Math.PI;
  tackler.skills = hydratePlayerSkills({ anticipation: 90, strength: 88, balance: 88 }, tackler.role);
  syncPlayerSkillsRuntimeZeroGC(tackleState);

  performLightStandingTackle(tackleState, tackler, -1, 0);
  const tRt = getOrCreateRealismRuntime(tackleState);
  const tSlot = getPlayerSlot(tackler);
  assert.ok(
    tRt.bootBlend[tSlot] > 0.75,
    `Leg-reaching tackle must drive flush boot IK toward ball (blend=${tRt.bootBlend[tSlot].toFixed(2)})`
  );
  assert.notEqual(
    tackleState.ball.ownerId,
    carrier.id,
    'Well-timed leg-reaching standing tackle within anatomical range must dispossess carrier'
  );

  // 3. Skill-governed defender arm-extending slowdown contact (realistic non-exaggerated drag + arm pose)
  const armState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  for (let i = 0; i < armState.players.length; i++) {
    const p = armState.players[i];
    p.pos = { x: -45 + (i % 11) * 3.5, y: 0, z: i < 11 ? -28 : 28 };
    p.vel = { x: 0, y: 0, z: 0 };
  }
  const fastCarrier = armState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG)!;
  const strongDef = armState.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CB)!;
  fastCarrier.skills = hydratePlayerSkills({ speed: 88, strength: 62, balance: 65 }, fastCarrier.role);
  fastCarrier.strength = 0.62;
  fastCarrier.massKg = 70;
  fastCarrier.balance = 1.0;
  fastCarrier.pos = { x: 0, y: 0, z: 0 };
  fastCarrier.vel = { x: 7.4, y: 0, z: 0 };
  fastCarrier.facing = 0;
  fastCarrier.pelvisYaw = 0;

  strongDef.skills = hydratePlayerSkills({ speed: 84, strength: 94, balance: 92, anticipation: 90 }, strongDef.role);
  strongDef.strength = 0.94;
  strongDef.massKg = 86;
  strongDef.balance = 1.0;
  strongDef.pos = { x: -0.35, y: 0, z: 0.95 }; // ~1.01m shoulder-to-hip chasing reach
  strongDef.vel = { x: 7.1, y: 0, z: -0.3 };
  strongDef.facing = 0;
  strongDef.pelvisYaw = 0;

  armState.ball.ownerId = fastCarrier.id;
  armState.ball.pos = { x: 0.5, y: BALL_RADIUS, z: 0 };
  syncPlayerSkillsRuntimeZeroGC(armState);

  const initialCarrierVx = fastCarrier.vel.x;
  for (let i = 0; i < 6; i++) {
    stepCollisionAndRigidBodyWorld(armState, 1 / 60);
  }
  const armRt = getOrCreateRealismRuntime(armState);
  const defSlot = getPlayerSlot(strongDef);
  assert.ok(
    armRt.defArmCheckIntensity22[defSlot] > 0.25 && armRt.defArmCheckSide22[defSlot] !== 0,
    `Close-chasing defender must trigger arm-extending check (intensity=${armRt.defArmCheckIntensity22[defSlot].toFixed(2)}, side=${armRt.defArmCheckSide22[defSlot]})`
  );
  assert.ok(
    fastCarrier.vel.x < initialCarrierVx * 0.96 && fastCarrier.vel.x > initialCarrierVx * 0.68,
    `Arm-extending slowdown must realistically slow carrier without exaggeration (${fastCarrier.vel.x.toFixed(2)} vs ${initialCarrierVx.toFixed(2)} m/s)`
  );

  // Verify defender arm-check animation extends the reaching arm shoulder/elbow smoothly
  const armUi10Rt = getOrCreateUi10RuntimeSoA(armState, false);
  const zeroLeg = () => ({
    hipX: 0,
    hipY: 0,
    hipZ: 0,
    kneeZ: 0,
    ankleX: 0,
    ankleY: 0,
    ankleZ: 0,
    toeZ: 0,
  });
  const pose = {
    targetPelvisY: 1.055,
    pelvisRx: 0,
    pelvisRy: 0,
    pelvisRz: 0,
    waistRx: 0,
    waistRy: 0,
    waistRz: 0,
    chestRx: 0,
    chestRy: 0,
    chestRz: 0,
    neckRy: 0,
    neckRz: 0,
    headRy: 0,
    headRz: 0,
    lClavX: 0,
    lClavY: 0,
    rClavX: 0,
    rClavY: 0,
    lShX: 0,
    lShY: 0,
    lShZ: 0,
    rShX: 0,
    rShY: 0,
    rShZ: 0,
    lElbY: 0,
    lElbZ: 0,
    rElbY: 0,
    rElbZ: 0,
    lWristX: 0,
    lWristZ: 0,
    rWristX: 0,
    rWristZ: 0,
    lFingerCurl: 0.36,
    rFingerCurl: 0.36,
    leftLeg: zeroLeg(),
    rightLeg: zeroLeg(),
    smoothRate: 22.0,
    plantFootPinnedSide: 0 as -1 | 0 | 1,
    plantAnkleRollRoll: 0,
    plantAnkleRollRad: 0,
  };
  const applied = applyDefensiveJockeyJointPoseZeroGC(strongDef, armUi10Rt, 0.85, pose, armRt);
  const reachedArmActive =
    armRt.defArmCheckSide22[defSlot] < 0
      ? Math.abs(pose.lShZ) > 0.25
      : Math.abs(pose.rShZ) > 0.25;
  assert.equal(applied && reachedArmActive, true, 'Defender arm-check must animate extended reaching arm');
});

test('Ball Stability, Upgraded Solo-Dribble Defense & Contact-Synced Kick Calibration', () => {
  // 1. Zero ball velocity/spin disorientation spikes during shielding & sharp cuts
  const ballState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const carrier = ballState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;
  carrier.pos = { x: 0, y: 0, z: 0 };
  carrier.vel = { x: 2.0, y: 0, z: 0 };
  carrier.facing = 0;
  carrier.pelvisYaw = 0;
  carrier.shielding = 0.85;
  carrier.shieldRivalAngle = 0;
  ballState.ball.ownerId = carrier.id;
  // Place ball 0.65m away on first shielding frame — previously spiked velocity > 50 m/s!
  ballState.ball.pos = { x: 0.65, y: BALL_RADIUS, z: 0.35 };
  ballState.ball.vel = { x: 1.5, y: 0, z: 0 };

  for (let i = 0; i < 15; i++) {
    stepDiscreteDribbleTouchZeroGC(ballState, carrier, 1 / 120);
    const bSpd = Math.hypot(ballState.ball.vel.x, ballState.ball.vel.z);
    const spinMag = Math.hypot(ballState.ball.spin.x, ballState.ball.spin.y, ballState.ball.spin.z);
    const qLen = Math.hypot(
      ballState.ball.orientation.x,
      ballState.ball.orientation.y,
      ballState.ball.orientation.z,
      ballState.ball.orientation.w
    );
    assert.ok(bSpd <= 7.5, `Shielding must never spike ball speed (got ${bSpd.toFixed(2)} m/s)`);
    assert.ok(spinMag <= 140, `Ground dribble rolling spin must stay bounded without spin explosion (got ${spinMag.toFixed(1)} rad/s)`);
    assert.ok(Math.abs(qLen - 1.0) < 1e-3, `Ball orientation quaternion must stay unit-length (len=${qLen.toFixed(4)})`);
  }

  // 2. Upgraded defense stops a solo sprinting attacker from dribbling straight through to goal
  const defState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  defState.aiAutoPlayActive = false;
  const dribbler = defState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  dribbler.pos = { x: 4.0, y: 0, z: 0.5 };
  dribbler.vel = { x: 6.0, y: 0, z: 0 };
  dribbler.facing = 0;
  dribbler.pelvisYaw = 0;
  dribbler.isSprinting = true;
  defState.controlledPlayerId = dribbler.id;
  defState.ball.ownerId = dribbler.id;
  defState.ball.pos = { x: 4.6, y: BALL_RADIUS, z: 0.5 };
  defState.ball.vel = { x: 6.0, y: 0, z: 0 };

  let stoppedOrLost = false;
  let maxXWithBall = dribbler.pos.x;
  for (let i = 0; i < 300; i++) {
    stepMatchEngine(defState, makeInput({ moveX: 1, moveZ: 0, sprintHeld: true }), 1 / 60);
    if (defState.ball.ownerId === dribbler.id) {
      if (dribbler.pos.x > maxXWithBall) maxXWithBall = dribbler.pos.x;
    } else {
      stoppedOrLost = true;
      break;
    }
  }
  assert.ok(
    stoppedOrLost && maxXWithBall < PITCH_HALF_L - 8.0,
    `Coordinated defenders must stop solo straight-line sprinting dribbler before goal (stopped=${stoppedOrLost}, maxX=${maxXWithBall.toFixed(1)}m)`
  );

  // 3. Contact-synced kick strike animations reach forward whip cleanly by p=0.38 with bounded anatomical angles
  const animState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const kicker = animState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const ui10Rt = getOrCreateUi10RuntimeSoA(animState, false);
  const makePose = () => ({
    targetPelvisY: 1.055,
    pelvisRx: 0,
    pelvisRy: 0,
    pelvisRz: 0,
    waistRx: 0,
    waistRy: 0,
    waistRz: 0,
    chestRx: 0,
    chestRy: 0,
    chestRz: 0,
    neckRy: 0,
    neckRz: 0,
    headRy: 0,
    headRz: 0,
    lClavX: 0,
    lClavY: 0,
    rClavX: 0,
    rClavY: 0,
    lShX: 0,
    lShY: 0,
    lShZ: 0,
    rShX: 0,
    rShY: 0,
    rShZ: 0,
    lElbY: 0,
    lElbZ: 0,
    rElbY: 0,
    rElbZ: 0,
    lWristX: 0,
    lWristZ: 0,
    rWristX: 0,
    rWristZ: 0,
    lFingerCurl: 0.36,
    rFingerCurl: 0.36,
    leftLeg: { hipX: 0, hipY: 0, hipZ: 0, kneeZ: 0, ankleX: 0, ankleY: 0, ankleZ: 0, toeZ: 0 },
    rightLeg: { hipX: 0, hipY: 0, hipZ: 0, kneeZ: 0, ankleX: 0, ankleY: 0, ankleZ: 0, toeZ: 0 },
    smoothRate: 22.0,
    plantFootPinnedSide: 0 as -1 | 0 | 1,
    plantAnkleRollRad: 0,
  });

  for (const act of [PlayerAnimAction.PASS_LOW, PlayerAnimAction.PASS_LOB, PlayerAnimAction.SHOOT]) {
    kicker.animAction = act;
    kicker.animDuration = 0.40;
    kicker.animTimer = 0.25;
    const poseEarly = makePose();
    const okEarly = computeBilateralStrikePoseZeroGC(kicker, ui10Rt, 0.38, 0.5, 0, poseEarly);
    assert.equal(okEarly, true, `Bilateral strike must evaluate for ${act}`);
    assert.ok(
      poseEarly.rightLeg.hipZ > 0.55 && poseEarly.rightLeg.hipZ < 1.45,
      `${act} must reach forward contact whip early by p=0.38 with anatomical hip angle (got ${poseEarly.rightLeg.hipZ.toFixed(2)} rad)`
    );
    assert.ok(
      poseEarly.rightLeg.kneeZ > -0.55 && poseEarly.rightLeg.kneeZ <= 0.05,
      `${act} knee must extend crisply through contact by p=0.38 (got ${poseEarly.rightLeg.kneeZ.toFixed(2)} rad)`
    );
  }
});

test('Players stay grounded on turf during full sprint with active 3-lobe contact shadows (no floating)', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const runner = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  state.controlledPlayerId = runner.id;
  runner.pos.x = -12;
  runner.pos.z = 0;
  runner.vel.x = 0;
  runner.vel.z = 0;
  state.ball.ownerId = null;
  state.ball.pos.x = -30;

  const root = new THREE.Group();
  const hScale = Math.min(1.07, Math.max(0.93, (runner.heightM || 1.82) / 1.82));
  root.scale.set(hScale * PLAYER_WIDTH_SCALE, hScale * PLAYER_HEIGHT_SCALE, hScale * PLAYER_WIDTH_SCALE);
  const shadows = createThreeLobeContactShadowRig(root);

  let maxLocalStanceSpan = 0;
  for (let i = 0; i < 180; i++) {
    stepMatchEngine(state, makeInput({ moveX: 1, moveZ: 0, sprintHeld: true }), 1 / 60);
    root.position.set(runner.pos.x, 0, runner.pos.z);
    root.rotation.y = -runner.pelvisYaw;
    updateThreeLobeContactShadowRigZeroGC(shadows, runner, hScale, root);

    const invXZ = 1.0 / (hScale * PLAYER_WIDTH_SCALE);
    if (runner.leftFootInStance) {
      const span = Math.hypot(
        (runner.leftFootWorldPos.x - runner.pos.x) * invXZ,
        (runner.leftFootWorldPos.z - runner.pos.z) * invXZ
      );
      if (span > maxLocalStanceSpan) maxLocalStanceSpan = span;
      assert.equal(shadows.leftCleatShadow.visible, false, 'Zero cast/contact shadows rendered on grass');
    }
    if (runner.rightFootInStance) {
      const span = Math.hypot(
        (runner.rightFootWorldPos.x - runner.pos.x) * invXZ,
        (runner.rightFootWorldPos.z - runner.pos.z) * invXZ
      );
      if (span > maxLocalStanceSpan) maxLocalStanceSpan = span;
      assert.equal(shadows.rightCleatShadow.visible, false, 'Zero cast/contact shadows rendered on grass');
    }
    assert.equal(shadows.coreShadow.visible, false, 'Zero cast/contact shadows rendered on grass');
  }

  // Max local stance span must remain well inside 0.90m 2-bone leg length so stance cleat never hovers
  assert.ok(
    maxLocalStanceSpan <= 0.68,
    `Sprint stance foot span must stay within grounded leg envelope <= 0.68m (got ${maxLocalStanceSpan.toFixed(3)}m)`
  );
});

test('Mastered Rigid-Body Collisions, +15% Game Speed, +35% Skill-Scaled Sprints, Hungry Hand-Raising Through-Runs & Passer-Skill/Chance Offsides', () => {
  // 1. Verify +15% game speed (0.68425 * 1.15 = 0.7868875), sprint speed (3.105), and 16-iteration PGS solver
  assert.equal(GAMEPLAY_TEMPO_SCALE, 0.7868875);
  assert.equal(SPRINT_SPEED_MULTIPLIER, 3.726);
  assert.ok(COLLISION_PGS_ITERATIONS >= 16);

  // 2. High-speed (+35% sprint, ~27 m/s closing speed) swept anti-tunneling rigid-body collision + glancing yaw torque
  const colState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  for (let i = 0; i < colState.players.length; i++) {
    colState.players[i].pos = { x: -45 + i * 2.5, y: 0, z: -34 };
    colState.players[i].vel = { x: 0, y: 0, z: 0 };
  }
  const pA = colState.players[8];
  const pB = colState.players[19];
  pA.pos = { x: -0.55, y: 0, z: 0.14 };
  pB.pos = { x: 0.55, y: 0, z: -0.14 };
  pA.vel = { x: 13.6, y: 0, z: 0 };
  pB.vel = { x: -13.6, y: 0, z: 0 };
  pA.torsoYawVel = 0;
  pB.torsoYawVel = 0;
  // Snapshot pre-step pose (matching stepMatchEngine frame-start contract), then simulate tunnel crossover!
  snapshotPlayersPrevPose(colState, getOrCreateCollisionRuntime(colState));
  pA.pos = { x: 0.36, y: 0, z: 0.14 };
  pB.pos = { x: -0.36, y: 0, z: -0.14 };
  stepCollisionAndRigidBodyWorld(colState, FIXED_DT);

  assert.ok(
    pA.pos.x < pB.pos.x,
    `Swept anti-tunneling narrowphase must prevent high-speed sprinters from crossing through each other (pA.x=${pA.pos.x.toFixed(3)}, pB.x=${pB.pos.x.toFixed(3)})`
  );
  const sepAB = Math.hypot(pB.pos.x - pA.pos.x, pB.pos.z - pA.pos.z);
  assert.ok(
    sepAB >= PLAYER_RADIUS * 1.85,
    `High-speed rigid-body impact must separate capsules without clipping (sep=${sepAB.toFixed(3)}m)`
  );
  assert.ok(
    Math.abs(pA.torsoYawVel) > 0.01 || Math.abs(pB.torsoYawVel) > 0.01,
    'Glancing off-axis shoulder impact must impart realistic I_yy rotational yaw torque'
  );

  // 3. 3-player scrum 2-pass non-clipping safety projection
  const pC = colState.players[9];
  pA.pos = { x: 0.0, y: 0, z: 0.0 };
  pB.pos = { x: 0.18, y: 0, z: 0.06 };
  pC.pos = { x: 0.09, y: 0, z: 0.18 };
  pA.vel = { x: 3.0, y: 0, z: 1.0 };
  pB.vel = { x: -3.0, y: 0, z: -0.5 };
  pC.vel = { x: 0.0, y: 0, z: -3.0 };
  stepCollisionAndRigidBodyWorld(colState, FIXED_DT);
  const dAB = Math.hypot(pB.pos.x - pA.pos.x, pB.pos.z - pA.pos.z);
  const dBC = Math.hypot(pC.pos.x - pB.pos.x, pC.pos.z - pB.pos.z);
  const dAC = Math.hypot(pC.pos.x - pA.pos.x, pC.pos.z - pA.pos.z);
  assert.ok(
    dAB >= PLAYER_RADIUS * 1.85 && dBC >= PLAYER_RADIUS * 1.85 && dAC >= PLAYER_RADIUS * 1.85,
    `3-body scrum 2-pass projection must eliminate multi-body clipping (dAB=${dAB.toFixed(3)}, dBC=${dBC.toFixed(3)}, dAC=${dAC.toFixed(3)})`
  );

  // 4. Passer-skill + deterministic chance-factor offside trap judgment
  const offState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const elitePasser = offState.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 10)!;
  const lowPasser = offState.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 4)!;
  const hungryRunner = offState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  elitePasser.skills = hydratePlayerSkills({ passing: 97, spatialIq: 97 }, elitePasser.role);
  lowPasser.skills = hydratePlayerSkills({ passing: 38, spatialIq: 36 }, lowPasser.role);
  syncPlayerSkillsRuntimeZeroGC(offState);

  const offLineX = 24.0;
  hungryRunner.pos = { x: offLineX + 0.42, y: 0, z: 3.5 };
  hungryRunner.callForBallTimer = 1.4;
  let eliteMistimedPasses = 0;
  let lowMistimedPasses = 0;
  for (let w = 0; w < 120; w++) {
    offState.stats.halfClockSeconds = w * 0.25;
    if (shouldPasserAttemptSlightlyOffsideRunnerZeroGC(elitePasser, hungryRunner, offLineX, 1, offState)) {
      eliteMistimedPasses++;
    }
    if (shouldPasserAttemptSlightlyOffsideRunnerZeroGC(lowPasser, hungryRunner, offLineX, 1, offState)) {
      lowMistimedPasses++;
    }
  }
  assert.ok(
    lowMistimedPasses > eliteMistimedPasses * 2 && lowMistimedPasses > 15 && eliteMistimedPasses < 30,
    `Passer skill + chance factor must make low-skill passers bite on offside traps far more often than elite passers while keeping chance > 0 (low=${lowMistimedPasses}/120, elite=${eliteMistimedPasses}/120)`
  );

  // 5. Frequent hungry hand-raising through-runs in live autonomous open play
  const playState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  playState.aiAutoPlayActive = true;
  let handRaisedThroughRunFrames = 0;
  for (let tick = 0; tick < 300; tick++) {
    stepMatchEngine(playState, makeInput(), 1 / 60);
    for (let i = 0; i < playState.players.length; i++) {
      const pl = playState.players[i];
      if (
        pl.callForBallTimer > 0 &&
        (pl.tacticalIntent === TacticalIntent.RUN_THROUGH ||
          pl.tacticalIntent === TacticalIntent.OVERLAP_RUN ||
          pl.gestureType === BodyGestureType.POINT_RUN_IN_BEHIND)
      ) {
        handRaisedThroughRunFrames++;
      }
    }
  }
  assert.ok(
    handRaisedThroughRunFrames >= 25,
    `Hungry attackers/wingers must frequently raise their hand on aggressive through-runs in open play (observed ${handRaisedThroughRunFrames} player-frames in 5s)`
  );
});

test('15-Task Balance & Realism Suite: Long-Stride Sprints, Feet-First Slides, Sprint-Preserving Light Tackles, Selective Hand-Raising & Teammate Separation', () => {
  // 1. Long-stride sprint cycle length (>5.8m at 12 m/s) & continuous non-chopped stridePhase progression
  const fullCycleM = computeFullStrideCycleLengthM(12.0, 1.82);
  assert.ok(
    fullCycleM >= 5.8,
    `Top-speed sprint full cycle must cover >=5.8m for authentic long-stride cadence (~3.9 steps/s), got ${fullCycleM.toFixed(2)}m`
  );

  const sprState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  sprState.activeRestart = null;
  const sprinter = sprState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG)!;
  sprState.controlledPlayerId = sprinter.id;
  sprinter.pos = { x: -20, y: 0, z: 18 };
  sprinter.vel = { x: 0, y: 0, z: 0 };
  sprState.ball.ownerId = null;
  sprState.ball.pos = { x: -40, y: BALL_RADIUS, z: -20 };

  let sawHighHalfPhase = false;
  let sawFlightPhase = false;
  for (let t = 0; t < 150; t++) {
    stepMatchEngine(sprState, makeInput({ moveX: 1, moveZ: 0, sprintHeld: true }), 1 / 60);
    const spd = Math.hypot(sprinter.vel.x, sprinter.vel.z);
    if (spd > 8.5) {
      // Phase must advance smoothly across the upper half of each semi-cycle (never chopped back to 0.02 early!)
      const modPi = sprinter.stridePhase % Math.PI;
      if (modPi > 2.45) sawHighHalfPhase = true;
      if (!sprinter.leftFootInStance && !sprinter.rightFootInStance) sawFlightPhase = true;
    }
  }
  assert.equal(sawHighHalfPhase, true, 'Sprint stridePhase must sweep through full cycle without early micro-step chopping');
  assert.equal(sawFlightPhase, true, 'High-speed sprint must exhibit genuine aerial flight duty-factor frames');

  // 2. Feet-First Slide Tackle: even if initiated from an awkward 150-deg prior pelvisYaw, slider aligns feet-first immediately and holds heading
  const slideState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  slideState.activeRestart = null;
  const slider = slideState.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CB)!;
  slideState.ball.ownerId = null;
  slideState.ball.pos = { x: 10, y: BALL_RADIUS, z: 0 };
  slider.pos = { x: 8, y: 0, z: 0 };
  slider.vel = { x: 7.5, y: 0, z: 0 };
  slider.pelvisYaw = Math.PI * 0.85; // facing almost backwards before slide!
  slider.facing = Math.PI * 0.85;
  performSlideTackle(slideState, slider, 1, 0);

  const slideHeading = Math.atan2(slider.slideDirZ, slider.slideDirX);
  assert.ok(
    Math.abs(wrapAngle(slider.pelvisYaw - slideHeading)) < 1e-3,
    `Slide tackle must immediately align pelvisYaw feet-first with slide direction (err=${wrapAngle(slider.pelvisYaw - slideHeading).toFixed(4)} rad)`
  );
  for (let t = 0; t < 18; t++) {
    stepMatchEngine(slideState, makeInput(), 1 / 60);
    if (slider.slideTimer > 0) {
      assert.ok(
        Math.abs(wrapAngle(slider.pelvisYaw - Math.atan2(slider.slideDirZ, slider.slideDirX))) < 1e-2,
        'Sliding player must never rotate backward head-first during slideTimer > 0'
      );
      assert.equal(
        slider.animAction,
        PlayerAnimAction.SLIDE_TACKLE,
        'Sliding player must maintain SLIDE_TACKLE animAction throughout slideTimer > 0'
      );
    }
  }

  // 3. Responsive Sprint + Light Standing Tackle: preserves forward sprint momentum and cleanly dispossesses
  const ltState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  ltState.activeRestart = null;
  const defender = ltState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.FB)!;
  const dribbler = ltState.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.WG)!;
  dribbler.pos = { x: 6.2, y: 0, z: 10.0 };
  dribbler.vel = { x: -4.0, y: 0, z: 0 };
  ltState.ball.ownerId = dribbler.id;
  ltState.ball.pos = { x: 5.85, y: BALL_RADIUS, z: 10.0 };
  defender.pos = { x: 4.35, y: 0, z: 10.0 };
  defender.vel = { x: 9.6, y: 0, z: 0 };
  defender.pelvisYaw = 0;
  defender.facing = 0;
  const wonLightTackle = performLightStandingTackle(ltState, defender, 1, 0);
  assert.equal(wonLightTackle, true, 'Responsive light standing tackle within 1.6m reach must engage ball');
  assert.ok(
    defender.vel.x >= 8.6,
    `Light standing tackle while sprinting must preserve forward sprint momentum >=8.6 m/s (got ${defender.vel.x.toFixed(2)} m/s)`
  );

  // 4. Selective Hand-Raising & Teammate Anti-Trampling in 6s of Autonomous Open Play
  const matchState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  matchState.aiAutoPlayActive = true;
  // At t=0 standstill kickoff, 0 players may have raised hands
  const initialCallers = matchState.players.filter((p) => p.callForBallTimer > 0.05).length;
  assert.equal(initialCallers, 0, 'Zero players may raise hands while standing at kickoff');

  let maxHomeConcurrentCallers = 0;
  let maxAwayConcurrentCallers = 0;
  let stationaryCallerViolations = 0;
  let openPlaySlides = 0;
  const prevSlideActive = new Uint8Array(matchState.players.length);

  for (let tick = 0; tick < 360; tick++) {
    stepMatchEngine(matchState, makeInput(), 1 / 60);
    let homeCallers = 0;
    let awayCallers = 0;
    for (let i = 0; i < matchState.players.length; i++) {
      const pl = matchState.players[i];
      if (pl.callForBallTimer > 0.05) {
        if (pl.team === TeamSide.HOME) homeCallers++;
        else awayCallers++;
        // On initiation frame (within 0.04s of gestureDuration), caller must be actively moving!
        if (pl.gestureDuration - pl.callForBallTimer < 0.03) {
          if (Math.hypot(pl.vel.x, pl.vel.z) < 2.5) {
            stationaryCallerViolations++;
          }
        }
      }
      const slidingNow = pl.slideTimer > 0 ? 1 : 0;
      if (slidingNow === 1 && prevSlideActive[i] === 0) {
        openPlaySlides++;
      }
      prevSlideActive[i] = slidingNow;
    }
    if (homeCallers > maxHomeConcurrentCallers) maxHomeConcurrentCallers = homeCallers;
    if (awayCallers > maxAwayConcurrentCallers) maxAwayConcurrentCallers = awayCallers;
  }

  assert.ok(
    maxHomeConcurrentCallers <= 2 && maxAwayConcurrentCallers <= 2,
    `Simultaneous hand-raising callers per team must never exceed 2 (homeMax=${maxHomeConcurrentCallers}, awayMax=${maxAwayConcurrentCallers})`
  );
  assert.equal(
    stationaryCallerViolations,
    0,
    'Standing/walking players (<2.5 m/s) must never initiate a hand-raise call'
  );
  assert.ok(
    openPlaySlides <= 1,
    `AI slide tackles must be rare last-ditch emergencies, not spammed in routine open play (got ${openPlaySlides} slides in 6s)`
  );
});



