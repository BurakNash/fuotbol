import { BALL_RADIUS, PLAYER_WIDTH_SCALE } from '../../constants';
import { isPlayerSentOff } from '../../refereeFSM';
import { readLiveSkillsZeroGC } from '../../skills';
import { MatchEngineState, PlayerRole, PlayerState, TeamSide } from '../../types';
import { AIBrainRuntime } from '../types';
import { computeLayer1SpatialSkillHooksZeroGC } from './designerActions';
import {
  clampCog,
  clampToPlayableBoundsXZZeroGC,
  getCanonicalSlot22,
  pushCognitiveOverlayZeroGC,
  wrapAnglePiFast,
} from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  COGNITIVE_PLAYABLE_BOUND_X,
  COGNITIVE_PLAYABLE_BOUND_Z,
  CognitiveOverlayVfxKind,
  L1_PASS_POLYGON_RAYS,
} from './designerTypes';

// MODULE: src/game/ai/cognitive/layer1LanePolygonsAndScan.ts
export function updateDefenderCoverShadowConesZeroGC(
  state: MatchEngineState, pipe: AttackingCognitivePipelineSoA, ox: number, oz: number, attackingTeam: TeamSide
): void {
  const l1s = pipe.layer1Spatial;
  const tIdx: 0 | 1 = attackingTeam === TeamSide.HOME ? 0 : 1;
  for (let i = 0; i < state.players.length; i++) {
    const opp = state.players[i];
    if (opp.team === attackingTeam) continue;
    const slot = getCanonicalSlot22(opp);
    if (isPlayerSentOff(state, opp.id)) { l1s.shadowLengthM22[slot] = 0; continue; }
    const live = readLiveSkillsZeroGC(opp);
    const lead = clampCog(0.22 - l1s.effReactionLatency22[slot] * 0.35, 0.06, 0.22);
    const sx = opp.pos.x + opp.vel.x * lead, sz = opp.pos.z + opp.vel.z * lead;
    l1s.shadowOriginXZ44[slot * 2] = sx; l1s.shadowOriginXZ44[slot * 2 + 1] = sz;
    const dx = sx - ox, dz = sz - oz, d = Math.hypot(dx, dz);
    if (d < 0.45) { l1s.shadowAxisYaw22[slot] = opp.pelvisYaw; l1s.shadowHalfAngleRad22[slot] = 0.58; l1s.shadowLengthM22[slot] = 11.5; continue; }
    const latV = (-dz * opp.vel.x + dx * opp.vel.z) / d;
    const axis = wrapAnglePiFast(Math.atan2(dz, dx) + clampCog(latV * 0.032, -0.18, 0.18));
    const reach = ((0.62 + Math.min(0.42, Math.abs(latV) * 0.068)) * PLAYER_WIDTH_SCALE + (opp.slideTimer > 0.03 ? 0.34 : 0) + BALL_RADIUS) * live.interceptConeMult * live.interceptLungeMult;
    const half = clampCog(Math.atan2(reach, Math.max(1.2, d)), 0.06, 0.54);
    const len = clampCog(8.5 + (32.0 - Math.min(28.0, d)) * 0.54, 8.5, 24.5);
    l1s.shadowAxisYaw22[slot] = axis; l1s.shadowHalfAngleRad22[slot] = half; l1s.shadowLengthM22[slot] = len;
    if (d < 15.5 && opp.role !== PlayerRole.GK) {
      pushCognitiveOverlayZeroGC(pipe, CognitiveOverlayVfxKind.COVER_CONE, tIdx, slot, sx, 0.05, sz, sx + Math.cos(axis) * len, 0.05, sz + Math.sin(axis) * len, half, 0.12, 0xef4444);
    }
  }
}

export function evaluateRayCoverShadowOcclusionZeroGC(
  pipe: Readonly<AttackingCognitivePipelineSoA>, state: MatchEngineState, team: TeamSide, ox: number, oz: number, tx: number, tz: number
): number {
  const seg = Math.hypot(tx - ox, tz - oz);
  if (seg < 0.8) return 0;
  const rayYaw = Math.atan2(tz - oz, tx - ox);
  const l1s = pipe.layer1Spatial;
  let occ = 0;
  for (let i = 0; i < state.players.length; i++) {
    const opp = state.players[i];
    if (opp.team === team || isPlayerSentOff(state, opp.id)) continue;
    const slot = getCanonicalSlot22(opp), shL = l1s.shadowLengthM22[slot];
    if (shL <= 0.1) continue;
    const dOpp = Math.hypot(l1s.shadowOriginXZ44[slot * 2] - ox, l1s.shadowOriginXZ44[slot * 2 + 1] - oz);
    if (dOpp < 0.35 || dOpp >= seg - 0.35 || seg - dOpp > shL) continue;
    const diff = Math.abs(wrapAnglePiFast(rayYaw - l1s.shadowAxisYaw22[slot])), hc = l1s.shadowHalfAngleRad22[slot];
    if (diff < hc) occ = Math.max(occ, clampCog(0.38 + 0.58 * (1.0 - diff / Math.max(0.04, hc)), 0, 0.96));
  }
  return occ;
}

export function computeUnobstructedPassPolygonZeroGC(
  state: MatchEngineState, pipe: AttackingCognitivePipelineSoA, ox: number, oz: number, maxRangeM: number, team: TeamSide
): void {
  const l1s = pipe.layer1Spatial;
  const tIdx: 0 | 1 = team === TeamSide.HOME ? 0 : 1;
  const rOff = tIdx * L1_PASS_POLYGON_RAYS, vOff = rOff * 2;
  const mx = COGNITIVE_PLAYABLE_BOUND_X, mz = COGNITIVE_PLAYABLE_BOUND_Z;
  const step = (Math.PI * 2.0) / L1_PASS_POLYGON_RAYS;
  for (let r = 0; r < L1_PASS_POLYGON_RAYS; r++) {
    const th = -Math.PI + r * step, rx = Math.cos(th), rz = Math.sin(th);
    let maxD = maxRangeM;
    if (rx > 1e-4) maxD = Math.min(maxD, Math.max(0, (mx - ox) / rx));
    else if (rx < -1e-4) maxD = Math.min(maxD, Math.max(0, (-mx - ox) / rx));
    if (rz > 1e-4) maxD = Math.min(maxD, Math.max(0, (mz - oz) / rz));
    else if (rz < -1e-4) maxD = Math.min(maxD, Math.max(0, (-mz - oz) / rz));
    for (let i = 0; i < state.players.length; i++) {
      const opp = state.players[i];
      if (opp.team === team || isPlayerSentOff(state, opp.id)) continue;
      const slot = getCanonicalSlot22(opp);
      if (l1s.shadowLengthM22[slot] <= 0.1) continue;
      const proj = (l1s.shadowOriginXZ44[slot * 2] - ox) * rx + (l1s.shadowOriginXZ44[slot * 2 + 1] - oz) * rz;
      if (proj > 0.25 && proj < maxD && Math.abs(wrapAnglePiFast(th - l1s.shadowAxisYaw22[slot])) <= l1s.shadowHalfAngleRad22[slot]) {
        maxD = Math.min(maxD, Math.max(0.4, proj - 0.45 * PLAYER_WIDTH_SCALE));
      }
    }
    l1s.passPolygonRayDist72[rOff + r] = maxD;
    l1s.passPolygonVertsXZ144[vOff + r * 2] = ox + rx * maxD;
    l1s.passPolygonVertsXZ144[vOff + r * 2 + 1] = oz + rz * maxD;
  }
  pushCognitiveOverlayZeroGC(pipe, CognitiveOverlayVfxKind.PASS_POLY, tIdx, -1, ox, 0.04, oz, l1s.passPolygonVertsXZ144[vOff], 0.04, l1s.passPolygonVertsXZ144[vOff + 1], maxRangeM, 0.12, 0x38bdf8);
}

export function isWorldPointInsidePassPolygonZeroGC(
  pipe: Readonly<AttackingCognitivePipelineSoA>, team: TeamSide, ox: number, oz: number, tx: number, tz: number
): boolean {
  const d = Math.hypot(tx - ox, tz - oz);
  if (d < 0.5) return true;
  const norm = ((Math.atan2(tz - oz, tx - ox) + Math.PI) / (Math.PI * 2.0)) * L1_PASS_POLYGON_RAYS;
  const i0 = ((Math.floor(norm) % L1_PASS_POLYGON_RAYS) + L1_PASS_POLYGON_RAYS) % L1_PASS_POLYGON_RAYS;
  const i1 = (i0 + 1) % L1_PASS_POLYGON_RAYS, fr = norm - Math.floor(norm);
  const off = (team === TeamSide.HOME ? 0 : 1) * L1_PASS_POLYGON_RAYS;
  return d <= pipe.layer1Spatial.passPolygonRayDist72[off + i0] * (1 - fr) + pipe.layer1Spatial.passPolygonRayDist72[off + i1] * fr + 0.92;
}

export function predictAthlete4DPositionZeroGC(p: PlayerState, horizonSec: number, outXZ: Float32Array, offset = 0): void {
  const h = clampCog(horizonSec, 0, 1.5);
  const live = readLiveSkillsZeroGC(p);
  const vCap = Math.max(3.8, live.effTopSpeedMps * live.topSpeedSurgeMult);
  let vx = p.vel.x + clampCog(p.accel.x, -8.48, 8.48) * (h * 0.5);
  let vz = p.vel.z + clampCog(p.accel.z, -8.48, 8.48) * (h * 0.5);
  const vm = Math.hypot(vx, vz);
  if (vm > vCap) { vx = (vx / vm) * vCap; vz = (vz / vm) * vCap; }
  clampToPlayableBoundsXZZeroGC(p.pos.x + vx * h, p.pos.z + vz * h, outXZ, offset);
}

export function stepLayer1PeripheralHeadScanAnd4DLookaheadZeroGC(
  state: MatchEngineState, brainRt: AIBrainRuntime, pipe: AttackingCognitivePipelineSoA, dt: number
): void {
  const creat = brainRt.creativity;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (isPlayerSentOff(state, p.id)) continue;
    const slot = getCanonicalSlot22(p);
    const hk = computeLayer1SpatialSkillHooksZeroGC(p);
    pipe.layer1Spatial.lookaheadHorizon22[slot] = hk.lookaheadHorizonSec;
    if (dt > 0 && p.nextHeadScanTimer > 1.0 / hk.headScanFreqHz) p.nextHeadScanTimer = 1.0 / hk.headScanFreqHz;
    const gaze = wrapAnglePiFast(p.pelvisYaw + p.torsoYaw + p.headYaw);
    const oct = ((Math.round(gaze / (Math.PI * 0.25)) % 8) + 8) % 8, sb = slot * 8;
    creat.scanFreshness[sb + oct] = 1.0;
    creat.scanFreshness[sb + ((oct + 1) & 7)] = Math.max(creat.scanFreshness[sb + ((oct + 1) & 7)], 0.85);
    creat.scanFreshness[sb + ((oct + 7) & 7)] = Math.max(creat.scanFreshness[sb + ((oct + 7) & 7)], 0.85);
    const cg = Math.cos(gaze), sg = Math.sin(gaze), cosH = Math.cos(hk.headScanArcRad * 0.5), mb = slot * 22;
    for (let j = 0; j < state.players.length; j++) {
      const m = state.players[j];
      if (m.team !== p.team || m.id === p.id) continue;
      const ms = getCanonicalSlot22(m), dx = m.pos.x - p.pos.x, dz = m.pos.z - p.pos.z, d = Math.hypot(dx, dz);
      if (d > 0.1 && d < 46.0) {
        if ((dx / d) * cg + (dz / d) * sg >= cosH) creat.teammateAwareness[mb + ms] = 1.0;
        else if (dt > 0) creat.teammateAwareness[mb + ms] = Math.max(0.18, creat.teammateAwareness[mb + ms] - 0.22 * dt);
      }
    }
  }
}
