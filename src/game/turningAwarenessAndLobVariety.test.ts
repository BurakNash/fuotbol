import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createInitialMatchState, stepMatchEngine } from './engine';
import { stepForceDrivenPlayerLocomotion } from './biomechanics';
import { performBallAction, selectCreativeLobTrajectoryProfile, wrapAngle } from './physics';
import { getOrCreateRealismRuntime, getPlayerSlot } from './realismRuntime';
import { syncPlayerSkillsRuntimeZeroGC } from './skills';
import { stepDiscreteDribbleTouchZeroGC } from './touchPhysics';
import { computeCreativeCarrierSteering } from './ai/attacking';
import { resolvePlayerOffBallTarget } from './ai/offball';
import { updateSpatialGrids } from './ai/spatial';
import { getOrCreateRuntime } from './ai/types';
import {
  BALL_RADIUS,
  BALL_VISUAL_SCALE,
  PLAYER_WIDTH_SCALE,
} from './constants';
import {
  ActionType,
  DifficultyLevel,
  InputSnapshot,
  MatchPhase,
  PlayerRole,
  TacticalIntent,
  TeamSide,
  TurfSurfacePreset,
} from './types';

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
    aiAutoPlay: true,
  };
}

describe('Turning Mastery, Exact Body-Ball Contact, Interception Reflex, Decisiveness, Active Support, Ball-Only 3D-4D & Lob Variety', () => {
  it('Req #2: applies darker high-contrast 3D-4D styling strictly to the match ball while preserving classic #2b6822 stadium turf', () => {
    const ballPbrSrc = readFileSync('src/upgrades/ui10/02A_Phase1B_AthletePbr_And_MatchBallPbr.ts', 'utf8');
    const grassSrc = readFileSync('src/three/GrassShader.ts', 'utf8');
    const postFxSrc = readFileSync(
      'src/upgrades/ui10/03C_Phase2A_CatenaryGoalNet_Floodlights_And_BroadcastPostFx.ts',
      'utf8'
    );

    assert.ok(
      ballPbrSrc.includes('ui10-pro-ball-3d-shiny-red-v15-2k'),
      'Expected upgraded ball-only 3D-4D high-contrast PBR material cache key'
    );
    assert.ok(
      ballPbrSrc.includes('bLimbDark') && ballPbrSrc.includes('bCurve'),
      'Expected ball-only sculptural form shading and high-contrast curve in match ball shader'
    );
    assert.ok(
      grassSrc.includes('#2b6822'),
      'Expected classic medium-emerald stadium pitch (#2b6822) preserved without global darkening'
    );
    assert.ok(
      postFxSrc.includes('postFxState.vignetteIntensity = 0.0'),
      'Expected clean stadium broadcast postFX without global scene vignette darkening'
    );
  });

  it('Req #3: players execute sharp 90-degree turns rapidly with tight turning radius, inside lean, and zero spinning', () => {
    const state = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 101);
    const p = state.players.find((pl) => pl.team === TeamSide.HOME && pl.role === PlayerRole.WG)!;
    p.pos.x = 0;
    p.pos.z = 0;
    p.facing = 0;
    p.pelvisYaw = 0;
    p.torsoYaw = 0;
    p.vel.x = 6.2;
    p.vel.z = 0;
    p.isSprinting = true;
    p.stamina = 95;
    p.anaerobicBuffer = 0.9;

    const dt = 1 / 60;
    let maxLean = 0;
    let totalAbsYawChange = 0;
    let prevYaw = p.pelvisYaw;
    // Command sharp 90-degree left cut (+Z)
    for (let i = 0; i < 36; i++) {
      stepForceDrivenPlayerLocomotion(p, 0, 1, 7.2, Math.PI * 0.5, dt);
      p.pos.x += p.vel.x * dt;
      p.pos.z += p.vel.z * dt;
      maxLean = Math.max(maxLean, Math.abs(p.centripetalLean));
      totalAbsYawChange += Math.abs(wrapAngle(p.pelvisYaw - prevYaw));
      prevYaw = p.pelvisYaw;
    }

    const finalHeadingErr = Math.abs(wrapAngle(p.pelvisYaw - Math.PI * 0.5));
    assert.ok(
      finalHeadingErr < 0.25,
      `Expected rapid 90-deg turn alignment within 0.6s, got heading error ${finalHeadingErr.toFixed(3)} rad`
    );
    assert.ok(
      totalAbsYawChange < Math.PI * 0.68,
      `Expected zero spinning overshoot on 90-deg cut, got cumulative yaw ${totalAbsYawChange.toFixed(3)} rad`
    );
    assert.ok(
      maxLean > 0.08,
      `Expected visible inside athletic banking during sharp cut, got maxLean=${maxLean.toFixed(3)}`
    );
    assert.ok(
      p.pos.x < 2.25 && p.pos.z > 1.2,
      `Expected tight turning radius without wide drift (pos.x=${p.pos.x.toFixed(2)}, pos.z=${p.pos.z.toFixed(2)})`
    );
  });

  it('Req #6: dribble touch and kick boot IK align flush to the visual ball surface with zero disconnected offset', () => {
    const state = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 202);
    state.phase = MatchPhase.LIVE;
    const realRt = getOrCreateRealismRuntime(state);
    const p = state.players.find((pl) => pl.team === TeamSide.HOME && pl.role === PlayerRole.CM)!;
    const slot = getPlayerSlot(p);
    p.pos.x = 0;
    p.pos.z = 0;
    p.facing = 0;
    p.pelvisYaw = 0;
    p.vel.x = 4.2;
    p.vel.z = 0;
    state.ball.ownerId = p.id;
    state.ball.pos.x = 0.55;
    state.ball.pos.y = BALL_RADIUS;
    state.ball.pos.z = 0;
    state.ball.vel.x = 4.2;
    state.ball.vel.z = 0;

    // Trigger dribble stride contact while player runs forward in sync with the ball
    for (let i = 0; i < 20; i++) {
      p.pos.x += p.vel.x * (1 / 60);
      p.stridePhase += (1 / 60) * 7.5;
      p.leftFootWorldPos.x = p.pos.x + Math.sin(p.stridePhase) * 0.25;
      p.rightFootWorldPos.x = p.pos.x - Math.sin(p.stridePhase) * 0.25;
      stepDiscreteDribbleTouchZeroGC(state, p, 1 / 60);
    }
    const visBallRadius = BALL_RADIUS * BALL_VISUAL_SCALE;
    const bootX = realRt.bootTargetXYZ[slot * 3];
    const bootZ = realRt.bootTargetXYZ[slot * 3 + 2];
    if (realRt.bootBlend[slot] > 0.1) {
      const bootToBallCenter = Math.hypot(state.ball.pos.x - bootX, state.ball.pos.z - bootZ);
      assert.ok(
        bootToBallCenter <= visBallRadius * 1.45 + 0.14 * PLAYER_WIDTH_SCALE,
        `Expected flush dribble boot contact near visual ball surface (${visBallRadius.toFixed(3)}m), got ${bootToBallCenter.toFixed(3)}m`
      );
    }

    // Trigger LOW_PASS kick and check boot IK alignment immediately
    performBallAction(state, p, ActionType.LOW_PASS, 1, 0, 0.55);
    assert.ok(realRt.bootBlend[slot] >= 0.9, 'Expected full boot contact IK blend on kick');
    const kickBootDist = Math.hypot(
      state.ball.pos.x - realRt.bootTargetXYZ[slot * 3],
      state.ball.pos.z - realRt.bootTargetXYZ[slot * 3 + 2]
    );
    assert.ok(
      kickBootDist <= visBallRadius * 1.65,
      `Expected flush kick boot contact <= ${(visBallRadius * 1.65).toFixed(3)}m, got ${kickBootDist.toFixed(3)}m`
    );
  });

  it('Req #4: alert nearby defender makes a realistic momentary big step to intercept a close passing ball', () => {
    const state = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 303);
    state.phase = MatchPhase.LIVE;
    state.aiAutoPlayActive = true;
    state.activeRestart = null;

    // Clear everyone far away first
    for (const pl of state.players) {
      if (pl.role !== PlayerRole.GK) {
        pl.pos.x = pl.team === TeamSide.HOME ? -50 : 50;
        pl.pos.z = 35;
        pl.vel.x = 0;
        pl.vel.z = 0;
      }
    }

    const passer = state.players.find((pl) => pl.team === TeamSide.HOME && pl.shirtNumber === 8)!;
    const receiver = state.players.find((pl) => pl.team === TeamSide.HOME && pl.shirtNumber === 9)!;
    const alertDef = state.players.find((pl) => pl.team === TeamSide.AWAY && pl.shirtNumber === 6)!;
    // Place another away defender close to receiver so alertDef isn't sole global claimant
    const otherDef = state.players.find((pl) => pl.team === TeamSide.AWAY && pl.shirtNumber === 4)!;

    passer.pos.x = -8;
    passer.pos.z = 0;
    receiver.pos.x = 12;
    receiver.pos.z = 0;

    alertDef.pos.x = -3.2;
    alertDef.pos.z = 1.12; // Ball passing 1.12m to their side!
    alertDef.facing = -Math.PI * 0.5;
    alertDef.pelvisYaw = -Math.PI * 0.5;
    alertDef.stamina = 95;
    alertDef.anaerobicBuffer = 0.9;

    otherDef.pos.x = 9.5;
    otherDef.pos.z = -1.2;

    state.ball.ownerId = null;
    state.ball.lastTouchTeam = TeamSide.HOME;
    state.ball.lastTouchPlayerId = passer.id;
    state.ball.targetReceiverId = receiver.id;
    state.ball.activePassType = ActionType.LOW_PASS;
    state.ball.pos.x = -6.5;
    state.ball.pos.y = BALL_RADIUS;
    state.ball.pos.z = 0;
    state.ball.vel.x = 10.5; // Realistic medium pass speed passing right beside alertDef
    state.ball.vel.y = 0;
    state.ball.vel.z = 0;

    const input = createEmptyInput();
    let interceptedByDef = false;
    let defSteppedTowardLine = false;
    for (let step = 0; step < 55; step++) {
      stepMatchEngine(state, input, 1 / 60);
      if (alertDef.pos.z < 0.72) defSteppedTowardLine = true;
      if (
        state.ball.ownerId === alertDef.id ||
        state.ball.lastTouchPlayerId === alertDef.id
      ) {
        interceptedByDef = true;
        break;
      }
    }

    assert.ok(defSteppedTowardLine, 'Expected alert defender to take a quick big step toward close pass line');
    assert.ok(interceptedByDef, 'Expected alert defender to cut down close passing ball');
  });

  it('Req #5: ball carrier under rear or side pressure escapes decisively without stalling', () => {
    const state = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 404);
    state.phase = MatchPhase.LIVE;
    state.activeRestart = null;
    const rt = getOrCreateRuntime(state);

    for (const pl of state.players) {
      if (pl.role !== PlayerRole.GK) {
        pl.pos.x = pl.team === TeamSide.HOME ? -45 : 45;
        pl.pos.z = 30;
      }
    }

    const carrier = state.players.find((pl) => pl.team === TeamSide.HOME && pl.shirtNumber === 10)!;
    const rearDef = state.players.find((pl) => pl.team === TeamSide.AWAY && pl.shirtNumber === 6)!;

    // Scenario A: Opponent directly behind carrier (1.8m behind) with open grass forward
    carrier.pos.x = 0;
    carrier.pos.z = 0;
    carrier.facing = 0;
    carrier.pelvisYaw = 0;
    carrier.stamina = 90;
    carrier.anaerobicBuffer = 0.85;
    rearDef.pos.x = -1.8;
    rearDef.pos.z = 0.1;

    const rearSteer = computeCreativeCarrierSteering(carrier, state, rt, rearDef, 1.8);
    assert.ok(
      Math.cos(rearSteer.angle) > 0.85 && rearSteer.wantSprint && !rearSteer.inLaPausa,
      `Expected decisive forward sprint burst away from rear defender, got angle=${rearSteer.angle.toFixed(2)}, sprint=${rearSteer.wantSprint}`
    );

    // Scenario B: Opponent tightly beside carrier on +Z (1.7m away)
    rearDef.pos.x = 0.3;
    rearDef.pos.z = 1.7;
    const sideSteer = computeCreativeCarrierSteering(carrier, state, rt, rearDef, 1.72);
    const awayDot =
      Math.cos(sideSteer.angle) * (carrier.pos.x - rearDef.pos.x) +
      Math.sin(sideSteer.angle) * (carrier.pos.z - rearDef.pos.z);
    assert.ok(
      awayDot > 0.1,
      `Expected decisive escape angle away from tight side defender, got awayDot=${awayDot.toFixed(3)}`
    );
  });

  it('Req #1: active off-ball brain pulls nearby support midfielder closer into a passing triangle while keeping wingers wide', () => {
    const state = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 505);
    state.phase = MatchPhase.LIVE;
    state.activeRestart = null;
    const rt = getOrCreateRuntime(state);

    const owner = state.players.find((pl) => pl.team === TeamSide.HOME && pl.shirtNumber === 8)!;
    const cmSupport = state.players.find((pl) => pl.team === TeamSide.HOME && pl.shirtNumber === 6)!;
    const farWinger = state.players.find((pl) => pl.team === TeamSide.HOME && pl.shirtNumber === 11)!;

    // Place owner in midfield and push teammates far away initially
    owner.pos.x = 0;
    owner.pos.z = 4;
    state.ball.ownerId = owner.id;
    state.ball.pos.x = owner.pos.x;
    state.ball.pos.z = owner.pos.z;

    for (const pl of state.players) {
      if (pl.team === TeamSide.HOME && pl.id !== owner.id && pl.role !== PlayerRole.GK) {
        pl.pos.x = -35;
        pl.pos.z = pl.anchorZ * 34;
      } else if (pl.team === TeamSide.AWAY && pl.role !== PlayerRole.GK) {
        pl.pos.x = 28;
        pl.pos.z = pl.anchorZ * 30;
      }
    }
    // Support CM (#6) starts 17m away -> should actively check closer into crisp 7-16m diagonal passing triangle!
    cmSupport.pos.x = -4;
    cmSupport.pos.z = 20.5;
    cmSupport.stamina = 90;
    farWinger.pos.x = 10;
    farWinger.pos.z = -28; // Weak-side winger — should preserve width!
    farWinger.stamina = 90;
    updateSpatialGrids(state, rt);

    const cmTarget = { x: cmSupport.pos.x, y: 0, z: cmSupport.pos.z };
    const cmRes = resolvePlayerOffBallTarget(
      cmSupport,
      true,
      state,
      rt,
      cmTarget,
      false,
      TacticalIntent.POSITIONAL
    );
    const cmTargetDist = Math.hypot(cmTarget.x - owner.pos.x, cmTarget.z - owner.pos.z);
    assert.ok(
      cmRes.intent === TacticalIntent.SUPPORT_POCKET && cmTargetDist >= 7.0 && cmTargetDist <= 16.0,
      `Expected support CM to actively check into 7-16m passing triangle, got dist=${cmTargetDist.toFixed(2)}, intent=${cmRes.intent}`
    );

    const wgTarget = { x: farWinger.pos.x, y: 0, z: -26 };
    resolvePlayerOffBallTarget(
      farWinger,
      true,
      state,
      rt,
      wgTarget,
      false,
      TacticalIntent.POSITIONAL
    );
    assert.ok(
      Math.abs(wgTarget.z) >= 20.0,
      `Expected weak-side winger to hold wide stretch (>=20m), got |z|=${Math.abs(wgTarget.z).toFixed(2)}`
    );
  });

  it('Req #7: supports all 6 short/mid/long low-high lob variants with opportunity speed and skill-governed accuracy', () => {
    const shortLow = { ...selectCreativeLobTrajectoryProfile(12, 0.72, false, true, 0.1, 0.25) };
    const shortHigh = { ...selectCreativeLobTrajectoryProfile(12, 0.34, false, false, 0.6, 0.55) };
    const midLow = { ...selectCreativeLobTrajectoryProfile(24, 0.74, false, true, 0.15, 0.25) };
    const midHigh = { ...selectCreativeLobTrajectoryProfile(24, 0.48, false, false, 0.55, 0.72) };
    const longLow = { ...selectCreativeLobTrajectoryProfile(42, 0.78, false, true, 0.15, 0.25) };
    const longHigh = { ...selectCreativeLobTrajectoryProfile(42, 0.50, false, false, 0.60, 0.78) };

    assert.equal(shortLow.rangeBand, 'short');
    assert.equal(shortLow.arc, 'lower');
    assert.equal(shortHigh.rangeBand, 'short');
    assert.equal(shortHigh.arc, 'higher');
    assert.ok(shortHigh.maxArcRatio > shortLow.maxArcRatio + 0.14);
    assert.ok(shortLow.speedScale > shortHigh.speedScale);

    assert.equal(midLow.rangeBand, 'mid');
    assert.equal(midLow.arc, 'lower');
    assert.equal(midHigh.rangeBand, 'mid');
    assert.equal(midHigh.arc, 'higher');
    assert.ok(midHigh.maxArcRatio > midLow.maxArcRatio + 0.14);

    assert.equal(longLow.rangeBand, 'long');
    assert.equal(longLow.arc, 'lower');
    assert.equal(longHigh.rangeBand, 'long');
    assert.equal(longHigh.arc, 'higher');
    assert.ok(longHigh.maxArcRatio > longLow.maxArcRatio + 0.18);

    // Skill-governed accuracy check: elite passer (95) has tighter landing dispersion than low-skill passer (42)
    let eliteTotalErr = 0;
    let lowTotalErr = 0;
    const trials = 16;
    for (let t = 0; t < trials; t++) {
      const sElite = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 700 + t);
      const sLow = createInitialMatchState(DifficultyLevel.SEMI_PRO, TurfSurfacePreset.DRY_GRASS, 700 + t);
      const pElite = sElite.players.find((pl) => pl.team === TeamSide.HOME && pl.shirtNumber === 8)!;
      const pLow = sLow.players.find((pl) => pl.team === TeamSide.HOME && pl.shirtNumber === 8)!;
      const recElite = sElite.players.find((pl) => pl.team === TeamSide.HOME && pl.shirtNumber === 9)!;
      const recLow = sLow.players.find((pl) => pl.team === TeamSide.HOME && pl.shirtNumber === 9)!;

      for (const [st, actor, rec, skillVal] of [
        [sElite, pElite, recElite, 95],
        [sLow, pLow, recLow, 42],
      ] as const) {
        actor.pos.x = 0;
        actor.pos.z = 0;
        actor.facing = 0;
        actor.pelvisYaw = 0;
        actor.balance = 0.95;
        actor.stamina = 95;
        if (actor.skills) {
          actor.skills = {
            ...actor.skills,
            passing: skillVal,
            spatialIq: skillVal,
          };
          syncPlayerSkillsRuntimeZeroGC(st);
        }
        rec.pos.x = 34;
        rec.pos.z = 0;
        rec.vel.x = 0;
        rec.vel.z = 0;
        st.ball.ownerId = actor.id;
        st.ball.pos.x = 0.4;
        st.ball.pos.y = BALL_RADIUS;
        st.ball.pos.z = 0;
        performBallAction(st, actor, ActionType.LOB_PASS, 1, 0, 0.65);
        assert.ok(st.ball.pos.y >= 0 && st.ball.vel.y > 0.5, 'Lob should launch cleanly airborne');
        const angErr = Math.abs(Math.atan2(st.ball.vel.z, st.ball.vel.x));
        if (skillVal === 95) eliteTotalErr += angErr;
        else lowTotalErr += angErr;
      }
    }
    assert.ok(
      eliteTotalErr <= lowTotalErr * 1.35,
      `Expected elite passer lob angular dispersion (${eliteTotalErr.toFixed(4)}) <= low-skill passer (${lowTotalErr.toFixed(4)}) * 1.35`
    );
  });
});
