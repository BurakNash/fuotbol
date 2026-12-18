import type * as THREE from 'three';
import {
  BALL_RADIUS,
  BALL_VISUAL_SCALE,
  FIXED_DT,
  GOAL_DEPTH,
  GOAL_HALF_W,
  GOAL_HEIGHT,
  GOAL_WIDTH,
  GOALPOST_RADIUS,
  HALF_DURATION_SECONDS,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PITCH_LENGTH,
  PITCH_WIDTH,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
} from '../../game/constants';
import type { HudLiveRefs } from '../../components/MatchHUD';
import type { PlayerRole, TeamSide } from '../../game/types';

export const UI10_SCHEMA_VERSION = 11;
export const UI10_PLAYER_SLOTS = 22;
export const UI10_FIXED_DT = FIXED_DT;
export const UI10_MAX_TEXT_WRITE_BYTES = 19500;

export const UI10_PITCH_LENGTH = PITCH_LENGTH;
export const UI10_PITCH_WIDTH = PITCH_WIDTH;
export const UI10_PITCH_HALF_L = PITCH_HALF_L;
export const UI10_PITCH_HALF_W = PITCH_HALF_W;
export const UI10_PENALTY_BOX_DEPTH = PENALTY_BOX_DEPTH;
export const UI10_PENALTY_BOX_WIDTH = PENALTY_BOX_WIDTH;
export const UI10_GOAL_WIDTH = GOAL_WIDTH;
export const UI10_GOAL_HALF_W = GOAL_HALF_W;
export const UI10_GOAL_HEIGHT = GOAL_HEIGHT;
export const UI10_GOAL_DEPTH = GOAL_DEPTH;
export const UI10_GOALPOST_RADIUS = GOALPOST_RADIUS;
export const UI10_BALL_RADIUS = BALL_RADIUS;
export const UI10_BALL_VISUAL_SCALE = BALL_VISUAL_SCALE;
export const UI10_PLAYER_HEIGHT_SCALE = PLAYER_HEIGHT_SCALE;
export const UI10_PLAYER_WIDTH_SCALE = PLAYER_WIDTH_SCALE;
export const UI10_HALF_DURATION_SEC = HALF_DURATION_SECONDS;

export const UI10_SCUFF_RING_CAPACITY = 128;
export const UI10_SCUFF_TEX_SIZE = 512;
export const UI10_PARTICLE_POOL_CAPACITY = 512;
export const UI10_KINETIC_RING_CAPACITY = 64;
export const UI10_KINETIC_CHEVRON_CAPACITY = 48;
export const UI10_KINETIC_RIBBON_CAPACITY = 96;
export const UI10_BALL_RIBBON_SEGMENTS = 28;

export enum Ui10QualityTier {
  SOFTWARE_GL_SAFE = 0,
  BALANCED_60FPS = 1,
  ULTRA_BROADCAST = 2,
}

export type StrikeFootSide = -1 | 1;

export enum DynamicStrikeArchetype {
  NONE = 0,
  INSIDE_CRISP_PASS = 1,
  DRIVEN_INSTEP_LACES = 2,
  WHIP_FINESSE_CURL = 3,
  TRIVELA_OUTSIDE_SLICE = 4,
  LOFTED_BACKSPIN_PING = 5,
  CHIP_DINK_SCOOP = 6,
  SIDE_SCISSOR_VOLLEY = 7,
  ACROBATIC_BICYCLE = 8,
  DIVING_TORPEDO_HEADER = 9,
  HALF_VOLLEY_PUNCH = 10,
  KNUCKLE_LACES_CHECK = 11,
  FIRST_TOUCH_GROUNDED_PASS = 12,
  BACKHEEL_FLICK = 13,
  OPEN_HIP_WRAP = 14,
}

export enum MicroSkillAnimKind {
  NONE = 0,
  STEP_OVER_FEINT = 1,
  BODY_SWERVE_DROP = 2,
  LA_CROQUETA_SHIFT = 3,
  DRAG_BACK_PIVOT = 4,
  ELASTICO_WHIP = 5,
  ROULETTE_MARSEILLE = 6,
  EXPLOSIVE_KNOCK_ON_LEAN = 7,
}

export enum DefensiveJockeyMode {
  NONE = 0,
  CONTAIN_SPLIT_CROUCH = 1,
  BACKPEDAL_HIP_CROSSOVER = 2,
  SHOT_BLOCK_SHIELD = 3,
  RECOVERY_TRACK_SPRINT = 4,
}

export enum CelebrationChoreographyKind {
  NONE = 0,
  KNEE_SLIDE_ARMS_WIDE = 1,
  CORNER_LEAP_FIST_PUMP = 2,
  SIGNATURE_ARMS_CROSSED = 3,
  TEAMMATE_CONGRATS_CLAP = 4,
  DEJECTED_HANDS_ON_KNEES = 5,
  FRUSTRATED_SKYWARD_GAZE = 6,
}

export enum KitPatternArchetype {
  CLASSIC_VERTICAL_STRIPES = 0,
  JACQUARD_CHEVRON_WEAVE = 1,
  DIAGONAL_SASH_ELITE = 2,
  HOOPED_TECH_KNIT = 3,
  HALVED_HERITAGE = 4,
}

export enum BootColorwayPreset {
  SOLAR_GOLD_CARBON = 0,
  ELECTRIC_CYAN_CHROME = 1,
  CRIMSON_VOLT_KNIT = 2,
  OBSIDIAN_PEARL_PRO = 3,
  EMERALD_FLASH_ELITE = 4,
}

export enum ScuffStampKind {
  CLEAT_PIVOT_GOUGE = 0,
  SLIDE_TACKLE_TRENCH = 1,
  BALL_SKID_BURN = 2,
  GK_DIVE_SCRAPE = 3,
}

export enum EnhancedParticleKind {
  DIVOT_SOIL = 0,
  GRASS_BLADE_CLIP = 1,
  WATER_SPRAY = 2,
  RUBBER_CRUMB_4G = 3,
  STRIKE_SHOCK_SPARK = 4,
  POST_CLANG_SPARK = 5,
  BREATH_MIST_VAPOR = 6,
  SWEAT_DROPLET = 7,
  GOAL_CONFETTI_GOLD = 8,
  GOAL_CONFETTI_TEAM = 9,
}

export enum BallSpinVisualRegime {
  CLEAN_GROUND_ROLL = 0,
  MAGNUS_WHIP_CURVE = 1,
  TOPSPIN_DIP_DRIVE = 2,
  BACKSPIN_LOFT_FLOAT = 3,
  KNUCKLE_CHAOS_WOBBLE = 4,
  HAMMER_SONIC_VAPOR = 5,
}

export interface ExtendedAthleteWearUniforms {
  uTime: { value: number };
  uSpeed: { value: number };
  uSweat: { value: number };
  uMud: { value: number };
  uMudSplashSeed: { value: number };
  uMuscleTension: { value: number };
  uRainWetness: { value: number };
}

export interface BilateralStrikeStateSoA {
  strikeFootSign22: Int8Array;
  strikeArchetype22: Uint8Array;
  hipCounterTorqueRad22: Float32Array;
  plantFootWorldXZ44: Float32Array;
  plantAnkleRollRad22: Float32Array;
  followThroughWhip01_22: Float32Array;
  prevAnimActionCode22: Uint8Array;
}

export interface DefensiveAndSkillDynamicsSoA {
  jockeyMode22: Uint8Array;
  jockeyCrouch01_22: Float32Array;
  jockeyShufflePhase22: Float32Array;
  skillAnimKind22: Uint8Array;
  skillAnimTimer22: Float32Array;
  skillAnimDuration22: Float32Array;
  skillAnimDirSign22: Int8Array;
  aerialContestBrace01_22: Float32Array;
}

export interface GoalCelebrationSoA {
  choreoKind22: Uint8Array;
  choreoElapsedSec22: Float32Array;
  scorerSlot: number;
  scoringTeamIdx: number;
  focalWorldXZ2: Float32Array;
  cameraCelebrateBlend01: number;
}

export interface TurfScuffRingSoA {
  kind: Uint8Array;
  worldX: Float32Array;
  worldZ: Float32Array;
  dirX: Float32Array;
  dirZ: Float32Array;
  lengthM: Float32Array;
  widthM: Float32Array;
  intensity01: Float32Array;
  head: number;
  tail: number;
  count: number;
}

export type LedBannerMode =
  | 'LIVE_BRANDING'
  | 'GOAL_EXPLOSION'
  | 'GEGENPRESS_ALERT'
  | 'SET_PIECE_FOCUS'
  | 'INSTANT_REPLAY';

export interface LedPerimeterState {
  mode: LedBannerMode;
  modeTimerSec: number;
  scrollU: number;
  homeScore: number;
  awayScore: number;
  dirtyCanvas: boolean;
}

export interface BallAerodynamicVisualState {
  regime: BallSpinVisualRegime;
  speedMps: number;
  spinMagRadS: number;
  magnusCurvature: number;
  ribbonOpacity01: number;
  ribbonWidthScale: number;
  primaryColorHex: number;
  secondaryColorHex: number;
}

export interface CatenaryGoalNetState {
  leftPostClangAmp: number;
  rightPostClangAmp: number;
  leftNetWaveTimer: number;
  rightNetWaveTimer: number;
  leftImpactLocalXYZ: Float32Array;
  rightImpactLocalXYZ: Float32Array;
}

export interface BroadcastPostFXState {
  vignetteIntensity: number;
  chromaticTrauma: number;
  speedRadialStrength: number;
  exposureBoost: number;
  lumaSharpenStrength: number;
}

export interface GoalBroadcastTelemetry {
  active: boolean;
  displayTimerSec: number;
  scoringTeam: TeamSide;
  scorerName: string;
  scorerShirt: number;
  scorerRole: PlayerRole;
  shotSpeedKmh: number;
  shotDistanceM: number;
  estimatedXg: number;
  clockLabel: string;
}

export interface ExtendedHudLiveRefs extends HudLiveRefs {
  possessionHomeBarEl?: HTMLDivElement | null;
  possessionHomePctEl?: HTMLSpanElement | null;
  ballSpeedKmhEl?: HTMLSpanElement | null;
  ballSpinRpmEl?: HTMLSpanElement | null;
  playerCardWrapEl?: HTMLDivElement | null;
  staminaValueEl?: HTMLSpanElement | null;
  staminaCeilingEl?: HTMLDivElement | null;
  staminaGhostEl?: HTMLDivElement | null;
  staminaBarEl?: HTMLDivElement | null;
  skillSpdBaseEl?: HTMLSpanElement | null;
  skillSpdEffBarEl?: HTMLDivElement | null;
  skillStrBaseEl?: HTMLSpanElement | null;
  skillStrEffBarEl?: HTMLDivElement | null;
  skillPasBaseEl?: HTMLSpanElement | null;
  skillPasEffBarEl?: HTMLDivElement | null;
  keyBadges?: Record<'W' | 'S' | 'A' | 'E' | 'D', HTMLSpanElement | null>;
  keyContextLabels?: Record<'W' | 'S' | 'A' | 'E' | 'D', HTMLSpanElement | null>;
}

export interface Ui10SkillVisualHooks {
  strikeWhipSpeedMult: number;
  hipTorqueAmpMult: number;
  skillFeintCadenceMult: number;
  jockeyShuffleHz: number;
  cleatGougeIntensityMult: number;
  magnusRibbonGlowMult: number;
}

export interface ContactShadowRig {
  coreShadow: THREE.Mesh;
  leftCleatShadow: THREE.Mesh;
  rightCleatShadow: THREE.Mesh;
}

export interface Ui10VisualDynamicsRuntimeSoA {
  schemaVersion: number;
  qualityTier: Ui10QualityTier;
  lastSteppedTick: number;
  lastHalf: 1 | 2;
  prngState: number;
  strikes: BilateralStrikeStateSoA;
  dynamics: DefensiveAndSkillDynamicsSoA;
  celebration: GoalCelebrationSoA;
  scuffRing: TurfScuffRingSoA;
  ledPerimeter: LedPerimeterState;
  ballVisuals: BallAerodynamicVisualState;
  goalNet: CatenaryGoalNetState;
  postFx: BroadcastPostFXState;
  goalTelemetry: GoalBroadcastTelemetry;
}

export interface Ui10TaskSpec {
  readonly id: number;
  readonly phase: 'PHASE_1A_DYNAMICS' | 'PHASE_1B_TEXTURES' | 'PHASE_2A_VFX' | 'PHASE_2B_UI';
  readonly agent: 'DDone' | 'DDtwo' | 'DDthree';
  readonly mdGroup: string;
  readonly submodules: readonly string[];
  readonly exports: readonly string[];
  readonly spec: string;
}
