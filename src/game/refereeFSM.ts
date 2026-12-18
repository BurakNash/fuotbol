import {
  BALL_OUT_OF_BOUNDS_MARGIN,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PLAYER_RADIUS,
} from './constants';
import { computeOffsideLineX, sampleXT } from './ai/spatial';
import { Mulberry32 } from './prng';
import {
  CollisionFoulCandidate,
  FoulSeverity,
  MatchEngineState,
  MatchPhase,
  PlayerRole,
  PlayerState,
  RefereeCardRecord,
  RefereeToast,
  RestartType,
  TeamSide,
  TouchKind,
  Vec3,
} from './types';

export interface TackleEvaluation {
  occurred: boolean;
  wonBall: boolean;
  isFoul: boolean;
  severity: FoulSeverity;
  tImpact: number;
  isPenaltyBox: boolean;
  behindDot: number;
}

export interface InfractionEvent {
  kind: 'FOUL' | 'OFFSIDE';
  tick: number;
  tImpact: number;
  restartType: RestartType;
  restartTeam: TeamSide;
  spot: Vec3;
  offender: PlayerState;
  severity: FoulSeverity;
  reason: string;
}

export interface AdvantageState {
  active: boolean;
  victimTeam: TeamSide;
  offendingTeam: TeamSide;
  ticksElapsed: number;
  startXT: number;
  spot: Vec3;
  restartType: RestartType;
  deferredCardPlayerId: string | null;
  deferredCardReason: string | null;
}

export const LIVE_FOULS_ARCHIVED = true;

export interface RefereeRuntime {
  rng: Mulberry32;
  foulsArchived: boolean;
  homeOffsideLatchMask: number;
  awayOffsideLatchMask: number;
  homeLastPassWasExempt: boolean;
  awayLastPassWasExempt: boolean;
  yellowCounts: Map<string, number>;
  sentOffIds: Set<string>;
  advantage: AdvantageState | null;
  queuedInfractions: InfractionEvent[];
  lastResetHalfClock: number;
}

const REFEREE_MAP = new WeakMap<MatchEngineState, RefereeRuntime>();
let _refMruState0: MatchEngineState | null = null;
let _refMruRt0: RefereeRuntime | null = null;
let _refMruState1: MatchEngineState | null = null;
let _refMruRt1: RefereeRuntime | null = null;

const OFFSIDE_EXEMPT_RESTARTS = new Set<RestartType>([
  RestartType.CORNER,
  RestartType.THROW_IN,
  RestartType.GOAL_KICK,
  RestartType.KICKOFF,
  RestartType.PK,
]);

export function getOrCreateRefereeRuntime(
  state: MatchEngineState,
  seedOverride?: number
): RefereeRuntime {
  let rt: RefereeRuntime | undefined =
    state === _refMruState0 && _refMruRt0 !== null
      ? _refMruRt0
      : state === _refMruState1 && _refMruRt1 !== null
        ? _refMruRt1
        : REFEREE_MAP.get(state);
  if (!rt) {
    rt = {
      rng: new Mulberry32(seedOverride ?? 0x51a7c0de),
      foulsArchived: LIVE_FOULS_ARCHIVED,
      homeOffsideLatchMask: 0,
      awayOffsideLatchMask: 0,
      homeLastPassWasExempt: false,
      awayLastPassWasExempt: false,
      yellowCounts: new Map(),
      sentOffIds: new Set(),
      advantage: null,
      queuedInfractions: [],
      lastResetHalfClock: state.stats.halfClockSeconds,
    };
    REFEREE_MAP.set(state, rt);
  }
  if (state.stats.halfClockSeconds < rt.lastResetHalfClock - 0.5) {
    rt.homeOffsideLatchMask = 0;
    rt.awayOffsideLatchMask = 0;
    rt.homeLastPassWasExempt = false;
    rt.awayLastPassWasExempt = false;
    rt.advantage = null;
    rt.queuedInfractions.length = 0;
  }
  rt.lastResetHalfClock = state.stats.halfClockSeconds;
  if (_refMruState0 !== state) {
    _refMruState1 = _refMruState0;
    _refMruRt1 = _refMruRt0;
    _refMruState0 = state;
    _refMruRt0 = rt;
  }
  return rt;
}

export function areLiveFoulsArchived(state: MatchEngineState): boolean {
  return getOrCreateRefereeRuntime(state).foulsArchived;
}

export function setLiveFoulsArchived(state: MatchEngineState, archived: boolean): void {
  getOrCreateRefereeRuntime(state).foulsArchived = archived;
}

export function getMatchRng(state: MatchEngineState): Mulberry32 {
  return getOrCreateRefereeRuntime(state).rng;
}

export function isPlayerSentOff(state: MatchEngineState, playerId: string): boolean {
  const rt = getOrCreateRefereeRuntime(state);
  return rt.sentOffIds.size > 0 && rt.sentOffIds.has(playerId);
}

export function clearRefereeTransientState(state: MatchEngineState): void {
  const rt = getOrCreateRefereeRuntime(state);
  rt.homeOffsideLatchMask = 0;
  rt.awayOffsideLatchMask = 0;
  rt.homeLastPassWasExempt = false;
  rt.awayLastPassWasExempt = false;
  rt.advantage = null;
  rt.queuedInfractions.length = 0;
}

/**
 * Latches any teammates of `passer` who are currently in an IFAB Law 11 offside position
 * at the exact moment the ball is played (exempting direct corners, throw-ins, goal kicks, kickoffs).
 */
export function recordPassOffsideSnapshot(
  state: MatchEngineState,
  passer: PlayerState,
  restartType: RestartType | null = null
): void {
  const rt = getOrCreateRefereeRuntime(state);
  const exempt = restartType !== null && OFFSIDE_EXEMPT_RESTARTS.has(restartType);
  const dir = passer.team === TeamSide.HOME ? 1 : -1;

  if (exempt) {
    if (passer.team === TeamSide.HOME) {
      rt.homeOffsideLatchMask = 0;
      rt.homeLastPassWasExempt = true;
    } else {
      rt.awayOffsideLatchMask = 0;
      rt.awayLastPassWasExempt = true;
    }
    return;
  }

  const offsideLineX = computeOffsideLineX(passer.team, state.players, state.ball.pos.x);
  let mask = 0;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.team !== passer.team || p.id === passer.id || p.role === PlayerRole.GK) continue;
    const pAtt = p.pos.x * dir;
    if (pAtt > 0.12 && pAtt > offsideLineX * dir + 0.12) {
      mask |= 1 << p.index;
    }
  }

  if (passer.team === TeamSide.HOME) {
    rt.homeOffsideLatchMask = mask;
    rt.homeLastPassWasExempt = false;
  } else {
    rt.awayOffsideLatchMask = mask;
    rt.awayLastPassWasExempt = false;
  }
}

/**
 * Notifies Referee FSM of a ball contact.
 * IFAB Law 11:
 *  - Only 'CONTROLLED_PLAY' clears the opponent's active offside latches.
 *  - 'OPPONENT_DELIBERATE_SAVE', 'OPPONENT_DEFLECTION', and 'POST_REBOUND' preserve offside latches.
 *  - Returns an InfractionEvent if the touching player was latched offside.
 */
export function onRefereeBallTouch(
  state: MatchEngineState,
  toucher: PlayerState | null,
  kind: TouchKind,
  tImpact = 0
): InfractionEvent | null {
  const rt = getOrCreateRefereeRuntime(state);

  if (kind === 'POST_REBOUND' || !toucher) {
    return null;
  }

  const isHome = toucher.team === TeamSide.HOME;
  const latchedMask = isHome ? rt.homeOffsideLatchMask : rt.awayOffsideLatchMask;
  const exempt = isHome ? rt.homeLastPassWasExempt : rt.awayLastPassWasExempt;
  const bit = 1 << toucher.index;

  let offsideEvent: InfractionEvent | null = null;
  if (!exempt && (latchedMask & bit) !== 0) {
    const restartTeam = isHome ? TeamSide.AWAY : TeamSide.HOME;
    offsideEvent = {
      kind: 'OFFSIDE',
      tick: state.tickCount,
      tImpact,
      restartType: RestartType.IDFK,
      restartTeam,
      spot: {
        x: Math.max(-PITCH_HALF_L + 3, Math.min(PITCH_HALF_L - 3, toucher.pos.x)),
        y: 0,
        z: Math.max(-PITCH_HALF_W + 2, Math.min(PITCH_HALF_W - 2, toucher.pos.z)),
      },
      offender: toucher,
      severity: 'FREE_KICK',
      reason: `Offside (${toucher.name})`,
    };
    rt.queuedInfractions.push(offsideEvent);
  }

  // Clear or preserve opponent latches per Law 11
  if (kind === 'CONTROLLED_PLAY') {
    if (isHome) {
      rt.awayOffsideLatchMask = 0;
      rt.awayLastPassWasExempt = false;
    } else {
      rt.homeOffsideLatchMask = 0;
      rt.homeLastPassWasExempt = false;
    }
  }
  // Once toucher plays the ball cleanly (not offside), reset their own team's previous pass latch
  if (!offsideEvent && kind === 'CONTROLLED_PLAY') {
    if (isHome) {
      rt.homeOffsideLatchMask = 0;
    } else {
      rt.awayOffsideLatchMask = 0;
    }
  }

  return offsideEvent;
}

/**
 * Evaluates sliding or standing tackle contact using boot-sweep geometry vs body collision
 * so clean ball sweeps are rewarded while mistimed/behind leg tackles draw Law 12 fouls/cards.
 */
export function evaluateTackleContact(
  state: MatchEngineState,
  tackler: PlayerState,
  carrier: PlayerState,
  isSlide: boolean,
  distBootToBall: number,
  distBootToCarrier: number,
  distBodyToBall: number,
  distBodyToCarrier: number,
  tImpact = 0.25
): TackleEvaluation {
  const rt = getOrCreateRefereeRuntime(state);
  const reach = isSlide ? 1.75 : 1.3;

  if (
    distBootToBall > reach &&
    distBodyToBall > reach &&
    distBootToCarrier > reach &&
    distBodyToCarrier > reach
  ) {
    return {
      occurred: false,
      wonBall: false,
      isFoul: false,
      severity: 'NONE',
      tImpact: 0,
      isPenaltyBox: false,
      behindDot: 0,
    };
  }

  const toCarrierX = carrier.pos.x - tackler.pos.x;
  const toCarrierZ = carrier.pos.z - tackler.pos.z;
  const mag = Math.hypot(toCarrierX, toCarrierZ) || 1;
  const behindDot =
    (toCarrierX / mag) * Math.cos(carrier.facing) + (toCarrierZ / mag) * Math.sin(carrier.facing);

  const bootSweptBall =
    distBootToBall <= 1.16 &&
    (carrier.shielding < 0.25 || distBootToBall <= distBootToCarrier + 0.24);
  const cleanFrontalSweep = distBodyToBall <= distBodyToCarrier + 0.2 && behindDot < 0.55;

  const violentBodyHit =
    distBodyToCarrier < PLAYER_RADIUS * 1.54 ||
    (distBootToCarrier < 0.76 && distBootToBall > 1.18 && distBodyToCarrier < 1.25);
  const highSpeedBehindShield =
    isSlide &&
    carrier.shielding >= 0.28 &&
    behindDot > 0.68 &&
    Math.hypot(tackler.vel.x, tackler.vel.z) > 5.8;

  const cleanWon = (bootSweptBall || cleanFrontalSweep) && !highSpeedBehindShield;

  if (cleanWon) {
    return {
      occurred: true,
      wonBall: true,
      isFoul: false,
      severity: 'NONE',
      tImpact,
      isPenaltyBox: false,
      behindDot,
    };
  }

  if (!violentBodyHit && !highSpeedBehindShield) {
    return {
      occurred: false,
      wonBall: false,
      isFoul: false,
      severity: 'NONE',
      tImpact: 0,
      isPenaltyBox: false,
      behindDot,
    };
  }

  const slideSpeed = Math.hypot(tackler.vel.x, tackler.vel.z);
  const redCard = isSlide && behindDot > 0.78 && slideSpeed > 6.0;
  const reckless = isSlide && (behindDot > 0.58 || rt.rng.next() < 0.28);
  const severity: FoulSeverity = redCard ? 'RED' : reckless ? 'YELLOW' : 'FREE_KICK';

  // Penalty area check (inside offending team's own box)
  const offendingOwnGoalX = (tackler.team === TeamSide.HOME ? -1 : 1) * PITCH_HALF_L;
  const isPenaltyBox =
    Math.abs(carrier.pos.x - offendingOwnGoalX) <= PENALTY_BOX_DEPTH &&
    Math.abs(carrier.pos.z) <= PENALTY_BOX_WIDTH * 0.5;

  const evt: InfractionEvent = {
    kind: 'FOUL',
    tick: state.tickCount,
    tImpact,
    restartType: isPenaltyBox ? RestartType.PK : RestartType.DFK,
    restartTeam: carrier.team,
    spot: { x: carrier.pos.x, y: 0, z: carrier.pos.z },
    offender: tackler,
    severity,
    reason: isPenaltyBox ? 'Penalty Area Foul' : isSlide ? 'Reckless Slide Tackle' : 'Late Challenge',
  };
  rt.queuedInfractions.push(evt);

  return {
    occurred: true,
    wonBall: false,
    isFoul: true,
    severity,
    tImpact,
    isPenaltyBox,
    behindDot,
  };
}

/**
 * Deterministic (tick, tImpact) lexicographical tiebreaker for simultaneous foul vs offside.
 */
export function resolveSimultaneousInfractions(
  a: InfractionEvent,
  b: InfractionEvent
): InfractionEvent {
  if (a.tick !== b.tick) {
    return a.tick < b.tick ? a : b;
  }
  return a.tImpact <= b.tImpact ? a : b;
}

export function issueRefereeCard(
  state: MatchEngineState,
  player: PlayerState,
  requested: 'YELLOW' | 'RED',
  reason: string
): 'YELLOW' | 'RED' {
  const rt = getOrCreateRefereeRuntime(state);
  const prevYellows = rt.yellowCounts.get(player.id) ?? 0;
  let finalCard: 'YELLOW' | 'RED' = requested;

  if (requested === 'YELLOW') {
    const nextCount = prevYellows + 1;
    rt.yellowCounts.set(player.id, nextCount);
    if (nextCount >= 2) {
      finalCard = 'RED';
      reason = `2nd Yellow (${reason})`;
    }
  }

  if (finalCard === 'RED') {
    rt.sentOffIds.add(player.id);
    // Keep player parked on touchline and out of active play
    player.vel.x = 0;
    player.vel.z = 0;
    player.pos.x = 0;
    player.pos.z = player.team === TeamSide.HOME ? -PITCH_HALF_W - 2.4 : PITCH_HALF_W + 2.4;
  }

  const record: RefereeCardRecord = {
    tick: state.tickCount,
    timeSec: state.stats.halfClockSeconds + (state.stats.half === 2 ? 300 : 0),
    playerId: player.id,
    playerName: player.name,
    team: player.team,
    card: finalCard,
    reason,
  };
  state.cards.push(record);
  return finalCard;
}

export function pushRefereeToast(
  state: MatchEngineState,
  toast: Omit<RefereeToast, 'timer'>,
  durationSec = 2.6
): void {
  state.refereeToast = {
    ...toast,
    timer: durationSec,
  };
}

export interface StepRefereeResult {
  stoppageInfraction: InfractionEvent | null;
}

/**
 * Resolves queued infractions (by tick/tImpact precedence) and evaluates 36-tick -0.08 EPV
 * advantage hysteresis (up to 540 ticks).
 */
export function stepReferee(state: MatchEngineState): StepRefereeResult {
  const rt = getOrCreateRefereeRuntime(state);

  if (state.phase !== MatchPhase.LIVE) {
    rt.advantage = null;
    rt.queuedInfractions.length = 0;
    return { stoppageInfraction: null };
  }

  // 1. Check active advantage hysteresis (36 .. 540 ticks)
  if (rt.advantage && rt.advantage.active) {
    const adv = rt.advantage;
    adv.ticksElapsed += 1;

    // Cancel on goal or out of bounds
    if (
      state.ball.inGoalNet !== null ||
      Math.abs(state.ball.pos.x) > PITCH_HALF_L + BALL_OUT_OF_BOUNDS_MARGIN ||
      Math.abs(state.ball.pos.z) > PITCH_HALF_W + BALL_OUT_OF_BOUNDS_MARGIN
    ) {
      rt.advantage = null;
    } else if (adv.ticksElapsed >= 36 && adv.ticksElapsed <= 540) {
      const owner = state.ball.ownerId
        ? state.players.find((p) => p.id === state.ball.ownerId) || null
        : null;
      const curXT = sampleXT(state.ball.pos.x, state.ball.pos.z, adv.victimTeam);
      const effectiveThreat =
        owner && owner.team === adv.victimTeam ? curXT : curXT - 0.12;
      const lostPossession = owner !== null && owner.team !== adv.victimTeam;

      if (lostPossession || effectiveThreat - adv.startXT <= -0.08) {
        // Advantage failed -> pull play back to original foul spot
        const offender =
          state.players.find((p) => p.id === adv.deferredCardPlayerId) ||
          state.players.find((p) => p.team === adv.offendingTeam)!;
        const rollback: InfractionEvent = {
          kind: 'FOUL',
          tick: state.tickCount,
          tImpact: 0,
          restartType: adv.restartType,
          restartTeam: adv.victimTeam,
          spot: { ...adv.spot },
          offender,
          severity: adv.deferredCardPlayerId ? 'YELLOW' : 'FREE_KICK',
          reason: adv.deferredCardReason ?? 'Advantage Pulled Back',
        };
        rt.advantage = null;
        rt.queuedInfractions.length = 0;
        return { stoppageInfraction: rollback };
      }
    } else if (adv.ticksElapsed > 540) {
      // Advantage completed cleanly
      if (adv.deferredCardPlayerId) {
        const offender = state.players.find((p) => p.id === adv.deferredCardPlayerId);
        if (offender) {
          issueRefereeCard(
            state,
            offender,
            'YELLOW',
            adv.deferredCardReason ?? 'Reckless Challenge (Advantage)'
          );
        }
      }
      rt.advantage = null;
    }
  }

  // 2. Pick earliest infraction by (tick, tImpact)
  if (rt.queuedInfractions.length === 0) {
    return { stoppageInfraction: null };
  }

  let earliest = rt.queuedInfractions[0];
  for (let i = 1; i < rt.queuedInfractions.length; i++) {
    earliest = resolveSimultaneousInfractions(earliest, rt.queuedInfractions[i]);
  }
  rt.queuedInfractions.length = 0;

  // Advantage eligible for non-PK, non-RED fouls when fouled team retains/controls ball
  if (
    earliest.kind === 'FOUL' &&
    earliest.restartType !== RestartType.PK &&
    earliest.severity !== 'RED' &&
    !rt.advantage
  ) {
    const owner = state.ball.ownerId
      ? state.players.find((p) => p.id === state.ball.ownerId) || null
      : null;
    if (owner && owner.team === earliest.restartTeam) {
      const startXT = sampleXT(earliest.spot.x, earliest.spot.z, earliest.restartTeam);
      rt.advantage = {
        active: true,
        victimTeam: earliest.restartTeam,
        offendingTeam: earliest.offender.team,
        ticksElapsed: 0,
        startXT,
        spot: { ...earliest.spot },
        restartType: earliest.restartType,
        deferredCardPlayerId: earliest.severity === 'YELLOW' ? earliest.offender.id : null,
        deferredCardReason: earliest.severity === 'YELLOW' ? earliest.reason : null,
      };
      pushRefereeToast(
        state,
        {
          title: 'ADVANTAGE PLAYED',
          detail: `${earliest.restartTeam === TeamSide.HOME ? 'Pulse XI' : 'Athletic AI'} keep possession`,
          kind: 'ADVANTAGE',
        },
        1.8
      );
      return { stoppageInfraction: null };
    }
  }

  return { stoppageInfraction: earliest };
}

export function evaluateBodyCollisionFoul(
  state: MatchEngineState,
  candidate: CollisionFoulCandidate
): void {
  const rt = getOrCreateRefereeRuntime(state);
  const aggressor = state.players.find((p) => p.id === candidate.aggressorId);
  const victim = state.players.find((p) => p.id === candidate.victimId);
  if (!aggressor || !victim || aggressor.team === victim.team) return;

  const offendingOwnGoalX = (aggressor.team === TeamSide.HOME ? -1 : 1) * PITCH_HALF_L;
  const isPenaltyBox =
    Math.abs(victim.pos.x - offendingOwnGoalX) <= PENALTY_BOX_DEPTH &&
    Math.abs(victim.pos.z) <= PENALTY_BOX_WIDTH * 0.5;

  const severity: FoulSeverity =
    candidate.kind === 'AERIAL_UNDERCUT' || candidate.closingSpeed > 5.2
      ? 'YELLOW'
      : 'FREE_KICK';

  const reason =
    candidate.kind === 'AERIAL_UNDERCUT'
      ? 'Aerial Undercut Foul'
      : candidate.kind === 'GK_BOX_CHARGE'
        ? 'Goalkeeper Box Charge'
        : 'Off-Ball Charge From Behind';

  rt.queuedInfractions.push({
    kind: 'FOUL',
    tick: state.tickCount,
    tImpact: candidate.tImpact,
    restartType: isPenaltyBox ? RestartType.PK : RestartType.DFK,
    restartTeam: victim.team,
    spot: { x: victim.pos.x, y: 0, z: victim.pos.z },
    offender: aggressor,
    severity,
    reason,
  });
}
