import { PENALTY_BOX_DEPTH, PITCH_HALF_L, PITCH_HALF_W } from '../constants';
import { clamp, distXZ, evaluatePassLaneBlockPenalty, getAttackDir, wrapAngle } from '../physics';
import {
  getOrCreateRealismRuntime,
  getPlayerSlot,
  KineticPitchVfxKind,
  pushKineticPitchEventZeroGC,
} from '../realismRuntime';
import { isPlayerSentOff } from '../refereeFSM';
import { readLiveSkillsZeroGC } from '../skills';
import { measureForwardDribbleSpaceZeroGC } from '../touchPhysics';
import {
  ActionType,
  BodyGestureType,
  MatchEngineState,
  MatchPhase,
  OffBallAttitude,
  OffBallTemperament,
  PlayerRole,
  PlayerState,
  TacticalIntent,
  TeamSide,
  Vec3,
} from '../types';
import { computePerfilarsePelvisYawZeroGC } from './positioning';
import { getScanningPerceptionZeroGC } from './scanningBrain';
import {
  computeZone20,
  isDefenderBallWatching,
  sampleCachedPPCF,
  ZONE_LANES,
  zoneCenterWorld,
} from './spatial';
import {
  AIBrainRuntime,
  DirectiveKind,
  ensurePlayerOffBallFields,
  getGlobalSlot,
  getPlayerByGlobalSlot,
  RotationLease,
  ScoringPurposeMode,
  TacticalDirective,
} from './types';

const _zoneCenterScratch: Vec3 = { x: 0, y: 0, z: 0 };

function isHumanLocked(p: PlayerState, state: MatchEngineState): boolean {
  return (
    p.team === TeamSide.HOME &&
    !state.aiAutoPlayActive &&
    p.id === state.controlledPlayerId
  );
}

function isEligibleOffBall(p: PlayerState, state: MatchEngineState): boolean {
  return (
    p.role !== PlayerRole.GK &&
    p.id !== state.ball.ownerId &&
    p.slideTimer <= 0 &&
    !isPlayerSentOff(state, p.id) &&
    !isHumanLocked(p, state)
  );
}

function findPlayerByIdZeroGC(
  players: readonly PlayerState[],
  id: string | null
): PlayerState | null {
  if (!id) return null;
  for (let i = 0; i < players.length; i++) {
    if (players[i].id === id) return players[i];
  }
  return null;
}

export function emitDirective(
  rt: AIBrainRuntime,
  sender: PlayerState,
  receiverSlot: number,
  targetOppSlot: number,
  kind: DirectiveKind,
  gesture: BodyGestureType,
  targetX: number,
  targetZ: number,
  ttl: number
): void {
  const senderSlot = getGlobalSlot(sender);
  if (senderSlot < 0) return;

  let chosen: TacticalDirective | null = null;
  let lowestTtl = Infinity;
  for (let i = 0; i < rt.directiveBus.length; i++) {
    const d = rt.directiveBus[i];
    if (d.active && d.senderSlot === senderSlot && d.kind === kind) {
      chosen = d;
      break;
    }
    if (!d.active) {
      chosen = d;
      break;
    }
    if (d.ttl < lowestTtl) {
      lowestTtl = d.ttl;
      chosen = d;
    }
  }
  if (!chosen) return;

  chosen.active = true;
  chosen.team = sender.team;
  chosen.senderSlot = senderSlot;
  chosen.receiverSlot = receiverSlot;
  chosen.targetOppSlot = targetOppSlot;
  chosen.kind = kind;
  chosen.gesture = gesture;
  chosen.targetX = targetX;
  chosen.targetZ = targetZ;
  chosen.ttl = ttl;

  const senderSpdSq = sender.vel.x * sender.vel.x + sender.vel.z * sender.vel.z;
  const isCallGesture =
    gesture === BodyGestureType.ASK_BALL_TO_FEET ||
    gesture === BodyGestureType.POINT_RUN_IN_BEHIND;
  // Calling-for-ball arm raises require active running speed (>=3.15 m/s) and strictly obey per-player cooldown
  if (
    (isCallGesture &&
      sender.callForBallTimer <= 0.05 &&
      sender.runCooldownTimer <= 0 &&
      sender.brakingCutTimer <= 0 &&
      senderSpdSq >= 3.55 * 3.55 &&
      sender.vel.x * sender.accel.x + sender.vel.z * sender.accel.z >= -2.5) ||
    (!isCallGesture &&
      sender.gestureTimer <= 0 &&
      sender.callForBallTimer <= 0.05 &&
      senderSpdSq < 18.0)
  ) {
    const visualTtl = isCallGesture ? Math.min(ttl, 0.92) : Math.min(ttl, 0.48);
    sender.gestureType = gesture;
    sender.gestureTimer = visualTtl;
    sender.gestureDuration = visualTtl;
    sender.gestureTargetYaw = Math.atan2(targetZ - sender.pos.z, targetX - sender.pos.x);

    const rel = wrapAngle(sender.gestureTargetYaw - sender.pelvisYaw);
    sender.gestureHandSide =
      gesture === BodyGestureType.CALM_HOLD_SHAPE ||
      gesture === BodyGestureType.FRUSTRATED_ARMS_OUT ||
      gesture === BodyGestureType.CLAP_ENCOURAGE
        ? 0
        : rel < 0
          ? -1
          : 1;
  }
}

function raiseHungryRunHandZeroGC(
  state: MatchEngineState,
  p: PlayerState,
  refPos: Vec3,
  minDurSec: number,
  gesture: BodyGestureType = BodyGestureType.POINT_RUN_IN_BEHIND
): void {
  if (
    state.phase !== MatchPhase.LIVE ||
    state.activeRestart !== null ||
    state.stats.halfClockSeconds < 0.38
  ) {
    return;
  }
  if (p.runCooldownTimer > 0 || p.callForBallTimer > 0.05 || p.brakingCutTimer > 0) return;
  const spdSq = p.vel.x * p.vel.x + p.vel.z * p.vel.z;
  if (spdSq < 3.55 * 3.55 || p.vel.x * p.accel.x + p.vel.z * p.accel.z < -2.5) return;

  const dir = getAttackDir(p.team);
  const maxTeamCallers = refPos.x * dir > 10.0 ? 2 : 1;
  let teamWavingCount = 0;
  for (let i = 0; i < state.players.length; i++) {
    const other = state.players[i];
    if (other.team === p.team && other.callForBallTimer > 0.05) {
      teamWavingCount++;
      if (teamWavingCount >= maxTeamCallers) return;
    }
  }

  const dur = Math.min(minDurSec, 0.98);
  const armSide = p.pos.z >= refPos.z ? -1 : 1;
  p.callForBallTimer = dur;
  p.callArmSide = armSide;
  p.gestureType = gesture;
  p.gestureTimer = dur;
  p.gestureDuration = dur;
  p.gestureHandSide = armSide;
  p.runCooldownTimer = 4.0 + (p.index % 4) * 0.55;
}

function isTargetClearOfTeammatesZeroGC(
  state: MatchEngineState,
  p: PlayerState,
  candX: number,
  candZ: number,
  minClearM: number
): boolean {
  const posClearSq = minClearM * 0.84 * (minClearM * 0.84);
  const tgtClearSq = minClearM * minClearM;
  for (let i = 0; i < state.players.length; i++) {
    const mate = state.players[i];
    if (
      mate.team !== p.team ||
      mate.id === p.id ||
      mate.role === PlayerRole.GK ||
      isPlayerSentOff(state, mate.id)
    ) {
      continue;
    }
    const dxP = mate.pos.x - candX;
    const dzP = mate.pos.z - candZ;
    if (dxP * dxP + dzP * dzP < posClearSq) return false;
    const dxT = mate.aiTargetPos.x - candX;
    const dzT = mate.aiTargetPos.z - candZ;
    if (dxT * dxT + dzT * dzT < tgtClearSq) return false;
  }
  return true;
}

function update20ZoneOccupancy(state: MatchEngineState, rt: AIBrainRuntime): void {
  rt.zoneCountHome.fill(0);
  rt.zoneCountAway.fill(0);
  rt.laneCountHome.fill(0);
  rt.laneCountAway.fill(0);
  rt.stratumCountHome.fill(0);
  rt.stratumCountAway.fill(0);

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    ensurePlayerOffBallFields(p);
    if (p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) continue;
    const { zoneId, lane, stratum } = computeZone20(p.pos.x, p.pos.z, p.team);
    p.zoneId = zoneId;
    if (p.team === TeamSide.HOME) {
      rt.zoneCountHome[zoneId]++;
      rt.laneCountHome[lane]++;
      rt.stratumCountHome[stratum]++;
    } else {
      rt.zoneCountAway[zoneId]++;
      rt.laneCountAway[lane]++;
      rt.stratumCountAway[stratum]++;
    }
  }
}

function maintainRotationPool(
  state: MatchEngineState,
  rt: AIBrainRuntime,
  possessionTeam: TeamSide,
  dt: number
): void {
  for (let i = 0; i < rt.rotationPool.length; i++) {
    const lease = rt.rotationPool[i];
    if (!lease.active) continue;
    lease.ttl -= dt;
    let shouldAbort = lease.ttl <= 0 || lease.team !== possessionTeam;
    if (!shouldAbort) {
      for (let k = 0; k < 3; k++) {
        const slot = lease.slots[k];
        if (slot < 0) continue;
        const p = getPlayerByGlobalSlot(state.players, slot);
        if (
          !p ||
          isPlayerSentOff(state, p.id) ||
          isHumanLocked(p, state) ||
          p.id === state.ball.ownerId ||
          p.stamina < 24 ||
          p.anaerobicBuffer < 0.1
        ) {
          shouldAbort = true;
          break;
        }
      }
    }
    if (shouldAbort) {
      for (let k = 0; k < 3; k++) {
        const p = getPlayerByGlobalSlot(state.players, lease.slots[k]);
        if (p) p.rotationSlotRole = 0;
      }
      lease.active = false;
      lease.kind = 'NONE';
      lease.ttl = 0;
      lease.slots.fill(-1);
    }
  }
}

function trySpawnTeamRotation(
  team: TeamSide,
  state: MatchEngineState,
  rt: AIBrainRuntime
): void {
  const baseIdx = team === TeamSide.HOME ? 0 : 2;
  const lease: RotationLease = rt.rotationPool[baseIdx];
  if (lease.active) return;

  const dir = getAttackDir(team);
  const ballAttX = state.ball.pos.x * dir;
  if (ballAttX < -30) return;

  const offsideLineX = team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
  const onsideCapX = clamp(offsideLineX * dir - 0.75, 2, PITCH_HALF_L - 4.8) * dir;
  const rightFlank = state.ball.pos.z * dir >= 0;
  const wgShirt = rightFlank ? 7 : 11;
  const fbShirt = rightFlank ? 2 : 3;
  const cmShirt = rightFlank ? 8 : 10;

  let wg: PlayerState | null = null;
  let fb: PlayerState | null = null;
  let cm: PlayerState | null = null;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.team !== team) continue;
    if (p.shirtNumber === wgShirt) wg = p;
    else if (p.shirtNumber === fbShirt) fb = p;
    else if (p.shirtNumber === cmShirt) cm = p;
  }

  if (
    wg &&
    fb &&
    cm &&
    isEligibleOffBall(wg, state) &&
    isEligibleOffBall(fb, state) &&
    isEligibleOffBall(cm, state) &&
    wg.stamina > 32 &&
    fb.stamina > 34 &&
    cm.stamina > 30 &&
    wg.anaerobicBuffer > 0.16 &&
    fb.anaerobicBuffer > 0.18
  ) {
    const flankWorldSign = rightFlank ? dir : -dir;
    const wgTargetX = clamp(
      Math.min((state.ball.pos.x + dir * 13) * dir, onsideCapX * dir - 0.35) * dir,
      -PITCH_HALF_L + 4,
      PITCH_HALF_L - 5
    );
    const wgTargetZ = flankWorldSign * 11.2;
    const fbTargetX = clamp(
      Math.min((state.ball.pos.x + dir * 14.5) * dir, onsideCapX * dir - 0.35) * dir,
      -PITCH_HALF_L + 6,
      PITCH_HALF_L - 5
    );
    const fbTargetZ = flankWorldSign * (PITCH_HALF_W - 3.6);
    const cmTargetX = clamp(state.ball.pos.x - dir * 5.5, -PITCH_HALF_L + 10, PITCH_HALF_L - 10);
    const cmTargetZ = flankWorldSign * 18.5;

    lease.active = true;
    lease.team = team;
    lease.kind = 'WIDE_TRIANGLE';
    lease.ttl = 1.95;
    lease.slots[0] = getGlobalSlot(wg);
    lease.slots[1] = getGlobalSlot(fb);
    lease.slots[2] = getGlobalSlot(cm);
    lease.targetsXZ[0] = wgTargetX;
    lease.targetsXZ[1] = wgTargetZ;
    lease.targetsXZ[2] = fbTargetX;
    lease.targetsXZ[3] = fbTargetZ;
    lease.targetsXZ[4] = cmTargetX;
    lease.targetsXZ[5] = cmTargetZ;
    wg.rotationSlotRole = 1;
    fb.rotationSlotRole = 2;
    cm.rotationSlotRole = 3;

    emitDirective(
      rt,
      cm,
      lease.slots[1],
      -1,
      'SPACE_RUN',
      BodyGestureType.DIRECT_TEAMMATE_SPACE,
      fbTargetX,
      fbTargetZ,
      1.35
    );
  }
}

function updateDefensiveResponsibilitiesAndRestDefense(
  defendingTeam: TeamSide,
  attackingTeam: TeamSide,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  dt: number
): void {
  const defIdx = defendingTeam === TeamSide.HOME ? 0 : 1;
  const atkIdx = attackingTeam === TeamSide.HOME ? 0 : 1;
  const defDir = getAttackDir(defendingTeam);
  const atkDir = getAttackDir(attackingTeam);
  const defTac = defendingTeam === TeamSide.HOME ? rt.homeTactics : rt.awayTactics;

  for (let s = 0; s < 22; s++) {
    if (rt.handoffTimerSec[s] > 0) {
      rt.handoffTimerSec[s] = Math.max(0, rt.handoffTimerSec[s] - dt);
      if (rt.handoffTimerSec[s] === 0) {
        rt.handoffLockSlot[s] = -1;
      }
    }
    const lockedOpp = rt.handoffLockSlot[s];
    if (lockedOpp >= 0) {
      const defP = getPlayerByGlobalSlot(state.players, s);
      const oppP = getPlayerByGlobalSlot(state.players, lockedOpp);
      if (
        !defP ||
        !oppP ||
        isPlayerSentOff(state, defP.id) ||
        isPlayerSentOff(state, oppP.id) ||
        distXZ(defP.pos, oppP.pos) > 20.0
      ) {
        rt.handoffLockSlot[s] = -1;
        rt.handoffTimerSec[s] = 0;
      }
    }
  }

  const owner = findPlayerByIdZeroGC(state.players, state.ball.ownerId);
  let carrierClosedBack = false;
  let carrierUnderPressure = false;
  if (owner && owner.team === attackingTeam) {
    const faceForward = Math.cos(owner.facing) * atkDir;
    carrierClosedBack = faceForward < -0.25;
    for (let i = 0; i < state.players.length; i++) {
      const d = state.players[i];
      if (d.team === defendingTeam && d.role !== PlayerRole.GK && distXZ(d.pos, owner.pos) < 3.4) {
        carrierUnderPressure = true;
        break;
      }
    }
  }

  const blCoord = defendingTeam === TeamSide.HOME ? rt.homeBackline : rt.awayBackline;
  const baseLineAtt = -PITCH_HALF_L * 0.54 + (defTac.lineHeight - 50) * 0.20;
  const ballPullAtt = state.ball.pos.x * defDir * 0.42 - 8.5;
  const stepMod = carrierClosedBack || carrierUnderPressure ? 2.2 : -3.2;
  const maxAllowedAtt = state.ball.pos.x * defDir > 16.0 ? 1.5 : -4.0;
  const rawDesiredAtt = clamp(
    baseLineAtt + ballPullAtt + stepMod,
    -(PITCH_HALF_L - 14.0),
    maxAllowedAtt
  );
  const blAtt = blCoord.targetLineX * defDir;
  const desiredLineAtt = Math.abs(blAtt) > 0.01 ? blAtt * 0.6 + rawDesiredAtt * 0.4 : rawDesiredAtt;
  const desiredLineWorldX = desiredLineAtt * defDir;
  const prevLineX = rt.backlineTargetX[defIdx];
  rt.backlineTargetX[defIdx] = desiredLineWorldX;

  if ((desiredLineWorldX - prevLineX) * defDir > 1.8) {
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      if (
        p.team === defendingTeam &&
        p.shirtNumber === 4 &&
        isEligibleOffBall(p, state) &&
        p.gestureTimer <= 0
      ) {
        p.attitudeState = OffBallAttitude.COMMANDING;
        p.attitudeTimer = 1.4;
        emitDirective(
          rt,
          p,
          -1,
          -1,
          'STEP_LINE',
          BodyGestureType.PUSH_LINE_UP,
          p.pos.x + defDir * 12,
          p.pos.z,
          1.1
        );
        break;
      }
    }
  }

  rt.vacatedCoverSlot.fill(-1);
  rt.vacatedCoverZone.fill(-1);

  let activeDefOutfield = 0;
  let activeAtkOutfield = 0;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) continue;
    if (p.team === defendingTeam) activeDefOutfield++;
    else activeAtkOutfield++;
  }
  const isUnderloaded = activeDefOutfield < activeAtkOutfield;

  for (let i = 0; i < state.players.length; i++) {
    const presser = state.players[i];
    if (
      presser.team !== defendingTeam ||
      presser.role === PlayerRole.GK ||
      isPlayerSentOff(state, presser.id)
    ) {
      continue;
    }
    if (presser.tacticalIntent !== TacticalIntent.PRESS_BALL) continue;

    const anchorX = presser.anchorX * PITCH_HALF_L * 0.85 * defDir;
    const anchorZ = presser.anchorZ * PITCH_HALF_W * 0.82 * defDir;
    const { zoneId: vacatedZone } = computeZone20(anchorX, anchorZ, defendingTeam);

    let bestCover: PlayerState | null = null;
    let bestCoverDist = 20.0;
    for (let j = 0; j < state.players.length; j++) {
      const mate = state.players[j];
      if (
        mate.team !== defendingTeam ||
        mate.id === presser.id ||
        !isEligibleOffBall(mate, state)
      ) {
        continue;
      }
      if (mate.role !== PlayerRole.CB && mate.role !== PlayerRole.FB && mate.role !== PlayerRole.CM) {
        continue;
      }
      const d = Math.hypot(mate.pos.x - anchorX, mate.pos.z - anchorZ);
      if (d < bestCoverDist) {
        bestCoverDist = d;
        bestCover = mate;
      }
    }
    if (bestCover) {
      const coverSlot = getGlobalSlot(bestCover);
      const presserSlot = getGlobalSlot(presser);
      if (coverSlot >= 0) {
        rt.vacatedCoverSlot[coverSlot] = presserSlot;
        rt.vacatedCoverZone[coverSlot] = vacatedZone;
        bestCover.assignedCoverZoneId = vacatedZone;
        bestCover.attitudeState = OffBallAttitude.URGENT_COVER;
        bestCover.attitudeTimer = 1.2;
      }
    }
  }

  const markMap = defendingTeam === TeamSide.HOME ? rt.homeMarkingMap : rt.awayMarkingMap;
  for (let i = 0; i < state.players.length; i++) {
    const defA = state.players[i];
    if (
      defA.team !== defendingTeam ||
      (defA.role !== PlayerRole.CB && defA.role !== PlayerRole.FB) ||
      !isEligibleOffBall(defA, state)
    ) {
      continue;
    }
    const defASlot = getGlobalSlot(defA);
    if (defASlot < 0 || rt.handoffLockSlot[defASlot] >= 0) continue;

    const markedId = markMap.get(defA.id);
    if (!markedId) continue;
    const runner = findPlayerByIdZeroGC(state.players, markedId);
    if (!runner || isPlayerSentOff(state, runner.id)) continue;

    if (isUnderloaded && defA.role === PlayerRole.CB && Math.abs(runner.pos.z) > 12.0) {
      continue;
    }

    const defAnchorZ = defA.anchorZ * PITCH_HALF_W * 0.82 * defDir;
    const runnerDriftFromA = Math.abs(runner.pos.z - defAnchorZ);
    if (runnerDriftFromA < 9.5) continue;

    let bestNeighbor: PlayerState | null = null;
    let bestNeighborDrift = runnerDriftFromA - 2.5;
    for (let j = 0; j < state.players.length; j++) {
      const defB = state.players[j];
      if (
        defB.team !== defendingTeam ||
        defB.id === defA.id ||
        (defB.role !== PlayerRole.CB && defB.role !== PlayerRole.FB && defB.role !== PlayerRole.CM) ||
        !isEligibleOffBall(defB, state)
      ) {
        continue;
      }
      const bSlot = getGlobalSlot(defB);
      if (bSlot < 0 || rt.handoffLockSlot[bSlot] >= 0) continue;
      const bAnchorZ = defB.anchorZ * PITCH_HALF_W * 0.82 * defDir;
      const dB = Math.abs(runner.pos.z - bAnchorZ);
      if (dB < bestNeighborDrift && distXZ(defB.pos, runner.pos) < 16.0) {
        bestNeighborDrift = dB;
        bestNeighbor = defB;
      }
    }
    if (bestNeighbor) {
      const neighborSlot = getGlobalSlot(bestNeighbor);
      const runnerSlot = getGlobalSlot(runner);
      if (neighborSlot >= 0 && runnerSlot >= 0) {
        rt.handoffLockSlot[neighborSlot] = runnerSlot;
        rt.handoffTimerSec[neighborSlot] = 1.2;
        emitDirective(
          rt,
          defA,
          neighborSlot,
          runnerSlot,
          'MAN_HANDOFF',
          BodyGestureType.POINT_MAN_HANDOFF,
          runner.pos.x,
          runner.pos.z,
          1.15
        );
      }
    }
  }

  let restMask = 0;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.team !== attackingTeam || isPlayerSentOff(state, p.id)) continue;
    if (p.shirtNumber === 4 || p.shirtNumber === 5 || p.shirtNumber === 6) {
      restMask |= 1 << p.index;
    }
  }
  rt.restDefenseLockMask[atkIdx] = restMask;
}

const _purposeScratchScores = new Float32Array(4);
const _purposeCandidateOrder = new Int8Array(11);
const _purposeCandidateDist = new Float32Array(11);
const _lastPurposePossTeamByRt = new WeakMap<AIBrainRuntime, number>();

/**
 * 4-Mode Off-Ball Scoring-Purpose Optional Choosing Brain (Zero-GC):
 * Each attacking teammate evaluates the live game state for the purpose of scoring and selects one of:
 * - RUNNING (bursting into an open forward gap/channel toward goal)
 * - MAKING_THROUGH_BALLS (timing a deep run behind the defensive line for a through pass/lob)
 * - WAITING_FOR_CROSSES (holding/arriving in staggered near-post, penalty-spot, or far-post box pockets)
 * - WAITING_FOR_PASSES (presenting an unmarked diagonal passing pocket / triangle between lines)
 * Team-wide coordination guarantees balanced attacking structure (max 2 through-ball sprinters,
 * up to 3 staggered cross targets in wide crossing situations, and >= 1 crisp passing triangle option).
 */
export function assignTeamScoringPurposeModesZeroGC(
  state: MatchEngineState,
  rt: AIBrainRuntime,
  possessionTeam: TeamSide
): void {
  const dir = getAttackDir(possessionTeam);
  const teamIdx = possessionTeam === TeamSide.HOME ? 0 : 1;
  const offsideLineX = possessionTeam === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
  const safeOnsideAttX = clamp(offsideLineX * dir - 0.35, 2, PITCH_HALF_L - 3.6);
  const spaceBehindDef = Math.max(0, PITCH_HALF_L - safeOnsideAttX);
  const owner = findPlayerByIdZeroGC(state.players, state.ball.ownerId);
  const refPos =
    owner && owner.team === possessionTeam
      ? owner.pos
      : state.ball.passTarget && state.ball.lastTouchTeam === possessionTeam
        ? state.ball.passTarget
        : state.ball.pos;

  const ballAttX = refPos.x * dir;
  const inWideCrossZone = ballAttX > 6.0 && Math.abs(refPos.z) > 12.5;
  const inDeepAttackZone = ballAttX > 18.0;
  const hasLiveGap = rt.attacking.bestSeamWidth[teamIdx] >= 2.8;
  const restMask = rt.restDefenseLockMask[teamIdx];

  // Collect eligible attacking outfielders sorted by proximity to opponent goal (attackers pick spearhead roles first)
  let candCount = 0;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    const slot = getGlobalSlot(p);
    if (slot < 0) continue;
    if (p.team !== possessionTeam) {
      rt.scoringPurposeMode22[slot] = ScoringPurposeMode.WAITING_FOR_PASSES;
      continue;
    }
    if (p.role === PlayerRole.GK || p.id === state.ball.ownerId || isPlayerSentOff(state, p.id)) {
      rt.scoringPurposeMode22[slot] = ScoringPurposeMode.WAITING_FOR_PASSES;
      continue;
    }
    if (candCount < 11) {
      _purposeCandidateOrder[candCount] = i;
      _purposeCandidateDist[candCount] = PITCH_HALF_L - p.pos.x * dir;
      candCount++;
    }
  }

  // Insertion sort (<=10 elements, zero-GC) so closest-to-goal attackers select box/through roles first
  for (let i = 1; i < candCount; i++) {
    const keyIdx = _purposeCandidateOrder[i];
    const keyVal = _purposeCandidateDist[i];
    let j = i - 1;
    while (j >= 0 && _purposeCandidateDist[j] > keyVal) {
      _purposeCandidateOrder[j + 1] = _purposeCandidateOrder[j];
      _purposeCandidateDist[j + 1] = _purposeCandidateDist[j];
      j--;
    }
    _purposeCandidateOrder[j + 1] = keyIdx;
    _purposeCandidateDist[j + 1] = keyVal;
  }

  let throughCount = 0;
  let crossWaitCount = 0;
  let gapRunCount = 0;
  let passWaitCount = 0;
  const phaseBucket = Math.floor(state.stats.halfClockSeconds * 0.45);

  for (let c = 0; c < candCount; c++) {
    const p = state.players[_purposeCandidateOrder[c]];
    const slot = getGlobalSlot(p);
    if (slot < 0) continue;
    const isRestLocked = (restMask & (1 << p.index)) !== 0;
    const pAttX = p.pos.x * dir;
    const dToRef = distXZ(p.pos, refPos);
    const liveSk = readLiveSkillsZeroGC(p);

    // Defenders & locked rest-defense stay poised as structured passing outlets unless open flank gap beckons
    if (p.role === PlayerRole.CB || (isRestLocked && p.shirtNumber === 6)) {
      rt.scoringPurposeMode22[slot] = ScoringPurposeMode.WAITING_FOR_PASSES;
      passWaitCount++;
      continue;
    }

    const fwdSpace = measureForwardDribbleSpaceZeroGC(p, dir, 0, state.players, state, 20.0);
    const ppcf = sampleCachedPPCF(p.pos.x, p.pos.z, p.team, rt);
    const roomToOffside = safeOnsideAttX - pAttX;
    const varietyWave = (((phaseBucket + p.index * 3 + p.shirtNumber) % 5) - 2) * 0.055;

    // 1. RUNNING: open forward channel / gap surge toward goal
    let sRun = 0.24 + clamp((fwdSpace - 5.0) / 14.0, 0, 0.56);
    if (hasLiveGap && Math.abs(rt.attacking.bestSeamZ[teamIdx] - p.pos.z) < 20.0) sRun += 0.16;
    if (p.role === PlayerRole.WG || p.role === PlayerRole.FB || p.shirtNumber === 8) sRun += 0.12;
    if (roomToOffside < 2.2) sRun -= 0.25;
    if (gapRunCount >= 3) sRun -= 0.34;
    sRun += varietyWave;

    // 2. MAKING_THROUGH_BALLS: timing a deep run behind the defensive line
    let sThrough = 0.18;
    if (spaceBehindDef >= 9.0 && pAttX > -18.0 && dToRef >= 8.0 && dToRef <= 52.0) {
      sThrough += clamp(spaceBehindDef / 34.0, 0.12, 0.44);
      sThrough += liveSk.effSpatialIqNorm * 0.14;
      if (p.role === PlayerRole.ST) sThrough += 0.24;
      else if (p.role === PlayerRole.WG) sThrough += 0.20;
      else if (p.shirtNumber === 10 || p.shirtNumber === 8) sThrough += 0.12;
      else if (p.role === PlayerRole.FB && ballAttX > -4.0) sThrough += 0.08;
      if (roomToOffside > 1.5 && roomToOffside < 16.0) sThrough += 0.12;
    } else {
      sThrough -= 0.28;
    }
    if (inWideCrossZone && p.role === PlayerRole.ST) sThrough -= 0.24;
    if (throughCount >= 2) sThrough -= 0.55;
    sThrough -= varietyWave * 0.7;

    // 3. WAITING_FOR_CROSSES: arriving & waiting in staggered box cross pockets
    let sCross = -0.35;
    const isCrossBoxRole =
      p.role === PlayerRole.ST ||
      (p.role === PlayerRole.WG && Math.sign(p.pos.z || 1) !== Math.sign(refPos.z || 1)) ||
      p.shirtNumber === 10 ||
      p.shirtNumber === 8;
    if ((inWideCrossZone || (inDeepAttackZone && Math.abs(refPos.z) > 9.5)) && isCrossBoxRole && pAttX > -8.0) {
      sCross = 0.56;
      if (p.role === PlayerRole.ST) sCross += 0.34;
      else if (p.role === PlayerRole.WG) sCross += 0.26;
      else if (p.shirtNumber === 10) sCross += 0.20;
      else if (p.shirtNumber === 8) sCross += 0.10;
      if (inWideCrossZone) sCross += 0.18;
      if (crossWaitCount >= 3) sCross -= 0.65;
    }

    // 4. WAITING_FOR_PASSES: crisp unmarked passing triangle / pocket between lines
    let sPass = 0.34 + ppcf * 0.24;
    if (dToRef >= 8.0 && dToRef <= 24.0) sPass += 0.18;
    if (p.shirtNumber === 6 || p.shirtNumber === 8 || p.shirtNumber === 10) sPass += 0.14;
    if (p.role === PlayerRole.FB && Math.sign(p.pos.z || 1) === Math.sign(refPos.z || 1)) sPass += 0.10;
    if (passWaitCount === 0 && c >= candCount - 2) sPass += 0.48; // Always keep >=1 reliable passing outlet
    if (passWaitCount >= 4) sPass -= 0.22;

    // Fatigue gracefully shifts exhausted sprinters into smart WAITING_FOR_PASSES / WAITING_FOR_CROSSES
    if (p.stamina < 24 || p.anaerobicBuffer < 0.08) {
      sRun -= 0.26;
      sThrough -= 0.30;
      sPass += 0.22;
    }

    _purposeScratchScores[ScoringPurposeMode.RUNNING] = sRun;
    _purposeScratchScores[ScoringPurposeMode.MAKING_THROUGH_BALLS] = sThrough;
    _purposeScratchScores[ScoringPurposeMode.WAITING_FOR_CROSSES] = sCross;
    _purposeScratchScores[ScoringPurposeMode.WAITING_FOR_PASSES] = sPass;

    let bestMode = ScoringPurposeMode.WAITING_FOR_PASSES;
    let bestVal = _purposeScratchScores[ScoringPurposeMode.WAITING_FOR_PASSES];
    for (let m = 0; m < 4; m++) {
      if (_purposeScratchScores[m] > bestVal) {
        bestVal = _purposeScratchScores[m];
        bestMode = m as ScoringPurposeMode;
      }
    }

    rt.scoringPurposeMode22[slot] = bestMode;
    if (bestMode === ScoringPurposeMode.RUNNING) gapRunCount++;
    else if (bestMode === ScoringPurposeMode.MAKING_THROUGH_BALLS) throughCount++;
    else if (bestMode === ScoringPurposeMode.WAITING_FOR_CROSSES) crossWaitCount++;
    else passWaitCount++;
  }
}

export function stepTeamOffBallCollectiveAndGestures(
  state: MatchEngineState,
  rt: AIBrainRuntime,
  possessionTeam: TeamSide,
  defendingTeam: TeamSide,
  dt: number
): void {
  for (let i = 0; i < rt.directiveBus.length; i++) {
    const d = rt.directiveBus[i];
    if (!d.active) continue;
    d.ttl -= dt;
    if (d.ttl <= 0) {
      d.active = false;
      d.senderSlot = -1;
      d.receiverSlot = -1;
      d.targetOppSlot = -1;
      d.kind = 'NONE';
      d.gesture = BodyGestureType.NONE;
    }
  }

  const owner = findPlayerByIdZeroGC(state.players, state.ball.ownerId);

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    ensurePlayerOffBallFields(p);
    const slot = getGlobalSlot(p);

    if (p.gestureTimer > 0) {
      p.gestureTimer = Math.max(0, p.gestureTimer - dt);
      if (p.gestureTimer === 0) {
        p.gestureType = BodyGestureType.NONE;
      }
    }
    if (p.attitudeTimer > 0) {
      p.attitudeTimer = Math.max(0, p.attitudeTimer - dt);
      if (p.attitudeTimer === 0) {
        p.attitudeState = OffBallAttitude.BALANCED_FOCUS;
      }
    }
    if (slot >= 0 && rt.doubleMoveCooldown[slot] > 0) {
      rt.doubleMoveCooldown[slot] = Math.max(0, rt.doubleMoveCooldown[slot] - dt);
    }

    if (slot >= 0 && p.team === possessionTeam && isEligibleOffBall(p, state)) {
      const ppcf = sampleCachedPPCF(p.pos.x, p.pos.z, p.team, rt);
      if (
        (p.tacticalIntent === TacticalIntent.RUN_THROUGH ||
          p.tacticalIntent === TacticalIntent.OVERLAP_RUN) &&
        ppcf > 0.66 &&
        owner &&
        distXZ(p.pos, owner.pos) < 32
      ) {
        rt.openRunIgnoredSec[slot] += dt;
        if (
          rt.openRunIgnoredSec[slot] > 2.4 &&
          p.gestureTimer <= 0 &&
          (p.temperament === OffBallTemperament.HUNGRY_POACHER ||
            p.temperament === OffBallTemperament.CREATIVE_MAESTRO)
        ) {
          rt.openRunIgnoredSec[slot] = 0;
          p.attitudeState = OffBallAttitude.FRUSTRATED;
          p.attitudeTimer = 1.1;
          emitDirective(
            rt,
            p,
            getGlobalSlot(owner),
            -1,
            'NONE',
            BodyGestureType.FRUSTRATED_ARMS_OUT,
            owner.pos.x,
            owner.pos.z,
            0.85
          );
        }
      } else {
        rt.openRunIgnoredSec[slot] = Math.max(0, rt.openRunIgnoredSec[slot] - dt * 1.5);
      }
    } else if (slot >= 0) {
      rt.openRunIgnoredSec[slot] = 0;
    }

    if (p.doubleMovePhase > 0) {
      p.doubleMoveTimer -= dt;
      if (p.team !== possessionTeam || !isEligibleOffBall(p, state)) {
        p.doubleMovePhase = 0;
        p.doubleMoveTimer = 0;
      } else if (p.doubleMovePhase === 1 && p.doubleMoveTimer <= 0) {
        const realRt = getOrCreateRealismRuntime(state);
        const pSlot = getPlayerSlot(p);
        const dir = getAttackDir(p.team);
        const offsideLineX = p.team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
        const onsideCapX = clamp(offsideLineX * dir - 0.75, 2, PITCH_HALF_L - 4.8) * dir;
        const maxDartAttX = onsideCapX * dir - 0.35;
        const dartAttX = Math.min(p.pos.x * dir + 13.5, maxDartAttX);
        const dartX = clamp(dartAttX * dir, -PITCH_HALF_L + 4, PITCH_HALF_L - 4.2);
        const pUp = sampleCachedPPCF(dartX, p.pos.z - 4.5, p.team, rt);
        const pDown = sampleCachedPPCF(dartX, p.pos.z + 4.5, p.team, rt);
        const dartZ = clamp(p.pos.z + (pUp >= pDown ? -3.4 : 3.4), -PITCH_HALF_W + 3, PITCH_HALF_W - 3);
        p.doubleMovePhase = 2;
        p.doubleMoveTimer = 1.35;
        p.attitudeState = OffBallAttitude.DEMANDING;
        p.attitudeTimer = 1.35;
        // Hard V-Cut plant + explosive launch into phase-2 separation space
        p.brakingCutTimer = Math.max(p.brakingCutTimer, 0.14);
        p.brakingCutDuration = 0.18;
        realRt.outerBrakeTimer[pSlot] = 0.16;
        realRt.sprintLaunchTimer[pSlot] = Math.max(realRt.sprintLaunchTimer[pSlot], 0.92);
        const cutYaw = Math.atan2(dartZ - p.pos.z, dartX - p.pos.x);
        pushKineticPitchEventZeroGC(
          realRt,
          KineticPitchVfxKind.PIVOT_CHEVRON,
          p.pos.x,
          p.pos.z,
          cutYaw,
          0.95,
          0.38,
          0xfacc15
        );
        pushKineticPitchEventZeroGC(
          realRt,
          KineticPitchVfxKind.PREDATOR_RING,
          p.pos.x + Math.cos(cutYaw) * 2.2,
          p.pos.z + Math.sin(cutYaw) * 2.2,
          cutYaw,
          0.85,
          0.46,
          0x38bdf8
        );
        if (slot >= 0) {
          rt.doubleMoveTargetXZ[slot * 2] = dartX;
          rt.doubleMoveTargetXZ[slot * 2 + 1] = dartZ;
        }
        emitDirective(
          rt,
          p,
          owner ? getGlobalSlot(owner) : -1,
          -1,
          'SPACE_RUN',
          BodyGestureType.POINT_RUN_IN_BEHIND,
          dartX,
          dartZ,
          1.25
        );
      } else if (p.doubleMovePhase === 2 && p.doubleMoveTimer <= 0) {
        p.doubleMovePhase = 0;
        p.doubleMoveTimer = 0;
        if (slot >= 0) rt.doubleMoveCooldown[slot] = 3.6;
      }
    }
  }

  maintainRotationPool(state, rt, possessionTeam, dt);

  const possTeamNum = possessionTeam === TeamSide.HOME ? 0 : 1;
  const prevPossTeamNum = _lastPurposePossTeamByRt.get(rt) ?? -1;
  const possFlipped = prevPossTeamNum !== possTeamNum;
  if (possFlipped) {
    _lastPurposePossTeamByRt.set(rt, possTeamNum);
    assignTeamScoringPurposeModesZeroGC(state, rt, possessionTeam);
  }

  rt.offBallAccum += dt;
  if (rt.offBallAccum < 0.1) return;
  rt.offBallAccum = 0;

  update20ZoneOccupancy(state, rt);
  if (!possFlipped) {
    assignTeamScoringPurposeModesZeroGC(state, rt, possessionTeam);
  }
  trySpawnTeamRotation(possessionTeam, state, rt);
  updateDefensiveResponsibilitiesAndRestDefense(defendingTeam, possessionTeam, state, rt, 0.1);

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (
      p.team !== possessionTeam ||
      !isEligibleOffBall(p, state) ||
      p.doubleMovePhase !== 0 ||
      p.stamina < 32 ||
      p.anaerobicBuffer < 0.14
    ) {
      continue;
    }
    if (p.role !== PlayerRole.ST && p.role !== PlayerRole.WG && p.shirtNumber !== 10) continue;
    const slot = getGlobalSlot(p);
    if (slot < 0 || rt.doubleMoveCooldown[slot] > 0) continue;

    let ballWatchingMarker: PlayerState | null = null;
    for (let j = 0; j < state.players.length; j++) {
      const opp = state.players[j];
      if (opp.team === p.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) {
        continue;
      }
      if (distXZ(p.pos, opp.pos) < 3.6 && isDefenderBallWatching(opp, state.ball.pos)) {
        ballWatchingMarker = opp;
        break;
      }
    }
    if (ballWatchingMarker) {
      const dir = getAttackDir(p.team);
      // Hard V-Cut Phase 1: 3 explosive decoy strides (~0.26s) checking hard toward marker/ball before planting
      const checkX = clamp(p.pos.x - dir * 3.8, -PITCH_HALF_L + 4, PITCH_HALF_L - 4);
      const checkZ = clamp(
        p.pos.z + Math.sign(state.ball.pos.z - p.pos.z || 1) * 1.6,
        -PITCH_HALF_W + 3,
        PITCH_HALF_W - 3
      );
      p.doubleMovePhase = 1;
      p.doubleMoveTimer = 0.26;
      p.attitudeState = OffBallAttitude.PROWLING;
      p.attitudeTimer = 1.0;
      rt.doubleMoveTargetXZ[slot * 2] = checkX;
      rt.doubleMoveTargetXZ[slot * 2 + 1] = checkZ;
    }
  }
}

export interface OffBallTargetResolution {
  wantSprint: boolean;
  intent: TacticalIntent;
  hasHalfTurnOverride: boolean;
  desiredPelvisYaw: number | undefined;
  microStepActive: boolean;
}

const _seamProbeScratch: Vec3 = { x: 0, y: 0, z: 0 };

export function resolvePlayerOffBallTarget(
  p: PlayerState,
  teamHasBall: boolean,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  target: Vec3,
  baseWantSprint: boolean,
  baseIntent: TacticalIntent
): OffBallTargetResolution {
  const realRt = getOrCreateRealismRuntime(state);
  const pSlot = getPlayerSlot(p);
  const slot = getGlobalSlot(p);
  const dir = getAttackDir(p.team);
  const teamIdx = p.team === TeamSide.HOME ? 0 : 1;
  const offsideLineX = p.team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
  const isShoulderAttacker =
    p.role === PlayerRole.ST || p.role === PlayerRole.WG || p.shirtNumber === 10 || p.shirtNumber === 8;
  const liveRunner = readLiveSkillsZeroGC(p);
  const offWindowBucket = Math.floor(state.stats.halfClockSeconds * 2.1) + Math.floor(state.tickCount / 28);
  const offChance01 =
    (((Math.imul(offWindowBucket + 29, 0x9e3779b1) ^ Math.imul(pSlot + 3, 0x85ebca6b)) >>> 0) %
      1000) *
    0.001;
  const accidentalSurgeAmp = clamp(
    0.18 + (1.0 - liveRunner.effSpatialIqNorm) * 0.68 + liveRunner.offsidePrecisionM * 0.24,
    0.16,
    0.98
  );
  // Attackers ride the offside shoulder aggressively: high Spatial IQ holds tighter onside (~85-92% of windows),
  // while skill + chance factor occasionally causes hungry runners to stray +0.15m..+0.98m past the line!
  const shoulderTimingWave = isShoulderAttacker
    ? offChance01 >= 0.76 + liveRunner.effSpatialIqNorm * 0.17
      ? 0.15 + accidentalSurgeAmp * clamp((offChance01 - 0.72) * 3.2, 0.22, 1.0)
      : -0.36 + Math.sin(state.stats.halfClockSeconds * 1.65 + p.index * 1.9) * 0.30
    : -0.35;
  const onsideCapX = clamp(offsideLineX * dir + shoulderTimingWave, 2, PITCH_HALF_L - 3.6) * dir;
  const safeOnsideAttX = onsideCapX * dir;
  const thirdMan = p.team === TeamSide.HOME ? rt.thirdManHome : rt.thirdManAway;
  const isActiveThirdManRunner = thirdMan.active && thirdMan.runnerId === p.id;
  const isRestDefenseLocked = (rt.restDefenseLockMask[teamIdx] & (1 << p.index)) !== 0;

  let wantSprint = baseWantSprint;
  let intent = baseIntent;
  let hasHalfTurnOverride = false;
  let desiredPelvisYaw: number | undefined = undefined;

  if (teamHasBall) {
    let owner = findPlayerByIdZeroGC(state.players, state.ball.ownerId);
    // Task 2: Anticipatory Awareness — don't wait for teammate to touch the ball; anticipate incoming pass receiver or imminent loose-ball winner!
    if (owner === null && state.ball.inGoalNet === null) {
      const rec = findPlayerByIdZeroGC(state.players, state.ball.targetReceiverId);
      if (rec && rec.team === p.team && rec.id !== p.id && !isPlayerSentOff(state, rec.id)) {
        owner = rec;
      } else {
        const ic = p.team === TeamSide.HOME ? rt.homeIntercept : rt.awayIntercept;
        const oppIc = p.team === TeamSide.HOME ? rt.awayIntercept : rt.homeIntercept;
        if (ic.active && ic.primaryId && ic.primaryId !== p.id && ic.arrivalTime < (oppIc.active ? oppIc.arrivalTime : 99) - 0.10 && ic.arrivalTime < 1.05) {
          owner = findPlayerByIdZeroGC(state.players, ic.primaryId);
        }
      }
    }
    if (!isActiveThirdManRunner) {
      if (p.doubleMovePhase > 0 && slot >= 0) {
        target.x = rt.doubleMoveTargetXZ[slot * 2];
        target.z = rt.doubleMoveTargetXZ[slot * 2 + 1];
        if (p.doubleMovePhase === 2) {
          if (target.x * dir > safeOnsideAttX) {
            target.x = safeOnsideAttX * dir;
            target.z = clamp(target.z + (p.pos.z >= 0 ? -2.8 : 2.8), -PITCH_HALF_W + 3, PITCH_HALF_W - 3);
          }
          intent = TacticalIntent.RUN_THROUGH;
          wantSprint = p.stamina > 26 && p.anaerobicBuffer > 0.1;
        } else {
          // Hard V-Cut Phase 1: 3 explosive decoy strides selling the short check!
          intent = TacticalIntent.SUPPORT_POCKET;
          wantSprint = p.stamina > 28 && p.anaerobicBuffer > 0.12;
        }
      } else {
        let inRotation = false;
        for (let i = 0; i < rt.rotationPool.length; i++) {
          const lease = rt.rotationPool[i];
          if (!lease.active || lease.team !== p.team) continue;
          for (let k = 0; k < 3; k++) {
            if (lease.slots[k] === slot) {
              target.x = lease.targetsXZ[k * 2];
              target.z = lease.targetsXZ[k * 2 + 1];
              if (target.x * dir > safeOnsideAttX) target.x = safeOnsideAttX * dir;
              intent =
                k === 1
                  ? TacticalIntent.OVERLAP_RUN
                  : k === 0
                    ? TacticalIntent.RUN_THROUGH
                    : TacticalIntent.COVER_ROTATION;
              wantSprint = k !== 2 && p.stamina > 30 && distXZ(p.pos, target) > 3.6;
              inRotation = true;
              break;
            }
          }
          if (inRotation) break;
        }

        if (!inRotation && slot >= 0) {
          for (let i = 0; i < rt.directiveBus.length; i++) {
            const d = rt.directiveBus[i];
            if (
              d.active &&
              d.team === p.team &&
              d.receiverSlot === slot &&
              (d.kind === 'SPACE_RUN' || d.kind === 'INVERT_ROTATE')
            ) {
              target.x = d.targetX;
              target.z = d.targetZ;
              if (target.x * dir > safeOnsideAttX) target.x = safeOnsideAttX * dir;
              intent = TacticalIntent.RUN_THROUGH;
              wantSprint = p.stamina > 28;
              break;
            }
          }
        }
      }

      // Predatory Off-Ball & Opportunity Space Run Suite
      const canMakeOpportunityRun =
        p.role === PlayerRole.ST ||
        p.role === PlayerRole.WG ||
        p.shirtNumber === 8 ||
        p.shirtNumber === 10 ||
        (p.role === PlayerRole.FB && state.ball.pos.x * dir > -8.0);

      if (
        !isRestDefenseLocked &&
        p.doubleMovePhase === 0 &&
        p.stamina > 18 &&
        p.anaerobicBuffer > 0.07 &&
        canMakeOpportunityRun
      ) {
        const pAttX = p.pos.x * dir;
        const nearOffsideShoulder =
          (p.role === PlayerRole.ST || p.role === PlayerRole.WG) &&
          Math.abs(pAttX - safeOnsideAttX) < 3.8 &&
          pAttX > 2.0;

        const humanPassCharging =
          owner !== null &&
          owner.team === p.team &&
          owner.id === state.controlledPlayerId &&
          (state.chargeIndicator.activeAction === ActionType.THROUGH_BALL ||
            state.chargeIndicator.activeAction === ActionType.LOB_PASS ||
            state.chargeIndicator.activeAction === ActionType.LOW_PASS);
        const passInFlightToTeammate =
          state.ball.ownerId === null &&
          state.ball.lastTouchTeam === p.team &&
          state.ball.targetReceiverId !== null &&
          state.ball.targetReceiverId !== p.id;
        const passJustStruckInBehind =
          state.ball.ownerId === null &&
          state.ball.lastTouchTeam === p.team &&
          (state.ball.activePassType === ActionType.THROUGH_BALL ||
            state.ball.activePassType === ActionType.LOB_PASS ||
            (passInFlightToTeammate &&
              state.ball.activePassType === ActionType.LOW_PASS &&
              Math.hypot(state.ball.vel.x, state.ball.vel.z) > 13.5 &&
              readLiveSkillsZeroGC(p).effSpatialIqNorm >= 0.56));

        if (nearOffsideShoulder && (humanPassCharging || passJustStruckInBehind)) {
          // Backswing-Synced & Pre-Control Anticipated Offside Break: start run before teammate even traps the pass!
          // If another teammate is the designated receiver, maintain >= 7.0m lateral lane separation so we never collide with them!
          const breakAttX = passJustStruckInBehind
            ? clamp(safeOnsideAttX + (passInFlightToTeammate ? 5.2 : 7.2), 4, PITCH_HALF_L - 3.6)
            : safeOnsideAttX;
          let laneZ = p.pos.z * 0.92;
          if (state.ball.targetReceiverId && state.ball.targetReceiverId !== p.id) {
            const landingRef =
              state.ball.headerInterceptPos || state.ball.aerialLandingPos || state.ball.passTarget || state.ball.pos;
            const dzFromRec = laneZ - landingRef.z;
            if (Math.abs(dzFromRec) < 7.2) {
              const pushSign = dzFromRec >= 0 ? 1 : -1;
              laneZ = landingRef.z + pushSign * 7.5;
            }
          }
          target.x = breakAttX * dir;
          target.z = clamp(laneZ, -PITCH_HALF_W + 3.0, PITCH_HALF_W - 3.0);
          intent = TacticalIntent.RUN_THROUGH;
          wantSprint = true;
          p.settledAtTarget = false;
          realRt.sprintLaunchTimer[pSlot] = Math.max(realRt.sprintLaunchTimer[pSlot], 0.98);
          if (!passInFlightToTeammate) {
            raiseHungryRunHandZeroGC(state, p, owner ? owner.pos : state.ball.pos, 0.96);
          }
        } else if (
          ((owner && owner.team === p.team) ||
            (state.ball.ownerId === null && state.ball.lastTouchTeam === p.team)) &&
          distXZ(p.pos, owner ? owner.pos : state.ball.pos) < 58.0 &&
          pAttX > -28.0
        ) {
          // Anticipate where the pass-in-flight will be controlled so teammates make cross/through runs BEFORE first touch!
          const refOrigin = owner
            ? owner.pos
            : passInFlightToTeammate && state.ball.passTarget
              ? state.ball.passTarget
              : state.ball.pos;
          const curSpd = Math.hypot(p.vel.x, p.vel.z);
          const ownerInWideCrossZone = refOrigin.x * dir > 6.0 && Math.abs(refOrigin.z) > 11.5;
          const pPassion = slot >= 0 ? rt.attacking.passion[slot] : 0.65;
          const pHunger = slot >= 0 ? rt.attacking.hungerToScore[slot] : 0.65;
          const purposeMode: ScoringPurposeMode =
            slot >= 0 ? (rt.scoringPurposeMode22[slot] as ScoringPurposeMode) : ScoringPurposeMode.WAITING_FOR_PASSES;

          // Instant Rapid Forward Space-Burst Detector (driven by ScoringPurposeMode.RUNNING / MAKING_THROUGH_BALLS):
          // Players who chose RUNNING or MAKING_THROUGH_BALLS surge decisively into open space;
          // players who chose WAITING_FOR_PASSES or WAITING_FOR_CROSSES hold disciplined pockets instead of all sprinting identically!
          let rapidForwardBurstTriggered = false;
          const forwardRoomAttX = safeOnsideAttX - pAttX;
          const isAllowedBurstRole =
            (purposeMode === ScoringPurposeMode.RUNNING ||
              purposeMode === ScoringPurposeMode.MAKING_THROUGH_BALLS) &&
            (p.role === PlayerRole.ST ||
              p.role === PlayerRole.WG ||
              (p.shirtNumber === 10 && refOrigin.x * dir > -4.0) ||
              (p.shirtNumber === 8 && refOrigin.x * dir > -14.0 && !isRestDefenseLocked) ||
              (p.role === PlayerRole.FB &&
                refOrigin.x * dir > 6.0 &&
                Math.sign(p.pos.z || 1) === Math.sign(refOrigin.z || 1)));
          if (
            !ownerInWideCrossZone &&
            purposeMode !== ScoringPurposeMode.WAITING_FOR_CROSSES &&
            forwardRoomAttX >= 1.1 &&
            p.stamina > 8 &&
            isAllowedBurstRole
          ) {
            const roleCapAttX =
              p.shirtNumber === 10 ? safeOnsideAttX - 1.2 : safeOnsideAttX + (isShoulderAttacker ? 0.55 : 0);
            const burstLen = clamp(forwardRoomAttX + (isShoulderAttacker ? 2.2 : 0.6), 6.5, 23.0);
            const candAttX = Math.min(pAttX + burstLen, roleCapAttX);
            // Probe straight forward, inside channel, and wide flank channel for open runway
            const zOffsets =
              p.role === PlayerRole.WG
                ? [0, -Math.sign(p.pos.z || 1) * 7.5, Math.sign(p.pos.z || 1) * 4.5]
                : p.role === PlayerRole.ST
                  ? [0, 5.5, -5.5]
                  : [0, p.pos.z >= 0 ? 5.0 : -5.0, p.pos.z >= 0 ? -5.0 : 5.0];
            let bestBurstDist = -1;
            let bestBurstX = target.x;
            let bestBurstZ = target.z;
            for (let b = 0; b < 3; b++) {
              const candZ = clamp(p.pos.z + zOffsets[b], -PITCH_HALF_W + 2.8, PITCH_HALF_W - 2.8);
              const candX = clamp(candAttX, -PITCH_HALF_L + 3.5, PITCH_HALF_L - 3.2) * dir;
              const midX = (p.pos.x + candX) * 0.5;
              const midZ = (p.pos.z + candZ) * 0.5;
              // Ensure lane stays away from the ball/carrier halo AND any teammate's reserved corridor so runners never trample teammates!
              if (Math.hypot(candX - refOrigin.x, candZ - refOrigin.z) < 5.5) continue;
              if (!isTargetClearOfTeammatesZeroGC(state, p, candX, candZ, 5.6)) continue;
              let minOppClear = 99;
              for (let j = 0; j < state.players.length; j++) {
                const opp = state.players[j];
                if (opp.team === p.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) {
                  continue;
                }
                const dEnd = Math.hypot(opp.pos.x - candX, opp.pos.z - candZ);
                const dMid = Math.hypot(opp.pos.x - midX, opp.pos.z - midZ);
                const dMin = dEnd < dMid ? dEnd : dMid;
                if (dMin < minOppClear) minOppClear = dMin;
              }
              if (minOppClear >= 1.65 && minOppClear > bestBurstDist) {
                bestBurstDist = minOppClear;
                bestBurstX = candX;
                bestBurstZ = candZ;
              }
            }
            if (bestBurstDist >= 1.65) {
              target.x = bestBurstX;
              target.z = bestBurstZ;
              intent = p.role === PlayerRole.FB ? TacticalIntent.OVERLAP_RUN : TacticalIntent.RUN_THROUGH;
              wantSprint = true;
              p.settledAtTarget = false;
              realRt.sprintLaunchTimer[pSlot] = Math.max(realRt.sprintLaunchTimer[pSlot], 1.28);
              if (bestBurstDist >= 2.25) {
                raiseHungryRunHandZeroGC(state, p, refOrigin, 0.96);
              }
              rapidForwardBurstTriggered = true;
            }
          }

          if (rapidForwardBurstTriggered) {
            // Sprint burst locked in!
          } else if (
            (purposeMode === ScoringPurposeMode.WAITING_FOR_CROSSES ||
              (ownerInWideCrossZone &&
                pAttX > -4.0 &&
                (p.role === PlayerRole.ST ||
                  (p.role === PlayerRole.WG && Math.sign(p.pos.z) !== Math.sign(refOrigin.z)) ||
                  p.shirtNumber === 10 ||
                  p.shirtNumber === 8))) &&
            pPassion + pHunger > 0.32
          ) {
            // ScoringPurposeMode.WAITING_FOR_CROSSES: arrive at staggered near-post / far-post / penalty-spot / cutback pockets,
            // sprinting to arrive on time, then settling with open body ready to strike the cross!
            const crossSide = refOrigin.z >= 0 ? 1 : -1;
            let crashAttX = Math.min(PITCH_HALF_L - 7.5, safeOnsideAttX);
            let crashZ = 0;
            if (p.role === PlayerRole.ST) {
              crashAttX = Math.min(PITCH_HALF_L - 6.2, safeOnsideAttX);
              crashZ = crossSide * 3.2;
            } else if (p.role === PlayerRole.WG) {
              crashAttX = Math.min(PITCH_HALF_L - 6.8, safeOnsideAttX);
              crashZ = -crossSide * 5.6;
            } else if (p.shirtNumber === 10) {
              crashAttX = Math.min(PITCH_HALF_L - 10.0, safeOnsideAttX);
              crashZ = -crossSide * 1.2;
            } else {
              crashAttX = Math.min(PITCH_HALF_L - 14.5, safeOnsideAttX);
              crashZ = crossSide * 2.0;
            }
            if (!isTargetClearOfTeammatesZeroGC(state, p, crashAttX * dir, crashZ, 4.6)) {
              crashZ += p.index % 2 === 0 ? 4.8 : -4.8;
            }
            target.x = crashAttX * dir;
            target.z = clamp(crashZ, -PITCH_HALF_W + 3.5, PITCH_HALF_W - 3.5);
            const distToCrossPocket = distXZ(p.pos, target);
            intent = distToCrossPocket > 4.2 ? TacticalIntent.RUN_THROUGH : TacticalIntent.SUPPORT_POCKET;
            wantSprint = distToCrossPocket > 4.2;
            p.settledAtTarget = false;
            if (distToCrossPocket <= 4.2) {
              hasHalfTurnOverride = true;
              desiredPelvisYaw = computePerfilarsePelvisYawZeroGC(p, refOrigin, p.team);
            }
            raiseHungryRunHandZeroGC(state, p, refOrigin, 0.96);
            if (wantSprint && curSpd < 3.8) {
              realRt.sprintLaunchTimer[pSlot] = Math.max(realRt.sprintLaunchTimer[pSlot], 1.15);
            }
          } else if (purposeMode === ScoringPurposeMode.WAITING_FOR_PASSES) {
            // Explicit WAITING_FOR_PASSES mode: skip deep through-ball runs and let the crisp support-pocket triangle logic below position the player!
          } else if (
            owner &&
            p.role === PlayerRole.WG &&
            p.id !== owner.id &&
            p.stamina > 16 &&
            pAttX > -24.0
          ) {
            // Task 3: Dynamic Winger Engine — rapid cut-inside into open half-space, sharp check-back outlet runs, or relentless forward stretch runs!
            const ownerSlot = getGlobalSlot(owner);
            const ownerTeamIdx = owner.team === TeamSide.HOME ? 0 : 1;
            const carrierHoldingForRuns =
              ownerSlot >= 0 &&
              (rt.laPausaTimer[ownerSlot] > 0 || rt.spaceWaitTeamSlot2[ownerTeamIdx] === ownerSlot);
            const wingSign = p.pos.z >= 0 ? 1 : -1;
            const insideCutAttX = Math.min(Math.max(pAttX + 10.5, owner.pos.x * dir + 9.2), safeOnsideAttX);
            const insideCutZ = wingSign * clamp(Math.abs(p.pos.z) * 0.42, 4.4, 11.4);
            const insidePpcf = sampleCachedPPCF(insideCutAttX * dir, insideCutZ, p.team, rt);
            let insideSpaceClear =
              Math.abs(p.pos.z) > 10.5 &&
              insidePpcf > (carrierHoldingForRuns ? 0.39 : 0.44) &&
              pAttX > -4.0;
            if (insideSpaceClear) {
              for (let j = 0; j < state.players.length; j++) {
                const opp = state.players[j];
                if (opp.team === p.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
                if (Math.hypot(opp.pos.x - insideCutAttX * dir, opp.pos.z - insideCutZ) < 3.7) {
                  insideSpaceClear = false;
                  break;
                }
              }
            }

            // Check if winger is marked tightly ahead or stretched far ahead of carrier -> dynamic check-back run!
            const aheadOfOwner = (p.pos.x - owner.pos.x) * dir;
            let nearestAheadDefDist = 99;
            for (let j = 0; j < state.players.length; j++) {
              const opp = state.players[j];
              if (opp.team === p.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
              const dOpp = distXZ(p.pos, opp.pos);
              if (dOpp < nearestAheadDefDist && (opp.pos.x - p.pos.x) * dir > -1.2) {
                nearestAheadDefDist = dOpp;
              }
            }
            const cyclePhase = (state.stats.halfClockSeconds + p.index * 1.7) % 4.4;
            const shouldCheckBack =
              !insideSpaceClear &&
              aheadOfOwner > 8.5 &&
              (nearestAheadDefDist < 4.2 || (aheadOfOwner > 14.5 && cyclePhase < 1.55)) &&
              pAttX > 0.0;

            if (insideSpaceClear) {
              // Rapid diagonal cut-inside into open half-space / box channel raising hand!
              target.x = insideCutAttX * dir;
              target.z = insideCutZ;
              intent = TacticalIntent.RUN_THROUGH;
              wantSprint = true;
              p.settledAtTarget = false;
              realRt.sprintLaunchTimer[pSlot] = Math.max(realRt.sprintLaunchTimer[pSlot], 1.05);
              raiseHungryRunHandZeroGC(state, p, owner.pos, 0.95);
            } else if (shouldCheckBack) {
              // Sharp check-back run toward carrier to drag fullback out & offer crisp feet outlet
              const backAttX = clamp(owner.pos.x * dir + 5.2, -16.0, Math.min(pAttX - 4.8, safeOnsideAttX));
              const backZ = wingSign * clamp(Math.max(Math.abs(p.pos.z), 16.0), 13.5, PITCH_HALF_W - 3.6);
              target.x = backAttX * dir;
              target.z = backZ;
              intent = TacticalIntent.SUPPORT_POCKET;
              wantSprint = true;
              p.settledAtTarget = false;
              raiseHungryRunHandZeroGC(state, p, owner.pos, 0.85, BodyGestureType.ASK_BALL_TO_FEET);
            } else {
              // Opportunity Far Deep Winger Burst Behind Defense (with tactical variety so it's not 100% monotonic):
              const spaceBehindDefWinger = Math.max(0, PITCH_HALF_L - safeOnsideAttX);
              const wingerRunVarietyOpen =
                ((Math.floor(state.stats.halfClockSeconds * 0.55) + p.index * 3) % 5 < 3) ||
                carrierHoldingForRuns;
              const farStretchBonus = spaceBehindDefWinger >= 16.0 ? 8.5 : 3.5;
              const fwdAttX = Math.min(
                Math.max(pAttX + 16.5 + farStretchBonus, owner.pos.x * dir + 18.0 + farStretchBonus),
                safeOnsideAttX
              );
              const stretchZ = wingSign * clamp(Math.max(Math.abs(p.pos.z), 31.5), 25.0, PITCH_HALF_W - 2.6);
              const fwdPpcf = sampleCachedPPCF(fwdAttX * dir, stretchZ, p.team, rt);
              if (
                wingerRunVarietyOpen &&
                fwdAttX - pAttX > 2.2 &&
                fwdPpcf > (carrierHoldingForRuns ? 0.33 : 0.37) &&
                isTargetClearOfTeammatesZeroGC(state, p, fwdAttX * dir, stretchZ, 6.2)
              ) {
                target.x = fwdAttX * dir;
                target.z = stretchZ;
                intent = TacticalIntent.RUN_THROUGH;
                wantSprint = true;
                p.settledAtTarget = false;
                raiseHungryRunHandZeroGC(state, p, owner.pos, 0.96);
                if (curSpd < 3.8) {
                  realRt.sprintLaunchTimer[pSlot] = Math.max(realRt.sprintLaunchTimer[pSlot], 0.98);
                }
              } else {
                // Variety phase: hold wide touchline outlet asking for switch/feet pass!
                target.x = clamp(Math.max(pAttX, owner.pos.x * dir + 6.5), -24.0, safeOnsideAttX) * dir;
                target.z = stretchZ;
                intent = TacticalIntent.SUPPORT_POCKET;
                wantSprint = distXZ(p.pos, target) > 5.5;
                if (distXZ(owner.pos, p.pos) >= 18.0) {
                  raiseHungryRunHandZeroGC(state, p, owner.pos, 0.86, BodyGestureType.ASK_BALL_TO_FEET);
                }
              }
            }
          } else {
            // Check Ghost-Walk to Slash-Sprint Snap (prowling in blind spot -> sudden diagonal box-slash)
            let blindSpotMarker: PlayerState | null = null;
            for (let j = 0; j < state.players.length; j++) {
              const opp = state.players[j];
              if (opp.team === p.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) {
                continue;
              }
              const dOpp = distXZ(p.pos, opp.pos);
              if (dOpp < 7.0 && isDefenderBallWatching(opp, state.ball.pos)) {
                blindSpotMarker = opp;
                break;
              }
            }

            const carrierSpd = owner ? Math.hypot(owner.vel.x, owner.vel.z) : Math.hypot(state.ball.vel.x, state.ball.vel.z);
            const carrierSprintingFwd =
              owner !== null && owner.isSprinting && carrierSpd > 2.6 && owner.vel.x * dir > 1.2;
            const carrierFacingFwd = !owner || Math.cos(owner.facing) * dir > -0.45 || carrierSprintingFwd;

            if (
              blindSpotMarker &&
              carrierFacingFwd &&
              pAttX > -4.0 &&
              p.role !== PlayerRole.FB &&
              (p.role !== PlayerRole.WG || Math.abs(p.pos.z - state.ball.pos.z) < 18.0) &&
              (curSpd < 3.6 || intent === TacticalIntent.RUN_THROUGH)
            ) {
              const slashAttX = Math.min(pAttX + 13.0, safeOnsideAttX);
              const slashZ =
                p.role === PlayerRole.WG && Math.abs(p.pos.z) > 14.0
                  ? Math.sign(p.pos.z) * clamp(Math.abs(p.pos.z) * 0.72, 12.5, 22.0)
                  : clamp(p.pos.z * 0.56, -13.5, 13.5);
              target.x = slashAttX * dir;
              target.z = slashZ;
              intent = TacticalIntent.RUN_THROUGH;
              wantSprint = true;
              p.settledAtTarget = false;
              raiseHungryRunHandZeroGC(state, p, refOrigin, 0.96);
              if (curSpd < 2.8) {
                realRt.sprintLaunchTimer[pSlot] = Math.max(realRt.sprintLaunchTimer[pSlot], 1.05);
              }
            } else if (
              owner &&
              carrierFacingFwd &&
              (intent === TacticalIntent.SUPPORT_POCKET ||
                intent === TacticalIntent.POSITIONAL ||
                intent === TacticalIntent.RUN_THROUGH ||
                intent === TacticalIntent.OVERLAP_RUN)
            ) {
              // Multi-Corridor Opportunity Far Through-Run Probe (with tactical variety & max 2 concurrent deep sprinters so not everyone runs away every second!):
              const hasLiveGap =
                rt.attacking.bestSeamWidth[teamIdx] >= 3.0 &&
                Math.abs(rt.attacking.bestSeamZ[teamIdx] - p.pos.z) <= 26.0;
              const spaceBehindDef = Math.max(0, PITCH_HALF_L - safeOnsideAttX);
              let activeTeamThroughRunners = 0;
              for (let j = 0; j < state.players.length; j++) {
                const m = state.players[j];
                if (m.team !== p.team || m.id === p.id || isPlayerSentOff(state, m.id)) continue;
                if (m.tacticalIntent === TacticalIntent.RUN_THROUGH && m.isSprinting) {
                  activeTeamThroughRunners++;
                  if (activeTeamThroughRunners >= 2) break;
                }
              }
              const ownerSlot = getGlobalSlot(owner);
              const ownerTeamIdx = owner.team === TeamSide.HOME ? 0 : 1;
              const carrierHoldingForRuns =
                ownerSlot >= 0 &&
                (rt.laPausaTimer[ownerSlot] > 0 || rt.spaceWaitTeamSlot2[ownerTeamIdx] === ownerSlot);
              const rhythmPhase = (Math.floor(state.stats.halfClockSeconds * 0.52) + p.index * 3 + p.shirtNumber) % 5;
              const throughOpportunityVarietyOpen =
                activeTeamThroughRunners < 2 &&
                (rhythmPhase < 3 || hasLiveGap || carrierHoldingForRuns || intent === TacticalIntent.RUN_THROUGH);
              const farRunBoost = spaceBehindDef >= 15.0 ? clamp((spaceBehindDef - 10.0) * 0.42, 3.0, 12.5) : 0;
              const minPpcfFloor = carrierSprintingFwd ? 0.28 : 0.31;
              const isAttackingRunnerRole =
                p.role === PlayerRole.ST ||
                p.role === PlayerRole.WG ||
                p.role === PlayerRole.FB ||
                (p.role === PlayerRole.CM && !isRestDefenseLocked);
              let bestPocketScore = -1;
              let bestPocketX = target.x;
              let bestPocketZ = target.z;
              let bestPocketIsLobRun = false;

              for (let k = 0; k < 6; k++) {
                if (!throughOpportunityVarietyOpen && k !== 1 && k !== 5) continue;
                const useGapProbe = k === 3 && hasLiveGap;
                if (k === 3 && !useGapProbe && !carrierSprintingFwd) continue;
                if ((k === 4 || k === 5) && !isAttackingRunnerRole) continue;

                const isLobOpportunityProbe = k === 4 || k === 5;
                let candAttX = pAttX;
                let candZ = p.pos.z;
                if (k === 0) {
                  // Far vertical through-ball sprint into deep space behind backline!
                  candAttX = Math.min(pAttX + 18.0 + farRunBoost, safeOnsideAttX);
                  candZ = clamp(p.pos.z, -PITCH_HALF_W + 2.6, PITCH_HALF_W - 2.6);
                } else if (k === 1) {
                  candAttX = throughOpportunityVarietyOpen
                    ? Math.min(pAttX + 15.5 + farRunBoost * 0.65, safeOnsideAttX)
                    : Math.min(pAttX + 7.5, safeOnsideAttX);
                  candZ =
                    p.role === PlayerRole.WG || p.role === PlayerRole.FB
                      ? Math.sign(p.pos.z || p.anchorZ * dir || 1) * clamp(Math.abs(p.pos.z) * 0.88, 24.0, PITCH_HALF_W - 3.0)
                      : clamp(p.pos.z * 0.76, -24.0, 24.0);
                } else if (k === 2) {
                  candAttX = Math.min(pAttX + 16.5 + farRunBoost * 0.7, safeOnsideAttX);
                  const flankSign = p.pos.z !== 0 ? Math.sign(p.pos.z) : (p.anchorZ * dir >= 0 ? 1 : -1);
                  candZ = clamp(p.pos.z + flankSign * 9.5, -PITCH_HALF_W + 2.4, PITCH_HALF_W - 2.4);
                } else if (k === 3) {
                  if (useGapProbe) {
                    const seamAttX = rt.attacking.bestSeamX[teamIdx] * dir;
                    candAttX = Math.min(Math.max(pAttX + 12.0 + farRunBoost * 0.6, seamAttX + 8.0), safeOnsideAttX);
                    candZ = clamp(rt.attacking.bestSeamZ[teamIdx], -PITCH_HALF_W + 2.8, PITCH_HALF_W - 2.8);
                  } else {
                    candAttX = Math.min(owner.pos.x * dir + 20.5 + farRunBoost, safeOnsideAttX);
                    const laneOffset = p.pos.z >= owner.pos.z ? 15.5 : -15.5;
                    candZ = clamp(owner.pos.z + laneOffset, -PITCH_HALF_W + 2.6, PITCH_HALF_W - 2.6);
                  }
                } else if (k === 4) {
                  // Far Mid/Long-Lob Opportunity Gap Run (18m..46m): sprint far behind intermediate ground blockers!
                  const seamAttX = hasLiveGap
                    ? rt.attacking.bestSeamX[teamIdx] * dir + 9.5 + farRunBoost * 0.5
                    : owner.pos.x * dir + 25.5 + farRunBoost;
                  candAttX = Math.min(Math.max(pAttX + 14.5 + farRunBoost * 0.6, seamAttX), safeOnsideAttX);
                  const targetChannelZ = hasLiveGap
                    ? rt.attacking.bestSeamZ[teamIdx]
                    : clamp(p.pos.z + (p.pos.z >= owner.pos.z ? 5.5 : -5.5), -30.0, 30.0);
                  candZ = clamp(targetChannelZ, -PITCH_HALF_W + 2.6, PITCH_HALF_W - 2.6);
                } else {
                  // Wide / Long-Lob Diagonal Opportunity Run (24m..58m): stretch weak-side flank or far deep channel!
                  candAttX = Math.min(Math.max(pAttX + 18.0 + farRunBoost * 0.7, owner.pos.x * dir + 28.0), safeOnsideAttX);
                  const weakFlankSign =
                    Math.abs(p.pos.z) > 10.5
                      ? Math.sign(p.pos.z)
                      : owner.pos.z >= 0
                        ? -1
                        : 1;
                  const wideTargetAbsZ =
                    p.role === PlayerRole.WG || p.role === PlayerRole.FB
                      ? Math.max(Math.abs(p.pos.z) + 5.5, 34.5)
                      : Math.max(Math.abs(p.pos.z) + 5.0, 23.5);
                  candZ = clamp(weakFlankSign * wideTargetAbsZ, -PITCH_HALF_W + 2.4, PITCH_HALF_W - 2.4);
                }

                if (candAttX - pAttX < 3.4) continue;
                _seamProbeScratch.x = candAttX * dir;
                _seamProbeScratch.y = 0;
                _seamProbeScratch.z = candZ;

                const dFromOwner = distXZ(owner.pos, _seamProbeScratch);
                const maxProbeDist = k === 5 ? 60.0 : k === 4 ? 48.0 : 52.0;
                const minProbeDist = k === 5 ? 21.0 : k === 4 ? 15.5 : 7.5;
                if (dFromOwner < minProbeDist || dFromOwner > maxProbeDist) continue;
                if (!isTargetClearOfTeammatesZeroGC(state, p, _seamProbeScratch.x, _seamProbeScratch.z, 6.4)) {
                  continue;
                }

                const seamPPCF = sampleCachedPPCF(_seamProbeScratch.x, _seamProbeScratch.z, p.team, rt);
                const reqPpcf = isLobOpportunityProbe ? Math.max(0.47, minPpcfFloor) : minPpcfFloor;
                if (seamPPCF < reqPpcf) continue;

                const { penalty } = evaluatePassLaneBlockPenalty(
                  owner.pos,
                  _seamProbeScratch,
                  p.team,
                  state.players
                );
                // Ground probes require a passable ground seam, whereas Mid/Long-Lob opportunity probes
                // specifically exploit open space *behind* ground-lane blockers via aerial delivery!
                if (!isLobOpportunityProbe && penalty >= 2.35) continue;

                const fwdGain = (candAttX - pAttX) * 0.033;
                const wideStretchGain =
                  k === 5 && Math.abs(candZ - owner.pos.z) >= 18.0 ? 0.11 : 0;
                const lobBypassBonus =
                  isLobOpportunityProbe && penalty >= 1.25 && seamPPCF >= 0.52
                    ? 0.11 + pHunger * 0.06
                    : 0;
                const gapBonus = useGapProbe ? 0.12 + pHunger * 0.08 : 0;
                const effPenaltyWeight = isLobOpportunityProbe ? 0.028 : 0.14;
                const pocketScore =
                  seamPPCF - penalty * effPenaltyWeight + fwdGain + gapBonus + wideStretchGain + lobBypassBonus;
                if (pocketScore > bestPocketScore) {
                  bestPocketScore = pocketScore;
                  bestPocketX = _seamProbeScratch.x;
                  bestPocketZ = _seamProbeScratch.z;
                  bestPocketIsLobRun = isLobOpportunityProbe;
                }
              }

              if (bestPocketScore > 0.08) {
                target.x = bestPocketX;
                target.z = bestPocketZ;
                intent =
                  p.role === PlayerRole.FB ? TacticalIntent.OVERLAP_RUN : TacticalIntent.RUN_THROUGH;
                wantSprint = true;
                p.settledAtTarget = false;
                realRt.sprintLaunchTimer[pSlot] = Math.max(realRt.sprintLaunchTimer[pSlot], 1.08);
                if (distXZ(owner.pos, target) >= 10.5 || !bestPocketIsLobRun) {
                  raiseHungryRunHandZeroGC(state, p, owner.pos, 0.94);
                }
              }
            }
          }
        }
      }

      // Intelligent Active Ball-Support Triangle Check:
      // Keep wingers wide & attackers stretching seams, while ensuring 1-2 nearest eligible support teammates
      // actively come closer into unobstructed 9.2..14.2m diagonal passing pockets so the carrier ALWAYS has live interactive options!
      const isSupportEligibleRole =
        p.role === PlayerRole.CM ||
        p.role === PlayerRole.FB ||
        p.role === PlayerRole.ST ||
        (p.role === PlayerRole.WG && owner !== null && Math.sign(p.pos.z || 1) === Math.sign(owner.pos.z || 1));
      if (
        owner &&
        owner.id !== p.id &&
        !isRestDefenseLocked &&
        !wantSprint &&
        intent !== TacticalIntent.RUN_THROUGH &&
        intent !== TacticalIntent.OVERLAP_RUN &&
        isSupportEligibleRole &&
        p.stamina > 12
      ) {
        const distToOwner = distXZ(p.pos, owner.pos);
        // High awareness even when spread wide: check closer from 12.6..42.5m if carrier needs short-to-medium support (except opposite-flank touchline stretchers)
        const isOppositeFlankWidthHolder =
          (p.role === PlayerRole.WG || p.role === PlayerRole.FB) &&
          Math.abs(p.pos.z) > 20.0 &&
          Math.sign(p.pos.z) !== Math.sign(owner.pos.z || 1);
        if (!isOppositeFlankWidthHolder && distToOwner > 12.6 && distToOwner < 42.5) {
          let existingCloseSupport = 0;
          let closerSupportCandidates = 0;
          for (let j = 0; j < state.players.length; j++) {
            const m = state.players[j];
            if (
              m.team !== p.team ||
              m.id === p.id ||
              m.id === owner.id ||
              m.role === PlayerRole.GK ||
              isPlayerSentOff(state, m.id)
            ) {
              continue;
            }
            const dm = distXZ(m.pos, owner.pos);
            if (dm >= 6.8 && dm <= 15.2) {
              existingCloseSupport++;
            } else if (
              dm > 12.6 &&
              dm < distToOwner - 0.5 &&
              (m.role === PlayerRole.CM || m.role === PlayerRole.FB || m.role === PlayerRole.ST)
            ) {
              closerSupportCandidates++;
            }
          }

          // Top 2 nearest support teammates actively check into crisp unobstructed diagonal triangle pockets!
          if (existingCloseSupport < 2 && closerSupportCandidates < 2 - existingCloseSupport) {
            const sidePref =
              Math.abs(p.pos.z - owner.pos.z) > 2.2
                ? Math.sign(p.pos.z - owner.pos.z)
                : owner.pos.z >= 0
                  ? -1
                  : 1;
            const candOffsetsX = [7.8, 3.2, -5.8];
            const candOffsetsZ = [sidePref * 8.6, sidePref * 10.6, -sidePref * 8.8];
            let bestSupScore = -999;
            let bestSupX = target.x;
            let bestSupZ = target.z;
            for (let c = 0; c < 3; c++) {
              // Respect role boundaries: #6 stays deeper/level, ST/CM#10 prefer forward/level pockets
              if (p.shirtNumber === 6 && c === 0) continue;
              if (p.role === PlayerRole.ST && c === 2 && owner.pos.x * dir < 0) continue;
              const candAttX = clamp(
                owner.pos.x * dir + candOffsetsX[c],
                -PITCH_HALF_L + 8.0,
                Math.min(safeOnsideAttX - 0.5, PITCH_HALF_L - 6.0)
              );
              const cx = candAttX * dir;
              const cz = clamp(
                owner.pos.z + candOffsetsZ[c],
                -PITCH_HALF_W + 3.2,
                PITCH_HALF_W - 3.2
              );
              const dOwn = Math.hypot(cx - owner.pos.x, cz - owner.pos.z);
              if (dOwn < 7.4 || dOwn > 15.8) continue;
              if (!isTargetClearOfTeammatesZeroGC(state, p, cx, cz, 5.8)) continue;
              const ppcfSup = sampleCachedPPCF(cx, cz, p.team, rt);
              _seamProbeScratch.x = cx;
              _seamProbeScratch.y = 0;
              _seamProbeScratch.z = cz;
              const { penalty: lanePen } = evaluatePassLaneBlockPenalty(
                owner.pos,
                _seamProbeScratch,
                p.team,
                state.players
              );
              const supScore = ppcfSup - lanePen * 0.16 + (c === 0 ? 0.10 : c === 1 ? 0.06 : 0.02);
              if (supScore > bestSupScore) {
                bestSupScore = supScore;
                bestSupX = cx;
                bestSupZ = cz;
              }
            }
            if (bestSupScore > 0.18) {
              target.x = bestSupX;
              target.z = bestSupZ;
              intent = TacticalIntent.SUPPORT_POCKET;
              p.settledAtTarget = false;
              const checkDist = distXZ(p.pos, target);
              wantSprint = checkDist > 4.2 && p.stamina > 20;
              if (checkDist > 5.0) {
                realRt.sprintLaunchTimer[pSlot] = Math.max(realRt.sprintLaunchTimer[pSlot], 0.55);
              }
            }
          }
        }
      }

      // Meaningful Passing-Lane & Pocket Read (ZERO high-frequency sinusoidal pendulum swaying!):
      // Off-ball teammates adjust into open passing angles driven by live ball movement and calm tactical pocket progression.
      if (!isRestDefenseLocked && !wantSprint && p.stamina > 8 && distXZ(p.pos, target) < 6.5) {
        const refPos = owner ? owner.pos : state.ball.pos;
        const ballProgAtt = clamp(state.ball.vel.x * dir * 0.22, -1.8, 2.4);
        const slowReadA = Math.sin(state.stats.halfClockSeconds * 0.31 + p.index * 2.13);
        const slowReadB = Math.cos(state.stats.halfClockSeconds * 0.24 + p.index * 1.77);
        const roleCeilAtt =
          p.role === PlayerRole.CB
            ? Math.min(refPos.x * dir - 11.0, 6.0)
            : p.shirtNumber === 6
              ? Math.min(refPos.x * dir - 2.5, 16.0)
              : p.role === PlayerRole.FB
                ? Math.min(refPos.x * dir + 10.5, safeOnsideAttX - 3.0)
                : p.shirtNumber === 8
                  ? Math.min(refPos.x * dir + 13.0, safeOnsideAttX - 3.5)
                  : p.shirtNumber === 10
                    ? safeOnsideAttX - 1.5
                    : safeOnsideAttX;
        const targetAttX = target.x * dir;
        const isWideRole = p.role === PlayerRole.WG || p.role === PlayerRole.FB;
        const shiftX = (isWideRole ? slowReadA * 2.4 : slowReadA * 1.9) + ballProgAtt;
        const shiftZ = isWideRole
          ? -Math.sign(p.pos.z || 1) * slowReadB * 1.15
          : slowReadB * 1.65 * (p.index % 2 === 0 ? 1 : -1);
        const probeAttX = clamp(targetAttX + shiftX, -PITCH_HALF_L + 7.5, roleCeilAtt);
        const probeZ = clamp(
          target.z + shiftZ,
          -PITCH_HALF_W + 3.0,
          PITCH_HALF_W - 3.0
        );
        target.x = probeAttX * dir;
        target.z = probeZ;
        p.settledAtTarget = false;
        if (intent === TacticalIntent.POSITIONAL) {
          intent = TacticalIntent.SUPPORT_POCKET;
        }
      }
    }

    if (!isActiveThirdManRunner && isRestDefenseLocked) {
      const restMaxAttX = Math.min(state.ball.pos.x * dir - 10.5, 9.5);
      if (target.x * dir > restMaxAttX) {
        target.x = restMaxAttX * dir;
      }
      // Calm rest-defense ball-side screen (#6 and #4/#5 shadow ball lateral movement instead of oscillating)
      if (distXZ(p.pos, target) < 5.0 && p.stamina > 10) {
        const ballSideShiftZ = clamp((state.ball.pos.z - target.z) * 0.14, -2.2, 2.2);
        const calmDepth = Math.sin(state.stats.halfClockSeconds * 0.28 + p.index * 1.65) * (p.shirtNumber === 6 ? 1.35 : 0.95);
        const calmWidth = Math.cos(state.stats.halfClockSeconds * 0.23 + p.index * 2.05) * (p.shirtNumber === 6 ? 1.6 : 1.1);
        target.x = clamp(target.x + calmDepth * dir, -PITCH_HALF_L + 6.0, restMaxAttX * dir);
        target.z = clamp(target.z + ballSideShiftZ + calmWidth, -PITCH_HALF_W + 3.0, PITCH_HALF_W - 3.0);
        p.settledAtTarget = false;
      }
      intent = TacticalIntent.COVER_ROTATION;
      wantSprint = distXZ(p.pos, target) > 4.0 && p.stamina > 18;
    }

    // Preserve wide touchline width stretch on flank roles so possession always offers wide switch outlets
    if (
      owner &&
      owner.id !== p.id &&
      (p.role === PlayerRole.WG || p.role === PlayerRole.FB) &&
      state.ball.pos.x * dir < PITCH_HALF_L - PENALTY_BOX_DEPTH - 2.0
    ) {
      const naturalSide =
        Math.abs(p.anchorZ) > 0.15
          ? Math.sign(p.anchorZ * dir)
          : p.pos.z >= 0
            ? 1
            : -1;
      const minFlankAbsZ =
        p.role === PlayerRole.WG
          ? Math.sign(state.ball.pos.z) !== naturalSide
            ? 37.5
            : 33.0
          : Math.sign(state.ball.pos.z) !== naturalSide
            ? 31.0
            : 25.5;
      if (Math.abs(target.z) < minFlankAbsZ) {
        target.z = naturalSide * minFlankAbsZ;
      }
    }

    const { lane, stratum } = computeZone20(target.x, target.z, p.team);
    const laneCounts = p.team === TeamSide.HOME ? rt.laneCountHome : rt.laneCountAway;
    const stratumCounts = p.team === TeamSide.HOME ? rt.stratumCountHome : rt.stratumCountAway;
    const ownZone = computeZone20(p.pos.x, p.pos.z, p.team);
    const effectiveLaneCount = laneCounts[lane] - (ownZone.lane === lane ? 1 : 0);
    const effectiveStratumCount = stratumCounts[stratum] - (ownZone.stratum === stratum ? 1 : 0);

    if (effectiveLaneCount >= 2) {
      const leftFree = lane > 0 ? laneCounts[lane - 1] : 9;
      const rightFree = lane < ZONE_LANES - 1 ? laneCounts[lane + 1] : 9;
      let shiftLane: number;
      if (lane === 1 || lane === 2) {
        shiftLane = leftFree <= rightFree ? Math.max(0, lane - 1) : Math.min(ZONE_LANES - 1, lane + 1);
      } else if (lane === 3) {
        shiftLane = rightFree <= leftFree ? Math.min(ZONE_LANES - 1, lane + 1) : Math.max(0, lane - 1);
      } else {
        shiftLane = leftFree <= rightFree ? Math.max(0, lane - 1) : Math.min(ZONE_LANES - 1, lane + 1);
      }
      zoneCenterWorld(stratum * ZONE_LANES + shiftLane, p.team, _zoneCenterScratch);
      target.z = target.z * 0.30 + _zoneCenterScratch.z * 0.70;
    }
    if (effectiveStratumCount >= 3) {
      target.x = clamp(target.x - dir * 5.2, -PITCH_HALF_L + 4, PITCH_HALF_L - 4);
    }

    // 360° Scanning Brain Off-Ball Enhancement:
    // 1. Cover-Shadow Blind-Side Dismarking: step out of opponent screening cones into clean passing windows.
    // 2. 4-Probe Scanned Opportunity-Seeking Pockets (Blind-Side Seam, Half-Space, Weak-Side Switch, Zone-14 Cutback).
    // 3. Spearman OBSO Pocket Attraction fallback.
    const scan = getScanningPerceptionZeroGC(rt);
    if (scan.initialized && slot >= 0 && slot < 22 && !isActiveThirdManRunner) {
      if (scan.inCoverShadow22[slot] === 1) {
        const escYaw = scan.coverShadowEscapeYaw22[slot];
        target.x = clamp(target.x + Math.cos(escYaw) * 2.8, -PITCH_HALF_L + 3.2, PITCH_HALF_L - 3.2);
        target.z = clamp(target.z + Math.sin(escYaw) * 2.8, -PITCH_HALF_W + 2.8, PITCH_HALF_W - 2.8);
      } else if (
        p.role !== PlayerRole.CB &&
        scan.bestOppPocketKind22[slot] > 0 &&
        scan.bestOppPocketScore22[slot] >= 0.54
      ) {
        const oppX = scan.bestOppPocketX22[slot];
        const oppZ = scan.bestOppPocketZ22[slot];
        const oppPull = clamp((scan.bestOppPocketScore22[slot] - 0.45) * 0.95, 0.22, 0.52);
        target.x = clamp(target.x * (1 - oppPull) + oppX * oppPull, -PITCH_HALF_L + 3.2, PITCH_HALF_L - 3.2);
        target.z = clamp(target.z * (1 - oppPull) + oppZ * oppPull, -PITCH_HALF_W + 2.8, PITCH_HALF_W - 2.8);
        // High-value Blind-Side Shoulder Seam run -> purposeful vertical run-in-behind
        if (
          scan.bestOppPocketKind22[slot] === 1 &&
          scan.bestOppPocketScore22[slot] >= 0.72 &&
          (p.role === PlayerRole.ST || p.role === PlayerRole.WG) &&
          p.stamina > 24
        ) {
          intent = TacticalIntent.RUN_THROUGH;
          wantSprint = distXZ(p.pos, target) > 4.5;
        }
      } else if (scan.bestOBSOScore22[slot] > 0.22 && scan.bestOBSODist22[slot] > 3.5) {
        const obsoYaw = scan.bestOBSOYaw22[slot];
        const pullM = clamp(scan.bestOBSOScore22[slot] * 3.4, 0.8, 2.6);
        target.x = clamp(target.x + Math.cos(obsoYaw) * pullM, -PITCH_HALF_L + 3.2, PITCH_HALF_L - 3.2);
        target.z = clamp(target.z + Math.sin(obsoYaw) * pullM, -PITCH_HALF_W + 2.8, PITCH_HALF_W - 2.8);
      }
    }

    if (
      !isActiveThirdManRunner &&
      (intent === TacticalIntent.SUPPORT_POCKET ||
        intent === TacticalIntent.POSITIONAL ||
        distXZ(p.pos, target) < 3.4)
    ) {
      hasHalfTurnOverride = true;
      desiredPelvisYaw =
        scan.initialized && slot >= 0 && slot < 22
          ? scan.perfilarseOpenYaw22[slot]
          : computePerfilarsePelvisYawZeroGC(p, state.ball.pos, p.team);
      const owner = findPlayerByIdZeroGC(state.players, state.ball.ownerId);
      if (
        owner &&
        owner.team === p.team &&
        p.gestureTimer <= 0 &&
        p.runCooldownTimer <= 0 &&
        distXZ(p.pos, owner.pos) >= 7.0 &&
        distXZ(p.pos, owner.pos) <= 28.0 &&
        sampleCachedPPCF(p.pos.x, p.pos.z, p.team, rt) > 0.62
      ) {
        emitDirective(
          rt,
          p,
          getGlobalSlot(owner),
          -1,
          'NONE',
          BodyGestureType.ASK_BALL_TO_FEET,
          owner.pos.x,
          owner.pos.z,
          0.85
        );
        raiseHungryRunHandZeroGC(state, p, owner.pos, 0.85, BodyGestureType.ASK_BALL_TO_FEET);
      }
    }
  } else {
    if (slot >= 0 && rt.vacatedCoverSlot[slot] >= 0 && rt.vacatedCoverZone[slot] >= 0) {
      zoneCenterWorld(rt.vacatedCoverZone[slot], p.team, _zoneCenterScratch);
      target.x = target.x * 0.3 + _zoneCenterScratch.x * 0.7;
      target.z = target.z * 0.3 + _zoneCenterScratch.z * 0.7;
      intent = TacticalIntent.COVER_ROTATION;
      wantSprint = distXZ(p.pos, target) > 3.6 && p.stamina > 20;
    }
    if (p.role === PlayerRole.CB || p.role === PlayerRole.FB) {
      const syncLineX = rt.backlineTargetX[teamIdx];
      target.x = target.x * 0.35 + syncLineX * 0.65;
    }
    // Calm Defensive Block Shift: track ball lateral progression & passing-lane cover shadow (no cricket pendulum sway!)
    if (distXZ(p.pos, target) < 6.2 && p.stamina > 8) {
      const ballVelShiftZ = clamp(state.ball.vel.z * 0.18, -1.35, 1.35);
      const calmCoverZ = Math.sin(state.stats.halfClockSeconds * 0.29 + p.index * 1.83) * 0.85;
      const calmCoverX = Math.cos(state.stats.halfClockSeconds * 0.24 + p.index * 1.47) * 0.65;
      target.x = clamp(target.x + calmCoverX, -PITCH_HALF_L + 3.0, PITCH_HALF_L - 3.0);
      target.z = clamp(target.z + ballVelShiftZ + calmCoverZ, -PITCH_HALF_W + 2.5, PITCH_HALF_W - 2.5);
      p.settledAtTarget = false;
    }
    if (distXZ(p.pos, target) < 6.4 && !wantSprint) {
      hasHalfTurnOverride = true;
      const ownGoalX = -dir * PITCH_HALF_L;
      const inOwnBoxWaitingCross =
        (p.pos.x - ownGoalX) * dir < PENALTY_BOX_DEPTH + 2.0 &&
        Math.abs(state.ball.pos.z) > 15.0 &&
        (state.ball.pos.x - ownGoalX) * dir <= 58.0;
      if (inOwnBoxWaitingCross) {
        // Open-hip cross-watching stance: see both the wide crosser and attackers crashing across goal!
        const toBallYaw = Math.atan2(state.ball.pos.z - p.pos.z, state.ball.pos.x - p.pos.x);
        const upfieldYaw = dir > 0 ? 0 : Math.PI;
        desiredPelvisYaw = wrapAngle(upfieldYaw + wrapAngle(toBallYaw - upfieldYaw) * 0.68);
      } else {
        desiredPelvisYaw = Math.atan2(state.ball.pos.z - p.pos.z, state.ball.pos.x - p.pos.x);
      }
    }
  }

  target.x = clamp(target.x, -PITCH_HALF_L + 2.5, PITCH_HALF_L - 2.5);
  target.z = clamp(target.z, -PITCH_HALF_W + 2.0, PITCH_HALF_W - 2.0);
  const distToTarget = distXZ(p.pos, target);
  const microStepActive = !wantSprint && distToTarget < 1.85;

  return {
    wantSprint,
    intent,
    hasHalfTurnOverride,
    desiredPelvisYaw,
    microStepActive,
  };
}
