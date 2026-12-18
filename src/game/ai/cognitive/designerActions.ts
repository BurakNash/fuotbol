import { computePhysicalCombatPower, getGiftedSkillRankZeroGC, GiftedSkillId, readLiveSkillsZeroGC } from '../../skills';
import { PlayerState } from '../../types';
import { clampCog } from './designerCore';
import * as T from './designerTypes';

const _s1: T.Layer1SpatialSkillHooks = { gridTier: 1, headScanFreqHz: 1, headScanArcRad: 1.8, lookaheadHorizonSec: 0.75, directionalRelevanceGain: 0.25, chronos4DActive: false };
const _s2: T.Layer1PressBreakSkillHooks = { decisionIntervalScale: 1, multiMarkerComposureMult: 1, executionSpeedBoostMult: 1, safeBackFootPrecisionBonus: 0, pressEscapeMoveUnlocked: false, shieldPushOffLeverage: 1.0 };
const _s3: T.Layer2StructureSkillHooks = { springTrianglePrecision: 0.75, aggroGravityRadiusM: 0, aggroGravityPullStrengthM: 0, oneTouchBounceDispersionScale: 1, maxSyncedBlindsideRuns: 1 };
const _s4: T.Layer2PenetrationSkillHooks = { sprintTorqueTauSec: 0.14, offsideMarginMeters: 0.45, blindspotDriftSpeedMps: 1.25, quantumShadowTurnPenaltySec: 0, vCutShearTractionMult: 1.95 };
const _s5: T.Layer3SlingshotSkillHooks = { reactionLatencySec: 0.068, directnessOverrideSec: 4, knockOnTopSpeedMult: 1.08, knockOnAccelMult: 1.1, longDrivenBouncePassBonus: 0 };
const _s6: T.Layer3IsolationDuelSkillHooks = { feintCoMPerturbationMeters: 0.14, defenderFreezeDurationSec: 0, outerCleatBrakeSpikeMult: 1, chopVelocityRetention01: 0.86, microDribbleTouchesPerSec: 2.4 };
const _s7: T.Layer4BallisticDeliverySkillHooks = { maxMagnusSpinRadS: 48, reverseMagnusSwerveGain: 0, disguisedHipMaxAngleRad: 0.18, topspinToBackspinStallActive: false, receiverVelvetRecoilScale: 1, receiverTrapAndDetonate: false };
const _s8: T.Layer4FinishingPoachSkillHooks = { shotExitVelocityMult: 1, boxDispersionMult: 1, offBalancePenaltyScale: 1, backswingFramesScale: 1, gkWeightShiftReadAccuracy01: 0.35, poacherReactionLatencySec: 0.16, poacherToePokeReachBonusM: 0 };

export function computeLayer1SpatialSkillHooksZeroGC(p: PlayerState, out = _s1): T.Layer1SpatialSkillHooks {
  const l = readLiveSkillsZeroGC(p);
  const c = getGiftedSkillRankZeroGC(l, GiftedSkillId.CHRONOS_VISION);
  out.gridTier = c >= 3 || l.effSpatialIqNorm >= 0.84 ? 2 : l.effSpatialIqNorm < 0.42 ? 0 : 1;
  out.headScanFreqHz = clampCog((0.68 + l.effSpatialIqNorm * 0.72) * l.headScanRateMult, 0.55, 2.35);
  out.headScanArcRad = clampCog(1.55 * l.headScanArcMult, 1.35, 2.52);
  out.lookaheadHorizonSec = c >= 4 ? 1.5 : clampCog(0.52 + l.effSpatialIqNorm * 0.54 + l.effAccelNorm * 0.14 + c * 0.08, 0.48, 1.42);
  out.directionalRelevanceGain = clampCog(0.18 + l.effSpatialIqNorm * 0.2, 0.15, T.L1_CARRIER_FACING_BOOST_MAX);
  out.chronos4DActive = c >= 4 || l.pass4DThreading > 0;
  return out;
}

export function computeLayer1PressBreakSkillHooksZeroGC(p: PlayerState, markers: number, out = _s2): T.Layer1PressBreakSkillHooks {
  const l = readLiveSkillsZeroGC(p);
  const m = getGiftedSkillRankZeroGC(l, GiftedSkillId.METRONOME_PULSE);
  const c = getGiftedSkillRankZeroGC(l, GiftedSkillId.CHRONOS_VISION);
  const sw = markers >= 2;
  out.executionSpeedBoostMult = m >= 4 && sw ? 1.2 : m >= 2 ? 1.08 : 1.0;
  out.decisionIntervalScale = clampCog((1.12 - 0.28 * l.effBallControlNorm - 0.18 * l.effPassingNorm) / out.executionSpeedBoostMult, 0.46, 1.15);
  out.multiMarkerComposureMult = m >= 4 && sw ? 1.32 : m >= 3 && sw ? 1.18 : clampCog(0.76 + 0.28 * l.effBallControlNorm, 0.72, 1.06);
  out.safeBackFootPrecisionBonus = clampCog(0.12 * l.effPassingNorm + 0.1 * l.effBallControlNorm, 0, 0.24) + (c >= 3 ? 0.14 : 0);
  out.pressEscapeMoveUnlocked = m >= 2 || l.effBallControlNorm >= 0.8;
  const combatPow = computePhysicalCombatPower(l.effStrengthScalar, p.massKg, p.balance, l.effBalanceNorm, p.matchStamina);
  out.shieldPushOffLeverage = clampCog(combatPow * (1.0 + (p.pushOffTimer > 0 ? p.pushOffStrength * 0.18 : 0)), 0.55, 1.65);
  return out;
}

export function computeLayer2StructureSkillHooksZeroGC(p: PlayerState, out = _s3): T.Layer2StructureSkillHooks {
  const l = readLiveSkillsZeroGC(p);
  const g = getGiftedSkillRankZeroGC(l, GiftedSkillId.CONDUCTORS_GRAVITY);
  out.springTrianglePrecision = clampCog(0.55 + 0.3 * l.effSpatialIqNorm + 0.15 * l.effPassingNorm + g * 0.05, 0.5, 1.15);
  out.aggroGravityRadiusM = g >= 1 ? 9.5 + g * 1.45 : 0; // Scaled +15% for 138m x 86.02m pitch
  out.aggroGravityPullStrengthM = g >= 4 ? T.L2_CONDUCTOR_MAX_PULL_OFFSET_M : g === 3 ? 1.65 : g === 2 ? 0.95 : g === 1 ? 0.45 : 0;
  out.oneTouchBounceDispersionScale = g >= 3 ? 0.58 : clampCog(1.12 - 0.38 * l.effPassingNorm, 0.68, 1.1);
  out.maxSyncedBlindsideRuns = g >= 4 ? 3 : g >= 2 ? 2 : 1;
  return out;
}

export function computeLayer2PenetrationSkillHooksZeroGC(p: PlayerState, out = _s4): T.Layer2PenetrationSkillHooks {
  const l = readLiveSkillsZeroGC(p);
  const gh = getGiftedSkillRankZeroGC(l, GiftedSkillId.GHOST_IN_THE_BLINDSPOT);
  const ni = getGiftedSkillRankZeroGC(l, GiftedSkillId.NITROUS_CLEATS);
  out.sprintTorqueTauSec = ni >= 4 ? 0.014 : clampCog(l.sprintTauSec * l.startupDelayMult * 0.65, 0.018, 0.16);
  out.offsideMarginMeters = clampCog(l.offsidePrecisionM, 0.16, 0.72);
  out.blindspotDriftSpeedMps = clampCog(1.1 + l.blindspotDriftBonus * 0.9, 1.05, 2.05);
  out.quantumShadowTurnPenaltySec = gh >= 4 ? 0.16 : gh === 3 ? 0.08 : 0;
  out.vCutShearTractionMult = clampCog(1.85 + l.effAccelNorm * 0.35 + (gh >= 3 ? 0.25 : 0), 1.8, 2.55);
  return out;
}

export function computeLayer3SlingshotSkillHooksZeroGC(p: PlayerState, out = _s5): T.Layer3SlingshotSkillHooks {
  const l = readLiveSkillsZeroGC(p);
  const sl = getGiftedSkillRankZeroGC(l, GiftedSkillId.SLINGSHOT_TRANSITION);
  const ni = getGiftedSkillRankZeroGC(l, GiftedSkillId.NITROUS_CLEATS);
  out.reactionLatencySec = clampCog(0.092 - 0.29 * (l.effSpatialIqNorm + l.effAnticipationNorm) - sl * 0.008, 0.008, T.L3_TURNOVER_REACTION_CEILING_SEC);
  out.directnessOverrideSec = T.L3_DIRECTNESS_OVERRIDE_DURATION_SEC;
  out.knockOnTopSpeedMult = clampCog(1.04 + l.effSpeedNorm * 0.05 + (sl >= 4 ? 0.14 : sl * 0.035) + (ni >= 3 ? 0.05 : 0), 1.04, 1.22);
  out.knockOnAccelMult = clampCog(1.08 + l.effAccelNorm * 0.08 + (sl >= 4 ? 0.15 : 0), 1.08, 1.28);
  out.longDrivenBouncePassBonus = sl >= 3 ? 0.28 : sl >= 1 ? 0.12 : 0;
  return out;
}

export function computeLayer3IsolationDuelSkillHooksZeroGC(p: PlayerState, out = _s6): T.Layer3IsolationDuelSkillHooks {
  const l = readLiveSkillsZeroGC(p);
  const ph = getGiftedSkillRankZeroGC(l, GiftedSkillId.PHANTOM_GRAVITY);
  const ak = getGiftedSkillRankZeroGC(l, GiftedSkillId.ANKLE_ASSASSIN);
  out.feintCoMPerturbationMeters = clampCog((0.1 + l.effAgilityNorm * 0.12 + ak * 0.045 + ph * 0.025) * T.L4_ATHLETE_WIDTH_SCALE, 0.09, 0.35);
  out.defenderFreezeDurationSec = ak >= 4 ? 0.21 : ph >= 4 ? 0.18 : ak === 3 || ph === 3 ? 0.11 : 0;
  out.outerCleatBrakeSpikeMult = l.brakingSpikeMult;
  out.chopVelocityRetention01 = l.crossoverVelRetention;
  out.microDribbleTouchesPerSec = ph >= 4 ? 4.2 : clampCog(2.1 * l.dribbleCadenceMult, 2.0, 4.0);
  return out;
}

export function computeLayer4BallisticDeliverySkillHooksZeroGC(p: PlayerState, r: PlayerState | null, out = _s7): T.Layer4BallisticDeliverySkillHooks {
  const pl = readLiveSkillsZeroGC(p);
  const rl = r ? readLiveSkillsZeroGC(r) : null;
  const wh = getGiftedSkillRankZeroGC(pl, GiftedSkillId.WHIP_CURVE_MAESTRO);
  const ch = getGiftedSkillRankZeroGC(pl, GiftedSkillId.CHRONOS_VISION);
  const vv = rl ? getGiftedSkillRankZeroGC(rl, GiftedSkillId.VELVET_VACUUM) : 0;
  out.maxMagnusSpinRadS = clampCog((36 + pl.effPassingNorm * 24) * pl.magnusSpinMult, 32, T.L4_MAX_MAGNUS_SPIN_RAD_S);
  out.reverseMagnusSwerveGain = Math.max(pl.passReverseMagnus, wh >= 3 ? 0.85 : 0);
  out.disguisedHipMaxAngleRad = ch >= 2 ? T.L4_DISGUISED_HIP_MAX_DELTA_RAD : clampCog(0.16 + pl.passDisguiseBonus * 0.55, 0.14, 0.68);
  out.topspinToBackspinStallActive = ch >= 4 || pl.pass4DThreading > 0;
  out.receiverVelvetRecoilScale = rl ? rl.firstTouchRecoilMult : 1.0;
  out.receiverTrapAndDetonate = vv >= 4 || Boolean(rl && rl.trapAndDetonateActive > 0);
  return out;
}

export function computeLayer4FinishingPoachSkillHooksZeroGC(p: PlayerState, out = _s8): T.Layer4FinishingPoachSkillHooks {
  const l = readLiveSkillsZeroGC(p);
  const ic = getGiftedSkillRankZeroGC(l, GiftedSkillId.ICE_VEIN_EXECUTIONER);
  const gy = getGiftedSkillRankZeroGC(l, GiftedSkillId.GYROSCOPE_WHIP);
  const bl = getGiftedSkillRankZeroGC(l, GiftedSkillId.BLOODHOUND_INSTINCT);
  out.shotExitVelocityMult = l.shotExitVelMult;
  out.boxDispersionMult = l.shotDispersionMult / Math.max(1.0, l.boxComposureMult * 0.85);
  out.offBalancePenaltyScale = l.offBalanceShotPenaltyMult;
  out.backswingFramesScale = gy >= 4 ? 0.5 : l.backswingWindupMult;
  out.gkWeightShiftReadAccuracy01 = ic >= 4 ? 0.98 : ic === 3 ? 0.82 : ic === 2 ? 0.68 : clampCog(0.28 + l.effFinishingNorm * 0.36, 0.25, 0.64);
  out.poacherReactionLatencySec = bl >= 4 ? 0 : clampCog(0.22 * l.looseBallReactionMult - bl * 0.025, 0.015, 0.24);
  out.poacherToePokeReachBonusM = (bl >= 3 ? 0.42 : bl >= 1 ? 0.16 : 0) * T.L4_ATHLETE_WIDTH_SCALE;
  return out;
}

export const COGNITIVE_PIPELINE_18_TASKS: readonly T.CognitiveTaskSpec[] = [
  { id: 1, layer: 1, sub: 1, mdFile: '01_Layer1_Spatial_Perception_And_PressBreak_Evaluator.md', modulePath: 'layer1PitchControlGrid.ts', exports: ['stepLayer1PitchControlAndRsvZeroGC', 'sampleCognitiveRsvAtWorldXZ'], hooks: ['Spatial IQ', 'Acceleration', 'Chronos Vision'], spec: 'PP1.1 138x86.02m 22-player arrival field + cleat brake + reaction latency + r=0.15856m ball travel LUT + Zone-14 [25.5..44.5m] RSV heatmaps (12x8/28x19/56x38).' },
  { id: 2, layer: 1, sub: 1, mdFile: '01_Layer1_Spatial_Perception_And_PressBreak_Evaluator.md', modulePath: 'layer1LanePolygonsAndScan.ts', exports: ['computeUnobstructedPassPolygonZeroGC', 'updateDefenderCoverShadowConesZeroGC'], hooks: ['Spatial IQ', 'Chronos Vision'], spec: '36-ray unobstructed passing-lane polygons up to 58m, velocity-led defender cover-shadow cones, head-scan frequency & 4D lookahead clamped to PLAYABLE_BOUND_X/Z.' },
  { id: 3, layer: 1, sub: 2, mdFile: '01_Layer1_Spatial_Perception_And_PressBreak_Evaluator.md', modulePath: 'layer1PressBreakEvaluator.ts', exports: ['evaluateLayer1OnBallActionsZeroGC', 'countOpponentLinesBypassedZeroGC'], hooks: ['Ball Control', 'Passing', 'Metronome Pulse'], spec: 'Rank vertical pass, carry, 58m switch, 1v1 dribble, shot by RSV/xT + lines bypassed + numerical superiority + pushOff leverage vs rest-defense turnover risk.' },
  { id: 4, layer: 1, sub: 2, mdFile: '01_Layer1_Spatial_Perception_And_PressBreak_Evaluator.md', modulePath: 'layer1HipReadinessAndComposure.ts', exports: ['evaluateReceiverSafeBackFootZeroGC', 'applyMetronomeSwarmComposureZeroGC'], hooks: ['Ball Control', 'Passing', 'Metronome Pulse'], spec: 'Receiver Perfilarse safe back-foot vs hospital-pass risk & Metronome Pulse inverted multi-marker swarm composure.' },
  { id: 5, layer: 2, sub: 3, mdFile: '02_Layer2_Relational_Support_And_Blindspot_Seam_Coordinator.md', modulePath: 'layer2SupportGeometry.ts', exports: ['stepLayer2SupportTrianglesZeroGC', 'applyConductorsGravityPullZeroGC'], hooks: ['Spatial IQ', 'Passing', "Conductor's Gravity"], spec: 'PP1.1 dynamic 5-corridor (23.40m/7.84m) & >=7.6m carrier-halo support triangles, weak-side shifts & Conductor aggro pull.' },
  { id: 6, layer: 2, sub: 3, mdFile: '02_Layer2_Relational_Support_And_Blindspot_Seam_Coordinator.md', modulePath: 'layer2ThirdManCombinatorics.ts', exports: ['solveThirdManLookaheadChainsZeroGC', 'consumePreQueuedOneTouchLayoffZeroGC'], hooks: ['Spatial IQ', 'Passing', "Conductor's Gravity"], spec: '2-step up-back-through wall-pass lookahead solver & pre-queued <0.15s cushioned one-touch bounce layoffs.' },
  { id: 7, layer: 2, sub: 4, mdFile: '02_Layer2_Relational_Support_And_Blindspot_Seam_Coordinator.md', modulePath: 'layer2BlindspotSeamScanner.ts', exports: ['scanDefensiveSeamsAndBlindspotsZeroGC'], hooks: ['Acceleration', 'Anticipation', 'Ghost in the Blindspot'], spec: 'Dynamic offside line on 138m pitch, CB seam widths (>=3.2m) & defender neck/shoulder gaze vectors -> 100ms gaze-away seam detonation.' },
  { id: 8, layer: 2, sub: 4, mdFile: '02_Layer2_Relational_Support_And_Blindspot_Seam_Coordinator.md', modulePath: 'layer2DecoyAndOffsideSync.ts', exports: ['coordinatePenetrationAndDecoyRunsZeroGC', 'stepHardVCutSeparationZeroGC'], hooks: ['Acceleration', 'Anticipation', 'Ghost in the Blindspot', 'Nitrous Cleats'], spec: 'Pair primary seam runners with sacrificial SGG decoy sprints, CB pinning holds, hard V-cut separation & passer-backswing-synced offside breaks.' },
  { id: 9, layer: 2, sub: 4, mdFile: '02_Layer2_Relational_Support_And_Blindspot_Seam_Coordinator.md', modulePath: 'layer2BoxArrivalCoordinator.ts', exports: ['assignStaggeredPenaltyBoxRunsZeroGC'], hooks: ['Spatial IQ', 'Anticipation', 'Acceleration'], spec: 'PP1.1 quota-aligned 4-slot box runs: ST/#10/far-WG crash near/far/6yd while Slot 3 CM trailer holds D-arc at L2_BOX_D_TRAILER_OFFSET_M (26.85m).' },
  { id: 10, layer: 3, sub: 5, mdFile: '03_Layer3_Turnover_Slingshot_And_1v1_Isolation_Duel_Solver.md', modulePath: 'layer3TurnoverSlingshot.ts', exports: ['detectTurnoverAndTriggerSlingshotZeroGC'], hooks: ['Speed', 'Acceleration', 'Passing', 'Slingshot Transition'], spec: '<=95ms turnover interrupt quantifying 138m recovery zones, trapped opponents, open grass & stamina -> 4s directness override.' },
  { id: 11, layer: 3, sub: 5, mdFile: '03_Layer3_Turnover_Slingshot_And_1v1_Isolation_Duel_Solver.md', modulePath: 'layer3CounterRunwaysAndSurge.ts', exports: ['assignCounterattackRunwaysZeroGC', 'evaluateEarlySlingshotThroughBallZeroGC'], hooks: ['Speed', 'Acceleration', 'Passing', 'Slingshot Transition'], spec: '4 vertical sprint-runway assignments on 86.02m width, early space-leading through-balls & >=5.2m runway knock-on surge.' },
  { id: 12, layer: 3, sub: 6, mdFile: '03_Layer3_Turnover_Slingshot_And_1v1_Isolation_Duel_Solver.md', modulePath: 'layer3IsolationBiomechReader.ts', exports: ['evaluate1v1IsolationAndMarkerCoMZeroGC'], hooks: ['Agility', 'Balance', 'Ball Control'], spec: '1v1 isolation detector calibrated to PLAYER_HEIGHT_SCALE/PLAYER_WIDTH_SCALE Hof XcoM support polygon, slideTimer & pushOffTimer.' },
  { id: 13, layer: 3, sub: 6, mdFile: '03_Layer3_Turnover_Slingshot_And_1v1_Isolation_Duel_Solver.md', modulePath: 'layer3WeightShiftDuelSolver.ts', exports: ['step1v1WeightShiftExploitationZeroGC'], hooks: ['Agility', 'Balance', 'Ball Control', 'Phantom Gravity', 'Ankle Assassin'], spec: 'Timed shoulder-drop feints, zero-radius outer-cleat brakes, hesitation burst sprints & inside-boot shooting-lane chops.' },
  { id: 14, layer: 4, sub: 7, mdFile: '04_Layer4_Ballistic_IK_BoxChaos_Finishing_VFX_And_Tests.md', modulePath: 'layer4TrajectorySynthesisIK.ts', exports: ['solveBallisticPassDeliveryIKZeroGC'], hooks: ['Passing', 'Whip-Curve Maestro', 'Velvet Vacuum'], spec: 'PP1.1 6-DOF inverse ballistics synced with BALL_BALLISTIC_MASS, steep-bounce damp & wy*=0.88 settling <21.35 m/s into stride.' },
  { id: 15, layer: 4, sub: 8, mdFile: '04_Layer4_Ballistic_IK_BoxChaos_Finishing_VFX_And_Tests.md', modulePath: 'layer4BoxChaosFinishing.ts', exports: ['solveBoxChaosShotWindowZeroGC'], hooks: ['Finishing', 'Balance', 'Ice-Vein Executioner', 'Gyroscope Whip'], spec: '60-cell goal-mouth xG inside 28.5m vs PP1.1 scaled block cones (slide<=0.48m), GK rush/split-step & poise -> strike or cutback.' },
  { id: 16, layer: 4, sub: 8, mdFile: '04_Layer4_Ballistic_IK_BoxChaos_Finishing_VFX_And_Tests.md', modulePath: 'layer4SecondBallPoaching.ts', exports: ['routeSecondBallPoachersZeroGC'], hooks: ['Anticipation', 'Bloodhound Instinct'], spec: 'Predict GK parry & cylindrical post ricochet (r_ball=0.15856m, r_post=0.11232m, e=0.78) to route quota-safe loose-ball poachers.' },
  { id: 17, layer: 4, sub: 8, mdFile: '04_Layer4_Ballistic_IK_BoxChaos_Finishing_VFX_And_Tests.md', modulePath: 'attackingCognitivePipeline.ts', exports: ['stepAttackingCognitivePipelineZeroGC', 'applyCognitiveCarrierExecutionZeroGC'], hooks: ['FIXED_DT', 'RealismRuntime'], spec: 'Master 4-Layer 120Hz zero-GC orchestrator (<1.2ms), curveCinematicTimer sync, 24-joint rig poses, GLSL overlays & HUD telemetry.' },
  { id: 18, layer: 4, sub: 8, mdFile: '04_Layer4_Ballistic_IK_BoxChaos_Finishing_VFX_And_Tests.md', modulePath: 'attackingCognitivePipeline.test.ts', exports: [], hooks: ['Mulberry32', 'RECEIVER_TRAP_MAX_SPEED'], spec: 'Deterministic Vitest/node:test suite using PITCH_HALF_L-relative coordinates verifying PP1.1 geometry, D2 symmetry, <22.5 m/s ceiling & zero GC.' },
] as const;
