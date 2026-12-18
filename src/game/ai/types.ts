import { FORMATION_433 } from '../constants';
import {
  BodyGestureType,
  DifficultyLevel,
  MatchEngineState,
  MatchPhase,
  OffBallAttitude,
  OffBallTemperament,
  PlayerRole,
  PlayerState,
  RestartType,
  TeamSide,
  Vec3,
} from '../types';

export type FormationKind = '4-3-3' | '4-2-3-1' | '3-5-2';
export type PressMode = 'LOW_BLOCK' | 'MID_BLOCK' | 'HIGH_PRESS' | 'GEGENPRESS';

export enum FCIQRole {
  GOALKEEPER = 'GOALKEEPER',
  SWEEPER_KEEPER = 'SWEEPER_KEEPER',
  BALL_PLAYING_KEEPER = 'BALL_PLAYING_KEEPER',
  DEFENDER = 'DEFENDER',
  STOPPER = 'STOPPER',
  BALL_PLAYING_DEFENDER = 'BALL_PLAYING_DEFENDER',
  WIDE_BACK = 'WIDE_BACK',
  FULLBACK = 'FULLBACK',
  WINGBACK = 'WINGBACK',
  ATTACKING_WINGBACK = 'ATTACKING_WINGBACK',
  INVERTED_WINGBACK = 'INVERTED_WINGBACK',
  HOLDING = 'HOLDING',
  DEEP_LYING_PLAYMAKER = 'DEEP_LYING_PLAYMAKER',
  BOX_TO_BOX = 'BOX_TO_BOX',
  BOX_CRASHER = 'BOX_CRASHER',
  PLAYMAKER = 'PLAYMAKER',
  HALF_WINGER = 'HALF_WINGER',
  WINGER = 'WINGER',
  INSIDE_FORWARD = 'INSIDE_FORWARD',
  WIDE_PLAYMAKER = 'WIDE_PLAYMAKER',
  ADVANCED_FORWARD = 'ADVANCED_FORWARD',
  POACHER = 'POACHER',
  FALSE_9 = 'FALSE_9',
  TARGET_FORWARD = 'TARGET_FORWARD',
}

export enum FCIQFocus {
  DEFEND = 'DEFEND',
  BALANCED = 'BALANCED',
  SUPPORT = 'SUPPORT',
  BUILD_UP = 'BUILD_UP',
  ATTACK = 'ATTACK',
  ROAMING = 'ROAMING',
  VERSATILE = 'VERSATILE',
}

export enum BuildUpStyle {
  SHORT_PASSING = 'SHORT_PASSING',
  BALANCED = 'BALANCED',
  COUNTER = 'COUNTER',
}

export enum LineHeightRegime {
  DEEP = 'DEEP', // 1..30 (default 25)
  BALANCED = 'BALANCED', // 31..60 (default 50)
  HIGH = 'HIGH', // 61..90 (default 70)
  AGGRESSIVE = 'AGGRESSIVE', // 91..100 (default 95)
}

export enum GameplayPreset {
  COMPETITIVE = 'COMPETITIVE', // FC 27: HOME uncontrolled defenders hold ~1.45m Teammate Contain
  AUTHENTIC = 'AUTHENTIC', // FC 27 Authentic 2.0: full realistic defensive autonomy
}

export enum AttackingBrainArchetype {
  TOTAL_PROBE_CAROUSEL = 'TOTAL_PROBE_CAROUSEL',
  VERTICAL_BLITZ_RUSH = 'VERTICAL_BLITZ_RUSH',
  CREATIVE_ILLUSIONIST = 'CREATIVE_ILLUSIONIST',
  PREDATORY_POACHER = 'PREDATORY_POACHER',
  WING_OVERLOAD_CUTBACK = 'WING_OVERLOAD_CUTBACK',
  CHAOS_GEGEN_ATTACK = 'CHAOS_GEGEN_ATTACK',
  ADAPTIVE_HYBRID = 'ADAPTIVE_HYBRID',
}

export enum PreReceptionPlan {
  NONE = 0,
  ONE_TOUCH_SHOT = 1,
  ONE_TOUCH_PASS = 2,
  TURN_INTO_SPACE = 3,
  HOLD_AND_SCAN = 4,
  SHIELD_AND_ROLL = 5,
}

export enum SpaceTempoMode {
  NORMAL = 0,
  STALK_WAIT_RUNNERS = 1,
  DIAGONAL_PROBE = 2,
  PROGRESSIVE_CARRY = 3,
  TEMPO_ACCELERATE_SURGE = 4,
}

export enum ScoringPurposeMode {
  RUNNING = 0,
  MAKING_THROUGH_BALLS = 1,
  WAITING_FOR_CROSSES = 2,
  WAITING_FOR_PASSES = 3,
}

export interface AttackingBrainBuffers {
  hungerToScore: Float32Array;
  passion: Float32Array;
  ambition: Float32Array;
  aggression: Float32Array;
  rushTimer: Float32Array;
  defShiftLagSec: Float32Array;
  bestSeamX: Float32Array;
  bestSeamZ: Float32Array;
  bestSeamWidth: Float32Array;
  probePassStreak: Int8Array;
  probeSideSign: Int8Array;
  effectiveArchetype: Int8Array;
  rushRunnerSlots: Int8Array;
  reboundCrashSlots: Int8Array;
  reboundCrashTimer: Float32Array;
  prevOwnerSlot: Int8Array;
  prevPasserSlot: Int8Array;
  lastPassOriginX: Float32Array;
  defCentroidZ: Float32Array;
  lastSwitchClock: Float32Array;
  archetypeHoldTimer: Float32Array;
  attackingAccum: number;
}

export enum MacroPhase {
  SET_PIECE = 'SET_PIECE',
  GEGENPRESS = 'GEGENPRESS',
  HIGH_PRESS = 'HIGH_PRESS',
  MID_BLOCK = 'MID_BLOCK',
  BUILD_UP = 'BUILD_UP',
  FINAL_THIRD = 'FINAL_THIRD',
  REST_DEFENSE = 'REST_DEFENSE',
}

export type SetPieceKind = 'CORNER' | 'THROW_IN' | 'GOAL_KICK' | 'DFK' | 'IDFK' | 'PK';

export interface ActiveSetPiece {
  kind: SetPieceKind;
  team: TeamSide;
  takerId: string | null;
  spot: Vec3;
  timer: number;
  restartType?: RestartType;
}

export interface RoleAssignment {
  role: FCIQRole;
  focus: FCIQFocus;
  familiarity: 'OUT_OF_POS' | 'BASE' | 'ROLE_PLUS' | 'ROLE_PLUS_PLUS';
}

export interface TeamTacticalProfile {
  formation: FormationKind;
  pressMode: PressMode;
  buildUp: BuildUpStyle;
  lineHeight: number; // 1..100
  regime: LineHeightRegime;
  preset: GameplayPreset;
  pressTrapSide: -1 | 0 | 1; // -1 = top touchline, 0 = none, 1 = bottom touchline
  attackingBrain: AttackingBrainArchetype;
  rolesByShirt: Record<number, RoleAssignment>;
}

export interface UserTendencyTracker {
  windowTimer: number;
  flankLeftSamples: number;
  flankRightSamples: number;
  centralSamples: number;
  throughBallCount: number;
  lobPassCount: number;
  sprintPressTicks: number;
  totalTicks: number;
}

export interface OneTwoRunner {
  playerId: string;
  remainingDist: number;
  timer: number;
  dirX: number;
  dirZ: number;
  arcRateRad: number;
  wallId: string | null;
}

export interface ThirdManState {
  active: boolean;
  source?: 'TWO_STEP' | 'ROLE';
  passerId: string | null;
  wallId: string | null;
  runnerId: string | null;
  timer: number;
  targetPos: Vec3;
}

export interface HalftimeTacticalAdvice {
  source?: 'gemini' | 'deterministic';
  lineHeight: number;
  buildUp: BuildUpStyle | 'SHORT_PASSING' | 'BALANCED' | 'COUNTER';
  pressTrapSide: -1 | 0 | 1;
  summary: string;
}

// ============================================================================
// DEFENSIVE BRAIN v2.0 — ZERO-GC DUAL-TEAM RUNTIME STRUCTS
// ============================================================================
export type BallPressureState = 'OPEN' | 'CLOSED' | 'NEUTRAL';

export interface BacklineState {
  /** Smoothly damped world-X defensive line coordinate (m) */
  targetLineX: number;
  /** Live Open / Closed / Neutral pressure classification on ball carrier */
  ballPressure: BallPressureState;
  /** 0..1 urgency to drop early against open-ball runners in behind */
  dropUrgency: number;
  /** Player ID of the single authorized CB stopper (or null) */
  activeStopperId: string | null;
  /** Active countdown (s) while springing a synchronized offside step-up */
  offsideTrapTimer: number;
  /** True when opponent is attacking wide final-third cutback zone */
  cutbackAlert: boolean;
}

export interface PressingState {
  /** Primary ball presser (may be human-controlled HOME player when !aiAutoPlayActive) */
  primaryId: string | null;
  /** Secondary presser sealing highest-xT escape pass lane */
  secondaryId: string | null;
  /** High-value central pivot opponent being cast into primary presser's cover shadow */
  shadowTargetId: string | null;
  /** Midpoint of highest-threat short escape pass lane for secondary presser */
  escapeLaneMid: Vec3;
  /** Designated cover defender pinching behind stepping CB / manual presser */
  coverDefenderId: string | null;
  /** World target coordinate for the cover defender's central pinch */
  coverTargetPos: Vec3;
}

export interface LooseBallInterceptState {
  /** True when an active multi-horizon interception is locked for this team */
  active: boolean;
  /** Fastest defender attacking the earliest reachable trajectory point */
  primaryId: string | null;
  /** Second-fastest defender providing safety cover behind the primary interceptor */
  secondaryId: string | null;
  /** Predicted world-space interception coordinate */
  interceptPt: Vec3;
  /** Estimated arrival time of primary interceptor (s) */
  arrivalTime: number;
  /** Ball flight horizon chosen (s) */
  horizonSec: number;
}

// ============================================================================
// OFF-BALL AI BRAIN v2 — ZERO-GC POOLS & SLOT INDEXERS
// ============================================================================
export type RotationKind = 'NONE' | 'WIDE_TRIANGLE' | 'MID_INTERIOR' | 'STRIKER_SLASH';
export type DirectiveKind =
  | 'NONE'
  | 'SPACE_RUN'
  | 'INVERT_ROTATE'
  | 'COVER_GAP'
  | 'MAN_HANDOFF'
  | 'STEP_LINE'
  | 'HOLD_COMPACT';

export interface RotationLease {
  active: boolean;
  team: TeamSide;
  kind: RotationKind;
  /** Canonical global player slots (0..21), -1 if unused */
  slots: Int8Array;
  /** Target world (x, z) for each of the 3 rotation participants: [x0, z0, x1, z1, x2, z2] */
  targetsXZ: Float32Array;
  ttl: number;
}

export interface TacticalDirective {
  active: boolean;
  team: TeamSide;
  senderSlot: number; // 0..21, -1 = none
  receiverSlot: number; // 0..21, -1 = team broadcast
  targetOppSlot: number; // 0..21, -1 = none
  kind: DirectiveKind;
  gesture: BodyGestureType;
  targetX: number;
  targetZ: number;
  ttl: number;
}

export interface AIBrainRuntimeOffBallPools {
  offBallAccum: number;
  zoneCountHome: Uint8Array; // length 20 (5 vertical lanes x 4 horizontal strata)
  zoneCountAway: Uint8Array; // length 20
  laneCountHome: Uint8Array; // length 5
  laneCountAway: Uint8Array; // length 5
  stratumCountHome: Uint8Array; // length 4
  stratumCountAway: Uint8Array; // length 4
  handoffLockSlot: Int8Array; // length 22: defenderSlot -> locked attackerSlot (-1 = none)
  handoffTimerSec: Float32Array; // length 22
  vacatedCoverSlot: Int8Array; // length 22: coveringDefenderSlot -> vacatedTeammateSlot (-1 = none)
  vacatedCoverZone: Int8Array; // length 22: coveringDefenderSlot -> target zoneId (-1 = none)
  restDefenseLockMask: Uint32Array; // length 2 (0=HOME, 1=AWAY bitmask of p.index locked to rest-defense)
  backlineTargetX: Float32Array; // length 2 (0=HOME, 1=AWAY synchronized backline world X)
  openRunIgnoredSec: Float32Array; // length 22 (tracks consecutive seconds open runner was ignored)
  doubleMoveTargetXZ: Float32Array; // length 44 (22 * [x, z] target coordinates)
  doubleMoveCooldown: Float32Array; // length 22
  rotationPool: RotationLease[]; // fixed length 4
  directiveBus: TacticalDirective[]; // fixed length 8
}

export interface AIBrainRuntime extends AIBrainRuntimeOffBallPools {
  lastClockSeconds: number;
  lastHalf: 1 | 2;
  prevPhase: MatchPhase;
  spatialAccum: number;
  assignAccum: number;
  prevPossessionTeam: TeamSide;
  gegenpressTimer: number;
  gegenpressTeam: TeamSide | null;
  gegenpressOrigin: Vec3;

  // Physics-agnostic rollout observer (Phase 1 120Hz 6-DOF safe)
  prevBallVel: Vec3;
  ballAccelEst: Vec3;
  // Release-edge tracking to prevent kick-impulse acceleration spikes in rollout observer
  prevBallOwnerId: string | null;

  // Zero-GC 12x8 spatial grids (96 floats each)
  ppcfHome: Float32Array;
  ppcfAway: Float32Array;
  xtHome: Float32Array;
  xtAway: Float32Array;

  // Live IFAB Law 11 offside lines (world X)
  homeOffsideLineX: number;
  awayOffsideLineX: number;

  // Dual-team zero-GC defensive coordination structs (eliminates cross-team clobbering)
  homeBackline: BacklineState;
  awayBackline: BacklineState;
  homePress: PressingState;
  awayPress: PressingState;
  homeIntercept: LooseBallInterceptState;
  awayIntercept: LooseBallInterceptState;

  // Set-piece to live second-ball chaos retention timers (s)
  homeSetPieceRecoveryTimer: number;
  awaySetPieceRecoveryTimer: number;

  // Hungarian 10x10 bipartite marking map: defenderId -> opponentId
  homeMarkingMap: Map<string, string>;
  awayMarkingMap: Map<string, string>;
  prevHomeMarking: Map<string, string>;
  prevAwayMarking: Map<string, string>;

  // Commitment hysteresis for utility decisions: playerId -> { key, score }
  intentMemory: Map<string, { key: string; score: number }>;

  // Rising-edge set-piece latch (fixes 2-tick bannerTimer decay)
  prevBanner: string | null;
  activeSetPiece: ActiveSetPiece | null;

  // Conditional Player-Lock & One-Two / Third-Man mechanics
  playerLockedId: string | null;
  oneTwoRunners: Map<string, OneTwoRunner>;
  thirdManHome: ThirdManState;
  thirdManAway: ThirdManState;

  // Attacking AI Brain v2.0 — Zero-GC Typed Buffers (HIGH-03)
  bellmanValHome: Float32Array;
  bellmanValAway: Float32Array;
  bestNextMateIdxHome: Int8Array;
  bestNextMateIdxAway: Int8Array;
  laneOccHome: Int8Array;
  laneOccAway: Int8Array;
  laPausaTimer: Float32Array;
  laPausaTargetIdx: Int8Array;
  feintPhase: Int8Array;
  feintTimer: Float32Array;
  feintExitAngle: Float32Array;
  feintCooldown: Float32Array;
  setPieceRoutine: number;

  // Advanced Pre-Reception Anticipation & Smart Open-Space Tempo SoA (zero-GC)
  prePlanAction22: Uint8Array;
  prePlanTargetSlot22: Int8Array;
  prePlanYaw22: Float32Array;
  prePlanTimer22: Float32Array;
  spaceTempoMode22: Uint8Array;
  spaceTempoTimer22: Float32Array;
  spaceTempoAngle22: Float32Array;
  spaceWaitTeamSlot2: Int8Array;
  scoringPurposeMode22: Uint8Array;

  // Pre-allocated zero-GC Creativity Brain SoA buffers
  creativity: CreativityBuffers;

  // Pre-allocated zero-GC Attacking Smart Brain v3.0 buffers
  attacking: AttackingBrainBuffers;

  // Pre-allocated zero-GC v6.0 Cognitive Opportunity Brain SoA buffers (532-cell EPV/OBSO/xG+, TIV/MAP-Elites, 2-ply & CAR)
  opportunity: OpportunityBrainBuffers;

  // Pre-allocated zero-GC Positioning Smart Brain 28x19 SoA buffers
  positioning: PositioningSmartBrainRuntime;

  // Team tactical profiles & adaptive coach
  homeTactics: TeamTacticalProfile;
  awayTactics: TeamTacticalProfile;
  userTendency: UserTendencyTracker;
}

export const OPP_GRID_COLS_28 = 28;
export const OPP_GRID_ROWS_19 = 19;
export const OPP_GRID_CELLS_532 = 532;
export const OPP_TOP_K = 6;
export const MAP_ELITES_LANES = 5;
export const MAP_ELITES_DEPTHS = 4;
export const MAP_ELITES_NICHES = 20;

export interface OpportunityBrainBuffers {
  // Pillar 1: 532-cell (28x19, 4.0m) Biomechanical Pitch Control, EPV, OBSO & Turnover-Adjusted Delta-EPV
  ppcf532Home: Float32Array;
  ppcf532Away: Float32Array;
  epv532Home: Float32Array;
  epv532Away: Float32Array;
  obso532Home: Float32Array;
  obso532Away: Float32Array;
  deltaEpv532Home: Float32Array;
  deltaEpv532Away: Float32Array;

  // 1-Second Joint Shot-Occurrence Probability xG+ = 1 - Prod(1 - xS_t * xG_t) (10 x 0.1s buckets)
  xgPlusWindowHome: Float32Array;
  xgPlusWindowAway: Float32Array;
  xgPlusCursor: Uint8Array;
  xgPlusAgg: Float32Array;

  // NexCP Exponentially Weighted Non-Exchangeable Conformal Quantile Thresholds (32-sample ring)
  nexcpHistoryHome: Float32Array;
  nexcpHistoryAway: Float32Array;
  nexcpCount: Uint8Array;
  nexcpHead: Uint8Array;
  nexcpThreshold: Float32Array;
  opportunityAlertActive: Uint8Array;

  // Two-Stage 10Hz Budget Guard Top-K (K <= 6) Candidates & 6-DOF Stage-2 Verifications
  topKCellIdxHome: Int32Array;
  topKCellIdxAway: Int32Array;
  topKDeltaEpvHome: Float32Array;
  topKDeltaEpvAway: Float32Array;
  topKVerified6DofHome: Float32Array;
  topKVerified6DofAway: Float32Array;
  topKCount: Uint8Array;
  lastStage1Ms: number;
  lastStage2Ms: number;
  checkerboardPhase: number;

  // Pillar 2: Counterfactual TIV, EF-OBSO, D2-Invariant Relational Descriptors, Orientation & MAP-Elites
  d2EdgeFeatures: Float32Array; // 22 * 22 * 4 = 1936 floats [dist, fwdDelta, absLatDelta, laneShadow]
  tivScore22: Float32Array; // 22
  lbsScore22: Float32Array; // 22
  sgmScore22: Float32Array; // 22
  sdiScore22: Float32Array; // 22
  efObsoGain22: Float32Array; // 22
  orientFeasibility22: Float32Array; // 22
  disguiseGain22: Float32Array; // 22
  mapElitesFitnessHome: Float32Array; // 20
  mapElitesFitnessAway: Float32Array; // 20
  mapElitesTargetXZHome: Float32Array; // 40
  mapElitesTargetXZAway: Float32Array; // 40
  mapElitesRunnerSlotHome: Int8Array; // 20
  mapElitesRunnerSlotAway: Int8Array; // 20

  // Pillar 3: 2-Ply Level-k / Stackelberg Micro-Rollouts (K <= 6), Abortable Commitment Leases & Offline CAR
  leaseTier22: Uint8Array; // 22 (0=none, 1=thirdMan .. 6=creative/positional)
  leaseTtl22: Float32Array; // 22
  leaseTargetXZ22: Float32Array; // 44
  leaseBaseEpv22: Float32Array; // 22
  rollout2PlyScore6: Float32Array; // 6
  rollout2PlyAction6: Uint8Array; // 6
  rollout2PlyTargetSlot6: Int8Array; // 6
  rollout2PlyPower6: Float32Array; // 6
  rollout2PlyAimXZ6: Float32Array; // 12
  rollout2PlyCount: number;

  // Persistent Offline Counterfactual Agent Replay (CAR) Priors (preserved across halves/matches)
  carTivPrior: Float32Array; // 2 (HOME=0, AWAY=1)
  carEpvPrior: Float32Array; // 2
  carArchetypeWeights: Float32Array; // 14 (2 teams x 7 archetypes)
  carPlayerCredit22: Float32Array; // 22
  carEvaluatedFrames: number;
}

export interface PositioningSmartBrainRuntime {
  // 28x19 (532-cell) 10Hz Zero-GC Spatial Grids
  ppcfHome532: Float32Array; // length 532
  ppcfAway532: Float32Array; // length 532
  obpvHome532: Float32Array; // length 532 (0 outside [-50,50]x[-32,32])
  obpvAway532: Float32Array; // length 532 (0 outside [-50,50]x[-32,32])
  dxtHome532: Float32Array; // length 532 (0 outside [-50,50]x[-32,32])
  dxtAway532: Float32Array; // length 532 (0 outside [-50,50]x[-32,32])
  utilityHome532: Float32Array; // length 532
  utilityAway532: Float32Array; // length 532
  boxXgClaimHome532: Float32Array; // length 532
  boxXgClaimAway532: Float32Array; // length 532

  // Juego de Posicion 5-Corridor & 4-Stratum Counters (per team)
  corridorCountHome: Uint8Array; // length 5 (<= 2/corridor)
  corridorCountAway: Uint8Array; // length 5
  stratumCountHome: Uint8Array; // length 4 (<= 3/line)
  stratumCountAway: Uint8Array; // length 4

  // Transition & Counterpress-vs-Fallback Telemetry
  transitionTimerSec: Float32Array; // length 2 (HOME=0, AWAY=1)
  counterpressActive: Uint8Array; // length 2 (1=swarm <=12m, 0=central fallback)
  touchlineTrapSide: Int8Array; // length 2 (-1, 0, +1)
  sacchiBlockDepthM: Float32Array; // length 2 (clamped <= 25.0m)
  restDefenseSuperiority: Float32Array; // length 2
  oppDeepSpaceShare: Float32Array; // length 2
  occludedOppMask: Uint32Array; // length 2 (velocity-occluded cover-shadow mask)

  // Stencil Hysteresis Latched Targets (settledAtTarget 0.46m..1.25m deadband sync)
  pinnedTargetXZ22: Float32Array; // length 44
  pinnedTargetValid22: Uint8Array; // length 22
  gridEpoch: number;
  coordTickCount: number;
  lastCachedPossTeam: number;
  stencilMemoEpoch22: Int32Array; // length 22
  stencilMemoAnchorXZ22: Float32Array; // length 44
  cachedOffBallTargetXZ22: Float32Array; // length 44
  cachedOffBallYaw22: Float32Array; // length 22
  cachedOffBallFlags22: Uint8Array; // length 22 (bit0=valid, bit1=sprint, bit2=urgent, bit3=microStep, bit4=hasYaw, bit5=teamHasBall)
}

/**
 * Zero-GC Structure-of-Arrays (SoA) Creativity Brain memory indexed strictly by
 * slot22 = (team === TeamSide.HOME ? 0 : 11) + index (0..21).
 */
export interface CreativityBuffers {
  /** 22 players x 8 octant gaze sectors (176 floats in [0, 1]) */
  scanFreshness: Float32Array;
  /** 22 x 22 directed teammate perceptual awareness matrix (484 floats in [0, 1]) */
  teammateAwareness: Float32Array;
  /** Active La Pausa tempo-hold timers per slot22 (seconds, 0..0.65) */
  laPausaTimers: Float32Array;
  /** Pre-release disguised pelvis yaw per slot22 (radians) */
  decoyPelvisYaws: Float32Array;
  /** Intended pass receiver slot22 during active La Pausa (-1 when none) */
  laPausaTargetSlot: Int16Array;
  /** Active press-escape feint timers per slot22 (seconds) */
  feintTimers: Float32Array;
  /** Exit world angle for active press-escape feint per slot22 (radians) */
  feintExitAngles: Float32Array;
  /** Last selected CreativeHypothesis enum value per slot22 */
  activeHypothesis: Uint8Array;
  /** Partitioned 4-vertex Rondo support coordinates & slot22 assignments for HOME (0..10 or -1) */
  rhombusHomeX: Float32Array;
  rhombusHomeZ: Float32Array;
  rhombusHomeSlot22: Int16Array;
  /** Partitioned 4-vertex Rondo support coordinates & slot22 assignments for AWAY (11..21 or -1) */
  rhombusAwayX: Float32Array;
  rhombusAwayZ: Float32Array;
  rhombusAwaySlot22: Int16Array;
  /** 5-Lane Juego de Posicion occupancy counts (z = [-26, -12, 0, 12, 26]m) */
  laneOccupancyHome: Int8Array;
  laneOccupancyAway: Int8Array;
}

function wrapAngleLocal(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function slot22FromPlayer(team: TeamSide, index: number, shirtNumber: number): number {
  const base = team === TeamSide.HOME ? 0 : 11;
  const idx = index >= 0 && index <= 10 ? index : Math.max(0, Math.min(10, shirtNumber - 1));
  return Math.max(0, Math.min(21, base + idx));
}

export const ARCHETYPE_ORDER_LIST: readonly AttackingBrainArchetype[] = [
  AttackingBrainArchetype.TOTAL_PROBE_CAROUSEL,
  AttackingBrainArchetype.VERTICAL_BLITZ_RUSH,
  AttackingBrainArchetype.CREATIVE_ILLUSIONIST,
  AttackingBrainArchetype.PREDATORY_POACHER,
  AttackingBrainArchetype.WING_OVERLOAD_CUTBACK,
  AttackingBrainArchetype.CHAOS_GEGEN_ATTACK,
  AttackingBrainArchetype.ADAPTIVE_HYBRID,
];

export function createInitialAttackingBuffers(): AttackingBrainBuffers {
  const rushRunnerSlots = new Int8Array(6);
  rushRunnerSlots.fill(-1);
  const reboundCrashSlots = new Int8Array(4);
  reboundCrashSlots.fill(-1);
  const prevOwnerSlot = new Int8Array(2);
  prevOwnerSlot.fill(-1);
  const prevPasserSlot = new Int8Array(2);
  prevPasserSlot.fill(-1);
  const effectiveArchetype = new Int8Array(2);
  effectiveArchetype.fill(6);

  return {
    hungerToScore: new Float32Array(22).fill(0.5),
    passion: new Float32Array(22).fill(0.55),
    ambition: new Float32Array(22).fill(0.55),
    aggression: new Float32Array(22).fill(0.5),
    rushTimer: new Float32Array(2),
    defShiftLagSec: new Float32Array(2),
    bestSeamX: new Float32Array(2),
    bestSeamZ: new Float32Array(2),
    bestSeamWidth: new Float32Array(2),
    probePassStreak: new Int8Array(2),
    probeSideSign: new Int8Array(2),
    effectiveArchetype,
    rushRunnerSlots,
    reboundCrashSlots,
    reboundCrashTimer: new Float32Array(2),
    prevOwnerSlot,
    prevPasserSlot,
    lastPassOriginX: new Float32Array(2),
    defCentroidZ: new Float32Array(2),
    lastSwitchClock: new Float32Array(2),
    archetypeHoldTimer: new Float32Array(2),
    attackingAccum: 0.1,
  };
}

export function resetAttackingBuffersInPlace(
  buf: AttackingBrainBuffers,
  state?: MatchEngineState
): void {
  buf.hungerToScore.fill(0.5);
  buf.passion.fill(0.55);
  buf.ambition.fill(0.55);
  buf.aggression.fill(0.5);
  buf.rushTimer.fill(0);
  buf.defShiftLagSec.fill(0);
  buf.bestSeamX.fill(0);
  buf.bestSeamZ.fill(0);
  buf.bestSeamWidth.fill(0);
  buf.probePassStreak.fill(0);
  buf.probeSideSign.fill(0);
  buf.effectiveArchetype.fill(6);
  buf.rushRunnerSlots.fill(-1);
  buf.reboundCrashSlots.fill(-1);
  buf.reboundCrashTimer.fill(0);
  buf.prevOwnerSlot.fill(-1);
  buf.prevPasserSlot.fill(-1);
  buf.lastPassOriginX.fill(0);
  buf.defCentroidZ.fill(0);
  buf.lastSwitchClock.fill(0);
  buf.archetypeHoldTimer.fill(0);
  buf.attackingAccum = 0.1;

  if (state) {
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      const slot = getGlobalSlot(p);
      if (slot < 0) continue;
      let hunger = 0.50;
      let passion = 0.55;
      let ambition = 0.55;
      let aggression = 0.50;
      if (p.role === PlayerRole.ST) {
        hunger = 0.80;
        ambition = 0.66;
        aggression = 0.64;
      } else if (p.role === PlayerRole.WG) {
        hunger = 0.68;
        ambition = 0.72;
        aggression = 0.62;
      } else if (p.role === PlayerRole.CM) {
        hunger = 0.48;
        ambition = 0.70;
        passion = 0.62;
      } else if (p.role === PlayerRole.FB) {
        hunger = 0.34;
        passion = 0.64;
        aggression = 0.54;
      } else if (p.role === PlayerRole.CB || p.role === PlayerRole.GK) {
        hunger = 0.18;
        ambition = 0.36;
        aggression = 0.32;
      }
      switch (p.temperament) {
        case OffBallTemperament.HUNGRY_POACHER:
          hunger += 0.14;
          aggression += 0.08;
          break;
        case OffBallTemperament.CREATIVE_MAESTRO:
          ambition += 0.14;
          break;
        case OffBallTemperament.RELENTLESS_ENGINE:
          passion += 0.16;
          aggression += 0.10;
          break;
        case OffBallTemperament.VOCAL_CAPTAIN:
          passion += 0.12;
          break;
        default:
          break;
      }
      buf.hungerToScore[slot] = Math.max(0, Math.min(1, hunger));
      buf.passion[slot] = Math.max(0, Math.min(1, passion));
      buf.ambition[slot] = Math.max(0, Math.min(1, ambition));
      buf.aggression[slot] = Math.max(0, Math.min(1, aggression));
    }
  }
}

export function createCreativityBuffers(): CreativityBuffers {
  const laPausaTargetSlot = new Int16Array(22);
  laPausaTargetSlot.fill(-1);
  const rhombusHomeSlot22 = new Int16Array(4);
  rhombusHomeSlot22.fill(-1);
  const rhombusAwaySlot22 = new Int16Array(4);
  rhombusAwaySlot22.fill(-1);

  return {
    scanFreshness: new Float32Array(176),
    teammateAwareness: new Float32Array(484),
    laPausaTimers: new Float32Array(22),
    decoyPelvisYaws: new Float32Array(22),
    laPausaTargetSlot,
    feintTimers: new Float32Array(22),
    feintExitAngles: new Float32Array(22),
    activeHypothesis: new Uint8Array(22),
    rhombusHomeX: new Float32Array(4),
    rhombusHomeZ: new Float32Array(4),
    rhombusHomeSlot22,
    rhombusAwayX: new Float32Array(4),
    rhombusAwayZ: new Float32Array(4),
    rhombusAwaySlot22,
    laneOccupancyHome: new Int8Array(5),
    laneOccupancyAway: new Int8Array(5),
  };
}

/**
 * Seeds realistic forward-cone perceptual awareness on kickoff, halftime, and set-piece resets
 * so players never suffer 0.0 post-restart blindness:
 * - 3 forward gaze sectors (±67.5° around facing): 0.60
 * - 2 lateral sectors: 0.35
 * - 3 rear sectors: 0.15
 */
export function seedCreativityAwareness(buf: CreativityBuffers, state: MatchEngineState): void {
  buf.scanFreshness.fill(0.15);
  buf.teammateAwareness.fill(0);

  const players = state.players;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    const slot = slot22FromPlayer(p.team, p.index, p.shirtNumber);
    const baseSec = slot * 8;
    const octant = Math.round(wrapAngleLocal(p.facing) / (Math.PI * 0.25));
    const fwdSec = ((octant % 8) + 8) % 8;

    buf.scanFreshness[baseSec + fwdSec] = 0.60;
    buf.scanFreshness[baseSec + ((fwdSec + 1) & 7)] = 0.60;
    buf.scanFreshness[baseSec + ((fwdSec + 7) & 7)] = 0.60;
    buf.scanFreshness[baseSec + ((fwdSec + 2) & 7)] = 0.35;
    buf.scanFreshness[baseSec + ((fwdSec + 6) & 7)] = 0.35;
    buf.scanFreshness[baseSec + ((fwdSec + 3) & 7)] = 0.15;
    buf.scanFreshness[baseSec + ((fwdSec + 4) & 7)] = 0.15;
    buf.scanFreshness[baseSec + ((fwdSec + 5) & 7)] = 0.15;

    const cosF = Math.cos(p.facing);
    const sinF = Math.sin(p.facing);
    const baseMate = slot * 22;

    for (let j = 0; j < players.length; j++) {
      const m = players[j];
      if (m.team !== p.team || m.id === p.id) continue;
      const mSlot = slot22FromPlayer(m.team, m.index, m.shirtNumber);
      const dx = m.pos.x - p.pos.x;
      const dz = m.pos.z - p.pos.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.1 && d < 22.0) {
        const dot = (dx / d) * cosF + (dz / d) * sinF;
        buf.teammateAwareness[baseMate + mSlot] = dot >= 0.382683 ? 0.60 : 0.25;
      }
    }
  }
}

/**
 * Canonical global slot index (0..21) shared across all TypedArray pools and buses.
 * HOME indices 0..10 -> slots 0..10; AWAY indices 0..10 -> slots 11..21.
 */
export function getGlobalSlot(p: PlayerState): number {
  const base = p.team === TeamSide.HOME ? 0 : 11;
  const slot = base + p.index;
  return slot >= 0 && slot < 22 ? slot : -1;
}

export function getPlayerByGlobalSlot(
  players: readonly PlayerState[],
  slot: number
): PlayerState | null {
  if (slot < 0 || slot >= 22) return null;
  if (slot < players.length) {
    const direct = players[slot];
    if (direct && getGlobalSlot(direct) === slot) return direct;
  }
  for (let i = 0; i < players.length; i++) {
    if (getGlobalSlot(players[i]) === slot) return players[i];
  }
  return null;
}

/** Deterministic archetype temperament assignment by shirt number */
export function getDefaultTemperamentForShirt(shirtNumber: number): OffBallTemperament {
  switch (shirtNumber) {
    case 4:
    case 8:
      return OffBallTemperament.VOCAL_CAPTAIN;
    case 9:
    case 11:
      return OffBallTemperament.HUNGRY_POACHER;
    case 7:
    case 10:
      return OffBallTemperament.CREATIVE_MAESTRO;
    case 2:
    case 3:
      return OffBallTemperament.RELENTLESS_ENGINE;
    default:
      return OffBallTemperament.COMPOSED_ANCHOR;
  }
}

export function ensurePlayerOffBallFields(p: PlayerState): void {
  if (!p.temperament) p.temperament = getDefaultTemperamentForShirt(p.shirtNumber);
  if (!p.attitudeState) p.attitudeState = OffBallAttitude.BALANCED_FOCUS;
  if (p.attitudeTimer === undefined) p.attitudeTimer = 0;
  if (p.gestureType === undefined) p.gestureType = BodyGestureType.NONE;
  if (p.gestureTimer === undefined) p.gestureTimer = 0;
  if (p.gestureDuration === undefined) p.gestureDuration = 0.8;
  if (p.gestureTargetYaw === undefined) p.gestureTargetYaw = p.pelvisYaw;
  if (p.gestureHandSide === undefined) p.gestureHandSide = 1;
  if (p.zoneId === undefined) p.zoneId = 0;
  if (p.assignedCoverZoneId === undefined) p.assignedCoverZoneId = -1;
  if (p.doubleMovePhase === undefined) p.doubleMovePhase = 0;
  if (p.doubleMoveTimer === undefined) p.doubleMoveTimer = 0;
  if (p.rotationSlotRole === undefined) p.rotationSlotRole = 0;
}

export function resetPlayerTransientOffBallState(p: PlayerState): void {
  ensurePlayerOffBallFields(p);
  p.attitudeState = OffBallAttitude.BALANCED_FOCUS;
  p.attitudeTimer = 0;
  p.gestureType = BodyGestureType.NONE;
  p.gestureTimer = 0;
  p.gestureDuration = 0.8;
  p.gestureTargetYaw = p.pelvisYaw;
  p.gestureHandSide = 1;
  p.assignedCoverZoneId = -1;
  p.doubleMovePhase = 0;
  p.doubleMoveTimer = 0;
  p.rotationSlotRole = 0;
}

export function createEmptyRotationPool(): RotationLease[] {
  const pool: RotationLease[] = [];
  for (let i = 0; i < 4; i++) {
    const slots = new Int8Array(3);
    slots.fill(-1);
    pool.push({
      active: false,
      team: i < 2 ? TeamSide.HOME : TeamSide.AWAY,
      kind: 'NONE',
      slots,
      targetsXZ: new Float32Array(6),
      ttl: 0,
    });
  }
  return pool;
}

export function createEmptyDirectiveBus(): TacticalDirective[] {
  const bus: TacticalDirective[] = [];
  for (let i = 0; i < 8; i++) {
    bus.push({
      active: false,
      team: TeamSide.HOME,
      senderSlot: -1,
      receiverSlot: -1,
      targetOppSlot: -1,
      kind: 'NONE',
      gesture: BodyGestureType.NONE,
      targetX: 0,
      targetZ: 0,
      ttl: 0,
    });
  }
  return bus;
}

export function flushOffBallRuntimePools(
  rt: AIBrainRuntimeOffBallPools,
  state: MatchEngineState
): void {
  rt.offBallAccum = 0.1;
  rt.zoneCountHome.fill(0);
  rt.zoneCountAway.fill(0);
  rt.laneCountHome.fill(0);
  rt.laneCountAway.fill(0);
  rt.stratumCountHome.fill(0);
  rt.stratumCountAway.fill(0);
  rt.handoffLockSlot.fill(-1);
  rt.handoffTimerSec.fill(0);
  rt.vacatedCoverSlot.fill(-1);
  rt.vacatedCoverZone.fill(-1);
  rt.restDefenseLockMask.fill(0);
  rt.backlineTargetX[0] = -26;
  rt.backlineTargetX[1] = 26;
  rt.openRunIgnoredSec.fill(0);
  rt.doubleMoveTargetXZ.fill(0);
  rt.doubleMoveCooldown.fill(0);
  for (let i = 0; i < rt.rotationPool.length; i++) {
    rt.rotationPool[i].active = false;
    rt.rotationPool[i].kind = 'NONE';
    rt.rotationPool[i].ttl = 0;
    rt.rotationPool[i].slots.fill(-1);
    rt.rotationPool[i].targetsXZ.fill(0);
  }
  for (let i = 0; i < rt.directiveBus.length; i++) {
    rt.directiveBus[i].active = false;
    rt.directiveBus[i].senderSlot = -1;
    rt.directiveBus[i].receiverSlot = -1;
    rt.directiveBus[i].targetOppSlot = -1;
    rt.directiveBus[i].kind = 'NONE';
    rt.directiveBus[i].gesture = BodyGestureType.NONE;
    rt.directiveBus[i].ttl = 0;
  }
  for (let i = 0; i < state.players.length; i++) {
    resetPlayerTransientOffBallState(state.players[i]);
  }
}

const RUNTIME_MAP = new WeakMap<MatchEngineState, AIBrainRuntime>();

export function getPlayerSlot22(team: TeamSide, index: number): number {
  const base = team === TeamSide.HOME ? 0 : 11;
  const clamped = index < 0 ? 0 : index > 10 ? 10 : index;
  return base + clamped;
}

export function createDefaultRoles(): Record<number, RoleAssignment> {
  return {
    1: { role: FCIQRole.SWEEPER_KEEPER, focus: FCIQFocus.BALANCED, familiarity: 'ROLE_PLUS_PLUS' },
    2: { role: FCIQRole.ATTACKING_WINGBACK, focus: FCIQFocus.ATTACK, familiarity: 'ROLE_PLUS_PLUS' },
    4: { role: FCIQRole.BALL_PLAYING_DEFENDER, focus: FCIQFocus.DEFEND, familiarity: 'ROLE_PLUS_PLUS' },
    5: { role: FCIQRole.BALL_PLAYING_DEFENDER, focus: FCIQFocus.BUILD_UP, familiarity: 'ROLE_PLUS' },
    3: { role: FCIQRole.WIDE_BACK, focus: FCIQFocus.DEFEND, familiarity: 'ROLE_PLUS_PLUS' },
    6: { role: FCIQRole.DEEP_LYING_PLAYMAKER, focus: FCIQFocus.DEFEND, familiarity: 'ROLE_PLUS_PLUS' },
    8: { role: FCIQRole.PLAYMAKER, focus: FCIQFocus.ROAMING, familiarity: 'ROLE_PLUS_PLUS' },
    10: { role: FCIQRole.HALF_WINGER, focus: FCIQFocus.ATTACK, familiarity: 'ROLE_PLUS_PLUS' },
    7: { role: FCIQRole.INSIDE_FORWARD, focus: FCIQFocus.ATTACK, familiarity: 'ROLE_PLUS_PLUS' },
    11: { role: FCIQRole.WINGER, focus: FCIQFocus.VERSATILE, familiarity: 'ROLE_PLUS_PLUS' },
    9: { role: FCIQRole.ADVANCED_FORWARD, focus: FCIQFocus.VERSATILE, familiarity: 'ROLE_PLUS_PLUS' },
  };
}

export function regimeFromLineHeight(height: number): LineHeightRegime {
  if (height <= 30) return LineHeightRegime.DEEP;
  if (height <= 60) return LineHeightRegime.BALANCED;
  if (height <= 90) return LineHeightRegime.HIGH;
  return LineHeightRegime.AGGRESSIVE;
}

export function createDefaultProfile(
  difficulty: DifficultyLevel,
  isHome: boolean
): TeamTacticalProfile {
  const lineHeight = isHome
    ? 58
    : difficulty === DifficultyLevel.WORLD_CLASS
      ? 72
      : difficulty === DifficultyLevel.SEMI_PRO
        ? 54
        : 38;
  const pressMode: PressMode = isHome
    ? 'MID_BLOCK'
    : difficulty === DifficultyLevel.WORLD_CLASS
      ? 'HIGH_PRESS'
      : 'MID_BLOCK';
  return {
    formation: '4-3-3',
    pressMode,
    buildUp: isHome
      ? BuildUpStyle.BALANCED
      : difficulty === DifficultyLevel.WORLD_CLASS
        ? BuildUpStyle.SHORT_PASSING
        : BuildUpStyle.COUNTER,
    lineHeight,
    regime: regimeFromLineHeight(lineHeight),
    preset: isHome ? GameplayPreset.COMPETITIVE : GameplayPreset.AUTHENTIC,
    pressTrapSide: 0,
    attackingBrain: AttackingBrainArchetype.ADAPTIVE_HYBRID,
    rolesByShirt: createDefaultRoles(),
  };
}

function createEmptyThirdMan(): ThirdManState {
  return {
    active: false,
    source: undefined,
    passerId: null,
    wallId: null,
    runnerId: null,
    timer: 0,
    targetPos: { x: 0, y: 0, z: 0 },
  };
}

function createBacklineState(initLineX: number): BacklineState {
  return {
    targetLineX: initLineX,
    ballPressure: 'NEUTRAL',
    dropUrgency: 0,
    activeStopperId: null,
    offsideTrapTimer: 0,
    cutbackAlert: false,
  };
}

function createPressingState(): PressingState {
  return {
    primaryId: null,
    secondaryId: null,
    shadowTargetId: null,
    escapeLaneMid: { x: 0, y: 0, z: 0 },
    coverDefenderId: null,
    coverTargetPos: { x: 0, y: 0, z: 0 },
  };
}

function createLooseBallInterceptState(): LooseBallInterceptState {
  return {
    active: false,
    primaryId: null,
    secondaryId: null,
    interceptPt: { x: 0, y: 0, z: 0 },
    arrivalTime: 99,
    horizonSec: 0,
  };
}

function resetBacklineInPlace(bl: BacklineState, initLineX: number): void {
  bl.targetLineX = initLineX;
  bl.ballPressure = 'NEUTRAL';
  bl.dropUrgency = 0;
  bl.activeStopperId = null;
  bl.offsideTrapTimer = 0;
  bl.cutbackAlert = false;
}

function resetPressingInPlace(pr: PressingState): void {
  pr.primaryId = null;
  pr.secondaryId = null;
  pr.shadowTargetId = null;
  pr.escapeLaneMid.x = 0;
  pr.escapeLaneMid.y = 0;
  pr.escapeLaneMid.z = 0;
  pr.coverDefenderId = null;
  pr.coverTargetPos.x = 0;
  pr.coverTargetPos.y = 0;
  pr.coverTargetPos.z = 0;
}

function resetInterceptInPlace(ic: LooseBallInterceptState): void {
  ic.active = false;
  ic.primaryId = null;
  ic.secondaryId = null;
  ic.interceptPt.x = 0;
  ic.interceptPt.y = 0;
  ic.interceptPt.z = 0;
  ic.arrivalTime = 99;
  ic.horizonSec = 0;
}

export function createOpportunityBrainBuffers(): OpportunityBrainBuffers {
  const topKCellIdxHome = new Int32Array(OPP_TOP_K);
  topKCellIdxHome.fill(-1);
  const topKCellIdxAway = new Int32Array(OPP_TOP_K);
  topKCellIdxAway.fill(-1);
  const mapElitesRunnerSlotHome = new Int8Array(MAP_ELITES_NICHES);
  mapElitesRunnerSlotHome.fill(-1);
  const mapElitesRunnerSlotAway = new Int8Array(MAP_ELITES_NICHES);
  mapElitesRunnerSlotAway.fill(-1);
  const rollout2PlyTargetSlot6 = new Int8Array(OPP_TOP_K);
  rollout2PlyTargetSlot6.fill(-1);
  const carTivPrior = new Float32Array(2);
  carTivPrior.fill(1.0);
  const carEpvPrior = new Float32Array(2);
  carEpvPrior.fill(1.0);
  const carArchetypeWeights = new Float32Array(14);
  carArchetypeWeights.fill(1.0);
  const ppcf532Home = new Float32Array(OPP_GRID_CELLS_532);
  ppcf532Home.fill(0.5);
  const ppcf532Away = new Float32Array(OPP_GRID_CELLS_532);
  ppcf532Away.fill(0.5);
  const nexcpThreshold = new Float32Array(2);
  nexcpThreshold.fill(0.08);

  return {
    ppcf532Home,
    ppcf532Away,
    epv532Home: new Float32Array(OPP_GRID_CELLS_532),
    epv532Away: new Float32Array(OPP_GRID_CELLS_532),
    obso532Home: new Float32Array(OPP_GRID_CELLS_532),
    obso532Away: new Float32Array(OPP_GRID_CELLS_532),
    deltaEpv532Home: new Float32Array(OPP_GRID_CELLS_532),
    deltaEpv532Away: new Float32Array(OPP_GRID_CELLS_532),
    xgPlusWindowHome: new Float32Array(10),
    xgPlusWindowAway: new Float32Array(10),
    xgPlusCursor: new Uint8Array(2),
    xgPlusAgg: new Float32Array(2),
    nexcpHistoryHome: new Float32Array(32),
    nexcpHistoryAway: new Float32Array(32),
    nexcpCount: new Uint8Array(2),
    nexcpHead: new Uint8Array(2),
    nexcpThreshold,
    opportunityAlertActive: new Uint8Array(2),
    topKCellIdxHome,
    topKCellIdxAway,
    topKDeltaEpvHome: new Float32Array(OPP_TOP_K),
    topKDeltaEpvAway: new Float32Array(OPP_TOP_K),
    topKVerified6DofHome: new Float32Array(OPP_TOP_K),
    topKVerified6DofAway: new Float32Array(OPP_TOP_K),
    topKCount: new Uint8Array(2),
    lastStage1Ms: 0,
    lastStage2Ms: 0,
    checkerboardPhase: 0,
    d2EdgeFeatures: new Float32Array(22 * 22 * 4),
    tivScore22: new Float32Array(22),
    lbsScore22: new Float32Array(22),
    sgmScore22: new Float32Array(22),
    sdiScore22: new Float32Array(22),
    efObsoGain22: new Float32Array(22),
    orientFeasibility22: new Float32Array(22),
    disguiseGain22: new Float32Array(22),
    mapElitesFitnessHome: new Float32Array(MAP_ELITES_NICHES),
    mapElitesFitnessAway: new Float32Array(MAP_ELITES_NICHES),
    mapElitesTargetXZHome: new Float32Array(MAP_ELITES_NICHES * 2),
    mapElitesTargetXZAway: new Float32Array(MAP_ELITES_NICHES * 2),
    mapElitesRunnerSlotHome,
    mapElitesRunnerSlotAway,
    leaseTier22: new Uint8Array(22),
    leaseTtl22: new Float32Array(22),
    leaseTargetXZ22: new Float32Array(44),
    leaseBaseEpv22: new Float32Array(22),
    rollout2PlyScore6: new Float32Array(OPP_TOP_K),
    rollout2PlyAction6: new Uint8Array(OPP_TOP_K),
    rollout2PlyTargetSlot6,
    rollout2PlyPower6: new Float32Array(OPP_TOP_K),
    rollout2PlyAimXZ6: new Float32Array(OPP_TOP_K * 2),
    rollout2PlyCount: 0,
    carTivPrior,
    carEpvPrior,
    carArchetypeWeights,
    carPlayerCredit22: new Float32Array(22),
    carEvaluatedFrames: 0,
  };
}

export function resetOpportunityTransientInPlace(opp: OpportunityBrainBuffers): void {
  opp.ppcf532Home.fill(0.5);
  opp.ppcf532Away.fill(0.5);
  opp.epv532Home.fill(0);
  opp.epv532Away.fill(0);
  opp.obso532Home.fill(0);
  opp.obso532Away.fill(0);
  opp.deltaEpv532Home.fill(0);
  opp.deltaEpv532Away.fill(0);
  opp.xgPlusWindowHome.fill(0);
  opp.xgPlusWindowAway.fill(0);
  opp.xgPlusCursor.fill(0);
  opp.xgPlusAgg.fill(0);
  opp.nexcpHistoryHome.fill(0);
  opp.nexcpHistoryAway.fill(0);
  opp.nexcpCount.fill(0);
  opp.nexcpHead.fill(0);
  opp.nexcpThreshold.fill(0.08);
  opp.opportunityAlertActive.fill(0);
  opp.topKCellIdxHome.fill(-1);
  opp.topKCellIdxAway.fill(-1);
  opp.topKDeltaEpvHome.fill(0);
  opp.topKDeltaEpvAway.fill(0);
  opp.topKVerified6DofHome.fill(0);
  opp.topKVerified6DofAway.fill(0);
  opp.topKCount.fill(0);
  opp.lastStage1Ms = 0;
  opp.lastStage2Ms = 0;
  opp.checkerboardPhase = 0;
  opp.d2EdgeFeatures.fill(0);
  opp.tivScore22.fill(0);
  opp.lbsScore22.fill(0);
  opp.sgmScore22.fill(0);
  opp.sdiScore22.fill(0);
  opp.efObsoGain22.fill(0);
  opp.orientFeasibility22.fill(0);
  opp.disguiseGain22.fill(0);
  opp.mapElitesFitnessHome.fill(0);
  opp.mapElitesFitnessAway.fill(0);
  opp.mapElitesTargetXZHome.fill(0);
  opp.mapElitesTargetXZAway.fill(0);
  opp.mapElitesRunnerSlotHome.fill(-1);
  opp.mapElitesRunnerSlotAway.fill(-1);
  opp.leaseTier22.fill(0);
  opp.leaseTtl22.fill(0);
  opp.leaseTargetXZ22.fill(0);
  opp.leaseBaseEpv22.fill(0);
  opp.rollout2PlyScore6.fill(0);
  opp.rollout2PlyAction6.fill(0);
  opp.rollout2PlyTargetSlot6.fill(-1);
  opp.rollout2PlyPower6.fill(0);
  opp.rollout2PlyAimXZ6.fill(0);
  opp.rollout2PlyCount = 0;
  // NOTE: carTivPrior, carEpvPrior, carArchetypeWeights, carPlayerCredit22, carEvaluatedFrames
  // intentionally persist across halves/restarts so offline CAR calibration carries forward.
}

export function createPositioningSmartBrainRuntime(): PositioningSmartBrainRuntime {
  const ppcfHome532 = new Float32Array(OPP_GRID_CELLS_532);
  ppcfHome532.fill(0.5);
  const ppcfAway532 = new Float32Array(OPP_GRID_CELLS_532);
  ppcfAway532.fill(0.5);
  const boxXgClaimHome532 = new Float32Array(OPP_GRID_CELLS_532);
  boxXgClaimHome532.fill(1.0);
  const boxXgClaimAway532 = new Float32Array(OPP_GRID_CELLS_532);
  boxXgClaimAway532.fill(1.0);
  const sacchiBlockDepthM = new Float32Array(2);
  sacchiBlockDepthM.fill(22.0);
  const restDefenseSuperiority = new Float32Array(2);
  restDefenseSuperiority.fill(1.7);

  return {
    ppcfHome532,
    ppcfAway532,
    obpvHome532: new Float32Array(OPP_GRID_CELLS_532),
    obpvAway532: new Float32Array(OPP_GRID_CELLS_532),
    dxtHome532: new Float32Array(OPP_GRID_CELLS_532),
    dxtAway532: new Float32Array(OPP_GRID_CELLS_532),
    utilityHome532: new Float32Array(OPP_GRID_CELLS_532),
    utilityAway532: new Float32Array(OPP_GRID_CELLS_532),
    boxXgClaimHome532,
    boxXgClaimAway532,
    corridorCountHome: new Uint8Array(5),
    corridorCountAway: new Uint8Array(5),
    stratumCountHome: new Uint8Array(4),
    stratumCountAway: new Uint8Array(4),
    transitionTimerSec: new Float32Array(2),
    counterpressActive: new Uint8Array(2),
    touchlineTrapSide: new Int8Array(2),
    sacchiBlockDepthM,
    restDefenseSuperiority,
    oppDeepSpaceShare: new Float32Array(2),
    occludedOppMask: new Uint32Array(2),
    pinnedTargetXZ22: new Float32Array(44),
    pinnedTargetValid22: new Uint8Array(22),
    gridEpoch: 1,
    coordTickCount: 0,
    lastCachedPossTeam: -1,
    stencilMemoEpoch22: new Int32Array(22),
    stencilMemoAnchorXZ22: new Float32Array(44),
    cachedOffBallTargetXZ22: new Float32Array(44),
    cachedOffBallYaw22: new Float32Array(22),
    cachedOffBallFlags22: new Uint8Array(22),
  };
}

export function resetPositioningBuffersInPlace(pos: PositioningSmartBrainRuntime): void {
  pos.ppcfHome532.fill(0.5);
  pos.ppcfAway532.fill(0.5);
  pos.obpvHome532.fill(0);
  pos.obpvAway532.fill(0);
  pos.dxtHome532.fill(0);
  pos.dxtAway532.fill(0);
  pos.utilityHome532.fill(0);
  pos.utilityAway532.fill(0);
  pos.boxXgClaimHome532.fill(1.0);
  pos.boxXgClaimAway532.fill(1.0);
  pos.corridorCountHome.fill(0);
  pos.corridorCountAway.fill(0);
  pos.stratumCountHome.fill(0);
  pos.stratumCountAway.fill(0);
  pos.transitionTimerSec.fill(0);
  pos.counterpressActive.fill(0);
  pos.touchlineTrapSide.fill(0);
  pos.sacchiBlockDepthM.fill(22.0);
  pos.restDefenseSuperiority.fill(1.7);
  pos.oppDeepSpaceShare.fill(0);
  pos.occludedOppMask.fill(0);
  pos.pinnedTargetXZ22.fill(0);
  pos.pinnedTargetValid22.fill(0);
  pos.gridEpoch = 1;
  pos.coordTickCount = 0;
  pos.lastCachedPossTeam = -1;
  pos.stencilMemoEpoch22.fill(0);
  pos.stencilMemoAnchorXZ22.fill(0);
  pos.cachedOffBallTargetXZ22.fill(0);
  pos.cachedOffBallYaw22.fill(0);
  pos.cachedOffBallFlags22.fill(0);
}

const _READONLY_REPLAY_OPPORTUNITY_FALLBACK: Readonly<OpportunityBrainBuffers> = Object.freeze(
  createOpportunityBrainBuffers()
);

/**
 * Replay-isolated read-only accessor for v6.0 OpportunityBrainBuffers.
 * When isReplayMode === true (e.g. replayScratchRef scrubbing), never allocates or mutates RUNTIME_MAP.
 */
export function getReadOnlyOpportunityRuntime(
  state: MatchEngineState,
  isReplayMode = false
): Readonly<OpportunityBrainBuffers> {
  if (isReplayMode) {
    return _READONLY_REPLAY_OPPORTUNITY_FALLBACK;
  }
  const existing = RUNTIME_MAP.get(state);
  return existing ? existing.opportunity : _READONLY_REPLAY_OPPORTUNITY_FALLBACK;
}

export function flushTransientRuntime(rt: AIBrainRuntime, state: MatchEngineState): void {
  rt.gegenpressTimer = 0;
  rt.gegenpressTeam = null;
  rt.activeSetPiece = null;
  rt.playerLockedId = null;
  rt.homeMarkingMap.clear();
  rt.awayMarkingMap.clear();
  rt.prevHomeMarking.clear();
  rt.prevAwayMarking.clear();
  rt.oneTwoRunners.clear();
  rt.intentMemory.clear();
  rt.thirdManHome = createEmptyThirdMan();
  rt.thirdManAway = createEmptyThirdMan();

  rt.creativity.laPausaTimers.fill(0);
  rt.creativity.decoyPelvisYaws.fill(0);
  rt.creativity.laPausaTargetSlot.fill(-1);
  rt.creativity.feintTimers.fill(0);
  rt.creativity.feintExitAngles.fill(0);
  rt.creativity.activeHypothesis.fill(0);
  rt.creativity.rhombusHomeX.fill(0);
  rt.creativity.rhombusHomeZ.fill(0);
  rt.creativity.rhombusHomeSlot22.fill(-1);
  rt.creativity.rhombusAwayX.fill(0);
  rt.creativity.rhombusAwayZ.fill(0);
  rt.creativity.rhombusAwaySlot22.fill(-1);
  rt.creativity.laneOccupancyHome.fill(0);
  rt.creativity.laneOccupancyAway.fill(0);
  seedCreativityAwareness(rt.creativity, state);

  rt.prevBallVel.x = state.ball.vel.x;
  rt.prevBallVel.y = state.ball.vel.y;
  rt.prevBallVel.z = state.ball.vel.z;
  rt.ballAccelEst.x = 0;
  rt.ballAccelEst.y = 0;
  rt.ballAccelEst.z = 0;
  rt.prevBallOwnerId = state.ball.ownerId;
  resetBacklineInPlace(rt.homeBackline, -32);
  resetBacklineInPlace(rt.awayBackline, 32);
  resetPressingInPlace(rt.homePress);
  resetPressingInPlace(rt.awayPress);
  resetInterceptInPlace(rt.homeIntercept);
  resetInterceptInPlace(rt.awayIntercept);
  rt.homeSetPieceRecoveryTimer = 0;
  rt.awaySetPieceRecoveryTimer = 0;
  rt.spatialAccum = 0.12;
  rt.assignAccum = 0.12;

  rt.bellmanValHome.fill(0);
  rt.bellmanValAway.fill(0);
  rt.bestNextMateIdxHome.fill(-1);
  rt.bestNextMateIdxAway.fill(-1);
  rt.laneOccHome.fill(0);
  rt.laneOccAway.fill(0);
  rt.laPausaTimer.fill(0);
  rt.laPausaTargetIdx.fill(-1);
  rt.feintPhase.fill(0);
  rt.feintTimer.fill(0);
  rt.feintExitAngle.fill(0);
  rt.feintCooldown.fill(0);
  rt.setPieceRoutine = 0;
  rt.prePlanAction22.fill(0);
  rt.prePlanTargetSlot22.fill(-1);
  rt.prePlanYaw22.fill(0);
  rt.prePlanTimer22.fill(0);
  rt.spaceTempoMode22.fill(0);
  rt.spaceTempoTimer22.fill(0);
  rt.spaceTempoAngle22.fill(0);
  rt.spaceWaitTeamSlot2.fill(-1);
  rt.scoringPurposeMode22.fill(ScoringPurposeMode.WAITING_FOR_PASSES);

  flushOffBallRuntimePools(rt, state);
  resetAttackingBuffersInPlace(rt.attacking, state);
  resetOpportunityTransientInPlace(rt.opportunity);
  resetPositioningBuffersInPlace(rt.positioning);
}

export function getOrCreateRuntime(state: MatchEngineState): AIBrainRuntime {
  let rt = RUNTIME_MAP.get(state);
  if (!rt) {
    const backlineTargetX = new Float32Array(2);
    backlineTargetX[0] = -26;
    backlineTargetX[1] = 26;
    const handoffLockSlot = new Int8Array(22);
    handoffLockSlot.fill(-1);
    const vacatedCoverSlot = new Int8Array(22);
    vacatedCoverSlot.fill(-1);
    const vacatedCoverZone = new Int8Array(22);
    vacatedCoverZone.fill(-1);
    const creativity = createCreativityBuffers();
    seedCreativityAwareness(creativity, state);
    const attacking = createInitialAttackingBuffers();
    const opportunity = createOpportunityBrainBuffers();
    const positioning = createPositioningSmartBrainRuntime();

    rt = {
      lastClockSeconds: state.stats.halfClockSeconds,
      lastHalf: state.stats.half,
      prevPhase: state.phase,
      spatialAccum: 0.12,
      assignAccum: 0.12,
      offBallAccum: 0.1,
      zoneCountHome: new Uint8Array(20),
      zoneCountAway: new Uint8Array(20),
      laneCountHome: new Uint8Array(5),
      laneCountAway: new Uint8Array(5),
      stratumCountHome: new Uint8Array(4),
      stratumCountAway: new Uint8Array(4),
      handoffLockSlot,
      handoffTimerSec: new Float32Array(22),
      vacatedCoverSlot,
      vacatedCoverZone,
      restDefenseLockMask: new Uint32Array(2),
      backlineTargetX,
      openRunIgnoredSec: new Float32Array(22),
      doubleMoveTargetXZ: new Float32Array(44),
      doubleMoveCooldown: new Float32Array(22),
      rotationPool: createEmptyRotationPool(),
      directiveBus: createEmptyDirectiveBus(),
      prevPossessionTeam: state.ball.lastTouchTeam,
      gegenpressTimer: 0,
      gegenpressTeam: null,
      gegenpressOrigin: { x: 0, y: 0, z: 0 },
      prevBallVel: { x: state.ball.vel.x, y: state.ball.vel.y, z: state.ball.vel.z },
      ballAccelEst: { x: 0, y: 0, z: 0 },
      prevBallOwnerId: state.ball.ownerId,
      ppcfHome: new Float32Array(96),
      ppcfAway: new Float32Array(96),
      xtHome: new Float32Array(96),
      xtAway: new Float32Array(96),
      homeOffsideLineX: -20,
      awayOffsideLineX: 20,
      homeBackline: createBacklineState(-32),
      awayBackline: createBacklineState(32),
      homePress: createPressingState(),
      awayPress: createPressingState(),
      homeIntercept: createLooseBallInterceptState(),
      awayIntercept: createLooseBallInterceptState(),
      homeSetPieceRecoveryTimer: 0,
      awaySetPieceRecoveryTimer: 0,
      homeMarkingMap: new Map(),
      awayMarkingMap: new Map(),
      prevHomeMarking: new Map(),
      prevAwayMarking: new Map(),
      intentMemory: new Map(),
      prevBanner: state.stats.lastEventBanner,
      activeSetPiece: null,
      playerLockedId: null,
      oneTwoRunners: new Map(),
      thirdManHome: createEmptyThirdMan(),
      thirdManAway: createEmptyThirdMan(),
      bellmanValHome: new Float32Array(11),
      bellmanValAway: new Float32Array(11),
      bestNextMateIdxHome: new Int8Array(11).fill(-1),
      bestNextMateIdxAway: new Int8Array(11).fill(-1),
      laneOccHome: new Int8Array(5),
      laneOccAway: new Int8Array(5),
      laPausaTimer: new Float32Array(22),
      laPausaTargetIdx: new Int8Array(22).fill(-1),
      feintPhase: new Int8Array(22),
      feintTimer: new Float32Array(22),
      feintExitAngle: new Float32Array(22),
      feintCooldown: new Float32Array(22),
      setPieceRoutine: 0,
      prePlanAction22: new Uint8Array(22),
      prePlanTargetSlot22: new Int8Array(22).fill(-1),
      prePlanYaw22: new Float32Array(22),
      prePlanTimer22: new Float32Array(22),
      spaceTempoMode22: new Uint8Array(22),
      spaceTempoTimer22: new Float32Array(22),
      spaceTempoAngle22: new Float32Array(22),
      spaceWaitTeamSlot2: new Int8Array(2).fill(-1),
      scoringPurposeMode22: new Uint8Array(22).fill(ScoringPurposeMode.WAITING_FOR_PASSES),
      creativity,
      attacking,
      opportunity,
      positioning,
      homeTactics: createDefaultProfile(state.difficulty, true),
      awayTactics: createDefaultProfile(state.difficulty, false),
      userTendency: {
        windowTimer: 0,
        flankLeftSamples: 0,
        flankRightSamples: 0,
        centralSamples: 0,
        throughBallCount: 0,
        lobPassCount: 0,
        sprintPressTicks: 0,
        totalTicks: 0,
      },
    };
    resetAttackingBuffersInPlace(rt.attacking, state);
    RUNTIME_MAP.set(state, rt);
  }

  const clockReset = state.stats.halfClockSeconds < rt.lastClockSeconds - 0.0001;
  const halfChanged = state.stats.half !== rt.lastHalf;
  const phaseEnteredLive = rt.prevPhase !== MatchPhase.LIVE && state.phase === MatchPhase.LIVE;

  if (state.phase !== MatchPhase.LIVE || phaseEnteredLive || halfChanged || clockReset) {
    flushTransientRuntime(rt, state);
    rt.lastClockSeconds = state.stats.halfClockSeconds;
  }
  rt.lastHalf = state.stats.half;
  rt.prevPhase = state.phase;
  return rt;
}

export function getRoleFamiliarityBonus(fam: RoleAssignment['familiarity']): number {
  switch (fam) {
    case 'ROLE_PLUS_PLUS':
      return 1.08;
    case 'ROLE_PLUS':
      return 1.04;
    case 'BASE':
      return 1.0;
    case 'OUT_OF_POS':
      return 0.92;
  }
}

export function isDefenderRole(role: PlayerRole): boolean {
  return role === PlayerRole.CB || role === PlayerRole.FB;
}

const FORMATION_PRESET_ANCHORS: Record<
  FormationKind,
  Record<number, { anchorX: number; anchorZ: number; assignment: RoleAssignment }>
> = {
  '4-3-3': Object.fromEntries(
    FORMATION_433.map((slot) => [
      slot.shirtNumber,
      {
        anchorX: slot.normX,
        anchorZ: slot.normZ,
        assignment: createDefaultRoles()[slot.shirtNumber],
      },
    ])
  ),
  '4-2-3-1': {
    1: {
      anchorX: -0.94,
      anchorZ: 0.0,
      assignment: { role: FCIQRole.SWEEPER_KEEPER, focus: FCIQFocus.BALANCED, familiarity: 'ROLE_PLUS_PLUS' },
    },
    2: {
      anchorX: -0.58,
      anchorZ: 0.68,
      assignment: { role: FCIQRole.ATTACKING_WINGBACK, focus: FCIQFocus.SUPPORT, familiarity: 'ROLE_PLUS_PLUS' },
    },
    4: {
      anchorX: -0.66,
      anchorZ: 0.24,
      assignment: { role: FCIQRole.BALL_PLAYING_DEFENDER, focus: FCIQFocus.DEFEND, familiarity: 'ROLE_PLUS_PLUS' },
    },
    5: {
      anchorX: -0.66,
      anchorZ: -0.24,
      assignment: { role: FCIQRole.BALL_PLAYING_DEFENDER, focus: FCIQFocus.BUILD_UP, familiarity: 'ROLE_PLUS' },
    },
    3: {
      anchorX: -0.60,
      anchorZ: -0.68,
      assignment: { role: FCIQRole.INVERTED_WINGBACK, focus: FCIQFocus.SUPPORT, familiarity: 'ROLE_PLUS_PLUS' },
    },
    6: {
      anchorX: -0.24,
      anchorZ: 0.24,
      assignment: { role: FCIQRole.HOLDING, focus: FCIQFocus.DEFEND, familiarity: 'ROLE_PLUS_PLUS' },
    },
    8: {
      anchorX: -0.20,
      anchorZ: -0.26,
      assignment: { role: FCIQRole.DEEP_LYING_PLAYMAKER, focus: FCIQFocus.SUPPORT, familiarity: 'ROLE_PLUS' },
    },
    10: {
      anchorX: 0.16,
      anchorZ: 0.0,
      assignment: { role: FCIQRole.PLAYMAKER, focus: FCIQFocus.ATTACK, familiarity: 'ROLE_PLUS_PLUS' },
    },
    7: {
      anchorX: 0.24,
      anchorZ: 0.58,
      assignment: { role: FCIQRole.INSIDE_FORWARD, focus: FCIQFocus.ATTACK, familiarity: 'ROLE_PLUS_PLUS' },
    },
    11: {
      anchorX: 0.24,
      anchorZ: -0.58,
      assignment: { role: FCIQRole.WIDE_PLAYMAKER, focus: FCIQFocus.VERSATILE, familiarity: 'ROLE_PLUS_PLUS' },
    },
    9: {
      anchorX: 0.48,
      anchorZ: 0.0,
      assignment: { role: FCIQRole.ADVANCED_FORWARD, focus: FCIQFocus.VERSATILE, familiarity: 'ROLE_PLUS_PLUS' },
    },
  },
  '3-5-2': {
    1: {
      anchorX: -0.94,
      anchorZ: 0.0,
      assignment: { role: FCIQRole.SWEEPER_KEEPER, focus: FCIQFocus.BALANCED, familiarity: 'ROLE_PLUS_PLUS' },
    },
    4: {
      anchorX: -0.66,
      anchorZ: 0.36,
      assignment: { role: FCIQRole.BALL_PLAYING_DEFENDER, focus: FCIQFocus.DEFEND, familiarity: 'ROLE_PLUS_PLUS' },
    },
    5: {
      anchorX: -0.69,
      anchorZ: 0.0,
      assignment: { role: FCIQRole.STOPPER, focus: FCIQFocus.DEFEND, familiarity: 'ROLE_PLUS_PLUS' },
    },
    3: {
      anchorX: -0.66,
      anchorZ: -0.36,
      assignment: { role: FCIQRole.WIDE_BACK, focus: FCIQFocus.DEFEND, familiarity: 'ROLE_PLUS' },
    },
    2: {
      anchorX: -0.10,
      anchorZ: 0.78,
      assignment: { role: FCIQRole.ATTACKING_WINGBACK, focus: FCIQFocus.ATTACK, familiarity: 'ROLE_PLUS_PLUS' },
    },
    7: {
      anchorX: -0.10,
      anchorZ: -0.78,
      assignment: { role: FCIQRole.WINGBACK, focus: FCIQFocus.VERSATILE, familiarity: 'ROLE_PLUS' },
    },
    6: {
      anchorX: -0.26,
      anchorZ: 0.0,
      assignment: { role: FCIQRole.DEEP_LYING_PLAYMAKER, focus: FCIQFocus.DEFEND, familiarity: 'ROLE_PLUS_PLUS' },
    },
    8: {
      anchorX: 0.05,
      anchorZ: 0.30,
      assignment: { role: FCIQRole.BOX_CRASHER, focus: FCIQFocus.ATTACK, familiarity: 'ROLE_PLUS_PLUS' },
    },
    10: {
      anchorX: 0.12,
      anchorZ: -0.28,
      assignment: { role: FCIQRole.HALF_WINGER, focus: FCIQFocus.ATTACK, familiarity: 'ROLE_PLUS_PLUS' },
    },
    9: {
      anchorX: 0.48,
      anchorZ: 0.22,
      assignment: { role: FCIQRole.TARGET_FORWARD, focus: FCIQFocus.ATTACK, familiarity: 'ROLE_PLUS_PLUS' },
    },
    11: {
      anchorX: 0.44,
      anchorZ: -0.22,
      assignment: { role: FCIQRole.POACHER, focus: FCIQFocus.VERSATILE, familiarity: 'ROLE_PLUS' },
    },
  },
};

export function applyFormationToTeam(
  state: MatchEngineState,
  team: TeamSide,
  formation: FormationKind
): TeamTacticalProfile {
  const rt = getOrCreateRuntime(state);
  const profile = team === TeamSide.HOME ? rt.homeTactics : rt.awayTactics;
  const preset = FORMATION_PRESET_ANCHORS[formation];

  profile.formation = formation;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.team !== team) continue;
    const cfg = preset[p.shirtNumber];
    if (cfg) {
      p.anchorX = cfg.anchorX;
      p.anchorZ = cfg.anchorZ;
      profile.rolesByShirt[p.shirtNumber] = { ...cfg.assignment };
    }
  }
  return profile;
}

export function setHomeFormation(
  state: MatchEngineState,
  formation: FormationKind
): TeamTacticalProfile {
  return applyFormationToTeam(state, TeamSide.HOME, formation);
}

export function setHomeAttackingBrain(
  state: MatchEngineState,
  archetype: AttackingBrainArchetype
): TeamTacticalProfile {
  const rt = getOrCreateRuntime(state);
  rt.homeTactics.attackingBrain = archetype;
  const code = ARCHETYPE_ORDER_LIST.indexOf(archetype);
  rt.attacking.effectiveArchetype[0] = code >= 0 ? code : 6;
  rt.attacking.archetypeHoldTimer[0] = 0;
  return rt.homeTactics;
}

export function cycleHomeAttackingBrain(state: MatchEngineState): TeamTacticalProfile {
  const rt = getOrCreateRuntime(state);
  const idx = ARCHETYPE_ORDER_LIST.indexOf(rt.homeTactics.attackingBrain);
  const next = ARCHETYPE_ORDER_LIST[(idx + 1) % ARCHETYPE_ORDER_LIST.length];
  return setHomeAttackingBrain(state, next);
}

export function cycleHomePressMode(state: MatchEngineState): TeamTacticalProfile {
  const rt = getOrCreateRuntime(state);
  const order: PressMode[] = ['LOW_BLOCK', 'MID_BLOCK', 'HIGH_PRESS', 'GEGENPRESS'];
  const idx = order.indexOf(rt.homeTactics.pressMode);
  const nextMode = order[(idx + 1) % order.length];
  rt.homeTactics.pressMode = nextMode;

  const targetHeight =
    nextMode === 'LOW_BLOCK'
      ? 30
      : nextMode === 'MID_BLOCK'
        ? 54
        : nextMode === 'HIGH_PRESS'
          ? 76
          : 92;
  rt.homeTactics.lineHeight = targetHeight;
  rt.homeTactics.regime = regimeFromLineHeight(targetHeight);
  return rt.homeTactics;
}

/** Phase 3 HUD helper: cycle HOME Build-Up Style via hotkey without mutating MatchEngineState schema */
export function cycleHomeBuildUpStyle(state: MatchEngineState): TeamTacticalProfile {
  const rt = getOrCreateRuntime(state);
  const order = [BuildUpStyle.SHORT_PASSING, BuildUpStyle.BALANCED, BuildUpStyle.COUNTER];
  const idx = order.indexOf(rt.homeTactics.buildUp);
  rt.homeTactics.buildUp = order[(idx + 1) % order.length];
  return rt.homeTactics;
}

/** Phase 3 HUD helper: adjust HOME Defensive Line Height via hotkey */
export function stepHomeLineHeight(state: MatchEngineState, delta: number): TeamTacticalProfile {
  const rt = getOrCreateRuntime(state);
  const next = Math.max(20, Math.min(95, rt.homeTactics.lineHeight + delta));
  rt.homeTactics.lineHeight = next;
  rt.homeTactics.regime = regimeFromLineHeight(next);
  rt.homeTactics.pressMode =
    next <= 34
      ? 'LOW_BLOCK'
      : next <= 62
        ? 'MID_BLOCK'
        : next <= 86
          ? 'HIGH_PRESS'
          : 'GEGENPRESS';
  return rt.homeTactics;
}

/** Phase 4 Halftime Director helper: apply returned halftime tactical adjustments to AWAY AI */
export function applyHalftimeAdviceToAway(
  state: MatchEngineState,
  advice: HalftimeTacticalAdvice
): void {
  const rt = getOrCreateRuntime(state);
  const clampedHeight = Math.max(20, Math.min(92, Math.round(advice.lineHeight)));
  rt.awayTactics.lineHeight = clampedHeight;
  rt.awayTactics.regime = regimeFromLineHeight(clampedHeight);
  rt.awayTactics.pressMode =
    clampedHeight <= 34
      ? 'LOW_BLOCK'
      : clampedHeight <= 62
        ? 'MID_BLOCK'
        : clampedHeight <= 84
          ? 'HIGH_PRESS'
          : 'GEGENPRESS';
  const rawBuildUp = String(advice.buildUp);
  rt.awayTactics.buildUp =
    rawBuildUp === BuildUpStyle.SHORT_PASSING
      ? BuildUpStyle.SHORT_PASSING
      : rawBuildUp === BuildUpStyle.COUNTER
        ? BuildUpStyle.COUNTER
        : BuildUpStyle.BALANCED;
  rt.awayTactics.pressTrapSide =
    advice.pressTrapSide === -1 || advice.pressTrapSide === 1 ? advice.pressTrapSide : 0;
}

/** Read-only snapshot of HOME tactical settings & first-half telemetry for HUD / Halftime Director */
export function getHomeTacticsSnapshot(state: MatchEngineState): {
  formation: FormationKind;
  pressMode: PressMode;
  buildUp: BuildUpStyle;
  lineHeight: number;
  regime: LineHeightRegime;
  attackingBrain: AttackingBrainArchetype;
} {
  const rt = getOrCreateRuntime(state);
  return {
    formation: rt.homeTactics.formation,
    pressMode: rt.homeTactics.pressMode,
    buildUp: rt.homeTactics.buildUp,
    lineHeight: rt.homeTactics.lineHeight,
    regime: rt.homeTactics.regime,
    attackingBrain: rt.homeTactics.attackingBrain,
  };
}

export function getAttackingTelemetrySnapshot(state: MatchEngineState): {
  homeArchetype: AttackingBrainArchetype;
  awayArchetype: AttackingBrainArchetype;
  homeRushTimer: number;
  awayRushTimer: number;
  homeSeamWidth: number;
  awaySeamWidth: number;
  homeProbeStreak: number;
  awayProbeStreak: number;
} {
  const rt = getOrCreateRuntime(state);
  const hCode = rt.attacking.effectiveArchetype[0];
  const aCode = rt.attacking.effectiveArchetype[1];
  return {
    homeArchetype:
      hCode >= 0 && hCode < ARCHETYPE_ORDER_LIST.length
        ? ARCHETYPE_ORDER_LIST[hCode]
        : AttackingBrainArchetype.ADAPTIVE_HYBRID,
    awayArchetype:
      aCode >= 0 && aCode < ARCHETYPE_ORDER_LIST.length
        ? ARCHETYPE_ORDER_LIST[aCode]
        : AttackingBrainArchetype.ADAPTIVE_HYBRID,
    homeRushTimer: rt.attacking.rushTimer[0],
    awayRushTimer: rt.attacking.rushTimer[1],
    homeSeamWidth: rt.attacking.bestSeamWidth[0],
    awaySeamWidth: rt.attacking.bestSeamWidth[1],
    homeProbeStreak: rt.attacking.probePassStreak[0],
    awayProbeStreak: rt.attacking.probePassStreak[1],
  };
}

export function getHalftimeTelemetrySnapshot(state: MatchEngineState): {
  homeScore: number;
  awayScore: number;
  userLeftFlankRatio: number;
  userThroughBalls: number;
  userLobPasses: number;
} {
  const rt = getOrCreateRuntime(state);
  const ut = rt.userTendency;
  const totalFlank = ut.flankLeftSamples + ut.flankRightSamples;
  const userLeftFlankRatio =
    totalFlank > 0 ? Number((ut.flankLeftSamples / totalFlank).toFixed(3)) : 0.5;
  return {
    homeScore: state.stats.homeScore,
    awayScore: state.stats.awayScore,
    userLeftFlankRatio,
    userThroughBalls: ut.throughBallCount,
    userLobPasses: ut.lobPassCount,
  };
}
