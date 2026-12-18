import assert from 'node:assert/strict';
import test from 'node:test';
import { createInitialMatchState } from '../engine';
import { getEffectiveMaxSpeed, performBallAction } from '../physics';
import { Mulberry32 } from '../prng';
import { computeFirstTouchRecoilZeroGC } from '../touchPhysics';
import { ActionType, DifficultyLevel, PlayerRole, TeamSide, TurfSurfacePreset } from '../types';
import {
  ACTIVE_CORE_ATTRIBUTES,
  ACTIVE_V1_SKILLS,
  CORE_ATTRIBUTE_LIST,
  GIFTED_SKILL_REGISTRY,
  GiftedSkillId,
  GiftedSkillTier,
  MAX_GIFTED_SKILL_SLOTS,
  MAX_PLATINUM_SKILLS,
  SKILL_REGISTRY,
  TOTAL_GIFTED_SKILLS,
  clampSkillRating,
  computeAccelMps2Envelope,
  computeEffectiveSpeedRatio,
  computeSkillTopSpeedMps,
  evaluatePassDispersionZeroGC,
  getGiftedSkillRankZeroGC,
  getOrCreateSkillsRuntime,
  getSkillSlot22,
  hydratePlayerSkills,
  isValidGiftedSkillLoadout,
  readLiveSkillsZeroGC,
  syncPlayerSkillsRuntimeZeroGC,
  triggerKnockOnSurgeZeroGC,
  validateAndSanitizeGiftedSkills,
} from './index';

test('Player_Skills_Core v1.1 registry defines 3 active v1 skills, 10 active v2 core attributes, and 27 total slots', () => {
  const entries = Object.values(SKILL_REGISTRY);
  assert.equal(entries.length, 27);
  assert.equal(ACTIVE_V1_SKILLS.length, 3);
  assert.equal(ACTIVE_CORE_ATTRIBUTES.length, 10);
  assert.equal(CORE_ATTRIBUTE_LIST.length, 10);

  const activeV1Count = entries.filter((e) => e.activeInV1).length;
  const reservedV1Count = entries.filter((e) => !e.activeInV1).length;
  const activeV2Count = entries.filter((e) => e.activeInV2).length;
  assert.equal(activeV1Count, 3);
  assert.equal(reservedV1Count, 24);
  assert.equal(activeV2Count, 10);

  assert.equal(clampSkillRating(-12, 75), 1);
  assert.equal(clampSkillRating(150, 75), 99);
  assert.equal(clampSkillRating(Number.NaN, 82), 82);

  const hydrated = hydratePlayerSkills({ speed: 94, finishing: 92, spatialIq: 90 }, PlayerRole.WG);
  assert.equal(hydrated.speed, 94);
  assert.equal(hydrated.finishing, 92);
  assert.equal(hydrated.spatialIq, 90);
  for (const attr of CORE_ATTRIBUTE_LIST) {
    const val = hydrated[attr.key];
    assert.ok(val >= 1 && val <= 99, `Expected ${attr.key} in [1..99], got ${val}`);
  }
});

test('Acceleration envelope stays strictly inside [5.75, 8.48] m/s^2 below turf traction cap', () => {
  for (let spd = 0; spd <= 1.0001; spd += 0.1) {
    for (let str = 0; str <= 1.0001; str += 0.2) {
      for (let acc = 0; acc <= 1.0001; acc += 0.25) {
        for (const h of [1.7, 1.82, 1.94]) {
          const accel = computeAccelMps2Envelope(spd, str, h, acc);
          assert.ok(
            accel >= 5.75 && accel <= 8.48,
            `Expected accel in [5.75, 8.48], got ${accel}`
          );
        }
      }
    }
  }
  const lowTop = computeSkillTopSpeedMps(1);
  const highTop = computeSkillTopSpeedMps(99);
  assert.ok(lowTop >= 12.27 && lowTop <= 12.66, `Unexpected low top speed ${lowTop}`);
  assert.ok(highTop >= 18.42 && highTop <= 19.02, `Unexpected high top speed ${highTop}`);
});

test('Zero-GC 22-slot SoA runtime syncs liveSkills without fatigue double-dipping', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  const p = state.players[9]; // Outfield player
  p.skills = hydratePlayerSkills({ speed: 90, strength: 84, passing: 88, giftedSkills: [] }, p.role);
  p.anaerobicBuffer = 1.0;
  p.matchStamina = 1.0;
  p.balance = 1.0;
  p.stamina = 100;
  p.isSprinting = true;
  syncPlayerSkillsRuntimeZeroGC(state);
  const freshMaxOffBall = getEffectiveMaxSpeed(p, false);

  p.anaerobicBuffer = 0.5;
  p.matchStamina = 0.72;
  p.balance = 0.85;

  const rt = syncPlayerSkillsRuntimeZeroGC(state);
  assert.equal(rt, getOrCreateSkillsRuntime(state));
  const slot = getSkillSlot22(p);
  const expectedRatio = computeEffectiveSpeedRatio(0.5, 0.72, 0.85);
  assert.ok(Math.abs(rt.effSpeedRatio[slot] - expectedRatio) < 1e-5);

  const live = readLiveSkillsZeroGC(p);
  const expectedTop = computeSkillTopSpeedMps(90) * expectedRatio;
  assert.ok(Math.abs(live.effTopSpeedMps - expectedTop) < 1e-4);

  // Anti-double-dipping: getEffectiveMaxSpeed multiplies effSpeedRatio strictly ONCE (never effSpeedRatio^2)
  const effMaxOffBall = getEffectiveMaxSpeed(p, false);
  const expectedScaledMax = freshMaxOffBall * expectedRatio;
  assert.ok(
    Math.abs(effMaxOffBall - expectedScaledMax) < 1e-4,
    `Expected ${expectedScaledMax}, got ${effMaxOffBall} (double-dipping check)`
  );
});

test('evaluatePassDispersionZeroGC is Mulberry32-deterministic and monotonic with Passing skill', () => {
  const rngA1 = new Mulberry32(0x1234abcd);
  const rngA2 = new Mulberry32(0x1234abcd);
  const err1 = evaluatePassDispersionZeroGC(88, 0.9, 0.95, 4.0, 0.2, rngA1);
  const err2 = evaluatePassDispersionZeroGC(88, 0.9, 0.95, 4.0, 0.2, rngA2);
  assert.equal(err1, err2);

  let sumAbsLow = 0;
  let sumAbsHigh = 0;
  const rngLow = new Mulberry32(777);
  const rngHigh = new Mulberry32(777);
  for (let i = 0; i < 200; i++) {
    sumAbsLow += Math.abs(evaluatePassDispersionZeroGC(25, 0.85, 0.9, 2.0, 0.5, rngLow));
    sumAbsHigh += Math.abs(evaluatePassDispersionZeroGC(95, 0.85, 0.9, 2.0, 0.5, rngHigh));
  }
  assert.ok(sumAbsHigh < sumAbsLow * 0.5, 'Elite passer must have <50% angular dispersion of low-skill passer');
});

test('20 Unique Gifted Skills registry enforces 4-tier curve, 2-slot archetype cap, and max 1 Platinum rule', () => {
  const allSkills = Object.values(GIFTED_SKILL_REGISTRY);
  assert.equal(allSkills.length, 20);
  assert.equal(TOTAL_GIFTED_SKILLS, 20);
  assert.equal(MAX_GIFTED_SKILL_SLOTS, 2);
  assert.equal(MAX_PLATINUM_SKILLS, 1);

  for (const desc of allSkills) {
    assert.ok(desc.name.length > 0);
    assert.ok(desc.platinumTitle.length > 0);
    assert.ok(desc.linkedAttributes.length >= 2);
    assert.ok(desc.tiers[GiftedSkillTier.BRONZE].summary.length > 0);
    assert.ok(desc.tiers[GiftedSkillTier.SILVER].summary.length > 0);
    assert.ok(desc.tiers[GiftedSkillTier.GOLD].summary.length > 0);
    assert.ok(desc.tiers[GiftedSkillTier.PLATINUM].summary.length > 0);
  }

  // Valid: 2 slots with 1 Platinum + 1 Gold
  assert.equal(
    isValidGiftedSkillLoadout([
      { id: GiftedSkillId.PHANTOM_GRAVITY, tier: GiftedSkillTier.PLATINUM },
      { id: GiftedSkillId.ANKLE_ASSASSIN, tier: GiftedSkillTier.GOLD },
    ]).valid,
    true
  );

  // Invalid: 3 slots exceeds 2-slot cap
  assert.equal(
    isValidGiftedSkillLoadout([
      { id: GiftedSkillId.PHANTOM_GRAVITY, tier: GiftedSkillTier.GOLD },
      { id: GiftedSkillId.ANKLE_ASSASSIN, tier: GiftedSkillTier.SILVER },
      { id: GiftedSkillId.VELVET_VACUUM, tier: GiftedSkillTier.BRONZE },
    ]).valid,
    false
  );

  // Invalid: 2 Platinum skills exceeds max-1-Platinum rule
  const twoPlats = [
    { id: GiftedSkillId.CHRONOS_VISION, tier: GiftedSkillTier.PLATINUM },
    { id: GiftedSkillId.PHANTOM_GRAVITY, tier: GiftedSkillTier.PLATINUM },
  ];
  assert.equal(isValidGiftedSkillLoadout(twoPlats).valid, false);

  // Sanitizer deterministically keeps 1st Platinum and demotes 2nd to Gold, truncating to <= 2 slots
  const sanitized = validateAndSanitizeGiftedSkills([
    ...twoPlats,
    { id: GiftedSkillId.NITROUS_CLEATS, tier: GiftedSkillTier.GOLD },
  ]);
  assert.equal(sanitized.length, 2);
  assert.equal(sanitized[0].tier, GiftedSkillTier.PLATINUM);
  assert.equal(sanitized[1].tier, GiftedSkillTier.GOLD);
  assert.equal(isValidGiftedSkillLoadout(sanitized).valid, true);

  // Invalid: duplicate skill IDs rejected and deduplicated
  const dup = [
    { id: GiftedSkillId.TITAN_ANCHOR, tier: GiftedSkillTier.GOLD },
    { id: GiftedSkillId.TITAN_ANCHOR, tier: GiftedSkillTier.SILVER },
  ];
  assert.equal(isValidGiftedSkillLoadout(dup).valid, false);
  assert.equal(validateAndSanitizeGiftedSkills(dup).length, 1);
});

test('All 22 HOME/AWAY 11v11 roster presets obey slot/Platinum caps and showcase all 20 Unique Gifted Skills', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  assert.equal(state.players.length, 22);

  const seenSkillIds = new Set<GiftedSkillId>();
  let totalPlats = 0;
  let totalGolds = 0;
  let zeroSkillCount = 0;
  let oneSkillCount = 0;
  let twoSkillCount = 0;

  for (const p of state.players) {
    const skills = p.skills;
    assert.ok(skills, `Missing skills on ${p.name}`);
    assert.ok(isValidGiftedSkillLoadout(skills.giftedSkills).valid, `Invalid loadout on ${p.name}`);
    assert.ok(skills.giftedSkills.length <= 2);
    if (skills.giftedSkills.length === 0) zeroSkillCount++;
    else if (skills.giftedSkills.length === 1) oneSkillCount++;
    else twoSkillCount++;

    let pPlats = 0;
    for (const g of skills.giftedSkills) {
      seenSkillIds.add(g.id);
      if (g.tier === GiftedSkillTier.PLATINUM) {
        pPlats++;
        totalPlats++;
      } else if (g.tier === GiftedSkillTier.GOLD) {
        totalGolds++;
      }
    }
    assert.ok(pPlats <= 1, `Player ${p.name} has ${pPlats} Platinums`);
    for (const attr of CORE_ATTRIBUTE_LIST) {
      const val = skills[attr.key];
      assert.ok(val >= 1 && val <= 99, `${p.name}.${attr.key} out of range: ${val}`);
    }
  }

  assert.equal(seenSkillIds.size, 20, `Expected all 20 unique gifted skills across 11v11 pitch, got ${seenSkillIds.size}`);
  assert.ok(totalPlats >= 1 && totalPlats <= 2, `Platinum skills must be strictly rare (1 or 2 total), got ${totalPlats}`);
  assert.ok(totalGolds <= 4, `Gold skills must remain rare (<= 4 total), got ${totalGolds}`);
  assert.ok(zeroSkillCount >= 3 && oneSkillCount >= 8 && twoSkillCount < 11, 'Not all players should carry 2 skills');
});

test('Gifted Skills materially affect live physics, touch absorption, shooting spin/velocity, GK reflex, and turnover surges', () => {
  const state = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  const p = state.players[9];

  // 1. Velvet Vacuum reduces first-touch recoil vs base profile
  p.skills = hydratePlayerSkills({ ballControl: 80, balance: 80, giftedSkills: [] }, p.role);
  syncPlayerSkillsRuntimeZeroGC(state);
  const baseTouchRes = computeFirstTouchRecoilZeroGC(state, p, state.ball, 0.9, 24.0, 24.0);
  const baseRecoilDist = baseTouchRes.recoilDist;
  const baseTrapDur = baseTouchRes.trapDur;

  p.skills = hydratePlayerSkills(
    {
      ballControl: 80,
      balance: 80,
      giftedSkills: [{ id: GiftedSkillId.VELVET_VACUUM, tier: GiftedSkillTier.PLATINUM }],
    },
    p.role
  );
  syncPlayerSkillsRuntimeZeroGC(state);
  const velvetTouchRes = computeFirstTouchRecoilZeroGC(state, p, state.ball, 0.9, 24.0, 24.0);
  assert.ok(
    velvetTouchRes.recoilDist < baseRecoilDist * 0.65 && velvetTouchRes.trapDur < baseTrapDur * 0.35,
    `Velvet Vacuum Platinum should dramatically cut recoil & trap duration (${velvetTouchRes.recoilDist}/${velvetTouchRes.trapDur} vs ${baseRecoilDist}/${baseTrapDur})`
  );
  assert.equal(readLiveSkillsZeroGC(p).trapAndDetonateActive, 1);

  // 2. Phantom Gravity Platinum boosts micro-dribble cadence & crossover velocity retention
  p.skills = hydratePlayerSkills(
    {
      agility: 84,
      balance: 84,
      ballControl: 84,
      giftedSkills: [{ id: GiftedSkillId.PHANTOM_GRAVITY, tier: GiftedSkillTier.PLATINUM }],
    },
    p.role
  );
  syncPlayerSkillsRuntimeZeroGC(state);
  const phantomLive = readLiveSkillsZeroGC(p);
  assert.ok(phantomLive.dribbleCadenceMult >= 1.65);
  assert.ok(phantomLive.crossoverVelRetention >= 0.98);
  assert.equal(getGiftedSkillRankZeroGC(phantomLive, GiftedSkillId.PHANTOM_GRAVITY), 4);

  // 3. Whip-Curve Maestro amplifies finesse shot Magnus sidespin RPM
  const shooter = state.players[8];
  shooter.pos.x = 30;
  shooter.pos.z = 8;
  shooter.facing = 0;
  shooter.balance = 1.0;
  shooter.stamina = 100;
  shooter.matchStamina = 1.0;

  shooter.skills = hydratePlayerSkills({ finishing: 82, passing: 82, giftedSkills: [] }, shooter.role);
  syncPlayerSkillsRuntimeZeroGC(state);
  state.ball.pos = { x: 30.4, y: 0.11, z: 8 };
  state.ball.ownerId = shooter.id;
  performBallAction(state, shooter, ActionType.FINESSE_SHOT, 1, -0.35, 0.72);
  const baseFinesseSpin = Math.abs(state.ball.spin.y);

  shooter.skills = hydratePlayerSkills(
    {
      finishing: 82,
      passing: 82,
      giftedSkills: [{ id: GiftedSkillId.WHIP_CURVE_MAESTRO, tier: GiftedSkillTier.PLATINUM }],
    },
    shooter.role
  );
  syncPlayerSkillsRuntimeZeroGC(state);
  state.ball.pos = { x: 30.4, y: 0.11, z: 8 };
  state.ball.ownerId = shooter.id;
  performBallAction(state, shooter, ActionType.FINESSE_SHOT, 1, -0.35, 0.72);
  const whipFinesseSpin = Math.abs(state.ball.spin.y);
  assert.ok(
    whipFinesseSpin > baseFinesseSpin * 1.35,
    `Whip-Curve Maestro should boost finesse spin (${whipFinesseSpin} vs ${baseFinesseSpin})`
  );

  // 4. Knuckleball Viper boosts long-range shot exit velocity and triggers low-spin knuckle drive
  shooter.pos.x = 24;
  shooter.pos.z = 0;
  shooter.skills = hydratePlayerSkills({ finishing: 82, passing: 82, giftedSkills: [] }, shooter.role);
  syncPlayerSkillsRuntimeZeroGC(state);
  state.ball.pos = { x: 24.4, y: 0.11, z: 0 };
  state.ball.ownerId = shooter.id;
  performBallAction(state, shooter, ActionType.SHOOT, 1, 0, 0.72);
  const baseShotSpd = Math.hypot(state.ball.vel.x, state.ball.vel.z);

  shooter.skills = hydratePlayerSkills(
    {
      finishing: 82,
      passing: 82,
      giftedSkills: [{ id: GiftedSkillId.KNUCKLEBALL_VIPER, tier: GiftedSkillTier.PLATINUM }],
    },
    shooter.role
  );
  syncPlayerSkillsRuntimeZeroGC(state);
  state.ball.pos = { x: 24.4, y: 0.11, z: 0 };
  state.ball.ownerId = shooter.id;
  performBallAction(state, shooter, ActionType.SHOOT, 1, 0, 0.72);
  const viperShotSpd = Math.hypot(state.ball.vel.x, state.ball.vel.z);
  assert.ok(
    viperShotSpd > baseShotSpd * 1.08,
    `Knuckleball Viper Platinum should boost shot exit speed (${viperShotSpd} vs ${baseShotSpd})`
  );
  assert.ok(
    Math.abs(state.ball.spin.y) < 3.0,
    `Knuckleball Viper Platinum should emit low-spin turbulent drive (spin.y=${state.ball.spin.y})`
  );

  // 5. Nitrous Cleats Platinum knock-on surge + Slipstream Panic defender freeze
  const rosterState = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
  const sprinter = rosterState.players.find(
    (pl) => pl.skills?.giftedSkills.some((g) => g.id === GiftedSkillId.NITROUS_CLEATS && g.tier === GiftedSkillTier.PLATINUM)
  )!;
  const nearbyDef = rosterState.players.find((pl) => pl.team !== sprinter.team && pl.role !== PlayerRole.GK)!;
  nearbyDef.pos.x = sprinter.pos.x + 1.5;
  nearbyDef.pos.z = sprinter.pos.z;
  syncPlayerSkillsRuntimeZeroGC(rosterState);
  const preSurgeSpeed = getEffectiveMaxSpeed(sprinter, true);
  triggerKnockOnSurgeZeroGC(rosterState, sprinter, 1.5);
  syncPlayerSkillsRuntimeZeroGC(rosterState);
  const postSurgeSpeed = getEffectiveMaxSpeed(sprinter, true);
  assert.ok(postSurgeSpeed > preSurgeSpeed * 1.08, 'Nitrous Cleats Platinum must activate knock-on speed surge');
  assert.ok(readLiveSkillsZeroGC(nearbyDef).defenderFreezeTimer >= 0.13, 'Sonic Detonation must inflict 140ms Slipstream Panic');

  // 6. Slingshot Transition triggers on possession turnover & Relentless Engine triggers counter-press
  const homeSling = rosterState.players.find(
    (pl) => pl.team === TeamSide.HOME && pl.skills?.giftedSkills.some((g) => g.id === GiftedSkillId.SLINGSHOT_TRANSITION)
  )!;
  const awayCarrier = rosterState.players.find((pl) => pl.team === TeamSide.AWAY && pl.role !== PlayerRole.GK)!;
  rosterState.ball.ownerId = awayCarrier.id;
  syncPlayerSkillsRuntimeZeroGC(rosterState, 0.016);
  rosterState.ball.ownerId = homeSling.id;
  syncPlayerSkillsRuntimeZeroGC(rosterState, 0.016);
  assert.ok(
    readLiveSkillsZeroGC(homeSling).postTurnoverSurgeTimer > 2.5,
    'Slingshot Transition must trigger 3s post-turnover sprint surge'
  );

  // 7. Aegis Reflex Gold GK has boosted reflex, reach, parry width & side-volley range
  const oblak = rosterState.players.find((pl) => pl.team === TeamSide.AWAY && pl.role === PlayerRole.GK)!;
  const oblakLive = readLiveSkillsZeroGC(oblak);
  assert.ok(oblakLive.gkReflexMult > 1.3);
  assert.ok(oblakLive.gkReachMult > 1.18);
  assert.ok(oblakLive.gkParryWideMult >= 1.25);
  assert.ok(oblakLive.gkSideVolleyRangeMult >= 1.1);
});
