import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  BALL_RADIUS,
  BALL_VISUAL_SCALE,
  GOAL_HEIGHT,
  GOAL_WIDTH,
  PITCH_LENGTH,
  PITCH_WIDTH,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
  SPRINT_SPEED_MULTIPLIER,
} from './constants';
import { createInitialMatchState, stepMatchEngine } from './engine';
import { performBallAction } from './physics';
import { getOrCreateRealismRuntime, getPlayerSlot } from './realismRuntime';
import {
  ActionType,
  ChargeIndicatorState,
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  PlayerRole,
  TeamSide,
  TurfSurfacePreset,
} from './types';
import { createGrassPitch } from '../three/GrassShader';
import {
  createPlayerRig,
  evaluateRenderedRigMinCleatYZeroGC,
  stepUi10Phase1ADynamicsZeroGC,
  updatePlayerRig,
} from '../three/PlayerMesh';
import { createProMatchBallMaterialsPBR } from '../upgrades/ui10/02A_Phase1B_AthletePbr_And_MatchBallPbr';
import {
  BroadcastGradeShader,
  createViscoelasticGoalAssembly,
} from '../upgrades/ui10/03C_Phase2A_CatenaryGoalNet_Floodlights_And_BroadcastPostFx';
import { getOrCreateUi10RuntimeSoA } from '../upgrades/ui10/designerCore';

function ensureHeadlessCanvasStub(): void {
  if (typeof globalThis.document !== 'undefined') return;
  const makeGradient = () => ({
    addColorStop: () => undefined,
  });
  const makeCanvas = () => {
    const canvasObj: Record<string, unknown> = {
      width: 256,
      height: 256,
      style: {},
    };
    const ctxTarget: Record<string, unknown> = {
      canvas: canvasObj,
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      globalAlpha: 1,
      createLinearGradient: makeGradient,
      createRadialGradient: makeGradient,
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(Math.max(1, w * h * 4)).fill(128),
      }),
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
      }),
      measureText: () => ({ width: 24 }),
    };
    const ctxProxy = new Proxy(ctxTarget, {
      get(target, prop: string) {
        if (prop in target) return target[prop];
        return () => undefined;
      },
      set(target, prop: string, value: unknown) {
        target[prop] = value;
        return true;
      },
    });
    canvasObj.getContext = () => ctxProxy;
    return canvasObj;
  };

  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => {
      if (tag === 'canvas') return makeCanvas();
      return { style: {} };
    },
  };
}

const IDLE_INPUT: InputSnapshot = {
  moveX: 0,
  moveZ: 0,
  sprintHeld: false,
  lowPassHeld: false,
  lowPassJustReleased: false,
  lowPassCharge: 0,
  lobHeld: false,
  lobJustPressed: false,
  lobJustReleased: false,
  lobCharge: 0,
  throughHeld: false,
  throughJustReleased: false,
  throughCharge: 0,
  shootHeld: false,
  shootJustPressed: false,
  shootJustReleased: false,
  shootCharge: 0,
  switchJustPressed: false,
  aiAutoPlay: true,
};

const ZERO_CHARGE: ChargeIndicatorState = {
  activeAction: null,
  power: 0,
  lockedPower: 0,
  flashTimer: 0,
};

test('Dark-screen prevention: all 22 PlayerRig geometries, grass pitch, goal nets & match ball have 100% finite attributes and zero NaN tangents', () => {
  ensureHeadlessCanvasStub();

  const t0 = performance.now();
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 2026);
  state.phase = MatchPhase.LIVE;

  const mockRenderer = {
    capabilities: { getMaxAnisotropy: () => 8 },
  } as unknown as THREE.WebGLRenderer;
  const pitch = createGrassPitch(mockRenderer, false);
  const ballMats = createProMatchBallMaterialsPBR(8);
  const goalLeft = createViscoelasticGoalAssembly(-1, false);
  const goalRight = createViscoelasticGoalAssembly(1, false);
  const rigs = state.players.map((p) => createPlayerRig(p, true, 8));
  const initElapsedMs = performance.now() - t0;

  // Startup procedural geometry + texture creation must never freeze mount (> 3s)
  assert.ok(
    initElapsedMs < 3500,
    `Expected fast non-blocking 3D asset initialization (< 3500ms), got ${initElapsedMs.toFixed(1)}ms`
  );

  // Verify grass pitch strictly has receiveShadow disabled (zero shadows on grass)
  let checkedTurfMesh = false;
  pitch.group.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      assert.equal(m.receiveShadow, false, 'Grass and pitch markings must never receive shadows');
      if (m.geometry.attributes.position.count >= 4) checkedTurfMesh = true;
    }
  });
  assert.ok(checkedTurfMesh, 'Expected main turf mesh inside pitch group');

  // Inspect every BufferGeometry across pitch, goals, and all 22 player rigs for finite attributes & zero NaN tangents
  const inspectRoot = new THREE.Group();
  inspectRoot.add(pitch.group, goalLeft.group, goalRight.group);
  for (const rig of rigs) {
    assert.equal(rig.contactShadows.coreShadow.visible, false, 'Contact coreShadow on grass must stay hidden');
    assert.equal(rig.contactShadows.leftCleatShadow.visible, false, 'Contact leftCleatShadow on grass must stay hidden');
    assert.equal(rig.contactShadows.rightCleatShadow.visible, false, 'Contact rightCleatShadow on grass must stay hidden');
    inspectRoot.add(rig.root);
  }

  const ballMesh = new THREE.Mesh(new THREE.SphereGeometry(BALL_RADIUS, 48, 36), ballMats.material);
  inspectRoot.add(ballMesh);

  let meshCount = 0;
  const seenGeos = new Set<THREE.BufferGeometry>();

  inspectRoot.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    meshCount++;
    const mesh = obj as THREE.Mesh;
    const geo = mesh.geometry;
    if (seenGeos.has(geo)) return;
    seenGeos.add(geo);

    assert.equal(
      geo.attributes.tangent,
      undefined,
      'Geometries must omit precomputed vertex tangents to prevent degenerate pole/cap NaN tangents in HalfFloat HDR bloom'
    );

    for (const attrName of ['position', 'normal', 'uv'] as const) {
      const attr = geo.getAttribute(attrName);
      if (!attr) continue;
      const arr = attr.array;
      for (let i = 0; i < arr.length; i++) {
        assert.ok(
          Number.isFinite(arr[i]),
          `Non-finite float at ${attrName}[${i}] on mesh geometry`
        );
      }
    }
  });

  assert.ok(meshCount >= 22 * 12, `Expected rich multi-part 3D scene meshes, inspected ${meshCount}`);
  assert.ok(
    BroadcastGradeShader.fragmentShader.includes('sanitizeHdr'),
    'BroadcastGradeShader must sanitize HDR channels against NaN/Inf propagation'
  );

  ballMats.dispose();
  pitch.dispose();
  goalLeft.dispose();
  goalRight.dispose();
});

test('Calibrated realistic proportions, sprint speed, flush boot-to-ball contact, zero sticky glue & 4D rig stability', () => {
  ensureHeadlessCanvasStub();

  // Verify calibrated realistic player/goal/pitch math & sprint multiplier
  assert.equal(PLAYER_HEIGHT_SCALE, 1.7625);
  assert.equal(PLAYER_WIDTH_SCALE, 1.518);
  assert.equal(SPRINT_SPEED_MULTIPLIER, 3.726);
  assert.equal(GOAL_WIDTH, 13.725);
  assert.equal(GOAL_HEIGHT, 4.575);
  assert.ok(PITCH_LENGTH > 170 && PITCH_WIDTH > 100);

  // 1.82m player standing height relative to 3.66m crossbar (~74.9%, matching real 1.82m / 2.44m = 74.6%)
  const approxRenderedPlayerHeightM = 1.94 * PLAYER_HEIGHT_SCALE;
  const goalHeightRatio = approxRenderedPlayerHeightM / GOAL_HEIGHT;
  assert.ok(
    goalHeightRatio > 0.70 && goalHeightRatio < 0.80,
    `Expected realistic player-to-crossbar stature ratio (~0.75), got ${goalHeightRatio.toFixed(3)}`
  );

  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 404);
  state.phase = MatchPhase.LIVE;
  state.aiAutoPlayActive = true;
  const realRt = getOrCreateRealismRuntime(state);
  const ui10Rt = getOrCreateUi10RuntimeSoA(state, false);
  const rigs = state.players.map((p) => createPlayerRig(p, false, 4));

  // Verify flush outer-leather boot IK contact on kick (ball surface + outer boot vamp thickness, zero floating gap)
  const passer = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;
  const slot = getPlayerSlot(passer);
  passer.pos.x = 0;
  passer.pos.z = 0;
  passer.facing = 0;
  passer.pelvisYaw = 0;
  state.ball.ownerId = passer.id;
  state.ball.pos.x = 0.42;
  state.ball.pos.y = BALL_RADIUS;
  state.ball.pos.z = 0;
  performBallAction(state, passer, ActionType.LOW_PASS, 1, 0, 0.6);

  const visBallR = BALL_RADIUS * BALL_VISUAL_SCALE;
  const ankleToBallDist = Math.hypot(
    state.ball.pos.x - realRt.bootTargetXYZ[slot * 3],
    state.ball.pos.z - realRt.bootTargetXYZ[slot * 3 + 2]
  );
  const expectedOuterLeatherOffset = 0.068 * PLAYER_WIDTH_SCALE;
  assert.ok(
    Math.abs(ankleToBallDist - (visBallR + expectedOuterLeatherOffset)) < 0.06,
    `Expected flush outer-leather boot contact (~${(visBallR + expectedOuterLeatherOffset).toFixed(3)}m), got ${ankleToBallDist.toFixed(3)}m`
  );

  // Step 4 seconds (240 frames at 60Hz) of full 11v11 live simulation + 4D rig updates
  const dt = 1 / 60;
  for (let frame = 0; frame < 240; frame++) {
    stepMatchEngine(state, IDLE_INPUT, dt);
    stepUi10Phase1ADynamicsZeroGC(state, ui10Rt, realRt, dt);

    assert.ok(
      Number.isFinite(state.ball.pos.x) &&
        Number.isFinite(state.ball.pos.y) &&
        Number.isFinite(state.ball.pos.z),
      `Ball position became non-finite at frame ${frame}`
    );

    for (let i = 0; i < state.players.length; i++) {
      const pl = state.players[i];
      const rig = rigs[i];
      updatePlayerRig(
        rig,
        pl,
        state.ball.pos,
        pl.id === state.controlledPlayerId,
        ZERO_CHARGE,
        dt,
        state.stats.halfClockSeconds,
        state.ball.ownerId,
        pl.id === state.ball.targetReceiverId,
        realRt,
        ui10Rt
      );
      assert.ok(
        Number.isFinite(rig.root.position.x) &&
          Number.isFinite(rig.root.position.y) &&
          Number.isFinite(rig.root.position.z) &&
          Number.isFinite(rig.pelvisGroup.position.y),
        `Rig transform became non-finite for player ${pl.id} at frame ${frame}`
      );
      if (pl.pos.y <= 0.01 && pl.slideTimer <= 0) {
        const minCleatY = evaluateRenderedRigMinCleatYZeroGC(rig, 1.0);
        assert.ok(
          minCleatY >= -0.02,
          `Cleats must stay grounded above sub-turf clipping (got minCleatY=${minCleatY.toFixed(4)}m)`
        );
      }
    }
  }
});
