import {
  CAPSULES_PER_PLAYER,
  CapsulePartType,
  CollisionRigidBodyRuntime,
  MAX_PLAYERS,
} from './collisionTypes';
import { PLAYER_HEIGHT_SCALE, PLAYER_WIDTH_SCALE } from './constants';
import { ArmCoverMode, getOrCreateRealismRuntime, getPlayerSlot } from './realismRuntime';
import { isPlayerSentOff } from './refereeFSM';
import { MatchEngineState, PlayerRole, TeamSide } from './types';

function clampScalar(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

/**
 * Captures frame-start player positions before locomotion integration so 120Hz ball CCD
 * can interpolate moving athlete capsules without temporal skew.
 */
export function snapshotPlayersPrevPose(
  state: MatchEngineState,
  rt: CollisionRigidBodyRuntime
): void {
  const { players } = state;
  const { capsules } = rt;
  const count = Math.min(players.length, MAX_PLAYERS);
  for (let i = 0; i < count; i++) {
    const p = players[i];
    capsules.prevPosX[i] = p.pos.x;
    capsules.prevPosY[i] = p.pos.y;
    capsules.prevPosZ[i] = p.pos.z;
    capsules.prevInitialized[i] = 1;
  }
}

/**
 * Updates all 22 * 5 = 110 pose-synchronized 3D athlete capsules in flat Float32Array SoA.
 */
export function updateAthleteCompoundCapsules(
  state: MatchEngineState,
  rt: CollisionRigidBodyRuntime
): void {
  const { players } = state;
  const { capsules } = rt;
  const realRt = getOrCreateRealismRuntime(state);
  const count = Math.min(players.length, MAX_PLAYERS);

  for (let i = 0; i < count; i++) {
    const p = players[i];
    const base = i * CAPSULES_PER_PLAYER;

    if (capsules.prevInitialized[i] === 0) {
      capsules.prevPosX[i] = p.pos.x;
      capsules.prevPosY[i] = p.pos.y;
      capsules.prevPosZ[i] = p.pos.z;
      capsules.prevInitialized[i] = 1;
    }

    if (isPlayerSentOff(state, p.id)) {
      for (let c = 0; c < CAPSULES_PER_PLAYER; c++) {
        capsules.active[base + c] = 0;
      }
      continue;
    }

    const hRatio = ((p.heightM || 1.82) / 1.82) * PLAYER_HEIGHT_SCALE;
    const hRel = hRatio / 1.19;
    const massBuild = clampScalar(((p.massKg || 78) - 75) / 18, -0.55, 0.85);
    const wScale = PLAYER_WIDTH_SCALE * (1.0 + massBuild * 0.055);
    const px = p.pos.x;
    const py = p.pos.y;
    const pz = p.pos.z;
    const vx = p.vel.x;
    const vy = p.jumpVelY;
    const vz = p.vel.z;

    const pelvisYaw = p.pelvisYaw;
    const cosP = Math.cos(pelvisYaw);
    const sinP = Math.sin(pelvisYaw);
    const rightX = -sinP;
    const rightZ = cosP;

    // POSE A: GROUNDED SLIDING TACKLE (all capsules remain low <= 0.56m so lofted balls still clear slides)
    if (p.slideTimer > 0) {
      const sdx = p.slideDirX || cosP;
      const sdz = p.slideDirZ || sinP;
      const sLen = Math.hypot(sdx, sdz) || 1;
      const fx = sdx / sLen;
      const fz = sdz / sLen;
      const rx = -fz;
      const rz = fx;
      const slideLenScale = clampScalar(hRel, 0.96, 1.18);

      const iTorso = base + CapsulePartType.TORSO;
      capsules.ax[iTorso] = px - fx * 0.44 * slideLenScale;
      capsules.ay[iTorso] = 0.25 * clampScalar(hRel, 0.96, 1.14);
      capsules.az[iTorso] = pz - fz * 0.44 * slideLenScale;
      capsules.bx[iTorso] = px + fx * 0.14 * slideLenScale;
      capsules.by[iTorso] = 0.22 * clampScalar(hRel, 0.96, 1.14);
      capsules.bz[iTorso] = pz + fz * 0.14 * slideLenScale;
      capsules.radius[iTorso] = 0.23 * (1.0 + massBuild * 0.04);
      capsules.vx[iTorso] = vx;
      capsules.vy[iTorso] = 0;
      capsules.vz[iTorso] = vz;
      capsules.active[iTorso] = 1;

      const iHead = base + CapsulePartType.HEAD;
      capsules.ax[iHead] = px - fx * 0.6 * slideLenScale;
      capsules.ay[iHead] = 0.34;
      capsules.az[iHead] = pz - fz * 0.6 * slideLenScale;
      capsules.bx[iHead] = px - fx * 0.66 * slideLenScale;
      capsules.by[iHead] = 0.36;
      capsules.bz[iHead] = pz - fz * 0.66 * slideLenScale;
      capsules.radius[iHead] = 0.135;
      capsules.vx[iHead] = vx;
      capsules.vy[iHead] = 0;
      capsules.vz[iHead] = vz;
      capsules.active[iHead] = 1;

      // Trailing tucked left leg folded outward (-rx)
      const iLLeg = base + CapsulePartType.LEFT_LEG;
      capsules.ax[iLLeg] = px + fx * 0.06 - rx * 0.14;
      capsules.ay[iLLeg] = 0.18;
      capsules.az[iLLeg] = pz + fz * 0.06 - rz * 0.14;
      capsules.bx[iLLeg] = px + fx * 0.50 * slideLenScale - rx * 0.26;
      capsules.by[iLLeg] = 0.15;
      capsules.bz[iLLeg] = pz + fz * 0.50 * slideLenScale - rz * 0.26;
      capsules.radius[iLLeg] = 0.125;
      capsules.vx[iLLeg] = vx;
      capsules.vy[iLLeg] = 0;
      capsules.vz[iLLeg] = vz;
      capsules.active[iLLeg] = 1;

      // Extended sweeping right tackle leg along slide direction (+rx slight abduction)
      const iRLeg = base + CapsulePartType.RIGHT_LEG;
      capsules.ax[iRLeg] = px + fx * 0.12 + rx * 0.10;
      capsules.ay[iRLeg] = 0.18;
      capsules.az[iRLeg] = pz + fz * 0.12 + rz * 0.10;
      capsules.bx[iRLeg] = px + fx * 1.08 * slideLenScale + rx * 0.16;
      capsules.by[iRLeg] = 0.13;
      capsules.bz[iRLeg] = pz + fz * 1.08 * slideLenScale + rz * 0.16;
      capsules.radius[iRLeg] = 0.125;
      capsules.vx[iRLeg] = vx;
      capsules.vy[iRLeg] = 0;
      capsules.vz[iRLeg] = vz;
      capsules.active[iRLeg] = 1;

      const iArm = base + CapsulePartType.ARM_GLOVE;
      capsules.ax[iArm] = px - fx * 0.36 + rx * 0.22;
      capsules.ay[iArm] = 0.24;
      capsules.az[iArm] = pz - fz * 0.36 + rz * 0.22;
      capsules.bx[iArm] = px - fx * 0.52 + rx * 0.48;
      capsules.by[iArm] = 0.18;
      capsules.bz[iArm] = pz - fz * 0.52 + rz * 0.48;
      capsules.radius[iArm] = 0.105;
      capsules.vx[iArm] = vx;
      capsules.vy[iArm] = 0;
      capsules.vz[iArm] = vz;
      capsules.active[iArm] = p.gkDiveBeaten ? 0 : 1;
      continue;
    }

    // POSE B: DIVING GOALKEEPER
    if (p.role === PlayerRole.GK && p.diveTimer > 0) {
      const gkDir = p.team === TeamSide.HOME ? 1 : -1;
      const prog = clampScalar(1.0 - p.diveTimer / 0.68, 0.12, 1.0);
      const ext = Math.sin(Math.min(1.0, prog * 1.35) * Math.PI * 0.5) * (p.gkDiveBeaten ? 0.40 : 1.0);
      const diveSide = p.diveDir || 1;
      const gkSpanScale = clampScalar(hRel, 0.94, 1.16);
      const handY = clampScalar(0.92 * gkSpanScale + (p.diveHeight - 0.92 * gkSpanScale) * ext + py * 0.5, 0.20, 2.74);
      const hipY = Math.max(0.24, 0.68 * gkSpanScale + py * 0.7 - ext * 0.22);

      const iTorso = base + CapsulePartType.TORSO;
      capsules.ax[iTorso] = px;
      capsules.ay[iTorso] = hipY;
      capsules.az[iTorso] = pz - diveSide * 0.18 * gkSpanScale * ext;
      capsules.bx[iTorso] = px + gkDir * 0.16;
      capsules.by[iTorso] = (hipY + handY) * 0.55;
      capsules.bz[iTorso] = pz + diveSide * 0.46 * gkSpanScale * ext;
      capsules.radius[iTorso] = 0.26 * wScale;
      capsules.vx[iTorso] = vx;
      capsules.vy[iTorso] = vy;
      capsules.vz[iTorso] = vz;
      capsules.active[iTorso] = 1;

      const iHead = base + CapsulePartType.HEAD;
      capsules.ax[iHead] = px + gkDir * 0.18;
      capsules.ay[iHead] = (hipY + handY) * 0.6;
      capsules.az[iHead] = pz + diveSide * 0.64 * gkSpanScale * ext;
      capsules.bx[iHead] = capsules.ax[iHead];
      capsules.by[iHead] = capsules.ay[iHead] + 0.09;
      capsules.bz[iHead] = capsules.az[iHead];
      capsules.radius[iHead] = 0.14 * wScale;
      capsules.vx[iHead] = vx;
      capsules.vy[iHead] = vy;
      capsules.vz[iHead] = vz;
      capsules.active[iHead] = 1;

      const iLLeg = base + CapsulePartType.LEFT_LEG;
      capsules.ax[iLLeg] = px;
      capsules.ay[iLLeg] = hipY;
      capsules.az[iLLeg] = pz - diveSide * 0.18 * gkSpanScale * ext;
      capsules.bx[iLLeg] = px - gkDir * 0.08;
      capsules.by[iLLeg] = Math.max(0.16, hipY - 0.12);
      capsules.bz[iLLeg] = pz - diveSide * 0.90 * gkSpanScale * ext;
      capsules.radius[iLLeg] = 0.135 * wScale;
      capsules.vx[iLLeg] = vx;
      capsules.vy[iLLeg] = vy;
      capsules.vz[iLLeg] = vz;
      capsules.active[iLLeg] = 1;

      const iRLeg = base + CapsulePartType.RIGHT_LEG;
      capsules.ax[iRLeg] = px;
      capsules.ay[iRLeg] = hipY;
      capsules.az[iRLeg] = pz - diveSide * 0.14 * gkSpanScale * ext;
      capsules.bx[iRLeg] = px + gkDir * 0.06;
      capsules.by[iRLeg] = Math.max(0.16, hipY - 0.18);
      capsules.bz[iRLeg] = pz - diveSide * 0.76 * gkSpanScale * ext;
      capsules.radius[iRLeg] = 0.135 * wScale;
      capsules.vx[iRLeg] = vx;
      capsules.vy[iRLeg] = vy;
      capsules.vz[iRLeg] = vz;
      capsules.active[iRLeg] = 1;

      const iArm = base + CapsulePartType.ARM_GLOVE;
      capsules.ax[iArm] = px + gkDir * 0.16;
      capsules.ay[iArm] = (hipY + handY) * 0.58;
      capsules.az[iArm] = pz + diveSide * 0.48 * gkSpanScale * ext;
      capsules.bx[iArm] = px + gkDir * 0.28;
      capsules.by[iArm] = handY;
      capsules.bz[iArm] = pz + diveSide * 1.18 * wScale * gkSpanScale * ext;
      capsules.radius[iArm] = 0.165 * wScale;
      capsules.vx[iArm] = vx;
      capsules.vy[iArm] = vy;
      capsules.vz[iArm] = vz;
      capsules.active[iArm] = p.gkDiveBeaten ? 0 : 1;
      continue;
    }

    // POSE C: STANDING / RUNNING / LEAPING ATHLETE — pose-accurate 3D torso lean, 360° head gimbal & continuous leg coverage
    const crouchDrop = (p.brakingCutTimer > 0 ? 0.06 : p.plantTimer > 0 ? 0.03 : 0) * 0.6;
    const horizSpd = Math.hypot(vx, vz);
    const fwdLean = clampScalar(
      (p.isSprinting ? 0.14 : 0.04) +
        Math.min(0.16, horizSpd * 0.022) +
        (p.headerTimer > 0 ? 0.14 : 0) +
        (p.brakingCutTimer > 0 ? 0.08 : 0),
      -0.18,
      0.36
    );
    const torsoYawWorld = pelvisYaw + (p.torsoYaw || 0);
    const cosT = Math.cos(torsoYawWorld);
    const sinT = Math.sin(torsoYawWorld);
    const headYawWorld = torsoYawWorld + (p.headYaw || 0);
    const cosH = Math.cos(headYawWorld);
    const sinH = Math.sin(headYawWorld);
    const headPitch = clampScalar(p.headPitch || 0, -0.78, 0.78);
    const leanDropY = Math.max(0, fwdLean) * 0.14 * hRatio;

    const torsoR = 0.295 * wScale;
    const legR = 0.120 * wScale;
    const headR = 0.15 * wScale;
    const armR = 0.115 * wScale;

    const footBaseY = py + legR + 0.008;
    const hipY = py + 0.88 * hRatio - crouchDrop;
    const pelvisBaseY = Math.max(py + torsoR + 0.02, hipY - 0.09 * hRatio);
    const shoulderLead = (0.06 + fwdLean * 0.28) * hRatio;
    const shoulderY = py + 1.48 * hRatio - crouchDrop - leanDropY * 0.75;
    const headY = py + 1.72 * hRatio - crouchDrop - leanDropY;

    const iTorso = base + CapsulePartType.TORSO;
    capsules.ax[iTorso] = px;
    capsules.ay[iTorso] = pelvisBaseY;
    capsules.az[iTorso] = pz;
    capsules.bx[iTorso] = px + cosT * shoulderLead;
    capsules.by[iTorso] = shoulderY;
    capsules.bz[iTorso] = pz + sinT * shoulderLead;
    capsules.radius[iTorso] = torsoR;
    capsules.vx[iTorso] = vx;
    capsules.vy[iTorso] = vy;
    capsules.vz[iTorso] = vz;
    capsules.active[iTorso] = 1;

    const foreheadFwd = (0.14 + Math.cos(headPitch) * 0.07) * wScale * ((p.heightM || 1.82) / 1.82);
    const neckBaseX = px + cosT * shoulderLead * 0.92;
    const neckBaseZ = pz + sinT * shoulderLead * 0.92;
    const iHead = base + CapsulePartType.HEAD;
    capsules.ax[iHead] = neckBaseX + cosH * (foreheadFwd * 0.45);
    capsules.ay[iHead] = headY - 0.04;
    capsules.az[iHead] = neckBaseZ + sinH * (foreheadFwd * 0.45);
    capsules.bx[iHead] = neckBaseX + cosH * foreheadFwd;
    capsules.by[iHead] = headY + 0.05 - Math.sin(headPitch) * 0.05;
    capsules.bz[iHead] = neckBaseZ + sinH * foreheadFwd;
    capsules.radius[iHead] = headR;
    capsules.vx[iHead] = vx;
    capsules.vy[iHead] = vy;
    capsules.vz[iHead] = vz;
    capsules.active[iHead] = 1;

    const hipHalfW = 0.14 * wScale;
    const jumpTuck = clampScalar((py - 0.10) * 2.2, 0, 0.72);
    const lHipX = px - rightX * hipHalfW;
    const lHipZ = pz - rightZ * hipHalfW;
    const iLLeg = base + CapsulePartType.LEFT_LEG;
    capsules.ax[iLLeg] = lHipX;
    capsules.ay[iLLeg] = hipY;
    capsules.az[iLLeg] = lHipZ;
    capsules.bx[iLLeg] = p.leftFootWorldPos.x + (lHipX - p.leftFootWorldPos.x) * jumpTuck;
    capsules.by[iLLeg] = Math.max(footBaseY, p.leftFootWorldPos.y + legR);
    capsules.bz[iLLeg] = p.leftFootWorldPos.z + (lHipZ - p.leftFootWorldPos.z) * jumpTuck;
    capsules.radius[iLLeg] = legR;
    capsules.vx[iLLeg] = vx;
    capsules.vy[iLLeg] = vy;
    capsules.vz[iLLeg] = vz;
    capsules.active[iLLeg] = 1;

    const rHipX = px + rightX * hipHalfW;
    const rHipZ = pz + rightZ * hipHalfW;
    const iRLeg = base + CapsulePartType.RIGHT_LEG;
    capsules.ax[iRLeg] = rHipX;
    capsules.ay[iRLeg] = hipY;
    capsules.az[iRLeg] = rHipZ;
    capsules.bx[iRLeg] = p.rightFootWorldPos.x + (rHipX - p.rightFootWorldPos.x) * jumpTuck;
    capsules.by[iRLeg] = Math.max(footBaseY, p.rightFootWorldPos.y + legR);
    capsules.bz[iRLeg] = p.rightFootWorldPos.z + (rHipZ - p.rightFootWorldPos.z) * jumpTuck;
    capsules.radius[iRLeg] = legR;
    capsules.vx[iRLeg] = vx;
    capsules.vy[iRLeg] = vy;
    capsules.vz[iRLeg] = vz;
    capsules.active[iRLeg] = 1;

    // Pose-accurate forearm/arm-bar collider for shielding, push-offs, loose-ball screens & close arm checks
    const iArm = base + CapsulePartType.ARM_GLOVE;
    const pSlot = getPlayerSlot(p);
    const armMode = realRt.armCoverMode22[pSlot] as ArmCoverMode;
    const armCoverInt = realRt.armCoverIntensity22[pSlot];
    const hasPushOff = p.pushOffTimer > 0 && p.pushOffStrength > 0.05;
    const hasSituationalCover = armMode !== ArmCoverMode.NONE && armCoverInt > 0.16;
    if (p.shielding > 0.12 || hasPushOff || hasSituationalCover) {
      const shoveExt = hasPushOff
        ? clampScalar(p.pushOffStrength * Math.min(1.0, p.pushOffTimer / 0.12), 0, 1)
        : 0;
      let sx: number;
      let sz: number;
      if (p.shielding > 0.12) {
        const sa = p.shieldRivalAngle;
        sx = Math.cos(sa);
        sz = Math.sin(sa);
      } else {
        const cosTLocal = Math.cos(p.torsoYaw);
        const sinTLocal = Math.sin(p.torsoYaw);
        const tFwdX = cosP * cosTLocal - sinP * sinTLocal;
        const tFwdZ = sinP * cosTLocal + cosP * sinTLocal;
        const coverSide =
          p.shieldArmSide !== 0
            ? p.shieldArmSide
            : realRt.armCoverSide22[pSlot] !== 0
              ? realRt.armCoverSide22[pSlot]
              : 1;
        const latX = -tFwdZ * coverSide;
        const latZ = tFwdX * coverSide;
        const fwdWeight =
          armMode === ArmCoverMode.DEF_ARM_CHECK
            ? 0.64
            : armMode === ArmCoverMode.SHOULDER_LEAN_SEAL
              ? 0.24
              : 0.44;
        const latWeight =
          armMode === ArmCoverMode.DEF_ARM_CHECK
            ? 0.76
            : armMode === ArmCoverMode.SHOULDER_LEAN_SEAL
              ? 0.96
              : 0.88;
        const rawX = latX * latWeight + tFwdX * fwdWeight;
        const rawZ = latZ * latWeight + tFwdZ * fwdWeight;
        const rawLen = Math.hypot(rawX, rawZ) || 1;
        sx = rawX / rawLen;
        sz = rawZ / rawLen;
      }
      // Realistic compact forearm reach (never exaggerated stiff-arm reach)
      const baseReach =
        armMode === ArmCoverMode.SHOULDER_LEAN_SEAL
          ? 0.36
          : armMode === ArmCoverMode.LOOSE_BALL_SCREEN || armMode === ArmCoverMode.SHIELD_HIP_SEAL
            ? 0.44
            : 0.42;
      const reachDist = (baseReach + shoveExt * 0.12 + armCoverInt * 0.04) * wScale;
      capsules.ax[iArm] = px + sx * (0.16 * wScale);
      capsules.ay[iArm] = shoulderY - 0.12;
      capsules.az[iArm] = pz + sz * (0.16 * wScale);
      capsules.bx[iArm] = px + sx * reachDist;
      capsules.by[iArm] = shoulderY - 0.18;
      capsules.bz[iArm] = pz + sz * reachDist;
      capsules.radius[iArm] = armR;
      capsules.vx[iArm] = vx;
      capsules.vy[iArm] = vy;
      capsules.vz[iArm] = vz;
      capsules.active[iArm] = 1;
    } else {
      capsules.active[iArm] = 0;
    }
  }
}
