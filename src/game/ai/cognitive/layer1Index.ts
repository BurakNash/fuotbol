import { PLAYER_WIDTH_SCALE } from '../../constants';
import { distXZ } from '../../physics';
import {
  getOrCreateRealismRuntime,
  KineticPitchVfxKind,
  pushKineticPitchEventZeroGC,
} from '../../realismRuntime';
import { isPlayerSentOff } from '../../refereeFSM';
import { readLiveSkillsZeroGC } from '../../skills';
import { MatchEngineState, PlayerState, TeamSide } from '../../types';
import { AIBrainRuntime } from '../types';
import { clampCog } from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  L1_MAX_PASS_RANGE_M,
} from './designerTypes';
import {
  computeUnobstructedPassPolygonZeroGC,
  stepLayer1PeripheralHeadScanAnd4DLookaheadZeroGC,
  updateDefenderCoverShadowConesZeroGC,
} from './layer1LanePolygonsAndScan';
import { stepLayer1PitchControlAndRsvZeroGC } from './layer1PitchControlGrid';
import { evaluateLayer1OnBallActionsZeroGC } from './layer1PressBreakEvaluator';

export * from './layer1PitchControlGrid';
export * from './layer1LanePolygonsAndScan';
export * from './layer1HipReadinessAndComposure';
export * from './layer1PressBreakEvaluator';

// MODULE: src/game/ai/cognitive/layer1Index.ts
export function stepLayer1CognitivePipelineZeroGC(
  state: MatchEngineState, brainRt: AIBrainRuntime, pipe: AttackingCognitivePipelineSoA, possessionTeam: TeamSide, dt: number
): void {
  stepLayer1PeripheralHeadScanAnd4DLookaheadZeroGC(state, brainRt, pipe, dt);
  stepLayer1PitchControlAndRsvZeroGC(state, brainRt, pipe, possessionTeam);
  let car: PlayerState | null = null, bestD = 999;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.id === state.ball.ownerId) { car = p; break; }
    if (p.team === possessionTeam && !isPlayerSentOff(state, p.id)) {
      const d = distXZ(p.pos, state.ball.pos);
      if (d < bestD) { bestD = d; car = p; }
    }
  }
  if (car) {
    const maxR = clampCog(38.0 + readLiveSkillsZeroGC(car).effPassingNorm * 18.0, 36.0, L1_MAX_PASS_RANGE_M);
    updateDefenderCoverShadowConesZeroGC(state, pipe, car.pos.x, car.pos.z, car.team);
    computeUnobstructedPassPolygonZeroGC(state, pipe, car.pos.x, car.pos.z, maxR, car.team);
    evaluateLayer1OnBallActionsZeroGC(state, brainRt, pipe, car);
    if (pipe.layer1PressBreak.metronomeComposureActive2[car.team === TeamSide.HOME ? 0 : 1] === 1) {
      pushKineticPitchEventZeroGC(getOrCreateRealismRuntime(state), KineticPitchVfxKind.RESET_RING, car.pos.x, car.pos.z, car.pelvisYaw, 0.92 * PLAYER_WIDTH_SCALE, 0.22, 0x38bdf8);
    }
  }
}
