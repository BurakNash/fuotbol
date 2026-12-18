import { computeDirectionalPropulsionEnvelope } from '../../biomechanics';
import {
  CAPSULES_PER_PLAYER,
  CapsulePartType,
  getOrCreateCollisionRuntime,
  TOTAL_ATHLETE_CAPSULES,
} from '../../collisionTypes';
import {
  BALL_RADIUS,
  GOAL_HALF_W,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PLAYER_WIDTH_SCALE,
} from '../../constants';
import { getAttackDir } from '../../physics';
import { isPlayerSentOff } from '../../refereeFSM';
import { computeExplosiveDribbleSkill01 } from '../../skills';
import { measureForwardDribbleSpaceZeroGC } from '../../touchPhysics';
import {
  MatchEngineState,
  PlayerRole,
  PlayerState,
  RestartType,
  TacticalIntent,
  TeamSide,
  TurfSurfacePreset,
} from '../../types';
import {
  calibrateTrapSafePassPowerZeroGC,
  evaluate110CapsulePassCorridorZeroGC,
  isNearStrideTouchWindowZeroGC,
} from '../actingBrain';
import { sampleOpportunity532ZeroGC } from '../opportunitySensing';
import { SACCHI_MAX_BLOCK_DEPTH_M } from '../positioning';
import {
  computeExpectedGoals,
  computeNormalizedPacking,
  isPlayerOffside,
  sampleXT,
} from '../spatial';
import { AIBrainRuntime, BuildUpStyle, getPlayerByGlobalSlot } from '../types';
import {
  computeLayer1PressBreakSkillHooksZeroGC,
  computeLayer1SpatialSkillHooksZeroGC,
} from './designerActions';
import {
  clampCog,
  clampToPlayableBoundsXZZeroGC,
  computeCorridor5IndexPP11,
  getCanonicalSlot22,
  isAllowedInsideOpponentBoxOpenPlayZeroGC,
  wrapAnglePiFast,
} from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  COGNITIVE_CORRIDOR_HALF_SPACE_Z,
  COGNITIVE_CORRIDOR_WING_Z,
  CognitiveCarrierDirective,
  FinishingStrikeKind,
  L1_MAX_ACTION_CANDIDATES,
  L1_MAX_PASS_RANGE_M,
  L1_SWARM_PRESS_RADIUS_M,
  L3_KNOCK_ON_MIN_RUNWAY_M,
  L4_FINAL_THIRD_FINISHING_ZONE_M,
  OnBallActionKind,
  PassDeliveryArchetype,
  ReceiverHipReadiness,
} from './designerTypes';
import {
  applyMetronomeSwarmComposureZeroGC,
  computePressEscapeLaCroquetaVectorZeroGC,
  evaluateReceiverSafeBackFootZeroGC,
} from './layer1HipReadinessAndComposure';
import {
  evaluateRayCoverShadowOcclusionZeroGC,
  isWorldPointInsidePassPolygonZeroGC,
  predictAthlete4DPositionZeroGC,
} from './layer1LanePolygonsAndScan';
import {
  sampleCognitivePpcfAtWorldXZ,
  sampleCognitiveRsvAtWorldXZ,
} from './layer1PitchControlGrid';

// MODULE: src/game/ai/cognitive/layer1PressBreakEvaluator.ts
const _oppX = new Float32Array(11);
const _cKind = new Uint8Array(16);
const _cSlot = new Int8Array(16);
const _cTgt = new Float32Array(32);
const _cUtil = new Float32Array(16);
const _cOrd = new Int32Array(16);
const _croq = new Float32Array(2);
const _lead4D = new Float32Array(2);
const _safeXZ = new Float32Array(2);
const _oppSmp = { ppcf: 0.5, epv: 0, obso: 0, deltaEpv: 0 };
const CARRY_RAYS: readonly number[] = [0, 0.24, -0.24, 0.48, -0.48, 0.76, -0.76, 1.08, -1.08];

export function countOpponentLinesBypassedZeroGC(fromX: number, toX: number, team: TeamSide, players: readonly PlayerState[]): number {
  const dir = getAttackDir(team), sA = fromX * dir, eA = toX * dir;
  if (eA <= sA + 2.0) return 0;
  let n = 0;
  for (let i = 0; i < players.length; i++) {
    const o = players[i];
    if (o.team !== team && o.role !== PlayerRole.GK && Math.abs(o.pos.z) <= PITCH_HALF_W + 1.8 && n < 11) _oppX[n++] = o.pos.x * dir;
  }
  if (n === 0) return 0;
  for (let i = 1; i < n; i++) {
    const k = _oppX[i]; let j = i - 1;
    while (j >= 0 && _oppX[j] > k) { _oppX[j + 1] = _oppX[j]; j--; }
    _oppX[j + 1] = k;
  }
  const gapM = Math.min(6.2, SACCHI_MAX_BLOCK_DEPTH_M * 0.232);
  let lines = 0, sum = _oppX[0], cnt = 1;
  for (let i = 1; i <= n; i++) {
    if (i === n || _oppX[i] - _oppX[i - 1] >= gapM) {
      const m = sum / cnt;
      if (m > sA + 0.7 && m < eA - 0.35) lines++;
      if (i < n) { sum = _oppX[i]; cnt = 1; }
    } else { sum += _oppX[i]; cnt++; }
  }
  return lines > 3 ? 3 : lines;
}

export function computeLocalNumericalSuperiorityZeroGC(cx: number, cz: number, team: TeamSide, state: MatchEngineState, radiusM = 15.8): number {
  const rSq = radiusM * radiusM;
  let f = 0, o = 0;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) continue;
    const dSq = (p.pos.x - cx) * (p.pos.x - cx) + (p.pos.z - cz) * (p.pos.z - cz);
    if (dSq > rSq) continue;
    const w = 1.0 - Math.sqrt(dSq) / (radiusM + 2.2);
    if (p.team === team) f += w; else o += w;
  }
  return clampCog(f - o, -4, 4);
}

export function computeRestDefenseTurnoverExposureZeroGC(
  carrier: PlayerState, tx: number, tz: number, state: MatchEngineState, pipe: Readonly<AttackingCognitivePipelineSoA>
): number {
  const team = carrier.team, oppS = team === TeamSide.HOME ? TeamSide.AWAY : TeamSide.HOME;
  const dir = getAttackDir(team), bA = carrier.pos.x * dir;
  let rest = 0, cherry = 0;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) continue;
    const pA = p.pos.x * dir;
    if (p.team === team) { if (p.id !== carrier.id && pA < bA - 2.8) rest++; }
    else if (pA < bA + 4.5) cherry++;
  }
  return clampCog(
    Math.max(0, cherry + 1 - rest) * 0.16 + (Math.abs(tz) <= COGNITIVE_CORRIDOR_HALF_SPACE_Z * 1.45 ? 0.24 : 0.08) +
    clampCog((-tx * dir + 18.0) / PITCH_HALF_L, 0, 0.42) + sampleCognitivePpcfAtWorldXZ(tx, tz, oppS, pipe) * sampleXT(tx, tz, oppS) * 1.45,
    0.04, 0.98
  );
}

function checkCarryCapsuleMarginM(state: MatchEngineState, carrier: PlayerState, dirX: number, dirZ: number): number {
  const caps = getOrCreateCollisionRuntime(state).capsules;
  const maxC = Math.min(TOTAL_ATHLETE_CAPSULES, state.players.length * CAPSULES_PER_PLAYER);
  let minM = 4.0;
  for (let ci = 0; ci < maxC; ci++) {
    if (!caps.active[ci]) continue;
    const opp = state.players[caps.playerIndex[ci]];
    if (!opp || opp.team === carrier.team || isPlayerSentOff(state, opp.id)) continue;
    if (caps.partType[ci] === CapsulePartType.ARM_GLOVE && opp.role !== PlayerRole.GK) continue;
    const cx = 0.5 * (caps.ax[ci] + caps.bx[ci]) - carrier.pos.x, cz = 0.5 * (caps.az[ci] + caps.bz[ci]) - carrier.pos.z;
    const fwd = cx * dirX + cz * dirZ;
    if (fwd <= 0.1 || fwd > 4.2) continue;
    const lat = Math.abs(-cx * dirZ + cz * dirX) - (caps.radius[ci] + BALL_RADIUS);
    if (lat < minM) minM = lat;
  }
  return minM;
}

export function evaluateLayer1OnBallActionsZeroGC(
  state: MatchEngineState, brainRt: AIBrainRuntime, pipe: AttackingCognitivePipelineSoA, carrier: PlayerState
): void {
  const l1p = pipe.layer1PressBreak, team = carrier.team, tIdx: 0 | 1 = team === TeamSide.HOME ? 0 : 1;
  const dir = getAttackDir(team), goalX = dir * PITCH_HALF_L;
  let offLine = team === TeamSide.HOME ? brainRt.awayOffsideLineX : brainRt.homeOffsideLineX;
  if (Math.abs(offLine) < 1e-3) {
    let lastX = -dir * PITCH_HALF_L;
    let secondLastX = -dir * PITCH_HALF_L;
    for (let oi = 0; oi < state.players.length; oi++) {
      const oppP = state.players[oi];
      if (oppP.team === team || isPlayerSentOff(state, oppP.id)) continue;
      const proj = oppP.pos.x * dir;
      if (proj > lastX * dir) {
        secondLastX = lastX;
        lastX = oppP.pos.x;
      } else if (proj > secondLastX * dir) {
        secondLastX = oppP.pos.x;
      }
    }
    offLine = Math.abs(secondLastX) > 1e-3 ? secondLastX : offLine;
  }
  const cSlot = getCanonicalSlot22(carrier), tac = team === TeamSide.HOME ? brainRt.homeTactics : brainRt.awayTactics;
  const oppBuf = brainRt.opportunity, tivPrior = oppBuf.carTivPrior[tIdx] || 1.0, epvPrior = oppBuf.carEpvPrior[tIdx] || 1.0;

  let mk3 = 0, peakClose = 0, nearD = 99, secD = 99;
  for (let i = 0; i < state.players.length; i++) {
    const o = state.players[i];
    if (o.team === team || isPlayerSentOff(state, o.id)) continue;
    const dx = carrier.pos.x - o.pos.x, dz = carrier.pos.z - o.pos.z, d = Math.hypot(dx, dz);
    if (d <= L1_SWARM_PRESS_RADIUS_M) mk3++;
    if (d < 10.5 && d > 0.05) {
      const cl = ((o.vel.x - carrier.vel.x) * dx + (o.vel.z - carrier.vel.z) * dz) / d;
      if (cl > peakClose) peakClose = cl;
    }
    if (d < nearD) { secD = nearD; nearD = d; } else if (d < secD) secD = d;
  }

  l1p.markersWithin3mCount2[tIdx] = mk3;
  l1p.pressingClosingSpeedMps2[tIdx] = peakClose;
  l1p.localNumericalSuperiority2[tIdx] = computeLocalNumericalSuperiorityZeroGC(carrier.pos.x, carrier.pos.z, team, state);
  l1p.restDefenseExposure01_2[tIdx] = computeRestDefenseTurnoverExposureZeroGC(carrier, carrier.pos.x, carrier.pos.z, state, pipe);

  const pHk = computeLayer1PressBreakSkillHooksZeroGC(carrier, mk3);
  const sHk = computeLayer1SpatialSkillHooksZeroGC(carrier);
  const rsv0 = sampleCognitiveRsvAtWorldXZ(carrier.pos.x, carrier.pos.z, team, pipe);
  const strB = isNearStrideTouchWindowZeroGC(carrier) ? 0.036 : -0.014;
  let cnt = 0;

  const push = (kind: OnBallActionKind, slot: number, tx: number, tz: number, gain: number, risk: number, lines: number): void => {
    if (cnt >= L1_MAX_ACTION_CANDIDATES) return;
    _cKind[cnt] = kind; _cSlot[cnt] = slot; _cTgt[cnt * 2] = tx; _cTgt[cnt * 2 + 1] = tz;
    _cUtil[cnt] = applyMetronomeSwarmComposureZeroGC(state, pipe, carrier, gain - risk * 0.64, kind, lines);
    cnt++;
  };

  const dGoal = Math.hypot(goalX - carrier.pos.x, carrier.pos.z);
  const openGoalRunwayL1 =
    dGoal >= 18.8
      ? measureForwardDribbleSpaceZeroGC(
          carrier,
          (goalX - carrier.pos.x) / Math.max(1, dGoal),
          -carrier.pos.z / Math.max(1, dGoal),
          state.players,
          state,
          14.0
        )
      : 0;
  const openFarSpaceNoShoot = dGoal >= 18.8 && openGoalRunwayL1 >= 4.2 && nearD > 2.3;
  if (dGoal <= L4_FINAL_THIRD_FINISHING_ZONE_M + 3.5 && carrier.role !== PlayerRole.GK && !openFarSpaceNoShoot) {
    const xg = computeExpectedGoals(carrier, state);
    if (xg >= 0.028) {
      const az = clampCog((carrier.pos.z >= 0 ? -1 : 1) * (GOAL_HALF_W - 0.95), -GOAL_HALF_W + 0.65, GOAL_HALF_W - 0.65);
      const corr = evaluate110CapsulePassCorridorZeroGC(state, carrier, goalX, az, clampCog(21.5 + dGoal * 0.35, 20, 32.5), false);
      push(OnBallActionKind.GOAL_SHOT, cSlot, goalX, az, xg * corr.clearProbability * 2.42 + (dGoal < 21.5 ? 0.34 : 0) + strB, (1 - corr.clearProbability) * l1p.restDefenseExposure01_2[tIdx] * 0.45, 0);
    }
  }

  let bestCS = -999, cdX = dir, cdZ = 0, ceX = carrier.pos.x + dir * 5.5, ceZ = carrier.pos.z;
  const gYaw = Math.atan2(-carrier.pos.z * 0.35, goalX - carrier.pos.x);
  for (let a = 0; a < CARRY_RAYS.length; a++) {
    const ang = wrapAnglePiFast(gYaw + CARRY_RAYS[a]), rx = Math.cos(ang), rz = Math.sin(ang);
    const sp = measureForwardDribbleSpaceZeroGC(carrier, rx, rz, state.players, state, 21);
    if (sp < 2.5 || checkCarryCapsuleMarginM(state, carrier, rx, rz) < -0.05) continue;
    const rawCheckX = carrier.pos.x + rx * Math.min(4.8, sp);
    const rawCheckZ = carrier.pos.z + rz * Math.min(4.8, sp);
    if (Math.abs(rawCheckX) > PITCH_HALF_L - 2.3 || Math.abs(rawCheckZ) > PITCH_HALF_W - 2.3) continue;
    const st = Math.min(sp * 0.72, 8.4);
    clampToPlayableBoundsXZZeroGC(carrier.pos.x + rx * st, carrier.pos.z + rz * st, _safeXZ, 0);
    const ex = _safeXZ[0], ez = _safeXZ[1];
    const oppC = sampleOpportunity532ZeroGC(ex, ez, team, oppBuf, _oppSmp);
    const sc = (sampleCognitiveRsvAtWorldXZ(ex, ez, team, pipe) - rsv0) * 1.45 + oppC.deltaEpv * 0.32 * epvPrior + (sp / 21) * 0.16 + computeDirectionalPropulsionEnvelope(ang - carrier.pelvisYaw) * 0.045;
    if (sc > bestCS) { bestCS = sc; cdX = rx; cdZ = rz; ceX = ex; ceZ = ez; }
  }
  if (mk3 >= 2 && pHk.pressEscapeMoveUnlocked && computePressEscapeLaCroquetaVectorZeroGC(state, carrier, _croq, 0)) {
    cdX = _croq[0]; cdZ = _croq[1];
    clampToPlayableBoundsXZZeroGC(carrier.pos.x + cdX * 4.6, carrier.pos.z + cdZ * 4.6, _safeXZ, 0);
    ceX = _safeXZ[0]; ceZ = _safeXZ[1]; bestCS = Math.max(bestCS, 0.145);
  }
  l1p.progressiveCarryVecXZ4[tIdx * 2] = cdX; l1p.progressiveCarryVecXZ4[tIdx * 2 + 1] = cdZ;
  if (bestCS > -100 && carrier.role !== PlayerRole.GK) {
    const cLines = countOpponentLinesBypassedZeroGC(carrier.pos.x, ceX, team, state.players);
    push(OnBallActionKind.PROGRESSIVE_CARRY, cSlot, ceX, ceZ, (Math.max(0.032, bestCS) + cLines * 0.048) * clampCog((dGoal - 19.5) / 6.5, 0.14, 1), clampCog(1 - nearD / 5.4, 0.05, 0.72) * computeRestDefenseTurnoverExposureZeroGC(carrier, ceX, ceZ, state, pipe), cLines);
  }

  if ((Math.abs(carrier.pos.z) >= COGNITIVE_CORRIDOR_HALF_SPACE_Z * 1.35 || carrier.pos.x * dir > 10) && nearD <= 4.8 && secD >= 8.6 && carrier.role !== PlayerRole.GK && carrier.role !== PlayerRole.CB) {
    const dr = computeExplosiveDribbleSkill01(carrier);
    clampToPlayableBoundsXZZeroGC(carrier.pos.x + dir * 7.2, carrier.pos.z * 0.78, _safeXZ, 0);
    const ix = _safeXZ[0], iz = _safeXZ[1];
    push(OnBallActionKind.ISOLATION_DRIBBLE, cSlot, ix, iz, sampleCognitiveRsvAtWorldXZ(ix, iz, team, pipe) * 1.38 + dr * 0.19 + 0.06, (1 - dr * 0.74) * computeRestDefenseTurnoverExposureZeroGC(carrier, ix, iz, state, pipe) * 0.54, 1);
  }

  for (let i = 0; i < state.players.length; i++) {
    const mate = state.players[i];
    if (mate.team !== team || mate.id === carrier.id || isPlayerSentOff(state, mate.id) || isPlayerOffside(mate, offLine, brainRt)) continue;
    const ms = getCanonicalSlot22(mate);
    const rd = evaluateReceiverSafeBackFootZeroGC(state, brainRt, pipe, carrier, mate, pHk);
    const sx = l1p.safeBackFootTargetXZ44[ms * 2], sz = l1p.safeBackFootTargetXZ44[ms * 2 + 1];
    const dS = Math.hypot(sx - carrier.pos.x, sz - carrier.pos.z);
    if (dS < 3.4 || dS > L1_MAX_PASS_RANGE_M) continue;
    const inOppBox = (goalX - sx) * dir < PENALTY_BOX_DEPTH && Math.abs(sz) < PENALTY_BOX_WIDTH * 0.5;
    const boxPen = inOppBox && state.activeRestart?.type !== RestartType.CORNER && !isAllowedInsideOpponentBoxOpenPlayZeroGC(mate, state) && dGoal > 24.0 ? 0.08 : 0;
    const ln = countOpponentLinesBypassedZeroGC(carrier.pos.x, sx, team, state.players);
    l1p.linesBypassedCount22[ms] = ln;

    const fwdSwitch = (sx - carrier.pos.x) * dir;
    const latSwitch = Math.abs(sz - carrier.pos.z);
    const isFlankCross =
      carrier.pos.x * dir > PITCH_HALF_L - 44.0 &&
      Math.abs(carrier.pos.z) > 13.5 &&
      inOppBox &&
      Math.abs(sz) < 19.5 &&
      dS >= 9.0;
    const sw =
      dS >= 21.0 &&
      latSwitch >= 17.0 &&
      fwdSwitch >= -2.0 &&
      computeCorridor5IndexPP11(sz) !== computeCorridor5IndexPP11(carrier.pos.z) &&
      (l1p.markersWithin3mCount2[tIdx] >= 1 ||
        l1p.localNumericalSuperiority2[tIdx] <= 0.5 ||
        latSwitch >= 24.0);
    const swLob =
      isFlankCross ||
      (sw && dS >= 22.0 && (latSwitch >= 18.0 || l1p.markersWithin3mCount2[tIdx] >= 1)) ||
      (dS >= 17.0 && fwdSwitch >= 6.5 && l1p.markersWithin3mCount2[tIdx] >= 1 && rd === ReceiverHipReadiness.FULL_STRIDE);
    const reqV = calibrateTrapSafePassPowerZeroGC(dS, swLob ? clampCog(15.2 + dS * 0.36, 14.5, 26.8) : clampCog(13.2 + dS * 0.44, 12.5, 25.2), swLob);
    const corr = evaluate110CapsulePassCorridorZeroGC(state, carrier, sx, sz, reqV, swLob);
    const occ = swLob ? 0.08 : evaluateRayCoverShadowOcclusionZeroGC(pipe, state, team, carrier.pos.x, carrier.pos.z, sx, sz);
    const inP = swLob || isWorldPointInsidePassPolygonZeroGC(pipe, team, carrier.pos.x, carrier.pos.z, sx, sz);
    const aw = clampCog(brainRt.creativity.teammateAwareness[cSlot * 22 + ms], 0.45, 1.0);
    const pC = clampCog(corr.clearProbability * (1 - occ * 0.72) * (inP ? 1 : 0.76) * (0.32 + 0.68 * sampleCognitivePpcfAtWorldXZ(sx, sz, team, pipe)) * (0.86 + 0.14 * aw), 0.04, 0.98);
    const rsvS = sampleCognitiveRsvAtWorldXZ(sx, sz, team, pipe);
    const oppC = sampleOpportunity532ZeroGC(sx, sz, team, oppBuf, _oppSmp);
    const hipB = rd === ReceiverHipReadiness.FULL_STRIDE ? 0.068 : rd === ReceiverHipReadiness.OPEN_HALF_TURN ? 0.05 : rd === ReceiverHipReadiness.HOSPITAL_RISK ? -0.18 * l1p.hospitalPassRisk01_22[ms] - 0.07 : 0;
    const ppcfS = sampleCognitivePpcfAtWorldXZ(sx, sz, team, pipe);
    const localRecSup14 = computeLocalNumericalSuperiorityZeroGC(sx, sz, team, state, 14);
    const wideOpenOppositeSwitch =
      sw &&
      latSwitch >= 18.0 &&
      (ppcfS >= 0.56 || localRecSup14 >= 0.65) &&
      (l1p.markersWithin3mCount2[tIdx] >= 1 || l1p.localNumericalSuperiority2[tIdx] <= 0);
    const crossFieldOppositeFlank = wideOpenOppositeSwitch && latSwitch >= 25.0 && carrier.pos.z * sz < -45.0;
    const bMod =
      crossFieldOppositeFlank
        ? 0.46
        : wideOpenOppositeSwitch
          ? 0.28
          : tac.buildUp === BuildUpStyle.COUNTER && ln >= 1
            ? 0.065
            : sw && l1p.markersWithin3mCount2[tIdx] >= 1
              ? 0.16
              : isFlankCross
                ? 0.24
                : tac.buildUp === BuildUpStyle.SHORT_PASSING && sw
                  ? -0.02
                  : 0;
    const switchReleaseBonus = crossFieldOppositeFlank && corr.clearProbability >= 0.22 ? 0.095 : 0;
    const gain = pC * (rsvS * 1.42 + Math.max(0, rsvS - rsv0) * 0.85 + oppC.deltaEpv * 0.25 * epvPrior + (oppBuf.tivScore22[ms] || 0) * 0.14 * tivPrior + ln * 0.056 + computeNormalizedPacking(carrier.pos.x, sx, team, state.players) * 1.28 + clampCog(computeLocalNumericalSuperiorityZeroGC(sx, sz, team, state, 14) * 0.026, -0.04, 0.065) + bMod) + switchReleaseBonus + hipB + strB - boxPen;
    push(sw || isFlankCross ? OnBallActionKind.TEMPO_SWITCH : OnBallActionKind.VERTICAL_PASS, ms, sx, sz, gain, (1 - pC) * computeRestDefenseTurnoverExposureZeroGC(carrier, sx, sz, state, pipe) + l1p.hospitalPassRisk01_22[ms] * 0.14, ln);

    const mateFwdRun = mate.vel.x * dir > 0.95 || mate.isSprinting || mate.tacticalIntent === TacticalIntent.RUN_THROUGH;
    if (
      mate.role !== PlayerRole.GK &&
      mate.role !== PlayerRole.CB &&
      (mateFwdRun || rd === ReceiverHipReadiness.FULL_STRIDE || rd === ReceiverHipReadiness.OPEN_HALF_TURN || sHk.chronos4DActive) &&
      cnt < L1_MAX_ACTION_CANDIDATES
    ) {
      predictAthlete4DPositionZeroGC(mate, clampCog(sHk.lookaheadHorizonSec * 0.92, 0.48, 1.45), _lead4D, 0);
      const rawLX = Math.min(_lead4D[0] * dir + 5.0, Math.max(mate.pos.x * dir, offLine * dir - 0.35) + 5.4) * dir;
      clampToPlayableBoundsXZZeroGC(rawLX, _lead4D[1] * 0.94, _safeXZ, 0);
      const lx = _safeXZ[0], lz = _safeXZ[1], dL = Math.hypot(lx - carrier.pos.x, lz - carrier.pos.z);
      if (dL >= 5.5 && dL <= 62.0 && (lx - mate.pos.x) * dir > 1.2) {
        const gndThrough = evaluate110CapsulePassCorridorZeroGC(state, carrier, lx, lz, calibrateTrapSafePassPowerZeroGC(dL, 13.2 + dL * 0.43, false), false);
        const useLoftThrough = gndThrough.clearProbability < 0.48 && dL >= 14.0;
        const cL = useLoftThrough
          ? evaluate110CapsulePassCorridorZeroGC(state, carrier, lx, lz, calibrateTrapSafePassPowerZeroGC(dL, 14.6 + dL * 0.36, true), true)
          : gndThrough;
        const pL = clampCog(cL.clearProbability * sampleCognitivePpcfAtWorldXZ(lx, lz, team, pipe) * 1.15, 0.04, 0.97);
        const lLn = countOpponentLinesBypassedZeroGC(carrier.pos.x, lx, team, state.players);
        push(OnBallActionKind.THROUGH_BALL, ms, lx, lz, pL * (sampleCognitiveRsvAtWorldXZ(lx, lz, team, pipe) * 1.98 + lLn * 0.095 + 0.14 + (sHk.chronos4DActive ? 0.075 : 0.045)) + strB, (1 - pL) * computeRestDefenseTurnoverExposureZeroGC(carrier, lx, lz, state, pipe), lLn);
      }
    }
  }

  push(OnBallActionKind.HOLD_SHIELD, cSlot, carrier.pos.x - dir * 0.42 * PLAYER_WIDTH_SCALE, carrier.pos.z, 0.042 + pHk.shieldPushOffLeverage * 0.036 - (mk3 >= 3 && l1p.metronomeComposureActive2[tIdx] === 0 ? 0.052 : 0), l1p.restDefenseExposure01_2[tIdx] * 0.12, 0);

  for (let i = 0; i < cnt; i++) _cOrd[i] = i;
  for (let i = 1; i < cnt; i++) {
    const k = _cOrd[i], kv = _cUtil[k]; let j = i - 1;
    while (j >= 0 && _cUtil[_cOrd[j]] < kv) { _cOrd[j + 1] = _cOrd[j]; j--; }
    _cOrd[j + 1] = k;
  }

  l1p.candidateCount2[tIdx] = cnt;
  const b32 = tIdx * L1_MAX_ACTION_CANDIDATES, b64 = b32 * 2;
  for (let k = 0; k < cnt; k++) {
    const s = _cOrd[k];
    l1p.candActionKind32[b32 + k] = _cKind[s]; l1p.candReceiverSlot32[b32 + k] = _cSlot[s];
    l1p.candTargetXZ64[b64 + k * 2] = _cTgt[s * 2]; l1p.candTargetXZ64[b64 + k * 2 + 1] = _cTgt[s * 2 + 1];
    l1p.candNetUtility32[b32 + k] = _cUtil[s];
  }
  const w = _cOrd[0];
  l1p.selectedActionKind2[tIdx] = _cKind[w]; l1p.selectedReceiverSlot2[tIdx] = _cSlot[w]; l1p.selectedUtilityScore2[tIdx] = _cUtil[w];
}

export function buildLayer1CarrierDirectiveZeroGC(
  state: MatchEngineState, pipe: Readonly<AttackingCognitivePipelineSoA>, carrier: PlayerState, out: CognitiveCarrierDirective
): CognitiveCarrierDirective {
  const tIdx: 0 | 1 = carrier.team === TeamSide.HOME ? 0 : 1, l1p = pipe.layer1PressBreak;
  if (l1p.candidateCount2[tIdx] === 0) { out.handled = false; return out; }
  const b64 = tIdx * L1_MAX_ACTION_CANDIDATES * 2;
  const kind = l1p.selectedActionKind2[tIdx] as OnBallActionKind;
  const rec = getPlayerByGlobalSlot(state.players, l1p.selectedReceiverSlot2[tIdx]);
  const tx = l1p.candTargetXZ64[b64], tz = l1p.candTargetXZ64[b64 + 1];
  const dist = Math.hypot(tx - carrier.pos.x, tz - carrier.pos.z);

  out.handled = true; out.actionKind = kind;
  out.targetReceiverId = rec && rec.id !== carrier.id ? rec.id : null;
  out.aimWorldX = tx; out.aimWorldY = kind === OnBallActionKind.GOAL_SHOT ? 1.18 : BALL_RADIUS; out.aimWorldZ = tz;
  out.launchVelOverride = null; out.spinOmegaOverride = null; out.disguisedPelvisYaw = undefined;
  out.dribbleDirX = l1p.progressiveCarryVecXZ4[tIdx * 2]; out.dribbleDirZ = l1p.progressiveCarryVecXZ4[tIdx * 2 + 1];

  const cDir = getAttackDir(carrier.team);
  const fwdProg = (tx - carrier.pos.x) * cDir;
  const latDist = Math.abs(tz - carrier.pos.z);
  const isFlankCrossDir =
    carrier.pos.x * cDir > PITCH_HALF_L - 44.0 &&
    Math.abs(carrier.pos.z) > 13.5 &&
    Math.abs(tz) < 19.5 &&
    dist >= 9.0;

  if (kind === OnBallActionKind.TEMPO_SWITCH) {
    out.deliveryArchetype =
      isFlankCrossDir || (dist >= 20.5 && (latDist >= 16.0 || fwdProg >= 9.0))
        ? PassDeliveryArchetype.BACKSPIN_LOFT
        : dist > 18.0
          ? PassDeliveryArchetype.TOPSPIN_SKIP
          : PassDeliveryArchetype.ZIPPED_GROUND;
    out.finishingStrikeKind = FinishingStrikeKind.NONE;
    out.power01 = clampCog((dist - 10) / 50, 0.38, 0.95); out.wantSprint = false; out.wantKnockOn = false;
  } else if (kind === OnBallActionKind.THROUGH_BALL) {
    const gndCorr = evaluate110CapsulePassCorridorZeroGC(
      state,
      carrier,
      tx,
      tz,
      calibrateTrapSafePassPowerZeroGC(dist, 13.2 + dist * 0.43, false),
      false
    );
    const loftThrough =
      (dist >= 20.5 && latDist >= 16.0) ||
      (gndCorr.clearProbability < 0.50 && dist >= 13.5) ||
      (dist >= 24.0 && ((carrier.index + state.tickCount) % 2 === 0));
    out.deliveryArchetype = loftThrough
      ? PassDeliveryArchetype.BACKSPIN_LOFT
      : state.surface === TurfSurfacePreset.WET_GRASS || dist > 22
        ? PassDeliveryArchetype.TOPSPIN_SKIP
        : PassDeliveryArchetype.ZIPPED_GROUND;
    out.finishingStrikeKind = FinishingStrikeKind.NONE;
    out.power01 = clampCog((dist - 6) / 48, 0.30, 0.94); out.wantSprint = true; out.wantKnockOn = false;
  } else if (kind === OnBallActionKind.GOAL_SHOT) {
    out.deliveryArchetype = PassDeliveryArchetype.ZIPPED_GROUND;
    out.finishingStrikeKind = dist > 25 ? FinishingStrikeKind.FAR_FINESSE : FinishingStrikeKind.LOW_NEAR_DRIVE;
    out.power01 = clampCog(0.48 + dist * 0.015, 0.48, 0.94); out.wantSprint = false; out.wantKnockOn = false;
  } else if (kind === OnBallActionKind.PROGRESSIVE_CARRY || kind === OnBallActionKind.ISOLATION_DRIBBLE) {
    out.deliveryArchetype = PassDeliveryArchetype.ZIPPED_GROUND; out.finishingStrikeKind = FinishingStrikeKind.NONE;
    const sp = measureForwardDribbleSpaceZeroGC(carrier, out.dribbleDirX, out.dribbleDirZ, state.players, state, 20);
    out.wantSprint = sp >= 4.4 || kind === OnBallActionKind.ISOLATION_DRIBBLE;
    out.wantKnockOn = sp >= L3_KNOCK_ON_MIN_RUNWAY_M + 1.2 && l1p.markersWithin3mCount2[tIdx] === 0;
  } else {
    const gndCheck =
      dist >= 10.5
        ? evaluate110CapsulePassCorridorZeroGC(
            state,
            carrier,
            tx,
            tz,
            calibrateTrapSafePassPowerZeroGC(dist, 13.0 + dist * 0.42, false),
            false
          ).clearProbability
        : 1.0;
    if (isFlankCrossDir || (dist >= 20.5 && latDist >= 16.0) || (dist >= 10.5 && gndCheck < 0.46 && fwdProg >= 2.0)) {
      out.deliveryArchetype = PassDeliveryArchetype.BACKSPIN_LOFT;
    } else if (rec && (rec.vel.x * cDir > 1.05 || rec.tacticalIntent === TacticalIntent.RUN_THROUGH) && fwdProg >= 2.4 && dist >= 10.0) {
      out.actionKind = OnBallActionKind.THROUGH_BALL;
      out.deliveryArchetype = dist > 22 ? PassDeliveryArchetype.TOPSPIN_SKIP : PassDeliveryArchetype.ZIPPED_GROUND;
    } else {
      out.deliveryArchetype = dist > 23 ? PassDeliveryArchetype.TOPSPIN_SKIP : PassDeliveryArchetype.ZIPPED_GROUND;
    }
    out.finishingStrikeKind = FinishingStrikeKind.NONE;
    out.power01 = clampCog((dist - 5.5) / 46, 0.24, 0.94); out.wantSprint = false; out.wantKnockOn = false;
  }
  return out;
}
