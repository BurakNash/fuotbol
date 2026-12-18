import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createInitialMatchState, stepMatchEngine } from './engine';
import { applyPreviewScenario, PREVIEW_SCENARIOS } from './previewScenarios';
import { queueOrPerformBallActionWithTurnZeroGC, stepBallPhysics, updateBallCarrierShielding } from './physics';
import {
  ArmCoverMode,
  getOrCreateRealismRuntime,
  getPlayerSlot,
  KickTechnique,
  setArmCoverIntentZeroGC,
} from './realismRuntime';
import { stepCollisionAndRigidBodyWorld } from './rigidBodySolver';
import { stepAIBrain } from './ai/brain';
import { getOrCreateRuntime, PreReceptionPlan, SpaceTempoMode } from './ai/types';
import { computeCreativeCarrierSteering, planPreReceptionActionZeroGC } from './ai/attacking';
import { syncPlayerSkillsRuntimeZeroGC } from './skills';
import { stepDiscreteDribbleTouchZeroGC } from './touchPhysics';
import {
  computeBilateralStrikePoseZeroGC,
  createZeroLegJointPose,
  FullBodyPoseAccumulator,
  stepBilateralStrikeTriggersZeroGC,
} from '../upgrades/ui10/01A_Phase1A_BilateralStrike_Kinematics_And_IK';
import { applyCollisionPushAndRecoilPoseZeroGC } from '../upgrades/ui10/01B_Phase1A_SkillMoves_Jockey_And_Celebrations';
import {
  DynamicStrikeArchetype,
} from '../upgrades/ui10/designerTypes';
import { createUi10VisualDynamicsRuntimeSoA } from '../upgrades/ui10/designerCore';
import {
  ActionType,
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  PlayerAnimAction,
  PlayerRole,
  TacticalIntent,
  TeamSide,
} from './types';
import { FIXED_DT, BALL_RADIUS, PITCH_HALF_W, PLAYER_HEIGHT_SCALE, PLAYER_RADIUS } from './constants';

function makeIdleInput(overrides: Partial<InputSnapshot> = {}): InputSnapshot {
  return {
    moveX: 0,
    moveZ: 0,
    sprintHeld: false,
    lowPassHeld: false,
    lowPassJustReleased: false,
    lowPassCharge: 0.55,
    lobHeld: false,
    lobJustPressed: false,
    lobJustReleased: false,
    lobCharge: 0.65,
    throughHeld: false,
    throughJustReleased: false,
    throughCharge: 0.6,
    shootHeld: false,
    shootJustPressed: false,
    shootJustReleased: false,
    shootCharge: 0.72,
    switchJustPressed: false,
    ...overrides,
  };
}

function createZeroFullBodyPose(): FullBodyPoseAccumulator {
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

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return {
    r: (n >> 16) & 255,
    g: (n >> 8) & 255,
    b: n & 255,
  };
}

test('All 10 PREVIEW_SCENARIOS load valid non-kickoff mid-match game states', () => {
  assert.equal(PREVIEW_SCENARIOS.length, 10);
  const clocks = new Set<string>();
  for (const spec of PREVIEW_SCENARIOS) {
    const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
    applyPreviewScenario(state, spec.id);
    assert.equal(state.phase, MatchPhase.LIVE);
    assert.equal(state.stats.lastEventBanner, spec.label);
    assert.ok(state.stats.halfClockSeconds >= 40, `${spec.id} halfClockSeconds should be mid-half`);
    clocks.add(`${state.stats.half}:${state.stats.halfClockSeconds.toFixed(2)}`);
    assert.ok(Number.isFinite(state.ball.pos.x) && Number.isFinite(state.ball.pos.z));
    for (const p of state.players) {
      assert.ok(Number.isFinite(p.pos.x) && Number.isFinite(p.pos.z) && Number.isFinite(p.pelvisYaw));
    }
    const controlled = state.players.find((p) => p.id === state.controlledPlayerId);
    assert.ok(controlled, `${spec.id} must have a valid controlled player`);
  }
  assert.equal(clocks.size, 10, 'Each preview scenario must have a distinct match clock');
});

test('Rear & oblique passes fire immediately via BACKHEEL_FLICK / OPEN_HIP_WRAP without forced full-body spin', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  applyPreviewScenario(state, 'backpass_build');
  const actor = state.players.find((p) => p.team === TeamSide.HOME && p.role !== PlayerRole.GK)!;
  actor.pos.x = 6.0;
  actor.pos.z = 1.0;
  actor.pelvisYaw = 0; // Facing +X
  actor.facing = 0;
  actor.vel.x = 2.0;
  actor.vel.z = 0;
  state.ball.ownerId = actor.id;
  state.ball.pos.x = actor.pos.x + 0.45;
  state.ball.pos.y = BALL_RADIUS;
  state.ball.pos.z = actor.pos.z;

  // Rear pass (-X, 180 deg behind carrier)
  const firedRear = queueOrPerformBallActionWithTurnZeroGC(state, actor, ActionType.LOW_PASS, -1, 0, 0.35);
  assert.equal(firedRear, true, 'Rear LOW_PASS should fire immediately without pivot freeze');
  const realRt = getOrCreateRealismRuntime(state);
  const slot = actor.index;
  assert.equal(realRt.kickTechnique22[slot], KickTechnique.BACKHEEL_FLICK);
  assert.ok(Math.abs(actor.pelvisYaw) <= 0.10, `Expected <= 0.10 rad pelvis delta on backheel, got ${actor.pelvisYaw}`);

  const ui10 = createUi10VisualDynamicsRuntimeSoA();
  stepBilateralStrikeTriggersZeroGC(state, ui10, realRt, FIXED_DT);
  assert.equal(ui10.strikes.strikeArchetype22[slot], DynamicStrikeArchetype.BACKHEEL_FLICK);

  // Oblique lateral pass (~85 deg from facing)
  actor.pelvisYaw = 0;
  actor.facing = 0;
  actor.animAction = PlayerAnimAction.NONE;
  actor.animTimer = 0;
  ui10.strikes.prevAnimActionCode22[slot] = 0;
  state.ball.ownerId = actor.id;
  state.ball.pos.x = actor.pos.x + 0.45;
  state.ball.pos.z = actor.pos.z;
  const firedLat = queueOrPerformBallActionWithTurnZeroGC(state, actor, ActionType.LOW_PASS, 0.08, 0.996, 0.40);
  assert.equal(firedLat, true, 'Lateral LOW_PASS should fire immediately via OPEN_HIP_WRAP');
  assert.equal(realRt.kickTechnique22[slot], KickTechnique.OPEN_HIP_WRAP);
  stepBilateralStrikeTriggersZeroGC(state, ui10, realRt, FIXED_DT);
  assert.equal(ui10.strikes.strikeArchetype22[slot], DynamicStrikeArchetype.OPEN_HIP_WRAP);
  assert.ok(Math.abs(actor.pelvisYaw) <= 0.30, 'Pelvis must not whip 90 deg instantly on open-hip pass');
});

test('Moving ball control TRAP animation visibly actuates legs & feet without zeroing out while jogging', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  applyPreviewScenario(state, 'box_attack');
  const actor = state.players.find((p) => p.team === TeamSide.HOME && p.role !== PlayerRole.GK)!;
  actor.animAction = PlayerAnimAction.TRAP;
  actor.animDuration = 0.42;
  actor.animTimer = 0.21;
  actor.trapStyle = 'foot';
  const ui10 = createUi10VisualDynamicsRuntimeSoA();
  const realRt = getOrCreateRealismRuntime(state);
  const pose = {
    targetPelvisY: 1.06,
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
    lElbY: 0,
    lElbZ: 0.2,
    lWristX: 0,
    lWristZ: 0,
    rShX: 0,
    rShY: 0,
    rShZ: 0,
    rElbY: 0,
    rElbZ: 0.2,
    rWristX: 0,
    rWristZ: 0,
    lFingerCurl: 0.2,
    rFingerCurl: 0.2,
    leftLeg: { hipX: 0, hipY: 0, hipZ: 0, kneeZ: -0.1, ankleX: 0, ankleY: 0, ankleZ: 0, toeZ: 0 },
    rightLeg: { hipX: 0, hipY: 0, hipZ: 0, kneeZ: -0.1, ankleX: 0, ankleY: 0, ankleZ: 0, toeZ: 0 },
    smoothRate: 24,
    plantFootPinnedSide: 0 as -1 | 0 | 1,
    plantAnkleRollRad: 0,
  };
  const handled = computeBilateralStrikePoseZeroGC(actor, ui10, 0.5, 0.85, 0, pose, realRt);
  assert.equal(handled, true);
  assert.ok(Math.abs(pose.rightLeg.kneeZ) > 0.45, `Expected clear knee flexion in moving TRAP, got ${pose.rightLeg.kneeZ}`);
  assert.ok(Math.abs(pose.rightLeg.hipY) > 0.35, `Expected clear open-hip arch rotation in moving TRAP, got ${pose.rightLeg.hipY}`);
});

test('Sustained walking/jogging/turning dribble keeps ball control cleanly without walk-over drops', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  applyPreviewScenario(state, 'broadcast_duel');
  const carrier = state.players.find((p) => p.id === state.ball.ownerId)!;

  // Move carrier forward while weaving & turning smoothly for 90 ticks (1.5s)
  for (let i = 0; i < 90; i++) {
    const angle = (i / 90) * Math.PI * 0.9;
    carrier.vel.x = Math.cos(angle) * 4.2;
    carrier.vel.z = Math.sin(angle) * 4.2;
    carrier.pelvisYaw = angle;
    carrier.facing = angle;
    carrier.stridePhase = (carrier.stridePhase + FIXED_DT * 8.5) % (Math.PI * 2);
    carrier.pos.x += carrier.vel.x * FIXED_DT;
    carrier.pos.z += carrier.vel.z * FIXED_DT;
    state.ball.pos.x += state.ball.vel.x * FIXED_DT;
    state.ball.pos.z += state.ball.vel.z * FIXED_DT;
    stepDiscreteDribbleTouchZeroGC(state, carrier, FIXED_DT);
    const dist = Math.hypot(state.ball.pos.x - carrier.pos.x, state.ball.pos.z - carrier.pos.z);
    assert.ok(dist < 1.35, `Ball drifted too far during unchallenged dribble at tick ${i}: ${dist.toFixed(3)}m`);
  }
  assert.equal(state.ball.ownerId, carrier.id, 'Carrier should retain ball cleanly during unchallenged turning dribble');
});

test('Home kit preset is dark yellow (#967c00) non-striped and all 5 bootColorways are shiny blue', () => {
  for (const file of [
    'src/upgrades/ui10/01_00_ui10Phase1StaticPresets.json',
    'src/upgrades/ui10/ui10StaticPresets.json',
  ]) {
    const json = JSON.parse(readFileSync(file, 'utf8'));
    const home = json.kitPalettes[0];
    const primary = (home.primaryHex ?? home.primary ?? '').toLowerCase();
    assert.equal(primary, '#967c00', `${file} Home primary must be dark yellow #967c00`);
    if ('isStriped' in home) {
      assert.equal(home.isStriped, false, `${file} Home kit must not be striped`);
    }
    assert.equal(json.bootColorways.length, 5);
    for (const boot of json.bootColorways) {
      const upper = boot.upperHex ?? boot.upper;
      const rgb = hexToRgb(upper);
      assert.ok(rgb.b > rgb.r + 60, `${file} boot (${upper}) must be blue`);
    }
  }
});

test('Simulation runs 300 ticks across box_attack without NaNs or runaway values', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  applyPreviewScenario(state, 'box_attack');
  const input = makeIdleInput({ moveX: 1 });
  for (let i = 0; i < 300; i++) {
    stepMatchEngine(state, input, FIXED_DT);
  }
  assert.ok(Number.isFinite(state.ball.pos.x) && Number.isFinite(state.ball.pos.z));
  assert.ok(state.stats.halfClockSeconds > 140);
});

test('Throw-in restart holds ball overhead with both hands and executes inward overhead throw without foot-dribbling out of bounds', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  applyPreviewScenario(state, 'wing_counter');
  // Drive ball out over the +Z touchline off an AWAY touch so HOME takes a throw-in
  const awayPlayer = state.players.find((p) => p.team === TeamSide.AWAY && p.role !== PlayerRole.GK)!;
  state.ball.ownerId = null;
  state.ball.lastTouchTeam = TeamSide.AWAY;
  state.ball.lastTouchPlayerId = awayPlayer.id;
  state.ball.pos.x = 10.0;
  state.ball.pos.y = BALL_RADIUS;
  state.ball.pos.z = PITCH_HALF_W - 0.05;
  state.ball.vel.x = 0.5;
  state.ball.vel.y = 0;
  state.ball.vel.z = 5.0;

  // Step through dead-ball whistle & restart setup until LIVE activeRestart THROW_IN begins
  const idle = makeIdleInput();
  let sawOverheadHold = false;
  let sawInwardThrowFlight = false;
  for (let i = 0; i < 240; i++) {
    stepMatchEngine(state, idle, 1 / 60);
    if (state.phase === MatchPhase.LIVE && state.activeRestart?.type === 'THROW_IN') {
      const taker = state.players.find((p) => p.id === state.ball.ownerId);
      if (taker && taker.isHoldingBall && state.ball.pos.y > 1.8) {
        sawOverheadHold = true;
      }
    }
    if (sawOverheadHold && state.ball.ownerId === null && state.ball.pos.y > 1.0 && state.ball.vel.z < -1.0) {
      sawInwardThrowFlight = true;
      break;
    }
  }
  assert.equal(sawOverheadHold, true, 'Outfield throw-in taker must hold ball overhead (y > 1.8m) on touchline');
  assert.equal(sawInwardThrowFlight, true, 'Throw-in taker must launch an inward overhead throw into the pitch');
});

test('Rigid-body collisions differentiate Balance/Agility poise from raw Strength/Mass dominance', () => {
  const runBargeTrial = (carrierBalance: number, carrierAgility: number, carrierStrength: number, carrierMassKg: number) => {
    const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
    state.phase = MatchPhase.LIVE;
    // Isolate two outfield athletes far from everyone else
    for (let i = 0; i < state.players.length; i++) {
      state.players[i].pos.x = -45 + (i % 5) * 2;
      state.players[i].pos.z = -28 + Math.floor(i / 5) * 3;
      state.players[i].vel.x = 0;
      state.players[i].vel.z = 0;
    }
    const carrier = state.players.find((p) => p.team === TeamSide.HOME && p.role !== PlayerRole.GK)!;
    const defender = state.players.find((p) => p.team === TeamSide.AWAY && p.role !== PlayerRole.GK)!;

    carrier.pos.x = 0;
    carrier.pos.z = 0;
    carrier.vel.x = 5.2;
    carrier.vel.z = 0;
    carrier.pelvisYaw = 0;
    carrier.facing = 0;
    carrier.balance = 1.0;
    carrier.massKg = carrierMassKg;
    carrier.skills = {
      ...carrier.skills!,
      balance: carrierBalance,
      agility: carrierAgility,
      strength: carrierStrength,
    };

    defender.pos.x = 0.05;
    defender.pos.z = 0.62;
    defender.vel.x = 5.0;
    defender.vel.z = -3.4;
    defender.pelvisYaw = -0.55;
    defender.facing = -0.55;
    defender.balance = 1.0;
    defender.massKg = 92;
    defender.skills = {
      ...defender.skills!,
      strength: 94,
      balance: 82,
      agility: 70,
    };

    state.ball.ownerId = carrier.id;
    state.ball.pos.x = carrier.pos.x + 0.45;
    state.ball.pos.y = BALL_RADIUS;
    state.ball.pos.z = carrier.pos.z - 0.15;

    syncPlayerSkillsRuntimeZeroGC(state, FIXED_DT);
    stepCollisionAndRigidBodyWorld(state, FIXED_DT);
    const realRt = getOrCreateRealismRuntime(state);
    return {
      carrierBalanceAfter: carrier.balance,
      carrierStumble: carrier.stumbleTimer,
      carrierVelZ: carrier.vel.z,
      defenderVelZ: defender.vel.z,
      carrierArmMode: realRt.armCoverMode22[getPlayerSlot(carrier)],
    };
  };

  // High-Balance/Agility carrier vs Low-Balance/Agility carrier of equal Strength/Mass against a 94-STR CB
  const highBal = runBargeTrial(96, 94, 62, 72);
  const lowBal = runBargeTrial(42, 46, 62, 72);
  assert.ok(
    highBal.carrierBalanceAfter > lowBal.carrierBalanceAfter + 0.03,
    `High-balance carrier (${highBal.carrierBalanceAfter.toFixed(3)}) must retain more balance than low-balance (${lowBal.carrierBalanceAfter.toFixed(3)})`
  );
  assert.ok(
    highBal.carrierStumble <= lowBal.carrierStumble,
    `High-balance carrier stumble (${highBal.carrierStumble.toFixed(3)}) must not exceed low-balance (${lowBal.carrierStumble.toFixed(3)})`
  );
  assert.equal(
    highBal.carrierArmMode,
    ArmCoverMode.SHOULDER_LEAN_SEAL,
    'Parallel side-by-side shoulder duel should emit SHOULDER_LEAN_SEAL'
  );

  // Heavy/Strong striker vs Weak/Light striker in identical direct collision
  const tankCarrier = runBargeTrial(82, 74, 96, 93);
  const weakCarrier = runBargeTrial(82, 74, 48, 66);
  assert.ok(
    Math.abs(tankCarrier.carrierVelZ) < Math.abs(weakCarrier.carrierVelZ),
    `Strong/heavy carrier lateral knockback (${tankCarrier.carrierVelZ.toFixed(3)}) must be smaller than weak carrier (${weakCarrier.carrierVelZ.toFixed(3)})`
  );
});

test('Contextual ArmCoverMode poses produce distinct, realistic, non-exaggerated bent-elbow silhouettes', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const player = state.players.find((p) => p.team === TeamSide.HOME && p.role !== PlayerRole.GK)!;
  const realRt = getOrCreateRealismRuntime(state);
  const slot = getPlayerSlot(player);
  player.pelvisYaw = 0;
  player.shieldArmSide = 1;
  player.shielding = 0;
  player.pushOffTimer = 0;
  player.jostleImpulse = 0;
  player.stumbleTimer = 0;

  const sampleMode = (mode: ArmCoverMode) => {
    setArmCoverIntentZeroGC(realRt, slot, mode, 1, 0.85, 0.20);
    const pose = createZeroFullBodyPose();
    applyCollisionPushAndRecoilPoseZeroGC(player, pose, realRt);
    return pose;
  };

  const leanPose = sampleMode(ArmCoverMode.SHOULDER_LEAN_SEAL);
  const hipSealPose = sampleMode(ArmCoverMode.SHIELD_HIP_SEAL);
  const defCheckPose = sampleMode(ArmCoverMode.DEF_ARM_CHECK);
  const screenPose = sampleMode(ArmCoverMode.LOOSE_BALL_SCREEN);
  const aerialPose = sampleMode(ArmCoverMode.AERIAL_BOX_OUT);

  // Non-exaggerated physiological elbow flexion & shoulder bounds across all modes
  for (const [name, pose] of [
    ['SHOULDER_LEAN_SEAL', leanPose],
    ['SHIELD_HIP_SEAL', hipSealPose],
    ['DEF_ARM_CHECK', defCheckPose],
    ['LOOSE_BALL_SCREEN', screenPose],
    ['AERIAL_BOX_OUT', aerialPose],
  ] as const) {
    assert.ok(pose.rElbZ >= 0.75 && pose.rElbZ <= 1.50, `${name} rElbZ (${pose.rElbZ.toFixed(2)}) must stay naturally bent`);
    assert.ok(Math.abs(pose.rShX) <= 0.50, `${name} rShX (${pose.rShX.toFixed(2)}) must not flail outward`);
  }

  // Meaningful silhouette variety between situations
  assert.ok(
    leanPose.rElbZ > hipSealPose.rElbZ,
    `SHOULDER_LEAN_SEAL elbow (${leanPose.rElbZ.toFixed(2)}) should tuck tighter than SHIELD_HIP_SEAL (${hipSealPose.rElbZ.toFixed(2)})`
  );
  assert.ok(
    Math.abs(hipSealPose.chestRy) > Math.abs(defCheckPose.chestRy),
    `SHIELD_HIP_SEAL torso turn (${hipSealPose.chestRy.toFixed(2)}) should exceed DEF_ARM_CHECK (${defCheckPose.chestRy.toFixed(2)})`
  );
  assert.ok(
    Math.abs(aerialPose.lShX) > 0.20 && Math.abs(aerialPose.rShX) > 0.20,
    'AERIAL_BOX_OUT should balance both arms symmetrically mid-air'
  );
});

test('AI uses skill-aware creative hold-up roll-turn and loose-ball body screening', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const rt = getOrCreateRuntime(state);

  // 1) Strong carrier vs off-balance oblique defender triggers creative roll-turn away from defender
  const carrier = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const def = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CB)!;
  for (let i = 0; i < state.players.length; i++) {
    const pl = state.players[i];
    if (pl.id !== carrier.id && pl.id !== def.id && pl.role !== PlayerRole.GK) {
      pl.pos.x = -35 + (i % 4) * 3;
      pl.pos.z = -24 + Math.floor(i / 4) * 4;
    }
  }
  carrier.pos.x = 12;
  carrier.pos.z = 0;
  carrier.skills = {
    ...carrier.skills!,
    strength: 92,
    balance: 86,
  };
  carrier.massKg = 88;
  carrier.balance = 1.0;
  carrier.stamina = 90;
  carrier.anaerobicBuffer = 0.8;

  // Defender slightly ahead & on +Z side, off-balance after committing
  def.pos.x = 13.1;
  def.pos.z = 1.3;
  def.skills = {
    ...def.skills!,
    strength: 78,
  };
  def.massKg = 80;
  def.balance = 0.62;
  state.ball.ownerId = carrier.id;
  state.ball.pos.x = carrier.pos.x + 0.4;
  state.ball.pos.z = carrier.pos.z;
  syncPlayerSkillsRuntimeZeroGC(state, FIXED_DT);

  const defDist = Math.hypot(def.pos.x - carrier.pos.x, def.pos.z - carrier.pos.z);
  const steer = computeCreativeCarrierSteering(carrier, state, rt, def, defDist);
  assert.ok(
    steer.angle < -0.15,
    `Strong carrier should roll-turn away (-Z) from unbalanced +Z defender, got angle=${steer.angle.toFixed(2)}`
  );
  assert.ok(steer.speedScale >= 0.95, `Roll-turn exit should accelerate (got speedScale=${steer.speedScale})`);

  // 2) Loose-ball claimant contesting a close rival activates LOOSE_BALL_SCREEN
  state.ball.ownerId = null;
  state.ball.pos.x = 4.0;
  state.ball.pos.y = BALL_RADIUS;
  state.ball.pos.z = 0.0;
  state.ball.vel.x = 0;
  state.ball.vel.z = 0;
  carrier.pos.x = 3.6;
  carrier.pos.z = 0.0;
  carrier.tacticalIntent = TacticalIntent.PRESS_BALL;
  carrier.pelvisYaw = 0;
  def.pos.x = 4.4;
  def.pos.z = 0.3;
  state.controlledPlayerId = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.GK)!.id;
  stepMatchEngine(state, makeIdleInput(), FIXED_DT);
  const realRt = getOrCreateRealismRuntime(state);
  assert.equal(
    realRt.armCoverMode22[getPlayerSlot(carrier)],
    ArmCoverMode.LOOSE_BALL_SCREEN,
    'Loose-ball claimant contesting a close rival should engage LOOSE_BALL_SCREEN'
  );
});

test('Loose & driven balls collide solidly with standing/moving players and never pass through bodies', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const blocker = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CB)!;
  const kicker = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.id !== blocker.id && p.id !== kicker.id) {
      p.pos.x = -42 + (i % 5) * 3;
      p.pos.z = -26 + Math.floor(i / 5) * 3;
      p.vel.x = 0;
      p.vel.z = 0;
    }
  }

  // Case A: Medium-speed loose ball (9.5 m/s) at chest height aimed straight through a facing defender
  kicker.pos = { x: -4.0, y: 0, z: 0 };
  blocker.pos = { x: 0, y: 0, z: 0 };
  blocker.vel = { x: 0, y: 0, z: 0 };
  blocker.facing = Math.PI; // facing the ball
  blocker.pelvisYaw = Math.PI;
  blocker.slideTimer = 0;
  blocker.tackleCooldown = 0;

  state.ball.ownerId = null;
  state.ball.targetReceiverId = null;
  state.ball.lastTouchPlayerId = kicker.id;
  state.ball.lastTouchTeam = kicker.team;
  state.ball.stealImmunityTimer = 0;
  state.ball.pos = { x: -1.1, y: 0.95 * PLAYER_HEIGHT_SCALE, z: 0 };
  state.ball.vel = { x: 9.5, y: 0, z: 0 };

  stepCollisionAndRigidBodyWorld(state, FIXED_DT);
  for (let step = 0; step < 12; step++) {
    stepBallPhysics(state, FIXED_DT);
    stepCollisionAndRigidBodyWorld(state, FIXED_DT);
  }
  assert.ok(
    state.ball.pos.x < 0.15 || state.ball.vel.x < 4.0,
    `9.5 m/s loose chest ball must deflect off defender torso instead of tunneling through (x=${state.ball.pos.x.toFixed(2)}, vx=${state.ball.vel.x.toFixed(2)})`
  );

  // Case B: Fast ground ball (14 m/s) aimed through standing bystander's legs/shins
  state.ball.ownerId = null;
  state.ball.targetReceiverId = kicker.id; // blocker is NOT target receiver
  state.ball.pos = { x: -1.2, y: BALL_RADIUS, z: 0 };
  state.ball.vel = { x: 14.0, y: 0, z: 0 };
  for (let step = 0; step < 10; step++) {
    stepBallPhysics(state, FIXED_DT);
    stepCollisionAndRigidBodyWorld(state, FIXED_DT);
  }
  assert.ok(
    state.ball.pos.x < 0.20 || state.ball.vel.x < 6.0,
    `14 m/s driven ground ball must deflect off bystander defender instead of passing through legs (x=${state.ball.pos.x.toFixed(2)}, vx=${state.ball.vel.x.toFixed(2)})`
  );
});

test('Moving dribbler under close defender pressure stays crisp and never drags ball backward', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const carrier = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const def = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CB)!;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.id !== carrier.id && p.id !== def.id) {
      p.pos.x = -40 + (i % 5) * 3;
      p.pos.z = -24 + Math.floor(i / 5) * 3;
    }
  }

  carrier.pos = { x: 5, y: 0, z: 0 };
  carrier.vel = { x: 3.4, y: 0, z: 0 };
  carrier.facing = 0;
  carrier.pelvisYaw = 0;
  carrier.isSprinting = false;
  carrier.trapTimer = 0;
  carrier.leftFootWorldPos = { x: 5.25, y: 0.05, z: -0.15 };
  carrier.rightFootWorldPos = { x: 5.30, y: 0.05, z: 0.15 };

  // Defender pressing closely at 1.45m on the carrier's right side (+Z)
  def.pos = { x: 5.4, y: 0, z: 1.40 };
  def.vel = { x: 2.8, y: 0, z: -0.5 };

  state.ball.ownerId = carrier.id;
  state.ball.pos = { x: 5.42, y: BALL_RADIUS, z: 0.05 };
  state.ball.vel = { x: 3.4, y: 0, z: 0 };
  syncPlayerSkillsRuntimeZeroGC(state, FIXED_DT);

  // Build up real shielding while jogging, then cut sharply to -Z (left)
  for (let f = 0; f < 10; f++) {
    updateBallCarrierShielding(carrier, state.players, FIXED_DT);
    if (f >= 4) {
      carrier.vel.x = 1.6;
      carrier.vel.z = -3.0;
      carrier.facing = Math.atan2(carrier.vel.z, carrier.vel.x);
      carrier.pelvisYaw = carrier.facing;
    }
    carrier.pos.x += carrier.vel.x * FIXED_DT;
    carrier.pos.z += carrier.vel.z * FIXED_DT;
    carrier.leftFootWorldPos.x = carrier.pos.x + Math.cos(carrier.facing) * 0.26;
    carrier.leftFootWorldPos.z = carrier.pos.z + Math.sin(carrier.facing) * 0.26;
    carrier.rightFootWorldPos.x = carrier.pos.x + Math.cos(carrier.facing) * 0.28;
    carrier.rightFootWorldPos.z = carrier.pos.z + Math.sin(carrier.facing) * 0.28;
    stepDiscreteDribbleTouchZeroGC(state, carrier, FIXED_DT);
  }

  assert.ok(carrier.shielding > 0.20, `Carrier should have active shielding under 1.45m pressure (got ${carrier.shielding.toFixed(2)})`);
  assert.ok(
    state.ball.vel.z < -1.5,
    `Dribbling cut under shielding pressure must crisply redirect ball toward -Z cut direction (ball.vel.z=${state.ball.vel.z.toFixed(2)})`
  );
  const ballLeadDot =
    (state.ball.pos.x - carrier.pos.x) * (carrier.vel.x / 3.4) +
    (state.ball.pos.z - carrier.pos.z) * (carrier.vel.z / 3.4);
  assert.ok(
    ballLeadDot > 0.05,
    `Ball must stay cleanly ahead of moving dribbler's stride rather than dragging behind (leadDot=${ballLeadDot.toFixed(3)})`
  );
});

test('Anatomically accurate directional arm covering aims behind-diagonal, side-by-side, and front-diagonal toward rival', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const player = state.players.find((p) => p.team === TeamSide.HOME && p.role !== PlayerRole.GK)!;
  const realRt = getOrCreateRealismRuntime(state);
  const slot = getPlayerSlot(player);
  player.pelvisYaw = 0; // facing +X, right side is +Z (+PI/2)
  player.shieldArmSide = 1;
  player.shielding = 0.85;
  player.pushOffTimer = 0;
  player.jostleImpulse = 0;
  player.stumbleTimer = 0;

  // 1) Rival BEHIND-RIGHT (135 deg = +2.356 rad): arm MUST reach BACKWARD (rShZ < -0.15) & OUTWARD (rShX > 0.25)
  setArmCoverIntentZeroGC(realRt, slot, ArmCoverMode.SHIELD_HIP_SEAL, 1, 0.90, 0.20, 2.356, 1.15);
  const behindPose = createZeroFullBodyPose();
  applyCollisionPushAndRecoilPoseZeroGC(player, behindPose, realRt);
  assert.ok(
    behindPose.rShZ < -0.15,
    `Rival behind-right must swing right arm BACKWARD (rShZ=${behindPose.rShZ.toFixed(2)} < -0.15)`
  );
  assert.ok(
    behindPose.rShX > 0.25 && behindPose.rShY < -0.20,
    `Rival behind-right must abduct & angle forearm outward (rShX=${behindPose.rShX.toFixed(2)}, rShY=${behindPose.rShY.toFixed(2)})`
  );

  // 2) Rival FRONT-RIGHT (38 deg = +0.66 rad): arm MUST flex FORWARD (rShZ > 0.25)
  setArmCoverIntentZeroGC(realRt, slot, ArmCoverMode.SHIELD_HIP_SEAL, 1, 0.90, 0.20, 0.66, 1.15);
  const frontPose = createZeroFullBodyPose();
  applyCollisionPushAndRecoilPoseZeroGC(player, frontPose, realRt);
  assert.ok(
    frontPose.rShZ > 0.25,
    `Rival front-right must flex right arm FORWARD (rShZ=${frontPose.rShZ.toFixed(2)} > 0.25)`
  );

  // 3) Closer rival (0.75m) bends elbow tighter than farther rival (1.28m) to prevent clipping through chest
  setArmCoverIntentZeroGC(realRt, slot, ArmCoverMode.SHIELD_HIP_SEAL, 1, 0.90, 0.20, Math.PI / 2, 0.75);
  const closePose = createZeroFullBodyPose();
  applyCollisionPushAndRecoilPoseZeroGC(player, closePose, realRt);
  setArmCoverIntentZeroGC(realRt, slot, ArmCoverMode.SHIELD_HIP_SEAL, 1, 0.90, 0.20, Math.PI / 2, 1.28);
  const farPose = createZeroFullBodyPose();
  applyCollisionPushAndRecoilPoseZeroGC(player, farPose, realRt);
  assert.ok(
    closePose.rElbZ > farPose.rElbZ + 0.12,
    `Close rival must tuck elbow tighter (${closePose.rElbZ.toFixed(2)}) than farther rival (${farPose.rElbZ.toFixed(2)})`
  );
});

test('Rigid body maintains tight flush shoulder separation without co-moving vibration or infinite-mass standing walls', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const a = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const b = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CB)!;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.id !== a.id && p.id !== b.id) {
      p.pos.x = -44 + (i % 5) * 3;
      p.pos.z = -26 + Math.floor(i / 5) * 3;
    }
  }

  // 1) Co-moving shoulder-to-shoulder contact: tight separation (no 25cm invisible gap) and zero artificial pop-apart bounce!
  a.pos = { x: 0, y: 0, z: 0 };
  a.vel = { x: 5.0, y: 0, z: 0 };
  a.pelvisYaw = 0;
  b.pos = { x: 0, y: 0, z: PLAYER_RADIUS * 1.98 }; // tiny ~1.8cm overlap
  b.vel = { x: 5.0, y: 0, z: 0 };
  b.pelvisYaw = 0;
  syncPlayerSkillsRuntimeZeroGC(state, FIXED_DT);
  stepCollisionAndRigidBodyWorld(state, FIXED_DT);
  const sepCoMove = Math.hypot(b.pos.x - a.pos.x, b.pos.z - a.pos.z);
  assert.ok(
    sepCoMove >= PLAYER_RADIUS * 2.0 * 0.99 && sepCoMove <= PLAYER_RADIUS * 2.08,
    `Shoulder-to-shoulder separation must be tight and flush without forcefield gap (sep=${sepCoMove.toFixed(3)}m)`
  );
  assert.ok(
    Math.abs(b.vel.z - a.vel.z) < 0.25,
    `Co-moving shoulder contact must not artificially bounce players apart (dvZ=${Math.abs(b.vel.z - a.vel.z).toFixed(3)})`
  );

  // 2) Running player bumping a braced standing player transfers realistic finite momentum to BOTH bodies (no concrete wall)
  a.pos = { x: 0, y: 0, z: 0 };
  a.vel = { x: 4.5, y: 0, z: 0 };
  a.pelvisYaw = 0;
  b.pos = { x: PLAYER_RADIUS * 1.88, y: 0, z: 0 };
  b.vel = { x: 0, y: 0, z: 0 };
  b.pelvisYaw = Math.PI;
  stepCollisionAndRigidBodyWorld(state, FIXED_DT);
  assert.ok(
    b.vel.x > 0.35 && a.vel.x < 4.0,
    `Braced standing player must absorb realistic finite momentum instead of acting like an immovable concrete wall (a.vx=${a.vel.x.toFixed(2)}, b.vx=${b.vel.x.toFixed(2)})`
  );
});

test('AI pre-reception planner anticipates incoming pass and pre-plans next action & open-hip yaw before arrival', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const rt = getOrCreateRuntime(state);
  const receiver = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;
  const runner = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const presser = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CM)!;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.id !== receiver.id && p.id !== runner.id && p.id !== presser.id) {
      p.pos.x = p.team === TeamSide.HOME ? -42 : 44;
      p.pos.z = -24 + (i % 5) * 4;
      p.vel = { x: 0, y: 0, z: 0 };
    }
  }

  // Incoming pass from behind/side to receiver; presser closing within 2.9m, open runner surging ahead
  receiver.pos = { x: 4, y: 0, z: 0 };
  receiver.vel = { x: 0, y: 0, z: 0 };
  receiver.pelvisYaw = Math.PI;
  receiver.facing = Math.PI;
  runner.pos = { x: 18, y: 0, z: -6 };
  runner.vel = { x: 5.5, y: 0, z: 0 };
  presser.pos = { x: 6.2, y: 0, z: 1.6 };
  presser.vel = { x: -1.5, y: 0, z: -0.5 };

  state.ball.ownerId = null;
  state.ball.targetReceiverId = receiver.id;
  state.ball.lastTouchTeam = TeamSide.HOME;
  state.ball.pos = { x: -3.5, y: BALL_RADIUS, z: 0 };
  state.ball.vel = { x: 12.0, y: 0, z: 0 };

  const plan = planPreReceptionActionZeroGC(receiver, state, rt, 4, 0, 0.55);
  const slot = getPlayerSlot(receiver);
  assert.ok(
    plan === PreReceptionPlan.ONE_TOUCH_PASS || plan === PreReceptionPlan.TURN_INTO_SPACE,
    `Pressured receiver with open runner must pre-plan ONE_TOUCH_PASS or TURN_INTO_SPACE (got ${plan})`
  );
  assert.ok(
    rt.prePlanTimer22[slot] > 0.4 && Number.isFinite(rt.prePlanYaw22[slot]),
    `Pre-reception plan timer & yaw must be populated before ball arrival`
  );
  assert.ok(receiver.scanTimer > 0.1, `Receiver must scan pitch while ball is approaching`);
});

test('Open-space carrier uses smart tempo variety (composed slow stalk / diagonal probe) and activates off-ball runners', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const rt = getOrCreateRuntime(state);
  const carrier = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;
  const farDef = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CB)!;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.id === carrier.id) continue;
    if (p.team === TeamSide.AWAY) {
      p.pos.x = 34 + (i % 3) * 3;
      p.pos.z = -12 + (i % 5) * 6;
    } else {
      p.pos.x = 8 + (i % 4) * 4;
      p.pos.z = -18 + (i % 5) * 8;
    }
    p.vel = { x: 0, y: 0, z: 0 };
  }

  carrier.pos = { x: -4, y: 0, z: 2 };
  carrier.vel = { x: 2.5, y: 0, z: 0 };
  carrier.pelvisYaw = 0;
  carrier.facing = 0;
  farDef.pos = { x: 20, y: 0, z: 2 };
  state.ball.ownerId = carrier.id;
  state.ball.pos = { x: -3.5, y: BALL_RADIUS, z: 2 };

  let sawSlowStalkOrProbe = false;
  let sawMultipleModes = new Set<number>();
  const slot = getPlayerSlot(carrier);
  for (let b = 0; b < 14; b++) {
    state.stats.halfClockSeconds = 10 + b * 1.35;
    rt.spaceTempoTimer22[slot] = 0;
    const steer = computeCreativeCarrierSteering(carrier, state, rt, farDef, 24.0);
    sawMultipleModes.add(rt.spaceTempoMode22[slot]);
    if (
      (rt.spaceTempoMode22[slot] === SpaceTempoMode.STALK_WAIT_RUNNERS ||
        rt.spaceTempoMode22[slot] === SpaceTempoMode.DIAGONAL_PROBE) &&
      steer.speedScale <= 0.78 &&
      !steer.wantSprint
    ) {
      sawSlowStalkOrProbe = true;
    }
  }
  assert.ok(
    sawSlowStalkOrProbe,
    `Carrier in wide open space must sometimes choose composed slower stalking or diagonal probing instead of always flat-out sprinting`
  );
  assert.ok(
    sawMultipleModes.size >= 2,
    `Open-space carrier must display genuine tactical tempo variety across situations (modes=${sawMultipleModes.size})`
  );
});

test('Actively tracking player cleanly traps a mid-height bouncing loose ball instead of random torso ricochet', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  state.aiAutoPlayActive = true;
  const tracker = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.id !== tracker.id) {
      p.pos.x = -46 + (i % 5) * 2.5;
      p.pos.z = -28 + Math.floor(i / 5) * 3;
      p.vel = { x: 0, y: 0, z: 0 };
    }
  }

  // Player actively tracking & facing an incoming bouncing loose ball at waist/thigh height (y=0.82m, rising vy=2.2)
  tracker.pos = { x: 0, y: 0, z: 0 };
  tracker.vel = { x: 2.2, y: 0, z: 0 };
  tracker.facing = 0;
  tracker.pelvisYaw = 0;
  tracker.tacticalIntent = TacticalIntent.PRESS_BALL;
  tracker.tackleCooldown = 0;
  tracker.slideTimer = 0;

  state.ball.ownerId = null;
  state.ball.targetReceiverId = null;
  state.ball.lastTouchTeam = TeamSide.AWAY;
  state.ball.lastTouchPlayerId = null;
  state.ball.stealImmunityTimer = 0;
  state.ball.pos = { x: 1.55, y: 0.82, z: 0 };
  state.ball.vel = { x: -6.5, y: 2.2, z: 0 };

  let controlled = false;
  let capturedVy = 99;
  for (let t = 0; t < 120; t++) {
    stepMatchEngine(state, makeIdleInput(), FIXED_DT);
    if (state.ball.ownerId === tracker.id) {
      controlled = true;
      capturedVy = state.ball.vel.y;
      break;
    }
  }
  assert.ok(
    controlled,
    `Actively tracking player must cleanly control incoming bouncing loose ball instead of letting it ricochet randomly off their body (owner=${state.ball.ownerId}, ballX=${state.ball.pos.x.toFixed(2)}, ballVx=${state.ball.vel.x.toFixed(2)})`
  );
  assert.ok(
    capturedVy <= 0.6,
    `Trapped bouncing ball must have vertical bounce cleanly cushioned down onto turf (vy=${capturedVy.toFixed(2)})`
  );
});

test('Upgraded kick kinematics produce natural contralateral 3D balance-arm sweep without T-pose or NaNs', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const striker = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const ui10Rt = createUi10VisualDynamicsRuntimeSoA();
  const realRt = getOrCreateRealismRuntime(state);
  const slot = getPlayerSlot(striker);

  striker.animAction = PlayerAnimAction.SHOOT;
  striker.animDuration = 0.42;
  striker.animTimer = 0.38;
  ui10Rt.strikes.strikeFootSign22[slot] = 1; // right-foot shot -> left arm is contralateral balance arm
  ui10Rt.strikes.strikeArchetype22[slot] = DynamicStrikeArchetype.DRIVEN_INSTEP_LACES;

  const earlyPose = createZeroFullBodyPose();
  const latePose = createZeroFullBodyPose();
  computeBilateralStrikePoseZeroGC(striker, ui10Rt, 0.08, 0.5, 0, earlyPose, realRt);
  computeBilateralStrikePoseZeroGC(striker, ui10Rt, 0.62, 0.5, 0, latePose, realRt);

  assert.ok(
    earlyPose.lShZ > 0.35 && latePose.lShZ < -0.15,
    `Contralateral balance arm must sweep dynamically from forward windup (${earlyPose.lShZ.toFixed(2)}) to pulled-back follow-through (${latePose.lShZ.toFixed(2)})`
  );
  assert.ok(
    Math.abs(earlyPose.lShX) <= 0.78 && Math.abs(latePose.lShX) <= 0.78,
    `Kick balance arm abduction must stay within natural athletic bounds (early=${earlyPose.lShX.toFixed(2)}, late=${latePose.lShX.toFixed(2)})`
  );
  assert.ok(
    Math.abs(latePose.lShY - earlyPose.lShY) > 0.12 && Number.isFinite(latePose.lClavY),
    `3D humeral yaw & clavicle counterbalance must rotate smoothly across strike follow-through`
  );
});

test('Nearby alert defender reaches across and intercepts/deflects a passing ball rolling 0.65m past their side', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  state.aiAutoPlayActive = true;
  const defender = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CM)!;
  const passer = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;
  const receiver = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.id !== defender.id && p.id !== passer.id && p.id !== receiver.id) {
      p.pos.x = -48 + (i % 6) * 2.4;
      p.pos.z = -30 + Math.floor(i / 6) * 3.0;
      p.vel = { x: 0, y: 0, z: 0 };
    }
  }

  passer.pos = { x: -6.0, y: 0, z: 0 };
  passer.vel = { x: 0, y: 0, z: 0 };
  passer.facing = 0;
  receiver.pos = { x: 14.0, y: 0, z: 0 };
  receiver.vel = { x: 0, y: 0, z: 0 };
  receiver.facing = Math.PI;

  // Defender alertly positioned 0.68m laterally beside the pass lane — must step across and reach/contact the ball
  defender.pos = { x: 2.2, y: 0, z: 0.68 };
  defender.vel = { x: -0.6, y: 0, z: -0.8 };
  defender.facing = Math.PI;
  defender.pelvisYaw = Math.PI;
  defender.tacticalIntent = TacticalIntent.CUT_PASS_LANE;
  defender.tackleCooldown = 0;
  defender.slideTimer = 0;

  state.ball.ownerId = null;
  state.ball.lastTouchTeam = TeamSide.HOME;
  state.ball.lastTouchPlayerId = passer.id;
  state.ball.targetReceiverId = null;
  state.ball.stealImmunityTimer = 0;
  state.ball.pos = { x: 1.2, y: BALL_RADIUS, z: 0 };
  state.ball.vel = { x: 6.0, y: 0, z: 0 };

  let defenderTouchedOrIntercepted = false;
  for (let t = 0; t < 110; t++) {
    stepMatchEngine(state, makeIdleInput(), FIXED_DT);
    if (
      state.ball.ownerId === defender.id ||
      state.ball.lastTouchPlayerId === defender.id ||
      (state.ball.lastTouchTeam as TeamSide) === TeamSide.AWAY
    ) {
      defenderTouchedOrIntercepted = true;
      break;
    }
  }
  assert.ok(
    defenderTouchedOrIntercepted,
    `Alert nearby defender must actively reach/lunge and contact passing ball rolling 0.68m beside them (owner=${state.ball.ownerId}, lastTeam=${state.ball.lastTouchTeam}, ballX=${state.ball.pos.x.toFixed(2)})`
  );
});

test('3x AI pre-reception breaks sprinting presser momentum & open-space tempo includes surge and patient stalking', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const receiver = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;
  const presser = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CM)!;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.id !== receiver.id && p.id !== presser.id) {
      p.pos.x = -46 + (i % 5) * 2.4;
      p.pos.z = -28 + Math.floor(i / 5) * 3.0;
      p.vel = { x: 0, y: 0, z: 0 };
    }
  }

  receiver.pos = { x: 2, y: 0, z: 0 };
  receiver.vel = { x: 0.4, y: 0, z: 0 };
  receiver.facing = Math.PI;
  receiver.pelvisYaw = Math.PI;

  // Presser charging aggressively from (+x, -z) toward receiver — wrong-foot turn must exploit space opposite presser velocity
  presser.pos = { x: 4.5, y: 0, z: -1.4 };
  presser.vel = { x: -5.4, y: 0, z: 3.1 };
  presser.facing = Math.atan2(3.1, -5.4);

  state.ball.ownerId = null;
  state.ball.lastTouchTeam = TeamSide.HOME;
  state.ball.targetReceiverId = receiver.id;
  state.ball.pos = { x: -4.5, y: BALL_RADIUS, z: 0 };
  state.ball.vel = { x: 11.5, y: 0, z: 0 };

  const rt = getOrCreateRuntime(state);
  const slot = getPlayerSlot(receiver);
  planPreReceptionActionZeroGC(receiver, state, rt, receiver.pos.x, receiver.pos.z, 0.55);

  const plan = rt.prePlanAction22[slot];
  assert.ok(
    plan === PreReceptionPlan.TURN_INTO_SPACE || plan === PreReceptionPlan.SHIELD_AND_ROLL,
    `Receiver facing charging presser must pre-plan a momentum-breaking turn or shield-roll (got=${plan})`
  );

  // Verify open-space carrier tempo variety includes STALK_WAIT_RUNNERS / DIAGONAL_PROBE / TEMPO_ACCELERATE_SURGE
  const carrier = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG)!;
  carrier.pos = { x: -6, y: 0, z: -12 };
  carrier.vel = { x: 2.2, y: 0, z: 0 };
  carrier.facing = 0;
  carrier.pelvisYaw = 0;
  presser.pos = { x: 20, y: 0, z: 12 };
  presser.vel = { x: 0, y: 0, z: 0 };
  const cSlot = getPlayerSlot(carrier);
  const modes = new Set<number>();
  for (let i = 0; i < 40; i++) {
    state.clockSec = 10 + i * 2.1;
    rt.spaceTempoTimer22[cSlot] = 0;
    computeCreativeCarrierSteering(carrier, state, rt, presser, 32.0);
    modes.add(rt.spaceTempoMode22[cSlot]);
  }
  assert.ok(
    modes.size >= 3 || modes.has(SpaceTempoMode.TEMPO_ACCELERATE_SURGE),
    `3x open-space tempo planner must produce rich multi-mode variety (observed=${Array.from(modes).join(',')})`
  );
});

test('Bouncing ball trapped at thigh/raised-foot height dead-drops onto turf with zero secondary bounce-up spike', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  state.aiAutoPlayActive = true;
  const receiver = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.id !== receiver.id) {
      p.pos.x = -46 + (i % 5) * 2.4;
      p.pos.z = -28 + Math.floor(i / 5) * 3.0;
      p.vel = { x: 0, y: 0, z: 0 };
    }
  }

  receiver.pos = { x: 0, y: 0, z: 0 };
  receiver.vel = { x: 0.8, y: 0, z: 0 };
  receiver.facing = 0;
  receiver.pelvisYaw = 0;
  receiver.tacticalIntent = TacticalIntent.PRESS_BALL;

  // Bouncing ball arriving at thigh/knee height (~0.74m) while falling
  state.ball.ownerId = null;
  state.ball.targetReceiverId = receiver.id;
  state.ball.lastTouchTeam = TeamSide.HOME;
  state.ball.stealImmunityTimer = 0;
  state.ball.pos = { x: 1.15, y: 0.74, z: 0 };
  state.ball.vel = { x: -5.2, y: -1.4, z: 0 };

  let ownedFrame = -1;
  let maxReboundVyAfterTouchdown = 0;
  let touchedGrass = false;
  for (let t = 0; t < 90; t++) {
    stepMatchEngine(state, makeIdleInput(), FIXED_DT);
    if (ownedFrame < 0 && state.ball.ownerId === receiver.id) {
      ownedFrame = t;
    }
    if (ownedFrame >= 0 && state.ball.ownerId === receiver.id) {
      if (state.ball.pos.y <= BALL_RADIUS + 0.03) {
        touchedGrass = true;
      }
      if (touchedGrass && state.ball.vel.y > maxReboundVyAfterTouchdown) {
        maxReboundVyAfterTouchdown = state.ball.vel.y;
      }
    }
  }
  assert.ok(ownedFrame >= 0, `Receiver must cleanly trap mid-height bouncing ball`);
  assert.ok(touchedGrass, `Trapped bouncing ball must descend cleanly onto the grass`);
  assert.ok(
    maxReboundVyAfterTouchdown <= 0.18,
    `Trapped bouncing ball must settle dead on turf without secondary bounce-up spike (maxReboundVy=${maxReboundVyAfterTouchdown.toFixed(2)})`
  );
});

test('3x Proximal-to-distal kick kinematics lag knee flexion early then snap explosively at impact', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const striker = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const ui10Rt = createUi10VisualDynamicsRuntimeSoA();
  const realRt = getOrCreateRealismRuntime(state);
  const slot = getPlayerSlot(striker);

  striker.animAction = PlayerAnimAction.SHOOT;
  striker.animDuration = 0.42;
  striker.animTimer = 0.36;
  ui10Rt.strikes.strikeFootSign22[slot] = 1;
  ui10Rt.strikes.strikeArchetype22[slot] = DynamicStrikeArchetype.DRIVEN_INSTEP_LACES;

  const cockPose = createZeroFullBodyPose();
  const impactPose = createZeroFullBodyPose();
  computeBilateralStrikePoseZeroGC(striker, ui10Rt, 0.07, 0.5, 0, cockPose, realRt);
  computeBilateralStrikePoseZeroGC(striker, ui10Rt, 0.31, 0.5, 0, impactPose, realRt);

  // Proximal-to-distal whip: knee is deeply flexed/cocked during initial hip pull (p=0.07), then snaps near straight at impact (p=0.31)
  assert.ok(
    cockPose.rightLeg.kneeZ < -0.45 && impactPose.rightLeg.kneeZ > -0.16,
    `Instep drive must exhibit proximal-to-distal knee cock (${cockPose.rightLeg.kneeZ.toFixed(2)}) -> explosive knee snap (${impactPose.rightLeg.kneeZ.toFixed(2)})`
  );
  assert.ok(
    impactPose.rightLeg.hipZ > cockPose.rightLeg.hipZ + 0.55 && impactPose.rightLeg.ankleZ <= -0.45,
    `Strike leg must drive thigh forward into locked plantarflexed ankle at impact (hip=${impactPose.rightLeg.hipZ.toFixed(2)}, ankle=${impactPose.rightLeg.ankleZ.toFixed(2)})`
  );
});


test('AI pre-reception planner anticipates incoming pass and pre-plans next action & open-hip yaw before arrival', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const rt = getOrCreateRuntime(state);
  const receiver = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;
  const runner = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const presser = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CM)!;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.id !== receiver.id && p.id !== runner.id && p.id !== presser.id) {
      p.pos.x = p.team === TeamSide.HOME ? -42 : 44;
      p.pos.z = -24 + (i % 5) * 4;
      p.vel = { x: 0, y: 0, z: 0 };
    }
  }

  // Incoming pass from behind/side to receiver; presser closing within 2.9m, open runner surging ahead
  receiver.pos = { x: 4, y: 0, z: 0 };
  receiver.vel = { x: 0, y: 0, z: 0 };
  receiver.pelvisYaw = Math.PI;
  receiver.facing = Math.PI;
  runner.pos = { x: 18, y: 0, z: -6 };
  runner.vel = { x: 5.5, y: 0, z: 0 };
  presser.pos = { x: 6.2, y: 0, z: 1.6 };
  presser.vel = { x: -1.5, y: 0, z: -0.5 };

  state.ball.ownerId = null;
  state.ball.targetReceiverId = receiver.id;
  state.ball.lastTouchTeam = TeamSide.HOME;
  state.ball.pos = { x: -3.5, y: BALL_RADIUS, z: 0 };
  state.ball.vel = { x: 12.0, y: 0, z: 0 };

  const plan = planPreReceptionActionZeroGC(receiver, state, rt, 4, 0, 0.55);
  const slot = getPlayerSlot(receiver);
  assert.ok(
    plan === PreReceptionPlan.ONE_TOUCH_PASS || plan === PreReceptionPlan.TURN_INTO_SPACE,
    `Pressured receiver with open runner must pre-plan ONE_TOUCH_PASS or TURN_INTO_SPACE (got ${plan})`
  );
  assert.ok(
    rt.prePlanTimer22[slot] > 0.4 && Number.isFinite(rt.prePlanYaw22[slot]),
    `Pre-reception plan timer & yaw must be populated before ball arrival`
  );
  assert.ok(receiver.scanTimer > 0.1, `Receiver must scan pitch while ball is approaching`);
});

test('Open-space carrier uses smart tempo variety (composed slow stalk / diagonal probe) and activates off-ball runners', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  const rt = getOrCreateRuntime(state);
  const carrier = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;
  const farDef = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CB)!;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.id === carrier.id) continue;
    if (p.team === TeamSide.AWAY) {
      p.pos.x = 34 + (i % 3) * 3;
      p.pos.z = -12 + (i % 5) * 6;
    } else {
      p.pos.x = 8 + (i % 4) * 4;
      p.pos.z = -18 + (i % 5) * 8;
    }
    p.vel = { x: 0, y: 0, z: 0 };
  }

  carrier.pos = { x: -4, y: 0, z: 2 };
  carrier.vel = { x: 2.5, y: 0, z: 0 };
  carrier.pelvisYaw = 0;
  carrier.facing = 0;
  farDef.pos = { x: 20, y: 0, z: 2 };
  state.ball.ownerId = carrier.id;
  state.ball.pos = { x: -3.5, y: BALL_RADIUS, z: 2 };

  let sawSlowStalkOrProbe = false;
  let sawMultipleModes = new Set<number>();
  const slot = getPlayerSlot(carrier);
  for (let b = 0; b < 14; b++) {
    state.stats.halfClockSeconds = 10 + b * 1.35;
    rt.spaceTempoTimer22[slot] = 0;
    const steer = computeCreativeCarrierSteering(carrier, state, rt, farDef, 24.0);
    sawMultipleModes.add(rt.spaceTempoMode22[slot]);
    if (
      (rt.spaceTempoMode22[slot] === SpaceTempoMode.STALK_WAIT_RUNNERS ||
        rt.spaceTempoMode22[slot] === SpaceTempoMode.DIAGONAL_PROBE) &&
      steer.speedScale <= 0.78 &&
      !steer.wantSprint
    ) {
      sawSlowStalkOrProbe = true;
    }
  }
  assert.ok(
    sawSlowStalkOrProbe,
    `Carrier in wide open space must sometimes choose composed slower stalking or diagonal probing instead of always flat-out sprinting`
  );
  assert.ok(
    sawMultipleModes.size >= 2,
    `Open-space carrier must display genuine tactical tempo variety across situations (modes=${sawMultipleModes.size})`
  );
});

test('Actively tracking player cleanly traps a mid-height bouncing loose ball instead of random torso ricochet', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  state.aiAutoPlayActive = true;
  const tracker = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.id !== tracker.id) {
      p.pos.x = -46 + (i % 5) * 2.5;
      p.pos.z = -28 + Math.floor(i / 5) * 3;
      p.vel = { x: 0, y: 0, z: 0 };
    }
  }

  // Player actively tracking & facing an incoming bouncing loose ball at waist/thigh height (y=0.82m, rising vy=2.2)
  tracker.pos = { x: 0, y: 0, z: 0 };
  tracker.vel = { x: 2.2, y: 0, z: 0 };
  tracker.facing = 0;
  tracker.pelvisYaw = 0;
  tracker.tacticalIntent = TacticalIntent.PRESS_BALL;
  tracker.tackleCooldown = 0;
  tracker.slideTimer = 0;

  state.ball.ownerId = null;
  state.ball.targetReceiverId = null;
  state.ball.lastTouchTeam = TeamSide.AWAY;
  state.ball.lastTouchPlayerId = null;
  state.ball.stealImmunityTimer = 0;
  state.ball.pos = { x: 1.55, y: 0.82, z: 0 };
  state.ball.vel = { x: -6.5, y: 2.2, z: 0 };

  let controlled = false;
  let capturedVy = 99;
  for (let t = 0; t < 120; t++) {
    stepMatchEngine(state, makeIdleInput(), FIXED_DT);
    if (state.ball.ownerId === tracker.id) {
      controlled = true;
      capturedVy = state.ball.vel.y;
      break;
    }
  }
  assert.ok(
    controlled,
    `Actively tracking player must cleanly control incoming bouncing loose ball instead of letting it ricochet randomly off their body (owner=${state.ball.ownerId}, ballX=${state.ball.pos.x.toFixed(2)}, ballVx=${state.ball.vel.x.toFixed(2)})`
  );
  assert.ok(
    capturedVy <= 0.6,
    `Trapped bouncing ball must have vertical bounce cleanly cushioned down onto turf (vy=${capturedVy.toFixed(2)})`
  );
});

test('Upgraded kick kinematics produce natural contralateral 3D balance-arm sweep without T-pose or NaNs', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const striker = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const ui10Rt = createUi10VisualDynamicsRuntimeSoA();
  const realRt = getOrCreateRealismRuntime(state);
  const slot = getPlayerSlot(striker);

  striker.animAction = PlayerAnimAction.SHOOT;
  striker.animDuration = 0.42;
  striker.animTimer = 0.38;
  ui10Rt.strikes.strikeFootSign22[slot] = 1; // right-foot shot -> left arm is contralateral balance arm
  ui10Rt.strikes.strikeArchetype22[slot] = DynamicStrikeArchetype.DRIVEN_INSTEP_LACES;

  const earlyPose = createZeroFullBodyPose();
  const latePose = createZeroFullBodyPose();
  computeBilateralStrikePoseZeroGC(striker, ui10Rt, 0.08, 0.5, 0, earlyPose, realRt);
  computeBilateralStrikePoseZeroGC(striker, ui10Rt, 0.62, 0.5, 0, latePose, realRt);

  assert.ok(
    earlyPose.lShZ > 0.35 && latePose.lShZ < -0.15,
    `Contralateral balance arm must sweep dynamically from forward windup (${earlyPose.lShZ.toFixed(2)}) to pulled-back follow-through (${latePose.lShZ.toFixed(2)})`
  );
  assert.ok(
    Math.abs(earlyPose.lShX) <= 0.78 && Math.abs(latePose.lShX) <= 0.78,
    `Kick balance arm abduction must stay within natural athletic bounds (early=${earlyPose.lShX.toFixed(2)}, late=${latePose.lShX.toFixed(2)})`
  );
  assert.ok(
    Math.abs(latePose.lShY - earlyPose.lShY) > 0.12 && Number.isFinite(latePose.lClavY),
    `3D humeral yaw & clavicle counterbalance must rotate smoothly across strike follow-through`
  );
});



