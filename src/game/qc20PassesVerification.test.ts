import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  BALL_RADIUS,
  BALL_VISUAL_SCALE,
  GOAL_HEIGHT,
  GOAL_WIDTH,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
  SPRINT_SPEED_MULTIPLIER,
} from './constants';
import { createInitialMatchState, stepMatchEngine } from './engine';
import { getOrCreateCollisionRuntime, CapsulePartType } from './collision';
import {
  getOrCreateRealismRuntime,
  getPlayerSlot,
} from './realismRuntime';
import {
  ChargeIndicatorState,
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  PlayerAnimAction,
  PlayerRole,
  PlayerState,
  TeamSide,
  TurfSurfacePreset,
} from './types';
import {
  createThreeLobeContactShadowRig,
  evaluateRenderedRigMinCleatYZeroGC,
  PlayerRig,
  updatePlayerRig,
} from '../three/PlayerMesh';
import { getOrCreateUi10RuntimeSoA } from '../upgrades/ui10/designerCore';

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
    throughHeld: false,
    throughJustReleased: false,
    throughCharge: 0,
    shootHeld: false,
    shootJustPressed: false,
    shootJustReleased: false,
    shootCharge: 0,
    switchJustPressed: false,
    aiAutoPlay: true,
    ...overrides,
  };
}

function makeHeadlessPlayerRig(player: PlayerState): { rig: PlayerRig; buildWidthScale: number } {
  const root = new THREE.Group();
  const hScale = Math.min(1.07, Math.max(0.93, (player.heightM || 1.82) / 1.82));
  root.scale.set(hScale * PLAYER_WIDTH_SCALE, hScale * PLAYER_HEIGHT_SCALE, hScale * PLAYER_WIDTH_SCALE);
  root.userData.cachedHeightScale = hScale;
  root.userData.hasGpuShadow = false;

  const strNorm = Math.min(1, Math.max(0, ((player.strength || 0.75) - 0.55) / 0.44));
  const buildWidthScale = Math.min(
    1.11,
    Math.max(0.9, 0.93 + (player.massKg - 75) * 0.006 + (strNorm - 0.5) * 0.06)
  );

  const pelvisGroup = new THREE.Group();
  pelvisGroup.position.set(0, 0.985, 0);
  root.add(pelvisGroup);
  const pelvisVisualPivot = new THREE.Group();
  pelvisGroup.add(pelvisVisualPivot);

  const lowerSpinePivot = new THREE.Group();
  lowerSpinePivot.position.set(0, 0.02, 0);
  pelvisGroup.add(lowerSpinePivot);
  const waistPivot = new THREE.Group();
  waistPivot.position.set(0, 0.02, 0);
  lowerSpinePivot.add(waistPivot);
  const midSpinePivot = new THREE.Group();
  midSpinePivot.position.set(0, 0.085, 0);
  waistPivot.add(midSpinePivot);
  const chestPivot = new THREE.Group();
  chestPivot.position.set(0, 0.085, 0);
  midSpinePivot.add(chestPivot);
  const upperTorsoPivot = new THREE.Group();
  upperTorsoPivot.position.set(0, 0.346, 0);
  chestPivot.add(upperTorsoPivot);
  const neckPivot = new THREE.Group();
  neckPivot.position.set(0, 0.39, 0);
  chestPivot.add(neckPivot);
  const upperNeckPivot = new THREE.Group();
  upperNeckPivot.position.set(0, 0.042, 0);
  neckPivot.add(upperNeckPivot);
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.04, 0);
  upperNeckPivot.add(headPivot);

  const buildArm = () => ({
    scapulaPivot: new THREE.Group(),
    claviclePivot: new THREE.Group(),
    shoulderPivot: new THREE.Group(),
    upperArmRollPivot: new THREE.Group(),
    elbowPivot: new THREE.Group(),
    forearmRollPivot: new THREE.Group(),
    wristPivot: new THREE.Group(),
    handPivot: new THREE.Group(),
    fingersPivot: new THREE.Group(),
    thumbPivot: new THREE.Group(),
  });

  const buildLeg = (zOffset: number) => {
    const hipPivot = new THREE.Group();
    hipPivot.position.set(0, -0.08, zOffset * buildWidthScale);
    const shortsVisualPivot = new THREE.Group();
    hipPivot.add(shortsVisualPivot);
    const kneePivot = new THREE.Group();
    kneePivot.position.set(0, -0.46, 0);
    hipPivot.add(kneePivot);
    const calfVisualPivot = new THREE.Group();
    kneePivot.add(calfVisualPivot);
    const anklePivot = new THREE.Group();
    anklePivot.position.set(0, -0.44, 0);
    kneePivot.add(anklePivot);
    const heelVisualPivot = new THREE.Group();
    anklePivot.add(heelVisualPivot);
    const toePivot = new THREE.Group();
    toePivot.position.set(0.078, -0.052, 0);
    anklePivot.add(toePivot);
    pelvisGroup.add(hipPivot);
    return {
      hipPivot,
      shortsVisualPivot,
      kneePivot,
      calfVisualPivot,
      anklePivot,
      heelVisualPivot,
      toePivot,
    };
  };

  const contactShadows = createThreeLobeContactShadowRig(root);
  const overheadArrow = new THREE.Group();
  const overheadPowerGroup = new THREE.Group();
  const overheadPowerFill = new THREE.Mesh();
  const overheadPowerMat = new THREE.MeshBasicMaterial();

  const rig: PlayerRig = {
    root,
    pelvisGroup,
    pelvisVisualPivot,
    lowerSpinePivot,
    waistPivot,
    midSpinePivot,
    chestPivot,
    upperTorsoPivot,
    neckPivot,
    upperNeckPivot,
    headPivot,
    leftArm: buildArm(),
    rightArm: buildArm(),
    leftLeg: buildLeg(-0.135),
    rightLeg: buildLeg(0.135),
    shadowPlane: contactShadows.coreShadow,
    contactShadows,
    overheadArrow,
    overheadPowerGroup,
    overheadPowerFill,
    overheadPowerMat,
    wearUniforms: {
      uTime: { value: 0 },
      uSpeed: { value: 0 },
      uSweat: { value: 0 },
      uMud: { value: 0 },
      uMudSplashSeed: { value: 0 },
      uMuscleTension: { value: 0 },
      uRainWetness: { value: 0 },
    },
  };
  return { rig, buildWidthScale };
}

test('20-Pass QC Verification: 0 whip-spins, 0 feet-in-grass, smooth turns, attached cut dribbling, clean body bounces & locked scales', () => {
  // Confirm updated user scale/speed constants
  assert.equal(PLAYER_HEIGHT_SCALE, 1.7625);
  assert.equal(PLAYER_WIDTH_SCALE, 1.518);
  assert.ok(Math.abs(BALL_VISUAL_SCALE - 1.58967 * 1.07 * 1.15 * 0.80 * 1.07) < 1e-6);
  assert.equal(SPRINT_SPEED_MULTIPLIER, 3.726);
  assert.equal(GOAL_WIDTH, 13.725);
  assert.equal(GOAL_HEIGHT, 4.575);

  const surfaces = [
    TurfSurfacePreset.DRY_GRASS,
    TurfSurfacePreset.WET_GRASS,
    TurfSurfacePreset.ARTIFICIAL,
  ];
  const chargeZero: ChargeIndicatorState = {
    activeAction: null,
    power: 0,
    lockedPower: 0,
    flashTimer: 0,
  };

  let totalWhipSpins = 0;
  let worstMinCleatY = Infinity;
  let worstArmInwardRad = 0;
  let totalMatchesWithTouches = 0;
  let outfieldAliveSamples = 0;
  let outfieldMovingSamples = 0;
  let weirdBackwardLeanFrames = 0;
  let sidewaysFootCrossFrames = 0;

  // Run 20 full 11v11 randomized simulation passes + live rig FK/IK checks
  for (let pass = 0; pass < 20; pass++) {
    const seed = 701 + pass * 97;
    const surface = surfaces[pass % surfaces.length];
    const diff = pass % 2 === 0 ? DifficultyLevel.WORLD_CLASS : DifficultyLevel.SEMI_PRO;
    const state = createInitialMatchState(diff, surface, seed);
    state.phase = MatchPhase.LIVE;
    state.aiAutoPlayActive = true;

    const realRt = getOrCreateRealismRuntime(state);
    const ui10Rt = getOrCreateUi10RuntimeSoA(state, false);
    const rigs = state.players.map((pl) => makeHeadlessPlayerRig(pl));

    let prevTouchId: string | null = null;
    let touchesInPass = 0;
    let rapidSignChatters = 0;
    let jitterReversals = 0;
    let totalTurnReversals = 0;
    const prevVelSign = new Int8Array(state.players.length);
    const prevVelSignStep = new Int32Array(state.players.length).fill(-999);

    // 4 seconds per pass across 20 seeds = 4,800 full 60Hz match steps & 105,600 player-rig frames
    const steps = 240;
    for (let step = 0; step < steps; step++) {
      const inp =
        step % 90 < 40
          ? makeInput({
              moveX: Math.cos((pass + step) * 0.11),
              moveZ: Math.sin((pass + step) * 0.11),
              sprintHeld: pass % 3 !== 0,
              aiAutoPlay: false,
            })
          : makeInput();
      stepMatchEngine(state, inp, 1 / 60);

      assert.ok(
        Number.isFinite(state.ball.pos.x) &&
          Number.isFinite(state.ball.pos.y) &&
          Number.isFinite(state.ball.pos.z) &&
          Number.isFinite(state.ball.vel.x) &&
          Number.isFinite(state.ball.vel.y) &&
          Number.isFinite(state.ball.vel.z),
        `Pass ${pass} step ${step}: ball state must remain finite`
      );
      if (state.ball.lastTouchPlayerId && state.ball.lastTouchPlayerId !== prevTouchId) {
        touchesInPass++;
        prevTouchId = state.ball.lastTouchPlayerId;
      }

      const elapsed = step / 60;
      for (let i = 0; i < state.players.length; i++) {
        const p = state.players[i];
        const slot = getPlayerSlot(p);
        assert.ok(
          Number.isFinite(p.pos.x) &&
            Number.isFinite(p.pos.z) &&
            Number.isFinite(p.pelvisYaw) &&
            Number.isFinite(p.pelvisYawVel),
          `Pass ${pass} player ${p.id} step ${step} finite`
        );

        const spd = Math.hypot(p.vel.x, p.vel.z);
        if (step >= 30 && p.role !== PlayerRole.GK && p.id !== state.controlledPlayerId) {
          outfieldAliveSamples++;
          if (spd >= 0.45) outfieldMovingSamples++;
        }

        // 1) Anti-spin check
        if (Math.abs(p.pelvisYawVel) > 9.65 && realRt.pendingKickActive[slot] === 0) {
          totalWhipSpins++;
        }
        const s = Math.abs(p.pelvisYawVel) > 1.2 ? Math.sign(p.pelvisYawVel) : 0;
        if (s !== 0 && prevVelSign[i] !== 0 && s !== prevVelSign[i]) {
          totalTurnReversals++;
          const gapSteps = step - prevVelSignStep[i];
          if (gapSteps <= 12) {
            rapidSignChatters++;
          }
          if (gapSteps <= 8) {
            jitterReversals++;
          }
          prevVelSignStep[i] = step;
        } else if (s !== 0 && prevVelSign[i] === 0) {
          prevVelSignStep[i] = step;
        }
        if (s !== 0) prevVelSign[i] = s;

        // 2) Rig FK/IK clearance check across every player & frame
        const { rig, buildWidthScale } = rigs[i];
        updatePlayerRig(
          rig,
          p,
          state.ball.pos,
          p.id === state.controlledPlayerId,
          chargeZero,
          1 / 60,
          elapsed,
          state.ball.ownerId,
          p.id === state.ball.targetReceiverId,
          realRt,
          ui10Rt
        );

        const isSlidingOrDiving =
          p.slideTimer > 0 ||
          p.diveTimer > 0 ||
          (p.animAction === PlayerAnimAction.SLIDE_TACKLE && p.animTimer > 0) ||
          (p.animAction === PlayerAnimAction.GK_SAVE_DIVE && p.animTimer > 0);
        if (!isSlidingOrDiving && p.pos.y <= 0.08 && p.animAction === PlayerAnimAction.NONE) {
          const minCleatY = evaluateRenderedRigMinCleatYZeroGC(rig, buildWidthScale);
          if (minCleatY < worstMinCleatY) worstMinCleatY = minCleatY;
          assert.ok(
            minCleatY >= -0.004,
            `Pass ${pass} step ${step} player ${p.id} cleat dipped below grass: minCleatY=${minCleatY.toFixed(4)}m`
          );

          // Check no weird backward torso lean or awkward sideways lean during slow/stopping/shuffling motion
          const totalPitchZ =
            rig.pelvisGroup.rotation.z +
            rig.lowerSpinePivot.rotation.z +
            rig.waistPivot.rotation.z +
            rig.midSpinePivot.rotation.z +
            rig.chestPivot.rotation.z;
          if (totalPitchZ > 0.14) {
            weirdBackwardLeanFrames++;
          }
          if (
            spd < 2.2 &&
            Math.abs(p.turnRate) < 1.5 &&
            p.stumbleTimer <= 0 &&
            p.jostleImpulse <= 0.1 &&
            p.pushOffTimer <= 0 &&
            p.shielding <= 0.1
          ) {
            const totalBankX =
              rig.pelvisGroup.rotation.x +
              rig.lowerSpinePivot.rotation.x +
              rig.waistPivot.rotation.x +
              rig.midSpinePivot.rotation.x +
              rig.chestPivot.rotation.x;
            if (Math.abs(totalBankX) > 0.25) {
              weirdBackwardLeanFrames++;
            }
          }

          // Check non-crossing sideways shuffle feet when moving laterally facing the ball
          if (spd > 0.7 && spd < 3.4) {
            const rX = -Math.sin(p.pelvisYaw);
            const rZ = Math.cos(p.pelvisYaw);
            const sideAlign = Math.abs((p.vel.x * rX + p.vel.z * rZ) / spd);
            if (sideAlign > 0.72) {
              const lLat = (p.leftFootWorldPos.x - p.pos.x) * rX + (p.leftFootWorldPos.z - p.pos.z) * rZ;
              const rLat = (p.rightFootWorldPos.x - p.pos.x) * rX + (p.rightFootWorldPos.z - p.pos.z) * rZ;
              if (rLat - lLat < 0.04) {
                sidewaysFootCrossFrames++;
              }
            }
          }
        }

        // Verify left/right shoulders never clip sharply inward across chest (-lShX > 0.25 or -rShX < -0.25)
        // Note: updatePlayerRig negates P.lShX/P.rShX when applying shoulderPivot.rotation.x
        const lClip = rig.leftArm.shoulderPivot.rotation.x; // positive = outward left; negative = inward through chest
        const rClip = rig.rightArm.shoulderPivot.rotation.x; // negative = outward right; positive = inward through chest
        if (lClip < -worstArmInwardRad) worstArmInwardRad = -lClip;
        if (rClip > worstArmInwardRad) worstArmInwardRad = rClip;
      }
    }

    if (touchesInPass >= 1) totalMatchesWithTouches++;
    assert.ok(
      jitterReversals <= 55 && rapidSignChatters <= 75 && totalTurnReversals <= 165,
      `Pass ${pass} had excessive angular chatter (jitter=${jitterReversals}, rapid=${rapidSignChatters}, total=${totalTurnReversals})`
    );
  }

  const outfieldAliveRatio = outfieldAliveSamples > 0 ? outfieldMovingSamples / outfieldAliveSamples : 0;
  assert.ok(
    outfieldAliveRatio >= 0.90,
    `Off-ball outfield players must stay proactively moving instead of standing still (aliveRatio=${(outfieldAliveRatio * 100).toFixed(1)}%)`
  );
  assert.equal(
    weirdBackwardLeanFrames,
    0,
    `Grounded non-action players must never tilt awkwardly backward (frames=${weirdBackwardLeanFrames})`
  );
  assert.equal(
    sidewaysFootCrossFrames,
    0,
    `Sideways ball-watching shuffles must never cross feet laterally (frames=${sidewaysFootCrossFrames})`
  );
  assert.equal(totalWhipSpins, 0, `20-pass simulation must have 0 whip-spin frames, got ${totalWhipSpins}`);
  assert.ok(
    worstMinCleatY >= -0.004,
    `Grounded cleats must stay above turf across 20 passes (worst=${worstMinCleatY.toFixed(4)}m)`
  );
  assert.ok(
    worstArmInwardRad < 0.25,
    `Arms must not clip inward through torso across poses (worst=${worstArmInwardRad.toFixed(3)} rad)`
  );
  assert.ok(
    totalMatchesWithTouches >= 15,
    `Expected active live ball play across 20 passes (${totalMatchesWithTouches}/20)`
  );

  // Explicit 20-trial Sharp-Cut Dribble Retention & Realistic Body Bounce Verification
  for (let trial = 0; trial < 20; trial++) {
    // (a) Sharp 90° / 135° cut dribbling without ball detachment
    const dState = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 900 + trial);
    dState.phase = MatchPhase.LIVE;
    dState.aiAutoPlayActive = false;
    for (const pl of dState.players) {
      if (pl.role !== PlayerRole.GK) pl.pos = { x: -45, y: 0, z: -28 };
    }
    const carrier = dState.players.find((p) => p.id === 'HOME_10')!;
    dState.controlledPlayerId = carrier.id;
    carrier.pos = { x: 0, y: 0, z: 0 };
    carrier.vel = { x: 5.0 + (trial % 4) * 0.6, y: 0, z: 0 };
    carrier.facing = 0;
    carrier.pelvisYaw = 0;
    dState.ball.ownerId = carrier.id;
    dState.ball.pos = { x: 0.48, y: BALL_RADIUS, z: 0 };
    dState.ball.vel = { x: carrier.vel.x, y: 0, z: 0 };

    const cutAngle = (trial % 2 === 0 ? 90 : 125) * (Math.PI / 180) * (trial % 4 < 2 ? 1 : -1);
    const cx = Math.cos(cutAngle);
    const cz = Math.sin(cutAngle);
    for (let step = 0; step < 36; step++) {
      stepMatchEngine(
        dState,
        makeInput({ moveX: cx, moveZ: cz, sprintHeld: trial >= 10, aiAutoPlay: false }),
        1 / 60
      );
    }
    assert.equal(
      dState.ball.ownerId,
      carrier.id,
      `Trial ${trial}: carrier must keep ball attached cleanly through sharp cut turn`
    );

    // (b) Standing athlete capsule arm-bar disabled & damped sub-waist ball bounce (no rocket launch)
    const bState = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 1200 + trial);
    bState.phase = MatchPhase.LIVE;
    bState.aiAutoPlayActive = false;
    for (const pl of bState.players) {
      if (pl.role !== PlayerRole.GK) pl.pos = { x: -45, y: 0, z: 28 };
    }
    const blocker = bState.players.find((p) => p.id === 'AWAY_5')!;
    blocker.pos = { x: 6.0, y: 0, z: 0 };
    blocker.vel = { x: 0, y: 0, z: 0 };
    blocker.facing = Math.PI;
    blocker.pelvisYaw = Math.PI;
    blocker.shielding = 0;
    blocker.pushOffTimer = 0;

    bState.ball.ownerId = null;
    bState.ball.targetReceiverId = null;
    bState.ball.lastTouchTeam = TeamSide.HOME;
    bState.ball.pos = { x: 3.5, y: 0.48 * PLAYER_HEIGHT_SCALE, z: (trial % 5 - 2) * 0.08 };
    bState.ball.vel = { x: 20.0 + (trial % 5) * 2.0, y: 0, z: 0 };

    let peakBounceVy = 0;
    for (let step = 0; step < 24; step++) {
      stepMatchEngine(bState, makeInput({ aiAutoPlay: false }), 1 / 60);
      if (bState.ball.vel.y > peakBounceVy) peakBounceVy = bState.ball.vel.y;
    }
    const colRt = getOrCreateCollisionRuntime(bState);
    const blockerSlot = bState.players.indexOf(blocker);
    const armCapIdx = blockerSlot * 5 + CapsulePartType.ARM_GLOVE;
    if (blocker.slideTimer <= 0 && blocker.shielding <= 0.12 && blocker.pushOffTimer <= 0) {
      assert.equal(
        colRt.capsules.active[armCapIdx],
        0,
        'Non-shielding standing athlete must not project a phantom chest arm-bar capsule'
      );
    }
    assert.ok(
      peakBounceVy <= 3.85,
      `Trial ${trial}: thigh/waist body bounce must stay damped (peakVy=${peakBounceVy.toFixed(2)} m/s)`
    );
  }
});
