import { DIFFICULTY_CONFIGS, GOAL_HALF_W, PENALTY_BOX_DEPTH, PENALTY_BOX_WIDTH, PITCH_HALF_L, PITCH_HALF_W } from '../constants';
import {
  clamp,
  distXZ,
  evaluatePassLaneBlockPenalty,
  getAttackDir,
  wrapAngle,
} from '../physics';
import { isPlayerSentOff } from '../refereeFSM';
import {
  computeExplosiveDribbleSkill01,
  getOrCreateSkillsRuntime,
  getSkillSlot22,
  readLiveSkillsZeroGC,
} from '../skills';
import { measureForwardDribbleSpaceZeroGC } from '../touchPhysics';
import {
  ActionType,
  MatchEngineState,
  MatchPhase,
  PlayerRole,
  PlayerState,
  TacticalIntent,
  TeamSide,
  Vec3,
} from '../types';
import {
  computeNormalizedPacking,
  computeOffsideLineX,
  evaluatePitchControlAt,
  isPlayerOffside,
  sampleCachedPPCF,
  sampleXT,
} from './spatial';
import {
  BuildUpStyle,
  FCIQFocus,
  FCIQRole,
  ScoringPurposeMode,
  getRoleFamiliarityBonus,
} from './types';
import type { AIBrainRuntime, CreativityBuffers } from './types';
import {
  getAttackingWeightsZeroGC,
  shouldPasserAttemptSlightlyOffsideRunnerZeroGC,
} from './attacking';
import type { AttackingWeights } from './attacking';
import { computeStrideTouchSyncGainZeroGC } from './actingBrain';
import {
  computeIllusionistDecoyPelvisYawZeroGC,
  evaluateStructuralPassTIVZeroGC,
  selectBestMapElitesThirdManZeroGC,
} from './creativeSynthesis';

export enum CreativeHypothesis {
  CARRY_SHIELD = 0,
  PROGRESSIVE_LINE_BREAK = 1,
  TWO_STEP_THIRD_MAN_BOUNCE = 2,
  WEAK_SIDE_SWITCH = 3,
  LA_PAUSA_BAIT = 4,
  PRESS_ESCAPE_FEINT = 5,
  RECYCLE_PIVOT = 6,
}

export enum OffBallManeuver {
  POSITIONAL_HOLD = 0,
  RONDO_TRIANGLE_SUPPORT = 1,
  CHECK_TO_FEET = 2,
  FAKE_CHECK_SPIN_BEHIND = 3,
  SHADOW_STEP_OUT = 4,
  FIVE_LANE_ROTATION = 5,
  CURVED_ONSIDE_THIRD_MAN = 6,
}

export interface CreativeCarrierDecision {
  hypothesis: CreativeHypothesis;
  shouldExecutePass: boolean;
  action: ActionType | null;
  targetMate: PlayerState | null;
  aimX: number;
  aimZ: number;
  power: number;
  dribbleAngle: number;
  desiredSpeedScale: number;
  wantSprint: boolean;
  desiredPelvisYaw: number;
  hasDecoyPelvis: boolean;
  score: number;
  isTwoStepWallBounce: boolean;
  thirdManRunner: PlayerState | null;
  thirdManTargetX: number;
  thirdManTargetZ: number;
  isWallOneTouchLayoff: boolean;
  bypassComposure: boolean;
}

export interface OffBallCreativeResult {
  applied: boolean;
  wantSprint: boolean;
  intent: TacticalIntent;
  candidateForCall: boolean;
  desiredPelvisYaw?: number;
  maneuver: OffBallManeuver;
}

interface ArchetypeCreativityProfile {
  visionWeight: number;
  pausaAffinity: number;
  pressResistance: number;
  switchVision: number;
  associativeDrive: number;
  riskTolerance: number;
}

interface InternalCreativitySidecar {
  lastClockSeconds: number;
  lastHalf: 1 | 2;
  prevPhase: MatchPhase;
  perceptualAccum: number;
  laPausaCooldowns: Float32Array;
  checkSpinTimers: Float32Array;
  checkSpinPhases: Int8Array;
  lobSwitchCooldown: Float32Array;
}

const SIDECAR_MAP = new WeakMap<MatchEngineState, InternalCreativitySidecar>();

function getOrCreateSidecar(state: MatchEngineState): InternalCreativitySidecar {
  let sc = SIDECAR_MAP.get(state);
  if (!sc) {
    sc = {
      lastClockSeconds: state.stats.halfClockSeconds,
      lastHalf: state.stats.half,
      prevPhase: state.phase,
      perceptualAccum: 0.068,
      laPausaCooldowns: new Float32Array(22),
      checkSpinTimers: new Float32Array(22),
      checkSpinPhases: new Int8Array(22),
      lobSwitchCooldown: new Float32Array(2),
    };
    SIDECAR_MAP.set(state, sc);
  }
  const clockReset = state.stats.halfClockSeconds < sc.lastClockSeconds - 0.0001;
  const halfChanged = state.stats.half !== sc.lastHalf;
  const phaseEnteredLive = sc.prevPhase !== MatchPhase.LIVE && state.phase === MatchPhase.LIVE;
  if (state.phase !== MatchPhase.LIVE || phaseEnteredLive || halfChanged || clockReset) {
    sc.perceptualAccum = 0.068;
    sc.laPausaCooldowns.fill(0);
    sc.checkSpinTimers.fill(0);
    sc.checkSpinPhases.fill(0);
    sc.lobSwitchCooldown.fill(0);
  }
  sc.lastClockSeconds = state.stats.halfClockSeconds;
  sc.lastHalf = state.stats.half;
  sc.prevPhase = state.phase;
  return sc;
}

const FIVE_LANE_CENTERS_Z = [
  -(PITCH_HALF_W * 0.84),
  -(PITCH_HALF_W * 0.41),
  0.0,
  PITCH_HALF_W * 0.41,
  PITCH_HALF_W * 0.84,
] as const;

const _scratchArch: ArchetypeCreativityProfile = {
  visionWeight: 0.85,
  pausaAffinity: 0.65,
  pressResistance: 0.75,
  switchVision: 0.70,
  associativeDrive: 0.75,
  riskTolerance: 0.65,
};

const _scratchAtkW: AttackingWeights = {
  verticality: 1.0,
  probePatience: 1.0,
  pausaBias: 1.0,
  switchBias: 1.0,
  cutbackBias: 1.0,
  dribbleAggression: 1.0,
  shotHunger: 1.0,
  rushIntensity: 1.0,
  composureScale: 1.0,
};

const _scratchDecision: CreativeCarrierDecision = {
  hypothesis: CreativeHypothesis.CARRY_SHIELD,
  shouldExecutePass: false,
  action: null,
  targetMate: null,
  aimX: 1,
  aimZ: 0,
  power: 0.5,
  dribbleAngle: 0,
  desiredSpeedScale: 1.0,
  wantSprint: false,
  desiredPelvisYaw: 0,
  hasDecoyPelvis: false,
  score: 0.35,
  isTwoStepWallBounce: false,
  thirdManRunner: null,
  thirdManTargetX: 0,
  thirdManTargetZ: 0,
  isWallOneTouchLayoff: false,
  bypassComposure: false,
};

const _scratchOffBall: OffBallCreativeResult = {
  applied: false,
  wantSprint: false,
  intent: TacticalIntent.POSITIONAL,
  candidateForCall: false,
  desiredPelvisYaw: undefined,
  maneuver: OffBallManeuver.POSITIONAL_HOLD,
};

const _scratchPtA: Vec3 = { x: 0, y: 0, z: 0 };
const _scratchPtB: Vec3 = { x: 0, y: 0, z: 0 };
const _scratchFutureCarrier: Vec3 = { x: 0, y: 0, z: 0 };
const _scratchOneTwoVec = { dirX: 1, dirZ: 0 };
const _candidateUsed = new Uint8Array(22);
const _corridorAngles = new Float64Array(9);
const _cachedMatePComplete = new Float64Array(22);
const _cachedMateLanePen = new Float64Array(22);
const _cachedMateValid = new Uint8Array(22);

function findPlayerByIdZeroGC(
  players: readonly PlayerState[],
  id: string | null
): PlayerState | null {
  if (!id) return null;
  for (let i = 0; i < players.length; i++) {
    if (players[i].id === id) return players[i];
  }
  return null;
}

export function getSlot22(p: PlayerState): number {
  const base = p.team === TeamSide.HOME ? 0 : 11;
  const idx = p.index >= 0 && p.index <= 10 ? p.index : clamp(p.shirtNumber - 1, 0, 10);
  return clamp(base + idx, 0, 21);
}

export function angleToSector8(angleRad: number): number {
  const wrapped = wrapAngle(angleRad);
  const octant = Math.round(wrapped / (Math.PI * 0.25));
  return ((octant % 8) + 8) % 8;
}

function evaluatePredictedLaneBlockPenalty(
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
  passerTeam: TeamSide,
  players: readonly PlayerState[],
  horizonSec: number
): number {
  const segX = toX - fromX;
  const segZ = toZ - fromZ;
  const segLenSq = segX * segX + segZ * segZ;
  if (segLenSq < 1.0) return 0;

  let penalty = 0;
  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (opp.team === passerTeam) continue;
    const ox = opp.pos.x + opp.vel.x * horizonSec;
    const oz = opp.pos.z + opp.vel.z * horizonSec;
    const relX = ox - fromX;
    const relZ = oz - fromZ;
    const t = (relX * segX + relZ * segZ) / segLenSq;
    if (t < 0.08 || t > 0.95) continue;
    const perpDist = Math.hypot(ox - (fromX + segX * t), oz - (fromZ + segZ * t));
    if (perpDist < 2.65) {
      penalty += (2.65 - perpDist) * 7.6;
    }
  }
  return penalty;
}

export function computeDynamicEPV(
  worldX: number,
  worldZ: number,
  team: TeamSide,
  ppcf: number
): number {
  const dir = getAttackDir(team);
  const attX = worldX * dir;
  const absZ = Math.abs(worldZ);
  const xt = sampleXT(worldX, worldZ, team);
  const boxEdgeAttX = PITCH_HALF_L - PENALTY_BOX_DEPTH;
  const zone14Bonus =
    attX > boxEdgeAttX - 18.5 && attX < boxEdgeAttX + 2.5 && absZ < 13.5
      ? 0.028 * (1.0 - absZ / 14.0)
      : 0;
  const halfSpaceBonus =
    attX > 10.0 && attX < boxEdgeAttX + 8.0 && absZ >= 8.5 && absZ <= 22.5 ? 0.016 : 0;
  return xt + ppcf * 0.055 + zone14Bonus + halfSpaceBonus;
}

function computeArchetypeCreativityProfile(
  p: PlayerState,
  rt: AIBrainRuntime,
  effPassPrecision: number,
  out: ArchetypeCreativityProfile
): ArchetypeCreativityProfile {
  const tac = p.team === TeamSide.HOME ? rt.homeTactics : rt.awayTactics;
  const roleAssign = tac.rolesByShirt[p.shirtNumber];
  const famBonus = roleAssign ? getRoleFamiliarityBonus(roleAssign.familiarity) : 1.0;
  const role = roleAssign ? roleAssign.role : FCIQRole.BOX_TO_BOX;
  const focus = roleAssign ? roleAssign.focus : FCIQFocus.BALANCED;

  const live = readLiveSkillsZeroGC(p);
  const agilityNorm = clamp(0.45 * clamp((86 - p.massKg) / 16.0, 0, 1) + 0.55 * live.effAgilityNorm, 0, 1.15);
  const passNorm = clamp((p.passPower - 0.78) / 0.20, 0, 1);
  const spatialIqDelta = (live.effSpatialIqNorm - 0.5) * 0.26;

  let vision = 0.72 + passNorm * 0.24 + spatialIqDelta + (live.pass4DThreading > 0 ? 0.12 : live.passReverseMagnus > 0 ? 0.07 : 0);
  let pausa = 0.48 + passNorm * 0.25 + agilityNorm * 0.12 + live.pressResistMode * 0.04 + (live.aggroGravityMult - 1.0) * 0.22;
  let pressRes = 0.58 + agilityNorm * 0.22 + p.strength * 0.18 + live.pressResistMode * 0.065;
  let swVision = 0.52 + passNorm * 0.34 + spatialIqDelta * 0.9 + (live.passReverseMagnus > 0 ? 0.08 : 0);
  let assoc = 0.62 + passNorm * 0.18 + agilityNorm * 0.14 + (live.aggroGravityMult - 1.0) * 0.25;
  let risk = 0.55;

  switch (role) {
    case FCIQRole.DEEP_LYING_PLAYMAKER:
      vision += 0.18;
      pausa += 0.26;
      pressRes += 0.16;
      swVision += 0.28;
      assoc += 0.14;
      risk = 0.52;
      break;
    case FCIQRole.PLAYMAKER:
    case FCIQRole.WIDE_PLAYMAKER:
      vision += 0.22;
      pausa += 0.28;
      pressRes += 0.14;
      swVision += 0.22;
      assoc += 0.22;
      risk = 0.74;
      break;
    case FCIQRole.HALF_WINGER:
    case FCIQRole.BOX_TO_BOX:
      vision += 0.12;
      pausa += 0.14;
      pressRes += 0.12;
      assoc += 0.24;
      risk = 0.66;
      break;
    case FCIQRole.FALSE_9:
      vision += 0.20;
      pausa += 0.24;
      assoc += 0.28;
      risk = 0.72;
      break;
    case FCIQRole.INSIDE_FORWARD:
    case FCIQRole.WINGER:
      pausa += 0.12;
      pressRes += 0.16;
      assoc += 0.20;
      risk = 0.70;
      break;
    case FCIQRole.ATTACKING_WINGBACK:
    case FCIQRole.INVERTED_WINGBACK:
    case FCIQRole.WINGBACK:
      swVision += 0.14;
      assoc += 0.20;
      risk = 0.60;
      break;
    case FCIQRole.BALL_PLAYING_DEFENDER:
      vision += 0.12;
      pausa += 0.10;
      swVision += 0.24;
      risk = 0.44;
      break;
    default:
      risk = 0.46;
      break;
  }

  if (focus === FCIQFocus.ROAMING || focus === FCIQFocus.BUILD_UP) {
    vision += 0.06;
    pausa += 0.08;
  } else if (focus === FCIQFocus.ATTACK) {
    risk += 0.08;
    assoc += 0.06;
  } else if (focus === FCIQFocus.DEFEND) {
    risk -= 0.10;
  }

  if (tac.buildUp === BuildUpStyle.SHORT_PASSING) {
    pausa += 0.10;
    assoc += 0.12;
    risk -= 0.04;
  } else if (tac.buildUp === BuildUpStyle.COUNTER) {
    swVision += 0.10;
    risk += 0.10;
    pausa -= 0.08;
  }

  const passVisionScale = 0.84 + effPassPrecision * 0.28;
  out.visionWeight = clamp(vision * famBonus * passVisionScale, 0.50, 1.22);
  out.pausaAffinity = clamp(pausa * famBonus, 0.25, 1.05);
  out.pressResistance = clamp(pressRes * famBonus, 0.45, 1.08);
  out.switchVision = clamp(swVision * famBonus * passVisionScale, 0.40, 1.20);
  out.associativeDrive = clamp(assoc * famBonus, 0.45, 1.12);
  out.riskTolerance = clamp(risk, 0.28, 0.88);
  return out;
}

const _percSlot22 = new Int32Array(22);
const _percSentOff22 = new Uint8Array(22);
const _percTeam22 = new Uint8Array(22);
const _percX22 = new Float32Array(22);
const _percZ22 = new Float32Array(22);
const _percCall22 = new Uint8Array(22);

export function stepPerceptualAwarenessDecimatedZeroGC(
  state: MatchEngineState,
  rt: AIBrainRuntime,
  dt: number
): void {
  if (dt <= 0) return;
  const sc = getOrCreateSidecar(state);
  sc.perceptualAccum += dt;
  if (sc.perceptualAccum >= 0.050) {
    const stepDt = sc.perceptualAccum;
    sc.perceptualAccum = 0;
    stepPerceptualAwareness(state, rt, stepDt);
  }
}

export function stepPerceptualAwareness(
  state: MatchEngineState,
  rt: AIBrainRuntime,
  dt: number
): void {
  if (dt <= 0) return;
  const buf: CreativityBuffers = rt.creativity;
  const sc = getOrCreateSidecar(state);
  const { players, ball } = state;

  const sectorDecay = Math.exp(-0.26 * dt);
  const mateDecay = Math.exp(-0.28 * dt);

  for (let t = 0; t < 2; t++) {
    if (sc.lobSwitchCooldown[t] > 0) sc.lobSwitchCooldown[t] = Math.max(0, sc.lobSwitchCooldown[t] - dt);
  }
  for (let i = 0; i < 22; i++) {
    if (sc.laPausaCooldowns[i] > 0) sc.laPausaCooldowns[i] = Math.max(0, sc.laPausaCooldowns[i] - dt);
    if (sc.checkSpinTimers[i] > 0) {
      sc.checkSpinTimers[i] = Math.max(0, sc.checkSpinTimers[i] - dt);
      if (sc.checkSpinTimers[i] === 0) sc.checkSpinPhases[i] = 0;
    }
    if (buf.feintTimers[i] > 0) buf.feintTimers[i] = Math.max(0, buf.feintTimers[i] - dt);
  }

  const nPlayers = Math.min(22, players.length);
  for (let i = 0; i < nPlayers; i++) {
    const pl = players[i];
    _percSlot22[i] = getSlot22(pl);
    _percSentOff22[i] = isPlayerSentOff(state, pl.id) ? 1 : 0;
    _percTeam22[i] = pl.team === TeamSide.HOME ? 0 : 1;
    _percX22[i] = pl.pos.x;
    _percZ22[i] = pl.pos.z;
    _percCall22[i] = pl.callForBallTimer > 0 ? 1 : 0;
  }

  for (let i = 0; i < nPlayers; i++) {
    const p = players[i];
    const slot = _percSlot22[i];
    const baseSectorIdx = slot * 8;
    const baseMateIdx = slot * 22;

    if (_percSentOff22[i] === 1) {
      buf.scanFreshness.fill(0, baseSectorIdx, baseSectorIdx + 8);
      buf.teammateAwareness.fill(0, baseMateIdx, baseMateIdx + 22);
      continue;
    }

    for (let s = 0; s < 8; s++) {
      buf.scanFreshness[baseSectorIdx + s] = clamp(
        buf.scanFreshness[baseSectorIdx + s] * sectorDecay,
        0,
        1
      );
    }

    const gazeYaw = wrapAngle(p.pelvisYaw + p.torsoYaw + p.headYaw);
    const primarySector = angleToSector8(gazeYaw);
    const leftAdj = (primarySector + 7) & 7;
    const rightAdj = (primarySector + 1) & 7;

    buf.scanFreshness[baseSectorIdx + primarySector] = clamp(
      Math.max(buf.scanFreshness[baseSectorIdx + primarySector], 0.86) + dt * 2.4,
      0,
      1.0
    );
    buf.scanFreshness[baseSectorIdx + leftAdj] = clamp(
      Math.max(buf.scanFreshness[baseSectorIdx + leftAdj], 0.58) + dt * 1.15,
      0,
      0.86
    );
    buf.scanFreshness[baseSectorIdx + rightAdj] = clamp(
      Math.max(buf.scanFreshness[baseSectorIdx + rightAdj], 0.58) + dt * 1.15,
      0,
      0.86
    );

    const gazeCos = Math.cos(gazeYaw);
    const gazeSin = Math.sin(gazeYaw);
    const myTeamCode = _percTeam22[i];
    const px = _percX22[i];
    const pz = _percZ22[i];

    for (let j = 0; j < nPlayers; j++) {
      const mSlot = _percSlot22[j];
      const cellIdx = baseMateIdx + mSlot;

      if (j === i || _percTeam22[j] !== myTeamCode || _percSentOff22[j] === 1) {
        buf.teammateAwareness[cellIdx] = 0;
        continue;
      }

      let cur = buf.teammateAwareness[cellIdx] * mateDecay;
      const dx = _percX22[j] - px;
      const dz = _percZ22[j] - pz;
      const dSq = dx * dx + dz * dz;

      if (dSq > 0.01 && dSq <= 3136.0) {
        const d = Math.sqrt(dSq);
        const align = (dx / d) * gazeCos + (dz / d) * gazeSin;
        if (align >= 0.80) cur = Math.max(cur, clamp(0.94 + dt * 1.8, 0, 1.0));
        else if (align >= 0.36) cur = Math.max(cur, clamp(0.78 + dt * 1.3, 0, 0.95));
        else if (align >= 0.16) cur = Math.max(cur, clamp(0.62 + dt * 0.9, 0, 0.84));
        if (_percCall22[j] === 1 && dSq <= 2704.0) {
          cur = Math.max(cur, 0.92);
          if (p.id === ball.ownerId && p.activeHeadScanTimer <= 0.04) {
            const angToCaller = Math.atan2(dz, dx);
            const torsoWorld = wrapAngle(p.pelvisYaw + p.torsoYaw);
            p.headScanTargetYaw = clamp(wrapAngle(angToCaller - torsoWorld), -1.1, 1.1);
            p.activeHeadScanTimer = 0.22;
            buf.scanFreshness[baseSectorIdx + angleToSector8(angToCaller)] = Math.max(
              buf.scanFreshness[baseSectorIdx + angleToSector8(angToCaller)],
              0.92
            );
          }
        }
      }

      buf.teammateAwareness[cellIdx] = cur < 0 ? 0 : cur > 1.0 ? 1.0 : cur;
    }

    const thirdMan = p.team === TeamSide.HOME ? rt.thirdManHome : rt.thirdManAway;
    if (
      thirdMan.active &&
      thirdMan.wallId === p.id &&
      thirdMan.runnerId &&
      ball.ownerId === null &&
      ball.targetReceiverId === p.id
    ) {
      const runner = findPlayerByIdZeroGC(players, thirdMan.runnerId);
      if (runner && !isPlayerSentOff(state, runner.id)) {
        const rSlot = getSlot22(runner);
        buf.teammateAwareness[baseMateIdx + rSlot] = 1.0;
        const angToRunner = Math.atan2(runner.pos.z - p.pos.z, runner.pos.x - p.pos.x);
        buf.scanFreshness[baseSectorIdx + angleToSector8(angToRunner)] = 1.0;
        if (p.activeHeadScanTimer <= 0.05) {
          const torsoWorld = wrapAngle(p.pelvisYaw + p.torsoYaw);
          p.headScanTargetYaw = clamp(wrapAngle(angToRunner - torsoWorld), -1.1, 1.1);
          p.activeHeadScanTimer = 0.24;
        }
      }
    }
  }
}

function samplePerceptionConfidence(
  passer: PlayerState,
  mate: PlayerState,
  buf: CreativityBuffers
): number {
  const pSlot = getSlot22(passer);
  const mSlot = getSlot22(mate);
  const ang = Math.atan2(mate.pos.z - passer.pos.z, mate.pos.x - passer.pos.x);
  const secFresh = buf.scanFreshness[pSlot * 8 + angleToSector8(ang)];
  const mateFresh = buf.teammateAwareness[pSlot * 22 + mSlot];
  const combined = Math.max(secFresh * 0.55 + mateFresh * 0.45, mateFresh);

  const relToBody = Math.abs(wrapAngle(ang - passer.pelvisYaw));
  if (relToBody > 1.95 && combined < 0.35 && mate.callForBallTimer <= 0) {
    return 0.72;
  }
  return clamp(0.80 + combined * 0.34, 0.72, 1.14);
}

export function calibratePassPower(
  passer: PlayerState,
  distMeters: number,
  action: ActionType,
  pressureDist = 99.0,
  urgentLane = false
): number {
  const safeDist = Number.isFinite(distMeters) ? Math.max(0, distMeters) : 12.0;
  const passPower = Number.isFinite(passer.passPower) ? passer.passPower : 0.88;
  const pressZip =
    (pressureDist < 3.8 ? clamp((3.8 - pressureDist) * 0.036, 0, 0.11) : 0) +
    (urgentLane ? 0.06 : 0) +
    clamp((passPower - 0.80) * 0.18, -0.04, 0.07);
  const paceShift = pressZip;

  if (action === ActionType.LOB_PASS) {
    const mult = 0.82 + passPower * 0.26;
    return clamp((safeDist / mult - 4.5) / 44.0 + paceShift * 0.72, 0.34, 0.98);
  }
  if (action === ActionType.THROUGH_BALL) {
    const mult = 0.82 + passPower * 0.26;
    const normalized = Math.max(0, (safeDist / mult - 4.8) / 42.0);
    return clamp(Math.pow(normalized, 1 / 1.18) + paceShift, 0.34, 0.96);
  }
  const mult = 0.80 + passPower * 0.25;
  return clamp((safeDist / mult - 4.5) / 38.0 + paceShift, 0.32, 0.95);
}

export function computeDiagonalOneTwoVector(
  passer: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime
): { dirX: number; dirZ: number } {
  const dir = getAttackDir(passer.team);
  const baseX = dir;
  let baseZ = 0;

  if (Math.abs(passer.pos.z) > 20.0) {
    baseZ = -Math.sign(passer.pos.z) * 0.36;
  } else {
    const probeX = clamp(passer.pos.x + dir * 10.0, -PITCH_HALF_L + 4, PITCH_HALF_L - 4);
    const pUp = sampleCachedPPCF(
      probeX,
      clamp(passer.pos.z - 6.5, -PITCH_HALF_W + 3, PITCH_HALF_W - 3),
      passer.team,
      rt
    );
    const pDown = sampleCachedPPCF(
      probeX,
      clamp(passer.pos.z + 6.5, -PITCH_HALF_W + 3, PITCH_HALF_W - 3),
      passer.team,
      rt
    );
    baseZ = pUp >= pDown ? -0.28 : 0.28;
  }

  for (let i = 0; i < state.players.length; i++) {
    const opp = state.players[i];
    if (opp.team === passer.team || opp.role === PlayerRole.GK) continue;
    const dx = (opp.pos.x - passer.pos.x) * dir;
    const dz = opp.pos.z - passer.pos.z;
    if (dx > 0.5 && dx < 8.5 && Math.abs(dz) < 2.6) {
      baseZ = dz >= 0 ? -0.42 : 0.42;
      break;
    }
  }

  const len = Math.hypot(baseX, baseZ) || 1;
  _scratchOneTwoVec.dirX = baseX / len;
  _scratchOneTwoVec.dirZ = baseZ / len;
  return _scratchOneTwoVec;
}

export function evaluateCreativeCarrierAction(
  carrier: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  closestDefDist: number,
  closestDef: PlayerState | null,
  dt: number,
  evaluatePassOptions = true
): CreativeCarrierDecision {
  const buf = rt.creativity;
  const sc = getOrCreateSidecar(state);
  const { players, ball } = state;
  const cfg = DIFFICULTY_CONFIGS[state.difficulty];
  const dir = getAttackDir(carrier.team);
  const oppGoalX = dir * PITCH_HALF_L;
  const slot = getSlot22(carrier);
  const teamIdx = carrier.team === TeamSide.HOME ? 0 : 1;
  const skillsRt = getOrCreateSkillsRuntime(state);
  const effPass = skillsRt.effPassPrecision[slot];
  const effStr = skillsRt.effStrengthScalar[slot];
  const arch = computeArchetypeCreativityProfile(carrier, rt, effPass, _scratchArch);
  const atkW = getAttackingWeightsZeroGC(carrier.team, slot, rt, _scratchAtkW);

  const inOwnThird = carrier.pos.x * dir < -24.0;
  const liveOffsideLineX =
    state.stats.halfClockSeconds > 0 && rt.lastClockSeconds === state.stats.halfClockSeconds
      ? carrier.team === TeamSide.HOME
        ? rt.awayOffsideLineX
        : rt.homeOffsideLineX
      : computeOffsideLineX(carrier.team, players, ball.pos.x);
  const onsideCapAtt = clamp(liveOffsideLineX * dir + 4.2, 2.0, PITCH_HALF_L - 2.6);

  _scratchDecision.hypothesis = CreativeHypothesis.CARRY_SHIELD;
  _scratchDecision.shouldExecutePass = false;
  _scratchDecision.action = null;
  _scratchDecision.targetMate = null;
  _scratchDecision.aimX = dir;
  _scratchDecision.aimZ = 0;
  _scratchDecision.power = 0.5;
  _scratchDecision.dribbleAngle = carrier.facing;
  _scratchDecision.desiredSpeedScale = 1.0;
  _scratchDecision.wantSprint = false;
  _scratchDecision.desiredPelvisYaw = carrier.facing;
  _scratchDecision.hasDecoyPelvis = false;
  _scratchDecision.score = 0.34;
  _scratchDecision.isTwoStepWallBounce = false;
  _scratchDecision.thirdManRunner = null;
  _scratchDecision.thirdManTargetX = 0;
  _scratchDecision.thirdManTargetZ = 0;
  _scratchDecision.isWallOneTouchLayoff = false;
  _scratchDecision.bypassComposure = false;

  let imminentSlideThreat = false;
  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (opp.team === carrier.team || opp.slideTimer <= 0.16) continue;
    if (distXZ(carrier.pos, opp.pos) <= 3.2) {
      imminentSlideThreat = true;
      break;
    }
  }

  // INV-C1 & INV-C2 safety floors
  const imminentPressure = closestDefDist <= 1.95 || imminentSlideThreat;
  if (imminentPressure && buf.laPausaTimers[slot] > 0) {
    buf.laPausaTimers[slot] = 0;
    buf.decoyPelvisYaws[slot] = 0;
    buf.laPausaTargetSlot[slot] = -1;
  }
  if (inOwnThird && buf.laPausaTimers[slot] > 0.25) {
    buf.laPausaTimers[slot] = 0.25;
  }

  // 1. INV-C6 Fast-Path: Wall-B 1-Touch Lay-Off (<0.18s)
  const thirdMan = carrier.team === TeamSide.HOME ? rt.thirdManHome : rt.thirdManAway;
  if (
    thirdMan.active &&
    thirdMan.wallId === carrier.id &&
    thirdMan.runnerId !== null &&
    ball.pos.y <= 0.45 &&
    carrier.balance >= 0.58
  ) {
    const runner = findPlayerByIdZeroGC(players, thirdMan.runnerId);
    if (
      runner &&
      runner.team === carrier.team &&
      !isPlayerSentOff(state, runner.id) &&
      !isPlayerOffside(runner, liveOffsideLineX, rt)
    ) {
      const dBC = distXZ(carrier.pos, runner.pos);
      if (dBC >= 3.2 && dBC <= 42.0) {
        const tBC = clamp(dBC / 17.5, 0.22, 1.8);
        const pCompleteBC = evaluatePitchControlAt(
          runner.pos.x,
          runner.pos.z,
          tBC,
          carrier.team,
          state,
          rt
        );
        const { penalty: penBC } = evaluatePassLaneBlockPenalty(
          carrier.pos,
          runner.pos,
          carrier.team,
          players
        );
        if (pCompleteBC * clamp(1.0 - penBC * 0.13, 0.15, 1.0) >= 0.34) {
          const forwardLead = (runner.pos.x - carrier.pos.x) * dir > 3.5 && dBC < 34.0;
          const act = forwardLead ? ActionType.THROUGH_BALL : ActionType.LOW_PASS;
          _scratchDecision.hypothesis = CreativeHypothesis.TWO_STEP_THIRD_MAN_BOUNCE;
          _scratchDecision.shouldExecutePass = true;
          _scratchDecision.action = act;
          _scratchDecision.targetMate = runner;
          _scratchDecision.aimX = runner.pos.x - carrier.pos.x;
          _scratchDecision.aimZ = runner.pos.z - carrier.pos.z;
          _scratchDecision.power = calibratePassPower(carrier, dBC, act, closestDefDist, true);
          _scratchDecision.score = 0.94;
          _scratchDecision.isWallOneTouchLayoff = true;
          _scratchDecision.bypassComposure = true;
          buf.activeHypothesis[slot] = CreativeHypothesis.TWO_STEP_THIRD_MAN_BOUNCE;
          return _scratchDecision;
        }
      }
    }
    thirdMan.active = false;
  }

  // 2. Dribble Corridor & Traction-Safe Press-Escape Feint (INV-C8)
  const curSpd = Math.hypot(carrier.vel.x, carrier.vel.z);
  const velHeading = curSpd > 0.25 ? Math.atan2(carrier.vel.z, carrier.vel.x) : carrier.facing;
  const isWideFlank =
    Math.abs(carrier.pos.z) > 15.5 || (carrier.pos.x * dir > 26.0 && Math.abs(carrier.pos.z) > 11.5);
  const sideSign = carrier.pos.z >= 0 ? 1 : -1;
  const goalAimX = isWideFlank ? oppGoalX - dir * 9.5 : oppGoalX;
  const goalAimZ = isWideFlank
    ? carrier.pos.z * 0.12
    : clamp(carrier.pos.z * 0.18, -GOAL_HALF_W * 0.55, GOAL_HALF_W * 0.55);
  const baseGoalAng = Math.atan2(goalAimZ - carrier.pos.z, goalAimX - carrier.pos.x);
  const highSpeedTractionGuard = curSpd > 5.4 && !isWideFlank;
  const maxSafeTurnFromVel = highSpeedTractionGuard ? 2.42 : Math.PI;
  const carrierHunger = rt.attacking.hungerToScore[slot];
  const carrierAggression = rt.attacking.aggression[slot];
  const carrierGoalDist = Math.hypot(oppGoalX - carrier.pos.x, carrier.pos.z);
  const directGoalAng = Math.atan2(-carrier.pos.z, oppGoalX - carrier.pos.x);
  const hasOpenSeam = rt.attacking.bestSeamWidth[teamIdx] >= 3.4;
  const seamAng = hasOpenSeam
    ? Math.atan2(
        rt.attacking.bestSeamZ[teamIdx] - carrier.pos.z,
        rt.attacking.bestSeamX[teamIdx] - carrier.pos.x
      )
    : directGoalAng;

  _corridorAngles[0] = baseGoalAng;
  _corridorAngles[1] = baseGoalAng + 0.46;
  _corridorAngles[2] = baseGoalAng - 0.46;
  _corridorAngles[3] = baseGoalAng + 0.94;
  _corridorAngles[4] = baseGoalAng - 0.94;
  _corridorAngles[5] = hasOpenSeam ? seamAng : baseGoalAng + 1.48;
  _corridorAngles[6] = carrierGoalDist < 30.0 ? directGoalAng : baseGoalAng - 1.48;
  _corridorAngles[7] = velHeading + (carrier.pos.z >= 0 ? -1.35 : 1.35);
  _corridorAngles[8] = velHeading + (carrier.pos.z >= 0 ? 1.35 : -1.35);

  const boxEdgeSteerX = PITCH_HALF_L - PENALTY_BOX_DEPTH;
  let boxWaitingMates = 0;
  if (isWideFlank || carrier.role === PlayerRole.WG) {
    for (let mIdx = 0; mIdx < players.length; mIdx++) {
      const m = players[mIdx];
      if (m.team !== carrier.team || m.id === carrier.id || m.role === PlayerRole.GK || isPlayerSentOff(state, m.id)) continue;
      const projMX = (m.pos.x + m.vel.x * 0.70) * dir;
      const projMZ = m.pos.z + m.vel.z * 0.55;
      if (projMX > boxEdgeSteerX - 7.5 && Math.abs(projMZ) < 16.5 && Math.abs(m.pos.z) < Math.abs(carrier.pos.z) - 2.0) {
        boxWaitingMates++;
      }
    }
  }
  const flankWingRunway =
    isWideFlank || carrier.role === PlayerRole.WG
      ? measureForwardDribbleSpaceZeroGC(carrier, dir, 0, players, state, 22.0)
      : 0;
  const wingerHasSprintCrossRunway =
    (carrier.role === PlayerRole.WG || isWideFlank) &&
    Math.abs(carrier.pos.z) > 10.5 &&
    Math.abs(carrier.pos.z) < PITCH_HALF_W - 5.2 &&
    carrier.pos.x * dir > 2.0 &&
    carrier.pos.x * dir < PITCH_HALF_L - 12.5 &&
    flankWingRunway >= 5.2 &&
    boxWaitingMates >= 1;

  let bestDribbleAngle = baseGoalAng;
  let bestCorridorScore = -Infinity;
  let isPressEscapeTurn = false;

  const goalCosCre = Math.cos(directGoalAng);
  const goalSinCre = Math.sin(directGoalAng);
  let nonGkAheadCre = 0;
  let nonGkShotConeCre = 0;
  for (let i = 0; i < state.players.length; i++) {
    const opp = state.players[i];
    if (opp.team === carrier.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
    const rx = opp.pos.x - carrier.pos.x;
    const rz = opp.pos.z - carrier.pos.z;
    const proj = rx * goalCosCre + rz * goalSinCre;
    if (proj > 0.35 && proj < Math.min(22.0, Math.max(0.5, carrierGoalDist - 0.8))) {
      const perp = Math.abs(-rx * goalSinCre + rz * goalCosCre);
      if (perp < 3.4) nonGkAheadCre++;
      if (perp < 2.35) nonGkShotConeCre++;
    }
  }
  const closestDefIsBehindCre =
    closestDef != null &&
    closestDef.role !== PlayerRole.GK &&
    ((closestDef.pos.x - carrier.pos.x) * goalCosCre + (closestDef.pos.z - carrier.pos.z) * goalSinCre) < -0.10;
  const hasOpenGoalFrontCre =
    carrier.role !== PlayerRole.GK &&
    carrier.pos.x * dir > -8.0 &&
    carrierGoalDist <= 38.0 &&
    Math.abs(carrier.pos.z) < PENALTY_BOX_WIDTH * 0.5 &&
    nonGkShotConeCre === 0;
  const isBreakawayOrRearChasedCre =
    hasOpenGoalFrontCre ||
    (carrier.role !== PlayerRole.GK &&
      nonGkAheadCre === 0 &&
      (carrier.pos.x * dir > -14.0 || closestDefIsBehindCre));

  // Immediately clear any lingering La Pausa / decoy-pelvis rotation when approaching or facing goal!
  if ((isBreakawayOrRearChasedCre || carrierGoalDist <= 36.0) && buf.laPausaTimers[slot] > 0) {
    buf.laPausaTimers[slot] = 0;
    buf.decoyPelvisYaws[slot] = 0;
    buf.laPausaTargetSlot[slot] = -1;
  }

  if (
    closestDef &&
    closestDef.role !== PlayerRole.GK &&
    closestDefDist <= 3.6 &&
    !isBreakawayOrRearChasedCre
  ) {
    isPressEscapeTurn = true;
    const awayAng = Math.atan2(carrier.pos.z - closestDef.pos.z, carrier.pos.x - closestDef.pos.x);
    const defSpd = Math.hypot(closestDef.vel.x, closestDef.vel.z);
    const tangentPlus = wrapAngle(awayAng + 1.08);
    const tangentMinus = wrapAngle(awayAng - 1.08);
    if (defSpd > 1.2) {
      const dotPlus = Math.cos(tangentPlus) * closestDef.vel.x + Math.sin(tangentPlus) * closestDef.vel.z;
      const dotMinus = Math.cos(tangentMinus) * closestDef.vel.x + Math.sin(tangentMinus) * closestDef.vel.z;
      _corridorAngles[7] = dotPlus < dotMinus ? tangentPlus : tangentMinus;
      const allowAwayRay = curSpd <= 5.2 && Math.cos(awayAng) * dir >= -0.25;
      _corridorAngles[8] = allowAwayRay ? awayAng : dotPlus < dotMinus ? tangentMinus : tangentPlus;
    } else {
      _corridorAngles[7] = tangentPlus;
      _corridorAngles[8] = tangentMinus;
    }
  } else if (isBreakawayOrRearChasedCre) {
    _corridorAngles[7] = baseGoalAng;
    _corridorAngles[8] = directGoalAng;
  }

  for (let k = 0; k < 9; k++) {
    let candAng = wrapAngle(_corridorAngles[k]);
    if (highSpeedTractionGuard) {
      const diffVel = wrapAngle(candAng - velHeading);
      if (Math.abs(diffVel) > maxSafeTurnFromVel) {
        candAng = wrapAngle(velHeading + Math.sign(diffVel || 1) * maxSafeTurnFromVel);
      }
    }
    const probeDist = isPressEscapeTurn ? 3.8 : 4.8;
    const cosC = Math.cos(candAng);
    const sinC = Math.sin(candAng);
    const px = carrier.pos.x + cosC * probeDist;
    const pz = carrier.pos.z + sinC * probeDist;
    if (Math.abs(pz) > PITCH_HALF_W - 2.4 || Math.abs(px) > PITCH_HALF_L - 2.0) continue;
    if (
      px * dir > PITCH_HALF_L - 8.5 &&
      Math.abs(pz) > PITCH_HALF_W - 10.5 &&
      sinC * sideSign > -0.25
    ) {
      continue;
    }
    if (
      px * dir < -(PITCH_HALF_L - 9.5) &&
      (Math.abs(pz) > PITCH_HALF_W - 12.5 || cosC * dir < -0.15)
    ) {
      continue;
    }

    const ppcf = sampleCachedPPCF(px, pz, carrier.team, rt);
    const epv = computeDynamicEPV(px, pz, carrier.team, ppcf);
    const turnCost =
      Math.abs(wrapAngle(candAng - carrier.facing)) *
      (isPressEscapeTurn ? 0.07 : isWideFlank ? 0.09 : 0.12);
    let pressClearanceBonus = 0;
    if (closestDef && isPressEscapeTurn) {
      const sep = Math.hypot(
        px - (closestDef.pos.x + closestDef.vel.x * 0.32),
        pz - (closestDef.pos.z + closestDef.vel.z * 0.32)
      );
      pressClearanceBonus = clamp((sep - closestDefDist) * 0.35, -0.4, 0.95) * arch.pressResistance;
      if (k >= 7) pressClearanceBonus += 0.18;
    }
    const touchlineSafeW = PITCH_HALF_W - 8.5;
    const cornerLineX = PITCH_HALF_L - 12.0;
    const cornerLineZ = PITCH_HALF_W - 12.5;
    const touchlineExcess = Math.max(0, Math.abs(pz) - touchlineSafeW);
    const cornerPocketPenalty =
      px * dir > cornerLineX && Math.abs(pz) > cornerLineZ
        ? ((px * dir - cornerLineX) * 0.14 + (Math.abs(pz) - cornerLineZ) * 0.18) *
          (sinC * sideSign > -0.2 ? 1.85 : 0.35)
        : 0;
    const outwardDriftPenalty =
      Math.abs(carrier.pos.z) > PITCH_HALF_W - 10.5 && sinC * sideSign > -0.1
        ? (Math.abs(carrier.pos.z) - (PITCH_HALF_W - 10.5)) * 0.25 * (0.4 + Math.max(0, sinC * sideSign))
        : 0;
    const cutInsideBonus =
      isWideFlank && sinC * sideSign < -0.18 && cosC * dir > -0.15
        ? (-sinC * sideSign) *
          (wingerHasSprintCrossRunway
            ? 0.25
            : boxWaitingMates === 0
              ? carrier.pos.x * dir > PITCH_HALF_L - 28.0
                ? 1.34
                : 1.08
              : carrier.pos.x * dir > PITCH_HALF_L - 28.0
                ? carrier.role === PlayerRole.WG
                  ? 0.94
                  : 1.12
                : 0.78)
        : wingerHasSprintCrossRunway && cosC * dir > 0.52 && Math.abs(pz) < PITCH_HALF_W - 4.2
          ? (carrier.role === PlayerRole.WG ? 1.48 : 1.12) * (cosC * dir)
          : carrier.role === PlayerRole.WG && boxWaitingMates >= 1 && carrier.pos.x * dir > PITCH_HALF_L - 28.0 && cosC * dir > 0.35
            ? 0.48
            : 0;
    const goalRushAlign =
      carrierGoalDist <= 31.0
        ? Math.max(0, Math.cos(wrapAngle(candAng - directGoalAng))) *
          (0.32 + carrierHunger * 0.36 + carrierAggression * 0.18)
        : 0;
    const gapBreachAlign =
      hasOpenSeam && !inOwnThird && (rt.attacking.bestSeamX[teamIdx] - carrier.pos.x) * dir > 1.5
        ? Math.max(0, Math.cos(wrapAngle(candAng - seamAng))) *
          (0.22 + clamp((rt.attacking.bestSeamWidth[teamIdx] - 3.4) * 0.05, 0, 0.22))
        : 0;

    const score =
      ppcf * 2.1 +
      epv * 7.8 +
      cosC *
        dir *
        (inOwnThird ? 0.85 : 0.64 * clamp(0.85 + 0.18 * atkW.verticality, 0.75, 1.32)) +
      (atkW.dribbleAggression - 1.0) * 0.24 +
      goalRushAlign +
      gapBreachAlign +
      pressClearanceBonus +
      cutInsideBonus -
      touchlineExcess * 0.22 -
      cornerPocketPenalty -
      outwardDriftPenalty -
      turnCost;
    if (score > bestCorridorScore) {
      bestCorridorScore = score;
      bestDribbleAngle = candAng;
    }
  }

  if (highSpeedTractionGuard) {
    const finalDiff = wrapAngle(bestDribbleAngle - velHeading);
    if (Math.abs(finalDiff) > maxSafeTurnFromVel) {
      bestDribbleAngle = wrapAngle(velHeading + Math.sign(finalDiff || 1) * maxSafeTurnFromVel);
    }
  }

  _scratchDecision.dribbleAngle = bestDribbleAngle;
  _scratchDecision.desiredPelvisYaw = bestDribbleAngle;
  const dribbleDirX = Math.cos(bestDribbleAngle);
  const dribbleDirZ = Math.sin(bestDribbleAngle);
  const forwardCos = dribbleDirX * dir;
  const openDribbleRunway = measureForwardDribbleSpaceZeroGC(
    carrier,
    dribbleDirX,
    dribbleDirZ,
    players,
    state,
    20.0
  );
  const dribbleSkill01 = computeExplosiveDribbleSkill01(carrier);
  const blockerFwdDot =
    closestDef && closestDefDist > 0.05
      ? ((closestDef.pos.x - carrier.pos.x) * Math.cos(carrier.facing) +
          (closestDef.pos.z - carrier.pos.z) * Math.sin(carrier.facing)) /
        closestDefDist
      : -1;
  const isFrontBlockedNow =
    closestDef !== null &&
    closestDefDist < 3.4 &&
    blockerFwdDot > 0.35 &&
    !isBreakawayOrRearChasedCre &&
    !wingerHasSprintCrossRunway;
  const hasClearBreakawaySpace =
    !isFrontBlockedNow && openDribbleRunway >= 6.8 && (forwardCos > 0.20 || isWideFlank);
  const hasOpportunityRunway =
    !isFrontBlockedNow && openDribbleRunway >= 3.2 && (forwardCos > 0.0 || isWideFlank);
  const isBlockedAhead =
    isFrontBlockedNow ||
    (openDribbleRunway < 3.6 && !isBreakawayOrRearChasedCre && !wingerHasSprintCrossRunway);
  const hasTimeAndSpaceToHold =
    !imminentPressure &&
    !inOwnThird &&
    !isBreakawayOrRearChasedCre &&
    closestDefDist >= 4.6 &&
    carrierGoalDist > 34.0 &&
    !hasClearBreakawaySpace;

  _scratchDecision.wantSprint =
    forwardCos > -0.15 &&
    !isBlockedAhead &&
    (isBreakawayOrRearChasedCre ||
      wingerHasSprintCrossRunway ||
      hasClearBreakawaySpace ||
      (hasOpportunityRunway && openDribbleRunway >= 4.2 && closestDefDist >= 3.2 && closestDefDist < 6.4) ||
      (rt.attacking.rushTimer[teamIdx] > 0 && openDribbleRunway >= 3.6)) &&
    (!inOwnThird || (openDribbleRunway >= 3.2 && forwardCos > 0.06)) &&
    carrier.stamina > 5 &&
    carrier.anaerobicBuffer > 0.02;
  if (isBlockedAhead) {
    // Lane or front corridor blocked -> slow down, check/shield the ball, and scan teammates for a crisp pass or cutback!
    _scratchDecision.desiredSpeedScale = 0.38;
  } else if (isBreakawayOrRearChasedCre || hasClearBreakawaySpace || wingerHasSprintCrossRunway) {
    _scratchDecision.desiredSpeedScale = 1.0;
  } else if (hasTimeAndSpaceToHold) {
    _scratchDecision.desiredSpeedScale = 0.48;
  } else if (hasOpportunityRunway) {
    _scratchDecision.desiredSpeedScale = 0.82;
  } else {
    _scratchDecision.desiredSpeedScale = 0.46;
  }

  const canSustainLaPausa =
    !imminentPressure &&
    !isBreakawayOrRearChasedCre &&
    closestDefDist >= 5.2 &&
    carrierGoalDist > 36.0 &&
    !hasClearBreakawaySpace &&
    carrierHunger < 0.72 &&
    atkW.shotHunger < 1.15 &&
    rt.attacking.rushTimer[teamIdx] <= 0 &&
    !inOwnThird;

  if (buf.laPausaTimers[slot] > 0 && canSustainLaPausa) {
    buf.laPausaTimers[slot] = clamp(buf.laPausaTimers[slot] - dt, 0, 0.85);
    if (buf.laPausaTimers[slot] > 0.02) {
      _scratchDecision.hypothesis = CreativeHypothesis.LA_PAUSA_BAIT;
      _scratchDecision.desiredSpeedScale = 0.44;
      _scratchDecision.wantSprint = false;
      _scratchDecision.hasDecoyPelvis = true;
      _scratchDecision.desiredPelvisYaw = buf.decoyPelvisYaws[slot];
      _scratchDecision.score = 0.72;
      buf.activeHypothesis[slot] = CreativeHypothesis.LA_PAUSA_BAIT;
      return _scratchDecision;
    }
    sc.laPausaCooldowns[slot] = 1.8;
    buf.laPausaTimers[slot] = 0;
  }

  if (!evaluatePassOptions) {
    _scratchDecision.hypothesis = isPressEscapeTurn
      ? CreativeHypothesis.PRESS_ESCAPE_FEINT
      : CreativeHypothesis.CARRY_SHIELD;
    buf.activeHypothesis[slot] = _scratchDecision.hypothesis;
    return _scratchDecision;
  }

  // 3. Strong-Side Congestion & Weak-Side Switch Vision Check
  const carrierSideSign = carrier.pos.z >= 0 ? 1 : -1;
  let strongSideOpponents = 0;
  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (opp.team === carrier.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
    if (opp.pos.z * carrierSideSign > 5.0 && Math.abs(opp.pos.x - carrier.pos.x) < 15.5) {
      strongSideOpponents++;
    }
  }
  const isStrongSideOverloaded =
    (strongSideOpponents >= 3 || (Math.abs(carrier.pos.z) > 10.5 && (openDribbleRunway < 8.5 || forwardCos < 0.30))) &&
    sc.lobSwitchCooldown[teamIdx] <= 0;

  // 4. 1-Step Passes, Switches, Recycles & d(EPV)/dt Slope
  const curCarrierPPCF = sampleCachedPPCF(carrier.pos.x, carrier.pos.z, carrier.team, rt);
  const curEPV = computeDynamicEPV(carrier.pos.x, carrier.pos.z, carrier.team, curCarrierPPCF);
  const prevIntent = rt.intentMemory.get(carrier.id);
  const boxEdgeAttX = PITCH_HALF_L - PENALTY_BOX_DEPTH;
  const inBylineCutbackZone = carrier.pos.x * dir > PITCH_HALF_L - 19.0 && Math.abs(carrier.pos.z) > 9.5;
  const inWhippedCrossZone = carrier.pos.x * dir > PITCH_HALF_L - 56.0 && Math.abs(carrier.pos.z) > 14.5;
  const inDrivenLowCrossZone = carrier.pos.x * dir > PITCH_HALF_L - 34.0 && Math.abs(carrier.pos.z) > 12.5;
  const inAnyCrossZone = inBylineCutbackZone || inWhippedCrossZone || inDrivenLowCrossZone;
  const inCornerPocketDanger =
    carrier.pos.x * dir > PITCH_HALF_L - 11.0 && Math.abs(carrier.pos.z) > PITCH_HALF_W - 13.5;
  const carrierPassion = rt.attacking.passion[slot];

  let bestLineBreakUtil = 0;
  let bestLineBreakMate: PlayerState | null = null;
  let bestLineBreakAction = ActionType.LOW_PASS;
  let bestLineBreakPower = 0.5;
  let bestLineBreakAimX = dir;
  let bestLineBreakAimZ = 0;

  let bestSwitchUtil = 0;
  let bestSwitchMate: PlayerState | null = null;
  let bestSwitchAction: ActionType = ActionType.LOB_PASS;
  let bestSwitchPower = 0.65;

  let bestRecycleUtil = 0;
  let bestRecycleMate: PlayerState | null = null;
  let bestRecyclePower = 0.42;

  let bestPausaSlope = 0;
  let bestPausaMate: PlayerState | null = null;

  const horizon = 0.42;
  _scratchFutureCarrier.x = clamp(
    carrier.pos.x + Math.cos(bestDribbleAngle) * 1.4 * horizon,
    -PITCH_HALF_L + 2,
    PITCH_HALF_L - 2
  );
  _scratchFutureCarrier.z = clamp(
    carrier.pos.z + Math.sin(bestDribbleAngle) * 1.4 * horizon,
    -PITCH_HALF_W + 2,
    PITCH_HALF_W - 2
  );

  let defenderCommittingSpeed = 0;
  if (closestDef && closestDefDist > 2.35 && closestDefDist < 6.8) {
    const toCarX = (carrier.pos.x - closestDef.pos.x) / (closestDefDist || 1);
    const toCarZ = (carrier.pos.z - closestDef.pos.z) / (closestDefDist || 1);
    defenderCommittingSpeed = Math.max(0, closestDef.vel.x * toCarX + closestDef.vel.z * toCarZ);
  }

  let creativeBoxCrasherCount = 0;
  _cachedMateValid.fill(0);

  for (let i = 0; i < players.length; i++) {
    const mate = players[i];
    if (
      mate.team !== carrier.team ||
      mate.id === carrier.id ||
      mate.role === PlayerRole.GK ||
      isPlayerSentOff(state, mate.id)
    ) {
      continue;
    }
    const isOffsideStrict = isPlayerOffside(mate, liveOffsideLineX, rt);
    const isShoulderRunner =
      mate.tacticalIntent === TacticalIntent.RUN_THROUGH ||
      mate.tacticalIntent === TacticalIntent.OVERLAP_RUN ||
      mate.role === PlayerRole.ST ||
      mate.role === PlayerRole.WG ||
      mate.shirtNumber === 10 ||
      mate.shirtNumber === 8;
    // Allow razor-close mistimed runs (<= +1.35m) gated by passer skill + deterministic chance factor
    if (
      isOffsideStrict &&
      (!isShoulderRunner ||
        !shouldPasserAttemptSlightlyOffsideRunnerZeroGC(carrier, mate, liveOffsideLineX, dir, state))
    ) {
      continue;
    }

    let mateClosestDefDist = 99.0;
    for (let j = 0; j < players.length; j++) {
      const opp = players[j];
      if (opp.team === carrier.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
      const dOpp = Math.hypot(opp.pos.x - mate.pos.x, opp.pos.z - mate.pos.z);
      if (dOpp < mateClosestDefDist) mateClosestDefDist = dOpp;
    }

    const d = distXZ(carrier.pos, mate.pos);
    const lateralSpan = Math.abs(mate.pos.z - carrier.pos.z);
    const isWideFlankReceiver = Math.abs(mate.pos.z) >= 16.5;
    const isCrossFieldFlankSwitch = carrier.pos.z * mate.pos.z < -30.0 && lateralSpan >= 28.0;
    const isSwitchCandidate =
      sc.lobSwitchCooldown[teamIdx] <= 0 &&
      (isStrongSideOverloaded || isCrossFieldFlankSwitch) &&
      isWideFlankReceiver &&
      mateClosestDefDist >= 3.6 &&
      lateralSpan >= 18.5 &&
      d >= 18.5 &&
      d <= 72.0;
    if (d < 3.8 || d > 72.5) continue;

    // Fast geometric pre-cull: skip expensive O(22) Spearman pitch-control & O(11) lane-block checks
    // when a backward/far/lateral teammate cannot qualify for switch, progressive,recycle, or pausa!
    const preForwardProg = (mate.pos.x - carrier.pos.x) * dir;
    const prePassBodyCos =
      ((mate.pos.x - carrier.pos.x) * Math.cos(carrier.pelvisYaw) +
        (mate.pos.z - carrier.pos.z) * Math.sin(carrier.pelvisYaw)) /
      Math.max(0.5, d);
    const preCanSwitch =
      isSwitchCandidate && mateClosestDefDist >= 4.8 && preForwardProg >= -1.0;
    const preCanRecycle =
      !isBreakawayOrRearChasedCre &&
      (closestDefDist < 2.65 || (closestDefDist < 3.4 && openDribbleRunway < 2.4)) &&
      (prePassBodyCos >= -0.35 || closestDefDist < 2.10) &&
      preForwardProg <= 4.0 &&
      preForwardProg >= -8.5 &&
      d <= 14.5 &&
      lateralSpan <= 13.5;
    const preMateSpd = Math.hypot(mate.vel.x, mate.vel.z);
    const preCanPausa =
      !imminentPressure && !isBreakawayOrRearChasedCre && carrierGoalDist > 36.0 && (preMateSpd > 2.2 || defenderCommittingSpeed > 1.1) && d <= 36.0;
    const preCarrierCornered = !isBreakawayOrRearChasedCre && closestDefDist < 2.25 && openDribbleRunway < 3.5;
    const preBlindBack =
      prePassBodyCos < -0.15 && preForwardProg < -0.5 && closestDefDist > 2.35 && !inBylineCutbackZone;
    const preDisallowBack =
      !inCornerPocketDanger &&
      ((hasOpenGoalFrontCre && !inBylineCutbackZone && preForwardProg < 1.5) ||
        preBlindBack ||
        (preForwardProg < -8.0 && !inOwnThird) ||
        (preForwardProg < -3.0 && !preCarrierCornered));
    const preCanWallB = !inOwnThird && !hasOpenGoalFrontCre && !thirdMan.active && d >= 4.2 && d <= 24.0 && preForwardProg >= -4.5;
    if (!preCanSwitch && !preCanRecycle && !preCanPausa && !preCanWallB && preDisallowBack) {
      continue;
    }

    const tFlight = clamp(d / (d > 28.0 ? 16.4 : 18.0), 0.24, 2.55);
    const evalMateX = isOffsideStrict
      ? Math.min(mate.pos.x * dir, liveOffsideLineX * dir - 0.38) * dir
      : mate.pos.x;
    const pComplete = evaluatePitchControlAt(evalMateX, mate.pos.z, tFlight, carrier.team, state, rt);
    const { penalty } = evaluatePassLaneBlockPenalty(carrier.pos, mate.pos, carrier.team, players);
    if (i < 22) {
      _cachedMatePComplete[i] = pComplete;
      _cachedMateLanePen[i] = penalty;
      _cachedMateValid[i] = 1;
    }

    if (inOwnThird && Math.abs(mate.pos.z) < 11.5 && (pComplete <= 0.68 || penalty > 1.2)) {
      continue;
    }

    const perceptionConf = samplePerceptionConfidence(carrier, mate, buf);
    const mateEPV = computeDynamicEPV(mate.pos.x, mate.pos.z, carrier.team, pComplete);
    const deltaEPV = mateEPV - curEPV;

    const lockBonus =
      carrier.team === TeamSide.HOME && rt.playerLockedId === mate.id && mate.isSprinting && pComplete > 0.56
        ? 0.22
        : 0;
    const isHungryRunnerCall =
      mate.tacticalIntent === TacticalIntent.RUN_THROUGH ||
      mate.tacticalIntent === TacticalIntent.OVERLAP_RUN ||
      (mate.isSprinting && mate.vel.x * dir > 1.35);
    const callBonus =
      mate.callForBallTimer > 0 && pComplete > 0.40 ? (isHungryRunnerCall ? 0.28 : 0.22) : 0;
    const mateSlot = getSlot22(mate);
    const matePassion = rt.attacking.passion[mateSlot];
    const mateHunger = rt.attacking.hungerToScore[mateSlot];
    const projMateBoxX = (mate.pos.x + mate.vel.x * 0.55) * dir;
    const projMateBoxZ = mate.pos.z + mate.vel.z * 0.45;
    const isBoxCrasherTarget =
      inAnyCrossZone &&
      projMateBoxX > boxEdgeAttX - 6.5 &&
      Math.abs(projMateBoxZ) < 19.5 &&
      (mate.pos.x * dir > boxEdgeAttX - 12.0 || mate.vel.x * dir > 0.85);
    if (isBoxCrasherTarget) creativeBoxCrasherCount++;

    const cutbackBonus =
      inBylineCutbackZone && projMateBoxX > boxEdgeAttX - 4.5 && Math.abs(projMateBoxZ) < 18.0
        ? (inCornerPocketDanger ? 0.54 : 0.42) * clamp(0.84 + 0.24 * atkW.cutbackBias, 0.80, 1.48)
        : inCornerPocketDanger && Math.abs(mate.pos.z) < Math.abs(carrier.pos.z) - 3.5
          ? 0.32
          : 0;
    const crossPassionBonus =
      isBoxCrasherTarget
        ? (1.04 + carrierPassion * 0.18 + matePassion * 0.16 + mateHunger * 0.16 + (mate.callForBallTimer > 0 ? 0.14 : 0)) *
          clamp(0.98 + 0.22 * atkW.cutbackBias, 0.96, 1.58)
        : 0;
    const isGapRunner =
      mate.tacticalIntent === TacticalIntent.RUN_THROUGH ||
      mate.tacticalIntent === TacticalIntent.OVERLAP_RUN ||
      rt.oneTwoRunners.has(mate.id) ||
      (mate.isSprinting && mate.vel.x * dir > 1.35);
    const seamExploitBonus =
      (rt.attacking.bestSeamWidth[teamIdx] >= 3.2 || rt.attacking.defShiftLagSec[teamIdx] >= 0.34) &&
      (mate.pos.x - carrier.pos.x) * dir > 2.0
        ? (isGapRunner ? 0.17 : 0.10) * atkW.verticality
        : 0;
    const hysteresisBonus = prevIntent?.key === `PASS_${mate.id}` ? 0.10 : 0;

    const forwardProgression = (mate.pos.x - carrier.pos.x) * dir;
    const hasUnpressuredOpenRunway = openDribbleRunway >= 10.5 && closestDefDist >= 6.0;
    const isStrongOverloadDiagSwitch =
      (strongSideOpponents >= 3 && forwardProgression >= 1.5) || lateralSpan >= 24.0;
    if (
      isSwitchCandidate &&
      pComplete >= 0.50 &&
      mateClosestDefDist >= 3.8 &&
      (!hasUnpressuredOpenRunway || isStrongOverloadDiagSwitch) &&
      forwardProgression >= -1.0
    ) {
      const switchStyle =
        d >= 25.0 &&
        (penalty >= 0.88 || (isCrossFieldFlankSwitch && lateralSpan >= 28.0))
          ? ActionType.LOB_PASS
          : isGapRunner && forwardProgression > 3.5 && penalty < 0.85
            ? ActionType.THROUGH_BALL
            : ActionType.LOW_PASS;
      const laneFactor =
        switchStyle === ActionType.LOB_PASS
          ? clamp(1.0 - penalty * 0.014, 0.80, 1.0)
          : clamp(1.0 - penalty * 0.075, 0.60, 1.0);
      const effSwitchProb = pComplete * laneFactor;
      const extremeOverloadBonus =
        strongSideOpponents >= 4 && forwardProgression >= 3.0 ? 0.28 : 0;
      const overloadBonus =
        0.38 * arch.switchVision * clamp(0.85 + 0.15 * atkW.switchBias, 0.75, 1.28) +
        extremeOverloadBonus;
      const swUtil =
        (effSwitchProb * (0.38 + Math.max(0, deltaEPV) * 3.5 + overloadBonus + callBonus) -
          (1.0 - effSwitchProb) * 0.16) *
          perceptionConf +
        hysteresisBonus;
      if (swUtil > bestSwitchUtil && effSwitchProb > 0.48) {
        bestSwitchUtil = clamp(swUtil, 0, 1.15);
        bestSwitchMate = mate;
        bestSwitchAction = switchStyle;
        if (switchStyle === ActionType.LOB_PASS) {
          const switchTierRoll = (carrier.index * 7 + mate.index * 13 + Math.floor(state.stats.halfClockSeconds * 2)) % 5;
          if (penalty >= 1.05 || switchTierRoll <= 1) {
            bestSwitchPower = clamp(0.35 + (d - 22) * 0.002, 0.34, 0.42); // High lofted switch
          } else if (switchTierRoll <= 3) {
            bestSwitchPower = clamp(0.50 + (d - 22) * 0.003, 0.49, 0.59); // Medium parabolic switch
          } else {
            bestSwitchPower = calibratePassPower(carrier, d, switchStyle, closestDefDist, penalty > 0.75); // Driven switch
          }
        } else {
          bestSwitchPower = calibratePassPower(carrier, d, switchStyle, closestDefDist, penalty > 0.75);
        }
      }
    }

    // Prevent aimless side-to-side / up-and-down long balls while unlocking genuine wide-flank switches!
    const isValidWideExpansion =
      isWideFlankReceiver &&
      pComplete >= 0.56 &&
      mateClosestDefDist >= 4.0 &&
      lateralSpan >= 11.5 &&
      (forwardProgression >= (openDribbleRunway >= 9.0 ? 2.5 : 0.5) ||
        (closestDefDist < 4.2 && forwardProgression >= -1.5));
    if (
      !inAnyCrossZone &&
      !isValidWideExpansion &&
      lateralSpan > 15.5 &&
      forwardProgression < Math.max(3.5, lateralSpan * 0.36)
    ) {
      continue;
    }

    const spaceBehindLine = Math.max(0, (oppGoalX - liveOffsideLineX) * dir);
    // Logical Multi-Pass Variety (Grounded in xPass x delta-xT x Opportunity):
    // 1. Crisp ground LOW_PASS (short combos, 1-2 wall passes, driven line-breakers) is the realistic backbone (~55%).
    // 2. Weighted THROUGH_BALL rewards accelerating seam/breakaway runners into space behind (~20-28%).
    // 3. Purposeful LOB_PASS (~15-22%) is reserved for flank crosses, wide cross-field switches, or chips over truly blocked ground lanes!
    const isCloseSoftLobChip =
      carrier.pos.x * dir > -14.0 &&
      d >= 11.0 &&
      d <= 21.5 &&
      (penalty >= 1.22 || (closestDefDist < 2.4 && penalty >= 0.98)) &&
      pComplete >= 0.48 &&
      mateClosestDefDist >= 3.2 &&
      forwardProgression >= 2.6 &&
      lateralSpan <= 16.0 &&
      (isGapRunner || mate.callForBallTimer > 0 || mateClosestDefDist >= 3.6);
    const isMidLobOpportunity =
      !inOwnThird &&
      carrier.pos.x * dir > -26.0 &&
      d >= 21.0 &&
      d <= 44.0 &&
      (penalty >= 1.15 || (isValidWideExpansion && lateralSpan >= 27.0 && d >= 26.0)) &&
      pComplete >= 0.48 &&
      mateClosestDefDist >= 3.4 &&
      (isGapRunner || mateClosestDefDist >= 3.8 || isValidWideExpansion) &&
      forwardProgression >= (isValidWideExpansion ? 0.2 : 4.2) &&
      lateralSpan <= (isValidWideExpansion ? 40.0 : Math.max(15.0, forwardProgression * 1.40));
    const isLongPassOpportunity =
      d >= 24.0 &&
      pComplete >= 0.48 &&
      mateClosestDefDist >= 3.8 &&
      ((isGapRunner && forwardProgression >= 5.5 && lateralSpan <= Math.max(18.0, forwardProgression * 1.45)) ||
        (isValidWideExpansion && lateralSpan >= 20.0 && forwardProgression >= -0.5));

    if (d > 34.5 && !isBoxCrasherTarget && !isLongPassOpportunity && !isMidLobOpportunity) {
      continue;
    }

    const isMovingGapRunner = isGapRunner || mate.vel.x * dir > 1.35;
    const isAttackingRunner =
      isMovingGapRunner ||
      ((mate.role === PlayerRole.ST || mate.role === PlayerRole.WG || mate.shirtNumber === 10 || mate.shirtNumber === 8) &&
        (mate.vel.x * dir > 0.75 || mate.callForBallTimer > 0.05 || rt.oneTwoRunners.has(mate.id)) &&
        forwardProgression > 2.4 &&
        mateClosestDefDist >= 2.6 &&
        penalty < 1.50);

    const preferOverTheTopLob =
      (isMidLobOpportunity || isLongPassOpportunity) &&
      (penalty >= 1.12 ||
        (isCrossFieldFlankSwitch && lateralSpan >= 34.0 && d >= 32.0) ||
        (isMovingGapRunner &&
          d >= 24.0 &&
          spaceBehindLine >= 18.0 &&
          penalty >= 0.92));

    // Opportunity-Driven Through-Ball Gate: unlock incisive ground through-balls for deep vertical runs
    // behind the defensive line while keeping routine short/medium forward combinations on crisp LOW_PASS!
    const isFarOpportunityThroughRun =
      isMovingGapRunner &&
      d >= 14.5 &&
      forwardProgression >= 6.0 &&
      (mate.callForBallTimer > 0 || mate.tacticalIntent === TacticalIntent.RUN_THROUGH) &&
      spaceBehindLine >= 14.0;
    const matePurposeCre =
      mateSlot >= 0
        ? (rt.scoringPurposeMode22[mateSlot] as ScoringPurposeMode)
        : ScoringPurposeMode.WAITING_FOR_PASSES;
    const allowThroughVariety =
      isFarOpportunityThroughRun ||
      (matePurposeCre === ScoringPurposeMode.MAKING_THROUGH_BALLS && d >= 11.5 && forwardProgression >= 4.8) ||
      (rt.oneTwoRunners.has(mate.id) && forwardProgression >= 4.2) ||
      (isMovingGapRunner && d >= 13.5 && forwardProgression >= 6.0 && mateClosestDefDist >= 3.4 && spaceBehindLine >= 16.0 && penalty < 1.15);

    // Lob Arc Profile Intent: 'high' (lofted chip/back-post float), 'standard' (parabolic lob), 'low' (driven whipped lob/switch)
    let lobArcTier: 0 | 1 | 2 = 1; // 0 = low driven lob, 1 = standard lob, 2 = high lofted lob

    let passStyle = ActionType.LOW_PASS;
    if (isBoxCrasherTarget) {
      if (inDrivenLowCrossZone && penalty < 0.85 && d <= 20.0 && !inBylineCutbackZone && ((carrier.index + mate.index) % 3 === 0)) {
        passStyle = mate.vel.x * dir > 1.0 ? ActionType.THROUGH_BALL : ActionType.LOW_PASS;
      } else if (inBylineCutbackZone && d <= 18.0 && penalty < 1.10) {
        passStyle = ActionType.LOW_PASS;
      } else if ((inWhippedCrossZone || inDrivenLowCrossZone || inAnyCrossZone) && d >= 6.5) {
        passStyle = ActionType.LOB_PASS;
        // Back-post / crowded-box float -> high lob; early wide whip -> low driven lob; mid-box -> standard lob
        const isFarPostCross = (mate.pos.z * carrier.pos.z < 0 && Math.abs(mate.pos.z) >= 4.5) || penalty >= 1.15;
        const isEarlyWhipCross = carrier.pos.x * dir < PITCH_HALF_L - 30.0 && penalty < 0.85;
        lobArcTier = isFarPostCross ? 2 : isEarlyWhipCross ? 0 : 1;
      } else if (mate.vel.x * dir > 1.0 && !inBylineCutbackZone) {
        passStyle = ActionType.THROUGH_BALL;
      }
    } else if (isCloseSoftLobChip) {
      // Medium/high soft chip over nearby presser blocking ground lane!
      passStyle = ActionType.LOB_PASS;
      lobArcTier = penalty >= 1.15 || closestDefDist < 2.8 ? 2 : 1;
    } else if (preferOverTheTopLob) {
      passStyle = ActionType.LOB_PASS;
      lobArcTier =
        penalty >= 1.12 || (spaceBehindLine >= 18.0 && penalty >= 0.78)
          ? 2 // High dropping lofted ball over high backline / wall
          : isValidWideExpansion && lateralSpan >= 28.0 && penalty < 0.60
            ? 0 // Low driven diagonal switch
            : 1; // Standard medium parabolic lob
    } else if (
      allowThroughVariety &&
      isAttackingRunner &&
      forwardProgression > 2.2 &&
      d >= 6.5 &&
      d <= 56.0 &&
      penalty < 1.45 &&
      carrier.pos.x * dir > -48.0
    ) {
      // Open ground lane ahead of moving opportunity runner: thread incisive through ball!
      passStyle = ActionType.THROUGH_BALL;
    } else if (isMidLobOpportunity) {
      passStyle = ActionType.LOB_PASS;
      lobArcTier = penalty >= 1.12 ? 2 : 1;
    } else if (isLongPassOpportunity) {
      if (
        (penalty >= 1.08 && forwardProgression >= 6.0) ||
        (isCrossFieldFlankSwitch && lateralSpan >= 34.0 && d >= 32.0)
      ) {
        passStyle = ActionType.LOB_PASS;
        lobArcTier = penalty >= 1.15 ? 2 : isValidWideExpansion && penalty < 0.55 ? 0 : 1;
      } else {
        passStyle =
          allowThroughVariety && isMovingGapRunner && forwardProgression > 3.5 && !inOwnThird
            ? ActionType.THROUGH_BALL
            : ActionType.LOW_PASS;
      }
    }

    const isMidOrLongLink = d >= 15.0 && d <= 54.0;
    const isAerialBypassLob =
      passStyle === ActionType.LOB_PASS &&
      (isBoxCrasherTarget || isCloseSoftLobChip || isMidLobOpportunity || isLongPassOpportunity || isValidWideExpansion);
    const laneZipMult = isAerialBypassLob
      ? isBoxCrasherTarget || isCrossFieldFlankSwitch
        ? 0.24
        : 0.68
      : isMidOrLongLink
        ? 0.62
        : 1.0;
    const effPenalty = isAerialBypassLob ? Math.min(penalty, 4.5) : penalty;
    const effProb = pComplete * clamp(1.0 - effPenalty * 0.13 * laneZipMult, 0.20, 1.0);

    const oneTwoReturnBonus =
      rt.oneTwoRunners.has(mate.id) && pComplete > 0.46 ? 0.34 * arch.associativeDrive : 0;
    const throughSpeedBonus =
      passStyle === ActionType.THROUGH_BALL
        ? (0.32 + (spaceBehindLine >= 14.0 ? 0.16 * skillsRt.normSpeed[getSkillSlot22(mate)] : 0)) *
          clamp(0.92 + 0.18 * atkW.verticality, 0.90, 1.38)
        : isAerialBypassLob && isGapRunner && (penalty >= 1.15 || isBoxCrasherTarget)
          ? 0.24 * clamp(0.92 + 0.18 * atkW.verticality, 0.90, 1.32)
          : 0;
    const midLengthLinkBonus =
      isMidOrLongLink && pComplete >= 0.58 && mateClosestDefDist >= 4.4 && (forwardProgression > 3.8 || isValidWideExpansion)
        ? 0.24 * arch.visionWeight
        : 0;
    const wideStretchBonus =
      isValidWideExpansion && lateralSpan >= 20.0 && pComplete >= 0.62
        ? 0.14 * arch.switchVision
        : 0;

    const lateralUpDownPenalty =
      !inAnyCrossZone && !isValidWideExpansion && lateralSpan > 13.5 && forwardProgression < lateralSpan * 0.32
        ? clamp((lateralSpan - 13.5) * 0.020, 0, 0.26)
        : 0;

    // Disallow illogical long or blind no-look back-passes: only recycle backward under genuine immediate pressure
    const passBodyCos =
      ((mate.pos.x - carrier.pos.x) * Math.cos(carrier.pelvisYaw) +
        (mate.pos.z - carrier.pos.z) * Math.sin(carrier.pelvisYaw)) /
      Math.max(0.5, d);
    const carrierCornered = !isBreakawayOrRearChasedCre && closestDefDist < 2.25 && openDribbleRunway < 3.5;
    const blindUnpressuredBackPass =
      passBodyCos < -0.15 && forwardProgression < -0.5 && closestDefDist > 2.35 && !inBylineCutbackZone;
    const disallowBackwardOption =
      !inCornerPocketDanger &&
      ((hasOpenGoalFrontCre && !inBylineCutbackZone && forwardProgression < 1.5) ||
        blindUnpressuredBackPass ||
        (forwardProgression < -8.0 && !inOwnThird) ||
        (forwardProgression < -3.0 && !carrierCornered));

    if (!disallowBackwardOption && effProb > (inOwnThird ? 0.56 : 0.36)) {
      const packing = computeNormalizedPacking(carrier.pos.x, mate.pos.x, carrier.team, players);
      const tivVal = evaluateStructuralPassTIVZeroGC(
        carrier,
        mate,
        mate.pos.x,
        mate.pos.z,
        state,
        rt
      );
      const tivPrior = rt.opportunity.carTivPrior[teamIdx] || 1.0;
      const strideSyncBonus = computeStrideTouchSyncGainZeroGC(carrier, closestDefDist) * 0.45;
      const backwardPassPenalty =
        (forwardProgression < 1.5 ? clamp((1.5 - forwardProgression) * 0.024, 0, 0.28) : 0) +
        (passBodyCos < -0.15 && !inBylineCutbackZone ? 0.24 : 0);

      const isReturnToPasser =
        mateSlot >= 0 &&
        mateSlot === rt.attacking.prevPasserSlot[teamIdx] &&
        !isBoxCrasherTarget &&
        !inBylineCutbackZone &&
        closestDefDist > 2.25;
      const ticTacStreakPenalty =
        rt.attacking.probePassStreak[teamIdx] >= 2 &&
        forwardProgression < 4.5 &&
        !isBoxCrasherTarget &&
        !isLongPassOpportunity &&
        !isSwitchCandidate &&
        closestDefDist > 2.15
          ? 0.28
          : 0;
      const pingPongPenalty = (isReturnToPasser ? 0.36 : 0) + ticTacStreakPenalty;
      const openMidfieldHighwayPassDamp =
        openDribbleRunway >= 12.0 &&
        closestDefDist >= 5.0 &&
        carrierGoalDist > 26.0 &&
        !inAnyCrossZone &&
        !isBoxCrasherTarget &&
        forwardProgression < 12.0 &&
        mate.pos.x * dir < 26.0
          ? 0.12
          : 0;

      const groundPassFlowBonus =
        passStyle === ActionType.LOW_PASS && penalty < 1.15 && pComplete >= 0.50
          ? 0.36
          : passStyle === ActionType.THROUGH_BALL && penalty < 1.20 && pComplete >= 0.48
            ? 0.26
            : 0;
      const tacticalAerialVarietyBonus =
        isBoxCrasherTarget && passStyle === ActionType.LOB_PASS
          ? 0.34
          : isAerialBypassLob && isCrossFieldFlankSwitch
            ? 0.24
            : isAerialBypassLob && penalty >= 1.25
              ? 0.04
              : 0;
      const nonBoxLobPenalty =
        passStyle === ActionType.LOB_PASS && !isBoxCrasherTarget && !isCrossFieldFlankSwitch && penalty < 0.72
          ? 0.16
          : 0;

      const packingWeight =
        isAerialBypassLob && !isBoxCrasherTarget && !isCrossFieldFlankSwitch ? 1.55 : 3.7;
      const rawProgUtil =
        (effProb *
          (0.29 +
            deltaEPV * 4.0 * arch.visionWeight * clamp(0.88 + 0.14 * atkW.verticality, 0.78, 1.28) +
            packing * packingWeight * arch.visionWeight +
            tivVal.totalCreativeBonus * 0.26 * tivPrior +
            strideSyncBonus +
            midLengthLinkBonus +
            wideStretchBonus +
            cutbackBonus +
            crossPassionBonus +
            seamExploitBonus +
            lockBonus +
            callBonus +
            oneTwoReturnBonus +
            groundPassFlowBonus +
            tacticalAerialVarietyBonus +
            throughSpeedBonus) -
          (1.0 - effProb) * (inOwnThird ? 0.36 : 0.19) -
          backwardPassPenalty -
          lateralUpDownPenalty -
          pingPongPenalty -
          nonBoxLobPenalty -
          openMidfieldHighwayPassDamp) *
          perceptionConf +
        hysteresisBonus;

      if (rawProgUtil > bestLineBreakUtil) {
        bestLineBreakUtil = clamp(rawProgUtil, 0, 1.15);
        bestLineBreakMate = mate;
        bestLineBreakAction = passStyle;
        const farRunFactor = clamp((d - 16.0) / 34.0, 0, 1);
        const leadSec =
          passStyle === ActionType.THROUGH_BALL
            ? 0.52 + farRunFactor * 0.38
            : passStyle === ActionType.LOB_PASS && (isBoxCrasherTarget || isGapRunner)
              ? 0.56 + farRunFactor * 0.24
              : passStyle === ActionType.LOB_PASS
                ? 0.34
                : 0.18;
        const extraLeadX =
          passStyle === ActionType.THROUGH_BALL
            ? dir * clamp(2.4 + farRunFactor * 3.0 + Math.min(1.0, spaceBehindLine * 0.06), 2.4, 6.2)
            : passStyle === ActionType.LOB_PASS && isGapRunner
              ? dir * clamp(2.1 + farRunFactor * 2.2, 2.1, 4.8)
              : isBoxCrasherTarget
                ? dir * 1.15
                : 0;
        const rawLeadX = mate.pos.x + mate.vel.x * leadSec + extraLeadX;
        const safeLeadX =
          rawLeadX * dir > onsideCapAtt
            ? onsideCapAtt * dir
            : clamp(rawLeadX, -PITCH_HALF_L + 2.5, PITCH_HALF_L - 2.2);
        const safeLeadZ = clamp(
          mate.pos.z + mate.vel.z * (leadSec * 0.85),
          -PITCH_HALF_W + 2.4,
          PITCH_HALF_W - 2.4
        );
        const aimDist = Math.hypot(safeLeadX - carrier.pos.x, safeLeadZ - carrier.pos.z);
        bestLineBreakAimX = safeLeadX - carrier.pos.x;
        bestLineBreakAimZ = safeLeadZ - carrier.pos.z;
        const rawCalibratedPower = calibratePassPower(
          carrier,
          Math.max(d, aimDist),
          passStyle,
          closestDefDist,
          penalty > 0.85 || passStyle === ActionType.THROUGH_BALL
        );
        // Modulate LOB_PASS power01 to unlock High Lofted Lobs (0.30..0.43), Standard Lobs (0.47..0.61), and Low Driven Lobs (0.67..0.86)
        bestLineBreakPower =
          passStyle === ActionType.LOB_PASS
            ? lobArcTier === 2
              ? clamp(Math.min(rawCalibratedPower, 0.32 + farRunFactor * 0.11), 0.28, 0.43)
              : lobArcTier === 0
                ? clamp(Math.max(rawCalibratedPower, 0.67 + farRunFactor * 0.14), 0.66, 0.88)
                : clamp(rawCalibratedPower, 0.46, 0.62)
            : rawCalibratedPower;
      }
    }

    const forwardDelta = (mate.pos.x - carrier.pos.x) * dir;
    if (
      !isBreakawayOrRearChasedCre &&
      !hasOpenGoalFrontCre &&
      (closestDefDist < 2.65 || (closestDefDist < 3.4 && openDribbleRunway < 2.4)) &&
      (passBodyCos >= -0.35 || closestDefDist < 2.10) &&
      forwardDelta <= 4.0 &&
      forwardDelta >= -8.5 &&
      d <= 14.5 &&
      lateralSpan <= 13.5 &&
      effProb > 0.68 &&
      penalty < 1.15
    ) {
      const bodyAlignScale = passBodyCos < -0.10 ? 0.58 : 1.0;
      const recScore =
        effProb *
        bodyAlignScale *
        (0.32 + pComplete * 0.16 + (closestDefDist < 2.6 ? 0.18 : 0.06) + Math.max(0, forwardDelta) * 0.02) *
        perceptionConf *
        clamp(0.85 + 0.15 * atkW.probePatience, 0.7, 1.25);
      if (recScore > bestRecycleUtil) {
        bestRecycleUtil = clamp(recScore, 0, 0.82);
        bestRecycleMate = mate;
        bestRecyclePower = calibratePassPower(carrier, d, ActionType.LOW_PASS, closestDefDist, false);
      }
    }

    const mateSpd = Math.hypot(mate.vel.x, mate.vel.z);
    if (!imminentPressure && (mateSpd > 2.2 || defenderCommittingSpeed > 1.1) && d <= 36.0) {
      const futXRaw = mate.pos.x + mate.vel.x * horizon;
      const futX =
        futXRaw * dir > onsideCapAtt ? onsideCapAtt * dir : clamp(futXRaw, -PITCH_HALF_L + 3, PITCH_HALF_L - 3);
      const futZ = clamp(mate.pos.z + mate.vel.z * horizon, -PITCH_HALF_W + 2.5, PITCH_HALF_W - 2.5);

      const futPen = evaluatePredictedLaneBlockPenalty(
        _scratchFutureCarrier.x,
        _scratchFutureCarrier.z,
        futX,
        futZ,
        carrier.team,
        players,
        horizon
      );
      const futSafety = clamp(1.0 - futPen * 0.14, 0.12, 1.0);
      const futPPCF = sampleCachedPPCF(futX, futZ, carrier.team, rt);
      const futEPV = computeDynamicEPV(futX, futZ, carrier.team, futPPCF);
      const valFuture =
        futPPCF * futSafety * futEPV +
        (defenderCommittingSpeed > 1.3 && futPen < penalty - 0.35 ? 0.035 : 0);
      const slope = (valFuture - effProb * mateEPV) / horizon;
      if (slope > bestPausaSlope && futPPCF * futSafety > 0.48) {
        bestPausaSlope = slope;
        bestPausaMate = mate;
      }
    }
  }

  // 5. 2-Step Third-Man Rollout (A -> B -> C)
  let bestTwoStepUtil = 0;
  let bestWallB: PlayerState | null = null;
  let bestRunnerC: PlayerState | null = null;
  let bestThirdTargetX = 0;
  let bestThirdTargetZ = 0;
  let bestWallPower = 0.5;

  const inDirectGoalRushOpening =
    carrierGoalDist <= 21.5 && Math.abs(carrier.pos.z) < 15.5 && closestDefDist > 2.45;
  const inUnpressuredBreakawayHighway =
    hasClearBreakawaySpace && openDribbleRunway >= 12.5 && closestDefDist >= 5.5 && carrierGoalDist > 25.0;
  if (!inOwnThird && !thirdMan.active && !inDirectGoalRushOpening && !inUnpressuredBreakawayHighway) {
    for (let bIdx = 0; bIdx < players.length; bIdx++) {
      const wallB = players[bIdx];
      if (
        wallB.team !== carrier.team ||
        wallB.id === carrier.id ||
        wallB.role === PlayerRole.GK ||
        isPlayerSentOff(state, wallB.id) ||
        isPlayerOffside(wallB, liveOffsideLineX, rt)
      ) {
        continue;
      }

      if ((wallB.pos.x - carrier.pos.x) * dir < -4.5 && closestDefDist > 2.6) continue;
      const dAB = distXZ(carrier.pos, wallB.pos);
      if (dAB < 4.2 || dAB > 24.0) continue;
      const hasCachedB = bIdx < 22 && _cachedMateValid[bIdx] === 1;
      const penAB = hasCachedB
        ? _cachedMateLanePen[bIdx]
        : evaluatePassLaneBlockPenalty(carrier.pos, wallB.pos, carrier.team, players).penalty;
      if (penAB > 1.8) continue;

      const tAB = clamp(dAB / 17.2, 0.24, 1.25);
      const rawPAB = hasCachedB
        ? _cachedMatePComplete[bIdx]
        : evaluatePitchControlAt(wallB.pos.x, wallB.pos.z, tAB, carrier.team, state, rt);
      const pAB = rawPAB * clamp(1.0 - penAB * 0.14, 0.2, 1.0);
      if (pAB < 0.56) continue;
      const confB = samplePerceptionConfidence(carrier, wallB, buf);
      let mapLoaded = false;
      let mapRunnerId: string | null = null;
      let mapBonusVal = 0;
      let mapTargetX = 0;
      let mapTargetZ = 0;

      for (let cIdx = 0; cIdx < players.length; cIdx++) {
        const runnerC = players[cIdx];
        if (
          runnerC.team !== carrier.team ||
          runnerC.id === carrier.id ||
          runnerC.id === wallB.id ||
          runnerC.role === PlayerRole.GK ||
          isPlayerSentOff(state, runnerC.id) ||
          isPlayerOffside(runnerC, liveOffsideLineX, rt)
        ) {
          continue;
        }

        const leadC = (runnerC.role === PlayerRole.ST || runnerC.role === PlayerRole.WG ? 5.5 : 4.2) * dir;
        const rawTargetX = runnerC.pos.x + runnerC.vel.x * tAB + leadC;
        const cTargetX =
          rawTargetX * dir > onsideCapAtt ? onsideCapAtt * dir : clamp(rawTargetX, -PITCH_HALF_L + 4, PITCH_HALF_L - 4);
        const cTargetZ = clamp(runnerC.pos.z + runnerC.vel.z * (tAB * 0.7), -PITCH_HALF_W + 3, PITCH_HALF_W - 3);
        if ((cTargetX - carrier.pos.x) * dir < 7.5) continue;

        const dBC = Math.hypot(cTargetX - wallB.pos.x, cTargetZ - wallB.pos.z);
        if (dBC < 4.5 || dBC > 30.0) continue;

        const ppcfC = sampleCachedPPCF(cTargetX, cTargetZ, carrier.team, rt);
        if (ppcfC < 0.44) continue;

        _scratchPtA.x = cTargetX;
        _scratchPtA.y = 0;
        _scratchPtA.z = cTargetZ;
        const { penalty: penBC } = evaluatePassLaneBlockPenalty(wallB.pos, _scratchPtA, carrier.team, players);
        if (penBC > 2.1) continue;

        const jointProb = pAB * ppcfC * clamp(1.0 - penBC * 0.13, 0.2, 1.0);
        if (jointProb < 0.36) continue;

        if (!mapLoaded) {
          mapLoaded = true;
          const mapNiche = selectBestMapElitesThirdManZeroGC(carrier, wallB, state, rt);
          mapRunnerId = mapNiche.found && mapNiche.runner ? mapNiche.runner.id : null;
          mapBonusVal = mapNiche.found ? clamp(mapNiche.fitness * 0.18, 0, 0.14) : 0;
          mapTargetX = mapNiche.targetX;
          mapTargetZ = mapNiche.targetZ;
        }

        const { penalty: directPenAC } = evaluatePassLaneBlockPenalty(carrier.pos, _scratchPtA, carrier.team, players);
        const shadowBypassGain = clamp((directPenAC - penBC) * 0.045, 0, 0.22);
        const epvC = computeDynamicEPV(cTargetX, cTargetZ, carrier.team, ppcfC);
        const packingAC = computeNormalizedPacking(carrier.pos.x, cTargetX, carrier.team, players);
        const isMapMatch = mapRunnerId === runnerC.id;
        const mapElitesBonus = isMapMatch ? mapBonusVal : 0;
        const twoStepScore =
          (jointProb *
            (0.32 +
              (epvC - curEPV) * 4.4 * arch.visionWeight +
              packingAC * 3.6 +
              shadowBypassGain +
              mapElitesBonus +
              0.12 * arch.associativeDrive) -
            (1.0 - jointProb) * 0.18) *
          confB;

        if (twoStepScore > bestTwoStepUtil) {
          bestTwoStepUtil = clamp(twoStepScore, 0, 1.14);
          bestWallB = wallB;
          bestRunnerC = runnerC;
          bestThirdTargetX = isMapMatch ? mapTargetX : cTargetX;
          bestThirdTargetZ = isMapMatch ? mapTargetZ : cTargetZ;
          bestWallPower = calibratePassPower(carrier, dAB, ActionType.LOW_PASS, closestDefDist, true);
        }
      }
    }
  }

  // 6. Composure Hold & Look Around ("La Pausa") when carrier has time and space without a wide-open breakaway sprint lane
  const noUrgentKillerPassYet =
    bestLineBreakUtil < 0.64 && bestSwitchUtil < 0.62 && bestTwoStepUtil < 0.62;
  const shouldComposureHold =
    hasTimeAndSpaceToHold &&
    canSustainLaPausa &&
    !isStrongSideOverloaded &&
    !inAnyCrossZone &&
    buf.laPausaTimers[slot] <= 0 &&
    sc.laPausaCooldowns[slot] <= 0 &&
    (noUrgentKillerPassYet || (bestPausaMate !== null && bestPausaSlope > 0.025));

  if (shouldComposureHold) {
    const rawDur = clamp(
      (0.38 + (bestPausaSlope > 0 ? bestPausaSlope * 1.4 : 0.18) * arch.pausaAffinity) *
        clamp(0.85 + 0.2 * atkW.pausaBias, 0.70, 1.30),
      0.38,
      0.85
    );
    const holdRefX = bestPausaMate ? bestPausaMate.pos.x : oppGoalX;
    const holdRefZ = bestPausaMate ? bestPausaMate.pos.z : carrier.pos.z * 0.25;
    const decoyYaw = computeIllusionistDecoyPelvisYawZeroGC(
      carrier,
      holdRefX,
      holdRefZ,
      closestDef ? closestDef.pos.z : null
    );

    buf.laPausaTimers[slot] = rawDur;
    buf.decoyPelvisYaws[slot] = decoyYaw;
    buf.laPausaTargetSlot[slot] = bestPausaMate ? getSlot22(bestPausaMate) : -1;

    _scratchDecision.hypothesis = CreativeHypothesis.LA_PAUSA_BAIT;
    _scratchDecision.targetMate = bestPausaMate;
    _scratchDecision.desiredSpeedScale = 0.44;
    _scratchDecision.wantSprint = false;
    _scratchDecision.hasDecoyPelvis = true;
    _scratchDecision.desiredPelvisYaw = decoyYaw;
    _scratchDecision.score = 0.72;
    buf.activeHypothesis[slot] = CreativeHypothesis.LA_PAUSA_BAIT;
    return _scratchDecision;
  }

  // 7. INV-C8 Balance & Braking-Cut Pass Gate + Opportunity Sprint-Dribbling Utility
  const unstableForNonEmergencyPass =
    !imminentPressure && (carrier.brakingCutTimer > 0 || carrier.balance < 0.66);
  const strengthHoldBias =
    closestDefDist < 3.2
      ? effStr >= 0.82
        ? 0.09
        : effStr <= 0.72
          ? -0.09
          : 0
      : 0;
  const distToOppGoal = Math.hypot(oppGoalX - carrier.pos.x, carrier.pos.z);
  const isWingerWideThreat =
    (carrier.role === PlayerRole.WG || Math.abs(carrier.pos.z) > 13.5) &&
    Math.abs(carrier.pos.z) > 10.5 &&
    carrier.pos.x * dir > 12.0 &&
    creativeBoxCrasherCount >= 1 &&
    (inWhippedCrossZone || inDrivenLowCrossZone || inBylineCutbackZone);
  const wingerShouldSprintToCrossSpot =
    isWingerWideThreat &&
    carrier.pos.x * dir < PITCH_HALF_L - 44.0 &&
    openDribbleRunway >= 6.8 &&
    closestDefDist >= 4.2 &&
    !inBylineCutbackZone;
  const wingerCarryScale =
    isWingerWideThreat && !wingerShouldSprintToCrossSpot
      ? inBylineCutbackZone
        ? 0.34
        : 0.42
      : 1.0;
  const wingerSprintAdvanceBonus = wingerShouldSprintToCrossSpot ? 0.22 : 0;
  const shotZoneTaper =
    distToOppGoal <= 20.5 ? 0 : clamp((distToOppGoal - 20.5) / 7.5, 0, 1);
  const opportunitySpace01 =
    openDribbleRunway >= 3.4 &&
    forwardCos > 0.10 &&
    (!inOwnThird || openDribbleRunway >= 5.5) &&
    !inCornerPocketDanger
      ? clamp((openDribbleRunway - 3.2) / 9.5, 0, 1) * shotZoneTaper
      : 0;
  const opportunityDribbleBoost =
    (opportunitySpace01 > 0
      ? 0.11 +
        opportunitySpace01 * (0.16 + dribbleSkill01 * 0.12) +
        clamp((atkW.dribbleAggression - 0.85) * 0.10, -0.02, 0.08)
      : 0) * wingerCarryScale;
  const hasWideOpenMidfieldHighway =
    !(isWingerWideThreat && !wingerShouldSprintToCrossSpot) &&
    openDribbleRunway >= 12.0 &&
    closestDefDist >= 7.5 &&
    forwardCos > 0.25 &&
    distToOppGoal > 24.0 &&
    !inCornerPocketDanger;
  const wideOpenHighwayBonus =
    hasWideOpenMidfieldHighway
      ? 0.28
      : !(isWingerWideThreat && !wingerShouldSprintToCrossSpot) && openDribbleRunway >= 10.5 && closestDefDist >= 4.5 && !inCornerPocketDanger
        ? 0.14
        : 0;
  const cornerDragPenalty =
    inCornerPocketDanger && dribbleDirZ * sideSign > -0.28 ? 0.34 : 0;
  const extremeFlankTrapPenalty = strongSideOpponents >= 5 ? 0.14 : 0;
  const carryUtil = clamp(
    ((closestDefDist > 2.6
      ? 0.34
      : isPressEscapeTurn
      ? 0.40 * arch.pressResistance
      : openDribbleRunway >= 3.8 && forwardCos > 0.16
      ? 0.35
      : 0.18) *
      (isWingerWideThreat && !wingerShouldSprintToCrossSpot ? 0.72 : 1.0)) +
      opportunityDribbleBoost +
      wideOpenHighwayBonus +
      wingerSprintAdvanceBonus -
      cornerDragPenalty -
      extremeFlankTrapPenalty +
      (prevIntent?.key === 'CARRY' && !inCornerPocketDanger && !(isWingerWideThreat && !wingerShouldSprintToCrossSpot) ? 0.08 : 0) +
      strengthHoldBias,
    0,
    1.04
  );

  if (unstableForNonEmergencyPass) {
    _scratchDecision.hypothesis = isPressEscapeTurn
      ? CreativeHypothesis.PRESS_ESCAPE_FEINT
      : CreativeHypothesis.CARRY_SHIELD;
    _scratchDecision.desiredSpeedScale = 0.94;
    _scratchDecision.wantSprint = carrier.stamina > 10 && carrier.anaerobicBuffer > 0.04;
    _scratchDecision.score = Math.max(0.45, carryUtil);
    buf.activeHypothesis[slot] = _scratchDecision.hypothesis;
    return _scratchDecision;
  }

  // 8. Hypothesis Arbitration
  const difficultySharpness = clamp(cfg.aiPassAccuracy, 0.82, 1.0);

  if (
    bestSwitchMate &&
    bestSwitchUtil * difficultySharpness >= bestLineBreakUtil - 0.03 &&
    bestSwitchUtil >= bestTwoStepUtil - 0.04 &&
    bestSwitchUtil >= carryUtil &&
    bestSwitchUtil > 0.46
  ) {
    sc.lobSwitchCooldown[teamIdx] = 6.5;
    _scratchDecision.hypothesis = CreativeHypothesis.WEAK_SIDE_SWITCH;
    _scratchDecision.shouldExecutePass = true;
    _scratchDecision.action = bestSwitchAction;
    _scratchDecision.targetMate = bestSwitchMate;
    _scratchDecision.aimX = bestSwitchMate.pos.x + bestSwitchMate.vel.x * 0.45 - carrier.pos.x;
    _scratchDecision.aimZ = bestSwitchMate.pos.z + bestSwitchMate.vel.z * 0.45 - carrier.pos.z;
    _scratchDecision.power = bestSwitchPower;
    _scratchDecision.score = bestSwitchUtil;
    buf.activeHypothesis[slot] = CreativeHypothesis.WEAK_SIDE_SWITCH;
    return _scratchDecision;
  }

  if (
    bestWallB &&
    bestRunnerC &&
    bestTwoStepUtil >= bestLineBreakUtil + 0.025 &&
    bestTwoStepUtil >= carryUtil &&
    bestTwoStepUtil > 0.45
  ) {
    _scratchDecision.hypothesis = CreativeHypothesis.TWO_STEP_THIRD_MAN_BOUNCE;
    _scratchDecision.shouldExecutePass = true;
    _scratchDecision.action = ActionType.LOW_PASS;
    _scratchDecision.targetMate = bestWallB;
    _scratchDecision.aimX = bestWallB.pos.x - carrier.pos.x;
    _scratchDecision.aimZ = bestWallB.pos.z - carrier.pos.z;
    _scratchDecision.power = bestWallPower;
    _scratchDecision.score = bestTwoStepUtil;
    _scratchDecision.isTwoStepWallBounce = true;
    _scratchDecision.thirdManRunner = bestRunnerC;
    _scratchDecision.thirdManTargetX = bestThirdTargetX;
    _scratchDecision.thirdManTargetZ = bestThirdTargetZ;
    buf.activeHypothesis[slot] = CreativeHypothesis.TWO_STEP_THIRD_MAN_BOUNCE;
    return _scratchDecision;
  }

  if (
    bestLineBreakMate &&
    (!hasWideOpenMidfieldHighway || (bestLineBreakMate.pos.x - carrier.pos.x) * dir >= 15.0) &&
    bestLineBreakUtil >= carryUtil - 0.04 &&
    (bestLineBreakUtil > 0.33 || (closestDefDist < 3.4 && bestLineBreakUtil > 0.29))
  ) {
    _scratchDecision.hypothesis = CreativeHypothesis.PROGRESSIVE_LINE_BREAK;
    _scratchDecision.shouldExecutePass = true;
    _scratchDecision.action = bestLineBreakAction;
    _scratchDecision.targetMate = bestLineBreakMate;
    _scratchDecision.aimX = bestLineBreakAimX;
    _scratchDecision.aimZ = bestLineBreakAimZ;
    _scratchDecision.power = bestLineBreakPower;
    _scratchDecision.score = bestLineBreakUtil;
    _scratchDecision.bypassComposure =
      imminentPressure ||
      bestLineBreakAction === ActionType.THROUGH_BALL ||
      bestLineBreakAction === ActionType.LOB_PASS ||
      inAnyCrossZone;
    buf.activeHypothesis[slot] = CreativeHypothesis.PROGRESSIVE_LINE_BREAK;
    return _scratchDecision;
  }

  if (
    bestRecycleMate &&
    closestDefDist < 2.25 &&
    openDribbleRunway < 3.8 &&
    (distToOppGoal > 26.0 || closestDefDist < 1.95) &&
    bestRecycleUtil > carryUtil * 0.98 &&
    bestRecycleUtil > 0.42
  ) {
    _scratchDecision.hypothesis = CreativeHypothesis.RECYCLE_PIVOT;
    _scratchDecision.shouldExecutePass = true;
    _scratchDecision.action = ActionType.LOW_PASS;
    _scratchDecision.targetMate = bestRecycleMate;
    _scratchDecision.aimX = bestRecycleMate.pos.x - carrier.pos.x;
    _scratchDecision.aimZ = bestRecycleMate.pos.z - carrier.pos.z;
    _scratchDecision.power = bestRecyclePower;
    _scratchDecision.score = bestRecycleUtil;
    _scratchDecision.bypassComposure = imminentPressure;
    buf.activeHypothesis[slot] = CreativeHypothesis.RECYCLE_PIVOT;
    return _scratchDecision;
  }

  if (isPressEscapeTurn) {
    buf.feintTimers[slot] = 0.28;
    buf.feintExitAngles[slot] = bestDribbleAngle;
    _scratchDecision.hypothesis = CreativeHypothesis.PRESS_ESCAPE_FEINT;
    if (isBlockedAhead) {
      _scratchDecision.wantSprint = false;
      _scratchDecision.desiredSpeedScale = 0.42;
    } else {
      _scratchDecision.wantSprint =
        (curSpd <= 4.05 || Math.abs(wrapAngle(bestDribbleAngle - velHeading)) < 0.95) &&
        carrier.stamina > 16 &&
        carrier.anaerobicBuffer > 0.06;
      _scratchDecision.desiredSpeedScale = 1.0;
    }
  } else {
    _scratchDecision.hypothesis = CreativeHypothesis.CARRY_SHIELD;
  }

  _scratchDecision.score = carryUtil;
  buf.activeHypothesis[slot] = _scratchDecision.hypothesis;
  return _scratchDecision;
}

function mapZToFiveLaneIndex(worldZ: number): number {
  const outer = PITCH_HALF_W * 0.56;
  const inner = PITCH_HALF_W * 0.18;
  if (worldZ < -outer) return 0;
  if (worldZ < -inner) return 1;
  if (worldZ <= inner) return 2;
  if (worldZ <= outer) return 3;
  return 4;
}

export function updateRondoAndLaneOccupancy(
  state: MatchEngineState,
  rt: AIBrainRuntime
): void {
  const buf = rt.creativity;
  const { players, ball } = state;

  buf.laneOccupancyHome.fill(0);
  buf.laneOccupancyAway.fill(0);
  buf.rhombusHomeSlot22.fill(-1);
  buf.rhombusAwaySlot22.fill(-1);

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) continue;
    const laneIdx = mapZToFiveLaneIndex(p.pos.z);
    if (p.team === TeamSide.HOME) buf.laneOccupancyHome[laneIdx]++;
    else buf.laneOccupancyAway[laneIdx]++;
  }

  if (ball.ownerId === null) return;
  const carrier = findPlayerByIdZeroGC(players, ball.ownerId);
  if (!carrier || isPlayerSentOff(state, carrier.id)) return;

  const team = carrier.team;
  const dir = getAttackDir(team);
  const tac = team === TeamSide.HOME ? rt.homeTactics : rt.awayTactics;
  const offsideLineX = team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
  const onsideCapX = clamp(offsideLineX * dir - 0.85, 2.0, PITCH_HALF_L - 4.5) * dir;

  const distScale =
    tac.buildUp === BuildUpStyle.SHORT_PASSING ? 0.86 : tac.buildUp === BuildUpStyle.COUNTER ? 1.14 : 1.0;
  const cx = clamp(carrier.pos.x + carrier.vel.x * 0.25, -PITCH_HALF_L + 5, PITCH_HALF_L - 5);
  const cz = clamp(carrier.pos.z + carrier.vel.z * 0.25, -PITCH_HALF_W + 4, PITCH_HALF_W - 4);

  const outX = team === TeamSide.HOME ? buf.rhombusHomeX : buf.rhombusAwayX;
  const outZ = team === TeamSide.HOME ? buf.rhombusHomeZ : buf.rhombusAwayZ;
  const outSlots = team === TeamSide.HOME ? buf.rhombusHomeSlot22 : buf.rhombusAwaySlot22;

  const inDefBuildUp =
    carrier.role === PlayerRole.GK ||
    carrier.role === PlayerRole.CB ||
    carrier.role === PlayerRole.FB ||
    carrier.pos.x * dir < -8.0;
  const rawVX0 = cx + dir * ((inDefBuildUp ? 8.5 : 6.8) * distScale);
  const rawVZ0 = cz - (inDefBuildUp ? 12.2 : 13.0) * distScale;
  const rawVX1 = cx + dir * ((inDefBuildUp ? 8.5 : 6.8) * distScale);
  const rawVZ1 = cz + (inDefBuildUp ? 12.2 : 13.0) * distScale;
  const rawVX2 = inDefBuildUp ? cx + dir * (2.6 * distScale) : cx - dir * (6.2 * distScale);
  const rawVZ2 = inDefBuildUp
    ? Math.abs(cz) > 9.0
      ? cz - Math.sign(cz) * 13.5
      : cz >= 0
        ? -13.0
        : 13.0
    : Math.abs(cz) > 10.0
      ? cz - Math.sign(cz) * 9.0
      : cz >= 0
        ? -8.5
        : 8.5;
  const rawVX3 = cx + dir * ((inDefBuildUp ? 17.5 : 15.5) * distScale);
  const rawVZ3 =
    Math.abs(cz) > 12.0
      ? cz - Math.sign(cz) * 11.5
      : cz >= 0
        ? -5.5
        : 5.5;

  outX[0] = clamp((rawVX0 - onsideCapX) * dir > 0 ? onsideCapX : rawVX0, -PITCH_HALF_L + 3.5, PITCH_HALF_L - 3.5);
  outZ[0] = clamp(cz < -PITCH_HALF_W + 10.0 ? cz + 10.5 : rawVZ0, -PITCH_HALF_W + 2.8, PITCH_HALF_W - 2.8);
  outX[1] = clamp((rawVX1 - onsideCapX) * dir > 0 ? onsideCapX : rawVX1, -PITCH_HALF_L + 3.5, PITCH_HALF_L - 3.5);
  outZ[1] = clamp(cz > PITCH_HALF_W - 10.0 ? cz - 10.5 : rawVZ1, -PITCH_HALF_W + 2.8, PITCH_HALF_W - 2.8);
  outX[2] = clamp(rawVX2, -PITCH_HALF_L + 4.5, PITCH_HALF_L - 6.0);
  outZ[2] = clamp(rawVZ2, -PITCH_HALF_W + 3.0, PITCH_HALF_W - 3.0);
  outX[3] = clamp((rawVX3 - onsideCapX) * dir > 0 ? onsideCapX : rawVX3, -PITCH_HALF_L + 5.0, PITCH_HALF_L - 4.0);
  outZ[3] = clamp(rawVZ3, -PITCH_HALF_W + 3.5, PITCH_HALF_W - 3.5);

  _scratchPtA.x = cx;
  _scratchPtA.y = 0;
  _scratchPtA.z = cz;
  for (let v = 0; v < 4; v++) {
    _scratchPtB.x = outX[v];
    _scratchPtB.y = 0;
    _scratchPtB.z = outZ[v];
    const { penalty, lateralClearSide } = evaluatePassLaneBlockPenalty(_scratchPtA, _scratchPtB, team, players);
    if (penalty > 1.6) {
      outZ[v] = clamp(outZ[v] + lateralClearSide * 3.0, -PITCH_HALF_W + 2.5, PITCH_HALF_W - 2.5);
    }
  }

  _candidateUsed.fill(0);
  const minTeamSlot = team === TeamSide.HOME ? 0 : 11;
  const maxTeamSlot = team === TeamSide.HOME ? 10 : 21;

  for (let v = 0; v < 4; v++) {
    let bestPlayerSlot = -1;
    let bestCost = Infinity;

    for (let i = 0; i < players.length; i++) {
      const m = players[i];
      if (
        m.team !== team ||
        m.id === carrier.id ||
        m.role === PlayerRole.GK ||
        m.slideTimer > 0 ||
        isPlayerSentOff(state, m.id) ||
        rt.oneTwoRunners.has(m.id)
      ) {
        continue;
      }
      // Keep wide wingers stretching touchlines instead of pulling them into central rondo support triangles
      if (m.role === PlayerRole.WG && Math.abs(m.pos.z - outZ[v]) > 10.5) continue;
      if (team === TeamSide.HOME && !state.aiAutoPlayActive && m.id === state.controlledPlayerId) continue;

      const mSlot = getSlot22(m);
      if (mSlot < minTeamSlot || mSlot > maxTeamSlot || _candidateUsed[mSlot]) continue;

      const d = Math.hypot(m.pos.x - outX[v], m.pos.z - outZ[v]);
      if (d > 54.0) continue;

      let roleBias = 0;
      if (v === 2 && (m.role === PlayerRole.CB || m.shirtNumber === 6)) roleBias = -4.2;
      if (v === 2 && m.role === PlayerRole.ST) roleBias = 7.5;
      if (v === 3 && (m.role === PlayerRole.ST || m.shirtNumber === 10)) roleBias = -3.8;
      if (v === 3 && m.role === PlayerRole.CB) roleBias = 9.0;
      if ((m.role === PlayerRole.WG || m.role === PlayerRole.FB) && Math.abs(m.pos.z - outZ[v]) > 8.0) {
        roleBias += 8.5;
      }

      const cost = d + roleBias;
      if (cost < bestCost) {
        bestCost = cost;
        bestPlayerSlot = mSlot;
      }
    }

    if (bestPlayerSlot >= minTeamSlot && bestPlayerSlot <= maxTeamSlot) {
      outSlots[v] = bestPlayerSlot;
      _candidateUsed[bestPlayerSlot] = 1;
    }
  }
}

export function computeCreativeOffBallSupport(
  p: PlayerState,
  carrier: PlayerState | null,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  ioTarget: Vec3
): OffBallCreativeResult {
  const buf = rt.creativity;
  const sc = getOrCreateSidecar(state);
  const { players } = state;
  const dir = getAttackDir(p.team);
  const slot = getSlot22(p);

  _scratchOffBall.applied = false;
  _scratchOffBall.wantSprint = false;
  _scratchOffBall.intent = p.tacticalIntent;
  _scratchOffBall.candidateForCall = false;
  _scratchOffBall.desiredPelvisYaw = undefined;
  _scratchOffBall.maneuver = OffBallManeuver.POSITIONAL_HOLD;

  if (p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) {
    ioTarget.x = clamp(ioTarget.x, -PITCH_HALF_L + 2.5, PITCH_HALF_L - 2.5);
    ioTarget.z = clamp(ioTarget.z, -PITCH_HALF_W + 2.0, PITCH_HALF_W - 2.0);
    return _scratchOffBall;
  }

  const offsideLineX = p.team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
  const onsideCapX = clamp(offsideLineX * dir - 0.72, 2.0, PITCH_HALF_L - 4.5) * dir;

  // 1. Curved Onside Third-Man Run (EC2 / INV-C3)
  const thirdMan = p.team === TeamSide.HOME ? rt.thirdManHome : rt.thirdManAway;
  if (thirdMan.active && thirdMan.runnerId === p.id) {
    let tx = thirdMan.targetPos.x || ioTarget.x;
    let tz = thirdMan.targetPos.z || ioTarget.z;
    const distToLine = (onsideCapX - p.pos.x) * dir;
    if ((tx - onsideCapX) * dir > 0) tx = onsideCapX;
    if (distToLine < 2.2) {
      tx = onsideCapX - dir * 0.35;
      tz = clamp(tz + (p.pos.z >= 0 ? -1 : 1) * 3.8, -PITCH_HALF_W + 3.0, PITCH_HALF_W - 3.0);
    }
    ioTarget.x = clamp(tx, -PITCH_HALF_L + 2.5, PITCH_HALF_L - 2.5);
    ioTarget.z = clamp(tz, -PITCH_HALF_W + 2.0, PITCH_HALF_W - 2.0);

    _scratchOffBall.applied = true;
    _scratchOffBall.wantSprint = p.stamina > 26;
    _scratchOffBall.intent = TacticalIntent.RUN_THROUGH;
    _scratchOffBall.candidateForCall = distToLine >= 0.4;
    _scratchOffBall.maneuver = OffBallManeuver.CURVED_ONSIDE_THIRD_MAN;
    return _scratchOffBall;
  }

  if (!carrier || carrier.team !== p.team || carrier.id === p.id) {
    ioTarget.x = clamp(ioTarget.x, -PITCH_HALF_L + 2.5, PITCH_HALF_L - 2.5);
    ioTarget.z = clamp(ioTarget.z, -PITCH_HALF_W + 2.0, PITCH_HALF_W - 2.0);
    return _scratchOffBall;
  }

  let tx = ioTarget.x;
  let tz = ioTarget.z;
  let wantSprint = false;
  let intent = p.tacticalIntent;
  let maneuver = OffBallManeuver.POSITIONAL_HOLD;
  let desiredPelvisYaw: number | undefined = undefined;

  const rSlots = p.team === TeamSide.HOME ? buf.rhombusHomeSlot22 : buf.rhombusAwaySlot22;
  const rX = p.team === TeamSide.HOME ? buf.rhombusHomeX : buf.rhombusAwayX;
  const rZ = p.team === TeamSide.HOME ? buf.rhombusHomeZ : buf.rhombusAwayZ;

  let assignedVertex = -1;
  for (let v = 0; v < 4; v++) {
    if (rSlots[v] === slot) {
      assignedVertex = v;
      break;
    }
  }

  if (assignedVertex >= 0) {
    const rondoWeightX = 0.54;
    const rondoWeightZ =
      p.role === PlayerRole.FB || p.role === PlayerRole.WG ? 0.34 : 0.48;
    tx = rX[assignedVertex] * rondoWeightX + tx * (1.0 - rondoWeightX);
    tz = rZ[assignedVertex] * rondoWeightZ + tz * (1.0 - rondoWeightZ);
    intent =
      assignedVertex === 2 && carrier.pos.x * dir > -8.0
        ? TacticalIntent.COVER_ROTATION
        : TacticalIntent.SUPPORT_POCKET;
    maneuver = OffBallManeuver.RONDO_TRIANGLE_SUPPORT;
    const dToVertex = Math.hypot(tx - p.pos.x, tz - p.pos.z);
    wantSprint = dToVertex > 2.6 && p.stamina > 24;

    if (dToVertex < 2.6) {
      const angToBall = Math.atan2(carrier.pos.z - p.pos.z, carrier.pos.x - p.pos.x);
      const angToGoal = dir === 1 ? 0 : Math.PI;
      desiredPelvisYaw = wrapAngle(angToBall + wrapAngle(angToGoal - angToBall) * 0.45);
    }
  }

  // 5-Lane Rotation (prefer spreading outward into open wide lanes when central lanes bunch)
  const laneOcc = p.team === TeamSide.HOME ? buf.laneOccupancyHome : buf.laneOccupancyAway;
  const targetLane = mapZToFiveLaneIndex(tz);
  if (laneOcc[targetLane] >= 2 && p.role !== PlayerRole.CB) {
    const leftLane = Math.max(0, targetLane - 1);
    const rightLane = Math.min(4, targetLane + 1);
    let bestAdj = targetLane;
    if (targetLane === 2) {
      bestAdj =
        laneOcc[leftLane] < laneOcc[rightLane]
          ? leftLane
          : laneOcc[rightLane] < laneOcc[leftLane]
            ? rightLane
            : tz < 0
              ? 1
              : 3;
    } else if (targetLane === 1 || targetLane === 3) {
      const outerLane = targetLane === 1 ? 0 : 4;
      const centerLane = 2;
      bestAdj = laneOcc[outerLane] <= laneOcc[centerLane] + 1 ? outerLane : centerLane;
    } else {
      bestAdj = laneOcc[leftLane] <= laneOcc[rightLane] ? leftLane : rightLane;
    }
    if (laneOcc[bestAdj] < laneOcc[targetLane]) {
      tz = tz * 0.42 + FIVE_LANE_CENTERS_Z[bestAdj] * 0.58;
      maneuver = OffBallManeuver.FIVE_LANE_ROTATION;
    }
  }

  // Tight-Marker Check-To-Feet & Fake-Check-Spin-Behind (yield to active Off-Ball v2 double-move FSM)
  const dCarrier = distXZ(p.pos, carrier.pos);
  if (dCarrier >= 6.5 && dCarrier <= 28.0 && p.role !== PlayerRole.CB && p.doubleMovePhase === 0) {
    let nearestMarker: PlayerState | null = null;
    let markerDist = 99;
    for (let i = 0; i < players.length; i++) {
      const opp = players[i];
      if (opp.team === p.team || opp.role === PlayerRole.GK) continue;
      const dOpp = distXZ(p.pos, opp.pos);
      if (dOpp < markerDist) {
        markerDist = dOpp;
        nearestMarker = opp;
      }
    }

    if (nearestMarker && markerDist < 2.25) {
      const toCarrierX = (carrier.pos.x - p.pos.x) / (dCarrier || 1);
      const toCarrierZ = (carrier.pos.z - p.pos.z) / (dCarrier || 1);
      const isForwardRunner = p.role === PlayerRole.ST || p.role === PlayerRole.WG;

      if (isForwardRunner && (onsideCapX - p.pos.x) * dir > 4.0 && p.stamina > 36) {
        if (sc.checkSpinPhases[slot] === 0) {
          sc.checkSpinPhases[slot] = 1;
          sc.checkSpinTimers[slot] = 0.65;
        }
        if (sc.checkSpinTimers[slot] > 0.34) {
          tx = p.pos.x + toCarrierX * 2.4;
          tz = p.pos.z + toCarrierZ * 2.4;
          wantSprint = false;
          intent = TacticalIntent.SUPPORT_POCKET;
        } else {
          tx = onsideCapX;
          tz = clamp(
            p.pos.z + (p.pos.z >= nearestMarker.pos.z ? 3.6 : -3.6),
            -PITCH_HALF_W + 3.0,
            PITCH_HALF_W - 3.0
          );
          wantSprint = true;
          intent = TacticalIntent.RUN_THROUGH;
        }
        maneuver = OffBallManeuver.FAKE_CHECK_SPIN_BEHIND;
      } else {
        const perpX = -toCarrierZ;
        const perpZ = toCarrierX;
        const markerSide = (nearestMarker.pos.x - p.pos.x) * perpX + (nearestMarker.pos.z - p.pos.z) * perpZ;
        const openSign = markerSide >= 0 ? -1 : 1;
        tx = p.pos.x + toCarrierX * 3.2 + perpX * openSign * 2.6;
        tz = p.pos.z + toCarrierZ * 3.2 + perpZ * openSign * 2.6;
        wantSprint = p.stamina > 30;
        intent = TacticalIntent.SUPPORT_POCKET;
        maneuver = OffBallManeuver.CHECK_TO_FEET;
      }
    } else if (dCarrier <= 26.0) {
      _scratchPtA.x = tx;
      _scratchPtA.y = 0;
      _scratchPtA.z = tz;
      const { penalty, lateralClearSide } = evaluatePassLaneBlockPenalty(carrier.pos, _scratchPtA, p.team, players);
      if (penalty > 1.5) {
        tz += lateralClearSide * 3.0;
        if (maneuver === OffBallManeuver.POSITIONAL_HOLD) maneuver = OffBallManeuver.SHADOW_STEP_OUT;
      }
    }
  }

  if ((tx - onsideCapX) * dir > 0) tx = onsideCapX;
  ioTarget.x = clamp(tx, -PITCH_HALF_L + 2.5, PITCH_HALF_L - 2.5);
  ioTarget.z = clamp(tz, -PITCH_HALF_W + 2.0, PITCH_HALF_W - 2.0);

  const carrierInBuildUp =
    carrier.role === PlayerRole.GK ||
    carrier.role === PlayerRole.CB ||
    carrier.role === PlayerRole.FB ||
    carrier.pos.x * dir < -8.0;
  _scratchOffBall.applied = maneuver !== OffBallManeuver.POSITIONAL_HOLD;
  _scratchOffBall.wantSprint = wantSprint;
  _scratchOffBall.intent = intent;
  _scratchOffBall.candidateForCall =
    dCarrier >= 7.0 &&
    dCarrier <= 48.0 &&
    sampleCachedPPCF(ioTarget.x, ioTarget.z, p.team, rt) > (carrierInBuildUp ? 0.42 : 0.48);
  _scratchOffBall.desiredPelvisYaw = desiredPelvisYaw;
  _scratchOffBall.maneuver = maneuver;
  return _scratchOffBall;
}
