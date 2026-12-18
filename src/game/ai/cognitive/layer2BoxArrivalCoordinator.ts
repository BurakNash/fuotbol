import { GOAL_HALF_W, PENALTY_BOX_DEPTH, PENALTY_SPOT_DISTANCE, PITCH_HALF_L } from '../../constants';
import { getAttackDir } from '../../physics';
import { isPlayerSentOff } from '../../refereeFSM';
import { readLiveSkillsZeroGC } from '../../skills';
import { MatchEngineState, PlayerRole, PlayerState, TeamSide } from '../../types';
import { isPlayerOffside } from '../spatial';
import { AIBrainRuntime, getPlayerByGlobalSlot } from '../types';
import { getCanonicalSlot22, isAllowedInsideOpponentBoxOpenPlayZeroGC } from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  COGNITIVE_PLAYABLE_BOUND_X,
  L2_BOX_D_TRAILER_OFFSET_M,
  L2_BOX_RUN_SLOTS,
} from './designerTypes';

// MODULE: src/game/ai/cognitive/layer2BoxArrivalCoordinator.ts
const _slotCoordsXZ = new Float32Array(8);

export function assignStaggeredPenaltyBoxRunsZeroGC(state: MatchEngineState, brainRt: AIBrainRuntime, pipe: AttackingCognitivePipelineSoA, attackingTeam: TeamSide, carrier: PlayerState | null): void {
  const l2p = pipe.layer2Penetration, tIdx: 0 | 1 = attackingTeam === TeamSide.HOME ? 0 : 1;
  const base4 = tIdx * L2_BOX_RUN_SLOTS, base8 = base4 * 2;
  for (let s = 0; s < L2_BOX_RUN_SLOTS; s++) { l2p.boxSlotAssignee8[base4 + s] = -1; l2p.boxSlotArrivalEta8[base4 + s] = 0; }

  const dir = getAttackDir(attackingTeam), oppGoalX = dir * PITCH_HALF_L;
  const useAnticipatedPassTarget =
    state.ball.ownerId === null &&
    state.ball.lastTouchTeam === attackingTeam &&
    state.ball.targetReceiverId !== null &&
    state.ball.passTarget !== null;
  const bx = useAnticipatedPassTarget
    ? state.ball.passTarget!.x
    : carrier
      ? carrier.pos.x
      : state.ball.pos.x;
  const bz = useAnticipatedPassTarget
    ? state.ball.passTarget!.z
    : carrier
      ? carrier.pos.z
      : state.ball.pos.z;
  const ballAttX = bx * dir, ballDistOpp = (oppGoalX - bx) * dir;
  if (!(ballDistOpp <= PENALTY_BOX_DEPTH + 24.0 || (ballAttX >= 15.0 && Math.abs(bz) >= 13.5))) return;

  const offLineAttX = l2p.dynamicOffsideLineX2[tIdx] * dir, ballSide = bz >= 0 ? 1.0 : -1.0;
  const capDeepAtt = Math.min(COGNITIVE_PLAYABLE_BOUND_X - 1.2, Math.max(ballAttX + 1.5, offLineAttX - 0.38));
  _slotCoordsXZ[0] = Math.min(capDeepAtt, PITCH_HALF_L - 7.5) * dir; _slotCoordsXZ[1] = ballSide * (GOAL_HALF_W * 0.60);
  _slotCoordsXZ[2] = Math.min(capDeepAtt, PITCH_HALF_L - 8.4) * dir; _slotCoordsXZ[3] = -ballSide * (GOAL_HALF_W * 0.86);
  _slotCoordsXZ[4] = Math.min(capDeepAtt, PITCH_HALF_L - 6.2) * dir; _slotCoordsXZ[5] = -ballSide * 1.15;
  _slotCoordsXZ[6] = Math.min(capDeepAtt - 2.0, PITCH_HALF_L - L2_BOX_D_TRAILER_OFFSET_M) * dir; _slotCoordsXZ[7] = ballSide * 2.8;

  const restMask = brainRt.restDefenseLockMask[tIdx];
  let usedMask = 0;

  for (let s = 0; s < L2_BOX_RUN_SLOTS; s++) {
    let tx = _slotCoordsXZ[s * 2];
    const tz = _slotCoordsXZ[s * 2 + 1];
    l2p.boxSlotTargetXZ16[base8 + s * 2] = tx; l2p.boxSlotTargetXZ16[base8 + s * 2 + 1] = tz;

    let bestSlot = -1, bestScore = -999, bestEta = 9.9;
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      if (p.team !== attackingTeam || (carrier && p.id === carrier.id) || p.role === PlayerRole.GK || p.role === PlayerRole.CB) continue;
      if (isPlayerSentOff(state, p.id) || (restMask & (1 << p.index)) !== 0 || (usedMask & (1 << p.index)) !== 0) continue;
      if (isPlayerOffside(p, l2p.dynamicOffsideLineX2[tIdx], brainRt)) continue;

      const canBox = isAllowedInsideOpponentBoxOpenPlayZeroGC(p, state);
      if (s < 3 && !canBox) continue;
      const candTx = s === 3 && canBox && ballDistOpp <= PENALTY_BOX_DEPTH + 5.5 ? Math.min(capDeepAtt - 2.2, PITCH_HALF_L - (PENALTY_SPOT_DISTANCE + 3.5)) * dir : tx;
      const d = Math.hypot(candTx - p.pos.x, tz - p.pos.z);
      if (d > 48.0) continue;

      const live = readLiveSkillsZeroGC(p), eta = live.sprintTauSec + d / Math.max(4.2, live.effTopSpeedMps * 0.95), pSlot = getCanonicalSlot22(p);
      const roleB = s === 0 || s === 2 ? (p.role === PlayerRole.ST ? 0.38 : p.shirtNumber === 10 ? 0.22 : 0.14) : s === 1 ? (p.role === PlayerRole.WG && p.pos.z * ballSide < 0 ? 0.42 : p.role === PlayerRole.ST ? 0.18 : 0.10) : (p.role === PlayerRole.CM ? 0.40 : p.role === PlayerRole.FB ? 0.16 : 0.08);
      const score = roleB + live.effAnticipationNorm * 0.22 + l2p.inMarkerBlindspot01_22[pSlot] * 0.18 - eta * 0.21;
      if (score > bestScore) { bestScore = score; bestSlot = pSlot; bestEta = eta; }
    }

    if (bestSlot >= 0) {
      const chosen = getPlayerByGlobalSlot(state.players, bestSlot);
      if (chosen) {
        usedMask |= 1 << chosen.index;
        if (s === 3 && isAllowedInsideOpponentBoxOpenPlayZeroGC(chosen, state) && ballDistOpp <= PENALTY_BOX_DEPTH + 4.5) {
          tx = Math.min(capDeepAtt - 2.0, PITCH_HALF_L - (PENALTY_SPOT_DISTANCE + 3.2)) * dir;
          l2p.boxSlotTargetXZ16[base8 + s * 2] = tx;
        }
      }
      l2p.boxSlotAssignee8[base4 + s] = bestSlot;
      const nearEta = l2p.boxSlotArrivalEta8[base4] > 0 ? l2p.boxSlotArrivalEta8[base4] : 1.15;
      l2p.boxSlotArrivalEta8[base4 + s] = s === 3 ? Math.max(bestEta, nearEta + 0.38) : bestEta;
    }
  }
}
