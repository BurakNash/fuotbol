import { solveLegTwoBoneIKZeroGC, TwoBoneLegIKResult } from '../../game/biomechanics';
import {
  BALL_RADIUS,
  BALL_VISUAL_SCALE,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
} from '../../game/constants';
import {
  getPlayerSlot,
  KickTechnique,
  KineticPitchVfxKind,
  pushKineticPitchEventZeroGC,
  RealismRuntime,
} from '../../game/realismRuntime';
import {
  ActionType,
  MatchEngineState,
  PlayerAnimAction,
  PlayerState,
  Vec3,
} from '../../game/types';
import { computeUi10SkillVisualHooksZeroGC } from './designerActions';
import {
  clampUi10,
  encodeAnimActionOrdinal,
  getCanonicalSlotUi10,
  pushTurfScuffStampZeroGC,
  selectOptimalStrikeFootSideZeroGC,
  wrapAngleUi10,
} from './designerCore';
import {
  DynamicStrikeArchetype,
  ScuffStampKind,
  StrikeFootSide,
  Ui10VisualDynamicsRuntimeSoA,
} from './designerTypes';

// MODULE: src/upgrades/ui10/dynamics/strikeTypes.ts
export interface BilateralLegJointPose {
  hipX: number;
  hipY: number;
  hipZ: number;
  kneeZ: number;
  ankleX: number;
  ankleY: number;
  ankleZ: number;
  toeZ: number;
}

export interface FullBodyPoseAccumulator {
  targetPelvisY: number;
  pelvisRx: number;
  pelvisRy: number;
  pelvisRz: number;
  waistRx: number;
  waistRy: number;
  waistRz: number;
  chestRx: number;
  chestRy: number;
  chestRz: number;
  neckRy: number;
  neckRz: number;
  headRy: number;
  headRz: number;
  lClavX: number;
  lClavY: number;
  rClavX: number;
  rClavY: number;
  lShX: number;
  lShY: number;
  lShZ: number;
  rShX: number;
  rShY: number;
  rShZ: number;
  lElbY: number;
  lElbZ: number;
  rElbY: number;
  rElbZ: number;
  lWristX: number;
  lWristZ: number;
  rWristX: number;
  rWristZ: number;
  lFingerCurl: number;
  rFingerCurl: number;
  leftLeg: BilateralLegJointPose;
  rightLeg: BilateralLegJointPose;
  smoothRate: number;
  plantFootPinnedSide: -1 | 0 | 1;
  plantAnkleRollRad: number;
}

export function createZeroLegJointPose(): BilateralLegJointPose {
  return { hipX: 0, hipY: 0, hipZ: 0, kneeZ: 0, ankleX: 0, ankleY: 0, ankleZ: 0, toeZ: 0 };
}

export function copyLegJointPose(dst: BilateralLegJointPose, src: BilateralLegJointPose): void {
  dst.hipX = src.hipX;
  dst.hipY = src.hipY;
  dst.hipZ = src.hipZ;
  dst.kneeZ = src.kneeZ;
  dst.ankleX = src.ankleX;
  dst.ankleY = src.ankleY;
  dst.ankleZ = src.ankleZ;
  dst.toeZ = src.toeZ;
}

export function blendLegJointPoseInPlace(
  dst: BilateralLegJointPose,
  hipX: number,
  hipY: number,
  hipZ: number,
  kneeZ: number,
  ankleX: number,
  ankleY: number,
  ankleZ: number,
  toeZ: number,
  weight: number
): void {
  const w = clampUi10(weight, 0, 1);
  const inv = 1.0 - w;
  dst.hipX = dst.hipX * inv + hipX * w;
  dst.hipY = dst.hipY * inv + hipY * w;
  dst.hipZ = dst.hipZ * inv + hipZ * w;
  dst.kneeZ = dst.kneeZ * inv + kneeZ * w;
  dst.ankleX = dst.ankleX * inv + ankleX * w;
  dst.ankleY = dst.ankleY * inv + ankleY * w;
  dst.ankleZ = dst.ankleZ * inv + ankleZ * w;
  dst.toeZ = dst.toeZ * inv + toeZ * w;
}

function smoothstepC1(edge0: number, edge1: number, x: number): number {
  const t = clampUi10((x - edge0) / Math.max(1e-5, edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

function smootherstepC2(edge0: number, edge1: number, x: number): number {
  const t = clampUi10((x - edge0) / Math.max(1e-5, edge1 - edge0), 0.0, 1.0);
  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

function lerpScalar(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

// MODULE: src/upgrades/ui10/dynamics/strikeCore.ts
function classifyDynamicStrikeArchetypeZeroGC(
  player: PlayerState,
  state: MatchEngineState,
  strikeFootSign: StrikeFootSide,
  realRt?: RealismRuntime
): DynamicStrikeArchetype {
  const action = player.animAction;
  const { ball } = state;
  const rSlot = getPlayerSlot(player);
  const tech = realRt && rSlot >= 0 ? (realRt.kickTechnique22[rSlot] as KickTechnique) : KickTechnique.STANDARD_PASS;
  if (action === PlayerAnimAction.BICYCLE_KICK) {
    return DynamicStrikeArchetype.ACROBATIC_BICYCLE;
  }
  if (action === PlayerAnimAction.VOLLEY) {
    if (tech === KickTechnique.HALF_VOLLEY) {
      return DynamicStrikeArchetype.HALF_VOLLEY_PUNCH;
    }
    return DynamicStrikeArchetype.SIDE_SCISSOR_VOLLEY;
  }
  if (action === PlayerAnimAction.HEADER) {
    const horizSpd = Math.hypot(player.vel.x, player.vel.z);
    if (horizSpd > 3.1 && ball.pos.y < 1.55 * PLAYER_HEIGHT_SCALE) {
      return DynamicStrikeArchetype.DIVING_TORPEDO_HEADER;
    }
    return DynamicStrikeArchetype.NONE;
  }
  if (action === PlayerAnimAction.PASS_LOW) {
    if (tech === KickTechnique.BACKHEEL_FLICK) {
      return DynamicStrikeArchetype.BACKHEEL_FLICK;
    }
    if (tech === KickTechnique.OPEN_HIP_WRAP) {
      return DynamicStrikeArchetype.OPEN_HIP_WRAP;
    }
    if (tech === KickTechnique.FIRST_TOUCH_PASS) {
      return DynamicStrikeArchetype.FIRST_TOUCH_GROUNDED_PASS;
    }
    if (tech === KickTechnique.OUTSIDE_TRIVELA) {
      return DynamicStrikeArchetype.TRIVELA_OUTSIDE_SLICE;
    }
    if (tech === KickTechnique.FINESSE_CURL) {
      return DynamicStrikeArchetype.WHIP_FINESSE_CURL;
    }
    if (tech === KickTechnique.INSTEP_DRIVE) {
      return DynamicStrikeArchetype.DRIVEN_INSTEP_LACES;
    }
    const spinY = ball.spin.y;
    const isTrivelaPass = Math.abs(spinY) > 16.0 && Math.sign(spinY) === strikeFootSign;
    return isTrivelaPass
      ? DynamicStrikeArchetype.TRIVELA_OUTSIDE_SLICE
      : DynamicStrikeArchetype.INSIDE_CRISP_PASS;
  }
  if (action === PlayerAnimAction.PASS_LOB) {
    if (tech === KickTechnique.OPEN_HIP_WRAP) {
      return DynamicStrikeArchetype.OPEN_HIP_WRAP;
    }
    if (tech === KickTechnique.LOFTED_CHIP) {
      return DynamicStrikeArchetype.CHIP_DINK_SCOOP;
    }
    if (tech === KickTechnique.OUTSIDE_TRIVELA) {
      return DynamicStrikeArchetype.TRIVELA_OUTSIDE_SLICE;
    }
    if (tech === KickTechnique.FINESSE_CURL) {
      return DynamicStrikeArchetype.WHIP_FINESSE_CURL;
    }
    const passDist = Math.hypot(
      ball.passTarget.x - ball.passOrigin.x,
      ball.passTarget.z - ball.passOrigin.z
    );
    if (passDist > 0.5 && passDist < 16.5 && ball.vel.y > 4.2) {
      return DynamicStrikeArchetype.CHIP_DINK_SCOOP;
    }
    return DynamicStrikeArchetype.LOFTED_BACKSPIN_PING;
  }
  if (action === PlayerAnimAction.SHOOT || action === PlayerAnimAction.GK_PUNT) {
    if (action === PlayerAnimAction.GK_PUNT) {
      return DynamicStrikeArchetype.DRIVEN_INSTEP_LACES;
    }
    if (tech === KickTechnique.HALF_VOLLEY) {
      return DynamicStrikeArchetype.HALF_VOLLEY_PUNCH;
    }
    if (tech === KickTechnique.FULL_VOLLEY) {
      return DynamicStrikeArchetype.SIDE_SCISSOR_VOLLEY;
    }
    if (tech === KickTechnique.KNUCKLE_LACES) {
      return DynamicStrikeArchetype.KNUCKLE_LACES_CHECK;
    }
    if (tech === KickTechnique.OUTSIDE_TRIVELA) {
      return DynamicStrikeArchetype.TRIVELA_OUTSIDE_SLICE;
    }
    if (tech === KickTechnique.FINESSE_CURL || ball.activePassType === ActionType.FINESSE_SHOT) {
      return DynamicStrikeArchetype.WHIP_FINESSE_CURL;
    }
    if (tech === KickTechnique.LOFTED_CHIP) {
      return DynamicStrikeArchetype.CHIP_DINK_SCOOP;
    }
    const ballSpd = Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z);
    if (ball.vel.y > 5.8 && ballSpd < 17.5) {
      return DynamicStrikeArchetype.CHIP_DINK_SCOOP;
    }
    if (Math.abs(ball.spin.y) > 20.0) {
      return Math.sign(ball.spin.y) === strikeFootSign
        ? DynamicStrikeArchetype.TRIVELA_OUTSIDE_SLICE
        : DynamicStrikeArchetype.WHIP_FINESSE_CURL;
    }
    if (realRt && rSlot >= 0 && realRt.curveCinematicTimer > 0 && ball.lastTouchPlayerId === player.id) {
      return DynamicStrikeArchetype.WHIP_FINESSE_CURL;
    }
    return DynamicStrikeArchetype.DRIVEN_INSTEP_LACES;
  }
  return DynamicStrikeArchetype.NONE;
}

export function stepBilateralStrikeTriggersZeroGC(
  state: MatchEngineState,
  ui10Rt: Ui10VisualDynamicsRuntimeSoA,
  realRt: RealismRuntime,
  dt: number
): void {
  const strikes = ui10Rt.strikes;
  const { players, ball } = state;
  const count = Math.min(22, players.length);

  for (let i = 0; i < count; i++) {
    const p = players[i];
    const slot = getCanonicalSlotUi10(p);
    const curCode = encodeAnimActionOrdinal(p.animAction);
    const prevCode = strikes.prevAnimActionCode22[slot];

    const isKickOrTouchAction =
      p.animAction === PlayerAnimAction.PASS_LOW ||
      p.animAction === PlayerAnimAction.PASS_LOB ||
      p.animAction === PlayerAnimAction.SHOOT ||
      p.animAction === PlayerAnimAction.VOLLEY ||
      p.animAction === PlayerAnimAction.BICYCLE_KICK ||
      p.animAction === PlayerAnimAction.HEADER ||
      p.animAction === PlayerAnimAction.TRAP ||
      p.animAction === PlayerAnimAction.LIGHT_TACKLE ||
      p.animAction === PlayerAnimAction.GK_PUNT;

    if (isKickOrTouchAction && p.animTimer > 0 && curCode !== prevCode) {
      const footSide = selectOptimalStrikeFootSideZeroGC(p, ball.pos);
      strikes.strikeFootSign22[slot] = footSide;
      const arch = classifyDynamicStrikeArchetypeZeroGC(p, state, footSide, realRt);
      strikes.strikeArchetype22[slot] = arch;

      const hooks = computeUi10SkillVisualHooksZeroGC(p);
      const buildWidth = clampUi10(0.94 + (p.massKg - 75) * 0.006, 0.91, 1.07);
      const plantSideSign = -footSide;
      const rightAxisX = -Math.sin(p.pelvisYaw);
      const rightAxisZ = Math.cos(p.pelvisYaw);
      const fwdX = Math.cos(p.pelvisYaw);
      const fwdZ = Math.sin(p.pelvisYaw);

      const sizeScale = PLAYER_WIDTH_SCALE / 0.98;
      const plantSrc = footSide === 1 ? p.leftFootWorldPos : p.rightFootWorldPos;
      const hipAnchorX =
        p.pos.x +
        rightAxisX * (plantSideSign * 0.165 * buildWidth * PLAYER_WIDTH_SCALE) +
        fwdX * (0.14 * PLAYER_WIDTH_SCALE);
      const hipAnchorZ =
        p.pos.z +
        rightAxisZ * (plantSideSign * 0.165 * buildWidth * PLAYER_WIDTH_SCALE) +
        fwdZ * (0.14 * PLAYER_WIDTH_SCALE);

      // Ideal plant-foot anchor sits laterally beside the ball (never inside the ball!) within anatomical hip reach
      const visBallR = BALL_RADIUS * BALL_VISUAL_SCALE;
      const ballPlantIdealX =
        ball.pos.x +
        rightAxisX * (plantSideSign * (0.215 * PLAYER_WIDTH_SCALE + visBallR * 0.22)) -
        fwdX * (0.042 * PLAYER_WIDTH_SCALE);
      const ballPlantIdealZ =
        ball.pos.z +
        rightAxisZ * (plantSideSign * (0.215 * PLAYER_WIDTH_SCALE + visBallR * 0.22)) -
        fwdZ * (0.042 * PLAYER_WIDTH_SCALE);
      const dBallAnchor = Math.hypot(ballPlantIdealX - p.pos.x, ballPlantIdealZ - p.pos.z);
      const useBallBesideAnchor =
        p.animAction !== PlayerAnimAction.HEADER &&
        p.animAction !== PlayerAnimAction.LIGHT_TACKLE &&
        dBallAnchor <= 0.56 * PLAYER_WIDTH_SCALE;

      const dPlant = Math.hypot(plantSrc.x - hipAnchorX, plantSrc.z - hipAnchorZ);
      const pinCutoff = 0.44 * sizeScale;
      let rawPinX = useBallBesideAnchor
        ? hipAnchorX * 0.30 + ballPlantIdealX * 0.70
        : dPlant < pinCutoff
          ? plantSrc.x
          : hipAnchorX;
      let rawPinZ = useBallBesideAnchor
        ? hipAnchorZ * 0.30 + ballPlantIdealZ * 0.70
        : dPlant < pinCutoff
          ? plantSrc.z
          : hipAnchorZ;

      // Guarantee plant cleat maintains crisp physical clearance from the +7% match ball's visual outer radius
      const toBallFromPinX = rawPinX - ball.pos.x;
      const toBallFromPinZ = rawPinZ - ball.pos.z;
      const pinBallDist = Math.hypot(toBallFromPinX, toBallFromPinZ);
      const minPlantBallClear = visBallR + 0.072 * PLAYER_WIDTH_SCALE;
      if (pinBallDist < minPlantBallClear) {
        const pushOutX =
          pinBallDist > 1e-4 ? toBallFromPinX / pinBallDist : rightAxisX * plantSideSign;
        const pushOutZ =
          pinBallDist > 1e-4 ? toBallFromPinZ / pinBallDist : rightAxisZ * plantSideSign;
        rawPinX = ball.pos.x + pushOutX * minPlantBallClear;
        rawPinZ = ball.pos.z + pushOutZ * minPlantBallClear;
      }

      const pinX = clampUi10(rawPinX, -PITCH_HALF_L - 2.0, PITCH_HALF_L + 2.0);
      const pinZ = clampUi10(rawPinZ, -PITCH_HALF_W - 2.0, PITCH_HALF_W + 2.0);

      strikes.plantFootWorldXZ44[slot * 2] = pinX;
      strikes.plantFootWorldXZ44[slot * 2 + 1] = pinZ;

      const bankMult =
        arch === DynamicStrikeArchetype.WHIP_FINESSE_CURL
          ? 0.34
          : arch === DynamicStrikeArchetype.SIDE_SCISSOR_VOLLEY
            ? 0.38
            : arch === DynamicStrikeArchetype.DRIVEN_INSTEP_LACES
              ? 0.22
              : 0.12;
      strikes.plantAnkleRollRad22[slot] = -footSide * bankMult * hooks.hipTorqueAmpMult;
      strikes.hipCounterTorqueRad22[slot] = footSide * 0.38 * hooks.hipTorqueAmpMult;
      strikes.followThroughWhip01_22[slot] = 1.0;

      if (
        arch === DynamicStrikeArchetype.DRIVEN_INSTEP_LACES ||
        arch === DynamicStrikeArchetype.WHIP_FINESSE_CURL ||
        arch === DynamicStrikeArchetype.SIDE_SCISSOR_VOLLEY
      ) {
        pushTurfScuffStampZeroGC(
          ui10Rt,
          ScuffStampKind.CLEAT_PIVOT_GOUGE,
          pinX,
          pinZ,
          fwdX,
          fwdZ,
          0.42,
          0.18,
          0.56 * hooks.cleatGougeIntensityMult
        );
        pushKineticPitchEventZeroGC(
          realRt,
          KineticPitchVfxKind.SHOCK_RING,
          pinX,
          pinZ,
          p.pelvisYaw,
          0.68 * PLAYER_WIDTH_SCALE,
          0.26,
          arch === DynamicStrikeArchetype.WHIP_FINESSE_CURL ? 0x22d3ee : 0xfbbf24
        );
      }
    } else if (!isKickOrTouchAction || p.animTimer <= 0) {
      strikes.strikeArchetype22[slot] = DynamicStrikeArchetype.NONE;
      strikes.followThroughWhip01_22[slot] = Math.max(0, strikes.followThroughWhip01_22[slot] - 4.5 * dt);
      strikes.plantAnkleRollRad22[slot] *= Math.exp(-12.0 * dt);
      strikes.hipCounterTorqueRad22[slot] *= Math.exp(-14.0 * dt);
    }

    strikes.prevAnimActionCode22[slot] = curCode;
  }
}

export function applyBilateralPreKickCoilZeroGC(
  player: PlayerState,
  ballPos: Vec3,
  coilPower01: number,
  pose: FullBodyPoseAccumulator
): boolean {
  const coil = clampUi10(coilPower01, 0, 1);
  if (coil <= 0.025) return false;

  const s = selectOptimalStrikeFootSideZeroGC(player, ballPos);
  const hooks = computeUi10SkillVisualHooksZeroGC(player);
  const amp = coil * hooks.hipTorqueAmpMult;

  pose.targetPelvisY -= 0.052 * coil;
  pose.pelvisRx += -s * 0.14 * amp;
  pose.pelvisRy += -s * 0.22 * amp;
  pose.waistRy += -s * 0.20 * amp;
  pose.chestRy += -s * 0.28 * amp;
  pose.chestRz -= 0.09 * coil;
  pose.headRz -= 0.25 * coil;

  const leadArmOut = -0.68;
  const strikeArmOut = 0.32;
  if (s === 1) {
    pose.lClavX = lerpScalar(pose.lClavX, -0.12, coil);
    pose.lClavY = lerpScalar(pose.lClavY, -0.14, coil);
    pose.lShX = lerpScalar(pose.lShX, leadArmOut, coil);
    pose.lShY = lerpScalar(pose.lShY, -0.18, coil);
    pose.lShZ = lerpScalar(pose.lShZ, 0.62, coil);
    pose.lElbY = lerpScalar(pose.lElbY, -0.16, coil);
    pose.lElbZ = lerpScalar(pose.lElbZ, 0.48, coil);
    pose.lWristZ = lerpScalar(pose.lWristZ, -0.12, coil);
    pose.lFingerCurl = lerpScalar(pose.lFingerCurl, 0.16, coil);

    pose.rClavX = lerpScalar(pose.rClavX, 0.06, coil);
    pose.rClavY = lerpScalar(pose.rClavY, 0.10, coil);
    pose.rShX = lerpScalar(pose.rShX, strikeArmOut, coil);
    pose.rShY = lerpScalar(pose.rShY, 0.14, coil);
    pose.rShZ = lerpScalar(pose.rShZ, -0.44, coil);
    pose.rElbZ = lerpScalar(pose.rElbZ, 0.68, coil);
    pose.rFingerCurl = lerpScalar(pose.rFingerCurl, 0.22, coil);
    blendLegJointPoseInPlace(pose.rightLeg, -0.11, -0.18, -0.88, -1.24, 0, 0, -0.36, -0.22, coil);
    pose.plantFootPinnedSide = -1;
  } else {
    pose.rClavX = lerpScalar(pose.rClavX, 0.12, coil);
    pose.rClavY = lerpScalar(pose.rClavY, 0.14, coil);
    pose.rShX = lerpScalar(pose.rShX, -leadArmOut, coil);
    pose.rShY = lerpScalar(pose.rShY, 0.18, coil);
    pose.rShZ = lerpScalar(pose.rShZ, 0.62, coil);
    pose.rElbY = lerpScalar(pose.rElbY, 0.16, coil);
    pose.rElbZ = lerpScalar(pose.rElbZ, 0.48, coil);
    pose.rWristZ = lerpScalar(pose.rWristZ, -0.12, coil);
    pose.rFingerCurl = lerpScalar(pose.rFingerCurl, 0.16, coil);

    pose.lClavX = lerpScalar(pose.lClavX, -0.06, coil);
    pose.lClavY = lerpScalar(pose.lClavY, -0.10, coil);
    pose.lShX = lerpScalar(pose.lShX, -strikeArmOut, coil);
    pose.lShY = lerpScalar(pose.lShY, -0.14, coil);
    pose.lShZ = lerpScalar(pose.lShZ, -0.44, coil);
    pose.lElbZ = lerpScalar(pose.lElbZ, 0.68, coil);
    pose.lFingerCurl = lerpScalar(pose.lFingerCurl, 0.22, coil);
    blendLegJointPoseInPlace(pose.leftLeg, 0.11, 0.18, -0.88, -1.24, 0, 0, -0.36, -0.22, coil);
    pose.plantFootPinnedSide = 1;
  }
  pose.plantAnkleRollRad = -s * 0.14 * coil;
  return true;
}

export function computeBilateralStrikePoseZeroGC(
  player: PlayerState,
  ui10Rt: Readonly<Ui10VisualDynamicsRuntimeSoA>,
  progress01: number,
  moveFactor: number,
  jumpH: number,
  pose: FullBodyPoseAccumulator,
  realRt?: RealismRuntime
): boolean {
  const action = player.animAction;
  if (action === PlayerAnimAction.NONE || player.animTimer <= 0) return false;
  if (
    action === PlayerAnimAction.GK_SAVE_DIVE ||
    action === PlayerAnimAction.GK_HOLD ||
    action === PlayerAnimAction.GK_THROW ||
    action === PlayerAnimAction.SLIDE_TACKLE
  ) {
    return false;
  }

  const slot = getCanonicalSlotUi10(player);
  const s: StrikeFootSide = ui10Rt.strikes.strikeFootSign22[slot] === -1 ? -1 : 1;
  const arch = ui10Rt.strikes.strikeArchetype22[slot] as DynamicStrikeArchetype;
  const hooks = computeUi10SkillVisualHooksZeroGC(player);

  const p = clampUi10(progress01, 0, 1);
  const fadeIn = smootherstepC2(0.0, 0.038, p);
  const fadeOut = 1.0 - smootherstepC2(0.72, 1.0, p);
  const w = fadeIn * fadeOut;

  const strikeLeg = s === 1 ? pose.rightLeg : pose.leftLeg;
  const plantLeg = s === 1 ? pose.leftLeg : pose.rightLeg;

  const applyMirroredBalanceArms = (
    balanceAbductMag: number,
    balanceSwingZ: number,
    balanceElbowZ: number,
    strikeSideAbductMag: number,
    strikeSideSwingZ: number,
    strikeSideElbowZ: number,
    blendW: number
  ): void => {
    const safeBalAbd = clampUi10(balanceAbductMag, 0.18, 0.77);
    const safeStrikeAbd = clampUi10(strikeSideAbductMag, 0.14, 0.56);
    const safeBalElb = clampUi10(balanceElbowZ, 0.28, 1.42);
    const safeStrikeElb = clampUi10(strikeSideElbowZ, 0.34, 1.48);
    // 3x Natural 3D scapular, humeral, forearm & wrist counterbalance:
    // Balance arm elevates & protracts forward on windup, then pulls diagonally across-and-back with
    // natural internal humeral yaw + forearm pronation during follow-through; wrists stay organically relaxed.
    const balClavLift = clampUi10(safeBalAbd * 0.24, 0.04, 0.19);
    const balClavSwing = clampUi10(balanceSwingZ * 0.24, -0.19, 0.19);
    const balHumYaw = clampUi10(-balanceSwingZ * 0.36 + 0.11, -0.40, 0.42);
    const balForearmPron = clampUi10(0.11 + Math.max(0, -balanceSwingZ) * 0.30, 0.08, 0.38);
    const balWristZ = clampUi10(-0.12 + balanceSwingZ * 0.16, -0.24, 0.16);
    const balFingerCurl = clampUi10(0.12 + Math.abs(balanceSwingZ) * 0.14, 0.11, 0.24);

    const strClavLift = clampUi10(safeStrikeAbd * 0.20, 0.03, 0.14);
    const strClavSwing = clampUi10(strikeSideSwingZ * 0.19, -0.16, 0.16);
    const strHumYaw = clampUi10(strikeSideSwingZ * 0.28, -0.32, 0.30);
    const strForearmPron = clampUi10(0.10 + Math.max(0, -strikeSideSwingZ) * 0.20, 0.08, 0.26);
    const strWristZ = clampUi10(-0.08 + strikeSideSwingZ * 0.14, -0.20, 0.14);
    const strFingerCurl = clampUi10(0.16 + Math.abs(strikeSideSwingZ) * 0.14, 0.14, 0.28);

    if (s === 1) {
      pose.lClavX = lerpScalar(pose.lClavX, -balClavLift, blendW);
      pose.lClavY = lerpScalar(pose.lClavY, -balClavSwing, blendW);
      pose.lShX = lerpScalar(pose.lShX, -safeBalAbd, blendW);
      pose.lShY = lerpScalar(pose.lShY, balHumYaw, blendW);
      pose.lShZ = lerpScalar(pose.lShZ, balanceSwingZ, blendW);
      pose.lElbY = lerpScalar(pose.lElbY, -balForearmPron, blendW);
      pose.lElbZ = lerpScalar(pose.lElbZ, safeBalElb, blendW);
      pose.lWristX = lerpScalar(pose.lWristX, 0.06, blendW);
      pose.lWristZ = lerpScalar(pose.lWristZ, balWristZ, blendW);
      pose.lFingerCurl = lerpScalar(pose.lFingerCurl, balFingerCurl, blendW);

      pose.rClavX = lerpScalar(pose.rClavX, strClavLift, blendW);
      pose.rClavY = lerpScalar(pose.rClavY, strClavSwing, blendW);
      pose.rShX = lerpScalar(pose.rShX, safeStrikeAbd, blendW);
      pose.rShY = lerpScalar(pose.rShY, strHumYaw, blendW);
      pose.rShZ = lerpScalar(pose.rShZ, strikeSideSwingZ, blendW);
      pose.rElbY = lerpScalar(pose.rElbY, strForearmPron, blendW);
      pose.rElbZ = lerpScalar(pose.rElbZ, safeStrikeElb, blendW);
      pose.rWristX = lerpScalar(pose.rWristX, -0.05, blendW);
      pose.rWristZ = lerpScalar(pose.rWristZ, strWristZ, blendW);
      pose.rFingerCurl = lerpScalar(pose.rFingerCurl, strFingerCurl, blendW);
    } else {
      pose.rClavX = lerpScalar(pose.rClavX, balClavLift, blendW);
      pose.rClavY = lerpScalar(pose.rClavY, balClavSwing, blendW);
      pose.rShX = lerpScalar(pose.rShX, safeBalAbd, blendW);
      pose.rShY = lerpScalar(pose.rShY, -balHumYaw, blendW);
      pose.rShZ = lerpScalar(pose.rShZ, balanceSwingZ, blendW);
      pose.rElbY = lerpScalar(pose.rElbY, balForearmPron, blendW);
      pose.rElbZ = lerpScalar(pose.rElbZ, safeBalElb, blendW);
      pose.rWristX = lerpScalar(pose.rWristX, -0.06, blendW);
      pose.rWristZ = lerpScalar(pose.rWristZ, balWristZ, blendW);
      pose.rFingerCurl = lerpScalar(pose.rFingerCurl, balFingerCurl, blendW);

      pose.lClavX = lerpScalar(pose.lClavX, -strClavLift, blendW);
      pose.lClavY = lerpScalar(pose.lClavY, -strClavSwing, blendW);
      pose.lShX = lerpScalar(pose.lShX, -safeStrikeAbd, blendW);
      pose.lShY = lerpScalar(pose.lShY, -strHumYaw, blendW);
      pose.lShZ = lerpScalar(pose.lShZ, strikeSideSwingZ, blendW);
      pose.lElbY = lerpScalar(pose.lElbY, -strForearmPron, blendW);
      pose.lElbZ = lerpScalar(pose.lElbZ, safeStrikeElb, blendW);
      pose.lWristX = lerpScalar(pose.lWristX, 0.05, blendW);
      pose.lWristZ = lerpScalar(pose.lWristZ, strWristZ, blendW);
      pose.lFingerCurl = lerpScalar(pose.lFingerCurl, strFingerCurl, blendW);
    }
  };

  if (action === PlayerAnimAction.HEADER) {
    if (arch !== DynamicStrikeArchetype.DIVING_TORPEDO_HEADER) {
      return false;
    }
    pose.smoothRate = 25.0;
    const diveIn = smootherstepC2(0.0, 0.36, p);
    const neckSnap = smootherstepC2(0.24, 0.56, p);
    const chestSkid = smootherstepC2(0.62, 1.0, p);
    const relAim = wrapAngleUi10(player.headerAimAngle - player.pelvisYaw);
    const twist = clampUi10(-relAim, -0.56, 0.56);

    pose.targetPelvisY = lerpScalar(pose.targetPelvisY, lerpScalar(0.64 + jumpH * 0.65, 0.34, chestSkid), diveIn);
    pose.pelvisRz = lerpScalar(pose.pelvisRz, lerpScalar(-1.08, -0.42, chestSkid), w);
    pose.waistRz = lerpScalar(pose.waistRz, lerpScalar(0.32, -0.26, neckSnap), w);
    pose.chestRz = lerpScalar(pose.chestRz, lerpScalar(0.38, -0.34, neckSnap), w);
    pose.chestRy = lerpScalar(pose.chestRy, twist * 0.52 * neckSnap, w);
    pose.neckRz = lerpScalar(pose.neckRz, lerpScalar(0.34, -0.44, neckSnap), w);
    pose.headRz = lerpScalar(pose.headRz, lerpScalar(0.38, -0.52, neckSnap), w);
    pose.headRy = lerpScalar(pose.headRy, twist * 0.72 * neckSnap, w);

    pose.lShX = lerpScalar(pose.lShX, lerpScalar(-0.92, -0.58, chestSkid), w);
    pose.rShX = lerpScalar(pose.rShX, lerpScalar(0.92, 0.58, chestSkid), w);
    pose.lShZ = lerpScalar(pose.lShZ, lerpScalar(-0.54, 1.18, chestSkid), w);
    pose.rShZ = lerpScalar(pose.rShZ, lerpScalar(-0.54, 1.18, chestSkid), w);
    pose.lElbZ = lerpScalar(pose.lElbZ, lerpScalar(0.34, 0.68, chestSkid), w);
    pose.rElbZ = lerpScalar(pose.rElbZ, lerpScalar(0.34, 0.68, chestSkid), w);

    blendLegJointPoseInPlace(pose.leftLeg, 0.12, 0, -0.52 * (1.0 - chestSkid * 0.6), -0.46, 0, 0, -0.32, -0.22, w);
    blendLegJointPoseInPlace(pose.rightLeg, -0.12, 0, -0.58 * (1.0 - chestSkid * 0.6), -0.52, 0, 0, -0.32, -0.22, w);
    pose.plantFootPinnedSide = 0;
    return true;
  }

  if (action === PlayerAnimAction.BICYCLE_KICK || arch === DynamicStrikeArchetype.ACROBATIC_BICYCLE) {
    pose.smoothRate = 26.0;
    if (p < 0.34) {
      const launch = smootherstepC2(0.0, 0.34, p);
      pose.targetPelvisY = lerpScalar(pose.targetPelvisY, 0.78 + jumpH, launch);
      pose.pelvisRx = lerpScalar(pose.pelvisRx, -s * 0.20 * launch, launch);
      pose.pelvisRz = lerpScalar(pose.pelvisRz, 1.12 * launch, launch);
      pose.waistRz = lerpScalar(pose.waistRz, 0.34 * launch, launch);
      pose.chestRz = lerpScalar(pose.chestRz, 0.38 * launch, launch);
      pose.headRz = lerpScalar(pose.headRz, -0.22 * launch, launch);
      blendLegJointPoseInPlace(plantLeg, s * 0.12, 0, 1.18 * launch, -0.92 * launch, 0, 0, -0.22, 0, launch);
      blendLegJointPoseInPlace(strikeLeg, -s * 0.14, 0, -0.48 * launch, -1.44 * launch, 0, 0, -0.28, -0.16, launch);
      applyMirroredBalanceArms(0.86, 0.34, 0.42, 0.86, 0.34, 0.42, launch);
    } else if (p < 0.72) {
      const whip = smootherstepC2(0.34, 0.62, p);
      pose.targetPelvisY = 0.68 + jumpH * 0.92;
      pose.pelvisRx = -s * 0.26;
      pose.pelvisRy = s * lerpScalar(-0.18, 0.30, whip);
      pose.pelvisRz = lerpScalar(1.12, 1.40, whip);
      pose.waistRz = lerpScalar(0.34, 0.12, whip);
      pose.chestRz = lerpScalar(0.38, -0.08, whip);
      pose.headRz = -0.32;
      blendLegJointPoseInPlace(plantLeg, s * 0.12, 0, lerpScalar(1.18, -0.34, whip), lerpScalar(-0.92, -0.48, whip), 0, 0, -0.2, 0, 1.0);
      blendLegJointPoseInPlace(strikeLeg, -s * 0.12, s * 0.18, lerpScalar(-0.48, 2.28, whip), lerpScalar(-1.44, -0.08, whip), 0, 0, -0.46, -0.24, 1.0);
      applyMirroredBalanceArms(0.94, -0.28, 0.42, 0.94, -0.28, 0.42, 1.0);
    } else {
      const rec = smootherstepC2(0.72, 1.0, p);
      pose.targetPelvisY = lerpScalar(0.36, 0.96, rec);
      pose.pelvisRx = -s * 0.26 * (1.0 - rec);
      pose.pelvisRz = lerpScalar(1.40, -0.14, rec);
      pose.waistRz = lerpScalar(0.12, -0.18 * (1.0 - rec * 0.5), rec);
      pose.chestRz = -0.22 * Math.sin(rec * Math.PI);
      blendLegJointPoseInPlace(plantLeg, s * 0.10, 0, 0.35 * (1.0 - rec), -0.62 * (1.0 - rec), 0, 0, 0.18, 0.12, 1.0 - rec);
      blendLegJointPoseInPlace(strikeLeg, -s * 0.10, 0, lerpScalar(1.4, 0.2, rec), lerpScalar(-0.4, -0.5, rec), 0, 0, 0.12, 0.12, 1.0 - rec);
    }
    pose.plantFootPinnedSide = 0;
    return true;
  }

  if (action === PlayerAnimAction.VOLLEY || arch === DynamicStrikeArchetype.SIDE_SCISSOR_VOLLEY) {
    pose.smoothRate = 27.0;
    const arc = Math.sin(p * Math.PI);
    const whip = smootherstepC2(0.0, 0.34, p);
    const follow = smootherstepC2(0.30, 0.72, p);
    const relax = smootherstepC2(0.70, 1.0, p);

    pose.targetPelvisY -= 0.064 * arc;
    pose.pelvisRx = lerpScalar(pose.pelvisRx, -s * (0.28 + 0.06 * follow) * arc, w);
    pose.pelvisRy = lerpScalar(pose.pelvisRy, s * lerpScalar(0.14, 0.54 * (1.0 - relax * 0.25), whip), w);
    pose.pelvisRz = lerpScalar(pose.pelvisRz, 0.18 * arc, w);
    pose.waistRx = lerpScalar(pose.waistRx, -s * 0.12 * arc, w);
    pose.waistRy = lerpScalar(pose.waistRy, s * lerpScalar(0.12, 0.42, whip), w);
    pose.chestRy = lerpScalar(pose.chestRy, s * lerpScalar(0.16, 0.54, whip), w);
    pose.chestRz = lerpScalar(pose.chestRz, lerpScalar(0.10, -0.14, whip), w);
    pose.headRz = lerpScalar(pose.headRz, lerpScalar(-0.22, 0.02, follow), w);

    blendLegJointPoseInPlace(
      strikeLeg,
      -s * lerpScalar(0.24, -0.34 * (0.65 + 0.35 * follow), whip),
      s * lerpScalar(0.10, 0.38, whip),
      lerpScalar(0.56, (1.42 + 0.14 * follow) * (1.0 - relax * 0.30), whip),
      lerpScalar(-0.36, -0.06 - relax * 0.32, smootherstepC2(0.02, 0.32, p)),
      0,
      0,
      -0.46,
      -0.24,
      w
    );
    blendLegJointPoseInPlace(
      plantLeg,
      s * 0.17,
      0,
      lerpScalar(0.32, -0.16, whip),
      lerpScalar(-0.56, -0.30, whip),
      0,
      0,
      0.18,
      0.14,
      w * (1.0 - moveFactor * 0.32)
    );
    applyMirroredBalanceArms(1.06, lerpScalar(0.58, -0.34, whip), 0.36, 0.84, lerpScalar(0.18, -0.44, whip), 0.42, w);
    pose.plantFootPinnedSide = player.pos.y <= 0.08 ? (-s as -1 | 1) : 0;
    pose.plantAnkleRollRad = -s * 0.30 * arc;
    return true;
  }

  if (action === PlayerAnimAction.TRAP) {
    pose.smoothRate = 20.0;
    const cushion = Math.sin(p * Math.PI);
    // Two-phase compliant retraction: smooth initial meet (0..0.38) followed by elastic rearward withdrawal (0.38..1.0)
    const meetPhase = p < 0.38 ? Math.sin((p / 0.38) * (Math.PI * 0.5)) : Math.cos(((p - 0.38) / 0.62) * (Math.PI * 0.5));
    const retractPhase = p < 0.30 ? 0 : Math.sin(clampUi10((p - 0.30) / 0.70, 0, 1) * Math.PI);
    const absorb = p < 0.45 ? Math.sin((p / 0.45) * (Math.PI * 0.5)) : 1.0 - (p - 0.45) / 0.55;
    const dipScale = 1.0 - moveFactor * 0.24;
    const plantW = cushion * (1.0 - moveFactor * 0.30);

    if (player.trapStyle === 'chest') {
      // Two-phase compliant sternum withdrawal: arch open to meet ball, then draw sternum back & soften knees to kill energy
      pose.targetPelvisY -= (0.048 * meetPhase + 0.032 * retractPhase) * dipScale;
      pose.pelvisRz = lerpScalar(pose.pelvisRz, 0.10 * meetPhase - 0.04 * retractPhase, cushion);
      pose.waistRz = lerpScalar(pose.waistRz, 0.26 * meetPhase - 0.06 * retractPhase, cushion);
      pose.chestRz = lerpScalar(pose.chestRz, 0.36 * meetPhase + 0.12 * retractPhase, cushion);
      pose.neckRz = lerpScalar(pose.neckRz, -0.16 * meetPhase - 0.06 * retractPhase, cushion);
      pose.headRz = lerpScalar(pose.headRz, -0.24 * meetPhase - 0.08 * retractPhase, cushion);
      applyMirroredBalanceArms(
        0.96,
        -0.26 - 0.10 * retractPhase,
        0.44,
        0.96,
        -0.26 - 0.10 * retractPhase,
        0.44,
        cushion * 0.94
      );
      if (moveFactor < 0.48) {
        blendLegJointPoseInPlace(pose.leftLeg, -0.10, 0, 0.26 + 0.08 * retractPhase, -0.52 - 0.12 * retractPhase, 0, 0, 0.20, 0.12, plantW);
        blendLegJointPoseInPlace(pose.rightLeg, 0.10, 0, 0.20 + 0.08 * retractPhase, -0.46 - 0.12 * retractPhase, 0, 0, 0.18, 0.12, plantW);
      }
      pose.plantFootPinnedSide = moveFactor < 0.36 ? (-s as -1 | 1) : 0;
      return true;
    }

    pose.targetPelvisY -= 0.044 * cushion * dipScale;
    pose.waistRz = lerpScalar(pose.waistRz, -0.08, cushion);
    pose.chestRz = lerpScalar(pose.chestRz, -0.10, cushion);
    pose.headRz = lerpScalar(pose.headRz, -0.25, cushion);

    const rTrapSlot = getPlayerSlot(player);
    const rawTrapRaiseH =
      realRt && rTrapSlot >= 0 && realRt.raisedFootTimer22[rTrapSlot] > 0
        ? realRt.raisedFootHeight22[rTrapSlot]
        : 0;
    const trapRaiseLocalH = rawTrapRaiseH > 0 ? clampUi10(rawTrapRaiseH / PLAYER_HEIGHT_SCALE, 0, 0.76) : 0;
    const trapSide =
      realRt && rTrapSlot >= 0 && realRt.raisedFootTimer22[rTrapSlot] > 0 && realRt.raisedFootSide22[rTrapSlot] !== 0
        ? (realRt.raisedFootSide22[rTrapSlot] < 0 ? -1 : 1)
        : s;
    const activeTrapLeg = trapSide < 0 ? pose.leftLeg : pose.rightLeg;
    const activeStandLeg = trapSide < 0 ? pose.rightLeg : pose.leftLeg;
    if (player.trapStyle === 'thigh') {
      // Two-phase compliant thigh flexion-drop: lift femur near horizontal to meet ball, then drop thigh smoothly downward with ball
      blendLegJointPoseInPlace(
        strikeLeg,
        -s * 0.08,
        -s * 0.16,
        1.22 * meetPhase + 0.62 * retractPhase - 0.14 * absorb,
        -1.36 + 0.18 * retractPhase,
        0,
        0,
        -0.18 + 0.10 * retractPhase,
        0,
        cushion * (1.0 - moveFactor * 0.14)
      );
    } else if (trapRaiseLocalH > 0.20) {
      // Two-phase raised-leg aerial cradle up to 0.76*H: lift instep/inside boot to meet descending ball, then withdraw smoothly toward turf
      const raiseNorm = clampUi10((trapRaiseLocalH - 0.19) / 0.56, 0, 1);
      const liftHipZ = (0.50 + raiseNorm * 0.76) * (0.45 + 0.55 * meetPhase) - 0.28 * retractPhase;
      const liftKneeZ = -0.90 + raiseNorm * 0.34 - 0.16 * retractPhase;
      pose.pelvisRx = lerpScalar(pose.pelvisRx, -trapSide * (0.11 + raiseNorm * 0.12), cushion);
      pose.waistRx = lerpScalar(pose.waistRx, -trapSide * (0.06 + raiseNorm * 0.07), cushion);
      blendLegJointPoseInPlace(
        activeTrapLeg,
        -trapSide * (0.14 + raiseNorm * 0.14),
        -trapSide * (0.44 + raiseNorm * 0.14),
        liftHipZ,
        liftKneeZ,
        trapSide * 0.12,
        trapSide * 0.34,
        0.24 - 0.30 * retractPhase,
        0.12 - 0.08 * absorb,
        cushion * (1.0 - moveFactor * 0.12)
      );
    } else {
      blendLegJointPoseInPlace(
        strikeLeg,
        -s * 0.16,
        -s * 0.56,
        0.60 - 0.30 * absorb,
        -0.78,
        0,
        s * 0.40,
        0.24 - 0.12 * absorb,
        0.10,
        cushion * (1.0 - moveFactor * 0.14)
      );
    }
    blendLegJointPoseInPlace(activeStandLeg, trapSide * 0.10, 0, 0.26, -0.44, 0, 0, 0.16, 0.10, plantW);
    const trapBalAbd = player.trapStyle === 'thigh' ? 0.66 : trapRaiseLocalH > 0.20 ? 0.74 : 0.56;
    const trapStrAbd = player.trapStyle === 'thigh' ? 0.50 : trapRaiseLocalH > 0.20 ? 0.54 : 0.44;
    applyMirroredBalanceArms(
      trapBalAbd,
      lerpScalar(0.24, -0.06, absorb),
      lerpScalar(0.56, 0.72, absorb),
      trapStrAbd,
      lerpScalar(0.14, -0.14, absorb),
      lerpScalar(0.62, 0.76, absorb),
      cushion * 0.86
    );
    pose.plantFootPinnedSide = moveFactor < 0.36 ? (-trapSide as -1 | 1) : 0;
    return true;
  }

  if (action === PlayerAnimAction.LIGHT_TACKLE) {
    // Realistic Extended-Leg Reach & Athletic Step-Up to intercept or redirect passing balls (balanced, non-exaggerated)
    pose.smoothRate = 32.0;
    const stepOut = smootherstepC2(0.0, 0.24, p);
    const holdCut = 1.0 - smootherstepC2(0.58, 1.0, p);
    const lunge = stepOut * holdCut;
    const recover = smootherstepC2(0.60, 1.0, p);
    const airBound01 = clampUi10(jumpH * 2.4, 0, 1);

    pose.targetPelvisY -= (0.068 - airBound01 * 0.02) * lunge;
    pose.pelvisRx = lerpScalar(pose.pelvisRx, -s * (0.11 + airBound01 * 0.04) * lunge, lunge);
    pose.pelvisRy = lerpScalar(pose.pelvisRy, s * (0.22 + airBound01 * 0.04) * lunge, lunge);
    pose.waistRy = lerpScalar(pose.waistRy, s * 0.14 * lunge, lunge);
    pose.waistRz = lerpScalar(pose.waistRz, -0.15 - airBound01 * 0.03, lunge);
    pose.chestRy = lerpScalar(pose.chestRy, -s * 0.14 * lunge, lunge);
    pose.chestRz = lerpScalar(pose.chestRz, -0.20 - airBound01 * 0.03, lunge);
    pose.headRz = lerpScalar(pose.headRz, -0.13 * (1.0 - recover * 0.5), lunge);

    // Extended lead leg steps forward & open with inside boot aligned cleanly to passing lane
    blendLegJointPoseInPlace(
      strikeLeg,
      -s * (0.12 + airBound01 * 0.08),
      -s * 0.34,
      lerpScalar(0.84 + airBound01 * 0.10, 0.34, recover),
      lerpScalar(-0.18, -0.46, recover),
      s * 0.06,
      s * 0.36,
      0.22,
      0.14,
      lunge
    );
    blendLegJointPoseInPlace(
      plantLeg,
      s * (0.11 + airBound01 * 0.04),
      0,
      lerpScalar(-0.40 - airBound01 * 0.10, -0.14, recover),
      lerpScalar(-0.52, -0.36, recover),
      0,
      0,
      -0.14,
      0.26,
      lunge
    );
    applyMirroredBalanceArms(0.54 + airBound01 * 0.06, 0.38, 0.44, 0.44 + airBound01 * 0.06, -0.22, 0.48, lunge);
    pose.plantFootPinnedSide = airBound01 < 0.16 && p < 0.60 ? (-s as -1 | 1) : 0;
    return true;
  }

  pose.smoothRate = 32.5 * hooks.strikeWhipSpeedMult;
  const speed = Math.hypot(player.vel.x, player.vel.z);
  const runUpExt = clampUi10(speed / 7.5, 0, 1);
  const rSlot = getPlayerSlot(player);
  const isHammer = Boolean(realRt && rSlot >= 0 && realRt.hammerSwingTimer[rSlot] > 0 && action === PlayerAnimAction.SHOOT);
  // 3-Phase Strike Timing:
  // Phase 1 (p = 0.00..0.14): Loaded backswing coil whipping explosively down into flush ball contact
  // Phase 2 (p = 0.14..0.52): Boot-through-ball drive & distal shin extension
  // Phase 3 (p = 0.52..1.00): Reality-matched follow-through arc & balanced recovery
  const postImpactT = Math.max(0, p - 0.12);
  const impactShock = p >= 0.12 ? Math.exp(-postImpactT * 26.0) * Math.sin(postImpactT * 92.0) : 0;
  const eval3PhaseHipSwing = (
    backswingHipZ: number,
    contactHipZ: number,
    followPeakHipZ: number,
    recoverKeep = 0.32
  ): number => {
    if (p < 0.14) {
      return lerpScalar(backswingHipZ, contactHipZ, smootherstepC2(0.0, 0.14, p));
    }
    if (p < 0.52) {
      return lerpScalar(contactHipZ, followPeakHipZ, smootherstepC2(0.14, 0.52, p));
    }
    return lerpScalar(followPeakHipZ, followPeakHipZ * recoverKeep, smootherstepC2(0.52, 1.0, p));
  };
  const eval3PhaseKneeWhip = (
    cockedKneeZ: number,
    impactKneeZ: number,
    followKneeZ: number
  ): number => {
    if (p < 0.15) {
      return lerpScalar(cockedKneeZ, impactKneeZ, smootherstepC2(0.0, 0.15, p));
    }
    return lerpScalar(impactKneeZ, followKneeZ, smootherstepC2(0.15, 0.86, p));
  };

  if (arch === DynamicStrikeArchetype.BACKHEEL_FLICK) {
    const arc = Math.sin(p * Math.PI);
    const whip = smootherstepC2(0.0, 0.28, p);
    const rec = smootherstepC2(0.58, 1.0, p);

    pose.targetPelvisY -= 0.044 * arc;
    pose.pelvisRx = lerpScalar(pose.pelvisRx, -s * 0.14 * arc, w);
    pose.pelvisRy = lerpScalar(pose.pelvisRy, s * 0.10 * arc, w);
    pose.waistRz = lerpScalar(pose.waistRz, -0.18 * arc, w);
    pose.chestRz = lerpScalar(pose.chestRz, -0.22 * arc, w);
    pose.headRz = lerpScalar(pose.headRz, -0.18 * arc, w);

    const heelHipZ = lerpScalar(0.34, -0.96 * (1.0 - rec * 0.35), whip);
    const heelKneeZ = lerpScalar(-0.26, -1.44 * (1.0 - rec * 0.40), whip);
    blendLegJointPoseInPlace(strikeLeg, -s * 0.08, -s * 0.16, heelHipZ, heelKneeZ, 0, 0, -0.16, -0.08, w);
    blendLegJointPoseInPlace(plantLeg, s * 0.12, 0, 0.36 * (1.0 - rec * 0.4), -0.56 * (1.0 - rec * 0.35), 0, 0, 0.20, 0.14, w * (1.0 - moveFactor * 0.42));
    applyMirroredBalanceArms(0.76, lerpScalar(0.28, 0.56, whip), 0.38, 0.54, -0.26, 0.44, w);
    pose.plantFootPinnedSide = p < 0.72 && moveFactor < 0.55 ? (-s as -1 | 1) : 0;
    pose.plantAnkleRollRad = -s * 0.10 * arc;
    return true;
  }

  if (arch === DynamicStrikeArchetype.OPEN_HIP_WRAP) {
    const arc = Math.sin(p * Math.PI);
    const whip = smootherstepC2(0.0, 0.38, p);
    const rec = smootherstepC2(0.68, 1.0, p);

    pose.targetPelvisY -= 0.050 * arc;
    pose.pelvisRx = lerpScalar(pose.pelvisRx, -s * 0.16 * arc, w);
    pose.pelvisRy = lerpScalar(pose.pelvisRy, s * lerpScalar(-0.14, 0.36, whip) * (1.0 - rec * 0.3), w);
    pose.waistRy = lerpScalar(pose.waistRy, s * lerpScalar(-0.10, 0.26, whip), w);
    pose.chestRy = lerpScalar(pose.chestRy, s * lerpScalar(-0.14, 0.32, whip), w);
    pose.chestRz = lerpScalar(pose.chestRz, -0.14 * arc, w);
    pose.headRz = lerpScalar(pose.headRz, -0.18 * (1.0 - rec * 0.4), w);

    const hipSwing = eval3PhaseHipSwing(-0.46, 0.30, 0.96, 0.30);
    const kneeSwing = eval3PhaseKneeWhip(-0.98, -0.24, -0.44);
    blendLegJointPoseInPlace(
      strikeLeg,
      -s * 0.40 * (1.0 - rec * 0.3),
      -s * 0.78,
      hipSwing,
      kneeSwing,
      s * 0.10,
      s * 0.46,
      0.22,
      0.10,
      w
    );
    blendLegJointPoseInPlace(
      plantLeg,
      s * 0.18,
      0,
      lerpScalar(0.36, 0.12, whip),
      -0.54,
      0,
      0,
      0.18,
      0.14,
      w * (1.0 - moveFactor * 0.48)
    );
    applyMirroredBalanceArms(0.56, lerpScalar(0.46, -0.22, whip), 0.58, 0.44, lerpScalar(-0.32, -0.20, whip), 0.64, w);
    pose.plantFootPinnedSide = moveFactor < 0.45 && p < 0.74 ? (-s as -1 | 1) : 0;
    pose.plantAnkleRollRad = -s * 0.12 * arc;
    return true;
  }

  if (arch === DynamicStrikeArchetype.WHIP_FINESSE_CURL) {
    const pelvisLead = smootherstepC2(0.0, 0.34, p);
    const whip = smootherstepC2(0.0, 0.40, p);
    const wrap = smootherstepC2(0.24, 0.74, p);
    const recover = smootherstepC2(0.72, 1.0, p);
    const arc = Math.sin(p * Math.PI);

    pose.targetPelvisY -= 0.072 * arc;
    pose.pelvisRx = lerpScalar(pose.pelvisRx, -s * (0.25 + 0.07 * wrap) * arc, w);
    pose.pelvisRy = lerpScalar(pose.pelvisRy, s * lerpScalar(-0.22, 0.68 * (1.0 - recover * 0.24), pelvisLead), w);
    pose.waistRx = lerpScalar(pose.waistRx, -s * 0.13 * arc, w);
    pose.waistRy = lerpScalar(pose.waistRy, s * lerpScalar(-0.16, 0.56, pelvisLead), w);
    pose.waistRz = lerpScalar(pose.waistRz, 0.20 * whip, w);
    pose.chestRx = lerpScalar(pose.chestRx, -s * 0.14 * arc, w);
    pose.chestRy = lerpScalar(pose.chestRy, s * lerpScalar(-0.24, 0.70, whip), w);
    pose.chestRz = lerpScalar(pose.chestRz, lerpScalar(-0.12, 0.27, whip) - impactShock * 0.035, w);
    pose.headRz = lerpScalar(pose.headRz, lerpScalar(-0.22, 0.06, wrap), w);

    const hipAbductWrap = -s * lerpScalar(0.18, -0.48 * wrap, whip);
    const hipOpenRot = s * lerpScalar(-0.58, -0.26, wrap);
    const hipSwing = eval3PhaseHipSwing(-0.82, 0.38, 1.48 + 0.12 * wrap, 0.28) - impactShock * 0.045;
    const kneeSnap = eval3PhaseKneeWhip(-1.26, -0.08, -0.44) + impactShock * 0.055;

    blendLegJointPoseInPlace(strikeLeg, hipAbductWrap, hipOpenRot, hipSwing, kneeSnap, s * 0.08, s * 0.44, 0.20, 0.10, w);
    blendLegJointPoseInPlace(plantLeg, s * 0.20, 0, lerpScalar(0.38, -0.06, wrap), -0.56, s * 0.16 * arc, 0, 0.22, 0.18, w * (1.0 - moveFactor * 0.42));
    applyMirroredBalanceArms(
      lerpScalar(0.84, 0.58, wrap),
      lerpScalar(0.78, -0.58, whip),
      lerpScalar(0.34, 0.84, wrap),
      lerpScalar(0.46, 0.54, wrap),
      lerpScalar(-0.38, -0.62, wrap),
      lerpScalar(0.56, 0.80, wrap),
      w
    );
    pose.plantFootPinnedSide = p < 0.78 ? (-s as -1 | 1) : 0;
    pose.plantAnkleRollRad = -s * 0.20 * arc;
    return true;
  }

  if (arch === DynamicStrikeArchetype.TRIVELA_OUTSIDE_SLICE) {
    const pelvisLead = smootherstepC2(0.0, 0.34, p);
    const whip = smootherstepC2(0.0, 0.38, p);
    const sweep = smootherstepC2(0.24, 0.74, p);
    const arc = Math.sin(p * Math.PI);

    pose.targetPelvisY -= 0.054 * arc;
    pose.pelvisRx = lerpScalar(pose.pelvisRx, -s * 0.16 * arc, w);
    pose.pelvisRy = lerpScalar(pose.pelvisRy, s * lerpScalar(-0.14, 0.44, pelvisLead), w);
    pose.waistRy = lerpScalar(pose.waistRy, s * lerpScalar(-0.12, 0.36, pelvisLead), w);
    pose.chestRy = lerpScalar(pose.chestRy, s * lerpScalar(-0.16, 0.46, whip), w);
    pose.chestRz = lerpScalar(pose.chestRz, lerpScalar(-0.10, 0.14, whip), w);
    pose.headRz = lerpScalar(pose.headRz, -0.22 * (1.0 - sweep * 0.65), w);

    const acrossBodyHipX = -s * lerpScalar(0.10, 0.34 + 0.08 * sweep, whip);
    const internalRotHipY = s * lerpScalar(0.32, 0.50, whip);
    const hipSwing = eval3PhaseHipSwing(-0.68, 0.34, 1.22, 0.30) - impactShock * 0.035;
    const kneeSnap = eval3PhaseKneeWhip(-1.14, -0.10, -0.40) + impactShock * 0.045;

    blendLegJointPoseInPlace(strikeLeg, acrossBodyHipX, internalRotHipY, hipSwing, kneeSnap, -s * 0.14, -s * 0.38, -0.22, -0.12, w);
    blendLegJointPoseInPlace(plantLeg, s * 0.15, 0, 0.36, -0.52, 0, 0, 0.20, 0.15, w * (1.0 - moveFactor * 0.45));
    applyMirroredBalanceArms(
      lerpScalar(0.70, 0.50, sweep),
      lerpScalar(0.58, -0.42, whip),
      lerpScalar(0.38, 0.76, sweep),
      0.42,
      lerpScalar(-0.30, -0.48, sweep),
      0.66,
      w
    );
    pose.plantFootPinnedSide = p < 0.78 ? (-s as -1 | 1) : 0;
    pose.plantAnkleRollRad = -s * 0.14 * arc;
    return true;
  }

  if (arch === DynamicStrikeArchetype.CHIP_DINK_SCOOP) {
    const scoop = smootherstepC2(0.0, 0.34, p);
    const checkStop = smootherstepC2(0.34, 0.84, p);
    const arc = Math.sin(p * Math.PI);

    pose.targetPelvisY -= 0.046 * arc;
    pose.pelvisRx = lerpScalar(pose.pelvisRx, -s * 0.12 * arc, w);
    pose.waistRz = lerpScalar(pose.waistRz, 0.18 * scoop, w);
    pose.chestRz = lerpScalar(pose.chestRz, 0.24 * scoop, w);
    pose.chestRy = lerpScalar(pose.chestRy, s * lerpScalar(-0.10, 0.22, scoop), w);

    const hipScoop = eval3PhaseHipSwing(-0.48, 0.28, 0.72 * (1.0 - checkStop * 0.25), 0.34);
    const kneeScoop = eval3PhaseKneeWhip(-0.96, -0.26, -0.48);
    blendLegJointPoseInPlace(strikeLeg, -s * 0.08, -s * 0.16, hipScoop, kneeScoop, 0, 0, 0.34 * scoop, 0.26 * scoop, w);
    blendLegJointPoseInPlace(plantLeg, s * 0.13, 0, 0.34, -0.52, 0, 0, 0.20, 0.14, w * (1.0 - moveFactor * 0.50));
    applyMirroredBalanceArms(0.54, lerpScalar(0.46, -0.14, scoop), 0.56, 0.40, -0.24, 0.64, w);
    pose.plantFootPinnedSide = moveFactor < 0.38 ? (-s as -1 | 1) : 0;
    return true;
  }

  if (arch === DynamicStrikeArchetype.HALF_VOLLEY_PUNCH) {
    const pelvisLead = smootherstepC2(0.0, 0.32, p);
    const punch = smootherstepC2(0.0, 0.36, p);
    const follow = smootherstepC2(0.28, 0.74, p);
    const check = smootherstepC2(0.68, 1.0, p);
    const arc = Math.sin(p * Math.PI);

    pose.targetPelvisY -= 0.060 * arc;
    pose.pelvisRx = lerpScalar(pose.pelvisRx, -s * 0.19 * arc, w);
    pose.pelvisRy = lerpScalar(pose.pelvisRy, s * lerpScalar(-0.14, 0.42, pelvisLead), w);
    pose.waistRz = lerpScalar(pose.waistRz, -0.20 * (1.0 - check * 0.45), w);
    pose.chestRz = lerpScalar(pose.chestRz, -0.26 * (1.0 - check * 0.40) - impactShock * 0.03, w);
    pose.chestRy = lerpScalar(pose.chestRy, s * lerpScalar(-0.16, 0.44, punch), w);
    pose.headRz = lerpScalar(pose.headRz, -0.24 * (1.0 - check * 0.5), w);

    const hipPunch = eval3PhaseHipSwing(-0.72, 0.36, 1.14, 0.30) - impactShock * 0.04;
    const kneeDrive = eval3PhaseKneeWhip(-1.20, -0.14, -0.44) + impactShock * 0.05;
    blendLegJointPoseInPlace(strikeLeg, -s * 0.13, s * 0.10, hipPunch, kneeDrive, 0, 0, -0.28, -0.14, w);
    blendLegJointPoseInPlace(plantLeg, s * 0.15, 0, 0.38, -0.58, 0, 0, 0.22, 0.16, w * (1.0 - moveFactor * 0.40));
    applyMirroredBalanceArms(
      lerpScalar(0.72, 0.52, follow),
      lerpScalar(0.60, -0.40, punch),
      lerpScalar(0.38, 0.74, follow),
      0.42,
      lerpScalar(-0.30, -0.50, follow),
      0.66,
      w
    );
    pose.plantFootPinnedSide = p < 0.78 ? (-s as -1 | 1) : 0;
    pose.plantAnkleRollRad = -s * 0.15 * arc;
    return true;
  }

  if (arch === DynamicStrikeArchetype.KNUCKLE_LACES_CHECK) {
    const pelvisLead = smootherstepC2(0.0, 0.30, p);
    const snap = smootherstepC2(0.0, 0.34, p);
    const abruptStop = smootherstepC2(0.32, 0.74, p);
    const arc = Math.sin(p * Math.PI);

    pose.targetPelvisY -= 0.056 * arc;
    pose.pelvisRx = lerpScalar(pose.pelvisRx, -s * 0.15 * arc, w);
    pose.pelvisRy = lerpScalar(pose.pelvisRy, s * lerpScalar(-0.12, 0.32, pelvisLead), w);
    pose.waistRz = lerpScalar(pose.waistRz, -0.16 * snap, w);
    pose.chestRz = lerpScalar(pose.chestRz, lerpScalar(-0.18, 0.04, abruptStop) - impactShock * 0.04, w);
    pose.chestRy = lerpScalar(pose.chestRy, s * lerpScalar(-0.14, 0.32, snap), w);
    pose.headRz = lerpScalar(pose.headRz, -0.22 * (1.0 - abruptStop * 0.5), w);

    const hipCheck = eval3PhaseHipSwing(-0.74, 0.34, 0.94 * (1.0 - abruptStop * 0.24), 0.28) - impactShock * 0.05;
    const kneeCheck = eval3PhaseKneeWhip(-1.22, -0.10, -0.42) + impactShock * 0.06;
    blendLegJointPoseInPlace(strikeLeg, -s * 0.06, 0, hipCheck, kneeCheck, 0, 0, -0.32, -0.16, w);
    blendLegJointPoseInPlace(plantLeg, s * 0.15, 0, 0.38, -0.56, 0, 0, 0.22, 0.14, w * (1.0 - moveFactor * 0.42));
    applyMirroredBalanceArms(0.62, lerpScalar(0.52, -0.24, snap), 0.54, 0.46, -0.36, 0.62, w);
    pose.plantFootPinnedSide = p < 0.76 ? (-s as -1 | 1) : 0;
    pose.plantAnkleRollRad = -s * 0.14 * arc;
    return true;
  }

  if (arch === DynamicStrikeArchetype.FIRST_TOUCH_GROUNDED_PASS) {
    const env = Math.sin(p * Math.PI);
    const fwdEase = smootherstepC2(0.0, 0.36, p);
    const legArc = eval3PhaseHipSwing(-0.44, 0.28, 0.88, 0.30) - impactShock * 0.025;
    const passKneeZ = eval3PhaseKneeWhip(-0.92, -0.20, -0.42) + impactShock * 0.03;

    pose.targetPelvisY -= 0.046 * env;
    pose.pelvisRx = lerpScalar(pose.pelvisRx, -s * 0.11, env);
    pose.pelvisRy = lerpScalar(pose.pelvisRy, s * lerpScalar(-0.08, 0.24, fwdEase), env);
    pose.waistRy = lerpScalar(pose.waistRy, s * lerpScalar(-0.06, 0.18, fwdEase), env);
    pose.waistRz = lerpScalar(pose.waistRz, -0.08, env);
    pose.chestRy = lerpScalar(pose.chestRy, s * lerpScalar(-0.10, 0.26, fwdEase), env);
    pose.chestRz = lerpScalar(pose.chestRz, -0.12, env);
    if (p < 0.52) pose.headRz = lerpScalar(pose.headRz, -0.20, env);

    blendLegJointPoseInPlace(strikeLeg, -s * 0.16, -s * 0.60, legArc, passKneeZ, s * 0.08, s * 0.42, 0.22, 0.12, w);
    blendLegJointPoseInPlace(plantLeg, s * 0.13, 0, 0.34, -0.52, 0, 0, 0.20, 0.14, w * (1.0 - moveFactor * 0.50));
    applyMirroredBalanceArms(0.64, lerpScalar(0.44, -0.24, fwdEase), 0.48, 0.42, -0.28, 0.56, env);
    pose.plantFootPinnedSide = moveFactor < 0.44 && p < 0.74 ? (-s as -1 | 1) : 0;
    pose.plantAnkleRollRad = -s * 0.10 * env;
    return true;
  }

  if (action === PlayerAnimAction.PASS_LOW || arch === DynamicStrikeArchetype.INSIDE_CRISP_PASS) {
    const env = Math.sin(p * Math.PI);
    const pelvisLead = smootherstepC2(0.0, 0.34, p);
    const fwdEase = smootherstepC2(0.0, 0.38, p);
    const follow = smootherstepC2(0.26, 0.76, p);
    const isDrivenPass = arch === DynamicStrikeArchetype.DRIVEN_INSTEP_LACES;
    const legArc =
      eval3PhaseHipSwing(isDrivenPass ? -0.74 : -0.60, 0.32, isDrivenPass ? 1.22 : 1.08, 0.28) -
      impactShock * 0.03;
    const passKneeZ =
      eval3PhaseKneeWhip(isDrivenPass ? -1.20 : -1.06, isDrivenPass ? -0.10 : -0.16, -0.44) +
      impactShock * 0.035;

    pose.targetPelvisY -= 0.052 * env;
    pose.pelvisRx = lerpScalar(pose.pelvisRx, -s * 0.16, env);
    pose.pelvisRy = lerpScalar(pose.pelvisRy, s * lerpScalar(-0.14, 0.36, pelvisLead), env);
    pose.waistRy = lerpScalar(pose.waistRy, s * lerpScalar(-0.12, 0.28, pelvisLead), env);
    pose.chestRy = lerpScalar(pose.chestRy, s * lerpScalar(-0.16, 0.38, fwdEase), env);
    pose.chestRz = lerpScalar(pose.chestRz, isDrivenPass ? -0.17 : -0.13, env);
    if (p < 0.54) pose.headRz = lerpScalar(pose.headRz, -0.20, env);

    blendLegJointPoseInPlace(
      strikeLeg,
      -s * lerpScalar(0.16, -0.10, follow),
      isDrivenPass ? s * 0.18 : -s * 0.62,
      legArc,
      passKneeZ,
      isDrivenPass ? 0 : s * 0.08,
      isDrivenPass ? 0 : s * 0.44,
      isDrivenPass ? -0.24 : 0.24,
      isDrivenPass ? -0.12 : 0.12,
      w
    );
    blendLegJointPoseInPlace(plantLeg, s * 0.15, 0, lerpScalar(0.36, 0.06, follow), -0.56, 0, 0, 0.19, 0.14, w * (1.0 - moveFactor * 0.52));
    applyMirroredBalanceArms(
      lerpScalar(0.64, 0.44, follow),
      lerpScalar(0.54, -0.36, fwdEase),
      lerpScalar(0.44, 0.72, follow),
      0.40,
      lerpScalar(-0.28, -0.44, follow),
      0.64,
      env
    );
    pose.plantFootPinnedSide = moveFactor < 0.40 && p < 0.76 ? (-s as -1 | 1) : 0;
    pose.plantAnkleRollRad = -s * 0.13 * env;
    return true;
  }

  if (action === PlayerAnimAction.PASS_LOB || arch === DynamicStrikeArchetype.LOFTED_BACKSPIN_PING) {
    const arc = Math.sin(p * Math.PI);
    const pelvisLead = smootherstepC2(0.0, 0.34, p);
    const fwdEase = smootherstepC2(0.0, 0.40, p);
    const follow = smootherstepC2(0.26, 0.78, p);
    const kickTech = realRt && rSlot >= 0 ? (realRt.kickTechnique22[rSlot] as KickTechnique) : KickTechnique.INSTEP_DRIVE;
    const isHighChip = kickTech === KickTechnique.LOFTED_CHIP;
    const isDrivenLowLob = kickTech === KickTechnique.INSTEP_DRIVE || kickTech === KickTechnique.FINESSE_CURL;

    const legSwing = eval3PhaseHipSwing(
      isHighChip ? -0.66 : isDrivenLowLob ? -0.84 : -0.78,
      isHighChip ? 0.30 : 0.38,
      isHighChip ? 1.12 + 0.10 * follow : isDrivenLowLob ? 1.40 + 0.12 * follow : 1.34 + 0.12 * follow,
      0.28
    ) - impactShock * 0.035;
    const lobKneeZ = eval3PhaseKneeWhip(
      isHighChip ? -1.16 : -1.28,
      isHighChip ? -0.18 : -0.08,
      -0.42
    ) + impactShock * 0.045;

    pose.targetPelvisY -= (isHighChip ? 0.048 : 0.060) * arc;
    pose.pelvisRx = lerpScalar(pose.pelvisRx, -s * (isHighChip ? 0.22 : 0.30 + 0.06 * follow), arc);
    pose.pelvisRy = lerpScalar(pose.pelvisRy, s * lerpScalar(-0.18, isHighChip ? 0.36 : 0.46, pelvisLead), arc);
    pose.waistRx = lerpScalar(pose.waistRx, -s * (isHighChip ? 0.12 : 0.18), arc);
    pose.waistRz = lerpScalar(pose.waistRz, isHighChip ? 0.28 : isDrivenLowLob ? 0.10 : 0.20, arc);
    pose.chestRy = lerpScalar(pose.chestRy, s * lerpScalar(-0.20, isHighChip ? 0.40 : 0.50, fwdEase), arc);
    pose.chestRz = lerpScalar(pose.chestRz, isHighChip ? 0.32 : isDrivenLowLob ? 0.12 : 0.24, arc);
    if (p < 0.52) pose.headRz = lerpScalar(pose.headRz, -0.20, arc);

    blendLegJointPoseInPlace(
      strikeLeg,
      -s * lerpScalar(0.16, -0.24 * (0.5 + 0.5 * follow), fwdEase),
      isHighChip ? -s * 0.12 : s * 0.24,
      legSwing,
      lobKneeZ,
      0,
      isHighChip ? 0 : s * 0.22,
      isHighChip ? 0.26 : -0.26,
      isHighChip ? 0.16 : -0.12,
      w
    );
    blendLegJointPoseInPlace(plantLeg, s * 0.18, 0, lerpScalar(0.40, -0.08, follow), -0.60, 0, 0, 0.22, 0.16, w);
    applyMirroredBalanceArms(
      lerpScalar(0.77, 0.58, follow),
      lerpScalar(0.72, -0.52, fwdEase),
      lerpScalar(0.32, 0.72, follow),
      0.46,
      lerpScalar(-0.34, -0.60, follow),
      lerpScalar(0.52, 0.76, follow),
      arc
    );
    pose.plantFootPinnedSide = p < 0.78 ? (-s as -1 | 1) : 0;
    pose.plantAnkleRollRad = -s * (isHighChip ? 0.16 : 0.22) * arc;
    return true;
  }

  // Full-power 3-Phase Instep Laces Drive / Punt: explosive loaded backswing -> distal shin whip -> athletic follow-through
  const isPunt = action === PlayerAnimAction.GK_PUNT;
  const extMult = clampUi10(((isHammer ? 1.22 : 1.14) + runUpExt * 0.09) * hooks.hipTorqueAmpMult, 0.98, 1.28);
  const pelvisLeadPhase = smootherstepC2(0.0, 0.30, p);
  const strikePhase = smootherstepC2(0.0, 0.36, p);
  const followSweep = smootherstepC2(0.24, 0.76, p);

  const hipSwingZ =
    eval3PhaseHipSwing(
      -0.98 * Math.min(1.10, extMult),
      0.42,
      (isPunt ? 1.54 : isHammer ? 1.62 : 1.54) + 0.12 * followSweep,
      0.26
    ) -
    impactShock * 0.05;
  const kneeWhipZ =
    eval3PhaseKneeWhip(-1.46, -0.05, -0.44) +
    impactShock * 0.06;

  pose.targetPelvisY -= (isHammer ? 0.078 : 0.068) * Math.sin(p * Math.PI);
  pose.pelvisRx = lerpScalar(pose.pelvisRx, -s * lerpScalar(0.25 * extMult, 0.21 + 0.06 * followSweep, strikePhase), w);
  pose.pelvisRy = lerpScalar(pose.pelvisRy, s * lerpScalar(-0.26 * extMult, (isHammer ? 0.62 : 0.56) + 0.08 * followSweep, pelvisLeadPhase), w);
  pose.waistRx = lerpScalar(pose.waistRx, -s * 0.18 * (1.0 - strikePhase * 0.35), w);
  pose.waistRy = lerpScalar(pose.waistRy, s * lerpScalar(-0.22 * extMult, isHammer ? 0.52 : 0.44, pelvisLeadPhase), w);
  pose.waistRz = lerpScalar(pose.waistRz, 0.21 * strikePhase, w);
  pose.chestRy = lerpScalar(pose.chestRy, s * lerpScalar(-0.30 * extMult, isHammer ? 0.68 : 0.60, strikePhase), w);
  pose.chestRz = lerpScalar(pose.chestRz, lerpScalar(isPunt ? 0.18 : -0.17, isHammer ? 0.30 : 0.24, strikePhase) - impactShock * 0.04, w);
  pose.headRz = lerpScalar(pose.headRz, lerpScalar(-0.24, 0.07, followSweep), w);

  const lateAnkleRecover = smootherstepC2(0.56, 0.96, p);
  const lockedLacesAnkleZ = lerpScalar(-0.58, -0.18, lateAnkleRecover);
  const lockedLacesToeZ = lerpScalar(-0.26, -0.08, lateAnkleRecover);
  blendLegJointPoseInPlace(
    strikeLeg,
    -s * lerpScalar(0.15, -0.29 * (0.45 + 0.55 * followSweep), strikePhase),
    s * lerpScalar(0.08, 0.40, strikePhase),
    hipSwingZ,
    kneeWhipZ,
    0,
    0,
    lockedLacesAnkleZ,
    lockedLacesToeZ,
    w
  );
  blendLegJointPoseInPlace(
    plantLeg,
    s * lerpScalar(0.19, 0.11, strikePhase),
    0,
    lerpScalar(0.42, -0.18, strikePhase),
    lerpScalar(-0.58, -0.30, strikePhase),
    0,
    0,
    lerpScalar(0.22, -0.12, strikePhase),
    lerpScalar(0.18, 0.28, strikePhase),
    w * (1.0 - moveFactor * 0.38)
  );
  applyMirroredBalanceArms(
    lerpScalar(0.84, 0.60, followSweep),
    lerpScalar(isPunt ? 0.84 : 0.82, -0.68, strikePhase),
    lerpScalar(0.30, 0.88, followSweep),
    lerpScalar(0.50, 0.56, followSweep),
    lerpScalar(-0.42, -0.68, followSweep),
    lerpScalar(0.52, 0.82, followSweep),
    w
  );
  pose.plantFootPinnedSide = p < 0.78 ? (-s as -1 | 1) : 0;
  pose.plantAnkleRollRad = -s * 0.24 * Math.sin(p * Math.PI);
  return true;
}

// MODULE: src/upgrades/ui10/dynamics/strikeIK.ts
const _plantWorldScratch: Vec3 = { x: 0, y: 0, z: 0 };

export function solveStandingPlantFootAnchorIKZeroGC(
  player: PlayerState,
  ui10Rt: Readonly<Ui10VisualDynamicsRuntimeSoA>,
  buildWidthScale: number,
  pose: FullBodyPoseAccumulator,
  renderRootX = player.pos.x,
  renderRootZ = player.pos.z,
  renderPelvisYaw = player.pelvisYaw
): void {
  const pinnedSide = pose.plantFootPinnedSide;
  if (pinnedSide === 0 || player.pos.y > 0.08) return;

  const isLeftPlant = pinnedSide === -1;
  const inStance = isLeftPlant ? player.leftFootInStance : player.rightFootInStance;
  if (!inStance && player.animAction === PlayerAnimAction.NONE) return;

  const slot = getCanonicalSlotUi10(player);
  const pinnedXZ = ui10Rt.strikes.plantFootWorldXZ44;
  const liveFoot = isLeftPlant ? player.leftFootWorldPos : player.rightFootWorldPos;
  const hasStoredAnchor =
    player.animAction !== PlayerAnimAction.NONE &&
    Math.hypot(pinnedXZ[slot * 2] - renderRootX, pinnedXZ[slot * 2 + 1] - renderRootZ) < 0.86;

  _plantWorldScratch.x = hasStoredAnchor ? pinnedXZ[slot * 2] : liveFoot.x;
  _plantWorldScratch.y = 0;
  _plantWorldScratch.z = hasStoredAnchor ? pinnedXZ[slot * 2 + 1] : liveFoot.z;

  const hipLatZ = (isLeftPlant ? -0.135 : 0.135) * buildWidthScale;
  const ikRes: TwoBoneLegIKResult = solveLegTwoBoneIKZeroGC(
    player,
    _plantWorldScratch,
    isLeftPlant,
    true,
    pose.targetPelvisY,
    pose.pelvisRx,
    hipLatZ,
    pose.pelvisRy,
    pose.pelvisRz,
    renderRootX,
    renderRootZ,
    renderPelvisYaw
  );

  const progress =
    player.animAction !== PlayerAnimAction.NONE && player.animDuration > 0.05
      ? clampUi10(1.0 - player.animTimer / player.animDuration, 0, 1)
      : 0;
  const releaseBlend = 1.0 - smootherstepC2(0.62, 0.78, progress);
  const dstLeg = isLeftPlant ? pose.leftLeg : pose.rightLeg;
  blendLegJointPoseInPlace(
    dstLeg,
    ikRes.hipX,
    ikRes.hipY,
    ikRes.hipZ,
    ikRes.kneeZ,
    clampUi10(ikRes.ankleX + pose.plantAnkleRollRad, -0.42, 0.42),
    ikRes.ankleY,
    ikRes.ankleZ,
    ikRes.toeZ,
    releaseBlend
  );
}
