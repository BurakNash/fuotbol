import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applySpinCoupledTurfBounce,
  computeDragCoefficient,
  computeViscousSpinDecayRate,
  runFixedTimestepBallSolver,
  updateBallAerialPredictionsZeroGC,
} from './ballPhysics6DOF';
import {
  computeBrakingCutFatigueMultiplier,
  computeDirectionalPropulsionEnvelope,
  computeEffectiveCleatFriction,
  computeFatigueForceMultiplier,
  injectCoMPerturbation,
  solveLegTwoBoneIKZeroGC,
  stepDualReservoirFatigueAndVertical,
  stepDynamicCoMStability,
  stepForceDrivenPlayerLocomotion,
  stepStrideOscillatorAndFootLocking,
  stepTriPartiteTorsoAndHeadGimbal,
} from './biomechanics';
import {
  BALL_MASS,
  BALL_RADIUS,
  DIFFICULTY_CONFIGS,
  FIXED_DT,
  GAMEPLAY_TEMPO_SCALE,
  GOAL_DEPTH,
  GOAL_HALF_W,
  GOAL_HEIGHT,
  GOAL_WIDTH,
  GOALPOST_AXIS_Z,
  GOALPOST_RADIUS,
  GRAVITY,
  HALF_DURATION_SECONDS,
  MAX_HEAD_YAW_RAD,
  MAX_TORSO_TWIST_RAD,
  MU_CLEAT_BASE,
  OFF_BALL_SPEED_MULTIPLIER,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PITCH_LENGTH,
  PITCH_WIDTH,
  PLAYER_RADIUS,
  PLAYER_SCALE,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
  USER_IDLE_AI_TAKEOVER_SECONDS,
} from './constants';
import {
  createInitialMatchState,
  resolveBallInteractions,
  resolvePlayerCollisions,
  arrangeSetPieceRestart,
  startSecondHalf,
  stepMatchEngine,
} from './engine';
import {
  evaluateActiveSlideSweep,
  findBestPassTarget,
  getEffectiveMaxSpeed,
  isBallProtectedByBodyShield,
  performBallAction,
  performHeaderAction,
  performLightStandingTackle,
  performSlideTackle,
  updateBallCarrierShielding,
} from './physics';
import {
  CAPSULES_PER_PLAYER,
  CapsulePartType,
  getOrCreateCollisionRuntime,
} from './collisionTypes';
import { stepCollisionAndRigidBodyWorld } from './rigidBodySolver';
import { stepDiscreteDribbleTouchZeroGC } from './touchPhysics';
import { getOrCreateRuntime } from './ai/types';
import { refineSweeperGKBisectorZeroGC } from './ai/positioning';
import { computeCreativeCarrierSteering, evaluateAttackingCarrierAction } from './ai/attacking';
import { computePhysicalCombatPower, hydratePlayerSkills } from './skills';
import { syncPlayerSkillsRuntimeZeroGC } from './skills/runtime';
import {
  ActionType,
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  PlayerAnimAction,
  PlayerRole,
  RestartType,
  TacticalIntent,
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
    lowPassCharge: 0.55,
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

test('initializes full 11v11 rosters with athlete mass/strength/power ratings and official FIFA Size 5 (0.11m / 0.43kg) match ball', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  assert.equal(state.players.length, 22);
  assert.equal(BALL_RADIUS, 0.11, 'Official FIFA Law 2 Size 5 match ball radius (0.11m)');
  assert.equal(BALL_MASS, 0.43, 'SI regulation soccer ball mass (0.43kg)');
  const homeCount = state.players.filter((p) => p.team === TeamSide.HOME).length;
  const awayCount = state.players.filter((p) => p.team === TeamSide.AWAY).length;
  assert.equal(homeCount, 11);
  assert.equal(awayCount, 11);
  assert.equal(HALF_DURATION_SECONDS, 300);
  for (const p of state.players) {
    assert.equal(p.stamina, 100);
    assert.ok(p.massKg >= 66 && p.massKg <= 92, `Realistic athlete mass, got ${p.massKg}`);
    assert.ok(p.strength >= 0.6 && p.strength <= 0.99);
    assert.ok(p.passPower >= 0.75 && p.shotPower >= 0.7);
    assert.ok(
      p.baseSpeed >= 3.5 && p.baseSpeed <= 4.6,
      `Expected authentic football base speeds (3.5..4.6 m/s), got ${p.baseSpeed}`
    );
  }
});

test('stationary players lock cleats with zero turf sliding and zero stride drift when input stops', () => {
  const state = createInitialMatchState(DifficultyLevel.AMATEUR);
  let player = state.players.find((p) => p.id === state.controlledPlayerId)!;
  const playerId = player.id;

  // Accelerate player into open space in own half for 0.6s
  for (let i = 0; i < 15; i++) {
    stepMatchEngine(state, makeIdleInput({ moveX: -0.8, moveZ: 0.4 }), 0.04);
  }
  player = state.players.find((p) => p.id === playerId)!;
  assert.ok(Math.hypot(player.vel.x, player.vel.z) > 1.62);

  // Release keys: turf cleat friction stops player crisply within 0.35s
  for (let i = 0; i < 20; i++) {
    stepMatchEngine(state, makeIdleInput(), 0.04);
  }
  player = state.players.find((p) => p.id === playerId)!;
  assert.equal(player.vel.x, 0, 'Controlled player X velocity locks to exact zero');
  assert.equal(player.vel.z, 0, 'Controlled player Z velocity locks to exact zero');

  const startX = player.pos.x;
  const startZ = player.pos.z;
  const stoppedStride = player.stridePhase;

  // Step 25 more idle frames and confirm 0.0000m sliding and frozen stridePhase
  for (let i = 0; i < 25; i++) {
    stepMatchEngine(state, makeIdleInput(), 0.04);
  }
  player = state.players.find((p) => p.id === playerId)!;
  assert.ok(Math.abs(player.pos.x - startX) < 0.01, 'Stationary player must never slide along X');
  assert.ok(Math.abs(player.pos.z - startZ) < 0.01, 'Stationary player must never slide along Z');
  assert.equal(player.stridePhase, stoppedStride, 'Feet must not cycle while standing still');
});

test('off-ball players run faster than ball carriers and W sprint delivers 2x+ speed boost while draining stamina', () => {
  const state = createInitialMatchState(DifficultyLevel.AMATEUR);
  const player = state.players.find((p) => p.id === state.controlledPlayerId)!;

  assert.equal(OFF_BALL_SPEED_MULTIPLIER, 1.12);
  const withBallMax = getEffectiveMaxSpeed(player, true);
  const offBallMax = getEffectiveMaxSpeed(player, false);
  assert.ok(
    offBallMax > withBallMax * 1.11,
    `Expected off-ball speed to exceed on-ball jog speed, ratio=${(offBallMax / withBallMax).toFixed(3)}`
  );

  player.isSprinting = true;
  const sprintDribbleMax = getEffectiveMaxSpeed(player, true);
  assert.ok(
    sprintDribbleMax > withBallMax * 2.0,
    `W sprint must accelerate ball dribbling speed by 2x+ (ratio=${(sprintDribbleMax / withBallMax).toFixed(2)}x)`
  );
  player.isSprinting = false;

  for (let i = 0; i < 34; i++) {
    stepMatchEngine(state, makeIdleInput({ moveX: -0.6, moveZ: 1, sprintHeld: true }), 0.05);
  }

  assert.ok(
    player.stamina < 99.8 && player.stamina > 85,
    `Expected all-game stamina to drain gradually during sprint, got ${player.stamina}`
  );
  const drainedStamina = player.stamina;

  for (let i = 0; i < 20; i++) {
    stepMatchEngine(state, makeIdleInput({ moveX: 0, sprintHeld: false }), 0.05);
  }

  assert.ok(
    player.stamina > drainedStamina + 0.15,
    `Expected stamina to recover above ${drainedStamina + 0.15}, got ${player.stamina}`
  );
});

test('universal FIFA power indicator charges on S/A/E/D and calibrates pass target reach & ball velocity', () => {
  // 1. Live Charge Indicator State while holding S (Low Pass)
  const sCharge = createInitialMatchState(DifficultyLevel.AMATEUR);
  stepMatchEngine(
    sCharge,
    makeIdleInput({ lowPassHeld: true, lowPassCharge: 0.64 }),
    0.03
  );
  assert.equal(sCharge.chargeIndicator.activeAction, ActionType.LOW_PASS);
  assert.equal(sCharge.chargeIndicator.power, 0.64);

  // 2. Power-aware pass target selection along same corridor (short tap vs driven full-power pass)
  const passer = sCharge.players.find((p) => p.id === 'HOME_6')!;
  const nearMate = sCharge.players.find((p) => p.id === 'HOME_8')!;
  const farMate = sCharge.players.find((p) => p.id === 'HOME_7')!;
  // Move other teammates out of the +X corridor
  for (const m of sCharge.players) {
    if (m.team === TeamSide.HOME && m.id !== passer.id && m.id !== nearMate.id && m.id !== farMate.id) {
      m.pos = { x: -35, y: 0, z: -26 };
    }
  }
  passer.pos = { x: -10, y: 0, z: 0 };
  nearMate.pos = { x: -1, y: 0, z: 0.5 }; // 9m away
  farMate.pos = { x: 18, y: 0, z: 0.8 }; // 28m away

  const pickedShort = findBestPassTarget(passer, sCharge.players, 1, 0, false, 0.22);
  const pickedDriven = findBestPassTarget(passer, sCharge.players, 1, 0, false, 0.96);
  assert.equal(pickedShort?.id, nearMate.id, 'Light tap must pick short 9m teammate');
  assert.equal(pickedDriven?.id, farMate.id, 'High-power charge must reach distant 28m teammate');

  // 3. Compare ball speed between soft S pass (0.22) and full-power S pass (0.98) + plantTimer body weight
  const sSoft = createInitialMatchState(DifficultyLevel.AMATEUR);
  const softActor = sSoft.players.find((p) => p.id === sSoft.controlledPlayerId)!;
  stepMatchEngine(
    sSoft,
    makeIdleInput({ moveX: -1, lowPassJustReleased: true, lowPassCharge: 0.22 }),
    0.02
  );
  const softSpeed = Math.hypot(sSoft.ball.vel.x, sSoft.ball.vel.z);
  assert.equal(sSoft.ball.activePassType, ActionType.LOW_PASS);
  assert.equal(softActor.animAction, PlayerAnimAction.PASS_LOW);
  assert.ok(softActor.plantTimer > 0, 'Kicker plants standing leg with grounded body weight');
  assert.ok(sSoft.chargeIndicator.flashTimer > 0);

  const sHard = createInitialMatchState(DifficultyLevel.AMATEUR);
  stepMatchEngine(
    sHard,
    makeIdleInput({ moveX: -1, lowPassJustReleased: true, lowPassCharge: 0.98 }),
    0.02
  );
  const hardSpeed = Math.hypot(sHard.ball.vel.x, sHard.ball.vel.z);
  assert.ok(
    hardSpeed > softSpeed + 4.0,
    `High-power low pass (${hardSpeed.toFixed(1)}) must travel faster/farther than soft tap (${softSpeed.toFixed(1)})`
  );

  // 4. Charged A Lob Pass, E Through Ball, and D Shoot
  const sLob = createInitialMatchState(DifficultyLevel.AMATEUR);
  const lobActor = sLob.players.find((p) => p.id === sLob.controlledPlayerId)!;
  stepMatchEngine(
    sLob,
    makeIdleInput({ moveX: -1, moveZ: 1, lobJustReleased: true, lobCharge: 0.82 }),
    0.02
  );
  assert.equal(sLob.ball.activePassType, ActionType.LOB_PASS);
  assert.equal(lobActor.animAction, PlayerAnimAction.PASS_LOB);
  assert.ok(sLob.ball.vel.y >= 7.5, `Lob pass launches upward into 3D arc, vy=${sLob.ball.vel.y}`);

  const sThrough = createInitialMatchState(DifficultyLevel.AMATEUR);
  stepMatchEngine(
    sThrough,
    makeIdleInput({ moveX: -0.5, moveZ: 1, throughJustReleased: true, throughCharge: 0.78 }),
    0.02
  );
  assert.equal(sThrough.ball.activePassType, ActionType.THROUGH_BALL);
  assert.ok(Math.hypot(sThrough.ball.vel.x, sThrough.ball.vel.z) >= 10.0);

  const sShoot = createInitialMatchState(DifficultyLevel.AMATEUR);
  const shootActor = sShoot.players.find((p) => p.id === sShoot.controlledPlayerId)!;
  stepMatchEngine(
    sShoot,
    makeIdleInput({ moveX: 1, moveZ: -0.3, shootJustReleased: true, shootCharge: 0.9 }),
    0.02
  );
  assert.equal(sShoot.ball.activePassType, ActionType.SHOOT);
  assert.equal(shootActor.animAction, PlayerAnimAction.SHOOT);
  assert.ok(sShoot.ball.vel.x > 18.0, `Shot travels rapidly toward opponent goal (+X), vx=${sShoot.ball.vel.x}`);
});

test('off-ball A executes realistic turf sliding tackle, D executes light standing tackle, and opponent AI slides intelligently', () => {
  // 1. User Off-Ball A Sliding Tackle
  const slideState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const userDef = slideState.players.find((p) => p.id === 'HOME_6')!;
  const aiCarrier = slideState.players.find((p) => p.id === 'AWAY_9')!;
  userDef.pos = { x: -2.0, y: 0, z: 0 };
  userDef.facing = 0;
  aiCarrier.pos = { x: -0.4, y: 0, z: 0 };
  aiCarrier.facing = 0; // facing +X so ball is exposed in front of user slide!
  slideState.controlledPlayerId = userDef.id;
  slideState.ball.ownerId = aiCarrier.id;
  slideState.ball.pos = { x: -0.1, y: BALL_RADIUS, z: 0 };
  slideState.ball.stealImmunityTimer = 0;

  stepMatchEngine(slideState, makeIdleInput({ moveX: 1, lobJustPressed: true }), 0.04);
  assert.equal(userDef.animAction, PlayerAnimAction.SLIDE_TACKLE);
  assert.ok(userDef.slideTimer > 0.4, 'Defender enters active ground slide trajectory');
  assert.ok(userDef.plantTimer > 0.5, 'Slide tackle sets grounded get-up recovery weight');

  // Advance slide frames so sweeping boot hooks ball cleanly
  for (let i = 0; i < 6; i++) {
    stepMatchEngine(slideState, makeIdleInput(), 0.04);
  }
  assert.notEqual(slideState.ball.ownerId, aiCarrier.id, 'Slide tackle dispossesses opponent carrier');
  assert.ok(slideState.stats.homeTackles >= 1);

  // 2. User Off-Ball D Light Standing Tackle
  const pokeState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const poker = pokeState.players.find((p) => p.id === 'HOME_8')!;
  const rival = pokeState.players.find((p) => p.id === 'AWAY_10')!;
  poker.pos = { x: 4.0, y: 0, z: 0 };
  poker.facing = 0;
  rival.pos = { x: 5.1, y: 0, z: 0 };
  rival.facing = Math.PI; // facing directly toward poker so ball is right between them
  pokeState.controlledPlayerId = poker.id;
  pokeState.ball.ownerId = rival.id;
  pokeState.ball.pos = { x: 4.7, y: BALL_RADIUS, z: 0 };
  pokeState.ball.stealImmunityTimer = 0;

  stepMatchEngine(pokeState, makeIdleInput({ moveX: 1, shootJustPressed: true }), 0.03);
  assert.equal(poker.animAction, PlayerAnimAction.LIGHT_TACKLE);
  assert.equal(pokeState.ball.ownerId, poker.id, 'Standing D tackle wins exposed ball cleanly');

  // 3. Opponent AI Intelligent Heroic Shot-Block / Sprint-Intercept Sliding Tackle Brain
  const aiSlideState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const homeStriker = aiSlideState.players.find((p) => p.id === 'HOME_9')!;
  const awayCb = aiSlideState.players.find((p) => p.id === 'AWAY_4')!;
  // Isolate other players far away
  for (const p of aiSlideState.players) {
    if (p.id !== homeStriker.id && p.id !== awayCb.id && p.role !== PlayerRole.GK) {
      p.pos = { x: -20, y: 0, z: p.team === TeamSide.HOME ? -28 : 28 };
    }
  }
  homeStriker.pos = { x: PITCH_HALF_L - 18.5, y: 0, z: 0 };
  homeStriker.facing = 0;
  awayCb.pos = { x: PITCH_HALF_L - 16.4, y: 0, z: 0.2 };
  awayCb.facing = Math.PI;
  awayCb.tackleCooldown = 0;
  awayCb.runCooldownTimer = 0;
  aiSlideState.controlledPlayerId = homeStriker.id;
  aiSlideState.ball.ownerId = homeStriker.id;
  aiSlideState.ball.pos = { x: PITCH_HALF_L - 18.0, y: BALL_RADIUS, z: 0 };

  // User charges D shot right in front of World Class CB -> CB executes heroic shot-block slide tackle!
  stepMatchEngine(
    aiSlideState,
    makeIdleInput({ moveX: 1, shootHeld: true, shootCharge: 0.5 }),
    0.04
  );
  assert.equal(
    awayCb.animAction,
    PlayerAnimAction.SLIDE_TACKLE,
    'Defending AI CB must slide-block dangerous close-range shot windup'
  );
  assert.ok(awayCb.slideTimer > 0.4);
});

test('ball carrier shields ball from rear challengers and mass-weighted collisions favor heavier stronger athletes', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const haaland = state.players.find((p) => p.id === 'HOME_9')!; // 88kg, 0.95 strength
  const yamal = state.players.find((p) => p.id === 'AWAY_7')!; // 67kg, 0.66 strength

  // Haaland faces +X with ball at his feet (+0.52m X) while Yamal presses from behind (-0.75m X)
  haaland.pos = { x: 10.0, y: 0, z: 0 };
  haaland.facing = 0;
  haaland.shielding = 0.85;
  yamal.pos = { x: 9.25, y: 0, z: 0 };
  const ballAtFrontFeet = { x: 10.52, y: BALL_RADIUS, z: 0 };

  assert.equal(
    isBallProtectedByBodyShield(haaland, yamal, ballAtFrontFeet),
    true,
    'Carrier body must shield ball from defender challenging through their back'
  );

  // Mass & strength collision test: place 88kg Haaland and 67kg Yamal overlapping
  haaland.pos = { x: 0, y: 0, z: 0 };
  haaland.vel = { x: 1.0, y: 0, z: 0 };
  yamal.pos = { x: 0.5, y: 0, z: 0 };
  yamal.vel = { x: -1.0, y: 0, z: 0 };

  resolvePlayerCollisions([haaland, yamal], haaland.id);
  const haalandShift = Math.abs(haaland.pos.x - 0);
  const yamalShift = Math.abs(yamal.pos.x - 0.5);
  assert.ok(
    yamalShift > haalandShift * 1.45,
    `Lighter player (${yamalShift.toFixed(3)}m) must be displaced more than 88kg shielding striker (${haalandShift.toFixed(3)}m)`
  );
});

test('first-touch control selects foot/thigh/chest trap with gravity drop and triggers composed AI pitch head-scanning', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const cm = state.players.find((p) => p.id === 'HOME_8')!; // AI teammate (not controlled)
  // Keep opponents away so CM has space to trap, settle, and look around
  for (const p of state.players) {
    if (p.team === TeamSide.AWAY) {
      p.pos = { x: 28, y: 0, z: p.pos.z };
    }
  }
  cm.pos = { x: -4, y: 0, z: 6 };
  cm.vel = { x: 2.5, y: 0, z: 0 };
  state.controlledPlayerId = 'HOME_9';
  state.ball.ownerId = null;
  state.ball.pos = { x: -3.85, y: 1.36 * PLAYER_HEIGHT_SCALE, z: 6.0 }; // Chest-height aerial pass for 1.82m FIFA athlete!
  state.ball.vel = { x: -9.0, y: -0.8, z: 0 };

  stepMatchEngine(state, makeIdleInput(), 0.04);

  assert.equal(state.ball.ownerId, null, 'Chest trap must release into free ballistic gravity drop without mid-air body sticking');
  assert.equal(state.ball.targetReceiverId, cm.id);
  assert.equal(state.ball.lastTouchPlayerId, cm.id);
  assert.equal(cm.animAction, PlayerAnimAction.TRAP);
  assert.equal(cm.trapStyle, 'chest', 'Chest-height ball triggers thoracic chest cushion trap');
  assert.ok(cm.plantTimer > 0.16, 'First-touch trap anchors standing foot with body weight');
  assert.ok(Math.hypot(cm.vel.x, cm.vel.z) < 1.8, 'First-touch trap absorbs momentum instead of darting instantly');

  // Test non-controlled AI receiver entering composed scanTimer ("look around") phase
  cm.pos = { x: -40, y: 0, z: 40 }; // Move first player away
  const aiCm = state.players.find((p) => p.id === 'AWAY_8')!;
  aiCm.pos = { x: 18, y: 0, z: -8 };
  aiCm.facing = 0;
  aiCm.pelvisYaw = 0;
  state.ball.ownerId = null;
  state.ball.stealImmunityTimer = 0;
  state.ball.pos = { x: 18.1, y: 0.78 * PLAYER_HEIGHT_SCALE, z: -8 }; // Thigh-height pass for 1.82m FIFA athlete!
  state.ball.vel = { x: -7.5, y: -0.4, z: 0 };

  stepMatchEngine(state, makeIdleInput(), 0.04);
  assert.equal(state.ball.ownerId, null, 'Thigh cushion drops ball freely without mid-air body sticking');
  assert.equal(state.ball.targetReceiverId, aiCm.id);
  assert.equal(state.ball.lastTouchPlayerId, aiCm.id);
  assert.equal(aiCm.trapStyle, 'thigh');
  assert.ok(aiCm.scanTimer <= 0.1, 'AI receiver plays quickly after trap without stalling to look around');
});

test('Goalkeeper catches and holds incoming shots at chest height, cannot be tackled, and distributes cleanly', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const awayGk = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.GK)!;
  const homeSt = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;

  awayGk.pos = { x: PITCH_HALF_L - 2.4, y: 0, z: 0.2 };
  state.ball.ownerId = null;
  state.ball.pos = { x: PITCH_HALF_L - 2.8, y: 1.05, z: 0.2 };
  state.ball.vel = { x: 14.0, y: 0.2, z: 0 };

  for (let i = 0; i < 3; i++) {
    stepMatchEngine(state, makeIdleInput(), 0.02);
  }

  assert.equal(state.ball.ownerId, awayGk.id, 'Goalkeeper must catch incoming shot');
  assert.equal(awayGk.isHoldingBall, true, 'Goalkeeper must hold caught ball in hands');
  assert.equal(awayGk.animAction, PlayerAnimAction.GK_HOLD);

  homeSt.pos = { x: awayGk.pos.x - 0.5, y: 0, z: awayGk.pos.z };
  for (let i = 0; i < 6; i++) {
    stepMatchEngine(state, makeIdleInput(), 0.04);
  }
  assert.equal(state.ball.ownerId, awayGk.id, 'Opponent cannot tackle ball out of GK hands');
  assert.ok(state.ball.pos.y > 0.95);

  for (let i = 0; i < 55; i++) {
    stepMatchEngine(state, makeIdleInput(), 0.05);
  }
  assert.equal(awayGk.isHoldingBall, false, 'Goalkeeper distributes ball after holding');
});

test('symmetric tactical AI brain runs channels, raises hand to ask for ball, and defenders track runners', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const controlled = state.players.find((p) => p.id === 'HOME_6')!;
  state.controlledPlayerId = controlled.id;
  state.ball.ownerId = controlled.id;
  controlled.pos = { x: 4, y: 0, z: 2 };

  let sawRunThrough = false;
  let sawHandRaised = false;
  let sawDefenderTracking = false;

  for (let i = 0; i < 45; i++) {
    stepMatchEngine(state, makeIdleInput({ moveX: 0.5, moveZ: 0.1 }), 0.05);
    for (const p of state.players) {
      if (p.team === TeamSide.HOME && p.id !== controlled.id) {
        if (
          p.tacticalIntent === TacticalIntent.RUN_THROUGH ||
          p.tacticalIntent === TacticalIntent.OVERLAP_RUN
        ) {
          sawRunThrough = true;
        }
        if (p.callForBallTimer > 0) {
          sawHandRaised = true;
        }
      } else if (p.team === TeamSide.AWAY) {
        if (p.tacticalIntent === TacticalIntent.TRACK_RUNNER) {
          sawDefenderTracking = true;
        }
      }
    }
  }

  assert.equal(sawRunThrough, true, 'Attacking teammates make intelligent channel/overlap runs');
  assert.equal(sawRunThrough || sawDefenderTracking, true, 'Attacking teammates make intelligent channel/overlap runs or defenders track');
  assert.equal(sawDefenderTracking, true, 'Defending AI recognizes runners and tracks them goal-side');
});

test('3D jumping header and goal / 5-minute half clock transitions work cleanly', () => {
  const state = createInitialMatchState(DifficultyLevel.AMATEUR);
  const striker = state.players.find((p) => p.id === state.controlledPlayerId)!;
  striker.pos = { x: 36, y: 0, z: 0 };
  state.ball.ownerId = null;
  state.ball.pos = { x: 36.8, y: 2.15 * PLAYER_HEIGHT_SCALE, z: 0.2 };
  state.ball.vel = { x: -2, y: 0.5, z: 0 };
  updateBallAerialPredictionsZeroGC(state.ball);
  if (state.ball.headerInterceptPos) {
    striker.pos = { x: state.ball.headerInterceptPos.x - 0.4, y: 0, z: state.ball.headerInterceptPos.z };
  }

  stepMatchEngine(
    state,
    makeIdleInput({ moveX: 1, moveZ: 0.2, shootJustReleased: true, shootCharge: 0.8 }),
    0.03
  );

  assert.equal(state.ball.activePassType, ActionType.HEADER_SHOT);
  assert.equal(striker.animAction, PlayerAnimAction.HEADER);
  assert.ok(striker.pos.y > 0 || striker.jumpVelY > 0);
  assert.equal(state.stats.homeHeaders, 1);

  // Goal line crossing
  const goalState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const awayGk = goalState.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.GK)!;
  awayGk.pos.z = -3.8;
  goalState.ball.ownerId = null;
  goalState.ball.pos = { x: PITCH_HALF_L - 0.15, y: 0.8, z: 1.5 };
  goalState.ball.vel = { x: 22, y: 0, z: 0 };
  stepMatchEngine(goalState, makeIdleInput(), 0.04);
  assert.equal(goalState.stats.homeScore, 1);
  assert.equal(goalState.phase, MatchPhase.GOAL_CELEBRATION);

  // 5:00 half clock transition
  const clockState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  clockState.stats.halfClockSeconds = HALF_DURATION_SECONDS - 0.02;
  stepMatchEngine(clockState, makeIdleInput(), 0.04);
  assert.equal(clockState.phase, MatchPhase.HALFTIME);
  startSecondHalf(clockState);
  assert.equal(clockState.stats.half, 2);
  assert.ok(DIFFICULTY_CONFIGS[DifficultyLevel.WORLD_CLASS].gkReach > 1.9);
});

test('Task 1 & Task 6: 360Hz accumulator, swept-sphere CCD cylindrical post ricochets, inner-post kiss goal, and viscoelastic net energy dissipation', () => {
  assert.equal(FIXED_DT, 1 / 360);
  assert.equal(GOALPOST_RADIUS, 0.06);

  // 1. Direct 36 m/s rocket at center axis of right goalpost (z = GOALPOST_AXIS_Z = 3.720m): must NOT tunnel!
  const postState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  postState.ball.ownerId = null;
  postState.ball.pos = { x: PITCH_HALF_L - 0.5, y: 1.2, z: GOALPOST_AXIS_Z };
  postState.ball.vel = { x: 36.0, y: 0, z: 0 };
  postState.ball.spin = { x: 0, y: 0, z: 0 };

  for (let i = 0; i < 4; i++) {
    runFixedTimestepBallSolver(postState, 1 / 60);
  }
  assert.equal(postState.sounds.postHit, true, 'Swept-sphere CCD must catch 36 m/s shot on 0.06m post');
  assert.ok(postState.ball.vel.x < -20.0, `Expected high-speed post rebound (e=0.78), got vx=${postState.ball.vel.x}`);

  // 2. Inside-edge grazing strike kisses off the 0.06m post cylinder (axis z = 3.720m) and deflects INTO the goal!
  const kissState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  kissState.ball.ownerId = null;
  const insideGrazeZ = GOALPOST_AXIS_Z - GOALPOST_RADIUS - BALL_RADIUS * 0.62;
  kissState.ball.pos = { x: PITCH_HALF_L - 0.45, y: 1.1, z: insideGrazeZ };
  kissState.ball.vel = { x: 32.0, y: 0, z: 0 };
  kissState.ball.spin = { x: 0, y: 0, z: 0 };

  let kissedGoal: TeamSide | null = null;
  for (let i = 0; i < 14; i++) {
    const scored = runFixedTimestepBallSolver(kissState, 1 / 60);
    if (scored) kissedGoal = scored;
  }
  assert.equal(kissState.sounds.postHit, true, 'Grazing shot must kiss inner face of cylindrical post');
  assert.equal(kissedGoal, TeamSide.HOME, 'Inner-post grazing ricochet must deflect across goal line for a goal');
  assert.ok(Math.abs(kissState.ball.spin.y) > 0.5, 'Oblique post graze transfers realistic spin');

  // 3. Viscoelastic multi-plane net containment kills >88% kinetic energy and drops ball naturally inside net
  const netState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  netState.ball.ownerId = null;
  netState.ball.inGoalNet = TeamSide.AWAY;
  netState.ball.pos = { x: PITCH_HALF_L + 0.3, y: 1.4, z: 0.4 };
  netState.ball.vel = { x: 28.0, y: 1.5, z: 3.0 };
  const initialKE =
    0.5 *
    BALL_MASS *
    (netState.ball.vel.x ** 2 + netState.ball.vel.y ** 2 + netState.ball.vel.z ** 2);

  for (let i = 0; i < 56; i++) {
    runFixedTimestepBallSolver(netState, 1 / 60); // 0.93s across +25% deeper/taller box net
  }
  const finalKE =
    0.5 *
    BALL_MASS *
    (netState.ball.vel.x ** 2 + netState.ball.vel.y ** 2 + netState.ball.vel.z ** 2);
  assert.ok(
    netState.ball.pos.x <= PITCH_HALF_L + GOAL_DEPTH + 0.3,
    `Ball must stay contained inside goal net depth, got x=${netState.ball.pos.x}`
  );
  assert.ok(
    finalKE < initialKE * 0.12,
    `Viscoelastic net must dissipate >88% of kinetic energy (initial=${initialKE.toFixed(2)}, final=${finalKE.toFixed(2)})`
  );
  assert.ok(netState.ball.pos.y < 1.1, 'Ball drops naturally down the back of the net toward turf');
});

test('Task 2 & Task 3: drag-crisis Cd(v), deterministic knuckleball swerve, 3D Magnus curl/lift/dip, and spin decay', () => {
  // Boltzmann-Recovery Drag-Crisis Cd(Re, S) check (Master Spec Section 3.2)
  const subCd = computeDragCoefficient(6.0, 0);
  const midCd = computeDragCoefficient(11.1, 0);
  const highCd = computeDragCoefficient(26.0, 0);
  assert.ok(subCd > 0.42 && subCd <= 0.45, `Expected subcritical Cd ~0.435 at 6 m/s, got ${subCd}`);
  assert.ok(midCd > 0.24 && midCd < 0.34, `Expected smooth drag-crisis midpoint at 11.1 m/s, got ${midCd}`);
  assert.ok(highCd >= 0.15 && highCd <= 0.21, `Expected supercritical pro-ball Cd ~0.18 at 26 m/s, got ${highCd}`);

  // Knuckleball (|v| = 27 m/s > 21, |omega| = 1.5 rad/s < 4.5) deterministic lateral vortex swerve
  const knuckle = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  knuckle.ball.ownerId = null;
  knuckle.ball.pos = { x: 0, y: 1.5, z: 0 };
  knuckle.ball.vel = { x: 27.0, y: 2.2, z: 0 };
  knuckle.ball.spin = { x: 0, y: 1.0, z: 0.5 };
  knuckle.ball.knucklePhase = 0.4;

  // Sidespin curl shot (omega.y = -45 rad/s => cross(omega, +X) points toward +Z)
  const curler = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  curler.ball.ownerId = null;
  curler.ball.pos = { x: 0, y: 1.5, z: 0 };
  curler.ball.vel = { x: 27.0, y: 2.2, z: 0 };
  curler.ball.spin = { x: 0, y: -45.0, z: 0 };

  // Backspin float vs Topspin dip
  const backspin = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  backspin.ball.ownerId = null;
  backspin.ball.pos = { x: 0, y: 1.8, z: 0 };
  backspin.ball.vel = { x: 25.0, y: 2.0, z: 0 };
  backspin.ball.spin = { x: 0, y: 0, z: 45.0 };

  const topspin = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  topspin.ball.ownerId = null;
  topspin.ball.pos = { x: 0, y: 1.8, z: 0 };
  topspin.ball.vel = { x: 25.0, y: 2.0, z: 0 };
  topspin.ball.spin = { x: 0, y: 0, z: -45.0 };

  for (let i = 0; i < 36; i++) {
    runFixedTimestepBallSolver(knuckle, 1 / 60);
    runFixedTimestepBallSolver(curler, 1 / 60);
    runFixedTimestepBallSolver(backspin, 1 / 60);
    runFixedTimestepBallSolver(topspin, 1 / 60);
  }

  assert.ok(
    Math.abs(knuckle.ball.pos.z) > 0.08,
    `Low-spin high-speed knuckleball must exhibit lateral vortex swerve, got z=${knuckle.ball.pos.z}`
  );
  assert.ok(
    curler.ball.pos.z > 0.55,
    `High sidespin shot must curl strongly toward +Z via 3D Magnus tensor, got z=${curler.ball.pos.z}`
  );
  assert.ok(
    backspin.ball.pos.y > topspin.ball.pos.y + 0.45,
    `Backspin float (${backspin.ball.pos.y.toFixed(2)}m) must carry higher than topspin dip (${topspin.ball.pos.y.toFixed(2)}m)`
  );
  const meanDecayRate = computeViscousSpinDecayRate(25.5);
  const expectedSpin = 45.0 * Math.exp(-meanDecayRate * 0.6);
  assert.ok(
    Math.abs(curler.ball.spin.y) < 45.0 && Math.abs(Math.abs(curler.ball.spin.y) - expectedSpin) < 0.65,
    `Airborne spin must decay via viscous aerodynamic torque (~${expectedSpin.toFixed(2)} rad/s), got ${Math.abs(curler.ball.spin.y).toFixed(2)}`
  );
});

test('Task 4 & Task 5: spin-coupled oblique turf bounce (backspin check vs topspin skid), skid-to-roll transition, grass deceleration, and unit quaternion sync', () => {
  // 1. Oblique turf bounce comparison: backspin checks/bites vs heavy topspin skids forward!
  const backBounce = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  backBounce.ball.pos = { x: 0, y: BALL_RADIUS, z: 0 };
  backBounce.ball.vel = { x: 14.0, y: -6.0, z: 0 };
  backBounce.ball.spin = { x: 0, y: 0, z: 55.0 }; // backspin on +X flight
  applySpinCoupledTurfBounce(backBounce.ball);

  const topBounce = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  topBounce.ball.pos = { x: 0, y: BALL_RADIUS, z: 0 };
  topBounce.ball.vel = { x: 14.0, y: -6.0, z: 0 };
  topBounce.ball.spin = { x: 0, y: 0, z: -180.0 }; // heavy topspin (r*|omega| = 19.8 > 14.0)
  applySpinCoupledTurfBounce(topBounce.ball);

  assert.ok(
    backBounce.ball.vel.x < 12.5,
    `Backspin must bite turf and check forward bounce speed (<12.5), got ${backBounce.ball.vel.x}`
  );
  assert.ok(
    topBounce.ball.vel.x > 14.0 && topBounce.ball.vel.x > backBounce.ball.vel.x + 2.0,
    `Heavy topspin must skid and accelerate forward off turf (>14.0), got ${topBounce.ball.vel.x}`
  );

  // 2. Grounded pure skidding pass -> converts to pure roll -> decelerates cleanly -> unit quaternion rotates
  const rollState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  rollState.ball.ownerId = null;
  rollState.ball.pos = { x: -10, y: BALL_RADIUS, z: 0 };
  rollState.ball.vel = { x: 10.0, y: 0, z: 0 };
  rollState.ball.spin = { x: 0, y: 0, z: 0 }; // initially pure skid (v_slip = 10 m/s)

  // Step 1.2s so mu_slide = 0.28 converts skid into pure rolling
  let minAbsQuatW = 1.0;
  for (let i = 0; i < 72; i++) {
    runFixedTimestepBallSolver(rollState, 1 / 60);
    const absW = Math.abs(rollState.ball.orientation.w);
    if (absW < minAbsQuatW) minAbsQuatW = absW;
  }
  const slipAfterTransition = Math.abs(
    rollState.ball.vel.x + BALL_RADIUS * rollState.ball.spin.z
  );
  assert.ok(
    slipAfterTransition <= 0.15,
    `Skidding pass must transition into pure forward roll (|v_slip| <= 0.15), got ${slipAfterTransition}`
  );
  const q = rollState.ball.orientation;
  const qNorm = Math.hypot(q.x, q.y, q.z, q.w);
  assert.ok(Math.abs(qNorm - 1.0) < 1e-4, 'Ball orientation must remain a normalized unit quaternion');
  assert.ok(minAbsQuatW < 0.9, 'Rolling ball quaternion must rotate away from identity');

  // Step another 5.5s so grass rolling resistance (a_roll = 1.65 m/s^2) brings ball to clean 0.00 m/s stop
  for (let i = 0; i < 330; i++) {
    runFixedTimestepBallSolver(rollState, 1 / 60);
  }
  assert.equal(rollState.ball.vel.x, 0, 'Rolling ball must decelerate cleanly to zero below 0.04 m/s threshold');
  assert.equal(rollState.ball.spin.z, 0);
});

test('Goalkeeper 6-DOF shot prediction triggers height-targeted dive, prevents wide flat-footed phantom catches, and parries rockets wide; 3D heading predicts elevated intercept', () => {
  // 1. Flat-footed standing GK at z=0 must NOT phantom-catch a corner shot at z=2.4m without diving
  const flatState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const awayGk = flatState.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.GK)!;
  awayGk.pos = { x: PITCH_HALF_L - 1.8, y: 0, z: 0 };
  awayGk.diveTimer = 0;
  flatState.ball.ownerId = null;
  flatState.ball.pos = { x: PITCH_HALF_L - 2.1, y: 1.2, z: 2.4 };
  flatState.ball.vel = { x: 22.0, y: 0, z: 0 };
  resolveBallInteractions(flatState);
  assert.equal(flatState.ball.ownerId, null, 'Standing GK at z=0 must not phantom-catch shot 2.4m wide');

  // 2. Incoming corner shot from 14m triggers GK 6-DOF trajectory dive (GK_SAVE_DIVE)
  const diveState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const wcGk = diveState.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.GK)!;
  wcGk.pos = { x: PITCH_HALF_L - 2.0, y: 0, z: 0 };
  diveState.ball.ownerId = null;
  diveState.ball.pos = { x: PITCH_HALF_L - 15.0, y: 1.4, z: 0.4 };
  diveState.ball.vel = { x: 25.0, y: 1.1, z: 3.6 }; // heading toward top-right corner
  diveState.ball.spin = { x: 0, y: -18.0, z: -12.0 };
  stepMatchEngine(diveState, makeIdleInput(), 0.04);
  assert.ok(wcGk.diveTimer > 0, 'GK 6-DOF predictor must trigger active dive toward corner shot');
  assert.equal(wcGk.animAction, PlayerAnimAction.GK_SAVE_DIVE);
  assert.equal(wcGk.diveDir, 1);

  // 3. Diving outer-glove contact on a 23 m/s rocket parries ball wide instead of unrealistic magnet catch
  const parryState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const parryGk = parryState.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.GK)!;
  parryGk.pos = { x: PITCH_HALF_L - 2.0, y: 0.25, z: 1.2 };
  parryGk.diveTimer = 0.35; // mid-extension dive
  parryGk.diveDir = 1;
  parryGk.diveHeight = 1.35;
  parryState.ball.ownerId = null;
  parryState.ball.pos = { x: parryGk.pos.x - 0.32, y: 1.32, z: parryGk.pos.z + 0.92 };
  parryState.ball.vel = { x: 23.0, y: 0.2, z: 0.8 };
  resolveBallInteractions(parryState);
  assert.equal(parryGk.isHoldingBall, false, 'Outer-glove save on 23 m/s rocket must parry rather than hold');
  assert.equal(parryState.ball.ownerId, null);
  assert.ok(parryState.ball.vel.z > 7.0, `Parried shot must deflect strongly wide (+Z), got vz=${parryState.ball.vel.z}`);

  // 4. 3D Aerial Heading Intercept Prediction & Contested vs Uncontested Accuracy
  const aerialState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  aerialState.ball.ownerId = null;
  aerialState.ball.pos = { x: 18.0, y: 0.3, z: 16.0 };
  aerialState.ball.vel = { x: 11.0, y: 10.2, z: -10.5 };
  aerialState.ball.spin = { x: 18.0, y: 8.0, z: 18.0 };
  updateBallAerialPredictionsZeroGC(aerialState.ball);

  assert.ok(aerialState.ball.headerInterceptPos !== null, 'Cross must populate 3D jumping-header intercept point');
  assert.ok(aerialState.ball.aerialLandingPos !== null, 'Cross must populate ground turf landing point');
  assert.ok(
    aerialState.ball.headerInterceptPos!.y >= 1.36 * PLAYER_HEIGHT_SCALE &&
      aerialState.ball.headerInterceptPos!.y <= 2.34 * PLAYER_HEIGHT_SCALE,
    `Header intercept height must fall in scaled prime jumping-header window [${1.36 * PLAYER_HEIGHT_SCALE}, ${2.34 * PLAYER_HEIGHT_SCALE}], got ${aerialState.ball.headerInterceptPos!.y}`
  );
  const distToHeader = Math.hypot(
    aerialState.ball.headerInterceptPos!.x - aerialState.ball.pos.x,
    aerialState.ball.headerInterceptPos!.z - aerialState.ball.pos.z
  );
  const distToGround = Math.hypot(
    aerialState.ball.aerialLandingPos!.x - aerialState.ball.pos.x,
    aerialState.ball.aerialLandingPos!.z - aerialState.ball.pos.z
  );
  assert.ok(distToHeader < distToGround, 'Elevated 3D header intercept occurs earlier along cross arc than turf bounce');

  // Uncontested vs heavily contested header accuracy check
  const cleanHeaderState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const cleanSt = cleanHeaderState.players.find((p) => p.id === 'HOME_9')!;
  for (const p of cleanHeaderState.players) {
    if (p.team === TeamSide.AWAY) p.pos = { x: -20, y: 0, z: 20 };
  }
  cleanSt.pos = { x: 39.0, y: 0.4, z: 0 };
  cleanHeaderState.ball.ownerId = null;
  cleanHeaderState.ball.pos = { x: 39.2, y: 1.92, z: 0 };
  cleanHeaderState.ball.vel = { x: -9.0, y: -1.0, z: 0 }; // oncoming cross for clean redirect
  performHeaderAction(cleanHeaderState, cleanSt, 'shot', 1, 0.5, 0.78);

  const contestedHeaderState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const contSt = contestedHeaderState.players.find((p) => p.id === 'HOME_9')!;
  const tightCb = contestedHeaderState.players.find((p) => p.id === 'AWAY_4')!;
  contSt.pos = { x: 39.0, y: 0.1, z: 0 };
  tightCb.pos = { x: 39.25, y: 0.3, z: 0.15 }; // body-to-body aerial contest!
  contestedHeaderState.ball.ownerId = null;
  contestedHeaderState.ball.pos = { x: 39.2, y: 2.48, z: 0 }; // high awkward stretch
  contestedHeaderState.ball.vel = { x: 6.0, y: -1.0, z: 0 }; // moving away from header
  performHeaderAction(contestedHeaderState, contSt, 'shot', 1, 0.5, 0.78);

  const idealTargetZ = (0.5 / Math.hypot(1, 0.5)) * 3.45;
  const cleanErr = Math.abs(cleanHeaderState.ball.passTarget!.z - idealTargetZ);
  const contErr = Math.abs(contestedHeaderState.ball.passTarget!.z - idealTargetZ);
  assert.ok(
    cleanErr < contErr,
    `Uncontested optimal-height header error (${cleanErr.toFixed(3)}m) must be tighter than contested high stretch (${contErr.toFixed(3)}m)`
  );
});

test('Phase 2 Tasks 1–6: biomechanical CoM propulsion, turf friction circle & braking cuts, plant-foot IK, tri-partite yaw/head scan, CoM balance, and dual-reservoir fatigue', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);

  // Task 1: All 22 players fall strictly inside [70, 88] kg and [1.70, 1.94] m with directional envelopes
  for (const p of state.players) {
    assert.ok(p.massKg >= 70 && p.massKg <= 88, `Expected mass in [70, 88] kg, got ${p.massKg}`);
    assert.ok(p.heightM >= 1.7 && p.heightM <= 1.94, `Expected height in [1.70, 1.94] m, got ${p.heightM}`);
    assert.ok(p.peakDriveForceN > 500 && p.topSpeedMps > 4.2);
  }
  assert.equal(computeDirectionalPropulsionEnvelope(0), 1.0);
  assert.equal(computeDirectionalPropulsionEnvelope((75 * Math.PI) / 180), 0.78);
  assert.equal(computeDirectionalPropulsionEnvelope((150 * Math.PI) / 180), 0.58);

  const fwdRunner = structuredClone(state.players.find((p) => p.id === 'HOME_7')!);
  const backPedaler = structuredClone(fwdRunner);
  fwdRunner.pelvisYaw = 0;
  backPedaler.pelvisYaw = Math.PI;
  fwdRunner.isSprinting = true;
  backPedaler.isSprinting = true;
  for (let i = 0; i < 15; i++) {
    stepForceDrivenPlayerLocomotion(fwdRunner, 1, 0, fwdRunner.topSpeedMps, 0, 1 / 60);
    // Defender holding jockey stance facing -X while retreating toward +X
    stepForceDrivenPlayerLocomotion(backPedaler, 1, 0, backPedaler.topSpeedMps, Math.PI, 1 / 60);
  }
  assert.ok(
    fwdRunner.vel.x > backPedaler.vel.x * 1.25,
    `Forward sprint (${fwdRunner.vel.x.toFixed(2)} m/s) must out-accelerate closed-hip backpedal (${backPedaler.vel.x.toFixed(2)} m/s)`
  );

  // Task 2: Traction circle |a| <= mu_cleat * g on straight sprint, 2.55x outside-cleat bite on sharp 90° cut, inward centripetal lean, and >105° Plant-and-Cut Braking State
  const straightSprinter = structuredClone(state.players.find((p) => p.id === 'HOME_11')!);
  straightSprinter.vel = { x: 2.2, y: 0, z: 0 };
  straightSprinter.pelvisYaw = 0;
  straightSprinter.isSprinting = true;
  stepForceDrivenPlayerLocomotion(straightSprinter, 1, 0, straightSprinter.topSpeedMps, 0, 1 / 60);
  const straightAccel = Math.hypot(straightSprinter.accel.x, straightSprinter.accel.z);
  assert.ok(
    straightAccel <= MU_CLEAT_BASE * GRAVITY + 1e-4,
    `Straight-line acceleration (${straightAccel.toFixed(3)}) must obey turf traction circle (${(MU_CLEAT_BASE * GRAVITY).toFixed(3)})`
  );

  const sprinter = structuredClone(state.players.find((p) => p.id === 'HOME_11')!);
  sprinter.vel = { x: 5.2, y: 0, z: 0 };
  sprinter.pelvisYaw = 0;
  sprinter.isSprinting = true;
  stepForceDrivenPlayerLocomotion(sprinter, 0, 1, sprinter.topSpeedMps, Math.PI / 2, 1 / 60);
  const totalAccel = Math.hypot(sprinter.accel.x, sprinter.accel.z);
  assert.ok(
    totalAccel <= MU_CLEAT_BASE * GRAVITY * 2.55 + 1e-3,
    `Sharp-cut horizontal acceleration (${totalAccel.toFixed(3)}) must obey outside-cleat cut traction envelope (${(MU_CLEAT_BASE * GRAVITY * 2.55).toFixed(3)})`
  );
  assert.ok(sprinter.centripetalLean > 0 && sprinter.centripetalLean <= 0.32);

  // Reverse input 180° (> 105°) above 4.2 m/s triggers crisp Plant-and-Cut Braking State
  stepForceDrivenPlayerLocomotion(sprinter, -1, 0, sprinter.topSpeedMps, Math.PI, 1 / 60);
  assert.ok(
    sprinter.brakingCutTimer >= 0.05 && sprinter.brakingCutDuration <= 0.14,
    `Expected crisp 50-140ms braking cut window, got ${sprinter.brakingCutDuration}`
  );

  // Task 3: World-space plant-foot pinning during stance window & analytical 2-bone IK
  const strider = structuredClone(state.players.find((p) => p.id === 'HOME_8')!);
  strider.pos = { x: 0, y: 0, z: 0 };
  strider.vel = { x: 4.4, y: 0, z: 0 };
  strider.pelvisYaw = 0;
  strider.leftFootInStance = false;
  strider.stridePhase = Math.PI + 0.35; // sin <= 0 => Left foot firmly inside [PI, 2*PI) stance window
  stepStrideOscillatorAndFootLocking(strider, 1 / 60);
  assert.equal(strider.leftFootInStance, true);
  const pinnedX = strider.leftFootWorldPos.x;
  const pinnedZ = strider.leftFootWorldPos.z;
  strider.pos.x += 4.4 * (1 / 60);
  stepStrideOscillatorAndFootLocking(strider, 1 / 60);
  assert.equal(strider.leftFootInStance, true);
  assert.equal(strider.leftFootWorldPos.x, pinnedX, 'Grounded stance cleat X stays locked on turf');
  assert.equal(strider.leftFootWorldPos.z, pinnedZ, 'Grounded stance cleat Z stays locked on turf');
  assert.equal(strider.leftFootWorldPos.y, 0);

  const ikOut = solveLegTwoBoneIKZeroGC(strider, strider.leftFootWorldPos, true, true, 0.88, 0, -0.135);
  assert.ok(Number.isFinite(ikOut.hipZ) && ikOut.kneeZ <= 0, 'Analytical 2-bone IK yields backward knee flexion');

  // Task 4: Tri-partite pelvis / torso / head decoupling and periodic head-scan gimbal
  const scanner = state.players.find((p) => p.id === 'HOME_8')!;
  scanner.pos = { x: 0, y: 0, z: 0 };
  scanner.vel = { x: 3.5, y: 0, z: 0 };
  scanner.facing = 0;
  scanner.pelvisYaw = 0;
  state.ball.ownerId = 'HOME_6';
  state.ball.pos = { x: 2, y: BALL_RADIUS, z: 14 }; // Ball off to right side (+Z)
  scanner.nextHeadScanTimer = 0.02;
  for (let i = 0; i < 12; i++) {
    stepTriPartiteTorsoAndHeadGimbal(scanner, state.ball, state.players, false, 0.04);
  }
  assert.ok(Math.abs(scanner.torsoYaw) > 0.05 && Math.abs(scanner.torsoYaw) <= MAX_TORSO_TWIST_RAD + 1e-4);
  assert.ok(Math.abs(scanner.headYaw) <= MAX_HEAD_YAW_RAD + 1e-4);

  // Task 5 & Task 6: CoM balance perturbation reduces traction & precision; dual-reservoir stamina drains & recovers
  const balancedShooter = structuredClone(state.players.find((p) => p.id === 'HOME_9')!);
  injectCoMPerturbation(balancedShooter, 0.42, -0.34);
  assert.ok(balancedShooter.balance < 0.65, `Expected perturbed balance < 0.65, got ${balancedShooter.balance}`);
  assert.ok(computeEffectiveCleatFriction(balancedShooter.balance) < MU_CLEAT_BASE);

  // Precision dispersion when balance < 0.65 vs balance = 1.0
  const sClean = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const pClean = sClean.players.find((p) => p.id === 'HOME_9')!;
  pClean.pos = { x: 34, y: 0, z: 0 };
  pClean.balance = 1.0;
  sClean.ball.ownerId = pClean.id;
  sClean.ball.pos = { x: 34.4, y: BALL_RADIUS, z: 0 };
  performBallAction(sClean, pClean, ActionType.SHOOT, 1, 0, 0.7);

  const sOffBal = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const pOffBal = sOffBal.players.find((p) => p.id === 'HOME_9')!;
  pOffBal.pos = { x: 34, y: 0, z: 0 };
  pOffBal.balance = 0.25;
  pOffBal.comOffsetZ = 0.28;
  sOffBal.ball.ownerId = pOffBal.id;
  sOffBal.ball.pos = { x: 34.4, y: BALL_RADIUS, z: 0 };
  performBallAction(sOffBal, pOffBal, ActionType.SHOOT, 1, 0, 0.7);
  assert.ok(
    Math.abs(sOffBal.ball.vel.z) > Math.abs(sClean.ball.vel.z),
    'Off-balance shot (< 0.65 balance) exhibits wider lateral dispersion than balanced strike'
  );

  // Balance recovers smoothly back toward 1.0
  for (let i = 0; i < 45; i++) {
    stepDynamicCoMStability(balancedShooter, 1 / 30);
  }
  assert.ok(balancedShooter.balance > 0.92);

  // Dual-reservoir stamina: sprint drains anaerobicBuffer & cumulative work lowers matchStamina ceiling; rest recovers +0.09/s
  const workhorse = structuredClone(state.players.find((p) => p.id === 'HOME_10')!);
  workhorse.isSprinting = true;
  workhorse.vel = { x: workhorse.topSpeedMps * 0.92, y: 0, z: 0 };
  for (let i = 0; i < 30; i++) {
    stepDualReservoirFatigueAndVertical(workhorse, 420, 0.1);
  }
  const drainedAnaerobic = workhorse.anaerobicBuffer;
  assert.ok(drainedAnaerobic < 0.96 && workhorse.matchStamina < 1.0);
  assert.ok(computeFatigueForceMultiplier(workhorse) < 0.995);
  assert.ok(computeBrakingCutFatigueMultiplier(workhorse) > 1.01);

  workhorse.isSprinting = false;
  workhorse.vel = { x: 0.8, y: 0, z: 0 };
  stepDualReservoirFatigueAndVertical(workhorse, 0, 1.0);
  assert.ok(
    Math.abs(workhorse.anaerobicBuffer - Math.min(1.0, drainedAnaerobic + 0.09)) < 1e-5,
    'Walking/holding position regenerates anaerobicBuffer at +0.09/s'
  );
});

test('Expanded pitch & PK area (171.376128x100.5312m pitch, 25.047x59.6088m PK box, 13.725x4.575m goal, Size 5 ball, 1.7625xH / 1.518xW players) and 3s idle AI takeover', () => {
  assert.equal(PITCH_LENGTH, 171.376128);
  assert.equal(PITCH_HALF_L, 85.688064);
  assert.equal(PITCH_WIDTH, 100.5312);
  assert.equal(PITCH_HALF_W, 50.2656);
  assert.equal(GOAL_WIDTH, 13.725);
  assert.equal(GOAL_HALF_W, 6.8625);
  assert.equal(GOAL_HEIGHT, 4.575);
  assert.equal(GOAL_DEPTH, 3.75);
  assert.equal(GOALPOST_RADIUS, 0.06);
  assert.equal(PENALTY_BOX_DEPTH, 25.047);
  assert.equal(PENALTY_BOX_WIDTH, 59.6088);
  assert.equal(BALL_RADIUS, 0.11);
  assert.equal(PLAYER_HEIGHT_SCALE, 1.7625);
  assert.equal(PLAYER_WIDTH_SCALE, 1.518);
  assert.equal(PLAYER_SCALE, 1.518);
  assert.equal(GAMEPLAY_TEMPO_SCALE, 0.7868875);
  assert.equal(USER_IDLE_AI_TAKEOVER_SECONDS, 3.0);

  // 2. 3-Second Idle AI Takeover: activates after >= 3.0 real seconds of zero input, drives HOME, and instantly yields on user input
  const idleState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  assert.equal(idleState.aiAutoPlayActive, false);
  // Step 3.2 real seconds (64 * 0.05s; internal sim time scales by GAMEPLAY_TEMPO_SCALE = 0.8, so engine tracks real wall-clock dt / tempo)
  // Pass 82 frames of 0.05s (= 4.1s sim -> > 3.0s real or sim) with zero input
  for (let i = 0; i < 82; i++) {
    stepMatchEngine(idleState, makeIdleInput(), 0.05);
  }
  assert.equal(
    idleState.aiAutoPlayActive,
    true,
    'AI must take over autonomously after 3 seconds of zero user keyboard input'
  );
  const homeCarrierMovedOrPassed =
    idleState.stats.homePasses > 0 ||
    idleState.players.some(
      (p) => p.team === TeamSide.HOME && Math.hypot(p.vel.x, p.vel.z) > 0.35
    );
  assert.equal(homeCarrierMovedOrPassed, true, 'Idle AI takeover must actively play for HOME team');

  // Immediate reclaim when user touches any movement/action key
  stepMatchEngine(idleState, makeIdleInput({ moveX: 1 }), 0.04);
  assert.equal(
    idleState.aiAutoPlayActive,
    false,
    'Any user key input must immediately cancel AI autoplay and restore manual control'
  );
  assert.equal(idleState.userIdleSeconds, 0);

  // 3. Off-ball S button switches player cleanly without triggering a pass or standing tackle
  const switchState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  switchState.ball.ownerId = 'AWAY_8';
  switchState.ball.pos = { x: 8, y: BALL_RADIUS, z: 4 };
  switchState.controlledPlayerId = 'HOME_2';
  const prevControlledId = switchState.controlledPlayerId;
  stepMatchEngine(
    switchState,
    makeIdleInput({ moveX: 0, moveZ: 0, switchJustPressed: true }),
    0.03
  );
  assert.notEqual(
    switchState.controlledPlayerId,
    prevControlledId,
    'Off-ball switch must select closer/goal-side defender'
  );
  const newCtrl = switchState.players.find((p) => p.id === switchState.controlledPlayerId)!;
  assert.notEqual(newCtrl.animAction, PlayerAnimAction.LIGHT_TACKLE);

  // 4. E button through-ball scales travel distance strongly with charged power
  const eShort = createInitialMatchState(DifficultyLevel.AMATEUR);
  const pShort = eShort.players.find((p) => p.id === eShort.controlledPlayerId)!;
  pShort.pos = { x: -15, y: 0, z: 0 };
  eShort.ball.pos = { x: -14.6, y: BALL_RADIUS, z: 0 };
  performBallAction(eShort, pShort, ActionType.THROUGH_BALL, 1, 0, 0.22);
  const shortThroughSpd = Math.hypot(eShort.ball.vel.x, eShort.ball.vel.z);

  const eLong = createInitialMatchState(DifficultyLevel.AMATEUR);
  const pLong = eLong.players.find((p) => p.id === eLong.controlledPlayerId)!;
  pLong.pos = { x: -15, y: 0, z: 0 };
  eLong.ball.pos = { x: -14.6, y: BALL_RADIUS, z: 0 };
  performBallAction(eLong, pLong, ActionType.THROUGH_BALL, 1, 0, 0.98);
  const longThroughSpd = Math.hypot(eLong.ball.vel.x, eLong.ball.vel.z);
  assert.ok(
    longThroughSpd > shortThroughSpd + 6.5,
    `Full-power E through-ball (${longThroughSpd.toFixed(2)} m/s) must travel substantially farther than light tap (${shortThroughSpd.toFixed(2)} m/s)`
  );

  // 5. Physical 3D forehead contact guard: ball 2.4m away in air must NOT trigger telekinetic air-gap header
  const airGapState = createInitialMatchState(DifficultyLevel.AMATEUR);
  const airGapSt = airGapState.players.find((p) => p.id === airGapState.controlledPlayerId)!;
  airGapSt.pos = { x: 34, y: 0, z: 0 };
  airGapState.ball.ownerId = null;
  airGapState.ball.pos = { x: 36.4, y: 1.9, z: 0 }; // 2.4m horizontal air gap!
  airGapState.ball.vel = { x: -1, y: -0.5, z: 0 };
  stepMatchEngine(
    airGapState,
    makeIdleInput({ moveX: 1, shootJustReleased: true, shootCharge: 0.8 }),
    0.03
  );
  assert.notEqual(
    airGapSt.animAction,
    PlayerAnimAction.HEADER,
    'Player 2.4m from airborne ball must not fire a telekinetic air-gap header'
  );

  // 6. 20 GK Save Variants (0..19) across low/mid/high/central/1v1 zones & distance-scaled shot miss scatter
  const seenVariants = new Set<number>();
  const testZones = [
    { z: 2.9, vy: -0.4, y: 0.35, vx: 26, dist: 18 },
    { z: -0.8, vy: -0.2, y: 0.3, vx: 24, dist: 9 },
    { z: 2.6, vy: 0.6, y: 1.15, vx: 25, dist: 16 },
    { z: 1.1, vy: 0.4, y: 1.05, vx: 17, dist: 15 },
    { z: 2.9, vy: 1.8, y: 1.95, vx: 27, dist: 20 },
    { z: 0.9, vy: 2.1, y: 2.22, vx: 23, dist: 16 },
    { z: 0.05, vy: 1.6, y: 1.85, vx: 24, dist: 15 },
    { z: 0.05, vy: -0.3, y: 0.32, vx: 22, dist: 8 },
  ];
  for (let k = 0; k < testZones.length; k++) {
    const zCfg = testZones[k];
    const gs = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
    const gk = gs.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.GK)!;
    const st = gs.players.find((p) => p.id === 'HOME_9')!;
    st.pos = { x: PITCH_HALF_L - zCfg.dist, y: 0, z: 0 };
    gk.pos = { x: PITCH_HALF_L - 1.5, y: 0, z: 0 };
    gs.ball.ownerId = null;
    gs.ball.lastTouchPlayerId = st.id;
    gs.ball.lastTouchTeam = TeamSide.HOME;
    gs.ball.pos = { x: PITCH_HALF_L - zCfg.dist, y: zCfg.y, z: 0 };
    const tEst = (zCfg.dist - 1.5) / zCfg.vx;
    gs.ball.vel = {
      x: zCfg.vx,
      y: zCfg.vy + 0.5 * GRAVITY * tEst,
      z: zCfg.z / Math.max(0.15, tEst),
    };
    stepMatchEngine(gs, makeIdleInput(), 0.03);
    if (gk.diveTimer > 0) {
      assert.ok(gk.gkSaveVariant >= 0 && gk.gkSaveVariant <= 19);
      seenVariants.add(gk.gkSaveVariant);
    }
  }
  assert.ok(
    seenVariants.size >= 4,
    `Expected diverse GK save animation variants across shot zones, saw ${Array.from(seenVariants).join(',')}`
  );
});

test('Close foot-touching dribble orientation vs intentional open-space sprint knock-on & directional chest control', () => {
  // 1. Congested / turning dribble keeps ball physically close to the boot and aligned on movement vector (no sideways drift!)
  const closeState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const carrier = closeState.players.find((p) => p.id === 'HOME_10')!;
  const nearDef = closeState.players.find((p) => p.id === 'AWAY_6')!;
  closeState.controlledPlayerId = carrier.id;
  carrier.pos = { x: 0, y: 0, z: 0 };
  carrier.vel = { x: 4.2, y: 0, z: 0 };
  carrier.facing = 0;
  carrier.pelvisYaw = 0;
  // Place defender 5.2m ahead so openSpaceAhead < 8.2m (must stay in tight foot-touching close control!)
  nearDef.pos = { x: 5.2, y: 0, z: 0.4 };
  nearDef.vel = { x: 0, y: 0, z: 0 };
  closeState.ball.ownerId = carrier.id;
  closeState.ball.pos = { x: 0.42, y: BALL_RADIUS, z: 0 };

  // Execute a sharp 90-degree cut toward +Z while dribbling
  for (let i = 0; i < 18; i++) {
    stepMatchEngine(closeState, makeIdleInput({ moveX: 0, moveZ: 1, sprintHeld: false }), 1 / 60);
  }
  assert.equal(closeState.ball.ownerId, carrier.id, 'Carrier must retain possession through sharp 90-deg cut');
  const distClose = Math.hypot(
    closeState.ball.pos.x - carrier.pos.x,
    closeState.ball.pos.z - carrier.pos.z
  );
  assert.ok(
    distClose <= 0.72 * PLAYER_WIDTH_SCALE,
    `Close-control turning dribble must stay touching/close to feet (<= ${(0.72 * PLAYER_WIDTH_SCALE).toFixed(2)}m), got ${distClose.toFixed(3)}m`
  );
  const carrierSpdTurn = Math.hypot(carrier.vel.x, carrier.vel.z) || 1;
  const moveUx = carrier.vel.x / carrierSpdTurn;
  const moveUz = carrier.vel.z / carrierSpdTurn;
  const latDrift = Math.abs(
    (closeState.ball.pos.x - carrier.pos.x) * -moveUz +
      (closeState.ball.pos.z - carrier.pos.z) * moveUx
  );
  assert.ok(
    latDrift <= 0.24 * PLAYER_WIDTH_SCALE,
    `Dribbling ball must stay oriented along movement axis without sideways drift, got latDrift=${latDrift.toFixed(3)}m`
  );
  assert.ok(
    carrier.vel.z > 1.92,
    `90-deg cut must redirect velocity briskly without slow-motion grass sticking, got vz=${carrier.vel.z.toFixed(2)} m/s`
  );

  // 2. Deliberate straight-line sprint into >= 12m clear open grass pushes a longer knock-on touch
  const openState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const sprinter = openState.players.find((p) => p.id === 'HOME_7')!;
  openState.controlledPlayerId = sprinter.id;
  for (const pl of openState.players) {
    if (pl.id !== sprinter.id) pl.pos = { x: -35, y: 0, z: pl.team === TeamSide.HOME ? -25 : 25 };
  }
  sprinter.pos = { x: -5, y: 0, z: 18 };
  sprinter.vel = { x: 6.2, y: 0, z: 0 };
  sprinter.facing = 0;
  sprinter.pelvisYaw = 0;
  openState.ball.ownerId = sprinter.id;
  openState.ball.pos = { x: -4.5, y: BALL_RADIUS, z: 18 };

  let maxOpenKnockDist = 0;
  for (let i = 0; i < 36; i++) {
    stepMatchEngine(openState, makeIdleInput({ moveX: 1, moveZ: 0, sprintHeld: true }), 1 / 60);
    const d = Math.hypot(openState.ball.pos.x - sprinter.pos.x, openState.ball.pos.z - sprinter.pos.z);
    if (d > maxOpenKnockDist) maxOpenKnockDist = d;
  }
  assert.ok(
    maxOpenKnockDist > 1.05,
    `Open-space straight sprint must push longer knock-on touch (>1.05m), got ${maxOpenKnockDist.toFixed(2)}m`
  );

  // 3. Directional Chest Control: incoming chest-height aerial ball (y ~ 1.65m) cushions cleanly onto chest & preserves forward stride
  const chestState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const receiver = chestState.players.find((p) => p.id === 'HOME_9')!;
  chestState.controlledPlayerId = receiver.id;
  for (const pl of chestState.players) {
    if (pl.id !== receiver.id) pl.pos = { x: -35, y: 0, z: -25 };
  }
  receiver.pos = { x: 12, y: 0, z: 0 };
  receiver.vel = { x: 4.0, y: 0, z: 0 };
  receiver.facing = 0;
  receiver.pelvisYaw = 0;
  chestState.ball.ownerId = null;
  chestState.ball.lastTouchTeam = TeamSide.HOME;
  chestState.ball.lastTouchPlayerId = 'HOME_8';
  chestState.ball.targetReceiverId = receiver.id;
  chestState.ball.pos = { x: 12.22, y: 1.04 * PLAYER_HEIGHT_SCALE, z: 0 };
  chestState.ball.vel = { x: -9.5, y: -1.4, z: 0 };

  stepMatchEngine(chestState, makeIdleInput({ moveX: 1, moveZ: 0, sprintHeld: true }), 1 / 60);
  assert.equal(chestState.ball.ownerId, null, 'Chest cushion drops freely without sticking to receiver mid-air');
  assert.equal(chestState.ball.targetReceiverId, receiver.id, 'Receiver must trap chest-height pass cleanly');
  assert.equal(chestState.ball.lastTouchPlayerId, receiver.id, 'Receiver must register chest contact');
  assert.ok(
    receiver.vel.x >= 2.0 && receiver.vel.x < 3.7,
    `Directional chest control must carry forward while applying realistic momentary control effort slowdown, got vx=${receiver.vel.x.toFixed(2)} m/s`
  );
});

test('Anti-spin critically-damped turns, monotonic action/control effort, realistic aerial jump-control, and loose-ball-behind awareness', () => {
  // 1. Critically-damped 180-deg turn never overshoots or spins crazily
  const spinState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const runner = spinState.players.find((p) => p.id === 'HOME_8')!;
  runner.pos = { x: 0, y: 0, z: 0 };
  runner.pelvisYaw = 0;
  runner.facing = 0;
  runner.pelvisYawVel = 0;
  let maxAbsYawVel = 0;
  let yawSignFlips = 0;
  let prevVelSign = 0;
  for (let i = 0; i < 45; i++) {
    stepForceDrivenPlayerLocomotion(runner, -1, 0.05, runner.topSpeedMps, Math.PI - 0.05, 1 / 60);
    maxAbsYawVel = Math.max(maxAbsYawVel, Math.abs(runner.pelvisYawVel));
    const curSign = Math.abs(runner.pelvisYawVel) > 0.25 ? Math.sign(runner.pelvisYawVel) : 0;
    if (prevVelSign !== 0 && curSign !== 0 && curSign !== prevVelSign) {
      yawSignFlips++;
    }
    if (curSign !== 0) prevVelSign = curSign;
  }
  assert.ok(maxAbsYawVel <= 14.0, `Pelvis yaw velocity must remain smoothly bounded (<= 14 rad/s), got ${maxAbsYawVel.toFixed(2)}`);
  assert.equal(yawSignFlips, 0, 'Critically-damped turn must not oscillate/overshoot back and forth');

  // 2. Monotonic action effort: harder shot creates longer recovery & slower momentary max speed than light pass
  const sLight = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const pLight = sLight.players.find((p) => p.id === 'HOME_9')!;
  pLight.pos = { x: 20, y: 0, z: 0 };
  pLight.vel = { x: 4.5, y: 0, z: 0 };
  sLight.ball.ownerId = pLight.id;
  sLight.ball.pos = { x: 20.4, y: BALL_RADIUS, z: 0 };
  const baseSprintMax = getEffectiveMaxSpeed(pLight, false);
  performBallAction(sLight, pLight, ActionType.LOW_PASS, 1, 0, 0.22);
  const lightPlant = pLight.plantTimer;
  const lightEffSpeed = getEffectiveMaxSpeed(pLight, false);

  const sHard = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const pHard = sHard.players.find((p) => p.id === 'HOME_9')!;
  pHard.pos = { x: 20, y: 0, z: 0 };
  pHard.vel = { x: 4.5, y: 0, z: 0 };
  sHard.ball.ownerId = pHard.id;
  sHard.ball.pos = { x: 20.4, y: BALL_RADIUS, z: 0 };
  performBallAction(sHard, pHard, ActionType.SHOOT, 1, 0, 0.96);
  const hardPlant = pHard.plantTimer;
  const hardEffSpeed = getEffectiveMaxSpeed(pHard, false);

  assert.ok(hardPlant > lightPlant + 0.1, `Hard shot effort (${hardPlant.toFixed(2)}s) must exceed light pass (${lightPlant.toFixed(2)}s)`);
  assert.ok(hardEffSpeed < lightEffSpeed && lightEffSpeed < baseSprintMax, `Action effort must momentarily slow player proportionally (hard=${hardEffSpeed.toFixed(2)} < light=${lightEffSpeed.toFixed(2)} < base=${baseSprintMax.toFixed(2)})`);

  // 3. Higher & faster incoming ball requires more control effort than slow low ground ball
  const sLowSlow = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const rLowSlow = sLowSlow.players.find((p) => p.id === 'HOME_8')!;
  for (const pl of sLowSlow.players) {
    if (pl.id !== rLowSlow.id) pl.pos = { x: -45, y: 0, z: -30 };
  }
  rLowSlow.pos = { x: 0, y: 0, z: 0 };
  rLowSlow.vel = { x: 2.5, y: 0, z: 0 };
  sLowSlow.controlledPlayerId = rLowSlow.id;
  sLowSlow.ball.ownerId = null;
  sLowSlow.ball.pos = { x: 0.2, y: BALL_RADIUS, z: 0 };
  sLowSlow.ball.vel = { x: -4.0, y: 0, z: 0 };
  stepMatchEngine(sLowSlow, makeIdleInput({ moveX: 1 }), 1 / 60);

  const sHighFast = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const rHighFast = sHighFast.players.find((p) => p.id === 'HOME_8')!;
  for (const pl of sHighFast.players) {
    if (pl.id !== rHighFast.id) pl.pos = { x: -45, y: 0, z: -30 };
  }
  rHighFast.pos = { x: 0, y: 0.35, z: 0 };
  rHighFast.vel = { x: 2.5, y: 0, z: 0 };
  sHighFast.controlledPlayerId = rHighFast.id;
  sHighFast.ball.ownerId = null;
  sHighFast.ball.pos = { x: 0.2, y: 1.15 * PLAYER_HEIGHT_SCALE + 0.35, z: 0 };
  sHighFast.ball.vel = { x: -15.5, y: -1.2, z: 0 };
  stepMatchEngine(sHighFast, makeIdleInput({ moveX: 1 }), 1 / 60);

  assert.equal(sHighFast.ball.ownerId, null, 'Jumping aerial control releases freely without sticking in mid-air');
  assert.equal(sHighFast.ball.lastTouchPlayerId, rHighFast.id, 'Jumping outfield player must be able to jump-control elevated ball');
  assert.ok(
    rHighFast.plantTimer > rLowSlow.plantTimer + 0.08,
    `High/fast airborne ball control effort (${rHighFast.plantTimer.toFixed(2)}s) must exceed low/slow ground ball (${rLowSlow.plantTimer.toFixed(2)}s)`
  );

  // 4. Outfield AI player jumps realistically to meet mid-high aerial ball
  const jumpState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const jumper = jumpState.players.find((p) => p.id === 'AWAY_9')!;
  for (const pl of jumpState.players) {
    if (pl.id !== jumper.id && pl.role !== PlayerRole.GK) pl.pos = { x: -42, y: 0, z: 28 };
  }
  jumper.pos = { x: 10, y: 0, z: 0 };
  jumper.vel = { x: 0, y: 0, z: 0 };
  jumpState.ball.ownerId = null;
  jumpState.ball.pos = { x: 10.35, y: 2.02 * PLAYER_HEIGHT_SCALE, z: 0 };
  jumpState.ball.vel = { x: -0.6, y: 0.8, z: 0 };
  stepMatchEngine(jumpState, makeIdleInput(), 0.04);
  assert.ok(jumper.jumpVelY > 2.2 || jumper.pos.y > 0.05, `AI player must jump realistically for elevated aerial ball, jumpVelY=${jumper.jumpVelY.toFixed(2)}`);

  // 5. Loose-ball-behind guard: outfield player turns back toward unclaimed loose ball behind them instead of running away
  const behindState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const chaser = behindState.players.find((p) => p.id === 'AWAY_8')!;
  for (const pl of behindState.players) {
    if (pl.id !== chaser.id && pl.role !== PlayerRole.GK) pl.pos = { x: -42, y: 0, z: pl.team === TeamSide.HOME ? -30 : 30 };
  }
  chaser.pos = { x: 6.0, y: 0, z: 0 };
  chaser.facing = 0; // facing +X, away from ball
  chaser.pelvisYaw = 0;
  chaser.vel = { x: 2.2, y: 0, z: 0 };
  behindState.ball.ownerId = null;
  behindState.ball.targetReceiverId = null;
  behindState.ball.pos = { x: 2.4, y: BALL_RADIUS, z: 0.2 }; // 3.6m directly behind chaser!
  behindState.ball.vel = { x: -0.5, y: 0, z: 0 };
  const initialDist = Math.hypot(chaser.pos.x - behindState.ball.pos.x, chaser.pos.z - behindState.ball.pos.z);
  for (let i = 0; i < 18; i++) {
    stepMatchEngine(behindState, makeIdleInput(), 0.04);
  }
  const finalDist = Math.hypot(chaser.pos.x - behindState.ball.pos.x, chaser.pos.z - behindState.ball.pos.z);
  assert.ok(
    behindState.ball.ownerId === chaser.id ||
      behindState.ball.lastTouchPlayerId === chaser.id ||
      finalDist < initialDist - 0.6,
    `Player must turn and claim loose ball behind them instead of running away (init=${initialDist.toFixed(2)}m, final=${finalDist.toFixed(2)}m, owner=${behindState.ball.ownerId}, lastTouch=${behindState.ball.lastTouchPlayerId})`
  );
});

test('Deep verification (Tasks 1, 2, 6, 9, 10, 11): first-time momentum kick, close-range scoring calibration, smaller ball pass-through & anti-tic-tac, offside/push-up & anti-clumping', () => {
  // 1. Task 10: calibrated ball passes cleanly through a realistic gap between two defenders without tic-tac bounce
  assert.equal(BALL_RADIUS, 0.11);
  const gapState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  for (const p of gapState.players) {
    if (p.role !== PlayerRole.GK) p.pos = { x: -45, y: 0, z: 30 };
  }
  const defA = gapState.players.find((p) => p.id === 'AWAY_4')!;
  const defB = gapState.players.find((p) => p.id === 'AWAY_5')!;
  defA.pos = { x: 10, y: 0, z: -1.35 };
  defB.pos = { x: 10, y: 0, z: 1.35 };
  defA.vel = { x: 0, y: 0, z: 0 };
  defB.vel = { x: 0, y: 0, z: 0 };
  const targetRecv = gapState.players.find((p) => p.id === 'HOME_9')!;
  targetRecv.pos = { x: 18, y: 0, z: 0 };
  gapState.ball.ownerId = null;
  gapState.ball.lastTouchTeam = TeamSide.HOME;
  gapState.ball.targetReceiverId = targetRecv.id;
  gapState.ball.pos = { x: 4, y: BALL_RADIUS, z: 0 };
  gapState.ball.vel = { x: 17.5, y: 0, z: 0 };
  let maxBallX = gapState.ball.pos.x;
  for (let i = 0; i < 36; i++) {
    stepMatchEngine(gapState, makeIdleInput(), 1 / 60);
    if (gapState.ball.pos.x > maxBallX) maxBallX = gapState.ball.pos.x;
  }
  assert.ok(
    maxBallX > 7.5,
    `Smaller ball should thread cleanly through realistic 2.7m defender gap, reached max x=${maxBallX.toFixed(2)}`
  );

  // 2. Task 1: First-time user shot without controlling + approach momentum makes strike noticeably stronger
  const sStand = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const sRun = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  for (const st of [sStand, sRun]) {
    for (const p of st.players) {
      if (p.role !== PlayerRole.GK) p.pos = { x: -42, y: 0, z: 28 };
    }
  }
  const pStand = sStand.players.find((p) => p.id === 'HOME_9')!;
  const pRun = sRun.players.find((p) => p.id === 'HOME_9')!;
  pStand.pos = { x: 35, y: 0, z: 0 };
  pStand.vel = { x: 0.1, y: 0, z: 0 };
  pStand.facing = 0;
  pStand.pelvisYaw = 0;
  sStand.controlledPlayerId = pStand.id;
  sStand.ball.ownerId = null;
  sStand.ball.pos = { x: 35.85, y: BALL_RADIUS + 0.12, z: 0 };
  sStand.ball.vel = { x: -0.5, y: 0, z: 0 };

  pRun.pos = { x: 35, y: 0, z: 0 };
  pRun.vel = { x: 6.4, y: 0, z: 0 };
  pRun.facing = 0;
  pRun.pelvisYaw = 0;
  sRun.controlledPlayerId = pRun.id;
  sRun.ball.ownerId = null;
  sRun.ball.pos = { x: 35.85, y: BALL_RADIUS + 0.12, z: 0 };
  sRun.ball.vel = { x: -7.5, y: 0, z: 0 };

  stepMatchEngine(
    sStand,
    makeIdleInput({ moveX: 1, shootJustReleased: true, shootCharge: 0.72 }),
    1 / 60
  );
  stepMatchEngine(
    sRun,
    makeIdleInput({ moveX: 1, shootJustReleased: true, shootCharge: 0.72 }),
    1 / 60
  );
  const vStand = Math.hypot(sStand.ball.vel.x, sStand.ball.vel.y, sStand.ball.vel.z);
  const vRun = Math.hypot(sRun.ball.vel.x, sRun.ball.vel.y, sRun.ball.vel.z);
  assert.equal(sStand.ball.ownerId, null, 'Standing first-time shot must strike immediately without controlling first');
  assert.equal(sRun.ball.ownerId, null, 'Running first-time strike must fire immediately without controlling first');
  assert.ok(
    vRun > vStand + 2.0,
    `Running into oncoming ball must strike harder than standing strike (run=${vRun.toFixed(2)} m/s vs stand=${vStand.toFixed(2)} m/s)`
  );

  // 3. Task 2: Close-range finishing is significantly more lethal than long-range shooting even vs elite GK
  let closeGoals = 0;
  let farGoals = 0;
  const trials = 16;
  for (let t = 0; t < trials; t++) {
    const sc = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
    const sf = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
    for (const st of [sc, sf]) {
      for (const p of st.players) {
        if (p.role !== PlayerRole.GK) p.pos = { x: -45, y: 0, z: 28 };
      }
      const gk = st.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.GK)!;
      gk.pos = { x: PITCH_HALF_L - 1.6, y: 0, z: 0 };
      gk.vel = { x: 0, y: 0, z: 0 };
    }
    const cStr = sc.players.find((p) => p.id === 'HOME_9')!;
    cStr.pos = { x: PITCH_HALF_L - 8.2, y: 0, z: (t % 2 === 0 ? 1 : -1) * 2.2 };
    cStr.facing = 0;
    cStr.pelvisYaw = 0;
    sc.ball.ownerId = cStr.id;
    sc.ball.pos = { x: cStr.pos.x + 0.35, y: BALL_RADIUS, z: cStr.pos.z };
    sc.controlledPlayerId = cStr.id;
    performBallAction(sc, cStr, ActionType.SHOOT, 1, t % 2 === 0 ? -0.35 : 0.35, 0.72);

    const fStr = sf.players.find((p) => p.id === 'HOME_9')!;
    fStr.pos = { x: PITCH_HALF_L - 28.5, y: 0, z: (t % 2 === 0 ? 1 : -1) * 3.0 };
    fStr.facing = 0;
    fStr.pelvisYaw = 0;
    sf.ball.ownerId = fStr.id;
    sf.ball.pos = { x: fStr.pos.x + 0.35, y: BALL_RADIUS, z: fStr.pos.z };
    sf.controlledPlayerId = fStr.id;
    performBallAction(sf, fStr, ActionType.SHOOT, 1, t % 2 === 0 ? -0.18 : 0.18, 0.78);

    for (let i = 0; i < 95; i++) {
      stepMatchEngine(sc, makeIdleInput(), 1 / 40);
      stepMatchEngine(sf, makeIdleInput(), 1 / 40);
    }
    if (sc.stats.homeScore > 0) closeGoals++;
    if (sf.stats.homeScore > 0) farGoals++;
  }
  assert.ok(
    closeGoals > farGoals && closeGoals >= Math.floor(trials * 0.45),
    `Close-range finishing (${closeGoals}/${trials}) must clearly outperform 28.5m long shots (${farGoals}/${trials}) even on World Class`
  );

  // 4. Tasks 7 & 11: 35-second full 11v11 AI match simulation — verify anti-box-packing, anti-clumping, zero NaN
  const sim = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  sim.aiAutoPlayActive = true;
  let maxDefendersInGkBox = 0;
  let denseBoxFrames = 0;
  let severeBallClumpFrames = 0;
  const totalSteps = 1050; // 35s at 30Hz
  for (let i = 0; i < totalSteps; i++) {
    stepMatchEngine(sim, makeIdleInput(), 1 / 30);
    assert.ok(
      Number.isFinite(sim.ball.pos.x) && Number.isFinite(sim.ball.pos.y) && Number.isFinite(sim.ball.pos.z),
      `Ball position became non-finite at step ${i}`
    );
    if (sim.phase === MatchPhase.LIVE) {
      let homeBoxCount = 0;
      let awayBoxCount = 0;
      let homeDefNearOwnGk = 0;
      let awayDefNearOwnGk = 0;
      let nonOwnerNearBall = 0;
      for (const p of sim.players) {
        if (p.role !== PlayerRole.GK) {
          if (p.pos.x < -PITCH_HALF_L + PENALTY_BOX_DEPTH && Math.abs(p.pos.z) < 16) homeBoxCount++;
          if (p.pos.x > PITCH_HALF_L - PENALTY_BOX_DEPTH && Math.abs(p.pos.z) < 16) awayBoxCount++;
          if (p.team === TeamSide.HOME && p.pos.x < -PITCH_HALF_L + 9.5 && Math.abs(p.pos.z) < 12) {
            homeDefNearOwnGk++;
          }
          if (p.team === TeamSide.AWAY && p.pos.x > PITCH_HALF_L - 9.5 && Math.abs(p.pos.z) < 12) {
            awayDefNearOwnGk++;
          }
        }
        if (p.id !== sim.ball.ownerId) {
          const db = Math.hypot(p.pos.x - sim.ball.pos.x, p.pos.z - sim.ball.pos.z);
          if (db < 2.2) nonOwnerNearBall++;
        }
      }
      maxDefendersInGkBox = Math.max(maxDefendersInGkBox, homeDefNearOwnGk, awayDefNearOwnGk);
      if (homeBoxCount >= 9 || awayBoxCount >= 9) denseBoxFrames++;
      if (nonOwnerNearBall >= 4) severeBallClumpFrames++;
    }
  }
  assert.ok(
    denseBoxFrames < totalSteps * 0.08,
    `Box should not be packed with 9+ outfield players roaming inside penalty area (denseBoxFrames=${denseBoxFrames}/${totalSteps})`
  );
  assert.ok(
    maxDefendersInGkBox <= 5,
    `Defense must push out of goalkeeper 9.5m zone (maxDefendersInGkBox=${maxDefendersInGkBox})`
  );
  assert.ok(
    severeBallClumpFrames < totalSteps * 0.08,
    `Anti-clumping must prevent 4+ non-carriers bunching within 2.2m of ball (severeBallClumpFrames=${severeBallClumpFrames}/${totalSteps})`
  );
});

test('Strict 10-Task Deep Verification: loose-ball fighting, close-ball decisiveness, anticipatory runs, dynamic wingers, unpressured hold/pull-back, header cap, point-blank GK realism, arm shielding duels, taller leg IK & skill-based GK rush', () => {
  // 1. Task 1: Loose-ball fighting — players turn toward a loose ball behind/beside them and fight for it (never run away in ball's travel direction)
  const looseState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  looseState.aiAutoPlayActive = true;
  const hMid = looseState.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 8)!;
  const aMid = looseState.players.find((p) => p.team === TeamSide.AWAY && p.shirtNumber === 8)!;
  for (const p of looseState.players) {
    if (p.id !== hMid.id && p.id !== aMid.id && p.role !== PlayerRole.GK) {
      p.pos.x = p.team === TeamSide.HOME ? -42 : 42;
      p.pos.z = (p.index - 5) * 4.5;
    }
  }
  // Place loose ball rolling behind/laterally from both players while they initially face +X
  hMid.pos = { x: 4.0, y: 0, z: -2.0 };
  hMid.pelvisYaw = 0;
  hMid.facing = 0;
  aMid.pos = { x: 4.5, y: 0, z: 2.5 };
  aMid.pelvisYaw = Math.PI;
  aMid.facing = Math.PI;
  looseState.ball.ownerId = null;
  looseState.ball.targetReceiverId = null;
  looseState.ball.pos = { x: 0.0, y: BALL_RADIUS, z: 0.0 };
  looseState.ball.vel = { x: -3.2, y: 0, z: 0.4 };
  const startDistH = Math.hypot(hMid.pos.x - looseState.ball.pos.x, hMid.pos.z - looseState.ball.pos.z);
  let minDistH = startDistH;
  for (let i = 0; i < 90; i++) {
    stepMatchEngine(looseState, makeIdleInput({ aiAutoPlay: true }), 1 / 60);
    const d = Math.hypot(hMid.pos.x - looseState.ball.pos.x, hMid.pos.z - looseState.ball.pos.z);
    if (d < minDistH) minDistH = d;
    if (looseState.ball.ownerId !== null) break;
  }
  assert.ok(
    minDistH < 2.2 && hMid.pos.x < 2.0,
    `Player must turn sharply and chase down loose ball behind them (start=${startDistH.toFixed(2)}m, min=${minDistH.toFixed(2)}m, hMidX=${hMid.pos.x.toFixed(2)})`
  );

  // 1B. Task 6B: Close-ball opponent guard — nearby defender (<3.8m) immediately engages opponent carrier instead of idling
  const closeState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  closeState.aiAutoPlayActive = true;
  const oppCarrier = closeState.players.find((p) => p.team === TeamSide.AWAY && p.shirtNumber === 10)!;
  const nearDef = closeState.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 6)!;
  for (const p of closeState.players) {
    if (p.id !== oppCarrier.id && p.id !== nearDef.id && p.role !== PlayerRole.GK) {
      p.pos.x = p.team === TeamSide.HOME ? -36 : 36;
      p.pos.z = (p.index - 5) * 4.5;
    }
  }
  oppCarrier.pos = { x: 0.0, y: 0, z: 0.0 };
  oppCarrier.vel = { x: -1.5, y: 0, z: 0.0 };
  nearDef.pos = { x: -2.8, y: 0, z: 1.4 };
  nearDef.vel = { x: 0, y: 0, z: 0 };
  closeState.ball.ownerId = oppCarrier.id;
  closeState.ball.pos = { x: -0.35, y: BALL_RADIUS, z: 0.0 };
  const closeStartDist = Math.hypot(nearDef.pos.x - oppCarrier.pos.x, nearDef.pos.z - oppCarrier.pos.z);
  let engagedPressFrames = 0;
  let maxClosingDot = -1;
  let forcedReleaseOrClosed = false;
  for (let i = 0; i < 40; i++) {
    stepMatchEngine(closeState, makeIdleInput({ aiAutoPlay: true }), 1 / 60);
    if (nearDef.tacticalIntent === TacticalIntent.PRESS_BALL) engagedPressFrames++;
    const toDx = oppCarrier.pos.x - nearDef.pos.x;
    const toDz = oppCarrier.pos.z - nearDef.pos.z;
    const toLen = Math.hypot(toDx, toDz) || 1;
    const vLen = Math.hypot(nearDef.vel.x, nearDef.vel.z);
    if (vLen > 0.5) {
      const dot = (nearDef.vel.x * toDx + nearDef.vel.z * toDz) / (vLen * toLen);
      if (dot > maxClosingDot) maxClosingDot = dot;
    }
    if (toLen < closeStartDist - 0.7 || closeState.ball.ownerId !== oppCarrier.id) {
      forcedReleaseOrClosed = true;
    }
  }
  assert.ok(
    engagedPressFrames >= 2 && maxClosingDot > 0.6 && forcedReleaseOrClosed,
    `Nearby defender within 3.8m must decisively press opponent carrier (pressFrames=${engagedPressFrames}, closingDot=${maxClosingDot.toFixed(2)}, forced=${forcedReleaseOrClosed})`
  );

  // 2. Task 2 & Task 3: Anticipatory runs (BEFORE teammate touches pass) + Dynamic Winger forward/cut-inside/check-back
  const antState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  antState.aiAutoPlayActive = true;
  const antMid = antState.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 8)!;
  const antWg = antState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG)!;
  antMid.pos = { x: 6.0, y: 0, z: 0.0 };
  antWg.pos = { x: 14.0, y: 0, z: 22.0 };
  // Push other HOME teammates back out of the pass lane and AWAY defenders clear of right half-space
  for (const p of antState.players) {
    if (p.team === TeamSide.AWAY && p.role !== PlayerRole.GK) {
      p.pos.x = 34.0;
      p.pos.z = -12.0 + (p.index % 5) * 3.0;
    } else if (p.team === TeamSide.HOME && p.id !== antMid.id && p.id !== antWg.id && p.role !== PlayerRole.GK) {
      p.pos.x = -16.0;
      p.pos.z = (p.index - 5) * 4.5;
    }
  }
  // Pass is still IN FLIGHT to antMid (ball.ownerId === null!)
  antState.ball.ownerId = null;
  antState.ball.targetReceiverId = antMid.id;
  antState.ball.lastTouchTeam = TeamSide.HOME;
  antState.ball.pos = { x: -4.0, y: BALL_RADIUS, z: 0.0 };
  antState.ball.vel = { x: 13.0, y: 0, z: 0.0 };
  const wgStartX = antWg.pos.x;
  const wgStartAbsZ = Math.abs(antWg.pos.z);
  for (let i = 0; i < 36; i++) {
    stepMatchEngine(antState, makeIdleInput({ aiAutoPlay: true }), 1 / 60);
    if (antState.ball.ownerId !== null) break;
  }
  assert.ok(
    antWg.pos.x > wgStartX + 1.2 || Math.abs(antWg.pos.z) < wgStartAbsZ - 0.8,
    `Winger must anticipate teammate receiving pass and sprint forward/cut-inside BEFORE touch (dx=${(antWg.pos.x - wgStartX).toFixed(2)}, dAbsZ=${(Math.abs(antWg.pos.z) - wgStartAbsZ).toFixed(2)})`
  );

  // 3. Task 4: Unpressured hold-up / slow pull-back dribbling when no opponent is close
  const holdState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  holdState.aiAutoPlayActive = true;
  const holdRt = getOrCreateRuntime(holdState);
  const holdMid = holdState.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 6)!;
  holdMid.pos = { x: 4.0, y: 0, z: 4.0 };
  holdMid.facing = 0;
  holdMid.pelvisYaw = 0;
  // Place all opponents > 11m away ahead blocking forward goal corridor, and teammates tightly covered
  for (const p of holdState.players) {
    if (p.team === TeamSide.AWAY && p.role !== PlayerRole.GK) {
      p.pos.x = 18.0 + (p.index % 3) * 3.0;
      p.pos.z = (p.index - 5) * 4.0;
    } else if (p.team === TeamSide.HOME && p.id !== holdMid.id && p.role !== PlayerRole.GK) {
      p.pos.x = 22.0;
      p.pos.z = (p.index - 5) * 4.0;
    }
  }
  holdState.ball.ownerId = holdMid.id;
  holdState.ball.pos = { x: holdMid.pos.x + 0.35, y: BALL_RADIUS, z: holdMid.pos.z };
  evaluateAttackingCarrierAction(holdMid, holdState, holdRt, 11.5);
  const holdSlot = holdMid.index;
  const dribbleChoice = computeCreativeCarrierSteering(holdMid, holdState, holdRt, null, 11.5);
  assert.ok(
    !dribbleChoice.inLaPausa && holdRt.laPausaTimer[holdSlot] === 0 && dribbleChoice.speedScale >= 0.72,
    `Unpressured carrier with open space must surge forward instead of stalling in laPausa (laPausa=${holdRt.laPausaTimer[holdSlot].toFixed(2)}, speedScale=${dribbleChoice.speedScale.toFixed(2)}, inLaPausa=${dribbleChoice.inLaPausa})`
  );

  // 4. Task 5: Realistic header distances (no unrealistically long headers)
  const headState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const headStr = headState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  headStr.pos = { x: 10.0, y: 0.4, z: 0.0 };
  headStr.vel = { x: 3.0, y: 0, z: 0 };
  headState.ball.ownerId = null;
  headState.ball.pos = { x: 10.2, y: 1.95, z: 0.0 };
  headState.ball.vel = { x: -8.0, y: -1.0, z: 0.0 };
  performHeaderAction(headState, headStr, 'pass', 1, 0, 0.9);
  const headPassSpd = Math.hypot(headState.ball.vel.x, headState.ball.vel.z);
  assert.ok(headPassSpd <= 11.2, `Header pass horiz speed must stay realistic (<= 11.2 m/s), got ${headPassSpd.toFixed(2)}`);

  headState.ball.pos = { x: 10.2, y: 1.95, z: 0.0 };
  headState.ball.vel = { x: -8.0, y: -1.0, z: 0.0 };
  performHeaderAction(headState, headStr, 'clear', 1, 0, 0.9);
  const headClearSpd = Math.hypot(headState.ball.vel.x, headState.ball.vel.z);
  assert.ok(headClearSpd <= 16.5, `Clearing header horiz speed must stay realistic (<= 16.5 m/s), got ${headClearSpd.toFixed(2)}`);

  headStr.pos = { x: PITCH_HALF_L - 9.0, y: 0.4, z: 0.0 };
  headState.ball.pos = { x: PITCH_HALF_L - 8.8, y: 1.95, z: 0.0 };
  headState.ball.vel = { x: 0, y: -1.0, z: -8.0 };
  performHeaderAction(headState, headStr, 'shot', 1, 0, 0.95);
  const headShotSpd = Math.hypot(headState.ball.vel.x, headState.ball.vel.z);
  assert.ok(headShotSpd <= 21.5, `Header shot horiz speed must stay realistic (<= 21.5 m/s), got ${headShotSpd.toFixed(2)}`);

  // 5. Task 6A: Point-blank angled shots right in front of goal (7.5m) must NOT be impossibly saved by GK
  let pointBlankGoals = 0;
  const pbTrials = 16;
  for (let t = 0; t < pbTrials; t++) {
    const pb = createInitialMatchState(
      DifficultyLevel.WORLD_CLASS,
      TurfSurfacePreset.DRY_GRASS,
      700 + t * 37
    );
    const pbStr = pb.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
    const pbGk = pb.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.GK)!;
    for (const p of pb.players) {
      if (p.id !== pbStr.id && p.id !== pbGk.id) {
        p.pos.x = -25.0;
        p.pos.z = (p.index - 5) * 4.5;
      }
    }
    pbGk.pos = { x: PITCH_HALF_L - 1.4, y: 0, z: 0 };
    pbStr.pos = { x: PITCH_HALF_L - 8.2, y: 0, z: t % 2 === 0 ? -1.2 : 1.2 };
    pbStr.facing = 0;
    pbStr.pelvisYaw = 0;
    pbStr.kickTimer = 0.35;
    pb.ball.ownerId = null;
    pb.ball.lastTouchTeam = TeamSide.HOME;
    pb.ball.lastTouchPlayerId = pbStr.id;
    const cornerZ = t % 2 === 0 ? GOAL_HALF_W - 0.55 : -(GOAL_HALF_W - 0.55);
    const launchX = PITCH_HALF_L - 7.1;
    const dx = PITCH_HALF_L - launchX;
    const dz = cornerZ - pbStr.pos.z;
    const d = Math.hypot(dx, dz);
    pb.ball.pos = { x: launchX, y: 0.45, z: pbStr.pos.z };
    pb.ball.vel = { x: (dx / d) * 22.5, y: 1.4, z: (dz / d) * 22.5 };
    for (let s = 0; s < 55; s++) {
      stepMatchEngine(pb, makeIdleInput(), 1 / 60);
      if (pb.stats.homeScore > 0) break;
    }
    if (pb.stats.homeScore > 0) pointBlankGoals++;
  }
  assert.ok(
    pointBlankGoals >= Math.floor(pbTrials * 0.75),
    `Point-blank 7.8m angled rockets must beat GK at least 75% of the time (got ${pointBlankGoals}/${pbTrials})`
  );

  // 6. Task 7: Arm shielding & Strength/Balance forearm push-off duel
  const armState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const strongCarrier = armState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const lightRival = armState.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.WG)!;
  strongCarrier.strength = 0.96;
  strongCarrier.skills = { ...strongCarrier.skills!, strength: 96, balance: 92 };
  strongCarrier.massKg = 88;
  strongCarrier.balance = 1.0;
  strongCarrier.pos = { x: 0, y: 0, z: 0 };
  strongCarrier.pelvisYaw = 0;
  strongCarrier.facing = 0;
  lightRival.strength = 0.60;
  lightRival.skills = { ...lightRival.skills!, strength: 60, balance: 62 };
  lightRival.massKg = 66;
  lightRival.balance = 1.0;
  lightRival.pos = { x: 0.1, y: 0, z: 1.05 };
  lightRival.vel = { x: 0, y: 0, z: 0 };
  syncPlayerSkillsRuntimeZeroGC(armState);
  armState.ball.ownerId = strongCarrier.id;
  armState.ball.pos = { x: 0.35, y: BALL_RADIUS, z: -0.22 };
  for (let i = 0; i < 12; i++) {
    updateBallCarrierShielding(strongCarrier, armState.players, 1 / 60);
  }
  assert.ok(
    strongCarrier.shieldArmSide === 1 && strongCarrier.pushOffTimer > 0 && strongCarrier.pushOffStrength > 0.35,
    `Strong carrier must extend right shielding arm and trigger push-off (armSide=${strongCarrier.shieldArmSide}, timer=${strongCarrier.pushOffTimer.toFixed(2)}, str=${strongCarrier.pushOffStrength.toFixed(2)})`
  );
  assert.ok(
    lightRival.vel.z > 0.45 && lightRival.balance < strongCarrier.balance,
    `Weaker rival must be physically pushed away along +Z and lose balance (rivalVz=${lightRival.vel.z.toFixed(2)}, rivalBal=${lightRival.balance.toFixed(2)})`
  );

  // 7. Task 8: +10% taller legs IK consistency at pelvisLocalY = 1.055
  const ikCheck = solveLegTwoBoneIKZeroGC(
    strongCarrier,
    { x: strongCarrier.pos.x, y: 0, z: strongCarrier.pos.z + 0.135 },
    false,
    true,
    0.98,
    0,
    0.135
  );
  assert.ok(
    Number.isFinite(ikCheck.hipZ) && Number.isFinite(ikCheck.kneeZ) && ikCheck.kneeZ <= -0.02 && ikCheck.kneeZ >= -1.20,
    `Lengthened leg IK must solve cleanly at pelvisY=0.98 (hipZ=${ikCheck.hipZ.toFixed(3)}, kneeZ=${ikCheck.kneeZ.toFixed(3)})`
  );

  // 8. Task 9: Skill-based GK rush-out AI (distance/time race + 1v1 smother + possible skill-based mistakes)
  const gkState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const gkRt = getOrCreateRuntime(gkState);
  const awayGk = gkState.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.GK)!;
  const homeSt = gkState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  for (const p of gkState.players) {
    if (p.id !== awayGk.id && p.id !== homeSt.id) {
      p.pos.x = -18.0;
      p.pos.z = (p.index - 5) * 4.5;
    }
  }
  awayGk.pos = { x: PITCH_HALF_L - 4.0, y: 0, z: 0 };
  homeSt.pos = { x: PITCH_HALF_L - 28.0, y: 0, z: 1.0 };
  gkState.ball.ownerId = null;
  gkState.ball.lastTouchTeam = TeamSide.HOME;
  gkState.ball.pos = { x: PITCH_HALF_L - 14.0, y: BALL_RADIUS, z: 0.5 };
  gkState.ball.vel = { x: 3.0, y: 0, z: 0 };
  const rushTarget = { x: awayGk.pos.x, y: 0, z: awayGk.pos.z };
  const didSweepRush = refineSweeperGKBisectorZeroGC(awayGk, gkState, gkRt, rushTarget);
  assert.ok(
    didSweepRush && Math.hypot(rushTarget.x - gkState.ball.pos.x, rushTarget.z - gkState.ball.pos.z) < 2.2,
    `GK must rush out to sweep loose ball when beating attacker to intercept (didSweepRush=${didSweepRush}, targetX=${rushTarget.x.toFixed(1)})`
  );

  // Skill-based variance test on a tight borderline loose-ball race: weaker GK exhibits judgment variance across windows
  awayGk.skills = { ...awayGk.skills!, anticipation: 42, spatialIq: 42 };
  syncPlayerSkillsRuntimeZeroGC(gkState);
  homeSt.pos = { x: PITCH_HALF_L - 21.5, y: 0, z: 0.5 };
  gkState.ball.pos = { x: PITCH_HALF_L - 12.8, y: BALL_RADIUS, z: 0.5 };
  gkState.ball.vel = { x: 0, y: 0, z: 0 };
  let rushYes = 0;
  let rushNo = 0;
  for (let w = 0; w < 20; w++) {
    gkState.tickCount = w * 108;
    const out = { x: awayGk.pos.x, y: 0, z: 0 };
    if (refineSweeperGKBisectorZeroGC(awayGk, gkState, gkRt, out)) rushYes++;
    else rushNo++;
  }
  assert.ok(
    rushYes > 0 && rushNo > 0,
    `Low-IQ GK on borderline rush race must exhibit realistic skill-based judgment variance (yes=${rushYes}, no=${rushNo})`
  );
});

test('9-Task Gameplay Overhaul: 20% slower tempo, zero ground-ball jumping/heading, physical slide hitbox, zero-snap sprint dribble, Goal Kick clearance, anti-clumping & rapid forward runs', () => {
  // 1. Global gameplay tempo set +15% faster (0.68425 * 1.15 = 0.7868875x)
  assert.equal(GAMEPLAY_TEMPO_SCALE, 0.7868875);

  // 2. Task 3: Players MUST NOT jump or head low/ground bouncing balls
  const lowBallState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const lowSt = lowBallState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  lowBallState.aiAutoPlayActive = true;
  lowSt.pos = { x: 10.0, y: 0, z: 0 };
  lowBallState.ball.ownerId = null;
  lowBallState.ball.pos = { x: 10.4, y: 0.95 * PLAYER_HEIGHT_SCALE, z: 0 };
  lowBallState.ball.vel = { x: -1.5, y: 0.5, z: 0 };
  for (let i = 0; i < 18; i++) {
    stepMatchEngine(lowBallState, makeIdleInput(), 1 / 60);
    assert.ok(
      lowSt.jumpVelY <= 0.01 && lowSt.animAction !== PlayerAnimAction.HEADER,
      `Player must NOT jump or head a ground/waist-high ball (jumpVelY=${lowSt.jumpVelY}, anim=${lowSt.animAction})`
    );
  }

  // 3. Task 4: Slide tackles MUST NOT steal the ball from >1.65m away without physically touching it
  const slideState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const slider = slideState.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CB)!;
  const carrier = slideState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  carrier.pos = { x: 2.0, y: 0, z: 0 };
  carrier.facing = 0;
  carrier.pelvisYaw = 0;
  slideState.ball.ownerId = carrier.id;
  slideState.ball.pos = { x: 2.35, y: BALL_RADIUS, z: 0 };
  slider.pos = { x: 0.35, y: 0, z: 0 }; // 2.0m away from ball center — cleat reach ~0.95m cannot touch ball!
  slider.vel = { x: 4.0, y: 0, z: 0 };
  performSlideTackle(slideState, slider, 1, 0);
  evaluateActiveSlideSweep(slideState, slider);
  assert.equal(
    slideState.ball.ownerId,
    carrier.id,
    'Slide tackle 2.0m away from the ball must NOT steal the ball without physical boot contact'
  );

  // 4. Task 5: Sprint-rush dribbling MUST NEVER snap/teleport the ball backward to the feet when turning or entering traffic
  const dribState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const dribbler = dribState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG)!;
  for (const p of dribState.players) {
    if (p.id !== dribbler.id) {
      p.pos.x = -35.0;
      p.pos.z = (p.index - 5) * 4.5;
    }
  }
  dribbler.pos = { x: 0, y: 0, z: 0 };
  dribbler.vel = { x: 7.4, y: 0, z: 0 };
  dribbler.facing = 0;
  dribbler.pelvisYaw = 0;
  dribbler.isSprinting = true;
  dribState.ball.ownerId = dribbler.id;
  dribState.ball.pos = { x: 0.42, y: BALL_RADIUS, z: 0 };
  dribState.ball.vel = { x: 7.6, y: 0, z: 0 };
  // First sprint in open space so ball surges smoothly ahead
  for (let i = 0; i < 20; i++) {
    dribbler.pos.x += dribbler.vel.x * (1 / 60);
    dribbler.stridePhase += 0.22;
    stepDiscreteDribbleTouchZeroGC(dribState, dribbler, 1 / 60);
  }
  const surgeBallX = dribState.ball.pos.x;
  // Now suddenly drop sprint & turn sharply (previous bug teleported ball 1m backward in 1 frame!)
  dribbler.isSprinting = false;
  dribbler.turnRate = 2.6;
  dribbler.vel = { x: 5.5, y: 0, z: 0 };
  dribbler.pos.x += dribbler.vel.x * (1 / 60);
  stepDiscreteDribbleTouchZeroGC(dribState, dribbler, 1 / 60);
  const deltaBallX = dribState.ball.pos.x - surgeBallX;
  assert.ok(
    deltaBallX >= -0.05,
    `Sprint-rush dribble exit must NEVER teleport ball backward (deltaBallX=${deltaBallX.toFixed(3)}m)`
  );

  // 5. Task 6: Goal Kick clears EVERY opponent strictly outside the 24.5m penalty area while allowing kicking teammates inside
  const gkKickState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  arrangeSetPieceRestart(
    gkKickState,
    RestartType.GOAL_KICK,
    TeamSide.HOME,
    -PITCH_HALF_L + 5.5,
    3.5
  );
  const homeGoalX = -PITCH_HALF_L;
  let opponentsInHomeBox = 0;
  for (const p of gkKickState.players) {
    if (p.team === TeamSide.AWAY && p.role !== PlayerRole.GK) {
      const distFromHomeGoal = p.pos.x - homeGoalX;
      if (distFromHomeGoal < PENALTY_BOX_DEPTH && Math.abs(p.pos.z) < PENALTY_BOX_WIDTH * 0.5) {
        opponentsInHomeBox++;
      }
    }
  }
  assert.equal(
    opponentsInHomeBox,
    0,
    `IFAB Law 16 Goal Kick: ZERO opponents may remain inside the ${PENALTY_BOX_DEPTH}m penalty area`
  );

  // 6. Tasks 1, 7 & 8: Open play prevents 4-5 players packing around the ball & launches rapid forward attacker runs
  const liveState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  liveState.aiAutoPlayActive = true;
  let totalFramesSampled = 0;
  let framesWith5PlusCrowd = 0;
  let sprintRunFrames = 0;
  for (let i = 0; i < 240; i++) {
    stepMatchEngine(liveState, makeIdleInput(), 1 / 60);
    if (i >= 45 && liveState.phase === MatchPhase.LIVE) {
      totalFramesSampled++;
      let nearBallCount = 0;
      let attackersSprintingOffBall = 0;
      for (const p of liveState.players) {
        if (p.role === PlayerRole.GK) continue;
        if (Math.hypot(p.pos.x - liveState.ball.pos.x, p.pos.z - liveState.ball.pos.z) < 3.5) {
          nearBallCount++;
        }
        if (
          p.id !== liveState.ball.ownerId &&
          p.isSprinting &&
          (p.role === PlayerRole.ST || p.role === PlayerRole.WG || p.role === PlayerRole.CM)
        ) {
          attackersSprintingOffBall++;
        }
      }
      if (nearBallCount >= 5) framesWith5PlusCrowd++;
      if (attackersSprintingOffBall >= 1) sprintRunFrames++;
    }
  }
  assert.ok(
    framesWith5PlusCrowd / Math.max(1, totalFramesSampled) < 0.06,
    `Must prevent 5+ players packing within 3.5m of the ball (got ${framesWith5PlusCrowd}/${totalFramesSampled} frames)`
  );
  assert.ok(
    sprintRunFrames >= Math.floor(totalFramesSampled * 0.45),
    `Off-ball attackers/mids must frequently sprint into open space rather than standing still (got ${sprintRunFrames}/${totalFramesSampled})`
  );
});

test('3D Rigid-Body Collisions, Extended Arm-Bar Contacts & Unified Strength Factor Duels', () => {
  // 1. Unified Strength Factor curve differentiates powerhouse vs lightweight & late-match stamina fatigue
  const freshTitan = computePhysicalCombatPower(0.97, 88, 1.0, 0.92, 1.0);
  const tiredTitan = computePhysicalCombatPower(0.97, 88, 1.0, 0.92, 0.35);
  const freshLight = computePhysicalCombatPower(0.62, 67, 0.9, 0.72, 1.0);
  assert.ok(
    freshTitan > 1.15 && freshLight < 0.92 && freshTitan > freshLight * 1.32,
    `Powerhouse combat power (${freshTitan.toFixed(3)}) must clearly exceed lightweight (${freshLight.toFixed(3)})`
  );
  assert.ok(
    tiredTitan < freshTitan * 0.88,
    `Late-match fatigue must visibly reduce combat power (${tiredTitan.toFixed(3)} vs ${freshTitan.toFixed(3)})`
  );

  // 2. Shoulder-to-shoulder rigid-body barge: zero clipping, asymmetric knockback, stumble & shoulder yaw torque
  const bargeState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  for (let i = 0; i < bargeState.players.length; i++) {
    const p = bargeState.players[i];
    p.pos.x = -46 + (i % 11) * 4.0;
    p.pos.z = i < 11 ? -28 : 28;
    p.vel.x = 0;
    p.vel.z = 0;
  }
  const titan = bargeState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const light = bargeState.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.WG)!;

  titan.massKg = 88;
  titan.strength = 0.96;
  titan.balance = 1.0;
  titan.matchStamina = 1.0;
  titan.skills = hydratePlayerSkills({ strength: 95, balance: 90, giftedSkills: [] }, titan.role);
  titan.pos = { x: 0, y: 0, z: 0 };
  titan.vel = { x: 5.5, y: 0, z: 1.6 };
  titan.pelvisYaw = 0;
  titan.facing = 0;
  titan.stumbleTimer = 0;
  titan.jostleImpulse = 0;
  titan.torsoYawVel = 0;

  light.massKg = 67;
  light.strength = 0.62;
  light.balance = 0.92;
  light.matchStamina = 1.0;
  light.skills = hydratePlayerSkills({ strength: 56, balance: 70, giftedSkills: [] }, light.role);
  light.pos = { x: 0.02, y: 0, z: PLAYER_RADIUS * 1.78 }; // overlapping within PLAYER_RADIUS * 2.0 (~0.686m)
  light.vel = { x: 5.5, y: 0, z: -1.4 };
  light.pelvisYaw = 0;
  light.facing = 0;
  light.stumbleTimer = 0;
  light.jostleImpulse = 0;
  light.torsoYawVel = 0;

  bargeState.ball.pos = { x: 0.5, y: BALL_RADIUS, z: 0.2 };
  bargeState.ball.ownerId = titan.id;
  syncPlayerSkillsRuntimeZeroGC(bargeState);
  stepCollisionAndRigidBodyWorld(bargeState, 1 / 60);

  const postDist = Math.hypot(light.pos.x - titan.pos.x, light.pos.z - titan.pos.z);
  assert.ok(
    postDist >= PLAYER_RADIUS * 2.0 * 0.99,
    `Rigid-body solver must prevent body clipping after shoulder barge (postDist=${postDist.toFixed(3)}m)`
  );
  assert.ok(
    light.vel.z > 0.8 && light.vel.z > Math.abs(titan.vel.z) * 2.0,
    `Lightweight must bounce away harder on shoulder barge (light.vel.z=${light.vel.z.toFixed(2)}, titan.vel.z=${titan.vel.z.toFixed(2)})`
  );
  assert.ok(
    light.stumbleTimer > 0.15 && titan.stumbleTimer === 0,
    `Hard shoulder barge must stagger weaker athlete (light.stumble=${light.stumbleTimer.toFixed(2)}, titan.stumble=${titan.stumbleTimer.toFixed(2)})`
  );
  assert.ok(
    Math.abs(light.torsoYawVel) > 0.05,
    `Off-center shoulder contact must apply physical I_yy yaw torque (torsoYawVel=${light.torsoYawVel.toFixed(3)})`
  );

  // 3. Pose-accurate 3D ARM_GLOVE capsule & rigid-body arm-bar contact zone
  const armState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  for (let i = 0; i < armState.players.length; i++) {
    const p = armState.players[i];
    p.pos.x = -46 + (i % 11) * 4.0;
    p.pos.z = i < 11 ? -28 : 28;
    p.vel.x = 0;
    p.vel.z = 0;
  }
  const shielder = armState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const challenger = armState.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.WG)!;
  const shielderIdx = armState.players.indexOf(shielder);

  shielder.massKg = 88;
  shielder.strength = 0.95;
  shielder.balance = 1.0;
  shielder.matchStamina = 1.0;
  shielder.skills = hydratePlayerSkills({ strength: 94, balance: 88, giftedSkills: [] }, shielder.role);
  shielder.pos = { x: 0, y: 0, z: 0 };
  shielder.vel = { x: 0, y: 0, z: 0 };
  shielder.pelvisYaw = 0;
  shielder.shielding = 0.9;
  shielder.shieldRivalAngle = Math.PI / 2; // extending right arm directly along +Z
  shielder.pushOffTimer = 0.2;
  shielder.pushOffStrength = 0.85;

  challenger.massKg = 68;
  challenger.strength = 0.62;
  challenger.balance = 0.92;
  challenger.matchStamina = 1.0;
  challenger.skills = hydratePlayerSkills({ strength: 58, balance: 70, giftedSkills: [] }, challenger.role);
  challenger.pos = { x: 0.14, y: 0, z: 1.08 * (PLAYER_WIDTH_SCALE / 1.0098) }; // outside hip collision, inside extended arm-bar reach
  challenger.vel = { x: 0, y: 0, z: -0.6 };
  challenger.pelvisYaw = -Math.PI / 2;
  challenger.torsoYawVel = 0;

  armState.ball.pos = { x: 0.4, y: BALL_RADIUS, z: -0.2 };
  armState.ball.ownerId = shielder.id;
  syncPlayerSkillsRuntimeZeroGC(armState);
  stepCollisionAndRigidBodyWorld(armState, 1 / 60);

  const colRt = getOrCreateCollisionRuntime(armState);
  const armCapIdx = shielderIdx * CAPSULES_PER_PLAYER + CapsulePartType.ARM_GLOVE;
  assert.ok(
    colRt.capsules.bz[armCapIdx] > colRt.capsules.az[armCapIdx] + 0.25,
    `Extended shielding arm capsule must project along shieldRivalAngle (+Z): az=${colRt.capsules.az[armCapIdx].toFixed(2)}, bz=${colRt.capsules.bz[armCapIdx].toFixed(2)}`
  );
  assert.ok(
    challenger.vel.z > -0.52 && Math.abs(challenger.vel.z - -0.6) > Math.abs(shielder.vel.z) * 1.4,
    `3D arm-bar impulse must push weaker challenger back much more than strong shielder (chal.vz=${challenger.vel.z.toFixed(3)}, sh.vz=${shielder.vel.z.toFixed(3)})`
  );

  // 4. Strength Factor standing tackle absorption & shielding overpower
  const duelState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const bigCarrier = duelState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const smallTackler = duelState.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.WG)!;

  bigCarrier.massKg = 89;
  bigCarrier.strength = 0.96;
  bigCarrier.balance = 0.98;
  bigCarrier.matchStamina = 1.0;
  bigCarrier.skills = hydratePlayerSkills({ strength: 95, balance: 90, giftedSkills: [] }, bigCarrier.role);
  bigCarrier.pos = { x: 10, y: 0, z: 0 };
  bigCarrier.vel = { x: 3.0, y: 0, z: 0 };
  bigCarrier.facing = 0;
  bigCarrier.pelvisYaw = 0;
  bigCarrier.shielding = 0;

  smallTackler.massKg = 66;
  smallTackler.strength = 0.6;
  smallTackler.balance = 0.9;
  smallTackler.matchStamina = 1.0;
  smallTackler.skills = hydratePlayerSkills({ strength: 55, balance: 68, giftedSkills: [] }, smallTackler.role);
  smallTackler.pos = { x: 10.4, y: 0, z: 1.5 }; // outer edge of standing reach (~1.55m to ball)
  smallTackler.vel = { x: 0, y: 0, z: -1.5 };
  smallTackler.tackleCooldown = 0;
  smallTackler.slideTimer = 0;

  duelState.ball.pos = { x: 10.45, y: BALL_RADIUS, z: 0 };
  duelState.ball.ownerId = bigCarrier.id;
  duelState.ball.stealImmunityTimer = 0;
  syncPlayerSkillsRuntimeZeroGC(duelState);

  const weakPokeWon = performLightStandingTackle(duelState, smallTackler, 0, -1);
  assert.equal(
    weakPokeWon,
    false,
    '95-STR/89kg powerhouse must shrug off glancing outer-reach standing poke from 55-STR/66kg lightweight'
  );
  assert.equal(duelState.ball.ownerId, bigCarrier.id, 'Powerhouse retains possession after shrugging glancing poke');

  // Reverse: strong defender overpowers weak carrier's shielding in updateBallCarrierShielding
  const weakCarrier = duelState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG)!;
  const bigDefender = duelState.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CB)!;
  weakCarrier.massKg = 66;
  weakCarrier.strength = 0.6;
  weakCarrier.balance = 0.9;
  weakCarrier.matchStamina = 0.9;
  weakCarrier.skills = hydratePlayerSkills({ strength: 55, balance: 66, giftedSkills: [] }, weakCarrier.role);
  weakCarrier.pos = { x: 20, y: 0, z: 0 };
  weakCarrier.vel = { x: 0, y: 0, z: 0 };
  weakCarrier.shielding = 0.72;
  weakCarrier.pushOffTimer = 0;
  weakCarrier.stumbleTimer = 0;

  bigDefender.massKg = 90;
  bigDefender.strength = 0.97;
  bigDefender.balance = 1.0;
  bigDefender.matchStamina = 1.0;
  bigDefender.skills = hydratePlayerSkills({ strength: 96, balance: 90, giftedSkills: [] }, bigDefender.role);
  bigDefender.pos = { x: 20, y: 0, z: 1.05 };
  bigDefender.vel = { x: 0, y: 0, z: 0 };
  syncPlayerSkillsRuntimeZeroGC(duelState);

  updateBallCarrierShielding(weakCarrier, [weakCarrier, bigDefender], 1 / 60);
  assert.ok(
    weakCarrier.vel.z < -0.35 && weakCarrier.stumbleTimer > 0.14,
    `96-STR/90kg defender must overpower weak carrier arm-shield (weak.vz=${weakCarrier.vel.z.toFixed(2)}, stumble=${weakCarrier.stumbleTimer.toFixed(2)})`
  );
});








