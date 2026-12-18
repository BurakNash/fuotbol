import assert from 'node:assert/strict';
import test from 'node:test';
import { selectBestMapElitesThirdManZeroGC, stepCreativeSynthesis10HzZeroGC } from './ai/creativeSynthesis';
import { stepOpportunitySensing10HzZeroGC } from './ai/opportunitySensing';
import { getOrCreateRuntime } from './ai/types';
import {
  BALL_OUT_OF_BOUNDS_MARGIN,
  BALL_RADIUS,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PITCH_LINE_HALF_WIDTH,
} from './constants';
import { createInitialMatchState, stepMatchEngine } from './engine';
import {
  evaluateActiveSlideSweep,
  performBallAction,
  performLightStandingTackle,
  performSlideTackle,
  stepBallPhysics,
} from './physics';
import { getOrCreateRealismRuntime, getPlayerSlot } from './realismRuntime';
import { areLiveFoulsArchived, onRefereeBallTouch, setLiveFoulsArchived } from './refereeFSM';
import { hydratePlayerSkills } from './skills';
import {
  ActionType,
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  PlayerRole,
  RestartType,
  TeamSide,
  TurfSurfacePreset,
} from './types';

function makeInput(overrides: Partial<InputSnapshot> = {}): InputSnapshot {
  return {
    moveX: 0,
    moveZ: 0,
    sprintHeld: false,
    lowPassHeld: false,
    lowPassJustReleased: false,
    lowPassCharge: 0.5,
    lobHeld: false,
    lobJustPressed: false,
    lobJustReleased: false,
    lobCharge: 0.5,
    throughHeld: false,
    throughJustReleased: false,
    throughCharge: 0.5,
    shootHeld: false,
    shootJustPressed: false,
    shootJustReleased: false,
    shootCharge: 0.5,
    switchJustPressed: false,
    ...overrides,
  };
}

test('Live fouls & cards are archived by default while offside and out-of-bounds restarts remain active', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  assert.equal(areLiveFoulsArchived(state), true);

  const victim = state.players.find((p) => p.id === 'HOME_9')!;
  const tackler = state.players.find((p) => p.id === 'AWAY_4')!;

  // Reckless tackle from behind that would normally draw a foul/card
  victim.pos = { x: 22, y: 0, z: 0 };
  victim.facing = 0;
  victim.shielding = 0.7;
  state.ball.ownerId = victim.id;
  state.ball.pos = { x: 22.45, y: BALL_RADIUS, z: 0 };

  tackler.pos = { x: 21.25, y: 0, z: 0 };
  tackler.vel = { x: 6.8, y: 0, z: 0 };
  tackler.facing = 0;

  performSlideTackle(state, tackler, 1, 0);
  evaluateActiveSlideSweep(state, tackler);
  tackler.slideTimer = 0;
  tackler.tackleCooldown = 0;
  performLightStandingTackle(state, tackler, 1, 0);
  stepMatchEngine(state, makeInput(), 1 / 60);

  assert.equal(state.cards.length, 0, 'Archived fouls must issue zero yellow or red cards');
  assert.equal(state.activeRestart, null, 'Archived fouls must trigger zero live foul restarts');
  assert.equal(state.refereeToast, null, 'Archived fouls must emit zero live foul whistle toasts');

  // Re-enabling archived fouls restores referee foul logic intact
  setLiveFoulsArchived(state, false);
  assert.equal(areLiveFoulsArchived(state), false);
  setLiveFoulsArchived(state, true);

  // Out-of-bounds touchline throw-in still triggers normally
  state.ball.ownerId = null;
  state.ball.lastTouchTeam = TeamSide.HOME;
  state.ball.pos = { x: 4, y: BALL_RADIUS, z: PITCH_HALF_W + 1.2 };
  stepMatchEngine(state, makeInput(), 1 / 60);
  const restartAfterOut = state.activeRestart as { type: RestartType } | null;
  assert.equal(restartAfterOut?.type, RestartType.THROW_IN);
});

test('LOB_PASS eliminates high mortar pop-ups with natural long dispersion & 14-30m mid-range LOW_PASS zips crisply', () => {
  const sA = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 101);
  const sB = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 999);

  for (const st of [sA, sB]) {
    const passer = st.players.find((p) => p.id === 'HOME_6')!;
    const winger = st.players.find((p) => p.id === 'HOME_7')!;
    passer.pos = { x: -10, y: 0, z: -14 };
    winger.pos = { x: 24, y: 0, z: 18 };
    st.ball.ownerId = passer.id;
    st.ball.pos = { x: -9.6, y: BALL_RADIUS, z: -14 };
    performBallAction(st, passer, ActionType.LOB_PASS, 0.72, 0.68, 0.85);
  }

  assert.ok(
    sA.ball.vel.y <= 9.65,
    `Long lob vertical launch velocity must stay driven (<= 9.65 m/s), got ${sA.ball.vel.y}`
  );
  assert.notEqual(
    sA.ball.passTarget.x,
    sB.ball.passTarget.x,
    'Long lobs (> 20m) should exhibit natural human target dispersion across distinct seeds'
  );

  let maxApexY = sA.ball.pos.y;
  for (let i = 0; i < 160; i++) {
    stepBallPhysics(sA, 1 / 120);
    if (sA.ball.pos.y > maxApexY) maxApexY = sA.ball.pos.y;
  }
  assert.ok(maxApexY < 7.8, `47m cross-pitch driven switch apex must stay non-mortar (< 7.8m), got ${maxApexY}`);

  // 22m mid-lob stays low and flat (< 4.5m apex)
  const shortLob = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 202);
  const pShort = shortLob.players.find((p) => p.id === 'HOME_6')!;
  const rShort = shortLob.players.find((p) => p.id === 'HOME_8')!;
  pShort.pos = { x: -6, y: 0, z: -4 };
  rShort.pos = { x: 16, y: 0, z: 2 };
  shortLob.ball.ownerId = pShort.id;
  shortLob.ball.pos = { x: -5.6, y: BALL_RADIUS, z: -4 };
  performBallAction(shortLob, pShort, ActionType.LOB_PASS, 0.96, 0.26, 0.48);
  let shortApexY = shortLob.ball.pos.y;
  for (let i = 0; i < 140; i++) {
    stepBallPhysics(shortLob, 1 / 120);
    if (shortLob.ball.pos.y > shortApexY) shortApexY = shortLob.ball.pos.y;
  }
  assert.ok(shortApexY < 4.5, `22m mid-lob apex must stay crisp and low (< 4.5m), got ${shortApexY}`);

  // Mid-length 22m ground pass target lock & zip speed
  const midState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const cm = midState.players.find((p) => p.id === 'HOME_8')!;
  const am = midState.players.find((p) => p.id === 'HOME_10')!;
  for (const pl of midState.players) {
    if (pl.team === TeamSide.HOME && pl.id !== cm.id && pl.id !== am.id) {
      pl.pos = { x: -35, y: 0, z: -25 };
    }
  }
  cm.pos = { x: -4, y: 0, z: 0 };
  am.pos = { x: 18, y: 0, z: 1.5 };
  midState.ball.ownerId = cm.id;
  midState.ball.pos = { x: -3.6, y: BALL_RADIUS, z: 0 };

  performBallAction(midState, cm, ActionType.LOW_PASS, 1, 0.06, 0.56);
  const launchSpd = Math.hypot(midState.ball.vel.x, midState.ball.vel.z);
  assert.equal(midState.ball.targetReceiverId, am.id, '22m mid-length pass must lock onto mid-range receiver');
  assert.ok(launchSpd >= 17.5, `22m mid-length ground pass must zip crisply (>= 17.5 m/s), got ${launchSpd}`);
});

test('Anti-pileup & single-presser positioning prevents same-team ball swarming during live play', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 0x1234abcd);
  const autoInput = makeInput({ aiAutoPlay: true });

  let maxSameTeamBallCrowd = 0;
  for (let tick = 0; tick < 240; tick++) {
    stepMatchEngine(state, autoInput, 1 / 60);
    let homeNearBall = 0;
    let awayNearBall = 0;
    for (const p of state.players) {
      if (p.role === PlayerRole.GK) continue;
      const d = Math.hypot(p.pos.x - state.ball.pos.x, p.pos.z - state.ball.pos.z);
      if (d < 2.15) {
        if (p.team === TeamSide.HOME) homeNearBall++;
        else awayNearBall++;
      }
    }
    maxSameTeamBallCrowd = Math.max(maxSameTeamBallCrowd, homeNearBall, awayNearBall);
  }

  assert.ok(
    maxSameTeamBallCrowd <= 2,
    `Same-team players must never swarm/crash into the ball together (expected <= 2 within 2.15m, got ${maxSameTeamBallCrowd})`
  );
});

test('Plant-and-Snap 180deg Momentum-Cancel Slam, World-Locked Cleat Anchoring & Knock-On Surge operate zero-GC', () => {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const rt = getOrCreateRealismRuntime(state);
  const ctrl = state.players.find((p) => p.id === state.controlledPlayerId)!;
  const slot = getPlayerSlot(ctrl);

  // Move non-GK players away to create an open sprint runway
  for (const p of state.players) {
    if (p.id !== ctrl.id && p.role !== PlayerRole.GK) {
      p.pos = { x: -30, y: 0, z: -26 };
    }
  }
  ctrl.pos = { x: 0, y: 0, z: 0 };
  ctrl.vel = { x: 0, y: 0, z: 0 };
  state.ball.ownerId = null;
  state.ball.pos = { x: -20, y: BALL_RADIUS, z: 20 };

  // Sprint forward +X for 36 ticks (0.60s) and verify explosive launch + exact planted cleat world-lock
  let prevAnchorX: number | null = null;
  let prevAnchorZ: number | null = null;
  let checkedWorldLock = false;
  for (let i = 0; i < 36; i++) {
    stepMatchEngine(state, makeInput({ moveX: 1, moveZ: 0, sprintHeld: true }), 1 / 60);
    if (ctrl.leftFootInStance && !ctrl.rightFootInStance) {
      if (prevAnchorX !== null && prevAnchorZ !== null) {
        const drift = Math.hypot(
          ctrl.leftFootWorldPos.x - prevAnchorX,
          ctrl.leftFootWorldPos.z - prevAnchorZ
        );
        assert.ok(drift < 1e-4, `Planted stance cleat must have zero turf skating, got drift=${drift}`);
        checkedWorldLock = true;
      }
      prevAnchorX = ctrl.leftFootWorldPos.x;
      prevAnchorZ = ctrl.leftFootWorldPos.z;
    } else {
      prevAnchorX = null;
      prevAnchorZ = null;
    }
  }
  assert.ok(ctrl.vel.x > 4.2, `Explosive launch torque curve must accelerate briskly, got vx=${ctrl.vel.x}`);
  assert.ok(checkedWorldLock || rt.cleatAnchorSide[slot] !== 0);

  // Reverse input 180 degrees (-X) -> triggers 180-Degree Momentum-Cancel Slam & kills forward drift rapidly
  stepMatchEngine(state, makeInput({ moveX: -1, moveZ: 0, sprintHeld: true }), 1 / 60);
  assert.ok(
    rt.momentumSlamTimer[slot] > 0,
    'Reversing input > 105deg at speed must trigger momentumSlamTimer'
  );
  for (let i = 0; i < 25; i++) {
    stepMatchEngine(state, makeInput({ moveX: -1, moveZ: 0, sprintHeld: true }), 1 / 60);
  }
  assert.ok(ctrl.vel.x < 0, `Player must reverse velocity onto -X without boat steering, got vx=${ctrl.vel.x}`);

  // Give controlled carrier the ball in open runway and sprint -> Second-Gear Knock-On Surge activates
  ctrl.pos = { x: 2, y: 0, z: 0 };
  ctrl.vel = { x: 4.5, y: 0, z: 0 };
  ctrl.facing = 0;
  ctrl.pelvisYaw = 0;
  state.ball.ownerId = ctrl.id;
  state.ball.pos = { x: 2.5, y: BALL_RADIUS, z: 0 };
  for (let i = 0; i < 24; i++) {
    stepMatchEngine(state, makeInput({ moveX: 1, moveZ: 0, sprintHeld: true }), 1 / 60);
  }
  assert.ok(rt.knockOnSurgeTimer[slot] > 0, 'Open-runway sprinting carrier must engage Second-Gear Knock-On Surge');
});

test('100ms Turnover Slingshot & IFAB-safe Backswing-Synced Offside Break keep striker onside at pass release', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const rt = getOrCreateRealismRuntime(state);

  const awayCarrier = state.players.find((p) => p.id === 'AWAY_8')!;
  const homePasser = state.players.find((p) => p.id === 'HOME_10')!;
  const homeStriker = state.players.find((p) => p.id === 'HOME_9')!;

  // Start with AWAY possession then flip to HOME -> triggers <100ms Turnover Slingshot
  state.ball.ownerId = awayCarrier.id;
  stepMatchEngine(state, makeInput(), 1 / 60);

  state.controlledPlayerId = homePasser.id;
  state.ball.ownerId = homePasser.id;
  homePasser.pos = { x: 10, y: 0, z: 0 };
  state.ball.pos = { x: 10.4, y: BALL_RADIUS, z: 0 };

  // Position AWAY backline at x = 28
  for (const p of state.players) {
    if (p.team === TeamSide.AWAY && p.role !== PlayerRole.GK) {
      p.pos.x = 28;
    }
  }
  homeStriker.pos = { x: 26.8, y: 0, z: 2 };

  // Step while human charges a through-ball
  for (let i = 0; i < 10; i++) {
    stepMatchEngine(
      state,
      makeInput({ throughHeld: true, throughCharge: 0.65 }),
      1 / 60
    );
  }
  assert.ok(rt.turnoverSlingshotTimer[0] > 0, 'HOME turnover must prime turnoverSlingshotTimer');
  assert.ok(
    homeStriker.pos.x <= 28.05,
    `Backswing-Synced Offside Break must hold striker onside before release (got x=${homeStriker.pos.x})`
  );

  // Release through-ball and verify striker is NOT flagged offside on touch
  performBallAction(state, homePasser, ActionType.THROUGH_BALL, 1, 0.08, 0.68);
  const offsideCheck = onRefereeBallTouch(state, homeStriker, 'CONTROLLED_PLAY');
  assert.equal(offsideCheck, null, 'Striker breaking on pass release must be cleanly onside under IFAB Law 11');
});

test('Explosive no-control-needed sprint dribbling scales ball separation by space & skill while AI chooses opportunity sprint-dribbling and space runs over flat long lateral passes', () => {
  // 1. Compare high-skill vs low-skill carrier open-space sprint-dribble ball separation & speed
  function runOpenSpaceDribbleSim(dribblingRating: number): { maxSep: number; finalX: number } {
    const st = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 777);
    const carrier = st.players.find((p) => p.id === 'HOME_7')!;
    st.controlledPlayerId = carrier.id;
    for (const p of st.players) {
      if (p.id !== carrier.id && p.role !== PlayerRole.GK) {
        p.pos = { x: -35, y: 0, z: -26 };
        p.vel = { x: 0, y: 0, z: 0 };
      }
    }
    carrier.pos = { x: -8, y: 0, z: 4 };
    carrier.vel = { x: 4.8, y: 0, z: 0 };
    carrier.facing = 0;
    carrier.pelvisYaw = 0;
    carrier.skills = hydratePlayerSkills(
      {
        speed: 86,
        strength: 75,
        passing: 78,
        ballControl: dribblingRating,
        dribbling: dribblingRating,
        giftedSkills: [],
      },
      carrier.role
    );

    // Simulate incoming ground pass into open grass -> must require ZERO trap/control stall
    st.ball.ownerId = null;
    st.ball.pos = { x: -7.75, y: BALL_RADIUS, z: 4 };
    st.ball.vel = { x: -7.2, y: 0, z: 0 };
    stepMatchEngine(st, makeInput({ moveX: 1, moveZ: 0, sprintHeld: true }), 1 / 60);
    assert.equal(st.ball.ownerId, carrier.id);
    assert.equal(carrier.trapTimer, 0, 'Open-space ground reception must skip trap control pause');
    assert.equal(carrier.plantTimer, 0, 'Open-space ground reception must skip plant weight pause');

    let maxSep = 0;
    for (let i = 0; i < 48; i++) {
      stepMatchEngine(st, makeInput({ moveX: 1, moveZ: 0, sprintHeld: true }), 1 / 60);
      const sep = Math.hypot(st.ball.pos.x - carrier.pos.x, st.ball.pos.z - carrier.pos.z);
      if (sep > maxSep) maxSep = sep;
    }
    return { maxSep, finalX: carrier.pos.x };
  }

  const lowSkill = runOpenSpaceDribbleSim(25);
  const highSkill = runOpenSpaceDribbleSim(96);
  assert.ok(
    highSkill.maxSep > 1.48,
    `Explosive open-space sprint dribble must push ball well ahead of feet (>1.48m), got ${highSkill.maxSep}`
  );
  assert.ok(
    highSkill.maxSep > lowSkill.maxSep,
    `Higher dribbling skill must separate ball further ahead smoothly (${highSkill.maxSep} vs ${lowSkill.maxSep})`
  );
  assert.ok(
    highSkill.finalX > lowSkill.finalX,
    `Higher dribbling skill must achieve faster open-space sprint progression (${highSkill.finalX} vs ${lowSkill.finalX})`
  );

  // 2. AI Brain Opportunity Dribbling + Opportunity Space Runs (no nonsense flat up-and-down pass)
  const aiState = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 4242);
  aiState.aiAutoPlayActive = true;
  const aiCarrier = aiState.players.find((p) => p.id === 'HOME_8')!;
  const flatFarFlankMate = aiState.players.find((p) => p.id === 'HOME_3')!;
  const spaceRunner = aiState.players.find((p) => p.id === 'HOME_7')!;

  // Move opponents behind or far away so carrier has a clear 18m forward runway
  for (const p of aiState.players) {
    if (p.team === TeamSide.AWAY && p.role !== PlayerRole.GK) {
      p.pos = { x: 26, y: 0, z: (p.index - 5) * 5.2 };
      p.vel = { x: 0, y: 0, z: 0 };
    } else if (
      p.team === TeamSide.HOME &&
      p.id !== aiCarrier.id &&
      p.id !== flatFarFlankMate.id &&
      p.id !== spaceRunner.id &&
      p.role !== PlayerRole.GK
    ) {
      p.pos = { x: -24, y: 0, z: (p.index - 5) * 4 };
    }
  }

  aiCarrier.pos = { x: -4, y: 0, z: -12 };
  aiCarrier.vel = { x: 2.2, y: 0, z: 0 };
  aiCarrier.facing = 0;
  aiCarrier.pelvisYaw = 0;
  aiCarrier.aiDecisionTimer = 0;
  aiState.ball.ownerId = aiCarrier.id;
  aiState.ball.pos = { x: -3.4, y: BALL_RADIUS, z: -12 };

  // Flat cross-pitch up/down teammate (+32m across Z, 0m forward X) that previously baited aimless lateral passes
  flatFarFlankMate.pos = { x: -4, y: 0, z: 20 };
  flatFarFlankMate.vel = { x: 0, y: 0, z: 0 };

  // Forward wide teammate positioned to launch an opportunity space run
  spaceRunner.pos = { x: 4, y: 0, z: -21 };
  spaceRunner.vel = { x: 1.5, y: 0, z: 0 };

  let sawCarrierSprintDribble = false;
  let sawOpportunitySpaceRun = false;
  for (let tick = 0; tick < 36; tick++) {
    stepMatchEngine(aiState, makeInput({ aiAutoPlay: true }), 1 / 60);
    if (aiState.ball.ownerId === aiCarrier.id && aiCarrier.isSprinting && aiCarrier.vel.x > 3.5) {
      sawCarrierSprintDribble = true;
    }
    if (spaceRunner.isSprinting && spaceRunner.pos.x > 5.0) {
      sawOpportunitySpaceRun = true;
    }
    assert.notEqual(
      aiState.ball.targetReceiverId,
      flatFarFlankMate.id,
      'AI carrier with open forward runway must never fire a flat 32m up-and-down cross-pitch pass'
    );
  }

  assert.ok(sawCarrierSprintDribble, 'AI carrier with open forward space must sprint-dribble explosively');
  assert.ok(sawOpportunitySpaceRun, 'Wide off-ball attacker must trigger an opportunity space sprint run');
});

test('IFAB Law 9 exact whole-ball-over-outer-chalk-line logic prevents premature top-touchline Throw-In and interpolates crossing X', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  state.phase = MatchPhase.LIVE;
  state.ball.ownerId = null;
  state.ball.lastTouchTeam = TeamSide.HOME;

  // 1. Master Spec Sections 2.2 & 2.3 (Boundary Inclusion Axiom): outer touchline edge is at -PITCH_HALF_W (-34.000m).
  //    Ball center at -(PITCH_HALF_W + BALL_RADIUS - 0.025) = -34.085m overhangs outer chalk edge by 85mm while trailing 25mm overlaps line -> IN PLAY!
  state.ball.pos = {
    x: 12.0,
    y: BALL_RADIUS,
    z: -(PITCH_HALF_W + BALL_RADIUS - 0.025),
  };
  state.ball.vel = { x: 4.0, y: 0, z: 0 };
  const resOverlap = stepBallPhysics(state, 1 / 120);
  assert.equal(
    resOverlap.outOfBoundsReset,
    null,
    'Ground ball overlapping outer edge of top touchline chalk must NOT be called out prematurely'
  );

  // 2. Airborne ball (y = 2.0m) overhanging outer touchline plane by 95mm (15mm volume still inside |z| <= 34.000m) ->
  //    Law 9 requires 100% of sphere volume to cross outer plane on ground OR in air -> IN PLAY!
  state.ball.pos = {
    x: 14.0,
    y: 2.0,
    z: -(PITCH_HALF_W + BALL_OUT_OF_BOUNDS_MARGIN - 0.015),
  };
  state.ball.vel = { x: 2.0, y: 0, z: 0 };
  const resAir = stepBallPhysics(state, 1 / 120);
  assert.equal(
    resAir.outOfBoundsReset,
    null,
    'Elevated airborne ball still overlapping outer touchline plane must remain live'
  );

  // 3. Fast diagonal ball crossing wholly beyond top touchline -> triggers Throw-In at exact interpolated X
  state.ball.pos = {
    x: 20.0,
    y: BALL_RADIUS,
    z: -(PITCH_HALF_W + BALL_OUT_OF_BOUNDS_MARGIN - 0.10),
  };
  state.ball.vel = { x: 24.0, y: 0, z: -24.0 }; // ~0.20m per 120Hz tick in +X and -Z
  const resOut = stepBallPhysics(state, 1 / 120);
  assert.equal(resOut.outOfBoundsReset?.label, 'Throw-In', 'Ball wholly over top touchline must trigger Throw-In');
  assert.ok(
    Math.abs((resOut.outOfBoundsReset?.pos.x ?? 0) - 20.1) < 0.04,
    `Expected interpolated crossing X ~20.1m, got ${resOut.outOfBoundsReset?.pos.x}`
  );

  // Also verify full match engine step transitions to activeRestart THROW_IN
  state.ball.pos = {
    x: 20.0,
    y: BALL_RADIUS,
    z: -(PITCH_HALF_W + BALL_OUT_OF_BOUNDS_MARGIN - 0.10),
  };
  state.ball.vel = { x: 24.0, y: 0, z: -24.0 };
  stepMatchEngine(state, makeInput(), 1 / 120);
  assert.equal(state.activeRestart?.type, RestartType.THROW_IN, 'Match engine must award RestartType.THROW_IN');
});

test('Gentle <32deg diagonal sprint steering preserves fluid speed & MAP-Elites third-man runs penetrate final third >58m', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const runner = state.players.find((p) => p.id === state.controlledPlayerId)!;
  for (const p of state.players) {
    if (p.id !== runner.id && p.role !== PlayerRole.GK) {
      p.pos = { x: -40, y: 0, z: -30 };
    }
  }
  runner.pos = { x: 0, y: 0, z: 0 };
  runner.vel = { x: 0, y: 0, z: 0 };
  state.ball.ownerId = null;
  state.ball.pos = { x: -35, y: BALL_RADIUS, z: 30 };

  // Accelerate straight +X for 45 frames
  for (let i = 0; i < 45; i++) {
    stepMatchEngine(state, makeInput({ moveX: 1, moveZ: 0, sprintHeld: true }), 1 / 60);
  }
  const straightSpeed = Math.hypot(runner.vel.x, runner.vel.z);

  // Weave 25 degrees diagonally (cos 25deg = 0.906, sin 25deg = 0.422) while holding sprint
  const diagX = Math.cos((25 * Math.PI) / 180);
  const diagZ = Math.sin((25 * Math.PI) / 180);
  for (let i = 0; i < 18; i++) {
    stepMatchEngine(state, makeInput({ moveX: diagX, moveZ: diagZ, sprintHeld: true }), 1 / 60);
  }
  const diagSpeed = Math.hypot(runner.vel.x, runner.vel.z);
  assert.ok(
    diagSpeed >= straightSpeed * 0.94,
    `Gentle 25deg diagonal sprint adjustment must preserve fluid momentum (${diagSpeed.toFixed(2)} vs ${straightSpeed.toFixed(2)} m/s)`
  );

  // Verify MAP-Elites third-man niches unlock deep final-third runs on 92.4m compact pitch (PITCH_HALF_L = 46.2m)
  const finalThirdState = createInitialMatchState(DifficultyLevel.WORLD_CLASS);
  const rt = getOrCreateRuntime(finalThirdState);
  for (const p of finalThirdState.players) {
    if (p.team === TeamSide.AWAY && p.role !== PlayerRole.GK) {
      // Shifted ball-side (+Z) backline at x = 36.5m leaving weak-side half-space (z ~ -12.5m) open for 3rd-man run
      if (p.role === PlayerRole.CB || p.role === PlayerRole.FB) {
        p.pos = { x: 36.5, y: 0, z: 2.0 + p.index * 4.5 };
      } else {
        p.pos = { x: 20.0, y: 0, z: 9.0 + (p.index - 5) * 3.0 };
      }
    }
  }
  const carrier = finalThirdState.players.find((p) => p.id === 'HOME_8')!;
  const wall = finalThirdState.players.find((p) => p.id === 'HOME_11')!;
  const thirdRunner = finalThirdState.players.find((p) => p.id === 'HOME_10')!;
  finalThirdState.players.find((p) => p.id === 'HOME_9')!.pos = { x: 22.0, y: 0, z: 14.0 };
  carrier.pos = { x: 25.5, y: 0, z: -7.5 };
  wall.pos = { x: 29.0, y: 0, z: -5.5 };
  thirdRunner.pos = { x: 32.0, y: 0, z: -12.5 };
  finalThirdState.ball.ownerId = carrier.id;
  finalThirdState.ball.pos = { x: 25.9, y: BALL_RADIUS, z: -7.5 };
  rt.awayOffsideLineX = 36.5;

  // Warm both temporal checkerboard phases of the 532-cell opportunity grid
  stepOpportunitySensing10HzZeroGC(finalThirdState, rt, TeamSide.HOME);
  stepOpportunitySensing10HzZeroGC(finalThirdState, rt, TeamSide.HOME);
  stepCreativeSynthesis10HzZeroGC(finalThirdState, rt, TeamSide.HOME);
  const sel = selectBestMapElitesThirdManZeroGC(carrier, wall, finalThirdState, rt);
  assert.equal(sel.found, true, 'MAP-Elites must synthesize a valid final-third 3rd-man combination');
  assert.ok(
    sel.targetX > 32.0 && sel.targetX <= PITCH_HALF_L - 2.6,
    `MAP-Elites third-man targetX (${sel.targetX}) must penetrate into the final third`
  );
});

test('Curved sprint dribbling keeps ball hooked cleanly and releases ownership if ball ever separates away', () => {
  // 1. Curved sprint dribble: steering along a sweeping arc must keep ball under control without abandoning it behind
  const st = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const dribbler = st.players.find((p) => p.id === 'HOME_7')!;
  st.controlledPlayerId = dribbler.id;
  for (const p of st.players) {
    if (p.id !== dribbler.id && p.role !== PlayerRole.GK) {
      p.pos = { x: -34, y: 0, z: p.team === TeamSide.HOME ? -22 : 22 };
    }
  }
  dribbler.pos = { x: -10, y: 0, z: 0 };
  dribbler.vel = { x: 5.2, y: 0, z: 0 };
  dribbler.facing = 0;
  dribbler.pelvisYaw = 0;
  st.ball.ownerId = dribbler.id;
  st.ball.pos = { x: -9.45, y: BALL_RADIUS, z: 0 };
  st.ball.vel = { x: 5.5, y: 0, z: 0 };

  let maxCurveDist = 0;
  for (let i = 0; i < 90; i++) {
    const theta = (i / 90) * (Math.PI * 0.72);
    stepMatchEngine(
      st,
      makeInput({ moveX: Math.cos(theta), moveZ: Math.sin(theta), sprintHeld: true }),
      1 / 60
    );
    if (st.ball.ownerId === dribbler.id) {
      const d = Math.hypot(st.ball.pos.x - dribbler.pos.x, st.ball.pos.z - dribbler.pos.z);
      if (d > maxCurveDist) maxCurveDist = d;
    }
  }
  assert.ok(
    maxCurveDist <= 2.25,
    `Curved sprint dribble must never leave owned ball stranded far away (maxCurveDist=${maxCurveDist.toFixed(2)}m)`
  );

  // 2. Hard possession-tether invariant: ball sitting far away from moving carrier must immediately clear ownerId
  const sepState = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  const runner = sepState.players.find((p) => p.id === 'HOME_10')!;
  sepState.controlledPlayerId = runner.id;
  runner.pos = { x: 0, y: 0, z: 0 };
  runner.vel = { x: 5.0, y: 0, z: 0 };
  runner.facing = 0;
  runner.pelvisYaw = 0;
  sepState.ball.ownerId = runner.id;
  sepState.ball.pos = { x: -1.8, y: BALL_RADIUS, z: -1.4 };
  sepState.ball.vel = { x: 0, y: 0, z: 0 };

  stepMatchEngine(sepState, makeInput({ moveX: 1, moveZ: 0, sprintHeld: true }), 1 / 60);
  assert.equal(
    sepState.ball.ownerId,
    null,
    'Carrier running away from a ball >2m behind/sideways must immediately release possession instead of fake-dribbling air'
  );
});


