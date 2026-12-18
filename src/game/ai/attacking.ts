import {
  BALL_RADIUS,
  GOAL_HALF_W,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
} from '../constants';
import {
  clamp,
  distXZ,
  evaluatePassLaneBlockPenalty,
  performBallAction,
  performOverheadThrowIn,
  queueOrPerformBallActionWithTurnZeroGC,
  wrapAngle,
} from '../physics';
import { getPlayerSlot } from '../realismRuntime';
import { isPlayerSentOff } from '../refereeFSM';
import {
  computeExplosiveDribbleSkill01,
  computePhysicalCombatPower,
  readLiveSkillsZeroGC,
} from '../skills';
import { measureForwardDribbleSpaceZeroGC } from '../touchPhysics';
import {
  ActionType,
  MatchEngineState,
  PlayerRole,
  PlayerState,
  RestartType,
  TacticalIntent,
  TeamSide,
  Vec3,
} from '../types';
import {
  evaluateTopologicalBreakawayZeroGC,
  getScanningPerceptionZeroGC,
} from './scanningBrain';
import {
  computeExpectedGoals,
  isPlayerOffside,
  sampleCachedPPCF,
  sampleXT,
} from './spatial';
import {
  AIBrainRuntime,
  AttackingBrainArchetype,
  FCIQRole,
  PreReceptionPlan,
  ScoringPurposeMode,
  SpaceTempoMode,
  getGlobalSlot,
} from './types';

export function getAttackDir(teamOrPlayer: TeamSide | PlayerState | { team?: TeamSide }): number {
  if (teamOrPlayer === TeamSide.HOME) return 1;
  if (teamOrPlayer === TeamSide.AWAY) return -1;
  if (teamOrPlayer && typeof teamOrPlayer === 'object' && 'team' in teamOrPlayer) {
    return teamOrPlayer.team === TeamSide.AWAY ? -1 : 1;
  }
  return 1;
}

export interface AttackingAIResult {
  applied: boolean;
  mode: SpaceTempoMode | 'REBOUND_CRASH' | 'RUSH_WAVE' | 'SEAM_ATTACK';
  wantSprint: boolean;
  intent: TacticalIntent;
  candidateForCall: boolean;
}

export interface CarrierSteeringResult {
  angle: number;
  speedScale: number;
  wantSprint: boolean;
  tempoMode: SpaceTempoMode;
  mode: SpaceTempoMode;
  inLaPausa: boolean;
  applied: boolean;
  intent: TacticalIntent;
  candidateForCall: boolean;
}

export interface AttackingWeights {
  verticality: number;
  probePatience: number;
  pausaBias: number;
  switchBias: number;
  cutbackBias: number;
  dribbleAggression: number;
  shotHunger: number;
  rushIntensity: number;
  composureScale: number;
  xG?: number;
  progression?: number;
  safety?: number;
}

export interface FinishingDecision {
  shouldShoot: boolean;
  action: ActionType;
  aimX: number;
  aimZ: number;
  power: number;
  shootUtil: number;
  xg: number;
}

const ARCHETYPE_LIST: readonly AttackingBrainArchetype[] = [
  AttackingBrainArchetype.TOTAL_PROBE_CAROUSEL,
  AttackingBrainArchetype.VERTICAL_BLITZ_RUSH,
  AttackingBrainArchetype.CREATIVE_ILLUSIONIST,
  AttackingBrainArchetype.PREDATORY_POACHER,
  AttackingBrainArchetype.WING_OVERLOAD_CUTBACK,
  AttackingBrainArchetype.CHAOS_GEGEN_ATTACK,
  AttackingBrainArchetype.ADAPTIVE_HYBRID,
];

export function archetypeToCode(arch: AttackingBrainArchetype): number {
  const idx = ARCHETYPE_LIST.indexOf(arch);
  return idx >= 0 ? idx : 6;
}

export function codeToArchetype(code: number): AttackingBrainArchetype {
  return code >= 0 && code < ARCHETYPE_LIST.length
    ? ARCHETYPE_LIST[code]
    : AttackingBrainArchetype.ADAPTIVE_HYBRID;
}

const _defaultWeightsScratch: AttackingWeights = {
  verticality: 1.0,
  probePatience: 1.0,
  pausaBias: 1.0,
  switchBias: 1.0,
  cutbackBias: 1.0,
  dribbleAggression: 1.0,
  shotHunger: 1.0,
  rushIntensity: 1.0,
  composureScale: 1.0,
  xG: 1.0,
  progression: 1.0,
  safety: 0.85,
};

const _noRushResult: AttackingAIResult = {
  applied: false,
  mode: SpaceTempoMode.NORMAL,
  wantSprint: false,
  intent: TacticalIntent.POSITIONAL,
  candidateForCall: false,
};

const _activeRushResult: AttackingAIResult = {
  applied: true,
  mode: SpaceTempoMode.NORMAL,
  wantSprint: true,
  intent: TacticalIntent.RUN_THROUGH,
  candidateForCall: true,
};

interface SmoothedCarrierYawState {
  yaw22: Float32Array;
  tick22: Int32Array;
}
const _smoothedCarrierByRt = new WeakMap<AIBrainRuntime, SmoothedCarrierYawState>();
function getSmoothedCarrierState(rt: AIBrainRuntime): SmoothedCarrierYawState {
  let s = _smoothedCarrierByRt.get(rt);
  if (!s) {
    s = { yaw22: new Float32Array(22), tick22: new Int32Array(22) };
    _smoothedCarrierByRt.set(rt, s);
  }
  return s;
}

const _steerResult: CarrierSteeringResult = {
  angle: 0,
  speedScale: 1.0,
  wantSprint: false,
  tempoMode: SpaceTempoMode.NORMAL,
  mode: SpaceTempoMode.NORMAL,
  inLaPausa: false,
  applied: true,
  intent: TacticalIntent.POSITIONAL,
  candidateForCall: false,
};

const _finishScratch: FinishingDecision = {
  shouldShoot: false,
  action: ActionType.SHOOT,
  aimX: 1,
  aimZ: 0,
  power: 0.78,
  shootUtil: 0,
  xg: 0,
};

const _defZSortScratch = new Float32Array(11);
const _defXSortScratch = new Float32Array(11);

export function getAttackingWeightsZeroGC(
  teamOrPlayer: TeamSide | PlayerState,
  slotIn?: number,
  rt?: AIBrainRuntime,
  outIn?: AttackingWeights
): AttackingWeights {
  const out = outIn ?? _defaultWeightsScratch;
  const team =
    teamOrPlayer === TeamSide.HOME || teamOrPlayer === TeamSide.AWAY
      ? teamOrPlayer
      : teamOrPlayer?.team ?? TeamSide.HOME;
  const teamIdx = team === TeamSide.HOME ? 0 : 1;
  const slot =
    typeof slotIn === 'number' && slotIn >= 0 && slotIn < 22
      ? slotIn
      : typeof teamOrPlayer === 'object' && teamOrPlayer
        ? getGlobalSlot(teamOrPlayer)
        : 0;

  let arch = AttackingBrainArchetype.ADAPTIVE_HYBRID;
  if (rt) {
    const tac = team === TeamSide.HOME ? rt.homeTactics : rt.awayTactics;
    arch =
      tac.attackingBrain === AttackingBrainArchetype.ADAPTIVE_HYBRID
        ? codeToArchetype(rt.attacking.effectiveArchetype[teamIdx])
        : tac.attackingBrain;
  }

  let verticality = 1.0;
  let probePatience = 1.0;
  let pausaBias = 1.0;
  let switchBias = 1.0;
  let cutbackBias = 1.0;
  let dribbleAggression = 1.0;
  let shotHunger = 1.0;
  let rushIntensity = 1.0;
  let composureScale = 1.0;

  switch (arch) {
    case AttackingBrainArchetype.TOTAL_PROBE_CAROUSEL:
      verticality = 0.76;
      probePatience = 1.42;
      pausaBias = 1.28;
      switchBias = 1.35;
      cutbackBias = 1.08;
      dribbleAggression = 0.88;
      shotHunger = 0.92;
      rushIntensity = 0.78;
      composureScale = 1.24;
      break;
    case AttackingBrainArchetype.VERTICAL_BLITZ_RUSH:
      verticality = 1.46;
      probePatience = 0.68;
      pausaBias = 0.66;
      switchBias = 0.94;
      cutbackBias = 1.05;
      dribbleAggression = 1.28;
      shotHunger = 1.22;
      rushIntensity = 1.48;
      composureScale = 0.78;
      break;
    case AttackingBrainArchetype.CREATIVE_ILLUSIONIST:
      verticality = 1.08;
      probePatience = 1.18;
      pausaBias = 1.44;
      switchBias = 1.16;
      cutbackBias = 1.14;
      dribbleAggression = 1.34;
      shotHunger = 1.12;
      rushIntensity = 1.02;
      composureScale = 1.22;
      break;
    case AttackingBrainArchetype.PREDATORY_POACHER:
      verticality = 1.24;
      probePatience = 0.86;
      pausaBias = 0.88;
      switchBias = 0.92;
      cutbackBias = 1.26;
      dribbleAggression = 1.08;
      shotHunger = 1.46;
      rushIntensity = 1.22;
      composureScale = 0.94;
      break;
    case AttackingBrainArchetype.WING_OVERLOAD_CUTBACK:
      verticality = 1.12;
      probePatience = 1.04;
      pausaBias = 0.96;
      switchBias = 1.40;
      cutbackBias = 1.48;
      dribbleAggression = 1.20;
      shotHunger = 1.10;
      rushIntensity = 1.16;
      composureScale = 1.02;
      break;
    case AttackingBrainArchetype.CHAOS_GEGEN_ATTACK:
      verticality = 1.38;
      probePatience = 0.64;
      pausaBias = 0.62;
      switchBias = 0.88;
      cutbackBias = 1.12;
      dribbleAggression = 1.30;
      shotHunger = 1.32;
      rushIntensity = 1.52;
      composureScale = 0.74;
      break;
    case AttackingBrainArchetype.ADAPTIVE_HYBRID:
    default:
      verticality = 1.10;
      probePatience = 1.04;
      pausaBias = 1.05;
      switchBias = 1.08;
      cutbackBias = 1.12;
      dribbleAggression = 1.12;
      shotHunger = 1.14;
      rushIntensity = 1.12;
      composureScale = 1.0;
      break;
  }

  if (rt && slot >= 0 && slot < 22) {
    const hunger = rt.attacking.hungerToScore[slot];
    const ambition = rt.attacking.ambition[slot];
    const aggr = rt.attacking.aggression[slot];
    const rushBonus = rt.attacking.rushTimer[teamIdx] > 0 ? 0.22 : 0;
    verticality = verticality * (0.90 + ambition * 0.22) + rushBonus;
    shotHunger = shotHunger * (0.86 + hunger * 0.32);
    dribbleAggression = dribbleAggression * (0.88 + aggr * 0.26);
    rushIntensity = rushIntensity + rushBonus * 1.2;
  }

  out.verticality = verticality;
  out.probePatience = probePatience;
  out.pausaBias = pausaBias;
  out.switchBias = switchBias;
  out.cutbackBias = cutbackBias;
  out.dribbleAggression = dribbleAggression;
  out.shotHunger = shotHunger;
  out.rushIntensity = rushIntensity;
  out.composureScale = composureScale;
  out.xG = shotHunger;
  out.progression = verticality;
  out.safety = clamp(0.72 + probePatience * 0.16, 0.55, 1.15);
  return out;
}

export function shouldPasserAttemptSlightlyOffsideRunnerZeroGC(
  passer: PlayerState,
  runner?: PlayerState,
  offsideLineX?: number,
  dirIn?: number,
  state?: MatchEngineState
): boolean {
  const dir = dirIn ?? getAttackDir(passer.team);
  if (runner && typeof offsideLineX === 'number') {
    const overhang = (runner.pos.x - offsideLineX) * dir;
    if (overhang > 1.35) return false;
  }

  const passing = passer.skills?.passing ?? 72;
  const iq = passer.skills?.spatialIq ?? 72;
  const discipline01 = clamp(((passing * 0.55 + iq * 0.45) - 30) / 68, 0, 1);
  // Low-skill passers (~36) bite ~34% of the time; elite passers (~97) only ~6% (>0 chance factor)
  const biteProb = 0.38 - discipline01 * 0.32;

  const clock = state?.stats?.halfClockSeconds ?? 0;
  const runnerSalt = (runner?.index ?? 3) * 1.97;
  const rawSin = Math.sin(clock * 19.73 + (passer.index + 1) * 7.13 + runnerSalt) * 43758.5453;
  const frac = rawSin - Math.floor(rawSin);
  return frac < biteProb;
}

export function stepAttackingBrain(
  state: MatchEngineState,
  rt: AIBrainRuntime,
  possessionTeam: TeamSide | null,
  dt: number
): void {
  const atk = rt.attacking;
  const { players, ball } = state;

  // 1. Sync tactical archetypes & decay timers
  for (let t = 0; t < 2; t++) {
    const team = t === 0 ? TeamSide.HOME : TeamSide.AWAY;
    const tac = t === 0 ? rt.homeTactics : rt.awayTactics;
    const oppTeam = t === 0 ? TeamSide.AWAY : TeamSide.HOME;

    if (atk.rushTimer[t] > 0) {
      atk.rushTimer[t] = Math.max(0, atk.rushTimer[t] - dt);
      if (atk.rushTimer[t] === 0) {
        atk.rushRunnerSlots[t * 3] = -1;
        atk.rushRunnerSlots[t * 3 + 1] = -1;
        atk.rushRunnerSlots[t * 3 + 2] = -1;
      }
    }

    // Abort rebound crash immediately if opponent GK catches/holds the ball or opponent controls cleanly outside box
    let abortRebound = false;
    if (ball.ownerId) {
      for (let i = 0; i < players.length; i++) {
        const pl = players[i];
        if (pl.id === ball.ownerId && pl.team === oppTeam) {
          const dir = getAttackDir(team);
          if (pl.isHoldingBall || pl.role === PlayerRole.GK || pl.pos.x * dir < PITCH_HALF_L - 26.0) {
            abortRebound = true;
          }
          break;
        }
      }
    }
    if (abortRebound) {
      atk.reboundCrashTimer[t] = 0;
      atk.reboundCrashSlots[t * 2] = -1;
      atk.reboundCrashSlots[t * 2 + 1] = -1;
    } else if (atk.reboundCrashTimer[t] > 0) {
      atk.reboundCrashTimer[t] = Math.max(0, atk.reboundCrashTimer[t] - dt);
      if (atk.reboundCrashTimer[t] === 0) {
        atk.reboundCrashSlots[t * 2] = -1;
        atk.reboundCrashSlots[t * 2 + 1] = -1;
      }
    }

    if (tac.attackingBrain !== AttackingBrainArchetype.ADAPTIVE_HYBRID) {
      atk.effectiveArchetype[t] = archetypeToCode(tac.attackingBrain);
    } else {
      atk.archetypeHoldTimer[t] = Math.max(0, atk.archetypeHoldTimer[t] - dt);
      if (atk.rushTimer[t] > 0.5) {
        atk.effectiveArchetype[t] = archetypeToCode(AttackingBrainArchetype.VERTICAL_BLITZ_RUSH);
      } else if (atk.archetypeHoldTimer[t] <= 0) {
        const dir = getAttackDir(team);
        const inFinalThird = ball.pos.x * dir > PITCH_HALF_L - 34.0;
        const wideBall = Math.abs(ball.pos.z) > 15.0;
        const chosen =
          inFinalThird && wideBall
            ? AttackingBrainArchetype.WING_OVERLOAD_CUTBACK
            : inFinalThird
              ? AttackingBrainArchetype.CREATIVE_ILLUSIONIST
              : AttackingBrainArchetype.ADAPTIVE_HYBRID;
        atk.effectiveArchetype[t] = archetypeToCode(chosen);
        atk.archetypeHoldTimer[t] = 2.5;
      }
    }
  }

  // 2. Detect turnover rush waves against < 4 rest-defenders & scan defensive seams
  let ownerPlayer: PlayerState | null = null;
  if (ball.ownerId) {
    for (let i = 0; i < players.length; i++) {
      if (players[i].id === ball.ownerId) {
        ownerPlayer = players[i];
        break;
      }
    }
  }
  const activeTeam = ownerPlayer ? ownerPlayer.team : possessionTeam;
  if (activeTeam !== null) {
    const tIdx = activeTeam === TeamSide.HOME ? 0 : 1;
    const oppIdx = 1 - tIdx;
    const dir = getAttackDir(activeTeam);
    const ownerSlot = ownerPlayer ? getGlobalSlot(ownerPlayer) : atk.prevOwnerSlot[tIdx];

    if (atk.prevOwnerSlot[oppIdx] >= 0) {
      // Possession just flipped from opponent to activeTeam! Count opponent outfield rest-defenders behind ball
      let restDefenders = 0;
      for (let i = 0; i < players.length; i++) {
        const opp = players[i];
        if (opp.team === activeTeam || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) {
          continue;
        }
        if ((opp.pos.x - ball.pos.x) * dir > 1.0) {
          restDefenders++;
        }
      }
      if (restDefenders < 4) {
        atk.rushTimer[tIdx] = 4.5;
        // Latch up to 3 fastest high-line runners
        let r0 = -1;
        let r1 = -1;
        let r2 = -1;
        let s0 = -999;
        let s1 = -999;
        let s2 = -999;
        for (let i = 0; i < players.length; i++) {
          const mate = players[i];
          if (
            mate.team !== activeTeam ||
            mate.role === PlayerRole.GK ||
            (ownerPlayer && mate.id === ownerPlayer.id) ||
            isPlayerSentOff(state, mate.id)
          ) {
            continue;
          }
          const roleBonus =
            mate.role === PlayerRole.ST ? 20 : mate.role === PlayerRole.WG ? 16 : mate.role === PlayerRole.CM ? 10 : 2;
          const score = mate.pos.x * dir + roleBonus;
          const gSlot = getGlobalSlot(mate);
          if (score > s0) {
            s2 = s1; r2 = r1;
            s1 = s0; r1 = r0;
            s0 = score; r0 = gSlot;
          } else if (score > s1) {
            s2 = s1; r2 = r1;
            s1 = score; r1 = gSlot;
          } else if (score > s2) {
            s2 = score; r2 = gSlot;
          }
        }
        atk.rushRunnerSlots[tIdx * 3] = r0;
        atk.rushRunnerSlots[tIdx * 3 + 1] = r1;
        atk.rushRunnerSlots[tIdx * 3 + 2] = r2;
      }
      atk.prevOwnerSlot[oppIdx] = -1;
    }
    if (ownerSlot >= 0) {
      atk.prevOwnerSlot[tIdx] = ownerSlot;
    }
  }

  // Scan opponent defensive backline for widest playable seam gap for both teams
  for (let t = 0; t < 2; t++) {
    const team = t === 0 ? TeamSide.HOME : TeamSide.AWAY;
    const dir = getAttackDir(team);
    let count = 0;
    let centroidZ = 0;
    for (let i = 0; i < players.length; i++) {
      const opp = players[i];
      if (opp.team === team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
      if (
        opp.role === PlayerRole.CB ||
        opp.role === PlayerRole.FB ||
        opp.pos.x * dir > ball.pos.x * dir + 4.0
      ) {
        if (count < 11) {
          _defZSortScratch[count] = opp.pos.z;
          _defXSortScratch[count] = opp.pos.x;
          centroidZ += opp.pos.z;
          count++;
        }
      }
    }
    if (count > 0) {
      atk.defCentroidZ[t] = centroidZ / count;
    }
    // Insertion sort tiny array (count <= 10, Zero-GC)
    for (let i = 1; i < count; i++) {
      const kz = _defZSortScratch[i];
      const kx = _defXSortScratch[i];
      let j = i - 1;
      while (j >= 0 && _defZSortScratch[j] > kz) {
        _defZSortScratch[j + 1] = _defZSortScratch[j];
        _defXSortScratch[j + 1] = _defXSortScratch[j];
        j--;
      }
      _defZSortScratch[j + 1] = kz;
      _defXSortScratch[j + 1] = kx;
    }
    let widest = 0;
    let bestZ = 0;
    let bestX = dir * (PITCH_HALF_L - 22.0);
    for (let i = 0; i < count - 1; i++) {
      const zA = _defZSortScratch[i];
      const zB = _defZSortScratch[i + 1];
      if (Math.abs(zA) > 26 && Math.abs(zB) > 26) continue;
      const gap = zB - zA;
      if (gap > widest && gap <= 24.0) {
        widest = gap;
        bestZ = 0.5 * (zA + zB);
        bestX = 0.5 * (_defXSortScratch[i] + _defXSortScratch[i + 1]);
      }
    }
    atk.bestSeamWidth[t] = widest;
    atk.bestSeamZ[t] = clamp(bestZ, -PITCH_HALF_W + 6.0, PITCH_HALF_W - 6.0);
    atk.bestSeamX[t] = clamp(bestX, -PITCH_HALF_L + 8.0, PITCH_HALF_L - 8.0);
  }

  // 3. Update bounded [0..1] player psychological/tactical drives (Zero-GC, INV-ATK-3 & INV-ATK-4)
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    const slot = getGlobalSlot(p);
    if (slot < 0 || slot >= 22) continue;

    if (isPlayerSentOff(state, p.id)) {
      atk.hungerToScore[slot] = 0;
      atk.passion[slot] = 0;
      atk.ambition[slot] = 0;
      atk.aggression[slot] = 0;
      continue;
    }

    const dir = getAttackDir(p.team);
    const tIdx = p.team === TeamSide.HOME ? 0 : 1;
    const prog01 = clamp((p.pos.x * dir + PITCH_HALF_L) / (2 * PITCH_HALF_L), 0, 1);
    const rushBoost = atk.rushTimer[tIdx] > 0 ? 0.18 : 0;

    let baseHunger =
      p.role === PlayerRole.ST
        ? 0.84
        : p.role === PlayerRole.WG
          ? 0.74
          : p.shirtNumber === 10 || p.shirtNumber === 8
            ? 0.68
            : p.role === PlayerRole.CM
              ? 0.54
              : p.role === PlayerRole.FB
                ? 0.36
                : p.role === PlayerRole.CB
                  ? 0.22
                  : 0.05;
    let baseAmbition =
      p.role === PlayerRole.ST || p.role === PlayerRole.WG
        ? 0.76
        : p.role === PlayerRole.CM
          ? 0.66
          : p.role === PlayerRole.FB
            ? 0.52
            : p.role === PlayerRole.CB
              ? 0.30
              : 0.12;
    let basePassion = clamp(0.55 + (p.stamina / 100) * 0.25 + rushBoost, 0.15, 0.96);
    let baseAggression = clamp(0.46 + prog01 * 0.34 + rushBoost, 0.12, 0.94);

    let hunger = clamp(baseHunger + prog01 * 0.16 + rushBoost * 0.5, 0, 1);
    let ambition = clamp(baseAmbition + prog01 * 0.18 + rushBoost, 0, 1);
    let aggression = clamp(baseAggression, 0, 1);

    // INV-ATK-4: Strict own-third rest-defense discipline cap
    const inOwnThird = p.pos.x * dir < -(PITCH_HALF_L / 3.0);
    if (inOwnThird && (p.role === PlayerRole.CB || p.role === PlayerRole.FB || p.role === PlayerRole.GK || p.shirtNumber === 6)) {
      aggression = Math.min(aggression, 0.35);
      ambition = Math.min(ambition, 0.40);
      hunger = Math.min(hunger, 0.28);
    } else if (inOwnThird) {
      aggression = Math.min(aggression, 0.35);
      ambition = Math.min(ambition, 0.40);
    }

    atk.hungerToScore[slot] = hunger;
    atk.passion[slot] = clamp(basePassion, 0, 1);
    atk.ambition[slot] = ambition;
    atk.aggression[slot] = aggression;
  }
}

export function planPreReceptionActionZeroGC(
  p: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  meetX: number,
  meetZ: number,
  timeToArrival: number
): PreReceptionPlan {
  if (p.role === PlayerRole.GK) return PreReceptionPlan.NONE;
  const slot = getPlayerSlot(p);
  const { players } = state;
  const dir = getAttackDir(p.team);
  const oppGoalX = dir * PITCH_HALF_L;
  const live = readLiveSkillsZeroGC(p);
  const iq01 = clamp(live.effSpatialIqNorm, 0.2, 1.0);
  const vision01 = clamp(live.effPassPrecision, 0.2, 1.0);
  const finish01 = clamp(live.effFinishingNorm, 0.2, 1.0);

  let closestRivalDist = Infinity;
  let closestRivalX = oppGoalX;
  let closestRivalZ = 0;
  let closestRivalVx = 0;
  let closestRivalVz = 0;
  let shotConeBlockers = 0;
  const toGoalX = oppGoalX - meetX;
  const toGoalZ = -meetZ;
  const distGoal = Math.hypot(toGoalX, toGoalZ) || 1;
  const uGoalX = toGoalX / distGoal;
  const uGoalZ = toGoalZ / distGoal;

  for (let i = 0; i < players.length; i++) {
    const opp = players[i];
    if (opp.team === p.team || isPlayerSentOff(state, opp.id)) continue;
    const predT = clamp(timeToArrival, 0, 0.58);
    const predOppX = opp.pos.x + opp.vel.x * predT;
    const predOppZ = opp.pos.z + opp.vel.z * predT;
    const dRival = Math.hypot(predOppX - meetX, predOppZ - meetZ);
    if (dRival < closestRivalDist) {
      closestRivalDist = dRival;
      closestRivalX = predOppX;
      closestRivalZ = predOppZ;
      closestRivalVx = opp.vel.x;
      closestRivalVz = opp.vel.z;
    }
    if (opp.role !== PlayerRole.GK && distGoal < 26.0) {
      const rx = predOppX - meetX;
      const rz = predOppZ - meetZ;
      const proj = rx * uGoalX + rz * uGoalZ;
      if (proj > 0.5 && proj < distGoal - 0.8) {
        const perp = Math.abs(-rx * uGoalZ + rz * uGoalX);
        if (perp < 1.85) shotConeBlockers++;
      }
    }
  }

  if (timeToArrival > 0.14 && timeToArrival < 1.75) {
    p.scanTimer = Math.max(p.scanTimer, 0.30);
  }

  const inBoxMeet =
    meetX * dir > PITCH_HALF_L - PENALTY_BOX_DEPTH - 2.0 &&
    Math.abs(meetZ) < 19.5;

  if (
    (inBoxMeet && distGoal < 21.8 && shotConeBlockers === 0) ||
    (distGoal < 24.0 && shotConeBlockers === 0 && finish01 >= 0.60 && closestRivalDist > 1.65)
  ) {
    const cornerSign = meetZ >= 0 ? -1 : 1;
    const aimGoalZ = clamp(cornerSign * (GOAL_HALF_W * 0.60), -GOAL_HALF_W + 0.7, GOAL_HALF_W - 0.7);
    rt.prePlanAction22[slot] = PreReceptionPlan.ONE_TOUCH_SHOT;
    rt.prePlanTargetSlot22[slot] = -1;
    rt.prePlanYaw22[slot] = Math.atan2(aimGoalZ - meetZ, oppGoalX - meetX);
    rt.prePlanTimer22[slot] = clamp(timeToArrival + 0.58, 0.58, 1.50);
    return PreReceptionPlan.ONE_TOUCH_SHOT;
  }

  let bestMateSlot = -1;
  let bestMateScore = 0;
  let bestMateYaw = Math.atan2(toGoalZ, toGoalX);
  const underTightPress = closestRivalDist < 4.05;

  for (let i = 0; i < players.length; i++) {
    const mate = players[i];
    if (
      mate.team !== p.team ||
      mate.id === p.id ||
      mate.role === PlayerRole.GK ||
      isPlayerSentOff(state, mate.id)
    ) {
      continue;
    }
    const leadT = clamp(timeToArrival * 0.52 + 0.28, 0.22, 0.68);
    const predMX = clamp(mate.pos.x + mate.vel.x * leadT, -PITCH_HALF_L + 2.5, PITCH_HALF_L - 2.5);
    const predMZ = clamp(mate.pos.z + mate.vel.z * leadT, -PITCH_HALF_W + 2.5, PITCH_HALF_W - 2.5);
    const mdx = predMX - meetX;
    const mdz = predMZ - meetZ;
    const mDist = Math.hypot(mdx, mdz);
    if (mDist < 5.0 || mDist > 32.0) continue;

    const fwdProg = mdx * dir;
    const isDiagonalSwitch = Math.abs(mdz) > 10.5 && fwdProg > -1.5;
    if (!underTightPress && fwdProg < 1.6 && !isDiagonalSwitch) continue;
    if (underTightPress && fwdProg < -7.0) continue;

    const uMx = mdx / mDist;
    const uMz = mdz / mDist;
    let laneBlocked = false;
    let mateNearestOpp = Infinity;
    for (let j = 0; j < players.length; j++) {
      const opp = players[j];
      if (opp.team === p.team || isPlayerSentOff(state, opp.id)) continue;
      const dMO = Math.hypot(opp.pos.x - predMX, opp.pos.z - predMZ);
      if (dMO < mateNearestOpp) mateNearestOpp = dMO;
      const ox = opp.pos.x - meetX;
      const oz = opp.pos.z - meetZ;
      const proj = ox * uMx + oz * uMz;
      if (proj > 1.1 && proj < mDist - 1.0) {
        const perp = Math.abs(-ox * uMz + oz * uMx);
        if (perp < 1.65) {
          laneBlocked = true;
          break;
        }
      }
    }
    if (laneBlocked || mateNearestOpp < 2.2) continue;

    const ppcfM = sampleCachedPPCF(predMX, predMZ, p.team, rt);
    const mateRunningFwd = mate.vel.x * dir > 1.8 && fwdProg > 3.2;
    const switchBonus = isDiagonalSwitch && mateNearestOpp > 4.8 ? 0.56 : 0;
    const score =
      ppcfM * 1.22 +
      clamp(fwdProg / 12.5, -0.35, 1.42) +
      clamp(mateNearestOpp / 6.2, 0, 1.08) +
      (mateRunningFwd ? 0.80 : 0) +
      switchBonus +
      (iq01 + vision01) * 0.28;
    if (score > bestMateScore) {
      bestMateScore = score;
      bestMateSlot = getPlayerSlot(mate);
      bestMateYaw = Math.atan2(mdz, mdx);
    }
  }

  const oneTouchThreshold = underTightPress ? 1.48 : 2.25 - iq01 * 0.30;
  if (bestMateSlot >= 0 && bestMateScore >= oneTouchThreshold) {
    rt.prePlanAction22[slot] = PreReceptionPlan.ONE_TOUCH_PASS;
    rt.prePlanTargetSlot22[slot] = bestMateSlot;
    rt.prePlanYaw22[slot] = bestMateYaw;
    rt.prePlanTimer22[slot] = clamp(timeToArrival + 0.58, 0.58, 1.50);
    return PreReceptionPlan.ONE_TOUCH_PASS;
  }

  const goalYaw = Math.atan2(toGoalZ, toGoalX);
  if (closestRivalDist < 6.0) {
    const awayFromRivalYaw = Math.atan2(meetZ - closestRivalZ, meetX - closestRivalX);
    const rivalSpd = Math.hypot(closestRivalVx, closestRivalVz);
    const rivalVelYaw = rivalSpd > 1.2 ? Math.atan2(closestRivalVz, closestRivalVx) : awayFromRivalYaw;
    const wrongFootA = wrapAngle(rivalVelYaw + Math.PI * 0.62);
    const wrongFootB = wrapAngle(rivalVelYaw - Math.PI * 0.62);
    const candA = wrapAngle(goalYaw - 0.62);
    const candB = wrapAngle(goalYaw + 0.62);
    const candC = Math.cos(awayFromRivalYaw) * dir > -0.18 ? awayFromRivalYaw : goalYaw;

    const scoreCand = (ang: number): number => {
      const cx = clamp(meetX + Math.cos(ang) * 4.8, -PITCH_HALF_L + 2.5, PITCH_HALF_L - 2.5);
      const cz = clamp(meetZ + Math.sin(ang) * 4.8, -PITCH_HALF_W + 2.5, PITCH_HALF_W - 2.5);
      const rivalCarryX = closestRivalX + closestRivalVx * 0.40;
      const rivalCarryZ = closestRivalZ + closestRivalVz * 0.40;
      const dSep = Math.hypot(cx - rivalCarryX, cz - rivalCarryZ);
      const ppcf = sampleCachedPPCF(cx, cz, p.team, rt);
      const edgePen = Math.abs(cz) > PITCH_HALF_W - 4.5 ? 0.52 : 0;
      const againstMomBonus =
        rivalSpd > 1.4
          ? clamp(
              -(Math.cos(ang) * (closestRivalVx / rivalSpd) + Math.sin(ang) * (closestRivalVz / rivalSpd)) * 0.38,
              -0.25,
              0.46
            )
          : 0;
      return ppcf * 1.45 + clamp(dSep / 6.0, 0, 1.22) + Math.cos(ang) * dir * 0.52 + againstMomBonus - edgePen;
    };
    let escapeYaw = candA;
    let bestEscapeScore = scoreCand(candA);
    const sB = scoreCand(candB);
    if (sB > bestEscapeScore) {
      bestEscapeScore = sB;
      escapeYaw = candB;
    }
    const sC = scoreCand(candC);
    if (sC > bestEscapeScore) {
      bestEscapeScore = sC;
      escapeYaw = candC;
    }
    if (rivalSpd > 1.4) {
      const sWA = scoreCand(wrongFootA);
      if (sWA > bestEscapeScore) {
        bestEscapeScore = sWA;
        escapeYaw = wrongFootA;
      }
      const sWB = scoreCand(wrongFootB);
      if (sWB > bestEscapeScore) {
        bestEscapeScore = sWB;
        escapeYaw = wrongFootB;
      }
    }

    rt.prePlanAction22[slot] = PreReceptionPlan.TURN_INTO_SPACE;
    rt.prePlanTargetSlot22[slot] = bestMateSlot;
    rt.prePlanYaw22[slot] = escapeYaw;
    rt.prePlanTimer22[slot] = clamp(timeToArrival + 0.58, 0.58, 1.50);
    return PreReceptionPlan.TURN_INTO_SPACE;
  }

  const ppcfLeft = sampleCachedPPCF(
    clamp(meetX + dir * 7.5, -PITCH_HALF_L + 3, PITCH_HALF_L - 3),
    clamp(meetZ - 5.5, -PITCH_HALF_W + 3, PITCH_HALF_W - 3),
    p.team,
    rt
  );
  const ppcfRight = sampleCachedPPCF(
    clamp(meetX + dir * 7.5, -PITCH_HALF_L + 3, PITCH_HALF_L - 3),
    clamp(meetZ + 5.5, -PITCH_HALF_W + 3, PITCH_HALF_W - 3),
    p.team,
    rt
  );
  const halfSpaceBias = Math.abs(ppcfLeft - ppcfRight) > 0.06 ? (ppcfLeft > ppcfRight ? -0.24 : 0.24) : 0;
  const openScanYaw =
    bestMateSlot >= 0 && Math.abs(wrapAngle(bestMateYaw - goalYaw)) < 0.75
      ? wrapAngle(goalYaw + wrapAngle(bestMateYaw - goalYaw) * 0.35)
      : wrapAngle(goalYaw + halfSpaceBias);

  rt.prePlanAction22[slot] = PreReceptionPlan.HOLD_AND_SCAN;
  rt.prePlanTargetSlot22[slot] = bestMateSlot;
  rt.prePlanYaw22[slot] = openScanYaw;
  rt.prePlanTimer22[slot] = clamp(timeToArrival + 0.58, 0.58, 1.50);
  return PreReceptionPlan.HOLD_AND_SCAN;
}

export function computeAttackingSetPieceTarget(
  p: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  out: Vec3
): boolean {
  const sp = rt.activeSetPiece;
  if (!sp || sp.team !== p.team || sp.takerId === p.id) return false;
  if (p.role === PlayerRole.GK) return false;

  const dir = getAttackDir(p.team);
  const oppGoalX = dir * PITCH_HALF_L;

  if (sp.kind === 'CORNER') {
    if (p.role === PlayerRole.CB && p.index <= 2) {
      // One CB + FBs stay back as counter-attack insurance
      out.x = dir * 10.0;
      out.y = 0;
      out.z = clamp(p.anchorZ * PITCH_HALF_W * 0.55, -18, 18);
      return true;
    }
    if (p.role === PlayerRole.FB) {
      out.x = dir * 18.0;
      out.y = 0;
      out.z = Math.sign(p.anchorZ || 1) * 14.0;
      return true;
    }
    const boxSlot = p.index % 5;
    out.x = oppGoalX - dir * (6.5 + boxSlot * 2.4);
    out.y = 0;
    out.z = clamp(((p.index % 3) - 1) * 4.2 + (sp.spot.z >= 0 ? -1.5 : 1.5), -10.5, 10.5);
    return true;
  }

  if (sp.kind === 'DFK' || sp.kind === 'IDFK') {
    if (sp.spot.x * dir > PITCH_HALF_L - 34.0) {
      if (p.role === PlayerRole.CB || p.role === PlayerRole.ST || p.shirtNumber === 8 || p.shirtNumber === 10) {
        out.x = oppGoalX - dir * (11.5 + (p.index % 4) * 2.0);
        out.y = 0;
        out.z = clamp(((p.index % 4) - 1.5) * 4.5, -12, 12);
        return true;
      }
    }
  }

  return false;
}

export function computeFluidAttackingTarget(
  p: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  out: Vec3
): { wantSprint: boolean; intent: TacticalIntent; candidateForCall: boolean } {
  const dir = getAttackDir(p.team);
  const oppGoalX = dir * PITCH_HALF_L;
  const tac = p.team === TeamSide.HOME ? rt.homeTactics : rt.awayTactics;
  const roleEntry = tac.rolesByShirt[p.shirtNumber];
  const role = roleEntry?.role ?? FCIQRole.DEFENDER;
  const ballXProj = state.ball.pos.x * dir;
  const ballZ = state.ball.pos.z;
  const offsideLineX = p.team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
  const onsideCapProj = clamp(offsideLineX * dir - 0.65, -PITCH_HALF_L + 6, PITCH_HALF_L - 3.5);

  let intent = TacticalIntent.SUPPORT_POCKET;
  let wantSprint = false;
  let candidateForCall = false;

  if (role === FCIQRole.INVERTED_WINGBACK) {
    // Tucks centrally into midfield half-space (|z| < 15m) to form overload pivot
    const sideSign = Math.sign(p.anchorZ || p.pos.z || 1);
    const targetProj = clamp(ballXProj - 8.5, -24.0, 22.0);
    out.x = targetProj * dir;
    out.y = 0;
    out.z = clamp(sideSign * 10.5 + ballZ * 0.12, -14.5, 14.5);
    intent = TacticalIntent.SUPPORT_POCKET;
    wantSprint = Math.hypot(out.x - p.pos.x, out.z - p.pos.z) > 8.5;
    candidateForCall = true;
  } else if (role === FCIQRole.BOX_CRASHER) {
    // Surges aggressively into the 18-yard box whenever possession enters attacking territory
    const inFinalHalf = ballXProj > 4.0;
    const crashProj = inFinalHalf
      ? Math.min(onsideCapProj, Math.max(38.0, ballXProj + 14.0))
      : clamp(ballXProj + 6.0, -16.0, 28.0);
    out.x = crashProj * dir;
    out.y = 0;
    out.z = clamp((p.anchorZ || 0) * 14.0 - Math.sign(ballZ || 1) * 3.5, -11.5, 11.5);
    intent = inFinalHalf ? TacticalIntent.RUN_THROUGH : TacticalIntent.SUPPORT_POCKET;
    wantSprint = inFinalHalf;
    candidateForCall = inFinalHalf;
  } else if (role === FCIQRole.TARGET_FORWARD || role === FCIQRole.POACHER || role === FCIQRole.ADVANCED_FORWARD) {
    const pinProj = Math.min(onsideCapProj, Math.max(ballXProj + 12.0, PITCH_HALF_L - 18.0));
    out.x = pinProj * dir;
    out.y = 0;
    out.z =
      role === FCIQRole.TARGET_FORWARD
        ? clamp(ballZ * 0.28, -6.5, 6.5)
        : clamp(ballZ * 0.35 + (p.index % 2 === 0 ? 4.2 : -4.2), -11.0, 11.0);
    intent = TacticalIntent.RUN_THROUGH;
    wantSprint = ballXProj > -5.0;
    candidateForCall = true;
  } else if (role === FCIQRole.WIDE_PLAYMAKER || role === FCIQRole.HALF_WINGER || role === FCIQRole.PLAYMAKER) {
    const sideSign = Math.sign(p.anchorZ || (p.index % 2 === 0 ? 1 : -1));
    const pocketProj = Math.min(onsideCapProj, clamp(ballXProj + 7.5, -12.0, PITCH_HALF_L - 15.0));
    out.x = pocketProj * dir;
    out.y = 0;
    out.z = clamp(sideSign * 19.5 + ballZ * 0.18, -28.5, 28.5);
    intent = TacticalIntent.SUPPORT_POCKET;
    wantSprint = false;
    candidateForCall = true;
  } else if (role === FCIQRole.INSIDE_FORWARD) {
    const sideSign = Math.sign(p.anchorZ || p.pos.z || 1);
    const diagProj = Math.min(onsideCapProj, Math.max(ballXProj + 11.0, 20.0));
    out.x = diagProj * dir;
    out.y = 0;
    out.z = clamp(sideSign * 18.5, -27.0, 27.0);
    intent = TacticalIntent.RUN_THROUGH;
    wantSprint = ballXProj > -8.0;
    candidateForCall = true;
  } else if (role === FCIQRole.WINGER || role === FCIQRole.ATTACKING_WINGBACK || role === FCIQRole.WINGBACK) {
    const sideSign = Math.sign(p.anchorZ || p.pos.z || 1);
    const wingProj = Math.min(onsideCapProj, clamp(ballXProj + 10.5, -15.0, PITCH_HALF_L - 9.0));
    out.x = wingProj * dir;
    out.y = 0;
    out.z = clamp(sideSign * (PITCH_HALF_W * 0.82), -PITCH_HALF_W + 2.8, PITCH_HALF_W - 2.8);
    intent = ballXProj > 2.0 ? TacticalIntent.OVERLAP_RUN : TacticalIntent.SUPPORT_POCKET;
    wantSprint = ballXProj > 0;
    candidateForCall = ballXProj > -4.0;
  } else {
    // Defenders & holding midfielders maintain wide rest-defense spacing across 100.5m pitch
    const baseProj = clamp((p.anchorX || -0.4) * PITCH_HALF_L * 0.78 + Math.max(0, ballXProj) * 0.28, -PITCH_HALF_L + 10, 20.0);
    out.x = clamp(baseProj * dir, -oppGoalX + dir * 8.0, oppGoalX - dir * 24.0);
    out.y = 0;
    out.z = clamp((p.anchorZ || 0) * PITCH_HALF_W * 0.90, -PITCH_HALF_W + 3.2, PITCH_HALF_W - 3.2);
    intent = TacticalIntent.MAINTAIN_SHAPE;
    wantSprint = false;
    candidateForCall = false;
  }

  return { wantSprint, intent, candidateForCall };
}

export function computeAttackingOffBallRushZeroGC(
  p: PlayerState,
  owner: PlayerState | null,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  out: Vec3
): AttackingAIResult {
  if (
    p.role === PlayerRole.GK ||
    state.ball.ownerId === p.id ||
    isPlayerSentOff(state, p.id)
  ) {
    return _noRushResult;
  }

  const teamIdx = p.team === TeamSide.HOME ? 0 : 1;
  const dir = getAttackDir(p.team);
  const slot = getGlobalSlot(p);
  const atk = rt.attacking;
  const offsideLineX = p.team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
  const onsideMaxProj = clamp(
    Math.max(offsideLineX * dir - 0.58, state.ball.pos.x * dir - 0.35),
    -PITCH_HALF_L + 4.0,
    PITCH_HALF_L - 2.5
  );

  // Priority 1: Latched Rebound Crash after a teammate's shot
  if (
    atk.reboundCrashTimer[teamIdx] > 0 &&
    (atk.reboundCrashSlots[teamIdx * 2] === slot || atk.reboundCrashSlots[teamIdx * 2 + 1] === slot)
  ) {
    const laneSign = atk.reboundCrashSlots[teamIdx * 2] === slot ? 1 : -1;
    const crashProj = clamp(Math.min(onsideMaxProj, PITCH_HALF_L - 6.8), -PITCH_HALF_L + 3.0, PITCH_HALF_L - 2.5);
    out.x = crashProj * dir;
    out.y = 0;
    out.z = clamp(state.ball.pos.z * 0.35 + laneSign * 3.4, -GOAL_HALF_W - 2.5, GOAL_HALF_W + 2.5);
    _activeRushResult.applied = true;
    _activeRushResult.mode = 'REBOUND_CRASH';
    _activeRushResult.wantSprint = true;
    _activeRushResult.intent = TacticalIntent.RUN_THROUGH;
    _activeRushResult.candidateForCall = false;
    return _activeRushResult;
  }

  const isAttackerOrAttackMid =
    p.role === PlayerRole.ST ||
    p.role === PlayerRole.WG ||
    p.shirtNumber === 10 ||
    p.shirtNumber === 8;

  // Priority 2: Turnover Counter-Attack Rush Wave (<4 rest-defenders)
  const isLatchedRushRunner =
    atk.rushRunnerSlots[teamIdx * 3] === slot ||
    atk.rushRunnerSlots[teamIdx * 3 + 1] === slot ||
    atk.rushRunnerSlots[teamIdx * 3 + 2] === slot;
  if (atk.rushTimer[teamIdx] > 0 && (isLatchedRushRunner || isAttackerOrAttackMid)) {
    const desiredProj = clamp(
      Math.min(onsideMaxProj, Math.max(p.pos.x * dir + 16.0, state.ball.pos.x * dir + 14.0)),
      -PITCH_HALF_L + 3.0,
      PITCH_HALF_L - 2.5
    );
    const laneZ =
      p.role === PlayerRole.ST
        ? clamp(p.pos.z * 0.55, -9.5, 9.5)
        : p.role === PlayerRole.WG
          ? clamp(Math.sign(p.anchorZ || p.pos.z || 1) * 16.5, -PITCH_HALF_W + 4.5, PITCH_HALF_W - 4.5)
          : clamp(p.pos.z * 0.8, -15.0, 15.0);
    out.x = clamp(desiredProj * dir, -PITCH_HALF_L + 2.5, PITCH_HALF_L - 2.5);
    out.y = 0;
    out.z = laneZ;
    _activeRushResult.applied = true;
    _activeRushResult.mode = 'RUSH_WAVE';
    _activeRushResult.wantSprint = true;
    _activeRushResult.intent = TacticalIntent.RUN_THROUGH;
    _activeRushResult.candidateForCall = true;
    return _activeRushResult;
  }

  // Priority 3: Early Penalty-Box Cross Positioning & Waiting Poised Onside when wide teammate enters crossing corridor
  const carrier = owner && owner.team === p.team && owner.id !== p.id ? owner : null;
  if (
    carrier &&
    carrier.pos.x * dir > PITCH_HALF_L - 56.0 &&
    Math.abs(carrier.pos.z) > 14.5 &&
    isAttackerOrAttackMid
  ) {
    const crossSide = Math.sign(carrier.pos.z || 1);
    if (p.role === PlayerRole.ST || p.shirtNumber === 9) {
      // Striker moves early & waits poised onside in the prime near-post / central 10.5m header slot
      const stProj = clamp(
        Math.min(onsideMaxProj, PITCH_HALF_L - 10.4),
        PITCH_HALF_L - 18.5,
        PITCH_HALF_L - 6.8
      );
      out.x = stProj * dir;
      out.y = 0;
      out.z = clamp(crossSide * 3.6, -GOAL_HALF_W, GOAL_HALF_W);
      const distToCrossSlot = Math.hypot(p.pos.x - out.x, p.pos.z - out.z);
      _activeRushResult.applied = true;
      _activeRushResult.mode = SpaceTempoMode.TEMPO_ACCELERATE_SURGE;
      _activeRushResult.wantSprint = distToCrossSlot > 2.6;
      _activeRushResult.intent = distToCrossSlot > 2.6 ? TacticalIntent.RUN_THROUGH : TacticalIntent.SUPPORT_POCKET;
      _activeRushResult.candidateForCall = true;
      return _activeRushResult;
    }
    if (p.shirtNumber === 10 || p.shirtNumber === 8 || p.role === PlayerRole.CM || p.role === PlayerRole.WG) {
      // Weak-side WG waits at far-post (11.2m), #10 waits at penalty spot (15.0m), #8 waits at D/cutback edge (20.8m)
      const desiredCrossDepth =
        p.role === PlayerRole.WG
          ? PITCH_HALF_L - 11.2
          : p.shirtNumber === 10
            ? PITCH_HALF_L - 15.2
            : PITCH_HALF_L - 20.6;
      const amProj = clamp(
        Math.min(onsideMaxProj, desiredCrossDepth),
        PITCH_HALF_L - 24.5,
        PITCH_HALF_L - 7.0
      );
      out.x = amProj * dir;
      out.y = 0;
      out.z =
        p.role === PlayerRole.WG
          ? clamp(-crossSide * 7.2, -14.5, 14.5)
          : p.shirtNumber === 10
            ? clamp(-crossSide * 1.8, -9.5, 9.5)
            : clamp(crossSide * 4.2, -11.5, 11.5);
      const distToCrossSlot = Math.hypot(p.pos.x - out.x, p.pos.z - out.z);
      _activeRushResult.applied = true;
      _activeRushResult.mode = SpaceTempoMode.TEMPO_ACCELERATE_SURGE;
      _activeRushResult.wantSprint = distToCrossSlot > 2.8;
      _activeRushResult.intent = distToCrossSlot > 2.8 ? TacticalIntent.RUN_THROUGH : TacticalIntent.SUPPORT_POCKET;
      _activeRushResult.candidateForCall = true;
      return _activeRushResult;
    }
  }

  // Priority 4: Aggressive SEAM_ATTACK gap run through open defensive backline seam
  const seamW = atk.bestSeamWidth[teamIdx];
  const seamX = atk.bestSeamX[teamIdx];
  const seamZ = atk.bestSeamZ[teamIdx];
  if (
    carrier &&
    seamW >= 4.4 &&
    isAttackerOrAttackMid &&
    Math.abs(p.pos.z - seamZ) <= 18.0 &&
    p.pos.x * dir >= carrier.pos.x * dir - 4.0
  ) {
    const seamRunProj = clamp(
      Math.min(onsideMaxProj, Math.max(seamX * dir + 7.5, p.pos.x * dir + 9.5)),
      -PITCH_HALF_L + 3.0,
      PITCH_HALF_L - 2.5
    );
    if (seamRunProj > p.pos.x * dir + 3.5) {
      out.x = seamRunProj * dir;
      out.y = 0;
      out.z = clamp(seamZ, -PITCH_HALF_W + 4.5, PITCH_HALF_W - 4.5);
      _activeRushResult.applied = true;
      _activeRushResult.mode = 'SEAM_ATTACK';
      _activeRushResult.wantSprint = true;
      _activeRushResult.intent = TacticalIntent.RUN_THROUGH;
      _activeRushResult.candidateForCall = true;
      return _activeRushResult;
    }
  }

  return _noRushResult;
}

const _rayScores13 = new Float64Array(13);

export function computeCreativeCarrierSteering(
  carrier: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  closestDef: PlayerState | null = null,
  closestDefDist = 20.0
): CarrierSteeringResult {
  const dir = getAttackDir(carrier.team);
  const oppGoalX = dir * PITCH_HALF_L;
  const realSlot = getPlayerSlot(carrier);
  const globalSlot = getGlobalSlot(carrier);
  const laPausaIdx = globalSlot >= 0 && globalSlot < 22 ? globalSlot : realSlot;

  // HIGH-05: Hard-abort La Pausa immediately under < 2.65m defender pressure
  if (closestDefDist < 2.65 && laPausaIdx >= 0 && laPausaIdx < rt.laPausaTimer.length) {
    rt.laPausaTimer[laPausaIdx] = 0;
  }

  const toGoalX = oppGoalX - carrier.pos.x;
  const toGoalZ = clamp(-carrier.pos.z * 0.72, -16.0, 16.0);
  const goalYaw = Math.atan2(toGoalZ, toGoalX);
  const distToGoal = Math.hypot(oppGoalX - carrier.pos.x, carrier.pos.z);
  const upfieldYaw = dir > 0 ? 0 : Math.PI;

  // Check if carrier is on a 1v1 breakaway / rear-chased open run toward goal
  let nonGkBlockersAhead = 0;
  const uGx = (oppGoalX - carrier.pos.x) / Math.max(1, distToGoal);
  const uGz = -carrier.pos.z / Math.max(1, distToGoal);
  for (let i = 0; i < state.players.length; i++) {
    const opp = state.players[i];
    if (opp.team === carrier.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
    const rx = opp.pos.x - carrier.pos.x;
    const rz = opp.pos.z - carrier.pos.z;
    const proj = rx * uGx + rz * uGz;
    if (proj > 0.35 && proj < distToGoal - 0.8) {
      const perp = Math.abs(-rx * uGz + rz * uGx);
      if (perp < 3.6) nonGkBlockersAhead++;
    }
  }

  const defIsBehindCarrier =
    closestDef !== null &&
    closestDef.role !== PlayerRole.GK &&
    (closestDef.pos.x - carrier.pos.x) * dir < -0.25;

  const scan = getScanningPerceptionZeroGC(rt);
  const isTopoBreakaway =
    globalSlot >= 0 &&
    globalSlot < 22 &&
    (scan.initialized
      ? scan.isBreakaway1v1Gk22[globalSlot] === 1
      : evaluateTopologicalBreakawayZeroGC(carrier, state, scan, globalSlot));

  // Case 1: Clean 1v1 vs GK or Rear-Chased Breakaway -> full-sprint direct drive along angle-bisector optimal aim, zero hesitation!
  if (
    isTopoBreakaway ||
    (defIsBehindCarrier &&
      (nonGkBlockersAhead === 0 ||
        measureForwardDribbleSpaceZeroGC(carrier, dir, 0, state.players, state, 14.0) > 7.5))
  ) {
    if (laPausaIdx >= 0 && laPausaIdx < rt.laPausaTimer.length) rt.laPausaTimer[laPausaIdx] = 0;
    const breakawayAngle = isTopoBreakaway
      ? scan.optimalBreakawayAimYaw22[globalSlot]
      : distToGoal < 36.0
        ? goalYaw
        : wrapAngle(upfieldYaw + (goalYaw - upfieldYaw) * 0.35);
    if (realSlot >= 0 && realSlot < 22) {
      rt.spaceTempoMode22[realSlot] = SpaceTempoMode.TEMPO_ACCELERATE_SURGE;
    }
    _steerResult.angle = breakawayAngle;
    _steerResult.speedScale = 1.04;
    _steerResult.wantSprint = true;
    _steerResult.tempoMode = SpaceTempoMode.TEMPO_ACCELERATE_SURGE;
    _steerResult.mode = SpaceTempoMode.TEMPO_ACCELERATE_SURGE;
    _steerResult.inLaPausa = false;
    return _steerResult;
  }

  // Case 2: Close side/oblique duel (< 2.85m) -> skill-aware roll-turn / sharp lateral-forward escape away from defender!
  if (closestDef !== null && closestDefDist < 2.85) {
    if (laPausaIdx >= 0 && laPausaIdx < rt.laPausaTimer.length) rt.laPausaTimer[laPausaIdx] = 0;
    const awayDx = carrier.pos.x - closestDef.pos.x;
    const awayDz = carrier.pos.z - closestDef.pos.z;
    const awayYaw = Math.atan2(awayDz, awayDx);
    const liveCarrier = readLiveSkillsZeroGC(carrier);
    const liveDef = readLiveSkillsZeroGC(closestDef);
    const carrierPow = computePhysicalCombatPower(
      liveCarrier.effStrengthScalar,
      carrier.massKg,
      carrier.balance,
      liveCarrier.effBalanceNorm,
      carrier.matchStamina
    );
    const defPow = computePhysicalCombatPower(
      liveDef.effStrengthScalar,
      closestDef.massKg,
      closestDef.balance,
      liveDef.effBalanceNorm,
      closestDef.matchStamina
    );
    const defOffBalance = closestDef.balance < 0.80 || carrierPow > defPow * 1.06;

    // Evaluate 9 escape rays biased away from defender while maintaining positive forward progress
    let bestAngle = awayYaw;
    let bestScore = -999;
    const refYaw = distToGoal < 34.0 ? goalYaw : upfieldYaw;
    for (let k = -4; k <= 4; k++) {
      const cand = wrapAngle(refYaw + k * 0.30);
      const cx = Math.cos(cand);
      const cz = Math.sin(cand);
      const awayDot = (cx * awayDx + cz * awayDz) / Math.max(0.25, closestDefDist);
      if (awayDot < -0.10) continue;
      const space = measureForwardDribbleSpaceZeroGC(carrier, cx, cz, state.players, state, 14.0);
      const rawProbeX = carrier.pos.x + cx * 4.5;
      const rawProbeZ = carrier.pos.z + cz * 4.5;
      const distOutX = Math.max(0, Math.abs(rawProbeX) - (PITCH_HALF_L - 2.6));
      const distOutZ = Math.max(0, Math.abs(rawProbeZ) - (PITCH_HALF_W - 2.6));
      const nearTouchline = Math.abs(carrier.pos.z) > PITCH_HALF_W - 6.0;
      const nearEndline = Math.abs(carrier.pos.x) > PITCH_HALF_L - 6.0;
      const movingOutZ = nearTouchline && cz * Math.sign(carrier.pos.z) > 0.05;
      const movingOutX = nearEndline && cx * Math.sign(carrier.pos.x) > 0.05;
      const edgePen =
        distOutX * 2.4 +
        distOutZ * 2.4 +
        (movingOutZ ? 3.8 : 0) +
        (movingOutX ? 4.2 : 0) +
        (Math.abs(rawProbeZ) > PITCH_HALF_W - 3.6 ? 1.6 : 0) +
        (Math.abs(rawProbeX) > PITCH_HALF_L - 3.4 ? 2.0 : 0);
      const inwardBonus =
        (nearTouchline && cz * Math.sign(carrier.pos.z) < -0.18 ? 1.1 : 0) +
        (nearEndline && cx * Math.sign(carrier.pos.x) < -0.15 ? 1.25 : 0);
      const rollBonus = defOffBalance && awayDot > 0.25 && cx * dir > 0.25 ? 0.85 : 0;
      const duelHeadingCont = Math.cos(wrapAngle(cand - carrier.pelvisYaw)) * 0.42;
      const score =
        awayDot * 1.65 +
        (space / 14.0) * 1.25 +
        cx * dir * 0.95 +
        rollBonus +
        inwardBonus +
        duelHeadingCont -
        edgePen;
      if (score > bestScore) {
        bestScore = score;
        bestAngle = cand;
      }
    }
    if (realSlot >= 0 && realSlot < 22) {
      rt.spaceTempoMode22[realSlot] = SpaceTempoMode.TEMPO_ACCELERATE_SURGE;
    }
    _steerResult.angle = bestAngle;
    _steerResult.speedScale = 1.02;
    _steerResult.wantSprint = true;
    _steerResult.tempoMode = SpaceTempoMode.TEMPO_ACCELERATE_SURGE;
    _steerResult.mode = SpaceTempoMode.TEMPO_ACCELERATE_SURGE;
    _steerResult.inLaPausa = false;
    return _steerResult;
  }

  // Case 3: 13-Ray Dual-Horizon Space, PPCF & Goal-Seeking Carrier Evaluation
  const baseYaw = distToGoal < 36.0 ? goalYaw : wrapAngle(upfieldYaw + wrapAngle(goalYaw - upfieldYaw) * 0.42);
  let bestRayYaw = baseYaw;
  let bestRayScore = -999;
  let bestRayIdx = 6;
  let bestClearSpace = 0;
  _rayScores13.fill(-999);

  for (let r = -6; r <= 6; r++) {
    const candYaw = wrapAngle(baseYaw + r * 0.22); // +-75.6 deg fan
    const cx = Math.cos(candYaw);
    const cz = Math.sin(candYaw);
    if (cx * dir < -0.25) continue;

    const clearRunway = measureForwardDribbleSpaceZeroGC(carrier, cx, cz, state.players, state, 20.0);
    const rawNearX = carrier.pos.x + cx * 5.2;
    const rawNearZ = carrier.pos.z + cz * 5.2;
    const rawFarX = carrier.pos.x + cx * 10.5;
    const rawFarZ = carrier.pos.z + cz * 10.5;
    const nearX = clamp(rawNearX, -PITCH_HALF_L + 2.5, PITCH_HALF_L - 2.5);
    const nearZ = clamp(rawNearZ, -PITCH_HALF_W + 2.5, PITCH_HALF_W - 2.5);
    const farX = clamp(rawFarX, -PITCH_HALF_L + 2.5, PITCH_HALF_L - 2.5);
    const farZ = clamp(rawFarZ, -PITCH_HALF_W + 2.5, PITCH_HALF_W - 2.5);

    const ppcfNear = sampleCachedPPCF(nearX, nearZ, carrier.team, rt);
    const ppcfFar = sampleCachedPPCF(farX, farZ, carrier.team, rt);
    const xtGain = sampleXT(farX, farZ, carrier.team) - sampleXT(carrier.pos.x, carrier.pos.z, carrier.team);

    // Real-pitch boundary awareness: heavily penalize ANY ray heading across touchlines or goal lines!
    const nearOutZ = Math.max(0, Math.abs(rawNearZ) - (PITCH_HALF_W - 4.0));
    const nearOutX = Math.max(0, Math.abs(rawNearX) - (PITCH_HALF_L - 4.0));
    const farOutZ = Math.max(0, Math.abs(rawFarZ) - (PITCH_HALF_W - 3.2));
    const farOutX = Math.max(0, Math.abs(rawFarX) - (PITCH_HALF_L - 3.2));
    const nearSideline = Math.abs(carrier.pos.z) > PITCH_HALF_W - 8.2;
    const nearByline = Math.abs(carrier.pos.x) > PITCH_HALF_L - 8.0;
    const outwardSidelinePen = nearSideline && cz * Math.sign(carrier.pos.z) > 0.02 ? 4.8 : 0;
    const outwardBylinePen = nearByline && cx * Math.sign(carrier.pos.x) > 0.02 ? 5.4 : 0;
    const touchlinePen =
      nearOutZ * 2.8 +
      nearOutX * 3.0 +
      farOutZ * 1.0 +
      farOutX * 1.1 +
      outwardSidelinePen +
      outwardBylinePen +
      (Math.abs(rawNearZ) > PITCH_HALF_W - 5.2 ? 1.25 : 0);
    const inwardCutBonus =
      (nearSideline && cz * Math.sign(carrier.pos.z) < -0.16 ? 1.25 : 0) +
      (nearByline && cx * Math.sign(carrier.pos.x) < -0.14 ? 1.45 : 0);
    const headingContinuity = Math.cos(wrapAngle(candYaw - carrier.pelvisYaw)) * 0.54;

    const score =
      (clearRunway / 20.0) * 1.65 +
      (ppcfNear * 0.45 + ppcfFar * 0.55) * 0.95 +
      xtGain * 3.4 +
      cx * dir * 0.72 +
      inwardCutBonus +
      headingContinuity -
      touchlinePen;
    _rayScores13[r + 6] = score;
    if (score > bestRayScore) {
      bestRayScore = score;
      bestRayYaw = candYaw;
      bestRayIdx = r + 6;
      bestClearSpace = clearRunway;
    }
  }

  // Parabolic 3-point sub-ray interpolation + micro-deadband eliminates 12.6-deg discrete ray-hopping chatter
  if (bestRayIdx > 0 && bestRayIdx < 12) {
    const sL = _rayScores13[bestRayIdx - 1];
    const sC = _rayScores13[bestRayIdx];
    const sR = _rayScores13[bestRayIdx + 1];
    if (sL > -900 && sR > -900) {
      const denom = sL - 2 * sC + sR;
      if (denom < -1e-5) {
        const subOffset = clamp((0.5 * (sL - sR)) / denom, -0.5, 0.5) * 0.22;
        bestRayYaw = wrapAngle(bestRayYaw + subOffset);
      }
    }
  }
  if (Math.abs(wrapAngle(bestRayYaw - carrier.pelvisYaw)) < 0.068) {
    bestRayYaw = carrier.pelvisYaw;
  }

  // Open-Space Smart Tempo Variety:
  // When completely unpressured (closestDefDist > 16.5m) outside the clinical box during settled play (clock >= 5s),
  // intelligent carriers vary tempo between patient stalking (waiting for teammates to make runs), diagonal probing,
  // progressive carries, and explosive surges; during opening/counter transitions or moderate runways, surge forward!
  if (laPausaIdx >= 0 && laPausaIdx < rt.laPausaTimer.length && closestDefDist >= 7.5) {
    rt.laPausaTimer[laPausaIdx] = 0;
  }

  const clock =
    (state as MatchEngineState & { clockSec?: number }).clockSec ??
    state.stats.halfClockSeconds ??
    0;

  let mode = SpaceTempoMode.PROGRESSIVE_CARRY;
  let speedScale = 0.98;
  let wantSprint = bestClearSpace >= 7.5 && carrier.stamina > 12;

  if (closestDefDist > 16.5 && distToGoal > 24.0 && clock >= 5.0) {
    const bucket = (Math.abs(Math.floor(clock * 0.85)) + realSlot) % 4;
    if (bucket === 0) {
      mode = SpaceTempoMode.STALK_WAIT_RUNNERS;
      speedScale = 0.72;
      wantSprint = false;
    } else if (bucket === 1) {
      mode = SpaceTempoMode.DIAGONAL_PROBE;
      speedScale = 0.75;
      wantSprint = false;
      bestRayYaw = wrapAngle(bestRayYaw + (carrier.pos.z >= 0 ? -0.26 : 0.26));
    } else if (bucket === 2) {
      mode = SpaceTempoMode.PROGRESSIVE_CARRY;
      speedScale = 0.94;
      wantSprint = true;
    } else {
      mode = SpaceTempoMode.TEMPO_ACCELERATE_SURGE;
      speedScale = 1.05;
      wantSprint = true;
    }
  } else if (bestClearSpace >= 8.2) {
    mode = SpaceTempoMode.TEMPO_ACCELERATE_SURGE;
    speedScale = 1.02;
    wantSprint = true;
  } else if (bestClearSpace < 3.8) {
    // Lane congested -> check speed, compose & scan for passes/crosses rather than running blind
    mode = SpaceTempoMode.STALK_WAIT_RUNNERS;
    speedScale = 0.42;
    wantSprint = false;
  } else {
    mode = SpaceTempoMode.PROGRESSIVE_CARRY;
    speedScale = 0.84;
    wantSprint = closestDefDist > 4.6 && bestClearSpace >= 6.0;
  }

  if (realSlot >= 0 && realSlot < 22) {
    rt.spaceTempoMode22[realSlot] = mode;
    const smoothSt = getSmoothedCarrierState(rt);
    const prevTick = smoothSt.tick22[realSlot];
    const tickGap = state.tickCount - prevTick;
    if (prevTick <= 0 || tickGap < 0 || tickGap > 18) {
      smoothSt.yaw22[realSlot] = bestRayYaw;
    } else {
      const yawDiff = wrapAngle(bestRayYaw - smoothSt.yaw22[realSlot]);
      const blendAlpha = Math.abs(yawDiff) > 1.35 ? 0.65 : 0.34;
      smoothSt.yaw22[realSlot] = wrapAngle(smoothSt.yaw22[realSlot] + yawDiff * blendAlpha);
      bestRayYaw = smoothSt.yaw22[realSlot];
    }
    smoothSt.tick22[realSlot] = state.tickCount;
  }

  _steerResult.angle = bestRayYaw;
  _steerResult.speedScale = speedScale;
  _steerResult.wantSprint = wantSprint;
  _steerResult.tempoMode = mode;
  _steerResult.mode = mode;
  _steerResult.inLaPausa = false;
  return _steerResult;
}

export function evaluateAttackingFinishingZeroGC(
  p: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  bestPassScore = 0.25,
  outIn?: FinishingDecision
): FinishingDecision {
  const out = outIn ?? _finishScratch;
  const dir = getAttackDir(p.team);
  const oppGoalX = dir * PITCH_HALF_L;
  const dxGoal = oppGoalX - p.pos.x;
  const distToGoal = Math.hypot(dxGoal, p.pos.z);

  out.shouldShoot = false;
  out.action = ActionType.SHOOT;
  out.aimX = dir;
  out.aimZ = 0;
  out.power = 0.80;
  out.shootUtil = 0;
  out.xg = 0;

  if (p.role === PlayerRole.GK || dxGoal * dir <= 1.5 || distToGoal > 38.5) {
    return out;
  }

  const xg = computeExpectedGoals(p, state);
  out.xg = xg;

  // AC-007: Hard xG >= 0.042 floor prevents 50m / impossible-angle desperation shots
  if (xg < 0.042) {
    return out;
  }

  // Wide Crossing Priority: when wide outside the posts (|z| > 16.0m) with low-to-moderate xG (< 0.16) and a teammate waiting in the box, prefer crossing!
  if (Math.abs(p.pos.z) > GOAL_HALF_W + 9.2 && xg < 0.16) {
    for (let i = 0; i < state.players.length; i++) {
      const mate = state.players[i];
      if (mate.team !== p.team || mate.id === p.id || mate.role === PlayerRole.GK || isPlayerSentOff(state, mate.id)) continue;
      if (mate.pos.x * dir > PITCH_HALF_L - PENALTY_BOX_DEPTH - 5.5 && Math.abs(mate.pos.z) < 19.5) {
        return out;
      }
    }
  }

  // Count non-GK blockers directly inside the central shot corridor
  const uGx = dxGoal / Math.max(0.5, distToGoal);
  const uGz = -p.pos.z / Math.max(0.5, distToGoal);
  let tightBlockers = 0;
  let oppGkZ = 0;
  for (let i = 0; i < state.players.length; i++) {
    const opp = state.players[i];
    if (opp.team === p.team || isPlayerSentOff(state, opp.id)) continue;
    if (opp.role === PlayerRole.GK) {
      oppGkZ = opp.pos.z;
      continue;
    }
    const rx = opp.pos.x - p.pos.x;
    const rz = opp.pos.z - p.pos.z;
    const proj = rx * uGx + rz * uGz;
    if (proj > 0.45 && proj < Math.min(distToGoal - 0.6, 14.0)) {
      const perp = Math.abs(-rx * uGz + rz * uGx);
      if (perp < 1.15) tightBlockers++;
    }
  }

  const slot = getGlobalSlot(p);
  const scan = getScanningPerceptionZeroGC(rt);
  const isBreakaway1v1 =
    slot >= 0 &&
    slot < 22 &&
    (scan.initialized
      ? scan.isBreakaway1v1Gk22[slot] === 1
      : evaluateTopologicalBreakawayZeroGC(p, state, scan, slot));
  const gkDist = slot >= 0 && slot < 22 ? scan.distToOppGk22[slot] : distToGoal;
  const sweatyMateSlot = slot >= 0 && slot < 22 ? scan.sweatySquareMateSlot22[slot] : -1;
  const sweatyXG = slot >= 0 && slot < 22 ? scan.sweatySquareExpectedXG22[slot] : 0;

  if (isBreakaway1v1) {
    // 2v1 "Sweaty Goal" Solver: when GK rushes out and an unmarked teammate has a strictly higher empty-net tap-in, defer shot to square the pass!
    if (sweatyMateSlot >= 0 && gkDist <= 9.6 && sweatyXG >= 0.64 && sweatyXG > xg + 0.18) {
      return out;
    }
    // On a long open breakaway sprint (> 27.5m out & GK > 12.5m away & actively running), keep sprinting into the clinical 1v1 box window!
    if (distToGoal > 27.5 && gkDist > 12.5 && Math.hypot(p.vel.x, p.vel.z) > 2.2) {
      return out;
    }
  }

  const hunger = slot >= 0 ? rt.attacking.hungerToScore[slot] : 0.65;
  const atkW = getAttackingWeightsZeroGC(p.team, slot, rt, _defaultWeightsScratch);

  const inPrimeBox =
    p.pos.x * dir > PITCH_HALF_L - PENALTY_BOX_DEPTH && Math.abs(p.pos.z) < PENALTY_BOX_WIDTH * 0.44;
  const openSightlineBonus = tightBlockers === 0 && distToGoal <= 31.0 ? 0.38 : 0;
  const insideBoxBonus = inPrimeBox ? 0.28 : 0;
  const breakawayBonus = isBreakaway1v1 && distToGoal <= 23.5 ? 0.55 : 0;
  const shootUtil =
    xg * (2.85 + hunger * 0.80) * atkW.shotHunger +
    openSightlineBonus +
    insideBoxBonus +
    breakawayBonus -
    tightBlockers * 0.26;
  out.shootUtil = shootUtil;

  const passRefCap = inPrimeBox && tightBlockers <= 1 ? Math.min(0.60, bestPassScore * 0.66) : Math.min(0.72, bestPassScore * 0.74);
  const threshold = Math.max(0.24, passRefCap);
  if (tightBlockers >= 2 && distToGoal > 15.0) {
    return out;
  }
  if (
    shootUtil < threshold &&
    !(distToGoal <= 22.5 && tightBlockers === 0) &&
    !(isBreakaway1v1 && distToGoal <= 24.0)
  ) {
    return out;
  }

  // Aim past GK into the wider open goal corner using exact post-to-post angle-bisector solver on 1v1!
  const preferFarCornerSign =
    isBreakaway1v1 && slot >= 0 && slot < 22
      ? scan.preferNearOrFarCornerSign22[slot]
      : Math.abs(p.pos.z) > 3.0
        ? -Math.sign(p.pos.z)
        : oppGkZ >= 0
          ? -1
          : 1;
  const openCornerSign =
    !isBreakaway1v1 && Math.abs(oppGkZ - preferFarCornerSign * (GOAL_HALF_W * 0.5)) < 1.35
      ? -preferFarCornerSign
      : preferFarCornerSign;
  const targetGoalZ = clamp(
    openCornerSign * (GOAL_HALF_W * 0.66),
    -GOAL_HALF_W + 0.62,
    GOAL_HALF_W - 0.62
  );

  const tac = p.team === TeamSide.HOME ? rt.homeTactics : rt.awayTactics;
  const isIllusionist = tac.attackingBrain === AttackingBrainArchetype.CREATIVE_ILLUSIONIST;
  const inHalfSpaceAngle = Math.abs(p.pos.z) >= 5.5 && distToGoal >= 11.5 && distToGoal <= 26.5;
  const useFinesse = inHalfSpaceAngle || (isIllusionist && Math.abs(p.pos.z) >= 3.2 && distToGoal <= 26.5);

  out.shouldShoot = true;
  out.action = useFinesse ? ActionType.FINESSE_SHOT : ActionType.SHOOT;
  // Direction vector from shooter to target goal corner (consumed directly by queueOrPerformBallActionWithTurnZeroGC)
  out.aimX = oppGoalX - p.pos.x;
  out.aimZ = targetGoalZ - p.pos.z;
  out.power = clamp(
    useFinesse ? 0.64 + (distToGoal / 28.0) * 0.24 : 0.70 + (distToGoal / 28.0) * 0.25,
    0.58,
    0.95
  );
  return out;
}

export function latchReboundCrashersZeroGC(
  shooter: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime
): void {
  const teamIdx = shooter.team === TeamSide.HOME ? 0 : 1;
  const dir = getAttackDir(shooter.team);
  const oppGoalX = dir * PITCH_HALF_L;

  rt.attacking.reboundCrashTimer[teamIdx] = Math.fround(2.2);

  let bestSlotA = -1;
  let bestSlotB = -1;
  let bestDistA = Infinity;
  let bestDistB = Infinity;

  for (let i = 0; i < state.players.length; i++) {
    const mate = state.players[i];
    if (
      mate.team !== shooter.team ||
      mate.id === shooter.id ||
      mate.role === PlayerRole.GK ||
      isPlayerSentOff(state, mate.id)
    ) {
      continue;
    }
    const dGoal = Math.hypot(oppGoalX - mate.pos.x, mate.pos.z);
    if (dGoal < bestDistA) {
      bestDistB = bestDistA;
      bestSlotB = bestSlotA;
      bestDistA = dGoal;
      bestSlotA = getGlobalSlot(mate);
    } else if (dGoal < bestDistB) {
      bestDistB = dGoal;
      bestSlotB = getGlobalSlot(mate);
    }
  }

  rt.attacking.reboundCrashSlots[teamIdx * 2] = bestSlotA;
  rt.attacking.reboundCrashSlots[teamIdx * 2 + 1] = bestSlotB;
}

export function calibratePassPowerForTarget(
  passer: PlayerState,
  dist: number,
  action: ActionType
): number {
  const passPowerSkill = clamp(passer.passPower || 0.85, 0.70, 1.05);
  let raw = 0.45;
  if (action === ActionType.LOB_PASS) {
    raw = 0.28 + (dist / 54.0) * 0.64;
  } else if (action === ActionType.THROUGH_BALL) {
    raw = 0.26 + (dist / 45.0) * 0.64;
  } else {
    raw = 0.22 + (dist / 42.0) * 0.68;
  }
  return clamp(raw / Math.sqrt(passPowerSkill), 0.18, 0.96);
}

export const calibratePassPowerForTaskOrTarget = calibratePassPowerForTarget;

export interface CarrierGoalOpportunityOut {
  openGoalRunwayM: number;
  frontalBlockerDist: number;
  canDribblePast: boolean;
  hasOpenSpaceToGoal: boolean;
  shouldDriveNotPass: boolean;
  bestOpenMateSlot: number;
  bestOpenMateGoalAdvantage: number;
}

const _goalOppScratch: CarrierGoalOpportunityOut = {
  openGoalRunwayM: 0,
  frontalBlockerDist: 99,
  canDribblePast: true,
  hasOpenSpaceToGoal: false,
  shouldDriveNotPass: false,
  bestOpenMateSlot: -1,
  bestOpenMateGoalAdvantage: 0,
};

/**
 * Real-football carrier goal-opportunity brain (Zero-GC):
 * - Detects open space / direct corridor to goal vs frontal blockers.
 * - If the carrier has an open runway to goal (or can cleanly beat the single frontal defender)
 *   and no teammate has a strictly superior wide-open tap-in/breakaway ahead, sets
 *   `shouldDriveNotPass = true` so the carrier drives rapidly toward goal and finishes instead of
 *   passing needlessly.
 * - If blocked (`!canDribblePast`), clears `shouldDriveNotPass` so the carrier selects the optimal
 *   technical pass (ground pass, through ball, lob/switch, or cross) to unlock the scoring aim.
 */
export function evaluateCarrierGoalOpportunityZeroGC(
  carrier: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  out: CarrierGoalOpportunityOut = _goalOppScratch
): CarrierGoalOpportunityOut {
  const dir = getAttackDir(carrier.team);
  const oppGoalX = dir * PITCH_HALF_L;
  const dxG = oppGoalX - carrier.pos.x;
  const dzG = -carrier.pos.z;
  const distToGoal = Math.max(0.5, Math.hypot(dxG, dzG));
  const uGx = dxG / distToGoal;
  const uGz = dzG / distToGoal;

  const openGoalRunwayM = measureForwardDribbleSpaceZeroGC(
    carrier,
    uGx,
    uGz,
    state.players,
    state,
    26.0
  );

  const liveCarrier = readLiveSkillsZeroGC(carrier);
  const carrierPow = computePhysicalCombatPower(
    liveCarrier.effStrengthScalar,
    carrier.massKg,
    carrier.balance,
    liveCarrier.effBalanceNorm,
    carrier.matchStamina
  );
  const carrierDribSkill = computeExplosiveDribbleSkill01(carrier);

  let frontalBlockerDist = 99;
  let frontalBlocker: PlayerState | null = null;
  let closeBlockersWithin45 = 0;
  for (let i = 0; i < state.players.length; i++) {
    const opp = state.players[i];
    if (opp.team === carrier.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) {
      continue;
    }
    const ox = opp.pos.x - carrier.pos.x;
    const oz = opp.pos.z - carrier.pos.z;
    const d = Math.hypot(ox, oz);
    if (d < 4.5) closeBlockersWithin45++;
    if (d < 0.05 || d > 18.0) continue;
    const fwdGoal = ox * uGx + oz * uGz;
    const latGoal = Math.abs(-ox * uGz + oz * uGx);
    if (fwdGoal > -0.4 && latGoal < 3.4 + fwdGoal * 0.14 && d < frontalBlockerDist) {
      frontalBlockerDist = d;
      frontalBlocker = opp;
    }
  }

  let canBeatSingleBlocker = false;
  if (frontalBlocker && frontalBlockerDist >= 2.7 && closeBlockersWithin45 <= 1) {
    const liveDef = readLiveSkillsZeroGC(frontalBlocker);
    const defPow = computePhysicalCombatPower(
      liveDef.effStrengthScalar,
      frontalBlocker.massKg,
      frontalBlocker.balance,
      liveDef.effBalanceNorm,
      frontalBlocker.matchStamina
    );
    const speedEdge = (carrier.baseSpeed || 4.0) - (frontalBlocker.baseSpeed || 4.0);
    canBeatSingleBlocker =
      (carrierDribSkill >= 0.72 && speedEdge >= 0.12) ||
      carrierPow > defPow * 1.14 ||
      frontalBlocker.balance < 0.76;
  }

  const canDribblePast =
    carrier.role !== PlayerRole.GK &&
    (frontalBlockerDist >= 4.6 || (canBeatSingleBlocker && openGoalRunwayM >= 6.5));

  const pinnedInWideCorner =
    Math.abs(carrier.pos.z) > PITCH_HALF_W - 9.0 &&
    (distToGoal > 28.0 || carrier.pos.x * dir > PITCH_HALF_L - 18.0);
  // True wide crossing lane on the 100.5m-wide pitch is strictly OUTSIDE the penalty box (|z| > 31.3m) with a box target waiting,
  // so central & half-space carriers with open grass ahead explode cleanly toward goal!
  let hasBoxTargetWaiting = false;
  if (Math.abs(carrier.pos.z) > PENALTY_BOX_WIDTH * 0.5 + 1.5 && carrier.pos.x * dir > PITCH_HALF_L - 48.0) {
    for (let i = 0; i < state.players.length; i++) {
      const m = state.players[i];
      if (m.team !== carrier.team || m.id === carrier.id || m.role === PlayerRole.GK || isPlayerSentOff(state, m.id)) continue;
      if (m.pos.x * dir > PITCH_HALF_L - PENALTY_BOX_DEPTH - 5.0 && Math.abs(m.pos.z) < 22.0) {
        hasBoxTargetWaiting = true;
        break;
      }
    }
  }
  const inWideCrossingLane =
    carrier.pos.x * dir > PITCH_HALF_L - 48.0 &&
    Math.abs(carrier.pos.z) > PENALTY_BOX_WIDTH * 0.5 + 1.5 &&
    hasBoxTargetWaiting;

  const minRunwayForDirectGoalDrive =
    distToGoal <= 32.0 ? Math.min(6.8, Math.max(4.0, distToGoal - 4.5)) : 8.2;
  const hasOpenSpaceToGoal =
    carrier.role !== PlayerRole.GK &&
    canDribblePast &&
    !pinnedInWideCorner &&
    !inWideCrossingLane &&
    openGoalRunwayM >= minRunwayForDirectGoalDrive &&
    carrier.pos.x * dir > -36.0;

  // Check whether any unmarked teammate has an unmistakably superior open scoring tap-in / breakaway
  const offsideLineX = carrier.team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
  let bestOpenMateSlot = -1;
  let bestOpenMateGoalAdvantage = 0;
  for (let i = 0; i < state.players.length; i++) {
    const mate = state.players[i];
    if (
      mate.team !== carrier.team ||
      mate.id === carrier.id ||
      mate.role === PlayerRole.GK ||
      isPlayerSentOff(state, mate.id)
    ) {
      continue;
    }
    if (isPlayerOffside(mate, offsideLineX, rt)) continue;
    const mdxG = oppGoalX - mate.pos.x;
    const mdzG = -mate.pos.z;
    const mateGoalDist = Math.max(0.5, Math.hypot(mdxG, mdzG));
    const mateRunway = measureForwardDribbleSpaceZeroGC(
      mate,
      mdxG / mateGoalDist,
      mdzG / mateGoalDist,
      state.players,
      state,
      20.0
    );
    let mateNearestOpp = 99;
    for (let j = 0; j < state.players.length; j++) {
      const opp = state.players[j];
      if (opp.team === carrier.team || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
      const dm = Math.hypot(opp.pos.x - mate.pos.x, opp.pos.z - mate.pos.z);
      if (dm < mateNearestOpp) mateNearestOpp = dm;
    }
    if (mateNearestOpp < 4.0) continue;
    const goalProgressAdvantage = distToGoal - mateGoalDist;
    const runwayAdvantage = mateRunway - openGoalRunwayM;
    const isClearTapIn =
      mateGoalDist < 15.0 &&
      Math.abs(mate.pos.z) < 11.5 &&
      mateNearestOpp >= 4.2 &&
      distToGoal > mateGoalDist + 4.0;
    const advantageScore =
      (isClearTapIn ? 18.0 : 0) +
      goalProgressAdvantage * 0.95 +
      Math.max(0, runwayAdvantage) * 0.55 +
      Math.min(6.0, mateNearestOpp - 3.5);
    if (
      (isClearTapIn || (goalProgressAdvantage >= 9.0 && mateRunway >= 9.0 && mateNearestOpp >= 5.2)) &&
      advantageScore > bestOpenMateGoalAdvantage
    ) {
      bestOpenMateGoalAdvantage = advantageScore;
      bestOpenMateSlot = getGlobalSlot(mate);
    }
  }

  const carrierSlot = getGlobalSlot(carrier);
  const scan = getScanningPerceptionZeroGC(rt);
  const isScanBreakaway1v1 =
    carrierSlot >= 0 &&
    carrierSlot < 22 &&
    (scan.initialized
      ? scan.isBreakaway1v1Gk22[carrierSlot] === 1
      : evaluateTopologicalBreakawayZeroGC(carrier, state, scan, carrierSlot));
  const hasSweaty2v1TapIn =
    isScanBreakaway1v1 &&
    scan.sweatySquareMateSlot22[carrierSlot] >= 0 &&
    scan.distToOppGk22[carrierSlot] <= 11.0 &&
    scan.sweatySquareExpectedXG22[carrierSlot] >= 0.62;

  const mateHasSuperiorGoalTapIn = bestOpenMateGoalAdvantage >= 16.5 || hasSweaty2v1TapIn;
  const effectiveOpenSpaceToGoal = hasOpenSpaceToGoal || isScanBreakaway1v1;
  out.openGoalRunwayM = openGoalRunwayM;
  out.frontalBlockerDist = frontalBlockerDist;
  out.canDribblePast = canDribblePast || isScanBreakaway1v1;
  out.hasOpenSpaceToGoal = effectiveOpenSpaceToGoal;
  out.shouldDriveNotPass = effectiveOpenSpaceToGoal && !mateHasSuperiorGoalTapIn;
  out.bestOpenMateSlot = hasSweaty2v1TapIn ? scan.sweatySquareMateSlot22[carrierSlot] : bestOpenMateSlot;
  out.bestOpenMateGoalAdvantage = hasSweaty2v1TapIn
    ? Math.max(bestOpenMateGoalAdvantage, 24.0)
    : bestOpenMateGoalAdvantage;
  return out;
}

export function evaluateAttackingCarrierAction(
  p: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  closestDefDist: number,
  minScoreFloor = 0
): boolean {
  if (state.ball.ownerId !== p.id || isPlayerSentOff(state, p.id)) return false;

  // 1. Clinical finishing check first (including half-space FINESSE_SHOT)
  const finish = evaluateAttackingFinishingZeroGC(p, state, rt, Math.max(0.22, minScoreFloor), _finishScratch);
  if (finish.shouldShoot) {
    queueOrPerformBallActionWithTurnZeroGC(
      state,
      p,
      finish.action,
      finish.aimX,
      finish.aimZ,
      finish.power
    );
    latchReboundCrashersZeroGC(p, state, rt);
    return true;
  }

  // Real-football open-space-to-goal discipline: if carrier has an open runway straight to goal and
  // no teammate has a clear tap-in/breakaway advantage, keep driving rapidly toward goal instead of passing!
  const goalOpp = evaluateCarrierGoalOpportunityZeroGC(p, state, rt);
  if (goalOpp.shouldDriveNotPass) {
    return false;
  }

  // 2. Evaluate tactical pass options (ground LOW_PASS, seam THROUGH_BALL, and aerial LOB_PASS over ground blockers!)
  const dir = getAttackDir(p.team);
  const offsideLineX = p.team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
  const bellmanArr = p.team === TeamSide.HOME ? rt.bellmanValHome : rt.bellmanValAway;
  const ownForwardSpace = measureForwardDribbleSpaceZeroGC(p, dir, 0, state.players, state, 20.0);
  const distToOppGoal = Math.hypot(dir * PITCH_HALF_L - p.pos.x, p.pos.z);
  const hasOpenCarryRunway =
    closestDefDist >= 9.5 && ownForwardSpace >= 14.5 && distToOppGoal > 25.0;

  const passerSlot = getGlobalSlot(p);
  const atkW = getAttackingWeightsZeroGC(p.team, passerSlot, rt, _defaultWeightsScratch);
  const inBylineCutbackPocket =
    p.pos.x * dir > PITCH_HALF_L - 21.0 && Math.abs(p.pos.z) > 11.5;
  const localFlankCongested = closestDefDist < 6.5 || ownForwardSpace < 10.5;

  let bestMate: PlayerState | null = null;
  let bestAction: ActionType = ActionType.LOW_PASS;
  let bestAimX = dir;
  let bestAimZ = 0;
  let bestPower = 0.52;
  let bestScore = -999;

  for (let i = 0; i < state.players.length; i++) {
    const mate = state.players[i];
    if (
      mate.team !== p.team ||
      mate.id === p.id ||
      isPlayerSentOff(state, mate.id)
    ) {
      continue;
    }
    if (mate.role === PlayerRole.GK && closestDefDist > 3.0) continue;

    if (isPlayerOffside(mate, offsideLineX, rt)) {
      if (!shouldPasserAttemptSlightlyOffsideRunnerZeroGC(p, mate, offsideLineX, dir, state)) {
        continue;
      }
    }

    const isActiveSeamRunner =
      mate.tacticalIntent === TacticalIntent.RUN_THROUGH ||
      mate.tacticalIntent === TacticalIntent.OVERLAP_RUN ||
      rt.oneTwoRunners.has(mate.id);
    const mateRunningFwd = mate.vel.x * dir > 1.45 || isActiveSeamRunner;
    const leadSec = isActiveSeamRunner ? 0.68 : mateRunningFwd ? 0.58 : 0.22;
    const targetX = clamp(mate.pos.x + mate.vel.x * leadSec, -PITCH_HALF_L + 2.5, PITCH_HALF_L - 2.5);
    const targetZ = clamp(mate.pos.z + mate.vel.z * leadSec, -PITCH_HALF_W + 2.5, PITCH_HALF_W - 2.5);

    const dx = targetX - p.pos.x;
    const dz = targetZ - p.pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 4.2 || dist > 68.0) continue;

    const ux = dx / dist;
    const uz = dz / dist;
    let intermediateGroundBlocker = false;
    let softLaneBlockPen = 0;
    let receiverNearestDef = Infinity;

    for (let j = 0; j < state.players.length; j++) {
      const opp = state.players[j];
      if (opp.team === p.team || isPlayerSentOff(state, opp.id)) continue;
      const dRec = Math.hypot(opp.pos.x - targetX, opp.pos.z - targetZ);
      if (dRec < receiverNearestDef) receiverNearestDef = dRec;

      const ox = opp.pos.x - p.pos.x;
      const oz = opp.pos.z - p.pos.z;
      const proj = ox * ux + oz * uz;
      if (proj > 0.9 && proj < dist - 1.2) {
        const perp = Math.abs(-ox * uz + oz * ux);
        if (perp < 1.65 && proj < dist - 1.8) {
          intermediateGroundBlocker = true;
        }
        const corridorHalfW = 1.45 + (proj / Math.max(8.0, dist)) * 1.15;
        if (perp < corridorHalfW) {
          const pen = 1.0 - perp / corridorHalfW;
          if (pen > softLaneBlockPen) softLaneBlockPen = pen;
        }
      }
    }

    const fwdDelta = dx * dir;
    const isBylineCutbackTarget =
      inBylineCutbackPocket &&
      targetX * dir > PITCH_HALF_L - PENALTY_BOX_DEPTH - 4.5 &&
      Math.abs(targetZ) < 17.5 &&
      fwdDelta >= -12.0 &&
      fwdDelta <= 7.5 &&
      dist >= 5.0 &&
      dist <= 30.0 &&
      receiverNearestDef >= 1.9;
    const isFlankCrossZone =
      !isBylineCutbackTarget &&
      p.pos.x * dir > PITCH_HALF_L - 55.0 &&
      Math.abs(p.pos.z) > 14.5 &&
      targetX * dir > PITCH_HALF_L - PENALTY_BOX_DEPTH - 5.5 &&
      Math.abs(targetZ) < 20.5 &&
      dist >= 8.5;
    const isWideSwitchPass =
      p.pos.z * targetZ < -30.0 &&
      dist >= 28.0 &&
      Math.abs(dz) >= 30.0 &&
      receiverNearestDef >= 4.4 &&
      fwdDelta >= -2.5;
    const isChipOverPresser =
      closestDefDist < 2.4 && softLaneBlockPen >= 0.78 && dist >= 12.0 && receiverNearestDef >= 4.0 && fwdDelta > 3.5;
    const spaceBehindDefLine = Math.max(0, PITCH_HALF_L - offsideLineX * dir);
    const hasTrueThroughBallOpportunity =
      (isActiveSeamRunner || (mateRunningFwd && spaceBehindDefLine >= 13.0)) &&
      fwdDelta > 4.2 &&
      receiverNearestDef >= 2.6 &&
      softLaneBlockPen < 0.68;
    const isOverTheTopLoft =
      hasTrueThroughBallOpportunity &&
      dist >= 27.0 &&
      receiverNearestDef >= 4.2 &&
      softLaneBlockPen >= 0.65 &&
      spaceBehindDefLine >= 20.0;

    let candAction = ActionType.LOW_PASS;
    let lanePen = 0;
    let tacticalPatternBonus = 0;

    if (isFlankCrossZone) {
      // Frequent accurate crosses (mix whipped aerial crosses & driven low crosses when lane is clean!)
      const useDrivenLowCross =
        !intermediateGroundBlocker &&
        softLaneBlockPen < 0.28 &&
        p.pos.x * dir > PITCH_HALF_L - 28.0 &&
        dist <= 22.0 &&
        ((p.index + state.tickCount) % 3 === 0);
      candAction = useDrivenLowCross ? ActionType.LOW_PASS : ActionType.LOB_PASS;
      lanePen = useDrivenLowCross ? softLaneBlockPen * 0.22 : softLaneBlockPen * 0.05;
      tacticalPatternBonus += 0.56 * clamp(atkW.cutbackBias, 0.9, 1.45);
    } else if (intermediateGroundBlocker) {
      // Aerial bypass lob over ground-lane blocker only when receiver is genuinely open upfield or on a congested cross-field switch!
      if (dist >= 18.0 && receiverNearestDef >= 4.2 && (fwdDelta > 6.0 || (isWideSwitchPass && localFlankCongested))) {
        candAction = ActionType.LOB_PASS;
        lanePen = 0.22;
        tacticalPatternBonus = isWideSwitchPass && localFlankCongested ? 0.22 * atkW.switchBias : 0.04;
      } else {
        continue;
      }
    } else if (isBylineCutbackTarget) {
      candAction = mateRunningFwd && fwdDelta > 0.6 ? ActionType.THROUGH_BALL : ActionType.LOW_PASS;
      lanePen = softLaneBlockPen * 0.32;
      tacticalPatternBonus = 0.52 * atkW.cutbackBias;
    } else if ((isWideSwitchPass && localFlankCongested) || isChipOverPresser || isOverTheTopLoft) {
      candAction = ActionType.LOB_PASS;
      lanePen = softLaneBlockPen * 0.14;
      if (isWideSwitchPass && localFlankCongested) {
        tacticalPatternBonus += 0.26 * atkW.switchBias;
      } else {
        tacticalPatternBonus += 0.14 * atkW.verticality;
      }
    } else {
      if (softLaneBlockPen > 0.76) continue;
      lanePen = softLaneBlockPen * 0.48;
      if (hasTrueThroughBallOpportunity) {
        candAction = ActionType.THROUGH_BALL;
        tacticalPatternBonus += (isActiveSeamRunner ? 0.34 : 0.24) * atkW.verticality;
      } else {
        if (softLaneBlockPen < 0.38 && receiverNearestDef >= 2.8) {
          tacticalPatternBonus += 0.30;
        }
        if (rt.oneTwoRunners.has(mate.id) && receiverNearestDef >= 2.1) {
          tacticalPatternBonus += 0.32;
        }
      }
    }

    // Avoid passing into tightly marked static teammates unless delivering an aerial cross to a box jumper
    if (receiverNearestDef < 2.1 && !mateRunningFwd && !isFlankCrossZone) continue;

    const ppcf = sampleCachedPPCF(targetX, targetZ, p.team, rt);
    const bellman = bellmanArr[mate.index] || 0;
    const xtGain = sampleXT(targetX, targetZ, p.team) - sampleXT(p.pos.x, p.pos.z, p.team);
    const callBonus = mate.callForBallTimer > 0 ? 0.24 : 0;
    const mateSlot = getGlobalSlot(mate);
    const matePurpose =
      mateSlot >= 0 ? (rt.scoringPurposeMode22[mateSlot] as ScoringPurposeMode) : ScoringPurposeMode.WAITING_FOR_PASSES;
    // Technical pass-type synergy with teammate's active scoring-purpose brain mode!
    let purposeSynergyBonus = 0;
    if (matePurpose === ScoringPurposeMode.MAKING_THROUGH_BALLS && candAction === ActionType.THROUGH_BALL) {
      purposeSynergyBonus = 0.28;
    } else if (matePurpose === ScoringPurposeMode.WAITING_FOR_CROSSES && isFlankCrossZone) {
      purposeSynergyBonus = 0.30;
    } else if (matePurpose === ScoringPurposeMode.RUNNING && fwdDelta > 3.5) {
      purposeSynergyBonus = 0.22;
    } else if (matePurpose === ScoringPurposeMode.WAITING_FOR_PASSES && !goalOpp.canDribblePast && receiverNearestDef >= 3.2) {
      purposeSynergyBonus = 0.16;
    }
    const openSpaceMateBonus =
      mateSlot === goalOpp.bestOpenMateSlot && goalOpp.bestOpenMateGoalAdvantage > 10.0 ? 0.34 : 0;
    const openRunwayHoldPen = hasOpenCarryRunway && fwdDelta < 14.5 && !isBylineCutbackTarget && !isFlankCrossZone ? 0.24 : 0;

    const score =
      0.26 +
      ppcf * 0.34 +
      bellman * 0.28 +
      xtGain * 2.05 +
      clamp(fwdDelta / 24.0, -0.22, 0.48) +
      clamp((receiverNearestDef - 2.0) / 8.5, 0, 0.30) +
      (mateRunningFwd ? 0.24 : 0) +
      tacticalPatternBonus +
      purposeSynergyBonus +
      openSpaceMateBonus +
      callBonus -
      lanePen -
      openRunwayHoldPen;

    if (score > bestScore) {
      bestScore = score;
      bestMate = mate;
      bestAction = candAction;
      bestAimX = dx;
      bestAimZ = dz;
      bestPower = calibratePassPowerForTarget(p, dist, candAction);
    }
  }

  const bestIsCrossOrCutback =
    bestMate !== null &&
    p.pos.x * dir > PITCH_HALF_L - 55.0 &&
    Math.abs(p.pos.z) > 13.5 &&
    bestMate.pos.x * dir > PITCH_HALF_L - PENALTY_BOX_DEPTH - 5.5 &&
    Math.abs(bestMate.pos.z) < 20.5;

  // When blocked (!canDribblePast), lower the execution threshold so the carrier decisively plays the best technical pass!
  let execFloor = Math.max(
    minScoreFloor,
    bestIsCrossOrCutback
      ? 0.34
      : !goalOpp.canDribblePast
        ? 0.24
        : closestDefDist < 3.0
          ? 0.24
          : closestDefDist < 6.5
            ? 0.38
            : 0.50
  );
  if (hasOpenCarryRunway && !inBylineCutbackPocket && !bestIsCrossOrCutback && goalOpp.canDribblePast) {
    execFloor = Math.max(execFloor, 0.88);
  }

  if (bestMate && bestScore >= execFloor) {
    queueOrPerformBallActionWithTurnZeroGC(state, p, bestAction, bestAimX, bestAimZ, bestPower);
    // Trigger curved pass-and-go (One-Two / third-man triangle) support runs for up to 2 simultaneous attackers
    const passDist = Math.hypot(bestAimX, bestAimZ);
    if (
      (bestAction === ActionType.LOW_PASS || bestAction === ActionType.THROUGH_BALL) &&
      passDist >= 5.5 &&
      passDist <= 19.5 &&
      p.pos.x * dir > -18.0 &&
      (p.role === PlayerRole.CM || p.role === PlayerRole.WG || p.role === PlayerRole.ST || p.role === PlayerRole.FB) &&
      rt.oneTwoRunners.size < 2
    ) {
      const arcSign = p.pos.z <= bestMate.pos.z ? -1 : 1;
      rt.oneTwoRunners.set(p.id, {
        playerId: p.id,
        remainingDist: 14.5,
        timer: 2.4,
        dirX: dir,
        dirZ: arcSign * 0.28,
        arcRateRad: -arcSign * 0.30,
        wallId: bestMate.id,
      });
    }
    return true;
  }

  return false;
}

export function executeAttackingSetPieceKick(
  p: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime
): boolean {
  const ar = state.activeRestart;
  if (!ar) {
    if (p.isHoldingBall && p.role !== PlayerRole.GK) {
      const inwardZ = -Math.sign(p.pos.z || 1);
      performOverheadThrowIn(state, p, getAttackDir(p.team) * 0.45, inwardZ * 0.89, 0.48);
      return true;
    }
    return false;
  }
  if (ar.takerId && ar.takerId !== p.id && state.ball.ownerId !== p.id) {
    return false;
  }

  const dir = getAttackDir(p.team);
  const oppGoalX = dir * PITCH_HALF_L;

  // 1. Outfield Throw-In
  if (ar.type === RestartType.THROW_IN || (p.isHoldingBall && p.role !== PlayerRole.GK)) {
    const inwardSign = -Math.sign(p.pos.z || ar.spot.z || 1);
    let bestMate: PlayerState | null = null;
    let bestScore = -999;
    let fallbackNearest: PlayerState | null = null;
    let fallbackDist = 999;
    for (let i = 0; i < state.players.length; i++) {
      const mate = state.players[i];
      if (mate.team !== p.team || mate.id === p.id || mate.role === PlayerRole.GK || isPlayerSentOff(state, mate.id)) {
        continue;
      }
      const d = distXZ(p.pos, mate.pos);
      if (d < fallbackDist) {
        fallbackDist = d;
        fallbackNearest = mate;
      }
      if (d < 4.5 || d > 28.0) continue;
      if ((mate.pos.z - p.pos.z) * inwardSign < 1.0) continue;
      let nearestOpp = 99;
      for (let j = 0; j < state.players.length; j++) {
        const opp = state.players[j];
        if (opp.team === p.team || isPlayerSentOff(state, opp.id)) continue;
        const doM = distXZ(opp.pos, mate.pos);
        if (doM < nearestOpp) nearestOpp = doM;
      }
      const score = nearestOpp * 1.4 + (mate.pos.x - p.pos.x) * dir * 0.35 - d * 0.12;
      if (score > bestScore) {
        bestScore = score;
        bestMate = mate;
      }
    }
    const chosenMate = bestMate ?? fallbackNearest;
    const aimX = chosenMate ? chosenMate.pos.x - p.pos.x : dir * 8.0;
    const aimZ = chosenMate ? chosenMate.pos.z - p.pos.z : inwardSign * 10.0;
    const dist = Math.hypot(aimX, aimZ) || 10.0;
    performOverheadThrowIn(
      state,
      p,
      aimX / dist,
      aimZ / dist,
      clamp(0.30 + dist / 28.0, 0.34, 0.82),
      chosenMate
    );
    rt.activeSetPiece = null;
    return true;
  }

  // 2. Penalty Kick
  if (ar.type === RestartType.PK) {
    const cornerSign = (Math.floor((state.stats.halfClockSeconds || 1) * 7) + p.index) % 2 === 0 ? 1 : -1;
    const targetZ = cornerSign * (GOAL_HALF_W * 0.66);
    performBallAction(state, p, ActionType.SHOOT, oppGoalX - p.pos.x, targetZ - p.pos.z, 0.82);
    latchReboundCrashersZeroGC(p, state, rt);
    rt.activeSetPiece = null;
    return true;
  }

  // 3. Corner Kick
  if (ar.type === RestartType.CORNER) {
    const targetX = oppGoalX - dir * 9.8;
    const targetZ = -Math.sign(p.pos.z || 1) * 1.4;
    const dx = targetX - p.pos.x;
    const dz = targetZ - p.pos.z;
    const dist = Math.hypot(dx, dz) || 1;
    performBallAction(
      state,
      p,
      ActionType.LOB_PASS,
      dx / dist,
      dz / dist,
      calibratePassPowerForTarget(p, dist, ActionType.LOB_PASS)
    );
    rt.activeSetPiece = null;
    return true;
  }

  // 4. Direct Free Kick within shooting range (< 28.5m)
  const distToGoal = Math.hypot(oppGoalX - p.pos.x, p.pos.z);
  if (ar.type === RestartType.DFK && distToGoal <= 28.5) {
    const cornerSign = p.pos.z >= 0 ? -1 : 1;
    const targetZ = cornerSign * (GOAL_HALF_W * 0.62);
    performBallAction(
      state,
      p,
      ActionType.FINESSE_SHOT,
      oppGoalX - p.pos.x,
      targetZ - p.pos.z,
      clamp(0.68 + (distToGoal / 32.0) * 0.22, 0.66, 0.90)
    );
    latchReboundCrashersZeroGC(p, state, rt);
    rt.activeSetPiece = null;
    return true;
  }

  // 5. Kickoff, Goal Kick, IDFK, or deep/wide DFK -> crisp pass to best unmarked teammate!
  let bestTarget: PlayerState | null = null;
  let bestScore = -999;
  const isKickoff = ar.type === RestartType.KICKOFF;
  const isGoalKick = ar.type === RestartType.GOAL_KICK;

  for (let i = 0; i < state.players.length; i++) {
    const mate = state.players[i];
    if (
      mate.team !== p.team ||
      mate.id === p.id ||
      mate.role === PlayerRole.GK ||
      isPlayerSentOff(state, mate.id)
    ) {
      continue;
    }
    const d = distXZ(p.pos, mate.pos);
    if (d < 4.5 || d > (isGoalKick ? 52.0 : 38.0)) continue;

    let nearestOpp = 99;
    for (let j = 0; j < state.players.length; j++) {
      const opp = state.players[j];
      if (opp.team === p.team || isPlayerSentOff(state, opp.id)) continue;
      const doM = distXZ(opp.pos, mate.pos);
      if (doM < nearestOpp) nearestOpp = doM;
    }

    const rolePref =
      isKickoff && (mate.role === PlayerRole.CM || mate.shirtNumber === 10 || mate.shirtNumber === 8 || mate.shirtNumber === 6)
        ? 6.0
        : 0;
    const { penalty: setPieceLanePen } = evaluatePassLaneBlockPenalty(
      p.pos,
      mate.pos,
      p.team,
      state.players
    );
    const score =
      nearestOpp * 1.35 +
      rolePref -
      setPieceLanePen * 1.45 +
      (isKickoff ? -Math.abs(d - 11.5) * 0.45 : (mate.pos.x - p.pos.x) * dir * 0.25);
    if (score > bestScore) {
      bestScore = score;
      bestTarget = mate;
    }
  }

  if (bestTarget) {
    const dx = bestTarget.pos.x - p.pos.x;
    const dz = bestTarget.pos.z - p.pos.z;
    const dist = Math.hypot(dx, dz) || 1;
    const act = !isKickoff && dist > 25.0 ? ActionType.LOB_PASS : ActionType.LOW_PASS;
    performBallAction(
      state,
      p,
      act,
      dx / dist,
      dz / dist,
      calibratePassPowerForTarget(p, dist, act)
    );
  } else {
    // Guaranteed fallback pass so match can NEVER freeze on a dead-ball restart
    performBallAction(state, p, ActionType.LOW_PASS, -dir * 0.7, 0.7, 0.44);
  }

  rt.activeSetPiece = null;
  return true;
}

export function computeCurvedOneTwoTarget(
  p: PlayerState,
  state: MatchEngineState,
  rt: AIBrainRuntime,
  dt: number,
  out: Vec3
): boolean {
  const runner = rt.oneTwoRunners.get(p.id);
  if (!runner) return false;

  if (
    state.ball.ownerId === p.id ||
    isPlayerSentOff(state, p.id) ||
    runner.timer <= 0 ||
    runner.remainingDist <= 0.5
  ) {
    rt.oneTwoRunners.delete(p.id);
    return false;
  }

  const dir = getAttackDir(p.team);
  const offsideLineX = p.team === TeamSide.HOME ? rt.awayOffsideLineX : rt.homeOffsideLineX;
  const onsideCapProj = clamp(offsideLineX * dir - 0.55, -PITCH_HALF_L + 4.0, PITCH_HALF_L - 2.5);

  const curYaw = Math.atan2(runner.dirZ, runner.dirX);
  const nextYaw = wrapAngle(curYaw + runner.arcRateRad * dt);
  runner.dirX = Math.cos(nextYaw);
  runner.dirZ = Math.sin(nextYaw);

  const leadStep = Math.min(8.5, Math.max(4.5, runner.remainingDist));
  const rawX = p.pos.x + runner.dirX * leadStep;
  const clampedProj = Math.min(rawX * dir, onsideCapProj);

  out.x = clamp(clampedProj * dir, -PITCH_HALF_L + 2.5, PITCH_HALF_L - 2.5);
  out.y = 0;
  out.z = clamp(p.pos.z + runner.dirZ * leadStep, -PITCH_HALF_W + 2.5, PITCH_HALF_W - 2.5);
  return true;
}

export function updateAttackingCombinations(
  state: MatchEngineState,
  rt: AIBrainRuntime,
  dt: number
): void {
  // Advance & prune curved 1-2 runners
  if (rt.oneTwoRunners.size > 0) {
    for (const [playerId, runner] of rt.oneTwoRunners.entries()) {
      runner.timer -= dt;
      let pl: PlayerState | null = null;
      for (let i = 0; i < state.players.length; i++) {
        if (state.players[i].id === playerId) {
          pl = state.players[i];
          break;
        }
      }
      if (!pl || isPlayerSentOff(state, playerId)) {
        rt.oneTwoRunners.delete(playerId);
        continue;
      }
      if (state.ball.lastTouchTeam && state.ball.lastTouchTeam !== pl.team && state.ball.ownerId !== null) {
        rt.oneTwoRunners.delete(playerId);
        continue;
      }
      const spd = Math.hypot(pl.vel.x, pl.vel.z);
      runner.remainingDist -= spd * dt;
      if (runner.timer <= 0 || runner.remainingDist <= 0.4 || state.ball.ownerId === playerId) {
        rt.oneTwoRunners.delete(playerId);
      }
    }
  }

  // Advance third-man combinations
  if (rt.thirdManHome.active) {
    rt.thirdManHome.timer -= dt;
    if (rt.thirdManHome.timer <= 0 || state.ball.ownerId === rt.thirdManHome.runnerId) {
      rt.thirdManHome.active = false;
    }
  }
  if (rt.thirdManAway.active) {
    rt.thirdManAway.timer -= dt;
    if (rt.thirdManAway.timer <= 0 || state.ball.ownerId === rt.thirdManAway.runnerId) {
      rt.thirdManAway.active = false;
    }
  }
}

export function updateFiveLaneOccupancy(
  team: TeamSide | null,
  state: MatchEngineState,
  rt: AIBrainRuntime
): void {
  if (team === null) return;
  const occ = team === TeamSide.HOME ? rt.laneOccHome : rt.laneOccAway;
  occ.fill(0);
  const fullW = PITCH_HALF_W * 2;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.team !== team || p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) continue;
    const normZ = clamp((p.pos.z + PITCH_HALF_W) / fullW, 0, 0.9999);
    const laneIdx = Math.min(4, Math.max(0, Math.floor(normZ * 5)));
    occ[laneIdx]++;
  }
}

export function clampSprintSteeringTangent(
  p: PlayerState,
  moveX: number,
  moveZ: number,
  out: Vec3
): void {
  const mLen = Math.hypot(moveX, moveZ);
  if (mLen < 1e-5) {
    out.x = 0;
    out.y = 0;
    out.z = 0;
    return;
  }
  let nx = moveX / mLen;
  let nz = moveZ / mLen;

  const spd = Math.hypot(p.vel.x, p.vel.z);
  if (spd > 4.1) {
    const vx = p.vel.x / spd;
    const vz = p.vel.z / spd;
    const minDot = 0.0872; // cos(85 deg) — HIGH-04 / INV-ATK-2 sprint carve tangent bound
    const dot = vx * nx + vz * nz;
    if (dot < minDot) {
      const px = -vz;
      const pz = vx;
      const sideSign = nx * px + nz * pz >= 0 ? 1 : -1;
      const perpMag = Math.sqrt(Math.max(0, 1.0 - minDot * minDot));
      nx = vx * minDot + px * sideSign * perpMag;
      nz = vz * minDot + pz * sideSign * perpMag;
    }
  }

  out.x = nx;
  out.y = 0;
  out.z = nz;
}
