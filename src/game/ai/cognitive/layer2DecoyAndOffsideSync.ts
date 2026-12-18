import { computeEffectiveCleatFriction, injectCoMPerturbation } from '../../biomechanics';
import { MU_CLEAT_BASE, PENALTY_BOX_DEPTH, PENALTY_BOX_WIDTH, PITCH_HALF_L, PLAYER_WIDTH_SCALE, TURF_SURFACE_PROFILES } from '../../constants';
import { distXZ, getAttackDir } from '../../physics';
import { getOrCreateRealismRuntime, getPlayerSlot, KineticPitchVfxKind, pushKineticPitchEventZeroGC } from '../../realismRuntime';
import { isPlayerSentOff } from '../../refereeFSM';
import { computePhysicalCombatPower, readLiveSkillsZeroGC, triggerDefenderWeightShiftFreezeZeroGC, triggerKnockOnSurgeZeroGC } from '../../skills';
import { MatchEngineState, PlayerRole, PlayerState, TeamSide, TurfSurfacePreset } from '../../types';
import { CommitmentLeaseTier, tryAcquireCommitmentLeaseZeroGC } from '../actingBrain';
import { computeSpaceGenerationGain, isPlayerOffside } from '../spatial';
import { AIBrainRuntime, getPlayerByGlobalSlot } from '../types';
import { computeLayer2PenetrationSkillHooksZeroGC } from './designerActions';
import { clampCog, getCanonicalSlot22, isAllowedInsideOpponentBoxOpenPlayZeroGC, pushCognitiveOverlayZeroGC } from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  COGNITIVE_PLAYABLE_BOUND_X,
  COGNITIVE_PLAYABLE_BOUND_Z,
  CognitiveOverlayVfxKind,
  L2_BOX_D_TRAILER_OFFSET_M,
  L2_GAZE_AWAY_QUANTUM_WINDOW_SEC,
  L2_MIN_EXPLOITABLE_SEAM_WIDTH_M,
  PenetrationRunKind,
} from './designerTypes';

// MODULE: src/game/ai/cognitive/layer2DecoyAndOffsideSync.ts
export function stepHardVCutSeparationZeroGC(state: MatchEngineState, pipe: AttackingCognitivePipelineSoA, runner: PlayerState, marker: PlayerState | null, seamTargetX: number, seamTargetZ: number, dt: number): void {
  const l2p = pipe.layer2Penetration, rSlot = getCanonicalSlot22(runner), hk = computeLayer2PenetrationSkillHooksZeroGC(runner);
  const dir = getAttackDir(runner.team), realRt = getOrCreateRealismRuntime(state), pSlot = getPlayerSlot(runner);
  const surfProf = TURF_SURFACE_PROFILES[state.surface ?? TurfSurfacePreset.DRY_GRASS] ?? TURF_SURFACE_PROFILES[TurfSurfacePreset.DRY_GRASS];

  let phase = l2p.vCutStepCounter22[rSlot], timer = l2p.vCutTimerSec22[rSlot];
  if (phase === 0) { phase = 1; timer = 0.24; } else if (dt > 0) timer -= dt;

  if (phase === 1) {
    l2p.penetrationTargetXZ44[rSlot * 2] = clampCog(runner.pos.x - dir * 2.8, -COGNITIVE_PLAYABLE_BOUND_X, COGNITIVE_PLAYABLE_BOUND_X);
    l2p.penetrationTargetXZ44[rSlot * 2 + 1] = clampCog(runner.pos.z + (runner.pos.z >= 0 ? -1.5 : 1.5), -COGNITIVE_PLAYABLE_BOUND_Z, COGNITIVE_PLAYABLE_BOUND_Z);
    if (timer <= 0) {
      phase = 2; timer = 0.115;
      const exitYaw = Math.atan2(seamTargetZ - runner.pos.z, seamTargetX - runner.pos.x);
      runner.brakingCutTimer = Math.max(runner.brakingCutTimer, 0.12); runner.brakingCutDuration = 0.16;
      realRt.outerBrakeTimer[pSlot] = Math.max(realRt.outerBrakeTimer[pSlot], 0.125);
      realRt.pelvisWhipLeadYaw[pSlot] = exitYaw; realRt.pelvisWhipTimer[pSlot] = 0.16; realRt.sprintLaunchTimer[pSlot] = 1.15;
      if (marker && distXZ(runner.pos, marker.pos) < 3.6 * PLAYER_WIDTH_SCALE + 0.4) {
        const grip = computeEffectiveCleatFriction(runner.balance) * surfProf.cleatGripScale;
        const pert = 0.115 * hk.vCutShearTractionMult * PLAYER_WIDTH_SCALE * (MU_CLEAT_BASE / Math.max(0.65, grip));
        injectCoMPerturbation(marker, -dir * pert, (runner.pos.z >= marker.pos.z ? -1 : 1) * pert);
        if (hk.quantumShadowTurnPenaltySec > 0) triggerDefenderWeightShiftFreezeZeroGC(state, marker, hk.quantumShadowTurnPenaltySec);
      }
      pushKineticPitchEventZeroGC(realRt, KineticPitchVfxKind.PIVOT_CHEVRON, runner.pos.x, runner.pos.z, exitYaw, 0.88, 0.28, 0x34d399);
    }
  } else if (phase === 2) {
    l2p.penetrationTargetXZ44[rSlot * 2] = seamTargetX; l2p.penetrationTargetXZ44[rSlot * 2 + 1] = seamTargetZ;
    if (timer <= 0) { phase = 3; timer = 1.42; triggerKnockOnSurgeZeroGC(state, runner, 1.42); }
  } else {
    l2p.penetrationTargetXZ44[rSlot * 2] = seamTargetX; l2p.penetrationTargetXZ44[rSlot * 2 + 1] = seamTargetZ;
    if (timer <= 0) phase = 0;
  }
  l2p.vCutStepCounter22[rSlot] = phase; l2p.vCutTimerSec22[rSlot] = Math.max(0, timer);
}

export function coordinatePenetrationAndDecoyRunsZeroGC(state: MatchEngineState, brainRt: AIBrainRuntime, pipe: AttackingCognitivePipelineSoA, attackingTeam: TeamSide, carrier: PlayerState | null, dt: number): void {
  const l2p = pipe.layer2Penetration, tIdx: 0 | 1 = attackingTeam === TeamSide.HOME ? 0 : 1;
  const dir = getAttackDir(attackingTeam), oppGoalX = dir * PITCH_HALF_L;
  const offLineX = l2p.dynamicOffsideLineX2[tIdx], rawSeamX = l2p.bestSeamCenterXZ4[tIdx * 2], seamZ = l2p.bestSeamCenterXZ4[tIdx * 2 + 1];
  const seamW = l2p.bestSeamWidthM2[tIdx], backswing = l2p.passerBackswingPhase01_2[tIdx];
  const restMask = brainRt.restDefenseLockMask[tIdx];
  const thirdManSlot = pipe.layer2Structure.chainActive2[tIdx] === 1 ? pipe.layer2Structure.chainRunnerSlot2[tIdx] : -1;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.team !== attackingTeam) continue;
    const s = getCanonicalSlot22(p);
    if (l2p.penetrationRunKind22[s] !== PenetrationRunKind.HARD_VCUT || l2p.vCutStepCounter22[s] === 0) l2p.penetrationRunKind22[s] = PenetrationRunKind.NONE;
    l2p.pairedDecoyForSlot22[s] = -1; l2p.pinnedDefenderSlot22[s] = -1;
  }
  if (!carrier || seamW < L2_MIN_EXPLOITABLE_SEAM_WIDTH_M * 0.80) return;

  const seamInBox = (oppGoalX - rawSeamX) * dir < PENALTY_BOX_DEPTH + 0.8 && Math.abs(seamZ) < PENALTY_BOX_WIDTH * 0.5 + 1.0;
  let primarySlot = -1, bestPrimScore = 0.14, primaryMarker: PlayerState | null = null;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.team !== attackingTeam || p.id === carrier.id || p.role === PlayerRole.GK || p.role === PlayerRole.CB) continue;
    if (isPlayerSentOff(state, p.id) || (restMask & (1 << p.index)) !== 0 || p.stamina < 12) continue;
    const slot = getCanonicalSlot22(p);
    const overOffLineM = (p.pos.x - offLineX) * dir;
    if (slot === thirdManSlot || (isPlayerOffside(p, offLineX, brainRt) && overOffLineM > 1.15)) continue;
    const dSeam = Math.hypot(rawSeamX - p.pos.x, seamZ - p.pos.z);
    if (dSeam > 38.0) continue;
    const live = readLiveSkillsZeroGC(p), hk = computeLayer2PenetrationSkillHooksZeroGC(p);
    const quotaFit = seamInBox && !isAllowedInsideOpponentBoxOpenPlayZeroGC(p, state) ? -0.10 : 0.08;
    const score = (1.0 - dSeam / 42.0) * 0.42 + live.effAccelNorm * 0.24 + live.effAnticipationNorm * 0.18 + l2p.inMarkerBlindspot01_22[slot] * 0.28 + (0.16 - hk.sprintTorqueTauSec) * 0.8 + (p.role === PlayerRole.ST || p.role === PlayerRole.WG ? 0.18 : 0.10) + quotaFit;
    if (score > bestPrimScore) { bestPrimScore = score; primarySlot = slot; }
  }
  if (primarySlot < 0) return;
  const primary = getPlayerByGlobalSlot(state.players, primarySlot);
  if (!primary) return;

  const canBox = isAllowedInsideOpponentBoxOpenPlayZeroGC(primary, state);
  const seamX = seamInBox && !canBox ? oppGoalX - dir * L2_BOX_D_TRAILER_OFFSET_M : rawSeamX;
  let minMarkerD = 4.5;
  for (let j = 0; j < state.players.length; j++) {
    const opp = state.players[j];
    if (opp.team === attackingTeam || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
    const d = distXZ(primary.pos, opp.pos);
    if (d < minMarkerD) { minMarkerD = d; primaryMarker = opp; }
  }

  const pLive = readLiveSkillsZeroGC(primary);
  const pHk = computeLayer2PenetrationSkillHooksZeroGC(primary), realRt = getOrCreateRealismRuntime(state), pRealSlot = getPlayerSlot(primary);
  const onShoulder = Math.abs((offLineX - primary.pos.x) * dir) <= 4.2;
  const timingBucket = Math.floor(state.stats.halfClockSeconds * 2.2) + Math.floor(state.tickCount / 28);
  const timingHash = (((Math.imul(timingBucket + 17, 0x9e3779b1) ^ Math.imul(primarySlot + 1, 0x85ebca6b)) >>> 0) % 1000) * 0.001;
  const accidentalCreepM =
    timingHash > 0.76 + pLive.effSpatialIqNorm * 0.17
      ? (0.16 + (1.0 - pLive.effSpatialIqNorm) * 0.62) * clampCog((timingHash - 0.72) * 3.2, 0.25, 1.0)
      : 0;
  const effShoulderMargin = pHk.offsideMarginMeters - accidentalCreepM;

  if (l2p.penetrationRunKind22[primarySlot] === PenetrationRunKind.HARD_VCUT && l2p.vCutStepCounter22[primarySlot] > 0) {
    stepHardVCutSeparationZeroGC(state, pipe, primary, primaryMarker, seamX, seamZ, dt);
  } else if (backswing >= 0.14 && onShoulder) {
    l2p.penetrationRunKind22[primarySlot] = PenetrationRunKind.OFFSIDE_SYNC;
    let breakX = clampCog((offLineX * dir - effShoulderMargin + 3.8 + backswing * 8.4) * dir, -COGNITIVE_PLAYABLE_BOUND_X, COGNITIVE_PLAYABLE_BOUND_X);
    if (!canBox && (oppGoalX - breakX) * dir < PENALTY_BOX_DEPTH + 0.5 && Math.abs(seamZ) < PENALTY_BOX_WIDTH * 0.5) breakX = oppGoalX - dir * L2_BOX_D_TRAILER_OFFSET_M;
    l2p.penetrationTargetXZ44[primarySlot * 2] = breakX; l2p.penetrationTargetXZ44[primarySlot * 2 + 1] = seamZ;
    realRt.sprintLaunchTimer[pRealSlot] = Math.max(realRt.sprintLaunchTimer[pRealSlot], 1.15);
    if (primaryMarker && pHk.quantumShadowTurnPenaltySec > 0 && l2p.gazeAwayDurationSec22[primarySlot] >= L2_GAZE_AWAY_QUANTUM_WINDOW_SEC) {
      triggerDefenderWeightShiftFreezeZeroGC(state, primaryMarker, pHk.quantumShadowTurnPenaltySec);
    }
    pushKineticPitchEventZeroGC(realRt, KineticPitchVfxKind.PREDATOR_RING, primary.pos.x, primary.pos.z, primary.pelvisYaw, 0.82, 0.24, 0x10b981);
  } else if (primaryMarker && minMarkerD < 2.6 && l2p.inMarkerBlindspot01_22[primarySlot] < 0.45) {
    l2p.penetrationRunKind22[primarySlot] = PenetrationRunKind.HARD_VCUT;
    stepHardVCutSeparationZeroGC(state, pipe, primary, primaryMarker, seamX, seamZ, dt);
  } else if (l2p.gazeAwayDurationSec22[primarySlot] >= L2_GAZE_AWAY_QUANTUM_WINDOW_SEC && pHk.blindspotDriftSpeedMps > 1.15) {
    l2p.penetrationRunKind22[primarySlot] = PenetrationRunKind.BLINDSPOT_GHOST;
    let holdX = clampCog((offLineX * dir - effShoulderMargin + (backswing > 0.08 ? 4.8 : 0)) * dir, -COGNITIVE_PLAYABLE_BOUND_X, COGNITIVE_PLAYABLE_BOUND_X);
    if (!canBox && (oppGoalX - holdX) * dir < PENALTY_BOX_DEPTH + 0.5 && Math.abs(seamZ) < PENALTY_BOX_WIDTH * 0.5) holdX = oppGoalX - dir * L2_BOX_D_TRAILER_OFFSET_M;
    l2p.penetrationTargetXZ44[primarySlot * 2] = holdX; l2p.penetrationTargetXZ44[primarySlot * 2 + 1] = seamZ;
    if (primaryMarker && pHk.quantumShadowTurnPenaltySec > 0) triggerDefenderWeightShiftFreezeZeroGC(state, primaryMarker, pHk.quantumShadowTurnPenaltySec);
  } else {
    l2p.penetrationRunKind22[primarySlot] = PenetrationRunKind.PRIMARY_SEAM;
    l2p.penetrationTargetXZ44[primarySlot * 2] = clampCog(onShoulder && backswing < 0.12 ? (offLineX * dir - effShoulderMargin) * dir : seamX, -COGNITIVE_PLAYABLE_BOUND_X, COGNITIVE_PLAYABLE_BOUND_X);
    l2p.penetrationTargetXZ44[primarySlot * 2 + 1] = seamZ;
  }

  tryAcquireCommitmentLeaseZeroGC(brainRt, primarySlot, CommitmentLeaseTier.RUSH_WAVE, l2p.penetrationTargetXZ44[primarySlot * 2], l2p.penetrationTargetXZ44[primarySlot * 2 + 1], 0.72, bestPrimScore);
  pushCognitiveOverlayZeroGC(pipe, CognitiveOverlayVfxKind.SEAM_RAY, tIdx, primarySlot, primary.pos.x, 0.05, primary.pos.z, l2p.penetrationTargetXZ44[primarySlot * 2], 0.05, l2p.penetrationTargetXZ44[primarySlot * 2 + 1], seamW, 0.18, 0x10b981);

  let bestDecoySlot = -1, bestSgg = 0.018, bestDecoyX = 0, bestDecoyZ = 0, pinnedAssigned = false;
  for (let i = 0; i < state.players.length; i++) {
    const mate = state.players[i];
    if (mate.team !== attackingTeam || mate.id === carrier.id || mate.id === primary.id || mate.role === PlayerRole.GK || mate.role === PlayerRole.CB) continue;
    if (isPlayerSentOff(state, mate.id) || (restMask & (1 << mate.index)) !== 0) continue;
    const mSlot = getCanonicalSlot22(mate);
    if (mSlot === thirdManSlot || isPlayerOffside(mate, offLineX, brainRt)) continue;

    const mLive = readLiveSkillsZeroGC(mate);
    const cPow = computePhysicalCombatPower(mLive.effStrengthScalar, mate.massKg, mate.balance, mLive.effBalanceNorm, mate.matchStamina);
    if (!pinnedAssigned && (mate.role === PlayerRole.ST || cPow >= 0.96)) {
      for (let j = 0; j < state.players.length; j++) {
        const cb = state.players[j];
        if (cb.team === attackingTeam || cb.role !== PlayerRole.CB || isPlayerSentOff(state, cb.id)) continue;
        if (distXZ(mate.pos, cb.pos) <= 2.6 * PLAYER_WIDTH_SCALE + 0.35 && Math.abs(cb.pos.z - seamZ) > 3.2) {
          const mHk = computeLayer2PenetrationSkillHooksZeroGC(mate);
          let pinX = clampCog(Math.min(cb.pos.x * dir + 0.35 * PLAYER_WIDTH_SCALE, offLineX * dir - mHk.offsideMarginMeters) * dir, -COGNITIVE_PLAYABLE_BOUND_X, COGNITIVE_PLAYABLE_BOUND_X);
          const pinZ = clampCog(cb.pos.z + (cb.pos.z >= seamZ ? 1.05 : -1.05) * PLAYER_WIDTH_SCALE, -COGNITIVE_PLAYABLE_BOUND_Z, COGNITIVE_PLAYABLE_BOUND_Z);
          if ((oppGoalX - pinX) * dir < PENALTY_BOX_DEPTH + 0.4 && Math.abs(pinZ) < PENALTY_BOX_WIDTH * 0.5 && !isAllowedInsideOpponentBoxOpenPlayZeroGC(mate, state)) {
            pinX = oppGoalX - dir * L2_BOX_D_TRAILER_OFFSET_M;
          }
          l2p.penetrationRunKind22[mSlot] = PenetrationRunKind.CB_PIN; l2p.pinnedDefenderSlot22[mSlot] = getCanonicalSlot22(cb);
          l2p.penetrationTargetXZ44[mSlot * 2] = pinX; l2p.penetrationTargetXZ44[mSlot * 2 + 1] = pinZ;
          pinnedAssigned = true; break;
        }
      }
      if (l2p.penetrationRunKind22[mSlot] === PenetrationRunKind.CB_PIN) continue;
    }

    const dragSign = mate.pos.z >= seamZ ? 1.0 : -1.0;
    let candX = clampCog(Math.min(mate.pos.x * dir + 8.5, offLineX * dir - 0.6) * dir, -COGNITIVE_PLAYABLE_BOUND_X, COGNITIVE_PLAYABLE_BOUND_X);
    let candZ = clampCog(mate.pos.z + dragSign * 8.8, -COGNITIVE_PLAYABLE_BOUND_Z, COGNITIVE_PLAYABLE_BOUND_Z);
    if (Math.abs(candZ - seamZ) < 7.5) candZ = clampCog(seamZ + dragSign * 7.8, -COGNITIVE_PLAYABLE_BOUND_Z, COGNITIVE_PLAYABLE_BOUND_Z);
    if ((oppGoalX - candX) * dir < PENALTY_BOX_DEPTH + 0.4 && Math.abs(candZ) < PENALTY_BOX_WIDTH * 0.5 && !isAllowedInsideOpponentBoxOpenPlayZeroGC(mate, state)) {
      candX = oppGoalX - dir * L2_BOX_D_TRAILER_OFFSET_M;
    }
    const sgg = computeSpaceGenerationGain(mate, candX, candZ, carrier, state, brainRt) + (Math.hypot(mate.pos.x - seamX, mate.pos.z - seamZ) < 15.5 ? 0.034 : 0);
    l2p.spaceGenGain22[mSlot] = sgg;
    if (sgg > bestSgg) { bestSgg = sgg; bestDecoySlot = mSlot; bestDecoyX = candX; bestDecoyZ = candZ; }
  }

  if (bestDecoySlot >= 0) {
    l2p.penetrationRunKind22[bestDecoySlot] = PenetrationRunKind.DECOY_DRAG;
    l2p.pairedDecoyForSlot22[bestDecoySlot] = primarySlot;
    l2p.penetrationTargetXZ44[bestDecoySlot * 2] = bestDecoyX; l2p.penetrationTargetXZ44[bestDecoySlot * 2 + 1] = bestDecoyZ;
    const decoyP = getPlayerByGlobalSlot(state.players, bestDecoySlot);
    if (decoyP) pushCognitiveOverlayZeroGC(pipe, CognitiveOverlayVfxKind.DECOY_VEC, tIdx, bestDecoySlot, decoyP.pos.x, 0.05, decoyP.pos.z, bestDecoyX, 0.05, bestDecoyZ, bestSgg, 0.18, 0xf59e0b);
  }
}
