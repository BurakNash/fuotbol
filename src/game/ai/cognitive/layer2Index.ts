import { BALL_RADIUS, PITCH_HALF_L } from '../../constants';
import { distXZ, getAttackDir } from '../../physics';
import { isPlayerSentOff } from '../../refereeFSM';
import { readLiveSkillsZeroGC } from '../../skills';
import { BodyGestureType, MatchEngineState, MatchPhase, PlayerRole, PlayerState, RestartType, TacticalIntent, TeamSide } from '../../types';
import { calibrateTrapSafePassPowerZeroGC, evaluate110CapsulePassCorridorZeroGC } from '../actingBrain';
import { computePerfilarsePelvisYawZeroGC } from '../positioning';
import { computeHalfTurnPelvisYaw, isPlayerOffside } from '../spatial';
import { AIBrainRuntime, getPlayerByGlobalSlot } from '../types';
import { clampCog, clampToPlayableBoundsXZZeroGC, getCanonicalSlot22 } from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  BoxArrivalSlotKind,
  COGNITIVE_CORRIDOR_WING_Z,
  CognitiveCarrierDirective,
  CognitiveLayerId,
  CognitiveOffBallDirective,
  FinishingStrikeKind,
  L2_BOX_RUN_SLOTS,
  L2_MIN_EXPLOITABLE_SEAM_WIDTH_M,
  OnBallActionKind,
  PassDeliveryArchetype,
  PenetrationRunKind,
} from './designerTypes';
import { scanDefensiveSeamsAndBlindspotsZeroGC } from './layer2BlindspotSeamScanner';
import { assignStaggeredPenaltyBoxRunsZeroGC } from './layer2BoxArrivalCoordinator';
import { coordinatePenetrationAndDecoyRunsZeroGC } from './layer2DecoyAndOffsideSync';
import {
  sampleLayer2BusPpcfZeroGC,
  sampleLayer2BusRsvZeroGC,
  stepLayer2SupportTrianglesZeroGC,
} from './layer2SupportGeometry';
import {
  consumePreQueuedOneTouchLayoffZeroGC,
  solveThirdManLookaheadChainsZeroGC,
} from './layer2ThirdManCombinatorics';

export * from './layer2SupportGeometry';
export * from './layer2ThirdManCombinatorics';
export * from './layer2BlindspotSeamScanner';
export * from './layer2DecoyAndOffsideSync';
export * from './layer2BoxArrivalCoordinator';

// MODULE: src/game/ai/cognitive/layer2Index.ts
const _xz2 = new Float32Array(2);

function tryRaiseCognitiveCallHandZeroGC(
  state: MatchEngineState,
  player: PlayerState,
  gesture: BodyGestureType,
  durSec: number
): void {
  if (
    state.phase !== MatchPhase.LIVE ||
    state.activeRestart !== null ||
    state.stats.halfClockSeconds < 0.38
  ) {
    return;
  }
  if (player.runCooldownTimer > 0 || player.callForBallTimer > 0.05) return;
  const spdSq = player.vel.x * player.vel.x + player.vel.z * player.vel.z;
  const dir = getAttackDir(player.team);
  const inBoxExpectingCross =
    state.ball.pos.x * dir > PITCH_HALF_L - 44.0 &&
    Math.abs(state.ball.pos.z) > 13.5 &&
    player.pos.x * dir > PITCH_HALF_L - 32.0 &&
    Math.abs(player.pos.z) < 20.0;
  if (spdSq < (inBoxExpectingCross ? 3.45 * 3.45 : 3.55 * 3.55)) return;
  if (player.brakingCutTimer > 0 || player.vel.x * player.accel.x + player.vel.z * player.accel.z < -2.5) return;

  const maxTeamCallers = inBoxExpectingCross ? 3 : state.ball.pos.x * dir > 10.0 ? 2 : 1;
  let teamWavingCount = 0;
  for (let i = 0; i < state.players.length; i++) {
    const other = state.players[i];
    if (other.team === player.team && other.callForBallTimer > 0.05) {
      teamWavingCount++;
      if (teamWavingCount >= maxTeamCallers) return;
    }
  }

  const dur = Math.min(durSec, 1.0);
  const armSide = player.pos.z >= state.ball.pos.z ? -1 : 1;
  player.callForBallTimer = dur;
  player.callArmSide = armSide;
  player.gestureType = gesture;
  player.gestureTimer = dur;
  player.gestureDuration = dur;
  player.gestureHandSide = armSide;
  player.runCooldownTimer = (inBoxExpectingCross ? 2.6 : 3.8) + (player.index % 4) * 0.45;
}

export function stepLayer2CognitivePipelineZeroGC(state: MatchEngineState, brainRt: AIBrainRuntime, pipe: AttackingCognitivePipelineSoA, possessionTeam: TeamSide, dt: number): void {
  let carrier: PlayerState | null = null, bestD = 999;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.id === state.ball.ownerId && p.team === possessionTeam) { carrier = p; break; }
    if (state.ball.ownerId === null && state.ball.targetReceiverId === p.id && p.team === possessionTeam && !isPlayerSentOff(state, p.id)) { carrier = p; break; }
    if (p.team === possessionTeam && p.role !== PlayerRole.GK && !isPlayerSentOff(state, p.id)) {
      const d = distXZ(p.pos, state.ball.pos);
      if (d < bestD) { bestD = d; carrier = p; }
    }
  }
  scanDefensiveSeamsAndBlindspotsZeroGC(state, brainRt, pipe, possessionTeam, carrier, dt);
  if (carrier) {
    stepLayer2SupportTrianglesZeroGC(state, brainRt, pipe, carrier);
    solveThirdManLookaheadChainsZeroGC(state, brainRt, pipe, carrier, dt);
  }
  coordinatePenetrationAndDecoyRunsZeroGC(state, brainRt, pipe, possessionTeam, carrier, dt);
  assignStaggeredPenaltyBoxRunsZeroGC(state, brainRt, pipe, possessionTeam, carrier);
}

export function buildLayer2OffBallDirectiveZeroGC(state: MatchEngineState, pipe: Readonly<AttackingCognitivePipelineSoA>, player: PlayerState, out: CognitiveOffBallDirective): CognitiveOffBallDirective {
  const slot = getCanonicalSlot22(player), tIdx: 0 | 1 = player.team === TeamSide.HOME ? 0 : 1;
  const l2s = pipe.layer2Structure, l2p = pipe.layer2Penetration;
  out.layerSource = CognitiveLayerId.L2_STRUCTURE;

  if (state.activeRestart?.type === RestartType.GOAL_KICK && player.team !== state.activeRestart.team) { out.handled = false; return out; }

  if (l2s.chainActive2[tIdx] === 1 && l2s.chainTimerSec2[tIdx] > 0) {
    if (l2s.chainRunnerSlot2[tIdx] === slot) {
      clampToPlayableBoundsXZZeroGC(l2s.chainThroughTargetXZ4[tIdx * 2], l2s.chainThroughTargetXZ4[tIdx * 2 + 1], _xz2, 0);
      out.handled = true; out.targetWorldX = _xz2[0]; out.targetWorldZ = _xz2[1];
      out.wantSprint = true; out.urgentBypassSettle = true;
      out.desiredPelvisYaw = Math.atan2(_xz2[1] - player.pos.z, _xz2[0] - player.pos.x);
      out.intent = TacticalIntent.RUN_THROUGH; out.candidateForCallHand = true;
      tryRaiseCognitiveCallHandZeroGC(state, player, BodyGestureType.POINT_RUN_IN_BEHIND, 0.96);
      return out;
    }
    if (l2s.chainWallSlot2[tIdx] === slot) {
      clampToPlayableBoundsXZZeroGC(l2s.chainWallBounceXZ4[tIdx * 2], l2s.chainWallBounceXZ4[tIdx * 2 + 1], _xz2, 0);
      out.handled = true; out.targetWorldX = _xz2[0]; out.targetWorldZ = _xz2[1];
      out.wantSprint = Math.hypot(_xz2[0] - player.pos.x, _xz2[1] - player.pos.z) > 2.8;
      out.urgentBypassSettle = true; out.desiredPelvisYaw = l2s.desiredOpenHipYaw22[slot] || computeHalfTurnPelvisYaw(player, state.ball.pos);
      out.intent = TacticalIntent.SUPPORT_POCKET; out.candidateForCallHand = true;
      return out;
    }
  }

  const base4 = tIdx * L2_BOX_RUN_SLOTS, base8 = base4 * 2;
  for (let s = 0; s < L2_BOX_RUN_SLOTS; s++) {
    if (l2p.boxSlotAssignee8[base4 + s] === slot) {
      clampToPlayableBoundsXZZeroGC(l2p.boxSlotTargetXZ16[base8 + s * 2], l2p.boxSlotTargetXZ16[base8 + s * 2 + 1], _xz2, 0);
      const tx = _xz2[0], tz = _xz2[1], d = Math.hypot(tx - player.pos.x, tz - player.pos.z);
      const isLateHold = s === BoxArrivalSlotKind.LATE_SPOT - 1 && d < 7.2 && l2p.boxSlotArrivalEta8[base4] > 0.78;
      out.handled = true; out.targetWorldX = isLateHold ? player.pos.x * 0.72 + tx * 0.28 : tx; out.targetWorldZ = tz;
      out.wantSprint = !isLateHold && d > 1.55; out.urgentBypassSettle = s !== BoxArrivalSlotKind.LATE_SPOT - 1;
      out.desiredPelvisYaw = computePerfilarsePelvisYawZeroGC(player, state.ball.pos, player.team);
      out.intent = isLateHold ? TacticalIntent.SUPPORT_POCKET : TacticalIntent.RUN_THROUGH;
      out.candidateForCallHand = !isLateHold && (l2p.inMarkerBlindspot01_22[slot] > 0.22 || d > 2.2);
      if (out.candidateForCallHand) {
        tryRaiseCognitiveCallHandZeroGC(state, player, BodyGestureType.POINT_RUN_IN_BEHIND, 0.96);
      }
      return out;
    }
  }

  const penKind = l2p.penetrationRunKind22[slot] as PenetrationRunKind;
  if (penKind !== PenetrationRunKind.NONE) {
    clampToPlayableBoundsXZZeroGC(l2p.penetrationTargetXZ44[slot * 2], l2p.penetrationTargetXZ44[slot * 2 + 1], _xz2, 0);
    const tx = _xz2[0], tz = _xz2[1];
    out.handled = true; out.targetWorldX = tx; out.targetWorldZ = tz;
    out.wantSprint = penKind !== PenetrationRunKind.CB_PIN && penKind !== PenetrationRunKind.BLINDSPOT_GHOST;
    out.urgentBypassSettle = penKind === PenetrationRunKind.OFFSIDE_SYNC || penKind === PenetrationRunKind.HARD_VCUT || penKind === PenetrationRunKind.PRIMARY_SEAM;
    out.desiredPelvisYaw = penKind === PenetrationRunKind.CB_PIN ? computePerfilarsePelvisYawZeroGC(player, state.ball.pos, player.team) : Math.atan2(tz - player.pos.z, tx - player.pos.x);
    out.intent = penKind === PenetrationRunKind.CB_PIN ? TacticalIntent.SUPPORT_POCKET : penKind === PenetrationRunKind.DECOY_DRAG && Math.abs(tz) > COGNITIVE_CORRIDOR_WING_Z ? TacticalIntent.OVERLAP_RUN : TacticalIntent.RUN_THROUGH;
    out.candidateForCallHand = penKind === PenetrationRunKind.PRIMARY_SEAM || penKind === PenetrationRunKind.OFFSIDE_SYNC || penKind === PenetrationRunKind.BLINDSPOT_GHOST || penKind === PenetrationRunKind.HARD_VCUT;
    if (out.candidateForCallHand) {
      tryRaiseCognitiveCallHandZeroGC(state, player, BodyGestureType.POINT_RUN_IN_BEHIND, 0.98);
    }
    return out;
  }

  const rawEqX = l2s.equilibriumTargetXZ44[slot * 2], rawEqZ = l2s.equilibriumTargetXZ44[slot * 2 + 1];
  if (rawEqX !== 0 || rawEqZ !== 0) {
    clampToPlayableBoundsXZZeroGC(rawEqX, rawEqZ, _xz2, 0);
    const eqX = _xz2[0], eqZ = _xz2[1], dEq = Math.hypot(eqX - player.pos.x, eqZ - player.pos.z);
    out.handled = true; out.targetWorldX = eqX; out.targetWorldZ = eqZ;
    out.wantSprint = dEq > 7.0 && player.stamina > 26; out.urgentBypassSettle = dEq > 3.4;
    out.desiredPelvisYaw = l2s.desiredOpenHipYaw22[slot] || computePerfilarsePelvisYawZeroGC(player, state.ball.pos, player.team);
    out.intent = dEq > 2.4 ? TacticalIntent.SUPPORT_POCKET : TacticalIntent.POSITIONAL;
    out.candidateForCallHand = dEq < 3.2 && sampleLayer2BusPpcfZeroGC(eqX, eqZ, player.team, pipe) > 0.56;
    if (out.candidateForCallHand && player.gestureTimer <= 0) {
      tryRaiseCognitiveCallHandZeroGC(state, player, BodyGestureType.ASK_BALL_TO_FEET, 0.84);
    }
    return out;
  }

  out.handled = false;
  return out;
}

export function maybeOverrideCarrierWithThirdManLayoffZeroGC(state: MatchEngineState, brainRt: AIBrainRuntime, pipe: AttackingCognitivePipelineSoA, carrier: PlayerState, ioDirective: CognitiveCarrierDirective): boolean {
  if (consumePreQueuedOneTouchLayoffZeroGC(state, brainRt, pipe, carrier, ioDirective)) return true;

  const tIdx: 0 | 1 = carrier.team === TeamSide.HOME ? 0 : 1;
  const l2s = pipe.layer2Structure, l2p = pipe.layer2Penetration, cSlot = getCanonicalSlot22(carrier);

  if (l2s.chainActive2[tIdx] === 1 && l2s.chainPasserSlot2[tIdx] === cSlot && l2s.chainLookaheadScore2[tIdx] > pipe.layer1PressBreak.selectedUtilityScore2[tIdx] + 0.03) {
    const wall = getPlayerByGlobalSlot(state.players, l2s.chainWallSlot2[tIdx]);
    if (wall) {
      const wx = l2s.chainWallBounceXZ4[tIdx * 2], wz = l2s.chainWallBounceXZ4[tIdx * 2 + 1];
      const dist = Math.hypot(wx - carrier.pos.x, wz - carrier.pos.z);
      ioDirective.handled = true; ioDirective.actionKind = OnBallActionKind.VERTICAL_PASS;
      ioDirective.deliveryArchetype = PassDeliveryArchetype.ZIPPED_GROUND; ioDirective.finishingStrikeKind = FinishingStrikeKind.NONE;
      ioDirective.targetReceiverId = wall.id; ioDirective.aimWorldX = wx; ioDirective.aimWorldY = BALL_RADIUS; ioDirective.aimWorldZ = wz;
      ioDirective.power01 = clampCog((dist - 5.0) / 34.0, 0.28, 0.88);
      ioDirective.wantSprint = false; ioDirective.wantKnockOn = false;
      return true;
    }
  }

  if (l2p.bestSeamWidthM2[tIdx] >= L2_MIN_EXPLOITABLE_SEAM_WIDTH_M * 0.85 && ioDirective.actionKind !== OnBallActionKind.GOAL_SHOT) {
    const offLineX = l2p.dynamicOffsideLineX2[tIdx];
    const dir = getAttackDir(carrier.team);
    const livePasser = readLiveSkillsZeroGC(carrier);
    const passerSkill01 = clampCog(livePasser.effPassPrecision * 0.56 + livePasser.effSpatialIqNorm * 0.44, 0, 1.12);
    const tickBucket = Math.floor(state.stats.halfClockSeconds * 5.0) + Math.floor(state.tickCount / 12);
    for (let i = 0; i < state.players.length; i++) {
      const r = state.players[i];
      if (r.team !== carrier.team || r.id === carrier.id || isPlayerSentOff(state, r.id)) continue;
      const rSlot = getCanonicalSlot22(r), pk = l2p.penetrationRunKind22[rSlot] as PenetrationRunKind;
      if ((pk === PenetrationRunKind.OFFSIDE_SYNC || pk === PenetrationRunKind.BLINDSPOT_GHOST || pk === PenetrationRunKind.PRIMARY_SEAM) && l2p.inMarkerBlindspot01_22[rSlot] >= 0.38) {
        const isOff = isPlayerOffside(r, offLineX, brainRt);
        if (isOff) {
          const overM = (r.pos.x - offLineX) * dir;
          if (overM > 1.25) continue;
          const roll01 = (((Math.imul(tickBucket + 11, 0x9e3779b1) ^ Math.imul(cSlot * 31 + rSlot, 0x85ebca6b)) >>> 0) % 10000) * 0.0001;
          const spotProb = clampCog(0.28 + passerSkill01 * 0.58 + (overM / 1.25) * 0.30 - (r.callForBallTimer > 0 ? 0.08 : 0), 0.16, 0.985);
          if (roll01 < spotProb) continue;
        }
        const sx = l2p.penetrationTargetXZ44[rSlot * 2], sz = l2p.penetrationTargetXZ44[rSlot * 2 + 1];
        const dist = Math.hypot(sx - carrier.pos.x, sz - carrier.pos.z);
        if (dist >= 7.0 && dist <= 58.0) {
          const vSafe = calibrateTrapSafePassPowerZeroGC(dist, 13.0 + dist * 0.43, false);
          const corr = evaluate110CapsulePassCorridorZeroGC(state, carrier, sx, sz, vSafe, false);
          const evalRsvX = isOff ? (offLineX * dir - 0.38) * dir : sx;
          const seamUtil = corr.clearProbability * (sampleLayer2BusRsvZeroGC(evalRsvX, sz, carrier.team, pipe) * 1.88 + 0.18);
          if (corr.clearProbability >= 0.52 && seamUtil > pipe.layer1PressBreak.selectedUtilityScore2[tIdx] - 0.02) {
            ioDirective.handled = true; ioDirective.actionKind = OnBallActionKind.THROUGH_BALL;
            ioDirective.deliveryArchetype = PassDeliveryArchetype.TOPSPIN_SKIP; ioDirective.finishingStrikeKind = FinishingStrikeKind.NONE;
            ioDirective.targetReceiverId = r.id; ioDirective.aimWorldX = sx; ioDirective.aimWorldY = BALL_RADIUS; ioDirective.aimWorldZ = sz;
            ioDirective.power01 = clampCog((vSafe - 10.0) / 18.0, 0.28, 0.92);
            ioDirective.wantSprint = false; ioDirective.wantKnockOn = false;
            return true;
          }
        }
      }
    }
  }
  return false;
}
