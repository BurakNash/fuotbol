import { getAttackDir } from '../../physics';
import { isPlayerSentOff } from '../../refereeFSM';
import {
  getGiftedSkillRankZeroGC,
  GiftedSkillId,
  readLiveSkillsZeroGC,
} from '../../skills';
import { measureForwardDribbleSpaceZeroGC } from '../../touchPhysics';
import { MatchEngineState, PlayerState, TeamSide } from '../../types';
import { computePerfilarsePelvisYawZeroGC } from '../positioning';
import { computeHalfTurnPelvisYaw } from '../spatial';
import { AIBrainRuntime } from '../types';
import { computeLayer1PressBreakSkillHooksZeroGC } from './designerActions';
import {
  clampCog,
  clampToPlayableBoundsXZZeroGC,
  getCanonicalSlot22,
  wrapAnglePiFast,
} from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  L1_BACK_FOOT_SAFE_OFFSET_M,
  L1_HOSPITAL_PASS_DEF_RADIUS_M,
  L1_SWARM_PRESS_RADIUS_M,
  Layer1PressBreakSkillHooks,
  OnBallActionKind,
  ReceiverHipReadiness,
} from './designerTypes';
import { predictAthlete4DPositionZeroGC } from './layer1LanePolygonsAndScan';

// MODULE: src/game/ai/cognitive/layer1HipReadinessAndComposure.ts
const _p4D = new Float32Array(2);
const _safeXZ = new Float32Array(2);

export function evaluateReceiverSafeBackFootZeroGC(
  state: MatchEngineState, brainRt: AIBrainRuntime, pipe: AttackingCognitivePipelineSoA,
  passer: PlayerState, receiver: PlayerState, pressHooks: Layer1PressBreakSkillHooks
): ReceiverHipReadiness {
  const l1p = pipe.layer1PressBreak;
  const rSlot = getCanonicalSlot22(receiver), dir = getAttackDir(receiver.team);
  const offLine = receiver.team === TeamSide.HOME ? brainRt.awayOffsideLineX : brainRt.homeOffsideLineX;
  let minD = 99.0, maxClose = 0, closeCnt = 0, tvX = 0, tvZ = 0;
  for (let i = 0; i < state.players.length; i++) {
    const opp = state.players[i];
    if (opp.team === receiver.team || isPlayerSentOff(state, opp.id)) continue;
    const rx = receiver.pos.x - opp.pos.x, rz = receiver.pos.z - opp.pos.z, d = Math.hypot(rx, rz);
    if (d < 3.8) closeCnt++;
    if (d < minD && d > 0.05) {
      minD = d; tvX = rx / d; tvZ = rz / d;
      const cl = ((opp.vel.x - receiver.vel.x) * rx + (opp.vel.z - receiver.vel.z) * rz) / d;
      if (cl > maxClose) maxClose = cl;
    }
  }
  const pfX = Math.cos(receiver.pelvisYaw), pfZ = Math.sin(receiver.pelvisYaw), goalAl = pfX * dir;
  const tpX = passer.pos.x - receiver.pos.x, tpZ = passer.pos.z - receiver.pos.z, dPass = Math.hypot(tpX, tpZ) || 1;
  const ballAl = (pfX * tpX + pfZ * tpZ) / dPass, rSpd = Math.hypot(receiver.vel.x, receiver.vel.z);
  const proxR = clampCog((L1_HOSPITAL_PASS_DEF_RADIUS_M + 0.85 - minD) / (L1_HOSPITAL_PASS_DEF_RADIUS_M + 0.4), 0, 1);
  const hosp = clampCog(proxR * (goalAl < -0.25 ? 1.28 : goalAl < 0.15 ? 0.92 : 0.48) * (1.0 + clampCog(maxClose / 5.8, 0, 0.55) + (closeCnt >= 2 ? 0.25 : 0)) * (receiver.shielding > 0.15 ? 0.66 : 0.78), 0, 1);
  l1p.hospitalPassRisk01_22[rSlot] = hosp;

  const perfYaw = computePerfilarsePelvisYawZeroGC(receiver, passer.pos, receiver.team);
  let rd = ReceiverHipReadiness.NEUTRAL;
  if (hosp >= 0.62 || (minD < L1_HOSPITAL_PASS_DEF_RADIUS_M && goalAl < -0.28)) rd = ReceiverHipReadiness.HOSPITAL_RISK;
  else if (rSpd > 2.45 && (receiver.vel.x * dir) / rSpd > 0.52 && goalAl > 0.35) rd = ReceiverHipReadiness.FULL_STRIDE;
  else if (Math.abs(wrapAnglePiFast(receiver.pelvisYaw - perfYaw)) < 0.74 || Math.abs(wrapAnglePiFast(receiver.pelvisYaw - computeHalfTurnPelvisYaw(receiver, passer.pos))) < 0.72 || (ballAl > -0.22 && goalAl > 0.22)) {
    rd = ReceiverHipReadiness.OPEN_HALF_TURN;
  }
  l1p.receiverHipReadiness22[rSlot] = rd;

  predictAthlete4DPositionZeroGC(receiver, clampCog(dPass / 42.0, 0.14, 0.46), _p4D, 0);
  const perpX = tpZ / dPass, perpZ = -tpX / dPass;
  const sgn = perpX * dir * 0.55 + (perpX * tvX + perpZ * tvZ) * 0.75 >= 0 ? 1.0 : -1.0;
  const offM = L1_BACK_FOOT_SAFE_OFFSET_M * (1.0 + pressHooks.safeBackFootPrecisionBonus) * (rd === ReceiverHipReadiness.FULL_STRIDE ? 1.38 : 1.0);
  let sx = _p4D[0] + perpX * sgn * offM + (minD < 4.5 ? tvX * 0.28 : 0);
  const sz = _p4D[1] + perpZ * sgn * offM + (minD < 4.5 ? tvZ * 0.28 : 0);
  if (rd !== ReceiverHipReadiness.FULL_STRIDE) {
    const capX = Math.max(0, offLine * dir - 0.55);
    if (sx * dir > capX && receiver.pos.x * dir <= capX + 0.4) sx = capX * dir;
  }
  clampToPlayableBoundsXZZeroGC(sx, sz, _safeXZ, 0);
  l1p.safeBackFootTargetXZ44[rSlot * 2] = _safeXZ[0];
  l1p.safeBackFootTargetXZ44[rSlot * 2 + 1] = _safeXZ[1];
  return rd;
}

export function applyMetronomeSwarmComposureZeroGC(
  _state: MatchEngineState, pipe: AttackingCognitivePipelineSoA, carrier: PlayerState,
  rawUtility: number, actionKind: OnBallActionKind, linesBypassed: number
): number {
  const l1p = pipe.layer1PressBreak;
  const tIdx: 0 | 1 = carrier.team === TeamSide.HOME ? 0 : 1;
  const mk = l1p.markersWithin3mCount2[tIdx];
  const live = readLiveSkillsZeroGC(carrier);
  const mRank = getGiftedSkillRankZeroGC(live, GiftedSkillId.METRONOME_PULSE);
  const hk = computeLayer1PressBreakSkillHooksZeroGC(carrier, mk);
  l1p.metronomeComposureActive2[tIdx] = mRank >= 3 && mk >= 2 ? 1 : 0;
  if (mk === 0) return rawUtility;
  if (mRank >= 4 && mk >= 2) {
    const laser = actionKind === OnBallActionKind.VERTICAL_PASS || actionKind === OnBallActionKind.THROUGH_BALL || actionKind === OnBallActionKind.PROGRESSIVE_CARRY;
    return laser ? rawUtility * hk.multiMarkerComposureMult + 0.088 + linesBypassed * 0.034 : rawUtility * 1.08;
  }
  if (mRank === 3 && mk >= 2) return rawUtility * hk.multiMarkerComposureMult + (linesBypassed > 0 ? 0.048 : 0.022);
  if (mRank >= 1 && mk === 1) return rawUtility * 1.03;
  const stress = clampCog((mk - 0.5) * 0.065 + l1p.pressingClosingSpeedMps2[tIdx] * 0.012, 0, 0.28) * (1.22 - 0.42 * live.effBallControlNorm) * (mRank === 2 ? 0.35 : 1.0);
  return rawUtility - stress * (actionKind === OnBallActionKind.HOLD_SHIELD ? -0.35 * hk.shieldPushOffLeverage : actionKind === OnBallActionKind.TEMPO_SWITCH ? 0.52 : 1.0);
}

export function computePressEscapeLaCroquetaVectorZeroGC(state: MatchEngineState, carrier: PlayerState, outXZ: Float32Array, off = 0): boolean {
  const dir = getAttackDir(carrier.team);
  let px = 0, pz = 0, cnt = 0;
  for (let i = 0; i < state.players.length; i++) {
    const opp = state.players[i];
    if (opp.team === carrier.team || isPlayerSentOff(state, opp.id)) continue;
    const dx = opp.pos.x - carrier.pos.x, dz = opp.pos.z - carrier.pos.z, d = Math.hypot(dx, dz);
    if (d > 0.1 && d <= L1_SWARM_PRESS_RADIUS_M + 0.45) { const w = 1.0 / (d + 0.25); px += (dx / d) * w; pz += (dz / d) * w; cnt++; }
  }
  if (cnt === 0) return false;
  const pl = Math.hypot(px, pz) || 1;
  px /= pl; pz /= pl;
  const ax = -pz + dir * 0.48, az = px, bx = pz + dir * 0.48, bz = -px;
  const useA = measureForwardDribbleSpaceZeroGC(carrier, ax, az, state.players, state, 14) >= measureForwardDribbleSpaceZeroGC(carrier, bx, bz, state.players, state, 14);
  const ex = useA ? ax : bx, ez = useA ? az : bz, el = Math.hypot(ex, ez) || 1;
  outXZ[off] = ex / el; outXZ[off + 1] = ez / el;
  return true;
}
