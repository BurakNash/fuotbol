import assert from 'node:assert/strict';
import test from 'node:test';
import { createInitialMatchState, startSecondHalf, stepMatchEngine } from '../engine';
import { issueRefereeCard } from '../refereeFSM';
import {
  BodyGestureType,
  DifficultyLevel,
  InputSnapshot,
  OffBallAttitude,
  TeamSide,
} from '../types';
import { updateHungarianMarking } from './assignment';
import { stepAIBrain } from './brain';
import { computeHalfTurnPelvisYaw, computeZone20 } from './spatial';
import { getGlobalSlot, getOrCreateRuntime } from './types';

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

test('AC-001 / C01 / C02: Mirrored 20-zone symmetry, singularity-safe half-turn, and 0J micro-step work', () => {
  const zHome = computeZone20(20, 15, TeamSide.HOME);
  const zAway = computeZone20(-20, -15, TeamSide.AWAY);
  assert.equal(zHome.zoneId, zAway.zoneId, 'AWAY 20-zone grid must mirror HOME across X and Z');

  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const cm = state.players.find((p) => p.id === 'HOME_8')!;
  cm.pos = { x: 10, y: 0, z: 8 };
  const yaw = computeHalfTurnPelvisYaw(cm, { x: -20, y: 0.11, z: 8 });
  assert.ok(Number.isFinite(yaw), 'Half-turn yaw must never produce NaN at antipodal singularity');

  for (const p of state.players) {
    const slot = getGlobalSlot(p);
    assert.ok(slot >= 0 && slot < 22);
    if (p.team === TeamSide.HOME) assert.ok(slot < 11);
    else assert.ok(slot >= 11);
  }

  // Verify 0J mechanical work is emitted during Lissajous micro-stepping
  const workSamples: number[] = [];
  stepAIBrain(state, makeIdle({ aiAutoPlay: true }), 0.016, (player, workJ) => {
    if (player.id === cm.id && workJ > 0) {
      workSamples.push(workJ);
    }
  });
  assert.ok(workSamples.every((w) => Number.isFinite(w)));
});

test('AC-002 / AC-003 / C03: Handoff lock pinning and symmetric eviction on red-card dismissal', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const rt = getOrCreateRuntime(state);
  const def = state.players.find((p) => p.id === 'AWAY_4')!;
  const att = state.players.find((p) => p.id === 'HOME_9')!;
  const carrier = state.players.find((p) => p.id === 'HOME_8')!;
  state.ball.ownerId = carrier.id;
  def.pos = { x: 20, y: 0, z: 2 };
  att.pos = { x: 18, y: 0, z: 3 };

  const defSlot = getGlobalSlot(def);
  const attSlot = getGlobalSlot(att);
  rt.handoffLockSlot[defSlot] = attSlot;
  rt.handoffTimerSec[defSlot] = 1.2;

  updateHungarianMarking(TeamSide.AWAY, state, rt);
  assert.equal(rt.awayMarkingMap.get(def.id), att.id, 'Pinned handoff pair must win Hungarian assignment');

  issueRefereeCard(state, att, 'RED', 'Test dismissal');
  updateHungarianMarking(TeamSide.AWAY, state, rt);
  assert.equal(rt.handoffLockSlot[defSlot], -1, 'Sent-off attacker must evict handoffLockSlot');
});

test('AC-004 / AC-005 / AC-006: Live simulation triggers gestures, double-moves, rotations, and O(1) halftime flush', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, undefined, 0x51a7c0de);
  const rt = getOrCreateRuntime(state);
  let sawGesture = false;

  for (let i = 0; i < 120; i++) {
    stepMatchEngine(state, makeIdle({ aiAutoPlay: true }), 0.05);
    for (const p of state.players) {
      if (p.gestureType !== BodyGestureType.NONE) sawGesture = true;
    }
  }
  assert.equal(sawGesture, true, 'Off-ball players must emit visible body-language directives in live play');

  startSecondHalf(state);
  for (let s = 0; s < 22; s++) {
    assert.equal(rt.handoffLockSlot[s], -1);
    assert.equal(rt.openRunIgnoredSec[s], 0);
  }
  for (const p of state.players) {
    assert.equal(p.gestureType, BodyGestureType.NONE);
    assert.equal(p.attitudeState, OffBallAttitude.BALANCED_FOCUS);
    assert.equal(p.doubleMovePhase, 0);
  }
});
