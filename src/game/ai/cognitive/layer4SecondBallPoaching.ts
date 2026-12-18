import { predictShotAtGoalPlaneZeroGC } from '../../ballPhysics6DOF';
import {
  BALL_RADIUS,
  GOAL_HALF_W,
  GOAL_HEIGHT,
  GOALPOST_RADIUS,
  PENALTY_SPOT_DISTANCE,
  PITCH_HALF_L,
  PITCH_HALF_W,
} from '../../constants';
import { getAttackDir } from '../../physics';
import { getOrCreateRealismRuntime, getPlayerSlot } from '../../realismRuntime';
import { isPlayerSentOff } from '../../refereeFSM';
import { getGiftedSkillRankZeroGC, GiftedSkillId, readLiveSkillsZeroGC } from '../../skills';
import { BallState, MatchEngineState, PlayerRole, PlayerState, TeamSide } from '../../types';
import { CommitmentLeaseTier, tryAcquireCommitmentLeaseZeroGC } from '../actingBrain';
import { computeOffsideLineX, isPlayerOffside } from '../spatial';
import { AIBrainRuntime, getPlayerByGlobalSlot } from '../types';
import { computeLayer4FinishingPoachSkillHooksZeroGC } from './designerActions';
import {
  clampCog,
  getCanonicalSlot22,
  isAllowedInsideOpponentBoxOpenPlayZeroGC,
  pushCognitiveOverlayZeroGC,
} from './designerCore';
import {
  AttackingCognitivePipelineSoA,
  CognitiveOverlayVfxKind,
  FinishingStrikeKind,
  L2_BOX_D_TRAILER_OFFSET_M,
  L4_MAX_POACHER_ROUTES,
  L4_POST_RESTITUTION,
  SecondBallSourceKind,
} from './designerTypes';
import { BoxFinishingDecision } from './layer4BoxChaosFinishing';

const _poachBall: BallState = {
  pos: { x: 0, y: BALL_RADIUS, z: 0 },
  vel: { x: 0, y: 0, z: 0 },
  spin: { x: 0, y: 0, z: 0 },
  orientation: { x: 0, y: 0, z: 0, w: 1 },
  knucklePhase: 0,
  inGoalNet: null,
  impactDeform: 0,
  ownerId: null,
  lastTouchTeam: TeamSide.HOME,
  lastTouchPlayerId: null,
  stealImmunityTimer: 0,
  activePassType: null,
  passLineTimer: 0,
  passOrigin: { x: 0, y: 0, z: 0 },
  passTarget: { x: 0, y: 0, z: 0 },
  aerialLandingPos: null,
  headerInterceptPos: null,
  headerInterceptTime: 0,
  targetReceiverId: null,
};

export function routeSecondBallPoachersZeroGC(
  state: MatchEngineState,
  brainRt: AIBrainRuntime,
  pipe: AttackingCognitivePipelineSoA,
  attackingTeam: TeamSide,
  queuedStrike?: BoxFinishingDecision | null
): number {
  const l4f = pipe.layer4Finishing;
  const tIdx: 0 | 1 = attackingTeam === TeamSide.HOME ? 0 : 1;
  const pBase3 = tIdx * L4_MAX_POACHER_ROUTES;
  const pBase6 = pBase3 * 2;
  const dir = getAttackDir(attackingTeam);
  const goalX = dir * PITCH_HALF_L;

  l4f.reboundPredictionActive2[tIdx] = 0;
  l4f.reboundSourceKind2[tIdx] = SecondBallSourceKind.NONE;
  for (let k = 0; k < L4_MAX_POACHER_ROUTES; k++) {
    l4f.poacherAssignedSlots6[pBase3 + k] = -1;
  }
  for (let i = 0; i < state.players.length; i++) {
    if (state.players[i].team === attackingTeam) {
      l4f.poacherLungeActive22[getCanonicalSlot22(state.players[i])] = 0;
    }
  }

  let simB: BallState | null = null;
  const origZ = state.ball.pos.z;
  if (
    state.ball.ownerId === null &&
    state.ball.lastTouchTeam === attackingTeam &&
    state.ball.vel.x * dir > 9.5 &&
    state.ball.pos.x * dir > PITCH_HALF_L - 32.0
  ) {
    simB = state.ball;
  } else if (
    queuedStrike &&
    queuedStrike.shouldExecute &&
    queuedStrike.strikeKind !== FinishingStrikeKind.CUTBACK &&
    queuedStrike.strikeKind !== FinishingStrikeKind.NONE
  ) {
    _poachBall.pos.x = state.ball.pos.x;
    _poachBall.pos.y = Math.max(BALL_RADIUS, state.ball.pos.y);
    _poachBall.pos.z = state.ball.pos.z;
    _poachBall.vel.x = queuedStrike.launchVelX;
    _poachBall.vel.y = queuedStrike.launchVelY;
    _poachBall.vel.z = queuedStrike.launchVelZ;
    _poachBall.spin.x = queuedStrike.spinX;
    _poachBall.spin.y = queuedStrike.spinY;
    _poachBall.spin.z = queuedStrike.spinZ;
    _poachBall.knucklePhase = 0;
    simB = _poachBall;
  }
  if (!simB) return 0;

  const pred = predictShotAtGoalPlaneZeroGC(simB, goalX - dir * 0.35, -dir);
  if (!pred.willCross && Math.abs(goalX - simB.pos.x) > 22.0) return 0;

  const hitT = pred.willCross ? pred.time : 0.45;
  const hitY = pred.willCross ? pred.y : 1.1;
  const hitZ = pred.willCross ? pred.z : 0;
  const inSpd = pred.willCross ? pred.speedAtPlane : Math.hypot(simB.vel.x, simB.vel.z);
  const postR = BALL_RADIUS + GOALPOST_RADIUS + 0.42;
  const dNear = Math.abs(hitZ - (origZ >= 0 ? GOAL_HALF_W : -GOAL_HALF_W));
  const dFar = Math.abs(hitZ - (origZ >= 0 ? -GOAL_HALF_W : GOAL_HALF_W));
  const dBar = Math.abs(hitY - GOAL_HEIGHT);

  let oppGk: PlayerState | null = null;
  for (let i = 0; i < state.players.length; i++) {
    if (state.players[i].team !== attackingTeam && state.players[i].role === PlayerRole.GK) {
      oppGk = state.players[i];
      break;
    }
  }

  let src = SecondBallSourceKind.GK_PARRY;
  let spX = goalX - dir * 6.5;
  let spZ = 0;
  let spEta = hitT + 0.42;
  if (dBar <= postR && Math.abs(hitZ) <= GOAL_HALF_W + 0.35) {
    src = SecondBallSourceKind.CROSSBAR;
    spX = goalX - dir * clampCog(inSpd * L4_POST_RESTITUTION * 0.36, 4.5, 11.8);
    spZ = clampCog(hitZ * 0.85, -12, 12);
    spEta = hitT + 0.54;
  } else if (dNear <= postR && hitY <= GOAL_HEIGHT + 0.2) {
    src = SecondBallSourceKind.NEAR_POST;
    const ps = origZ >= 0 ? 1 : -1;
    const nx = -dir * 0.78;
    const nz = -ps * 0.62;
    const vx0 = dir * inSpd;
    const vz0 = (hitZ - simB.pos.z) / Math.max(0.15, hitT);
    const vn = vx0 * nx + vz0 * nz;
    spX = clampCog(
      goalX + (vx0 - (1 + L4_POST_RESTITUTION) * vn * nx) * 0.42,
      -PITCH_HALF_L + 3.5,
      PITCH_HALF_L - 3.5
    );
    spZ = clampCog(
      ps * GOAL_HALF_W + (vz0 - (1 + L4_POST_RESTITUTION) * vn * nz) * 0.42,
      -PITCH_HALF_W + 3,
      PITCH_HALF_W - 3
    );
    spEta = hitT + 0.46;
  } else if (dFar <= postR && hitY <= GOAL_HEIGHT + 0.2) {
    src = SecondBallSourceKind.FAR_POST;
    spX = goalX - dir * clampCog(inSpd * L4_POST_RESTITUTION * 0.28, 3.8, 9.2);
    spZ = clampCog((origZ >= 0 ? -1 : 1) * (GOAL_HALF_W - 2.6), -14, 14);
    spEta = hitT + 0.44;
  } else {
    const pw = oppGk ? readLiveSkillsZeroGC(oppGk).gkParryWideMult : 1.0;
    const pSide = hitZ !== 0 ? Math.sign(hitZ) : origZ >= 0 ? -1 : 1;
    if (inSpd >= 25.5 && hitY < 0.75 && pw < 1.2) {
      src = SecondBallSourceKind.GK_SPILL;
      spX = goalX - dir * 4.6;
      spZ = clampCog(hitZ + pSide * 2.4, -9.5, 9.5);
      spEta = hitT + 0.34;
    } else {
      src = SecondBallSourceKind.GK_PARRY;
      spX = goalX - dir * (5.8 + pw * 1.4);
      spZ = clampCog(pSide * (5.2 + pw * 2.6), -16.5, 16.5);
      spEta = hitT + 0.48;
    }
  }

  const offLine = computeOffsideLineX(attackingTeam, state.players, state.ball.pos.x);
  const owned = state.ball.ownerId !== null;
  const maxAttX = owned
    ? Math.max(state.ball.pos.x * dir, offLine * dir - 0.32)
    : PITCH_HALF_L - 2.4;

  l4f.reboundPredictionActive2[tIdx] = 1;
  l4f.reboundSourceKind2[tIdx] = src;
  l4f.predictedSpillLandingXZ4[tIdx * 2] = spX;
  l4f.predictedSpillLandingXZ4[tIdx * 2 + 1] = spZ;
  l4f.predictedSpillEtaSec2[tIdx] = spEta;

  const restMask = brainRt.restDefenseLockMask[tIdx];
  const realRt = getOrCreateRealismRuntime(state);
  let assigned = 0;
  let used = 0;

  for (let k = 0; k < L4_MAX_POACHER_ROUTES; k++) {
    const rawTx =
      k === 0
        ? spX
        : k === 1
          ? goalX - dir * 4.8
          : goalX - dir * (PENALTY_SPOT_DISTANCE + 0.2);
    const tx = Math.min(rawTx * dir, maxAttX) * dir;
    const tz =
      k === 0
        ? spZ
        : k === 1
          ? clampCog(-Math.sign(spZ || 1) * 4.4, -10, 10)
          : clampCog(spZ * 0.35, -8, 8);

    let bestSlot = -1;
    let bestEta = 99.0;
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      if (
        p.team !== attackingTeam ||
        p.id === state.ball.ownerId ||
        p.role === PlayerRole.GK ||
        p.role === PlayerRole.CB
      ) {
        continue;
      }
      if (
        isPlayerSentOff(state, p.id) ||
        (restMask & (1 << p.index)) !== 0 ||
        (used & (1 << p.index)) !== 0
      ) {
        continue;
      }
      if (
        owned &&
        isPlayerOffside(
          p,
          offLine + dir * (queuedStrike && queuedStrike.shouldExecute ? 1.8 : 0),
          brainRt
        )
      ) {
        continue;
      }
      if (k < 2 && !isAllowedInsideOpponentBoxOpenPlayZeroGC(p, state)) continue;
      const d = Math.hypot(tx - p.pos.x, tz - p.pos.z);
      if (d > 24.0) continue;
      const ph = computeLayer4FinishingPoachSkillHooksZeroGC(p);
      const pl = readLiveSkillsZeroGC(p);
      const eta =
        ph.poacherReactionLatencySec +
        Math.max(0, d - ph.poacherToePokeReachBonusM) / Math.max(4.0, pl.effTopSpeedMps * 0.96);
      if (eta < bestEta) {
        bestEta = eta;
        bestSlot = getCanonicalSlot22(p);
      }
    }

    if (bestSlot >= 0) {
      const po = getPlayerByGlobalSlot(state.players, bestSlot);
      if (!po) continue;
      used |= 1 << po.index;
      const effTx =
        k === 2 && !isAllowedInsideOpponentBoxOpenPlayZeroGC(po, state)
          ? Math.min((goalX - dir * L2_BOX_D_TRAILER_OFFSET_M) * dir, maxAttX) * dir
          : tx;
      l4f.poacherAssignedSlots6[pBase3 + k] = bestSlot;
      l4f.poacherTargetXZ12[pBase6 + k * 2] = effTx;
      l4f.poacherTargetXZ12[pBase6 + k * 2 + 1] = tz;
      l4f.poacherLungeActive22[bestSlot] = 1;
      assigned++;

      const rs = getPlayerSlot(po);
      if (
        getGiftedSkillRankZeroGC(readLiveSkillsZeroGC(po), GiftedSkillId.BLOODHOUND_INSTINCT) >= 2
      ) {
        realRt.microHopTimer[rs] = Math.max(realRt.microHopTimer[rs], 0.045);
      }
      realRt.sprintLaunchTimer[rs] = Math.max(realRt.sprintLaunchTimer[rs], 0.95);
      if (k === 0) realRt.predatorLungeSlot[tIdx] = rs;

      tryAcquireCommitmentLeaseZeroGC(
        brainRt,
        bestSlot,
        CommitmentLeaseTier.REBOUND_CRASH,
        effTx,
        tz,
        clampCog(spEta + 0.65, 0.45, 1.85),
        0.48
      );
      pushCognitiveOverlayZeroGC(
        pipe,
        CognitiveOverlayVfxKind.POACH_VEC,
        tIdx,
        bestSlot,
        po.pos.x,
        0.05,
        po.pos.z,
        effTx,
        0.05,
        tz,
        spEta,
        0.2,
        0xfacc15
      );
    }
  }
  return assigned;
}
