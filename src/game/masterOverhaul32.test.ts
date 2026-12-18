import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BALL_RADIUS,
  PITCH_HALF_L,
  PITCH_HALF_W,
} from './constants';
import {
  arrangeSetPieceRestart,
  createInitialMatchState,
  resolveBallInteractions,
  stepMatchEngine,
  stepNearbyBallCatchAndJumpLungeZeroGC,
} from './engine';
import {
  distXZ,
  findBestPassTarget,
  performLightStandingTackle,
  performOverheadThrowIn,
} from './physics';
import { getOrCreateRealismRuntime } from './realismRuntime';
import { stepDiscreteDribbleTouchZeroGC } from './touchPhysics';
import { selectPredictivePlayerSwitch } from './ai/brain';
import { computeSacchiMarkingTargetZeroGC } from './ai/positioning';
import { computeSweeperGKPosition } from './ai/tactics';
import { getOrCreateRuntime } from './ai/types';
import {
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  PlayerAnimAction,
  PlayerRole,
  RestartType,
  TeamSide,
  TurfSurfacePreset,
  Vec3,
} from './types';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(__dirname, '..');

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
    finesseHeld: false,
    aiAutoPlay: false,
    ...overrides,
  };
}

test('Overhaul 1: IFAB Law 15 throw-in inward opponent clearance & double-touch guard, plus Law 17 corner 9.15m clearance', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;

  // Put two AWAY defenders hugging the top touchline right in front of the throw-in spot
  const awayFb = state.players.find((p) => p.id === 'AWAY_2')!;
  const awayWg = state.players.find((p) => p.id === 'AWAY_7')!;
  awayFb.pos = { x: 8.0, y: 0, z: PITCH_HALF_W - 0.9 };
  awayWg.pos = { x: 8.2, y: 0, z: PITCH_HALF_W - 1.4 };

  arrangeSetPieceRestart(state, RestartType.THROW_IN, TeamSide.HOME, 8.0, PITCH_HALF_W);
  const takerId = state.activeRestart!.takerId!;
  const taker = state.players.find((p) => p.id === takerId)!;

  assert.ok(
    Math.abs(taker.pos.z) > PITCH_HALF_W + 0.12,
    `Throw-in taker must stand outside touchline (z=${taker.pos.z.toFixed(2)})`
  );
  for (const opp of state.players) {
    if (opp.team === TeamSide.AWAY && opp.role !== PlayerRole.GK) {
      const d = distXZ(opp.pos, taker.pos);
      if (Math.abs(opp.pos.x - taker.pos.x) < 4.5) {
        const inwardDepth = PITCH_HALF_W - Math.abs(opp.pos.z);
        assert.ok(
          inwardDepth >= 3.5 && d >= 3.6,
          `Nearby opponent ${opp.id} must be pushed strictly inward >=3.5m onto pitch (inwardDepth=${inwardDepth.toFixed(2)}, d=${d.toFixed(2)})`
        );
      }
    }
  }

  // Execute overhead throw-in -> Law 15 double-touch guard must arm and prevent thrower from immediately re-owning untouched ball
  performOverheadThrowIn(state, taker, 0, -1, 0.45);
  const realRt = getOrCreateRealismRuntime(state);
  assert.ok(realRt.restartDoubleTouchGuardSec > 0.9, 'Law 15 double-touch guard must arm on throw-in release');
  assert.equal(realRt.restartDoubleTouchPlayerId, taker.id);

  // Place untouched thrown ball right at thrower's feet while guard is active -> thrower must NOT reclaim ownership
  taker.pos = { x: 8.0, y: 0, z: PITCH_HALF_W - 1.2 };
  state.ball.ownerId = null;
  state.ball.lastTouchPlayerId = taker.id;
  state.ball.stealImmunityTimer = 0;
  state.ball.pos = { x: taker.pos.x + 0.15, y: BALL_RADIUS, z: taker.pos.z - 0.15 };
  state.ball.vel = { x: 0, y: 0, z: -2.0 };
  resolveBallInteractions(state);
  assert.notEqual(
    state.ball.ownerId,
    taker.id,
    'Throw-in taker must not illegally double-touch/collect their own untouched throw'
  );

  // Law 17 Corner Kick: opponents must clear >= 9.0m from corner arc
  awayFb.pos = { x: PITCH_HALF_L - 2.0, y: 0, z: PITCH_HALF_W - 2.0 };
  arrangeSetPieceRestart(state, RestartType.CORNER, TeamSide.HOME, PITCH_HALF_L, PITCH_HALF_W);
  const cornerSpot: Vec3 = { x: PITCH_HALF_L - 0.45, y: 0, z: PITCH_HALF_W - 0.45 };
  const oppCornerDist = distXZ(awayFb.pos, cornerSpot);
  assert.ok(
    oppCornerDist >= 9.0,
    `IFAB Law 17 corner setup must clear opponents >= 9.15m from corner spot (got ${oppCornerDist.toFixed(2)}m)`
  );
});

test('Overhaul 2: GK rushes slow loose rebounds inside own penalty area instead of freezing on goal line', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  const rt = getOrCreateRuntime(state);
  const homeGk = state.players.find((p) => p.id === 'HOME_1')!;

  for (const p of state.players) {
    if (p.id !== homeGk.id) {
      p.pos = { x: 10 + p.index, y: 0, z: (p.index - 5) * 3 };
      p.vel = { x: 0, y: 0, z: 0 };
    }
  }
  homeGk.pos = { x: -PITCH_HALF_L + 1.5, y: 0, z: 0.4 };
  state.ball.ownerId = null;
  state.ball.pos = { x: -PITCH_HALF_L + 4.4, y: BALL_RADIUS, z: 1.1 };
  state.ball.vel = { x: 1.2, y: 0, z: 0.5 };

  const gkOut: Vec3 = { x: 0, y: 0, z: 0 };
  computeSweeperGKPosition(homeGk, state, rt, gkOut);
  assert.ok(
    Math.hypot(gkOut.x - state.ball.pos.x, gkOut.z - state.ball.pos.z) < 0.05,
    `GK must rush directly onto uncontested slow rebound inside own box (target=(${gkOut.x.toFixed(2)}, ${gkOut.z.toFixed(2)}))`
  );
});

test('Overhaul 3: Crowded sprint dribble blocks knock-on, targeted friendly pass skips lunge, and diagonal pass target locks', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;

  // 1. Crowded sprint dribble (defender 10m directly ahead -> openSpaceAhead < 16m): must NOT trigger knockOnSurgeTimer
  const carrier = state.players.find((p) => p.id === 'HOME_8')!;
  const blocker = state.players.find((p) => p.id === 'AWAY_6')!;
  for (const p of state.players) {
    if (p.id !== carrier.id && p.id !== blocker.id) {
      p.pos = { x: -55, y: 0, z: (p.index - 5) * 4 };
    }
  }
  carrier.pos = { x: 0, y: 0, z: 0 };
  carrier.vel = { x: 7.2, y: 0, z: 0 };
  carrier.facing = 0;
  carrier.pelvisYaw = 0;
  carrier.isSprinting = true;
  blocker.pos = { x: 10.0, y: 0, z: 0.2 };
  blocker.vel = { x: 0, y: 0, z: 0 };
  state.ball.ownerId = carrier.id;
  state.ball.pos = { x: 0.45, y: BALL_RADIUS, z: 0 };
  state.ball.vel = { x: 7.2, y: 0, z: 0 };

  const realRt = getOrCreateRealismRuntime(state);
  const cSlot = carrier.index;
  realRt.knockOnSurgeTimer[cSlot] = 0;
  for (let i = 0; i < 16; i++) {
    carrier.pos.x += carrier.vel.x * (1 / 60);
    carrier.stridePhase += 0.25;
    stepDiscreteDribbleTouchZeroGC(state, carrier, 1 / 60);
  }
  assert.equal(
    realRt.knockOnSurgeTimer[cSlot],
    0,
    'Sprint carrier with defender 10m ahead (<16m runway) must keep close control instead of firing knock-on surge'
  );

  // 2. Targeted friendly low ground pass receiver must NOT jump/tackle-lunge at routine pass
  const receiver = state.players.find((p) => p.id === 'HOME_10')!;
  receiver.pos = { x: 20, y: 0, z: 0 };
  receiver.vel = { x: 0, y: 0, z: 0 };
  receiver.animAction = PlayerAnimAction.NONE;
  state.ball.ownerId = null;
  state.ball.lastTouchTeam = TeamSide.HOME;
  state.ball.lastTouchPlayerId = 'HOME_8';
  state.ball.targetReceiverId = receiver.id;
  state.ball.pos = { x: 18.8, y: BALL_RADIUS, z: 0.72 };
  state.ball.vel = { x: 11.0, y: 0, z: 0 };
  stepNearbyBallCatchAndJumpLungeZeroGC(state, 1 / 60);
  assert.equal(
    receiver.animAction,
    PlayerAnimAction.NONE,
    'Targeted friendly ground-pass receiver must run & trap cleanly instead of launching LIGHT_TACKLE lunge'
  );

  // 3. Diagonal human pass fallback cone (cos ~ 0.14, outside 0.18 primary cone) still locks teammate instead of null
  carrier.pos = { x: 0, y: 0, z: 0 };
  receiver.pos = { x: 2.2, y: 0, z: 14.0 }; // dot with (1, 0) ~ 0.155
  const locked = findBestPassTarget(carrier, [carrier, receiver], 1, 0, false, 0.45);
  assert.equal(locked?.id, receiver.id, 'Wider 0.08 fallback cone must lock diagonal teammate instead of null');
});

test('Overhaul 4: Manual switch 0.95s lock, standing-tackle targetReceiverId reset, and far off-ball marking cushion', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  state.aiAutoPlayActive = false;

  for (const p of state.players) {
    p.pos = { x: p.team === TeamSide.HOME ? -42 : 42, y: 0, z: (p.index - 5) * 4 };
    p.vel = { x: 0, y: 0, z: 0 };
  }
  const home6 = state.players.find((p) => p.id === 'HOME_6')!;
  const home8 = state.players.find((p) => p.id === 'HOME_8')!;
  const away10 = state.players.find((p) => p.id === 'AWAY_10')!;
  home6.pos = { x: -5, y: 0, z: -3 };
  home8.pos = { x: -1, y: 0, z: 1 };
  away10.pos = { x: 0, y: 0, z: 0 };
  state.controlledPlayerId = home6.id;
  state.ball.ownerId = away10.id;
  state.ball.pos = { x: 0, y: BALL_RADIUS, z: 0 };

  // Manual switch must latch 0.95s autoSwitchCooldownSec
  selectPredictivePlayerSwitch(state, makeInput({ switchJustPressed: true }));
  const realRt = getOrCreateRealismRuntime(state);
  assert.equal(state.controlledPlayerId, home8.id);
  assert.ok(
    realRt.autoSwitchCooldownSec >= 0.90,
    `Manual player switch must latch >=0.90s auto-switch cooldown (got ${realRt.autoSwitchCooldownSec.toFixed(2)}s)`
  );

  // Move home6 4.8m closer to AWAY carrier (outside steal reach, >3.8m normal switch margin, <8.5m lock override)
  home6.pos = { x: -2.4, y: 0, z: -0.5 };
  home8.pos = { x: -7.2, y: 0, z: 1.0 };
  stepMatchEngine(state, makeInput({ moveX: 1 }), 1 / 60);
  assert.equal(state.controlledPlayerId, home8.id, 'Auto-switch must respect 0.95s manual switch lock');

  // Standing tackle steal must clear stale ball.targetReceiverId
  home8.pos = { x: -0.65, y: 0, z: 0 };
  away10.pos = { x: 0, y: 0, z: 0 };
  away10.shielding = 0;
  state.ball.ownerId = away10.id;
  state.ball.stealImmunityTimer = 0;
  state.ball.targetReceiverId = 'AWAY_9';
  state.ball.pos = { x: -0.1, y: BALL_RADIUS, z: 0 };
  performLightStandingTackle(state, home8, 1, 0);
  assert.equal(state.ball.ownerId, home8.id, 'Clean standing tackle within reach must win possession');
  assert.equal(state.ball.targetReceiverId, null, 'Standing tackle steal must clear stale targetReceiverId');

  // Far-from-ball (>15m) man-marking must keep >= 2.35m standoff so off-ball pairs don't wrestle
  const rt = getOrCreateRuntime(state);
  state.ball.pos = { x: -35, y: BALL_RADIUS, z: -25 };
  const defCb = state.players.find((p) => p.id === 'AWAY_4')!;
  const attSt = state.players.find((p) => p.id === 'HOME_9')!;
  attSt.pos = { x: 20, y: 0, z: 10 };
  attSt.vel = { x: 0, y: 0, z: 0 };
  defCb.pos = { x: 23, y: 0, z: 10 };
  const markOut: Vec3 = { x: 0, y: 0, z: 0 };
  computeSacchiMarkingTargetZeroGC(defCb, attSt, state, rt, markOut);
  const markGap = Math.hypot(markOut.x - attSt.pos.x, markOut.z - attSt.pos.z);
  assert.ok(
    markGap >= 2.35,
    `Far-from-ball off-ball marking must maintain >=2.35m cushion (got ${markGap.toFixed(2)}m)`
  );
});

test('Overhaul 5: UI wiring contracts for 2D Tactical Fallback, 60Hz Stamina Bar, and Pause Controls Reference', () => {
  const appSrc = fs.readFileSync(path.join(SRC_ROOT, 'App.tsx'), 'utf8');
  const ebSrc = fs.readFileSync(path.join(SRC_ROOT, 'components', 'ErrorBoundary.tsx'), 'utf8');
  const canvas2DSrc = fs.readFileSync(path.join(SRC_ROOT, 'components', 'Tactical2DFallbackCanvas.tsx'), 'utf8');
  const drawerSrc = fs.readFileSync(path.join(SRC_ROOT, 'components', 'PlayerNameSkillsDrawer.tsx'), 'utf8');
  const hudSrc = fs.readFileSync(path.join(SRC_ROOT, 'components', 'MatchHUD.tsx'), 'utf8');
  const modalsSrc = fs.readFileSync(path.join(SRC_ROOT, 'components', 'StatusModals.tsx'), 'utf8');

  assert.match(ebSrc, /Play 2D Tactical View/, 'WebGLFallbackCard must offer Play 2D Tactical View button');
  assert.match(canvas2DSrc, /tactical-2d-fallback-canvas/, 'Tactical2DFallbackCanvas must render 2D pitch canvas');
  assert.match(appSrc, /<Tactical2DFallbackCanvas/, 'App.tsx must mount Tactical2DFallbackCanvas when active');
  assert.match(appSrc, /onPlay2DFallback=\{handleLaunch2DFallback\}/, 'App.tsx must wire onPlay2DFallback');
  assert.match(drawerSrc, /playerStaminaBarRef/, 'PlayerNameSkillsDrawer must expose live 60Hz stamina bar ref');
  assert.match(hudSrc, /skillPlayerStaminaBarEl/, 'MatchHUD must sync live 60Hz stamina bar without React re-renders');
  assert.match(modalsSrc, /Controls Reference/, 'Pause modal must display quick Controls Reference panel');
});
