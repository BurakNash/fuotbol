import {
  CollisionRigidBodyRuntime,
  CORNER_FLAG_C_ROT,
  CORNER_FLAG_COUNT,
  CORNER_FLAG_HEIGHT,
  CORNER_FLAG_INERTIA,
  CORNER_FLAG_K_ROT,
  CORNER_FLAG_MAX_TILT_RAD,
  PERIMETER_HALF_L,
  PERIMETER_HALF_W,
} from './collisionTypes';
import {
  BALL_RADIUS,
  GOAL_DEPTH,
  GOAL_HALF_W,
  GOAL_HEIGHT,
  PITCH_HALF_L,
} from './constants';
import { BallState, PlayerState } from './types';

function clampScalar(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

/**
 * Resets all 4 hinged corner flags to upright rest state (tilt=0, omega=0).
 */
export function resetCornerFlags(rt: CollisionRigidBodyRuntime): void {
  const { cornerFlags } = rt;
  cornerFlags.tiltX.fill(0);
  cornerFlags.tiltZ.fill(0);
  cornerFlags.omegaX.fill(0);
  cornerFlags.omegaZ.fill(0);
  rt.telemetry.cornerFlagMaxTiltDeg = 0;
}

/**
 * Integrates all 4 hinged 2-DOF torsional spring-damper corner flags via
 * unconditionally stable semi-implicit Euler at fixed 120Hz sub-step.
 */
export function stepCornerFlagsFixedDt(
  rt: CollisionRigidBodyRuntime,
  subDt: number
): void {
  if (subDt <= 0 || !Number.isFinite(subDt)) return;
  const { cornerFlags } = rt;
  const invI = 1.0 / CORNER_FLAG_INERTIA;
  let maxTiltRad = 0;

  for (let i = 0; i < CORNER_FLAG_COUNT; i++) {
    let tx = cornerFlags.tiltX[i];
    let tz = cornerFlags.tiltZ[i];
    let wx = cornerFlags.omegaX[i];
    let wz = cornerFlags.omegaZ[i];

    const alphaX = (-CORNER_FLAG_K_ROT * tx - CORNER_FLAG_C_ROT * wx) * invI;
    const alphaZ = (-CORNER_FLAG_K_ROT * tz - CORNER_FLAG_C_ROT * wz) * invI;

    wx += alphaX * subDt;
    wz += alphaZ * subDt;
    tx += wx * subDt;
    tz += wz * subDt;

    const tiltMag = Math.hypot(tx, tz);
    if (tiltMag > CORNER_FLAG_MAX_TILT_RAD && tiltMag > 1e-6) {
      const scale = CORNER_FLAG_MAX_TILT_RAD / tiltMag;
      tx *= scale;
      tz *= scale;
      const radialW = (wx * tx + wz * tz) / CORNER_FLAG_MAX_TILT_RAD;
      if (radialW > 0) {
        wx -= (radialW * tx) / CORNER_FLAG_MAX_TILT_RAD;
        wz -= (radialW * tz) / CORNER_FLAG_MAX_TILT_RAD;
      }
    }

    if (tiltMag < 1e-5 && Math.hypot(wx, wz) < 1e-4) {
      tx = 0;
      tz = 0;
      wx = 0;
      wz = 0;
    }

    cornerFlags.tiltX[i] = Number.isFinite(tx) ? tx : 0;
    cornerFlags.tiltZ[i] = Number.isFinite(tz) ? tz : 0;
    cornerFlags.omegaX[i] = Number.isFinite(wx) ? wx : 0;
    cornerFlags.omegaZ[i] = Number.isFinite(wz) ? wz : 0;

    const finalMag = Math.hypot(cornerFlags.tiltX[i], cornerFlags.tiltZ[i]);
    if (finalMag > maxTiltRad) maxTiltRad = finalMag;
  }

  rt.telemetry.cornerFlagMaxTiltDeg = (maxTiltRad * 180) / Math.PI;
}

/**
 * Applies a 3D linear impulse (jx, jz) at height `hitY` onto corner flag `flagIdx`.
 */
export function applyImpulseToCornerFlag(
  rt: CollisionRigidBodyRuntime,
  flagIdx: number,
  jx: number,
  jz: number,
  hitY: number
): void {
  if (flagIdx < 0 || flagIdx >= CORNER_FLAG_COUNT) return;
  const leverY = clampScalar(hitY, 0.15, CORNER_FLAG_HEIGHT);
  const invI = 1.0 / CORNER_FLAG_INERTIA;
  const dwx = (leverY * jx) * invI;
  const dwz = (leverY * jz) * invI;

  rt.cornerFlags.omegaX[flagIdx] = clampScalar(
    rt.cornerFlags.omegaX[flagIdx] + dwx,
    -28.0,
    28.0
  );
  rt.cornerFlags.omegaZ[flagIdx] = clampScalar(
    rt.cornerFlags.omegaZ[flagIdx] + dwz,
    -28.0,
    28.0
  );
}

/**
 * Resolves soft athlete-vs-corner-flag interaction.
 */
export function resolvePlayerCornerFlagContacts(
  players: PlayerState[],
  rt: CollisionRigidBodyRuntime
): void {
  const { cornerFlags } = rt;
  for (let f = 0; f < CORNER_FLAG_COUNT; f++) {
    const fx = cornerFlags.baseX[f];
    const fz = cornerFlags.baseZ[f];
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      const dx = p.pos.x - fx;
      const dz = p.pos.z - fz;
      const d = Math.hypot(dx, dz);
      if (d < 0.55) {
        const vx = p.vel.x;
        const vz = p.vel.z;
        if (Math.hypot(vx, vz) > 0.3) {
          applyImpulseToCornerFlag(rt, f, vx * 0.45, vz * 0.45, 0.75);
        }
      }
    }
  }
}

/**
 * Computes current world-space tip coordinates of corner flag `flagIdx`
 * from its 2-DOF angular tilt (tiltX, tiltZ), writing into pre-allocated `outTip`.
 */
export function getCornerFlagTipZeroGC(
  rt: CollisionRigidBodyRuntime,
  flagIdx: number,
  outTip: { x: number; y: number; z: number }
): void {
  const bx = rt.cornerFlags.baseX[flagIdx];
  const bz = rt.cornerFlags.baseZ[flagIdx];
  const tx = rt.cornerFlags.tiltX[flagIdx];
  const tz = rt.cornerFlags.tiltZ[flagIdx];
  const theta = Math.hypot(tx, tz);
  if (theta < 1e-5) {
    outTip.x = bx;
    outTip.y = CORNER_FLAG_HEIGHT;
    outTip.z = bz;
    return;
  }
  const sinT = Math.sin(theta);
  const cosT = Math.cos(theta);
  outTip.x = bx + (tx / theta) * CORNER_FLAG_HEIGHT * sinT;
  outTip.y = CORNER_FLAG_HEIGHT * cosT;
  outTip.z = bz + (tz / theta) * CORNER_FLAG_HEIGHT * sinT;
}

// ============================================================================
// 6 REAR GOAL STANCHION CAPSULES (3 PER GOAL: LEFT REAR, RIGHT REAR, REAR BAR)
// ============================================================================

export interface StanchionSegment {
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
}

const EXTERNAL_STANCHION_X = PITCH_HALF_L + GOAL_DEPTH + 1.0; // >= 1.00m behind 2.00m box-suspended net
const EXTERNAL_STANCHION_Z = GOAL_HALF_W + 0.16;

export const REAR_GOAL_STANCHIONS: readonly StanchionSegment[] = [
  // Right goal (+X) external support poles (>= 1.00m behind stanchion-free internal net box)
  {
    ax: EXTERNAL_STANCHION_X,
    ay: 0,
    az: -EXTERNAL_STANCHION_Z,
    bx: EXTERNAL_STANCHION_X,
    by: GOAL_HEIGHT + 0.06,
    bz: -EXTERNAL_STANCHION_Z,
  },
  {
    ax: EXTERNAL_STANCHION_X,
    ay: 0,
    az: EXTERNAL_STANCHION_Z,
    bx: EXTERNAL_STANCHION_X,
    by: GOAL_HEIGHT + 0.06,
    bz: EXTERNAL_STANCHION_Z,
  },
  {
    ax: PITCH_HALF_L + GOAL_DEPTH + 0.05,
    ay: 0.05,
    az: -EXTERNAL_STANCHION_Z,
    bx: PITCH_HALF_L + GOAL_DEPTH + 0.05,
    by: 0.05,
    bz: EXTERNAL_STANCHION_Z,
  },
  // Left goal (-X) external support poles
  {
    ax: -EXTERNAL_STANCHION_X,
    ay: 0,
    az: -EXTERNAL_STANCHION_Z,
    bx: -EXTERNAL_STANCHION_X,
    by: GOAL_HEIGHT + 0.06,
    bz: -EXTERNAL_STANCHION_Z,
  },
  {
    ax: -EXTERNAL_STANCHION_X,
    ay: 0,
    az: EXTERNAL_STANCHION_Z,
    bx: -EXTERNAL_STANCHION_X,
    by: GOAL_HEIGHT + 0.06,
    bz: EXTERNAL_STANCHION_Z,
  },
  {
    ax: -(PITCH_HALF_L + GOAL_DEPTH + 0.05),
    ay: 0.05,
    az: -EXTERNAL_STANCHION_Z,
    bx: -(PITCH_HALF_L + GOAL_DEPTH + 0.05),
    by: 0.05,
    bz: EXTERNAL_STANCHION_Z,
  },
];

/**
 * Enforces stadium perimeter advertising-board barrier planes at (+-55.5m, +-37.0m)
 * so high-speed stray balls cannot tunnel outside the stadium arena.
 */
export function enforceBallPerimeterBarriers(ball: BallState): void {
  const maxX = PERIMETER_HALF_L - BALL_RADIUS;
  const maxZ = PERIMETER_HALF_W - BALL_RADIUS;

  if (ball.pos.x > maxX) {
    ball.pos.x = maxX;
    if (ball.vel.x > 0) ball.vel.x *= -0.45;
  } else if (ball.pos.x < -maxX) {
    ball.pos.x = -maxX;
    if (ball.vel.x < 0) ball.vel.x *= -0.45;
  }

  if (ball.pos.z > maxZ) {
    ball.pos.z = maxZ;
    if (ball.vel.z > 0) ball.vel.z *= -0.45;
  } else if (ball.pos.z < -maxZ) {
    ball.pos.z = -maxZ;
    if (ball.vel.z < 0) ball.vel.z *= -0.45;
  }
}
