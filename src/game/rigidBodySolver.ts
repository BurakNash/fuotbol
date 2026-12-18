import { updateAthleteCompoundCapsules } from './athleteCapsules';
import { injectCoMPerturbation } from './biomechanics';
import { buildBroadphaseSpatialGrid } from './broadphaseGrid';
import {
  CAPSULES_PER_PLAYER,
  CapsulePartType,
  getOrCreateCollisionRuntime,
  MAX_CONTACT_MANIFOLDS,
  MAX_PLAYERS,
  MAX_SPLIT_CORRECTION,
  PENETRATION_SLOP,
  PGS_ITERATIONS,
  PLAYER_CONTACT_FRICTION,
  PLAYER_RESTITUTION,
  RESTITUTION_THRESHOLD,
  SPLIT_IMPULSE_BETA,
} from './collisionTypes';
import {
  COLLISION_COINCIDENT_EPS,
  COLLISION_MAX_BRACED_MASS_MULT,
  COLLISION_PGS_ITERATIONS,
  COLLISION_PLAYER_RESTITUTION,
  COLLISION_SHOULDER_MU,
  COLLISION_SLIDE_HEIGHT_M,
  GOAL_DEPTH,
  GOAL_HALF_W,
  GOALPOST_RADIUS,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PLAYER_HEIGHT_SCALE,
  PLAYER_RADIUS,
  PLAYER_WIDTH_SCALE,
} from './constants';
import {
  ArmCoverMode,
  getOrCreateRealismRuntime,
  getPlayerSlot,
  KineticPitchVfxKind,
  pushKineticPitchEventZeroGC,
  pushVfxEventZeroGC,
  setArmCoverIntentZeroGC,
  VfxKind,
} from './realismRuntime';
import { areLiveFoulsArchived, evaluateBodyCollisionFoul, isPlayerSentOff } from './refereeFSM';
import {
  computeCollisionEffMassMult,
  computePhysicalCombatPower,
  computeStrengthDuelAdvantage,
  readLiveSkillsZeroGC,
} from './skills';
import { CollisionFoulCandidate, MatchEngineState, PlayerRole, TeamSide } from './types';
import { resolvePlayerCornerFlagContacts } from './worldRigidBodies';

function clampScalar(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

function finiteOr(val: number, fallback: number): number {
  return Number.isFinite(val) ? val : fallback;
}

/**
 * Deterministic prime-XOR symmetry breaker for coincident centers (d <= 1e-4).
 */
function computeCoincidentNormal(idxA: number, idxB: number): { nx: number; nz: number } {
  const h = (((idxA * 73856093) ^ (idxB * 19349663)) & 1023) * ((Math.PI * 2) / 1024);
  return { nx: Math.cos(h), nz: Math.sin(h) };
}

const _yBoundsMin = new Float32Array(MAX_PLAYERS);
const _yBoundsMax = new Float32Array(MAX_PLAYERS);
const _combatPower = new Float32Array(MAX_PLAYERS);
const _contactKind = new Uint8Array(MAX_CONTACT_MANIFOLDS); // 0=GENERAL, 1=SHOULDER_BARGE, 2=HEAD_ON, 3=REAR_CHECK
const _closestSprintOppIdx = new Int8Array(MAX_PLAYERS);
const _closestSprintOppDistSq = new Float32Array(MAX_PLAYERS);

// Zero-GC scratch outputs for 3D capsule segment-to-segment closest points
let _segC1x = 0;
let _segC1y = 0;
let _segC1z = 0;
let _segC2x = 0;
let _segC2y = 0;
let _segC2z = 0;

/**
 * Exact zero-GC 3D segment-to-segment squared distance (Ericson RTCD).
 * Writes closest points on segment 1 and segment 2 to module scratch scalars.
 */
function distSqSegmentToSegment3D(
  p1x: number,
  p1y: number,
  p1z: number,
  q1x: number,
  q1y: number,
  q1z: number,
  p2x: number,
  p2y: number,
  p2z: number,
  q2x: number,
  q2y: number,
  q2z: number
): number {
  const d1x = q1x - p1x;
  const d1y = q1y - p1y;
  const d1z = q1z - p1z;
  const d2x = q2x - p2x;
  const d2y = q2y - p2y;
  const d2z = q2z - p2z;
  const rx = p1x - p2x;
  const ry = p1y - p2y;
  const rz = p1z - p2z;

  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;

  let s = 0;
  let t = 0;
  const EPS = 1e-8;

  if (a <= EPS && e <= EPS) {
    _segC1x = p1x;
    _segC1y = p1y;
    _segC1z = p1z;
    _segC2x = p2x;
    _segC2y = p2y;
    _segC2z = p2z;
    return rx * rx + ry * ry + rz * rz;
  }
  if (a <= EPS) {
    s = 0;
    t = clampScalar(f / e, 0, 1);
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= EPS) {
      t = 0;
      s = clampScalar(-c / a, 0, 1);
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom !== 0 ? clampScalar((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clampScalar(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = clampScalar((b - c) / a, 0, 1);
      }
    }
  }

  _segC1x = p1x + d1x * s;
  _segC1y = p1y + d1y * s;
  _segC1z = p1z + d1z * s;
  _segC2x = p2x + d2x * t;
  _segC2y = p2y + d2y * t;
  _segC2z = p2z + d2z * t;

  const dx = _segC1x - _segC2x;
  const dy = _segC1y - _segC2y;
  const dz = _segC1z - _segC2z;
  return dx * dx + dy * dy + dz * dz;
}

const _foulScratch: CollisionFoulCandidate = {
  aggressorId: '',
  victimId: '',
  kind: 'BEHIND_BARGE',
  closingSpeed: 0,
  behindDot: 0,
  distToBall: 0,
  tImpact: 0,
};

/**
 * Core unified 3D collision & multi-iteration PGS + Split-Impulse rigid-body solver.
 * Combines:
 * - 5-capsule pose-accurate SoA colliders & 28x19 spatial grid broadphase
 * - Player Skills Core strength-weighted braced mass & Mastery braced mass
 * - Prime-XOR coincident normal symmetry breaking
 * - Physical invMass (v5.0) or braced invEffMass (Mastery compat) velocity PGS + Coulomb friction
 * - Baumgarte-free Split-Impulse positional relaxation
 * - Off-center I_yy rotational torque, upper-torso twist recoil, CoM stability & Law-12 foul candidates
 * - Player-vs-goalpost/exterior net containment & corner-flag impulses
 */
function runUnifiedRigidBodySolver(
  state: MatchEngineState,
  dt: number,
  useBracedVelMass: boolean
): number {
  const tStart =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : 0;

  const rt = getOrCreateCollisionRuntime(state);
  rt.worldSteppedThisFrame = true;
  const { players, ball, sounds } = state;
  const count = Math.min(players.length, MAX_PLAYERS);

  // 1. Update 5-capsule compound colliders & uniform spatial grid broadphase
  updateAthleteCompoundCapsules(state, rt);
  buildBroadphaseSpatialGrid(state, rt);

  const { grid, capsules, manifolds, invMass, invPosMass } = rt;

  // 2. Precompute per-player physical invMass, strength/braced invPosMass & 3D vertical bounds
  for (let i = 0; i < count; i++) {
    const p = players[i];
    if (isPlayerSentOff(state, p.id) || Math.abs(p.pos.z) > PITCH_HALF_W + 1.8) {
      rt.active[i] = 0;
      rt.effMass[i] = 0;
      invMass[i] = 0;
      invPosMass[i] = 0;
      _yBoundsMin[i] = 100;
      _yBoundsMax[i] = -100;
      rt.yMin[i] = 100;
      rt.yMax[i] = -100;
      continue;
    }

    rt.active[i] = 1;
    rt.radius[i] = PLAYER_RADIUS;

    const m = Math.max(40, p.massKg || 78);
    const liveSk = readLiveSkillsZeroGC(p);
    const combatPower = computePhysicalCombatPower(
      liveSk.effStrengthScalar,
      m,
      p.balance,
      liveSk.effBalanceNorm,
      p.matchStamina
    );
    _combatPower[i] = combatPower;
    const skillMassMult = computeCollisionEffMassMult(liveSk.effStrengthScalar);
    const spd = Math.hypot(finiteOr(p.vel.x, 0), finiteOr(p.vel.z, 0));
    const isCarrier = p.id === ball.ownerId;
    const titanBonus = isCarrier && p.shielding > 0.15 ? (liveSk.shieldKeepOutMult - 1.0) * 0.62 : 0;
    // Stance stability & low-CoG bracing leverage: balanced planted athletes hold firm, while stumbling/off-balance players yield!
    const stanceStabilityMult = clampScalar(
      0.78 +
        clampScalar(p.balance, 0.25, 1.0) * 0.24 +
        (liveSk.effBalanceNorm - 0.5) * 0.14 -
        (p.stumbleTimer > 0 ? 0.18 : 0) -
        (p.pos.y > 0.12 ? 0.12 : 0),
      0.66,
      1.16
    );
    const braceMult = clampScalar(
      1.0 +
        0.52 * Math.max(0, 1.0 - spd / 1.5) +
        (isCarrier ? 0.36 * p.shielding : 0.14 * p.shielding) +
        titanBonus,
      1.0,
      COLLISION_MAX_BRACED_MASS_MULT
    );
    // Blend strength/mass/balance/stamina combat power + stance leverage into effective braced mass
    const powerScale = clampScalar((0.58 + combatPower * 0.48) * stanceStabilityMult, 0.60, 1.68);
    const effPosMass = Math.max(35.0, m * skillMassMult * braceMult * powerScale);

    rt.effMass[i] = effPosMass;
    invMass[i] = useBracedVelMass ? 1.0 / effPosMass : 1.0 / m;
    invPosMass[i] = 1.0 / effPosMass;

    let yMin = Infinity;
    let yMax = -Infinity;
    const base = i * CAPSULES_PER_PLAYER;
    for (let c = 0; c < CAPSULES_PER_PLAYER; c++) {
      const idx = base + c;
      if (capsules.active[idx] === 0) continue;
      const r = capsules.radius[idx];
      const lo = (capsules.ay[idx] < capsules.by[idx] ? capsules.ay[idx] : capsules.by[idx]) - r;
      const hi = (capsules.ay[idx] > capsules.by[idx] ? capsules.ay[idx] : capsules.by[idx]) + r;
      if (lo < yMin) yMin = lo;
      if (hi > yMax) yMax = hi;
    }
    const py = finiteOr(p.pos.y, 0);
    const masteryYMax =
      p.slideTimer > 0
        ? py + COLLISION_SLIDE_HEIGHT_M
        : py + (p.heightM || 1.82) * PLAYER_HEIGHT_SCALE;
    if (!Number.isFinite(yMin)) {
      yMin = py;
      yMax = masteryYMax;
    }

    _yBoundsMin[i] = yMin;
    _yBoundsMax[i] = yMax;
    rt.yMin[i] = py;
    rt.yMax[i] = masteryYMax;
  }

  // 3. Maximize Narrowphase 3D Multi-Capsule Contact Manifold Generation from Broadphase Pairs
  const minDist = PLAYER_RADIUS * 2.02;
  manifolds.count = 0;

  for (let k = 0; k < grid.pairCount; k++) {
    if (manifolds.count >= MAX_CONTACT_MANIFOLDS) break;
    const iA = grid.pairA[k];
    const iB = grid.pairB[k];
    if (invMass[iA] === 0 || invMass[iB] === 0) continue;

    // 3D Vertical Interval Overlap Check
    if (_yBoundsMin[iA] > _yBoundsMax[iB] || _yBoundsMin[iB] > _yBoundsMax[iA]) {
      continue;
    }

    const a = players[iA];
    const b = players[iB];
    let dx = b.pos.x - a.pos.x;
    let dz = b.pos.z - a.pos.z;
    let d = Math.hypot(dx, dz);

    // Continuous Swept Center-to-Center Anti-Tunneling TOI Check for high-speed (+35%) sprint collisions
    let sweptTunnelHit = false;
    let sweptDepth = -1;
    let sweptNx = 0;
    let sweptNz = 0;
    let sweptMidX = 0;
    let sweptMidZ = 0;
    if (capsules.prevInitialized[iA] === 1 && capsules.prevInitialized[iB] === 1) {
      const pAx = capsules.prevPosX[iA];
      const pAz = capsules.prevPosZ[iA];
      const pBx = capsules.prevPosX[iB];
      const pBz = capsules.prevPosZ[iB];
      const stepAx = a.pos.x - pAx;
      const stepAz = a.pos.z - pAz;
      const stepBx = b.pos.x - pBx;
      const stepBz = b.pos.z - pBz;
      if (
        Math.abs(stepAx) < 3.20 &&
        Math.abs(stepAz) < 3.20 &&
        Math.abs(stepBx) < 3.20 &&
        Math.abs(stepBz) < 3.20
      ) {
        const relStepX = stepBx - stepAx;
        const relStepZ = stepBz - stepAz;
        const relStepLenSq = relStepX * relStepX + relStepZ * relStepZ;
        if (relStepLenSq > 0.008) {
          const d0x = pBx - pAx;
          const d0z = pBz - pAz;
          const bHalf = d0x * relStepX + d0z * relStepZ;
          const uClosest = clampScalar(-bHalf / relStepLenSq, 0, 1);
          if (uClosest > 0 && uClosest < 1) {
            const cxClosest = d0x + relStepX * uClosest;
            const czClosest = d0z + relStepZ * uClosest;
            const minD = Math.hypot(cxClosest, czClosest);
            const tunnelRadius = minDist * 0.99;
            if (minD < tunnelRadius) {
              sweptTunnelHit = true;
              // Solve exact quadratic entry Time-of-Impact |d0 + u * relStep|^2 = minDist^2
              const d0Sq = d0x * d0x + d0z * d0z;
              const cQuad = d0Sq - minDist * minDist;
              let uImpact = uClosest;
              if (cQuad > 0) {
                const disc = bHalf * bHalf - relStepLenSq * cQuad;
                if (disc >= 0) {
                  uImpact = clampScalar((-bHalf - Math.sqrt(disc)) / relStepLenSq, 0, uClosest);
                }
              } else {
                uImpact = 0;
              }
              const uContact = uImpact + (uClosest - uImpact) * 0.15;
              const impDx = d0x + relStepX * uImpact;
              const impDz = d0z + relStepZ * uImpact;
              const impLen = Math.hypot(impDx, impDz);
              const d0Len = Math.hypot(d0x, d0z);
              if (impLen > COLLISION_COINCIDENT_EPS) {
                sweptNx = impDx / impLen;
                sweptNz = impDz / impLen;
              } else if (d0Len > COLLISION_COINCIDENT_EPS) {
                sweptNx = d0x / d0Len;
                sweptNz = d0z / d0Len;
              } else {
                const cn = computeCoincidentNormal(iA, iB);
                sweptNx = cn.nx;
                sweptNz = cn.nz;
              }
              if (d0Len > COLLISION_COINCIDENT_EPS && sweptNx * d0x + sweptNz * d0z < 0) {
                sweptNx = -sweptNx;
                sweptNz = -sweptNz;
              }
              // Rewind fast-moving athletes to entry contact when post-step positions crossed or separated past impact
              const crossedSides = d0x * dx + d0z * dz < 0;
              if (crossedSides || d >= minDist * 0.88) {
                a.pos.x = pAx + stepAx * uContact;
                a.pos.z = pAz + stepAz * uContact;
                b.pos.x = pBx + stepBx * uContact;
                b.pos.z = pBz + stepBz * uContact;
                dx = b.pos.x - a.pos.x;
                dz = b.pos.z - a.pos.z;
                d = Math.hypot(dx, dz);
              }
              sweptDepth = Math.max(minDist - d, minDist - minD);
              sweptMidX = 0.5 * (a.pos.x + b.pos.x);
              sweptMidZ = 0.5 * (a.pos.z + b.pos.z);
            }
          }
        }
      }
    }

    // Broad 3D limb capsule reach scaled proportionally with +10% thicker player width
    const maxLimbReachDist = 1.72 * (PLAYER_WIDTH_SCALE / 1.127);
    if (d >= maxLimbReachDist && !sweptTunnelHit) continue;

    let bestDepth = d < minDist ? minDist - d : -1;
    let nx: number;
    let nz: number;
    if (sweptTunnelHit && sweptDepth > bestDepth) {
      bestDepth = sweptDepth;
      nx = sweptNx;
      nz = sweptNz;
    } else if (d <= COLLISION_COINCIDENT_EPS) {
      const cn = computeCoincidentNormal(iA, iB);
      nx = cn.nx;
      nz = cn.nz;
    } else {
      nx = dx / d;
      nz = dz / d;
    }
    let contactMidX = sweptTunnelHit ? sweptMidX : a.pos.x + nx * (d * 0.5);
    let contactMidY = 0.5 * (Math.max(_yBoundsMin[iA], _yBoundsMin[iB]) + Math.min(_yBoundsMax[iA], _yBoundsMax[iB]));
    let contactMidZ = sweptTunnelHit ? sweptMidZ : a.pos.z + nz * (d * 0.5);

    // Exact 3D Multi-Capsule Rigid-Body Tests (TORSO, HEAD, LEFT_LEG, RIGHT_LEG)
    const baseA = iA * CAPSULES_PER_PLAYER;
    const baseB = iB * CAPSULES_PER_PLAYER;
    for (let ca = 0; ca < 4; ca++) {
      const idxCapA = baseA + ca;
      if (capsules.active[idxCapA] === 0) continue;
      for (let cb = 0; cb < 4; cb++) {
        // Test torso-torso, leg-leg, leg-torso, head-head, head-torso (skip head-leg to avoid impossible hits)
        if ((ca === 1 && cb >= 2) || (cb === 1 && ca >= 2)) continue;
        const idxCapB = baseB + cb;
        if (capsules.active[idxCapB] === 0) continue;
        const sumR = capsules.radius[idxCapA] + capsules.radius[idxCapB];
        const dSq3 = distSqSegmentToSegment3D(
          capsules.ax[idxCapA],
          capsules.ay[idxCapA],
          capsules.az[idxCapA],
          capsules.bx[idxCapA],
          capsules.by[idxCapA],
          capsules.bz[idxCapA],
          capsules.ax[idxCapB],
          capsules.ay[idxCapB],
          capsules.az[idxCapB],
          capsules.bx[idxCapB],
          capsules.by[idxCapB],
          capsules.bz[idxCapB]
        );
        if (dSq3 < sumR * sumR) {
          const capPen = sumR - Math.sqrt(dSq3);
          if (capPen > bestDepth) {
            bestDepth = capPen;
            const cDx = _segC2x - _segC1x;
            const cDz = _segC2z - _segC1z;
            const cHoriz = Math.hypot(cDx, cDz);
            if (d >= minDist && cHoriz > 0.04) {
              let candNx = cDx / cHoriz;
              let candNz = cDz / cHoriz;
              if (candNx * dx + candNz * dz < 0) {
                candNx = -candNx;
                candNz = -candNz;
              }
              nx = candNx;
              nz = candNz;
            }
            contactMidX = 0.5 * (_segC1x + _segC2x);
            contactMidY = 0.5 * (_segC1y + _segC2y);
            contactMidZ = 0.5 * (_segC1z + _segC2z);
          }
        }
      }
    }

    if (bestDepth <= 0) continue;
    const depth = bestDepth;

    const rvx = b.vel.x - a.vel.x;
    const rvz = b.vel.z - a.vel.z;
    const vn = rvx * nx + rvz * nz;

    const spdA = Math.hypot(finiteOr(a.vel.x, 0), finiteOr(a.vel.z, 0));
    const spdB = Math.hypot(finiteOr(b.vel.x, 0), finiteOr(b.vel.z, 0));
    // Braced stationary players grip the turf via cleats (realistic ~2.2x braced effective inertia),
    // resisting bumps firmly without turning into immovable concrete walls!
    const aCleatLocked =
      ((spdA < 0.05 && spdB >= 0.05) || (spdA < 1e-5 && spdB > 1e-5)) &&
      a.slideTimer <= 0 &&
      b.slideTimer <= 0;
    const bCleatLocked =
      ((spdB < 0.05 && spdA >= 0.05) || (spdB < 1e-5 && spdA > 1e-5)) &&
      a.slideTimer <= 0 &&
      b.slideTimer <= 0;
    const aPosLocked = aCleatLocked && spdB > 0.2;
    const bPosLocked = bCleatLocked && spdA > 0.2;
    const pInvVelA = aCleatLocked && !bCleatLocked ? invMass[iA] * 0.44 : invMass[iA];
    const pInvVelB = bCleatLocked && !aCleatLocked ? invMass[iB] * 0.44 : invMass[iB];
    const pInvPosA = aPosLocked ? invPosMass[iA] * 0.36 : aCleatLocked ? invPosMass[iA] * 0.48 : invPosMass[iA];
    const pInvPosB = bPosLocked ? invPosMass[iB] * 0.36 : bCleatLocked ? invPosMass[iB] * 0.48 : invPosMass[iB];

    const invSumVel = pInvVelA + pInvVelB;
    const invSumPos = pInvPosA + pInvPosB;
    if (invSumVel <= 1e-10 || invSumPos <= 1e-10) continue;

    const isAerial = a.pos.y > 0.25 && b.pos.y > 0.25 ? 1 : 0;
    const mIdx = manifolds.count++;
    manifolds.idxA[mIdx] = iA;
    manifolds.idxB[mIdx] = iB;
    manifolds.nx[mIdx] = nx;
    manifolds.ny[mIdx] = 0;
    manifolds.nz[mIdx] = nz;
    manifolds.depth[mIdx] = depth;
    rt.closingSpeed[mIdx] = vn < 0 ? -vn : 0;

    // Classify impact geometry: Shoulder-to-Shoulder Barge (1) vs Head-On Clash (2) vs Rear Check (3) vs General (0)
    const fwdAx = Math.cos(a.pelvisYaw);
    const fwdAz = Math.sin(a.pelvisYaw);
    const fwdBx = Math.cos(b.pelvisYaw);
    const fwdBz = Math.sin(b.pelvisYaw);
    const parallelDot = fwdAx * fwdBx + fwdAz * fwdBz;
    const latAlignA = Math.abs(-fwdAz * nx + fwdAx * nz);
    const latAlignB = Math.abs(-fwdBz * nx + fwdBx * nz);
    const frontDotA = fwdAx * nx + fwdAz * nz;
    const frontDotB = -(fwdBx * nx + fwdBz * nz);

    let cKind = 0;
    if (parallelDot > 0.42 && latAlignA > 0.62 && latAlignB > 0.62) {
      cKind = 1; // Shoulder-to-shoulder barge
    } else if (parallelDot < -0.35 && frontDotA > 0.45 && frontDotB > 0.45) {
      cKind = 2; // Head-on chest clash
    } else if (
      (frontDotA > 0.6 && frontDotB < -0.55) ||
      (frontDotB > 0.6 && frontDotA < -0.55)
    ) {
      cKind = 3; // Rear-check impact
    }
    _contactKind[mIdx] = cKind;

    const contactR = PLAYER_RADIUS * 0.82;
    manifolds.px[mIdx] = contactMidX;
    manifolds.py[mIdx] = contactMidY;
    manifolds.pz[mIdx] = contactMidZ;

    // Offset lever arm slightly toward leading shoulder on side-by-side barges to produce realistic chest-twist torque
    const shoulderOffset = cKind === 1 ? 0.14 * PLAYER_WIDTH_SCALE : 0.04 * PLAYER_WIDTH_SCALE;
    const rAx = nx * contactR + fwdAx * shoulderOffset;
    const rAz = nz * contactR + fwdAz * shoulderOffset;
    const rBx = -nx * contactR + fwdBx * shoulderOffset;
    const rBz = -nz * contactR + fwdBz * shoulderOffset;
    manifolds.rAx[mIdx] = rAx;
    manifolds.rAz[mIdx] = rAz;
    manifolds.rBx[mIdx] = rBx;
    manifolds.rBz[mIdx] = rBz;

    // 2-Body Rotational Inertia (I_yy) Lever-Arm Compliance in PGS Effective Mass:
    // k_n = m_A^-1 + m_B^-1 + ((r_A x n)^2 / I_yyA + (r_B x n)^2 / I_yyB) * rotCoupling
    const tx = -nz;
    const tz = nx;
    const iyyA = computeAthleteYawInertiaIyy(a.massKg, PLAYER_WIDTH_SCALE);
    const iyyB = computeAthleteYawInertiaIyy(b.massKg, PLAYER_WIDTH_SCALE);
    const rnA = rAx * nz - rAz * nx;
    const rnB = rBx * nz - rBz * nx;
    const rtA = rAx * tz - rAz * tx;
    const rtB = rBx * tz - rBz * tx;
    const rotCoupling = 0.32;
    const kNormal =
      invSumVel +
      rotCoupling *
        ((pInvVelA > 0 ? (rnA * rnA) / iyyA : 0) + (pInvVelB > 0 ? (rnB * rnB) / iyyB : 0));
    const kTangent =
      invSumVel +
      rotCoupling *
        ((pInvVelA > 0 ? (rtA * rtA) / iyyA : 0) + (pInvVelB > 0 ? (rtB * rtB) / iyyB : 0));

    manifolds.jnAccum[mIdx] = 0;
    manifolds.jtAccum[mIdx] = 0;
    manifolds.jPseudoAccum[mIdx] = 0;
    manifolds.effMassN[mIdx] = 1.0 / Math.max(1e-8, kNormal);
    manifolds.effMassT[mIdx] = 1.0 / Math.max(1e-8, kTangent);
    manifolds.effPosMassN[mIdx] = 1.0 / invSumPos;
    manifolds.pairInvMassA[mIdx] = pInvVelA;
    manifolds.pairInvMassB[mIdx] = pInvVelB;
    manifolds.pairInvPosA[mIdx] = pInvPosA;
    manifolds.pairInvPosB[mIdx] = pInvPosB;

    const restThresh = useBracedVelMass ? 0.38 : RESTITUTION_THRESHOLD;
    const baseRestVal = useBracedVelMass ? COLLISION_PLAYER_RESTITUTION : PLAYER_RESTITUTION;
    const kindRestVal =
      cKind === 1
        ? Math.min(0.38, baseRestVal * 1.24)
        : cKind === 2
          ? Math.min(0.34, baseRestVal * 1.14)
          : baseRestVal;
    manifolds.restitution[mIdx] =
      aCleatLocked !== bCleatLocked ? Math.min(0.20, kindRestVal * 0.52) : vn < -restThresh ? kindRestVal : 0.0;
    // Ultra-low tangential friction (<=0.024) lets colliding players roll off shoulders and keep moving fluidly
    manifolds.friction[mIdx] =
      a.team !== b.team
        ? cKind === 1
          ? 0.016
          : Math.min(0.024, useBracedVelMass ? COLLISION_SHOULDER_MU : PLAYER_CONTACT_FRICTION)
        : 0.006;
    manifolds.isAerial[mIdx] = isAerial;
  }

  rt.contactCount = manifolds.count;
  let peakImpulseNs = 0;
  const iters = useBracedVelMass ? COLLISION_PGS_ITERATIONS : PGS_ITERATIONS;

  // 4. Multi-Iteration PGS Velocity Solver + Split-Impulse Positional Relaxation
  for (let iter = 0; iter < iters; iter++) {
    for (let m = 0; m < manifolds.count; m++) {
      const iA = manifolds.idxA[m];
      const iB = manifolds.idxB[m];
      const a = players[iA];
      const b = players[iB];
      const nx = manifolds.nx[m];
      const nz = manifolds.nz[m];
      const tx = -nz;
      const tz = nx;

      const pInvVelA = manifolds.pairInvMassA[m];
      const pInvVelB = manifolds.pairInvMassB[m];
      const pInvPosA = manifolds.pairInvPosA[m];
      const pInvPosB = manifolds.pairInvPosB[m];

      // 4a. Normal Velocity Impulse + Anti-Sticking Peel-Off Bias for co-moving contacts
      const rvx = b.vel.x - a.vel.x;
      const rvz = b.vel.z - a.vel.z;
      const vn = rvx * nx + rvz * nz;
      const e = iter === 0 ? manifolds.restitution[m] : 0.0;
      const coMovingDot = a.vel.x * b.vel.x + a.vel.z * b.vel.z;
      // Avoid artificial bounce-vibration on shoulder-to-shoulder contact; only apply gentle peel on deep >3.2cm overlap
      const peelTargetVn =
        iter === 0 && manifolds.depth[m] > 0.032 && (coMovingDot > 0.08 || Math.abs(vn) < 0.20)
          ? clampScalar((manifolds.depth[m] - 0.032) * 3.5, 0.0, 0.10)
          : 0.0;
      const dJnRaw = (peelTargetVn - (1.0 + e) * vn) * manifolds.effMassN[m];
      const jnOld = manifolds.jnAccum[m];
      const jnNew = Math.max(0.0, jnOld + dJnRaw);
      const dJn = jnNew - jnOld;
      manifolds.jnAccum[m] = jnNew;

      if (dJn !== 0) {
        const jnx = dJn * nx;
        const jnz = dJn * nz;
        a.vel.x -= jnx * pInvVelA;
        a.vel.z -= jnz * pInvVelA;
        b.vel.x += jnx * pInvVelB;
        b.vel.z += jnz * pInvVelB;
        if (jnNew > peakImpulseNs) peakImpulseNs = jnNew;
      }

      // 4a-bis. Smooth head-on shoulder-roll & same-team lane-parting glance so colliding players glide around shoulders naturally
      const sameTeamPair = a.team === b.team;
      if (
        iter === 0 &&
        (sameTeamPair ? vn < -0.35 : _contactKind[m] !== 1 && vn < -0.85) &&
        pInvVelA > 0 &&
        pInvVelB > 0
      ) {
        const curVt = rvx * tx + rvz * tz;
        if (Math.abs(curVt) < (sameTeamPair ? 1.35 : 1.05)) {
          const shoulderOffsetT = (a.vel.x * tx + a.vel.z * tz) - (b.vel.x * tx + b.vel.z * tz);
          const rollSign = Math.abs(shoulderOffsetT) > 0.08 ? Math.sign(shoulderOffsetT) : ((iA + iB) % 2 === 0 ? 1 : -1);
          const glanceJ =
            rollSign *
            clampScalar(Math.abs(vn) * (sameTeamPair ? 0.38 : 0.32), sameTeamPair ? 0.24 : 0.30, 0.98) *
            manifolds.effMassN[m];
          a.vel.x += glanceJ * tx * pInvVelA;
          a.vel.z += glanceJ * tz * pInvVelA;
          b.vel.x -= glanceJ * tx * pInvVelB;
          b.vel.z -= glanceJ * tz * pInvVelB;
        }
      }

      // 4b. Coulomb Tangential Friction Impulse
      const rvx2 = b.vel.x - a.vel.x;
      const rvz2 = b.vel.z - a.vel.z;
      const vt = rvx2 * tx + rvz2 * tz;
      const dJtRaw = -vt * manifolds.effMassT[m];
      const maxFriction = manifolds.friction[m] * jnNew;
      const jtOld = manifolds.jtAccum[m];
      const jtNew = clampScalar(jtOld + dJtRaw, -maxFriction, maxFriction);
      const dJt = jtNew - jtOld;
      manifolds.jtAccum[m] = jtNew;

      if (dJt !== 0) {
        const jtx = dJt * tx;
        const jtz = dJt * tz;
        a.vel.x -= jtx * pInvVelA;
        a.vel.z -= jtz * pInvVelA;
        b.vel.x += jtx * pInvVelB;
        b.vel.z += jtz * pInvVelB;
      }

      // 4c. 3D Aerial Duel Vertical Momentum Exchange (Strength combat power + Balance + Sky Sovereign mid-air poise)
      if (iter === 0 && manifolds.isAerial[m] === 1 && vn < -0.35) {
        const liveA = readLiveSkillsZeroGC(a);
        const liveB = readLiveSkillsZeroGC(b);
        const relVy = b.jumpVelY - a.jumpVelY;
        const jVert = -relVy * 0.48 * manifolds.effMassN[m];
        const poiseA = Math.max(0.55, _combatPower[iA] * (0.88 + liveA.effBalanceNorm * 0.24) * liveA.aerialPoiseMult);
        const poiseB = Math.max(0.55, _combatPower[iB] * (0.88 + liveB.effBalanceNorm * 0.24) * liveB.aerialPoiseMult);
        a.jumpVelY -= (jVert * pInvVelA) / poiseA;
        b.jumpVelY += (jVert * pInvVelB) / poiseB;
        if (a.team !== b.team) {
          const realRtAir = getOrCreateRealismRuntime(state);
          const airAngAB = Math.atan2(nz, nx);
          const airAngBA = Math.atan2(-nz, -nx);
          const airDist = Math.hypot(b.pos.x - a.pos.x, b.pos.z - a.pos.z);
          const airSideA: -1 | 1 = Math.sin(airAngAB - a.pelvisYaw) >= 0 ? 1 : -1;
          const airSideB: -1 | 1 = Math.sin(airAngBA - b.pelvisYaw) >= 0 ? 1 : -1;
          setArmCoverIntentZeroGC(realRtAir, getPlayerSlot(a), ArmCoverMode.AERIAL_BOX_OUT, airSideA, 0.82, 0.24, airAngAB, airDist);
          setArmCoverIntentZeroGC(realRtAir, getPlayerSlot(b), ArmCoverMode.AERIAL_BOX_OUT, airSideB, 0.82, 0.24, airAngBA, airDist);
        }
      }

      // 4d. Baumgarte-Free Split-Impulse Positional Relaxation
      const curDx = b.pos.x - a.pos.x;
      const curDz = b.pos.z - a.pos.z;
      const curD = Math.hypot(curDx, curDz);
      const curPen = Math.max(
        minDist - curD,
        iter === 0 ? manifolds.depth[m] * (curD < minDist ? 0.55 : 0.18) : 0
      );
      if (curPen > PENETRATION_SLOP) {
        const pNx = curD > COLLISION_COINCIDENT_EPS ? curDx / curD : nx;
        const pNz = curD > COLLISION_COINCIDENT_EPS ? curDz / curD : nz;
        const corrMag = Math.min(
          MAX_SPLIT_CORRECTION,
          SPLIT_IMPULSE_BETA * (curPen - PENETRATION_SLOP)
        );
        const effPosMass = manifolds.effPosMassN[m];
        const shareA = pInvPosA * effPosMass;
        const shareB = pInvPosB * effPosMass;

        a.pos.x = clampScalar(a.pos.x - pNx * corrMag * shareA, -PITCH_HALF_L - 1.5, PITCH_HALF_L + 1.5);
        a.pos.z = clampScalar(a.pos.z - pNz * corrMag * shareA, -PITCH_HALF_W - 1.5, PITCH_HALF_W + 1.5);
        b.pos.x = clampScalar(b.pos.x + pNx * corrMag * shareB, -PITCH_HALF_L - 1.5, PITCH_HALF_L + 1.5);
        b.pos.z = clampScalar(b.pos.z + pNz * corrMag * shareB, -PITCH_HALF_W - 1.5, PITCH_HALF_W + 1.5);
      }
    }
  }

  // 4e. Guaranteed Non-Clipping 3-Pass Hard Safety Projection + Inward-Velocity Clamp for multi-body scrums
  for (let pass = 0; pass < 3; pass++) {
    for (let m = 0; m < manifolds.count; m++) {
      const iA = manifolds.idxA[m];
      const iB = manifolds.idxB[m];
      const a = players[iA];
      const b = players[iB];
      const curDx = b.pos.x - a.pos.x;
      const curDz = b.pos.z - a.pos.z;
      const curD = Math.hypot(curDx, curDz);
      const remPen = minDist - curD - PENETRATION_SLOP;
      if (remPen > 0.00025) {
        const pNx = curD > COLLISION_COINCIDENT_EPS ? curDx / curD : manifolds.nx[m];
        const pNz = curD > COLLISION_COINCIDENT_EPS ? curDz / curD : manifolds.nz[m];
        const effPosMass = manifolds.effPosMassN[m];
        const shareA = manifolds.pairInvPosA[m] * effPosMass;
        const shareB = manifolds.pairInvPosB[m] * effPosMass;
        const push = Math.min(remPen * (pass < 2 ? 0.72 : 1.0), 0.38);
        a.pos.x = clampScalar(a.pos.x - pNx * push * shareA, -PITCH_HALF_L - 1.5, PITCH_HALF_L + 1.5);
        a.pos.z = clampScalar(a.pos.z - pNz * push * shareA, -PITCH_HALF_W - 1.5, PITCH_HALF_W + 1.5);
        b.pos.x = clampScalar(b.pos.x + pNx * push * shareB, -PITCH_HALF_L - 1.5, PITCH_HALF_L + 1.5);
        b.pos.z = clampScalar(b.pos.z + pNz * push * shareB, -PITCH_HALF_W - 1.5, PITCH_HALF_W + 1.5);

        // Eliminate any residual inward normal closing velocity after multi-body scrum projection
        const postVn = (b.vel.x - a.vel.x) * pNx + (b.vel.z - a.vel.z) * pNz;
        if (postVn < 0) {
          const pInvVelA = manifolds.pairInvMassA[m];
          const pInvVelB = manifolds.pairInvMassB[m];
          const vInvSum = pInvVelA + pInvVelB;
          if (vInvSum > 1e-8) {
            const jClamp = -postVn / vInvSum;
            a.vel.x -= pNx * jClamp * pInvVelA;
            a.vel.z -= pNz * jClamp * pInvVelA;
            b.vel.x += pNx * jClamp * pInvVelB;
            b.vel.z += pNz * jClamp * pInvVelB;
          }
        }
      }
    }
  }

  // 5. Off-Center Rotational Torque (I_yy), CoM Stability, Strength Barge Asymmetry & Law-12 Foul Evaluation
  let maxResidualPen = 0;

  for (let m = 0; m < manifolds.count; m++) {
    const iA = manifolds.idxA[m];
    const iB = manifolds.idxB[m];
    const a = players[iA];
    const b = players[iB];
    const nx = manifolds.nx[m];
    const nz = manifolds.nz[m];
    const tx = -nz;
    const tz = nx;

    const jn = manifolds.jnAccum[m];
    const jt = manifolds.jtAccum[m];
    const pInvVelA = manifolds.pairInvMassA[m];
    const pInvVelB = manifolds.pairInvMassB[m];
    const pInvPosA = manifolds.pairInvPosA[m];
    const pInvPosB = manifolds.pairInvPosB[m];

    const postD = Math.hypot(b.pos.x - a.pos.x, b.pos.z - a.pos.z);
    const postPen = Math.max(0, minDist - postD);
    if (postPen > maxResidualPen) maxResidualPen = postPen;

    const approxClosing = Math.max(
      jn * (pInvVelA + pInvVelB),
      rt.closingSpeed[m]
    );

    if (jn > 1e-3 || Math.abs(jt) > 1e-3) {
      const jBx = jn * nx + jt * tx;
      const jBz = jn * nz + jt * tz;
      const jAx = -jBx;
      const jAz = -jBz;

      const iyyA = computeAthleteYawInertiaIyy(a.massKg, PLAYER_WIDTH_SCALE);
      const iyyB = computeAthleteYawInertiaIyy(b.massKg, PLAYER_WIDTH_SCALE);

      const tauA = manifolds.rAx[m] * jAz - manifolds.rAz[m] * jAx;
      const tauB = manifolds.rBx[m] * jBz - manifolds.rBz[m] * jBx;

      const dOmegaA = pInvVelA > 0 ? tauA / iyyA : 0;
      const dOmegaB = pInvVelB > 0 ? tauB / iyyB : 0;

      const torsoRecoilScale = a.team === b.team ? 0.08 : 0.24;
      // Apply realistic upper-torso yaw recoil WITHOUT spinning hips/pelvisYawVel out from under the player
      a.torsoYawVel = clampScalar(a.torsoYawVel + dOmegaA * torsoRecoilScale, -5.2, 5.2);
      b.torsoYawVel = clampScalar(b.torsoYawVel + dOmegaB * torsoRecoilScale, -5.2, 5.2);
    }

    if (approxClosing > 0.35) {
      const effPosMass = manifolds.effPosMassN[m];
      const shareA = pInvPosA * effPosMass;
      const shareB = pInvPosB * effPosMass;
      const cKind = _contactKind[m];
      const kindComMult = cKind === 2 ? 1.24 : cKind === 1 ? 1.08 : 1.02;
      const impactSev = clampScalar(approxClosing * 0.42 * kindComMult, 0.22, 1.0);

      if (shareA > 0) {
        const balScaleA = 1.0 / clampScalar(0.76 + readLiveSkillsZeroGC(a).effBalanceNorm * 0.48, 0.76, 1.28);
        injectCoMPerturbation(
          a,
          -nx * impactSev * shareA * 0.92 * balScaleA,
          -nz * impactSev * shareA * 0.92 * balScaleA
        );
      }
      if (shareB > 0) {
        const balScaleB = 1.0 / clampScalar(0.76 + readLiveSkillsZeroGC(b).effBalanceNorm * 0.48, 0.76, 1.28);
        injectCoMPerturbation(
          b,
          nx * impactSev * shareB * 0.92 * balScaleB,
          nz * impactSev * shareB * 0.92 * balScaleB
        );
      }

      if (a.team !== b.team) {
        const clashIntensity = clampScalar(approxClosing * 0.42, 0.28, 1.0);
        a.jostleImpulse = Math.max(a.jostleImpulse, clampScalar(clashIntensity * shareA * 2.15, 0.24, 1.0));
        b.jostleImpulse = Math.max(b.jostleImpulse, clampScalar(clashIntensity * shareB * 2.15, 0.24, 1.0));

        // Unified Strength Factor physical duel advantage (Strength + Mass + Balance + Stamina)
        const liveA = readLiveSkillsZeroGC(a);
        const liveB = readLiveSkillsZeroGC(b);
        const powA = _combatPower[iA] * (1.0 + a.shielding * 0.16);
        const powB = _combatPower[iB] * (1.0 + b.shielding * 0.16);
        const strAdv = computeStrengthDuelAdvantage(powA, powB); // + favors A, - favors B

        // Shoulder & forearm push-off duel with clear Strength + Balance asymmetry
        const angAtoB = Math.atan2(nz, nx);
        const angBtoA = Math.atan2(-nz, -nx);
        const relA = Math.sin(angAtoB - a.pelvisYaw);
        const relB = Math.sin(angBtoA - b.pelvisYaw);
        const sideA: -1 | 1 = relA >= 0 ? 1 : -1;
        const sideB: -1 | 1 = relB >= 0 ? 1 : -1;
        a.shieldArmSide = sideA;
        b.shieldArmSide = sideB;

        const realRtDuel = getOrCreateRealismRuntime(state);
        const duelSlotA = getPlayerSlot(a);
        const duelSlotB = getPlayerSlot(b);
        const isParallelShoulderDuel = cKind === 1;
        const duelCoverModeA =
          a.pos.y > 0.20
            ? ArmCoverMode.AERIAL_BOX_OUT
            : isParallelShoulderDuel
              ? ArmCoverMode.SHOULDER_LEAN_SEAL
              : a.shielding > 0.22
                ? ArmCoverMode.SHIELD_HIP_SEAL
                : ArmCoverMode.FOREARM_FEND_DRIVE;
        const duelCoverModeB =
          b.pos.y > 0.20
            ? ArmCoverMode.AERIAL_BOX_OUT
            : isParallelShoulderDuel
              ? ArmCoverMode.SHOULDER_LEAN_SEAL
              : b.shielding > 0.22
                ? ArmCoverMode.SHIELD_HIP_SEAL
                : ArmCoverMode.FOREARM_FEND_DRIVE;
        setArmCoverIntentZeroGC(realRtDuel, duelSlotA, duelCoverModeA, sideA, clampScalar(0.48 + clashIntensity * 0.50, 0.38, 0.96), 0.22, angAtoB, postD);
        setArmCoverIntentZeroGC(realRtDuel, duelSlotB, duelCoverModeB, sideB, clampScalar(0.48 + clashIntensity * 0.50, 0.38, 0.96), 0.22, angBtoA, postD);

        if (a.pushOffTimer <= 0.04) {
          a.pushOffTimer = isParallelShoulderDuel ? 0.26 : 0.34;
          a.pushOffStrength = clampScalar(0.56 + strAdv * 1.35, 0.28, 1.0);
        }
        if (b.pushOffTimer <= 0.04) {
          b.pushOffTimer = isParallelShoulderDuel ? 0.26 : 0.34;
          b.pushOffStrength = clampScalar(0.56 - strAdv * 1.35, 0.28, 1.0);
        }

        // Smooth dt-scaled viscoelastic physical barge momentum transfer & skill-governed balance/agility recovery
        if (a.slideTimer <= 0 && b.slideTimer <= 0) {
          const dtStepScale = clampScalar(dt * 52.0, 0.38, 0.92);
          const bargeBonus = cKind === 1 ? 1.24 : cKind === 2 ? 1.14 : 1.04;
          const closingScale = clampScalar(0.72 + approxClosing * 0.28, 0.72, 1.48);
          if (Math.abs(strAdv) > 0.020) {
            const rawPush = clampScalar(Math.abs(strAdv) * 4.85 * bargeBonus * closingScale, 0.36, 2.55);
            const pushKick = rawPush * dtStepScale;
            if (strAdv > 0) {
              if (pInvVelB > 0) {
                // High Balance + Agility defender/carrier resists knockdown and rolls tangentially off the shoulder bump!
                const balResistB = clampScalar(0.72 + liveB.effBalanceNorm * 0.42, 0.72, 1.22);
                const slipAbilityB = clampScalar((liveB.effBalanceNorm * 0.55 + liveB.effAgilityNorm * 0.45 - 0.55) * 0.85, 0, 0.38);
                const effPushB = pushKick / balResistB;
                b.vel.x += nx * effPushB;
                b.vel.z += nz * effPushB;
                if (slipAbilityB > 0.04 && isParallelShoulderDuel && b.balance > 0.52) {
                  const fwdBT = b.vel.x * tx + b.vel.z * tz;
                  const slipSignB = fwdBT >= 0 ? 1 : -1;
                  b.vel.x += tx * slipSignB * effPushB * slipAbilityB * 0.85;
                  b.vel.z += tz * slipSignB * effPushB * slipAbilityB * 0.85;
                }
                b.balance = Math.max(0.32, b.balance - (effPushB * 0.088) / balResistB);
                b.jostleImpulse = Math.max(b.jostleImpulse, clampScalar((rawPush * 0.38) / balResistB, 0.22, 0.88));
                injectCoMPerturbation(b, (nx * effPushB * 0.32) / balResistB, (nz * effPushB * 0.32) / balResistB);
                const stumbleAdvThreshB = 0.085 + Math.max(0, liveB.effBalanceNorm - 0.55) * 0.10;
                if (strAdv > stumbleAdvThreshB && approxClosing > 1.05) {
                  const recScaleB = clampScalar(1.16 - liveB.effBalanceNorm * 0.36, 0.74, 1.18);
                  b.stumbleTimer = Math.max(
                    b.stumbleTimer,
                    clampScalar((0.18 + strAdv * 0.80 + approxClosing * 0.04) * recScaleB, 0.14, 0.44)
                  );
                }
              }
            } else if (pInvVelA > 0) {
              const balResistA = clampScalar(0.72 + liveA.effBalanceNorm * 0.42, 0.72, 1.22);
              const slipAbilityA = clampScalar((liveA.effBalanceNorm * 0.55 + liveA.effAgilityNorm * 0.45 - 0.55) * 0.85, 0, 0.38);
              const effPushA = pushKick / balResistA;
              a.vel.x -= nx * effPushA;
              a.vel.z -= nz * effPushA;
              if (slipAbilityA > 0.04 && isParallelShoulderDuel && a.balance > 0.52) {
                const fwdAT = a.vel.x * tx + a.vel.z * tz;
                const slipSignA = fwdAT >= 0 ? 1 : -1;
                a.vel.x += tx * slipSignA * effPushA * slipAbilityA * 0.85;
                a.vel.z += tz * slipSignA * effPushA * slipAbilityA * 0.85;
              }
              a.balance = Math.max(0.32, a.balance - (effPushA * 0.088) / balResistA);
              a.jostleImpulse = Math.max(a.jostleImpulse, clampScalar((rawPush * 0.38) / balResistA, 0.22, 0.88));
              injectCoMPerturbation(a, (-nx * effPushA * 0.32) / balResistA, (-nz * effPushA * 0.32) / balResistA);
              const stumbleAdvThreshA = 0.085 + Math.max(0, liveA.effBalanceNorm - 0.55) * 0.10;
              if (-strAdv > stumbleAdvThreshA && approxClosing > 1.05) {
                const recScaleA = clampScalar(1.16 - liveA.effBalanceNorm * 0.36, 0.74, 1.18);
                a.stumbleTimer = Math.max(
                  a.stumbleTimer,
                  clampScalar((0.18 + -strAdv * 0.80 + approxClosing * 0.04) * recScaleA, 0.14, 0.44)
                );
              }
            }
          } else if (approxClosing > 0.95) {
            // Evenly matched impact: smooth viscoelastic pushback while maintaining stride flow
            const symBounce = clampScalar(approxClosing * 0.24 * bargeBonus, 0.18, 0.68) * dtStepScale;
            a.vel.x -= nx * symBounce * shareA;
            a.vel.z -= nz * symBounce * shareA;
            b.vel.x += nx * symBounce * shareB;
            b.vel.z += nz * symBounce * shareB;
          }
        }

        if (liveA.bargeDrainOpponent > 0 && (a.id === ball.ownerId || a.shielding > 0.2)) {
          b.anaerobicBuffer = Math.max(0, b.anaerobicBuffer - 0.04 * liveA.bargeDrainOpponent);
          injectCoMPerturbation(b, nx * 0.24 * liveA.bargeDrainOpponent, nz * 0.24 * liveA.bargeDrainOpponent);
          if (liveA.counterLeverageActive > 0 && approxClosing > 1.4) {
            b.vel.x += tx * 1.35;
            b.vel.z += tz * 1.35;
            b.stumbleTimer = Math.max(b.stumbleTimer, 0.22);
          }
        }
        if (liveB.bargeDrainOpponent > 0 && (b.id === ball.ownerId || b.shielding > 0.2)) {
          a.anaerobicBuffer = Math.max(0, a.anaerobicBuffer - 0.04 * liveB.bargeDrainOpponent);
          injectCoMPerturbation(a, -nx * 0.24 * liveB.bargeDrainOpponent, -nz * 0.24 * liveB.bargeDrainOpponent);
          if (liveB.counterLeverageActive > 0 && approxClosing > 1.4) {
            a.vel.x -= tx * 1.35;
            a.vel.z -= tz * 1.35;
            a.stumbleTimer = Math.max(a.stumbleTimer, 0.22);
          }
        }

        // Elastic High-Impact Jostle: rigid-core shoulder brace, contact spark & rapid stride recovery
        const realRt = getOrCreateRealismRuntime(state);
        const slotA = getPlayerSlot(a);
        const slotB = getPlayerSlot(b);
        realRt.jostleBraceTimer[slotA] = Math.max(realRt.jostleBraceTimer[slotA], 0.32);
        realRt.jostleBraceTimer[slotB] = Math.max(realRt.jostleBraceTimer[slotB], 0.32);

        if (approxClosing > 1.25) {
          pushVfxEventZeroGC(
            realRt,
            VfxKind.SPARK,
            manifolds.px[m],
            Math.max(0.85, manifolds.py[m]),
            manifolds.pz[m],
            (b.vel.x - a.vel.x) * 0.25,
            1.2,
            (b.vel.z - a.vel.z) * 0.25,
            clampScalar(approxClosing * 0.28, 0.45, 1.0)
          );
        }

        if (approxClosing > 1.55) {
          const crossA = Math.cos(a.pelvisYaw) * (-nz) - Math.sin(a.pelvisYaw) * (-nx);
          const crossB = Math.cos(b.pelvisYaw) * nz - Math.sin(b.pelvisYaw) * nx;
          const recoilSignA = crossA >= 0 ? 1 : -1;
          const recoilSignB = crossB >= 0 ? 1 : -1;
          a.torsoYawVel = clampScalar(
            a.torsoYawVel + recoilSignA * approxClosing * shareA * 1.05,
            -8.5,
            8.5
          );
          b.torsoYawVel = clampScalar(
            b.torsoYawVel + recoilSignB * approxClosing * shareB * 1.05,
            -8.5,
            8.5
          );
          pushKineticPitchEventZeroGC(
            realRt,
            KineticPitchVfxKind.SHOCK_RING,
            manifolds.px[m],
            manifolds.pz[m],
            Math.atan2(nz, nx),
            0.84,
            0.28,
            0xfbbf24
          );
          if (sounds && approxClosing > 1.75) {
            sounds.bodyThud = true;
          }
        }

        // Law-12 Extended Foul Candidates (archived during live play while foulsArchived is active)
        if (!areLiveFoulsArchived(state)) {
          const vAIntoB = a.vel.x * nx + a.vel.z * nz;
          const vBIntoA = -(b.vel.x * nx + b.vel.z * nz);
          const aggressor = vBIntoA > vAIntoB ? b : a;
          const victim = aggressor === b ? a : b;

          const toVx = victim.pos.x - aggressor.pos.x;
          const toVz = victim.pos.z - aggressor.pos.z;
          const toVLen = Math.hypot(toVx, toVz) || 1;
          const behindDot =
            (toVx / toVLen) * Math.cos(victim.facing) +
            (toVz / toVLen) * Math.sin(victim.facing);
          const distToBall = Math.hypot(
            victim.pos.x - ball.pos.x,
            victim.pos.z - ball.pos.z
          );

          if (victim.pos.y > 0.35 && aggressor.pos.y < 0.12 && approxClosing > 2.4) {
            _foulScratch.aggressorId = aggressor.id;
            _foulScratch.victimId = victim.id;
            _foulScratch.kind = 'AERIAL_UNDERCUT';
            _foulScratch.closingSpeed = approxClosing;
            _foulScratch.behindDot = behindDot;
            _foulScratch.distToBall = distToBall;
            _foulScratch.tImpact = 0.25;
            evaluateBodyCollisionFoul(state, _foulScratch);
          } else if (victim.role === PlayerRole.GK && approxClosing > 2.8) {
            const gkOwnGoalX = (victim.team === TeamSide.HOME ? -1 : 1) * PITCH_HALF_L;
            if (Math.abs(victim.pos.x - gkOwnGoalX) < PENALTY_BOX_DEPTH && Math.abs(victim.pos.z) < PENALTY_BOX_WIDTH * 0.5) {
              _foulScratch.aggressorId = aggressor.id;
              _foulScratch.victimId = victim.id;
              _foulScratch.kind = 'GK_BOX_CHARGE';
              _foulScratch.closingSpeed = approxClosing;
              _foulScratch.behindDot = behindDot;
              _foulScratch.distToBall = distToBall;
              _foulScratch.tImpact = 0.25;
              evaluateBodyCollisionFoul(state, _foulScratch);
            }
          } else if (approxClosing > 3.5 && behindDot > 0.65 && distToBall > 2.2) {
            _foulScratch.aggressorId = aggressor.id;
            _foulScratch.victimId = victim.id;
            _foulScratch.kind = 'BEHIND_BARGE';
            _foulScratch.closingSpeed = approxClosing;
            _foulScratch.behindDot = behindDot;
            _foulScratch.distToBall = distToBall;
            _foulScratch.tImpact = 0.25;
            evaluateBodyCollisionFoul(state, _foulScratch);
          }
        }
      } else if (approxClosing > 0.80) {
        // Same-team physical shoulder slide so teammates peel apart smoothly without abrupt velocity kicks
        const dtStepScale = clampScalar(dt * 18.0, 0.14, 0.52);
        const mateBounce = clampScalar(approxClosing * 0.22, 0.16, 0.58) * dtStepScale;
        a.vel.x -= nx * mateBounce * shareA;
        a.vel.z -= nz * mateBounce * shareA;
        b.vel.x += nx * mateBounce * shareB;
        b.vel.z += nz * mateBounce * shareB;
        a.jostleImpulse = Math.max(a.jostleImpulse, clampScalar(approxClosing * 0.16 * shareA, 0.10, 0.36));
        b.jostleImpulse = Math.max(b.jostleImpulse, clampScalar(approxClosing * 0.16 * shareB, 0.10, 0.36));
      }
    }
  }

  // 5b. Pose-Accurate 3D Arm-Bar / Forearm Rigid-Body Contact Zone (scaled with +10% thicker player width):
  const widthScaleRatio = PLAYER_WIDTH_SCALE / 1.127;
  const armReachMax = 1.66 * widthScaleRatio;
  const armReachMaxSq = armReachMax * armReachMax;
  const closePlayDist = 1.32 * widthScaleRatio;
  const closeJockeyDist = 1.36 * widthScaleRatio;
  const minDistSq = minDist * minDist;
  const safeDt = Math.max(0.004, Math.min(0.05, dt));
  for (let k = 0; k < grid.pairCount; k++) {
    const i = grid.pairA[k];
    const j = grid.pairB[k];
    if (rt.active[i] === 0 || rt.active[j] === 0) continue;
    const a = players[i];
    const b = players[j];
    if (b.team === a.team || a.slideTimer > 0 || b.slideTimer > 0 || a.isHoldingBall || b.isHoldingBall) {
      continue;
    }

    const dx = b.pos.x - a.pos.x;
    const dz = b.pos.z - a.pos.z;
    const dSq = dx * dx + dz * dz;
    if (dSq < 0.09 || dSq > armReachMaxSq) continue;

    const daBallSq =
      (a.pos.x - ball.pos.x) * (a.pos.x - ball.pos.x) +
      (a.pos.z - ball.pos.z) * (a.pos.z - ball.pos.z);
    const dbBallSq =
      (b.pos.x - ball.pos.x) * (b.pos.x - ball.pos.x) +
      (b.pos.z - ball.pos.z) * (b.pos.z - ball.pos.z);
    const pairNearPlay =
      dSq <= closePlayDist * closePlayDist ||
      daBallSq <= 42.25 ||
      dbBallSq <= 42.25 ||
      a.id === ball.ownerId ||
      b.id === ball.ownerId ||
      a.shielding > 0.12 ||
      b.shielding > 0.12 ||
      a.pushOffTimer > 0 ||
      b.pushOffTimer > 0;
    if (!pairNearPlay) continue;

    const aArmIdx = i * CAPSULES_PER_PLAYER + CapsulePartType.ARM_GLOVE;
    const aTorsoIdx = i * CAPSULES_PER_PLAYER + CapsulePartType.TORSO;
    const bArmIdx = j * CAPSULES_PER_PLAYER + CapsulePartType.ARM_GLOVE;
    const bTorsoIdx = j * CAPSULES_PER_PLAYER + CapsulePartType.TORSO;

    // Exact 3D capsule segment-to-segment distance: A's arm-bar vs B's torso & B's arm-bar vs A's torso
    const dSqArmAB = distSqSegmentToSegment3D(
      capsules.ax[aArmIdx],
      capsules.ay[aArmIdx],
      capsules.az[aArmIdx],
      capsules.bx[aArmIdx],
      capsules.by[aArmIdx],
      capsules.bz[aArmIdx],
      capsules.ax[bTorsoIdx],
      capsules.ay[bTorsoIdx],
      capsules.az[bTorsoIdx],
      capsules.bx[bTorsoIdx],
      capsules.by[bTorsoIdx],
      capsules.bz[bTorsoIdx]
    );
    const abMidX = 0.5 * (_segC1x + _segC2x);
    const abMidZ = 0.5 * (_segC1z + _segC2z);
    const armReachSumAB = capsules.radius[aArmIdx] + capsules.radius[bTorsoIdx] + 0.18 * widthScaleRatio;

    const dSqArmBA = distSqSegmentToSegment3D(
      capsules.ax[bArmIdx],
      capsules.ay[bArmIdx],
      capsules.az[bArmIdx],
      capsules.bx[bArmIdx],
      capsules.by[bArmIdx],
      capsules.bz[bArmIdx],
      capsules.ax[aTorsoIdx],
      capsules.ay[aTorsoIdx],
      capsules.az[aTorsoIdx],
      capsules.bx[aTorsoIdx],
      capsules.by[aTorsoIdx],
      capsules.bz[aTorsoIdx]
    );
    const baMidX = 0.5 * (_segC1x + _segC2x);
    const baMidZ = 0.5 * (_segC1z + _segC2z);
    const armReachSumBA = capsules.radius[bArmIdx] + capsules.radius[aTorsoIdx] + 0.18 * widthScaleRatio;

    const hasCapsuleArmHitA = dSqArmAB <= armReachSumAB * armReachSumAB;
    const hasCapsuleArmHitB = dSqArmBA <= armReachSumBA * armReachSumBA;
    const hasCloseJockey =
      dSq <= closeJockeyDist * closeJockeyDist &&
      (daBallSq <= 30.25 || dbBallSq <= 30.25 || a.id === ball.ownerId || b.id === ball.ownerId);
    if (!hasCapsuleArmHitA && !hasCapsuleArmHitB && !hasCloseJockey) continue;

    const d = Math.sqrt(dSq);
    const nx = dx / d;
    const nz = dz / d;

    const angAtoB = Math.atan2(nz, nx);
    const angBtoA = Math.atan2(-nz, -nx);
    const armSideA: -1 | 1 = Math.sin(angAtoB - a.pelvisYaw) >= 0 ? 1 : -1;
    const armSideB: -1 | 1 = Math.sin(angBtoA - b.pelvisYaw) >= 0 ? 1 : -1;
    a.shieldArmSide = armSideA;
    b.shieldArmSide = armSideB;

    const realRtArm = getOrCreateRealismRuntime(state);
    const armSlotA = getPlayerSlot(a);
    const armSlotB = getPlayerSlot(b);
    const isLooseBallContest = ball.ownerId === null && (daBallSq <= 18.0 || dbBallSq <= 18.0);
    const coVelDotArm = a.vel.x * b.vel.x + a.vel.z * b.vel.z;
    const isShoulderRunDuel =
      coVelDotArm > 6.0 &&
      Math.hypot(a.vel.x, a.vel.z) > 3.5 &&
      Math.hypot(b.vel.x, b.vel.z) > 3.5 &&
      Math.abs(nx * Math.cos(a.pelvisYaw) + nz * Math.sin(a.pelvisYaw)) < 0.60;
    // Determine contextual arm mode: loose-ball body screen vs carrier hip seal vs sprint shoulder lean vs defender arm check
    const modeA = isLooseBallContest
      ? ArmCoverMode.LOOSE_BALL_SCREEN
      : a.id === ball.ownerId
        ? a.isSprinting || isShoulderRunDuel
          ? ArmCoverMode.SHOULDER_LEAN_SEAL
          : ArmCoverMode.SHIELD_HIP_SEAL
        : b.id === ball.ownerId
          ? isShoulderRunDuel
            ? ArmCoverMode.SHOULDER_LEAN_SEAL
            : ArmCoverMode.DEF_ARM_CHECK
          : ArmCoverMode.SHOULDER_LEAN_SEAL;
    const modeB = isLooseBallContest
      ? ArmCoverMode.LOOSE_BALL_SCREEN
      : b.id === ball.ownerId
        ? b.isSprinting || isShoulderRunDuel
          ? ArmCoverMode.SHOULDER_LEAN_SEAL
          : ArmCoverMode.SHIELD_HIP_SEAL
        : a.id === ball.ownerId
          ? isShoulderRunDuel
            ? ArmCoverMode.SHOULDER_LEAN_SEAL
            : ArmCoverMode.DEF_ARM_CHECK
          : ArmCoverMode.SHOULDER_LEAN_SEAL;

    // Position leverage bonus when stepping cleanly between the rival and a loose ball!
    let screenLeverageA = 1.0 + a.shielding * 0.20;
    let screenLeverageB = 1.0 + b.shielding * 0.20;
    if (isLooseBallContest) {
      const aToBall = Math.sqrt(daBallSq);
      const bToBall = Math.sqrt(dbBallSq);
      if (aToBall + 0.25 < bToBall) screenLeverageA += 0.14;
      else if (bToBall + 0.25 < aToBall) screenLeverageB += 0.14;
    }

    const powA = _combatPower[i] * screenLeverageA;
    const powB = _combatPower[j] * screenLeverageB;
    const strAdv = computeStrengthDuelAdvantage(powA, powB);
    const prox = clampScalar((armReachMax - d) / (armReachMax - minDist), 0.18, 1.0);

    setArmCoverIntentZeroGC(realRtArm, armSlotA, modeA, armSideA, clampScalar(0.38 + prox * 0.56, 0.30, 0.94), 0.18, angAtoB, d);
    setArmCoverIntentZeroGC(realRtArm, armSlotB, modeB, armSideB, clampScalar(0.38 + prox * 0.56, 0.30, 0.94), 0.18, angBtoA, d);

    if (a.pushOffTimer <= 0.02) {
      a.pushOffTimer = 0.30;
      a.pushOffStrength = clampScalar((0.52 + strAdv * 1.25) * prox, 0.25, 1.0);
    }
    if (b.pushOffTimer <= 0.02) {
      b.pushOffTimer = 0.30;
      b.pushOffStrength = clampScalar((0.52 - strAdv * 1.25) * prox, 0.25, 1.0);
    }

    // Skill-weighted Action-reaction rigid-body arm-bar impulse (N*s) weighted inversely by effective combat mass!
    const capsuleBoost = hasCapsuleArmHitA || hasCapsuleArmHitB ? 1.44 : 1.02;
    const effMassArmA = Math.max(40, a.massKg || 78) * powA;
    const effMassArmB = Math.max(40, b.massKg || 78) * powB;
    const invArmSum = 1.0 / effMassArmA + 1.0 / effMassArmB;
    const armForceN = clampScalar((620.0 + Math.abs(strAdv) * 1820.0) * prox * capsuleBoost, 460, 2240);
    const jArm = armForceN * safeDt;

    // Directional keep-out + action-reaction velocity exchange
    const dvA = jArm / effMassArmA;
    const dvB = jArm / effMassArmB;
    // Stronger athlete holds ground and channels compact forearm leverage cleanly into opponent
    const aHoldShare = clampScalar(0.5 - strAdv * 0.84, 0.08, 0.92);
    const bHoldShare = 1.0 - aHoldShare;

    const armSpdA = Math.hypot(a.vel.x, a.vel.z);
    const armSpdB = Math.hypot(b.vel.x, b.vel.z);
    const aArmCleatPlanted = armSpdA < 0.06 && a.pos.y <= 0.02;
    const bArmCleatPlanted = armSpdB < 0.06 && b.pos.y <= 0.02;

    if (!aArmCleatPlanted) {
      a.vel.x -= nx * dvA * aHoldShare * 1.95;
      a.vel.z -= nz * dvA * aHoldShare * 1.95;
    }
    if (!bArmCleatPlanted) {
      b.vel.x += nx * dvB * bHoldShare * 1.95;
      b.vel.z += nz * dvB * bHoldShare * 1.95;
    }

    // Off-center forearm lever torque twists opponent's upper chest away WITHOUT spinning planted hips!
    const cX = hasCapsuleArmHitA ? abMidX : hasCapsuleArmHitB ? baMidX : 0.5 * (a.pos.x + b.pos.x);
    const cZ = hasCapsuleArmHitA ? abMidZ : hasCapsuleArmHitB ? baMidZ : 0.5 * (a.pos.z + b.pos.z);
    const rArmAx = cX - a.pos.x;
    const rArmAz = cZ - a.pos.z;
    const rArmBx = cX - b.pos.x;
    const rArmBz = cZ - b.pos.z;
    const jBx = nx * jArm * bHoldShare * 1.75;
    const jBz = nz * jArm * bHoldShare * 1.75;
    const jAx = -nx * jArm * aHoldShare * 1.75;
    const jAz = -nz * jArm * aHoldShare * 1.75;
    const iyyA = computeAthleteYawInertiaIyy(a.massKg, PLAYER_WIDTH_SCALE);
    const iyyB = computeAthleteYawInertiaIyy(b.massKg, PLAYER_WIDTH_SCALE);
    const tauArmA = rArmAx * jAz - rArmAz * jAx;
    const tauArmB = rArmBx * jBz - rArmBz * jBx;
    a.torsoYawVel = clampScalar(a.torsoYawVel + (tauArmA / iyyA) * 0.45, -7.2, 7.2);
    b.torsoYawVel = clampScalar(b.torsoYawVel + (tauArmB / iyyB) * 0.45, -7.2, 7.2);

    // Balance drain & CoM jostle modulated by both Strength advantage AND Balance skill resilience
    const liveArmA = readLiveSkillsZeroGC(a);
    const liveArmB = readLiveSkillsZeroGC(b);
    const relClosing = -(b.vel.x - a.vel.x) * nx - (b.vel.z - a.vel.z) * nz;
    const effectiveArmHit = jArm * invArmSum;
    if (strAdv >= 0) {
      const balResB = clampScalar(0.76 + liveArmB.effBalanceNorm * 0.40, 0.76, 1.22);
      b.balance = Math.max(0.34, b.balance - (effectiveArmHit * (0.16 + strAdv * 0.38)) / balResB);
      if (relClosing > 0.25 && prox > 0.42) {
        b.jostleImpulse = Math.max(b.jostleImpulse, clampScalar((0.24 + strAdv * 0.68) / balResB, 0.22, 0.72));
      }
    } else {
      const balResA = clampScalar(0.76 + liveArmA.effBalanceNorm * 0.40, 0.76, 1.22);
      a.balance = Math.max(0.34, a.balance - (effectiveArmHit * (0.16 + -strAdv * 0.38)) / balResA);
      if (relClosing > 0.25 && prox > 0.42) {
        a.jostleImpulse = Math.max(a.jostleImpulse, clampScalar((0.24 + -strAdv * 0.68) / balResA, 0.22, 0.72));
      }
    }
  }

  // 5c. Sustained Contact & Entanglement Breaker (resolves BOTH sprint duels and low-speed off-ball chest-to-chest locks)
  const realRt = getOrCreateRealismRuntime(state);
  const contactLockMaxDist = 1.62;
  const contactLockMaxDistSq = contactLockMaxDist * contactLockMaxDist;
  for (let i = 0; i < count; i++) {
    _closestSprintOppIdx[i] = -1;
    _closestSprintOppDistSq[i] = contactLockMaxDistSq;
  }
  for (let k = 0; k < grid.pairCount; k++) {
    const i = grid.pairA[k];
    const j = grid.pairB[k];
    if (rt.active[i] === 0 || rt.active[j] === 0) continue;
    const a = players[i];
    const b = players[j];
    if (a.team === b.team || a.slideTimer > 0 || b.slideTimer > 0 || a.isHoldingBall || b.isHoldingBall) {
      continue;
    }
    const dx = b.pos.x - a.pos.x;
    const dz = b.pos.z - a.pos.z;
    const dSq = dx * dx + dz * dz;
    if (dSq > contactLockMaxDistSq) continue;
    const spdA = Math.hypot(a.vel.x, a.vel.z);
    const spdB = Math.hypot(b.vel.x, b.vel.z);
    const isOffBallTangle =
      a.id !== ball.ownerId && b.id !== ball.ownerId && dSq <= 1.38 * 1.38;
    if ((spdB >= 2.0 || isOffBallTangle) && dSq <= _closestSprintOppDistSq[i]) {
      _closestSprintOppDistSq[i] = dSq;
      _closestSprintOppIdx[i] = j;
    }
    if ((spdA >= 2.0 || isOffBallTangle) && dSq <= _closestSprintOppDistSq[j]) {
      _closestSprintOppDistSq[j] = dSq;
      _closestSprintOppIdx[j] = i;
    }
  }

  for (let i = 0; i < count; i++) {
    const a = players[i];
    const slotA = getPlayerSlot(a);
    if (
      rt.active[i] === 0 ||
      a.slideTimer > 0 ||
      a.isHoldingBall ||
      a.stumbleTimer > 0.1
    ) {
      realRt.sprintDuelContactTimer[slotA] = Math.max(0, realRt.sprintDuelContactTimer[slotA] - safeDt * 3.0);
      if (realRt.sprintDuelContactTimer[slotA] === 0) realRt.sprintDuelRivalSlot[slotA] = -1;
      continue;
    }

    const closestOppIdx = _closestSprintOppIdx[i];
    if (closestOppIdx < 0) {
      realRt.sprintDuelContactTimer[slotA] = Math.max(0, realRt.sprintDuelContactTimer[slotA] - safeDt * 2.8);
      if (realRt.sprintDuelContactTimer[slotA] === 0) realRt.sprintDuelRivalSlot[slotA] = -1;
      continue;
    }

    const b = players[closestOppIdx];
    const spdA = Math.hypot(a.vel.x, a.vel.z);
    const spdB = Math.hypot(b.vel.x, b.vel.z);
    const involvesBall = a.id === ball.ownerId || b.id === ball.ownerId || Math.hypot(a.pos.x - ball.pos.x, a.pos.z - ball.pos.z) < 4.0;
    const isOffBallLock =
      !involvesBall &&
      _closestSprintOppDistSq[i] <= 1.38 * 1.38 &&
      (spdA >= 0.12 || spdB >= 0.12);
    if (spdA < 2.2 && !isOffBallLock) {
      realRt.sprintDuelContactTimer[slotA] = Math.max(0, realRt.sprintDuelContactTimer[slotA] - safeDt * 2.5);
      if (realRt.sprintDuelContactTimer[slotA] === 0) realRt.sprintDuelRivalSlot[slotA] = -1;
      continue;
    }

    const slotB = getPlayerSlot(b);
    if (realRt.sprintDuelRivalSlot[slotA] === slotB) {
      realRt.sprintDuelContactTimer[slotA] += safeDt;
    } else {
      realRt.sprintDuelRivalSlot[slotA] = slotB;
      realRt.sprintDuelContactTimer[slotA] = safeDt;
    }

    const powA = _combatPower[i] * (1.0 + a.shielding * 0.16);
    const powB = _combatPower[closestOppIdx] * (1.0 + b.shielding * 0.16);
    const strDiff = Math.abs(computeStrengthDuelAdvantage(powA, powB));
    const duelResolveThreshold = isOffBallLock
      ? 0.24
      : clampScalar((involvesBall ? 0.28 : 0.36) - strDiff * 0.14, 0.22, 0.44);

    if (realRt.sprintDuelContactTimer[slotA] >= duelResolveThreshold) {
      if (isOffBallLock) {
        // Off-ball opponents smoothly slip tangentially around one another instead of locking chest-to-chest
        const dxAB = b.pos.x - a.pos.x;
        const dzAB = b.pos.z - a.pos.z;
        const dAB = Math.hypot(dxAB, dzAB) || 1;
        const nX = dxAB / dAB;
        const nZ = dzAB / dAB;
        const slipSign = ((a.index + b.index) & 1) === 0 ? 1 : -1;
        const tX = -nZ * slipSign;
        const tZ = nX * slipSign;
        a.vel.x += tX * 2.2 - nX * 0.85;
        a.vel.z += tZ * 2.2 - nZ * 0.85;
        b.vel.x -= tX * 2.2 - nX * 0.85;
        b.vel.z -= tZ * 2.2 - nZ * 0.85;
        a.pos.x = clampScalar(a.pos.x + (tX * 0.16 - nX * 0.18), -PITCH_HALF_L - 1.5, PITCH_HALF_L + 1.5);
        a.pos.z = clampScalar(a.pos.z + (tZ * 0.16 - nZ * 0.18), -PITCH_HALF_W - 1.5, PITCH_HALF_W + 1.5);
        b.pos.x = clampScalar(b.pos.x - (tX * 0.16 - nX * 0.18), -PITCH_HALF_L - 1.5, PITCH_HALF_L + 1.5);
        b.pos.z = clampScalar(b.pos.z - (tZ * 0.16 - nZ * 0.18), -PITCH_HALF_W - 1.5, PITCH_HALF_W + 1.5);
        realRt.sprintDuelContactTimer[slotA] = 0;
        realRt.sprintDuelContactTimer[slotB] = 0;
        realRt.sprintDuelRivalSlot[slotA] = -1;
        realRt.sprintDuelRivalSlot[slotB] = -1;
        continue;
      }
      const strAdvAB = computeStrengthDuelAdvantage(powA, powB);
      const aHasBall = a.id === ball.ownerId;
      const bHasBall = b.id === ball.ownerId;
      const aWins =
        aHasBall
          ? strAdvAB >= -0.06
          : bHasBall
            ? strAdvAB > 0.06
            : strAdvAB + (spdA - spdB) * 0.04 >= 0;

      const winner = aWins ? a : b;
      const loser = aWins ? b : a;
      const dxWL = loser.pos.x - winner.pos.x;
      const dzWL = loser.pos.z - winner.pos.z;
      const dWL = Math.hypot(dxWL, dzWL) || 1;
      const sepX = dxWL / dWL;
      const sepZ = dzWL / dWL;

      // Clean decisive shoulder barge separation + winner pace burst so both break clear smoothly and keep moving
      const bargeImpulse = clampScalar(2.85 + Math.abs(strAdvAB) * 2.95, 2.85, 4.65);
      loser.vel.x += sepX * bargeImpulse;
      loser.vel.z += sepZ * bargeImpulse;
      loser.pos.x = clampScalar(loser.pos.x + sepX * 0.34, -PITCH_HALF_L - 1.5, PITCH_HALF_L + 1.5);
      loser.pos.z = clampScalar(loser.pos.z + sepZ * 0.34, -PITCH_HALF_W - 1.5, PITCH_HALF_W + 1.5);
      loser.stumbleTimer = Math.max(loser.stumbleTimer, 0.32);
      loser.jostleImpulse = Math.max(loser.jostleImpulse, 0.68);
      loser.balance = Math.max(0.36, loser.balance - 0.16);
      injectCoMPerturbation(loser, sepX * 0.48, sepZ * 0.48);

      const wSpd = Math.hypot(winner.vel.x, winner.vel.z) || 1;
      const wDirX = winner.vel.x / wSpd;
      const wDirZ = winner.vel.z / wSpd;
      winner.vel.x += wDirX * 0.95 - sepX * 0.38;
      winner.vel.z += wDirZ * 0.95 - sepZ * 0.38;
      winner.pushOffTimer = 0.32;
      winner.pushOffStrength = clampScalar(0.65 + Math.abs(strAdvAB) * 0.65, 0.60, 1.0);

      // If defending challenger won the strength duel decisively, dispossess cleanly; slight marginal rubs never drop possession
      if (loser.id === ball.ownerId && ball.stealImmunityTimer <= 0) {
        if (Math.abs(strAdvAB) > 0.24) {
          ball.ownerId = winner.id;
          ball.lastTouchTeam = winner.team;
          ball.lastTouchPlayerId = winner.id;
          ball.stealImmunityTimer = 0.24;
          winner.trapTimer = 0.05;
          loser.tackleCooldown = Math.max(loser.tackleCooldown, 0.30);
        } else if (Math.abs(strAdvAB) > 0.16 && winner.balance > 0.72) {
          ball.ownerId = null;
          ball.lastTouchTeam = winner.team;
          ball.lastTouchPlayerId = winner.id;
          ball.stealImmunityTimer = 0.20;
          ball.vel.x = winner.vel.x * 1.18 + sepX * -0.4;
          ball.vel.z = winner.vel.z * 1.18 + sepZ * -0.4;
          ball.vel.y = 0.35;
          loser.tackleCooldown = Math.max(loser.tackleCooldown, 0.30);
        }
      }

      if (sounds) sounds.bodyThud = true;
      pushVfxEventZeroGC(
        realRt,
        VfxKind.BURST,
        0.5 * (winner.pos.x + loser.pos.x),
        0.85,
        0.5 * (winner.pos.z + loser.pos.z),
        sepX * 2.2,
        1.4,
        sepZ * 2.2,
        0.65
      );
      realRt.sprintDuelContactTimer[slotA] = 0;
      realRt.sprintDuelContactTimer[slotB] = 0;
      realRt.sprintDuelRivalSlot[slotA] = -1;
      realRt.sprintDuelRivalSlot[slotB] = -1;
    }
  }

  // 5C. Realistic Defender Arm-Reach Check & Carrier Slowdown (non-exaggerated, skill-governed):
  // When a chasing/closing defender catches up within realistic human arm reach (0.64m..1.52m)
  // alongside or slightly trailing the moving ball carrier, they extend their near arm onto the
  // carrier's torso/shoulder to check their momentum — modulated by strength, balance, mass & stamina.
  let carrierIdx = -1;
  if (ball.ownerId !== null) {
    for (let i = 0; i < count; i++) {
      if (players[i].id === ball.ownerId) {
        carrierIdx = i;
        break;
      }
    }
  }
  if (carrierIdx >= 0 && rt.active[carrierIdx] === 1) {
    const carrier = players[carrierIdx];
    const cSpd = Math.hypot(carrier.vel.x, carrier.vel.z);
    if (
      !carrier.isHoldingBall &&
      carrier.role !== PlayerRole.GK &&
      carrier.slideTimer <= 0 &&
      cSpd > 1.35
    ) {
      const cDirX = carrier.vel.x / cSpd;
      const cDirZ = carrier.vel.z / cSpd;
      const carrierPow = _combatPower[carrierIdx] * (1.0 + carrier.shielding * 0.14);
      const carrierBal = clampScalar(carrier.balance, 0.35, 1.0);

      for (let i = 0; i < count; i++) {
        if (i === carrierIdx || rt.active[i] === 0) continue;
        const def = players[i];
        if (
          def.team === carrier.team ||
          def.role === PlayerRole.GK ||
          def.slideTimer > 0 ||
          def.stumbleTimer > 0.10 ||
          def.pos.y > 0.25
        ) {
          continue;
        }
        const dxDC = carrier.pos.x - def.pos.x;
        const dzDC = carrier.pos.z - def.pos.z;
        const distDC = Math.hypot(dxDC, dzDC);
        const defReachMax = clampScalar(1.56 * ((def.heightM || 1.82) / 1.82) * (PLAYER_HEIGHT_SCALE / 1.41), 1.56, 2.24);
        if (distDC < 0.62 || distDC > defReachMax) continue;

        const dirDCx = dxDC / distDC;
        const dirDCz = dzDC / distDC;
        const defFwdX = Math.cos(def.pelvisYaw);
        const defFwdZ = Math.sin(def.pelvisYaw);
        const facingCarrierDot = dirDCx * defFwdX + dirDCz * defFwdZ;
        // Defender must be facing/angling toward or beside the carrier (cannot reach behind their own back)
        if (facingCarrierDot < -0.25) continue;

        const dSpd = Math.hypot(def.vel.x, def.vel.z);
        // Must actually be moving with/closing on the carrier rather than standing flat-footed
        if (dSpd < cSpd * 0.42 && distDC > 1.15) continue;

        const defSlot = getPlayerSlot(def);
        const prox01 = clampScalar(1.0 - (distDC - 0.64) / Math.max(0.25, defReachMax - 0.64), 0.22, 1.0);
        const defPow = _combatPower[i];
        const liveCarrierCheck = readLiveSkillsZeroGC(carrier);
        const duelAdv = computeStrengthDuelAdvantage(defPow, carrierPow);
        // Realistic skill-governed arm check slowdown: ~8%..24% longitudinal drag depending on strength, balance, agility & proximity
        const strengthScale = clampScalar(0.96 + duelAdv * 1.25, 0.56, 1.48);
        const balanceSlipResist = clampScalar(
          1.18 - carrierBal * 0.24 - liveCarrierCheck.effBalanceNorm * 0.16 - liveCarrierCheck.effAgilityNorm * 0.10,
          0.66,
          1.12
        );
        const dragRate = clampScalar(0.86 + prox01 * 1.28 * strengthScale * balanceSlipResist, 0.52, 2.38);
        const dragFactor = Math.exp(-dragRate * safeDt);

        // Apply realistic longitudinal check so a defender who catches up genuinely disrupts the dribbler's surge
        const vFwd = carrier.vel.x * cDirX + carrier.vel.z * cDirZ;
        const vLat = -carrier.vel.x * cDirZ + carrier.vel.z * cDirX;
        const nextFwd = Math.max(cSpd * 0.64, vFwd * dragFactor);
        carrier.vel.x = cDirX * nextFwd - cDirZ * vLat;
        carrier.vel.z = cDirZ * nextFwd + cDirX * vLat;

        // Subtle CoM tug & balance wear proportional to strength advantage (reduced for high-balance carriers)
        const tugMag = clampScalar(0.08 * prox01 * strengthScale * balanceSlipResist, 0.025, 0.14);
        injectCoMPerturbation(carrier, -cDirX * tugMag * safeDt * 18.0, -cDirZ * tugMag * safeDt * 18.0);
        const armCheckDrain = 0.048 * prox01 * strengthScale * balanceSlipResist * safeDt;
        if (carrier.balance > 0.42) {
          carrier.balance = Math.max(0.42, carrier.balance - armCheckDrain);
        }
        def.stamina = Math.max(4, def.stamina - 0.35 * prox01 * safeDt);

        // Determine near arm side (+1 right arm, -1 left arm in right-handed Y-up pitch frame)
        const rightX = -defFwdZ;
        const rightZ = defFwdX;
        const sideDot = dirDCx * rightX + dirDCz * rightZ;
        const defArmSide: -1 | 1 = sideDot >= 0 ? 1 : -1;
        realRt.defArmCheckSide22[defSlot] = defArmSide;
        const targetInt = clampScalar(0.35 + prox01 * 0.65, 0.30, 1.0);
        realRt.defArmCheckIntensity22[defSlot] = Math.max(
          realRt.defArmCheckIntensity22[defSlot],
          targetInt
        );
        const defToCarrierAng = Math.atan2(dzDC, dxDC);
        setArmCoverIntentZeroGC(realRt, defSlot, ArmCoverMode.DEF_ARM_CHECK, defArmSide, targetInt, 0.16, defToCarrierAng, distDC);
      }
    }
  }

  rt.lastMaxPenetration = maxResidualPen;

  // 6. Corner-flag contacts & Player-vs-Goalpost/Net containment
  resolvePlayerCornerFlagContacts(players, rt);
  resolvePlayerGoalFrameCollisions(state);

  // 7. Finite-value safety guard across all active players
  for (let i = 0; i < count; i++) {
    const p = players[i];
    if (!Number.isFinite(p.pos.x)) p.pos.x = 0;
    if (!Number.isFinite(p.pos.y)) p.pos.y = 0;
    if (!Number.isFinite(p.pos.z)) p.pos.z = 0;
    if (!Number.isFinite(p.vel.x)) p.vel.x = 0;
    if (!Number.isFinite(p.vel.z)) p.vel.z = 0;
    if (!Number.isFinite(p.pelvisYawVel)) p.pelvisYawVel = 0;
    if (!Number.isFinite(p.torsoYawVel)) p.torsoYawVel = 0;
  }

  const tEnd =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : 0;

  rt.telemetry.activeManifolds = manifolds.count;
  rt.telemetry.maxPenetrationMm = maxResidualPen * 1000.0;
  rt.telemetry.pgsIterations = iters;
  rt.telemetry.peakImpulseNs = peakImpulseNs;
  rt.telemetry.solverTimeMs = Math.max(0, tEnd - tStart);

  return manifolds.count;
}

export function stepCollisionAndRigidBodyWorld(
  state: MatchEngineState,
  dt: number
): void {
  runUnifiedRigidBodySolver(state, dt, false);
}

export function resolvePlayerCollisionsMaster(
  state: MatchEngineState,
  dt: number
): number {
  return runUnifiedRigidBodySolver(state, dt, true);
}

/**
 * Player-vs-goalpost cylindrical collision & exterior/back net containment.
 */
export function resolvePlayerGoalFrameCollisions(state: MatchEngineState): void {
  const { players } = state;
  const minPostDist = PLAYER_RADIUS + GOALPOST_RADIUS;

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (isPlayerSentOff(state, p.id) || Math.abs(p.pos.z) > PITCH_HALF_W + 1.8) {
      continue;
    }

    for (let s = -1; s <= 1; s += 2) {
      const gx = s * (PITCH_HALF_L - GOALPOST_RADIUS);
      if (Math.abs(p.pos.x - gx) > GOAL_DEPTH + minPostDist + 0.6) continue;

      for (let zSign = -1; zSign <= 1; zSign += 2) {
        const gz = zSign * (GOAL_HALF_W + GOALPOST_RADIUS);
        const dx = p.pos.x - gx;
        const dz = p.pos.z - gz;
        const d = Math.hypot(dx, dz);
        if (d < minPostDist) {
          const nx = d > 1e-5 ? dx / d : -s;
          const nz = d > 1e-5 ? dz / d : zSign;
          p.pos.x = gx + nx * minPostDist;
          p.pos.z = gz + nz * minPostDist;
          const vn = p.vel.x * nx + p.vel.z * nz;
          if (vn < 0) {
            p.vel.x -= 1.15 * vn * nx;
            p.vel.z -= 1.15 * vn * nz;
          }
        }
      }

      const netHalfW = GOAL_HALF_W + GOALPOST_RADIUS;
      const behindGoalLine = p.pos.x * s > PITCH_HALF_L;
      if (behindGoalLine) {
        const maxBackX = PITCH_HALF_L + GOAL_DEPTH - PLAYER_RADIUS;
        if (Math.abs(p.pos.z) < netHalfW && p.pos.x * s > maxBackX) {
          p.pos.x = s * maxBackX;
          if (p.vel.x * s > 0) p.vel.x = 0;
        } else if (
          p.pos.x * s < PITCH_HALF_L + GOAL_DEPTH + PLAYER_RADIUS &&
          Math.abs(p.pos.z) >= netHalfW - PLAYER_RADIUS &&
          Math.abs(p.pos.z) < netHalfW + PLAYER_RADIUS
        ) {
          const sideSign = p.pos.z >= 0 ? 1 : -1;
          const isOutside = Math.abs(p.pos.z) > netHalfW;
          p.pos.z = sideSign * (netHalfW + (isOutside ? PLAYER_RADIUS : -PLAYER_RADIUS));
          if ((isOutside && p.vel.z * sideSign < 0) || (!isOutside && p.vel.z * sideSign > 0)) {
            p.vel.z = 0;
          }
        }
      }
    }
  }
}

/**
 * Computes physical vertical-axis rotational moment of inertia I_yy (kg·m^2)
 * for an articulated 5-capsule athlete (shoulder + pelvis transverse radius scaled by PLAYER_WIDTH_SCALE).
 */
export function computeAthleteYawInertiaIyy(
  massKg: number,
  widthScale = PLAYER_WIDTH_SCALE
): number {
  const m = clampScalar(massKg || 78, 55, 96);
  const rEff = 0.275 * clampScalar(widthScale, 0.68, 1.70);
  // Hollow-core torso + swinging limb distribution factor (~0.62 * m * rEff^2)
  return 0.62 * m * rEff * rEff;
}

