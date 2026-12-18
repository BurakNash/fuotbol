import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { PITCH_HALF_L, PITCH_HALF_W } from '../../game/constants';
import { createInitialMatchState } from '../../game/engine';
import { getOrCreateRealismRuntime, KineticPitchVfxKind } from '../../game/realismRuntime';
import {
  ActionType,
  DifficultyLevel,
  MatchPhase,
  PlayerAnimAction,
  TeamSide,
  TurfSurfacePreset,
} from '../../game/types';
import {
  applyBilateralPreKickCoilZeroGC,
  computeBilateralStrikePoseZeroGC,
  createZeroLegJointPose,
  FullBodyPoseAccumulator,
  solveStandingPlantFootAnchorIKZeroGC,
  stepBilateralStrikeTriggersZeroGC,
} from './01A_Phase1A_BilateralStrike_Kinematics_And_IK';
import {
  applyAerialShoulderDuelPoseZeroGC,
  applyCelebrationJointChoreoZeroGC,
  applyDefensiveJockeyJointPoseZeroGC,
  applyMicroSkillJointOverlayZeroGC,
  stepDefensiveJockeyAndAerialStateZeroGC,
  stepGoalCelebrationAndReactionsZeroGC,
  stepMicroSkillMoveTriggersZeroGC,
} from './01B_Phase1A_SkillMoves_Jockey_And_Celebrations';
import { KineticPitchVfxPool } from '../../three/VfxEmitters';
import {
  AerodynamicBallRibbonVfx,
  DiegeticPassAndAerialReticles,
} from './03B_Phase2A_BallRibbon_And_DiegeticReticles';
import { stepBroadcastPostFXStateZeroGC } from './03C_Phase2A_CatenaryGoalNet_Floodlights_And_BroadcastPostFx';
import { UI10_UPGRADE_18_TASKS } from './designerActions';
import {
  classifyBallSpinRegimeZeroGC,
  getCanonicalSlotUi10,
  getOrCreateUi10RuntimeSoA,
  pushTurfScuffStampZeroGC,
} from './designerCore';
import {
  BallSpinVisualRegime,
  CelebrationChoreographyKind,
  DefensiveJockeyMode,
  DynamicStrikeArchetype,
  MicroSkillAnimKind,
  ScuffStampKind,
} from './designerTypes';

function createFreshPoseAccumulator(): FullBodyPoseAccumulator {
  return {
    targetPelvisY: 1.055,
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
    smoothRate: 22.0,
    plantFootPinnedSide: 0,
    plantAnkleRollRad: 0,
  };
}

function assertAllFinitePose(P: FullBodyPoseAccumulator, label: string): void {
  const scalars = [
    P.targetPelvisY,
    P.pelvisRx,
    P.pelvisRy,
    P.pelvisRz,
    P.waistRx,
    P.waistRy,
    P.waistRz,
    P.chestRx,
    P.chestRy,
    P.chestRz,
    P.lShX,
    P.lShY,
    P.lShZ,
    P.rShX,
    P.rShY,
    P.rShZ,
    P.leftLeg.hipX,
    P.leftLeg.hipY,
    P.leftLeg.hipZ,
    P.leftLeg.kneeZ,
    P.leftLeg.ankleX,
    P.leftLeg.ankleY,
    P.leftLeg.ankleZ,
    P.leftLeg.toeZ,
    P.rightLeg.hipX,
    P.rightLeg.hipY,
    P.rightLeg.hipZ,
    P.rightLeg.kneeZ,
    P.rightLeg.ankleX,
    P.rightLeg.ankleY,
    P.rightLeg.ankleZ,
    P.rightLeg.toeZ,
  ];
  for (const v of scalars) {
    assert.ok(Number.isFinite(v), `Non-finite joint value in ${label}: ${v}`);
  }
}

test('UI 1.0 18-Task Blueprint manifest is complete and sequential', () => {
  assert.equal(UI10_UPGRADE_18_TASKS.length, 18);
  for (let i = 0; i < 18; i++) {
    assert.equal(UI10_UPGRADE_18_TASKS[i].id, i + 1);
  }
});

test('Bilateral Strike Kinematics & Plant-Foot Anchor IK produce finite symmetric poses across all 9 archetypes', () => {
  const state = createInitialMatchState(
    DifficultyLevel.WORLD_CLASS,
    TurfSurfacePreset.DRY_GRASS
  );
  const ui10Rt = getOrCreateUi10RuntimeSoA(state, false);
  const realRt = getOrCreateRealismRuntime(state);
  const striker = state.players[9];
  const slot = getCanonicalSlotUi10(striker);
  striker.animAction = PlayerAnimAction.SHOOT;
  striker.animDuration = 0.45;
  striker.animTimer = 0.25;
  striker.centripetalLean = 0.18;

  const archetypes: DynamicStrikeArchetype[] = [
    DynamicStrikeArchetype.INSIDE_CRISP_PASS,
    DynamicStrikeArchetype.DRIVEN_INSTEP_LACES,
    DynamicStrikeArchetype.WHIP_FINESSE_CURL,
    DynamicStrikeArchetype.TRIVELA_OUTSIDE_SLICE,
    DynamicStrikeArchetype.LOFTED_BACKSPIN_PING,
    DynamicStrikeArchetype.CHIP_DINK_SCOOP,
    DynamicStrikeArchetype.SIDE_SCISSOR_VOLLEY,
    DynamicStrikeArchetype.ACROBATIC_BICYCLE,
    DynamicStrikeArchetype.DIVING_TORPEDO_HEADER,
  ];

  for (const arch of archetypes) {
    striker.animAction =
      arch === DynamicStrikeArchetype.DIVING_TORPEDO_HEADER
        ? PlayerAnimAction.HEADER
        : PlayerAnimAction.SHOOT;
    for (const footSide of [-1, 1] as const) {
      ui10Rt.strikes.strikeFootSign22[slot] = footSide;
      ui10Rt.strikes.strikeArchetype22[slot] = arch;
      ui10Rt.strikes.hipCounterTorqueRad22[slot] = 0.32 * footSide;
      ui10Rt.strikes.followThroughWhip01_22[slot] = 0.88;
      ui10Rt.strikes.plantFootWorldXZ44[slot * 2] = striker.pos.x - 0.12;
      ui10Rt.strikes.plantFootWorldXZ44[slot * 2 + 1] =
        striker.pos.z + (footSide === 1 ? -0.18 : 0.18);

      const pose = createFreshPoseAccumulator();
      const handled = computeBilateralStrikePoseZeroGC(
        striker,
        ui10Rt,
        0.38,
        0.20,
        0,
        pose,
        realRt
      );
      assert.equal(handled, true);
      if (
        arch !== DynamicStrikeArchetype.SIDE_SCISSOR_VOLLEY &&
        arch !== DynamicStrikeArchetype.ACROBATIC_BICYCLE &&
        arch !== DynamicStrikeArchetype.DIVING_TORPEDO_HEADER
      ) {
        assert.equal(pose.plantFootPinnedSide, -footSide);
      }
      assertAllFinitePose(pose, `archetype=${arch} footSide=${footSide}`);

      solveStandingPlantFootAnchorIKZeroGC(striker, ui10Rt, 1.0, pose);
      assertAllFinitePose(pose, `IK archetype=${arch} footSide=${footSide}`);
    }
  }

  const coilPose = createFreshPoseAccumulator();
  applyBilateralPreKickCoilZeroGC(
    striker,
    { x: striker.pos.x + 0.4, y: 0.15, z: striker.pos.z - 0.25 },
    0.75,
    coilPose
  );
  assertAllFinitePose(coilPose, 'pre-kick coil');
  stepBilateralStrikeTriggersZeroGC(state, ui10Rt, realRt, 1 / 60);
});

test('1v1 Micro-Skill Moves, Defensive Jockey, Aerial Duel, and 22-Player Goal Celebrations produce finite joint overlays', () => {
  const state = createInitialMatchState(
    DifficultyLevel.SEMI_PRO,
    TurfSurfacePreset.WET_GRASS
  );
  const ui10Rt = getOrCreateUi10RuntimeSoA(state, false);
  const realRt = getOrCreateRealismRuntime(state);

  const carrier = state.players[8];
  const cSlot = getCanonicalSlotUi10(carrier);
  state.ball.ownerId = carrier.id;
  carrier.vel.x = 6.2;
  carrier.vel.z = 1.8;
  carrier.brakingCutTimer = 0.18;

  stepMicroSkillMoveTriggersZeroGC(state, ui10Rt, realRt, 1 / 60);
  stepDefensiveJockeyAndAerialStateZeroGC(state, ui10Rt, 1 / 60);

  for (const move of [
    MicroSkillAnimKind.STEP_OVER_FEINT,
    MicroSkillAnimKind.BODY_SWERVE_DROP,
    MicroSkillAnimKind.LA_CROQUETA_SHIFT,
    MicroSkillAnimKind.DRAG_BACK_PIVOT,
    MicroSkillAnimKind.ELASTICO_WHIP,
    MicroSkillAnimKind.ROULETTE_MARSEILLE,
    MicroSkillAnimKind.EXPLOSIVE_KNOCK_ON_LEAN,
  ]) {
    ui10Rt.dynamics.skillAnimKind22[cSlot] = move;
    ui10Rt.dynamics.skillAnimDuration22[cSlot] = 0.36;
    ui10Rt.dynamics.skillAnimTimer22[cSlot] = 0.18;
    ui10Rt.dynamics.skillAnimDirSign22[cSlot] = 1;
    const pose = createFreshPoseAccumulator();
    applyMicroSkillJointOverlayZeroGC(carrier, ui10Rt, pose);
    assertAllFinitePose(pose, `skillMove=${move}`);
  }

  const defender = state.players[13];
  const dSlot = getCanonicalSlotUi10(defender);
  ui10Rt.dynamics.jockeyMode22[dSlot] = DefensiveJockeyMode.CONTAIN_SPLIT_CROUCH;
  ui10Rt.dynamics.jockeyCrouch01_22[dSlot] = 0.85;
  ui10Rt.dynamics.jockeyShufflePhase22[dSlot] = 1.2;
  ui10Rt.dynamics.aerialContestBrace01_22[dSlot] = 0.72;
  const defPose = createFreshPoseAccumulator();
  applyDefensiveJockeyJointPoseZeroGC(defender, ui10Rt, 0.5, defPose);
  applyAerialShoulderDuelPoseZeroGC(defender, ui10Rt, defPose);
  assertAllFinitePose(defPose, 'defensive jockey & aerial duel');

  state.phase = MatchPhase.GOAL_CELEBRATION;
  state.stats.homeScore = 1;
  stepGoalCelebrationAndReactionsZeroGC(state, ui10Rt, realRt, 0.1);
  assert.equal(ui10Rt.goalTelemetry.active, true);
  assert.equal(ui10Rt.ledPerimeter.mode, 'GOAL_EXPLOSION');

  for (const style of [
    CelebrationChoreographyKind.KNEE_SLIDE_ARMS_WIDE,
    CelebrationChoreographyKind.CORNER_LEAP_FIST_PUMP,
    CelebrationChoreographyKind.SIGNATURE_ARMS_CROSSED,
  ]) {
    if (ui10Rt.celebration.scorerSlot >= 0) {
      ui10Rt.celebration.choreoKind22[ui10Rt.celebration.scorerSlot] = style;
    }
    for (const p of state.players) {
      const cPose = createFreshPoseAccumulator();
      const active = applyCelebrationJointChoreoZeroGC(p, ui10Rt, 1.5, cPose);
      assert.equal(active, true);
      assertAllFinitePose(cPose, `celebration style=${style} player=${p.id}`);
    }
  }
});

test('Turf Scuff Ring Buffer respects current expanded pitch boundaries', () => {
  const state = createInitialMatchState();
  const ui10Rt = getOrCreateUi10RuntimeSoA(state, false);
  const initialCount = ui10Rt.scuffRing.count;

  pushTurfScuffStampZeroGC(
    ui10Rt,
    ScuffStampKind.SLIDE_TACKLE_TRENCH,
    PITCH_HALF_L - 1.5,
    PITCH_HALF_W - 1.5,
    1,
    0,
    1.1,
    0.34,
    0.85
  );
  assert.equal(ui10Rt.scuffRing.count, initialCount + 1);

  pushTurfScuffStampZeroGC(
    ui10Rt,
    ScuffStampKind.CLEAT_PIVOT_GOUGE,
    PITCH_HALF_L + 25.0,
    PITCH_HALF_W + 25.0,
    1,
    0,
    0.5,
    0.2,
    0.8
  );
  assert.equal(ui10Rt.scuffRing.count, initialCount + 1);
});

test('Aerodynamic Ball Spin Regime Classifier & Broadcast PostFX State cover all regimes cleanly', () => {
  const state = createInitialMatchState();
  const ui10Rt = getOrCreateUi10RuntimeSoA(state, false);
  const b = state.ball;

  b.ownerId = null;
  b.pos.y = 0.15;
  b.vel = { x: 2.0, y: 0, z: 0 };
  b.spin = { x: 0, y: 0, z: 0 };
  classifyBallSpinRegimeZeroGC(state, ui10Rt.ballVisuals);
  assert.equal(ui10Rt.ballVisuals.regime, BallSpinVisualRegime.CLEAN_GROUND_ROLL);

  b.pos.y = 1.4;
  b.vel = { x: 20.0, y: 2.0, z: 0 };
  b.spin = { x: 0, y: 28.0, z: 0 };
  classifyBallSpinRegimeZeroGC(state, ui10Rt.ballVisuals);
  assert.equal(ui10Rt.ballVisuals.regime, BallSpinVisualRegime.MAGNUS_WHIP_CURVE);

  b.vel = { x: 23.0, y: 1.5, z: 0 };
  b.spin = { x: 0.5, y: 0.4, z: 0.2 };
  b.activePassType = null;
  classifyBallSpinRegimeZeroGC(state, ui10Rt.ballVisuals);
  assert.equal(ui10Rt.ballVisuals.regime, BallSpinVisualRegime.KNUCKLE_CHAOS_WOBBLE);

  b.vel = { x: 26.0, y: 1.5, z: 0 };
  b.spin = { x: 0, y: 10.0, z: 12.0 };
  b.activePassType = ActionType.SHOOT;
  classifyBallSpinRegimeZeroGC(state, ui10Rt.ballVisuals);
  assert.equal(ui10Rt.ballVisuals.regime, BallSpinVisualRegime.HAMMER_SONIC_VAPOR);

  b.vel = { x: 18.0, y: 2.0, z: 0 };
  b.spin = { x: 0, y: 2.0, z: 24.0 };
  b.activePassType = null;
  classifyBallSpinRegimeZeroGC(state, ui10Rt.ballVisuals);
  assert.equal(ui10Rt.ballVisuals.regime, BallSpinVisualRegime.TOPSPIN_DIP_DRIVE);

  b.spin = { x: 0, y: 2.0, z: -24.0 };
  classifyBallSpinRegimeZeroGC(state, ui10Rt.ballVisuals);
  assert.equal(ui10Rt.ballVisuals.regime, BallSpinVisualRegime.BACKSPIN_LOFT_FLOAT);

  stepBroadcastPostFXStateZeroGC(ui10Rt.postFx, 0.6, 0.8, 26.0, true, 1 / 60);
  assert.ok(ui10Rt.postFx.chromaticTrauma > 0);
  assert.equal(ui10Rt.postFx.speedRadialStrength, 0, 'Dark speed radial vignette stays disabled');
  assert.ok(ui10Rt.postFx.exposureBoost > 0);
  assert.equal(TeamSide.HOME, 'HOME');
});

test('Ground laser circles, rings, chevrons, arcs, pass lines, and ball laser ribbon stay permanently hidden', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const ui10Rt = getOrCreateUi10RuntimeSoA(state, false);

  const reticles = new DiegeticPassAndAerialReticles();
  const kineticPool = new KineticPitchVfxPool();
  const ballRibbon = new AerodynamicBallRibbonVfx();

  // Attempt to trigger pass line, aerial drop reticle, and ground laser rings/ribbons
  state.ball.ownerId = null;
  state.ball.activePassType = ActionType.SHOOT;
  state.ball.passLineTimer = 0.85;
  state.ball.aerialLandingPos = { x: 18, y: 0.17, z: 6 };
  state.ball.headerInterceptPos = { x: 17, y: 1.9, z: 6 };
  state.ball.headerInterceptTime = 0.45;
  state.ball.pos = { x: 10, y: 1.6, z: 2 };
  state.ball.vel = { x: 26, y: 2.2, z: 1.5 };
  state.ball.spin = { x: 0, y: 24, z: 8 };

  classifyBallSpinRegimeZeroGC(state, ui10Rt.ballVisuals);
  reticles.update(state, 1.0);
  kineticPool.spawnRing(KineticPitchVfxKind.SHOCK_RING, 0, 0, 1.5, 0.5, 0x38bdf8);
  kineticPool.spawnChevron(0, 0, 0, 1.5, 0.4, 0x38bdf8);
  kineticPool.spawnRibbon(KineticPitchVfxKind.AIR_RIBBON, 0, 0, 12, 4, 0, 0.3, 0.5, 0x38bdf8);
  kineticPool.spawnTacticalArc(0, 0, 0, 2.2, 0.5, 0x38bdf8);
  kineticPool.update(1 / 60);
  const camPos = new THREE.Vector3(0, 18, 38);
  ballRibbon.update(state, ui10Rt, camPos, 1.0, false);
  state.ball.pos = { x: 10.45, y: 1.64, z: 2.04 };
  ballRibbon.update(state, ui10Rt, camPos, 1.016, false);

  assert.equal(reticles.group.visible, false, 'Ground pass ribbon & aerial drop rings must stay hidden');
  assert.equal(kineticPool.group.visible, false, 'Ground laser ring/chevron/arc/ribbon pool must stay hidden');
  assert.equal(ballRibbon.coreRibbonMesh.visible, false, 'Ball laser ribbon must stay permanently hidden');
  assert.equal(ballRibbon.vortexFilamentsMesh.visible, false, 'Ball vortex laser filaments must stay permanently hidden');
  assert.equal(ballRibbon.ballContactShadow.visible, false, 'Ball contact shadow must stay permanently hidden');

  reticles.dispose();
  kineticPool.dispose();
  ballRibbon.dispose();
});

