import assert from 'node:assert/strict';
import test from 'node:test';
import { createInitialMatchState, stepMatchEngine } from '../engine';
import { getOrCreateRealismRuntime, getPlayerSlot } from '../realismRuntime';
import { ActionType, DifficultyLevel, InputSnapshot, PlayerRole, TeamSide } from '../types';
import {
  getTeamIntercept,
  getTeamPressing,
  updateLooseBallInterceptorsZeroGC,
  updateRoleGatedPressingZeroGC,
} from './defense';
import { getScanningPerceptionZeroGC, stepSpatialScanningBrainZeroGC } from './scanningBrain';
import { getGlobalSlot, getOrCreateRuntime } from './types';

function createZeroInput(): InputSnapshot {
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
    aiAutoPlay: true,
  };
}

test('1. RoboCup Single-Chaser & Presser Hysteresis prevents equidistant teammates from flip-flopping', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  state.aiAutoPlayActive = true;
  const rt = getOrCreateRuntime(state);

  // Place two HOME midfielders almost equidistant from a loose ball (move kickoff striker away)
  const st9 = state.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 9)!;
  st9.pos.x = -26.0;
  st9.pos.z = -12.0;
  const cm8 = state.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 8)!;
  const cm10 = state.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 10)!;
  state.ball.ownerId = null;
  state.ball.targetReceiverId = null;
  state.ball.pos.x = 0;
  state.ball.pos.y = 0.11;
  state.ball.pos.z = 0;
  state.ball.vel.x = 0;
  state.ball.vel.y = 0;
  state.ball.vel.z = 0;

  cm8.pos.x = -5.0;
  cm8.pos.z = -1.5;
  cm10.pos.x = -5.2;
  cm10.pos.z = 1.5;

  updateLooseBallInterceptorsZeroGC(TeamSide.HOME, state, rt);
  const ic = getTeamIntercept(rt, TeamSide.HOME);
  assert.equal(ic.primaryId, cm8.id, 'closer midfielder initially claims loose ball');

  // Nudge cm10 slightly closer (by 0.4m) — hysteresis MUST keep cm8 as primary chaser to stop oscillation!
  cm10.pos.x = -4.6;
  updateLooseBallInterceptorsZeroGC(TeamSide.HOME, state, rt);
  assert.equal(
    ic.primaryId,
    cm8.id,
    'RoboCup hysteresis keeps original chaser committed when second teammate is only marginally closer'
  );

  // Now verify Presser Hysteresis + Pressure-Cover-Balance (PCB) triad separation
  const awayCarrier = state.players.find((p) => p.team === TeamSide.AWAY && p.shirtNumber === 9)!;
  awayCarrier.pos.x = 12.0;
  awayCarrier.pos.z = 4.0;
  state.ball.ownerId = awayCarrier.id;
  state.ball.pos.x = awayCarrier.pos.x;
  state.ball.pos.z = awayCarrier.pos.z;

  cm8.pos.x = 7.0;
  cm8.pos.z = 4.0;
  cm10.pos.x = 6.7;
  cm10.pos.z = 4.2;

  updateRoleGatedPressingZeroGC(TeamSide.HOME, awayCarrier, awayCarrier.pos, state, rt);
  const pr = getTeamPressing(rt, TeamSide.HOME);
  const initialPresser = pr.primaryId;
  assert.ok(initialPresser !== null, 'primary presser assigned');
  assert.ok(pr.coverDefenderId !== null, 'PCB 2nd Defender (Cover) assigned');
  assert.notEqual(pr.coverDefenderId, pr.primaryId, 'Cover Defender is distinct from Primary Presser');

  const presserPlayer = state.players.find((p) => p.id === pr.primaryId)!;
  const coverDistFromPresser = Math.hypot(
    pr.coverTargetPos.x - presserPlayer.pos.x,
    pr.coverTargetPos.z - presserPlayer.pos.z
  );
  assert.ok(
    coverDistFromPresser >= 5.2,
    `PCB Cover vertex must stay diagonally separated (>= 5.2m) from Primary Presser (got ${coverDistFromPresser.toFixed(2)}m)`
  );

  // Slightly flip distance between cm8 and cm10 -> hysteresis MUST hold the same primary presser!
  cm10.pos.x = 7.4;
  updateRoleGatedPressingZeroGC(TeamSide.HOME, awayCarrier, awayCarrier.pos, state, rt);
  assert.equal(pr.primaryId, initialPresser, 'Presser hysteresis prevents flip-flopping between adjacent teammates');
});

test('2. 4-Probe Scanning Brain identifies open OBSO opportunity pockets without overlapping teammates', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  state.aiAutoPlayActive = true;
  const rt = getOrCreateRuntime(state);

  const carrier = state.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 8)!;
  const striker = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  state.ball.ownerId = carrier.id;
  carrier.pos.x = 10;
  carrier.pos.z = -12;
  state.ball.pos.x = carrier.pos.x;
  state.ball.pos.z = carrier.pos.z;
  striker.pos.x = 22;
  striker.pos.z = 4;

  // Step scanning brain multiple times so all staggered player slots update
  for (let i = 0; i < 12; i++) {
    stepSpatialScanningBrainZeroGC(state, rt, 1 / 30);
  }
  const scan = getScanningPerceptionZeroGC(rt);
  assert.equal(scan.initialized, true);

  let foundValidPocket = false;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.team !== TeamSide.HOME || p.role === PlayerRole.GK || p.role === PlayerRole.CB || p.id === carrier.id) {
      continue;
    }
    const slot = getGlobalSlot(p);
    if (slot >= 0 && scan.bestOppPocketKind22[slot] > 0 && scan.bestOppPocketScore22[slot] > 0.4) {
      foundValidPocket = true;
      assert.ok(Number.isFinite(scan.bestOppPocketX22[slot]), 'pocket X is finite');
      assert.ok(Number.isFinite(scan.bestOppPocketZ22[slot]), 'pocket Z is finite');
    }
  }
  assert.ok(foundValidPocket, 'at least one attacking teammate scans a high-value OBSO opportunity pocket');
});

test('3. Live 25s 11v11 Match: Anti-Swarm Teammate Spacing, Balanced 8-Stage Speeds, and Logical Multi-Pass Variety', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  state.aiAutoPlayActive = true;
  const realRt = getOrCreateRealismRuntime(state);
  const input = createZeroInput();

  let sameTeamCollideTicks = 0;
  let sameTeamCrowd2mTicks = 0;
  let sameTeamNearCarrierTicks = 0;
  let minTeammateDist = 99;
  const stageHist = new Array<number>(8).fill(0);
  const passCounts: Record<string, number> = {};
  let totalStageSamples = 0;
  let prevOwnerId: string | null = state.ball.ownerId;
  let prevActivePass: ActionType | null = state.ball.activePassType;

  const dt = 1 / 60;
  for (let tick = 0; tick < 1500; tick++) {
    stepMatchEngine(state, input, dt);

    // Count actual executed passes when ball leaves carrier with an activePassType
    if (
      state.ball.activePassType !== null &&
      (state.ball.activePassType !== prevActivePass || (prevOwnerId !== null && state.ball.ownerId === null))
    ) {
      passCounts[state.ball.activePassType] = (passCounts[state.ball.activePassType] || 0) + 1;
    }
    prevOwnerId = state.ball.ownerId;
    prevActivePass = state.ball.activePassType;

    const owner = state.ball.ownerId ? state.players.find((p) => p.id === state.ball.ownerId) : null;
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      if (p.role === PlayerRole.GK) continue;
      const slot = getPlayerSlot(p);
      const st = Math.max(0, Math.min(7, Math.round(realRt.targetLocomotionStage22[slot] ?? 0)));
      stageHist[st]++;
      totalStageSamples++;
    }

    if (tick % 3 === 0) {
      for (let i = 0; i < state.players.length; i++) {
        const a = state.players[i];
        if (a.role === PlayerRole.GK) continue;
        if (tick >= 90 && owner && owner.id !== a.id && owner.team === a.team) {
          if (Math.hypot(a.pos.x - owner.pos.x, a.pos.z - owner.pos.z) < 2.5) {
            sameTeamNearCarrierTicks++;
          }
        }
        for (let j = i + 1; j < state.players.length; j++) {
          const b = state.players[j];
          if (b.role === PlayerRole.GK || a.team !== b.team) continue;
          const d = Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z);
          if (d < minTeammateDist) minTeammateDist = d;
          if (d < 1.35) sameTeamCollideTicks++;
          if (d < 2.2) sameTeamCrowd2mTicks++;
        }
      }
    }
  }

  // 1. Anti-Swarm De-Confliction: dramatic drop from baseline (17 collisions / 121 crowd ticks / 4 carrier crowds)
  assert.ok(
    sameTeamCollideTicks <= 5,
    `same-team collisions (<1.35m) must stay <= 5 over 25s (got ${sameTeamCollideTicks}, minDist=${minTeammateDist.toFixed(2)}m)`
  );
  assert.ok(
    sameTeamCrowd2mTicks <= 55,
    `same-team crowding (<2.2m) must stay <= 55 ticks over 25s (got ${sameTeamCrowd2mTicks})`
  );
  assert.ok(
    sameTeamNearCarrierTicks <= 8,
    `teammates crowding own carrier (<2.5m) must stay <= 8 sampled ticks (<1.6% of match, got ${sameTeamNearCarrierTicks})`
  );

  // 2. Role-Governed 8-Stage Speed Selection: Stage 7 MAX_SPRINT must stay realistic (< 35%) and mid stages (1..6) dominate!
  const stage7Share = stageHist[7] / Math.max(1, totalStageSamples);
  const midStagesCount = stageHist[1] + stageHist[2] + stageHist[3] + stageHist[4] + stageHist[5] + stageHist[6];
  const midStagesShare = midStagesCount / Math.max(1, totalStageSamples);
  assert.ok(
    stage7Share < 0.35,
    `Stage 7 MAX_SPRINT share must stay < 35% instead of 60% constant sprinting (got ${(stage7Share * 100).toFixed(1)}%, hist=${JSON.stringify(stageHist)})`
  );
  assert.ok(
    midStagesShare > 0.55,
    `Mid locomotor stages (1..6: walk/jog/cruise/stride/high-speed) must exceed 55% (got ${(midStagesShare * 100).toFixed(1)}%, hist=${JSON.stringify(stageHist)})`
  );

  // 3. Logical Multi-Pass Variety: ground passing (LOW_PASS + THROUGH_BALL) must lead over LOB_PASS!
  const lowPasses = passCounts[ActionType.LOW_PASS] || 0;
  const throughPasses = passCounts[ActionType.THROUGH_BALL] || 0;
  const lobPasses = passCounts[ActionType.LOB_PASS] || 0;
  const totalPasses = lowPasses + throughPasses + lobPasses;
  assert.ok(totalPasses >= 6, `expected active match passing (>= 6 passes in 25s, got ${totalPasses}: ${JSON.stringify(passCounts)})`);
  assert.ok(
    lowPasses + throughPasses >= lobPasses,
    `ground passing (LOW=${lowPasses} + THROUGH=${throughPasses}) must be >= aerial LOB_PASS (${lobPasses})`
  );
});
