import type { PlayerLiveSkills, PlayerSkillsProfile } from './skills/types';

export enum TeamSide {
  HOME = 'HOME',
  AWAY = 'AWAY',
}

export enum DifficultyLevel {
  AMATEUR = 'AMATEUR',
  SEMI_PRO = 'SEMI_PRO',
  WORLD_CLASS = 'WORLD_CLASS',
}

export enum PlayerRole {
  GK = 'GK',
  CB = 'CB',
  FB = 'FB',
  CM = 'CM',
  WG = 'WG',
  ST = 'ST',
}

export enum MatchPhase {
  KICKOFF = 'KICKOFF',
  LIVE = 'LIVE',
  GOAL_CELEBRATION = 'GOAL_CELEBRATION',
  HALFTIME = 'HALFTIME',
  FULLTIME = 'FULLTIME',
}

export enum ActionType {
  LOW_PASS = 'LOW_PASS',
  LOB_PASS = 'LOB_PASS',
  THROUGH_BALL = 'THROUGH_BALL',
  SHOOT = 'SHOOT',
  FINESSE_SHOT = 'FINESSE_SHOT',
  HEADER_PASS = 'HEADER_PASS',
  HEADER_SHOT = 'HEADER_SHOT',
}

export enum TurfSurfacePreset {
  DRY_GRASS = 'DRY_GRASS',
  WET_GRASS = 'WET_GRASS',
  ARTIFICIAL = 'ARTIFICIAL',
}

export enum RestartType {
  KICKOFF = 'KICKOFF',
  THROW_IN = 'THROW_IN',
  CORNER = 'CORNER',
  GOAL_KICK = 'GOAL_KICK',
  DFK = 'DFK',
  IDFK = 'IDFK',
  PK = 'PK',
}

export type TouchKind =
  | 'CONTROLLED_PLAY'
  | 'OPPONENT_DELIBERATE_SAVE'
  | 'OPPONENT_DEFLECTION'
  | 'POST_REBOUND';

export type FoulSeverity = 'NONE' | 'FREE_KICK' | 'YELLOW' | 'RED';

export interface RefereeCardRecord {
  tick: number;
  timeSec: number;
  playerId: string;
  playerName: string;
  team: TeamSide;
  card: 'YELLOW' | 'RED';
  reason: string;
}

export interface RefereeToast {
  title: string;
  detail: string;
  kind: 'OFFSIDE' | 'FOUL' | 'YELLOW' | 'RED' | 'PENALTY' | 'ADVANTAGE';
  timer: number;
}

export interface ActiveRestartState {
  type: RestartType;
  team: TeamSide;
  takerId: string;
  spot: Vec3;
  wallPlayerIds: string[];
  timer: number;
}

export enum PlayerAnimAction {
  NONE = 'NONE',
  PASS_LOW = 'PASS_LOW',
  PASS_LOB = 'PASS_LOB',
  SHOOT = 'SHOOT',
  VOLLEY = 'VOLLEY',
  BICYCLE_KICK = 'BICYCLE_KICK',
  HEADER = 'HEADER',
  TRAP = 'TRAP',
  LIGHT_TACKLE = 'LIGHT_TACKLE',
  SLIDE_TACKLE = 'SLIDE_TACKLE',
  GK_SAVE_DIVE = 'GK_SAVE_DIVE',
  GK_HOLD = 'GK_HOLD',
  GK_THROW = 'GK_THROW',
  GK_PUNT = 'GK_PUNT',
}

export enum TacticalIntent {
  POSITIONAL = 'POSITIONAL',
  RUN_THROUGH = 'RUN_THROUGH',
  SUPPORT_POCKET = 'SUPPORT_POCKET',
  OVERLAP_RUN = 'OVERLAP_RUN',
  COVER_ROTATION = 'COVER_ROTATION',
  PRESS_BALL = 'PRESS_BALL',
  TRACK_RUNNER = 'TRACK_RUNNER',
  CUT_PASS_LANE = 'CUT_PASS_LANE',
  MAINTAIN_SHAPE = 'MAINTAIN_SHAPE',
}

export enum OffBallTemperament {
  VOCAL_CAPTAIN = 'VOCAL_CAPTAIN',
  HUNGRY_POACHER = 'HUNGRY_POACHER',
  CREATIVE_MAESTRO = 'CREATIVE_MAESTRO',
  RELENTLESS_ENGINE = 'RELENTLESS_ENGINE',
  COMPOSED_ANCHOR = 'COMPOSED_ANCHOR',
}

export enum OffBallAttitude {
  BALANCED_FOCUS = 'BALANCED_FOCUS',
  COMMANDING = 'COMMANDING',
  DEMANDING = 'DEMANDING',
  PROWLING = 'PROWLING',
  URGENT_COVER = 'URGENT_COVER',
  FRUSTRATED = 'FRUSTRATED',
  ENERGIZED = 'ENERGIZED',
}

export enum BodyGestureType {
  NONE = 0,
  ASK_BALL_TO_FEET = 1,
  POINT_RUN_IN_BEHIND = 2,
  DIRECT_TEAMMATE_SPACE = 3,
  POINT_MAN_HANDOFF = 4,
  PUSH_LINE_UP = 5,
  CALM_HOLD_SHAPE = 6,
  FRUSTRATED_ARMS_OUT = 7,
  CLAP_ENCOURAGE = 8,
}

export enum CameraPreset {
  HYBRID_TOPDOWN = 'HYBRID_TOPDOWN',
  BROADCAST_WIDE = 'BROADCAST_WIDE',
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface ChargeIndicatorState {
  activeAction: ActionType | null;
  /** Last fired action shown during brief release flash */
  lockedAction?: ActionType | null;
  /** Live charging ratio 0..1 while key is held */
  power: number;
  /** Locked power ratio 0..1 shown briefly right after release */
  lockedPower: number;
  flashTimer: number;
}

export interface PlayerState {
  id: string;
  index: number;
  shirtNumber: number;
  name: string;
  role: PlayerRole;
  team: TeamSide;
  /** Base tactical anchor in normalized team coordinates (-1..1 length, -1..1 width) */
  anchorX: number;
  anchorZ: number;
  pos: Vec3;
  vel: Vec3;
  /** Instantaneous horizontal CoM acceleration (m/s^2) for traction circle & centripetal lean */
  accel: Vec3;
  /** Vertical jump velocity for 3D aerial headers */
  jumpVelY: number;
  /** Primary body heading alias (synchronized with pelvisYaw, radians in XZ plane, 0 = +X) */
  facing: number;
  /** Task 4: Decoupled Pelvis Heading (world radians) & angular velocity (rad/s) */
  pelvisYaw: number;
  pelvisYawVel: number;
  /** Task 4: Upper-Torso twist relative to pelvisYaw (clamped ±42° = ±0.733 rad) & angular velocity */
  torsoYaw: number;
  torsoYawVel: number;
  /** Task 4: Head-Scan Gimbal relative to torso (yaw clamped ±65° = ±1.134 rad, pitch rad) */
  headYaw: number;
  headYawVel: number;
  headPitch: number;
  headPitchVel: number;
  /** Periodic autonomous 0.8–1.6s shoulder-check / open-space scan scheduler */
  nextHeadScanTimer: number;
  activeHeadScanTimer: number;
  headScanTargetYaw: number;
  turnRate: number; // smoothed angular velocity
  /** Task 2: Inward centripetal lean angle theta_lean = clamp(atan2(a_lat, g), -0.32, 0.32) rad */
  centripetalLean: number;
  /** Task 2: Automatic Plant-and-Cut Braking state timer (> 0 lowers pelvis 0.06m & brakes at peak traction) */
  brakingCutTimer: number;
  brakingCutDuration: number;
  cutExitAngle: number;
  baseSpeed: number;
  /** Task 1: Archetype physical body properties (massKg 70..88, heightM 1.70..1.94, peakDriveForceN, topSpeedMps) */
  massKg: number;
  heightM: number;
  peakDriveForceN: number;
  topSpeedMps: number;
  /** Physical shoulder-to-shoulder & ball-shielding strength (0.62..0.96) */
  strength: number;
  /** Passing range & crispness rating (0.76..0.98) governing maximum driven/lofted reach */
  passPower: number;
  /** Shot strike velocity rating (0.74..0.98) */
  shotPower: number;
  /** Task 6: Dual-Reservoir Physiological Fatigue (0..1 anaerobicBuffer + 0..1 matchStamina ceiling + Joules work) */
  anaerobicBuffer: number;
  matchStamina: number;
  cumulativeWorkJ: number;
  stamina: number; // 0..100 synchronized effective HUD stamina
  trailingStamina: number; // 0..100 delayed anaerobic burn indicator
  isSprinting: boolean;
  /** True when goalkeeper has caught and is holding the ball in both hands */
  isHoldingBall: boolean;
  gkHoldTimer: number;
  /** 0..1 active ball-covering / shielding intensity when rival defender is close */
  shielding: number;
  /** World-space angle toward nearby rival being shielded off (for arm bar & ball placement) */
  shieldRivalAngle: number;
  /** Which arm is actively extended to shield or push off an opponent (-1 = left, 0 = none, 1 = right) */
  shieldArmSide: -1 | 0 | 1;
  /** Active forearm push-off / fend-off shove timer (> 0 drives physical push-off animation) */
  pushOffTimer: number;
  /** Normalized strength/intensity of active forearm push-off (0..1) */
  pushOffStrength: number;
  /** Physical body lean impulse from shoulder-to-shoulder collisions (local roll/pitch) */
  jostleImpulse: number;
  /** Task 5: Continuous CoM stability balance (0..1) & 2D CoM displacement outside support polygon (m) */
  balance: number;
  comOffsetX: number;
  comOffsetZ: number;
  comVelX: number;
  comVelZ: number;
  /** Active ground sliding tackle timer (> 0 locks player into turf slide trajectory) */
  slideTimer: number;
  slideDirX: number;
  slideDirZ: number;
  /** Brief stumble recovery timer when dispossessed by a heavy tackle */
  stumbleTimer: number;
  /** Tactical AI brain intent & "Ask for Ball" raised-hand gesture timer */
  tacticalIntent: TacticalIntent;
  callForBallTimer: number;
  callArmSide: -1 | 1; // -1 = left arm raised, 1 = right arm raised
  runCooldownTimer: number;
  trackedOpponentId: string | null;
  /** Real-soccer composed ball control, head-scanning ("look around") & plant-foot weight timers */
  scanTimer: number;
  scanPhase: number;
  plantTimer: number;
  trapStyle: 'foot' | 'thigh' | 'chest';
  settledAtTarget: boolean;
  /** Task 3: Continuous Stride-Cycle Oscillator & World-Space Plant-Foot IK Pinning */
  stridePhase: number;
  stanceFoot: 'LEFT' | 'RIGHT' | 'BOTH';
  leftFootInStance: boolean;
  rightFootInStance: boolean;
  leftFootWorldPos: Vec3;
  rightFootWorldPos: Vec3;
  /** Biomechanical animation state & timer */
  animAction: PlayerAnimAction;
  animTimer: number;
  animDuration: number;
  kickTimer: number;
  headerTimer: number;
  trapTimer: number;
  tackleCooldown: number;
  diveTimer: number; // >0 for GK dive animation
  diveDir: number; // -1, 0, or 1
  /** Target 3D ball height (0.15..2.44m) for low grass-skimmer, mid, or top-corner soaring GK dives */
  diveHeight: number;
  /** 0..19 procedural GK save animation variant chosen by shot angle, height, speed & proximity */
  gkSaveVariant: number;
  /** Probabilistic GK beatability flag when shot velocity/placement/proximity beats reaction reach */
  gkDiveBeaten: boolean;
  /** World-space direction of executed header for realistic torso/neck follow-through */
  headerAimAngle: number;
  aiDecisionTimer: number;
  aiTargetPos: Vec3;
  /** Off-ball temperament, live attitude, 24-joint body-language directive & positional rotation state */
  temperament: OffBallTemperament;
  attitudeState: OffBallAttitude;
  attitudeTimer: number;
  gestureType: BodyGestureType;
  gestureTimer: number;
  gestureDuration: number;
  gestureTargetYaw: number;
  gestureHandSide: -1 | 0 | 1;
  zoneId: number;
  assignedCoverZoneId: number;
  doubleMovePhase: 0 | 1 | 2;
  doubleMoveTimer: number;
  rotationSlotRole: 0 | 1 | 2 | 3;
  /** Immutable base Player Skills Core v1.0 profile (integer [1..99]) */
  skills?: PlayerSkillsProfile;
  /** Pre-allocated zero-GC mirror of live fatigue/balance-adjusted skills */
  liveSkills?: PlayerLiveSkills;
}

export interface BallState {
  pos: Vec3;
  vel: Vec3;
  /** Full 3D angular velocity omega in rad/s (sidespin curl, topspin dip, backspin float, gyrospin) */
  spin: Vec3;
  /** True 6-DOF rigid-sphere orientation quaternion integrated incrementally from omega * dt */
  orientation: Quat;
  /** Deterministic path-distance phase for low-spin high-speed knuckleball vortex shedding */
  knucklePhase: number;
  /** Non-null when ball is inside a goal mouth undergoing viscoelastic multi-plane net damping */
  inGoalNet: TeamSide | null;
  /** Elastic squash-and-stretch impulse timer on strike/header/bounce */
  impactDeform: number;
  ownerId: string | null;
  lastTouchTeam: TeamSide;
  lastTouchPlayerId: string | null;
  stealImmunityTimer: number;
  /** Visual tactical pass indicator */
  activePassType: ActionType | null;
  passLineTimer: number;
  passOrigin: Vec3;
  passTarget: Vec3;
  /** Exact 6-DOF ground landing coordinates for lofted balls */
  aerialLandingPos: Vec3 | null;
  /** Exact 6-DOF 3D point where an aerial ball crosses prime jumping-header height (1.45..2.38m) */
  headerInterceptPos: Vec3 | null;
  /** Seconds until ball reaches headerInterceptPos (drives realistic jump takeoff timing) */
  headerInterceptTime: number;
  targetReceiverId: string | null;
}

export interface MatchStats {
  homeScore: number;
  awayScore: number;
  half: 1 | 2;
  /** Elapsed seconds within the current half (0 .. 300 for 5:00 halves) */
  halfClockSeconds: number;
  homePossessionTicks: number;
  awayPossessionTicks: number;
  homeShots: number;
  awayShots: number;
  homePasses: number;
  awayPasses: number;
  homeHeaders: number;
  awayHeaders: number;
  homeTackles: number;
  awayTackles: number;
  lastEventBanner: string | null;
  bannerTimer: number;
}

export interface InputSnapshot {
  moveX: number; // -1..1 (ArrowLeft / ArrowRight)
  moveZ: number; // -1..1 (ArrowUp / ArrowDown)
  sprintHeld: boolean; // W
  // FIFA Dual-Context & Hold-to-Charge Controls:
  // With Ball: hold & release S (Low Pass), A (Lob Pass), E (Through Ball), D (Shoot)
  // Without Ball: press A (Sliding Tackle), press D (Light Standing Tackle)
  lowPassHeld: boolean;
  lowPassJustReleased: boolean;
  lowPassCharge: number; // 0..1

  lobHeld: boolean;
  lobJustPressed: boolean; // immediate off-ball Slide Tackle trigger!
  lobJustReleased: boolean;
  lobCharge: number; // 0..1

  throughHeld: boolean;
  throughJustReleased: boolean;
  throughCharge: number; // 0..1

  shootHeld: boolean;
  shootJustPressed: boolean; // immediate off-ball Light Tackle trigger!
  shootJustReleased: boolean;
  shootCharge: number; // 0..1

  switchJustPressed: boolean; // Q, Tab, or off-ball S manual switch
  finesseHeld?: boolean; // Optional F hold modifier for curled finesse shot
  aiAutoPlay?: boolean; // True when user has not touched any controls for >= 3.0 real seconds
}

export interface SoundEvents {
  kickLight: boolean;
  kickHeavy: boolean;
  kickLob: boolean;
  headerThud: boolean;
  slideTurf: boolean;
  bodyThud: boolean;
  whistleShort: boolean;
  whistleLong: boolean;
  postHit: boolean;
  goalCheer: boolean;
  crowdSwell: boolean;
}

export interface MatchEngineState {
  players: PlayerState[];
  ball: BallState;
  stats: MatchStats;
  phase: MatchPhase;
  phaseTimer: number;
  kickoffTeam: TeamSide;
  controlledPlayerId: string;
  bestPassTargetId: string | null;
  chargeIndicator: ChargeIndicatorState;
  difficulty: DifficultyLevel;
  surface: TurfSurfacePreset;
  tickCount: number;
  cards: RefereeCardRecord[];
  refereeToast: RefereeToast | null;
  activeRestart: ActiveRestartState | null;
  /** 120Hz fixed-timestep accumulator decoupling 6-DOF ball integration from render FPS */
  physicsAccumulator: number;
  hitstopTimer: number;
  cameraTrauma: number;
  goalNetRipple: { side: TeamSide | null; timer: number };
  slideSprayEvent: { x: number; z: number; active: boolean };
  /** Seconds of zero user control input during live play (>= 3.0s hands HOME team over to FC IQ AI) */
  userIdleSeconds: number;
  aiAutoPlayActive: boolean;
  sounds: SoundEvents;
  clockSec?: number;
}

export interface DifficultyConfig {
  label: string;
  subtitle: string;
  aiSpeedMultiplier: number;
  aiReactionInterval: number;
  aiPassAccuracy: number;
  aiShootRange: number;
  aiPressingRadius: number;
  gkReflexSpeed: number;
  gkReach: number;
}

export interface RoadmapMilestone {
  phase: number;
  title: string;
  duration: string;
  status: 'completed' | 'upcoming';
  deliverables: string[];
}

export type BodyHitZone = 'LEGS' | 'TORSO' | 'HEAD';

export interface CollisionFoulCandidate {
  aggressorId: string;
  victimId: string;
  kind: 'BEHIND_BARGE' | 'AERIAL_UNDERCUT' | 'GK_BOX_CHARGE';
  closingSpeed: number;
  behindDot: number;
  distToBall: number;
  tImpact: number;
}

export interface SweptBallPlayerHit {
  hit: boolean;
  u: number;
  playerIndex: number;
  zone: BodyHitZone;
  nx: number;
  ny: number;
  nz: number;
  qx: number;
  qy: number;
  qz: number;
}

export interface SweptExteriorNetHit {
  hit: boolean;
  u: number;
  nx: number;
  ny: number;
  nz: number;
  qx: number;
  qy: number;
  qz: number;
}

export interface SweptTackleOrder {
  hitBall: boolean;
  hitCarrier: boolean;
  uBall: number;
  uCarrier: number;
  ballFirst: boolean;
  minDistBall: number;
  minDistCarrier: number;
}
