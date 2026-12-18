import { GRID_CELL_SIZE, GRID_CELL_SIZE_X, GRID_COLS, GRID_MIN_X, GRID_MIN_Z, GRID_ROWS } from '../../collisionTypes';
import { PENALTY_BOX_DEPTH, PENALTY_BOX_WIDTH, PITCH_HALF_L, PITCH_HALF_W } from '../../constants';
import { distXZ, getAttackDir } from '../../physics';
import { isPlayerSentOff } from '../../refereeFSM';
import { MatchEngineState, PlayerRole, PlayerState, TeamSide } from '../../types';
import { computePerfilarsePelvisYawZeroGC } from '../positioning';
import { AIBrainRuntime, getPlayerByGlobalSlot } from '../types';
import { computeLayer2StructureSkillHooksZeroGC } from './designerActions';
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
  COGNITIVE_PLAYABLE_BOUND_X,
  COGNITIVE_PLAYABLE_BOUND_Z,
  L1_ZONE14_HALF_W_Z,
  L1_ZONE14_MAX_ATT_X,
  L1_ZONE14_MIN_ATT_X,
  L2_BOX_D_TRAILER_OFFSET_M,
  L2_CARRIER_HALO_MIN_M,
  L2_CONDUCTOR_MAX_PULL_OFFSET_M,
  L2_SUPPORT_CLUSTER_NEIGHBORS,
  SpatialGridResolutionTier,
} from './designerTypes';

// MODULE: src/game/ai/cognitive/layer2SupportGeometry.ts
export enum SupportClusterRole {
  NONE = 0,
  CLOSE_WALL_APEX = 1,
  LEFT_INTERIOR_POCKET = 2,
  RIGHT_INTERIOR_POCKET = 3,
  DEEP_RECYCLE_PIVOT = 4,
  WEAK_SIDE_STRETCH = 5,
  THIRD_MAN_BLINDSIDE = 6,
}

const L2_FINE_COLS = 56;
const L2_FINE_ROWS = 38;
const L2_FINE_W = (GRID_COLS * GRID_CELL_SIZE_X) / L2_FINE_COLS;
const L2_FINE_H = (GRID_ROWS * GRID_CELL_SIZE) / L2_FINE_ROWS;
const L2_STRAT_X0 = -PITCH_HALF_L / 3.0;
const L2_STRAT_X1 = PITCH_HALF_L / 6.0;
const L2_STRAT_X2 = PITCH_HALF_L * 0.6;

const _candSlots = new Int8Array(11);
const _candDist = new Float32Array(11);
const _corridorLoad = new Uint8Array(5);
const _stratumLoad = new Uint8Array(4);
const _oppXBlock = new Float32Array(11);
const _oppZBlock = new Float32Array(11);
const _xz2 = new Float32Array(2);

function stratum4PP11(wx: number, team: TeamSide): number {
  const ax = wx * getAttackDir(team);
  return ax < L2_STRAT_X0 ? 0 : ax < L2_STRAT_X1 ? 1 : ax < L2_STRAT_X2 ? 2 : 3;
}

function corridorCenterZPP11(c: number): number {
  if (c <= 0) return -0.5 * (COGNITIVE_CORRIDOR_WING_Z + COGNITIVE_PLAYABLE_BOUND_Z);
  if (c === 1) return -0.5 * (COGNITIVE_CORRIDOR_HALF_SPACE_Z + COGNITIVE_CORRIDOR_WING_Z);
  if (c === 2) return 0;
  if (c === 3) return 0.5 * (COGNITIVE_CORRIDOR_HALF_SPACE_Z + COGNITIVE_CORRIDOR_WING_Z);
  return 0.5 * (COGNITIVE_CORRIDOR_WING_Z + COGNITIVE_PLAYABLE_BOUND_Z);
}

export function sampleLayer2BusRsvZeroGC(wx: number, wz: number, team: TeamSide, pipe: Readonly<AttackingCognitivePipelineSoA>): number {
  if (Math.abs(wx) > COGNITIVE_PLAYABLE_BOUND_X + 1.5 || Math.abs(wz) > COGNITIVE_PLAYABLE_BOUND_Z + 1.2) return 0;
  const isH = team === TeamSide.HOME;
  if (pipe.layer1Spatial.activeGridTier2[isH ? 0 : 1] === SpatialGridResolutionTier.CHRONOS_FINE_56X38) {
    const fine = isH ? pipe.layer1Spatial.fineRsvHome2128 : pipe.layer1Spatial.fineRsvAway2128;
    const ux = clampCog((wx - GRID_MIN_X) / L2_FINE_W - 0.5, 0, L2_FINE_COLS - 1.001);
    const uz = clampCog((wz - GRID_MIN_Z) / L2_FINE_H - 0.5, 0, L2_FINE_ROWS - 1.001);
    const c0 = Math.floor(ux), r0 = Math.floor(uz), tx = ux - c0, tz = uz - r0;
    const k = r0 * L2_FINE_COLS + c0;
    const fv = (fine[k] * (1 - tx) + fine[k + 1] * tx) * (1 - tz) + (fine[k + L2_FINE_COLS] * (1 - tx) + fine[k + L2_FINE_COLS + 1] * tx) * tz;
    if (fv > 0) return fv;
  }
  const arr = isH ? pipe.layer1Spatial.rsvHome532 : pipe.layer1Spatial.rsvAway532;
  const fx = clampCog((wx - GRID_MIN_X) / GRID_CELL_SIZE_X - 0.5, 0, GRID_COLS - 1.001);
  const fz = clampCog((wz - GRID_MIN_Z) / GRID_CELL_SIZE - 0.5, 0, GRID_ROWS - 1.001);
  const c0 = Math.floor(fx), r0 = Math.floor(fz), tx = fx - c0, tz = fz - r0;
  const i = r0 * GRID_COLS + c0;
  return (arr[i] * (1 - tx) + arr[i + 1] * tx) * (1 - tz) + (arr[i + GRID_COLS] * (1 - tx) + arr[i + GRID_COLS + 1] * tx) * tz;
}

export function sampleLayer2BusPpcfZeroGC(wx: number, wz: number, team: TeamSide, pipe: Readonly<AttackingCognitivePipelineSoA>): number {
  const arr = team === TeamSide.HOME ? pipe.layer1Spatial.ppcfHome532 : pipe.layer1Spatial.ppcfAway532;
  const fx = clampCog((wx - GRID_MIN_X) / GRID_CELL_SIZE_X - 0.5, 0, GRID_COLS - 1.001);
  const fz = clampCog((wz - GRID_MIN_Z) / GRID_CELL_SIZE - 0.5, 0, GRID_ROWS - 1.001);
  const c0 = Math.floor(fx), r0 = Math.floor(fz), tx = fx - c0, tz = fz - r0;
  const i = r0 * GRID_COLS + c0;
  return (arr[i] * (1 - tx) + arr[i + 1] * tx) * (1 - tz) + (arr[i + GRID_COLS] * (1 - tx) + arr[i + GRID_COLS + 1] * tx) * tz;
}

export function enforceCarrierAntiClumpingHaloPP11ZeroGC(mate: PlayerState, carrier: PlayerState, isHelper: boolean, ioXZ: Float32Array, off = 0): void {
  const dir = getAttackDir(mate.team);
  const zSign = mate.index % 2 === 0 ? 1.0 : -1.0;
  const minH = isHelper ? L2_CARRIER_HALO_MIN_M : L2_CARRIER_HALO_MIN_M + 1.85;
  const dx = ioXZ[off] - carrier.pos.x, dz = ioXZ[off + 1] - carrier.pos.z;
  const dSq = dx * dx + dz * dz;
  if (dSq < minH * minH) {
    const d = Math.sqrt(dSq);
    if (d > 0.08) {
      const p = minH - d;
      ioXZ[off] += (dx / d) * p + dir * 0.18;
      ioXZ[off + 1] += (dz / d) * p;
    } else {
      ioXZ[off] = carrier.pos.x + dir * minH * 0.62;
      ioXZ[off + 1] = carrier.pos.z + zSign * minH * 0.78;
    }
  }
  const lx = carrier.pos.x + carrier.vel.x * 0.38, lz = carrier.pos.z + carrier.vel.z * 0.38;
  const lH = isHelper ? 6.8 : 7.8;
  const ldx = ioXZ[off] - lx, ldz = ioXZ[off + 1] - lz, ldSq = ldx * ldx + ldz * ldz;
  if (ldSq < lH * lH) {
    const ld = Math.sqrt(ldSq);
    if (ld > 0.08) {
      ioXZ[off] += (ldx / ld) * (lH - ld);
      ioXZ[off + 1] += (ldz / ld) * (lH - ld);
    }
  }
}

export function computeOpponentBlockCompactnessZeroGC(state: MatchEngineState, attackingTeam: TeamSide): { compactness01: number; widthM: number; depthM: number; centroidZ: number } {
  let n = 0, sumZ = 0;
  for (let i = 0; i < state.players.length; i++) {
    const opp = state.players[i];
    if (opp.team === attackingTeam || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
    if (n < 11) { _oppXBlock[n] = opp.pos.x; _oppZBlock[n] = opp.pos.z; sumZ += opp.pos.z; n++; }
  }
  if (n < 3) return { compactness01: 0.45, widthM: 42.0, depthM: 25.0, centroidZ: 0 };
  let minX = 999, maxX = -999, minZ = 999, maxZ = -999;
  for (let i = 0; i < n; i++) {
    if (_oppXBlock[i] < minX) minX = _oppXBlock[i];
    if (_oppXBlock[i] > maxX) maxX = _oppXBlock[i];
    if (_oppZBlock[i] < minZ) minZ = _oppZBlock[i];
    if (_oppZBlock[i] > maxZ) maxZ = _oppZBlock[i];
  }
  const widthM = Math.max(9.0, maxZ - minZ), depthM = Math.max(8.0, maxX - minX);
  return { compactness01: 0.56 * clampCog((53.0 - widthM) / 28.0, 0, 1) + 0.44 * clampCog((38.0 - depthM) / 21.0, 0, 1), widthM, depthM, centroidZ: sumZ / n };
}

export function applyConductorsGravityPullZeroGC(state: MatchEngineState, pipe: AttackingCognitivePipelineSoA, attackingTeam: TeamSide): number {
  const l2s = pipe.layer2Structure;
  const dir = getAttackDir(attackingTeam);
  let bestMaestroSlot = -1, maxPull = 0;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.team !== attackingTeam || isPlayerSentOff(state, p.id)) continue;
    const slot = getCanonicalSlot22(p);
    const hk = computeLayer2StructureSkillHooksZeroGC(p);
    if (hk.aggroGravityRadiusM <= 0.1) continue;
    if (hk.aggroGravityPullStrengthM > maxPull) { maxPull = hk.aggroGravityPullStrengthM; bestMaestroSlot = slot; }
    const attX = p.pos.x * dir;
    const zAmp = attX >= L1_ZONE14_MIN_ATT_X - 4.0 && attX <= L1_ZONE14_MAX_ATT_X + 2.0 && Math.abs(p.pos.z) <= L1_ZONE14_HALF_W_Z + 4.0 ? 1.14 : 1.0;
    const rMax = hk.aggroGravityRadiusM * zAmp, rSq = rMax * rMax;
    for (let j = 0; j < state.players.length; j++) {
      const opp = state.players[j];
      if (opp.team === attackingTeam || opp.role === PlayerRole.GK || isPlayerSentOff(state, opp.id)) continue;
      const oSlot = getCanonicalSlot22(opp);
      const dx = p.pos.x + p.vel.x * 0.18 - opp.pos.x, dz = p.pos.z + p.vel.z * 0.18 - opp.pos.z;
      const dSq = dx * dx + dz * dz;
      if (dSq > 0.25 && dSq <= rSq) {
        const d = Math.sqrt(dSq);
        const pullM = clampCog(hk.aggroGravityPullStrengthM * zAmp * (0.44 + 0.56 * (1.0 - d / rMax)), 0, L2_CONDUCTOR_MAX_PULL_OFFSET_M);
        l2s.defenderAggroPullXZ44[oSlot * 2] = clampCog(l2s.defenderAggroPullXZ44[oSlot * 2] + (dx / d) * pullM, -L2_CONDUCTOR_MAX_PULL_OFFSET_M, L2_CONDUCTOR_MAX_PULL_OFFSET_M);
        l2s.defenderAggroPullXZ44[oSlot * 2 + 1] = clampCog(l2s.defenderAggroPullXZ44[oSlot * 2 + 1] + (dz / d) * pullM, -L2_CONDUCTOR_MAX_PULL_OFFSET_M, L2_CONDUCTOR_MAX_PULL_OFFSET_M);
      }
    }
  }
  return bestMaestroSlot;
}

export function stepLayer2SupportTrianglesZeroGC(state: MatchEngineState, brainRt: AIBrainRuntime, pipe: AttackingCognitivePipelineSoA, carrier: PlayerState): void {
  const l2s = pipe.layer2Structure, l1s = pipe.layer1Spatial, l1p = pipe.layer1PressBreak;
  const team = carrier.team, tIdx: 0 | 1 = team === TeamSide.HOME ? 0 : 1;
  const dir = getAttackDir(team), oppGoalX = dir * PITCH_HALF_L;
  const offsideLineX = team === TeamSide.HOME ? brainRt.awayOffsideLineX : brainRt.homeOffsideLineX;
  const restMask = brainRt.restDefenseLockMask[tIdx];

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.team !== team) { const os = getCanonicalSlot22(p); l2s.defenderAggroPullXZ44[os * 2] = 0; l2s.defenderAggroPullXZ44[os * 2 + 1] = 0; }
  }
  applyConductorsGravityPullZeroGC(state, pipe, team);

  const block = computeOpponentBlockCompactnessZeroGC(state, team);
  const ballZ = carrier.pos.z;
  const weakShiftZ = clampCog(-ballZ * 0.30 + (block.centroidZ - ballZ) * 0.18, -11.4, 11.4);
  l2s.weakSideBalanceShiftZ2[tIdx] = weakShiftZ;

  const inBuildUp = carrier.pos.x * dir < -9.0 || carrier.role === PlayerRole.CB || carrier.role === PlayerRole.FB || carrier.role === PlayerRole.GK;
  const pressed = l1p.markersWithin3mCount2[tIdx] >= 1;

  _corridorLoad.fill(0); _stratumLoad.fill(0);
  let candN = 0;
  for (let i = 0; i < state.players.length; i++) {
    const mate = state.players[i];
    if (mate.team !== team || mate.role === PlayerRole.GK || isPlayerSentOff(state, mate.id)) continue;
    _corridorLoad[computeCorridor5IndexPP11(mate.pos.z)]++;
    _stratumLoad[stratum4PP11(mate.pos.x, team)]++;
    if (mate.id === carrier.id) continue;
    const d = distXZ(carrier.pos, mate.pos);
    if (d > 41.5) continue;
    const mSlot = getCanonicalSlot22(mate);
    let pos = candN;
    while (pos > 0 && d < _candDist[pos - 1]) {
      if (pos < 11) { _candDist[pos] = _candDist[pos - 1]; _candSlots[pos] = _candSlots[pos - 1]; }
      pos--;
    }
    if (pos < 11) { _candDist[pos] = d; _candSlots[pos] = mSlot; if (candN < 11) candN++; }
  }

  const clusterBase = tIdx * L2_SUPPORT_CLUSTER_NEIGHBORS;
  for (let k = 0; k < L2_SUPPORT_CLUSTER_NEIGHBORS; k++) {
    l2s.supportClusterSlots8[clusterBase + k] = -1;
    l2s.supportClusterRoles8[clusterBase + k] = SupportClusterRole.NONE;
  }

  const kNeighbors = Math.min(L2_SUPPORT_CLUSTER_NEIGHBORS, candN);
  const dOpt = clampCog(15.6 * (1.08 - 0.16 * block.compactness01), 11.4, 18.8);
  const carrierFovYaw = l1s.carrierFacingYaw2[tIdx];

  for (let k = 0; k < kNeighbors; k++) {
    const slot = _candSlots[k];
    const mate = getPlayerByGlobalSlot(state.players, slot);
    if (!mate) continue;
    l2s.supportClusterSlots8[clusterBase + k] = slot;

    const relAttX = (mate.pos.x - carrier.pos.x) * dir, relZ = mate.pos.z - carrier.pos.z;
    let sRole = SupportClusterRole.LEFT_INTERIOR_POCKET;
    if (relAttX < -3.8 || (restMask & (1 << mate.index)) !== 0) sRole = SupportClusterRole.DEEP_RECYCLE_PIVOT;
    else if (relAttX > 5.0 && Math.abs(relZ) < 12.0) sRole = SupportClusterRole.CLOSE_WALL_APEX;
    else if (Math.abs(relZ) > 20.5) sRole = SupportClusterRole.WEAK_SIDE_STRETCH;
    else sRole = relZ < 0 ? SupportClusterRole.LEFT_INTERIOR_POCKET : SupportClusterRole.RIGHT_INTERIOR_POCKET;
    l2s.supportClusterRoles8[clusterBase + k] = sRole;

    const hk = computeLayer2StructureSkillHooksZeroGC(mate);
    const dx = mate.pos.x - carrier.pos.x, dz = mate.pos.z - carrier.pos.z;
    const dist = Math.max(0.6, Math.hypot(dx, dz)), ux = dx / dist, uz = dz / dist;
    const targetRest = sRole === SupportClusterRole.DEEP_RECYCLE_PIVOT ? dOpt * 0.85 : sRole === SupportClusterRole.WEAK_SIDE_STRETCH ? dOpt * 1.34 : dOpt;
    let fx = ux * (targetRest - dist) * 0.48, fz = uz * (targetRest - dist) * 0.48;

    const myAng = Math.atan2(dz, dx);
    for (let j = 0; j < kNeighbors; j++) {
      if (j === k) continue;
      const other = getPlayerByGlobalSlot(state.players, _candSlots[j]);
      if (!other) continue;
      const dAng = wrapAnglePiFast(myAng - Math.atan2(other.pos.z - carrier.pos.z, other.pos.x - carrier.pos.x));
      if (Math.abs(dAng) < 0.44) {
        const rep = ((0.44 - Math.abs(dAng)) * 7.2) / Math.max(5.0, dist * 0.45) * (dAng >= 0 ? 1.0 : -1.0);
        fx += -uz * rep; fz += ux * rep;
      }
    }

    for (let m = 0; m < state.players.length; m++) {
      const opp = state.players[m];
      if (opp.team === team || isPlayerSentOff(state, opp.id)) continue;
      const os = getCanonicalSlot22(opp), shL = l1s.shadowLengthM22[os];
      if (shL <= 0.1) continue;
      const dOpp = Math.hypot(l1s.shadowOriginXZ44[os * 2] - carrier.pos.x, l1s.shadowOriginXZ44[os * 2 + 1] - carrier.pos.z);
      if (dOpp < dist && dist - dOpp < shL) {
        const shD = wrapAnglePiFast(myAng - l1s.shadowAxisYaw22[os]), hc = l1s.shadowHalfAngleRad22[os] + 0.08;
        if (Math.abs(shD) < hc) {
          const esc = (hc - Math.abs(shD)) * 8.2 * hk.springTrianglePrecision * (shD >= 0 ? 1.0 : -1.0);
          fx += -uz * esc; fz += ux * esc;
        }
      }
    }

    const fovErr = wrapAnglePiFast(carrierFovYaw - myAng);
    if (Math.abs(fovErr) > 1.35 && sRole !== SupportClusterRole.DEEP_RECYCLE_PIVOT) {
      const fp = Math.sign(fovErr) * 1.25; fx += -uz * fp; fz += ux * fp;
    }

    const curC = computeCorridor5IndexPP11(mate.pos.z);
    if (_corridorLoad[curC] > 2) {
      const lc = Math.max(0, curC - 1), rc = Math.min(4, curC + 1);
      const tc = _corridorLoad[lc] <= _corridorLoad[rc] ? lc : rc;
      fz += clampCog((corridorCenterZPP11(tc) - mate.pos.z) * 0.28, -2.8, 2.8);
    }
    if (_stratumLoad[stratum4PP11(mate.pos.x, team)] > 3 && sRole !== SupportClusterRole.CLOSE_WALL_APEX) fx -= dir * 2.4;
    if (Math.abs(relAttX) < 3.4 && sRole !== SupportClusterRole.WEAK_SIDE_STRETCH) fx += dir * (sRole === SupportClusterRole.DEEP_RECYCLE_PIVOT ? -2.8 : 3.2);

    const rsvP = sampleLayer2BusRsvZeroGC(mate.pos.x + fx, mate.pos.z + fz + 2.8, team, pipe);
    const rsvM = sampleLayer2BusRsvZeroGC(mate.pos.x + fx, mate.pos.z + fz - 2.8, team, pipe);
    fz += clampCog((rsvP - rsvM) * 9.2, -1.85, 1.85) * hk.springTrianglePrecision;

    const maxOff = 6.2 * hk.springTrianglePrecision, offMag = Math.hypot(fx, fz);
    if (offMag > maxOff && offMag > 1e-4) { fx = (fx / offMag) * maxOff; fz = (fz / offMag) * maxOff; }

    _xz2[0] = mate.pos.x + fx; _xz2[1] = mate.pos.z + fz;
    const isHlp = (pressed || inBuildUp) && (mate.shirtNumber === 6 || mate.shirtNumber === 8 || mate.shirtNumber === 10 || mate.role === PlayerRole.FB);
    enforceCarrierAntiClumpingHaloPP11ZeroGC(mate, carrier, isHlp, _xz2, 0);

    if ((oppGoalX - _xz2[0]) * dir < PENALTY_BOX_DEPTH + 0.6 && Math.abs(_xz2[1]) < PENALTY_BOX_WIDTH * 0.5 + 0.6 && !isAllowedInsideOpponentBoxOpenPlayZeroGC(mate, state)) {
      _xz2[0] = oppGoalX - dir * L2_BOX_D_TRAILER_OFFSET_M;
    }
    if ((restMask & (1 << mate.index)) !== 0) {
      const rCap = Math.min(carrier.pos.x * dir - 12.0, 8.0);
      if (_xz2[0] * dir > rCap) _xz2[0] = rCap * dir;
    }
    const maxOn = clampCog(offsideLineX * dir - 0.72, 0, COGNITIVE_PLAYABLE_BOUND_X - 1.5);
    if (_xz2[0] * dir > maxOn) _xz2[0] = maxOn * dir;
    clampToPlayableBoundsXZZeroGC(_xz2[0], _xz2[1], _xz2, 0);

    l2s.microOffsetXZ44[slot * 2] = _xz2[0] - mate.pos.x;
    l2s.microOffsetXZ44[slot * 2 + 1] = _xz2[1] - mate.pos.z;
    l2s.equilibriumTargetXZ44[slot * 2] = _xz2[0];
    l2s.equilibriumTargetXZ44[slot * 2 + 1] = _xz2[1];
    l2s.desiredOpenHipYaw22[slot] = computePerfilarsePelvisYawZeroGC(mate, carrier.pos, team);
  }

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.team !== team || p.id === carrier.id || p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) continue;
    const slot = getCanonicalSlot22(p);
    let inCl = false;
    for (let k = 0; k < kNeighbors; k++) if (l2s.supportClusterSlots8[clusterBase + k] === slot) { inCl = true; break; }
    if (inCl) continue;

    const isWeak = p.pos.z * ballZ < -95.0 || Math.abs(p.pos.z - ballZ) > 27.5;
    let bx = p.anchorX * PITCH_HALF_L * dir + carrier.pos.x * 0.28;
    if ((restMask & (1 << p.index)) !== 0) bx = Math.min(bx * dir, Math.min(carrier.pos.x * dir - 12.0, 8.0)) * dir;
    const maxOn = clampCog(offsideLineX * dir - 0.75, 0, COGNITIVE_PLAYABLE_BOUND_X - 1.5);
    if (bx * dir > maxOn) bx = maxOn * dir;

    _xz2[0] = bx;
    _xz2[1] = p.pos.z * 0.62 + p.anchorZ * PITCH_HALF_W * dir * 0.38 + (isWeak ? weakShiftZ : weakShiftZ * 0.42);
    enforceCarrierAntiClumpingHaloPP11ZeroGC(p, carrier, false, _xz2, 0);
    if ((oppGoalX - _xz2[0]) * dir < PENALTY_BOX_DEPTH + 0.6 && Math.abs(_xz2[1]) < PENALTY_BOX_WIDTH * 0.5 + 0.6 && !isAllowedInsideOpponentBoxOpenPlayZeroGC(p, state)) {
      _xz2[0] = oppGoalX - dir * L2_BOX_D_TRAILER_OFFSET_M;
    }
    clampToPlayableBoundsXZZeroGC(_xz2[0], _xz2[1], _xz2, 0);
    l2s.microOffsetXZ44[slot * 2] = _xz2[0] - p.pos.x;
    l2s.microOffsetXZ44[slot * 2 + 1] = _xz2[1] - p.pos.z;
    l2s.equilibriumTargetXZ44[slot * 2] = _xz2[0];
    l2s.equilibriumTargetXZ44[slot * 2 + 1] = _xz2[1];
    l2s.desiredOpenHipYaw22[slot] = computePerfilarsePelvisYawZeroGC(p, carrier.pos, team);
  }
}
