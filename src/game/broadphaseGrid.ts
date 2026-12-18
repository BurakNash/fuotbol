import {
  CollisionRigidBodyRuntime,
  GRID_CELL_SIZE,
  GRID_CELL_SIZE_X,
  GRID_COLS,
  GRID_MIN_X,
  GRID_MIN_Z,
  GRID_ROWS,
  MAX_BROADPHASE_PAIRS,
  MAX_PLAYERS,
} from './collisionTypes';
import { PLAYER_RADIUS } from './constants';
import { isPlayerSentOff } from './refereeFSM';
import { MatchEngineState } from './types';

function clampInt(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

/**
 * Rebuilds the zero-GC 2D XZ uniform spatial grid (28x19 = 532 cells, 4.0m cell size)
 * and emits deduplicated candidate player-player pairs using monotonic Uint32 stamp deduplication.
 */
export function buildBroadphaseSpatialGrid(
  state: MatchEngineState,
  rt: CollisionRigidBodyRuntime
): void {
  const { grid } = rt;
  const { players } = state;

  grid.cellHead.fill(-1);
  grid.entryCount = 0;
  grid.pairCount = 0;

  if (grid.stampId >= 0xffffffff) {
    grid.pairSeenStamp.fill(0);
    grid.stampId = 1;
  } else {
    grid.stampId++;
  }
  const stamp = grid.stampId;

  const queryHalfExtent = Math.max(PLAYER_RADIUS * 1.65, 0.92);
  const invCellX = 1.0 / GRID_CELL_SIZE_X;
  const invCellZ = 1.0 / GRID_CELL_SIZE;
  const count = Math.min(players.length, MAX_PLAYERS);
  const { capsules } = rt;

  for (let i = 0; i < count; i++) {
    const p = players[i];
    if (isPlayerSentOff(state, p.id)) continue;

    let sweepMinX = p.pos.x;
    let sweepMaxX = p.pos.x;
    let sweepMinZ = p.pos.z;
    let sweepMaxZ = p.pos.z;
    if (capsules.prevInitialized[i] === 1) {
      const px = capsules.prevPosX[i];
      const pz = capsules.prevPosZ[i];
      if (Math.abs(p.pos.x - px) < 2.5 && Math.abs(p.pos.z - pz) < 2.5) {
        if (px < sweepMinX) sweepMinX = px;
        if (px > sweepMaxX) sweepMaxX = px;
        if (pz < sweepMinZ) sweepMinZ = pz;
        if (pz > sweepMaxZ) sweepMaxZ = pz;
      }
    }

    const minCx = clampInt(
      Math.floor((sweepMinX - queryHalfExtent - GRID_MIN_X) * invCellX),
      0,
      GRID_COLS - 1
    );
    const maxCx = clampInt(
      Math.floor((sweepMaxX + queryHalfExtent - GRID_MIN_X) * invCellX),
      0,
      GRID_COLS - 1
    );
    const minCz = clampInt(
      Math.floor((sweepMinZ - queryHalfExtent - GRID_MIN_Z) * invCellZ),
      0,
      GRID_ROWS - 1
    );
    const maxCz = clampInt(
      Math.floor((sweepMaxZ + queryHalfExtent - GRID_MIN_Z) * invCellZ),
      0,
      GRID_ROWS - 1
    );

    for (let cz = minCz; cz <= maxCz; cz++) {
      const rowOffset = cz * GRID_COLS;
      for (let cx = minCx; cx <= maxCx; cx++) {
        if (grid.entryCount >= MAX_BROADPHASE_PAIRS) break;
        const cellIdx = rowOffset + cx;
        const entryIdx = grid.entryCount++;
        grid.entityId[entryIdx] = i;
        grid.entityNext[entryIdx] = grid.cellHead[cellIdx];
        grid.cellHead[cellIdx] = entryIdx;
      }
    }
  }

  const totalCells = GRID_COLS * GRID_ROWS;
  for (let cellIdx = 0; cellIdx < totalCells; cellIdx++) {
    let eA = grid.cellHead[cellIdx];
    while (eA !== -1) {
      const idA = grid.entityId[eA];
      let eB = grid.entityNext[eA];
      while (eB !== -1) {
        const idB = grid.entityId[eB];
        const lo = idA < idB ? idA : idB;
        const hi = idA < idB ? idB : idA;
        if (lo !== hi) {
          const stampKey = lo * MAX_PLAYERS + hi;
          if (grid.pairSeenStamp[stampKey] !== stamp) {
            grid.pairSeenStamp[stampKey] = stamp;
            if (grid.pairCount < MAX_BROADPHASE_PAIRS) {
              grid.pairA[grid.pairCount] = lo;
              grid.pairB[grid.pairCount] = hi;
              grid.pairCount++;
            }
          }
        }
        eB = grid.entityNext[eB];
      }
      eA = grid.entityNext[eA];
    }
  }

  rt.telemetry.broadphasePairs = grid.pairCount;
}

/**
 * Queries the spatial grid along the ball's swept XZ AABB [p0 -> p1] padded by padRadius,
 * writing deduplicated candidate player indices into `rt.grid.ballCandidatePlayers` (zero-GC).
 */
export function queryBallBroadphaseCapsules(
  rt: CollisionRigidBodyRuntime,
  p0x: number,
  p0z: number,
  p1x: number,
  p1z: number,
  padRadius: number
): number {
  const { grid } = rt;
  grid.ballCandidateCount = 0;

  if (grid.ballStampId >= 0xffffffff) {
    grid.ballQueryStamp.fill(0);
    grid.ballStampId = 1;
  } else {
    grid.ballStampId++;
  }
  const stamp = grid.ballStampId;

  const minX = (p0x < p1x ? p0x : p1x) - padRadius;
  const maxX = (p0x > p1x ? p0x : p1x) + padRadius;
  const minZ = (p0z < p1z ? p0z : p1z) - padRadius;
  const maxZ = (p0z > p1z ? p0z : p1z) + padRadius;

  const invCellX = 1.0 / GRID_CELL_SIZE_X;
  const invCellZ = 1.0 / GRID_CELL_SIZE;
  const minCx = clampInt(Math.floor((minX - GRID_MIN_X) * invCellX), 0, GRID_COLS - 1);
  const maxCx = clampInt(Math.floor((maxX - GRID_MIN_X) * invCellX), 0, GRID_COLS - 1);
  const minCz = clampInt(Math.floor((minZ - GRID_MIN_Z) * invCellZ), 0, GRID_ROWS - 1);
  const maxCz = clampInt(Math.floor((maxZ - GRID_MIN_Z) * invCellZ), 0, GRID_ROWS - 1);

  for (let cz = minCz; cz <= maxCz; cz++) {
    const rowOffset = cz * GRID_COLS;
    for (let cx = minCx; cx <= maxCx; cx++) {
      let entry = grid.cellHead[rowOffset + cx];
      while (entry !== -1) {
        const pid = grid.entityId[entry];
        if (grid.ballQueryStamp[pid] !== stamp) {
          grid.ballQueryStamp[pid] = stamp;
          grid.ballCandidatePlayers[grid.ballCandidateCount++] = pid;
        }
        entry = grid.entityNext[entry];
      }
    }
  }

  return grid.ballCandidateCount;
}
