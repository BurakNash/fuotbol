import { integrateQuaternionFromSpin } from './ballPhysics6DOF';
import { clampDribbleBallAgainstObstaclesZeroGC } from './collision';
import {
  BALL_GRAVITY,
  BALL_RADIUS,
  BALL_VISUAL_SCALE,
  FIRST_TOUCH_CONTROL_SCALE,
  GOAL_HALF_W,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
  TURF_SURFACE_PROFILES,
} from './constants';
import { clamp } from './physics';
import {
  getOrCreateRealismRuntime,
  getPlayerSlot,
  KineticPitchVfxKind,
  pushKineticPitchEventZeroGC,
  pushVfxEventZeroGC,
  recordBallImpactNormal,
  setBootContactTargetZeroGC,
  surfaceTurfVfxKind,
  VfxKind,
} from './realismRuntime';
import { isPlayerSentOff } from './refereeFSM';
import { injectCoMPerturbation } from './biomechanics';
import {
  computeExplosiveDribbleSkill01,
  getGiftedSkillRankZeroGC,
  GiftedSkillId,
  readLiveSkillsZeroGC,
  triggerDefenderWeightShiftFreezeZeroGC,
  triggerKnockOnSurgeZeroGC,
} from './skills';
import {
  BallState,
  MatchEngineState,
  PlayerRole,
  PlayerState,
  TurfSurfacePreset,
} from './types';

export { computeExplosiveDribbleSkill01 };

export const MAX_SPRINT_DRIBBLE_DIST = 0.82;
export const MAX_JOG_DRIBBLE_DIST = 0.64;

export interface FirstTouchRecoilOut {
  trapDur: number;
  absorbKeep: number;
  recoilDist: number;
}

const _firstTouchOut: FirstTouchRecoilOut = {
  trapDur: 0.32,
  absorbKeep: 0.55,
  recoilDist: 0.48,
};

/**
 * Measures clear open forward dribble runway (meters, [0..maxProbe]) along (dirX, dirZ), Zero-GC.
 * Accounts for pitch touchline/goal-line margins and opposing outfield defenders (with 0.24s velocity lead)
 * inside a progressive lateral interception corridor.
 */
export function measureForwardDribbleSpaceZeroGC(
  carrier: PlayerState,
  dirX: number,
  dirZ: number,
  players: readonly PlayerState[],
  state?: MatchEngineState,
  maxProbe = 20.0
): number {
  const dirLen = Math.hypot(dirX, dirZ);
  if (dirLen < 1e-4) return 0;
  const nx = dirX / dirLen;
  const nz = dirZ / dirLen;

  let maxBoundaryDist = maxProbe;
  const marginX = PITCH_HALF_L - 3.6;
  const marginZ = PITCH_HALF_W - 3.6;
  if (nx > 0.05) {
    maxBoundaryDist = Math.min(maxBoundaryDist, Math.max(0, (marginX - carrier.pos.x) / nx));
  } else if (nx < -0.05) {
    maxBoundaryDist = Math.min(maxBoundaryDist, Math.max(0, (-marginX - carrier.pos.x) / nx));
  }
  if (nz > 0.05) {
    maxBoundaryDist = Math.min(maxBoundaryDist, Math.max(0, (marginZ - carrier.pos.z) / nz));
  } else if (nz < -0.05) {
    maxBoundaryDist = Math.min(maxBoundaryDist, Math.max(0, (-marginZ - carrier.pos.z) / nz));
  }

  let clearRunway = maxBoundaryDist;
  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (
      opp.team === carrier.team ||
      opp.role === PlayerRole.GK ||
      (state && isPlayerSentOff(state, opp.id))
    ) {
      continue;
    }
    const ox = opp.pos.x + opp.vel.x * 0.24 - carrier.pos.x;
    const oz = opp.pos.z + opp.vel.z * 0.24 - carrier.pos.z;
    const fwd = ox * nx + oz * nz;
    if (fwd < -0.35 || fwd > clearRunway) continue;
    const lat = Math.abs(-ox * nz + oz * nx);
    const corridorHalfW = 2.6 + Math.max(0, fwd) * 0.1;
    if (lat < corridorHalfW) {
      const effectiveBlockDist = Math.max(0, Math.hypot(ox, oz) - 0.55);
      if (effectiveBlockDist < clearRunway) {
        clearRunway = effectiveBlockDist;
      }
    }
  }
  return clamp(clearRunway, 0, maxProbe);
}

/**
 * Stride-synced foot-contact dribble & directional chest-cushion solver (Zero-GC).
 * - Close Control (default while jogging, turning, or sprinting in traffic):
 *   Couples ball directly to the live 3D striking boot along the player's instantaneous
 *   movement vector so the ball physically touches the feet on every stride and never drifts
 *   sideways or becomes disoriented during turns.
 * - Deliberate Long-Distance Sprint Knock-On:
 *   Strictly gated on straight-ahead sprinting into >= 8.2m of clear open space with low turn rate,
 *   allowing the carrier to push the ball further ahead (1.22m..2.38m) between explosive strides.
 */
export function stepDiscreteDribbleTouchZeroGC(
  state: MatchEngineState,
  owner: PlayerState,
  dt: number
): void {
  const { ball } = state;
  const rt = getOrCreateRealismRuntime(state);
  const slot = getPlayerSlot(owner);
  const surface = state.surface ?? TurfSurfacePreset.DRY_GRASS;
  const prof =
    TURF_SURFACE_PROFILES[surface] ?? TURF_SURFACE_PROFILES[TurfSurfacePreset.DRY_GRASS];

  // Reset dribble touch cooldown cleanly on possession change
  if (rt.lastOwnerId !== owner.id) {
    rt.lastOwnerId = owner.id;
    rt.dribbleTouchCooldown = 0;
    rt.dribblePrevSin = Math.sin(owner.stridePhase);
  }
  if (rt.dribbleTouchCooldown > 0) {
    rt.dribbleTouchCooldown = Math.max(0, rt.dribbleTouchCooldown - dt);
  }

  // Hard airborne freedom invariant: an outfielder NEVER tethers a high ball in mid-air,
  // while keeping normal ground/ankle/low-shin hops cleanly controlled under foot!
  if (
    !owner.isHoldingBall &&
    (ball.pos.y > owner.pos.y + 0.86 ||
      (ball.pos.y > owner.pos.y + BALL_RADIUS + 0.36 && ball.vel.y > 1.35))
  ) {
    ball.ownerId = null;
    ball.targetReceiverId = owner.id;
    if (slot >= 0) {
      rt.knockOnTouchTimer[slot] = 0;
      rt.knockOnTouchKind[slot] = 0;
    }
    return;
  }

  const prevBallX = ball.pos.x;
  const prevBallZ = ball.pos.z;
  const ownerSpd = Math.hypot(owner.vel.x, owner.vel.z);
  const cosF = Math.cos(owner.facing);
  const sinF = Math.sin(owner.facing);
  const moveDirX = ownerSpd > 0.12 ? owner.vel.x / ownerSpd : cosF;
  const moveDirZ = ownerSpd > 0.12 ? owner.vel.z / ownerSpd : sinF;

  // Measure open forward grass runway & explosive dribbling skill [0..1]
  const openSpaceAhead =
    owner.isSprinting && !owner.isHoldingBall
      ? measureForwardDribbleSpaceZeroGC(owner, moveDirX, moveDirZ, state.players, state, 22.0)
      : 0;
  const dribbleSkill01 = computeExplosiveDribbleSkill01(owner);
  const liveOwner = readLiveSkillsZeroGC(owner);

  // Immediately unlock active sprint/stride dribbling after ground ball control (eliminate trap-timer dead zone while running)
  const isAerialKnockOnRunning = rt.knockOnTouchTimer[slot] > 0 && !owner.isHoldingBall;
  const isStationaryHoldUpShield = owner.shielding >= 0.28 && ownerSpd <= 1.35;
  if (!owner.isHoldingBall && owner.trapTimer > 0 && owner.trapStyle === 'foot' && (owner.isSprinting || ownerSpd > 1.8) && ball.pos.y <= owner.pos.y + BALL_RADIUS + 0.32) {
    owner.trapTimer = Math.max(0, owner.trapTimer - dt * 2.6);
  }
  const maxActiveTrapGate = owner.isSprinting ? 0.11 : ownerSpd > 1.8 ? 0.075 : 0.03;
  const inDiscreteGate =
    !owner.isHoldingBall &&
    !isAerialKnockOnRunning &&
    owner.trapTimer <= maxActiveTrapGate &&
    !isStationaryHoldUpShield &&
    ownerSpd > 0.16;

  if (isAerialKnockOnRunning) {
    rt.knockOnTouchTimer[slot] = Math.max(0, rt.knockOnTouchTimer[slot] - dt);
    rt.dribblePrevSin = Math.sin(owner.stridePhase);

    if (ball.pos.y > BALL_RADIUS + 0.008 || ball.vel.y > 0.04) {
      ball.vel.y -= BALL_GRAVITY * 1.18 * dt;
      ball.pos.y += ball.vel.y * dt;
      if (ball.pos.y <= BALL_RADIUS) {
        ball.pos.y = BALL_RADIUS;
        // Never bounce back up to knee height while owned
        ball.vel.y = 0;
      }
    } else {
      ball.pos.y = BALL_RADIUS;
      ball.vel.y = 0;
      const gSpd = Math.hypot(ball.vel.x, ball.vel.z);
      if (gSpd > 0.08) {
        const nextG = Math.max(0, gSpd - prof.rollDecel * dt);
        const ratio = nextG / gSpd;
        ball.vel.x *= ratio;
        ball.vel.z *= ratio;
      }
    }

    ball.pos.x += ball.vel.x * dt;
    ball.pos.z += ball.vel.z * dt;

    const kDx = ball.pos.x - owner.pos.x;
    const kDz = ball.pos.z - owner.pos.z;
    const kDist = Math.hypot(kDx, kDz);
    const desiredDist = Math.max(1.0, rt.knockOnDesiredDist[slot]);
    if (kDist >= desiredDist && kDist > 1e-4) {
      const clampDist = Math.min(kDist, desiredDist * 1.03);
      ball.pos.x = owner.pos.x + (kDx / kDist) * clampDist;
      ball.pos.z = owner.pos.z + (kDz / kDist) * clampDist;
      const kSpd = Math.hypot(ball.vel.x, ball.vel.z);
      if (kSpd > ownerSpd * 0.86) {
        const damp = (ownerSpd * 0.86) / kSpd;
        ball.vel.x *= damp;
        ball.vel.z *= damp;
      }
    }
    if (
      rt.knockOnTouchTimer[slot] <= 0.12 &&
      ball.pos.y <= BALL_RADIUS + 0.14 &&
      kDist <= 0.56 * PLAYER_WIDTH_SCALE
    ) {
      rt.knockOnTouchTimer[slot] = 0;
      rt.knockOnTouchKind[slot] = 0;
    }
    if (rt.knockOnTouchTimer[slot] === 0) {
      rt.knockOnTouchKind[slot] = 0;
    }
  } else if (inDiscreteGate) {
    const curSin = Math.sin(owner.stridePhase);
    const crossedZero =
      (rt.dribblePrevSin <= 0 && curSin > 0) || (rt.dribblePrevSin >= 0 && curSin < 0);
    rt.dribblePrevSin = curSin;
    rt.dribbleTouchPhase = owner.stridePhase;

    // Live 3D foot positions: sin(stridePhase) > 0 => left leg swinging forward; <= 0 => right leg swinging forward
    const leftFootFwd =
      (owner.leftFootWorldPos.x - owner.pos.x) * moveDirX +
      (owner.leftFootWorldPos.z - owner.pos.z) * moveDirZ;
    const rightFootFwd =
      (owner.rightFootWorldPos.x - owner.pos.x) * moveDirX +
      (owner.rightFootWorldPos.z - owner.pos.z) * moveDirZ;
    const useRightStrike = rightFootFwd >= leftFootFwd;
    const activeFootSign = useRightStrike ? 1 : -1;
    const rawFootFwd = useRightStrike ? rightFootFwd : leftFootFwd;

    // Physical boot toe/instep reach ahead of pelvis center, blended directly with the live 3D striking cleat world pose
    const visBallR = BALL_RADIUS * BALL_VISUAL_SCALE;
    const strikeFootPos = useRightStrike ? owner.rightFootWorldPos : owner.leftFootWorldPos;
    const strikeRelX = strikeFootPos.x - owner.pos.x;
    const strikeRelZ = strikeFootPos.z - owner.pos.z;
    const strikeFootDist = Math.hypot(strikeRelX, strikeRelZ);
    const footFwdReach = clamp(
      Math.max(rawFootFwd + 0.068 * PLAYER_WIDTH_SCALE, (owner.isSprinting ? 0.23 : 0.19) * PLAYER_WIDTH_SCALE),
      0.16 * PLAYER_WIDTH_SCALE,
      0.34 * PLAYER_WIDTH_SCALE
    );
    const footLatOffset = activeFootSign * 0.050 * PLAYER_WIDTH_SCALE;
    const contactLead = footFwdReach + visBallR + 0.008 * PLAYER_WIDTH_SCALE;
    const idealBootX = owner.pos.x + moveDirX * footFwdReach - moveDirZ * footLatOffset;
    const idealBootZ = owner.pos.z + moveDirZ * footFwdReach + moveDirX * footLatOffset;
    const liveFootBlend =
      strikeFootDist > 0.02 && strikeFootDist <= 0.78 * (PLAYER_WIDTH_SCALE / 0.98) ? 0.86 : 0.0;
    const bootWorldX =
      idealBootX * (1.0 - liveFootBlend) +
      (strikeFootPos.x + moveDirX * 0.072 * PLAYER_WIDTH_SCALE) * liveFootBlend;
    const bootWorldZ =
      idealBootZ * (1.0 - liveFootBlend) +
      (strikeFootPos.z + moveDirZ * 0.072 * PLAYER_WIDTH_SCALE) * liveFootBlend;

    // Reset previous touch heading on possession change
    const prevMoveBase = slot * 2;
    if (
      rt.dribblePrevMoveDirXZ[prevMoveBase] === 0 &&
      rt.dribblePrevMoveDirXZ[prevMoveBase + 1] === 0
    ) {
      rt.dribblePrevMoveDirXZ[prevMoveBase] = moveDirX;
      rt.dribblePrevMoveDirXZ[prevMoveBase + 1] = moveDirZ;
    }

    // Advance ball 100% freely in inertial world space under natural turf rolling deceleration between touches (ZERO sticky rail glue!)
    const bSpd = Math.hypot(ball.vel.x, ball.vel.z);
    if (bSpd > 0.03) {
      const nextSpd = Math.max(0, bSpd - prof.rollDecel * dt);
      const ratio = nextSpd / bSpd;
      ball.vel.x *= ratio;
      ball.vel.z *= ratio;
    } else {
      ball.vel.x = 0;
      ball.vel.z = 0;
    }
    ball.pos.x += ball.vel.x * dt;
    ball.pos.z += ball.vel.z * dt;
    // Continuous In-Bounds Dribble Cushion: when an active carrier is steering near the line between stride touches,
    // arrest outward ball drift before crossing white chalk (never blocks goalmouth scoring Band!)
    const rollMarginZ = PITCH_HALF_W - Math.abs(ball.pos.z);
    if (rollMarginZ < 1.95) {
      const sZ = ball.pos.z >= 0 ? 1 : -1;
      if (ball.vel.z * sZ > -0.20) {
        ball.vel.z = -sZ * Math.min(2.2, Math.abs(ball.vel.z) * 0.58 + 0.55);
      }
      if (rollMarginZ < 0.65) {
        ball.pos.z = sZ * (PITCH_HALF_W - 0.65);
      }
    }
    const rollMarginX = PITCH_HALF_L - Math.abs(ball.pos.x);
    if (rollMarginX < 1.95 && Math.abs(ball.pos.z) >= GOAL_HALF_W - 0.25) {
      const sX = ball.pos.x >= 0 ? 1 : -1;
      if (ball.vel.x * sX > -0.20) {
        ball.vel.x = -sX * Math.min(2.2, Math.abs(ball.vel.x) * 0.58 + 0.55);
      }
      if (rollMarginX < 0.65) {
        ball.pos.x = sX * (PITCH_HALF_L - 0.65);
      }
    }
    if (ball.pos.y > BALL_RADIUS + 0.012 || ball.vel.y > 0.02) {
      // Smooth natural cushioned drop onto turf (no abrupt -2.6 snap plummet, zero post-landing re-bounce)
      const gravMult = rt.raisedFootTimer22[slot] > 0.04 ? 1.16 : 1.24;
      ball.vel.y -= BALL_GRAVITY * gravMult * dt;
      ball.pos.y += ball.vel.y * dt;
      if (ball.pos.y <= BALL_RADIUS) {
        ball.pos.y = BALL_RADIUS;
        ball.vel.y = 0;
      }
    } else {
      ball.pos.y = BALL_RADIUS;
      ball.vel.y = 0;
    }
    if (ball.pos.y <= BALL_RADIUS + 0.12 && rt.raisedFootTimer22[slot] > 0) {
      rt.raisedFootTimer22[slot] = Math.max(0, rt.raisedFootTimer22[slot] - dt * 3.4);
    }
    const isBallAirborneDrop = ball.pos.y > owner.pos.y + BALL_RADIUS + 0.34 || ball.vel.y > 0.65;

    const inHardCutChop =
      rt.outerBrakeTimer[slot] > 0.025 ||
      rt.crossoverTimer[slot] > 0.06 ||
      owner.brakingCutTimer > 0.025;
    const facingMoveCos = cosF * moveDirX + sinF * moveDirZ;
    const prevTouchDirX = rt.dribblePrevMoveDirXZ[prevMoveBase];
    const prevTouchDirZ = rt.dribblePrevMoveDirXZ[prevMoveBase + 1];
    const headingChangeCos = prevTouchDirX * moveDirX + prevTouchDirZ * moveDirZ;
    const isTurningSharply =
      inHardCutChop ||
      Math.abs(owner.turnRate) >= 1.10 ||
      facingMoveCos < 0.91 ||
      headingChangeCos < 0.96;
    const isCurvingRun =
      isTurningSharply ||
      Math.abs(owner.turnRate) >= 0.44 ||
      facingMoveCos < 0.978 ||
      headingChangeCos < 0.989;

    const ownerMarginZ = PITCH_HALF_W - Math.abs(owner.pos.z);
    const ownerMarginX = PITCH_HALF_L - Math.abs(owner.pos.x);
    const nearPitchLineNoKnockOn = ownerMarginZ < 10.5 || ownerMarginX < 10.5;

    if (isCurvingRun || !owner.isSprinting || openSpaceAhead < 6.5 || nearPitchLineNoKnockOn) {
      rt.knockOnSurgeTimer[slot] = Math.max(0, rt.knockOnSurgeTimer[slot] - dt * 5.8);
    }

    const canKnockOnSurge =
      !nearPitchLineNoKnockOn &&
      !isCurvingRun &&
      owner.isSprinting &&
      ownerSpd > 5.45 &&
      owner.stamina > 16 &&
      openSpaceAhead >= 16.0 &&
      facingMoveCos >= 0.988 &&
      headingChangeCos >= 0.993;

    const knockOnActive =
      !nearPitchLineNoKnockOn &&
      !isCurvingRun &&
      owner.isSprinting &&
      ownerSpd > 5.1 &&
      openSpaceAhead >= 13.5 &&
      (canKnockOnSurge || rt.knockOnSurgeTimer[slot] > 0.05);

    const space01 = clamp((openSpaceAhead - 8.5) / 11.0, 0, 1);

    // Decompose world-space ball position relative to carrier's live movement vector (moveDirX, moveDirZ)
    const relX = ball.pos.x - owner.pos.x;
    const relZ = ball.pos.z - owner.pos.z;
    const fwdAlongMove = relX * moveDirX + relZ * moveDirZ;
    const latOffMove = -relX * moveDirZ + relZ * moveDirX;

    // Rigid-body shin/cleat corral guard so walking/jogging/turning carriers never step over or ghost past the ball
    const minShinClearance = 0.135 * PLAYER_WIDTH_SCALE + visBallR;
    const bodyOvertookBall =
      fwdAlongMove < minShinClearance &&
      fwdAlongMove > -0.50 * PLAYER_WIDTH_SCALE &&
      Math.abs(latOffMove) < 0.32 * PLAYER_WIDTH_SCALE;

    const distFromOwner = Math.hypot(relX, relZ);
    const bootTipLead = 0.082 * PLAYER_WIDTH_SCALE;
    const lBootTipX = owner.leftFootWorldPos.x + cosF * bootTipLead;
    const lBootTipZ = owner.leftFootWorldPos.z + sinF * bootTipLead;
    const rBootTipX = owner.rightFootWorldPos.x + cosF * bootTipLead;
    const rBootTipZ = owner.rightFootWorldPos.z + sinF * bootTipLead;
    const distFromLeftBoot = Math.hypot(
      ball.pos.x - lBootTipX,
      Math.max(0, ball.pos.y - BALL_RADIUS - owner.leftFootWorldPos.y) * 0.85,
      ball.pos.z - lBootTipZ
    );
    const distFromRightBoot = Math.hypot(
      ball.pos.x - rBootTipX,
      Math.max(0, ball.pos.y - BALL_RADIUS - owner.rightFootWorldPos.y) * 0.85,
      ball.pos.z - rBootTipZ
    );
    const distFromStrideBoot = Math.hypot(ball.pos.x - bootWorldX, ball.pos.z - bootWorldZ);
    const distFromBoot = Math.min(distFromLeftBoot, distFromRightBoot, distFromStrideBoot);
    const minRenderedCleatDist = Math.min(distFromLeftBoot, distFromRightBoot);

    const bal01 = clamp(liveOwner.effBalanceNorm, 0, 1);
    const tightControlSkill = clamp(dribbleSkill01 * 0.72 + bal01 * 0.28, 0, 1);
    const jogSpeedStretch = clamp((ownerSpd - 3.6) * 0.10, 0, 0.18);
    const turnTighten = isTurningSharply ? 0.08 : 0.0;
    const sizeScale = PLAYER_WIDTH_SCALE / 0.98;
    const jogTouchDist = Math.max(
      0.32 * sizeScale,
      (0.34 + (1.0 - tightControlSkill) * 0.07 + jogSpeedStretch - turnTighten) * sizeScale
    );
    const sprintTouchDist = Math.max(
      0.52 * sizeScale,
      (0.64 + (1.0 - tightControlSkill) * 0.14 + clamp((ownerSpd - 5.4) * 0.036, 0, 0.16) - turnTighten * 1.9) *
        sizeScale
    );
    const closeMaxDist = owner.isSprinting ? sprintTouchDist : jogTouchDist;
    const explosiveMaxDist = (1.72 + space01 * (0.46 + dribbleSkill01 * 0.38)) * sizeScale;
    const maxAllowedDist = knockOnActive ? explosiveMaxDist : closeMaxDist;

    // Physical foot-to-ball contact gate calibrated for reliable high-speed sprint dribbling & cut redirects
    const maxBootReachFromCom = (owner.isSprinting ? 1.16 : 0.92) * PLAYER_WIDTH_SCALE + visBallR;
    const extendedHookReach = (owner.isSprinting ? 1.44 : 1.12) * PLAYER_WIDTH_SCALE + visBallR;
    const maxLiveCleatTouchGap =
      visBallR + (owner.isSprinting ? 0.42 : 0.26) * PLAYER_WIDTH_SCALE;
    const maxLiveCleatHookGap =
      visBallR + (isTurningSharply || owner.isSprinting ? 0.52 : 0.32) * PLAYER_WIDTH_SCALE;
    const inSprintForwardCone =
      owner.isSprinting && fwdAlongMove >= -0.26 * PLAYER_WIDTH_SCALE && distFromOwner <= maxBootReachFromCom;
    const footCanPhysicallyTouch =
      distFromOwner <= maxBootReachFromCom &&
      (inSprintForwardCone ||
        minRenderedCleatDist <= maxLiveCleatTouchGap ||
        distFromStrideBoot <= visBallR + (owner.isSprinting ? 0.32 : 0.21) * PLAYER_WIDTH_SCALE ||
        ownerSpd < 4.8);
    const footCanHookBall =
      footCanPhysicallyTouch ||
      (distFromOwner <= extendedHookReach &&
        ((owner.isSprinting && isTurningSharply) ||
          minRenderedCleatDist <= maxLiveCleatHookGap ||
          distFromStrideBoot <= visBallR + 0.34 * PLAYER_WIDTH_SCALE));
    const touchTriggerDist = knockOnActive
      ? contactLead + 0.22
      : contactLead + (owner.isSprinting ? 0.34 : 0.20);

    // Discrete Cut / Curved-Run Guide Touch (fires reliably on cuts without orbiting on smooth <= 15 deg curves)
    const absLatOff = Math.abs(latOffMove);
    const isGenuineCutAngle = headingChangeCos < 0.935 || inHardCutChop;
    const needsCutRedirect =
      isGenuineCutAngle ||
      (isCurvingRun && absLatOff > 0.045 * PLAYER_WIDTH_SCALE) ||
      (isTurningSharply && absLatOff > 0.050 * PLAYER_WIDTH_SCALE) ||
      (!canKnockOnSurge && absLatOff > 0.10 * PLAYER_WIDTH_SCALE) ||
      (!canKnockOnSurge && isCurvingRun && fwdAlongMove < contactLead * 0.78 && distFromOwner <= extendedHookReach);
    const chopNeedsSnap =
      !isBallAirborneDrop &&
      !canKnockOnSurge &&
      footCanHookBall &&
      needsCutRedirect &&
      (rt.dribbleTouchCooldown <= 0.065 ||
        isGenuineCutAngle ||
        owner.isSprinting ||
        (isCurvingRun && fwdAlongMove < contactLead * 0.65));

    // Discrete Braking Sole-Check Touch: replaces continuous air-braking glue with an authentic boot-sole check when within reach
    const ownerDecelProj = owner.accel.x * moveDirX + owner.accel.z * moveDirZ;
    const ballFwdVelNow = ball.vel.x * moveDirX + ball.vel.z * moveDirZ;
    const wantsBrakeCheckTouch =
      !isBallAirborneDrop &&
      !knockOnActive &&
      ownerDecelProj < -2.0 &&
      ballFwdVelNow > ownerSpd + 0.45 &&
      footCanPhysicallyTouch &&
      rt.dribbleTouchCooldown <= 0.045;

    const wantsKnockOnDetonate =
      !isBallAirborneDrop &&
      canKnockOnSurge &&
      rt.knockOnSurgeTimer[slot] <= 0.08 &&
      footCanPhysicallyTouch &&
      distFromOwner <= contactLead + 0.30;

    const wantsStrideTouch =
      !isBallAirborneDrop &&
      footCanPhysicallyTouch &&
      ((owner.isSprinting && (fwdAlongMove < contactLead * 0.72 || distFromOwner > closeMaxDist * 0.94)) ||
        (rt.dribbleTouchCooldown <= 0 &&
          ((crossedZero && distFromOwner <= maxBootReachFromCom) ||
            distFromOwner <= touchTriggerDist ||
            minRenderedCleatDist <= visBallR + 0.20 * PLAYER_WIDTH_SCALE ||
            (ownerSpd < 4.8 && distFromOwner <= maxBootReachFromCom) ||
            (ballFwdVelNow < ownerSpd * 0.96 && distFromOwner <= maxBootReachFromCom))));

    // Flush outer-leather-surface ankle IK target: positions anklePivot so the exact anatomical cleat surface
    // (instep laces, medial inside arch, lateral trivela edge, or forefoot sole) kisses the -15% ball's outer radius!
    const setFlushBootIK = (
      blend: number,
      surfaceMode: 'instep' | 'inside' | 'outside' | 'sole',
      dirX: number,
      dirZ: number
    ): void => {
      const cleatSurfaceDepth =
        surfaceMode === 'inside'
          ? 0.054 * PLAYER_WIDTH_SCALE
          : surfaceMode === 'outside'
            ? 0.068 * PLAYER_WIDTH_SCALE
            : surfaceMode === 'sole'
              ? 0.058 * PLAYER_WIDTH_SCALE
              : 0.078 * PLAYER_WIDTH_SCALE;
      const ankleBack =
        (surfaceMode === 'sole' ? visBallR * 0.78 : visBallR) + cleatSurfaceDepth;
      const latCue =
        surfaceMode === 'inside'
          ? activeFootSign * 0.048 * PLAYER_WIDTH_SCALE
          : surfaceMode === 'outside'
            ? -activeFootSign * 0.040 * PLAYER_WIDTH_SCALE
            : activeFootSign * 0.015 * PLAYER_WIDTH_SCALE;
      const targetY =
        surfaceMode === 'sole'
          ? Math.max(0.046, ball.pos.y - BALL_RADIUS * 0.40)
          : Math.max(0.038, ball.pos.y - BALL_RADIUS * 0.62);
      setBootContactTargetZeroGC(
        rt,
        owner,
        ball.pos.x - dirX * ankleBack - dirZ * latCue,
        targetY,
        ball.pos.z - dirZ * ankleBack + dirX * latCue,
        blend
      );
    };

    if (
      !isBallAirborneDrop &&
      (bodyOvertookBall || wantsBrakeCheckTouch || chopNeedsSnap || wantsKnockOnDetonate || wantsStrideTouch)
    ) {
      // Strictly physical depenetration ONLY if shin/cleat physically touched the ball's rear hemisphere
      if (bodyOvertookBall) {
        const pushOut = minShinClearance - fwdAlongMove;
        ball.pos.x += moveDirX * pushOut;
        ball.pos.z += moveDirZ * pushOut;
        if (!wantsBrakeCheckTouch && !chopNeedsSnap && !wantsKnockOnDetonate && !wantsStrideTouch && rt.dribbleTouchCooldown > 0.045) {
          // Pure shin contact push without off-cooldown lateral stride steering
          const fwdBallSpd = ball.vel.x * moveDirX + ball.vel.z * moveDirZ;
          if (fwdBallSpd < ownerSpd) {
            const boost = ownerSpd + 0.18 - fwdBallSpd;
            ball.vel.x += moveDirX * boost;
            ball.vel.z += moveDirZ * boost;
          }
        }
      }

      if (wantsBrakeCheckTouch || chopNeedsSnap || wantsKnockOnDetonate || wantsStrideTouch || rt.dribbleTouchCooldown <= 0.045) {

      const surfaceSlip =
        surface === TurfSurfacePreset.WET_GRASS
          ? 1.05
          : surface === TurfSurfacePreset.ARTIFICIAL
            ? 0.97
            : 1.0;

      // When dribbling under close defender pressure, subtly protect the ball on the FAR FOOT away from the defender!
      const shieldFarFootBias =
        owner.shielding > 0.14 && owner.shieldArmSide !== 0
          ? -owner.shieldArmSide * clamp(owner.shielding * 0.20, 0.05, 0.22) * PLAYER_WIDTH_SCALE
          : 0;
      const cutBootLat =
        footLatOffset * (isTurningSharply ? 0.10 : 0.34) + shieldFarFootBias;
      const idealLaneX = owner.pos.x + moveDirX * contactLead - moveDirZ * cutBootLat;
      const idealLaneZ = owner.pos.z + moveDirZ * contactLead + moveDirX * cutBootLat;

      if (wantsBrakeCheckTouch && !chopNeedsSnap) {
        // Discrete Boot-Sole Braking Check Touch: absorbs forward rollout cleanly when foot touches ball
        const checkedSpd = Math.max(0.18, ownerSpd * 0.84);
        ball.vel.x = ball.vel.x * 0.22 + moveDirX * checkedSpd * 0.78;
        ball.vel.z = ball.vel.z * 0.22 + moveDirZ * checkedSpd * 0.78;
        rt.dribblePrevMoveDirXZ[prevMoveBase] = moveDirX;
        rt.dribblePrevMoveDirXZ[prevMoveBase + 1] = moveDirZ;
        rt.dribbleTouchCooldown = 0.085;
        rt.touchSensitivityPulse22[slot] = 0.88;
        recordBallImpactNormal(rt, moveDirX, -0.24, moveDirZ, 0.08);
        setFlushBootIK(1.0, 'sole', moveDirX, moveDirZ);
      } else if (chopNeedsSnap) {
        // Pure-impulse Inside/Outside-Boot Cut Touch: redirects ball velocity directly onto new foot pocket!
        const chopSpd = owner.isSprinting
          ? Math.max(ownerSpd * 1.03, ownerSpd + 0.18)
          : Math.min(ownerSpd * 1.03 + 0.14, ownerSpd + 0.22);
        const laneLeadDist = owner.isSprinting
          ? Math.max(0.11, chopSpd * 0.042)
          : Math.max(0.08, chopSpd * 0.035);
        const aimX = idealLaneX + moveDirX * laneLeadDist - ball.pos.x;
        const aimZ = idealLaneZ + moveDirZ * laneLeadDist - ball.pos.z;
        const aimLen = Math.hypot(aimX, aimZ) || 1;
        const cutDirX = aimX / aimLen;
        const cutDirZ = aimZ / aimLen;
        const cutTargetVx = cutDirX * chopSpd;
        const cutTargetVz = aimZ !== 0 || aimX !== 0 ? cutDirZ * chopSpd : 0;
        const velBlend = headingChangeCos < 0.65 || isTurningSharply ? 0.985 : 0.95;
        ball.vel.x = ball.vel.x * (1.0 - velBlend) + cutTargetVx * velBlend;
        ball.vel.z = ball.vel.z * (1.0 - velBlend) + cutTargetVz * velBlend;
        rt.dribblePrevMoveDirXZ[prevMoveBase] = moveDirX;
        rt.dribblePrevMoveDirXZ[prevMoveBase + 1] = moveDirZ;
        rt.dribbleTouchCooldown = Math.max(
          0.038,
          0.050 / clamp(liveOwner.dribbleCadenceMult, 0.85, 1.28)
        );
        rt.poseLockTimer[slot] = Math.max(rt.poseLockTimer[slot], 0.014);

        const cutCross = prevTouchDirX * moveDirZ - prevTouchDirZ * moveDirX;
        const isOutsideChop = cutCross * activeFootSign > 0.04;
        setFlushBootIK(1.0, isOutsideChop ? 'outside' : 'inside', cutDirX, cutDirZ);

        const phantomRank = getGiftedSkillRankZeroGC(liveOwner, GiftedSkillId.PHANTOM_GRAVITY);
        const ankleRank = getGiftedSkillRankZeroGC(liveOwner, GiftedSkillId.ANKLE_ASSASSIN);
        if (phantomRank >= 3 || ankleRank >= 3) {
          const affectRadius = phantomRank >= 4 || ankleRank >= 4 ? 1.85 : 1.35;
          for (let i = 0; i < state.players.length; i++) {
            const opp = state.players[i];
            if (opp.team === owner.team || opp.role === PlayerRole.GK) continue;
            const dOpp = Math.hypot(opp.pos.x - owner.pos.x, opp.pos.z - owner.pos.z);
            if (dOpp <= affectRadius) {
              const freezeDur = phantomRank >= 4 ? 0.18 : ankleRank >= 4 ? 0.20 : 0.11;
              triggerDefenderWeightShiftFreezeZeroGC(state, opp, freezeDur);
              injectCoMPerturbation(opp, -moveDirZ * 0.28, moveDirX * 0.28);
            }
          }
        }

        recordBallImpactNormal(rt, -cutDirX, -0.08, -cutDirZ, 0.11);
        rt.touchSensitivityPulse22[slot] = 1.0;
        if (isTurningSharply && ownerSpd > 2.2) {
          pushVfxEventZeroGC(
            rt,
            surfaceTurfVfxKind(surface),
            ball.pos.x,
            0.03,
            ball.pos.z,
            -cutDirX * 0.9,
            0.85,
            -cutDirZ * 0.9,
            0.34
          );
        }
      } else if (
        canKnockOnSurge &&
        rt.knockOnSurgeTimer[slot] <= 0.22 &&
        distFromOwner <= Math.min(contactLead + 0.42, 1.18)
      ) {
        // Deliberate Open-Space Sprint Knock-On: explosive forward push scaled by space & skill inside control tether
        rt.knockOnSurgeTimer[slot] = 0.85;
        rt.sprintLaunchTimer[slot] = Math.max(rt.sprintLaunchTimer[slot], 0.64);
        triggerKnockOnSurgeZeroGC(state, owner, 1.55);

        const skillReach = 0.26 + dribbleSkill01 * 0.32;
        const surgeSep = clamp(
          1.16 + space01 * skillReach + ownerSpd * 0.025 * surfaceSlip,
          1.12,
          Math.min(maxAllowedDist - 0.10, 1.62)
        );
        const lateralJitter =
          activeFootSign * (1.0 - tightControlSkill * 0.85) * 0.014 * PLAYER_WIDTH_SCALE;
        const surgeSpd = Math.min(
          ownerSpd + 2.25 + dribbleSkill01 * 0.48,
          Math.max(
            ownerSpd * (1.13 + space01 * 0.05 + dribbleSkill01 * 0.05) * surfaceSlip,
            ownerSpd + surgeSep * (1.08 + dribbleSkill01 * 0.20)
          )
        );
        ball.vel.x = moveDirX * surgeSpd - moveDirZ * lateralJitter;
        ball.vel.z = moveDirZ * surgeSpd + moveDirX * lateralJitter;
        rt.dribblePrevMoveDirXZ[prevMoveBase] = moveDirX;
        rt.dribblePrevMoveDirXZ[prevMoveBase + 1] = moveDirZ;
        rt.dribbleTouchCooldown = 0.16 + space01 * 0.04;

        recordBallImpactNormal(rt, -moveDirX, -0.13, -moveDirZ, 0.14);
        rt.touchSensitivityPulse22[slot] = 1.0;
        setFlushBootIK(1.0, 'instep', moveDirX, moveDirZ);
        pushVfxEventZeroGC(
          rt,
          surfaceTurfVfxKind(surface),
          ball.pos.x,
          0.05,
          ball.pos.z,
          -moveDirX * 2.0,
          1.35,
          -moveDirZ * 2.0,
          0.72
        );
      } else if (knockOnActive) {
        const taperThreshold = 1.56 + dribbleSkill01 * 0.16;
        if (distFromOwner > taperThreshold) {
          // Ball is already well ahead in open stride: match carrier speed smoothly instead of over-kicking past tether!
          const targetCruiseDist = taperThreshold + 0.18;
          const matchSpd = Math.max(
            2.0,
            ownerSpd + clamp((targetCruiseDist - distFromOwner) * 1.65, -0.45, 0.72)
          );
          ball.vel.x = moveDirX * matchSpd;
          ball.vel.z = moveDirZ * matchSpd;
          rt.dribbleTouchCooldown = 0.065;
        } else {
          const targetTouchSep = clamp(
            1.26 + space01 * (0.28 + dribbleSkill01 * 0.32),
            1.18,
            Math.min(maxAllowedDist - 0.10, 1.82)
          );
          const targetSpd = Math.min(
            ownerSpd + 3.05 + dribbleSkill01 * 0.55,
            Math.max(
              ownerSpd * (1.14 + dribbleSkill01 * 0.06) * surfaceSlip,
              ownerSpd + targetTouchSep * (1.14 + dribbleSkill01 * 0.22)
            )
          );
          ball.vel.x = moveDirX * targetSpd;
          ball.vel.z = moveDirZ * targetSpd;
          rt.dribbleTouchCooldown = 0.13 + space01 * 0.04;
        }
        rt.dribblePrevMoveDirXZ[prevMoveBase] = moveDirX;
        rt.dribblePrevMoveDirXZ[prevMoveBase + 1] = moveDirZ;

        recordBallImpactNormal(rt, -moveDirX, -0.11, -moveDirZ, 0.10);
        rt.touchSensitivityPulse22[slot] = Math.max(rt.touchSensitivityPulse22[slot], 0.92);
        setFlushBootIK(1.0, 'instep', moveDirX, moveDirZ);
      } else {
        // Discrete Stride Dribble Tap: tight-pocket forefoot tap kept right in front of stepping boot
        const ownerFwdAccel = clamp(owner.accel.x * moveDirX + owner.accel.z * moveDirZ, 0, 14);
        const pushBoost = (owner.isSprinting ? 1.07 : 1.04) * surfaceSlip;
        const extraTapSpd = owner.isSprinting
          ? 0.36 + (1.0 - tightControlSkill) * 0.08 + ownerFwdAccel * 0.038
          : 0.16 + (1.0 - tightControlSkill) * 0.07;
        const rawTapSpd = isTurningSharply
          ? Math.max(ownerSpd * 1.03, ownerSpd + 0.18)
          : Math.max(ownerSpd * pushBoost, ownerSpd + extraTapSpd);
        const targetSpd = owner.isSprinting
          ? rawTapSpd
          : Math.min(rawTapSpd, ownerSpd + 0.32);
        const guideLeadM = owner.isSprinting
          ? clamp(targetSpd * 0.036, 0.14, 0.38)
          : Math.max(0.12, targetSpd * 0.055);
        const laneGuideX = idealLaneX + moveDirX * guideLeadM - ball.pos.x;
        const laneGuideZ = idealLaneZ + moveDirZ * guideLeadM - ball.pos.z;
        const laneGuideLen = Math.hypot(laneGuideX, laneGuideZ) || 1;
        const tapDirX = laneGuideX / laneGuideLen;
        const tapDirZ = laneGuideZ / laneGuideLen;
        const targetTapVx = tapDirX * targetSpd;
        const targetTapVz = tapDirZ * targetSpd;
        const strideVelBlend =
          owner.isSprinting || ownerSpd < 1.2 || headingChangeCos < 0.78 ? 0.985 : 0.94;
        ball.vel.x = ball.vel.x * (1.0 - strideVelBlend) + targetTapVx * strideVelBlend;
        ball.vel.z = ball.vel.z * (1.0 - strideVelBlend) + targetTapVz * strideVelBlend;
        rt.dribblePrevMoveDirXZ[prevMoveBase] = moveDirX;
        rt.dribblePrevMoveDirXZ[prevMoveBase + 1] = moveDirZ;
        rt.dribbleTouchCooldown = Math.max(
          0.028,
          (owner.isSprinting ? 0.038 : 0.062) / clamp(liveOwner.dribbleCadenceMult, 0.85, 1.28)
        );

        recordBallImpactNormal(rt, -tapDirX, -0.09, -tapDirZ, owner.isSprinting ? 0.088 : 0.058);
        rt.touchSensitivityPulse22[slot] = Math.max(
          rt.touchSensitivityPulse22[slot],
          owner.isSprinting ? 0.88 : 0.74
        );
        setFlushBootIK(1.0, 'instep', tapDirX, tapDirZ);

        if (owner.isSprinting && crossedZero) {
          pushVfxEventZeroGC(
            rt,
            surfaceTurfVfxKind(surface),
            ball.pos.x,
            0.05,
            ball.pos.z,
            -tapDirX * 1.25,
            1.05,
            -tapDirZ * 1.25,
            0.48
          );
        }
      }
      // In-Bounds Dribble Touch Guard: carriers hooking/tapping/knocking the ball near touchlines or bylines
      // bend the ball cleanly back inside the white lines instead of dribbling out for throw-ins!
      const ballTouchMarginZ = PITCH_HALF_W - Math.abs(ball.pos.z);
      const ballEndMarginX = PITCH_HALF_L - Math.abs(ball.pos.x);
      const ballSideSignZ = ball.pos.z >= 0 ? 1 : -1;
      const ballEndSignX = ball.pos.x >= 0 ? 1 : -1;
      const inGoalMouthBand = Math.abs(ball.pos.z) < GOAL_HALF_W - 0.35;
      if (ballTouchMarginZ < 4.8 && ball.vel.z * ballSideSignZ > -0.35) {
        const preSpd = Math.hypot(ball.vel.x, ball.vel.z);
        const urgZ = clamp((4.8 - ballTouchMarginZ) / 2.8, 0, 1);
        const inwardVz = -ballSideSignZ * Math.max(1.25, preSpd * (0.36 + urgZ * 0.44));
        ball.vel.z = ballTouchMarginZ < 2.2 ? inwardVz : ball.vel.z * (1 - urgZ) + inwardVz * urgZ;
        const postSpd = Math.hypot(ball.vel.x, ball.vel.z);
        if (postSpd > preSpd && postSpd > 0.1) {
          const sc = preSpd / postSpd;
          ball.vel.x *= sc;
          ball.vel.z *= sc;
        }
      }
      if (!inGoalMouthBand && ballEndMarginX < 4.8 && ball.vel.x * ballEndSignX > -0.35) {
        const preSpd = Math.hypot(ball.vel.x, ball.vel.z);
        const urgX = clamp((4.8 - ballEndMarginX) / 2.8, 0, 1);
        const inwardVx = -ballEndSignX * Math.max(1.25, preSpd * (0.38 + urgX * 0.44));
        ball.vel.x = ballEndMarginX < 2.2 ? inwardVx : ball.vel.x * (1 - urgX) + inwardVx * urgX;
        const postSpd = Math.hypot(ball.vel.x, ball.vel.z);
        if (postSpd > preSpd && postSpd > 0.1) {
          const sc = preSpd / postSpd;
          ball.vel.x *= sc;
          ball.vel.z *= sc;
        }
      }
      }
    } else if (
      !isBallAirborneDrop &&
      distFromOwner <= extendedHookReach + 0.06 * PLAYER_WIDTH_SCALE &&
      (distFromBoot <= visBallR + 0.26 * PLAYER_WIDTH_SCALE || (needsCutRedirect && rt.dribbleTouchCooldown <= 0.075))
    ) {
      // Proactive pre-contact swing-foot convergence: guides the reaching cleat onto the ball's outer leather surface
      // over the final ~60ms before physical touch so the boot visibly meets the ball before imparting any velocity!
      const reachSpan = 0.34 * PLAYER_WIDTH_SCALE;
      const preTrackBlend = clamp(
        1.0 - Math.max(0, distFromBoot - visBallR) / reachSpan + (needsCutRedirect ? 0.24 : 0),
        0.0,
        0.90
      );
      if (preTrackBlend > 0.05) {
        const cutCrossPre = prevTouchDirX * moveDirZ - prevTouchDirZ * moveDirX;
        const preMode = needsCutRedirect
          ? cutCrossPre * activeFootSign > 0.04
            ? 'outside'
            : 'inside'
          : 'instep';
        setFlushBootIK(preTrackBlend, preMode, moveDirX, moveDirZ);
      }
    }
  } else {
    rt.dribblePrevSin = Math.sin(owner.stridePhase);
    const visBallR = BALL_RADIUS * BALL_VISUAL_SCALE;
    const isChestTrapDrop = owner.trapTimer > 0 && owner.trapStyle === 'chest';
    const isThighTrapDrop = owner.trapTimer > 0 && owner.trapStyle === 'thigh';
    const refDirX = ownerSpd > 0.25 ? moveDirX : cosF;
    const refDirZ = ownerSpd > 0.25 ? moveDirZ : sinF;
    const minShinClear = 0.21 * PLAYER_WIDTH_SCALE + visBallR;

    const applyInertialGrassRoll = (): number => {
      const gSpd = Math.hypot(ball.vel.x, ball.vel.z);
      if (gSpd > 0.03) {
        const nextSpd = Math.max(0, gSpd - prof.rollDecel * dt);
        const ratio = nextSpd / gSpd;
        ball.vel.x *= ratio;
        ball.vel.z *= ratio;
      } else {
        ball.vel.x = 0;
        ball.vel.z = 0;
      }
      ball.pos.x += ball.vel.x * dt;
      ball.pos.z += ball.vel.z * dt;
      return gSpd;
    };

    if (owner.isHoldingBall) {
      // GK holding ball in chest cradle OR Outfield Throw-In taker cradling ball overhead with both hands
      const isGkHolder = owner.role === PlayerRole.GK;
      const holdFwd = (isGkHolder ? 0.30 : -0.06) * PLAYER_WIDTH_SCALE;
      const hRatio = (owner.heightM || 1.80) / 1.80;
      ball.pos.x = owner.pos.x + cosF * holdFwd;
      ball.pos.y = owner.pos.y + (isGkHolder ? 1.13 : 1.88 * hRatio) * PLAYER_HEIGHT_SCALE;
      ball.pos.z = owner.pos.z + sinF * holdFwd;
      ball.vel.x = owner.vel.x;
      ball.vel.y = 0;
      ball.vel.z = owner.vel.z;
    } else if (isStationaryHoldUpShield) {
      // Stationary / slow hold-up shielding: protect ball cleanly on far foot while allowing instant roll-turn exits
      applyInertialGrassRoll();
      const safeAngle = owner.shieldRivalAngle + Math.PI;
      const steerExitBlend = clamp((ownerSpd - 0.35) * 0.55, 0, 0.50);
      const rawSafeX = Math.cos(safeAngle) * (1.0 - steerExitBlend) + moveDirX * steerExitBlend;
      const rawSafeZ = Math.sin(safeAngle) * (1.0 - steerExitBlend) + moveDirZ * steerExitBlend;
      const rawSafeLen = Math.hypot(rawSafeX, rawSafeZ) || 1;
      const safeDirX = rawSafeX / rawSafeLen;
      const safeDirZ = rawSafeZ / rawSafeLen;
      const shieldDist = (0.34 * PLAYER_WIDTH_SCALE + visBallR) * Math.min(1.16, liveOwner.shieldKeepOutMult);
      const targetX = owner.pos.x + safeDirX * shieldDist;
      const targetZ = owner.pos.z + safeDirZ * shieldDist;

      const sDx = ball.pos.x - owner.pos.x;
      const sDz = ball.pos.z - owner.pos.z;
      const sDist = Math.hypot(sDx, sDz);
      if (sDist < minShinClear && ball.pos.y <= BALL_RADIUS + 0.16) {
        const outX = sDist > 1e-4 ? sDx / sDist : safeDirX;
        const outZ = sDist > 1e-4 ? sDz / sDist : safeDirZ;
        ball.pos.x = owner.pos.x + outX * minShinClear;
        ball.pos.z = owner.pos.z + outZ * minShinClear;
      }

      const toSafeX = targetX - ball.pos.x;
      const toSafeZ = targetZ - ball.pos.z;
      const toSafeDist = Math.hypot(toSafeX, toSafeZ);
      const maxShieldBootReach = 0.68 * PLAYER_WIDTH_SCALE + visBallR;
      const minShieldCleatDist = Math.min(
        Math.hypot(ball.pos.x - owner.leftFootWorldPos.x, ball.pos.z - owner.leftFootWorldPos.z),
        Math.hypot(ball.pos.x - owner.rightFootWorldPos.x, ball.pos.z - owner.rightFootWorldPos.z)
      );
      if (
        ball.pos.y <= BALL_RADIUS + 0.10 &&
        sDist <= maxShieldBootReach &&
        minShieldCleatDist <= visBallR + 0.30 * PLAYER_WIDTH_SCALE &&
        toSafeDist > 0.045 &&
        rt.dribbleTouchCooldown <= 0
      ) {
        const guideSpd = Math.min(ownerSpd + 2.8, Math.max(0.75, toSafeDist * 5.6));
        const gDirX = toSafeX / toSafeDist;
        const gDirZ = toSafeZ / toSafeDist;
        ball.vel.x = owner.vel.x * 0.72 + gDirX * guideSpd;
        ball.vel.z = owner.vel.z * 0.72 + gDirZ * guideSpd;
        rt.dribbleTouchCooldown = 0.065;
        rt.touchSensitivityPulse22[slot] = 0.86;
        const ankleBack = visBallR * 0.80 + 0.058 * PLAYER_WIDTH_SCALE;
        setBootContactTargetZeroGC(
          rt,
          owner,
          ball.pos.x - gDirX * ankleBack,
          0.044,
          ball.pos.z - gDirZ * ankleBack,
          1.0
        );
      }
    } else if (owner.trapTimer > 0) {
      // First-touch rollout: ball rolls/drops freely from its physical cushion impulse with ZERO magnetic pullback!
      const gSpd = applyInertialGrassRoll();
      if (ball.pos.y <= BALL_RADIUS + 0.08 && ball.vel.y > 0.12) {
        // Dead-drop turf absorption during active trap: kill any residual micro-hop so ball settles flat on grass
        ball.vel.y = 0;
        ball.pos.y = BALL_RADIUS;
      }
      const rDx = ball.pos.x - owner.pos.x;
      const rDz = ball.pos.z - owner.pos.z;
      const rFwd = rDx * refDirX + rDz * refDirZ;
      const rLat = -rDx * refDirZ + rDz * refDirX;
      if (
        ball.pos.y <= BALL_RADIUS + 0.16 &&
        rFwd < minShinClear &&
        rFwd > -0.16 * PLAYER_WIDTH_SCALE &&
        Math.abs(rLat) < 0.24 * PLAYER_WIDTH_SCALE
      ) {
        const pushOut = minShinClear - rFwd;
        ball.pos.x += refDirX * pushOut;
        ball.pos.z += refDirZ * pushOut;
      }
      const rDist = Math.hypot(ball.pos.x - owner.pos.x, ball.pos.z - owner.pos.z);
      if (
        ball.pos.y <= BALL_RADIUS + 0.06 &&
        ownerSpd <= 0.35 &&
        gSpd > 0.85 &&
        rDist <= 0.68 * PLAYER_WIDTH_SCALE + visBallR &&
        rt.dribbleTouchCooldown <= 0
      ) {
        // Discrete sole-cushion check when a stationary receiver deadens a fast low ball under their boot
        ball.vel.x *= 0.28;
        ball.vel.z *= 0.28;
        rt.dribbleTouchCooldown = 0.14;
        rt.touchSensitivityPulse22[slot] = 0.85;
        const ankleBack = visBallR * 0.80 + 0.058 * PLAYER_WIDTH_SCALE;
        setBootContactTargetZeroGC(
          rt,
          owner,
          ball.pos.x - refDirX * ankleBack,
          0.042,
          ball.pos.z - refDirZ * ankleBack,
          0.95
        );
      }
    } else {
      // Stationary / near-stop carrier: free turf rolling with discrete sole trap ONLY when ball is within real foot reach!
      const gSpd = applyInertialGrassRoll();
      const sDx = ball.pos.x - owner.pos.x;
      const sDz = ball.pos.z - owner.pos.z;
      const sDist = Math.hypot(sDx, sDz);
      if (sDist < minShinClear && ball.pos.y <= BALL_RADIUS + 0.14) {
        const outX = sDist > 1e-4 ? sDx / sDist : refDirX;
        const outZ = sDist > 1e-4 ? sDz / sDist : refDirZ;
        ball.pos.x = owner.pos.x + outX * minShinClear;
        ball.pos.z = owner.pos.z + outZ * minShinClear;
      }
      const maxStandSoleReach = 0.68 * PLAYER_WIDTH_SCALE + visBallR;
      if (
        ball.pos.y <= BALL_RADIUS + 0.05 &&
        sDist <= maxStandSoleReach &&
        gSpd > 0.07 &&
        rt.dribbleTouchCooldown <= 0
      ) {
        ball.vel.x *= 0.16;
        ball.vel.z *= 0.16;
        if (Math.hypot(ball.vel.x, ball.vel.z) < 0.04) {
          ball.vel.x = 0;
          ball.vel.z = 0;
        }
        rt.dribbleTouchCooldown = 0.16;
        rt.touchSensitivityPulse22[slot] = 0.78;
        const dirToBallX = sDist > 1e-4 ? sDx / sDist : refDirX;
        const dirToBallZ = sDist > 1e-4 ? sDz / sDist : refDirZ;
        const ankleBack = visBallR * 0.78 + 0.058 * PLAYER_WIDTH_SCALE;
        setBootContactTargetZeroGC(
          rt,
          owner,
          ball.pos.x - dirToBallX * ankleBack,
          0.044,
          ball.pos.z - dirToBallZ * ankleBack,
          0.92
        );
      }
    }

    if (owner.isHoldingBall) {
      // Elevation already pinned to GK chest cradle / overhead throw-in hands above
    } else if (ball.pos.y > BALL_RADIUS + 0.012 || ball.vel.y > 0.03) {
      const gravMult = isChestTrapDrop ? 1.18 : isThighTrapDrop ? 1.38 : 1.42;
      ball.vel.y -= BALL_GRAVITY * gravMult * dt;
      ball.pos.y += ball.vel.y * dt;
      if (ball.pos.y <= BALL_RADIUS) {
        ball.pos.y = BALL_RADIUS;
        ball.vel.y = 0;
      }
      if (isChestTrapDrop || isThighTrapDrop) {
        const dropSpin = isChestTrapDrop ? 4.2 : 3.0;
        ball.spin.x = -refDirZ * dropSpin;
        ball.spin.z = refDirX * dropSpin;
        integrateQuaternionFromSpin(
          ball.orientation,
          ball.spin.x,
          ball.spin.y * 0.5,
          ball.spin.z,
          dt
        );
      }
    } else {
      ball.pos.y = BALL_RADIUS;
      ball.vel.y = 0;
    }
  }

  // Anti-belly/chest stick guard: if an owned ball is airborne above thigh/waist height, keep it separated
  // outside the torso and actively dropping downward onto the grass so it NEVER rides glued on the belly!
  if (!owner.isHoldingBall && ball.pos.y - owner.pos.y > 0.42 * PLAYER_HEIGHT_SCALE) {
    const visBallRGuard = BALL_RADIUS * BALL_VISUAL_SCALE;
    const minTorsoClearXZ = 0.25 * PLAYER_WIDTH_SCALE + visBallRGuard;
    const tDx = ball.pos.x - owner.pos.x;
    const tDz = ball.pos.z - owner.pos.z;
    const tDist = Math.hypot(tDx, tDz);
    if (tDist < minTorsoClearXZ) {
      const outX = tDist > 1e-4 ? (tDx / tDist) * 0.6 + moveDirX * 0.4 : moveDirX;
      const outZ = tDist > 1e-4 ? (tDz / tDist) * 0.6 + moveDirZ * 0.4 : moveDirZ;
      const outLen = Math.hypot(outX, outZ) || 1;
      ball.pos.x = owner.pos.x + (outX / outLen) * minTorsoClearXZ;
      ball.pos.z = owner.pos.z + (outZ / outLen) * minTorsoClearXZ;
    }
    if (rt.knockOnTouchTimer[slot] <= 0 && ball.vel.y > -0.65) {
      ball.vel.y = Math.min(ball.vel.y - BALL_GRAVITY * 0.45 * dt, -0.65);
    }
  }

  // Universal Active-Carrier In-Bounds Guard: keeps active dribblers safely inside touchlines & non-goal endlines
  // regardless of dribble phase (stride, cut, knock-on, trap, shield), never blocking valid goalmouth finishes!
  if (!owner.isHoldingBall && state.activeRestart?.takerId !== owner.id) {
    const safeLineMargin = 0.34;
    const bMarginZ = PITCH_HALF_W - Math.abs(ball.pos.z);
    if (bMarginZ < 1.45) {
      const sZ = ball.pos.z >= 0 ? 1 : -1;
      if (ball.vel.z * sZ > -0.15) {
        ball.vel.z = -sZ * Math.max(0.65, Math.abs(ball.vel.z) * 0.55);
      }
      if (owner.vel.z * sZ > 0 && bMarginZ < 0.85) {
        owner.vel.z *= 0.25;
      }
      if (bMarginZ < safeLineMargin) {
        ball.pos.z = sZ * (PITCH_HALF_W - safeLineMargin);
        if (Math.abs(owner.pos.z) > PITCH_HALF_W - safeLineMargin - 0.15) {
          owner.pos.z = sZ * (PITCH_HALF_W - safeLineMargin - 0.15);
        }
      }
    }
    const bMarginX = PITCH_HALF_L - Math.abs(ball.pos.x);
    const inGoalBand = Math.abs(ball.pos.z) < GOAL_HALF_W - 0.18;
    if (!inGoalBand && bMarginX < 1.45) {
      const sX = ball.pos.x >= 0 ? 1 : -1;
      if (ball.vel.x * sX > -0.15) {
        ball.vel.x = -sX * Math.max(0.65, Math.abs(ball.vel.x) * 0.55);
      }
      if (owner.vel.x * sX > 0 && bMarginX < 0.85) {
        owner.vel.x *= 0.25;
      }
      if (bMarginX < safeLineMargin) {
        ball.pos.x = sX * (PITCH_HALF_L - safeLineMargin);
        if (Math.abs(owner.pos.x) > PITCH_HALF_L - safeLineMargin - 0.15) {
          owner.pos.x = sX * (PITCH_HALF_L - safeLineMargin - 0.15);
        }
      }
    }
  }

  // Clamp dribble ball against goalposts & opposing defenders before rolling quaternion sync
  clampDribbleBallAgainstObstaclesZeroGC(state, owner);

  // Unbreakable possession-tether invariant: prevents telepathic distant possession while protecting
  // active sprinting dribblers and sharp cut turns from false drops!
  if (!owner.isHoldingBall && rt.knockOnTouchTimer[slot] <= 0) {
    const finalDx = ball.pos.x - owner.pos.x;
    const finalDz = ball.pos.z - owner.pos.z;
    const finalDist = Math.hypot(finalDx, finalDz);
    const finalFwd = finalDx * moveDirX + finalDz * moveDirZ;
    const finalLat = Math.abs(-finalDx * moveDirZ + finalDz * moveDirX);
    const pBase = slot * 2;
    const pmx = rt.dribblePrevMoveDirXZ[pBase];
    const pmz = rt.dribblePrevMoveDirXZ[pBase + 1];
    const prevMoveDot = pmx !== 0 || pmz !== 0 ? pmx * moveDirX + pmz * moveDirZ : 1.0;
    const wSizeScale = PLAYER_WIDTH_SCALE / 0.98;
    const tetherScale = Math.min(1.06, Math.sqrt(wSizeScale));
    const inActiveCutTurn =
      owner.brakingCutTimer > 0.01 ||
      rt.outerBrakeTimer[slot] > 0.01 ||
      rt.crossoverTimer[slot] > 0.02 ||
      Math.abs(owner.turnRate) >= 1.15 ||
      prevMoveDot < 0.86;
    const hasRoughOrSurgeGlide = rt.knockOnSurgeTimer[slot] > 0.04 && !inActiveCutTurn;
    const isForwardSprintLead = (hasRoughOrSurgeGlide || owner.isSprinting) && finalLat < 0.85 && finalFwd > 0.25;
    const hardControlTether =
      (isForwardSprintLead
        ? 2.85
        : hasRoughOrSurgeGlide
          ? 2.55
          : owner.trapTimer > 0
            ? 2.15
            : inActiveCutTurn
              ? 2.38
              : owner.isSprinting
                ? 2.48
                : 2.02) * tetherScale;
    const leftBehindOrSideways =
      !inActiveCutTurn &&
      !hasRoughOrSurgeGlide &&
      ownerSpd > 2.2 &&
      owner.trapTimer <= 0 &&
      finalDist > 1.98 * tetherScale &&
      (finalFwd < -1.18 || finalLat > 1.48);
    if (finalDist > hardControlTether || leftBehindOrSideways) {
      ball.ownerId = null;
      rt.knockOnSurgeTimer[slot] = 0;
    }
  }

  // Strict ground-contact quaternion rolling sync clamped to physical roll velocity (zero spin explosions on obstacle/cut nudges)
  if (dt > 1e-5 && ball.pos.y <= BALL_RADIUS + 0.02) {
    let rollVx = (ball.pos.x - prevBallX) / dt;
    let rollVz = (ball.pos.z - prevBallZ) / dt;
    const rollSpd = Math.hypot(rollVx, rollVz);
    const maxPhysRollSpd = Math.min(
      14.5,
      Math.max(ownerSpd * 1.45, Math.hypot(ball.vel.x, ball.vel.z) + 0.65, 2.8)
    );
    if (rollSpd > maxPhysRollSpd && rollSpd > 1e-5) {
      const clampRatio = maxPhysRollSpd / rollSpd;
      rollVx *= clampRatio;
      rollVz *= clampRatio;
    }
    ball.spin.x = rollVz / BALL_RADIUS;
    ball.spin.y = 0;
    ball.spin.z = -rollVx / BALL_RADIUS;
    integrateQuaternionFromSpin(ball.orientation, ball.spin.x, 0, ball.spin.z, dt);
    const qLen = Math.hypot(
      ball.orientation.x,
      ball.orientation.y,
      ball.orientation.z,
      ball.orientation.w
    );
    if (!Number.isFinite(qLen) || qLen < 1e-6) {
      ball.orientation.x = 0;
      ball.orientation.y = 0;
      ball.orientation.z = 0;
      ball.orientation.w = 1;
    } else if (Math.abs(qLen - 1.0) > 1e-4) {
      ball.orientation.x /= qLen;
      ball.orientation.y /= qLen;
      ball.orientation.z /= qLen;
      ball.orientation.w /= qLen;
    }
  }
}

/**
 * Calibrates elastic first-touch cushion recoil, duration, and 24-joint contact IK target
 * based on incoming velocity, player stamina, and TurfSurfacePreset (Zero-GC).
 */
export function computeFirstTouchRecoilZeroGC(
  state: MatchEngineState,
  p: PlayerState,
  ball: BallState,
  incomingY: number,
  ballSpeed: number,
  relSpeed: number
): FirstTouchRecoilOut {
  const rt = getOrCreateRealismRuntime(state);
  const stamina01 = clamp(p.stamina / 100, 0, 1);
  const surfaceRecoilScale = 1.0;

  const live = readLiveSkillsZeroGC(p);
  const effectiveInSpeed = Math.max(relSpeed, ballSpeed);
  const speedEffort01 = clamp((effectiveInSpeed - 2.5) / 18.5, 0, 1.35);
  const highPaceCtrlDemand = clamp((effectiveInSpeed - 8.5) / 14.5, 0, 1.2) * (1.08 - live.effBallControlNorm * 0.85);
  const heightEffort01 = clamp(
    Math.max(0, incomingY - 0.28 * PLAYER_HEIGHT_SCALE) / (1.35 * PLAYER_HEIGHT_SCALE),
    0,
    1.15
  );
  const jumpEffort01 = clamp(p.pos.y / 0.85, 0, 1.15);
  const isJumpingChest = p.trapStyle === 'chest' && p.pos.y > 0.08;
  const isStandingChest = p.trapStyle === 'chest' && p.pos.y <= 0.08;
  const isJumpFoot =
    p.trapStyle === 'foot' && (p.pos.y > 0.06 || incomingY >= 0.30 * PLAYER_HEIGHT_SCALE);

  const heightWeight = isJumpingChest ? 0.52 : isStandingChest ? 0.24 : isJumpFoot ? 0.22 : 0.44;
  const jumpWeight = isJumpingChest ? 0.54 : isJumpFoot ? 0.10 : isStandingChest ? 0.12 : 0.36;
  const combinedEffort = clamp(
    speedEffort01 * 0.68 +
      heightEffort01 * heightWeight +
      jumpEffort01 * jumpWeight +
      highPaceCtrlDemand * 0.34,
    0,
    1.60
  );

  const baseDur = isJumpingChest
    ? 0.18
    : isStandingChest
    ? 0.105
    : isJumpFoot
    ? 0.072
    : p.trapStyle === 'thigh'
    ? 0.12
    : 0.080;
  const fatigueStretch = 1.0 + (1.0 - stamina01) * 0.10;
  const sk = p.skills;
  const agility01 = sk ? clamp(((sk.agility ?? 75) - 1) / 98, 0, 1) : 0.72;
  const accel01 = sk ? clamp(((sk.acceleration ?? sk.speed ?? 75) - 1) / 98, 0, 1) : 0.72;
  const techExplosive01 = clamp(
    live.effBallControlNorm * 0.56 + agility01 * 0.24 + accel01 * 0.20,
    0,
    1
  );
  const isLowStrideTouch = incomingY < 0.52 * PLAYER_HEIGHT_SCALE && p.pos.y <= 0.06;
  const slot = getPlayerSlot(p);

  if (live.trapAndDetonateActive > 0) {
    // Velvet Vacuum Platinum: zero-slowdown directional first touch with explosive sprint launch
    _firstTouchOut.trapDur = clamp(
      (0.014 + combinedEffort * 0.018) * 0.38 * FIRST_TOUCH_CONTROL_SCALE,
      0.008,
      0.032
    );
    _firstTouchOut.absorbKeep = isLowStrideTouch
      ? clamp(1.03 - combinedEffort * 0.035, 0.96, 1.035)
      : clamp(0.96 - combinedEffort * 0.05, 0.88, 0.98);
    _firstTouchOut.recoilDist = clamp((0.11 + combinedEffort * 0.06) * FIRST_TOUCH_CONTROL_SCALE, 0.08, 0.16);
    if (p.isSprinting && stamina01 > 0.12) {
      rt.sprintLaunchTimer[slot] = Math.max(rt.sprintLaunchTimer[slot], 0.62);
    }
  } else {
    const skillDurCompress = isLowStrideTouch
      ? clamp(1.12 - techExplosive01 * 0.72, 0.36, 1.12)
      : clamp(1.08 - techExplosive01 * 0.48, 0.54, 1.08);
    _firstTouchOut.trapDur = clamp(
      (baseDur + combinedEffort * 0.13) *
        0.48 *
        1.08 *
        FIRST_TOUCH_CONTROL_SCALE *
        fatigueStretch *
        skillDurCompress *
        (0.56 + 0.44 * live.firstTouchRecoilMult + highPaceCtrlDemand * 0.16),
      0.015,
      0.21
    );
    const controlAbsorbBonus =
      (techExplosive01 - 0.48) * (isLowStrideTouch ? 0.34 : 0.22);
    const baseKeep = isJumpingChest
      ? 0.75
      : isStandingChest
      ? 0.89
      : isJumpFoot
      ? 0.93
      : p.trapStyle === 'thigh'
      ? 0.86
      : 0.91;
    const effortKeepLoss =
      (isJumpingChest ? 0.19 : isStandingChest || isJumpFoot ? 0.14 : 0.15) *
      clamp(1.18 - techExplosive01 * 0.68, 0.45, 1.15);
    const rawKeep = clamp(
      baseKeep - combinedEffort * effortKeepLoss + (82 - p.massKg) * 0.002 + controlAbsorbBonus,
      0.44,
      1.03
    );
    const maxKeepCap = isLowStrideTouch && techExplosive01 >= 0.72 ? 1.028 : 0.96;
    _firstTouchOut.absorbKeep = clamp(rawKeep + Math.max(0, 1.0 - rawKeep) * 0.20, 0.54, maxKeepCap);
    _firstTouchOut.recoilDist = clamp(
      (0.24 + combinedEffort * 0.26 * (1.12 - stamina01 * 0.22)) *
        surfaceRecoilScale *
        FIRST_TOUCH_CONTROL_SCALE *
        clamp(1.12 - techExplosive01 * 0.42, 0.66, 1.12) *
        (live.firstTouchRecoilMult + highPaceCtrlDemand * 0.18),
      0.09,
      0.56
    );
    if (isLowStrideTouch && techExplosive01 >= 0.66 && stamina01 > 0.14) {
      rt.sprintLaunchTimer[slot] = Math.max(
        rt.sprintLaunchTimer[slot],
        (p.isSprinting ? 0.58 : 0.36) * techExplosive01
      );
    }
  }

  const invSpd = relSpeed > 0.1 ? 1.0 / relSpeed : 0;
  recordBallImpactNormal(
    rt,
    invSpd > 0 ? -ball.vel.x * invSpd : 0,
    invSpd > 0 ? -ball.vel.y * invSpd : 1,
    invSpd > 0 ? -ball.vel.z * invSpd : 0,
    clamp(relSpeed * 0.012, 0.04, 0.22)
  );
  if (p.trapStyle === 'foot') {
    const faceX = Math.cos(p.facing);
    const faceZ = Math.sin(p.facing);
    const toBx = ball.pos.x - p.pos.x;
    const toBz = ball.pos.z - p.pos.z;
    const toBLen = Math.hypot(toBx, toBz);
    const dirBx = toBLen > 0.08 ? toBx / toBLen : faceX;
    const dirBz = toBLen > 0.08 ? toBz / toBLen : faceZ;
    const ankleBack = BALL_RADIUS * BALL_VISUAL_SCALE + 0.058 * PLAYER_WIDTH_SCALE;
    const relIncomingH = Math.max(0, incomingY - p.pos.y);
    const isRaisedFootTrap =
      relIncomingH >= 0.21 * PLAYER_HEIGHT_SCALE &&
      relIncomingH <= 0.64 * PLAYER_HEIGHT_SCALE &&
      p.pos.y <= 0.14;
    const contactY = isRaisedFootTrap
      ? clamp(incomingY - BALL_RADIUS * 0.68, 0.14, 0.64 * PLAYER_HEIGHT_SCALE)
      : 0.016;
    setBootContactTargetZeroGC(
      rt,
      p,
      ball.pos.x - dirBx * ankleBack,
      contactY,
      ball.pos.z - dirBz * ankleBack,
      1.0
    );
    rt.touchSensitivityPulse22[slot] = 1.0;
    if (isRaisedFootTrap) {
      const sideCross = faceX * (ball.pos.z - p.pos.z) - faceZ * (ball.pos.x - p.pos.x);
      rt.raisedFootHeight22[slot] = clamp(relIncomingH, 0.21 * PLAYER_HEIGHT_SCALE, 0.64 * PLAYER_HEIGHT_SCALE);
      rt.raisedFootTimer22[slot] = clamp(0.22 + (relIncomingH / PLAYER_HEIGHT_SCALE) * 0.22, 0.22, 0.36);
      rt.raisedFootSide22[slot] = sideCross >= 0 ? 1 : -1;
    }
  }

  if (relSpeed > 6.5) {
    pushVfxEventZeroGC(
      rt,
      surfaceTurfVfxKind(TurfSurfacePreset.DRY_GRASS),
      ball.pos.x,
      Math.max(0.08, incomingY),
      ball.pos.z,
      ball.vel.x * 0.12,
      1.6,
      ball.vel.z * 0.12,
      clamp(relSpeed / 18.0, 0.45, 1.15)
    );
  }

  return _firstTouchOut;
}
