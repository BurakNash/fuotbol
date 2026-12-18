import assert from 'node:assert/strict';
import test from 'node:test';
import { updateAthleteCompoundCapsules } from '../athleteCapsules';
import { checkSweptExteriorGoalNetZeroGC } from '../ballCapsuleCCD';
import {
  CAPSULES_PER_PLAYER,
  CapsulePartType,
  RECEIVER_TRAP_MAX_SPEED,
  getOrCreateCollisionRuntime,
} from '../collisionTypes';
import { BALL_RADIUS, GOAL_HALF_W, PITCH_HALF_L, PLAYER_JUMP_GRAVITY } from '../constants';
import { createInitialMatchState, stepMatchEngine } from '../engine';
import { ReplayRingBuffer, createReplayScratchState } from '../replayBuffer';
import {
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  SweptExteriorNetHit,
  TeamSide,
} from '../types';
import {
  CommitmentLeaseTier,
  calibrateTrapSafePassPowerZeroGC,
  evaluate110CapsulePassCorridorZeroGC,
  evaluate2PlyTacticalActingZeroGC,
  maybeTriggerSlideHurdleJumpZeroGC,
  readActiveCommitmentLeaseZeroGC,
  runOfflineCounterfactualReplayAttribution,
  stepCommitmentLeasesZeroGC,
  tryAcquireCommitmentLeaseZeroGC,
} from './actingBrain';
import { stepAIBrain } from './brain';
import {
  evaluateStructuralPassTIVZeroGC,
  readD2EdgeDescriptorZeroGC,
  selectBestMapElitesThirdManZeroGC,
  stepCreativeSynthesis10HzZeroGC,
  updateD2RelationalDescriptorsZeroGC,
} from './creativeSynthesis';
import {
  aggregateJointXgPlusZeroGC,
  sampleOpportunity532ZeroGC,
  stepOpportunitySensing10HzZeroGC,
  updateJointXgPlus1SecZeroGC,
} from './opportunitySensing';
import {
  OPP_GRID_CELLS_532,
  OPP_TOP_K,
  getGlobalSlot,
  getOrCreateRuntime,
  getReadOnlyOpportunityRuntime,
} from './types';

function makeIdle(): InputSnapshot {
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

test('AC-009 exterior goal-net containment repels exterior side-mesh hits while respecting inGoalNet', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.ball.inGoalNet = null;
  const p0x = PITCH_HALF_L + 1.2;
  const p0y = 1.0;
  const p0z = GOAL_HALF_W + BALL_RADIUS + 0.25;
  const p1x = PITCH_HALF_L + 1.2;
  const p1y = 1.0;
  const p1z = GOAL_HALF_W - 0.05;
  const netHit: SweptExteriorNetHit = {
    hit: false,
    u: 1,
    nx: 0,
    ny: 0,
    nz: 0,
    qx: 0,
    qy: 0,
    qz: 0,
  };

  const bounced = checkSweptExteriorGoalNetZeroGC(
    state.ball,
    p0x,
    p0y,
    p0z,
    p1x,
    p1y,
    p1z,
    0,
    0,
    -12.0,
    netHit
  );
  assert.equal(bounced, true);
  assert.equal(netHit.hit, true);
  assert.equal(netHit.nz, 1, 'exterior side-net hit normal must deflect outward (+Z)');

  // When ball has legitimately scored inside goal net, AC-009 is strictly bypassed
  state.ball.inGoalNet = TeamSide.AWAY;
  const bypassed = checkSweptExteriorGoalNetZeroGC(
    state.ball,
    p0x,
    p0y,
    p0z,
    p1x,
    p1y,
    p1z,
    0,
    0,
    -12.0,
    netHit
  );
  assert.equal(bypassed, false);
});

test('Pillar 1: 532-cell EPV/OBSO/xG+ sensing, NexCP quantiles, Top-K<=6 Stage-2 & replay isolation', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const rt = getOrCreateRuntime(state);

  // Replay isolation must never mutate or allocate in RUNTIME_MAP when isReplayMode=true
  const scratch = createReplayScratchState(state);
  const roReplay = getReadOnlyOpportunityRuntime(scratch, true);
  assert.equal(roReplay.epv532Home.length, OPP_GRID_CELLS_532);

  const striker = state.players[9];
  striker.pos.x = PITCH_HALF_L - 13.5;
  striker.pos.z = 0;
  state.ball.ownerId = striker.id;
  state.ball.pos.x = PITCH_HALF_L - 26.5;
  state.ball.pos.z = 0;

  stepOpportunitySensing10HzZeroGC(state, rt, TeamSide.HOME);
  assert.ok(rt.opportunity.topKCount[0] <= OPP_TOP_K);
  assert.ok(rt.opportunity.nexcpThreshold[0] > 0);

  const deepEpv = sampleOpportunity532ZeroGC(-(PITCH_HALF_L - 14.5), 0, TeamSide.HOME, rt.opportunity).epv;
  const boxEpv = sampleOpportunity532ZeroGC(PITCH_HALF_L - 13.5, 0, TeamSide.HOME, rt.opportunity).epv;
  assert.ok(boxEpv > deepEpv, 'opponent penalty box must carry higher EPV than deep defense');

  // xG+ 1-second joint probability aggregator stays bounded < 1.0 without rebound double-counting
  state.ball.pos.x = striker.pos.x;
  state.ball.pos.z = striker.pos.z;
  for (let b = 0; b < 10; b++) {
    updateJointXgPlus1SecZeroGC(state, rt, TeamSide.HOME);
  }
  const aggAnalytical = aggregateJointXgPlusZeroGC(
    [0.7, 0.7, 0.7, 0.7, 0.7],
    [0.5, 0.5, 0.5, 0.5, 0.5],
    5
  );
  assert.ok(aggAnalytical > 0.85 && aggAnalytical < 1.0);
  assert.ok(
    rt.opportunity.xgPlusAgg[0] > 0.12 && rt.opportunity.xgPlusAgg[0] < 1.0,
    `xG+ must remain strictly bounded in (0, 1): got ${rt.opportunity.xgPlusAgg[0]}`
  );
});

test('Pillar 2: D2-invariant descriptors, TIV + EF-OBSO structural pass valuation & Law-11 MAP-Elites', () => {
  const sHome = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const sMirror = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  sHome.phase = MatchPhase.LIVE;
  sMirror.phase = MatchPhase.LIVE;

  // Mirror every player across D2 (HOME <-> AWAY horizontal flip + Z reflection)
  for (let i = 0; i < 11; i++) {
    const h = sHome.players[i];
    const a = sHome.players[11 + i];
    const mA = sMirror.players[11 + i];
    const mH = sMirror.players[i];

    mA.pos.x = -h.pos.x;
    mA.pos.z = -h.pos.z;
    mH.pos.x = -a.pos.x;
    mH.pos.z = -a.pos.z;
  }

  const rtH = getOrCreateRuntime(sHome);
  const rtM = getOrCreateRuntime(sMirror);
  updateD2RelationalDescriptorsZeroGC(sHome, rtH);
  updateD2RelationalDescriptorsZeroGC(sMirror, rtM);

  const e1 = readD2EdgeDescriptorZeroGC(rtH.opportunity, getGlobalSlot(sHome.players[5]), getGlobalSlot(sHome.players[9]));
  const d1 = { ...e1 };
  const e2 = readD2EdgeDescriptorZeroGC(rtM.opportunity, getGlobalSlot(sMirror.players[11 + 5]), getGlobalSlot(sMirror.players[11 + 9]));
  assert.ok(Math.abs(d1.dist - e2.dist) < 1e-4);
  assert.ok(Math.abs(d1.fwdDelta - e2.fwdDelta) < 1e-4);
  assert.ok(Math.abs(d1.absLatDelta - e2.absLatDelta) < 1e-4);

  stepOpportunitySensing10HzZeroGC(sHome, rtH, TeamSide.HOME);
  stepCreativeSynthesis10HzZeroGC(sHome, rtH, TeamSide.HOME);

  const passer = sHome.players[5];
  const receiver = sHome.players[9];
  const val = evaluateStructuralPassTIVZeroGC(
    passer,
    receiver,
    receiver.pos.x,
    receiver.pos.z,
    sHome,
    rtH
  );
  assert.ok(Number.isFinite(val.tiv) && val.orientFeasibility > 0 && val.orientFeasibility <= 1.0);

  const niche = selectBestMapElitesThirdManZeroGC(passer, sHome.players[7], sHome, rtH);
  if (niche.found) {
    const onsideCap = rtH.awayOffsideLineX - 0.72;
    assert.ok(
      niche.targetX <= onsideCap + 1e-3,
      `MAP-Elites third-man targetX (${niche.targetX}) must obey Law-11 ceiling (${onsideCap})`
    );
  }
});

test('Pillar 3: 2-ply rollouts (K<=6), <22.5 m/s trap cap, >=0.65m slide-hurdle jump, 6-tier leases & offline CAR', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const rt = getOrCreateRuntime(state);
  stepOpportunitySensing10HzZeroGC(state, rt, TeamSide.HOME);
  stepCreativeSynthesis10HzZeroGC(state, rt, TeamSide.HOME);

  const carrier = state.players[8];
  state.ball.ownerId = carrier.id;
  state.ball.pos.x = carrier.pos.x;
  state.ball.pos.z = carrier.pos.z;

  // 1. <22.5 m/s first-touch trap ceiling calibration
  const safeSpd = calibrateTrapSafePassPowerZeroGC(10.0, 32.0, false);
  const corr = evaluate110CapsulePassCorridorZeroGC(
    state,
    carrier,
    carrier.pos.x + 10.0,
    carrier.pos.z,
    safeSpd,
    false
  );
  assert.ok(
    corr.trapSafeArrivalSpeedMps < RECEIVER_TRAP_MAX_SPEED,
    `Arrival speed ${corr.trapSafeArrivalSpeedMps} must stay strictly < ${RECEIVER_TRAP_MAX_SPEED} m/s`
  );

  // 2. 2-ply Level-k/Stackelberg rollout bounded to K <= 6
  const rollout = evaluate2PlyTacticalActingZeroGC(carrier, state, rt, 5.5);
  assert.ok(rollout.count >= 1 && rollout.count <= OPP_TOP_K);

  // 3. 6-tier abortable Commitment Lease precedence (Tier 1 THIRD_MAN blocks Tier 4 RUSH_WAVE)
  const runnerSlot = getGlobalSlot(state.players[9]);
  assert.equal(
    tryAcquireCommitmentLeaseZeroGC(rt, runnerSlot, CommitmentLeaseTier.RUSH_WAVE, 22, 6, 1.0, 0.1),
    true
  );
  assert.equal(
    tryAcquireCommitmentLeaseZeroGC(rt, runnerSlot, CommitmentLeaseTier.THIRD_MAN, 28, -4, 1.2, 0.2),
    true
  );
  assert.equal(
    tryAcquireCommitmentLeaseZeroGC(rt, runnerSlot, CommitmentLeaseTier.RUSH_WAVE, 18, 10, 1.0, 0.1),
    false,
    'Lower-priority RUSH_WAVE must not preempt active THIRD_MAN lease'
  );
  assert.equal(readActiveCommitmentLeaseZeroGC(rt, runnerSlot).tier, CommitmentLeaseTier.THIRD_MAN);

  // Turnover aborts attacking lease immediately
  stepCommitmentLeasesZeroGC(state, rt, TeamSide.AWAY, 0.05);
  assert.equal(readActiveCommitmentLeaseZeroGC(rt, runnerSlot).active, false);

  // 4. Aerial hurdle jump (>=0.65m capsule bottom) over sliding tackler (<=0.55m capsule top)
  const runner = state.players[9];
  const tackler = state.players[15];
  runner.pos.x = 10;
  runner.pos.y = 0;
  runner.pos.z = 0;
  runner.vel.x = 6.5;
  runner.vel.z = 0;
  runner.jumpVelY = 0;

  tackler.pos.x = 11.4;
  tackler.pos.y = 0;
  tackler.pos.z = 0.1;
  tackler.vel.x = -5.2;
  tackler.vel.z = 0;
  tackler.slideTimer = 0.35;

  const colRt = getOrCreateCollisionRuntime(state);
  updateAthleteCompoundCapsules(state, colRt);
  const jumped = maybeTriggerSlideHurdleJumpZeroGC(runner, state);
  assert.equal(jumped, true);
  assert.ok(runner.jumpVelY > 3.5);

  // Simulate jump apex and verify lower-leg capsule bottom >= 0.65m while tackler capsule top <= 0.55m
  const apexY = (runner.jumpVelY * runner.jumpVelY) / (2 * PLAYER_JUMP_GRAVITY);
  runner.pos.y = apexY;
  updateAthleteCompoundCapsules(state, colRt);
  const rLegIdx = 9 * CAPSULES_PER_PLAYER + CapsulePartType.LEFT_LEG;
  const rBottomY =
    Math.min(colRt.capsules.ay[rLegIdx], colRt.capsules.by[rLegIdx]) - colRt.capsules.radius[rLegIdx];
  const tTorsoIdx = 15 * CAPSULES_PER_PLAYER + CapsulePartType.TORSO;
  const tTopY =
    Math.max(colRt.capsules.ay[tTorsoIdx], colRt.capsules.by[tTorsoIdx]) +
    colRt.capsules.radius[tTorsoIdx];
  assert.ok(rBottomY >= 0.65, `Runner jump capsule bottom (${rBottomY}) must clear >= 0.65m`);
  assert.ok(tTopY <= 0.55, `Sliding tackler capsule top (${tTopY}) must stay <= 0.55m`);

  // 5. Offline CAR attribution blocked in LIVE phase and deterministic in HALFTIME/FULLTIME
  const ring = new ReplayRingBuffer();
  const scratch = createReplayScratchState(state);
  for (let f = 0; f < 8; f++) {
    stepMatchEngine(state, makeIdle(), 1 / 60);
    ring.recordFromState(state);
  }
  state.phase = MatchPhase.LIVE;
  assert.equal(
    runOfflineCounterfactualReplayAttribution(ring, state, scratch, 12345),
    0,
    'CAR must never run during MatchPhase.LIVE'
  );
  state.phase = MatchPhase.HALFTIME;
  const evalFrames = runOfflineCounterfactualReplayAttribution(ring, state, scratch, 12345);
  assert.ok(evalFrames >= 4);
  assert.ok(rt.opportunity.carEvaluatedFrames >= evalFrames);
});

test('60-seed Mulberry32 bitwise determinism & <0.8ms average AI tick budget', () => {
  const idle = makeIdle();
  for (let seedIdx = 1; seedIdx <= 60; seedIdx++) {
    const seed = (0x9e3779b9 * seedIdx) >>> 0;
    const sA = createInitialMatchState(DifficultyLevel.WORLD_CLASS, undefined, seed);
    const sB = createInitialMatchState(DifficultyLevel.WORLD_CLASS, undefined, seed);
    sA.aiAutoPlayActive = true;
    sB.aiAutoPlayActive = true;
    sA.phase = MatchPhase.LIVE;
    sB.phase = MatchPhase.LIVE;

    for (let tick = 0; tick < 6; tick++) {
      stepMatchEngine(sA, idle, 1 / 120);
      stepMatchEngine(sB, idle, 1 / 120);
    }
    assert.equal(sA.ball.pos.x, sB.ball.pos.x);
    assert.equal(sA.ball.pos.z, sB.ball.pos.z);
    assert.equal(sA.players[9].pos.x, sB.players[9].pos.x);
    assert.equal(sA.players[18].pos.z, sB.players[18].pos.z);
  }

  // Benchmark 240 live 120Hz AI ticks (2.0s match time including 20 x 10Hz spatial refreshes)
  const benchState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  benchState.aiAutoPlayActive = true;
  benchState.phase = MatchPhase.LIVE;
  const rtBench = getOrCreateRuntime(benchState);
  // Warm up JIT (let V8 TurboFan finish compiling hot spatial & utility paths before timing)
  for (let w = 0; w < 360; w++) {
    benchState.stats.halfClockSeconds += 1 / 120;
    stepAIBrain(benchState, idle, 1 / 120);
  }

  const t0 = performance.now();
  const ticks = 240;
  for (let k = 0; k < ticks; k++) {
    benchState.stats.halfClockSeconds += 1 / 120;
    stepAIBrain(benchState, idle, 1 / 120);
  }
  const avgMs = (performance.now() - t0) / ticks;
  assert.equal(getOrCreateRuntime(benchState), rtBench, 'WeakMap runtime instance must remain stable');
  assert.ok(avgMs < 0.8, `Average stepAIBrain latency (${avgMs.toFixed(3)}ms) must stay < 0.8ms`);
});
