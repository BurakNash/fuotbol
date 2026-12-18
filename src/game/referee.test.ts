import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BALL_RADIUS,
  FREE_KICK_WALL_DISTANCE,
  PENALTY_ARC_RADIUS,
  PENALTY_BOX_DEPTH,
  PENALTY_SPOT_DISTANCE,
  PITCH_HALF_L,
  PITCH_HALF_W,
} from './constants';
import {
  arrangeSetPieceRestart,
  createInitialMatchState,
  stepMatchEngine,
} from './engine';
import { performBallAction, stepBallPhysics } from './physics';
import { Mulberry32 } from './prng';
import {
  evaluateTackleContact,
  isPlayerSentOff,
  issueRefereeCard,
  onRefereeBallTouch,
  recordPassOffsideSnapshot,
  resolveSimultaneousInfractions,
  stepReferee,
} from './refereeFSM';
import {
  createReplayScratchState,
  REPLAY_CAPACITY,
  ReplayRingBuffer,
} from './replayBuffer';
import {
  ActionType,
  DifficultyLevel,
  InputSnapshot,
  PlayerRole,
  RestartType,
  TeamSide,
  TurfSurfacePreset,
} from './types';

function makeIdle(overrides: Partial<InputSnapshot> = {}): InputSnapshot {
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

test('Mulberry32 PRNG is deterministic and TurfSurfacePreset modifies bounce and roll', () => {
  const a = new Mulberry32(123456);
  const b = new Mulberry32(123456);
  for (let i = 0; i < 8; i++) {
    assert.equal(a.next(), b.next());
  }

  const wet = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.WET_GRASS);
  const turf4g = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.ARTIFICIAL);
  wet.ball.ownerId = null;
  turf4g.ball.ownerId = null;
  wet.ball.pos = { x: 0, y: BALL_RADIUS + 0.01, z: 0 };
  turf4g.ball.pos = { x: 0, y: BALL_RADIUS + 0.01, z: 0 };
  wet.ball.vel = { x: 14, y: -6, z: 0 };
  turf4g.ball.vel = { x: 14, y: -6, z: 0 };

  stepBallPhysics(wet, 1 / 120);
  stepBallPhysics(turf4g, 1 / 120);
  assert.ok(
    turf4g.ball.vel.y > wet.ball.vel.y,
    `4G turf (${turf4g.ball.vel.y}) should rebound higher than wet grass (${wet.ball.vel.y})`
  );
});

test('IFAB Law 11: save/deflection/post-rebound preserve offside latch while controlled play & throw-in/corner reset it', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const passer = state.players.find((p) => p.id === 'HOME_10')!;
  const striker = state.players.find((p) => p.id === 'HOME_9')!;
  const awayGk = state.players.find((p) => p.id === 'AWAY_1')!;
  const awayCb = state.players.find((p) => p.id === 'AWAY_4')!;

  state.ball.pos = { x: 20, y: BALL_RADIUS, z: 0 };
  striker.pos = { x: 46, y: 0, z: 2 };
  awayGk.pos = { x: 50, y: 0, z: 0 };
  awayCb.pos = { x: 35, y: 0, z: 0 };
  for (const p of state.players) {
    if (p.team === TeamSide.AWAY && p.id !== 'AWAY_1' && p.id !== 'AWAY_4') {
      p.pos.x = 25;
    }
  }

  // Pass thrown with HOME_9 past second-last opponent
  recordPassOffsideSnapshot(state, passer);

  // Deliberate GK save & post rebound preserve the latch
  onRefereeBallTouch(state, awayGk, 'OPPONENT_DELIBERATE_SAVE');
  onRefereeBallTouch(state, null, 'POST_REBOUND');

  const offsideEvt = onRefereeBallTouch(state, striker, 'CONTROLLED_PLAY');
  assert.ok(offsideEvt !== null && offsideEvt.restartType === RestartType.IDFK);
  assert.equal(offsideEvt.restartTeam, TeamSide.AWAY);

  // Opponent controlled play clears offside latch for next touch
  recordPassOffsideSnapshot(state, passer);
  onRefereeBallTouch(state, awayCb, 'CONTROLLED_PLAY');
  assert.equal(onRefereeBallTouch(state, striker, 'CONTROLLED_PLAY'), null);

  // Direct corner kick is offside-exempt
  recordPassOffsideSnapshot(state, passer, RestartType.CORNER);
  assert.equal(onRefereeBallTouch(state, striker, 'CONTROLLED_PLAY'), null);
});

test('Referee FSM enforces (tick, tImpact) tiebreaker and 36-tick -0.08 xT advantage rollback', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const h9 = state.players.find((p) => p.id === 'HOME_9')!;
  const a4 = state.players.find((p) => p.id === 'AWAY_4')!;

  const e1 = resolveSimultaneousInfractions(
    {
      kind: 'OFFSIDE',
      tick: 120,
      tImpact: 0.4,
      restartType: RestartType.IDFK,
      restartTeam: TeamSide.AWAY,
      spot: { x: 30, y: 0, z: 0 },
      offender: h9,
      severity: 'FREE_KICK',
      reason: 'Offside',
    },
    {
      kind: 'FOUL',
      tick: 120,
      tImpact: 0.2,
      restartType: RestartType.DFK,
      restartTeam: TeamSide.HOME,
      spot: { x: 25, y: 0, z: 0 },
      offender: a4,
      severity: 'YELLOW',
      reason: 'Late Foul',
    }
  );
  assert.equal(e1.kind, 'FOUL', 'Earlier sub-step tImpact must win same-tick ties');

  // Queue foul outside penalty box in attacking half while victim controls ball -> advantage plays
  state.ball.ownerId = 'HOME_9';
  h9.pos = { x: 26, y: 0, z: 0 };
  a4.pos = { x: 26.6, y: 0, z: 0 };
  a4.vel = { x: -7.2, y: 0, z: 0 };
  h9.facing = 0;
  h9.shielding = 0.5;
  state.ball.pos = { x: 26.4, y: BALL_RADIUS, z: 0 };

  const foulEval = evaluateTackleContact(state, a4, h9, true, 1.3, 0.7, 1.2, 0.75, 0.3);
  assert.equal(foulEval.isFoul, true);
  assert.equal(foulEval.isPenaltyBox, false);

  const initStep = stepReferee(state);
  assert.equal(initStep.stoppageInfraction, null);
  assert.equal(state.refereeToast?.kind, 'ADVANTAGE');

  // Drop xT sharply by losing control and pushing ball deep back to own half after 36 ticks -> rollback fires
  state.ball.ownerId = null;
  state.ball.pos = { x: -20, y: BALL_RADIUS, z: 0 };
  let rolledBack = null;
  for (let t = 0; t < 40; t++) {
    const res = stepReferee(state);
    if (res.stoppageInfraction) {
      rolledBack = res.stoppageInfraction;
      break;
    }
  }
  assert.ok(rolledBack !== null && rolledBack.restartType === RestartType.DFK);
});

test('Law 12 tackle contact, 2nd-yellow red-card escalation, and IFAB set-piece wall/PK spacing', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const h9 = state.players.find((p) => p.id === 'HOME_9')!;
  const a4 = state.players.find((p) => p.id === 'AWAY_4')!;

  // Clean frontal boot-first sweep returns wonBall & no foul
  h9.pos = { x: 10, y: 0, z: 0 };
  a4.pos = { x: 11, y: 0, z: 0 };
  h9.facing = 0;
  h9.shielding = 0;
  const clean = evaluateTackleContact(state, a4, h9, true, 0.65, 1.2, 0.9, 1.4, 0.2);
  assert.equal(clean.wonBall, true);
  assert.equal(clean.isFoul, false);

  // Penalty area foul yields RestartType.PK
  h9.pos = { x: PITCH_HALF_L - 8, y: 0, z: 4 };
  a4.pos = { x: PITCH_HALF_L - 8.6, y: 0, z: 4 };
  a4.vel = { x: 6.5, y: 0, z: 0 };
  h9.shielding = 0.5;
  const boxFoul = evaluateTackleContact(state, a4, h9, true, 1.35, 0.7, 1.25, 0.7, 0.3);
  assert.equal(boxFoul.isFoul, true);
  assert.equal(boxFoul.isPenaltyBox, true);

  // Yellow + 2nd Yellow escalates to Red and parks player off-pitch
  const c1 = issueRefereeCard(state, a4, 'YELLOW', 'Tactical foul');
  assert.equal(c1, 'YELLOW');
  assert.equal(isPlayerSentOff(state, a4.id), false);

  const c2 = issueRefereeCard(state, a4, 'YELLOW', 'Reckless tackle');
  assert.equal(c2, 'RED');
  assert.equal(isPlayerSentOff(state, a4.id), true);
  assert.ok(Math.abs(a4.pos.z) > PITCH_HALF_W + 1.8);

  // Arrange DFK within 34m -> 4-man wall at >= 9.15m
  arrangeSetPieceRestart(state, RestartType.DFK, TeamSide.HOME, PITCH_HALF_L - 26.5, 4);
  assert.ok(state.activeRestart !== null);
  assert.equal(state.activeRestart.wallPlayerIds.length, 4);
  for (const wid of state.activeRestart.wallPlayerIds) {
    const wp = state.players.find((p) => p.id === wid)!;
    const dist = Math.hypot(wp.pos.x - state.ball.pos.x, wp.pos.z - state.ball.pos.z);
    assert.ok(dist >= FREE_KICK_WALL_DISTANCE - 0.15, `Wall distance ${dist} < 9.15m`);
  }

  // Arrange PK -> 11.0m spot & Law 14 penalty arc/box exclusion for non-takers
  arrangeSetPieceRestart(state, RestartType.PK, TeamSide.HOME, 41, 0);
  assert.ok(Math.abs(state.ball.pos.x - (PITCH_HALF_L - PENALTY_SPOT_DISTANCE)) < 0.05);
  for (const p of state.players) {
    if (isPlayerSentOff(state, p.id)) continue;
    if (p.id === state.activeRestart?.takerId || p.role === PlayerRole.GK) continue;
    const dSpot = Math.hypot(p.pos.x - state.ball.pos.x, p.pos.z - state.ball.pos.z);
    assert.ok(dSpot >= PENALTY_ARC_RADIUS - 0.1, `${p.id} inside PK arc (${dSpot}m)`);
    assert.ok(
      p.pos.x <= PITCH_HALF_L - PENALTY_BOX_DEPTH + 0.05,
      `${p.id} inside penalty box (${p.pos.x})`
    );
  }
});

test('Finesse shot imparts strong Magnus spin & ReplayRingBuffer scrubs 600+ frames without mutation', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const shooter = state.players.find((p) => p.id === 'HOME_10')!;
  shooter.pos = { x: 28, y: 0, z: 12 };
  state.ball.ownerId = shooter.id;

  performBallAction(state, shooter, ActionType.FINESSE_SHOT, 1, -0.35, 0.78);
  assert.ok(
    Math.abs(state.ball.spin.y) >= 40,
    `Expected finesse sidespin >= 40 rad/s, got ${state.ball.spin.y}`
  );

  // ReplayRingBuffer wraparound across > 600 frames + zero-mutation scratch hydration
  const buf = new ReplayRingBuffer();
  const scratch = createReplayScratchState(state);
  const idle = makeIdle();

  for (let i = 0; i < REPLAY_CAPACITY + 35; i++) {
    stepMatchEngine(state, idle, 1 / 60);
    buf.recordFromState(state);
  }
  assert.equal(buf.frameCount, REPLAY_CAPACITY);

  const liveXBefore = state.ball.pos.x;
  assert.equal(buf.applyNormalizedToScratchState(0, state, scratch), true);
  assert.equal(state.ball.pos.x, liveXBefore, 'Replay hydration must never mutate live state');
  assert.ok(scratch.stats.halfClockSeconds < state.stats.halfClockSeconds);
});
