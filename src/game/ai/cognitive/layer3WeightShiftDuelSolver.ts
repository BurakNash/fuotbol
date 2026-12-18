import {
  computeEffectiveCleatFriction,
  injectCoMPerturbation,
} from '../../biomechanics';
import {
  BALL_RADIUS,
  GOAL_HALF_W,
  MU_CLEAT_BASE,
  PITCH_HALF_L,
  TURF_SURFACE_PROFILES,
} from '../../constants';
import { distXZ, getAttackDir } from '../../physics';
import {
  getOrCreateRealismRuntime,
  getPlayerSlot,
  KineticPitchVfxKind,
  pushKineticPitchEventZeroGC,
  pushVfxEventZeroGC,
  surfaceTurfVfxKind,
  VfxKind,
} from '../../realismRuntime';
import {
  computeExplosiveDribbleSkill01,
  getGiftedSkillRankZeroGC,
  GiftedSkillId,
  readLiveSkillsZeroGC,
  triggerDefenderWeightShiftFreezeZeroGC,
} from '../../skills';
import { MatchEngineState, PlayerState, TeamSide, TurfSurfacePreset } from '../../types';
import { AIBrainRuntime, getPlayerByGlobalSlot } from '../types';
import { computeLayer3IsolationDuelSkillHooksZeroGC } from './designerActions';
import { clampCog, getCanonicalSlot22 } from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  MicroDuelMoveKind,
} from './designerTypes';

// MODULE: src/game/ai/cognitive/layer3WeightShiftDuelSolver.ts

export const L3_SHOULDER_DROP_SEC = 0.14;
export const L3_OUTER_CLEAT_BRAKE_SEC = 0.125;
export const L3_HESITATION_PAUSA_SEC = 0.24;
export const L3_CHOP_BURST_EXIT_SEC = 0.42;

export function step1v1WeightShiftExploitationZeroGC(
  state: MatchEngineState,
  _brainRt: AIBrainRuntime,
  pipe: AttackingCognitivePipelineSoA,
  carrier: PlayerState,
  dt: number
): MicroDuelMoveKind {
  const l3d = pipe.layer3IsolationDuel;
  const tIdx: 0 | 1 = carrier.team === TeamSide.HOME ? 0 : 1;
  const cSlot = getCanonicalSlot22(carrier);

  if (l3d.duelCooldownTimer22[cSlot] > 0 && dt > 0) {
    l3d.duelCooldownTimer22[cSlot] = Math.max(0, l3d.duelCooldownTimer22[cSlot] - dt);
  }

  if (l3d.isolationActive2[tIdx] === 0) {
    l3d.activeDuelMove22[cSlot] = MicroDuelMoveKind.NONE;
    l3d.duelMovePhaseTimer22[cSlot] = 0;
    return MicroDuelMoveKind.NONE;
  }

  const mSlot = l3d.isolatedMarkerSlot2[tIdx];
  const marker = getPlayerByGlobalSlot(state.players, mSlot);
  if (!marker) {
    l3d.activeDuelMove22[cSlot] = MicroDuelMoveKind.NONE;
    return MicroDuelMoveKind.NONE;
  }

  const dir = getAttackDir(carrier.team);
  const oppGoalX = dir * PITCH_HALF_L;
  const toGoalX = oppGoalX - carrier.pos.x;
  const toGoalZ = -carrier.pos.z * 0.35;
  const gLen = Math.hypot(toGoalX, toGoalZ) || 1.0;
  const fwdX = toGoalX / gLen;
  const fwdZ = toGoalZ / gLen;
  const latX = -fwdZ;
  const latZ = fwdX;

  const hooks = computeLayer3IsolationDuelSkillHooksZeroGC(carrier);
  const live = readLiveSkillsZeroGC(carrier);
  const ankleRank = getGiftedSkillRankZeroGC(live, GiftedSkillId.ANKLE_ASSASSIN);
  const phantomRank = getGiftedSkillRankZeroGC(live, GiftedSkillId.PHANTOM_GRAVITY);
  const metroRank = getGiftedSkillRankZeroGC(live, GiftedSkillId.METRONOME_PULSE);
  const realRt = getOrCreateRealismRuntime(state);
  const pRealSlot = getPlayerSlot(carrier);
  const surface = state.surface ?? TurfSurfacePreset.DRY_GRASS;
  const surfProf = TURF_SURFACE_PROFILES[surface] ?? TURF_SURFACE_PROFILES[TurfSurfacePreset.DRY_GRASS];

  let activeMove = l3d.activeDuelMove22[cSlot] as MicroDuelMoveKind;
  let phaseTimer = l3d.duelMovePhaseTimer22[cSlot];

  // Continue active multi-frame feint / brake / chop burst
  if (activeMove !== MicroDuelMoveKind.NONE && phaseTimer > 0) {
    phaseTimer = Math.max(0, phaseTimer - dt);
    l3d.duelMovePhaseTimer22[cSlot] = phaseTimer;

    // Transition from Shoulder-Drop Bait / Hesitation Pausa into Explosive Exit Detonation!
    if (
      (activeMove === MicroDuelMoveKind.SHOULDER_FEINT && phaseTimer <= L3_CHOP_BURST_EXIT_SEC && phaseTimer + dt > L3_CHOP_BURST_EXIT_SEC) ||
      (activeMove === MicroDuelMoveKind.HESITATION_BURST && phaseTimer <= L3_CHOP_BURST_EXIT_SEC && phaseTimer + dt > L3_CHOP_BURST_EXIT_SEC)
    ) {
      const exX = l3d.duelExploitExitXZ44[cSlot * 2];
      const exZ = l3d.duelExploitExitXZ44[cSlot * 2 + 1];
      const exitYaw = Math.atan2(exZ, exX);
      realRt.pelvisWhipLeadYaw[pRealSlot] = exitYaw;
      realRt.pelvisWhipTimer[pRealSlot] = 0.16;
      realRt.sprintLaunchTimer[pRealSlot] = Math.max(realRt.sprintLaunchTimer[pRealSlot], 0.88);
      realRt.crossoverTimer[pRealSlot] = 0.22;

      // Perturb marker's CoM toward the sold bait side while detonating past their weak hip!
      const baitX = l3d.duelBaitDirXZ44[cSlot * 2];
      const baitZ = l3d.duelBaitDirXZ44[cSlot * 2 + 1];
      const gripPenalty = 1.0 / Math.max(0.75, surfProf.cleatGripScale);
      const pertMag = hooks.feintCoMPerturbationMeters * gripPenalty;
      injectCoMPerturbation(marker, baitX * pertMag, baitZ * pertMag);
      if (hooks.defenderFreezeDurationSec > 0) {
        triggerDefenderWeightShiftFreezeZeroGC(state, marker, hooks.defenderFreezeDurationSec);
      }
      // Ankle Assassin Platinum (Synapse Breaker): heavy committed marker stumbles onto turf
      if (ankleRank >= 4 && l3d.markerVulnerability01_2[tIdx] >= 0.52) {
        marker.stumbleTimer = Math.max(marker.stumbleTimer, 0.24);
      }

      pushKineticPitchEventZeroGC(
        realRt,
        KineticPitchVfxKind.AIR_RIBBON,
        carrier.pos.x,
        carrier.pos.z,
        exitYaw,
        1.05,
        0.30,
        0x38bdf8,
        carrier.pos.x + exX * 1.4,
        carrier.pos.z + exZ * 1.4
      );
    }

    if (phaseTimer <= 0) {
      l3d.activeDuelMove22[cSlot] = MicroDuelMoveKind.NONE;
      l3d.duelCooldownTimer22[cSlot] = clampCog(0.85 - live.effAgilityNorm * 0.30, 0.42, 0.90);
    }
    return l3d.activeDuelMove22[cSlot] as MicroDuelMoveKind;
  }

  if (l3d.duelCooldownTimer22[cSlot] > 0) {
    return MicroDuelMoveKind.NONE;
  }

  const dMarker = distXZ(carrier.pos, marker.pos);
  const curSpd = Math.hypot(carrier.vel.x, carrier.vel.z);
  const hipSign = l3d.markerCommittedHipSign2[tIdx];
  const vul = l3d.markerVulnerability01_2[tIdx];
  const touchlineDist = l3d.touchlineProximityM2[tIdx];
  const insideSign = carrier.pos.z >= 0 ? -1.0 : 1.0; // World Z direction cutting inside toward central goal
  const insideLatDot = latX * 0 + latZ * insideSign;
  const cutInsideSign = insideLatDot >= 0 ? 1.0 : -1.0;

  // Choose exploit lateral sign strictly opposite the marker's committed hip (or inside if touchline-pinned)
  let exploitLatSign = hipSign !== 0 ? -hipSign : cutInsideSign;
  if (touchlineDist < 3.6) {
    exploitLatSign = cutInsideSign;
  }

  const baitX = clampCog(fwdX * 0.62 - latX * exploitLatSign * 0.78, -1, 1);
  const baitZ = clampCog(fwdZ * 0.62 - latZ * exploitLatSign * 0.78, -1, 1);
  const bLen = Math.hypot(baitX, baitZ) || 1.0;
  l3d.duelBaitDirXZ44[cSlot * 2] = baitX / bLen;
  l3d.duelBaitDirXZ44[cSlot * 2 + 1] = baitZ / bLen;

  const rawExX = fwdX * 0.78 + latX * exploitLatSign * 0.68;
  const rawExZ = fwdZ * 0.78 + latZ * exploitLatSign * 0.68;
  const eLen = Math.hypot(rawExX, rawExZ) || 1.0;
  l3d.duelExploitExitXZ44[cSlot * 2] = rawExX / eLen;
  l3d.duelExploitExitXZ44[cSlot * 2 + 1] = rawExZ / eLen;

  const dGoal = Math.hypot(oppGoalX - carrier.pos.x, carrier.pos.z);

  // Case 1: High-Speed Side-by-Side Chase -> Zero-Radius Outer-Cleat Brake + Cut Inside!
  const markerSpd = Math.hypot(marker.vel.x, marker.vel.z);
  if (curSpd >= 4.2 && markerSpd >= 4.0 && dMarker <= 2.6 && Math.abs(l3d.markerLateralVelMps2[tIdx]) > 0.55) {
    activeMove = MicroDuelMoveKind.OUTER_CLEAT_BRAKE;
    phaseTimer = L3_OUTER_CLEAT_BRAKE_SEC + L3_CHOP_BURST_EXIT_SEC;
    // Cut sharply inside behind the marker's fly-by momentum
    const chopX = fwdX * 0.58 + latX * cutInsideSign * 0.82;
    const chopZ = fwdZ * 0.58 + latZ * cutInsideSign * 0.82;
    const cLen = Math.hypot(chopX, chopZ) || 1.0;
    l3d.duelExploitExitXZ44[cSlot * 2] = chopX / cLen;
    l3d.duelExploitExitXZ44[cSlot * 2 + 1] = chopZ / cLen;

    const muEff = computeEffectiveCleatFriction(carrier.balance) * surfProf.cleatGripScale;
    const decelKeep = clampCog(0.42 / Math.max(0.85, hooks.outerCleatBrakeSpikeMult * (muEff / MU_CLEAT_BASE)), 0.18, 0.48);
    carrier.vel.x *= decelKeep;
    carrier.vel.z *= decelKeep;
    realRt.outerBrakeTimer[pRealSlot] = L3_OUTER_CLEAT_BRAKE_SEC;
    realRt.poseLockTimer[pRealSlot] = 0.032;

    injectCoMPerturbation(marker, marker.vel.x * 0.045, marker.vel.z * 0.045);
    if (hooks.defenderFreezeDurationSec > 0 || ankleRank >= 2) {
      triggerDefenderWeightShiftFreezeZeroGC(state, marker, Math.max(0.14, hooks.defenderFreezeDurationSec));
    }
    pushVfxEventZeroGC(realRt, surfaceTurfVfxKind(surface), carrier.pos.x, 0.05, carrier.pos.z, carrier.vel.x, 1.2, carrier.vel.z, 0.72);
    pushKineticPitchEventZeroGC(realRt, KineticPitchVfxKind.SKID_DECAL, carrier.pos.x, carrier.pos.z, carrier.pelvisYaw, 0.72, 1.25, 0x3f2e1e);
  } else if (
    dGoal <= 28.5 &&
    dMarker <= 3.4 &&
    exploitLatSign === cutInsideSign &&
    (vul >= 0.36 || hipSign === -cutInsideSign)
  ) {
    // Case 2: Sudden Inside-Boot Chop Cut into Open Shooting Lane
    activeMove = MicroDuelMoveKind.INSIDE_CHOP;
    phaseTimer = L3_CHOP_BURST_EXIT_SEC;
    const shootAimZ = clampCog((carrier.pos.z >= 0 ? -1 : 1) * (GOAL_HALF_W * 0.65), -GOAL_HALF_W + 0.8, GOAL_HALF_W - 0.8);
    const sx = oppGoalX - carrier.pos.x;
    const sz = shootAimZ - carrier.pos.z;
    const sLen = Math.hypot(sx, sz) || 1.0;
    const chopVecX = (sx / sLen) * 0.55 + latX * cutInsideSign * 0.84;
    const chopVecZ = (sz / sLen) * 0.55 + latZ * cutInsideSign * 0.84;
    const cvLen = Math.hypot(chopVecX, chopVecZ) || 1.0;
    l3d.duelExploitExitXZ44[cSlot * 2] = chopVecX / cvLen;
    l3d.duelExploitExitXZ44[cSlot * 2 + 1] = chopVecZ / cvLen;

    const chopYaw = Math.atan2(chopVecZ, chopVecX);
    realRt.crossoverTimer[pRealSlot] = 0.22;
    realRt.pelvisWhipLeadYaw[pRealSlot] = chopYaw;
    realRt.pelvisWhipTimer[pRealSlot] = 0.15;
    injectCoMPerturbation(marker, -latX * cutInsideSign * hooks.feintCoMPerturbationMeters, -latZ * cutInsideSign * hooks.feintCoMPerturbationMeters);
    if (hooks.defenderFreezeDurationSec > 0) {
      triggerDefenderWeightShiftFreezeZeroGC(state, marker, hooks.defenderFreezeDurationSec);
    }
    pushVfxEventZeroGC(realRt, surfaceTurfVfxKind(surface), carrier.pos.x, 0.05, carrier.pos.z, chopVecX * 1.6, 0.8, chopVecZ * 1.6, 0.44);
  } else if (dMarker <= 3.2 && (ankleRank >= 3 || phantomRank >= 3) && touchlineDist >= 4.2) {
    // Case 3: Outside Elastico Byline Slash (Gold/Plat Ankle Assassin or Phantom Gravity)
    activeMove = MicroDuelMoveKind.ELASTICO_SLASH;
    phaseTimer = 0.11 + L3_CHOP_BURST_EXIT_SEC;
    const bylineSign = -cutInsideSign;
    const slashX = fwdX * 0.84 + latX * bylineSign * 0.54;
    const slashZ = fwdZ * 0.84 + latZ * bylineSign * 0.54;
    const slLen = Math.hypot(slashX, slashZ) || 1.0;
    l3d.duelExploitExitXZ44[cSlot * 2] = slashX / slLen;
    l3d.duelExploitExitXZ44[cSlot * 2 + 1] = slashZ / slLen;
    realRt.thoracicCoil[pRealSlot] = clampCog(cutInsideSign * 0.48, -0.58, 0.58);
    injectCoMPerturbation(marker, latX * cutInsideSign * hooks.feintCoMPerturbationMeters * 1.25, latZ * cutInsideSign * hooks.feintCoMPerturbationMeters * 1.25);
    triggerDefenderWeightShiftFreezeZeroGC(state, marker, Math.max(0.15, hooks.defenderFreezeDurationSec));
  } else if (dMarker <= 2.7 && (metroRank >= 2 || computeExplosiveDribbleSkill01(carrier) >= 0.78)) {
    // Case 4: La Croqueta Double-Touch Lateral Escape
    activeMove = MicroDuelMoveKind.LA_CROQUETA;
    phaseTimer = 0.36;
    realRt.crossoverTimer[pRealSlot] = 0.20;
    injectCoMPerturbation(marker, l3d.duelBaitDirXZ44[cSlot * 2] * hooks.feintCoMPerturbationMeters, l3d.duelBaitDirXZ44[cSlot * 2 + 1] * hooks.feintCoMPerturbationMeters);
  } else if (dMarker <= 3.6 && (hipSign !== 0 || vul >= 0.30)) {
    // Case 5: Timed Shoulder-Drop Feint -> Opposite-Hip Burst
    activeMove = MicroDuelMoveKind.SHOULDER_FEINT;
    phaseTimer = L3_SHOULDER_DROP_SEC + L3_CHOP_BURST_EXIT_SEC;
    realRt.thoracicCoil[pRealSlot] = clampCog(-exploitLatSign * 0.42, -0.55, 0.55);
    carrier.centripetalLean = clampCog(-exploitLatSign * 0.24, -0.32, 0.32);
  } else if (dMarker <= 4.3 && curSpd < 3.8) {
    // Case 6: La Pausa Hesitation Hover -> Split-Step Acceleration Detonation
    activeMove = MicroDuelMoveKind.HESITATION_BURST;
    phaseTimer = L3_HESITATION_PAUSA_SEC + L3_CHOP_BURST_EXIT_SEC;
    realRt.microHopTimer[pRealSlot] = 0.05;
  } else {
    // Case 7: Controlled Stalk & Bait Hip Approach
    activeMove = MicroDuelMoveKind.BAIT_HIP;
    phaseTimer = 0.22;
  }

  l3d.activeDuelMove22[cSlot] = activeMove;
  l3d.duelMovePhaseTimer22[cSlot] = phaseTimer;
  return activeMove;
}
