import { PITCH_HALF_L, PITCH_HALF_W } from '../constants';
import { clamp, distXZ, evaluatePassLaneBlockPenalty, getAttackDir, wrapAngle } from '../physics';
import { isPlayerSentOff } from '../refereeFSM';
import { computeAthleteYawInertiaIyy } from '../rigidBodySolver';
import { readLiveSkillsZeroGC } from '../skills';
import { MatchEngineState, PlayerRole, PlayerState, TeamSide, Vec3 } from '../types';
import { OpportunityCellSample, sampleOpportunity532ZeroGC } from './opportunitySensing';
import { isDefenderBallWatching } from './spatial';
import {
  AIBrainRuntime,
  AttackingBrainArchetype,
  MAP_ELITES_DEPTHS,
  MAP_ELITES_LANES,
  MAP_ELITES_NICHES,
  OpportunityBrainBuffers,
  getGlobalSlot,
  getPlayerByGlobalSlot,
} from './types';

// ============================================================================
// PRE-ALLOCATED ZERO-GC SCRATCH & NICHE CONSTANTS (PILLAR 2: CREATIVE SYNTHESIS)
// ============================================================================
const NICHE_LANE_CENTERS_Z: readonly number[] = [
  -(PITCH_HALF_W * 0.68),
  -(PITCH_HALF_W * 0.34),
  0.0,
  PITCH_HALF_W * 0.34,
  PITCH_HALF_W * 0.68,
];
const NICHE_DEPTH_OFFSETS_M: readonly number[] = [-9.5, -5.5, -2.4, -0.72]; // Law-11-clamped <= offsideLineX * dir - 0.72

export interface D2EdgeDescriptor {
  dist: number;
  fwdDelta: number;
  absLatDelta: number;
  laneShadow: number;
}

export interface StructuralPassValuation {
  tiv: number;
  lbs: number;
  sgm: number;
  sdi: number;
  efObsoGain: number;
  orientFeasibility: number;
  disguiseGain: number;
  totalCreativeBonus: number;
}

export interface MapElitesThirdManSelection {
  found: boolean;
  nicheIdx: number;
  runnerSlot: number;
  runner: PlayerState | null;
  targetX: number;
  targetZ: number;
  fitness: number;
}

const _d2Scratch: D2EdgeDescriptor = {
  dist: 0,
  fwdDelta: 0,
  absLatDelta: 0,
  laneShadow: 0,
};

const _tivScratch: StructuralPassValuation = {
  tiv: 0,
  lbs: 0,
  sgm: 0,
  sdi: 0,
  efObsoGain: 0,
  orientFeasibility: 0.75,
  disguiseGain: 0,
  totalCreativeBonus: 0,
};

const _mapSelectScratch: MapElitesThirdManSelection = {
  found: false,
  nicheIdx: -1,
  runnerSlot: -1,
  runner: null,
  targetX: 0,
  targetZ: 0,
  fitness: 0,
};

const _oppSampleA: OpportunityCellSample = { ppcf: 0.5, epv: 0, obso: 0, deltaEpv: 0 };
const _oppSampleB: OpportunityCellSample = { ppcf: 0.5, epv: 0, obso: 0, deltaEpv: 0 };
const _vecFromScratch: Vec3 = { x: 0, y: 0, z: 0 };
const _vecToScratch: Vec3 = { x: 0, y: 0, z: 0 };

const _d2Slot = new Int8Array(22);
const _d2Team = new Int8Array(22);
const _d2Dir = new Int8Array(22);
const _d2X = new Float32Array(22);
const _d2Z = new Float32Array(22);
const _d2HomeIdx = new Int8Array(11);
const _d2AwayIdx = new Int8Array(11);

/**
 * 1. Lightweight D2-Invariant Relational Descriptors (TacticAI-inspired, Zero-GC flat Float32Array).
 * Invariant under horizontal reflection (HOME <-> AWAY: x -> -x, dir -> -dir)
 * and vertical touchline reflection (left <-> right flank: z -> -z).
 */
export function updateD2RelationalDescriptorsZeroGC(
  state: MatchEngineState,
  rt: AIBrainRuntime
): void {
  const edges = rt.opportunity.d2EdgeFeatures;
  edges.fill(0);
  const { players } = state;
  const rawN = Math.min(22, players.length);

  let activeCount = 0;
  let homeCount = 0;
  let awayCount = 0;
  for (let i = 0; i < rawN; i++) {
    const p = players[i];
    if (isPlayerSentOff(state, p.id)) continue;
    const slot = getGlobalSlot(p);
    if (slot < 0) continue;
    const idx = activeCount++;
    const isHome = p.team === TeamSide.HOME;
    _d2Slot[idx] = slot;
    _d2Team[idx] = isHome ? 0 : 1;
    _d2Dir[idx] = getAttackDir(p.team);
    _d2X[idx] = p.pos.x;
    _d2Z[idx] = p.pos.z;
    if (isHome && homeCount < 11) _d2HomeIdx[homeCount++] = idx;
    else if (!isHome && awayCount < 11) _d2AwayIdx[awayCount++] = idx;
  }

  for (let i = 0; i < activeCount; i++) {
    const sA = _d2Slot[i];
    const teamA = _d2Team[i];
    const dirA = _d2Dir[i];
    const ax = _d2X[i];
    const az = _d2Z[i];
    const oppArr = teamA === 0 ? _d2AwayIdx : _d2HomeIdx;
    const oppCount = teamA === 0 ? awayCount : homeCount;

    for (let j = 0; j < activeCount; j++) {
      if (i === j) continue;
      const sB = _d2Slot[j];
      const dx = _d2X[j] - ax;
      const dz = _d2Z[j] - az;
      const lenSq = dx * dx + dz * dz;
      const dist = Math.sqrt(lenSq);
      const fwdDelta = dx * dirA;
      const absLatDelta = dz < 0 ? -dz : dz;

      // Compute symmetric opponent shadow pressure along segment pA -> pB
      let shadow = 0;
      if (teamA === _d2Team[j] && lenSq > 1.0 && lenSq < 2704.0) {
        const invLenSq = 1.0 / lenSq;
        for (let m = 0; m < oppCount; m++) {
          const k = oppArr[m];
          const rx = _d2X[k] - ax;
          const rz = _d2Z[k] - az;
          const t = (rx * dx + rz * dz) * invLenSq;
          if (t < 0.08 || t > 0.94) continue;
          const px = rx - dx * t;
          const pz = rz - dz * t;
          const perpSq = px * px + pz * pz;
          if (perpSq < 7.84) {
            shadow += (2.8 - Math.sqrt(perpSq)) * 0.36;
          }
        }
      }

      const base = (sA * 22 + sB) * 4;
      edges[base + 0] = dist;
      edges[base + 1] = fwdDelta;
      edges[base + 2] = absLatDelta;
      edges[base + 3] = shadow < 2.5 ? shadow : 2.5;
    }
  }
}

export function readD2EdgeDescriptorZeroGC(
  opp: Readonly<OpportunityBrainBuffers>,
  slotA: number,
  slotB: number,
  out: D2EdgeDescriptor = _d2Scratch
): D2EdgeDescriptor {
  if (slotA < 0 || slotA >= 22 || slotB < 0 || slotB >= 22) {
    out.dist = 0;
    out.fwdDelta = 0;
    out.absLatDelta = 0;
    out.laneShadow = 0;
    return out;
  }
  const base = (slotA * 22 + slotB) * 4;
  out.dist = opp.d2EdgeFeatures[base + 0];
  out.fwdDelta = opp.d2EdgeFeatures[base + 1];
  out.absLatDelta = opp.d2EdgeFeatures[base + 2];
  out.laneShadow = opp.d2EdgeFeatures[base + 3];
  return out;
}

/**
 * 2. Body-Orientation Pass Feasibility & Disguise (Arbués-Sangüesa et al. + v5.0 I_yy inertia).
 * Couples pelvisYaw, torsoYaw, I_yy rotational inertia, and CreativityBuffers perceptual awareness
 * to score open-body half-turn readiness and disguised no-look passes.
 */
export function evaluateOrientationPassFeasibilityZeroGC(
  passer: PlayerState,
  receiver: PlayerState,
  targetX: number,
  targetZ: number,
  rt: AIBrainRuntime
): { feasibility: number; disguiseGain: number; rotTimeSec: number } {
  const dir = getAttackDir(passer.team);
  const passYaw = Math.atan2(targetZ - passer.pos.z, targetX - passer.pos.x);
  const pelvisErr = Math.abs(wrapAngle(passYaw - passer.pelvisYaw));
  const torsoErr = Math.abs(wrapAngle(passYaw - passer.torsoYaw));

  // Physical rotational alignment time t_rot = sqrt(2 * |delta_psi| * I_yy / tau_max)
  const iyy = computeAthleteYawInertiaIyy(passer.massKg);
  const tauMaxNm = 84.0 * clamp(readLiveSkillsZeroGC(passer).effStrengthRatio, 0.65, 1.0);
  const rotTimeSec = Math.sqrt((2.0 * pelvisErr * iyy) / Math.max(30.0, tauMaxNm));

  // Receiver half-turn (Perfilarse) open-body angle relative to ball & opponent goal
  const oppGoalX = dir * PITCH_HALF_L;
  const recToBallYaw = Math.atan2(passer.pos.z - receiver.pos.z, passer.pos.x - receiver.pos.x);
  const recToGoalYaw = Math.atan2(-receiver.pos.z, oppGoalX - receiver.pos.x);
  const bisectorYaw = Math.atan2(
    Math.sin(recToBallYaw) + Math.sin(recToGoalYaw),
    Math.cos(recToBallYaw) + Math.cos(recToGoalYaw)
  );
  const recHalfTurnErr = Math.abs(wrapAngle(receiver.pelvisYaw - bisectorYaw));
  const recOpenBodyBonus = clamp(1.0 - recHalfTurnErr / (Math.PI * 0.85), 0.15, 1.0);

  // Passer feasibility penalizes extreme >125-deg blind back-heel angles while rewarding scanned half-turns
  const passerSlot = getGlobalSlot(passer);
  const recSlot = getGlobalSlot(receiver);
  const awareness =
    passerSlot >= 0 && recSlot >= 0
      ? rt.creativity.teammateAwareness[passerSlot * 22 + recSlot]
      : 0.45;

  const angleFeas = clamp(1.08 - (pelvisErr / Math.PI) * 0.68 - rotTimeSec * 0.22, 0.18, 1.0);
  const feasibility = clamp(angleFeas * (0.72 + 0.28 * recOpenBodyBonus) * (0.76 + 0.24 * awareness), 0.12, 1.0);

  // Disguised no-look pass gain: pelvis points 24..72 deg away from pass ray while upper-torso/vision scanned target!
  let disguiseGain = 0;
  if (pelvisErr >= 0.42 && pelvisErr <= 1.26 && torsoErr <= 0.78 && awareness >= 0.42) {
    const teamIdx = passer.team === TeamSide.HOME ? 0 : 1;
    const isIllusionist =
      rt.attacking.effectiveArchetype[teamIdx] === 2 || // CREATIVE_ILLUSIONIST
      (passer.team === TeamSide.HOME
        ? rt.homeTactics.attackingBrain === AttackingBrainArchetype.CREATIVE_ILLUSIONIST
        : rt.awayTactics.attackingBrain === AttackingBrainArchetype.CREATIVE_ILLUSIONIST);
    const archMult = isIllusionist ? 1.45 : 1.0;
    disguiseGain = clamp((pelvisErr - 0.35) * 0.22 * archMult * awareness, 0, 0.24);
  }

  return { feasibility, disguiseGain, rotTimeSec };
}

/**
 * Computes deceptive decoy pelvis yaw during La Pausa tempo holds (selling fake flank/recycle angle
 * while keeping I_yy turn cost bounded for the actual disguised release).
 */
export function computeIllusionistDecoyPelvisYawZeroGC(
  carrier: PlayerState,
  intendedTargetX: number,
  intendedTargetZ: number,
  closestDefZ?: number | null
): number {
  const trueYaw = Math.atan2(intendedTargetZ - carrier.pos.z, intendedTargetX - carrier.pos.x);
  const decoySign =
    closestDefZ !== undefined && closestDefZ !== null
      ? closestDefZ >= intendedTargetZ
        ? 1
        : -1
      : intendedTargetZ >= carrier.pos.z
        ? -1
        : 1;
  const rawDecoy = wrapAngle(trueYaw + decoySign * 0.44);
  const relFromCur = wrapAngle(rawDecoy - carrier.pelvisYaw);
  return wrapAngle(carrier.pelvisYaw + Math.max(-0.48, Math.min(0.48, relFromCur)));
}

/**
 * 3. Counterfactual Defender-Pull EF-OBSO / DRSO Evaluator (Zero-GC).
 * Measures how an off-ball run toward (runTargetX, runTargetZ) pulls the nearest opposing defender
 * over a 0.65s horizon and opens central / half-space seam OBSO for teammates.
 */
export function evaluateCounterfactualDefenderPullEfObsoZeroGC(
  runner: PlayerState,
  runTargetX: number,
  runTargetZ: number,
  state: MatchEngineState,
  rt: AIBrainRuntime
): number {
  const dir = getAttackDir(runner.team);
  const { players } = state;

  // Locate nearest active marking defender within 9.5m of runner
  let marker: PlayerState | null = null;
  let minMarkerDist = 9.5;
  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (opp.team === runner.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) {
      continue;
    }
    const d = distXZ(runner.pos, opp.pos);
    if (d < minMarkerDist) {
      minMarkerDist = d;
      marker = opp;
    }
  }
  if (!marker) return 0;

  // Seam coordinate originally guarded by marker (biased toward central Zone-14 / half-space)
  const seamX = clamp(marker.pos.x + dir * 2.2, -PITCH_HALF_L + 4, PITCH_HALF_L - 4);
  const seamZ = marker.pos.z * 0.72;

  // Counterfactual displacement vector of marker tracking runner for 0.65s
  const pullDx = runTargetX - runner.pos.x;
  const pullDz = runTargetZ - runner.pos.z;
  const pullLen = Math.hypot(pullDx, pullDz);
  if (pullLen < 2.0) return 0;

  const markerFollowDist = Math.min(4.2, pullLen * 0.55);
  const newMarkerX = marker.pos.x + (pullDx / pullLen) * markerFollowDist;
  const newMarkerZ = marker.pos.z + (pullDz / pullLen) * markerFollowDist;

  const origDistToSeam = Math.hypot(marker.pos.x - seamX, marker.pos.z - seamZ);
  const newDistToSeam = Math.hypot(newMarkerX - seamX, newMarkerZ - seamZ);
  const seamSeparationGain = newDistToSeam - origDistToSeam;
  if (seamSeparationGain <= 0.35) return 0;

  const seamSample = sampleOpportunity532ZeroGC(seamX, seamZ, runner.team, rt.opportunity, _oppSampleA);
  const centralWeight = 1.0 - clamp(Math.abs(seamZ) / PITCH_HALF_W, 0, 0.75);
  return clamp(seamSeparationGain * 0.045 * (0.35 + seamSample.epv * 1.8) * centralWeight, 0, 0.26);
}

/**
 * 4. Structural Pass Valuation: Tactical Impact Value (TIV = LBS + SGM + SDI) + EF-OBSO + Disguise.
 */
export function evaluateStructuralPassTIVZeroGC(
  carrier: PlayerState,
  receiver: PlayerState,
  targetX: number,
  targetZ: number,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  out: StructuralPassValuation = _tivScratch
): StructuralPassValuation {
  const dir = getAttackDir(carrier.team);
  const teamIdx = carrier.team === TeamSide.HOME ? 0 : 1;
  const opp = rt.opportunity;
  const { players } = state;

  const carrierAttX = carrier.pos.x * dir;
  const targetAttX = targetX * dir;

  // A. Line Bypass Score (LBS): defenders bypassed longitudinally weighted by defensive stratum
  let lbsRaw = 0;
  let defMinX = 999;
  let defMaxX = -999;
  let defSumZ = 0;
  let defCount = 0;

  for (let i = 0; i < players.length; i++) {
    const d = players[i];
    if (d.team === carrier.team || d.role === PlayerRole.GK || isPlayerSentOff(state, d.id)) {
      continue;
    }
    const dAttX = d.pos.x * dir;
    if (dAttX < defMinX) defMinX = dAttX;
    if (dAttX > defMaxX) defMaxX = dAttX;
    defSumZ += d.pos.z;
    defCount++;

    if (targetAttX > carrierAttX + 1.5 && dAttX > carrierAttX - 0.5 && dAttX <= targetAttX + 0.4) {
      const stratumWeight =
        d.role === PlayerRole.CB || d.role === PlayerRole.FB
          ? 0.24
          : d.role === PlayerRole.CM
            ? 0.16
            : 0.09;
      lbsRaw += stratumWeight;
    }
  }
  const lbs = clamp(lbsRaw, 0, 1.0);

  // B. Space Gain Metric (SGM): 532-cell Delta-EPV + OBSO improvement at reception point
  const curCell = sampleOpportunity532ZeroGC(carrier.pos.x, carrier.pos.z, carrier.team, opp, _oppSampleA);
  const recCell = sampleOpportunity532ZeroGC(targetX, targetZ, carrier.team, opp, _oppSampleB);
  const sgm = clamp((recCell.deltaEpv - curCell.deltaEpv) * 1.45 + recCell.obso * 0.9, -0.25, 1.0);

  // C. 1-Second Structural Disruption Index (SDI): lateral centroid pull + vertical line stretch induced in 1.0s
  const defCentroidZ = defCount > 0 ? defSumZ / defCount : 0;
  const lateralSwitchSpan = Math.abs(targetZ - defCentroidZ);
  const pocketBetweenLines =
    defCount >= 4 && targetAttX > defMinX + 3.5 && targetAttX < defMaxX - 2.5 ? 0.28 : 0;
  const sdi = clamp((lateralSwitchSpan / (PITCH_HALF_W * 0.76)) * 0.54 + pocketBetweenLines + lbs * 0.22, 0, 1.0);

  const tivPrior = opp.carTivPrior[teamIdx] || 1.0;
  const tiv = clamp((0.38 * lbs + 0.36 * Math.max(0, sgm) + 0.26 * sdi) * tivPrior, 0, 1.25);

  // D. Counterfactual Defender-Pull EF-OBSO & Orientation Feasibility / No-Look Disguise
  const efObsoGain = evaluateCounterfactualDefenderPullEfObsoZeroGC(
    receiver,
    targetX,
    targetZ,
    state,
    rt
  );
  const orient = evaluateOrientationPassFeasibilityZeroGC(
    carrier,
    receiver,
    targetX,
    targetZ,
    rt
  );

  const recSlot = getGlobalSlot(receiver);
  if (recSlot >= 0) {
    opp.tivScore22[recSlot] = tiv;
    opp.lbsScore22[recSlot] = lbs;
    opp.sgmScore22[recSlot] = sgm;
    opp.sdiScore22[recSlot] = sdi;
    opp.efObsoGain22[recSlot] = efObsoGain;
    opp.orientFeasibility22[recSlot] = orient.feasibility;
    opp.disguiseGain22[recSlot] = orient.disguiseGain;
  }

  out.tiv = tiv;
  out.lbs = lbs;
  out.sgm = sgm;
  out.sdi = sdi;
  out.efObsoGain = efObsoGain;
  out.orientFeasibility = orient.feasibility;
  out.disguiseGain = orient.disguiseGain;
  out.totalCreativeBonus = clamp(
    (tiv * 0.34 + efObsoGain * 0.65 + orient.disguiseGain) * (0.65 + 0.35 * orient.feasibility),
    -0.08,
    0.58
  );
  return out;
}

/**
 * 5. Pre-Allocated Float32Array MAP-Elites Niche Grid (5 Lanes x 4 Depth-Timing Niches = 20 Niches/Team)
 * Diversifies IFAB Law-11-clamped (offsideLineX * dir - 0.72) third-man blind-side runs,
 * decoupling candidate generation from deterministic verification/execution passes.
 */
export function updateMapElitesThirdManNichesZeroGC(
  team: TeamSide,
  state: MatchEngineState,
  rt: AIBrainRuntime
): void {
  const isHome = team === TeamSide.HOME;
  const opp = rt.opportunity;
  const fitGrid = isHome ? opp.mapElitesFitnessHome : opp.mapElitesFitnessAway;
  const xzGrid = isHome ? opp.mapElitesTargetXZHome : opp.mapElitesTargetXZAway;
  const slotGrid = isHome ? opp.mapElitesRunnerSlotHome : opp.mapElitesRunnerSlotAway;

  fitGrid.fill(0);
  slotGrid.fill(-1);

  const dir = getAttackDir(team);
  const offsideLineX = isHome ? rt.awayOffsideLineX : rt.homeOffsideLineX;
  const strictLaw11MaxAttX = clamp(offsideLineX * dir - 0.72, -10.0, PITCH_HALF_L - 2.6);
  const teamIdx = isHome ? 0 : 1;
  const restLockMask = rt.restDefenseLockMask[teamIdx];

  const { players, ball } = state;

  for (let i = 0; i < players.length; i++) {
    const runner = players[i];
    if (
      runner.team !== team ||
      runner.role === PlayerRole.GK ||
      runner.id === ball.ownerId ||
      runner.slideTimer > 0 ||
      runner.stamina < 22 ||
      isPlayerSentOff(state, runner.id)
    ) {
      continue;
    }
    if ((restLockMask & (1 << runner.index)) !== 0) continue;

    const rSlot = getGlobalSlot(runner);
    if (rSlot < 0) continue;

    // Check blind-side bonus when nearest marker is ball-watching
    let blindSideBonus = 0;
    for (let j = 0; j < players.length; j++) {
      const def = players[j];
      if (def.team === team || def.role === PlayerRole.GK || isPlayerSentOff(state, def.id)) continue;
      if (distXZ(runner.pos, def.pos) < 5.8 && isDefenderBallWatching(def, ball.pos)) {
        blindSideBonus = 0.14;
        break;
      }
    }

    for (let lane = 0; lane < MAP_ELITES_LANES; lane++) {
      const laneZ = clamp(NICHE_LANE_CENTERS_Z[lane], -(PITCH_HALF_W - 2.8), PITCH_HALF_W - 2.8);
      if (Math.abs(laneZ - runner.pos.z) > 24.0) continue;

      for (let dIdx = 0; dIdx < MAP_ELITES_DEPTHS; dIdx++) {
        const nicheIdx = lane * MAP_ELITES_DEPTHS + dIdx;
        // Enforce strict IFAB Law 11 ceiling: offsideLineX * dir - 0.72, inside playable pitch bounds
        const rawAttX = offsideLineX * dir + NICHE_DEPTH_OFFSETS_M[dIdx];
        const clampedAttX = clamp(
          Math.min(rawAttX, strictLaw11MaxAttX),
          -(PITCH_HALF_L - 2.8),
          PITCH_HALF_L - 2.8
        );
        const candX = clampedAttX * dir;
        const candZ = laneZ;

        const runDist = Math.hypot(candX - runner.pos.x, candZ - runner.pos.z);
        if (runDist < 3.2 || runDist > 34.0) continue;

        const cell = sampleOpportunity532ZeroGC(candX, candZ, team, opp, _oppSampleA);
        const efPull = evaluateCounterfactualDefenderPullEfObsoZeroGC(
          runner,
          candX,
          candZ,
          state,
          rt
        );
        const fwdProgBonus = clamp(((candX - ball.pos.x) * dir) * 0.011, 0, 0.16);
        const fitness =
          cell.deltaEpv * 1.35 +
          cell.obso * 1.1 +
          efPull * 0.85 +
          blindSideBonus +
          fwdProgBonus -
          runDist * 0.010;

        if (fitness > fitGrid[nicheIdx]) {
          fitGrid[nicheIdx] = fitness;
          xzGrid[nicheIdx * 2] = candX;
          xzGrid[nicheIdx * 2 + 1] = candZ;
          slotGrid[nicheIdx] = rSlot;
        }
      }
    }
  }
}

/**
 * Deterministic verification & selection pass over the MAP-Elites 20-niche archive:
 * Picks the highest-fitness distinct niche whose second-leg wall-to-runner lane is open.
 */
export function selectBestMapElitesThirdManZeroGC(
  carrier: PlayerState,
  wallMate: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  out: MapElitesThirdManSelection = _mapSelectScratch
): MapElitesThirdManSelection {
  out.found = false;
  out.nicheIdx = -1;
  out.runnerSlot = -1;
  out.runner = null;
  out.targetX = 0;
  out.targetZ = 0;
  out.fitness = 0;

  const isHome = carrier.team === TeamSide.HOME;
  const opp = rt.opportunity;
  const fitGrid = isHome ? opp.mapElitesFitnessHome : opp.mapElitesFitnessAway;
  const xzGrid = isHome ? opp.mapElitesTargetXZHome : opp.mapElitesTargetXZAway;
  const slotGrid = isHome ? opp.mapElitesRunnerSlotHome : opp.mapElitesRunnerSlotAway;

  const carrierSlot = getGlobalSlot(carrier);
  const wallSlot = getGlobalSlot(wallMate);
  _vecFromScratch.x = wallMate.pos.x;
  _vecFromScratch.y = 0;
  _vecFromScratch.z = wallMate.pos.z;

  let bestVerifiedScore = 0.05;
  for (let n = 0; n < MAP_ELITES_NICHES; n++) {
    const rSlot = slotGrid[n];
    if (rSlot < 0 || rSlot === carrierSlot || rSlot === wallSlot) continue;
    const rawFit = fitGrid[n];
    if (rawFit <= 0.04) continue;

    const tx = xzGrid[n * 2];
    const tz = xzGrid[n * 2 + 1];
    const dWallToTarget = Math.hypot(tx - wallMate.pos.x, tz - wallMate.pos.z);
    if (dWallToTarget < 5.5 || dWallToTarget > 36.0) continue;

    _vecToScratch.x = tx;
    _vecToScratch.y = 0;
    _vecToScratch.z = tz;
    const { penalty } = evaluatePassLaneBlockPenalty(
      _vecFromScratch,
      _vecToScratch,
      carrier.team,
      state.players
    );
    if (penalty >= 1.75) continue;

    const verifiedScore = rawFit - penalty * 0.12;
    if (verifiedScore > bestVerifiedScore) {
      const runner = getPlayerByGlobalSlot(state.players, rSlot);
      if (runner) {
        bestVerifiedScore = verifiedScore;
        out.found = true;
        out.nicheIdx = n;
        out.runnerSlot = rSlot;
        out.runner = runner;
        out.targetX = tx;
        out.targetZ = tz;
        out.fitness = verifiedScore;
      }
    }
  }

  return out;
}

/**
 * 10Hz Creative Synthesis Refresh: updates D2 relational descriptors and MAP-Elites third-man archive.
 */
export function stepCreativeSynthesis10HzZeroGC(
  state: MatchEngineState,
  rt: AIBrainRuntime,
  possessionTeam: TeamSide
): void {
  updateD2RelationalDescriptorsZeroGC(state, rt);
  updateMapElitesThirdManNichesZeroGC(possessionTeam, state, rt);
}
