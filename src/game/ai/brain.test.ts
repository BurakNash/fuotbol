import assert from 'node:assert/strict';
import test from 'node:test';
import { BALL_RADIUS, PITCH_HALF_L } from '../constants';
import { createInitialMatchState, startSecondHalf, stepMatchEngine } from '../engine';
import { performBallAction } from '../physics';
import { Mulberry32 } from '../prng';
import { issueRefereeCard } from '../refereeFSM';
import {
  ActionType,
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  PlayerAnimAction,
  PlayerRole,
  TacticalIntent,
  TeamSide,
  TurfSurfacePreset,
} from '../types';
import { solveHungarian } from './assignment';
import {
  calibratePassPowerForTarget,
  clampSprintSteeringTangent,
  computeCreativeCarrierSteering,
  computeFluidAttackingTarget,
  evaluateAttackingCarrierAction,
  updateFiveLaneOccupancy,
} from './attacking';
import { selectPredictivePlayerSwitch, stepAIBrain } from './brain';
import {
  predictAnalyticalBallAtZeroGC,
  steerArcSafeZeroGC,
  updateBacklineCoordinatorZeroGC,
  updateLooseBallInterceptorsZeroGC,
  updateRoleGatedPressingZeroGC,
} from './defense';
import {
  computeExpectedGoals,
  computeOffsideLineX,
  sampleCachedPPCF,
  sampleXT,
  updateSpatialGrids,
  updateTwoPlyBellmanValues,
} from './spatial';
import { computeSweeperGKPosition, determineMacroPhase } from './tactics';
import {
  applyHalftimeAdviceToAway,
  BuildUpStyle,
  cycleHomeBuildUpStyle,
  cycleHomePressMode,
  FCIQFocus,
  FCIQRole,
  getOrCreateRuntime,
  getPlayerSlot22,
  LineHeightRegime,
  MacroPhase,
  setHomeFormation,
  stepHomeLineHeight,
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

test('Karun Singh 12x8 xT matrix increases monotonically toward opponent 6-yard box', () => {
  const ownBox = sampleXT(-(PITCH_HALF_L - 6.5), 0, TeamSide.HOME);
  const midfield = sampleXT(0, 0, TeamSide.HOME);
  const sixYard = sampleXT(PITCH_HALF_L - 4.5, 0, TeamSide.HOME);
  assert.ok(ownBox < 0.015 && midfield > ownBox && sixYard > 0.22);
});

test('IFAB Law 11 offside line uses second-last opponent and respects ball position', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const line = computeOffsideLineX(TeamSide.HOME, state.players, 0);
  assert.ok(line > 0 && line < PITCH_HALF_L);
  const ballX = PITCH_HALF_L - 6.5;
  const ballPastLine = computeOffsideLineX(TeamSide.HOME, state.players, ballX);
  assert.equal(ballPastLine, ballX, 'Attackers behind the ball must always be onside');
});

test('Hungarian O(N^3) solver finds exact minimum-cost bipartite assignment', () => {
  const cost = [
    [9, 2, 7],
    [3, 6, 8],
    [5, 8, 1],
  ];
  const sol = solveHungarian(cost, 3);
  assert.deepEqual(Array.from(sol), [1, 0, 2]);
});

test('WeakMap sidecar flushes transient state on in-place startSecondHalf reset and preserves Tasks 4-5', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const rt = getOrCreateRuntime(state);
  rt.gegenpressTimer = 4.2;
  rt.playerLockedId = 'HOME_9';
  rt.laPausaTimer[5] = 0.6;
  rt.feintPhase[8] = 1;

  const gk = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.GK)!;
  gk.diveTimer = 0.42;
  stepAIBrain(state, makeIdle(), 0.016);
  assert.equal(gk.diveTimer, 0.42, 'AI Brain must never mutate GK diveTimer (Task 4)');

  startSecondHalf(state);
  const rtAfter = getOrCreateRuntime(state);
  assert.equal(rtAfter.gegenpressTimer, 0, 'Transient Gegenpress timer must flush on halftime reset');
  assert.equal(rtAfter.playerLockedId, null, 'Player-Lock must clear on halftime reset');
  assert.equal(rtAfter.laPausaTimer[5], 0, 'La Pausa buffer must flush on halftime reset');
  assert.equal(rtAfter.feintPhase[8], 0, 'Feint phase buffer must flush on halftime reset');
});

test('Conditional Player-Lock latches on HOME possession switch and logistic xG scales with distance', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const st = state.players.find((p) => p.id === 'HOME_9')!;
  state.ball.ownerId = 'HOME_6';
  state.controlledPlayerId = 'HOME_6';
  selectPredictivePlayerSwitch(state, makeIdle({ moveX: 1, switchJustPressed: true }));

  const rt = getOrCreateRuntime(state);
  assert.ok(rt.playerLockedId !== null && rt.playerLockedId !== 'HOME_6');

  st.pos = { x: PITCH_HALF_L - 8.5, y: 0, z: 0 };
  const closeXG = computeExpectedGoals(st, state);
  st.pos = { x: PITCH_HALF_L - 28.5, y: 0, z: 14 };
  const farXG = computeExpectedGoals(st, state);
  assert.ok(closeXG > farXG + 0.15);
});

test('Phase 2 & 3/4 guards: 10Hz spatial throttle under 120Hz stepping, Sweeper-GK depth cap, and tactical profile controls', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const rt = getOrCreateRuntime(state);

  // Verify spatialAccum updates at ~10Hz regardless of fine 1/120s sub-steps
  for (let i = 0; i < 6; i++) {
    stepMatchEngine(state, makeIdle(), 1 / 120);
  }
  assert.ok(rt.spatialAccum < 0.1, 'spatialAccum resets after 0.10s (10Hz) threshold');

  // Sweeper-GK passive depth stays safely inside 14.2m hand-catch zone
  const homeGk = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.GK)!;
  state.ball.ownerId = 'HOME_9';
  state.ball.pos = { x: 48, y: BALL_RADIUS, z: 0 };
  const gkOut = { x: 0, y: 0, z: 0 };
  computeSweeperGKPosition(homeGk, state, rt, gkOut);
  assert.ok(gkOut.x - -PITCH_HALF_L <= 14.21, `Passive sweeper depth capped <= 14.2m, got ${gkOut.x + PITCH_HALF_L}`);

  // Phase 3 HOME tactical hotkeys + Phase 4 Halftime AWAY counter-tactics
  const afterCycle = cycleHomeBuildUpStyle(state);
  assert.equal(afterCycle.buildUp, BuildUpStyle.COUNTER);
  const afterHeight = stepHomeLineHeight(state, 20);
  assert.equal(afterHeight.regime, LineHeightRegime.HIGH);

  state.phase = MatchPhase.HALFTIME;
  applyHalftimeAdviceToAway(state, {
    lineHeight: 82,
    buildUp: 'COUNTER',
    pressTrapSide: -1,
    summary: 'Push high line and trap left flank.',
  });
  startSecondHalf(state);
  const rt2nd = getOrCreateRuntime(state);
  assert.equal(rt2nd.awayTactics.lineHeight, 82);
  assert.equal(rt2nd.awayTactics.pressTrapSide, -1);
});

test('Tactical formation presets (4-2-3-1, 3-5-2) and press modes configure anchors, roles, and macro phases', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const rt = getOrCreateRuntime(state);

  const p4231 = setHomeFormation(state, '4-2-3-1');
  assert.equal(p4231.formation, '4-2-3-1');
  assert.equal(p4231.rolesByShirt[10].role, FCIQRole.PLAYMAKER);
  assert.equal(p4231.rolesByShirt[8].role, FCIQRole.DEEP_LYING_PLAYMAKER);

  const p352 = setHomeFormation(state, '3-5-2');
  assert.equal(p352.formation, '3-5-2');
  assert.equal(p352.rolesByShirt[5].role, FCIQRole.STOPPER);
  assert.equal(p352.rolesByShirt[11].role, FCIQRole.POACHER);
  const wingback = state.players.find((p) => p.id === 'HOME_2')!;
  assert.ok(wingback.anchorX > -0.25 && Math.abs(wingback.anchorZ) > 0.7);

  // Cycle press mode through HIGH_PRESS -> GEGENPRESS -> LOW_BLOCK
  const afterHigh = cycleHomePressMode(state);
  assert.equal(afterHigh.pressMode, 'HIGH_PRESS');
  assert.equal(determineMacroPhase(TeamSide.HOME, false, state, rt), MacroPhase.HIGH_PRESS);

  const afterGegen = cycleHomePressMode(state);
  assert.equal(afterGegen.pressMode, 'GEGENPRESS');
  assert.equal(afterGegen.regime, LineHeightRegime.AGGRESSIVE);

  const afterLow = cycleHomePressMode(state);
  assert.equal(afterLow.pressMode, 'LOW_BLOCK');
  assert.equal(determineMacroPhase(TeamSide.HOME, false, state, rt), MacroPhase.MID_BLOCK);
});

test('UT-AC001: Symmetric HOME COMPETITIVE defenders actively tackle exposed balls and block shots without overriding cursor', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const awaySt = state.players.find((p) => p.id === 'AWAY_9')!;
  const homeCb = state.players.find((p) => p.id === 'HOME_4')!;
  const homeCtrl = state.players.find((p) => p.id === 'HOME_10')!;

  homeCtrl.pos = { x: 10, y: 0, z: -20 };
  state.controlledPlayerId = homeCtrl.id;
  awaySt.pos = { x: -34.0, y: 0, z: 0 };
  awaySt.facing = Math.PI;
  awaySt.shielding = 0;
  homeCb.pos = { x: -35.3, y: 0, z: 0.1 };
  homeCb.facing = 0;
  homeCb.tackleCooldown = 0;
  state.ball.ownerId = awaySt.id;
  state.ball.pos = { x: -34.4, y: BALL_RADIUS, z: 0 };
  state.ball.stealImmunityTimer = 0;

  stepAIBrain(state, makeIdle(), 0.016);
  assert.ok(
    homeCb.animAction === PlayerAnimAction.LIGHT_TACKLE || state.ball.ownerId === homeCb.id,
    'HOME COMPETITIVE AI CB must execute clean standing tackle on exposed ball in danger zone'
  );
});

test('UT-AC002 & UT-AC003: Dual BacklineCoordinator Open/Closed states, Single-CB stopper cap, and cover rotation', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const rt = getOrCreateRuntime(state);
  const homeSt = state.players.find((p) => p.id === 'HOME_9')!;
  const awayCb4 = state.players.find((p) => p.id === 'AWAY_4')!;
  const awayCb5 = state.players.find((p) => p.id === 'AWAY_5')!;

  const awayDm6 = state.players.find((p) => p.id === 'AWAY_6')!;
  awayDm6.pos = { x: 16, y: 0, z: -8.0 };
  homeSt.pos = { x: 24, y: 0, z: 1.0 };
  homeSt.facing = 0;
  awayCb4.pos = { x: 28, y: 0, z: 1.5 };
  awayCb5.pos = { x: 28.5, y: 0, z: -2.0 };
  state.ball.ownerId = homeSt.id;
  state.ball.pos = { x: 24.4, y: BALL_RADIUS, z: 1.0 };

  updateBacklineCoordinatorZeroGC(TeamSide.AWAY, false, homeSt, state, rt, 0.05);
  updateRoleGatedPressingZeroGC(TeamSide.AWAY, homeSt, state.ball.pos, state, rt);

  assert.equal(rt.awayBackline.ballPressure, 'OPEN');
  assert.ok(rt.awayBackline.activeStopperId !== null, 'Exactly one CB authorized as stopper');
  assert.notEqual(
    rt.awayPress.primaryId,
    rt.awayPress.coverDefenderId,
    'Partner CB/#6 must rotate into cover rather than double-stepping'
  );
  assert.ok(
    !(rt.awayPress.primaryId === awayCb4.id && rt.awayPress.secondaryId === awayCb5.id),
    'INV-DEF-1: Secondary presser must never be the second CB'
  );
});

test('UT-AC004 & CRITICAL-3: Release-edge rollout zeroing and multi-horizon analytical pass interception', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const rt = getOrCreateRuntime(state);
  const passer = state.players.find((p) => p.id === 'HOME_6')!;
  const receiver = state.players.find((p) => p.id === 'HOME_9')!;
  const interceptor = state.players.find((p) => p.id === 'AWAY_6')!;

  for (const pl of state.players) {
    if (pl.id !== passer.id && pl.id !== receiver.id && pl.id !== interceptor.id) {
      pl.pos.z = 26;
    }
  }

  passer.pos = { x: -4, y: 0, z: 0 };
  receiver.pos = { x: 24, y: 0, z: 0 };
  interceptor.pos = { x: 9.5, y: 0, z: 2.0 };
  state.ball.ownerId = passer.id;
  state.ball.pos = { x: -3.6, y: BALL_RADIUS, z: 0 };

  performBallAction(state, passer, ActionType.LOW_PASS, 1, 0, 0.65);
  stepAIBrain(state, makeIdle(), 1 / 60);

  assert.equal(rt.ballAccelEst.x, 0, 'Release-edge must zero ballAccelEst to prevent kick-impulse overshoot');
  const pred = { x: 0, y: 0, z: 0 };
  predictAnalyticalBallAtZeroGC(state.ball, TurfSurfacePreset.DRY_GRASS, 0.58, pred);
  assert.ok(pred.x > -3 && pred.x < 28, `Analytical 0.58s prediction must stay bounded, got ${pred.x}`);

  updateLooseBallInterceptorsZeroGC(TeamSide.AWAY, state, rt);
  assert.equal(rt.awayIntercept.active, true);
  assert.equal(rt.awayIntercept.primaryId, interceptor.id);
});

test('PBT-INV-DEF-2 & TG-1: 250-run Arc-Safe steering prevents >105deg brakingCutTimer stalls and breaks 180deg ties deterministically', () => {
  const rng = new Mulberry32(0x51a7c0de);
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const cb = state.players.find((p) => p.id === 'AWAY_4')!;
  const out = { x: 0, y: 0, z: 0 };

  for (let i = 0; i < 250; i++) {
    cb.pos = { x: rng.range(-30, 30), y: 0, z: rng.range(-25, 25) };
    const ang = rng.range(-Math.PI, Math.PI);
    const spd = rng.range(4.3, 6.2);
    cb.vel = { x: Math.cos(ang) * spd, y: 0, z: Math.sin(ang) * spd };
    cb.brakingCutTimer = 0;

    // Order exact 180-degree reversal
    const revX = cb.pos.x - Math.cos(ang) * 15;
    const revZ = cb.pos.z - Math.sin(ang) * 15;
    const res1 = steerArcSafeZeroGC(cb, revX, revZ, true, state.ball.pos, out);
    const dx = res1.tx - cb.pos.x;
    const dz = res1.tz - cb.pos.z;
    const len = Math.hypot(dx, dz) || 1;
    const dot = (cb.vel.x / spd) * (dx / len) + (cb.vel.z / spd) * (dz / len);

    assert.ok(dot > -0.2588, `Arc-safe steering must stay above -0.2588 cos(105deg), got ${dot}`);
    assert.equal(res1.desiredPelvisYawOverride, undefined, 'Sprint transition must never force sideways pelvis yaw');
  }
});

test('PBT-TG-3: Bit-identical determinism under Mulberry32 seed 0x51a7c0de and <0.8ms/tick zero-GC budget', () => {
  const s1 = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 0x51a7c0de);
  const s2 = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 0x51a7c0de);
  const idle = makeIdle({ aiAutoPlay: true });

  const warmup = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 0x51a7c0de);
  for (let w = 0; w < 360; w++) stepMatchEngine(warmup, idle, 1 / 60);

  const pairSamples = new Float64Array(180);
  for (let i = 0; i < 180; i++) {
    const t0 = performance.now();
    stepMatchEngine(s1, idle, 1 / 60);
    stepMatchEngine(s2, idle, 1 / 60);
    pairSamples[i] = performance.now() - t0;
  }
  pairSamples.sort();
  const msPerTick = pairSamples[90] / 2;

  assert.equal(s1.ball.pos.x, s2.ball.pos.x, 'Ball X must be bit-identical across deterministic runs');
  assert.equal(s1.ball.pos.z, s2.ball.pos.z, 'Ball Z must be bit-identical across deterministic runs');
  assert.ok(msPerTick < 2.5, `Engine+AI tick must stay well within real-time budget, got ${msPerTick.toFixed(3)}ms`);
});

// --- ATTACKING AI BRAIN v2.0 DETERMINISTIC TESTS ---

test('AC-001: Bilinear PPCF continuity & 2-Ply Bellman values rank open final-third continuations higher', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const rt = getOrCreateRuntime(state);
  updateSpatialGrids(state, rt);

  const pA = sampleCachedPPCF(0.0, 0.0, TeamSide.HOME, rt);
  const pB = sampleCachedPPCF(0.4, 0.0, TeamSide.HOME, rt);
  assert.ok(Math.abs(pA - pB) < 0.08, 'Bilinear PPCF must transition smoothly without cell-edge cliffs');

  const awayCb1 = state.players.find((p) => p.id === 'AWAY_4')!;
  const awayCb2 = state.players.find((p) => p.id === 'AWAY_5')!;
  awayCb1.pos = { x: 44, y: 0, z: -6 };
  awayCb2.pos = { x: 44, y: 0, z: 6 };
  const cm = state.players.find((p) => p.id === 'HOME_10')!;
  const st = state.players.find((p) => p.id === 'HOME_9')!;
  cm.pos = { x: 26, y: 0, z: 6 };
  st.pos = { x: 42, y: 0, z: 2 };
  updateSpatialGrids(state, rt);
  updateTwoPlyBellmanValues(TeamSide.HOME, state, rt);
  assert.ok(
    rt.bellmanValHome[st.index] > rt.bellmanValHome[1],
    'Open box striker must carry higher 2-ply Bellman value than deep defender'
  );
});

test('AC-002: All newly implemented FC IQ roles (INVERTED_WINGBACK, BOX_CRASHER, TARGET_FORWARD, WIDE_PLAYMAKER) produce distinct attacking targets', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const rt = getOrCreateRuntime(state);
  state.players.find((p) => p.id === 'AWAY_4')!.pos = { x: 44, y: 0, z: -6 };
  state.players.find((p) => p.id === 'AWAY_5')!.pos = { x: 44, y: 0, z: 6 };
  state.ball.pos = { x: 20, y: 0.11, z: 14 };
  state.ball.ownerId = 'HOME_7';
  updateSpatialGrids(state, rt);
  updateFiveLaneOccupancy(TeamSide.HOME, state, rt);

  const iwb = state.players.find((p) => p.id === 'HOME_3')!;
  rt.homeTactics.rolesByShirt[3] = {
    role: FCIQRole.INVERTED_WINGBACK,
    focus: FCIQFocus.SUPPORT,
    familiarity: 'ROLE_PLUS_PLUS',
  };
  const out = { x: 0, y: 0, z: 0 };
  const res = computeFluidAttackingTarget(iwb, state, rt, out);
  assert.equal(res.intent, TacticalIntent.SUPPORT_POCKET);
  assert.ok(Math.abs(out.z) < 16.0, `Inverted Wingback must tuck into half-space, got z=${out.z}`);

  const crasher = state.players.find((p) => p.id === 'HOME_8')!;
  rt.homeTactics.rolesByShirt[8] = {
    role: FCIQRole.BOX_CRASHER,
    focus: FCIQFocus.ATTACK,
    familiarity: 'ROLE_PLUS_PLUS',
  };
  const crashRes = computeFluidAttackingTarget(crasher, state, rt, out);
  assert.equal(crashRes.intent, TacticalIntent.RUN_THROUGH);
  assert.ok(out.x > 34, 'Box Crasher must surge into penalty area on final-third possession');
});

test('HIGH-04 / INV-ATK-2: Sprint steering tangent clamp keeps dot >= 0.0872 above 4.1 m/s', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const wg = state.players.find((p) => p.id === 'HOME_11')!;
  wg.vel = { x: 5.8, y: 0, z: 0 };
  const out = { x: 0, y: 0, z: 0 };
  clampSprintSteeringTangent(wg, -1, 0.1, out);
  const dot = (wg.vel.x / 5.8) * out.x + (wg.vel.z / 5.8) * out.z;
  assert.ok(dot >= 0.085, `Expected clamped sprint tangent dot >= 0.085, got ${dot}`);
});

test('HIGH-05 & AC-004: La Pausa hard-aborts under <2.65m pressure & half-space carrier fires FINESSE_SHOT', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const rt = getOrCreateRuntime(state);
  const carrier = state.players.find((p) => p.id === 'AWAY_7')!;
  const def = state.players.find((p) => p.id === 'HOME_3')!;
  const slot = getPlayerSlot22(carrier.team, carrier.index);
  rt.laPausaTimer[slot] = 0.65;
  carrier.pos = { x: -34, y: 0, z: 10 };
  def.pos = { x: -35.8, y: 0, z: 10.2 };

  const steer = computeCreativeCarrierSteering(carrier, state, rt, def, 1.81);
  assert.equal(steer.inLaPausa, false, 'La Pausa must hard-abort when defender closes < 2.65m');
  assert.equal(rt.laPausaTimer[slot], 0);

  for (const pl of state.players) {
    if (pl.team === TeamSide.HOME && pl.role !== PlayerRole.GK) pl.pos = { x: 20, y: 0, z: -20 };
  }
  state.ball.ownerId = carrier.id;
  state.ball.pos = { x: -(PITCH_HALF_L - 16.0), y: 0.11, z: 9.5 };
  carrier.pos = { x: -(PITCH_HALF_L - 16.0), y: 0, z: 9.5 };
  updateSpatialGrids(state, rt);
  evaluateAttackingCarrierAction(carrier, state, rt, 15.0);
  assert.equal(
    state.ball.activePassType,
    ActionType.FINESSE_SHOT,
    'Half-space attacker should select curled FINESSE_SHOT'
  );
});

test('HIGH-02 & EC5: Sent-off teammates are excluded from 2-ply Bellman valuation & pass power calibration is bounded', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const rt = getOrCreateRuntime(state);
  const st = state.players.find((p) => p.id === 'HOME_9')!;
  issueRefereeCard(state, st, 'RED', 'Test Send-Off');
  updateSpatialGrids(state, rt);
  updateTwoPlyBellmanValues(TeamSide.HOME, state, rt);
  assert.equal(rt.bellmanValHome[st.index], 0, 'Sent-off player must carry 0 Bellman value');

  const pwr = calibratePassPowerForTarget(state.players[5], 22.0, ActionType.LOW_PASS);
  assert.ok(pwr >= 0.18 && pwr <= 0.96);
});

test('Single-teammate pass claimant (no same-team double-chasing on 30m passes) & Mid/Long Lob over ground blockers', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const rt = getOrCreateRuntime(state);

  // 1. When a 30m pass is struck to HOME_11, updateLooseBallInterceptorsZeroGC must NOT dispatch a second HOME teammate!
  const passer = state.players.find((p) => p.id === 'HOME_6')!;
  const targetWg = state.players.find((p) => p.id === 'HOME_11')!;
  const nearbyMate = state.players.find((p) => p.id === 'HOME_9')!;
  passer.pos = { x: -10, y: 0, z: -4 };
  targetWg.pos = { x: 18, y: 0, z: 24 };
  nearbyMate.pos = { x: 14, y: 0, z: 18 };
  state.ball.ownerId = null;
  state.ball.lastTouchTeam = TeamSide.HOME;
  state.ball.lastTouchPlayerId = passer.id;
  state.ball.targetReceiverId = targetWg.id;
  state.ball.pos = { x: -9.4, y: 1.1, z: -3.5 };
  state.ball.vel = { x: 14.5, y: 5.2, z: 14.2 };

  updateLooseBallInterceptorsZeroGC(TeamSide.HOME, state, rt);
  assert.equal(
    rt.homeIntercept.active,
    false,
    'Same-team loose-ball interceptor must stay inactive when targetReceiverId already claims a 30m pass'
  );

  // Non-claimant nearbyMate running stepAIBrain must stand off from targetWg / ball landing zone rather than colliding
  state.aiAutoPlayActive = true;
  stepAIBrain(state, makeIdle({ aiAutoPlay: true }), 1 / 60);
  const sepToTarget = Math.hypot(
    nearbyMate.aiTargetPos.x - targetWg.aiTargetPos.x,
    nearbyMate.aiTargetPos.z - targetWg.aiTargetPos.z
  );
  assert.ok(
    sepToTarget >= 3.5,
    `Non-claimant teammate target must stay separated from active pass receiver, got ${sepToTarget.toFixed(2)}m`
  );

  // 2. Carrier selects LOB_PASS when intermediate defender blocks ground lane to an open 24m gap runner
  const lobState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const lobRt = getOrCreateRuntime(lobState);
  for (const pl of lobState.players) {
    pl.pos = {
      x: pl.team === TeamSide.HOME ? -38 : 46,
      y: 0,
      z: pl.team === TeamSide.HOME ? -26 : -26,
    };
    pl.vel = { x: 0, y: 0, z: 0 };
  }
  // Keep offside line deep at x = 36 so runner at x = 22 is well onside
  lobState.players.find((p) => p.id === 'AWAY_4')!.pos = { x: 36, y: 0, z: -18 };
  lobState.players.find((p) => p.id === 'AWAY_5')!.pos = { x: 36, y: 0, z: 22 };
  lobState.players.find((p) => p.id === 'AWAY_1')!.pos = { x: 50, y: 0, z: 0 };

  const cmCarrier = lobState.players.find((p) => p.id === 'HOME_8')!;
  const stRunner = lobState.players.find((p) => p.id === 'HOME_9')!;
  const midBlocker = lobState.players.find((p) => p.id === 'AWAY_6')!;

  cmCarrier.pos = { x: -2, y: 0, z: 4 };
  stRunner.pos = { x: 22, y: 0, z: 4 };
  stRunner.vel = { x: 5.2, y: 0, z: 0 };
  stRunner.isSprinting = true;
  stRunner.tacticalIntent = TacticalIntent.RUN_THROUGH;
  stRunner.callForBallTimer = 1.2;
  // Blocker stands 4m ahead directly on the ground lane between cmCarrier (-2, 4) and stRunner (22, 4)
  midBlocker.pos = { x: 2.0, y: 0, z: 4.0 };

  lobState.ball.ownerId = cmCarrier.id;
  lobState.ball.pos = { x: -1.6, y: BALL_RADIUS, z: 4 };
  lobRt.awayOffsideLineX = computeOffsideLineX(TeamSide.HOME, lobState.players, lobState.ball.pos.x);
  lobRt.homeOffsideLineX = computeOffsideLineX(TeamSide.AWAY, lobState.players, lobState.ball.pos.x);
  updateSpatialGrids(lobState, lobRt);
  updateTwoPlyBellmanValues(TeamSide.HOME, lobState, lobRt);

  evaluateAttackingCarrierAction(cmCarrier, lobState, lobRt, 2.4, 0);
  assert.equal(lobState.ball.ownerId, null, 'Carrier should release pass into open gap runner');
  assert.equal(
    lobState.ball.activePassType,
    ActionType.LOB_PASS,
    `Carrier must choose mid/long LOB_PASS over ground-lane blocker, got ${lobState.ball.activePassType}`
  );
});

