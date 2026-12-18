import { injectCoMPerturbation } from './biomechanics';
import { queryBallBroadphaseCapsules } from './broadphaseGrid';
import {
  BALL_SELF_HIT_GUARD_SEC,
  CAPSULES_PER_PLAYER,
  CapsulePartType,
  CollisionRigidBodyRuntime,
  CORNER_FLAG_COUNT,
  CORNER_FLAG_RADIUS,
  getOrCreateCollisionRuntime,
  RECEIVER_TRAP_MAX_SPEED,
  STANCHION_RADIUS,
  STANCHION_RESTITUTION,
} from './collisionTypes';
import {
  BALL_EFFECTIVE_VISUAL_RADIUS,
  BALL_GYRATION_ALPHA,
  BALL_INERTIA,
  BALL_MASS,
  BALL_RADIUS,
  COLLISION_BODY_ZONE_PARAMS,
  COLLISION_CCD_DEFLECT_MIN_SPEED,
  COLLISION_EXTERIOR_NET_RESTITUTION,
  COLLISION_SLIDE_HEIGHT_M,
  GOAL_DEPTH,
  GOAL_HALF_W,
  GOAL_HEIGHT,
  GOALPOST_RADIUS,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PLAYER_HEIGHT_SCALE,
  PLAYER_RADIUS,
  PLAYER_WIDTH_SCALE,
} from './constants';
import { getOrCreateRealismRuntime, getPlayerSlot } from './realismRuntime';
import { isPlayerSentOff, onRefereeBallTouch } from './refereeFSM';
import {
  BallState,
  BodyHitZone,
  MatchEngineState,
  PlayerAnimAction,
  PlayerRole,
  PlayerState,
  SweptBallPlayerHit,
  SweptExteriorNetHit,
  SweptTackleOrder,
  TacticalIntent,
  TeamSide,
} from './types';
import {
  applyImpulseToCornerFlag,
  getCornerFlagTipZeroGC,
  REAR_GOAL_STANCHIONS,
} from './worldRigidBodies';

export const BallCCDHitKind = {
  NONE: 0,
  ATHLETE: 1,
  CORNER_FLAG: 2,
  STANCHION: 3,
} as const;
export type BallCCDHitKindValue = (typeof BallCCDHitKind)[keyof typeof BallCCDHitKind];

export interface BallCCDHitResult {
  hit: boolean;
  kind: BallCCDHitKindValue;
  u: number;
  nx: number;
  ny: number;
  nz: number;
  qx: number;
  qy: number;
  qz: number;
  combinedRadius: number;
  entityIndex: number; // playerIndex, flagIdx, or stanchionIdx
  capVx: number;
  capVy: number;
  capVz: number;
}

const _sweepScratch = {
  hit: false,
  u: 1.0,
  nx: 0,
  ny: 0,
  nz: 0,
  qx: 0,
  qy: 0,
  qz: 0,
};

const _bestHit: BallCCDHitResult = {
  hit: false,
  kind: BallCCDHitKind.NONE,
  u: 1.0,
  nx: 0,
  ny: 0,
  nz: 0,
  qx: 0,
  qy: 0,
  qz: 0,
  combinedRadius: 0,
  entityIndex: -1,
  capVx: 0,
  capVy: 0,
  capVz: 0,
};

const _flagTipScratch = { x: 0, y: 0, z: 0 };

function clampScalar(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

function finiteOr(val: number, fallback: number): number {
  return Number.isFinite(val) ? val : fallback;
}

/**
 * Exact analytic swept-sphere [p0 -> p0 + relD] vs static 3D capsule segment [a -> b]
 * Time-Of-Impact solver (zero-GC). Moving capsules are reduced to static segment tests
 * by sweeping relative displacement `relD = (p1 - p0) - v_cap * subDt`.
 */
function sweepSphereVsCapsuleSegmentZeroGC(
  p0x: number,
  p0y: number,
  p0z: number,
  dx: number,
  dy: number,
  dz: number,
  rvx: number,
  rvy: number,
  rvz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  combinedRadius: number
): void {
  _sweepScratch.hit = false;
  _sweepScratch.u = 1.0;

  const sx = bx - ax;
  const sy = by - ay;
  const sz = bz - az;
  const segLen = Math.hypot(sx, sy, sz);
  const rSq = combinedRadius * combinedRadius;

  if (segLen > 1e-6) {
    const ex = sx / segLen;
    const ey = sy / segLen;
    const ez = sz / segLen;

    const w0x = p0x - ax;
    const w0y = p0y - ay;
    const w0z = p0z - az;
    const w0DotE = w0x * ex + w0y * ey + w0z * ez;
    const w0Px = w0x - w0DotE * ex;
    const w0Py = w0y - w0DotE * ey;
    const w0Pz = w0z - w0DotE * ez;

    const dDotE = dx * ex + dy * ey + dz * ez;
    const dPx = dx - dDotE * ex;
    const dPy = dy - dDotE * ey;
    const dPz = dz - dDotE * ez;

    const qa = dPx * dPx + dPy * dPy + dPz * dPz;
    const qb = 2.0 * (w0Px * dPx + w0Py * dPy + w0Pz * dPz);
    const qc = w0Px * w0Px + w0Py * w0Py + w0Pz * w0Pz - rSq;

    if (qc <= 0) {
      if (w0DotE >= 0 && w0DotE <= segLen) {
        const pLen = Math.hypot(w0Px, w0Py, w0Pz);
        if (pLen > 1e-6) {
          const nx = w0Px / pLen;
          const ny = w0Py / pLen;
          const nz = w0Pz / pLen;
          if (rvx * nx + rvy * ny + rvz * nz < 0) {
            _sweepScratch.hit = true;
            _sweepScratch.u = 0;
            _sweepScratch.nx = nx;
            _sweepScratch.ny = ny;
            _sweepScratch.nz = nz;
            _sweepScratch.qx = ax + w0DotE * ex;
            _sweepScratch.qy = ay + w0DotE * ey;
            _sweepScratch.qz = az + w0DotE * ez;
            return;
          }
        }
      }
    } else if (qa > 1e-10) {
      const disc = qb * qb - 4.0 * qa * qc;
      if (disc >= 0) {
        const uHit = (-qb - Math.sqrt(disc)) / (2.0 * qa);
        if (uHit >= 0 && uHit <= 1.0) {
          const tProj = w0DotE + uHit * dDotE;
          if (tProj >= 0 && tProj <= segLen) {
            const hx = w0Px + uHit * dPx;
            const hy = w0Py + uHit * dPy;
            const hz = w0Pz + uHit * dPz;
            const hLen = Math.hypot(hx, hy, hz) || 1.0;
            const nx = hx / hLen;
            const ny = hy / hLen;
            const nz = hz / hLen;
            if (rvx * nx + rvy * ny + rvz * nz < 0) {
              _sweepScratch.hit = true;
              _sweepScratch.u = uHit;
              _sweepScratch.nx = nx;
              _sweepScratch.ny = ny;
              _sweepScratch.nz = nz;
              _sweepScratch.qx = ax + tProj * ex;
              _sweepScratch.qy = ay + tProj * ey;
              _sweepScratch.qz = az + tProj * ez;
            }
          }
        }
      }
    }
  }

  // Spherical endcaps A (k=0) and B (k=1)
  const sa = dx * dx + dy * dy + dz * dz;
  for (let k = 0; k < 2; k++) {
    const cx = k === 0 ? ax : bx;
    const cy = k === 0 ? ay : by;
    const cz = k === 0 ? az : bz;
    const mx = p0x - cx;
    const my = p0y - cy;
    const mz = p0z - cz;
    const sb = 2.0 * (mx * dx + my * dy + mz * dz);
    const sc = mx * mx + my * my + mz * mz - rSq;

    if (sc <= 0) {
      const mLen = Math.hypot(mx, my, mz);
      if (mLen > 1e-6) {
        const nx = mx / mLen;
        const ny = my / mLen;
        const nz = mz / mLen;
        if (rvx * nx + rvy * ny + rvz * nz < 0 && (!_sweepScratch.hit || 0 < _sweepScratch.u)) {
          _sweepScratch.hit = true;
          _sweepScratch.u = 0;
          _sweepScratch.nx = nx;
          _sweepScratch.ny = ny;
          _sweepScratch.nz = nz;
          _sweepScratch.qx = cx;
          _sweepScratch.qy = cy;
          _sweepScratch.qz = cz;
        }
      }
    } else if (sa > 1e-10) {
      const disc = sb * sb - 4.0 * sa * sc;
      if (disc >= 0) {
        const uCap = (-sb - Math.sqrt(disc)) / (2.0 * sa);
        if (uCap >= 0 && uCap <= 1.0 && (!_sweepScratch.hit || uCap < _sweepScratch.u)) {
          const hx = mx + uCap * dx;
          const hy = my + uCap * dy;
          const hz = mz + uCap * dz;
          const hLen = Math.hypot(hx, hy, hz) || 1.0;
          const nx = hx / hLen;
          const ny = hy / hLen;
          const nz = hz / hLen;
          if (rvx * nx + rvy * ny + rvz * nz < 0) {
            _sweepScratch.hit = true;
            _sweepScratch.u = uCap;
            _sweepScratch.nx = nx;
            _sweepScratch.ny = ny;
            _sweepScratch.nz = nz;
            _sweepScratch.qx = cx;
            _sweepScratch.qy = cy;
            _sweepScratch.qz = cz;
          }
        }
      }
    }
  }
}

/**
 * Evaluates 120Hz swept-sphere CCD across:
 *   1) Active moving athlete compound capsules (interpolated by substep `alpha0`)
 *   2) 4 hinged corner-flag poles
 *   3) 6 rear goal stanchion capsules
 */
export function checkSweptBallRigidBodyCCD(
  state: MatchEngineState,
  rt: CollisionRigidBodyRuntime,
  p0x: number,
  p0y: number,
  p0z: number,
  p1x: number,
  p1y: number,
  p1z: number,
  subDt: number,
  alpha0 = 1.0,
  includeAthletes = true
): BallCCDHitResult {
  _bestHit.hit = false;
  _bestHit.kind = BallCCDHitKind.NONE;
  _bestHit.u = 1.0;
  _bestHit.entityIndex = -1;

  const { ball, players } = state;
  const vx = ball.vel.x;
  const vy = ball.vel.y;
  const vz = ball.vel.z;
  const dx = p1x - p0x;
  const dy = p1y - p0y;
  const dz = p1z - p0z;
  const ballSpeed = Math.hypot(vx, vy, vz);
  const wallIds = state.activeRestart ? state.activeRestart.wallPlayerIds : null;

  // 1. Moving Athlete Compound Capsules (only when world stepped and ball is free-flight outside goal net)
  if (includeAthletes && ball.ownerId === null && ball.inGoalNet === null) {
    const { capsules, grid } = rt;
    const candCount = queryBallBroadphaseCapsules(rt, p0x, p0z, p1x, p1z, 1.35 * (PLAYER_WIDTH_SCALE / 0.98));

    for (let k = 0; k < candCount; k++) {
      const pid = grid.ballCandidatePlayers[k];
      const p = players[pid];
      if (!p || isPlayerSentOff(state, p.id)) continue;

      if (
        (rt.selfHitGuardTimer > 0 || ball.stealImmunityTimer > 0) &&
        p.id === ball.lastTouchPlayerId
      ) {
        continue;
      }

      if (p.role === PlayerRole.GK) {
        const ownGoalX = (p.team === TeamSide.HOME ? -1 : 1) * PITCH_HALF_L;
        if (Math.abs(p.pos.x - ownGoalX) < PENALTY_BOX_DEPTH && Math.abs(p.pos.z) < PENALTY_BOX_WIDTH * 0.5) {
          continue;
        }
      }

      let isWall = false;
      if (wallIds) {
        for (let w = 0; w < wallIds.length; w++) {
          if (wallIds[w] === p.id) {
            isWall = true;
            break;
          }
        }
      }

      if (!isWall) {
        const isIntendedReceiver = p.id === ball.targetReceiverId;
        const pHorizSpd = Math.hypot(p.vel.x, p.vel.z);
        const toBallX = p0x - p.pos.x;
        const toBallZ = p0z - p.pos.z;
        const toBallLen = Math.hypot(toBallX, toBallZ) || 1;
        const facingBallDot =
          (Math.cos(p.facing) * toBallX + Math.sin(p.facing) * toBallZ) / toBallLen;
        const isStandingUnprepared =
          pHorizSpd < 0.35 &&
          !isIntendedReceiver &&
          facingBallDot < 0.25 &&
          ballSpeed > 1.8;

        // Yield to engine reception/reflex handler ONLY when the ball is on the front control hemisphere
        // and within realistic trap proximity — NEVER skip CCD on back/blind-side or passive bystander hits!
        const trapYieldProximity = 0.66 * PLAYER_WIDTH_SCALE + BALL_EFFECTIVE_VISUAL_RADIUS;
        const realRtCCD = getOrCreateRealismRuntime(state);
        const pSlotCCD = getPlayerSlot(p);
        const hasActiveAerialPrep =
          pSlotCCD >= 0 &&
          realRtCCD.aerialPrepBand22[pSlotCCD] !== 0 &&
          realRtCCD.aerialPrepTimer22[pSlotCCD] > 0.01;
        const isProactiveAerialControlYield =
          hasActiveAerialPrep &&
          facingBallDot > 0.24 &&
          toBallLen <= trapYieldProximity + 0.14 * PLAYER_WIDTH_SCALE &&
          ballSpeed < RECEIVER_TRAP_MAX_SPEED &&
          p0y <= 1.62 * PLAYER_HEIGHT_SCALE + p.pos.y &&
          p.slideTimer <= 0 &&
          p.tackleCooldown <= 0;
        if (
          isProactiveAerialControlYield ||
          (isIntendedReceiver &&
            facingBallDot > 0.22 &&
            toBallLen <= trapYieldProximity &&
            ballSpeed < RECEIVER_TRAP_MAX_SPEED &&
            p0y <= 1.56 * PLAYER_HEIGHT_SCALE + p.pos.y)
        ) {
          continue;
        }
        const isActivelyTrackingLoose =
          pHorizSpd > 0.65 ||
          p.tacticalIntent === TacticalIntent.PRESS_BALL ||
          p.tacticalIntent === TacticalIntent.CUT_PASS_LANE ||
          p.animAction === PlayerAnimAction.LIGHT_TACKLE ||
          p.callForBallTimer > 0;
        const isActiveOppInterceptor =
          ball.lastTouchTeam !== null &&
          p.team !== ball.lastTouchTeam &&
          (p.tacticalIntent === TacticalIntent.CUT_PASS_LANE ||
            p.animAction === PlayerAnimAction.LIGHT_TACKLE);
        const isLooseTrappableLow =
          ball.targetReceiverId === null &&
          facingBallDot > 0.34 &&
          toBallLen <= trapYieldProximity &&
          ballSpeed <= 8.2 &&
          p0y <= 0.72 * PLAYER_HEIGHT_SCALE + p.pos.y &&
          p.slideTimer <= 0 &&
          p.tackleCooldown <= 0;
        const isLooseBouncingControllable =
          ((ball.targetReceiverId === null && !isActiveOppInterceptor) || (isActiveOppInterceptor && ballSpeed <= 9.0)) &&
          isActivelyTrackingLoose &&
          facingBallDot > 0.26 &&
          toBallLen <= trapYieldProximity &&
          ballSpeed <= 14.5 &&
          p0y <= (isActiveOppInterceptor ? 1.28 : 1.50) * PLAYER_HEIGHT_SCALE + p.pos.y &&
          p.slideTimer <= 0 &&
          p.tackleCooldown <= 0;
        if (isLooseTrappableLow || isLooseBouncingControllable) {
          continue;
        }
        // For ALL other players (including ANY bystander teammate when targetReceiverId != null):
        // NEVER let balls pass through torso/head/arms, standing bodies, or rolling/driven ground balls!
        const isUpperBodyBall = p0y > 0.36 * PLAYER_HEIGHT_SCALE + p.pos.y;
        const isOppToBall = ball.lastTouchTeam === null || p.team !== ball.lastTouchTeam;
        const minLegDeflectSpd = isOppToBall
          ? Math.min(1.55, COLLISION_CCD_DEFLECT_MIN_SPEED)
          : 1.85;
        if (
          !isUpperBodyBall &&
          !isStandingUnprepared &&
          facingBallDot > 0.30 &&
          p.slideTimer <= 0 &&
          p.tackleCooldown <= 0 &&
          ballSpeed <= minLegDeflectSpd
        ) {
          // Very slow rolling ground ball directly in front of feet: yield to foot-contact trap
          continue;
        }
        if (isUpperBodyBall && ballSpeed <= 0.25 && p.tackleCooldown <= 0) {
          continue;
        }
      }

      const backShift = 1.0 - alpha0;
      const shiftX = capsules.prevInitialized[pid]
        ? (p.pos.x - capsules.prevPosX[pid]) * backShift
        : 0;
      const shiftY = capsules.prevInitialized[pid]
        ? (p.pos.y - capsules.prevPosY[pid]) * backShift
        : 0;
      const shiftZ = capsules.prevInitialized[pid]
        ? (p.pos.z - capsules.prevPosZ[pid]) * backShift
        : 0;

      const base = pid * CAPSULES_PER_PLAYER;
      for (let c = 0; c < CAPSULES_PER_PLAYER; c++) {
        const idx = base + c;
        if (capsules.active[idx] === 0) continue;

        const cvx = capsules.vx[idx];
        const cvy = capsules.vy[idx];
        const cvz = capsules.vz[idx];
        const relDx = dx - cvx * subDt;
        const relDy = dy - cvy * subDt;
        const relDz = dz - cvz * subDt;
        const rvx = vx - cvx;
        const rvy = vy - cvy;
        const rvz = vz - cvz;
        const combinedR = BALL_EFFECTIVE_VISUAL_RADIUS + capsules.radius[idx];

        sweepSphereVsCapsuleSegmentZeroGC(
          p0x,
          p0y,
          p0z,
          relDx,
          relDy,
          relDz,
          rvx,
          rvy,
          rvz,
          capsules.ax[idx] - shiftX,
          capsules.ay[idx] - shiftY,
          capsules.az[idx] - shiftZ,
          capsules.bx[idx] - shiftX,
          capsules.by[idx] - shiftY,
          capsules.bz[idx] - shiftZ,
          combinedR
        );

        if (_sweepScratch.hit && (!_bestHit.hit || _sweepScratch.u < _bestHit.u)) {
          _bestHit.hit = true;
          _bestHit.kind = BallCCDHitKind.ATHLETE;
          _bestHit.u = _sweepScratch.u;
          _bestHit.nx = _sweepScratch.nx;
          _bestHit.ny = _sweepScratch.ny;
          _bestHit.nz = _sweepScratch.nz;
          _bestHit.qx = _sweepScratch.qx + cvx * (_sweepScratch.u * subDt);
          _bestHit.qy = _sweepScratch.qy + cvy * (_sweepScratch.u * subDt);
          _bestHit.qz = _sweepScratch.qz + cvz * (_sweepScratch.u * subDt);
          _bestHit.combinedRadius = combinedR;
          _bestHit.entityIndex = pid;
          _bestHit.capVx = cvx;
          _bestHit.capVy = cvy;
          _bestHit.capVz = cvz;
        }
      }
    }
  }

  // 2. 4 Hinged Corner-Flag Poles
  const flagCombinedR = BALL_RADIUS + CORNER_FLAG_RADIUS;
  for (let f = 0; f < CORNER_FLAG_COUNT; f++) {
    const bx = rt.cornerFlags.baseX[f];
    const bz = rt.cornerFlags.baseZ[f];
    if (Math.abs(p0x - bx) > 2.2 && Math.abs(p1x - bx) > 2.2) {
      continue;
    }
    if (Math.abs(p0z - bz) > 2.2 && Math.abs(p1z - bz) > 2.2) {
      continue;
    }

    getCornerFlagTipZeroGC(rt, f, _flagTipScratch);
    sweepSphereVsCapsuleSegmentZeroGC(
      p0x,
      p0y,
      p0z,
      dx,
      dy,
      dz,
      vx,
      vy,
      vz,
      bx,
      0,
      bz,
      _flagTipScratch.x,
      _flagTipScratch.y,
      _flagTipScratch.z,
      flagCombinedR
    );

    if (_sweepScratch.hit && (!_bestHit.hit || _sweepScratch.u < _bestHit.u)) {
      _bestHit.hit = true;
      _bestHit.kind = BallCCDHitKind.CORNER_FLAG;
      _bestHit.u = _sweepScratch.u;
      _bestHit.nx = _sweepScratch.nx;
      _bestHit.ny = _sweepScratch.ny;
      _bestHit.nz = _sweepScratch.nz;
      _bestHit.qx = _sweepScratch.qx;
      _bestHit.qy = _sweepScratch.qy;
      _bestHit.qz = _sweepScratch.qz;
      _bestHit.combinedRadius = flagCombinedR;
      _bestHit.entityIndex = f;
      _bestHit.capVx = 0;
      _bestHit.capVy = 0;
      _bestHit.capVz = 0;
    }
  }

  // 3. 6 Rear Goal Stanchion Capsules
  const stanchionCombinedR = BALL_RADIUS + STANCHION_RADIUS;
  for (let s = 0; s < REAR_GOAL_STANCHIONS.length; s++) {
    const st = REAR_GOAL_STANCHIONS[s];
    if (Math.abs(p0x - st.ax) > 2.0 && Math.abs(p1x - st.ax) > 2.0) {
      continue;
    }
    sweepSphereVsCapsuleSegmentZeroGC(
      p0x,
      p0y,
      p0z,
      dx,
      dy,
      dz,
      vx,
      vy,
      vz,
      st.ax,
      st.ay,
      st.az,
      st.bx,
      st.by,
      st.bz,
      stanchionCombinedR
    );

    if (_sweepScratch.hit && (!_bestHit.hit || _sweepScratch.u < _bestHit.u)) {
      _bestHit.hit = true;
      _bestHit.kind = BallCCDHitKind.STANCHION;
      _bestHit.u = _sweepScratch.u;
      _bestHit.nx = _sweepScratch.nx;
      _bestHit.ny = _sweepScratch.ny;
      _bestHit.nz = _sweepScratch.nz;
      _bestHit.qx = _sweepScratch.qx;
      _bestHit.qy = _sweepScratch.qy;
      _bestHit.qz = _sweepScratch.qz;
      _bestHit.combinedRadius = stanchionCombinedR;
      _bestHit.entityIndex = s;
      _bestHit.capVx = 0;
      _bestHit.capVy = 0;
      _bestHit.capVz = 0;
    }
  }

  return _bestHit;
}

/**
 * Resolves full 6-DOF rigid-sphere normal + Coulomb tangential impulse and angular spin transfer
 * `omega += (r_c x J_t) / BALL_INERTIA` on the winning CCD hit (athlete, corner flag, or stanchion).
 */
export function resolveBallRigidBodyCCDImpact(
  state: MatchEngineState,
  rt: CollisionRigidBodyRuntime,
  hit: BallCCDHitResult
): void {
  const { ball, players, sounds } = state;
  const hitAthlete =
    hit.kind === BallCCDHitKind.ATHLETE && hit.entityIndex >= 0 ? players[hit.entityIndex] : null;
  let nx = hit.nx;
  let ny = hit.ny;
  let nz = hit.nz;
  const isStandingAthleteHit =
    hitAthlete !== null &&
    hitAthlete.slideTimer <= 0 &&
    hitAthlete.diveTimer <= 0;
  const relHitY = hitAthlete !== null ? hit.qy - hitAthlete.pos.y : 0;
  const isLowShinOrFootHit =
    isStandingAthleteHit && relHitY < 0.42 * PLAYER_HEIGHT_SCALE;
  const isSoftTorsoHit =
    isStandingAthleteHit &&
    relHitY >= 0.42 * PLAYER_HEIGHT_SCALE &&
    relHitY <= 1.08 * PLAYER_HEIGHT_SCALE;
  const isCraniumOrUpperHit =
    isStandingAthleteHit && relHitY > 1.08 * PLAYER_HEIGHT_SCALE;

  if (isLowShinOrFootHit && ny > 0.06) {
    // Driven ground passes hitting shins/feet deflect along the turf instead of popping into the air
    ny = 0.04;
    const nLen = Math.hypot(nx, ny, nz) || 1.0;
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;
  } else if (isSoftTorsoHit && ny > -0.10) {
    // Soft chest/abdomen/back tissue absorbs energy and directs rebound gently downward toward turf
    ny = -0.12;
    const nLen = Math.hypot(nx, ny, nz) || 1.0;
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;
  }

  const prevBallVy = ball.vel.y;
  const rvx = ball.vel.x - hit.capVx;
  const rvy = ball.vel.y - hit.capVy;
  const rvz = ball.vel.z - hit.capVz;
  const vDotN = rvx * nx + rvy * ny + rvz * nz;
  if (vDotN >= 0) return;

  const rapidRepeatHit = hit.kind === BallCCDHitKind.ATHLETE && rt.selfHitGuardTimer > 0.01;
  const athleteZoneRestitution = isSoftTorsoHit
    ? 0.14
    : isLowShinOrFootHit
      ? 0.28
      : isCraniumOrUpperHit
        ? 0.36
        : 0.18;
  const athleteZoneMu = isSoftTorsoHit ? 0.44 : isLowShinOrFootHit ? 0.36 : 0.32;
  const restitution =
    hit.kind === BallCCDHitKind.STANCHION
      ? STANCHION_RESTITUTION
      : hit.kind === BallCCDHitKind.CORNER_FLAG
        ? 0.42
        : rapidRepeatHit
          ? 0.09
          : athleteZoneRestitution;
  const mu =
    hit.kind === BallCCDHitKind.STANCHION
      ? 0.22
      : hit.kind === BallCCDHitKind.CORNER_FLAG
        ? 0.28
        : athleteZoneMu;

  const invTargetMass = hitAthlete ? 1.0 / Math.max(40, hitAthlete.massKg || 78) : 0.0;
  const reducedNormalMass = 1.0 / (1.0 / BALL_MASS + invTargetMass);
  const jNormal = -(1.0 + restitution) * reducedNormalMass * vDotN;

  const rcx = -BALL_RADIUS * nx;
  const rcy = -BALL_RADIUS * ny;
  const rcz = -BALL_RADIUS * nz;

  const wxRcx = ball.spin.y * rcz - ball.spin.z * rcy;
  const wxRcy = ball.spin.z * rcx - ball.spin.x * rcz;
  const wxRcz = ball.spin.x * rcy - ball.spin.y * rcx;

  const vcx = rvx + wxRcx;
  const vcy = rvy + wxRcy;
  const vcz = rvz + wxRcz;

  const vcDotN = vcx * nx + vcy * ny + vcz * nz;
  const vtx = vcx - vcDotN * nx;
  const vty = vcy - vcDotN * ny;
  const vtz = vcz - vcDotN * nz;
  const vtSpeed = Math.hypot(vtx, vty, vtz);

  let jTx = 0;
  let jTy = 0;
  let jTz = 0;
  if (vtSpeed > 1e-5) {
    const invTangEffMass = (1.0 + 1.0 / BALL_GYRATION_ALPHA) / BALL_MASS + invTargetMass;
    const jStick = vtSpeed / invTangEffMass;
    const jTangMag = Math.min(jStick, mu * jNormal);
    jTx = -jTangMag * (vtx / vtSpeed);
    jTy = -jTangMag * (vty / vtSpeed);
    jTz = -jTangMag * (vtz / vtSpeed);
  }

  const jTotalX = jNormal * nx + jTx;
  const jTotalY = jNormal * ny + jTy;
  const jTotalZ = jNormal * nz + jTz;

  ball.vel.x += jTotalX / BALL_MASS;
  ball.vel.y += jTotalY / BALL_MASS;
  ball.vel.z += jTotalZ / BALL_MASS;

  if (isLowShinOrFootHit) {
    const maxShinVy = Math.max(0.48, prevBallVy + 0.35);
    if (ball.vel.y > maxShinVy) {
      ball.vel.y = maxShinVy;
    }
  } else if (isSoftTorsoHit) {
    if (ball.vel.y > -0.25) {
      ball.vel.y = Math.min(0.15, ball.vel.y * 0.25 - 0.35);
    }
    if (prevBallVy >= -1.0 && ball.vel.y < -0.95) {
      ball.vel.y = -0.95;
    }
  }

  // Anti-tic-tac energy absorption on consecutive rapid body deflections
  if (rapidRepeatHit) {
    ball.vel.x *= 0.68;
    ball.vel.y *= 0.72;
    ball.vel.z *= 0.68;
  }

  const tauX = rcy * jTz - rcz * jTy;
  const tauY = rcz * jTx - rcx * jTz;
  const tauZ = rcx * jTy - rcy * jTx;
  ball.spin.x += tauX / BALL_INERTIA;
  ball.spin.y += tauY / BALL_INERTIA;
  ball.spin.z += tauZ / BALL_INERTIA;

  ball.impactDeform = Math.max(ball.impactDeform, Math.min(1.0, Math.abs(vDotN) * 0.04));
  rt.telemetry.ccdBallHits++;

  if (hit.kind === BallCCDHitKind.ATHLETE) {
    const p = players[hit.entityIndex];
    if (p) {
      const invPlayerMass = 1.0 / Math.max(40, p.massKg || 78);
      const recoilMag = Math.hypot(jTotalX, jTotalZ) * invPlayerMass;
      const pCleatLocked =
        Math.hypot(p.vel.x, p.vel.z) < 0.05 && p.pos.y <= 0.02 && p.slideTimer <= 0;
      if (!pCleatLocked || recoilMag > 0.14) {
        p.vel.x -= jTotalX * invPlayerMass;
        p.vel.z -= jTotalZ * invPlayerMass;
      }

      if (recoilMag > 0.04) {
        injectCoMPerturbation(p, -nx * Math.min(0.35, recoilMag * 1.4), -nz * Math.min(0.35, recoilMag * 1.4));
        p.jostleImpulse = Math.max(p.jostleImpulse, Math.min(0.85, recoilMag * 3.0));
      }

      const prevTeam = ball.lastTouchTeam;
      const isPassiveDeflectionTowardOwnGoal =
        p.team !== prevTeam &&
        ball.vel.x * (p.team === TeamSide.HOME ? -1 : 1) > 1.5;
      if (!isPassiveDeflectionTowardOwnGoal) {
        ball.lastTouchTeam = p.team;
        ball.lastTouchPlayerId = p.id;
      }
      ball.targetReceiverId = null;
      ball.stealImmunityTimer = Math.max(ball.stealImmunityTimer, 0.09);
      rt.selfHitGuardTimer = Math.max(BALL_SELF_HIT_GUARD_SEC, 0.16);
      rt.lastTrackedTouchPlayerId = p.id;

      const touchKind = p.team !== prevTeam ? 'OPPONENT_DEFLECTION' : 'CONTROLLED_PLAY';
      onRefereeBallTouch(state, p, touchKind, hit.u);

      if (Math.abs(vDotN) > 14.0) {
        sounds.kickHeavy = true;
        sounds.bodyThud = true;
      } else {
        sounds.kickLight = true;
      }
    }
  } else if (hit.kind === BallCCDHitKind.CORNER_FLAG) {
    applyImpulseToCornerFlag(rt, hit.entityIndex, -jTotalX, -jTotalZ, hit.qy);
    sounds.kickLight = true;
  } else if (hit.kind === BallCCDHitKind.STANCHION) {
    sounds.postHit = true;
  }
}

// ============================================================================
// COLLISION MASTERY v1.1 API (Boot Seeding, Player Deflection, Exterior Net,
// Loose-Ball Arbitration, Dribble Clamping, Swept Tackle Order)
// ============================================================================

/**
 * Seeds prevBootX/Z on tackle initiation so frame-0 swept boot segments
 * never originate at (0, 0).
 */
export function seedPlayerBootPosZeroGC(
  state: MatchEngineState,
  player: PlayerState,
  bootX: number,
  bootZ: number
): void {
  const rt = getOrCreateCollisionRuntime(state);
  const slot = (player.team === TeamSide.HOME ? 0 : 11) + player.index;
  if (slot >= 0 && slot < 22) {
    rt.prevBootX[slot] = finiteOr(bootX, player.pos.x);
    rt.prevBootZ[slot] = finiteOr(bootZ, player.pos.z);
  }
}

export function sweepBallAgainstPlayersZeroGC(
  state: MatchEngineState,
  p0x: number,
  p0y: number,
  p0z: number,
  p1x: number,
  p1y: number,
  p1z: number,
  vx: number,
  vy: number,
  vz: number,
  outHit: SweptBallPlayerHit
): boolean {
  outHit.hit = false;
  outHit.u = 1.0;
  outHit.playerIndex = -1;

  const { players, ball } = state;
  const dx = p1x - p0x;
  const dy = p1y - p0y;
  const dz = p1z - p0z;
  const ballSpeed = Math.hypot(vx, vy, vz);
  // Broadphase envelope uses visual match-ball radius so outer leather deflects off athlete surfaces without sinking inside meshes
  const broadCombinedR = PLAYER_RADIUS * 0.80 + BALL_EFFECTIVE_VISUAL_RADIUS;
  const legR = PLAYER_RADIUS * 0.42 + BALL_EFFECTIVE_VISUAL_RADIUS;
  const torsoR = PLAYER_RADIUS * 0.74 + BALL_EFFECTIVE_VISUAL_RADIUS;
  const headR = PLAYER_RADIUS * 0.46 + BALL_EFFECTIVE_VISUAL_RADIUS;

  const minX = (p0x < p1x ? p0x : p1x) - broadCombinedR;
  const maxX = (p0x > p1x ? p0x : p1x) + broadCombinedR;
  const minZ = (p0z < p1z ? p0z : p1z) - broadCombinedR;
  const maxZ = (p0z > p1z ? p0z : p1z) + broadCombinedR;

  const wallIds = state.activeRestart ? state.activeRestart.wallPlayerIds : null;

  for (let i = 0; i < players.length; i++) {
    const p = players[i];

    if (isPlayerSentOff(state, p.id) || Math.abs(p.pos.z) > PITCH_HALF_W + 1.8) {
      continue;
    }
    if (p.id === ball.lastTouchPlayerId && ball.stealImmunityTimer > 0) {
      continue;
    }
    if (p.role === PlayerRole.GK) {
      const ownGoalX = (p.team === TeamSide.HOME ? -1 : 1) * PITCH_HALF_L;
      if (Math.abs(p.pos.x - ownGoalX) < PENALTY_BOX_DEPTH && Math.abs(p.pos.z) < PENALTY_BOX_WIDTH * 0.5) {
        continue;
      }
    }

    if (p.pos.x < minX || p.pos.x > maxX || p.pos.z < minZ || p.pos.z > maxZ) {
      continue;
    }

    const yMin = p.pos.y;
    const hTot =
      p.slideTimer > 0
        ? COLLISION_SLIDE_HEIGHT_M
        : (p.heightM || 1.82) * PLAYER_HEIGHT_SCALE;
    const yMax = yMin + hTot;

    // Pick anatomically calibrated zone radius based on mid-sweep elevation so balls pass cleanly through tight gaps
    const midY = 0.5 * (p0y + p1y) - yMin;
    const zoneRadius =
      p.slideTimer > 0
        ? torsoR
        : midY >= hTot * 0.78
          ? headR
          : midY >= hTot * 0.36
            ? torsoR
            : legR;
    const rSq = zoneRadius * zoneRadius;

    const mx = p0x - p.pos.x;
    const mz = p0z - p.pos.z;
    const a = dx * dx + dz * dz;
    const b = 2.0 * (mx * dx + mz * dz);
    const c = mx * mx + mz * mz - rSq;

    let uHit = -1;
    if (c <= 0) {
      uHit = 0;
    } else if (a > 1e-10) {
      const disc = b * b - 4.0 * a * c;
      if (disc >= 0) {
        const root = (-b - Math.sqrt(disc)) / (2.0 * a);
        if (root >= 0 && root <= 1.0) {
          uHit = root;
        }
      }
    }

    if (uHit < 0 || (outHit.hit && uHit >= outHit.u)) continue;

    const qx = p0x + dx * uHit;
    const qy = p0y + dy * uHit;
    const qz = p0z + dz * uHit;

    if (qy < yMin - BALL_RADIUS || qy > yMax + BALL_RADIUS) continue;

    const nxRaw = qx - p.pos.x;
    const nzRaw = qz - p.pos.z;
    const nLen = Math.hypot(nxRaw, nzRaw);
    const nx = nLen > 1e-5 ? nxRaw / nLen : -Math.sign(vx || 1);
    const nz = nLen > 1e-5 ? nzRaw / nLen : 0;

    const relVx = vx - p.vel.x;
    const relVz = vz - p.vel.z;
    if (relVx * nx + relVz * nz >= 0) continue;

    const relY = qy - yMin;
    const zone: BodyHitZone =
      relY >= hTot * 0.78 ? 'HEAD' : relY >= hTot * 0.36 ? 'TORSO' : 'LEGS';

    let isWall = false;
    if (wallIds) {
      for (let w = 0; w < wallIds.length; w++) {
        if (wallIds[w] === p.id) {
          isWall = true;
          break;
        }
      }
    }
    const isOppToBall = ball.lastTouchTeam === null || p.team !== ball.lastTouchTeam;
    const isIntendedReceiver = p.id === ball.targetReceiverId;
    const isUpperBodyHit = zone === 'TORSO' || zone === 'HEAD';
    const shouldDeflect =
      isWall ||
      (!isIntendedReceiver && isUpperBodyHit && ballSpeed > 0.35) ||
      (!isIntendedReceiver &&
        (isOppToBall ? ballSpeed > COLLISION_CCD_DEFLECT_MIN_SPEED : ballSpeed > 3.6)) ||
      (isIntendedReceiver && ballSpeed >= RECEIVER_TRAP_MAX_SPEED) ||
      p.tackleCooldown > 0 ||
      p.slideTimer > 0;

    if (!shouldDeflect) continue;

    outHit.hit = true;
    outHit.u = uHit;
    outHit.playerIndex = i;
    outHit.zone = zone;
    outHit.nx = nx;
    outHit.ny = 0;
    outHit.nz = nz;
    outHit.qx = qx;
    outHit.qy = qy;
    outHit.qz = qz;
  }

  return outHit.hit;
}

export function resolveBallPlayerDeflectionZeroGC(
  state: MatchEngineState,
  hit: SweptBallPlayerHit,
  _subDt: number
): void {
  const { ball, players, sounds } = state;
  const p = players[hit.playerIndex];
  if (!p) return;

  const rt = getOrCreateCollisionRuntime(state);
  const params = COLLISION_BODY_ZONE_PARAMS[hit.zone];
  const rapidRepeatHit = rt.selfHitGuardTimer > 0.01;
  const effE = rapidRepeatHit ? params.e * 0.55 : params.e;
  const nx = hit.nx;
  const ny = hit.ny;
  const nz = hit.nz;

  const relVx = ball.vel.x - p.vel.x;
  const relVy = ball.vel.y;
  const relVz = ball.vel.z - p.vel.z;
  const vRelDotN = relVx * nx + relVy * ny + relVz * nz;
  if (vRelDotN >= 0) return;

  const invPlayerMass = 1.0 / Math.max(45, p.massKg || 78);
  const reducedNormalMass = 1.0 / (1.0 / BALL_MASS + invPlayerMass);
  const jNormal = -(1.0 + effE) * reducedNormalMass * vRelDotN;

  const rcx = -BALL_EFFECTIVE_VISUAL_RADIUS * nx;
  const rcy = -BALL_EFFECTIVE_VISUAL_RADIUS * ny;
  const rcz = -BALL_EFFECTIVE_VISUAL_RADIUS * nz;

  const wxRcx = ball.spin.y * rcz - ball.spin.z * rcy;
  const wxRcy = ball.spin.z * rcx - ball.spin.x * rcz;
  const wxRcz = ball.spin.x * rcy - ball.spin.y * rcx;

  const vcx = relVx + wxRcx;
  const vcy = relVy + wxRcy;
  const vcz = relVz + wxRcz;

  const vcDotN = vcx * nx + vcy * ny + vcz * nz;
  const vtx = vcx - vcDotN * nx;
  const vty = vcy - vcDotN * ny;
  const vtz = vcz - vcDotN * nz;
  const vtSpeed = Math.hypot(vtx, vty, vtz);

  let jTx = 0;
  let jTy = 0;
  let jTz = 0;
  if (vtSpeed > 1e-5) {
    const invTangEffMass = (1.0 + 1.0 / BALL_GYRATION_ALPHA) / BALL_MASS + invPlayerMass;
    const jStick = vtSpeed / invTangEffMass;
    const jTangMag = Math.min(jStick, params.mu * jNormal);
    jTx = -jTangMag * (vtx / vtSpeed);
    jTy = -jTangMag * (vty / vtSpeed);
    jTz = -jTangMag * (vtz / vtSpeed);
  }

  ball.vel.x = finiteOr(ball.vel.x + (jNormal * nx + jTx) / BALL_MASS, 0);
  ball.vel.y = finiteOr(ball.vel.y + (jNormal * ny + jTy) / BALL_MASS, 0);
  ball.vel.z = finiteOr(ball.vel.z + (jNormal * nz + jTz) / BALL_MASS, 0);

  if (p.slideTimer <= 0 && ball.pos.y < p.pos.y + 0.84 * PLAYER_HEIGHT_SCALE) {
    if (ball.vel.y > 1.75) {
      ball.vel.y = 1.75 + (ball.vel.y - 1.75) * 0.14;
    }
    // Natural soft tissue abdomen/chest damping pushes torso rebounds downward onto the grass
    if (hit.zone === 'TORSO' && ball.pos.y > p.pos.y + 0.42 * PLAYER_HEIGHT_SCALE) {
      ball.vel.y = Math.min(ball.vel.y, 0.85) - 0.55;
    }
  }

  // Dampen rapid back-to-back deflections so crowded tackles never turn into tic-tac pinball
  if (rapidRepeatHit) {
    ball.vel.x *= 0.68;
    ball.vel.y *= 0.72;
    ball.vel.z *= 0.68;
  }

  const tauX = rcy * jTz - rcz * jTy;
  const tauY = rcz * jTx - rcx * jTz;
  const tauZ = rcx * jTy - rcy * jTx;
  ball.spin.x = finiteOr(ball.spin.x + tauX / BALL_INERTIA, 0);
  ball.spin.y = finiteOr(ball.spin.y + tauY / BALL_INERTIA, 0);
  ball.spin.z = finiteOr(ball.spin.z + tauZ / BALL_INERTIA, 0);

  const isPassiveDeflectionTowardOwnGoal2 =
    p.team !== ball.lastTouchTeam &&
    ball.vel.x * (p.team === TeamSide.HOME ? -1 : 1) > 1.5;
  if (!isPassiveDeflectionTowardOwnGoal2) {
    ball.lastTouchTeam = p.team;
    ball.lastTouchPlayerId = p.id;
  }
  ball.targetReceiverId = null;
  ball.stealImmunityTimer = Math.max(ball.stealImmunityTimer, 0.09);
  ball.impactDeform = clampScalar(Math.abs(vRelDotN) * 0.035, 0.35, 0.96);
  rt.telemetry.ccdBallHits++;
  rt.selfHitGuardTimer = Math.max(BALL_SELF_HIT_GUARD_SEC, 0.16);
  rt.lastTrackedTouchPlayerId = p.id;

  const recoil = clampScalar((jNormal / Math.max(50, p.massKg)) * 0.95, 0.04, 0.42);
  injectCoMPerturbation(p, -nx * recoil, -nz * recoil);
  p.jostleImpulse = Math.max(p.jostleImpulse, clampScalar(recoil * 1.4, 0.15, 0.7));

  if (hit.zone === 'HEAD') {
    sounds.headerThud = true;
  } else {
    sounds.bodyThud = true;
  }

  onRefereeBallTouch(state, p, 'OPPONENT_DEFLECTION');
}

export function checkSweptExteriorGoalNetZeroGC(
  ball: BallState,
  p0x: number,
  p0y: number,
  p0z: number,
  p1x: number,
  p1y: number,
  p1z: number,
  vx: number,
  vy: number,
  vz: number,
  outHit: SweptExteriorNetHit
): boolean {
  outHit.hit = false;
  outHit.u = 1.0;

  if (ball.inGoalNet !== null) {
    return false;
  }

  const dx = p1x - p0x;
  const dy = p1y - p0y;
  const dz = p1z - p0z;

  for (let s = -1; s <= 1; s += 2) {
    const xFront = PITCH_HALF_L;
    const xBack = PITCH_HALF_L + GOAL_DEPTH;
    const netSideHalfW = GOAL_HALF_W + GOALPOST_RADIUS;

    for (let zSign = -1; zSign <= 1; zSign += 2) {
      const planeZ = zSign * (netSideHalfW + BALL_RADIUS);
      if (vz * zSign < -1e-4) {
        const d0 = (p0z - planeZ) * zSign;
        const d1 = (p1z - planeZ) * zSign;
        if (d0 >= -0.05 && d1 <= 0) {
          const denom = d0 - d1;
          const u = denom > 1e-6 ? clampScalar(d0 / denom, 0, 1) : 0;
          const qx = p0x + dx * u;
          const qy = p0y + dy * u;
          const qxS = qx * s;
          if (
            qxS >= xFront - BALL_RADIUS &&
            qxS <= xBack + BALL_RADIUS &&
            qy >= 0 &&
            qy <= GOAL_HEIGHT + GOALPOST_RADIUS + BALL_RADIUS &&
            (!outHit.hit || u < outHit.u)
          ) {
            outHit.hit = true;
            outHit.u = u;
            outHit.nx = 0;
            outHit.ny = 0;
            outHit.nz = zSign;
            outHit.qx = qx;
            outHit.qy = qy;
            outHit.qz = planeZ + zSign * 0.002;
          }
        }
      }
    }

    if (vx * s < -1e-4) {
      const planeX = s * (xBack + BALL_RADIUS);
      const d0 = (p0x - planeX) * s;
      const d1 = (p1x - planeX) * s;
      if (d0 >= -0.05 && d1 <= 0) {
        const denom = d0 - d1;
        const u = denom > 1e-6 ? clampScalar(d0 / denom, 0, 1) : 0;
        const qy = p0y + dy * u;
        const qz = p0z + dz * u;
        if (
          Math.abs(qz) <= netSideHalfW + BALL_RADIUS &&
          qy >= 0 &&
          qy <= GOAL_HEIGHT + GOALPOST_RADIUS + BALL_RADIUS &&
          (!outHit.hit || u < outHit.u)
        ) {
          outHit.hit = true;
          outHit.u = u;
          outHit.nx = s;
          outHit.ny = 0;
          outHit.nz = 0;
          outHit.qx = planeX + s * 0.002;
          outHit.qy = qy;
          outHit.qz = qz;
        }
      }
    }

    if (vy < -1e-4) {
      const planeY = GOAL_HEIGHT + GOALPOST_RADIUS + BALL_RADIUS;
      const d0 = p0y - planeY;
      const d1 = p1y - planeY;
      if (d0 >= -0.05 && d1 <= 0) {
        const denom = d0 - d1;
        const u = denom > 1e-6 ? clampScalar(d0 / denom, 0, 1) : 0;
        const qx = p0x + dx * u;
        const qz = p0z + dz * u;
        const qxS = qx * s;
        if (
          qxS >= xFront &&
          qxS <= xBack + BALL_RADIUS &&
          Math.abs(qz) <= netSideHalfW + BALL_RADIUS &&
          (!outHit.hit || u < outHit.u)
        ) {
          outHit.hit = true;
          outHit.u = u;
          outHit.nx = 0;
          outHit.ny = 1;
          outHit.nz = 0;
          outHit.qx = qx;
          outHit.qy = planeY + 0.002;
          outHit.qz = qz;
        }
      }
    }
  }

  return outHit.hit;
}

export function applyExteriorNetReflectionZeroGC(
  ball: BallState,
  hit: SweptExteriorNetHit
): void {
  const vn = ball.vel.x * hit.nx + ball.vel.y * hit.ny + ball.vel.z * hit.nz;
  if (vn >= 0) return;

  const vtx = ball.vel.x - vn * hit.nx;
  const vty = ball.vel.y - vn * hit.ny;
  const vtz = ball.vel.z - vn * hit.nz;

  const bounceVn = -vn * COLLISION_EXTERIOR_NET_RESTITUTION;
  ball.vel.x = finiteOr(bounceVn * hit.nx + vtx * 0.45, 0);
  ball.vel.y = finiteOr(bounceVn * hit.ny + vty * 0.45, 0);
  ball.vel.z = finiteOr(bounceVn * hit.nz + vtz * 0.45, 0);
  ball.spin.x *= 0.4;
  ball.spin.y *= 0.4;
  ball.spin.z *= 0.4;
}

export function arbitrateLooseBallContactZeroGC(
  state: MatchEngineState
): PlayerState | null {
  const { players, ball } = state;
  const isSelfCushionGroundPickupReady =
    ball.ownerId === null &&
    ball.targetReceiverId !== null &&
    ball.targetReceiverId === ball.lastTouchPlayerId &&
    ball.pos.y <= BALL_RADIUS + 0.18;
  if (ball.ownerId !== null || (ball.stealImmunityTimer > 0 && !isSelfCushionGroundPickupReady)) {
    return null;
  }

  const ballHorizSpd = Math.hypot(ball.vel.x, ball.vel.z);
  const reachRadius = PLAYER_RADIUS + BALL_RADIUS + 0.14;
  let bestPlayer: PlayerState | null = null;
  let bestIdx = -1;
  let bestScore = -Infinity;

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.tackleCooldown > 0 || p.slideTimer > 0 || isPlayerSentOff(state, p.id)) {
      continue;
    }
    if (ball.stealImmunityTimer > 0 && p.id !== ball.targetReceiverId) {
      continue;
    }

    const realRtArb = getOrCreateRealismRuntime(state);
    if (
      realRtArb.restartDoubleTouchGuardSec > 0 &&
      p.id === realRtArb.restartDoubleTouchPlayerId &&
      ball.lastTouchPlayerId === p.id
    ) {
      continue;
    }
    const pSlotArb = getPlayerSlot(p);
    const prepBand =
      pSlotArb >= 0 && realRtArb.aerialPrepTimer22[pSlotArb] > 0.01
        ? realRtArb.aerialPrepBand22[pSlotArb]
        : 0;
    const dx = ball.pos.x - p.pos.x;
    const dz = ball.pos.z - p.pos.z;
    const dXZ = Math.hypot(dx, dz);
    const isTargeted = p.id === ball.targetReceiverId;
    const maxBallHeight =
      (isTargeted || prepBand === 3 || p.pos.y > 0.04 ? 1.64 : 1.48) * PLAYER_HEIGHT_SCALE + p.pos.y;

    const dirX = dXZ > 1e-4 ? dx / dXZ : Math.cos(p.facing);
    const dirZ = dXZ > 1e-4 ? dz / dXZ : Math.sin(p.facing);
    const approachSpd = p.vel.x * dirX + p.vel.z * dirZ;
    const pHorizSpd = Math.hypot(p.vel.x, p.vel.z);
    const facingAlign = Math.cos(p.facing) * dirX + Math.sin(p.facing) * dirZ;
    const isRunnerActiveSprint = p.isSprinting || pHorizSpd >= 2.8;
    const isActiveFacingIntercept =
      (facingAlign > 0.14 || (isRunnerActiveSprint && facingAlign > -0.35)) &&
      (pHorizSpd > 0.55 || approachSpd > 0.30 || prepBand !== 0) &&
      ballHorizSpd <= 22.0;
    const isReflexOutstretchedCut =
      (p.tacticalIntent === TacticalIntent.CUT_PASS_LANE ||
        p.animAction === PlayerAnimAction.LIGHT_TACKLE ||
        (p.tacticalIntent === TacticalIntent.PRESS_BALL && (approachSpd > 0.28 || pHorizSpd > 0.9))) &&
      facingAlign > -0.24 &&
      ballHorizSpd <= 23.0 &&
      (pHorizSpd > 0.28 || approachSpd > 0.20 || p.animAction === PlayerAnimAction.LIGHT_TACKLE);
    const isActivelyLungingToCut =
      isTargeted ||
      prepBand !== 0 ||
      isReflexOutstretchedCut ||
      (isRunnerActiveSprint && facingAlign > -0.45 && ballHorizSpd <= 24.0) ||
      (p.team === ball.lastTouchTeam && (approachSpd > 0.48 || p.isSprinting || pHorizSpd > 1.1)) ||
      ((p.tacticalIntent === TacticalIntent.CUT_PASS_LANE ||
        p.tacticalIntent === TacticalIntent.PRESS_BALL) &&
        isActiveFacingIntercept) ||
      (p.team !== ball.lastTouchTeam && isActiveFacingIntercept && approachSpd > 0.45);

    // Calibrated raised-foot & thigh-reach band for shin-to-waist bouncing balls (0.21..0.78 * H, rising or falling up to 6.2 m/s)
    const relBallH = ball.pos.y - p.pos.y;
    const isBoundCatchJump =
      (p.pos.y > 0.03 || p.jumpVelY > 0.35) &&
      relBallH <= 1.62 * PLAYER_HEIGHT_SCALE &&
      facingAlign > -0.25 &&
      ballHorizSpd <= 25.0 &&
      (p.animAction === PlayerAnimAction.LIGHT_TACKLE ||
        p.animAction === PlayerAnimAction.TRAP ||
        prepBand === 3 ||
        approachSpd > 0.55 ||
        isTargeted);
    const isRaisedFootHeight =
      relBallH >= 0.21 * PLAYER_HEIGHT_SCALE &&
      relBallH <= 0.78 * PLAYER_HEIGHT_SCALE &&
      ball.vel.y <= 6.2;
    const canRaisedFootCutOrTrap =
      isRaisedFootHeight &&
      facingAlign > -0.15 &&
      ballHorizSpd <= 21.0 &&
      (isTargeted ||
        prepBand === 1 ||
        isBoundCatchJump ||
        isReflexOutstretchedCut ||
        isActivelyLungingToCut ||
        approachSpd > 0.24 ||
        pHorizSpd > 0.75);
    const raisedFootReachBonus = canRaisedFootCutOrTrap ? 0.16 : 0;
    const aerialPrepReachBonus = prepBand !== 0 && facingAlign > 0.15 ? 0.16 : 0;

    const targetedStrideBoost = isTargeted ? (pHorizSpd > 0.85 ? 0.24 : 0.16) : 0;
    const reflexReachBoost = isBoundCatchJump
      ? 0.34
      : isReflexOutstretchedCut
        ? 0.24
        : p.animAction === PlayerAnimAction.LIGHT_TACKLE
          ? 0.08
          : 0;
    const effectiveReach = isActivelyLungingToCut || isBoundCatchJump
      ? reachRadius + (isRunnerActiveSprint ? 0.20 : 0.09) + targetedStrideBoost + reflexReachBoost + raisedFootReachBonus + aerialPrepReachBonus
      : !isTargeted && ballHorizSpd > 13.5 && pHorizSpd < 0.65 && approachSpd < 0.35
        ? PLAYER_RADIUS * 0.72 + BALL_RADIUS + 0.03 + raisedFootReachBonus * 0.5
        : reachRadius + (isActiveFacingIntercept ? 0.09 : 0) + reflexReachBoost + raisedFootReachBonus + aerialPrepReachBonus;
    if (dXZ > effectiveReach || ball.pos.y > maxBallHeight) continue;

    // Strict anatomical 3D planted-boot contact applies to stationary/non-lunging players on ground balls (<= 0.21 * H).
    // Actively sprinting/lunging/cutting/bound-jumping players project an outstretched-leg/stride corridor
    // so cycling stride foot positions NEVER let balls right next to their feet slip past untouched!
    const isGroundOrLowBall = relBallH <= 0.24 * PLAYER_HEIGHT_SCALE;
    let dFoot = dXZ;
    if (isGroundOrLowBall) {
      const lfOffset = Math.hypot(p.leftFootWorldPos.x - p.pos.x, p.leftFootWorldPos.z - p.pos.z);
      const rfOffset = Math.hypot(p.rightFootWorldPos.x - p.pos.x, p.rightFootWorldPos.z - p.pos.z);
      const hasSyncedFootPos =
        lfOffset < 1.35 * (PLAYER_WIDTH_SCALE / 0.98) &&
        rfOffset < 1.35 * (PLAYER_WIDTH_SCALE / 0.98);
      if (hasSyncedFootPos) {
        const dLF = Math.hypot(ball.pos.x - p.leftFootWorldPos.x, ball.pos.z - p.leftFootWorldPos.z);
        const dRF = Math.hypot(ball.pos.x - p.rightFootWorldPos.x, ball.pos.z - p.rightFootWorldPos.z);
        dFoot = dLF < dRF ? dLF : dRF;
        if (isRunnerActiveSprint && dXZ < dFoot) {
          // A sprinting player sweeps their pelvis/shin stride footprint through dXZ continuously
          dFoot = Math.min(dFoot, dXZ * 0.92);
        }

        // Outstretched leg reach for sprinting/lunging/cutting/bound-jumping/moving receivers
        const canOutstretchLegNow =
          isBoundCatchJump ||
          isReflexOutstretchedCut ||
          isRunnerActiveSprint ||
          (p.animAction === PlayerAnimAction.LIGHT_TACKLE && (isTargeted || ballHorizSpd < 16.5)) ||
          (isActivelyLungingToCut &&
            facingAlign > -0.25 &&
            (pHorizSpd > 0.45 || approachSpd > 0.20 || isTargeted));
        if (canOutstretchLegNow) {
          const lungeExt =
            (isBoundCatchJump
              ? 0.68
              : isReflexOutstretchedCut
                ? 0.56
                : p.animAction === PlayerAnimAction.LIGHT_TACKLE
                  ? 0.50
                  : isTargeted
                    ? 0.54
                    : isRunnerActiveSprint
                      ? 0.52
                      : 0.44) * PLAYER_WIDTH_SCALE;
          const reachX = p.pos.x + dirX * Math.min(dXZ, lungeExt);
          const reachZ = p.pos.z + dirZ * Math.min(dXZ, lungeExt);
          const dLunge = Math.hypot(ball.pos.x - reachX, ball.pos.z - reachZ);
          if (dLunge < dFoot) dFoot = dLunge;
        }

        const footReachMax =
          BALL_EFFECTIVE_VISUAL_RADIUS +
          0.36 * PLAYER_WIDTH_SCALE +
          (isBoundCatchJump
            ? 0.44
            : isReflexOutstretchedCut
              ? 0.42
              : isRunnerActiveSprint
                ? 0.34
                : isTargeted
                  ? 0.28
                  : isActivelyLungingToCut
                    ? 0.38
                    : p.animAction === PlayerAnimAction.LIGHT_TACKLE
                      ? 0.24
                      : 0.06);
        if (dFoot > footReachMax) {
          continue;
        }
      }
    } else {
      // Prevent double mid-air cushion by the same player while their cushioned drop is falling to the grass
      if (
        p.id === ball.lastTouchPlayerId &&
        p.id === ball.targetReceiverId &&
        ball.vel.y < -0.2
      ) {
        continue;
      }
      // Strict 3D outer-surface anatomical proximity for airborne chest, thigh, and raised-boot contacts:
      // never vacuum mid-air balls from 1.2m+ away or behind the player's back!
      if (relBallH > 0.76 * PLAYER_HEIGHT_SCALE) {
        // Sternum / upper chest zone: front torso hemisphere & physical chest surface reach
        const maxChestXZ =
          (isTargeted ? 0.48 : 0.40) * PLAYER_WIDTH_SCALE + BALL_EFFECTIVE_VISUAL_RADIUS;
        if (facingAlign < 0.20 || dXZ > maxChestXZ) {
          continue;
        }
      } else if (relBallH > 0.52 * PLAYER_HEIGHT_SCALE) {
        // Thigh / hip cushion zone: front-quadrant thigh lift reach
        const maxThighXZ =
          (isTargeted ? 0.52 : 0.44) * PLAYER_WIDTH_SCALE + BALL_EFFECTIVE_VISUAL_RADIUS;
        if (facingAlign < 0.14 || dXZ > maxThighXZ) {
          continue;
        }
      } else {
        // Raised-boot / knee-height bouncing zone (0.21*H .. 0.52*H)
        const maxRaisedBootXZ =
          (isBoundCatchJump ? 0.72 : isTargeted ? 0.58 : 0.48) * PLAYER_WIDTH_SCALE +
          BALL_EFFECTIVE_VISUAL_RADIUS;
        if (!canRaisedFootCutOrTrap || dXZ > maxRaisedBootXZ) {
          continue;
        }
      }
    }

    // Never let a bystander teammate standing in the lane vacuum a pass clearly traveling fast to another teammate
    // (Unless the ball is slow/loose or the teammate is actively stepping onto it when intended receiver is far)
    if (
      !isTargeted &&
      ball.targetReceiverId !== null &&
      p.team === ball.lastTouchTeam &&
      ballHorizSpd > 10.5 &&
      !isActivelyLungingToCut &&
      dXZ > PLAYER_RADIUS * 0.64 + BALL_RADIUS
    ) {
      continue;
    }
    const aerialJumpEdge = ball.pos.y > 0.92 * PLAYER_HEIGHT_SCALE ? p.pos.y * 1.45 : 0;
    const footContactBonus = isGroundOrLowBall
      ? Math.max(0, 0.48 * (PLAYER_WIDTH_SCALE / 0.98) - dFoot) * 2.2
      : 0;
    const slowBallBonusScale = ballHorizSpd < 1.5 ? 0.25 : 1.0;
    const score =
      (reachRadius - dXZ) * 4.4 +
      (effectiveReach - reachRadius) * 1.4 * slowBallBonusScale +
      footContactBonus +
      approachSpd * 0.48 +
      facingAlign * 0.28 +
      p.strength * 0.45 +
      p.balance * 0.25 +
      aerialJumpEdge +
      (isReflexOutstretchedCut ? 0.36 * slowBallBonusScale : 0) +
      (isTargeted ? 0.78 : 0);

    if (bestPlayer === null || score > bestScore + 1e-6) {
      bestScore = score;
      bestPlayer = p;
      bestIdx = i;
    } else if (Math.abs(score - bestScore) <= 1e-6) {
      const pairHash = (bestIdx * 73856093) ^ (i * 19349663);
      if (((state.tickCount ^ pairHash) & 1) === 1) {
        bestScore = score;
        bestPlayer = p;
        bestIdx = i;
      }
    }
  }

  return bestPlayer;
}

/**
 * Task 5: Solid Post-Substep Ball-vs-Player Non-Penetration Guarantee (Zero-GC).
 * Ensures a free ball NEVER ends a substep overlapping inside ANY player's solid body capsule
 * (preventing slow, glancing, or simultaneous-motion pass-throughs).
 */
export function resolvePostSubstepBallPlayerOverlapZeroGC(
  state: MatchEngineState,
  rt: CollisionRigidBodyRuntime
): boolean {
  const { ball, players } = state;
  if (ball.ownerId !== null || ball.inGoalNet !== null) return false;

  const ballSpd = Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z);
  const { capsules } = rt;
  let pushedAny = false;

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (!p || isPlayerSentOff(state, p.id)) continue;

    // Self-hit guard only protects the player who literally just kicked the ball (<= 80ms)
    if (
      (rt.selfHitGuardTimer > 0 || ball.stealImmunityTimer > 0) &&
      p.id === ball.lastTouchPlayerId
    ) {
      continue;
    }
    if (p.role === PlayerRole.GK) {
      const ownGoalX = (p.team === TeamSide.HOME ? -1 : 1) * PITCH_HALF_L;
      if (
        Math.abs(p.pos.x - ownGoalX) < PENALTY_BOX_DEPTH &&
        Math.abs(p.pos.z) < PENALTY_BOX_WIDTH * 0.5
      ) {
        continue;
      }
    }
    // Allow intended receivers and actively tracking loose-ball controllers to cushion bouncing balls cleanly
    // without the post-substep overlap solver pushing the ball away from their foot/thigh/chest trap zone.
    const toBxOv = ball.pos.x - p.pos.x;
    const toBzOv = ball.pos.z - p.pos.z;
    const dHorizOv = Math.hypot(toBxOv, toBzOv);
    const toBLenOv = dHorizOv || 1;
    const faceDotOv = (Math.cos(p.facing) * toBxOv + Math.sin(p.facing) * toBzOv) / toBLenOv;
    const pSpdOv = Math.hypot(p.vel.x, p.vel.z);
    const relYOv = ball.pos.y - p.pos.y;
    const minTorsoSurfaceXZ = PLAYER_RADIUS * 0.72 + BALL_EFFECTIVE_VISUAL_RADIUS;
    // Even for intended receivers, NEVER let an airborne ball clip inside or sit stuck on the belly/chest!
    if (
      relYOv > 0.42 * PLAYER_HEIGHT_SCALE &&
      relYOv < 1.18 * PLAYER_HEIGHT_SCALE &&
      dHorizOv < minTorsoSurfaceXZ
    ) {
      const outX = dHorizOv > 1e-4 ? toBxOv / dHorizOv : Math.cos(p.facing);
      const outZ = dHorizOv > 1e-4 ? toBzOv / dHorizOv : Math.sin(p.facing);
      ball.pos.x = p.pos.x + outX * (minTorsoSurfaceXZ + 0.012);
      ball.pos.z = p.pos.z + outZ * (minTorsoSurfaceXZ + 0.012);
      const relInVn = (ball.vel.x - p.vel.x) * outX + (ball.vel.z - p.vel.z) * outZ;
      if (relInVn < 0) {
        ball.vel.x -= outX * relInVn * 1.15;
        ball.vel.z -= outZ * relInVn * 1.15;
      }
      ball.vel.y = Math.min(ball.vel.y, -1.35);
      pushedAny = true;
    }
    const trapYieldOvMax = 0.66 * PLAYER_WIDTH_SCALE + BALL_EFFECTIVE_VISUAL_RADIUS;
    if (
      p.id === ball.targetReceiverId &&
      faceDotOv > 0.22 &&
      dHorizOv <= trapYieldOvMax &&
      ballSpd < RECEIVER_TRAP_MAX_SPEED &&
      ball.vel.y <= 5.6 &&
      ball.pos.y <= 1.46 * PLAYER_HEIGHT_SCALE + p.pos.y
    ) {
      continue;
    }
    if (
      ball.targetReceiverId === null &&
      dHorizOv <= trapYieldOvMax &&
      ballSpd <= 12.6 &&
      ball.vel.y <= 5.6 &&
      ball.pos.y <= 1.46 * PLAYER_HEIGHT_SCALE + p.pos.y &&
      faceDotOv > 0.34 &&
      p.slideTimer <= 0 &&
      p.tackleCooldown <= 0 &&
      (pSpdOv > 0.65 ||
        p.tacticalIntent === TacticalIntent.PRESS_BALL ||
        p.tacticalIntent === TacticalIntent.CUT_PASS_LANE ||
        p.callForBallTimer > 0)
    ) {
      continue;
    }

    // Fast broadphase AABB reject
    const dxBroad = ball.pos.x - p.pos.x;
    const dzBroad = ball.pos.z - p.pos.z;
    if (dxBroad * dxBroad + dzBroad * dzBroad > 1.25 * 1.25) continue;

    const base = i * CAPSULES_PER_PLAYER;
    for (let c = 0; c < CAPSULES_PER_PLAYER; c++) {
      const idx = base + c;
      if (capsules.active[idx] === 0) continue;

      const ax = capsules.ax[idx];
      const ay = capsules.ay[idx];
      const az = capsules.az[idx];
      const bx = capsules.bx[idx];
      const by = capsules.by[idx];
      const bz = capsules.bz[idx];
      const sx = bx - ax;
      const sy = by - ay;
      const sz = bz - az;
      const segLenSq = sx * sx + sy * sy + sz * sz;
      const t =
        segLenSq > 1e-8
          ? clampScalar(
              ((ball.pos.x - ax) * sx + (ball.pos.y - ay) * sy + (ball.pos.z - az) * sz) /
                segLenSq,
              0,
              1
            )
          : 0;
      const cx = ax + sx * t;
      const cy = ay + sy * t;
      const cz = az + sz * t;
      const rx = ball.pos.x - cx;
      const ry = ball.pos.y - cy;
      const rz = ball.pos.z - cz;
      const distSq = rx * rx + ry * ry + rz * rz;
      const minR = BALL_EFFECTIVE_VISUAL_RADIUS + capsules.radius[idx];

      if (distSq < minR * minR) {
        const dist = Math.sqrt(distSq);
        let nx: number;
        let ny: number;
        let nz: number;
        if (dist > 1e-5) {
          nx = rx / dist;
          ny = ry / dist;
          nz = rz / dist;
        } else {
          // Degenerate center overlap: eject cleanly away from incoming velocity or player facing
          const hLen = Math.hypot(ball.vel.x, ball.vel.z);
          nx = hLen > 0.2 ? -ball.vel.x / hLen : Math.cos(p.facing);
          ny = 0.08;
          nz = hLen > 0.2 ? -ball.vel.z / hLen : Math.sin(p.facing);
          const nMag = Math.hypot(nx, ny, nz) || 1;
          nx /= nMag;
          ny /= nMag;
          nz /= nMag;
        }

        const pushDist = minR + 0.002;
        ball.pos.x = cx + nx * pushDist;
        ball.pos.y = Math.max(BALL_RADIUS, cy + ny * pushDist);
        ball.pos.z = cz + nz * pushDist;

        const rvx = ball.vel.x - capsules.vx[idx];
        const rvy = ball.vel.y - capsules.vy[idx];
        const rvz = ball.vel.z - capsules.vz[idx];
        const vn = rvx * nx + rvy * ny + rvz * nz;
        if (vn < 0) {
          const e = c === CapsulePartType.TORSO ? 0.15 : c === CapsulePartType.HEAD ? 0.22 : 0.18;
          const jn = -(1.0 + e) * vn;
          ball.vel.x = finiteOr(ball.vel.x + jn * nx, 0);
          let nextVy = finiteOr(ball.vel.y + jn * ny, 0);
          // Prevent low-body / waist-and-below overlaps from rocketing the ball unnaturally high into the air
          if (ball.pos.y < p.pos.y + 0.78 * PLAYER_HEIGHT_SCALE && nextVy > 2.2) {
            nextVy = Math.min(3.15, 2.2 + (nextVy - 2.2) * 0.16);
          }
          ball.vel.y = nextVy;
          ball.vel.z = finiteOr(ball.vel.z + jn * nz, 0);
          if (Math.abs(vn) > 2.2) {
            const isPassiveDeflectionTowardOwnGoal3 =
              p.team !== ball.lastTouchTeam &&
              ball.vel.x * (p.team === TeamSide.HOME ? -1 : 1) > 1.5;
            if (!isPassiveDeflectionTowardOwnGoal3) {
              ball.lastTouchPlayerId = p.id;
              ball.lastTouchTeam = p.team;
            }
            rt.selfHitGuardTimer = BALL_SELF_HIT_GUARD_SEC * 0.65;
            p.jostleImpulse = Math.max(p.jostleImpulse, clampScalar(Math.abs(vn) * 0.035, 0.06, 0.36));
          }
        }
        rt.telemetry.ccdBallHits++;
        pushedAny = true;
      }
    }
  }

  return pushedAny;
}

export function clampDribbleBallAgainstObstaclesZeroGC(
  state: MatchEngineState,
  owner: PlayerState
): boolean {
  if (
    owner.isHoldingBall ||
    (state.activeRestart !== null && state.activeRestart.takerId === owner.id)
  ) {
    return false;
  }

  const { ball, players } = state;
  let clamped = false;

  const minPostR = BALL_EFFECTIVE_VISUAL_RADIUS + GOALPOST_RADIUS + 0.004;
  for (let s = -1; s <= 1; s += 2) {
    const gx = s * (PITCH_HALF_L - GOALPOST_RADIUS);
    if (Math.abs(ball.pos.x - gx) > minPostR + 1.0) continue;
    for (let zSign = -1; zSign <= 1; zSign += 2) {
      const gz = zSign * (GOAL_HALF_W + GOALPOST_RADIUS);
      const dx = ball.pos.x - gx;
      const dz = ball.pos.z - gz;
      const d = Math.hypot(dx, dz);
      if (d < minPostR) {
        const nx = d > 1e-5 ? dx / d : -s;
        const nz = d > 1e-5 ? dz / d : zSign;
        ball.pos.x = gx + nx * minPostR;
        ball.pos.z = gz + nz * minPostR;
        clamped = true;
      }
    }
  }

  // Clamp carried/dribbled ball against ALL other players (opponents, teammates, AND sliding defenders!) so ball never clips through anyone
  for (let i = 0; i < players.length; i++) {
    const other = players[i];
    if (other.id === owner.id || isPlayerSentOff(state, other.id)) {
      continue;
    }
    const minBodyR =
      other.team === owner.team
        ? PLAYER_RADIUS * 0.82 + BALL_EFFECTIVE_VISUAL_RADIUS
        : other.slideTimer > 0
          ? PLAYER_RADIUS * 0.74 + BALL_EFFECTIVE_VISUAL_RADIUS
          : PLAYER_RADIUS * 0.88 + BALL_EFFECTIVE_VISUAL_RADIUS;
    const dx = ball.pos.x - other.pos.x;
    const dz = ball.pos.z - other.pos.z;
    const d = Math.hypot(dx, dz);
    if (d < minBodyR) {
      const nx = d > 1e-5 ? dx / d : Math.cos(owner.facing);
      const nz = d > 1e-5 ? dz / d : Math.sin(owner.facing);
      ball.pos.x = other.pos.x + nx * minBodyR;
      ball.pos.z = other.pos.z + nz * minBodyR;
      // Remove inward velocity into obstructing player and keep carried ball within carrier reach
      const relVn = (ball.vel.x - other.vel.x) * nx + (ball.vel.z - other.vel.z) * nz;
      if (relVn < 0) {
        ball.vel.x -= nx * relVn;
        ball.vel.z -= nz * relVn;
      }
      const cDx = ball.pos.x - owner.pos.x;
      const cDz = ball.pos.z - owner.pos.z;
      const cDist = Math.hypot(cDx, cDz);
      if (cDist > 0.85 && cDist > 1e-5) {
        const pullScale = 0.85 / cDist;
        ball.pos.x = owner.pos.x + cDx * pullScale;
        ball.pos.z = owner.pos.z + cDz * pullScale;
      }
      clamped = true;
    }
  }

  return clamped;
}

function sweepPoint2DAgainstCircle(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  radius: number
): { hit: boolean; u: number; minDist: number } {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  const mx = ax - cx;
  const mz = az - cz;
  const rSq = radius * radius;

  const tClosest = lenSq > 1e-10 ? clampScalar(-(mx * dx + mz * dz) / lenSq, 0, 1) : 0;
  const minDist = Math.hypot(mx + dx * tClosest, mz + dz * tClosest);

  const c = mx * mx + mz * mz - rSq;
  if (c <= 0) {
    return { hit: true, u: 0, minDist };
  }
  if (lenSq <= 1e-10) {
    return { hit: false, u: 1, minDist };
  }
  const b = 2.0 * (mx * dx + mz * dz);
  const disc = b * b - 4.0 * lenSq * c;
  if (disc < 0) {
    return { hit: false, u: 1, minDist };
  }
  const u = (-b - Math.sqrt(disc)) / (2.0 * lenSq);
  if (u >= 0 && u <= 1.0) {
    return { hit: true, u, minDist };
  }
  return { hit: false, u: 1, minDist };
}

export function evaluateSweptTackleOrderZeroGC(
  _sliderOrTackler: PlayerState,
  carrier: PlayerState,
  ball: BallState,
  prevBootX: number,
  prevBootZ: number,
  currBootX: number,
  currBootZ: number,
  outOrder: SweptTackleOrder
): void {
  const ballRes = sweepPoint2DAgainstCircle(
    prevBootX,
    prevBootZ,
    currBootX,
    currBootZ,
    ball.pos.x,
    ball.pos.z,
    BALL_EFFECTIVE_VISUAL_RADIUS + 0.15
  );
  const carrierRes = sweepPoint2DAgainstCircle(
    prevBootX,
    prevBootZ,
    currBootX,
    currBootZ,
    carrier.pos.x,
    carrier.pos.z,
    PLAYER_RADIUS * 0.85
  );

  outOrder.hitBall = ballRes.hit;
  outOrder.hitCarrier = carrierRes.hit;
  outOrder.uBall = ballRes.u;
  outOrder.uCarrier = carrierRes.u;
  outOrder.minDistBall = ballRes.minDist;
  outOrder.minDistCarrier = carrierRes.minDist;
  outOrder.ballFirst =
    ballRes.hit && (!carrierRes.hit || ballRes.u <= carrierRes.u + 0.04);
}
