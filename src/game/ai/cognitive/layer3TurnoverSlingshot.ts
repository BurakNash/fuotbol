import {
  GRID_CELL_SIZE,
  GRID_CELL_SIZE_X,
  GRID_COLS,
  GRID_MIN_X,
  GRID_MIN_Z,
  GRID_ROWS,
} from '../../collisionTypes';
import {
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
} from '../../constants';
import { getAttackDir } from '../../physics';
import {
  getOrCreateRealismRuntime,
  KineticPitchVfxKind,
  pushKineticPitchEventZeroGC,
} from '../../realismRuntime';
import { isPlayerSentOff } from '../../refereeFSM';
import {
  MatchEngineState,
  OffBallAttitude,
  PlayerRole,
  TeamSide,
} from '../../types';
import { computeOffsideLineX } from '../spatial';
import { AIBrainRuntime } from '../types';
import { computeLayer3SlingshotSkillHooksZeroGC } from './designerActions';
import { clampCog, getCanonicalSlot22 } from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  COGNITIVE_PLAYER_SLOTS,
  L3_COUNTER_RUNWAY_COUNT,
  L3_DIRECTNESS_OVERRIDE_DURATION_SEC,
  L3_TURNOVER_REACTION_CEILING_SEC,
} from './designerTypes';

// MODULE: src/game/ai/cognitive/layer3TurnoverSlingshot.ts

export const L3_OPEN_GRASS_MIN_DEPTH_M = 14.5;
export const L3_SPRINTER_MIN_STAMINA_PCT = 18.0;
export const L3_MIN_DISORGANIZATION_TRIGGER = 0.34;

export enum RecoveryPitchZone {
  DEEP_OWN_BOX = 0,
  OWN_DEFENSIVE_THIRD = 1,
  MIDDLE_LAUNCHPAD = 2,
  HIGH_COUNTERPRESS_STEAL = 3,
}

const _lastTrackedPossTeamMap = new WeakMap<MatchEngineState, Int8Array>();
const _oppDefZScratch = new Float32Array(11);

function getOrCreatePossTracker(state: MatchEngineState): Int8Array {
  let arr = _lastTrackedPossTeamMap.get(state);
  if (!arr) {
    arr = Int8Array.of(-1, 0);
    _lastTrackedPossTeamMap.set(state, arr);
  }
  return arr;
}

export function sampleLayer3RsvAtWorldXZ(
  wx: number,
  wz: number,
  team: TeamSide,
  pipe: Readonly<AttackingCognitivePipelineSoA>
): number {
  const arr = team === TeamSide.HOME ? pipe.layer1Spatial.rsvHome532 : pipe.layer1Spatial.rsvAway532;
  const fx = clampCog((wx - GRID_MIN_X) / GRID_CELL_SIZE_X - 0.5, 0, GRID_COLS - 1.001);
  const fz = clampCog((wz - GRID_MIN_Z) / GRID_CELL_SIZE - 0.5, 0, GRID_ROWS - 1.001);
  const c0 = Math.floor(fx);
  const r0 = Math.floor(fz);
  const tx = fx - c0;
  const tz = fz - r0;
  const idx = r0 * GRID_COLS + c0;
  return (
    (arr[idx] * (1.0 - tx) + arr[idx + 1] * tx) * (1.0 - tz) +
    (arr[idx + GRID_COLS] * (1.0 - tx) + arr[idx + GRID_COLS + 1] * tx) * tz
  );
}

export function sampleLayer3PpcfAtWorldXZ(
  wx: number,
  wz: number,
  team: TeamSide,
  pipe: Readonly<AttackingCognitivePipelineSoA>
): number {
  const arr = team === TeamSide.HOME ? pipe.layer1Spatial.ppcfHome532 : pipe.layer1Spatial.ppcfAway532;
  const fx = clampCog((wx - GRID_MIN_X) / GRID_CELL_SIZE_X - 0.5, 0, GRID_COLS - 1.001);
  const fz = clampCog((wz - GRID_MIN_Z) / GRID_CELL_SIZE - 0.5, 0, GRID_ROWS - 1.001);
  const c0 = Math.floor(fx);
  const r0 = Math.floor(fz);
  const tx = fx - c0;
  const tz = fz - r0;
  const idx = r0 * GRID_COLS + c0;
  return (
    (arr[idx] * (1.0 - tx) + arr[idx + 1] * tx) * (1.0 - tz) +
    (arr[idx + GRID_COLS] * (1.0 - tx) + arr[idx + GRID_COLS + 1] * tx) * tz
  );
}

export function classifyRecoveryPitchZoneZeroGC(
  ballWorldX: number,
  ballWorldZ: number,
  recoveringTeam: TeamSide
): RecoveryPitchZone {
  const dir = getAttackDir(recoveringTeam);
  const attX = ballWorldX * dir;
  if (
    attX <= -PITCH_HALF_L + PENALTY_BOX_DEPTH &&
    Math.abs(ballWorldZ) <= PENALTY_BOX_WIDTH * 0.5
  ) {
    return RecoveryPitchZone.DEEP_OWN_BOX;
  }
  if (attX < -PITCH_HALF_L / 3.0) {
    return RecoveryPitchZone.OWN_DEFENSIVE_THIRD;
  }
  if (attX <= PITCH_HALF_L * 0.25) {
    return RecoveryPitchZone.MIDDLE_LAUNCHPAD;
  }
  return RecoveryPitchZone.HIGH_COUNTERPRESS_STEAL;
}

export function quantifyOpponentDisorganizationZeroGC(
  state: MatchEngineState,
  recoveringTeam: TeamSide,
  recoveryZone: RecoveryPitchZone
): {
  disorganization01: number;
  trappedAheadCount: number;
  openGrassDepthM: number;
  viableSprintersCount: number;
  lateralGapStretchM: number;
} {
  const dir = getAttackDir(recoveringTeam);
  const ballAttX = state.ball.pos.x * dir;
  const offLineX = computeOffsideLineX(recoveringTeam, state.players, state.ball.pos.x);
  const offLineAttX = offLineX * dir;
  const openGrassDepthM = clampCog(PITCH_HALF_L - offLineAttX, 0, PITCH_HALF_L + 10.0);

  let trappedAheadCount = 0;
  let retreatingCaughtCount = 0;
  let defZCount = 0;
  let viableSprintersCount = 0;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) continue;

    if (p.team !== recoveringTeam) {
      const oppAttX = p.pos.x * dir;
      if (oppAttX < ballAttX - 0.8) {
        trappedAheadCount++;
      } else {
        if (_oppDefZScratch.length > defZCount) {
          _oppDefZScratch[defZCount++] = p.pos.z;
        }
        // Opponent still moving toward recovering team's own goal (wrong-footed momentum)
        if (p.vel.x * dir < -1.1) {
          retreatingCaughtCount++;
        }
      }
    } else if (
      p.id !== state.ball.ownerId &&
      p.stamina >= L3_SPRINTER_MIN_STAMINA_PCT &&
      p.anaerobicBuffer >= 0.09 &&
      (p.role === PlayerRole.ST || p.role === PlayerRole.WG || p.role === PlayerRole.CM || p.role === PlayerRole.FB)
    ) {
      viableSprintersCount++;
    }
  }

  for (let i = 1; i < defZCount; i++) {
    const key = _oppDefZScratch[i];
    let j = i - 1;
    while (j >= 0 && _oppDefZScratch[j] > key) {
      _oppDefZScratch[j + 1] = _oppDefZScratch[j];
      j--;
    }
    _oppDefZScratch[j + 1] = key;
  }

  let maxChannelGapM = 0;
  for (let i = 0; i < defZCount - 1; i++) {
    const gap = _oppDefZScratch[i + 1] - _oppDefZScratch[i];
    if (gap > maxChannelGapM) maxChannelGapM = gap;
  }
  if (defZCount <= 2) {
    maxChannelGapM = Math.max(maxChannelGapM, 27.6);
  }

  const trappedNorm = clampCog(trappedAheadCount / 6.0, 0, 1.0);
  const openGrassNorm = clampCog((openGrassDepthM - 10.0) / 38.0, 0, 1.0);
  const sprinterNorm = clampCog(viableSprintersCount / 3.0, 0, 1.0);
  const wrongFootNorm = clampCog(retreatingCaughtCount / 4.0, 0, 1.0);
  const gapNorm = clampCog((maxChannelGapM - 10.0) / 20.5, 0, 1.0);

  const zoneMultiplier =
    recoveryZone === RecoveryPitchZone.MIDDLE_LAUNCHPAD
      ? 1.12
      : recoveryZone === RecoveryPitchZone.HIGH_COUNTERPRESS_STEAL
      ? 1.18
      : recoveryZone === RecoveryPitchZone.OWN_DEFENSIVE_THIRD
      ? 1.04
      : 0.88;

  const rawDisorg =
    (trappedNorm * 0.30 +
      openGrassNorm * 0.28 +
      sprinterNorm * 0.16 +
      wrongFootNorm * 0.14 +
      gapNorm * 0.12) *
    zoneMultiplier;

  return {
    disorganization01: clampCog(rawDisorg, 0, 1.0),
    trappedAheadCount,
    openGrassDepthM,
    viableSprintersCount,
    lateralGapStretchM: maxChannelGapM,
  };
}

export function detectTurnoverAndTriggerSlingshotZeroGC(
  state: MatchEngineState,
  brainRt: AIBrainRuntime,
  pipe: AttackingCognitivePipelineSoA,
  possessionTeam: TeamSide,
  dt: number
): boolean {
  const l3s = pipe.layer3Slingshot;
  const tracker = getOrCreatePossTracker(state);
  const curTeamCode = state.ball.ownerId !== null ? (possessionTeam === TeamSide.HOME ? 0 : 1) : -1;
  const prevTeamCode = tracker[0];
  const activeIdx: 0 | 1 = possessionTeam === TeamSide.HOME ? 0 : 1;
  const otherIdx: 0 | 1 = activeIdx === 0 ? 1 : 0;

  // Decay active 4-second directness override & per-runner sub-100ms reaction delays
  for (let t = 0; t < 2; t++) {
    if (l3s.directnessOverrideTimer2[t] > 0 && dt > 0) {
      l3s.directnessOverrideTimer2[t] = Math.max(0, l3s.directnessOverrideTimer2[t] - dt);
      if (l3s.directnessOverrideTimer2[t] === 0) {
        for (let k = 0; k < L3_COUNTER_RUNWAY_COUNT; k++) {
          l3s.runwayAssigneeSlot8[t * L3_COUNTER_RUNWAY_COUNT + k] = -1;
        }
      }
    }
  }
  for (let s = 0; s < COGNITIVE_PLAYER_SLOTS; s++) {
    if (l3s.runnerReactionDelay22[s] > 0 && dt > 0) {
      l3s.runnerReactionDelay22[s] = Math.max(0, l3s.runnerReactionDelay22[s] - dt);
    }
  }

  let turnoverDetected = false;
  if (curTeamCode !== -1 && prevTeamCode !== -1 && curTeamCode !== prevTeamCode) {
    turnoverDetected = true;
  } else if (
    curTeamCode !== -1 &&
    tracker[1] === 1 &&
    brainRt.prevPossessionTeam !== possessionTeam
  ) {
    turnoverDetected = true;
  }

  if (curTeamCode !== -1) {
    tracker[0] = curTeamCode;
    tracker[1] = 0;
  } else {
    tracker[1] = 1;
  }

  // Immediately cancel opponent's counter override if they just lost the ball
  if (l3s.directnessOverrideTimer2[otherIdx] > 0 && state.ball.ownerId !== null) {
    l3s.directnessOverrideTimer2[otherIdx] = 0;
    l3s.earlyThroughTriggerReady2[otherIdx] = 0;
  }

  const zone = classifyRecoveryPitchZoneZeroGC(state.ball.pos.x, state.ball.pos.z, possessionTeam);
  const metrics = quantifyOpponentDisorganizationZeroGC(state, possessionTeam, zone);
  l3s.recoveryZoneCode2[activeIdx] = zone;
  l3s.trappedOpponentsAhead2[activeIdx] = metrics.trappedAheadCount;
  l3s.openGrassBehindLineM2[activeIdx] = metrics.openGrassDepthM;
  l3s.disorganizationIndex01_2[activeIdx] = metrics.disorganization01;

  if (!turnoverDetected) {
    return l3s.directnessOverrideTimer2[activeIdx] > 0;
  }

  l3s.lastTurnoverClock2[activeIdx] = state.stats.halfClockSeconds;

  const hasCounterViability =
    metrics.disorganization01 >= L3_MIN_DISORGANIZATION_TRIGGER &&
    (metrics.openGrassDepthM >= L3_OPEN_GRASS_MIN_DEPTH_M || zone === RecoveryPitchZone.HIGH_COUNTERPRESS_STEAL) &&
    metrics.viableSprintersCount >= 1;

  if (!hasCounterViability) {
    return false;
  }

  // Interrupt structured buildup within <=95ms: set exact 4.00s team-wide directness override
  l3s.directnessOverrideTimer2[activeIdx] = L3_DIRECTNESS_OVERRIDE_DURATION_SEC;

  // Clear slow positional rotation leases so runners explode vertically immediately
  const rotBase = activeIdx * 2;
  for (let r = rotBase; r < rotBase + 2 && r < brainRt.rotationPool.length; r++) {
    brainRt.rotationPool[r].active = false;
    brainRt.rotationPool[r].ttl = 0;
  }

  const realRt = getOrCreateRealismRuntime(state);
  realRt.turnoverSlingshotTimer[activeIdx] = L3_DIRECTNESS_OVERRIDE_DURATION_SEC;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.team !== possessionTeam || isPlayerSentOff(state, p.id)) continue;
    const slot = getCanonicalSlot22(p);
    const hk = computeLayer3SlingshotSkillHooksZeroGC(p);
    // Individual sub-100ms [8ms .. 95ms] cognitive reaction latency
    l3s.runnerReactionDelay22[slot] =
      p.id === state.ball.ownerId ? 0.0 : clampCog(hk.reactionLatencySec, 0.008, L3_TURNOVER_REACTION_CEILING_SEC);
    p.settledAtTarget = false;
    p.attitudeState = OffBallAttitude.ENERGIZED;
    p.attitudeTimer = L3_DIRECTNESS_OVERRIDE_DURATION_SEC;

    if (p.id === state.ball.ownerId) {
      pushKineticPitchEventZeroGC(
        realRt,
        KineticPitchVfxKind.SHOCK_RING,
        p.pos.x,
        p.pos.z,
        p.pelvisYaw,
        1.28,
        0.34,
        0x10b981
      );
    }
  }

  return true;
}
