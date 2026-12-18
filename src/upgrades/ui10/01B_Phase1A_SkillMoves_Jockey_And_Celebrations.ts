import {
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
} from '../../game/constants';
import {
  ArmCoverMode,
  getPlayerSlot,
  KineticPitchVfxKind,
  pushKineticPitchEventZeroGC,
  pushVfxEventZeroGC,
  RealismRuntime,
  surfaceTurfVfxKind,
} from '../../game/realismRuntime';
import { getGiftedSkillRankZeroGC, GiftedSkillId, readLiveSkillsZeroGC } from '../../game/skills';
import {
  MatchEngineState,
  MatchPhase,
  PlayerAnimAction,
  PlayerRole,
  PlayerState,
  TeamSide,
  Vec3,
} from '../../game/types';
import { computeUi10SkillVisualHooksZeroGC } from './designerActions';
import {
  captureGoalBroadcastTelemetryZeroGC,
  clampUi10,
  getCanonicalSlotUi10,
  nextVisualRand01ZeroGC,
  pushTurfScuffStampZeroGC,
  wrapAngleUi10,
} from './designerCore';
import {
  CelebrationChoreographyKind,
  DefensiveJockeyMode,
  MicroSkillAnimKind,
  ScuffStampKind,
  Ui10VisualDynamicsRuntimeSoA,
} from './designerTypes';
import {
  blendLegJointPoseInPlace,
  FullBodyPoseAccumulator,
} from './01A_Phase1A_BilateralStrike_Kinematics_And_IK';

function lerpFast(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

// MODULE: src/upgrades/ui10/dynamics/skillMovesCore.ts
export function stepMicroSkillMoveTriggersZeroGC(
  state: MatchEngineState,
  ui10Rt: Ui10VisualDynamicsRuntimeSoA,
  realRt: RealismRuntime,
  dt: number
): void {
  const dyn = ui10Rt.dynamics;
  const { players, ball } = state;
  const count = Math.min(22, players.length);

  for (let i = 0; i < count; i++) {
    const p = players[i];
    const slot = getCanonicalSlotUi10(p);
    if (dyn.skillAnimTimer22[slot] > 0) {
      dyn.skillAnimTimer22[slot] = Math.max(0, dyn.skillAnimTimer22[slot] - dt);
      if (dyn.skillAnimTimer22[slot] <= 0) {
        dyn.skillAnimKind22[slot] = MicroSkillAnimKind.NONE;
      }
      continue;
    }

    if (
      state.phase !== MatchPhase.LIVE ||
      ball.ownerId !== p.id ||
      p.role === PlayerRole.GK ||
      p.slideTimer > 0 ||
      p.animAction !== PlayerAnimAction.NONE
    ) {
      continue;
    }

    const rSlot = getPlayerSlot(p);
    const spd = Math.hypot(p.vel.x, p.vel.z);
    const hooks = computeUi10SkillVisualHooksZeroGC(p);
    const live = readLiveSkillsZeroGC(p);
    const ankleRank = getGiftedSkillRankZeroGC(live, GiftedSkillId.ANKLE_ASSASSIN);
    const phantomRank = getGiftedSkillRankZeroGC(live, GiftedSkillId.PHANTOM_GRAVITY);

    let nearestOppDist = 99.0;
    let oppSideSign: -1 | 1 = 1;
    const rightX = -Math.sin(p.pelvisYaw);
    const rightZ = Math.cos(p.pelvisYaw);
    for (let j = 0; j < count; j++) {
      const opp = players[j];
      if (opp.team === p.team) continue;
      const dx = opp.pos.x - p.pos.x;
      const dz = opp.pos.z - p.pos.z;
      const d = Math.hypot(dx, dz);
      if (d < nearestOppDist) {
        nearestOppDist = d;
        oppSideSign = dx * rightX + dz * rightZ >= 0 ? -1 : 1;
      }
    }

    const cadScale = 1.0 / hooks.skillFeintCadenceMult;
    if (realRt.knockOnSurgeTimer[rSlot] > 0.72 && spd > 3.6) {
      dyn.skillAnimKind22[slot] = MicroSkillAnimKind.EXPLOSIVE_KNOCK_ON_LEAN;
      dyn.skillAnimDuration22[slot] = 0.34 * cadScale;
      dyn.skillAnimTimer22[slot] = dyn.skillAnimDuration22[slot];
      dyn.skillAnimDirSign22[slot] = oppSideSign;
    } else if (p.brakingCutTimer > 0.08 && nearestOppDist < 4.2) {
      const useRoulette = (ankleRank >= 3 || phantomRank >= 3) && nextVisualRand01ZeroGC(ui10Rt) > 0.52;
      dyn.skillAnimKind22[slot] = useRoulette
        ? MicroSkillAnimKind.ROULETTE_MARSEILLE
        : MicroSkillAnimKind.DRAG_BACK_PIVOT;
      dyn.skillAnimDuration22[slot] = (useRoulette ? 0.44 : 0.32) * cadScale;
      dyn.skillAnimTimer22[slot] = dyn.skillAnimDuration22[slot];
      dyn.skillAnimDirSign22[slot] = oppSideSign;
    } else if (realRt.outerBrakeTimer[rSlot] > 0.08 && nearestOppDist < 4.6) {
      const useElastico = (ankleRank >= 2 || live.effAgilityNorm > 0.82) && nextVisualRand01ZeroGC(ui10Rt) > 0.45;
      dyn.skillAnimKind22[slot] = useElastico
        ? MicroSkillAnimKind.ELASTICO_WHIP
        : MicroSkillAnimKind.LA_CROQUETA_SHIFT;
      dyn.skillAnimDuration22[slot] = (useElastico ? 0.36 : 0.30) * cadScale;
      dyn.skillAnimTimer22[slot] = dyn.skillAnimDuration22[slot];
      dyn.skillAnimDirSign22[slot] = (realRt.crossoverSign[rSlot] >= 0 ? 1 : -1) as -1 | 1;
    } else if (realRt.crossoverTimer[rSlot] > 0.12 && nearestOppDist < 5.2 && spd > 2.4) {
      const useStepOver = nextVisualRand01ZeroGC(ui10Rt) > 0.42;
      dyn.skillAnimKind22[slot] = useStepOver
        ? MicroSkillAnimKind.STEP_OVER_FEINT
        : MicroSkillAnimKind.BODY_SWERVE_DROP;
      dyn.skillAnimDuration22[slot] = (useStepOver ? 0.34 : 0.28) * cadScale;
      dyn.skillAnimTimer22[slot] = dyn.skillAnimDuration22[slot];
      dyn.skillAnimDirSign22[slot] = (realRt.crossoverSign[rSlot] >= 0 ? 1 : -1) as -1 | 1;
      pushKineticPitchEventZeroGC(
        realRt,
        KineticPitchVfxKind.PIVOT_CHEVRON,
        p.pos.x,
        p.pos.z,
        p.pelvisYaw,
        0.72 * PLAYER_WIDTH_SCALE,
        0.24,
        0x22d3ee
      );
    }
  }
}

export function applyMicroSkillJointOverlayZeroGC(
  player: PlayerState,
  ui10Rt: Readonly<Ui10VisualDynamicsRuntimeSoA>,
  pose: FullBodyPoseAccumulator
): boolean {
  const slot = getCanonicalSlotUi10(player);
  const dyn = ui10Rt.dynamics;
  const kind = dyn.skillAnimKind22[slot] as MicroSkillAnimKind;
  const rem = dyn.skillAnimTimer22[slot];
  if (kind === MicroSkillAnimKind.NONE || rem <= 0) return false;

  const dur = Math.max(0.12, dyn.skillAnimDuration22[slot]);
  const u = clampUi10(1.0 - rem / dur, 0, 1);
  const env = Math.sin(u * Math.PI);
  const dir: -1 | 1 = dyn.skillAnimDirSign22[slot] < 0 ? -1 : 1;
  const activeLeg = dir === 1 ? pose.rightLeg : pose.leftLeg;
  const supportLeg = dir === 1 ? pose.leftLeg : pose.rightLeg;

  switch (kind) {
    case MicroSkillAnimKind.STEP_OVER_FEINT: {
      const orbit = u * Math.PI * 2.0;
      pose.targetPelvisY -= 0.048 * env;
      pose.pelvisRx += -dir * 0.15 * Math.sin(orbit);
      pose.chestRx += -dir * 0.18 * Math.sin(orbit);
      pose.chestRy += dir * 0.24 * env;
      pose.lShX -= 0.18 * env;
      pose.rShX += 0.18 * env;
      blendLegJointPoseInPlace(
        activeLeg,
        dir * (0.04 + 0.20 * Math.max(0, Math.sin(orbit))),
        dir * 0.22 * Math.cos(orbit),
        0.54 + 0.22 * Math.sin(orbit),
        -0.86 - 0.24 * Math.abs(Math.cos(orbit)),
        0,
        0,
        0.18,
        0.14,
        env * 0.88
      );
      break;
    }
    case MicroSkillAnimKind.BODY_SWERVE_DROP: {
      const dip = Math.sin(u * Math.PI * 2.0);
      pose.targetPelvisY -= 0.056 * env;
      pose.pelvisRx += dir * 0.17 * dip;
      pose.waistRx += dir * 0.14 * dip;
      pose.chestRx += dir * 0.18 * dip;
      pose.headRz -= 0.14 * env;
      pose.lShX -= 0.22 * env;
      pose.rShX += 0.22 * env;
      break;
    }
    case MicroSkillAnimKind.LA_CROQUETA_SHIFT: {
      const firstFoot = u < 0.5 ? Math.sin(u * 2.0 * Math.PI) : 0;
      const secondFoot = u >= 0.5 ? Math.sin((u - 0.5) * 2.0 * Math.PI) : 0;
      pose.targetPelvisY -= 0.042 * env;
      pose.pelvisRy += dir * 0.22 * env;
      blendLegJointPoseInPlace(activeLeg, dir * 0.20, -dir * 0.36, 0.36, -0.58, 0, dir * 0.26, 0.16, 0.08, firstFoot);
      blendLegJointPoseInPlace(supportLeg, -dir * 0.18, dir * 0.34, 0.38, -0.56, 0, -dir * 0.24, 0.16, 0.08, secondFoot);
      break;
    }
    case MicroSkillAnimKind.DRAG_BACK_PIVOT: {
      pose.targetPelvisY -= 0.054 * env;
      pose.pelvisRy += dir * 0.36 * env;
      pose.waistRy += dir * 0.28 * env;
      pose.chestRz -= 0.16 * env;
      const pullZ = lerpFast(0.58, -0.34, u);
      blendLegJointPoseInPlace(activeLeg, dir * 0.08, 0, pullZ, -0.68, 0, 0, -0.22, 0.22, env * 0.92);
      break;
    }
    case MicroSkillAnimKind.ELASTICO_WHIP: {
      const snap = Math.sin(u * Math.PI * 2.0);
      pose.targetPelvisY -= 0.046 * env;
      pose.pelvisRx += -dir * 0.18 * snap;
      pose.chestRy += -dir * 0.26 * snap;
      blendLegJointPoseInPlace(
        activeLeg,
        dir * (0.10 + 0.18 * Math.max(0, snap)),
        dir * 0.38 * snap,
        0.52,
        -0.72,
        0,
        -dir * 0.32 * snap,
        0.16,
        0.12,
        env * 0.92
      );
      break;
    }
    case MicroSkillAnimKind.ROULETTE_MARSEILLE: {
      const spinYaw = dir * Math.sin(u * Math.PI) * 0.34;
      pose.targetPelvisY -= 0.052 * env;
      pose.pelvisRy += spinYaw * 0.55;
      pose.waistRy += spinYaw * 0.60;
      pose.chestRy += spinYaw * 0.75;
      pose.lShX -= 0.38 * env;
      pose.rShX += 0.38 * env;
      pose.lElbZ = lerpFast(pose.lElbZ, 0.78, env);
      pose.rElbZ = lerpFast(pose.rElbZ, 0.78, env);
      blendLegJointPoseInPlace(activeLeg, dir * 0.12, 0, 0.42 * (1.0 - u), -0.82, 0, 0, -0.18, 0.20, env * 0.85);
      break;
    }
    case MicroSkillAnimKind.EXPLOSIVE_KNOCK_ON_LEAN: {
      pose.targetPelvisY -= 0.036 * env;
      pose.waistRz -= 0.16 * env;
      pose.chestRz -= 0.22 * env;
      pose.headRz += 0.18 * env;
      pose.lShZ += 0.22 * env;
      pose.rShZ -= 0.22 * env;
      break;
    }
    default:
      return false;
  }
  return true;
}

export function computeDynamicDribbleFootworkZeroGC(
  player: PlayerState,
  ballPos: Vec3,
  ballOwnerId: string | null,
  moveFactor: number,
  realRt: RealismRuntime | undefined,
  pose: FullBodyPoseAccumulator
): void {
  if (ballOwnerId !== player.id || player.animAction !== PlayerAnimAction.NONE) {
    return;
  }
  const sizeScale = PLAYER_WIDTH_SCALE / 0.98;
  const dx = ballPos.x - player.pos.x;
  const dz = ballPos.z - player.pos.z;
  const distXZ = Math.hypot(dx, dz);
  if (distXZ > 1.85 * sizeScale) return;

  const cosY = Math.cos(player.pelvisYaw);
  const sinY = Math.sin(player.pelvisYaw);
  const fwdDist = dx * cosY + dz * sinY;
  const latRight = -dx * sinY + dz * cosY;
  const activeLeg = latRight >= 0 ? pose.rightLeg : pose.leftLeg;
  const sideSign = latRight >= 0 ? 1 : -1;
  const slot = getCanonicalSlotUi10(player);

  const isLeftActive = latRight < 0;
  const activeInStance = isLeftActive ? player.leftFootInStance : player.rightFootInStance;
  // Allow subtle ankle/toe feathering even near stance lift while keeping planted knee/hip solidly grounded
  const swingGuard = activeInStance && player.pos.y <= 0.08 ? 0.0 : 1.0;
  const microAnkleGuard = activeInStance && player.pos.y <= 0.08 ? 0.28 : 1.0;

  // Touch-and-Control first-touch cushion reception pose (smooth soft-ankle withdrawal)
  if (player.trapTimer > 0.02 && distXZ < 1.45 * sizeScale) {
    const trapEnv = clampUi10(player.trapTimer / 0.32, 0, 1);
    const legEnv = trapEnv * swingGuard;
    pose.headRz -= 0.16 * trapEnv;
    pose.headRy += clampUi10(latRight * 0.42, -0.26, 0.26) * trapEnv;
    if (legEnv > 0.01) {
      activeLeg.hipX += sideSign * 0.06 * legEnv;
      activeLeg.hipZ += 0.26 * legEnv;
      activeLeg.kneeZ -= 0.24 * legEnv;
      activeLeg.ankleX += sideSign * 0.16 * legEnv;
      activeLeg.ankleY += sideSign * 0.38 * legEnv;
      activeLeg.ankleZ += 0.18 * legEnv;
      activeLeg.toeZ += 0.16 * legEnv;
    }
    return;
  }

  // Determine inside-of-foot vs outside-of-foot contact surface based on lateral ball offset & active turning yaw
  const yawRate = player.turnRate;
  const absLat = Math.abs(latRight);
  const outLatThresh = 0.14 * sizeScale;
  const isOutsideCut = (sideSign > 0 && (latRight > outLatThresh || yawRate < -2.2)) || (sideSign < 0 && (latRight < -outLatThresh || yawRate > 2.2));
  const surfaceSign = isOutsideCut ? -1 : 1;

  const prox01 = 1.0 - clampUi10(distXZ / (1.55 * sizeScale), 0, 1);
  const sensPulse = realRt ? clampUi10(realRt.touchSensitivityPulse22[slot], 0, 1) : 0;
  const cdPulse = realRt
    ? clampUi10(1.0 - realRt.dribbleTouchCooldown / 0.19, 0, 1)
    : 0.45;
  const phasePulse = realRt ? Math.max(0, Math.sin(realRt.dribbleTouchPhase)) : 0.45;

  // Even at very low speed (close-control micro-touches / ball roll), show crisp tactile foot sensitivity
  const speedWeight = clampUi10(0.28 + moveFactor * 0.72, 0.28, 1.0);
  const rawTouchPulse = Math.max(
    sensPulse * 0.95,
    (phasePulse * 0.52 + cdPulse * 0.48) * prox01 * (player.isSprinting ? 0.78 : 0.64)
  ) * speedWeight;

  if (rawTouchPulse <= 0.025) return;

  const swingPulse = rawTouchPulse * swingGuard;
  const anklePulse = rawTouchPulse * microAnkleGuard;
  const reachFactor = clampUi10((fwdDist - 0.18 * sizeScale) / (0.62 * sizeScale), 0, 1);

  // Expressive ball-tracking glance, subtle upper-chest lean over the dribble & counter-hip opening toward ball contact
  const sprintLeanScale = player.isSprinting ? 1.25 : 0.78;
  pose.headRz -= (0.11 + 0.06 * prox01) * rawTouchPulse;
  pose.headRy += clampUi10(latRight * 0.38, -0.26, 0.26) * rawTouchPulse;
  pose.chestRz -= 0.032 * sprintLeanScale * prox01 * rawTouchPulse;
  pose.chestRy += clampUi10(-sideSign * surfaceSign * 0.06, -0.075, 0.075) * rawTouchPulse;

  if (swingPulse > 0.02) {
    // Keep abduction outward on the active leg's anatomical side (+hipX for rightLeg, -hipX for leftLeg) so legs never cross!
    activeLeg.hipX += sideSign * (0.045 + absLat * 0.12) * swingPulse;
    activeLeg.hipZ += ((player.isSprinting ? 0.29 : 0.21) + reachFactor * 0.13) * swingPulse;
    activeLeg.kneeZ -= (0.15 + (1.0 - reachFactor) * 0.11) * swingPulse;
  }
  activeLeg.ankleX += sideSign * surfaceSign * 0.24 * anklePulse;
  activeLeg.ankleY += sideSign * surfaceSign * (isOutsideCut ? 0.38 : 0.44) * anklePulse;
  activeLeg.ankleZ += (isOutsideCut ? 0.05 : 0.20) * anklePulse;
  activeLeg.toeZ += (isOutsideCut ? 0.16 : 0.24) * anklePulse;
}

// MODULE: src/upgrades/ui10/dynamics/defensiveJockeyCore.ts
export function stepDefensiveJockeyAndAerialStateZeroGC(
  state: MatchEngineState,
  ui10Rt: Ui10VisualDynamicsRuntimeSoA,
  dt: number
): void {
  const dyn = ui10Rt.dynamics;
  const { players, ball } = state;
  const count = Math.min(22, players.length);

  let carrier: PlayerState | null = null;
  if (ball.ownerId !== null) {
    for (let i = 0; i < count; i++) {
      if (players[i].id === ball.ownerId) {
        carrier = players[i];
        break;
      }
    }
  }

  for (let i = 0; i < count; i++) {
    const p = players[i];
    const slot = getCanonicalSlotUi10(p);
    const spd = Math.hypot(p.vel.x, p.vel.z);
    const hooks = computeUi10SkillVisualHooksZeroGC(p);

    if (p.pos.y > 0.08) {
      let minOppAirDist = 99.0;
      for (let j = 0; j < count; j++) {
        const opp = players[j];
        if (opp.team === p.team) continue;
        const d = Math.hypot(opp.pos.x - p.pos.x, opp.pos.z - p.pos.z);
        if (d < minOppAirDist) minOppAirDist = d;
      }
      const targetBrace = minOppAirDist < 2.1 ? clampUi10(1.0 - minOppAirDist / 2.2, 0, 1) : 0;
      dyn.aerialContestBrace01_22[slot] += (targetBrace - dyn.aerialContestBrace01_22[slot]) * Math.min(1, 14.0 * dt);
    } else {
      dyn.aerialContestBrace01_22[slot] *= Math.exp(-12.0 * dt);
    }

    const canJockey =
      state.phase === MatchPhase.LIVE &&
      ball.ownerId !== p.id &&
      p.role !== PlayerRole.GK &&
      p.slideTimer <= 0 &&
      p.diveTimer <= 0 &&
      p.pos.y <= 0.05 &&
      p.animAction === PlayerAnimAction.NONE;

    if (!canJockey) {
      dyn.jockeyMode22[slot] = DefensiveJockeyMode.NONE;
      dyn.jockeyCrouch01_22[slot] *= Math.exp(-12.0 * dt);
      continue;
    }

    const threatX = carrier ? carrier.pos.x : ball.pos.x;
    const threatZ = carrier ? carrier.pos.z : ball.pos.z;
    const isDefendingTeam = carrier ? carrier.team !== p.team : ball.lastTouchTeam !== p.team;
    const distThreat = Math.hypot(threatX - p.pos.x, threatZ - p.pos.z);

    if (!isDefendingTeam || distThreat > 5.0) {
      dyn.jockeyMode22[slot] = DefensiveJockeyMode.NONE;
      dyn.jockeyCrouch01_22[slot] *= Math.exp(-10.0 * dt);
      continue;
    }

    const ownGoalX = p.team === TeamSide.HOME ? -PITCH_HALF_L : PITCH_HALF_L;
    const inOwnBox =
      Math.abs(ownGoalX - p.pos.x) <= PENALTY_BOX_DEPTH + 1.5 &&
      Math.abs(p.pos.z) <= PENALTY_BOX_WIDTH * 0.52;
    const carrierChargingShot =
      inOwnBox &&
      distThreat < 5.0 &&
      ((state.chargeIndicator.activeAction !== null && state.chargeIndicator.power > 0.15) ||
        Math.hypot(ball.vel.x, ball.vel.z) > 16.5);

    const fwdX = Math.cos(p.pelvisYaw);
    const fwdZ = Math.sin(p.pelvisYaw);
    const fwdVel = spd > 0.2 ? (p.vel.x * fwdX + p.vel.z * fwdZ) / spd : 0;

    if (carrierChargingShot) {
      dyn.jockeyMode22[slot] = DefensiveJockeyMode.SHOT_BLOCK_SHIELD;
    } else if (spd > 1.4 && fwdVel < -0.38) {
      dyn.jockeyMode22[slot] = DefensiveJockeyMode.BACKPEDAL_HIP_CROSSOVER;
    } else if (spd > 4.6 && fwdVel > 0.55) {
      dyn.jockeyMode22[slot] = DefensiveJockeyMode.RECOVERY_TRACK_SPRINT;
    } else {
      dyn.jockeyMode22[slot] = DefensiveJockeyMode.CONTAIN_SPLIT_CROUCH;
    }

    const targetCrouch = clampUi10((1.0 - distThreat / 4.6) * (spd < 4.2 ? 0.72 : 0.36), 0.0, 0.72);
    dyn.jockeyCrouch01_22[slot] += (targetCrouch - dyn.jockeyCrouch01_22[slot]) * Math.min(1, 12.0 * dt);
    dyn.jockeyShufflePhase22[slot] =
      (dyn.jockeyShufflePhase22[slot] + dt * hooks.jockeyShuffleHz * Math.PI * 2.0) % (Math.PI * 2.0);
  }
}

export function applyDefensiveJockeyJointPoseZeroGC(
  player: PlayerState,
  ui10Rt: Readonly<Ui10VisualDynamicsRuntimeSoA>,
  moveFactor: number,
  pose: FullBodyPoseAccumulator,
  realRt?: RealismRuntime
): boolean {
  const slot = getCanonicalSlotUi10(player);
  const dyn = ui10Rt.dynamics;

  // Realistic single-arm defensive check/reach toward nearby opponent carrier, aimed dynamically at rival's actual 3D angle & distance
  let armCheckApplied = false;
  if (realRt) {
    const armCheck = realRt.defArmCheckIntensity22[slot];
    const armSide = realRt.defArmCheckSide22[slot];
    if (armCheck > 0.04 && armSide !== 0) {
      const w = clampUi10(armCheck, 0, 1);
      const defRivalAng = realRt.armCoverRivalAngle22[slot];
      const defRivalDist = realRt.armCoverRivalDist22[slot] || 1.15;
      const defRelYaw = wrapAngleUi10(defRivalAng - player.pelvisYaw);
      const defFwd = Math.cos(defRelYaw);
      const defDistFit = clampUi10((defRivalDist - 0.62) / 0.76, 0.26, 1.0);
      const defShZ = clampUi10(defFwd * 0.58 + (defFwd >= 0 ? 0.16 : -0.05), -0.46, 0.62);
      const defShX = 0.28 + (1.0 - Math.abs(defFwd) * 0.42) * 0.28 * defDistFit;
      const defShY = -armSide * (0.28 + (1.0 - Math.max(0, defFwd)) * 0.18);
      const defElbZ = clampUi10(0.76 + (1.0 - defDistFit) * 0.34, 0.72, 1.16);

      pose.chestRy = lerpFast(pose.chestRy, -armSide * 0.14, w * 0.62);
      pose.waistRz -= 0.05 * w;
      if (armSide > 0) {
        pose.rClavY = lerpFast(pose.rClavY, -0.12, w);
        pose.rShX = lerpFast(pose.rShX, defShX, w);
        pose.rShY = lerpFast(pose.rShY, defShY, w);
        pose.rShZ = lerpFast(pose.rShZ, defShZ, w);
        pose.rElbZ = lerpFast(pose.rElbZ, defElbZ, w);
        pose.rWristZ = lerpFast(pose.rWristZ, -0.14, w);
        pose.rFingerCurl = lerpFast(pose.rFingerCurl, 0.18, w);
      } else {
        pose.lClavY = lerpFast(pose.lClavY, 0.12, w);
        pose.lShX = lerpFast(pose.lShX, -defShX, w);
        pose.lShY = lerpFast(pose.lShY, defShY, w);
        pose.lShZ = lerpFast(pose.lShZ, defShZ, w);
        pose.lElbZ = lerpFast(pose.lElbZ, defElbZ, w);
        pose.lWristZ = lerpFast(pose.lWristZ, -0.14, w);
        pose.lFingerCurl = lerpFast(pose.lFingerCurl, 0.18, w);
      }
      armCheckApplied = true;
    }
  }

  const crouch = dyn.jockeyCrouch01_22[slot];
  const mode = dyn.jockeyMode22[slot] as DefensiveJockeyMode;
  if (mode === DefensiveJockeyMode.NONE || crouch <= 0.04) return armCheckApplied;

  const shufSin = Math.sin(dyn.jockeyShufflePhase22[slot]);
  const shufAbs = Math.abs(shufSin);

  pose.targetPelvisY -= 0.018 * crouch + 0.004 * shufAbs * crouch;
  pose.waistRz -= 0.032 * crouch;
  pose.chestRz -= 0.045 * crouch;
  pose.headRz += 0.065 * crouch;

  if (mode === DefensiveJockeyMode.SHOT_BLOCK_SHIELD) {
    pose.lShX = lerpFast(pose.lShX, -0.32, crouch);
    pose.rShX = lerpFast(pose.rShX, 0.32, crouch);
    pose.lShZ = lerpFast(pose.lShZ, 0.24, crouch);
    pose.rShZ = lerpFast(pose.rShZ, 0.24, crouch);
    pose.lElbZ = lerpFast(pose.lElbZ, 0.78, crouch);
    pose.rElbZ = lerpFast(pose.rElbZ, 0.78, crouch);
    pose.lFingerCurl = lerpFast(pose.lFingerCurl, 0.40, crouch);
    pose.rFingerCurl = lerpFast(pose.rFingerCurl, 0.40, crouch);
  } else {
    const flare = 0.14 + 0.14 * crouch;
    pose.lClavX -= 0.025 * crouch;
    pose.rClavX += 0.025 * crouch;
    pose.lShX = lerpFast(pose.lShX, -flare - 0.04 * shufAbs, crouch * 0.62);
    pose.rShX = lerpFast(pose.rShX, flare + 0.04 * shufAbs, crouch * 0.62);
    pose.lShZ = lerpFast(pose.lShZ, 0.22 + 0.08 * shufSin, crouch * 0.58);
    pose.rShZ = lerpFast(pose.rShZ, 0.22 - 0.08 * shufSin, crouch * 0.58);
    pose.lElbZ = lerpFast(pose.lElbZ, 0.88, crouch * 0.68);
    pose.rElbZ = lerpFast(pose.rElbZ, 0.88, crouch * 0.68);
    pose.lFingerCurl = lerpFast(pose.lFingerCurl, 0.20, crouch);
    pose.rFingerCurl = lerpFast(pose.rFingerCurl, 0.20, crouch);
  }

  if (mode === DefensiveJockeyMode.BACKPEDAL_HIP_CROSSOVER) {
    pose.pelvisRy += 0.28 * shufSin * crouch;
    pose.waistRy -= 0.20 * shufSin * crouch;
  }

  // Keep grounded defenders' world-locked 2-bone leg IK intact so cleats stay planted on grass (zero skating/floating!)
  if (player.pos.y > 0.08) {
    const legBlend = crouch * (1.0 - moveFactor * 0.55);
    blendLegJointPoseInPlace(
      pose.leftLeg,
      0.22 + 0.05 * Math.max(0, shufSin),
      0.08,
      0.34,
      -0.68,
      0,
      0,
      0.28,
      0.24,
      legBlend
    );
    blendLegJointPoseInPlace(
      pose.rightLeg,
      -0.22 - 0.05 * Math.max(0, -shufSin),
      -0.08,
      0.34,
      -0.68,
      0,
      0,
      0.28,
      0.24,
      legBlend
    );
  }
  return true;
}

export function applyAerialShoulderDuelPoseZeroGC(
  player: PlayerState,
  ui10Rt: Readonly<Ui10VisualDynamicsRuntimeSoA>,
  pose: FullBodyPoseAccumulator
): void {
  const slot = getCanonicalSlotUi10(player);
  const brace = ui10Rt.dynamics.aerialContestBrace01_22[slot];
  if (brace <= 0.04 || player.pos.y <= 0.06) return;

  const sideSign = player.index % 2 === 0 ? 1 : -1;
  pose.chestRx += -sideSign * 0.18 * brace;
  pose.chestRy += sideSign * 0.16 * brace;
  pose.lShX -= 0.28 * brace;
  pose.rShX += 0.28 * brace;
  pose.lElbZ = lerpFast(pose.lElbZ, 1.04, brace * 0.75);
  pose.rElbZ = lerpFast(pose.rElbZ, 1.04, brace * 0.75);
}

/**
 * Physical Collision Recoil, Forearm Push-Off, Ball-Shielding Arm-Bar & Heavy Stumble Overlay:
 * Drives crisp upper-body, pelvis-crouch, and arm kinetics from live engine collision impulses
 * while leaving stance-leg world IK targets intact so cleats remain planted cleanly on the turf.
 */
export function applyCollisionPushAndRecoilPoseZeroGC(
  player: PlayerState,
  pose: FullBodyPoseAccumulator,
  realRt?: RealismRuntime
): void {
  if (
    player.slideTimer > 0 ||
    player.diveTimer > 0 ||
    player.animAction === PlayerAnimAction.SLIDE_TACKLE ||
    player.animAction === PlayerAnimAction.GK_SAVE_DIVE
  ) {
    return;
  }

  const slot = getPlayerSlot(player);
  const pushPhase = player.pushOffTimer > 0.01 ? clampUi10(player.pushOffTimer / 0.24, 0, 1) : 0;
  // Bell-curve pulse avoids stiff flat-held push-offs: snappy athletic fend then natural retract
  const smoothPushBell = pushPhase > 0 ? Math.sin(pushPhase * Math.PI) * 0.68 + pushPhase * 0.32 : 0;
  const pushEnv =
    pushPhase > 0
      ? smoothPushBell *
        clampUi10(player.pushOffStrength > 0 ? player.pushOffStrength : 0.65, 0.25, 1.0)
      : 0;
  const shieldEnv = clampUi10(player.shielding, 0, 1);
  const armMode: ArmCoverMode = realRt ? (realRt.armCoverMode22[slot] as ArmCoverMode) : ArmCoverMode.NONE;
  const armCoverInt = realRt ? clampUi10(realRt.armCoverIntensity22[slot], 0, 1) : 0;
  const armCoverSideRaw = realRt ? realRt.armCoverSide22[slot] : 0;
  const jostleBrace = realRt ? clampUi10(realRt.jostleBraceTimer[slot] / 0.24, 0, 1) : 0;
  const jostleAmt = clampUi10(Math.max(player.jostleImpulse * 0.52, jostleBrace * 0.72), 0, 1.0);
  const stumbleEnv = player.stumbleTimer > 0.01 ? clampUi10(player.stumbleTimer / 0.34, 0, 1) : 0;

  if (
    pushEnv <= 0.02 &&
    shieldEnv <= 0.04 &&
    jostleAmt <= 0.03 &&
    stumbleEnv <= 0.03 &&
    (armMode === ArmCoverMode.NONE || armCoverInt <= 0.04)
  ) {
    return;
  }

  const fwdX = Math.cos(player.pelvisYaw);
  const fwdZ = Math.sin(player.pelvisYaw);
  const rightX = -fwdZ;
  const rightZ = fwdX;
  const comFwd = clampUi10((player.comOffsetX * fwdX + player.comOffsetZ * fwdZ) * 4.2, -1, 1);
  const comRight = clampUi10((player.comOffsetX * rightX + player.comOffsetZ * rightZ) * 4.2, -1, 1);

  // Resolve live rival world direction & distance so every arm cover/fend pose aims accurately in 3D space
  const hasTrackedRivalAngle = realRt !== undefined && armMode !== ArmCoverMode.NONE && armCoverInt > 0.04;
  const rivalWorldAngle = hasTrackedRivalAngle
    ? realRt!.armCoverRivalAngle22[slot]
    : player.shieldRivalAngle;
  const rivalDist = hasTrackedRivalAngle ? realRt!.armCoverRivalDist22[slot] || 1.12 : 1.12;
  const relRival = wrapAngleUi10(rivalWorldAngle - player.pelvisYaw);
  const rivalFwd = Math.cos(relRival); // +1 directly ahead, 0 side-by-side, -1 directly behind
  const rivalLat = Math.sin(relRival); // +1 right (+Z), -1 left (-Z)
  const distFit = clampUi10((rivalDist - 0.62) / 0.68, 0.24, 1.0);

  // 1) Active forearm push-off / fend-off drive (aligned to live rival direction, compact bell-curve fend)
  if (pushEnv > 0.02) {
    const pushSide =
      armCoverSideRaw !== 0
        ? armCoverSideRaw
        : player.shieldArmSide !== 0
          ? player.shieldArmSide
          : Math.abs(rivalLat) > 0.08
            ? rivalLat >= 0
              ? 1
              : -1
            : comRight >= 0
              ? -1
              : 1;
    const pushShZ = clampUi10(rivalFwd * 0.62 + (rivalFwd >= 0 ? 0.16 : -0.06), -0.48, 0.64);
    const pushShX = 0.34 + (1.0 - Math.abs(rivalFwd) * 0.38) * 0.28 * distFit;
    const pushShY = -pushSide * (0.32 + (1.0 - Math.max(0, rivalFwd)) * 0.18);
    const pushElbZ = clampUi10(0.68 + (1.0 - distFit) * 0.32, 0.64, 1.06);

    pose.targetPelvisY -= 0.020 * pushEnv;
    pose.waistRz -= 0.062 * pushEnv;
    pose.chestRz -= 0.082 * pushEnv;
    pose.chestRy += -pushSide * 0.24 * pushEnv;
    pose.waistRy += -pushSide * 0.11 * pushEnv;
    pose.chestRx += pushSide * 0.075 * pushEnv;
    pose.headRz += 0.055 * pushEnv;
    if (pushSide > 0) {
      pose.rClavY = lerpFast(pose.rClavY, -0.14, pushEnv);
      pose.rShX = lerpFast(pose.rShX, pushShX, pushEnv);
      pose.rShY = lerpFast(pose.rShY, pushShY, pushEnv);
      pose.rShZ = lerpFast(pose.rShZ, pushShZ, pushEnv);
      pose.rElbZ = lerpFast(pose.rElbZ, pushElbZ, pushEnv);
      pose.rWristZ = lerpFast(pose.rWristZ, -0.15, pushEnv);
      pose.rFingerCurl = lerpFast(pose.rFingerCurl, 0.14, pushEnv);

      pose.lShX = lerpFast(pose.lShX, -0.26, pushEnv * 0.60);
      pose.lShZ = lerpFast(pose.lShZ, -pushShZ * 0.32, pushEnv * 0.60);
      pose.lElbZ = lerpFast(pose.lElbZ, 1.04, pushEnv * 0.60);
    } else {
      pose.lClavY = lerpFast(pose.lClavY, 0.14, pushEnv);
      pose.lShX = lerpFast(pose.lShX, -pushShX, pushEnv);
      pose.lShY = lerpFast(pose.lShY, pushShY, pushEnv);
      pose.lShZ = lerpFast(pose.lShZ, pushShZ, pushEnv);
      pose.lElbZ = lerpFast(pose.lElbZ, pushElbZ, pushEnv);
      pose.lWristZ = lerpFast(pose.lWristZ, -0.15, pushEnv);
      pose.lFingerCurl = lerpFast(pose.lFingerCurl, 0.14, pushEnv);

      pose.rShX = lerpFast(pose.rShX, 0.26, pushEnv * 0.60);
      pose.rShZ = lerpFast(pose.rShZ, -pushShZ * 0.32, pushEnv * 0.60);
      pose.rElbZ = lerpFast(pose.rElbZ, 1.04, pushEnv * 0.60);
    }
    pose.smoothRate = Math.max(pose.smoothRate, 30.0);
  }

  // 2) Contextual Situational Arm-Use & Covering Variety (directionally accurate to rival 3D angle & distance)
  const resolvedMode =
    armMode !== ArmCoverMode.NONE && armCoverInt > 0.04
      ? armMode
      : shieldEnv > 0.04
        ? ArmCoverMode.SHIELD_HIP_SEAL
        : ArmCoverMode.NONE;
  const coverBlend =
    resolvedMode === ArmCoverMode.NONE
      ? 0
      : clampUi10(Math.max(armCoverInt, shieldEnv * 0.92), 0, 1);

  if (resolvedMode !== ArmCoverMode.NONE && coverBlend > 0.04) {
    const barSide =
      armCoverSideRaw !== 0
        ? armCoverSideRaw
        : player.shieldArmSide !== 0
          ? player.shieldArmSide
          : rivalLat >= 0
            ? 1
            : -1;

    if (resolvedMode === ArmCoverMode.SHOULDER_LEAN_SEAL) {
      // Side-by-side shoulder duel: inner elbow tucked compactly to ribs, athletic shoulder lean into rival
      const leanShZ = clampUi10(rivalFwd * 0.42 + 0.12, -0.22, 0.36);
      const leanShX = 0.16 + distFit * 0.10;
      const leanShY = -barSide * 0.18;
      pose.targetPelvisY -= 0.018 * coverBlend;
      pose.waistRz -= 0.04 * coverBlend;
      pose.chestRz -= 0.05 * coverBlend;
      pose.chestRx += barSide * 0.085 * coverBlend;
      pose.chestRy += -barSide * 0.10 * coverBlend;
      if (barSide > 0) {
        pose.rShX = lerpFast(pose.rShX, leanShX, coverBlend);
        pose.rShY = lerpFast(pose.rShY, leanShY, coverBlend);
        pose.rShZ = lerpFast(pose.rShZ, leanShZ, coverBlend);
        pose.rElbZ = lerpFast(pose.rElbZ, 1.38, coverBlend);
        pose.rFingerCurl = lerpFast(pose.rFingerCurl, 0.32, coverBlend);
        pose.lShX = lerpFast(pose.lShX, -0.24, coverBlend * 0.50);
        pose.lElbZ = lerpFast(pose.lElbZ, 1.06, coverBlend * 0.50);
      } else {
        pose.lShX = lerpFast(pose.lShX, -leanShX, coverBlend);
        pose.lShY = lerpFast(pose.lShY, leanShY, coverBlend);
        pose.lShZ = lerpFast(pose.lShZ, leanShZ, coverBlend);
        pose.lElbZ = lerpFast(pose.lElbZ, 1.38, coverBlend);
        pose.lFingerCurl = lerpFast(pose.lFingerCurl, 0.32, coverBlend);
        pose.rShX = lerpFast(pose.rShX, 0.24, coverBlend * 0.50);
        pose.rElbZ = lerpFast(pose.rElbZ, 1.06, coverBlend * 0.50);
      }
    } else if (resolvedMode === ArmCoverMode.DEF_ARM_CHECK) {
      // Defender close tracking arm-check feeler on attacker's near shoulder/hip (aimed accurately along relRival)
      const chkShZ = clampUi10(rivalFwd * 0.58 + (rivalFwd >= 0 ? 0.16 : -0.05), -0.46, 0.62);
      const chkShX = 0.28 + (1.0 - Math.abs(rivalFwd) * 0.42) * 0.28 * distFit;
      const chkShY = -barSide * (0.28 + (1.0 - Math.max(0, rivalFwd)) * 0.18);
      const chkElbZ = clampUi10(0.92 + (1.0 - distFit) * 0.28, 0.90, 1.24);

      pose.targetPelvisY -= 0.014 * coverBlend;
      pose.chestRz -= 0.045 * coverBlend;
      pose.chestRx += barSide * 0.05 * coverBlend;
      pose.chestRy += -barSide * 0.09 * coverBlend;
      if (barSide > 0) {
        pose.rShX = lerpFast(pose.rShX, chkShX, coverBlend);
        pose.rShY = lerpFast(pose.rShY, chkShY, coverBlend);
        pose.rShZ = lerpFast(pose.rShZ, chkShZ, coverBlend);
        pose.rElbZ = lerpFast(pose.rElbZ, chkElbZ, coverBlend);
        pose.rWristZ = lerpFast(pose.rWristZ, -0.14, coverBlend);
        pose.rFingerCurl = lerpFast(pose.rFingerCurl, 0.18, coverBlend);
      } else {
        pose.lShX = lerpFast(pose.lShX, -chkShX, coverBlend);
        pose.lShY = lerpFast(pose.lShY, chkShY, coverBlend);
        pose.lShZ = lerpFast(pose.lShZ, chkShZ, coverBlend);
        pose.lElbZ = lerpFast(pose.lElbZ, chkElbZ, coverBlend);
        pose.lWristZ = lerpFast(pose.lWristZ, -0.14, coverBlend);
        pose.lFingerCurl = lerpFast(pose.lFingerCurl, 0.18, coverBlend);
      }
    } else if (resolvedMode === ArmCoverMode.AERIAL_BOX_OUT) {
      // Mid-air duel balance & compact elbows-bent space creation biased subtly toward rival side
      const airShZ = clampUi10(0.28 + rivalFwd * 0.22, 0.06, 0.50);
      pose.chestRx += barSide * 0.055 * coverBlend;
      pose.lShX = lerpFast(pose.lShX, barSide < 0 ? -0.40 : -0.32, coverBlend * 0.80);
      pose.rShX = lerpFast(pose.rShX, barSide > 0 ? 0.40 : 0.32, coverBlend * 0.80);
      pose.lShZ = lerpFast(pose.lShZ, barSide < 0 ? airShZ : 0.36, coverBlend * 0.80);
      pose.rShZ = lerpFast(pose.rShZ, barSide > 0 ? airShZ : 0.36, coverBlend * 0.80);
      pose.lElbZ = lerpFast(pose.lElbZ, 1.16, coverBlend * 0.85);
      pose.rElbZ = lerpFast(pose.rElbZ, 1.16, coverBlend * 0.85);
    } else if (resolvedMode === ArmCoverMode.LOOSE_BALL_SCREEN) {
      // Loose-ball inside-lane screen: low CoG, angled shoulder seal, forearm directed straight at rival's side/hip
      const scrShZ = clampUi10(rivalFwd * 0.58 + (rivalFwd >= 0 ? 0.10 : -0.08), -0.50, 0.58);
      const scrShX = 0.32 + (1.0 - Math.abs(rivalFwd) * 0.35) * 0.28 * distFit;
      const scrShY = -barSide * (0.34 + (1.0 - Math.max(0, rivalFwd)) * 0.18);
      const scrElbZ = clampUi10(0.90 + (1.0 - distFit) * 0.28, 0.88, 1.24);

      pose.targetPelvisY -= 0.026 * coverBlend;
      pose.waistRz -= 0.045 * coverBlend;
      pose.chestRz -= 0.055 * coverBlend;
      pose.chestRx += barSide * 0.07 * coverBlend;
      pose.chestRy += -barSide * 0.15 * coverBlend;
      pose.headRz += 0.05 * coverBlend;
      if (barSide > 0) {
        pose.rShX = lerpFast(pose.rShX, scrShX, coverBlend);
        pose.rShY = lerpFast(pose.rShY, scrShY, coverBlend);
        pose.rShZ = lerpFast(pose.rShZ, scrShZ, coverBlend);
        pose.rElbZ = lerpFast(pose.rElbZ, scrElbZ, coverBlend);
        pose.rWristZ = lerpFast(pose.rWristZ, -0.14, coverBlend);
        pose.rFingerCurl = lerpFast(pose.rFingerCurl, 0.16, coverBlend);
        pose.lShX = lerpFast(pose.lShX, -0.22, coverBlend * 0.50);
        pose.lShZ = lerpFast(pose.lShZ, -scrShZ * 0.28, coverBlend * 0.50);
        pose.lElbZ = lerpFast(pose.lElbZ, 1.02, coverBlend * 0.50);
      } else {
        pose.lShX = lerpFast(pose.lShX, -scrShX, coverBlend);
        pose.lShY = lerpFast(pose.lShY, scrShY, coverBlend);
        pose.lShZ = lerpFast(pose.lShZ, scrShZ, coverBlend);
        pose.lElbZ = lerpFast(pose.lElbZ, scrElbZ, coverBlend);
        pose.lWristZ = lerpFast(pose.lWristZ, -0.14, coverBlend);
        pose.lFingerCurl = lerpFast(pose.lFingerCurl, 0.16, coverBlend);
        pose.rShX = lerpFast(pose.rShX, 0.22, coverBlend * 0.50);
        pose.rShZ = lerpFast(pose.rShZ, -scrShZ * 0.28, coverBlend * 0.50);
        pose.rElbZ = lerpFast(pose.rElbZ, 1.02, coverBlend * 0.50);
      }
    } else {
      // SHIELD_HIP_SEAL & FOREARM_FEND_DRIVE: directionally accurate feeler/cover arm (reaches back-out when rival is behind, side-out when beside, forward-out when ahead!)
      const hipShZ = clampUi10(rivalFwd * 0.60 + (rivalFwd >= 0 ? 0.12 : -0.06), -0.50, 0.60);
      const hipShX = 0.34 + (1.0 - Math.abs(rivalFwd) * 0.35) * 0.28 * distFit;
      const hipShY = -barSide * (0.34 + (1.0 - Math.max(0, rivalFwd)) * 0.18);
      const hipElbZ = clampUi10(
        (rivalFwd < -0.20 ? 0.78 : 0.88) + (1.0 - distFit) * 0.24,
        0.76,
        1.18
      );

      pose.targetPelvisY -= 0.028 * coverBlend;
      pose.waistRz -= 0.05 * coverBlend;
      pose.chestRz -= 0.06 * coverBlend;
      pose.chestRx += barSide * 0.075 * coverBlend;
      pose.chestRy += -barSide * 0.18 * coverBlend;
      pose.headRz += 0.055 * coverBlend;
      if (barSide > 0) {
        pose.rShX = lerpFast(pose.rShX, hipShX, coverBlend);
        pose.rShY = lerpFast(pose.rShY, hipShY, coverBlend);
        pose.rShZ = lerpFast(pose.rShZ, hipShZ, coverBlend);
        pose.rElbZ = lerpFast(pose.rElbZ, hipElbZ, coverBlend);
        pose.rWristZ = lerpFast(pose.rWristZ, -0.16, coverBlend);
        pose.rFingerCurl = lerpFast(pose.rFingerCurl, 0.14, coverBlend);
        pose.lShX = lerpFast(pose.lShX, -0.22, coverBlend * 0.50);
        pose.lShZ = lerpFast(pose.lShZ, -hipShZ * 0.25, coverBlend * 0.50);
        pose.lElbZ = lerpFast(pose.lElbZ, 1.00, coverBlend * 0.50);
      } else {
        pose.lShX = lerpFast(pose.lShX, -hipShX, coverBlend);
        pose.lShY = lerpFast(pose.lShY, hipShY, coverBlend);
        pose.lShZ = lerpFast(pose.lShZ, hipShZ, coverBlend);
        pose.lElbZ = lerpFast(pose.lElbZ, hipElbZ, coverBlend);
        pose.lWristZ = lerpFast(pose.lWristZ, -0.16, coverBlend);
        pose.lFingerCurl = lerpFast(pose.lFingerCurl, 0.14, coverBlend);
        pose.rShX = lerpFast(pose.rShX, 0.22, coverBlend * 0.50);
        pose.rShZ = lerpFast(pose.rShZ, -hipShZ * 0.25, coverBlend * 0.50);
        pose.rElbZ = lerpFast(pose.rElbZ, 1.00, coverBlend * 0.50);
      }
    }
  }

  // 3) Smooth viscoelastic chest/waist impact absorption & balanced arm counter-poise (zero robotic 1-frame snaps)
  if (jostleAmt > 0.03) {
    const smoothJostle = jostleAmt * jostleAmt * (3.0 - 2.0 * jostleAmt);
    const impFwd = Math.abs(comFwd) > 0.08 ? comFwd : -0.38;
    const impLat =
      Math.abs(comRight) > 0.08 ? comRight : (player.index & 1) === 0 ? 0.46 : -0.46;
    pose.targetPelvisY -= 0.016 * smoothJostle;
    pose.pelvisRx += impLat * 0.034 * smoothJostle;
    pose.pelvisRz += impFwd * 0.026 * smoothJostle;
    pose.waistRx += impLat * 0.045 * smoothJostle;
    pose.chestRx += impLat * 0.068 * smoothJostle;
    pose.waistRz += impFwd * 0.044 * smoothJostle;
    pose.chestRz += impFwd * 0.060 * smoothJostle;
    pose.chestRy += -impLat * 0.115 * smoothJostle;
    pose.neckRz -= impFwd * 0.050 * smoothJostle;
    pose.headRz -= impFwd * 0.060 * smoothJostle;

    const armBlend = clampUi10(smoothJostle * 0.62, 0, 0.76);
    pose.lShX = lerpFast(pose.lShX, -0.32, armBlend);
    pose.rShX = lerpFast(pose.rShX, 0.32, armBlend);
    pose.lShZ = lerpFast(pose.lShZ, 0.25, armBlend * 0.72);
    pose.rShZ = lerpFast(pose.rShZ, 0.25, armBlend * 0.72);
    pose.lElbZ = lerpFast(pose.lElbZ, 1.06, armBlend * 0.78);
    pose.rElbZ = lerpFast(pose.rElbZ, 1.06, armBlend * 0.78);
    pose.smoothRate = Math.max(pose.smoothRate, 26.5);
  }

  // 4) Heavy impact off-balance stumble & balance-skill-scaled athletic catch-step recovery
  if (stumbleEnv > 0.03) {
    const liveBal = readLiveSkillsZeroGC(player).effBalanceNorm;
    // High-balance athletes show a compact composed catch-step; low-balance athletes dip deeper while remaining realistic
    const balScale = clampUi10(1.16 - liveBal * 0.36, 0.72, 1.14);
    const effStumble = clampUi10(stumbleEnv * balScale, 0, 1.0);
    const wobble = Math.sin(player.stumbleTimer * 24.0 + player.index);
    const lurchSign =
      Math.abs(comRight) > 0.05 ? Math.sign(comRight) : (player.index & 1) === 0 ? 1 : -1;
    pose.targetPelvisY -= 0.044 * effStumble;
    pose.waistRz -= (0.11 - 0.028 * wobble) * effStumble;
    pose.chestRz -= (0.11 + 0.028 * wobble) * effStumble;
    pose.waistRx += lurchSign * 0.038 * effStumble;
    pose.chestRx += lurchSign * 0.052 * effStumble;
    pose.chestRy += wobble * 0.105 * effStumble;
    pose.headRz += 0.095 * effStumble;
    pose.leftLeg.kneeZ = Math.min(pose.leftLeg.kneeZ, -0.25 * effStumble);
    pose.rightLeg.kneeZ = Math.min(pose.rightLeg.kneeZ, -0.25 * effStumble);

    pose.lShX = lerpFast(pose.lShX, -0.40 - 0.07 * wobble, effStumble);
    pose.rShX = lerpFast(pose.rShX, 0.40 + 0.07 * wobble, effStumble);
    pose.lShZ = lerpFast(pose.lShZ, 0.44 + 0.14 * wobble, effStumble);
    pose.rShZ = lerpFast(pose.rShZ, 0.44 - 0.14 * wobble, effStumble);
    pose.lElbZ = lerpFast(pose.lElbZ, 1.02, effStumble);
    pose.rElbZ = lerpFast(pose.rElbZ, 1.02, effStumble);
    pose.lFingerCurl = lerpFast(pose.lFingerCurl, 0.18, effStumble);
    pose.rFingerCurl = lerpFast(pose.rFingerCurl, 0.18, effStumble);
    pose.smoothRate = Math.max(pose.smoothRate, 31.0);
  }
}

// MODULE: src/upgrades/ui10/dynamics/celebrationCore.ts
export function stepGoalCelebrationAndReactionsZeroGC(
  state: MatchEngineState,
  ui10Rt: Ui10VisualDynamicsRuntimeSoA,
  realRt: RealismRuntime,
  dt: number
): void {
  const cel = ui10Rt.celebration;
  if (state.phase !== MatchPhase.GOAL_CELEBRATION) {
    if (cel.scorerSlot !== -1) {
      cel.choreoKind22.fill(CelebrationChoreographyKind.NONE);
      cel.choreoElapsedSec22.fill(0);
      cel.scorerSlot = -1;
      cel.scoringTeamIdx = -1;
    }
    cel.cameraCelebrateBlend01 = Math.max(0, cel.cameraCelebrateBlend01 - 3.2 * dt);
    if (ui10Rt.goalTelemetry.displayTimerSec > 0) {
      ui10Rt.goalTelemetry.displayTimerSec = Math.max(0, ui10Rt.goalTelemetry.displayTimerSec - dt);
      if (ui10Rt.goalTelemetry.displayTimerSec <= 0) ui10Rt.goalTelemetry.active = false;
    }
    return;
  }

  const { players, ball } = state;
  const count = Math.min(22, players.length);

  if (cel.scorerSlot === -1) {
    const scoringTeam =
      ball.inGoalNet === TeamSide.AWAY
        ? TeamSide.HOME
        : ball.inGoalNet === TeamSide.HOME
          ? TeamSide.AWAY
          : ball.pos.x >= 0
            ? TeamSide.HOME
            : TeamSide.AWAY;
    cel.scoringTeamIdx = scoringTeam === TeamSide.HOME ? 0 : 1;
    captureGoalBroadcastTelemetryZeroGC(state, ui10Rt, scoringTeam);

    let scorerIdx = -1;
    for (let i = 0; i < count; i++) {
      if (ball.lastTouchPlayerId && players[i].id === ball.lastTouchPlayerId && players[i].team === scoringTeam) {
        scorerIdx = i;
        break;
      }
    }
    if (scorerIdx < 0) {
      let bestD = 999;
      const refX = Math.abs(ball.passOrigin.x) > 0.01 || Math.abs(ball.passOrigin.z) > 0.01 ? ball.passOrigin.x : ball.pos.x;
      const refZ = Math.abs(ball.passOrigin.x) > 0.01 || Math.abs(ball.passOrigin.z) > 0.01 ? ball.passOrigin.z : ball.pos.z;
      for (let i = 0; i < count; i++) {
        if (players[i].team === scoringTeam && players[i].role !== PlayerRole.GK) {
          const d = Math.hypot(players[i].pos.x - refX, players[i].pos.z - refZ);
          if (d < bestD) {
            bestD = d;
            scorerIdx = i;
          }
        }
      }
    }

    const scorer = scorerIdx >= 0 ? players[scorerIdx] : players[0];
    cel.scorerSlot = getCanonicalSlotUi10(scorer);
    cel.focalWorldXZ2[0] = scorer.pos.x;
    cel.focalWorldXZ2[1] = scorer.pos.z;

    const rPick = nextVisualRand01ZeroGC(ui10Rt);
    const scorerKind =
      rPick < 0.45
        ? CelebrationChoreographyKind.KNEE_SLIDE_ARMS_WIDE
        : rPick < 0.75
          ? CelebrationChoreographyKind.CORNER_LEAP_FIST_PUMP
          : CelebrationChoreographyKind.SIGNATURE_ARMS_CROSSED;

    for (let i = 0; i < count; i++) {
      const p = players[i];
      const slot = getCanonicalSlotUi10(p);
      cel.choreoElapsedSec22[slot] = 0;
      if (slot === cel.scorerSlot) {
        cel.choreoKind22[slot] = scorerKind;
      } else if (p.team === scoringTeam) {
        cel.choreoKind22[slot] = CelebrationChoreographyKind.TEAMMATE_CONGRATS_CLAP;
      } else {
        cel.choreoKind22[slot] =
          p.role === PlayerRole.GK || p.index % 2 === 0
            ? CelebrationChoreographyKind.DEJECTED_HANDS_ON_KNEES
            : CelebrationChoreographyKind.FRUSTRATED_SKYWARD_GAZE;
      }
    }
  }

  cel.cameraCelebrateBlend01 = Math.min(1.0, cel.cameraCelebrateBlend01 + 2.4 * dt);
  if (ui10Rt.goalTelemetry.displayTimerSec > 0) {
    ui10Rt.goalTelemetry.displayTimerSec = Math.max(0, ui10Rt.goalTelemetry.displayTimerSec - dt);
  }

  for (let i = 0; i < count; i++) {
    const p = players[i];
    const slot = getCanonicalSlotUi10(p);
    const prevT = cel.choreoElapsedSec22[slot];
    const nextT = prevT + dt;
    cel.choreoElapsedSec22[slot] = nextT;

    if (
      cel.choreoKind22[slot] === CelebrationChoreographyKind.KNEE_SLIDE_ARMS_WIDE &&
      nextT > 0.25 &&
      nextT < 1.35 &&
      Math.floor(prevT * 12) !== Math.floor(nextT * 12)
    ) {
      const fwdX = Math.cos(p.pelvisYaw);
      const fwdZ = Math.sin(p.pelvisYaw);
      const rightX = -fwdZ;
      const rightZ = fwdX;
      for (const side of [-1, 1]) {
        const kx = p.pos.x + rightX * (side * 0.14 * PLAYER_WIDTH_SCALE);
        const kz = p.pos.z + rightZ * (side * 0.14 * PLAYER_WIDTH_SCALE);
        pushTurfScuffStampZeroGC(ui10Rt, ScuffStampKind.SLIDE_TACKLE_TRENCH, kx, kz, fwdX, fwdZ, 0.55, 0.14, 0.78);
      }
      pushVfxEventZeroGC(
        realRt,
        surfaceTurfVfxKind(state.surface),
        p.pos.x,
        0.06,
        p.pos.z,
        -fwdX * 1.8,
        1.45,
        -fwdZ * 1.8,
        0.78
      );
    }
  }
}

export function applyCelebrationJointChoreoZeroGC(
  player: PlayerState,
  ui10Rt: Readonly<Ui10VisualDynamicsRuntimeSoA>,
  elapsed: number,
  pose: FullBodyPoseAccumulator
): boolean {
  const slot = getCanonicalSlotUi10(player);
  const cel = ui10Rt.celebration;
  const kind = cel.choreoKind22[slot] as CelebrationChoreographyKind;
  if (kind === CelebrationChoreographyKind.NONE) return false;

  const t = cel.choreoElapsedSec22[slot];
  const fadeIn = clampUi10(t / 0.22, 0, 1);

  switch (kind) {
    case CelebrationChoreographyKind.KNEE_SLIDE_ARMS_WIDE: {
      const slideHold = t < 1.55 ? clampUi10((t - 0.15) / 0.25, 0, 1) : Math.max(0, 1.0 - (t - 1.55) / 0.55);
      pose.targetPelvisY = lerpFast(pose.targetPelvisY, 0.44, slideHold);
      pose.waistRz = lerpFast(pose.waistRz, 0.28, slideHold);
      pose.chestRz = lerpFast(pose.chestRz, 0.36, slideHold);
      pose.headRz = lerpFast(pose.headRz, 0.32, slideHold);
      pose.lShX = lerpFast(pose.lShX, -1.24, fadeIn);
      pose.rShX = lerpFast(pose.rShX, 1.24, fadeIn);
      pose.lShZ = lerpFast(pose.lShZ, 0.42, fadeIn);
      pose.rShZ = lerpFast(pose.rShZ, 0.42, fadeIn);
      pose.lElbZ = lerpFast(pose.lElbZ, 0.22, fadeIn);
      pose.rElbZ = lerpFast(pose.rElbZ, 0.22, fadeIn);
      pose.lFingerCurl = 0.05;
      pose.rFingerCurl = 0.05;
      blendLegJointPoseInPlace(pose.leftLeg, 0.16, 0, 0.18, -1.52, 0, 0, -0.42, -0.22, slideHold);
      blendLegJointPoseInPlace(pose.rightLeg, -0.16, 0, 0.18, -1.52, 0, 0, -0.42, -0.22, slideHold);
      pose.plantFootPinnedSide = 0;
      return true;
    }
    case CelebrationChoreographyKind.CORNER_LEAP_FIST_PUMP: {
      const leapArc = t > 0.25 && t < 1.05 ? Math.sin(((t - 0.25) / 0.80) * Math.PI) : 0;
      const pump = Math.sin(elapsed * 9.5) * 0.24;
      pose.targetPelvisY += 0.38 * leapArc;
      pose.chestRy = lerpFast(pose.chestRy, 0.32, fadeIn);
      pose.rShX = lerpFast(pose.rShX, 0.34, fadeIn);
      pose.rShZ = lerpFast(pose.rShZ, 2.38 + pump, fadeIn);
      pose.rElbZ = lerpFast(pose.rElbZ, 0.48, fadeIn);
      pose.rFingerCurl = 0.92;
      pose.lShX = lerpFast(pose.lShX, -0.56, fadeIn);
      pose.lElbZ = lerpFast(pose.lElbZ, 0.84, fadeIn);
      pose.lFingerCurl = 0.88;
      if (leapArc > 0.05) {
        blendLegJointPoseInPlace(pose.leftLeg, 0.14, 0, 0.48, -1.12, 0, 0, -0.24, 0, leapArc);
        blendLegJointPoseInPlace(pose.rightLeg, -0.14, 0, -0.24, -0.82, 0, 0, -0.28, 0, leapArc);
        pose.plantFootPinnedSide = 0;
      }
      return true;
    }
    case CelebrationChoreographyKind.SIGNATURE_ARMS_CROSSED: {
      pose.waistRz = lerpFast(pose.waistRz, 0.12, fadeIn);
      pose.chestRz = lerpFast(pose.chestRz, 0.18, fadeIn);
      pose.headRz = lerpFast(pose.headRz, 0.12, fadeIn);
      pose.lShX = lerpFast(pose.lShX, 0.44, fadeIn);
      pose.rShX = lerpFast(pose.rShX, -0.44, fadeIn);
      pose.lShZ = lerpFast(pose.lShZ, 0.76, fadeIn);
      pose.rShZ = lerpFast(pose.rShZ, 0.72, fadeIn);
      pose.lElbY = 0.48 * fadeIn;
      pose.rElbY = -0.48 * fadeIn;
      pose.lElbZ = lerpFast(pose.lElbZ, 1.34, fadeIn);
      pose.rElbZ = lerpFast(pose.rElbZ, 1.34, fadeIn);
      pose.lFingerCurl = 0.25;
      pose.rFingerCurl = 0.25;
      return true;
    }
    case CelebrationChoreographyKind.TEAMMATE_CONGRATS_CLAP: {
      const clap = Math.abs(Math.sin(elapsed * 14.0 + player.index));
      pose.lShX = lerpFast(pose.lShX, 0.26 - clap * 0.22, fadeIn);
      pose.rShX = lerpFast(pose.rShX, -0.26 + clap * 0.22, fadeIn);
      pose.lShZ = lerpFast(pose.lShZ, 1.02, fadeIn);
      pose.rShZ = lerpFast(pose.rShZ, 1.02, fadeIn);
      pose.lElbZ = lerpFast(pose.lElbZ, 1.08, fadeIn);
      pose.rElbZ = lerpFast(pose.rElbZ, 1.08, fadeIn);
      pose.lFingerCurl = 0.08;
      pose.rFingerCurl = 0.08;
      return true;
    }
    case CelebrationChoreographyKind.DEJECTED_HANDS_ON_KNEES: {
      pose.targetPelvisY -= 0.085 * fadeIn;
      pose.waistRz = lerpFast(pose.waistRz, -0.34, fadeIn);
      pose.chestRz = lerpFast(pose.chestRz, -0.42, fadeIn);
      pose.headRz = lerpFast(pose.headRz, -0.36, fadeIn);
      pose.lShX = lerpFast(pose.lShX, -0.14, fadeIn);
      pose.rShX = lerpFast(pose.rShX, 0.14, fadeIn);
      pose.lShZ = lerpFast(pose.lShZ, 0.56, fadeIn);
      pose.rShZ = lerpFast(pose.rShZ, 0.56, fadeIn);
      pose.lElbZ = lerpFast(pose.lElbZ, 0.34, fadeIn);
      pose.rElbZ = lerpFast(pose.rElbZ, 0.34, fadeIn);
      blendLegJointPoseInPlace(pose.leftLeg, 0.14, 0, 0.36, -0.58, 0, 0, 0.22, 0.12, fadeIn * 0.75);
      blendLegJointPoseInPlace(pose.rightLeg, -0.14, 0, 0.36, -0.58, 0, 0, 0.22, 0.12, fadeIn * 0.75);
      return true;
    }
    case CelebrationChoreographyKind.FRUSTRATED_SKYWARD_GAZE: {
      pose.waistRz = lerpFast(pose.waistRz, 0.08, fadeIn);
      pose.chestRz = lerpFast(pose.chestRz, 0.14, fadeIn);
      pose.neckRz = lerpFast(pose.neckRz, 0.28, fadeIn);
      pose.headRz = lerpFast(pose.headRz, 0.42, fadeIn);
      pose.lShX = lerpFast(pose.lShX, -0.52, fadeIn);
      pose.rShX = lerpFast(pose.rShX, 0.52, fadeIn);
      pose.lShZ = lerpFast(pose.lShZ, 0.24, fadeIn);
      pose.rShZ = lerpFast(pose.rShZ, 0.24, fadeIn);
      pose.lElbZ = lerpFast(pose.lElbZ, 1.15, fadeIn);
      pose.rElbZ = lerpFast(pose.rElbZ, 1.15, fadeIn);
      return true;
    }
    default:
      return false;
  }
}
