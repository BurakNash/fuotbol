import { PlayerRole, TeamSide } from '../types';
import {
  EquippedGiftedSkill,
  GiftedSkillId,
  GiftedSkillTier,
} from './giftedSkills';
import { hydratePlayerSkills, PartialPlayerSkillsInput } from './registry';
import { PlayerSkillsProfile } from './types';

function sk(id: GiftedSkillId, tier: GiftedSkillTier): EquippedGiftedSkill {
  return { id, tier };
}

/**
 * 22 tailored world-class 11v11 roster presets spanning all 10 Core Attributes
 * and all 20 Unique Gifted Skills:
 * - Players vary across 0, 1, and 2 Gifted Skill slots (4 with 0, 11 with 1, 7 with 2)
 * - Gold skills are rare (4 total across both squads, max 1 Gold per player)
 * - Platinum skills are strictly limited to 2 generational players total (1 HOME, 1 AWAY)
 */
const HOME_PRESETS: Readonly<Record<number, PartialPlayerSkillsInput>> = {
  // #1 V. Becker (GK) — 1 skill (Silver)
  1: {
    strength: 88, speed: 56, passing: 84, acceleration: 66, agility: 87,
    ballControl: 80, finishing: 38, spatialIq: 88, anticipation: 91, balance: 85,
    giftedSkills: [
      sk(GiftedSkillId.AEGIS_REFLEX, GiftedSkillTier.SILVER),
    ],
  },
  // #2 K. Hakimi (FB) — 1 skill (Silver)
  2: {
    strength: 76, speed: 93, passing: 82, acceleration: 94, agility: 87,
    ballControl: 83, finishing: 73, spatialIq: 83, anticipation: 82, balance: 82,
    giftedSkills: [
      sk(GiftedSkillId.SLINGSHOT_TRANSITION, GiftedSkillTier.SILVER),
    ],
  },
  // #4 R. Dias (CB) — 2 skills (Silver + Bronze)
  4: {
    strength: 91, speed: 74, passing: 81, acceleration: 74, agility: 73,
    ballControl: 76, finishing: 54, spatialIq: 86, anticipation: 90, balance: 86,
    giftedSkills: [
      sk(GiftedSkillId.TITAN_ANCHOR, GiftedSkillTier.SILVER),
      sk(GiftedSkillId.SURGICAL_GUILLOTINE, GiftedSkillTier.BRONZE),
    ],
  },
  // #5 A. Bastoni (CB) — 0 gifted skills (pure core attributes)
  5: {
    strength: 88, speed: 76, passing: 85, acceleration: 77, agility: 76,
    ballControl: 81, finishing: 58, spatialIq: 87, anticipation: 89, balance: 84,
    giftedSkills: [],
  },
  // #3 T. Davies (FB) — 1 skill (Silver)
  3: {
    strength: 78, speed: 95, passing: 79, acceleration: 96, agility: 88,
    ballControl: 82, finishing: 67, spatialIq: 80, anticipation: 82, balance: 83,
    giftedSkills: [
      sk(GiftedSkillId.RELENTLESS_ENGINE, GiftedSkillTier.SILVER),
    ],
  },
  // #6 R. Hernandez (CM) — 2 skills (Silver + Bronze)
  6: {
    strength: 89, speed: 75, passing: 93, acceleration: 76, agility: 79,
    ballControl: 90, finishing: 80, spatialIq: 94, anticipation: 92, balance: 88,
    giftedSkills: [
      sk(GiftedSkillId.METRONOME_PULSE, GiftedSkillTier.SILVER),
      sk(GiftedSkillId.CONDUCTORS_GRAVITY, GiftedSkillTier.BRONZE),
    ],
  },
  // #8 M. Odegaard (CM) — 1 skill (Rare Gold)
  8: {
    strength: 68, speed: 79, passing: 95, acceleration: 82, agility: 89,
    ballControl: 93, finishing: 84, spatialIq: 95, anticipation: 87, balance: 88,
    giftedSkills: [
      sk(GiftedSkillId.CHRONOS_VISION, GiftedSkillTier.GOLD),
    ],
  },
  // #10 J. Musiala (CM) — 1 skill (Generational Platinum Anomaly)
  10: {
    strength: 69, speed: 84, passing: 88, acceleration: 90, agility: 96,
    ballControl: 95, finishing: 85, spatialIq: 90, anticipation: 84, balance: 95,
    giftedSkills: [
      sk(GiftedSkillId.PHANTOM_GRAVITY, GiftedSkillTier.PLATINUM),
    ],
  },
  // #7 B. Saka (WG) — 2 skills (Silver + Bronze)
  7: {
    strength: 76, speed: 89, passing: 85, acceleration: 90, agility: 91,
    ballControl: 90, finishing: 86, spatialIq: 87, anticipation: 83, balance: 89,
    giftedSkills: [
      sk(GiftedSkillId.VELVET_VACUUM, GiftedSkillTier.SILVER),
      sk(GiftedSkillId.WHIP_CURVE_MAESTRO, GiftedSkillTier.BRONZE),
    ],
  },
  // #11 R. Leao (WG) — 0 gifted skills (pure physical + speed core attributes)
  11: {
    strength: 83, speed: 94, passing: 80, acceleration: 93, agility: 89,
    ballControl: 87, finishing: 84, spatialIq: 82, anticipation: 81, balance: 84,
    giftedSkills: [],
  },
  // #9 E. Haaland (ST) — 2 skills (Rare Gold + Silver)
  9: {
    strength: 94, speed: 89, passing: 75, acceleration: 89, agility: 80,
    ballControl: 82, finishing: 96, spatialIq: 89, anticipation: 93, balance: 88,
    giftedSkills: [
      sk(GiftedSkillId.ICE_VEIN_EXECUTIONER, GiftedSkillTier.GOLD),
      sk(GiftedSkillId.SKY_SOVEREIGN, GiftedSkillTier.SILVER),
    ],
  },
};

const AWAY_PRESETS: Readonly<Record<number, PartialPlayerSkillsInput>> = {
  // #1 M. Oblak (GK) — 1 skill (Rare Gold Shot-Stopper)
  1: {
    strength: 86, speed: 54, passing: 79, acceleration: 64, agility: 90,
    ballControl: 76, finishing: 34, spatialIq: 89, anticipation: 95, balance: 88,
    giftedSkills: [
      sk(GiftedSkillId.AEGIS_REFLEX, GiftedSkillTier.GOLD),
    ],
  },
  // #2 J. Cancelo (FB) — 0 gifted skills (pure technical core attributes)
  2: {
    strength: 74, speed: 86, passing: 86, acceleration: 86, agility: 88,
    ballControl: 87, finishing: 74, spatialIq: 86, anticipation: 83, balance: 84,
    giftedSkills: [],
  },
  // #4 W. Saliba (CB) — 1 skill (Silver)
  4: {
    strength: 90, speed: 80, passing: 82, acceleration: 82, agility: 79,
    ballControl: 80, finishing: 55, spatialIq: 86, anticipation: 91, balance: 86,
    giftedSkills: [
      sk(GiftedSkillId.APEX_INTERCEPTOR, GiftedSkillTier.SILVER),
    ],
  },
  // #5 M. Araujo (CB) — 1 skill (Silver)
  5: {
    strength: 92, speed: 84, passing: 76, acceleration: 84, agility: 76,
    ballControl: 74, finishing: 58, spatialIq: 81, anticipation: 86, balance: 87,
    giftedSkills: [
      sk(GiftedSkillId.SURGICAL_GUILLOTINE, GiftedSkillTier.SILVER),
    ],
  },
  // #3 N. Mendes (FB) — 0 gifted skills (pure core attributes)
  3: {
    strength: 76, speed: 92, passing: 81, acceleration: 92, agility: 87,
    ballControl: 83, finishing: 69, spatialIq: 82, anticipation: 83, balance: 83,
    giftedSkills: [],
  },
  // #6 A. Tchouameni (CM) — 1 skill (Bronze)
  6: {
    strength: 88, speed: 78, passing: 84, acceleration: 79, agility: 78,
    ballControl: 83, finishing: 76, spatialIq: 85, anticipation: 88, balance: 85,
    giftedSkills: [
      sk(GiftedSkillId.TITAN_ANCHOR, GiftedSkillTier.BRONZE),
    ],
  },
  // #8 F. Valverde (CM) — 2 skills (Silver + Bronze)
  8: {
    strength: 83, speed: 88, passing: 87, acceleration: 89, agility: 84,
    ballControl: 85, finishing: 85, spatialIq: 87, anticipation: 87, balance: 85,
    giftedSkills: [
      sk(GiftedSkillId.RELENTLESS_ENGINE, GiftedSkillTier.SILVER),
      sk(GiftedSkillId.KNUCKLEBALL_VIPER, GiftedSkillTier.BRONZE),
    ],
  },
  // #10 J. Bellingham (CM) — 2 skills (Rare Gold + Silver)
  10: {
    strength: 86, speed: 83, passing: 88, acceleration: 85, agility: 86,
    ballControl: 89, finishing: 88, spatialIq: 91, anticipation: 91, balance: 88,
    giftedSkills: [
      sk(GiftedSkillId.BLOODHOUND_INSTINCT, GiftedSkillTier.GOLD),
      sk(GiftedSkillId.GYROSCOPE_WHIP, GiftedSkillTier.SILVER),
    ],
  },
  // #7 L. Yamal (WG) — 2 skills (Silver + Bronze)
  7: {
    strength: 64, speed: 88, passing: 87, acceleration: 91, agility: 94,
    ballControl: 93, finishing: 84, spatialIq: 90, anticipation: 84, balance: 91,
    giftedSkills: [
      sk(GiftedSkillId.WHIP_CURVE_MAESTRO, GiftedSkillTier.SILVER),
      sk(GiftedSkillId.ANKLE_ASSASSIN, GiftedSkillTier.BRONZE),
    ],
  },
  // #11 V. Junior (WG) — 1 skill (Silver)
  11: {
    strength: 72, speed: 96, passing: 82, acceleration: 96, agility: 95,
    ballControl: 92, finishing: 87, spatialIq: 85, anticipation: 84, balance: 89,
    giftedSkills: [
      sk(GiftedSkillId.GHOST_IN_THE_BLINDSPOT, GiftedSkillTier.SILVER),
    ],
  },
  // #9 K. Mbappe (ST) — 1 skill (Generational Platinum Sonic Sprinter)
  9: {
    strength: 79, speed: 97, passing: 81, acceleration: 97, agility: 92,
    ballControl: 90, finishing: 93, spatialIq: 90, anticipation: 89, balance: 87,
    giftedSkills: [
      sk(GiftedSkillId.NITROUS_CLEATS, GiftedSkillTier.PLATINUM),
    ],
  },
};

export function getRosterSkillPreset(
  team: TeamSide,
  shirtNumber: number,
  role: PlayerRole
): PlayerSkillsProfile {
  const table = team === TeamSide.HOME ? HOME_PRESETS : AWAY_PRESETS;
  const preset = table[shirtNumber];
  return hydratePlayerSkills(preset, role);
}
