import { distXZ, getAttackDir } from '../../physics';
import { isPlayerSentOff } from '../../refereeFSM';
import { ActionType, MatchEngineState, PlayerAnimAction, PlayerRole, PlayerState, TeamSide } from '../../types';
import { computeOffsideLineX, isDefenderBallWatching, sampleXT } from '../spatial';
import { AIBrainRuntime, getPlayerByGlobalSlot } from '../types';
import { clampCog, getCanonicalSlot22, wrapAnglePiFast } from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  COGNITIVE_CORRIDOR_HALF_SPACE_Z,
  COGNITIVE_CORRIDOR_WING_Z,
  COGNITIVE_PLAYABLE_BOUND_X,
  COGNITIVE_PLAYABLE_BOUND_Z,
  COGNITIVE_PLAYER_SLOTS,
  L2_GAZE_AWAY_QUANTUM_WINDOW_SEC,
  L2_MIN_EXPLOITABLE_SEAM_WIDTH_M,
} from './designerTypes';
import { sampleLayer2BusRsvZeroGC } from './layer2SupportGeometry';

// MODULE: src/game/ai/cognitive/layer2BlindspotSeamScanner.ts
const _prevDefGaze22 = new Float32Array(COGNITIVE_PLAYER_SLOTS);
const _defGazeAngVel22 = new Float32Array(COGNITIVE_PLAYER_SLOTS);
const _backlineSlots = new Int8Array(8);
const _backlineZ = new Float32Array(8);
const _backlineX = new Float32Array(8);

export function scanDefensiveSeamsAndBlindspotsZeroGC(state: MatchEngineState, brainRt: AIBrainRuntime, pipe: AttackingCognitivePipelineSoA, attackingTeam: TeamSide, carrier: PlayerState | null, dt: number): void {
  const l2p = pipe.layer2Penetration, l2s = pipe.layer2Structure;
  const tIdx: 0 | 1 = attackingTeam === TeamSide.HOME ? 0 : 1, dir = getAttackDir(attackingTeam);

  const offLineX = computeOffsideLineX(attackingTeam, state.players, state.ball.pos.x);
  l2p.dynamicOffsideLineX2[tIdx] = offLineX;
  if (attackingTeam === TeamSide.HOME) brainRt.awayOffsideLineX = offLineX; else brainRt.homeOffsideLineX = offLineX;

  let backswing01 = 0;
  if (carrier) {
    if (carrier.kickTimer > 0) backswing01 = clampCog(1.0 - carrier.kickTimer / 0.24, 0.15, 1.0);
    else if ((carrier.animAction === PlayerAnimAction.PASS_LOW || carrier.animAction === PlayerAnimAction.PASS_LOB || carrier.animAction === PlayerAnimAction.SHOOT) && carrier.animDuration > 0.02) {
      backswing01 = clampCog(1.0 - carrier.animTimer / carrier.animDuration, 0.1, 1.0);
    } else if (state.chargeIndicator.activeAction !== null && carrier.id === state.controlledPlayerId && (state.chargeIndicator.activeAction === ActionType.THROUGH_BALL || state.chargeIndicator.activeAction === ActionType.LOB_PASS || state.chargeIndicator.activeAction === ActionType.LOW_PASS)) {
      backswing01 = clampCog(state.chargeIndicator.power * 0.88, 0.12, 0.88);
    } else if (Math.abs(Math.sin(carrier.stridePhase)) < 0.24 && Math.hypot(carrier.vel.x, carrier.vel.z) > 1.2) backswing01 = 0.22;
  }
  l2p.passerBackswingPhase01_2[tIdx] = backswing01;

  let blCount = 0;
  const lineAttX = offLineX * dir;
  for (let i = 0; i < state.players.length; i++) {
    const opp = state.players[i];
    if (opp.team === attackingTeam || isPlayerSentOff(state, opp.id)) continue;
    const oSlot = getCanonicalSlot22(opp);
    const gazeYaw = wrapAnglePiFast(opp.pelvisYaw + opp.torsoYaw + opp.headYaw);
    if (dt > 1e-4) _defGazeAngVel22[oSlot] = wrapAnglePiFast(gazeYaw - _prevDefGaze22[oSlot]) / dt;
    _prevDefGaze22[oSlot] = gazeYaw; l2p.defenderGazeYaw22[oSlot] = gazeYaw;

    if (opp.role !== PlayerRole.GK && Math.abs(opp.pos.x * dir - lineAttX) <= 8.5 && blCount < 8) {
      const effZ = opp.pos.z + l2s.defenderAggroPullXZ44[oSlot * 2 + 1], effX = opp.pos.x + l2s.defenderAggroPullXZ44[oSlot * 2];
      let pos = blCount;
      while (pos > 0 && effZ < _backlineZ[pos - 1]) {
        _backlineZ[pos] = _backlineZ[pos - 1]; _backlineX[pos] = _backlineX[pos - 1]; _backlineSlots[pos] = _backlineSlots[pos - 1]; pos--;
      }
      _backlineZ[pos] = effZ; _backlineX[pos] = effX; _backlineSlots[pos] = oSlot; blCount++;
    }
  }

  let bestSeamScore = -1, bestSeamX = clampCog((lineAttX + 5.2) * dir, -COGNITIVE_PLAYABLE_BOUND_X, COGNITIVE_PLAYABLE_BOUND_X), bestSeamZ = 0, bestSeamW = 0;
  for (let k = 0; k < blCount - 1; k++) {
    const gapW = _backlineZ[k + 1] - _backlineZ[k];
    if (gapW < L2_MIN_EXPLOITABLE_SEAM_WIDTH_M) continue;
    const midZ = 0.5 * (_backlineZ[k] + _backlineZ[k + 1]);
    if (Math.abs(midZ) > COGNITIVE_PLAYABLE_BOUND_Z - 2.2) continue;
    const midX = clampCog((0.5 * (_backlineX[k] + _backlineX[k + 1]) * dir + 5.8) * dir, -COGNITIVE_PLAYABLE_BOUND_X, COGNITIVE_PLAYABLE_BOUND_X);
    const defL = getPlayerByGlobalSlot(state.players, _backlineSlots[k]), defR = getPlayerByGlobalSlot(state.players, _backlineSlots[k + 1]);
    const bwBonus = (defL && isDefenderBallWatching(defL, state.ball.pos) ? 0.08 : 0) + (defR && isDefenderBallWatching(defR, state.ball.pos) ? 0.08 : 0);
    const hsBonus = Math.abs(midZ) >= COGNITIVE_CORRIDOR_HALF_SPACE_Z * 0.6 && Math.abs(midZ) <= COGNITIVE_CORRIDOR_WING_Z ? 0.09 : 0;
    const seamScore = (gapW / 11.5) * 0.42 + sampleLayer2BusRsvZeroGC(midX, midZ, attackingTeam, pipe) * 1.45 + sampleXT(midX, midZ, attackingTeam) * 0.68 + bwBonus + hsBonus + (1.0 - clampCog(Math.abs(midZ) / COGNITIVE_PLAYABLE_BOUND_Z, 0, 0.55)) * 0.12;
    if (seamScore > bestSeamScore) { bestSeamScore = seamScore; bestSeamX = midX; bestSeamZ = midZ; bestSeamW = gapW; }
  }
  l2p.bestSeamCenterXZ4[tIdx * 2] = bestSeamX; l2p.bestSeamCenterXZ4[tIdx * 2 + 1] = bestSeamZ; l2p.bestSeamWidthM2[tIdx] = bestSeamW;
  if (bestSeamW >= L2_MIN_EXPLOITABLE_SEAM_WIDTH_M) {
    brainRt.attacking.bestSeamX[tIdx] = bestSeamX; brainRt.attacking.bestSeamZ[tIdx] = bestSeamZ;
    brainRt.attacking.bestSeamWidth[tIdx] = Math.max(brainRt.attacking.bestSeamWidth[tIdx], bestSeamW);
  }

  for (let i = 0; i < state.players.length; i++) {
    const att = state.players[i];
    if (att.team !== attackingTeam || att.role === PlayerRole.GK || isPlayerSentOff(state, att.id)) continue;
    const aSlot = getCanonicalSlot22(att);
    if (carrier && att.id === carrier.id) { l2p.inMarkerBlindspot01_22[aSlot] = 0; l2p.gazeAwayDurationSec22[aSlot] = 0; continue; }
    let nearestOpp: PlayerState | null = null, minD = 14.2;
    for (let j = 0; j < state.players.length; j++) {
      const opp = state.players[j];
      if (opp.team === attackingTeam || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
      const d = distXZ(att.pos, opp.pos);
      if (d < minD) { minD = d; nearestOpp = opp; }
    }
    if (!nearestOpp) {
      l2p.inMarkerBlindspot01_22[aSlot] = 0.68;
      if (dt > 0) l2p.gazeAwayDurationSec22[aSlot] = Math.min(3.0, l2p.gazeAwayDurationSec22[aSlot] + dt);
      continue;
    }
    const oSlot = getCanonicalSlot22(nearestOpp), gaze = l2p.defenderGazeYaw22[oSlot];
    const toX = (att.pos.x - nearestOpp.pos.x) / Math.max(0.2, minD), toZ = (att.pos.z - nearestOpp.pos.z) / Math.max(0.2, minD);
    const gazeCos = toX * Math.cos(gaze) + toZ * Math.sin(gaze);
    const pelvisCos = toX * Math.cos(nearestOpp.pelvisYaw) + toZ * Math.sin(nearestOpp.pelvisYaw);
    if (gazeCos < 0.22 || (Math.abs(_defGazeAngVel22[oSlot]) > 1.4 && isDefenderBallWatching(nearestOpp, state.ball.pos))) {
      l2p.gazeAwayDurationSec22[aSlot] = Math.min(3.0, l2p.gazeAwayDurationSec22[aSlot] + Math.max(dt, 0.008));
    } else {
      l2p.gazeAwayDurationSec22[aSlot] = Math.max(0, l2p.gazeAwayDurationSec22[aSlot] - Math.max(dt, 0.008) * 2.5);
    }
    l2p.inMarkerBlindspot01_22[aSlot] = clampCog(0.55 * clampCog((0.25 - gazeCos) / 1.15, 0, 1) + 0.25 * clampCog((0.15 - pelvisCos) / 1.0, 0, 1) + (l2p.gazeAwayDurationSec22[aSlot] >= L2_GAZE_AWAY_QUANTUM_WINDOW_SEC ? 0.22 : 0), 0, 1);
  }
}
