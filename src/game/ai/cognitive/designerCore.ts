import { computeDragCoefficient } from '../../ballPhysics6DOF';
import { PENALTY_BOX_DEPTH, PITCH_HALF_L } from '../../constants';
import { MatchEngineState, MatchPhase, PlayerRole, PlayerState, RestartType, TeamSide } from '../../types';
import * as T from './designerTypes';

export function clampCog(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function wrapAnglePiFast(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= 2.0 * Math.PI;
  while (a < -Math.PI) a += 2.0 * Math.PI;
  return a;
}

export function getCanonicalSlot22(p: PlayerState): number {
  const idx = p.index < 0 ? 0 : p.index > 10 ? 10 : p.index;
  return (p.team === TeamSide.HOME ? 0 : 11) + idx;
}

export function toAttackingFrameXZZeroGC(wx: number, wz: number, team: TeamSide, out: Float32Array, off = 0): void {
  const d = team === TeamSide.HOME ? 1.0 : -1.0;
  out[off] = wx * d;
  out[off + 1] = wz * d;
}

export function fromAttackingFrameXZZeroGC(ax: number, az: number, team: TeamSide, out: Float32Array, off = 0): void {
  const d = team === TeamSide.HOME ? 1.0 : -1.0;
  out[off] = ax * d;
  out[off + 1] = az * d;
}

/** Clamps world (x, z) strictly inside PP1.1 playable bounds ([-66.5, +66.5]m x [-41.01, +41.01]m). */
export function clampToPlayableBoundsXZZeroGC(wx: number, wz: number, out: Float32Array, off = 0, marginM = 0): void {
  const bx = Math.max(4.0, T.COGNITIVE_PLAYABLE_BOUND_X - marginM);
  const bz = Math.max(4.0, T.COGNITIVE_PLAYABLE_BOUND_Z - marginM);
  out[off] = clampCog(wx, -bx, bx);
  out[off + 1] = clampCog(wz, -bz, bz);
}

/** PP1.1 D2-symmetric 5-corridor classifier matching positioning.ts dynamic PITCH_HALF_W scaling. */
export function computeCorridor5IndexPP11(wz: number): number {
  if (wz < -T.COGNITIVE_CORRIDOR_WING_Z) return 0;
  if (wz < -T.COGNITIVE_CORRIDOR_HALF_SPACE_Z) return 1;
  if (wz <= T.COGNITIVE_CORRIDOR_HALF_SPACE_Z) return 2;
  if (wz <= T.COGNITIVE_CORRIDOR_WING_Z) return 3;
  return 4;
}

/**
 * Exact parity with PP1.1 brain.ts steerAI open-play opponent penalty-area quota:
 * Prevents assigning CMs (#8/#6), FBs, or ball-side WGs inside the box where steerAI would clamp them out.
 */
export function isAllowedInsideOpponentBoxOpenPlayZeroGC(p: PlayerState, state: MatchEngineState): boolean {
  if (state.activeRestart?.type === RestartType.CORNER) return p.role !== PlayerRole.GK;
  if (p.id === state.ball.ownerId || p.id === state.ball.targetReceiverId) return true;
  const dir = p.team === TeamSide.HOME ? 1.0 : -1.0;
  const oppGoalX = dir * PITCH_HALF_L;
  const ballDistOpp = (oppGoalX - state.ball.pos.x) * dir;
  if (ballDistOpp > PENALTY_BOX_DEPTH + 15.0) return false;
  if (p.role === PlayerRole.ST || p.shirtNumber === 10) return true;
  if (p.role === PlayerRole.WG && Math.sign(p.pos.z || 1) !== Math.sign(state.ball.pos.z || 1)) {
    return true;
  }
  return false;
}

/** PP1.1 aerodynamic velocity retention exp(-k_drag * d) calibrated for 138m pitch & BALL_BALLISTIC_MASS. */
export function computeBallisticDragDecayPP11(distM: number, launchSpeedMps: number, isLobbed: boolean): number {
  const cd = computeDragCoefficient(Math.max(8.0, launchSpeedMps));
  const kDrag = 0.0112 * (cd / 0.25) * (isLobbed ? 0.92 : 1.06);
  return Math.exp(-kDrag * clampCog(distM, 1.0, 84.0));
}

export function createAttackingCognitivePipelineSoA(): T.AttackingCognitivePipelineSoA {
  const N = T.COGNITIVE_PLAYER_SLOTS;
  const C = T.COGNITIVE_OVERLAY_RING_CAPACITY;
  const initOffX = PITCH_HALF_L * 0.4;
  return {
    schemaVersion: T.COGNITIVE_SCHEMA_VERSION, lastSteppedTick: -1, lastHalf: 1, lastClockSec: 0, totalPipelineMs: 0,
    layer1Spatial: {
      activeGridTier2: new Uint8Array(2).fill(T.SpatialGridResolutionTier.STANDARD_28X19),
      carrierFacingYaw2: new Float32Array(2),
      ppcfHome532: new Float32Array(T.L1_BASE_CELLS).fill(0.5), ppcfAway532: new Float32Array(T.L1_BASE_CELLS).fill(0.5),
      rsvHome532: new Float32Array(T.L1_BASE_CELLS), rsvAway532: new Float32Array(T.L1_BASE_CELLS),
      fineRsvHome2128: new Float32Array(T.L1_FINE_CELLS), fineRsvAway2128: new Float32Array(T.L1_FINE_CELLS),
      effReactionLatency22: new Float32Array(N).fill(0.18), outerCleatBrakePenalty22: new Float32Array(N),
      lookaheadHorizon22: new Float32Array(N).fill(0.75),
      passPolygonVertsXZ144: new Float32Array(2 * T.L1_PASS_POLYGON_RAYS * 2),
      passPolygonRayDist72: new Float32Array(2 * T.L1_PASS_POLYGON_RAYS),
      shadowOriginXZ44: new Float32Array(N * 2), shadowAxisYaw22: new Float32Array(N),
      shadowHalfAngleRad22: new Float32Array(N).fill(0.24), shadowLengthM22: new Float32Array(N).fill(8.5),
    },
    layer1PressBreak: {
      pressingClosingSpeedMps2: new Float32Array(2), markersWithin3mCount2: new Uint8Array(2),
      localNumericalSuperiority2: new Float32Array(2), restDefenseExposure01_2: new Float32Array(2).fill(0.35),
      receiverHipReadiness22: new Uint8Array(N).fill(T.ReceiverHipReadiness.NEUTRAL),
      safeBackFootTargetXZ44: new Float32Array(N * 2), hospitalPassRisk01_22: new Float32Array(N),
      linesBypassedCount22: new Uint8Array(N), candidateCount2: new Uint8Array(2),
      candActionKind32: new Uint8Array(32), candReceiverSlot32: new Int8Array(32).fill(-1),
      candTargetXZ64: new Float32Array(64), candNetUtility32: new Float32Array(32),
      selectedActionKind2: new Uint8Array(2), selectedReceiverSlot2: new Int8Array(2).fill(-1),
      selectedUtilityScore2: new Float32Array(2), progressiveCarryVecXZ4: new Float32Array(4),
      metronomeComposureActive2: new Uint8Array(2),
    },
    layer2Structure: {
      supportClusterSlots8: new Int8Array(8).fill(-1), supportClusterRoles8: new Uint8Array(8),
      microOffsetXZ44: new Float32Array(N * 2), equilibriumTargetXZ44: new Float32Array(N * 2),
      desiredOpenHipYaw22: new Float32Array(N), weakSideBalanceShiftZ2: new Float32Array(2),
      defenderAggroPullXZ44: new Float32Array(N * 2), chainActive2: new Uint8Array(2),
      chainPasserSlot2: new Int8Array(2).fill(-1), chainWallSlot2: new Int8Array(2).fill(-1),
      chainRunnerSlot2: new Int8Array(2).fill(-1), chainWallBounceXZ4: new Float32Array(4),
      chainThroughTargetXZ4: new Float32Array(4), chainLookaheadScore2: new Float32Array(2), chainTimerSec2: new Float32Array(2),
    },
    layer2Penetration: {
      dynamicOffsideLineX2: Float32Array.of(initOffX, -initOffX), passerBackswingPhase01_2: new Float32Array(2),
      bestSeamCenterXZ4: new Float32Array(4), bestSeamWidthM2: new Float32Array(2),
      defenderGazeYaw22: new Float32Array(N), gazeAwayDurationSec22: new Float32Array(N),
      inMarkerBlindspot01_22: new Float32Array(N), penetrationRunKind22: new Uint8Array(N),
      pairedDecoyForSlot22: new Int8Array(N).fill(-1), pinnedDefenderSlot22: new Int8Array(N).fill(-1),
      vCutStepCounter22: new Uint8Array(N), vCutTimerSec22: new Float32Array(N),
      penetrationTargetXZ44: new Float32Array(N * 2), spaceGenGain22: new Float32Array(N),
      boxSlotAssignee8: new Int8Array(8).fill(-1), boxSlotTargetXZ16: new Float32Array(16), boxSlotArrivalEta8: new Float32Array(8),
    },
    layer3Slingshot: {
      lastTurnoverClock2: Float32Array.of(-999, -999), directnessOverrideTimer2: new Float32Array(2),
      disorganizationIndex01_2: new Float32Array(2), trappedOpponentsAhead2: new Uint8Array(2),
      openGrassBehindLineM2: new Float32Array(2), recoveryZoneCode2: new Uint8Array(2),
      runnerReactionDelay22: new Float32Array(N).fill(-1), assignedRunwayChannel22: new Int8Array(N).fill(-1),
      runwayAssigneeSlot8: new Int8Array(8).fill(-1), runwayTargetXZ16: new Float32Array(16),
      runwayWaypointsXZ128: new Float32Array(128), earlyThroughTriggerReady2: new Uint8Array(2),
      earlyThroughTargetSlot2: new Int8Array(2).fill(-1), earlyThroughLeadXZ4: new Float32Array(4),
    },
    layer3IsolationDuel: {
      isolationActive2: new Uint8Array(2), attackerSlot2: new Int8Array(2).fill(-1), isolatedMarkerSlot2: new Int8Array(2).fill(-1),
      coverDefenderArrivalSec2: Float32Array.of(99, 99), touchlineProximityM2: Float32Array.of(T.L3_PITCH_HALF_W, T.L3_PITCH_HALF_W),
      markerLateralVelMps2: new Float32Array(2), markerCommittedHipSign2: new Int8Array(2),
      markerSupportMarginM2: Float32Array.of(0.32, 0.32), markerVulnerability01_2: new Float32Array(2),
      activeDuelMove22: new Uint8Array(N), duelMovePhaseTimer22: new Float32Array(N), duelCooldownTimer22: new Float32Array(N),
      duelBaitDirXZ44: new Float32Array(N * 2), duelExploitExitXZ44: new Float32Array(N * 2),
    },
    layer4Ballistics: {
      deliveryArchetype2: new Uint8Array(2), launchSpeedMps2: Float32Array.of(16, 16), elevationAngleRad2: new Float32Array(2),
      launchVelXYZ6: new Float32Array(6), spinAxisOmegaXYZ6: new Float32Array(6), footContactOffsetUV4: new Float32Array(4),
      predictedFlightTimeSec2: Float32Array.of(0.65, 0.65), predictedArrivalSpeedMps2: Float32Array.of(12, 12),
      interceptorClearMarginM2: Float32Array.of(3, 3), stridePhaseSyncScore01_2: Float32Array.of(1, 1),
      disguisedHipReleaseFlag22: new Uint8Array(N), disguisedPelvisYawRad22: new Float32Array(N), swervePreviewPtsXYZ48: new Float32Array(48),
    },
    layer4Finishing: {
      goalCellOpenProbHome60: new Float32Array(60), goalCellOpenProbAway60: new Float32Array(60),
      goalCellPsxgHome60: new Float32Array(60), goalCellPsxgAway60: new Float32Array(60),
      openGoalMouthAngleRad2: new Float32Array(2), gkSplitStepBiasSign2: new Int8Array(2),
      incomingBounceHeightM2: Float32Array.of(T.L4_BALL_RADIUS, T.L4_BALL_RADIUS), shooterPoise01_2: Float32Array.of(1, 1),
      instantaneousXg2: new Float32Array(2), bestCutbackSlot2: new Int8Array(2).fill(-1),
      selectedStrikeKind2: new Uint8Array(2), selectedGoalTargetYZ4: new Float32Array(4), selectedStrikeSpinXYZ6: new Float32Array(6),
      reboundPredictionActive2: new Uint8Array(2), reboundSourceKind2: new Uint8Array(2),
      predictedSpillLandingXZ4: new Float32Array(4), predictedSpillEtaSec2: new Float32Array(2),
      poacherAssignedSlots6: new Int8Array(6).fill(-1), poacherTargetXZ12: new Float32Array(12), poacherLungeActive22: new Uint8Array(N),
    },
    overlays: {
      kind: new Uint8Array(C), teamIdx: new Uint8Array(C), actorSlot: new Int8Array(C).fill(-1),
      originX: new Float32Array(C), originY: new Float32Array(C), originZ: new Float32Array(C),
      targetX: new Float32Array(C), targetY: new Float32Array(C), targetZ: new Float32Array(C),
      auxA: new Float32Array(C), ttlSec: new Float32Array(C), colorHex: new Uint32Array(C),
      head: 0, tail: 0, count: 0,
    },
  };
}

export function resetAttackingCognitivePipelineSoAInPlace(pipe: T.AttackingCognitivePipelineSoA): void {
  pipe.lastSteppedTick = -1;
  pipe.layer2Structure.chainActive2.fill(0);
  pipe.layer2Structure.chainTimerSec2.fill(0);
  pipe.layer2Penetration.penetrationRunKind22.fill(0);
  pipe.layer2Penetration.vCutStepCounter22.fill(0);
  pipe.layer2Penetration.boxSlotAssignee8.fill(-1);
  pipe.layer3Slingshot.directnessOverrideTimer2.fill(0);
  pipe.layer3Slingshot.assignedRunwayChannel22.fill(-1);
  pipe.layer3IsolationDuel.isolationActive2.fill(0);
  pipe.layer3IsolationDuel.activeDuelMove22.fill(0);
  pipe.layer4Finishing.reboundPredictionActive2.fill(0);
  pipe.layer4Finishing.poacherAssignedSlots6.fill(-1);
  pipe.layer4Finishing.poacherLungeActive22.fill(0);
  pipe.overlays.head = 0; pipe.overlays.tail = 0; pipe.overlays.count = 0;
}

const _MAP = new WeakMap<MatchEngineState, T.AttackingCognitivePipelineSoA>();
const _FALLBACK = Object.freeze(createAttackingCognitivePipelineSoA());

export function getOrCreateCognitivePipelineSoA(state: MatchEngineState): T.AttackingCognitivePipelineSoA {
  let pipe = _MAP.get(state);
  if (!pipe) {
    pipe = createAttackingCognitivePipelineSoA();
    pipe.lastHalf = state.stats.half;
    pipe.lastClockSec = state.stats.halfClockSeconds;
    _MAP.set(state, pipe);
    return pipe;
  }
  if (state.phase !== MatchPhase.LIVE || state.stats.half !== pipe.lastHalf || state.stats.halfClockSeconds < pipe.lastClockSec - 0.001) {
    resetAttackingCognitivePipelineSoAInPlace(pipe);
  }
  pipe.lastHalf = state.stats.half;
  pipe.lastClockSec = state.stats.halfClockSeconds;
  return pipe;
}

export function getReadOnlyCognitivePipelineSoA(state: MatchEngineState, replay = false): Readonly<T.AttackingCognitivePipelineSoA> {
  return replay ? _FALLBACK : (_MAP.get(state) ?? _FALLBACK);
}

export function pushCognitiveOverlayZeroGC(
  pipe: T.AttackingCognitivePipelineSoA, kind: T.CognitiveOverlayVfxKind, teamIdx: 0 | 1, actorSlot: number,
  ox: number, oy: number, oz: number, tx: number, ty: number, tz: number, auxA: number, ttl: number, hex: number
): void {
  const r = pipe.overlays;
  const i = r.tail;
  r.kind[i] = kind; r.teamIdx[i] = teamIdx; r.actorSlot[i] = actorSlot;
  r.originX[i] = ox; r.originY[i] = oy; r.originZ[i] = oz;
  r.targetX[i] = tx; r.targetY[i] = ty; r.targetZ[i] = tz;
  r.auxA[i] = auxA; r.ttlSec[i] = ttl; r.colorHex[i] = hex >>> 0;
  r.tail = (i + 1) % T.COGNITIVE_OVERLAY_RING_CAPACITY;
  if (r.count < T.COGNITIVE_OVERLAY_RING_CAPACITY) r.count++;
  else r.head = (r.head + 1) % T.COGNITIVE_OVERLAY_RING_CAPACITY;
}
