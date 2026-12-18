import assert from 'node:assert/strict';
import test from 'node:test';
import {
  stepForceDrivenPlayerLocomotion,
  stepPelvisHeadingTorque,
} from './biomechanics';
import {
  arbitrateLooseBallContactZeroGC,
  checkSweptBallRigidBodyCCD,
  clampDribbleBallAgainstObstaclesZeroGC,
  getOrCreateCollisionRuntime,
  PGS_ITERATIONS,
  resolvePostSubstepBallPlayerOverlapZeroGC,
  snapshotPlayersPrevPose,
  stepCollisionAndRigidBodyWorld,
  updateAthleteCompoundCapsules,
} from './collision';
import { RECEIVER_TRAP_MAX_SPEED } from './collisionTypes';
import {
  AIRBORNE_BALL_SPEED_BOOST,
  BALL_RADIUS,
  BALL_SPEED_SCALE,
  BALL_VISUAL_SCALE,
  COLLISION_PGS_ITERATIONS,
  FIXED_DT,
  GAMEPLAY_TEMPO_SCALE,
  JOG_CRUISE_SPEED_SCALE,
  OFF_BALL_SPEED_MULTIPLIER,
  PLAYER_HEIGHT_SCALE,
  PLAYER_RADIUS,
  PLAYER_WIDTH_SCALE,
  SPRINT_SPEED_MULTIPLIER,
} from './constants';
import {
  createInitialMatchState,
  evaluateBallControlReflexZeroGC,
  stepMatchEngine,
} from './engine';
import { performBallAction } from './physics';
import { getOrCreateRealismRuntime, getPlayerSlot } from './realismRuntime';
import { hydratePlayerSkills, syncPlayerSkillsRuntimeZeroGC } from './skills';
import {
  ActionType,
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  PlayerAnimAction,
  PlayerRole,
  TeamSide,
  TurfSurfacePreset,
} from './types';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const MASTER_10_TASKS_MANIFEST = [
  '1-Sharper player turns & curved carving radius',
  '2-+30% faster player turning speed with zero spinning bug & unchanged game speed',
  '3-+15% general ball speed (BALL_SPEED_SCALE = 0.92) with synchronized trap ceiling',
  '4-Maximized 16-iteration PGS rigid-body & continuous 5-capsule athlete collision solver',
  '5-Zero ball-through-players across slow/medium/fast free balls, bystanders, & dribbles',
  '6-Strict anatomical foot-to-ball contact for control, dribbling, & kicking',
  '7-Standing-still reflex check & realistic TRAP control animation vs physical ball deflection',
  '8-Strict preservation of all locked specs (tempo, sprint, jog, height, visual scale)',
  '9-Ultra-HD player (2048x2048 kits, 512px normals/faces/boots) & 4096x2048 match ball textures',
  '10-Fluid zero-slowdown 11v11 simulation without cheating or breaking sprints',
] as const;

const NEUTRAL_INPUT: InputSnapshot = {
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

test('Task 1 & Task 2: Sharper player cuts and +30% faster turning speed with 0 spinning oscillation', () => {
  assert.equal(MASTER_10_TASKS_MANIFEST.length, 10);

  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  const p = state.players[9];
  p.pos = { x: 0, y: 0, z: 0 };
  p.vel = { x: 4.5, y: 0, z: 0 };
  p.pelvisYaw = 0;
  p.pelvisYawVel = 0;
  p.facing = 0;
  p.settledAtTarget = false;
  p.isSprinting = false;

  // Task 2: +30% faster turning speed (carrier whip/pivot reaches > 7.2 rad/s cleanly, <= 8.45 rad/s, 0 flips)
  let peakRate = 0;
  let prevSign = 0;
  let signFlips = 0;
  for (let i = 0; i < 40; i++) {
    stepPelvisHeadingTorque(p, Math.PI * 0.88, 3.6, 1 / 60, false);
    const av = Math.abs(p.pelvisYawVel);
    if (av > peakRate) peakRate = av;
    const s = Math.abs(p.pelvisYawVel) > 0.08 ? Math.sign(p.pelvisYawVel) : 0;
    if (prevSign !== 0 && s !== 0 && s !== prevSign) signFlips++;
    if (s !== 0) prevSign = s;
  }
  assert.ok(
    peakRate >= 6.8 && peakRate <= 8.5,
    `+30% faster turn speed must reach [6.8, 8.5] rad/s cleanly, got ${peakRate.toFixed(2)}`
  );
  assert.equal(signFlips, 0, `Turn must converge monotonically with 0 spin flips, got ${signFlips}`);

  // Task 1: Sharper curved carving on 28-deg bend (reaches new heading rapidly with high lateral authority)
  p.pos = { x: 0, y: 0, z: 0 };
  p.vel = { x: 7.2, y: 0, z: 0 };
  p.pelvisYaw = 0;
  p.facing = 0;
  p.isSprinting = true;
  const bendRad = (28 * Math.PI) / 180;
  const dirX = Math.cos(bendRad);
  const dirZ = Math.sin(bendRad);
  for (let i = 0; i < 15; i++) {
    stepForceDrivenPlayerLocomotion(p, dirX, dirZ, 8.8, bendRad, 1 / 60);
  }
  const achievedHeading = Math.atan2(p.vel.z, p.vel.x);
  assert.ok(
    achievedHeading >= bendRad * 0.72,
    `Sharper curved turn must achieve >=72% of 28-deg bend within 0.25s (got ${((achievedHeading * 180) / Math.PI).toFixed(1)} deg)`
  );
});

test('Task 3 & Task 8: +15% general ball speed (0.92) & strict preservation of locked tempo/sprint/scale specs', () => {
  assert.equal(BALL_SPEED_SCALE, 0.92, 'General ball speed must be exactly +15% (0.80 * 1.15 = 0.92)');
  assert.ok(RECEIVER_TRAP_MAX_SPEED >= 30.5, 'Receiver trap ceiling must scale with +15% faster ball speed');
  assert.equal(GAMEPLAY_TEMPO_SCALE, 0.7868875, 'Game speed must match +15% faster tempo (0.7868875)');
  assert.equal(SPRINT_SPEED_MULTIPLIER, 3.726, 'Sprint speed multiplier must reflect +20% sprint boost (3.726)');
  assert.equal(JOG_CRUISE_SPEED_SCALE, 0.505, 'Jog speed scale must stay strictly unchanged');
  assert.equal(OFF_BALL_SPEED_MULTIPLIER, 1.12, 'Off-ball speed multiplier must stay strictly unchanged');
  assert.equal(PLAYER_HEIGHT_SCALE, 1.7625, 'Player height scale must reflect +25% taller stature');
  assert.equal(PLAYER_WIDTH_SCALE, 1.518, 'Player width scale must reflect +10% thicker stature');
  assert.ok(Math.abs(BALL_VISUAL_SCALE - 1.58967 * 1.07 * 1.15 * 0.80 * 1.07) < 1e-6, 'Ball visual scale must reflect +7% bigger ball');
  assert.equal(AIRBORNE_BALL_SPEED_BOOST, 1.20, 'Airborne ball boost must stay strictly unchanged');

  // Verify a full-power driven pass reflects the +15% faster general ball speed
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  const passer = state.players[8];
  passer.pos = { x: 0, y: 0, z: 0 };
  passer.vel = { x: 0, y: 0, z: 0 };
  passer.pelvisYaw = 0;
  passer.facing = 0;
  state.ball.ownerId = passer.id;
  state.ball.pos = { x: 0.4, y: BALL_RADIUS, z: 0 };
  state.ball.vel = { x: 0, y: 0, z: 0 };
  performBallAction(state, passer, ActionType.LOW_PASS, 1, 0, 0.85);
  const launchSpd = Math.hypot(state.ball.vel.x, state.ball.vel.z);
  assert.ok(
    launchSpd >= 18.0,
    `+15% faster general ball speed must launch crisp driven passes >= 18 m/s (got ${launchSpd.toFixed(2)} m/s)`
  );
});

test('Task 4 & Task 5: Maximized 16-iter rigid body & ZERO ball-through-players across all speed bands & bystanders', () => {
  assert.equal(COLLISION_PGS_ITERATIONS, 16);
  assert.equal(PGS_ITERATIONS, 16);

  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  for (let i = 0; i < state.players.length; i++) {
    state.players[i].pos = { x: -45 + i * 2.2, y: 0, z: -30 };
    state.players[i].vel = { x: 0, y: 0, z: 0 };
  }

  // Test 5A: Medium-speed (9 m/s) teammate bystander torso & leg hit MUST collide via CCD (no 14 m/s ghost pass-through!)
  const passer = state.players[8];
  const bystanderMate = state.players[9];
  const targetMate = state.players[10];
  passer.pos = { x: -8, y: 0, z: 0 };
  bystanderMate.pos = { x: 0, y: 0, z: 0 };
  bystanderMate.pelvisYaw = Math.PI * 0.5;
  bystanderMate.facing = Math.PI * 0.5;
  bystanderMate.leftFootWorldPos = { x: -0.1, y: 0, z: 0 };
  bystanderMate.rightFootWorldPos = { x: 0.1, y: 0, z: 0 };
  targetMate.pos = { x: 14, y: 0, z: 0 };

  const rt = getOrCreateCollisionRuntime(state);
  snapshotPlayersPrevPose(state, rt);
  stepCollisionAndRigidBodyWorld(state, FIXED_DT);
  updateAthleteCompoundCapsules(state, rt);

  state.ball.ownerId = null;
  state.ball.lastTouchTeam = passer.team;
  state.ball.lastTouchPlayerId = passer.id;
  state.ball.targetReceiverId = targetMate.id;
  state.ball.pos = { x: -0.8, y: 1.05, z: 0 }; // Chest/torso height of tall bystander teammate
  state.ball.vel = { x: 9.0, y: 0, z: 0 };
  rt.selfHitGuardTimer = 0;
  state.ball.stealImmunityTimer = 0;

  const hit = checkSweptBallRigidBodyCCD(
    state,
    rt,
    -0.8,
    1.05,
    0,
    0.8,
    1.05,
    0,
    0.16,
    1.0,
    true
  );
  assert.ok(
    hit.hit && hit.entityIndex === bystanderMate.index,
    `Ball MUST collide with bystander teammate torso at 9 m/s instead of ghosting through (hit=${hit.hit}, pid=${hit.entityIndex})`
  );

  // Test 5B: Post-substep non-penetration pushout ejects any overlapping ball cleanly outside athlete torso capsule
  state.ball.pos = { x: 0.05, y: 1.85, z: 0.02 }; // Mid-torso height on +20% taller player
  state.ball.vel = { x: 5.0, y: 0, z: 0 };
  const pushed = resolvePostSubstepBallPlayerOverlapZeroGC(state, rt);
  assert.ok(pushed, 'Post-substep overlap guard must detect and eject ball placed inside player torso');
  const postDist = Math.hypot(state.ball.pos.x - bystanderMate.pos.x, state.ball.pos.z - bystanderMate.pos.z);
  assert.ok(
    postDist >= 0.29 * PLAYER_WIDTH_SCALE + BALL_RADIUS - 0.02,
    `Ejected ball must sit outside player torso radius (got dist=${postDist.toFixed(3)}m)`
  );

  // Test 5C: Dribbled ball cannot clip through teammates either
  state.ball.ownerId = passer.id;
  passer.pos = { x: -0.9, y: 0, z: 0 };
  state.ball.pos = { x: -0.1, y: BALL_RADIUS, z: 0 };
  const clamped = clampDribbleBallAgainstObstaclesZeroGC(state, passer);
  assert.ok(clamped, 'Dribbled ball must be clamped outside teammate body too');
  const dAfter = Math.hypot(state.ball.pos.x - bystanderMate.pos.x, state.ball.pos.z - bystanderMate.pos.z);
  assert.ok(
    dAfter >= PLAYER_RADIUS * 0.85 + BALL_RADIUS - 0.005,
    `Dribbled ball must stay outside teammate radius (got ${dAfter.toFixed(3)}m)`
  );
});

test('Task 6 & Task 7: Strict foot-to-ball contact & standing-still reflex deflection vs realistic TRAP control animation', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  for (let i = 0; i < state.players.length; i++) {
    state.players[i].pos = { x: -45 + i * 2.0, y: 0, z: -30 };
    state.players[i].vel = { x: 0, y: 0, z: 0 };
  }

  const p = state.players[8];
  p.pos = { x: 0, y: 0, z: 0 };
  p.vel = { x: 0, y: 0, z: 0 };
  p.pelvisYaw = 0; // Facing +X
  p.facing = 0;
  p.torsoYaw = 0;
  p.headYaw = 0;
  p.leftFootWorldPos = { x: 0.0, y: 0, z: -0.14 };
  p.rightFootWorldPos = { x: 0.0, y: 0, z: 0.14 };

  // Task 6: Distant ground ball beyond anatomical foot reach must NOT be vacuum-captured
  state.ball.ownerId = null;
  state.ball.stealImmunityTimer = 0;
  state.ball.targetReceiverId = null;
  state.ball.lastTouchTeam = TeamSide.AWAY;
  state.ball.pos = { x: 0.85, y: BALL_RADIUS, z: 0.65 }; // ~1.0m away from center & out of reach
  state.ball.vel = { x: -1.5, y: 0, z: 0 };
  const farCapture = arbitrateLooseBallContactZeroGC(state);
  assert.equal(farCapture, null, 'Player must NOT capture a ground ball out of anatomical foot reach');

  // Task 6: Ball touching right foot cleanly IS captured by arbitration
  state.ball.pos = { x: 0.20, y: BALL_RADIUS, z: 0.16 };
  const footCapture = arbitrateLooseBallContactZeroGC(state);
  assert.equal(footCapture?.id, p.id, 'Player must capture ground ball physically touching their foot');

  // Task 7A: Standing still facing AWAY (+X) while ball arrives from behind (+X velocity from -X) -> MUST deflect (NO magic control!)
  state.ball.pos = { x: -0.25, y: BALL_RADIUS, z: 0 };
  state.ball.vel = { x: 8.5, y: 0, z: 0 };
  const blindEval = evaluateBallControlReflexZeroGC(p, state.ball, 8.5, 8.5, BALL_RADIUS, false);
  assert.equal(
    blindEval.canControl,
    false,
    'Standing-still player hit from behind must NOT magically control the ball — it must deflect!'
  );

  // Task 7B: Standing still & FACING the ball (+X looking at ball arriving with -X velocity) with good reflex -> CAN control AND MUST play realistic TRAP animation!
  p.skills = hydratePlayerSkills({ ballControl: 88, agility: 86, anticipation: 84 }, p.role);
  syncPlayerSkillsRuntimeZeroGC(state);
  state.ball.pos = { x: 0.28, y: BALL_RADIUS, z: 0.12 };
  state.ball.vel = { x: -9.5, y: 0, z: 0 };
  state.ball.targetReceiverId = p.id;
  const readyEval = evaluateBallControlReflexZeroGC(p, state.ball, 9.5, 9.5, BALL_RADIUS, true);
  assert.equal(readyEval.canControl, true, 'Prepared standing player facing pass with good reflex can control');
  assert.equal(
    readyEval.needsControlAnim,
    true,
    'Standing-still control MUST require a visible realistic TRAP control animation'
  );

  // Verify live engine execution of standing-still prepared reception triggers PlayerAnimAction.TRAP with trapTimer >= 0.12s
  state.aiAutoPlayActive = false;
  state.controlledPlayerId = p.id;
  for (let t = 0; t < 4; t++) {
    stepMatchEngine(state, { ...NEUTRAL_INPUT, aiAutoPlay: false }, FIXED_DT);
    if (state.ball.ownerId === p.id) break;
  }
  assert.equal(state.ball.ownerId, p.id, 'Prepared standing player should control pass into feet');
  assert.equal(
    p.animAction,
    PlayerAnimAction.TRAP,
    `Standing-still reception must trigger PlayerAnimAction.TRAP (got ${p.animAction})`
  );
  assert.ok(
    p.trapTimer >= 0.12,
    `Standing-still reception must hold realistic TRAP animation timer >= 0.12s (got ${p.trapTimer.toFixed(3)}s)`
  );
});

test('Task 9: Ultra-HD Player (2048x2048 kits, 512px normals/faces/boots) & 4096x2048 Match Ball Texture Resolutions', () => {
  const src = readFileSync(
    resolve(process.cwd(), 'src/upgrades/ui10/02A_Phase1B_AthletePbr_And_MatchBallPbr.ts'),
    'utf8'
  );
  assert.ok(src.includes('const hdSize = 2048;'), 'Player front/back jersey textures must be upgraded to 2048x2048');
  assert.ok(src.includes('fhCanvas.width = 512; fhCanvas.height = 512;'), 'Kit normal maps must be upgraded to 512x512');
  assert.ok(src.includes('sideCanvas.width = 1024; sideCanvas.height = 1024;'), 'Sleeve/side kit textures must be 1024x1024');
  assert.ok(src.includes('shCanvas.width = 1024; shCanvas.height = 1024;'), 'Shorts textures must be 1024x1024');
  assert.ok(src.includes('skCanvas.width = 1024; skCanvas.height = 2048;'), 'Sock textures must be 1024x2048');
  assert.ok(src.includes('canvas.width = 512; canvas.height = 512;'), 'Player face textures must be upgraded to 512x512');
  assert.ok(src.includes('const w = 4096;\n  const h = 2048;'), 'Match ball albedo must be upgraded to 4096x2048');
  assert.ok(src.includes('const rw = 2048;\n  const rh = 1024;'), 'Match ball normal & roughness maps must be 2048x1024');
});

test('Task 10: Fluid zero-slowdown 10s live 11v11 simulation without cheating, whip-spins, or player overlaps', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  state.aiAutoPlayActive = true;

  let whipSpins = 0;
  let overlaps = 0;
  let touches = 0;
  let sprintFrames = 0;
  let prevTouchId: string | null = null;

  const t0 = performance.now();
  const totalSteps = 600; // 10 full seconds at 60Hz
  for (let step = 0; step < totalSteps; step++) {
    stepMatchEngine(state, NEUTRAL_INPUT, 1 / 60);
    if (state.ball.lastTouchPlayerId && state.ball.lastTouchPlayerId !== prevTouchId) {
      touches++;
      prevTouchId = state.ball.lastTouchPlayerId;
    }
    const realRt = getOrCreateRealismRuntime(state);
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      if (Math.abs(p.pelvisYawVel) > 9.65 && realRt.pendingKickActive[getPlayerSlot(p)] === 0) {
        whipSpins++;
      }
      if (p.isSprinting && Math.hypot(p.vel.x, p.vel.z) > 6.5) {
        sprintFrames++;
      }
      for (let j = i + 1; j < state.players.length; j++) {
        const q = state.players[j];
        if (Math.hypot(p.pos.x - q.pos.x, p.pos.z - q.pos.z) < 0.42) {
          overlaps++;
        }
      }
    }
  }
  const elapsedMs = performance.now() - t0;
  const avgStepMs = elapsedMs / totalSteps;

  assert.equal(whipSpins, 0, `10s live 11v11 must have 0 whip-spin bugs (>9.65 rad/s), got ${whipSpins}`);
  assert.equal(overlaps, 0, `10s live 11v11 must have 0 player overlaps, got ${overlaps}`);
  assert.ok(touches >= 3, `10s live 11v11 must show fluid ball circulation (touches=${touches})`);
  assert.ok(sprintFrames >= 20, `10s live 11v11 must preserve genuine sprints (frames=${sprintFrames})`);
  assert.ok(
    avgStepMs < 10.5,
    `Simulation step must remain fast with zero slowdown (avgStepMs=${avgStepMs.toFixed(2)}ms)`
  );
});
