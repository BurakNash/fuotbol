import { HALF_DURATION_SECONDS } from '../constants';
import { MatchEngineState, PlayerRole, PlayerState, TeamSide } from '../types';
import {
  computeAnticipationLatencyMult,
  computeBalanceStumbleRecoveryMult,
  computeBrakingSpikeMult,
  computeCrossoverVelRetention,
  computeDribbleRetention,
  computeEffectivePassingRatio,
  computeEffectiveSpeedRatio,
  computeEffectiveStrengthRatio,
  computeFinishingDispersionScale,
  computeFinishingExitVelMult,
  computeFirstTouchRecoilScale,
  computeHeadScanRateMult,
  computeLegacyStrengthFromSkill,
  computeMicroDribbleCadenceMult,
  computeOffsidePrecisionMeters,
  computePelvisWhipRateMult,
  computeSkillTopSpeedMps,
  computeSprintTauSec,
  normalizeSkillRating,
} from './curves';
import {
  computeGiftedStaticAttrBoostPct,
  GIFTED_SKILL_INDEX,
  GiftedSkillId,
  tierToRank,
  TOTAL_GIFTED_SKILLS,
} from './giftedSkills';
import { clampSkillRating, getSkillSlot22, hydratePlayerSkills } from './registry';
import { PlayerLiveSkills, PlayerSkillsProfile, PlayerSkillsRuntime } from './types';

const SKILLS_RUNTIME_MAP = new WeakMap<MatchEngineState, PlayerSkillsRuntime>();

function createZeroLiveSkillsObject(): PlayerLiveSkills {
  return {
    effSpeedRatio: 1.0,
    effStrengthRatio: 1.0,
    effPassingRatio: 1.0,
    effTopSpeedMps: 8.2,
    effStrengthScalar: 0.78,
    effPassPrecision: 0.75,
    sprintTauSec: 0.16,
    dribbleRetention: 0.98,

    effStrengthNorm: 0.75,
    effSpeedNorm: 0.75,
    effPassingNorm: 0.75,
    effAccelNorm: 0.75,
    effAgilityNorm: 0.75,
    effBallControlNorm: 0.75,
    effFinishingNorm: 0.75,
    effSpatialIqNorm: 0.75,
    effAnticipationNorm: 0.75,
    effBalanceNorm: 0.75,

    accelEnvelopeMult: 1.0,
    startupDelayMult: 1.0,
    splitStepPreload: 0,
    brakingSpikeMult: 1.0,
    pelvisWhipMult: 1.0,
    crossoverVelRetention: 0.85,
    comStabilityMult: 1.0,
    stumbleRecoveryMult: 1.0,
    staminaDrainMult: 1.0,
    fatigueImmunity: 0,
    topSpeedSurgeMult: 1.0,

    firstTouchRecoilMult: 1.0,
    dribbleCadenceMult: 1.0,
    tightChopRadiusMult: 1.0,
    trapAndDetonateActive: 0,

    shotExitVelMult: 1.0,
    shotDispersionMult: 1.0,
    magnusSpinMult: 1.0,
    knuckleWobbleGain: 0,
    offBalanceShotPenaltyMult: 1.0,
    backswingWindupMult: 1.0,
    boxComposureMult: 1.0,
    passDisguiseBonus: 0,
    passReverseMagnus: 0,
    pass4DThreading: 0,

    shieldKeepOutMult: 1.0,
    bargeDrainOpponent: 0,
    counterLeverageActive: 0,
    aerialJumpImpulseMult: 1.0,
    aerialPoiseMult: 1.0,
    headerPowerMult: 1.0,
    slideReachMult: 1.0,
    slideDragMult: 1.0,
    slideRecoveryMult: 1.0,
    standingPokePriority: 1.0,

    headScanRateMult: 1.0,
    headScanArcMult: 1.0,
    offsidePrecisionM: 0.55,
    blindspotDriftBonus: 0,
    looseBallReactionMult: 1.0,
    interceptConeMult: 1.0,
    interceptLungeMult: 1.0,
    aggroGravityMult: 1.0,
    pressResistMode: 0,
    gkReflexMult: 1.0,
    gkReachMult: 1.0,
    gkParryWideMult: 1.0,
    gkSideVolleyRangeMult: 1.0,

    giftedSkillMask: 0,
    giftedSkillRanks: new Uint8Array(TOTAL_GIFTED_SKILLS),

    knockOnSurgeTimer: 0,
    postTurnoverSurgeTimer: 0,
    counterPressTimer: 0,
    defenderFreezeTimer: 0,
  };
}

const _fallbackLiveScratch: PlayerLiveSkills = createZeroLiveSkillsObject();

/** O(1) Zero-GC check for a player's equipped rank (0 = none, 1 = Bronze .. 4 = Platinum). */
export function getGiftedSkillRankZeroGC(
  live: PlayerLiveSkills,
  skillId: GiftedSkillId
): number {
  const idx = GIFTED_SKILL_INDEX[skillId];
  return (live.giftedSkillMask & (1 << idx)) !== 0 ? live.giftedSkillRanks[idx] : 0;
}

/** Applies boosted rating with static Gifted Skill scaling clamped cleanly to [1..99]. */
function applyStaticBoost(base: number, boostPct: number): number {
  if (boostPct <= 0) return base;
  const scaled = Math.round(base * (1 + boostPct));
  return scaled > 99 ? 99 : scaled < 1 ? 1 : scaled;
}

interface StaticSkillProfileCache {
  mask: number;
  ranks: Uint8Array;
  bStr: number;
  bSpd: number;
  bPas: number;
  bAcc: number;
  bAgi: number;
  bCtl: number;
  bFin: number;
  bSiq: number;
  bAnt: number;
  bBal: number;
  nStr: number;
  nSpd: number;
  nPas: number;
  nAcc: number;
  nAgi: number;
  nCtl: number;
  nFin: number;
  nSiq: number;
  nAnt: number;
  nBal: number;
}

const _staticProfileCache = new WeakMap<PlayerSkillsProfile, StaticSkillProfileCache>();

function getStaticProfileCache(prof: PlayerSkillsProfile): StaticSkillProfileCache {
  let cached = _staticProfileCache.get(prof);
  if (cached) return cached;

  const gifted = prof.giftedSkills;
  let mask = 0;
  const ranks = new Uint8Array(TOTAL_GIFTED_SKILLS);
  if (gifted && gifted.length > 0) {
    for (let i = 0; i < gifted.length; i++) {
      const g = gifted[i];
      const idx = GIFTED_SKILL_INDEX[g.id];
      if (idx !== undefined) {
        mask |= 1 << idx;
        ranks[idx] = tierToRank(g.tier);
      }
    }
  }

  const hasGifted = mask !== 0;
  const bStr = hasGifted
    ? applyStaticBoost(prof.strength, computeGiftedStaticAttrBoostPct(gifted, 'strength'))
    : prof.strength;
  const bSpd = hasGifted
    ? applyStaticBoost(prof.speed, computeGiftedStaticAttrBoostPct(gifted, 'speed'))
    : prof.speed;
  const bPas = hasGifted
    ? applyStaticBoost(prof.passing, computeGiftedStaticAttrBoostPct(gifted, 'passing'))
    : prof.passing;
  const bAcc = hasGifted
    ? applyStaticBoost(prof.acceleration, computeGiftedStaticAttrBoostPct(gifted, 'acceleration'))
    : prof.acceleration;
  const bAgi = hasGifted
    ? applyStaticBoost(prof.agility, computeGiftedStaticAttrBoostPct(gifted, 'agility'))
    : prof.agility;
  const bCtl = hasGifted
    ? applyStaticBoost(prof.ballControl, computeGiftedStaticAttrBoostPct(gifted, 'ballControl'))
    : prof.ballControl;
  const bFin = hasGifted
    ? applyStaticBoost(prof.finishing, computeGiftedStaticAttrBoostPct(gifted, 'finishing'))
    : prof.finishing;
  const bSiq = hasGifted
    ? applyStaticBoost(prof.spatialIq, computeGiftedStaticAttrBoostPct(gifted, 'spatialIq'))
    : prof.spatialIq;
  const bAnt = hasGifted
    ? applyStaticBoost(prof.anticipation, computeGiftedStaticAttrBoostPct(gifted, 'anticipation'))
    : prof.anticipation;
  const bBal = hasGifted
    ? applyStaticBoost(prof.balance, computeGiftedStaticAttrBoostPct(gifted, 'balance'))
    : prof.balance;

  cached = {
    mask,
    ranks,
    bStr,
    bSpd,
    bPas,
    bAcc,
    bAgi,
    bCtl,
    bFin,
    bSiq,
    bAnt,
    bBal,
    nStr: (bStr - 1) / 98,
    nSpd: (bSpd - 1) / 98,
    nPas: (bPas - 1) / 98,
    nAcc: (bAcc - 1) / 98,
    nAgi: (bAgi - 1) / 98,
    nCtl: (bCtl - 1) / 98,
    nFin: (bFin - 1) / 98,
    nSiq: (bSiq - 1) / 98,
    nAnt: (bAnt - 1) / 98,
    nBal: (bBal - 1) / 98,
  };
  _staticProfileCache.set(prof, cached);
  return cached;
}

function populateLiveSkillsFromProfileZeroGC(
  target: PlayerLiveSkills,
  prof: PlayerSkillsProfile,
  anaerobicBuffer: number,
  matchStamina: number,
  balanceState: number,
  knockOnTimer: number,
  postTurnoverTimer: number,
  counterPressTimer: number,
  defenderFreezeTimer: number,
  isLateMatch70Plus: boolean
): void {
  const sc = getStaticProfileCache(prof);
  const mask = sc.mask;
  const srcRanks = sc.ranks;
  const ranks = target.giftedSkillRanks;
  if (target.giftedSkillMask !== mask) {
    target.giftedSkillMask = mask;
    ranks.set(srcRanks);
  } else if (mask !== 0) {
    for (let k = 0; k < TOTAL_GIFTED_SKILLS; k++) {
      if (ranks[k] !== srcRanks[k]) ranks[k] = srcRanks[k];
    }
  }

  // Individual Gifted Skill ranks (0..4) via direct O(1) typed array lookup
  const rPhantom = srcRanks[0];
  const rChronos = srcRanks[1];
  const rNitrous = srcRanks[2];
  const rVelvet = srcRanks[3];
  const rKnuckle = srcRanks[4];
  const rBloodhound = srcRanks[5];
  const rGhost = srcRanks[6];
  const rTitan = srcRanks[7];
  const rGyro = srcRanks[8];
  const rWhip = srcRanks[9];
  const rApex = srcRanks[10];
  const rGuillotine = srcRanks[11];
  const rMetronome = srcRanks[12];
  const rSky = srcRanks[13];
  const rRelentless = srcRanks[14];
  const rAnkle = srcRanks[15];
  const rSlingshot = srcRanks[16];
  const rIceVein = srcRanks[17];
  const rAegis = srcRanks[18];
  const rConductor = srcRanks[19];

  const bStr = sc.bStr;
  const bSpd = sc.bSpd;
  const bPas = sc.bPas;
  const bAcc = sc.bAcc;
  const bAgi = sc.bAgi;
  const bCtl = sc.bCtl;
  const bFin = sc.bFin;
  const bSiq = sc.bSiq;
  const bAnt = sc.bAnt;
  const bBal = sc.bBal;

  const nStr = sc.nStr;
  const nSpd = sc.nSpd;
  const nPas = sc.nPas;
  const nAcc = sc.nAcc;
  const nAgi = sc.nAgi;
  const nCtl = sc.nCtl;
  const nFin = sc.nFin;
  const nSiq = sc.nSiq;
  const nAnt = sc.nAnt;
  const nBal = sc.nBal;

  // Relentless Engine Platinum immune to fatigue posture/turn penalties
  const effMatchStamina = rRelentless >= 4 ? Math.max(matchStamina, 0.92) : matchStamina;
  const effSpdR = computeEffectiveSpeedRatio(anaerobicBuffer, effMatchStamina, balanceState);
  const effStrR = computeEffectiveStrengthRatio(effMatchStamina, balanceState);
  const effPasR = computeEffectivePassingRatio(effMatchStamina, balanceState);

  // Conditional dynamic surges
  let topSpeedSurge = 1.0;
  let accelSurge = 1.0;
  let passSurge = 1.0;
  let antSurge = 1.0;

  // Nitrous Cleats Gold/Platinum open-grass knock-on surge (+8% Gold, +10% Platinum)
  if (knockOnTimer > 0 && rNitrous >= 3) {
    topSpeedSurge *= rNitrous >= 4 ? 1.10 : 1.08;
  }

  // Slingshot Transition post-turnover surge (3.0s..3.5s)
  if (postTurnoverTimer > 0) {
    if (rSlingshot === 1) {
      topSpeedSurge *= 1.06;
      passSurge *= 1.06;
    } else if (rSlingshot === 2) {
      topSpeedSurge *= 1.10;
      passSurge *= 1.12;
    } else if (rSlingshot === 3) {
      topSpeedSurge *= 1.14;
      passSurge *= 1.18;
    } else if (rSlingshot >= 4) {
      topSpeedSurge *= 1.15;
      accelSurge *= 1.15;
      passSurge *= 1.20;
    } else {
      // Teammate receiving Warp Counter vertical runner boost
      topSpeedSurge *= 1.12;
      accelSurge *= 1.12;
    }
  }

  // Relentless Engine Silver+ post-loss 4s counter-press surge & Platinum >70m Perpetual Reactor
  if (counterPressTimer > 0 && rRelentless >= 2) {
    accelSurge *= 1.10;
    antSurge *= 1.10;
  }
  if (isLateMatch70Plus && rRelentless >= 4) {
    topSpeedSurge *= 1.10;
    accelSurge *= 1.10;
  }

  target.effSpeedRatio = effSpdR;
  target.effStrengthRatio = effStrR;
  target.effPassingRatio = effPasR;
  target.effTopSpeedMps = computeSkillTopSpeedMps(bSpd) * effSpdR;
  target.effStrengthScalar = computeLegacyStrengthFromSkill(bStr) * effStrR;
  target.effPassPrecision = Math.min(1.15, nPas * effPasR * passSurge);

  // Sprint tau driven by Acceleration + Nitrous Cleats startup delay reduction
  const baseTau = computeSprintTauSec(bAcc);
  const startupMult =
    rNitrous >= 4 ? 0.50 : rNitrous === 3 ? 0.68 : rNitrous === 2 ? 0.78 : rNitrous === 1 ? 0.85 : 1.0;
  target.sprintTauSec = Math.max(0.06, baseTau * startupMult);
  target.dribbleRetention = computeDribbleRetention(bSpd, bCtl);

  target.effStrengthNorm = nStr * effStrR;
  target.effSpeedNorm = nSpd * effSpdR;
  target.effPassingNorm = Math.min(1.2, nPas * effPasR * passSurge);
  target.effAccelNorm = Math.min(1.25, nAcc * effSpdR * accelSurge);
  target.effAgilityNorm = nAgi * (0.85 + 0.15 * effSpdR);
  target.effBallControlNorm = nCtl * (0.86 + 0.14 * effPasR);
  target.effFinishingNorm = nFin * (0.86 + 0.14 * effPasR);
  target.effSpatialIqNorm = nSiq;
  target.effAnticipationNorm = Math.min(1.25, nAnt * antSurge);
  target.effBalanceNorm = nBal;

  // Biomechanics & Fatigue Modifiers
  target.accelEnvelopeMult = accelSurge * (rNitrous >= 4 ? 1.14 : rNitrous === 3 ? 1.10 : rNitrous === 2 ? 1.06 : rNitrous === 1 ? 1.03 : 1.0);
  target.startupDelayMult = startupMult;
  target.splitStepPreload = rNitrous >= 2 || rBloodhound >= 2 || rAegis >= 1 ? 1 : 0;
  target.brakingSpikeMult =
    computeBrakingSpikeMult(target.effAgilityNorm) *
    (rAnkle >= 4 ? 1.24 : rAnkle === 3 ? 1.18 : rAnkle === 2 ? 1.12 : rAnkle === 1 ? 1.05 : 1.0);
  target.pelvisWhipMult =
    computePelvisWhipRateMult(target.effAgilityNorm) *
    (rPhantom >= 3 ? 1.14 : rPhantom >= 2 ? 1.08 : 1.0) *
    (rAnkle >= 3 ? 1.15 : rAnkle >= 2 ? 1.08 : 1.0);

  // Crossover velocity retention (Gold+ Phantom Gravity = near-zero loss on 60 deg cuts!)
  let crossRet = computeCrossoverVelRetention(target.effAgilityNorm);
  if (rPhantom >= 4) crossRet = 0.99;
  else if (rPhantom === 3) crossRet = Math.max(crossRet, 0.97);
  else if (rPhantom === 2) crossRet = Math.max(crossRet, 0.91);
  if (rAnkle >= 3) crossRet = Math.max(crossRet, 0.94);
  target.crossoverVelRetention = crossRet;

  target.comStabilityMult =
    (0.84 + 0.34 * nBal) *
    (rPhantom >= 4 ? 1.28 : rPhantom === 3 ? 1.18 : rPhantom >= 1 ? 1.08 : 1.0) *
    (rTitan >= 3 ? 1.22 : rTitan >= 2 ? 1.12 : rTitan === 1 ? 1.06 : 1.0);
  target.stumbleRecoveryMult =
    computeBalanceStumbleRecoveryMult(nBal) *
    (rPhantom >= 4 ? 1.48 : rPhantom === 3 ? 1.32 : rPhantom >= 1 ? 1.20 : 1.0);
  target.staminaDrainMult =
    rRelentless >= 4 ? 0.38 : rRelentless === 3 ? 0.50 : rRelentless === 2 ? 0.70 : rRelentless === 1 ? 0.85 : 1.0;
  target.fatigueImmunity = rRelentless >= 4 ? 2 : rRelentless >= 3 ? 1 : 0;
  target.topSpeedSurgeMult = topSpeedSurge > 1.16 ? 1.16 : topSpeedSurge;

  // Ball Contact, Touch & Dribbling Modifiers
  let recoilMult = computeFirstTouchRecoilScale(nCtl);
  if (rVelvet === 1) recoilMult *= 0.75;
  else if (rVelvet === 2) recoilMult *= 0.58;
  else if (rVelvet === 3) recoilMult *= 0.38;
  else if (rVelvet >= 4) recoilMult *= 0.22;
  target.firstTouchRecoilMult = recoilMult;

  let cadenceMult = computeMicroDribbleCadenceMult(nCtl);
  if (rPhantom >= 4) cadenceMult = Math.max(cadenceMult * 1.38, 1.68); // 4-touch/s micro-dribble cadence
  else if (rPhantom === 3) cadenceMult *= 1.22;
  else if (rPhantom === 2) cadenceMult *= 1.12;
  if (rMetronome >= 4) cadenceMult *= 1.18;
  target.dribbleCadenceMult = cadenceMult;

  target.tightChopRadiusMult =
    (1.12 - nCtl * 0.28) *
    (rPhantom >= 4 ? 0.65 : rPhantom === 3 ? 0.76 : rPhantom === 2 ? 0.86 : 1.0) *
    (rAnkle >= 3 ? 0.82 : rAnkle === 2 ? 0.90 : 1.0);
  target.trapAndDetonateActive = rVelvet >= 4 ? 1 : 0;

  // Shooting, Passing & Aerodynamics Modifiers
  let exitVel = computeFinishingExitVelMult(nFin);
  if (rKnuckle === 1) exitVel *= 1.05;
  else if (rKnuckle === 2) exitVel *= 1.08;
  else if (rKnuckle === 3) exitVel *= 1.12;
  else if (rKnuckle >= 4) exitVel *= 1.16;
  target.shotExitVelMult = exitVel;

  let shotDisp = computeFinishingDispersionScale(nFin);
  if (rIceVein === 1) shotDisp *= 0.86;
  else if (rIceVein === 2) shotDisp *= 0.74;
  else if (rIceVein === 3) shotDisp *= 0.60;
  else if (rIceVein >= 4) shotDisp *= 0.48;
  target.shotDispersionMult = shotDisp;

  let magnusMult = 0.88 + 0.24 * Math.max(nPas, nFin);
  if (rWhip === 1) magnusMult *= 1.12;
  else if (rWhip === 2) magnusMult *= 1.22;
  else if (rWhip === 3) magnusMult *= 1.35;
  else if (rWhip >= 4) magnusMult *= 1.50;
  target.magnusSpinMult = magnusMult;

  target.knuckleWobbleGain =
    rKnuckle >= 4 ? 1.85 : rKnuckle === 3 ? 1.35 : rKnuckle === 2 ? 0.75 : rKnuckle === 1 ? 0.25 : 0;
  target.offBalanceShotPenaltyMult =
    rGyro >= 4 ? 0.08 : rGyro === 3 ? 0.25 : rGyro === 2 ? 0.50 : rGyro === 1 ? 0.75 : 1.0;
  target.backswingWindupMult =
    (rKnuckle >= 3 ? 0.75 : 1.0) * (rGyro >= 4 ? 0.62 : rGyro >= 3 ? 0.78 : 1.0);
  target.boxComposureMult =
    rIceVein >= 4 ? 1.50 : rIceVein === 3 ? 1.35 : rIceVein === 2 ? 1.20 : rIceVein === 1 ? 1.10 : 1.0;
  target.passDisguiseBonus =
    (rChronos >= 2 ? 0.35 + rChronos * 0.12 : 0) + (rMetronome >= 3 ? 0.22 : 0);
  target.passReverseMagnus = rChronos >= 3 ? (rChronos >= 4 ? 1.35 : 1.0) : 0;
  target.pass4DThreading = rChronos >= 4 ? 1 : 0;

  // Shielding, Aerial & Tackling Modifiers
  target.shieldKeepOutMult =
    (0.92 + 0.18 * nStr) *
    (rTitan >= 4 ? 1.32 : rTitan === 3 ? 1.24 : rTitan === 2 ? 1.15 : rTitan === 1 ? 1.07 : 1.0);
  target.bargeDrainOpponent = rTitan >= 4 ? 1.45 : rTitan >= 3 ? 1.0 : 0;
  target.counterLeverageActive = rTitan >= 4 ? 1 : 0;

  target.aerialJumpImpulseMult =
    (0.94 + 0.12 * nBal) *
    (rSky >= 4 ? 1.22 : rSky === 3 ? 1.16 : rSky === 2 ? 1.11 : rSky === 1 ? 1.08 : 1.0);
  target.aerialPoiseMult =
    (0.85 + 0.30 * nBal) *
    (rSky >= 4 ? 1.55 : rSky === 3 ? 1.38 : rSky === 2 ? 1.22 : rSky === 1 ? 1.10 : 1.0);
  target.headerPowerMult =
    (0.90 + 0.20 * nFin) *
    (rSky >= 4 ? 1.32 : rSky === 3 ? 1.25 : rSky === 2 ? 1.14 : rSky === 1 ? 1.06 : 1.0);

  target.slideReachMult =
    (0.94 + 0.12 * nAnt) *
    (rGuillotine >= 4 ? 1.28 : rGuillotine === 3 ? 1.20 : rGuillotine === 2 ? 1.12 : rGuillotine === 1 ? 1.05 : 1.0);
  target.slideDragMult =
    rGuillotine >= 4 ? 0.68 : rGuillotine === 3 ? 0.76 : rGuillotine === 2 ? 0.84 : 1.0;
  target.slideRecoveryMult =
    rGuillotine >= 4 ? 2.40 : rGuillotine === 3 ? 1.65 : rGuillotine === 2 ? 1.25 : 1.0;
  target.standingPokePriority =
    (0.92 + 0.16 * nAnt) *
    (rGuillotine >= 4 ? 1.30 : rGuillotine === 3 ? 1.22 : rGuillotine === 2 ? 1.14 : rGuillotine === 1 ? 1.08 : 1.0);

  // AI Vision, Anticipation, Gravity & GK Modifiers
  target.headScanRateMult =
    computeHeadScanRateMult(nSiq) *
    (rMetronome >= 4 ? 1.48 : rMetronome >= 2 ? 1.40 : 1.0) *
    (rConductor >= 2 ? 1.18 : 1.0);
  target.headScanArcMult =
    (0.90 + 0.20 * nSiq) *
    (rChronos >= 4 ? 1.32 : rChronos === 3 ? 1.24 : rChronos >= 1 ? 1.15 : 1.0);

  let offsidePrec = computeOffsidePrecisionMeters(nSiq);
  if (rGhost === 1) offsidePrec *= 0.78;
  else if (rGhost === 2) offsidePrec *= 0.62;
  else if (rGhost === 3) offsidePrec *= 0.45;
  else if (rGhost >= 4) offsidePrec *= 0.30;
  target.offsidePrecisionM = offsidePrec;
  target.blindspotDriftBonus = rGhost >= 4 ? 1.0 : rGhost === 3 ? 0.72 : rGhost === 2 ? 0.45 : rGhost === 1 ? 0.20 : 0;

  let reactionLat = computeAnticipationLatencyMult(target.effAnticipationNorm);
  if (rBloodhound === 1) reactionLat *= 0.86;
  else if (rBloodhound === 2) reactionLat *= 0.74;
  else if (rBloodhound === 3) reactionLat *= 0.62;
  else if (rBloodhound >= 4) reactionLat *= 0.48;
  target.looseBallReactionMult = reactionLat;

  target.interceptConeMult =
    (0.90 + 0.20 * target.effAnticipationNorm) *
    (rApex >= 4 ? 1.34 : rApex === 3 ? 1.24 : rApex === 2 ? 1.16 : rApex === 1 ? 1.10 : 1.0);
  target.interceptLungeMult =
    (0.92 + 0.16 * nAgi) *
    (rApex >= 4 ? 1.32 : rApex === 3 ? 1.24 : rApex === 2 ? 1.12 : rApex === 1 ? 1.05 : 1.0);

  target.aggroGravityMult =
    rConductor >= 4 ? 1.65 : rConductor === 3 ? 1.50 : rConductor === 2 ? 1.25 : rConductor === 1 ? 1.12 : 1.0;
  target.pressResistMode = rMetronome;

  target.gkReflexMult =
    (0.84 + 0.34 * target.effAnticipationNorm) *
    (rAegis >= 4 ? 1.38 : rAegis === 3 ? 1.24 : rAegis === 2 ? 1.14 : rAegis === 1 ? 1.07 : 1.0);
  target.gkReachMult =
    (0.92 + 0.16 * nAgi) *
    (rAegis >= 4 ? 1.24 : rAegis === 3 ? 1.16 : rAegis === 2 ? 1.10 : rAegis === 1 ? 1.04 : 1.0);
  target.gkParryWideMult =
    rAegis >= 4 ? 1.42 : rAegis === 3 ? 1.28 : rAegis === 2 ? 1.18 : 1.0;
  target.gkSideVolleyRangeMult =
    rAegis >= 4 ? 1.26 : rAegis === 3 ? 1.12 : 1.0;

  target.knockOnSurgeTimer = knockOnTimer;
  target.postTurnoverSurgeTimer = postTurnoverTimer;
  target.counterPressTimer = counterPressTimer;
  target.defenderFreezeTimer = defenderFreezeTimer;
}

export function createInitialLiveSkills(
  speedRating: number,
  strengthRating: number,
  passingRating: number,
  profile?: PlayerSkillsProfile
): PlayerLiveSkills {
  const live = createZeroLiveSkillsObject();
  const prof =
    profile ??
    hydratePlayerSkills(
      {
        speed: clampSkillRating(speedRating, 75),
        strength: clampSkillRating(strengthRating, 75),
        passing: clampSkillRating(passingRating, 75),
      },
      PlayerRole.CM
    );
  populateLiveSkillsFromProfileZeroGC(live, prof, 1.0, 1.0, 1.0, 0, 0, 0, 0, false);
  return live;
}

function allocateSkillsRuntime(): PlayerSkillsRuntime {
  return {
    capacity: 22,
    baseSpeed: new Uint8Array(22),
    baseStrength: new Uint8Array(22),
    basePassing: new Uint8Array(22),
    baseAcceleration: new Uint8Array(22),
    baseAgility: new Uint8Array(22),
    baseBallControl: new Uint8Array(22),
    baseFinishing: new Uint8Array(22),
    baseSpatialIq: new Uint8Array(22),
    baseAnticipation: new Uint8Array(22),
    baseBalance: new Uint8Array(22),

    normSpeed: new Float32Array(22),
    normStrength: new Float32Array(22),
    normPassing: new Float32Array(22),
    normAcceleration: new Float32Array(22),
    normAgility: new Float32Array(22),
    normBallControl: new Float32Array(22),
    normFinishing: new Float32Array(22),
    normSpatialIq: new Float32Array(22),
    normAnticipation: new Float32Array(22),
    normBalance: new Float32Array(22),

    effSpeedRatio: new Float32Array(22),
    effStrengthRatio: new Float32Array(22),
    effPassingRatio: new Float32Array(22),
    effTopSpeedMps: new Float32Array(22),
    effStrengthScalar: new Float32Array(22),
    effPassPrecision: new Float32Array(22),

    giftedSkillMask: new Uint32Array(22),
    giftedSkillRanks: new Uint8Array(22 * TOTAL_GIFTED_SKILLS),

    knockOnSurgeTimer: new Float32Array(22),
    postTurnoverSurgeTimer: new Float32Array(22),
    counterPressTimer: new Float32Array(22),
    defenderFreezeTimer: new Float32Array(22),

    lastPossessionTeam: -1,
    reservedFutureSlots: new Uint8Array(22 * 24),
    initialized: false,
  };
}

/** Triggers Nitrous Cleats open-grass knock-on surge (+8..10% top-speed ceiling) and Slipstream Panic. */
export function triggerKnockOnSurgeZeroGC(
  state: MatchEngineState,
  carrier: PlayerState,
  durationSec = 1.6
): void {
  const rt = getOrCreateSkillsRuntime(state);
  const slot = getSkillSlot22(carrier);
  const live = readLiveSkillsZeroGC(carrier);
  const nitrousRank = getGiftedSkillRankZeroGC(live, GiftedSkillId.NITROUS_CLEATS);
  if (nitrousRank >= 3) {
    rt.knockOnSurgeTimer[slot] = Math.max(rt.knockOnSurgeTimer[slot], durationSec);
    live.knockOnSurgeTimer = rt.knockOnSurgeTimer[slot];
  }
  // Platinum Sonic Detonation: 140ms Slipstream Panic turn delay on adjacent defenders
  if (nitrousRank >= 4) {
    for (let i = 0; i < state.players.length; i++) {
      const opp = state.players[i];
      if (opp.team === carrier.team) continue;
      const dx = opp.pos.x - carrier.pos.x;
      const dz = opp.pos.z - carrier.pos.z;
      if (dx * dx + dz * dz <= 3.2 * 3.2) {
        const oppSlot = getSkillSlot22(opp);
        rt.defenderFreezeTimer[oppSlot] = Math.max(rt.defenderFreezeTimer[oppSlot], 0.14);
        if (opp.liveSkills) opp.liveSkills.defenderFreezeTimer = rt.defenderFreezeTimer[oppSlot];
      }
    }
  }
}

/** Inflicts a brief weight-shift freeze (e.g. 180ms Phantom Gravity / Ankle Assassin feint) on a defender. */
export function triggerDefenderWeightShiftFreezeZeroGC(
  state: MatchEngineState,
  defender: PlayerState,
  durationSec: number
): void {
  const rt = getOrCreateSkillsRuntime(state);
  const slot = getSkillSlot22(defender);
  rt.defenderFreezeTimer[slot] = Math.max(rt.defenderFreezeTimer[slot], durationSec);
  if (defender.liveSkills) {
    defender.liveSkills.defenderFreezeTimer = rt.defenderFreezeTimer[slot];
  }
}

interface SkillsDirtyTracker {
  profRefs: (PlayerSkillsProfile | null)[];
  lastAnaerobic: Float32Array;
  lastMatchStam: Float32Array;
  lastBalance: Float32Array;
  lastTimerMask: Uint8Array;
  lastLate70: Uint8Array;
  syncTick: number;
}

const SKILLS_DIRTY_MAP = new WeakMap<PlayerSkillsRuntime, SkillsDirtyTracker>();

function getDirtyTracker(rt: PlayerSkillsRuntime): SkillsDirtyTracker {
  let tr = SKILLS_DIRTY_MAP.get(rt);
  if (!tr) {
    tr = {
      profRefs: new Array<PlayerSkillsProfile | null>(22).fill(null),
      lastAnaerobic: new Float32Array(22).fill(-1),
      lastMatchStam: new Float32Array(22).fill(-1),
      lastBalance: new Float32Array(22).fill(-1),
      lastTimerMask: new Uint8Array(22).fill(255),
      lastLate70: new Uint8Array(22).fill(255),
      syncTick: 0,
    };
    SKILLS_DIRTY_MAP.set(rt, tr);
  }
  return tr;
}

/**
 * Zero-GC per-tick synchronization of 22-slot SoA buffers + in-place PlayerState.liveSkills mirror.
 */
export function syncPlayerSkillsRuntimeZeroGC(
  state: MatchEngineState,
  dt = 0
): PlayerSkillsRuntime {
  let rt = SKILLS_RUNTIME_MAP.get(state);
  if (!rt) {
    rt = allocateSkillsRuntime();
    SKILLS_RUNTIME_MAP.set(state, rt);
  }
  const tr = getDirtyTracker(rt);
  const tickNow = tr.syncTick;
  tr.syncTick = (tickNow + 1) | 0;

  const players = state.players;

  // Detect possession turnover for Slingshot Transition & Relentless Engine counter-press triggers
  let currentPossTeam = -1;
  let ownerPlayer: PlayerState | null = null;
  if (state.ball.ownerId !== null) {
    for (let i = 0; i < players.length; i++) {
      if (players[i].id === state.ball.ownerId) {
        ownerPlayer = players[i];
        currentPossTeam = ownerPlayer.team === TeamSide.HOME ? 0 : 1;
        break;
      }
    }
  }

  let turnoverTriggered = false;
  if (
    currentPossTeam !== -1 &&
    rt.lastPossessionTeam !== -1 &&
    currentPossTeam !== rt.lastPossessionTeam
  ) {
    turnoverTriggered = true;
    const winningTeam = currentPossTeam === 0 ? TeamSide.HOME : TeamSide.AWAY;
    const losingTeam = rt.lastPossessionTeam === 0 ? TeamSide.HOME : TeamSide.AWAY;
    let warpCarrier: PlayerState | null = null;

    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      const slot = getSkillSlot22(p);
      const baseOff = slot * TOTAL_GIFTED_SKILLS;
      if (p.team === winningTeam) {
        const slingRank = rt.giftedSkillRanks[baseOff + GIFTED_SKILL_INDEX[GiftedSkillId.SLINGSHOT_TRANSITION]];
        if (slingRank >= 1) {
          rt.postTurnoverSurgeTimer[slot] = slingRank >= 4 ? 3.5 : 3.0;
          if (slingRank >= 4 && (ownerPlayer === p || !warpCarrier)) {
            warpCarrier = p;
          }
        }
      } else if (p.team === losingTeam) {
        const relRank = rt.giftedSkillRanks[baseOff + GIFTED_SKILL_INDEX[GiftedSkillId.RELENTLESS_ENGINE]];
        if (relRank >= 2) {
          rt.counterPressTimer[slot] = 4.0;
        }
      }
    }

    // Platinum Warp Counter: also grants 3.5s surge to nearest vertical runner ahead of carrier
    if (warpCarrier) {
      const attackDir = warpCarrier.team === TeamSide.HOME ? 1 : -1;
      let bestMateSlot = -1;
      let bestDistSq = 35 * 35;
      for (let i = 0; i < players.length; i++) {
        const mate = players[i];
        if (mate.team !== warpCarrier.team || mate.id === warpCarrier.id || mate.role === PlayerRole.GK) continue;
        const ahead = (mate.pos.x - warpCarrier.pos.x) * attackDir;
        if (ahead < -2.0) continue;
        const dx = mate.pos.x - warpCarrier.pos.x;
        const dz = mate.pos.z - warpCarrier.pos.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestMateSlot = getSkillSlot22(mate);
        }
      }
      if (bestMateSlot >= 0) {
        rt.postTurnoverSurgeTimer[bestMateSlot] = Math.max(rt.postTurnoverSurgeTimer[bestMateSlot], 3.5);
      }
    }
  }
  if (currentPossTeam !== -1) {
    rt.lastPossessionTeam = currentPossTeam;
  }

  // Late-match 70th+ minute check (2nd half, >= 25/45 of half duration)
  const isLateMatch70Plus =
    state.stats.half === 2 &&
    state.stats.halfClockSeconds >= HALF_DURATION_SECONDS * (25 / 45);
  const late70Bit = isLateMatch70Plus ? 1 : 0;

  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    const slot = getSkillSlot22(p);

    if (dt > 0) {
      if (rt.knockOnSurgeTimer[slot] > 0) rt.knockOnSurgeTimer[slot] = Math.max(0, rt.knockOnSurgeTimer[slot] - dt);
      if (rt.postTurnoverSurgeTimer[slot] > 0) rt.postTurnoverSurgeTimer[slot] = Math.max(0, rt.postTurnoverSurgeTimer[slot] - dt);
      if (rt.counterPressTimer[slot] > 0) rt.counterPressTimer[slot] = Math.max(0, rt.counterPressTimer[slot] - dt);
      if (rt.defenderFreezeTimer[slot] > 0) rt.defenderFreezeTimer[slot] = Math.max(0, rt.defenderFreezeTimer[slot] - dt);
    }

    let prof = p.skills;
    if (!prof || typeof prof.acceleration !== 'number') {
      prof = hydratePlayerSkills(
        {
          speed: prof ? prof.speed : Math.round(((p.baseSpeed - 2.92) / 1.46) * 98 + 1),
          strength: prof ? prof.strength : Math.round(((p.strength - 0.55) / 0.44) * 98 + 1),
          passing: prof ? prof.passing : Math.round(((p.passPower - 0.70) / 0.29) * 98 + 1),
          giftedSkills: prof?.giftedSkills,
        },
        p.role
      );
      p.skills = prof;
    }

    let freshLiveCreated = false;
    if (!p.liveSkills || !p.liveSkills.giftedSkillRanks) {
      p.liveSkills = createInitialLiveSkills(prof.speed, prof.strength, prof.passing, prof);
      freshLiveCreated = true;
    }
    const live = p.liveSkills;

    const kT = rt.knockOnSurgeTimer[slot];
    const pT = rt.postTurnoverSurgeTimer[slot];
    const cT = rt.counterPressTimer[slot];
    const dT = rt.defenderFreezeTimer[slot];
    const timerMask =
      (kT > 0 ? 1 : 0) |
      (pT > 0 ? 2 : 0) |
      (cT > 0 ? 4 : 0) |
      (dT > 0 ? 8 : 0);
    const profChanged = tr.profRefs[slot] !== prof;
    const needFullPopulate =
      dt === 0 ||
      !rt.initialized ||
      freshLiveCreated ||
      turnoverTriggered ||
      profChanged ||
      tr.lastTimerMask[slot] !== timerMask ||
      tr.lastLate70[slot] !== late70Bit ||
      ((tickNow + slot) & 7) === 0 ||
      Math.abs(p.anaerobicBuffer - tr.lastAnaerobic[slot]) > 0.006 ||
      Math.abs(p.matchStamina - tr.lastMatchStam[slot]) > 0.004 ||
      Math.abs(p.balance - tr.lastBalance[slot]) > 0.006;

    if (!needFullPopulate) {
      live.knockOnSurgeTimer = kT;
      live.postTurnoverSurgeTimer = pT;
      live.counterPressTimer = cT;
      live.defenderFreezeTimer = dT;
      continue;
    }

    populateLiveSkillsFromProfileZeroGC(
      live,
      prof,
      p.anaerobicBuffer,
      p.matchStamina,
      p.balance,
      kT,
      pT,
      cT,
      dT,
      isLateMatch70Plus
    );

    tr.lastAnaerobic[slot] = p.anaerobicBuffer;
    tr.lastMatchStam[slot] = p.matchStamina;
    tr.lastBalance[slot] = p.balance;
    tr.lastTimerMask[slot] = timerMask;
    tr.lastLate70[slot] = late70Bit;

    if (profChanged || !rt.initialized) {
      tr.profRefs[slot] = prof;
      rt.baseSpeed[slot] = prof.speed;
      rt.baseStrength[slot] = prof.strength;
      rt.basePassing[slot] = prof.passing;
      rt.baseAcceleration[slot] = prof.acceleration;
      rt.baseAgility[slot] = prof.agility;
      rt.baseBallControl[slot] = prof.ballControl;
      rt.baseFinishing[slot] = prof.finishing;
      rt.baseSpatialIq[slot] = prof.spatialIq;
      rt.baseAnticipation[slot] = prof.anticipation;
      rt.baseBalance[slot] = prof.balance;

      rt.giftedSkillMask[slot] = live.giftedSkillMask;
      const baseOff = slot * TOTAL_GIFTED_SKILLS;
      for (let k = 0; k < TOTAL_GIFTED_SKILLS; k++) {
        rt.giftedSkillRanks[baseOff + k] = live.giftedSkillRanks[k];
      }
    }

    rt.normSpeed[slot] = live.effSpeedNorm;
    rt.normStrength[slot] = live.effStrengthNorm;
    rt.normPassing[slot] = live.effPassingNorm;
    rt.normAcceleration[slot] = live.effAccelNorm;
    rt.normAgility[slot] = live.effAgilityNorm;
    rt.normBallControl[slot] = live.effBallControlNorm;
    rt.normFinishing[slot] = live.effFinishingNorm;
    rt.normSpatialIq[slot] = live.effSpatialIqNorm;
    rt.normAnticipation[slot] = live.effAnticipationNorm;
    rt.normBalance[slot] = live.effBalanceNorm;

    rt.effSpeedRatio[slot] = live.effSpeedRatio;
    rt.effStrengthRatio[slot] = live.effStrengthRatio;
    rt.effPassingRatio[slot] = live.effPassingRatio;
    rt.effTopSpeedMps[slot] = live.effTopSpeedMps;
    rt.effStrengthScalar[slot] = live.effStrengthScalar;
    rt.effPassPrecision[slot] = live.effPassPrecision;
  }

  rt.initialized = true;
  return rt;
}

/**
 * Cold-Start Hydration: retrieves WeakMap SoA runtime and immediately hydrates
 * all 22 slots if newly created so tick-0 HUD & AI never observe zeroed buffers.
 */
export function getOrCreateSkillsRuntime(state: MatchEngineState): PlayerSkillsRuntime {
  let rt = SKILLS_RUNTIME_MAP.get(state);
  if (!rt || !rt.initialized) {
    rt = syncPlayerSkillsRuntimeZeroGC(state, 0);
  }
  return rt;
}

/**
 * Zero-GC leaf reader for biomechanics.ts / physics.ts / engine.ts / ai/*.ts.
 */
export function readLiveSkillsZeroGC(
  player: PlayerState,
  out?: PlayerLiveSkills
): PlayerLiveSkills {
  if (player.liveSkills && player.liveSkills.giftedSkillRanks) {
    return player.liveSkills;
  }
  const target = out ?? _fallbackLiveScratch;
  const prof =
    player.skills && typeof player.skills.acceleration === 'number'
      ? player.skills
      : hydratePlayerSkills(
          {
            speed: player.skills
              ? player.skills.speed
              : clampSkillRating(((player.baseSpeed - 2.92) / 1.46) * 98 + 1, 75),
            strength: player.skills
              ? player.skills.strength
              : clampSkillRating(((player.strength - 0.55) / 0.44) * 98 + 1, 75),
            passing: player.skills
              ? player.skills.passing
              : clampSkillRating(((player.passPower - 0.70) / 0.29) * 98 + 1, 75),
            giftedSkills: player.skills?.giftedSkills,
          },
          player.role
        );

  populateLiveSkillsFromProfileZeroGC(
    target,
    prof,
    player.anaerobicBuffer,
    player.matchStamina,
    player.balance,
    0,
    0,
    0,
    0,
    false
  );
  return target;
}

/**
 * Computes normalized [0..1] explosive open-space sprint-dribbling skill factor (Zero-GC),
 * powered by Ball Control, Agility, Acceleration, Speed, Balance, and Phantom Gravity / Nitrous Cleats / Ankle Assassin.
 */
export function computeExplosiveDribbleSkill01(player: PlayerState): number {
  const explicitDribbling = player.skills?.dribbling;
  const live = readLiveSkillsZeroGC(player);
  const phantomRank = getGiftedSkillRankZeroGC(live, GiftedSkillId.PHANTOM_GRAVITY);
  const nitrousRank = getGiftedSkillRankZeroGC(live, GiftedSkillId.NITROUS_CLEATS);
  const ankleRank = getGiftedSkillRankZeroGC(live, GiftedSkillId.ANKLE_ASSASSIN);
  const giftedBonus =
    phantomRank * 0.032 + nitrousRank * 0.022 + ankleRank * 0.020;

  if (typeof explicitDribbling === 'number' && Number.isFinite(explicitDribbling)) {
    const normDrib = normalizeSkillRating(explicitDribbling);
    const v = normDrib * (0.72 + 0.28 * live.effSpeedRatio) + giftedBonus;
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  const spdNorm = live.effSpeedNorm;
  const accNorm = live.effAccelNorm;
  const agiNorm = live.effAgilityNorm;
  const ctlNorm = live.effBallControlNorm;
  const balNorm = live.effBalanceNorm;

  const roleBonus =
    player.role === PlayerRole.WG || player.role === PlayerRole.ST
      ? 0.05
      : player.role === PlayerRole.CM
      ? 0.03
      : player.role === PlayerRole.FB
      ? 0.02
      : -0.04;

  const raw =
    (ctlNorm * 0.30 +
      agiNorm * 0.24 +
      spdNorm * 0.22 +
      accNorm * 0.14 +
      balNorm * 0.10 +
      roleBonus +
      giftedBonus) *
    (0.78 + 0.22 * live.effSpeedRatio);
  return raw < 0 ? 0 : raw > 1 ? 1 : raw;
}
