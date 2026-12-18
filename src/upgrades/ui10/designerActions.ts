import { getGiftedSkillRankZeroGC, GiftedSkillId, readLiveSkillsZeroGC } from '../../game/skills';
import { PlayerState } from '../../game/types';
import { clampUi10 } from './designerCore';
import * as U from './designerTypes';

const _HOOKS_SCRATCH: U.Ui10SkillVisualHooks = {
  strikeWhipSpeedMult: 1.0,
  hipTorqueAmpMult: 1.0,
  skillFeintCadenceMult: 1.0,
  jockeyShuffleHz: 10.5,
  cleatGougeIntensityMult: 1.0,
  magnusRibbonGlowMult: 1.0,
};

export function computeUi10SkillVisualHooksZeroGC(
  p: PlayerState,
  out = _HOOKS_SCRATCH
): U.Ui10SkillVisualHooks {
  const l = readLiveSkillsZeroGC(p);
  const whip = getGiftedSkillRankZeroGC(l, GiftedSkillId.WHIP_CURVE_MAESTRO);
  const gyro = getGiftedSkillRankZeroGC(l, GiftedSkillId.GYROSCOPE_WHIP);
  const ankle = getGiftedSkillRankZeroGC(l, GiftedSkillId.ANKLE_ASSASSIN);
  const phantom = getGiftedSkillRankZeroGC(l, GiftedSkillId.PHANTOM_GRAVITY);
  const nitrous = getGiftedSkillRankZeroGC(l, GiftedSkillId.NITROUS_CLEATS);
  out.strikeWhipSpeedMult = clampUi10(1.0 + l.effFinishingNorm * 0.22 + gyro * 0.08, 0.92, 1.48);
  out.hipTorqueAmpMult = clampUi10(0.95 + l.effAgilityNorm * 0.24 + whip * 0.07, 0.88, 1.45);
  out.skillFeintCadenceMult = clampUi10(1.0 + l.effAgilityNorm * 0.28 + (ankle + phantom) * 0.06, 0.95, 1.56);
  out.jockeyShuffleHz = clampUi10(9.2 + l.effAgilityNorm * 3.4, 8.5, 13.5);
  out.cleatGougeIntensityMult = clampUi10(0.85 + l.brakingSpikeMult * 0.22 + nitrous * 0.08, 0.75, 1.55);
  out.magnusRibbonGlowMult = clampUi10(1.0 + whip * 0.14, 1.0, 1.6);
  return out;
}

export const UI10_UPGRADE_18_TASKS: readonly U.Ui10TaskSpec[] = [
  { id: 1, phase: 'PHASE_1A_DYNAMICS', agent: 'DDone', mdGroup: '01_Phase1A_Dynamics', submodules: ['dynamics/strikeTypes.ts', 'dynamics/strikeCore.ts', 'dynamics/strikeIK.ts'], exports: ['stepBilateralStrikeTriggersZeroGC', 'computeBilateralStrikePoseZeroGC', 'solveStandingPlantFootAnchorIKZeroGC'], spec: 'Replace right-leg-only kicks in PlayerMesh.ts with bilateral (-1 Left / +1 Right) 24-joint solvers across 9 DynamicStrikeArchetypes (Inside Pass, Driven Laces, Whip Finesse Curl, Trivela Slice, Lofted Ping, Chip Scoop, Scissor Volley, Bicycle, Diving Header) + world-pinned plant-leg 2-bone IK.' },
  { id: 2, phase: 'PHASE_1A_DYNAMICS', agent: 'DDone', mdGroup: '01_Phase1A_Dynamics', submodules: ['dynamics/skillMovesCore.ts', 'dynamics/skillMovesPoses.ts'], exports: ['stepMicroSkillMoveTriggersZeroGC', 'applyMicroSkillJointOverlayZeroGC', 'computeDynamicDribbleFootworkZeroGC'], spec: 'Procedural 24-joint 1v1 micro-skill overlays driven zero-GC by crossoverTimer, outerBrakeTimer & knockOnSurgeTimer: Step-Over, Body-Swerve, La Croqueta, Drag-Back, Elastico, Marseille Roulette & Knock-On chest drive.' },
  { id: 3, phase: 'PHASE_1A_DYNAMICS', agent: 'DDone', mdGroup: '01_Phase1A_Dynamics', submodules: ['dynamics/defensiveJockeyCore.ts', 'dynamics/aerialDuelPoses.ts'], exports: ['stepDefensiveJockeyAndAerialStateZeroGC', 'applyDefensiveJockeyJointPoseZeroGC', 'applyAerialShoulderDuelPoseZeroGC'], spec: 'Low-CoM split-step defensive jockey contain shuffle (8.5..13.5Hz balls-of-feet footwork, widened hip abduction, hip-crossover backpedal, hands-behind-back shot-block brace) + airborne shoulder-duel leverage.' },
  { id: 4, phase: 'PHASE_1A_DYNAMICS', agent: 'DDone', mdGroup: '01_Phase1A_Dynamics', submodules: ['dynamics/celebrationCore.ts', 'dynamics/celebrationPoses.ts'], exports: ['stepGoalCelebrationAndReactionsZeroGC', 'applyCelebrationJointChoreoZeroGC'], spec: 'Full 22-player GOAL_CELEBRATION choreography: scorer Knee-Slide (stamping twin turf trenches), Corner-Leap Fist-Pump or Signature Arms-Crossed; nearest 3 teammates clap/converge; beaten rivals show hands-on-knees/skyward dejection.' },
  { id: 5, phase: 'PHASE_1A_DYNAMICS', agent: 'DDone', mdGroup: '01_Phase1A_Dynamics', submodules: ['three/playerRigShadows.ts', 'three/playerRigUpdater.ts', 'three/PlayerMesh.ts'], exports: ['createPlayerRig', 'updatePlayerRig', 'getSharedContactShadowTexture'], spec: 'Modularized PlayerMesh upgrade integrating Tasks 1-4 bilateral kinematics, 3-lobe grounded contact AO shadows (left cleat + right cleat + pelvis core attenuating smoothly with pos.y; zero arcade ground rings), and PBR material hooks.' },
  { id: 6, phase: 'PHASE_1B_TEXTURES', agent: 'DDone', mdGroup: '02_Phase1B_Textures', submodules: ['textures/kitPbrGen.ts', 'textures/cleatGlovePbrGen.ts', 'textures/athleteWearShader.ts'], exports: ['getProKitTexturesPBR', 'getProCleatTexturesPBR', 'getProGloveTexturesPBR', 'applyUpgradedAthleteWearShader'], spec: 'Cached zero-GC procedural PBR generators: 1024x1024 jacquard kits + laser micro-pores + Sobel crest/number normal maps, 512x512 speed-ribbed cleats + carbon soleplates, latex GK gloves, and anisotropic mud/sweat wear shader.' },
  { id: 7, phase: 'PHASE_1B_TEXTURES', agent: 'DDone', mdGroup: '02_Phase1B_Textures', submodules: ['textures/turfScuffCanvas.ts', 'textures/turfGlslChunks.ts', 'three/GrassShader.ts'], exports: ['createGrassPitch', 'GrassPitchHandle'], spec: 'Activate 512x512 RGBA persistent scuff/divot/slide-trench CanvasTexture on PP1.1 pitch, sample uScuffTex in GLSL, add 22-player cleat contact AO, wet puddle ripples & 6,400 wind-parted tufts.' },
  { id: 8, phase: 'PHASE_1B_TEXTURES', agent: 'DDone', mdGroup: '02_Phase1B_Textures', submodules: ['textures/matchBallPbr.ts'], exports: ['createProMatchBallMaterialsPBR', 'updateMatchBallSpinShaderUniforms'], spec: '2048x1024 thermal-bonded match ball PBR maps (albedo + roughness + Sobel micro-dimple/seam normal map + spin-coupled rim sheen).' },
  { id: 9, phase: 'PHASE_1B_TEXTURES', agent: 'DDone', mdGroup: '02_Phase1B_Textures', submodules: ['textures/ledPerimeterController.ts', 'textures/crowdWaveShader.ts'], exports: ['createDynamicLedPerimeterController', 'createAnimatedGrandstandMaterial'], spec: 'Event-reactive 1024x128 RGB LED perimeter ad-boards (LIVE_BRANDING scroll, GOAL_EXPLOSION gold/emerald strobe, GEGENPRESS_ALERT) + GPU-animated supporter bounce & camera flashbulb glints.' },
  { id: 10, phase: 'PHASE_2A_VFX', agent: 'DDtwo', mdGroup: '03_Phase2A_VfxShaders', submodules: ['vfx/kineticPitchShaders.ts', 'vfx/multiParticlePool.ts', 'three/VfxEmitters.ts'], exports: ['MultiEmitterVfxPool', 'KineticPitchVfxPool', 'SkidStampCallback'], spec: 'Activate KineticPitchVfxPool across all 8 KineticPitchVfxKind events with per-instance color/alpha ShaderMaterial + onSkid->stampScuff; upgrade MultiEmitterVfxPool to 512 velocity-stretched instances (divots, spray, sparks, breath mist, confetti).' },
  { id: 11, phase: 'PHASE_2A_VFX', agent: 'DDtwo', mdGroup: '03_Phase2A_VfxShaders', submodules: ['vfx/aerodynamicBallRibbon.ts', 'vfx/diegeticPitchReticles.ts'], exports: ['AerodynamicBallRibbonVfx', 'DiegeticPassAndAerialReticles'], spec: '28-segment zero-GC camera-billboarded aerodynamic ball ribbon + dual helical Magnus spin vortex filaments colored by BallSpinVisualRegime + gradient ground pass vector & pulsing dual-ring aerial drop reticle.' },
  { id: 12, phase: 'PHASE_2A_VFX', agent: 'DDtwo', mdGroup: '03_Phase2A_VfxShaders', submodules: ['vfx/catenaryGoalNet.ts', 'vfx/stadiumFloodlightAtmosphere.ts'], exports: ['createViscoelasticGoalAssembly', 'createStadiumAtmosphericFloodlights'], spec: '32x18 viscoelastic catenary hex-cord 3D goals with damped radial wave displacement, fwidth anti-aliased cords & post-clang harmonic vibration + SoftwareGL-safe floodlight shafts.' },
  { id: 13, phase: 'PHASE_2A_VFX', agent: 'DDtwo', mdGroup: '03_Phase2A_VfxShaders', submodules: ['vfx/broadcastGradeShader.ts', 'three/PostFXPipeline.ts'], exports: ['createPostFXPipeline', 'PostFXHandle'], spec: 'Add single-pass BroadcastGradeShaderPass after UnrealBloomPass (anamorphic vignette, trauma radial chromatic micro-fringe, curveCinematic speed pulse, luma sharpen) while keeping strict 0-FBO SoftwareGL bypass.' },
  { id: 14, phase: 'PHASE_2B_UI', agent: 'DDtwo', mdGroup: '04_Phase2B_UiAndIntegration', submodules: ['ui/BroadcastScorebug.tsx', 'ui/BioKineticPlayerCard.tsx', 'ui/HiDpiTacticalRadar.ts', 'components/MatchHUD.tsx'], exports: ['MatchHUD', 'syncLiveHudElements', 'formatMatchClock', 'HudLiveRefs'], spec: 'UEFA/FC27 glassmorphic Scorebug + Possession bar + TV Goal Lower-Third Wipe + restored 60Hz Dual-Reservoir Stamina & live On/Off-Ball W/S/A/E/D key matrix + Hi-DPI 224x144 Radar preserving 100% of MatchHUD data-testids.' },
  { id: 15, phase: 'PHASE_2B_UI', agent: 'DDtwo', mdGroup: '04_Phase2B_UiAndIntegration', submodules: ['ui/FormationMiniPitchSvg.tsx', 'components/TitleScreen.tsx'], exports: ['TitleScreen'], spec: 'Glassmorphic Matchday Pre-Match Hub with motion-animated 11-node SVG formation preview (4-3-3/4-2-3-1/3-5-2), live Turf Physics pills, AI Difficulty meters & 6-Phase Roadmap button preserving data-start & all testids.' },
  { id: 16, phase: 'PHASE_2B_UI', agent: 'DDtwo', mdGroup: '04_Phase2B_UiAndIntegration', submodules: ['ui/MatchComparisonBars.tsx', 'components/StatusModals.tsx', 'index.css'], exports: ['MatchStatusModal', 'RoadmapModal'], spec: 'Broadcast Match-Center Pause/Halftime/Fulltime modals with proportional head-to-head stat bars, Halftime Tactical Director line-height/trap diagram & glassmorphic CSS utilities preserving halftime-tactical-adjustment.' },
  { id: 17, phase: 'PHASE_2B_UI', agent: 'DDthree', mdGroup: '04_Phase2B_UiAndIntegration', submodules: ['three/stadiumCameraDirector.ts', 'three/StadiumScene.ts', 'App.tsx'], exports: ['createStadiumScene', 'detectSoftwareGl', 'StadiumSceneController'], spec: 'Master zero-GC 60fps scene & App wiring (<16.6ms budget): steps Ui10VisualDynamicsRuntimeSoA, enables ball & 3-lobe player contact shadows, routes scuffs, drives ribbons/reticles/nets/LEDs/PostFX & celebration camera.' },
  { id: 18, phase: 'PHASE_2B_UI', agent: 'DDthree', mdGroup: '04_Phase2B_UiAndIntegration', submodules: ['upgrades/ui10/ui10Integration.test.ts'], exports: [], spec: 'Deterministic Vitest/node:test suite verifying bilateral strike symmetry across 9 archetypes, zero NaNs, scuff ring bounds, Magnus spin regimes, SoftwareGL 0-FBO bypass, zero per-frame GC & 100% DOM testid parity.' },
] as const;
