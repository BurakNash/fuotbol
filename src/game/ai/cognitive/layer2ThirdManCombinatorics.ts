import { RECEIVER_TRAP_MAX_SPEED } from '../../collisionTypes';
import { BALL_RADIUS, PENALTY_BOX_DEPTH, PENALTY_BOX_WIDTH, PITCH_HALF_L } from '../../constants';
import { distXZ, getAttackDir } from '../../physics';
import { isPlayerSentOff } from '../../refereeFSM';
import { readLiveSkillsZeroGC } from '../../skills';
import { MatchEngineState, PlayerRole, PlayerState, TeamSide } from '../../types';
import {
  calibrateTrapSafePassPowerZeroGC,
  CommitmentLeaseTier,
  evaluate110CapsulePassCorridorZeroGC,
  tryAcquireCommitmentLeaseZeroGC,
} from '../actingBrain';
import { computePerfilarsePelvisYawZeroGC } from '../positioning';
import { isPlayerOffside, sampleXT } from '../spatial';
import { AIBrainRuntime, getPlayerByGlobalSlot } from '../types';
import { computeLayer2StructureSkillHooksZeroGC } from './designerActions';
import {
  clampCog,
  computeBallisticDragDecayPP11,
  getCanonicalSlot22,
  isAllowedInsideOpponentBoxOpenPlayZeroGC,
  pushCognitiveOverlayZeroGC,
} from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  COGNITIVE_PLAYABLE_BOUND_X,
  COGNITIVE_PLAYABLE_BOUND_Z,
  CognitiveCarrierDirective,
  CognitiveOverlayVfxKind,
  FinishingStrikeKind,
  L2_BOX_D_TRAILER_OFFSET_M,
  L2_WALL_ONE_TOUCH_MAX_DWELL_SEC,
  OnBallActionKind,
  PassDeliveryArchetype,
} from './designerTypes';
import {
  sampleLayer2BusPpcfZeroGC,
  sampleLayer2BusRsvZeroGC,
} from './layer2SupportGeometry';

// MODULE: src/game/ai/cognitive/layer2ThirdManCombinatorics.ts
export function solveThirdManLookaheadChainsZeroGC(state: MatchEngineState, brainRt: AIBrainRuntime, pipe: AttackingCognitivePipelineSoA, carrier: PlayerState, dt: number): void {
  const l2s = pipe.layer2Structure, team = carrier.team, tIdx: 0 | 1 = team === TeamSide.HOME ? 0 : 1;
  const dir = getAttackDir(team), oppGoalX = dir * PITCH_HALF_L;
  const offLine = team === TeamSide.HOME ? brainRt.awayOffsideLineX : brainRt.homeOffsideLineX;
  const cSlot = getCanonicalSlot22(carrier);

  if (l2s.chainActive2[tIdx] === 1) {
    l2s.chainTimerSec2[tIdx] = Math.max(0, l2s.chainTimerSec2[tIdx] - dt);
    const runner = getPlayerByGlobalSlot(state.players, l2s.chainRunnerSlot2[tIdx]);
    if (l2s.chainTimerSec2[tIdx] <= 0 || !runner || isPlayerSentOff(state, runner.id) || isPlayerOffside(runner, offLine, brainRt)) l2s.chainActive2[tIdx] = 0;
    else if (state.ball.ownerId !== carrier.id || cSlot === l2s.chainWallSlot2[tIdx]) return;
  }

  let bestScore = 0.16, bestWall = -1, bestRunner = -1, bestWx = 0, bestWz = 0, bestTx = 0, bestTz = 0;
  for (let i = 0; i < state.players.length; i++) {
    const wall = state.players[i];
    if (wall.team !== team || wall.id === carrier.id || wall.role === PlayerRole.GK || isPlayerSentOff(state, wall.id) || isPlayerOffside(wall, offLine, brainRt)) continue;
    const dAB = distXZ(carrier.pos, wall.pos);
    if (dAB < 6.0 || dAB > 31.0 || (wall.pos.x - carrier.pos.x) * dir < 2.2) continue;

    const wSlot = getCanonicalSlot22(wall), wHk = computeLayer2StructureSkillHooksZeroGC(wall);
    const wx = l2s.equilibriumTargetXZ44[wSlot * 2] || wall.pos.x, wz = l2s.equilibriumTargetXZ44[wSlot * 2 + 1] || wall.pos.z;
    const vAB = calibrateTrapSafePassPowerZeroGC(dAB, 13.8 + dAB * 0.44, false);
    const corrAB = evaluate110CapsulePassCorridorZeroGC(state, carrier, wx, wz, vAB, false);
    if (corrAB.clearProbability < 0.56) continue;
    const tAB = dAB / Math.max(9.0, vAB * 0.5 * (1.0 + computeBallisticDragDecayPP11(dAB, vAB, false))) + L2_WALL_ONE_TOUCH_MAX_DWELL_SEC;

    for (let j = 0; j < state.players.length; j++) {
      const runner = state.players[j];
      if (runner.team !== team || runner.id === carrier.id || runner.id === wall.id || runner.role === PlayerRole.GK) continue;
      if (isPlayerSentOff(state, runner.id) || isPlayerOffside(runner, offLine, brainRt)) continue;

      const rLive = readLiveSkillsZeroGC(runner);
      let leadX = clampCog(Math.min((runner.pos.x + runner.vel.x * tAB + dir * 7.2) * dir, Math.max(runner.pos.x * dir, offLine * dir - 0.52) + 3.6) * dir, -COGNITIVE_PLAYABLE_BOUND_X, COGNITIVE_PLAYABLE_BOUND_X);
      const leadZ = clampCog(runner.pos.z * 0.88 + runner.vel.z * tAB * 0.65, -COGNITIVE_PLAYABLE_BOUND_Z, COGNITIVE_PLAYABLE_BOUND_Z);
      if ((oppGoalX - leadX) * dir < PENALTY_BOX_DEPTH + 0.4 && Math.abs(leadZ) < PENALTY_BOX_WIDTH * 0.5 + 0.6 && !isAllowedInsideOpponentBoxOpenPlayZeroGC(runner, state)) {
        leadX = oppGoalX - dir * L2_BOX_D_TRAILER_OFFSET_M;
      }
      if ((leadX - wx) * dir < -1.8) continue;

      const dBC = Math.hypot(leadX - wx, leadZ - wz);
      if (dBC < 5.2 || dBC > 28.5) continue;
      if (((wx - carrier.pos.x) * (leadX - wx) + (wz - carrier.pos.z) * (leadZ - wz)) / (dAB * dBC) > 0.78) continue;

      const dAC = Math.hypot(leadX - carrier.pos.x, leadZ - carrier.pos.z);
      const directCorr = evaluate110CapsulePassCorridorZeroGC(state, carrier, leadX, leadZ, 16.5, false);
      if (directCorr.clearProbability > 0.72 && dAC < 25.0) continue;

      const vBC = calibrateTrapSafePassPowerZeroGC(dBC, 12.8 + dBC * 0.40, false);
      const corrBC = evaluate110CapsulePassCorridorZeroGC(state, wall, leadX, leadZ, vBC, false);
      if (corrBC.clearProbability < 0.54) continue;

      const tBC = dBC / Math.max(8.5, vBC * 0.5 * (1.0 + computeBallisticDragDecayPP11(dBC, vBC, false)));
      const tRunner = rLive.sprintTauSec * 0.5 + Math.hypot(leadX - runner.pos.x, leadZ - runner.pos.z) / Math.max(4.4, rLive.effTopSpeedMps * 0.94);
      const syncErr = Math.abs(tAB + tBC - tRunner);
      if (syncErr > 0.88) continue;

      const oneTouchQual = clampCog(1.22 - wHk.oneTouchBounceDispersionScale * 0.45, 0.65, 1.15);
      const score = corrAB.clearProbability * corrBC.clearProbability * oneTouchQual * (sampleLayer2BusRsvZeroGC(leadX, leadZ, team, pipe) * 1.65 + sampleLayer2BusPpcfZeroGC(leadX, leadZ, team, pipe) * 0.18 + sampleXT(leadX, leadZ, team) * 0.78) + (1.0 - directCorr.clearProbability) * 0.15 - syncErr * 0.08;
      if (score > bestScore) {
        bestScore = score; bestWall = wSlot; bestRunner = getCanonicalSlot22(runner);
        bestWx = wx; bestWz = wz; bestTx = leadX; bestTz = leadZ;
      }
    }
  }

  if (bestWall >= 0 && bestRunner >= 0) {
    l2s.chainActive2[tIdx] = 1; l2s.chainPasserSlot2[tIdx] = cSlot; l2s.chainWallSlot2[tIdx] = bestWall; l2s.chainRunnerSlot2[tIdx] = bestRunner;
    l2s.chainWallBounceXZ4[tIdx * 2] = bestWx; l2s.chainWallBounceXZ4[tIdx * 2 + 1] = bestWz;
    l2s.chainThroughTargetXZ4[tIdx * 2] = bestTx; l2s.chainThroughTargetXZ4[tIdx * 2 + 1] = bestTz;
    l2s.chainLookaheadScore2[tIdx] = bestScore; l2s.chainTimerSec2[tIdx] = 2.45;

    const wallP = getPlayerByGlobalSlot(state.players, bestWall), runP = getPlayerByGlobalSlot(state.players, bestRunner);
    const tm = team === TeamSide.HOME ? brainRt.thirdManHome : brainRt.thirdManAway;
    tm.active = true; tm.source = 'TWO_STEP'; tm.passerId = carrier.id; tm.wallId = wallP ? wallP.id : null; tm.runnerId = runP ? runP.id : null;
    tm.timer = 2.45; tm.targetPos.x = bestTx; tm.targetPos.y = BALL_RADIUS; tm.targetPos.z = bestTz;

    tryAcquireCommitmentLeaseZeroGC(brainRt, bestRunner, CommitmentLeaseTier.THIRD_MAN, bestTx, bestTz, 2.05, bestScore);
    pushCognitiveOverlayZeroGC(pipe, CognitiveOverlayVfxKind.THIRD_MAN, tIdx, bestRunner, bestWx, 0.06, bestWz, bestTx, 0.06, bestTz, bestScore, 0.22, 0xa855f7);
  }
}

export function consumePreQueuedOneTouchLayoffZeroGC(state: MatchEngineState, brainRt: AIBrainRuntime, pipe: AttackingCognitivePipelineSoA, carrier: PlayerState, out: CognitiveCarrierDirective): boolean {
  const tIdx: 0 | 1 = carrier.team === TeamSide.HOME ? 0 : 1, l2s = pipe.layer2Structure;
  if (l2s.chainActive2[tIdx] === 0 || l2s.chainTimerSec2[tIdx] <= 0 || getCanonicalSlot22(carrier) !== l2s.chainWallSlot2[tIdx]) return false;

  const runner = getPlayerByGlobalSlot(state.players, l2s.chainRunnerSlot2[tIdx]);
  const offLine = carrier.team === TeamSide.HOME ? brainRt.awayOffsideLineX : brainRt.homeOffsideLineX;
  if (!runner || isPlayerSentOff(state, runner.id) || isPlayerOffside(runner, offLine, brainRt)) { l2s.chainActive2[tIdx] = 0; return false; }

  const tx = l2s.chainThroughTargetXZ4[tIdx * 2], tz = l2s.chainThroughTargetXZ4[tIdx * 2 + 1];
  const dist = Math.hypot(tx - carrier.pos.x, tz - carrier.pos.z);
  const vSafe = calibrateTrapSafePassPowerZeroGC(dist, clampCog(12.4 + dist * 0.42, 11.5, RECEIVER_TRAP_MAX_SPEED - 1.2), false);
  if (evaluate110CapsulePassCorridorZeroGC(state, carrier, tx, tz, vSafe, false).clearProbability < 0.38) { l2s.chainActive2[tIdx] = 0; return false; }

  if (carrier.trapTimer > L2_WALL_ONE_TOUCH_MAX_DWELL_SEC) carrier.trapTimer = L2_WALL_ONE_TOUCH_MAX_DWELL_SEC * 0.5;
  out.handled = true; out.actionKind = OnBallActionKind.THIRD_MAN_BOUNCE;
  out.deliveryArchetype = dist > 16.5 ? PassDeliveryArchetype.TOPSPIN_SKIP : PassDeliveryArchetype.ZIPPED_GROUND;
  out.finishingStrikeKind = FinishingStrikeKind.NONE; out.targetReceiverId = runner.id;
  out.aimWorldX = tx; out.aimWorldY = BALL_RADIUS; out.aimWorldZ = tz;
  out.power01 = clampCog((vSafe - 10.0) / 15.5, 0.24, 0.88);
  out.launchVelOverride = null; out.spinOmegaOverride = null;
  out.disguisedPelvisYaw = computePerfilarsePelvisYawZeroGC(carrier, state.ball.pos, carrier.team);
  out.wantSprint = false; out.wantKnockOn = false;
  l2s.chainActive2[tIdx] = 0; l2s.chainTimerSec2[tIdx] = 0;
  return true;
}
