import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AIRBORNE_BALL_SPEED_BOOST,
  BALL_RADIUS,
  BALL_SPEED_SCALE,
  BALL_VISUAL_SCALE,
  CENTER_CIRCLE_RADIUS,
  GAMEPLAY_TEMPO_SCALE,
  GOAL_AREA_DEPTH,
  GOAL_AREA_WIDTH,
  JOG_CRUISE_SPEED_SCALE,
  OFF_BALL_SPEED_MULTIPLIER,
  PENALTY_ARC_RADIUS,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PENALTY_SPOT_DISTANCE,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PITCH_LENGTH,
  PITCH_WIDTH,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
  SPRINT_SPEED_MULTIPLIER,
} from './constants';
import { createInitialMatchState, stepMatchEngine } from './engine';
import { DifficultyLevel, InputSnapshot, PlayerRole, TeamSide } from './types';

function makeIdleInput(overrides: Partial<InputSnapshot> = {}): InputSnapshot {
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
    aiAutoPlay: true,
    ...overrides,
  };
}

test('Pitch +20% longer (not wider), expanded PK & GK areas, larger center circle, and all locked physics invariants preserved', () => {
  // +20% scaled pitch (142.81344 * 1.2 = 171.376128m x 83.776 * 1.2 = 100.5312m)
  assert.ok(Math.abs(PITCH_LENGTH - 142.81344 * 1.2) < 1e-5);
  assert.equal(PITCH_HALF_L, PITCH_LENGTH / 2);
  assert.equal(PITCH_WIDTH, 100.5312);
  assert.equal(PITCH_HALF_W, 50.2656);

  // Expanded penalty box, expanded goalkeeper area, and larger half-line center circle
  assert.ok(PENALTY_BOX_DEPTH > 24.0 && PENALTY_BOX_WIDTH > 58.0);
  assert.ok(GOAL_AREA_DEPTH > 7.5 && GOAL_AREA_WIDTH > 28.0);
  assert.ok(CENTER_CIRCLE_RADIUS >= 15.0);
  assert.ok(PENALTY_SPOT_DISTANCE > 16.0 && PENALTY_SPOT_DISTANCE < PENALTY_BOX_DEPTH - 5.0);
  assert.ok(PENALTY_SPOT_DISTANCE + PENALTY_ARC_RADIUS > PENALTY_BOX_DEPTH + 2.0);

  // Locked invariants never drift
  assert.equal(GAMEPLAY_TEMPO_SCALE, 0.7868875);
  assert.equal(SPRINT_SPEED_MULTIPLIER, 3.726);
  assert.equal(JOG_CRUISE_SPEED_SCALE, 0.505);
  assert.equal(OFF_BALL_SPEED_MULTIPLIER, 1.12);
  assert.equal(BALL_SPEED_SCALE, 0.92);
  assert.equal(PLAYER_HEIGHT_SCALE, 1.7625);
  assert.equal(PLAYER_WIDTH_SCALE, 1.518);
  assert.ok(Math.abs(BALL_VISUAL_SCALE - 1.58967 * 1.07 * 1.15 * 0.80 * 1.07) < 1e-6);
  assert.equal(AIRBORNE_BALL_SPEED_BOOST, 1.2);
});

test('Active pass meeting, zero ball-proximity slowdown, and local ball awareness (no waiting or running away)', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, undefined, 0x10203040);
  for (const p of state.players) {
    if (p.role !== PlayerRole.GK) {
      p.pos = { x: p.team === TeamSide.HOME ? -50 : 50, y: 0, z: 34 };
      p.vel = { x: 0, y: 0, z: 0 };
    }
  }

  // Incoming pass rolling toward HOME_9 from 11m away: receiver must actively charge forward to meet it without waiting or slowing down!
  const receiver = state.players.find((p) => p.id === 'HOME_9')!;
  receiver.pos = { x: 16, y: 0, z: 0 };
  receiver.vel = { x: 0, y: 0, z: 0 };
  receiver.facing = Math.PI;
  receiver.pelvisYaw = Math.PI;

  state.ball.ownerId = null;
  state.ball.lastTouchTeam = TeamSide.HOME;
  state.ball.lastTouchPlayerId = 'HOME_8';
  state.ball.targetReceiverId = receiver.id;
  state.ball.pos = { x: 5, y: BALL_RADIUS, z: 0 };
  state.ball.vel = { x: 7.5, y: 0, z: 0 };

  let movedTowardBallM = 0;
  let maxApproachSpd = 0;
  let captured = false;
  const startX = receiver.pos.x;

  for (let i = 0; i < 65; i++) {
    stepMatchEngine(state, makeIdleInput(), 1 / 60);
    const spdToward = -receiver.vel.x;
    if (spdToward > maxApproachSpd) maxApproachSpd = spdToward;
    movedTowardBallM = Math.max(movedTowardBallM, startX - receiver.pos.x);
    if (state.ball.ownerId === receiver.id) {
      captured = true;
      break;
    }
  }

  assert.ok(captured, 'Receiver must actively meet and control the incoming pass');
  assert.ok(
    movedTowardBallM >= 1.2,
    `Receiver must step aggressively forward to meet incoming pass instead of waiting (moved ${movedTowardBallM.toFixed(2)}m)`
  );
  assert.ok(
    maxApproachSpd >= 3.2,
    `Receiver must attack ball without ball-proximity slowdown (peak approach ${maxApproachSpd.toFixed(2)} m/s)`
  );

  // Deflected / under-hit pass right beside a closer teammate HOME_10 while targetReceiverId is far away:
  // HOME_10 must immediately react and claim the ball instead of turning away!
  const state2 = createInitialMatchState(DifficultyLevel.WORLD_CLASS, undefined, 0x50607080);
  for (const p of state2.players) {
    if (p.role !== PlayerRole.GK) {
      p.pos = { x: p.team === TeamSide.HOME ? -54 : 54, y: 0, z: -32 };
      p.vel = { x: 0, y: 0, z: 0 };
    }
  }
  const farRec = state2.players.find((p) => p.id === 'HOME_9')!;
  const nearMate = state2.players.find((p) => p.id === 'HOME_10')!;
  farRec.pos = { x: 24, y: 0, z: 12 };
  nearMate.pos = { x: 3.2, y: 0, z: 1.5 };
  state2.ball.ownerId = null;
  state2.ball.lastTouchTeam = TeamSide.HOME;
  state2.ball.lastTouchPlayerId = 'HOME_6';
  state2.ball.targetReceiverId = farRec.id;
  state2.ball.pos = { x: 0, y: BALL_RADIUS, z: 0 };
  state2.ball.vel = { x: 2.2, y: 0, z: 0.4 };

  let nearClaimed = false;
  for (let i = 0; i < 65; i++) {
    stepMatchEngine(state2, makeIdleInput(), 1 / 60);
    if (state2.ball.ownerId === nearMate.id) {
      nearClaimed = true;
      break;
    }
  }
  assert.ok(
    nearClaimed,
    'Closer teammate beside an under-hit/deflected loose ball must immediately step in and claim it instead of running away'
  );
});

test('Alert moving defender cuts pass rolling in front of them upright without whiff-sliding past it', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, undefined, 0x99aabbcc);
  for (const p of state.players) {
    if (p.role !== PlayerRole.GK) {
      p.pos = { x: p.team === TeamSide.HOME ? -52 : 52, y: 0, z: 32 };
      p.vel = { x: 0, y: 0, z: 0 };
    }
  }

  const def = state.players.find((p) => p.id === 'AWAY_6')!;
  const rec = state.players.find((p) => p.id === 'HOME_9')!;
  def.pos = { x: 8.5, y: 0, z: 1.4 };
  def.vel = { x: -0.5, y: 0, z: -2.4 };
  def.facing = -Math.PI * 0.5;
  def.pelvisYaw = -Math.PI * 0.5;
  rec.pos = { x: 24, y: 0, z: 0 };

  state.ball.ownerId = null;
  state.ball.lastTouchTeam = TeamSide.HOME;
  state.ball.lastTouchPlayerId = 'HOME_8';
  state.ball.targetReceiverId = rec.id;
  state.ball.pos = { x: 2.0, y: BALL_RADIUS, z: 0 };
  state.ball.vel = { x: 11.5, y: 0, z: 0 };

  let defenderIntercepted = false;
  let defenderSlid = false;
  for (let i = 0; i < 60; i++) {
    stepMatchEngine(state, makeIdleInput(), 1 / 60);
    if (def.slideTimer > 0) defenderSlid = true;
    if (state.ball.ownerId === def.id || state.ball.lastTouchPlayerId === def.id) {
      defenderIntercepted = true;
      break;
    }
  }

  assert.equal(defenderSlid, false, 'Midfield defender should intercept upright instead of launching a whiff-prone slide');
  assert.ok(defenderIntercepted, 'Alert moving defender must cleanly intercept pass rolling in front of them');
});

test('30-second live 11v11 simulation verifies wide team spread (no clumping), responsive awareness, and zero NaNs on 142.8m pitch', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, undefined, 0x20261213);
  const input = makeIdleInput();

  let spreadSamples = 0;
  let sumHomeMeanNearest = 0;
  let sumAwayMeanNearest = 0;
  let sumHomeSpanX = 0;
  let sumHomeSpanZ = 0;
  let slideCount = 0;
  const prevSlideActive = new Uint8Array(22);

  for (let tick = 0; tick < 1800; tick++) {
    stepMatchEngine(state, input, 1 / 60);

    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      assert.ok(Number.isFinite(p.pos.x) && Number.isFinite(p.pos.z), `NaN player pos on tick ${tick}`);
      const sliding = p.slideTimer > 0.05 ? 1 : 0;
      if (sliding && !prevSlideActive[i]) slideCount++;
      prevSlideActive[i] = sliding;
    }

    if (tick >= 180 && tick % 30 === 0) {
      const calcSpread = (team: TeamSide) => {
        const mates = state.players.filter((p) => p.team === team && p.role !== PlayerRole.GK);
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        let nearestSum = 0;
        for (let i = 0; i < mates.length; i++) {
          const a = mates[i];
          if (a.pos.x < minX) minX = a.pos.x;
          if (a.pos.x > maxX) maxX = a.pos.x;
          if (a.pos.z < minZ) minZ = a.pos.z;
          if (a.pos.z > maxZ) maxZ = a.pos.z;
          let bestD = Infinity;
          for (let j = 0; j < mates.length; j++) {
            if (i === j) continue;
            const d = Math.hypot(a.pos.x - mates[j].pos.x, a.pos.z - mates[j].pos.z);
            if (d < bestD) bestD = d;
          }
          nearestSum += bestD;
        }
        return { meanNearest: nearestSum / mates.length, spanX: maxX - minX, spanZ: maxZ - minZ };
      };
      const h = calcSpread(TeamSide.HOME);
      const a = calcSpread(TeamSide.AWAY);
      sumHomeMeanNearest += h.meanNearest;
      sumAwayMeanNearest += a.meanNearest;
      sumHomeSpanX += h.spanX;
      sumHomeSpanZ += h.spanZ;
      spreadSamples++;
    }
  }

  const avgHomeNearest = sumHomeMeanNearest / spreadSamples;
  const avgAwayNearest = sumAwayMeanNearest / spreadSamples;
  const avgSpanX = sumHomeSpanX / spreadSamples;
  const avgSpanZ = sumHomeSpanZ / spreadSamples;

  assert.ok(
    avgHomeNearest >= 9.0 && avgAwayNearest >= 9.0,
    `Teams must stay spread across the 142.8m pitch without clumping (HOME=${avgHomeNearest.toFixed(1)}m, AWAY=${avgAwayNearest.toFixed(1)}m)`
  );
  assert.ok(
    avgSpanX >= 22.0 && avgSpanZ >= 42.0,
    `Team footprint must use both pitch length & width (spanX=${avgSpanX.toFixed(1)}m, spanZ=${avgSpanZ.toFixed(1)}m)`
  );
  assert.ok(
    slideCount <= 10,
    `Slide tackles must remain rare emergency actions rather than constant whiff-sliding (slides=${slideCount} in 30s)`
  );
});
