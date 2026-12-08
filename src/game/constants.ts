import { DifficultyConfig, DifficultyLevel, PlayerRole, RoadmapMilestone } from './types';

/** Pitch dimensions in meters (standard 104m x 68m FIFA proportion) */
export const PITCH_LENGTH = 104;
export const PITCH_HALF_L = PITCH_LENGTH / 2; // 52
export const PITCH_WIDTH = 68;
export const PITCH_HALF_W = PITCH_WIDTH / 2; // 34

export const GOAL_WIDTH = 8.4;
export const GOAL_HALF_W = GOAL_WIDTH / 2; // 4.2
export const GOAL_HEIGHT = 2.75;
export const GOAL_DEPTH = 2.6;

export const PENALTY_BOX_DEPTH = 16.5;
export const PENALTY_BOX_WIDTH = 40.3;
export const GOAL_AREA_DEPTH = 5.5;
export const GOAL_AREA_WIDTH = 18.32;
export const CENTER_CIRCLE_RADIUS = 9.15;

export const BALL_RADIUS = 0.175;
export const PLAYER_RADIUS = 0.56;
export const GRAVITY = 17.2;
export const PLAYER_JUMP_GRAVITY = 19.2;

/** Locomotion multipliers: off-ball running is 20% faster than ball dribbling; W sprint adds +38% burst */
export const OFF_BALL_SPEED_MULTIPLIER = 1.2;
export const SPRINT_SPEED_MULTIPLIER = 1.38;

/** 5 minutes real-time gameplay per half (300 seconds) */
export const HALF_DURATION_SECONDS = 300;

export const DIFFICULTY_CONFIGS: Record<DifficultyLevel, DifficultyConfig> = {
  [DifficultyLevel.AMATEUR]: {
    label: 'Amateur',
    subtitle: 'Measured AI pressing, readable runner tracking & generous passing lanes',
    aiSpeedMultiplier: 0.89,
    aiReactionInterval: 0.56,
    aiPassAccuracy: 0.84,
    aiShootRange: 18.5,
    aiPressingRadius: 11.5,
    gkReflexSpeed: 4.2,
    gkReach: 1.56,
  },
  [DifficultyLevel.SEMI_PRO]: {
    label: 'Semi-Pro',
    subtitle: 'Authentic FIFA match tempo, active run-throughs, ball shielding & lane defense',
    aiSpeedMultiplier: 0.98,
    aiReactionInterval: 0.36,
    aiPassAccuracy: 0.92,
    aiShootRange: 22.5,
    aiPressingRadius: 14.2,
    gkReflexSpeed: 5.3,
    gkReach: 1.84,
  },
  [DifficultyLevel.WORLD_CLASS]: {
    label: 'World Class',
    subtitle: 'Relentless coordinated pressing, instant runner tracking, slide blocks & clinical finishing',
    aiSpeedMultiplier: 1.05,
    aiReactionInterval: 0.22,
    aiPassAccuracy: 0.98,
    aiShootRange: 25.5,
    aiPressingRadius: 17.0,
    gkReflexSpeed: 6.5,
    gkReach: 2.1,
  },
};

export interface RosterTemplate {
  shirtNumber: number;
  homeName: string;
  awayName: string;
  role: PlayerRole;
  /** Normalized X in [-1, 1] where -1 is own goal line and +1 is opponent goal line */
  normX: number;
  /** Normalized Z in [-1, 1] where -1 is top touchline and +1 is bottom touchline */
  normZ: number;
  /** Base controlled ball-dribbling jog speed in m/s (off-ball is +20%, W sprint is +38%) */
  baseSpeed: number;
  homeMassKg: number;
  awayMassKg: number;
  homeStrength: number;
  awayStrength: number;
  passPower: number;
  shotPower: number;
}

/** 11v11 4-3-3 Tactical Formation Roster — Authentic Athlete Weights, Strength & Technical Power */
export const FORMATION_433: RosterTemplate[] = [
  {
    shirtNumber: 1,
    homeName: 'V. Becker',
    awayName: 'M. Oblak',
    role: PlayerRole.GK,
    normX: -0.94,
    normZ: 0.0,
    baseSpeed: 3.55,
    homeMassKg: 91,
    awayMassKg: 87,
    homeStrength: 0.92,
    awayStrength: 0.9,
    passPower: 0.93,
    shotPower: 0.85,
  },
  {
    shirtNumber: 2,
    homeName: 'K. Hakimi',
    awayName: 'J. Cancelo',
    role: PlayerRole.FB,
    normX: -0.56,
    normZ: 0.68,
    baseSpeed: 4.32,
    homeMassKg: 73,
    awayMassKg: 74,
    homeStrength: 0.76,
    awayStrength: 0.74,
    passPower: 0.88,
    shotPower: 0.83,
  },
  {
    shirtNumber: 4,
    homeName: 'R. Dias',
    awayName: 'W. Saliba',
    role: PlayerRole.CB,
    normX: -0.64,
    normZ: 0.24,
    baseSpeed: 3.9,
    homeMassKg: 83,
    awayMassKg: 85,
    homeStrength: 0.92,
    awayStrength: 0.93,
    passPower: 0.87,
    shotPower: 0.78,
  },
  {
    shirtNumber: 5,
    homeName: 'A. Bastoni',
    awayName: 'M. Araujo',
    role: PlayerRole.CB,
    normX: -0.64,
    normZ: -0.24,
    baseSpeed: 3.92,
    homeMassKg: 84,
    awayMassKg: 86,
    homeStrength: 0.9,
    awayStrength: 0.94,
    passPower: 0.9,
    shotPower: 0.79,
  },
  {
    shirtNumber: 3,
    homeName: 'T. Davies',
    awayName: 'N. Mendes',
    role: PlayerRole.FB,
    normX: -0.56,
    normZ: -0.68,
    baseSpeed: 4.38,
    homeMassKg: 75,
    awayMassKg: 74,
    homeStrength: 0.79,
    awayStrength: 0.78,
    passPower: 0.85,
    shotPower: 0.81,
  },
  {
    shirtNumber: 6,
    homeName: 'R. Hernandez',
    awayName: 'A. Tchouameni',
    role: PlayerRole.CM,
    normX: -0.28,
    normZ: 0.0,
    baseSpeed: 3.98,
    homeMassKg: 82,
    awayMassKg: 82,
    homeStrength: 0.89,
    awayStrength: 0.89,
    passPower: 0.96,
    shotPower: 0.9,
  },
  {
    shirtNumber: 8,
    homeName: 'M. Odegaard',
    awayName: 'F. Valverde',
    role: PlayerRole.CM,
    normX: -0.1,
    normZ: 0.36,
    baseSpeed: 4.14,
    homeMassKg: 68,
    awayMassKg: 78,
    homeStrength: 0.7,
    awayStrength: 0.84,
    passPower: 0.97,
    shotPower: 0.91,
  },
  {
    shirtNumber: 10,
    homeName: 'J. Musiala',
    awayName: 'J. Bellingham',
    role: PlayerRole.CM,
    normX: -0.1,
    normZ: -0.36,
    baseSpeed: 4.2,
    homeMassKg: 72,
    awayMassKg: 79,
    homeStrength: 0.71,
    awayStrength: 0.86,
    passPower: 0.91,
    shotPower: 0.88,
  },
  {
    shirtNumber: 7,
    homeName: 'B. Saka',
    awayName: 'L. Yamal',
    role: PlayerRole.WG,
    normX: 0.28,
    normZ: 0.64,
    baseSpeed: 4.36,
    homeMassKg: 72,
    awayMassKg: 67,
    homeStrength: 0.77,
    awayStrength: 0.66,
    passPower: 0.89,
    shotPower: 0.87,
  },
  {
    shirtNumber: 11,
    homeName: 'R. Leao',
    awayName: 'V. Junior',
    role: PlayerRole.WG,
    normX: 0.28,
    normZ: -0.64,
    baseSpeed: 4.44,
    homeMassKg: 81,
    awayMassKg: 73,
    homeStrength: 0.85,
    awayStrength: 0.74,
    passPower: 0.86,
    shotPower: 0.89,
  },
  {
    shirtNumber: 9,
    homeName: 'E. Haaland',
    awayName: 'K. Mbappe',
    role: PlayerRole.ST,
    normX: 0.38,
    normZ: 0.0,
    baseSpeed: 4.36,
    homeMassKg: 88,
    awayMassKg: 75,
    homeStrength: 0.95,
    awayStrength: 0.81,
    passPower: 0.83,
    shotPower: 0.98,
  },
];

/** 1-Hour Segmented Project Development Plan */
export const DEVELOPMENT_ROADMAP: RoadmapMilestone[] = [
  {
    phase: 1,
    title: 'Core 11v11 Match Engine, GLSL Turf Shader & Tactical AI',
    duration: '1 Hour (00:00 – 01:00)',
    status: 'completed',
    deliverables: [
      'Real-time 3D ball aerodynamics, Magnus spin, ground friction & goalpost deflections',
      'Full 11v11 4-3-3 tactical rosters with 5 distinct AI role policies & 3 difficulty tiers',
      'Responsive Arrow-key movement + A (Lob Pass), S (Low Pass), D (Shoot), W (Sprint), E (Through Ball)',
      'Per-player dynamic stamina drain/recovery with trailing HUD gauge & 5:00 half clock',
    ],
  },
  {
    phase: 2,
    title: 'Close-3D Camera, 24-Joint Athlete Rig, Goalkeeper Holds & Aerial Heading',
    duration: '1 Hour (01:00 – 02:00)',
    status: 'completed',
    deliverables: [
      'Smooth velocity-capped broadcast camera, 0.175m realistic match ball & goalkeeper two-handed catch/hold distribution',
      '24-joint 3D athletes with articulated wrists, thumbs, fingers, GK gloves & metatarsal forefoot joints',
      '3D jumping aerial headers, chest traps & single overhead controller arrow without ground circles',
    ],
  },
  {
    phase: 3,
    title: 'FIFA Power Dynamics, Sliding/Light Tackles, Ball Shielding & Deep Soccer Brain',
    duration: '1 Hour (02:00 – 03:00)',
    status: 'completed',
    deliverables: [
      'Universal FIFA hold-to-charge power indicator on all passes (S/A/E) & shots (D) with player-rated reach',
      'Off-ball A realistic turf sliding tackle, D quick light standing tackle, W fast sprint dribbling & +20% off-ball speed',
      'Close-quarters ball covering/shielding, body-mass momentum collisions & shoulder jostling',
      'Symmetric AI tactical brain: dynamic rotations, channel run-throughs, raised-hand ball calls & counter-tracking defense',
      'Normal-mapped botanical stadium turf & sculpted 3D players with creased kits, facial features, hairstyles & studded boots',
    ],
  },
  {
    phase: 4,
    title: 'Dynamic Weather Shaders, Cup Bracket & Instant Action Replay Director',
    duration: '1 Hour (03:00 – 04:00)',
    status: 'upcoming',
    deliverables: [
      'Rain-slicked pitch shader modifying ball skid physics, puddle reflections & wet spray particles',
      'Ring-buffer 6-second instant goal replay system with multi-angle slow-motion camera cuts',
      '8-team Knockout Cup tournament bracket with golden boot & clean-sheet leaderboards',
    ],
  },
];
