import { MatchEngineState, PlayerState, TeamSide, TurfSurfacePreset } from './types';

export const VFX_QUEUE_CAPACITY = 32;
export const KINETIC_PITCH_QUEUE_CAPACITY = 64;
export const MAX_BALL_SQUASH_MAG = 0.26;

export enum VfxKind {
  DIVOT = 0,
  WATER = 1,
  CRUMB = 2,
  BURST = 3,
  MIST = 4,
  SPARK = 5,
}

export enum KineticPitchVfxKind {
  SHOCK_RING = 0, // Contracting stability / 180-deg momentum-cancel shock ring
  RESET_RING = 1, // Crisp white micro-hop kinetic-reset / pose-lock contact ring
  PREDATOR_RING = 2, // Coiled predator stance / flow-combo / green offside-sync ring
  CONTEST_ALERT_RING = 3, // Expanding contested loose-ball alert ring
  PIVOT_CHEVRON = 4, // Directional pivot chevron / core intent arc / vector-lock snap
  SKID_DECAL = 5, // Grass-skid decal / cleat-gouge streak / plant-foot turf compression
  AIR_RIBBON = 6, // Curved crossover thrust ribbon / slash-sprint / hammer vapor trail
  TACTICAL_ARC = 7, // Open-hip vision arc / sprint runway / gap-breach / seam / ambush guide
}

export enum KickTechnique {
  STANDARD_PASS = 0,
  SIDEFOOT_PASS = 1,
  INSTEP_DRIVE = 2,
  FINESSE_CURL = 3,
  OUTSIDE_TRIVELA = 4,
  LOFTED_CHIP = 5,
  HALF_VOLLEY = 6,
  FULL_VOLLEY = 7,
  KNUCKLE_LACES = 8,
  FIRST_TOUCH_PASS = 9,
  BACKHEEL_FLICK = 10,
  OPEN_HIP_WRAP = 11,
}

export enum ArmCoverMode {
  NONE = 0,
  SHIELD_HIP_SEAL = 1, // Back-to-goal / touchline low-CoG hip seal + bent feeler arm
  SHOULDER_LEAN_SEAL = 2, // Side-by-side sprint shoulder duel with compact tucked elbow
  FOREARM_FEND_DRIVE = 3, // Brief dynamic forearm fend-off while bursting past a challenger
  DEF_ARM_CHECK = 4, // Defender near-arm hip/shoulder check during close pursuit or jockey
  AERIAL_BOX_OUT = 5, // Aerial challenge elbows-bent space creation and torso brace
  LOOSE_BALL_SCREEN = 6, // Stepping across rival's line to legally screen/seal a loose ball
}

function clampScalar(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

export interface RealismRuntime {
  // Ball impact squash-and-stretch (unit normal + clamped magnitude <= 0.26)
  impactNormal: Float32Array; // [nx, ny, nz]
  impactMag: number;
  ballImpactMag: number;

  // High-Hz (360Hz) sub-frame render interpolation snapshot from previous physics substep
  prevBallPos: Float32Array; // [x, y, z]
  prevBallQuat: Float32Array; // [x, y, z, w]
  prevBallPoseValid: number; // 0 or 1

  // Discrete stride-synced dribble touch state
  dribbleTouchPhase: number;
  dribbleTouchCooldown: number;
  dribblePrevSin: number;
  lastOwnerId: string | null;

  // Localized world-space goal net impact wave
  netImpactPos: Float32Array; // [x, y, z]
  netImpactEnergy: number;

  // 22-player SoA (slots 0..10 HOME, 11..21 AWAY)
  sweat: Float32Array; // [22] in [0, 1]
  mud: Float32Array; // [22] in [0, 1]
  bootTargetXYZ: Float32Array; // [66] world-space contact target (x, y, z) * 22
  bootBlend: Float32Array; // [22] IK contact blend in [0, 1]

  // --- Kinetic Turning, Explosive Burst & Hard-Flow Biomechanics SoA (22 slots) ---
  outerBrakeTimer: Float32Array; // [22] Zero-Radius Outer-Foot Brake timer
  momentumSlamTimer: Float32Array; // [22] 180-Degree Momentum-Cancel single-leg squat timer
  pelvisWhipLeadYaw: Float32Array; // [22] Pelvis-First Whip target orientation
  pelvisWhipTimer: Float32Array; // [22] Pelvis-First Whip lead blend timer
  crossoverTimer: Float32Array; // [22] Crossover Thrust Conversion 45-95 deg cut timer
  crossoverSign: Float32Array; // [22] -1 or +1 cut side
  microHopTimer: Float32Array; // [22] 3-frame double-foot preload hop timer
  splitStepPhase: Float32Array; // [22] Visual-only balls-of-feet ready bounce phase
  wasIdleReady: Uint8Array; // [22] Tracks stationary->sprint edge for split-step spark
  sprintLaunchTimer: Float32Array; // [22] 0..1.2s explosive first-step & piston knee-punch window
  prevStrideToeSign: Int8Array; // [22] Tracks stance-to-swing cleat push-off edges
  cleatPushPulse: Float32Array; // [22] 0..1 discrete cleat-push & violent arm-whip pulse
  knockOnSurgeTimer: Float32Array; // [22] Second-Gear Knock-On Surge (+9% speed & stride reach)
  gapBreachTimer: Float32Array; // [22] Gap-Breach Acceleration Boost & shoulder-dip pose
  gapBreachCooldown: Float32Array; // [22] Cooldown between gap-breach triggers
  cleatAnchorWorldXZ: Float32Array; // [44] World-Locked Cleat Anchoring [x, z] * 22
  cleatAnchorSide: Int8Array; // [22] -1 left planted, +1 right planted, 0 unlocked
  poseLockTimer: Float32Array; // [22] 2-frame Snappy Ease-Out & Pose-Lock Framing hold
  thoracicCoil: Float32Array; // [22] Coiled Thoracic-Pelvic Whip counter-rotation (rad)
  thoracicSnapVel: Float32Array; // [22] Thoracic whip snap angular velocity
  hammerSwingTimer: Float32Array; // [22] Ballistic Hammer-Swing Strike windup/downswing curve
  jostleBraceTimer: Float32Array; // [22] Elastic High-Impact Jostle rigid-core shoulder brace
  predatorCrouch: Float32Array; // [22] 0..1 Coiled Predator Stance low-slung crouch blend
  predatorRingCooldown: Float32Array; // [22] Cooldown for diegetic pitch ring/arc cues
  prevTargetDirXZ: Float32Array; // [44] Previous frame target unit vector [dx, dz] * 22
  knockOnTouchKind: Uint8Array; // [22] 0=none, 1=foot, 2=thigh, 3=chest, 4=head direct on-the-run knock-on
  knockOnTouchTimer: Float32Array; // [22] Active ballistic knock-on flight/roll timer (sec)
  knockOnDesiredDist: Float32Array; // [22] Target knock-on push distance (m)
  sprintDuelContactTimer: Float32Array; // [22] Continuous sprint-contact lock duration (sec)
  sprintDuelRivalSlot: Int8Array; // [22] Rival slot index in sustained sprint contact (-1 if none)
  defArmCheckSide22: Int8Array; // [22] -1 left arm, +1 right arm, 0 none for realistic defender arm-reach check
  defArmCheckIntensity22: Float32Array; // [22] 0..1 smooth arm-extension blend during close defensive pursuit
  armCoverMode22: Uint8Array; // [22] Active situational ArmCoverMode enum value
  armCoverIntensity22: Float32Array; // [22] 0..1 smooth intensity for situational arm-use/covering
  armCoverSide22: Int8Array; // [22] -1 left arm, +1 right arm, 0 bilateral/none
  armCoverTimer22: Float32Array; // [22] Hold timer (s) preventing 1-frame contact flicker
  armCoverRivalAngle22: Float32Array; // [22] World-space yaw (rad) from player toward rival for accurate arm aim
  armCoverRivalDist22: Float32Array; // [22] Center-to-center distance (m) to rival for natural non-clipping reach
  cutEntrySpeed: Float32Array; // [22] Incoming CoM speed latched at sharp cut initiation (Master Spec 4.3)
  dribblePrevMoveDirXZ: Float32Array; // [44] Previous dribble heading [ux, uz] * 22 for non-orbiting cut touches
  pendingKickActive: Uint8Array; // [22] 1 when executing smooth body-turn pivot before off-angle pass/shot
  pendingKickTimer: Float32Array; // [22] Remaining hip/torso turn duration (s) before releasing ball action
  pendingKickAction: Uint8Array; // [22] Encoded ActionType enum index
  pendingKickDirXZ: Float32Array; // [44] Queued kick unit vector [dx, dz] * 22
  pendingKickPower: Float32Array; // [22] Queued kick power [0..1]
  pendingKickReceiverSlot: Int8Array; // [22] Optional target receiver 0..21 (-1 if none)
  turnSignLatch22: Int8Array; // [22] Hysteresis turn-sign latch (-1, 0, +1) preventing +-180 deg pirouette oscillation
  turnLatchTimer22: Float32Array; // [22] Remaining turn-sign commitment window (s)
  arcSignLatch22: Int8Array; // [22] Dedicated defensive steer-arc turn-direction latch (-1, 0, +1)
  arcLatchTimer22: Float32Array; // [22] Remaining defensive steer-arc commitment window (s)
  prevTurnSign22: Int8Array; // [22] Previous tick committed turn direction (-1, 0, +1)
  turnReversalCooldown22: Float32Array; // [22] Anti-chatter reversal damping window (s)
  wasSprinting22: Uint8Array; // [22] Previous tick sprint flag for clean explosive launch edge detection
  sprintLaunchDuration22: Float32Array; // [22] Total duration of current explosive first-step launch (s)
  sprintLaunchStepCount22: Uint8Array; // [22] Count of explosive launch push-off steps completed (0..6)

  // --- Predatory AI & Match Kinetic Edge Trackers ---
  isBallCarrier22: Uint8Array; // [22] 1 when player owns ball, 0 when off-ball for distinct turn authority
  isCatchingBallTurn22: Uint8Array; // [22] 1 when actively turning/chasing off-ball to catch/intercept ball (+50% turn authority, never when kicking)
  catchLungeCooldown22: Float32Array; // [22] Cooldown (s) between extended-leg / large-step jumping ball-catch lunges
  autoSwitchCooldownSec: number;
  restartDoubleTouchGuardSec: number;
  restartDoubleTouchPlayerId: string | null;
  prevOwnerWasNull: number;
  lastPossessionTeam: number; // -1 none, 0 HOME, 1 AWAY
  turnoverSlingshotTimer: Float32Array; // [2] 100ms Turnover Slingshot adrenaline window per team
  ambushActiveSlot: Int8Array; // [2] Active primary presser ambush slot per team (-1 if none)
  predatorLungeSlot: Int8Array; // [2] Active loose-ball predator lunge slot per team (-1 if none)
  hitstopTimer: number; // Micro-hitstop freeze timer on heavy hammer strikes (0..0.032s)
  fovPunch: number; // Subtle camera FOV punch (0..1)
  ballVaporTimer: number; // High-velocity hammer-strike ball vapor ribbon timer

  // --- Curved Ball / Dramatic Strike Temporary Slow-Mo & Trajectory Zoom ---
  curveCinematicTimer: number;
  curveCinematicDuration: number;
  curveCinematicCooldown: number;
  curveCinematicSpinSign: number;
  curveOriginX: number;
  curveOriginZ: number;
  curveTargetX: number;
  curveTargetZ: number;

  // --- Raised-Foot Mid-Air Control/Trap/Cut-Off, Proactive Aerial Prep, Kick Techniques & Touch Sensitivity SoA (22 slots) ---
  raisedFootHeight22: Float32Array; // [22] World Y height of raised-foot cushion / control / cut-off
  raisedFootTimer22: Float32Array; // [22] Remaining duration of raised-foot control pose (s)
  raisedFootSide22: Int8Array; // [22] -1 left foot, +1 right foot, 0 none
  aerialPrepBand22: Uint8Array; // [22] 0=none, 1=raised leg/thigh, 2=chest hyperextension, 3=header bow+jump
  aerialPrepTimer22: Float32Array; // [22] Remaining proactive aerial anticipation window (s)
  aerialPrepHeight22: Float32Array; // [22] Predicted incoming ball contact height (m)
  kickTechnique22: Uint8Array; // [22] Encoded KickTechnique enum index
  touchSensitivityPulse22: Float32Array; // [22] 0..1 micro-sensitive dribble/trap foot-ball touch pulse

  // --- Smooth 8-Stage Locomotion System (0=STANDING..7=MAX_SPRINT, individualized %Vmax, accel-skill damped) ---
  smoothLocomotionStage22: Float32Array; // [22] Continuous smooth stage in [0, 7]
  targetLocomotionStage22: Uint8Array; // [22] Current tactical integer stage in {0..7}

  // Zero-GC 32-slot particle VFX event ring buffer
  vfxKind: Uint8Array;
  vfxX: Float32Array;
  vfxY: Float32Array;
  vfxZ: Float32Array;
  vfxVx: Float32Array;
  vfxVy: Float32Array;
  vfxVz: Float32Array;
  vfxScale: Float32Array;
  vfxHead: number;
  vfxTail: number;
  vfxCount: number;

  // Zero-GC 64-slot diegetic pitch kinetic VFX event ring buffer
  kpKind: Uint8Array;
  kpX: Float32Array;
  kpZ: Float32Array;
  kpEndX: Float32Array;
  kpEndZ: Float32Array;
  kpYaw: Float32Array;
  kpRadius: Float32Array;
  kpDuration: Float32Array;
  kpColorHex: Uint32Array;
  kpHead: number;
  kpTail: number;
  kpCount: number;
}

function createRealismRuntime(): RealismRuntime {
  const impactNormal = new Float32Array(3);
  impactNormal[0] = 0;
  impactNormal[1] = 1;
  impactNormal[2] = 0;

  const ambushActiveSlot = new Int8Array(2);
  ambushActiveSlot.fill(-1);
  const predatorLungeSlot = new Int8Array(2);
  predatorLungeSlot.fill(-1);
  const sprintDuelRivalSlot = new Int8Array(22);
  sprintDuelRivalSlot.fill(-1);
  const pendingKickReceiverSlot = new Int8Array(22);
  pendingKickReceiverSlot.fill(-1);

  const prevBallQuat = new Float32Array(4);
  prevBallQuat[3] = 1;

  return {
    impactNormal,
    impactMag: 0,
    ballImpactMag: 0,
    prevBallPos: new Float32Array(3),
    prevBallQuat,
    prevBallPoseValid: 0,
    dribbleTouchPhase: 0,
    dribbleTouchCooldown: 0,
    dribblePrevSin: 0,
    lastOwnerId: null,
    netImpactPos: new Float32Array(3),
    netImpactEnergy: 0,
    sweat: new Float32Array(22),
    mud: new Float32Array(22),
    bootTargetXYZ: new Float32Array(66),
    bootBlend: new Float32Array(22),

    outerBrakeTimer: new Float32Array(22),
    momentumSlamTimer: new Float32Array(22),
    pelvisWhipLeadYaw: new Float32Array(22),
    pelvisWhipTimer: new Float32Array(22),
    crossoverTimer: new Float32Array(22),
    crossoverSign: new Float32Array(22),
    microHopTimer: new Float32Array(22),
    splitStepPhase: new Float32Array(22),
    wasIdleReady: new Uint8Array(22),
    sprintLaunchTimer: new Float32Array(22),
    prevStrideToeSign: new Int8Array(22),
    cleatPushPulse: new Float32Array(22),
    knockOnSurgeTimer: new Float32Array(22),
    gapBreachTimer: new Float32Array(22),
    gapBreachCooldown: new Float32Array(22),
    cleatAnchorWorldXZ: new Float32Array(44),
    cleatAnchorSide: new Int8Array(22),
    poseLockTimer: new Float32Array(22),
    thoracicCoil: new Float32Array(22),
    thoracicSnapVel: new Float32Array(22),
    hammerSwingTimer: new Float32Array(22),
    jostleBraceTimer: new Float32Array(22),
    predatorCrouch: new Float32Array(22),
    predatorRingCooldown: new Float32Array(22),
    prevTargetDirXZ: new Float32Array(44),
    knockOnTouchKind: new Uint8Array(22),
    knockOnTouchTimer: new Float32Array(22),
    knockOnDesiredDist: new Float32Array(22),
    sprintDuelContactTimer: new Float32Array(22),
    sprintDuelRivalSlot,
    defArmCheckSide22: new Int8Array(22),
    defArmCheckIntensity22: new Float32Array(22),
    armCoverMode22: new Uint8Array(22),
    armCoverIntensity22: new Float32Array(22),
    armCoverSide22: new Int8Array(22),
    armCoverTimer22: new Float32Array(22),
    armCoverRivalAngle22: new Float32Array(22),
    armCoverRivalDist22: new Float32Array(22).fill(1.15),
    cutEntrySpeed: new Float32Array(22),
    dribblePrevMoveDirXZ: new Float32Array(44),
    pendingKickActive: new Uint8Array(22),
    pendingKickTimer: new Float32Array(22),
    pendingKickAction: new Uint8Array(22),
    pendingKickDirXZ: new Float32Array(44),
    pendingKickPower: new Float32Array(22),
    pendingKickReceiverSlot,
    turnSignLatch22: new Int8Array(22),
    turnLatchTimer22: new Float32Array(22),
    arcSignLatch22: new Int8Array(22),
    arcLatchTimer22: new Float32Array(22),
    prevTurnSign22: new Int8Array(22),
    turnReversalCooldown22: new Float32Array(22),
    wasSprinting22: new Uint8Array(22),
    sprintLaunchDuration22: new Float32Array(22),
    sprintLaunchStepCount22: new Uint8Array(22),

    isBallCarrier22: new Uint8Array(22),
    isCatchingBallTurn22: new Uint8Array(22),
    catchLungeCooldown22: new Float32Array(22),
    autoSwitchCooldownSec: 0,
    restartDoubleTouchGuardSec: 0,
    restartDoubleTouchPlayerId: null,
    prevOwnerWasNull: 1,
    lastPossessionTeam: -1,
    turnoverSlingshotTimer: new Float32Array(2),
    ambushActiveSlot,
    predatorLungeSlot,
    hitstopTimer: 0,
    fovPunch: 0,
    ballVaporTimer: 0,
    curveCinematicTimer: 0,
    curveCinematicDuration: 0,
    curveCinematicCooldown: 0,
    curveCinematicSpinSign: 0,
    curveOriginX: 0,
    curveOriginZ: 0,
    curveTargetX: 0,
    curveTargetZ: 0,
    raisedFootHeight22: new Float32Array(22),
    raisedFootTimer22: new Float32Array(22),
    raisedFootSide22: new Int8Array(22),
    aerialPrepBand22: new Uint8Array(22),
    aerialPrepTimer22: new Float32Array(22),
    aerialPrepHeight22: new Float32Array(22),
    kickTechnique22: new Uint8Array(22),
    touchSensitivityPulse22: new Float32Array(22),
    smoothLocomotionStage22: new Float32Array(22),
    targetLocomotionStage22: new Uint8Array(22),

    vfxKind: new Uint8Array(VFX_QUEUE_CAPACITY),
    vfxX: new Float32Array(VFX_QUEUE_CAPACITY),
    vfxY: new Float32Array(VFX_QUEUE_CAPACITY),
    vfxZ: new Float32Array(VFX_QUEUE_CAPACITY),
    vfxVx: new Float32Array(VFX_QUEUE_CAPACITY),
    vfxVy: new Float32Array(VFX_QUEUE_CAPACITY),
    vfxVz: new Float32Array(VFX_QUEUE_CAPACITY),
    vfxScale: new Float32Array(VFX_QUEUE_CAPACITY),
    vfxHead: 0,
    vfxTail: 0,
    vfxCount: 0,

    kpKind: new Uint8Array(KINETIC_PITCH_QUEUE_CAPACITY),
    kpX: new Float32Array(KINETIC_PITCH_QUEUE_CAPACITY),
    kpZ: new Float32Array(KINETIC_PITCH_QUEUE_CAPACITY),
    kpEndX: new Float32Array(KINETIC_PITCH_QUEUE_CAPACITY),
    kpEndZ: new Float32Array(KINETIC_PITCH_QUEUE_CAPACITY),
    kpYaw: new Float32Array(KINETIC_PITCH_QUEUE_CAPACITY),
    kpRadius: new Float32Array(KINETIC_PITCH_QUEUE_CAPACITY),
    kpDuration: new Float32Array(KINETIC_PITCH_QUEUE_CAPACITY),
    kpColorHex: new Uint32Array(KINETIC_PITCH_QUEUE_CAPACITY),
    kpHead: 0,
    kpTail: 0,
    kpCount: 0,
  };
}

const _runtimeMap = new WeakMap<MatchEngineState, RealismRuntime>();
const _playerRuntimeMap = new WeakMap<PlayerState, RealismRuntime>();
const _playerSurfaceMap = new WeakMap<PlayerState, TurfSurfacePreset>();

/** Read-only neutral fallback for replay scrub */
const _neutralReplayRuntime: RealismRuntime = createRealismRuntime();

export function getPlayerSlot(p: PlayerState): number {
  const raw = (p.team === TeamSide.HOME ? 0 : 11) + p.index;
  return raw < 0 ? 0 : raw > 21 ? 21 : raw;
}

let _mruState: MatchEngineState | null = null;
let _mruRt: RealismRuntime | null = null;
let _mruSurface: TurfSurfacePreset = TurfSurfacePreset.DRY_GRASS;
let _mruFirstPlayer: PlayerState | null = null;
let _mruState2: MatchEngineState | null = null;
let _mruRt2: RealismRuntime | null = null;
let _mruSurface2: TurfSurfacePreset = TurfSurfacePreset.DRY_GRASS;
let _mruFirstPlayer2: PlayerState | null = null;
const _boundFirstPlayerMap = new WeakMap<RealismRuntime, PlayerState>();
const _boundSurfaceMap = new WeakMap<RealismRuntime, TurfSurfacePreset>();

function promoteRealismMru(
  state: MatchEngineState,
  rt: RealismRuntime,
  firstPlayer: PlayerState | null
): void {
  if (_mruState !== state) {
    _mruState2 = _mruState;
    _mruRt2 = _mruRt;
    _mruSurface2 = _mruSurface;
    _mruFirstPlayer2 = _mruFirstPlayer;
  }
  _mruState = state;
  _mruRt = rt;
  _mruSurface = state.surface;
  _mruFirstPlayer = firstPlayer;
}

export function bindStatePlayersToRealismRuntime(
  state: MatchEngineState,
  rt: RealismRuntime
): void {
  const firstPlayer = state.players.length > 0 ? state.players[0] : null;
  if (
    (state === _mruState && _mruRt === rt && _mruSurface === state.surface && _mruFirstPlayer === firstPlayer) ||
    (state === _mruState2 && _mruRt2 === rt && _mruSurface2 === state.surface && _mruFirstPlayer2 === firstPlayer)
  ) {
    promoteRealismMru(state, rt, firstPlayer);
    return;
  }
  if (_boundSurfaceMap.get(rt) === state.surface && _boundFirstPlayerMap.get(rt) === firstPlayer) {
    promoteRealismMru(state, rt, firstPlayer);
    return;
  }
  for (let i = 0; i < state.players.length; i++) {
    _playerRuntimeMap.set(state.players[i], rt);
    _playerSurfaceMap.set(state.players[i], state.surface);
  }
  if (firstPlayer !== null) {
    _boundFirstPlayerMap.set(rt, firstPlayer);
  }
  _boundSurfaceMap.set(rt, state.surface);
  promoteRealismMru(state, rt, firstPlayer);
}

export function getOrCreateRealismRuntime(state: MatchEngineState): RealismRuntime {
  const firstPlayer = state.players.length > 0 ? state.players[0] : null;
  if (
    state === _mruState &&
    _mruRt !== null &&
    state.surface === _mruSurface &&
    firstPlayer === _mruFirstPlayer
  ) {
    return _mruRt;
  }
  if (
    state === _mruState2 &&
    _mruRt2 !== null &&
    state.surface === _mruSurface2 &&
    firstPlayer === _mruFirstPlayer2
  ) {
    const rtHit = _mruRt2;
    promoteRealismMru(state, rtHit, firstPlayer);
    return rtHit;
  }
  let rt = _runtimeMap.get(state);
  if (!rt) {
    rt = createRealismRuntime();
    _runtimeMap.set(state, rt);
    bindStatePlayersToRealismRuntime(state, rt);
    return rt;
  }
  bindStatePlayersToRealismRuntime(state, rt);
  return rt;
}

export function getOrCreatePlayerRealismRuntime(p: PlayerState): RealismRuntime {
  const slot = (p.team === TeamSide.HOME ? 0 : 11) + p.index;
  if (_mruState !== null && _mruRt !== null) {
    if (slot >= 0 && slot < _mruState.players.length && _mruState.players[slot] === p) {
      return _mruRt;
    }
  }
  if (_mruState2 !== null && _mruRt2 !== null) {
    if (slot >= 0 && slot < _mruState2.players.length && _mruState2.players[slot] === p) {
      return _mruRt2;
    }
  }
  let rt = _playerRuntimeMap.get(p);
  if (!rt) {
    rt = createRealismRuntime();
    _playerRuntimeMap.set(p, rt);
  }
  return rt;
}

export function getPlayerSurfacePreset(p: PlayerState): TurfSurfacePreset {
  const slot = (p.team === TeamSide.HOME ? 0 : 11) + p.index;
  if (_mruState !== null) {
    if (slot >= 0 && slot < _mruState.players.length && _mruState.players[slot] === p) {
      return _mruSurface;
    }
  }
  if (_mruState2 !== null) {
    if (slot >= 0 && slot < _mruState2.players.length && _mruState2.players[slot] === p) {
      return _mruSurface2;
    }
  }
  return _playerSurfaceMap.get(p) ?? TurfSurfacePreset.DRY_GRASS;
}

export function getReadOnlyRealismRuntime(
  state: MatchEngineState,
  isReplayMode: boolean
): RealismRuntime {
  if (isReplayMode) {
    return _neutralReplayRuntime;
  }
  return _runtimeMap.get(state) ?? _neutralReplayRuntime;
}

export function resetRealismRuntime(state: MatchEngineState): void {
  const rt = getOrCreateRealismRuntime(state);
  rt.impactNormal[0] = 0;
  rt.impactNormal[1] = 1;
  rt.impactNormal[2] = 0;
  rt.impactMag = 0;
  rt.ballImpactMag = 0;
  rt.prevBallPos.fill(0);
  rt.prevBallQuat[0] = 0;
  rt.prevBallQuat[1] = 0;
  rt.prevBallQuat[2] = 0;
  rt.prevBallQuat[3] = 1;
  rt.prevBallPoseValid = 0;
  rt.dribbleTouchPhase = 0;
  rt.dribbleTouchCooldown = 0;
  rt.dribblePrevSin = 0;
  rt.lastOwnerId = null;
  rt.netImpactPos.fill(0);
  rt.netImpactEnergy = 0;
  rt.sweat.fill(0);
  rt.mud.fill(0);
  rt.bootTargetXYZ.fill(0);
  rt.bootBlend.fill(0);

  rt.outerBrakeTimer.fill(0);
  rt.momentumSlamTimer.fill(0);
  rt.pelvisWhipLeadYaw.fill(0);
  rt.pelvisWhipTimer.fill(0);
  rt.crossoverTimer.fill(0);
  rt.crossoverSign.fill(0);
  rt.microHopTimer.fill(0);
  rt.splitStepPhase.fill(0);
  rt.wasIdleReady.fill(0);
  rt.sprintLaunchTimer.fill(0);
  rt.prevStrideToeSign.fill(0);
  rt.cleatPushPulse.fill(0);
  rt.knockOnSurgeTimer.fill(0);
  rt.gapBreachTimer.fill(0);
  rt.gapBreachCooldown.fill(0);
  rt.cleatAnchorWorldXZ.fill(0);
  rt.cleatAnchorSide.fill(0);
  rt.poseLockTimer.fill(0);
  rt.thoracicCoil.fill(0);
  rt.thoracicSnapVel.fill(0);
  rt.hammerSwingTimer.fill(0);
  rt.jostleBraceTimer.fill(0);
  rt.predatorCrouch.fill(0);
  rt.predatorRingCooldown.fill(0);
  rt.prevTargetDirXZ.fill(0);
  rt.defArmCheckSide22.fill(0);
  rt.defArmCheckIntensity22.fill(0);
  rt.armCoverMode22.fill(0);
  rt.armCoverIntensity22.fill(0);
  rt.armCoverSide22.fill(0);
  rt.armCoverTimer22.fill(0);
  rt.armCoverRivalAngle22.fill(0);
  rt.armCoverRivalDist22.fill(1.15);
  rt.cutEntrySpeed.fill(0);
  rt.dribblePrevMoveDirXZ.fill(0);
  rt.pendingKickActive.fill(0);
  rt.pendingKickTimer.fill(0);
  rt.pendingKickAction.fill(0);
  rt.pendingKickDirXZ.fill(0);
  rt.pendingKickPower.fill(0);
  rt.pendingKickReceiverSlot.fill(-1);
  rt.turnSignLatch22.fill(0);
  rt.turnLatchTimer22.fill(0);
  rt.arcSignLatch22.fill(0);
  rt.arcLatchTimer22.fill(0);
  rt.prevTurnSign22.fill(0);
  rt.turnReversalCooldown22.fill(0);
  rt.wasSprinting22.fill(0);
  rt.sprintLaunchDuration22.fill(0);
  rt.sprintLaunchStepCount22.fill(0);

  rt.isBallCarrier22.fill(0);
  rt.isCatchingBallTurn22.fill(0);
  rt.catchLungeCooldown22.fill(0);
  rt.autoSwitchCooldownSec = 0;
  rt.restartDoubleTouchGuardSec = 0;
  rt.restartDoubleTouchPlayerId = null;
  rt.prevOwnerWasNull = 1;
  rt.lastPossessionTeam = -1;
  rt.turnoverSlingshotTimer.fill(0);
  rt.curveCinematicTimer = 0;
  rt.curveCinematicDuration = 0;
  rt.curveCinematicCooldown = 0;
  rt.curveCinematicSpinSign = 0;
  rt.curveOriginX = 0;
  rt.curveOriginZ = 0;
  rt.curveTargetX = 0;
  rt.curveTargetZ = 0;
  rt.raisedFootHeight22.fill(0);
  rt.raisedFootTimer22.fill(0);
  rt.raisedFootSide22.fill(0);
  rt.aerialPrepBand22.fill(0);
  rt.aerialPrepTimer22.fill(0);
  rt.aerialPrepHeight22.fill(0);
  rt.kickTechnique22.fill(0);
  rt.touchSensitivityPulse22.fill(0);
  rt.smoothLocomotionStage22.fill(0);
  rt.targetLocomotionStage22.fill(0);
  rt.ambushActiveSlot.fill(-1);
  rt.predatorLungeSlot.fill(-1);
  rt.hitstopTimer = 0;
  rt.fovPunch = 0;
  rt.ballVaporTimer = 0;

  rt.vfxHead = 0;
  rt.vfxTail = 0;
  rt.vfxCount = 0;
  rt.kpHead = 0;
  rt.kpTail = 0;
  rt.kpCount = 0;
}

export function resetDribbleTouchState(state: MatchEngineState): void {
  const rt = getOrCreateRealismRuntime(state);
  rt.dribbleTouchCooldown = 0;
  rt.dribbleTouchPhase = 0;
  rt.dribblePrevSin = 0;
  rt.lastOwnerId = null;
  rt.impactMag = 0;
  rt.ballImpactMag = 0;
}

export function recordBallImpactNormal(
  rt: RealismRuntime,
  nx: number,
  ny: number,
  nz: number,
  mag: number
): void {
  const len = Math.hypot(nx, ny, nz);
  if (!Number.isFinite(len) || len < 1e-5) {
    rt.impactNormal[0] = 0;
    rt.impactNormal[1] = 1;
    rt.impactNormal[2] = 0;
  } else {
    const inv = 1.0 / len;
    rt.impactNormal[0] = nx * inv;
    rt.impactNormal[1] = ny * inv;
    rt.impactNormal[2] = nz * inv;
  }
  const clampedMag = Number.isFinite(mag) ? clampScalar(mag, 0, MAX_BALL_SQUASH_MAG) : 0;
  if (clampedMag > rt.impactMag) {
    rt.impactMag = clampedMag;
  }
  rt.ballImpactMag = rt.impactMag;
}

export function recordNetImpactZeroGC(
  rt: RealismRuntime,
  x: number,
  y: number,
  z: number,
  energy: number
): void {
  rt.netImpactPos[0] = x;
  rt.netImpactPos[1] = y;
  rt.netImpactPos[2] = z;
  const clamped = Number.isFinite(energy) ? clampScalar(energy, 0, 1.0) : 0;
  if (clamped > rt.netImpactEnergy) {
    rt.netImpactEnergy = clamped;
  }
}

export function setArmCoverIntentZeroGC(
  rt: RealismRuntime,
  slot: number,
  mode: ArmCoverMode,
  side: -1 | 0 | 1,
  intensity: number,
  holdSec = 0.16,
  rivalWorldAngle = NaN,
  rivalDist = NaN
): void {
  if (slot < 0 || slot >= 22) return;
  const clampedInt = clampScalar(intensity, 0, 1);
  if (mode === ArmCoverMode.NONE || clampedInt <= 0.02) return;
  const curMode = rt.armCoverMode22[slot] as ArmCoverMode;
  const curInt = rt.armCoverIntensity22[slot];
  // Prioritize higher-intensity or acute duel modes cleanly without 1-frame thrashing
  if (curMode === ArmCoverMode.NONE || curMode === mode || clampedInt >= curInt * 0.85 || rt.armCoverTimer22[slot] <= 0.03) {
    rt.armCoverMode22[slot] = mode;
    rt.armCoverSide22[slot] = side;
    rt.armCoverIntensity22[slot] = Math.max(curMode === mode ? curInt : 0, clampedInt);
    rt.armCoverTimer22[slot] = Math.max(rt.armCoverTimer22[slot], clampScalar(holdSec, 0.05, 0.42));
    if (Number.isFinite(rivalWorldAngle)) {
      rt.armCoverRivalAngle22[slot] = rivalWorldAngle;
    }
    if (Number.isFinite(rivalDist)) {
      rt.armCoverRivalDist22[slot] = clampScalar(rivalDist, 0.55, 2.40);
    }
  }
}

export function setBootContactTargetZeroGC(
  rt: RealismRuntime,
  p: PlayerState,
  x: number,
  y: number,
  z: number,
  blend: number
): void {
  const slot = getPlayerSlot(p);
  const base = slot * 3;
  rt.bootTargetXYZ[base] = x;
  rt.bootTargetXYZ[base + 1] = y;
  rt.bootTargetXYZ[base + 2] = z;
  rt.bootBlend[slot] = clampScalar(blend, 0, 1);
}

export function pushVfxEventZeroGC(
  rt: RealismRuntime,
  kind: VfxKind,
  x: number,
  y: number,
  z: number,
  vx: number,
  vy: number,
  vz: number,
  scale: number
): void {
  const idx = rt.vfxTail;
  rt.vfxKind[idx] = kind;
  rt.vfxX[idx] = x;
  rt.vfxY[idx] = y;
  rt.vfxZ[idx] = z;
  rt.vfxVx[idx] = vx;
  rt.vfxVy[idx] = vy;
  rt.vfxVz[idx] = vz;
  rt.vfxScale[idx] = scale;
  rt.vfxTail = (idx + 1) % VFX_QUEUE_CAPACITY;
  if (rt.vfxCount < VFX_QUEUE_CAPACITY) {
    rt.vfxCount++;
  } else {
    rt.vfxHead = (rt.vfxHead + 1) % VFX_QUEUE_CAPACITY;
  }
}

export function pushKineticPitchEventZeroGC(
  rt: RealismRuntime,
  kind: KineticPitchVfxKind,
  x: number,
  z: number,
  yaw: number,
  radius: number,
  duration: number,
  colorHex: number,
  endX = x,
  endZ = z
): void {
  const idx = rt.kpTail;
  rt.kpKind[idx] = kind;
  rt.kpX[idx] = x;
  rt.kpZ[idx] = z;
  rt.kpEndX[idx] = endX;
  rt.kpEndZ[idx] = endZ;
  rt.kpYaw[idx] = yaw;
  rt.kpRadius[idx] = radius;
  rt.kpDuration[idx] = duration;
  rt.kpColorHex[idx] = colorHex >>> 0;
  rt.kpTail = (idx + 1) % KINETIC_PITCH_QUEUE_CAPACITY;
  if (rt.kpCount < KINETIC_PITCH_QUEUE_CAPACITY) {
    rt.kpCount++;
  } else {
    rt.kpHead = (rt.kpHead + 1) % KINETIC_PITCH_QUEUE_CAPACITY;
  }
}

export function surfaceTurfVfxKind(surface: TurfSurfacePreset): VfxKind {
  if (surface === TurfSurfacePreset.WET_GRASS) return VfxKind.WATER;
  if (surface === TurfSurfacePreset.ARTIFICIAL) return VfxKind.CRUMB;
  return VfxKind.DIVOT;
}

export function stepPlayerWearAndSweatZeroGC(
  state: MatchEngineState,
  rt: RealismRuntime,
  dt: number
): void {
  bindStatePlayersToRealismRuntime(state, rt);

  if (rt.impactMag > 0) {
    rt.impactMag = Math.max(0, rt.impactMag - 1.85 * dt);
  }
  rt.ballImpactMag = rt.impactMag;
  if (rt.netImpactEnergy > 0) {
    rt.netImpactEnergy = Math.max(0, rt.netImpactEnergy - 0.92 * dt);
  }
  rt.hitstopTimer = 0;
  if (rt.curveCinematicCooldown > 0) {
    rt.curveCinematicCooldown = Math.max(0, rt.curveCinematicCooldown - dt);
  }
  if (rt.fovPunch > 0) {
    rt.fovPunch = Math.max(0, rt.fovPunch - 2.6 * dt);
  }
  rt.ballVaporTimer = 0;
  if (rt.turnoverSlingshotTimer[0] > 0) {
    rt.turnoverSlingshotTimer[0] = Math.max(0, rt.turnoverSlingshotTimer[0] - dt);
  }
  if (rt.turnoverSlingshotTimer[1] > 0) {
    rt.turnoverSlingshotTimer[1] = Math.max(0, rt.turnoverSlingshotTimer[1] - dt);
  }

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    const slot = getPlayerSlot(p);

    const spd = Math.hypot(p.vel.x, p.vel.z);
    const workRate = (spd > 2.2 ? 0.0065 : 0.0012) * (p.isSprinting ? 2.1 : 1.0);
    const fatigueBoost = (1.0 - clampScalar(p.stamina / 100, 0, 1)) * 0.005;
    rt.sweat[slot] = clampScalar(rt.sweat[slot] + (workRate + fatigueBoost) * dt, 0, 1);
    // Keep player kits clean & bright without mud darkening
    rt.mud[slot] = 0;

    if (rt.bootBlend[slot] > 0) {
      rt.bootBlend[slot] = Math.max(0, rt.bootBlend[slot] - 4.2 * dt);
    }
    if (rt.outerBrakeTimer[slot] > 0) {
      rt.outerBrakeTimer[slot] = Math.max(0, rt.outerBrakeTimer[slot] - dt);
    }
    if (rt.momentumSlamTimer[slot] > 0) {
      rt.momentumSlamTimer[slot] = Math.max(0, rt.momentumSlamTimer[slot] - dt);
    }
    if (rt.pelvisWhipTimer[slot] > 0) {
      rt.pelvisWhipTimer[slot] = Math.max(0, rt.pelvisWhipTimer[slot] - dt);
    }
    if (rt.crossoverTimer[slot] > 0) {
      rt.crossoverTimer[slot] = Math.max(0, rt.crossoverTimer[slot] - dt);
    }
    if (rt.microHopTimer[slot] > 0) {
      rt.microHopTimer[slot] = Math.max(0, rt.microHopTimer[slot] - dt);
    }
    if (rt.sprintLaunchTimer[slot] > 0) {
      rt.sprintLaunchTimer[slot] = Math.max(0, rt.sprintLaunchTimer[slot] - dt);
    }
    if (rt.cleatPushPulse[slot] > 0) {
      rt.cleatPushPulse[slot] = Math.max(0, rt.cleatPushPulse[slot] - 7.5 * dt);
    }
    if (rt.knockOnSurgeTimer[slot] > 0) {
      rt.knockOnSurgeTimer[slot] = Math.max(0, rt.knockOnSurgeTimer[slot] - dt);
    }
    if (rt.gapBreachTimer[slot] > 0) {
      rt.gapBreachTimer[slot] = Math.max(0, rt.gapBreachTimer[slot] - dt);
    }
    if (rt.gapBreachCooldown[slot] > 0) {
      rt.gapBreachCooldown[slot] = Math.max(0, rt.gapBreachCooldown[slot] - dt);
    }
    if (rt.poseLockTimer[slot] > 0) {
      rt.poseLockTimer[slot] = Math.max(0, rt.poseLockTimer[slot] - dt);
    }
    if (rt.hammerSwingTimer[slot] > 0) {
      rt.hammerSwingTimer[slot] = Math.max(0, rt.hammerSwingTimer[slot] - dt);
    }
    if (rt.jostleBraceTimer[slot] > 0) {
      rt.jostleBraceTimer[slot] = Math.max(0, rt.jostleBraceTimer[slot] - dt);
    }
    if (rt.predatorRingCooldown[slot] > 0) {
      rt.predatorRingCooldown[slot] = Math.max(0, rt.predatorRingCooldown[slot] - dt);
    }
    if (rt.defArmCheckIntensity22[slot] > 0) {
      rt.defArmCheckIntensity22[slot] = Math.max(0, rt.defArmCheckIntensity22[slot] - 4.8 * dt);
      if (rt.defArmCheckIntensity22[slot] <= 0.01) {
        rt.defArmCheckIntensity22[slot] = 0;
        rt.defArmCheckSide22[slot] = 0;
      }
    }
    if (rt.armCoverTimer22[slot] > 0) {
      rt.armCoverTimer22[slot] = Math.max(0, rt.armCoverTimer22[slot] - dt);
    } else if (rt.armCoverIntensity22[slot] > 0) {
      rt.armCoverIntensity22[slot] = Math.max(0, rt.armCoverIntensity22[slot] - 5.2 * dt);
      if (rt.armCoverIntensity22[slot] <= 0.015) {
        rt.armCoverIntensity22[slot] = 0;
        rt.armCoverMode22[slot] = ArmCoverMode.NONE;
        rt.armCoverSide22[slot] = 0;
      }
    }
    if (rt.turnLatchTimer22[slot] > 0) {
      rt.turnLatchTimer22[slot] = Math.max(0, rt.turnLatchTimer22[slot] - dt);
      if (rt.turnLatchTimer22[slot] <= 0) {
        rt.turnSignLatch22[slot] = 0;
      }
    }
    if (rt.arcLatchTimer22[slot] > 0) {
      rt.arcLatchTimer22[slot] = Math.max(0, rt.arcLatchTimer22[slot] - dt);
      if (rt.arcLatchTimer22[slot] <= 0) {
        rt.arcSignLatch22[slot] = 0;
      }
    }
    if (rt.turnReversalCooldown22[slot] > 0) {
      rt.turnReversalCooldown22[slot] = Math.max(0, rt.turnReversalCooldown22[slot] - dt);
    }
    if (rt.raisedFootTimer22[slot] > 0) {
      rt.raisedFootTimer22[slot] = Math.max(0, rt.raisedFootTimer22[slot] - dt);
      if (rt.raisedFootTimer22[slot] <= 0) {
        rt.raisedFootHeight22[slot] = 0;
        rt.raisedFootSide22[slot] = 0;
      }
    }
    if (rt.aerialPrepTimer22[slot] > 0) {
      rt.aerialPrepTimer22[slot] = Math.max(0, rt.aerialPrepTimer22[slot] - dt);
      if (rt.aerialPrepTimer22[slot] <= 0) {
        rt.aerialPrepBand22[slot] = 0;
        rt.aerialPrepHeight22[slot] = 0;
      }
    }
    if (rt.touchSensitivityPulse22[slot] > 0) {
      rt.touchSensitivityPulse22[slot] = Math.max(0, rt.touchSensitivityPulse22[slot] - 4.6 * dt);
    }
    if (p.kickTimer <= 0 && rt.kickTechnique22[slot] !== 0) {
      rt.kickTechnique22[slot] = 0;
    }
    if (rt.catchLungeCooldown22[slot] > 0) {
      rt.catchLungeCooldown22[slot] = Math.max(0, rt.catchLungeCooldown22[slot] - dt);
    }

    // Spring-damper snap release for Coiled Thoracic-Pelvic Whip
    const coil = rt.thoracicCoil[slot];
    const snapVel = rt.thoracicSnapVel[slot];
    if (Math.abs(coil) > 1e-4 || Math.abs(snapVel) > 1e-4) {
      const springAcc = -420.0 * coil - 34.0 * snapVel;
      const nextVel = snapVel + springAcc * dt;
      rt.thoracicSnapVel[slot] = nextVel;
      rt.thoracicCoil[slot] = clampScalar(coil + nextVel * dt, -0.62, 0.62);
    } else {
      rt.thoracicCoil[slot] = 0;
      rt.thoracicSnapVel[slot] = 0;
    }

    // Visual-only Pre-Loaded Split-Step idle balls-of-feet bounce phase & Coiled Predator Stance
    const isStationaryReady =
      spd < 0.55 &&
      p.diveTimer <= 0 &&
      p.slideTimer <= 0 &&
      p.kickTimer <= 0 &&
      p.pos.y <= 0.04;
    if (isStationaryReady) {
      rt.splitStepPhase[slot] = (rt.splitStepPhase[slot] + dt * 11.5) % (Math.PI * 2);
      rt.wasIdleReady[slot] = 1;
    } else if (spd > 1.8) {
      rt.wasIdleReady[slot] = 0;
    }

    const dBall = Math.hypot(state.ball.pos.x - p.pos.x, state.ball.pos.z - p.pos.z);
    const isContestedThreat =
      state.ball.ownerId !== p.id &&
      dBall < 9.5 &&
      p.diveTimer <= 0 &&
      p.slideTimer <= 0 &&
      p.pos.y <= 0.04;
    const targetCrouch = isContestedThreat
      ? clampScalar((1.0 - dBall / 10.5) * (spd < 3.6 ? 1.0 : 0.45), 0, 0.92)
      : 0;
    rt.predatorCrouch[slot] += (targetCrouch - rt.predatorCrouch[slot]) * Math.min(1, 10.5 * dt);
    if (
      targetCrouch > 0.52 &&
      rt.predatorRingCooldown[slot] <= 0 &&
      (p.id === state.controlledPlayerId || dBall < 5.6)
    ) {
      rt.predatorRingCooldown[slot] = 0.95;
      pushKineticPitchEventZeroGC(
        rt,
        KineticPitchVfxKind.PREDATOR_RING,
        p.pos.x,
        p.pos.z,
        p.facing,
        0.78,
        0.42,
        0xf59e0b
      );
    }
  }
}
