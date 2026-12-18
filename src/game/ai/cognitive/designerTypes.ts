import {
  BALL_INERTIA,
  BALL_MASS,
  BALL_RADIUS,
  FIXED_DT,
  GOALPOST_RESTITUTION,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
} from '../../constants';
import { GRID_TOTAL_CELLS, RECEIVER_TRAP_MAX_SPEED } from '../../collisionTypes';
import { TacticalIntent, Vec3 } from '../../types';

export const COGNITIVE_SCHEMA_VERSION = 11;
export const COGNITIVE_PLAYER_SLOTS = 22;
export const COGNITIVE_TEAM_SLOTS = 2;
export const COGNITIVE_FIXED_DT_120HZ = FIXED_DT;
export const COGNITIVE_FRAME_BUDGET_MS = 1.2;
export const COGNITIVE_MAX_WRITE_BYTES = 15000;

// PP1.1 Expanded Pitch (138.0m x 86.02m) & Playable Stencil Bounds
export const COGNITIVE_PLAYABLE_BOUND_X = PITCH_HALF_L - 2.5; // 66.5m
export const COGNITIVE_PLAYABLE_BOUND_Z = PITCH_HALF_W - 2.0; // 41.01m
export const COGNITIVE_CORRIDOR_WING_Z = 18.5 * (PITCH_HALF_W / 34.0); // 23.4025m
export const COGNITIVE_CORRIDOR_HALF_SPACE_Z = 6.2 * (PITCH_HALF_W / 34.0); // 7.8429m

// Layer 1 Spatial & Press-Break Constants (PP1.1 Calibrated)
export const L1_COARSE_CELLS = 96;
export const L1_BASE_CELLS = GRID_TOTAL_CELLS; // 532 (28x19 over [-74.244..+74.244] x [-47.01..+47.01])
export const L1_FINE_CELLS = 2128; // 56x38
export const L1_PASS_POLYGON_RAYS = 36;
export const L1_SPEARMAN_LOGISTIC_K = Math.PI / (Math.sqrt(3.0) * 0.45);
export const L1_CARRIER_FACING_BOOST_MAX = 0.38;
export const L1_MAX_ACTION_CANDIDATES = 16;
export const L1_SWARM_PRESS_RADIUS_M = 3.0;
export const L1_HOSPITAL_PASS_DEF_RADIUS_M = 2.35;
export const L1_BACK_FOOT_SAFE_OFFSET_M = 0.44 * PLAYER_WIDTH_SCALE + BALL_RADIUS * 0.4;
export const L1_MAX_PASS_RANGE_M = 70.0;
export const L1_ZONE14_MAX_ATT_X = PITCH_HALF_L - PENALTY_BOX_DEPTH;
export const L1_ZONE14_MIN_ATT_X = L1_ZONE14_MAX_ATT_X - 22.8;
export const L1_ZONE14_HALF_W_Z = PENALTY_BOX_WIDTH * 0.42;

// Layer 2 Relational Support, Anti-Clumping Halo & Box Quota Constants (PP1.1 Calibrated)
export const L2_SUPPORT_CLUSTER_NEIGHBORS = 4;
export const L2_WALL_ONE_TOUCH_MAX_DWELL_SEC = 0.15;
export const L2_CONDUCTOR_MAX_PULL_OFFSET_M = 2.35;
export const L2_MIN_EXPLOITABLE_SEAM_WIDTH_M = 3.2;
export const L2_GAZE_AWAY_QUANTUM_WINDOW_SEC = 0.1;
export const L2_BOX_RUN_SLOTS = 4;
export const L2_CARRIER_HALO_MIN_M = 7.6; // Harmonizes with brain.ts ballExclRadius (7.0..9.4m)
export const L2_BOX_D_TRAILER_OFFSET_M = PENALTY_BOX_DEPTH + 2.35; // 26.85m from goal (outside steerAI clamp)

// Layer 3 Slingshot & 1v1 Isolation Constants (PP1.1 Calibrated)
export const L3_TURNOVER_REACTION_CEILING_SEC = 0.095;
export const L3_DIRECTNESS_OVERRIDE_DURATION_SEC = 4.0;
export const L3_COUNTER_RUNWAY_COUNT = 4;
export const L3_COUNTER_WAYPOINTS_PER_LANE = 8;
export const L3_PITCH_HALF_W = PITCH_HALF_W;
export const L3_SLIDE_CAPSULE_CEILING_M = 0.48; // Matches PP1.1 athleteCapsules.ts slide pose
export const L3_KNOCK_ON_MIN_RUNWAY_M = 5.2; // Harmonizes with PP1.1 touchPhysics.ts >= 4.6m gate

// Layer 4 6-DOF Ballistics, Finishing & Poaching Constants (PP1.1 Calibrated)
export const L4_TRAP_SAFE_ARRIVAL_CEILING_MPS = RECEIVER_TRAP_MAX_SPEED - 1.15; // 21.35 m/s (< 22.5 m/s)
export const L4_MAX_MAGNUS_SPIN_RAD_S = 86.0;
export const L4_DISGUISED_HIP_MAX_DELTA_RAD = 0.68;
export const L4_FINAL_THIRD_FINISHING_ZONE_M = 34.2; // Calibrated for 25.05m box depth on 171.38m pitch
export const L4_GOAL_MESH_CELLS = 60;
export const L4_MAX_POACHER_ROUTES = 3;
export const L4_POST_RESTITUTION = GOALPOST_RESTITUTION;
export const L4_BALL_RADIUS = BALL_RADIUS;
export const L4_BALL_INERTIA = BALL_INERTIA;
export const L4_BALL_BALLISTIC_MASS = BALL_MASS * Math.pow(BALL_RADIUS / 0.11, 2); // Exact ballPhysics6DOF parity
export const L4_MAX_CONTACT_OFFSET_M = BALL_RADIUS * 0.58; // ~0.092m on r=0.1585584m ball
export const L4_ATHLETE_HEIGHT_SCALE = PLAYER_HEIGHT_SCALE;
export const L4_ATHLETE_WIDTH_SCALE = PLAYER_WIDTH_SCALE;
export const COGNITIVE_OVERLAY_RING_CAPACITY = 128;

export enum CognitiveLayerId { L1_SPATIAL = 1, L2_STRUCTURE = 2, L3_TRANSITION = 3, L4_EXECUTION = 4 }
export enum SpatialGridResolutionTier { COARSE_12X8 = 0, STANDARD_28X19 = 1, CHRONOS_FINE_56X38 = 2 }
export enum OnBallActionKind {
  HOLD_SHIELD = 0, VERTICAL_PASS = 1, PROGRESSIVE_CARRY = 2, TEMPO_SWITCH = 3,
  ISOLATION_DRIBBLE = 4, GOAL_SHOT = 5, THIRD_MAN_BOUNCE = 6, THROUGH_BALL = 7, CUTBACK = 8,
}
export enum ReceiverHipReadiness { HOSPITAL_RISK = 0, NEUTRAL = 1, OPEN_HALF_TURN = 2, FULL_STRIDE = 3 }
export enum PenetrationRunKind {
  NONE = 0, PRIMARY_SEAM = 1, DECOY_DRAG = 2, OFFSIDE_SYNC = 3, HARD_VCUT = 4, CB_PIN = 5, BLINDSPOT_GHOST = 6,
}
export enum BoxArrivalSlotKind { NONE = 0, NEAR_POST = 1, FAR_POST = 2, SIX_YARD = 3, LATE_SPOT = 4 }
export enum CounterRunwayChannel { NONE = -1, BALL_SPEAR = 0, CENTRAL_SEAM = 1, WEAK_FLANK = 2, TRAILING_10 = 3 }
export enum MicroDuelMoveKind {
  NONE = 0, BAIT_HIP = 1, SHOULDER_FEINT = 2, OUTER_CLEAT_BRAKE = 3,
  HESITATION_BURST = 4, INSIDE_CHOP = 5, ELASTICO_SLASH = 6, LA_CROQUETA = 7,
}
export enum PassDeliveryArchetype {
  ZIPPED_GROUND = 0, TOPSPIN_SKIP = 1, BACKSPIN_LOFT = 2, OUTSIDE_MAGNUS = 3, INSIDE_WHIP = 4,
}
export enum FinishingStrikeKind {
  NONE = 0, SNAPSHOT = 1, LOW_NEAR_DRIVE = 2, FAR_FINESSE = 3, DINK_CHIP = 4, KNUCKLE = 5, GYRO_VOLLEY = 6, CUTBACK = 7,
}
export enum SecondBallSourceKind { NONE = 0, GK_PARRY = 1, GK_SPILL = 2, NEAR_POST = 3, FAR_POST = 4, CROSSBAR = 5, BLOCK = 6 }
export enum CognitiveOverlayVfxKind {
  RSV_GLOW = 0, PASS_POLY = 1, COVER_CONE = 2, THIRD_MAN = 3, SEAM_RAY = 4,
  DECOY_VEC = 5, SLINGSHOT_LANE = 6, DUEL_HIP = 7, MAGNUS_ARC = 8, SHOT_FRUSTUM = 9, POACH_VEC = 10,
}

export interface Layer1SpatialSkillHooks {
  gridTier: SpatialGridResolutionTier; headScanFreqHz: number; headScanArcRad: number;
  lookaheadHorizonSec: number; directionalRelevanceGain: number; chronos4DActive: boolean;
}
export interface Layer1PressBreakSkillHooks {
  decisionIntervalScale: number; multiMarkerComposureMult: number; executionSpeedBoostMult: number;
  safeBackFootPrecisionBonus: number; pressEscapeMoveUnlocked: boolean; shieldPushOffLeverage: number;
}
export interface Layer2StructureSkillHooks {
  springTrianglePrecision: number; aggroGravityRadiusM: number; aggroGravityPullStrengthM: number;
  oneTouchBounceDispersionScale: number; maxSyncedBlindsideRuns: number;
}
export interface Layer2PenetrationSkillHooks {
  sprintTorqueTauSec: number; offsideMarginMeters: number; blindspotDriftSpeedMps: number;
  quantumShadowTurnPenaltySec: number; vCutShearTractionMult: number;
}
export interface Layer3SlingshotSkillHooks {
  reactionLatencySec: number; directnessOverrideSec: number; knockOnTopSpeedMult: number;
  knockOnAccelMult: number; longDrivenBouncePassBonus: number;
}
export interface Layer3IsolationDuelSkillHooks {
  feintCoMPerturbationMeters: number; defenderFreezeDurationSec: number; outerCleatBrakeSpikeMult: number;
  chopVelocityRetention01: number; microDribbleTouchesPerSec: number;
}
export interface Layer4BallisticDeliverySkillHooks {
  maxMagnusSpinRadS: number; reverseMagnusSwerveGain: number; disguisedHipMaxAngleRad: number;
  topspinToBackspinStallActive: boolean; receiverVelvetRecoilScale: number; receiverTrapAndDetonate: boolean;
}
export interface Layer4FinishingPoachSkillHooks {
  shotExitVelocityMult: number; boxDispersionMult: number; offBalancePenaltyScale: number;
  backswingFramesScale: number; gkWeightShiftReadAccuracy01: number; poacherReactionLatencySec: number;
  poacherToePokeReachBonusM: number;
}

export interface Layer1SpatialPerceptionSoA {
  activeGridTier2: Uint8Array; carrierFacingYaw2: Float32Array; ppcfHome532: Float32Array; ppcfAway532: Float32Array;
  rsvHome532: Float32Array; rsvAway532: Float32Array; fineRsvHome2128: Float32Array; fineRsvAway2128: Float32Array;
  effReactionLatency22: Float32Array; outerCleatBrakePenalty22: Float32Array; lookaheadHorizon22: Float32Array;
  passPolygonVertsXZ144: Float32Array; passPolygonRayDist72: Float32Array;
  shadowOriginXZ44: Float32Array; shadowAxisYaw22: Float32Array; shadowHalfAngleRad22: Float32Array; shadowLengthM22: Float32Array;
}
export interface Layer1PressBreakDecisionSoA {
  pressingClosingSpeedMps2: Float32Array; markersWithin3mCount2: Uint8Array; localNumericalSuperiority2: Float32Array;
  restDefenseExposure01_2: Float32Array; receiverHipReadiness22: Uint8Array; safeBackFootTargetXZ44: Float32Array;
  hospitalPassRisk01_22: Float32Array; linesBypassedCount22: Uint8Array; candidateCount2: Uint8Array;
  candActionKind32: Uint8Array; candReceiverSlot32: Int8Array; candTargetXZ64: Float32Array; candNetUtility32: Float32Array;
  selectedActionKind2: Uint8Array; selectedReceiverSlot2: Int8Array; selectedUtilityScore2: Float32Array;
  progressiveCarryVecXZ4: Float32Array; metronomeComposureActive2: Uint8Array;
}
export interface Layer2RelationalStructureSoA {
  supportClusterSlots8: Int8Array; supportClusterRoles8: Uint8Array; microOffsetXZ44: Float32Array;
  equilibriumTargetXZ44: Float32Array; desiredOpenHipYaw22: Float32Array; weakSideBalanceShiftZ2: Float32Array;
  defenderAggroPullXZ44: Float32Array; chainActive2: Uint8Array; chainPasserSlot2: Int8Array;
  chainWallSlot2: Int8Array; chainRunnerSlot2: Int8Array; chainWallBounceXZ4: Float32Array;
  chainThroughTargetXZ4: Float32Array; chainLookaheadScore2: Float32Array; chainTimerSec2: Float32Array;
}
export interface Layer2BlindspotPenetrationSoA {
  dynamicOffsideLineX2: Float32Array; passerBackswingPhase01_2: Float32Array; bestSeamCenterXZ4: Float32Array;
  bestSeamWidthM2: Float32Array; defenderGazeYaw22: Float32Array; gazeAwayDurationSec22: Float32Array;
  inMarkerBlindspot01_22: Float32Array; penetrationRunKind22: Uint8Array; pairedDecoyForSlot22: Int8Array;
  pinnedDefenderSlot22: Int8Array; vCutStepCounter22: Uint8Array; vCutTimerSec22: Float32Array;
  penetrationTargetXZ44: Float32Array; spaceGenGain22: Float32Array; boxSlotAssignee8: Int8Array;
  boxSlotTargetXZ16: Float32Array; boxSlotArrivalEta8: Float32Array;
}
export interface Layer3TurnoverSlingshotSoA {
  lastTurnoverClock2: Float32Array; directnessOverrideTimer2: Float32Array; disorganizationIndex01_2: Float32Array;
  trappedOpponentsAhead2: Uint8Array; openGrassBehindLineM2: Float32Array; recoveryZoneCode2: Uint8Array;
  runnerReactionDelay22: Float32Array; assignedRunwayChannel22: Int8Array; runwayAssigneeSlot8: Int8Array;
  runwayTargetXZ16: Float32Array; runwayWaypointsXZ128: Float32Array; earlyThroughTriggerReady2: Uint8Array;
  earlyThroughTargetSlot2: Int8Array; earlyThroughLeadXZ4: Float32Array;
}
export interface Layer3IsolationDuelSoA {
  isolationActive2: Uint8Array; attackerSlot2: Int8Array; isolatedMarkerSlot2: Int8Array;
  coverDefenderArrivalSec2: Float32Array; touchlineProximityM2: Float32Array; markerLateralVelMps2: Float32Array;
  markerCommittedHipSign2: Int8Array; markerSupportMarginM2: Float32Array; markerVulnerability01_2: Float32Array;
  activeDuelMove22: Uint8Array; duelMovePhaseTimer22: Float32Array; duelCooldownTimer22: Float32Array;
  duelBaitDirXZ44: Float32Array; duelExploitExitXZ44: Float32Array;
}
export interface Layer4BallisticDeliverySoA {
  deliveryArchetype2: Uint8Array; launchSpeedMps2: Float32Array; elevationAngleRad2: Float32Array;
  launchVelXYZ6: Float32Array; spinAxisOmegaXYZ6: Float32Array; footContactOffsetUV4: Float32Array;
  predictedFlightTimeSec2: Float32Array; predictedArrivalSpeedMps2: Float32Array;
  interceptorClearMarginM2: Float32Array; stridePhaseSyncScore01_2: Float32Array;
  disguisedHipReleaseFlag22: Uint8Array; disguisedPelvisYawRad22: Float32Array; swervePreviewPtsXYZ48: Float32Array;
}
export interface Layer4BoxFinishingPoachSoA {
  goalCellOpenProbHome60: Float32Array; goalCellOpenProbAway60: Float32Array;
  goalCellPsxgHome60: Float32Array; goalCellPsxgAway60: Float32Array;
  openGoalMouthAngleRad2: Float32Array; gkSplitStepBiasSign2: Int8Array; incomingBounceHeightM2: Float32Array;
  shooterPoise01_2: Float32Array; instantaneousXg2: Float32Array; bestCutbackSlot2: Int8Array;
  selectedStrikeKind2: Uint8Array; selectedGoalTargetYZ4: Float32Array; selectedStrikeSpinXYZ6: Float32Array;
  reboundPredictionActive2: Uint8Array; reboundSourceKind2: Uint8Array;
  predictedSpillLandingXZ4: Float32Array; predictedSpillEtaSec2: Float32Array;
  poacherAssignedSlots6: Int8Array; poacherTargetXZ12: Float32Array; poacherLungeActive22: Uint8Array;
}
export interface CognitiveOverlayRingSoA {
  kind: Uint8Array; teamIdx: Uint8Array; actorSlot: Int8Array;
  originX: Float32Array; originY: Float32Array; originZ: Float32Array;
  targetX: Float32Array; targetY: Float32Array; targetZ: Float32Array;
  auxA: Float32Array; ttlSec: Float32Array; colorHex: Uint32Array;
  head: number; tail: number; count: number;
}
export interface AttackingCognitivePipelineSoA {
  schemaVersion: number; lastSteppedTick: number; lastHalf: 1 | 2; lastClockSec: number; totalPipelineMs: number;
  layer1Spatial: Layer1SpatialPerceptionSoA; layer1PressBreak: Layer1PressBreakDecisionSoA;
  layer2Structure: Layer2RelationalStructureSoA; layer2Penetration: Layer2BlindspotPenetrationSoA;
  layer3Slingshot: Layer3TurnoverSlingshotSoA; layer3IsolationDuel: Layer3IsolationDuelSoA;
  layer4Ballistics: Layer4BallisticDeliverySoA; layer4Finishing: Layer4BoxFinishingPoachSoA;
  overlays: CognitiveOverlayRingSoA;
}
export interface CognitiveCarrierDirective {
  handled: boolean; actionKind: OnBallActionKind; deliveryArchetype: PassDeliveryArchetype;
  finishingStrikeKind: FinishingStrikeKind; targetReceiverId: string | null;
  aimWorldX: number; aimWorldY: number; aimWorldZ: number; power01: number;
  launchVelOverride: Vec3 | null; spinOmegaOverride: Vec3 | null; disguisedPelvisYaw: number | undefined;
  dribbleDirX: number; dribbleDirZ: number; wantSprint: boolean; wantKnockOn: boolean;
}
export interface CognitiveOffBallDirective {
  handled: boolean; layerSource: CognitiveLayerId; targetWorldX: number; targetWorldZ: number;
  wantSprint: boolean; urgentBypassSettle: boolean; desiredPelvisYaw: number | undefined;
  intent: TacticalIntent; candidateForCallHand: boolean;
}
export interface CognitiveTaskSpec {
  readonly id: number; readonly layer: CognitiveLayerId; readonly sub: number;
  readonly mdFile: string; readonly modulePath: string; readonly exports: readonly string[];
  readonly hooks: readonly string[]; readonly spec: string;
}
