import { computeDragCoefficient, computeFlightAccelerationZeroGC } from '../../ballPhysics6DOF';
import { computeFullStrideCycleLengthM } from '../../biomechanics';
import {
  CAPSULES_PER_PLAYER,
  CapsulePartType,
  getOrCreateCollisionRuntime,
  RECEIVER_TRAP_MAX_SPEED,
  TOTAL_ATHLETE_CAPSULES,
} from '../../collisionTypes';
import {
  BALL_INERTIA,
  BALL_RADIUS,
  GRAVITY,
  PLAYER_JUMP_GRAVITY,
  TURF_SURFACE_PROFILES,
} from '../../constants';
import { distXZ } from '../../physics';
import { isPlayerSentOff } from '../../refereeFSM';
import {
  MatchEngineState,
  PlayerRole,
  PlayerState,
  TeamSide,
  TurfSurfacePreset,
  Vec3,
} from '../../types';
import { evaluate110CapsulePassCorridorZeroGC } from '../actingBrain';
import { getPlayerByGlobalSlot } from '../types';
import { computeLayer4BallisticDeliverySkillHooksZeroGC } from './designerActions';
import {
  clampCog,
  getCanonicalSlot22,
  pushCognitiveOverlayZeroGC,
  wrapAnglePiFast,
} from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  COGNITIVE_PLAYABLE_BOUND_X,
  COGNITIVE_PLAYABLE_BOUND_Z,
  CognitiveOverlayVfxKind,
  L4_BALL_BALLISTIC_MASS,
  L4_DISGUISED_HIP_MAX_DELTA_RAD,
  L4_MAX_CONTACT_OFFSET_M,
  L4_MAX_MAGNUS_SPIN_RAD_S,
  L4_TRAP_SAFE_ARRIVAL_CEILING_MPS,
  PassDeliveryArchetype,
} from './designerTypes';

export { L4_MAX_CONTACT_OFFSET_M };
export const L4_IK_ITERATIONS = 5;
export const L4_IK_SUBSTEPS = 8;
export const L4_PREVIEW_POINTS_PER_TEAM = 8;

const _ikAcc: Vec3 = { x: 0, y: 0, z: 0 };

export interface BallisticIKSolution {
  archetype: PassDeliveryArchetype;
  launchSpeedMps: number;
  elevationRad: number;
  velX: number;
  velY: number;
  velZ: number;
  spinX: number;
  spinY: number;
  spinZ: number;
  contactOffsetU: number;
  contactOffsetV: number;
  flightTimeSec: number;
  arrivalSpeedMps: number;
  minCapsuleClearanceM: number;
  strideSyncScore01: number;
  disguisedHipActive: boolean;
  disguisedPelvisYaw: number;
}

const _ikOut: BallisticIKSolution = {
  archetype: PassDeliveryArchetype.ZIPPED_GROUND,
  launchSpeedMps: 15,
  elevationRad: 0.04,
  velX: 15,
  velY: 0.6,
  velZ: 0,
  spinX: 0,
  spinY: 0,
  spinZ: 0,
  contactOffsetU: 0,
  contactOffsetV: 0,
  flightTimeSec: 0.6,
  arrivalSpeedMps: 11.5,
  minCapsuleClearanceM: 3.0,
  strideSyncScore01: 1.0,
  disguisedHipActive: false,
  disguisedPelvisYaw: 0,
};

function evalStrideSync01(rec: PlayerState | null, flightSec: number): number {
  if (!rec) return 1.0;
  const spd = Math.hypot(rec.vel.x, rec.vel.z);
  if (spd < 0.85) return 1.0;
  const cyc = computeFullStrideCycleLengthM(spd, rec.heightM);
  const ph =
    (rec.stridePhase + ((Math.PI * 2.0 * spd) / Math.max(1.0, cyc)) * flightSec) %
    (Math.PI * 2.0);
  return clampCog(1.0 - Math.abs(Math.sin(ph)) * 0.55, 0.45, 1.0);
}

function measureCapsuleAndJumpClearanceM(
  state: MatchEngineState,
  passer: PlayerState,
  px: number,
  py: number,
  pz: number,
  tEl: number
): number {
  const caps = getOrCreateCollisionRuntime(state).capsules;
  const maxC = Math.min(TOTAL_ATHLETE_CAPSULES, state.players.length * CAPSULES_PER_PLAYER);
  let minM = 6.0;
  for (let ci = 0; ci < maxC; ci++) {
    if (!caps.active[ci]) continue;
    const opp = state.players[caps.playerIndex[ci]];
    if (!opp || opp.team === passer.team || isPlayerSentOff(state, opp.id)) continue;
    if (caps.partType[ci] === CapsulePartType.ARM_GLOVE && opp.role !== PlayerRole.GK) continue;

    const lt = Math.min(0.48, tEl * 0.68);
    const cx = 0.5 * (caps.ax[ci] + caps.bx[ci]) + caps.vx[ci] * lt;
    const cz = 0.5 * (caps.az[ci] + caps.bz[ci]) + caps.vz[ci] * lt;
    const hd = Math.hypot(px - cx, pz - cz);
    if (hd > 3.6) continue;

    const jumpY =
      tEl > 0.22 && opp.slideTimer <= 0
        ? Math.min(0.76, 0.5 * PLAYER_JUMP_GRAVITY * Math.min(0.31, tEl - 0.18) ** 2)
        : 0;
    const cMinY = Math.min(caps.ay[ci], caps.by[ci]) - caps.radius[ci];
    const cMaxY = Math.max(caps.ay[ci], caps.by[ci]) + caps.radius[ci] + jumpY;
    if (py > cMaxY + BALL_RADIUS + 0.12) {
      minM = Math.min(minM, py - (cMaxY + BALL_RADIUS));
      continue;
    }
    if (py < cMinY - BALL_RADIUS - 0.08) continue;

    const m = hd - (caps.radius[ci] + BALL_RADIUS + Math.min(0.78, tEl * 1.45));
    if (m < minM) minM = m;
  }
  return minM;
}

export function solveBallisticPassDeliveryIKZeroGC(
  state: MatchEngineState,
  pipe: AttackingCognitivePipelineSoA,
  passer: PlayerState,
  receiver: PlayerState | null,
  targetX: number,
  targetZ: number,
  preferredArchetype: PassDeliveryArchetype,
  out: BallisticIKSolution = _ikOut
): BallisticIKSolution {
  const l4b = pipe.layer4Ballistics;
  const tIdx: 0 | 1 = passer.team === TeamSide.HOME ? 0 : 1;
  const pSlot = getCanonicalSlot22(passer);
  const surface = state.surface ?? TurfSurfacePreset.DRY_GRASS;
  const prof =
    TURF_SURFACE_PROFILES[surface] ?? TURF_SURFACE_PROFILES[TurfSurfacePreset.DRY_GRASS];
  const hk = computeLayer4BallisticDeliverySkillHooksZeroGC(passer, receiver);

  const ox = passer.pos.x;
  const oz = passer.pos.z;
  let aimX = targetX;
  let aimZ = targetZ;
  if (receiver) {
    const rSpd = Math.hypot(receiver.vel.x, receiver.vel.z);
    if (rSpd > 1.25) {
      const estF = clampCog(Math.hypot(targetX - ox, targetZ - oz) / 18.5, 0.18, 1.25);
      const lead = hk.receiverTrapAndDetonate ? 0.22 : 0.12;
      aimX = clampCog(
        targetX + receiver.vel.x * lead * estF,
        -COGNITIVE_PLAYABLE_BOUND_X,
        COGNITIVE_PLAYABLE_BOUND_X
      );
      aimZ = clampCog(
        targetZ + receiver.vel.z * lead * estF,
        -COGNITIVE_PLAYABLE_BOUND_Z,
        COGNITIVE_PLAYABLE_BOUND_Z
      );
    }
  }

  const dx = aimX - ox;
  const dz = aimZ - oz;
  const gDist = Math.max(1.2, Math.hypot(dx, dz));
  const dirX = dx / gDist;
  const dirZ = dz / gDist;
  const rightX = -dirZ;
  const rightZ = dirX;

  const dChk = evaluate110CapsulePassCorridorZeroGC(
    state,
    passer,
    aimX,
    aimZ,
    clampCog(12.5 + gDist * 0.42, 11.5, L4_TRAP_SAFE_ARRIVAL_CEILING_MPS),
    false
  );
  let arch = preferredArchetype;
  let bendSign = 0;
  if (dChk.clearProbability < 0.64 && dChk.blockedByOpponentSlot >= 0) {
    const blk = getPlayerByGlobalSlot(state.players, dChk.blockedByOpponentSlot);
    if (blk) {
      bendSign = (blk.pos.x - ox) * rightX + (blk.pos.z - oz) * rightZ >= 0 ? -1 : 1;
      if (preferredArchetype === PassDeliveryArchetype.BACKSPIN_LOFT) {
        arch = PassDeliveryArchetype.BACKSPIN_LOFT;
      } else if (
        gDist >= 10.5 &&
        (dChk.clearProbability < 0.30 ||
          (gDist >= 20.0 && Math.abs(aimZ - oz) >= 15.5) ||
          (gDist >= 18.0 && (aimX - ox) * (passer.team === TeamSide.HOME ? 1 : -1) >= 8.0 && dChk.clearProbability < 0.44))
      ) {
        arch = PassDeliveryArchetype.BACKSPIN_LOFT;
      } else if (gDist >= 11.0 && hk.maxMagnusSpinRadS >= 42.0) {
        arch =
          bendSign > 0 && hk.reverseMagnusSwerveGain > 0.35
            ? PassDeliveryArchetype.OUTSIDE_MAGNUS
            : PassDeliveryArchetype.INSIDE_WHIP;
      }
    }
  } else if (
    surface === TurfSurfacePreset.WET_GRASS &&
    gDist >= 13.0 &&
    arch === PassDeliveryArchetype.ZIPPED_GROUND
  ) {
    arch = PassDeliveryArchetype.TOPSPIN_SKIP;
  }

  const maxSafeArr = Math.min(
    RECEIVER_TRAP_MAX_SPEED - 0.45,
    L4_TRAP_SAFE_ARRIVAL_CEILING_MPS +
      clampCog((1.0 - hk.receiverVelvetRecoilScale) * 2.2, 0, 1.05) -
      (surface === TurfSurfacePreset.WET_GRASS ? 1.15 : 0)
  );

  const leanScale = clampCog(1.0 - Math.abs(passer.centripetalLean) * 0.45, 0.78, 1.05);
  let omegaY = 0;
  let omegaTB = 0;
  let elev = 0.035;
  if (arch === PassDeliveryArchetype.OUTSIDE_MAGNUS) {
    omegaY =
      (bendSign || 1) *
      clampCog(
        hk.maxMagnusSpinRadS * (0.72 + 0.24 * hk.reverseMagnusSwerveGain),
        34,
        L4_MAX_MAGNUS_SPIN_RAD_S
      );
    omegaTB = 14;
    elev = clampCog(0.11 + gDist * 0.0038, 0.1, 0.28);
  } else if (arch === PassDeliveryArchetype.INSIDE_WHIP) {
    omegaY =
      (bendSign || -1) *
      clampCog(hk.maxMagnusSpinRadS * 0.82, 32, L4_MAX_MAGNUS_SPIN_RAD_S);
    omegaTB = 22;
    elev = clampCog(0.13 + gDist * 0.0042, 0.12, 0.32);
  } else if (arch === PassDeliveryArchetype.BACKSPIN_LOFT) {
    const isHighLobNeed =
      (dChk.clearProbability < 0.36 && gDist < 28.0) ||
      (gDist >= 32.0 && (state.tickCount + passer.index) % 2 === 1);
    const isLowDrivenLobNeed =
      !isHighLobNeed &&
      ((gDist >= 16.0 && dChk.clearProbability >= 0.42) || (state.tickCount + passer.index) % 3 === 0);
    omegaY = bendSign * (isLowDrivenLobNeed ? 18 : 14);
    omegaTB = hk.topspinToBackspinStallActive
      ? -42
      : isHighLobNeed
        ? -34
        : isLowDrivenLobNeed
          ? -18
          : -28;
    elev = isHighLobNeed
      ? clampCog(0.36 + gDist * 0.0048, 0.34, 0.56)
      : isLowDrivenLobNeed
        ? clampCog(0.20 + gDist * 0.0032, 0.18, 0.34)
        : clampCog(0.28 + gDist * 0.0044, 0.26, 0.46);
  } else if (arch === PassDeliveryArchetype.TOPSPIN_SKIP) {
    omegaY = bendSign * 10;
    omegaTB = hk.topspinToBackspinStallActive ? -24 : 28;
    elev = clampCog(0.085 + gDist * 0.0022, 0.075, 0.18);
  } else {
    omegaY = bendSign * 8;
    omegaTB = -8;
    elev = gDist > 18 ? 0.055 : 0.022;
  }

  const spinX = dirZ * omegaTB;
  const spinY = omegaY;
  const spinZ = -dirX * omegaTB;
  const cd0 = computeDragCoefficient(18.0);
  const kDrag = 0.0112 * (cd0 / 0.25);
  const dec0 = Math.exp(-kDrag * clampCog(gDist, 1, 74));
  const passSkillSpdAdj = clampCog(0.90 + (passer.passPower - 0.78) * 0.45, 0.86, 1.08);
  const urgencySpdBoost = dChk.clearProbability < 0.70 ? 1.07 : 1.0;
  const rawSpd = clampCog(
    (11.6 + gDist * (arch === PassDeliveryArchetype.BACKSPIN_LOFT ? 0.40 : 0.46)) *
      leanScale *
      passSkillSpdAdj *
      urgencySpdBoost,
    9.0,
    29.5
  );
  let curSpd = rawSpd * dec0 <= maxSafeArr ? rawSpd : maxSafeArr / Math.max(0.36, dec0);
  let curAz = Math.atan2(dirZ, dirX);
  let curEl = elev;

  let endX = aimX;
  let endZ = aimZ;
  let flightSec = 0.6;
  let arrSpd = 12.0;
  let minClear = 4.0;
  const prevBase = tIdx * L4_PREVIEW_POINTS_PER_TEAM * 3;

  for (let it = 0; it < L4_IK_ITERATIONS; it++) {
    const cEl = Math.cos(curEl);
    let vx = Math.cos(curAz) * cEl * curSpd;
    let vy = Math.sin(curEl) * curSpd;
    let vz = Math.sin(curAz) * cEl * curSpd;
    let px = ox;
    let py = BALL_RADIUS + 0.02;
    let pz = oz;
    let wx = spinX;
    let wy = spinY;
    let wz = spinZ;
    const estT = clampCog(gDist / Math.max(6.5, curSpd * cEl * 0.84), 0.14, 2.35);
    const subDt = estT / L4_IK_SUBSTEPS;
    const airDec = Math.exp(-0.18 * subDt);
    let itMin = 6.0;
    let elap = 0;

    for (let s = 0; s < L4_IK_SUBSTEPS; s++) {
      const grd = py <= BALL_RADIUS + 0.004 && Math.abs(vy) < 0.35;
      computeFlightAccelerationZeroGC(py, vx, vy, vz, wx, wy, wz, 0, _ikAcc);
      if (grd) _ikAcc.y = 0;
      vx += _ikAcc.x * subDt;
      vy = grd ? 0 : vy + _ikAcc.y * subDt;
      vz += _ikAcc.z * subDt;

      if (grd) {
        const gs = Math.hypot(vx, vz);
        if (gs > 0.1) {
          const sx = vx + BALL_RADIUS * wz;
          const sz = vz - BALL_RADIUS * wx;
          const sm = Math.hypot(sx, sz);
          if (sm > 0.18) {
            const j = Math.min(
              (L4_BALL_BALLISTIC_MASS / 3.5) * sm,
              prof.slideFriction * L4_BALL_BALLISTIC_MASS * GRAVITY * subDt
            );
            vx -= (j * (sx / sm)) / L4_BALL_BALLISTIC_MASS;
            vz -= (j * (sz / sm)) / L4_BALL_BALLISTIC_MASS;
          } else {
            const ns = Math.max(0.2, gs - prof.rollDecel * subDt);
            vx *= ns / gs;
            vz *= ns / gs;
          }
        }
      } else {
        wx *= airDec;
        wy *= airDec;
        wz *= airDec;
      }

      px += vx * subDt;
      py += vy * subDt;
      pz += vz * subDt;
      elap += subDt;
      if (py <= BALL_RADIUS && vy < -0.35) {
        const avy = -vy;
        const horizSpd = Math.hypot(vx, vz);
        const steepDamp = 1.0 - clampCog((avy - horizSpd * 0.45) / 6.5, 0, 1) * 0.34;
        const eN = clampCog(
          (prof.restitutionBase - prof.restitutionSpeedSlope * avy) * steepDamp,
          prof.restitutionMin * 0.78,
          prof.restitutionBase
        );
        const jN = L4_BALL_BALLISTIC_MASS * (1 + eN) * avy;
        vy = avy * eN;
        py = BALL_RADIUS;
        const sx = vx + BALL_RADIUS * wz;
        const sz = vz - BALL_RADIUS * wx;
        const sl = Math.hypot(sx, sz);
        if (sl > 1e-4) {
          const jT = Math.min((L4_BALL_BALLISTIC_MASS / 3.5) * sl, prof.bounceFriction * jN);
          const jx = -jT * (sx / sl);
          const jz = -jT * (sz / sl);
          vx += jx / L4_BALL_BALLISTIC_MASS;
          vz += jz / L4_BALL_BALLISTIC_MASS;
          wx += (-BALL_RADIUS * jz) / BALL_INERTIA;
          wz += (BALL_RADIUS * jx) / BALL_INERTIA;
          wy *= 0.88;
        }
      } else if (py < BALL_RADIUS) {
        py = BALL_RADIUS;
        vy = 0;
      }

      if (it === L4_IK_ITERATIONS - 1) {
        const po = prevBase + s * 3;
        l4b.swervePreviewPtsXYZ48[po] = px;
        l4b.swervePreviewPtsXYZ48[po + 1] = py;
        l4b.swervePreviewPtsXYZ48[po + 2] = pz;
        const cm = measureCapsuleAndJumpClearanceM(state, passer, px, py, pz, elap);
        if (cm < itMin) itMin = cm;
      }
    }

    endX = px;
    endZ = pz;
    flightSec = elap;
    arrSpd = Math.hypot(vx, vy, vz);
    if (it === L4_IK_ITERATIONS - 1) {
      minClear = itMin;
    } else {
      const sDx = endX - ox;
      const sDz = endZ - oz;
      const sD = Math.max(0.5, Math.hypot(sDx, sDz));
      curAz = wrapAnglePiFast(
        curAz + wrapAnglePiFast(Math.atan2(dz, dx) - Math.atan2(sDz, sDx)) * 0.82
      );
      curSpd = clampCog(curSpd * Math.pow(clampCog(gDist / sD, 0.78, 1.24), 0.65), 8.5, 28.5);
      if (arrSpd > maxSafeArr) curSpd *= maxSafeArr / arrSpd;
      if (arch === PassDeliveryArchetype.BACKSPIN_LOFT && py > 1.35) {
        curEl = clampCog(curEl * 0.92, 0.16, 0.54);
      }
    }
  }

  if (arrSpd > maxSafeArr && arrSpd > 1e-3) {
    curSpd *= maxSafeArr / arrSpd;
    arrSpd = maxSafeArr;
  }
  const cE = Math.cos(curEl);
  const fVx = Math.cos(curAz) * cE * curSpd;
  const fVy = Math.sin(curEl) * curSpd;
  const fVz = Math.sin(curAz) * cE * curSpd;
  const imp = Math.max(3.5, L4_BALL_BALLISTIC_MASS * curSpd);
  const offU = clampCog(
    ((-BALL_INERTIA * spinY) / imp) * 3.8,
    -L4_MAX_CONTACT_OFFSET_M,
    L4_MAX_CONTACT_OFFSET_M
  );
  const offV = clampCog(
    ((BALL_INERTIA * omegaTB) / imp) * 3.8,
    -L4_MAX_CONTACT_OFFSET_M,
    L4_MAX_CONTACT_OFFSET_M
  );

  let disg = false;
  let disgYaw = Math.atan2(dz, dx);
  if (hk.disguisedHipMaxAngleRad >= 0.22) {
    let minD = 9.5;
    let cOpp: PlayerState | null = null;
    for (let i = 0; i < state.players.length; i++) {
      const o = state.players[i];
      if (o.team !== passer.team && !isPlayerSentOff(state, o.id)) {
        const d = distXZ(passer.pos, o.pos);
        if (d < minD) {
          minD = d;
          cOpp = o;
        }
      }
    }
    if (cOpp) {
      disg = true;
      disgYaw = wrapAnglePiFast(
        Math.atan2(dz, dx) +
          (cOpp.pos.z >= aimZ ? 1 : -1) *
            Math.min(L4_DISGUISED_HIP_MAX_DELTA_RAD, hk.disguisedHipMaxAngleRad * 0.85)
      );
    }
  }

  const stSync = evalStrideSync01(receiver, flightSec);
  l4b.deliveryArchetype2[tIdx] = arch;
  l4b.launchSpeedMps2[tIdx] = curSpd;
  l4b.elevationAngleRad2[tIdx] = curEl;
  l4b.launchVelXYZ6[tIdx * 3] = fVx;
  l4b.launchVelXYZ6[tIdx * 3 + 1] = fVy;
  l4b.launchVelXYZ6[tIdx * 3 + 2] = fVz;
  l4b.spinAxisOmegaXYZ6[tIdx * 3] = spinX;
  l4b.spinAxisOmegaXYZ6[tIdx * 3 + 1] = spinY;
  l4b.spinAxisOmegaXYZ6[tIdx * 3 + 2] = spinZ;
  l4b.footContactOffsetUV4[tIdx * 2] = offU;
  l4b.footContactOffsetUV4[tIdx * 2 + 1] = offV;
  l4b.predictedFlightTimeSec2[tIdx] = flightSec;
  l4b.predictedArrivalSpeedMps2[tIdx] = arrSpd;
  l4b.interceptorClearMarginM2[tIdx] = minClear;
  l4b.stridePhaseSyncScore01_2[tIdx] = stSync;
  l4b.disguisedHipReleaseFlag22[pSlot] = disg ? 1 : 0;
  l4b.disguisedPelvisYawRad22[pSlot] = disgYaw;

  pushCognitiveOverlayZeroGC(
    pipe,
    CognitiveOverlayVfxKind.MAGNUS_ARC,
    tIdx,
    pSlot,
    ox,
    BALL_RADIUS,
    oz,
    endX,
    BALL_RADIUS,
    endZ,
    spinY,
    0.18,
    arch >= 3 ? 0xc084fc : 0x38bdf8
  );

  out.archetype = arch;
  out.launchSpeedMps = curSpd;
  out.elevationRad = curEl;
  out.velX = fVx;
  out.velY = fVy;
  out.velZ = fVz;
  out.spinX = spinX;
  out.spinY = spinY;
  out.spinZ = spinZ;
  out.contactOffsetU = offU;
  out.contactOffsetV = offV;
  out.flightTimeSec = flightSec;
  out.arrivalSpeedMps = arrSpd;
  out.minCapsuleClearanceM = minClear;
  out.strideSyncScore01 = stSync;
  out.disguisedHipActive = disg;
  out.disguisedPelvisYaw = disgYaw;
  return out;
}
