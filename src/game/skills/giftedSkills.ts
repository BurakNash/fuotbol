export enum GiftedSkillTier {
  BRONZE = 'BRONZE',
  SILVER = 'SILVER',
  GOLD = 'GOLD',
  PLATINUM = 'PLATINUM',
}

export enum GiftedSkillId {
  PHANTOM_GRAVITY = 'PHANTOM_GRAVITY',
  CHRONOS_VISION = 'CHRONOS_VISION',
  NITROUS_CLEATS = 'NITROUS_CLEATS',
  VELVET_VACUUM = 'VELVET_VACUUM',
  KNUCKLEBALL_VIPER = 'KNUCKLEBALL_VIPER',
  BLOODHOUND_INSTINCT = 'BLOODHOUND_INSTINCT',
  GHOST_IN_THE_BLINDSPOT = 'GHOST_IN_THE_BLINDSPOT',
  TITAN_ANCHOR = 'TITAN_ANCHOR',
  GYROSCOPE_WHIP = 'GYROSCOPE_WHIP',
  WHIP_CURVE_MAESTRO = 'WHIP_CURVE_MAESTRO',
  APEX_INTERCEPTOR = 'APEX_INTERCEPTOR',
  SURGICAL_GUILLOTINE = 'SURGICAL_GUILLOTINE',
  METRONOME_PULSE = 'METRONOME_PULSE',
  SKY_SOVEREIGN = 'SKY_SOVEREIGN',
  RELENTLESS_ENGINE = 'RELENTLESS_ENGINE',
  ANKLE_ASSASSIN = 'ANKLE_ASSASSIN',
  SLINGSHOT_TRANSITION = 'SLINGSHOT_TRANSITION',
  ICE_VEIN_EXECUTIONER = 'ICE_VEIN_EXECUTIONER',
  AEGIS_REFLEX = 'AEGIS_REFLEX',
  CONDUCTORS_GRAVITY = 'CONDUCTORS_GRAVITY',
}

export type CoreAttributeKey =
  | 'strength'
  | 'speed'
  | 'passing'
  | 'acceleration'
  | 'agility'
  | 'ballControl'
  | 'finishing'
  | 'spatialIq'
  | 'anticipation'
  | 'balance';

export interface GiftedSkillTierSpec {
  readonly tier: GiftedSkillTier;
  readonly rank: 1 | 2 | 3 | 4;
  readonly label: string;
  /** Static always-on attribute percentage scaling (e.g. 0.06 = +6%). */
  readonly staticAttrBoosts: Readonly<Partial<Record<CoreAttributeKey, number>>>;
  readonly summary: string;
}

export interface GiftedSkillDescriptor {
  readonly id: GiftedSkillId;
  readonly slotIndex: number;
  readonly bit: number;
  readonly name: string;
  readonly platinumTitle: string;
  readonly linkedAttributes: readonly CoreAttributeKey[];
  readonly concept: string;
  readonly gkOnly?: boolean;
  readonly tiers: Readonly<Record<GiftedSkillTier, GiftedSkillTierSpec>>;
}

export interface EquippedGiftedSkill {
  readonly id: GiftedSkillId;
  readonly tier: GiftedSkillTier;
}

export const MAX_GIFTED_SKILL_SLOTS = 2;
export const MAX_PLATINUM_SKILLS = 1;
export const TOTAL_GIFTED_SKILLS = 20;

export const GIFTED_SKILL_ORDER: readonly GiftedSkillId[] = [
  GiftedSkillId.PHANTOM_GRAVITY,
  GiftedSkillId.CHRONOS_VISION,
  GiftedSkillId.NITROUS_CLEATS,
  GiftedSkillId.VELVET_VACUUM,
  GiftedSkillId.KNUCKLEBALL_VIPER,
  GiftedSkillId.BLOODHOUND_INSTINCT,
  GiftedSkillId.GHOST_IN_THE_BLINDSPOT,
  GiftedSkillId.TITAN_ANCHOR,
  GiftedSkillId.GYROSCOPE_WHIP,
  GiftedSkillId.WHIP_CURVE_MAESTRO,
  GiftedSkillId.APEX_INTERCEPTOR,
  GiftedSkillId.SURGICAL_GUILLOTINE,
  GiftedSkillId.METRONOME_PULSE,
  GiftedSkillId.SKY_SOVEREIGN,
  GiftedSkillId.RELENTLESS_ENGINE,
  GiftedSkillId.ANKLE_ASSASSIN,
  GiftedSkillId.SLINGSHOT_TRANSITION,
  GiftedSkillId.ICE_VEIN_EXECUTIONER,
  GiftedSkillId.AEGIS_REFLEX,
  GiftedSkillId.CONDUCTORS_GRAVITY,
] as const;

export const GIFTED_SKILL_INDEX: Readonly<Record<GiftedSkillId, number>> = {
  [GiftedSkillId.PHANTOM_GRAVITY]: 0,
  [GiftedSkillId.CHRONOS_VISION]: 1,
  [GiftedSkillId.NITROUS_CLEATS]: 2,
  [GiftedSkillId.VELVET_VACUUM]: 3,
  [GiftedSkillId.KNUCKLEBALL_VIPER]: 4,
  [GiftedSkillId.BLOODHOUND_INSTINCT]: 5,
  [GiftedSkillId.GHOST_IN_THE_BLINDSPOT]: 6,
  [GiftedSkillId.TITAN_ANCHOR]: 7,
  [GiftedSkillId.GYROSCOPE_WHIP]: 8,
  [GiftedSkillId.WHIP_CURVE_MAESTRO]: 9,
  [GiftedSkillId.APEX_INTERCEPTOR]: 10,
  [GiftedSkillId.SURGICAL_GUILLOTINE]: 11,
  [GiftedSkillId.METRONOME_PULSE]: 12,
  [GiftedSkillId.SKY_SOVEREIGN]: 13,
  [GiftedSkillId.RELENTLESS_ENGINE]: 14,
  [GiftedSkillId.ANKLE_ASSASSIN]: 15,
  [GiftedSkillId.SLINGSHOT_TRANSITION]: 16,
  [GiftedSkillId.ICE_VEIN_EXECUTIONER]: 17,
  [GiftedSkillId.AEGIS_REFLEX]: 18,
  [GiftedSkillId.CONDUCTORS_GRAVITY]: 19,
};

export function tierToRank(tier: GiftedSkillTier): 1 | 2 | 3 | 4 {
  switch (tier) {
    case GiftedSkillTier.BRONZE:
      return 1;
    case GiftedSkillTier.SILVER:
      return 2;
    case GiftedSkillTier.GOLD:
      return 3;
    case GiftedSkillTier.PLATINUM:
      return 4;
  }
}

export function rankToTier(rank: number): GiftedSkillTier | null {
  if (rank === 1) return GiftedSkillTier.BRONZE;
  if (rank === 2) return GiftedSkillTier.SILVER;
  if (rank === 3) return GiftedSkillTier.GOLD;
  if (rank === 4) return GiftedSkillTier.PLATINUM;
  return null;
}

export const GIFTED_SKILL_REGISTRY: Readonly<Record<GiftedSkillId, GiftedSkillDescriptor>> = {
  [GiftedSkillId.PHANTOM_GRAVITY]: {
    id: GiftedSkillId.PHANTOM_GRAVITY,
    slotIndex: 0,
    bit: 1 << 0,
    name: 'Phantom Gravity',
    platinumTitle: 'Event Horizon Dribble',
    linkedAttributes: ['balance', 'agility', 'ballControl'],
    concept: 'Low-center-of-gravity slalom dribbling that defies ankle clips and lateral momentum loss.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { balance: 0.06, agility: 0.06 },
        summary: '+6% Balance & Agility; 20% faster recovery from shin-clip stumbles.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { balance: 0.12, ballControl: 0.12 },
        summary: '+12% Balance & Ball Control; 3-frame outer-foot chop cuts at 80% sprint without skid.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { balance: 0.2, agility: 0.18 },
        summary: '+20% Balance, +18% Agility; zero velocity loss on 60° cuts; lunging markers within 1.2m stagger.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { balance: 0.24, agility: 0.22, ballControl: 0.2 },
        summary: 'Event Horizon Dribble: 4-touch/s micro-dribble cadence at full sprint, stumble-to-burst catch-steps, 180ms defender freeze.',
      },
    },
  },
  [GiftedSkillId.CHRONOS_VISION]: {
    id: GiftedSkillId.CHRONOS_VISION,
    slotIndex: 1,
    bit: 1 << 1,
    name: 'Chronos Vision',
    platinumTitle: '4D Threading',
    linkedAttributes: ['passing', 'spatialIq'],
    concept: 'Seeing passing lanes two phases ahead and bending passes around defensive cover shadows.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { passing: 0.06 },
        summary: '+6% Passing; +15% peripheral head-scan detection arc.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { passing: 0.12, spatialIq: 0.12 },
        summary: '+12% Passing & Spatial IQ; zero-telegraph disguised hip-angle passes.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { passing: 0.2, spatialIq: 0.16 },
        summary: '+20% Passing, +16% Spatial IQ; outside-boot reverse Magnus swerve weighted to safe back foot.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { passing: 0.24, spatialIq: 0.22 },
        summary: '4D Threading: 1.5s predictive lead + topspin-to-backspin turf bite stalling dead into stride.',
      },
    },
  },
  [GiftedSkillId.NITROUS_CLEATS]: {
    id: GiftedSkillId.NITROUS_CLEATS,
    slotIndex: 2,
    bit: 1 << 2,
    name: 'Nitrous Cleats',
    platinumTitle: 'Sonic Detonation',
    linkedAttributes: ['acceleration', 'speed'],
    concept: 'Violent front-loaded torque detonation from standstill or slow walking drifts.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { acceleration: 0.06 },
        summary: '+6% Acceleration; -15% flat-footed startup delay frames.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { acceleration: 0.12, speed: 0.06 },
        summary: '+12% Acceleration, +6% Speed; live ball-of-foot split-step idle and 45° launch pitch.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { acceleration: 0.2, speed: 0.12 },
        summary: '+20% Acceleration, +12% Speed; 80% peak speed in 2 strides; +8% knock-on top-speed surge.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { acceleration: 0.24, speed: 0.16 },
        summary: 'Sonic Detonation: 1-frame snap to max-torque piston sprint & 140ms Slipstream Panic delay on nearby markers.',
      },
    },
  },
  [GiftedSkillId.VELVET_VACUUM]: {
    id: GiftedSkillId.VELVET_VACUUM,
    slotIndex: 3,
    bit: 1 << 3,
    name: 'Velvet Vacuum',
    platinumTitle: 'Zero-Rebound Singularity',
    linkedAttributes: ['ballControl', 'balance'],
    concept: 'Spring-damper mastery that kills blistering aerial switches and driven missiles dead on impact.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { ballControl: 0.07 },
        summary: '+7% Ball Control; -25% heavy-touch rebound radius on fast ground passes.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { ballControl: 0.14 },
        summary: '+14% Ball Control; cushioned ankle-recoil and hollow-chest absorption on high balls.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { ballControl: 0.22, balance: 0.12 },
        summary: '+22% Ball Control, +12% Balance; kills 110 km/h diagonals dead even under shoulder contact.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { ballControl: 0.25, balance: 0.18 },
        summary: 'Zero-Rebound Singularity: 1-frame Trap-and-Detonate aerial reception straight into directional sprint.',
      },
    },
  },
  [GiftedSkillId.KNUCKLEBALL_VIPER]: {
    id: GiftedSkillId.KNUCKLEBALL_VIPER,
    slotIndex: 4,
    bit: 1 << 4,
    name: 'Knuckleball Viper',
    platinumTitle: 'Turbulence Break',
    linkedAttributes: ['finishing', 'passing'],
    concept: 'Weaponizing aerodynamic drag crisis and asymmetric vortex shedding from long range.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { finishing: 0.06 },
        summary: '+6% Finishing; +5% ball exit velocity on clean laces strikes.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { finishing: 0.12 },
        summary: '+12% Finishing; low-spin driven strikes with late vertical drop outside the penalty area.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { finishing: 0.2 },
        summary: '+20% Finishing; -25% backswing wind-up and erratic mid-air lateral wobble past 20m.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { finishing: 0.24, passing: 0.12 },
        summary: 'Turbulence Break: >125 km/h two-stage aerodynamic snap veering laterally then plunging under the bar.',
      },
    },
  },
  [GiftedSkillId.BLOODHOUND_INSTINCT]: {
    id: GiftedSkillId.BLOODHOUND_INSTINCT,
    slotIndex: 5,
    bit: 1 << 5,
    name: 'Bloodhound Instinct',
    platinumTitle: 'Precognitive Poacher',
    linkedAttributes: ['anticipation', 'acceleration'],
    concept: 'Predatory loose-ball poaching that punishes deflections, heavy touches, and goalkeeper spills.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { anticipation: 0.07 },
        summary: '+7% Anticipation; reacts 40ms faster to deflected balls inside 10m.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { anticipation: 0.14, acceleration: 0.06 },
        summary: '+14% Anticipation, +6% Acceleration; auto micro-hop preload on nearby shot/tackle wind-up.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { anticipation: 0.22, acceleration: 0.12 },
        summary: '+22% Anticipation, +12% Acceleration; sliding toe-poke lunges & max-torque burst on spills.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { anticipation: 0.25, acceleration: 0.18 },
        summary: 'Precognitive Poacher: predicts post/glove ricochets at strike impact and sprints to rebounds early.',
      },
    },
  },
  [GiftedSkillId.GHOST_IN_THE_BLINDSPOT]: {
    id: GiftedSkillId.GHOST_IN_THE_BLINDSPOT,
    slotIndex: 6,
    bit: 1 << 6,
    name: 'Ghost in the Blindspot',
    platinumTitle: 'Quantum Shadow',
    linkedAttributes: ['spatialIq', 'acceleration'],
    concept: 'Vanishing behind markers’ peripheral vision cones and timing offside traps to the centimeter.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { spatialIq: 0.07 },
        summary: '+7% Spatial IQ; sharper offside-line awareness.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { spatialIq: 0.14 },
        summary: '+14% Spatial IQ; drifts into marker blind shoulder when marker turns neck toward ball.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { spatialIq: 0.22, acceleration: 0.12 },
        summary: '+22% Spatial IQ, +12% Acceleration; V-cut decoy strides & passer-backswing offside breaks.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { spatialIq: 0.25, acceleration: 0.18 },
        summary: 'Quantum Shadow: exploits 100ms marker gaze-away with silent seam detonation & defender turn penalty.',
      },
    },
  },
  [GiftedSkillId.TITAN_ANCHOR]: {
    id: GiftedSkillId.TITAN_ANCHOR,
    slotIndex: 7,
    bit: 1 << 7,
    name: 'Titan Anchor',
    platinumTitle: 'Tectonic Counter-Leverage',
    linkedAttributes: ['strength', 'balance'],
    concept: 'Immovable hold-up shielding and dual-body leverage that turns challengers’ momentum against them.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { strength: 0.07 },
        summary: '+7% Strength; lowers center-of-mass during back-to-goal shielding.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { strength: 0.14, balance: 0.1 },
        summary: '+14% Strength, +10% Balance; active forearm arm-bar expanding keep-out distance.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { strength: 0.22, balance: 0.18 },
        summary: '+22% Strength, +18% Balance; absorbs full-speed barges while draining challenger balance.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { strength: 0.25, balance: 0.22 },
        summary: 'Tectonic Counter-Leverage: converts defender charge mass into rotational hip-roll deflection.',
      },
    },
  },
  [GiftedSkillId.GYROSCOPE_WHIP]: {
    id: GiftedSkillId.GYROSCOPE_WHIP,
    slotIndex: 8,
    bit: 1 << 8,
    name: 'Gyroscope Whip',
    platinumTitle: 'Zero-Axis Strike',
    linkedAttributes: ['finishing', 'agility', 'balance'],
    concept: 'Lethal, full-power striking from awkward, off-balance, or compressed biomechanical angles.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { finishing: 0.06, agility: 0.06 },
        summary: '+6% Finishing & Agility; -25% off-balance strike accuracy penalty.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { finishing: 0.12, agility: 0.12 },
        summary: '+12% Finishing & Agility; high-torque hip-swivel half-volleys & 90° snapshot turns.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { finishing: 0.2, agility: 0.18 },
        summary: '+20% Finishing, +18% Agility; acrobatic volleys & zero-backlift toe-pokes at full kinetic transfer.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { finishing: 0.24, agility: 0.22, balance: 0.16 },
        summary: 'Zero-Axis Strike: decouples torso yaw from strike vector for 3-frame top-corner blasts off any posture.',
      },
    },
  },
  [GiftedSkillId.WHIP_CURVE_MAESTRO]: {
    id: GiftedSkillId.WHIP_CURVE_MAESTRO,
    slotIndex: 9,
    bit: 1 << 9,
    name: 'Whip-Curve Maestro',
    platinumTitle: 'Orbital Swerve',
    linkedAttributes: ['passing', 'finishing'],
    concept: 'Extreme Magnus lateral lift bending crosses, corridor whips, and finesse finishes around obstacles.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { passing: 0.06, finishing: 0.06 },
        summary: '+6% Passing & Finishing; +12% inside-boot curl spin RPM.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { passing: 0.12, finishing: 0.12 },
        summary: '+12% Passing & Finishing; wide-arc wrap-around finesse shots and early corridor crosses.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { passing: 0.2, finishing: 0.2 },
        summary: '+20% Passing & Finishing; +35% Magnus lateral lift hooking outside posts back inside frame.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { passing: 0.24, finishing: 0.24 },
        summary: 'Orbital Swerve: hyper-RPM oblique spin fusing banana bend with late topspin dive.',
      },
    },
  },
  [GiftedSkillId.APEX_INTERCEPTOR]: {
    id: GiftedSkillId.APEX_INTERCEPTOR,
    slotIndex: 10,
    bit: 1 << 10,
    name: 'Apex Interceptor',
    platinumTitle: 'Lane Mirage',
    linkedAttributes: ['anticipation', 'agility', 'speed'],
    concept: 'Reading passer plant-foot angles to ambush lanes with telescopic reach and instant transition.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { anticipation: 0.07 },
        summary: '+7% Anticipation; +10% cover-shadow lane cone width.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { anticipation: 0.14, agility: 0.08 },
        summary: '+14% Anticipation, +8% Agility; reads passer plant-foot early to jump telegraphed ground passes.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { anticipation: 0.22, agility: 0.16 },
        summary: '+22% Anticipation, +16% Agility; telescopic split-step lunge deadening intercepts cleanly.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { anticipation: 0.25, agility: 0.2, speed: 0.1 },
        summary: 'Lane Mirage: baits passing lane then fires release-frame intercept into 90%-speed counter stride.',
      },
    },
  },
  [GiftedSkillId.SURGICAL_GUILLOTINE]: {
    id: GiftedSkillId.SURGICAL_GUILLOTINE,
    slotIndex: 11,
    bit: 1 << 11,
    name: 'Surgical Guillotine',
    platinumTitle: 'Vacuum Scythe',
    linkedAttributes: ['anticipation', 'strength', 'agility'],
    concept: 'Precision standing pokes and sweeping wrap-around slides that clamp the ball clean without fouling.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { anticipation: 0.06, strength: 0.06 },
        summary: '+6% Anticipation & Strength; cleaner boot-on-ball priority on standing pokes.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { anticipation: 0.12, agility: 0.1 },
        summary: '+12% Anticipation, +10% Agility; extended slide reach and lower turf deceleration drag.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { anticipation: 0.2, agility: 0.16 },
        summary: '+20% Anticipation, +16% Agility; rear-shoulder wrap-around hook slide + knee-spring pop-up.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { anticipation: 0.24, strength: 0.16, agility: 0.2 },
        summary: 'Vacuum Scythe: clamps ball dead to shin mid-slide and springs up at 70% sprint with 0 pause frames.',
      },
    },
  },
  [GiftedSkillId.METRONOME_PULSE]: {
    id: GiftedSkillId.METRONOME_PULSE,
    slotIndex: 12,
    bit: 1 << 12,
    name: 'Metronome Pulse',
    platinumTitle: 'Eye of the Storm',
    linkedAttributes: ['spatialIq', 'ballControl', 'passing'],
    concept: 'Press-resistant composure that thrives inside suffocating double- and triple-team cages.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { spatialIq: 0.06, ballControl: 0.06 },
        summary: '+6% Spatial IQ & Ball Control; zero composure accuracy penalty under 1v1 press.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { spatialIq: 0.12, ballControl: 0.12 },
        summary: '+12% Spatial IQ & Ball Control; +40% head-scan speed and sole-roll escape touches.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { spatialIq: 0.2, passing: 0.18 },
        summary: '+20% Spatial IQ, +18% Passing; accuracy buff when >=2 markers press within 3m + La Croqueta.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { spatialIq: 0.24, ballControl: 0.2, passing: 0.22 },
        summary: 'Eye of the Storm: inverted pressure physics—when swarmed by 2–4 markers, +20% execution speed & laser exits.',
      },
    },
  },
  [GiftedSkillId.SKY_SOVEREIGN]: {
    id: GiftedSkillId.SKY_SOVEREIGN,
    slotIndex: 13,
    bit: 1 << 13,
    name: 'Sky Sovereign',
    platinumTitle: 'Zero-G Apex',
    linkedAttributes: ['balance', 'strength', 'finishing'],
    concept: 'Commanding vertical elevation, mid-air collision poise, and thunderous guided headers.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { balance: 0.07, strength: 0.07 },
        summary: '+7% Balance & Strength; +8% vertical takeoff impulse.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { balance: 0.14, finishing: 0.1 },
        summary: '+14% Balance, +10% Finishing; mid-air hang-time poise and downward turf-bounce headers.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { balance: 0.22, strength: 0.18, finishing: 0.18 },
        summary: '+22% Balance, +18% Strength & Finishing; shrugs aerial hip collisions + 25% neck-snap header velocity.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { balance: 0.25, strength: 0.22, finishing: 0.22 },
        summary: 'Zero-G Apex: extended peak hang-time, 100 km/h pinpoint headers or dead-drop chest knockdowns.',
      },
    },
  },
  [GiftedSkillId.RELENTLESS_ENGINE]: {
    id: GiftedSkillId.RELENTLESS_ENGINE,
    slotIndex: 14,
    bit: 1 << 14,
    name: 'Relentless Engine',
    platinumTitle: 'Perpetual Reactor',
    linkedAttributes: ['speed', 'acceleration', 'anticipation'],
    concept: 'Boundless anaerobic stamina and suffocating counter-pressing intensity across all 90 minutes.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: {},
        summary: '-15% sprint stamina drain; delays late-match fatigue posture.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: {},
        summary: '-30% sprint stamina drain; +10% Acceleration & Anticipation for 4s after possession loss.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: {},
        summary: '-50% drain; zero turn-radius widening below 30% stamina; ambush sprints rattle carrier passing.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: {},
        summary: 'Perpetual Reactor: 100% immune to fatigue posture/turn penalties; +10% Speed & Accel surge after 70th min.',
      },
    },
  },
  [GiftedSkillId.ANKLE_ASSASSIN]: {
    id: GiftedSkillId.ANKLE_ASSASSIN,
    slotIndex: 15,
    bit: 1 << 15,
    name: 'Ankle Assassin',
    platinumTitle: 'Synapse Breaker',
    linkedAttributes: ['agility', 'ballControl', 'acceleration'],
    concept: 'Weaponizing inverse hip-whips, Elasticos, and violent cadence stops to shatter defender ankles.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { agility: 0.07 },
        summary: '+7% Agility; sharper shoulder-drop feints.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { agility: 0.14, ballControl: 0.14 },
        summary: '+14% Agility & Ball Control; high-speed step-overs and zero-radius outer-cleat stops.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { agility: 0.22, ballControl: 0.18 },
        summary: '+22% Agility, +18% Ball Control; Elasticos & zig-zags destabilizing marker center-of-mass.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { agility: 0.25, ballControl: 0.22, acceleration: 0.14 },
        summary: 'Synapse Breaker: chains inverse hip-whips forcing committed markers into turf stumbles while detonating past.',
      },
    },
  },
  [GiftedSkillId.SLINGSHOT_TRANSITION]: {
    id: GiftedSkillId.SLINGSHOT_TRANSITION,
    slotIndex: 16,
    bit: 1 << 16,
    name: 'Slingshot Transition',
    platinumTitle: 'Warp Counter',
    linkedAttributes: ['speed', 'passing', 'spatialIq'],
    concept: 'Instant vertical counter-attack ignition in the first three seconds after a turnover.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: {},
        summary: '+6% Speed & Passing for 3s immediately after winning possession.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: {},
        summary: '+12% Speed & Passing post-turnover; 100ms vertical counter-lane launch trigger.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: {},
        summary: '+20% Speed, +18% Passing post-turnover; full-sprint 50m driven bounce passes.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: {},
        summary: 'Warp Counter: 3.5s +15% Speed & Acceleration surge for carrier + nearest vertical runner, zero-stride launch.',
      },
    },
  },
  [GiftedSkillId.ICE_VEIN_EXECUTIONER]: {
    id: GiftedSkillId.ICE_VEIN_EXECUTIONER,
    slotIndex: 17,
    bit: 1 << 17,
    name: 'Ice-Vein Executioner',
    platinumTitle: 'Absolute Zero',
    linkedAttributes: ['finishing', 'balance', 'spatialIq'],
    concept: 'Surgical 1v1 box composure that reads goalkeeper preload weight shifts and finishes ice-cold.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { finishing: 0.07 },
        summary: '+7% Finishing; stabilizes shot dispersion inside the 18-yard box.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { finishing: 0.14, spatialIq: 0.08 },
        summary: '+14% Finishing, +8% Spatial IQ; reads GK plant-foot shifts to target open post pockets.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { finishing: 0.22, balance: 0.15 },
        summary: '+22% Finishing, +15% Balance; immune to closing-defender sway; chips & wrong-footing snaps.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { finishing: 0.25, balance: 0.18, spatialIq: 0.15 },
        summary: 'Absolute Zero: reads GK dive vector and micro-adjusts downswing ankle to chip, nutmeg, or kiss inner post.',
      },
    },
  },
  [GiftedSkillId.AEGIS_REFLEX]: {
    id: GiftedSkillId.AEGIS_REFLEX,
    slotIndex: 18,
    bit: 1 << 18,
    name: 'Aegis Reflex',
    platinumTitle: 'Iron Curtain Singularity',
    linkedAttributes: ['anticipation', 'agility', 'balance'],
    concept: 'Goalkeeper specialist split-step preloads, fingertip deflections, and rapid-fire double-save recovery.',
    gkOnly: true,
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { anticipation: 0.07, agility: 0.07 },
        summary: '+7% Anticipation & Agility; crisp pre-shot split-step preload.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { anticipation: 0.14, agility: 0.14 },
        summary: '+14% Anticipation & Agility; fingertip reach extension and wide-parry wrist stiffness.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { anticipation: 0.22, agility: 0.22, balance: 0.15 },
        summary: '+22% Anticipation & Agility, +15% Balance; collapse kick saves & elastic second-ball dives.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { anticipation: 0.25, agility: 0.25, balance: 0.2 },
        summary: 'Iron Curtain Singularity: near-zero screened-shot latency <8m, contra-lateral reach & 65m side-volleys.',
      },
    },
  },
  [GiftedSkillId.CONDUCTORS_GRAVITY]: {
    id: GiftedSkillId.CONDUCTORS_GRAVITY,
    slotIndex: 19,
    bit: 1 << 19,
    name: "Conductor's Gravity",
    platinumTitle: 'Grandmaster Singularity',
    linkedAttributes: ['spatialIq', 'passing', 'anticipation'],
    concept: 'Tactical gravity that bends defensive blocks out of shape and synchronizes teammates’ runs.',
    tiers: {
      [GiftedSkillTier.BRONZE]: {
        tier: GiftedSkillTier.BRONZE,
        rank: 1,
        label: 'Bronze',
        staticAttrBoosts: { spatialIq: 0.06, passing: 0.06 },
        summary: '+6% Spatial IQ & Passing; nearby teammates auto-adjust support triangles.',
      },
      [GiftedSkillTier.SILVER]: {
        tier: GiftedSkillTier.SILVER,
        rank: 2,
        label: 'Silver',
        staticAttrBoosts: { spatialIq: 0.12, passing: 0.12 },
        summary: '+12% Spatial IQ & Passing; head-scans cue teammates to dart into scanned pockets.',
      },
      [GiftedSkillTier.GOLD]: {
        tier: GiftedSkillTier.GOLD,
        rank: 3,
        label: 'Gold',
        staticAttrBoosts: { spatialIq: 0.2, passing: 0.18, anticipation: 0.18 },
        summary: '+20% Spatial IQ, +18% Passing & Anticipation; 1.5x defensive aggro gravity & one-touch bounces.',
      },
      [GiftedSkillTier.PLATINUM]: {
        tier: GiftedSkillTier.PLATINUM,
        rank: 4,
        label: 'Platinum',
        staticAttrBoosts: { spatialIq: 0.24, passing: 0.22, anticipation: 0.22 },
        summary: 'Grandmaster Singularity: pocket drift compresses defensive block & syncs up to 3 staggered blindside runs.',
      },
    },
  },
};

export const GIFTED_SKILL_LIST: readonly GiftedSkillDescriptor[] = GIFTED_SKILL_ORDER.map(
  (id) => GIFTED_SKILL_REGISTRY[id]
);

export function getGiftedSkillDescriptor(id: GiftedSkillId): GiftedSkillDescriptor {
  return GIFTED_SKILL_REGISTRY[id];
}

/**
 * Validates an equipped Gifted Skill loadout against architectural rules:
 * - At most 2 slots (MAX_GIFTED_SKILL_SLOTS)
 * - No duplicate skill IDs
 * - At most 1 Platinum skill across the 2 slots (MAX_PLATINUM_SKILLS)
 */
export function isValidGiftedSkillLoadout(
  skills: readonly EquippedGiftedSkill[]
): { valid: boolean; reason?: string } {
  if (skills.length > MAX_GIFTED_SKILL_SLOTS) {
    return {
      valid: false,
      reason: `Exceeds ${MAX_GIFTED_SKILL_SLOTS}-slot archetype cap (${skills.length} equipped)`,
    };
  }
  const seen = new Set<GiftedSkillId>();
  let platinumCount = 0;
  for (let i = 0; i < skills.length; i++) {
    const entry = skills[i];
    if (!GIFTED_SKILL_REGISTRY[entry.id]) {
      return { valid: false, reason: `Unknown gifted skill id: ${String(entry.id)}` };
    }
    if (seen.has(entry.id)) {
      return { valid: false, reason: `Duplicate gifted skill id: ${entry.id}` };
    }
    seen.add(entry.id);
    if (entry.tier === GiftedSkillTier.PLATINUM) {
      platinumCount++;
    }
  }
  if (platinumCount > MAX_PLATINUM_SKILLS) {
    return {
      valid: false,
      reason: `Exceeds max ${MAX_PLATINUM_SKILLS} Platinum skill cap (${platinumCount} equipped)`,
    };
  }
  return { valid: true };
}

/**
 * Deterministically sanitizes any raw Gifted Skill loadout so engine invariants
 * (<= 2 unique slots, <= 1 Platinum) can never be violated at runtime.
 */
export function validateAndSanitizeGiftedSkills(
  skills?: readonly EquippedGiftedSkill[]
): readonly EquippedGiftedSkill[] {
  if (!skills || skills.length === 0) {
    return Object.freeze([]);
  }
  const result: EquippedGiftedSkill[] = [];
  let platinumCount = 0;
  for (let i = 0; i < skills.length && result.length < MAX_GIFTED_SKILL_SLOTS; i++) {
    const raw = skills[i];
    if (!raw || !GIFTED_SKILL_REGISTRY[raw.id]) continue;
    let dup = false;
    for (let j = 0; j < result.length; j++) {
      if (result[j].id === raw.id) {
        dup = true;
        break;
      }
    }
    if (dup) continue;
    let tier = raw.tier;
    if (
      tier !== GiftedSkillTier.BRONZE &&
      tier !== GiftedSkillTier.SILVER &&
      tier !== GiftedSkillTier.GOLD &&
      tier !== GiftedSkillTier.PLATINUM
    ) {
      tier = GiftedSkillTier.BRONZE;
    }
    if (tier === GiftedSkillTier.PLATINUM) {
      if (platinumCount >= MAX_PLATINUM_SKILLS) {
        tier = GiftedSkillTier.GOLD;
      } else {
        platinumCount++;
      }
    }
    result.push(Object.freeze({ id: raw.id, tier }));
  }
  return Object.freeze(result);
}

/**
 * Computes total static attribute scaling percentage for a core attribute
 * from a player's equipped Gifted Skills (pure, deterministic).
 */
export function computeGiftedStaticAttrBoostPct(
  skills: readonly EquippedGiftedSkill[] | undefined,
  attr: CoreAttributeKey
): number {
  if (!skills || skills.length === 0) return 0;
  let boost = 0;
  for (let i = 0; i < skills.length; i++) {
    const entry = skills[i];
    const desc = GIFTED_SKILL_REGISTRY[entry.id];
    if (!desc) continue;
    const tierSpec = desc.tiers[entry.tier];
    if (!tierSpec) continue;
    const val = tierSpec.staticAttrBoosts[attr];
    if (typeof val === 'number') {
      boost += val;
    }
  }
  return boost;
}
