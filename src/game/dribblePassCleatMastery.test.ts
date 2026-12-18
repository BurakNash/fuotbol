import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  BALL_RADIUS,
  BALL_VISUAL_SCALE,
  PITCH_HALF_L,
  PITCH_HALF_W,
} from './constants';
import {
  createInitialMatchState,
  stepMatchEngine,
  stepNearbyBallCatchAndJumpLungeZeroGC,
} from './engine';
import { performBallAction } from './physics';
import { stepForceDrivenPlayerLocomotion } from './biomechanics';
import { createPlayerRig, updatePlayerRig } from '../three/PlayerMesh';
import { getOrCreateRealismRuntime, getPlayerSlot } from './realismRuntime';
import { getOrCreateUi10RuntimeSoA } from '../upgrades/ui10/designerCore';
import { evaluateCreativeCarrierAction } from './ai/creativity';
import { getOrCreateRuntime } from './ai/types';
import {
  ActionType,
  ChargeIndicatorState,
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  PlayerAnimAction,
  PlayerRole,
  TeamSide,
  TurfSurfacePreset,
} from './types';

function makeNoopFakeDom() {
  const noop = () => {};
  const fakeCtx = new Proxy(
    {
      createImageData: (w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
        width: w,
        height: h,
      }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
        width: w,
        height: h,
      }),
      measureText: (t: string) => ({ width: (t?.length ?? 1) * 10 }),
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
    },
    { get: (t, p) => (p in t ? (t as any)[p] : noop) }
  );
  if (typeof (globalThis as any).document === 'undefined') {
    (globalThis as any).document = {
      createElement: () => ({ width: 512, height: 512, getContext: () => fakeCtx }),
    };
  }
}

function makeInput(overrides: Partial<InputSnapshot> = {}): InputSnapshot {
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
    aiAutoPlay: false,
    ...overrides,
  };
}

test('1. Ball shrunk 20% cleanly while physics radius remains 0.11m', () => {
  assert.equal(BALL_RADIUS, 0.11);
  assert.ok(
    Math.abs(BALL_VISUAL_SCALE - 1.58967 * 1.07 * 1.15 * 0.80 * 1.07) < 1e-6,
    `BALL_VISUAL_SCALE must reflect +7% bigger ball (${BALL_VISUAL_SCALE})`
  );
});

test('2. Every rendered vertex across all cleats & poses stays clearly above grass y=0', () => {
  makeNoopFakeDom();
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  const rt = getOrCreateRealismRuntime(state);
  const soa = getOrCreateUi10RuntimeSoA(state);
  const rigs = state.players.map((p) => createPlayerRig(p, false));
  const scene = new THREE.Scene();
  rigs.forEach((r) => scene.add(r.root));
  const ci: ChargeIndicatorState = {
    activeAction: null,
    lockedAction: null,
    power: 0,
    lockedPower: 0,
    flashTimer: 0,
  };

  const minYOfMesh = (root: THREE.Object3D): number => {
    root.updateMatrixWorld(true);
    let minY = Infinity;
    const v = new THREE.Vector3();
    root.traverse((obj: any) => {
      if (!obj.isMesh || !obj.visible) return;
      if (/shadow|halo|ring/i.test(obj.name || '')) return;
      const pos = obj.geometry?.attributes?.position;
      if (!pos) return;
      const step = pos.count > 400 ? 3 : 1;
      for (let i = 0; i < pos.count; i += step) {
        v.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
        if (v.y < minY) minY = v.y;
      }
    });
    return minY;
  };

  let worstLiveY = Infinity;
  for (let f = 0; f < 180; f++) {
    stepMatchEngine(
      state,
      makeInput({ moveX: f % 60 < 30 ? 1 : -1, moveZ: f % 90 > 45 ? 0.5 : 0, sprintHeld: f % 40 < 20 }),
      1 / 60
    );
    for (let i = 0; i < state.players.length; i++) {
      updatePlayerRig(rigs[i], state.players[i], state.ball.pos, i === 0, ci, 1 / 60, f / 60, state.ball.ownerId, false, rt, soa);
      const y = minYOfMesh(rigs[i].root);
      if (y < worstLiveY) worstLiveY = y;
    }
  }
  assert.ok(worstLiveY >= 0.095, `All live match cleat vertices must stay >= 0.095m above grass (got ${worstLiveY.toFixed(4)}m)`);

  const testP = state.players[9];
  const testRig = rigs[9];
  let worstPoseY = Infinity;
  for (const act of [
    PlayerAnimAction.NONE,
    PlayerAnimAction.PASS_LOW,
    PlayerAnimAction.PASS_LOB,
    PlayerAnimAction.SHOOT,
    PlayerAnimAction.TRAP,
    PlayerAnimAction.HEADER,
    PlayerAnimAction.LIGHT_TACKLE,
    PlayerAnimAction.SLIDE_TACKLE,
    PlayerAnimAction.GK_SAVE_DIVE,
  ]) {
    testP.animAction = act;
    testP.pos.y = 0;
    for (const spd of [0, 1.8, 3.2, 5.5, 7.8]) {
      for (let k = 0; k <= 6; k++) {
        testP.animTimer = k * 0.08;
        testP.vel = { x: spd, y: 0, z: 0 };
        updatePlayerRig(testRig, testP, state.ball.pos, true, ci, 1 / 60, k * 0.08, state.ball.ownerId, false, rt, soa);
        const y = minYOfMesh(testRig.root);
        if (y < worstPoseY) worstPoseY = y;
      }
    }
  }
  assert.ok(worstPoseY >= 0.095, `All animation pose cleats must stay >= 0.095m above grass (got ${worstPoseY.toFixed(4)}m)`);
});

test('3. Close foot-aligned dribbling during cuts & no dribbling out to touchline throw-in', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  for (const pl of state.players) {
    if (pl.role !== PlayerRole.GK) pl.pos = { x: pl.team === TeamSide.HOME ? -50 : 50, y: 0, z: -30 };
  }

  const dribbler = state.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 10)!;
  state.controlledPlayerId = dribbler.id;
  dribbler.pos = { x: 0, y: 0, z: PITCH_HALF_W - 2.4 };
  dribbler.vel = { x: 2.0, y: 0, z: 4.5 };
  dribbler.facing = Math.atan2(4.5, 2.0);
  dribbler.pelvisYaw = dribbler.facing;
  dribbler.trapTimer = 0;
  state.ball.ownerId = dribbler.id;
  state.ball.pos = { x: dribbler.pos.x + 0.15, y: BALL_RADIUS, z: dribbler.pos.z + 0.35 };
  state.ball.vel = { x: 2.0, y: 0, z: 4.5 };

  // Cut sharply toward touchline then inward: ball must stay attached & inside PITCH_HALF_W
  let wentOutForThrow = false;
  for (let i = 0; i < 45; i++) {
    stepMatchEngine(state, makeInput({ moveX: 0.6, moveZ: 0.8, sprintHeld: false }), 1 / 60);
    if (Math.abs(state.ball.pos.z) > PITCH_HALF_W + 0.05 || (state.stats.lastEventBanner ?? '').includes('Throw-In')) {
      wentOutForThrow = true;
    }
  }
  assert.equal(wentOutForThrow, false, 'Dribbler must cushion ball in-bounds instead of dribbling out for throw-in');

  // Sharp cut alignment check in open midfield
  dribbler.pos = { x: 0, y: 0, z: 0 };
  dribbler.vel = { x: 4.5, y: 0, z: 0 };
  dribbler.facing = 0;
  dribbler.pelvisYaw = 0;
  state.ball.ownerId = dribbler.id;
  state.ball.pos = { x: 0.42, y: BALL_RADIUS, z: 0 };
  state.ball.vel = { x: 4.5, y: 0, z: 0 };
  let maxDist = 0;
  for (let i = 0; i < 40; i++) {
    const moveZ = i < 20 ? 0.35 : 0.95;
    const moveX = i < 20 ? 0.94 : 0.31;
    stepMatchEngine(state, makeInput({ moveX, moveZ, sprintHeld: false }), 1 / 60);
    const d = Math.hypot(state.ball.pos.x - dribbler.pos.x, state.ball.pos.z - dribbler.pos.z);
    if (d > maxDist) maxDist = d;
  }
  assert.ok(maxDist < 0.95, `Ball must remain tightly aligned with feet through cuts (maxDist=${maxDist.toFixed(2)}m)`);
});

test('4. Sprinting player collects ball right next to feet without missing + sharp carrier & off-ball turns', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  for (const pl of state.players) {
    if (pl.role !== PlayerRole.GK) pl.pos = { x: pl.team === TeamSide.HOME ? -50 : 50, y: 0, z: -30 };
  }
  const runner = state.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 11)!;
  state.controlledPlayerId = runner.id;
  runner.pos = { x: 0, y: 0, z: 0 };
  runner.vel = { x: 7.4, y: 0, z: 0 };
  runner.facing = 0;
  runner.pelvisYaw = 0;
  runner.isSprinting = true;
  // Slightly lateral ball right beside sprinting feet while stride swings
  state.ball.ownerId = null;
  state.ball.lastTouchTeam = TeamSide.AWAY;
  state.ball.lastTouchPlayerId = 'AWAY_4';
  state.ball.pos = { x: 0.32, y: BALL_RADIUS, z: 0.42 };
  state.ball.vel = { x: 1.5, y: 0, z: -0.4 };

  for (let i = 0; i < 4; i++) {
    stepMatchEngine(state, makeInput({ moveX: 1, moveZ: 0, sprintHeld: true }), 1 / 60);
    if (state.ball.ownerId === runner.id) break;
  }
  assert.equal(state.ball.ownerId, runner.id, 'Sprinting player must collect ball right next to their feet without running past it');

  // Verify sharp off-ball and carrier turn responsiveness
  const rt = getOrCreateRealismRuntime(state);
  const pTurn = state.players[8];
  const slot = getPlayerSlot(pTurn);
  rt.isBallCarrier22[slot] = 0;
  pTurn.pos = { x: 0, y: 0, z: 0 };
  pTurn.vel = { x: 6.5, y: 0, z: 0 };
  pTurn.pelvisYaw = 0;
  pTurn.facing = 0;
  for (let i = 0; i < 16; i++) {
    stepForceDrivenPlayerLocomotion(pTurn, 0, 1, 8.2, Math.PI * 0.5, 1 / 60);
  }
  const newHeading = Math.atan2(pTurn.vel.z, pTurn.vel.x);
  assert.ok(newHeading > 0.72, `Off-ball sharp 90-deg cut must redirect crisply in 0.27s (heading=${(newHeading * 57.3).toFixed(1)} deg)`);
});

test('5. Passing ball near player triggers outstretched leg reach or aerial jump interception', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;

  const waistInterceptor = state.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 8)!;
  waistInterceptor.pos = { x: 0, y: 0, z: 0 };
  waistInterceptor.vel = { x: 0, y: 0, z: 0 };
  state.ball.ownerId = null;
  state.ball.lastTouchPlayerId = 'AWAY_6';
  state.ball.pos = { x: -1.4, y: 1.92, z: 0.55 };
  state.ball.vel = { x: 11.0, y: 0.2, z: 0 };
  stepNearbyBallCatchAndJumpLungeZeroGC(state, 1 / 60);
  assert.ok(waistInterceptor.jumpVelY >= 2.2, `High/chest passing ball nearby must trigger athletic jump (jumpVelY=${waistInterceptor.jumpVelY.toFixed(2)})`);

  const legReacher = state.players.find((p) => p.team === TeamSide.AWAY && p.shirtNumber === 6)!;
  legReacher.pos = { x: 15, y: 0, z: 0 };
  legReacher.vel = { x: 0, y: 0, z: 0 };
  state.ball.lastTouchPlayerId = 'HOME_8';
  state.ball.pos = { x: 13.7, y: 0.35, z: 0.74 };
  state.ball.vel = { x: 10.5, y: 0, z: 0 };
  stepNearbyBallCatchAndJumpLungeZeroGC(state, 1 / 60);
  assert.equal(legReacher.animAction, PlayerAnimAction.LIGHT_TACKLE, 'Low/shin passing ball nearby must trigger outstretched leg reach');
});

test('6. AI ball-carrier slows down & scans instead of running mindlessly into a blocking defender', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const rt = getOrCreateRuntime(state);
  const carrier = state.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 10)!;
  carrier.pos = { x: 5, y: 0, z: 0 };
  carrier.vel = { x: 4.5, y: 0, z: 0 };
  carrier.facing = 0;
  carrier.pelvisYaw = 0;
  state.ball.ownerId = carrier.id;
  state.ball.pos = { x: 5.4, y: BALL_RADIUS, z: 0 };

  const blocker = state.players.find((p) => p.team === TeamSide.AWAY && p.shirtNumber === 6)!;
  blocker.pos = { x: 7.4, y: 0, z: 0.2 };
  blocker.vel = { x: -1.5, y: 0, z: 0 };

  const dec = evaluateCreativeCarrierAction(carrier, state, rt, 2.41, blocker, 1 / 60, true);
  assert.equal(dec.wantSprint, false, 'Blocked carrier with defender right in front must NOT blindly sprint');
  assert.ok(dec.desiredSpeedScale <= 0.55, `Blocked carrier must check speed & scan (speedScale=${dec.desiredSpeedScale.toFixed(2)})`);
});

test('7. Passes zip crisply instead of slow-rolling to defenders', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const passer = state.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 8)!;
  passer.pos = { x: -10, y: 0, z: 0 };
  passer.facing = 0;
  passer.pelvisYaw = 0;
  state.ball.ownerId = passer.id;
  state.ball.pos = { x: -9.6, y: BALL_RADIUS, z: 0 };

  performBallAction(state, passer, ActionType.LOW_PASS, 1, 0, 0.35);
  const shortPassSpd = Math.hypot(state.ball.vel.x, state.ball.vel.z);
  assert.ok(shortPassSpd >= 12.0, `Even light short passes must travel crisply >= 12 m/s (got ${shortPassSpd.toFixed(2)} m/s)`);

  state.ball.ownerId = passer.id;
  state.ball.pos = { x: -9.6, y: BALL_RADIUS, z: 0 };
  performBallAction(state, passer, ActionType.LOW_PASS, 1, 0, 0.85);
  const drivenPassSpd = Math.hypot(state.ball.vel.x, state.ball.vel.z);
  assert.ok(drivenPassSpd >= 20.5, `Driven passes must zip crisply >= 20.5 m/s (got ${drivenPassSpd.toFixed(2)} m/s)`);
});
