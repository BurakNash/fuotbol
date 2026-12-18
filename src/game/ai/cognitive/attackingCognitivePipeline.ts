import { BALL_RADIUS, FIXED_DT, PITCH_HALF_L, PLAYER_HEIGHT_SCALE } from '../../constants';
import {
  clamp,
  distXZ,
  getAttackDir,
  isBallAirborneOnBellyOrChestZeroGC,
  queueOrPerformBallActionWithTurnZeroGC,
  wrapAngle,
} from '../../physics';
import {
  getOrCreateRealismRuntime,
  getPlayerSlot,
  pushVfxEventZeroGC,
  setBootContactTargetZeroGC,
  surfaceTurfVfxKind,
} from '../../realismRuntime';
import { getMatchRng } from '../../refereeFSM';
import {
  evaluatePassDispersionZeroGC,
  readLiveSkillsZeroGC,
  syncPlayerSkillsRuntimeZeroGC,
} from '../../skills';
import {
  ActionType,
  BodyGestureType,
  MatchEngineState,
  PlayerAnimAction,
  PlayerRole,
  PlayerState,
  TacticalIntent,
  TeamSide,
  TurfSurfacePreset,
  Vec3,
} from '../../types';
import { AIBrainRuntime, getOrCreateRuntime, getPlayerByGlobalSlot } from '../types';
import { computeLayer4FinishingPoachSkillHooksZeroGC } from './designerActions';
import {
  clampCog,
  getCanonicalSlot22,
  getOrCreateCognitivePipelineSoA,
  getReadOnlyCognitivePipelineSoA,
} from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  COGNITIVE_FRAME_BUDGET_MS,
  CognitiveCarrierDirective,
  CognitiveLayerId,
  CognitiveOffBallDirective,
  FinishingStrikeKind,
  L4_MAX_POACHER_ROUTES,
  MicroDuelMoveKind,
  OnBallActionKind,
  PassDeliveryArchetype,
  SpatialGridResolutionTier,
} from './designerTypes';
import {
  buildLayer1CarrierDirectiveZeroGC,
  stepLayer1CognitivePipelineZeroGC,
} from './layer1Index';
import {
  buildLayer2OffBallDirectiveZeroGC,
  maybeOverrideCarrierWithThirdManLayoffZeroGC,
  stepLayer2CognitivePipelineZeroGC,
} from './layer2Index';
import {
  overrideCarrierWithLayer3TransitionOrDuelZeroGC,
  overrideOffBallWithLayer3SlingshotRunwayZeroGC,
  stepLayer3CognitivePipelineZeroGC,
} from './layer3Index';
import { BoxFinishingDecision, solveBoxChaosShotWindowZeroGC } from './layer4BoxChaosFinishing';
import { routeSecondBallPoachersZeroGC } from './layer4SecondBallPoaching';
import { solveBallisticPassDeliveryIKZeroGC } from './layer4TrajectorySynthesisIK';

export interface CognitiveRigPoseModifiers {
  hasDisguisedPelvisOverride: boolean;
  disguisedPelvisYawRad: number;
  extraThoracicCoilRad: number;
  predatorCrouchBoost01: number;
  strikeBackswingSpeedMult: number;
}
const _rigOut: CognitiveRigPoseModifiers = {
  hasDisguisedPelvisOverride: false,
  disguisedPelvisYawRad: 0,
  extraThoracicCoilRad: 0,
  predatorCrouchBoost01: 0,
  strikeBackswingSpeedMult: 1.0,
};

export interface CognitivePipelineTelemetry {
  homeGridTier: SpatialGridResolutionTier;
  awayGridTier: SpatialGridResolutionTier;
  homeSelectedAction: OnBallActionKind;
  awaySelectedAction: OnBallActionKind;
  homeThirdManActive: boolean;
  awayThirdManActive: boolean;
  homeSlingshotSec: number;
  awaySlingshotSec: number;
  homeDuelMove: MicroDuelMoveKind;
  awayDuelMove: MicroDuelMoveKind;
  homeDeliveryArchetype: PassDeliveryArchetype;
  homeStrikeKind: FinishingStrikeKind;
  homeActivePoachers: number;
  totalPipelineMs: number;
}
const _telOut: CognitivePipelineTelemetry = {
  homeGridTier: SpatialGridResolutionTier.STANDARD_28X19,
  awayGridTier: SpatialGridResolutionTier.STANDARD_28X19,
  homeSelectedAction: OnBallActionKind.HOLD_SHIELD,
  awaySelectedAction: OnBallActionKind.HOLD_SHIELD,
  homeThirdManActive: false,
  awayThirdManActive: false,
  homeSlingshotSec: 0,
  awaySlingshotSec: 0,
  homeDuelMove: MicroDuelMoveKind.NONE,
  awayDuelMove: MicroDuelMoveKind.NONE,
  homeDeliveryArchetype: PassDeliveryArchetype.ZIPPED_GROUND,
  homeStrikeKind: FinishingStrikeKind.NONE,
  homeActivePoachers: 0,
  totalPipelineMs: 0,
};

const _pipeFinOut: BoxFinishingDecision = {
  shouldExecute: false,
  strikeKind: FinishingStrikeKind.NONE,
  aimWorldX: 0,
  aimWorldY: 0.5,
  aimWorldZ: 0,
  launchVelX: 24,
  launchVelY: 2,
  launchVelZ: 0,
  spinX: 0,
  spinY: 0,
  spinZ: 0,
  cutbackReceiverId: null,
  expectedGoalProb: 0,
};

export const COGNITIVE_DIEGETIC_OVERLAY_GLSL = /* glsl */ `
uniform vec4 uCognitiveRingOriginRadius;
uniform vec4 uCognitiveRingColorAlpha;
uniform float uCognitivePulsePhase;
vec4 sampleCognitiveTacticalGlow(vec2 worldXZ, vec4 baseTurfColor) {
  float dist = length(worldXZ - uCognitiveRingOriginRadius.xy);
  float radius = max(0.25, uCognitiveRingOriginRadius.z);
  float ringBand = smoothstep(radius, radius - 0.18, dist) * smoothstep(radius - 0.48, radius - 0.22, dist);
  float innerPulse = (0.35 + 0.25 * sin(uCognitivePulsePhase * 6.28318)) * smoothstep(radius, 0.0, dist);
  float mask = clamp((ringBand + innerPulse) * uCognitiveRingColorAlpha.a, 0.0, 0.85);
  return vec4(mix(baseTurfColor.rgb, uCognitiveRingColorAlpha.rgb, mask), baseTurfColor.a);
}
`;

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : 0;
}

export function stepAttackingCognitivePipelineZeroGC(
  state: MatchEngineState,
  brainRt: AIBrainRuntime = getOrCreateRuntime(state),
  dt: number = FIXED_DT
): AttackingCognitivePipelineSoA {
  const pipe = getOrCreateCognitivePipelineSoA(state);
  if (pipe.lastSteppedTick === state.tickCount && dt === 0) return pipe;

  const t0 = nowMs();
  syncPlayerSkillsRuntimeZeroGC(state, dt);

  if (dt > 0 && pipe.overlays.count > 0) {
    let alive = 0;
    const cap = pipe.overlays.ttlSec.length;
    for (let i = 0; i < pipe.overlays.count; i++) {
      const idx = (pipe.overlays.head + i) % cap;
      pipe.overlays.ttlSec[idx] = Math.max(0, pipe.overlays.ttlSec[idx] - dt);
      if (pipe.overlays.ttlSec[idx] > 0.001) alive++;
    }
    if (alive === 0) {
      pipe.overlays.head = 0;
      pipe.overlays.tail = 0;
      pipe.overlays.count = 0;
    }
  }

  let possTeam = state.ball.lastTouchTeam;
  let carrier: PlayerState | null = null;
  if (state.ball.ownerId !== null) {
    for (let i = 0; i < state.players.length; i++) {
      if (state.players[i].id === state.ball.ownerId) {
        carrier = state.players[i];
        possTeam = carrier.team;
        break;
      }
    }
  } else if (state.ball.targetReceiverId !== null && state.ball.inGoalNet === null) {
    for (let i = 0; i < state.players.length; i++) {
      if (state.players[i].id === state.ball.targetReceiverId) {
        possTeam = state.players[i].team;
        break;
      }
    }
  }

  if (
    pipe.lastSteppedTick < 0 ||
    state.tickCount - pipe.lastSteppedTick >= 6 ||
    pipe.totalPipelineMs < COGNITIVE_FRAME_BUDGET_MS * 0.75
  ) {
    stepLayer1CognitivePipelineZeroGC(state, brainRt, pipe, possTeam, dt);
  }
  stepLayer2CognitivePipelineZeroGC(state, brainRt, pipe, possTeam, dt);
  stepLayer3CognitivePipelineZeroGC(state, brainRt, pipe, possTeam, dt);

  if (carrier) {
    const boxDec = solveBoxChaosShotWindowZeroGC(state, brainRt, pipe, carrier, _pipeFinOut);
    routeSecondBallPoachersZeroGC(state, brainRt, pipe, possTeam, boxDec);

    const tIdx: 0 | 1 = possTeam === TeamSide.HOME ? 0 : 1;
    const rec = getPlayerByGlobalSlot(
      state.players,
      pipe.layer1PressBreak.selectedReceiverSlot2[tIdx]
    );
    if (rec && rec.id !== carrier.id) {
      const act = pipe.layer1PressBreak.selectedActionKind2[tIdx];
      const swTx = pipe.layer1PressBreak.candTargetXZ64[tIdx * 32];
      const swTz = pipe.layer1PressBreak.candTargetXZ64[tIdx * 32 + 1];
      const cDir = getAttackDir(carrier.team);
      const swFwd = (swTx - carrier.pos.x) * cDir;
      const swLat = Math.abs(swTz - carrier.pos.z);
      const swDist = Math.hypot(swTx - carrier.pos.x, swTz - carrier.pos.z);
      const isFlankCrossPref =
        carrier.pos.x * cDir > 18.0 &&
        Math.abs(carrier.pos.z) > 13.5 &&
        Math.abs(swTz) < 16.0 &&
        swDist >= 9.0;
      const pref =
        isFlankCrossPref ||
        (act === OnBallActionKind.TEMPO_SWITCH && swDist >= 19.5 && (swLat >= 15.0 || swFwd >= 9.0))
          ? PassDeliveryArchetype.BACKSPIN_LOFT
          : act === OnBallActionKind.THROUGH_BALL || act === OnBallActionKind.TEMPO_SWITCH
            ? PassDeliveryArchetype.TOPSPIN_SKIP
            : PassDeliveryArchetype.ZIPPED_GROUND;
      solveBallisticPassDeliveryIKZeroGC(
        state,
        pipe,
        carrier,
        rec,
        swTx,
        swTz,
        pref
      );
    }
  } else {
    routeSecondBallPoachersZeroGC(state, brainRt, pipe, possTeam, null);
  }

  pipe.lastSteppedTick = state.tickCount;
  pipe.totalPipelineMs = Math.max(0, nowMs() - t0);
  return pipe;
}

const _velOvr: Vec3 = { x: 0, y: 0, z: 0 };
const _spnOvr: Vec3 = { x: 0, y: 0, z: 0 };

export function resolveCognitiveCarrierDirectiveZeroGC(
  state: MatchEngineState,
  brainRt: AIBrainRuntime,
  carrier: PlayerState,
  out: CognitiveCarrierDirective
): CognitiveCarrierDirective {
  const pipe = getOrCreateCognitivePipelineSoA(state);
  buildLayer1CarrierDirectiveZeroGC(state, pipe, carrier, out);
  maybeOverrideCarrierWithThirdManLayoffZeroGC(state, brainRt, pipe, carrier, out);
  overrideCarrierWithLayer3TransitionOrDuelZeroGC(state, brainRt, pipe, carrier, out);

  const boxDec = solveBoxChaosShotWindowZeroGC(state, brainRt, pipe, carrier, _pipeFinOut);
  const cSlot = getCanonicalSlot22(carrier);
  const duelMove = pipe.layer3IsolationDuel.activeDuelMove22[cSlot];
  const tIdx: 0 | 1 = carrier.team === TeamSide.HOME ? 0 : 1;

  if (
    boxDec.shouldExecute &&
    !(
      duelMove === MicroDuelMoveKind.INSIDE_CHOP &&
      pipe.layer3IsolationDuel.duelMovePhaseTimer22[cSlot] > 0.18 &&
      boxDec.expectedGoalProb < 0.22
    )
  ) {
    if (boxDec.strikeKind === FinishingStrikeKind.CUTBACK && boxDec.cutbackReceiverId) {
      const cutRec = state.players.find((pl) => pl.id === boxDec.cutbackReceiverId) ?? null;
      const ik = solveBallisticPassDeliveryIKZeroGC(
        state,
        pipe,
        carrier,
        cutRec,
        boxDec.aimWorldX,
        boxDec.aimWorldZ,
        PassDeliveryArchetype.ZIPPED_GROUND
      );
      _velOvr.x = ik.velX;
      _velOvr.y = ik.velY;
      _velOvr.z = ik.velZ;
      _spnOvr.x = ik.spinX;
      _spnOvr.y = ik.spinY;
      _spnOvr.z = ik.spinZ;
      out.handled = true;
      out.actionKind = OnBallActionKind.CUTBACK;
      out.deliveryArchetype = ik.archetype;
      out.finishingStrikeKind = FinishingStrikeKind.CUTBACK;
      out.targetReceiverId = boxDec.cutbackReceiverId;
      out.aimWorldX = boxDec.aimWorldX;
      out.aimWorldY = BALL_RADIUS;
      out.aimWorldZ = boxDec.aimWorldZ;
      out.launchVelOverride = _velOvr;
      out.spinOmegaOverride = _spnOvr;
      out.disguisedPelvisYaw = ik.disguisedHipActive ? ik.disguisedPelvisYaw : undefined;
      return out;
    }
    _velOvr.x = boxDec.launchVelX;
    _velOvr.y = boxDec.launchVelY;
    _velOvr.z = boxDec.launchVelZ;
    _spnOvr.x = boxDec.spinX;
    _spnOvr.y = boxDec.spinY;
    _spnOvr.z = boxDec.spinZ;
    out.handled = true;
    out.actionKind = OnBallActionKind.GOAL_SHOT;
    out.finishingStrikeKind = boxDec.strikeKind;
    out.targetReceiverId = null;
    out.aimWorldX = boxDec.aimWorldX;
    out.aimWorldY = boxDec.aimWorldY;
    out.aimWorldZ = boxDec.aimWorldZ;
    out.power01 = clampCog(
      (Math.hypot(boxDec.launchVelX, boxDec.launchVelZ) - 18.0) / 16.0,
      0.42,
      0.96
    );
    out.launchVelOverride = _velOvr;
    out.spinOmegaOverride = _spnOvr;
    out.wantSprint = false;
    out.wantKnockOn = false;
    routeSecondBallPoachersZeroGC(state, brainRt, pipe, carrier.team, boxDec);
    return out;
  }

  if (
    out.handled &&
    (out.actionKind === OnBallActionKind.VERTICAL_PASS ||
      out.actionKind === OnBallActionKind.TEMPO_SWITCH ||
      out.actionKind === OnBallActionKind.THROUGH_BALL ||
      out.actionKind === OnBallActionKind.THIRD_MAN_BOUNCE)
  ) {
    const rec = out.targetReceiverId
      ? state.players.find((pl) => pl.id === out.targetReceiverId) ?? null
      : null;
    const ik = solveBallisticPassDeliveryIKZeroGC(
      state,
      pipe,
      carrier,
      rec,
      out.aimWorldX,
      out.aimWorldZ,
      out.deliveryArchetype
    );
    _velOvr.x = ik.velX;
    _velOvr.y = ik.velY;
    _velOvr.z = ik.velZ;
    _spnOvr.x = ik.spinX;
    _spnOvr.y = ik.spinY;
    _spnOvr.z = ik.spinZ;
    out.deliveryArchetype = ik.archetype;
    out.launchVelOverride = _velOvr;
    out.spinOmegaOverride = _spnOvr;
    out.disguisedPelvisYaw = ik.disguisedHipActive
      ? ik.disguisedPelvisYaw
      : out.disguisedPelvisYaw;
    out.power01 = clampCog((ik.launchSpeedMps - 9.5) / 17.5, 0.22, 0.95);
    pipe.layer4Ballistics.deliveryArchetype2[tIdx] = ik.archetype;
  }
  return out;
}

export function applyCognitiveCarrierExecutionZeroGC(
  state: MatchEngineState,
  _brainRt: AIBrainRuntime,
  carrier: PlayerState,
  directive: Readonly<CognitiveCarrierDirective>
): boolean {
  if (!directive.handled || state.ball.ownerId !== carrier.id) return false;
  const realRt = getOrCreateRealismRuntime(state);
  const rSlot = getPlayerSlot(carrier);

  if (
    directive.actionKind === OnBallActionKind.PROGRESSIVE_CARRY ||
    directive.actionKind === OnBallActionKind.ISOLATION_DRIBBLE ||
    directive.actionKind === OnBallActionKind.HOLD_SHIELD
  ) {
    carrier.isSprinting = directive.wantSprint;
    if (directive.disguisedPelvisYaw !== undefined) {
      realRt.pelvisWhipLeadYaw[rSlot] = directive.disguisedPelvisYaw;
      realRt.pelvisWhipTimer[rSlot] = 0.14;
    }
    setBootContactTargetZeroGC(
      realRt,
      carrier,
      state.ball.pos.x,
      BALL_RADIUS,
      state.ball.pos.z,
      0.88
    );
    return true;
  }

  const isBellyOrChestHold =
    isBallAirborneOnBellyOrChestZeroGC(state, carrier) ||
    (carrier.role !== PlayerRole.GK &&
      !carrier.isHoldingBall &&
      state.ball.pos.y - carrier.pos.y > 0.52 * PLAYER_HEIGHT_SCALE);
  if (isBellyOrChestHold) {
    return false;
  }

  const isShot = directive.actionKind === OnBallActionKind.GOAL_SHOT;
  const actType = isShot
    ? directive.finishingStrikeKind === FinishingStrikeKind.FAR_FINESSE
      ? ActionType.FINESSE_SHOT
      : ActionType.SHOOT
    : directive.deliveryArchetype === PassDeliveryArchetype.BACKSPIN_LOFT
      ? ActionType.LOB_PASS
      : directive.actionKind === OnBallActionKind.THROUGH_BALL
        ? ActionType.THROUGH_BALL
        : ActionType.LOW_PASS;

  const dx = directive.aimWorldX - carrier.pos.x;
  const dz = directive.aimWorldZ - carrier.pos.z;
  const len = Math.hypot(dx, dz) || 1;
  if (directive.disguisedPelvisYaw !== undefined) {
    const dYaw = Math.atan2(
      Math.sin(directive.disguisedPelvisYaw - carrier.pelvisYaw),
      Math.cos(directive.disguisedPelvisYaw - carrier.pelvisYaw)
    );
    const step = Math.max(-0.24, Math.min(0.24, dYaw));
    carrier.pelvisYaw = Math.atan2(Math.sin(carrier.pelvisYaw + step), Math.cos(carrier.pelvisYaw + step));
    carrier.facing = carrier.pelvisYaw;
    carrier.pelvisYawVel *= 0.35;
  }

  const released = queueOrPerformBallActionWithTurnZeroGC(
    state,
    carrier,
    actType,
    dx / len,
    dz / len,
    directive.power01
  );
  if (!released) {
    realRt.curveCinematicTimer = 0;
    return true;
  }

  if (directive.launchVelOverride && state.ball.ownerId === null) {
    let lvX = directive.launchVelOverride.x;
    let lvY = directive.launchVelOverride.y;
    let lvZ = directive.launchVelOverride.z;
    const rng = getMatchRng(state);
    const liveCog = readLiveSkillsZeroGC(carrier);

    if (!isShot) {
      let nearestDefD = 99;
      for (let i = 0; i < state.players.length; i++) {
        const opp = state.players[i];
        if (opp.team === carrier.team || opp.role === PlayerRole.GK) continue;
        const dOpp = distXZ(carrier.pos, opp.pos);
        if (dOpp < nearestDefD) nearestDefD = dOpp;
      }
      const passSpd = Math.hypot(lvX, lvZ) || 1;
      const passTempo01 = clamp(((passSpd - 10.0) / 17.5) * (0.76 + liveCog.effPassPrecision * 0.34), 0, 1.25);
      const passDistM = Math.hypot(directive.aimWorldX - carrier.pos.x, directive.aimWorldZ - carrier.pos.z);
      const bodyAng = wrapAngle(Math.atan2(lvZ, lvX) - carrier.pelvisYaw);
      const passingRating = carrier.skills
        ? carrier.skills.passing
        : Math.round(((carrier.passPower - 0.7) / 0.29) * 98 + 1);
      const crossBodyScale = 1.0 - Math.min(0.85, liveCog.passDisguiseBonus);
      const errAng = evaluatePassDispersionZeroGC(
        passingRating,
        carrier.matchStamina,
        carrier.balance,
        nearestDefD,
        bodyAng,
        rng,
        1.0,
        crossBodyScale,
        passTempo01,
        passDistM
      );
      if (errAng !== 0) {
        const ca = Math.cos(errAng);
        const sa = Math.sin(errAng);
        const rx = lvX * ca - lvZ * sa;
        const rz = lvX * sa + lvZ * ca;
        lvX = rx;
        lvZ = rz;
      }
    } else {
      const attDir = getAttackDir(carrier.team);
      const distGoal = Math.hypot(attDir * PITCH_HALF_L - carrier.pos.x, carrier.pos.z);
      if (distGoal > 13.5) {
        const finNorm = clamp(liveCog.effFinishingNorm, 0.15, 1.0);
        const dFac = clamp((distGoal - 13.5) / 16.0, 0, 1.85);
        const angAmp = dFac * dFac * 0.042 * (1.28 - finNorm * 0.72) * liveCog.shotDispersionMult;
        const angErr = (rng.range(-1, 1) * 0.65 + rng.range(-1, 1) * 0.35) * angAmp;
        const ca = Math.cos(angErr);
        const sa = Math.sin(angErr);
        const rx = lvX * ca - lvZ * sa;
        const rz = lvX * sa + lvZ * ca;
        lvX = rx;
        lvZ = rz;
        lvY += rng.range(-0.35, 0.65) * dFac * (1.15 - finNorm * 0.65);
        if (distGoal > 20.5) {
          const farSpdScale = clamp(1.0 - (distGoal - 20.5) * 0.008, 0.87, 1.0);
          lvX *= farSpdScale;
          lvZ *= farSpdScale;
        }
      }
    }

    state.ball.vel.x = lvX;
    state.ball.vel.y = lvY;
    state.ball.vel.z = lvZ;
    if (directive.spinOmegaOverride) {
      state.ball.spin.x = directive.spinOmegaOverride.x;
      state.ball.spin.y = directive.spinOmegaOverride.y;
      state.ball.spin.z = directive.spinOmegaOverride.z;
    }
    state.ball.targetReceiverId = isShot ? null : directive.targetReceiverId;
    state.ball.passTarget.x = directive.aimWorldX;
    state.ball.passTarget.y = directive.aimWorldY;
    state.ball.passTarget.z = directive.aimWorldZ;
  }

  // Zero slow-motion when ball is moving/airborne: keep live simulation strictly real-time
  realRt.curveCinematicTimer = 0;

  const fh = computeLayer4FinishingPoachSkillHooksZeroGC(carrier);
  carrier.kickTimer = Math.max(0.20, 0.24 * fh.backswingFramesScale);
  const minFullSwingDur = isShot ? 0.66 : actType === ActionType.LOB_PASS ? 0.62 : 0.54;
  if (
    carrier.animAction !== PlayerAnimAction.VOLLEY &&
    carrier.animAction !== PlayerAnimAction.BICYCLE_KICK &&
    carrier.animAction !== PlayerAnimAction.HEADER
  ) {
    carrier.animAction = isShot
      ? PlayerAnimAction.SHOOT
      : actType === ActionType.LOB_PASS
        ? PlayerAnimAction.PASS_LOB
        : PlayerAnimAction.PASS_LOW;
  }
  carrier.animDuration = Math.max(carrier.animDuration, minFullSwingDur);
  carrier.animTimer = carrier.animDuration;

  if (isShot) {
    realRt.hammerSwingTimer[rSlot] = 0.28;
    realRt.ballVaporTimer = 0.45;
    pushVfxEventZeroGC(
      realRt,
      surfaceTurfVfxKind(state.surface ?? TurfSurfacePreset.DRY_GRASS),
      state.ball.pos.x,
      0.06,
      state.ball.pos.z,
      -state.ball.vel.x * 0.08,
      1.6,
      -state.ball.vel.z * 0.08,
      0.85
    );
  }
  return true;
}

export function resolveCognitiveOffBallDirectiveZeroGC(
  state: MatchEngineState,
  _brainRt: AIBrainRuntime,
  player: PlayerState,
  out: CognitiveOffBallDirective
): CognitiveOffBallDirective {
  const pipe = getOrCreateCognitivePipelineSoA(state);
  const slot = getCanonicalSlot22(player);
  const tIdx: 0 | 1 = player.team === TeamSide.HOME ? 0 : 1;
  const l4f = pipe.layer4Finishing;

  if (l4f.reboundPredictionActive2[tIdx] === 1 && l4f.poacherLungeActive22[slot] === 1) {
    const b3 = tIdx * L4_MAX_POACHER_ROUTES;
    const b6 = b3 * 2;
    for (let k = 0; k < L4_MAX_POACHER_ROUTES; k++) {
      if (l4f.poacherAssignedSlots6[b3 + k] === slot) {
        const tx = l4f.poacherTargetXZ12[b6 + k * 2];
        const tz = l4f.poacherTargetXZ12[b6 + k * 2 + 1];
        out.handled = true;
        out.layerSource = CognitiveLayerId.L4_EXECUTION;
        out.targetWorldX = tx;
        out.targetWorldZ = tz;
        out.wantSprint = true;
        out.urgentBypassSettle = true;
        out.desiredPelvisYaw = Math.atan2(tz - player.pos.z, tx - player.pos.x);
        out.intent = TacticalIntent.RUN_THROUGH;
        out.candidateForCallHand = true;
        if (player.gestureTimer <= 0) {
          player.gestureType = BodyGestureType.POINT_RUN_IN_BEHIND;
          player.gestureTimer = 0.5;
        }
        return out;
      }
    }
  }
  if (overrideOffBallWithLayer3SlingshotRunwayZeroGC(state, pipe, player, out)) return out;
  return buildLayer2OffBallDirectiveZeroGC(state, pipe, player, out);
}

export function computeCognitiveRigPoseModifiersZeroGC(
  state: MatchEngineState,
  player: PlayerState,
  isReplayMode = false,
  out: CognitiveRigPoseModifiers = _rigOut
): CognitiveRigPoseModifiers {
  const pipe = getReadOnlyCognitivePipelineSoA(state, isReplayMode);
  const slot = getCanonicalSlot22(player);
  const fh = computeLayer4FinishingPoachSkillHooksZeroGC(player);
  out.hasDisguisedPelvisOverride = pipe.layer4Ballistics.disguisedHipReleaseFlag22[slot] === 1;
  out.disguisedPelvisYawRad = pipe.layer4Ballistics.disguisedPelvisYawRad22[slot];
  const dm = pipe.layer3IsolationDuel.activeDuelMove22[slot] as MicroDuelMoveKind;
  out.extraThoracicCoilRad =
    dm === MicroDuelMoveKind.SHOULDER_FEINT
      ? 0.34
      : dm === MicroDuelMoveKind.ELASTICO_SLASH
        ? -0.42
        : 0;
  out.predatorCrouchBoost01 =
    pipe.layer4Finishing.poacherLungeActive22[slot] === 1
      ? 0.38
      : pipe.layer2Penetration.penetrationRunKind22[slot] !== 0
        ? 0.22
        : 0;
  out.strikeBackswingSpeedMult = 1.0 / Math.max(0.45, fh.backswingFramesScale);
  return out;
}

export function getCognitiveHudTelemetryZeroGC(
  state: MatchEngineState,
  isReplayMode = false,
  out: CognitivePipelineTelemetry = _telOut
): CognitivePipelineTelemetry {
  const pipe = getReadOnlyCognitivePipelineSoA(state, isReplayMode);
  out.homeGridTier = pipe.layer1Spatial.activeGridTier2[0] as SpatialGridResolutionTier;
  out.awayGridTier = pipe.layer1Spatial.activeGridTier2[1] as SpatialGridResolutionTier;
  out.homeSelectedAction = pipe.layer1PressBreak.selectedActionKind2[0] as OnBallActionKind;
  out.awaySelectedAction = pipe.layer1PressBreak.selectedActionKind2[1] as OnBallActionKind;
  out.homeThirdManActive = pipe.layer2Structure.chainActive2[0] === 1;
  out.awayThirdManActive = pipe.layer2Structure.chainActive2[1] === 1;
  out.homeSlingshotSec = pipe.layer3Slingshot.directnessOverrideTimer2[0];
  out.awaySlingshotSec = pipe.layer3Slingshot.directnessOverrideTimer2[1];
  const hA = pipe.layer3IsolationDuel.attackerSlot2[0];
  const aA = pipe.layer3IsolationDuel.attackerSlot2[1];
  out.homeDuelMove =
    hA >= 0
      ? (pipe.layer3IsolationDuel.activeDuelMove22[hA] as MicroDuelMoveKind)
      : MicroDuelMoveKind.NONE;
  out.awayDuelMove =
    aA >= 0
      ? (pipe.layer3IsolationDuel.activeDuelMove22[aA] as MicroDuelMoveKind)
      : MicroDuelMoveKind.NONE;
  out.homeDeliveryArchetype =
    pipe.layer4Ballistics.deliveryArchetype2[0] as PassDeliveryArchetype;
  out.homeStrikeKind = pipe.layer4Finishing.selectedStrikeKind2[0] as FinishingStrikeKind;
  let pch = 0;
  for (let k = 0; k < L4_MAX_POACHER_ROUTES; k++) {
    if (pipe.layer4Finishing.poacherAssignedSlots6[k] >= 0) pch++;
  }
  out.homeActivePoachers = pch;
  out.totalPipelineMs = pipe.totalPipelineMs;
  return out;
}
