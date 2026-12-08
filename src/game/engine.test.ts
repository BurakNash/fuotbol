import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BALL_RADIUS,
  DIFFICULTY_CONFIGS,
  HALF_DURATION_SECONDS,
  OFF_BALL_SPEED_MULTIPLIER,
  PITCH_HALF_L,
} from './constants';
import {
  createInitialMatchState,
  resolvePlayerCollisions,
  startSecondHalf,
  stepMatchEngine,
} from './engine';
import {
  findBestPassTarget,
  getEffectiveMaxSpeed,
  isBallProtectedByBodyShield,
} from './physics';
import {
  ActionType,
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  PlayerAnimAction,
  PlayerRole,
  TacticalIntent,
  TeamSide,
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

test('initializes full 11v11 rosters with athlete mass/strength/power ratings and 0.175m match ball', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  assert.equal(state.players.length, 22);
  assert.equal(BALL_RADIUS, 0.175, 'Ball radius scaled to realistic proportional match size');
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
  const player = state.players.find((p) => p.id === state.controlledPlayerId)!;

  // Accelerate player into open space in own half for 0.6s
  for (let i = 0; i < 15; i++) {
    stepMatchEngine(state, makeIdleInput({ moveX: -0.8, moveZ: 0.4 }), 0.04);
  }
  assert.ok(Math.hypot(player.vel.x, player.vel.z) > 2.2);

  // Release keys: turf cleat friction stops player crisply within 0.35s
  for (let i = 0; i < 10; i++) {
    stepMatchEngine(state, makeIdleInput(), 0.04);
  }
  assert.equal(player.vel.x, 0, 'Controlled player X velocity locks to exact zero');
  assert.equal(player.vel.z, 0, 'Controlled player Z velocity locks to exact zero');

  const stoppedX = player.pos.x;
  const stoppedZ = player.pos.z;
  const stoppedStride = player.stridePhase;

  // Step 25 more idle frames and confirm 0.0000m sliding and frozen stridePhase
  for (let i = 0; i < 25; i++) {
    stepMatchEngine(state, makeIdleInput(), 0.04);
  }
  assert.equal(player.pos.x, stoppedX, 'Stationary player must never slide along X');
  assert.equal(player.pos.z, stoppedZ, 'Stationary player must never slide along Z');
  assert.equal(player.stridePhase, stoppedStride, 'Feet must not cycle while standing still');
});

test('off-ball players run 20% faster than ball carriers and W sprint boosts dribbling while draining stamina', () => {
  const state = createInitialMatchState(DifficultyLevel.AMATEUR);
  const player = state.players.find((p) => p.id === state.controlledPlayerId)!;

  assert.equal(OFF_BALL_SPEED_MULTIPLIER, 1.2);
  const withBallMax = getEffectiveMaxSpeed(player, true);
  const offBallMax = getEffectiveMaxSpeed(player, false);
  assert.ok(
    Math.abs(offBallMax / withBallMax - 1.2) < 1e-6,
    `Expected off-ball speed to be +20% faster, ratio=${offBallMax / withBallMax}`
  );

  player.isSprinting = true;
  const sprintDribbleMax = getEffectiveMaxSpeed(player, true);
  assert.ok(
    sprintDribbleMax > withBallMax * 1.32,
    'W sprint must noticeably accelerate ball dribbling speed'
  );
  player.isSprinting = false;

  for (let i = 0; i < 34; i++) {
    stepMatchEngine(state, makeIdleInput({ moveX: -0.6, moveZ: 1, sprintHeld: true }), 0.05);
  }

  assert.ok(player.stamina < 80, `Expected stamina to drain below 80, got ${player.stamina}`);
  const drainedStamina = player.stamina;

  for (let i = 0; i < 20; i++) {
    stepMatchEngine(state, makeIdleInput({ moveX: 0, sprintHeld: false }), 0.05);
  }

  assert.ok(
    player.stamina > drainedStamina + 5,
    `Expected stamina to recover above ${drainedStamina + 5}, got ${player.stamina}`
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
  homeStriker.pos = { x: 34.0, y: 0, z: 0 };
  homeStriker.facing = 0;
  awayCb.pos = { x: 36.1, y: 0, z: 0.2 };
  awayCb.facing = Math.PI;
  awayCb.tackleCooldown = 0;
  awayCb.runCooldownTimer = 0;
  aiSlideState.controlledPlayerId = homeStriker.id;
  aiSlideState.ball.ownerId = homeStriker.id;
  aiSlideState.ball.pos = { x: 34.5, y: BALL_RADIUS, z: 0 };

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
  state.ball.pos = { x: -3.85, y: 1.12, z: 6.0 }; // Chest-height aerial pass!
  state.ball.vel = { x: -9.0, y: -0.8, z: 0 };

  stepMatchEngine(state, makeIdleInput(), 0.04);

  assert.equal(state.ball.ownerId, cm.id);
  assert.equal(cm.animAction, PlayerAnimAction.TRAP);
  assert.equal(cm.trapStyle, 'chest', 'Chest-height ball triggers thoracic chest cushion trap');
  assert.ok(cm.plantTimer > 0.25, 'First-touch trap anchors standing foot with body weight');
  assert.ok(Math.hypot(cm.vel.x, cm.vel.z) < 1.8, 'First-touch trap absorbs momentum instead of darting instantly');

  // Test non-controlled AI receiver entering composed scanTimer ("look around") phase
  const aiCm = state.players.find((p) => p.id === 'AWAY_8')!;
  aiCm.pos = { x: 18, y: 0, z: -8 };
  state.ball.ownerId = null;
  state.ball.stealImmunityTimer = 0;
  state.ball.pos = { x: 18.1, y: 0.62, z: -8 }; // Thigh-height pass!
  state.ball.vel = { x: -7.5, y: -0.4, z: 0 };

  stepMatchEngine(state, makeIdleInput(), 0.04);
  assert.equal(state.ball.ownerId, aiCm.id);
  assert.equal(aiCm.trapStyle, 'thigh');
  assert.ok(aiCm.scanTimer > 0.3, 'Open AI receiver pauses to look around and scan passing lanes');
});

test('Goalkeeper catches and holds incoming shots at chest height, cannot be tackled, and distributes cleanly', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const awayGk = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.GK)!;
  const homeSt = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;

  awayGk.pos = { x: PITCH_HALF_L - 2.4, y: 0, z: 0.2 };
  state.ball.ownerId = null;
  state.ball.pos = { x: PITCH_HALF_L - 3.3, y: 1.05, z: 0.2 };
  state.ball.vel = { x: 18.0, y: 0.4, z: 0 };

  stepMatchEngine(state, makeIdleInput(), 0.04);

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
  assert.equal(sawHandRaised, true, 'Open runner raises hand to call for the ball');
  assert.equal(sawDefenderTracking, true, 'Defending AI recognizes runners and tracks them goal-side');
});

test('3D jumping header and goal / 5-minute half clock transitions work cleanly', () => {
  const state = createInitialMatchState(DifficultyLevel.AMATEUR);
  const striker = state.players.find((p) => p.id === state.controlledPlayerId)!;
  striker.pos = { x: 36, y: 0, z: 0 };
  state.ball.ownerId = null;
  state.ball.pos = { x: 36.8, y: 1.85, z: 0.2 };
  state.ball.vel = { x: -2, y: -1.5, z: 0 };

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
