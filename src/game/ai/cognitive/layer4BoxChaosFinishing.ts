import {
  BALL_GRAVITY,
  BALL_RADIUS,
  GOAL_HALF_W,
  GOAL_HEIGHT,
  PITCH_HALF_L,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
} from '../../constants';
import { getAttackDir } from '../../physics';
import { isPlayerSentOff } from '../../refereeFSM';
import { getGiftedSkillRankZeroGC, GiftedSkillId, readLiveSkillsZeroGC } from '../../skills';
import { measureForwardDribbleSpaceZeroGC } from '../../touchPhysics';
import { MatchEngineState, PlayerRole, PlayerState, TeamSide } from '../../types';
import { evaluate110CapsulePassCorridorZeroGC } from '../actingBrain';
import { computeExpectedGoalsAt, isPlayerOffside } from '../spatial';
import { AIBrainRuntime, getPlayerByGlobalSlot } from '../types';
import { computeLayer4FinishingPoachSkillHooksZeroGC } from './designerActions';
import {
  clampCog,
  getCanonicalSlot22,
  pushCognitiveOverlayZeroGC,
  wrapAnglePiFast,
} from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  COGNITIVE_PLAYABLE_BOUND_X,
  COGNITIVE_PLAYABLE_BOUND_Z,
  CognitiveOverlayVfxKind,
  FinishingStrikeKind,
  L3_SLIDE_CAPSULE_CEILING_M,
  L4_FINAL_THIRD_FINISHING_ZONE_M,
  L4_MAX_MAGNUS_SPIN_RAD_S,
} from './designerTypes';

export const L4_GOAL_COLS_Z = 12;
export const L4_GOAL_ROWS_Y = 5;
export const L4_CUTBACK_XG_MARGIN = 0.14;

export interface BoxFinishingDecision {
  shouldExecute: boolean;
  strikeKind: FinishingStrikeKind;
  aimWorldX: number;
  aimWorldY: number;
  aimWorldZ: number;
  launchVelX: number;
  launchVelY: number;
  launchVelZ: number;
  spinX: number;
  spinY: number;
  spinZ: number;
  cutbackReceiverId: string | null;
  expectedGoalProb: number;
}

const _finOut: BoxFinishingDecision = {
  shouldExecute: false,
  strikeKind: FinishingStrikeKind.NONE,
  aimWorldX: 0,
  aimWorldY: 0.5,
  aimWorldZ: 0,
  launchVelX: 24,
  launchVelY: 2,
  launchVelZ: 0,
  spinX: 0,
  spinY: 0,
  spinZ: 0,
  cutbackReceiverId: null,
  expectedGoalProb: 0,
};

const _blkAz = new Float32Array(11);
const _blkHalf = new Float32Array(11);
const _blkMaxY = new Float32Array(11);

export function solveBoxChaosShotWindowZeroGC(
  state: MatchEngineState,
  brainRt: AIBrainRuntime,
  pipe: AttackingCognitivePipelineSoA,
  shooter: PlayerState,
  out: BoxFinishingDecision = _finOut
): BoxFinishingDecision {
  const l4f = pipe.layer4Finishing;
  const isH = shooter.team === TeamSide.HOME;
  const tIdx: 0 | 1 = isH ? 0 : 1;
  const dir = getAttackDir(shooter.team);
  const goalX = dir * PITCH_HALF_L;
  const sx = shooter.pos.x;
  const sz = shooter.pos.z;
  const dGoal = Math.hypot(goalX - sx, sz);

  out.shouldExecute = false;
  out.strikeKind = FinishingStrikeKind.NONE;
  out.cutbackReceiverId = null;
  out.expectedGoalProb = 0;

  const live = readLiveSkillsZeroGC(shooter);
  const knkRank = getGiftedSkillRankZeroGC(live, GiftedSkillId.KNUCKLEBALL_VIPER);
  if (
    dGoal > (knkRank >= 3 ? 33.5 : L4_FINAL_THIRD_FINISHING_ZONE_M + 2.5) ||
    shooter.role === PlayerRole.GK
  ) {
    l4f.selectedStrikeKind2[tIdx] = FinishingStrikeKind.NONE;
    l4f.instantaneousXg2[tIdx] = 0;
    return out;
  }

  const hk = computeLayer4FinishingPoachSkillHooksZeroGC(shooter);
  const iceRank = getGiftedSkillRankZeroGC(live, GiftedSkillId.ICE_VEIN_EXECUTIONER);
  const gyroRank = getGiftedSkillRankZeroGC(live, GiftedSkillId.GYROSCOPE_WHIP);
  const whipRank = getGiftedSkillRankZeroGC(live, GiftedSkillId.WHIP_CURVE_MAESTRO);

  const vLx = goalX - sx;
  const vLz = -GOAL_HALF_W - sz;
  const vRx = goalX - sx;
  const vRz = GOAL_HALF_W - sz;
  const mouthRad = Math.acos(
    clampCog(
      (vLx * vRx + vLz * vRz) / (Math.hypot(vLx, vLz) * Math.hypot(vRx, vRz) || 1),
      -1,
      1
    )
  );
  l4f.openGoalMouthAngleRad2[tIdx] = mouthRad;

  const bY = Math.max(BALL_RADIUS, state.ball.pos.y);
  l4f.incomingBounceHeightM2[tIdx] = bY;

  const imbal =
    1.0 -
    shooter.balance +
    Math.abs(shooter.centripetalLean) * 0.55 +
    (shooter.stumbleTimer > 0 ? 0.35 : 0);
  const poise = clampCog(1.0 - imbal * hk.offBalancePenaltyScale, 0.18, 1.0);
  l4f.shooterPoise01_2[tIdx] = poise;

  let oppGk: PlayerState | null = null;
  let blkCnt = 0;
  let nearPressD = 99.0;
  for (let i = 0; i < state.players.length; i++) {
    const o = state.players[i];
    if (o.team === shooter.team || isPlayerSentOff(state, o.id)) continue;
    if (o.role === PlayerRole.GK) {
      oppGk = o;
      continue;
    }
    const dx = o.pos.x - sx;
    const dz = o.pos.z - sz;
    const d = Math.hypot(dx, dz);
    if (d < nearPressD) nearPressD = d;
    if (dx * dir <= -0.3 || d > dGoal || d < 0.35 || blkCnt >= 11) continue;
    const sld = o.slideTimer > 0.03;
    _blkAz[blkCnt] = Math.atan2(dz, dx);
    _blkHalf[blkCnt] = Math.atan2((sld ? 1.05 : 0.54) * PLAYER_WIDTH_SCALE, d);
    _blkMaxY[blkCnt] = sld
      ? L3_SLIDE_CAPSULE_CEILING_M
      : o.heightM * PLAYER_HEIGHT_SCALE * 0.92;
    blkCnt++;
  }

  const openGoalRunwayL4 =
    dGoal >= 18.8
      ? measureForwardDribbleSpaceZeroGC(
          shooter,
          (goalX - sx) / Math.max(1, dGoal),
          -sz / Math.max(1, dGoal),
          state.players,
          state,
          14.0
        )
      : 0;
  if (dGoal >= 18.8 && openGoalRunwayL4 >= 4.2 && nearPressD > 2.3) {
    l4f.selectedStrikeKind2[tIdx] = FinishingStrikeKind.NONE;
    l4f.instantaneousXg2[tIdx] = 0;
    return out;
  }

  let gkBias: -1 | 0 | 1 = 0;
  let gkX = goalX - dir * 2.2;
  let gkZ = 0;
  let gkAdv = 2.2;
  let gkReach = 1.32;
  let gkRef = 3.95;
  if (oppGk) {
    gkX = oppGk.pos.x;
    gkZ = oppGk.pos.z;
    gkAdv = Math.max(0, (goalX - gkX) * dir);
    const gl = readLiveSkillsZeroGC(oppGk);
    gkReach = 1.28 * gl.gkReachMult;
    gkRef = 3.85 * gl.gkReflexMult;
    const shift = oppGk.vel.z * 0.65 + oppGk.comOffsetZ * 2.2 + oppGk.diveDir * 1.5;
    gkBias = shift > 0.32 ? 1 : shift < -0.32 ? -1 : 0;
  }
  l4f.gkSplitStepBiasSign2[tIdx] = gkBias;

  const openArr = isH ? l4f.goalCellOpenProbHome60 : l4f.goalCellOpenProbAway60;
  const psxgArr = isH ? l4f.goalCellPsxgHome60 : l4f.goalCellPsxgAway60;
  const uHalfW = GOAL_HALF_W - BALL_RADIUS - 0.18;
  const uMaxY = GOAL_HEIGHT - BALL_RADIUS - 0.2;
  const baseSpd = clampCog(
    (21.5 + shooter.shotPower * 7.8) * hk.shotExitVelocityMult * (0.84 + 0.16 * poise),
    19.0,
    35.5
  );

  let bestIdx = -1;
  let bestPsxg = 0;
  let bestY = 0.55;
  let bestZ = 0;
  let lowNearPsxg = 0;
  let lowNearZ = 0;
  let farCurlPsxg = 0;
  let farCurlY = 2.2;
  let farCurlZ = 0;
  const nearSign = sz >= 0 ? 1 : -1;

  for (let r = 0; r < L4_GOAL_ROWS_Y; r++) {
    const cY = 0.22 + ((r + 0.5) / L4_GOAL_ROWS_Y) * (uMaxY - 0.22);
    for (let c = 0; c < L4_GOAL_COLS_Z; c++) {
      const ci = r * L4_GOAL_COLS_Z + c;
      const cZ = -uHalfW + ((c + 0.5) / L4_GOAL_COLS_Z) * (2.0 * uHalfW);
      const rDx = goalX - sx;
      const rDz = cZ - sz;
      const rLen = Math.hypot(rDx, rDz) || 1;
      const rAz = Math.atan2(rDz, rDx);

      let clr = 1.0;
      for (let b = 0; b < blkCnt; b++) {
        const ad = Math.abs(wrapAnglePiFast(rAz - _blkAz[b]));
        if (ad < _blkHalf[b] && BALL_RADIUS + (cY - BALL_RADIUS) * 0.42 < _blkMaxY[b]) {
          clr *= clampCog(1.0 - 0.82 * (1.0 - ad / Math.max(0.03, _blkHalf[b])), 0.1, 1.0);
        }
      }

      const tF = rLen / Math.max(14.0, baseSpd * 0.88);
      let gkSave = 0.15;
      if (oppGk) {
        const gpZ = gkZ + (sz - gkZ) * clampCog(gkAdv / Math.max(3.0, dGoal), 0, 0.65);
        const dzG = cZ - gpZ;
        const gDist3 = Math.hypot(dzG, cY - 1.05);
        const wrongPen =
          gkBias !== 0 && Math.sign(dzG) === -gkBias
            ? 0.65 + 0.55 * hk.gkWeightShiftReadAccuracy01
            : 0;
        gkSave =
          1.0 /
          (1.0 +
            Math.exp(-3.4 * (gkReach + Math.max(0, tF - 0.24) * gkRef - wrongPen - gDist3)));
      }

      const diff =
        Math.pow(Math.abs(cZ) / GOAL_HALF_W, 2.2) * 0.24 +
        Math.pow(cY / GOAL_HEIGHT, 2.0) * 0.22;
      const extraDistPen = dGoal > 15.0 ? Math.pow((dGoal - 15.0) / 14.0, 1.45) * 0.34 : 0;
      const onTgt = clampCog(
        1.0 -
          diff * hk.boxDispersionMult * (1.28 - 0.28 * poise) * (1.0 + dGoal * 0.024 + extraDistPen),
        0.16,
        0.98
      );
      const openP = clampCog(clr * (1.0 - gkSave), 0, 1);
      const psxg =
        openP *
        onTgt *
        clampCog(1.08 - dGoal * 0.022 - extraDistPen * 0.45, 0.12, 0.96);

      openArr[ci] = openP;
      psxgArr[ci] = psxg;
      if (psxg > bestPsxg) {
        bestPsxg = psxg;
        bestIdx = ci;
        bestY = cY;
        bestZ = cZ;
      }
      if (r <= 1 && Math.sign(cZ || nearSign) === nearSign && psxg > lowNearPsxg) {
        lowNearPsxg = psxg;
        lowNearZ = cZ;
      }
      if (r >= 2 && Math.sign(cZ || -nearSign) === -nearSign && psxg > farCurlPsxg) {
        farCurlPsxg = psxg;
        farCurlY = cY;
        farCurlZ = cZ;
      }
    }
  }
  l4f.instantaneousXg2[tIdx] = bestPsxg;

  const offLine = isH ? brainRt.awayOffsideLineX : brainRt.homeOffsideLineX;
  let cutSlot = -1;
  let cutEv = 0;
  let cutX = 0;
  let cutZ = 0;
  if (dGoal < 22.0 && (Math.abs(sz) > 7.5 || mouthRad < 0.34)) {
    for (let i = 0; i < state.players.length; i++) {
      const m = state.players[i];
      if (
        m.team !== shooter.team ||
        m.id === shooter.id ||
        m.role === PlayerRole.GK ||
        isPlayerSentOff(state, m.id) ||
        isPlayerOffside(m, offLine, brainRt)
      ) {
        continue;
      }
      const mx = clampCog(
        m.pos.x + m.vel.x * 0.22,
        -COGNITIVE_PLAYABLE_BOUND_X,
        COGNITIVE_PLAYABLE_BOUND_X
      );
      const mz = clampCog(
        m.pos.z + m.vel.z * 0.22,
        -COGNITIVE_PLAYABLE_BOUND_Z,
        COGNITIVE_PLAYABLE_BOUND_Z
      );
      const dmG = Math.hypot(goalX - mx, mz);
      const dP = Math.hypot(mx - sx, mz - sz);
      if (dmG > 16.5 || dP < 3.2 || dP > 20.0) continue;
      const corr = evaluate110CapsulePassCorridorZeroGC(state, shooter, mx, mz, 15.5, false);
      if (corr.clearProbability < 0.56) continue;
      const ev =
        corr.clearProbability *
        computeExpectedGoalsAt(mx, mz, m.shotPower, shooter.team, state) *
        1.12;
      if (ev > cutEv) {
        cutEv = ev;
        cutSlot = getCanonicalSlot22(m);
        cutX = mx;
        cutZ = mz;
      }
    }
  }
  l4f.bestCutbackSlot2[tIdx] = cutSlot;
  if (cutSlot >= 0 && cutEv > bestPsxg + L4_CUTBACK_XG_MARGIN) {
    const cm = getPlayerByGlobalSlot(state.players, cutSlot);
    if (cm) {
      l4f.selectedStrikeKind2[tIdx] = FinishingStrikeKind.CUTBACK;
      out.shouldExecute = true;
      out.strikeKind = FinishingStrikeKind.CUTBACK;
      out.cutbackReceiverId = cm.id;
      out.aimWorldX = cutX;
      out.aimWorldY = BALL_RADIUS;
      out.aimWorldZ = cutZ;
      out.expectedGoalProb = cutEv;
      return out;
    }
  }

  if (bestIdx < 0 || bestPsxg < (dGoal < 14.0 ? 0.06 : 0.085)) {
    l4f.selectedStrikeKind2[tIdx] = FinishingStrikeKind.NONE;
    return out;
  }

  let sKind = FinishingStrikeKind.LOW_NEAR_DRIVE;
  let tY = bestY;
  let tZ = bestZ;
  let sSpd = baseSpd;
  let spX = 0;
  let spY = 0;
  let spZ = 0;
  const gkRush = oppGk !== null && gkAdv >= 6.2 && dGoal >= 9.5 && dGoal <= 23.0;
  const gkLow = oppGk !== null && oppGk.diveTimer > 0 && oppGk.diveHeight < 0.9;

  if ((gkRush || gkLow) && (iceRank >= 3 || live.effFinishingNorm >= 0.86)) {
    sKind = FinishingStrikeKind.DINK_CHIP;
    tY = clampCog(2.05, 1.65, GOAL_HEIGHT - 0.55);
    tZ = clampCog(bestZ * 0.45, -GOAL_HALF_W + 1.1, GOAL_HALF_W - 1.1);
    sSpd = clampCog(11.8 + dGoal * 0.42, 12.5, 20.5);
    spZ = dir * 38.0;
  } else if (bY >= 0.48 && (gyroRank >= 2 || shooter.jumpVelY !== 0 || poise < 0.72)) {
    sKind = FinishingStrikeKind.GYRO_VOLLEY;
    sSpd = Math.min(36.0, baseSpd * (gyroRank >= 4 ? 1.1 : 1.04));
    spZ = -dir * 34.0;
  } else if (dGoal >= 20.5 && knkRank >= 2) {
    sKind = FinishingStrikeKind.KNUCKLE;
    tY = clampCog(2.35, 1.6, GOAL_HEIGHT - 0.55);
    sSpd = Math.max(26.5, baseSpd * 1.08);
    spX = 0.6;
    spY = 1.2;
    spZ = -0.8;
  } else if (nearPressD <= 2.35 || shooter.trapTimer > 0 || hk.backswingFramesScale <= 0.78) {
    sKind = FinishingStrikeKind.SNAPSHOT;
    sSpd = baseSpd * 0.96;
    spY = (tZ >= sz ? -1 : 1) * 12.0;
  } else if (farCurlPsxg >= bestPsxg * 0.91 && (whipRank >= 1 || Math.abs(sz) >= 5.5)) {
    sKind = FinishingStrikeKind.FAR_FINESSE;
    tY = farCurlY;
    tZ = farCurlZ;
    sSpd = clampCog(baseSpd * 0.91, 19.5, 28.5);
    spY =
      (sz >= 0 ? 1 : -1) *
      clampCog(44.0 * live.magnusSpinMult, 36.0, L4_MAX_MAGNUS_SPIN_RAD_S);
    spZ = -dir * 24.0;
  } else {
    sKind = FinishingStrikeKind.LOW_NEAR_DRIVE;
    tY = clampCog(Math.min(bestY, 0.68), 0.2, 0.85);
    tZ = lowNearPsxg >= bestPsxg * 0.88 ? lowNearZ : bestZ;
    sSpd = Math.min(35.0, baseSpd * 1.03);
    spZ = -dir * 16.0;
  }

  const gDx = goalX - sx;
  const gDz = tZ - sz;
  const hD = Math.hypot(gDx, gDz) || 1;
  const estT = hD / Math.max(12.0, sSpd * 0.87);
  const magDriftZ =
    sKind === FinishingStrikeKind.FAR_FINESSE
      ? -Math.sign(spY) * 0.042 * Math.abs(spY) * estT * estT
      : 0;
  const cDz = gDz - magDriftZ;
  const cH = Math.hypot(gDx, cDz) || 1;
  const reqVy =
    (tY - bY) / estT +
    (sKind === FinishingStrikeKind.DINK_CHIP ? 0.58 : 0.47) * BALL_GRAVITY * estT;

  l4f.selectedStrikeKind2[tIdx] = sKind;
  l4f.selectedGoalTargetYZ4[tIdx * 2] = tY;
  l4f.selectedGoalTargetYZ4[tIdx * 2 + 1] = tZ;
  l4f.selectedStrikeSpinXYZ6[tIdx * 3] = spX;
  l4f.selectedStrikeSpinXYZ6[tIdx * 3 + 1] = spY;
  l4f.selectedStrikeSpinXYZ6[tIdx * 3 + 2] = spZ;

  pushCognitiveOverlayZeroGC(
    pipe,
    CognitiveOverlayVfxKind.SHOT_FRUSTUM,
    tIdx,
    getCanonicalSlot22(shooter),
    sx,
    bY,
    sz,
    goalX,
    tY,
    tZ,
    bestPsxg,
    0.22,
    0xf43f5e
  );

  out.shouldExecute = true;
  out.strikeKind = sKind;
  out.aimWorldX = goalX;
  out.aimWorldY = tY;
  out.aimWorldZ = tZ;
  out.launchVelX = (gDx / cH) * sSpd;
  out.launchVelY = clampCog(
    reqVy,
    0.35,
    sKind === FinishingStrikeKind.DINK_CHIP ? 11.5 : 8.8
  );
  out.launchVelZ = (cDz / cH) * sSpd;
  out.spinX = spX;
  out.spinY = spY;
  out.spinZ = spZ;
  out.expectedGoalProb = bestPsxg;
  return out;
}
