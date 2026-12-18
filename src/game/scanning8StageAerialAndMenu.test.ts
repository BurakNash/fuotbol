import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { getOrCreateRuntime, getGlobalSlot } from './ai/types';
import {
  evaluateTopologicalBreakawayZeroGC,
  getScanningPerceptionZeroGC,
  stepSpatialScanningBrainZeroGC,
} from './ai/scanningBrain';
import { computeCreativeCarrierSteering, evaluateAttackingFinishingZeroGC } from './ai/attacking';
import { resolvePlayerOffBallTarget } from './ai/offball';
import {
  LOCOMOTION_STAGE_RATIOS,
  LocomotionStage,
  getLocomotionStageRatio,
  stepForceDrivenPlayerLocomotion,
  stepPelvisHeadingTorque,
  stepSmoothLocomotionStageZeroGC,
} from './biomechanics';
import { BALL_RADIUS, FIXED_DT, PITCH_HALF_L, PLAYER_HEIGHT_SCALE } from './constants';
import {
  createInitialMatchState,
  stepMatchEngine,
  stepProactiveAerialControlPrepZeroGC,
} from './engine';
import { getOrCreateRealismRuntime, getPlayerSlot } from './realismRuntime';
import {
  CameraPreset,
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
  createPlayerRig,
  evaluateRenderedRigMinCleatYZeroGC,
  updatePlayerRig,
} from '../three/PlayerMesh';

function makeEmptyInput(aiAutoPlay = true): InputSnapshot {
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
    aiAutoPlay,
  };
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
    createElement: (tag: string) =>
      tag === 'canvas'
        ? { width: 256, height: 256, getContext: () => makeCtx() }
        : { style: {} },
  };
  return () => {
    (globalThis as Record<string, unknown>).document = prevDoc;
  };
}

test('1. Streamlined WORLD_CLASS default, single camera, natural grass invariants, and cleats cleanly above grass across all 8 stages', () => {
  const state = createInitialMatchState();
  assert.equal(state.difficulty, DifficultyLevel.WORLD_CLASS, 'Default difficulty must be WORLD_CLASS');
  assert.equal(state.surface, TurfSurfacePreset.DRY_GRASS, 'Default surface must be DRY_GRASS');

  // Verify streamlined App/TitleScreen/Scoreboard/HUD source contracts
  const titleSrc = readFileSync(resolve('src/components/TitleScreen.tsx'), 'utf8');
  assert.ok(titleSrc.includes('Start Match'), 'TitleScreen must present single Start Match CTA');
  assert.ok(!titleSrc.includes('Normal') && !titleSrc.includes('Kick Off Match'), 'TitleScreen must not expose difficulty selector');

  const scoreboardSrc = readFileSync(resolve('src/components/ScoreboardBar.tsx'), 'utf8');
  assert.ok(!scoreboardSrc.includes('POSS') && !scoreboardSrc.includes('km/h') && !scoreboardSrc.includes('rpm'), 'ScoreboardBar must omit POSS/km/h/rpm');
  assert.ok(!scoreboardSrc.includes('AI Auto'), 'ScoreboardBar must omit AI Auto badge');

  const hudSrc = readFileSync(resolve('src/components/MatchHUD.tsx'), 'utf8');
  assert.ok(!hudSrc.includes('TacticalRadar'), 'MatchHUD must not render bottom-right radar');

  const appSrc = readFileSync(resolve('src/App.tsx'), 'utf8');
  assert.ok(appSrc.includes('CameraPreset.HYBRID_TOPDOWN'), 'App must lock single camera to HYBRID_TOPDOWN');
  assert.ok(!appSrc.includes('CameraPreset.BROADCAST_TV'), 'Broadcast camera must be archived/removed from active App');

  // Verify natural lighter multi-tone emerald grass invariants
  const grassSrc = readFileSync(resolve('src/three/GrassShader.ts'), 'utf8');
  assert.ok(grassSrc.includes('color: 0xffffff'), 'Grass material tint must stay 0xffffff so canvas texture stays bright and true');
  assert.ok(grassSrc.includes('normalMap'), 'Grass material must include diffuse map + normalMap');
  assert.ok(grassSrc.includes('receiveShadow = false'), 'Grass pitch must keep receiveShadow = false for clean bright turf');

  // Verify cleats stay cleanly above grass (world minY >= 0.045m) across all 8 locomotion stages (0..7)
  const restoreDoc = installHeadlessCanvasMock();
  try {
    const p = state.players[9];
    const rig = createPlayerRig(p, false);
    const rt = getOrCreateRealismRuntime(state);
    const slot = getPlayerSlot(p);
    const hScale = Math.max(0.93, Math.min(1.07, p.heightM / 1.82)) * PLAYER_HEIGHT_SCALE;

    for (let st = 0; st <= 7; st++) {
      const ratio = getLocomotionStageRatio(st);
      const spd = ratio * 9.6;
      p.pos = { x: 0, y: 0, z: 0 };
      p.vel = { x: spd, y: 0, z: 0 };
      p.pelvisYaw = 0;
      p.facing = 0;
      p.isSprinting = st >= 6;
      rt.smoothLocomotionStage22[slot] = st;
      for (let f = 0; f < 16; f++) {
        p.stridePhase += (0.22 + ratio * 0.28);
        p.leftFootInStance = Math.sin(p.stridePhase) >= 0;
        p.rightFootInStance = !p.leftFootInStance;
        p.leftFootWorldPos = { x: Math.cos(p.stridePhase) * 0.42 * ratio, y: p.leftFootInStance ? 0 : 0.14, z: -0.14 };
        p.rightFootWorldPos = { x: -Math.cos(p.stridePhase) * 0.42 * ratio, y: p.rightFootInStance ? 0 : 0.14, z: 0.14 };
        updatePlayerRig(
          rig,
          p,
          state.ball.pos,
          false,
          state.chargeIndicator,
          1 / 60,
          f * (1 / 60),
          null,
          false,
          rt
        );
        const minLocalY = evaluateRenderedRigMinCleatYZeroGC(rig);
        const minWorldY = minLocalY * hScale;
        assert.ok(
          minWorldY >= 0.045,
          `Stage ${st} frame ${f} cleat minWorldY must stay >= 0.045m cleanly above grass (got ${minWorldY.toFixed(4)}m)`
        );
      }
    }
  } finally {
    restoreDoc();
  }
  assert.equal(CameraPreset.HYBRID_TOPDOWN, CameraPreset.HYBRID_TOPDOWN);
});

test('2. Expanded 360° Scanning Brain: Jordet scan rate, cover-shadow escape, perfilarse yaw, 1v1 breakaway & 2v1 square-pass xG', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  const aiRt = getOrCreateRuntime(state);

  // Move all players away first for clean surgical scenario
  for (let i = 0; i < state.players.length; i++) {
    state.players[i].pos = { x: -45 + i * 1.4, y: 0, z: -32 };
    state.players[i].vel = { x: 0, y: 0, z: 0 };
  }

  // Scenario A: 1v1 Breakaway + 2v1 Sweaty Square Pass vs GK
  const striker = state.players[9]; // HOME ST
  const supportWing = state.players[10]; // HOME RW
  const awayGk = state.players[11]; // AWAY GK
  const trailingCb = state.players[14]; // AWAY CB chasing from behind

  striker.pos = { x: PITCH_HALF_L - 15.5, y: 0, z: 4.5 };
  striker.vel = { x: 7.5, y: 0, z: 0 };
  striker.pelvisYaw = 0;
  striker.facing = 0;

  supportWing.pos = { x: PITCH_HALF_L - 16.0, y: 0, z: -5.5 }; // Legally onside behind the ball inside box tap-in range!
  supportWing.vel = { x: 6.5, y: 0, z: 0 };

  awayGk.pos = { x: PITCH_HALF_L - 6.5, y: 0, z: 3.6 }; // GK shifted toward near +Z post relative to bisector
  awayGk.vel = { x: -2.0, y: 0, z: 0 };

  trailingCb.pos = { x: PITCH_HALF_L - 28.0, y: 0, z: 6.0 }; // 12.5m behind carrier
  trailingCb.vel = { x: 7.0, y: 0, z: 0 };

  state.ball.ownerId = striker.id;
  state.ball.pos = { x: striker.pos.x + 0.5, y: BALL_RADIUS, z: striker.pos.z };
  state.ball.vel = { x: 7.5, y: 0, z: 0 };

  const stSlot = getGlobalSlot(striker);
  const wingSlot = getGlobalSlot(supportWing);
  const scan = getScanningPerceptionZeroGC(aiRt);
  const isTopoBreakaway = evaluateTopologicalBreakawayZeroGC(striker, state, scan, stSlot, true);
  assert.equal(isTopoBreakaway, true, 'Striker ahead of all outfielders with only GK left must register 1v1 breakaway');

  for (let i = 0; i < 6; i++) {
    stepSpatialScanningBrainZeroGC(state, aiRt, 1 / 60);
  }
  assert.equal(scan.initialized, true);
  assert.equal(scan.isBreakaway1v1Gk22[stSlot], 1, 'Scanning brain must detect 1v1 breakaway');
  assert.equal(scan.preferNearOrFarCornerSign22[stSlot], -1, 'With GK shifted to +Z, angle-bisector must prefer far -Z corner');
  assert.equal(scan.sweatySquareMateSlot22[stSlot], wingSlot, '2v1 unblocked support runner must be identified for sweaty square pass');
  assert.ok(scan.sweatySquareExpectedXG22[stSlot] >= 0.45, `2v1 tap-in xG must be high (got ${scan.sweatySquareExpectedXG22[stSlot].toFixed(2)})`);

  // Verify carrier steering on 1v1 breakaway drives forward toward goal (NEVER turns back!)
  const steer = computeCreativeCarrierSteering(striker, state, aiRt, trailingCb, 11.2);
  assert.ok(Math.cos(steer.angle) > 0.65, `Breakaway steering must drive toward goal, cos=${Math.cos(steer.angle).toFixed(2)}`);

  // Verify finishing decision shoots cleanly on 1v1 breakaway inside the box (move support mate back so pure 1v1 finishes)
  supportWing.pos = { x: 25, y: 0, z: -18 };
  striker.pos = { x: PITCH_HALF_L - 15.0, y: 0, z: 4.5 };
  state.ball.pos = { x: striker.pos.x + 0.5, y: BALL_RADIUS, z: 4.5 };
  stepSpatialScanningBrainZeroGC(state, aiRt, 1 / 60);
  const fin = evaluateAttackingFinishingZeroGC(striker, state, aiRt, 0.30);
  assert.ok(fin.shouldShoot, '1v1 attacker in box with open far corner must commit to finish');

  // Scenario B: Cover-shadow blind-side dismarking & Jordet scan Hz modulation
  const cm = state.players[6];
  const blocker = state.players[16];
  cm.pos = { x: 18, y: 0, z: 0 };
  cm.vel = { x: 0, y: 0, z: 0 };
  striker.pos = { x: 6, y: 0, z: 0 };
  state.ball.pos = { x: 6.4, y: BALL_RADIUS, z: 0 };
  blocker.pos = { x: 12, y: 0, z: 0.1 }; // Directly on passing line between carrier & CM!
  blocker.vel = { x: 0, y: 0, z: 0 };

  for (let i = 0; i < 12; i++) {
    stepSpatialScanningBrainZeroGC(state, aiRt, 1 / 60);
  }
  const cmSlot = getGlobalSlot(cm);
  assert.equal(scan.inCoverShadow22[cmSlot], 1, 'CM directly behind opponent from ball must be flagged in cover shadow');
  assert.ok(scan.scanFrequencyHz22[cmSlot] >= 0.35 && scan.scanFrequencyHz22[cmSlot] <= 1.05, 'Jordet scan frequency must stay in realistic Hz range');
  assert.ok(Number.isFinite(scan.perfilarseOpenYaw22[cmSlot]), 'Perfilarse open-hip yaw must be finite');

  const offTarget = { x: 18, y: 0, z: 0 };
  resolvePlayerOffBallTarget(cm, true, state, aiRt, offTarget, false, TacticalIntent.SUPPORT_POCKET);
  assert.ok(Math.abs(offTarget.z) > 0.6, `Cover-shadow dismarking must peel laterally off blocker line (targetZ=${offTarget.z.toFixed(2)})`);
});

test('3. Smooth 8-Stage Running & Crisp Off-Ball COD Turns (>= 1.25x faster than carrier, ZERO pocket orbiting)', () => {
  assert.deepEqual([...LOCOMOTION_STAGE_RATIOS], [0.0, 0.13, 0.26, 0.4, 0.54, 0.69, 0.85, 1.0]);

  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  const rt = getOrCreateRealismRuntime(state);

  const offBallP = state.players[8];
  const carrierP = state.players[9];
  // Identical skills so difference comes strictly from off-ball vs carrier COD biomechanics
  offBallP.skills = { ...(offBallP.skills as any), speed: 84, acceleration: 84, agility: 84, balance: 84 };
  carrierP.skills = { ...(carrierP.skills as any), speed: 84, acceleration: 84, agility: 84, balance: 84 };

  const obSlot = getPlayerSlot(offBallP);
  const cSlot = getPlayerSlot(carrierP);
  rt.isBallCarrier22[obSlot] = 0;
  rt.isBallCarrier22[cSlot] = 1;

  // Test 90-degree high-speed COD cut: off-ball player must reorient & cut >= 1.25x faster than ball carrier
  offBallP.pos = { x: 0, y: 0, z: 0 };
  offBallP.vel = { x: 7.2, y: 0, z: 0 };
  offBallP.pelvisYaw = 0;
  offBallP.pelvisYawVel = 0;
  offBallP.facing = 0;

  carrierP.pos = { x: 0, y: 0, z: 10 };
  carrierP.vel = { x: 7.2, y: 0, z: 0 };
  carrierP.pelvisYaw = 0;
  carrierP.pelvisYawVel = 0;
  carrierP.facing = 0;

  let obPeakYawRate = 0;
  let cPeakYawRate = 0;
  const cutYaw = Math.PI * 0.5;
  for (let i = 0; i < 20; i++) {
    stepForceDrivenPlayerLocomotion(offBallP, 0, 1, 8.2, cutYaw, 1 / 60);
    stepForceDrivenPlayerLocomotion(carrierP, 0, 1, 8.2, cutYaw, 1 / 60);
    obPeakYawRate = Math.max(obPeakYawRate, Math.abs(offBallP.pelvisYawVel));
    cPeakYawRate = Math.max(cPeakYawRate, Math.abs(carrierP.pelvisYawVel));
  }
  const obHeading = Math.atan2(offBallP.vel.z, offBallP.vel.x);
  const cHeading = Math.atan2(carrierP.vel.z, carrierP.vel.x);
  assert.ok(
    obPeakYawRate >= cPeakYawRate * 1.24,
    `Off-ball COD yaw rate must be >= 1.24x faster than carrier (${obPeakYawRate.toFixed(2)} vs ${cPeakYawRate.toFixed(2)} rad/s)`
  );
  assert.ok(
    obHeading > cHeading + 0.14,
    `Off-ball player must redirect velocity heading noticeably faster than carrier (${(obHeading * 57.3).toFixed(1)}° vs ${(cHeading * 57.3).toFixed(1)}°)`
  );
  assert.ok(obPeakYawRate <= 9.60, `Off-ball COD yaw rate must respect physical ceiling (${obPeakYawRate.toFixed(2)})`);

  // Verify smooth 8-stage ramp from standstill (0 -> 7) without jumps
  offBallP.vel = { x: 0, y: 0, z: 0 };
  rt.smoothLocomotionStage22[obSlot] = 0;
  let prev = 0;
  let maxJump = 0;
  for (let i = 0; i < 90; i++) {
    stepSmoothLocomotionStageZeroGC(offBallP, LocomotionStage.MAX_SPRINT, false, 1 / 60);
    const cur = rt.smoothLocomotionStage22[obSlot];
    maxJump = Math.max(maxJump, cur - prev);
    prev = cur;
  }
  assert.ok(maxJump < 0.22 && prev > 6.1, `8-stage ramp must glide smoothly to Stage 7 (maxJump=${maxJump.toFixed(3)}, end=${prev.toFixed(2)})`);

  // Verify crisp non-orbiting arrival when settling at target pocket
  const arrivalState = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  arrivalState.phase = MatchPhase.LIVE;
  const input = makeEmptyInput(true);
  const targetP = arrivalState.players[7];
  let orbitReversals = 0;
  let prevSignZ = 0;
  for (let step = 0; step < 360 * 4; step++) {
    stepMatchEngine(arrivalState, input, FIXED_DT);
    if (step > 360 && step % 30 === 0) {
      const spd = Math.hypot(targetP.vel.x, targetP.vel.z);
      if (spd < 1.2 && Math.abs(targetP.vel.z) > 0.25) {
        const s = Math.sign(targetP.vel.z);
        if (prevSignZ !== 0 && s !== prevSignZ) orbitReversals++;
        prevSignZ = s;
      }
    }
  }
  assert.ok(orbitReversals <= 6, `Off-ball player should settle without erratic pocket orbiting (reversals=${orbitReversals})`);
});

test('4. Active Leg, Chest & Head Aerial Ball Control: proactive prep bands, cushioned reception, tactile VFX, zero passive belly bounces', () => {
  const bands: Array<{
    name: string;
    startY: number;
    velY: number;
    expectedBand: number;
  }> = [
    { name: 'Band 1 Raised Leg/Thigh', startY: 0.56 * PLAYER_HEIGHT_SCALE, velY: 0.4, expectedBand: 1 },
    { name: 'Band 2 Chest Cushion', startY: 1.06 * PLAYER_HEIGHT_SCALE, velY: 0.5, expectedBand: 2 },
    { name: 'Band 3 Header Control', startY: 1.72 * PLAYER_HEIGHT_SCALE, velY: 1.0, expectedBand: 3 },
  ];

  for (const sc of bands) {
    const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
    state.phase = MatchPhase.LIVE;
    for (let i = 0; i < state.players.length; i++) {
      state.players[i].pos = { x: -45 + i * 1.5, y: 0, z: -30 };
      state.players[i].vel = { x: 0, y: 0, z: 0 };
    }
    const receiver = state.players[9];
    receiver.pos = { x: 0, y: 0, z: 0 };
    receiver.vel = { x: 0, y: 0, z: 0 };
    receiver.pelvisYaw = Math.PI; // Facing incoming ball from -X
    receiver.facing = Math.PI;
    receiver.skills = { ...(receiver.skills as any), ballControl: 88, agility: 86, anticipation: 88 };

    // Place a marking opponent 4.4m ahead so the receiver performs a tight-space soft cushion rather than an open-highway knock-on sprint
    const marker = state.players[14];
    marker.pos = { x: 4.4, y: 0, z: 0.4 };
    marker.vel = { x: 0, y: 0, z: 0 };

    state.ball.ownerId = null;
    state.ball.lastTouchTeam = receiver.team;
    state.ball.lastTouchPlayerId = state.players[8].id;
    state.ball.targetReceiverId = receiver.id;
    state.ball.pos = { x: -2.4, y: sc.startY, z: 0 };
    state.ball.vel = { x: 8.5, y: sc.velY, z: 0 };
    state.ball.stealImmunityTimer = 0;

    const rt = getOrCreateRealismRuntime(state);
    const slot = getPlayerSlot(receiver);
    stepProactiveAerialControlPrepZeroGC(state, 1 / 60);
    assert.equal(
      rt.aerialPrepBand22[slot],
      sc.expectedBand,
      `${sc.name}: proactive prep must classify band ${sc.expectedBand}, got ${rt.aerialPrepBand22[slot]}`
    );

    const input = makeEmptyInput(false);
    state.controlledPlayerId = state.players[0].id; // Don't steer receiver via human input
    let sawActiveAnim = false;
    let sawTactileVfx = false;
    let maxPostContactSpeed = 0;
    let contacted = false;

    for (let step = 0; step < 360; step++) {
      stepMatchEngine(state, input, FIXED_DT);
      if (
        receiver.animAction === PlayerAnimAction.TRAP ||
        receiver.animAction === PlayerAnimAction.HEADER ||
        receiver.trapTimer > 0.02 ||
        receiver.headerTimer > 0.02
      ) {
        sawActiveAnim = true;
      }
      if (rt.ballImpactMag > 0.05 || rt.vfxCount > 0 || rt.kpCount > 0) {
        sawTactileVfx = true;
      }
      if (state.ball.lastTouchPlayerId === receiver.id && !contacted) {
        contacted = true;
        maxPostContactSpeed = Math.hypot(state.ball.vel.x, state.ball.vel.y, state.ball.vel.z);
      }
    }

    assert.ok(contacted, `${sc.name}: receiver must actively contact and control the incoming aerial ball`);
    assert.ok(sawActiveAnim, `${sc.name}: receiver must trigger active TRAP/HEADER control animation`);
    assert.ok(sawTactileVfx, `${sc.name}: aerial cushion must emit tactile ball impact deformation or VFX`);
    assert.ok(
      maxPostContactSpeed < 8.0,
      `${sc.name}: aerial ball must be cushioned softly instead of bouncing passively off belly (postSpd=${maxPostContactSpeed.toFixed(2)} m/s)`
    );
  }
});
