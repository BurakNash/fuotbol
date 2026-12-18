import assert from 'node:assert/strict';
import test from 'node:test';
import { PITCH_HALF_L } from '../constants';
import { createInitialMatchState } from '../engine';
import {
  DifficultyLevel,
  MatchPhase,
  PlayerRole,
  TeamSide,
  Vec3,
} from '../types';
import { updateHungarianMarking } from './assignment';
import { getTeamBackline, getTeamPressing } from './defense';
import {
  GRID_CELLS_532,
  GRID_COLS_28,
  GRID_ROWS_19,
  PLAYABLE_BOUND_X,
  PLAYABLE_BOUND_Z,
  SACCHI_MAX_BLOCK_DEPTH_M,
  computeAnisotropicInfluenceZeroGC,
  computePerfilarsePelvisYawZeroGC,
  computeSacchiMarkingTargetZeroGC,
  gridColToWorldX,
  gridRowToWorldZ,
  isWithinPlayableBounds532,
  refineOffBallPositionStencilZeroGC,
  refineSetPieceHybridZeroGC,
  refineSweeperGKBisectorZeroGC,
  updatePositioningGridsZeroGC,
  updateTransitionAndSacchiCompactnessZeroGC,
} from './positioning';
import { getOrCreateRuntime } from './types';

test('Pillar 1: Oblique drop-shaped rear contraction eliminates backward reach inflation behind sprinting defender', () => {
  // Defender at (0, 0) sprinting +X at 8.2 m/s
  const fwdReach = computeAnisotropicInfluenceZeroGC(0, 0, 8.2, 0, false, 15.0, 1.0, 7.5, 0);
  const rearReach = computeAnisotropicInfluenceZeroGC(0, 0, 8.2, 0, false, 15.0, 1.0, -0.5, 0);
  const rearPlanted = computeAnisotropicInfluenceZeroGC(0, 0, 8.2, 0, true, 15.0, 1.0, -0.5, 0);

  assert.ok(
    fwdReach > rearReach * 1.6,
    `Forward sprint reach (${fwdReach}) must dominate oblique contracted rear reach (${rearReach})`
  );
  assert.ok(
    rearPlanted < rearReach,
    'Active plantTimer deceleration skew must further contract backward reach'
  );
});

test('Pillar 2: Mandatory 0.0 out-of-bounds masking outside [-50, 50]x[-32, 32] & zero OOB 3x3 stencil drift', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const rt = getOrCreateRuntime(state);

  updatePositioningGridsZeroGC(state, rt);
  assert.equal(rt.positioning.obpvHome532.length, GRID_CELLS_532);

  for (let r = 0; r < GRID_ROWS_19; r++) {
    const cz = gridRowToWorldZ(r);
    for (let c = 0; c < GRID_COLS_28; c++) {
      const cx = gridColToWorldX(c);
      const idx = r * GRID_COLS_28 + c;
      if (!isWithinPlayableBounds532(cx, cz)) {
        assert.equal(rt.positioning.obpvHome532[idx], 0.0);
        assert.equal(rt.positioning.obpvAway532[idx], 0.0);
        assert.equal(rt.positioning.dxtHome532[idx], 0.0);
        assert.equal(rt.positioning.dxtAway532[idx], 0.0);
      }
    }
  }

  // Test extreme wide winger near touchline/endline corner: stencil must NEVER drift outside playable bounds
  const winger = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG)!;
  winger.pos.x = PLAYABLE_BOUND_X - 0.6;
  winger.pos.z = PLAYABLE_BOUND_Z - 0.4;
  const target: Vec3 = { x: PITCH_HALF_L + 1.5, y: 0, z: 35.0 };
  refineOffBallPositionStencilZeroGC(winger, true, state.players[5], state, rt, target);

  assert.ok(
    Math.abs(target.x) <= PLAYABLE_BOUND_X && Math.abs(target.z) <= PLAYABLE_BOUND_Z,
    `Refined stencil target (${target.x}, ${target.z}) violated playable bounds`
  );
});

test('Pillar 2 & 3: Deadband hysteresis preserves settledAtTarget & Perfilarse yaw is singularity-free at p_z = 0', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const rt = getOrCreateRuntime(state);
  updatePositioningGridsZeroGC(state, rt);

  const cm = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;
  cm.pos.x = 8.0;
  cm.pos.z = 0.0;
  cm.settledAtTarget = true;

  const firstTarget: Vec3 = { x: 8.2, y: 0, z: 0.1 };
  refineOffBallPositionStencilZeroGC(cm, true, state.players[4], state, rt, firstTarget);
  const latchedX = firstTarget.x;
  const latchedZ = firstTarget.z;
  cm.pos.x = latchedX + 0.2;
  cm.pos.z = latchedZ - 0.15;

  // Small perturbation within deadband while settledAtTarget === true must hold latched target
  const perturbedTarget: Vec3 = { x: latchedX + 0.35, y: 0, z: latchedZ + 0.25 };
  refineOffBallPositionStencilZeroGC(cm, true, state.players[4], state, rt, perturbedTarget);
  assert.ok(Math.abs(perturbedTarget.x - latchedX) < 1e-5);
  assert.ok(Math.abs(perturbedTarget.z - latchedZ) < 1e-5);

  // Singularity-free Perfilarse bisector yaw when receiver stands on centerline p_z = 0 directly between ball and goal
  cm.pos.x = 12.0;
  cm.pos.z = 0.0;
  const colinearBall: Vec3 = { x: 30.0, y: 0.11, z: 0.0 }; // u_ball = (+1, 0), u_goal = (+1, 0) or opposite when ball behind
  const oppositeBall: Vec3 = { x: -10.0, y: 0.11, z: 0.0 }; // u_ball = (-1, 0), u_goal = (+1, 0) -> u_ball + u_goal = (0, 0)!

  const yawSame = computePerfilarsePelvisYawZeroGC(cm, colinearBall, TeamSide.HOME);
  const yawSingular = computePerfilarsePelvisYawZeroGC(cm, oppositeBall, TeamSide.HOME);
  assert.ok(Number.isFinite(yawSame));
  assert.ok(
    Number.isFinite(yawSingular) && Math.abs(yawSingular) > 0.15,
    `Colinear singularity yaw (${yawSingular}) must open hips cleanly away from zero degeneracy`
  );
});

test('Pillar 3 & 4: D2 dihedral reflection symmetry on set pieces, Sacchi <=25m block clamp, cover-shadow #6 skip & GK bisector', () => {
  const sHome = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const sAway = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  sHome.phase = MatchPhase.LIVE;
  sAway.phase = MatchPhase.LIVE;

  const rtH = getOrCreateRuntime(sHome);
  const rtA = getOrCreateRuntime(sAway);

  // 1. D2 Dihedral Reflection Symmetry on Corner Kicks (HOME right corner vs AWAY mirrored left corner)
  rtH.activeSetPiece = {
    kind: 'CORNER',
    team: TeamSide.HOME,
    takerId: sHome.players[7].id,
    spot: { x: PITCH_HALF_L, y: 0, z: 34 },
    timer: 2.0,
  };
  rtA.activeSetPiece = {
    kind: 'CORNER',
    team: TeamSide.AWAY,
    takerId: sAway.players[11 + 7].id,
    spot: { x: -PITCH_HALF_L, y: 0, z: -34 },
    timer: 2.0,
  };

  const homeSt = sHome.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 9)!;
  const awaySt = sAway.players.find((p) => p.team === TeamSide.AWAY && p.shirtNumber === 9)!;
  const tH: Vec3 = { x: 0, y: 0, z: 0 };
  const tA: Vec3 = { x: 0, y: 0, z: 0 };
  refineSetPieceHybridZeroGC(homeSt, sHome, rtH, tH);
  refineSetPieceHybridZeroGC(awaySt, sAway, rtA, tA);
  assert.ok(Math.abs(tH.x + tA.x) < 1e-4, `D2 X reflection mismatch: ${tH.x} vs ${tA.x}`);
  assert.ok(Math.abs(tH.z + tA.z) < 1e-4, `D2 Z reflection mismatch: ${tH.z} vs ${tA.z}`);

  // 2. Arrigo Sacchi <= 25.0m longitudinal block clamp
  const defMid = sHome.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 8)!;
  const highOpp = sHome.players.find((p) => p.team === TeamSide.AWAY && p.shirtNumber === 4)!;
  const bl = getTeamBackline(rtH, TeamSide.HOME);
  bl.targetLineX = -28.0;
  highOpp.pos.x = 24.0;
  highOpp.pos.z = 5.0;
  sHome.ball.pos.x = 26.0;
  sHome.ball.pos.z = 4.0;

  const markTarget: Vec3 = { x: 0, y: 0, z: 0 };
  computeSacchiMarkingTargetZeroGC(defMid, highOpp, sHome, rtH, markTarget);
  assert.ok(
    markTarget.x - bl.targetLineX <= SACCHI_MAX_BLOCK_DEPTH_M + 1e-3,
    `Sacchi block depth (${markTarget.x - bl.targetLineX}m) exceeded 25.0m`
  );

  // 3. Velocity-occluded cover-shadow skips opposing #6 in Hungarian bipartite marking
  const presser = sHome.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 9)!;
  const oppCarrier = sHome.players.find((p) => p.team === TeamSide.AWAY && p.shirtNumber === 4)!;
  const oppPivot6 = sHome.players.find((p) => p.team === TeamSide.AWAY && p.shirtNumber === 6)!;
  oppCarrier.pos.x = 20.0;
  oppCarrier.pos.z = 0.0;
  sHome.ball.ownerId = oppCarrier.id;
  sHome.ball.pos.x = 20.0;
  sHome.ball.pos.z = 0.0;

  presser.pos.x = 16.0;
  presser.pos.z = 0.0;
  presser.vel.x = 0;
  presser.vel.z = 0;
  getTeamPressing(rtH, TeamSide.HOME).primaryId = presser.id;

  // Place opposing #6 directly behind presser along ball->presser ray
  oppPivot6.pos.x = 10.0;
  oppPivot6.pos.z = 0.0;

  updateTransitionAndSacchiCompactnessZeroGC(
    sHome,
    rtH,
    TeamSide.AWAY,
    TeamSide.HOME,
    oppCarrier,
    0.1
  );
  assert.notEqual(
    rtH.positioning.occludedOppMask[0] & (1 << oppPivot6.index),
    0,
    'Opposing #6 behind primary presser must be flagged in occludedOppMask'
  );
  updateHungarianMarking(TeamSide.HOME, sHome, rtH);
  let pivotAssigned = false;
  rtH.homeMarkingMap.forEach((oppId) => {
    if (oppId === oppPivot6.id) pivotAssigned = true;
  });
  assert.equal(pivotAssigned, false, 'Occluded #6 must be skipped by Hungarian marking');

  // 4. Goalkeeper angle-bisector wrapper anchors GK on post-to-post bisector
  const gk = sHome.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.GK)!;
  sHome.ball.pos.x = -38.0;
  sHome.ball.pos.z = 11.0;
  const gkTarget: Vec3 = { x: -50.5, y: 0, z: 0 };
  refineSweeperGKBisectorZeroGC(gk, sHome, rtH, gkTarget);
  assert.ok(gkTarget.z > 0.8, 'GK bisector wrapper must shift keeper toward near-post angle bisector');
});
