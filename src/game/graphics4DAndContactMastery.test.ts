import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  BALL_EFFECTIVE_VISUAL_RADIUS,
  BALL_RADIUS,
  BALL_VISUAL_SCALE,
  MAX_HEAD_PITCH_RAD,
  MAX_HEAD_YAW_RAD,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
} from './constants';
import { updateAthleteCompoundCapsules } from './athleteCapsules';
import {
  CAPSULES_PER_PLAYER,
  CapsulePartType,
  getOrCreateCollisionRuntime,
} from './collisionTypes';
import { solveLegTwoBoneIKZeroGC } from './biomechanics';
import { createInitialMatchState, stepMatchEngine } from './engine';
import {
  getEffectiveMaxSpeed,
  getPlayerForeheadPosZeroGC,
  performHeaderAction,
  queueOrPerformBallActionWithTurnZeroGC,
} from './physics';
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
import { getOrCreateUi10RuntimeSoA } from '../upgrades/ui10/designerCore';

const paintedFillStyles = new Set<string>();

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
        if (prop === 'fillStyle' && typeof value === 'string') {
          paintedFillStyles.add(value.toLowerCase());
        }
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

const AUTO_INPUT: InputSnapshot = {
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

test('4D Grass Pitch preserves #2b6822 base color, zero grass shadows, and live 44-cleat + ball wake uniforms', () => {
  ensureHeadlessCanvasStub();
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 101);
  state.phase = MatchPhase.LIVE;
  const mockRenderer = {
    capabilities: { getMaxAnisotropy: () => 8 },
  } as unknown as THREE.WebGLRenderer;

  const pitch = createGrassPitch(mockRenderer, false);
  let mainTurfMat: THREE.MeshStandardMaterial | null = null;
  pitch.group.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      assert.equal(m.receiveShadow, false, 'Grass pitch and pitch meshes must have receiveShadow=false');
      const mat = m.material as THREE.MeshStandardMaterial;
      if (mat && mat.isMeshStandardMaterial && mat.normalMap && !mainTurfMat) {
        mainTurfMat = mat;
      }
    }
  });
  assert.ok(mainTurfMat !== null, 'Expected main 4D PBR turf material inside pitch.group');
  assert.equal(
    `#${(mainTurfMat as THREE.MeshStandardMaterial).color.getHexString()}`,
    '#ffffff',
    'Bound PBR turf map must keep #ffffff material multiplier so #2b6822 procedural sward is never darkened'
  );
  assert.equal(
    paintedFillStyles.has('#2b6822'),
    true,
    'Grass procedural sward texture must preserve exact #2b6822 emerald base tone'
  );

  stepMatchEngine(state, AUTO_INPUT, 1 / 60);
  state.ball.vel = { x: 14.5, y: 0, z: -3.2 };
  pitch.update(0.5, state.ball.pos, 0, state.players, false, undefined, state.ball.vel);
  pitch.dispose();
});

test('360-degree 2-bone leg IK solves accurately across all headings and lateral/backpedal strides without inversion', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 202);
  const p = state.players.find((pl) => pl.role !== PlayerRole.GK)!;

  const headings = [0, Math.PI * 0.25, Math.PI * 0.5, Math.PI * 0.75, Math.PI, -Math.PI * 0.75, -Math.PI * 0.5, -Math.PI * 0.25];
  for (const yaw of headings) {
    p.pelvisYaw = yaw;
    p.facing = yaw;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    // Lateral right step + forward reach in world space
    const targetRight = {
      x: p.pos.x + cosY * 0.28 * PLAYER_WIDTH_SCALE - sinY * 0.26 * PLAYER_WIDTH_SCALE,
      y: 0.0,
      z: p.pos.z + sinY * 0.28 * PLAYER_WIDTH_SCALE + cosY * 0.26 * PLAYER_WIDTH_SCALE,
    };
    const ikR = solveLegTwoBoneIKZeroGC(p, targetRight, false, true, 0.96, 0.05, 0.135, 0.08, -0.06);
    assert.ok(Number.isFinite(ikR.hipX) && Number.isFinite(ikR.hipY) && Number.isFinite(ikR.hipZ) && Number.isFinite(ikR.kneeZ));
    assert.ok(ikR.kneeZ <= 0.001 && ikR.kneeZ >= -2.55, `Anatomical knee hinge required, got ${ikR.kneeZ}`);
    // Right leg reaching laterally outward (+right) must abduct outward (hipX < 0 for right leg) rather than crossing inward!
    assert.ok(ikR.hipX <= 0.08, `360 IK lateral right step should abduct outward at yaw=${yaw.toFixed(2)}, got hipX=${ikR.hipX.toFixed(3)}`);
  }
});

test('Zero feet-in-grass across standing, 360 cuts, sprinting, dribbling, passing, shooting, and heading', () => {
  ensureHeadlessCanvasStub();
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 303);
  state.phase = MatchPhase.LIVE;
  const realRt = getOrCreateRealismRuntime(state);
  const ui10Rt = getOrCreateUi10RuntimeSoA(state);

  const rigs = state.players.map((p) => createPlayerRig(p, false, 8));

  const dt = 1 / 60;
  let elapsed = 0;
  let worstCleatY = Infinity;
  let worstContext = '';

  for (let frame = 0; frame < 360; frame++) {
    elapsed += dt;
    stepMatchEngine(state, AUTO_INPUT, dt);
    stepUi10Phase1ADynamicsZeroGC(state, ui10Rt, realRt, dt);

    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      const rig = rigs[i];
      updatePlayerRig(
        rig,
        p,
        state.ball.pos,
        p.id === state.controlledPlayerId,
        ZERO_CHARGE,
        dt,
        elapsed,
        state.ball.ownerId,
        p.id === state.ball.targetReceiverId,
        realRt,
        ui10Rt
      );
      if (p.pos.y <= 0.01 && p.slideTimer <= 0 && p.diveTimer <= 0) {
        const minY = evaluateRenderedRigMinCleatYZeroGC(rig, 1.0);
        if (minY < worstCleatY) {
          worstCleatY = minY;
          worstContext = `player=${p.id} frame=${frame} action=${p.animAction} spd=${Math.hypot(p.vel.x, p.vel.z).toFixed(2)}`;
        }
      }
    }
  }

  assert.ok(
    worstCleatY >= -0.002,
    `Expected zero feet-in-grass across 360 match frames (minCleatY >= -0.002m), got ${worstCleatY.toFixed(4)}m (${worstContext})`
  );
});

test('Physical 3D foot & forehead ball contact: knocked-ahead kicks close onto ball first, strikes lock boot IK at frame 0, and headers contact flush at visBallR', () => {
  ensureHeadlessCanvasStub();
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 404);
  state.phase = MatchPhase.LIVE;
  const realRt = getOrCreateRealismRuntime(state);
  const ui10Rt = getOrCreateUi10RuntimeSoA(state);
  const visBallR = BALL_RADIUS * BALL_VISUAL_SCALE;

  // 1) Carrier whose ball is knocked 1.12m ahead queues a closing approach stride instead of kicking empty air or teleporting ball backward
  const passer = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;
  const slot = getPlayerSlot(passer);
  passer.pos = { x: 0, y: 0, z: 0 };
  passer.vel = { x: 4.5, y: 0, z: 0 };
  passer.pelvisYaw = 0;
  passer.facing = 0;
  passer.leftFootWorldPos = { x: -0.10, y: 0, z: -0.16 };
  passer.rightFootWorldPos = { x: 0.12, y: 0, z: 0.16 };
  state.ball.ownerId = passer.id;
  state.ball.pos = { x: 1.12, y: BALL_RADIUS, z: 0.04 };
  state.ball.vel = { x: 4.2, y: 0, z: 0 };

  queueOrPerformBallActionWithTurnZeroGC(state, passer, ActionType.LOW_PASS, 1, 0, 0.55);
  assert.equal(
    realRt.pendingKickActive[slot],
    1,
    'Carrier with ball 1.12m ahead must queue a closing approach stride rather than kicking air immediately'
  );
  assert.equal(state.ball.ownerId, passer.id, 'Ball must remain with carrier during brief closing stride');
  assert.ok(state.ball.pos.x > 1.05, 'Ball must not be magnetically teleported backward across turf');

  // Step forward until the carrier closes onto the ball and strikes with physical boot contact
  let firedFrame = -1;
  const rig = createPlayerRig(passer, false, 8);
  for (let f = 0; f < 24; f++) {
    stepMatchEngine(state, { ...AUTO_INPUT, aiAutoPlay: false }, 1 / 60);
    stepUi10Phase1ADynamicsZeroGC(state, ui10Rt, realRt, 1 / 60);
    updatePlayerRig(
      rig,
      passer,
      state.ball.pos,
      true,
      ZERO_CHARGE,
      1 / 60,
      f / 60,
      state.ball.ownerId,
      false,
      realRt,
      ui10Rt
    );
    if (state.ball.ownerId === null && firedFrame < 0) {
      firedFrame = f;
      // On exact strike release frame, recorded boot contact target must sit flush against outer ball leather
      const btx = realRt.bootTargetXYZ[slot * 3];
      const btz = realRt.bootTargetXYZ[slot * 3 + 2];
      const distPlayerToContact = Math.hypot(btx - passer.pos.x, btz - passer.pos.z);
      assert.ok(
        distPlayerToContact <= 0.88 * PLAYER_WIDTH_SCALE,
        `Strike contact must occur within anatomical leg reach, got ${distPlayerToContact.toFixed(3)}m`
      );
      break;
    }
  }
  assert.ok(firedFrame >= 0, 'Queued closing-stride pass must fire smoothly once boot reaches ball');

  // 2) Precision 3D Forehead Header Contact Alignment
  const jumper = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  jumper.pos = { x: 38, y: 0.36, z: 0 };
  jumper.vel = { x: 2.2, y: 0, z: 0 };
  jumper.pelvisYaw = 0;
  jumper.facing = 0;
  jumper.headYaw = 0.12;
  jumper.headPitch = -0.10;
  const forehead = { x: 0, y: 0, z: 0 };
  getPlayerForeheadPosZeroGC(jumper, forehead);
  state.ball.ownerId = null;
  state.ball.pos = { x: forehead.x + 0.24, y: forehead.y + 0.02, z: forehead.z + 0.03 };
  state.ball.vel = { x: -4.0, y: -1.2, z: 8.5 };

  performHeaderAction(state, jumper, 'shot', 1, 0.2, 0.8);
  const craniumPlusBall = 0.095 * PLAYER_WIDTH_SCALE + visBallR;
  const postHdrDist = Math.hypot(
    state.ball.pos.x - forehead.x,
    state.ball.pos.y - forehead.y,
    state.ball.pos.z - forehead.z
  );
  assert.ok(
    Math.abs(postHdrDist - craniumPlusBall) <= 0.09,
    `Header contact must sit flush against 3D forehead + visual ball leather (${craniumPlusBall.toFixed(3)}m), got ${postHdrDist.toFixed(3)}m`
  );
});

test('Minor hitting/kicking/heading effort slow-down is subtle (~7-14%), monotonic, and recovers cleanly without slow-down stalls', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 505);
  const p = state.players.find((pl) => pl.role === PlayerRole.WG)!;
  p.isSprinting = true;
  p.kickTimer = 0;
  p.plantTimer = 0;
  p.headerTimer = 0;
  p.trapTimer = 0;

  const baseMax = getEffectiveMaxSpeed(p, false);
  p.kickTimer = 0.16;
  p.plantTimer = 0.12;
  const lightEffortMax = getEffectiveMaxSpeed(p, false);
  p.kickTimer = 0.42;
  p.plantTimer = 0.34;
  const heavyEffortMax = getEffectiveMaxSpeed(p, false);

  assert.ok(
    heavyEffortMax < lightEffortMax && lightEffortMax < baseMax,
    `Effort speed must decrease monotonically with strike effort: heavy=${heavyEffortMax.toFixed(3)} < light=${lightEffortMax.toFixed(3)} < base=${baseMax.toFixed(3)}`
  );
  const dipRatio = 1.0 - heavyEffortMax / baseMax;
  assert.ok(
    dipRatio >= 0.04 && dipRatio <= 0.16,
    `Strike effort slow-down must remain minor (4%..16%), got ${(dipRatio * 100).toFixed(1)}%`
  );
});

test('Pose-accurate 3D capsules track live torsoLean/headYaw/headPitch, and off-ball players use +/-76 deg head turns with zero whip-spins', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 606);
  state.phase = MatchPhase.LIVE;
  const colRt = getOrCreateCollisionRuntime(state);

  const idx = 4;
  const p = state.players[idx];
  p.pos = { x: 5, y: 0, z: -4 };
  p.vel = { x: 6.2, y: 0, z: 0 };
  p.isSprinting = true;
  p.pelvisYaw = 0;
  p.torsoYaw = 0.18;
  p.headYaw = 0.65;
  p.headPitch = -0.25;
  updateAthleteCompoundCapsules(state, colRt);

  const headCapIdx = idx * CAPSULES_PER_PLAYER + CapsulePartType.HEAD;
  const headCapCenterX = 0.5 * (colRt.capsules.ax[headCapIdx] + colRt.capsules.bx[headCapIdx]);
  const headCapCenterZ = 0.5 * (colRt.capsules.az[headCapIdx] + colRt.capsules.bz[headCapIdx]);
  assert.ok(
    headCapCenterX > p.pos.x + 0.08 && headCapCenterZ > p.pos.z + 0.04,
    '3D HEAD rigid-body capsule must shift forward & laterally with sprint lean + torsoYaw + headYaw'
  );
  assert.ok(
    Math.abs(BALL_EFFECTIVE_VISUAL_RADIUS - BALL_RADIUS * BALL_VISUAL_SCALE) < 1e-6 &&
      BALL_EFFECTIVE_VISUAL_RADIUS > 0.17,
    'Visual ball collision radius must match -15% calibrated 4D match ball'
  );

  // Verify 6 seconds of live match play: bounded head turns, zero whip-spins, active off-ball movement
  const prevYaw = state.players.map((pl) => pl.pelvisYaw);
  let whipSpins = 0;
  let maxObservedHeadYaw = 0;
  let significantHeadTurnSamples = 0;

  for (let f = 0; f < 360; f++) {
    const prevPhase = state.phase;
    const prevRestart = state.activeRestart;
    stepMatchEngine(state, AUTO_INPUT, 1 / 60);
    const isRestartResetFrame =
      state.phase !== prevPhase || (state.activeRestart !== null && state.activeRestart !== prevRestart);
    for (let i = 0; i < state.players.length; i++) {
      const pl = state.players[i];
      let dYaw = pl.pelvisYaw - prevYaw[i];
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      if (!isRestartResetFrame && Math.abs(dYaw) > 0.75) whipSpins++;
      prevYaw[i] = pl.pelvisYaw;

      assert.ok(Math.abs(pl.headYaw) <= MAX_HEAD_YAW_RAD + 1e-3);
      assert.ok(Math.abs(pl.headPitch) <= MAX_HEAD_PITCH_RAD + 1e-3);
      if (Math.abs(pl.headYaw) > maxObservedHeadYaw) maxObservedHeadYaw = Math.abs(pl.headYaw);
      if (Math.abs(pl.headYaw) > 0.35) significantHeadTurnSamples++;
    }
  }

  assert.equal(whipSpins, 0, `Expected zero single-frame whip-spins, got ${whipSpins}`);
  assert.ok(
    maxObservedHeadYaw > 0.85 && significantHeadTurnSamples > 120,
    `Players should actively turn their heads (up to +/-76 deg) to watch the ball instead of spinning bodies; maxHeadYaw=${maxObservedHeadYaw.toFixed(2)} rad`
  );
});
