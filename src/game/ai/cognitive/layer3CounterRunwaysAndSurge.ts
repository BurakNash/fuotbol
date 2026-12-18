import { RECEIVER_TRAP_MAX_SPEED } from '../../collisionTypes';
import { getAttackDir } from '../../physics';
import { getOrCreateRealismRuntime, getPlayerSlot } from '../../realismRuntime';
import { isPlayerSentOff } from '../../refereeFSM';
import { readLiveSkillsZeroGC, triggerKnockOnSurgeZeroGC } from '../../skills';
import { measureForwardDribbleSpaceZeroGC } from '../../touchPhysics';
import { MatchEngineState, PlayerRole, PlayerState, TeamSide } from '../../types';
import {
  calibrateTrapSafePassPowerZeroGC,
  CommitmentLeaseTier,
  evaluate110CapsulePassCorridorZeroGC,
  tryAcquireCommitmentLeaseZeroGC,
} from '../actingBrain';
import { computeBiomechanicalCellInterceptZeroGC } from '../opportunitySensing';
import { computeOffsideLineX, isPlayerOffside, sampleXT } from '../spatial';
import { AIBrainRuntime, getPlayerByGlobalSlot } from '../types';
import { computeLayer3SlingshotSkillHooksZeroGC } from './designerActions';
import {
  clampCog,
  clampToPlayableBoundsXZZeroGC,
  getCanonicalSlot22,
  pushCognitiveOverlayZeroGC,
} from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  COGNITIVE_CORRIDOR_WING_Z,
  COGNITIVE_PLAYABLE_BOUND_X,
  COGNITIVE_PLAYABLE_BOUND_Z,
  CognitiveOverlayVfxKind,
  CounterRunwayChannel,
  L1_MAX_PASS_RANGE_M,
  L3_COUNTER_RUNWAY_COUNT,
  L3_COUNTER_WAYPOINTS_PER_LANE,
  L3_KNOCK_ON_MIN_RUNWAY_M,
} from './designerTypes';
import {
  L3_SPRINTER_MIN_STAMINA_PCT,
  sampleLayer3RsvAtWorldXZ,
} from './layer3TurnoverSlingshot';

// MODULE: src/game/ai/cognitive/layer3CounterRunwaysAndSurge.ts

const _laneTargetZScratch = new Float32Array(4);
const _laneTargetXScratch = new Float32Array(4);
const _xz2 = new Float32Array(2);

export function assignCounterattackRunwaysZeroGC(
  state: MatchEngineState,
  brainRt: AIBrainRuntime,
  pipe: AttackingCognitivePipelineSoA,
  attackingTeam: TeamSide,
  carrier: PlayerState | null
): void {
  const l3s = pipe.layer3Slingshot;
  const tIdx: 0 | 1 = attackingTeam === TeamSide.HOME ? 0 : 1;
  const baseLane4 = tIdx * L3_COUNTER_RUNWAY_COUNT;
  const baseTarget8 = baseLane4 * 2;
  const baseWp64 = tIdx * L3_COUNTER_RUNWAY_COUNT * L3_COUNTER_WAYPOINTS_PER_LANE * 2;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.team === attackingTeam) {
      l3s.assignedRunwayChannel22[getCanonicalSlot22(p)] = CounterRunwayChannel.NONE;
    }
  }
  for (let c = 0; c < L3_COUNTER_RUNWAY_COUNT; c++) {
    l3s.runwayAssigneeSlot8[baseLane4 + c] = -1;
  }

  if (l3s.directnessOverrideTimer2[tIdx] <= 0) {
    return;
  }

  const dir = getAttackDir(attackingTeam);
  const bx = carrier ? carrier.pos.x : state.ball.pos.x;
  const bz = carrier ? carrier.pos.z : state.ball.pos.z;
  const offLineX = computeOffsideLineX(attackingTeam, state.players, bx);
  const safeOnsideAttX = clampCog(offLineX * dir - 0.52, 4.0, COGNITIVE_PLAYABLE_BOUND_X - 1.2);
  const ballFlankSign = bz >= 0 ? 1.0 : -1.0;

  // 4 Vertical Counterattack Runways (PP1.1 86.02m width calibrated):
  // 0: BALL_SPEAR (ball-side half-space/flank vertical spear)
  // 1: CENTRAL_SEAM (between opposing CBs straight at goal)
  // 2: WEAK_FLANK (opposite-side burner stretching retreating backline)
  // 3: TRAILING_10 (late Zone-14 trailer arriving 12.5m behind spearhead for cutback/second-wave)
  _laneTargetXScratch[0] = safeOnsideAttX * dir;
  _laneTargetZScratch[0] = clampCog(bz + ballFlankSign * 9.5, -COGNITIVE_PLAYABLE_BOUND_Z + 1.5, COGNITIVE_PLAYABLE_BOUND_Z - 1.5);
  if (Math.abs(_laneTargetZScratch[0]) < 10.5) {
    _laneTargetZScratch[0] = ballFlankSign * 16.5;
  }

  const seamW = pipe.layer2Penetration.bestSeamWidthM2[tIdx];
  const seamZ = seamW >= 3.2 ? pipe.layer2Penetration.bestSeamCenterXZ4[tIdx * 2 + 1] : -ballFlankSign * 2.8;
  _laneTargetXScratch[1] = safeOnsideAttX * dir;
  _laneTargetZScratch[1] = clampCog(seamZ, -13.2, 13.2);

  _laneTargetXScratch[2] = safeOnsideAttX * dir;
  _laneTargetZScratch[2] = clampCog(-ballFlankSign * (COGNITIVE_CORRIDOR_WING_Z + 2.5), -COGNITIVE_PLAYABLE_BOUND_Z + 1.5, COGNITIVE_PLAYABLE_BOUND_Z - 1.5);

  _laneTargetXScratch[3] = clampCog((safeOnsideAttX - 12.5) * dir, -COGNITIVE_PLAYABLE_BOUND_X + 6.0, COGNITIVE_PLAYABLE_BOUND_X - 10.0);
  _laneTargetZScratch[3] = clampCog(-bz * 0.25, -10.5, 10.5);

  const restMask = brainRt.restDefenseLockMask[tIdx];
  let assignedMask = 0;
  const realRt = getOrCreateRealismRuntime(state);

  for (let ch = 0; ch < L3_COUNTER_RUNWAY_COUNT; ch++) {
    const tx = _laneTargetXScratch[ch];
    const tz = _laneTargetZScratch[ch];
    l3s.runwayTargetXZ16[baseTarget8 + ch * 2] = tx;
    l3s.runwayTargetXZ16[baseTarget8 + ch * 2 + 1] = tz;

    let bestSlot = -1;
    let bestScore = -999;

    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      if (p.team !== attackingTeam || p.role === PlayerRole.GK || p.role === PlayerRole.CB) continue;
      if (carrier && p.id === carrier.id) continue;
      if (isPlayerSentOff(state, p.id) || (restMask & (1 << p.index)) !== 0) continue;
      if ((assignedMask & (1 << p.index)) !== 0) continue;
      if (p.stamina < L3_SPRINTER_MIN_STAMINA_PCT || isPlayerOffside(p, offLineX, brainRt)) continue;

      const slot = getCanonicalSlot22(p);
      const live = readLiveSkillsZeroGC(p);
      const slingHk = computeLayer3SlingshotSkillHooksZeroGC(p);
      const distToLaneZ = Math.abs(p.pos.z - tz);
      if (distToLaneZ > 36.5) continue;

      const fwdAdv = (p.pos.x - bx) * dir;
      const roleFit =
        ch === CounterRunwayChannel.CENTRAL_SEAM
          ? p.role === PlayerRole.ST
            ? 0.36
            : 0.12
          : ch === CounterRunwayChannel.TRAILING_10
          ? p.role === PlayerRole.CM
            ? 0.38
            : 0.08
          : p.role === PlayerRole.WG || p.role === PlayerRole.FB
          ? 0.34
          : 0.14;

      const score =
        live.effSpeedNorm * 0.34 +
        live.effAccelNorm * 0.28 +
        (slingHk.knockOnTopSpeedMult - 1.0) * 1.4 +
        (p.stamina / 100.0) * 0.16 +
        roleFit +
        clampCog(fwdAdv / 32.0, -0.2, 0.28) -
        distToLaneZ * 0.016;

      if (score > bestScore) {
        bestScore = score;
        bestSlot = slot;
      }
    }

    if (bestSlot >= 0) {
      const runner = getPlayerByGlobalSlot(state.players, bestSlot);
      if (!runner) continue;
      assignedMask |= 1 << runner.index;
      l3s.runwayAssigneeSlot8[baseLane4 + ch] = bestSlot;
      l3s.assignedRunwayChannel22[bestSlot] = ch;

      // Populate 8 progressive curved waypoints avoiding closest intervening defender
      const wpOff = baseWp64 + ch * L3_COUNTER_WAYPOINTS_PER_LANE * 2;
      for (let w = 0; w < L3_COUNTER_WAYPOINTS_PER_LANE; w++) {
        const u = (w + 1) / L3_COUNTER_WAYPOINTS_PER_LANE;
        const smoothZ = u * u * (3.0 - 2.0 * u);
        let wx = runner.pos.x + (tx - runner.pos.x) * u;
        let wz = runner.pos.z + (tz - runner.pos.z) * smoothZ;

        // Lateral repulsion around retreating defender collision capsules
        for (let m = 0; m < state.players.length; m++) {
          const opp = state.players[m];
          if (opp.team === attackingTeam || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
          const dx = wx - opp.pos.x;
          const dz = wz - opp.pos.z;
          const dSq = dx * dx + dz * dz;
          if (dSq < 4.84 && dSq > 0.04) {
            const d = Math.sqrt(dSq);
            wz += (dz >= 0 ? 1.0 : -1.0) * (2.2 - d) * 0.85;
          }
        }
        if (wx * dir > safeOnsideAttX) wx = safeOnsideAttX * dir;
        clampToPlayableBoundsXZZeroGC(wx, wz, _xz2, 0);
        l3s.runwayWaypointsXZ128[wpOff + w * 2] = _xz2[0];
        l3s.runwayWaypointsXZ128[wpOff + w * 2 + 1] = _xz2[1];
      }

      // Engage front-loaded sprint launch once sub-100ms reaction delay elapses
      if (l3s.runnerReactionDelay22[bestSlot] <= 0.001) {
        const pSlot = getPlayerSlot(runner);
        realRt.sprintLaunchTimer[pSlot] = Math.max(realRt.sprintLaunchTimer[pSlot], 0.95);
        tryAcquireCommitmentLeaseZeroGC(
          brainRt,
          bestSlot,
          CommitmentLeaseTier.RUSH_WAVE,
          tx,
          tz,
          Math.min(2.2, l3s.directnessOverrideTimer2[tIdx]),
          0.32
        );
      }

      pushCognitiveOverlayZeroGC(
        pipe,
        CognitiveOverlayVfxKind.SLINGSHOT_LANE,
        tIdx,
        bestSlot,
        runner.pos.x,
        0.05,
        runner.pos.z,
        tx,
        0.05,
        tz,
        l3s.directnessOverrideTimer2[tIdx],
        0.16,
        0x22d3ee
      );
    }
  }
}

export function evaluateEarlySlingshotThroughBallZeroGC(
  state: MatchEngineState,
  brainRt: AIBrainRuntime,
  pipe: AttackingCognitivePipelineSoA,
  carrier: PlayerState
): boolean {
  const l3s = pipe.layer3Slingshot;
  const tIdx: 0 | 1 = carrier.team === TeamSide.HOME ? 0 : 1;
  l3s.earlyThroughTriggerReady2[tIdx] = 0;
  l3s.earlyThroughTargetSlot2[tIdx] = -1;

  if (l3s.directnessOverrideTimer2[tIdx] <= 0) return false;

  const dir = getAttackDir(carrier.team);
  const offLineX = computeOffsideLineX(carrier.team, state.players, carrier.pos.x);
  const openGrassM = l3s.openGrassBehindLineM2[tIdx];
  const carrierHooks = computeLayer3SlingshotSkillHooksZeroGC(carrier);
  const baseLane4 = tIdx * L3_COUNTER_RUNWAY_COUNT;

  let bestSlot = -1;
  let bestScore = 0.24;
  let bestLeadX = 0;
  let bestLeadZ = 0;

  for (let ch = 0; ch < 3; ch++) {
    const rSlot = l3s.runwayAssigneeSlot8[baseLane4 + ch];
    if (rSlot < 0 || l3s.runnerReactionDelay22[rSlot] > 0.005) continue;
    const runner = getPlayerByGlobalSlot(state.players, rSlot);
    if (!runner || isPlayerSentOff(state, runner.id) || isPlayerOffside(runner, offLineX, brainRt)) continue;

    const rLive = readLiveSkillsZeroGC(runner);
    const rHooks = computeLayer3SlingshotSkillHooksZeroGC(runner);
    const rTopSpd = rLive.effTopSpeedMps * rHooks.knockOnTopSpeedMult;

    // Project space-leading intercept point into open grass behind the high defensive line
    const spaceLeadM = clampCog(5.5 + openGrassM * 0.28, 5.2, 14.8);
    const maxLegalLeadAttX = Math.min(COGNITIVE_PLAYABLE_BOUND_X - 1.5, Math.max(runner.pos.x * dir, offLineX * dir - 0.35) + spaceLeadM);
    const leadX = maxLegalLeadAttX * dir;
    const leadZ = clampCog(
      l3s.runwayTargetXZ16[(baseLane4 + ch) * 2 + 1] * 0.65 + runner.pos.z * 0.35,
      -COGNITIVE_PLAYABLE_BOUND_Z + 1.0,
      COGNITIVE_PLAYABLE_BOUND_Z - 1.0
    );

    if ((leadX - carrier.pos.x) * dir < 7.5) continue;
    const passDist = Math.hypot(leadX - carrier.pos.x, leadZ - carrier.pos.z);
    const maxPassReach = Math.min(L1_MAX_PASS_RANGE_M, 46.0 + carrierHooks.longDrivenBouncePassBonus * 34.0);
    if (passDist < 8.5 || passDist > maxPassReach) continue;

    const safeLaunch = calibrateTrapSafePassPowerZeroGC(
      passDist,
      clampCog(13.5 + passDist * 0.44, 13.0, RECEIVER_TRAP_MAX_SPEED - 0.8),
      passDist > 34.0
    );
    const corr = evaluate110CapsulePassCorridorZeroGC(
      state,
      carrier,
      leadX,
      leadZ,
      safeLaunch,
      passDist > 34.0
    );
    if (corr.clearProbability < 0.48) continue;

    const tRunner =
      rLive.sprintTauSec * 0.65 + Math.hypot(leadX - runner.pos.x, leadZ - runner.pos.z) / Math.max(4.5, rTopSpd);
    let minDefT = 99.0;
    for (let j = 0; j < state.players.length; j++) {
      const opp = state.players[j];
      if (opp.team === carrier.team || isPlayerSentOff(state, opp.id)) continue;
      const tDef = computeBiomechanicalCellInterceptZeroGC(opp, leadX, leadZ);
      if (tDef < minDefT) minDefT = tDef;
    }

    const raceMarginSec = minDefT - tRunner;
    if (raceMarginSec < 0.14) continue;

    const xtVal = sampleXT(leadX, leadZ, carrier.team);
    const rsvVal = sampleLayer3RsvAtWorldXZ(leadX, leadZ, carrier.team, pipe);
    const score =
      corr.clearProbability *
        (0.32 + clampCog(raceMarginSec * 0.28, 0, 0.42) + xtVal * 1.35 + rsvVal * 1.2) +
      carrierHooks.longDrivenBouncePassBonus * 0.35;

    if (score > bestScore) {
      bestScore = score;
      bestSlot = rSlot;
      bestLeadX = leadX;
      bestLeadZ = leadZ;
    }
  }

  if (bestSlot >= 0) {
    l3s.earlyThroughTriggerReady2[tIdx] = 1;
    l3s.earlyThroughTargetSlot2[tIdx] = bestSlot;
    l3s.earlyThroughLeadXZ4[tIdx * 2] = bestLeadX;
    l3s.earlyThroughLeadXZ4[tIdx * 2 + 1] = bestLeadZ;
    return true;
  }
  return false;
}

export function triggerLayer3OpenGrassKnockOnSurgeZeroGC(
  state: MatchEngineState,
  pipe: Readonly<AttackingCognitivePipelineSoA>,
  carrier: PlayerState,
  moveDirX: number,
  moveDirZ: number
): boolean {
  const tIdx: 0 | 1 = carrier.team === TeamSide.HOME ? 0 : 1;
  const inSlingshot = pipe.layer3Slingshot.directnessOverrideTimer2[tIdx] > 0;
  const clearSpaceM = measureForwardDribbleSpaceZeroGC(carrier, moveDirX, moveDirZ, state.players, state, 24.0);
  const reqRunwayM = inSlingshot ? L3_KNOCK_ON_MIN_RUNWAY_M : 7.8;
  if (clearSpaceM < reqRunwayM || carrier.stamina < 16 || carrier.role === PlayerRole.GK) {
    return false;
  }

  const hooks = computeLayer3SlingshotSkillHooksZeroGC(carrier);
  const realRt = getOrCreateRealismRuntime(state);
  const slot = getPlayerSlot(carrier);
  const surgeDur = clampCog(1.15 + (hooks.knockOnTopSpeedMult - 1.05) * 3.2, 1.15, 1.85);

  realRt.knockOnSurgeTimer[slot] = Math.max(realRt.knockOnSurgeTimer[slot], surgeDur);
  realRt.sprintLaunchTimer[slot] = Math.max(realRt.sprintLaunchTimer[slot], 0.65);
  triggerKnockOnSurgeZeroGC(state, carrier, surgeDur);
  return true;
}
