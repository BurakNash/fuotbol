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
  HEADER_PASS = 'HEADER_PASS',
  HEADER_SHOT = 'HEADER_SHOT',
}

export enum PlayerAnimAction {
  NONE = 'NONE',
  PASS_LOW = 'PASS_LOW',
  PASS_LOB = 'PASS_LOB',
  SHOOT = 'SHOOT',
  HEADER = 'HEADER',
  TRAP = 'TRAP',
  LIGHT_TACKLE = 'LIGHT_TACKLE',
  SLIDE_TACKLE = 'SLIDE_TACKLE',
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

export interface ChargeIndicatorState {
  activeAction: ActionType | null;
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
  /** Vertical jump velocity for 3D aerial headers */
  jumpVelY: number;
  facing: number; // radians in XZ plane (0 = +X right)
  turnRate: number; // smoothed angular velocity for body banking
  baseSpeed: number;
  /** Realistic athlete body mass in kg (66..92 kg) for momentum & collision physics */
  massKg: number;
  /** Physical shoulder-to-shoulder & ball-shielding strength (0.62..0.96) */
  strength: number;
  /** Passing range & crispness rating (0.76..0.98) governing maximum driven/lofted reach */
  passPower: number;
  /** Shot strike velocity rating (0.74..0.98) */
  shotPower: number;
  stamina: number; // 0..100
  trailingStamina: number; // 0..100 delayed drain indicator
  isSprinting: boolean;
  /** True when goalkeeper has caught and is holding the ball in both hands */
  isHoldingBall: boolean;
  gkHoldTimer: number;
  /** 0..1 active ball-covering / shielding intensity when rival defender is close */
  shielding: number;
  /** World-space angle toward nearby rival being shielded off (for arm bar & ball placement) */
  shieldRivalAngle: number;
  /** Physical body lean impulse from shoulder-to-shoulder collisions (local roll/pitch) */
  jostleImpulse: number;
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
  stridePhase: number;
  /** Biomechanical animation state & timer */
  animAction: PlayerAnimAction;
  animTimer: number;
  animDuration: number;
  kickTimer: number;
  headerTimer: number;
  trapTimer: number;
  tackleCooldown: number;
  diveTimer: number; // >0 for GK dive animation
  diveDir: number; // -1 or 1
  aiDecisionTimer: number;
  aiTargetPos: Vec3;
}

export interface BallState {
  pos: Vec3;
  vel: Vec3;
  spin: Vec3;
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
  /** Computed ground landing coordinates for lofted balls (assists aerial collection & headers) */
  aerialLandingPos: Vec3 | null;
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

  switchJustPressed: boolean; // Q or Tab manual switch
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
  hitstopTimer: number;
  cameraTrauma: number;
  goalNetRipple: { side: TeamSide | null; timer: number };
  slideSprayEvent: { x: number; z: number; active: boolean };
  sounds: SoundEvents;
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
