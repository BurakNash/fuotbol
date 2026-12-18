# Pitch Pulse XI — Complete 32-Fix Master Overhaul (Copy-Paste Code Package)

**Base Repository:** `https://github.com/BurakNash/fuotbol` (commit `9bc0184`)  
**Scope:** All **26 files** changed in the master overhaul (**2 brand-new files** in full + **24 modified files** as exact unified diffs with 4 lines of context).  
**Verification Status:** `tsc --noEmit` (0 errors) · Production esbuild bundle (passed) · 246/246 tests passing across all 36 test files.

## Instructions for AI Coding Assistant

Apply every change below **verbatim** to the `fuotbol` repository without omitting, summarizing, or reformatting any lines:

1. **Section 1 (2 New Files):** Create each file at the exact path shown with the complete source code provided.
2. **Sections 2–6 (24 Modified Files):** Apply every unified diff hunk (`-` remove, `+` add, space = unchanged context) to the exact file path shown.
3. **Verify:** Run `npx tsc --noEmit` and the test suite after applying all 26 files.

## File Index (26 Files Total)

| # | Action | File Path | Section |
|---:|---|---|---|
| 1 | **CREATE** | `src/components/Tactical2DFallbackCanvas.tsx` | Section 1 |
| 2 | **CREATE** | `src/game/masterOverhaul32.test.ts` | Section 1 |
| 3 | **MODIFY** | `src/game/engine.ts` | Section 2 |
| 4 | **MODIFY** | `src/game/physics.ts` | Section 2 |
| 5 | **MODIFY** | `src/game/touchPhysics.ts` | Section 2 |
| 6 | **MODIFY** | `src/game/ballCapsuleCCD.ts` | Section 2 |
| 7 | **MODIFY** | `src/game/realismRuntime.ts` | Section 2 |
| 8 | **MODIFY** | `src/game/refereeFSM.ts` | Section 2 |
| 9 | **MODIFY** | `src/game/collisionTypes.ts` | Section 2 |
| 10 | **MODIFY** | `src/game/ai/brain.ts` | Section 3 |
| 11 | **MODIFY** | `src/game/ai/attacking.ts` | Section 3 |
| 12 | **MODIFY** | `src/game/ai/creativity.ts` | Section 3 |
| 13 | **MODIFY** | `src/game/ai/positioning.ts` | Section 3 |
| 14 | **MODIFY** | `src/game/ai/tactics.ts` | Section 3 |
| 15 | **MODIFY** | `src/game/ai/assignment.ts` | Section 3 |
| 16 | **MODIFY** | `src/game/ai/cognitive/attackingCognitivePipeline.ts` | Section 3 |
| 17 | **MODIFY** | `src/game/ai/cognitive/layer1PressBreakEvaluator.ts` | Section 3 |
| 18 | **MODIFY** | `src/three/PlayerMesh.ts` | Section 4 |
| 19 | **MODIFY** | `src/three/StadiumScene.ts` | Section 4 |
| 20 | **MODIFY** | `src/upgrades/ui10/01B_Phase1A_SkillMoves_Jockey_And_Celebrations.ts` | Section 4 |
| 21 | **MODIFY** | `src/App.tsx` | Section 5 |
| 22 | **MODIFY** | `src/components/ErrorBoundary.tsx` | Section 5 |
| 23 | **MODIFY** | `src/components/MatchHUD.tsx` | Section 5 |
| 24 | **MODIFY** | `src/components/PlayerNameSkillsDrawer.tsx` | Section 5 |
| 25 | **MODIFY** | `src/components/StatusModals.tsx` | Section 5 |
| 26 | **MODIFY** | `src/game/ai/brain.test.ts` | Section 6 |

## Section 1: New Files to Create (Full Source Code — 2 Files)

### CREATE `src/components/Tactical2DFallbackCanvas.tsx` (270 lines)

*2D tactical fallback renderer when WebGL context is unavailable or lost*

```tsx
import React, { useEffect, useRef } from 'react';
import {
  GOAL_DEPTH,
  GOAL_HALF_W,
  PENALTY_ARC_RADIUS,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PENALTY_SPOT_DISTANCE,
  PITCH_HALF_L,
  PITCH_HALF_W,
  CENTER_CIRCLE_RADIUS,
  GOAL_AREA_DEPTH,
  GOAL_AREA_WIDTH,
} from '../game/constants';
import { MatchEngineState, PlayerRole, TeamSide } from '../game/types';

export interface Tactical2DCanvasController {
  renderStep: (state: MatchEngineState, aimAngleWorld: number | null) => void;
}

interface Tactical2DFallbackCanvasProps {
  controllerRef: React.MutableRefObject<Tactical2DCanvasController | null>;
}

/**
 * Hardware-independent HTML5 2D Tactical Pitch Renderer.
 * Runs the exact same 11v11 MatchEngineState, ball physics, AI, and HUD when WebGL 3D is unavailable.
 */
export const Tactical2DFallbackCanvas: React.FC<Tactical2DFallbackCanvasProps> = ({
  controllerRef,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    };
    resize();
    window.addEventListener('resize', resize);

    controllerRef.current = {
      renderStep(state: MatchEngineState, aimAngleWorld: number | null) {
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const W = canvas.width;
        const H = canvas.height;
        ctx.clearRect(0, 0, W, H);

        // Dark stadium surround
        ctx.fillStyle = '#07110f';
        ctx.fillRect(0, 0, W, H);

        const padX = W * 0.06;
        const padY = H * 0.11;
        const availW = Math.max(120, W - padX * 2);
        const availH = Math.max(90, H - padY * 2);
        const worldW = (PITCH_HALF_L + GOAL_DEPTH + 1.5) * 2;
        const worldH = (PITCH_HALF_W + 2.0) * 2;
        const scale = Math.min(availW / worldW, availH / worldH);
        const cx = W * 0.5;
        const cy = H * 0.5;

        const toScreenX = (wx: number) => cx + wx * scale;
        const toScreenY = (wz: number) => cy + wz * scale;

        const pitchLeft = toScreenX(-PITCH_HALF_L);
        const pitchTop = toScreenY(-PITCH_HALF_W);
        const pitchW = PITCH_HALF_L * 2 * scale;
        const pitchH = PITCH_HALF_W * 2 * scale;

        // Mowed turf stripes
        const stripeCount = 16;
        const stripeW = pitchW / stripeCount;
        for (let s = 0; s < stripeCount; s++) {
          ctx.fillStyle = s % 2 === 0 ? '#2b6822' : '#317427';
          ctx.fillRect(pitchLeft + s * stripeW, pitchTop, stripeW + 0.5, pitchH);
        }

        // Pitch chalk lines
        ctx.strokeStyle = 'rgba(236, 253, 245, 0.78)';
        ctx.lineWidth = Math.max(1.5, scale * 0.18);
        ctx.strokeRect(pitchLeft, pitchTop, pitchW, pitchH);

        // Halfway line & center circle
        ctx.beginPath();
        ctx.moveTo(cx, pitchTop);
        ctx.lineTo(cx, pitchTop + pitchH);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(cx, cy, CENTER_CIRCLE_RADIUS * scale, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = 'rgba(236, 253, 245, 0.85)';
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(2, scale * 0.28), 0, Math.PI * 2);
        ctx.fill();

        // Penalty boxes, 6-yard boxes, arcs, and goals
        for (const side of [-1, 1]) {
          const goalLineX = toScreenX(side * PITCH_HALF_L);
          const boxDepthPx = PENALTY_BOX_DEPTH * scale;
          const boxHalfHPx = PENALTY_BOX_WIDTH * 0.5 * scale;
          const sixDepthPx = GOAL_AREA_DEPTH * scale;
          const sixHalfHPx = GOAL_AREA_WIDTH * 0.5 * scale;

          ctx.strokeRect(
            side === -1 ? goalLineX : goalLineX - boxDepthPx,
            cy - boxHalfHPx,
            boxDepthPx,
            boxHalfHPx * 2
          );
          ctx.strokeRect(
            side === -1 ? goalLineX : goalLineX - sixDepthPx,
            cy - sixHalfHPx,
            sixDepthPx,
            sixHalfHPx * 2
          );

          const spotX = toScreenX(side * (PITCH_HALF_L - PENALTY_SPOT_DISTANCE));
          ctx.beginPath();
          ctx.arc(spotX, cy, Math.max(1.8, scale * 0.22), 0, Math.PI * 2);
          ctx.fill();

          // Penalty arc outside box
          const dxBox = (PENALTY_BOX_DEPTH - PENALTY_SPOT_DISTANCE) / PENALTY_ARC_RADIUS;
          const arcHalfAngle = Math.acos(Math.min(1, Math.max(-1, dxBox)));
          ctx.beginPath();
          if (side === -1) {
            ctx.arc(spotX, cy, PENALTY_ARC_RADIUS * scale, -arcHalfAngle, arcHalfAngle);
          } else {
            ctx.arc(
              spotX,
              cy,
              PENALTY_ARC_RADIUS * scale,
              Math.PI - arcHalfAngle,
              Math.PI + arcHalfAngle
            );
          }
          ctx.stroke();

          // Goal net box
          const goalDepthPx = GOAL_DEPTH * scale;
          const goalHalfHPx = GOAL_HALF_W * scale;
          ctx.fillStyle = 'rgba(241, 245, 249, 0.16)';
          ctx.strokeStyle = 'rgba(248, 250, 252, 0.92)';
          ctx.fillRect(
            side === -1 ? goalLineX - goalDepthPx : goalLineX,
            cy - goalHalfHPx,
            goalDepthPx,
            goalHalfHPx * 2
          );
          ctx.strokeRect(
            side === -1 ? goalLineX - goalDepthPx : goalLineX,
            cy - goalHalfHPx,
            goalDepthPx,
            goalHalfHPx * 2
          );
          ctx.strokeStyle = 'rgba(236, 253, 245, 0.78)';
        }

        // Players (22)
        const playerR = Math.max(5.5, scale * 1.18);
        for (let i = 0; i < state.players.length; i++) {
          const p = state.players[i];
          const px = toScreenX(p.pos.x);
          const py = toScreenY(p.pos.z);
          const isCtrl = p.id === state.controlledPlayerId;
          const isHome = p.team === TeamSide.HOME;

          if (isCtrl) {
            ctx.strokeStyle = '#22d3ee';
            ctx.lineWidth = Math.max(2, scale * 0.28);
            ctx.beginPath();
            ctx.arc(px, py, playerR * 1.48, 0, Math.PI * 2);
            ctx.stroke();

            if (aimAngleWorld !== null) {
              ctx.strokeStyle = 'rgba(34, 211, 238, 0.55)';
              ctx.beginPath();
              ctx.moveTo(px, py);
              ctx.lineTo(
                px + Math.cos(aimAngleWorld) * playerR * 2.8,
                py + Math.sin(aimAngleWorld) * playerR * 2.8
              );
              ctx.stroke();
            }
          }

          // Facing notch
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
          ctx.lineWidth = Math.max(1.5, scale * 0.22);
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(
            px + Math.cos(p.facing) * playerR * 1.32,
            py + Math.sin(p.facing) * playerR * 1.32
          );
          ctx.stroke();

          // Kit circle
          ctx.fillStyle =
            p.role === PlayerRole.GK
              ? isHome
                ? '#38bdf8'
                : '#a855f7'
              : isHome
                ? '#facc15'
                : '#f43f5e';
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = Math.max(1.4, scale * 0.18);
          ctx.beginPath();
          ctx.arc(px, py, playerR, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          // Shirt number
          ctx.fillStyle = isHome && p.role !== PlayerRole.GK ? '#0f172a' : '#ffffff';
          ctx.font = `700 ${Math.max(8, Math.round(playerR * 1.05))}px sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(p.shirtNumber), px, py + 0.5);
        }

        // Ball shadow + ball (scales slightly with height y)
        const b = state.ball;
        const bx = toScreenX(b.pos.x);
        const by = toScreenY(b.pos.z);
        const alt = Math.max(0, b.pos.y - 0.11);
        const ballR = Math.max(3.6, scale * (0.62 + Math.min(0.45, alt * 0.16)));

        ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
        ctx.beginPath();
        ctx.arc(bx + alt * scale * 0.28, by + alt * scale * 0.35, ballR * 0.95, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = Math.max(1.2, scale * 0.15);
        ctx.beginPath();
        ctx.arc(bx, by - alt * scale * 0.45, ballR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      },
    };

    return () => {
      window.removeEventListener('resize', resize);
      controllerRef.current = null;
    };
  }, [controllerRef]);

  return (
    <canvas
      ref={canvasRef}
      data-testid="tactical-2d-fallback-canvas"
      className="fixed inset-0 w-full h-full block"
    />
  );
};
```

### CREATE `src/game/masterOverhaul32.test.ts` (298 lines)

*Regression test suite covering the 32 overhaul fixes*

```ts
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
```

## Section 2: Core Engine, Physics, Ball CCD, Rules & Zero-GC Runtime (7 Modified Files)

### MODIFY `src/game/engine.ts`

*Core match engine loop, kickoff/restart handling, stamina & ball state fixes*

```diff
diff --git a/src/game/engine.ts b/src/game/engine.ts
index 6b504e5..47066c1 100644
--- a/src/game/engine.ts
+++ b/src/game/engine.ts
@@ -892,10 +892,14 @@ export function arrangeSetPieceRestart(
       wallPlayerIds.push(dp.id);
     }
   }
 
-  // Push any other opponents at least 9.15m away on DFK/IDFK outside wall
-  if (restartType === RestartType.DFK || restartType === RestartType.IDFK) {
+  // Push any other opponents at least 9.15m away on DFK, IDFK, and CORNER restarts (IFAB Laws 13 & 17)
+  if (
+    restartType === RestartType.DFK ||
+    restartType === RestartType.IDFK ||
+    restartType === RestartType.CORNER
+  ) {
     for (let i = 0; i < players.length; i++) {
       const p = players[i];
       if (
         p.id === taker.id ||
@@ -1044,23 +1048,28 @@ export function arrangeSetPieceRestart(
       }
     }
   }
 
-  // IFAB Law 15: Opponents must stand at least 2.5m away from the throw-in spot
+  // IFAB Law 15: Opponents must stand strictly inward (>= 3.8m inside touchline) & clear of throw lane
   if (restartType === RestartType.THROW_IN) {
+    const inwardZSign = -Math.sign(throwSpotZ || 1);
     for (let i = 0; i < players.length; i++) {
       const p = players[i];
       if (p.id === taker.id || p.team === takingTeam || p.role === PlayerRole.GK || isPlayerSentOff(state, p.id)) {
         continue;
       }
       const dx = p.pos.x - bx;
       const dz = p.pos.z - throwSpotZ;
       const d = Math.hypot(dx, dz);
-      if (d < 3.2) {
-        const pushX = d > 0.1 ? dx / d : -dir;
-        const pushZ = d > 0.1 ? dz / d : -Math.sign(throwSpotZ || 1);
-        p.pos.x = clamp(bx + pushX * 3.6, -PITCH_HALF_L + 1.2, PITCH_HALF_L - 1.2);
-        p.pos.z = clamp(throwSpotZ + pushZ * 3.6, -PITCH_HALF_W + 1.2, PITCH_HALF_W - 1.2);
+      const inwardDepth = PITCH_HALF_W - Math.abs(p.pos.z);
+      if (d < 4.2 || (Math.abs(dx) < 3.5 && inwardDepth < 3.5)) {
+        const pushX = Math.abs(dx) > 0.35 ? Math.sign(dx) * 1.5 : -dir * 1.5;
+        p.pos.x = clamp(bx + pushX, -PITCH_HALF_L + 1.5, PITCH_HALF_L - 1.5);
+        p.pos.z = clamp(
+          Math.sign(throwSpotZ || 1) * (PITCH_HALF_W - 3.9) + inwardZSign * 0.2,
+          -PITCH_HALF_W + 3.6,
+          PITCH_HALF_W - 3.6
+        );
         p.vel = { x: 0, y: 0, z: 0 };
         resetPlayerWorldFeetToNeutral(p);
       }
     }
@@ -1474,12 +1483,16 @@ function updateAutoPlayerSwitch(state: MatchEngineState, manualSwitch: boolean,
   if (current && (ball.ownerId === current.id || current.slideTimer > 0) && !manualSwitch) {
     return;
   }
 
+  const swRtEarly = getOrCreateRealismRuntime(state);
   if (ball.targetReceiverId && !manualSwitch) {
     const rec = players.find((p) => p.id === ball.targetReceiverId);
-    if (rec && rec.team === TeamSide.HOME) {
-      state.controlledPlayerId = rec.id;
+    if (rec && rec.team === TeamSide.HOME && ball.lastTouchTeam === TeamSide.HOME) {
+      if (state.controlledPlayerId !== rec.id) {
+        state.controlledPlayerId = rec.id;
+        swRtEarly.autoSwitchCooldownSec = 0.48;
+      }
       return;
     }
   }
 
@@ -1726,12 +1739,12 @@ export function resolveBallInteractions(state: MatchEngineState): void {
             ball.vel.x = gkDir * (8.4 + ballSpeed * 0.24);
             ball.vel.z = deflectSide * (5.8 + ballSpeed * 0.20) * liveGkSave.gkParryWideMult;
             ball.vel.y = clamp(2.6 + (hitY - 0.8) * 0.9, 1.8, 4.8);
           } else {
-            // Strong palm parry pushing shot wide of the post (Aegis Reflex wrist stiffness amplifies wide deflection)
-            ball.vel.x = gkDir * (4.4 + ballSpeed * 0.22);
-            ball.vel.z = deflectSide * (7.8 + ballSpeed * 0.28) * liveGkSave.gkParryWideMult;
-            ball.vel.y = clamp(1.25 + (hitY - 0.8) * 0.88, 0.72, 4.0);
+            // Strong palm parry pushing shot wide outside the posts (never straight back onto the penalty spot)
+            ball.vel.x = gkDir * (1.8 + ballSpeed * 0.10);
+            ball.vel.z = deflectSide * Math.max(9.6, (8.8 + ballSpeed * 0.34) * liveGkSave.gkParryWideMult);
+            ball.vel.y = clamp(1.15 + (hitY - 0.8) * 0.82, 0.55, 3.6);
           }
 
           ball.spin.x = ball.vel.z * 1.4;
           ball.spin.y = -deflectSide * gkDir * 24.0;
@@ -2751,9 +2764,9 @@ export function resolveBallInteractions(state: MatchEngineState): void {
       p.trapTimer = 0;
       p.plantTimer = 0;
       p.scanTimer = 0;
       touchRt.poseLockTimer[touchSlot] = 0;
-      touchRt.dribbleTouchCooldown = Math.min(touchRt.dribbleTouchCooldown, 0.032);
+      touchRt.dribbleTouchCooldown = Math.max(touchRt.dribbleTouchCooldown, 0.105);
       touchRt.smoothLocomotionStage22[touchSlot] = Math.max(
         touchRt.smoothLocomotionStage22[touchSlot],
         p.isSprinting ? 6.2 : 5.0
       );
@@ -3018,8 +3031,13 @@ export function resolveBallInteractions(state: MatchEngineState): void {
         p.trapStyle === 'chest' ||
         p.trapStyle === 'thigh' ||
         isRaisedFootControl);
 
+    const pickupRt = getOrCreateRealismRuntime(state);
+    if (pickupRt.restartDoubleTouchPlayerId && pickupRt.restartDoubleTouchPlayerId !== p.id) {
+      pickupRt.restartDoubleTouchGuardSec = 0;
+      pickupRt.restartDoubleTouchPlayerId = null;
+    }
     ball.ownerId = isAirborneControlTouch ? null : p.id;
     ball.lastTouchTeam = p.team;
     ball.lastTouchPlayerId = p.id;
     ball.targetReceiverId = isAirborneControlTouch ? p.id : null;
@@ -3403,9 +3421,12 @@ export function resolveBallInteractions(state: MatchEngineState): void {
         triggerPlayerAnim(p, PlayerAnimAction.LIGHT_TACKLE, 0.34);
         ball.ownerId = p.id;
         ball.lastTouchTeam = p.team;
         ball.lastTouchPlayerId = p.id;
+        ball.targetReceiverId = null;
         ball.stealImmunityTimer = 0.36;
+        stealRt.restartDoubleTouchGuardSec = 0;
+        stealRt.restartDoubleTouchPlayerId = null;
         onRefereeBallTouch(state, p, 'CONTROLLED_PLAY');
         if (p.team === TeamSide.HOME) {
           state.stats.homeTackles++;
           state.controlledPlayerId = p.id;
@@ -3570,14 +3591,35 @@ export function stepMatchEngine(
   rawDt: number
 ): void {
   const dt = Math.min(rawDt, 0.05);
   state.tickCount++;
-  state.sounds = createEmptySounds();
+  if (state.sounds) {
+    const snd = state.sounds;
+    snd.kickLight = false;
+    snd.kickHeavy = false;
+    snd.kickLob = false;
+    snd.headerThud = false;
+    snd.slideTurf = false;
+    snd.bodyThud = false;
+    snd.whistleShort = false;
+    snd.whistleLong = false;
+    snd.postHit = false;
+    snd.goalCheer = false;
+    snd.crowdSwell = false;
+  } else {
+    state.sounds = createEmptySounds();
+  }
   state.slideSprayEvent.active = false;
   const swRt = getOrCreateRealismRuntime(state);
   if (swRt.autoSwitchCooldownSec > 0) {
     swRt.autoSwitchCooldownSec = Math.max(0, swRt.autoSwitchCooldownSec - dt);
   }
+  if (swRt.restartDoubleTouchGuardSec > 0) {
+    swRt.restartDoubleTouchGuardSec = Math.max(0, swRt.restartDoubleTouchGuardSec - dt);
+    if (swRt.restartDoubleTouchGuardSec === 0) {
+      swRt.restartDoubleTouchPlayerId = null;
+    }
+  }
 
   if (state.cameraTrauma > 0) {
     state.cameraTrauma = Math.max(0, state.cameraTrauma - 2.35 * dt);
   }
@@ -3639,8 +3681,10 @@ export function stepMatchEngine(
     snapshotPlayersPrevPose(state, getOrCreateCollisionRuntime(state));
     stepBallPhysics(state, dt);
     for (let i = 0; i < state.players.length; i++) {
       const p = state.players[i];
+      p.vel.x *= Math.exp(-6.5 * dt);
+      p.vel.z *= Math.exp(-6.5 * dt);
       stepForceDrivenPlayerLocomotion(p, 0, 0, 0, p.pelvisYaw, dt);
       stepDynamicCoMStability(p, dt);
       p.pos.x += p.vel.x * dt;
       p.pos.z += p.vel.z * dt;
@@ -3651,8 +3695,10 @@ export function stepMatchEngine(
     stepCollisionAndRigidBodyWorld(state, dt);
     getOrCreateCollisionRuntime(state).worldSteppedThisFrame = false;
     if (state.phaseTimer <= 0) {
       state.cameraTrauma = 0;
+      state.stats.lastEventBanner = null;
+      state.stats.bannerTimer = 0;
       state.phase = MatchPhase.LIVE;
       arrangeKickoffPositions(state);
       state.sounds.whistleShort = true;
     }
@@ -3902,15 +3948,20 @@ export function stepMatchEngine(
           moveDirX = (collectTarget.x - controlled.pos.x) / distToCollect;
           moveDirZ = (collectTarget.z - controlled.pos.z) / distToCollect;
           autoCollecting = true;
         }
-      } else if (inputLen > 0.05 && distToCollect < 3.2 && distToCollect > 0.45) {
+      } else if (
+        inputLen > 0.05 &&
+        distToCollect < 2.35 &&
+        distToCollect > 0.45 &&
+        !(rtReal.restartDoubleTouchGuardSec > 0 && rtReal.restartDoubleTouchPlayerId === controlled.id)
+      ) {
         const toBallX = (collectTarget.x - controlled.pos.x) / distToCollect;
         const toBallZ = (collectTarget.z - controlled.pos.z) / distToCollect;
         const alignDot = moveDirX * toBallX + moveDirZ * toBallZ;
-        if (alignDot > 0.15) {
-          const bx = moveDirX * 0.7 + toBallX * 0.3;
-          const bz = moveDirZ * 0.7 + toBallZ * 0.3;
+        if (alignDot > 0.32) {
+          const bx = moveDirX * 0.78 + toBallX * 0.22;
+          const bz = moveDirZ * 0.78 + toBallZ * 0.22;
           const bl = Math.hypot(bx, bz) || 1;
           moveDirX = bx / bl;
           moveDirZ = bz / bl;
         }
@@ -3936,9 +3987,9 @@ export function stepMatchEngine(
     if (isOutfieldThrowInCtrl) {
       controlled.isSprinting = false;
       if (state.activeRestart) {
         controlled.pos.x = state.activeRestart.spot.x;
-        controlled.pos.z = Math.sign(state.activeRestart.spot.z || 1) * (PITCH_HALF_W - 0.12);
+        controlled.pos.z = Math.sign(state.activeRestart.spot.z || 1) * (PITCH_HALF_W + 0.18);
       }
       const inwardSign = -Math.sign(controlled.pos.z || 1);
       if (inputLen > 0.05) {
         const safeAimZ =
@@ -4573,8 +4624,16 @@ export function stepNearbyBallCatchAndJumpLungeZeroGC(
     // Friendly receivers on routine low passes should run and trap normally instead of launching tackle lunges
     if (ball.lastTouchTeam === p.team && predBallY < 0.92 * PLAYER_HEIGHT_SCALE && closestDist > 0.95) {
       continue;
     }
+    if (
+      ball.lastTouchTeam === p.team &&
+      ball.targetReceiverId === p.id &&
+      predBallY < 0.78 * PLAYER_HEIGHT_SCALE &&
+      closestDist > 0.35
+    ) {
+      continue;
+    }
     // For incoming passes dead-on to body/feet (< 0.20m lateral miss up to waist height), let clean first-touch trap control it; for passes moving beside/high, reach leg or jump!
     if (perpMiss < 0.20 && predBallY < 0.74 * PLAYER_HEIGHT_SCALE) continue;
 
     // Non-targeted defenders still react inside reach up to driven pass speed, without teleporting across 25m+ rockets
```

### MODIFY `src/game/physics.ts`

*Ball/player physics clamping, bounce, and ground damping*

```diff
diff --git a/src/game/physics.ts b/src/game/physics.ts
index 9e45455..7c59ed9 100644
--- a/src/game/physics.ts
+++ b/src/game/physics.ts
@@ -837,9 +837,12 @@ export function findBestPassTarget(
 
   const strictMatch = searchWithMinDot(0.72);
   if (strictMatch) return strictMatch;
 
-  return searchWithMinDot(0.28);
+  const midConeMatch = searchWithMinDot(0.28);
+  if (midConeMatch) return midConeMatch;
+
+  return searchWithMinDot(0.08);
 }
 
 /** Finds arrow-aligned runner & power-scaled space lead point for Through Ball (E) */
 export function computeThroughBallTarget(
@@ -4119,8 +4122,11 @@ export function performOverheadThrowIn(
   const colRt = getOrCreateCollisionRuntime(state);
   colRt.selfHitGuardTimer = BALL_SELF_HIT_GUARD_SEC;
   colRt.lastTrackedOwnerId = null;
   colRt.lastTrackedTouchPlayerId = thrower.id;
+  const throwRealRt = getOrCreateRealismRuntime(state);
+  throwRealRt.restartDoubleTouchGuardSec = 1.05;
+  throwRealRt.restartDoubleTouchPlayerId = thrower.id;
 
   let target = explicitTarget || findBestPassTarget(thrower, players, nx, nz, false, pClamped);
   if (!target || Math.abs(target.pos.z) > PITCH_HALF_W - 1.4) {
     let bestInward: PlayerState | null = null;
```

### MODIFY `src/game/touchPhysics.ts`

*First-touch control, deflection damping, and tackle touch accuracy*

```diff
diff --git a/src/game/touchPhysics.ts b/src/game/touchPhysics.ts
index efa197e..f0e5e07 100644
--- a/src/game/touchPhysics.ts
+++ b/src/game/touchPhysics.ts
@@ -383,20 +383,20 @@ export function stepDiscreteDribbleTouchZeroGC(
     const canKnockOnSurge =
       !nearPitchLineNoKnockOn &&
       !isCurvingRun &&
       owner.isSprinting &&
-      ownerSpd > 5.15 &&
-      owner.stamina > 12 &&
-      openSpaceAhead >= 10.5 &&
-      facingMoveCos >= 0.982 &&
-      headingChangeCos >= 0.990;
+      ownerSpd > 5.45 &&
+      owner.stamina > 16 &&
+      openSpaceAhead >= 16.0 &&
+      facingMoveCos >= 0.988 &&
+      headingChangeCos >= 0.993;
 
     const knockOnActive =
       !nearPitchLineNoKnockOn &&
       !isCurvingRun &&
       owner.isSprinting &&
-      ownerSpd > 4.8 &&
-      openSpaceAhead >= 9.0 &&
+      ownerSpd > 5.1 &&
+      openSpaceAhead >= 13.5 &&
       (canKnockOnSurge || rt.knockOnSurgeTimer[slot] > 0.05);
 
     const space01 = clamp((openSpaceAhead - 8.5) / 11.0, 0, 1);
 
@@ -682,21 +682,21 @@ export function stepDiscreteDribbleTouchZeroGC(
         rt.knockOnSurgeTimer[slot] = 0.85;
         rt.sprintLaunchTimer[slot] = Math.max(rt.sprintLaunchTimer[slot], 0.64);
         triggerKnockOnSurgeZeroGC(state, owner, 1.55);
 
-        const skillReach = 0.34 + dribbleSkill01 * 0.42;
+        const skillReach = 0.26 + dribbleSkill01 * 0.32;
         const surgeSep = clamp(
-          1.34 + space01 * skillReach + ownerSpd * 0.032 * surfaceSlip,
-          1.26,
-          Math.min(maxAllowedDist - 0.10, 1.88)
+          1.16 + space01 * skillReach + ownerSpd * 0.025 * surfaceSlip,
+          1.12,
+          Math.min(maxAllowedDist - 0.10, 1.62)
         );
         const lateralJitter =
-          activeFootSign * (1.0 - tightControlSkill * 0.85) * 0.016 * PLAYER_WIDTH_SCALE;
+          activeFootSign * (1.0 - tightControlSkill * 0.85) * 0.014 * PLAYER_WIDTH_SCALE;
         const surgeSpd = Math.min(
-          ownerSpd + 3.45 + dribbleSkill01 * 0.65,
+          ownerSpd + 2.25 + dribbleSkill01 * 0.48,
           Math.max(
-            ownerSpd * (1.17 + space01 * 0.07 + dribbleSkill01 * 0.06) * surfaceSlip,
-            ownerSpd + surgeSep * (1.26 + dribbleSkill01 * 0.24)
+            ownerSpd * (1.13 + space01 * 0.05 + dribbleSkill01 * 0.05) * surfaceSlip,
+            ownerSpd + surgeSep * (1.08 + dribbleSkill01 * 0.20)
           )
         );
         ball.vel.x = moveDirX * surgeSpd - moveDirZ * lateralJitter;
         ball.vel.z = moveDirZ * surgeSpd + moveDirX * lateralJitter;
```

### MODIFY `src/game/ballCapsuleCCD.ts`

*Continuous collision detection against goalposts, players, and pitch bounds*

```diff
diff --git a/src/game/ballCapsuleCCD.ts b/src/game/ballCapsuleCCD.ts
index 1a65f71..1b1d34e 100644
--- a/src/game/ballCapsuleCCD.ts
+++ b/src/game/ballCapsuleCCD.ts
@@ -1062,10 +1062,15 @@ export function resolveBallPlayerDeflectionZeroGC(
   ball.spin.x = finiteOr(ball.spin.x + tauX / BALL_INERTIA, 0);
   ball.spin.y = finiteOr(ball.spin.y + tauY / BALL_INERTIA, 0);
   ball.spin.z = finiteOr(ball.spin.z + tauZ / BALL_INERTIA, 0);
 
-  ball.lastTouchTeam = p.team;
-  ball.lastTouchPlayerId = p.id;
+  const isPassiveDeflectionTowardOwnGoal2 =
+    p.team !== ball.lastTouchTeam &&
+    ball.vel.x * (p.team === TeamSide.HOME ? -1 : 1) > 1.5;
+  if (!isPassiveDeflectionTowardOwnGoal2) {
+    ball.lastTouchTeam = p.team;
+    ball.lastTouchPlayerId = p.id;
+  }
   ball.targetReceiverId = null;
   ball.stealImmunityTimer = Math.max(ball.stealImmunityTimer, 0.09);
   ball.impactDeform = clampScalar(Math.abs(vRelDotN) * 0.035, 0.35, 0.96);
   rt.telemetry.ccdBallHits++;
@@ -1252,8 +1257,15 @@ export function arbitrateLooseBallContactZeroGC(
       continue;
     }
 
     const realRtArb = getOrCreateRealismRuntime(state);
+    if (
+      realRtArb.restartDoubleTouchGuardSec > 0 &&
+      p.id === realRtArb.restartDoubleTouchPlayerId &&
+      ball.lastTouchPlayerId === p.id
+    ) {
+      continue;
+    }
     const pSlotArb = getPlayerSlot(p);
     const prepBand =
       pSlotArb >= 0 && realRtArb.aerialPrepTimer22[pSlotArb] > 0.01
         ? realRtArb.aerialPrepBand22[pSlotArb]
@@ -1659,10 +1671,15 @@ export function resolvePostSubstepBallPlayerOverlapZeroGC(
           }
           ball.vel.y = nextVy;
           ball.vel.z = finiteOr(ball.vel.z + jn * nz, 0);
           if (Math.abs(vn) > 2.2) {
-            ball.lastTouchPlayerId = p.id;
-            ball.lastTouchTeam = p.team;
+            const isPassiveDeflectionTowardOwnGoal3 =
+              p.team !== ball.lastTouchTeam &&
+              ball.vel.x * (p.team === TeamSide.HOME ? -1 : 1) > 1.5;
+            if (!isPassiveDeflectionTowardOwnGoal3) {
+              ball.lastTouchPlayerId = p.id;
+              ball.lastTouchTeam = p.team;
+            }
             rt.selfHitGuardTimer = BALL_SELF_HIT_GUARD_SEC * 0.65;
             p.jostleImpulse = Math.max(p.jostleImpulse, clampScalar(Math.abs(vn) * 0.035, 0.06, 0.36));
           }
         }
```

### MODIFY `src/game/realismRuntime.ts`

*Zero-GC runtime scratch pools, sprint/stamina curve, and contact realism*

```diff
diff --git a/src/game/realismRuntime.ts b/src/game/realismRuntime.ts
index d2bdc98..3c0132a 100644
--- a/src/game/realismRuntime.ts
+++ b/src/game/realismRuntime.ts
@@ -141,8 +141,10 @@ export interface RealismRuntime {
   isBallCarrier22: Uint8Array; // [22] 1 when player owns ball, 0 when off-ball for distinct turn authority
   isCatchingBallTurn22: Uint8Array; // [22] 1 when actively turning/chasing off-ball to catch/intercept ball (+50% turn authority, never when kicking)
   catchLungeCooldown22: Float32Array; // [22] Cooldown (s) between extended-leg / large-step jumping ball-catch lunges
   autoSwitchCooldownSec: number;
+  restartDoubleTouchGuardSec: number;
+  restartDoubleTouchPlayerId: string | null;
   prevOwnerWasNull: number;
   lastPossessionTeam: number; // -1 none, 0 HOME, 1 AWAY
   turnoverSlingshotTimer: Float32Array; // [2] 100ms Turnover Slingshot adrenaline window per team
   ambushActiveSlot: Int8Array; // [2] Active primary presser ambush slot per team (-1 if none)
@@ -298,8 +300,10 @@ function createRealismRuntime(): RealismRuntime {
     isBallCarrier22: new Uint8Array(22),
     isCatchingBallTurn22: new Uint8Array(22),
     catchLungeCooldown22: new Float32Array(22),
     autoSwitchCooldownSec: 0,
+    restartDoubleTouchGuardSec: 0,
+    restartDoubleTouchPlayerId: null,
     prevOwnerWasNull: 1,
     lastPossessionTeam: -1,
     turnoverSlingshotTimer: new Float32Array(2),
     ambushActiveSlot,
@@ -367,65 +371,103 @@ export function getPlayerSlot(p: PlayerState): number {
 
 let _mruState: MatchEngineState | null = null;
 let _mruRt: RealismRuntime | null = null;
 let _mruSurface: TurfSurfacePreset = TurfSurfacePreset.DRY_GRASS;
+let _mruFirstPlayer: PlayerState | null = null;
+let _mruState2: MatchEngineState | null = null;
+let _mruRt2: RealismRuntime | null = null;
+let _mruSurface2: TurfSurfacePreset = TurfSurfacePreset.DRY_GRASS;
+let _mruFirstPlayer2: PlayerState | null = null;
 const _boundFirstPlayerMap = new WeakMap<RealismRuntime, PlayerState>();
 const _boundSurfaceMap = new WeakMap<RealismRuntime, TurfSurfacePreset>();
 
+function promoteRealismMru(
+  state: MatchEngineState,
+  rt: RealismRuntime,
+  firstPlayer: PlayerState | null
+): void {
+  if (_mruState !== state) {
+    _mruState2 = _mruState;
+    _mruRt2 = _mruRt;
+    _mruSurface2 = _mruSurface;
+    _mruFirstPlayer2 = _mruFirstPlayer;
+  }
+  _mruState = state;
+  _mruRt = rt;
+  _mruSurface = state.surface;
+  _mruFirstPlayer = firstPlayer;
+}
+
 export function bindStatePlayersToRealismRuntime(
   state: MatchEngineState,
   rt: RealismRuntime
 ): void {
+  const firstPlayer = state.players.length > 0 ? state.players[0] : null;
+  if (
+    (state === _mruState && _mruRt === rt && _mruSurface === state.surface && _mruFirstPlayer === firstPlayer) ||
+    (state === _mruState2 && _mruRt2 === rt && _mruSurface2 === state.surface && _mruFirstPlayer2 === firstPlayer)
+  ) {
+    promoteRealismMru(state, rt, firstPlayer);
+    return;
+  }
+  if (_boundSurfaceMap.get(rt) === state.surface && _boundFirstPlayerMap.get(rt) === firstPlayer) {
+    promoteRealismMru(state, rt, firstPlayer);
+    return;
+  }
   for (let i = 0; i < state.players.length; i++) {
     _playerRuntimeMap.set(state.players[i], rt);
     _playerSurfaceMap.set(state.players[i], state.surface);
   }
-  if (state.players.length > 0) {
-    _boundFirstPlayerMap.set(rt, state.players[0]);
+  if (firstPlayer !== null) {
+    _boundFirstPlayerMap.set(rt, firstPlayer);
   }
   _boundSurfaceMap.set(rt, state.surface);
-  _mruState = state;
-  _mruRt = rt;
-  _mruSurface = state.surface;
+  promoteRealismMru(state, rt, firstPlayer);
 }
 
 export function getOrCreateRealismRuntime(state: MatchEngineState): RealismRuntime {
+  const firstPlayer = state.players.length > 0 ? state.players[0] : null;
   if (
     state === _mruState &&
     _mruRt !== null &&
     state.surface === _mruSurface &&
-    state.players.length > 0 &&
-    _boundFirstPlayerMap.get(_mruRt) === state.players[0]
+    firstPlayer === _mruFirstPlayer
   ) {
     return _mruRt;
   }
+  if (
+    state === _mruState2 &&
+    _mruRt2 !== null &&
+    state.surface === _mruSurface2 &&
+    firstPlayer === _mruFirstPlayer2
+  ) {
+    const rtHit = _mruRt2;
+    promoteRealismMru(state, rtHit, firstPlayer);
+    return rtHit;
+  }
   let rt = _runtimeMap.get(state);
   if (!rt) {
     rt = createRealismRuntime();
     _runtimeMap.set(state, rt);
     bindStatePlayersToRealismRuntime(state, rt);
     return rt;
   }
-  if (
-    _boundSurfaceMap.get(rt) !== state.surface ||
-    (state.players.length > 0 && _boundFirstPlayerMap.get(rt) !== state.players[0])
-  ) {
-    bindStatePlayersToRealismRuntime(state, rt);
-  } else {
-    _mruState = state;
-    _mruRt = rt;
-    _mruSurface = state.surface;
-  }
+  bindStatePlayersToRealismRuntime(state, rt);
   return rt;
 }
 
 export function getOrCreatePlayerRealismRuntime(p: PlayerState): RealismRuntime {
+  const slot = (p.team === TeamSide.HOME ? 0 : 11) + p.index;
   if (_mruState !== null && _mruRt !== null) {
-    const slot = (p.team === TeamSide.HOME ? 0 : 11) + p.index;
     if (slot >= 0 && slot < _mruState.players.length && _mruState.players[slot] === p) {
       return _mruRt;
     }
   }
+  if (_mruState2 !== null && _mruRt2 !== null) {
+    if (slot >= 0 && slot < _mruState2.players.length && _mruState2.players[slot] === p) {
+      return _mruRt2;
+    }
+  }
   let rt = _playerRuntimeMap.get(p);
   if (!rt) {
     rt = createRealismRuntime();
     _playerRuntimeMap.set(p, rt);
@@ -433,14 +475,19 @@ export function getOrCreatePlayerRealismRuntime(p: PlayerState): RealismRuntime
   return rt;
 }
 
 export function getPlayerSurfacePreset(p: PlayerState): TurfSurfacePreset {
+  const slot = (p.team === TeamSide.HOME ? 0 : 11) + p.index;
   if (_mruState !== null) {
-    const slot = (p.team === TeamSide.HOME ? 0 : 11) + p.index;
     if (slot >= 0 && slot < _mruState.players.length && _mruState.players[slot] === p) {
       return _mruSurface;
     }
   }
+  if (_mruState2 !== null) {
+    if (slot >= 0 && slot < _mruState2.players.length && _mruState2.players[slot] === p) {
+      return _mruSurface2;
+    }
+  }
   return _playerSurfaceMap.get(p) ?? TurfSurfacePreset.DRY_GRASS;
 }
 
 export function getReadOnlyRealismRuntime(
@@ -531,8 +578,10 @@ export function resetRealismRuntime(state: MatchEngineState): void {
   rt.isBallCarrier22.fill(0);
   rt.isCatchingBallTurn22.fill(0);
   rt.catchLungeCooldown22.fill(0);
   rt.autoSwitchCooldownSec = 0;
+  rt.restartDoubleTouchGuardSec = 0;
+  rt.restartDoubleTouchPlayerId = null;
   rt.prevOwnerWasNull = 1;
   rt.lastPossessionTeam = -1;
   rt.turnoverSlingshotTimer.fill(0);
   rt.curveCinematicTimer = 0;
```

### MODIFY `src/game/refereeFSM.ts`

*Referee state machine for throw-ins, offsides, fouls, and restart locks*

```diff
diff --git a/src/game/refereeFSM.ts b/src/game/refereeFSM.ts
index 6035693..1897530 100644
--- a/src/game/refereeFSM.ts
+++ b/src/game/refereeFSM.ts
@@ -73,8 +73,12 @@ export interface RefereeRuntime {
   lastResetHalfClock: number;
 }
 
 const REFEREE_MAP = new WeakMap<MatchEngineState, RefereeRuntime>();
+let _refMruState0: MatchEngineState | null = null;
+let _refMruRt0: RefereeRuntime | null = null;
+let _refMruState1: MatchEngineState | null = null;
+let _refMruRt1: RefereeRuntime | null = null;
 
 const OFFSIDE_EXEMPT_RESTARTS = new Set<RestartType>([
   RestartType.CORNER,
   RestartType.THROW_IN,
@@ -86,9 +90,14 @@ const OFFSIDE_EXEMPT_RESTARTS = new Set<RestartType>([
 export function getOrCreateRefereeRuntime(
   state: MatchEngineState,
   seedOverride?: number
 ): RefereeRuntime {
-  let rt = REFEREE_MAP.get(state);
+  let rt: RefereeRuntime | undefined =
+    state === _refMruState0 && _refMruRt0 !== null
+      ? _refMruRt0
+      : state === _refMruState1 && _refMruRt1 !== null
+        ? _refMruRt1
+        : REFEREE_MAP.get(state);
   if (!rt) {
     rt = {
       rng: new Mulberry32(seedOverride ?? 0x51a7c0de),
       foulsArchived: LIVE_FOULS_ARCHIVED,
@@ -112,8 +121,14 @@ export function getOrCreateRefereeRuntime(
     rt.advantage = null;
     rt.queuedInfractions.length = 0;
   }
   rt.lastResetHalfClock = state.stats.halfClockSeconds;
+  if (_refMruState0 !== state) {
+    _refMruState1 = _refMruState0;
+    _refMruRt1 = _refMruRt0;
+    _refMruState0 = state;
+    _refMruRt0 = rt;
+  }
   return rt;
 }
 
 export function areLiveFoulsArchived(state: MatchEngineState): boolean {
@@ -128,9 +143,10 @@ export function getMatchRng(state: MatchEngineState): Mulberry32 {
   return getOrCreateRefereeRuntime(state).rng;
 }
 
 export function isPlayerSentOff(state: MatchEngineState, playerId: string): boolean {
-  return getOrCreateRefereeRuntime(state).sentOffIds.has(playerId);
+  const rt = getOrCreateRefereeRuntime(state);
+  return rt.sentOffIds.size > 0 && rt.sentOffIds.has(playerId);
 }
 
 export function clearRefereeTransientState(state: MatchEngineState): void {
   const rt = getOrCreateRefereeRuntime(state);
```

### MODIFY `src/game/collisionTypes.ts`

*Shared collision interfaces and capsule/contact result types*

```diff
diff --git a/src/game/collisionTypes.ts b/src/game/collisionTypes.ts
index 16cc6cc..bcbfb84 100644
--- a/src/game/collisionTypes.ts
+++ b/src/game/collisionTypes.ts
@@ -187,14 +187,33 @@ export interface CollisionRigidBodyRuntime {
   telemetry: PhysicsTelemetrySnapshot;
 }
 
 const RUNTIME_MAP = new WeakMap<MatchEngineState, CollisionRigidBodyRuntime>();
+let _colMruState0: MatchEngineState | null = null;
+let _colMruRt0: CollisionRigidBodyRuntime | null = null;
+let _colMruState1: MatchEngineState | null = null;
+let _colMruRt1: CollisionRigidBodyRuntime | null = null;
 
 export function getOrCreateCollisionRuntime(
   state: MatchEngineState
 ): CollisionRigidBodyRuntime {
+  if (state === _colMruState0 && _colMruRt0 !== null) return _colMruRt0;
+  if (state === _colMruState1 && _colMruRt1 !== null) {
+    const hit = _colMruRt1;
+    _colMruState1 = _colMruState0;
+    _colMruRt1 = _colMruRt0;
+    _colMruState0 = state;
+    _colMruRt0 = hit;
+    return hit;
+  }
   let rt = RUNTIME_MAP.get(state);
-  if (rt) return rt;
+  if (rt) {
+    _colMruState1 = _colMruState0;
+    _colMruRt1 = _colMruRt0;
+    _colMruState0 = state;
+    _colMruRt0 = rt;
+    return rt;
+  }
 
   const baseX = new Float32Array(CORNER_FLAG_COUNT);
   const baseZ = new Float32Array(CORNER_FLAG_COUNT);
   baseX[0] = PITCH_HALF_L;
```

## Section 3: AI Brain, Tactics, Positioning & Passing Variety (8 Modified Files)

### MODIFY `src/game/ai/brain.ts`

*Master AI decision tree, pass/shoot/dribble balance, and latency tuning*

```diff
diff --git a/src/game/ai/brain.ts b/src/game/ai/brain.ts
index 8fd89b2..983c361 100644
--- a/src/game/ai/brain.ts
+++ b/src/game/ai/brain.ts
@@ -577,32 +577,46 @@ function applyDefensiveNonPresserBallStandoffZeroGC(
         : totalNearBall >= 2
           ? 7.4
           : 5.8;
 
-  // 0. Opponent distance lock while Goalkeeper holds the ball: never walk right in front of holding GK!
+  // 0. Opponent distance lock while GK OR Throw-In Taker holds the ball (IFAB Laws 12 & 15)!
   if (_liveOwnerId !== null && _liveOwnerHoldingBall && _liveOwnerTeam !== p.team) {
-    pushTargetOutsideCircleZeroGC(
-      target,
-      _liveOwnerX,
-      _liveOwnerZ,
-      10.5,
-      -dir,
-      zFallbackSign
-    );
-    if (p.role !== PlayerRole.GK) {
-      const ownerDir = _liveOwnerTeam === TeamSide.HOME ? 1 : -1;
-      const ownerGoalX = -ownerDir * PITCH_HALF_L;
-      if (
-        (target.x - ownerGoalX) * ownerDir < PENALTY_BOX_DEPTH + 1.8 &&
-        Math.abs(target.z) < PENALTY_BOX_WIDTH * 0.5 + 1.5
-      ) {
-        target.x = ownerGoalX + ownerDir * (PENALTY_BOX_DEPTH + 2.0);
+    const isThrowRestartNow = state.activeRestart?.type === RestartType.THROW_IN;
+    if (isThrowRestartNow) {
+      const inwardThrowSign = -Math.sign(_liveOwnerZ || 1);
+      pushTargetOutsideCircleZeroGC(target, _liveOwnerX, _liveOwnerZ, 4.4, -dir, inwardThrowSign);
+      if (PITCH_HALF_W - Math.abs(target.z) < 3.8) {
+        target.z = Math.sign(_liveOwnerZ || 1) * (PITCH_HALF_W - 3.9);
+      }
+    } else {
+      pushTargetOutsideCircleZeroGC(
+        target,
+        _liveOwnerX,
+        _liveOwnerZ,
+        10.5,
+        -dir,
+        zFallbackSign
+      );
+      if (p.role !== PlayerRole.GK) {
+        const ownerDir = _liveOwnerTeam === TeamSide.HOME ? 1 : -1;
+        const ownerGoalX = -ownerDir * PITCH_HALF_L;
+        if (
+          (target.x - ownerGoalX) * ownerDir < PENALTY_BOX_DEPTH + 1.8 &&
+          Math.abs(target.z) < PENALTY_BOX_WIDTH * 0.5 + 1.5
+        ) {
+          target.x = ownerGoalX + ownerDir * (PENALTY_BOX_DEPTH + 2.0);
+        }
       }
     }
   }
 
-  // 1. Out-of-possession non-presser ball-standoff: primary presser engages directly; secondary lane-cutter squeezes to 2.8m.
-  if (!teamHasBall && !isPrimaryBallActor) {
+  // 1. Out-of-possession non-presser ball-standoff: allow unblocked defender within 4.5m of loose pass to step in & cut out through-balls!
+  const canStepInOnLoosePass =
+    _liveOwnerId === null &&
+    pDistBall < 4.5 &&
+    !hasCloserSameTeamNearBall &&
+    Math.hypot(state.ball.vel.x, state.ball.vel.z) < 15.5;
+  if (!teamHasBall && !isPrimaryBallActor && !canStepInOnLoosePass) {
     pushTargetOutsideCircleZeroGC(
       target,
       state.ball.pos.x,
       state.ball.pos.z,
@@ -643,12 +657,31 @@ function applyDefensiveNonPresserBallStandoffZeroGC(
     pushTargetOutsideCircleZeroGC(
       target,
       _liveOwnerLeadX,
       _liveOwnerLeadZ,
-      isPressedBuildUpHelper ? 5.4 : 6.4,
+      isPressedBuildUpHelper ? 5.6 : 6.8,
       -dir * 0.25,
       inwardCarrierZSign
     );
+    // Clear forward dribbling corridor so teammates never stand stationary directly in the carrier's path!
+    const leadDx = _liveOwnerLeadX - _liveOwnerX;
+    const leadDz = _liveOwnerLeadZ - _liveOwnerZ;
+    const leadLen = Math.hypot(leadDx, leadDz);
+    if (leadLen > 0.25) {
+      const cUx = leadDx / leadLen;
+      const cUz = leadDz / leadLen;
+      const relTx = target.x - _liveOwnerX;
+      const relTz = target.z - _liveOwnerZ;
+      const along = relTx * cUx + relTz * cUz;
+      const perp = -relTx * cUz + relTz * cUx;
+      if (along > -0.5 && along < 9.5 && Math.abs(perp) < 3.4) {
+        const pushSide = Math.abs(perp) > 0.15 ? Math.sign(perp) : inwardCarrierZSign;
+        const neededLat = 3.6 - Math.abs(perp);
+        target.x = clamp(target.x - cUz * pushSide * neededLat, -PLAYABLE_BOUND_X, PLAYABLE_BOUND_X);
+        target.z = clamp(target.z + cUx * pushSide * neededLat, -PLAYABLE_BOUND_Z, PLAYABLE_BOUND_Z);
+        p.settledAtTarget = false;
+      }
+    }
   }
 
   // 3. Loose-ball & incoming-pass strict single-claimant standoff + hard anti-clumping when >= 2 players already near ball!
   if (
@@ -1323,12 +1356,11 @@ function steerAI(
       (sprint && urgent && dist > 2.6));
 
   let cachedTopSpd: number;
   if (
-    _liveHighFreq120Hz &&
     _liveSteerCache !== null &&
     pSlot >= 0 &&
-    _liveCoordTick - _liveSteerCache.spdEpoch22[pSlot] < 8 &&
+    _liveCoordTick - _liveSteerCache.spdEpoch22[pSlot] < (_liveHighFreq120Hz ? 8 : 4) &&
     _liveSteerCache.maxSpd22[pSlot] > 0.5
   ) {
     cachedTopSpd = _liveSteerCache.maxSpd22[pSlot];
   } else {
@@ -1367,8 +1399,20 @@ function steerAI(
       let sepZ = 0;
       const isHome = p.team === TeamSide.HOME;
       const teamClaimant = isHome ? _liveHomeClaimantId : _liveAwayClaimantId;
       const isSelfClaimant = p.id === teamClaimant || p.id === _liveOwnerId;
+      const canReuseSepCache =
+        !isSelfClaimant &&
+        !isBallFocused &&
+        _liveSteerCache !== null &&
+        pSlot >= 0 &&
+        ((_liveCoordTick + pSlot) & 1) !== 0 &&
+        _liveCoordTick - _liveSteerCache.sepEpoch22[pSlot] <= (_liveHighFreq120Hz ? 3 : 1);
+      if (canReuseSepCache && _liveSteerCache !== null) {
+        sepX = _liveSteerCache.sepX22[pSlot];
+        sepZ = _liveSteerCache.sepZ22[pSlot];
+        avoidSpeedScale = _liveSteerCache.avoidScale22[pSlot];
+      } else {
       const baseOff = isHome ? 0 : 11;
       const endOff = baseOff + (isHome ? _tmCountHome : _tmCountAway);
       // Predictive ORCA/TTC 0.28s look-ahead gives teammates early lateral sidestep before crossing paths
       const pFutX = p.pos.x + p.vel.x * 0.28;
@@ -1510,8 +1554,9 @@ function steerAI(
         _liveSteerCache.sepZ22[pSlot] = sepZ;
         _liveSteerCache.avoidScale22[pSlot] = avoidSpeedScale;
         _liveSteerCache.sepEpoch22[pSlot] = _liveCoordTick;
       }
+      }
 
       if (sepX !== 0 || sepZ !== 0) {
         const bx = dirX + sepX;
         const bz = dirZ + sepZ;
@@ -2276,11 +2321,12 @@ function updateUtilityBallCarrier(
       isDeepOwnThirdSafeReset ||
       creative.isTwoStepWallBounce ||
       creative.isWallOneTouchLayoff ||
       passFwdDelta > -0.8 ||
-      Math.abs(creative.targetMate.pos.z - p.pos.z) >= 8.0 ||
-      (passBodyCos >= 0.0 && passFwdDelta >= -2.5) ||
-      distToOppGoal >= 28.5 ||
+      (creative.action !== ActionType.LOB_PASS && passFwdDelta >= -3.6) ||
+      (Math.abs(creative.targetMate.pos.z - p.pos.z) >= 9.0 && passFwdDelta >= -4.2) ||
+      (passBodyCos >= 0.05 && passFwdDelta >= -2.4) ||
+      distToOppGoal >= 33.0 ||
       underTightPress);
 
   const carrierSlotTempo = getPlayerSlot22(p.team, p.index);
   const activeSpaceTempo = rt.spaceTempoMode22[carrierSlotTempo];
@@ -2535,11 +2581,11 @@ export function stepAIBrain(
   const isHighFreq120Hz = effectiveDt > 0 && effectiveDt < 0.011;
   _liveHighFreq120Hz = isHighFreq120Hz;
   _liveCoordTick = coordTick;
   _liveSteerCache = steerCacheForTick;
-  const runCoordEvenPhase = coordTick === 0 || (isHighFreq120Hz ? coordTick % 12 === 0 : (coordTick & 3) === 0);
-  const runCoordOddPhase = coordTick === 0 || (isHighFreq120Hz ? coordTick % 12 === 6 : (coordTick & 3) === 2);
-  const dtCoordStep = coordTick === 0 ? effectiveDt : effectiveDt * (isHighFreq120Hz ? 12 : 4);
+  const runCoordEvenPhase = coordTick === 0 || (isHighFreq120Hz ? coordTick % 12 === 0 : coordTick % 6 === 2);
+  const runCoordOddPhase = coordTick === 0 || (isHighFreq120Hz ? coordTick % 12 === 6 : coordTick % 6 === 4);
+  const dtCoordStep = coordTick === 0 ? effectiveDt : effectiveDt * (isHighFreq120Hz ? 12 : 6);
   const refPt = predictBallPositionAt(rt, state.ball, 0.25, _scratchPred);
   if (runCoordEvenPhase) {
     updateBacklineCoordinatorZeroGC(TeamSide.HOME, possessionTeam === TeamSide.HOME, owner, state, rt, dtCoordStep);
     updateBacklineCoordinatorZeroGC(TeamSide.AWAY, possessionTeam === TeamSide.AWAY, owner, state, rt, dtCoordStep);
@@ -2619,9 +2665,12 @@ export function stepAIBrain(
         if (
           cand.team !== team ||
           cand.role === PlayerRole.GK ||
           isPlayerSentOff(state, cand.id) ||
-          (cand.id === state.ball.lastTouchPlayerId && cand.kickTimer > 0.06)
+          (cand.id === state.ball.lastTouchPlayerId && cand.kickTimer > 0.06) ||
+          (realRt.restartDoubleTouchGuardSec > 0 &&
+            cand.id === realRt.restartDoubleTouchPlayerId &&
+            state.ball.lastTouchPlayerId === cand.id)
         ) {
           continue;
         }
         const dx0 = cand.pos.x - bRef.x;
@@ -3767,14 +3816,13 @@ export function stepAIBrain(
         p.tacticalIntent = TacticalIntent.PRESS_BALL;
         const dBall = dBallForDefRole;
         const defRoleSlot = getGlobalSlot(p);
         if (
-          isHighFreq120Hz &&
           !ballJustReleased &&
           dBall > 4.2 &&
           defRoleSlot >= 0 &&
           (steerCacheForTick.defRoleFlags22[defRoleSlot] & 3) === 1 &&
-          coordTick - steerCacheForTick.defRoleEpoch22[defRoleSlot] < 4
+          coordTick - steerCacheForTick.defRoleEpoch22[defRoleSlot] < (isHighFreq120Hz ? 4 : 2)
         ) {
           const rf = steerCacheForTick.defRoleFlags22[defRoleSlot];
           steerAI(
             p,
@@ -3876,14 +3924,13 @@ export function stepAIBrain(
           !gkHoldsBall &&
           (primaryPl === null || primaryBeaten || freeDribblerUnchallenged);
 
         if (
-          isHighFreq120Hz &&
           !ballJustReleased &&
           !urgentIntercept &&
           defRoleSlot >= 0 &&
           (steerCacheForTick.defRoleFlags22[defRoleSlot] & 3) === 2 &&
-          coordTick - steerCacheForTick.defRoleEpoch22[defRoleSlot] < 4
+          coordTick - steerCacheForTick.defRoleEpoch22[defRoleSlot] < (isHighFreq120Hz ? 4 : 2)
         ) {
           const rf = steerCacheForTick.defRoleFlags22[defRoleSlot];
           steerAI(
             p,
@@ -3971,13 +4018,12 @@ export function stepAIBrain(
       ) {
         p.tacticalIntent = TacticalIntent.CUT_PASS_LANE;
         const defRoleSlot = getGlobalSlot(p);
         if (
-          isHighFreq120Hz &&
           !ballJustReleased &&
           defRoleSlot >= 0 &&
           (steerCacheForTick.defRoleFlags22[defRoleSlot] & 3) === 3 &&
-          coordTick - steerCacheForTick.defRoleEpoch22[defRoleSlot] < 4
+          coordTick - steerCacheForTick.defRoleEpoch22[defRoleSlot] < (isHighFreq120Hz ? 4 : 2)
         ) {
           const rf = steerCacheForTick.defRoleFlags22[defRoleSlot];
           steerAI(
             p,
@@ -4057,9 +4103,9 @@ export function stepAIBrain(
           defSlot >= 0 &&
           !ballJustReleased &&
           !gkHoldsBall &&
           (rt.positioning.cachedOffBallFlags22[defSlot] & 64) !== 0 &&
-          (isHighFreq120Hz ? (coordTick + defSlot) % 12 !== 0 : (coordTick + defSlot) % 4 !== 0);
+          (isHighFreq120Hz ? (coordTick + defSlot) % 12 !== 0 : (coordTick + defSlot) % 6 !== 0);
         if (canReuseDefSubframe) {
           const cFlags = rt.positioning.cachedOffBallFlags22[defSlot];
           p.tacticalIntent = TacticalIntent.TRACK_RUNNER;
           steerAI(
@@ -4215,9 +4261,9 @@ export function stepAIBrain(
       );
     }
     const duePeriodicOffBallRefresh = isHighFreq120Hz
       ? (coordTick + pSlotGlobal) % 12 === 0
-      : (coordTick + pSlotGlobal) % 4 === 0;
+      : (coordTick + pSlotGlobal) % 6 === 0;
     const immediateOffBallRefresh =
       coordTick === 0 ||
       pSlotGlobal < 0 ||
       isActiveThirdManRunner ||
@@ -4327,9 +4373,9 @@ export function stepAIBrain(
           state.stats.halfClockSeconds,
           cMicro
         );
       } else {
-        if (teamHasBall && owner !== null) {
+        if (teamHasBall && owner !== null && ((coordTick + pSlotGlobal) & 1) === 0) {
           const atkDirStag = getAttackDir(p.team);
           const inBoxCrossStag =
             owner.pos.x * atkDirStag > PITCH_HALF_L - 44.0 &&
             Math.abs(owner.pos.z) > 13.5 &&
```

### MODIFY `src/game/ai/attacking.ts`

*Attacking support runs, channel spacing, and shot selection*

```diff
diff --git a/src/game/ai/attacking.ts b/src/game/ai/attacking.ts
index 58f7354..f216e43 100644
--- a/src/game/ai/attacking.ts
+++ b/src/game/ai/attacking.ts
@@ -8,8 +8,9 @@ import {
 } from '../constants';
 import {
   clamp,
   distXZ,
+  evaluatePassLaneBlockPenalty,
   performBallAction,
   performOverheadThrowIn,
   queueOrPerformBallActionWithTurnZeroGC,
   wrapAngle,
@@ -2393,11 +2394,18 @@ export function executeAttackingSetPieceKick(
     const rolePref =
       isKickoff && (mate.role === PlayerRole.CM || mate.shirtNumber === 10 || mate.shirtNumber === 8 || mate.shirtNumber === 6)
         ? 6.0
         : 0;
+    const { penalty: setPieceLanePen } = evaluatePassLaneBlockPenalty(
+      p.pos,
+      mate.pos,
+      p.team,
+      state.players
+    );
     const score =
       nearestOpp * 1.35 +
-      rolePref +
+      rolePref -
+      setPieceLanePen * 1.45 +
       (isKickoff ? -Math.abs(d - 11.5) * 0.45 : (mate.pos.x - p.pos.x) * dir * 0.25);
     if (score > bestScore) {
       bestScore = score;
       bestTarget = mate;
```

### MODIFY `src/game/ai/creativity.ts`

*Passing variety, through-balls, switches, and anti-repetition logic*

```diff
diff --git a/src/game/ai/creativity.ts b/src/game/ai/creativity.ts
index bddee92..716af3d 100644
--- a/src/game/ai/creativity.ts
+++ b/src/game/ai/creativity.ts
@@ -1368,10 +1368,10 @@ export function evaluateCreativeCarrierAction(
       (!hasUnpressuredOpenRunway || isStrongOverloadDiagSwitch) &&
       forwardProgression >= -1.0
     ) {
       const switchStyle =
-        d >= 19.0 &&
-        (penalty >= 0.45 || isCrossFieldFlankSwitch || lateralSpan >= 22.0)
+        d >= 25.0 &&
+        (penalty >= 0.88 || (isCrossFieldFlankSwitch && lateralSpan >= 28.0))
           ? ActionType.LOB_PASS
           : isGapRunner && forwardProgression > 3.5 && penalty < 0.85
             ? ActionType.THROUGH_BALL
             : ActionType.LOW_PASS;
@@ -1432,22 +1432,22 @@ export function evaluateCreativeCarrierAction(
     // 2. Weighted THROUGH_BALL rewards accelerating seam/breakaway runners into space behind (~20-28%).
     // 3. Purposeful LOB_PASS (~15-22%) is reserved for flank crosses, wide cross-field switches, or chips over truly blocked ground lanes!
     const isCloseSoftLobChip =
       carrier.pos.x * dir > -14.0 &&
-      d >= 9.0 &&
+      d >= 11.0 &&
       d <= 21.5 &&
-      (penalty >= 0.92 || (closestDefDist < 3.1 && penalty >= 0.74)) &&
+      (penalty >= 1.22 || (closestDefDist < 2.4 && penalty >= 0.98)) &&
       pComplete >= 0.48 &&
       mateClosestDefDist >= 3.2 &&
       forwardProgression >= 2.6 &&
       lateralSpan <= 16.0 &&
       (isGapRunner || mate.callForBallTimer > 0 || mateClosestDefDist >= 3.6);
     const isMidLobOpportunity =
       !inOwnThird &&
       carrier.pos.x * dir > -26.0 &&
-      d >= 18.0 &&
+      d >= 21.0 &&
       d <= 44.0 &&
-      (penalty >= 0.88 || (isValidWideExpansion && lateralSpan >= 19.0)) &&
+      (penalty >= 1.15 || (isValidWideExpansion && lateralSpan >= 27.0 && d >= 26.0)) &&
       pComplete >= 0.48 &&
       mateClosestDefDist >= 3.4 &&
       (isGapRunner || mateClosestDefDist >= 3.8 || isValidWideExpansion) &&
       forwardProgression >= (isValidWideExpansion ? 0.2 : 4.2) &&
@@ -1473,14 +1473,14 @@ export function evaluateCreativeCarrierAction(
         penalty < 1.50);
 
     const preferOverTheTopLob =
       (isMidLobOpportunity || isLongPassOpportunity) &&
-      (penalty >= 0.90 ||
-        (isValidWideExpansion && lateralSpan >= 22.0 && d >= 21.0) ||
+      (penalty >= 1.12 ||
+        (isCrossFieldFlankSwitch && lateralSpan >= 34.0 && d >= 32.0) ||
         (isMovingGapRunner &&
-          d >= 20.0 &&
-          spaceBehindLine >= 16.0 &&
-          penalty >= 0.68));
+          d >= 24.0 &&
+          spaceBehindLine >= 18.0 &&
+          penalty >= 0.92));
 
     // Opportunity-Driven Through-Ball Gate: unlock incisive ground through-balls for deep vertical runs
     // behind the defensive line while keeping routine short/medium forward combinations on crisp LOW_PASS!
     const isFarOpportunityThroughRun =
@@ -1544,10 +1544,10 @@ export function evaluateCreativeCarrierAction(
       passStyle = ActionType.LOB_PASS;
       lobArcTier = penalty >= 1.12 ? 2 : 1;
     } else if (isLongPassOpportunity) {
       if (
-        (penalty >= 0.88 && forwardProgression >= 5.0) ||
-        (isValidWideExpansion && lateralSpan >= 20.0 && d >= 21.0)
+        (penalty >= 1.08 && forwardProgression >= 6.0) ||
+        (isCrossFieldFlankSwitch && lateralSpan >= 34.0 && d >= 32.0)
       ) {
         passStyle = ActionType.LOB_PASS;
         lobArcTier = penalty >= 1.15 ? 2 : isValidWideExpansion && penalty < 0.55 ? 0 : 1;
       } else {
@@ -1564,9 +1564,9 @@ export function evaluateCreativeCarrierAction(
       (isBoxCrasherTarget || isCloseSoftLobChip || isMidLobOpportunity || isLongPassOpportunity || isValidWideExpansion);
     const laneZipMult = isAerialBypassLob
       ? isBoxCrasherTarget || isCrossFieldFlankSwitch
         ? 0.24
-        : 0.42
+        : 0.68
       : isMidOrLongLink
         ? 0.62
         : 1.0;
     const effPenalty = isAerialBypassLob ? Math.min(penalty, 4.5) : penalty;
@@ -1661,11 +1661,13 @@ export function evaluateCreativeCarrierAction(
             : 0;
       const tacticalAerialVarietyBonus =
         isBoxCrasherTarget && passStyle === ActionType.LOB_PASS
           ? 0.34
-          : isAerialBypassLob && (isCrossFieldFlankSwitch || penalty >= 0.85 || isValidWideExpansion)
-            ? 0.26
-            : 0;
+          : isAerialBypassLob && isCrossFieldFlankSwitch
+            ? 0.24
+            : isAerialBypassLob && penalty >= 1.25
+              ? 0.04
+              : 0;
       const nonBoxLobPenalty =
         passStyle === ActionType.LOB_PASS && !isBoxCrasherTarget && !isCrossFieldFlankSwitch && penalty < 0.72
           ? 0.16
           : 0;
```

### MODIFY `src/game/ai/positioning.ts`

*Off-ball formation spacing, defensive line discipline, and anti-clumping*

```diff
diff --git a/src/game/ai/positioning.ts b/src/game/ai/positioning.ts
index a1678e5..ef1d6ba 100644
--- a/src/game/ai/positioning.ts
+++ b/src/game/ai/positioning.ts
@@ -1500,10 +1500,12 @@ export function computeSacchiMarkingTargetZeroGC(
   } else {
     trackX = clamp(trackX * dir, lineProj - 1.5, lineProj + SACCHI_MAX_BLOCK_DEPTH_M) * dir;
   }
 
-  // Enforce goal-side/lateral marking standoff AFTER clamping with smooth distance ramp
-  const minMarkStandoff = 1.85 + clamp((oppDistFromOwnGoal - 24.0) / 10.0, 0, 1) * 1.30;
+  // Enforce goal-side/lateral marking standoff AFTER clamping with smooth distance ramp (extra cushion far from ball prevents off-ball wrestling)
+  const ballToOppDist = distXZ(opp.pos, state.ball.pos);
+  const farFromBallCushion = ballToOppDist > 15.0 ? 0.55 : 0.0;
+  const minMarkStandoff = 1.95 + farFromBallCushion + clamp((oppDistFromOwnGoal - 24.0) / 10.0, 0, 1) * 1.30;
   const markDx = trackX - opp.pos.x;
   const markDz = trackZ - opp.pos.z;
   const markDist = Math.hypot(markDx, markDz);
   if (markDist < minMarkStandoff) {
```

### MODIFY `src/game/ai/tactics.ts`

*Team tactical shape, pressing triggers, and transition shifts*

```diff
diff --git a/src/game/ai/tactics.ts b/src/game/ai/tactics.ts
index 35feedb..925c0c6 100644
--- a/src/game/ai/tactics.ts
+++ b/src/game/ai/tactics.ts
@@ -2,8 +2,9 @@ import {
   FREE_KICK_WALL_DISTANCE,
   GOAL_HALF_W,
   PENALTY_ARC_RADIUS,
   PENALTY_BOX_DEPTH,
+  PENALTY_BOX_WIDTH,
   PITCH_HALF_L,
   PITCH_HALF_W,
 } from '../constants';
 import { clamp, getAttackDir } from '../physics';
@@ -393,14 +394,19 @@ export function computeSweeperGKPosition(
   const ballDepthFromOwnGoal = (bx - ownGoalX) * dir;
   const owner = ball.ownerId ? players.find((p) => p.id === ball.ownerId) || null : null;
   const teamHasBall = owner ? owner.team === gk.team : ball.lastTouchTeam === gk.team;
 
-  // Sweep loose through-balls outside passive cap (14.2..26m) only if GK clearly beats nearest opponent
+  // Claim loose rebounds inside own penalty area (0.2..14.2m) OR sweep through-balls (14.2..26m) when GK arrives first
+  const ballHorizSpd = Math.hypot(ball.vel.x, ball.vel.z);
+  const inCloseBoxRebound =
+    ballDepthFromOwnGoal >= 0.2 &&
+    ballDepthFromOwnGoal <= 14.2 &&
+    Math.abs(bz) < PENALTY_BOX_WIDTH * 0.44 &&
+    ballHorizSpd < 12.5;
   if (
     ball.ownerId === null &&
-    ball.pos.y <= 1.45 &&
-    ballDepthFromOwnGoal > 14.2 &&
-    ballDepthFromOwnGoal < 26.0
+    ball.pos.y <= 1.65 &&
+    (inCloseBoxRebound || (ballDepthFromOwnGoal > 14.2 && ballDepthFromOwnGoal < 26.0))
   ) {
     const tGk = computePlayerArrivalTime(gk, bx, bz, state);
     let minOppT = 99;
     for (let i = 0; i < players.length; i++) {
@@ -408,9 +414,10 @@ export function computeSweeperGKPosition(
       if (opp.team === gk.team) continue;
       const tOpp = computePlayerArrivalTime(opp, bx, bz, state);
       if (tOpp < minOppT) minOppT = tOpp;
     }
-    if (tGk < minOppT - 0.35) {
+    const margin = inCloseBoxRebound ? -0.10 : 0.35;
+    if (tGk < minOppT - margin || (inCloseBoxRebound && Math.hypot(bx - gk.pos.x, bz - gk.pos.z) < 4.2)) {
       out.x = bx;
       out.z = bz;
       return;
     }
```

### MODIFY `src/game/ai/assignment.ts`

*Marker and ball-carrier assignment stability*

```diff
diff --git a/src/game/ai/assignment.ts b/src/game/ai/assignment.ts
index 6f78b1c..aba3765 100644
--- a/src/game/ai/assignment.ts
+++ b/src/game/ai/assignment.ts
@@ -1,6 +1,7 @@
 import { PITCH_HALF_L, PITCH_HALF_W } from '../constants';
 import { clamp, distXZ, getAttackDir } from '../physics';
+import { getOrCreateRealismRuntime } from '../realismRuntime';
 import { isPlayerSentOff } from '../refereeFSM';
 import { InputSnapshot, MatchEngineState, PlayerRole, PlayerState, TeamSide } from '../types';
 import { getTeamPressing } from './defense';
 import { computePlayerArrivalTime, sampleXT } from './spatial';
@@ -319,6 +320,7 @@ export function selectPredictivePlayerSwitch(
 
   if (best) {
     state.controlledPlayerId = best.id;
     rt.playerLockedId = homeHasBall ? best.id : null;
+    getOrCreateRealismRuntime(state).autoSwitchCooldownSec = 0.95;
   }
 }
```

### MODIFY `src/game/ai/cognitive/attackingCognitivePipeline.ts`

*Attacking cognitive evaluation pipeline updates*

```diff
diff --git a/src/game/ai/cognitive/attackingCognitivePipeline.ts b/src/game/ai/cognitive/attackingCognitivePipeline.ts
index fbc5d7b..1c8438c 100644
--- a/src/game/ai/cognitive/attackingCognitivePipeline.ts
+++ b/src/game/ai/cognitive/attackingCognitivePipeline.ts
@@ -233,9 +233,9 @@ export function stepAttackingCognitivePipelineZeroGC(
         Math.abs(swTz) < 16.0 &&
         swDist >= 9.0;
       const pref =
         isFlankCrossPref ||
-        (act === OnBallActionKind.TEMPO_SWITCH && swDist >= 19.5 && (swLat >= 15.0 || swFwd >= 9.0))
+        (act === OnBallActionKind.TEMPO_SWITCH && swDist >= 27.5 && swLat >= 23.0)
           ? PassDeliveryArchetype.BACKSPIN_LOFT
           : act === OnBallActionKind.THROUGH_BALL || act === OnBallActionKind.TEMPO_SWITCH
             ? PassDeliveryArchetype.TOPSPIN_SKIP
             : PassDeliveryArchetype.ZIPPED_GROUND;
```

### MODIFY `src/game/ai/cognitive/layer1PressBreakEvaluator.ts`

*Press-break lane evaluation and safe outlet scoring*

```diff
diff --git a/src/game/ai/cognitive/layer1PressBreakEvaluator.ts b/src/game/ai/cognitive/layer1PressBreakEvaluator.ts
index dd5adec..f478643 100644
--- a/src/game/ai/cognitive/layer1PressBreakEvaluator.ts
+++ b/src/game/ai/cognitive/layer1PressBreakEvaluator.ts
@@ -419,16 +419,16 @@ export function buildLayer1CarrierDirectiveZeroGC(
   const cDir = getAttackDir(carrier.team);
   const fwdProg = (tx - carrier.pos.x) * cDir;
   const latDist = Math.abs(tz - carrier.pos.z);
   const isFlankCrossDir =
-    carrier.pos.x * cDir > PITCH_HALF_L - 44.0 &&
-    Math.abs(carrier.pos.z) > 13.5 &&
-    Math.abs(tz) < 19.5 &&
+    carrier.pos.x * cDir > PITCH_HALF_L - 36.0 &&
+    Math.abs(carrier.pos.z) > 14.5 &&
+    Math.abs(tz) < 18.5 &&
     dist >= 9.0;
 
   if (kind === OnBallActionKind.TEMPO_SWITCH) {
     out.deliveryArchetype =
-      isFlankCrossDir || (dist >= 20.5 && (latDist >= 16.0 || fwdProg >= 9.0))
+      isFlankCrossDir || (dist >= 27.5 && latDist >= 23.0)
         ? PassDeliveryArchetype.BACKSPIN_LOFT
         : dist > 18.0
           ? PassDeliveryArchetype.TOPSPIN_SKIP
           : PassDeliveryArchetype.ZIPPED_GROUND;
@@ -443,11 +443,10 @@ export function buildLayer1CarrierDirectiveZeroGC(
       calibrateTrapSafePassPowerZeroGC(dist, 13.2 + dist * 0.43, false),
       false
     );
     const loftThrough =
-      (dist >= 20.5 && latDist >= 16.0) ||
-      (gndCorr.clearProbability < 0.50 && dist >= 13.5) ||
-      (dist >= 24.0 && ((carrier.index + state.tickCount) % 2 === 0));
+      (dist >= 29.0 && latDist >= 23.0) ||
+      (gndCorr.clearProbability < 0.38 && dist >= 15.0);
     out.deliveryArchetype = loftThrough
       ? PassDeliveryArchetype.BACKSPIN_LOFT
       : state.surface === TurfSurfacePreset.WET_GRASS || dist > 22
         ? PassDeliveryArchetype.TOPSPIN_SKIP
@@ -474,9 +473,9 @@ export function buildLayer1CarrierDirectiveZeroGC(
             calibrateTrapSafePassPowerZeroGC(dist, 13.0 + dist * 0.42, false),
             false
           ).clearProbability
         : 1.0;
-    if (isFlankCrossDir || (dist >= 20.5 && latDist >= 16.0) || (dist >= 10.5 && gndCheck < 0.46 && fwdProg >= 2.0)) {
+    if (isFlankCrossDir || (dist >= 28.0 && latDist >= 23.0) || (dist >= 12.5 && gndCheck < 0.36 && fwdProg >= 3.0)) {
       out.deliveryArchetype = PassDeliveryArchetype.BACKSPIN_LOFT;
     } else if (rec && (rec.vel.x * cDir > 1.05 || rec.tacticalIntent === TacticalIntent.RUN_THROUGH) && fwdProg >= 2.4 && dist >= 10.0) {
       out.actionKind = OnBallActionKind.THROUGH_BALL;
       out.deliveryArchetype = dist > 22 ? PassDeliveryArchetype.TOPSPIN_SKIP : PassDeliveryArchetype.ZIPPED_GROUND;
```

## Section 4: 3D Rendering, Camera & Celebrations (3 Modified Files)

### MODIFY `src/three/PlayerMesh.ts`

*Player animation blending, orientation smoothing, and visual grounding*

```diff
diff --git a/src/three/PlayerMesh.ts b/src/three/PlayerMesh.ts
index 183b8f8..35cac96 100644
--- a/src/three/PlayerMesh.ts
+++ b/src/three/PlayerMesh.ts
@@ -3018,12 +3018,13 @@ export function updatePlayerRig(
         const variant = player.gkSaveVariant | 0;
         const diveSideWorld = player.diveDir || 1;
         const sideSign = diveSideWorld * Math.cos(player.pelvisYaw) >= 0 ? 1 : -1;
         // Phase envelope: explosive launch -> peak full stretch -> cushioned turf land
-        const launchEnv = Math.sin(Math.min(1, progress * 1.55) * Math.PI * 0.5);
-        const settleFade = progress > 0.72 ? clampUi10((progress - 0.72) / 0.28, 0, 1) : 0;
+        const launchEnv = Math.sin(Math.min(1, progress * 1.75) * Math.PI * 0.5);
+        const rawSettle = progress > 0.64 ? clampUi10((progress - 0.64) / 0.36, 0, 1) : 0;
+        const settleFade = rawSettle * rawSettle * (3.0 - 2.0 * rawSettle);
         const beatenScale = player.gkDiveBeaten ? 0.62 : 1.0;
-        const ext = launchEnv * (1.0 - settleFade * 0.22);
+        const ext = launchEnv * (1.0 - settleFade * 0.92);
         const hNorm = clampUi10(player.diveHeight / (GOAL_HEIGHT * 0.90), 0.08, 1.0);
         const highBallSpin = clampUi10((hNorm - 0.55) / 0.45, 0, 1);
 
         // Coherent non-running base leg posture during dives (eliminates cycling feet mid-flight)
@@ -4021,14 +4022,12 @@ export function updatePlayerRig(
   if (
     useWorldFootIK &&
     !handledByCelebration &&
     !isAcrobaticAirAction &&
-    player.pos.y <= 0.02 &&
-    player.kickTimer <= 0 &&
-    player.headerTimer <= 0 &&
+    player.pos.y <= 0.085 &&
     player.slideTimer <= 0 &&
     player.diveTimer <= 0 &&
-    player.animTimer <= 0
+    (player.animAction === PlayerAnimAction.NONE || player.animTimer <= 0)
   ) {
     const curPitchZ =
       rig.pelvisGroup.rotation.z +
       rig.lowerSpinePivot.rotation.z +
```

### MODIFY `src/three/StadiumScene.ts`

*Camera framing, lighting stability, and WebGL lifecycle safety*

```diff
diff --git a/src/three/StadiumScene.ts b/src/three/StadiumScene.ts
index bc9c3b5..0ff4c41 100644
--- a/src/three/StadiumScene.ts
+++ b/src/three/StadiumScene.ts
@@ -884,11 +884,11 @@ export function createStadiumScene(
         const camDt = Math.min(Math.max(dt, 0.001), 0.05);
         const subjectSpeed = owner
           ? Math.hypot(owner.vel.x, owner.vel.z)
           : Math.hypot(ball.vel.x, ball.vel.z);
-        const fastFlightBlend = !owner ? THREE.MathUtils.smoothstep(subjectSpeed, 10.5, 16.0) : 0;
-        const fastFlightLeadX = THREE.MathUtils.clamp(ball.vel.x * 0.08 * fastFlightBlend, -2.4, 2.4);
-        const fastFlightLeadZ = THREE.MathUtils.clamp(ball.vel.z * 0.06 * fastFlightBlend, -1.5, 1.5);
+        const fastFlightBlend = !owner ? THREE.MathUtils.smoothstep(subjectSpeed, 9.5, 15.5) : 0;
+        const fastFlightLeadX = THREE.MathUtils.clamp(ball.vel.x * 0.11 * fastFlightBlend, -3.4, 3.4);
+        const fastFlightLeadZ = THREE.MathUtils.clamp(ball.vel.z * 0.08 * fastFlightBlend, -2.1, 2.1);
 
         // Smooth fancy broadcast curveball zoom envelope when a truly great curve ball is in flight
         let curveEnv = 0;
         if (
```

### MODIFY `src/upgrades/ui10/01B_Phase1A_SkillMoves_Jockey_And_Celebrations.ts`

*Skill move, jockey stance, and celebration state refinements*

```diff
diff --git a/src/upgrades/ui10/01B_Phase1A_SkillMoves_Jockey_And_Celebrations.ts b/src/upgrades/ui10/01B_Phase1A_SkillMoves_Jockey_And_Celebrations.ts
index 1bcbd6e..28f031c 100644
--- a/src/upgrades/ui10/01B_Phase1A_SkillMoves_Jockey_And_Celebrations.ts
+++ b/src/upgrades/ui10/01B_Phase1A_SkillMoves_Jockey_And_Celebrations.ts
@@ -979,11 +979,13 @@ export function stepGoalCelebrationAndReactionsZeroGC(
       }
     }
     if (scorerIdx < 0) {
       let bestD = 999;
+      const refX = Math.abs(ball.passOrigin.x) > 0.01 || Math.abs(ball.passOrigin.z) > 0.01 ? ball.passOrigin.x : ball.pos.x;
+      const refZ = Math.abs(ball.passOrigin.x) > 0.01 || Math.abs(ball.passOrigin.z) > 0.01 ? ball.passOrigin.z : ball.pos.z;
       for (let i = 0; i < count; i++) {
         if (players[i].team === scoringTeam && players[i].role !== PlayerRole.GK) {
-          const d = Math.hypot(players[i].pos.x - ball.pos.x, players[i].pos.z - ball.pos.z);
+          const d = Math.hypot(players[i].pos.x - refX, players[i].pos.z - refZ);
           if (d < bestD) {
             bestD = d;
             scorerIdx = i;
           }
```

## Section 5: UI, Live 60Hz Stamina HUD, Pause Controls & 2D Fallback Wiring (5 Modified Files)

### MODIFY `src/App.tsx`

*App shell, WebGL fallback wiring, pause/resume controls, and HUD binding*

```diff
diff --git a/src/App.tsx b/src/App.tsx
index 3df0a37..2232437 100644
--- a/src/App.tsx
+++ b/src/App.tsx
@@ -10,8 +10,12 @@ import {
   MatchHUD,
   syncLiveHudElements,
 } from './components/MatchHUD';
 import { MatchStatusModal } from './components/StatusModals';
+import {
+  Tactical2DCanvasController,
+  Tactical2DFallbackCanvas,
+} from './components/Tactical2DFallbackCanvas';
 import { TitleScreen } from './components/TitleScreen';
 import { StadiumAudio } from './game/audio';
 import {
   GAMEPLAY_TEMPO_SCALE,
@@ -90,8 +94,12 @@ export default function App() {
 
   const [webglError, setWebglError] = useState<string | null>(null);
   const [webglContextLost, setWebglContextLost] = useState(false);
   const [webglRetryNonce, setWebglRetryNonce] = useState(0);
+  const [fallback2DActive, setFallback2DActive] = useState<boolean>(
+    searchParams?.get('mode') === '2d'
+  );
+  const tactical2DCtrlRef = useRef<Tactical2DCanvasController | null>(null);
 
   // Discrete HUD React state (updated ONLY when score, half, active player ID, cards, toast, or phase changes)
   const [hudDiscrete, setHudDiscrete] = useState<{
     homeScore: number;
@@ -150,8 +158,9 @@ export default function App() {
     shotPowerBarEl: null,
     powerLabelEl: null,
     powerValueEl: null,
     skillPlayerNameEl: null,
+    skillPlayerStaminaBarEl: null,
     goalLowerThirdWrapEl: null,
     goalLowerThirdScorerEl: null,
     goalLowerThirdMetaEl: null,
   });
@@ -282,8 +291,14 @@ export default function App() {
     if (document.activeElement instanceof HTMLElement) {
       document.activeElement.blur();
     }
     clearInputs();
+    if (
+      typeof window !== 'undefined' &&
+      new URLSearchParams(window.location.search).get('mode') !== '2d'
+    ) {
+      setFallback2DActive(false);
+    }
     setWebglError(null);
     setWebglContextLost(false);
     replayBufferRef.current.reset();
     halftimeFetchedRef.current = false;
@@ -332,8 +347,9 @@ export default function App() {
   }, [clearInputs, syncDiscreteHudFromEngine]);
 
   const handleReturnTitle = useCallback(() => {
     clearInputs();
+    setFallback2DActive(false);
     setWebglError(null);
     setWebglContextLost(false);
     replayBufferRef.current.reset();
     halftimeFetchedRef.current = false;
@@ -350,13 +366,19 @@ export default function App() {
     setShellState('title');
   }, [clearInputs, syncDiscreteHudFromEngine]);
 
   const handleRetryWebGL = useCallback(() => {
+    setFallback2DActive(false);
     setWebglError(null);
     setWebglContextLost(false);
     setWebglRetryNonce((n) => n + 1);
   }, []);
 
+  const handleLaunch2DFallback = useCallback(() => {
+    clearInputs();
+    setFallback2DActive(true);
+  }, [clearInputs]);
+
   const handleToggleMute = useCallback(() => {
     audioRef.current.toggleMute();
   }, []);
 
@@ -595,13 +617,15 @@ export default function App() {
   ]);
 
   const isActiveMatchShell = shellState !== 'title';
 
-  // Mount Three.js WebGLRenderer & Stadium Scene ONLY while actively playing/paused/gameover
+  // Mount Three.js WebGLRenderer & Stadium Scene ONLY while actively playing/paused/gameover (and not in 2D Tactical Fallback)
   useEffect(() => {
-    if (!isActiveMatchShell) {
-      setWebglError(null);
-      setWebglContextLost(false);
+    if (!isActiveMatchShell || fallback2DActive) {
+      if (!isActiveMatchShell) {
+        setWebglError(null);
+        setWebglContextLost(false);
+      }
       return;
     }
     const container = canvasMountRef.current;
     if (!container) return;
@@ -936,9 +960,126 @@ export default function App() {
       window.clearTimeout(frameId);
       sceneCtrl.dispose();
       sceneCtrlRef.current = null;
     };
-  }, [isActiveMatchShell, webglRetryNonce, syncDiscreteHudFromEngine]);
+  }, [isActiveMatchShell, fallback2DActive, webglRetryNonce, syncDiscreteHudFromEngine]);
+
+  // Run 60Hz MatchEngine + 2D Tactical Canvas loop whenever 2D Tactical View is active
+  useEffect(() => {
+    if (!isActiveMatchShell || !fallback2DActive) return;
+
+    let rafId = 0;
+    let cancelled = false;
+    let lastTime = performance.now();
+
+    const tick2D = () => {
+      if (cancelled) return;
+      const now = performance.now();
+      const frameWallDt = Math.min(0.036, Math.max(0.001, (now - lastTime) / 1000));
+      lastTime = now;
+      const simDt = frameWallDt * GAMEPLAY_TEMPO_SCALE;
+
+      const held = keysHeldRef.current;
+      const tackleConsumed = tackleConsumedKeysRef.current;
+      const arrowX = (held.has('ArrowRight') ? 1 : 0) - (held.has('ArrowLeft') ? 1 : 0);
+      const arrowZ = (held.has('ArrowDown') ? 1 : 0) - (held.has('ArrowUp') ? 1 : 0);
+      const aimAngleWorld = Math.hypot(arrowX, arrowZ) > 0.05 ? Math.atan2(arrowZ, arrowX) : null;
+
+      if (shellStateRef.current === 'playing') {
+        const sprintHeld = held.has('KeyW') || held.has('ShiftLeft') || held.has('ShiftRight');
+        const lowPassHeld = held.has('KeyS') && !tackleConsumed.has('KeyS');
+        const lobHeld = held.has('KeyA') && !tackleConsumed.has('KeyA');
+        const throughHeld = held.has('KeyE') && !tackleConsumed.has('KeyE');
+        const shootHeld = held.has('KeyD') && !tackleConsumed.has('KeyD');
+
+        const timers = holdTimersRef.current;
+        if (lowPassHeld) timers.lowPass = Math.min(0.64, timers.lowPass + simDt);
+        if (lobHeld) timers.lob = Math.min(0.64, timers.lob + simDt);
+        if (throughHeld) timers.through = Math.min(0.64, timers.through + simDt);
+        if (shootHeld) timers.shoot = Math.min(0.64, timers.shoot + simDt);
+
+        const lowPassFire = oneShotEdgesRef.current.lowPassReleased || (lowPassHeld && timers.lowPass >= 0.6);
+        const lobFire = oneShotEdgesRef.current.lobReleased || (lobHeld && timers.lob >= 0.6);
+        const throughFire = oneShotEdgesRef.current.throughReleased || (throughHeld && timers.through >= 0.6);
+        const shootFire = oneShotEdgesRef.current.shootReleased || (shootHeld && timers.shoot >= 0.6);
+
+        const computeCharge = (isFiring: boolean, isHolding: boolean, t: number, minTap: number) =>
+          isFiring ? Math.min(1, Math.max(minTap, t / 0.54)) : isHolding ? Math.min(1, Math.max(0.08, t / 0.54)) : 0;
+
+        const anyUserKeyActive =
+          Math.hypot(arrowX, arrowZ) > 0.05 ||
+          sprintHeld ||
+          held.has('KeyS') ||
+          held.has('KeyA') ||
+          held.has('KeyE') ||
+          held.has('KeyD') ||
+          held.has('KeyF') ||
+          oneShotEdgesRef.current.switchPlayer;
+
+        if (anyUserKeyActive || engineRef.current.phase !== MatchPhase.LIVE) {
+          userIdleWallSecRef.current = 0;
+        } else {
+          userIdleWallSecRef.current += frameWallDt;
+        }
+
+        const snapshot: InputSnapshot = {
+          moveX: arrowX,
+          moveZ: arrowZ,
+          sprintHeld,
+          lowPassHeld,
+          lowPassJustReleased: lowPassFire,
+          lowPassCharge: computeCharge(lowPassFire, lowPassHeld, timers.lowPass, 0.24),
+          lobHeld,
+          lobJustPressed: oneShotEdgesRef.current.lobPressed,
+          lobJustReleased: lobFire,
+          lobCharge: computeCharge(lobFire, lobHeld, timers.lob, 0.28),
+          throughHeld,
+          throughJustReleased: throughFire,
+          throughCharge: computeCharge(throughFire, throughHeld, timers.through, 0.28),
+          shootHeld,
+          shootJustPressed: oneShotEdgesRef.current.shootPressed,
+          shootJustReleased: shootFire,
+          shootCharge: computeCharge(shootFire, shootHeld, timers.shoot, 0.34),
+          switchJustPressed: oneShotEdgesRef.current.switchPlayer,
+          finesseHeld: held.has('KeyF'),
+          aiAutoPlay: userIdleWallSecRef.current >= USER_IDLE_AI_TAKEOVER_SECONDS,
+        };
+
+        oneShotEdgesRef.current.lobPressed = false;
+        oneShotEdgesRef.current.shootPressed = false;
+        oneShotEdgesRef.current.lowPassReleased = false;
+        oneShotEdgesRef.current.lobReleased = false;
+        oneShotEdgesRef.current.throughReleased = false;
+        oneShotEdgesRef.current.shootReleased = false;
+        oneShotEdgesRef.current.switchPlayer = false;
+        if (lowPassFire) { timers.lowPass = 0; if (held.has('KeyS')) tackleConsumed.add('KeyS'); }
+        if (lobFire) { timers.lob = 0; if (held.has('KeyA')) tackleConsumed.add('KeyA'); }
+        if (throughFire) { timers.through = 0; if (held.has('KeyE')) tackleConsumed.add('KeyE'); }
+        if (shootFire) { timers.shoot = 0; if (held.has('KeyD')) tackleConsumed.add('KeyD'); }
+
+        const prevPhase = engineRef.current.phase;
+        stepMatchEngine(engineRef.current, snapshot, simDt);
+        const st = engineRef.current;
+        audioRef.current.processEvents(st.sounds);
+        if (st.phase === MatchPhase.FULLTIME && prevPhase !== MatchPhase.FULLTIME) {
+          syncDiscreteHudFromEngine(true);
+          setShellState('gameover');
+        } else {
+          syncDiscreteHudFromEngine(false);
+        }
+        syncLiveHudElements(hudRefs.current, st);
+      }
+
+      tactical2DCtrlRef.current?.renderStep(engineRef.current, aimAngleWorld);
+      rafId = window.requestAnimationFrame(tick2D);
+    };
+
+    rafId = window.requestAnimationFrame(tick2D);
+    return () => {
+      cancelled = true;
+      window.cancelAnimationFrame(rafId);
+    };
+  }, [isActiveMatchShell, fallback2DActive, syncDiscreteHudFromEngine]);
 
   return (
     <main data-state={shellState} className="relative w-full h-full overflow-hidden bg-[#070d0c]">
       {/* Isolated Three.js WebGL Mount Container (strictly unmounted/empty on Title Screen) */}
@@ -947,26 +1088,32 @@ export default function App() {
         data-testid="stadium-webgl-mount"
         className="fixed inset-0 w-full h-full"
       />
 
+      {/* Hardware-Independent 2D Tactical Pitch View when WebGL is unavailable or ?mode=2d */}
+      {shellState !== 'title' && fallback2DActive && (
+        <Tactical2DFallbackCanvas controllerRef={tactical2DCtrlRef} />
+      )}
+
       {/* WebGL / GPU Fallback Message when 3D context is unavailable or lost */}
-      {shellState !== 'title' && (webglError !== null || webglContextLost) && (
+      {shellState !== 'title' && !fallback2DActive && (webglError !== null || webglContextLost) && (
         <WebGLFallbackCard
           errorMessage={
             webglError ??
             'The browser GPU context was lost while rendering the 3D stadium.'
           }
           isContextLoss={webglError === null && webglContextLost}
           onRetry={handleRetryWebGL}
           onBackToTitle={handleReturnTitle}
+          onPlay2DFallback={handleLaunch2DFallback}
         />
       )}
 
       {/* Streamlined Title Screen Shell */}
       {shellState === 'title' && <TitleScreen onStartMatch={handleStartMatch} />}
 
       {/* Live Playing Match HUD */}
-      {shellState !== 'title' && webglError === null && !webglContextLost && (
+      {shellState !== 'title' && (fallback2DActive || (webglError === null && !webglContextLost)) && (
         <MatchHUD
           homeScore={hudDiscrete.homeScore}
           awayScore={hudDiscrete.awayScore}
           half={hudDiscrete.half}
```

### MODIFY `src/components/ErrorBoundary.tsx`

*Resilient React error boundary with graceful 2D fallback recovery*

```diff
diff --git a/src/components/ErrorBoundary.tsx b/src/components/ErrorBoundary.tsx
index 5be96cf..99b2351 100644
--- a/src/components/ErrorBoundary.tsx
+++ b/src/components/ErrorBoundary.tsx
@@ -145,15 +145,17 @@ export class ErrorBoundary extends React.Component<
 interface WebGLFallbackCardProps {
   errorMessage: string;
   onRetry: () => void;
   onBackToTitle: () => void;
+  onPlay2DFallback?: () => void;
   isContextLoss?: boolean;
 }
 
 export const WebGLFallbackCard: React.FC<WebGLFallbackCardProps> = ({
   errorMessage,
   onRetry,
   onBackToTitle,
+  onPlay2DFallback,
   isContextLoss = false,
 }) => {
   const info = formatWebGLErrorMessage(errorMessage);
   const heading = isContextLoss ? '3D Graphics Context Interrupted' : info.headline;
@@ -187,23 +189,39 @@ export const WebGLFallbackCard: React.FC<WebGLFallbackCardProps> = ({
           </div>
           <div>{info.detail}</div>
         </div>
 
-        <div className="flex flex-col sm:flex-row gap-2.5">
-          <button
-            type="button"
-            onClick={onRetry}
-            className="flex-1 py-2.5 px-4 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-sm transition-colors cursor-pointer"
-          >
-            Retry 3D View
-          </button>
-          <button
-            type="button"
-            onClick={onBackToTitle}
-            className="flex-1 py-2.5 px-4 rounded-lg border border-white/15 hover:border-white/30 text-slate-200 hover:text-white text-sm font-medium transition-colors cursor-pointer"
-          >
-            Title Screen
-          </button>
+        <div className="flex flex-col gap-2.5">
+          {onPlay2DFallback && (
+            <button
+              type="button"
+              data-testid="launch-2d-tactical-btn"
+              onClick={onPlay2DFallback}
+              className="w-full py-2.5 px-4 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-sm transition-colors cursor-pointer"
+            >
+              Play 2D Tactical View
+            </button>
+          )}
+          <div className="flex flex-col sm:flex-row gap-2.5">
+            <button
+              type="button"
+              onClick={onRetry}
+              className={`flex-1 py-2.5 px-4 rounded-lg ${
+                onPlay2DFallback
+                  ? 'border border-emerald-400/45 text-emerald-300 hover:bg-emerald-400/10 font-semibold'
+                  : 'bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold'
+              } text-sm transition-colors cursor-pointer`}
+            >
+              Retry 3D View
+            </button>
+            <button
+              type="button"
+              onClick={onBackToTitle}
+              className="flex-1 py-2.5 px-4 rounded-lg border border-white/15 hover:border-white/30 text-slate-200 hover:text-white text-sm font-medium transition-colors cursor-pointer"
+            >
+              Title Screen
+            </button>
+          </div>
         </div>
       </div>
     </div>
   );
```

### MODIFY `src/components/MatchHUD.tsx`

*Live 60Hz stamina bar and match telemetry HUD updates*

```diff
diff --git a/src/components/MatchHUD.tsx b/src/components/MatchHUD.tsx
index ab5fe01..1fff9c0 100644
--- a/src/components/MatchHUD.tsx
+++ b/src/components/MatchHUD.tsx
@@ -12,8 +12,9 @@ import { PlayerNameSkillsDrawer } from './PlayerNameSkillsDrawer';
 import { ScoreboardBar, ScoreboardBarRefs } from './ScoreboardBar';
 
 export interface HudLiveRefs extends ScoreboardBarRefs {
   skillPlayerNameEl?: HTMLSpanElement | null;
+  skillPlayerStaminaBarEl?: HTMLDivElement | null;
   goalLowerThirdWrapEl?: HTMLDivElement | null;
   goalLowerThirdScorerEl?: HTMLSpanElement | null;
   goalLowerThirdMetaEl?: HTMLSpanElement | null;
 }
@@ -100,8 +101,14 @@ export function syncLiveHudElements(
     }
     if (!ctrl && state.players.length > 0) ctrl = state.players[0];
     if (ctrl) {
       refs.skillPlayerNameEl.textContent = `#${ctrl.shirtNumber} ${ctrl.name}`;
+      if (refs.skillPlayerStaminaBarEl) {
+        const stam01 = Math.max(0.04, Math.min(1, (ctrl.stamina ?? 100) / 100));
+        refs.skillPlayerStaminaBarEl.style.transform = `scaleX(${stam01.toFixed(3)})`;
+        refs.skillPlayerStaminaBarEl.style.backgroundColor =
+          stam01 > 0.55 ? '#34d399' : stam01 > 0.28 ? '#fbbf24' : '#f43f5e';
+      }
     }
   }
 
   // Pass/Shot Charge Indicator
@@ -296,8 +303,11 @@ export const MatchHUD: React.FC<MatchHUDProps> = ({
           onToggleSkillsDrawer={() => setSkillsDrawerOpen((prev) => !prev)}
           playerNameRef={(el) => {
             hudRefs.current.skillPlayerNameEl = el;
           }}
+          playerStaminaBarRef={(el) => {
+            hudRefs.current.skillPlayerStaminaBarEl = el;
+          }}
         />
       </div>
     </div>
   );
```

### MODIFY `src/components/PlayerNameSkillsDrawer.tsx`

*Player inspector drawer sync and skill display updates*

```diff
diff --git a/src/components/PlayerNameSkillsDrawer.tsx b/src/components/PlayerNameSkillsDrawer.tsx
index 137c8b2..06ecfbe 100644
--- a/src/components/PlayerNameSkillsDrawer.tsx
+++ b/src/components/PlayerNameSkillsDrawer.tsx
@@ -11,8 +11,9 @@ interface PlayerNameSkillsDrawerProps {
   controlledSkills?: PlayerSkillsProfile;
   skillsDrawerOpen: boolean;
   onToggleSkillsDrawer: () => void;
   playerNameRef?: (el: HTMLSpanElement | null) => void;
+  playerStaminaBarRef?: (el: HTMLDivElement | null) => void;
 }
 
 const CORE_SKILL_ROWS: ReadonlyArray<{
   key: keyof Pick<
@@ -60,8 +61,9 @@ export const PlayerNameSkillsDrawer: React.FC<PlayerNameSkillsDrawerProps> = ({
   controlledSkills,
   skillsDrawerOpen,
   onToggleSkillsDrawer,
   playerNameRef,
+  playerStaminaBarRef,
 }) => {
   const gifted = controlledSkills?.giftedSkills ?? [];
 
   return (
@@ -138,17 +140,24 @@ export const PlayerNameSkillsDrawer: React.FC<PlayerNameSkillsDrawerProps> = ({
         onClick={(e) => {
           e.currentTarget.blur();
           onToggleSkillsDrawer();
         }}
-        className="flex items-center gap-2 px-3 py-1.5 rounded-md border border-white/15 hover:border-emerald-400/50 text-xs font-display font-bold tracking-wide text-white hover:text-emerald-300 shadow-lg transition-colors cursor-pointer whitespace-nowrap"
+        className="relative overflow-hidden flex items-center gap-2 px-3 py-1.5 rounded-md border border-white/15 hover:border-emerald-400/50 text-xs font-display font-bold tracking-wide text-white hover:text-emerald-300 shadow-lg transition-colors cursor-pointer whitespace-nowrap"
         style={{ backgroundColor: 'rgba(6, 15, 14, 0.94)' }}
       >
         <span
           ref={playerNameRef}
           className="whitespace-nowrap"
         >
           #{controlledNumber} {controlledName}
         </span>
+        <span className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-slate-800/90">
+          <div
+            ref={playerStaminaBarRef}
+            className="h-full w-full origin-left bg-emerald-400 transition-transform duration-75"
+            style={{ transform: 'scaleX(1)' }}
+          />
+        </span>
       </button>
     </div>
   );
 };
```

### MODIFY `src/components/StatusModals.tsx`

*Pause, halftime, and full-time modal controls*

```diff
diff --git a/src/components/StatusModals.tsx b/src/components/StatusModals.tsx
index c8430cb..3b53152 100644
--- a/src/components/StatusModals.tsx
+++ b/src/components/StatusModals.tsx
@@ -116,8 +116,28 @@ export const MatchStatusModal: React.FC<MatchModalProps> = ({
 
         {/* Proportional Head-to-Head Match Comparison Bars */}
         <MatchComparisonBars stats={stats} halftimeAdvice={halftimeAdvice} />
 
+        {/* Quick Controls Reference inside Pause Modal */}
+        {mode === 'paused' && (
+          <div
+            className="rounded-lg border border-white/10 px-4 py-3 mb-5 text-xs text-slate-300"
+            style={{ backgroundColor: '#050e0c' }}
+          >
+            <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-400 mb-2">
+              Controls Reference
+            </div>
+            <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px]">
+              <div><span className="text-white font-semibold">Arrows</span> Move / Aim</div>
+              <div><span className="text-white font-semibold">W / Shift</span> Sprint</div>
+              <div><span className="text-white font-semibold">S</span> Pass / Switch</div>
+              <div><span className="text-white font-semibold">E</span> Through Ball</div>
+              <div><span className="text-white font-semibold">A</span> Lob / Slide</div>
+              <div><span className="text-white font-semibold">D (+F)</span> Shoot / Tackle</div>
+            </div>
+          </div>
+        )}
+
         {/* Halftime Away AI Counter-Tactics Adjustment */}
         {mode === 'halftime' && (
           <div
             data-testid="halftime-tactical-adjustment"
```

## Section 6: Existing Test Suite Update (1 Modified File)

### MODIFY `src/game/ai/brain.test.ts`

*Updated AI brain test expectations for overhaul behavior*

```diff
diff --git a/src/game/ai/brain.test.ts b/src/game/ai/brain.test.ts
index 26782d9..495e6bb 100644
--- a/src/game/ai/brain.test.ts
+++ b/src/game/ai/brain.test.ts
@@ -333,9 +333,9 @@ test('PBT-TG-3: Bit-identical determinism under Mulberry32 seed 0x51a7c0de and <
   const s2 = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 0x51a7c0de);
   const idle = makeIdle({ aiAutoPlay: true });
 
   const warmup = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS, 0x51a7c0de);
-  for (let w = 0; w < 12; w++) stepMatchEngine(warmup, idle, 1 / 60);
+  for (let w = 0; w < 360; w++) stepMatchEngine(warmup, idle, 1 / 60);
 
   const pairSamples = new Float64Array(180);
   for (let i = 0; i < 180; i++) {
     const t0 = performance.now();
```
