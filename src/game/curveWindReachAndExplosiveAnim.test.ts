import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  BALL_RADIUS,
  BALL_SPEED_SCALE,
  BALL_VISUAL_SCALE,
  DIFFICULTY_CONFIGS,
  GAMEPLAY_TEMPO_SCALE,
  GOAL_HEIGHT,
  GOAL_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PITCH_LENGTH,
  PITCH_WIDTH,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
  SPRINT_SPEED_MULTIPLIER,
} from './constants';
import {
  ActionType,
  DifficultyLevel,
  MatchPhase,
  PlayerAnimAction,
  PlayerRole,
  TeamSide,
  TurfSurfacePreset,
} from './types';
import {
  createInitialMatchState,
  stepMatchEngine,
  stepNearbyBallCatchAndJumpLungeZeroGC,
} from './engine';
import {
  computePlayerCurveSkill01,
  computeSkillCurvedPassSpin,
} from './physics';
import { evaluateCarrierGoalOpportunityZeroGC } from './ai/attacking';
import { getHomeTacticsSnapshot, getOrCreateRuntime } from './ai/types';
import { CAMERA_ZOOM_OUT_MULT } from '../three/StadiumScene';
import { computeCurvedPassWindIntensity01 } from '../upgrades/ui10/03B_Phase2A_BallRibbon_And_DiegeticReticles';
import { createPlayerRig, updatePlayerRig } from '../three/PlayerMesh';

const NEUTRAL_INPUT = {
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

function installHeadlessCanvasStub(): () => void {
  const g = globalThis as unknown as { document?: unknown };
  const prev = g.document;
  const makeCtx = () => ({
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    globalAlpha: 1,
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    arcTo() {},
    rect() {},
    clip() {},
    ellipse() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    fill() {},
    stroke() {},
    fillText() {},
    strokeText() {},
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    setLineDash() {},
    drawImage() {},
    roundRect() {},
    measureText: () => ({ width: 20 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    }),
    putImageData() {},
  });
  g.document = {
    createElement: (tag: string) => {
      if (tag === 'canvas') {
        return {
          width: 256,
          height: 256,
          getContext: () => makeCtx(),
        };
      }
      return {};
    },
  };
  return () => {
    g.document = prev;
  };
}

test('1. Ball visual scale is 20% smaller with strictly zero speed or other size changes', () => {
  const expectedBallScale = 1.58967 * 1.07 * 1.15 * 0.80 * 1.07;
  assert.ok(
    Math.abs(BALL_VISUAL_SCALE - expectedBallScale) < 1e-9,
    `Expected BALL_VISUAL_SCALE=${expectedBallScale}, got ${BALL_VISUAL_SCALE}`
  );
  assert.equal(BALL_RADIUS, 0.11, 'SI physics radius must remain 0.11m');
  assert.equal(CAMERA_ZOOM_OUT_MULT, 1.15, 'Camera zoom-out multiplier must be exactly 1.15');
  assert.equal(GAMEPLAY_TEMPO_SCALE, 0.7868875);
  assert.equal(SPRINT_SPEED_MULTIPLIER, 3.726);
  assert.equal(BALL_SPEED_SCALE, 0.92);
  assert.equal(PLAYER_HEIGHT_SCALE, 1.7625);
  assert.equal(PLAYER_WIDTH_SCALE, 1.518);
  assert.ok(Math.abs(PITCH_LENGTH - 171.376128) < 1e-4);
  assert.ok(Math.abs(PITCH_WIDTH - 100.5312) < 1e-4);
  assert.ok(Math.abs(GOAL_WIDTH - 13.725) < 1e-4);
  assert.ok(Math.abs(GOAL_HEIGHT - 4.575) < 1e-4);
});

test('2. Post-goal camera shake bug is eliminated during scoring and goal celebration', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 1337);
  state.phase = MatchPhase.LIVE;
  state.ball.ownerId = null;
  state.ball.pos.x = PITCH_HALF_L - 0.15;
  state.ball.pos.y = 0.8;
  state.ball.pos.z = 0.2;
  state.ball.vel.x = 18.0;
  state.ball.vel.y = 0.2;
  state.ball.vel.z = 0.0;
  state.cameraTrauma = 0.22;

  let sawCelebration = false;
  for (let i = 0; i < 60; i++) {
    stepMatchEngine(state, NEUTRAL_INPUT, 1 / 60);
    if ((state.phase as MatchPhase) === MatchPhase.GOAL_CELEBRATION) {
      sawCelebration = true;
      assert.equal(
        state.cameraTrauma,
        0,
        `cameraTrauma must stay 0 during GOAL_CELEBRATION (tick ${i}, got ${state.cameraTrauma})`
      );
    }
  }
  assert.ok(sawCelebration, 'Shot across goal line should enter GOAL_CELEBRATION');
});

test('3. Cleats stay cleanly above grass turf across locomotion, kick, and 2-phase header poses', () => {
  const restore = installHeadlessCanvasStub();
  try {
    const state = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 42);
    const p = state.players.find((pl) => pl.team === TeamSide.HOME && pl.role === PlayerRole.ST)!;
    const rig = createPlayerRig(p, false);
    const ballPos = new THREE.Vector3(p.pos.x + 0.5, 0.22, p.pos.z);
    const box = new THREE.Box3();

    const scenarios: Array<{
      name: string;
      vx: number;
      sprinting: boolean;
      action: PlayerAnimAction;
      progress: number;
      jumpY?: number;
    }> = [
      { name: 'idle', vx: 0, sprinting: false, action: PlayerAnimAction.NONE, progress: 0 },
      { name: 'jog', vx: 4.5, sprinting: false, action: PlayerAnimAction.NONE, progress: 0 },
      { name: 'sprint', vx: 8.8, sprinting: true, action: PlayerAnimAction.NONE, progress: 0 },
      { name: 'shoot', vx: 3.0, sprinting: false, action: PlayerAnimAction.SHOOT, progress: 0.28 },
      { name: 'reach', vx: 4.2, sprinting: true, action: PlayerAnimAction.LIGHT_TACKLE, progress: 0.30 },
      { name: 'header_coil', vx: 2.0, sprinting: false, action: PlayerAnimAction.HEADER, progress: 0.08, jumpY: 0.45 },
      { name: 'header_snap', vx: 2.0, sprinting: false, action: PlayerAnimAction.HEADER, progress: 0.30, jumpY: 0.45 },
    ];

    let headerCoilChestRz = 0;
    let headerSnapChestRz = 0;

    for (const sc of scenarios) {
      p.vel.x = sc.vx;
      p.vel.z = 0;
      p.pos.y = sc.jumpY ?? 0;
      p.isSprinting = sc.sprinting;
      p.animAction = sc.action;
      p.animDuration = 0.45;
      p.animTimer = sc.action === PlayerAnimAction.NONE ? 0 : 0.45 * (1 - sc.progress);
      p.leftFootInStance = sc.jumpY ? false : true;
      p.rightFootInStance = sc.jumpY ? false : false;
      p.stridePhase += 0.7;

      // Converge rig smoothing over several frames
      for (let f = 0; f < 18; f++) {
        updatePlayerRig(rig, p, ballPos, false, state.chargeIndicator, 1 / 60, 1.0 + f * 0.016, null);
      }
      rig.root.updateMatrixWorld(true);
      box.setFromObject(rig.root);

      assert.ok(
        box.min.y >= -0.002,
        `Cleat/mesh buried below turf in ${sc.name}: min.y=${box.min.y.toFixed(4)}`
      );

      if (sc.name === 'header_coil') headerCoilChestRz = rig.chestPivot.rotation.z;
      if (sc.name === 'header_snap') headerSnapChestRz = rig.chestPivot.rotation.z;
    }

    assert.ok(
      headerCoilChestRz > headerSnapChestRz + 0.15,
      `2-phase header must coil back (${headerCoilChestRz.toFixed(3)}) then snap forward (${headerSnapChestRz.toFixed(3)})`
    );
  } finally {
    restore();
  }
});

test('4. Open-space-to-goal carrier rushes forward while blocked carrier looks to pass, and boundary dribblers stay in-bounds', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 2026);
  state.phase = MatchPhase.LIVE;
  const carrier = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  carrier.pos.x = 24.0;
  carrier.pos.z = 16.0; // Half-space inside penalty box width (29.8m half-width)
  carrier.vel.x = 4.0;
  carrier.vel.z = 0;
  carrier.facing = 0;
  carrier.pelvisYaw = 0;

  // Move all opponents far behind so front corridor toward goal is genuinely open
  for (const p of state.players) {
    if (p.team === TeamSide.AWAY && p.role !== PlayerRole.GK) {
      p.pos.x = -20.0;
      p.pos.z = 0;
    }
  }
  const rt = getOrCreateRuntime(state);
  const openEval = evaluateCarrierGoalOpportunityZeroGC(carrier, state, rt);
  assert.equal(openEval.hasOpenSpaceToGoal, true, 'Half-space open runway to goal must be detected');
  assert.equal(openEval.shouldDriveNotPass, true, 'Carrier with open space to goal must rush to dribble');

  // Now place a defender directly in front blocking the corridor
  const blocker = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CB)!;
  blocker.pos.x = carrier.pos.x + 2.2;
  blocker.pos.z = carrier.pos.z + 0.1;
  const blockedEval = evaluateCarrierGoalOpportunityZeroGC(carrier, state, rt);
  assert.equal(blockedEval.shouldDriveNotPass, false, 'Blocked carrier should not blindly dribble into defender');

  // Boundary dribble safety: place carrier right near touchline dribbling slightly outward
  state.ball.ownerId = carrier.id;
  carrier.pos.x = 12.0;
  carrier.pos.z = PITCH_HALF_W - 1.6;
  carrier.vel.x = 3.5;
  carrier.vel.z = 2.5;
  state.ball.pos.x = carrier.pos.x + 0.3;
  state.ball.pos.z = carrier.pos.z + 0.2;
  for (let i = 0; i < 45; i++) {
    stepMatchEngine(state, NEUTRAL_INPUT, 1 / 60);
    if (state.ball.ownerId === carrier.id) {
      assert.ok(
        Math.abs(state.ball.pos.z) < PITCH_HALF_W - 0.05,
        `Carrier dribbled ball out of touchline at tick ${i}: z=${state.ball.pos.z}`
      );
    }
  }
});

test('5. Skill-based curved passes scale cleanly with skill, preserve variety, and drive curve-scaled wind VFX', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 99);
  const elite = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;
  const lowSkill = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CB)!;
  if (elite.skills) elite.skills = { ...elite.skills, passing: 94 };
  elite.passPower = 0.96;
  if (lowSkill.skills) lowSkill.skills = { ...lowSkill.skills, passing: 52 };
  lowSkill.passPower = 0.76;

  assert.ok(
    computePlayerCurveSkill01(elite) > computePlayerCurveSkill01(lowSkill) + 0.25,
    'Elite passer must have higher curve skill than low-skill passer'
  );

  // Blocked lane curves around defender, stronger for elite passer, non-exaggerated cap
  const eliteCurve = {
    ...computeSkillCurvedPassSpin(elite, ActionType.THROUGH_BALL, 22, 0.72, 1, false, 0.1, 1.0, 0),
  };
  const lowCurve = {
    ...computeSkillCurvedPassSpin(lowSkill, ActionType.THROUGH_BALL, 22, 0.72, 1, false, 0.1, 1.0, 0),
  };
  assert.equal(eliteCurve.isCurved, true);
  assert.equal(lowCurve.isCurved, true);
  assert.ok(Math.abs(eliteCurve.spinY) > Math.abs(lowCurve.spinY), 'Higher skill should curve more');
  assert.ok(Math.abs(eliteCurve.spinY) <= 26.0, 'Curve spin must not be exaggerated');

  // Variety on open lane: low roll curves, high roll stays crisp & straight
  const openCurved = {
    ...computeSkillCurvedPassSpin(elite, ActionType.LOW_PASS, 18, 0.65, 0, false, 0.05, 1.0, 0),
  };
  const openStraight = {
    ...computeSkillCurvedPassSpin(elite, ActionType.LOW_PASS, 18, 0.65, 0, false, 0.95, 1.0, 0),
  };
  assert.equal(openCurved.isCurved, true, 'Open medium/long pass should curve on curve variety roll');
  assert.equal(openStraight.isCurved, false, 'Open medium/long pass should stay straight on straight roll');

  // Wind VFX intensity scales monotonically with curve degree and stays 0 on straight/slow/owned balls
  assert.equal(computeCurvedPassWindIntensity01(0, 18, ActionType.LOW_PASS, false), 0);
  assert.equal(computeCurvedPassWindIntensity01(18, 18, ActionType.LOW_PASS, true), 0);
  assert.equal(computeCurvedPassWindIntensity01(18, 4, ActionType.LOW_PASS, false), 0);
  const mildWind = computeCurvedPassWindIntensity01(10.0, 18.0, ActionType.LOW_PASS, false);
  const strongWind = computeCurvedPassWindIntensity01(22.0, 22.0, ActionType.THROUGH_BALL, false);
  assert.ok(mildWind > 0.05 && strongWind > mildWind && strongWind <= 1.0);
});

test('6. Realistic extended-leg reach and step-up triggers cleanly on nearby passing balls without exaggerated jumps', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 77);
  state.phase = MatchPhase.LIVE;
  const interceptor = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CM)!;
  interceptor.pos.x = 5.0;
  interceptor.pos.z = 0.0;
  interceptor.vel.x = 0;
  interceptor.vel.z = 0;
  interceptor.pos.y = 0;
  interceptor.jumpVelY = 0;

  // Move other away players out of the way so interceptor is the chosen reacher
  for (const p of state.players) {
    if (p.team === TeamSide.AWAY && p.id !== interceptor.id) {
      p.pos.x = -35;
      p.pos.z = 25;
    }
  }

  state.ball.ownerId = null;
  state.ball.lastTouchTeam = TeamSide.HOME;
  state.ball.pos.x = 3.2;
  state.ball.pos.y = 0.16;
  state.ball.pos.z = 0.92;
  state.ball.vel.x = 12.0;
  state.ball.vel.y = 0;
  state.ball.vel.z = 0;

  stepNearbyBallCatchAndJumpLungeZeroGC(state, 1 / 60);
  assert.equal(
    interceptor.animAction,
    PlayerAnimAction.LIGHT_TACKLE,
    'Nearby passing ball must trigger extended-leg step-up reach animation'
  );
  assert.ok(interceptor.vel.z > 0.8, 'Player must physically step up toward the passing lane');
  assert.ok(interceptor.jumpVelY <= 1.5, 'Reach lunge must remain grounded/realistic, never exaggerated');
});

test('7. Streamlined configuration: Dry Grass default, 4-3-3 formation, and Normal/Hard skill labels', () => {
  assert.equal(DIFFICULTY_CONFIGS[DifficultyLevel.SEMI_PRO].label, 'Normal');
  assert.equal(DIFFICULTY_CONFIGS[DifficultyLevel.WORLD_CLASS].label, 'Hard');
  assert.equal(DIFFICULTY_CONFIGS[DifficultyLevel.SEMI_PRO].aiSpeedMultiplier, 0.99);
  assert.equal(DIFFICULTY_CONFIGS[DifficultyLevel.WORLD_CLASS].aiSpeedMultiplier, 1.06);

  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 1);
  assert.equal(state.surface, TurfSurfacePreset.DRY_GRASS);
  assert.equal(getHomeTacticsSnapshot(state).formation, '4-3-3');
});
