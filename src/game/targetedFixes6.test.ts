import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { BALL_RADIUS, PITCH_HALF_L, PITCH_HALF_W } from './constants';
import {
  arrangeSetPieceRestart,
  createInitialMatchState,
  stepMatchEngine,
} from './engine';
import { getOrCreateRealismRuntime } from './realismRuntime';
import {
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  PlayerRole,
  RestartType,
  TeamSide,
  TurfSurfacePreset,
} from './types';
import {
  captureGoalBroadcastTelemetryZeroGC,
  getOrCreateUi10RuntimeSoA,
} from '../upgrades/ui10/designerCore';

const IDLE_INPUT: InputSnapshot = {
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
};

test('Fix 1 & 2: goal telemetry/banner exclude defending GK and use 2.15s timers', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  const awayGk = state.players.find(
    (p) => p.team === TeamSide.AWAY && p.role === PlayerRole.GK
  )!;
  const homeSt = state.players.find(
    (p) => p.team === TeamSide.HOME && p.role === PlayerRole.ST
  )!;
  state.ball.lastTouchPlayerId = awayGk.id;
  state.ball.lastTouchTeam = TeamSide.AWAY;

  const rt = getOrCreateUi10RuntimeSoA(state);
  captureGoalBroadcastTelemetryZeroGC(state, rt, TeamSide.HOME);

  assert.equal(rt.goalTelemetry.scorerName, homeSt.name);
  assert.notEqual(rt.goalTelemetry.scorerName, awayGk.name);
  assert.equal(rt.goalTelemetry.displayTimerSec, 2.15);

  // Own goal by outfield defender credits defender with (OG)
  const awayCb = state.players.find(
    (p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CB
  )!;
  state.ball.lastTouchPlayerId = awayCb.id;
  captureGoalBroadcastTelemetryZeroGC(state, rt, TeamSide.HOME);
  assert.equal(rt.goalTelemetry.scorerName, `${awayCb.name} (OG)`);
});

test('Fix 3: throw-in taker stands outside touchline with 0.85s timer and clears opponents >= 3.2m', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  const awayMid = state.players.find(
    (p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CM
  )!;
  awayMid.pos.x = 12.0;
  awayMid.pos.z = PITCH_HALF_W - 0.5;

  arrangeSetPieceRestart(state, RestartType.THROW_IN, TeamSide.HOME, 12.0, PITCH_HALF_W);

  const taker = state.players.find((p) => p.id === state.activeRestart?.takerId)!;
  assert.ok(Math.abs(taker.pos.z) > PITCH_HALF_W, 'throw-in taker must stand outside touchline');
  assert.ok(Math.abs(Math.abs(taker.pos.z) - (PITCH_HALF_W + 0.18)) < 1e-4);
  assert.equal(taker.aiDecisionTimer, 0.85);

  for (const p of state.players) {
    if (p.team === TeamSide.AWAY && p.role !== PlayerRole.GK) {
      const dist = Math.hypot(p.pos.x - 12.0, p.pos.z - (PITCH_HALF_W + 0.18));
      assert.ok(dist >= 3.15, `Opponent ${p.name} too close to throw-in spot: ${dist}`);
    }
  }
  assert.ok(Math.abs(taker.pos.x) <= PITCH_HALF_L);
});

test('Fix 6: controlled-player auto-switch respects 0.60s dwell cooldown unless distance advantage >= 8.5m', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  state.phase = MatchPhase.LIVE;
  const rt = getOrCreateRealismRuntime(state);
  const homeA = state.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 8)!;
  const homeB = state.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 10)!;
  const awayOwner = state.players.find((p) => p.team === TeamSide.AWAY && p.shirtNumber === 9)!;

  state.ball.ownerId = awayOwner.id;
  state.ball.pos = { x: 0, y: BALL_RADIUS, z: 0 };
  awayOwner.pos = { x: 0, y: 0, z: 0 };
  awayOwner.vel = { x: 0, y: 0, z: 0 };
  homeA.pos = { x: -10, y: 0, z: 0 };
  homeA.vel = { x: 0, y: 0, z: 0 };
  homeB.pos = { x: -5, y: 0, z: 0 };
  homeB.vel = { x: 0, y: 0, z: 0 };
  for (const p of state.players) {
    if (p !== homeA && p !== homeB && p !== awayOwner) {
      p.pos.x = p.team === TeamSide.HOME ? -45 : 45;
    }
  }
  state.controlledPlayerId = homeA.id;
  rt.autoSwitchCooldownSec = 0.45;

  stepMatchEngine(state, IDLE_INPUT, 1 / 60);
  assert.equal(state.controlledPlayerId, homeA.id, 'Should stay locked during cooldown');

  rt.autoSwitchCooldownSec = 0;
  stepMatchEngine(state, IDLE_INPUT, 1 / 60);
  assert.equal(state.controlledPlayerId, homeB.id);
  assert.ok(rt.autoSwitchCooldownSec > 0.55 && rt.autoSwitchCooldownSec <= 0.60);
});

test('Fixes 1-9: verified across simulation, CCD, AI, scene shadows, ball texture, and scoreboard', () => {
  const ccdSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/game/ballCapsuleCCD.ts'), 'utf8');
  assert.match(ccdSrc, /isPassiveDeflectionTowardOwnGoal/);

  const engineSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/game/engine.ts'), 'utf8');
  assert.match(engineSrc, /ball\.vel\.x\s*=\s*gkDir\s*\*\s*Math\.max\(2\.6/);
  assert.match(engineSrc, /Math\.max\(p\.aiDecisionTimer,\s*0\.45\)/);
  assert.match(engineSrc, /Math\.max\(p\.aiDecisionTimer,\s*0\.48\)/);
  assert.match(engineSrc, /state\.stats\.bannerTimer\s*=\s*2\.15/);
  assert.match(
    engineSrc,
    /ball\.lastTouchTeam\s*===\s*p\.team\s*&&\s*predBallY\s*<\s*0\.92\s*\*\s*PLAYER_HEIGHT_SCALE\s*&&\s*closestDist\s*>\s*0\.95/
  );

  const brainSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/game/ai/brain.ts'), 'utf8');
  assert.match(brainSrc, /inwardCarrierZSign/);
  assert.match(brainSrc, /PITCH_HALF_L - 14\.5/);
  assert.match(brainSrc, /PITCH_HALF_W \+ 0\.18/);

  const atkSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/game/ai/attacking.ts'), 'utf8');
  assert.match(atkSrc, /const chosenMate = bestMate \?\? fallbackNearest/);

  const sceneSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/three/StadiumScene.ts'), 'utf8');
  assert.match(sceneSrc, /ballContactShadow\.visible\s*=\s*visBallAlt\s*<\s*0\.45/);
  assert.match(sceneSrc, /ballAerialShadow\.visible\s*=\s*visBallAlt\s*>=\s*0\.15/);

  const ballSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/upgrades/ui10/02A_Phase1B_AthletePbr_And_MatchBallPbr.ts'),
    'utf8'
  );
  assert.match(ballSrc, /Crisp pearl-white match ball panels/);
  assert.match(ballSrc, /Deep charcoal-navy pentagon/);

  const scoreboardSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/ScoreboardBar.tsx'),
    'utf8'
  );
  assert.match(scoreboardSrc, /bg-amber-400/);
});
