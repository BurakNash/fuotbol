import { CoreAttributeKey, EquippedGiftedSkill } from './giftedSkills';

export type SkillCategory =
  | 'physical'
  | 'technical'
  | 'mental'
  | 'tactical'
  | 'goalkeeping';

export type ActiveV1SkillId = 'speed' | 'strength' | 'passing';

export type ActiveCoreAttributeId =
  | 'strength'
  | 'speed'
  | 'passing'
  | 'acceleration'
  | 'agility'
  | 'ball_control'
  | 'finishing'
  | 'vision'
  | 'anticipation'
  | 'balance_base';

export type ReservedFutureSkillId =
  // physical
  | 'acceleration'
  | 'agility'
  | 'stamina_capacity'
  | 'jumping'
  | 'balance_base'
  // technical
  | 'dribbling'
  | 'ball_control'
  | 'finishing'
  | 'shot_power'
  | 'tackling'
  | 'heading'
  // mental
  | 'vision'
  | 'composure'
  | 'positioning'
  | 'anticipation'
  | 'aggression'
  | 'work_rate'
  // tactical
  | 'pressing_iq'
  | 'offside_awareness'
  | 'defensive_marking'
  // goalkeeping
  | 'reflexes'
  | 'diving'
  | 'handling'
  | 'distribution';

export type SkillId = ActiveV1SkillId | ReservedFutureSkillId;

export interface SkillDescriptor {
  readonly id: SkillId;
  readonly label: string;
  readonly shortCode: string;
  readonly category: SkillCategory;
  readonly slotIndex: number;
  readonly activeInV1: boolean;
  readonly activeInV2: boolean;
  readonly profileKey?: CoreAttributeKey;
  readonly min: 1;
  readonly max: 99;
  readonly defaultValue: number;
}

/**
 * Immutable base player skill ratings (integer [1..99]) across all 10 Core Attributes
 * plus up to 2 Unique Gifted Skills (max 1 Platinum).
 */
export interface PlayerSkillsProfile {
  readonly schemaVersion: 1 | 2;
  // 3 Existing Core Attributes
  readonly strength: number;
  readonly speed: number;
  readonly passing: number;
  // 7 New Core Attributes
  readonly acceleration: number;
  readonly agility: number;
  readonly ballControl: number;
  readonly finishing: number;
  readonly spatialIq: number;
  readonly anticipation: number;
  readonly balance: number;
  // Gifted Skill Loadout (<= 2 slots, <= 1 Platinum)
  readonly giftedSkills: readonly EquippedGiftedSkill[];
  readonly dribbling?: number;
}

/**
 * Pre-allocated per-player zero-GC mirror of live SoA skill scalars & Gifted Skill modifiers.
 * Mutated strictly in-place by syncPlayerSkillsRuntimeZeroGC so leaf
 * physics/biomechanics/AI functions never allocate or require MatchEngineState.
 */
export interface PlayerLiveSkills {
  // v1.1 Existing Live Ratios & Scalars
  effSpeedRatio: number;
  effStrengthRatio: number;
  effPassingRatio: number;
  effTopSpeedMps: number;
  effStrengthScalar: number;
  effPassPrecision: number;
  sprintTauSec: number;
  dribbleRetention: number;

  // v2.0 All 10 Core Attribute Effective Normalized Values [0..1.25]
  effStrengthNorm: number;
  effSpeedNorm: number;
  effPassingNorm: number;
  effAccelNorm: number;
  effAgilityNorm: number;
  effBallControlNorm: number;
  effFinishingNorm: number;
  effSpatialIqNorm: number;
  effAnticipationNorm: number;
  effBalanceNorm: number;

  // Biomechanics, Locomotion & Fatigue Modifiers
  accelEnvelopeMult: number;
  startupDelayMult: number;
  splitStepPreload: number;
  brakingSpikeMult: number;
  pelvisWhipMult: number;
  crossoverVelRetention: number;
  comStabilityMult: number;
  stumbleRecoveryMult: number;
  staminaDrainMult: number;
  fatigueImmunity: number; // 0 = normal, 1 = no turn-radius penalty <30%, 2 = full posture/turn immunity
  topSpeedSurgeMult: number; // Dynamic conditional surges (knock-on, post-turnover, >70m reactor)

  // Ball Contact, Touch & Dribbling Modifiers
  firstTouchRecoilMult: number;
  dribbleCadenceMult: number;
  tightChopRadiusMult: number;
  trapAndDetonateActive: number; // 0/1

  // Shooting, Passing & Aerodynamics Modifiers
  shotExitVelMult: number;
  shotDispersionMult: number;
  magnusSpinMult: number;
  knuckleWobbleGain: number;
  offBalanceShotPenaltyMult: number;
  backswingWindupMult: number;
  boxComposureMult: number;
  passDisguiseBonus: number;
  passReverseMagnus: number;
  pass4DThreading: number;

  // Shielding, Aerial & Tackling Modifiers
  shieldKeepOutMult: number;
  bargeDrainOpponent: number;
  counterLeverageActive: number;
  aerialJumpImpulseMult: number;
  aerialPoiseMult: number;
  headerPowerMult: number;
  slideReachMult: number;
  slideDragMult: number;
  slideRecoveryMult: number;
  standingPokePriority: number;

  // AI Vision, Anticipation, Gravity & GK Modifiers
  headScanRateMult: number;
  headScanArcMult: number;
  offsidePrecisionM: number;
  blindspotDriftBonus: number;
  looseBallReactionMult: number;
  interceptConeMult: number;
  interceptLungeMult: number;
  aggroGravityMult: number;
  pressResistMode: number; // 0..4 (Metronome Pulse tier)
  gkReflexMult: number;
  gkReachMult: number;
  gkParryWideMult: number;
  gkSideVolleyRangeMult: number;

  // Gifted Skill O(1) Bitmask & Per-Skill Rank Lookup (0=none, 1=Bronze..4=Platinum)
  giftedSkillMask: number;
  readonly giftedSkillRanks: Uint8Array; // length 20, pre-allocated once

  // Live Conditional Trigger Timers (seconds remaining)
  knockOnSurgeTimer: number;
  postTurnoverSurgeTimer: number;
  counterPressTimer: number;
  defenderFreezeTimer: number;
}

/**
 * Zero-GC 22-slot Structure-of-Arrays (SoA) runtime stored in WeakMap<MatchEngineState, PlayerSkillsRuntime>.
 * Slots 0..10 = HOME, 11..21 = AWAY.
 */
export interface PlayerSkillsRuntime {
  readonly capacity: 22;
  // Base 10 Core Attributes [1..99]
  readonly baseSpeed: Uint8Array;
  readonly baseStrength: Uint8Array;
  readonly basePassing: Uint8Array;
  readonly baseAcceleration: Uint8Array;
  readonly baseAgility: Uint8Array;
  readonly baseBallControl: Uint8Array;
  readonly baseFinishing: Uint8Array;
  readonly baseSpatialIq: Uint8Array;
  readonly baseAnticipation: Uint8Array;
  readonly baseBalance: Uint8Array;

  // Normalized 10 Core Attributes [0..1] (including static Gifted Skill scaling)
  readonly normSpeed: Float32Array;
  readonly normStrength: Float32Array;
  readonly normPassing: Float32Array;
  readonly normAcceleration: Float32Array;
  readonly normAgility: Float32Array;
  readonly normBallControl: Float32Array;
  readonly normFinishing: Float32Array;
  readonly normSpatialIq: Float32Array;
  readonly normAnticipation: Float32Array;
  readonly normBalance: Float32Array;

  // Live fatigue/balance-adjusted scalars
  readonly effSpeedRatio: Float32Array;
  readonly effStrengthRatio: Float32Array;
  readonly effPassingRatio: Float32Array;
  readonly effTopSpeedMps: Float32Array;
  readonly effStrengthScalar: Float32Array;
  readonly effPassPrecision: Float32Array;

  // Gifted Skill SoA tables
  readonly giftedSkillMask: Uint32Array; // length 22
  readonly giftedSkillRanks: Uint8Array; // length 22 * 20 (rank 0..4)

  // Live Conditional Trigger Timers per player slot
  readonly knockOnSurgeTimer: Float32Array;
  readonly postTurnoverSurgeTimer: Float32Array;
  readonly counterPressTimer: Float32Array;
  readonly defenderFreezeTimer: Float32Array;

  // Possession tracking for Slingshot Transition & Relentless Engine triggers
  lastPossessionTeam: number; // -1 none, 0 HOME, 1 AWAY

  /** Pre-allocated stride (22 players * 24 reserved future skill slots) for v2.0+ expansion */
  readonly reservedFutureSlots: Uint8Array;
  initialized: boolean;
}
