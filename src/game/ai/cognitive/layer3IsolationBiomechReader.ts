import {
  GRAVITY,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
} from '../../constants';
import { distXZ, getAttackDir } from '../../physics';
import { isPlayerSentOff } from '../../refereeFSM';
import { readLiveSkillsZeroGC } from '../../skills';
import { MatchEngineState, PlayerRole, PlayerState, TeamSide } from '../../types';
import { computeBiomechanicalCellInterceptZeroGC } from '../opportunitySensing';
import { AIBrainRuntime } from '../types';
import {
  clampCog,
  getCanonicalSlot22,
  pushCognitiveOverlayZeroGC,
} from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  CognitiveOverlayVfxKind,
} from './designerTypes';

// MODULE: src/game/ai/cognitive/layer3IsolationBiomechReader.ts

export const L3_ISOLATION_MAX_PRIMARY_DIST_M = 4.8;
export const L3_ISOLATION_MIN_COVER_ETA_SEC = 1.05;
export const L3_COMMITTED_HIP_VEL_THRESH_MPS = 0.62;

export function evaluate1v1IsolationAndMarkerCoMZeroGC(
  state: MatchEngineState,
  _brainRt: AIBrainRuntime,
  pipe: AttackingCognitivePipelineSoA,
  carrier: PlayerState
): boolean {
  const l3d = pipe.layer3IsolationDuel;
  const tIdx: 0 | 1 = carrier.team === TeamSide.HOME ? 0 : 1;
  const cSlot = getCanonicalSlot22(carrier);
  const dir = getAttackDir(carrier.team);

  l3d.isolationActive2[tIdx] = 0;
  l3d.attackerSlot2[tIdx] = cSlot;
  l3d.isolatedMarkerSlot2[tIdx] = -1;
  l3d.touchlineProximityM2[tIdx] = Math.max(0, PITCH_HALF_W - Math.abs(carrier.pos.z));

  if (carrier.role === PlayerRole.GK || carrier.role === PlayerRole.CB) {
    return false;
  }

  // Must be in wide channel (|z| >= 11.0m) or attacking half-space / Zone-14 edge
  const inWideOrHalfSpace =
    Math.abs(carrier.pos.z) >= 11.0 || (carrier.pos.x * dir >= 6.0 && Math.abs(carrier.pos.z) >= 5.5);
  if (!inWideOrHalfSpace) {
    return false;
  }

  let primaryMarker: PlayerState | null = null;
  let primaryDist = 99.0;
  let minCoverEtaSec = 99.0;

  for (let i = 0; i < state.players.length; i++) {
    const opp = state.players[i];
    if (opp.team === carrier.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
    const d = distXZ(carrier.pos, opp.pos);
    const fwdRel = (opp.pos.x - carrier.pos.x) * dir;
    const isFrontOrSideMarker = fwdRel > -1.35 && d <= L3_ISOLATION_MAX_PRIMARY_DIST_M;

    if (isFrontOrSideMarker && d < primaryDist) {
      if (primaryMarker) {
        const prevEta = computeBiomechanicalCellInterceptZeroGC(
          primaryMarker,
          carrier.pos.x + dir * 2.5,
          carrier.pos.z
        );
        if (prevEta < minCoverEtaSec) minCoverEtaSec = prevEta;
      }
      primaryDist = d;
      primaryMarker = opp;
    } else {
      const coverEta = computeBiomechanicalCellInterceptZeroGC(
        opp,
        carrier.pos.x + dir * 2.5,
        carrier.pos.z * 0.88
      );
      if (coverEta < minCoverEtaSec) minCoverEtaSec = coverEta;
    }
  }

  l3d.coverDefenderArrivalSec2[tIdx] = minCoverEtaSec;
  if (!primaryMarker || minCoverEtaSec < L3_ISOLATION_MIN_COVER_ETA_SEC) {
    return false;
  }

  const mSlot = getCanonicalSlot22(primaryMarker);
  l3d.isolationActive2[tIdx] = 1;
  l3d.isolatedMarkerSlot2[tIdx] = mSlot;

  // Orthonormal duel frame from attacker -> goal/forward axis
  const oppGoalX = dir * PITCH_HALF_L;
  const toGoalX = oppGoalX - carrier.pos.x;
  const toGoalZ = -carrier.pos.z * 0.35;
  const gLen = Math.hypot(toGoalX, toGoalZ) || 1.0;
  const duelFwdX = toGoalX / gLen;
  const duelFwdZ = toGoalZ / gLen;
  const duelLatX = -duelFwdZ; // +1 = right lateral axis relative to attack vector
  const duelLatZ = duelFwdX;

  // 1. Marker lateral velocity & pelvis commitment angle
  const markerLatVel = primaryMarker.vel.x * duelLatX + primaryMarker.vel.z * duelLatZ;
  l3d.markerLateralVelMps2[tIdx] = markerLatVel;

  // 2. Hof (2005) Extrapolated Center of Mass (XcoM) vs 2D Foot-Support Polygon (PP1.1 PLAYER_HEIGHT_SCALE / PLAYER_WIDTH_SCALE calibrated)
  const legLenM = Math.max(0.85, 0.53 * primaryMarker.heightM * PLAYER_HEIGHT_SCALE);
  const omega0 = Math.sqrt(GRAVITY / legLenM);
  const xcomX =
    primaryMarker.pos.x +
    primaryMarker.comOffsetX +
    (primaryMarker.vel.x + primaryMarker.comVelX) / omega0;
  const xcomZ =
    primaryMarker.pos.z +
    primaryMarker.comOffsetZ +
    (primaryMarker.vel.z + primaryMarker.comVelZ) / omega0;

  const lf = primaryMarker.leftFootWorldPos;
  const rf = primaryMarker.rightFootWorldPos;
  const segX = rf.x - lf.x;
  const segZ = rf.z - lf.z;
  const segLenSq = segX * segX + segZ * segZ;
  let projT = 0.5;
  if (segLenSq > 1e-4) {
    projT = clampCog(((xcomX - lf.x) * segX + (xcomZ - lf.z) * segZ) / segLenSq, 0, 1);
  }
  const closestFootX = lf.x + segX * projT;
  const closestFootZ = lf.z + segZ * projT;
  const distOutsideSpan = Math.hypot(xcomX - closestFootX, xcomZ - closestFootZ);
  const bootSupportHalfWidthM = 0.145 * PLAYER_WIDTH_SCALE * clampCog(primaryMarker.balance + 0.25, 0.55, 1.15);
  const supportMarginM = bootSupportHalfWidthM - distOutsideSpan;
  l3d.markerSupportMarginM2[tIdx] = supportMarginM;

  // 3. Determine committed hip sign (+1 = over-committed along +duelLat, -1 = over-committed along -duelLat)
  const xcomLatShift = (xcomX - primaryMarker.pos.x) * duelLatX + (xcomZ - primaryMarker.pos.z) * duelLatZ;
  const pelvisFwdX = Math.cos(primaryMarker.pelvisYaw);
  const pelvisFwdZ = Math.sin(primaryMarker.pelvisYaw);
  const pelvisLatCommit = pelvisFwdX * duelLatX + pelvisFwdZ * duelLatZ;

  const combinedLatCommit = markerLatVel * 0.62 + xcomLatShift * 1.85 + pelvisLatCommit * 0.48;
  let hipSign: -1 | 0 | 1 = 0;
  if (combinedLatCommit > L3_COMMITTED_HIP_VEL_THRESH_MPS * 0.72) hipSign = 1;
  else if (combinedLatCommit < -L3_COMMITTED_HIP_VEL_THRESH_MPS * 0.72) hipSign = -1;
  l3d.markerCommittedHipSign2[tIdx] = hipSign;

  // 4. Composite marker vulnerability [0..1] (incorporates slideTimer, pushOffTimer & defenderFreezeTimer)
  const mLive = readLiveSkillsZeroGC(primaryMarker);
  const cooldownVuln =
    (primaryMarker.tackleCooldown > 0 ? 0.35 : 0) +
    (primaryMarker.slideTimer > 0 ? 0.55 : 0) +
    (primaryMarker.stumbleTimer > 0 ? 0.45 : 0) +
    (mLive.defenderFreezeTimer > 0 ? 0.40 : 0) +
    (carrier.pushOffTimer > 0 ? carrier.pushOffStrength * 0.18 : 0);
  const marginVuln = clampCog((0.08 * PLAYER_WIDTH_SCALE - supportMarginM) / 0.32, 0, 0.55);
  const speedVuln = clampCog(Math.abs(markerLatVel) / 4.8, 0, 0.38);
  const vul01 = clampCog(marginVuln + speedVuln + cooldownVuln + (1.0 - primaryMarker.balance) * 0.35, 0, 1.0);
  l3d.markerVulnerability01_2[tIdx] = vul01;

  pushCognitiveOverlayZeroGC(
    pipe,
    CognitiveOverlayVfxKind.DUEL_HIP,
    tIdx,
    mSlot,
    primaryMarker.pos.x,
    0.08,
    primaryMarker.pos.z,
    xcomX,
    0.08,
    xcomZ,
    vul01,
    0.12,
    vul01 >= 0.48 ? 0xef4444 : 0xf59e0b
  );

  return true;
}
