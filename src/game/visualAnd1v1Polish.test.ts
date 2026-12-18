import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BALL_GRAVITY,
  BALL_RADIUS,
  BALL_SPEED_SCALE,
  BALL_VISUAL_SCALE,
  GAMEPLAY_TEMPO_SCALE,
  GRAVITY,
  PITCH_HALF_L,
  PLAYER_HEIGHT_SCALE,
  SPRINT_SPEED_MULTIPLIER,
} from './constants';
import { stepForceDrivenPlayerLocomotion } from './biomechanics';
import { createInitialMatchState, stepMatchEngine } from './engine';
import { computeCreativeCarrierSteering, evaluateAttackingFinishingZeroGC } from './ai/attacking';
import { getOrCreateRuntime } from './ai/types';
import { performBallAction, performHeaderAction, updateBallCarrierShielding } from './physics';
import { getOrCreateRealismRuntime } from './realismRuntime';
import { stepDiscreteDribbleTouchZeroGC } from './touchPhysics';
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

function emptyInput(): InputSnapshot {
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
  };
}

test('No knee air-ball dribble bug: elevated owned ball drops cleanly onto grass with zero rebound bounce', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const striker = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  striker.pos = { x: 10, y: 0, z: 0 };
  striker.vel = { x: 6.2, y: 0, z: 0 };
  striker.facing = 0;
  striker.pelvisYaw = 0;
  striker.isSprinting = true;
  striker.trapTimer = 0;
  striker.shielding = 0;

  // Place owned ball at knee/thigh height (0.62m) moving forward
  state.ball.ownerId = striker.id;
  state.ball.pos = { x: striker.pos.x + 0.55, y: 0.62, z: 0 };
  state.ball.vel = { x: 6.4, y: -1.4, z: 0 };

  const dt = 1 / 60;
  let landed = false;
  let maxHeightAfterLanding = BALL_RADIUS;

  for (let i = 0; i < 45; i++) {
    striker.pos.x += striker.vel.x * dt;
    striker.stridePhase = (striker.stridePhase + dt * 9.5) % (Math.PI * 2);
    stepDiscreteDribbleTouchZeroGC(state, striker, dt);
    if (state.ball.pos.y <= BALL_RADIUS + 0.005) {
      landed = true;
    } else if (landed) {
      maxHeightAfterLanding = Math.max(maxHeightAfterLanding, state.ball.pos.y);
    }
  }

  assert.equal(landed, true, 'Owned knee-height ball must land onto turf within 0.75s');
  assert.ok(
    maxHeightAfterLanding <= BALL_RADIUS + 0.015,
    `Owned ball must never bounce back up to knee height after landing (max=${maxHeightAfterLanding.toFixed(3)}m)`
  );
  assert.ok(
    state.ball.pos.y <= BALL_RADIUS + 0.01,
    `Ball must remain grounded during active dribble (y=${state.ball.pos.y.toFixed(3)}m)`
  );
});

test('1v1 vs GK with chasing defender right behind: carrier sprints straight toward goal without paranoid back-turning or shielding', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  state.aiAutoPlayActive = true;

  const striker = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const chaser = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CB)!;
  const oppGk = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.GK)!;

  // Move all other players far behind the play to form a clean 1v1 vs GK with one defender chasing 1.3m behind
  for (const p of state.players) {
    if (p.id === striker.id || p.id === chaser.id || p.id === oppGk.id) continue;
    p.pos = { x: -18, y: 0, z: (p.index - 5) * 3.2 };
    p.vel = { x: 0, y: 0, z: 0 };
  }

  striker.pos = { x: PITCH_HALF_L - 24, y: 0, z: 1.5 };
  striker.vel = { x: 7.2, y: 0, z: 0 };
  striker.facing = 0;
  striker.pelvisYaw = 0;
  striker.isSprinting = true;
  striker.stamina = 95;
  striker.anaerobicBuffer = 0.9;
  striker.shielding = 0.55; // Seed prior shielding to verify it decays immediately!

  // Chasing defender right behind at 1.3m!
  chaser.pos = { x: striker.pos.x - 1.3, y: 0, z: 1.7 };
  chaser.vel = { x: 6.8, y: 0, z: 0 };
  chaser.facing = 0;

  oppGk.pos = { x: PITCH_HALF_L - 4.0, y: 0, z: -0.6 };
  oppGk.vel = { x: 0, y: 0, z: 0 };

  state.ball.ownerId = striker.id;
  state.ball.pos = { x: striker.pos.x + 0.55, y: BALL_RADIUS, z: striker.pos.z };
  state.ball.vel = { x: 7.2, y: 0, z: 0 };

  // 1. Shielding must decay away on 1v1 breakaway even with chaser 1.3m behind
  for (let i = 0; i < 20; i++) {
    updateBallCarrierShielding(striker, state.players, 1 / 60);
  }
  assert.ok(
    striker.shielding < 0.05,
    `1v1 breakaway striker must NOT trigger static shielding (got shielding=${striker.shielding.toFixed(3)})`
  );

  // 2. Steering must drive decisively toward goal at full sprint, NEVER turning backward
  const rt = getOrCreateRuntime(state);
  const steer = computeCreativeCarrierSteering(striker, state, rt, chaser, 1.3);
  assert.equal(steer.wantSprint, true, '1v1 striker must sprint toward goal');
  assert.ok(
    Math.cos(steer.angle) > 0.79,
    `1v1 striker must run toward opponent goal, not turn back (cos=${Math.cos(steer.angle).toFixed(3)})`
  );

  // 3. Inside clinical 1v1 range (14m from goal), striker evaluates decisive finish toward open corner
  striker.pos.x = PITCH_HALF_L - 14.0;
  const finishOut = { shouldShoot: false, action: ActionType.SHOOT, aimX: 0, aimZ: 0, power: 0, shootUtil: 0, xg: 0 };
  evaluateAttackingFinishingZeroGC(striker, state, rt, 0.25, finishOut);
  assert.equal(finishOut.shouldShoot, true, '1v1 striker inside 14m must clinically finish past GK');
  assert.ok(finishOut.aimX > 0, 'Shot aim must point forward into goal');

  // 4. Simulate 0.65s of live AI engine from 24m out: striker advances toward goal facing forward without turning back
  striker.pos = { x: PITCH_HALF_L - 24, y: 0, z: 1.5 };
  state.ball.ownerId = striker.id;
  state.ball.pos = { x: striker.pos.x + 0.55, y: BALL_RADIUS, z: striker.pos.z };
  const startX = striker.pos.x;
  const inp = emptyInput();
  let minFacingCos = 1.0;
  for (let i = 0; i < 40; i++) {
    stepMatchEngine(state, inp, 1 / 60);
    minFacingCos = Math.min(minFacingCos, Math.cos(striker.pelvisYaw));
  }
  assert.ok(
    striker.pos.x > startX + 1.5 && state.ball.pos.x > startX + 2.0,
    `1v1 striker must drive forward toward goal over 0.65s (startX=${startX.toFixed(2)}, endX=${striker.pos.x.toFixed(2)}, ballX=${state.ball.pos.x.toFixed(2)})`
  );
  assert.ok(
    minFacingCos > 0.70,
    `1v1 striker must NEVER turn backward when chased from behind (minFacingCos=${minFacingCos.toFixed(3)})`
  );
});

test('Header forehead contact precision, smooth kick visual durations, and locked speed constants', () => {
  assert.equal(GAMEPLAY_TEMPO_SCALE, 0.7868875, 'GAMEPLAY_TEMPO_SCALE must match +15% faster tempo');
  assert.equal(BALL_SPEED_SCALE, 0.92, 'BALL_SPEED_SCALE must remain untouched');
  assert.equal(SPRINT_SPEED_MULTIPLIER, 3.726, 'SPRINT_SPEED_MULTIPLIER must reflect +20% sprint boost');
  assert.ok(Math.abs(BALL_GRAVITY - GRAVITY * 1.26) < 1e-6, 'Weighty ball gravity must remain intact');

  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const striker = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  striker.pos = { x: PITCH_HALF_L - 12, y: 0.35, z: 0 };
  striker.facing = 0;
  striker.pelvisYaw = 0;
  const exactVisualForeheadY = striker.pos.y + 1.75 * ((striker.heightM || 1.82) / 1.82) * PLAYER_HEIGHT_SCALE;
  state.ball.ownerId = null;
  state.ball.pos = { x: striker.pos.x + 0.25, y: exactVisualForeheadY + 0.04, z: 0.05 };
  state.ball.vel = { x: -4.0, y: -1.0, z: -2.0 };

  performHeaderAction(state, striker, 'shot', 1, 0.2, 0.8);
  assert.ok(
    Math.abs(state.ball.pos.y - exactVisualForeheadY) <= 0.10,
    `Header contact ball.pos.y must align tightly to visual brow (${state.ball.pos.y.toFixed(3)} vs ${exactVisualForeheadY.toFixed(3)})`
  );
  assert.ok(
    striker.animDuration >= 0.44,
    `Header animation must have full readable visual duration (got ${striker.animDuration.toFixed(3)}s)`
  );
  const realRt = getOrCreateRealismRuntime(state);
  assert.ok(realRt.bootBlend[striker.index] >= 0.9, 'Header must record exact 3D forehead contact target for visual head IK');

  // Verify extended low pass, lob pass, and shot visual swing durations (without changing game speed)
  state.ball.ownerId = striker.id;
  state.ball.pos = { x: striker.pos.x + 0.4, y: BALL_RADIUS, z: 0 };
  striker.pos.y = 0;
  performBallAction(state, striker, ActionType.LOW_PASS, 1, 0, 0.55);
  assert.ok(striker.animDuration >= 0.54, `Low pass visual swing must be extended & smooth (got ${striker.animDuration.toFixed(3)}s)`);

  striker.kickTimer = 0;
  state.ball.ownerId = striker.id;
  state.ball.pos = { x: striker.pos.x + 0.4, y: BALL_RADIUS, z: 0 };
  performBallAction(state, striker, ActionType.LOB_PASS, 1, 0.2, 0.7);
  assert.ok(striker.animDuration >= 0.62, `Lob pass visual swing must be extended & smooth (got ${striker.animDuration.toFixed(3)}s)`);

  striker.kickTimer = 0;
  state.ball.ownerId = striker.id;
  state.ball.pos = { x: striker.pos.x + 0.4, y: BALL_RADIUS, z: 0 };
  performBallAction(state, striker, ActionType.SHOOT, 1, 0.1, 0.8);
  assert.ok(striker.animDuration >= 0.66, `Shot visual swing must be extended & smooth (got ${striker.animDuration.toFixed(3)}s)`);
});

test('-15% smaller match ball visual scale preserves exact SI physics radius and locked tempo constants', () => {
  assert.equal(BALL_RADIUS, 0.11, 'SI physics BALL_RADIUS must remain 0.11m');
  assert.ok(
    Math.abs(BALL_VISUAL_SCALE - 1.58967 * 1.07 * 1.15 * 0.80 * 1.07) < 0.002,
    `BALL_VISUAL_SCALE must reflect +7% bigger ball (~1.67441, got ${BALL_VISUAL_SCALE})`
  );
  assert.equal(GAMEPLAY_TEMPO_SCALE, 0.7868875, 'GAMEPLAY_TEMPO_SCALE locked');
  assert.equal(BALL_SPEED_SCALE, 0.92, 'BALL_SPEED_SCALE locked');
  assert.equal(SPRINT_SPEED_MULTIPLIER, 3.726, 'SPRINT_SPEED_MULTIPLIER +20%');
});

test('Sudden 150-degree cut turn eliminates lag with crisp drift cancellation and zero spinning oscillation', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const p = state.players.find((pl) => pl.team === TeamSide.HOME && pl.role === PlayerRole.CM)!;
  p.pos = { x: 0, y: 0, z: 0 };
  p.vel = { x: 6.4, y: 0, z: 0 };
  p.facing = 0;
  p.pelvisYaw = 0;
  p.pelvisYawVel = 0;
  p.isSprinting = true;
  p.stamina = 95;
  p.anaerobicBuffer = 0.9;

  // Suddenly cut 150 degrees back-left
  const targetYaw = (150 * Math.PI) / 180;
  const dirX = Math.cos(targetYaw);
  const dirZ = Math.sin(targetYaw);
  const dt = 1 / 60;

  let yawSignFlips = 0;
  let prevVelSign = 0;
  for (let i = 0; i < 16; i++) {
    stepForceDrivenPlayerLocomotion(p, dirX, dirZ, 7.6, targetYaw, dt);
    const s = Math.abs(p.pelvisYawVel) > 0.35 ? Math.sign(p.pelvisYawVel) : 0;
    if (s !== 0 && prevVelSign !== 0 && s !== prevVelSign) yawSignFlips++;
    if (s !== 0) prevVelSign = s;
  }

  const finalProj = p.vel.x * dirX + p.vel.z * dirZ;
  const yawErr = Math.abs(Math.atan2(Math.sin(targetYaw - p.pelvisYaw), Math.cos(targetYaw - p.pelvisYaw)));
  assert.ok(
    finalProj > 1.5,
    `Sudden 150 deg cut must cancel old drift and drive briskly in new direction within 0.27s (proj=${finalProj.toFixed(2)} m/s)`
  );
  assert.ok(
    yawErr < 0.35,
    `Pelvis must snap decisively onto sudden cut angle within 0.27s without lag (yawErr=${yawErr.toFixed(3)} rad)`
  );
  assert.ok(yawSignFlips <= 1, `Sudden cut must be overdamped with zero spinning oscillation (flips=${yawSignFlips})`);
});

test('Quick large step-up cut-off triggers cleanly on a ball passing near an off-ball defender', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  state.aiAutoPlayActive = true;

  // Isolate an away defender standing sideways to a Home ground pass rolling 1.55m in front of them
  const passer = state.players.find((pl) => pl.team === TeamSide.HOME && pl.role === PlayerRole.CM)!;
  const receiver = state.players.find((pl) => pl.team === TeamSide.HOME && pl.role === PlayerRole.ST)!;
  const interceptor = state.players.find((pl) => pl.team === TeamSide.AWAY && pl.role === PlayerRole.CB)!;

  for (const pl of state.players) {
    if (pl.id === passer.id || pl.id === receiver.id || pl.id === interceptor.id) continue;
    pl.pos = { x: pl.team === TeamSide.HOME ? -45 : 45, y: 0, z: (pl.index - 5) * 4.5 };
    pl.vel = { x: 0, y: 0, z: 0 };
  }

  passer.pos = { x: -4.0, y: 0, z: 0 };
  passer.vel = { x: 0, y: 0, z: 0 };
  receiver.pos = { x: 18.0, y: 0, z: 0 };
  receiver.vel = { x: 0, y: 0, z: 0 };

  interceptor.pos = { x: 2.2, y: 0, z: 1.55 };
  interceptor.vel = { x: 0, y: 0, z: 0 };
  // Facing away (+Z) initially to test instant reflex whip-pivot + quick step-up!
  interceptor.facing = Math.PI * 0.5;
  interceptor.pelvisYaw = Math.PI * 0.5;
  interceptor.stamina = 95;
  interceptor.tackleCooldown = 0;

  state.ball.ownerId = null;
  state.ball.lastTouchTeam = TeamSide.HOME;
  state.ball.lastTouchPlayerId = passer.id;
  state.ball.targetReceiverId = receiver.id;
  state.ball.pos = { x: -0.6, y: BALL_RADIUS, z: 0 };
  state.ball.vel = { x: 10.5, y: 0, z: 0 };

  const inp = emptyInput();
  let triggeredCutIntent = false;
  let steppedTowardLane = false;
  let triggeredCutOrWon = false;

  for (let i = 0; i < 36; i++) {
    stepMatchEngine(state, inp, 1 / 60);
    if (interceptor.tacticalIntent === TacticalIntent.CUT_PASS_LANE) {
      triggeredCutIntent = true;
    }
    if (interceptor.pos.z < 1.15) {
      steppedTowardLane = true;
    }
    if (
      interceptor.animAction === PlayerAnimAction.LIGHT_TACKLE ||
      state.ball.ownerId === interceptor.id ||
      state.ball.lastTouchPlayerId === interceptor.id
    ) {
      triggeredCutOrWon = true;
    }
  }

  assert.equal(triggeredCutIntent, true, 'Alert nearby defender must trigger CUT_PASS_LANE on close passing ball');
  assert.equal(steppedTowardLane, true, 'Defender must rapidly pivot & step up across the passing lane (z < 1.15m)');
  assert.equal(
    triggeredCutOrWon,
    true,
    `Defender must lunge/intercept the nearby passing ball (endZ=${interceptor.pos.z.toFixed(2)}, ballOwner=${state.ball.ownerId})`
  );
});
