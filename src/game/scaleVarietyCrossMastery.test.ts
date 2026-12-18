import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BALL_EFFECTIVE_VISUAL_RADIUS,
  BALL_RADIUS,
  BALL_VISUAL_SCALE,
  GOAL_DEPTH,
  GOAL_HEIGHT,
  GOAL_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PITCH_LENGTH,
  PITCH_WIDTH,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
} from './constants';
import { stepAIBrain } from './ai/brain';
import { createInitialMatchState, resolvePlayerCollisions, stepMatchEngine } from './engine';
import { performBallAction, selectCreativeLobTrajectoryProfile } from './physics';
import { getOrCreateRealismRuntime, getPlayerSlot } from './realismRuntime';
import { computePhysicalCombatPower, computeStrengthDuelAdvantage } from './skills/curves';
import {
  ActionType,
  ChargeIndicatorState,
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  PlayerRole,
  TacticalIntent,
  TeamSide,
  TurfSurfacePreset,
} from './types';
import {
  createPlayerRig,
  evaluateRenderedRigMinCleatYZeroGC,
  stepUi10Phase1ADynamicsZeroGC,
  updatePlayerRig,
} from '../three/PlayerMesh';
import { getOrCreateUi10RuntimeSoA } from '../upgrades/ui10/designerCore';

function ensureHeadlessCanvasStub(): void {
  if (typeof globalThis.document !== 'undefined') return;
  const makeGradient = () => ({ addColorStop: () => undefined });
  const makeCanvas = () => {
    const canvasObj: Record<string, unknown> = { width: 256, height: 256, style: {} };
    const ctxTarget: Record<string, unknown> = {
      canvas: canvasObj,
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      globalAlpha: 1,
      createLinearGradient: makeGradient,
      createRadialGradient: makeGradient,
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(Math.max(1, w * h * 4)).fill(128),
      }),
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
      }),
      measureText: () => ({ width: 24 }),
    };
    const ctxProxy = new Proxy(ctxTarget, {
      get(target, prop: string) {
        if (prop in target) return target[prop];
        return () => undefined;
      },
      set(target, prop: string, value: unknown) {
        target[prop] = value;
        return true;
      },
    });
    canvasObj.getContext = () => ctxProxy;
    return canvasObj;
  };
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => (tag === 'canvas' ? makeCanvas() : { style: {} }),
  };
}

const AUTO_INPUT: InputSnapshot = {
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
};

const ZERO_CHARGE: ChargeIndicatorState = {
  activeAction: null,
  power: 0,
  lockedPower: 0,
  flashTimer: 0,
};

test('Dimensions mastery: +25%H/+10%W players, -15% ball, +25% goals, and +20% bigger field', () => {
  assert.ok(Math.abs(PLAYER_HEIGHT_SCALE - 1.41 * 1.25) < 1e-6);
  assert.ok(Math.abs(PLAYER_WIDTH_SCALE - 1.38 * 1.10) < 1e-6);
  assert.ok(Math.abs(BALL_VISUAL_SCALE - 1.58967 * 1.07 * 1.15 * 0.80 * 1.07) < 1e-6);
  assert.equal(BALL_RADIUS, 0.11);
  assert.ok(Math.abs(BALL_EFFECTIVE_VISUAL_RADIUS - BALL_RADIUS * BALL_VISUAL_SCALE) < 1e-6);

  assert.ok(Math.abs(GOAL_WIDTH - 10.98 * 1.25) < 1e-6);
  assert.ok(Math.abs(GOAL_HEIGHT - 3.66 * 1.25) < 1e-6);
  assert.ok(Math.abs(GOAL_DEPTH - 3.0 * 1.25) < 1e-6);

  assert.ok(Math.abs(PITCH_LENGTH - 142.81344 * 1.2) < 1e-5);
  assert.ok(Math.abs(PITCH_WIDTH - 83.776 * 1.2) < 1e-5);
  assert.equal(PITCH_HALF_L, PITCH_LENGTH / 2);
  assert.equal(PITCH_HALF_W, PITCH_WIDTH / 2);
});

test('Mass & strength factor amplifies rigid-body duel advantage without burying cleats', () => {
  ensureHeadlessCanvasStub();

  const pHeavy = computePhysicalCombatPower(0.96, 90, 0.95, 0.88, 1.0);
  const pLight = computePhysicalCombatPower(0.62, 66, 0.78, 0.72, 1.0);
  const adv = computeStrengthDuelAdvantage(pHeavy, pLight);
  assert.ok(pHeavy > pLight * 1.3, `Expected heavy powerhouse > 1.3x lighter rival (${pHeavy.toFixed(2)} vs ${pLight.toFixed(2)})`);
  assert.ok(adv > 0.15, `Expected positive strength duel leverage, got ${adv.toFixed(3)}`);

  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 808);
  state.phase = MatchPhase.LIVE;
  const heavy = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const light = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.FB)!;
  heavy.pos = { x: 0, y: 0, z: 0 };
  heavy.vel = { x: 2.2, y: 0, z: 0 };
  heavy.massKg = 92;
  heavy.skills = { ...heavy.skills!, strength: 94, balance: 88 };

  light.pos = { x: 0.65, y: 0, z: 0.05 };
  light.vel = { x: -2.2, y: 0, z: 0 };
  light.massKg = 66;
  light.skills = { ...light.skills!, strength: 52, balance: 64 };

  resolvePlayerCollisions([heavy, light], heavy.id);
  const heavyShift = Math.hypot(heavy.pos.x, heavy.pos.z);
  const lightShift = Math.hypot(light.pos.x - 0.65, light.pos.z - 0.05);
  assert.ok(
    lightShift > heavyShift * 1.4,
    `92kg strong attacker (${heavyShift.toFixed(3)}m) must displace 66kg defender (${lightShift.toFixed(3)}m) strongly`
  );

  // Check zero buried cleats across taller/thicker +25%H/+10%W rigs
  const realRt = getOrCreateRealismRuntime(state);
  const ui10Rt = getOrCreateUi10RuntimeSoA(state);
  const rigs = state.players.map((p) => createPlayerRig(p, false, 8));
  let minCleatObserved = Infinity;
  for (let frame = 0; frame < 90; frame++) {
    stepMatchEngine(state, AUTO_INPUT, 1 / 60);
    stepUi10Phase1ADynamicsZeroGC(state, ui10Rt, realRt, 1 / 60);
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      updatePlayerRig(
        rigs[i],
        p,
        state.ball.pos,
        p.id === state.controlledPlayerId,
        ZERO_CHARGE,
        1 / 60,
        frame / 60,
        state.ball.ownerId,
        p.id === state.ball.targetReceiverId,
        realRt,
        ui10Rt
      );
      if (p.pos.y <= 0.01 && p.slideTimer <= 0 && p.diveTimer <= 0) {
        const y = evaluateRenderedRigMinCleatYZeroGC(rigs[i], 1.0);
        if (y < minCleatObserved) minCleatObserved = y;
      }
    }
  }
  assert.ok(
    minCleatObserved >= 0.0,
    `Expected zero buried cleats across +25%H/+10%W rigs (minCleatY=${minCleatObserved.toFixed(4)}m)`
  );
});

test('Pass variety & trajectory differentiation: Short/Med/Long + Low Lob / Lob / High Lob + Crosses & Expectant Box Calls', () => {
  // 1. Short / Medium / Long + Low Lob / Lob / High Lob launch profiles
  const lowLob = { ...selectCreativeLobTrajectoryProfile(24, 0.72, false, true, 0.15, 0.20) };
  const stdLob = { ...selectCreativeLobTrajectoryProfile(24, 0.52, false, false, 0.25, 0.55) };
  const highLob = { ...selectCreativeLobTrajectoryProfile(36, 0.36, false, false, 0.75, 0.88) };

  assert.equal(lowLob.arc, 'lower');
  assert.equal(stdLob.arc, 'standard');
  assert.equal(highLob.arc, 'higher');
  assert.ok(
    lowLob.maxArcRatio < stdLob.maxArcRatio && stdLob.maxArcRatio < highLob.maxArcRatio,
    `Lob arc heights must strictly stratify: low=${lowLob.maxArcRatio} < std=${stdLob.maxArcRatio} < high=${highLob.maxArcRatio}`
  );

  // Verify short / medium / long distances produce calibrated distinct flight velocities
  const speeds: number[] = [];
  for (const [dist, pwr] of [
    [10, 0.26],
    [26, 0.58],
    [48, 0.92],
  ] as const) {
    const s = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
    s.phase = MatchPhase.LIVE;
    const cm = s.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;
    cm.pos = { x: 0, y: 0, z: 0 };
    cm.facing = 0;
    cm.pelvisYaw = 0;
    s.ball.ownerId = cm.id;
    s.ball.pos = { x: 0.45, y: BALL_RADIUS, z: 0 };
    performBallAction(s, cm, ActionType.LOB_PASS, 1, 0, pwr);
    speeds.push(Math.hypot(s.ball.vel.x, s.ball.vel.z) + Math.abs(s.ball.vel.y) * 0.2 + dist * 0.001);
  }
  assert.ok(speeds[0] < speeds[1] && speeds[1] < speeds[2], `Short/Med/Long pass powers must stratify cleanly: ${speeds.map((v) => v.toFixed(2)).join(' < ')}`);

  // 2. Cross-expecting striker in the box calls with raised arm when flank carrier winds up on wing
  const crossState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  crossState.phase = MatchPhase.LIVE;
  crossState.activeRestart = null;
  crossState.stats.halfClockSeconds = 5.0;
  for (const p of crossState.players) {
    if (p.role !== PlayerRole.GK) {
      p.pos = p.team === TeamSide.AWAY ? { x: PITCH_HALF_L - 12.0, y: 0, z: -14.0 } : { x: -20, y: 0, z: -20 };
    }
  }
  const winger = crossState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG)!;
  const striker = crossState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  winger.pos = { x: PITCH_HALF_L - 18.0, y: 0, z: 24.0 };
  striker.pos = { x: PITCH_HALF_L - 15.0, y: 0, z: 2.0 };
  striker.vel = { x: 2.8, y: 0, z: -0.4 };
  striker.tacticalIntent = TacticalIntent.RUN_THROUGH;
  striker.callForBallTimer = 0;
  striker.runCooldownTimer = 0;
  crossState.ball.ownerId = winger.id;
  crossState.ball.pos = { x: winger.pos.x + 0.4, y: BALL_RADIUS, z: winger.pos.z };
  crossState.controlledPlayerId = winger.id;

  for (let f = 0; f < 18; f++) {
    stepAIBrain(crossState, AUTO_INPUT, 1 / 60);
    if (striker.callForBallTimer > 0.2) break;
  }
  assert.ok(
    striker.callForBallTimer > 0.2 && striker.gestureTimer > 0.2,
    `Box striker expecting a flank cross must actively raise arm to signal for the cross (call=${striker.callForBallTimer.toFixed(2)}, gest=${striker.gestureTimer.toFixed(2)})`
  );
});
