import { PITCH_HALF_L, PITCH_HALF_W } from '../constants';
import { clamp, distXZ, getAttackDir } from '../physics';
import { getOrCreateRealismRuntime } from '../realismRuntime';
import { isPlayerSentOff } from '../refereeFSM';
import { InputSnapshot, MatchEngineState, PlayerRole, PlayerState, TeamSide } from '../types';
import { getTeamPressing } from './defense';
import { computePlayerArrivalTime, sampleXT } from './spatial';
import { AIBrainRuntime, getGlobalSlot } from './types';

// Pre-allocated scratch buffers for 10Hz Hungarian solver (n <= 11) to avoid hot-loop GC
const MAX_HUNGARIAN_N = 12;
const _u = new Float64Array(MAX_HUNGARIAN_N + 1);
const _v = new Float64Array(MAX_HUNGARIAN_N + 1);
const _p = new Int32Array(MAX_HUNGARIAN_N + 1);
const _way = new Int32Array(MAX_HUNGARIAN_N + 1);
const _minv = new Float64Array(MAX_HUNGARIAN_N + 1);
const _used = new Uint8Array(MAX_HUNGARIAN_N + 1);
const _costMatrixScratch: number[][] = Array.from({ length: MAX_HUNGARIAN_N }, () =>
  new Array<number>(MAX_HUNGARIAN_N).fill(40)
);
const _defendersScratch: PlayerState[] = [];
const _attackersScratch: PlayerState[] = [];

export function solveHungarian(cost: number[][], n: number): Int32Array {
  const useStatic = n <= MAX_HUNGARIAN_N;
  const u = useStatic ? _u : new Float64Array(n + 1);
  const v = useStatic ? _v : new Float64Array(n + 1);
  const p = useStatic ? _p : new Int32Array(n + 1);
  const way = useStatic ? _way : new Int32Array(n + 1);
  const minv = useStatic ? _minv : new Float64Array(n + 1);
  const used = useStatic ? _used : new Uint8Array(n + 1);

  u.fill(0, 0, n + 1);
  v.fill(0, 0, n + 1);
  p.fill(0, 0, n + 1);
  way.fill(0, 0, n + 1);

  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    minv.fill(1e9, 0, n + 1);
    used.fill(0, 0, n + 1);

    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = 1e9;
      let j1 = 0;

      for (let j = 1; j <= n; j++) {
        if (!used[j]) {
          const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
          if (cur < minv[j]) {
            minv[j] = cur;
            way[j] = j0;
          }
          if (minv[j] < delta) {
            delta = minv[j];
            j1 = j;
          }
        }
      }

      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }

      j0 = j1;
    } while (p[j0] !== 0);

    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }

  const assignment = new Int32Array(n).fill(-1);
  for (let j = 1; j <= n; j++) {
    if (p[j] > 0) assignment[p[j] - 1] = j - 1;
  }
  return assignment;
}

export function updateHungarianMarking(
  defendingTeam: TeamSide,
  state: MatchEngineState,
  rt: AIBrainRuntime
): void {
  const dir = getAttackDir(defendingTeam);
  const ownGoalX = -dir * PITCH_HALF_L;
  const pr = getTeamPressing(rt, defendingTeam);
  _defendersScratch.length = 0;
  _attackersScratch.length = 0;

  const defTeamIdx = defendingTeam === TeamSide.HOME ? 0 : 1;
  const occludedMask = rt.positioning.occludedOppMask[defTeamIdx];

  const ballDistFromOwnGoal = (state.ball.pos.x - ownGoalX) * dir;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) continue;
    if (p.team === defendingTeam) {
      if (defendingTeam === TeamSide.HOME && !state.aiAutoPlayActive && p.id === state.controlledPlayerId) {
        continue;
      }
      // TG-2: Exclude active primary presser & cover defender so open box runners are never stranded
      if (p.id === pr.primaryId || p.id === pr.coverDefenderId) continue;
      // Central striker holds counter/screen position unless ball enters defensive ~38m or has an active handoff lock
      const pSlot = getGlobalSlot(p);
      const hasActiveLock =
        pSlot >= 0 && rt.handoffTimerSec[pSlot] > 0 && rt.handoffLockSlot[pSlot] >= 0;
      if (p.role === PlayerRole.ST && !hasActiveLock && ballDistFromOwnGoal >= 38.0) continue;
      if (p.slideTimer <= 0) _defendersScratch.push(p);
    } else if (p.id !== state.ball.ownerId) {
      // Pillar 4.1: Skip opposing central pivot (#6) occluded inside primary presser's velocity cover shadow
      const oppBit = 1 << clamp(p.index, 0, 10);
      if (p.shirtNumber === 6 && (occludedMask & oppBit) !== 0) {
        continue;
      }
      _attackersScratch.push(p);
    }
  }

  const targetMap = defendingTeam === TeamSide.HOME ? rt.homeMarkingMap : rt.awayMarkingMap;
  const prevMap = defendingTeam === TeamSide.HOME ? rt.prevHomeMarking : rt.prevAwayMarking;
  prevMap.clear();
  targetMap.forEach((v, k) => prevMap.set(k, v));
  targetMap.clear();

  const n = Math.max(_defendersScratch.length, _attackersScratch.length);
  if (n === 0) return;

  const cost: number[][] =
    n <= MAX_HUNGARIAN_N
      ? _costMatrixScratch
      : Array.from({ length: n }, () => new Array<number>(n).fill(40));

  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      cost[r][c] = 40;
    }
  }

  for (let i = 0; i < _defendersScratch.length; i++) {
    const def = _defendersScratch[i];
    const anchorX = def.anchorX * PITCH_HALF_L * 0.85 * dir;
    const anchorZ = def.anchorZ * PITCH_HALF_W * 0.82 * dir;

    for (let j = 0; j < _attackersScratch.length; j++) {
      const att = _attackersScratch[j];
      const tau = computePlayerArrivalTime(def, att.pos.x, att.pos.z, state);
      const zonalDrift = Math.hypot(att.pos.x - anchorX, att.pos.z - anchorZ) * 0.24;
      const attXT = sampleXT(att.pos.x, att.pos.z, att.team);
      const distFromOwnGoal = (att.pos.x - ownGoalX) * dir;
      const rolePenalty =
        def.role === PlayerRole.ST
          ? 6.4
          : def.role === PlayerRole.WG
            ? distFromOwnGoal >= 36.0
              ? 5.6
              : 1.8
            : 0;
      const hysteresis = prevMap.get(def.id) === att.id ? -2.1 : 0;

      // Danger-zone & cutback corridor threat bonus (negative cost = higher marking priority)
      const inCutbackZone = distFromOwnGoal > 9.0 && distFromOwnGoal < 17.5 && Math.abs(att.pos.z) < 9.0;
      const threatBonus =
        (att.callForBallTimer > 0 ? -1.1 : 0) -
        attXT * 5.2 -
        (inCutbackZone ? 1.4 : 0) -
        Math.max(0, (att.pos.x * -dir) / PITCH_HALF_L) * 0.85;
      cost[i][j] = Math.max(0.05, tau * 1.35 + zonalDrift + rolePenalty + hysteresis + threatBonus);
    }
  }

  // Enforce 1.2s Hungarian-pinned man-handoff locks and evict sent-off pairs
  for (let i = 0; i < _defendersScratch.length; i++) {
    const def = _defendersScratch[i];
    const defSlot = getGlobalSlot(def);
    if (defSlot < 0) continue;
    const lockedOppSlot = rt.handoffLockSlot[defSlot];
    if (lockedOppSlot < 0 || rt.handoffTimerSec[defSlot] <= 0) continue;
    let lockedJ = -1;
    for (let j = 0; j < _attackersScratch.length; j++) {
      if (getGlobalSlot(_attackersScratch[j]) === lockedOppSlot) {
        lockedJ = j;
        break;
      }
    }
    if (
      lockedJ < 0 ||
      isPlayerSentOff(state, def.id) ||
      isPlayerSentOff(state, _attackersScratch[lockedJ].id) ||
      distXZ(def.pos, _attackersScratch[lockedJ].pos) > 20.0
    ) {
      rt.handoffLockSlot[defSlot] = -1;
      rt.handoffTimerSec[defSlot] = 0;
      continue;
    }
    for (let c = 0; c < _attackersScratch.length; c++) {
      cost[i][c] = c === lockedJ ? 0.01 : cost[i][c] + 50.0;
    }
    for (let r = 0; r < _defendersScratch.length; r++) {
      if (r !== i) cost[r][lockedJ] += 50.0;
    }
  }

  const sol = solveHungarian(cost, n);
  for (let i = 0; i < _defendersScratch.length; i++) {
    const j = sol[i];
    if (j >= 0 && j < _attackersScratch.length) {
      const def = _defendersScratch[i];
      const att = _attackersScratch[j];
      const defSlot = getGlobalSlot(def);
      const attSlot = getGlobalSlot(att);
      const hasHandoffLock =
        defSlot >= 0 &&
        rt.handoffTimerSec[defSlot] > 0 &&
        rt.handoffLockSlot[defSlot] === attSlot;
      const pairDist = distXZ(def.pos, att.pos);
      if (hasHandoffLock) {
        if (pairDist <= 20.0) targetMap.set(def.id, att.id);
        continue;
      }

      const distFromOwnGoal = (att.pos.x - ownGoalX) * dir;
      if (distFromOwnGoal < PITCH_HALF_L) {
        // Inside our defensive half: hold tight tracking up to 17.5m (STs only deep inside 36m)
        if (
          pairDist < 17.5 &&
          (def.role !== PlayerRole.ST || distFromOwnGoal < 36.0)
        ) {
          targetMap.set(def.id, att.id);
        }
      } else {
        // In opponent's half: only nearby ball-side CMs/FBs lock onto opponents within 11.5m & near ball
        if (
          pairDist < 11.5 &&
          distXZ(att.pos, state.ball.pos) < 20.0 &&
          (def.role === PlayerRole.CM || def.role === PlayerRole.FB)
        ) {
          targetMap.set(def.id, att.id);
        }
      }
    }
  }
}

export function selectPredictivePlayerSwitch(
  state: MatchEngineState,
  input: InputSnapshot,
  rt: AIBrainRuntime
): void {
  const { players, ball } = state;
  const current = players.find((p) => p.id === state.controlledPlayerId);
  const owner = ball.ownerId ? players.find((p) => p.id === ball.ownerId) || null : null;
  const homeHasBall = owner !== null && owner.team === TeamSide.HOME;

  const hasDir = Math.hypot(input.moveX, input.moveZ) > 0.15;
  const dirLen = Math.hypot(input.moveX, input.moveZ) || 1;
  const inX = hasDir ? input.moveX / dirLen : 0;
  const inZ = hasDir ? input.moveZ / dirLen : 0;

  let best: PlayerState | null = null;
  let bestScore = -Infinity;
  const refPt =
    rt.homeIntercept.active && ball.ownerId === null
      ? rt.homeIntercept.interceptPt
      : ball.aerialLandingPos || ball.pos;

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (
      p.team !== TeamSide.HOME ||
      p.role === PlayerRole.GK ||
      p.id === state.controlledPlayerId ||
      isPlayerSentOff(state, p.id)
    ) {
      continue;
    }

    if (homeHasBall) {
      const d = distXZ(p.pos, current ? current.pos : refPt);
      let score = p.pos.x * 0.45 - d * 0.25 + (p.role === PlayerRole.ST || p.role === PlayerRole.WG ? 6 : 0);
      if (hasDir && current) {
        const vx = p.pos.x - current.pos.x;
        const vz = p.pos.z - current.pos.z;
        const vl = Math.hypot(vx, vz) || 1;
        score += ((vx / vl) * inX + (vz / vl) * inZ) * 14.0;
      }
      if (score > bestScore) {
        bestScore = score;
        best = p;
      }
    } else {
      // Upgraded Defensive Switch: prioritizes ball-interception ETA + goal-side threat + directional stick cone
      const tau = computePlayerArrivalTime(p, refPt.x, refPt.z, state);
      const isGoalSide = p.pos.x < refPt.x + 1.4 ? 5.6 : -3.8;
      const interceptBonus = rt.homeIntercept.primaryId === p.id ? 4.2 : 0;
      let coneBonus = 0;
      if (hasDir) {
        const vx = p.pos.x - refPt.x;
        const vz = p.pos.z - refPt.z;
        const vl = Math.hypot(vx, vz) || 1;
        coneBonus = clamp((vx / vl) * inX + (vz / vl) * inZ, -1, 1) * 11.2;
      }
      const score = -tau * 4.4 + isGoalSide + interceptBonus + coneBonus;
      if (score > bestScore) {
        bestScore = score;
        best = p;
      }
    }
  }

  if (best) {
    state.controlledPlayerId = best.id;
    rt.playerLockedId = homeHasBall ? best.id : null;
    getOrCreateRealismRuntime(state).autoSwitchCooldownSec = 0.95;
  }
}
