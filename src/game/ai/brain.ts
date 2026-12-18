import {
  LocomotionStage,
  computePlayerTopSprintSpeedMps,
  stepForceDrivenPlayerLocomotion,
  stepPelvisHeadingTorque,
  stepSmoothLocomotionStageZeroGC,
} from '../biomechanics';
import {
  BALL_GRAVITY,
  BALL_RADIUS,
  BALL_VISUAL_SCALE,
  DIFFICULTY_CONFIGS,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PLAYER_HEIGHT_SCALE,
} from '../constants';
import {
  clamp,
  distXZ,
  evaluatePassLaneBlockPenalty,
  getAttackDir,
  getEffectiveMaxSpeed,
  isBallAirborneOnBellyOrChestZeroGC,
  performBallAction,
  performGoalkeeperDistribution,
  performSlideTackle,
  queueOrPerformBallActionWithTurnZeroGC,
  stepPendingBallActionPivotZeroGC,
  wrapAngle,
} from '../physics';
import {
  ArmCoverMode,
  getOrCreateRealismRuntime,
  getPlayerSlot,
  KineticPitchVfxKind,
  pushKineticPitchEventZeroGC,
  setArmCoverIntentZeroGC,
  setBootContactTargetZeroGC,
} from '../realismRuntime';
import { isPlayerSentOff } from '../refereeFSM';
import { computePhysicalCombatPower, readLiveSkillsZeroGC } from '../skills';
import {
  ActionType,
  BodyGestureType,
  DifficultyLevel,
  InputSnapshot,
  MatchEngineState,
  MatchPhase,
  PlayerAnimAction,
  PlayerRole,
  PlayerState,
  RestartType,
  TacticalIntent,
  TeamSide,
  Vec3,
} from '../types';
import { selectPredictivePlayerSwitch as rawSwitch, updateHungarianMarking } from './assignment';
import {
  computeAttackingOffBallRushZeroGC,
  computeCreativeCarrierSteering,
  computeCurvedOneTwoTarget,
  evaluateAttackingCarrierAction,
  evaluateAttackingFinishingZeroGC,
  evaluateCarrierGoalOpportunityZeroGC,
  executeAttackingSetPieceKick,
  getAttackingWeightsZeroGC,
  latchReboundCrashersZeroGC,
  planPreReceptionActionZeroGC,
  stepAttackingBrain,
  updateAttackingCombinations,
  updateFiveLaneOccupancy,
} from './attacking';
import type { AttackingWeights, FinishingDecision } from './attacking';
import {
  evaluateTopologicalBreakawayZeroGC,
  getScanningPerceptionZeroGC,
  stepSpatialScanningBrainZeroGC,
} from './scanningBrain';
import {
  computeExpectedGoals,
  computeOffsideLineX,
  predictBallPositionAt,
  sampleCachedPPCF,
  updateBallRolloutObserver,
  updateTwoPlyBellmanValues,
} from './spatial';
import {
  computeFCIQPositionalTarget,
  computeSetPieceTarget,
  computeSweeperGKPosition,
  determineMacroPhase,
  updateAdaptiveCoach,
  updateGegenpressState,
  updateSetPieceLatch,
} from './tactics';
import {
  applyCompactnessCutbackAndRestDefenseZeroGC,
  computeCoverShadowApproachZeroGC,
  evaluateLaw12SafeTackleZeroGC,
  getSharedArcScratch,
  getSharedPressPointScratch,
  getTeamIntercept,
  getTeamPressing,
  getTeamBackline,
  steerArcSafeZeroGC,
  updateBacklineCoordinatorZeroGC,
  updateLooseBallInterceptorsZeroGC,
  updateRoleGatedPressingZeroGC,
  updateSetPieceRecoveryTimers,
} from './defense';
import {
  resolvePlayerOffBallTarget,
  stepTeamOffBallCollectiveAndGestures,
} from './offball';
import {
  computeCreativeOffBallSupport,
  CreativeHypothesis,
  evaluateCreativeCarrierAction,
  stepPerceptualAwarenessDecimatedZeroGC,
  updateRondoAndLaneOccupancy,
} from './creativity';
import type { CreativeCarrierDecision } from './creativity';
import {
  CommitmentLeaseTier,
  maybeTriggerSlideHurdleJumpZeroGC,
  stepCommitmentLeasesZeroGC,
  tryAcquireCommitmentLeaseZeroGC,
} from './actingBrain';
import { stepAttackingCognitivePipelineZeroGC } from './cognitive';
import { stepCreativeSynthesis10HzZeroGC } from './creativeSynthesis';
import { stepOpportunitySensing10HzZeroGC } from './opportunitySensing';
import {
  PLAYABLE_BOUND_X,
  PLAYABLE_BOUND_Z,
  computePerfilarsePelvisYawZeroGC,
  computeSacchiMarkingTargetZeroGC,
  enforceSacchiOutOfPossessionClampZeroGC,
  refineOffBallPositionStencilZeroGC,
  refineSetPieceHybridZeroGC,
  refineSweeperGKBisectorZeroGC,
  updatePositioningGridsZeroGC,
  updateTransitionAndSacchiCompactnessZeroGC,
} from './positioning';
import {
  AIBrainRuntime,
  MacroPhase,
  PreReceptionPlan,
  ScoringPurposeMode,
  SpaceTempoMode,
  getGlobalSlot,
  getOrCreateRuntime,
  getPlayerSlot22,
} from './types';

const _scratchTarget: Vec3 = { x: 0, y: 0, z: 0 };
const _scratchPred: Vec3 = { x: 0, y: 0, z: 0 };
const _scratchPassPt: Vec3 = { x: 0, y: 0, z: 0 };
interface CarrierSteerSubframeCache {
  slot: number;
  valid: boolean;
  angle: number;
  wantSprint: boolean;
  speedScale: number;
  inLaPausa: boolean;
  goalOppShouldDrive: boolean;
  goalOppCanDribblePast: boolean;
  goalOppSlot: number;
  creativeValid: boolean;
  creativeDecision: CreativeCarrierDecision;
  spatialTick: number;
  maxSpd22: Float32Array;
  spdEpoch22: Int32Array;
  sepX22: Float32Array;
  sepZ22: Float32Array;
  avoidScale22: Float32Array;
  sepEpoch22: Int32Array;
  defRoleTx22: Float32Array;
  defRoleTz22: Float32Array;
  defRoleYaw22: Float32Array;
  defRoleFlags22: Uint8Array;
  defRoleEpoch22: Int32Array;
  prevSprint22: Uint8Array;
}
const _carrierSteerCacheByRt = new WeakMap<AIBrainRuntime, CarrierSteerSubframeCache>();
function getCarrierSteerCache(rt: AIBrainRuntime): CarrierSteerSubframeCache {
  let c = _carrierSteerCacheByRt.get(rt);
  if (!c) {
    const spdEpoch22 = new Int32Array(22);
    spdEpoch22.fill(-99);
    const sepEpoch22 = new Int32Array(22);
    sepEpoch22.fill(-99);
    const defRoleEpoch22 = new Int32Array(22);
    defRoleEpoch22.fill(-99);
    const avoidScale22 = new Float32Array(22);
    avoidScale22.fill(1.0);
    c = {
      slot: -1,
      valid: false,
      angle: 0,
      wantSprint: false,
      speedScale: 1.0,
      inLaPausa: false,
      goalOppShouldDrive: false,
      goalOppCanDribblePast: true,
      goalOppSlot: -1,
      creativeValid: false,
      creativeDecision: {
        hypothesis: CreativeHypothesis.CARRY_SHIELD,
        shouldExecutePass: false,
        action: null,
        targetMate: null,
        aimX: 1,
        aimZ: 0,
        power: 0.5,
        dribbleAngle: 0,
        desiredPelvisYaw: 0,
        desiredSpeedScale: 1.0,
        wantSprint: false,
        hasDecoyPelvis: false,
        isTwoStepWallBounce: false,
        isWallOneTouchLayoff: false,
        bypassComposure: false,
        thirdManRunner: null,
        thirdManTargetX: 0,
        thirdManTargetZ: 0,
        score: 0,
      },
      spatialTick: 0,
      maxSpd22: new Float32Array(22),
      spdEpoch22,
      sepX22: new Float32Array(22),
      sepZ22: new Float32Array(22),
      avoidScale22,
      sepEpoch22,
      defRoleTx22: new Float32Array(22),
      defRoleTz22: new Float32Array(22),
      defRoleYaw22: new Float32Array(22),
      defRoleFlags22: new Uint8Array(22),
      defRoleEpoch22,
      prevSprint22: new Uint8Array(22),
    };
    _carrierSteerCacheByRt.set(rt, c);
  }
  return c;
}
const _scratchCarrierWeights: AttackingWeights = {
  verticality: 1.0,
  probePatience: 1.0,
  pausaBias: 1.0,
  switchBias: 1.0,
  cutbackBias: 1.0,
  dribbleAggression: 1.0,
  shotHunger: 1.0,
  rushIntensity: 1.0,
  composureScale: 1.0,
};
const _scratchFinish: FinishingDecision = {
  shouldShoot: false,
  action: ActionType.SHOOT,
  aimX: 1,
  aimZ: 0,
  power: 0.65,
  shootUtil: 0,
  xg: 0,
};

function findPlayerByIdZeroGC(players: readonly PlayerState[], id: string | null): PlayerState | null {
  if (!id) return null;
  for (let i = 0; i < players.length; i++) {
    if (players[i].id === id) return players[i];
  }
  return null;
}

let _liveTickActive = false;
let _liveHighFreq120Hz = false;
let _liveCoordTick = 0;
let _liveSteerCache: CarrierSteerSubframeCache | null = null;
let _liveScoringPurpose22: Uint8Array | null = null;
let _liveHomeClaimantId: string | null = null;
let _liveAwayClaimantId: string | null = null;
let _liveOwnerId: string | null = null;
let _liveOwnerTeam: TeamSide | null = null;
let _liveOwnerHoldingBall = false;
let _liveOwnerInBuildUp = false;
let _liveOwnerPressed = false;
let _liveOwnerX = 0;
let _liveOwnerZ = 0;
let _liveOwnerLeadX = 0;
let _liveOwnerLeadZ = 0;
let _liveBallX = 0;
let _liveBallZ = 0;
let _liveBallCrowdTotal = 0;
let _liveHomeClosestBallDist = 99;
let _liveAwayClosestBallDist = 99;
let _liveIsCorner = false;
let _liveIsGoalKick = false;
let _liveGoalKickTeam: TeamSide | null = null;
let _liveTargetReceiverId: string | null = null;
let _tmCountHome = 0;
let _tmCountAway = 0;
const _tmFutX = new Float32Array(22);
const _tmFutZ = new Float32Array(22);
const _tmPosX = new Float32Array(22);
const _tmPosZ = new Float32Array(22);
const _tmIndex = new Int32Array(22);
const _tmPriority = new Uint8Array(22);
const _tmRef: (PlayerState | null)[] = new Array(22).fill(null);

// Zero-GC Per-Tick Team Target De-Confliction & Juego de Posicion 5-Lane Occupancy Buffers
let _claimedCountHome = 0;
let _claimedCountAway = 0;
const _claimedTx = new Float32Array(22);
const _claimedTz = new Float32Array(22);
const _claimedIntent = new Uint8Array(22);
const _claimedRole = new Uint8Array(22);
const _claimedIsPriority = new Uint8Array(22);

function getVerticalLaneIdx5(z: number): number {
  const norm = z / PITCH_HALF_W; // -1..+1
  if (norm < -0.60) return 0; // Left Flank
  if (norm < -0.20) return 1; // Left Half-Space
  if (norm <= 0.20) return 2; // Center Corridor
  if (norm <= 0.60) return 3; // Right Half-Space
  return 4; // Right Flank
}

function getLaneCenterZ5(lane: number): number {
  switch (lane) {
    case 0: return -PITCH_HALF_W * 0.78;
    case 1: return -PITCH_HALF_W * 0.40;
    case 2: return 0;
    case 3: return PITCH_HALF_W * 0.40;
    default: return PITCH_HALF_W * 0.78;
  }
}

function encodeTacticalIntentCode(intent: TacticalIntent): number {
  switch (intent) {
    case TacticalIntent.RUN_THROUGH: return 1;
    case TacticalIntent.COVER_ROTATION: return 2;
    case TacticalIntent.TRACK_RUNNER: return 3;
    case TacticalIntent.SUPPORT_POCKET: return 4;
    case TacticalIntent.CUT_PASS_LANE: return 5;
    case TacticalIntent.PRESS_BALL: return 6;
    default: return 0;
  }
}

function encodeRoleCode(role: PlayerRole): number {
  switch (role) {
    case PlayerRole.CB: return 1;
    case PlayerRole.FB: return 2;
    case PlayerRole.CM: return 3;
    case PlayerRole.WG: return 4;
    case PlayerRole.ST: return 5;
    default: return 0;
  }
}

const _deconflictOut = { x: 0, z: 0 };
function deconflictTeamTargetZeroGC(
  p: PlayerState,
  tx: number,
  tz: number,
  isPrimaryBallActor: boolean
): { x: number; z: number } {
  const isHome = p.team === TeamSide.HOME;
  const baseOff = isHome ? 0 : 11;
  const count = isHome ? _claimedCountHome : _claimedCountAway;
  const myIntentCode = encodeTacticalIntentCode(p.tacticalIntent);
  const myRoleCode = encodeRoleCode(p.role);
  const dir = getAttackDir(p.team);

  let outX = tx;
  let outZ = tz;

  if (!isPrimaryBallActor) {
    // 1. Carrier Breathing Halo: supporting teammates peel into a >= 5.0m diagonal triangle, never crowd own carrier!
    if (_liveOwnerId !== null && _liveOwnerTeam === p.team && _liveOwnerId !== p.id) {
      const cdx = outX - _liveOwnerLeadX;
      const cdz = outZ - _liveOwnerLeadZ;
      const cDist = Math.hypot(cdx, cdz);
      if (cDist < 5.0) {
        const zSign = Math.abs(cdz) > 0.35 ? Math.sign(cdz) : p.pos.z >= _liveOwnerZ ? 1 : -1;
        const ux = cDist > 0.25 ? cdx / cDist : dir * 0.65;
        const uz = cDist > 0.25 ? cdz / cDist : zSign * 0.76;
        const uLen = Math.hypot(ux, uz) || 1;
        outX = clamp(_liveOwnerLeadX + (ux / uLen) * 5.2, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
        outZ = clamp(_liveOwnerLeadZ + (uz / uLen) * 5.2, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
      }
    }

    // 2. Smooth Pairwise Teammate Target De-Confliction (single deterministic pass -> zero tick-to-tick target chatter):
    for (let i = 0; i < count; i++) {
      const slot = baseOff + i;
      const ox = _claimedTx[slot];
      const oz = _claimedTz[slot];
      const sameIntent = myIntentCode !== 0 && _claimedIntent[slot] === myIntentCode;
      const bothCB = myRoleCode === 1 && _claimedRole[slot] === 1;
      const minTargetSep = bothCB
        ? 6.4
        : sameIntent
          ? 5.2
          : _claimedIsPriority[slot] === 1
            ? 4.8
            : 4.0;
      const dx = outX - ox;
      const dz = outZ - oz;
      const dSq = dx * dx + dz * dz;
      if (dSq < minTargetSep * minTargetSep) {
        const d = Math.sqrt(dSq);
        let ux: number;
        let uz: number;
        if (d > 0.65) {
          ux = dx / d;
          uz = dz / d;
        } else {
          // Stable index-based orthogonal stagger (never flips sign tick-to-tick!)
          const sideSign = p.index % 2 === 0 ? 1 : -1;
          const depthSign = p.index % 3 === 0 ? dir : -dir;
          ux = bothCB ? 0.14 * depthSign : 0.42 * depthSign;
          uz = bothCB ? 0.99 * sideSign : 0.91 * sideSign;
        }
        const pushDist = minTargetSep - d;
        outX = clamp(outX + ux * pushDist, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
        outZ = clamp(outZ + uz * pushDist, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
      }
    }

    // 2b. Live Teammate Personal-Space Target Separation (never aim onto an occupied teammate's turf!)
    if (_liveTickActive) {
      const tmBase = isHome ? 0 : 11;
      const tmEnd = tmBase + (isHome ? _tmCountHome : _tmCountAway);
      for (let k = tmBase; k < tmEnd; k++) {
        const mate = _tmRef[k];
        if (mate === null || mate === p) continue;
        const minLiveSep = myRoleCode === 1 && mate.role === PlayerRole.CB ? 3.8 : 2.6;
        const dxM = outX - _tmPosX[k];
        if (dxM >= minLiveSep || dxM <= -minLiveSep) continue;
        const dzM = outZ - _tmPosZ[k];
        if (dzM >= minLiveSep || dzM <= -minLiveSep) continue;
        if (mate.role === PlayerRole.GK) continue;
        const dSqM = dxM * dxM + dzM * dzM;
        if (dSqM < minLiveSep * minLiveSep) {
          const dM = Math.sqrt(dSqM);
          let uxM: number;
          let uzM: number;
          if (dM > 0.4) {
            uxM = dxM / dM;
            uzM = dzM / dM;
          } else {
            const sideSignM = p.index % 2 === 0 ? 1 : -1;
            uxM = 0.25 * (p.index > _tmIndex[k] ? dir : -dir);
            uzM = 0.96 * sideSignM;
          }
          const pushM = minLiveSep - dM;
          outX = clamp(outX + uxM * pushM, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
          outZ = clamp(outZ + uzM * pushM, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
        }
      }
    }

    // 3. Juego de Posicion 5-Vertical-Lane Anti-Stacking (max 2 teammates per corridor within +/-14m depth)
    const myLane = getVerticalLaneIdx5(outZ);
    let sameLaneNearby = 0;
    for (let i = 0; i < count; i++) {
      const slot = baseOff + i;
      if (getVerticalLaneIdx5(_claimedTz[slot]) === myLane && Math.abs(_claimedTx[slot] - outX) < 14.0) {
        sameLaneNearby++;
      }
    }
    if (sameLaneNearby >= 2) {
      const leftLane = myLane > 0 ? myLane - 1 : -1;
      const rightLane = myLane < 4 ? myLane + 1 : -1;
      let leftCount = leftLane >= 0 ? 0 : 99;
      let rightCount = rightLane >= 0 ? 0 : 99;
      for (let i = 0; i < count; i++) {
        const slot = baseOff + i;
        if (Math.abs(_claimedTx[slot] - outX) < 15.5) {
          const l = getVerticalLaneIdx5(_claimedTz[slot]);
          if (l === leftLane) leftCount++;
          if (l === rightLane) rightCount++;
        }
      }
      const targetLane = leftCount <= rightCount ? leftLane : rightLane;
      if (targetLane >= 0) {
        const desiredZ = getLaneCenterZ5(targetLane);
        outZ = clamp(outZ * 0.45 + desiredZ * 0.55, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
      }
    }
  }

  // Record claimed target for subsequent teammates processed in this tick
  if (count < 11) {
    const slot = baseOff + count;
    _claimedTx[slot] = outX;
    _claimedTz[slot] = outZ;
    _claimedIntent[slot] = myIntentCode;
    _claimedRole[slot] = myRoleCode;
    _claimedIsPriority[slot] = isPrimaryBallActor ? 1 : 0;
    if (isHome) _claimedCountHome++;
    else _claimedCountAway++;
  }

  _deconflictOut.x = outX;
  _deconflictOut.z = outZ;
  return _deconflictOut;
}

function pushTargetOutsideCircleZeroGC(
  target: Vec3,
  cx: number,
  cz: number,
  minDist: number,
  fallbackXBias: number,
  fallbackZSign: number
): void {
  const dx = target.x - cx;
  const dz = target.z - cz;
  const dSq = dx * dx + dz * dz;
  if (dSq < minDist * minDist) {
    const d = Math.sqrt(dSq);
    if (d > 0.06) {
      const push = minDist - d;
      target.x += (dx / d) * push + fallbackXBias * 0.2;
      target.z += (dz / d) * push;
    } else {
      target.x = cx + fallbackXBias * minDist * 0.65;
      target.z = cz + fallbackZSign * minDist * 0.85;
    }
  }
}

function applyDefensiveNonPresserBallStandoffZeroGC(
  p: PlayerState,
  target: Vec3,
  teamHasBall: boolean,
  prPrimaryId: string | null,
  icPrimaryId: string | null,
  state: MatchEngineState,
  rt?: AIBrainRuntime
): void {
  const dir = getAttackDir(p.team);
  const zFallbackSign = p.index % 2 === 0 ? 1 : -1;
  const teamClaimantId = p.team === TeamSide.HOME ? _liveHomeClaimantId : _liveAwayClaimantId;
  // On loose balls, strictly ONLY the single team claimant (or interceptor if no claimant) is allowed inside the ball zone!
  const isPrimaryBallActor =
    _liveOwnerId === null
      ? p.id === (teamClaimantId ?? icPrimaryId) || p.id === _liveTargetReceiverId
      : p.id === _liveOwnerId || p.id === prPrimaryId || p.id === icPrimaryId;

  // O(1) lookup from per-tick precomputed ball crowd metrics calibrated for 142.8m x 83.8m pitch
  const pDistBall = distXZ(p.pos, state.ball.pos);
  const pIsNearBall = pDistBall < 5.6;
  const totalNearBall = Math.max(0, _liveBallCrowdTotal - (pIsNearBall ? 1 : 0));
  const teamClosestBallDist =
    p.team === TeamSide.HOME ? _liveHomeClosestBallDist : _liveAwayClosestBallDist;
  const hasCloserSameTeamNearBall =
    teamClosestBallDist < 5.6 && pDistBall > teamClosestBallDist + 0.08;

  const prHalo = rt ? getTeamPressing(rt, p.team) : null;
  const isSecondarySqueezer =
    !teamHasBall &&
    (prHalo ? p.id === prHalo.secondaryId : p.tacticalIntent === TacticalIntent.CUT_PASS_LANE);
  const crowdExpandedHalo =
    _liveOwnerId === null
      ? isSecondarySqueezer
        ? 4.2
        : totalNearBall >= 2
          ? 7.2
          : 5.6
      : isSecondarySqueezer
        ? 4.4
        : totalNearBall >= 2
          ? 7.4
          : 5.8;

  // 0. Opponent distance lock while GK OR Throw-In Taker holds the ball (IFAB Laws 12 & 15)!
  if (_liveOwnerId !== null && _liveOwnerHoldingBall && _liveOwnerTeam !== p.team) {
    const isThrowRestartNow = state.activeRestart?.type === RestartType.THROW_IN;
    if (isThrowRestartNow) {
      const inwardThrowSign = -Math.sign(_liveOwnerZ || 1);
      pushTargetOutsideCircleZeroGC(target, _liveOwnerX, _liveOwnerZ, 4.4, -dir, inwardThrowSign);
      if (PITCH_HALF_W - Math.abs(target.z) < 3.8) {
        target.z = Math.sign(_liveOwnerZ || 1) * (PITCH_HALF_W - 3.9);
      }
    } else {
      pushTargetOutsideCircleZeroGC(
        target,
        _liveOwnerX,
        _liveOwnerZ,
        10.5,
        -dir,
        zFallbackSign
      );
      if (p.role !== PlayerRole.GK) {
        const ownerDir = _liveOwnerTeam === TeamSide.HOME ? 1 : -1;
        const ownerGoalX = -ownerDir * PITCH_HALF_L;
        if (
          (target.x - ownerGoalX) * ownerDir < PENALTY_BOX_DEPTH + 1.8 &&
          Math.abs(target.z) < PENALTY_BOX_WIDTH * 0.5 + 1.5
        ) {
          target.x = ownerGoalX + ownerDir * (PENALTY_BOX_DEPTH + 2.0);
        }
      }
    }
  }

  // 1. Out-of-possession non-presser ball-standoff: allow unblocked defender within 4.5m of loose pass to step in & cut out through-balls!
  const canStepInOnLoosePass =
    _liveOwnerId === null &&
    pDistBall < 4.5 &&
    !hasCloserSameTeamNearBall &&
    Math.hypot(state.ball.vel.x, state.ball.vel.z) < 15.5;
  if (!teamHasBall && !isPrimaryBallActor && !canStepInOnLoosePass) {
    pushTargetOutsideCircleZeroGC(
      target,
      state.ball.pos.x,
      state.ball.pos.z,
      crowdExpandedHalo,
      -dir,
      zFallbackSign
    );
  }

  // 2. In-possession ball-carrier standoff: teammates spread into wide lanes & forward runs —
  //    EXCEPT 1-2 closest midfield/rhombus helpers offering crisp 5.6-6.2m angled outlets when carrier is pressed or building up!
  if (_liveOwnerId !== null && _liveOwnerId !== p.id && _liveOwnerTeam === p.team) {
    let isPressedBuildUpHelper = false;
    if ((_liveOwnerPressed || _liveOwnerInBuildUp) && p.role !== PlayerRole.GK) {
      const slot = p.team === TeamSide.HOME ? p.index : 11 + p.index;
      if (rt) {
        const rSlots =
          p.team === TeamSide.HOME ? rt.creativity.rhombusHomeSlot22 : rt.creativity.rhombusAwaySlot22;
        if (rSlots[0] === slot || rSlots[1] === slot || rSlots[2] === slot) {
          isPressedBuildUpHelper = true;
        }
      }
      if (
        !isPressedBuildUpHelper &&
        (p.shirtNumber === 6 || p.shirtNumber === 8 || p.shirtNumber === 10 || p.role === PlayerRole.FB) &&
        Math.hypot(p.pos.x - _liveOwnerX, p.pos.z - _liveOwnerZ) < 13.5 &&
        totalNearBall < 3
      ) {
        isPressedBuildUpHelper = true;
      }
    }
    const carrierHalo = isPressedBuildUpHelper
      ? (_liveOwnerPressed ? 5.6 : 6.2)
      : Math.max(7.2, crowdExpandedHalo);
    const inwardCarrierZSign =
      Math.abs(_liveOwnerZ) > PITCH_HALF_W - 10.0 ? -Math.sign(_liveOwnerZ || 1) : zFallbackSign;
    pushTargetOutsideCircleZeroGC(target, _liveOwnerX, _liveOwnerZ, carrierHalo, -dir * 0.35, inwardCarrierZSign);
    pushTargetOutsideCircleZeroGC(
      target,
      _liveOwnerLeadX,
      _liveOwnerLeadZ,
      isPressedBuildUpHelper ? 5.6 : 6.8,
      -dir * 0.25,
      inwardCarrierZSign
    );
    // Clear forward dribbling corridor so teammates never stand stationary directly in the carrier's path!
    const leadDx = _liveOwnerLeadX - _liveOwnerX;
    const leadDz = _liveOwnerLeadZ - _liveOwnerZ;
    const leadLen = Math.hypot(leadDx, leadDz);
    if (leadLen > 0.25) {
      const cUx = leadDx / leadLen;
      const cUz = leadDz / leadLen;
      const relTx = target.x - _liveOwnerX;
      const relTz = target.z - _liveOwnerZ;
      const along = relTx * cUx + relTz * cUz;
      const perp = -relTx * cUz + relTz * cUx;
      if (along > -0.5 && along < 9.5 && Math.abs(perp) < 3.4) {
        const pushSide = Math.abs(perp) > 0.15 ? Math.sign(perp) : inwardCarrierZSign;
        const neededLat = 3.6 - Math.abs(perp);
        target.x = clamp(target.x - cUz * pushSide * neededLat, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
        target.z = clamp(target.z + cUx * pushSide * neededLat, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
        p.settledAtTarget = false;
      }
    }
  }

  // 3. Loose-ball & incoming-pass strict single-claimant standoff + hard anti-clumping when >= 2 players already near ball!
  if (
    (_liveOwnerId === null && !isPrimaryBallActor) ||
    (!isPrimaryBallActor && (hasCloserSameTeamNearBall || totalNearBall >= 2))
  ) {
    const bvx = state.ball.vel.x;
    const bvz = state.ball.vel.z;
    const bSpd = Math.hypot(bvx, bvz);
    if (_liveOwnerId === null && bSpd > 2.2) {
      // Push non-claimants LATERALLY perpendicular to the pass ray so they NEVER run parallel on the same line in front of the ball!
      const ux = bvx / bSpd;
      const uz = bvz / bSpd;
      const rx = p.pos.x - state.ball.pos.x;
      const rz = p.pos.z - state.ball.pos.z;
      const latSign = -rx * uz + rz * ux >= 0 ? 1 : -1;
      const perpX = -uz * latSign;
      const perpZ = ux * latSign;
      pushTargetOutsideCircleZeroGC(
        target,
        state.ball.pos.x,
        state.ball.pos.z,
        crowdExpandedHalo,
        perpX,
        perpZ
      );
    } else {
      pushTargetOutsideCircleZeroGC(
        target,
        state.ball.pos.x,
        state.ball.pos.z,
        crowdExpandedHalo,
        teamHasBall ? dir * 0.45 : -dir * 0.35,
        zFallbackSign
      );
    }
    if (_liveOwnerId === null) {
      const landingRef =
        state.ball.headerInterceptPos || state.ball.aerialLandingPos || state.ball.pos;
      pushTargetOutsideCircleZeroGC(target, landingRef.x, landingRef.z, 4.4, teamHasBall ? dir * 0.35 : -dir * 0.25, zFallbackSign);
    }
  }

  // 4. Attacking Offside Brain Clamp: allow forward runners & attackers to push up onto the shoulder of the defensive line!
  if (
    rt &&
    teamHasBall &&
    p.id !== _liveOwnerId &&
    p.id !== state.ball.targetReceiverId &&
    p.role !== PlayerRole.GK &&
    p.tacticalIntent !== TacticalIntent.RUN_THROUGH &&
    p.tacticalIntent !== TacticalIntent.OVERLAP_RUN &&
    p.role !== PlayerRole.ST &&
    p.role !== PlayerRole.WG &&
    p.shirtNumber !== 10
  ) {
    const liveOffsideX = p.team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
    if (Math.abs(liveOffsideX) > 0.01) {
      const onsideCapAtt = clamp(liveOffsideX * dir - 0.25, -14.0, PITCH_HALF_L - 4.0);
      if (target.x * dir > onsideCapAtt) {
        target.x = onsideCapAtt * dir;
      }
    }
  }

  // 5. Real-Soccer Open-Play Penalty-Area Spacing Cap (Eliminate kids-soccer crowding inside the PK area!)
  if (p.role !== PlayerRole.GK && state.activeRestart?.type !== RestartType.CORNER) {
    const ownGoalX = -dir * PITCH_HALF_L;
    const oppGoalX = dir * PITCH_HALF_L;
    const boxHalfW = PENALTY_BOX_WIDTH * 0.5;
    const ballDistOwn = (state.ball.pos.x - ownGoalX) * dir;
    const ballDistOpp = (oppGoalX - state.ball.pos.x) * dir;

    // 5a. Defending Own Penalty Area: only structured defenders (CB #4/#5, ball-side FB, holding #6) enter own box
    // and ONLY when the ball is genuinely threatening the defensive third! Attackers/mids ALWAYS stay outside the box!
    const targetDistOwn = (target.x - ownGoalX) * dir;
    if (targetDistOwn < PENALTY_BOX_DEPTH + 0.6 && Math.abs(target.z) < boxHalfW + 0.8) {
      const isStructuredOwnBoxDefender =
        p.role === PlayerRole.CB ||
        p.shirtNumber === 6 ||
        (p.role === PlayerRole.FB && Math.sign(p.pos.z || 1) === Math.sign(state.ball.pos.z || 1));
      const ballThreateningOwnBox = ballDistOwn <= PENALTY_BOX_DEPTH + 6.5;
      if (!isPrimaryBallActor && (!ballThreateningOwnBox || !isStructuredOwnBoxDefender)) {
        target.x = ownGoalX + dir * (PENALTY_BOX_DEPTH + 2.2);
      }
    }

    // 5b. Attacking Opponent Penalty Area: cap open-play box presence to ST #9, far-side WG, and #10 when ball is in attacking third;
    // CBs, FBs, #6, #8 hold the edge of the box / midfield for cutbacks & rest-defense!
    const targetDistOpp = (oppGoalX - target.x) * dir;
    if (
      teamHasBall &&
      !isPrimaryBallActor &&
      p.id !== state.ball.targetReceiverId &&
      targetDistOpp < PENALTY_BOX_DEPTH + 0.4 &&
      Math.abs(target.z) < boxHalfW + 0.6
    ) {
      const isStructuredOppBoxAttacker =
        p.role === PlayerRole.ST ||
        p.shirtNumber === 10 ||
        (p.role === PlayerRole.WG && Math.sign(p.pos.z || 1) !== Math.sign(state.ball.pos.z || 1));
      const ballInAttackingThird = ballDistOpp <= PENALTY_BOX_DEPTH + 15.0;
      if (!ballInAttackingThird || !isStructuredOppBoxAttacker) {
        target.x = oppGoalX - dir * (PENALTY_BOX_DEPTH + 2.0);
      }
    }
  }

  // 6. Active Goal Kick Live Safety Lock: NO opponent may ever enter the kicking team's penalty area before the kick!
  if (
    state.activeRestart &&
    state.activeRestart.type === RestartType.GOAL_KICK &&
    p.team !== state.activeRestart.team &&
    p.role !== PlayerRole.GK
  ) {
    const kickDir = getAttackDir(state.activeRestart.team);
    const kickGoalX = -kickDir * PITCH_HALF_L;
    if (
      (target.x - kickGoalX) * kickDir < PENALTY_BOX_DEPTH + 2.4 &&
      Math.abs(target.z) < PENALTY_BOX_WIDTH * 0.5 + 1.8
    ) {
      target.x = kickGoalX + kickDir * (PENALTY_BOX_DEPTH + 2.8);
    }
  }

  // 7. Universal Teammate-to-Teammate Separation & Macro Pitch Spread (calibrated for 171.38m x 100.53m pitch — wide spread with high awareness!)
  if (_liveTickActive && p.role !== PlayerRole.GK && !isPrimaryBallActor && state.activeRestart?.type !== RestartType.CORNER) {
    const inEitherBoxZone = Math.abs(target.x) > PITCH_HALF_L - PENALTY_BOX_DEPTH - 2.0 && Math.abs(target.z) < PENALTY_BOX_WIDTH * 0.52;
    const minMateSep = inEitherBoxZone ? 5.2 : 9.8;
    const minMateSepSq = minMateSep * minMateSep;
    const isBacklineRole = p.role === PlayerRole.CB || p.role === PlayerRole.FB;
    const isWideRole = p.role === PlayerRole.WG || p.role === PlayerRole.FB;

    for (let m = 0; m < state.players.length; m++) {
      const mate = state.players[m];
      if (
        mate.team !== p.team ||
        mate.id === p.id ||
        mate.role === PlayerRole.GK ||
        isPlayerSentOff(state, mate.id)
      ) {
        continue;
      }
      const mateIsHuman = !state.aiAutoPlayActive && mate.id === state.controlledPlayerId;
      const useMateTarget =
        !mateIsHuman &&
        mate.index < p.index &&
        (mate.aiTargetPos.x !== 0 || mate.aiTargetPos.z !== 0);
      const refX = useMateTarget ? mate.aiTargetPos.x : mate.pos.x;
      const refZ = useMateTarget ? mate.aiTargetPos.z : mate.pos.z;

      const dx = target.x - refX;
      const dz = target.z - refZ;
      const dSq = dx * dx + dz * dz;
      if (dSq < minMateSepSq) {
        const d = Math.sqrt(dSq);
        const outwardFallback = Math.abs(target.z) < 16.0 ? (p.anchorZ * dir >= 0 ? 1 : -1) : zFallbackSign;
        const latSign = Math.abs(dz) > 0.08 ? (dz >= 0 ? 1 : -1) : outwardFallback;
        const depthBias = p.anchorX >= mate.anchorX ? dir : -dir;
        if (!teamHasBall && isBacklineRole && (mate.role === PlayerRole.CB || mate.role === PlayerRole.FB)) {
          // Fan out defensive backline laterally across pitch width while holding horizontal offside-line cohesion
          const push = minMateSep - d;
          target.z += latSign * push * 0.90;
          if (d > 0.06) target.x += (dx / d) * push * 0.14;
        } else if (isWideRole && Math.abs(target.z) < PITCH_HALF_W * 0.68) {
          // Wide players naturally peel out into wide flanks rather than bunching centrally
          const push = minMateSep - d;
          const wideSign = p.anchorZ * dir >= 0 ? 1 : -1;
          target.z += wideSign * push * 0.85;
          target.x += depthBias * push * 0.42;
        } else if (d > 0.06) {
          const push = minMateSep - d;
          target.x += (dx / d) * push * 0.78 + depthBias * push * 0.28;
          target.z += (dz / d) * push * 0.86;
        } else {
          target.x += depthBias * minMateSep * 0.52;
          target.z += latSign * minMateSep * 0.86;
        }
      }
    }
  }

  // 8. Out-of-Possession Midfield Non-Presser Opponent Cushion (stops non-pressers gliding chest-to-chest while keeping pressure compact)
  if (_liveTickActive && !teamHasBall && p.role !== PlayerRole.GK && !isPrimaryBallActor && p.id !== prPrimaryId && p.id !== icPrimaryId) {
    const ownGoalX = -dir * PITCH_HALF_L;
    const distOwnGoal = (target.x - ownGoalX) * dir;
    const minOppCushion = distOwnGoal > 26.0 ? 1.85 : 1.35;
    const minOppCushionSq = minOppCushion * minOppCushion;

    for (let o = 0; o < state.players.length; o++) {
      const opp = state.players[o];
      if (
        opp.team === p.team ||
        opp.role === PlayerRole.GK ||
        opp.id === _liveOwnerId ||
        isPlayerSentOff(state, opp.id)
      ) {
        continue;
      }
      const dx = target.x - opp.pos.x;
      const dz = target.z - opp.pos.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < minOppCushionSq) {
        const d = Math.sqrt(dSq);
        if (d > 0.06) {
          const push = minOppCushion - d;
          target.x += (dx / d) * push * 0.72 - dir * push * 0.28;
          target.z += (dz / d) * push;
        } else {
          target.x = opp.pos.x - dir * minOppCushion * 0.85;
          target.z = opp.pos.z + zFallbackSign * minOppCushion * 0.55;
        }
      }
    }
  }

  target.x = clamp(target.x, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
  target.z = clamp(target.z, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
}

function maybeRaiseHandCallingForBallZeroGC(
  p: PlayerState,
  owner: PlayerState | null,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  forceIfVeryAlone: boolean
): void {
  if (
    state.phase !== MatchPhase.LIVE ||
    state.activeRestart !== null ||
    state.stats.halfClockSeconds < 0.40
  ) {
    return;
  }
  if (!owner || owner.team !== p.team || owner.id === p.id) return;
  if (p.callForBallTimer > 0.05 || p.runCooldownTimer > 0) return;

  const dir = getAttackDir(p.team);
  const inBoxCrossExpect =
    owner.pos.x * dir > PITCH_HALF_L - 56.0 &&
    Math.abs(owner.pos.z) > 14.5 &&
    p.pos.x * dir > PITCH_HALF_L - 38.0 &&
    Math.abs(p.pos.z) < 22.5;

  // Never raise hand while standing, walking slowly, or reversing direction into a U-turn
  if (p.brakingCutTimer > 0) return;
  const pSpdSq = p.vel.x * p.vel.x + p.vel.z * p.vel.z;
  const minCallSpd = inBoxCrossExpect ? 3.55 : 4.05;
  if (pSpdSq < minCallSpd * minCallSpd) return;
  if (p.vel.x * p.accel.x + p.vel.z * p.accel.z < -1.5) return;
  if (p.aiTargetPos) {
    const tdx = p.aiTargetPos.x - p.pos.x;
    const tdz = p.aiTargetPos.z - p.pos.z;
    if (tdx * tdx + tdz * tdz > 1.0 && p.vel.x * tdx + p.vel.z * tdz <= 0) return;
  }

  const dCarrier = distXZ(p.pos, owner.pos);
  const maxCallDist = inBoxCrossExpect ? 58.0 : 64.0;
  if (dCarrier < 6.5 || dCarrier > maxCallDist) return;

  const forwardGain = (p.pos.x - owner.pos.x) * dir;
  const ownerInBuildUp =
    owner.pos.x * dir < -8.0 ||
    owner.role === PlayerRole.GK ||
    owner.role === PlayerRole.CB ||
    owner.role === PlayerRole.FB;
  const lateralAngleGap = Math.abs(p.pos.z - owner.pos.z);

  // Measure openness & check if carrier is under immediate opponent pressure
  let nearestOppDistSq = 9999;
  let ownerOppDistSq = 9999;
  let teamWavingCount = 0;
  for (let i = 0; i < state.players.length; i++) {
    const other = state.players[i];
    if (other.team === p.team) {
      if (other.callForBallTimer > 0.05) {
        teamWavingCount++;
      }
      continue;
    }
    if (other.role === PlayerRole.GK || isPlayerSentOff(state, other.id)) continue;
    const ox = other.pos.x - p.pos.x;
    const oz = other.pos.z - p.pos.z;
    const dSq = ox * ox + oz * oz;
    if (dSq < nearestOppDistSq) nearestOppDistSq = dSq;

    const cx = other.pos.x - owner.pos.x;
    const cz = other.pos.z - owner.pos.z;
    const cSq = cx * cx + cz * cz;
    if (cSq < ownerOppDistSq) ownerOppDistSq = cSq;
  }

  const ownerUnderPressure = ownerOppDistSq < 6.8 * 6.8;
  const maxSimultaneousCallers = inBoxCrossExpect
    ? 3
    : owner.pos.x * dir > 10.0 || ownerUnderPressure
      ? 2
      : 1;
  if (teamWavingCount >= maxSimultaneousCallers) return;

  const rushingForward =
    p.isSprinting ||
    p.tacticalIntent === TacticalIntent.RUN_THROUGH ||
    p.tacticalIntent === TacticalIntent.OVERLAP_RUN;
  const hungryThroughSprint =
    (p.tacticalIntent === TacticalIntent.RUN_THROUGH ||
      p.tacticalIntent === TacticalIntent.OVERLAP_RUN ||
      (p.isSprinting && p.vel.x * dir > 2.2)) &&
    forwardGain >= 1.1;

  const validPressedOutlet =
    ownerUnderPressure &&
    ownerInBuildUp &&
    p.pos.x * dir >= -44.0 &&
    (forwardGain >= 2.0 || (lateralAngleGap >= 8.5 && forwardGain >= -2.5));
  const validAttackCall =
    hungryThroughSprint ||
    inBoxCrossExpect ||
    (rushingForward && p.pos.x * dir >= -10.0 && forwardGain >= 2.5);
  if (!validPressedOutlet && !validAttackCall) return;

  // Allow runners on or pushing slightly across the offside shoulder to still raise their hand
  const liveOffsideX = p.team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
  if (Math.abs(liveOffsideX) > 0.01 && p.pos.x * dir > liveOffsideX * dir + 1.35) return;

  const minOpenDist = inBoxCrossExpect ? 2.4 : hungryThroughSprint ? 3.8 : 4.6;
  const veryAlone = nearestOppDistSq >= minOpenDist * minOpenDist;
  const leadProbeX = clamp(p.pos.x + dir * (hungryThroughSprint ? 5.6 : 0), -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
  const openInSpace =
    veryAlone &&
    ((forceIfVeryAlone && (hungryThroughSprint || inBoxCrossExpect)) ||
      inBoxCrossExpect ||
      validPressedOutlet ||
      (hungryThroughSprint && sampleCachedPPCF(leadProbeX, p.pos.z, p.team, rt) > 0.38) ||
      (rushingForward && nearestOppDistSq >= 5.2 * 5.2 && sampleCachedPPCF(p.pos.x, p.pos.z, p.team, rt) > 0.45));

  if (openInSpace) {
    const callDur = inBoxCrossExpect ? 1.05 : hungryThroughSprint ? 0.98 : 0.84;
    const armSide = p.pos.z >= owner.pos.z ? -1 : 1;
    p.callForBallTimer = callDur;
    p.runCooldownTimer = inBoxCrossExpect
      ? 2.6 + (p.index % 3) * 0.45
      : 4.0 + (p.index % 4) * 0.55;
    p.callArmSide = armSide;
    p.gestureType = inBoxCrossExpect
      ? BodyGestureType.ASK_BALL_TO_FEET
      : hungryThroughSprint || (rushingForward && forwardGain >= 2.8)
        ? BodyGestureType.POINT_RUN_IN_BEHIND
        : BodyGestureType.ASK_BALL_TO_FEET;
    p.gestureTimer = callDur;
    p.gestureDuration = callDur;
    p.gestureHandSide = armSide;
  }
}

function updateFacingSmooth(p: PlayerState, desiredAngle: number, dt: number): void {
  stepPelvisHeadingTorque(p, desiredAngle, Math.hypot(p.vel.x, p.vel.z), dt, false);
}

function steerAI(
  p: PlayerState,
  tx: number,
  tz: number,
  sprint: boolean,
  teamMult: number,
  dt: number,
  urgent = false,
  desiredPelvisYawOverride?: number,
  onWork?: (player: PlayerState, workJ: number) => void,
  clockSec = 0,
  allowMicroStep = false,
  _protectAttackingCurve = false
): void {
  // Universal Real-Soccer Open-Play Penalty-Box Quota & Goal Kick Exclusion Gate:
  // Prevents kids-soccer 8-11 player crowding inside the PK area across ALL AI steering branches.
  if (_liveTickActive && p.role !== PlayerRole.GK) {
    const dir = getAttackDir(p.team);
    const boxHalfW = PENALTY_BOX_WIDTH * 0.5;
    if (_liveIsGoalKick && _liveGoalKickTeam !== null && p.team !== _liveGoalKickTeam) {
      const kickDir = getAttackDir(_liveGoalKickTeam);
      const kickGoalX = -kickDir * PITCH_HALF_L;
      if (
        (tx - kickGoalX) * kickDir < PENALTY_BOX_DEPTH + 2.5 &&
        Math.abs(tz) < boxHalfW + 1.8
      ) {
        tx = kickGoalX + kickDir * (PENALTY_BOX_DEPTH + 2.8);
      }
    } else if (!_liveIsCorner) {
      const ownGoalX = -dir * PITCH_HALF_L;
      const oppGoalX = dir * PITCH_HALF_L;
      const isHome = p.team === TeamSide.HOME;
      const teamClaimant = isHome ? _liveHomeClaimantId : _liveAwayClaimantId;
      const isPrimaryBallActor =
        p.id === _liveOwnerId || p.id === teamClaimant || p.id === _liveTargetReceiverId;

      // Own Penalty Area Discipline: CBs (#4/#5), ball-side FB, AND during wide cross threat far-side FB & #6
      // position inside own PK area waiting to defend crosses; #8, #10, WGs, ST hold outside the D/box!
      const targetDistOwn = (tx - ownGoalX) * dir;
      if (!isPrimaryBallActor && targetDistOwn < PENALTY_BOX_DEPTH + 0.6 && Math.abs(tz) < boxHalfW + 0.8) {
        const ballDistOwn = (_liveBallX - ownGoalX) * dir;
        const wideCrossBuildThreat = ballDistOwn <= 58.0 && Math.abs(_liveBallZ) > 15.0;
        const ballThreateningBox = ballDistOwn <= PENALTY_BOX_DEPTH + 5.5 || wideCrossBuildThreat;
        const isBallSideFB =
          p.role === PlayerRole.FB && Math.sign(p.pos.z || 1) === Math.sign(_liveBallZ || 1);
        const isFarSideCrossCoverFB = p.role === PlayerRole.FB && wideCrossBuildThreat;
        const isAllowedOwnBoxDefender =
          p.role === PlayerRole.CB ||
          isBallSideFB ||
          isFarSideCrossCoverFB ||
          (p.shirtNumber === 6 && (ballDistOwn <= PENALTY_BOX_DEPTH + 4.0 || wideCrossBuildThreat));
        if (!ballThreateningBox || !isAllowedOwnBoxDefender) {
          tx = ownGoalX + dir * (PENALTY_BOX_DEPTH + 2.4);
        }
      }

      // Opponent Penalty Area Discipline: allow #9 ST, far-side WG, #10, and late-arriving #8
      // to enter & wait in the box early whenever play enters crossing or attacking zones.
      const targetDistOpp = (oppGoalX - tx) * dir;
      if (!isPrimaryBallActor && targetDistOpp < PENALTY_BOX_DEPTH + 0.4 && Math.abs(tz) < boxHalfW + 0.6) {
        const ballDistOpp = (oppGoalX - _liveBallX) * dir;
        const wideCrossAttackZone = ballDistOpp <= 58.0 && Math.abs(_liveBallZ) > 14.5;
        const ballInAttackingZone = ballDistOpp <= PENALTY_BOX_DEPTH + 26.0 || wideCrossAttackZone;
        const isFarSideWG =
          p.role === PlayerRole.WG &&
          Math.abs(_liveBallZ) > 6.0 &&
          Math.sign(p.pos.z || 1) !== Math.sign(_liveBallZ || 1);
        const isAllowedOppBoxAttacker =
          p.role === PlayerRole.ST ||
          isFarSideWG ||
          p.shirtNumber === 10 ||
          (p.shirtNumber === 8 && (wideCrossAttackZone || (ballDistOpp <= PENALTY_BOX_DEPTH + 16.0 && Math.abs(_liveBallZ) > 9.5)));
        if (!ballInAttackingZone || !isAllowedOppBoxAttacker) {
          tx = oppGoalX - dir * (PENALTY_BOX_DEPTH + 2.2);
        }
      }
      // Pre-Steering Team Target De-Confliction & Juego de Posicion 5-Lane Anti-Crowding Pass:
      // Stops teammates from sprinting to the exact same destination or colliding into own ball carrier.
      const deconflicted = deconflictTeamTargetZeroGC(p, tx, tz, isPrimaryBallActor);
      tx = deconflicted.x;
      tz = deconflicted.z;
    }
  }

  p.aiTargetPos.x = tx;
  p.aiTargetPos.y = 0;
  p.aiTargetPos.z = tz;

  const dx = tx - p.pos.x;
  const dz = tz - p.pos.z;
  const dist = Math.hypot(dx, dz);

  // Active grounded proactive footwork during open play: instead of freezing dead still or spinning in place,
  // players constantly glide/shuffle sideways with hips & head watching the ball and nearby threats!
  const openPlayOutfieldAlive = _liveTickActive && p.role !== PlayerRole.GK;
  const inKickFollowThrough = p.kickTimer > 0.06 || p.headerTimer > 0.06;
  const isDirectBallPointChase =
    p.id === _liveOwnerId ||
    p.id === (p.team === TeamSide.HOME ? _liveHomeClaimantId : _liveAwayClaimantId) ||
    p.id === _liveTargetReceiverId;
  const targetNearBall = Math.hypot(tx - _liveBallX, tz - _liveBallZ) < 4.5;
  const isBallFocused = isDirectBallPointChase || targetNearBall;
  let hasCloseTeammate = false;
  if (_liveTickActive && openPlayOutfieldAlive && !urgent && dist < 1.65 && !isBallFocused && !inKickFollowThrough) {
    const isHomeCheck = p.team === TeamSide.HOME;
    const baseOffCheck = isHomeCheck ? 0 : 11;
    const endOffCheck = baseOffCheck + (isHomeCheck ? _tmCountHome : _tmCountAway);
    for (let k = baseOffCheck; k < endOffCheck; k++) {
      if (_tmRef[k] === p) continue;
      const dxC = p.pos.x - _tmPosX[k];
      if (dxC >= 2.4 || dxC <= -2.4) continue;
      const dzC = p.pos.z - _tmPosZ[k];
      if (dzC >= 2.4 || dzC <= -2.4) continue;
      if (dxC * dxC + dzC * dzC < 5.76) {
        hasCloseTeammate = true;
        break;
      }
    }
  }
  if (
    !hasCloseTeammate &&
    !isBallFocused &&
    !inKickFollowThrough &&
    ((!urgent && allowMicroStep && !openPlayOutfieldAlive && dist < 0.34) ||
      (openPlayOutfieldAlive && !urgent && dist < 1.65))
  ) {
    if (openPlayOutfieldAlive) {
      p.settledAtTarget = false;
      p.isSprinting = false;
      const bDx = _liveBallX - p.pos.x;
      const bDz = _liveBallZ - p.pos.z;
      const bDist = Math.hypot(bDx, bDz);
      const toBallYaw = bDist > 0.12 ? Math.atan2(bDz, bDx) : p.pelvisYaw;
      const attSign = p.team === TeamSide.HOME ? 1 : -1;
      // Meaningful football pocket reading (ZERO 1D left-right cricket pendulum swaying!):
      // Players track tactical depth & diagonal passing-lane openness smoothly while keeping pelvis calm
      // and watching the ball primarily via head turns.
      const pocketPhaseA = clockSec * 0.34 + p.index * 2.17 + _liveBallX * 0.045;
      const pocketPhaseB = clockSec * 0.27 + p.index * 1.61 + _liveBallZ * 0.055;
      const depthRead = Math.cos(pocketPhaseA) * 0.72 + attSign * clamp((_liveBallX * attSign) * 0.015, -0.35, 0.45);
      const laneRead = Math.sin(pocketPhaseB) * 0.52;
      const pocketX = clamp(tx + depthRead, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
      const pocketZ = clamp(tz + laneRead, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
      const pdx = pocketX - p.pos.x;
      const pdz = pocketZ - p.pos.z;
      const pDist = Math.hypot(pdx, pdz);
      // Keep pelvis calm within ±52 deg of ball so head turns (±76 deg) track the ball cleanly without body spinning!
      let holdYaw = desiredPelvisYawOverride !== undefined ? desiredPelvisYawOverride : toBallYaw;
      const relToCurPelvis = wrapAngle(holdYaw - p.pelvisYaw);
      if (Math.abs(relToCurPelvis) < 0.42 && pDist < 0.75) {
        holdYaw = wrapAngle(p.pelvisYaw + relToCurPelvis * 0.35);
      }
      if (pDist > 0.14) {
        const pocketStage = pDist > 0.62 ? LocomotionStage.BRISK_WALK : LocomotionStage.SLOW_WALK;
        const stageGlideSpd = stepSmoothLocomotionStageZeroGC(p, pocketStage, false, dt);
        const glideSpd = clamp(stageGlideSpd, 0.95, 2.35);
        const workJ = stepForceDrivenPlayerLocomotion(p, pdx / pDist, pdz / pDist, glideSpd, holdYaw, dt);
        if (onWork) onWork(p, workJ);
      } else {
        // Calm forward/diagonal tactical read step along pocket tangent (Stage 1 SLOW_WALK -> Stage 0 STANDING)
        const stageCalmSpd = stepSmoothLocomotionStageZeroGC(p, LocomotionStage.SLOW_WALK, false, dt);
        const driftDx = -Math.sin(pocketPhaseA) * 0.72;
        const driftDz = Math.cos(pocketPhaseB) * 0.52;
        const driftLen = Math.hypot(driftDx, driftDz) || 1;
        const workJ = stepForceDrivenPlayerLocomotion(
          p,
          driftDx / driftLen,
          driftDz / driftLen,
          Math.min(1.15, Math.max(0.75, stageCalmSpd * 0.65)),
          holdYaw,
          dt
        );
        if (onWork) onWork(p, workJ);
      }
      return;
    }
    p.settledAtTarget = true;
    p.isSprinting = false;
    const toBallYaw = Math.atan2(_liveBallZ - p.pos.z, _liveBallX - p.pos.x);
    const holdYaw = desiredPelvisYawOverride !== undefined ? desiredPelvisYawOverride : toBallYaw;
    if (dist > 0.16) {
      const stageCreep = stepSmoothLocomotionStageZeroGC(p, LocomotionStage.SLOW_WALK, false, dt);
      const creepSpeed = clamp(Math.min(dist * 3.8, stageCreep), 0.85, 2.4);
      stepForceDrivenPlayerLocomotion(p, dx / dist, dz / dist, creepSpeed, holdYaw, dt);
    } else {
      stepSmoothLocomotionStageZeroGC(p, LocomotionStage.STANDING, false, dt);
      stepForceDrivenPlayerLocomotion(p, 0, 0, 0, holdYaw, dt);
    }
    return;
  }

  if (!urgent && !isBallFocused && !openPlayOutfieldAlive && !inKickFollowThrough) {
    if (p.settledAtTarget) {
      if (dist < 0.62) {
        p.isSprinting = false;
        stepSmoothLocomotionStageZeroGC(p, LocomotionStage.STANDING, false, dt);
        stepForceDrivenPlayerLocomotion(
          p,
          0,
          0,
          0,
          desiredPelvisYawOverride !== undefined ? desiredPelvisYawOverride : p.pelvisYaw,
          dt
        );
        return;
      }
      p.settledAtTarget = false;
    } else if (dist < 0.30) {
      p.settledAtTarget = true;
      p.isSprinting = false;
      stepSmoothLocomotionStageZeroGC(p, LocomotionStage.STANDING, false, dt);
      stepForceDrivenPlayerLocomotion(
        p,
        0,
        0,
        0,
        desiredPelvisYawOverride !== undefined ? desiredPelvisYawOverride : p.pelvisYaw,
        dt
      );
      return;
    }
  } else {
    p.settledAtTarget = false;
  }

  // Intelligent Role + TacticalIntent + Urgency 8-Stage Speed Governor (0=STANDING..7=MAX_SPRINT):
  // 0=STANDING (0%), 1=WALK (13%), 2=BRISK_WALK (26%), 3=JOG (40%), 4=CRUISE_RUN (54%),
  // 5=STRIDING_RUN (69%), 6=HIGH_SPEED_RUN (85%), 7=MAX_SPRINT (100%).
  // Mirrors UEFA/Premier League GPS speed zones: Stage 7 MAX_SPRINT (~12-28%) is reserved for genuine
  // peak bursts (active ball chase, pressing carrier, breakaway through-run, emergency box recovery),
  // while tactical cover, lane-cutting, and shape shifts flow naturally across Stages 1..6.
  const mult = p.team === TeamSide.AWAY ? teamMult : 1.0;
  const emergencyRecoverDist = mult <= 0.92 ? 46.0 : 39.0;
  const sprintDistGate = isBallFocused ? 0.25 : urgent ? 1.5 : 3.4;
  const canBurstNow =
    !inKickFollowThrough && p.stamina > 3 && p.anaerobicBuffer > 0.02;
  const pSlot = getGlobalSlot(p);
  const activePurpose: ScoringPurposeMode =
    _liveScoringPurpose22 !== null && pSlot >= 0
      ? (_liveScoringPurpose22[pSlot] as ScoringPurposeMode)
      : ScoringPurposeMode.WAITING_FOR_PASSES;
  const isTrueBreakawayRun =
    activePurpose === ScoringPurposeMode.MAKING_THROUGH_BALLS ||
    (p.tacticalIntent === TacticalIntent.RUN_THROUGH &&
      (p.role === PlayerRole.ST || p.role === PlayerRole.WG || p.shirtNumber === 10));
  const isActivePrimaryPress = p.tacticalIntent === TacticalIntent.PRESS_BALL;
  const isAthleticTrackOrCover =
    p.tacticalIntent === TacticalIntent.TRACK_RUNNER ||
    p.tacticalIntent === TacticalIntent.COVER_ROTATION ||
    p.tacticalIntent === TacticalIntent.OVERLAP_RUN;

  let targetStage: LocomotionStage;
  if (dist < 0.28 && !isBallFocused && !urgent) {
    targetStage = LocomotionStage.STANDING;
  } else if (mult <= 0.92) {
    targetStage =
      dist > 18.0
        ? LocomotionStage.CRUISE_RUN
        : dist > 10.0
          ? LocomotionStage.JOG
          : dist > 4.5
            ? LocomotionStage.BRISK_WALK
            : LocomotionStage.WALK;
  } else if (
    canBurstNow &&
    ((sprint &&
      dist > sprintDistGate &&
      (isBallFocused ||
        (isActivePrimaryPress && dist > 4.2) ||
        (isTrueBreakawayRun && dist > 8.0 && p.stamina > 30) ||
        (activePurpose === ScoringPurposeMode.RUNNING && dist > 18.5 && p.stamina > 42))) ||
      (dist > emergencyRecoverDist && p.stamina > 42))
  ) {
    // Stage 7: True peak-effort burst (active ball chase/receive, close primary press, breakaway sprint, transition burst)
    targetStage = LocomotionStage.MAX_SPRINT;
  } else if (
    canBurstNow &&
    ((sprint && dist > 5.2 && (urgent || isAthleticTrackOrCover || isTrueBreakawayRun || isActivePrimaryPress)) ||
      (urgent && dist > 8.0) ||
      (dist > 18.5 && p.stamina > 22))
  ) {
    // Stage 6: High-speed athletic run (tracking runners, urgent cover rotation, deep overlapping sprint)
    targetStage = LocomotionStage.HIGH_SPEED_RUN;
  } else if (
    (canBurstNow && sprint && dist > 3.2) ||
    dist > 12.5 ||
    (activePurpose === ScoringPurposeMode.RUNNING && dist > 5.5)
  ) {
    // Stage 5: Purposeful striding run (attacking support surges, fast recovery strides)
    targetStage = LocomotionStage.STRIDING_RUN;
  } else if (
    dist > 8.0 ||
    (activePurpose === ScoringPurposeMode.RUNNING && dist > 2.8) ||
    (urgent && dist > 2.8)
  ) {
    // Stage 4: Rhythmic cruise run (mid-tempo build-up support, defensive block shifting)
    targetStage = LocomotionStage.CRUISE_RUN;
  } else if (dist > 4.4) {
    // Stage 3: Standard football off-ball scanning jog
    targetStage = LocomotionStage.JOG;
  } else if (dist > 2.1) {
    // Stage 2: Brisk tactical adjustment walk (opening passing lanes / shadow adjustments)
    targetStage = LocomotionStage.BRISK_WALK;
  } else {
    // Stage 1: Calm positioning walk in pocket
    targetStage = LocomotionStage.WALK;
  }

  p.isSprinting =
    canBurstNow &&
    (targetStage === LocomotionStage.MAX_SPRINT ||
      (sprint && targetStage === LocomotionStage.HIGH_SPEED_RUN && dist > sprintDistGate) ||
      (sprint && urgent && dist > 2.6));

  let cachedTopSpd: number;
  if (
    _liveSteerCache !== null &&
    pSlot >= 0 &&
    _liveCoordTick - _liveSteerCache.spdEpoch22[pSlot] < (_liveHighFreq120Hz ? 8 : 4) &&
    _liveSteerCache.maxSpd22[pSlot] > 0.5
  ) {
    cachedTopSpd = _liveSteerCache.maxSpd22[pSlot];
  } else {
    cachedTopSpd = computePlayerTopSprintSpeedMps(p, false);
    if (_liveSteerCache !== null && pSlot >= 0) {
      _liveSteerCache.maxSpd22[pSlot] = cachedTopSpd;
      _liveSteerCache.spdEpoch22[pSlot] = _liveCoordTick;
    }
  }
  const stageBaseMaxSpd = stepSmoothLocomotionStageZeroGC(
    p,
    targetStage,
    false,
    dt,
    isBallFocused || urgent,
    cachedTopSpd
  );
  // Crisp anti-orbit arrival braking envelope: smoothly cap speed to stopping distance v <= sqrt(2 * a_brake * dist)
  // when settling onto an off-ball pocket so players never overshoot or orbit around their target!
  let arrivalCapSpd = stageBaseMaxSpd * mult;
  if (!isBallFocused && !urgent && dist < 2.2) {
    const brakeEnvelope = Math.sqrt(Math.max(0.04, 2.0 * 6.5 * dist));
    arrivalCapSpd = Math.min(arrivalCapSpd, Math.max(0.45, brakeEnvelope));
  }
  const maxSpd = Math.min(23.6, arrivalCapSpd);

  const minSteerDist = isBallFocused || urgent ? 0.12 : openPlayOutfieldAlive ? 0.14 : 0.42;
  if (dist > minSteerDist) {
    let dirX = dx / dist;
    let dirZ = dz / dist;
    let avoidSpeedScale = 1.0;

    // Zero-GC SoA Same-Team Collision-Avoidance Steering: smooth C1-continuous repulsion prevents teammate collisions & steering oscillation
    if (_liveTickActive) {
      let sepX = 0;
      let sepZ = 0;
      const isHome = p.team === TeamSide.HOME;
      const teamClaimant = isHome ? _liveHomeClaimantId : _liveAwayClaimantId;
      const isSelfClaimant = p.id === teamClaimant || p.id === _liveOwnerId;
      const canReuseSepCache =
        !isSelfClaimant &&
        !isBallFocused &&
        _liveSteerCache !== null &&
        pSlot >= 0 &&
        ((_liveCoordTick + pSlot) & 1) !== 0 &&
        _liveCoordTick - _liveSteerCache.sepEpoch22[pSlot] <= (_liveHighFreq120Hz ? 3 : 1);
      if (canReuseSepCache && _liveSteerCache !== null) {
        sepX = _liveSteerCache.sepX22[pSlot];
        sepZ = _liveSteerCache.sepZ22[pSlot];
        avoidSpeedScale = _liveSteerCache.avoidScale22[pSlot];
      } else {
      const baseOff = isHome ? 0 : 11;
      const endOff = baseOff + (isHome ? _tmCountHome : _tmCountAway);
      // Predictive ORCA/TTC 0.28s look-ahead gives teammates early lateral sidestep before crossing paths
      const pFutX = p.pos.x + p.vel.x * 0.28;
      const pFutZ = p.pos.z + p.vel.z * 0.28;
      for (let k = baseOff; k < endOff; k++) {
        if (_tmRef[k] === p) continue;
        const mateIsPriority = _tmPriority[k] === 1;
        // Priority ball carrier / receiver holds their true line; supporting teammates peel around them!
        if (isSelfClaimant && !mateIsPriority) continue;

        const sepRadius = mateIsPriority ? 4.25 : 3.55;
        const mateBlendX = _tmPosX[k] * 0.50 + _tmFutX[k] * 0.50;
        const mateBlendZ = _tmPosZ[k] * 0.50 + _tmFutZ[k] * 0.50;
        const rx = pFutX - mateBlendX;
        if (rx >= sepRadius || rx <= -sepRadius) continue;
        const rz = pFutZ - mateBlendZ;
        if (rz >= sepRadius || rz <= -sepRadius) continue;
        const dSq = rx * rx + rz * rz;
        if (dSq >= sepRadius * sepRadius) continue;

        const mateIdx = _tmIndex[k];
        const dFut = Math.sqrt(dSq);
        const curRx = p.pos.x - _tmPosX[k];
        const curRz = p.pos.z - _tmPosZ[k];
        const curDSq = curRx * curRx + curRz * curRz;
        const curD = curDSq < sepRadius * sepRadius ? Math.sqrt(curDSq) : dFut;
        const d = curD < dFut ? curD : dFut;
        const useCurVec = curD < 1.95 && curD > 0.04;
        const vxSep = useCurVec ? curRx : rx;
        const vzSep = useCurVec ? curRz : rz;
        const vLenSep = useCurVec ? curD : dFut;
        const nx = vLenSep > 0.04 ? vxSep / vLenSep : p.index > mateIdx ? 0 : 1;
        const nz = vLenSep > 0.04 ? vzSep / vLenSep : p.index > mateIdx ? 1 : -1;
        const closingDot = -(dirX * nx + dirZ * nz);
        // Smooth C1 ramp with zero discontinuous step -> prevents angular chatter while keeping teammates apart
        const closingFactor = d <= 2.25 ? 1.0 : clamp((closingDot + 0.35) / 0.65, 0, 1);
        if (closingFactor <= 1e-4) continue;

        const emergencyBoost = d < 1.85 ? 1.0 + (1.85 - d) * 1.75 : 1.0;
        const w =
          ((sepRadius - d) / sepRadius) *
          closingFactor *
          emergencyBoost *
          (mateIsPriority ? 2.35 : p.index > mateIdx ? 1.65 : 1.12);
        const crossDirN = dirX * nz - dirZ * nx;
        const tangSign = Math.abs(crossDirN) > 0.22 ? (crossDirN > 0 ? 1 : -1) : p.index > mateIdx ? 1 : -1;
        const tangBlend = (d < 1.65 ? 0.18 : 0.44) * closingFactor;
        sepX += (nx * (d < 1.75 ? 1.35 : 0.92) - nz * tangBlend * tangSign) * w;
        sepZ += (nz * (d < 1.75 ? 1.35 : 0.92) + nx * tangBlend * tangSign) * w;
        if (
          !isBallFocused &&
          ((d < 2.15) || (d < 2.55 && closingDot > 0.14)) &&
          (mateIsPriority || p.index > mateIdx)
        ) {
          avoidSpeedScale = Math.min(avoidSpeedScale, d < 1.65 ? 0.45 : mateIsPriority ? 0.68 : 0.78);
        }
      }

      // Off-ball opponent sidestep avoidance (prevents two uninvolved opponents grinding head-on into each other)
      if (!isSelfClaimant && !isBallFocused && p.role !== PlayerRole.GK && _liveOwnerId !== p.id) {
        const oppBase = isHome ? 11 : 0;
        const oppEnd = oppBase + (isHome ? _tmCountAway : _tmCountHome);
        for (let k = oppBase; k < oppEnd; k++) {
          const opp = _tmRef[k];
          if (!opp || opp.id === _liveOwnerId || opp.role === PlayerRole.GK) continue;
          const oppBallDist = Math.hypot(opp.pos.x - _liveBallX, opp.pos.z - _liveBallZ);
          const oppStationary = opp.vel.x * opp.vel.x + opp.vel.z * opp.vel.z < 0.04;
          if (oppBallDist < 3.2 && !oppStationary) continue;
          const oppAvoidR = oppStationary ? 2.25 : 1.85;
          const rx = pFutX - (_tmPosX[k] * 0.5 + _tmFutX[k] * 0.5);
          const rz = pFutZ - (_tmPosZ[k] * 0.5 + _tmFutZ[k] * 0.5);
          const dSq = rx * rx + rz * rz;
          if (dSq >= oppAvoidR * oppAvoidR) continue;
          const d = Math.sqrt(dSq);
          const nx = d > 0.04 ? rx / d : 0;
          const nz = d > 0.04 ? rz / d : p.index > _tmIndex[k] ? 1 : -1;
          const closingDot = -(dirX * nx + dirZ * nz);
          if (closingDot <= (oppStationary ? -0.10 : 0.10)) continue;
          const w = ((oppAvoidR - d) / oppAvoidR) * Math.max(0.35, closingDot) * (oppStationary ? 1.85 : 1.45);
          const crossDirN = dirX * nz - dirZ * nx;
          const tangSign = Math.abs(crossDirN) > 0.1 ? (crossDirN > 0 ? 1 : -1) : p.index > _tmIndex[k] ? 1 : -1;
          sepX += (nx * 0.55 - nz * tangSign * 0.90) * w;
          sepZ += (nz * 0.55 + nx * tangSign * 0.90) * w;
        }
      }

      // Smooth Ball-Halo Exclusion calibrated for 142.8m x 83.8m pitch, skipped for active ball actors & kick follow-through
      const myClaimantForHalo = p.team === TeamSide.HOME ? _liveHomeClaimantId : _liveAwayClaimantId;
      const isSelfActorForHalo = isSelfClaimant || p.id === myClaimantForHalo || p.id === _liveTargetReceiverId;
      if (!isSelfActorForHalo && !inKickFollowThrough && p.role !== PlayerRole.GK) {
        const isGkHoldOpp =
          _liveOwnerId !== null && _liveOwnerHoldingBall && _liveOwnerTeam !== p.team;
        const isSecondarySqueezer =
          !isGkHoldOpp &&
          _liveOwnerId !== null &&
          _liveOwnerTeam !== p.team &&
          p.tacticalIntent === TacticalIntent.CUT_PASS_LANE;
        const isPressedHelper =
          _liveOwnerId !== null &&
          _liveOwnerTeam === p.team &&
          (p.tacticalIntent === TacticalIntent.SUPPORT_POCKET ||
            _liveOwnerPressed ||
            _liveOwnerInBuildUp) &&
          (p.shirtNumber === 6 ||
            p.shirtNumber === 8 ||
            p.shirtNumber === 10 ||
            p.role === PlayerRole.FB ||
            p.role === PlayerRole.ST) &&
          _liveBallCrowdTotal < 3;
        const ballExclRadius = isGkHoldOpp
          ? 10.5
          : _liveOwnerId === null
            ? _liveBallCrowdTotal >= 2
              ? 6.4
              : 5.0
            : isSecondarySqueezer
              ? 4.2
              : isPressedHelper
                ? 5.0
                : _liveBallCrowdTotal >= 2
                  ? 6.6
                  : 5.2;
        const brx = p.pos.x - _liveBallX;
        const brz = p.pos.z - _liveBallZ;
        const bdSq = brx * brx + brz * brz;
        if (bdSq < ballExclRadius * ballExclRadius) {
          const bd = Math.sqrt(bdSq);
          const bnx = bd > 0.06 ? brx / bd : getAttackDir(p.team);
          const bnz = bd > 0.06 ? brz / bd : p.index % 2 === 0 ? 1 : -1;
          const haloNorm = (ballExclRadius - bd) / ballExclRadius;
          const bw = haloNorm * haloNorm * (bd < 3.0 ? 3.2 : 2.1);
          sepX += bnx * bw;
          sepZ += bnz * bw;
        }
      }

      if (_liveSteerCache !== null && pSlot >= 0) {
        _liveSteerCache.sepX22[pSlot] = sepX;
        _liveSteerCache.sepZ22[pSlot] = sepZ;
        _liveSteerCache.avoidScale22[pSlot] = avoidSpeedScale;
        _liveSteerCache.sepEpoch22[pSlot] = _liveCoordTick;
      }
      }

      if (sepX !== 0 || sepZ !== 0) {
        const bx = dirX + sepX;
        const bz = dirZ + sepZ;
        const bLen = Math.hypot(bx, bz);
        if (bLen > 1e-4) {
          dirX = bx / bLen;
          dirZ = bz / bLen;
        }
      }
    }

    const arriveRadius = isBallFocused
      ? 0.0
      : urgent
        ? 0.16
        : p.isSprinting
          ? 0.45
          : 0.72;
    const effectiveAvoidScale = isBallFocused || urgent ? 1.0 : avoidSpeedScale;
    const desiredSpeed =
      (arriveRadius > 0 && dist < arriveRadius ? Math.max(1.85, maxSpd * (dist / arriveRadius)) : maxSpd) *
      effectiveAvoidScale;
    const ballDx = _liveBallX - p.pos.x;
    const ballDz = _liveBallZ - p.pos.z;
    const distBall = Math.hypot(ballDx, ballDz);
    const moveYaw = dist >= 0.22 ? Math.atan2(dirZ, dirX) : distBall >= 0.48 ? Math.atan2(ballDz, ballDx) : p.pelvisYaw;
    const ballYawIfNear = distBall >= 0.48 ? Math.atan2(ballDz, ballDx) : moveYaw;
    // Smooth 360-degree fluid pelvis orientation: keep hips stable so head turns watch the ball without body spinning!
    const refNearYaw =
      desiredPelvisYawOverride !== undefined ? desiredPelvisYawOverride : ballYawIfNear;
    const curVelSpd = Math.hypot(p.vel.x, p.vel.z);
    let desiredPelvisYaw = moveYaw;
    if (!isDirectBallPointChase && (desiredPelvisYawOverride !== undefined || dist < 14.5)) {
      // Smooth C1 Hermite blend from ball/open-body half-turn into travel heading across distance (2.4..14.5m)
      // and continuous run speed (3.85..5.50 m/s), avoiding boolean isSprinting or urgent toggle jumps.
      const tRaw = desiredPelvisYawOverride !== undefined ? 0 : clamp((dist - 2.4) / 12.1, 0, 1);
      const distMoveWeight = tRaw * tRaw * (3.0 - 2.0 * tRaw);
      const speedMoveWeight = clamp((curVelSpd - (urgent ? 3.35 : 3.85)) / 1.65, 0, 1);
      const moveWeight = Math.max(distMoveWeight, speedMoveWeight);
      // C-infinity smooth open-hip half-turn: 0 at 0° (running to ball) and ±180° (clean backpedal facing ball),
      // peaking at ±26° at ±90° lateral movement so head (±76°) + chest (±22°) watch ball with zero ±PI seam flip!
      const ballToMove = wrapAngle(moveYaw - refNearYaw);
      const halfTurnGain = desiredPelvisYawOverride !== undefined ? 0.22 : 0.46;
      const comfortableHalfTurn = wrapAngle(refNearYaw + Math.sin(ballToMove) * halfTurnGain);
      const bx = Math.cos(comfortableHalfTurn) * (1.0 - moveWeight) + Math.cos(moveYaw) * moveWeight;
      const bz = Math.sin(comfortableHalfTurn) * (1.0 - moveWeight) + Math.sin(moveYaw) * moveWeight;
      if (bx * bx + bz * bz > 0.04) {
        desiredPelvisYaw = Math.atan2(bz, bx);
      } else {
        desiredPelvisYaw = moveWeight >= 0.5 ? moveYaw : comfortableHalfTurn;
      }
    }
    // Pull pelvis smoothly toward travel vector at fast run/sprint speeds (> 3.95 m/s) with ±PI side hysteresis
    if (curVelSpd > 3.95) {
      const velYaw = Math.atan2(p.vel.z, p.vel.x);
      const velRamp = clamp((curVelSpd - 3.95) / 1.85, 0, 1);
      const baseMaxDiv = clamp(0.90 - (curVelSpd - 3.95) * 0.22, 0.42, 0.90);
      const maxPelvisVelDiverge = baseMaxDiv + (Math.PI - baseMaxDiv) * (1.0 - velRamp);
      const yawDelta = wrapAngle(desiredPelvisYaw - velYaw);
      if (Math.abs(yawDelta) > maxPelvisVelDiverge) {
        const sideSign =
          Math.abs(yawDelta) > 2.75
            ? wrapAngle(p.pelvisYaw - velYaw) >= 0
              ? 1
              : -1
            : Math.sign(yawDelta);
        desiredPelvisYaw = wrapAngle(velYaw + sideSign * maxPelvisVelDiverge);
      }
    }

    const workJ = stepForceDrivenPlayerLocomotion(
      p,
      dirX,
      dirZ,
      desiredSpeed,
      desiredPelvisYaw,
      dt
    );
    if (onWork) onWork(p, workJ);
  } else {
    const ballDx = _liveBallX - p.pos.x;
    const ballDz = _liveBallZ - p.pos.z;
    const distBall = Math.hypot(ballDx, ballDz);
    const settleYaw =
      desiredPelvisYawOverride !== undefined
        ? desiredPelvisYawOverride
        : distBall >= 0.48
          ? Math.atan2(ballDz, ballDx)
          : p.pelvisYaw;
    stepForceDrivenPlayerLocomotion(
      p,
      0,
      0,
      0,
      settleYaw,
      dt
    );
  }
}

function updateUtilityBallCarrier(
  p: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  dt: number,
  onWork?: (player: PlayerState, workJ: number) => void
): void {
  const { players } = state;
  const cfg = DIFFICULTY_CONFIGS[state.difficulty];
  const dir = getAttackDir(p.team);
  const ownGoalX = -dir * PITCH_HALF_L;
  const oppGoalX = dir * PITCH_HALF_L;

  p.callForBallTimer = 0;
  p.tacticalIntent = TacticalIntent.POSITIONAL;

  if (stepPendingBallActionPivotZeroGC(state, p, dt)) {
    return;
  }

  if (p.role === PlayerRole.GK && p.isHoldingBall) {
    p.gkHoldTimer -= dt;
    p.animAction = PlayerAnimAction.GK_HOLD;
    p.animTimer = Math.max(0.2, p.gkHoldTimer);
    p.animDuration = 1.6;

    let gkWalkZ = clamp(p.pos.z * 0.65, -7, 7);
    for (let i = 0; i < players.length; i++) {
      const opp = players[i];
      if (opp.team === p.team || isPlayerSentOff(state, opp.id)) continue;
      if (distXZ(p.pos, opp.pos) < 2.2) {
        const awaySign = p.pos.z >= opp.pos.z ? 1 : -1;
        gkWalkZ = clamp(opp.pos.z + awaySign * 2.8, -8, 8);
        break;
      }
    }
    steerAI(
      p,
      ownGoalX + dir * 6.0,
      gkWalkZ,
      false,
      0.85,
      dt,
      false,
      dir === 1 ? 0 : Math.PI,
      onWork
    );

    if (p.gkHoldTimer <= 0) {
      let bestMate: PlayerState | null = null;
      let bestVal = -Infinity;
      for (let i = 0; i < players.length; i++) {
        const m = players[i];
        if (m.team !== p.team || m.id === p.id || isPlayerSentOff(state, m.id)) continue;
        const d = distXZ(p.pos, m.pos);
        if (d < 5.5 || d > 34) continue;
        const ppcf = sampleCachedPPCF(m.pos.x, m.pos.z, p.team, rt);
        const { penalty } = evaluatePassLaneBlockPenalty(p.pos, m.pos, p.team, players);
        const val = ppcf * 10 - penalty * 1.3 - Math.abs(d - 16) * 0.22;
        if (ppcf > 0.44 && penalty < 2.3 && val > bestVal) {
          bestVal = val;
          bestMate = m;
        }
      }

      if (bestMate) {
        const d = distXZ(p.pos, bestMate.pos);
        performGoalkeeperDistribution(
          state,
          p,
          'throw',
          bestMate.pos.x - p.pos.x,
          bestMate.pos.z - p.pos.z,
          clamp(d / 26, 0.3, 0.9)
        );
      } else {
        performGoalkeeperDistribution(
          state,
          p,
          'punt',
          dir,
          (p.index % 2 === 0 ? 1 : -1) * 0.25,
          0.82
        );
      }
    }
    return;
  }

  // Outfield Two-Handed Overhead Throw-In Taker: stand firmly on touchline holding ball overhead, then throw inbounds!
  if (
    p.role !== PlayerRole.GK &&
    (p.isHoldingBall ||
      (state.activeRestart?.type === RestartType.THROW_IN &&
        state.activeRestart.takerId === p.id))
  ) {
    p.isSprinting = false;
    if (state.activeRestart) {
      p.pos.x = state.activeRestart.spot.x;
      p.pos.z = Math.sign(state.activeRestart.spot.z || 1) * (PITCH_HALF_W + 0.18);
    }
    p.vel.x = 0;
    p.vel.z = 0;
    p.animAction = PlayerAnimAction.GK_HOLD;
    p.animTimer = Math.max(0.4, p.aiDecisionTimer + 0.35);
    p.animDuration = 1.4;
    stepForceDrivenPlayerLocomotion(p, 0, 0, 0, p.pelvisYaw, dt);
    p.aiDecisionTimer -= dt;
    if (p.aiDecisionTimer <= 0) {
      executeAttackingSetPieceKick(p, state, rt);
    }
    return;
  }

  let closestDefDist = 99;
  let closestDef: PlayerState | null = null;
  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (
      opp.team === p.team ||
      isPlayerSentOff(state, opp.id) ||
      Math.abs(opp.pos.z) > PITCH_HALF_W + 1.5
    ) {
      continue;
    }
    const d = distXZ(p.pos, opp.pos);
    if (d < closestDefDist) {
      closestDefDist = d;
      closestDef = opp;
    }
  }

  const distToOppGoal = Math.hypot(oppGoalX - p.pos.x, p.pos.z);
  const atkW = getAttackingWeightsZeroGC(p.team, getGlobalSlot(p), rt, _scratchCarrierWeights);
  const executeCreativePass = (decision: CreativeCarrierDecision): void => {
    const mate = decision.targetMate;
    const action = decision.action;
    if (!mate || !action) return;
    rt.intentMemory.set(p.id, { key: `PASS_${mate.id}`, score: decision.score });
    const prevCtrl = state.controlledPlayerId;
    const isLockedPass =
      p.team === TeamSide.HOME && rt.playerLockedId !== null && mate.id !== rt.playerLockedId;
    queueOrPerformBallActionWithTurnZeroGC(
      state,
      p,
      action,
      decision.aimX,
      decision.aimZ,
      decision.power
    );
    if (isLockedPass) {
      state.controlledPlayerId = prevCtrl;
    }
    if (decision.isTwoStepWallBounce && decision.thirdManRunner) {
      const thirdMan = p.team === TeamSide.HOME ? rt.thirdManHome : rt.thirdManAway;
      thirdMan.active = true;
      thirdMan.source = 'TWO_STEP';
      thirdMan.passerId = p.id;
      thirdMan.wallId = mate.id;
      thirdMan.runnerId = decision.thirdManRunner.id;
      thirdMan.timer = 2.1;
      thirdMan.targetPos.x = decision.thirdManTargetX;
      thirdMan.targetPos.y = 0;
      thirdMan.targetPos.z = decision.thirdManTargetZ;
      tryAcquireCommitmentLeaseZeroGC(
        rt,
        getGlobalSlot(decision.thirdManRunner),
        CommitmentLeaseTier.THIRD_MAN,
        decision.thirdManTargetX,
        decision.thirdManTargetZ,
        2.1,
        decision.score
      );
    } else if (decision.isWallOneTouchLayoff) {
      const thirdMan = p.team === TeamSide.HOME ? rt.thirdManHome : rt.thirdManAway;
      if (thirdMan.active && thirdMan.wallId === p.id) {
        thirdMan.active = false;
      }
    }
  };

  const isDirectShotRestart =
    Boolean(state.activeRestart && state.activeRestart.takerId === p.id) &&
    (state.activeRestart!.type === RestartType.PK ||
      (state.activeRestart!.type === RestartType.DFK && distToOppGoal < 29.0));

  const carrierSlot = getGlobalSlot(p);
  const carrierHunger = carrierSlot >= 0 ? rt.attacking.hungerToScore[carrierSlot] : 0.5;
  const inImmediatePress = closestDefDist < 4.5 || p.trapTimer > 0;
  const inUrgentAttackOpening =
    inImmediatePress ||
    (distToOppGoal <= 30.0 && closestDefDist > 1.75) ||
    (p.pos.x * dir > 14.0 && closestDefDist > 1.85) ||
    closestDefDist < 7.5;
  const isAttackingDecisionRole =
    p.role === PlayerRole.ST ||
    p.role === PlayerRole.WG ||
    p.shirtNumber === 10 ||
    p.shirtNumber === 8 ||
    distToOppGoal <= 32.0;
  const inTightRearOrSidePress = closestDefDist < 2.85;
  const urgentTimerCap = inTightRearOrSidePress
    ? 0.035
    : isAttackingDecisionRole
      ? inImmediatePress
        ? 0.048
        : 0.072
      : inImmediatePress
        ? 0.078
        : 0.118;
  if ((inUrgentAttackOpening || inTightRearOrSidePress) && p.aiDecisionTimer > urgentTimerCap) {
    p.aiDecisionTimer = urgentTimerCap;
  }
  const realRtCarrier = getOrCreateRealismRuntime(state);
  const carrierRealSlot = getPlayerSlot(p);
  const hasQueuedPivotKick =
    realRtCarrier.pendingKickActive[carrierRealSlot] !== 0 &&
    realRtCarrier.pendingKickTimer[carrierRealSlot] > 0.005 &&
    closestDefDist >= 2.0;
  const thirdMan = p.team === TeamSide.HOME ? rt.thirdManHome : rt.thirdManAway;
  const isDecisionFrame =
    !hasQueuedPivotKick &&
    (p.aiDecisionTimer <= dt || (thirdMan.active && thirdMan.wallId === p.id));

  const steerCache = getCarrierSteerCache(rt);
  const isCarrier120Hz = dt > 0 && dt < 0.011;
  const dueCarrierSteerTick = isCarrier120Hz
    ? (rt.positioning.coordTickCount & 7) === 1
    : (rt.positioning.coordTickCount & 3) === 1;
  const needFreshCreative =
    isDecisionFrame ||
    !steerCache.creativeValid ||
    steerCache.slot !== carrierSlot ||
    steerCache.creativeDecision.hypothesis === CreativeHypothesis.LA_PAUSA_BAIT ||
    dueCarrierSteerTick;
  let creative: CreativeCarrierDecision;
  if (needFreshCreative) {
    const fresh = evaluateCreativeCarrierAction(
      p,
      state,
      rt,
      closestDefDist,
      closestDef,
      dt,
      isDecisionFrame
    );
    const cd = steerCache.creativeDecision;
    cd.hypothesis = fresh.hypothesis;
    cd.shouldExecutePass = fresh.shouldExecutePass;
    cd.action = fresh.action;
    cd.targetMate = fresh.targetMate;
    cd.aimX = fresh.aimX;
    cd.aimZ = fresh.aimZ;
    cd.power = fresh.power;
    cd.dribbleAngle = fresh.dribbleAngle;
    cd.desiredPelvisYaw = fresh.desiredPelvisYaw;
    cd.desiredSpeedScale = fresh.desiredSpeedScale;
    cd.wantSprint = fresh.wantSprint;
    cd.hasDecoyPelvis = fresh.hasDecoyPelvis;
    cd.isTwoStepWallBounce = fresh.isTwoStepWallBounce;
    cd.isWallOneTouchLayoff = fresh.isWallOneTouchLayoff;
    cd.bypassComposure = fresh.bypassComposure;
    cd.thirdManRunner = fresh.thirdManRunner;
    cd.thirdManTargetX = fresh.thirdManTargetX;
    cd.thirdManTargetZ = fresh.thirdManTargetZ;
    cd.score = fresh.score;
    steerCache.slot = carrierSlot;
    steerCache.creativeValid = !isDecisionFrame;
    creative = fresh;
  } else {
    creative = steerCache.creativeDecision;
  }

  const carrierBallRelY = state.ball.pos.y - p.pos.y;
  const carrierCompletingChestControl =
    p.role !== PlayerRole.GK &&
    !p.isHoldingBall &&
    (isBallAirborneOnBellyOrChestZeroGC(state, p) ||
      carrierBallRelY > 0.52 * PLAYER_HEIGHT_SCALE ||
      (p.trapStyle === 'chest' && p.trapTimer > 0.04));

  // Detect 1v1 vs GK / Open-Goal Front / Rear-Chased Breakaway so chasing or off-line defenders NEVER cause
  // hesitation, looking back, decoy-pelvis twists, or illogical back-passes!
  const toGoalDxBr = oppGoalX - p.pos.x;
  const toGoalDzBr = -p.pos.z;
  const toGoalLenBr = Math.hypot(toGoalDxBr, toGoalDzBr) || 1;
  const uGoalXBr = toGoalDxBr / toGoalLenBr;
  const uGoalZBr = toGoalDzBr / toGoalLenBr;
  let nonGkAheadBr = 0;
  let nonGkShotConeBr = 0;
  for (let i = 0; i < state.players.length; i++) {
    const opp = state.players[i];
    if (opp.team === p.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
    const rx = opp.pos.x - p.pos.x;
    const rz = opp.pos.z - p.pos.z;
    const proj = rx * uGoalXBr + rz * uGoalZBr;
    if (proj > 0.35 && proj < toGoalLenBr - 0.8) {
      const perp = Math.abs(-rx * uGoalZBr + rz * uGoalXBr);
      if (perp < 3.4) {
        nonGkAheadBr++;
      }
      if (perp < 2.35) {
        nonGkShotConeBr++;
      }
    }
  }
  const scanPerceptionCarrier = getScanningPerceptionZeroGC(rt);
  const isScanBreakaway1v1 =
    p.role !== PlayerRole.GK &&
    (scanPerceptionCarrier.initialized
      ? scanPerceptionCarrier.isBreakaway1v1Gk22[carrierSlot] === 1
      : evaluateTopologicalBreakawayZeroGC(p, state, scanPerceptionCarrier, carrierSlot, true));
  const closestDefBehindBr =
    closestDef !== null &&
    closestDef.role !== PlayerRole.GK &&
    ((closestDef.pos.x - p.pos.x) * uGoalXBr + (closestDef.pos.z - p.pos.z) * uGoalZBr) < -0.10;
  const hasOpenGoalFrontBr =
    p.role !== PlayerRole.GK &&
    (isScanBreakaway1v1 ||
      (p.pos.x * dir > 4.0 &&
        distToOppGoal <= 29.0 &&
        Math.abs(p.pos.z) < 17.5 &&
        nonGkShotConeBr === 0));
  const is1v1OrRearChasedBr =
    isScanBreakaway1v1 ||
    hasOpenGoalFrontBr ||
    (p.role !== PlayerRole.GK &&
      nonGkAheadBr === 0 &&
      ((p.pos.x * dir > -6.0 && distToOppGoal < 58.0) || closestDefBehindBr));

  // Instant Wall-B 1-touch lay-off bypasses trap/scan composure pause ONLY when NOT facing an open goal finish!
  if (
    !carrierCompletingChestControl &&
    !isDirectShotRestart &&
    !(hasOpenGoalFrontBr && distToOppGoal <= 21.5) &&
    creative.isWallOneTouchLayoff &&
    creative.bypassComposure &&
    creative.shouldExecutePass &&
    creative.targetMate
  ) {
    executeCreativePass(creative);
    return;
  }

  // Run Attacking AI v2 13-ray dual-horizon & decisive rear/side escape steering (always active on 1v1/open-goal/rear-chased runs!)
  const allowDecoyPelvis = creative.hasDecoyPelvis && !is1v1OrRearChasedBr && distToOppGoal > 34.0;
  const wantAtkSteer = is1v1OrRearChasedBr || (!allowDecoyPelvis && closestDefDist > 0.45);
  let atkSteer: CarrierSteerSubframeCache | ReturnType<typeof computeCreativeCarrierSteering> | null = null;
  if (wantAtkSteer) {
    const needFreshSteer =
      is1v1OrRearChasedBr ||
      isDecisionFrame ||
      !steerCache.valid ||
      steerCache.slot !== carrierSlot ||
      dueCarrierSteerTick;
    if (needFreshSteer) {
      const computed = computeCreativeCarrierSteering(p, state, rt, closestDef, closestDefDist);
      steerCache.slot = carrierSlot;
      steerCache.valid = true;
      steerCache.angle = computed.angle;
      steerCache.wantSprint = computed.wantSprint;
      steerCache.speedScale = computed.speedScale;
      steerCache.inLaPausa = computed.inLaPausa;
    }
    atkSteer = steerCache;
  }
  let rawDribbleAngle = atkSteer ? atkSteer.angle : creative.dribbleAngle;
  // Honor active pre-planned half-turn escape right upon reception so first touch glides cleanly into open space
  if (
    !is1v1OrRearChasedBr &&
    !allowDecoyPelvis &&
    rt.prePlanTimer22[carrierSlot] > 0 &&
    rt.prePlanAction22[carrierSlot] === PreReceptionPlan.TURN_INTO_SPACE
  ) {
    const preYaw = rt.prePlanYaw22[carrierSlot];
    if (Math.cos(preYaw) * dir > -0.20) {
      rawDribbleAngle = preYaw;
    }
    if (p.trapTimer <= 0.04) {
      rt.prePlanAction22[carrierSlot] = PreReceptionPlan.NONE;
      rt.prePlanTimer22[carrierSlot] = 0;
    }
  }
  // Smooth turn continuity: allow crisp tight-radius half-turn back upfield when facing own goal instead of wide backward sprint arcs!
  const rawDiffFromCur = rawDribbleAngle - p.pelvisYaw;
  const angStepFromCur = Math.atan2(Math.sin(rawDiffFromCur), Math.cos(rawDiffFromCur));
  const facingOwnGoalNow = Math.cos(p.pelvisYaw) * dir < -0.15;
  const turningUpfieldFromBack = facingOwnGoalNow && Math.cos(rawDribbleAngle) * dir > 0.10;
  const maxCarrierStep = is1v1OrRearChasedBr
    ? 1.85
    : turningUpfieldFromBack
      ? 1.75
      : closestDefDist <= 2.35
        ? 1.55
        : 1.15;
  const clampedTurnYaw = p.pelvisYaw + Math.sign(angStepFromCur || 1) * maxCarrierStep;
  const chosenDribbleAngle =
    !allowDecoyPelvis && Math.abs(angStepFromCur) > maxCarrierStep
      ? Math.atan2(Math.sin(clampedTurnYaw), Math.cos(clampedTurnYaw))
      : rawDribbleAngle;
  const isPivotingAroundFromOwnGoal =
    facingOwnGoalNow && Math.abs(angStepFromCur) > 0.85;
  const movingBackwardTowardOwnGoal = Math.cos(chosenDribbleAngle) * dir < -0.22;
  const chosenWantSprint =
    (!isPivotingAroundFromOwnGoal || Math.abs(angStepFromCur) < 1.05) &&
    !movingBackwardTowardOwnGoal &&
    (is1v1OrRearChasedBr || creative.wantSprint || (atkSteer ? atkSteer.wantSprint : false));
  const chosenSpeedScale = isPivotingAroundFromOwnGoal
    ? 0.78
    : is1v1OrRearChasedBr
      ? 1.0
      : allowDecoyPelvis || (atkSteer && atkSteer.inLaPausa)
      ? Math.min(creative.desiredSpeedScale, atkSteer ? atkSteer.speedScale : 1.0)
      : chosenWantSprint
      ? 1.0
      : atkSteer
      ? Math.min(creative.desiredSpeedScale, atkSteer.speedScale)
      : creative.desiredSpeedScale;

  let moveX = Math.cos(chosenDribbleAngle);
  let moveZ = Math.sin(chosenDribbleAngle);

  // Strict Pitch-Boundary Carrier Guard: ball carriers NEVER dribble out across touchlines or non-goal endlines!
  // Start curving smoothly inside at 10.4m from touchlines / 9.8m from endlines and brake outward drift before chalk.
  const marginToTouchline = PITCH_HALF_W - Math.abs(p.pos.z);
  const marginToEndline = PITCH_HALF_L - Math.abs(p.pos.x);
  const sideSignZ = p.pos.z >= 0 ? 1 : -1;
  const endSignX = p.pos.x >= 0 ? 1 : -1;
  let nearBoundarySteering = false;
  let mustBrakeAtBoundary = false;
  if (marginToTouchline < 10.4 && (moveZ * sideSignZ > -0.38 || p.vel.z * sideSignZ > 0.08 || marginToTouchline < 5.6)) {
    const urgZ = clamp((10.4 - marginToTouchline) / 5.0, 0, 1);
    const targetInwardZ = -sideSignZ * (0.38 + urgZ * 0.62);
    moveZ = moveZ * (1.0 - urgZ) + targetInwardZ * urgZ;
    if (marginToTouchline < 6.4) {
      moveZ = Math.min(moveZ * sideSignZ, -0.84) * sideSignZ;
      if (Math.abs(moveX) < 0.35) moveX = dir * 0.56;
      if (p.vel.z * sideSignZ > 0.05 || marginToTouchline < 4.2) {
        mustBrakeAtBoundary = true;
        if (marginToTouchline < 3.4 && p.vel.z * sideSignZ > 0) {
          p.vel.z *= 0.28;
        }
      }
    }
    nearBoundarySteering = true;
  }
  if (marginToEndline < 9.8 && (moveX * endSignX > -0.38 || p.vel.x * endSignX > 0.08 || marginToEndline < 5.6)) {
    const urgX = clamp((9.8 - marginToEndline) / 4.8, 0, 1);
    const targetInwardX = -endSignX * (0.40 + urgX * 0.60);
    moveX = moveX * (1.0 - urgX) + targetInwardX * urgX;
    const toBoxZ = -p.pos.z;
    if (Math.abs(toBoxZ) > 3.0) {
      moveZ += Math.sign(toBoxZ) * (0.50 + urgX * 0.45);
    }
    if (marginToEndline < 6.2) {
      moveX = Math.min(moveX * endSignX, -0.84) * endSignX;
      if (p.vel.x * endSignX > 0.05 || marginToEndline < 4.2) {
        mustBrakeAtBoundary = true;
        if (marginToEndline < 3.4 && p.vel.x * endSignX > 0) {
          p.vel.x *= 0.28;
        }
      }
    }
    nearBoundarySteering = true;
  }
  const moveLenGuard = Math.hypot(moveX, moveZ);
  if (moveLenGuard > 1e-4) {
    moveX /= moveLenGuard;
    moveZ /= moveLenGuard;
  }
  if (nearBoundarySteering && (marginToTouchline < 6.4 || marginToEndline < 6.2)) {
    p.aiDecisionTimer = Math.min(p.aiDecisionTimer, 0.020);
  }
  // Real-Football Carrier Goal-Opportunity Brain (subframe-cached at steering/decision cadence for <0.8ms tick budget):
  // If the carrier has an open runway to goal (and no teammate has an unmistakably superior tap-in),
  // drive rapidly straight toward goal instead of passing needlessly; if blocked (!canDribblePast),
  // decisively select the best technical pass to unlock the scoring aim!
  if (
    isDecisionFrame ||
    dueCarrierSteerTick ||
    steerCache.goalOppSlot !== carrierSlot
  ) {
    const freshOpp = evaluateCarrierGoalOpportunityZeroGC(p, state, rt);
    steerCache.goalOppShouldDrive = freshOpp.shouldDriveNotPass;
    steerCache.goalOppCanDribblePast = freshOpp.canDribblePast;
    steerCache.goalOppSlot = carrierSlot;
  }
  const goalOppShouldDrive = steerCache.goalOppShouldDrive;
  const goalOppCanDribblePast = steerCache.goalOppCanDribblePast;
  if (goalOppShouldDrive && !nearBoundarySteering && !isPivotingAroundFromOwnGoal) {
    const goalDirLen = Math.max(0.5, Math.hypot(oppGoalX - p.pos.x, -p.pos.z));
    const goalUX = (oppGoalX - p.pos.x) / goalDirLen;
    const goalUZ = -p.pos.z / goalDirLen;
    // Blend carrier's obstacle-aware ray with direct goal vector so they burst cleanly toward goalmouth
    moveX = moveX * 0.42 + goalUX * 0.58;
    moveZ = moveZ * 0.42 + goalUZ * 0.58;
    const gLen = Math.hypot(moveX, moveZ);
    if (gLen > 1e-4) {
      moveX /= gLen;
      moveZ /= gLen;
    }
  }
  const smoothAngle = Math.atan2(moveZ, moveX);
  const desiredPelvisYaw = allowDecoyPelvis && !nearBoundarySteering
    ? creative.desiredPelvisYaw
    : turningUpfieldFromBack && !nearBoundarySteering
      ? rawDribbleAngle
      : smoothAngle;
  const carrierAttackUrgencySprint =
    !allowDecoyPelvis &&
    !isPivotingAroundFromOwnGoal &&
    !(atkSteer && atkSteer.inLaPausa) &&
    (goalOppShouldDrive || creative.wantSprint) &&
    p.stamina > 12 &&
    p.anaerobicBuffer > 0.04 &&
    (goalOppShouldDrive || closestDefDist > 4.2) &&
    Math.cos(smoothAngle) * dir > 0.28 &&
    (goalOppShouldDrive || (distToOppGoal < 36.0 && p.pos.x * dir > 2.0));
  const finalCarrierSprint =
    (chosenWantSprint || carrierAttackUrgencySprint || goalOppShouldDrive) &&
    !mustBrakeAtBoundary &&
    !allowDecoyPelvis &&
    !movingBackwardTowardOwnGoal &&
    p.stamina > 5 &&
    p.anaerobicBuffer > 0.02 &&
    p.role !== PlayerRole.GK;
  p.isSprinting = finalCarrierSprint;

  const carrierHasTimeAndSpace =
    !is1v1OrRearChasedBr &&
    (chosenSpeedScale <= 0.56 || (closestDefDist >= 4.4 && distToOppGoal > 28.0));
  if (
    (creative.hypothesis === CreativeHypothesis.LA_PAUSA_BAIT && !is1v1OrRearChasedBr && distToOppGoal > 35.0) ||
    (!finalCarrierSprint && carrierHasTimeAndSpace)
  ) {
    p.scanTimer = Math.max(p.scanTimer, 0.30);
    p.scanPhase += dt * 4.2;
  } else {
    p.scanTimer = 0;
  }
  // Smooth 8-Stage Carrier Locomotion: blend smoothly across WALK..MAX_SPRINT based on tactical intent & goal runway
  let carrierStage: LocomotionStage;
  if (isPivotingAroundFromOwnGoal || chosenSpeedScale <= 0.40) {
    carrierStage = LocomotionStage.WALK;
  } else if (allowDecoyPelvis || (atkSteer && atkSteer.inLaPausa) || chosenSpeedScale <= 0.54) {
    carrierStage = LocomotionStage.BRISK_WALK;
  } else if (goalOppShouldDrive || is1v1OrRearChasedBr || (finalCarrierSprint && closestDefDist > 5.8)) {
    carrierStage = LocomotionStage.MAX_SPRINT;
  } else if (finalCarrierSprint) {
    carrierStage = LocomotionStage.HIGH_SPEED_RUN;
  } else if (chosenSpeedScale >= 0.78) {
    carrierStage = LocomotionStage.STRIDING_RUN;
  } else if (chosenSpeedScale >= 0.62) {
    carrierStage = LocomotionStage.CRUISE_RUN;
  } else {
    carrierStage = LocomotionStage.JOG;
  }
  const carrierStageSpd = stepSmoothLocomotionStageZeroGC(
    p,
    carrierStage,
    true,
    dt,
    goalOppShouldDrive || is1v1OrRearChasedBr
  );
  const maxSpd =
    carrierStageSpd * (p.team === TeamSide.AWAY ? cfg.aiSpeedMultiplier : 1.0);
  const workJ = stepForceDrivenPlayerLocomotion(
    p,
    moveX,
    moveZ,
    maxSpd,
    desiredPelvisYaw,
    dt
  );
  if (onWork) onWork(p, workJ);

  p.aiDecisionTimer -= dt;
  if (p.aiDecisionTimer > 0 || hasQueuedPivotKick) return;
  const liveCarrierIq = readLiveSkillsZeroGC(p).effSpatialIqNorm;
  const attackerTempoScale = isAttackingDecisionRole
    ? clamp(0.76 - liveCarrierIq * 0.22, 0.50, 0.78)
    : 1.0;
  const baseReactionCap =
    (closestDefDist < 9.5 || p.trapTimer > 0 || distToOppGoal <= 28.0
      ? Math.min(0.095, cfg.aiReactionInterval * 0.34)
      : Math.min(0.14, cfg.aiReactionInterval * 0.50)) * attackerTempoScale;
  const minDecisionFloor = isAttackingDecisionRole ? 0.050 : 0.085;
  p.aiDecisionTimer = Math.max(
    minDecisionFloor,
    baseReactionCap *
      (0.85 + (p.index % 3) * 0.08) *
      clamp(0.70 + 0.25 * atkW.composureScale, 0.62, 0.95)
  );

  if (carrierCompletingChestControl) return;

  if (state.activeRestart && state.activeRestart.takerId === p.id) {
    if (executeAttackingSetPieceKick(p, state, rt)) return;
  }

  const finish = evaluateAttackingFinishingZeroGC(p, state, rt, creative.score, _scratchFinish);
  if (
    finish.shouldShoot &&
    !creative.isTwoStepWallBounce &&
    !creative.isWallOneTouchLayoff
  ) {
    rt.intentMemory.set(p.id, { key: 'SHOOT', score: finish.shootUtil });
    queueOrPerformBallActionWithTurnZeroGC(
      state,
      p,
      finish.action,
      finish.aimX,
      finish.aimZ,
      finish.power
    );
    latchReboundCrashersZeroGC(p, state, rt);
    return;
  }

  const passFwdDelta = creative.targetMate ? (creative.targetMate.pos.x - p.pos.x) * dir : 0;
  const passBodyCos = creative.targetMate
    ? ((creative.targetMate.pos.x - p.pos.x) * Math.cos(p.pelvisYaw) +
        (creative.targetMate.pos.z - p.pos.z) * Math.sin(p.pelvisYaw)) /
      Math.max(0.5, distXZ(p.pos, creative.targetMate.pos))
    : 1.0;
  const isInBylineZone =
    p.pos.x * dir > PITCH_HALF_L - 14.5 &&
    Math.abs(p.pos.z) > 11.0 &&
    Boolean(creative.targetMate && creative.targetMate.pos.x * dir > PITCH_HALF_L - PENALTY_BOX_DEPTH - 2.0);
  // Never treat a rear chaser on a clean 1v1 / open goal run as panic pressure that triggers a backward recycle pass!
  const underTightPress = closestDefDist <= 2.85 && !is1v1OrRearChasedBr;
  const isProgressiveUpfieldPass =
    Boolean(creative.targetMate) &&
    (passFwdDelta >= 2.2 ||
      (Math.abs(creative.targetMate!.pos.z - p.pos.z) >= 8.5 && passFwdDelta >= -1.8));
  const isDeepOwnThirdSafeReset =
    Boolean(creative.targetMate) &&
    p.pos.x * dir < -18.0 &&
    Math.cos(p.pelvisYaw) * dir < -0.25 &&
    passBodyCos > 0.30 &&
    Math.abs(creative.targetMate!.pos.z) < PITCH_HALF_W - 6.0;
  const noOpenGoalBackPass =
    !hasOpenGoalFrontBr ||
    isInBylineZone ||
    !creative.targetMate ||
    passFwdDelta >= 1.2;
  const noIllogicalBackPass =
    noOpenGoalBackPass &&
    (!creative.targetMate ||
      isInBylineZone ||
      isProgressiveUpfieldPass ||
      isDeepOwnThirdSafeReset ||
      creative.isTwoStepWallBounce ||
      creative.isWallOneTouchLayoff ||
      (passFwdDelta >= -2.2 && passBodyCos >= -0.18) ||
      underTightPress);
  const notPrematureAttackRecycle =
    noIllogicalBackPass &&
    (!creative.targetMate ||
      isInBylineZone ||
      isProgressiveUpfieldPass ||
      isDeepOwnThirdSafeReset ||
      creative.isTwoStepWallBounce ||
      creative.isWallOneTouchLayoff ||
      passFwdDelta > -0.8 ||
      (creative.action !== ActionType.LOB_PASS && passFwdDelta >= -3.6) ||
      (Math.abs(creative.targetMate.pos.z - p.pos.z) >= 9.0 && passFwdDelta >= -4.2) ||
      (passBodyCos >= 0.05 && passFwdDelta >= -2.4) ||
      distToOppGoal >= 33.0 ||
      underTightPress);

  const carrierSlotTempo = getPlayerSlot22(p.team, p.index);
  const activeSpaceTempo = rt.spaceTempoMode22[carrierSlotTempo];
  const carrierInWideCrossPocket =
    p.pos.x * dir > PITCH_HALF_L - 54.0 &&
    Math.abs(p.pos.z) > PENALTY_BOX_WIDTH * 0.5 + 1.5 &&
    creative.targetMate !== null &&
    creative.targetMate.pos.x * dir > PITCH_HALF_L - PENALTY_BOX_DEPTH - 6.0 &&
    Math.abs(creative.targetMate.pos.z) < 22.0;
  const isComposureStalkHold =
    !carrierInWideCrossPocket &&
    !creative.bypassComposure &&
    (activeSpaceTempo === SpaceTempoMode.STALK_WAIT_RUNNERS ||
      activeSpaceTempo === SpaceTempoMode.TEMPO_ACCELERATE_SURGE) &&
    closestDefDist >= 6.5 &&
    (!creative.shouldExecutePass || creative.score < 0.44) &&
    !underTightPress &&
    distToOppGoal > 24.0;
  const isKillerPassBreakout =
    carrierInWideCrossPocket ||
    (creative.targetMate !== null &&
      (passFwdDelta >= 5.5 || Math.abs(creative.targetMate.pos.z - p.pos.z) >= 13.0) &&
      creative.score >= 0.58);

  const minExecScore = carrierInWideCrossPocket
    ? 0.40
    : goalOppShouldDrive
      ? 0.94
      : !goalOppCanDribblePast
        ? passFwdDelta > 1.5
          ? 0.28
          : 0.34
        : is1v1OrRearChasedBr && distToOppGoal < 30.0
          ? 0.80
          : underTightPress
            ? 0.30
            : isComposureStalkHold
              ? isKillerPassBreakout
                ? 0.58
                : 0.78
              : closestDefDist < 7.5
                ? passFwdDelta > 2.5
                  ? 0.40
                  : 0.44
                : passFwdDelta > 12.0 && closestDefDist < 12.0
                  ? 0.46
                  : 0.50;
  const allowCreativePassNow =
    !goalOppShouldDrive ||
    carrierInWideCrossPocket ||
    (creative.isTwoStepWallBounce && creative.score >= 0.88);
  if (
    allowCreativePassNow &&
    creative.shouldExecutePass &&
    notPrematureAttackRecycle &&
    creative.targetMate &&
    creative.action &&
    (creative.isTwoStepWallBounce || creative.isWallOneTouchLayoff || creative.score >= minExecScore) &&
    (carrierInWideCrossPocket ||
      !goalOppCanDribblePast ||
      computeExpectedGoals(p, state) * (2.55 + carrierHunger * 0.55) < Math.max(0.58, creative.score))
  ) {
    executeCreativePass(creative);
    return;
  }

  // If the carrier has open space directly toward goal, keep driving rapidly to shoot instead of dumping a fallback pass!
  if (goalOppShouldDrive && !carrierInWideCrossPocket) {
    return;
  }

  // When genuinely stalking in open space waiting for runners (or hesitating before burst), let the carrier hold & scan
  // instead of immediately dumping a low-value sideways fallback pass!
  if (isComposureStalkHold && !isKillerPassBreakout) {
    return;
  }

  evaluateAttackingCarrierAction(
    p,
    state,
    rt,
    closestDefDist,
    creative.shouldExecutePass ? 0 : creative.score
  );
}

export function stepAIBrain(
  state: MatchEngineState,
  _input: InputSnapshot,
  dt: number,
  onWork?: (player: PlayerState, workJ: number) => void
): void {
  if (state.phase !== MatchPhase.LIVE) return;

  const rt = getOrCreateRuntime(state);
  const clockDt = Math.max(0, state.stats.halfClockSeconds - rt.lastClockSeconds);
  const effectiveDt = clockDt > 0 ? clockDt : dt;
  rt.lastClockSeconds = state.stats.halfClockSeconds;

  // HIGH-01 Remediation: Refresh live O(22) IFAB Law 11 offside lines every tick
  rt.homeOffsideLineX = computeOffsideLineX(TeamSide.AWAY, state.players, state.ball.pos.x);
  rt.awayOffsideLineX = computeOffsideLineX(TeamSide.HOME, state.players, state.ball.pos.x);

  updateBallRolloutObserver(rt, state.ball, dt);
  updateSetPieceLatch(state, rt, effectiveDt);
  updateSetPieceRecoveryTimers(state, rt, effectiveDt);
  updateGegenpressState(state, rt, effectiveDt);

  const owner = findPlayerByIdZeroGC(state.players, state.ball.ownerId);
  let anticipatedOwner: PlayerState | null = null;
  let possessionTeam = owner ? owner.team : state.ball.lastTouchTeam;
  if (owner === null && state.ball.inGoalNet === null) {
    const incomingRec = findPlayerByIdZeroGC(state.players, state.ball.targetReceiverId);
    if (incomingRec && !isPlayerSentOff(state, incomingRec.id)) {
      possessionTeam = incomingRec.team;
      anticipatedOwner = incomingRec;
    } else if (rt.homeIntercept.active || rt.awayIntercept.active) {
      const tHome = rt.homeIntercept.active ? rt.homeIntercept.arrivalTime : 99;
      const tAway = rt.awayIntercept.active ? rt.awayIntercept.arrivalTime : 99;
      if (tHome < tAway - 0.12 && tHome < 0.95) {
        possessionTeam = TeamSide.HOME;
        anticipatedOwner = findPlayerByIdZeroGC(state.players, rt.homeIntercept.primaryId);
      } else if (tAway < tHome - 0.12 && tAway < 0.95) {
        possessionTeam = TeamSide.AWAY;
        anticipatedOwner = findPlayerByIdZeroGC(state.players, rt.awayIntercept.primaryId);
      }
    }
  }
  const effectiveOwner = owner ?? anticipatedOwner;
  const defendingTeam = possessionTeam === TeamSide.HOME ? TeamSide.AWAY : TeamSide.HOME;
  const realRt = getOrCreateRealismRuntime(state);

  // --- 100ms Turnover Slingshot & Contested Loose-Ball Spill Detector ---
  const ownerIsNull = owner === null ? 1 : 0;
  const ballJustReleased = realRt.prevOwnerWasNull === 0 && ownerIsNull === 1;
  if (
    ballJustReleased &&
    state.ball.activePassType === null &&
    state.ball.inGoalNet === null
  ) {
    pushKineticPitchEventZeroGC(
      realRt,
      KineticPitchVfxKind.CONTEST_ALERT_RING,
      state.ball.pos.x,
      state.ball.pos.z,
      0,
      1.35,
      0.55,
      0xfacc15
    );
  }
  realRt.prevOwnerWasNull = ownerIsNull;

  if (owner !== null && owner.role !== PlayerRole.GK) {
    const curTeamIdx = owner.team === TeamSide.HOME ? 0 : 1;
    if (realRt.lastPossessionTeam !== -1 && realRt.lastPossessionTeam !== curTeamIdx) {
      // Exact turnover frame: <100ms reaction slingshot across distinct forward lanes
      realRt.turnoverSlingshotTimer[curTeamIdx] = 2.15;
      realRt.turnoverSlingshotTimer[1 - curTeamIdx] = 0;
      owner.aiDecisionTimer = Math.min(owner.aiDecisionTimer, 0.06);
      const slingDir = getAttackDir(owner.team);
      let runnersPrimed = 0;
      for (let i = 0; i < state.players.length && runnersPrimed < 3; i++) {
        const mate = state.players[i];
        if (
          mate.team !== owner.team ||
          mate.id === owner.id ||
          mate.role === PlayerRole.GK ||
          isPlayerSentOff(state, mate.id)
        ) {
          continue;
        }
        if (
          mate.role === PlayerRole.ST ||
          mate.role === PlayerRole.WG ||
          mate.shirtNumber === 10 ||
          mate.shirtNumber === 8
        ) {
          const mSlot = getPlayerSlot(mate);
          realRt.sprintLaunchTimer[mSlot] = Math.max(realRt.sprintLaunchTimer[mSlot], 0.95);
          mate.settledAtTarget = false;
          if (realRt.predatorRingCooldown[mSlot] <= 0) {
            realRt.predatorRingCooldown[mSlot] = 1.1;
            pushKineticPitchEventZeroGC(
              realRt,
              KineticPitchVfxKind.TACTICAL_ARC,
              mate.pos.x,
              mate.pos.z,
              slingDir === 1 ? 0 : Math.PI,
              3.2,
              0.52,
              0x22d3ee,
              clamp(mate.pos.x + slingDir * 5.6, -PITCH_HALF_L + 3, PITCH_HALF_L - 3),
              mate.pos.z
            );
          }
          runnersPrimed++;
        }
      }
    }
    realRt.lastPossessionTeam = curTeamIdx;
  }

  realRt.ambushActiveSlot[0] = -1;
  realRt.ambushActiveSlot[1] = -1;
  realRt.predatorLungeSlot[0] = -1;
  realRt.predatorLungeSlot[1] = -1;

  // 10Hz Zero-GC Spatial, 532-Cell Cognitive Opportunity, Creative Synthesis & Positioning Smart Brain
  const steerCacheForTick = getCarrierSteerCache(rt);
  if (rt.positioning.coordTickCount === 0) {
    steerCacheForTick.spatialTick = 0;
    steerCacheForTick.spdEpoch22.fill(-99);
    steerCacheForTick.sepEpoch22.fill(-99);
    steerCacheForTick.defRoleEpoch22.fill(-99);
    steerCacheForTick.avoidScale22.fill(1.0);
  }
  rt.spatialAccum += effectiveDt;
  if (rt.spatialAccum >= 0.1) {
    rt.spatialAccum = 0;
    const spTick = (steerCacheForTick.spatialTick + 1) | 0;
    steerCacheForTick.spatialTick = spTick;
    const isInitialSpatial = spTick <= 2;
    const nextPhase = spTick & 3;
    if (isInitialSpatial || nextPhase === 0) {
      updatePositioningGridsZeroGC(state, rt);
    }
    if (spTick <= 1 || nextPhase === 1) {
      updateRondoAndLaneOccupancy(state, rt);
      updateFiveLaneOccupancy(possessionTeam, state, rt);
      updateTwoPlyBellmanValues(possessionTeam, state, rt);
    }
    if (spTick <= 1 || nextPhase === 2) {
      stepOpportunitySensing10HzZeroGC(state, rt, possessionTeam);
    }
    if (spTick <= 1 || nextPhase === 3) {
      stepCreativeSynthesis10HzZeroGC(state, rt, possessionTeam);
    }
    if (spTick <= 1 || (spTick & 15) === 1) {
      stepAttackingCognitivePipelineZeroGC(state, rt, 0.4);
    }
  }

  // Dual-team pre-branch defensive coordination (15Hz Backline, Role-Gated Pressing & Loose-Ball Interceptors)
  const possCode = possessionTeam === TeamSide.HOME ? 0 : 1;
  if (rt.positioning.lastCachedPossTeam !== possCode) {
    rt.positioning.lastCachedPossTeam = possCode;
    rt.positioning.cachedOffBallFlags22.fill(0);
  }
  const coordTick = rt.positioning.coordTickCount;
  rt.positioning.coordTickCount = (coordTick + 1) | 0;
  const isHighFreq120Hz = effectiveDt > 0 && effectiveDt < 0.011;
  _liveHighFreq120Hz = isHighFreq120Hz;
  _liveCoordTick = coordTick;
  _liveSteerCache = steerCacheForTick;
  const runCoordEvenPhase = coordTick === 0 || (isHighFreq120Hz ? coordTick % 12 === 0 : coordTick % 6 === 2);
  const runCoordOddPhase = coordTick === 0 || (isHighFreq120Hz ? coordTick % 12 === 6 : coordTick % 6 === 4);
  const dtCoordStep = coordTick === 0 ? effectiveDt : effectiveDt * (isHighFreq120Hz ? 12 : 6);
  const refPt = predictBallPositionAt(rt, state.ball, 0.25, _scratchPred);
  if (runCoordEvenPhase) {
    updateBacklineCoordinatorZeroGC(TeamSide.HOME, possessionTeam === TeamSide.HOME, owner, state, rt, dtCoordStep);
    updateBacklineCoordinatorZeroGC(TeamSide.AWAY, possessionTeam === TeamSide.AWAY, owner, state, rt, dtCoordStep);
  }
  const intendedPassRec = findPlayerByIdZeroGC(state.players, state.ball.targetReceiverId);
  if (state.ball.ownerId === null && intendedPassRec !== null) {
    const recTeamIc = getTeamIntercept(rt, intendedPassRec.team);
    recTeamIc.active = false;
    recTeamIc.primaryId = null;
  }
  const forceLooseRefresh =
    state.ball.ownerId === null &&
    (ballJustReleased ||
      (state.ball.targetReceiverId === null && !rt.homeIntercept.active && !rt.awayIntercept.active));
  if (runCoordEvenPhase || forceLooseRefresh) {
    updateRoleGatedPressingZeroGC(TeamSide.HOME, owner, refPt, state, rt);
    updateRoleGatedPressingZeroGC(TeamSide.AWAY, owner, refPt, state, rt);
    if (state.ball.ownerId === null) {
      updateLooseBallInterceptorsZeroGC(TeamSide.HOME, state, rt);
      updateLooseBallInterceptorsZeroGC(TeamSide.AWAY, state, rt);
    }
  }

  // Real-Time Ball-Proximity Defender Awareness Override (Zero-Sqrt fast path):
  // If a defender is right next to the opponent carrier (<= 6.2m) and clearly closer than the current primary presser,
  // immediately promote them so players right beside the ball NEVER turn around and run away!
  if (owner !== null && !owner.isHoldingBall) {
    const defTeam = owner.team === TeamSide.HOME ? TeamSide.AWAY : TeamSide.HOME;
    const defPr = getTeamPressing(rt, defTeam);
    const bx = state.ball.pos.x;
    const bz = state.ball.pos.z;
    const curPrimary = findPlayerByIdZeroGC(state.players, defPr.primaryId);
    let curPrimaryDistSq = 999999;
    if (curPrimary && !isPlayerSentOff(state, curPrimary.id)) {
      const pdx = curPrimary.pos.x - bx;
      const pdz = curPrimary.pos.z - bz;
      curPrimaryDistSq = pdx * pdx + pdz * pdz;
    }
    let closestDefId: string | null = null;
    let closestDefDistSq = 6.2 * 6.2;
    for (let i = 0; i < state.players.length; i++) {
      const cand = state.players[i];
      if (cand.team !== defTeam || cand.role === PlayerRole.GK || isPlayerSentOff(state, cand.id)) continue;
      if (cand.slideTimer > 0.1 || cand.tackleCooldown > 0.35) continue;
      const dx = cand.pos.x - bx;
      const dz = cand.pos.z - bz;
      const dSq = dx * dx + dz * dz;
      if (dSq < closestDefDistSq) {
        closestDefDistSq = dSq;
        closestDefId = cand.id;
      }
    }
    if (closestDefId && closestDefId !== defPr.primaryId) {
      if (curPrimaryDistSq > 7.5 * 7.5 || Math.sqrt(closestDefDistSq) + 1.4 < Math.sqrt(curPrimaryDistSq)) {
        defPr.primaryId = closestDefId;
      }
    }
  }

  // Latch exact single-claimant ID per team with real-time dynamic proximity override for deflected/under-hit passes (Zero-Sqrt inner loop)
  const resolveSingleTeamClaimant = (team: TeamSide): string | null => {
    if (owner && owner.team === team) return owner.id;
    if (state.ball.ownerId === null) {
      const bvx = state.ball.vel.x;
      const bvz = state.ball.vel.z;
      const bSpdSq = bvx * bvx + bvz * bvz;
      const bRef = state.ball.headerInterceptPos || state.ball.aerialLandingPos || state.ball.pos;
      const leadX = bRef.x + bvx * 0.22;
      const leadZ = bRef.z + bvz * 0.22;

      // Fast squared-distance scan for closest-to-ball/lead outfielder on this team
      let bestId: string | null = null;
      let bestEffSq = Infinity;
      let bestRealSq = Infinity;
      for (let i = 0; i < state.players.length; i++) {
        const cand = state.players[i];
        if (
          cand.team !== team ||
          cand.role === PlayerRole.GK ||
          isPlayerSentOff(state, cand.id) ||
          (cand.id === state.ball.lastTouchPlayerId && cand.kickTimer > 0.06) ||
          (realRt.restartDoubleTouchGuardSec > 0 &&
            cand.id === realRt.restartDoubleTouchPlayerId &&
            state.ball.lastTouchPlayerId === cand.id)
        ) {
          continue;
        }
        const dx0 = cand.pos.x - bRef.x;
        const dz0 = cand.pos.z - bRef.z;
        const dNowSq = dx0 * dx0 + dz0 * dz0;
        const dx1 = cand.pos.x - leadX;
        const dz1 = cand.pos.z - leadZ;
        const dLeadSq = dx1 * dx1 + dz1 * dz1;
        const effSq = (dNowSq < dLeadSq ? dNowSq : dLeadSq) + (cand.slideTimer > 0.1 ? 36.0 : 0);
        if (effSq < bestEffSq) {
          bestEffSq = effSq;
          bestId = cand.id;
          bestRealSq = dNowSq;
        }
      }

      if (
        intendedPassRec &&
        intendedPassRec.team === team &&
        !isPlayerSentOff(state, intendedPassRec.id)
      ) {
        if (bestId !== null && bestId !== intendedPassRec.id && bestRealSq < 144.0) {
          const recDx = intendedPassRec.pos.x - state.ball.pos.x;
          const recDz = intendedPassRec.pos.z - state.ball.pos.z;
          const recDist = Math.hypot(recDx, recDz);
          const bSpd = Math.sqrt(bSpdSq);
          const bestRealDist = Math.sqrt(bestRealSq);
          const ballHeadingToRec =
            bSpd >= 1.8 && recDist > 0.1 && (bvx * recDx + bvz * recDz) / (bSpd * recDist) > 0.28;
          const closerTeammateOverride =
            (!ballHeadingToRec && bestRealDist < recDist - 1.2) ||
            (bestRealDist < 5.6 && recDist > bestRealDist + 4.2 && bSpd < 11.0);
          if (closerTeammateOverride) {
            return bestId;
          }
        }
        return intendedPassRec.id;
      }

      if (team === TeamSide.HOME && !state.aiAutoPlayActive && state.controlledPlayerId) {
        const ctrl = findPlayerByIdZeroGC(state.players, state.controlledPlayerId);
        if (ctrl && ctrl.role !== PlayerRole.GK && !isPlayerSentOff(state, ctrl.id)) {
          const cdx = ctrl.pos.x - bRef.x;
          const cdz = ctrl.pos.z - bRef.z;
          if (cdx * cdx + cdz * cdz < 12.5 * 12.5) return ctrl.id;
        }
      }
      const ic = getTeamIntercept(rt, team);
      if (ic.active && ic.primaryId) {
        if (bestId && bestRealSq < 36.0) {
          const icP = findPlayerByIdZeroGC(state.players, ic.primaryId);
          const icDist = icP ? distXZ(icP.pos, bRef) : 999;
          if (Math.sqrt(bestRealSq) + 2.2 < icDist) {
            return bestId;
          }
        }
        return ic.primaryId;
      }
      if (bestId) return bestId;
    }
    const pr = getTeamPressing(rt, team);
    return pr.primaryId;
  };
  _liveHomeClaimantId = resolveSingleTeamClaimant(TeamSide.HOME);
  _liveAwayClaimantId = resolveSingleTeamClaimant(TeamSide.AWAY);
  if (owner !== null) {
    _liveOwnerId = owner.id;
    _liveOwnerTeam = owner.team;
    _liveOwnerHoldingBall = owner.isHoldingBall;
    _liveOwnerInBuildUp =
      owner.pos.x * getAttackDir(owner.team) < -8.0 ||
      owner.role === PlayerRole.CB ||
      owner.role === PlayerRole.FB ||
      owner.role === PlayerRole.GK;
    _liveOwnerX = owner.pos.x;
    _liveOwnerZ = owner.pos.z;
    _liveOwnerLeadX = owner.pos.x + owner.vel.x * 0.38;
    _liveOwnerLeadZ = owner.pos.z + owner.vel.z * 0.38;
  } else {
    _liveOwnerId = null;
    _liveOwnerTeam = null;
    _liveOwnerHoldingBall = false;
    _liveOwnerInBuildUp = false;
  }
  _liveOwnerPressed = false;
  _tmCountHome = 0;
  _tmCountAway = 0;
  _claimedCountHome = 0;
  _claimedCountAway = 0;
  _liveBallCrowdTotal = 0;
  let homeClosestSq = 9999;
  let awayClosestSq = 9999;
  const ballXNow = state.ball.pos.x;
  const ballZNow = state.ball.pos.z;
  _liveBallX = ballXNow;
  _liveBallZ = ballZNow;
  _liveIsCorner = state.activeRestart?.type === RestartType.CORNER;
  _liveIsGoalKick = state.activeRestart?.type === RestartType.GOAL_KICK;
  _liveGoalKickTeam = _liveIsGoalKick ? state.activeRestart!.team : null;
  _liveTargetReceiverId = state.ball.targetReceiverId;
  let homeSliderActive = false;
  let awaySliderActive = false;
  for (let i = 0; i < state.players.length; i++) {
    const m = state.players[i];
    if (m.slideTimer > 0.05) {
      if (m.team === TeamSide.HOME) homeSliderActive = true;
      else awaySliderActive = true;
    }
    if (m.role === PlayerRole.GK || isPlayerSentOff(state, m.id)) continue;
    if (owner !== null && m.team !== owner.team) {
      const ox = m.pos.x - owner.pos.x;
      const oz = m.pos.z - owner.pos.z;
      if (ox * ox + oz * oz < 6.2 * 6.2) {
        _liveOwnerPressed = true;
      }
    }
    const isHome = m.team === TeamSide.HOME;
    const dxB = m.pos.x - ballXNow;
    const dzB = m.pos.z - ballZNow;
    const dBallSq = dxB * dxB + dzB * dzB;
    if (dBallSq < 31.36) {
      _liveBallCrowdTotal++;
    }
    if (isHome) {
      if (dBallSq < homeClosestSq) homeClosestSq = dBallSq;
    } else {
      if (dBallSq < awayClosestSq) awayClosestSq = dBallSq;
    }
    const slot = isHome ? _tmCountHome++ : 11 + _tmCountAway++;
    if ((isHome && slot >= 11) || (!isHome && slot >= 22)) continue;
    _tmRef[slot] = m;
    _tmFutX[slot] = m.pos.x + m.vel.x * 0.28;
    _tmFutZ[slot] = m.pos.z + m.vel.z * 0.28;
    _tmPosX[slot] = m.pos.x;
    _tmPosZ[slot] = m.pos.z;
    _tmIndex[slot] = m.index;
    const teamClaimant = isHome ? _liveHomeClaimantId : _liveAwayClaimantId;
    _tmPriority[slot] = m.id === _liveOwnerId || m.id === teamClaimant ? 1 : 0;
  }
  _liveHomeClosestBallDist = homeClosestSq < 9999 ? Math.sqrt(homeClosestSq) : 99;
  _liveAwayClosestBallDist = awayClosestSq < 9999 ? Math.sqrt(awayClosestSq) : 99;
  _liveScoringPurpose22 = rt.scoringPurposeMode22;
  _liveTickActive = true;
  const existingScanBrain = getScanningPerceptionZeroGC(rt);
  if (runCoordEvenPhase || !existingScanBrain.initialized) {
    stepSpatialScanningBrainZeroGC(state, rt, dtCoordStep);
  }
  if (runCoordEvenPhase) {
    updateTransitionAndSacchiCompactnessZeroGC(
      state,
      rt,
      possessionTeam,
      defendingTeam,
      owner,
      dtCoordStep
    );
  }

  rt.assignAccum += effectiveDt;
  if (rt.assignAccum >= 0.125) {
    rt.assignAccum = 0;
    updateHungarianMarking(defendingTeam, state, rt);
  }

  if (runCoordOddPhase) {
    updateAdaptiveCoach(state, rt, dtCoordStep);
    stepPerceptualAwarenessDecimatedZeroGC(state, rt, dtCoordStep);
    stepTeamOffBallCollectiveAndGestures(
      state,
      rt,
      possessionTeam,
      defendingTeam,
      dtCoordStep
    );
    stepAttackingBrain(state, rt, possessionTeam, dtCoordStep);
    updateAttackingCombinations(state, rt, dtCoordStep);
    stepCommitmentLeasesZeroGC(state, rt, possessionTeam, dtCoordStep);
  }

  const cfg = DIFFICULTY_CONFIGS[state.difficulty];
  const arcScratch = getSharedArcScratch();
  const pressPtScratch = getSharedPressPointScratch();

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (
      (!state.aiAutoPlayActive && p.id === state.controlledPlayerId) ||
      p.slideTimer > 0 ||
      isPlayerSentOff(state, p.id)
    ) {
      continue;
    }

    if (p.runCooldownTimer > 0) p.runCooldownTimer = Math.max(0, p.runCooldownTimer - dt);
    if (p.callForBallTimer > 0) p.callForBallTimer = Math.max(0, p.callForBallTimer - dt);

    // v6.0 Pillar 3: Aerial hurdle jump (>=0.65m lower-leg capsule bottom) over oncoming sliding tacklers (<=0.55m)
    if ((p.team === TeamSide.HOME ? awaySliderActive : homeSliderActive)) {
      maybeTriggerSlideHurdleJumpZeroGC(p, state);
    }

    if (state.ball.ownerId === p.id) {
      updateUtilityBallCarrier(p, state, rt, dt, onWork);
      continue;
    }

    if (p.role === PlayerRole.GK) {
      if (p.diveTimer <= 0) {
        const gkSlot = getGlobalSlot(p);
        const gkBallDistSq =
          (state.ball.pos.x - p.pos.x) * (state.ball.pos.x - p.pos.x) +
          (state.ball.pos.z - p.pos.z) * (state.ball.pos.z - p.pos.z);
        const canReuseGkSubframe =
          gkSlot >= 0 &&
          gkBallDistSq > 18.0 * 18.0 &&
          !ballJustReleased &&
          (rt.positioning.cachedOffBallFlags22[gkSlot] & 128) !== 0 &&
          ((coordTick + gkSlot) & 3) !== 0;
        let gkRushing = false;
        if (canReuseGkSubframe) {
          _scratchTarget.x = rt.positioning.cachedOffBallTargetXZ22[gkSlot * 2];
          _scratchTarget.z = rt.positioning.cachedOffBallTargetXZ22[gkSlot * 2 + 1];
          gkRushing = (rt.positioning.cachedOffBallFlags22[gkSlot] & 2) !== 0;
        } else {
          computeSweeperGKPosition(p, state, rt, _scratchTarget);
          gkRushing = refineSweeperGKBisectorZeroGC(p, state, rt, _scratchTarget);
          if (gkSlot >= 0) {
            rt.positioning.cachedOffBallTargetXZ22[gkSlot * 2] = _scratchTarget.x;
            rt.positioning.cachedOffBallTargetXZ22[gkSlot * 2 + 1] = _scratchTarget.z;
            rt.positioning.cachedOffBallFlags22[gkSlot] = 128 | (gkRushing ? 2 : 0);
          }
        }
        const dx = _scratchTarget.x - p.pos.x;
        const dz = _scratchTarget.z - p.pos.z;
        const d = Math.hypot(dx, dz);
        const baseGkSpd = p.team === TeamSide.AWAY ? cfg.gkReflexSpeed * 1.15 : 6.2;
        const gkSpd = gkRushing
          ? Math.max(baseGkSpd * 1.25, clamp(p.topSpeedMps * 0.96, 8.0, 11.2))
          : baseGkSpd;
        const gkFaceAngle = gkRushing && d > 0.6
          ? Math.atan2(dz, dx)
          : Math.atan2(state.ball.pos.z - p.pos.z, state.ball.pos.x - p.pos.x);
        p.isSprinting = gkRushing && d > 0.8;
        if (d > 0.16) {
          const desiredGkSpd = Math.min(gkSpd, d * (gkRushing ? 7.2 : 5.6));
          const workJ = stepForceDrivenPlayerLocomotion(
            p,
            dx / d,
            dz / d,
            desiredGkSpd,
            gkFaceAngle,
            dt
          );
          if (onWork) onWork(p, workJ);
        } else {
          stepForceDrivenPlayerLocomotion(p, 0, 0, 0, gkFaceAngle, dt);
        }
      } else {
        p.isSprinting = false;
      }
      continue;
    }

    const teamHasBall = possessionTeam === p.team;
    const phase = determineMacroPhase(p.team, teamHasBall, state, rt);
    const dir = getAttackDir(p.team);
    const ownGoalX = -dir * PITCH_HALF_L;

    // 1. Incoming Pass / 3D Aerial Header Target Interception (meet ball cleanly via orthogonal cut, NEVER run parallel in front of the ball!)
    const activeTeamClaimant1 = p.team === TeamSide.HOME ? _liveHomeClaimantId : _liveAwayClaimantId;
    if (
      state.ball.ownerId === null &&
      state.ball.targetReceiverId === p.id &&
      (activeTeamClaimant1 === null || activeTeamClaimant1 === p.id)
    ) {
      const bvx = state.ball.vel.x;
      const bvz = state.ball.vel.z;
      const bSpd = Math.hypot(bvx, bvz);
      const curBallDist = distXZ(p.pos, state.ball.pos);
      let targetX = state.ball.pos.x;
      let targetZ = state.ball.pos.z;
      let isNearPassLunge = false;
      const ballToRecX = p.pos.x - state.ball.pos.x;
      const ballToRecZ = p.pos.z - state.ball.pos.z;
      let canMeetBeforeLanding = false;
      let meetAirX = state.ball.pos.x;
      let meetAirZ = state.ball.pos.z;
      if (state.ball.aerialLandingPos && bSpd > 1.2) {
        const uAirX = bvx / bSpd;
        const uAirZ = bvz / bSpd;
        const projAir = ballToRecX * uAirX + ballToRecZ * uAirZ;
        const landProjAir =
          (state.ball.aerialLandingPos.x - state.ball.pos.x) * uAirX +
          (state.ball.aerialLandingPos.z - state.ball.pos.z) * uAirZ;
        const perpAir = Math.abs(-ballToRecX * uAirZ + ballToRecZ * uAirX);
        if (projAir > -0.25 && projAir < landProjAir - 0.35 && perpAir <= 3.8) {
          const tPassAir = clamp(projAir / bSpd, 0.02, 1.4);
          const predYAir =
            state.ball.pos.y + state.ball.vel.y * tPassAir - 0.5 * BALL_GRAVITY * tPassAir * tPassAir;
          if (predYAir >= 0.14 && predYAir <= 1.72 * PLAYER_HEIGHT_SCALE) {
            canMeetBeforeLanding = true;
            const meetAlong = clamp(projAir - 0.28, 0.15, projAir);
            meetAirX = clamp(state.ball.pos.x + uAirX * meetAlong, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
            meetAirZ = clamp(state.ball.pos.z + uAirZ * meetAlong, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
          }
        }
      }

      if (state.ball.headerInterceptPos) {
        targetX = state.ball.headerInterceptPos.x;
        targetZ = state.ball.headerInterceptPos.z;
      } else if (canMeetBeforeLanding) {
        targetX = meetAirX;
        targetZ = meetAirZ;
        if (curBallDist <= 4.5) isNearPassLunge = true;
      } else if (
        state.ball.aerialLandingPos &&
        (state.ball.pos.y > 0.95 || state.ball.activePassType === ActionType.LOB_PASS)
      ) {
        targetX = state.ball.aerialLandingPos.x;
        targetZ = state.ball.aerialLandingPos.z;
        if (curBallDist <= 4.8) isNearPassLunge = true;
      } else if (bSpd > 1.0) {
        // Project onto the ball's velocity ray to find the orthogonal closest point P_perp (breaks the "running on the same line in front of the ball" bug!)
        const rx = p.pos.x - state.ball.pos.x;
        const rz = p.pos.z - state.ball.pos.z;
        const ux = bvx / bSpd;
        const uz = bvz / bSpd;
        const projAlongRay = rx * ux + rz * uz;
        const perpDist = Math.abs(-rx * uz + rz * ux);

        if (projAlongRay >= -0.45 && perpDist > 0.35 && perpDist <= 4.8) {
          // Player is laterally off the pass line: cut ORTHOGONALLY across the pass ray to meet the ball!
          const pMaxSpd = Math.max(4.8, p.topSpeedMps);
          const timeToLine = perpDist / pMaxSpd;
          const ballDistAtCut = Math.max(0.25, bSpd * (timeToLine + 0.08));
          const cutDistAlongRay = clamp(
            projAlongRay > ballDistAtCut
              ? projAlongRay - Math.min(1.6, (projAlongRay - ballDistAtCut) * 0.45)
              : Math.max(projAlongRay, ballDistAtCut),
            0.25,
            Math.max(1.2, bSpd * 0.95)
          );
          targetX = clamp(state.ball.pos.x + ux * cutDistAlongRay, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
          targetZ = clamp(state.ball.pos.z + uz * cutDistAlongRay, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
          if (perpDist <= 2.35 && curBallDist <= 4.2) {
            isNearPassLunge = true;
          }
        } else if (
          state.ball.activePassType === ActionType.THROUGH_BALL &&
          bSpd > 3.5 &&
          projAlongRay > -0.8 &&
          perpDist <= 0.65
        ) {
          // Already aligned on the through-ball ray: attack the ball at a tight lead point
          const meetDist = clamp(projAlongRay + clamp(curBallDist * 0.18, 0.45, 2.2), 0.5, Math.max(1.4, bSpd * 0.72));
          targetX = clamp(state.ball.pos.x + ux * meetDist, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
          targetZ = clamp(state.ball.pos.z + uz * meetDist, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
        } else if (projAlongRay > 0.25 && curBallDist > 0.65) {
          // Ball is coming straight along the line toward receiver: actively charge forward to meet it early (NEVER stand still waiting!)
          const meetDist = clamp(
            projAlongRay - Math.min(4.2, curBallDist * 0.48),
            0.20,
            Math.max(0.65, projAlongRay - 0.35)
          );
          targetX = clamp(state.ball.pos.x + ux * meetDist, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
          targetZ = clamp(state.ball.pos.z + uz * meetDist, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
          if (curBallDist <= 4.5) isNearPassLunge = true;
        } else {
          // Ball is beside or rolling past receiver: cut straight to a crisp 0.06s intercept!
          const shortT = clamp(curBallDist / 18.0, 0.02, 0.11);
          targetX = clamp(state.ball.pos.x + bvx * shortT, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
          targetZ = clamp(state.ball.pos.z + bvz * shortT, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
          if (curBallDist <= 3.0) isNearPassLunge = true;
        }
      }
      const dRec = Math.hypot(targetX - p.pos.x, targetZ - p.pos.z);
      const pSlotRec = getPlayerSlot(p);
      if (isNearPassLunge && p.stamina > 8) {
        realRt.sprintLaunchTimer[pSlotRec] = Math.max(realRt.sprintLaunchTimer[pSlotRec], 0.38);
        realRt.poseLockTimer[pSlotRec] = Math.max(realRt.poseLockTimer[pSlotRec], 0.04);
      }
      const estArrivalT = clamp(curBallDist / Math.max(4.5, bSpd), 0.08, 1.5);
      const activePrePlan =
        curBallDist < 24.0
          ? planPreReceptionActionZeroGC(p, state, rt, targetX, targetZ, estArrivalT)
          : PreReceptionPlan.NONE;
      if (dRec > 4.0 && p.scanTimer <= 0) p.scanTimer = 0.32;
      const toBallYaw = Math.atan2(state.ball.pos.z - p.pos.z, state.ball.pos.x - p.pos.x);
      // Half-turn open-hip anticipation: as the pass or cross closes in, pre-open pelvis partway toward planned exit or goal!
      let preRecYaw: number | undefined = curBallDist < 4.5 || dRec < 1.2 ? toBallYaw : undefined;
      if (
        activePrePlan !== PreReceptionPlan.NONE &&
        curBallDist < 4.8 &&
        dRec < 2.2 &&
        state.ball.headerInterceptPos === null
      ) {
        const planYaw = rt.prePlanYaw22[pSlotRec];
        const diffPlan = wrapAngle(planYaw - toBallYaw);
        // Keep chest/eyes seeing the ball (<= 0.65 rad half-turn) while opening hips cleanly toward next play
        const openHipOffset = clamp(diffPlan * 0.42, -0.65, 0.65);
        preRecYaw = wrapAngle(toBallYaw + openHipOffset);
      } else if (state.ball.activePassType === ActionType.LOB_PASS && curBallDist < 7.2 && dRec < 3.2) {
        const goalYaw = Math.atan2(-p.pos.z * 0.85, dir * PITCH_HALF_L - p.pos.x);
        const diffGoal = wrapAngle(goalYaw - toBallYaw);
        preRecYaw = wrapAngle(toBallYaw + clamp(diffGoal * 0.46, -0.72, 0.72));
      }
      p.settledAtTarget = false;
      const lungeMult = isNearPassLunge ? cfg.aiSpeedMultiplier * 1.10 : cfg.aiSpeedMultiplier;
      steerAI(
        p,
        targetX,
        targetZ,
        dRec > 0.22 || curBallDist > 0.9 || isNearPassLunge,
        lungeMult,
        dt,
        true,
        preRecYaw,
        onWork,
        state.stats.halfClockSeconds,
        false,
        !isNearPassLunge
      );
      continue;
    }

    const teamIC = getTeamIntercept(rt, p.team);
    const myTeamClaimantId = p.team === TeamSide.HOME ? _liveHomeClaimantId : _liveAwayClaimantId;
    const prPre = getTeamPressing(rt, p.team);
    const curBallDistPre1A = distXZ(p.pos, state.ball.pos);
    const isDesignatedBallChaser1A =
      p.id === myTeamClaimantId ||
      p.id === teamIC.primaryId ||
      (!teamHasBall && p.id === prPre.primaryId && curBallDistPre1A <= 4.2);

    // 1A. Near-Pass Orthogonal Cut & Localized Reflex Big-Step Interception:
    // Global claimant/interceptor cuts across wider pass lanes (<=8.8m), AND ANY alert nearby player (<=5.45m)
    // rapidly whip-pivots, takes an explosive large step-up across the passing lane, and extends a leg to cut the ball down!
    const isClosePassingBallReflexCandidate =
      !isDesignatedBallChaser1A &&
      state.ball.ownerId === null &&
      curBallDistPre1A <= 5.45 &&
      state.ball.pos.y <= 1.66 * PLAYER_HEIGHT_SCALE &&
      p.slideTimer <= 0 &&
      p.tackleCooldown <= 0;
    if (
      (isDesignatedBallChaser1A || isClosePassingBallReflexCandidate) &&
      state.ball.ownerId === null &&
      phase !== MacroPhase.SET_PIECE &&
      !(p.id === state.ball.lastTouchPlayerId && p.kickTimer > 0.06) &&
      state.ball.pos.y <= 1.68 * PLAYER_HEIGHT_SCALE
    ) {
      const bvx = state.ball.vel.x;
      const bvz = state.ball.vel.z;
      const bSpd = Math.hypot(bvx, bvz);
      const curBallDist = curBallDistPre1A;
      const isReflexLocalStep = !isDesignatedBallChaser1A;
      const isOpponentOrLoosePass = isReflexLocalStep
        ? intendedPassRec === null ||
          intendedPassRec.team !== p.team ||
          (distXZ(intendedPassRec.pos, state.ball.pos) > curBallDist + 4.0 && bSpd < 11.2)
        : intendedPassRec === null ||
          intendedPassRec.team !== p.team ||
          p.id === myTeamClaimantId ||
          distXZ(intendedPassRec.pos, state.ball.pos) > curBallDist + 3.8;
      const maxSearchDist = isReflexLocalStep ? 5.45 : 8.9;
      const isCloseSlowLooseGrab =
        isOpponentOrLoosePass && bSpd <= 1.25 && curBallDist <= (isReflexLocalStep ? 2.65 : 3.6);
      if (isOpponentOrLoosePass && (bSpd > 0.85 || isCloseSlowLooseGrab) && curBallDist <= maxSearchDist) {
        const rx = p.pos.x - state.ball.pos.x;
        const rz = p.pos.z - state.ball.pos.z;
        const ux = bSpd > 0.15 ? bvx / bSpd : Math.cos(p.pelvisYaw);
        const uz = bSpd > 0.15 ? bvz / bSpd : Math.sin(p.pelvisYaw);
        const projAlong = bSpd > 0.15 ? rx * ux + rz * uz : 0;
        const perpDist = bSpd > 0.15 ? Math.abs(-rx * uz + rz * ux) : curBallDist;
        const pSpd = Math.hypot(p.vel.x, p.vel.z);
        const timeBallToPerp = bSpd > 0.15 && projAlong > 0 ? projAlong / bSpd : 0.25;
        const pMaxSpd = Math.max(6.4, p.topSpeedMps * 1.18);
        const startupDelay = isReflexLocalStep
          ? pSpd < 1.2
            ? 0.020
            : 0.004
          : pSpd < 1.5
            ? 0.055
            : 0.008;
        // Account for explosive step-up + full outstretched leg lunge (~0.92m effective reach for local reflex cut)
        const timePlayerToPerp = Math.max(0, perpDist - (isReflexLocalStep ? 0.90 : 0.62)) / pMaxSpd + startupDelay;
        // Preserve authentic >20.5 m/s laser strikes through wide (>1.50m) gaps while cutting reachable nearby passes!
        const isEligiblePassSpeed = isReflexLocalStep
          ? !(bSpd > 20.5 && perpDist > 1.50)
          : teamHasBall ||
            state.ball.targetReceiverId === null ||
            bSpd <= 20.5 ||
            projAlong <= 1.4 ||
            perpDist <= 1.55;
        const maxProj = isReflexLocalStep ? 6.0 : 9.0;
        const maxPerp = isReflexLocalStep ? 2.95 : 3.85;
        const reactionMargin = isReflexLocalStep ? 0.30 : teamHasBall ? 0.30 : 0.24;

        if (
          isCloseSlowLooseGrab ||
          (isEligiblePassSpeed &&
            projAlong >= -0.78 &&
            projAlong <= maxProj &&
            perpDist <= maxPerp &&
            timePlayerToPerp <= timeBallToPerp + reactionMargin)
        ) {
          const cutAlong = isCloseSlowLooseGrab
            ? 0.08
            : clamp(
                Math.max(0.12, projAlong + (timePlayerToPerp - timeBallToPerp) * bSpd * 0.32),
                0.12,
                Math.min(isReflexLocalStep ? 5.0 : 8.4, bSpd * 0.68)
              );
          const cutX = clamp(state.ball.pos.x + ux * cutAlong, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
          const cutZ = clamp(state.ball.pos.z + uz * cutAlong, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
          const distToCut = Math.hypot(cutX - p.pos.x, cutZ - p.pos.z);

          // Ultra-rare inside-penalty-box desperate slide block ONLY for designated chaser when strictly aligned
          const liveCut = readLiveSkillsZeroGC(p);
          const cutDx = cutX - p.pos.x;
          const cutDz = cutZ - p.pos.z;
          const cutDirX = distToCut > 1e-4 ? cutDx / distToCut : Math.cos(p.pelvisYaw);
          const cutDirZ = distToCut > 1e-4 ? cutDz / distToCut : Math.sin(p.pelvisYaw);
          const cutFacingDot = Math.cos(p.pelvisYaw) * cutDirX + Math.sin(p.pelvisYaw) * cutDirZ;
          const teamAlreadySliding = p.team === TeamSide.HOME ? homeSliderActive : awaySliderActive;
          const canRareSlideCut =
            !isReflexLocalStep &&
            !teamHasBall &&
            !teamAlreadySliding &&
            (p.pos.x - ownGoalX) * dir < PENALTY_BOX_DEPTH + 1.5 &&
            cutFacingDot >= 0.80 &&
            pSpd >= 4.8 &&
            bSpd >= 7.0 &&
            bSpd <= 15.0 &&
            p.runCooldownTimer <= 0 &&
            p.tackleCooldown <= 0 &&
            state.ball.pos.y <= 0.30 * PLAYER_HEIGHT_SCALE &&
            perpDist >= 1.55 &&
            perpDist <= 1.95 * Math.min(1.05, liveCut.slideReachMult) &&
            curBallDist >= 1.80 &&
            curBallDist <= 2.45 &&
            timeBallToPerp >= 0.12 &&
            timeBallToPerp <= 0.24 &&
            ((state.tickCount + p.index * 17) % 29 === 0);

          if (canRareSlideCut) {
            const slideLeadX = state.ball.pos.x + bvx * timeBallToPerp - p.pos.x;
            const slideLeadZ = state.ball.pos.z + bvz * timeBallToPerp - p.pos.z;
            p.runCooldownTimer = 11.0;
            performSlideTackle(state, p, slideLeadX, slideLeadZ);
            continue;
          }

          // Explosive upright quick large step-up straight across the pass line to cleanly cut/intercept the ball!
          p.tacticalIntent = TacticalIntent.CUT_PASS_LANE;
          p.settledAtTarget = false;
          const pSlot = getPlayerSlot(p);
          const tIdx = p.team === TeamSide.HOME ? 0 : 1;
          if (!isReflexLocalStep) {
            realRt.predatorLungeSlot[tIdx] = pSlot;
          }
          const cutYaw = Math.atan2(cutDz, cutDx);
          realRt.sprintLaunchTimer[pSlot] = Math.max(realRt.sprintLaunchTimer[pSlot], isReflexLocalStep ? 0.40 : 0.46);
          realRt.poseLockTimer[pSlot] = 0;

          // Pre-plan immediate interception exit (1-touch counter pass, turn away from presser, or shield!)
          planPreReceptionActionZeroGC(
            p,
            state,
            rt,
            cutX,
            cutZ,
            clamp(Math.max(0.08, timeBallToPerp), 0.08, 0.95)
          );

          // Single clean whip-pivot target passed into steerAI below (eliminates double-torque fighting & spinning!)
          if (cutFacingDot < 0.78) {
            realRt.pelvisWhipLeadYaw[pSlot] = cutYaw;
            realRt.pelvisWhipTimer[pSlot] = Math.max(realRt.pelvisWhipTimer[pSlot], 0.22);
          }

          // Realistic athletic quick large step-up push-off (pure velocity impulse bounded by player athleticism, zero teleport!)
          if (distToCut <= 2.95 && distToCut > 0.10 && p.pos.y <= 0.08 && p.stumbleTimer <= 0) {
            const curAlongCut = p.vel.x * cutDirX + p.vel.z * cutDirZ;
            const stepUpTargetSpd = clamp(
              p.topSpeedMps * (0.68 + liveCut.effAnticipationNorm * 0.11),
              4.9,
              7.55
            );
            if (curAlongCut < stepUpTargetSpd) {
              const stepImpulse = Math.min(stepUpTargetSpd - curAlongCut, (18.2 + liveCut.effAnticipationNorm * 6.0) * dt);
              p.vel.x += cutDirX * stepImpulse;
              p.vel.z += cutDirZ * stepImpulse;
            }
          }

          // Realistic outstretched-leg interception cut (supports front, diagonal, AND sideways/oblique lunges up to waist height!)
          const ballDxNow = state.ball.pos.x - p.pos.x;
          const ballDzNow = state.ball.pos.z - p.pos.z;
          const ballFacingDot =
            curBallDist > 1e-4
              ? (Math.cos(p.pelvisYaw) * ballDxNow + Math.sin(p.pelvisYaw) * ballDzNow) / curBallDist
              : 1.0;
          const ballHorizSpdCut = Math.hypot(state.ball.vel.x, state.ball.vel.z);
          if (
            ballHorizSpdCut >= 4.8 &&
            curBallDist >= 0.44 &&
            curBallDist <= 2.38 &&
            distToCut <= 2.18 &&
            (distToCut >= 0.35 || !teamHasBall) &&
            ballFacingDot > -0.28 &&
            state.ball.pos.y <= 0.82 * PLAYER_HEIGHT_SCALE &&
            p.kickTimer <= 0 &&
            p.slideTimer <= 0
          ) {
            p.animAction = PlayerAnimAction.LIGHT_TACKLE;
            p.animDuration = 0.36;
            p.animTimer = Math.max(p.animTimer, 0.32);
            const reachDirX = curBallDist > 1e-4 ? ballDxNow / curBallDist : cutDirX;
            const reachDirZ = curBallDist > 1e-4 ? ballDzNow / curBallDist : cutDirZ;
            const bootBack = BALL_RADIUS * BALL_VISUAL_SCALE * 0.72;
            setBootContactTargetZeroGC(
              realRt,
              p,
              state.ball.pos.x - reachDirX * bootBack,
              Math.max(0.03, state.ball.pos.y - BALL_RADIUS * 0.54),
              state.ball.pos.z - reachDirZ * bootBack,
              0.98
            );
            realRt.touchSensitivityPulse22[pSlot] = Math.max(realRt.touchSensitivityPulse22[pSlot], 0.94);
          }

          const lungeBoost =
            distToCut <= 3.35 && (isReflexLocalStep || teamHasBall || pSpd >= 0.45)
              ? cfg.aiSpeedMultiplier * clamp(1.12 + liveCut.effAnticipationNorm * 0.10, 1.10, 1.22)
              : cfg.aiSpeedMultiplier;
          steerAI(
            p,
            cutX,
            cutZ,
            p.stamina > 6,
            lungeBoost,
            dt,
            true,
            cutYaw,
            onWork,
            state.stats.halfClockSeconds,
            false,
            false
          );
          continue;
        }
      }
    }

    // 1B. Pre-Branch Dual-Team Multi-Horizon Loose-Ball & Pass-Ray Interception (AC-004) + Aggressive Fight-for-Ball
    const curBallDistFor1B = distXZ(p.pos, state.ball.pos);
    const intendedRecDist =
      intendedPassRec !== null ? distXZ(intendedPassRec.pos, state.ball.pos) : 999;
    const hasSameTeamIntendedRec =
      intendedPassRec !== null &&
      intendedPassRec.team === p.team &&
      !isPlayerSentOff(state, intendedPassRec.id) &&
      intendedRecDist <= curBallDistFor1B + 4.5;
    if (
      state.ball.ownerId === null &&
      !hasSameTeamIntendedRec &&
      teamIC.active &&
      teamIC.primaryId === p.id
    ) {
      p.tacticalIntent = TacticalIntent.CUT_PASS_LANE;
      p.settledAtTarget = false;
      const pSlot = getPlayerSlot(p);
      const tIdx = p.team === TeamSide.HOME ? 0 : 1;
      realRt.predatorLungeSlot[tIdx] = pSlot;
      const curBallDist = curBallDistFor1B;
      const toBallYaw = Math.atan2(state.ball.pos.z - p.pos.z, state.ball.pos.x - p.pos.x);
      if (curBallDist < 12.0 && p.stamina > 12) {
        realRt.sprintLaunchTimer[pSlot] = Math.max(realRt.sprintLaunchTimer[pSlot], 0.72);
      }
      // Compute orthogonal cut point on ball ray when on <=11.5 m/s passes or alongside the ball so interceptor cuts across the pass line instead of running parallel!
      const bvx = state.ball.vel.x;
      const bvz = state.ball.vel.z;
      const bSpd = Math.hypot(bvx, bvz);
      const pSpd = Math.hypot(p.vel.x, p.vel.z);
      const rx = p.pos.x - state.ball.pos.x;
      const rz = p.pos.z - state.ball.pos.z;
      const ux = bSpd > 0.1 ? bvx / bSpd : 1;
      const uz = bSpd > 0.1 ? bvz / bSpd : 0;
      const projAlong = rx * ux + rz * uz;
      const perpDist = Math.abs(-rx * uz + rz * ux);
      // Turn Upgrade #7: Close-Ball Anti-Orbit Direct Step-On — step directly onto slow close loose balls instead of lateral ray-cut orbiting
      const isCloseSlowBallStepOn = curBallDist < 0.95 && bSpd < 3.2;
      const isWideLaserPass1B =
        !teamHasBall && state.ball.targetReceiverId !== null && bSpd > 14.8 && perpDist > 1.05;
      const useOrthogonalRayCut =
        !isCloseSlowBallStepOn &&
        !isWideLaserPass1B &&
        bSpd > 1.5 &&
        curBallDist < 10.5 &&
        (teamHasBall || state.ball.targetReceiverId === null || bSpd <= 14.8 || projAlong <= 1.0);

      if (useOrthogonalRayCut) {
        const cutDist =
          projAlong > 0.25
            ? clamp(projAlong - Math.min(2.2, perpDist * 0.35), 0.20, Math.min(7.5, bSpd * 0.72))
            : clamp(curBallDist / 17.0, 0.02, 0.12) * bSpd;
        const directX = clamp(state.ball.pos.x + ux * cutDist, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
        const directZ = clamp(state.ball.pos.z + uz * cutDist, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
        if (curBallDist < 10.5) {
          const estLooseArrive = clamp(curBallDist / Math.max(5.0, bSpd + pSpd * 0.5), 0.10, 1.35);
          planPreReceptionActionZeroGC(p, state, rt, directX, directZ, estLooseArrive);
        }
        steerAI(
          p,
          directX,
          directZ,
          curBallDist > 0.22 && p.stamina > 6,
          cfg.aiSpeedMultiplier * (curBallDist <= 2.6 && pSpd >= 1.0 && bSpd <= 14.8 ? 1.10 : 1.0),
          dt,
          true,
          toBallYaw,
          onWork
        );
      } else if (curBallDist < 8.5 || (bSpd < 4.5 && curBallDist < 13.5)) {
        const toBx = state.ball.pos.x - p.pos.x;
        const toBz = state.ball.pos.z - p.pos.z;
        const movingAway = toBx * bvx + toBz * bvz > 0;
        const shortLead = isCloseSlowBallStepOn
          ? 0.02
          : isWideLaserPass1B
            ? 0.0
            : movingAway
              ? clamp(curBallDist / 19.0, 0.02, 0.09)
              : clamp(curBallDist / 13.0, 0.03, 0.16);
        let directX = clamp(state.ball.pos.x + bvx * shortLead, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
        let directZ = clamp(state.ball.pos.z + bvz * shortLead, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
        // Smart Loose-Ball Body-Screen AI (1B interceptor): step subtly across a close rival's path to shield the ball
        if (curBallDist < 5.8 && !isWideLaserPass1B) {
          let nearestBallOpp: PlayerState | null = null;
          let nearestOppBallDist = 5.0;
          for (let j = 0; j < state.players.length; j++) {
            const opp = state.players[j];
            if (opp.team === p.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) {
              continue;
            }
            const od = Math.hypot(opp.pos.x - state.ball.pos.x, opp.pos.z - state.ball.pos.z);
            if (od < nearestOppBallDist) {
              nearestOppBallDist = od;
              nearestBallOpp = opp;
            }
          }
          if (nearestBallOpp) {
            const liveP = readLiveSkillsZeroGC(p);
            const canScreen =
              curBallDist <= nearestOppBallDist + 0.75 &&
              (liveP.effStrengthScalar >= 0.70 || liveP.effSpatialIqNorm >= 0.56 || curBallDist < 2.8);
            if (canScreen) {
              const bToOppX = nearestBallOpp.pos.x - state.ball.pos.x;
              const bToOppZ = nearestBallOpp.pos.z - state.ball.pos.z;
              const bToOppLen = Math.hypot(bToOppX, bToOppZ);
              if (bToOppLen > 0.25) {
                const closeBallFade = clamp((curBallDist - 0.18) / 0.85, 0.22, 1.0);
                const screenOffset =
                  clamp(
                    0.38 + liveP.effStrengthScalar * 0.14 + liveP.effSpatialIqNorm * 0.10,
                    0.36,
                    0.62
                  ) * closeBallFade;
                const proxBlend = clamp(1.0 - curBallDist / 5.8, 0.25, 1.0);
                directX = clamp(
                  directX + (bToOppX / bToOppLen) * screenOffset * proxBlend,
                  -PLAYABLE_BOUND_X,
                  PLAYABLE_BOUND_X
                );
                directZ = clamp(
                  directZ + (bToOppZ / bToOppLen) * screenOffset * proxBlend,
                  -PLAYABLE_BOUND_Z,
                  PLAYABLE_BOUND_Z
                );
                const toOppYaw = Math.atan2(
                  nearestBallOpp.pos.z - p.pos.z,
                  nearestBallOpp.pos.x - p.pos.x
                );
                const oppDistP = Math.hypot(
                  nearestBallOpp.pos.x - p.pos.x,
                  nearestBallOpp.pos.z - p.pos.z
                );
                const screenSide = Math.sin(wrapAngle(toOppYaw - p.pelvisYaw)) >= 0 ? 1 : -1;
                setArmCoverIntentZeroGC(
                  realRt,
                  pSlot,
                  ArmCoverMode.LOOSE_BALL_SCREEN,
                  screenSide,
                  clamp(0.36 + proxBlend * 0.54, 0.36, 0.90),
                  0.16,
                  toOppYaw,
                  oppDistP
                );
              }
            }
          }
        }
        steerAI(
          p,
          directX,
          directZ,
          !isWideLaserPass1B && curBallDist > 0.22 && p.stamina > 6,
          cfg.aiSpeedMultiplier,
          dt,
          !isWideLaserPass1B,
          toBallYaw,
          onWork
        );
      } else {
        const arc = steerArcSafeZeroGC(
          p,
          teamIC.interceptPt.x,
          teamIC.interceptPt.z,
          p.stamina > 10,
          state.ball.pos,
          arcScratch
        );
        steerAI(
          p,
          arc.tx,
          arc.tz,
          p.stamina > 10,
          cfg.aiSpeedMultiplier,
          dt,
          true,
          arc.desiredPelvisYawOverride,
          onWork
        );
      }
      continue;
    }

    // 1C. Strict Single-Claimant Loose-Ball Fight & Close-Ball Decisiveness Guard:
    // ONLY the team's designated single claimant fights for a loose ball (NEVER 2-3 teammates clumping together!).
    if (
      state.ball.ownerId === null &&
      phase !== MacroPhase.SET_PIECE &&
      p.id === myTeamClaimantId &&
      p.id !== state.ball.targetReceiverId &&
      !(p.id === state.ball.lastTouchPlayerId && p.kickTimer > 0.06) &&
      state.ball.pos.y <= 2.65 * PLAYER_HEIGHT_SCALE
    ) {
      const bdx = state.ball.pos.x - p.pos.x;
      const bdz = state.ball.pos.z - p.pos.z;
      const bDist = Math.hypot(bdx, bdz);
      if (bDist < 26.0) {
        p.tacticalIntent = TacticalIntent.PRESS_BALL;
        p.settledAtTarget = false;
        const bvx = state.ball.vel.x;
        const bvz = state.ball.vel.z;
        const bSpd = Math.hypot(bvx, bvz);
        let interceptX = state.ball.pos.x;
        let interceptZ = state.ball.pos.z;
        let isWideLaserPass1C = false;
        if (bSpd > 1.4 && !(bDist < 0.95 && bSpd < 3.2)) {
          const rx = p.pos.x - state.ball.pos.x;
          const rz = p.pos.z - state.ball.pos.z;
          const ux = bvx / bSpd;
          const uz = bvz / bSpd;
          const projAlong = rx * ux + rz * uz;
          const perpDist1C = Math.abs(-rx * uz + rz * ux);
          isWideLaserPass1C =
            !teamHasBall && state.ball.targetReceiverId !== null && bSpd > 14.8 && perpDist1C > 1.05;
          if (!isWideLaserPass1C && (teamHasBall || state.ball.targetReceiverId === null || bSpd <= 14.8 || projAlong <= 1.0)) {
            const cutAlong =
              projAlong > 0.25
                ? clamp(projAlong * 0.72, 0.20, Math.min(7.0, bSpd * 0.68))
                : clamp(bDist / 16.0, 0.03, 0.16) * bSpd;
            interceptX = clamp(state.ball.pos.x + ux * cutAlong, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
            interceptZ = clamp(state.ball.pos.z + uz * cutAlong, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
          } else {
            const leadT = isWideLaserPass1C ? 0.0 : clamp(bDist / 15.0, 0.03, 0.20);
            interceptX = clamp(state.ball.pos.x + bvx * leadT, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
            interceptZ = clamp(state.ball.pos.z + bvz * leadT, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
          }
        }
        // Smart Loose-Ball Body-Screen AI: step subtly across a close rival's line to seal the ball cleanly
        if (bDist < 5.8 && !isWideLaserPass1C) {
          let nearestBallOpp: PlayerState | null = null;
          let nearestOppBallDist = 5.0;
          for (let j = 0; j < state.players.length; j++) {
            const opp = state.players[j];
            if (opp.team === p.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) {
              continue;
            }
            const od = Math.hypot(opp.pos.x - state.ball.pos.x, opp.pos.z - state.ball.pos.z);
            if (od < nearestOppBallDist) {
              nearestOppBallDist = od;
              nearestBallOpp = opp;
            }
          }
          if (nearestBallOpp) {
            const liveP = readLiveSkillsZeroGC(p);
            const canScreen =
              bDist <= nearestOppBallDist + 0.75 &&
              (liveP.effStrengthScalar >= 0.70 || liveP.effSpatialIqNorm >= 0.56 || bDist < 2.8);
            if (canScreen) {
              const bToOppX = nearestBallOpp.pos.x - state.ball.pos.x;
              const bToOppZ = nearestBallOpp.pos.z - state.ball.pos.z;
              const bToOppLen = Math.hypot(bToOppX, bToOppZ);
              if (bToOppLen > 0.25) {
                const screenOffset = clamp(
                  0.38 + liveP.effStrengthScalar * 0.14 + liveP.effSpatialIqNorm * 0.10,
                  0.36,
                  0.62
                );
                const proxBlend = clamp(1.0 - bDist / 5.8, 0.25, 1.0);
                interceptX = clamp(
                  interceptX + (bToOppX / bToOppLen) * screenOffset * proxBlend,
                  -PLAYABLE_BOUND_X,
                  PLAYABLE_BOUND_X
                );
                interceptZ = clamp(
                  interceptZ + (bToOppZ / bToOppLen) * screenOffset * proxBlend,
                  -PLAYABLE_BOUND_Z,
                  PLAYABLE_BOUND_Z
                );
                const toOppYaw = Math.atan2(
                  nearestBallOpp.pos.z - p.pos.z,
                  nearestBallOpp.pos.x - p.pos.x
                );
                const oppDistP = Math.hypot(
                  nearestBallOpp.pos.x - p.pos.x,
                  nearestBallOpp.pos.z - p.pos.z
                );
                const screenSide = Math.sin(wrapAngle(toOppYaw - p.pelvisYaw)) >= 0 ? 1 : -1;
                const realRt = getOrCreateRealismRuntime(state);
                setArmCoverIntentZeroGC(
                  realRt,
                  getPlayerSlot(p),
                  ArmCoverMode.LOOSE_BALL_SCREEN,
                  screenSide,
                  clamp(0.36 + proxBlend * 0.54, 0.36, 0.90),
                  0.16,
                  toOppYaw,
                  oppDistP
                );
              }
            }
          }
        }
        const toBallYaw = Math.atan2(bdz, bdx);
        steerAI(
          p,
          interceptX,
          interceptZ,
          !isWideLaserPass1C && bDist > 0.20 && p.stamina > 6,
          cfg.aiSpeedMultiplier * (!isWideLaserPass1C && bDist <= 2.6 ? 1.10 : 1.0),
          dt,
          !isWideLaserPass1C,
          toBallYaw,
          onWork
        );
        continue;
      }
    } else if (
      owner !== null &&
      owner.team !== p.team &&
      phase !== MacroPhase.SET_PIECE &&
      !owner.isHoldingBall
    ) {
      // Strictly ONLY the single primary presser closes inside 9.5m on the opponent carrier — ZERO 2nd/3rd defender swarming, ZERO slowdown!
      const pr = getTeamPressing(rt, p.team);
      if (p.id === pr.primaryId) {
        const bdx = state.ball.pos.x - p.pos.x;
        const bdz = state.ball.pos.z - p.pos.z;
        const bDist = Math.hypot(bdx, bdz);
        if (bDist < 9.5) {
          p.tacticalIntent = TacticalIntent.PRESS_BALL;
          p.settledAtTarget = false;
          if (!evaluateLaw12SafeTackleZeroGC(p, owner, state, rt)) {
            const toBallYaw = Math.atan2(bdz, bdx);
            const carrierLead = clamp(bDist / 16.0, 0.04, 0.16);
            let pressX = state.ball.pos.x + owner.vel.x * carrierLead;
            let pressZ = state.ball.pos.z + owner.vel.z * carrierLead;

            // Strength-vs-Agility Press Angling against a shielding carrier:
            // Stronger defenders contest directly through the hip; lighter/quicker defenders arc around the shield to the exposed ball side.
            if (owner.shielding > 0.24 && bDist < 3.8) {
              const liveDef = readLiveSkillsZeroGC(p);
              const liveOwn = readLiveSkillsZeroGC(owner);
              const defPow = computePhysicalCombatPower(
                liveDef.effStrengthScalar,
                p.massKg,
                p.balance,
                liveDef.effBalanceNorm,
                p.matchStamina
              );
              const ownPow = computePhysicalCombatPower(
                liveOwn.effStrengthScalar,
                owner.massKg,
                owner.balance,
                liveOwn.effBalanceNorm,
                owner.matchStamina
              );
              if (defPow >= ownPow * 1.05) {
                // Assertive hip/shoulder contest to unbalance shielding carrier
                pressX = clamp(
                  pressX + (owner.pos.x - pressX) * 0.35,
                  -PLAYABLE_BOUND_X,
                  PLAYABLE_BOUND_X
                );
                pressZ = clamp(
                  pressZ + (owner.pos.z - pressZ) * 0.35,
                  -PLAYABLE_BOUND_Z,
                  PLAYABLE_BOUND_Z
                );
                if (bDist < 2.2) {
                  const toOwnYaw = Math.atan2(owner.pos.z - p.pos.z, owner.pos.x - p.pos.x);
                  const ownDistP = Math.hypot(owner.pos.x - p.pos.x, owner.pos.z - p.pos.z);
                  const chkSide = Math.sin(wrapAngle(toOwnYaw - p.pelvisYaw)) >= 0 ? 1 : -1;
                  setArmCoverIntentZeroGC(
                    getOrCreateRealismRuntime(state),
                    getPlayerSlot(p),
                    ArmCoverMode.DEF_ARM_CHECK,
                    chkSide,
                    clamp((2.2 - bDist) / 1.4, 0.30, 0.78),
                    0.14,
                    toOwnYaw,
                    ownDistP
                  );
                }
              } else if (defPow < ownPow * 0.95) {
                // Creative wrap-around arc toward the carrier's exposed far-foot side
                const arcSide = owner.shieldArmSide !== 0 ? -owner.shieldArmSide : 1;
                const arcAngle = wrapAngle(owner.pelvisYaw + arcSide * (Math.PI * 0.5));
                const arcDist = clamp(0.62 + (1.0 - defPow / Math.max(0.45, ownPow)) * 0.90, 0.58, 0.88);
                pressX = clamp(
                  pressX + Math.cos(arcAngle) * arcDist,
                  -PLAYABLE_BOUND_X,
                  PLAYABLE_BOUND_X
                );
                pressZ = clamp(
                  pressZ + Math.sin(arcAngle) * arcDist,
                  -PLAYABLE_BOUND_Z,
                  PLAYABLE_BOUND_Z
                );
              }
            }

            steerAI(
              p,
              pressX,
              pressZ,
              bDist > 0.20 && p.stamina > 5,
              cfg.aiSpeedMultiplier,
              dt,
              true,
              toBallYaw,
              onWork
            );
          }
          continue;
        }
      }
    }

    // 2. Set-Piece Phase Gate (Corners, Goal Kicks, Throw-Ins, DFK/IDFK/PK) + READ-ONLY-Safe D2 Hybrid Wrapper
    if (phase === MacroPhase.SET_PIECE) {
      const hasSpTarget = computeSetPieceTarget(p, state, rt, _scratchTarget);
      if (
        hasSpTarget ||
        (state.activeRestart?.type === RestartType.GOAL_KICK && p.team !== state.activeRestart.team)
      ) {
        if (!hasSpTarget) {
          _scratchTarget.x = p.pos.x;
          _scratchTarget.y = 0;
          _scratchTarget.z = p.pos.z;
        }
        refineSetPieceHybridZeroGC(p, state, rt, _scratchTarget);
        p.tacticalIntent = TacticalIntent.POSITIONAL;
        steerAI(
          p,
          _scratchTarget.x,
          _scratchTarget.z,
          distXZ(p.pos, _scratchTarget) > 12.0,
          cfg.aiSpeedMultiplier,
          dt,
          false,
          Math.atan2(state.ball.pos.z - p.pos.z, state.ball.pos.x - p.pos.x),
          onWork
        );
        continue;
      }
    }

    // 3. Defending Phases (Symmetric HOME & AWAY Role-Gated Pressing, Cover Rotation & Hybrid Marking)
    if (!teamHasBall) {
      p.callForBallTimer = 0;
      const tac = p.team === TeamSide.HOME ? rt.homeTactics : rt.awayTactics;
      const pr = getTeamPressing(rt, p.team);
      const bl = getTeamBackline(rt, p.team);

      const gkHoldsBall = owner !== null && owner.isHoldingBall;

      // 3A. Law-12 Foul-Safe Shot-Block / Standing Poke / Clean Slide (never challenge a GK holding ball)
      const dBallDef = distXZ(p.pos, state.ball.pos);
      const insideOwnBox3A =
        (p.pos.x - ownGoalX) * dir < PENALTY_BOX_DEPTH &&
        Math.abs(p.pos.z) < PENALTY_BOX_WIDTH * 0.5 &&
        dBallDef < 1.65;
      if (
        !gkHoldsBall &&
        (p.id === pr.primaryId ||
          (p.id === pr.coverDefenderId && dBallDef < 1.95) ||
          insideOwnBox3A) &&
        evaluateLaw12SafeTackleZeroGC(p, owner, state, rt)
      ) {
        continue;
      }

      const pressScale =
        tac.pressMode === 'LOW_BLOCK'
          ? 0.86
          : tac.pressMode === 'HIGH_PRESS'
            ? 1.24
            : tac.pressMode === 'GEGENPRESS'
              ? 1.42
              : 1.0;

      // 3B. Primary Presser with Curved +/-18 deg Cover-Shadow Approach + Predatory Ambush Press Trigger
      //     (respects GK holding distance when GK has ball in hands!)
      const looseBlockedByClaimant =
        state.ball.ownerId === null && myTeamClaimantId !== null && p.id !== myTeamClaimantId;
      const dBallForDefRole = dBallDef;
      const maxPrimaryPressDist =
        state.difficulty === DifficultyLevel.AMATEUR
          ? cfg.aiPressingRadius * 1.12 * pressScale
          : Math.max(16.0, cfg.aiPressingRadius * 2.1 * pressScale);
      if (
        !gkHoldsBall &&
        p.id === pr.primaryId &&
        !looseBlockedByClaimant &&
        dBallForDefRole < maxPrimaryPressDist
      ) {
        p.tacticalIntent = TacticalIntent.PRESS_BALL;
        const dBall = dBallForDefRole;
        const defRoleSlot = getGlobalSlot(p);
        if (
          !ballJustReleased &&
          dBall > 4.2 &&
          defRoleSlot >= 0 &&
          (steerCacheForTick.defRoleFlags22[defRoleSlot] & 3) === 1 &&
          coordTick - steerCacheForTick.defRoleEpoch22[defRoleSlot] < (isHighFreq120Hz ? 4 : 2)
        ) {
          const rf = steerCacheForTick.defRoleFlags22[defRoleSlot];
          steerAI(
            p,
            steerCacheForTick.defRoleTx22[defRoleSlot],
            steerCacheForTick.defRoleTz22[defRoleSlot],
            (rf & 4) !== 0,
            cfg.aiSpeedMultiplier,
            dt,
            true,
            (rf & 8) !== 0 ? steerCacheForTick.defRoleYaw22[defRoleSlot] : undefined,
            onWork
          );
          continue;
        }
        computeCoverShadowApproachZeroGC(p, state, rt, pressPtScratch);
        const dPressPt = distXZ(p.pos, pressPtScratch);

        const floatingPassTrapCue =
          state.ball.ownerId === null &&
          state.ball.targetReceiverId !== null &&
          state.ball.pos.y > 0.42;
        const heavyTrapCue = owner !== null && owner.trapTimer > 0.14;
        const backTurnedCue = bl.ballPressure === 'CLOSED';
        const freeDribblerCue = owner !== null && !gkHoldsBall && dBall > 2.2;
        const isAmbushTrigger =
          (floatingPassTrapCue || heavyTrapCue || backTurnedCue || freeDribblerCue) && dBall < 22.0;

        if ((isAmbushTrigger || freeDribblerCue) && p.stamina > 10) {
          const pSlot = getPlayerSlot(p);
          const tIdx = p.team === TeamSide.HOME ? 0 : 1;
          realRt.ambushActiveSlot[tIdx] = pSlot;
          realRt.sprintLaunchTimer[pSlot] = Math.max(realRt.sprintLaunchTimer[pSlot], freeDribblerCue ? 0.85 : 0.78);
          if (!freeDribblerCue && realRt.predatorRingCooldown[pSlot] <= 0 && dBall > 2.2) {
            realRt.predatorRingCooldown[pSlot] = 1.15;
            pushKineticPitchEventZeroGC(
              realRt,
              KineticPitchVfxKind.TACTICAL_ARC,
              p.pos.x,
              p.pos.z,
              Math.atan2(pressPtScratch.z - p.pos.z, pressPtScratch.x - p.pos.x),
              Math.min(4.2, dPressPt),
              0.44,
              0xf97316,
              pressPtScratch.x,
              pressPtScratch.z
            );
          }
        }

        const sprintThresh = isAmbushTrigger ? 0.22 : 0.38;
        const amateurMeasuredPress =
          state.difficulty === DifficultyLevel.AMATEUR && owner !== null && !owner.isSprinting;
        const wantSprint =
          !amateurMeasuredPress && (dPressPt > sprintThresh || freeDribblerCue) && p.stamina > 6;
        const arc = steerArcSafeZeroGC(
          p,
          pressPtScratch.x,
          pressPtScratch.z,
          wantSprint,
          state.ball.pos,
          arcScratch
        );
        if (defRoleSlot >= 0) {
          steerCacheForTick.defRoleTx22[defRoleSlot] = arc.tx;
          steerCacheForTick.defRoleTz22[defRoleSlot] = arc.tz;
          steerCacheForTick.defRoleYaw22[defRoleSlot] = arc.desiredPelvisYawOverride ?? 0;
          steerCacheForTick.defRoleFlags22[defRoleSlot] =
            1 | (wantSprint ? 4 : 0) | (arc.desiredPelvisYawOverride !== undefined ? 8 : 0);
          steerCacheForTick.defRoleEpoch22[defRoleSlot] = coordTick;
        }
        steerAI(
          p,
          arc.tx,
          arc.tz,
          wantSprint,
          cfg.aiSpeedMultiplier,
          dt,
          true,
          arc.desiredPelvisYawOverride,
          onWork
        );
        continue;
      }

      // 3C. INV-DEF-1 Mandatory Partner CB / #6 Cover Rotation Pinch (steps decisively across free/penetrating dribblers!)
      if (p.id === pr.coverDefenderId) {
        p.tacticalIntent = TacticalIntent.COVER_ROTATION;
        const defRoleSlot = getGlobalSlot(p);
        const primaryPl = pr.primaryId ? findPlayerByIdZeroGC(state.players, pr.primaryId) : null;
        const primaryDistToOwner = owner && primaryPl ? distXZ(primaryPl.pos, owner.pos) : 99;
        const primaryBeaten =
          owner !== null &&
          primaryPl !== null &&
          (primaryPl.pos.x - owner.pos.x) * dir > 0.85;
        const freeDribblerUnchallenged =
          owner !== null && !gkHoldsBall && primaryDistToOwner > 3.8;
        const urgentIntercept =
          owner !== null &&
          !gkHoldsBall &&
          (primaryPl === null || primaryBeaten || freeDribblerUnchallenged);

        if (
          !ballJustReleased &&
          !urgentIntercept &&
          defRoleSlot >= 0 &&
          (steerCacheForTick.defRoleFlags22[defRoleSlot] & 3) === 2 &&
          coordTick - steerCacheForTick.defRoleEpoch22[defRoleSlot] < (isHighFreq120Hz ? 4 : 2)
        ) {
          const rf = steerCacheForTick.defRoleFlags22[defRoleSlot];
          steerAI(
            p,
            steerCacheForTick.defRoleTx22[defRoleSlot],
            steerCacheForTick.defRoleTz22[defRoleSlot],
            (rf & 4) !== 0,
            cfg.aiSpeedMultiplier,
            dt,
            false,
            (rf & 8) !== 0 ? steerCacheForTick.defRoleYaw22[defRoleSlot] : undefined,
            onWork
          );
          continue;
        }

        if (urgentIntercept && owner) {
          // Step directly goal-side into the dribbler's path instead of backing off to a passive halo!
          _scratchTarget.x = clamp(
            owner.pos.x + owner.vel.x * 0.24 - dir * 0.85,
            -PITCH_HALF_L + 2.5,
            PITCH_HALF_L - 2.5
          );
          _scratchTarget.y = 0;
          _scratchTarget.z = clamp(
            owner.pos.z + owner.vel.z * 0.24 - Math.sign(owner.pos.z || 1) * 0.18,
            -PITCH_HALF_W + 2.0,
            PITCH_HALF_W - 2.0
          );
        } else {
          _scratchTarget.x = pr.coverTargetPos.x;
          _scratchTarget.y = 0;
          _scratchTarget.z = pr.coverTargetPos.z;
          applyDefensiveNonPresserBallStandoffZeroGC(
            p,
            _scratchTarget,
            false,
            pr.primaryId,
            teamIC.primaryId,
            state
          );
        }
        const dCov = distXZ(p.pos, _scratchTarget);
        const wantSprint =
          ((urgentIntercept && dCov > 0.7) ||
            dCov > 6.5 ||
            (owner !== null && owner.isSprinting && dCov > 2.4)) &&
          p.stamina > 8;
        const arc = steerArcSafeZeroGC(
          p,
          _scratchTarget.x,
          _scratchTarget.z,
          wantSprint,
          state.ball.pos,
          arcScratch
        );
        if (!urgentIntercept && defRoleSlot >= 0) {
          steerCacheForTick.defRoleTx22[defRoleSlot] = arc.tx;
          steerCacheForTick.defRoleTz22[defRoleSlot] = arc.tz;
          steerCacheForTick.defRoleYaw22[defRoleSlot] = arc.desiredPelvisYawOverride ?? 0;
          steerCacheForTick.defRoleFlags22[defRoleSlot] =
            2 | (wantSprint ? 4 : 0) | (arc.desiredPelvisYawOverride !== undefined ? 8 : 0);
          steerCacheForTick.defRoleEpoch22[defRoleSlot] = coordTick;
        }
        steerAI(
          p,
          arc.tx,
          arc.tz,
          wantSprint,
          cfg.aiSpeedMultiplier,
          dt,
          urgentIntercept,
          arc.desiredPelvisYawOverride,
          onWork
        );
        continue;
      }

      // 3D. Secondary Presser Sealing Dynamic Highest-xT Escape Pass Lane (active across midfield & attack)
      if (
        !gkHoldsBall &&
        p.id === pr.secondaryId &&
        (phase === MacroPhase.GEGENPRESS ||
          phase === MacroPhase.HIGH_PRESS ||
          dBallForDefRole < 32.0)
      ) {
        p.tacticalIntent = TacticalIntent.CUT_PASS_LANE;
        const defRoleSlot = getGlobalSlot(p);
        if (
          !ballJustReleased &&
          defRoleSlot >= 0 &&
          (steerCacheForTick.defRoleFlags22[defRoleSlot] & 3) === 3 &&
          coordTick - steerCacheForTick.defRoleEpoch22[defRoleSlot] < (isHighFreq120Hz ? 4 : 2)
        ) {
          const rf = steerCacheForTick.defRoleFlags22[defRoleSlot];
          steerAI(
            p,
            steerCacheForTick.defRoleTx22[defRoleSlot],
            steerCacheForTick.defRoleTz22[defRoleSlot],
            (rf & 4) !== 0,
            cfg.aiSpeedMultiplier,
            dt,
            false,
            (rf & 8) !== 0 ? steerCacheForTick.defRoleYaw22[defRoleSlot] : undefined,
            onWork,
            state.stats.halfClockSeconds
          );
          continue;
        }
        _scratchTarget.x = pr.escapeLaneMid.x;
        _scratchTarget.y = 0;
        _scratchTarget.z = pr.escapeLaneMid.z;
        applyDefensiveNonPresserBallStandoffZeroGC(
          p,
          _scratchTarget,
          false,
          pr.primaryId,
          teamIC.primaryId,
          state
        );
        const dLane = distXZ(p.pos, _scratchTarget);
        const wantSprint = (dLane > 3.6 || (owner !== null && dLane > 2.0)) && p.stamina > 10;
        if (!wantSprint && dLane < 2.8 && p.stamina > 10) {
          // Smooth tapered lateral lane-seal jockey (zero sudden step jumps when crossing distance gates)
          const laneGain = clamp((2.8 - dLane) / 1.4, 0, 1);
          const laneWave = Math.sin(state.stats.halfClockSeconds * 0.95 + p.index * 1.57);
          _scratchTarget.z = clamp(
            _scratchTarget.z + laneWave * 0.85 * laneGain,
            -PLAYABLE_BOUND_Z,
            PLAYABLE_BOUND_Z
          );
        }
        const arc = steerArcSafeZeroGC(
          p,
          _scratchTarget.x,
          _scratchTarget.z,
          wantSprint,
          state.ball.pos,
          arcScratch
        );
        if (defRoleSlot >= 0) {
          steerCacheForTick.defRoleTx22[defRoleSlot] = arc.tx;
          steerCacheForTick.defRoleTz22[defRoleSlot] = arc.tz;
          steerCacheForTick.defRoleYaw22[defRoleSlot] = arc.desiredPelvisYawOverride ?? 0;
          steerCacheForTick.defRoleFlags22[defRoleSlot] =
            3 | (wantSprint ? 4 : 0) | (arc.desiredPelvisYawOverride !== undefined ? 8 : 0);
          steerCacheForTick.defRoleEpoch22[defRoleSlot] = coordTick;
        }
        steerAI(
          p,
          arc.tx,
          arc.tz,
          wantSprint,
          cfg.aiSpeedMultiplier,
          dt,
          false,
          arc.desiredPelvisYawOverride,
          onWork,
          state.stats.halfClockSeconds
        );
        continue;
      }

      // 3E. Sacchi <= 25m Compact Block + Counterpress/Fallback + Bipartite Hungarian Runner Marking
      const markMap = p.team === TeamSide.HOME ? rt.homeMarkingMap : rt.awayMarkingMap;
      const markedOppId = markMap.get(p.id) || null;
      p.trackedOpponentId = markedOppId;
      if (markedOppId && markedOppId !== state.ball.ownerId) {
        const defSlot = getGlobalSlot(p);
        const canReuseDefSubframe =
          defSlot >= 0 &&
          !ballJustReleased &&
          !gkHoldsBall &&
          (rt.positioning.cachedOffBallFlags22[defSlot] & 64) !== 0 &&
          (isHighFreq120Hz ? (coordTick + defSlot) % 12 !== 0 : (coordTick + defSlot) % 6 !== 0);
        if (canReuseDefSubframe) {
          const cFlags = rt.positioning.cachedOffBallFlags22[defSlot];
          p.tacticalIntent = TacticalIntent.TRACK_RUNNER;
          steerAI(
            p,
            rt.positioning.cachedOffBallTargetXZ22[defSlot * 2],
            rt.positioning.cachedOffBallTargetXZ22[defSlot * 2 + 1],
            (cFlags & 2) !== 0,
            cfg.aiSpeedMultiplier,
            dt,
            (cFlags & 4) !== 0,
            (cFlags & 8) !== 0 ? rt.positioning.cachedOffBallYaw22[defSlot] : undefined,
            onWork,
            state.stats.halfClockSeconds
          );
          continue;
        }
        const opp = findPlayerByIdZeroGC(state.players, markedOppId);
        if (opp) {
          p.tacticalIntent = TacticalIntent.TRACK_RUNNER;
          computeSacchiMarkingTargetZeroGC(p, opp, state, rt, _scratchTarget);
          applyDefensiveNonPresserBallStandoffZeroGC(
            p,
            _scratchTarget,
            false,
            pr.primaryId,
            teamIC.primaryId,
            state
          );
          if (defSlot >= 0 && (rt.positioning.cachedOffBallFlags22[defSlot] & 64) !== 0) {
            const prevTx = rt.positioning.cachedOffBallTargetXZ22[defSlot * 2];
            const prevTz = rt.positioning.cachedOffBallTargetXZ22[defSlot * 2 + 1];
            const jumpSq = (_scratchTarget.x - prevTx) ** 2 + (_scratchTarget.z - prevTz) ** 2;
            if (jumpSq > 1.44 && jumpSq < 36.0) {
              _scratchTarget.x = prevTx + (_scratchTarget.x - prevTx) * 0.45;
              _scratchTarget.z = prevTz + (_scratchTarget.z - prevTz) * 0.45;
            }
          }

          const dTrack = Math.hypot(_scratchTarget.x - p.pos.x, _scratchTarget.z - p.pos.z);
          const needGkClearance = gkHoldsBall && distXZ(p.pos, state.ball.pos) < 11.2;
          const oppSprintingDanger = opp.isSprinting && dTrack > 2.2 && Math.hypot(opp.vel.x, opp.vel.z) > 5.2;
          const wantSprint = (dTrack > 3.8 || oppSprintingDanger || needGkClearance) && p.stamina > 12;
          if (!wantSprint && !needGkClearance && dTrack < 2.8 && p.stamina > 10) {
            // Smooth tapered lateral shadow-jockeying while facing ball/runner
            const jockeyGain = clamp((2.8 - dTrack) / 1.4, 0, 1);
            const defJockey = Math.sin(state.stats.halfClockSeconds * 0.92 + p.index * 1.47);
            _scratchTarget.z = clamp(
              _scratchTarget.z + defJockey * 0.85 * jockeyGain,
              -PLAYABLE_BOUND_Z,
              PLAYABLE_BOUND_Z
            );
          }
          const arc = steerArcSafeZeroGC(
            p,
            _scratchTarget.x,
            _scratchTarget.z,
            wantSprint,
            state.ball.pos,
            arcScratch
          );
          const toOppYaw = Math.atan2(opp.pos.z - p.pos.z, opp.pos.x - p.pos.x);
          const toBallYaw = Math.atan2(state.ball.pos.z - p.pos.z, state.ball.pos.x - p.pos.x);
          const ballManBlendYaw =
            !wantSprint && dTrack < 2.6
              ? toBallYaw +
                clamp(
                  Math.atan2(Math.sin(toOppYaw - toBallYaw), Math.cos(toOppYaw - toBallYaw)),
                  -1.15,
                  1.15
                ) *
                  0.45
              : arc.desiredPelvisYawOverride;
          if (defSlot >= 0) {
            rt.positioning.cachedOffBallTargetXZ22[defSlot * 2] = arc.tx;
            rt.positioning.cachedOffBallTargetXZ22[defSlot * 2 + 1] = arc.tz;
            rt.positioning.cachedOffBallYaw22[defSlot] = ballManBlendYaw ?? 0;
            rt.positioning.cachedOffBallFlags22[defSlot] =
              64 |
              (wantSprint ? 2 : 0) |
              (oppSprintingDanger || needGkClearance ? 4 : 0) |
              (ballManBlendYaw !== undefined ? 8 : 0);
          }
          steerAI(
            p,
            arc.tx,
            arc.tz,
            wantSprint,
            cfg.aiSpeedMultiplier,
            dt,
            oppSprintingDanger || needGkClearance,
            ballManBlendYaw,
            onWork,
            state.stats.halfClockSeconds
          );
          continue;
        }
      }
    }

    const prRef = getTeamPressing(rt, p.team);
    const pSlotGlobal = getGlobalSlot(p);

    // 4. Tier 2: Curved Pass-and-Go (One-Two) Attacking Arc (AC-003)
    if (teamHasBall && computeCurvedOneTwoTarget(p, state, rt, dt, _scratchTarget)) {
      p.tacticalIntent = TacticalIntent.RUN_THROUGH;
      applyDefensiveNonPresserBallStandoffZeroGC(
        p,
        _scratchTarget,
        teamHasBall,
        prRef.primaryId,
        teamIC.primaryId,
        state
      );
      tryAcquireCommitmentLeaseZeroGC(
        rt,
        pSlotGlobal,
        CommitmentLeaseTier.ONE_TWO_RUNNER,
        _scratchTarget.x,
        _scratchTarget.z,
        0.55,
        0.10
      );
      steerAI(
        p,
        _scratchTarget.x,
        _scratchTarget.z,
        p.stamina > 25,
        cfg.aiSpeedMultiplier,
        dt,
        true,
        undefined,
        onWork,
        state.stats.halfClockSeconds,
        false,
        true
      );
      continue;
    }

    // 4B. Tiers 3 & 4: Attacking Smart Brain v3.0 Off-Ball Priority (thirdMan > oneTwoRunners > reboundCrash > rushWave)
    const thirdMan = p.team === TeamSide.HOME ? rt.thirdManHome : rt.thirdManAway;
    const isActiveThirdManRunner = thirdMan.active && thirdMan.runnerId === p.id;
    const teamIdx = p.team === TeamSide.HOME ? 0 : 1;
    if (isActiveThirdManRunner && teamHasBall) {
      tryAcquireCommitmentLeaseZeroGC(
        rt,
        pSlotGlobal,
        CommitmentLeaseTier.THIRD_MAN,
        thirdMan.targetPos.x,
        thirdMan.targetPos.z,
        Math.max(0.25, thirdMan.timer),
        0.15
      );
    }
    const duePeriodicOffBallRefresh = isHighFreq120Hz
      ? (coordTick + pSlotGlobal) % 12 === 0
      : (coordTick + pSlotGlobal) % 6 === 0;
    const immediateOffBallRefresh =
      coordTick === 0 ||
      pSlotGlobal < 0 ||
      isActiveThirdManRunner ||
      state.chargeIndicator.activeAction !== null ||
      ballJustReleased ||
      (rt.positioning.cachedOffBallFlags22[pSlotGlobal] & 1) === 0 ||
      ((rt.positioning.cachedOffBallFlags22[pSlotGlobal] & 32) !== 0) !== teamHasBall ||
      duePeriodicOffBallRefresh;

    if (
      immediateOffBallRefresh &&
      (teamHasBall || rt.attacking.reboundCrashTimer[teamIdx] > 0) &&
      !isActiveThirdManRunner
    ) {
      const rushOwner =
        effectiveOwner && effectiveOwner.team === p.team && effectiveOwner.id !== p.id
          ? effectiveOwner
          : owner;
      const atkRush = computeAttackingOffBallRushZeroGC(p, rushOwner, state, rt, _scratchTarget);
      if (
        atkRush.applied &&
        ((atkRush.mode as any) === 'REBOUND_CRASH' ||
          (atkRush.mode as any) === 'RUSH_WAVE' ||
          (atkRush.mode as any) === 'SEAM_ATTACK' ||
          typeof atkRush.mode === 'number')
      ) {
        p.tacticalIntent = atkRush.intent;
        applyDefensiveNonPresserBallStandoffZeroGC(
          p,
          _scratchTarget,
          teamHasBall,
          prRef.primaryId,
          teamIC.primaryId,
          state,
          rt
        );
        if (pSlotGlobal >= 0) {
          rt.positioning.cachedOffBallTargetXZ22[pSlotGlobal * 2] = _scratchTarget.x;
          rt.positioning.cachedOffBallTargetXZ22[pSlotGlobal * 2 + 1] = _scratchTarget.z;
          rt.positioning.cachedOffBallYaw22[pSlotGlobal] = 0;
          rt.positioning.cachedOffBallFlags22[pSlotGlobal] =
            1 | (atkRush.wantSprint ? 2 : 0) | 4 | (teamHasBall ? 32 : 0);
        }
        const atkDirRush = getAttackDir(p.team);
        const inBoxCrossRush =
          owner !== null &&
          owner.pos.x * atkDirRush > PITCH_HALF_L - 44.0 &&
          Math.abs(owner.pos.z) > 13.5 &&
          p.pos.x * atkDirRush > PITCH_HALF_L - 36.0 &&
          Math.abs(p.pos.z) < 22.0;
        if (
          teamHasBall &&
          owner !== null &&
          (atkRush.candidateForCall ||
            inBoxCrossRush ||
            atkRush.intent === TacticalIntent.RUN_THROUGH ||
            atkRush.intent === TacticalIntent.OVERLAP_RUN)
        ) {
          maybeRaiseHandCallingForBallZeroGC(p, owner, state, rt, true);
        }
        steerAI(
          p,
          _scratchTarget.x,
          _scratchTarget.z,
          atkRush.wantSprint,
          cfg.aiSpeedMultiplier,
          dt,
          true,
          undefined,
          onWork,
          state.stats.halfClockSeconds,
          false,
          true
        );
        continue;
      }
    }

    // 5. Exact Off-Ball Precedence Hierarchy (tactics.ts READ-ONLY):
    //    thirdMan > oneTwoRunners > reboundCrash > rushWave > rotationPool/doubleMove > creativeOffBall > positioningSmartBrain
    //    -> followed by immutable post-clamp (restDefenseLockMask + applyCompactnessCutbackAndRestDefenseZeroGC)
    if (!immediateOffBallRefresh && pSlotGlobal >= 0) {
      const cFlags = rt.positioning.cachedOffBallFlags22[pSlotGlobal];
      const cTx = rt.positioning.cachedOffBallTargetXZ22[pSlotGlobal * 2];
      const cTz = rt.positioning.cachedOffBallTargetXZ22[pSlotGlobal * 2 + 1];
      const cSprint = (cFlags & 2) !== 0;
      const cUrgent = (cFlags & 4) !== 0;
      const cMicro = (cFlags & 8) !== 0;
      const cHasYaw = (cFlags & 16) !== 0;
      const cYaw = cHasYaw ? rt.positioning.cachedOffBallYaw22[pSlotGlobal] : undefined;

      if (!teamHasBall && _liveOwnerHoldingBall && _liveOwnerTeam !== p.team && distXZ(p.pos, state.ball.pos) < 12.2) {
        const effSprint = true;
        const arc = steerArcSafeZeroGC(p, cTx, cTz, effSprint, state.ball.pos, arcScratch);
        const desiredYaw =
          arc.desiredPelvisYawOverride !== undefined ? arc.desiredPelvisYawOverride : cYaw;
        steerAI(
          p,
          arc.tx,
          arc.tz,
          effSprint,
          cfg.aiSpeedMultiplier,
          dt,
          true,
          desiredYaw,
          onWork,
          state.stats.halfClockSeconds,
          cMicro
        );
      } else {
        if (teamHasBall && owner !== null && ((coordTick + pSlotGlobal) & 1) === 0) {
          const atkDirStag = getAttackDir(p.team);
          const inBoxCrossStag =
            owner.pos.x * atkDirStag > PITCH_HALF_L - 44.0 &&
            Math.abs(owner.pos.z) > 13.5 &&
            p.pos.x * atkDirStag > PITCH_HALF_L - 36.0 &&
            Math.abs(p.pos.z) < 22.0;
          if (
            cUrgent ||
            p.tacticalIntent === TacticalIntent.RUN_THROUGH ||
            p.tacticalIntent === TacticalIntent.OVERLAP_RUN ||
            inBoxCrossStag
          ) {
            maybeRaiseHandCallingForBallZeroGC(p, owner, state, rt, true);
          }
        }
        steerAI(
          p,
          cTx,
          cTz,
          cSprint,
          cfg.aiSpeedMultiplier,
          dt,
          cUrgent,
          cYaw,
          onWork,
          state.stats.halfClockSeconds,
          cMicro,
          teamHasBall && cUrgent
        );
      }

      continue;
    }

    p.trackedOpponentId = null;
    const res = computeFCIQPositionalTarget(p, teamHasBall, state, rt, _scratchTarget);
    const supportOwner =
      effectiveOwner && effectiveOwner.team === p.team && effectiveOwner.id !== p.id
        ? effectiveOwner
        : owner;
    const creativeOff = teamHasBall
      ? computeCreativeOffBallSupport(p, supportOwner, state, rt, _scratchTarget)
      : null;
    const baseWantSprint = creativeOff?.applied ? creativeOff.wantSprint : res.wantSprint;
    const baseIntent = creativeOff?.applied ? creativeOff.intent : res.intent;

    // Check Tier 5 active rotationPool or doubleMovePhase
    let inTier5RotationOrDoubleMove = p.doubleMovePhase > 0;
    if (!inTier5RotationOrDoubleMove && pSlotGlobal >= 0) {
      for (let rIdx = 0; rIdx < rt.rotationPool.length; rIdx++) {
        const lease = rt.rotationPool[rIdx];
        if (!lease.active || lease.team !== p.team) continue;
        if (
          lease.slots[0] === pSlotGlobal ||
          lease.slots[1] === pSlotGlobal ||
          lease.slots[2] === pSlotGlobal
        ) {
          inTier5RotationOrDoubleMove = true;
          break;
        }
      }
    }

    const offBall = resolvePlayerOffBallTarget(
      p,
      teamHasBall,
      state,
      rt,
      _scratchTarget,
      baseWantSprint,
      baseIntent
    );
    p.tacticalIntent = offBall.intent;
    let wantSprint = offBall.wantSprint;

    if (inTier5RotationOrDoubleMove && teamHasBall) {
      tryAcquireCommitmentLeaseZeroGC(
        rt,
        pSlotGlobal,
        CommitmentLeaseTier.ROTATION_DOUBLE_MOVE,
        _scratchTarget.x,
        _scratchTarget.z,
        0.45,
        0.06
      );
    }

    const higherPrecedenceLocked =
      isActiveThirdManRunner ||
      inTier5RotationOrDoubleMove ||
      Boolean(creativeOff?.applied) ||
      (teamHasBall &&
        (p.tacticalIntent === TacticalIntent.RUN_THROUGH ||
          p.tacticalIntent === TacticalIntent.OVERLAP_RUN));

    // Positioning Smart Brain 3x3 Stencil & Deadband Hysteresis (slots beneath creativeOffBall)
    if (!higherPrecedenceLocked) {
      refineOffBallPositionStencilZeroGC(p, teamHasBall, owner, state, rt, _scratchTarget);
      if (!teamHasBall) {
        enforceSacchiOutOfPossessionClampZeroGC(p, state, rt, _scratchTarget);
      }
    } else if (pSlotGlobal >= 0) {
      rt.positioning.pinnedTargetValid22[pSlotGlobal] = 0;
    }

    // Immutable Post-Clamp: Forcher et al. (2023) restDefenseLockMask + applyCompactnessCutbackAndRestDefenseZeroGC
    const defPost = applyCompactnessCutbackAndRestDefenseZeroGC(p, teamHasBall, state, rt, _scratchTarget);
    if (defPost.intentOverride) p.tacticalIntent = defPost.intentOverride;
    if (defPost.wantSprintOverride !== undefined) wantSprint = defPost.wantSprintOverride;

    // Out-of-possession non-presser ball-standoff, anti-clumping & live offside guard
    applyDefensiveNonPresserBallStandoffZeroGC(
      p,
      _scratchTarget,
      teamHasBall,
      prRef.primaryId,
      teamIC.primaryId,
      state,
      rt
    );

    if (
      teamHasBall &&
      owner &&
      distXZ(p.pos, owner.pos) < 34 &&
      !p.settledAtTarget
    ) {
      _scratchPassPt.x = _scratchTarget.x;
      _scratchPassPt.y = 0;
      _scratchPassPt.z = _scratchTarget.z;
      const { lateralClearSide, penalty } = evaluatePassLaneBlockPenalty(
        owner.pos,
        _scratchPassPt,
        p.team,
        state.players
      );
      if (penalty > 1.35) {
        _scratchTarget.z += lateralClearSide * 3.4;
      }
    }

    _scratchTarget.x = clamp(_scratchTarget.x, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
    _scratchTarget.z = clamp(_scratchTarget.z, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);

    // Trigger Realistic "Ask for Ball" Raised-Hand Signal when open, running in behind, or expecting a flank cross in the box!
    const atkDirCall = getAttackDir(p.team);
    const inBoxCrossSituation =
      owner !== null &&
      owner.pos.x * atkDirCall > PITCH_HALF_L - 44.0 &&
      Math.abs(owner.pos.z) > 13.5 &&
      p.pos.x * atkDirCall > PITCH_HALF_L - 36.0 &&
      Math.abs(p.pos.z) < 22.0;
    const wantCallForBall =
      res.candidateForCall ||
      Boolean(creativeOff?.candidateForCall) ||
      p.tacticalIntent === TacticalIntent.RUN_THROUGH ||
      p.tacticalIntent === TacticalIntent.OVERLAP_RUN ||
      inBoxCrossSituation;
    if (teamHasBall && wantCallForBall) {
      maybeRaiseHandCallingForBallZeroGC(p, owner, state, rt, true);
    }

    const urgent =
      p.tacticalIntent === TacticalIntent.RUN_THROUGH ||
      p.tacticalIntent === TacticalIntent.OVERLAP_RUN ||
      p.tacticalIntent === TacticalIntent.COVER_ROTATION ||
      p.doubleMovePhase === 2;

    const creativeDesiredYaw =
      creativeOff?.applied && creativeOff.desiredPelvisYaw !== undefined
        ? creativeOff.desiredPelvisYaw
        : undefined;
    const baseYaw =
      creativeDesiredYaw !== undefined
        ? creativeDesiredYaw
        : offBall.hasHalfTurnOverride
          ? offBall.desiredPelvisYaw
          : undefined;

    if (!teamHasBall) {
      const arc = steerArcSafeZeroGC(
        p,
        _scratchTarget.x,
        _scratchTarget.z,
        wantSprint,
        state.ball.pos,
        arcScratch
      );
      const desiredYaw =
        arc.desiredPelvisYawOverride !== undefined
          ? arc.desiredPelvisYawOverride
          : baseYaw !== undefined
            ? baseYaw
            : !wantSprint && distXZ(p.pos, _scratchTarget) < 2.2
              ? Math.atan2(state.ball.pos.z - p.pos.z, state.ball.pos.x - p.pos.x)
              : undefined;
      if (pSlotGlobal >= 0) {
        rt.positioning.cachedOffBallTargetXZ22[pSlotGlobal * 2] = arc.tx;
        rt.positioning.cachedOffBallTargetXZ22[pSlotGlobal * 2 + 1] = arc.tz;
        rt.positioning.cachedOffBallYaw22[pSlotGlobal] = desiredYaw ?? 0;
        rt.positioning.cachedOffBallFlags22[pSlotGlobal] =
          1 |
          (wantSprint ? 2 : 0) |
          (urgent ? 4 : 0) |
          (offBall.microStepActive ? 8 : 0) |
          (desiredYaw !== undefined ? 16 : 0);
      }
      steerAI(
        p,
        arc.tx,
        arc.tz,
        wantSprint,
        cfg.aiSpeedMultiplier,
        dt,
        urgent,
        desiredYaw,
        onWork,
        state.stats.halfClockSeconds,
        offBall.microStepActive
      );
    } else {
      const scanBrain = getScanningPerceptionZeroGC(rt);
      const finalOffBallYaw =
        baseYaw !== undefined
          ? baseYaw
          : scanBrain.initialized && pSlotGlobal >= 0 && teamHasBall && !urgent
            ? scanBrain.perfilarseOpenYaw22[pSlotGlobal]
            : undefined;
      if (pSlotGlobal >= 0) {
        rt.positioning.cachedOffBallTargetXZ22[pSlotGlobal * 2] = _scratchTarget.x;
        rt.positioning.cachedOffBallTargetXZ22[pSlotGlobal * 2 + 1] = _scratchTarget.z;
        rt.positioning.cachedOffBallYaw22[pSlotGlobal] = finalOffBallYaw ?? 0;
        rt.positioning.cachedOffBallFlags22[pSlotGlobal] =
          1 |
          (wantSprint ? 2 : 0) |
          (urgent ? 4 : 0) |
          (offBall.microStepActive ? 8 : 0) |
          (finalOffBallYaw !== undefined ? 16 : 0) |
          32;
      }
      steerAI(
        p,
        _scratchTarget.x,
        _scratchTarget.z,
        wantSprint,
        cfg.aiSpeedMultiplier,
        dt,
        urgent,
        finalOffBallYaw,
        onWork,
        state.stats.halfClockSeconds,
        offBall.microStepActive,
        teamHasBall && urgent
      );
    }

  }
  _liveTickActive = false;
  _liveHighFreq120Hz = false;
  _liveSteerCache = null;
}

export function selectPredictivePlayerSwitch(state: MatchEngineState, input: InputSnapshot): void {
  rawSwitch(state, input, getOrCreateRuntime(state));
}
