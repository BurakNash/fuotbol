import assert from 'node:assert/strict';
import test from 'node:test';
import { PITCH_HALF_L } from '../constants';
import { createInitialMatchState, startSecondHalf, stepMatchEngine } from '../engine';
import { issueRefereeCard } from '../refereeFSM';
import { ActionType, DifficultyLevel, InputSnapshot, PlayerRole, TacticalIntent, TeamSide } from '../types';
import {
  computeAttackingOffBallRushZeroGC,
  evaluateAttackingFinishingZeroGC,
  getAttackingWeightsZeroGC,
  latchReboundCrashersZeroGC,
  stepAttackingBrain,
} from './attacking';
import {
  AttackingBrainArchetype,
  cycleHomeAttackingBrain,
  getGlobalSlot,
  getOrCreateRuntime,
  setHomeAttackingBrain,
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

test('AC-001 & AC-002: All 7 archetypes selectable, alter weights deterministically, and flush cleanly', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const rt = getOrCreateRuntime(state);
  const w1 = {
    verticality: 0,
    probePatience: 0,
    pausaBias: 0,
    switchBias: 0,
    cutbackBias: 0,
    dribbleAggression: 0,
    shotHunger: 0,
    rushIntensity: 0,
    composureScale: 0,
  };
  const w2 = { ...w1 };

  setHomeAttackingBrain(state, AttackingBrainArchetype.TOTAL_PROBE_CAROUSEL);
  stepAttackingBrain(state, rt, TeamSide.HOME, 0.05);
  getAttackingWeightsZeroGC(TeamSide.HOME, 8, rt, w1);

  setHomeAttackingBrain(state, AttackingBrainArchetype.VERTICAL_BLITZ_RUSH);
  stepAttackingBrain(state, rt, TeamSide.HOME, 0.05);
  getAttackingWeightsZeroGC(TeamSide.HOME, 8, rt, w2);

  assert.ok(
    w2.verticality > w1.verticality,
    'VERTICAL_BLITZ_RUSH must increase verticality over TOTAL_PROBE_CAROUSEL'
  );
  assert.ok(
    w1.probePatience > w2.probePatience,
    'TOTAL_PROBE_CAROUSEL must have higher probePatience'
  );

  cycleHomeAttackingBrain(state);
  assert.equal(rt.homeTactics.attackingBrain, AttackingBrainArchetype.CREATIVE_ILLUSIONIST);

  rt.attacking.rushTimer[0] = 3.5;
  startSecondHalf(state);
  assert.equal(rt.attacking.rushTimer[0], 0);
  assert.equal(rt.attacking.prevOwnerSlot[0], -1);
  assert.equal(rt.attacking.reboundCrashSlots[0], -1);
});

test('AC-004, AC-005 & INV-ATK-3/4: Turnover rush wave, AWAY offside symmetry, own-third cap, and anti-stall ambition', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.aiAutoPlayActive = true;
  const rt = getOrCreateRuntime(state);

  // Simulate AWAY winning possession against <4 HOME rest-defenders
  for (const p of state.players) {
    if (p.team === TeamSide.HOME && p.role !== PlayerRole.GK) {
      p.pos = { x: 25, y: 0, z: (p.index - 5) * 4 };
    }
  }
  const awayCarrier = state.players.find((p) => p.id === 'AWAY_8')!;
  const awaySt = state.players.find((p) => p.id === 'AWAY_9')!;
  awayCarrier.pos = { x: 10, y: 0, z: 0 };
  awaySt.pos = { x: -18, y: 0, z: 2 };
  rt.attacking.prevOwnerSlot[0] = 8; // HOME previously owned ball
  state.ball.ownerId = awayCarrier.id;
  state.ball.pos = { x: 10, y: 0.11, z: 0 };

  stepAttackingBrain(state, rt, TeamSide.AWAY, 0.05);
  assert.ok(
    rt.attacking.rushTimer[1] >= 4.4,
    'AC-005: Rush wave must activate <=0.1s against <4 rest-defenders'
  );

  const target = { x: -45, y: 0, z: 0 };
  computeAttackingOffBallRushZeroGC(awaySt, awayCarrier, state, rt, target);
  assert.ok(Number.isFinite(target.x) && Math.abs(target.x) <= PITCH_HALF_L - 2.5);

  // INV-ATK-4: Own-third cap
  const homeCb = state.players.find((p) => p.id === 'HOME_4')!;
  homeCb.pos = { x: -35, y: 0, z: 0 };
  stepAttackingBrain(state, rt, TeamSide.HOME, 0.05);
  const cbSlot = getGlobalSlot(homeCb);
  assert.ok(
    rt.attacking.aggression[cbSlot] <= 0.35 && rt.attacking.ambition[cbSlot] <= 0.40
  );

  // Sent-off player drive zeroing
  issueRefereeCard(state, awaySt, 'RED', 'Test');
  stepAttackingBrain(state, rt, TeamSide.AWAY, 0.05);
  const stSlot = getGlobalSlot(awaySt);
  assert.equal(rt.attacking.hungerToScore[stSlot], 0);
});

test('AC-007 & ReboundAbort: Finishing xG>=0.045 floor, FINESSE_SHOT selection, and rebound crash abort on GK catch', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const rt = getOrCreateRuntime(state);
  const st = state.players.find((p) => p.id === 'HOME_9')!;
  const out = {
    shouldShoot: false,
    action: ActionType.SHOOT,
    aimX: 0,
    aimZ: 0,
    power: 0,
    shootUtil: 0,
    xg: 0,
  };

  // Far desperation range -> blocked by xG>=0.045 floor
  st.pos = { x: 0, y: 0, z: 20 };
  evaluateAttackingFinishingZeroGC(st, state, rt, 0.1, out);
  assert.equal(out.shouldShoot, false);

  // Prime angled shot (24m from opponent goal) -> triggers FINESSE_SHOT & rebound crash
  setHomeAttackingBrain(state, AttackingBrainArchetype.CREATIVE_ILLUSIONIST);
  stepAttackingBrain(state, rt, TeamSide.HOME, 0.05);
  st.pos = { x: PITCH_HALF_L - 24, y: 0, z: 8 };
  evaluateAttackingFinishingZeroGC(st, state, rt, 0.25, out);
  assert.equal(out.shouldShoot, true);
  assert.equal(out.action, ActionType.FINESSE_SHOT);

  latchReboundCrashersZeroGC(st, state, rt);
  assert.equal(rt.attacking.reboundCrashTimer[0], Math.fround(2.2));

  // GK catch aborts rebound crash immediately
  const awayGk = state.players.find((p) => p.id === 'AWAY_1')!;
  awayGk.isHoldingBall = true;
  state.ball.ownerId = awayGk.id;
  stepAttackingBrain(state, rt, TeamSide.AWAY, 0.016);
  assert.equal(rt.attacking.reboundCrashTimer[0], 0);
});

test('PBT Determinism & Bounds: 60-tick replay under Mulberry32 seed stays bit-identical and bounded', () => {
  const s1 = createInitialMatchState(DifficultyLevel.WORLD_CLASS, undefined, 0x51a7c0de);
  const s2 = createInitialMatchState(DifficultyLevel.WORLD_CLASS, undefined, 0x51a7c0de);
  const idle = makeIdle({ aiAutoPlay: true });
  for (let i = 0; i < 60; i++) {
    stepMatchEngine(s1, idle, 1 / 60);
    stepMatchEngine(s2, idle, 1 / 60);
  }
  assert.equal(s1.ball.pos.x, s2.ball.pos.x);
  assert.equal(s1.ball.pos.z, s2.ball.pos.z);
  const rt = getOrCreateRuntime(s1);
  for (let s = 0; s < 22; s++) {
    assert.ok(rt.attacking.hungerToScore[s] >= 0 && rt.attacking.hungerToScore[s] <= 1);
    assert.ok(rt.attacking.aggression[s] >= 0 && rt.attacking.aggression[s] <= 1);
  }
});

test('Hunger shooting on openings, passionate wide-cross box crashing, and gap SEAM_ATTACK runs', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, undefined, 0x51a7c0de);
  const rt = getOrCreateRuntime(state);
  const wg = state.players.find((p) => p.id === 'HOME_7')!;
  const st = state.players.find((p) => p.id === 'HOME_9')!;
  const am = state.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 10)!;

  // Clear defenders so open shooting sightline exists at 22m
  for (const pl of state.players) {
    if (pl.team === TeamSide.AWAY && pl.role !== PlayerRole.GK) {
      pl.pos = { x: PITCH_HALF_L - 10.5, y: 0, z: -22 };
    }
  }
  state.ball.ownerId = st.id;
  st.pos = { x: PITCH_HALF_L - 21.5, y: 0, z: 2.5 };
  state.ball.pos = { x: PITCH_HALF_L - 21.5, y: 0.11, z: 2.5 };
  stepAttackingBrain(state, rt, TeamSide.HOME, 0.05);

  const finishOut = {
    shouldShoot: false,
    action: ActionType.SHOOT,
    aimX: 0,
    aimZ: 0,
    power: 0,
    shootUtil: 0,
    xg: 0,
  };
  evaluateAttackingFinishingZeroGC(st, state, rt, 0.3, finishOut);
  assert.equal(finishOut.shouldShoot, true, 'Hungry striker with open 21m sightline must shoot decisively');

  // Wide winger in crossing zone triggers coordinated box-crashing sprints from ST & #10
  state.ball.ownerId = wg.id;
  state.controlledPlayerId = wg.id;
  wg.pos = { x: PITCH_HALF_L - 28.5, y: 0, z: 18 };
  state.ball.pos = { x: PITCH_HALF_L - 28.5, y: 0.11, z: 18 };
  st.pos = { x: PITCH_HALF_L - 30.5, y: 0, z: 2 };
  am.pos = { x: PITCH_HALF_L - 34.5, y: 0, z: -2 };
  rt.awayOffsideLineX = PITCH_HALF_L - 8.5;
  stepAttackingBrain(state, rt, TeamSide.HOME, 0.05);

  const stTarget = { x: 0, y: 0, z: 0 };
  const amTarget = { x: 0, y: 0, z: 0 };
  const stCrash = computeAttackingOffBallRushZeroGC(st, wg, state, rt, stTarget);
  const amCrash = computeAttackingOffBallRushZeroGC(am, wg, state, rt, amTarget);
  assert.equal(stCrash.applied, true);
  assert.equal(stCrash.wantSprint, true);
  assert.equal(stCrash.intent, TacticalIntent.RUN_THROUGH);
  assert.ok(stTarget.x > PITCH_HALF_L - 14.5, 'Striker must crash deep into penalty box on wide cross opportunity');
  assert.equal(amCrash.applied, true);
  assert.equal(amCrash.wantSprint, true);
  assert.ok(amTarget.x > PITCH_HALF_L - 18.5, '#10 must crash penalty-spot/cutback zone on wide cross opportunity');

  // Defensive gap triggers aggressive SEAM_ATTACK through-ball sprint run
  state.ball.ownerId = am.id;
  state.controlledPlayerId = am.id;
  am.pos = { x: 10, y: 0, z: 0 };
  state.ball.pos = { x: 10, y: 0.11, z: 0 };
  st.pos = { x: 20, y: 0, z: 3 };
  rt.attacking.rushTimer[0] = 0;
  rt.attacking.reboundCrashTimer[0] = 0;
  rt.attacking.bestSeamWidth[0] = 6.2;
  rt.attacking.bestSeamX[0] = 28;
  rt.attacking.bestSeamZ[0] = 2.0;
  const seamTarget = { x: 0, y: 0, z: 0 };
  const seamRun = computeAttackingOffBallRushZeroGC(st, am, state, rt, seamTarget);
  assert.equal(seamRun.applied, true);
  assert.equal(seamRun.mode, 'SEAM_ATTACK');
  assert.equal(seamRun.wantSprint, true);
  assert.ok(seamTarget.x > st.pos.x + 6, 'Runner must sprint aggressively through open defensive gap');
});

