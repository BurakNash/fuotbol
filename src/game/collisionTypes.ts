import { GOAL_DEPTH, PITCH_HALF_L, PITCH_HALF_W } from './constants';
import { MatchEngineState } from './types';

// ============================================================================
// LOCKED CONSTANTS & ISOLATED-MODULES-SAFE ENUMS (v5.0-r2 + Mastery v1.1)
// ============================================================================

export const MAX_PLAYERS = 22;
export const CAPSULES_PER_PLAYER = 5;
export const TOTAL_ATHLETE_CAPSULES = MAX_PLAYERS * CAPSULES_PER_PLAYER; // 110

export const CapsulePartType = {
  TORSO: 0,
  HEAD: 1,
  LEFT_LEG: 2,
  RIGHT_LEG: 3,
  ARM_GLOVE: 4,
} as const;
export type CapsulePartTypeValue = (typeof CapsulePartType)[keyof typeof CapsulePartType];

// Uniform Spatial Grid Broadphase Constants (28x19 = 532 cells covering extended pitch + >=5.0m goal-line & >=4.0m touchline run-off)
export const GRID_COLS = 28;
export const GRID_ROWS = 19;
export const GRID_TOTAL_CELLS = GRID_COLS * GRID_ROWS; // 532
export const GRID_MIN_X = -(PITCH_HALF_L + 5.5); // -58.0m
export const GRID_MAX_X = PITCH_HALF_L + 5.5; // +58.0m
export const GRID_MIN_Z = -(PITCH_HALF_W + 4.5); // -38.5m
export const GRID_MAX_Z = PITCH_HALF_W + 4.5; // +38.5m
export const GRID_CELL_SIZE = (GRID_MAX_Z - GRID_MIN_Z) / GRID_ROWS;
export const GRID_CELL_SIZE_X = (GRID_MAX_X - GRID_MIN_X) / GRID_COLS;
export const MAX_BROADPHASE_PAIRS = 256;
export const MAX_CONTACT_MANIFOLDS = 128;

// PGS & Split-Impulse Rigid-Body Solver Constants
export const PGS_ITERATIONS = 16;
export const PENETRATION_SLOP = 0.001; // meters
export const RESTITUTION_THRESHOLD = 0.36; // m/s closing speed
export const SPLIT_IMPULSE_BETA = 0.62; // smooth multi-iteration positional relaxation factor
export const MAX_SPLIT_CORRECTION = 0.22; // meters/iter smooth clamp
export const PLAYER_CONTACT_FRICTION = 0.06; // Silky tangential shoulder glide so bumping players keep moving
export const PLAYER_RESTITUTION = 0.28; // Viscoelastic human athlete absorption (no pinball bounce)

// Ball CCD Guard Constants
export const BALL_SELF_HIT_GUARD_SEC = 0.08; // Skips ONLY lastTouchPlayerId for 80ms
export const RECEIVER_TRAP_MAX_SPEED = 31.2; // m/s threshold aligned with +15% general ball speed (BALL_SPEED_SCALE = 0.92)

// Corner Flag & World Rigid-Body Constants (IFAB Law 1: h_flag >= 1.50m, run-off >= 4.0m touchline & >= 5.0m goal line)
export const CORNER_FLAG_COUNT = 4;
export const CORNER_FLAG_HEIGHT = 1.55; // m (>= 1.50m IFAB Law 1 standard 1.52-1.65m)
export const CORNER_FLAG_RADIUS = 0.025; // m
export const CORNER_FLAG_INERTIA = 0.45; // kg*m^2
export const CORNER_FLAG_K_ROT = 48.0; // N*m/rad spring stiffness (35-65 N*m/rad)
export const CORNER_FLAG_C_ROT = 5.6; // N*m*s/rad angular damping
export const CORNER_FLAG_MAX_TILT_RAD = (75 * Math.PI) / 180; // 1.309 rad
export const PERIMETER_HALF_L = PITCH_HALF_L + 5.1; // 57.6m (>= 5.0m unobstructed goal-line turf run-off)
export const PERIMETER_HALF_W = PITCH_HALF_W + 4.2; // 38.2m (>= 4.0m unobstructed touchline turf run-off)
export const STANCHION_RADIUS = 0.05; // m
export const STANCHION_RESTITUTION = 0.62;

// ============================================================================
// TELEMETRY & ZERO-GC SOA MEMORY LAYOUTS
// ============================================================================

export interface PhysicsTelemetrySnapshot {
  broadphasePairs: number;
  activeManifolds: number;
  maxPenetrationMm: number;
  pgsIterations: number;
  ccdBallHits: number;
  peakImpulseNs: number;
  cornerFlagMaxTiltDeg: number;
  solverTimeMs: number;
}

export interface SpatialGridSoA {
  cellHead: Int32Array; // 532
  entityNext: Int32Array; // 256
  entityId: Int32Array; // 256
  entryCount: number;
  pairA: Int32Array; // 256
  pairB: Int32Array; // 256
  pairCount: number;
  pairSeenStamp: Uint32Array; // 22 * 22 = 484
  stampId: number;
  ballCandidatePlayers: Int32Array; // 22
  ballCandidateCount: number;
  ballQueryStamp: Uint32Array; // 22
  ballStampId: number;
}

export interface AthleteCapsuleSoA {
  prevPosX: Float32Array; // 22
  prevPosY: Float32Array; // 22
  prevPosZ: Float32Array; // 22
  prevInitialized: Uint8Array; // 22
  ax: Float32Array; // 110
  ay: Float32Array; // 110
  az: Float32Array; // 110
  bx: Float32Array; // 110
  by: Float32Array; // 110
  bz: Float32Array; // 110
  radius: Float32Array; // 110
  vx: Float32Array; // 110
  vy: Float32Array; // 110
  vz: Float32Array; // 110
  active: Uint8Array; // 110
  partType: Uint8Array; // 110
  playerIndex: Uint8Array; // 110
}

export interface ContactManifoldSoA {
  idxA: Int32Array; // 128
  idxB: Int32Array; // 128
  nx: Float32Array; // 128
  ny: Float32Array; // 128
  nz: Float32Array; // 128
  depth: Float32Array; // 128
  px: Float32Array; // 128
  py: Float32Array; // 128
  pz: Float32Array; // 128
  rAx: Float32Array; // 128
  rAz: Float32Array; // 128
  rBx: Float32Array; // 128
  rBz: Float32Array; // 128
  jnAccum: Float32Array; // 128
  jtAccum: Float32Array; // 128
  jPseudoAccum: Float32Array; // 128
  effMassN: Float32Array; // 128
  effMassT: Float32Array; // 128
  effPosMassN: Float32Array; // 128
  pairInvMassA: Float32Array; // 128
  pairInvMassB: Float32Array; // 128
  pairInvPosA: Float32Array; // 128
  pairInvPosB: Float32Array; // 128
  restitution: Float32Array; // 128
  friction: Float32Array; // 128
  isAerial: Uint8Array; // 128
  count: number;
}

export interface CornerFlagSoA {
  baseX: Float32Array; // 4
  baseZ: Float32Array; // 4
  tiltX: Float32Array; // 4
  tiltZ: Float32Array; // 4
  omegaX: Float32Array; // 4
  omegaZ: Float32Array; // 4
}

export interface CollisionRigidBodyRuntime {
  grid: SpatialGridSoA;
  capsules: AthleteCapsuleSoA;
  manifolds: ContactManifoldSoA;
  cornerFlags: CornerFlagSoA;
  // Split-impulse pseudo-displacement scratch buffers
  pseudoDispX: Float32Array; // 22
  pseudoDispY: Float32Array; // 22
  pseudoDispZ: Float32Array; // 22
  invMass: Float32Array; // 22
  invPosMass: Float32Array; // 22
  // Collision Mastery SoA parity fields (zero-GC mirrors/caches)
  yMin: Float32Array; // 22
  yMax: Float32Array; // 22
  radius: Float32Array; // 22
  effMass: Float32Array; // 22
  active: Uint8Array; // 22
  prevBootX: Float32Array; // 22
  prevBootZ: Float32Array; // 22
  contactCount: number;
  lastMaxPenetration: number;
  idxA: Int32Array; // aliases manifolds.idxA (128)
  idxB: Int32Array; // aliases manifolds.idxB (128)
  nx: Float32Array; // aliases manifolds.nx (128)
  ny: Float32Array; // aliases manifolds.ny (128)
  nz: Float32Array; // aliases manifolds.nz (128)
  penetration: Float32Array; // aliases manifolds.depth (128)
  accNormalJ: Float32Array; // aliases manifolds.jnAccum (128)
  accTangentJ: Float32Array; // aliases manifolds.jtAccum (128)
  closingSpeed: Float32Array; // 128
  isAerial: Uint8Array; // aliases manifolds.isAerial (128)
  // Dedicated ball CCD self-hit guard decoupled from stealImmunityTimer
  selfHitGuardTimer: number;
  lastTrackedOwnerId: string | null;
  lastTrackedTouchPlayerId: string | null;
  worldSteppedThisFrame: boolean;
  // Zero-GC live telemetry snapshot
  telemetry: PhysicsTelemetrySnapshot;
}

const RUNTIME_MAP = new WeakMap<MatchEngineState, CollisionRigidBodyRuntime>();
let _colMruState0: MatchEngineState | null = null;
let _colMruRt0: CollisionRigidBodyRuntime | null = null;
let _colMruState1: MatchEngineState | null = null;
let _colMruRt1: CollisionRigidBodyRuntime | null = null;

export function getOrCreateCollisionRuntime(
  state: MatchEngineState
): CollisionRigidBodyRuntime {
  if (state === _colMruState0 && _colMruRt0 !== null) return _colMruRt0;
  if (state === _colMruState1 && _colMruRt1 !== null) {
    const hit = _colMruRt1;
    _colMruState1 = _colMruState0;
    _colMruRt1 = _colMruRt0;
    _colMruState0 = state;
    _colMruRt0 = hit;
    return hit;
  }
  let rt = RUNTIME_MAP.get(state);
  if (rt) {
    _colMruState1 = _colMruState0;
    _colMruRt1 = _colMruRt0;
    _colMruState0 = state;
    _colMruRt0 = rt;
    return rt;
  }

  const baseX = new Float32Array(CORNER_FLAG_COUNT);
  const baseZ = new Float32Array(CORNER_FLAG_COUNT);
  baseX[0] = PITCH_HALF_L;
  baseZ[0] = PITCH_HALF_W;
  baseX[1] = PITCH_HALF_L;
  baseZ[1] = -PITCH_HALF_W;
  baseX[2] = -PITCH_HALF_L;
  baseZ[2] = PITCH_HALF_W;
  baseX[3] = -PITCH_HALF_L;
  baseZ[3] = -PITCH_HALF_W;

  const partType = new Uint8Array(TOTAL_ATHLETE_CAPSULES);
  const playerIndex = new Uint8Array(TOTAL_ATHLETE_CAPSULES);
  for (let p = 0; p < MAX_PLAYERS; p++) {
    for (let c = 0; c < CAPSULES_PER_PLAYER; c++) {
      const idx = p * CAPSULES_PER_PLAYER + c;
      partType[idx] = c;
      playerIndex[idx] = p;
    }
  }

  const idxA = new Int32Array(MAX_CONTACT_MANIFOLDS);
  const idxB = new Int32Array(MAX_CONTACT_MANIFOLDS);
  const nx = new Float32Array(MAX_CONTACT_MANIFOLDS);
  const ny = new Float32Array(MAX_CONTACT_MANIFOLDS);
  const nz = new Float32Array(MAX_CONTACT_MANIFOLDS);
  const depth = new Float32Array(MAX_CONTACT_MANIFOLDS);
  const jnAccum = new Float32Array(MAX_CONTACT_MANIFOLDS);
  const jtAccum = new Float32Array(MAX_CONTACT_MANIFOLDS);
  const isAerial = new Uint8Array(MAX_CONTACT_MANIFOLDS);

  rt = {
    grid: {
      cellHead: new Int32Array(GRID_TOTAL_CELLS).fill(-1),
      entityNext: new Int32Array(MAX_BROADPHASE_PAIRS).fill(-1),
      entityId: new Int32Array(MAX_BROADPHASE_PAIRS),
      entryCount: 0,
      pairA: new Int32Array(MAX_BROADPHASE_PAIRS),
      pairB: new Int32Array(MAX_BROADPHASE_PAIRS),
      pairCount: 0,
      pairSeenStamp: new Uint32Array(MAX_PLAYERS * MAX_PLAYERS),
      stampId: 1,
      ballCandidatePlayers: new Int32Array(MAX_PLAYERS),
      ballCandidateCount: 0,
      ballQueryStamp: new Uint32Array(MAX_PLAYERS),
      ballStampId: 1,
    },
    capsules: {
      prevPosX: new Float32Array(MAX_PLAYERS),
      prevPosY: new Float32Array(MAX_PLAYERS),
      prevPosZ: new Float32Array(MAX_PLAYERS),
      prevInitialized: new Uint8Array(MAX_PLAYERS),
      ax: new Float32Array(TOTAL_ATHLETE_CAPSULES),
      ay: new Float32Array(TOTAL_ATHLETE_CAPSULES),
      az: new Float32Array(TOTAL_ATHLETE_CAPSULES),
      bx: new Float32Array(TOTAL_ATHLETE_CAPSULES),
      by: new Float32Array(TOTAL_ATHLETE_CAPSULES),
      bz: new Float32Array(TOTAL_ATHLETE_CAPSULES),
      radius: new Float32Array(TOTAL_ATHLETE_CAPSULES),
      vx: new Float32Array(TOTAL_ATHLETE_CAPSULES),
      vy: new Float32Array(TOTAL_ATHLETE_CAPSULES),
      vz: new Float32Array(TOTAL_ATHLETE_CAPSULES),
      active: new Uint8Array(TOTAL_ATHLETE_CAPSULES),
      partType,
      playerIndex,
    },
    manifolds: {
      idxA,
      idxB,
      nx,
      ny,
      nz,
      depth,
      px: new Float32Array(MAX_CONTACT_MANIFOLDS),
      py: new Float32Array(MAX_CONTACT_MANIFOLDS),
      pz: new Float32Array(MAX_CONTACT_MANIFOLDS),
      rAx: new Float32Array(MAX_CONTACT_MANIFOLDS),
      rAz: new Float32Array(MAX_CONTACT_MANIFOLDS),
      rBx: new Float32Array(MAX_CONTACT_MANIFOLDS),
      rBz: new Float32Array(MAX_CONTACT_MANIFOLDS),
      jnAccum,
      jtAccum,
      jPseudoAccum: new Float32Array(MAX_CONTACT_MANIFOLDS),
      effMassN: new Float32Array(MAX_CONTACT_MANIFOLDS),
      effMassT: new Float32Array(MAX_CONTACT_MANIFOLDS),
      effPosMassN: new Float32Array(MAX_CONTACT_MANIFOLDS),
      pairInvMassA: new Float32Array(MAX_CONTACT_MANIFOLDS),
      pairInvMassB: new Float32Array(MAX_CONTACT_MANIFOLDS),
      pairInvPosA: new Float32Array(MAX_CONTACT_MANIFOLDS),
      pairInvPosB: new Float32Array(MAX_CONTACT_MANIFOLDS),
      restitution: new Float32Array(MAX_CONTACT_MANIFOLDS),
      friction: new Float32Array(MAX_CONTACT_MANIFOLDS),
      isAerial,
      count: 0,
    },
    cornerFlags: {
      baseX,
      baseZ,
      tiltX: new Float32Array(CORNER_FLAG_COUNT),
      tiltZ: new Float32Array(CORNER_FLAG_COUNT),
      omegaX: new Float32Array(CORNER_FLAG_COUNT),
      omegaZ: new Float32Array(CORNER_FLAG_COUNT),
    },
    pseudoDispX: new Float32Array(MAX_PLAYERS),
    pseudoDispY: new Float32Array(MAX_PLAYERS),
    pseudoDispZ: new Float32Array(MAX_PLAYERS),
    invMass: new Float32Array(MAX_PLAYERS),
    invPosMass: new Float32Array(MAX_PLAYERS),
    yMin: new Float32Array(MAX_PLAYERS),
    yMax: new Float32Array(MAX_PLAYERS),
    radius: new Float32Array(MAX_PLAYERS),
    effMass: new Float32Array(MAX_PLAYERS),
    active: new Uint8Array(MAX_PLAYERS),
    prevBootX: new Float32Array(MAX_PLAYERS),
    prevBootZ: new Float32Array(MAX_PLAYERS),
    contactCount: 0,
    lastMaxPenetration: 0,
    idxA,
    idxB,
    nx,
    ny,
    nz,
    penetration: depth,
    accNormalJ: jnAccum,
    accTangentJ: jtAccum,
    closingSpeed: new Float32Array(MAX_CONTACT_MANIFOLDS),
    isAerial,
    selfHitGuardTimer: 0,
    lastTrackedOwnerId: state.ball.ownerId,
    lastTrackedTouchPlayerId: state.ball.lastTouchPlayerId,
    worldSteppedThisFrame: false,
    telemetry: {
      broadphasePairs: 0,
      activeManifolds: 0,
      maxPenetrationMm: 0,
      pgsIterations: PGS_ITERATIONS,
      ccdBallHits: 0,
      peakImpulseNs: 0,
      cornerFlagMaxTiltDeg: 0,
      solverTimeMs: 0,
    },
  };

  RUNTIME_MAP.set(state, rt);
  return rt;
}

export function getPhysicsTelemetrySnapshot(
  state: MatchEngineState
): PhysicsTelemetrySnapshot {
  return getOrCreateCollisionRuntime(state).telemetry;
}
