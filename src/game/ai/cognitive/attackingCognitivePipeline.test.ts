import assert from 'node:assert/strict';
import test from 'node:test';
import { RECEIVER_TRAP_MAX_SPEED } from '../../collisionTypes';
import { BALL_RADIUS, FIXED_DT, PITCH_HALF_L } from '../../constants';
import { createInitialMatchState, stepMatchEngine } from '../../engine';
import {
  GiftedSkillId,
  GiftedSkillTier,
  hydratePlayerSkills,
  syncPlayerSkillsRuntimeZeroGC,
} from '../../skills';
import {
  DifficultyLevel,
  MatchEngineState,
  MatchPhase,
  PlayerRole,
  TeamSide,
  TurfSurfacePreset,
} from '../../types';
import { getOrCreateRuntime } from '../types';
import { stepAttackingCognitivePipelineZeroGC } from './attackingCognitivePipeline';
import {
  getCanonicalSlot22,
  getOrCreateCognitivePipelineSoA,
  wrapAnglePiFast,
} from './designerCore';
import {
  FinishingStrikeKind,
  MicroDuelMoveKind,
  PassDeliveryArchetype,
  SpatialGridResolutionTier,
} from './designerTypes';
import { solveBallisticPassDeliveryIKZeroGC } from './layer4TrajectorySynthesisIK';

function makeLiveState(): MatchEngineState {
  const s = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  s.phase = MatchPhase.LIVE;
  s.aiAutoPlayActive = true;
  syncPlayerSkillsRuntimeZeroGC(s, FIXED_DT);
  return s;
}

test('Layer 1: Spatial RSV Grid, Chronos Vision 56x38 Tier & Metronome Swarm Composure', () => {
  const s = makeLiveState();
  const c = s.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 8)!;
  c.skills = hydratePlayerSkills(
    {
      speed: 84,
      strength: 76,
      passing: 94,
      spatialIq: 95,
      ballControl: 93,
      giftedSkills: [
        { id: GiftedSkillId.CHRONOS_VISION, tier: GiftedSkillTier.PLATINUM },
        { id: GiftedSkillId.METRONOME_PULSE, tier: GiftedSkillTier.GOLD },
      ],
    },
    c.role
  );
  c.pos.x = 6;
  c.pos.z = 2;
  c.pelvisYaw = 0;
  c.facing = 0;
  s.ball.ownerId = c.id;
  s.ball.pos.x = 6.35;
  s.ball.pos.z = 2;

  const defs = s.players.filter((p) => p.team === TeamSide.AWAY && p.role !== PlayerRole.GK);
  defs[0].pos.x = 8.0;
  defs[0].pos.z = 1.2;
  defs[1].pos.x = 7.6;
  defs[1].pos.z = 3.2;

  const pipe = stepAttackingCognitivePipelineZeroGC(s, getOrCreateRuntime(s), FIXED_DT);
  assert.equal(
    pipe.layer1Spatial.activeGridTier2[0],
    SpatialGridResolutionTier.CHRONOS_FINE_56X38
  );
  assert.equal(pipe.layer1Spatial.lookaheadHorizon22[getCanonicalSlot22(c)], 1.5);
  assert.ok(pipe.layer1PressBreak.markersWithin3mCount2[0] >= 2);
  assert.equal(pipe.layer1PressBreak.metronomeComposureActive2[0], 1);
  assert.ok(pipe.layer1PressBreak.candidateCount2[0] > 0);
});

test('Layer 2: Conductor Gravity Aggro Pull & Blindspot Seam Sync', () => {
  const s = makeLiveState();
  const rt = getOrCreateRuntime(s);
  const m = s.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 10)!;
  const wg = s.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 7)!;
  m.skills = hydratePlayerSkills(
    {
      speed: 83,
      strength: 74,
      passing: 94,
      spatialIq: 95,
      giftedSkills: [{ id: GiftedSkillId.CONDUCTORS_GRAVITY, tier: GiftedSkillTier.PLATINUM }],
    },
    m.role
  );
  wg.skills = hydratePlayerSkills(
    {
      speed: 93,
      strength: 75,
      passing: 84,
      acceleration: 95,
      spatialIq: 91,
      giftedSkills: [
        { id: GiftedSkillId.GHOST_IN_THE_BLINDSPOT, tier: GiftedSkillTier.PLATINUM },
      ],
    },
    wg.role
  );
  m.pos.x = 8;
  m.pos.z = 0;
  wg.pos.x = 22;
  wg.pos.z = 11.5;
  s.ball.ownerId = m.id;
  s.ball.pos.x = 8.35;
  s.ball.pos.z = 0;

  const bl = s.players.filter(
    (p) => p.team === TeamSide.AWAY && (p.role === PlayerRole.CB || p.role === PlayerRole.FB)
  );
  bl[0].pos.x = 25;
  bl[0].pos.z = -14;
  bl[1].pos.x = 25;
  bl[1].pos.z = -2;
  bl[2].pos.x = 25;
  bl[2].pos.z = 8.5;
  bl[3].pos.x = 25;
  bl[3].pos.z = 22;
  for (const d of bl) {
    d.pelvisYaw = Math.PI;
    d.torsoYaw = 0;
    d.headYaw = 0;
  }

  const oppCm = s.players.find((p) => p.team === TeamSide.AWAY && p.role === PlayerRole.CM)!;
  oppCm.pos.x = 14;
  oppCm.pos.z = 2.5;
  m.kickTimer = 0.08;

  const pipe = stepAttackingCognitivePipelineZeroGC(s, rt, 0.12);
  const cs = getCanonicalSlot22(oppCm);
  assert.ok(
    Math.hypot(
      pipe.layer2Structure.defenderAggroPullXZ44[cs * 2],
      pipe.layer2Structure.defenderAggroPullXZ44[cs * 2 + 1]
    ) > 0.5
  );
  assert.ok(pipe.layer2Penetration.bestSeamWidthM2[0] >= 3.2);
});

test('Layer 3: <100ms Turnover 4s Slingshot & 1v1 Isolation Weight-Shift Solver', () => {
  const s = makeLiveState();
  const rt = getOrCreateRuntime(s);
  const aCar = s.players.find((p) => p.team === TeamSide.AWAY && p.shirtNumber === 8)!;
  const hWg = s.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 11)!;
  hWg.skills = hydratePlayerSkills(
    {
      speed: 95,
      strength: 78,
      passing: 86,
      acceleration: 95,
      agility: 95,
      balance: 92,
      ballControl: 94,
      giftedSkills: [
        { id: GiftedSkillId.SLINGSHOT_TRANSITION, tier: GiftedSkillTier.PLATINUM },
        { id: GiftedSkillId.ANKLE_ASSASSIN, tier: GiftedSkillTier.GOLD },
      ],
    },
    hWg.role
  );

  s.ball.ownerId = aCar.id;
  s.ball.lastTouchTeam = TeamSide.AWAY;
  s.ball.pos.x = -12;
  s.ball.pos.z = -18;
  for (const p of s.players) {
    if (p.team === TeamSide.AWAY && p.role !== PlayerRole.GK) {
      p.pos.x = p.role === PlayerRole.CB ? 12 : -22;
    }
  }
  stepAttackingCognitivePipelineZeroGC(s, rt, FIXED_DT);

  hWg.pos.x = -10;
  hWg.pos.z = -20;
  s.ball.ownerId = hWg.id;
  s.ball.lastTouchTeam = TeamSide.HOME;
  s.tickCount += 1;
  for (const p of s.players) {
    if (p.team === TeamSide.AWAY && p.role !== PlayerRole.GK) {
      p.pos.x = -28;
      p.pos.z = 22;
    }
  }
  const iso = s.players.find((p) => p.team === TeamSide.AWAY && p.shirtNumber === 2)!;
  iso.pos.x = -7.2;
  iso.pos.z = -20.4;
  iso.vel.x = 0;
  iso.vel.z = -3.4;

  const pipe = stepAttackingCognitivePipelineZeroGC(s, rt, FIXED_DT);
  assert.equal(pipe.layer3Slingshot.directnessOverrideTimer2[0], 4.0);
  for (const p of s.players) {
    if (p.team === TeamSide.HOME && p.id !== hWg.id && p.role !== PlayerRole.GK) {
      const dl = pipe.layer3Slingshot.runnerReactionDelay22[getCanonicalSlot22(p)];
      assert.ok(dl >= 0.008 && dl <= 0.095);
    }
  }
  assert.equal(pipe.layer3IsolationDuel.isolationActive2[0], 1);
  assert.notEqual(
    pipe.layer3IsolationDuel.activeDuelMove22[getCanonicalSlot22(hWg)],
    MicroDuelMoveKind.NONE
  );
});

test('Layer 4: 6-DOF Pass-Weight IK (<22.5 m/s Trap Ceiling), Box Chaos xG & Bloodhound Poaching', () => {
  const s = makeLiveState();
  const rt = getOrCreateRuntime(s);
  const pas = s.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 8)!;
  const st = s.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 9)!;
  const pch = s.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 7)!;

  pas.skills = hydratePlayerSkills(
    {
      speed: 84,
      strength: 78,
      passing: 95,
      giftedSkills: [{ id: GiftedSkillId.WHIP_CURVE_MAESTRO, tier: GiftedSkillTier.PLATINUM }],
    },
    pas.role
  );
  st.skills = hydratePlayerSkills(
    {
      speed: 92,
      strength: 92,
      passing: 82,
      finishing: 96,
      balance: 92,
      giftedSkills: [
        { id: GiftedSkillId.ICE_VEIN_EXECUTIONER, tier: GiftedSkillTier.PLATINUM },
        { id: GiftedSkillId.GYROSCOPE_WHIP, tier: GiftedSkillTier.GOLD },
      ],
    },
    st.role
  );
  pch.skills = hydratePlayerSkills(
    {
      speed: 92,
      strength: 76,
      passing: 84,
      anticipation: 95,
      acceleration: 94,
      giftedSkills: [{ id: GiftedSkillId.BLOODHOUND_INSTINCT, tier: GiftedSkillTier.PLATINUM }],
    },
    pch.role
  );
  syncPlayerSkillsRuntimeZeroGC(s, FIXED_DT);

  pas.pos.x = 12;
  pas.pos.z = -8;
  st.pos.x = PITCH_HALF_L - 16.0;
  st.pos.z = 2.5;
  st.vel.x = 5.2;
  st.vel.z = 0;
  const pipe = getOrCreateCognitivePipelineSoA(s);
  const ik = solveBallisticPassDeliveryIKZeroGC(
    s,
    pipe,
    pas,
    st,
    PITCH_HALF_L - 13.0,
    2.5,
    PassDeliveryArchetype.OUTSIDE_MAGNUS
  );
  assert.ok(ik.arrivalSpeedMps < RECEIVER_TRAP_MAX_SPEED);

  s.ball.ownerId = st.id;
  s.ball.pos.x = st.pos.x;
  s.ball.pos.y = BALL_RADIUS;
  s.ball.pos.z = st.pos.z;
  pch.pos.x = PITCH_HALF_L - 14.5;
  pch.pos.z = -7.5;
  for (const p of s.players) {
    if (p.team === TeamSide.AWAY && p.role !== PlayerRole.GK) p.pos.x = 22;
    else if (p.team === TeamSide.AWAY && p.role === PlayerRole.GK) {
      p.pos.x = PITCH_HALF_L - 2;
      p.pos.z = 1.8;
      p.vel.z = 2.4;
    }
  }
  s.tickCount += 10;
  stepAttackingCognitivePipelineZeroGC(s, rt, FIXED_DT);
  assert.notEqual(pipe.layer4Finishing.selectedStrikeKind2[0], FinishingStrikeKind.NONE);
  assert.ok(pipe.layer4Finishing.instantaneousXg2[0] > 0.12);
  assert.equal(pipe.layer4Finishing.reboundPredictionActive2[0], 1);
  assert.equal(pipe.layer4Finishing.poacherLungeActive22[getCanonicalSlot22(pch)], 1);
});

test('D2 Pitch-Flip Symmetry & Multi-Tick 120Hz Stability', () => {
  const sH = makeLiveState();
  const sA = makeLiveState();
  for (let i = 0; i < sH.players.length; i++) {
    const pH = sH.players[i];
    const mA = sA.players.find((q) => q.shirtNumber === pH.shirtNumber && q.team !== pH.team)!;
    mA.pos.x = -pH.pos.x;
    mA.pos.z = -pH.pos.z;
    mA.vel.x = -pH.vel.x;
    mA.vel.z = -pH.vel.z;
    mA.pelvisYaw = wrapAnglePiFast(pH.pelvisYaw + Math.PI);
    mA.facing = mA.pelvisYaw;
  }
  const hO = sH.players.find((p) => p.team === TeamSide.HOME && p.shirtNumber === 9)!;
  const aO = sA.players.find((p) => p.team === TeamSide.AWAY && p.shirtNumber === 9)!;
  sH.ball.ownerId = hO.id;
  sH.ball.pos.x = hO.pos.x;
  sH.ball.pos.z = hO.pos.z;
  sA.ball.ownerId = aO.id;
  sA.ball.pos.x = aO.pos.x;
  sA.ball.pos.z = aO.pos.z;

  const pH = stepAttackingCognitivePipelineZeroGC(sH, getOrCreateRuntime(sH), FIXED_DT);
  const pA = stepAttackingCognitivePipelineZeroGC(sA, getOrCreateRuntime(sA), FIXED_DT);
  assert.ok(
    Math.abs(
      pH.layer2Penetration.dynamicOffsideLineX2[0] + pA.layer2Penetration.dynamicOffsideLineX2[1]
    ) < 1e-4
  );

  const inp = {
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
  for (let t = 0; t < 12; t++) {
    stepMatchEngine(sH, inp, FIXED_DT);
    stepAttackingCognitivePipelineZeroGC(sH, getOrCreateRuntime(sH), FIXED_DT);
    assert.ok(Number.isFinite(sH.ball.pos.x) && Number.isFinite(sH.ball.pos.z));
  }
});
