import { DifficultyConfig, DifficultyLevel, PlayerRole, RoadmapMilestone, TurfSurfacePreset } from './types';

/** Pitch Dimensions: 171.376128m (+20% longer) x 100.5312m (+20% wider) */
export const PITCH_LENGTH = 171.376128;
export const PITCH_HALF_L = PITCH_LENGTH / 2; // 85.688064m
export const PITCH_WIDTH = 100.5312;
export const PITCH_HALF_W = PITCH_WIDTH / 2; // 50.2656m

/** +25% Larger Stadium Goal Interior Dimensions (13.725m wide x 4.575m crossbar x 3.75m box net depth) */
export const GOAL_WIDTH = 13.725;
export const GOAL_HALF_W = GOAL_WIDTH / 2; // 6.8625m
export const GOAL_HEIGHT = 4.575;
export const GOAL_DEPTH = 3.75;

/** +20% Scaled Field Markings (PK Area 25.047m x 59.6088m, GK Area 7.8408m x 28.536m, Center Circle 15.456m) */
export const PENALTY_BOX_DEPTH = 25.047;
export const PENALTY_BOX_WIDTH = 59.6088;
export const GOAL_AREA_DEPTH = 7.8408;
export const GOAL_AREA_WIDTH = 28.536;
export const CENTER_CIRCLE_RADIUS = 15.456;
export const PENALTY_SPOT_DISTANCE = 16.698;
export const PENALTY_ARC_RADIUS = 12.078;
export const FREE_KICK_WALL_DISTANCE = 10.98;

/** Official FIFA / IFAB Law 2 Size 5 Pro Match Ball (D = 0.2200m, R = 0.1100m, m = 0.430kg, alpha = 0.653) */
export const BALL_MASS = 0.43; // kg (FIFA Quality Pro Size 5 canonical 0.430 kg)
export const BALL_RADIUS = 0.11; // m (FIFA Quality Pro Size 5 canonical 0.1100 m)
export const BALL_VISUAL_SCALE = 1.58967 * 1.07 * 1.15 * 0.80 * 1.07; // +7% larger match ball visual scale (1.674412128, BALL_RADIUS stays 0.1100 m SI so speeds & aerodynamics stay identical)
export const PITCH_LINE_WIDTH = 0.12; // m (IFAB Law 1 elite stadium canonical 0.120 m, equal to goalpost diameter)
export const PITCH_LINE_HALF_WIDTH = PITCH_LINE_WIDTH * 0.5; // 0.060 m
export const BALL_EFFECTIVE_VISUAL_RADIUS = BALL_RADIUS * BALL_VISUAL_SCALE; // 0.184185 m
/** Exact IFAB Law 9 whole-ball-over-outer-line overhang threshold (R_b = 0.1100 m beyond outer line edge) */
export const BALL_OUT_OF_BOUNDS_MARGIN = BALL_RADIUS;
export const BALL_GYRATION_ALPHA = 0.653; // I_b / (m_b * R_b^2) = 0.653 (internal pressurized air + bladder/valve)
export const BALL_INERTIA = BALL_GYRATION_ALPHA * BALL_MASS * BALL_RADIUS * BALL_RADIUS; // 0.003397559 kg·m^2
export const AIR_DENSITY = 1.225; // kg/m^3 at sea level (15 C, 101,325 Pa)
export const BALL_CROSS_SECTION_AREA = Math.PI * BALL_RADIUS * BALL_RADIUS; // 0.038013 m^2
export const BALL_VOLUME = (4 / 3) * Math.PI * BALL_RADIUS * BALL_RADIUS * BALL_RADIUS; // 0.005575 m^3
export const BALL_ADDED_FLUID_MASS = 0.5 * AIR_DENSITY * BALL_VOLUME; // 0.003415 kg

export const BALL_PHYSICS_HZ = 360;
export const FIXED_DT = 1 / BALL_PHYSICS_HZ; // 360Hz ultra-high-frequency deterministic sub-step (s)
export const MAX_PHYSICS_SUBSTEPS = 18;

export const GOALPOST_RADIUS = 0.06; // m (D_post = 0.120m -> R_p = 0.060m)
/** Exact Master Spec Section 2.4 Goal Frame Axis Coordinates: outer post face flush with +-52.500m, inner face at +-3.660m, crossbar soffit at 2.440m */
export const GOALPOST_AXIS_X = PITCH_HALF_L - GOALPOST_RADIUS; // 52.440 m
export const GOALPOST_AXIS_Z = GOAL_HALF_W + GOALPOST_RADIUS; // 3.720 m
export const CROSSBAR_AXIS_Y = GOAL_HEIGHT + GOALPOST_RADIUS; // 2.500 m
export const GOALPOST_RESTITUTION = 0.78;
export const GOALPOST_FRICTION_DRY = 0.25;
export const GOALPOST_FRICTION_WET = 0.14;
export const TURF_BOUNCE_FRICTION = 0.56; // crisp spin-coupled turf bounce grip
export const TURF_SLIDE_FRICTION = 0.35; // smooth kinetic skid-to-roll transition
export const TURF_ROLL_DECEL = 0.70; // m/s^2 smooth championship hybrid grass roll deceleration
export const TURF_STOP_SPEED = 0.04; // m/s clean rest threshold

/** Collision Resolution Mastery v1.1 & Rigid-Body Solver Constants */
export const COLLISION_PGS_ITERATIONS = 16;
export const COLLISION_SLOP = 0.001;
export const COLLISION_BAUMGARTE_BETA = 0.54;
export const COLLISION_COINCIDENT_EPS = 1e-4;
export const COLLISION_MAX_BRACED_MASS_MULT = 2.85;
export const COLLISION_SHOULDER_MU = 0.11;
export const COLLISION_PLAYER_RESTITUTION = 0.22;
export const COLLISION_SLIDE_HEIGHT_M = 0.58;
export const COLLISION_MAX_SUBSTEP_BOUNCES = 3;
export const COLLISION_MAX_CONTACTS = 128;
export const COLLISION_CCD_DEFLECT_MIN_SPEED = 2.4;
export const COLLISION_EXTERIOR_NET_RESTITUTION = 0.12; // e_net in [0.075, 0.140] (>= 98% kinetic energy dissipation)

export const COLLISION_BODY_ZONE_PARAMS = {
  LEGS: { e: 0.30, mu: 0.36 },
  TORSO: { e: 0.22, mu: 0.42 },
  HEAD: { e: 0.28, mu: 0.32 },
} as const;

export interface TurfSurfaceProfile {
  label: string;
  restitutionBase: number;
  restitutionSpeedSlope: number;
  restitutionMin: number;
  bounceFriction: number;
  slideFriction: number;
  rollDecel: number;
  cleatGripScale: number;
  tangentialRestitution: number;
}

export const TURF_SURFACE_PROFILES: Record<TurfSurfacePreset, TurfSurfaceProfile> = {
  [TurfSurfacePreset.DRY_GRASS]: {
    label: 'Dry Turf',
    restitutionBase: 0.635,
    restitutionSpeedSlope: 0.0045,
    restitutionMin: 0.36,
    bounceFriction: TURF_BOUNCE_FRICTION,
    slideFriction: TURF_SLIDE_FRICTION,
    rollDecel: TURF_ROLL_DECEL,
    cleatGripScale: 1.0,
    tangentialRestitution: 0.22,
  },
  [TurfSurfacePreset.WET_GRASS]: {
    label: 'Wet Pitch',
    restitutionBase: 0.625,
    restitutionSpeedSlope: 0.004,
    restitutionMin: 0.35,
    bounceFriction: 0.20, // watered slick stadium grass (retains >= 91% speed on 12.7 deg skimming pass)
    slideFriction: 0.14,
    rollDecel: 0.60,
    cleatGripScale: 0.89,
    tangentialRestitution: 0.08,
  },
  [TurfSurfacePreset.ARTIFICIAL]: {
    label: 'Artificial 4G',
    restitutionBase: 0.65,
    restitutionSpeedSlope: 0.005,
    restitutionMin: 0.38,
    bounceFriction: 0.56,
    slideFriction: 0.30,
    rollDecel: 0.92,
    cleatGripScale: 1.04,
    tangentialRestitution: 0.20,
  },
};

/** +25% Taller (1.7625) & +10% Thicker (1.518) Athlete Proportions with unchanged locomotion/sprint speeds */
export const PLAYER_HEIGHT_SCALE = 1.7625;
export const PLAYER_WIDTH_SCALE = 1.518;
export const PLAYER_SCALE = PLAYER_WIDTH_SCALE; // 1.518 proportional torso & limb thickness scale
/** Baseline anthropometric locomotion scale (locked so player stature calibration does NOT alter normal running pace or sprints) */
export const STATURE_LOCOMOTION_SCALE = 0.98;
/** +15% faster global gameplay tempo (0.68425 * 1.15 = 0.7868875x simulation speed) while preserving exact SI physics ratios */
export const GAMEPLAY_TEMPO_SCALE = 0.7868875;
/** Seconds of zero user keyboard/controller input before AI takes over HOME team autonomously */
export const USER_IDLE_AI_TAKEOVER_SECONDS = 3.0;

export const PLAYER_RADIUS = 0.33 * PLAYER_SCALE; // ~0.455m proportional athletic torso collision capsule radius
export const GRAVITY = 9.80665; // m/s^2 standard SI gravitational acceleration
export const BALL_GRAVITY = GRAVITY * 1.26; // ~12.356 m/s^2 weighty realistic match-ball gravity for crisp air drop & grounded bounces
export const BALL_EFFECTIVE_GRAVITY =
  ((BALL_MASS - AIR_DENSITY * BALL_VOLUME) / (BALL_MASS + BALL_ADDED_FLUID_MASS)) * BALL_GRAVITY; // ~12.066 m/s^2 (Archimedean buoyancy + added fluid mass)
export const PLAYER_JUMP_GRAVITY = 15.8;

/** Phase 2 Biomechanical Locomotion, Cleat Friction-Circle & Dual-Reservoir Fatigue Constants */
export const MU_CLEAT_BASE = 2.25; // Firm hybrid grass peak cleat traction (||a_xz|| <= mu_eff * (g + a_y)) for tight, sudden cuts
export const BRAKING_CUT_MIN_SPEED = 2.4; // m/s threshold for automatic plant-and-cut braking
export const BRAKING_CUT_COS_THRESHOLD = Math.cos((100 * Math.PI) / 180); // > 100° divergence (~ -0.1736)
export const BRAKING_CUT_PELVIS_CROUCH = 0.025; // meters upright pelvis crouch during plant-and-cut step
export const MAX_CENTRIPETAL_LEAN_RAD = 0.14; // radians upright rigid body banking clamp
export const MAX_TORSO_TWIST_RAD = (42 * Math.PI) / 180; // ±42° upper-torso twist relative to pelvis
export const MAX_HEAD_YAW_RAD = (76 * Math.PI) / 180; // ±76° cervical head-turn yaw relative to torso
export const MAX_HEAD_PITCH_RAD = (44 * Math.PI) / 180;
export const ANAEROBIC_RECOVERY_PER_SEC = 0.09; // +0.09/s smooth aerobic recovery rate
export const WORK_FATIGUE_PER_JOULE = 1.8e-7; // full-match endurance: gradual cumulative work decay across entire match

/** Locomotion multipliers: +20% faster sprints ONLY (3.105 * 1.20 = 3.726) without changing game tempo, ball speed, or normal walk/jog pace */
export const OFF_BALL_SPEED_MULTIPLIER = 1.12;
export const SPRINT_SPEED_MULTIPLIER = 3.726;
export const JOG_CRUISE_SPEED_SCALE = 0.505;
export const GAME_PACE_SCALE = 0.85; // calmer open-play tempo without slowing sprints
export const BALL_SPEED_SCALE = 0.92; // +15% general ball speed (0.80 * 1.15 = 0.92) without changing game tempo or sprints
export const AIRBORNE_BALL_SPEED_BOOST = 1.20; // +20% faster airborne flight & reduced in-air slowdown
export const HIT_CONTROL_EFFORT_SCALE = 1.10; // 10% slower (more athletic effort) hitting & controlling
export const FIRST_TOUCH_CONTROL_SCALE = 0.68; // 15% faster first touch trap & move transition

/** 5 minutes real-time gameplay per half (300 seconds) */
export const HALF_DURATION_SECONDS = 300;

export const DIFFICULTY_CONFIGS: Record<DifficultyLevel, DifficultyConfig> = {
  [DifficultyLevel.AMATEUR]: {
    label: 'Amateur',
    subtitle: 'Measured AI pressing, readable runner tracking & generous passing lanes',
    aiSpeedMultiplier: 0.9,
    aiReactionInterval: 0.48,
    aiPassAccuracy: 0.85,
    aiShootRange: 17.0,
    aiPressingRadius: 11.0,
    gkReflexSpeed: 5.4,
    gkReach: 1.55,
  },
  [DifficultyLevel.SEMI_PRO]: {
    label: 'Normal',
    subtitle: 'Authentic FIFA match tempo, active pressing, ball shielding & lane defense',
    aiSpeedMultiplier: 0.99,
    aiReactionInterval: 0.3,
    aiPassAccuracy: 0.92,
    aiShootRange: 21.5,
    aiPressingRadius: 14.0,
    gkReflexSpeed: 6.8,
    gkReach: 1.82,
  },
  [DifficultyLevel.WORLD_CLASS]: {
    label: 'Hard',
    subtitle: 'Relentless coordinated pressing, instant runner tracking, slide blocks & clinical finishing',
    aiSpeedMultiplier: 1.06,
    aiReactionInterval: 0.19,
    aiPassAccuracy: 0.98,
    aiShootRange: 26.5,
    aiPressingRadius: 16.8,
    gkReflexSpeed: 8.2,
    gkReach: 2.08,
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
  /** Athlete body mass strictly within 70..88 kg archetype envelope */
  homeMassKg: number;
  awayMassKg: number;
  /** Athlete stature strictly within 1.70..1.94 m archetype envelope */
  homeHeightM: number;
  awayHeightM: number;
  homeStrength: number;
  awayStrength: number;
  passPower: number;
  shotPower: number;
}

/** 11v11 4-3-3 Tactical Formation Roster — Authentic Athlete Weights (70–88 kg), Heights (1.70–1.94 m) & Power */
export const FORMATION_433: RosterTemplate[] = [
  {
    shirtNumber: 1,
    homeName: 'V. Becker',
    awayName: 'M. Oblak',
    role: PlayerRole.GK,
    normX: -0.94,
    normZ: 0.0,
    baseSpeed: 3.55,
    homeMassKg: 88,
    awayMassKg: 87,
    homeHeightM: 1.93,
    awayHeightM: 1.88,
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
    homeHeightM: 1.81,
    awayHeightM: 1.82,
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
    homeHeightM: 1.87,
    awayHeightM: 1.92,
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
    homeHeightM: 1.9,
    awayHeightM: 1.88,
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
    homeHeightM: 1.83,
    awayHeightM: 1.8,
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
    homeHeightM: 1.91,
    awayHeightM: 1.88,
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
    homeMassKg: 70,
    awayMassKg: 78,
    homeHeightM: 1.78,
    awayHeightM: 1.82,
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
    homeHeightM: 1.84,
    awayHeightM: 1.86,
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
    awayMassKg: 70,
    homeHeightM: 1.78,
    awayHeightM: 1.76,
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
    homeHeightM: 1.88,
    awayHeightM: 1.76,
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
    homeHeightM: 1.94,
    awayHeightM: 1.78,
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
    title: '120Hz 6-DOF Aerodynamic Ball Solver, GK Dive Reach & Precision Heading',
    duration: '1 Hour (03:00 – 04:00)',
    status: 'completed',
    deliverables: [
      '120Hz fixed-timestep RK2 + swept-sphere CCD 6-DOF ball physics (m = 0.43 kg, r = 0.11 m, I = 0.4 mr²)',
      'Turbulent drag-crisis curve (Cd 0.47 → 0.21), deterministic knuckleball vortex wobble & full 3D Magnus (ω × v) tensor',
      'Spin-coupled oblique turf Coulomb bounce, skid-to-roll grass transition & locked axis-angle quaternion seam sync',
      '3D cylindrical goalpost/crossbar ricochets (r = 0.06 m, e = 0.78) & 4-plane viscoelastic net energy dissipation',
      '6-DOF ballistic goalkeeper dive prediction, anatomical 3D glove reach/parry saves & precision aerial jumping headers',
    ],
  },
  {
    phase: 5,
    title: 'Biomechanical CoM Locomotion, Traction Circle, 2-Bone Plant-Foot IK & Dual-Reservoir Stamina',
    duration: '1 Hour (04:00 – 05:00)',
    status: 'completed',
    deliverables: [
      'Force-driven Newtonian CoM locomotion (70–88 kg, 1.70–1.94 m) with directional pelvis propulsion envelopes (100% / 78% / 58%)',
      'Turf cleat friction-circle turning radius (μ = 0.88), automatic >105° plant-and-cut braking crouch & centripetal lean banking',
      'Speed-coupled stride oscillator, world-space stance-foot pinning & zero-GC 2-bone analytical hip-knee-ankle IK',
      'Tri-partite angular decoupling: torque-limited pelvisYaw, ±42° upper-torso twist & ±65° autonomous head-scan gimbal',
      'Dynamic CoM support-polygon balance, off-balance recovery footwork & dual-reservoir anaerobic/match stamina physiology',
    ],
  },
  {
    phase: 6,
    title: 'FC IQ Tactical AI Brain, Pitch Control, Hungarian Marking & Halftime Director',
    duration: '1 Hour (05:00 – 06:00)',
    status: 'completed',
    deliverables: [
      '10Hz Spearman Pitch Control (12x8 Float32Array), Karun Singh xT, IMPECT Packing & IFAB Law 11 offside tracker',
      'O(N³) Kuhn-Munkres Hungarian 10x10 marking with switch hysteresis & predictive goal-side switching + Player-Lock',
      'FC IQ asymmetric 4-3-3 ↔ 3-2-2-3 morphing, Sweeper-GK bisector geometry, set-piece routines & 5.5s Gegenpress trap',
      'Toggleable radar PPCF heatmap / offside / marking overlay [T], HOME Build-Up [B] & Line-Height [[ / ]] hotkeys',
      'Server-side /api/tactics/halftime tactical director adjusting Athletic AI for the 2nd half',
    ],
  },
];
