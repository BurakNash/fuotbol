import { BALL_RADIUS, PITCH_HALF_L } from '../../constants';
import { getAttackDir } from '../../physics';
import { measureForwardDribbleSpaceZeroGC } from '../../touchPhysics';
import {
  BodyGestureType,
  MatchEngineState,
  MatchPhase,
  PlayerRole,
  PlayerState,
  TacticalIntent,
  TeamSide,
} from '../../types';
import { AIBrainRuntime, getPlayerByGlobalSlot } from '../types';
import { clampCog, getCanonicalSlot22 } from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  CognitiveCarrierDirective,
  CognitiveLayerId,
  CognitiveOffBallDirective,
  CounterRunwayChannel,
  FinishingStrikeKind,
  L3_COUNTER_RUNWAY_COUNT,
  L3_COUNTER_WAYPOINTS_PER_LANE,
  L3_KNOCK_ON_MIN_RUNWAY_M,
  MicroDuelMoveKind,
  OnBallActionKind,
  PassDeliveryArchetype,
} from './designerTypes';
import {
  assignCounterattackRunwaysZeroGC,
  evaluateEarlySlingshotThroughBallZeroGC,
  triggerLayer3OpenGrassKnockOnSurgeZeroGC,
} from './layer3CounterRunwaysAndSurge';
import { evaluate1v1IsolationAndMarkerCoMZeroGC } from './layer3IsolationBiomechReader';
import { detectTurnoverAndTriggerSlingshotZeroGC } from './layer3TurnoverSlingshot';
import {
  L3_CHOP_BURST_EXIT_SEC,
  step1v1WeightShiftExploitationZeroGC,
} from './layer3WeightShiftDuelSolver';

export * from './layer3TurnoverSlingshot';
export * from './layer3CounterRunwaysAndSurge';
export * from './layer3IsolationBiomechReader';
export * from './layer3WeightShiftDuelSolver';

// MODULE: src/game/ai/cognitive/layer3Index.ts

export function stepLayer3CognitivePipelineZeroGC(
  state: MatchEngineState,
  brainRt: AIBrainRuntime,
  pipe: AttackingCognitivePipelineSoA,
  possessionTeam: TeamSide,
  dt: number
): void {
  let carrier: PlayerState | null = null;
  if (state.ball.ownerId !== null) {
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      if (p.id === state.ball.ownerId && p.team === possessionTeam) {
        carrier = p;
        break;
      }
    }
  }

  const slingshotActive = detectTurnoverAndTriggerSlingshotZeroGC(
    state,
    brainRt,
    pipe,
    possessionTeam,
    dt
  );

  if (slingshotActive) {
    assignCounterattackRunwaysZeroGC(state, brainRt, pipe, possessionTeam, carrier);
    if (carrier) {
      evaluateEarlySlingshotThroughBallZeroGC(state, brainRt, pipe, carrier);
    }
  }

  if (carrier) {
    evaluate1v1IsolationAndMarkerCoMZeroGC(state, brainRt, pipe, carrier);
    step1v1WeightShiftExploitationZeroGC(state, brainRt, pipe, carrier, dt);
  } else {
    const tIdx: 0 | 1 = possessionTeam === TeamSide.HOME ? 0 : 1;
    pipe.layer3IsolationDuel.isolationActive2[tIdx] = 0;
  }
}

export function overrideCarrierWithLayer3TransitionOrDuelZeroGC(
  state: MatchEngineState,
  _brainRt: AIBrainRuntime,
  pipe: AttackingCognitivePipelineSoA,
  carrier: PlayerState,
  ioDirective: CognitiveCarrierDirective
): boolean {
  const tIdx: 0 | 1 = carrier.team === TeamSide.HOME ? 0 : 1;
  const l3s = pipe.layer3Slingshot;
  const l3d = pipe.layer3IsolationDuel;
  const cSlot = getCanonicalSlot22(carrier);
  const dir = getAttackDir(carrier.team);

  // Priority A: 100ms Turnover-to-Counterattack Slingshot Override (4-second directness window)
  if (l3s.directnessOverrideTimer2[tIdx] > 0) {
    if (l3s.earlyThroughTriggerReady2[tIdx] === 1) {
      const targetSlot = l3s.earlyThroughTargetSlot2[tIdx];
      const runner = getPlayerByGlobalSlot(state.players, targetSlot);
      if (runner) {
        const lx = l3s.earlyThroughLeadXZ4[tIdx * 2];
        const lz = l3s.earlyThroughLeadXZ4[tIdx * 2 + 1];
        const dist = Math.hypot(lx - carrier.pos.x, lz - carrier.pos.z);
        ioDirective.handled = true;
        ioDirective.actionKind = OnBallActionKind.THROUGH_BALL;
        ioDirective.deliveryArchetype =
          dist > 28.0 ? PassDeliveryArchetype.OUTSIDE_MAGNUS : PassDeliveryArchetype.TOPSPIN_SKIP;
        ioDirective.finishingStrikeKind = FinishingStrikeKind.NONE;
        ioDirective.targetReceiverId = runner.id;
        ioDirective.aimWorldX = lx;
        ioDirective.aimWorldY = BALL_RADIUS;
        ioDirective.aimWorldZ = lz;
        ioDirective.power01 = clampCog((dist - 6.0) / 36.0, 0.34, 0.92);
        ioDirective.wantSprint = true;
        ioDirective.wantKnockOn = false;
        return true;
      }
    }

    const hasHighValueAerialSwitchOrCross =
      ioDirective.handled &&
      ioDirective.deliveryArchetype === PassDeliveryArchetype.BACKSPIN_LOFT &&
      (ioDirective.actionKind === OnBallActionKind.TEMPO_SWITCH ||
        Math.abs(ioDirective.aimWorldZ - carrier.pos.z) >= 15.0 ||
        pipe.layer1PressBreak.markersWithin3mCount2[tIdx] >= 1);

    // If carrier has open grass runway ahead during counterattack (>= L3_KNOCK_ON_MIN_RUNWAY_M + 1.2m), ignite Knock-On Surge Carry!
    const goalYaw = Math.atan2(-carrier.pos.z * 0.25, dir * PITCH_HALF_L - carrier.pos.x);
    const surgeDx = Math.cos(goalYaw);
    const surgeDz = Math.sin(goalYaw);
    const openRunway = measureForwardDribbleSpaceZeroGC(carrier, surgeDx, surgeDz, state.players, state, 22.0);
    if (!hasHighValueAerialSwitchOrCross && openRunway >= L3_KNOCK_ON_MIN_RUNWAY_M + 1.2 && carrier.role !== PlayerRole.GK) {
      triggerLayer3OpenGrassKnockOnSurgeZeroGC(state, pipe, carrier, surgeDx, surgeDz);
      ioDirective.handled = true;
      ioDirective.actionKind = OnBallActionKind.PROGRESSIVE_CARRY;
      ioDirective.deliveryArchetype = PassDeliveryArchetype.ZIPPED_GROUND;
      ioDirective.finishingStrikeKind = FinishingStrikeKind.NONE;
      ioDirective.targetReceiverId = null;
      ioDirective.dribbleDirX = surgeDx;
      ioDirective.dribbleDirZ = surgeDz;
      ioDirective.aimWorldX = carrier.pos.x + surgeDx * 10.0;
      ioDirective.aimWorldY = BALL_RADIUS;
      ioDirective.aimWorldZ = carrier.pos.z + surgeDz * 10.0;
      ioDirective.wantSprint = true;
      ioDirective.wantKnockOn = true;
      return true;
    }
  }

  // Priority B: Active 1v1 Isolation & Weight-Shift Micro-Duel Confrontation
  // Never suppress high-probability finishing shots inside 21.5m or clean cross-field aerial switches/crosses
  const dGoal = Math.hypot(dir * PITCH_HALF_L - carrier.pos.x, carrier.pos.z);
  if (ioDirective.actionKind === OnBallActionKind.GOAL_SHOT && dGoal < 21.5) {
    return false;
  }
  if (
    ioDirective.handled &&
    ioDirective.deliveryArchetype === PassDeliveryArchetype.BACKSPIN_LOFT &&
    (ioDirective.actionKind === OnBallActionKind.TEMPO_SWITCH ||
      Math.abs(ioDirective.aimWorldZ - carrier.pos.z) >= 15.0)
  ) {
    return false;
  }

  const move = l3d.activeDuelMove22[cSlot] as MicroDuelMoveKind;
  if (l3d.isolationActive2[tIdx] === 1 && move !== MicroDuelMoveKind.NONE) {
    const timer = l3d.duelMovePhaseTimer22[cSlot];
    const inBaitSubPhase =
      (move === MicroDuelMoveKind.SHOULDER_FEINT && timer > L3_CHOP_BURST_EXIT_SEC) ||
      move === MicroDuelMoveKind.BAIT_HIP;
    const inHoverPause =
      move === MicroDuelMoveKind.HESITATION_BURST && timer > L3_CHOP_BURST_EXIT_SEC;

    const vx = inBaitSubPhase
      ? l3d.duelBaitDirXZ44[cSlot * 2]
      : l3d.duelExploitExitXZ44[cSlot * 2];
    const vz = inBaitSubPhase
      ? l3d.duelBaitDirXZ44[cSlot * 2 + 1]
      : l3d.duelExploitExitXZ44[cSlot * 2 + 1];
    const vLen = Math.hypot(vx, vz) || 1.0;
    const nx = vx / vLen;
    const nz = vz / vLen;

    ioDirective.handled = true;
    ioDirective.actionKind = OnBallActionKind.ISOLATION_DRIBBLE;
    ioDirective.deliveryArchetype = PassDeliveryArchetype.ZIPPED_GROUND;
    ioDirective.finishingStrikeKind = FinishingStrikeKind.NONE;
    ioDirective.targetReceiverId = null;
    ioDirective.dribbleDirX = inHoverPause ? nx * 0.25 : nx;
    ioDirective.dribbleDirZ = inHoverPause ? nz * 0.25 : nz;
    ioDirective.aimWorldX = carrier.pos.x + nx * 6.0;
    ioDirective.aimWorldY = BALL_RADIUS;
    ioDirective.aimWorldZ = carrier.pos.z + nz * 6.0;
    ioDirective.disguisedPelvisYaw = inBaitSubPhase
      ? Math.atan2(l3d.duelBaitDirXZ44[cSlot * 2 + 1], l3d.duelBaitDirXZ44[cSlot * 2])
      : undefined;
    ioDirective.wantSprint = !inBaitSubPhase && !inHoverPause;
    ioDirective.wantKnockOn =
      !inBaitSubPhase &&
      !inHoverPause &&
      measureForwardDribbleSpaceZeroGC(carrier, nx, nz, state.players, state, 16.0) >= L3_KNOCK_ON_MIN_RUNWAY_M + 1.5;
    if (ioDirective.wantKnockOn) {
      triggerLayer3OpenGrassKnockOnSurgeZeroGC(state, pipe, carrier, nx, nz);
    }
    return true;
  }

  return false;
}

export function overrideOffBallWithLayer3SlingshotRunwayZeroGC(
  state: MatchEngineState,
  pipe: Readonly<AttackingCognitivePipelineSoA>,
  player: PlayerState,
  ioDirective: CognitiveOffBallDirective
): boolean {
  const tIdx: 0 | 1 = player.team === TeamSide.HOME ? 0 : 1;
  const l3s = pipe.layer3Slingshot;
  if (l3s.directnessOverrideTimer2[tIdx] <= 0) {
    return false;
  }

  const slot = getCanonicalSlot22(player);
  const channel = l3s.assignedRunwayChannel22[slot] as CounterRunwayChannel;
  if (channel === CounterRunwayChannel.NONE || l3s.runnerReactionDelay22[slot] > 0.005) {
    return false;
  }

  const dir = getAttackDir(player.team);
  const wpBase =
    (tIdx * L3_COUNTER_RUNWAY_COUNT + channel) * L3_COUNTER_WAYPOINTS_PER_LANE * 2;

  // Pick earliest waypoint >= 4.2m ahead of runner so trajectory curves smoothly around defenders
  let targetX = l3s.runwayTargetXZ16[(tIdx * L3_COUNTER_RUNWAY_COUNT + channel) * 2];
  let targetZ = l3s.runwayTargetXZ16[(tIdx * L3_COUNTER_RUNWAY_COUNT + channel) * 2 + 1];

  for (let w = 0; w < L3_COUNTER_WAYPOINTS_PER_LANE; w++) {
    const wx = l3s.runwayWaypointsXZ128[wpBase + w * 2];
    const wz = l3s.runwayWaypointsXZ128[wpBase + w * 2 + 1];
    if ((wx - player.pos.x) * dir >= 3.8 || Math.hypot(wx - player.pos.x, wz - player.pos.z) >= 4.8) {
      targetX = wx;
      targetZ = wz;
      break;
    }
  }

  ioDirective.handled = true;
  ioDirective.layerSource = CognitiveLayerId.L3_TRANSITION;
  ioDirective.targetWorldX = targetX;
  ioDirective.targetWorldZ = targetZ;
  ioDirective.wantSprint = true;
  ioDirective.urgentBypassSettle = true;
  ioDirective.desiredPelvisYaw = Math.atan2(targetZ - player.pos.z, targetX - player.pos.x);
  ioDirective.intent =
    channel === CounterRunwayChannel.WEAK_FLANK
      ? TacticalIntent.OVERLAP_RUN
      : TacticalIntent.RUN_THROUGH;
  ioDirective.candidateForCallHand = channel !== CounterRunwayChannel.TRAILING_10;

  if (
    ioDirective.candidateForCallHand &&
    state.phase === MatchPhase.LIVE &&
    state.activeRestart === null &&
    state.stats.halfClockSeconds >= 0.38 &&
    player.runCooldownTimer <= 0 &&
    player.callForBallTimer <= 0.05 &&
    player.brakingCutTimer <= 0 &&
    player.vel.x * player.vel.x + player.vel.z * player.vel.z >= 3.55 * 3.55 &&
    player.vel.x * player.accel.x + player.vel.z * player.accel.z >= -2.5
  ) {
    const maxTeamCallers = state.ball.pos.x * dir > 10.0 ? 2 : 1;
    let teamWavingCount = 0;
    for (let i = 0; i < state.players.length; i++) {
      const other = state.players[i];
      if (other.team === player.team && other.callForBallTimer > 0.05) {
        teamWavingCount++;
      }
    }
    if (teamWavingCount < maxTeamCallers) {
      const armSide = player.pos.z >= state.ball.pos.z ? -1 : 1;
      player.gestureType = BodyGestureType.POINT_RUN_IN_BEHIND;
      player.gestureTimer = 0.88;
      player.gestureDuration = 0.88;
      player.gestureHandSide = armSide;
      player.callForBallTimer = 0.88;
      player.callArmSide = armSide;
      player.runCooldownTimer = 4.2 + (player.index % 4) * 0.55;
    }
  }
  return true;
}
