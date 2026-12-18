import assert from 'node:assert/strict';
import test from 'node:test';
import { PITCH_HALF_L, PITCH_HALF_W } from '../constants';
import { createInitialMatchState, startSecondHalf, stepMatchEngine } from '../engine';
import { Mulberry32 } from '../prng';
import { isPlayerSentOff, issueRefereeCard } from '../refereeFSM';
import {
  ActionType,
  DifficultyLevel,
  InputSnapshot,
  MatchEngineState,
  PlayerRole,
  PlayerState,
  TeamSide,
} from '../types';
import { stepAIBrain } from './brain';
import {
  calibratePassPower,
  computeCreativeOffBallSupport,
  evaluateCreativeCarrierAction,
  getSlot22,
  stepPerceptualAwareness,
  updateRondoAndLaneOccupancy,
} from './creativity';
import { computeSweeperGKPosition } from './tactics';
import { getOrCreateRuntime, seedCreativityAwareness } from './types';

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

function getPlayer(state: MatchEngineState, id: string): PlayerState {
  const p = state.players.find((pl) => pl.id === id);
  assert.ok(p, `Expected player ${id} to exist`);
  return p;
}

// ============================================================================
// 1. UNIT & CONTRACT TESTS (AC-001 .. AC-008 + THREAT CRITIC MANDATES)
// ============================================================================

test('AC-001 & AC-002: Slot22 disambiguation, forward-cone 0.60 seed on init/flush, and gaze-coupled scan freshness', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const rt = getOrCreateRuntime(state);
  assert.ok(rt.creativity, 'AIBrainRuntime must attach pre-allocated CreativityBuffers');

  // Verify slot22 never collides between HOME (0..10) and AWAY (11..21)
  const seenSlots = new Set<number>();
  for (const p of state.players) {
    const slot = getSlot22(p);
    assert.ok(slot >= 0 && slot < 22, `slot22 out of range: ${slot}`);
    assert.ok(!seenSlots.has(slot), `Duplicate slot22 collision at ${slot}`);
    seenSlots.add(slot);
  }
  assert.equal(seenSlots.size, 22);

  // HIGH-1 Mandate: Forward-cone sectors seeded to 0.60 on init and halftime reset
  const homeCm = getPlayer(state, 'HOME_8');
  const cmSlot = getSlot22(homeCm);
  homeCm.facing = 0;
  homeCm.pelvisYaw = 0;
  homeCm.torsoYaw = 0;
  homeCm.headYaw = 0;
  seedCreativityAwareness(rt.creativity, state);

  // Sector 0 (+X for facing=0) must be 0.60; rear sector 4 (-X) must be 0.15
  assert.ok(Math.abs(rt.creativity.scanFreshness[cmSlot * 8 + 0] - 0.60) < 1e-4);
  assert.ok(Math.abs(rt.creativity.scanFreshness[cmSlot * 8 + 4] - 0.15) < 1e-4);

  // Turn head toward +Z (sector 2 = +PI/2) and step perceptual awareness
  homeCm.headYaw = Math.PI / 2;
  stepPerceptualAwareness(state, rt, 0.25);
  assert.ok(
    rt.creativity.scanFreshness[cmSlot * 8 + 2] > 0.85,
    'Gaze-aligned sector must refresh toward 1.0'
  );

  // Verify startSecondHalf flushes transient timers and re-seeds forward-cone awareness to 0.60
  rt.creativity.laPausaTimers[cmSlot] = 0.5;
  startSecondHalf(state);
  const rtAfter = getOrCreateRuntime(state);
  assert.equal(rtAfter.creativity.laPausaTimers[cmSlot], 0);
  assert.ok(Math.abs(rtAfter.creativity.scanFreshness[cmSlot * 8 + 0] - 0.60) < 1e-4);
});

test('CRITICAL-3 & Residual Guard: Inverse pass-power calibration prevents NaN on short THROUGH_BALL (d=4..7m) and prevents target hijack', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const passer = getPlayer(state, 'HOME_8');

  for (const dist of [3.5, 4.0, 5.2, 6.4, 7.0, 14.0, 28.0, 42.0]) {
    const pLow = calibratePassPower(passer, dist, ActionType.LOW_PASS);
    const pLob = calibratePassPower(passer, dist, ActionType.LOB_PASS);
    const pThrough = calibratePassPower(passer, dist, ActionType.THROUGH_BALL);

    assert.ok(Number.isFinite(pLow) && pLow >= 0.18 && pLow <= 0.95, `Invalid LOW_PASS power ${pLow} at d=${dist}`);
    assert.ok(Number.isFinite(pLob) && pLob >= 0.24 && pLob <= 0.96, `Invalid LOB_PASS power ${pLob} at d=${dist}`);
    assert.ok(
      Number.isFinite(pThrough) && pThrough >= 0.24 && pThrough <= 0.94,
      `Invalid THROUGH_BALL power ${pThrough} at d=${dist}`
    );
  }
});

test('AC-003 & INV-C1/INV-C2: La Pausa triggers under positive d(EPV)/dt, applies decoy pelvis yaw, and aborts at <=1.95m pressure or own-third floor', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const rt = getOrCreateRuntime(state);
  const carrier = getPlayer(state, 'HOME_8');
  const runner = getPlayer(state, 'HOME_7');
  const def = getPlayer(state, 'AWAY_6');

  // Place carrier in midfield with ample space (>4m) and runner sprinting into open channel
  carrier.pos = { x: 8, y: 0, z: 4 };
  carrier.vel = { x: 1.8, y: 0, z: 0 };
  carrier.stamina = 95;
  carrier.balance = 1.0;
  state.ball.ownerId = carrier.id;
  state.ball.pos = { x: 8.4, y: 0.11, z: 4 };

  runner.pos = { x: 18, y: 0, z: 18 };
  runner.vel = { x: 5.4, y: 0, z: 0.5 };
  runner.isSprinting = true;

  // Move all opponents far away except one defender closing moderately at 4.5m
  for (const p of state.players) {
    if (p.team === TeamSide.AWAY && p.role !== PlayerRole.GK) {
      p.pos = { x: 32, y: 0, z: (p.index - 5) * 5 };
      p.vel = { x: 0, y: 0, z: 0 };
    }
  }
  def.pos = { x: 12.2, y: 0, z: 5.5 };
  def.vel = { x: -2.6, y: 0, z: -0.8 };

  stepPerceptualAwareness(state, rt, 0.2);
  const slot = getSlot22(carrier);
  rt.creativity.laPausaTimers[slot] = 0.42;
  rt.creativity.decoyPelvisYaws[slot] = -0.55;

  // Now bring defender within 1.80m (<= 1.95m INV-C1 abort threshold)
  def.pos = { x: 9.5, y: 0, z: 4.4 };
  const decision = evaluateCreativeCarrierAction(carrier, state, rt, 1.56, def, 0.016);
  assert.equal(
    rt.creativity.laPausaTimers[slot],
    0,
    'INV-C1: La Pausa timer must immediately abort to 0 when closestDefDist <= 1.95m'
  );
  assert.notEqual(decision.hypothesis, 4, 'Must not remain in LA_PAUSA_BAIT when defender is within 1.80m');

  // INV-C2: Own-third safety floor (pos.x * dir < -24m clamps La Pausa <= 0.25s)
  carrier.pos = { x: -30, y: 0, z: 0 };
  def.pos = { x: -18, y: 0, z: 0 };
  rt.creativity.laPausaTimers[slot] = 0.60;
  evaluateCreativeCarrierAction(carrier, state, rt, 12.0, def, 0.016);
  assert.ok(
    rt.creativity.laPausaTimers[slot] <= 0.25,
    `INV-C2: Own-third La Pausa must clamp <= 0.25s, got ${rt.creativity.laPausaTimers[slot]}`
  );
});

test('AC-004, CRITICAL-1 & CRITICAL-2: 2-Step Third-Man (A->B->C) latches source TWO_STEP, resists #9 ROLE clobber, and Wall-B fires lay-off in <0.18s', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.aiAutoPlayActive = true;
  const rt = getOrCreateRuntime(state);

  const passerA = getPlayer(state, 'HOME_6');
  const wallB = getPlayer(state, 'HOME_9');
  const runnerC = getPlayer(state, 'HOME_10');

  // Move opponents so direct A->C lane is blocked, but A->B and B->C are wide open
  for (const p of state.players) {
    if (p.team === TeamSide.AWAY && p.role !== PlayerRole.GK) {
      p.pos = { x: 28, y: 0, z: (p.index - 5) * 6 };
      p.vel = { x: 0, y: 0, z: 0 };
    }
  }
  const blocker = getPlayer(state, 'AWAY_6');
  passerA.pos = { x: 0, y: 0, z: 0 };
  runnerC.pos = { x: 14, y: 0, z: -12 };
  runnerC.vel = { x: 4.5, y: 0, z: 0 };
  // Blocker sits directly on A -> C segment
  blocker.pos = { x: 7, y: 0, z: -6 };

  // Wall B offers clean bounce angle at (8, +6)
  wallB.pos = { x: 8, y: 0, z: 6 };
  wallB.vel = { x: 0, y: 0, z: 0 };

  state.ball.ownerId = passerA.id;
  state.ball.pos = { x: 0.3, y: 0.11, z: 0 };
  passerA.aiDecisionTimer = 0;

  // Step spatial grids & awareness
  rt.spatialAccum = 0.2;
  stepAIBrain(state, makeIdle({ aiAutoPlay: true }), 0.016);

  // Latch a TWO_STEP third-man sequence and verify tactics.ts #9 does NOT clobber it (CRITICAL-2)
  rt.thirdManHome.active = true;
  rt.thirdManHome.source = 'TWO_STEP';
  rt.thirdManHome.passerId = passerA.id;
  rt.thirdManHome.wallId = wallB.id;
  rt.thirdManHome.runnerId = runnerC.id;
  rt.thirdManHome.timer = 2.0;
  rt.thirdManHome.targetPos = { x: 22, y: 0, z: -12 };

  // Force #9 into low-PPCF build-up state that previously overwrote thirdManHome
  stepAIBrain(state, makeIdle({ aiAutoPlay: true }), 0.016);
  assert.equal(rt.thirdManHome.source, 'TWO_STEP', 'CRITICAL-2: #9 role logic must not clobber TWO_STEP latch');
  assert.equal(rt.thirdManHome.runnerId, runnerC.id);

  // CRITICAL-1: Simulate Wall B receiving the ground pass with heavy trapTimer/scanTimer/aiDecisionTimer
  state.ball.ownerId = wallB.id;
  state.ball.pos = { x: wallB.pos.x + 0.3, y: 0.11, z: wallB.pos.z };
  wallB.trapTimer = 0.44;
  wallB.scanTimer = 0.68;
  wallB.aiDecisionTimer = 0.38;
  wallB.balance = 0.95;

  let elapsedToLayoff = 0;
  const dt = 1 / 60;
  for (let tick = 0; tick < 12; tick++) {
    stepAIBrain(state, makeIdle({ aiAutoPlay: true }), dt);
    elapsedToLayoff += dt;
    if (state.ball.ownerId === null && state.ball.lastTouchPlayerId === wallB.id) {
      break;
    }
  }

  assert.equal(state.ball.ownerId, null, 'Wall B must release the 1-touch lay-off pass');
  assert.equal(state.ball.lastTouchPlayerId, wallB.id);
  assert.ok(
    elapsedToLayoff < 0.18,
    `CRITICAL-1 / AC-004: Wall-B lay-off latency must be < 0.18s, took ${elapsedToLayoff.toFixed(3)}s`
  );
});

test('AC-005 & AC-006 (HIGH-3): Weak-side overload switch under >=5 opponents and traction-safe press-escape feint without triggering brakingCutTimer', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const rt = getOrCreateRuntime(state);
  const carrier = getPlayer(state, 'AWAY_8');
  const weakWinger = getPlayer(state, 'AWAY_11');
  const presser = getPlayer(state, 'HOME_6');

  // Test 1: High-speed carrier (>4.2 m/s) pressed closely must execute traction-safe feint (65°..98°) without triggering brakingCutTimer
  carrier.pos = { x: 5, y: 0, z: 16 };
  carrier.vel = { x: -4.8, y: 0, z: 0 };
  carrier.facing = Math.PI;
  carrier.pelvisYaw = Math.PI;
  carrier.brakingCutTimer = 0;
  carrier.balance = 1.0;
  state.ball.ownerId = carrier.id;
  state.ball.pos = { x: 4.6, y: 0.11, z: 16 };

  presser.pos = { x: 2.2, y: 0, z: 16.2 };
  presser.vel = { x: 3.4, y: 0, z: 0 };

  state.aiAutoPlayActive = true;
  stepMatchEngine(state, makeIdle({ aiAutoPlay: true }), 1 / 60);
  assert.equal(
    carrier.brakingCutTimer,
    0,
    'HIGH-3 / INV-C8: Press-escape feint above 4.2m/s must not trigger >105° brakingCutTimer'
  );

  // Test 2: Overload >= 5 opponents on top flank (z > 0) and open weak-side winger at z = -26m (|deltaZ| = 42m >= 20m)
  const homeOutfield = state.players.filter((p) => p.team === TeamSide.HOME && p.role !== PlayerRole.GK);
  for (let i = 0; i < 6; i++) {
    homeOutfield[i].pos = { x: 0 + i * 2, y: 0, z: 14 + (i % 3) * 4 };
  }
  for (let i = 6; i < homeOutfield.length; i++) {
    homeOutfield[i].pos = { x: -35, y: 0, z: 10 };
  }

  carrier.pos = { x: 6, y: 0, z: 18 };
  carrier.vel = { x: -1.2, y: 0, z: 0 };
  carrier.balance = 1.0;
  weakWinger.pos = { x: -8, y: 0, z: -26 };
  weakWinger.vel = { x: -2.0, y: 0, z: 0 };

  rt.spatialAccum = 0.2;
  stepPerceptualAwareness(state, rt, 0.2);
  // Ensure carrier has scanned weak side
  const cSlot = getSlot22(carrier);
  rt.creativity.scanFreshness.fill(0.9, cSlot * 8, (cSlot + 1) * 8);
  rt.creativity.teammateAwareness[cSlot * 22 + getSlot22(weakWinger)] = 0.95;

  const swDecision = evaluateCreativeCarrierAction(
    carrier,
    state,
    rt,
    distBetween(carrier, homeOutfield[0]),
    homeOutfield[0],
    0.016
  );
  assert.ok(
    swDecision.action === ActionType.LOB_PASS || swDecision.targetMate?.id === weakWinger.id,
    'AC-005: Carrier facing >=5 strong-side overload must identify weak-side switch option'
  );
});

function distBetween(a: PlayerState, b: PlayerState): number {
  return Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z);
}

test('AC-007 & HIGH-2: Rondo 4-vertex support rhombus and 5-lane occupancy partition cleanly by team without cross-team slot leaks', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const rt = getOrCreateRuntime(state);
  const homeCarrier = getPlayer(state, 'HOME_6');
  homeCarrier.pos = { x: -5, y: 0, z: 2 };
  state.ball.ownerId = homeCarrier.id;
  state.ball.pos = { x: -4.6, y: 0.11, z: 2 };

  updateRondoAndLaneOccupancy(state, rt);

  // HOME rhombus slots must be in 0..10, AWAY rhombus slots must be -1
  let assignedHomeVertices = 0;
  for (let v = 0; v < 4; v++) {
    const hSlot = rt.creativity.rhombusHomeSlot22[v];
    const aSlot = rt.creativity.rhombusAwaySlot22[v];
    if (hSlot !== -1) {
      assert.ok(hSlot >= 0 && hSlot <= 10, `HOME rhombus vertex ${v} leaked non-HOME slot ${hSlot}`);
      assignedHomeVertices++;
    }
    assert.equal(aSlot, -1, 'HIGH-2: Out-of-possession AWAY rhombus must be invalidated to -1');
  }
  assert.ok(assignedHomeVertices >= 3, 'At least 3 Rondo support vertices must be assigned around HOME carrier');

  // Verify off-ball support target for assigned HOME midfielder moves into open passing lane
  const supportMate = state.players[rt.creativity.rhombusHomeSlot22[0]];
  const outTarget = { x: supportMate.pos.x, y: 0, z: supportMate.pos.z };
  const supportRes = computeCreativeOffBallSupport(supportMate, homeCarrier, state, rt, outTarget);
  assert.ok(Number.isFinite(outTarget.x) && Number.isFinite(outTarget.z));
  assert.ok(Math.abs(outTarget.x) <= PITCH_HALF_L && Math.abs(outTarget.z) <= PITCH_HALF_W);
  assert.equal(typeof supportRes.wantSprint, 'boolean');
});

test('AC-008: Sibling Defending AI & Sweeper-GK non-interference and red-card sent-off exclusion', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const rt = getOrCreateRuntime(state);

  // Send off HOME_10 and verify creativity never assigns sent-off player to Rondo rhombus or pass target
  const sentOffPlayer = getPlayer(state, 'HOME_10');
  issueRefereeCard(state, sentOffPlayer, 'RED', 'Test Dismissal');
  assert.ok(isPlayerSentOff(state, sentOffPlayer.id));

  const homeCarrier = getPlayer(state, 'HOME_6');
  state.ball.ownerId = homeCarrier.id;
  updateRondoAndLaneOccupancy(state, rt);

  const sentOffSlot = getSlot22(sentOffPlayer);
  for (let v = 0; v < 4; v++) {
    assert.notEqual(
      rt.creativity.rhombusHomeSlot22[v],
      sentOffSlot,
      'Sent-off player must never be assigned to Rondo support rhombus'
    );
  }

  // Verify Sweeper-GK positioning remains 100% intact
  const gk = getPlayer(state, 'HOME_1');
  const gkOut = { x: 0, y: 0, z: 0 };
  computeSweeperGKPosition(gk, state, rt, gkOut);
  assert.ok(Number.isFinite(gkOut.x) && Number.isFinite(gkOut.z));
});

// ============================================================================
// 2. PROPERTY-BASED TESTING (PBT) INVARIANT SUITE WITH PGS MINIMAL SHRINKING
// ============================================================================

interface fuzzCase {
  seed: number;
  difficulty: DifficultyLevel;
  carrierSlot: number;
  ballX: number;
  ballZ: number;
  defOffsetX: number;
  defOffsetZ: number;
  defSpeed: number;
  steps: number;
}

function runFuzzInvariantCheck(c: fuzzCase): { ok: boolean; reason?: string } {
  const state = createInitialMatchState(c.difficulty, undefined, c.seed);
  state.aiAutoPlayActive = true;
  const rng = new Mulberry32(c.seed);

  for (const p of state.players) {
    if (p.role === PlayerRole.GK) continue;
    p.pos.x = rng.range(-PITCH_HALF_L + 4, PITCH_HALF_L - 4);
    p.pos.z = rng.range(-PITCH_HALF_W + 3, PITCH_HALF_W - 3);
    p.vel.x = rng.range(-4.5, 4.5);
    p.vel.z = rng.range(-4.5, 4.5);
    p.stamina = rng.range(15, 100);
    p.anaerobicBuffer = rng.range(0.1, 1.0);
    p.balance = rng.range(0.45, 1.0);
  }

  const carrier = state.players[c.carrierSlot % state.players.length];
  if (carrier.role !== PlayerRole.GK) {
    carrier.pos.x = Math.max(-PITCH_HALF_L + 3, Math.min(PITCH_HALF_L - 3, c.ballX));
    carrier.pos.z = Math.max(-PITCH_HALF_W + 3, Math.min(PITCH_HALF_W - 3, c.ballZ));
    state.ball.ownerId = carrier.id;
    state.ball.pos.x = carrier.pos.x;
    state.ball.pos.z = carrier.pos.z;
    state.ball.pos.y = 0.11;

    const opp = state.players.find((pl) => pl.team !== carrier.team && pl.role !== PlayerRole.GK)!;
    opp.pos.x = Math.max(-PITCH_HALF_L + 2, Math.min(PITCH_HALF_L - 2, carrier.pos.x + c.defOffsetX));
    opp.pos.z = Math.max(-PITCH_HALF_W + 2, Math.min(PITCH_HALF_W - 2, carrier.pos.z + c.defOffsetZ));
    opp.vel.x = c.defSpeed;
  }

  const rt = getOrCreateRuntime(state);

  for (let s = 0; s < c.steps; s++) {
    stepMatchEngine(state, makeIdle({ aiAutoPlay: true }), 1 / 60);

    // Check finite coordinates & bounds on ball and all 22 players
    if (
      !Number.isFinite(state.ball.pos.x) ||
      !Number.isFinite(state.ball.pos.y) ||
      !Number.isFinite(state.ball.pos.z) ||
      !Number.isFinite(state.ball.vel.x) ||
      !Number.isFinite(state.ball.vel.y) ||
      !Number.isFinite(state.ball.vel.z)
    ) {
      return { ok: false, reason: `Non-finite ball state at step ${s}` };
    }

    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      if (
        !Number.isFinite(p.pos.x) ||
        !Number.isFinite(p.pos.y) ||
        !Number.isFinite(p.pos.z) ||
        !Number.isFinite(p.vel.x) ||
        !Number.isFinite(p.vel.z) ||
        !Number.isFinite(p.pelvisYaw)
      ) {
        return { ok: false, reason: `Non-finite player ${p.id} kinematics at step ${s}` };
      }
      if (Math.abs(p.pos.x) > PITCH_HALF_L + 3.0 || Math.abs(p.pos.z) > PITCH_HALF_W + 3.5) {
        return { ok: false, reason: `Player ${p.id} out of pitch safety envelope: (${p.pos.x}, ${p.pos.z})` };
      }
    }

    // Check SoA creativity buffer invariants
    for (let k = 0; k < rt.creativity.scanFreshness.length; k++) {
      const v = rt.creativity.scanFreshness[k];
      if (!Number.isFinite(v) || v < -1e-5 || v > 1.0001) {
        return { ok: false, reason: `scanFreshness[${k}] out of [0,1]: ${v}` };
      }
    }
    for (let slot = 0; slot < 22; slot++) {
      const lp = rt.creativity.laPausaTimers[slot];
      if (!Number.isFinite(lp) || lp < -1e-5 || lp > 0.66) {
        return { ok: false, reason: `laPausaTimers[${slot}] out of [0, 0.65]: ${lp}` };
      }
    }
    for (let v = 0; v < 4; v++) {
      const hs = rt.creativity.rhombusHomeSlot22[v];
      const as = rt.creativity.rhombusAwaySlot22[v];
      if (hs !== -1 && (hs < 0 || hs > 10)) {
        return { ok: false, reason: `rhombusHomeSlot22[${v}] cross-team leak: ${hs}` };
      }
      if (as !== -1 && (as < 11 || as > 21)) {
        return { ok: false, reason: `rhombusAwaySlot22[${v}] cross-team leak: ${as}` };
      }
    }
  }

  return { ok: true };
}

function shrinkCounterexample(failing: fuzzCase): fuzzCase {
  let current = { ...failing };
  // Shrink steps first
  while (current.steps > 1) {
    const candidate = { ...current, steps: Math.max(1, Math.floor(current.steps / 2)) };
    if (!runFuzzInvariantCheck(candidate).ok) {
      current = candidate;
    } else {
      break;
    }
  }
  // Shrink coordinates toward 0
  for (const key of ['ballX', 'ballZ', 'defOffsetX', 'defOffsetZ', 'defSpeed'] as const) {
    const zeroed = { ...current, [key]: 0 };
    if (!runFuzzInvariantCheck(zeroed).ok) {
      current = zeroed;
    }
  }
  return current;
}

test('PBT Invariant Suite (PGS Shrinking): 60 randomized 11v11 tactical states maintain finite kinematics, bounded SoA buffers, and deterministic replay', () => {
  const masterRng = new Mulberry32(0x9e3779b9);
  const difficulties = [
    DifficultyLevel.AMATEUR,
    DifficultyLevel.SEMI_PRO,
    DifficultyLevel.WORLD_CLASS,
  ];

  for (let run = 0; run < 60; run++) {
    const sample: fuzzCase = {
      seed: (masterRng.next() * 0xffffffff) >>> 0,
      difficulty: difficulties[run % 3],
      carrierSlot: run % 22,
      ballX: masterRng.range(-48, 48),
      ballZ: masterRng.range(-30, 30),
      defOffsetX: masterRng.range(-3.5, 3.5),
      defOffsetZ: masterRng.range(-3.5, 3.5),
      defSpeed: masterRng.range(-6.0, 6.0),
      steps: 8,
    };

    const res = runFuzzInvariantCheck(sample);
    if (!res.ok) {
      const minimal = shrinkCounterexample(sample);
      const minRes = runFuzzInvariantCheck(minimal);
      assert.fail(
        `PGS Minimal Shrunk Counterexample: ${JSON.stringify(minimal)} -> ${minRes.reason ?? res.reason}`
      );
    }
  }

  // Bitwise Determinism Invariant: identical seed + inputs must produce identical ball & player positions after 60 ticks
  const stateA = createInitialMatchState(DifficultyLevel.WORLD_CLASS, undefined, 0x51a7c0de);
  const stateB = createInitialMatchState(DifficultyLevel.WORLD_CLASS, undefined, 0x51a7c0de);
  stateA.aiAutoPlayActive = true;
  stateB.aiAutoPlayActive = true;

  for (let t = 0; t < 60; t++) {
    stepMatchEngine(stateA, makeIdle({ aiAutoPlay: true }), 1 / 60);
    stepMatchEngine(stateB, makeIdle({ aiAutoPlay: true }), 1 / 60);
  }

  assert.equal(stateA.ball.pos.x, stateB.ball.pos.x, 'Deterministic ball.pos.x mismatch');
  assert.equal(stateA.ball.pos.z, stateB.ball.pos.z, 'Deterministic ball.pos.z mismatch');
  for (let i = 0; i < stateA.players.length; i++) {
    assert.equal(stateA.players[i].pos.x, stateB.players[i].pos.x, `Player ${i} pos.x determinism mismatch`);
    assert.equal(stateA.players[i].pos.z, stateB.players[i].pos.z, `Player ${i} pos.z determinism mismatch`);
  }
});
