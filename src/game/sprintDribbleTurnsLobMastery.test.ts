import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ActionType,
  DifficultyLevel,
  MatchPhase,
  PlayerRole,
  TeamSide,
  TurfSurfacePreset,
  type InputSnapshot,
} from './types';
import {
  BALL_RADIUS,
  BALL_VISUAL_SCALE,
  FIXED_DT,
  PITCH_HALF_L,
  PITCH_HALF_W,
} from './constants';
import { createInitialMatchState, stepMatchEngine } from './engine';
import {
  getOrCreateRealismRuntime,
  getPlayerSlot,
} from './realismRuntime';
import {
  getEffectiveMaxSpeed,
  performBallAction,
  wrapAngle,
} from './physics';
import {
  stepForceDrivenPlayerLocomotion,
  stepSmoothLocomotionStageZeroGC,
} from './biomechanics';

function makeInput(overrides: Partial<InputSnapshot> = {}): InputSnapshot {
  return {
    moveX: 0,
    moveZ: 0,
    sprintHeld: false,
    lowPassHeld: false,
    lowPassJustReleased: false,
    lowPassCharge: 0,
    lobHeld: false,
    lobJustPressed: false,
    lobJustReleased: false,
    lobCharge: 0,
    throughHeld: false,
    throughJustReleased: false,
    throughCharge: 0,
    shootHeld: false,
    shootJustPressed: false,
    shootJustReleased: false,
    shootCharge: 0,
    switchJustPressed: false,
    finesseHeld: false,
    aiAutoPlay: false,
    ...overrides,
  };
}

test('Req #1: Match ball is 7% larger than prior baseline scale', () => {
  const expected = 1.58967 * 1.07 * 1.15 * 0.8 * 1.07;
  assert.ok(
    Math.abs(BALL_VISUAL_SCALE - expected) < 1e-6,
    `Expected BALL_VISUAL_SCALE=${expected.toFixed(6)}, got ${BALL_VISUAL_SCALE.toFixed(6)}`
  );
});

test('Req #2 & #3: Sprint dribbling maintains continuous ball control with zero phantom disconnects', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 101);
  state.phase = MatchPhase.LIVE;
  state.activeRestart = null;
  for (const p of state.players) {
    if (p.role !== PlayerRole.GK) {
      p.pos = p.team === TeamSide.HOME ? { x: -45, y: 0, z: -25 } : { x: 45, y: 0, z: 25 };
      p.vel = { x: 0, y: 0, z: 0 };
    }
  }
  const runner = state.players.find((p) => p.id === 'HOME_11')!;
  runner.pos = { x: -20, y: 0, z: 0 };
  runner.vel = { x: 0, y: 0, z: 0 };
  runner.facing = 0;
  runner.pelvisYaw = 0;
  runner.stamina = 100;
  runner.anaerobicBuffer = 1.0;
  state.controlledPlayerId = runner.id;
  state.ball.ownerId = runner.id;
  state.ball.pos = { x: runner.pos.x + 0.55, y: BALL_RADIUS, z: 0 };
  state.ball.vel = { x: 0, y: 0, z: 0 };

  let lostFrames = 0;
  let maxSeparation = 0;
  const input = makeInput({ moveX: 1, moveZ: 0, sprintHeld: true });
  // 2.0 seconds full-sprint dribble straight down the pitch
  for (let i = 0; i < 720; i++) {
    stepMatchEngine(state, input, FIXED_DT);
    const sep = Math.hypot(state.ball.pos.x - runner.pos.x, state.ball.pos.z - runner.pos.z);
    if (sep > maxSeparation) maxSeparation = sep;
    if (state.ball.ownerId !== runner.id) lostFrames++;
  }
  assert.equal(lostFrames, 0, `Sprint dribbler must never disconnect from ball (lostFrames=${lostFrames})`);
  assert.ok(
    maxSeparation < 2.2,
    `Ball must stay tightly under sprint control (maxSeparation=${maxSeparation.toFixed(2)}m)`
  );
  assert.ok(runner.pos.x > -4.0, `Sprint dribbler must advance rapidly (x=${runner.pos.x.toFixed(2)})`);
});

test('Req #4: Sprint dribbling toward touchline stays strictly inside bounds', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 202);
  state.phase = MatchPhase.LIVE;
  state.activeRestart = null;
  for (const p of state.players) {
    if (p.role !== PlayerRole.GK) {
      p.pos = p.team === TeamSide.HOME ? { x: -45, y: 0, z: -25 } : { x: 45, y: 0, z: -25 };
    }
  }
  const dribbler = state.players.find((p) => p.id === 'HOME_7')!;
  dribbler.pos = { x: 0, y: 0, z: PITCH_HALF_W - 2.0 };
  dribbler.vel = { x: 2.0, y: 0, z: 6.5 };
  dribbler.facing = Math.atan2(6.5, 2.0);
  dribbler.pelvisYaw = dribbler.facing;
  dribbler.stamina = 100;
  dribbler.anaerobicBuffer = 1.0;
  state.controlledPlayerId = dribbler.id;
  state.ball.ownerId = dribbler.id;
  state.ball.pos = { x: dribbler.pos.x + 0.15, y: BALL_RADIUS, z: dribbler.pos.z + 0.45 };
  state.ball.vel = { x: 2.0, y: 0, z: 6.5 };

  const input = makeInput({ moveX: 0.25, moveZ: 0.96, sprintHeld: true });
  for (let i = 0; i < 360; i++) {
    stepMatchEngine(state, input, FIXED_DT);
  }
  assert.ok(
    Math.abs(state.ball.pos.z) <= PITCH_HALF_W - 0.02,
    `Active carrier ball must remain inside touchline (z=${state.ball.pos.z.toFixed(2)}, limit=${PITCH_HALF_W})`
  );
  assert.ok(
    Math.abs(state.ball.pos.x) <= PITCH_HALF_L - 0.02,
    `Active carrier ball must remain inside endline`
  );
  assert.equal(state.ball.ownerId, dribbler.id, 'Carrier must stay in control along touchline');
});

test('Req #5: Off-ball sprinting 90-deg and 135-deg turns redirect sharply without wide arc', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 303);
  state.phase = MatchPhase.LIVE;
  const rt = getOrCreateRealismRuntime(state);
  const sprinter = state.players.find((p) => p.id === 'HOME_11')!;
  const slot = getPlayerSlot(sprinter);
  rt.isBallCarrier22[slot] = 0;
  sprinter.pos = { x: 0, y: 0, z: 0 };
  sprinter.vel = { x: 8.8, y: 0, z: 0 };
  sprinter.facing = 0;
  sprinter.pelvisYaw = 0;
  sprinter.pelvisYawVel = 0;
  sprinter.isSprinting = true;
  sprinter.stamina = 100;
  sprinter.anaerobicBuffer = 1.0;

  // Command sharp 90-degree left cut for 0.42s
  const dt = 1 / 60;
  for (let i = 0; i < 25; i++) {
    stepForceDrivenPlayerLocomotion(sprinter, 0, 1, 9.8, Math.PI * 0.5, dt);
    sprinter.pos.x += sprinter.vel.x * dt;
    sprinter.pos.z += sprinter.vel.z * dt;
  }
  const velHeading = Math.atan2(sprinter.vel.z, sprinter.vel.x);
  assert.ok(
    velHeading > 1.18,
    `Off-ball sprinter must turn sharply within 0.42s (velHeading=${(velHeading * 57.3).toFixed(1)} deg)`
  );
  assert.ok(
    Math.abs(wrapAngle(sprinter.pelvisYaw - Math.PI * 0.5)) < 0.22,
    `Off-ball sprinter pelvis must snap cleanly onto new cut angle`
  );
  assert.ok(
    sprinter.pos.x < 1.95 && sprinter.pos.z > 1.25,
    `Off-ball sprinting cut must stay tight without wide drift (x=${sprinter.pos.x.toFixed(2)}, z=${sprinter.pos.z.toFixed(2)})`
  );
});

test('Req #6: Fast acceleration & sprint burst immediately after controlling a pass', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 404);
  state.phase = MatchPhase.LIVE;
  state.activeRestart = null;
  for (const p of state.players) {
    if (p.role !== PlayerRole.GK) {
      p.pos = p.team === TeamSide.HOME ? { x: -45, y: 0, z: -25 } : { x: 45, y: 0, z: 25 };
    }
  }
  const receiver = state.players.find((p) => p.id === 'HOME_11')!;
  const rt = getOrCreateRealismRuntime(state);
  const slot = getPlayerSlot(receiver);
  receiver.pos = { x: 0, y: 0, z: 0 };
  receiver.vel = { x: 1.6, y: 0, z: 0 };
  receiver.facing = 0;
  receiver.pelvisYaw = 0;
  receiver.isSprinting = true;
  receiver.stamina = 100;
  receiver.anaerobicBuffer = 1.0;
  rt.smoothLocomotionStage22[slot] = 1.5;

  // Incoming low pass into receiver's feet while player holds forward + sprint
  state.controlledPlayerId = receiver.id;
  state.ball.ownerId = null;
  state.ball.lastTouchTeam = TeamSide.HOME;
  state.ball.lastTouchPlayerId = 'HOME_8';
  state.ball.pos = { x: -0.45, y: BALL_RADIUS, z: 0 };
  state.ball.vel = { x: 12.0, y: 0, z: 0 };

  const input = makeInput({ moveX: 1, moveZ: 0, sprintHeld: true });
  // Step 0.45 seconds after control
  for (let i = 0; i < 162; i++) {
    stepMatchEngine(state, input, FIXED_DT);
  }
  const spd045 = Math.hypot(receiver.vel.x, receiver.vel.z);
  const topSpd = getEffectiveMaxSpeed(receiver, true);
  assert.equal(state.ball.ownerId, receiver.id, 'Receiver must cleanly control incoming pass');
  assert.ok(
    rt.smoothLocomotionStage22[slot] >= 6.4,
    `Locomotion stage must snap quickly toward sprint right after control (stage=${rt.smoothLocomotionStage22[slot].toFixed(2)})`
  );
  assert.ok(
    spd045 >= topSpd * 0.56 && spd045 > 11.0,
    `Receiver must accelerate explosively right after ball control (spd=${spd045.toFixed(2)} m/s, top=${topSpd.toFixed(2)} m/s)`
  );
  // Step to 0.75 seconds total after control to verify full stride runaway
  for (let i = 0; i < 108; i++) {
    stepMatchEngine(state, input, FIXED_DT);
  }
  const spd075 = Math.hypot(receiver.vel.x, receiver.vel.z);
  assert.ok(
    spd075 >= topSpd * 0.68 && spd075 > 14.0,
    `Receiver must hit high sprint speed smoothly by 0.75s (spd=${spd075.toFixed(2)} m/s, top=${topSpd.toFixed(2)} m/s)`
  );
  // Also check urgent stepSmoothLocomotionStageZeroGC launch responsiveness
  rt.smoothLocomotionStage22[slot] = 1.0;
  rt.sprintLaunchTimer[slot] = 0.8;
  for (let i = 0; i < 20; i++) {
    stepSmoothLocomotionStageZeroGC(receiver, 7, true, 1 / 60, true);
  }
  assert.ok(
    rt.smoothLocomotionStage22[slot] >= 6.0,
    `Post-control stage ramp must exceed 6.0 within 0.33s (got ${rt.smoothLocomotionStage22[slot].toFixed(2)})`
  );
});

test('Req #7: Medium and high lob passes reach distinct visible aerial heights (~2.2m+ medium, ~4.0m+ high)', () => {
  const simulateApex = (distX: number, power01: number) => {
    const s = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 505);
    s.phase = MatchPhase.LIVE;
    for (const p of s.players) {
      if (p.role !== PlayerRole.GK) p.pos = { x: -55, y: 0, z: -30 };
    }
    const passer = s.players.find((p) => p.id === 'HOME_8')!;
    const target = s.players.find((p) => p.id === 'HOME_9')!;
    passer.pos = { x: -10, y: 0, z: 0 };
    passer.facing = 0;
    passer.pelvisYaw = 0;
    target.pos = { x: -10 + distX, y: 0, z: 0 };
    target.vel = { x: 0, y: 0, z: 0 };
    target.tacticalIntent = 0 as any;
    s.ball.ownerId = passer.id;
    s.ball.pos = { x: -9.55, y: BALL_RADIUS, z: 0 };
    s.ball.vel = { x: 0, y: 0, z: 0 };
    performBallAction(s, passer, ActionType.LOB_PASS, 1, 0, power01);

    const idleIn = makeInput();
    let maxY = s.ball.pos.y;
    for (let f = 0; f < 900; f++) {
      stepMatchEngine(s, idleIn, FIXED_DT);
      if (s.ball.pos.y > maxY) maxY = s.ball.pos.y;
    }
    return maxY;
  };

  const mediumApex = simulateApex(28, 0.50);
  const highApex = simulateApex(34, 0.34);

  assert.ok(
    mediumApex >= 2.1,
    `Medium lob pass must produce a clear medium aerial arc (>= 2.1m apex, got ${mediumApex.toFixed(2)}m)`
  );
  assert.ok(
    highApex >= 3.8 && highApex > mediumApex + 1.0,
    `High lob pass must produce a towering lofted arc (>= 3.8m apex & clearly higher than medium, got high=${highApex.toFixed(2)}m vs medium=${mediumApex.toFixed(2)}m)`
  );
});
