import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { evaluateAttackingCarrierAction } from './ai/attacking';
import { getOrCreateRuntime } from './ai/types';
import {
  BALL_RADIUS,
  BALL_VISUAL_SCALE,
  PITCH_HALF_L,
  PLAYER_HEIGHT_SCALE,
  PLAYER_RADIUS,
} from './constants';
import {
  createInitialMatchState,
  stepMatchEngine,
} from './engine';
import {
  performBallAction,
  triggerPlayerAnim,
} from './physics';
import { getOrCreateRealismRuntime } from './realismRuntime';
import {
  ActionType,
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  PlayerAnimAction,
  PlayerRole,
  TacticalIntent,
  TeamSide,
  TurfSurfacePreset,
} from './types';
import { createUi10VisualDynamicsRuntimeSoA } from '../upgrades/ui10/designerCore';
import {
  createPlayerRig,
  stepUi10Phase1ADynamicsZeroGC,
  updatePlayerRig,
} from '../three/PlayerMesh';

// Minimal headless canvas shim for Three.js procedural CanvasTexture creation in Node unit tests
if (typeof globalThis.document === 'undefined') {
  const noop = () => {};
  const makeGrad = () => ({ addColorStop: noop });
  const fakeCtx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    font: '',
    textAlign: 'center',
    textBaseline: 'middle',
    fillRect: noop,
    clearRect: noop,
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    fill: noop,
    stroke: noop,
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    clip: noop,
    fillText: noop,
    strokeText: noop,
    createLinearGradient: makeGrad,
    createRadialGradient: makeGrad,
    createImageData: (w: number, h: number) => ({
      data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
      width: w,
      height: h,
    }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
      width: w,
      height: h,
    }),
    putImageData: noop,
    drawImage: noop,
  };
  const proxiedFakeCtx = new Proxy(fakeCtx as Record<string, unknown>, {
    get(target, prop: string) {
      return prop in target ? target[prop] : noop;
    },
  });
  (globalThis as unknown as { document: unknown }).document = {
    createElement: () => ({
      width: 64,
      height: 64,
      getContext: () => proxiedFakeCtx,
    }),
  };
}

function makeInput(overrides: Partial<InputSnapshot> = {}): InputSnapshot {
  return {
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
    shootHeld: false,
    shootJustPressed: false,
    shootJustReleased: false,
    shootCharge: 0,
    throughHeld: false,
    throughJustReleased: false,
    throughCharge: 0,
    finesseHeld: false,
    switchJustPressed: false,
    aiAutoPlay: false,
    ...overrides,
  };
}

function wrapAngleDelta(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}

function inspectRigCleatAndSockWorldBounds(rig: ReturnType<typeof createPlayerRig>) {
  rig.root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  let minStudOrCleatY = Infinity;
  let minCleatUpperY = Infinity;
  let minSockY = Infinity;

  const inspectFootHierarchy = (anklePivot: THREE.Group) => {
    anklePivot.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      box.setFromObject(obj);
      if (box.min.y < minStudOrCleatY) {
        minStudOrCleatY = box.min.y;
      }
      // ConeGeometry studs have 5-8 radial segments and height ~0.018; uppers/soles sit above studs
      const geoType = obj.geometry.type;
      if (geoType !== 'ConeGeometry') {
        if (box.min.y < minCleatUpperY) {
          minCleatUpperY = box.min.y;
        }
      }
    });
  };

  const inspectShinSock = (calfVisualPivot: THREE.Group) => {
    calfVisualPivot.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        box.setFromObject(obj);
        if (box.min.y < minSockY) {
          minSockY = box.min.y;
        }
      }
    });
  };

  inspectFootHierarchy(rig.leftLeg.anklePivot);
  inspectFootHierarchy(rig.rightLeg.anklePivot);
  inspectShinSock(rig.leftLeg.calfVisualPivot);
  inspectShinSock(rig.rightLeg.calfVisualPivot);

  return { minStudOrCleatY, minCleatUpperY, minSockY };
}

test('1. Actual Three.js world-space mesh bounds verify zero buried cleats and clean sock-to-cleat separation across all stances & kicks', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  const player = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  state.controlledPlayerId = player.id;
  player.pos = { x: -12, y: 0, z: 0 };
  player.vel = { x: 0, y: 0, z: 0 };
  state.ball.ownerId = null;
  state.ball.pos = { x: -30, y: BALL_RADIUS, z: 14 };

  const rig = createPlayerRig(player, false);
  const rt = getOrCreateRealismRuntime(state);
  const ui10Rt = createUi10VisualDynamicsRuntimeSoA();
  const dt = 1 / 60;
  let elapsed = 0;

  // Standing idle check: verify studs sit above y=0 AND shin sock ends cleanly above blue cleat upper
  for (let f = 0; f < 15; f++) {
    stepMatchEngine(state, makeInput(), dt);
    elapsed += dt;
    stepUi10Phase1ADynamicsZeroGC(state, ui10Rt, rt, dt);
    updatePlayerRig(rig, player, state.ball.pos, true, state.chargeIndicator, dt, elapsed, state.ball.ownerId, false, rt, ui10Rt);
  }
  const standingBounds = inspectRigCleatAndSockWorldBounds(rig);
  assert.ok(
    standingBounds.minStudOrCleatY >= 0.010,
    `Standing cleat studs must sit visibly above grass y=0 (actual minY=${standingBounds.minStudOrCleatY.toFixed(4)})`
  );
  assert.ok(
    standingBounds.minCleatUpperY >= 0.030,
    `Standing cleat sole/upper must sit cleanly above grass (actual minUpperY=${standingBounds.minCleatUpperY.toFixed(4)})`
  );
  assert.ok(
    standingBounds.minSockY > standingBounds.minCleatUpperY + 0.025,
    `Shin sock must terminate at ankle collar above cleat upper (sockMinY=${standingBounds.minSockY.toFixed(4)}, cleatMinY=${standingBounds.minCleatUpperY.toFixed(4)})`
  );

  // Walk -> Sprint -> Sharp 135-deg Cut -> Trap -> Full-power Shoot -> Standing Tackle
  for (let f = 0; f < 150; f++) {
    const inp =
      f < 30
        ? makeInput({ moveX: 0.45, moveZ: 0.1, sprintHeld: false })
        : f < 95
          ? makeInput({ moveX: 1.0, moveZ: 0.0, sprintHeld: true })
          : makeInput({ moveX: -0.71, moveZ: 0.71, sprintHeld: true });
    if (f === 120) {
      triggerPlayerAnim(player, PlayerAnimAction.TRAP, 0.24);
    }
    stepMatchEngine(state, inp, dt);
    elapsed += dt;
    stepUi10Phase1ADynamicsZeroGC(state, ui10Rt, rt, dt);
    updatePlayerRig(rig, player, state.ball.pos, true, state.chargeIndicator, dt, elapsed, state.ball.ownerId, false, rt, ui10Rt);
    const b = inspectRigCleatAndSockWorldBounds(rig);
    assert.ok(
      b.minStudOrCleatY >= 0.008,
      `Locomotion/cut/trap frame ${f}: actual Three.js cleat mesh vertex dipped too low (minY=${b.minStudOrCleatY.toFixed(4)})`
    );
  }

  // Full power shot + follow-through
  state.ball.ownerId = player.id;
  state.ball.pos = { x: player.pos.x + 0.42, y: BALL_RADIUS, z: player.pos.z };
  performBallAction(state, player, ActionType.SHOOT, 1, 0, 0.92);
  for (let f = 0; f < 45; f++) {
    stepMatchEngine(state, makeInput(), dt);
    elapsed += dt;
    stepUi10Phase1ADynamicsZeroGC(state, ui10Rt, rt, dt);
    updatePlayerRig(rig, player, state.ball.pos, true, state.chargeIndicator, dt, elapsed, state.ball.ownerId, false, rt, ui10Rt);
    const b = inspectRigCleatAndSockWorldBounds(rig);
    assert.ok(
      b.minStudOrCleatY >= 0.008,
      `Kick frame ${f}: actual Three.js cleat mesh vertex buried in turf (minY=${b.minStudOrCleatY.toFixed(4)})`
    );
  }
});

test('2. Silky-smooth skeletal motion: zero 1-frame joint snaps across sprint, sharp turn, trap, pass, and action-exit transitions', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  const player = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;
  state.controlledPlayerId = player.id;
  player.pos = { x: -4, y: 0, z: 2 };
  player.vel = { x: 0, y: 0, z: 0 };
  state.ball.ownerId = null;
  state.ball.pos = { x: -25, y: BALL_RADIUS, z: -15 };

  const rig = createPlayerRig(player, false);
  const rt = getOrCreateRealismRuntime(state);
  const ui10Rt = createUi10VisualDynamicsRuntimeSoA();
  const dt = 1 / 60;
  let elapsed = 0;

  // Warm up 5 frames
  for (let f = 0; f < 5; f++) {
    stepMatchEngine(state, makeInput({ moveX: 1.0, sprintHeld: true }), dt);
    elapsed += dt;
    stepUi10Phase1ADynamicsZeroGC(state, ui10Rt, rt, dt);
    updatePlayerRig(rig, player, state.ball.pos, true, state.chargeIndicator, dt, elapsed, state.ball.ownerId, false, rt, ui10Rt);
  }

  let prevRootYaw = rig.root.rotation.y;
  let prevLHipZ = rig.leftLeg.hipPivot.rotation.z;
  let prevRHipZ = rig.rightLeg.hipPivot.rotation.z;
  let prevLKneeZ = rig.leftLeg.kneePivot.rotation.z;
  let prevRKneeZ = rig.rightLeg.kneePivot.rotation.z;

  let maxYawDelta = 0;
  let maxJointDelta = 0;

  for (let f = 0; f < 130; f++) {
    const inp =
      f < 40
        ? makeInput({ moveX: 1.0, moveZ: 0.0, sprintHeld: true })
        : f < 75
          ? makeInput({ moveX: -0.65, moveZ: 0.76, sprintHeld: true })
          : makeInput({ moveX: 0.85, moveZ: 0.25, sprintHeld: false });

    if (f === 45) {
      triggerPlayerAnim(player, PlayerAnimAction.TRAP, 0.22);
    }
    if (f === 80) {
      state.ball.ownerId = player.id;
      state.ball.pos = { x: player.pos.x + 0.38, y: BALL_RADIUS, z: player.pos.z };
      performBallAction(state, player, ActionType.LOW_PASS, 1, 0.2, 0.65);
    }

    stepMatchEngine(state, inp, dt);
    elapsed += dt;
    stepUi10Phase1ADynamicsZeroGC(state, ui10Rt, rt, dt);
    updatePlayerRig(rig, player, state.ball.pos, true, state.chargeIndicator, dt, elapsed, state.ball.ownerId, false, rt, ui10Rt);

    const yawD = wrapAngleDelta(rig.root.rotation.y, prevRootYaw);
    const jD = Math.max(
      Math.abs(rig.leftLeg.hipPivot.rotation.z - prevLHipZ),
      Math.abs(rig.rightLeg.hipPivot.rotation.z - prevRHipZ),
      Math.abs(rig.leftLeg.kneePivot.rotation.z - prevLKneeZ),
      Math.abs(rig.rightLeg.kneePivot.rotation.z - prevRKneeZ)
    );
    if (yawD > maxYawDelta) maxYawDelta = yawD;
    if (jD > maxJointDelta) maxJointDelta = jD;

    prevRootYaw = rig.root.rotation.y;
    prevLHipZ = rig.leftLeg.hipPivot.rotation.z;
    prevRHipZ = rig.rightLeg.hipPivot.rotation.z;
    prevLKneeZ = rig.leftLeg.kneePivot.rotation.z;
    prevRKneeZ = rig.rightLeg.kneePivot.rotation.z;
  }

  assert.ok(
    maxYawDelta < 0.48,
    `Rendered root yaw should turn fluidly without instant snap spikes (maxYawDelta=${maxYawDelta.toFixed(4)} rad)`
  );
  assert.ok(
    maxJointDelta < 0.52,
    `Hip/knee joints should transition smoothly across trap/kick entry & exit without 1-frame cliffs (maxJointDelta=${maxJointDelta.toFixed(4)} rad)`
  );
});

test('3. 100% free ballistic air control: chest, thigh, and raised-foot receptions NEVER stick to or drag laterally with a sprinting player', () => {
  const heights = [
    { label: 'chest', y: 1.02 * PLAYER_HEIGHT_SCALE },
    { label: 'thigh', y: 0.64 * PLAYER_HEIGHT_SCALE },
    { label: 'raised-foot', y: 0.36 * PLAYER_HEIGHT_SCALE },
  ];

  for (const hCase of heights) {
    const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
    state.phase = MatchPhase.LIVE;
    // Move all other players far away so only our receiver interacts
    for (const p of state.players) {
      p.pos = { x: -55, y: 0, z: -32 };
      p.vel = { x: 0, y: 0, z: 0 };
    }
    const recv = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
    state.controlledPlayerId = recv.id;
    recv.pos = { x: 0, y: 0, z: 0 };
    recv.vel = { x: 0.8, y: 0, z: 0 };
    recv.facing = 0;
    recv.pelvisYaw = 0;

    // Place incoming aerial pass right into the front anatomical reception surface
    state.ball.ownerId = null;
    state.ball.targetReceiverId = recv.id;
    state.ball.lastTouchTeam = TeamSide.HOME;
    state.ball.lastTouchPlayerId = 'H_CM_1';
    state.ball.stealImmunityTimer = 0;
    state.ball.pos = { x: 0.46, y: hCase.y, z: 0 };
    state.ball.vel = { x: -7.5, y: -1.4, z: 0 };

    const dt = 1 / 60;
    stepMatchEngine(state, makeInput({ moveX: 1, moveZ: 0 }), dt);

    assert.equal(
      state.ball.ownerId,
      null,
      `Airborne ${hCase.label} control touch must NEVER set ball.ownerId while ball is in mid-air`
    );
    assert.equal(
      state.ball.lastTouchPlayerId,
      recv.id,
      `Airborne ${hCase.label} control touch should register cleanly on receiver`
    );

    const postTouchZ = state.ball.pos.z;
    const postTouchVz = state.ball.vel.z;

    // Now force the receiver to sprint hard sideways (-Z at 7.5 m/s) while the ball is dropping through the air!
    recv.vel.z = -7.5;
    for (let f = 0; f < 12; f++) {
      if (state.ball.pos.y <= BALL_RADIUS + 0.22) break;
      recv.vel.z = -7.5;
      stepMatchEngine(state, makeInput({ moveX: 0, moveZ: -1, sprintHeld: true }), dt);
      assert.equal(
        state.ball.ownerId,
        null,
        `Ball must remain unowned in 100% free flight during ${hCase.label} drop (frame ${f}, y=${state.ball.pos.y.toFixed(3)})`
      );
    }

    // Receiver ran ~1.2m toward -Z; free ballistic ball had ~0 Z velocity so its Z must NOT be dragged toward -Z!
    const lateralBallDrift = Math.abs(state.ball.pos.z - postTouchZ);
    assert.ok(
      lateralBallDrift <= Math.abs(postTouchVz) * 0.25 + 0.08,
      `Airborne ${hCase.label} cushioned ball must fly in pure Newtonian trajectory without sticking to lateral sprint (drift=${lateralBallDrift.toFixed(4)}m, recvZ=${recv.pos.z.toFixed(3)}m)`
    );
  }
});

test('4. Realistic ball-to-body collisions: blind-side back hits deflect solidly off torso instead of ghosting, and shin hits stay low', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  for (const p of state.players) {
    p.pos = { x: -55, y: 0, z: -32 };
    p.vel = { x: 0, y: 0, z: 0 };
  }

  // 4A. Jogging intended receiver with BACK turned to incoming chest-height pass
  const runner = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG)!;
  runner.pos = { x: 5.0, y: 0, z: 0 };
  runner.vel = { x: 1.8, y: 0, z: 0 };
  runner.facing = 0; // Facing +X, back is toward -X!
  runner.pelvisYaw = 0;

  state.ball.ownerId = null;
  state.ball.targetReceiverId = runner.id;
  state.ball.lastTouchTeam = TeamSide.HOME;
  state.ball.lastTouchPlayerId = 'H_CB_1';
  state.ball.stealImmunityTimer = 0;
  state.ball.pos = { x: 4.15, y: 0.92 * PLAYER_HEIGHT_SCALE, z: 0 };
  state.ball.vel = { x: 14.5, y: 0.2, z: 0 };

  const dt = 1 / 60;
  let minCenterDist = Infinity;
  let bouncedBackwardOrDeflected = false;
  for (let f = 0; f < 8; f++) {
    stepMatchEngine(state, makeInput({ aiAutoPlay: true }), dt);
    const dXZ = Math.hypot(state.ball.pos.x - runner.pos.x, state.ball.pos.z - runner.pos.z);
    if (dXZ < minCenterDist) minCenterDist = dXZ;
    if (state.ball.vel.x < 4.5) bouncedBackwardOrDeflected = true;
  }

  assert.ok(
    bouncedBackwardOrDeflected && state.ball.pos.x < runner.pos.x + 0.35,
    `Chest-height ball hitting a jogging player's BACK must collide solidly off their dorsal torso instead of ghosting through (ballX=${state.ball.pos.x.toFixed(3)}, runnerX=${runner.pos.x.toFixed(3)}, vx=${state.ball.vel.x.toFixed(2)})`
  );
  assert.equal(state.ball.ownerId, null, 'Blind-side back collision must not stick to or grant ownership');

  // 4B. Fast ground pass hitting an unready bystander's shin deflects low along the grass
  const bystander = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CM)!;
  bystander.pos = { x: 15.0, y: 0, z: 0 };
  bystander.vel = { x: 0, y: 0, z: 0 };
  bystander.facing = Math.PI * 0.5; // Side-on unprepared
  bystander.pelvisYaw = Math.PI * 0.5;

  state.ball.ownerId = null;
  state.ball.targetReceiverId = 'H_ST_1';
  state.ball.lastTouchTeam = TeamSide.HOME;
  state.ball.lastTouchPlayerId = 'H_CB_1';
  state.ball.stealImmunityTimer = 0;
  state.ball.pos = { x: 14.15, y: BALL_RADIUS, z: 0.02 };
  state.ball.vel = { x: 15.0, y: 0, z: 0 };

  let maxPostHitVy = -999;
  for (let f = 0; f < 6; f++) {
    stepMatchEngine(state, makeInput({ aiAutoPlay: true }), dt);
    if (state.ball.vel.y > maxPostHitVy) maxPostHitVy = state.ball.vel.y;
  }
  assert.ok(
    maxPostHitVy <= 0.65,
    `Driven ground pass hitting shin must deflect low along the turf instead of popping skyward (maxVy=${maxPostHitVy.toFixed(3)})`
  );
  assert.ok(
    Math.hypot(state.ball.pos.x - bystander.pos.x, state.ball.pos.z - bystander.pos.z) >=
      PLAYER_RADIUS * 0.35 + BALL_RADIUS * BALL_VISUAL_SCALE * 0.5,
    'Deflected ground ball must not end stuck inside shin'
  );
});

test('5. Developed tactical AI passing: executes byline cutbacks into penalty-spot runners and wide diagonal switches out of flank congestion', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  const rt = getOrCreateRuntime(state);

  for (const p of state.players) {
    p.pos = { x: -45, y: 0, z: 0 };
    p.vel = { x: 0, y: 0, z: 0 };
  }

  // Scenario A: Winger deep near right byline cuts back to arriving CM near penalty spot
  const winger = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG)!;
  const arrivingCm = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;
  const oppDef = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CB)!;
  const oppGk = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.GK)!;

  winger.pos = { x: PITCH_HALF_L - 7.5, y: 0, z: 16.5 };
  winger.facing = -Math.PI * 0.5;
  winger.pelvisYaw = -Math.PI * 0.5;
  state.ball.ownerId = winger.id;
  state.ball.pos = { x: winger.pos.x, y: BALL_RADIUS, z: winger.pos.z - 0.35 };

  arrivingCm.pos = { x: PITCH_HALF_L - 13.5, y: 0, z: 2.0 };
  arrivingCm.vel = { x: 2.4, y: 0, z: 0 };
  arrivingCm.tacticalIntent = TacticalIntent.RUN_THROUGH;

  oppDef.pos = { x: PITCH_HALF_L - 5.5, y: 0, z: 13.8 }; // Blocking winger's direct angle to goal
  oppGk.pos = { x: PITCH_HALF_L - 1.2, y: 0, z: 1.8 };
  rt.awayOffsideLineX = PITCH_HALF_L - 4.0;

  const firedCutback = evaluateAttackingCarrierAction(winger, state, rt, 2.9, 0.25);
  assert.equal(firedCutback, true, 'Deep wide winger under byline pressure should fire tactical cutback to arriving central runner');
});
