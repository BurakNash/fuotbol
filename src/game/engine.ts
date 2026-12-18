import { selectPredictivePlayerSwitch, stepAIBrain } from './ai/brain';
import {
  flushTransientRuntime,
  getDefaultTemperamentForShirt,
  getOrCreateRuntime,
  PreReceptionPlan,
  resetPlayerTransientOffBallState,
} from './ai/types';
import {
  computeArchetypeBiomechanicalStats,
  computeGkPostKickDiveReachM,
  injectCoMPerturbation,
  LocomotionStage,
  resetPlayerWorldFeetToNeutral,
  stepDualReservoirFatigueAndVertical,
  stepDynamicCoMStability,
  stepForceDrivenPlayerLocomotion,
  stepSmoothLocomotionStageZeroGC,
  stepStrideOscillatorAndFootLocking,
  stepTriPartiteTorsoAndHeadGimbal,
} from './biomechanics';
import {
  arbitrateLooseBallContactZeroGC,
  getOrCreateCollisionRuntime,
  snapshotPlayersPrevPose,
  stepCollisionAndRigidBodyWorld,
} from './collision';
import {
  BALL_GRAVITY,
  BALL_RADIUS,
  BALL_SPEED_SCALE,
  BALL_VISUAL_SCALE,
  CENTER_CIRCLE_RADIUS,
  DIFFICULTY_CONFIGS,
  FIRST_TOUCH_CONTROL_SCALE,
  FORMATION_433,
  FREE_KICK_WALL_DISTANCE,
  GOAL_HALF_W,
  GOAL_HEIGHT,
  GRAVITY,
  HALF_DURATION_SECONDS,
  HIT_CONTROL_EFFORT_SCALE,
  PENALTY_ARC_RADIUS,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PENALTY_SPOT_DISTANCE,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PLAYER_JUMP_GRAVITY,
  PLAYER_RADIUS,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
  USER_IDLE_AI_TAKEOVER_SECONDS,
} from './constants';
import {
  clamp,
  distXZ,
  evaluateActiveSlideSweep,
  findBestPassTarget,
  getAttackDir,
  getEffectiveMaxSpeed,
  getPlayerForeheadPosZeroGC,
  isBallAirborneOnBellyOrChestZeroGC,
  isBallProtectedByBodyShield,
  performBallAction,
  performGoalkeeperDistribution,
  performHeaderAction,
  performLightStandingTackle,
  performOverheadThrowIn,
  performSlideTackle,
  predictAerialLandingPoint,
  predictShotAtGoalPlaneZeroGC,
  queueOrPerformBallActionWithTurnZeroGC,
  stepBallPhysics,
  stepPendingBallActionPivotZeroGC,
  triggerPlayerAnim,
  updateBallCarrierShielding,
} from './physics';
import {
  ArmCoverMode,
  getOrCreateRealismRuntime,
  getPlayerSlot,
  KineticPitchVfxKind,
  pushKineticPitchEventZeroGC,
  pushVfxEventZeroGC,
  recordBallImpactNormal,
  resetDribbleTouchState,
  setArmCoverIntentZeroGC,
  setBootContactTargetZeroGC,
  stepPlayerWearAndSweatZeroGC,
  VfxKind,
} from './realismRuntime';
import {
  clearRefereeTransientState,
  getMatchRng,
  getOrCreateRefereeRuntime,
  isPlayerSentOff,
  issueRefereeCard,
  onRefereeBallTouch,
  pushRefereeToast,
  stepReferee,
} from './refereeFSM';
import {
  computeCollisionEffMassMult,
  computeLegacyPassPowerFromSkill,
  computeLegacyStrengthFromSkill,
  computeSkillBaseSpeedMps,
  createInitialLiveSkills,
  getGiftedSkillRankZeroGC,
  getRosterSkillPreset,
  GiftedSkillId,
  readLiveSkillsZeroGC,
  syncPlayerSkillsRuntimeZeroGC,
} from './skills';
import {
  computeFirstTouchRecoilZeroGC,
  measureForwardDribbleSpaceZeroGC,
} from './touchPhysics';
import {
  ActionType,
  BallState,
  BodyGestureType,
  DifficultyLevel,
  InputSnapshot,
  MatchEngineState,
  MatchPhase,
  OffBallAttitude,
  PlayerAnimAction,
  PlayerRole,
  PlayerState,
  RestartType,
  SoundEvents,
  TacticalIntent,
  TeamSide,
  TurfSurfacePreset,
  Vec3,
} from './types';

export interface BallControlReflexResult {
  canControl: boolean;
  isStandingStill: boolean;
  needsControlAnim: boolean;
  reflexScore: number;
  facingDot: number;
  deflectionRestitution: number;
}

const _reflexEvalScratch: BallControlReflexResult = {
  canControl: true,
  isStandingStill: false,
  needsControlAnim: false,
  reflexScore: 1,
  facingDot: 1,
  deflectionRestitution: 0.36,
};

// Prevents rapid consecutive tick-tack one-touch pass bounces across teammates while preserving crisp genuine 1-touch layoffs
const lastOneTouchPassClockMap = new WeakMap<MatchEngineState, number>();

/**
 * Task 7: Pure zero-GC biomechanical reflex & preparedness evaluator for ball reception.
 * - Standing-still players hit by a ball they aren't facing or can't react to in time CANNOT magically glue-control it;
 *   the ball physically hits them and deflects/changes direction!
 * - Standing-still players who ARE facing/prepared with sufficient reflex MUST perform a realistic TRAP control animation.
 * - Actively moving in-stride receivers keep fluid skill-gated first-touch pickup.
 */
export function evaluateBallControlReflexZeroGC(
  p: PlayerState,
  ball: BallState,
  relSpeed: number,
  ballSpeed: number,
  incomingY: number,
  isTargeted: boolean,
  state?: MatchEngineState
): BallControlReflexResult {
  const pSpd = Math.hypot(p.vel.x, p.vel.z);
  const isStandingStill = pSpd < 0.45;
  const live = readLiveSkillsZeroGC(p);
  const ctrl01 = clamp(live.effBallControlNorm, 0, 1);
  const sk = p.skills;
  const agility01 = sk ? clamp(((sk.agility ?? 75) - 1) / 98, 0, 1) : 0.68;
  const anticipation01 = sk ? clamp(((sk.anticipation ?? sk.spatialIq ?? 75) - 1) / 98, 0, 1) : 0.68;
  const stamina01 = clamp(p.stamina / 100, 0, 1);

  const realRtRef = state ? getOrCreateRealismRuntime(state) : null;
  const pSlotRef = getPlayerSlot(p);
  const isPreparedAerialBall =
    realRtRef !== null &&
    pSlotRef >= 0 &&
    realRtRef.aerialPrepBand22[pSlotRef] !== 0 &&
    realRtRef.aerialPrepTimer22[pSlotRef] > 0.01 &&
    incomingY >= 0.21 * PLAYER_HEIGHT_SCALE + p.pos.y;

  // Player's effective sight/readiness line (pelvis + upper-torso twist + head scan gimbal)
  const lookYaw = p.pelvisYaw + (p.torsoYaw || 0) * 0.5 + (p.headYaw || 0) * 0.45;
  const lookX = Math.cos(lookYaw);
  const lookZ = Math.sin(lookYaw);

  // Direction FROM player TOWARD incoming ball source (or ball position if slow)
  const bHorizSpd = Math.hypot(ball.vel.x, ball.vel.z);
  let srcX: number;
  let srcZ: number;
  if (bHorizSpd > 1.2) {
    srcX = -ball.vel.x / bHorizSpd;
    srcZ = -ball.vel.z / bHorizSpd;
  } else {
    const dx = ball.pos.x - p.pos.x;
    const dz = ball.pos.z - p.pos.z;
    const d = Math.hypot(dx, dz) || 1;
    srcX = dx / d;
    srcZ = dz / d;
  }
  const facingDot = lookX * srcX + lookZ * srcZ;
  const facingBonus = clamp((facingDot + 1) * 0.5, 0, 1);
  const alertBonus =
    (isTargeted ? 0.16 : 0) +
    (p.callForBallTimer > 0 ? 0.08 : 0) +
    (isPreparedAerialBall ? 0.22 : 0);
  const speedStress = clamp((Math.max(ballSpeed, relSpeed) - 6.0) / 22.0, 0, 1);
  const isActiveFacingBouncing =
    (!isStandingStill || isPreparedAerialBall) &&
    facingDot > 0.28 &&
    incomingY > 0.20 * PLAYER_HEIGHT_SCALE + p.pos.y &&
    ballSpeed <= 16.5;
  const heightStress =
    incomingY > 0.72 * PLAYER_HEIGHT_SCALE + p.pos.y ? (isActiveFacingBouncing ? 0.01 : 0.08) : 0;

  const reflexScore = clamp(
    ctrl01 * 0.36 +
      agility01 * 0.24 +
      anticipation01 * 0.14 +
      stamina01 * 0.08 +
      facingBonus * 0.24 +
      alertBonus -
      speedStress * 0.22 -
      heightStress,
    0,
    1.2
  );

  let canControl = true;
  let deflectionRestitution = 0.36;

  if (p.role !== PlayerRole.GK && isStandingStill) {
    // 1. Standing still and ball strikes from blind side / behind -> physical body deflection, NO magic control!
    if (facingDot < 0.20 && ballSpeed > 7.8) {
      canControl = false;
      deflectionRestitution = 0.44;
    } else if (!isTargeted && !isPreparedAerialBall && ballSpeed > 9.5 && reflexScore < 0.74) {
      // 2. Standing still bystander hit by crisp unexpected pass/shot -> fails reflex check & deflects
      canControl = false;
      deflectionRestitution = 0.42;
    } else if (!isPreparedAerialBall && ballSpeed > 15.8 && reflexScore < 0.80) {
      // 3. Very fast driven ball into static player without elite reflex -> bounces off legs/body
      canControl = false;
      deflectionRestitution = 0.40;
    }
  } else if (p.role !== PlayerRole.GK) {
    // Moving player blindsided by a rocket pass/shot (>16 m/s from behind) also deflects instead of magnetic vacuum
    if (!isTargeted && !isPreparedAerialBall && facingDot < -0.15 && ballSpeed > 14.5 && reflexScore < 0.70) {
      canControl = false;
      deflectionRestitution = 0.42;
    }
  }

  // Moving through-ball receivers or players re-collecting their own rough touch flow straight into stride without sticky trap locks
  const isFluidStridePickup =
    p.role !== PlayerRole.GK &&
    !isStandingStill &&
    (ball.lastTouchPlayerId === p.id ||
      (ball.activePassType === ActionType.THROUGH_BALL && pSpd >= 1.15 && incomingY <= 0.44 * PLAYER_HEIGHT_SCALE + p.pos.y));
  if (isFluidStridePickup) {
    canControl = true;
  }

  // Any standing-still player (or actively prepared aerial receiver) who DOES control a moving ball executes a visible control animation
  const needsControlAnim =
    !isFluidStridePickup &&
    canControl &&
    (isStandingStill || isPreparedAerialBall) &&
    p.role !== PlayerRole.GK &&
    ballSpeed > 1.1;

  _reflexEvalScratch.canControl = canControl;
  _reflexEvalScratch.isStandingStill = isStandingStill;
  _reflexEvalScratch.needsControlAnim = needsControlAnim;
  _reflexEvalScratch.reflexScore = reflexScore;
  _reflexEvalScratch.facingDot = facingDot;
  _reflexEvalScratch.deflectionRestitution = deflectionRestitution;
  return _reflexEvalScratch;
}

function createEmptySounds(): SoundEvents {
  return {
    kickLight: false,
    kickHeavy: false,
    kickLob: false,
    headerThud: false,
    slideTurf: false,
    bodyThud: false,
    whistleShort: false,
    whistleLong: false,
    postHit: false,
    goalCheer: false,
    crowdSwell: false,
  };
}

// Zero-GC per-frame mechanical work accumulator (22 players: 0..10 HOME, 11..21 AWAY)
const _frameWorkJoules = new Float64Array(22);
const _preColX = new Float64Array(22);
const _preColZ = new Float64Array(22);
const _foreheadScratch: Vec3 = { x: 0, y: 0, z: 0 };

function hasActiveUserInput(input: InputSnapshot): boolean {
  return (
    Math.hypot(input.moveX, input.moveZ) > 0.05 ||
    input.sprintHeld ||
    input.lowPassHeld ||
    input.lowPassJustReleased ||
    input.lobHeld ||
    input.lobJustPressed ||
    input.lobJustReleased ||
    input.throughHeld ||
    input.throughJustReleased ||
    input.shootHeld ||
    input.shootJustPressed ||
    input.shootJustReleased ||
    input.switchJustPressed ||
    Boolean(input.finesseHeld)
  );
}

function recordPlayerWork(p: PlayerState, workJoules: number): void {
  const slot = (p.team === TeamSide.HOME ? 0 : 11) + p.index;
  if (slot >= 0 && slot < 22 && workJoules > 0) {
    _frameWorkJoules[slot] += workJoules;
  }
}

export function createTeamPlayers(team: TeamSide): PlayerState[] {
  const dir = getAttackDir(team);
  const isHome = team === TeamSide.HOME;
  return FORMATION_433.map((slot, idx) => {
    const worldX = slot.normX * (PITCH_HALF_L * 0.96) * dir;
    const worldZ = slot.normZ * (PITCH_HALF_W * 0.88) * dir;
    const initialFacing = dir === 1 ? 0 : Math.PI;
    const massKg = isHome ? slot.homeMassKg : slot.awayMassKg;
    const heightM = isHome ? slot.homeHeightM : slot.awayHeightM;
    const skills = getRosterSkillPreset(team, slot.shirtNumber, slot.role);
    const baseSpeed = computeSkillBaseSpeedMps(skills.speed);
    const strength = computeLegacyStrengthFromSkill(skills.strength);
    const passPower = computeLegacyPassPowerFromSkill(skills.passing);
    const { topSpeedMps, peakDriveForceN } = computeArchetypeBiomechanicalStats(
      massKg,
      heightM,
      baseSpeed,
      strength,
      skills.speed,
      skills.strength,
      skills.acceleration
    );
    const liveSkills = createInitialLiveSkills(skills.speed, skills.strength, skills.passing, skills);

    const player: PlayerState = {
      id: `${team}_${slot.shirtNumber}`,
      index: idx,
      shirtNumber: slot.shirtNumber,
      name: isHome ? slot.homeName : slot.awayName,
      role: slot.role,
      team,
      anchorX: slot.normX,
      anchorZ: slot.normZ,
      pos: { x: worldX, y: 0, z: worldZ },
      vel: { x: 0, y: 0, z: 0 },
      accel: { x: 0, y: 0, z: 0 },
      jumpVelY: 0,
      facing: initialFacing,
      turnRate: 0,
      pelvisYaw: initialFacing,
      pelvisYawVel: 0,
      torsoYaw: 0,
      torsoYawVel: 0,
      headYaw: 0,
      headYawVel: 0,
      headPitch: 0,
      headPitchVel: 0,
      nextHeadScanTimer: 0.8 + (idx % 5) * 0.16,
      activeHeadScanTimer: 0,
      headScanTargetYaw: 0,
      centripetalLean: 0,
      brakingCutTimer: 0,
      brakingCutDuration: 0.18,
      cutExitAngle: initialFacing,
      baseSpeed,
      massKg,
      heightM,
      peakDriveForceN,
      topSpeedMps,
      strength,
      passPower,
      shotPower: clamp(0.70 + ((skills.finishing - 1) / 98) * 0.29, 0.70, 0.99),
      skills,
      liveSkills,
      stamina: 100,
      trailingStamina: 100,
      anaerobicBuffer: 1.0,
      matchStamina: 1.0,
      cumulativeWorkJ: 0,
      balance: 1.0,
      comOffsetX: 0,
      comOffsetZ: 0,
      comVelX: 0,
      comVelZ: 0,
      isSprinting: false,
      isHoldingBall: false,
      gkHoldTimer: 0,
      shielding: 0,
      shieldRivalAngle: dir === 1 ? Math.PI : 0,
      shieldArmSide: 0,
      pushOffTimer: 0,
      pushOffStrength: 0,
      jostleImpulse: 0,
      slideTimer: 0,
      slideDirX: dir,
      slideDirZ: 0,
      stumbleTimer: 0,
      tacticalIntent: TacticalIntent.POSITIONAL,
      callForBallTimer: 0,
      callArmSide: idx % 2 === 0 ? 1 : -1,
      runCooldownTimer: (idx * 0.45) % 2.4,
      trackedOpponentId: null,
      scanTimer: 0,
      scanPhase: idx * 1.15,
      plantTimer: 0,
      trapStyle: 'foot',
      settledAtTarget: true,
      stridePhase: (idx * 0.7) % (Math.PI * 2),
      stanceFoot: 'BOTH',
      leftFootInStance: true,
      rightFootInStance: true,
      leftFootWorldPos: { x: worldX, y: 0, z: worldZ - 0.135 },
      rightFootWorldPos: { x: worldX, y: 0, z: worldZ + 0.135 },
      animAction: PlayerAnimAction.NONE,
      animTimer: 0,
      animDuration: 0.4,
      kickTimer: 0,
      headerTimer: 0,
      trapTimer: 0,
      tackleCooldown: 0,
      diveTimer: 0,
      diveDir: 0,
      diveHeight: 1.0,
      gkSaveVariant: 0,
      gkDiveBeaten: false,
      headerAimAngle: initialFacing,
      aiDecisionTimer: (idx * 0.08) % 0.36,
      aiTargetPos: { x: worldX, y: 0, z: worldZ },
      temperament: getDefaultTemperamentForShirt(slot.shirtNumber),
      attitudeState: OffBallAttitude.BALANCED_FOCUS,
      attitudeTimer: 0,
      gestureType: BodyGestureType.NONE,
      gestureTimer: 0,
      gestureDuration: 0.8,
      gestureTargetYaw: initialFacing,
      gestureHandSide: 1,
      zoneId: 0,
      assignedCoverZoneId: -1,
      doubleMovePhase: 0,
      doubleMoveTimer: 0,
      rotationSlotRole: 0,
    };
    resetPlayerWorldFeetToNeutral(player);
    return player;
  });
}

export function arrangeKickoffPositions(state: MatchEngineState): void {
  const { players, kickoffTeam, ball } = state;
  ball.pos = { x: 0, y: BALL_RADIUS, z: 0 };
  ball.vel = { x: 0, y: 0, z: 0 };
  ball.spin = { x: 0, y: 0, z: 0 };
  ball.orientation = { x: 0, y: 0, z: 0, w: 1 };
  ball.knucklePhase = 0;
  ball.inGoalNet = null;
  ball.impactDeform = 0;
  ball.ownerId = null;
  ball.targetReceiverId = null;
  ball.aerialLandingPos = null;
  ball.headerInterceptPos = null;
  ball.headerInterceptTime = 0;
  ball.activePassType = null;
  ball.passLineTimer = 0;
  state.physicsAccumulator = 0;
  resetDribbleTouchState(state);

  state.chargeIndicator = {
    activeAction: null,
    power: 0,
    lockedPower: 0,
    flashTimer: 0,
  };

  let kickoffTakerAssigned = false;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (isPlayerSentOff(state, p.id)) {
      p.vel = { x: 0, y: 0, z: 0 };
      p.accel = { x: 0, y: 0, z: 0 };
      p.isSprinting = false;
      p.slideTimer = 0;
      resetPlayerTransientOffBallState(p);
      continue;
    }
    const dir = getAttackDir(p.team);
    let x = p.anchorX * (PITCH_HALF_L * 0.94) * dir;
    let z = p.anchorZ * (PITCH_HALF_W * 0.85) * dir;

    if (dir === 1 && x > -1.5) {
      x = p.team === kickoffTeam && p.role === PlayerRole.ST ? -0.4 : -3.5 - (p.index % 3) * 2.2;
    } else if (dir === -1 && x < 1.5) {
      x = p.team === kickoffTeam && p.role === PlayerRole.ST ? 0.4 : 3.5 + (p.index % 3) * 2.2;
    }
    if (p.team !== kickoffTeam) {
      const distCenter = Math.hypot(x, z);
      const minKickoffRadius = CENTER_CIRCLE_RADIUS + 0.65;
      if (distCenter < minKickoffRadius) {
        const safeX = Math.sqrt(Math.max(1.0, minKickoffRadius * minKickoffRadius - z * z));
        x = -dir * Math.max(Math.abs(x), safeX);
      }
    }

    if (p.team === kickoffTeam && p.role === PlayerRole.ST && !kickoffTakerAssigned) {
      z = 0;
      ball.ownerId = p.id;
      ball.lastTouchTeam = p.team;
      ball.lastTouchPlayerId = p.id;
      kickoffTakerAssigned = true;
    }

    const initialFacing = dir === 1 ? 0 : Math.PI;
    p.pos = { x, y: 0, z };
    p.vel = { x: 0, y: 0, z: 0 };
    p.accel = { x: 0, y: 0, z: 0 };
    p.jumpVelY = 0;
    p.facing = initialFacing;
    p.turnRate = 0;
    p.pelvisYaw = initialFacing;
    p.pelvisYawVel = 0;
    p.torsoYaw = 0;
    p.torsoYawVel = 0;
    p.headYaw = 0;
    p.headYawVel = 0;
    p.headPitch = 0;
    p.headPitchVel = 0;
    p.activeHeadScanTimer = 0;
    p.centripetalLean = 0;
    p.brakingCutTimer = 0;
    p.cutExitAngle = initialFacing;
    p.balance = 1.0;
    p.comOffsetX = 0;
    p.comOffsetZ = 0;
    p.comVelX = 0;
    p.comVelZ = 0;
    p.isSprinting = false;
    p.isHoldingBall = false;
    p.gkHoldTimer = 0;
    p.shielding = 0;
    p.shieldArmSide = 0;
    p.pushOffTimer = 0;
    p.pushOffStrength = 0;
    p.jostleImpulse = 0;
    p.slideTimer = 0;
    p.stumbleTimer = 0;
    p.tacticalIntent = TacticalIntent.POSITIONAL;
    p.callForBallTimer = 0;
    p.trackedOpponentId = null;
    p.scanTimer = p.team === kickoffTeam && p.role === PlayerRole.ST ? 0.55 : 0;
    p.plantTimer = 0;
    p.trapStyle = 'foot';
    p.settledAtTarget = true;
    p.animAction = PlayerAnimAction.NONE;
    p.animTimer = 0;
    p.kickTimer = 0;
    p.headerTimer = 0;
    p.trapTimer = 0;
    p.diveTimer = 0;
    p.diveDir = 0;
    p.diveHeight = 1.0;
    p.gkSaveVariant = 0;
    p.gkDiveBeaten = false;
    p.headerAimAngle = initialFacing;
    p.aiTargetPos = { x, y: 0, z };
    resetPlayerTransientOffBallState(p);
    resetPlayerWorldFeetToNeutral(p);
  }

  if (!kickoffTakerAssigned) {
    const fallbackTaker = players.find(
      (p) => p.team === kickoffTeam && p.role !== PlayerRole.GK && !isPlayerSentOff(state, p.id)
    );
    if (fallbackTaker) {
      fallbackTaker.pos.x = kickoffTeam === TeamSide.HOME ? -0.4 : 0.4;
      fallbackTaker.pos.z = 0;
      ball.ownerId = fallbackTaker.id;
      ball.lastTouchTeam = fallbackTaker.team;
      ball.lastTouchPlayerId = fallbackTaker.id;
      resetPlayerWorldFeetToNeutral(fallbackTaker);
    }
  }

  const homeSt =
    players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST && !isPlayerSentOff(state, p.id)) ||
    players.find((p) => p.team === TeamSide.HOME && p.role !== PlayerRole.GK && !isPlayerSentOff(state, p.id));
  if (homeSt) {
    state.controlledPlayerId = homeSt.id;
  }
  const colRt = getOrCreateCollisionRuntime(state);
  colRt.selfHitGuardTimer = 0;
  colRt.lastTrackedOwnerId = ball.ownerId;
  colRt.lastTrackedTouchPlayerId = ball.lastTouchPlayerId;
  colRt.worldSteppedThisFrame = false;
  snapshotPlayersPrevPose(state, colRt);
  syncPlayerSkillsRuntimeZeroGC(state);
}

export function createInitialMatchState(
  difficulty: DifficultyLevel = DifficultyLevel.WORLD_CLASS,
  surface: TurfSurfacePreset = TurfSurfacePreset.DRY_GRASS,
  seed = 0x51a7c0de
): MatchEngineState {
  const homePlayers = createTeamPlayers(TeamSide.HOME);
  const awayPlayers = createTeamPlayers(TeamSide.AWAY);
  const players = [...homePlayers, ...awayPlayers];

  const ball: BallState = {
    pos: { x: 0, y: BALL_RADIUS, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    spin: { x: 0, y: 0, z: 0 },
    orientation: { x: 0, y: 0, z: 0, w: 1 },
    knucklePhase: 0,
    inGoalNet: null,
    impactDeform: 0,
    ownerId: null,
    lastTouchTeam: TeamSide.HOME,
    lastTouchPlayerId: null,
    stealImmunityTimer: 0,
    activePassType: null,
    passLineTimer: 0,
    passOrigin: { x: 0, y: BALL_RADIUS, z: 0 },
    passTarget: { x: 0, y: BALL_RADIUS, z: 0 },
    aerialLandingPos: null,
    headerInterceptPos: null,
    headerInterceptTime: 0,
    targetReceiverId: null,
  };

  const state: MatchEngineState = {
    players,
    ball,
    stats: {
      homeScore: 0,
      awayScore: 0,
      half: 1,
      halfClockSeconds: 0,
      homePossessionTicks: 1,
      awayPossessionTicks: 1,
      homeShots: 0,
      awayShots: 0,
      homePasses: 0,
      awayPasses: 0,
      homeHeaders: 0,
      awayHeaders: 0,
      homeTackles: 0,
      awayTackles: 0,
      lastEventBanner: 'Kick Off — 1st Half',
      bannerTimer: 1.2,
    },
    phase: MatchPhase.LIVE,
    phaseTimer: 0,
    kickoffTeam: TeamSide.HOME,
    controlledPlayerId: homePlayers[10].id,
    bestPassTargetId: null,
    chargeIndicator: {
      activeAction: null,
      power: 0,
      lockedPower: 0,
      flashTimer: 0,
    },
    difficulty,
    surface,
    tickCount: 0,
    cards: [],
    refereeToast: null,
    activeRestart: null,
    userIdleSeconds: 0,
    aiAutoPlayActive: false,
    physicsAccumulator: 0,
    hitstopTimer: 0,
    cameraTrauma: 0,
    goalNetRipple: { side: null, timer: 0 },
    slideSprayEvent: { x: 0, z: 0, active: false },
    sounds: createEmptySounds(),
  };

  getOrCreateRefereeRuntime(state, seed);
  arrangeKickoffPositions(state);
  syncPlayerSkillsRuntimeZeroGC(state);
  state.sounds.whistleShort = true;
  return state;
}

export function startSecondHalf(state: MatchEngineState): void {
  state.stats.half = 2;
  state.stats.halfClockSeconds = 0;
  state.kickoffTeam = TeamSide.AWAY;
  state.phase = MatchPhase.LIVE;
  state.phaseTimer = 0;
  state.userIdleSeconds = 0;
  state.aiAutoPlayActive = false;
  state.refereeToast = null;
  state.activeRestart = null;
  clearRefereeTransientState(state);
  // HIGH-3: Capture frame-start poses for 120Hz ball CCD substep capsule interpolation
  snapshotPlayersPrevPose(state, getOrCreateCollisionRuntime(state));

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (isPlayerSentOff(state, p.id)) continue;
    p.anaerobicBuffer = 1.0;
    p.matchStamina = clamp(p.matchStamina + 0.14, 0.52, 1.0);
    p.stamina = clamp(p.matchStamina * 100, 0, 100);
    p.trailingStamina = p.stamina;
  }
  arrangeKickoffPositions(state);
  syncPlayerSkillsRuntimeZeroGC(state);
  const rt = getOrCreateRuntime(state);
  flushTransientRuntime(rt, state);
  state.stats.lastEventBanner = 'Kick Off — 2nd Half';
  state.stats.bannerTimer = 1.4;
  state.sounds.whistleShort = true;
}

/**
 * IFAB Laws 8, 13 & 14 Set-Piece Orchestrator:
 * Arranges ball, designated taker, 9.15m 4-man defensive wall (DFK/IDFK within 34m),
 * and penalty arc / box exclusion (>= 9.15m behind spot for PK).
 */
export function arrangeSetPieceRestart(
  state: MatchEngineState,
  restartType: RestartType,
  takingTeam: TeamSide,
  spotX: number,
  spotZ: number
): void {
  const { ball, players } = state;
  const dir = getAttackDir(takingTeam);
  const oppGoalX = dir * PITCH_HALF_L;
  const defTeam = takingTeam === TeamSide.HOME ? TeamSide.AWAY : TeamSide.HOME;

  let bx = clamp(spotX, -PITCH_HALF_L + 1.2, PITCH_HALF_L - 1.2);
  let bz = clamp(spotZ, -PITCH_HALF_W + 0.8, PITCH_HALF_W - 0.8);

  if (restartType === RestartType.KICKOFF) {
    bx = 0;
    bz = 0;
  } else if (restartType === RestartType.PK) {
    bx = dir * (PITCH_HALF_L - PENALTY_SPOT_DISTANCE);
    bz = 0;
  } else if (restartType === RestartType.CORNER) {
    bx = dir * (PITCH_HALF_L - 0.8);
    bz = (spotZ >= 0 ? 1 : -1) * (PITCH_HALF_W - 0.8);
  } else if (restartType === RestartType.GOAL_KICK) {
    bx = -dir * (PITCH_HALF_L - 6.0);
    bz = 0;
  }

  ball.pos = { x: bx, y: BALL_RADIUS, z: bz };
  ball.vel = { x: 0, y: 0, z: 0 };
  ball.spin = { x: 0, y: 0, z: 0 };
  ball.inGoalNet = null;
  ball.ownerId = null;
  ball.targetReceiverId = null;
  ball.aerialLandingPos = null;
  ball.headerInterceptPos = null;
  ball.headerInterceptTime = 0;
  ball.activePassType = null;
  ball.passLineTimer = 0;
  state.physicsAccumulator = 0;

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    p.isHoldingBall = false;
    p.gkHoldTimer = 0;
    p.slideTimer = 0;
    p.brakingCutTimer = 0;
    p.shielding = 0;
    p.vel = { x: 0, y: 0, z: 0 };
    p.accel = { x: 0, y: 0, z: 0 };
    resetPlayerTransientOffBallState(p);
  }

  // Choose taker (excluding sent-off players)
  let taker: PlayerState | null = null;
  if (restartType === RestartType.GOAL_KICK) {
    taker = players.find((p) => p.team === takingTeam && p.role === PlayerRole.GK) || null;
  } else if (restartType === RestartType.PK || restartType === RestartType.KICKOFF) {
    taker =
      players.find(
        (p) => p.team === takingTeam && p.shirtNumber === 9 && !isPlayerSentOff(state, p.id)
      ) || null;
  }
  if (!taker) {
    let bestD = Infinity;
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (p.team !== takingTeam || isPlayerSentOff(state, p.id)) continue;
      if (restartType !== RestartType.GOAL_KICK && p.role === PlayerRole.GK) continue;
      const d = distXZ(p.pos, { x: bx, y: 0, z: bz });
      if (d < bestD) {
        bestD = d;
        taker = p;
      }
    }
  }
  if (!taker) {
    taker = players.find((p) => p.team === takingTeam && !isPlayerSentOff(state, p.id)) || players[0];
  }

  const toGoalX = oppGoalX - bx;
  const toGoalZ = -bz;
  const distToGoal = Math.hypot(toGoalX, toGoalZ) || 1;
  const ux = toGoalX / distToGoal;
  const uz = toGoalZ / distToGoal;
  const px = -uz;
  const pz = ux;

  const isThrowInRestart = restartType === RestartType.THROW_IN;
  const throwSpotZ = isThrowInRestart ? Math.sign(bz || 1) * (PITCH_HALF_W + 0.18) : bz;
  taker.pos = { x: bx, y: 0, z: throwSpotZ };
  taker.vel = { x: 0, y: 0, z: 0 };
  taker.facing = isThrowInRestart
    ? Math.atan2(-throwSpotZ * 0.85, dir * 14)
    : Math.atan2(uz, ux);
  taker.pelvisYaw = taker.facing;
  taker.pelvisYawVel = 0;
  resetPlayerWorldFeetToNeutral(taker);

  if (isThrowInRestart) {
    const hScale = ((taker.heightM || 1.80) / 1.80) * PLAYER_HEIGHT_SCALE;
    taker.isHoldingBall = true;
    taker.animAction = PlayerAnimAction.GK_HOLD;
    taker.animTimer = 1.6;
    taker.animDuration = 1.6;
    taker.aiDecisionTimer = 0.85;
    ball.pos = { x: bx, y: 1.88 * hScale, z: throwSpotZ };
  }

  ball.ownerId = taker.id;
  ball.lastTouchTeam = takingTeam;
  ball.lastTouchPlayerId = taker.id;
  ball.stealImmunityTimer = 0.55;

  if (takingTeam === TeamSide.HOME) {
    state.controlledPlayerId = taker.id;
  } else if (!isThrowInRestart) {
    taker.aiDecisionTimer = restartType === RestartType.PK ? 0.85 : 0.7;
  }

  const wallPlayerIds: string[] = [];

  // IFAB Law 13: 9.15m 4-man wall for DFK / IDFK within 34m of goal
  if (
    (restartType === RestartType.DFK || restartType === RestartType.IDFK) &&
    distToGoal < 34.0
  ) {
    const wallSlots = [5, 6, 7, 8];
    for (let w = 0; w < wallSlots.length; w++) {
      const dp = players.find(
        (p) =>
          p.team === defTeam &&
          p.shirtNumber === wallSlots[w] &&
          !isPlayerSentOff(state, p.id)
      );
      if (!dp) continue;
      const lateral = (w - 1.5) * 0.62;
      dp.pos.x = clamp(bx + ux * FREE_KICK_WALL_DISTANCE + px * lateral, -PITCH_HALF_L + 0.8, PITCH_HALF_L - 0.8);
      dp.pos.z = clamp(bz + uz * FREE_KICK_WALL_DISTANCE + pz * lateral, -PITCH_HALF_W + 0.8, PITCH_HALF_W - 0.8);
      dp.facing = Math.atan2(-uz, -ux);
      dp.pelvisYaw = dp.facing;
      resetPlayerWorldFeetToNeutral(dp);
      wallPlayerIds.push(dp.id);
    }
  }

  // Push any other opponents at least 9.15m away on DFK, IDFK, and CORNER restarts (IFAB Laws 13 & 17)
  if (
    restartType === RestartType.DFK ||
    restartType === RestartType.IDFK ||
    restartType === RestartType.CORNER
  ) {
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (
        p.id === taker.id ||
        p.team === takingTeam ||
        p.role === PlayerRole.GK ||
        wallPlayerIds.includes(p.id) ||
        isPlayerSentOff(state, p.id)
      ) {
        continue;
      }
      const dx = p.pos.x - bx;
      const dz = p.pos.z - bz;
      const d = Math.hypot(dx, dz);
      if (d < FREE_KICK_WALL_DISTANCE + 0.35) {
        const pushX = d > 0.1 ? dx / d : -ux;
        const pushZ = d > 0.1 ? dz / d : -uz;
        p.pos.x = clamp(bx + pushX * (FREE_KICK_WALL_DISTANCE + 0.5), -PITCH_HALF_L + 1, PITCH_HALF_L - 1);
        p.pos.z = clamp(bz + pushZ * (FREE_KICK_WALL_DISTANCE + 0.5), -PITCH_HALF_W + 1, PITCH_HALF_W - 1);
        resetPlayerWorldFeetToNeutral(p);
      }
    }
  }

  // IFAB Law 14: Penalty Kick (GK on goal line, all other outfielders outside box & >= 9.15m from spot)
  if (restartType === RestartType.PK) {
    const boxEdgeX = dir * (PITCH_HALF_L - PENALTY_BOX_DEPTH - 1.4);
    let slotIdx = 0;
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (p.id === taker.id || isPlayerSentOff(state, p.id)) continue;
      if (p.role === PlayerRole.GK && p.team === defTeam) {
        p.pos = { x: oppGoalX - dir * 0.18, y: 0, z: 0 };
        p.facing = Math.atan2(0, -dir);
        p.pelvisYaw = p.facing;
        resetPlayerWorldFeetToNeutral(p);
        continue;
      }
      if (p.role === PlayerRole.GK && p.team === takingTeam) {
        p.pos = { x: -dir * (PITCH_HALF_L - 5.0), y: 0, z: 0 };
        p.facing = Math.atan2(0, dir);
        p.pelvisYaw = p.facing;
        resetPlayerWorldFeetToNeutral(p);
        continue;
      }
      const laneZ = ((slotIdx % 10) - 4.5) * 2.5;
      const distFromSpot = Math.hypot(boxEdgeX - bx, laneZ - bz);
      const safeX =
        distFromSpot < PENALTY_ARC_RADIUS + 0.6
          ? bx - dir * Math.sqrt(Math.max(1, (PENALTY_ARC_RADIUS + 0.9) ** 2 - laneZ ** 2))
          : boxEdgeX;
      p.pos = { x: safeX, y: 0, z: laneZ };
      p.facing = Math.atan2(-laneZ, oppGoalX - safeX);
      p.pelvisYaw = p.facing;
      resetPlayerWorldFeetToNeutral(p);
      slotIdx++;
    }
  }

  // IFAB Law 16: Goal Kick — ALL opponents MUST clear strictly outside the entire penalty area!
  // Kicking team's teammates may stay inside/near the box for short build-up or push cleanly up pitch.
  if (restartType === RestartType.GOAL_KICK) {
    const ownGoalX = -dir * PITCH_HALF_L;
    const oppBoxClearDist = PENALTY_BOX_DEPTH + 2.6; // Strictly outside 24.5m extended penalty area
    let oppSlot = 0;
    let mateSlot = 0;
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (p.id === taker.id || isPlayerSentOff(state, p.id)) continue;
      if (p.role === PlayerRole.GK) {
        if (p.team === defTeam) {
          p.pos = { x: oppGoalX - dir * 5.2, y: 0, z: 0 };
          p.facing = Math.atan2(0, -dir);
          p.pelvisYaw = p.facing;
          resetPlayerWorldFeetToNeutral(p);
        }
        continue;
      }

      if (p.team === defTeam) {
        // Every opponent outfielder placed strictly outside the penalty box (staggered pressing block)
        let targetDistFromKickGoal = oppBoxClearDist + 1.2;
        let targetZ = 0;
        if (p.role === PlayerRole.ST) {
          targetDistFromKickGoal = oppBoxClearDist + 0.8;
          targetZ = 0;
        } else if (p.role === PlayerRole.WG) {
          targetDistFromKickGoal = oppBoxClearDist + 2.2;
          targetZ = p.shirtNumber === 7 ? 15.5 : -15.5;
        } else if (p.role === PlayerRole.CM) {
          targetDistFromKickGoal = oppBoxClearDist + 9.5 + (p.shirtNumber === 6 ? 5.0 : 0);
          targetZ = p.shirtNumber === 10 ? 0 : p.shirtNumber === 8 ? 9.5 : -9.5;
        } else if (p.role === PlayerRole.FB) {
          targetDistFromKickGoal = oppBoxClearDist + 24.0;
          targetZ = p.shirtNumber === 2 ? 20.0 : -20.0;
        } else {
          targetDistFromKickGoal = oppBoxClearDist + 29.0;
          targetZ = p.shirtNumber === 4 ? 7.5 : -7.5;
        }
        const safeX = clamp(
          ownGoalX + dir * Math.max(oppBoxClearDist + 0.4, targetDistFromKickGoal),
          -PITCH_HALF_L + 3.0,
          PITCH_HALF_L - 3.0
        );
        const safeZ = clamp(
          targetZ + ((oppSlot % 3) - 1) * 0.6,
          -PITCH_HALF_W + 3.0,
          PITCH_HALF_W - 3.0
        );
        p.pos = { x: safeX, y: 0, z: safeZ };
        p.vel = { x: 0, y: 0, z: 0 };
        p.facing = Math.atan2(bz - safeZ, bx - safeX);
        p.pelvisYaw = p.facing;
        resetPlayerWorldFeetToNeutral(p);
        oppSlot++;
      } else {
        // Kicking team teammates: clean short build-up outlets + midfield/forward stretch (zero clutter around GK)
        let mateDist = 36.0;
        let mateZ = 0;
        if (p.shirtNumber === 4 || p.shirtNumber === 5) {
          mateDist = 14.5;
          mateZ = p.shirtNumber === 4 ? 12.5 : -12.5;
        } else if (p.shirtNumber === 6) {
          mateDist = 23.0;
          mateZ = 0;
        } else if (p.shirtNumber === 2 || p.shirtNumber === 3) {
          mateDist = 28.0;
          mateZ = p.shirtNumber === 2 ? 24.0 : -24.0;
        } else if (p.shirtNumber === 8 || p.shirtNumber === 10) {
          mateDist = 39.0;
          mateZ = p.shirtNumber === 8 ? 10.5 : -10.5;
        } else if (p.role === PlayerRole.WG) {
          mateDist = 52.0;
          mateZ = p.shirtNumber === 7 ? 22.0 : -22.0;
        } else {
          mateDist = 58.0;
          mateZ = (mateSlot % 2 === 0 ? 1 : -1) * 3.0;
        }
        const safeX = clamp(ownGoalX + dir * mateDist, -PITCH_HALF_L + 3.0, PITCH_HALF_L - 3.0);
        const safeZ = clamp(mateZ, -PITCH_HALF_W + 3.0, PITCH_HALF_W - 3.0);
        p.pos = { x: safeX, y: 0, z: safeZ };
        p.vel = { x: 0, y: 0, z: 0 };
        p.facing = Math.atan2(bz - safeZ, bx - safeX);
        p.pelvisYaw = p.facing;
        resetPlayerWorldFeetToNeutral(p);
        mateSlot++;
      }
    }
  }

  // IFAB Law 15: Opponents must stand strictly inward (>= 3.8m inside touchline) & clear of throw lane
  if (restartType === RestartType.THROW_IN) {
    const inwardZSign = -Math.sign(throwSpotZ || 1);
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (p.id === taker.id || p.team === takingTeam || p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) {
        continue;
      }
      const dx = p.pos.x - bx;
      const dz = p.pos.z - throwSpotZ;
      const d = Math.hypot(dx, dz);
      const inwardDepth = PITCH_HALF_W - Math.abs(p.pos.z);
      if (d < 4.2 || (Math.abs(dx) < 3.5 && inwardDepth < 3.5)) {
        const pushX = Math.abs(dx) > 0.35 ? Math.sign(dx) * 1.5 : -dir * 1.5;
        p.pos.x = clamp(bx + pushX, -PITCH_HALF_L + 1.5, PITCH_HALF_L - 1.5);
        p.pos.z = clamp(
          Math.sign(throwSpotZ || 1) * (PITCH_HALF_W - 3.9) + inwardZSign * 0.2,
          -PITCH_HALF_W + 3.6,
          PITCH_HALF_W - 3.6
        );
        p.vel = { x: 0, y: 0, z: 0 };
        resetPlayerWorldFeetToNeutral(p);
      }
    }
  }

  state.activeRestart = {
    type: restartType,
    team: takingTeam,
    takerId: taker.id,
    spot: { x: bx, y: 0, z: bz },
    wallPlayerIds,
    timer: 2.2,
  };
  const colRt = getOrCreateCollisionRuntime(state);
  colRt.selfHitGuardTimer = 0;
  colRt.lastTrackedOwnerId = ball.ownerId;
  colRt.lastTrackedTouchPlayerId = ball.lastTouchPlayerId;
  colRt.worldSteppedThisFrame = false;
  snapshotPlayersPrevPose(state, colRt);
}

/** Measures nearest opponent distance around a pitch coordinate (space openness) */
function measureOpenSpaceAt(pt: Vec3, friendlyTeam: TeamSide, players: PlayerState[]): number {
  let minOppDist = 99;
  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (opp.team === friendlyTeam) continue;
    const d = Math.hypot(opp.pos.x - pt.x, opp.pos.z - pt.z);
    if (d < minOppDist) minOppDist = d;
  }
  return minOppDist;
}

/**
 * Selects 1 of 20 distinct goalkeeper save animations (0..19) based on shot lateral span,
 * height zone, arrival speed, 1v1 attacker proximity, and body momentum.
 */
function selectGoalkeeperSaveVariant(
  state: MatchEngineState,
  gk: PlayerState,
  dz: number,
  predY: number,
  speedAtPlane: number,
  shooterDist: number
): number {
  const rng = getMatchRng(state);
  const absDz = Math.abs(dz);
  const wrongFooted = absDz > 0.40 && dz * gk.vel.z < -0.45;
  if (wrongFooted && rng.next() < 0.78) {
    return 19; // 19: Wrong-footed reach-back desperation lunge
  }

  // Close-range 1v1 blocks
  if (shooterDist < 8.2 && predY < 1.56 && absDz < 1.32) {
    return predY >= 0.62 ? 8 : 18; // 8: Schmeichel 1v1 star spread, 18: K-block long-barrier kneel
  }

  // Central zone saves (|dz| <= 0.38m)
  if (absDz <= 0.38) {
    if (predY < 0.76) {
      return speedAtPlane > 21.5 && rng.next() < 0.54 ? 3 : 15; // 3: Reflex kick-save, 15: Central stooping scoop
    }
    if (predY <= 1.78) {
      return speedAtPlane > 23.0 ? 9 : 16; // 9: Double-fist cannon punch, 16: Central solar-plexus cradle
    }
    return predY > 2.22 ? 12 : 17; // 12: Crossbar tip-over slap, 17: Central overhead two-hand snatch
  }

  // Lateral Low Dives (predY < 0.80m -> variants 0, 1, 2, 3, 4)
  if (predY < 0.80) {
    if (shooterDist < 12.5 && absDz < 1.38 && speedAtPlane > 18.5 && rng.next() < 0.60) {
      return 3; // 3: Reflex foot/leg kick-save
    }
    if (absDz > 1.66) {
      return state.ball.vel.y < -0.50 || (speedAtPlane > 21.5 && rng.next() < 0.52)
        ? 4 // 4: Skipping-bounce low wrist parry
        : 1; // 1: One-handed turf fingertip stretch
    }
    if (speedAtPlane < 17.8) {
      return 2; // 2: Low two-hand smother cradle
    }
    return rng.next() < 0.50 ? 0 : 4; // 0: Low collapse scoop, 4: Low wrist parry
  }

  // Lateral Mid-Height Dives (0.80m .. 1.76m -> variants 5, 6, 7, 8, 9)
  if (predY <= 1.76) {
    if (speedAtPlane > 23.5) {
      return rng.next() < 0.52 ? 9 : 5; // 9: Double-fist punch, 5: Mid two-palm power parry
    }
    if (absDz > 1.62) {
      return rng.next() < 0.65 ? 7 : 5; // 7: Mid one-arm full extension, 5: Two-palm parry
    }
    return speedAtPlane < 19.2 ? 6 : 5; // 6: Mid airborne W-grip basket catch
  }

  // Lateral High / Top-Corner Flying Dives (> 1.76m -> variants 10, 11, 12, 13, 14)
  if (predY > 2.24 && absDz < 1.55) {
    return 12; // 12: Vertical crossbar tip-over slap
  }
  if (shooterDist < 14.5 && speedAtPlane > 20.5 && absDz < 1.80) {
    return 14; // 14: Near-post reflex high one-arm swat
  }
  if (absDz > 1.68 || predY > 2.02) {
    return rng.next() < 0.52 ? 10 : 11; // 10: Top-corner flying lead-hand fingertip, 11: Back-arching top-hand crossover!
  }
  return speedAtPlane < 19.0 ? 13 : rng.next() < 0.5 ? 10 : 11; // 13: High airborne two-hand extension catch
}

/**
 * Phase 1 Tasks 4 & 5 isolated physics reactions:
 * - 6-DOF trajectory-predicted GK diving save trigger across 20 procedural animations + probabilistic beatability
 * - 3D aerial jumping-header pre-jump takeoff timing for loose-ball interceptors
 */
function stepGoalkeeperDiveAndAerialTakeoff(
  state: MatchEngineState,
  controlledId: string,
  dt: number
): void {
  const { ball, players } = state;
  const cfg = DIFFICULTY_CONFIGS[state.difficulty];
  const ballOwner = ball.ownerId ? players.find((o) => o.id === ball.ownerId) || null : null;

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.id === controlledId || p.slideTimer > 0) continue;

    if (p.role === PlayerRole.GK) {
      const dir = getAttackDir(p.team);
      const teamHasBall = ballOwner ? ballOwner.team === p.team : ball.lastTouchTeam === p.team;

      if (!teamHasBall && ball.ownerId === null && ball.inGoalNet === null && p.diveTimer <= 0) {
        const pred = predictShotAtGoalPlaneZeroGC(ball, p.pos.x, dir);
        if (
          pred.willCross &&
          pred.time > 0.84 &&
          pred.time < 1.38 &&
          Math.abs(pred.z) < GOAL_HALF_W + 1.05 &&
          pred.y < GOAL_HEIGHT + 0.65
        ) {
          // Early long-shot flight (> 0.84s to goal plane): lateral pre-shuffle footwork across goal line before launching flying dive
          const targetPrepZ = clamp(pred.z * 0.72, -GOAL_HALF_W + 0.55, GOAL_HALF_W - 0.55);
          p.vel.z = clamp((targetPrepZ - p.pos.z) * 4.6, -4.6, 4.6);
        } else if (
          pred.willCross &&
          pred.time > 0.02 &&
          pred.time <= 0.88 &&
          Math.abs(pred.z) < GOAL_HALF_W + 1.05 &&
          pred.y < GOAL_HEIGHT + 0.55
        ) {
          const dz = pred.z - p.pos.z;
          const absDz = Math.abs(dz);
          const liveGk = readLiveSkillsZeroGC(p);
          const gkAnatScale = clamp((p.heightM || 1.91) / 1.91, 0.92, 1.06) * (PLAYER_HEIGHT_SCALE / 1.41);
          const gkSkillReach =
            (p.team === TeamSide.AWAY ? cfg.gkReach : 1.72) *
            1.14 *
            gkAnatScale *
            liveGk.gkReachMult;
          const maxDiveSpan = gkSkillReach + 1.85 * gkAnatScale;
          const shouldLateralDive = absDz > 0.22 && absDz <= maxDiveSpan;
          const shouldCentralDive =
            absDz <= 0.22 &&
            pred.speedAtPlane > 11.5 &&
            (pred.y > 1.72 * PLAYER_HEIGHT_SCALE || pred.y < 0.62 || pred.speedAtPlane > 16.5);

          if (shouldLateralDive || shouldCentralDive) {
            const shooter = ball.lastTouchPlayerId
              ? players.find((pl) => pl.id === ball.lastTouchPlayerId) || null
              : null;
            const shooterDist = shooter
              ? distXZ(shooter.pos, p.pos)
              : Math.hypot(ball.pos.x - p.pos.x, ball.pos.z - p.pos.z);

            p.gkSaveVariant = selectGoalkeeperSaveVariant(
              state,
              p,
              dz,
              pred.y,
              pred.speedAtPlane,
              shooterDist
            );

            // Realistic close-range & reaction-time calibrated GK beatability:
            // Even an elite/perfect keeper faces physical neuro-motor reaction limits on top-corner, wrong-footed, & close finishes!
            const rng = getMatchRng(state);
            const cornerFactor = clamp((Math.abs(pred.z) - 1.25) / Math.max(0.5, GOAL_HALF_W - 1.25), 0, 1);
            const heightFactor =
              pred.y > 1.72 * PLAYER_HEIGHT_SCALE
                ? clamp((pred.y - 1.72 * PLAYER_HEIGHT_SCALE) / Math.max(0.55, GOAL_HEIGHT - 1.72 * PLAYER_HEIGHT_SCALE), 0, 1)
                : pred.y < 0.42
                  ? 0.36
                  : 0;
            const speedFactor = clamp((pred.speedAtPlane - 13.8) / 16.0, 0, 1);
            const closeRangeFactor = clamp((18.5 - shooterDist) / 13.0, 0, 1);
            const pointBlankFactor = clamp((12.5 - shooterDist) / 8.0, 0, 1);
            const reactionDeficit = clamp((0.40 - pred.time) / 0.25, 0, 1);
            const wrongFootPenalty = p.gkSaveVariant === 19 ? 0.26 : 0;
            const topCornerBonus =
              Math.abs(pred.z) > GOAL_HALF_W * 0.68 && pred.y > GOAL_HEIGHT * 0.62 ? 0.16 : 0;
            const spinMag = Math.hypot(ball.spin.x, ball.spin.y, ball.spin.z);
            let aeroDeception =
              spinMag > 26 ? 0.1 : pred.speedAtPlane > 20.5 && spinMag < 5.0 ? 0.12 : 0;
            if (shooter) {
              const liveShooter = readLiveSkillsZeroGC(shooter);
              const kvRank = getGiftedSkillRankZeroGC(liveShooter, GiftedSkillId.KNUCKLEBALL_VIPER);
              const wcRank = getGiftedSkillRankZeroGC(liveShooter, GiftedSkillId.WHIP_CURVE_MAESTRO);
              if (kvRank >= 3 && spinMag < 5.0 && pred.speedAtPlane > 21.0) {
                aeroDeception += kvRank >= 4 ? 0.16 : 0.09;
              } else if (wcRank >= 3 && spinMag > 34.0) {
                aeroDeception += wcRank >= 4 ? 0.14 : 0.08;
              }
            }
            const gkMaxDiveSpd =
              (p.team === TeamSide.AWAY ? cfg.gkReflexSpeed : 5.8) * 1.32 * liveGk.gkReflexMult;
            // Master Spec Section 4.4 & Checklist #11: Post-kick visual reaction latency (tau_vis = 0.150 s)
            const humanReactSec = clamp(0.155 - (liveGk.gkReflexMult - 1.0) * 0.04, 0.14, 0.19);
            const effShotSpeed = Math.max(
              pred.speedAtPlane,
              Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z) * 0.92
            );
            const effShotSpeedSi = effShotSpeed / BALL_SPEED_SCALE;
            const postKickMaxReachM = computeGkPostKickDiveReachM(
              shooterDist,
              effShotSpeedSi,
              humanReactSec,
              clamp(liveGk.gkReflexMult, 0.94, 1.02)
            );
            const physicallyUnreachable =
              shooterDist < 13.0 &&
              effShotSpeedSi > 16.5 &&
              absDz > Math.max(0.54, postKickMaxReachM);

            // Close-range shots compress GK skill advantage because human reaction latency dominates (< 0.36s)
            const rawGkMitigation =
              clamp((gkSkillReach - 1.8) * 0.30, -0.06, 0.15) + (liveGk.gkReflexMult - 1.0) * 0.28;
            const gkSkillMitigation = rawGkMitigation * (1.0 - pointBlankFactor * 0.80);
            const beatenProb = clamp(
              0.08 +
                cornerFactor * 0.32 +
                heightFactor * 0.20 +
                speedFactor * 0.24 +
                closeRangeFactor * 0.24 +
                pointBlankFactor * 0.36 +
                reactionDeficit * 0.26 +
                wrongFootPenalty +
                topCornerBonus +
                aeroDeception -
                gkSkillMitigation,
              0.05,
              0.97
            );
            p.gkDiveBeaten = physicallyUnreachable
              ? true
              : shouldLateralDive
                ? rng.next() < beatenProb
                : rng.next() < beatenProb * (0.45 + pointBlankFactor * 0.42);

            p.diveTimer = clamp(Math.max(0.68, pred.time + 0.14), 0.68, 0.94);
            p.diveDir = shouldLateralDive ? Math.sign(dz) : 0;
            p.diveHeight = clamp(pred.y, 0.16, GOAL_HEIGHT + 0.1);

            const reactScale = p.gkDiveBeaten
              ? clamp(0.50 - pointBlankFactor * 0.20 - reactionDeficit * 0.12 - (wrongFootPenalty > 0 ? 0.12 : 0), 0.24, 0.52)
              : clamp(1.0 - reactionDeficit * 0.22, 0.72, 1.0);
            if (shouldLateralDive) {
              const neededVz = absDz / Math.max(0.24, pred.time * 0.94);
              p.vel.z = p.diveDir * clamp(neededVz, 2.8, gkMaxDiveSpd) * reactScale;
              p.vel.x = dir * (p.gkSaveVariant === 8 || p.gkSaveVariant === 18 ? 1.65 : 0.92);
            } else {
              p.vel.z *= 0.32;
              p.vel.x = dir * 0.55;
            }

            if (p.pos.y <= 0.05) {
              const highDiveRefY = Math.max(1.72, GOAL_HEIGHT * 0.56);
              p.jumpVelY =
                p.diveHeight > highDiveRefY
                  ? clamp(3.15 + (p.diveHeight - highDiveRefY) * 2.25, 3.15, 6.65) *
                    (p.gkDiveBeaten ? 0.72 : 1.0)
                  : p.diveHeight > 1.02
                    ? 2.15 * (p.gkDiveBeaten ? 0.78 : 1.0)
                    : 0.25;
            }
            triggerPlayerAnim(p, PlayerAnimAction.GK_SAVE_DIVE, 0.72);
          }
        }
      }

      if (p.diveTimer > 0) {
        p.diveTimer = Math.max(0, p.diveTimer - dt);
        const diveDrag = Math.exp(-(p.pos.y > 0.06 ? 1.15 : 3.4) * dt);
        p.vel.z *= diveDrag;
        p.vel.x *= diveDrag;
        p.pos.z = clamp(p.pos.z, -GOAL_HALF_W - 1.25, GOAL_HALF_W + 1.25);
      }
    }
  }

  // Single-claimant aerial takeoff per team strictly when genuinely needed (high aerial duels, box crosses, or unplayable high balls — NEVER unnecessary hops on low/controllable balls!)
  if (ball.ownerId === null && ball.inGoalNet === null) {
    const hasHeaderTarget =
      ball.headerInterceptPos !== null &&
      ball.headerInterceptTime >= 0.04 &&
      ball.headerInterceptTime <= 0.34 &&
      ball.headerInterceptPos.y >= 1.56 * PLAYER_HEIGHT_SCALE &&
      ball.headerInterceptPos.y <= 2.75 * PLAYER_HEIGHT_SCALE &&
      ball.pos.y >= 1.44 * PLAYER_HEIGHT_SCALE &&
      ball.pos.y <= 3.15 * PLAYER_HEIGHT_SCALE;
    const predLeadT = 0.17;
    const predBallY = Math.max(
      BALL_RADIUS,
      ball.pos.y + ball.vel.y * predLeadT - 0.5 * BALL_GRAVITY * predLeadT * predLeadT
    );
    const hasOverheadAerialBall =
      !hasHeaderTarget &&
      ball.pos.y >= 1.58 * PLAYER_HEIGHT_SCALE &&
      ball.pos.y <= 2.72 * PLAYER_HEIGHT_SCALE &&
      predBallY >= 1.56 * PLAYER_HEIGHT_SCALE &&
      predBallY <= 2.72 * PLAYER_HEIGHT_SCALE;

    if (hasHeaderTarget || hasOverheadAerialBall) {
      const targetX = hasHeaderTarget
        ? ball.headerInterceptPos!.x
        : ball.pos.x + ball.vel.x * predLeadT;
      const targetY = hasHeaderTarget ? ball.headerInterceptPos!.y : predBallY;
      const targetZ = hasHeaderTarget
        ? ball.headerInterceptPos!.z
        : ball.pos.z + ball.vel.z * predLeadT;
      const timeToHit = hasHeaderTarget ? ball.headerInterceptTime : predLeadT;

      let bestHomeJumper: PlayerState | null = null;
      let bestHomeScore = Infinity;
      let bestAwayJumper: PlayerState | null = null;
      let bestAwayScore = Infinity;

      for (let i = 0; i < players.length; i++) {
        const p = players[i];
        if (
          p.id === controlledId ||
          p.role === PlayerRole.GK ||
          p.pos.y > 0.03 ||
          p.slideTimer > 0 ||
          p.tackleCooldown > 0 ||
          isPlayerSentOff(state, p.id)
        ) {
          continue;
        }
        const dIntercept = Math.hypot(p.pos.x - targetX, p.pos.z - targetZ);
        const dBallNow = Math.hypot(p.pos.x - ball.pos.x, p.pos.z - ball.pos.z);
        const isTargetReceiver = ball.targetReceiverId === p.id;
        const maxJumpReach = isTargetReceiver ? 2.15 : 1.65;
        const maxCurrentBallDist = isTargetReceiver ? 3.35 : 2.75;
        if (dIntercept > maxJumpReach || dBallNow > maxCurrentBallDist) continue;

        // Jump when inside box, contested, or ball high above comfortable leg/chest control
        const inEitherBox = Math.abs(targetX) > PITCH_HALF_L - PENALTY_BOX_DEPTH - 2.5 && Math.abs(targetZ) < PENALTY_BOX_WIDTH * 0.55;
        const nearestOppJump = measureOpenSpaceAt(p.pos, p.team, players);
        const isContestedAirDuel = nearestOppJump < 4.8;
        const ballDescendingFast = ball.vel.y < -3.6;
        if (!inEitherBox && !isContestedAirDuel && ballDescendingFast && targetY < 1.62 * PLAYER_HEIGHT_SCALE) {
          // Uncontested low-descending ball in open midfield -> let it drop cleanly onto raised foot/chest instead of jumping!
          continue;
        }

        const score = dIntercept + (isTargetReceiver ? -3.5 : 0);
        if (p.team === TeamSide.HOME) {
          if (score < bestHomeScore) {
            bestHomeScore = score;
            bestHomeJumper = p;
          }
        } else {
          if (score < bestAwayScore) {
            bestAwayScore = score;
            bestAwayJumper = p;
          }
        }
      }

      for (let side = 0; side < 2; side++) {
        const p = side === 0 ? bestHomeJumper : bestAwayJumper;
        if (!p) continue;
        const dIntercept = Math.hypot(p.pos.x - targetX, p.pos.z - targetZ);
        const standingForeheadY = 1.54 * ((p.heightM || 1.82) / 1.82) * PLAYER_HEIGHT_SCALE;
        const rawLiftNeeded = targetY - standingForeheadY + 0.06;
        // Only jump if ball is genuinely above standing head reach (no pointless mini-hops!)
        if (rawLiftNeeded < 0.14 || rawLiftNeeded > 1.15) continue;
        const neededLift = clamp(rawLiftNeeded, 0.18, 1.06);
        const jumpImpulseMult = readLiveSkillsZeroGC(p).aerialJumpImpulseMult;
        p.jumpVelY = clamp(
          Math.sqrt(2 * PLAYER_JUMP_GRAVITY * neededLift) * jumpImpulseMult,
          3.2,
          6.85
        );
        if (dIntercept > 0.14) {
          const reqSpd = clamp(dIntercept / Math.max(0.16, timeToHit), 0, 3.6);
          const tx = ((targetX - p.pos.x) / dIntercept) * reqSpd;
          const tz = ((targetZ - p.pos.z) / dIntercept) * reqSpd;
          p.vel.x = p.vel.x * 0.65 + tx * 0.35;
          p.vel.z = p.vel.z * 0.65 + tz * 0.35;
        }
      }
    }
  }
}

function updateAutoPlayerSwitch(state: MatchEngineState, manualSwitch: boolean, input?: InputSnapshot): void {
  const { players, ball } = state;
  const current = players.find((p) => p.id === state.controlledPlayerId);

  // Never auto-switch away while player has ball or is mid-slide tackle!
  if (current && (ball.ownerId === current.id || current.slideTimer > 0) && !manualSwitch) {
    return;
  }

  const swRtEarly = getOrCreateRealismRuntime(state);
  if (ball.targetReceiverId && !manualSwitch) {
    const rec = players.find((p) => p.id === ball.targetReceiverId);
    if (rec && rec.team === TeamSide.HOME && ball.lastTouchTeam === TeamSide.HOME) {
      if (state.controlledPlayerId !== rec.id) {
        state.controlledPlayerId = rec.id;
        swRtEarly.autoSwitchCooldownSec = 0.48;
      }
      return;
    }
  }

  const refPt = ball.headerInterceptPos || ball.aerialLandingPos || ball.pos;
  let bestCandidate: PlayerState | null = null;
  let bestDist = Infinity;

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.team !== TeamSide.HOME || p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) continue;
    if (manualSwitch && p.id === state.controlledPlayerId) continue;
    const d = distXZ(p.pos, refPt);
    if (d < bestDist) {
      bestDist = d;
      bestCandidate = p;
    }
  }

  if (!bestCandidate) return;
  if (manualSwitch || !current || (current.role === PlayerRole.GK && !current.isHoldingBall)) {
    state.controlledPlayerId = bestCandidate.id;
    return;
  }

  const swRt = getOrCreateRealismRuntime(state);
  const currentDist = distXZ(current.pos, refPt);
  if (!manualSwitch && swRt.autoSwitchCooldownSec > 0 && currentDist - bestDist < 8.5) {
    return;
  }
  const inputMag = input ? Math.hypot(input.moveX, input.moveZ) : 0;
  const userActivelySprinting = !state.aiAutoPlayActive && Boolean(input?.sprintHeld) && inputMag > 0.12;
  const userActivelyJockeying = inputMag > 0.12 && currentDist < 11.5;
  const awaySwitchMargin = userActivelyJockeying ? 7.8 : 3.8;

  if (ball.ownerId === null && !userActivelySprinting && bestDist < currentDist - 4.0) {
    state.controlledPlayerId = bestCandidate.id;
    swRt.autoSwitchCooldownSec = 0.60;
  } else if (
    ball.ownerId !== null &&
    players.find((p) => p.id === ball.ownerId)?.team === TeamSide.AWAY &&
    bestDist < currentDist - awaySwitchMargin
  ) {
    state.controlledPlayerId = bestCandidate.id;
    swRt.autoSwitchCooldownSec = 0.60;
  }
}

/** Resolves Goalkeeper two-handed catches/holds, 3D aerial headers, chest/foot traps & body-shielded challenges */
export function resolveBallInteractions(state: MatchEngineState): void {
  const { players, ball, sounds } = state;
  const isSelfCushionGroundPickupReady =
    ball.ownerId === null &&
    ball.targetReceiverId !== null &&
    ball.targetReceiverId === ball.lastTouchPlayerId &&
    ball.pos.y <= BALL_RADIUS + 0.18;
  if (ball.stealImmunityTimer > 0 && !isSelfCushionGroundPickupReady) return;

  const cfg = DIFFICULTY_CONFIGS[state.difficulty];

  if (ball.ownerId) {
    const currentOwner = players.find((o) => o.id === ball.ownerId);
    if (currentOwner?.isHoldingBall) {
      return;
    }
  }

  // 1. Priority Check: Goalkeeper Anatomical 3D Save, Fingertip Parry & Two-Handed Catch inside Own 18-Yard Box!
  if (ball.ownerId === null && ball.inGoalNet === null) {
    for (let i = 0; i < players.length; i++) {
      const gk = players[i];
      if (gk.role !== PlayerRole.GK) continue;

      const gkDir = getAttackDir(gk.team);
      const ownGoalX = -gkDir * PITCH_HALF_L;
      const inOwnPenaltyArea =
        Math.abs(gk.pos.x - ownGoalX) < PENALTY_BOX_DEPTH &&
        Math.abs(gk.pos.z) < PENALTY_BOX_WIDTH * 0.5;
      if (!inOwnPenaltyArea) continue;

      const liveGkSave = readLiveSkillsZeroGC(gk);
      const skillScale =
        (gk.team === TeamSide.AWAY ? cfg.gkReach / 1.84 : 1.0) * liveGkSave.gkReachMult;
      const ballSpeed = Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z);

      // Swept 4-point sub-frame check (0..0.032s) so 35+ m/s rockets never step past outstretched gloves
      let saved = false;
      let hitX = ball.pos.x;
      let hitY = ball.pos.y;
      let hitZ = ball.pos.z;
      let isOuterGloveStretch = false;

      if (gk.diveTimer > 0) {
        const diveElapsed = 0.68 - gk.diveTimer;
        if (gk.gkDiveBeaten) {
          // A beaten keeper only collides with a shot if it literally strikes their central torso
          for (let s = 0; s <= 3; s++) {
            const tau = (s / 3) * 0.032;
            const bx = ball.pos.x + ball.vel.x * tau;
            const by = ball.pos.y + ball.vel.y * tau;
            const bz = ball.pos.z + ball.vel.z * tau;
            if (
              Math.abs(bx - gk.pos.x) <= 0.24 * (PLAYER_WIDTH_SCALE / 0.98) &&
              Math.abs(bz - gk.pos.z) <= 0.20 * (PLAYER_WIDTH_SCALE / 0.98) &&
              Math.abs(by - (0.96 * (PLAYER_HEIGHT_SCALE / 1.19) + gk.pos.y * 0.65)) <=
                0.40 * (PLAYER_HEIGHT_SCALE / 1.644)
            ) {
              saved = true;
              hitX = bx;
              hitY = by;
              hitZ = bz;
              isOuterGloveStretch = true;
              break;
            }
          }
        } else {
          // Smooth human arm extension ramp (prevents frame-1 instant full-span teleport blocks on point-blank shots)
          const prog = clamp(diveElapsed / 0.68, 0.04, 1.0);
          const ext = Math.sin(Math.min(1.0, prog * 1.45) * Math.PI * 0.5);
          // 3D Diving GK anatomical capsule from hip/torso anchor A -> outstretched gloved palms G
          const gkTallScale = PLAYER_HEIGHT_SCALE / 1.19;
          const ax = gk.pos.x + gkDir * 0.12;
          const ay = Math.max(0.22, (0.76 + gk.pos.y * 0.7 - ext * 0.26) * gkTallScale);
          const az = gk.pos.z - gk.diveDir * 0.16 * ext;

          const reachScale = 0.96 * skillScale * gkTallScale;
          const gx = gk.pos.x + gkDir * 0.28;
          const trackedDiveH =
            Math.abs(ball.pos.x - gk.pos.x) < 6.5
              ? clamp(
                  gk.diveHeight + clamp(ball.pos.y - gk.diveHeight, -0.55, 0.78),
                  0.16,
                  GOAL_HEIGHT - 0.06
                )
              : gk.diveHeight;
          const gy = clamp(
            1.02 * gkTallScale + (trackedDiveH - 1.02 * gkTallScale) * ext + gk.pos.y * 0.58,
            0.16,
            Math.min(GOAL_HEIGHT - 0.05, 1.80 * PLAYER_HEIGHT_SCALE)
          );
          const gz = gk.pos.z + gk.diveDir * reachScale * ext;

          const segDx = gx - ax;
          const segDy = gy - ay;
          const segDz = gz - az;
          const segLenSq = segDx * segDx + segDy * segDy + segDz * segDz || 1e-4;
          const saveRadius = (0.35 * (0.5 + 0.5 * (PLAYER_WIDTH_SCALE / 0.98)) + BALL_RADIUS) * skillScale;

          for (let s = 0; s <= 3; s++) {
            const tau = (s / 3) * 0.032;
            const bx = ball.pos.x + ball.vel.x * tau;
            const by = ball.pos.y + ball.vel.y * tau;
            const bz = ball.pos.z + ball.vel.z * tau;

            const uSeg = clamp(
              ((bx - ax) * segDx + (by - ay) * segDy + (bz - az) * segDz) / segLenSq,
              0,
              1
            );
            const cx = ax + segDx * uSeg;
            const cy = ay + segDy * uSeg;
            const cz = az + segDz * uSeg;
            const distToCapsule = Math.hypot(bx - cx, by - cy, bz - cz);

            const overheadSave =
              Math.abs(bx - gk.pos.x) <= 0.54 * (PLAYER_WIDTH_SCALE / 0.98) &&
              Math.abs(bz - gk.pos.z) <= 0.50 * (PLAYER_WIDTH_SCALE / 0.98) * skillScale &&
              by >= 0.35 &&
              by <= Math.min(GOAL_HEIGHT - 0.08, 1.68 * PLAYER_HEIGHT_SCALE);

            if (distToCapsule <= saveRadius || overheadSave) {
              saved = true;
              hitX = bx;
              hitY = by;
              hitZ = bz;
              isOuterGloveStretch = overheadSave || uSeg > 0.56 || Math.abs(bz - gk.pos.z) > 0.48;
              break;
            }
          }
        }
      } else {
        // Standing GK anatomical reach scaled to taller player stature
        const forwardCenter = gk.pos.x + gkDir * 0.16;
        const isFastShotAtGk =
          ballSpeed > 15.5 && ball.vel.x * gkDir < -9.5 && ball.lastTouchTeam !== gk.team;
        const gkAnatScale = clamp((gk.heightM || 1.91) / 1.91, 0.92, 1.06) * (PLAYER_HEIGHT_SCALE / 1.19);
        const maxForwardReach = (isFastShotAtGk ? 0.50 : 0.80) * gkAnatScale;
        const maxLateralReach =
          (isFastShotAtGk ? 0.36 : 0.58) * skillScale * gkAnatScale;
        const maxStandingHeight = (isFastShotAtGk ? 2.22 : 2.48) * gkAnatScale + gk.pos.y;

        for (let s = 0; s <= 3; s++) {
          const tau = (s / 3) * 0.032;
          const bx = ball.pos.x + ball.vel.x * tau;
          const by = ball.pos.y + ball.vel.y * tau;
          const bz = ball.pos.z + ball.vel.z * tau;

          const dxFwd = Math.abs(bx - forwardCenter);
          const dzLat = Math.abs(bz - gk.pos.z);
          if (
            dxFwd <= maxForwardReach &&
            dzLat <= maxLateralReach &&
            by >= BALL_RADIUS * 0.8 &&
            by <= maxStandingHeight &&
            Math.hypot(dxFwd, dzLat) <= (isFastShotAtGk ? 0.46 : 0.76) * skillScale
          ) {
            saved = true;
            hitX = bx;
            hitY = by;
            hitZ = bz;
            isOuterGloveStretch =
              dzLat > 0.40 * (PLAYER_WIDTH_SCALE / 0.98) || by > 1.24 * PLAYER_HEIGHT_SCALE + gk.pos.y * 0.5;
            break;
          }
        }
      }

      if (saved) {
        const variantForcesParry =
          gk.gkSaveVariant === 4 ||
          gk.gkSaveVariant === 5 ||
          gk.gkSaveVariant === 9 ||
          gk.gkSaveVariant === 12 ||
          gk.gkSaveVariant === 14;
        const shouldParry =
          (isOuterGloveStretch && ballSpeed > 13.0) ||
          (gk.diveTimer > 0 && variantForcesParry && ballSpeed > 12.0) ||
          (gk.diveTimer > 0 && ballSpeed > 18.8) ||
          ballSpeed > 24.5;

        if (shouldParry) {
          const deflectSide =
            gk.diveDir !== 0 ? gk.diveDir : Math.sign(hitZ - gk.pos.z) || 1;
          ball.pos.x = hitX + gkDir * 0.08;
          ball.pos.y = Math.max(BALL_RADIUS, hitY);
          ball.pos.z = hitZ;

          if (gk.gkSaveVariant === 12 || (hitY > GOAL_HEIGHT * 0.60 && ballSpeed > 17.5 && ball.vel.y > -1.4)) {
            // Fingertip tip-over-the-crossbar / push-away save
            ball.vel.x = gkDir * Math.max(2.6, Math.abs(ball.vel.x) * 0.25);
            ball.vel.y = Math.max(5.4, Math.abs(ball.vel.y) * 0.55 + 4.8);
            ball.vel.z = deflectSide * (4.2 + ballSpeed * 0.16);
          } else if (gk.gkSaveVariant === 9) {
            // Double-fist cannon punch clearing dangerous rebounds wide & out of the box!
            ball.vel.x = gkDir * (8.4 + ballSpeed * 0.24);
            ball.vel.z = deflectSide * (5.8 + ballSpeed * 0.20) * liveGkSave.gkParryWideMult;
            ball.vel.y = clamp(2.6 + (hitY - 0.8) * 0.9, 1.8, 4.8);
          } else {
            // Strong palm parry pushing shot wide outside the posts (never straight back onto the penalty spot)
            ball.vel.x = gkDir * (1.8 + ballSpeed * 0.10);
            ball.vel.z = deflectSide * Math.max(9.6, (8.8 + ballSpeed * 0.34) * liveGkSave.gkParryWideMult);
            ball.vel.y = clamp(1.15 + (hitY - 0.8) * 0.82, 0.55, 3.6);
          }

          ball.spin.x = ball.vel.z * 1.4;
          ball.spin.y = -deflectSide * gkDir * 24.0;
          ball.spin.z = -ball.vel.x * 1.2;
          ball.impactDeform = 0.92;
          ball.lastTouchTeam = gk.team;
          ball.lastTouchPlayerId = gk.id;
          ball.targetReceiverId = null;
          ball.aerialLandingPos = null;
          ball.headerInterceptPos = null;
          ball.stealImmunityTimer = 0.28;
          if (ballSpeed > 19.5) {
            state.cameraTrauma = Math.max(state.cameraTrauma, 0.09);
          }
          sounds.kickHeavy = true;
          // IFAB Law 11: Deliberate goalkeeper save/parry does NOT reset attacker offside latch
          onRefereeBallTouch(state, gk, 'OPPONENT_DELIBERATE_SAVE');
          return;
        }

        // Secure Two-Handed W-Grip Catch & Chest Cushion Hold!
        ball.ownerId = gk.id;
        ball.lastTouchTeam = gk.team;
        ball.lastTouchPlayerId = gk.id;
        ball.targetReceiverId = null;
        ball.aerialLandingPos = null;
        ball.headerInterceptPos = null;
        ball.headerInterceptTime = 0;
        ball.activePassType = null;
        ball.passLineTimer = 0;
        ball.vel = { x: 0, y: 0, z: 0 };
        ball.spin = { x: 0, y: 0, z: 0 };

        gk.isHoldingBall = true;
        gk.gkHoldTimer = 1.65;
        gk.diveTimer = 0;
        gk.vel.x *= 0.25;
        gk.vel.z *= 0.25;
        triggerPlayerAnim(gk, PlayerAnimAction.GK_HOLD, 1.65);
        sounds.headerThud = true;
        onRefereeBallTouch(state, gk, 'CONTROLLED_PLAY');

        if (gk.team === TeamSide.HOME) {
          state.controlledPlayerId = gk.id;
        }
        return;
      }
    }
  }

  // 2. Check Automatic 3D Aerial Duel Headers — ONLY when genuinely needed (head height, box cross, or contested aerial duel)
  if (
    ball.ownerId === null &&
    ball.inGoalNet === null &&
    ball.stealImmunityTimer <= 0 &&
    ball.pos.y >= 1.18 * PLAYER_HEIGHT_SCALE &&
    ball.pos.y <= 2.52 * PLAYER_HEIGHT_SCALE + 0.4
  ) {
    let bestJumper: PlayerState | null = null;
    let bestJumpScore = -Infinity;
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      if (p.role === PlayerRole.GK || p.tackleCooldown > 0 || p.slideTimer > 0 || isPlayerSentOff(state, p.id)) continue;
      if (
        p.id === state.controlledPlayerId &&
        !state.aiAutoPlayActive &&
        (state.chargeIndicator.activeAction !== null || (!p.isSprinting && Math.hypot(p.vel.x, p.vel.z) < 2.4))
      ) {
        continue;
      }

      getPlayerForeheadPosZeroGC(p, _foreheadScratch);
      const standingForeheadY = 1.54 * ((p.heightM || 1.82) / 1.82) * PLAYER_HEIGHT_SCALE;
      const dForeheadXZ = Math.hypot(ball.pos.x - _foreheadScratch.x, ball.pos.z - _foreheadScratch.z);
      const vertGap = Math.abs(ball.pos.y - _foreheadScratch.y);
      const requiresJump = ball.pos.y > standingForeheadY + 0.14;
      const isCrossTarget = ball.targetReceiverId === p.id && ball.activePassType === ActionType.LOB_PASS;
      const pAttDir = getAttackDir(p.team);
      const inAttackBoxHeader =
        p.pos.x * pAttDir > PITCH_HALF_L - PENALTY_BOX_DEPTH - 2.5 &&
        Math.abs(p.pos.z) < PENALTY_BOX_WIDTH * 0.50;
      const inOwnBoxHeader =
        p.pos.x * pAttDir < -(PITCH_HALF_L - PENALTY_BOX_DEPTH - 2.5) &&
        Math.abs(p.pos.z) < PENALTY_BOX_WIDTH * 0.52;
      const nearestOppHdr = measureOpenSpaceAt(p.pos, p.team, players);
      const allowStoopingHeader = isCrossTarget || inAttackBoxHeader || inOwnBoxHeader;
      // Outside the boxes and uncontested, only head balls genuinely at true head height (>= 1.46 * H) so lower balls are controlled smoothly by chest/raised-foot
      if (!allowStoopingHeader && nearestOppHdr > 3.6 && ball.pos.y < p.pos.y + 1.46 * PLAYER_HEIGHT_SCALE) {
        continue;
      }
      // Physical 3D forehead-to-outer-ball contact window: requires the visual ball surface to genuinely meet the brow/forehead
      const visBallRHdr = BALL_RADIUS * BALL_VISUAL_SCALE;
      const dForehead3D = Math.hypot(dForeheadXZ, vertGap);
      const maxForeheadXZ =
        visBallRHdr + (isCrossTarget ? 0.19 : allowStoopingHeader ? 0.17 : 0.145) * PLAYER_WIDTH_SCALE;
      const maxForehead3D =
        visBallRHdr + (isCrossTarget ? 0.23 : allowStoopingHeader ? 0.20 : 0.175) * PLAYER_WIDTH_SCALE;
      const minHeaderWorldY = p.pos.y + (allowStoopingHeader ? 1.18 : 1.44) * PLAYER_HEIGHT_SCALE;
      const canContactForehead =
        dForeheadXZ <= maxForeheadXZ &&
        dForehead3D <= maxForehead3D &&
        vertGap <= (isCrossTarget ? 0.28 : allowStoopingHeader ? 0.23 : 0.19) * PLAYER_HEIGHT_SCALE &&
        ball.pos.y >= minHeaderWorldY &&
        ball.pos.y >= _foreheadScratch.y - (isCrossTarget ? 0.24 : allowStoopingHeader ? 0.20 : 0.15) * PLAYER_HEIGHT_SCALE &&
        (!requiresJump || p.pos.y >= 0.08);

      if (canContactForehead) {
        const duelScore =
          (0.75 - dForeheadXZ) * 4.5 +
          p.pos.y * 2.1 -
          vertGap * 1.25 +
          p.strength * 0.95 +
          (p.massKg - 75) * 0.02;
        if (duelScore > bestJumpScore) {
          bestJumpScore = duelScore;
          bestJumper = p;
        }
      }
    }

    if (bestJumper) {
      const dir = getAttackDir(bestJumper.team);
      const distToOppGoal = Math.hypot(dir * PITCH_HALF_L - bestJumper.pos.x, bestJumper.pos.z);
      const inOwnThird = bestJumper.pos.x * dir < -18;
      const jumperSpd = Math.hypot(bestJumper.vel.x, bestJumper.vel.z);
      const jProbeX = jumperSpd > 0.45 ? bestJumper.vel.x / jumperSpd : dir;
      const jProbeZ = jumperSpd > 0.45 ? bestJumper.vel.z / jumperSpd : 0;
      const openHeadSpace =
        distToOppGoal >= 22.0 &&
        !inOwnThird &&
        bestJumper.pos.y <= 0.22
          ? measureForwardDribbleSpaceZeroGC(bestJumper, jProbeX, jProbeZ, players, state, 16.0)
          : 0;
      if (openHeadSpace >= 2.8 && jProbeX * dir > -0.10) {
        // Short Head Control Cushion (~0.75..1.32m) by default; longer 1.45..2.05m knock-on ONLY on wide-open winger highways
        const liveHead = readLiveSkillsZeroGC(bestJumper);
        const ctrl01 = clamp(liveHead.effBallControlNorm, 0.2, 1.0);
        const pace01 = clamp(liveHead.effSpeedNorm, 0.2, 1.0);
        const isWideOpenWingerHighway =
          openHeadSpace >= 11.5 &&
          bestJumper.role === PlayerRole.WG &&
          bestJumper.isSprinting &&
          jProbeX * dir > 0.25;
        const knockDist = isWideOpenWingerHighway
          ? clamp(1.45 + ctrl01 * 0.35 + pace01 * 0.25, 1.45, 2.05)
          : clamp(0.75 + ctrl01 * 0.34 + pace01 * 0.23, 0.75, 1.32);
        const realRt = getOrCreateRealismRuntime(state);
        const slot = getPlayerSlot(bestJumper);
        const leadWorld = 0.34 * PLAYER_WIDTH_SCALE;
        const flightDur = clamp((0.26 + knockDist * 0.08) * HIT_CONTROL_EFFORT_SCALE, 0.30, 0.51);
        const fwdBallSpd = isWideOpenWingerHighway
          ? Math.max(jumperSpd + 1.15 + (knockDist - leadWorld) / 0.22, 6.8)
          : Math.max(jumperSpd + 0.55 + (knockDist - leadWorld) / 0.26, 4.0);

        // 100% Free Ballistic Head Cushion: impart one physical forehead cushion impulse and leave ball in free 6-DOF flight!
        ball.ownerId = null;
        ball.lastTouchTeam = bestJumper.team;
        ball.lastTouchPlayerId = bestJumper.id;
        ball.targetReceiverId = bestJumper.id;
        ball.stealImmunityTimer = 0.14;
        getPlayerForeheadPosZeroGC(bestJumper, _foreheadScratch);
        const visBallRCush = BALL_RADIUS * BALL_VISUAL_SCALE;
        const craniumSep = 0.095 * PLAYER_WIDTH_SCALE + visBallRCush;
        const cDx = ball.pos.x - _foreheadScratch.x;
        const cDz = ball.pos.z - _foreheadScratch.z;
        const cDistXZ = Math.hypot(cDx, cDz);
        if (cDistXZ < craniumSep) {
          const ux = cDistXZ > 1e-4 ? cDx / cDistXZ : jProbeX;
          const uz = cDistXZ > 1e-4 ? cDz / cDistXZ : jProbeZ;
          ball.pos.x = _foreheadScratch.x + ux * craniumSep;
          ball.pos.z = _foreheadScratch.z + uz * craniumSep;
        }
        setBootContactTargetZeroGC(
          realRt,
          bestJumper,
          ball.pos.x,
          ball.pos.y,
          ball.pos.z,
          1.0
        );
        ball.vel.x = jProbeX * fwdBallSpd;
        ball.vel.z = jProbeZ * fwdBallSpd;
        ball.vel.y = isWideOpenWingerHighway
          ? clamp(1.15 + ctrl01 * 0.30, 1.05, 1.55)
          : clamp(0.65 + ctrl01 * 0.25, 0.55, 1.05);
        ball.spin.x *= 0.35;
        ball.spin.y *= 0.35;
        ball.spin.z *= 0.35;
        predictAerialLandingPoint(ball);
        void flightDur;

        bestJumper.vel.x *= 0.92;
        bestJumper.vel.z *= 0.92;
        bestJumper.isSprinting = openHeadSpace >= 5.5 || bestJumper.isSprinting;
        bestJumper.trapTimer = 0;
        bestJumper.plantTimer = 0.04 * HIT_CONTROL_EFFORT_SCALE;
        bestJumper.headerTimer = 0.24 * HIT_CONTROL_EFFORT_SCALE;
        triggerPlayerAnim(bestJumper, PlayerAnimAction.HEADER, 0.42 * HIT_CONTROL_EFFORT_SCALE);
        realRt.knockOnTouchKind[slot] = 0;
        realRt.knockOnTouchTimer[slot] = 0;
        realRt.knockOnDesiredDist[slot] = knockDist;
        realRt.sprintLaunchTimer[slot] = Math.max(realRt.sprintLaunchTimer[slot], 0.55);
        onRefereeBallTouch(state, bestJumper, 'CONTROLLED_PLAY');
        if (bestJumper.team === TeamSide.HOME) {
          state.controlledPlayerId = bestJumper.id;
        }
        return;
      }

      if (distToOppGoal < 22.0) {
        // Variety in chest-to-stoop overlap band (1.12..1.25 * H): mix stooping headers with acrobatic volleys / chest-trap finishes
        const isLowStoopBand = ball.pos.y < bestJumper.pos.y + 1.25 * PLAYER_HEIGHT_SCALE;
        const liveHdr = readLiveSkillsZeroGC(bestJumper);
        const stoopCommitChance = clamp(
          0.48 + liveHdr.effStrengthNorm * 0.22 + (ball.targetReceiverId === bestJumper.id ? 0.14 : 0),
          0.45,
          0.84
        );
        if (!isLowStoopBand || getMatchRng(state).next() < stoopCommitChance) {
          let oppGk: PlayerState | undefined;
          for (let k = 0; k < players.length; k++) {
            if (players[k].team !== bestJumper.team && players[k].role === PlayerRole.GK) {
              oppGk = players[k];
              break;
            }
          }
          const cornerZ = oppGk
            ? (oppGk.pos.z >= 0 ? -0.78 : 0.78)
            : -Math.sign(bestJumper.pos.z || 1) * 0.65;
          const headerPower = clamp(0.76 + (22.0 - distToOppGoal) * 0.012, 0.74, 0.98);
          performHeaderAction(state, bestJumper, 'shot', dir, cornerZ, headerPower);
          return;
        }
      } else if (inOwnThird) {
        performHeaderAction(state, bestJumper, 'clear', dir, 0);
        return;
      } else {
        performHeaderAction(state, bestJumper, 'pass', dir, 0);
        return;
      }
    }
  }

  // 3. Outfield Ground / Chest-Height Traps & Body-Shield-Aware Close Challenges
  if (ball.ownerId === null) {
    const p = arbitrateLooseBallContactZeroGC(state);
    if (!p) return;

    const ballSpeed = Math.hypot(ball.vel.x, ball.vel.z);
    const relSpeed = Math.hypot(ball.vel.x - p.vel.x, ball.vel.y, ball.vel.z - p.vel.z);
    const incomingY = ball.pos.y;

    // 3a. AI First-Time One-Touch Strike / Volley / Cross / Pressured Clearance (without trapping first!)
    // Carefully gated to genuine attacking/clearance opportunities with skill-balanced variety so it NEVER creates tic-tac ping-pong!
    const isAiOutfield =
      p.role !== PlayerRole.GK &&
      (p.id !== state.controlledPlayerId || state.aiAutoPlayActive) &&
      ball.stealImmunityTimer <= 0 &&
      p.kickTimer <= 0;
    const attDirFirstCheck = getAttackDir(p.team);
    const inBoxFirstCheck =
      p.pos.x * attDirFirstCheck > PITCH_HALF_L - PENALTY_BOX_DEPTH - 2.0 &&
      Math.abs(p.pos.z) < PENALTY_BOX_WIDTH * 0.50;
    const isCrossOrCutbackCheck =
      ball.activePassType === ActionType.LOB_PASS ||
      ball.activePassType === ActionType.THROUGH_BALL ||
      (ball.lastTouchTeam === p.team && Math.abs(ball.vel.z) > 2.6);
    const maxVolleyWorldY =
      (inBoxFirstCheck && isCrossOrCutbackCheck ? 1.08 : 0.80) * PLAYER_HEIGHT_SCALE + p.pos.y;
    const visBallRFirst = BALL_RADIUS * BALL_VISUAL_SCALE;
    const lfSyncedFirst =
      Math.hypot(p.leftFootWorldPos.x - p.pos.x, p.leftFootWorldPos.z - p.pos.z) <
      1.35 * (PLAYER_WIDTH_SCALE / 0.98);
    const rfSyncedFirst =
      Math.hypot(p.rightFootWorldPos.x - p.pos.x, p.rightFootWorldPos.z - p.pos.z) <
      1.35 * (PLAYER_WIDTH_SCALE / 0.98);
    const isLowFirstStrike = incomingY <= 0.36 * PLAYER_HEIGHT_SCALE + p.pos.y;
    const dLiveBootFirst =
      lfSyncedFirst && rfSyncedFirst
        ? Math.min(
            Math.hypot(
              ball.pos.x - p.leftFootWorldPos.x,
              Math.max(0, incomingY - (p.leftFootWorldPos.y + 0.09)),
              ball.pos.z - p.leftFootWorldPos.z
            ),
            Math.hypot(
              ball.pos.x - p.rightFootWorldPos.x,
              Math.max(0, incomingY - (p.rightFootWorldPos.y + 0.09)),
              ball.pos.z - p.rightFootWorldPos.z
            )
          )
        : Math.hypot(ball.pos.x - p.pos.x, ball.pos.z - p.pos.z);
    const dHipVolley3D = Math.hypot(
      ball.pos.x - p.pos.x,
      Math.max(0, incomingY - (p.pos.y + 0.52 * PLAYER_HEIGHT_SCALE)),
      ball.pos.z - p.pos.z
    );
    const reachStepPassBonus =
      p.animAction === PlayerAnimAction.LIGHT_TACKLE ? 0.24 * PLAYER_WIDTH_SCALE : 0;
    const canBootPhysicallyStrikeFirstTime =
      !isBallAirborneOnBellyOrChestZeroGC(state, p) &&
      (isLowFirstStrike
        ? dLiveBootFirst <= visBallRFirst + 0.26 * PLAYER_WIDTH_SCALE + reachStepPassBonus
        : dHipVolley3D <= visBallRFirst + 0.54 * PLAYER_WIDTH_SCALE + reachStepPassBonus * 0.5);
    if (isAiOutfield && incomingY <= maxVolleyWorldY && canBootPhysicallyStrikeFirstTime) {
      const attDirFirst = attDirFirstCheck;
      const goalXFirst = attDirFirst * PITCH_HALF_L;
      const dxGoal = goalXFirst - p.pos.x;
      const dzGoal = -p.pos.z;
      const distGoal = Math.hypot(dxGoal, dzGoal) || 1;
      const inBoxFirst = inBoxFirstCheck;
      const facingGoalCos = (Math.cos(p.facing) * dxGoal + Math.sin(p.facing) * dzGoal) / distGoal;
      const liveFirst = readLiveSkillsZeroGC(p);
      const nearestOppFirst = measureOpenSpaceAt(p.pos, p.team, players);

      // 1) First-Time Finish / Volley / Overhead Bicycle Kick / Half-Volley (especially on crosses & cutbacks!)
      const isCrossOrCutback = isCrossOrCutbackCheck;
      const isAerialHeight = incomingY >= 0.28 * PLAYER_HEIGHT_SCALE;
      const canOverheadOrVolley =
        inBoxFirst && distGoal < 28.0 && isAerialHeight && isCrossOrCutback;
      const openRunwayFirst =
        !inBoxFirst && distGoal >= 28.5
          ? measureForwardDribbleSpaceZeroGC(p, dxGoal / distGoal, dzGoal / distGoal, players, state, 12.0)
          : 0;
      const canFirstTimeShoot =
        canOverheadOrVolley ||
        (inBoxFirst && distGoal < 26.5 && (facingGoalCos > 0.08 || isCrossOrCutback)) ||
        (distGoal < 31.0 &&
          facingGoalCos > 0.48 &&
          nearestOppFirst > 1.65 &&
          liveFirst.effFinishingNorm >= 0.64 &&
          (distGoal < 28.5 || openRunwayFirst < 4.5 || nearestOppFirst <= 2.4));
      const aiRtFirst = getOrCreateRuntime(state);
      const pSlotFirst = getPlayerSlot(p);
      const activePrePlanFirst =
        aiRtFirst.prePlanTimer22[pSlotFirst] > 0
          ? aiRtFirst.prePlanAction22[pSlotFirst]
          : PreReceptionPlan.NONE;
      const prePlanShotBonus = activePrePlanFirst === PreReceptionPlan.ONE_TOUCH_SHOT ? 0.30 : 0;

      if (canFirstTimeShoot) {
        const firstShotRng = getMatchRng(state);
        // Balanced variety: mix crisp first-time volleys/strikes with explosive first-touch finishes
        const triggerChance = inBoxFirst
          ? clamp(
              0.54 +
                liveFirst.effFinishingNorm * 0.22 +
                (isCrossOrCutback ? 0.16 : 0) +
                (isAerialHeight ? 0.12 : 0) +
                prePlanShotBonus,
              0.48,
              0.96
            )
          : clamp(0.32 + liveFirst.effFinishingNorm * 0.24 + prePlanShotBonus, 0.24, 0.84);
        if (firstShotRng.next() < triggerChance) {
          aiRtFirst.prePlanAction22[pSlotFirst] = PreReceptionPlan.NONE;
          aiRtFirst.prePlanTimer22[pSlotFirst] = 0;
          let oppGkFirst: PlayerState | undefined;
          for (let k = 0; k < players.length; k++) {
            if (players[k].team !== p.team && players[k].role === PlayerRole.GK) {
              oppGkFirst = players[k];
              break;
            }
          }
          const cornerSign = oppGkFirst
            ? (oppGkFirst.pos.z >= 0 ? -1 : 1)
            : (firstShotRng.next() < 0.5 ? 1 : -1);
          const aimZ = clamp(-p.pos.z * 0.20 + cornerSign * 0.46, -0.78, 0.78);
          const shotPower = clamp(0.68 + (distGoal / 32.0) * 0.26 + liveFirst.effFinishingNorm * 0.12, 0.64, 0.96);
          performBallAction(state, p, ActionType.SHOOT, attDirFirst, aimZ, shotPower);
          return;
        }
      }

      // 2) First-Time Whipped Flank Cross when wide runner receives inside final third with box teammates crashing!
      const isWideCrossZone =
        p.pos.x * attDirFirst > PITCH_HALF_L - 36.0 && Math.abs(p.pos.z) > 16.0;
      if (isWideCrossZone && nearestOppFirst < 4.2 && ball.lastTouchTeam === p.team) {
        let boxRunners = 0;
        for (let k = 0; k < players.length; k++) {
          const mate = players[k];
          if (mate.team !== p.team || mate.id === p.id || mate.role === PlayerRole.GK) continue;
          if (mate.pos.x * attDirFirst > PITCH_HALF_L - 28.0 && Math.abs(mate.pos.z) < 18.0) {
            boxRunners++;
          }
        }
        if (boxRunners >= 1 && getMatchRng(state).next() < 0.56) {
          const crossDirZ = -Math.sign(p.pos.z);
          performBallAction(state, p, ActionType.LOB_PASS, attDirFirst * 0.46, crossDirZ * 0.89, 0.64);
          return;
        }
      }

      // 3) First-Time Defensive Clearance under heavy emergency pressure inside deep own third
      if (
        p.pos.x * attDirFirst < -PITCH_HALF_L * 0.55 &&
        nearestOppFirst < 1.90 &&
        ball.lastTouchTeam !== p.team &&
        incomingY > 0.24 * PLAYER_HEIGHT_SCALE
      ) {
        performBallAction(state, p, ActionType.LOB_PASS, attDirFirst, Math.sign(p.pos.z || 1) * 0.34, 0.74);
        return;
      }

      // 4) Well-Grounded & Balanced First-Touch One-Touch Pass (LOW_PASS / THROUGH_BALL) when player is poised and able
      const isWellGroundedBalanced =
        p.pos.y <= 0.04 &&
        p.balance >= 0.62 &&
        p.stumbleTimer <= 0.02 &&
        p.stamina > 12 &&
        incomingY <= 0.36 * PLAYER_HEIGHT_SCALE &&
        ballSpeed <= 21.5 &&
        relSpeed <= 21.5;
      if (isWellGroundedBalanced && ball.lastTouchTeam === p.team) {
        const faceCosX = Math.cos(p.facing);
        const faceSinZ = Math.sin(p.facing);
        let bestOneTouchMate: PlayerState | null = null;
        let bestOneTouchScore = 0;
        let bestOneTouchThrough = false;

        for (let k = 0; k < players.length; k++) {
          const mate = players[k];
          if (
            mate.team !== p.team ||
            mate.id === p.id ||
            mate.role === PlayerRole.GK ||
            isPlayerSentOff(state, mate.id)
          ) {
            continue;
          }
          const mdx = mate.pos.x - p.pos.x;
          const mdz = mate.pos.z - p.pos.z;
          const mDist = Math.hypot(mdx, mdz);
          if (mDist < 6.0 || mDist > 24.5) continue;
          const uMx = mdx / mDist;
          const uMz = mdz / mDist;
          // Player must be facing or comfortably half-turned toward target for a balanced grounded first-touch pass
          const bodyAlign = faceCosX * uMx + faceSinZ * uMz;
          if (bodyAlign < 0.20) continue;
          const forwardProg = mdx * attDirFirst;
          if (forwardProg < -2.5) continue;

          // Quick lane openness check against opponents
          let laneClear = true;
          for (let j = 0; j < players.length; j++) {
            const opp = players[j];
            if (opp.team === p.team || isPlayerSentOff(state, opp.id)) continue;
            const ox = opp.pos.x - p.pos.x;
            const oz = opp.pos.z - p.pos.z;
            const proj = ox * uMx + oz * uMz;
            if (proj > 1.2 && proj < mDist - 1.0) {
              const perp = Math.abs(-ox * uMz + oz * uMx);
              if (perp < 1.55) {
                laneClear = false;
                break;
              }
            }
          }
          if (!laneClear) continue;

          const mateOpenSpace = measureOpenSpaceAt(mate.pos, mate.team, players);
          if (mateOpenSpace < 2.2) continue;
          const mateRunningForward = mate.vel.x * attDirFirst > 1.6 && forwardProg > 3.5;
          const score =
            bodyAlign * 1.4 +
            clamp(forwardProg / 14.0, -0.2, 1.3) +
            clamp(mateOpenSpace / 6.0, 0, 1.0) +
            (mateRunningForward ? 0.65 : 0);
          if (score > bestOneTouchScore) {
            bestOneTouchScore = score;
            bestOneTouchMate = mate;
            bestOneTouchThrough = mateRunningForward && mDist >= 9.0 && mateOpenSpace >= 3.2;
          }
        }

        const lastOneTouchClock = lastOneTouchPassClockMap.get(state) ?? -10;
        const oneTouchChainReady = state.stats.halfClockSeconds - lastOneTouchClock >= 1.15;
        const isPrePlannedOneTouch = activePrePlanFirst === PreReceptionPlan.ONE_TOUCH_PASS;
        const prePlannedTargetSlot = aiRtFirst.prePlanTargetSlot22[pSlotFirst];
        // If the receiver already spotted a clean target before arrival, verify & boost execution probability
        if (isPrePlannedOneTouch && prePlannedTargetSlot >= 0) {
          for (let k = 0; k < players.length; k++) {
            const pm = players[k];
            if (pm.team === p.team && getPlayerSlot(pm) === prePlannedTargetSlot && !isPlayerSentOff(state, pm.id)) {
              const mdx = pm.pos.x - p.pos.x;
              const mdz = pm.pos.z - p.pos.z;
              const mDist = Math.hypot(mdx, mdz);
              if (mDist >= 5.2 && mDist <= 28.0) {
                const bodyAlignPre =
                  (faceCosX * mdx + faceSinZ * mdz) / mDist;
                if (bodyAlignPre > 0.12) {
                  bestOneTouchMate = pm;
                  bestOneTouchScore = Math.max(bestOneTouchScore, 1.95);
                  bestOneTouchThrough = pm.vel.x * attDirFirst > 1.8 && mdx * attDirFirst > 4.0 && mDist >= 9.0;
                }
              }
              break;
            }
          }
        }
        if (oneTouchChainReady && bestOneTouchMate && bestOneTouchScore >= 1.66) {
          const underPress = nearestOppFirst < 4.5;
          const oneTouchProb = clamp(
            (underPress ? 0.30 : 0.13) +
              (liveFirst.effPassPrecision - 0.55) * 0.18 +
              (bestOneTouchThrough ? 0.08 : 0) +
              (isPrePlannedOneTouch ? 0.42 : 0),
            0.10,
            isPrePlannedOneTouch ? 0.88 : 0.58
          );
          if (getMatchRng(state).next() < oneTouchProb) {
            aiRtFirst.prePlanAction22[pSlotFirst] = PreReceptionPlan.NONE;
            aiRtFirst.prePlanTimer22[pSlotFirst] = 0;
            lastOneTouchPassClockMap.set(state, state.stats.halfClockSeconds);
            const leadT = bestOneTouchThrough ? 0.42 : 0.24;
            const aimX = bestOneTouchMate.pos.x + bestOneTouchMate.vel.x * leadT - p.pos.x;
            const aimZ = bestOneTouchMate.pos.z + bestOneTouchMate.vel.z * leadT - p.pos.z;
            const aimDist = Math.hypot(aimX, aimZ) || 1;
            const oneTouchPower = clamp(0.28 + (aimDist / 34.0) * 0.52, 0.28, 0.80);
            performBallAction(
              state,
              p,
              bestOneTouchThrough ? ActionType.THROUGH_BALL : ActionType.LOW_PASS,
              aimX / aimDist,
              aimZ / aimDist,
              oneTouchPower
            );
            return;
          }
        }
      }
    }

    // Task 7: Standing-still reflex & realistic control animation vs physical ball deflection
    const isTargeted = ball.targetReceiverId === p.id;
    const reflexEval = evaluateBallControlReflexZeroGC(
      p,
      ball,
      relSpeed,
      ballSpeed,
      incomingY,
      isTargeted,
      state
    );

    // Skill-scaled fast-pass trap threshold aligned with +15% faster general ball speed (BALL_SPEED_SCALE = 0.92)
    const liveTrap = readLiveSkillsZeroGC(p);
    const trapSkill = 0.68 + 0.30 * liveTrap.effBallControlNorm + 0.18 * clamp(p.stamina / 100, 0, 1);
    const maxCleanTrapSpd = 24.8 + liveTrap.effBallControlNorm * 7.2;
    const failedFastTrap =
      ballSpeed > maxCleanTrapSpd && relSpeed / 32.0 > trapSkill * 1.16 && p.role !== PlayerRole.GK;

    if ((!reflexEval.canControl || failedFastTrap) && p.role !== PlayerRole.GK) {
      // Only deflect when the outer visual ball actually contacts the unprepared player's body or boot!
      const visBallRDef = BALL_RADIUS * BALL_VISUAL_SCALE;
      const bRelX = ball.pos.x - p.pos.x;
      const bRelZ = ball.pos.z - p.pos.z;
      const bRelLen = Math.hypot(bRelX, bRelZ);
      const minBodySurf = PLAYER_RADIUS * 0.82 + visBallRDef;
      if (bRelLen > minBodySurf + 0.06 * PLAYER_WIDTH_SCALE && dLiveBootFirst > visBallRDef + 0.16 * PLAYER_WIDTH_SCALE) {
        return;
      }
      const rng = getMatchRng(state);
      const bVelLen = Math.hypot(ball.vel.x, ball.vel.z);
      let nx = bRelLen > 1e-4 ? bRelX / bRelLen : bVelLen > 1e-4 ? -ball.vel.x / bVelLen : Math.cos(p.facing);
      let nz = bRelLen > 1e-4 ? bRelZ / bRelLen : bVelLen > 1e-4 ? -ball.vel.z / bVelLen : Math.sin(p.facing);
      // Add subtle realistic surface-contour deflection angle so glancing strikes redirect naturally
      const jitterRad = rng.range(-0.26, 0.26);
      const cj = Math.cos(jitterRad);
      const sj = Math.sin(jitterRad);
      const jnx = nx * cj - nz * sj;
      const jnz = nx * sj + nz * cj;
      nx = jnx;
      nz = jnz;

      const rvx = ball.vel.x - p.vel.x;
      const rvz = ball.vel.z - p.vel.z;
      const vn = rvx * nx + rvz * nz;
      const eDef = reflexEval.deflectionRestitution;
      if (vn < 0) {
        const jn = -(1.0 + eDef) * vn;
        const vtx = rvx - vn * nx;
        const vtz = rvz - vn * nz;
        ball.vel.x = p.vel.x + vtx * 0.68 + nx * jn;
        ball.vel.z = p.vel.z + vtz * 0.68 + nz * jn;
      } else {
        ball.vel.x = ball.vel.x * -0.34 + p.vel.x * 0.55 + nx * (1.5 + ballSpeed * 0.16);
        ball.vel.z = ball.vel.z * -0.34 + p.vel.z * 0.55 + nz * (1.5 + ballSpeed * 0.16);
      }
      ball.vel.y =
        incomingY <= p.pos.y + BALL_RADIUS + 0.09
          ? clamp(Math.abs(ball.vel.y) * 0.25 + ballSpeed * 0.020, 0.04, 0.56)
          : clamp(ball.vel.y * 0.32 - 0.42, -2.1, 1.35);
      if (bRelLen < minBodySurf) {
        ball.pos.x = p.pos.x + nx * minBodySurf;
        ball.pos.z = p.pos.z + nz * minBodySurf;
      }
      ball.spin.y += rng.range(-7.5, 7.5);
      ball.lastTouchTeam = p.team;
      ball.lastTouchPlayerId = p.id;
      ball.targetReceiverId = null;
      ball.stealImmunityTimer = 0.20;
      p.tackleCooldown = 0.24;
      p.jostleImpulse = Math.max(p.jostleImpulse, clamp(ballSpeed * 0.042, 0.14, 0.55));
      injectCoMPerturbation(p, -nx * clamp(ballSpeed * 0.015, 0.04, 0.24), -nz * clamp(ballSpeed * 0.015, 0.04, 0.24));
      if (!reflexEval.isStandingStill || reflexEval.facingDot >= 0.2) {
        p.trapTimer = 0.24 * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE;
        triggerPlayerAnim(p, PlayerAnimAction.TRAP, 0.26 * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE);
      }
      sounds.bodyThud = true;
      sounds.kickLight = true;
      // Deflection does NOT reset Law 11 offside latch
      onRefereeBallTouch(state, p, 'OPPONENT_DEFLECTION');
      return;
    }

    const hScale = PLAYER_HEIGHT_SCALE;
    const relHeightY = Math.max(0, incomingY - p.pos.y);
    const dBallXZCtrl = Math.hypot(ball.pos.x - p.pos.x, ball.pos.z - p.pos.z);

    // Band 3 Active Cushioned Header Control (>= 1.44 * H): forehead actively absorbs and guides high balls cleanly downward into play
    if (relHeightY >= 1.44 * hScale && p.role !== PlayerRole.GK) {
      const hdrRt = getOrCreateRealismRuntime(state);
      const hdrSlot = getPlayerSlot(p);
      const liveHdr = readLiveSkillsZeroGC(p);
      const ctrlHdr01 = clamp(liveHdr.effBallControlNorm, 0.25, 1.0);
      const hdrAttDir = getAttackDir(p.team);
      const pSpdHdr = Math.hypot(p.vel.x, p.vel.z);
      const hDirX = pSpdHdr > 0.45 ? p.vel.x / pSpdHdr : Math.cos(p.facing);
      const hDirZ = pSpdHdr > 0.45 ? p.vel.z / pSpdHdr : Math.sin(p.facing);
      const guideX = hDirX * 0.72 + hdrAttDir * 0.28;
      const guideZ = hDirZ * 0.72;
      const gLen = Math.hypot(guideX, guideZ) || 1;
      const uGx = guideX / gLen;
      const uGz = guideZ / gLen;

      const hdrDur = 0.28 * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE;
      p.headerTimer = 0.24 * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE;
      p.trapTimer = 0.14;
      p.scanTimer = 0;
      p.callForBallTimer = 0;
      triggerPlayerAnim(p, PlayerAnimAction.HEADER, hdrDur);

      getPlayerForeheadPosZeroGC(p, _foreheadScratch);
      const craniumSep = 0.105 * PLAYER_WIDTH_SCALE + BALL_RADIUS * BALL_VISUAL_SCALE;
      ball.pos.x = _foreheadScratch.x + uGx * craniumSep;
      ball.pos.z = _foreheadScratch.z + uGz * craniumSep;
      const cushionSpd = clamp(1.35 + (1.0 - ctrlHdr01) * 0.65 + pSpdHdr * 0.65, 1.15, 4.6);
      ball.vel.x = uGx * cushionSpd;
      ball.vel.y = clamp(-1.45 - Math.max(0, ball.vel.y) * 0.12, -2.35, -0.95);
      ball.vel.z = uGz * cushionSpd;
      ball.spin.x *= 0.24;
      ball.spin.y *= 0.24;
      ball.spin.z *= 0.24;
      ball.ownerId = null;
      ball.lastTouchTeam = p.team;
      ball.lastTouchPlayerId = p.id;
      ball.targetReceiverId = p.id;
      ball.stealImmunityTimer = 0.14;
      predictAerialLandingPoint(ball);

      if (hdrSlot >= 0) {
        hdrRt.aerialPrepBand22[hdrSlot] = 0;
        hdrRt.aerialPrepTimer22[hdrSlot] = 0;
        hdrRt.touchSensitivityPulse22[hdrSlot] = 1.0;
      }
      recordBallImpactNormal(hdrRt, uGx, -0.45, uGz, clamp(0.11 + relSpeed * 0.009, 0.11, 0.22));
      pushVfxEventZeroGC(hdrRt, VfxKind.MIST, ball.pos.x, ball.pos.y, ball.pos.z, uGx * 1.4, -0.8, uGz * 1.4, 0.72);
      pushKineticPitchEventZeroGC(hdrRt, KineticPitchVfxKind.RESET_RING, p.pos.x, p.pos.z, p.facing, 0.76, 0.28, 0x38bdf8);
      sounds.headerThud = true;
      onRefereeBallTouch(state, p, 'CONTROLLED_PLAY');
      if (p.team === TeamSide.HOME) {
        state.controlledPlayerId = p.id;
      }
      return;
    }

    // Calibrated anatomical height zones for PLAYER_HEIGHT_SCALE (1.82m athlete):
    //   0.21..0.72 * H = raised-foot cushion (accepts rising or falling bouncing balls up to 6.0 m/s)
    //   0.72..0.85 * H = thigh cushion
    //   0.85..1.44 * H = sternum chest cushion
    const preferRaisedFootControl =
      relHeightY >= 0.21 * hScale &&
      relHeightY <= 0.72 * hScale &&
      ball.vel.y <= 6.0 &&
      (ball.lastTouchTeam !== p.team ||
        dBallXZCtrl > 0.30 ||
        relHeightY <= 0.56 * hScale ||
        liveTrap.effBallControlNorm >= 0.50);
    p.trapStyle =
      relHeightY >= 0.85 * hScale
        ? 'chest'
        : preferRaisedFootControl
          ? 'foot'
          : relHeightY >= 0.50 * hScale
            ? 'thigh'
            : 'foot';

    const recoil = computeFirstTouchRecoilZeroGC(state, p, ball, incomingY, ballSpeed, relSpeed);
    const receiverSpeed = Math.hypot(p.vel.x, p.vel.z);
    const attDir = getAttackDir(p.team);
    const probeDirX = receiverSpeed > 0.45 ? p.vel.x / receiverSpeed : attDir;
    const probeDirZ = receiverSpeed > 0.45 ? p.vel.z / receiverSpeed : 0;
    const openGroundRunway =
      p.role !== PlayerRole.GK
        ? measureForwardDribbleSpaceZeroGC(p, probeDirX, probeDirZ, players, state, 16.0)
        : 0;
    const isForwardMovingAttack = probeDirX * attDir > 0.12 || openGroundRunway >= 6.5;
    const ballVelAlongMove = ball.vel.x * probeDirX + ball.vel.z * probeDirZ;
    const isLongOrThroughAerial =
      ball.activePassType === ActionType.LOB_PASS ||
      ball.activePassType === ActionType.THROUGH_BALL ||
      p.tacticalIntent === TacticalIntent.RUN_THROUGH;
    // Allow direct on-the-run aerial knock-on for Standing Chest, Short Head, or Raised-Foot into genuine open runway
    const isAllowedAerialKnockPosture =
      relHeightY < 0.86 * hScale ? p.pos.y <= 0.34 : p.pos.y <= 0.08;
    const canDirectAerialKnockOn =
      p.role !== PlayerRole.GK &&
      isAllowedAerialKnockPosture &&
      p.stamina > 8 &&
      ball.vel.y <= 3.8 &&
      relHeightY >= 0.42 * hScale &&
      relHeightY <= 1.24 * hScale &&
      openGroundRunway >= 6.4 &&
      isForwardMovingAttack &&
      (p.isSprinting || receiverSpeed >= 3.0 || (p.role === PlayerRole.WG && openGroundRunway >= 7.2)) &&
      (isLongOrThroughAerial || (openGroundRunway >= 7.8 && ballVelAlongMove >= -2.0)) &&
      relSpeed < 21.0;

    // Active directional touch-into-space intent from live movement input, AI pre-reception plan, or running heading
    const touchRt = getOrCreateRealismRuntime(state);
    const touchSlot = getPlayerSlot(p);
    const touchDirBase = touchSlot * 2;
    const desiredInX = touchRt.prevTargetDirXZ[touchDirBase];
    const desiredInZ = touchRt.prevTargetDirXZ[touchDirBase + 1];
    const hasTouchInputDir = desiredInX * desiredInX + desiredInZ * desiredInZ > 0.25;
    const aiRtTouch = getOrCreateRuntime(state);
    const hasAiPrePlanTurn =
      p.role !== PlayerRole.GK &&
      (p.id !== state.controlledPlayerId || state.aiAutoPlayActive) &&
      aiRtTouch.prePlanTimer22[touchSlot] > 0 &&
      (aiRtTouch.prePlanAction22[touchSlot] === PreReceptionPlan.TURN_INTO_SPACE ||
        aiRtTouch.prePlanAction22[touchSlot] === PreReceptionPlan.HOLD_AND_SCAN);
    const prePlanDirX = hasAiPrePlanTurn ? Math.cos(aiRtTouch.prePlanYaw22[touchSlot]) : 0;
    const prePlanDirZ = hasAiPrePlanTurn ? Math.sin(aiRtTouch.prePlanYaw22[touchSlot]) : 0;
    const touchDirX = hasTouchInputDir
      ? desiredInX
      : hasAiPrePlanTurn
        ? prePlanDirX
        : receiverSpeed > 0.35
          ? p.vel.x / receiverSpeed
          : Math.cos(p.pelvisYaw);
    const touchDirZ = hasTouchInputDir
      ? desiredInZ
      : hasAiPrePlanTurn
        ? prePlanDirZ
        : receiverSpeed > 0.35
          ? p.vel.z / receiverSpeed
          : Math.sin(p.pelvisYaw);
    if (hasTouchInputDir || hasAiPrePlanTurn) {
      touchRt.pelvisWhipLeadYaw[touchSlot] = Math.atan2(touchDirZ, touchDirX);
      touchRt.pelvisWhipTimer[touchSlot] = Math.max(touchRt.pelvisWhipTimer[touchSlot], 0.14);
    }

    // Crisp ground passes flow smoothly into a quick stride cushion ONLY when actively moving (not frozen standing still!)
    const canGentleLowStrideTouch =
      !reflexEval.needsControlAnim &&
      incomingY < 0.30 * hScale &&
      relSpeed < 15.5 &&
      ballSpeed < 16.5 &&
      p.pos.y <= 0.04 &&
      p.role !== PlayerRole.GK &&
      p.stamina > 8;

    // Directional chest cushion exit vector: take the ball off the chest into stride / away from pressure
    let chestDirX = probeDirX;
    let chestDirZ = probeDirZ;
    if (p.trapStyle === 'chest') {
      let awayX = attDir * 0.85;
      let awayZ = -p.pos.z * 0.012;
      for (let k = 0; k < players.length; k++) {
        const opp = players[k];
        if (opp.team === p.team || isPlayerSentOff(state, opp.id)) continue;
        const odx = p.pos.x - opp.pos.x;
        const odz = p.pos.z - opp.pos.z;
        const od = Math.hypot(odx, odz);
        if (od > 0.05 && od < 4.5) {
          const w = (4.5 - od) / (4.5 * od);
          awayX += odx * w * 1.1;
          awayZ += odz * w * 1.1;
        }
      }
      if (receiverSpeed > 0.65) {
        awayX = awayX * 0.35 + (p.vel.x / receiverSpeed) * 0.95;
        awayZ = awayZ * 0.35 + (p.vel.z / receiverSpeed) * 0.95;
      }
      const cLen = Math.hypot(awayX, awayZ);
      if (cLen > 1e-4) {
        chestDirX = awayX / cLen;
        chestDirZ = awayZ / cLen;
      }
    }

    const jumpLandingPenalty = p.pos.y > 0.08 ? clamp(p.pos.y * 0.24, 0.04, 0.22) : 0;
    const liveReceptionSkill = readLiveSkillsZeroGC(p);
    const recvCtrl01 = clamp(liveReceptionSkill.effBallControlNorm, 0, 1);
    const recvSk = p.skills;
    const recvExplosive01 = clamp(
      recvCtrl01 * 0.56 +
        (recvSk ? clamp(((recvSk.agility ?? 75) - 1) / 98, 0, 1) : 0.72) * 0.24 +
        (recvSk ? clamp(((recvSk.acceleration ?? recvSk.speed ?? 75) - 1) / 98, 0, 1) : 0.72) * 0.20,
      0,
      1
    );

    const isSelfRecollect =
      ball.lastTouchPlayerId === p.id &&
      relHeightY < 0.28 * hScale &&
      p.pos.y <= 0.06 &&
      p.role !== PlayerRole.GK;

    // Rough & fluid stride first touch for through balls & forward passes into stride (ZERO trap stall / stuck loop!)
    const isThroughBallReception =
      ball.activePassType === ActionType.THROUGH_BALL ||
      (ball.lastTouchTeam === p.team &&
        ball.lastTouchPlayerId !== p.id &&
        ballVelAlongMove > 1.35 &&
        (p.isSprinting || receiverSpeed >= 1.55));
    const canRoughThroughStrideTouch =
      !reflexEval.needsControlAnim &&
      p.role !== PlayerRole.GK &&
      p.pos.y <= 0.06 &&
      relHeightY < 0.21 * hScale &&
      p.stamina > 5 &&
      (isSelfRecollect || (isThroughBallReception && (receiverSpeed >= 1.15 || p.isSprinting)));

    const isSprintingOntoBall =
      p.role !== PlayerRole.GK &&
      p.pos.y <= 0.08 &&
      incomingY <= p.pos.y + 0.36 * hScale &&
      ballSpeed <= 24.5 + recvCtrl01 * 9.5 &&
      p.stamina > 5 &&
      (p.isSprinting || receiverSpeed >= 2.7);

    const canExplosiveOpenStridePickup =
      isSprintingOntoBall ||
      (!reflexEval.needsControlAnim &&
        relHeightY < 0.24 * hScale &&
        ballSpeed <= 15.8 + recvCtrl01 * 12.2 &&
        p.pos.y <= 0.04 &&
        p.role !== PlayerRole.GK &&
        p.stamina > 8 &&
        p.isSprinting &&
        receiverSpeed >= 2.4 &&
        openGroundRunway >= 3.8);

    let isRoughThroughTouchApplied = false;
    let isRaisedFootControl = false;

    if (canDirectAerialKnockOn) {
      // Situation- & skill-moderated on-the-run aerial control (Standing Chest, Raised-Foot, Thigh, or Head Cushion)
      const liveKnock = readLiveSkillsZeroGC(p);
      const ctrl01 = clamp(liveKnock.effBallControlNorm, 0.2, 1.0);
      const pace01 = clamp(liveKnock.effSpeedNorm, 0.2, 1.0);
      const realRt = getOrCreateRealismRuntime(state);
      const slot = getPlayerSlot(p);

      let knockKind = 1; // 1=foot, 2=thigh, 3=chest, 4=head
      let knockDist = 1.35;
      let knockVelY = 0.15;
      let animAct = PlayerAnimAction.TRAP;
      let animDur = 0.26;
      let trapStyleChoice: 'foot' | 'thigh' | 'chest' = 'foot';

      if (relHeightY >= 1.05 * hScale) {
        knockKind = 4;
        const isWideOpenWingerHighway =
          openGroundRunway >= 11.5 && p.role === PlayerRole.WG && p.isSprinting;
        knockDist = isWideOpenWingerHighway
          ? clamp(1.40 + ctrl01 * 0.32 + pace01 * 0.24, 1.40, 1.95)
          : clamp(0.75 + ctrl01 * 0.34 + pace01 * 0.23, 0.75, 1.32);
        knockVelY = clamp(0.65 + ctrl01 * 0.22, 0.55, 1.05);
        animAct = PlayerAnimAction.HEADER;
        animDur = 0.30 * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE;
        p.headerTimer = 0.20 * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE;
      } else if (relHeightY >= 0.78 * hScale) {
        // Standing Chest knock-on into stride
        knockKind = 3;
        knockDist = clamp(0.95 + ctrl01 * 0.40 + pace01 * 0.30, 0.95, 1.65);
        knockVelY = clamp(0.85 + (1.0 - ctrl01) * 0.28, 0.75, 1.30);
        trapStyleChoice = 'chest';
        animDur = 0.26 * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE;
      } else if (relHeightY >= 0.52 * hScale) {
        knockKind = 2;
        knockDist = clamp(0.90 + ctrl01 * 0.38 + pace01 * 0.28, 0.90, 1.55);
        knockVelY = clamp(0.72 + (1.0 - ctrl01) * 0.25, 0.60, 1.15);
        trapStyleChoice = 'thigh';
        animDur = 0.25 * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE;
      } else {
        // Raised-Foot cushion knock-on cleanly down onto the turf into open stride
        knockKind = 1;
        knockDist = clamp(1.10 + ctrl01 * 0.48 + pace01 * 0.36, 1.10, 1.95);
        knockVelY = clamp(Math.min(ball.vel.y * 0.14, 0.15) - 0.95, -2.4, 0.12);
        trapStyleChoice = 'foot';
        animDur = 0.22 * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE;
        const faceX = Math.cos(p.facing);
        const faceZ = Math.sin(p.facing);
        const sideCross = faceX * (ball.pos.z - p.pos.z) - faceZ * (ball.pos.x - p.pos.x);
        realRt.raisedFootHeight22[slot] = clamp(relHeightY, 0.21 * hScale, 0.78 * hScale);
        realRt.raisedFootTimer22[slot] = clamp(0.22 + (relHeightY / hScale) * 0.20, 0.22, 0.34);
        realRt.raisedFootSide22[slot] = sideCross >= 0 ? 1 : -1;
      }

      const kDirX = knockKind === 3 ? chestDirX : probeDirX;
      const kDirZ = knockKind === 3 ? chestDirZ : probeDirZ;
      const keepSpd = clamp(0.91 + ctrl01 * 0.07, 0.89, 0.98);
      const nextCarrierSpd = Math.max(receiverSpeed * keepSpd, 4.1);
      p.vel.x = kDirX * nextCarrierSpd;
      p.vel.z = kDirZ * nextCarrierSpd;
      p.isSprinting = true;
      p.trapStyle = trapStyleChoice;
      p.trapTimer = 0;
      p.plantTimer = 0.036 * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE;
      p.scanTimer = 0;
      triggerPlayerAnim(p, animAct, animDur);

      const leadStart =
        (knockKind === 1 ? 0.42 : knockKind === 4 ? 0.28 : knockKind === 3 ? 0.32 : 0.36) *
        PLAYER_WIDTH_SCALE;
      const knockDur = clamp(
        (0.26 + knockDist * 0.075) * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE,
        0.24,
        0.40
      );
      const ballFwdSpd =
        knockKind === 4 && knockDist <= 1.35
          ? Math.max(nextCarrierSpd + 0.65 + (knockDist - leadStart) / 0.25, 4.8)
          : Math.max(nextCarrierSpd + 1.15 + (knockDist - leadStart) / 0.22, 6.4);

      // 100% Free Ballistic Aerial Knock-On: apply one crisp directional cushion impulse at the outer anatomical surface
      // and leave ball.ownerId = null so the ball flies freely under 6-DOF gravity onto the grass runway ahead!
      ball.ownerId = null;
      ball.lastTouchTeam = p.team;
      ball.lastTouchPlayerId = p.id;
      ball.targetReceiverId = p.id;
      ball.stealImmunityTimer = 0.14;
      const visBallRKnock = BALL_RADIUS * BALL_VISUAL_SCALE;
      if (knockKind === 4) {
        getPlayerForeheadPosZeroGC(p, _foreheadScratch);
        const craniumSep = 0.095 * PLAYER_WIDTH_SCALE + visBallRKnock;
        const fDx = ball.pos.x - _foreheadScratch.x;
        const fDz = ball.pos.z - _foreheadScratch.z;
        const fDist = Math.hypot(fDx, fDz);
        if (fDist < craniumSep) {
          const ux = fDist > 1e-4 ? fDx / fDist : kDirX;
          const uz = fDist > 1e-4 ? fDz / fDist : kDirZ;
          ball.pos.x = _foreheadScratch.x + ux * craniumSep;
          ball.pos.z = _foreheadScratch.z + uz * craniumSep;
        }
        setBootContactTargetZeroGC(realRt, p, ball.pos.x, ball.pos.y, ball.pos.z, 1.0);
      } else {
        const minSurfClear =
          (knockKind === 3 ? 0.22 : 0.24) * PLAYER_WIDTH_SCALE + visBallRKnock;
        const rxK = ball.pos.x - p.pos.x;
        const rzK = ball.pos.z - p.pos.z;
        const rdK = Math.hypot(rxK, rzK);
        if (rdK < minSurfClear) {
          const ux = rdK > 1e-4 ? rxK / rdK : kDirX;
          const uz = rdK > 1e-4 ? rzK / rdK : kDirZ;
          ball.pos.x = p.pos.x + ux * minSurfClear;
          ball.pos.z = p.pos.z + uz * minSurfClear;
        }
        if (knockKind === 1) {
          const toBxK = ball.pos.x - p.pos.x;
          const toBzK = ball.pos.z - p.pos.z;
          const toBLenK = Math.hypot(toBxK, toBzK) || 1;
          const bootBack = visBallRKnock + 0.068 * PLAYER_WIDTH_SCALE;
          setBootContactTargetZeroGC(
            realRt,
            p,
            ball.pos.x - (toBxK / toBLenK) * bootBack,
            Math.max(0.14, ball.pos.y - BALL_RADIUS * 0.62),
            ball.pos.z - (toBzK / toBLenK) * bootBack,
            1.0
          );
        }
      }
      ball.vel = {
        x: kDirX * ballFwdSpd,
        y: knockKind === 3 || knockKind === 2 ? clamp(knockVelY - 1.35, -1.25, 0.20) : knockVelY,
        z: kDirZ * ballFwdSpd,
      };
      ball.spin.x *= 0.30;
      ball.spin.y *= 0.30;
      ball.spin.z *= 0.30;
      predictAerialLandingPoint(ball);
      void knockDur;
      realRt.knockOnTouchKind[slot] = 0;
      realRt.knockOnTouchTimer[slot] = 0;
      realRt.knockOnDesiredDist[slot] = knockDist;
      realRt.aerialPrepBand22[slot] = 0;
      realRt.aerialPrepTimer22[slot] = 0;
      realRt.touchSensitivityPulse22[slot] = 1.0;
      realRt.sprintLaunchTimer[slot] = Math.max(realRt.sprintLaunchTimer[slot], 0.62);
      recordBallImpactNormal(realRt, kDirX, knockKind === 4 ? -0.3 : 0.2, kDirZ, clamp(0.11 + relSpeed * 0.008, 0.11, 0.21));
      pushVfxEventZeroGC(realRt, VfxKind.MIST, ball.pos.x, ball.pos.y, ball.pos.z, kDirX * 1.4, -0.4, kDirZ * 1.4, 0.64);
      pushKineticPitchEventZeroGC(realRt, KineticPitchVfxKind.RESET_RING, p.pos.x, p.pos.z, p.facing, 0.72, 0.26, 0x38bdf8);
      p.callForBallTimer = 0;
      onRefereeBallTouch(state, p, 'CONTROLLED_PLAY');
      if (p.team === TeamSide.HOME) {
        state.controlledPlayerId = p.id;
      }
      return;
    } else if (isSprintingOntoBall) {
      // Super-accurate & fast sprint-onto-ball pickup: ZERO trap/plant stall, explosive post-control burst, instant stride control!
      p.trapStyle = 'foot';
      p.trapTimer = 0;
      p.plantTimer = 0;
      p.scanTimer = 0;
      touchRt.poseLockTimer[touchSlot] = 0;
      touchRt.dribbleTouchCooldown = Math.max(touchRt.dribbleTouchCooldown, 0.105);
      touchRt.smoothLocomotionStage22[touchSlot] = Math.max(
        touchRt.smoothLocomotionStage22[touchSlot],
        p.isSprinting ? 6.2 : 5.0
      );
      const sprintKeep = clamp(0.99 + recvExplosive01 * 0.035, 0.98, 1.03);
      if ((hasTouchInputDir || hasAiPrePlanTurn) && receiverSpeed > 0.45) {
        const carrySpd = Math.max(receiverSpeed * sprintKeep, (p.isSprinting ? 4.8 : 3.6) + recvExplosive01 * 0.95);
        p.vel.x = p.vel.x * 0.30 + touchDirX * carrySpd * 0.70;
        p.vel.z = p.vel.z * 0.30 + touchDirZ * carrySpd * 0.70;
      } else {
        p.vel.x *= sprintKeep;
        p.vel.z *= sprintKeep;
      }
      touchRt.sprintLaunchTimer[touchSlot] = Math.max(
        touchRt.sprintLaunchTimer[touchSlot],
        0.86 + recvExplosive01 * 0.24
      );
      if (p.id !== state.controlledPlayerId) {
        p.aiDecisionTimer = Math.min(p.aiDecisionTimer, 0.025);
      }
    } else if (canRoughThroughStrideTouch) {
      // Through-ball & in-stride rough fluid first touch: ZERO freeze/trap-lock, preserves natural stride momentum!
      isRoughThroughTouchApplied = !isSelfRecollect;
      p.trapStyle = 'foot';
      p.trapTimer = 0;
      p.plantTimer = 0;
      p.scanTimer = 0;
      touchRt.poseLockTimer[touchSlot] = 0;
      touchRt.smoothLocomotionStage22[touchSlot] = Math.max(
        touchRt.smoothLocomotionStage22[touchSlot],
        p.isSprinting ? 6.1 : 4.9
      );
      const keepMom = clamp(0.98 + recvCtrl01 * 0.04, 0.97, 1.02);
      if (hasTouchInputDir && receiverSpeed > 0.65) {
        const carrySpd = Math.max(receiverSpeed * keepMom, 4.0 + recvExplosive01 * 0.85);
        p.vel.x = p.vel.x * 0.45 + touchDirX * carrySpd * 0.55;
        p.vel.z = p.vel.z * 0.45 + touchDirZ * carrySpd * 0.55;
      } else {
        p.vel.x *= keepMom;
        p.vel.z *= keepMom;
      }
      if (!isSelfRecollect) {
        touchRt.knockOnSurgeTimer[touchSlot] = Math.max(touchRt.knockOnSurgeTimer[touchSlot], 0.56);
        touchRt.sprintLaunchTimer[touchSlot] = Math.max(touchRt.sprintLaunchTimer[touchSlot], 0.82);
      }
      if (p.id !== state.controlledPlayerId) {
        const nearOppRough = measureOpenSpaceAt(p.pos, p.team, players);
        p.aiDecisionTimer = nearOppRough > 3.2 ? Math.max(p.aiDecisionTimer, 0.45) : Math.max(p.aiDecisionTimer, 0.16);
      }
    } else if (canExplosiveOpenStridePickup) {
      // Sprinting full-tilt into wide open grass on a low pass -> silky zero-stutter stride pickup into sprint!
      p.trapTimer = 0;
      p.plantTimer = 0;
      p.scanTimer = 0;
      touchRt.smoothLocomotionStage22[touchSlot] = Math.max(touchRt.smoothLocomotionStage22[touchSlot], 6.2);
      const burstScale = recvExplosive01 >= 0.72 ? clamp(recoil.absorbKeep, 0.99, 1.02) : clamp(recoil.absorbKeep, 0.95, 1.0);
      if (hasTouchInputDir && receiverSpeed > 0.8) {
        const carrySpd = Math.max(receiverSpeed * burstScale, 4.6 + recvExplosive01 * 0.85);
        p.vel.x = p.vel.x * 0.45 + touchDirX * carrySpd * 0.55;
        p.vel.z = p.vel.z * 0.45 + touchDirZ * carrySpd * 0.55;
      } else {
        p.vel.x *= burstScale;
        p.vel.z *= burstScale;
      }
      touchRt.poseLockTimer[touchSlot] = 0;
      touchRt.sprintLaunchTimer[touchSlot] = Math.max(touchRt.sprintLaunchTimer[touchSlot], 0.86 + recvExplosive01 * 0.24);
    } else if (canGentleLowStrideTouch) {
      // Skill-differentiated crisp first-touch cushion: elite technical controllers explode immediately into stride/sprint
      const skillTrapMult = clamp(1.06 - recvExplosive01 * 0.76, 0.26, 1.06);
      const quickTrap = clamp(
        (0.012 + (relSpeed / 36.0) * 0.024) * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE * skillTrapMult,
        0.004,
        0.024
      );
      p.trapTimer = quickTrap;
      p.plantTimer = quickTrap * 0.25;
      p.scanTimer = 0;
      touchRt.smoothLocomotionStage22[touchSlot] = Math.max(
        touchRt.smoothLocomotionStage22[touchSlot],
        p.isSprinting ? 5.9 : 4.8
      );
      const maxGentleKeep = recvExplosive01 >= 0.68 ? 1.03 : 0.99;
      const keep = clamp(
        recoil.absorbKeep * 0.56 + clamp(0.97 - (relSpeed / 38.0) * 0.045 + (recvExplosive01 - 0.50) * 0.16, 0.88, maxGentleKeep) * 0.44,
        0.88,
        maxGentleKeep
      );
      if (hasTouchInputDir) {
        const carrySpd = Math.max(receiverSpeed * keep, (p.isSprinting ? 4.4 : 3.5) + recvExplosive01 * 0.72);
        p.vel.x = p.vel.x * 0.42 + touchDirX * carrySpd * 0.58 + ball.vel.x * 0.025;
        p.vel.z = p.vel.z * 0.42 + touchDirZ * carrySpd * 0.58 + ball.vel.z * 0.025;
      } else {
        p.vel.x = p.vel.x * keep + ball.vel.x * 0.025;
        p.vel.z = p.vel.z * keep + ball.vel.z * 0.025;
      }
      touchRt.poseLockTimer[touchSlot] = 0;
      touchRt.sprintLaunchTimer[touchSlot] = Math.max(touchRt.sprintLaunchTimer[touchSlot], 0.86 + recvExplosive01 * 0.24);
    } else if (p.trapStyle === 'chest') {
      // Differentiated Chest Control with 15% faster first touch & transition into stride
      const isJumpingChest = p.pos.y > 0.08;

      if (isJumpingChest) {
        const trapDur = clamp(
          (recoil.trapDur + jumpLandingPenalty + 0.04) * 0.65 * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE,
          0.085,
          0.21
        );
        p.trapTimer = trapDur;
        p.plantTimer = clamp(
          (Math.max(0.10, trapDur * 0.65) + jumpLandingPenalty * 0.40) * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE,
          0.085,
          0.195
        );
        triggerPlayerAnim(
          p,
          PlayerAnimAction.TRAP,
          (trapDur + 0.032) * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE
        );
        const chestKeep = clamp(recoil.absorbKeep * 0.83, 0.50, 0.79);
        p.vel.x = p.vel.x * chestKeep + ball.vel.x * 0.04;
        p.vel.z = p.vel.z * chestKeep + ball.vel.z * 0.04;
      } else {
        // Standing Chest Control: crisp 15% faster cushioning and acceleration into stride
        const trapDur = clamp(
          recoil.trapDur * 0.68 * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE,
          0.049,
          0.123
        );
        p.trapTimer = trapDur;
        triggerPlayerAnim(
          p,
          PlayerAnimAction.TRAP,
          (trapDur + 0.020) * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE
        );

        const wantsDirectionalChestStride =
          p.isSprinting ||
          receiverSpeed > 2.6 ||
          p.tacticalIntent === TacticalIntent.RUN_THROUGH ||
          p.tacticalIntent === TacticalIntent.OVERLAP_RUN;

        if (wantsDirectionalChestStride) {
          p.plantTimer = clamp(trapDur * 0.42, 0.034, 0.075);
          const carrySpd = Math.max(receiverSpeed * recoil.absorbKeep * 0.99, 3.85);
          p.vel.x = chestDirX * carrySpd + ball.vel.x * 0.04;
          p.vel.z = chestDirZ * carrySpd + ball.vel.z * 0.04;
        } else {
          p.plantTimer = clamp(Math.max(0.205, recoil.trapDur * 0.72), 0.205, 0.26);
          const chestKeep = clamp(recoil.absorbKeep * 0.78, 0.46, 0.73);
          p.vel.x = p.vel.x * chestKeep + ball.vel.x * 0.04;
          p.vel.z = p.vel.z * chestKeep + ball.vel.z * 0.04;
        }
        touchRt.sprintLaunchTimer[touchSlot] = Math.max(touchRt.sprintLaunchTimer[touchSlot], 0.74);
      }

      if (p.id !== state.controlledPlayerId) {
        p.scanTimer = 0;
        p.aiDecisionTimer = Math.min(p.aiDecisionTimer, 0.010);
      }
    } else {
      // Foot / Thigh First-Touch Control — calibrated raised-foot air control & smooth transition into stride
      const isJumpFoot =
        p.trapStyle === 'foot' && (p.pos.y > 0.08 || (relHeightY >= 0.21 * hScale && relHeightY <= 0.78 * hScale));
      isRaisedFootControl =
        p.trapStyle === 'foot' && relHeightY >= 0.21 * hScale && relHeightY <= 0.78 * hScale && p.pos.y <= 0.14;

      if (isJumpFoot) {
        const trapDur = clamp(
          recoil.trapDur * 0.62 * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE,
          0.028,
          0.078
        );
        p.trapTimer = trapDur;
        p.plantTimer = clamp(trapDur * 0.42, 0.020, 0.052);
        triggerPlayerAnim(
          p,
          PlayerAnimAction.TRAP,
          (trapDur + 0.018) * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE
        );
        if (isRaisedFootControl) {
          const faceX = Math.cos(p.facing);
          const faceZ = Math.sin(p.facing);
          const sideCross = faceX * (ball.pos.z - p.pos.z) - faceZ * (ball.pos.x - p.pos.x);
          touchRt.raisedFootHeight22[touchSlot] = clamp(relHeightY, 0.21 * hScale, 0.78 * hScale);
          touchRt.raisedFootTimer22[touchSlot] = clamp(0.20 + (relHeightY / hScale) * 0.18, 0.20, 0.34);
          touchRt.raisedFootSide22[touchSlot] = sideCross >= 0 ? 1 : -1;
        }
        const jumpFootCap = recvExplosive01 >= 0.70 ? 0.99 : 0.95;
        const absorbKeep = clamp(recoil.absorbKeep * 1.01, 0.80, jumpFootCap);
        p.vel.x = p.vel.x * absorbKeep + ball.vel.x * 0.03;
        p.vel.z = p.vel.z * absorbKeep + ball.vel.z * 0.03;
        touchRt.sprintLaunchTimer[touchSlot] = Math.max(touchRt.sprintLaunchTimer[touchSlot], 0.58 + recvExplosive01 * 0.16);
      } else {
        const minStandingTrapDur = reflexEval.needsControlAnim
          ? clamp(0.14 + (1.0 - recvCtrl01) * 0.06 + clamp(ballSpeed / 36, 0, 0.05), 0.14, 0.24)
          : 0.012;
        const trapDur = clamp(
          Math.max(
            minStandingTrapDur,
            (recoil.trapDur + jumpLandingPenalty * 0.42) *
              HIT_CONTROL_EFFORT_SCALE *
              FIRST_TOUCH_CONTROL_SCALE
          ),
          minStandingTrapDur,
          0.24
        );
        p.trapTimer = trapDur;
        p.plantTimer = clamp(
          (trapDur * 0.44 + jumpLandingPenalty * 0.34) * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE,
          reflexEval.needsControlAnim ? 0.08 : 0.010,
          0.165
        );
        triggerPlayerAnim(
          p,
          PlayerAnimAction.TRAP,
          Math.max(
            reflexEval.needsControlAnim ? 0.20 : 0.0,
            (trapDur + 0.022) * HIT_CONTROL_EFFORT_SCALE * FIRST_TOUCH_CONTROL_SCALE
          )
        );
        const trapToBx = ball.pos.x - p.pos.x;
        const trapToBz = ball.pos.z - p.pos.z;
        const trapToBLen = Math.hypot(trapToBx, trapToBz) || 1;
        const trapAnkleBack = BALL_RADIUS * BALL_VISUAL_SCALE + 0.068 * PLAYER_WIDTH_SCALE;
        setBootContactTargetZeroGC(
          touchRt,
          p,
          ball.pos.x - (trapToBx / trapToBLen) * trapAnkleBack,
          Math.max(0.038, ball.pos.y - BALL_RADIUS * 0.72),
          ball.pos.z - (trapToBz / trapToBLen) * trapAnkleBack,
          1.0
        );

        const stdFootCap =
          p.trapStyle === 'foot' && p.pos.y <= 0.06 && recvExplosive01 >= 0.72 ? 1.03 : 0.98;
        const absorbKeep = clamp(recoil.absorbKeep - jumpLandingPenalty * 0.16, 0.64, stdFootCap);
        touchRt.smoothLocomotionStage22[touchSlot] = Math.max(
          touchRt.smoothLocomotionStage22[touchSlot],
          p.isSprinting ? 5.8 : 4.6
        );
        if (hasTouchInputDir && p.trapStyle === 'foot' && (recvExplosive01 >= 0.64 || p.isSprinting)) {
          const carrySpd = Math.max(receiverSpeed * absorbKeep, (p.isSprinting ? 4.2 : 3.2) + recvExplosive01 * 0.70);
          p.vel.x = p.vel.x * 0.40 + touchDirX * carrySpd * 0.60 + ball.vel.x * 0.035;
          p.vel.z = p.vel.z * 0.40 + touchDirZ * carrySpd * 0.60 + ball.vel.z * 0.035;
        } else {
          p.vel.x = p.vel.x * absorbKeep + ball.vel.x * 0.04;
          p.vel.z = p.vel.z * absorbKeep + ball.vel.z * 0.04;
        }
        touchRt.sprintLaunchTimer[touchSlot] = Math.max(touchRt.sprintLaunchTimer[touchSlot], 0.82 + recvExplosive01 * 0.24);
      }

      if (p.id !== state.controlledPlayerId) {
        p.scanTimer = 0;
        const nearOppRecv = measureOpenSpaceAt(p.pos, p.team, players);
        // Brief natural composure beat when unpressured prevents rapid tick-tack ping-pong passes; stay instant under pressure
        p.aiDecisionTimer = nearOppRecv > 3.4 ? Math.max(p.aiDecisionTimer, 0.48) : Math.max(p.aiDecisionTimer, 0.18);
      }
    }

    const isAirborneControlTouch =
      !p.isHoldingBall &&
      (incomingY > p.pos.y + BALL_RADIUS + 0.22 ||
        p.trapStyle === 'chest' ||
        p.trapStyle === 'thigh' ||
        isRaisedFootControl);

    const pickupRt = getOrCreateRealismRuntime(state);
    if (pickupRt.restartDoubleTouchPlayerId && pickupRt.restartDoubleTouchPlayerId !== p.id) {
      pickupRt.restartDoubleTouchGuardSec = 0;
      pickupRt.restartDoubleTouchPlayerId = null;
    }
    ball.ownerId = isAirborneControlTouch ? null : p.id;
    ball.lastTouchTeam = p.team;
    ball.lastTouchPlayerId = p.id;
    ball.targetReceiverId = isAirborneControlTouch ? p.id : null;
    if (!isAirborneControlTouch) {
      ball.aerialLandingPos = null;
    }
    const visBallR = BALL_RADIUS * BALL_VISUAL_SCALE;
    if (isAirborneControlTouch) {
      if (touchSlot >= 0) {
        touchRt.aerialPrepBand22[touchSlot] = 0;
        touchRt.aerialPrepTimer22[touchSlot] = 0;
        touchRt.touchSensitivityPulse22[touchSlot] = 1.0;
      }
      const impactDirX = p.trapStyle === 'chest' ? chestDirX : touchDirX;
      const impactDirZ = p.trapStyle === 'chest' ? chestDirZ : touchDirZ;
      recordBallImpactNormal(
        touchRt,
        impactDirX,
        p.trapStyle === 'chest' ? 0.35 : -0.25,
        impactDirZ,
        clamp(0.10 + relSpeed * 0.0085, 0.10, 0.22)
      );
      pushVfxEventZeroGC(
        touchRt,
        VfxKind.MIST,
        ball.pos.x,
        ball.pos.y,
        ball.pos.z,
        impactDirX * 1.2,
        -0.5,
        impactDirZ * 1.2,
        0.66
      );
      pushKineticPitchEventZeroGC(
        touchRt,
        KineticPitchVfxKind.RESET_RING,
        p.pos.x,
        p.pos.z,
        p.facing,
        0.70,
        0.26,
        0x38bdf8
      );
    }
    if (p.trapStyle === 'chest') {
      // Pure ballistic sternum chest cushion: depenetrate strictly outward (zero inward pull, zero mid-air ownership!)
      const minSternumClear = 0.25 * PLAYER_WIDTH_SCALE + visBallR;
      const rx = ball.pos.x - p.pos.x;
      const rz = ball.pos.z - p.pos.z;
      const rd = Math.hypot(rx, rz);
      if (rd < minSternumClear) {
        const ox = rd > 1e-4 ? rx / rd : chestDirX;
        const oz = rd > 1e-4 ? rz / rd : chestDirZ;
        ball.pos.x = p.pos.x + ox * minSternumClear;
        ball.pos.z = p.pos.z + oz * minSternumClear;
      }
      const cushionFwd = clamp(0.85 + (1.0 - recoil.absorbKeep) * 0.65, 0.78, 1.45);
      p.trapTimer = Math.max(p.trapTimer, 0.22);
      ball.vel = {
        x: p.vel.x * 0.82 + chestDirX * cushionFwd,
        y: clamp(-1.25 - Math.max(0, ball.vel.y) * 0.12, -1.85, -0.95),
        z: p.vel.z * 0.82 + chestDirZ * cushionFwd,
      };
      ball.spin.x *= 0.22;
      ball.spin.y *= 0.25;
      ball.spin.z *= 0.22;
    } else if (p.trapStyle === 'thigh') {
      // Pure ballistic thigh cushion: absorb bounce outward & downward into free Newtonian flight onto turf
      const minThighClear = 0.25 * PLAYER_WIDTH_SCALE + visBallR;
      const rx = ball.pos.x - p.pos.x;
      const rz = ball.pos.z - p.pos.z;
      const rd = Math.hypot(rx, rz);
      if (rd < minThighClear) {
        const ox = rd > 1e-4 ? rx / rd : touchDirX;
        const oz = rd > 1e-4 ? rz / rd : touchDirZ;
        ball.pos.x = p.pos.x + ox * minThighClear;
        ball.pos.z = p.pos.z + oz * minThighClear;
      }
      p.trapTimer = Math.max(p.trapTimer, 0.20);
      ball.vel = {
        x: p.vel.x * 0.84 + touchDirX * 0.78,
        y: clamp(-2.05 - (ball.pos.y - BALL_RADIUS) * 0.65, -2.75, -1.55),
        z: p.vel.z * 0.84 + touchDirZ * 0.78,
      };
      ball.spin.x *= 0.22;
      ball.spin.y *= 0.25;
      ball.spin.z *= 0.22;
    } else if (isRaisedFootControl || isAirborneControlTouch) {
      // Raised-foot / mid-air boot lace cushion: foot reaches out to actual incoming ball, releasing it in free flight!
      const minClear = 0.25 * PLAYER_WIDTH_SCALE + visBallR;
      const rx = ball.pos.x - p.pos.x;
      const rz = ball.pos.z - p.pos.z;
      const rd = Math.hypot(rx, rz);
      if (rd < minClear) {
        const ox = rd > 1e-4 ? rx / rd : touchDirX;
        const oz = rd > 1e-4 ? rz / rd : touchDirZ;
        ball.pos.x = p.pos.x + ox * minClear;
        ball.pos.z = p.pos.z + oz * minClear;
      }
      const carrierSpdAfterTouch = Math.hypot(p.vel.x, p.vel.z);
      const cushionFwd =
        carrierSpdAfterTouch > 0.65
          ? Math.max(carrierSpdAfterTouch * 0.96, carrierSpdAfterTouch + 0.36)
          : 0.68;
      p.trapTimer = Math.max(p.trapTimer, 0.18);
      ball.vel = {
        x: touchDirX * cushionFwd + ball.vel.x * 0.04,
        y: clamp(-1.95 - relHeightY * 0.65, -2.65, -1.45),
        z: touchDirZ * cushionFwd + ball.vel.z * 0.04,
      };
      ball.spin.x *= 0.24;
      ball.spin.y *= 0.28;
      ball.spin.z *= 0.24;
      const toBx = ball.pos.x - p.pos.x;
      const toBz = ball.pos.z - p.pos.z;
      const toBLen = Math.hypot(toBx, toBz) || 1;
      const bootSurfaceBack = visBallR + 0.068 * PLAYER_WIDTH_SCALE;
      setBootContactTargetZeroGC(
        touchRt,
        p,
        ball.pos.x - (toBx / toBLen) * bootSurfaceBack,
        clamp(ball.pos.y - BALL_RADIUS * 0.66, 0.14, 0.56 * hScale),
        ball.pos.z - (toBz / toBLen) * bootSurfaceBack,
        1.0
      );
      touchRt.touchSensitivityPulse22[touchSlot] = 1.0;
    } else if (isRoughThroughTouchApplied) {
      // Accurate Through-Ball First Touch: crisp momentum-carrying stride control with minimal scatter
      const carrierSpdAfterTouch = Math.hypot(p.vel.x, p.vel.z);
      const rough01 = clamp((1.0 - recvCtrl01) * 0.45 + clamp(relSpeed / 26.0, 0, 1) * 0.30, 0.04, 0.75);
      const sprintAccuracyScale = p.isSprinting || carrierSpdAfterTouch >= 3.1 ? 0.20 : 0.55;
      const roughYaw = getMatchRng(state).range(-1, 1) * (0.02 + rough01 * 0.09) * sprintAccuracyScale;
      const cosR = Math.cos(roughYaw);
      const sinR = Math.sin(roughYaw);
      const outDirX = touchDirX * cosR - touchDirZ * sinR;
      const outDirZ = touchDirX * sinR + touchDirZ * cosR;
      const minClear = 0.24 * PLAYER_WIDTH_SCALE + visBallR;
      const rx = ball.pos.x - p.pos.x;
      const rz = ball.pos.z - p.pos.z;
      const rd = Math.hypot(rx, rz);
      if (rd < minClear) {
        const ox = rd > 1e-4 ? rx / rd : outDirX;
        const oz = rd > 1e-4 ? rz / rd : outDirZ;
        ball.pos.x = p.pos.x + ox * minClear;
        ball.pos.z = p.pos.z + oz * minClear;
      }
      const roughKnockSpd = Math.min(
        carrierSpdAfterTouch + 1.45,
        Math.max(
          carrierSpdAfterTouch + 0.52 + rough01 * 0.65,
          carrierSpdAfterTouch * (1.06 + rough01 * 0.06)
        )
      );
      ball.pos.y = BALL_RADIUS;
      ball.vel = {
        x: outDirX * roughKnockSpd,
        y: 0,
        z: outDirZ * roughKnockSpd,
      };
      const bootSurfaceBack = visBallR + 0.082 * PLAYER_WIDTH_SCALE;
      setBootContactTargetZeroGC(
        touchRt,
        p,
        ball.pos.x - outDirX * bootSurfaceBack,
        0.038,
        ball.pos.z - outDirZ * bootSurfaceBack,
        1.0
      );
      touchRt.touchSensitivityPulse22[touchSlot] = 1.0;
    } else {
      // Grounded & Sprint-Onto-Ball first-touch control: super-accurate tight stride lead & zero lateral scatter when sprinting!
      const minClear = 0.24 * PLAYER_WIDTH_SCALE + visBallR;
      const rx = ball.pos.x - p.pos.x;
      const rz = ball.pos.z - p.pos.z;
      const rd = Math.hypot(rx, rz);
      if (rd < minClear) {
        const ox = rd > 1e-4 ? rx / rd : touchDirX;
        const oz = rd > 1e-4 ? rz / rd : touchDirZ;
        ball.pos.x = p.pos.x + ox * minClear;
        ball.pos.z = p.pos.z + oz * minClear;
      }
      const frontFootLead = (isSprintingOntoBall ? 0.28 : p.isSprinting ? 0.30 : 0.24) * PLAYER_WIDTH_SCALE + visBallR;
      const idealLaneX = p.pos.x + touchDirX * frontFootLead;
      const idealLaneZ = p.pos.z + touchDirZ * frontFootLead;
      const carrierSpdAfterTouch = Math.hypot(p.vel.x, p.vel.z);
      if (isSprintingOntoBall) {
        // Snap-free tight sprint control: smoothly blend ball onto live sprint corridor & match sprint pace accurately
        ball.pos.x += (idealLaneX - ball.pos.x) * 0.52;
        ball.pos.z += (idealLaneZ - ball.pos.z) * 0.52;
        const sprintRollout = Math.max(carrierSpdAfterTouch * 1.06, carrierSpdAfterTouch + 0.38);
        ball.pos.y = BALL_RADIUS;
        ball.vel = {
          x: touchDirX * sprintRollout,
          y: 0,
          z: touchDirZ * sprintRollout,
        };
        ball.spin.x *= 0.30;
        ball.spin.y *= 0.20;
        ball.spin.z *= 0.30;
        const bootSurfaceBack = visBallR + 0.072 * PLAYER_WIDTH_SCALE;
        setBootContactTargetZeroGC(
          touchRt,
          p,
          ball.pos.x - touchDirX * bootSurfaceBack,
          0.038,
          ball.pos.z - touchDirZ * bootSurfaceBack,
          1.0
        );
      } else {
        const rolloutBoost = canExplosiveOpenStridePickup
          ? Math.max(carrierSpdAfterTouch * 1.12, carrierSpdAfterTouch + 0.60)
          : hasTouchInputDir || carrierSpdAfterTouch > 0.45
            ? Math.max(carrierSpdAfterTouch * 1.08, carrierSpdAfterTouch + 0.36)
            : Math.max(0.35, carrierSpdAfterTouch * 0.60);
        const laneGuideX = idealLaneX + touchDirX * Math.max(0.34, rolloutBoost * 0.14) - ball.pos.x;
        const laneGuideZ = idealLaneZ + touchDirZ * Math.max(0.34, rolloutBoost * 0.14) - ball.pos.z;
        const laneGuideLen = Math.hypot(laneGuideX, laneGuideZ) || 1;
        const guideDirX = laneGuideX / laneGuideLen;
        const guideDirZ = laneGuideZ / laneGuideLen;
        ball.vel = {
          x: guideDirX * rolloutBoost + ball.vel.x * 0.03,
          y: 0,
          z: guideDirZ * rolloutBoost + ball.vel.z * 0.03,
        };
        ball.pos.y = BALL_RADIUS;
        const bootSurfaceBack = visBallR + 0.072 * PLAYER_WIDTH_SCALE;
        setBootContactTargetZeroGC(
          touchRt,
          p,
          ball.pos.x - guideDirX * bootSurfaceBack,
          0.038,
          ball.pos.z - guideDirZ * bootSurfaceBack,
          1.0
        );
      }
      touchRt.touchSensitivityPulse22[touchSlot] = 1.0;
    }
    if (isAirborneControlTouch) {
      ball.stealImmunityTimer = 0.14;
      touchRt.knockOnTouchTimer[touchSlot] = 0;
      touchRt.knockOnTouchKind[touchSlot] = 0;
      predictAerialLandingPoint(ball);
    }
    p.callForBallTimer = 0;
    onRefereeBallTouch(state, p, 'CONTROLLED_PLAY');
    if (p.team === TeamSide.HOME) {
      state.controlledPlayerId = p.id;
    }
    return;
  }

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.tackleCooldown > 0 || p.slideTimer > 0 || isPlayerSentOff(state, p.id)) continue;

    const dXZ = distXZ(p.pos, ball.pos);
    const visBallRSteal = BALL_RADIUS * BALL_VISUAL_SCALE;
    const reachRadius =
      p.role === PlayerRole.GK
        ? PLAYER_RADIUS + visBallRSteal + 0.44 * PLAYER_WIDTH_SCALE
        : PLAYER_RADIUS + visBallRSteal + 0.22 * PLAYER_WIDTH_SCALE;
    const maxBallHeight = 1.18 * PLAYER_HEIGHT_SCALE + p.pos.y;

    if (dXZ <= reachRadius && ball.pos.y <= maxBallHeight && ball.ownerId !== p.id) {
      const owner = players.find((o) => o.id === ball.ownerId);
      if (owner && !owner.isHoldingBall && owner.team !== p.team) {
        // Task 9: Skill-based 1v1 GK Rush Smother Dive inside own penalty box
        if (p.role === PlayerRole.GK) {
          const gkDir = getAttackDir(p.team);
          const ownGoalX = -gkDir * PITCH_HALF_L;
          const gkInBox =
            Math.abs(p.pos.x - ownGoalX) < PENALTY_BOX_DEPTH &&
            Math.abs(p.pos.z) < PENALTY_BOX_WIDTH * 0.5;
          if (!gkInBox && dXZ > PLAYER_RADIUS + visBallRSteal + 0.16 * PLAYER_WIDTH_SCALE) continue;

          const liveGkSmother = readLiveSkillsZeroGC(p);
          const liveStriker = readLiveSkillsZeroGC(owner);
          const gkSmotherScore =
            0.46 +
            (liveGkSmother.gkReflexMult - 1.0) * 0.55 +
            liveGkSmother.effAnticipationNorm * 0.22 -
            liveStriker.effBallControlNorm * 0.18 -
            liveStriker.effAgilityNorm * 0.12;
          const rng = getMatchRng(state);
          const smotherRoll = rng.next();

          if (gkInBox && smotherRoll < clamp(gkSmotherScore, 0.25, 0.84)) {
            owner.tackleCooldown = 0.82;
            owner.shielding = 0;
            p.diveTimer = 0.48;
            p.diveDir = Math.sign(ball.pos.z - p.pos.z) || 1;
            p.diveHeight = 0.34;
            p.gkSaveVariant = 3;
            triggerPlayerAnim(p, PlayerAnimAction.GK_SAVE_DIVE, 0.56);
            if (smotherRoll < clamp(gkSmotherScore * 0.62, 0.18, 0.58)) {
              // Clean 1v1 smother catch!
              ball.ownerId = p.id;
              p.isHoldingBall = true;
              p.gkHoldTimer = 2.0;
              ball.vel = { x: 0, y: 0, z: 0 };
              ball.spin = { x: 0, y: 0, z: 0 };
            } else {
              // Aggressive diving hand-poke knocking the ball loose wide of striker
              ball.ownerId = null;
              const pokeZ = (Math.sign(ball.pos.z - p.pos.z) || 1) * 6.5;
              ball.vel = { x: gkDir * 5.8, y: 1.4, z: pokeZ };
            }
            ball.lastTouchTeam = p.team;
            ball.lastTouchPlayerId = p.id;
            ball.stealImmunityTimer = 0.40;
            onRefereeBallTouch(state, p, 'CONTROLLED_PLAY');
            state.stats.lastEventBanner = 'GK RUSH SMOTHER!';
            state.stats.bannerTimer = 1.4;
            if (p.team === TeamSide.HOME) {
              state.controlledPlayerId = p.id;
            }
            sounds.kickLight = true;
            return;
          } else if (gkInBox) {
            // Realistic GK rush mistake: slightly mistimed smother lunge leaves brief recovery cooldown!
            p.tackleCooldown = 0.45;
            p.jostleImpulse = Math.max(p.jostleImpulse, 0.32);
            continue;
          }
        }

        // Strict physical 3D boot-to-outer-ball contact check for outfield close-challenge steals (no invisible aura steals!)
        const toBallX = ball.pos.x - p.pos.x;
        const toBallZ = ball.pos.z - p.pos.z;
        const toBallLen = Math.hypot(toBallX, toBallZ) || 1;
        const facingBallCos = (Math.cos(p.facing) * toBallX + Math.sin(p.facing) * toBallZ) / toBallLen;
        if (facingBallCos < -0.15) continue;

        const lfStealSynced =
          Math.hypot(p.leftFootWorldPos.x - p.pos.x, p.leftFootWorldPos.z - p.pos.z) <
          1.35 * (PLAYER_WIDTH_SCALE / 0.98);
        const rfStealSynced =
          Math.hypot(p.rightFootWorldPos.x - p.pos.x, p.rightFootWorldPos.z - p.pos.z) <
          1.35 * (PLAYER_WIDTH_SCALE / 0.98);
        const dStealBoot3D =
          lfStealSynced && rfStealSynced
            ? Math.min(
                Math.hypot(
                  ball.pos.x - p.leftFootWorldPos.x,
                  Math.max(0, ball.pos.y - (p.leftFootWorldPos.y + 0.08)),
                  ball.pos.z - p.leftFootWorldPos.z
                ),
                Math.hypot(
                  ball.pos.x - p.rightFootWorldPos.x,
                  Math.max(0, ball.pos.y - (p.rightFootWorldPos.y + 0.08)),
                  ball.pos.z - p.rightFootWorldPos.z
                )
              )
            : dXZ;
        if (dStealBoot3D > visBallRSteal + 0.24 * PLAYER_WIDTH_SCALE) {
          continue;
        }

        // Realistic Ball Covering Check: cannot auto-pickpocket through a shielding carrier's back!
        if (isBallProtectedByBodyShield(owner, p, ball.pos)) {
          owner.jostleImpulse = Math.max(owner.jostleImpulse, 0.35);
          p.jostleImpulse = Math.max(p.jostleImpulse, 0.35);
          continue;
        }

        owner.tackleCooldown = 0.74;
        owner.shielding = 0;
        p.vel.x *= 0.90;
        p.vel.z *= 0.90;
        p.plantTimer = Math.max(p.plantTimer, 0.085);
        const stealRt = getOrCreateRealismRuntime(state);
        const stealAnkleBack = visBallRSteal + 0.068 * PLAYER_WIDTH_SCALE;
        setBootContactTargetZeroGC(
          stealRt,
          p,
          ball.pos.x - (toBallX / toBallLen) * stealAnkleBack,
          0.016,
          ball.pos.z - (toBallZ / toBallLen) * stealAnkleBack,
          1.0
        );
        triggerPlayerAnim(p, PlayerAnimAction.LIGHT_TACKLE, 0.34);
        ball.ownerId = p.id;
        ball.lastTouchTeam = p.team;
        ball.lastTouchPlayerId = p.id;
        ball.targetReceiverId = null;
        ball.stealImmunityTimer = 0.36;
        stealRt.restartDoubleTouchGuardSec = 0;
        stealRt.restartDoubleTouchPlayerId = null;
        onRefereeBallTouch(state, p, 'CONTROLLED_PLAY');
        if (p.team === TeamSide.HOME) {
          state.stats.homeTackles++;
          state.controlledPlayerId = p.id;
        } else {
          state.stats.awayTackles++;
        }
        sounds.kickLight = true;
        return;
      }
    }
  }
}

/**
 * Realistic Body-Weight, Strength & Momentum Collision Dynamics:
 * - Inverse-mass weighted separation (88kg Haaland / 86kg Araujo holds ground vs 67kg winger!)
 * - Low center-of-gravity shielding posture adds +24% effective anchor stability
 * - Inelastic normal momentum impulse + shoulder-to-shoulder rubbing friction & visible jostle lean!
 */
export function resolvePlayerCollisions(
  players: PlayerState[],
  ballOwnerId: string | null = null,
  sounds?: SoundEvents
): void {
  const minDist = PLAYER_RADIUS * 2.0;
  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      const a = players[i];
      const b = players[j];
      if (Math.abs(a.pos.z) > PITCH_HALF_W + 1.8 || Math.abs(b.pos.z) > PITCH_HALF_W + 1.8) {
        continue;
      }
      const dx = b.pos.x - a.pos.x;
      const dz = b.pos.z - a.pos.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.001 && d < minDist) {
        const nx = dx / d;
        const nz = dz / d;
        const overlap = minDist - d;

        const spdA = Math.hypot(a.vel.x, a.vel.z);
        const spdB = Math.hypot(b.vel.x, b.vel.z);
        const aPlantedStill = spdA < 0.05 && a.slideTimer <= 0 && b.slideTimer <= 0;
        const bPlantedStill = spdB < 0.05 && b.slideTimer <= 0 && a.slideTimer <= 0;

        const effStrA = readLiveSkillsZeroGC(a).effStrengthScalar;
        const effStrB = readLiveSkillsZeroGC(b).effStrengthScalar;
        const effMassA =
          a.massKg *
          computeCollisionEffMassMult(effStrA) *
          (a.id === ballOwnerId ? 1 + a.shielding * 0.24 : 1.0);
        const effMassB =
          b.massKg *
          computeCollisionEffMassMult(effStrB) *
          (b.id === ballOwnerId ? 1 + b.shielding * 0.24 : 1.0);

        const invA = aPlantedStill && !bPlantedStill ? 0 : 1 / effMassA;
        const invB = bPlantedStill && !aPlantedStill ? 0 : 1 / effMassB;
        const invSum = invA + invB || 1;
        const shareA = aPlantedStill && !bPlantedStill ? 0 : invA / invSum;
        const shareB = bPlantedStill && !aPlantedStill ? 0 : invB / invSum;

        a.pos.x -= nx * overlap * shareA;
        a.pos.z -= nz * overlap * shareA;
        b.pos.x += nx * overlap * shareB;
        b.pos.z += nz * overlap * shareB;

        // Relative velocity along collision normal (b relative to a)
        const rvx = b.vel.x - a.vel.x;
        const rvz = b.vel.z - a.vel.z;
        const velAlongNormal = rvx * nx + rvz * nz;

        if (velAlongNormal < 0) {
          const sameTeam = a.team === b.team;
          const restitution = sameTeam ? 0.10 : aPlantedStill || bPlantedStill ? 0.14 : 0.44;
          const jImpulse = (-(1 + restitution) * velAlongNormal) / invSum;
          const impX = jImpulse * nx;
          const impZ = jImpulse * nz;

          a.vel.x -= impX * invA;
          a.vel.z -= impZ * invA;
          b.vel.x += impX * invB;
          b.vel.z += impZ * invB;

          // Shoulder-to-shoulder tangential glance + CoM perturbation for opponents; smooth lane parting for teammates!
          const tx = -nz;
          const tz = nx;
          const relTang = rvx * tx + rvz * tz;
          if (sameTeam) {
            const sideSign = a.pos.z <= b.pos.z ? 1 : -1;
            const partJ = (clamp(Math.abs(velAlongNormal) * 0.22, 0.18, 0.95) * sideSign) / invSum;
            a.vel.x -= partJ * tx * invA;
            a.vel.z -= partJ * tz * invA;
            b.vel.x += partJ * tx * invB;
            b.vel.z += partJ * tz * invB;
          } else {
            const impactSeverity = clamp(Math.abs(velAlongNormal) * 0.44, 0.22, 1.45);
            if (Math.abs(velAlongNormal) > 0.50) {
              injectCoMPerturbation(a, -nx * impactSeverity * shareA * 1.15, -nz * impactSeverity * shareA * 1.15);
              injectCoMPerturbation(b, nx * impactSeverity * shareB * 1.15, nz * impactSeverity * shareB * 1.15);
            }
          }

          if (!sameTeam) {
            // Very low tangential stickiness so players roll off shoulders cleanly
            const frictionJ = (-relTang * 0.04) / invSum;
            a.vel.x -= frictionJ * tx * invA;
            a.vel.z -= frictionJ * tz * invA;
            b.vel.x += frictionJ * tx * invB;
            b.vel.z += frictionJ * tz * invB;

            if (Math.abs(velAlongNormal) > 0.85 && Math.abs(relTang) < 1.15) {
              const sideSign = ((a.index - b.index) & 1) === 0 ? 1 : -1;
              const glanceJ = (clamp(Math.abs(velAlongNormal) * 0.26, 0.25, 1.35) * sideSign) / invSum;
              a.vel.x -= glanceJ * tx * invA;
              a.vel.z -= glanceJ * tz * invA;
              b.vel.x += glanceJ * tx * invB;
              b.vel.z += glanceJ * tz * invB;
            }

            const clashIntensity = clamp(Math.abs(velAlongNormal) * 0.46, 0.28, 1.65);
            a.jostleImpulse = Math.max(a.jostleImpulse, clashIntensity * shareA * 2.2);
            b.jostleImpulse = Math.max(b.jostleImpulse, clashIntensity * shareB * 2.2);

            if (Math.abs(velAlongNormal) > 1.35) {
              const strA = clamp(0.45 + Math.abs(velAlongNormal) * 0.14, 0.4, 1.0);
              if (a.pushOffTimer < 0.08 && !aPlantedStill) {
                a.pushOffTimer = Math.max(a.pushOffTimer, 0.22);
                a.pushOffStrength = Math.max(a.pushOffStrength, strA * (0.65 + shareB * 0.35));
                if (a.shieldArmSide === 0) {
                  a.shieldArmSide = nx * -Math.sin(a.pelvisYaw) + nz * Math.cos(a.pelvisYaw) >= 0 ? 1 : -1;
                }
              }
              if (b.pushOffTimer < 0.08 && !bPlantedStill) {
                b.pushOffTimer = Math.max(b.pushOffTimer, 0.22);
                b.pushOffStrength = Math.max(b.pushOffStrength, strA * (0.65 + shareA * 0.35));
                if (b.shieldArmSide === 0) {
                  b.shieldArmSide = -nx * -Math.sin(b.pelvisYaw) + -nz * Math.cos(b.pelvisYaw) >= 0 ? 1 : -1;
                }
              }
            }
            if (Math.abs(velAlongNormal) > 2.35) {
              if (shareA > shareB * 1.15 && !aPlantedStill) {
                a.stumbleTimer = Math.max(a.stumbleTimer, clamp(0.14 + Math.abs(velAlongNormal) * 0.04, 0.16, 0.34));
              } else if (shareB > shareA * 1.15 && !bPlantedStill) {
                b.stumbleTimer = Math.max(b.stumbleTimer, clamp(0.14 + Math.abs(velAlongNormal) * 0.04, 0.16, 0.34));
              }
            }
            if (sounds && Math.abs(velAlongNormal) > 1.7) {
              sounds.bodyThud = true;
            }
          }
        }
      }
    }
  }
}

export function stepMatchEngine(
  state: MatchEngineState,
  input: InputSnapshot,
  rawDt: number
): void {
  const dt = Math.min(rawDt, 0.05);
  state.tickCount++;
  if (state.sounds) {
    const snd = state.sounds;
    snd.kickLight = false;
    snd.kickHeavy = false;
    snd.kickLob = false;
    snd.headerThud = false;
    snd.slideTurf = false;
    snd.bodyThud = false;
    snd.whistleShort = false;
    snd.whistleLong = false;
    snd.postHit = false;
    snd.goalCheer = false;
    snd.crowdSwell = false;
  } else {
    state.sounds = createEmptySounds();
  }
  state.slideSprayEvent.active = false;
  const swRt = getOrCreateRealismRuntime(state);
  if (swRt.autoSwitchCooldownSec > 0) {
    swRt.autoSwitchCooldownSec = Math.max(0, swRt.autoSwitchCooldownSec - dt);
  }
  if (swRt.restartDoubleTouchGuardSec > 0) {
    swRt.restartDoubleTouchGuardSec = Math.max(0, swRt.restartDoubleTouchGuardSec - dt);
    if (swRt.restartDoubleTouchGuardSec === 0) {
      swRt.restartDoubleTouchPlayerId = null;
    }
  }

  if (state.cameraTrauma > 0) {
    state.cameraTrauma = Math.max(0, state.cameraTrauma - 2.35 * dt);
  }
  if (state.goalNetRipple.timer > 0) {
    state.goalNetRipple.timer = Math.max(0, state.goalNetRipple.timer - dt);
  }
  if (state.stats.bannerTimer > 0) {
    state.stats.bannerTimer = Math.max(0, state.stats.bannerTimer - dt);
    if (state.stats.bannerTimer === 0) {
      state.stats.lastEventBanner = null;
    }
  }
  if (state.refereeToast) {
    state.refereeToast.timer = Math.max(0, state.refereeToast.timer - dt);
    if (state.refereeToast.timer === 0) {
      state.refereeToast = null;
    }
  }
  if (state.activeRestart) {
    state.activeRestart.timer = Math.max(0, state.activeRestart.timer - dt);
    if (state.ball.ownerId !== state.activeRestart.takerId) {
      const prevTaker = state.players.find((pl) => pl.id === state.activeRestart!.takerId);
      if (prevTaker && prevTaker.role !== PlayerRole.GK) {
        prevTaker.isHoldingBall = false;
      }
      state.activeRestart = null;
    } else if (state.activeRestart.timer === 0) {
      if (state.activeRestart.type === RestartType.THROW_IN) {
        const thrower = state.players.find((pl) => pl.id === state.activeRestart!.takerId);
        if (thrower) {
          performOverheadThrowIn(
            state,
            thrower,
            Math.cos(thrower.facing),
            Math.sin(thrower.facing),
            0.56
          );
        } else {
          state.activeRestart = null;
        }
      } else {
        state.activeRestart = null;
      }
    }
  }
  if (state.chargeIndicator.flashTimer > 0) {
    state.chargeIndicator.flashTimer = Math.max(0, state.chargeIndicator.flashTimer - dt);
    if (state.chargeIndicator.flashTimer === 0 && !state.chargeIndicator.activeAction) {
      state.chargeIndicator.lockedPower = 0;
      state.chargeIndicator.lockedAction = null;
    }
  }

  state.hitstopTimer = 0;

  if (state.phase === MatchPhase.GOAL_CELEBRATION) {
    state.cameraTrauma = 0;
    state.phaseTimer -= dt;
    snapshotPlayersPrevPose(state, getOrCreateCollisionRuntime(state));
    stepBallPhysics(state, dt);
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      p.vel.x *= Math.exp(-6.5 * dt);
      p.vel.z *= Math.exp(-6.5 * dt);
      stepForceDrivenPlayerLocomotion(p, 0, 0, 0, p.pelvisYaw, dt);
      stepDynamicCoMStability(p, dt);
      p.pos.x += p.vel.x * dt;
      p.pos.z += p.vel.z * dt;
      stepStrideOscillatorAndFootLocking(p, dt);
      stepDualReservoirFatigueAndVertical(p, 0, dt);
      stepTriPartiteTorsoAndHeadGimbal(p, state.ball, state.players, false, dt);
    }
    stepCollisionAndRigidBodyWorld(state, dt);
    getOrCreateCollisionRuntime(state).worldSteppedThisFrame = false;
    if (state.phaseTimer <= 0) {
      state.cameraTrauma = 0;
      state.stats.lastEventBanner = null;
      state.stats.bannerTimer = 0;
      state.phase = MatchPhase.LIVE;
      arrangeKickoffPositions(state);
      state.sounds.whistleShort = true;
    }
    return;
  }

  if (state.phase === MatchPhase.HALFTIME || state.phase === MatchPhase.FULLTIME) {
    state.cameraTrauma = 0;
    return;
  }

  // Advance 5-minute half clock
  state.stats.halfClockSeconds += dt;
  if (state.stats.halfClockSeconds >= HALF_DURATION_SECONDS) {
    state.stats.halfClockSeconds = HALF_DURATION_SECONDS;
    state.sounds.whistleLong = true;
    if (state.stats.half === 1) {
      state.phase = MatchPhase.HALFTIME;
      state.stats.lastEventBanner = 'Half-Time';
      state.stats.bannerTimer = 3.0;
    } else {
      state.phase = MatchPhase.FULLTIME;
      state.stats.lastEventBanner = 'Full-Time';
      state.stats.bannerTimer = 4.0;
    }
    return;
  }

  syncPlayerSkillsRuntimeZeroGC(state, dt);

  if (state.ball.ownerId) {
    const owner = state.players.find((p) => p.id === state.ball.ownerId);
    if (owner) {
      if (owner.team === TeamSide.HOME) state.stats.homePossessionTicks++;
      else state.stats.awayPossessionTicks++;
      // Update realistic Ball Covering (shielding) for whoever carries the ball (User OR AI!)
      updateBallCarrierShielding(owner, state.players, dt);
      if (owner.shielding > 0.14) {
        const realRt = getOrCreateRealismRuntime(state);
        const ownerSlot = getPlayerSlot(owner);
        const armSide = owner.shieldArmSide !== 0 ? owner.shieldArmSide : 1;
        let coverMode = ArmCoverMode.SHIELD_HIP_SEAL;
        let coverInt = clamp(owner.shielding, 0.25, 0.95);
        if (owner.pushOffTimer > 0.05 && owner.pushOffStrength > 0.40) {
          coverMode = ArmCoverMode.FOREARM_FEND_DRIVE;
          coverInt = clamp(owner.pushOffStrength * 0.92, 0.35, 0.95);
        } else if (owner.isSprinting) {
          coverMode = ArmCoverMode.SHOULDER_LEAN_SEAL;
          coverInt = clamp(owner.shielding * 0.90, 0.25, 0.90);
        }
        let closestRivalDist = 1.25;
        for (let rIdx = 0; rIdx < state.players.length; rIdx++) {
          const opp = state.players[rIdx];
          if (opp.team === owner.team) continue;
          const rd = Math.hypot(opp.pos.x - owner.pos.x, opp.pos.z - owner.pos.z);
          if (rd < closestRivalDist) closestRivalDist = rd;
        }
        setArmCoverIntentZeroGC(
          realRt,
          ownerSlot,
          coverMode,
          armSide,
          coverInt,
          0.14,
          owner.shieldRivalAngle,
          closestRivalDist
        );
      }
    }
  }

  // Reset shielding on non-carriers
  for (let i = 0; i < state.players.length; i++) {
    if (state.players[i].id !== state.ball.ownerId && state.players[i].shielding > 0) {
      state.players[i].shielding = Math.max(0, state.players[i].shielding - 8 * dt);
    }
  }

  // 3-Second User Idle AI Autoplay Takeover:
  // Any user key input immediately reclaims manual control; >= 3.0s of zero user input lets AI play 11v11 autonomously.
  if (hasActiveUserInput(input)) {
    state.userIdleSeconds = 0;
    state.aiAutoPlayActive = false;
  } else {
    state.userIdleSeconds += dt;
    state.aiAutoPlayActive =
      Boolean(input.aiAutoPlay) ||
      state.userIdleSeconds >= USER_IDLE_AI_TAKEOVER_SECONDS;
  }

  if (state.aiAutoPlayActive) {
    const owner = state.ball.ownerId
      ? state.players.find((p) => p.id === state.ball.ownerId) || null
      : null;
    if (owner && owner.team === TeamSide.HOME && !isPlayerSentOff(state, owner.id)) {
      state.controlledPlayerId = owner.id;
    } else {
      updateAutoPlayerSwitch(state, false, input);
    }
  } else if (input.switchJustPressed) {
    selectPredictivePlayerSwitch(state, input);
  } else {
    updateAutoPlayerSwitch(state, false, input);
  }

  let controlled =
    state.players.find((p) => p.id === state.controlledPlayerId && !isPlayerSentOff(state, p.id)) ||
    state.players.find((p) => p.team === TeamSide.HOME && !isPlayerSentOff(state, p.id)) ||
    state.players[0];
  state.controlledPlayerId = controlled.id;
  const controlledHasBall = state.ball.ownerId === controlled.id;

  // User Controlled Player Movement + Minor Automatic Ball Collection Assist!
  const inputLen = Math.hypot(input.moveX, input.moveZ);
  let moveDirX = inputLen > 0.05 ? input.moveX / inputLen : 0;
  let moveDirZ = inputLen > 0.05 ? input.moveZ / inputLen : 0;
  let autoCollecting = false;

  _frameWorkJoules.fill(0);
  const rtReal = getOrCreateRealismRuntime(state);
  rtReal.isBallCarrier22.fill(0);
  if (state.ball.ownerId) {
    for (let i = 0; i < state.players.length; i++) {
      if (state.players[i].id === state.ball.ownerId) {
        rtReal.isBallCarrier22[(state.players[i].team === TeamSide.HOME ? 0 : 11) + state.players[i].index] = 1;
        break;
      }
    }
  }
  rtReal.isCatchingBallTurn22.fill(0);
  for (let i = 0; i < state.players.length; i++) {
    const pl = state.players[i];
    const pSlot = (pl.team === TeamSide.HOME ? 0 : 11) + pl.index;
    if (
      rtReal.isBallCarrier22[pSlot] === 0 &&
      pl.kickTimer <= 0 &&
      pl.headerTimer <= 0 &&
      rtReal.pendingKickActive[pSlot] === 0 &&
      !isPlayerSentOff(state, pl.id)
    ) {
      const dBallPl = distXZ(pl.pos, state.ball.pos);
      const isChasingLooseOrPass =
        state.ball.ownerId === null &&
        (dBallPl < 12.5 ||
          state.ball.targetReceiverId === pl.id ||
          pl.id === state.controlledPlayerId ||
          pl.tacticalIntent === TacticalIntent.CUT_PASS_LANE ||
          pl.tacticalIntent === TacticalIntent.PRESS_BALL);
      const isClosingDownBall =
        state.ball.ownerId !== null &&
        dBallPl < 11.5 &&
        (pl.id === state.controlledPlayerId || pl.tacticalIntent === TacticalIntent.PRESS_BALL);
      if (isChasingLooseOrPass || isClosingDownBall) {
        rtReal.isCatchingBallTurn22[pSlot] = 1;
      }
    }
  }
  snapshotPlayersPrevPose(state, getOrCreateCollisionRuntime(state));

  if (!state.aiAutoPlayActive && controlled.slideTimer <= 0) {
    let incomingBallFaceYaw: number | null = null;
    if (state.ball.ownerId === null) {
      let collectTarget =
        state.ball.headerInterceptPos ||
        state.ball.aerialLandingPos || {
          x: state.ball.pos.x + state.ball.vel.x * 0.22,
          y: 0,
          z: state.ball.pos.z + state.ball.vel.z * 0.22,
        };
      const cBvx = state.ball.vel.x;
      const cBvz = state.ball.vel.z;
      const cBSpd = Math.hypot(cBvx, cBvz);
      if (!state.ball.headerInterceptPos && state.ball.aerialLandingPos && cBSpd > 1.2) {
        const uX = cBvx / cBSpd;
        const uZ = cBvz / cBSpd;
        const relPx = controlled.pos.x - state.ball.pos.x;
        const relPz = controlled.pos.z - state.ball.pos.z;
        const proj = relPx * uX + relPz * uZ;
        const landProj =
          (state.ball.aerialLandingPos.x - state.ball.pos.x) * uX +
          (state.ball.aerialLandingPos.z - state.ball.pos.z) * uZ;
        const perp = Math.abs(-relPx * uZ + relPz * uX);
        if (proj > -0.25 && proj < landProj - 0.35 && perp <= 3.8) {
          const tPass = clamp(proj / cBSpd, 0.02, 1.4);
          const predY =
            state.ball.pos.y + state.ball.vel.y * tPass - 0.5 * BALL_GRAVITY * tPass * tPass;
          if (predY >= 0.14 && predY <= 1.72 * PLAYER_HEIGHT_SCALE) {
            const meetAlong = clamp(proj - 0.25, 0.15, proj);
            collectTarget = {
              x: clamp(state.ball.pos.x + uX * meetAlong, -PITCH_HALF_L + 0.5, PITCH_HALF_L - 0.5),
              y: 0,
              z: clamp(state.ball.pos.z + uZ * meetAlong, -PITCH_HALF_W + 0.5, PITCH_HALF_W - 0.5),
            };
          }
        }
      }
      const distToCollect = distXZ(controlled.pos, collectTarget);
      if (inputLen <= 0.05 && distXZ(controlled.pos, state.ball.pos) < 4.5 && cBSpd > 1.0) {
        incomingBallFaceYaw = Math.atan2(
          state.ball.pos.z - controlled.pos.z,
          state.ball.pos.x - controlled.pos.x
        );
      }

      // User Pre-Jump Takeoff Timing for BOTH aerial headers and mid-high jump-control / jump-hit!
      const ctrlActionIntent =
        input.shootHeld ||
        input.shootJustReleased ||
        input.lowPassHeld ||
        input.lowPassJustReleased ||
        input.lobHeld ||
        input.lobJustReleased ||
        input.throughHeld ||
        input.throughJustReleased ||
        state.ball.targetReceiverId === controlled.id;
      if (
        state.ball.headerInterceptPos &&
        state.ball.headerInterceptTime >= 0.05 &&
        state.ball.headerInterceptTime <= 0.44 &&
        state.ball.headerInterceptPos.y >= 1.54 * PLAYER_HEIGHT_SCALE &&
        state.ball.pos.y >= 1.15 * PLAYER_HEIGHT_SCALE &&
        controlled.pos.y <= 0.03 &&
        distXZ(controlled.pos, state.ball.headerInterceptPos) <= 2.2 &&
        ctrlActionIntent
      ) {
        const ctrlStandingForeheadY =
          1.54 * ((controlled.heightM || 1.82) / 1.82) * PLAYER_HEIGHT_SCALE;
        const rawLiftNeeded = state.ball.headerInterceptPos.y - ctrlStandingForeheadY + 0.06;
        if (rawLiftNeeded >= 0.16) {
          const neededLift = clamp(rawLiftNeeded, 0.16, 0.88 * PLAYER_HEIGHT_SCALE);
          const ctrlJumpMult = readLiveSkillsZeroGC(controlled).aerialJumpImpulseMult;
          controlled.jumpVelY = clamp(
            Math.sqrt(2 * PLAYER_JUMP_GRAVITY * neededLift) * ctrlJumpMult,
            3.2,
            7.8
          );
        }
      }

      const looseBallSpd = Math.hypot(state.ball.vel.x, state.ball.vel.z);
      if (
        inputLen <= 0.05 &&
        ((state.ball.targetReceiverId === controlled.id && distToCollect < 3.8) ||
          (distToCollect < 2.1 && looseBallSpd > 1.3))
      ) {
        if (distToCollect > 0.48) {
          moveDirX = (collectTarget.x - controlled.pos.x) / distToCollect;
          moveDirZ = (collectTarget.z - controlled.pos.z) / distToCollect;
          autoCollecting = true;
        }
      } else if (
        inputLen > 0.05 &&
        distToCollect < 2.35 &&
        distToCollect > 0.45 &&
        !(rtReal.restartDoubleTouchGuardSec > 0 && rtReal.restartDoubleTouchPlayerId === controlled.id)
      ) {
        const toBallX = (collectTarget.x - controlled.pos.x) / distToCollect;
        const toBallZ = (collectTarget.z - controlled.pos.z) / distToCollect;
        const alignDot = moveDirX * toBallX + moveDirZ * toBallZ;
        if (alignDot > 0.32) {
          const bx = moveDirX * 0.78 + toBallX * 0.22;
          const bz = moveDirZ * 0.78 + toBallZ * 0.22;
          const bl = Math.hypot(bx, bz) || 1;
          moveDirX = bx / bl;
          moveDirZ = bz / bl;
        }
      }
    }

    const isMoving = inputLen > 0.05 || autoCollecting;
    controlled.isSprinting =
      input.sprintHeld &&
      isMoving &&
      controlled.stamina > 2 &&
      controlled.anaerobicBuffer > 0.02 &&
      !controlled.isHoldingBall;
    const maxHumanSpeed = getEffectiveMaxSpeed(controlled, controlledHasBall);

    const isOutfieldThrowInCtrl =
      controlledHasBall &&
      controlled.role !== PlayerRole.GK &&
      (controlled.isHoldingBall ||
        (state.activeRestart?.type === RestartType.THROW_IN &&
          state.activeRestart.takerId === controlled.id));
    const ctrlPendingPivot = rtReal.pendingKickActive[getPlayerSlot(controlled)] > 0;
    if (isOutfieldThrowInCtrl) {
      controlled.isSprinting = false;
      if (state.activeRestart) {
        controlled.pos.x = state.activeRestart.spot.x;
        controlled.pos.z = Math.sign(state.activeRestart.spot.z || 1) * (PITCH_HALF_W + 0.18);
      }
      const inwardSign = -Math.sign(controlled.pos.z || 1);
      if (inputLen > 0.05) {
        const safeAimZ =
          moveDirZ * inwardSign < 0.22 ? inwardSign * 0.28 : moveDirZ;
        const aimYaw = Math.atan2(safeAimZ, moveDirX);
        controlled.facing = aimYaw;
        controlled.pelvisYaw = aimYaw;
      }
      controlled.animAction = PlayerAnimAction.GK_HOLD;
      controlled.animTimer = 0.8;
      controlled.animDuration = 1.4;
      stepForceDrivenPlayerLocomotion(controlled, 0, 0, 0, controlled.pelvisYaw, dt);
    } else if (!ctrlPendingPivot) {
      if (isMoving) {
        const humanTargetStage = controlled.isSprinting
          ? LocomotionStage.MAX_SPRINT
          : inputLen > 0.72
            ? LocomotionStage.STRIDING_RUN
            : inputLen > 0.42
              ? LocomotionStage.JOG
              : LocomotionStage.BRISK_WALK;
        const smoothHumanStageSpd = stepSmoothLocomotionStageZeroGC(
          controlled,
          humanTargetStage,
          controlledHasBall,
          dt,
          controlled.isSprinting
        );
        const speedScale = autoCollecting && !input.sprintHeld ? 0.9 : 1.0;
        const desiredSpeed = Math.min(maxHumanSpeed, Math.max(smoothHumanStageSpd, maxHumanSpeed * 0.35)) * speedScale;
        const desiredPelvisYaw =
          incomingBallFaceYaw !== null ? incomingBallFaceYaw : Math.atan2(moveDirZ, moveDirX);
        const workJ = stepForceDrivenPlayerLocomotion(
          controlled,
          moveDirX,
          moveDirZ,
          desiredSpeed,
          desiredPelvisYaw,
          dt
        );
        recordPlayerWork(controlled, workJ);
      } else {
        stepSmoothLocomotionStageZeroGC(controlled, LocomotionStage.STANDING, controlledHasBall, dt);
        // Active Turf-Cleat Stopping Friction Circle + Static Lock (zero drift when standing!)
        stepForceDrivenPlayerLocomotion(
          controlled,
          0,
          0,
          0,
          incomingBallFaceYaw !== null ? incomingBallFaceYaw : controlled.pelvisYaw,
          dt
        );
      }
    }
  }

  if (state.aiAutoPlayActive) {
    state.chargeIndicator.activeAction = null;
    state.chargeIndicator.power = 0;
    state.bestPassTargetId = null;
  } else {
    // Clamp Goalkeeper inside 18-yard box while holding ball in hands
    if (controlled.isHoldingBall && controlled.role === PlayerRole.GK) {
      const ownGoalX = -getAttackDir(controlled.team) * PITCH_HALF_L;
      const boxEdgeX = ownGoalX + getAttackDir(controlled.team) * (PENALTY_BOX_DEPTH - 1.3);
      const gkHoldMaxZ = PENALTY_BOX_WIDTH * 0.46;
      controlled.pos.x = clamp(
        controlled.pos.x,
        Math.min(ownGoalX + 0.8, boxEdgeX),
        Math.max(ownGoalX - 0.8, boxEdgeX)
      );
      controlled.pos.z = clamp(controlled.pos.z, -gkHoldMaxZ, gkHoldMaxZ);
      controlled.animAction = PlayerAnimAction.GK_HOLD;
      controlled.animTimer = 0.5;
      controlled.animDuration = 1.0;
      controlled.gkHoldTimer -= dt;
    }

    // Exact Arrow-Key Directional Aim Vector + Live FIFA Power Indicator State!
    const aimX = inputLen > 0.05 ? input.moveX : Math.cos(controlled.facing);
    const aimZ = inputLen > 0.05 ? input.moveZ : Math.sin(controlled.facing);

    getPlayerForeheadPosZeroGC(controlled, _foreheadScratch);
    const ctrlStandingForeheadY =
      1.54 * ((controlled.heightM || 1.82) / 1.82) * PLAYER_HEIGHT_SCALE;
    const dCtrlForeheadXZ = Math.hypot(
      state.ball.pos.x - _foreheadScratch.x,
      state.ball.pos.z - _foreheadScratch.z
    );
    const ctrlAttDir = getAttackDir(controlled.team);
    const ctrlInAttackBox =
      controlled.pos.x * ctrlAttDir > PITCH_HALF_L - PENALTY_BOX_DEPTH - 2.0 &&
      Math.abs(controlled.pos.z) < PENALTY_BOX_WIDTH * 0.50;
    const visBallRCtrl = BALL_RADIUS * BALL_VISUAL_SCALE;
    const ctrlHeaderPressNow =
      input.shootJustReleased ||
      input.shootJustPressed ||
      input.lowPassJustReleased ||
      input.throughJustReleased ||
      input.lobJustReleased ||
      input.lobJustPressed;
    const maxJumpForeheadLift =
      controlled.pos.y > 0.04
        ? 0
        : controlled.jumpVelY > 0 || ctrlHeaderPressNow
          ? 0.66 * PLAYER_HEIGHT_SCALE
          : 0;
    const effCtrlForeheadY = Math.min(
      _foreheadScratch.y + maxJumpForeheadLift,
      Math.max(_foreheadScratch.y, state.ball.pos.y)
    );
    const dCtrlForeheadVert = Math.abs(state.ball.pos.y - effCtrlForeheadY);
    const dCtrlForehead3D = Math.hypot(dCtrlForeheadXZ, dCtrlForeheadVert);
    const maxCtrlForeheadXZ =
      visBallRCtrl + (ctrlHeaderPressNow ? 0.40 : 0.26) * PLAYER_WIDTH_SCALE;
    const maxCtrlForehead3D =
      visBallRCtrl + (ctrlHeaderPressNow ? 0.46 : 0.34) * PLAYER_WIDTH_SCALE;
    const ballInHeaderZone =
      state.ball.ownerId === null &&
      state.ball.inGoalNet === null &&
      state.ball.pos.y >= (ctrlInAttackBox ? 1.16 : 1.32) * PLAYER_HEIGHT_SCALE + controlled.pos.y &&
      state.ball.pos.y <= ctrlStandingForeheadY + 0.72 * PLAYER_HEIGHT_SCALE &&
      dCtrlForeheadXZ <= maxCtrlForeheadXZ &&
      dCtrlForehead3D <= maxCtrlForehead3D &&
      dCtrlForeheadVert <= 0.34 * PLAYER_HEIGHT_SCALE &&
      state.ball.pos.y >= _foreheadScratch.y - 0.26 * PLAYER_HEIGHT_SCALE &&
      (state.ball.pos.y <= ctrlStandingForeheadY + 0.48 * PLAYER_HEIGHT_SCALE ||
        controlled.pos.y >= 0.08 ||
        controlled.jumpVelY > 0 ||
        ctrlHeaderPressNow);

    const dCtrlBallXZ = distXZ(controlled.pos, state.ball.pos);
    const minCtrlBootDistXZ = Math.min(
      distXZ(controlled.leftFootWorldPos, state.ball.pos),
      distXZ(controlled.rightFootWorldPos, state.ball.pos)
    );
    const ballInFirstTimeKickZone =
      state.ball.ownerId === null &&
      state.ball.inGoalNet === null &&
      !ballInHeaderZone &&
      (dCtrlBallXZ <= 0.68 * PLAYER_WIDTH_SCALE + visBallRCtrl ||
        (dCtrlBallXZ <= 0.86 * PLAYER_WIDTH_SCALE + visBallRCtrl &&
          minCtrlBootDistXZ <= visBallRCtrl + 0.28 * PLAYER_WIDTH_SCALE)) &&
      state.ball.pos.y <= (ctrlInAttackBox ? 1.04 : 0.78) * PLAYER_HEIGHT_SCALE + controlled.pos.y &&
      state.ball.stealImmunityTimer <= 0.04;

    // Live Charge Indicator tracking for ALL Passes (S, A, E) & Shots (D) when in possession, first-time strike zone, or header zone!
    const canShowPowerBar =
      controlledHasBall ||
      ballInFirstTimeKickZone ||
      ballInHeaderZone ||
      (state.ball.ownerId === null && state.ball.targetReceiverId === controlled.id);

    if (canShowPowerBar) {
      if (input.shootHeld) {
        state.chargeIndicator.activeAction = input.finesseHeld
          ? ActionType.FINESSE_SHOT
          : ActionType.SHOOT;
        state.chargeIndicator.power = input.shootCharge;
      } else if (input.lobHeld) {
        state.chargeIndicator.activeAction = ActionType.LOB_PASS;
        state.chargeIndicator.power = input.lobCharge;
      } else if (input.throughHeld) {
        state.chargeIndicator.activeAction = ActionType.THROUGH_BALL;
        state.chargeIndicator.power = input.throughCharge;
      } else if (input.lowPassHeld) {
        state.chargeIndicator.activeAction = ActionType.LOW_PASS;
        state.chargeIndicator.power = input.lowPassCharge;
      } else {
        state.chargeIndicator.activeAction = null;
        state.chargeIndicator.power = 0;
      }
    } else {
      state.chargeIndicator.activeAction = null;
      state.chargeIndicator.power = 0;
    }

    const previewPower =
      state.chargeIndicator.activeAction === ActionType.LOW_PASS
        ? input.lowPassCharge
        : state.chargeIndicator.activeAction === ActionType.LOB_PASS
          ? input.lobCharge
          : state.chargeIndicator.activeAction === ActionType.THROUGH_BALL
            ? input.throughCharge
            : 0.5;
    const previewTarget = controlledHasBall
      ? findBestPassTarget(
          controlled,
          state.players,
          aimX,
          aimZ,
          state.chargeIndicator.activeAction === ActionType.LOB_PASS,
          Math.max(0.22, previewPower)
        )
      : null;
    state.bestPassTargetId = previewTarget ? previewTarget.id : null;

    const lockChargeFlash = (action: ActionType, pwr: number) => {
      state.chargeIndicator.activeAction = null;
      state.chargeIndicator.lockedAction = action;
      state.chargeIndicator.power = 0;
      state.chargeIndicator.lockedPower = clamp(pwr, 0.16, 1.0);
      state.chargeIndicator.flashTimer = 0.34;
    };

    // Execute Dual-Context FIFA Actions:
    // 1. Goalkeeper Hand Distribution (Charged Throw / Punt)
    if (controlledHasBall && controlled.isHoldingBall && controlled.role === PlayerRole.GK) {
      if (input.lowPassJustReleased) {
        const pwr = Math.max(0.22, input.lowPassCharge);
        lockChargeFlash(ActionType.LOW_PASS, pwr);
        performGoalkeeperDistribution(state, controlled, 'throw', aimX, aimZ, pwr);
      } else if (input.throughJustReleased) {
        const pwr = Math.max(0.26, input.throughCharge);
        lockChargeFlash(ActionType.THROUGH_BALL, pwr);
        performGoalkeeperDistribution(state, controlled, 'throw', aimX, aimZ, pwr);
      } else if (input.lobJustReleased) {
        const pwr = Math.max(0.3, input.lobCharge);
        lockChargeFlash(ActionType.LOB_PASS, pwr);
        performGoalkeeperDistribution(state, controlled, 'punt', aimX, aimZ, pwr);
      } else if (input.shootJustReleased) {
        const pwr = Math.max(0.35, input.shootCharge);
        lockChargeFlash(ActionType.SHOOT, pwr);
        performGoalkeeperDistribution(state, controlled, 'punt', aimX, aimZ, pwr);
      } else if (controlled.gkHoldTimer <= -0.6 && inputLen <= 0.05) {
        performGoalkeeperDistribution(
          state,
          controlled,
          'throw',
          getAttackDir(controlled.team),
          0,
          0.6
        );
      }
    }
    // 1B. Outfield Two-Handed Overhead Throw-In Distribution
    else if (
      controlledHasBall &&
      controlled.role !== PlayerRole.GK &&
      (controlled.isHoldingBall ||
        (state.activeRestart?.type === RestartType.THROW_IN &&
          state.activeRestart.takerId === controlled.id))
    ) {
      if (input.lowPassJustReleased) {
        const pwr = Math.max(0.26, input.lowPassCharge);
        lockChargeFlash(ActionType.LOW_PASS, pwr);
        performOverheadThrowIn(state, controlled, aimX, aimZ, pwr);
      } else if (input.throughJustReleased) {
        const pwr = Math.max(0.32, input.throughCharge);
        lockChargeFlash(ActionType.THROUGH_BALL, pwr);
        performOverheadThrowIn(state, controlled, aimX, aimZ, pwr);
      } else if (input.lobJustReleased) {
        const pwr = Math.max(0.42, input.lobCharge);
        lockChargeFlash(ActionType.LOB_PASS, pwr);
        performOverheadThrowIn(state, controlled, aimX, aimZ, pwr);
      } else if (input.shootJustReleased) {
        const pwr = Math.max(0.48, input.shootCharge);
        lockChargeFlash(ActionType.SHOOT, pwr);
        performOverheadThrowIn(state, controlled, aimX, aimZ, pwr);
      }
    }
    // 2. Outfield Ball Possession OR First-Time One-Touch Strike/Pass/Volley (Loose Ball in Foot/Volley Reach)!
    else if (controlledHasBall || ballInFirstTimeKickZone) {
      stepPendingBallActionPivotZeroGC(state, controlled, dt);
      const executeCtrlKick = (act: ActionType, pwr: number) => {
        const ctrlRt = getOrCreateRealismRuntime(state);
        const ctrlSlot = getPlayerSlot(controlled);
        ctrlRt.pendingKickActive[ctrlSlot] = 0;
        ctrlRt.pendingKickTimer[ctrlSlot] = 0;
        performBallAction(state, controlled, act, aimX, aimZ, pwr);
      };
      if (input.lowPassJustReleased) {
        const pwr = Math.max(0.22, input.lowPassCharge);
        lockChargeFlash(ActionType.LOW_PASS, pwr);
        executeCtrlKick(ActionType.LOW_PASS, pwr);
      } else if (input.lobJustReleased || (ballInFirstTimeKickZone && input.lobJustPressed)) {
        const pwr = Math.max(0.28, input.lobCharge);
        lockChargeFlash(ActionType.LOB_PASS, pwr);
        executeCtrlKick(ActionType.LOB_PASS, pwr);
      } else if (input.throughJustReleased) {
        const pwr = Math.max(0.28, input.throughCharge);
        lockChargeFlash(ActionType.THROUGH_BALL, pwr);
        executeCtrlKick(ActionType.THROUGH_BALL, pwr);
      } else if (input.shootJustReleased || (ballInFirstTimeKickZone && input.shootJustPressed)) {
        const pwr = Math.max(0.32, input.shootCharge);
        const shotAction = input.finesseHeld ? ActionType.FINESSE_SHOT : ActionType.SHOOT;
        lockChargeFlash(shotAction, pwr);
        executeCtrlKick(shotAction, pwr);
      }
    }
    // 3. Airborne Header Duel Zone (physical forehead contact radius)
    else if (ballInHeaderZone) {
      if (input.shootJustReleased || input.shootJustPressed) {
        const pwr = Math.max(0.45, input.shootCharge);
        lockChargeFlash(ActionType.SHOOT, pwr);
        performHeaderAction(state, controlled, 'shot', aimX, aimZ, pwr);
      } else if (input.lowPassJustReleased || input.throughJustReleased) {
        const pwr = Math.max(0.35, input.lowPassCharge || input.throughCharge);
        lockChargeFlash(ActionType.LOW_PASS, pwr);
        performHeaderAction(state, controlled, 'pass', aimX, aimZ, pwr);
      } else if (input.lobJustReleased || input.lobJustPressed) {
        lockChargeFlash(ActionType.LOB_PASS, 0.72);
        performHeaderAction(state, controlled, 'clear', aimX, aimZ, 0.72);
      }
    }
    // 4. Off-Ball Defensive Actions: `A` = Sliding Tackle, `D` = Standing Tackle (`S` off-ball strictly switches player!)
    else if (controlled.slideTimer <= 0 && controlled.tackleCooldown <= 0) {
      if (input.lobJustPressed) {
        performSlideTackle(state, controlled, aimX, aimZ);
      } else if (input.shootJustPressed) {
        performLightStandingTackle(state, controlled, aimX, aimZ);
      }
    }
  }

  // Drive Non-Controlled Players (or ALL 22 Players when 3s Idle AI Autoplay is active)
  stepGoalkeeperDiveAndAerialTakeoff(state, state.aiAutoPlayActive ? '' : controlled.id, dt);
  stepAIBrain(state, input, dt, recordPlayerWork);
  stepNearbyBallCatchAndJumpLungeZeroGC(state, dt);

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (isPlayerSentOff(state, p.id)) {
      p.vel.x = 0;
      p.vel.z = 0;
      p.isSprinting = false;
      p.slideTimer = 0;
      continue;
    }
    if (p.kickTimer > 0) p.kickTimer = Math.max(0, p.kickTimer - dt);
    if (p.headerTimer > 0) p.headerTimer = Math.max(0, p.headerTimer - dt);
    if (p.trapTimer > 0) p.trapTimer = Math.max(0, p.trapTimer - dt);
    if (p.tackleCooldown > 0) p.tackleCooldown = Math.max(0, p.tackleCooldown - dt);
    if (p.animTimer > 0 && !p.isHoldingBall) {
      p.animTimer = Math.max(0, p.animTimer - dt);
      if (p.animTimer === 0) p.animAction = PlayerAnimAction.NONE;
    }

    // Advance realistic ground-sliding tackle turf friction, feet-first heading lock, active boot sweep & grounded stop!
    if (p.slideTimer > 0) {
      p.slideTimer = Math.max(0, p.slideTimer - dt);
      if (Math.abs(p.slideDirX) > 0.05 || Math.abs(p.slideDirZ) > 0.05) {
        const slideYaw = Math.atan2(p.slideDirZ, p.slideDirX);
        p.pelvisYaw = slideYaw;
        p.facing = slideYaw;
        p.pelvisYawVel = 0;
        p.turnRate = 0;
      }
      const slideFriction = Math.exp(-(p.slideTimer < 0.22 ? 9.0 : 2.45) * dt);
      p.vel.x *= slideFriction;
      p.vel.z *= slideFriction;
      if (p.slideTimer === 0 && Math.hypot(p.vel.x, p.vel.z) < 0.45) {
        p.vel.x = 0;
        p.vel.z = 0;
      }
      evaluateActiveSlideSweep(state, p);
      if (p.slideTimer > 0.25 && Math.hypot(p.vel.x, p.vel.z) > 3.2) {
        state.slideSprayEvent = { x: p.pos.x, z: p.pos.z, active: true };
      }
    }

    stepDynamicCoMStability(p, dt);

    const isActiveFieldCarrier =
      state.ball.ownerId === p.id &&
      !p.isHoldingBall &&
      state.activeRestart?.takerId !== p.id;
    const rawNextX = p.pos.x + p.vel.x * dt;
    const rawNextZ = p.pos.z + p.vel.z * dt;
    if (isActiveFieldCarrier) {
      const inGoalMouthBand = Math.abs(rawNextZ) < GOAL_HALF_W - 0.22;
      const maxCarryX = inGoalMouthBand ? PITCH_HALF_L + 0.8 : PITCH_HALF_L - 0.34;
      const maxCarryZ = PITCH_HALF_W - 0.34;
      if (Math.abs(rawNextX) > maxCarryX) {
        p.pos.x = Math.sign(rawNextX) * maxCarryX;
        if (p.vel.x * Math.sign(rawNextX) > 0) p.vel.x *= -0.15;
      } else {
        p.pos.x = rawNextX;
      }
      if (Math.abs(rawNextZ) > maxCarryZ) {
        p.pos.z = Math.sign(rawNextZ) * maxCarryZ;
        if (p.vel.z * Math.sign(rawNextZ) > 0) p.vel.z *= -0.15;
      } else {
        p.pos.z = rawNextZ;
      }
    } else {
      p.pos.x = clamp(rawNextX, -PITCH_HALF_L - 1.5, PITCH_HALF_L + 1.5);
      p.pos.z = clamp(rawNextZ, -PITCH_HALF_W - 1.5, PITCH_HALF_W + 1.5);
    }

    // Task 3: Continuous speed-proportional stride oscillator & world-space plant-foot pinning
    stepStrideOscillatorAndFootLocking(p, dt);

    // Task 6: Dual-Reservoir Physiological Fatigue (Anaerobic Buffer + Match Work Ceiling) & 3D Vertical Jump
    const slot = (p.team === TeamSide.HOME ? 0 : 11) + p.index;
    stepDualReservoirFatigueAndVertical(p, _frameWorkJoules[slot] || 0, dt);

    // Task 4: Tri-Partite Angular Decoupling (Pelvis Heading, Upper-Torso Twist ±42°, Head-Scan Gimbal ±65°)
    stepTriPartiteTorsoAndHeadGimbal(
      p,
      state.ball,
      state.players,
      state.ball.ownerId === p.id,
      dt
    );
  }

  stepPlayerWearAndSweatZeroGC(state, getOrCreateRealismRuntime(state), dt);
  stepProactiveAerialControlPrepZeroGC(state, dt);
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    _preColX[i] = p.pos.x;
    _preColZ[i] = p.pos.z;
  }
  stepCollisionAndRigidBodyWorld(state, dt);
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (
      !isPlayerSentOff(state, p.id) &&
      (Math.abs(p.pos.x - _preColX[i]) > 1e-5 || Math.abs(p.pos.z - _preColZ[i]) > 1e-5)
    ) {
      stepStrideOscillatorAndFootLocking(p, 0);
    }
    if (
      p.callForBallTimer > 0.05 &&
      p.gestureDuration - p.callForBallTimer < 0.045 &&
      p.vel.x * p.vel.x + p.vel.z * p.vel.z < 2.56 * 2.56
    ) {
      p.callForBallTimer = 0;
      p.gestureTimer = 0;
    }
  }
  resolveBallInteractions(state);

  const outcome = stepBallPhysics(state, dt);
  getOrCreateCollisionRuntime(state).worldSteppedThisFrame = false;

  if (state.sounds.postHit) {
    onRefereeBallTouch(state, null, 'POST_REBOUND');
  }

  if (outcome.scoredTeam) {
    state.activeRestart = null;
    clearRefereeTransientState(state);
    if (outcome.scoredTeam === TeamSide.HOME) {
      state.stats.homeScore++;
      state.kickoffTeam = TeamSide.AWAY;
    } else {
      state.stats.awayScore++;
      state.kickoffTeam = TeamSide.HOME;
    }
    const lastTouchPlayer = state.players.find((p) => p.id === state.ball.lastTouchPlayerId);
    const isOwnGoal =
      !!lastTouchPlayer &&
      lastTouchPlayer.team !== outcome.scoredTeam &&
      lastTouchPlayer.role !== PlayerRole.GK;
    const scorer =
      lastTouchPlayer && lastTouchPlayer.team === outcome.scoredTeam
        ? lastTouchPlayer
        : isOwnGoal
          ? lastTouchPlayer
          : state.players.find(
              (p) => p.team === outcome.scoredTeam && p.role === PlayerRole.ST
            ) || state.players.find((p) => p.team === outcome.scoredTeam);
    const viaHeader =
      !isOwnGoal &&
      (state.ball.activePassType === ActionType.HEADER_SHOT ||
        (scorer && scorer.headerTimer > 0));
    const scorerLabel = scorer
      ? `${scorer.name} (#${scorer.shirtNumber})${isOwnGoal ? ' (OG)' : viaHeader ? ' · Header!' : ''}`
      : outcome.scoredTeam;
    state.stats.lastEventBanner = `GOAL! ${scorerLabel}`;
    state.stats.bannerTimer = 2.15;
    state.phase = MatchPhase.GOAL_CELEBRATION;
    state.phaseTimer = 2.2;
    state.hitstopTimer = 0;
    state.cameraTrauma = 0;
    state.goalNetRipple = {
      side: outcome.scoredTeam === TeamSide.HOME ? TeamSide.AWAY : TeamSide.HOME,
      timer: 1.4,
    };
    state.sounds.goalCheer = true;
    state.sounds.whistleShort = true;
    return;
  }

  const { stoppageInfraction } = stepReferee(state);
  if (stoppageInfraction) {
    let issuedCard: 'YELLOW' | 'RED' | null = null;
    if (stoppageInfraction.severity === 'YELLOW' || stoppageInfraction.severity === 'RED') {
      issuedCard = issueRefereeCard(
        state,
        stoppageInfraction.offender,
        stoppageInfraction.severity,
        stoppageInfraction.reason
      );
    }

    const takerTeamLabel =
      stoppageInfraction.restartTeam === TeamSide.HOME ? 'Pulse XI' : 'Athletic AI';
    const toastTitle =
      stoppageInfraction.kind === 'OFFSIDE'
        ? 'OFFSIDE — INDIRECT FK'
        : stoppageInfraction.restartType === RestartType.PK
          ? 'PENALTY KICK!'
          : issuedCard === 'RED'
            ? 'RED CARD!'
            : issuedCard === 'YELLOW'
              ? 'YELLOW CARD'
              : 'DIRECT FREE KICK';
    const toastKind =
      stoppageInfraction.kind === 'OFFSIDE'
        ? 'OFFSIDE'
        : stoppageInfraction.restartType === RestartType.PK
          ? 'PENALTY'
          : issuedCard === 'RED'
            ? 'RED'
            : issuedCard === 'YELLOW'
              ? 'YELLOW'
              : 'FOUL';

    pushRefereeToast(
      state,
      {
        title: toastTitle,
        detail: `${stoppageInfraction.reason} · ${takerTeamLabel}`,
        kind: toastKind,
      },
      2.8
    );

    if (issuedCard === 'RED' || stoppageInfraction.restartType === RestartType.PK) {
      state.sounds.whistleLong = true;
    } else {
      state.sounds.whistleShort = true;
    }

    state.stats.lastEventBanner = `${toastTitle} — ${takerTeamLabel}`;
    state.stats.bannerTimer = 2.0;
    arrangeSetPieceRestart(
      state,
      stoppageInfraction.restartType,
      stoppageInfraction.restartTeam,
      stoppageInfraction.spot.x,
      stoppageInfraction.spot.z
    );
    return;
  }

  if (outcome.outOfBoundsReset) {
    const { pos, team, label } = outcome.outOfBoundsReset;
    const restartKind =
      label === 'Corner Kick'
        ? RestartType.CORNER
        : label === 'Goal Kick'
          ? RestartType.GOAL_KICK
          : RestartType.THROW_IN;

    arrangeSetPieceRestart(state, restartKind, team, pos.x, pos.z);
    state.stats.lastEventBanner = `${label} — ${team === TeamSide.HOME ? 'Pulse XI' : 'Athletic AI'}`;
    state.stats.bannerTimer = 1.5;
    state.sounds.whistleShort = true;
  }
}

/**
 * Item 8: Extended-Leg Reach Step (0.50m..1.08m) & Large-Step Horizontal Jumping Bound Lunge (1.08m..1.88m)
 * when a pass or loose ball travels close by an alert outfield player.
 * Zero-GC, bounded to at most 1 lunging player per team per frame.
 */
export function stepNearbyBallCatchAndJumpLungeZeroGC(
  state: MatchEngineState,
  _dt: number
): void {
  if (state.phase !== MatchPhase.LIVE) return;
  const ball = state.ball;
  if (ball.ownerId !== null || ball.inGoalNet !== null) return;

  const bvx = ball.vel.x;
  const bvz = ball.vel.z;
  const bHorizSpd = Math.hypot(bvx, bvz);
  // Active for slow, medium, and fast passes (3.6..31.5 m/s) up to jumping header height (1.85 * H)
  if (bHorizSpd < 3.6 || bHorizSpd > 31.5) return;
  if (ball.pos.y > 1.85 * PLAYER_HEIGHT_SCALE) return;

  const rt = getOrCreateRealismRuntime(state);
  let bestHomeIdx = -1;
  let bestHomeDist = 999;
  let bestHomeT = 0;
  let bestAwayIdx = -1;
  let bestAwayDist = 999;
  let bestAwayT = 0;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) continue;
    if (
      p.pos.y > 0.04 ||
      p.jumpVelY > 0.01 ||
      p.slideTimer > 0 ||
      p.kickTimer > 0 ||
      p.headerTimer > 0 ||
      p.diveTimer > 0 ||
      p.tackleCooldown > 0 ||
      p.stamina <= 6
    ) {
      continue;
    }
    if (ball.lastTouchPlayerId === p.id) continue;
    const slot = getPlayerSlot(p);
    if (rt.catchLungeCooldown22[slot] > 0 || rt.pendingKickActive[slot] !== 0) continue;

    const rx = ball.pos.x - p.pos.x;
    const rz = ball.pos.z - p.pos.z;
    const curDist = Math.hypot(rx, rz);
    if (curDist < 0.34 || curDist > 3.65) continue;

    const rvx = bvx - p.vel.x * 0.5;
    const rvz = bvz - p.vel.z * 0.5;
    // Skip if ball is already receding away from player
    if (rx * rvx + rz * rvz > 0.25 * curDist) continue;

    const rvSq = rvx * rvx + rvz * rvz;
    const tStar = rvSq > 0.25 ? clamp(-(rx * rvx + rz * rvz) / rvSq, 0, 0.26) : 0;
    const ix = ball.pos.x + bvx * tStar;
    const iz = ball.pos.z + bvz * tStar;
    const closestDist = Math.hypot(ix - p.pos.x, iz - p.pos.z);
    if (closestDist < 0.36 || closestDist > 1.88) continue;

    const perpMiss = Math.abs((-rx * bvz + rz * bvx) / bHorizSpd);
    const predBallY = ball.pos.y + ball.vel.y * tStar - 0.5 * BALL_GRAVITY * tStar * tStar;
    // Friendly receivers on routine low passes should run and trap normally instead of launching tackle lunges
    if (ball.lastTouchTeam === p.team && predBallY < 0.92 * PLAYER_HEIGHT_SCALE && closestDist > 0.95) {
      continue;
    }
    if (
      ball.lastTouchTeam === p.team &&
      ball.targetReceiverId === p.id &&
      predBallY < 0.78 * PLAYER_HEIGHT_SCALE &&
      closestDist > 0.35
    ) {
      continue;
    }
    // For incoming passes dead-on to body/feet (< 0.20m lateral miss up to waist height), let clean first-touch trap control it; for passes moving beside/high, reach leg or jump!
    if (perpMiss < 0.20 && predBallY < 0.74 * PLAYER_HEIGHT_SCALE) continue;

    // Non-targeted defenders still react inside reach up to driven pass speed, without teleporting across 25m+ rockets
    if (p.id !== ball.targetReceiverId && bHorizSpd > 23.5) {
      continue;
    }

    if (p.team === TeamSide.HOME) {
      if (closestDist < bestHomeDist) {
        bestHomeDist = closestDist;
        bestHomeIdx = i;
        bestHomeT = tStar;
      }
    } else {
      if (closestDist < bestAwayDist) {
        bestAwayDist = closestDist;
        bestAwayIdx = i;
        bestAwayT = tStar;
      }
    }
  }

  for (let side = 0; side < 2; side++) {
    const idx = side === 0 ? bestHomeIdx : bestAwayIdx;
    if (idx < 0) continue;
    const closestDist = side === 0 ? bestHomeDist : bestAwayDist;
    const tStar = side === 0 ? bestHomeT : bestAwayT;
    const p = state.players[idx];
    const slot = getPlayerSlot(p);

    const ix = ball.pos.x + bvx * tStar;
    const iz = ball.pos.z + bvz * tStar;
    const rawIy = ball.pos.y + ball.vel.y * tStar - 0.5 * BALL_GRAVITY * tStar * tStar;
    const iy = clamp(rawIy, 0.045, 1.85 * PLAYER_HEIGHT_SCALE);
    const dx = ix - p.pos.x;
    const dz = iz - p.pos.z;
    const dLen = Math.hypot(dx, dz) || 1;
    const ux = dx / dLen;
    const uz = dz / dLen;
    const live = readLiveSkillsZeroGC(p);
    const curSpd = Math.hypot(p.vel.x, p.vel.z);

    if (iy >= 0.92 * PLAYER_HEIGHT_SCALE) {
      // Airborne/waist-to-head passing ball -> active athletic jump + reach to trap/head/intercept it!
      const neededLift = clamp(iy - 0.85 * PLAYER_HEIGHT_SCALE, 0.16, 0.72 * PLAYER_HEIGHT_SCALE);
      const jumpVy = clamp(
        Math.sqrt(2.0 * PLAYER_JUMP_GRAVITY * neededLift) * live.aerialJumpImpulseMult,
        2.35,
        5.85
      );
      p.jumpVelY = Math.max(p.jumpVelY, jumpVy);
      const jumpChaseSpd = clamp(
        Math.max(curSpd * 0.96, 3.6 + live.effSpeedNorm * 1.35),
        3.6,
        Math.min(p.topSpeedMps, 7.6)
      );
      p.vel.x = p.vel.x * 0.30 + ux * jumpChaseSpd * 0.70;
      p.vel.z = p.vel.z * 0.30 + uz * jumpChaseSpd * 0.70;
      triggerPlayerAnim(
        p,
        iy >= 1.32 * PLAYER_HEIGHT_SCALE ? PlayerAnimAction.HEADER : PlayerAnimAction.TRAP,
        0.34
      );
      rt.aerialPrepBand22[slot] = iy >= 1.32 * PLAYER_HEIGHT_SCALE ? 3 : 2;
      rt.aerialPrepTimer22[slot] = Math.max(rt.aerialPrepTimer22[slot], 0.30);
      rt.aerialPrepHeight22[slot] = iy;
      rt.pelvisWhipLeadYaw[slot] = Math.atan2(uz, ux);
      rt.pelvisWhipTimer[slot] = Math.max(rt.pelvisWhipTimer[slot], 0.20);
      rt.catchLungeCooldown22[slot] = 0.74;
    } else if (closestDist < 1.22) {
      // Extended-Leg Step-Up Reach (0.36m .. 1.22m): grounded stride + outstretched/raised leg to put foot on passing ball
      const stepSpd = clamp(
        Math.max(curSpd * 0.96, 3.25 + live.effSpeedNorm * 1.35),
        3.25,
        Math.min(p.topSpeedMps, 7.2)
      );
      p.vel.x = p.vel.x * 0.28 + ux * stepSpd * 0.72;
      p.vel.z = p.vel.z * 0.28 + uz * stepSpd * 0.72;
      triggerPlayerAnim(p, PlayerAnimAction.LIGHT_TACKLE, 0.30);
      setBootContactTargetZeroGC(rt, p, ix, clamp(iy, 0.055, 0.85 * PLAYER_HEIGHT_SCALE), iz, 1.0);
      if (iy >= 0.18 * PLAYER_HEIGHT_SCALE) {
        const sideCross = Math.cos(p.facing) * uz - Math.sin(p.facing) * ux;
        rt.raisedFootHeight22[slot] = clamp(iy, 0.18 * PLAYER_HEIGHT_SCALE, 0.85 * PLAYER_HEIGHT_SCALE);
        rt.raisedFootTimer22[slot] = Math.max(rt.raisedFootTimer22[slot], 0.28);
        rt.raisedFootSide22[slot] = sideCross >= 0 ? 1 : -1;
      }
      rt.pelvisWhipLeadYaw[slot] = Math.atan2(uz, ux);
      rt.pelvisWhipTimer[slot] = Math.max(rt.pelvisWhipTimer[slot], 0.18);
      rt.catchLungeCooldown22[slot] = 0.56;
    } else {
      // Outer Athletic Jumping Bound Lunge (1.22m .. 1.88m): horizontal jump + leg extension to cut off pass
      const jumpVy = 1.65 + clamp((closestDist - 1.22) * 0.32, 0, 0.28);
      p.jumpVelY = Math.max(p.jumpVelY, jumpVy);
      const boundSpd = clamp(
        Math.max(curSpd * 0.96, 4.35 + live.effSpeedNorm * 1.45),
        4.35,
        Math.min(p.topSpeedMps, 7.8)
      );
      p.vel.x = p.vel.x * 0.22 + ux * boundSpd * 0.78;
      p.vel.z = p.vel.z * 0.22 + uz * boundSpd * 0.78;
      triggerPlayerAnim(p, PlayerAnimAction.LIGHT_TACKLE, 0.34);
      setBootContactTargetZeroGC(rt, p, ix, clamp(iy, 0.060, 0.85 * PLAYER_HEIGHT_SCALE), iz, 1.0);
      if (iy >= 0.18 * PLAYER_HEIGHT_SCALE) {
        const sideCross = Math.cos(p.facing) * uz - Math.sin(p.facing) * ux;
        rt.raisedFootHeight22[slot] = clamp(iy, 0.18 * PLAYER_HEIGHT_SCALE, 0.85 * PLAYER_HEIGHT_SCALE);
        rt.raisedFootTimer22[slot] = Math.max(rt.raisedFootTimer22[slot], 0.30);
        rt.raisedFootSide22[slot] = sideCross >= 0 ? 1 : -1;
      }
      rt.pelvisWhipLeadYaw[slot] = Math.atan2(uz, ux);
      rt.pelvisWhipTimer[slot] = Math.max(rt.pelvisWhipTimer[slot], 0.22);
      rt.catchLungeCooldown22[slot] = 0.76;
    }
  }
}

/**
 * Proactive 3-Band Aerial Ball Control Anticipation (0.04..0.44s ahead of contact, Zero-GC):
 * - Band 1 (0.21..0.82 * H): Raised leg/thigh cradle preparation (`raisedFootHeight22`, `raisedFootTimer22`, `raisedFootSide22`)
 * - Band 2 (0.82..1.28 * H): Sternum chest hyperextension opening (`aerialPrepBand22 = 2`)
 * - Band 3 (1.28..2.48 * H): Header bow anticipation + timed vertical jump takeoff (`aerialPrepBand22 = 3`)
 * Strictly gated to facing/targeted/active players so passive bystanders NEVER skip rigid-body CCD.
 */
export function stepProactiveAerialControlPrepZeroGC(
  state: MatchEngineState,
  dt: number
): void {
  void dt;
  const { ball, players } = state;
  if (ball.ownerId !== null || ball.inGoalNet !== null || state.phase !== MatchPhase.LIVE) {
    return;
  }
  const hScale = PLAYER_HEIGHT_SCALE;
  if (ball.pos.y < 0.19 * hScale && ball.vel.y <= 0.35) {
    return;
  }

  const rt = getOrCreateRealismRuntime(state);
  const bvx = ball.vel.x;
  const bvy = ball.vel.y;
  const bvz = ball.vel.z;
  const bHorizSpd = Math.hypot(bvx, bvz);
  if (bHorizSpd > 28.0) return;

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (
      p.role === PlayerRole.GK ||
      p.slideTimer > 0 ||
      p.diveTimer > 0 ||
      p.tackleCooldown > 0 ||
      isPlayerSentOff(state, p.id)
    ) {
      continue;
    }

    const isTargeted = ball.targetReceiverId === p.id;
    const pSpd = Math.hypot(p.vel.x, p.vel.z);
    // Passive stationary non-targeted bystanders must NOT trigger proactive aerial prep
    if (
      !isTargeted &&
      pSpd < 0.35 &&
      p.tacticalIntent !== TacticalIntent.PRESS_BALL &&
      p.tacticalIntent !== TacticalIntent.CUT_PASS_LANE &&
      p.callForBallTimer <= 0
    ) {
      continue;
    }

    // Solve closest horizontal approach within [0.02, 0.44]s lookahead
    const relX = ball.pos.x - p.pos.x;
    const relZ = ball.pos.z - p.pos.z;
    const dNowSq = relX * relX + relZ * relZ;
    if (dNowSq > 9.5 * 9.5) continue;

    const rvx = bvx - p.vel.x;
    const rvz = bvz - p.vel.z;
    const rvSq = rvx * rvx + rvz * rvz;
    const tHit = rvSq > 0.04 ? clamp(-(relX * rvx + relZ * rvz) / rvSq, 0.02, 0.44) : 0.08;

    const predX = ball.pos.x + bvx * tHit;
    const predZ = ball.pos.z + bvz * tHit;
    const predPx = p.pos.x + p.vel.x * tHit;
    const predPz = p.pos.z + p.vel.z * tHit;
    const dHitXZ = Math.hypot(predX - predPx, predZ - predPz);
    const maxPrepXZ = isTargeted ? 1.55 : 1.15;
    if (dHitXZ > maxPrepXZ) continue;

    const dNow = Math.sqrt(dNowSq) || 1;
    const facingBallDot = (Math.cos(p.facing) * relX + Math.sin(p.facing) * relZ) / dNow;
    if (facingBallDot < 0.24) continue;

    const predY = Math.max(
      BALL_RADIUS,
      ball.pos.y + bvy * tHit - 0.5 * BALL_GRAVITY * tHit * tHit
    );
    const relPredY = predY - p.pos.y;
    const slot = getPlayerSlot(p);
    if (slot < 0) continue;

    if (relPredY >= 0.21 * hScale && relPredY < 0.85 * hScale) {
      rt.aerialPrepBand22[slot] = 1;
      rt.aerialPrepTimer22[slot] = Math.max(rt.aerialPrepTimer22[slot], 0.24);
      rt.aerialPrepHeight22[slot] = predY;
      const faceX = Math.cos(p.facing);
      const faceZ = Math.sin(p.facing);
      const sideCross = faceX * (predZ - p.pos.z) - faceZ * (predX - p.pos.x);
      rt.raisedFootHeight22[slot] = clamp(relPredY, 0.21 * hScale, 0.78 * hScale);
      rt.raisedFootTimer22[slot] = Math.max(rt.raisedFootTimer22[slot], 0.22);
      rt.raisedFootSide22[slot] = sideCross >= 0 ? 1 : -1;
      setBootContactTargetZeroGC(rt, p, predX, clamp(predY - BALL_RADIUS * 0.4, 0.14, 0.78 * hScale), predZ, 0.84);
    } else if (relPredY >= 0.85 * hScale && relPredY < 1.43 * hScale) {
      rt.aerialPrepBand22[slot] = 2;
      rt.aerialPrepTimer22[slot] = Math.max(rt.aerialPrepTimer22[slot], 0.26);
      rt.aerialPrepHeight22[slot] = predY;
    } else if (relPredY >= 1.43 * hScale && relPredY <= 2.48 * hScale) {
      rt.aerialPrepBand22[slot] = 3;
      rt.aerialPrepTimer22[slot] = Math.max(rt.aerialPrepTimer22[slot], 0.28);
      rt.aerialPrepHeight22[slot] = predY;
      // Timed vertical jump takeoff when ball arrives above standing forehead height
      const standingForeheadY = 1.54 * ((p.heightM || 1.82) / 1.82) * hScale;
      if (
        predY > standingForeheadY + 0.12 &&
        tHit <= 0.34 &&
        p.pos.y <= 0.03 &&
        p.jumpVelY <= 0.05 &&
        dHitXZ <= 1.25
      ) {
        const neededLift = clamp(predY - standingForeheadY + 0.05, 0.14, 0.78 * hScale);
        const jumpMult = readLiveSkillsZeroGC(p).aerialJumpImpulseMult;
        p.jumpVelY = clamp(Math.sqrt(2.0 * PLAYER_JUMP_GRAVITY * neededLift) * jumpMult, 2.8, 7.2);
      }
    }
  }
}


