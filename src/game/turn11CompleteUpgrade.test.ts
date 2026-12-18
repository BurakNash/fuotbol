import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { stepAIBrain } from './ai/brain';
import { evaluateCreativeCarrierAction } from './ai/creativity';
import { getOrCreateRuntime } from './ai/types';
import {
  computeArchetypeBiomechanicalStats,
  stepForceDrivenPlayerLocomotion,
} from './biomechanics';
import {
  AIRBORNE_BALL_SPEED_BOOST,
  BALL_EFFECTIVE_VISUAL_RADIUS,
  BALL_RADIUS,
  BALL_SPEED_SCALE,
  BALL_VISUAL_SCALE,
  COLLISION_MAX_BRACED_MASS_MULT,
  FORMATION_433,
  GAME_PACE_SCALE,
  GAMEPLAY_TEMPO_SCALE,
  GOAL_DEPTH,
  GOAL_HEIGHT,
  GOAL_WIDTH,
  JOG_CRUISE_SPEED_SCALE,
  OFF_BALL_SPEED_MULTIPLIER,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PITCH_LENGTH,
  PITCH_WIDTH,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
  SPRINT_SPEED_MULTIPLIER,
  STATURE_LOCOMOTION_SCALE,
} from './constants';
import { createInitialMatchState, stepMatchEngine } from './engine';
import { resolvePlayerCollisionsMaster } from './rigidBodySolver';
import {
  getEffectiveMaxSpeed,
  performBallAction,
  selectCreativeLobTrajectoryProfile,
} from './physics';
import { ArmCoverMode, getOrCreateRealismRuntime, getPlayerSlot } from './realismRuntime';
import { hydratePlayerSkills, syncPlayerSkillsRuntimeZeroGC } from './skills';
import {
  ActionType,
  ChargeIndicatorState,
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  PlayerRole,
  TacticalIntent,
  TeamSide,
  TurfSurfacePreset,
} from './types';
import {
  createPlayerRig,
  getPlayerHairstyleSpec,
  type PlayerHairstyleCategory,
  stepUi10Phase1ADynamicsZeroGC,
  updatePlayerRig,
} from '../three/PlayerMesh';
import { getOrCreateUi10RuntimeSoA } from '../upgrades/ui10/designerCore';
import { BootColorwayPreset, KitPatternArchetype } from '../upgrades/ui10/designerTypes';
import {
  createProMatchBallMaterialsPBR,
  getProCleatTexturesPBR,
  getProKitTexturesPBR,
  getUpgradedFaceAndHairTexturesPBR,
} from '../upgrades/ui10/02A_Phase1B_AthletePbr_And_MatchBallPbr';

function ensureHeadlessCanvasStub(): void {
  if (typeof globalThis.document !== 'undefined') return;
  const makeGradient = () => ({ addColorStop: () => undefined });
  const makeCanvas = () => {
    const canvasObj: Record<string, unknown> = { width: 256, height: 256, style: {} };
    const ctxTarget: Record<string, unknown> = {
      canvas: canvasObj,
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      globalAlpha: 1,
      font: 'bold 24px sans-serif',
      textAlign: 'center',
      textBaseline: 'middle',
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
      putImageData: () => undefined,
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
    createElement: (tag: string) => (tag === 'canvas' ? makeCanvas() : { style: {} }),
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
  finesseHeld: false,
  aiAutoPlay: true,
};

const ZERO_CHARGE: ChargeIndicatorState = {
  activeAction: null,
  power: 0,
  lockedPower: 0,
  flashTimer: 0,
};

test('1. Strict Speed & Size Locks + Exact +20% Sprint, +10% Acceleration, and +7% Ball Visual Scale', () => {
  // Strictly locked speed & tempo constants (0.0% change)
  assert.equal(GAMEPLAY_TEMPO_SCALE, 0.7868875);
  assert.equal(BALL_SPEED_SCALE, 0.92);
  assert.equal(AIRBORNE_BALL_SPEED_BOOST, 1.20);
  assert.equal(OFF_BALL_SPEED_MULTIPLIER, 1.12);
  assert.equal(JOG_CRUISE_SPEED_SCALE, 0.505);
  assert.equal(GAME_PACE_SCALE, 0.85);
  assert.equal(STATURE_LOCOMOTION_SCALE, 0.98);
  assert.equal(FORMATION_433.length, 11);

  // Strictly locked pitch, goal, player & SI physics ball sizes (0.0% change)
  assert.equal(PITCH_LENGTH, 171.376128);
  assert.equal(PITCH_WIDTH, 100.5312);
  assert.equal(GOAL_WIDTH, 13.725);
  assert.equal(GOAL_HEIGHT, 4.575);
  assert.equal(GOAL_DEPTH, 3.75);
  assert.equal(PLAYER_HEIGHT_SCALE, 1.7625);
  assert.equal(PLAYER_WIDTH_SCALE, 1.518);
  assert.equal(BALL_RADIUS, 0.11);

  // Exact +20% sprint speed (3.105 * 1.20 = 3.726) and +7% ball visual size (1.58967 * 1.07)
  assert.equal(SPRINT_SPEED_MULTIPLIER, 3.726);
  assert.ok(Math.abs(BALL_VISUAL_SCALE - 1.58967 * 1.07 * 1.15 * 0.80 * 1.07) < 1e-9);
  assert.ok(Math.abs(BALL_EFFECTIVE_VISUAL_RADIUS - BALL_RADIUS * BALL_VISUAL_SCALE) < 1e-9);

  // Verify walk/jog top speed is untouched while sprint top speed reflects 3.726 (+20%)
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  const winger = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG)!;
  winger.isSprinting = false;
  const jogSpeed = getEffectiveMaxSpeed(winger, false);
  winger.isSprinting = true;
  const sprintSpeed = getEffectiveMaxSpeed(winger, false);
  assert.ok(
    sprintSpeed > jogSpeed * 6.0,
    `Sprint top speed (${sprintSpeed.toFixed(2)} m/s) must cleanly reflect +20% sprint multiplier over jog (${jogSpeed.toFixed(2)} m/s)`
  );

  // Verify +10% sprint peak propulsion force (1.15 * 1.10 = 1.265x baseline force envelope)
  const bio = computeArchetypeBiomechanicalStats(78, 1.82, 4.3, 0.82, 85, 80, 86);
  assert.ok(
    bio.peakDriveForceN >= 1045,
    `Sprint peakDriveForceN must reflect +10% acceleration boost (got ${bio.peakDriveForceN} N)`
  );

  // Verify crisp non-sprint launch acceleration from rest without exceeding steady-state jog speed
  winger.isSprinting = false;
  winger.vel = { x: 0, y: 0, z: 0 };
  winger.pelvisYaw = 0;
  winger.facing = 0;
  for (let i = 0; i < 12; i++) {
    stepForceDrivenPlayerLocomotion(winger, 1, 0, jogSpeed, 0, 1 / 60);
  }
  const launchJogV = Math.hypot(winger.vel.x, winger.vel.z);
  assert.ok(
    launchJogV > jogSpeed * 0.55 && launchJogV <= jogSpeed * 1.02,
    `Non-sprint launch must accelerate briskly (+10% accel) without exceeding steady-state jog ceiling (${launchJogV.toFixed(2)} vs ${jogSpeed.toFixed(2)})`
  );
});

test('2. Rigid-Body Strength Bracing & 3D Arm-Bar Shielding Physics', () => {
  assert.equal(COLLISION_MAX_BRACED_MASS_MULT, 2.85);

  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  for (let i = 0; i < state.players.length; i++) {
    state.players[i].pos = { x: -70 + i * 3.0, y: 0, z: -44 };
    state.players[i].vel = { x: 0, y: 0, z: 0 };
  }

  const powerhouse = state.players.find((p) => p.id === 'HOME_9')!;
  const lightweight = state.players.find((p) => p.id === 'AWAY_7')!;
  powerhouse.massKg = 88;
  powerhouse.strength = 0.96;
  powerhouse.skills = hydratePlayerSkills({ strength: 96, balance: 93 }, powerhouse.role);

  lightweight.massKg = 70;
  lightweight.strength = 0.65;
  lightweight.skills = hydratePlayerSkills({ strength: 58, balance: 62 }, lightweight.role);
  syncPlayerSkillsRuntimeZeroGC(state);

  powerhouse.pos = { x: 10.0, y: 0, z: 0.0 };
  lightweight.pos = { x: 10.0, y: 0, z: 0.52 };
  powerhouse.vel = { x: 5.5, y: 0, z: 2.2 };
  lightweight.vel = { x: 5.5, y: 0, z: -2.2 };
  powerhouse.facing = 0;
  powerhouse.pelvisYaw = 0;
  lightweight.facing = 0;
  lightweight.pelvisYaw = 0;
  state.ball.ownerId = powerhouse.id;
  state.ball.pos = { x: 10.35, y: BALL_RADIUS, z: -0.18 };

  for (let step = 0; step < 6; step++) {
    resolvePlayerCollisionsMaster(state, 1 / 60);
  }

  const powerDisplacementZ = Math.abs(powerhouse.pos.z - 0.0);
  const lightDisplacementZ = Math.abs(lightweight.pos.z - 0.52);
  assert.ok(
    lightDisplacementZ > powerDisplacementZ * 1.18,
    `Heavy high-strength braced carrier must displace lightweight challenger significantly more (${lightDisplacementZ.toFixed(3)}m vs ${powerDisplacementZ.toFixed(3)}m)`
  );

  const rt = getOrCreateRealismRuntime(state);
  const pSlot = getPlayerSlot(powerhouse);
  const lSlot = getPlayerSlot(lightweight);
  assert.ok(
    rt.armCoverMode22[pSlot] !== ArmCoverMode.NONE || rt.armCoverMode22[lSlot] !== ArmCoverMode.NONE,
    'Shoulder/side physical duel must engage 3D ArmCoverMode forearm/shoulder shielding'
  );
  assert.ok(
    rt.armCoverIntensity22[pSlot] > 0.05 || rt.armCoverIntensity22[lSlot] > 0.05,
    '3D arm-bar shielding intensity must activate during physical contact'
  );
});

test('3. Wider Team Lateral Spread Across Pitch With High Tactical Awareness Preserved', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 1337);
  state.phase = MatchPhase.LIVE;
  const cm = state.players.find((p) => p.id === 'HOME_6')!;
  cm.pos = { x: 4.0, y: 0, z: 0.0 };
  state.ball.ownerId = cm.id;
  state.ball.pos = { x: 4.4, y: BALL_RADIUS, z: 0.0 };

  for (let f = 0; f < 220; f++) {
    stepMatchEngine(state, AUTO_INPUT, 1 / 60);
  }

  const homeOutfield = state.players.filter((p) => p.team === TeamSide.HOME && p.role !== PlayerRole.GK);
  const awayOutfield = state.players.filter((p) => p.team === TeamSide.AWAY && p.role !== PlayerRole.GK);

  const homeMinZ = Math.min(...homeOutfield.map((p) => p.pos.z));
  const homeMaxZ = Math.max(...homeOutfield.map((p) => p.pos.z));
  const awayMinZ = Math.min(...awayOutfield.map((p) => p.pos.z));
  const awayMaxZ = Math.max(...awayOutfield.map((p) => p.pos.z));

  const homeSpanZ = homeMaxZ - homeMinZ;
  const awaySpanZ = awayMaxZ - awayMinZ;
  assert.ok(
    homeSpanZ >= 54.0,
    `Attacking team must maintain wide lateral spread across the 100.53m pitch (got ${homeSpanZ.toFixed(1)}m)`
  );
  assert.ok(
    awaySpanZ >= 44.0,
    `Defending team must maintain wide lateral coverage while compacting smartly (got ${awaySpanZ.toFixed(1)}m)`
  );

  // Verify high awareness: head scanning & nearby support options stay active despite wider spread
  const scanningCount = state.players.filter(
    (p) => p.role !== PlayerRole.GK && (Math.abs(p.headYaw) > 0.01 || p.nextHeadScanTimer >= 0)
  ).length;
  assert.ok(scanningCount >= 18, 'Outfield players must maintain active perceptual head-scanning awareness');
});

test('4 & 5 & 6. Frequent Accurate Crosses With Waiting Attackers & Defenders + Opportunity Far Through Balls + Lob/Pass Variety', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 2026);
  state.phase = MatchPhase.LIVE;
  state.activeRestart = null;
  state.aiAutoPlayActive = true;
  state.stats.halfClockSeconds = 5.0;
  const brainRt = getOrCreateRuntime(state);

  // --- A. Wide Crossing Scenario: Attackers AND Defenders wait poised inside box; winger delivers accurate cross ---
  const winger = state.players.find((p) => p.id === 'HOME_7')!;
  const striker = state.players.find((p) => p.id === 'HOME_9')!;
  const farWinger = state.players.find((p) => p.id === 'HOME_11')!;
  const cam = state.players.find((p) => p.id === 'HOME_10')!;
  const awayCb1 = state.players.find((p) => p.id === 'AWAY_4')!;
  const awayCb2 = state.players.find((p) => p.id === 'AWAY_5')!;
  const awayDm = state.players.find((p) => p.id === 'AWAY_6')!;
  const awayFb = state.players.find((p) => p.id === 'AWAY_2')!;

  winger.pos = { x: PITCH_HALF_L - 22.0, y: 0, z: 33.5 };
  winger.vel = { x: 4.2, y: 0, z: 0 };
  winger.facing = 0;
  winger.pelvisYaw = 0;
  state.ball.ownerId = winger.id;
  state.ball.pos = { x: winger.pos.x + 0.35, y: BALL_RADIUS, z: winger.pos.z - 0.1 };
  state.ball.vel = { x: 0, y: 0, z: 0 };

  striker.pos = { x: PITCH_HALF_L - 14.5, y: 0, z: 1.5 };
  farWinger.pos = { x: PITCH_HALF_L - 15.5, y: 0, z: -10.5 };
  cam.pos = { x: PITCH_HALF_L - 19.5, y: 0, z: -2.0 };
  awayCb1.pos = { x: PITCH_HALF_L - 12.5, y: 0, z: 3.0 };
  awayCb2.pos = { x: PITCH_HALF_L - 13.0, y: 0, z: -6.5 };
  awayDm.pos = { x: PITCH_HALF_L - 22.0, y: 0, z: 4.0 };
  awayFb.pos = { x: PITCH_HALF_L - 18.0, y: 0, z: 27.5 };

  // Step AI brain so box attackers & defenders settle into cross-expecting positions
  for (let i = 0; i < 8; i++) {
    stepAIBrain(state, AUTO_INPUT, 0.05);
  }

  const attackersInBoxArea = state.players.filter(
    (p) =>
      p.team === TeamSide.HOME &&
      p.id !== winger.id &&
      p.role !== PlayerRole.GK &&
      p.aiTargetPos.x > PITCH_HALF_L - 28.0 &&
      Math.abs(p.aiTargetPos.z) < 22.0
  );
  const defendersInBoxArea = state.players.filter(
    (p) =>
      p.team === TeamSide.AWAY &&
      p.role !== PlayerRole.GK &&
      p.aiTargetPos.x > PITCH_HALF_L - 28.0 &&
      Math.abs(p.aiTargetPos.z) < 24.0
  );
  assert.ok(
    attackersInBoxArea.length >= 2,
    `At least 2 attackers must position/wait inside the box for crosses (got ${attackersInBoxArea.length})`
  );
  assert.ok(
    defendersInBoxArea.length >= 2,
    `At least 2 defenders must position/wait goal-side inside their box expecting crosses (got ${defendersInBoxArea.length})`
  );

  const crossDec = evaluateCreativeCarrierAction(winger, state, brainRt, 8.5, awayFb, 1 / 60);
  assert.equal(crossDec.shouldExecutePass, true, 'Wide winger with waiting box targets must trigger cross delivery');
  assert.ok(
    crossDec.action === ActionType.LOB_PASS ||
      crossDec.action === ActionType.LOW_PASS ||
      crossDec.action === ActionType.THROUGH_BALL,
    `Wide cross decision must select valid cross delivery action (got ${crossDec.action})`
  );

  // Verify cross execution lands accurately inside the prime penalty-box danger corridor
  state.ball.ownerId = winger.id;
  state.ball.pos = { x: winger.pos.x + 0.35, y: BALL_RADIUS, z: winger.pos.z - 0.1 };
  const aimCrossDx = striker.pos.x - winger.pos.x;
  const aimCrossDz = striker.pos.z - winger.pos.z;
  const aimCrossLen = Math.hypot(aimCrossDx, aimCrossDz);
  performBallAction(
    state,
    winger,
    ActionType.LOB_PASS,
    aimCrossDx / aimCrossLen,
    aimCrossDz / aimCrossLen,
    0.76
  );
  assert.ok(
    state.ball.vel.z < -8.0 && state.ball.vel.y > 3.5,
    `Whipped cross from right flank must launch accurately toward central penalty box with realistic loft (vz=${state.ball.vel.z.toFixed(2)}, vy=${state.ball.vel.y.toFixed(2)})`
  );

  // --- B. Opportunity Far Through-Ball + Hand-Raise Call + Variety ---
  const playmaker = state.players.find((p) => p.id === 'HOME_8')!;
  playmaker.pos = { x: -4.0, y: 0, z: 6.0 };
  playmaker.vel = { x: 3.0, y: 0, z: 0 };
  playmaker.facing = 0;
  playmaker.pelvisYaw = 0;
  state.ball.ownerId = playmaker.id;
  state.ball.pos = { x: playmaker.pos.x + 0.35, y: BALL_RADIUS, z: playmaker.pos.z };

  // Place defensive line around x = 22m with open channel behind for striker far deep run
  for (const opp of state.players) {
    if (opp.team === TeamSide.AWAY && opp.role !== PlayerRole.GK) {
      opp.pos = { x: 22.0, y: 0, z: (opp.index - 16) * 11.0 };
      opp.vel = { x: 0, y: 0, z: 0 };
    }
  }
  striker.pos = { x: 20.5, y: 0, z: 1.5 };
  striker.vel = { x: 7.4, y: 0, z: 0 };
  striker.isSprinting = true;
  striker.tacticalIntent = TacticalIntent.RUN_THROUGH;
  striker.callForBallTimer = 0.95;

  const nearestMidOpp = state.players.find((p) => p.id === 'AWAY_8')!;
  nearestMidOpp.pos = { x: 3.5, y: 0, z: 7.0 };

  const throughDec = evaluateCreativeCarrierAction(playmaker, state, brainRt, 7.5, nearestMidOpp, 1 / 60);
  assert.equal(throughDec.shouldExecutePass, true);
  assert.ok(
    throughDec.action === ActionType.THROUGH_BALL || throughDec.action === ActionType.LOB_PASS,
    `Far sprinting runner asking for ball behind high line must trigger progressive through/lob ball (got ${throughDec.action})`
  );
  if (throughDec.targetMate?.id === striker.id) {
    assert.ok(
      throughDec.aimX > striker.pos.x + 2.0,
      `Far opportunity through-ball must lead deep into space ahead of runner (aimX=${throughDec.aimX.toFixed(2)} vs runnerX=${striker.pos.x.toFixed(2)})`
    );
  }

  // --- C. Lob Trajectory Variety (Low Driven Lob, Medium Lob, High Lofted Lob) ---
  const lowLob = { ...selectCreativeLobTrajectoryProfile(24, 0.74, false, true, 0.15, 0.20) };
  const stdLob = { ...selectCreativeLobTrajectoryProfile(24, 0.52, false, false, 0.25, 0.55) };
  const highLob = { ...selectCreativeLobTrajectoryProfile(36, 0.34, false, false, 0.75, 0.88) };
  assert.equal(lowLob.arc, 'lower');
  assert.equal(stdLob.arc, 'standard');
  assert.equal(highLob.arc, 'higher');
  assert.ok(
    lowLob.maxArcRatio < stdLob.maxArcRatio && stdLob.maxArcRatio < highLob.maxArcRatio,
    `Lob trajectory selector must span low, standard, and high lob arcs (${lowLob.maxArcRatio.toFixed(3)} < ${stdLob.maxArcRatio.toFixed(3)} < ${highLob.maxArcRatio.toFixed(3)})`
  );
});

test('7. Kick Mechanics & Foot-to-Ball 3D Contact Alignment With +7% Bigger Match Ball', () => {
  ensureHeadlessCanvasStub();

  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  const kicker = state.players.find((p) => p.id === 'HOME_9')!;
  kicker.pos = { x: 24.0, y: 0, z: 0.0 };
  kicker.vel = { x: 2.0, y: 0, z: 0.0 };
  kicker.facing = 0;
  kicker.pelvisYaw = 0;

  const ballX = kicker.pos.x + 0.42;
  const ballZ = kicker.pos.z - 0.12;
  state.ball.ownerId = kicker.id;
  state.ball.pos = { x: ballX, y: BALL_RADIUS, z: ballZ };
  state.ball.vel = { x: 0, y: 0, z: 0 };

  performBallAction(state, kicker, ActionType.SHOOT, 1, 0, 0.82);

  const realRt = getOrCreateRealismRuntime(state);
  const slot = getPlayerSlot(kicker);
  const visBallR = BALL_RADIUS * BALL_VISUAL_SCALE;
  const renderedGroundBallCenterY = BALL_RADIUS + (visBallR - BALL_RADIUS) - 0.020;

  // Recorded 3D boot strike target Y must align with the +7% scaled rendered ball rather than buried below it
  const bootTargetY = realRt.bootTargetXYZ[slot * 3 + 1];
  assert.ok(
    bootTargetY >= renderedGroundBallCenterY - visBallR * 0.65 &&
      bootTargetY <= renderedGroundBallCenterY + visBallR * 0.55,
    `Boot strike target Y (${bootTargetY.toFixed(3)}m) must align cleanly with +7% rendered ball center (${renderedGroundBallCenterY.toFixed(3)}m, R=${visBallR.toFixed(3)}m)`
  );

  // Step 3D rig across impact window and verify kicking boot (toePivot) reaches ball cleanly while plant foot stays clear laterally
  const ui10Rt = getOrCreateUi10RuntimeSoA(state, false);
  const rig = createPlayerRig(kicker, false, 4);
  stepUi10Phase1ADynamicsZeroGC(state, ui10Rt, realRt, 1 / 60);
  for (let sub = 0; sub < 5; sub++) {
    updatePlayerRig(
      rig,
      kicker,
      { x: ballX, y: BALL_RADIUS, z: ballZ },
      false,
      ZERO_CHARGE,
      1 / 60,
      1.0 + sub / 60,
      null,
      false,
      realRt,
      ui10Rt
    );
  }
  rig.root.updateMatrixWorld(true);

  const lToeWorld = new THREE.Vector3();
  const rToeWorld = new THREE.Vector3();
  const lAnkleWorld = new THREE.Vector3();
  const rAnkleWorld = new THREE.Vector3();
  rig.leftLeg.toePivot.getWorldPosition(lToeWorld);
  rig.rightLeg.toePivot.getWorldPosition(rToeWorld);
  rig.leftLeg.anklePivot.getWorldPosition(lAnkleWorld);
  rig.rightLeg.anklePivot.getWorldPosition(rAnkleWorld);

  const dLeft = Math.min(
    Math.hypot(lToeWorld.x - ballX, lToeWorld.z - ballZ),
    Math.hypot(lAnkleWorld.x - ballX, lAnkleWorld.z - ballZ)
  );
  const dRight = Math.min(
    Math.hypot(rToeWorld.x - ballX, rToeWorld.z - ballZ),
    Math.hypot(rAnkleWorld.x - ballX, rAnkleWorld.z - ballZ)
  );
  const strikeFootDistXZ = Math.min(dLeft, dRight);
  const plantFootDistXZ = Math.max(
    Math.hypot(lAnkleWorld.x - ballX, lAnkleWorld.z - ballZ),
    Math.hypot(rAnkleWorld.x - ballX, rAnkleWorld.z - ballZ)
  );

  assert.ok(
    strikeFootDistXZ <= visBallR + 0.34,
    `Striking foot must reach the +7% visual ball cleanly at impact (distXZ=${strikeFootDistXZ.toFixed(3)}m)`
  );
  assert.ok(
    plantFootDistXZ >= visBallR + 0.05,
    `Standing plant foot must stay clear outside the +7% visual ball volume (plantDistXZ=${plantFootDistXZ.toFixed(3)}m)`
  );
});

test('8. 3D Faces, Visible Eyes, All 4 Hairstyle Categories (short/medium/long/crazy), and HD 1024/2048 PBR Textures', () => {
  ensureHeadlessCanvasStub();

  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  const seenCategories = new Set<PlayerHairstyleCategory>();
  const seenStyleIndices = new Set<number>();

  for (const player of state.players) {
    const spec = getPlayerHairstyleSpec(player);
    seenCategories.add(spec.category);
    seenStyleIndices.add(spec.styleIndex);

    const rig = createPlayerRig(player, false, 8);
    assert.equal(
      rig.headPivot.userData.eyeMeshCount,
      8,
      `Player ${player.id} must have 8 3D eye sub-meshes (bilateral sclera, colored iris, pupil, catchlight)`
    );
    assert.ok(
      rig.headPivot.userData.facePartCount >= 16,
      `Player ${player.id} must have full sculpted 3D facial anatomy (got ${rig.headPivot.userData.facePartCount} parts)`
    );
    assert.ok(
      rig.headPivot.userData.hairPartCount >= 2,
      `Player ${player.id} hairstyle (${spec.name}) must be a multi-part 3D hair assembly`
    );

    const faceGroup = rig.headPivot.getObjectByName('face3D');
    assert.ok(faceGroup, `Player ${player.id} headPivot must contain face3D group`);
    assert.ok(faceGroup.getObjectByName('eyeScleraL') && faceGroup.getObjectByName('eyeIrisR'), 'Bilateral 3D eyes must exist');
    assert.ok(faceGroup.getObjectByName('noseBridge') && faceGroup.getObjectByName('upperLip'), '3D nose and lips must exist');
  }

  // All 4 requested hairstyle categories and all 12 distinct styles appear across the 22 players
  assert.deepEqual(
    Array.from(seenCategories).sort(),
    ['crazy', 'long', 'medium', 'short'],
    'Match roster must feature short, medium, long, and crazy 3D hairstyles'
  );
  assert.equal(seenStyleIndices.size, 12, 'All 12 distinct 3D hairstyles must be represented across the 22 players');

  // Verify HD 1024x1024 player textures & Ultra-HD 2048x1024 match ball PBR textures
  const samplePlayer = state.players[9];
  const kitPbr = getProKitTexturesPBR(samplePlayer, KitPatternArchetype.JACQUARD_CHEVRON_WEAVE, 8);
  const cleatPbr = getProCleatTexturesPBR(BootColorwayPreset.SOLAR_GOLD_CARBON, 8);
  const faceHairPbr = getUpgradedFaceAndHairTexturesPBR(samplePlayer, 8);
  const ballPbr = createProMatchBallMaterialsPBR(8);

  const imgDims = (tex: THREE.Texture): { w: number; h: number } => {
    const img = tex.image as { width?: number; height?: number } | undefined;
    return { w: img?.width ?? 0, h: img?.height ?? 0 };
  };

  assert.deepEqual(imgDims(kitPbr.frontAlbedo), { w: 1024, h: 1024 });
  assert.deepEqual(imgDims(kitPbr.backAlbedo), { w: 1024, h: 1024 });
  assert.deepEqual(imgDims(kitPbr.sideAlbedo), { w: 1024, h: 1024 });
  assert.deepEqual(imgDims(kitPbr.shortsAlbedo), { w: 1024, h: 1024 });
  assert.deepEqual(imgDims(cleatPbr.upperAlbedo), { w: 1024, h: 1024 });
  assert.deepEqual(imgDims(faceHairPbr.faceAlbedo), { w: 1024, h: 1024 });
  assert.deepEqual(imgDims(faceHairPbr.hairAlbedo), { w: 1024, h: 1024 });

  assert.deepEqual(imgDims(ballPbr.albedo), { w: 2048, h: 1024 });
  assert.deepEqual(imgDims(ballPbr.roughnessMap), { w: 2048, h: 1024 });
  assert.deepEqual(imgDims(ballPbr.normalMap), { w: 2048, h: 1024 });
  assert.equal(ballPbr.albedo.colorSpace, THREE.SRGBColorSpace);

  ballPbr.dispose();
});
