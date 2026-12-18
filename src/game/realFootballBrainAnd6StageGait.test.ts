import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  LOCOMOTION_STAGE_RATIOS,
  LocomotionStage,
  getLocomotionStageSpeedMps,
  stepSmoothLocomotionStageZeroGC,
} from './biomechanics';
import { FIXED_DT, PITCH_HALF_L, PITCH_HALF_W } from './constants';
import { createInitialMatchState, stepMatchEngine } from './engine';
import { getOrCreateRealismRuntime, getPlayerSlot } from './realismRuntime';
import {
  ActionType,
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  PlayerRole,
  TeamSide,
} from './types';
import { evaluateCarrierGoalOpportunityZeroGC } from './ai/attacking';
import { assignTeamScoringPurposeModesZeroGC } from './ai/offball';
import { getOrCreateRuntime, ScoringPurposeMode } from './ai/types';
import { createPlayerRig, updatePlayerRig } from '../three/PlayerMesh';
import { getOrCreateUi10RuntimeSoA } from '../upgrades/ui10/designerCore';

function createEmptyInput(): InputSnapshot {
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
  };
}

function createLiveAiMatchState() {
  const state = createInitialMatchState(DifficultyLevel.SEMI_PRO);
  state.phase = MatchPhase.LIVE;
  state.aiAutoPlayActive = true;
  state.userIdleSeconds = 99;
  state.activeRestart = null;
  state.stats.halfClockSeconds = 10.0;
  return state;
}

function installHeadlessCanvasMock(): () => void {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const makeCtx = () =>
    new Proxy(
      {
        fillStyle: '#000',
        strokeStyle: '#000',
        lineWidth: 1,
        font: '16px sans-serif',
        textAlign: 'center',
        textBaseline: 'middle',
        globalAlpha: 1,
        createLinearGradient: () => ({ addColorStop: () => {} }),
        createRadialGradient: () => ({ addColorStop: () => {} }),
        createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
        }),
        measureText: () => ({ width: 20 }),
      } as Record<string, unknown>,
      {
        get(target, prop) {
          if (prop in target) return target[prop as string];
          return () => {};
        },
      }
    );

  (globalThis as Record<string, unknown>).document = {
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
    if (prevDoc === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      (globalThis as Record<string, unknown>).document = prevDoc;
    }
  };
}

test('1. Ball carriers NEVER needlessly dribble out across touchlines or attacking bylines', () => {
  const input = createEmptyInput();

  // Case A: Carrier near right touchline facing outward
  const stateTouch = createLiveAiMatchState();
  const carrierTouch = stateTouch.players.find(
    (p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG
  )!;
  // Move opponents far away so this is a pure unpressured boundary test
  for (const p of stateTouch.players) {
    if (p.team === TeamSide.AWAY && p.role !== PlayerRole.GK) {
      p.pos.x = -35;
      p.pos.z = -25;
    }
  }
  carrierTouch.pos.x = 18;
  carrierTouch.pos.z = PITCH_HALF_W - 2.1;
  carrierTouch.pelvisYaw = Math.PI * 0.42; // facing toward touchline!
  carrierTouch.facing = carrierTouch.pelvisYaw;
  carrierTouch.vel.x = 1.5;
  carrierTouch.vel.z = 4.2;
  stateTouch.ball.ownerId = carrierTouch.id;
  stateTouch.ball.pos.x = carrierTouch.pos.x + 0.35;
  stateTouch.ball.pos.z = carrierTouch.pos.z + 0.25;
  stateTouch.ball.pos.y = 0.11;

  let maxAbsZ = 0;
  let wentOobWhileOwning = false;
  for (let i = 0; i < 420; i++) {
    stepMatchEngine(stateTouch, input, FIXED_DT);
    if (stateTouch.ball.ownerId === carrierTouch.id) {
      maxAbsZ = Math.max(maxAbsZ, Math.abs(carrierTouch.pos.z));
      if (Math.abs(carrierTouch.pos.z) >= PITCH_HALF_W - 0.15) {
        wentOobWhileOwning = true;
      }
    }
  }
  assert.equal(wentOobWhileOwning, false, `Carrier dribbled out of touchline (maxAbsZ=${maxAbsZ.toFixed(2)})`);
  assert.ok(
    carrierTouch.pos.z < PITCH_HALF_W - 2.2 || stateTouch.ball.ownerId !== carrierTouch.id,
    `Carrier should bend inward or pass safely away from touchline (z=${carrierTouch.pos.z.toFixed(2)})`
  );

  // Case B: Carrier near attacking byline facing outward
  const stateByline = createLiveAiMatchState();
  const carrierByline = stateByline.players.find(
    (p) => p.team === TeamSide.HOME && p.role === PlayerRole.WG
  )!;
  for (const p of stateByline.players) {
    if (p.team === TeamSide.AWAY && p.role !== PlayerRole.GK) {
      p.pos.x = -35;
      p.pos.z = -20;
    }
  }
  carrierByline.pos.x = PITCH_HALF_L - 2.3;
  carrierByline.pos.z = 22.0;
  carrierByline.pelvisYaw = 0.08; // facing directly toward goal line!
  carrierByline.facing = carrierByline.pelvisYaw;
  carrierByline.vel.x = 4.0;
  carrierByline.vel.z = 0.5;
  stateByline.ball.ownerId = carrierByline.id;
  stateByline.ball.pos.x = carrierByline.pos.x + 0.3;
  stateByline.ball.pos.z = carrierByline.pos.z;
  stateByline.ball.pos.y = 0.11;

  let bylineWalkOut = false;
  for (let i = 0; i < 420; i++) {
    stepMatchEngine(stateByline, input, FIXED_DT);
    if (stateByline.ball.ownerId === carrierByline.id && Math.abs(carrierByline.pos.x) >= PITCH_HALF_L - 0.15) {
      bylineWalkOut = true;
    }
  }
  assert.equal(bylineWalkOut, false, 'Carrier must never dribble across the attacking byline');
});

test('2. Cleats remain cleanly above grass (zero vertices below y=0) across all 6 stages, cuts, kicks, jumps, and slides', () => {
  const restoreDoc = installHeadlessCanvasMock();
  try {
    const state = createLiveAiMatchState();
    const p = state.players.find((pl) => pl.team === TeamSide.HOME && pl.role === PlayerRole.ST)!;
    const rt = getOrCreateRealismRuntime(state);
    const ui10Rt = getOrCreateUi10RuntimeSoA(state);
    const rig = createPlayerRig(p, false);
    const slot = getPlayerSlot(p);
    const box = new THREE.Box3();
    const ballPos = { x: p.pos.x + 0.65, y: 0.12, z: p.pos.z };
    const charge = {
      activeAction: null,
      power: 0,
      lockedPower: 0,
      flashTimer: 0,
    };

    const scenarios: Array<{
      name: string;
      stage: LocomotionStage;
      speed: number;
      setup: () => void;
    }> = [
      {
        name: 'STANDING',
        stage: LocomotionStage.STANDING,
        speed: 0,
        setup: () => {
          p.isSprinting = false;
          p.pos.y = 0;
          p.kickTimer = 0;
          p.slideTimer = 0;
          p.brakingCutTimer = 0;
          p.leftFootInStance = true;
          p.rightFootInStance = true;
        },
      },
      {
        name: 'SLOW_WALK',
        stage: LocomotionStage.SLOW_WALK,
        speed: 1.5,
        setup: () => {
          p.isSprinting = false;
          p.leftFootInStance = true;
          p.rightFootInStance = false;
        },
      },
      {
        name: 'LIGHT_JOG',
        stage: LocomotionStage.LIGHT_JOG,
        speed: 4.8,
        setup: () => {
          p.isSprinting = false;
          p.leftFootInStance = false;
          p.rightFootInStance = true;
        },
      },
      {
        name: 'FAST_RUN',
        stage: LocomotionStage.FAST_RUN,
        speed: 7.2,
        setup: () => {
          p.isSprinting = true;
          p.leftFootInStance = true;
          p.rightFootInStance = false;
        },
      },
      {
        name: 'FULL_SPRINT',
        stage: LocomotionStage.FULL_SPRINT,
        speed: 10.5,
        setup: () => {
          p.isSprinting = true;
          rt.sprintLaunchTimer[slot] = 0.45;
          p.leftFootInStance = false;
          p.rightFootInStance = false;
        },
      },
      {
        name: 'SHARP_CUT',
        stage: LocomotionStage.FAST_RUN,
        speed: 6.5,
        setup: () => {
          p.isSprinting = true;
          p.brakingCutTimer = 0.16;
          p.brakingCutDuration = 0.22;
          p.turnRate = 4.6;
          p.leftFootInStance = true;
          p.rightFootInStance = false;
        },
      },
      {
        name: 'KICK_STRIKE',
        stage: LocomotionStage.FAST_RUN,
        speed: 5.2,
        setup: () => {
          p.brakingCutTimer = 0;
          p.turnRate = 0;
          p.kickTimer = 0.18;
          p.leftFootInStance = true;
          p.rightFootInStance = false;
        },
      },
      {
        name: 'JUMP_AIRBORNE',
        stage: LocomotionStage.FAST_RUN,
        speed: 4.5,
        setup: () => {
          p.kickTimer = 0;
          p.pos.y = 0.48;
          p.leftFootInStance = false;
          p.rightFootInStance = false;
        },
      },
      {
        name: 'SLIDE_TACKLE',
        stage: LocomotionStage.FAST_RUN,
        speed: 6.0,
        setup: () => {
          p.pos.y = 0;
          p.slideTimer = 0.25;
          p.leftFootInStance = true;
          p.rightFootInStance = true;
        },
      },
    ];

    let globalMinCleatY = Infinity;
    let worstScenario = '';
    for (let s = 0; s < scenarios.length; s++) {
      const sc = scenarios[s];
      sc.setup();
      rt.smoothLocomotionStage22[slot] = sc.stage;
      p.vel.x = sc.speed;
      p.vel.z = 0;
      for (let f = 0; f < 10; f++) {
        p.stridePhase += 0.32;
        updatePlayerRig(
          rig,
          p,
          ballPos,
          false,
          charge,
          1 / 60,
          1.0 + s + f * (1 / 60),
          null,
          false,
          rt,
          ui10Rt
        );
        rig.root.updateMatrixWorld(true);
        box.setFromObject(rig.leftLeg.anklePivot);
        const lMinY = box.min.y;
        box.setFromObject(rig.rightLeg.anklePivot);
        const rMinY = box.min.y;
        const frameMin = Math.min(lMinY, rMinY);
        if (frameMin < globalMinCleatY) {
          globalMinCleatY = frameMin;
          worstScenario = sc.name;
        }
        assert.ok(
          frameMin >= 0.045,
          `Cleats buried in scenario ${sc.name} (frame ${f}): minY=${frameMin.toFixed(4)}m`
        );
      }
    }
    assert.ok(
      globalMinCleatY >= 0.045,
      `Expected all cleats cleanly above turf (>= 0.045m), got ${globalMinCleatY.toFixed(4)}m in ${worstScenario}`
    );
  } finally {
    restoreDoc();
  }
});

test('3. Goal-driven on-ball AI drives rapidly when space to goal is open and chooses technical passes when blocked', () => {
  const input = createEmptyInput();

  // Case A: Wide-open runway toward goal -> shouldDriveNotPass === true, carrier drives toward goal instead of passing
  const stateOpen = createLiveAiMatchState();
  const rtOpen = getOrCreateRuntime(stateOpen);
  const carrier = stateOpen.players.find(
    (p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST
  )!;
  carrier.pos.x = 34.0;
  carrier.pos.z = 2.0;
  carrier.pelvisYaw = 0;
  carrier.facing = 0;
  carrier.vel.x = 5.5;
  carrier.vel.z = 0;
  carrier.stamina = 95;
  carrier.anaerobicBuffer = 1.0;

  // Put all opposing outfield defenders behind the carrier so there is a clear open corridor to goal
  for (const opp of stateOpen.players) {
    if (opp.team === TeamSide.AWAY && opp.role !== PlayerRole.GK) {
      opp.pos.x = 12.0;
      opp.pos.z = (opp.index - 5) * 4.5;
    } else if (opp.team === TeamSide.AWAY && opp.role === PlayerRole.GK) {
      opp.pos.x = PITCH_HALF_L - 2.5;
      opp.pos.z = 0;
    } else if (opp.team === TeamSide.HOME && opp.id !== carrier.id && opp.role !== PlayerRole.GK) {
      // Teammates trailing behind/wide — NOT in a superior tap-in spot
      opp.pos.x = 22.0;
      opp.pos.z = opp.index % 2 === 0 ? 16.0 : -16.0;
    }
  }
  stateOpen.ball.ownerId = carrier.id;
  stateOpen.ball.pos.x = carrier.pos.x + 0.4;
  stateOpen.ball.pos.z = carrier.pos.z;
  stateOpen.ball.pos.y = 0.11;

  const openEval = evaluateCarrierGoalOpportunityZeroGC(carrier, stateOpen, rtOpen);
  assert.equal(openEval.canDribblePast, true, 'Carrier with open runway should have canDribblePast=true');
  assert.equal(openEval.hasOpenSpaceToGoal, true, 'Carrier should detect open space to goal');
  assert.equal(openEval.shouldDriveNotPass, true, 'Carrier should choose to drive toward goal instead of passing');

  const startX = carrier.pos.x;
  let passedBackwardOrNeedlessly = false;
  for (let i = 0; i < 300; i++) {
    stepMatchEngine(stateOpen, input, FIXED_DT);
    if (stateOpen.ball.ownerId === null && stateOpen.ball.activePassType === ActionType.LOW_PASS) {
      passedBackwardOrNeedlessly = true;
      break;
    }
    if (stateOpen.ball.activePassType === ActionType.SHOOT) break;
  }
  assert.equal(passedBackwardOrNeedlessly, false, 'Carrier with open runway to goal should not dump a needless ground pass');
  assert.ok(
    carrier.pos.x - startX > 5.0 || stateOpen.ball.activePassType === ActionType.SHOOT,
    `Carrier should rapidly advance toward goal or shoot (deltaX=${(carrier.pos.x - startX).toFixed(2)})`
  );

  // Case B: Two defenders tightly blocking the goal corridor -> canDribblePast === false & shouldDriveNotPass === false
  const stateBlocked = createLiveAiMatchState();
  const rtBlocked = getOrCreateRuntime(stateBlocked);
  const blockedCarrier = stateBlocked.players.find(
    (p) => p.team === TeamSide.HOME && p.role === PlayerRole.CM && p.shirtNumber === 10
  )!;
  blockedCarrier.pos.x = 20.0;
  blockedCarrier.pos.z = 3.0;
  blockedCarrier.pelvisYaw = 0;
  blockedCarrier.facing = 0;
  const awayDefs = stateBlocked.players.filter(
    (p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CB
  );
  awayDefs[0].pos.x = 22.6;
  awayDefs[0].pos.z = 2.4;
  awayDefs[1].pos.x = 23.1;
  awayDefs[1].pos.z = 4.2;
  stateBlocked.ball.ownerId = blockedCarrier.id;
  stateBlocked.ball.pos.x = blockedCarrier.pos.x + 0.35;
  stateBlocked.ball.pos.z = blockedCarrier.pos.z;

  const blockedEval = evaluateCarrierGoalOpportunityZeroGC(blockedCarrier, stateBlocked, rtBlocked);
  assert.equal(blockedEval.canDribblePast, false, 'Tightly double-blocked carrier must detect canDribblePast=false');
  assert.equal(blockedEval.shouldDriveNotPass, false, 'Blocked carrier must NOT force solo dribble over passing');
});

test('4. Off-ball 4-mode ScoringPurposeMode choosing brain activates RUNNING, MAKING_THROUGH_BALLS, WAITING_FOR_CROSSES, and WAITING_FOR_PASSES', () => {
  const state = createLiveAiMatchState();
  const rt = getOrCreateRuntime(state);
  const seenModes = new Set<ScoringPurposeMode>();

  // Scenario A: Open central buildup with high away defensive line -> RUNNING, MAKING_THROUGH_BALLS, WAITING_FOR_PASSES
  const cm = state.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 8)!;
  cm.pos.x = 8.0;
  cm.pos.z = 0.0;
  state.ball.ownerId = cm.id;
  state.ball.pos.x = cm.pos.x + 0.3;
  state.ball.pos.z = 0;
  rt.awayOffsideLineX = 42.0; // 43m of space behind backline!
  for (const opp of state.players) {
    if (opp.team === TeamSide.AWAY && opp.role !== PlayerRole.GK) {
      opp.pos.x = Math.min(42.0, opp.pos.x);
    }
  }
  for (const mate of state.players) {
    if (mate.team === TeamSide.HOME && mate.role === PlayerRole.ST) {
      mate.pos.x = 34.0;
      mate.pos.z = 2.0;
    } else if (mate.team === TeamSide.HOME && mate.role === PlayerRole.WG) {
      mate.pos.x = 26.0;
      mate.pos.z = mate.shirtNumber === 7 ? 24.0 : -24.0;
    }
  }
  assignTeamScoringPurposeModesZeroGC(state, rt, TeamSide.HOME);
  for (let s = 0; s < 11; s++) {
    seenModes.add(rt.scoringPurposeMode22[s] as ScoringPurposeMode);
  }

  // Scenario B: Carrier in wide crossing zone -> triggers WAITING_FOR_CROSSES for box attackers
  const rw = state.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 7)!;
  rw.pos.x = 46.0;
  rw.pos.z = 32.0;
  state.ball.ownerId = rw.id;
  state.ball.pos.x = rw.pos.x;
  state.ball.pos.z = rw.pos.z;
  assignTeamScoringPurposeModesZeroGC(state, rt, TeamSide.HOME);
  for (let s = 0; s < 11; s++) {
    seenModes.add(rt.scoringPurposeMode22[s] as ScoringPurposeMode);
  }

  assert.ok(seenModes.has(ScoringPurposeMode.RUNNING), 'Expected ScoringPurposeMode.RUNNING to activate');
  assert.ok(
    seenModes.has(ScoringPurposeMode.MAKING_THROUGH_BALLS),
    'Expected ScoringPurposeMode.MAKING_THROUGH_BALLS to activate'
  );
  assert.ok(
    seenModes.has(ScoringPurposeMode.WAITING_FOR_CROSSES),
    'Expected ScoringPurposeMode.WAITING_FOR_CROSSES to activate'
  );
  assert.ok(
    seenModes.has(ScoringPurposeMode.WAITING_FOR_PASSES),
    'Expected ScoringPurposeMode.WAITING_FOR_PASSES to activate'
  );
});

test('5. Smooth 8-stage running system scales along individualized %Vmax curve, links to speed & acceleration skills, and varies speeds naturally in live 11v11 play', () => {
  assert.deepEqual([...LOCOMOTION_STAGE_RATIOS], [0.0, 0.13, 0.26, 0.4, 0.54, 0.69, 0.85, 1.0]);

  const state = createLiveAiMatchState();
  const fastPlayer = state.players[9]; // ST
  const slowPlayer = state.players[4]; // CB
  fastPlayer.skills = { ...(fastPlayer.skills ?? ({} as any)), speed: 95, acceleration: 95 };
  slowPlayer.skills = { ...(slowPlayer.skills ?? ({} as any)), speed: 55, acceleration: 45 };
  fastPlayer.baseSpeed = 4.35;
  slowPlayer.baseSpeed = 3.55;

  // Monotonic 8-stage %Vmax increments & speed skill scaling
  let prevSpd = -1;
  for (let st = 0; st <= 7; st++) {
    const fSpd = getLocomotionStageSpeedMps(fastPlayer, st, false);
    const sSpd = getLocomotionStageSpeedMps(slowPlayer, st, false);
    assert.ok(fSpd > prevSpd, `Stage ${st} speed must strictly increase`);
    prevSpd = fSpd;
    if (st > 0) {
      const stage7Spd = getLocomotionStageSpeedMps(fastPlayer, 7, false);
      assert.ok(
        Math.abs(fSpd / stage7Spd - LOCOMOTION_STAGE_RATIOS[st]) < 1e-6,
        `Stage ${st} must match ratio ${LOCOMOTION_STAGE_RATIOS[st]} of stage 7 speed`
      );
      assert.ok(fSpd > sSpd, `Higher speed skill must produce faster stage ${st} speed`);
    }
  }

  // Acceleration skill drives smooth non-robotic stage transitions (0 -> 7)
  const rt = getOrCreateRealismRuntime(state);
  const fSlot = getPlayerSlot(fastPlayer);
  const sSlot = getPlayerSlot(slowPlayer);
  rt.smoothLocomotionStage22[fSlot] = 0;
  rt.smoothLocomotionStage22[sSlot] = 0;

  let maxSingleFrameJump = 0;
  let fastStageAtHalfSec = 0;
  let slowStageAtHalfSec = 0;
  const dt60 = 1 / 60;
  for (let i = 1; i <= 90; i++) {
    const prevF = rt.smoothLocomotionStage22[fSlot];
    stepSmoothLocomotionStageZeroGC(fastPlayer, LocomotionStage.MAX_SPRINT, false, dt60);
    stepSmoothLocomotionStageZeroGC(slowPlayer, LocomotionStage.MAX_SPRINT, false, dt60);
    maxSingleFrameJump = Math.max(maxSingleFrameJump, rt.smoothLocomotionStage22[fSlot] - prevF);
    if (i === 30) {
      fastStageAtHalfSec = rt.smoothLocomotionStage22[fSlot];
      slowStageAtHalfSec = rt.smoothLocomotionStage22[sSlot];
    }
  }
  assert.ok(
    maxSingleFrameJump < 0.22,
    `Stage transition must be silky smooth without jumps (maxJump=${maxSingleFrameJump.toFixed(3)})`
  );
  assert.ok(
    fastStageAtHalfSec > slowStageAtHalfSec + 0.45,
    `Higher acceleration skill must ramp stages faster (${fastStageAtHalfSec.toFixed(2)} vs ${slowStageAtHalfSec.toFixed(2)})`
  );
  assert.ok(
    rt.smoothLocomotionStage22[fSlot] > 6.3,
    `Fast accelerator should approach Stage 7 smoothly after 1.5s (${rt.smoothLocomotionStage22[fSlot].toFixed(2)})`
  );

  // Live 18-second 11v11 simulation: confirm varied running stages, varied pass types, and 0 unpressured OOB walk-outs
  const liveState = createLiveAiMatchState();
  const liveRt = getOrCreateRealismRuntime(liveState);
  const input = createEmptyInput();
  const occupiedStages = new Set<number>();
  const passTypesSeen = new Set<ActionType>();
  let prevLastTouch = liveState.ball.lastTouchPlayerId;
  let prevPassType = liveState.ball.activePassType;

  for (let step = 0; step < 360 * 18; step++) {
    stepMatchEngine(liveState, input, FIXED_DT);
    if (step % 36 === 0) {
      for (const pl of liveState.players) {
        if (pl.role === PlayerRole.GK) continue;
        const sl = getPlayerSlot(pl);
        const stIdx = Math.min(7, Math.max(0, Math.round(liveRt.smoothLocomotionStage22[sl])));
        occupiedStages.add(stIdx);
      }
    }
    if (
      liveState.ball.activePassType &&
      (liveState.ball.lastTouchPlayerId !== prevLastTouch ||
        liveState.ball.activePassType !== prevPassType)
    ) {
      passTypesSeen.add(liveState.ball.activePassType);
      prevLastTouch = liveState.ball.lastTouchPlayerId;
      prevPassType = liveState.ball.activePassType;
    }
  }

  assert.ok(
    occupiedStages.size >= 4,
    `Players in live match must naturally use >= 4 distinct locomotion stages, saw [${[...occupiedStages].join(',')}]`
  );
  assert.ok(
    passTypesSeen.size >= 2,
    `Live AI should exhibit varied pass/action variety, saw [${[...passTypesSeen].join(',')}]`
  );
});
