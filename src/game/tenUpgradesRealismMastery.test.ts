import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateCreativeCarrierAction } from './ai/creativity';
import {
  applyCognitiveCarrierExecutionZeroGC,
  resolveCognitiveCarrierDirectiveZeroGC,
  stepAttackingCognitivePipelineZeroGC,
} from './ai/cognitive/attackingCognitivePipeline';
import type { CognitiveCarrierDirective } from './ai/cognitive/designerTypes';
import { PassDeliveryArchetype, FinishingStrikeKind, OnBallActionKind } from './ai/cognitive/designerTypes';
import { getOrCreateRuntime } from './ai/types';
import {
  resolvePostSubstepBallPlayerOverlapZeroGC,
} from './ballCapsuleCCD';
import { getOrCreateCollisionRuntime } from './collision';
import {
  computeArchetypeBiomechanicalStats,
  stepForceDrivenPlayerLocomotion,
  stepPelvisHeadingTorque,
} from './biomechanics';
import {
  BALL_RADIUS,
  BALL_SPEED_SCALE,
  BALL_VISUAL_SCALE,
  GAMEPLAY_TEMPO_SCALE,
  JOG_CRUISE_SPEED_SCALE,
  OFF_BALL_SPEED_MULTIPLIER,
  PITCH_HALF_L,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
  SPRINT_SPEED_MULTIPLIER,
} from './constants';
import {
  createInitialMatchState,
  stepMatchEngine,
  stepNearbyBallCatchAndJumpLungeZeroGC,
} from './engine';
import {
  isBallAirborneOnBellyOrChestZeroGC,
  performBallAction,
} from './physics';
import {
  getOrCreateRealismRuntime,
  getPlayerSlot,
} from './realismRuntime';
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
import {
  computeBilateralStrikePoseZeroGC,
  createZeroLegJointPose,
  type FullBodyPoseAccumulator,
} from '../upgrades/ui10/01A_Phase1A_BilateralStrike_Kinematics_And_IK';
import { createUi10VisualDynamicsRuntimeSoA } from '../upgrades/ui10/designerCore';
import {
  createPlayerRig,
  evaluateMultiSkeletonLocomotionBankZeroGC,
  evaluateRenderedRigMinCleatYZeroGC,
  MOTION_SKELETON_COUNT,
  MotionSkeletonId,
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

test('Upgrade #1: Cleats, soleplates, studs, and pointed toes never dip below grass across running, sprinting, cutting, and full kick follow-throughs', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  const striker = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  state.controlledPlayerId = striker.id;
  striker.pos = { x: -10, y: 0, z: 0 };
  striker.vel = { x: 0, y: 0, z: 0 };
  state.ball.ownerId = null;
  state.ball.pos = { x: -28, y: BALL_RADIUS, z: 12 };

  const rig = createPlayerRig(striker, false);
  const rt = getOrCreateRealismRuntime(state);
  const ui10Rt = createUi10VisualDynamicsRuntimeSoA();
  const dt = 1 / 60;
  let elapsed = 0;

  // 1A. Accelerate into full sprint (90 frames), then execute sharp 110-deg cut (45 frames)
  for (let f = 0; f < 135; f++) {
    const cutPhase = f >= 90;
    stepMatchEngine(
      state,
      makeInput({
        moveX: cutPhase ? -0.34 : 1.0,
        moveZ: cutPhase ? 0.94 : 0.0,
        sprintHeld: true,
      }),
      dt
    );
    elapsed += dt;
    stepUi10Phase1ADynamicsZeroGC(state, ui10Rt, rt, dt);
    updatePlayerRig(rig, striker, state.ball.pos, true, state.chargeIndicator, dt, elapsed, state.ball.ownerId, false, rt, ui10Rt);
    const minCleatY = evaluateRenderedRigMinCleatYZeroGC(rig);
    assert.ok(
      minCleatY >= 0.023,
      `Frame ${f} (${cutPhase ? 'sharp cut' : 'sprint'}): rendered cleat/stud/toe must stay above grass (minCleatY=${minCleatY.toFixed(4)})`
    );
  }

  // 1B. Execute full-power shot and step through entire 0.66s 3-phase kick swing & follow-through
  striker.vel = { x: 2.5, y: 0, z: 0 };
  striker.facing = 0;
  striker.pelvisYaw = 0;
  state.ball.ownerId = striker.id;
  state.ball.pos = { x: striker.pos.x + 0.42, y: BALL_RADIUS, z: striker.pos.z };
  performBallAction(state, striker, ActionType.SHOOT, 1, 0, 0.92);

  for (let f = 0; f < 45; f++) {
    stepMatchEngine(state, makeInput(), dt);
    elapsed += dt;
    stepUi10Phase1ADynamicsZeroGC(state, ui10Rt, rt, dt);
    updatePlayerRig(rig, striker, state.ball.pos, true, state.chargeIndicator, dt, elapsed, state.ball.ownerId, false, rt, ui10Rt);
    const minCleatY = evaluateRenderedRigMinCleatYZeroGC(rig);
    assert.ok(
      minCleatY >= 0.023,
      `Kick frame ${f}: plant & striking cleats/pointed toes must never bury under turf (minCleatY=${minCleatY.toFixed(4)})`
    );
  }
});

test('Upgrade #2: 3-phase kick kinematics (loaded backswing -> crisp contact -> full follow-through) & full visible kick animation duration in cognitive pipeline', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const kicker = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;
  const ui10Rt = createUi10VisualDynamicsRuntimeSoA();

  const makeAcc = (): FullBodyPoseAccumulator => ({
    targetPelvisY: 1.044,
    pelvisRx: 0,
    pelvisRy: 0,
    pelvisRz: 0,
    waistRx: 0,
    waistRy: 0,
    waistRz: 0,
    chestRx: 0,
    chestRy: 0,
    chestRz: 0,
    neckRy: 0,
    neckRz: 0,
    headRy: 0,
    headRz: 0,
    lClavX: 0,
    lClavY: 0,
    rClavX: 0,
    rClavY: 0,
    lShX: 0,
    lShY: 0,
    lShZ: 0,
    rShX: 0,
    rShY: 0,
    rShZ: 0,
    lElbY: 0,
    lElbZ: 0,
    rElbY: 0,
    rElbZ: 0,
    lWristX: 0,
    lWristZ: 0,
    rWristX: 0,
    rWristZ: 0,
    lFingerCurl: 0.36,
    rFingerCurl: 0.36,
    leftLeg: createZeroLegJointPose(),
    rightLeg: createZeroLegJointPose(),
    smoothRate: 24,
    plantFootPinnedSide: 0,
    plantAnkleRollRad: 0,
  });

  for (const act of [PlayerAnimAction.PASS_LOW, PlayerAnimAction.PASS_LOB, PlayerAnimAction.SHOOT]) {
    kicker.animAction = act;
    kicker.animDuration = 0.62;

    // Phase 1 (p = 0.04): genuine loaded backswing behind hip (hipZ < -0.25, kneeZ < -0.75)
    kicker.animTimer = kicker.animDuration * (1 - 0.04);
    const poseBack = makeAcc();
    assert.equal(computeBilateralStrikePoseZeroGC(kicker, ui10Rt, 0.04, 0.5, 0, poseBack), true);
    assert.ok(
      poseBack.rightLeg.hipZ < -0.25 && poseBack.rightLeg.kneeZ < -0.75,
      `${act} must exhibit loaded backswing at p=0.04 (hipZ=${poseBack.rightLeg.hipZ.toFixed(2)}, kneeZ=${poseBack.rightLeg.kneeZ.toFixed(2)})`
    );

    // Phase 2/3 (p = 0.38): forward extension & reality-matched follow-through
    kicker.animTimer = kicker.animDuration * (1 - 0.38);
    const poseFollow = makeAcc();
    assert.equal(computeBilateralStrikePoseZeroGC(kicker, ui10Rt, 0.38, 0.5, 0, poseFollow), true);
    assert.ok(
      poseFollow.rightLeg.hipZ > 0.55 && poseFollow.rightLeg.kneeZ > -0.55,
      `${act} must whip forward through contact into follow-through by p=0.38 (hipZ=${poseFollow.rightLeg.hipZ.toFixed(2)}, kneeZ=${poseFollow.rightLeg.kneeZ.toFixed(2)})`
    );
  }

  // Cognitive pipeline execution MUST preserve full visible kick animation duration (>= 0.54s, never truncated to ~0.13s)
  kicker.pos = { x: 0, y: 0, z: 0 };
  kicker.vel = { x: 1.5, y: 0, z: 0 };
  kicker.facing = 0;
  kicker.pelvisYaw = 0;
  kicker.kickTimer = 0;
  state.ball.ownerId = kicker.id;
  state.ball.pos = { x: 0.42, y: BALL_RADIUS, z: 0 };
  const brainRt = getOrCreateRuntime(state);
  const directive: CognitiveCarrierDirective = {
    handled: true,
    actionKind: OnBallActionKind.VERTICAL_PASS,
    deliveryArchetype: PassDeliveryArchetype.ZIPPED_GROUND,
    finishingStrikeKind: FinishingStrikeKind.NONE,
    targetReceiverId: state.players[9].id,
    aimWorldX: 16,
    aimWorldY: BALL_RADIUS,
    aimWorldZ: 2,
    power01: 0.58,
    launchVelOverride: { x: 16.5, y: 0.4, z: 1.8 },
    spinOmegaOverride: { x: 0, y: 4, z: -8 },
    dribbleDirX: 1,
    dribbleDirZ: 0,
    wantSprint: false,
    wantKnockOn: false,
    disguisedPelvisYaw: undefined,
  };
  const executed = applyCognitiveCarrierExecutionZeroGC(state, brainRt, kicker, directive);
  assert.equal(executed, true);
  assert.ok(
    kicker.animAction === PlayerAnimAction.PASS_LOW && kicker.animDuration >= 0.54,
    `Cognitive kick must display full >=0.54s swing animation (got action=${kicker.animAction}, dur=${kicker.animDuration.toFixed(3)}s)`
  );
});

test('Upgrade #3: 10-Skeleton Procedural Motion Bank (5x movement archetypes) smoothly activates distinct biomechanical postures with C2 normalized weights', () => {
  assert.equal(MOTION_SKELETON_COUNT, 10, 'Motion bank must provide 10 distinct procedural movement skeletons');
  const weights = new Float32Array(MOTION_SKELETON_COUNT);
  weights[MotionSkeletonId.SPLIT_STEP_IDLE] = 1.0;

  const evalSettled = (
    speed: number,
    sprint01: number,
    launch01: number,
    fwdAccel: number,
    brake01: number,
    side01: number,
    back01: number,
    dribble: boolean,
    bound01: number
  ) => {
    weights.fill(0);
    let out = evaluateMultiSkeletonLocomotionBankZeroGC(
      speed, sprint01, launch01, fwdAccel, brake01, side01, back01, dribble, bound01, weights, 0.05
    );
    for (let k = 0; k < 16; k++) {
      out = evaluateMultiSkeletonLocomotionBankZeroGC(
        speed, sprint01, launch01, fwdAccel, brake01, side01, back01, dribble, bound01, weights, 0.05
      );
    }
    let sum = 0;
    for (let i = 0; i < MOTION_SKELETON_COUNT; i++) sum += weights[i];
    assert.ok(Math.abs(sum - 1.0) < 1e-3, `Skeleton weights must sum to 1.0 (got ${sum})`);
    return out.dominantSkeleton;
  };

  assert.equal(evalSettled(0.0, 0, 0, 0, 0, 0, 0, false, 0), MotionSkeletonId.SPLIT_STEP_IDLE);
  assert.equal(evalSettled(1.25, 0, 0, 0, 0, 0, 0, false, 0), MotionSkeletonId.TACTICAL_SCAN_WALK);
  assert.equal(evalSettled(3.3, 0, 0, 0, 0, 0, 0, false, 0), MotionSkeletonId.COMPOSED_TEMPO_JOG);
  assert.equal(evalSettled(3.6, 0.6, 0.92, 0.85, 0, 0, 0, false, 0), MotionSkeletonId.EXPLOSIVE_PISTON_ACCEL);
  assert.equal(evalSettled(8.2, 1.0, 0, 0.05, 0, 0, 0, false, 0), MotionSkeletonId.MAXIMAL_UPRIGHT_SPRINT);
  assert.equal(evalSettled(7.4, 1.0, 0, 0.05, 0, 0, 0, true, 0), MotionSkeletonId.AGILE_SPRINT_DRIBBLE);
  assert.equal(evalSettled(2.4, 0, 0, 0, 0, 0.92, 0, false, 0), MotionSkeletonId.LOW_COM_LATERAL_JOCKEY);
  assert.equal(evalSettled(2.4, 0, 0, 0, 0, 0, 0.92, false, 0), MotionSkeletonId.DROP_HIP_BACKPEDAL);
  assert.equal(evalSettled(4.2, 0, 0, -0.88, 0.95, 0, 0, false, 0), MotionSkeletonId.CHOPPING_DECEL_BRAKE);
  assert.equal(evalSettled(5.0, 0.5, 0, 0.2, 0, 0, 0, false, 0.95), MotionSkeletonId.INTERCEPT_BOUND_LUNGE);
});

test('Upgrades #4 & #5: Ball never sticks on torso/belly and players NEVER kick an airborne ball on their belly/chest', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const player = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  player.pos = { x: 5.0, y: 0, z: 0 };
  player.vel = { x: 1.8, y: 0, z: 0 };
  player.facing = 0;
  player.pelvisYaw = 0;

  // 4A. Ball pressed inside player's belly/abdomen (y = 0.72 * H) must immediately separate radially outward and drop downward
  state.ball.ownerId = null;
  state.ball.targetReceiverId = player.id;
  state.ball.pos = { x: 5.12, y: 0.72 * PLAYER_HEIGHT_SCALE, z: 0.02 };
  state.ball.vel = { x: -0.2, y: 0.4, z: 0 };
  resolvePostSubstepBallPlayerOverlapZeroGC(state, getOrCreateCollisionRuntime(state));
  const sepDistXZ = Math.hypot(state.ball.pos.x - player.pos.x, state.ball.pos.z - player.pos.z);
  const minExpectedSep = 0.24 * PLAYER_WIDTH_SCALE + BALL_RADIUS * BALL_VISUAL_SCALE - 0.01;
  assert.ok(
    sepDistXZ >= minExpectedSep && state.ball.vel.y <= -1.2,
    `Belly-overlapping ball must separate outside torso (${sepDistXZ.toFixed(3)} >= ${minExpectedSep.toFixed(3)}) and drop downward (vy=${state.ball.vel.y.toFixed(2)})`
  );

  // 5A. Attempting to kick while ball is airborne in belly/chest zone (y = 0.78 * H) MUST NOT kick; it must cushion down (TRAP) & queue pendingKick
  state.ball.ownerId = player.id;
  state.ball.pos = { x: player.pos.x + 0.28, y: 0.78 * PLAYER_HEIGHT_SCALE, z: 0 };
  state.ball.vel = { x: 1.5, y: 0.2, z: 0 };
  assert.equal(isBallAirborneOnBellyOrChestZeroGC(state, player), true);

  performBallAction(state, player, ActionType.SHOOT, 1, 0, 0.85);
  const rt = getOrCreateRealismRuntime(state);
  const slot = getPlayerSlot(player);
  assert.equal(
    player.animAction,
    PlayerAnimAction.TRAP,
    `Airborne belly/chest ball must trigger TRAP cushion instead of SHOOT (got ${player.animAction})`
  );
  assert.ok(
    state.ball.vel.x < 10.0 && state.ball.vel.y <= -1.5,
    `Airborne belly ball must NOT launch as a shot (vx=${state.ball.vel.x.toFixed(2)}, vy=${state.ball.vel.y.toFixed(2)})`
  );
  assert.equal(rt.pendingKickActive[slot], 1, 'Intended shot must queue cleanly until ball drops onto grass');
});

test('Upgrade #6: Full AI passing variety restored across creative evaluator & 4-layer cognitive pipeline (switches, chips/lobs, through balls, ground passes)', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const brainRt = getOrCreateRuntime(state);

  // Park non-participating opponents away from test lanes first
  for (const p of state.players) {
    if (p.role !== PlayerRole.GK) {
      p.pos = { x: p.team === TeamSide.HOME ? -45 : 48, y: 0, z: p.team === TeamSide.HOME ? -32 : 32 };
      p.vel = { x: 0, y: 0, z: 0 };
    }
  }

  const cm = state.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 8)!;
  const rw = state.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 7)!;
  const st = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const opp1 = state.players.find((p) => p.team === TeamSide.AWAY && p.shirtNumber === 6)!;
  const opp2 = state.players.find((p) => p.team === TeamSide.AWAY && p.shirtNumber === 8)!;
  const opp3 = state.players.find((p) => p.team === TeamSide.AWAY && p.shirtNumber === 10)!;

  // Scenario A: Overloaded strong side (3 defenders near Z = -14) with wide-open opposite winger at Z = +22 -> cross-field LOB_PASS switch!
  cm.pos = { x: 2.0, y: 0, z: -12.0 };
  cm.vel = { x: 1.5, y: 0, z: 0 };
  cm.facing = 0.4;
  cm.pelvisYaw = 0.4;
  rw.pos = { x: 11.0, y: 0, z: 22.0 };
  rw.vel = { x: 2.8, y: 0, z: 0 };
  opp1.pos = { x: 4.5, y: 0, z: -10.5 };
  opp2.pos = { x: 5.5, y: 0, z: -4.0 };
  opp3.pos = { x: 1.0, y: 0, z: -16.0 };
  state.ball.ownerId = cm.id;
  state.ball.pos = { x: cm.pos.x + 0.35, y: BALL_RADIUS, z: cm.pos.z };

  const switchDec = evaluateCreativeCarrierAction(cm, state, brainRt, 2.9, opp1, 1 / 60);
  assert.equal(
    switchDec.shouldExecutePass === true && switchDec.action === ActionType.LOB_PASS,
    true,
    `Wide cross-field switch under strong-side overload must select LOB_PASS (got pass=${switchDec.shouldExecutePass}, action=${switchDec.action})`
  );

  // Also verify 4-layer Cognitive Pipeline produces BACKSPIN_LOFT (LOB_PASS) on wide switch!
  stepAttackingCognitivePipelineZeroGC(state, brainRt, 1 / 60);
  const cogOut: CognitiveCarrierDirective = {
    handled: false,
    actionKind: OnBallActionKind.VERTICAL_PASS,
    deliveryArchetype: PassDeliveryArchetype.ZIPPED_GROUND,
    finishingStrikeKind: FinishingStrikeKind.NONE,
    targetReceiverId: null,
    aimWorldX: 0,
    aimWorldY: BALL_RADIUS,
    aimWorldZ: 0,
    power01: 0.5,
    launchVelOverride: null,
    spinOmegaOverride: null,
    dribbleDirX: 1,
    dribbleDirZ: 0,
    wantSprint: false,
    wantKnockOn: false,
    disguisedPelvisYaw: undefined,
  };
  resolveCognitiveCarrierDirectiveZeroGC(state, brainRt, cm, cogOut);
  assert.equal(
    cogOut.deliveryArchetype,
    PassDeliveryArchetype.BACKSPIN_LOFT,
    `Cognitive pipeline must synthesize aerial BACKSPIN_LOFT on wide cross-field switch (got ${cogOut.deliveryArchetype})`
  );

  // Scenario B: Sprinting striker making a channel run through an open lane -> incisive THROUGH_BALL!
  rw.pos = { x: -35, y: 0, z: 30 };
  opp1.pos = { x: 10.2, y: 0, z: -2.2 };
  opp2.pos = { x: 18, y: 0, z: -14 };
  opp3.pos = { x: 18, y: 0, z: 14 };
  cm.pos = { x: 4.0, y: 0, z: 0 };
  cm.facing = 0;
  cm.pelvisYaw = 0;
  st.pos = { x: 17.5, y: 0, z: 2.0 };
  st.vel = { x: 6.8, y: 0, z: 0 };
  st.isSprinting = true;
  st.tacticalIntent = TacticalIntent.RUN_THROUGH;
  st.callForBallTimer = 0.8;
  state.ball.ownerId = cm.id;
  state.ball.pos = { x: cm.pos.x + 0.35, y: BALL_RADIUS, z: 0 };

  const throughDec = evaluateCreativeCarrierAction(cm, state, brainRt, 6.58, opp1, 1 / 60);
  assert.equal(
    throughDec.shouldExecutePass === true && throughDec.action === ActionType.THROUGH_BALL,
    true,
    `Open channel runner must receive THROUGH_BALL (got pass=${throughDec.shouldExecutePass}, action=${throughDec.action})`
  );
});

test('Upgrade #7: +15% faster game tempo (0.7868875), +15% faster acceleration, and +50% sharper turning to catch ball (strictly OFF when kicking)', () => {
  assert.equal(GAMEPLAY_TEMPO_SCALE, 0.7868875, '+15% faster game tempo (0.68425 * 1.15)');
  assert.equal(SPRINT_SPEED_MULTIPLIER, 3.726);
  assert.equal(JOG_CRUISE_SPEED_SCALE, 0.505);
  assert.equal(OFF_BALL_SPEED_MULTIPLIER, 1.12);
  assert.equal(BALL_SPEED_SCALE, 0.92);
  assert.equal(PLAYER_HEIGHT_SCALE, 1.7625);
  assert.equal(PLAYER_WIDTH_SCALE, 1.518);
  assert.ok(Math.abs(BALL_VISUAL_SCALE - 1.58967 * 1.07 * 1.15 * 0.80 * 1.07) < 1e-6);

  // Verify +15% peakDriveForceN acceleration boost
  const stats = computeArchetypeBiomechanicalStats(78, 1.82, 4.3, 0.82, 85, 80, 86);
  assert.ok(stats.peakDriveForceN >= 950, `peakDriveForceN must reflect +15% acceleration boost (got ${stats.peakDriveForceN} N)`);

  // Verify +50% sharper/faster turning when isCatchingBallTurn22 === 1 vs normal off-ball vs kicking (kickTimer > 0)
  const stateNormal = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const stateCatch = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const stateKick = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const pNorm = stateNormal.players[8];
  const pCatch = stateCatch.players[8];
  const pKick = stateKick.players[8];

  for (const p of [pNorm, pCatch, pKick]) {
    p.pos = { x: 0, y: 0, z: 0 };
    p.vel = { x: 4.5, y: 0, z: 0 };
    p.pelvisYaw = 0;
    p.facing = 0;
    p.pelvisYawVel = 0;
    p.settledAtTarget = false;
  }

  const rtNorm = getOrCreateRealismRuntime(stateNormal);
  const rtCatch = getOrCreateRealismRuntime(stateCatch);
  const rtKick = getOrCreateRealismRuntime(stateKick);
  const slot = getPlayerSlot(pCatch);
  rtNorm.isCatchingBallTurn22[slot] = 0;
  rtCatch.isCatchingBallTurn22[slot] = 1;
  rtKick.isCatchingBallTurn22[slot] = 1;
  pKick.kickTimer = 0.22; // Actively kicking -> +50% turn boost MUST NOT apply!

  const targetYaw = Math.PI * 0.75; // 135-deg sharp turn to catch ball
  for (let i = 0; i < 6; i++) {
    stepPelvisHeadingTorque(pNorm, targetYaw, 4.5, 1 / 60, false, rtNorm);
    stepPelvisHeadingTorque(pCatch, targetYaw, 4.5, 1 / 60, false, rtCatch);
    stepPelvisHeadingTorque(pKick, targetYaw, 4.5, 1 / 60, false, rtKick);
  }

  assert.ok(
    pCatch.pelvisYaw >= pNorm.pelvisYaw * 1.42,
    `Ball-catching turn must rotate ~50% faster than normal turn (catch=${pCatch.pelvisYaw.toFixed(3)} rad vs norm=${pNorm.pelvisYaw.toFixed(3)} rad)`
  );
  assert.ok(
    pKick.pelvisYaw < pNorm.pelvisYaw,
    `Kicking player must NEVER receive the +50% ball-catching turn boost (kick=${pKick.pelvisYaw.toFixed(3)} rad vs norm=${pNorm.pelvisYaw.toFixed(3)} rad)`
  );

  // Also verify velocity vector redirection during a sharp cut to catch the ball is markedly sharper
  pNorm.vel = { x: 5.5, y: 0, z: 0 };
  pCatch.vel = { x: 5.5, y: 0, z: 0 };
  for (let i = 0; i < 8; i++) {
    stepForceDrivenPlayerLocomotion(pNorm, 0, 1, 8.5, Math.PI * 0.5, 1 / 60);
    stepForceDrivenPlayerLocomotion(pCatch, 0, 1, 8.5, Math.PI * 0.5, 1 / 60);
  }
  assert.ok(
    pCatch.vel.z > pNorm.vel.z * 1.25,
    `Lateral velocity redirection to catch ball must be sharper (catch vz=${pCatch.vel.z.toFixed(2)} vs norm vz=${pNorm.vel.z.toFixed(2)})`
  );
});

test('Upgrade #8: Nearby passing ball triggers extended-leg stretch (0.50..1.08m) and large-step horizontal jumping bound lunge (1.08..1.88m)', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  for (const pl of state.players) {
    pl.pos = { x: pl.team === TeamSide.HOME ? -52 : 52, y: 0, z: 36 };
    pl.vel = { x: 0, y: 0, z: 0 };
  }

  // Case A: Ball passing 0.82m laterally past midfielder -> grounded extended-leg reach step (LIGHT_TACKLE reach, jumpVelY === 0)
  const midReach = state.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 8)!;
  midReach.pos = { x: 0, y: 0, z: 0 };
  midReach.vel = { x: 0, y: 0, z: 0 };
  state.ball.ownerId = null;
  state.ball.lastTouchPlayerId = 'AWAY_6';
  state.ball.pos = { x: -1.2, y: BALL_RADIUS, z: 0.82 };
  state.ball.vel = { x: 11.5, y: 0, z: 0 };
  stepNearbyBallCatchAndJumpLungeZeroGC(state, 1 / 60);
  assert.equal(midReach.animAction, PlayerAnimAction.LIGHT_TACKLE, '0.82m passing ball must trigger extended-leg reach pose');
  assert.equal(midReach.jumpVelY, 0, '0.82m reach stays grounded');
  assert.ok(midReach.vel.z > 1.5, `Player must step laterally toward passing ball (vz=${midReach.vel.z.toFixed(2)})`);

  // Case B: Ball passing 1.48m laterally past winger -> large-step horizontal jumping bound lunge (jumpVelY >= 1.50 m/s + strong lateral bound)
  const wingerJump = state.players.find((p) => p.team === TeamSide.AWAY && p.shirtNumber === 7)!;
  wingerJump.pos = { x: 10, y: 0, z: 0 };
  wingerJump.vel = { x: 0, y: 0, z: 0 };
  state.ball.pos = { x: 8.6, y: BALL_RADIUS, z: -1.48 };
  state.ball.vel = { x: 12.0, y: 0, z: 0 };
  state.ball.lastTouchPlayerId = 'HOME_6';
  stepNearbyBallCatchAndJumpLungeZeroGC(state, 1 / 60);
  assert.equal(wingerJump.animAction, PlayerAnimAction.LIGHT_TACKLE, '1.48m passing ball must trigger outstretched bound lunge');
  assert.ok(
    wingerJump.jumpVelY >= 1.50 && wingerJump.vel.z < -2.8,
    `1.48m passing ball must trigger large-step jumping bound lunge (jumpVelY=${wingerJump.jumpVelY.toFixed(2)}, vz=${wingerJump.vel.z.toFixed(2)})`
  );
});

test('Upgrade #9: Super-accurate & fast zero-stall sprint control when sprinting onto the ball', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  for (const pl of state.players) {
    if (pl.role !== PlayerRole.GK) {
      pl.pos = { x: pl.team === TeamSide.HOME ? -55 : 55, y: 0, z: -35 };
      pl.vel = { x: 0, y: 0, z: 0 };
    }
  }

  const winger = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG)!;
  state.controlledPlayerId = winger.id;
  winger.pos = { x: 0, y: 0, z: 0 };
  winger.vel = { x: 7.4, y: 0, z: 0 };
  winger.facing = 0;
  winger.pelvisYaw = 0;
  winger.isSprinting = true;

  // Loose ball rolling ahead on the sprint line
  state.ball.ownerId = null;
  state.ball.lastTouchTeam = TeamSide.HOME;
  state.ball.lastTouchPlayerId = 'HOME_8';
  state.ball.pos = { x: 0.52, y: BALL_RADIUS, z: 0.06 };
  state.ball.vel = { x: 2.5, y: 0, z: -0.8 };

  stepMatchEngine(state, makeInput({ moveX: 1, moveZ: 0, sprintHeld: true }), 1 / 60);

  assert.equal(state.ball.ownerId, winger.id, 'Sprinting winger must claim loose ball cleanly in stride');
  assert.equal(winger.trapTimer, 0, 'Sprint pickup must have ZERO trapTimer stall');
  assert.equal(winger.plantTimer, 0, 'Sprint pickup must have ZERO plantTimer stall');
  const postSpd = Math.hypot(winger.vel.x, winger.vel.z);
  assert.ok(
    postSpd >= 7.15,
    `Sprinting player must retain >=97% sprint speed on pickup (pre=7.40, post=${postSpd.toFixed(2)} m/s)`
  );
  assert.ok(
    Math.abs(state.ball.vel.z) < 0.35 && state.ball.vel.x > postSpd,
    `Ball must roll tightly along exact sprint line with near-zero lateral scatter (bvx=${state.ball.vel.x.toFixed(2)}, bvz=${state.ball.vel.z.toFixed(3)})`
  );
});
