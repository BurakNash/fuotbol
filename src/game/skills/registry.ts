import { PlayerRole, PlayerState, TeamSide } from '../types';
import {
  CoreAttributeKey,
  EquippedGiftedSkill,
  validateAndSanitizeGiftedSkills,
} from './giftedSkills';
import {
  ActiveCoreAttributeId,
  ActiveV1SkillId,
  PlayerSkillsProfile,
  SkillDescriptor,
  SkillId,
} from './types';

export const ACTIVE_V1_SKILLS: readonly ActiveV1SkillId[] = [
  'speed',
  'strength',
  'passing',
] as const;

export const ACTIVE_CORE_ATTRIBUTES: readonly ActiveCoreAttributeId[] = [
  'strength',
  'speed',
  'passing',
  'acceleration',
  'agility',
  'ball_control',
  'finishing',
  'vision',
  'anticipation',
  'balance_base',
] as const;

export interface CoreAttributeMeta {
  readonly key: CoreAttributeKey;
  readonly skillId: ActiveCoreAttributeId;
  readonly label: string;
  readonly shortCode: string;
  readonly group: 'physical' | 'technical' | 'mental';
}

export const CORE_ATTRIBUTE_LIST: readonly CoreAttributeMeta[] = [
  { key: 'strength', skillId: 'strength', label: 'Strength', shortCode: 'STR', group: 'physical' },
  { key: 'speed', skillId: 'speed', label: 'Speed', shortCode: 'SPD', group: 'physical' },
  { key: 'acceleration', skillId: 'acceleration', label: 'Acceleration', shortCode: 'ACC', group: 'physical' },
  { key: 'agility', skillId: 'agility', label: 'Agility', shortCode: 'AGI', group: 'physical' },
  { key: 'balance', skillId: 'balance_base', label: 'Balance', shortCode: 'BAL', group: 'physical' },
  { key: 'passing', skillId: 'passing', label: 'Passing', shortCode: 'PAS', group: 'technical' },
  { key: 'ballControl', skillId: 'ball_control', label: 'Ball Control', shortCode: 'CTL', group: 'technical' },
  { key: 'finishing', skillId: 'finishing', label: 'Finishing', shortCode: 'FIN', group: 'technical' },
  { key: 'spatialIq', skillId: 'vision', label: 'Spatial IQ', shortCode: 'SIQ', group: 'mental' },
  { key: 'anticipation', skillId: 'anticipation', label: 'Anticipation', shortCode: 'ANT', group: 'mental' },
] as const;

export const SKILL_REGISTRY: Readonly<Record<SkillId, SkillDescriptor>> = {
  // Active v1.0 & v2.0 Core Skills
  speed: { id: 'speed', label: 'Speed', shortCode: 'SPD', category: 'physical', slotIndex: 0, activeInV1: true, activeInV2: true, profileKey: 'speed', min: 1, max: 99, defaultValue: 75 },
  strength: { id: 'strength', label: 'Strength', shortCode: 'STR', category: 'physical', slotIndex: 1, activeInV1: true, activeInV2: true, profileKey: 'strength', min: 1, max: 99, defaultValue: 75 },
  passing: { id: 'passing', label: 'Passing', shortCode: 'PAS', category: 'technical', slotIndex: 2, activeInV1: true, activeInV2: true, profileKey: 'passing', min: 1, max: 99, defaultValue: 75 },

  // Physical (3 newly activated in v2.0: acceleration, agility, balance_base)
  acceleration: { id: 'acceleration', label: 'Acceleration', shortCode: 'ACC', category: 'physical', slotIndex: 3, activeInV1: false, activeInV2: true, profileKey: 'acceleration', min: 1, max: 99, defaultValue: 75 },
  agility: { id: 'agility', label: 'Agility', shortCode: 'AGI', category: 'physical', slotIndex: 4, activeInV1: false, activeInV2: true, profileKey: 'agility', min: 1, max: 99, defaultValue: 75 },
  stamina_capacity: { id: 'stamina_capacity', label: 'Stamina Capacity', shortCode: 'STA', category: 'physical', slotIndex: 5, activeInV1: false, activeInV2: false, min: 1, max: 99, defaultValue: 75 },
  jumping: { id: 'jumping', label: 'Jumping', shortCode: 'JMP', category: 'physical', slotIndex: 6, activeInV1: false, activeInV2: false, min: 1, max: 99, defaultValue: 75 },
  balance_base: { id: 'balance_base', label: 'Balance', shortCode: 'BAL', category: 'physical', slotIndex: 7, activeInV1: false, activeInV2: true, profileKey: 'balance', min: 1, max: 99, defaultValue: 75 },

  // Technical (2 newly activated in v2.0: ball_control, finishing)
  dribbling: { id: 'dribbling', label: 'Dribbling', shortCode: 'DRI', category: 'technical', slotIndex: 8, activeInV1: false, activeInV2: false, min: 1, max: 99, defaultValue: 75 },
  ball_control: { id: 'ball_control', label: 'Ball Control', shortCode: 'CTL', category: 'technical', slotIndex: 9, activeInV1: false, activeInV2: true, profileKey: 'ballControl', min: 1, max: 99, defaultValue: 75 },
  finishing: { id: 'finishing', label: 'Finishing', shortCode: 'FIN', category: 'technical', slotIndex: 10, activeInV1: false, activeInV2: true, profileKey: 'finishing', min: 1, max: 99, defaultValue: 75 },
  shot_power: { id: 'shot_power', label: 'Shot Power', shortCode: 'POW', category: 'technical', slotIndex: 11, activeInV1: false, activeInV2: false, min: 1, max: 99, defaultValue: 75 },
  tackling: { id: 'tackling', label: 'Tackling', shortCode: 'TAC', category: 'technical', slotIndex: 12, activeInV1: false, activeInV2: false, min: 1, max: 99, defaultValue: 75 },
  heading: { id: 'heading', label: 'Heading', shortCode: 'HEA', category: 'technical', slotIndex: 13, activeInV1: false, activeInV2: false, min: 1, max: 99, defaultValue: 75 },

  // Mental (2 newly activated in v2.0: vision -> Spatial IQ, anticipation)
  vision: { id: 'vision', label: 'Spatial IQ', shortCode: 'SIQ', category: 'mental', slotIndex: 14, activeInV1: false, activeInV2: true, profileKey: 'spatialIq', min: 1, max: 99, defaultValue: 75 },
  composure: { id: 'composure', label: 'Composure', shortCode: 'CMP', category: 'mental', slotIndex: 15, activeInV1: false, activeInV2: false, min: 1, max: 99, defaultValue: 75 },
  positioning: { id: 'positioning', label: 'Positioning', shortCode: 'POS', category: 'mental', slotIndex: 16, activeInV1: false, activeInV2: false, min: 1, max: 99, defaultValue: 75 },
  anticipation: { id: 'anticipation', label: 'Anticipation', shortCode: 'ANT', category: 'mental', slotIndex: 17, activeInV1: false, activeInV2: true, profileKey: 'anticipation', min: 1, max: 99, defaultValue: 75 },
  aggression: { id: 'aggression', label: 'Aggression', shortCode: 'AGG', category: 'mental', slotIndex: 18, activeInV1: false, activeInV2: false, min: 1, max: 99, defaultValue: 75 },
  work_rate: { id: 'work_rate', label: 'Work Rate', shortCode: 'WRK', category: 'mental', slotIndex: 19, activeInV1: false, activeInV2: false, min: 1, max: 99, defaultValue: 75 },

  // Tactical
  pressing_iq: { id: 'pressing_iq', label: 'Pressing IQ', shortCode: 'PRS', category: 'tactical', slotIndex: 20, activeInV1: false, activeInV2: false, min: 1, max: 99, defaultValue: 75 },
  offside_awareness: { id: 'offside_awareness', label: 'Offside Awareness', shortCode: 'OFF', category: 'tactical', slotIndex: 21, activeInV1: false, activeInV2: false, min: 1, max: 99, defaultValue: 75 },
  defensive_marking: { id: 'defensive_marking', label: 'Defensive Marking', shortCode: 'MRK', category: 'tactical', slotIndex: 22, activeInV1: false, activeInV2: false, min: 1, max: 99, defaultValue: 75 },

  // Goalkeeping
  reflexes: { id: 'reflexes', label: 'Reflexes', shortCode: 'REF', category: 'goalkeeping', slotIndex: 23, activeInV1: false, activeInV2: false, min: 1, max: 99, defaultValue: 75 },
  diving: { id: 'diving', label: 'Diving', shortCode: 'DIV', category: 'goalkeeping', slotIndex: 24, activeInV1: false, activeInV2: false, min: 1, max: 99, defaultValue: 75 },
  handling: { id: 'handling', label: 'Handling', shortCode: 'HAN', category: 'goalkeeping', slotIndex: 25, activeInV1: false, activeInV2: false, min: 1, max: 99, defaultValue: 75 },
  distribution: { id: 'distribution', label: 'Distribution', shortCode: 'DIS', category: 'goalkeeping', slotIndex: 26, activeInV1: false, activeInV2: false, min: 1, max: 99, defaultValue: 75 },
} as const;

type CoreRatingDefaults = Readonly<Record<CoreAttributeKey, number>>;

const ROLE_DEFAULTS: Readonly<Record<PlayerRole, CoreRatingDefaults>> = {
  [PlayerRole.GK]: {
    strength: 84,
    speed: 55,
    passing: 78,
    acceleration: 62,
    agility: 84,
    ballControl: 76,
    finishing: 35,
    spatialIq: 84,
    anticipation: 88,
    balance: 82,
  },
  [PlayerRole.CB]: {
    strength: 88,
    speed: 74,
    passing: 76,
    acceleration: 74,
    agility: 72,
    ballControl: 74,
    finishing: 52,
    spatialIq: 80,
    anticipation: 85,
    balance: 82,
  },
  [PlayerRole.FB]: {
    strength: 75,
    speed: 86,
    passing: 80,
    acceleration: 87,
    agility: 84,
    ballControl: 80,
    finishing: 66,
    spatialIq: 80,
    anticipation: 81,
    balance: 80,
  },
  [PlayerRole.CM]: {
    strength: 76,
    speed: 78,
    passing: 86,
    acceleration: 79,
    agility: 82,
    ballControl: 86,
    finishing: 75,
    spatialIq: 87,
    anticipation: 83,
    balance: 83,
  },
  [PlayerRole.WG]: {
    strength: 72,
    speed: 90,
    passing: 81,
    acceleration: 91,
    agility: 90,
    ballControl: 88,
    finishing: 83,
    spatialIq: 83,
    anticipation: 80,
    balance: 86,
  },
  [PlayerRole.ST]: {
    strength: 84,
    speed: 86,
    passing: 75,
    acceleration: 87,
    agility: 82,
    ballControl: 83,
    finishing: 90,
    spatialIq: 85,
    anticipation: 87,
    balance: 84,
  },
};

/**
 * Strictly clamps any rating input to an integer in [1, 99].
 * NaN, Infinity, null, undefined, or non-numeric inputs deterministically return the clamped fallback.
 */
export function clampSkillRating(raw: unknown, fallback = 75): number {
  const safeFallback =
    typeof fallback === 'number' && Number.isFinite(fallback)
      ? Math.max(1, Math.min(99, Math.round(fallback)))
      : 75;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return safeFallback;
  }
  const rounded = Math.round(raw);
  if (rounded < 1) return 1;
  if (rounded > 99) return 99;
  return rounded;
}

/**
 * Maps any PlayerState to a strict [0..21] SoA slot index (HOME: 0..10, AWAY: 11..21).
 */
export function getSkillSlot22(
  p: Pick<PlayerState, 'team' | 'index' | 'shirtNumber'>
): number {
  const base = p.team === TeamSide.HOME ? 0 : 11;
  let idx: number;
  if (Number.isInteger(p.index) && p.index >= 0 && p.index <= 10) {
    idx = p.index;
  } else {
    const rawShirt = Number.isFinite(p.shirtNumber) ? Math.round(p.shirtNumber) - 1 : 0;
    idx = rawShirt < 0 ? 0 : rawShirt > 10 ? 10 : rawShirt;
  }
  const slot = base + idx;
  return slot < 0 ? 0 : slot > 21 ? 21 : slot;
}

export type PartialPlayerSkillsInput = Partial<
  Pick<
    PlayerSkillsProfile,
    | 'strength'
    | 'speed'
    | 'passing'
    | 'acceleration'
    | 'agility'
    | 'ballControl'
    | 'finishing'
    | 'spatialIq'
    | 'anticipation'
    | 'balance'
    | 'dribbling'
  > & {
    giftedSkills?: readonly EquippedGiftedSkill[];
  }
>;

/**
 * Forward-compatible, role-aware hydration of a PlayerSkillsProfile across all 10 Core Attributes
 * and sanitized Gifted Skills (strictly <= 2 slots, <= 1 Platinum).
 */
export function hydratePlayerSkills(
  partial: PartialPlayerSkillsInput | undefined,
  role: PlayerRole
): PlayerSkillsProfile {
  const defaults = ROLE_DEFAULTS[role] ?? ROLE_DEFAULTS[PlayerRole.CM];
  const speed = clampSkillRating(partial?.speed, defaults.speed);
  const strength = clampSkillRating(partial?.strength, defaults.strength);
  const passing = clampSkillRating(partial?.passing, defaults.passing);
  const acceleration = clampSkillRating(partial?.acceleration, defaults.acceleration);
  const agility = clampSkillRating(partial?.agility, defaults.agility);
  const ballControl = clampSkillRating(partial?.ballControl, defaults.ballControl);
  const finishing = clampSkillRating(partial?.finishing, defaults.finishing);
  const spatialIq = clampSkillRating(partial?.spatialIq, defaults.spatialIq);
  const anticipation = clampSkillRating(partial?.anticipation, defaults.anticipation);
  const balance = clampSkillRating(partial?.balance, defaults.balance);
  const giftedSkills = validateAndSanitizeGiftedSkills(partial?.giftedSkills);

  return Object.freeze({
    schemaVersion: 2 as const,
    strength,
    speed,
    passing,
    acceleration,
    agility,
    ballControl,
    finishing,
    spatialIq,
    anticipation,
    balance,
    giftedSkills,
    ...(typeof partial?.dribbling === 'number' && Number.isFinite(partial.dribbling)
      ? { dribbling: clampSkillRating(partial.dribbling, ballControl) }
      : {}),
  });
}
