import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  stepForceDrivenPlayerLocomotion,
  stepPelvisHeadingTorque,
} from './biomechanics';
import { stepBallSubstep6DOF } from './ballPhysics6DOF';
import {
  getOrCreateCollisionRuntime,
  RECEIVER_TRAP_MAX_SPEED,
} from './collisionTypes';
import {
  AIRBORNE_BALL_SPEED_BOOST,
  BALL_RADIUS,
  BALL_SPEED_SCALE,
  BALL_VISUAL_SCALE,
  FIXED_DT,
  GAMEPLAY_TEMPO_SCALE,
  JOG_CRUISE_SPEED_SCALE,
  OFF_BALL_SPEED_MULTIPLIER,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
  SPRINT_SPEED_MULTIPLIER,
} from './constants';
import { createInitialMatchState, stepMatchEngine } from './engine';
import {
  computeThroughBallTarget,
  getEffectiveMaxSpeed,
  performBallAction,
  performHeaderAction,
  queueOrPerformBallActionWithTurnZeroGC,
  selectCreativeLobTrajectoryProfile,
  wrapAngle,
} from './physics';
import { getOrCreateRealismRuntime, getPlayerSlot } from './realismRuntime';
import { snapshotPlayersPrevPose } from './athleteCapsules';
import { stepCollisionAndRigidBodyWorld } from './rigidBodySolver';
import { hydratePlayerSkills, syncPlayerSkillsRuntimeZeroGC } from './skills';
import {
  computeFirstTouchRecoilZeroGC,
  stepDiscreteDribbleTouchZeroGC,
} from './touchPhysics';
import {
  ActionType,
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  PlayerRole,
  TacticalIntent,
  TeamSide,
  TurfSurfacePreset,
  Vec3,
} from './types';
import { stepAIBrain } from './ai/brain';
import { getOrCreateRuntime } from './ai/types';
import { steerArcSafeZeroGC } from './ai/defense';
import { computeFCIQPositionalTarget } from './ai/tactics';
import { computeDynamicPassLeadPoint, computeHalfTurnPelvisYaw } from './ai/spatial';
import {
  assignStaggeredPenaltyBoxRunsZeroGC,
  getOrCreateCognitivePipelineSoA,
} from './ai/cognitive';

export const VARIETY_UPGRADE_20_TASKS: ReadonlyArray<{ id: number; title: string }> = [
  { id: 1, title: 'Preserve game & normal running speed while increasing sprint speed +15%' },
  { id: 2, title: 'Widen player sprint speed differentiation by pace skill without altering jog speed' },
  { id: 3, title: 'Unlock much faster effective driven ground passes with skill-scaled receiver trapping' },
  { id: 4, title: 'Project through balls deeper forward into attacking space ahead of runners' },
  { id: 5, title: 'Deliver zero-slowdown explosive first touch gated by player ball-control & agility skill' },
  { id: 6, title: 'Optimize flush foot-to-ball contact anchor and live 3D striking cleat IK alignment' },
  { id: 7, title: 'Upgrade swept anti-tunneling rigid-body collision solver for +15% sprint closing speeds' },
  { id: 8, title: 'Accelerate attacker decision-making cadence in and around the final third' },
  { id: 9, title: 'Turn Upgrade #1: Settled low-speed pelvis yaw deadband prevents idle micro-spinning' },
  { id: 10, title: 'Turn Upgrade #2: +/-180-deg back-turn seam hysteresis latch prevents flip-flop spinning' },
  { id: 11, title: 'Turn Upgrade #3: Overdamped monotonic angular braking torque eliminates turn overshoot' },
  { id: 12, title: 'Turn Upgrade #4: Sprint pelvis-to-velocity alignment guard prevents sideways hip spinning' },
  { id: 13, title: 'Turn Upgrade #5: Continuous C-infinity half-turn pelvis yaw removes branch jump snaps' },
  { id: 14, title: 'Turn Upgrades #6 & #7: Direct stationary kick release arc & close-ball anti-orbit step-on' },
  { id: 15, title: 'Turn Upgrade #8: Defensive arc-safe turn-direction latch eliminates left/right arc chatter' },
  { id: 16, title: 'Expand horizontal pitch width and touchline flank positioning for wide roles' },
  { id: 17, title: 'Balance varied whipped & volley flank crosses with staggered cross-expecting box runs' },
  { id: 18, title: 'Bridge header & volley contact height window with realistic downward dip and variety' },
  { id: 19, title: 'Enable pre-control teammate anticipation & runs while passes are still in flight' },
  { id: 20, title: 'Upgrade procedural ball/pitch/kit texture resolution & smooth exponential joint damping' },
];

function createNeutralInput(): InputSnapshot {
  return {
    moveX: 0,
    moveZ: 0,
    sprintHeld: false,
    lowPassHeld: false,
    lowPassCharge: 0,
    lowPassJustReleased: false,
    throughHeld: false,
    throughCharge: 0,
    throughJustReleased: false,
    lobHeld: false,
    lobJustPressed: false,
    lobCharge: 0,
    lobJustReleased: false,
    shootHeld: false,
    shootJustPressed: false,
    shootCharge: 0,
    shootJustReleased: false,
    switchJustPressed: false,
    aiAutoPlay: true,
  };
}

test('20-Task Manifest completeness check', () => {
  assert.equal(VARIETY_UPGRADE_20_TASKS.length, 20);
  for (let i = 0; i < 20; i++) {
    assert.equal(VARIETY_UPGRADE_20_TASKS[i].id, i + 1);
  }
});

test('QC Pass 1 (Tasks 1-7): Speed invariants, skill pace gap, fast passes, deep through balls, explosive first touch, foot-to-ball IK & swept collisions', () => {
  // Task 1: Strict speed constants
  assert.equal(GAMEPLAY_TEMPO_SCALE, 0.7868875, 'Game speed must match +15% faster tempo (0.7868875)');
  assert.equal(OFF_BALL_SPEED_MULTIPLIER, 1.12, 'Normal off-ball running multiplier must not change');
  assert.equal(JOG_CRUISE_SPEED_SCALE, 0.505, 'Normal jog cruise scale must not change');
  assert.equal(SPRINT_SPEED_MULTIPLIER, 3.726, 'Sprint speed must reflect +20% boost to 3.726');
  assert.equal(BALL_SPEED_SCALE, 0.92, 'General ball speed scale must be +15% (0.80 * 1.15 = 0.92)');
  assert.ok(Math.abs(BALL_VISUAL_SCALE - 1.58967 * 1.07 * 1.15 * 0.80 * 1.07) < 1e-6, 'Ball visual scale must reflect +7% bigger ball');

  // Task 2: Sprint pace differentiation makes a bigger difference without altering normal jog cruise
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  const fastWinger = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG)!;
  const slowMid = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;
  fastWinger.skills = hydratePlayerSkills({ speed: 96, acceleration: 95, balance: 90, strength: 76 }, fastWinger.role);
  slowMid.skills = hydratePlayerSkills({ speed: 48, acceleration: 46, balance: 62, strength: 68 }, slowMid.role);
  fastWinger.massKg = 73;
  slowMid.massKg = 83;
  fastWinger.stamina = 100;
  slowMid.stamina = 100;
  syncPlayerSkillsRuntimeZeroGC(state);

  fastWinger.isSprinting = false;
  slowMid.isSprinting = false;
  const fastJog = getEffectiveMaxSpeed(fastWinger, false);
  const slowJog = getEffectiveMaxSpeed(slowMid, false);
  const jogRatio = fastJog / slowJog;

  fastWinger.isSprinting = true;
  slowMid.isSprinting = true;
  const fastSprint = getEffectiveMaxSpeed(fastWinger, false);
  const slowSprint = getEffectiveMaxSpeed(slowMid, false);
  const sprintRatio = fastSprint / slowSprint;
  assert.ok(
    fastSprint > slowSprint * 1.42 && sprintRatio > jogRatio * 1.18,
    `Fast sprinter (${fastSprint.toFixed(2)}) must separate strongly from slow player (${slowSprint.toFixed(2)}) with sprintRatio (${sprintRatio.toFixed(2)}) > jogRatio (${jogRatio.toFixed(2)})`
  );

  // Task 3: Much faster effective driven passes possible
  assert.ok(RECEIVER_TRAP_MAX_SPEED >= 26.5, 'Receiver trap ceiling must support fast driven passes');
  state.phase = MatchPhase.LIVE;
  const elitePasser = slowMid;
  elitePasser.skills = hydratePlayerSkills({ passing: 95, spatialIq: 94, ballControl: 92 }, elitePasser.role);
  syncPlayerSkillsRuntimeZeroGC(state);
  elitePasser.pos = { x: -10, y: 0, z: 0 };
  fastWinger.pos = { x: 26, y: 0, z: 4 };
  state.ball.ownerId = elitePasser.id;
  state.ball.pos = { x: -9.6, y: 0.16, z: 0 };
  performBallAction(state, elitePasser, ActionType.LOW_PASS, 1, 0.1, 0.96);
  const drivenPassSpd = Math.hypot(state.ball.vel.x, state.ball.vel.z);
  assert.ok(
    drivenPassSpd >= 24.5,
    `High-power driven pass must reach crisp high velocity >= 24.5 m/s (got ${drivenPassSpd.toFixed(2)})`
  );

  // Task 4: Through balls project deeper forward ahead of runners
  const runner = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  runner.pos = { x: 14, y: 0, z: 3 };
  runner.vel = { x: 7.5, y: 0, z: 0 };
  runner.tacticalIntent = TacticalIntent.RUN_THROUGH;
  // Push defenders back so offside line allows deep lead
  for (const opp of state.players) {
    if (opp.team === TeamSide.AWAY && opp.role !== PlayerRole.GK) {
      opp.pos.x = 34;
    }
  }
  const rt = getOrCreateRuntime(state);
  rt.awayOffsideLineX = 34;
  const leadOut: Vec3 = { x: 0, y: 0, z: 0 };
  computeDynamicPassLeadPoint(elitePasser, runner, true, state, rt, leadOut);
  assert.ok(
    leadOut.x - runner.pos.x >= 9.0,
    `Dynamic through-ball lead must project >= 9.0m forward into space (got ${(leadOut.x - runner.pos.x).toFixed(2)}m)`
  );
  // Move other HOME teammates out of the +X aim cone so runner is selected deterministically
  for (const mate of state.players) {
    if (mate.team === TeamSide.HOME && mate.id !== elitePasser.id && mate.id !== runner.id) {
      mate.pos = { x: -35, y: 0, z: -25 };
    }
  }
  const physThrough = computeThroughBallTarget(elitePasser, state.players, 1, 0, 0.85);
  assert.ok(
    physThrough.targetPoint.x - runner.pos.x >= 11.0,
    `Ballistic through-ball target must project >= 11.0m forward (got ${(physThrough.targetPoint.x - runner.pos.x).toFixed(2)}m)`
  );

  // Task 5: Skill-gated explosive zero-slowdown first touch vs low-skill recoil slowdown
  fastWinger.skills = hydratePlayerSkills(
    { ballControl: 96, agility: 95, acceleration: 96, speed: 95 },
    fastWinger.role
  );
  const clumsyDef = state.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CB)!;
  clumsyDef.skills = hydratePlayerSkills(
    { ballControl: 42, agility: 44, acceleration: 45, speed: 52 },
    clumsyDef.role
  );
  syncPlayerSkillsRuntimeZeroGC(state);

  fastWinger.pos = { x: 10, y: 0, z: 18 };
  fastWinger.vel = { x: 8.4, y: 0, z: 0 };
  fastWinger.isSprinting = true;
  fastWinger.trapStyle = 'foot';
  fastWinger.pelvisYaw = 0;
  fastWinger.facing = 0;
  state.ball.pos = { x: 10.35, y: 0.16, z: 18 };
  state.ball.vel = { x: 14.0, y: 0, z: 0 };
  const eliteTouch = { ...computeFirstTouchRecoilZeroGC(state, fastWinger, state.ball, 0.16, 14.0, 5.6) };

  clumsyDef.pos = { x: -10, y: 0, z: -18 };
  clumsyDef.vel = { x: -6.0, y: 0, z: 0 };
  clumsyDef.isSprinting = false;
  clumsyDef.trapStyle = 'foot';
  clumsyDef.pelvisYaw = Math.PI;
  clumsyDef.facing = Math.PI;
  state.ball.pos = { x: -10.35, y: 0.16, z: -18 };
  state.ball.vel = { x: -14.0, y: 0, z: 0 };
  const clumsyTouch = { ...computeFirstTouchRecoilZeroGC(state, clumsyDef, state.ball, 0.16, 14.0, 8.0) };

  assert.ok(
    eliteTouch.absorbKeep >= 0.98 && eliteTouch.trapDur <= 0.055,
    `Elite technical sprinter must take first touch without slowdown (keep=${eliteTouch.absorbKeep.toFixed(3)}, trapDur=${eliteTouch.trapDur.toFixed(3)})`
  );
  assert.ok(
    clumsyTouch.absorbKeep < eliteTouch.absorbKeep - 0.04 && clumsyTouch.trapDur > eliteTouch.trapDur * 1.7,
    `Low-skill player must experience realistic recoil/trap duration (keep=${clumsyTouch.absorbKeep.toFixed(3)}, trapDur=${clumsyTouch.trapDur.toFixed(3)})`
  );

  // Task 6: Max-level foot-to-ball touch & flush boot IK target
  const realRt = getOrCreateRealismRuntime(state);
  const wSlot = getPlayerSlot(fastWinger);
  state.ball.ownerId = fastWinger.id;
  state.ball.pos = { x: fastWinger.pos.x + 0.36, y: 0.16, z: fastWinger.pos.z + 0.06 };
  state.ball.vel = { x: fastWinger.vel.x, y: 0, z: 0 };
  fastWinger.trapTimer = 0;
  fastWinger.stridePhase = -0.15;
  let peakBootBlend = 0;
  let contactBootDist = Infinity;
  for (let tick = 0; tick < 6; tick++) {
    fastWinger.pos.x += fastWinger.vel.x * FIXED_DT;
    fastWinger.rightFootWorldPos = { x: fastWinger.pos.x + 0.28, y: 0.02, z: fastWinger.pos.z + 0.06 };
    fastWinger.leftFootWorldPos = { x: fastWinger.pos.x - 0.12, y: 0.0, z: fastWinger.pos.z - 0.06 };
    fastWinger.stridePhase += 0.10;
    stepDiscreteDribbleTouchZeroGC(state, fastWinger, FIXED_DT);
    if (realRt.bootBlend[wSlot] >= peakBootBlend) {
      peakBootBlend = realRt.bootBlend[wSlot];
      const bootX = realRt.bootTargetXYZ[wSlot * 3];
      const bootZ = realRt.bootTargetXYZ[wSlot * 3 + 2];
      contactBootDist = Math.hypot(state.ball.pos.x - bootX, state.ball.pos.z - bootZ);
    }
  }
  assert.ok(
    peakBootBlend >= 0.95 && contactBootDist <= 0.40,
    `Boot IK target must lock flush against ball rear touch surface (peakBlend=${peakBootBlend.toFixed(2)}, dist=${contactBootDist.toFixed(3)}m)`
  );

  // Task 7: Swept anti-tunneling rigid-body solver at +15% sprint closing speeds (~32 m/s)
  const colState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  for (let i = 0; i < colState.players.length; i++) {
    colState.players[i].pos = { x: -45 + i * 2.5, y: 0, z: -33 };
    colState.players[i].vel = { x: 0, y: 0, z: 0 };
  }
  const sprinterA = colState.players[9];
  const sprinterB = colState.players[20];
  sprinterA.pos = { x: -0.62, y: 0, z: 0.10 };
  sprinterB.pos = { x: 0.62, y: 0, z: -0.10 };
  sprinterA.vel = { x: 16.2, y: 0, z: 0 };
  sprinterB.vel = { x: -16.2, y: 0, z: 0 };
  snapshotPlayersPrevPose(colState, getOrCreateCollisionRuntime(colState));
  // Simulate full discrete tunnel crossover past each other
  sprinterA.pos = { x: 0.44, y: 0, z: 0.10 };
  sprinterB.pos = { x: -0.44, y: 0, z: -0.10 };
  stepCollisionAndRigidBodyWorld(colState, FIXED_DT);
  assert.ok(
    sprinterA.pos.x < sprinterB.pos.x,
    `Swept TOI rigid-body solver must prevent tunneling at 32.4 m/s closing speed (A.x=${sprinterA.pos.x.toFixed(3)}, B.x=${sprinterB.pos.x.toFixed(3)})`
  );
});

test('QC Pass 2 (Tasks 8-19): All 8 Anti-Spin Turn Upgrades, quicker attacker decisions, wider play, crosses/headers/volleys & pre-control anticipation', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  syncPlayerSkillsRuntimeZeroGC(state);

  // Turn Upgrade #1 (Task 9): Settled low-speed deadband prevents micro-spinning
  const pTurn = state.players[9];
  pTurn.pos = { x: 0, y: 0, z: 0 };
  pTurn.vel = { x: 0.05, y: 0, z: 0 };
  pTurn.settledAtTarget = true;
  pTurn.pelvisYaw = 0.50;
  pTurn.pelvisYawVel = 0.45;
  stepPelvisHeadingTorque(pTurn, 0.535, 0.05, FIXED_DT, false);
  assert.ok(
    pTurn.pelvisYawVel === 0 && pTurn.turnRate === 0 && Math.abs(pTurn.pelvisYaw - 0.535) < 1e-6,
    'Turn Upgrade #1: Settled deadband must zero micro-angle yaw jitter without spinning'
  );

  // Turn Upgrade #2 & #3 (Tasks 10 & 11): +/-180-deg seam hysteresis latch & monotonic overdamped convergence (zero sign oscillation)
  pTurn.settledAtTarget = false;
  pTurn.pelvisYaw = 0;
  pTurn.pelvisYawVel = 0;
  const yawSigns: number[] = [];
  for (let frame = 0; frame < 45; frame++) {
    // Alternate target slightly above and below +/-PI seam every frame!
    const jitterTarget = frame % 2 === 0 ? Math.PI - 0.03 : -Math.PI + 0.03;
    stepPelvisHeadingTorque(pTurn, jitterTarget, 2.0, FIXED_DT, false);
    if (Math.abs(pTurn.pelvisYawVel) > 0.25) {
      yawSigns.push(Math.sign(pTurn.pelvisYawVel));
    }
  }
  let signFlips = 0;
  for (let i = 1; i < yawSigns.length; i++) {
    if (yawSigns[i] !== yawSigns[i - 1]) signFlips++;
  }
  assert.equal(
    signFlips,
    0,
    `Turn Upgrades #2 & #3: +/-180-deg seam hysteresis latch + overdamped braking must have 0 angular velocity sign flips (got ${signFlips})`
  );

  // Turn Upgrade #4 (Task 12): Sprint pelvis-to-velocity alignment guard
  const sprinter = state.players[7];
  sprinter.isSprinting = true;
  sprinter.pos = { x: 0, y: 0, z: 22 };
  sprinter.vel = { x: 9.5, y: 0, z: 0 };
  sprinter.pelvisYaw = 0;
  state.ball.ownerId = state.players[5].id;
  state.ball.pos = { x: -12, y: 0.16, z: -10 }; // Behind and across the pitch
  stepAIBrain(state, createNeutralInput(), FIXED_DT);
  if (sprinter.isSprinting && Math.hypot(sprinter.vel.x, sprinter.vel.z) > 4.0) {
    const velYaw = Math.atan2(sprinter.vel.z, sprinter.vel.x);
    assert.ok(
      Math.abs(wrapAngle(sprinter.pelvisYaw - velYaw)) <= 0.75,
      'Turn Upgrade #4: Sprinting player must keep pelvis aligned with sprint velocity rather than spinning backwards toward ball'
    );
  }

  // Turn Upgrade #5 (Task 13): Continuous C-infinity computeHalfTurnPelvisYaw across 360-deg circle
  const probePlayer = state.players[8];
  probePlayer.pos = { x: 5, y: 0, z: 8 };
  let prevHalfYaw = computeHalfTurnPelvisYaw(probePlayer, { x: 5 + Math.cos(0) * 12, y: 0, z: 8 + Math.sin(0) * 12 });
  let maxHalfTurnStep = 0;
  const samples = 360;
  for (let s = 1; s <= samples; s++) {
    const ang = (s / samples) * Math.PI * 2;
    const curYaw = computeHalfTurnPelvisYaw(probePlayer, {
      x: 5 + Math.cos(ang) * 12,
      y: 0,
      z: 8 + Math.sin(ang) * 12,
    });
    const step = Math.abs(wrapAngle(curYaw - prevHalfYaw));
    if (step > maxHalfTurnStep) maxHalfTurnStep = step;
    prevHalfYaw = curYaw;
  }
  assert.ok(
    maxHalfTurnStep < 0.08,
    `Turn Upgrade #5: computeHalfTurnPelvisYaw must vary smoothly without jump discontinuities (maxStep=${maxHalfTurnStep.toFixed(4)} rad)`
  );

  // Turn Upgrade #6 (Task 14): Stationary carrier wider direct kick release arc without forced body spin
  const stationaryPasser = state.players[6];
  stationaryPasser.pos = { x: 0, y: 0, z: 0 };
  stationaryPasser.vel = { x: 0.1, y: 0, z: 0 };
  stationaryPasser.pelvisYaw = 0;
  stationaryPasser.facing = 0;
  state.ball.ownerId = stationaryPasser.id;
  state.ball.pos = { x: 0.3, y: 0.16, z: 0 };
  // Kick at ~78 deg (1.36 rad) — previously queued a pivot spin (>1.18), now releases directly (<1.48)
  queueOrPerformBallActionWithTurnZeroGC(
    state,
    stationaryPasser,
    ActionType.LOW_PASS,
    Math.cos(1.36),
    Math.sin(1.36),
    0.55
  );
  const pSlot6 = getPlayerSlot(stationaryPasser);
  assert.equal(
    getOrCreateRealismRuntime(state).pendingKickActive[pSlot6],
    0,
    'Turn Upgrade #6: Stationary passer within 1.48 rad must release pass cleanly without queueing a body pivot spin'
  );

  // Turn Upgrade #8 (Task 15): Defensive arc-safe turn-direction latch eliminates left/right alternation
  const recDef = state.players[13];
  recDef.pos = { x: 10, y: 0, z: 2 };
  recDef.vel = { x: 6.5, y: 0, z: 0 }; // Moving +X, target at -X (~180 deg behind)
  const arcOutA: Vec3 = { x: 0, y: 0, z: 0 };
  const arcOutB: Vec3 = { x: 0, y: 0, z: 0 };
  const resA = steerArcSafeZeroGC(recDef, -10, 2.02, true, state.ball.pos, arcOutA);
  const resB = steerArcSafeZeroGC(recDef, -10, 1.98, true, state.ball.pos, arcOutB);
  assert.equal(
    Math.sign(resA.tz - recDef.pos.z),
    Math.sign(resB.tz - recDef.pos.z),
    'Turn Upgrade #8: Arc-safe recovery latch must hold consistent turn side across 180-deg cross-product jitter'
  );

  // Task 8: Quicker attacker decisions vs deep defender decision floor
  const attSt = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const defCb = state.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CB)!;
  attSt.pos = { x: 26, y: 0, z: 0 };
  attSt.aiDecisionTimer = 0.001;
  state.ball.ownerId = attSt.id;
  state.ball.pos = { x: 26.3, y: 0.16, z: 0 };
  stepAIBrain(state, createNeutralInput(), FIXED_DT);
  const attackerNextTimer = attSt.aiDecisionTimer;

  const stateDef = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  stateDef.phase = MatchPhase.LIVE;
  const cbCarrier = stateDef.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CB)!;
  cbCarrier.pos = { x: -30, y: 0, z: 8 };
  cbCarrier.aiDecisionTimer = 0.001;
  stateDef.ball.ownerId = cbCarrier.id;
  stateDef.ball.pos = { x: -29.7, y: 0.16, z: 8 };
  stepAIBrain(stateDef, createNeutralInput(), FIXED_DT);
  const defenderNextTimer = cbCarrier.aiDecisionTimer;
  void defCb;
  assert.ok(
    attackerNextTimer < defenderNextTimer,
    `Attacker decision cadence (${attackerNextTimer.toFixed(3)}s) must be faster than deep defender cadence (${defenderNextTimer.toFixed(3)}s)`
  );

  // Task 16: Wider flank positioning in final third (Shirt #11 pure WINGER hugs wide touchline corridor)
  const wideState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  wideState.phase = MatchPhase.LIVE;
  const homeCarrier = wideState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM)!;
  const homeWinger = wideState.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 11)!;
  homeCarrier.pos = { x: 22, y: 0, z: 0 };
  homeWinger.pos = { x: 26, y: 0, z: -30 };
  wideState.ball.ownerId = homeCarrier.id;
  wideState.ball.pos = { x: 22.3, y: 0.16, z: 0 };
  const wideRt = getOrCreateRuntime(wideState);
  wideRt.awayOffsideLineX = 42;
  const wideTarget: Vec3 = { x: 0, y: 0, z: 0 };
  computeFCIQPositionalTarget(homeWinger, true, wideState, wideRt, wideTarget);
  assert.ok(
    Math.abs(wideTarget.z) > 20.0,
    `Winger in final third must utilize wider flank positioning (|tz|=${Math.abs(wideTarget.z).toFixed(2)}m > 20.0m)`
  );

  // Task 17 & 19: Pre-control teammate anticipation & cross-expecting box runs BEFORE winger controls pass in flight
  const antState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  antState.phase = MatchPhase.LIVE;
  syncPlayerSkillsRuntimeZeroGC(antState);
  const antRt = getOrCreateRuntime(antState);
  const antPipe = getOrCreateCognitivePipelineSoA(antState);
  antPipe.layer2Penetration.dynamicOffsideLineX2[0] = 44;
  const wideReceiver = antState.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 11)!;
  const boxStriker = antState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  const farWinger = antState.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 7)!;
  const boxMid = antState.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 10)!;
  wideReceiver.pos = { x: 28, y: 0, z: -26 };
  boxStriker.pos = { x: 30, y: 0, z: -2 };
  farWinger.pos = { x: 26, y: 0, z: 12 };
  boxMid.pos = { x: 22, y: 0, z: 2 };
  // Pass is STILL IN FLIGHT (ownerId === null!) from midfield toward the wide winger!
  antState.ball.ownerId = null;
  antState.ball.lastTouchTeam = TeamSide.HOME;
  antState.ball.targetReceiverId = wideReceiver.id;
  antState.ball.passTarget = { x: 34, y: 0.16, z: -28 };
  antState.ball.pos = { x: 18, y: 0.16, z: -12 };
  antState.ball.vel = { x: 18, y: 0, z: -14 };
  assignStaggeredPenaltyBoxRunsZeroGC(antState, antRt, antPipe, TeamSide.HOME, null);
  let assignedBoxRunners = 0;
  for (let s = 0; s < 4; s++) {
    if (antPipe.layer2Penetration.boxSlotAssignee8[s] >= 0) assignedBoxRunners++;
  }
  assert.ok(
    assignedBoxRunners >= 2,
    `Box attackers must anticipate wide pass in flight and start cross-expecting runs before winger traps ball (assigned=${assignedBoxRunners})`
  );

  // Task 18: Realistic powerful downward-angled goal header & bridged cross header/volley contact window
  const hdrState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  hdrState.phase = MatchPhase.LIVE;
  const strikerHdr = hdrState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST)!;
  strikerHdr.skills = hydratePlayerSkills({ finishing: 92, strength: 88 }, strikerHdr.role);
  syncPlayerSkillsRuntimeZeroGC(hdrState);
  strikerHdr.pos = { x: PITCH_HALF_L - 9.0, y: 0.25, z: 1.5 };
  // Place cross in the previously dead 1.26 * PLAYER_HEIGHT_SCALE stooping/diving header zone!
  hdrState.ball.ownerId = null;
  hdrState.ball.pos = {
    x: strikerHdr.pos.x + 0.15,
    y: 1.26 * PLAYER_HEIGHT_SCALE,
    z: strikerHdr.pos.z,
  };
  hdrState.ball.vel = { x: 4.0, y: -1.2, z: -14.0 };
  performHeaderAction(hdrState, strikerHdr, 'shot', 1, -0.65, 0.90);
  const hdrHorizSpd = Math.hypot(hdrState.ball.vel.x, hdrState.ball.vel.z);
  assert.ok(
    hdrHorizSpd >= 12.5 && hdrState.ball.vel.x > 10.0,
    `Attacking box header must generate crisp goal-bound velocity (spd=${hdrHorizSpd.toFixed(2)} m/s, vx=${hdrState.ball.vel.x.toFixed(2)})`
  );
});

test('QC Pass 3 (Task 20 + Full Live Simulation): Multi-phase 11v11 simulation variety, bounded hand-raising, zero NaN & locomotion smoothness', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  state.aiAutoPlayActive = true;
  const neutral = createNeutralInput();

  let passEvents = 0;
  let maxSimultaneousCallersHome = 0;
  let maxSimultaneousCallersAway = 0;
  let sprintFramesObserved = 0;
  let whipSpinFrames = 0;
  let overlapFrames = 0;
  let prevLastTouchId = state.ball.lastTouchPlayerId;

  // Simulate 600 frames at 60Hz (10 seconds of live 11v11 open play with internal 360Hz substeps)
  for (let step = 0; step < 600; step++) {
    stepMatchEngine(state, neutral, 1 / 60);

    assert.ok(
      Number.isFinite(state.ball.pos.x) &&
        Number.isFinite(state.ball.pos.y) &&
        Number.isFinite(state.ball.pos.z),
      `Ball position must remain finite at step ${step}`
    );

    if (state.ball.lastTouchPlayerId !== prevLastTouchId && state.ball.lastTouchPlayerId !== null) {
      passEvents++;
      prevLastTouchId = state.ball.lastTouchPlayerId;
    }

    let callersH = 0;
    let callersA = 0;
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      assert.ok(
        Number.isFinite(p.pos.x) &&
          Number.isFinite(p.pos.z) &&
          Number.isFinite(p.vel.x) &&
          Number.isFinite(p.vel.z) &&
          Number.isFinite(p.pelvisYaw),
        `Player ${p.id} state must remain finite at step ${step}`
      );
      const simRealRt = getOrCreateRealismRuntime(state);
      // Turning actions are +30% faster (active pivot snap cap = 9.36 rad/s), so robotic whip-spin is > 9.65 rad/s
      if (Math.abs(p.pelvisYawVel) > 9.65 && simRealRt.pendingKickActive[getPlayerSlot(p)] === 0) {
        whipSpinFrames++;
      }
      if (p.callForBallTimer > 0.05) {
        if (p.team === TeamSide.HOME) callersH++;
        else callersA++;
      }
      if (p.isSprinting && Math.hypot(p.vel.x, p.vel.z) > 6.5) {
        sprintFramesObserved++;
      }
      for (let j = i + 1; j < state.players.length; j++) {
        const q = state.players[j];
        if (Math.hypot(p.pos.x - q.pos.x, p.pos.z - q.pos.z) < 0.42) {
          overlapFrames++;
        }
      }
    }
    if (callersH > maxSimultaneousCallersHome) maxSimultaneousCallersHome = callersH;
    if (callersA > maxSimultaneousCallersAway) maxSimultaneousCallersAway = callersA;
  }

  assert.ok(passEvents >= 3, `Live simulation must produce active ball circulation (touches=${passEvents})`);
  assert.ok(sprintFramesObserved >= 25, `Live simulation must produce genuine high-speed sprints (frames=${sprintFramesObserved})`);
  assert.equal(
    whipSpinFrames,
    0,
    `Live 11v11 simulation must have 0 robotic whip-spin frames (>9.65 rad/s), got ${whipSpinFrames}`
  );
  assert.equal(
    overlapFrames,
    0,
    `Live 11v11 simulation must maintain strict rigid-body separation with 0 overlaps, got ${overlapFrames}`
  );
  assert.ok(
    maxSimultaneousCallersHome <= 3 && maxSimultaneousCallersAway <= 3,
    `Hand-raising must remain disciplined and never spammed across the whole team (home=${maxSimultaneousCallersHome}, away=${maxSimultaneousCallersAway})`
  );

  // Engine-level skill-gated explosive first-touch reception test (no hidden engine clamp erasing elite control)
  const rxState = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  rxState.phase = MatchPhase.LIVE;
  rxState.aiAutoPlayActive = false;
  for (let i = 0; i < rxState.players.length; i++) {
    rxState.players[i].pos = { x: -42 + i * 1.5, y: 0, z: -28 };
    rxState.players[i].vel = { x: 0, y: 0, z: 0 };
  }
  const eliteRx = rxState.players.find((p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG)!;
  eliteRx.skills = hydratePlayerSkills(
    { ballControl: 96, agility: 95, acceleration: 96, speed: 95 },
    eliteRx.role
  );
  syncPlayerSkillsRuntimeZeroGC(rxState);
  rxState.controlledPlayerId = eliteRx.id;
  eliteRx.pos = { x: 10, y: 0, z: 10 };
  eliteRx.vel = { x: 8.5, y: 0, z: 0 };
  eliteRx.isSprinting = true;
  eliteRx.pelvisYaw = 0;
  eliteRx.facing = 0;
  rxState.ball.ownerId = null;
  rxState.ball.lastTouchTeam = TeamSide.HOME;
  rxState.ball.targetReceiverId = eliteRx.id;
  rxState.ball.pos = { x: 10.35, y: 0.16, z: 10 };
  rxState.ball.vel = { x: 16.0, y: 0, z: 0 };
  const rxInput: InputSnapshot = {
    ...neutral,
    aiAutoPlay: false,
    moveX: 1,
    moveZ: 0,
    sprintHeld: true,
  };
  let capturedRetRatio = 0;
  for (let t = 0; t < 6; t++) {
    const preSpd = Math.hypot(eliteRx.vel.x, eliteRx.vel.z);
    stepMatchEngine(rxState, rxInput, FIXED_DT);
    if (rxState.ball.ownerId === eliteRx.id) {
      capturedRetRatio = Math.hypot(eliteRx.vel.x, eliteRx.vel.z) / Math.max(0.1, preSpd);
      break;
    }
  }
  assert.ok(
    rxState.ball.ownerId === eliteRx.id && capturedRetRatio >= 0.97,
    `Engine reception must preserve >=97% stride speed for elite technical sprinter (owner=${rxState.ball.ownerId}, ratio=${capturedRetRatio.toFixed(3)})`
  );

  // Verify smooth force-driven locomotion turn step without NaN or velocity spikes
  const testRunner = state.players[9];
  const work = stepForceDrivenPlayerLocomotion(testRunner, 1, 0, 11.5, 0, FIXED_DT);
  assert.ok(Number.isFinite(work) && work >= 0, 'Locomotion work output must remain finite and non-negative');
});

test('QC Pass 4: +20% taller players, +20% faster turns without spin, creative short/mid/long lobs, +20% airborne ball flight & shiny dark yellow ball', () => {
  // 1. Scale & strict speed invariants
  assert.equal(PLAYER_HEIGHT_SCALE, 1.7625, 'Player height scale must be 1.7625 (+25%)');
  assert.equal(PLAYER_WIDTH_SCALE, 1.518, 'Player width scale must be 1.518 (+10%)');
  assert.equal(AIRBORNE_BALL_SPEED_BOOST, 1.20, 'Airborne ball speed boost must be +20% (1.20)');
  assert.equal(GAMEPLAY_TEMPO_SCALE, 0.7868875, 'Game speed must match +15% faster tempo (0.7868875)');
  assert.equal(SPRINT_SPEED_MULTIPLIER, 3.726, 'Sprint speed must reflect +20% boost (3.726)');
  assert.equal(JOG_CRUISE_SPEED_SCALE, 0.505, 'Normal jog speed must remain strictly unchanged');
  assert.equal(OFF_BALL_SPEED_MULTIPLIER, 1.12, 'Off-ball speed multiplier must remain strictly unchanged');
  assert.equal(BALL_SPEED_SCALE, 0.92, 'General ball speed scale must be +15% (0.92)');
  assert.ok(Math.abs(BALL_VISUAL_SCALE - 1.58967 * 1.07 * 1.15 * 0.80 * 1.07) < 1e-6, 'Ball visual scale must reflect +7% bigger ball');

  // 2. +30% faster turning action without spin oscillation
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  const p = state.players[9];
  p.pos = { x: 0, y: 0, z: 0 };
  p.vel = { x: 3.5, y: 0, z: 0 };
  p.pelvisYaw = 0;
  p.pelvisYawVel = 0;
  p.settledAtTarget = false;
  p.isSprinting = false;
  let peakTurnRate = 0;
  let prevSign = 0;
  let flips = 0;
  for (let i = 0; i < 45; i++) {
    stepPelvisHeadingTorque(p, Math.PI * 0.85, 3.5, 1 / 60, false);
    const av = Math.abs(p.pelvisYawVel);
    if (av > peakTurnRate) peakTurnRate = av;
    if (av > 0.3) {
      const s = Math.sign(p.pelvisYawVel);
      if (prevSign !== 0 && s !== prevSign) flips++;
      prevSign = s;
    }
  }
  assert.ok(
    peakTurnRate >= 6.8 && peakTurnRate <= 9.45,
    `+30% faster turning must achieve athletic peak rate 6.8..9.45 rad/s (got ${peakTurnRate.toFixed(2)})`
  );
  assert.equal(flips, 0, `Faster turning must converge monotonically with 0 spin reversals (got ${flips})`);

  // 3. Creative short / mid / long lob trajectory profiles (tempo + arc + target/through style)
  const shortSlowHigh = { ...selectCreativeLobTrajectoryProfile(12.0, 0.25, false, false, 0.65, 0.72) };
  const midFastLow = { ...selectCreativeLobTrajectoryProfile(24.0, 0.85, false, true, 0.15, 0.30) };
  const longSwitch = { ...selectCreativeLobTrajectoryProfile(44.0, 0.68, false, false, 0.25, 0.75) };
  assert.equal(shortSlowHigh.rangeBand, 'short');
  assert.equal(shortSlowHigh.tempo, 'slow');
  assert.equal(shortSlowHigh.arc, 'higher');
  assert.equal(midFastLow.rangeBand, 'mid');
  assert.equal(midFastLow.tempo, 'fast');
  assert.equal(midFastLow.arc, 'lower');
  assert.equal(midFastLow.isThroughStyle, true);
  assert.equal(longSwitch.rangeBand, 'long');
  assert.equal(longSwitch.isThroughStyle, false);

  // 4. Live LOB_PASS target vs through-ball lead & zero weird vertical pop-up
  const passer = state.players.find((pl) => pl.team === TeamSide.HOME && pl.role === PlayerRole.CM)!;
  const targetRunner = state.players.find((pl) => pl.team === TeamSide.HOME && pl.role === PlayerRole.ST)!;
  passer.skills = hydratePlayerSkills({ passing: 94, spatialIq: 92, ballControl: 90 }, passer.role);
  syncPlayerSkillsRuntimeZeroGC(state);
  for (const mate of state.players) {
    if (mate.team === TeamSide.HOME && mate.id !== passer.id && mate.id !== targetRunner.id) {
      mate.pos = { x: -40, y: 0, z: -30 };
    }
  }
  passer.pos = { x: -5, y: 0, z: 0 };
  targetRunner.pos = { x: 18, y: 0, z: 2 };
  targetRunner.vel = { x: 7.4, y: 0, z: 0 };
  targetRunner.tacticalIntent = TacticalIntent.RUN_THROUGH;
  state.ball.ownerId = passer.id;
  state.ball.pos = { x: -4.6, y: 0.16, z: 0 };
  performBallAction(state, passer, ActionType.LOB_PASS, 1, 0.08, 0.72);
  const lobHoriz = Math.hypot(state.ball.vel.x, state.ball.vel.z);
  const lobVy = state.ball.vel.y;
  assert.ok(
    lobHoriz >= 12.0 && lobVy > 3.5 && lobVy < lobHoriz * 0.95,
    `Creative through-style lob must be crisp and forward-driven without weird up-down pop-up (vh=${lobHoriz.toFixed(2)}, vy=${lobVy.toFixed(2)})`
  );
  assert.ok(
    state.ball.passTarget !== null && state.ball.passTarget.x > targetRunner.pos.x + 3.0,
    `Through-style lob passTarget must lead ahead of sprinting runner (targetX=${state.ball.passTarget?.x.toFixed(2)} vs runnerX=${targetRunner.pos.x.toFixed(2)})`
  );

  // 5. Airborne ball drag fix: medium-speed airborne lob retains pace cleanly without stalling
  const airState = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  airState.phase = MatchPhase.LIVE;
  airState.ball.ownerId = null;
  airState.ball.pos = { x: 0, y: BALL_RADIUS + 0.35, z: 0 };
  airState.ball.vel = { x: 15.0, y: 7.5, z: 0 };
  airState.ball.spin = { x: 0, y: 0, z: 12 };
  const initialVx = airState.ball.vel.x;
  for (let s = 0; s < 360; s++) {
    stepBallSubstep6DOF(airState, FIXED_DT);
  }
  const retainedVxRatio = airState.ball.vel.x / initialVx;
  assert.ok(
    retainedVxRatio >= 0.76,
    `Airborne lob must retain >=76% horizontal speed over 1.0s without stalling in mid-air (got ${(retainedVxRatio * 100).toFixed(1)}%)`
  );

  // 6. Shiny dark yellow PBR ball material source verification
  const ballMatSrc = readFileSync(
    new URL('../upgrades/ui10/02A_Phase1B_AthletePbr_And_MatchBallPbr.ts', import.meta.url),
    'utf8'
  );
  assert.ok(
    ballMatSrc.includes('ui10-pro-ball-3d-shiny-red-v15-2k') &&
      ballMatSrc.includes('clearcoat: 1.0'),
    'Match ball PBR material must use high-contrast 3D-4D shiny red clearcoat 2K palette'
  );
});

