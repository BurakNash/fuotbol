import * as THREE from 'three';
import { solveLegTwoBoneIKZeroGC } from '../game/biomechanics';
import {
  BALL_RADIUS,
  BALL_VISUAL_SCALE,
  BRAKING_CUT_PELVIS_CROUCH,
  GOAL_HEIGHT,
  PLAYER_HEIGHT_SCALE,
  PLAYER_WIDTH_SCALE,
} from '../game/constants';
import { ArmCoverMode, getPlayerSlot, KickTechnique, RealismRuntime } from '../game/realismRuntime';
import {
  BodyGestureType,
  ChargeIndicatorState,
  MatchEngineState,
  PlayerAnimAction,
  PlayerRole,
  PlayerState,
  TeamSide,
  Vec3,
} from '../game/types';
import { clampUi10, wrapAngleUi10 } from '../upgrades/ui10/designerCore';

function smootherstepC2Local(edge0: number, edge1: number, x: number): number {
  const t = clampUi10((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}
import {
  BootColorwayPreset,
  ContactShadowRig,
  ExtendedAthleteWearUniforms,
  KitPatternArchetype,
  Ui10VisualDynamicsRuntimeSoA,
} from '../upgrades/ui10/designerTypes';
import {
  applyBilateralPreKickCoilZeroGC,
  blendLegJointPoseInPlace,
  BilateralLegJointPose,
  computeBilateralStrikePoseZeroGC,
  createZeroLegJointPose,
  FullBodyPoseAccumulator,
  solveStandingPlantFootAnchorIKZeroGC,
  stepBilateralStrikeTriggersZeroGC,
} from '../upgrades/ui10/01A_Phase1A_BilateralStrike_Kinematics_And_IK';
import {
  applyAerialShoulderDuelPoseZeroGC,
  applyCelebrationJointChoreoZeroGC,
  applyCollisionPushAndRecoilPoseZeroGC,
  applyDefensiveJockeyJointPoseZeroGC,
  applyMicroSkillJointOverlayZeroGC,
  computeDynamicDribbleFootworkZeroGC,
  stepDefensiveJockeyAndAerialStateZeroGC,
  stepGoalCelebrationAndReactionsZeroGC,
  stepMicroSkillMoveTriggersZeroGC,
} from '../upgrades/ui10/01B_Phase1A_SkillMoves_Jockey_And_Celebrations';
import {
  applyUpgradedAthleteWearShader,
  getProCleatTexturesPBR,
  getProGloveTexturesPBR,
  getProKitTexturesPBR,
  getUpgradedFaceAndHairTexturesPBR,
} from '../upgrades/ui10/02A_Phase1B_AthletePbr_And_MatchBallPbr';

// MODULE: src/three/playerRigShadows.ts
let _sharedContactShadowTex: THREE.Texture | null = null;

export function getSharedContactShadowTexture(): THREE.Texture {
  if (_sharedContactShadowTex) return _sharedContactShadowTex;
  if (typeof document === 'undefined') {
    const size = 16;
    const data = new Uint8Array(size * size * 4);
    const half = (size - 1) * 0.5;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const r = Math.hypot(x - half, y - half) / half;
        const a = r >= 1 ? 0 : Math.round(Math.pow(1 - r, 1.25) * 245);
        const idx = (y * size + x) * 4;
        data[idx] = 2;
        data[idx + 1] = 10;
        data[idx + 2] = 4;
        data[idx + 3] = a;
      }
    }
    const fallbackTex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    fallbackTex.minFilter = THREE.LinearFilter;
    fallbackTex.magFilter = THREE.LinearFilter;
    fallbackTex.needsUpdate = true;
    _sharedContactShadowTex = fallbackTex;
    return fallbackTex;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 58);
  grad.addColorStop(0, 'rgba(2, 10, 4, 0.96)');
  grad.addColorStop(0.40, 'rgba(2, 10, 4, 0.78)');
  grad.addColorStop(0.72, 'rgba(2, 10, 4, 0.34)');
  grad.addColorStop(1, 'rgba(2, 10, 4, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  _sharedContactShadowTex = tex;
  return tex;
}

let _sharedCoreShadowGeo: THREE.PlaneGeometry | null = null;
let _sharedCleatShadowGeo: THREE.PlaneGeometry | null = null;
// World azimuth matching keyFloodlight (+24, +48, +30) shadow cast direction (-0.625, -0.781)
const _FLOODLIGHT_SHADOW_WORLD_ANGLE = Math.atan2(0.781, -0.625);

export function createThreeLobeContactShadowRig(root: THREE.Group): ContactShadowRig {
  const tex = getSharedContactShadowTexture();
  if (!_sharedCoreShadowGeo) _sharedCoreShadowGeo = new THREE.PlaneGeometry(1.92, 0.96);
  if (!_sharedCleatShadowGeo) _sharedCleatShadowGeo = new THREE.PlaneGeometry(0.56, 0.38);
  const makeLobe = (geo: THREE.PlaneGeometry, y: number, opacity: number): THREE.Mesh => {
    const mat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      depthWrite: false,
      opacity,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.x = -Math.PI * 0.5;
    mesh.position.y = y;
    mesh.renderOrder = 2;
    root.add(mesh);
    return mesh;
  };

  const coreShadow = makeLobe(_sharedCoreShadowGeo, 0.011, 0.66);
  const leftCleatShadow = makeLobe(_sharedCleatShadowGeo, 0.015, 0.88);
  const rightCleatShadow = makeLobe(_sharedCleatShadowGeo, 0.015, 0.88);
  coreShadow.visible = false;
  leftCleatShadow.visible = false;
  rightCleatShadow.visible = false;
  return { coreShadow, leftCleatShadow, rightCleatShadow };
}

export function updateThreeLobeContactShadowRigZeroGC(
  shadows: ContactShadowRig,
  player: PlayerState,
  heightScale: number,
  root?: THREE.Group
): void {
  const sx = Math.max(0.5, heightScale * PLAYER_WIDTH_SCALE);
  const sy = Math.max(0.5, heightScale * PLAYER_HEIGHT_SCALE);
  const rootX = root ? root.position.x : player.pos.x;
  const rootZ = root ? root.position.z : player.pos.z;
  const rootYaw = root ? root.rotation.y : -player.pelvisYaw;
  const hasGpuShadow = Boolean(root?.userData?.hasGpuShadow);
  const cosR = Math.cos(rootYaw);
  const sinR = Math.sin(rootYaw);

  const jumpAlt = Math.max(0, player.pos.y);
  const isSliding = player.slideTimer > 0 || (player.animAction === PlayerAnimAction.SLIDE_TACKLE && player.animTimer > 0);
  const isDiving = player.animAction === PlayerAnimAction.GK_SAVE_DIVE && player.animTimer > 0;

  // Strictly zero shadows rendered on the grass surface
  shadows.coreShadow.visible = false;
  shadows.leftCleatShadow.visible = false;
  shadows.rightCleatShadow.visible = false;
  void sx;
  void sy;
  void rootX;
  void rootZ;
  void rootYaw;
  void hasGpuShadow;
  void cosR;
  void sinR;
  void jumpAlt;
  void isSliding;
  void isDiving;
}

// MODULE: src/three/PlayerMesh.ts
export interface ArticulatedArm {
  scapulaPivot: THREE.Group;
  claviclePivot: THREE.Group;
  shoulderPivot: THREE.Group;
  upperArmRollPivot: THREE.Group;
  elbowPivot: THREE.Group;
  forearmRollPivot: THREE.Group;
  wristPivot: THREE.Group;
  handPivot: THREE.Group;
  fingersPivot: THREE.Group;
  thumbPivot: THREE.Group;
}

export interface ArticulatedLeg {
  hipPivot: THREE.Group;
  shortsVisualPivot: THREE.Group;
  kneePivot: THREE.Group;
  calfVisualPivot: THREE.Group;
  anklePivot: THREE.Group;
  heelVisualPivot: THREE.Group;
  toePivot: THREE.Group;
}

export type AthleteWearUniforms = ExtendedAthleteWearUniforms;

export interface PlayerRig {
  root: THREE.Group;
  pelvisGroup: THREE.Group;
  pelvisVisualPivot: THREE.Group;
  lowerSpinePivot: THREE.Group;
  waistPivot: THREE.Group;
  midSpinePivot: THREE.Group;
  chestPivot: THREE.Group;
  upperTorsoPivot: THREE.Group;
  neckPivot: THREE.Group;
  upperNeckPivot: THREE.Group;
  headPivot: THREE.Group;
  leftArm: ArticulatedArm;
  rightArm: ArticulatedArm;
  leftLeg: ArticulatedLeg;
  rightLeg: ArticulatedLeg;
  shadowPlane: THREE.Mesh;
  contactShadows: ContactShadowRig;
  overheadArrow: THREE.Group;
  overheadPowerGroup: THREE.Group;
  overheadPowerFill: THREE.Mesh;
  overheadPowerMat: THREE.MeshBasicMaterial;
  wearUniforms: ExtendedAthleteWearUniforms;
}

const _powerBarColor = new THREE.Color();
const _colorAmber = new THREE.Color(0xf59e0b);
const _colorRose = new THREE.Color(0xf43f5e);
const _contactFootScratch: Vec3 = { x: 0, y: 0, z: 0 };

const _poseScratch: FullBodyPoseAccumulator = {
  targetPelvisY: 0.985,
  pelvisRx: 0, pelvisRy: 0, pelvisRz: 0,
  waistRx: 0, waistRy: 0, waistRz: 0,
  chestRx: 0, chestRy: 0, chestRz: 0,
  neckRy: 0, neckRz: 0, headRy: 0, headRz: 0,
  lClavX: 0, lClavY: 0, rClavX: 0, rClavY: 0,
  lShX: 0, lShY: 0, lShZ: 0, rShX: 0, rShY: 0, rShZ: 0,
  lElbY: 0, lElbZ: 0, rElbY: 0, rElbZ: 0,
  lWristX: 0, lWristZ: 0, rWristX: 0, rWristZ: 0,
  lFingerCurl: 0.36, rFingerCurl: 0.36,
  leftLeg: createZeroLegJointPose(),
  rightLeg: createZeroLegJointPose(),
  smoothRate: 22.0,
  plantFootPinnedSide: 0,
  plantAnkleRollRad: 0,
};

function createAnatomicalLimbGeometry(
  height: number,
  radialSegs: number,
  heightSegs: number,
  sampleProfile: (v: number, theta: number, out: { rx: number; rz: number; cx: number; cz: number }) => void,
  capEnds = true
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const cols = radialSegs + 1;
  const sample = { rx: 0.05, rz: 0.05, cx: 0, cz: 0 };

  for (let iy = 0; iy <= heightSegs; iy++) {
    const v = iy / heightSegs;
    const y = (v - 0.5) * height;
    for (let ix = 0; ix <= radialSegs; ix++) {
      const u = ix / radialSegs;
      const theta = u * Math.PI * 2;
      sampleProfile(v, theta, sample);
      positions.push(
        sample.cx + Math.cos(theta) * sample.rx,
        y,
        sample.cz + Math.sin(theta) * sample.rz
      );
      uvs.push(u, v);
    }
  }

  for (let iy = 0; iy < heightSegs; iy++) {
    for (let ix = 0; ix < radialSegs; ix++) {
      const a = iy * cols + ix;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  if (capEnds) {
    // Bottom cap (v near 0): dedicated cap ring with non-collinear 2D planar radial UVs so screen-space tangent derivatives never divide by zero
    sampleProfile(0, 0, sample);
    const botCenter = positions.length / 3;
    positions.push(sample.cx, -0.5 * height, sample.cz);
    uvs.push(0.5, 0.06);
    const botRingStart = positions.length / 3;
    for (let ix = 0; ix <= radialSegs; ix++) {
      const u = ix / radialSegs;
      const theta = u * Math.PI * 2;
      sampleProfile(0, theta, sample);
      positions.push(
        sample.cx + Math.cos(theta) * sample.rx,
        -0.5 * height,
        sample.cz + Math.sin(theta) * sample.rz
      );
      uvs.push(0.5 + Math.cos(theta) * 0.14, 0.06 + Math.sin(theta) * 0.05);
    }
    for (let ix = 0; ix < radialSegs; ix++) {
      indices.push(botCenter, botRingStart + ix, botRingStart + ix + 1);
    }

    // Top cap (v near 1): dedicated cap ring with non-collinear 2D planar radial UVs
    sampleProfile(1, 0, sample);
    const topCenter = positions.length / 3;
    positions.push(sample.cx, 0.5 * height, sample.cz);
    uvs.push(0.5, 0.94);
    const topRingStart = positions.length / 3;
    for (let ix = 0; ix <= radialSegs; ix++) {
      const u = ix / radialSegs;
      const theta = u * Math.PI * 2;
      sampleProfile(1, theta, sample);
      positions.push(
        sample.cx + Math.cos(theta) * sample.rx,
        0.5 * height,
        sample.cz + Math.sin(theta) * sample.rz
      );
      uvs.push(0.5 + Math.cos(theta) * 0.14, 0.94 + Math.sin(theta) * 0.05);
    }
    for (let ix = 0; ix < radialSegs; ix++) {
      indices.push(topCenter, topRingStart + ix + 1, topRingStart + ix);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createSculptedTorsoGeometry(buildWidthScale: number): THREE.BufferGeometry {
  const halfSegs = 18;
  const heightSegs = 18;
  const totalHeight = 0.372;
  const positions: number[] = [];
  const uvs: number[] = [];
  const frontIndices: number[] = [];
  const backIndices: number[] = [];

  const appendHemisphere = (isFront: boolean, targetIndices: number[]): void => {
    const baseVert = positions.length / 3;
    const cols = halfSegs + 1;
    for (let iy = 0; iy <= heightSegs; iy++) {
      const v = iy / heightSegs;
      const y = v * totalHeight;
      const waistToChest = Math.sin(Math.min(1, v * 1.16) * Math.PI * 0.5);
      const latFlare = Math.exp(-Math.pow((v - 0.60) / 0.28, 2));
      const shoulderTaper = v > 0.79 ? Math.pow((v - 0.79) / 0.21, 1.75) : 0;
      const baseRx = (0.128 + waistToChest * 0.036) * (1 - shoulderTaper * 0.30);
      const rz =
        (0.188 + waistToChest * 0.068 + latFlare * 0.014) *
        buildWidthScale *
        (1 - shoulderTaper * 0.26);
      const pecBand = Math.exp(-Math.pow((v - 0.67) / 0.19, 2));
      const ribAbsBand = Math.exp(-Math.pow((v - 0.30) / 0.22, 2));
      const scapBand = Math.exp(-Math.pow((v - 0.71) / 0.21, 2));

      for (let ix = 0; ix <= halfSegs; ix++) {
        const f = ix / halfSegs;
        const theta = isFront ? Math.PI * 0.5 - f * Math.PI : -Math.PI * 0.5 - f * Math.PI;
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        const latAbs = Math.abs(st);
        let rx = baseRx;
        if (ct >= 0) {
          // Defined twin pectoral plates with subtle sternal groove & upper abdominal contour
          const pecLobe = Math.sin(Math.min(1, latAbs * 1.65) * Math.PI) * ct;
          const sternumGroove = Math.exp(-Math.pow(st / 0.14, 2)) * ct * ct;
          rx += pecBand * (pecLobe * 0.019 - sternumGroove * 0.007) + ribAbsBand * ct * ct * 0.008;
        } else {
          // Sculpted scapular lats & central thoracic spinal furrow
          const backC = -ct;
          const scapLobe = Math.sin(Math.min(1, latAbs * 1.55) * Math.PI) * backC;
          const spineFurrow = Math.exp(-Math.pow(st / 0.13, 2)) * backC * backC;
          rx += scapBand * (scapLobe * 0.015 - spineFurrow * 0.009);
        }
        const archShiftX = Math.sin(v * Math.PI) * 0.006;
        positions.push(ct * rx + archShiftX, y, st * rz);
        uvs.push(0.04 + f * 0.92, v);
      }
    }
    for (let iy = 0; iy < heightSegs; iy++) {
      for (let ix = 0; ix < halfSegs; ix++) {
        const a = baseVert + iy * cols + ix;
        const b = a + 1;
        const c = a + cols;
        const d = c + 1;
        targetIndices.push(a, b, d, a, d, c);
      }
    }
  };

  appendHemisphere(true, frontIndices);
  appendHemisphere(false, backIndices);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(frontIndices.concat(backIndices));
  geo.addGroup(0, frontIndices.length, 0);
  geo.addGroup(frontIndices.length, backIndices.length, 1);
  geo.computeVertexNormals();
  return geo;
}

function dampEuler(rot: THREE.Euler, tx: number, ty: number, tz: number, lambda: number, dt: number): void {
  const k = 1.0 - Math.exp(-lambda * dt);
  rot.x += wrapAngleUi10(tx - rot.x) * k;
  rot.y += wrapAngleUi10(ty - rot.y) * k;
  rot.z += wrapAngleUi10(tz - rot.z) * k;
}

const _swingLegScratch: BilateralLegJointPose = createZeroLegJointPose();

// Exact zero-GC FK height evaluator of lowest cleat point (heel cup, metatarsal hinge, or forefoot stud)
// in rig.root local space (where y = 0 is turf surface).
function evaluateMinCleatRootYZeroGC(
  pelvisY: number,
  pRx: number,
  pRy: number,
  pRz: number,
  hipLatZ: number,
  leg: BilateralLegJointPose
): number {
  const cPRx = Math.cos(pRx), sPRx = Math.sin(pRx);
  const cPRy = Math.cos(pRy), sPRy = Math.sin(pRy);
  const cPRz = Math.cos(pRz), sPRz = Math.sin(pRz);

  const cHx = Math.cos(leg.hipX), sHx = Math.sin(leg.hipX);
  const cHy = Math.cos(leg.hipY), sHy = Math.sin(leg.hipY);
  const cHz = Math.cos(leg.hipZ), sHz = Math.sin(leg.hipZ);

  const cKz = Math.cos(leg.kneeZ), sKz = Math.sin(leg.kneeZ);
  const cAx = Math.cos(leg.ankleX), sAx = Math.sin(leg.ankleX);
  const cAy = Math.cos(leg.ankleY), sAy = Math.sin(leg.ankleY);
  const cAz = Math.cos(leg.ankleZ), sAz = Math.sin(leg.ankleZ);
  const cTz = Math.cos(leg.toeZ), sTz = Math.sin(leg.toeZ);

  // Pelvis local -> root world-local Y row vector (row 1 of Rx(pRx)*Ry(pRy)*Rz(pRz)):
  // Rx = [1, 0, 0; 0, cRx, -sRx; 0, sRx, cRx]
  // Row 1 of Rx*Ry*Rz:
  // x: cPRx*sPRz + sPRx*sPRy*cPRz ... wait: evaluate step-by-step per point via direct vector transforms (zero matrix mistakes!)
  const toRootY = (ax: number, ay: number, az: number): number => {
    // 1. Ankle rotation ('XYZ' = Rx * Ry * Rz):
    const z1x = ax * cAz - ay * sAz;
    const z1y = ax * sAz + ay * cAz;
    const y1x = z1x * cAy + az * sAy;
    const y1z = -z1x * sAy + az * cAy;
    const aOutX = y1x;
    const aOutY = z1y * cAx - y1z * sAx - 0.44;
    const aOutZ = z1y * sAx + y1z * cAx;

    // 2. Knee rotation Rz(kneeZ):
    const kOutX = aOutX * cKz - aOutY * sKz;
    const kOutY = aOutX * sKz + aOutY * cKz - 0.46;
    const kOutZ = aOutZ;

    // 3. Hip rotation ('XYZ' = Rx * Ry * Rz):
    const hzX = kOutX * cHz - kOutY * sHz;
    const hzY = kOutX * sHz + kOutY * cHz;
    const hyX = hzX * cHy + kOutZ * sHy;
    const hyZ = -hzX * sHy + kOutZ * cHy;
    const hOutX = hyX;
    const hOutY = hzY * cHx - hyZ * sHx - 0.08;
    const hOutZ = hzY * sHx + hyZ * cHx + hipLatZ;

    // 4. Pelvis rotation ('XYZ' = Rx * Ry * Rz):
    const pzX = hOutX * cPRz - hOutY * sPRz;
    const pzY = hOutX * sPRz + hOutY * cPRz;
    const pyX = pzX * cPRy + hOutZ * sPRy;
    const pyZ = -pzX * sPRy + hOutZ * cPRy;
    void pyX;
    return pelvisY + (pzY * cPRx - pyZ * sPRx);
  };

  let minY = toRootY(0.004, -0.064, 0); // Heel soleplate bottom center
  const heelBackY = toRootY(-0.056, -0.064, 0);
  if (heelBackY < minY) minY = heelBackY;
  const heelFrontY = toRootY(0.064, -0.064, 0);
  if (heelFrontY < minY) minY = heelFrontY;
  const heelLeftY = toRootY(0.004, -0.064, -0.050);
  if (heelLeftY < minY) minY = heelLeftY;
  const heelRightY = toRootY(0.004, -0.064, 0.050);
  if (heelRightY < minY) minY = heelRightY;

  const metaY = toRootY(0.078, -0.064, 0); // Metatarsal ball-of-foot sole
  if (metaY < minY) minY = metaY;
  const metaLeftY = toRootY(0.078, -0.064, -0.054);
  if (metaLeftY < minY) minY = metaLeftY;
  const metaRightY = toRootY(0.078, -0.064, 0.054);
  if (metaRightY < minY) minY = metaRightY;

  // Rear & front studs + toePivot-rotated forefoot/vamp lower rim inside toePivot(0.078, -0.032, 0)
  const heelBackStudY = toRootY(-0.022, -0.075, 0);
  if (heelBackStudY < minY) minY = heelBackStudY;
  const rStudAx = 0.078 + 0.025 * cTz - -0.042 * sTz;
  const rStudAy = -0.032 + 0.025 * sTz + -0.042 * cTz;
  const fStudAx = 0.078 + 0.094 * cTz - -0.042 * sTz;
  const fStudAy = -0.032 + 0.094 * sTz + -0.042 * cTz;
  const foreSoleFrontAx = 0.078 + 0.128 * cTz - -0.029 * sTz;
  const foreSoleFrontAy = -0.032 + 0.128 * sTz + -0.029 * cTz;
  const foreSoleBackAx = 0.078 + -0.012 * cTz - -0.029 * sTz;
  const foreSoleBackAy = -0.032 + -0.012 * sTz + -0.029 * cTz;
  const toeTipAx = 0.078 + 0.128 * cTz - -0.028 * sTz;
  const toeTipAy = -0.032 + 0.128 * sTz + -0.028 * cTz;
  const vampBotAx = 0.078 + 0.058 * cTz - -0.042 * sTz;
  const vampBotAy = -0.032 + 0.058 * sTz + -0.042 * cTz;

  const toeTipCenterY = toRootY(toeTipAx, toeTipAy, 0);
  if (toeTipCenterY < minY) minY = toeTipCenterY;
  const foreSoleCenterY = toRootY(foreSoleFrontAx, foreSoleFrontAy, 0);
  if (foreSoleCenterY < minY) minY = foreSoleCenterY;
  const vampBotY = toRootY(vampBotAx, vampBotAy, 0);
  if (vampBotY < minY) minY = vampBotY;

  for (let i = 0; i < 2; i++) {
    const sz = i === 0 ? -0.046 : 0.046;
    const ry = toRootY(rStudAx, rStudAy, sz);
    if (ry < minY) minY = ry;
    const fy = toRootY(fStudAx, fStudAy, sz);
    if (fy < minY) minY = fy;
    const fsy = toRootY(foreSoleFrontAx, foreSoleFrontAy, sz * 1.18);
    if (fsy < minY) minY = fsy;
    const fsby = toRootY(foreSoleBackAx, foreSoleBackAy, sz * 1.18);
    if (fsby < minY) minY = fsby;
    const vby = toRootY(vampBotAx, vampBotAy, sz * 1.24);
    if (vby < minY) minY = vby;
    const ty = toRootY(toeTipAx, toeTipAy, sz * 0.94);
    if (ty < minY) minY = ty;
    const heelStudY = toRootY(-0.012, -0.076, i === 0 ? -0.041 : 0.041);
    if (heelStudY < minY) minY = heelStudY;
    const heelRimY = toRootY(-0.056, -0.064, i === 0 ? -0.048 : 0.048);
    if (heelRimY < minY) minY = heelRimY;
  }
  return minY;
}

function enforceGroundedFootClearanceZeroGC(
  pelvisY: number,
  pRx: number,
  pRy: number,
  pRz: number,
  hipLatZ: number,
  leg: BilateralLegJointPose,
  inStance: boolean,
  minLocalFloorOffset = 0
): number {
  const minTarget = (inStance ? 0.066 : 0.080) + minLocalFloorOffset;
  let minY = evaluateMinCleatRootYZeroGC(pelvisY, pRx, pRy, pRz, hipLatZ, leg);
  if (minY >= minTarget) return 0;

  // 1) Gently level extreme lateral ankle inversion/eversion roll if a side stud edge dipped below turf
  if (Math.abs(leg.ankleX) > 0.06) {
    leg.ankleX *= 0.45;
    minY = evaluateMinCleatRootYZeroGC(pelvisY, pRx, pRy, pRz, hipLatZ, leg);
    if (minY >= minTarget) return 0;
  }

  if (!inStance) {
    // 2) Pull pointed toes/ankle up cleanly when sweeping close to grass (e.g. kick bottom-dead-center or late recovery)
    if (leg.ankleZ < 0.36 || leg.toeZ < 0.10) {
      const defNow = minTarget - minY;
      leg.ankleZ = Math.min(0.36, leg.ankleZ + Math.min(0.68, defNow * 5.6 + 0.05));
      leg.toeZ = Math.min(0.22, Math.max(0.04, leg.toeZ + defNow * 2.6));
      minY = evaluateMinCleatRootYZeroGC(pelvisY, pRx, pRy, pRz, hipLatZ, leg);
      if (minY >= minTarget) return 0;
    }
    // 3) Lift hip & fold knee naturally (never over-crushing behind thigh) until swing cleat glides visibly above grass
    for (let iter = 0; iter < 8 && minY < minTarget; iter++) {
      const deficit = minTarget - minY;
      const prevKnee = leg.kneeZ;
      leg.kneeZ = clampUi10(leg.kneeZ - Math.min(0.34, deficit * 3.2 + 0.03), -1.48, -0.06);
      const kneeDelta = prevKnee - leg.kneeZ;
      if (kneeDelta < 0.04 || iter >= 2) {
        leg.hipZ = clampUi10(leg.hipZ + Math.min(0.38, deficit * 3.0 + 0.04), -1.20, 1.65);
      }
      minY = evaluateMinCleatRootYZeroGC(pelvisY, pRx, pRy, pRz, hipLatZ, leg);
    }
  } else {
    // Planted stance cleat: level downward toe-point cleanly and return remaining deficit to lift pelvis cleanly
    // (NEVER over-fold the stance knee into a deep squat that hides cleats behind the shin!)
    if (leg.ankleZ < 0.10 || leg.toeZ < 0.0) {
      const defNow = minTarget - minY;
      leg.ankleZ = Math.min(0.22, leg.ankleZ + Math.min(0.52, defNow * 4.2 + 0.03));
      leg.toeZ = Math.max(0.0, leg.toeZ);
      minY = evaluateMinCleatRootYZeroGC(pelvisY, pRx, pRy, pRz, hipLatZ, leg);
      if (minY >= minTarget) return 0;
    }
    const maxGentleFlex = Math.max(-0.92, leg.kneeZ - 0.14);
    for (let iter = 0; iter < 2 && minY < minTarget; iter++) {
      const deficit = minTarget - minY;
      leg.kneeZ = clampUi10(leg.kneeZ - Math.min(0.08, deficit * 1.4), maxGentleFlex, -0.06);
      minY = evaluateMinCleatRootYZeroGC(pelvisY, pRx, pRy, pRz, hipLatZ, leg);
    }
  }
  return Math.max(0, minTarget - minY);
}

const _renderedLegLScratch: BilateralLegJointPose = createZeroLegJointPose();
const _renderedLegRScratch: BilateralLegJointPose = createZeroLegJointPose();

function readRenderedLegIntoScratch(leg: ArticulatedLeg, out: BilateralLegJointPose): void {
  out.hipX = leg.hipPivot.rotation.x;
  out.hipY = leg.hipPivot.rotation.y;
  out.hipZ = leg.hipPivot.rotation.z;
  out.kneeZ = leg.kneePivot.rotation.z;
  out.ankleX = leg.anklePivot.rotation.x;
  out.ankleY = leg.anklePivot.rotation.y;
  out.ankleZ = leg.anklePivot.rotation.z;
  out.toeZ = leg.toePivot.rotation.z;
}

export function evaluateRenderedRigMinCleatYZeroGC(rig: PlayerRig, buildWidthScale = 1): number {
  const pY = rig.pelvisGroup.position.y;
  const pRx = rig.pelvisGroup.rotation.x;
  const pRy = rig.pelvisGroup.rotation.y;
  const pRz = rig.pelvisGroup.rotation.z;
  const actualBuildScale =
    typeof rig.root.userData.buildWidthScale === 'number'
      ? (rig.root.userData.buildWidthScale as number)
      : buildWidthScale;
  readRenderedLegIntoScratch(rig.leftLeg, _renderedLegLScratch);
  readRenderedLegIntoScratch(rig.rightLeg, _renderedLegRScratch);
  const minL = evaluateMinCleatRootYZeroGC(pY, pRx, pRy, pRz, -0.135 * actualBuildScale, _renderedLegLScratch);
  const minR = evaluateMinCleatRootYZeroGC(pY, pRx, pRy, pRz, 0.135 * actualBuildScale, _renderedLegRScratch);
  return Math.min(minL, minR);
}

export function enforceRenderedRigFootClearanceZeroGC(
  rig: PlayerRig,
  buildWidthScale: number,
  lInStance: boolean,
  rInStance: boolean,
  minLocalFloorOffset = 0,
  pelvisLiftOnly = false
): void {
  let pY = rig.pelvisGroup.position.y;
  const pRx = rig.pelvisGroup.rotation.x;
  const pRy = rig.pelvisGroup.rotation.y;
  const pRz = rig.pelvisGroup.rotation.z;
  const actualBuildScale =
    typeof rig.root.userData.buildWidthScale === 'number'
      ? (rig.root.userData.buildWidthScale as number)
      : buildWidthScale;

  readRenderedLegIntoScratch(rig.leftLeg, _renderedLegLScratch);
  readRenderedLegIntoScratch(rig.rightLeg, _renderedLegRScratch);

  if (pelvisLiftOnly) {
    // Hard floor guarantee for low turf slides & GK dives: lift pelvis so cleats skim cleanly above grass y=0
    const minL = evaluateMinCleatRootYZeroGC(pY, pRx, pRy, pRz, -0.135 * actualBuildScale, _renderedLegLScratch);
    const minR = evaluateMinCleatRootYZeroGC(pY, pRx, pRy, pRz, 0.135 * actualBuildScale, _renderedLegRScratch);
    const hardFloor = 0.070 + minLocalFloorOffset;
    const lowest = Math.min(minL, minR);
    if (lowest < hardFloor) {
      rig.pelvisGroup.position.y = pY + (hardFloor - lowest) + 0.002;
    }
    return;
  }

  const prevLHipZ = _renderedLegLScratch.hipZ;
  const prevLKneeZ = _renderedLegLScratch.kneeZ;
  const prevRHipZ = _renderedLegRScratch.hipZ;
  const prevRKneeZ = _renderedLegRScratch.kneeZ;

  const defL = enforceGroundedFootClearanceZeroGC(
    pY,
    pRx,
    pRy,
    pRz,
    -0.135 * actualBuildScale,
    _renderedLegLScratch,
    lInStance,
    minLocalFloorOffset
  );
  const defR = enforceGroundedFootClearanceZeroGC(
    pY,
    pRx,
    pRy,
    pRz,
    0.135 * actualBuildScale,
    _renderedLegRScratch,
    rInStance,
    minLocalFloorOffset
  );

  // Clamp per-frame post-damp hipZ/kneeZ clearance corrections to [-0.14, 0.14] rad so cleats stay above grass without joint pops
  _renderedLegLScratch.hipZ = prevLHipZ + clampUi10(_renderedLegLScratch.hipZ - prevLHipZ, -0.14, 0.14);
  _renderedLegLScratch.kneeZ = prevLKneeZ + clampUi10(_renderedLegLScratch.kneeZ - prevLKneeZ, -0.14, 0.14);
  _renderedLegRScratch.hipZ = prevRHipZ + clampUi10(_renderedLegRScratch.hipZ - prevRHipZ, -0.14, 0.14);
  _renderedLegRScratch.kneeZ = prevRKneeZ + clampUi10(_renderedLegRScratch.kneeZ - prevRKneeZ, -0.14, 0.14);

  // Write back adjusted ankle/knee/hip clearance
  rig.leftLeg.hipPivot.rotation.z = _renderedLegLScratch.hipZ;
  rig.leftLeg.kneePivot.rotation.z = _renderedLegLScratch.kneeZ;
  rig.leftLeg.anklePivot.rotation.x = _renderedLegLScratch.ankleX;
  rig.leftLeg.anklePivot.rotation.z = _renderedLegLScratch.ankleZ;
  rig.leftLeg.toePivot.rotation.z = _renderedLegLScratch.toeZ;

  rig.rightLeg.hipPivot.rotation.z = _renderedLegRScratch.hipZ;
  rig.rightLeg.kneePivot.rotation.z = _renderedLegRScratch.kneeZ;
  rig.rightLeg.anklePivot.rotation.x = _renderedLegRScratch.ankleX;
  rig.rightLeg.anklePivot.rotation.z = _renderedLegRScratch.ankleZ;
  rig.rightLeg.toePivot.rotation.z = _renderedLegRScratch.toeZ;

  const maxDef = Math.max(defL, defR);
  if (maxDef > 0) {
    pY += maxDef + 0.003;
    rig.pelvisGroup.position.y = pY;
  }

  // Final post-lift mathematical guard so zero cleat vertices ever dip into grass blades
  const finalMinL = evaluateMinCleatRootYZeroGC(pY, pRx, pRy, pRz, -0.135 * actualBuildScale, _renderedLegLScratch);
  const finalMinR = evaluateMinCleatRootYZeroGC(pY, pRx, pRy, pRz, 0.135 * actualBuildScale, _renderedLegRScratch);
  const finalFloor = (lInStance || rInStance ? 0.066 : 0.080) + minLocalFloorOffset;
  const finalLowest = Math.min(finalMinL, finalMinR);
  if (finalLowest < finalFloor) {
    rig.pelvisGroup.position.y = pY + (finalFloor - finalLowest) + 0.002;
  }
}

// ============================================================================
// 5X MULTI-SKELETON PROCEDURAL MOTION BANK (10 BIOMECHANICAL LOCOMOTION ARCHETYPES)
// ============================================================================
export enum MotionSkeletonId {
  SPLIT_STEP_IDLE = 0,
  TACTICAL_SCAN_WALK = 1,
  COMPOSED_TEMPO_JOG = 2,
  EXPLOSIVE_PISTON_ACCEL = 3,
  MAXIMAL_UPRIGHT_SPRINT = 4,
  AGILE_SPRINT_DRIBBLE = 5,
  LOW_COM_LATERAL_JOCKEY = 6,
  DROP_HIP_BACKPEDAL = 7,
  CHOPPING_DECEL_BRAKE = 8,
  INTERCEPT_BOUND_LUNGE = 9,
}

export const MOTION_SKELETON_COUNT = 10;

interface MotionSkeletonArchetypeSpec {
  pelvisDrop: number;
  fwdLean: number;
  pelvisPitch: number;
  pelvisTwistAmp: number;
  pelvisRollAmp: number;
  thoracicTwistAmp: number;
  armSwingAmp: number;
  elbowBaseFlex: number;
  armFlareOut: number;
  frontKneeLift: number;
  rearHipExt: number;
  recoveryHeelFold: number;
  stanceKneeFlex: number;
  trackWidthOffset: number;
  ankleDorsiAmp: number;
  anklePlantarAmp: number;
  smoothRateBoost: number;
}

const MOTION_SKELETON_BANK: readonly MotionSkeletonArchetypeSpec[] = [
  // 0: SPLIT_STEP_IDLE — Poised athletic ball-watching ready stance
  {
    pelvisDrop: 0.006, fwdLean: -0.012, pelvisPitch: -0.006, pelvisTwistAmp: 0.016, pelvisRollAmp: 0.012,
    thoracicTwistAmp: 0.022, armSwingAmp: 0.06, elbowBaseFlex: 0.28, armFlareOut: 0.095,
    frontKneeLift: 0.12, rearHipExt: 0.08, recoveryHeelFold: 0.16, stanceKneeFlex: 0.08,
    trackWidthOffset: 0.014, ankleDorsiAmp: 0.06, anklePlantarAmp: 0.05, smoothRateBoost: 0,
  },
  // 1: TACTICAL_SCAN_WALK — Upright pendular heel-to-toe scanning walk
  {
    pelvisDrop: 0.014, fwdLean: -0.044, pelvisPitch: -0.010, pelvisTwistAmp: 0.048, pelvisRollAmp: 0.022,
    thoracicTwistAmp: 0.054, armSwingAmp: 0.34, elbowBaseFlex: 0.52, armFlareOut: 0.085,
    frontKneeLift: 0.52, rearHipExt: 0.34, recoveryHeelFold: 0.68, stanceKneeFlex: 0.12,
    trackWidthOffset: 0.010, ankleDorsiAmp: 0.18, anklePlantarAmp: 0.24, smoothRateBoost: 2.0,
  },
  // 2: COMPOSED_TEMPO_JOG — Balanced fluid midfield cruising rhythm
  {
    pelvisDrop: 0.026, fwdLean: -0.078, pelvisPitch: -0.018, pelvisTwistAmp: 0.068, pelvisRollAmp: 0.028,
    thoracicTwistAmp: 0.082, armSwingAmp: 0.54, elbowBaseFlex: 1.04, armFlareOut: 0.105,
    frontKneeLift: 0.82, rearHipExt: 0.50, recoveryHeelFold: 1.18, stanceKneeFlex: 0.20,
    trackWidthOffset: 0.006, ankleDorsiAmp: 0.26, anklePlantarAmp: 0.36, smoothRateBoost: 5.5,
  },
  // 3: EXPLOSIVE_PISTON_ACCEL — Deep triple-extension first-step explosive drive launch
  {
    pelvisDrop: 0.084, fwdLean: -0.305, pelvisPitch: -0.082, pelvisTwistAmp: 0.142, pelvisRollAmp: 0.054,
    thoracicTwistAmp: 0.178, armSwingAmp: 1.12, elbowBaseFlex: 1.42, armFlareOut: 0.175,
    frontKneeLift: 1.72, rearHipExt: 1.08, recoveryHeelFold: 1.80, stanceKneeFlex: 0.26,
    trackWidthOffset: 0.042, ankleDorsiAmp: 0.48, anklePlantarAmp: 0.70, smoothRateBoost: 16.5,
  },
  // 4: MAXIMAL_UPRIGHT_SPRINT — Powerful high-hip elastic top-speed athletic sprint mechanics
  {
    pelvisDrop: 0.042, fwdLean: -0.188, pelvisPitch: -0.040, pelvisTwistAmp: 0.156, pelvisRollAmp: 0.048,
    thoracicTwistAmp: 0.168, armSwingAmp: 1.04, elbowBaseFlex: 1.44, armFlareOut: 0.140,
    frontKneeLift: 1.48, rearHipExt: 0.88, recoveryHeelFold: 2.02, stanceKneeFlex: 0.20,
    trackWidthOffset: 0.004, ankleDorsiAmp: 0.46, anklePlantarAmp: 0.64, smoothRateBoost: 15.0,
  },
  // 5: AGILE_SPRINT_DRIBBLE — Poised high-cadence forefoot ball-control sprint
  {
    pelvisDrop: 0.048, fwdLean: -0.182, pelvisPitch: -0.038, pelvisTwistAmp: 0.104, pelvisRollAmp: 0.038,
    thoracicTwistAmp: 0.118, armSwingAmp: 0.78, elbowBaseFlex: 1.24, armFlareOut: 0.190,
    frontKneeLift: 1.18, rearHipExt: 0.68, recoveryHeelFold: 1.56, stanceKneeFlex: 0.23,
    trackWidthOffset: 0.020, ankleDorsiAmp: 0.36, anklePlantarAmp: 0.48, smoothRateBoost: 15.5,
  },
  // 6: LOW_COM_LATERAL_JOCKEY — Wide abducted non-crossing defensive shuffle
  {
    pelvisDrop: 0.062, fwdLean: -0.118, pelvisPitch: -0.028, pelvisTwistAmp: 0.032, pelvisRollAmp: 0.044,
    thoracicTwistAmp: 0.046, armSwingAmp: 0.28, elbowBaseFlex: 1.08, armFlareOut: 0.245,
    frontKneeLift: 0.58, rearHipExt: 0.30, recoveryHeelFold: 0.88, stanceKneeFlex: 0.34,
    trackWidthOffset: 0.048, ankleDorsiAmp: 0.24, anklePlantarAmp: 0.26, smoothRateBoost: 11.0,
  },
  // 7: DROP_HIP_BACKPEDAL — Chest-over-toes balanced defensive retreat gait
  {
    pelvisDrop: 0.046, fwdLean: -0.104, pelvisPitch: -0.022, pelvisTwistAmp: 0.044, pelvisRollAmp: 0.026,
    thoracicTwistAmp: 0.056, armSwingAmp: 0.38, elbowBaseFlex: 1.02, armFlareOut: 0.165,
    frontKneeLift: 0.48, rearHipExt: 0.58, recoveryHeelFold: 0.94, stanceKneeFlex: 0.28,
    trackWidthOffset: 0.026, ankleDorsiAmp: 0.28, anklePlantarAmp: 0.32, smoothRateBoost: 9.5,
  },
  // 8: CHOPPING_DECEL_BRAKE — Deep eccentric quad sink & outrigger counterbalance brake
  {
    pelvisDrop: 0.084, fwdLean: -0.088, pelvisPitch: 0.018, pelvisTwistAmp: 0.042, pelvisRollAmp: 0.036,
    thoracicTwistAmp: 0.064, armSwingAmp: 0.42, elbowBaseFlex: 0.92, armFlareOut: 0.285,
    frontKneeLift: 0.74, rearHipExt: 0.26, recoveryHeelFold: 1.06, stanceKneeFlex: 0.42,
    trackWidthOffset: 0.038, ankleDorsiAmp: 0.34, anklePlantarAmp: 0.20, smoothRateBoost: 16.0,
  },
  // 9: INTERCEPT_BOUND_LUNGE — Dynamic large-step jump/leg-reach bound to catch nearby ball
  {
    pelvisDrop: 0.058, fwdLean: -0.168, pelvisPitch: -0.036, pelvisTwistAmp: 0.118, pelvisRollAmp: 0.048,
    thoracicTwistAmp: 0.128, armSwingAmp: 0.84, elbowBaseFlex: 0.86, armFlareOut: 0.295,
    frontKneeLift: 1.44, rearHipExt: 0.88, recoveryHeelFold: 1.38, stanceKneeFlex: 0.30,
    trackWidthOffset: 0.032, ankleDorsiAmp: 0.38, anklePlantarAmp: 0.52, smoothRateBoost: 18.0,
  },
];

export interface BlendedSkeletonPostureOut {
  pelvisDrop: number;
  fwdLean: number;
  pelvisPitch: number;
  pelvisTwistAmp: number;
  pelvisRollAmp: number;
  thoracicTwistAmp: number;
  armSwingAmp: number;
  elbowBaseFlex: number;
  armFlareOut: number;
  frontKneeLift: number;
  rearHipExt: number;
  recoveryHeelFold: number;
  stanceKneeFlex: number;
  trackWidthOffset: number;
  ankleDorsiAmp: number;
  anklePlantarAmp: number;
  smoothRateBoost: number;
  dominantSkeleton: MotionSkeletonId;
  activeSkeletonCount: number;
}

const _rawSkelW = new Float32Array(MOTION_SKELETON_COUNT);
const _blendedSkelOut: BlendedSkeletonPostureOut = {
  pelvisDrop: 0, fwdLean: 0, pelvisPitch: 0, pelvisTwistAmp: 0, pelvisRollAmp: 0,
  thoracicTwistAmp: 0, armSwingAmp: 0, elbowBaseFlex: 0.3, armFlareOut: 0.1,
  frontKneeLift: 0.7, rearHipExt: 0.4, recoveryHeelFold: 1.0, stanceKneeFlex: 0.18,
  trackWidthOffset: 0.01, ankleDorsiAmp: 0.24, anklePlantarAmp: 0.34, smoothRateBoost: 0,
  dominantSkeleton: MotionSkeletonId.SPLIT_STEP_IDLE,
  activeSkeletonCount: 1,
};

function c2Band01(edge0: number, edge1: number, x: number): number {
  const t = clampUi10((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

export function evaluateMultiSkeletonLocomotionBankZeroGC(
  speed: number,
  sprint01: number,
  launch01: number,
  fwdAccelNorm: number,
  braking01: number,
  sideMove01: number,
  backpedal01: number,
  isCarrierDribbling: boolean,
  interceptBound01: number,
  smoothWeightsBuf: Float32Array,
  dt: number
): BlendedSkeletonPostureOut {
  // Compute C2-continuous raw activation weights across all 10 movement skeletons
  const idleW = (1.0 - c2Band01(0.08, 0.95, speed)) * (1.0 - launch01) * (1.0 - interceptBound01);
  const walkUp = c2Band01(0.08, 0.85, speed);
  const walkDown = 1.0 - c2Band01(1.75, 2.95, speed);
  const jogUp = c2Band01(1.65, 2.85, speed);
  const jogDown = 1.0 - c2Band01(4.45, 6.25, speed);
  const sprintTop = Math.max(sprint01, c2Band01(4.65, 6.65, speed));

  const omniDirGate = clampUi10(1.0 - Math.max(sideMove01 * 0.92, backpedal01 * 0.92), 0, 1);
  const accelSurge = clampUi10(Math.max(launch01, c2Band01(0.24, 0.82, fwdAccelNorm) * c2Band01(0.35, 1.8, speed)), 0, 1);
  const decelBrake = clampUi10(Math.max(braking01, c2Band01(0.22, 0.78, -fwdAccelNorm) * c2Band01(0.8, 2.6, speed)), 0, 1);
  const carrierFast = isCarrierDribbling ? c2Band01(1.8, 4.2, speed) : 0;

  _rawSkelW[MotionSkeletonId.SPLIT_STEP_IDLE] = idleW;
  _rawSkelW[MotionSkeletonId.TACTICAL_SCAN_WALK] = walkUp * walkDown * omniDirGate * (1.0 - accelSurge * 0.7);
  _rawSkelW[MotionSkeletonId.COMPOSED_TEMPO_JOG] = jogUp * jogDown * omniDirGate * (1.0 - accelSurge * 0.65) * (1.0 - carrierFast * 0.55);
  _rawSkelW[MotionSkeletonId.EXPLOSIVE_PISTON_ACCEL] = accelSurge * (1.0 - decelBrake * 0.8) * (0.65 + 0.35 * omniDirGate);
  _rawSkelW[MotionSkeletonId.MAXIMAL_UPRIGHT_SPRINT] = sprintTop * omniDirGate * (1.0 - accelSurge * 0.55) * (1.0 - carrierFast * 0.82) * (1.0 - decelBrake * 0.75);
  _rawSkelW[MotionSkeletonId.AGILE_SPRINT_DRIBBLE] = carrierFast * (0.45 + 0.55 * sprintTop) * (1.0 - decelBrake * 0.5);
  _rawSkelW[MotionSkeletonId.LOW_COM_LATERAL_JOCKEY] = sideMove01 * (1.0 - backpedal01 * 0.45) * c2Band01(0.20, 1.15, speed);
  _rawSkelW[MotionSkeletonId.DROP_HIP_BACKPEDAL] = backpedal01 * c2Band01(0.20, 1.15, speed);
  _rawSkelW[MotionSkeletonId.CHOPPING_DECEL_BRAKE] = decelBrake * 1.15;
  _rawSkelW[MotionSkeletonId.INTERCEPT_BOUND_LUNGE] = interceptBound01 * 1.35;

  let rawSum = 0;
  for (let i = 0; i < MOTION_SKELETON_COUNT; i++) rawSum += _rawSkelW[i];
  if (rawSum < 1e-4) {
    _rawSkelW[MotionSkeletonId.SPLIT_STEP_IDLE] = 1.0;
    rawSum = 1.0;
  }
  const invRaw = 1.0 / rawSum;

  const dampK = 1.0 - Math.exp(-16.5 * Math.min(0.05, Math.max(0.001, dt)));
  let smoothSum = 0;
  for (let i = 0; i < MOTION_SKELETON_COUNT; i++) {
    const targetW = _rawSkelW[i] * invRaw;
    const nextW = smoothWeightsBuf[i] + (targetW - smoothWeightsBuf[i]) * dampK;
    smoothWeightsBuf[i] = nextW;
    smoothSum += nextW;
  }
  const invSmooth = smoothSum > 1e-5 ? 1.0 / smoothSum : 1.0;

  let pDrop = 0, fLean = 0, pPitch = 0, pTwist = 0, pRoll = 0, tTwist = 0;
  let aSwing = 0, eFlex = 0, aFlare = 0, fKnee = 0, rHip = 0, hFold = 0;
  let sKnee = 0, trkW = 0, aDorsi = 0, aPlant = 0, sRate = 0;
  let bestW = -1;
  let domId = MotionSkeletonId.SPLIT_STEP_IDLE;
  let activeCount = 0;

  for (let i = 0; i < MOTION_SKELETON_COUNT; i++) {
    const w = smoothWeightsBuf[i] * invSmooth;
    smoothWeightsBuf[i] = w;
    if (w > 0.03) activeCount++;
    if (w > bestW) {
      bestW = w;
      domId = i as MotionSkeletonId;
    }
    const spec = MOTION_SKELETON_BANK[i];
    pDrop += spec.pelvisDrop * w;
    fLean += spec.fwdLean * w;
    pPitch += spec.pelvisPitch * w;
    pTwist += spec.pelvisTwistAmp * w;
    pRoll += spec.pelvisRollAmp * w;
    tTwist += spec.thoracicTwistAmp * w;
    aSwing += spec.armSwingAmp * w;
    eFlex += spec.elbowBaseFlex * w;
    aFlare += spec.armFlareOut * w;
    fKnee += spec.frontKneeLift * w;
    rHip += spec.rearHipExt * w;
    hFold += spec.recoveryHeelFold * w;
    sKnee += spec.stanceKneeFlex * w;
    trkW += spec.trackWidthOffset * w;
    aDorsi += spec.ankleDorsiAmp * w;
    aPlant += spec.anklePlantarAmp * w;
    sRate += spec.smoothRateBoost * w;
  }

  _blendedSkelOut.pelvisDrop = pDrop;
  _blendedSkelOut.fwdLean = fLean;
  _blendedSkelOut.pelvisPitch = pPitch;
  _blendedSkelOut.pelvisTwistAmp = pTwist;
  _blendedSkelOut.pelvisRollAmp = pRoll;
  _blendedSkelOut.thoracicTwistAmp = tTwist;
  _blendedSkelOut.armSwingAmp = aSwing;
  _blendedSkelOut.elbowBaseFlex = eFlex;
  _blendedSkelOut.armFlareOut = aFlare;
  _blendedSkelOut.frontKneeLift = fKnee;
  _blendedSkelOut.rearHipExt = rHip;
  _blendedSkelOut.recoveryHeelFold = hFold;
  _blendedSkelOut.stanceKneeFlex = sKnee;
  _blendedSkelOut.trackWidthOffset = trkW;
  _blendedSkelOut.ankleDorsiAmp = aDorsi;
  _blendedSkelOut.anklePlantarAmp = aPlant;
  _blendedSkelOut.smoothRateBoost = sRate;
  _blendedSkelOut.dominantSkeleton = domId;
  _blendedSkelOut.activeSkeletonCount = activeCount;
  return _blendedSkelOut;
}

export function computeRunningLegPoseInto(
  phase: number,
  moveFactor: number,
  sprint01: number,
  sideSign: number,
  out: BilateralLegJointPose,
  launch01 = 0,
  skel?: Readonly<BlendedSkeletonPostureOut>
): void {
  const s = Math.sin(phase);
  const c = Math.cos(phase);
  const frontDrive01 = Math.max(0, s);
  const rearPush01 = Math.max(0, -s);
  const effMove = Math.max(moveFactor, launch01 * 0.78);

  const trackW = skel ? skel.trackWidthOffset : 0.012 + 0.008 * (1 - effMove) - 0.008 * sprint01 * effMove + 0.034 * launch01;
  out.hipX = -sideSign * (trackW * (0.65 + 0.35 * rearPush01));
  out.hipY = sideSign * (frontDrive01 * (0.03 + sprint01 * 0.04 + launch01 * 0.05) - rearPush01 * launch01 * 0.04) * effMove;

  const frontHipMax = skel ? skel.frontKneeLift : 0.74 + sprint01 * 0.56 + launch01 * 0.34;
  const rearHipMax = skel ? skel.rearHipExt : 0.44 + sprint01 * 0.30 + launch01 * 0.26;
  const frontPow = 0.86 - launch01 * 0.12;
  const hipSkew =
    frontDrive01 > 0
      ? Math.pow(frontDrive01, frontPow) * frontHipMax
      : -Math.pow(rearPush01, 0.88) * rearHipMax;
  const hipLeadOffset = (0.06 + sprint01 * 0.13 + launch01 * 0.14) * effMove;
  out.hipZ = hipSkew * effMove + hipLeadOffset;

  const earlySwingFold = Math.max(0, Math.sin(phase + 0.62));
  const lateSwingExtend = Math.max(0, Math.sin(phase - 0.65));
  const baseFoldAmp = skel ? skel.recoveryHeelFold : 0.96 + sprint01 * 0.98 + launch01 * 0.36;
  const recoveryFold =
    Math.pow(earlySwingFold, 1.10) *
    baseFoldAmp *
    (1.0 - lateSwingExtend * (0.42 + sprint01 * 0.22 + launch01 * 0.12));
  const baseStanceFlex = skel ? skel.stanceKneeFlex : 0.18 + sprint01 * 0.10;
  const stanceAbsorb =
    rearPush01 *
    baseStanceFlex *
    (1.0 - Math.max(0, -c) * (0.55 + launch01 * 0.32)) *
    (1.0 - launch01 * 0.40 * rearPush01);
  const minSwingKnee = -(0.16 + sprint01 * 0.06) * effMove - (1 - effMove) * 0.03;
  out.kneeZ = Math.min(minSwingKnee, -(recoveryFold + stanceAbsorb) * effMove - (1 - effMove) * 0.03);

  out.ankleX = 0;
  out.ankleY = 0;
  const dorsiAmp = skel ? skel.ankleDorsiAmp : 0.24 + sprint01 * 0.22 + launch01 * 0.18;
  const plantarAmp = skel ? skel.anklePlantarAmp : 0.34 + sprint01 * 0.26 + launch01 * 0.28;
  const dorsiPaw = frontDrive01 * dorsiAmp;
  const plantarPush = rearPush01 * plantarAmp;
  out.ankleZ = (dorsiPaw - plantarPush + c * (0.12 + launch01 * 0.06)) * effMove;
  out.toeZ = Math.pow(rearPush01, 1.05) * (0.38 + sprint01 * 0.44 + launch01 * 0.30) * effMove;
}

export function stepUi10Phase1ADynamicsZeroGC(
  state: MatchEngineState,
  ui10Rt: Ui10VisualDynamicsRuntimeSoA,
  realRt: RealismRuntime,
  dt: number
): void {
  stepBilateralStrikeTriggersZeroGC(state, ui10Rt, realRt, dt);
  stepMicroSkillMoveTriggersZeroGC(state, ui10Rt, realRt, dt);
  stepDefensiveJockeyAndAerialStateZeroGC(state, ui10Rt, dt);
  stepGoalCelebrationAndReactionsZeroGC(state, ui10Rt, realRt, dt);
}

export type PlayerHairstyleCategory = 'short' | 'medium' | 'long' | 'crazy';

export interface PlayerHairstyleSpec {
  styleIndex: number;
  category: PlayerHairstyleCategory;
  name: string;
}

const PLAYER_HAIRSTYLE_CATALOG: readonly PlayerHairstyleSpec[] = [
  { styleIndex: 0, category: 'short', name: 'skin_fade_buzz' },
  { styleIndex: 1, category: 'short', name: 'textured_caesar_crop' },
  { styleIndex: 2, category: 'short', name: 'razor_side_part' },
  { styleIndex: 3, category: 'medium', name: 'modern_wavy_quiff' },
  { styleIndex: 4, category: 'medium', name: 'feathered_wings_flow' },
  { styleIndex: 5, category: 'medium', name: 'sculpted_curly_crown' },
  { styleIndex: 6, category: 'long', name: 'flowing_mane_headband' },
  { styleIndex: 7, category: 'long', name: 'samurai_topknot_ponytail' },
  { styleIndex: 8, category: 'long', name: 'braided_dreadlocks_beads' },
  { styleIndex: 9, category: 'crazy', name: 'punk_two_tone_mohawk' },
  { styleIndex: 10, category: 'crazy', name: 'giant_retro_afro_halo' },
  { styleIndex: 11, category: 'crazy', name: 'electric_starburst_spikes' },
];

export function getPlayerHairstyleSpec(
  player: Pick<PlayerState, 'index' | 'shirtNumber' | 'team'>
): PlayerHairstyleSpec {
  const teamOffset = player.team === TeamSide.HOME ? 0 : 5;
  const idx = (((teamOffset + Math.max(0, player.index)) % 12) + 12) % 12;
  return PLAYER_HAIRSTYLE_CATALOG[idx];
}

interface SharedPlayerGeos {
  pelvis: THREE.BufferGeometry;
  abdomen: THREE.BufferGeometry;
  trapSlope: THREE.SphereGeometry;
  collar: THREE.CylinderGeometry;
  neck: THREE.BufferGeometry;
  head: THREE.SphereGeometry;
  nose: THREE.ConeGeometry;
  noseTip: THREE.SphereGeometry;
  nostril: THREE.SphereGeometry;
  ear: THREE.SphereGeometry;
  eyeball: THREE.SphereGeometry;
  iris: THREE.SphereGeometry;
  pupil: THREE.SphereGeometry;
  catchlight: THREE.SphereGeometry;
  eyelid: THREE.TorusGeometry;
  eyebrow: THREE.CapsuleGeometry;
  upperLip: THREE.CapsuleGeometry;
  lowerLip: THREE.CapsuleGeometry;
  jawBeard: THREE.TorusGeometry;
  hairCap: THREE.SphereGeometry;
  quiff: THREE.SphereGeometry;
  bun: THREE.SphereGeometry;
  curlsCrown: THREE.SphereGeometry;
  hairLock: THREE.CapsuleGeometry;
  dreadLock: THREE.CapsuleGeometry;
  hairSpike: THREE.ConeGeometry;
  headband: THREE.TorusGeometry;
  hairBead: THREE.CylinderGeometry;
  scleraMat: THREE.MeshStandardMaterial;
  pupilMat: THREE.MeshStandardMaterial;
  catchlightMat: THREE.MeshBasicMaterial;
  irisMats: THREE.MeshStandardMaterial[];
  crazyTipMats: THREE.MeshStandardMaterial[];
  armband: THREE.CylinderGeometry;
  deltoidUnit: THREE.SphereGeometry;
  sleeveUnit: THREE.BufferGeometry;
  forearmUnit: THREE.BufferGeometry;
  heelCup: THREE.BufferGeometry;
  vamp: THREE.BufferGeometry;
  foreSole: THREE.CylinderGeometry;
  stud: THREE.ConeGeometry;
  arrowCone: THREE.ConeGeometry;
  arrowMat: THREE.MeshBasicMaterial;
  powerBg: THREE.PlaneGeometry;
  powerBgMat: THREE.MeshBasicMaterial;
  powerFill: THREE.PlaneGeometry;
  shortsLeg: THREE.BufferGeometry;
  thigh: THREE.BufferGeometry;
  shinSock: THREE.BufferGeometry;
}

let _sharedGeos: SharedPlayerGeos | null = null;
function getSharedPlayerGeos(): SharedPlayerGeos {
  if (_sharedGeos) return _sharedGeos;
  const stud = new THREE.ConeGeometry(0.0105, 0.018, 8);
  stud.rotateX(Math.PI);
  const powerFill = new THREE.PlaneGeometry(0.7, 0.068);
  powerFill.translate(0.35, 0, 0);
  const nose = new THREE.ConeGeometry(0.022, 0.052, 8);
  nose.rotateZ(-Math.PI * 0.5);

  // Sculpted athletic pelvis & gluteal hip contour
  const pelvis = createAnatomicalLimbGeometry(0.20, 18, 8, (v, theta, out) => {
    const gluteSwell = Math.exp(-Math.pow((v - 0.36) / 0.32, 2));
    const back = Math.max(0, -Math.cos(theta));
    const waistCinched = v > 0.7 ? (v - 0.7) / 0.3 : 0;
    out.rx = 0.162 - waistCinched * 0.012 + back * gluteSwell * 0.022;
    out.rz = 0.174 - waistCinched * 0.009 + gluteSwell * 0.006;
    out.cx = -gluteSwell * 0.009;
    out.cz = 0;
  });

  // Sculpted tapered athletic core & external obliques
  const abdomen = createAnatomicalLimbGeometry(0.21, 18, 8, (v, theta, out) => {
    const oblique = Math.sin(v * Math.PI);
    const ribExpand = v * v;
    const front = Math.max(0, Math.cos(theta));
    out.rx = 0.151 + ribExpand * 0.015 + front * oblique * 0.006;
    out.rz = 0.156 + ribExpand * 0.014 + Math.abs(Math.sin(theta)) * oblique * 0.008;
    out.cx = ribExpand * 0.004;
    out.cz = 0;
  });

  // Sculpted sternocleidomastoid & trapezius neck column
  const neck = createAnatomicalLimbGeometry(0.104, 16, 6, (v, theta, out) => {
    const trapFlare = Math.pow(1 - v, 1.5);
    out.rx = 0.064 + trapFlare * 0.014;
    out.rz = 0.066 + trapFlare * 0.018;
    out.cx = (v - 0.5) * 0.006 + Math.max(0, -Math.cos(theta)) * trapFlare * 0.004;
    out.cz = 0;
  });

  // Tailored athletic jersey sleeve with deltoid-to-bicep hem taper
  const sleeveUnit = createAnatomicalLimbGeometry(0.19, 16, 7, (v, _theta, out) => {
    const deltSwell = Math.pow(v, 1.25);
    const hemLip = v < 0.12 ? (0.12 - v) * 0.018 : 0;
    const r = 0.072 + deltSwell * 0.015 + hemLip;
    out.rx = r * 1.03;
    out.rz = r * 0.98;
    out.cx = (1 - v) * 0.003;
    out.cz = 0;
  });

  // Anatomical brachioradialis & flexor forearm tapering cleanly to oval wrist
  const forearmUnit = createAnatomicalLimbGeometry(0.272, 16, 9, (v, _theta, out) => {
    const brachioBelly = Math.exp(-Math.pow((v - 0.72) / 0.25, 2));
    const baseR = 0.039 + Math.pow(v, 0.85) * 0.018 + brachioBelly * 0.008;
    out.rx = baseR * (0.94 + v * 0.08);
    out.rz = baseR * (1.08 - v * 0.06);
    out.cx = brachioBelly * 0.004;
    out.cz = 0;
  });

  // Tailored match shorts leg with natural thigh drape & stitched bottom hem flare
  const shortsLeg = createAnatomicalLimbGeometry(0.222, 18, 8, (v, theta, out) => {
    const hemFlare = Math.pow(1 - v, 2.2) * 0.007;
    const gluteCurve = Math.max(0, -Math.cos(theta)) * v * 0.010;
    out.rx = 0.109 + v * 0.011 + hemFlare + gluteCurve;
    out.rz = 0.107 + v * 0.012 + hemFlare;
    out.cx = (1 - v) * 0.004 - v * 0.003;
    out.cz = 0;
  });

  // Sculpted pro footballer thigh: vastus medialis/lateralis teardrop + rectus femoris sweep + hamstring belly
  const thigh = createAnatomicalLimbGeometry(0.322, 18, 11, (v, theta, out) => {
    const ct = Math.cos(theta);
    const quadSweep = Math.exp(-Math.pow((v - 0.56) / 0.34, 2));
    const vmoTeardrop = Math.exp(-Math.pow((v - 0.24) / 0.16, 2));
    const hamstring = Math.exp(-Math.pow((v - 0.62) / 0.32, 2));
    const baseTaper = 0.073 + Math.pow(v, 0.82) * 0.030;
    const frontQuad = Math.max(0, ct) * (quadSweep * 0.010 + vmoTeardrop * 0.007);
    const backHam = Math.max(0, -ct) * hamstring * 0.009;
    out.rx = baseTaper + frontQuad + backHam;
    out.rz = baseTaper * 0.97 + quadSweep * 0.006 + vmoTeardrop * 0.004;
    out.cx = quadSweep * 0.005 - (1 - v) * 0.002;
    out.cz = 0;
  });

  // Sculpted gastrocnemius calf muscle belly, molded shin-guard front relief & slender Achilles ankle collar ending cleanly above cleat upper
  const shinSock = createAnatomicalLimbGeometry(0.396, 18, 14, (v, theta, out) => {
    const ct = Math.cos(theta);
    const calfBelly = Math.exp(-Math.pow((v - 0.67) / 0.21, 2));
    const shinGuard = Math.exp(-Math.pow((v - 0.52) / 0.26, 2));
    const ankleCollar = Math.exp(-Math.pow((v - 0.06) / 0.08, 2));
    const baseR = 0.045 + Math.pow(v, 0.74) * 0.031;
    const backCalf = Math.max(0, -ct) * calfBelly * 0.018;
    const frontGuard = Math.max(0, ct) * shinGuard * 0.006;
    out.rx = baseR + backCalf + frontGuard + ankleCollar * 0.004;
    out.rz = baseR * 0.95 + calfBelly * 0.010 + ankleCollar * 0.004;
    out.cx = -calfBelly * 0.007 + shinGuard * 0.003;
    out.cz = 0;
  });

  // Sculpted external TPU heel counter & knitted ankle collar
  const heelCup = createAnatomicalLimbGeometry(0.086, 16, 7, (v, theta, out) => {
    const ct = Math.cos(theta);
    const heelPocket = Math.sin(v * Math.PI) * Math.max(0, -ct) * 0.007;
    const collarTaper = v > 0.65 ? (v - 0.65) * 0.026 : 0;
    out.rx = 0.060 - collarTaper + heelPocket;
    out.rz = 0.056 - collarTaper * 0.8;
    out.cx = (1 - v) * 0.004 - heelPocket * 0.4;
    out.cz = 0;
  });

  // Sleek contoured football cleat vamp & low-profile aerodynamic toe-box (oriented along local Y before +90° Z-tilt)
  const vamp = createAnatomicalLimbGeometry(0.126, 16, 9, (v, theta, out) => {
    // After vamp.rotation.z = +PI/2: local +Y points to heel (-X), local -Y points to toe tip (+X), local +X points UP (+Y)
    const toeProgress = 1 - v; // 0 at midfoot throat -> 1 at front toe tip
    const toeRound = toeProgress > 0.72 ? Math.pow((toeProgress - 0.72) / 0.28, 1.7) : 0;
    const instepArch = Math.sin(Math.min(1, v * 1.15) * Math.PI * 0.5);
    const upperCrown = Math.max(0, Math.cos(theta));
    const flatSole = Math.max(0, -Math.cos(theta));
    out.rx = (0.042 + instepArch * 0.016 - flatSole * 0.008) * (1 - toeRound * 0.46);
    out.rz = (0.055 - toeProgress * 0.008) * (1 - toeRound * 0.42);
    out.cx = upperCrown * instepArch * 0.004 - toeProgress * 0.006;
    out.cz = 0;
  });

  const head = new THREE.SphereGeometry(0.164, 28, 22);
  // High-hairline cranial cap (79° polar arc) fitted snugly to skull so tilted backward it leaves forehead, brows & eyes 100% uncovered!
  const hairCap = new THREE.SphereGeometry(0.1665, 22, 14, 0, Math.PI * 2, 0, Math.PI * 0.44);

  _sharedGeos = {
    pelvis,
    abdomen,
    trapSlope: new THREE.SphereGeometry(0.184, 16, 12),
    collar: new THREE.CylinderGeometry(0.116, 0.158, 0.058, 16),
    neck,
    head,
    nose,
    noseTip: new THREE.SphereGeometry(0.0155, 10, 8),
    nostril: new THREE.SphereGeometry(0.0092, 8, 6),
    ear: new THREE.SphereGeometry(0.028, 10, 8),
    eyeball: new THREE.SphereGeometry(0.022, 14, 12),
    iris: new THREE.SphereGeometry(0.0118, 12, 10),
    pupil: new THREE.SphereGeometry(0.0064, 10, 8),
    catchlight: new THREE.SphereGeometry(0.0030, 8, 6),
    eyelid: new THREE.TorusGeometry(0.0175, 0.0034, 6, 12, Math.PI),
    eyebrow: new THREE.CapsuleGeometry(0.0066, 0.028, 4, 8),
    upperLip: new THREE.CapsuleGeometry(0.0058, 0.024, 4, 8),
    lowerLip: new THREE.CapsuleGeometry(0.0066, 0.022, 4, 8),
    jawBeard: new THREE.TorusGeometry(0.098, 0.022, 8, 16, Math.PI),
    hairCap,
    quiff: new THREE.SphereGeometry(0.085, 12, 10),
    bun: new THREE.SphereGeometry(0.058, 12, 10),
    curlsCrown: new THREE.SphereGeometry(0.142, 14, 10),
    hairLock: new THREE.CapsuleGeometry(0.024, 0.145, 5, 10),
    dreadLock: new THREE.CapsuleGeometry(0.015, 0.165, 5, 8),
    hairSpike: new THREE.ConeGeometry(0.026, 0.112, 8),
    headband: new THREE.TorusGeometry(0.158, 0.0125, 8, 24),
    hairBead: new THREE.CylinderGeometry(0.018, 0.018, 0.015, 8),
    scleraMat: new THREE.MeshStandardMaterial({ color: 0xf6f8fc, roughness: 0.18, metalness: 0.02 }),
    pupilMat: new THREE.MeshStandardMaterial({ color: 0x07090d, roughness: 0.08, metalness: 0.04 }),
    catchlightMat: new THREE.MeshBasicMaterial({ color: 0xffffff }),
    irisMats: [0x2b1b12, 0x5c3d1e, 0x24543c, 0x234c78, 0x435768].map(
      (hex) => new THREE.MeshStandardMaterial({ color: hex, roughness: 0.16, metalness: 0.05 })
    ),
    crazyTipMats: [0xfacc15, 0x38bdf8, 0xf43f5e, 0xf8fafc].map(
      (hex) => new THREE.MeshStandardMaterial({ color: hex, roughness: 0.50, metalness: 0.08 })
    ),
    armband: new THREE.CylinderGeometry(0.078, 0.076, 0.048, 14),
    deltoidUnit: new THREE.SphereGeometry(0.095, 14, 10),
    sleeveUnit,
    forearmUnit,
    heelCup,
    vamp,
    foreSole: new THREE.CylinderGeometry(0.054, 0.055, 0.02, 14),
    stud,
    arrowCone: new THREE.ConeGeometry(0.2, 0.35, 4),
    arrowMat: new THREE.MeshBasicMaterial({ color: 0x22f5b8 }),
    powerBg: new THREE.PlaneGeometry(0.76, 0.11),
    powerBgMat: new THREE.MeshBasicMaterial({
      color: 0x050e0c,
      transparent: true,
      opacity: 0.88,
      depthTest: false,
      side: THREE.DoubleSide,
    }),
    powerFill,
    shortsLeg,
    thigh,
    shinSock,
  };
  return _sharedGeos;
}

export function createPlayerRig(
  player: PlayerState,
  castShadows: boolean,
  maxAniso = 8
): PlayerRig {
  const sg = getSharedPlayerGeos();
  const root = new THREE.Group();
  const heightScale = clampUi10((player.heightM || 1.82) / 1.82, 0.93, 1.07);
  root.scale.set(heightScale * PLAYER_WIDTH_SCALE, heightScale * PLAYER_HEIGHT_SCALE, heightScale * PLAYER_WIDTH_SCALE);
  root.userData.cachedHeightScale = heightScale;
  root.userData.hasGpuShadow = castShadows;

  const pelvisGroup = new THREE.Group();
  pelvisGroup.position.set(0, 1.074, 0);
  root.add(pelvisGroup);

  const isHome = player.team === TeamSide.HOME;
  const isGK = player.role === PlayerRole.GK;
  const pattern = KitPatternArchetype.JACQUARD_CHEVRON_WEAVE;
  const bootPreset = ((player.shirtNumber + (isHome ? 0 : 2)) % 5) as BootColorwayPreset;

  const wearUniforms: ExtendedAthleteWearUniforms = {
    uTime: { value: 0 },
    uSpeed: { value: 0 },
    uSweat: { value: 0 },
    uMud: { value: 0 },
    uMudSplashSeed: { value: (player.index * 0.17 + player.shirtNumber * 0.07) % 1.0 },
    uMuscleTension: { value: 0 },
    uRainWetness: { value: 0 },
  };

  const kitPbr = getProKitTexturesPBR(player, pattern, maxAniso);
  const cleatPbr = getProCleatTexturesPBR(bootPreset, maxAniso);
  const glovePbr = getProGloveTexturesPBR(player.team, maxAniso);
  const faceHairPbr = getUpgradedFaceAndHairTexturesPBR(player, maxAniso);

  const jerseyFrontMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: kitPbr.frontAlbedo, normalMap: kitPbr.frontNormal,
    normalScale: new THREE.Vector2(0.52, 0.52), roughnessMap: kitPbr.roughnessMap, roughness: 0.64, metalness: 0.05,
  });
  const jerseyBackMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: kitPbr.backAlbedo, normalMap: kitPbr.backNormal,
    normalScale: new THREE.Vector2(0.52, 0.52), roughnessMap: kitPbr.roughnessMap, roughness: 0.64, metalness: 0.05,
  });
  const jerseySideMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: kitPbr.sideAlbedo, normalMap: kitPbr.fabricNormal,
    normalScale: new THREE.Vector2(0.44, 0.44), roughnessMap: kitPbr.roughnessMap, roughness: 0.66, metalness: 0.04,
  });
  const shortsMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: kitPbr.shortsAlbedo, normalMap: kitPbr.shortsNormal,
    normalScale: new THREE.Vector2(0.46, 0.46), roughnessMap: kitPbr.roughnessMap, roughness: 0.58, metalness: 0.05,
  });
  const sockMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: kitPbr.sockAlbedo, normalMap: kitPbr.sockNormal,
    normalScale: new THREE.Vector2(0.48, 0.48), roughness: 0.64, metalness: 0.04,
  });

  applyUpgradedAthleteWearShader(jerseyFrontMat, wearUniforms, 'kit');
  applyUpgradedAthleteWearShader(jerseyBackMat, wearUniforms, 'kit');
  applyUpgradedAthleteWearShader(jerseySideMat, wearUniforms, 'kit');
  applyUpgradedAthleteWearShader(shortsMat, wearUniforms, 'shorts');
  applyUpgradedAthleteWearShader(sockMat, wearUniforms, 'shorts');

  const skinMat = new THREE.MeshStandardMaterial({
    color: faceHairPbr.skinHex, normalMap: faceHairPbr.skinMicroNormal,
    normalScale: new THREE.Vector2(0.22, 0.22), roughness: 0.43, metalness: 0.03,
  });
  const headFaceMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: faceHairPbr.faceAlbedo, normalMap: faceHairPbr.skinMicroNormal,
    normalScale: new THREE.Vector2(0.16, 0.16), roughness: 0.42, metalness: 0.03,
  });
  applyUpgradedAthleteWearShader(skinMat, wearUniforms, 'skin');
  // Keep headFaceMat free of limb muscle-striation displacement so 3D eyes, brows, nose & lips render razor-sharp

  const lipColor = new THREE.Color(faceHairPbr.skinHex).lerp(new THREE.Color(0x9a3f38), 0.40);
  const lipMat = new THREE.MeshStandardMaterial({
    color: lipColor, roughness: 0.36, metalness: 0.03,
  });

  const hairMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: faceHairPbr.hairAlbedo, normalMap: faceHairPbr.hairStrandNormal,
    normalScale: new THREE.Vector2(0.62, 0.62), roughness: 0.80, metalness: 0.02,
  });
  const trimMat = new THREE.MeshStandardMaterial({ color: kitPbr.trimColor, roughness: 0.34, metalness: 0.18 });
  const glovePalmMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: glovePbr.palmAlbedo, normalMap: glovePbr.gloveNormal,
    normalScale: new THREE.Vector2(0.45, 0.45), roughness: 0.48, metalness: 0.04,
  });
  const gloveBackMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: glovePbr.backAlbedo, normalMap: glovePbr.gloveNormal,
    normalScale: new THREE.Vector2(0.54, 0.54), roughness: 0.34, metalness: 0.16,
  });
  const cleatUpperMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: cleatPbr.upperAlbedo, normalMap: cleatPbr.upperNormal,
    normalScale: new THREE.Vector2(0.54, 0.54), roughness: 0.26, metalness: 0.16,
  });
  const cleatSoleMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: cleatPbr.soleAlbedo, roughness: 0.28, metalness: 0.22,
  });

  const strNorm = clampUi10(((player.strength || 0.75) - 0.55) / 0.44, 0, 1);
  const buildWidthScale = clampUi10(0.93 + (player.massKg - 75) * 0.006 + (strNorm - 0.5) * 0.06, 0.90, 1.11);
  root.userData.buildWidthScale = buildWidthScale;
  const limbMuscleScale = clampUi10(0.94 + (player.massKg - 75) * 0.005 + (strNorm - 0.5) * 0.14, 0.90, 1.14);

  const pelvisVisualPivot = new THREE.Group();
  pelvisGroup.add(pelvisVisualPivot);

  const pelvisMesh = new THREE.Mesh(sg.pelvis, shortsMat);
  pelvisMesh.scale.set(0.84, 1.0, 1.22 * buildWidthScale);
  pelvisMesh.position.set(-0.006, -0.04, 0);
  pelvisMesh.castShadow = castShadows;
  pelvisVisualPivot.add(pelvisMesh);

  // Multi-segment anatomical spine chain (cumulative Y heights preserved exactly for zero proportion drift):
  // pelvisGroup -> lowerSpinePivot (L4-L5, +0.02) -> waistPivot (L1-L3, +0.02) -> midSpinePivot (T8-T12, +0.085)
  // -> chestPivot (T1-T7 ribcage, +0.085) -> upperTorsoPivot (trapezius/collar yoke) + neckPivot (C4-C7) -> upperNeckPivot (C1-C3) -> headPivot
  const lowerSpinePivot = new THREE.Group();
  lowerSpinePivot.position.set(0, 0.02, 0);
  pelvisGroup.add(lowerSpinePivot);

  const waistPivot = new THREE.Group();
  waistPivot.position.set(0, 0.02, 0);
  lowerSpinePivot.add(waistPivot);

  const abdomenMesh = new THREE.Mesh(sg.abdomen, jerseySideMat);
  abdomenMesh.scale.set(0.84, 1.0, 1.2 * buildWidthScale);
  abdomenMesh.position.set(0, 0.095, 0);
  waistPivot.add(abdomenMesh);

  const midSpinePivot = new THREE.Group();
  midSpinePivot.position.set(0, 0.085, 0);
  waistPivot.add(midSpinePivot);

  const chestPivot = new THREE.Group();
  chestPivot.position.set(0, 0.085, 0);
  midSpinePivot.add(chestPivot);

  const sculptedTorso = new THREE.Mesh(createSculptedTorsoGeometry(buildWidthScale), [jerseyFrontMat, jerseyBackMat]);
  sculptedTorso.position.set(0, 0.005, 0);
  chestPivot.add(sculptedTorso);

  const upperTorsoPivot = new THREE.Group();
  upperTorsoPivot.position.set(0, 0.346, 0);
  chestPivot.add(upperTorsoPivot);

  const trapSlope = new THREE.Mesh(sg.trapSlope, jerseySideMat);
  trapSlope.scale.set(0.72, 0.42, 1.24 * buildWidthScale);
  trapSlope.position.set(-0.004, 0, 0);
  upperTorsoPivot.add(trapSlope);

  const collar = new THREE.Mesh(sg.collar, trimMat);
  collar.scale.set(0.92, 1.0, 1.08);
  collar.position.set(0.005, 0.026, 0);
  upperTorsoPivot.add(collar);

  const neckPivot = new THREE.Group();
  neckPivot.position.set(0, 0.39, 0);
  chestPivot.add(neckPivot);
  const neckMesh = new THREE.Mesh(sg.neck, skinMat);
  neckMesh.position.set(0, 0.042, 0);
  neckPivot.add(neckMesh);

  const upperNeckPivot = new THREE.Group();
  upperNeckPivot.position.set(0, 0.042, 0);
  neckPivot.add(upperNeckPivot);

  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.040, 0);
  upperNeckPivot.add(headPivot);

  const headMesh = new THREE.Mesh(sg.head, headFaceMat);
  headMesh.scale.set(0.96, 1.04, 0.88);
  headMesh.position.set(0.01, 0.114, 0);
  headPivot.add(headMesh);

  // Composite 3D Facial Anatomy Group (3D eyeballs, irises, pupils, catchlights, eyelids, brows, sculpted nose, lips, ears & facial hair)
  const faceGroup = new THREE.Group();
  faceGroup.name = 'face3D';
  headPivot.add(faceGroup);

  const irisMat = sg.irisMats[(player.shirtNumber + player.index * 2 + (isHome ? 0 : 1)) % sg.irisMats.length];
  const browTilt = ((player.shirtNumber % 3) - 1) * 0.05;
  let eyeMeshCount = 0;

  for (const side of [-1, 1] as const) {
    const sideTag = side < 0 ? 'L' : 'R';
    const eyeZ = side * 0.048;

    const scleraMesh = new THREE.Mesh(sg.eyeball, sg.scleraMat);
    scleraMesh.name = `eyeSclera${sideTag}`;
    scleraMesh.scale.set(0.72, 0.86, 1.04);
    scleraMesh.position.set(0.151, 0.128, eyeZ);
    faceGroup.add(scleraMesh);
    eyeMeshCount++;

    const irisMesh = new THREE.Mesh(sg.iris, irisMat);
    irisMesh.name = `eyeIris${sideTag}`;
    irisMesh.scale.set(0.38, 0.96, 0.96);
    irisMesh.position.set(0.1645, 0.128, eyeZ * 1.01);
    faceGroup.add(irisMesh);
    eyeMeshCount++;

    const pupilMesh = new THREE.Mesh(sg.pupil, sg.pupilMat);
    pupilMesh.name = `eyePupil${sideTag}`;
    pupilMesh.scale.set(0.36, 0.96, 0.96);
    pupilMesh.position.set(0.1678, 0.128, eyeZ * 1.015);
    faceGroup.add(pupilMesh);
    eyeMeshCount++;

    const catchlightMesh = new THREE.Mesh(sg.catchlight, sg.catchlightMat);
    catchlightMesh.name = `eyeCatchlight${sideTag}`;
    catchlightMesh.position.set(0.1704, 0.1316, eyeZ * 1.01 - 0.0032);
    faceGroup.add(catchlightMesh);
    eyeMeshCount++;

    const eyelidMesh = new THREE.Mesh(sg.eyelid, skinMat);
    eyelidMesh.rotation.y = Math.PI * 0.5;
    eyelidMesh.scale.set(1.06, 0.88, 0.82);
    eyelidMesh.position.set(0.156, 0.129, eyeZ);
    faceGroup.add(eyelidMesh);

    const browMesh = new THREE.Mesh(sg.eyebrow, hairMat);
    browMesh.name = `eyebrow${sideTag}`;
    browMesh.rotation.set(Math.PI * 0.5 + side * (0.08 + browTilt), -side * 0.24, 0);
    browMesh.position.set(0.156, 0.154, eyeZ);
    faceGroup.add(browMesh);
  }

  // Multi-part sculpted 3D nose (dorsal bridge + rounded tip + bilateral nostril wings)
  const noseMesh = new THREE.Mesh(sg.nose, skinMat);
  noseMesh.name = 'noseBridge';
  noseMesh.position.set(0.163, 0.114, 0);
  noseMesh.scale.set(0.84, 1.04, 0.72);
  faceGroup.add(noseMesh);

  const noseTipMesh = new THREE.Mesh(sg.noseTip, skinMat);
  noseTipMesh.name = 'noseTip';
  noseTipMesh.scale.set(0.95, 0.82, 0.88);
  noseTipMesh.position.set(0.181, 0.101, 0);
  faceGroup.add(noseTipMesh);

  for (const side of [-1, 1] as const) {
    const nostrilMesh = new THREE.Mesh(sg.nostril, skinMat);
    nostrilMesh.scale.set(0.85, 0.72, 0.95);
    nostrilMesh.position.set(0.171, 0.097, side * 0.013);
    faceGroup.add(nostrilMesh);
  }

  // Sculpted 3D upper & lower lips
  const upperLipMesh = new THREE.Mesh(sg.upperLip, lipMat);
  upperLipMesh.name = 'upperLip';
  upperLipMesh.rotation.x = Math.PI * 0.5;
  upperLipMesh.scale.set(0.84, 1.0, 0.86);
  upperLipMesh.position.set(0.163, 0.073, 0);
  faceGroup.add(upperLipMesh);

  const lowerLipMesh = new THREE.Mesh(sg.lowerLip, lipMat);
  lowerLipMesh.name = 'lowerLip';
  lowerLipMesh.rotation.x = Math.PI * 0.5;
  lowerLipMesh.scale.set(0.88, 1.0, 0.90);
  lowerLipMesh.position.set(0.161, 0.063, 0);
  faceGroup.add(lowerLipMesh);

  // Bilateral sculpted 3D outer helix + inner tragus ears
  for (const ez of [-0.141, 0.141]) {
    const earMesh = new THREE.Mesh(sg.ear, skinMat);
    earMesh.scale.set(0.54, 1.20, 0.46);
    earMesh.position.set(0.004, 0.114, ez);
    faceGroup.add(earMesh);
  }

  // Variety 3D Facial Hair (0: clean-shaven, 1: athletic mustache + goatee, 2: boxed jawline beard, 3: full beard + mustache)
  const beardVariant = (player.shirtNumber + player.index) % 4;
  if (beardVariant === 1 || beardVariant === 3) {
    const stache = new THREE.Mesh(sg.eyebrow, hairMat);
    stache.rotation.x = Math.PI * 0.5;
    stache.scale.set(0.92, 1.12, 0.92);
    stache.position.set(0.165, 0.083, 0);
    faceGroup.add(stache);

    const soulPatch = new THREE.Mesh(sg.nostril, hairMat);
    soulPatch.scale.set(0.75, 1.45, 1.35);
    soulPatch.position.set(0.156, 0.044, 0);
    faceGroup.add(soulPatch);
  }
  if (beardVariant === 2 || beardVariant === 3) {
    const jawBeardMesh = new THREE.Mesh(sg.jawBeard, hairMat);
    jawBeardMesh.rotation.set(Math.PI * 0.5, 0, -Math.PI * 0.5);
    jawBeardMesh.scale.set(1.06, 1.14, beardVariant === 3 ? 1.18 : 0.88);
    jawBeardMesh.position.set(0.048, 0.042, 0);
    faceGroup.add(jawBeardMesh);
  }

  // 12 Multi-Part 3D Hairstyles across 'short' (3), 'medium' (3), 'long' (3), and 'crazy' (3)
  // Carefully positioned & tilted backward so the forehead, eyebrows, 3D eyes, nose & mouth are 100% clear!
  const hairSpec = getPlayerHairstyleSpec(player);
  const hairGroup = new THREE.Group();
  hairGroup.name = `hair3D_${hairSpec.category}_${hairSpec.name}`;
  headPivot.add(hairGroup);

  const crazyTipMat = sg.crazyTipMats[(player.shirtNumber + player.index) % sg.crazyTipMats.length];

  // Shared high-hairline cranial base cap (tilted +0.36 rad back so front hairline sits at y ~ 0.216 above brows at y = 0.154)
  const baseHairCap = new THREE.Mesh(sg.hairCap, hairMat);
  if (hairSpec.styleIndex === 0) {
    // 0 [short]: skin_fade_buzz — ultra-clean tight cropped buzz cap + razor widow's peak
    baseHairCap.scale.set(0.955, 1.015, 0.875);
    baseHairCap.position.set(-0.004, 0.118, 0);
    baseHairCap.rotation.z = 0.34;
    hairGroup.add(baseHairCap);

    const fadeRidge = new THREE.Mesh(sg.quiff, hairMat);
    fadeRidge.scale.set(0.76, 0.26, 0.90);
    fadeRidge.position.set(0.072, 0.232, 0);
    fadeRidge.rotation.z = -0.18;
    hairGroup.add(fadeRidge);
  } else if (hairSpec.styleIndex === 1) {
    // 1 [short]: textured_caesar_crop — cropped crown + 4 sculpted forward French-crop micro-ridges
    baseHairCap.scale.set(0.965, 1.025, 0.885);
    baseHairCap.position.set(-0.006, 0.119, 0);
    baseHairCap.rotation.z = 0.35;
    hairGroup.add(baseHairCap);

    for (let k = -1.5; k <= 1.5; k += 1.0) {
      const cropRidge = new THREE.Mesh(sg.eyebrow, hairMat);
      cropRidge.scale.set(1.85, 1.15, 1.65);
      cropRidge.position.set(0.088 - Math.abs(k) * 0.010, 0.234, k * 0.028);
      cropRidge.rotation.set(0, k * 0.14, Math.PI * 0.42);
      hairGroup.add(cropRidge);
    }
  } else if (hairSpec.styleIndex === 2) {
    // 2 [short]: razor_side_part — neat tapered crown + asymmetric swept side-part comb-over crest
    baseHairCap.scale.set(0.965, 1.025, 0.885);
    baseHairCap.position.set(-0.006, 0.119, 0);
    baseHairCap.rotation.z = 0.36;
    hairGroup.add(baseHairCap);

    const combCrest = new THREE.Mesh(sg.quiff, hairMat);
    combCrest.scale.set(1.16, 0.40, 0.94);
    combCrest.position.set(0.048, 0.246, 0.028);
    combCrest.rotation.set(0.24, 0.18, -0.14);
    hairGroup.add(combCrest);

    const sideTaper = new THREE.Mesh(sg.quiff, hairMat);
    sideTaper.scale.set(0.94, 0.30, 0.64);
    sideTaper.position.set(0.010, 0.238, -0.044);
    sideTaper.rotation.set(-0.20, -0.10, 0.08);
    hairGroup.add(sideTaper);
  } else if (hairSpec.styleIndex === 3) {
    // 3 [medium]: modern_wavy_quiff — sculpted 3-wave pompadour/quiff sweeping dynamically upward & back
    baseHairCap.scale.set(0.97, 1.03, 0.895);
    baseHairCap.position.set(-0.008, 0.120, 0);
    baseHairCap.rotation.z = 0.36;
    hairGroup.add(baseHairCap);

    for (let wIdx = 0; wIdx < 3; wIdx++) {
      const wave = new THREE.Mesh(sg.quiff, hairMat);
      wave.scale.set(1.26 - wIdx * 0.14, 0.64 - wIdx * 0.06, 0.92 - wIdx * 0.08);
      wave.position.set(0.082 - wIdx * 0.056, 0.258 + (wIdx === 0 ? 0.010 : -wIdx * 0.008), (wIdx - 1) * 0.012);
      wave.rotation.set(0.08 * (wIdx - 1), 0, -0.26 + wIdx * 0.14);
      hairGroup.add(wave);
    }
  } else if (hairSpec.styleIndex === 4) {
    // 4 [medium]: feathered_wings_flow — parted surfer waves + swept feathered ear-back wings + mid-nape tail
    baseHairCap.scale.set(0.99, 1.03, 0.93);
    baseHairCap.position.set(-0.020, 0.128, 0);
    baseHairCap.rotation.z = 0.36;
    hairGroup.add(baseHairCap);

    for (const side of [-1, 1] as const) {
      const curtain = new THREE.Mesh(sg.quiff, hairMat);
      curtain.scale.set(1.16, 0.48, 0.72);
      curtain.position.set(0.058, 0.244, side * 0.056);
      curtain.rotation.set(side * 0.36, -side * 0.28, -0.18);
      hairGroup.add(curtain);

      const wing = new THREE.Mesh(sg.quiff, hairMat);
      wing.scale.set(1.08, 0.46, 0.48);
      wing.position.set(-0.058, 0.138, side * 0.136);
      wing.rotation.set(side * 0.22, -side * 0.34, 0.28);
      hairGroup.add(wing);
    }
    const napeFlow = new THREE.Mesh(sg.quiff, hairMat);
    napeFlow.scale.set(0.82, 0.68, 1.18);
    napeFlow.position.set(-0.142, 0.078, 0);
    napeFlow.rotation.z = 0.48;
    hairGroup.add(napeFlow);
  } else if (hairSpec.styleIndex === 5) {
    // 5 [medium]: sculpted_curly_crown — multi-puff 3D textured curls framing high crown & temples
    baseHairCap.scale.set(0.98, 1.02, 0.92);
    baseHairCap.position.set(-0.018, 0.128, 0);
    baseHairCap.rotation.z = 0.36;
    hairGroup.add(baseHairCap);

    const curlOffsets: readonly [number, number, number, number][] = [
      [0.068, 0.256, 0.0, 0.78],
      [0.048, 0.248, -0.058, 0.70],
      [0.048, 0.248, 0.058, 0.70],
      [-0.015, 0.272, 0.0, 0.86],
      [-0.032, 0.248, -0.078, 0.72],
      [-0.032, 0.248, 0.078, 0.72],
      [-0.095, 0.236, 0.0, 0.80],
    ];
    for (let cIdx = 0; cIdx < curlOffsets.length; cIdx++) {
      const [cx, cy, cz, cs] = curlOffsets[cIdx];
      const puff = new THREE.Mesh(sg.bun, hairMat);
      puff.scale.setScalar(cs * 1.12);
      puff.position.set(cx, cy, cz);
      hairGroup.add(puff);
    }
  } else if (hairSpec.styleIndex === 6) {
    // 6 [long]: flowing_mane_headband — sports headband + 5 shoulder-length flowing mane locks behind ears & neck
    baseHairCap.scale.set(1.00, 1.04, 0.94);
    baseHairCap.position.set(-0.020, 0.130, 0);
    baseHairCap.rotation.z = 0.38;
    hairGroup.add(baseHairCap);

    const band = new THREE.Mesh(sg.headband, trimMat);
    band.rotation.set(Math.PI * 0.5, 0.34, 0);
    band.scale.set(0.99, 0.90, 1.0);
    band.position.set(-0.002, 0.176, 0);
    hairGroup.add(band);

    for (let mIdx = -2; mIdx <= 2; mIdx++) {
      const lock = new THREE.Mesh(sg.hairLock, hairMat);
      const ang = mIdx * 0.34;
      lock.position.set(-0.142 + Math.abs(mIdx) * 0.022, 0.044 + Math.abs(mIdx) * 0.008, Math.sin(ang) * 0.128);
      lock.rotation.set(mIdx * 0.14, 0, -0.26);
      lock.scale.set(1.05, 1.12, 1.15);
      hairGroup.add(lock);
    }
  } else if (hairSpec.styleIndex === 7) {
    // 7 [long]: samurai_topknot_ponytail — sleek swept crown + trim hair tie + warrior topknot + cascading ponytail
    baseHairCap.scale.set(0.97, 1.02, 0.90);
    baseHairCap.position.set(-0.018, 0.128, 0);
    baseHairCap.rotation.z = 0.36;
    hairGroup.add(baseHairCap);

    const tieRing = new THREE.Mesh(sg.hairBead, trimMat);
    tieRing.position.set(-0.118, 0.228, 0);
    tieRing.rotation.z = -0.62;
    hairGroup.add(tieRing);

    const topKnot = new THREE.Mesh(sg.bun, hairMat);
    topKnot.scale.set(1.08, 1.08, 1.02);
    topKnot.position.set(-0.146, 0.252, 0);
    hairGroup.add(topKnot);

    const ponyTail = new THREE.Mesh(sg.hairLock, hairMat);
    ponyTail.scale.set(0.92, 1.18, 0.96);
    ponyTail.position.set(-0.188, 0.134, 0);
    ponyTail.rotation.z = -0.34;
    hairGroup.add(ponyTail);
  } else if (hairSpec.styleIndex === 8) {
    // 8 [long]: braided_dreadlocks_beads — sculpted cornrow crown + 7 hanging 3D dreadlock braids with metallic/trim beads
    baseHairCap.scale.set(0.98, 1.03, 0.92);
    baseHairCap.position.set(-0.018, 0.128, 0);
    baseHairCap.rotation.z = 0.36;
    hairGroup.add(baseHairCap);

    for (let rIdx = -1; rIdx <= 1; rIdx++) {
      const row = new THREE.Mesh(sg.eyebrow, hairMat);
      row.scale.set(1.5, 3.2, 1.5);
      row.position.set(0.010, 0.264 - Math.abs(rIdx) * 0.012, rIdx * 0.046);
      row.rotation.z = Math.PI * 0.48;
      hairGroup.add(row);
    }

    for (let dIdx = -3; dIdx <= 3; dIdx++) {
      const a = dIdx * 0.28;
      const dread = new THREE.Mesh(sg.dreadLock, hairMat);
      const dx = -0.148 + Math.abs(dIdx) * 0.020;
      const dz = Math.sin(a) * 0.138;
      dread.position.set(dx, 0.042 + (Math.abs(dIdx) % 2) * 0.012, dz);
      dread.rotation.set(dIdx * 0.10, 0, -0.22);
      hairGroup.add(dread);

      if (Math.abs(dIdx) % 2 === 1) {
        const bead = new THREE.Mesh(sg.hairBead, crazyTipMat);
        bead.position.set(dx - 0.012, 0.008, dz * 1.05);
        bead.rotation.z = -0.22;
        hairGroup.add(bead);
      }
    }
  } else if (hairSpec.styleIndex === 9) {
    // 9 [crazy]: punk_two_tone_mohawk — shaved fade + 6 tall dorsal punk mohawk spikes with vivid frosted tips!
    baseHairCap.scale.set(0.95, 1.00, 0.87);
    baseHairCap.position.set(-0.016, 0.126, 0);
    baseHairCap.rotation.z = 0.36;
    hairGroup.add(baseHairCap);

    for (let sIdx = 0; sIdx < 6; sIdx++) {
      const t = sIdx / 5;
      const ang = 0.42 - t * 1.38; // sweeps from upper crown (+0.42 rad) down back of skull (-0.96 rad)
      const rBase = 0.168;
      const sx = 0.002 + Math.sin(ang) * rBase;
      const sy = 0.128 + Math.cos(ang) * rBase;

      const spikeBase = new THREE.Mesh(sg.hairSpike, hairMat);
      spikeBase.scale.set(0.76, 0.92, 1.25);
      spikeBase.position.set(sx + Math.sin(ang) * 0.036, sy + Math.cos(ang) * 0.036, 0);
      spikeBase.rotation.z = -ang;
      hairGroup.add(spikeBase);

      const spikeTip = new THREE.Mesh(sg.hairSpike, crazyTipMat);
      spikeTip.scale.set(0.54, 0.62, 0.88);
      spikeTip.position.set(sx + Math.sin(ang) * 0.072, sy + Math.cos(ang) * 0.072, 0);
      spikeTip.rotation.z = -ang;
      hairGroup.add(spikeTip);
    }
  } else if (hairSpec.styleIndex === 10) {
    // 10 [crazy]: giant_retro_afro_halo — iconic oversized sculpted multi-lobe 70s cloud afro + athletic sweatband (face 100% open!)
    const afroMain = new THREE.Mesh(sg.curlsCrown, hairMat);
    afroMain.scale.set(1.52, 1.46, 1.56);
    afroMain.position.set(-0.038, 0.228, 0);
    hairGroup.add(afroMain);

    const afroLobes: readonly [number, number, number, number][] = [
      [0.052, 0.286, 0.0, 1.06],
      [-0.015, 0.264, -0.118, 0.98],
      [-0.015, 0.264, 0.118, 0.98],
      [-0.128, 0.214, 0.0, 1.12],
      [-0.095, 0.196, -0.105, 0.94],
      [-0.095, 0.196, 0.105, 0.94],
    ];
    for (let lIdx = 0; lIdx < afroLobes.length; lIdx++) {
      const [lx, ly, lz, ls] = afroLobes[lIdx];
      const lobe = new THREE.Mesh(sg.quiff, hairMat);
      lobe.scale.setScalar(ls * 1.18);
      lobe.position.set(lx, ly, lz);
      hairGroup.add(lobe);
    }

    const sweatBand = new THREE.Mesh(sg.headband, trimMat);
    sweatBand.rotation.set(Math.PI * 0.5, 0.30, 0);
    sweatBand.scale.set(0.99, 0.90, 1.15);
    sweatBand.position.set(0.002, 0.180, 0);
    hairGroup.add(sweatBand);
  } else {
    // 11 [crazy]: electric_starburst_spikes — bold multi-directional superstar lightning spikes with two-tone dyed tips!
    baseHairCap.scale.set(0.98, 1.02, 0.91);
    baseHairCap.position.set(-0.018, 0.128, 0);
    baseHairCap.rotation.z = 0.36;
    hairGroup.add(baseHairCap);

    const spikeDirs: readonly [number, number, number][] = [
      [0.36, 0.93, 0.0],
      [0.24, 0.88, -0.40],
      [0.24, 0.88, 0.40],
      [-0.08, 0.96, -0.26],
      [-0.08, 0.96, 0.26],
      [-0.38, 0.82, -0.42],
      [-0.38, 0.82, 0.42],
      [-0.64, 0.76, 0.0],
      [-0.82, 0.56, 0.0],
    ];
    const upAxis = new THREE.Vector3(0, 1, 0);
    const dirVec = new THREE.Vector3();
    for (let k = 0; k < spikeDirs.length; k++) {
      const [dx, dy, dz] = spikeDirs[k];
      dirVec.set(dx, dy, dz).normalize();
      const sp = new THREE.Mesh(sg.hairSpike, k % 2 === 0 ? crazyTipMat : hairMat);
      sp.scale.set(0.92, 1.08, 0.92);
      sp.position.set(-0.008 + dirVec.x * 0.188, 0.128 + dirVec.y * 0.188, dirVec.z * 0.168);
      sp.quaternion.setFromUnitVectors(upAxis, dirVec);
      hairGroup.add(sp);
    }
  }

  headPivot.userData.hairstyle = hairSpec;
  headPivot.userData.eyeMeshCount = eyeMeshCount;
  headPivot.userData.facePartCount = faceGroup.children.length;
  headPivot.userData.hairPartCount = hairGroup.children.length;

  const bicepGeo = new THREE.CapsuleGeometry(0.062 * limbMuscleScale, 0.086, 6, 14);
  const handScale = isGK ? 1.24 : 1.08;
  const palmGeo = new THREE.SphereGeometry(0.046 * handScale, 10, 8);
  const fingerGeo = new THREE.CapsuleGeometry(0.0092 * handScale, 0.036 * handScale, 3, 6);

  const buildArm = (isLeft: boolean): ArticulatedArm => {
    const sideSign = isLeft ? -1 : 1;
    const scapulaPivot = new THREE.Group();
    scapulaPivot.rotation.order = 'ZYX';
    scapulaPivot.position.set(0, 0.328, sideSign * 0.068 * buildWidthScale);
    chestPivot.add(scapulaPivot);

    const claviclePivot = new THREE.Group();
    claviclePivot.rotation.order = 'ZYX';
    claviclePivot.position.set(0, 0, sideSign * 0.022 * buildWidthScale);
    scapulaPivot.add(claviclePivot);

    const shoulderPivot = new THREE.Group();
    shoulderPivot.rotation.order = 'ZYX';
    shoulderPivot.position.set(0, -0.012, sideSign * 0.115 * buildWidthScale);
    claviclePivot.add(shoulderPivot);

    const upperArmRollPivot = new THREE.Group();
    upperArmRollPivot.rotation.order = 'YXZ';
    shoulderPivot.add(upperArmRollPivot);

    const deltoid = new THREE.Mesh(sg.deltoidUnit, jerseySideMat);
    deltoid.scale.set(limbMuscleScale * 1.04, limbMuscleScale * 0.98, limbMuscleScale);
    upperArmRollPivot.add(deltoid);
    const sleeve = new THREE.Mesh(sg.sleeveUnit, jerseySideMat);
    sleeve.scale.set(limbMuscleScale, 1.0, limbMuscleScale);
    sleeve.position.set(0, -0.094, 0);
    upperArmRollPivot.add(sleeve);
    if (isLeft && (player.shirtNumber === 4 || player.shirtNumber === 10)) {
      const captainBand = new THREE.Mesh(sg.armband, trimMat);
      captainBand.scale.set(limbMuscleScale, 1.0, limbMuscleScale);
      captainBand.position.set(0, -0.156, 0);
      upperArmRollPivot.add(captainBand);
    }
    const bicep = new THREE.Mesh(bicepGeo, isGK ? jerseySideMat : skinMat);
    bicep.scale.set(1.04, 1.0, 0.96);
    bicep.position.set(0.005, -0.228, 0);
    upperArmRollPivot.add(bicep);

    const elbowPivot = new THREE.Group();
    elbowPivot.position.set(0, -0.288, 0);
    upperArmRollPivot.add(elbowPivot);

    const forearmRollPivot = new THREE.Group();
    forearmRollPivot.rotation.order = 'YXZ';
    elbowPivot.add(forearmRollPivot);

    const forearm = new THREE.Mesh(sg.forearmUnit, isGK ? jerseySideMat : skinMat);
    forearm.scale.set(limbMuscleScale, 1.0, limbMuscleScale);
    forearm.position.set(0, -0.138, 0);
    forearmRollPivot.add(forearm);

    const wristPivot = new THREE.Group();
    wristPivot.position.set(0, -0.276, 0);
    forearmRollPivot.add(wristPivot);

    const handPivot = new THREE.Group();
    wristPivot.add(handPivot);

    const palm = new THREE.Mesh(palmGeo, isGK ? gloveBackMat : skinMat);
    palm.scale.set(0.56, 1.0, 0.92);
    palm.position.set(0, -0.045 * handScale, 0);
    handPivot.add(palm);

    const fingersPivot = new THREE.Group();
    fingersPivot.position.set(0, -0.079 * handScale, 0);
    handPivot.add(fingersPivot);
    const fZ = [-0.024, -0.008, 0.008, 0.023];
    for (let f = 0; f < 4; f++) {
      const fMesh = new THREE.Mesh(fingerGeo, isGK ? glovePalmMat : skinMat);
      fMesh.position.set(0.006 * handScale, -0.026 * handScale, fZ[f] * handScale);
      fMesh.rotation.z = 0.22;
      fingersPivot.add(fMesh);
    }

    const thumbPivot = new THREE.Group();
    thumbPivot.position.set(0.014 * handScale, -0.044 * handScale, -sideSign * 0.032 * handScale);
    handPivot.add(thumbPivot);
    const thumbMesh = new THREE.Mesh(fingerGeo, isGK ? glovePalmMat : skinMat);
    thumbMesh.scale.set(1.05, 0.78, 1.05);
    thumbMesh.position.set(0.010 * handScale, -0.018 * handScale, -sideSign * 0.008 * handScale);
    thumbMesh.rotation.set(sideSign * 0.28, 0, 0.42);
    thumbPivot.add(thumbMesh);

    return {
      scapulaPivot,
      claviclePivot,
      shoulderPivot,
      upperArmRollPivot,
      elbowPivot,
      forearmRollPivot,
      wristPivot,
      handPivot,
      fingersPivot,
      thumbPivot,
    };
  };

  const leftArm = buildArm(true);
  const rightArm = buildArm(false);

  const buildLeg = (zOffset: number): ArticulatedLeg => {
    const hipPivot = new THREE.Group();
    hipPivot.position.set(0, -0.08, zOffset * buildWidthScale);

    const shortsVisualPivot = new THREE.Group();
    hipPivot.add(shortsVisualPivot);
    const shortsLeg = new THREE.Mesh(sg.shortsLeg, shortsMat);
    shortsLeg.scale.set(limbMuscleScale, 1, limbMuscleScale);
    shortsLeg.position.set(0, -0.09, 0);
    shortsVisualPivot.add(shortsLeg);

    const thigh = new THREE.Mesh(sg.thigh, skinMat);
    thigh.scale.set(limbMuscleScale, 1, limbMuscleScale);
    thigh.position.set(0.004, -0.295, 0);
    hipPivot.add(thigh);

    const kneePivot = new THREE.Group();
    kneePivot.position.set(0, -0.46, 0);
    hipPivot.add(kneePivot);

    const calfVisualPivot = new THREE.Group();
    kneePivot.add(calfVisualPivot);
    const shinSock = new THREE.Mesh(sg.shinSock, sockMat);
    shinSock.scale.set(limbMuscleScale, 0.96, limbMuscleScale);
    shinSock.position.set(0, -0.194, 0);
    calfVisualPivot.add(shinSock);

    const anklePivot = new THREE.Group();
    anklePivot.position.set(0, -0.44, 0);
    kneePivot.add(anklePivot);

    const heelVisualPivot = new THREE.Group();
    anklePivot.add(heelVisualPivot);
    const heelCup = new THREE.Mesh(sg.heelCup, cleatUpperMat);
    heelCup.scale.set(1.36, 1.12, 1.04);
    heelCup.position.set(0.004, -0.004, 0);
    heelVisualPivot.add(heelCup);
    const heelSole = new THREE.Mesh(sg.foreSole, cleatSoleMat);
    heelSole.scale.set(1.12, 0.95, 0.96);
    heelSole.position.set(0.004, -0.052, 0);
    heelVisualPivot.add(heelSole);
    for (const sz of [-0.030, 0.030]) {
      const rearStud = new THREE.Mesh(sg.stud, cleatSoleMat);
      rearStud.position.set(-0.012, -0.066, sz);
      heelVisualPivot.add(rearStud);
    }

    const toePivot = new THREE.Group();
    toePivot.position.set(0.078, -0.032, 0);
    anklePivot.add(toePivot);
    const vamp = new THREE.Mesh(sg.vamp, cleatUpperMat);
    vamp.rotation.z = Math.PI * 0.5;
    vamp.scale.set(1.04, 1.08, 1.08);
    vamp.position.set(0.058, 0.018, 0);
    toePivot.add(vamp);
    const foreSole = new THREE.Mesh(sg.foreSole, cleatSoleMat);
    foreSole.scale.set(1.28, 0.95, 1.02);
    foreSole.position.set(0.058, -0.019, 0);
    toePivot.add(foreSole);
    for (const sx of [0.025, 0.094]) {
      for (const sz of [-0.035, 0.035]) {
        const stud = new THREE.Mesh(sg.stud, cleatSoleMat);
        stud.position.set(sx, -0.033, sz);
        toePivot.add(stud);
      }
    }
    return { hipPivot, shortsVisualPivot, kneePivot, calfVisualPivot, anklePivot, heelVisualPivot, toePivot };
  };

  const leftLeg = buildLeg(-0.135);
  const rightLeg = buildLeg(0.135);
  pelvisGroup.add(leftLeg.hipPivot, rightLeg.hipPivot);

  if (castShadows) {
    pelvisGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        obj.castShadow = true;
      }
    });
  }

  const contactShadows = createThreeLobeContactShadowRig(root);
  const shadowPlane = contactShadows.coreShadow;

  const overheadArrow = new THREE.Group();
  overheadArrow.position.set(0, 2.465, 0);
  const arrowCone = new THREE.Mesh(sg.arrowCone, sg.arrowMat);
  arrowCone.rotation.x = Math.PI;
  overheadArrow.add(arrowCone);
  overheadArrow.visible = false;
  root.add(overheadArrow);

  const overheadPowerGroup = new THREE.Group();
  overheadPowerGroup.position.set(0, 2.165, 0);
  overheadPowerGroup.rotation.order = 'YXZ';
  const powerBg = new THREE.Mesh(sg.powerBg, sg.powerBgMat);
  powerBg.renderOrder = 10;
  overheadPowerGroup.add(powerBg);
  const overheadPowerMat = new THREE.MeshBasicMaterial({
    color: 0x10b981,
    transparent: true,
    opacity: 0.98,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const overheadPowerFill = new THREE.Mesh(sg.powerFill, overheadPowerMat);
  overheadPowerFill.position.set(-0.35, 0, 0.008);
  overheadPowerFill.scale.set(0.01, 1, 1);
  overheadPowerFill.renderOrder = 11;
  overheadPowerGroup.add(overheadPowerFill);
  overheadPowerGroup.visible = false;
  root.add(overheadPowerGroup);

  return {
    root,
    pelvisGroup,
    pelvisVisualPivot,
    lowerSpinePivot,
    waistPivot,
    midSpinePivot,
    chestPivot,
    upperTorsoPivot,
    neckPivot,
    upperNeckPivot,
    headPivot,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    shadowPlane,
    contactShadows,
    overheadArrow,
    overheadPowerGroup,
    overheadPowerFill,
    overheadPowerMat,
    wearUniforms,
  };
}

export function updatePlayerRig(
  rig: PlayerRig,
  player: PlayerState,
  ballPos: Vec3,
  isControlled: boolean,
  chargeIndicator: ChargeIndicatorState,
  dt: number,
  elapsed: number,
  ballOwnerId: string | null = null,
  isIncomingReceiver = false,
  rt?: RealismRuntime,
  ui10Rt?: Readonly<Ui10VisualDynamicsRuntimeSoA>
): void {
  void isIncomingReceiver;
  const heightScale = clampUi10((player.heightM || 1.82) / 1.82, 0.93, 1.07);
  if (rig.root.userData.cachedHeightScale !== heightScale) {
    rig.root.scale.set(heightScale * PLAYER_WIDTH_SCALE, heightScale * PLAYER_HEIGHT_SCALE, heightScale * PLAYER_WIDTH_SCALE);
    rig.root.userData.cachedHeightScale = heightScale;
  }

  const targetRootYaw = -player.pelvisYaw;
  if (!rig.root.userData.yawInit) {
    rig.root.position.set(player.pos.x, 0, player.pos.z);
    rig.root.rotation.y = targetRootYaw;
    rig.root.userData.yawInit = true;
    rig.root.userData.smoothMoveFactor = 0;
  } else {
    const dx = player.pos.x - rig.root.position.x;
    const dz = player.pos.z - rig.root.position.z;
    if (dx * dx + dz * dz > 2.25) {
      rig.root.position.set(player.pos.x, 0, player.pos.z);
      rig.root.rotation.y = targetRootYaw;
    } else {
      // Smoothly damp rendered root XZ & yaw and pass exact rendered root into solveLegTwoBoneIKZeroGC
      // so turning +50% sharper looks silky-smooth while world-pinned stance cleats never skate!
      const pk = 1.0 - Math.exp(-52.0 * dt);
      rig.root.position.x += dx * pk;
      rig.root.position.y = 0;
      rig.root.position.z += dz * pk;
      const yk = 1.0 - Math.exp(-28.0 * dt);
      rig.root.rotation.y = wrapAngleUi10(
        rig.root.rotation.y + wrapAngleUi10(targetRootYaw - rig.root.rotation.y) * yk
      );
    }
  }
  const renderRootX = rig.root.position.x;
  const renderRootZ = rig.root.position.z;
  const renderPelvisYaw = -rig.root.rotation.y;

  updateThreeLobeContactShadowRigZeroGC(rig.contactShadows, player, heightScale, rig.root);

  const speed = Math.hypot(player.vel.x, player.vel.z);
  const slot = getPlayerSlot(player);
  const hasRt = Boolean(rt && slot >= 0);
  rig.wearUniforms.uTime.value = elapsed;
  rig.wearUniforms.uSpeed.value = speed + (hasRt ? rt!.sprintLaunchTimer[slot] * 3.8 : 0);
  rig.wearUniforms.uSweat.value = hasRt ? rt!.sweat[slot] : 0;
  rig.wearUniforms.uMud.value = hasRt ? rt!.mud[slot] : 0;
  rig.wearUniforms.uMuscleTension.value = clampUi10(speed / 7.5 + (player.kickTimer > 0 ? 0.35 : 0), 0, 1);

  // Smooth 8-Stage Locomotion Continuous Stage (0=STANDING..7=MAX_SPRINT):
  // Combines AI/physics smoothLocomotionStage22 with actual ground speed so every transition is silky-smooth.
  const speedInferredStage = clampUi10((speed / Math.max(5.5, (player.baseSpeed || 4.0) * 2.15)) * 7.0, 0, 7.0);
  const rtStage = hasRt ? rt!.smoothLocomotionStage22[slot] : 0;
  const rawStage07 =
    rtStage > 0.02
      ? rtStage * 0.58 + speedInferredStage * 0.42
      : speedInferredStage;
  const prevVisualStage = rig.root.userData.smoothVisualStage07 ?? rawStage07;
  const stageBlendRate = rawStage07 > prevVisualStage ? 10.5 : 8.5;
  const smoothStage07 =
    prevVisualStage + (rawStage07 - prevVisualStage) * (1.0 - Math.exp(-stageBlendRate * dt));
  rig.root.userData.smoothVisualStage07 = smoothStage07;

  const rawMove =
    speed < 0.07 && smoothStage07 < 0.20
      ? 0
      : clampUi10(Math.max(Math.pow(speed / (player.isSprinting ? 3.2 : 4.2), 0.72), smoothStage07 * 0.17), 0, 1);
  const moveFactor = (rig.root.userData.smoothMoveFactor ?? rawMove) + (rawMove - (rig.root.userData.smoothMoveFactor ?? rawMove)) * (1.0 - Math.exp(-10.5 * dt));
  rig.root.userData.smoothMoveFactor = moveFactor;
  const jumpH = player.pos.y / (heightScale * PLAYER_HEIGHT_SCALE);

  rig.overheadArrow.visible = isControlled;
  if (isControlled) {
    rig.overheadArrow.position.y =
      2.20 + (player.pos.y + Math.sin(elapsed * 4.4) * 0.04) / (heightScale * PLAYER_HEIGHT_SCALE);
    rig.overheadArrow.rotation.y = elapsed * 1.7;
    const activePower = chargeIndicator.power > 0.015 ? chargeIndicator.power : chargeIndicator.flashTimer > 0 ? chargeIndicator.lockedPower : 0;
    if (activePower > 0.015) {
      rig.overheadPowerGroup.visible = true;
      rig.overheadPowerGroup.position.y = 1.98 + player.pos.y / (heightScale * PLAYER_HEIGHT_SCALE);
      rig.overheadPowerGroup.rotation.order = 'YXZ';
      rig.overheadPowerGroup.rotation.set(-0.48, player.pelvisYaw, 0);
      rig.overheadPowerFill.scale.x = clampUi10(activePower, 0.02, 1.0);
      _powerBarColor.setHex(activePower < 0.55 ? 0x10b981 : 0xf59e0b).lerp(activePower < 0.55 ? _colorAmber : _colorRose, activePower < 0.55 ? activePower / 0.55 : (activePower - 0.55) / 0.45);
      rig.overheadPowerMat.color.copy(_powerBarColor);
    } else {
      rig.overheadPowerGroup.visible = false;
    }
  } else {
    rig.overheadPowerGroup.visible = false;
  }

  const P = _poseScratch;
  const strideSin = Math.sin(player.stridePhase);
  const strideCos = Math.cos(player.stridePhase);
  // Smooth 0->1->0 sine + exponential damping for braking cut crouch so sharp off-ball cuts never pop joints
  const rawBrakingEnv =
    player.brakingCutTimer > 0
      ? Math.sin(clampUi10(player.brakingCutTimer / Math.max(0.08, player.brakingCutDuration), 0, 1) * Math.PI)
      : 0;
  const prevBrakingEnv = rig.root.userData.smoothBrakingEnv ?? 0;
  const brakingEnv =
    prevBrakingEnv + (rawBrakingEnv - prevBrakingEnv) * (1.0 - Math.exp(-(rawBrakingEnv > prevBrakingEnv ? 18.0 : 14.0) * dt));
  rig.root.userData.smoothBrakingEnv = brakingEnv;
  // Smooth continuous ramp into striding-run (Stage 5), high-speed-run (Stage 6) and max-sprint (Stage 7) mechanics
  const stageSprintRamp = clampUi10((smoothStage07 - 3.8) / 3.0, 0, 1.0);
  const rawSprint01 = clampUi10(
    Math.max(
      stageSprintRamp,
      player.isSprinting ? clampUi10((speed - 2.3) / 5.9, 0.36, 1.0) : 0,
      clampUi10((speed - 5.0) / 5.6, 0, 1.0)
    ),
    0,
    1.0
  );
  const prevSprint01 = rig.root.userData.smoothSprint01 ?? rawSprint01;
  const sprintRate = rawSprint01 > prevSprint01 ? 9.5 : 7.5;
  const sprintVisual01 =
    prevSprint01 + (rawSprint01 - prevSprint01) * (1.0 - Math.exp(-sprintRate * dt));
  rig.root.userData.smoothSprint01 = sprintVisual01;

  const sprintFlightRamp =
    player.pos.y <= 0.08 &&
    player.slideTimer <= 0 &&
    player.diveTimer <= 0 &&
    !player.leftFootInStance &&
    !player.rightFootInStance
      ? clampUi10((speed - 4.4) / 2.6, 0, 1)
      : 0;
  // Detailed Explosive First Sprint Steps envelope: gated by actual ground movement so idle players NEVER spasm in place!
  let rawLaunchDrive01 = 0;
  if (hasRt && rt!.sprintLaunchTimer[slot] > 0.01 && player.isSprinting && speed > 0.45 && player.slideTimer <= 0 && player.diveTimer <= 0) {
    const lDur = Math.max(0.55, rt!.sprintLaunchDuration22[slot] || 0.90);
    const lProg = clampUi10(1.0 - rt!.sprintLaunchTimer[slot] / lDur, 0, 1);
    const unfoldU = clampUi10((lProg - 0.45) / 0.55, 0, 1);
    rawLaunchDrive01 = (1.0 - unfoldU * unfoldU * (3.0 - 2.0 * unfoldU)) * clampUi10((speed - 0.45) / 1.4, 0, 1);
  }
  const prevLaunchDrive = rig.root.userData.smoothLaunchDrive01 ?? 0;
  const launchRate = rawLaunchDrive01 > prevLaunchDrive ? 24.0 : 12.0;
  const sprintLaunch01 =
    prevLaunchDrive + (rawLaunchDrive01 - prevLaunchDrive) * (1.0 - Math.exp(-launchRate * dt));
  rig.root.userData.smoothLaunchDrive01 = sprintLaunch01;
  const cleatPushPulse = hasRt ? clampUi10(rt!.cleatPushPulse[slot], 0, 1) : 0;
  const effMoveFactor = moveFactor;

  // Stage 0..2 = walk inverted-pendulum, Stage 2..4 = smooth walk->jog->cruise transition, Stage 4..7 = spring-mass run->sprint
  const stageWalkBlend = clampUi10(1.0 - (smoothStage07 - 2.3) / 1.45, 0, 1);
  const speedWalkBlend = clampUi10(1.0 - (speed - 1.8) / 1.4, 0, 1);
  const walkGait01 = (stageWalkBlend * 0.55 + speedWalkBlend * 0.45) * (1.0 - sprintLaunch01 * 0.85);
  const runGait01 = 1.0 - walkGait01;
  // Physically authentic gait vertical CoM oscillation:
  // - Walk (Stages 1-2): gentle inverted-pendulum rise over mid-stance (+|sin(phi)|)
  // - Jog/Run/Sprint (Stages 3-7): spring-mass compression at mid-stance (-|sin(phi)|) + rebound lift into push-off/flight
  const walkBounce = Math.abs(strideSin) * (0.010 + clampUi10(smoothStage07 * 0.36, 0, 1) * 0.006) * walkGait01;
  const runBounce =
    (-Math.abs(strideSin) * (0.018 + sprintVisual01 * 0.026 + sprintLaunch01 * 0.014) +
      (0.009 + sprintVisual01 * 0.015 + sprintLaunch01 * 0.012) +
      0.024 * sprintVisual01 * sprintFlightRamp +
      0.016 * sprintLaunch01 * cleatPushPulse) *
    runGait01;
  const strideBounce =
    effMoveFactor > 0.04
      ? (walkBounce + runBounce) * effMoveFactor
      : Math.sin(elapsed * 2.4 + player.index) * 0.003;

  const rawTurnVisual = clampUi10(player.turnRate / 5.2, -1.0, 1.0);
  const prevTurnVisual = rig.root.userData.smoothTurnVisual ?? 0;
  const turnVisual = prevTurnVisual + (rawTurnVisual - prevTurnVisual) * (1.0 - Math.exp(-24.0 * dt));
  rig.root.userData.smoothTurnVisual = turnVisual;
  const absTurnVisual = Math.abs(turnVisual);

  // Newtonian local-frame acceleration projection for realistic inertial pitch, banking & spine follow-through
  const cosYaw = Math.cos(player.pelvisYaw);
  const sinYaw = Math.sin(player.pelvisYaw);
  const rawFwdAccel = clampUi10((player.accel.x * cosYaw + player.accel.z * sinYaw) / 9.0, -1.2, 1.4);
  const rawLatAccel = clampUi10((-player.accel.x * sinYaw + player.accel.z * cosYaw) / 9.0, -1.2, 1.2);
  const smoothFwdAccel =
    (rig.root.userData.smoothFwdAccel ?? 0) +
    (rawFwdAccel - (rig.root.userData.smoothFwdAccel ?? 0)) * (1.0 - Math.exp(-13.5 * dt));
  const smoothLatAccel =
    (rig.root.userData.smoothLatAccel ?? 0) +
    (rawLatAccel - (rig.root.userData.smoothLatAccel ?? 0)) * (1.0 - Math.exp(-13.5 * dt));
  rig.root.userData.smoothFwdAccel = smoothFwdAccel;
  rig.root.userData.smoothLatAccel = smoothLatAccel;

  const fwdDotBody = speed > 0.25 ? (player.vel.x * cosYaw + player.vel.z * sinYaw) / speed : 1;
  const latDotBody = speed > 0.25 ? (-player.vel.x * sinYaw + player.vel.z * cosYaw) / speed : 0;
  const sideMove01 = clampUi10((0.55 - fwdDotBody) / 0.70, 0, 1) * effMoveFactor;
  const backpedal01 = clampUi10((-0.15 - fwdDotBody) / 0.70, 0, 1) * effMoveFactor;

  // Per-athlete biomechanical individuality & grounded ready-stance split-step poise (eliminates stiff wooden standing!)
  const indivSeed = ((player.index * 7 + player.shirtNumber * 13) % 11) / 10.0 - 0.5;
  const breathWave = Math.sin(elapsed * (2.05 + indivSeed * 0.34) + player.index * 1.37);
  const readyPoise01 = clampUi10(1.0 - effMoveFactor * 1.35, 0, 1);
  const splitStepWave =
    (Math.sin(elapsed * (1.42 + indivSeed * 0.22) + player.index * 1.91) * 0.68 +
      Math.sin(elapsed * (2.86 - indivSeed * 0.18) + player.index * 0.73) * 0.32) *
    readyPoise01;
  const contrappostoShift =
    Math.sin(elapsed * (0.94 + indivSeed * 0.16) + player.index * 2.17) * readyPoise01;
  const liveBallDx = ballPos.x - player.pos.x;
  const liveBallDz = ballPos.z - player.pos.z;
  const liveBallDist = Math.hypot(liveBallDx, liveBallDz);
  const ballProxAlert01 =
    (isIncomingReceiver ? 0.55 : 0.0) +
    clampUi10(1.0 - liveBallDist / 10.5, 0, 1) * (ballOwnerId === player.id ? 0.44 : 0.38);
  const relBallLat =
    liveBallDist > 0.15
      ? clampUi10((-liveBallDx * sinYaw + liveBallDz * cosYaw) / Math.max(0.8, liveBallDist), -1, 1)
      : 0;

  // Athletic upright footballer standing poise (matched to 0.46m thigh + 0.44m shin + 0.099m sole = 1.067m straight reach):
  // Off-ball outfielders stand tall & poised (~16° natural knee unlock) with per-athlete weight shift, while GKs & ball-proximate players coil lower
  // 10-Skeleton Procedural Motion Bank blend (5x richer multi-skeleton locomotion with C2 damped weights)
  let skelWeightsBuf = rig.root.userData.skelWeights10 as Float32Array | undefined;
  if (!skelWeightsBuf) {
    skelWeightsBuf = new Float32Array(MOTION_SKELETON_COUNT);
    skelWeightsBuf[MotionSkeletonId.SPLIT_STEP_IDLE] = 1.0;
    rig.root.userData.skelWeights10 = skelWeightsBuf;
  }
  const isCarrierDribblingNow = ballOwnerId === player.id && !player.isHoldingBall;
  const isInterceptBoundNow =
    (ballOwnerId === null &&
      player.pos.y > 0.03 &&
      speed > 1.8 &&
      liveBallDist < 2.8 &&
      player.animAction !== PlayerAnimAction.HEADER) ||
    (player.animAction === PlayerAnimAction.LIGHT_TACKLE && player.animTimer > 0 && player.pos.y > 0.02)
      ? clampUi10(player.pos.y * 4.5 + (liveBallDist < 2.2 ? 0.45 : 0), 0.25, 1.0)
      : 0;
  const skelPose = evaluateMultiSkeletonLocomotionBankZeroGC(
    speed,
    sprintVisual01,
    sprintLaunch01,
    smoothFwdAccel,
    brakingEnv,
    sideMove01,
    backpedal01,
    isCarrierDribblingNow,
    isInterceptBoundNow,
    skelWeightsBuf,
    dt
  );
  rig.root.userData.dominantMotionSkeleton = skelPose.dominantSkeleton;

  const isGkReady = player.role === PlayerRole.GK ? 1.0 : 0.0;
  const readyKneePoiseDrop =
    readyPoise01 * (0.004 + indivSeed * 0.003 + ballProxAlert01 * 0.012 + isGkReady * 0.024) -
    splitStepWave * 0.004;
  let rawPelvisY =
    1.096 +
    jumpH +
    strideBounce -
    readyKneePoiseDrop -
    skelPose.pelvisDrop -
    absTurnVisual * 0.022 * moveFactor -
    (BRAKING_CUT_PELVIS_CROUCH / heightScale) * brakingEnv * 0.40 -
    player.shielding * 0.016;
  if (player.pos.y <= 0.08 && (player.leftFootInStance || player.rightFootInStance)) {
    const invRootXZ = 1.0 / (heightScale * PLAYER_WIDTH_SCALE);
    const lDx = (player.leftFootWorldPos.x - renderRootX) * invRootXZ;
    const lDz = (player.leftFootWorldPos.z - renderRootZ) * invRootXZ;
    const rDx = (player.rightFootWorldPos.x - renderRootX) * invRootXZ;
    const rDz = (player.rightFootWorldPos.z - renderRootZ) * invRootXZ;
    const lSpanSq = lDx * lDx + lDz * lDz;
    const rSpanSq = rDx * rDx + rDz * rDz;
    const activeSpanSq =
      player.leftFootInStance && player.rightFootInStance
        ? Math.max(lSpanSq, rSpanSq)
        : player.leftFootInStance
          ? lSpanSq
          : rSpanSq;
    // Exact anatomical hip+leg vertical reach ceiling (hipOffset 0.08 + soleHeight 0.166 + sqrt(0.892^2 - span^2))
    const maxGroundedPelvisY = Math.max(
      0.92,
      0.246 + Math.sqrt(Math.max(0.16, 0.7956 - Math.min(0.52, activeSpanSq)))
    );
    if (rawPelvisY > maxGroundedPelvisY) {
      rawPelvisY = maxGroundedPelvisY;
    }
  }
  P.targetPelvisY = rawPelvisY;
  const speedBankGate = clampUi10((speed - 0.85) / 2.4, 0, 1);
  const turnBankBoost = turnVisual * 0.092 * (0.28 + 0.72 * moveFactor) * speedBankGate;
  const latAccelBank = smoothLatAccel * 0.034 * speedBankGate;
  // Crisp hip drop, contrapposto ready poise, pelvic drive twist & balanced 360° lateral bank driven by 10-skeleton blend
  P.pelvisRx =
    player.centripetalLean * 0.48 +
    turnBankBoost * 0.65 +
    latAccelBank +
    contrappostoShift * 0.022 +
    latDotBody * sideMove01 * 0.035 +
    strideSin * skelPose.pelvisRollAmp * effMoveFactor * (1.0 - sideMove01 * 0.35);
  P.pelvisRy =
    -strideSin * skelPose.pelvisTwistAmp * effMoveFactor * (1.0 - sideMove01 * 0.44) -
    turnVisual * 0.105 * (0.32 + 0.68 * moveFactor) +
    contrappostoShift * 0.018 +
    relBallLat * 0.024 * readyPoise01;
  P.pelvisRz =
    skelPose.pelvisPitch -
    readyPoise01 * ballProxAlert01 * 0.008 -
    absTurnVisual * 0.022 * moveFactor -
    Math.max(0, smoothFwdAccel) * 0.028;

  const effAccelPitch = Math.max(-0.18, smoothFwdAccel);
  const fwdLean =
    skelPose.fwdLean -
    readyPoise01 * ballProxAlert01 * 0.012 -
    effAccelPitch * 0.044 -
    absTurnVisual * 0.024 * moveFactor -
    player.shielding * 0.034;
  const rawTorsoRy = -player.torsoYaw + (hasRt ? rt!.thoracicCoil[slot] : 0);
  const prevTorsoRy = rig.root.userData.smoothTorsoRy ?? rawTorsoRy;
  const torsoRy = prevTorsoRy + (rawTorsoRy - prevTorsoRy) * (1.0 - Math.exp(-24.0 * dt));
  rig.root.userData.smoothTorsoRy = torsoRy;
  const prevHeadYaw = rig.root.userData.smoothHeadYaw ?? player.headYaw;
  const smoothHeadYaw = prevHeadYaw + (player.headYaw - prevHeadYaw) * (1.0 - Math.exp(-22.5 * dt));
  rig.root.userData.smoothHeadYaw = smoothHeadYaw;
  const prevHeadPitch = rig.root.userData.smoothHeadPitch ?? player.headPitch;
  const smoothHeadPitch = prevHeadPitch + (player.headPitch - prevHeadPitch) * (1.0 - Math.exp(-22.5 * dt));
  rig.root.userData.smoothHeadPitch = smoothHeadPitch;

  P.waistRx =
    player.centripetalLean * 0.14 +
    turnBankBoost * 0.22 +
    latAccelBank * 0.55 -
    contrappostoShift * 0.016 -
    strideSin * 0.028 * sprintLaunch01;
  P.waistRy =
    torsoRy * 0.36 +
    strideSin * (skelPose.thoracicTwistAmp * 0.56) * effMoveFactor * (1.0 - sideMove01 * 0.42) +
    turnVisual * 0.06 * moveFactor +
    relBallLat * 0.038 * ballProxAlert01;
  P.waistRz = fwdLean * 0.42 - ballProxAlert01 * 0.016;
  P.chestRx =
    player.centripetalLean * 0.12 +
    turnBankBoost * 0.20 +
    latAccelBank * 0.55 -
    contrappostoShift * 0.014 -
    strideSin * 0.036 * sprintLaunch01;
  P.chestRy =
    torsoRy * 0.52 +
    strideSin * skelPose.thoracicTwistAmp * (1.0 + indivSeed * 0.08) * effMoveFactor * (1.0 - sideMove01 * 0.42) +
    turnVisual * 0.10 * moveFactor +
    relBallLat * 0.058 * ballProxAlert01;
  P.chestRz = fwdLean * 0.46 - ballProxAlert01 * 0.020 + breathWave * 0.007 * (1.0 - effMoveFactor * 0.65);
  P.neckRy = -smoothHeadYaw * 0.48;
  P.neckRz = -fwdLean * 0.46 + sprintLaunch01 * 0.08 + smoothHeadPitch * 0.34;
  P.headRy = -smoothHeadYaw * 0.56 - turnVisual * 0.08;
  P.headRz =
    -fwdLean * 0.44 +
    sprintLaunch01 * 0.08 +
    smoothHeadPitch * 0.64 -
    (isCarrierDribblingNow ? 0.048 : 0);

  // Natural athletic cheek-to-hip arm swing blended across the 10-skeleton motion bank
  const armAmp = Math.min(0.98, skelPose.armSwingAmp * (0.18 + 0.82 * Math.max(effMoveFactor, readyPoise01 * 0.22)));
  const leftIndivScale = 1.0 - indivSeed * 0.07;
  const rightIndivScale = 1.0 + indivSeed * 0.07;
  const rawLSw = -strideSin * leftIndivScale + splitStepWave * 0.05;
  const rawRSw = strideSin * rightIndivScale - splitStepWave * 0.05;
  const fwdArmSkew = 1.05 + sprintLaunch01 * 0.08;
  const backArmSkew = 0.88 + sprintLaunch01 * 0.08;
  const lSw = clampUi10((rawLSw >= 0 ? rawLSw * fwdArmSkew : rawLSw * backArmSkew) * armAmp + readyPoise01 * (0.06 + ballProxAlert01 * 0.05), -0.88, 1.02);
  const rSw = clampUi10((rawRSw >= 0 ? rawRSw * fwdArmSkew : rawRSw * backArmSkew) * armAmp + readyPoise01 * (0.06 + ballProxAlert01 * 0.05), -0.88, 1.02);
  const baseElb = skelPose.elbowBaseFlex + ballProxAlert01 * 0.06;
  const outerLeftFlare = Math.max(0, turnVisual) * 0.22 * (0.35 + 0.65 * moveFactor);
  const outerRightFlare = Math.max(0, -turnVisual) * 0.22 * (0.35 + 0.65 * moveFactor);
  const skelFlare = skelPose.armFlareOut + ballProxAlert01 * 0.025;
  P.lClavX = -0.024 - outerLeftFlare * 0.25 - skelFlare * 0.16;
  P.lClavY = -lSw * 0.12;
  P.rClavX = 0.024 + outerRightFlare * 0.25 + skelFlare * 0.16;
  P.rClavY = rSw * 0.12;
  P.lShX = -skelFlare - outerLeftFlare;
  P.lShY = -lSw * (0.08 + sprintVisual01 * 0.05) + outerLeftFlare * 0.14;
  P.lShZ = lSw + sideMove01 * 0.10;
  P.rShX = skelFlare + outerRightFlare;
  P.rShY = rSw * (0.08 + sprintVisual01 * 0.05) - outerRightFlare * 0.14;
  P.rShZ = rSw + sideMove01 * 0.10;
  P.lElbY = -(0.08 + Math.max(0, lSw) * 0.18) * effMoveFactor;
  P.lElbZ = clampUi10(baseElb + Math.max(0, lSw) * 0.28 - Math.max(0, -lSw) * 0.12, 0.18, 1.68);
  P.rElbY = (0.08 + Math.max(0, rSw) * 0.18) * effMoveFactor;
  P.rElbZ = clampUi10(baseElb + Math.max(0, rSw) * 0.28 - Math.max(0, -rSw) * 0.12, 0.18, 1.68);
  P.lWristX = 0.04 + splitStepWave * 0.02; P.lWristZ = lSw * 0.09;
  P.rWristX = -0.04 - splitStepWave * 0.02; P.rWristZ = rSw * 0.09;
  P.lFingerCurl = 0.26 + effMoveFactor * (0.16 + sprintVisual01 * 0.14) + sprintLaunch01 * 0.24;
  P.rFingerCurl = 0.26 + effMoveFactor * (0.16 + sprintVisual01 * 0.14) + sprintLaunch01 * 0.24;
  P.smoothRate = 28.0 + skelPose.smoothRateBoost + absTurnVisual * 9.5; P.plantFootPinnedSide = 0; P.plantAnkleRollRad = 0;

  const buildWidthScale =
    typeof rig.root.userData.buildWidthScale === 'number'
      ? (rig.root.userData.buildWidthScale as number)
      : clampUi10(0.94 + (player.massKg - 75) * 0.006, 0.91, 1.07);
  const isDivingGk = player.animAction === PlayerAnimAction.GK_SAVE_DIVE && player.animTimer > 0;
  const isSlidingNow = player.slideTimer > 0 || (player.animAction === PlayerAnimAction.SLIDE_TACKLE && player.animTimer > 0);
  const useWorldFootIK = !isDivingGk && !isSlidingNow && player.pos.y <= 0.14;

  if (useWorldFootIK) {
    const fwdDot = speed > 0.25 ? (player.vel.x * cosYaw + player.vel.z * sinYaw) / speed : 1;
    const latDot = speed > 0.25 ? (-player.vel.x * sinYaw + player.vel.z * cosYaw) / speed : 0;
    const omniSwingScale = 0.64 + 0.36 * clampUi10((fwdDot + 0.35) / 1.15, 0, 1);
    const runSwingSpeed01 = clampUi10((speed - 1.35) / 2.35, 0, 1) * omniSwingScale;
    const sagScale = clampUi10(0.35 + 0.65 * Math.max(0, fwdDot), 0.35, 1.0);
    const phi = player.stridePhase;
    const sprintFlight01 = clampUi10((speed - 5.2) / 6.8, 0, 1);
    const stanceArc = Math.PI * (1.0 - sprintFlight01 * 0.54);
    const swingTotalArc = Math.max(0.35, Math.PI * 2.0 - stanceArc);

    const ikL = solveLegTwoBoneIKZeroGC(player, player.leftFootWorldPos, true, player.leftFootInStance, P.targetPelvisY, P.pelvisRx, -0.135 * buildWidthScale, P.pelvisRy, P.pelvisRz, renderRootX, renderRootZ, renderPelvisYaw);
    P.leftLeg.hipX = ikL.hipX; P.leftLeg.hipY = ikL.hipY; P.leftLeg.hipZ = ikL.hipZ; P.leftLeg.kneeZ = ikL.kneeZ;
    P.leftLeg.ankleX = ikL.ankleX; P.leftLeg.ankleY = ikL.ankleY; P.leftLeg.ankleZ = ikL.ankleZ; P.leftLeg.toeZ = ikL.toeZ;
    if (!player.leftFootInStance && runSwingSpeed01 > 0.01) {
      const elapsedL = phi >= Math.PI ? Math.max(0, phi - (Math.PI + stanceArc)) : phi + (Math.PI - stanceArc);
      const swingUL = clampUi10(elapsedL / swingTotalArc, 0, 1);
      const midSwingBellL =
        smootherstepC2Local(0.02, 0.24, swingUL) * (1.0 - smootherstepC2Local(0.50, 0.82, swingUL));
      const swingWindowL =
        midSwingBellL * runSwingSpeed01 * (0.40 + sprintVisual01 * 0.26 + sprintLaunch01 * 0.14);
      if (swingWindowL > 0.005) {
        const mappedPhaseL = -0.52 + swingUL * 1.90;
        computeRunningLegPoseInto(mappedPhaseL, effMoveFactor, Math.max(sprintVisual01, sprintLaunch01 * 0.65) * sagScale, -1, _swingLegScratch, sprintLaunch01 * sagScale, skelPose);
        const safeSwAnkL = player.leftFootWorldPos.y < 0.28 ? Math.max(-0.04, _swingLegScratch.ankleZ) : _swingLegScratch.ankleZ;
        const dirHipXL = Math.min(P.leftLeg.hipX, _swingLegScratch.hipX - Math.max(0, -latDot) * 0.12 * sideMove01);
        const dirHipZL = P.leftLeg.hipZ + (_swingLegScratch.hipZ - P.leftLeg.hipZ) * sagScale;
        blendLegJointPoseInPlace(
          P.leftLeg,
          dirHipXL,
          P.leftLeg.hipY * (1 - sagScale * 0.5) + _swingLegScratch.hipY * (sagScale * 0.5),
          Math.max(P.leftLeg.hipZ, dirHipZL),
          Math.min(P.leftLeg.kneeZ, _swingLegScratch.kneeZ),
          P.leftLeg.ankleX,
          P.leftLeg.ankleY,
          safeSwAnkL,
          _swingLegScratch.toeZ,
          Math.min(0.54, swingWindowL)
        );
      }
    }

    const ikR = solveLegTwoBoneIKZeroGC(player, player.rightFootWorldPos, false, player.rightFootInStance, P.targetPelvisY, P.pelvisRx, 0.135 * buildWidthScale, P.pelvisRy, P.pelvisRz, renderRootX, renderRootZ, renderPelvisYaw);
    P.rightLeg.hipX = ikR.hipX; P.rightLeg.hipY = ikR.hipY; P.rightLeg.hipZ = ikR.hipZ; P.rightLeg.kneeZ = ikR.kneeZ;
    P.rightLeg.ankleX = ikR.ankleX; P.rightLeg.ankleY = ikR.ankleY; P.rightLeg.ankleZ = ikR.ankleZ; P.rightLeg.toeZ = ikR.toeZ;
    if (!player.rightFootInStance && runSwingSpeed01 > 0.01) {
      const elapsedR = Math.max(0, phi - stanceArc);
      const swingUR = clampUi10(elapsedR / swingTotalArc, 0, 1);
      const midSwingBellR =
        smootherstepC2Local(0.02, 0.24, swingUR) * (1.0 - smootherstepC2Local(0.50, 0.82, swingUR));
      const swingWindowR =
        midSwingBellR * runSwingSpeed01 * (0.40 + sprintVisual01 * 0.26 + sprintLaunch01 * 0.14);
      if (swingWindowR > 0.005) {
        const mappedPhaseR = -0.52 + swingUR * 1.90;
        computeRunningLegPoseInto(mappedPhaseR, effMoveFactor, Math.max(sprintVisual01, sprintLaunch01 * 0.65) * sagScale, 1, _swingLegScratch, sprintLaunch01 * sagScale, skelPose);
        const safeSwAnkR = player.rightFootWorldPos.y < 0.28 ? Math.max(-0.04, _swingLegScratch.ankleZ) : _swingLegScratch.ankleZ;
        const dirHipXR = Math.max(P.rightLeg.hipX, _swingLegScratch.hipX + Math.max(0, latDot) * 0.12 * sideMove01);
        const dirHipZR = P.rightLeg.hipZ + (_swingLegScratch.hipZ - P.rightLeg.hipZ) * sagScale;
        blendLegJointPoseInPlace(
          P.rightLeg,
          dirHipXR,
          P.rightLeg.hipY * (1 - sagScale * 0.5) + _swingLegScratch.hipY * (sagScale * 0.5),
          Math.max(P.rightLeg.hipZ, dirHipZR),
          Math.min(P.rightLeg.kneeZ, _swingLegScratch.kneeZ),
          P.rightLeg.ankleX,
          P.rightLeg.ankleY,
          safeSwAnkR,
          _swingLegScratch.toeZ,
          Math.min(0.54, swingWindowR)
        );
      }
    }
  } else {
    computeRunningLegPoseInto(player.stridePhase, effMoveFactor, sprintVisual01, -1, P.leftLeg, sprintLaunch01, skelPose);
    computeRunningLegPoseInto(player.stridePhase + Math.PI, effMoveFactor, sprintVisual01, 1, P.rightLeg, sprintLaunch01, skelPose);
  }

  const rawBootBlend = hasRt && useWorldFootIK ? clampUi10(rt!.bootBlend[slot], 0, 1.0) : 0;
  const prevBootBlend = rig.root.userData.smoothBootBlend ?? 0;
  const bootRate = rawBootBlend > prevBootBlend ? 36.0 : 18.0;
  const smoothBoot = prevBootBlend + (rawBootBlend - prevBootBlend) * (1.0 - Math.exp(-bootRate * dt));
  rig.root.userData.smoothBootBlend = smoothBoot;
  let activeBootStrikeSide = 0;
  let strikeContactRateBoost = 0;
  const isRaisedFootActive = hasRt && rt!.raisedFootTimer22[slot] > 0.01 && player.pos.y <= 0.10;
  if (hasRt && smoothBoot > 0.02 && useWorldFootIK) {
    const bBlend = isRaisedFootActive ? Math.min(0.86, smoothBoot * 0.86) : smoothBoot;
    const off = slot * 3;
    _contactFootScratch.x = rt!.bootTargetXYZ[off];
    _contactFootScratch.y = Math.min(
      0.78 * heightScale * PLAYER_HEIGHT_SCALE + player.pos.y,
      Math.max(0.036, rt!.bootTargetXYZ[off + 1])
    );
    _contactFootScratch.z = rt!.bootTargetXYZ[off + 2];
    const cosPelv = Math.cos(player.pelvisYaw);
    const sinPelv = Math.sin(player.pelvisYaw);
    const latOffset =
      (_contactFootScratch.x - player.pos.x) * -sinPelv +
      (_contactFootScratch.z - player.pos.z) * cosPelv;
    const useLeft = isRaisedFootActive
      ? rt!.raisedFootSide22[slot] < 0
      : latOffset < -0.025 || (Math.abs(latOffset) <= 0.025 && Math.sin(player.stridePhase) < 0);
    activeBootStrikeSide = useLeft ? -1 : 1;
    const fSign = activeBootStrikeSide;
    const isSoleTouch = !isRaisedFootActive && _contactFootScratch.y >= 0.042;
    const touchAnkleZ = isSoleTouch ? 0.16 : isRaisedFootActive ? 0.08 : -0.06;
    const touchToeZ = isSoleTouch ? 0.10 : 0.02;
    if (touchAnkleZ < 0) {
      _contactFootScratch.y += Math.sin(-touchAnkleZ) * 0.14 * heightScale * PLAYER_HEIGHT_SCALE;
    }
    const bIK = solveLegTwoBoneIKZeroGC(
      player,
      _contactFootScratch,
      useLeft,
      false,
      P.targetPelvisY,
      P.pelvisRx,
      (useLeft ? -0.135 : 0.135) * buildWidthScale,
      P.pelvisRy,
      P.pelvisRz,
      renderRootX,
      renderRootZ,
      renderPelvisYaw
    );
    const toBallLocalLat =
      (ballPos.x - _contactFootScratch.x) * -sinPelv +
      (ballPos.z - _contactFootScratch.z) * cosPelv;
    const touchAnkleY = isSoleTouch
      ? 0
      : clampUi10(-toBallLocalLat * 2.2, -0.44, 0.44);
    const touchHipY = bIK.hipY - fSign * Math.abs(touchAnkleY) * 0.35;
    blendLegJointPoseInPlace(
      useLeft ? P.leftLeg : P.rightLeg,
      bIK.hipX,
      touchHipY,
      bIK.hipZ,
      bIK.kneeZ,
      bIK.ankleX,
      touchAnkleY,
      touchAnkleZ,
      touchToeZ,
      bBlend
    );
  }

  let handledByCelebration = false;
  let hasActiveMicroSkill = false;
  if (ui10Rt) {
    handledByCelebration = applyCelebrationJointChoreoZeroGC(player, ui10Rt, elapsed, P);
    if (!handledByCelebration) {
      applyDefensiveJockeyJointPoseZeroGC(player, ui10Rt, moveFactor, P, rt);
      applyAerialShoulderDuelPoseZeroGC(player, ui10Rt, P);
      hasActiveMicroSkill = applyMicroSkillJointOverlayZeroGC(player, ui10Rt, P);
      computeDynamicDribbleFootworkZeroGC(player, ballPos, ballOwnerId, moveFactor, rt, P);
      applyCollisionPushAndRecoilPoseZeroGC(player, P, rt);
    }
  }

  const playerSizeScale = PLAYER_WIDTH_SCALE / 0.98;
  const hasPendingKickCoil =
    hasRt && slot >= 0 && rt!.pendingKickActive[slot] !== 0 && rt!.pendingKickTimer[slot] > 0.005;
  if (!handledByCelebration && player.animAction === PlayerAnimAction.NONE) {
    if (
      isControlled &&
      chargeIndicator.activeAction !== null &&
      chargeIndicator.power > 0.025 &&
      (ballOwnerId === player.id ||
        Math.hypot(ballPos.x - player.pos.x, ballPos.z - player.pos.z) < 2.2 * playerSizeScale)
    ) {
      applyBilateralPreKickCoilZeroGC(player, ballPos, chargeIndicator.power, P);
    } else if (hasPendingKickCoil) {
      const coil01 = clampUi10(0.42 + rt!.pendingKickPower[slot] * 0.48, 0.35, 0.90);
      applyBilateralPreKickCoilZeroGC(player, ballPos, coil01, P);
    } else if (
      player.pos.y > 0.06 &&
      player.jumpVelY > -1.2 &&
      ballPos.y > player.pos.y + 1.18 * PLAYER_HEIGHT_SCALE &&
      Math.hypot(ballPos.x - player.pos.x, ballPos.z - player.pos.z) < 2.1 * playerSizeScale
    ) {
      // Pre-header aerial chest & cervical arch coil while rising to meet an incoming cross/aerial ball
      const preHdr = clampUi10(player.pos.y * 2.4, 0.25, 0.85);
      P.waistRz += 0.16 * preHdr;
      P.chestRz += 0.24 * preHdr;
      P.neckRz += 0.18 * preHdr;
      P.headRz += 0.16 * preHdr;
      const hdrArmBlend = preHdr * 0.7;
      P.lShX += (-0.78 - P.lShX) * hdrArmBlend;
      P.rShX += (0.78 - P.rShX) * hdrArmBlend;
    }
  }

  if (!handledByCelebration && isSlidingNow) {
    // Authentic low-hip turf Slide Tackle Pose -> tucked athletic push-up get-up (no stiff backward-tilted board recovery)
    P.smoothRate = 34.0;
    const slideProgress =
      player.animAction === PlayerAnimAction.SLIDE_TACKLE && player.animTimer > 0 && player.animDuration > 0.05
        ? clampUi10(1.0 - player.animTimer / player.animDuration, 0, 1)
        : clampUi10(1.0 - player.slideTimer / 0.68, 0, 1);
    const slideIn = clampUi10(slideProgress / 0.14, 0, 1);
    const slideGetUp = clampUi10((slideProgress - 0.56) / 0.44, 0, 1);
    const slideEnv =
      slideProgress < 0.72
        ? slideIn
        : clampUi10(1.0 - (slideProgress - 0.72) / 0.28, 0, 1);
    const uprightTiltEnv = slideIn * Math.pow(1.0 - slideGetUp, 2.35);
    const heightEnv = slideIn * (1.0 - Math.pow(slideGetUp, 1.35));
    const getUpCrunch = slideGetUp > 0.01 ? Math.sin(slideGetUp * Math.PI) : 0;

    P.targetPelvisY = 0.985 * (1 - heightEnv) + 0.245 * heightEnv - 0.06 * getUpCrunch;
    P.pelvisRx = -0.20 * uprightTiltEnv;
    P.pelvisRy = 0.20 * uprightTiltEnv;
    P.pelvisRz = 1.08 * uprightTiltEnv - 0.08 * getUpCrunch;
    // Tuck chest forward while recovering to bring center-of-mass smoothly over planted knees/feet
    P.waistRz = -0.24 * uprightTiltEnv - 0.34 * getUpCrunch;
    P.chestRz = -0.22 * uprightTiltEnv - 0.26 * getUpCrunch;
    P.chestRy = -0.22 * uprightTiltEnv;
    P.neckRz = -0.26 * uprightTiltEnv + 0.12 * getUpCrunch;
    P.headRz = -0.24 * uprightTiltEnv + 0.10 * getUpCrunch;
    P.lShX = -0.44 * uprightTiltEnv - 0.14 * getUpCrunch;
    P.lShZ = 0.28 * uprightTiltEnv + 0.52 * getUpCrunch;
    P.lElbZ = 0.62 + 0.28 * getUpCrunch;
    P.rShX = 0.46 * uprightTiltEnv + 0.14 * getUpCrunch;
    P.rShZ = 0.64 * uprightTiltEnv + 0.46 * getUpCrunch;
    P.rElbZ = 0.56 + 0.30 * getUpCrunch;
    // Lead right leg sweeps parallel to turf ABOVE grass plane, trail leg tucks underneath hips during slide & get-up
    const legBlend = Math.max(uprightTiltEnv, getUpCrunch * 0.92);
    blendLegJointPoseInPlace(
      P.rightLeg,
      -0.08 * uprightTiltEnv,
      -0.14 * uprightTiltEnv,
      0.56 + 0.28 * getUpCrunch,
      -0.14 - 0.80 * getUpCrunch,
      0,
      0.14 * uprightTiltEnv,
      0.22 * uprightTiltEnv - 0.14 * getUpCrunch,
      0.08 * uprightTiltEnv,
      legBlend
    );
    blendLegJointPoseInPlace(
      P.leftLeg,
      0.32 * uprightTiltEnv,
      0.22 * uprightTiltEnv,
      0.28 + 0.44 * getUpCrunch,
      -1.36 + 0.44 * getUpCrunch,
      0,
      0,
      -0.10 + 0.14 * getUpCrunch,
      -0.04 + 0.08 * getUpCrunch,
      legBlend
    );
  } else if (!handledByCelebration && player.animAction !== PlayerAnimAction.NONE && player.animTimer > 0) {
    const progress = clampUi10(1.0 - player.animTimer / Math.max(0.05, player.animDuration), 0, 1);
    const handledBilateral = ui10Rt
      ? computeBilateralStrikePoseZeroGC(player, ui10Rt, progress, moveFactor, jumpH, P, rt)
      : false;

    // Precision Feet-to-Ball Contact IK Refinement: lock the striking boot cleanly onto the exact 3D outer surface
    // of the match ball right at frame-0 impact (progress = 0.00..0.16), then release smoothly into sweeping follow-through!
    const activeKickTech =
      hasRt && slot >= 0
        ? (rt!.kickTechnique22[slot] as KickTechnique)
        : KickTechnique.STANDARD_PASS;
    const contactStartP = 0.0;
    const contactPeakEndP =
      player.animAction === PlayerAnimAction.LIGHT_TACKLE || player.animAction === PlayerAnimAction.TRAP
        ? 0.26
        : activeKickTech === KickTechnique.BACKHEEL_FLICK
          ? 0.16
          : 0.22;
    const contactEndP =
      player.animAction === PlayerAnimAction.LIGHT_TACKLE || player.animAction === PlayerAnimAction.TRAP
        ? 0.52
        : activeKickTech === KickTechnique.BACKHEEL_FLICK
          ? 0.26
          : 0.40;
    if (
      handledBilateral &&
      useWorldFootIK &&
      progress >= contactStartP &&
      progress <= contactEndP &&
      (player.animAction === PlayerAnimAction.PASS_LOW ||
        player.animAction === PlayerAnimAction.PASS_LOB ||
        player.animAction === PlayerAnimAction.SHOOT ||
        player.animAction === PlayerAnimAction.VOLLEY ||
        player.animAction === PlayerAnimAction.TRAP ||
        player.animAction === PlayerAnimAction.LIGHT_TACKLE)
    ) {
      const visBallR = BALL_RADIUS * BALL_VISUAL_SCALE;
      const liveBallDistXZ = Math.hypot(ballPos.x - player.pos.x, ballPos.z - player.pos.z);
      const liveBallRelY = ballPos.y - player.pos.y;
      const isControlOrTackle =
        player.animAction === PlayerAnimAction.TRAP ||
        player.animAction === PlayerAnimAction.LIGHT_TACKLE ||
        ballOwnerId === player.id;
      const hasRecordedBoot =
        hasRt &&
        rt!.bootBlend[slot] > 0.05 &&
        Math.hypot(
          rt!.bootTargetXYZ[slot * 3] - player.pos.x,
          rt!.bootTargetXYZ[slot * 3 + 2] - player.pos.z
        ) <=
          1.15 * playerSizeScale;
      const useLiveBall =
        (isControlOrTackle || !hasRecordedBoot) &&
        liveBallDistXZ <= 1.05 * playerSizeScale &&
        liveBallRelY >= 0.0 &&
        liveBallRelY <= 0.74 * heightScale * PLAYER_HEIGHT_SCALE;
      if (useLiveBall || hasRecordedBoot) {
        const strikeSide = ui10Rt && ui10Rt.strikes.strikeFootSign22[slot] === -1 ? -1 : 1;
        const useLeftStrike = strikeSide < 0;
        activeBootStrikeSide = strikeSide;
        const kickTech = activeKickTech;
        const isBackheel = kickTech === KickTechnique.BACKHEEL_FLICK;
        const isOpenHipWrap = kickTech === KickTechnique.OPEN_HIP_WRAP;
        const isSidefoot =
          player.animAction === PlayerAnimAction.TRAP ||
          player.animAction === PlayerAnimAction.LIGHT_TACKLE ||
          isOpenHipWrap ||
          kickTech === KickTechnique.SIDEFOOT_PASS ||
          kickTech === KickTechnique.FIRST_TOUCH_PASS ||
          kickTech === KickTechnique.FINESSE_CURL;
        const isTrivela = kickTech === KickTechnique.OUTSIDE_TRIVELA;
        const isChip = kickTech === KickTechnique.LOFTED_CHIP;

        const targetStrikeLeg = useLeftStrike ? P.leftLeg : P.rightLeg;
        const surfaceAnkleZ = isBackheel
          ? -0.14
          : isChip
            ? 0.28
            : isOpenHipWrap
              ? 0.22
              : isSidefoot
                ? 0.20
                : isTrivela
                  ? -0.24
                  : -0.36;
        const surfaceToeZ = isBackheel ? -0.08 : isChip ? 0.22 : isSidefoot ? 0.10 : -0.14;
        // Compensate pointed-toe vertical drop so laces hit ball equator while cleat tip skims cleanly above grass!
        const pointedToeLiftComp =
          surfaceAnkleZ < 0
            ? Math.sin(Math.min(0.65, -surfaceAnkleZ - Math.min(0, surfaceToeZ) * 0.55)) *
              0.185 *
              heightScale *
              PLAYER_HEIGHT_SCALE
            : 0;

        if (useLiveBall) {
          const invD = 1.0 / Math.max(0.08, liveBallDistXZ);
          const dirToBallX = (ballPos.x - player.pos.x) * invD;
          const dirToBallZ = (ballPos.z - player.pos.z) * invD;
          const cleatSurfaceDepth =
            (isBackheel ? 0.048 : isSidefoot ? 0.056 : isTrivela ? 0.068 : isChip ? 0.076 : 0.074) * PLAYER_WIDTH_SCALE;
          const contactBack = Math.min(liveBallDistXZ * 0.72, visBallR + cleatSurfaceDepth);
          const archLatShift =
            (isSidefoot
              ? strikeSide * 0.038
              : isTrivela
                ? -strikeSide * 0.034
                : strikeSide * 0.010) * PLAYER_WIDTH_SCALE;
          const rawLiveAlt = Math.max(0, ballPos.y - BALL_RADIUS);
          const liveVisualBallY =
            ballPos.y + (visBallR - BALL_RADIUS) - 0.002 * Math.exp(-rawLiveAlt * 16.0);
          _contactFootScratch.x =
            ballPos.x - dirToBallX * contactBack + dirToBallZ * archLatShift;
          _contactFootScratch.y = clampUi10(
            (isChip ? Math.max(0.068, liveVisualBallY - visBallR * 0.64) : liveVisualBallY - visBallR * (isSidefoot || isBackheel ? 0.44 : 0.36)) +
              pointedToeLiftComp,
            0.068,
            0.68 * heightScale * PLAYER_HEIGHT_SCALE
          );
          _contactFootScratch.z =
            ballPos.z - dirToBallZ * contactBack - dirToBallX * archLatShift;
        } else {
          const off = slot * 3;
          _contactFootScratch.x = rt!.bootTargetXYZ[off];
          _contactFootScratch.y = clampUi10(
            rt!.bootTargetXYZ[off + 1] + pointedToeLiftComp,
            0.068,
            0.68 * heightScale * PLAYER_HEIGHT_SCALE
          );
          _contactFootScratch.z = rt!.bootTargetXYZ[off + 2];
        }
        const rampIn =
          progress < 0.05 ? 0.88 + 0.12 * (progress / 0.05) : 1.0;
        const rampOut =
          progress <= contactPeakEndP
            ? 1.0
            : 1.0 - smootherstepC2Local(contactPeakEndP, contactEndP, progress);
        const contactEnv = rampIn * rampOut;
        const contactLockW = contactEnv * (isBackheel ? 0.74 : 0.92);
        strikeContactRateBoost = contactEnv * 14.0;
        const strikeIK = solveLegTwoBoneIKZeroGC(
          player,
          _contactFootScratch,
          useLeftStrike,
          false,
          P.targetPelvisY,
          P.pelvisRx,
          (useLeftStrike ? -0.135 : 0.135) * buildWidthScale,
          P.pelvisRy,
          P.pelvisRz,
          renderRootX,
          renderRootZ,
          renderPelvisYaw
        );
        const surfaceHipY = isBackheel
          ? -strikeSide * 0.18
          : isOpenHipWrap
            ? -strikeSide * 0.76
            : isSidefoot
              ? -strikeSide * 0.58
              : isTrivela
                ? strikeSide * 0.42
                : targetStrikeLeg.hipY;
        const surfaceAnkleX = isOpenHipWrap
          ? strikeSide * 0.10
          : isSidefoot
            ? strikeSide * 0.09
            : isTrivela
              ? -strikeSide * 0.14
              : targetStrikeLeg.ankleX;
        const surfaceAnkleY = isBackheel
          ? 0
          : isOpenHipWrap
            ? strikeSide * 0.48
            : isSidefoot
              ? strikeSide * 0.44
              : isTrivela
                ? -strikeSide * 0.38
                : targetStrikeLeg.ankleY;
        blendLegJointPoseInPlace(
          targetStrikeLeg,
          strikeIK.hipX,
          surfaceHipY,
          strikeIK.hipZ,
          strikeIK.kneeZ,
          surfaceAnkleX,
          surfaceAnkleY,
          surfaceAnkleZ,
          surfaceToeZ,
          contactLockW
        );
      }
    }

    if (!handledBilateral) {
      if (isDivingGk) {
        P.smoothRate = 30.0;
        const variant = player.gkSaveVariant | 0;
        const diveSideWorld = player.diveDir || 1;
        const sideSign = diveSideWorld * Math.cos(player.pelvisYaw) >= 0 ? 1 : -1;
        // Phase envelope: explosive launch -> peak full stretch -> cushioned turf land
        const launchEnv = Math.sin(Math.min(1, progress * 1.75) * Math.PI * 0.5);
        const rawSettle = progress > 0.64 ? clampUi10((progress - 0.64) / 0.36, 0, 1) : 0;
        const settleFade = rawSettle * rawSettle * (3.0 - 2.0 * rawSettle);
        const beatenScale = player.gkDiveBeaten ? 0.62 : 1.0;
        const ext = launchEnv * (1.0 - settleFade * 0.92);
        const hNorm = clampUi10(player.diveHeight / (GOAL_HEIGHT * 0.90), 0.08, 1.0);
        const highBallSpin = clampUi10((hNorm - 0.55) / 0.45, 0, 1);

        // Coherent non-running base leg posture during dives (eliminates cycling feet mid-flight)
        P.leftLeg.hipX = 0; P.leftLeg.hipY = 0; P.leftLeg.hipZ = -0.14 * ext;
        P.leftLeg.kneeZ = -0.32 * ext; P.leftLeg.ankleX = 0; P.leftLeg.ankleY = 0; P.leftLeg.ankleZ = -0.18; P.leftLeg.toeZ = 0;
        P.rightLeg.hipX = 0; P.rightLeg.hipY = 0; P.rightLeg.hipZ = -0.14 * ext;
        P.rightLeg.kneeZ = -0.32 * ext; P.rightLeg.ankleX = 0; P.rightLeg.ankleY = 0; P.rightLeg.ankleZ = -0.18; P.rightLeg.toeZ = 0;

        if (player.gkDiveBeaten && variant === 19) {
          // Variant 19 (Beaten Wrong-Footed): false lean toward opposite corner, late twist & hopeless reach
          const stagger = Math.sin(Math.min(1, progress * 1.8) * Math.PI);
          P.targetPelvisY = 0.76 - 0.24 * stagger + jumpH * 0.45;
          P.pelvisRx = sideSign * 0.42 * ext - sideSign * 0.28 * (1 - progress);
          P.pelvisRz = 0.24 * stagger;
          P.waistRy = sideSign * 0.32 * ext;
          P.chestRy = sideSign * 0.44 * ext;
          P.chestRz = 0.16 * stagger;
          P.headRy = -sideSign * 0.62 * ext;
          P.headRz = 0.22 * highBallSpin;
          P.lShX = -0.35 * ext; P.rShX = 0.35 * ext;
          P.lShZ = (sideSign < 0 ? 1.85 : 0.65) * ext;
          P.rShZ = (sideSign > 0 ? 1.85 : 0.65) * ext;
          P.lElbZ = 0.58; P.rElbZ = 0.58;
          P.leftLeg.kneeZ = -0.74 * stagger;
          P.rightLeg.kneeZ = -0.62 * stagger;
        } else if (player.gkDiveBeaten) {
          // Can't-Save Beaten Dive: genuine late reach falling short of corner/rocket, neck turning to watch net
          const lateExt = ext * (highBallSpin > 0.35 ? 0.78 : 0.66);
          P.targetPelvisY = 0.46 + jumpH * 0.74 - (1 - hNorm) * 0.16 * lateExt;
          P.pelvisRx = sideSign * (0.86 + highBallSpin * 0.22) * lateExt;
          P.pelvisRz = 0.12 * lateExt;
          P.waistRz = 0.10 * highBallSpin * lateExt;
          P.chestRz = 0.16 * highBallSpin * lateExt;
          P.chestRy = sideSign * 0.22 * lateExt;
          P.headRy = -sideSign * 0.54 * launchEnv;
          P.headRz = 0.18 * highBallSpin;
          const leadZ = 2.15 * lateExt + 0.45 * highBallSpin;
          const trailZ = 0.72 * lateExt;
          P.lShX = sideSign < 0 ? -0.42 * lateExt : -0.18;
          P.rShX = sideSign > 0 ? 0.42 * lateExt : 0.18;
          P.lShZ = sideSign < 0 ? leadZ : trailZ;
          P.rShZ = sideSign > 0 ? leadZ : trailZ;
          P.lElbZ = 0.34; P.rElbZ = 0.34;
          P.lFingerCurl = 0.12; P.rFingerCurl = 0.12;
          P.leftLeg.kneeZ = -0.62 * lateExt;
          P.rightLeg.kneeZ = -0.44 * lateExt;
        } else if (variant === 8) {
          // Variant 8: Schmeichel 1v1 Star Spread (explosive X-block across goalmouth)
          P.targetPelvisY = 0.66 + jumpH * 0.72 - 0.12 * settleFade;
          P.pelvisRx = sideSign * 0.22 * ext;
          P.pelvisRz = 0.16 * ext;
          P.chestRz = -0.14 * ext;
          P.lShX = -1.24 * ext; P.rShX = 1.24 * ext;
          P.lShZ = 1.18 * ext; P.rShZ = 1.18 * ext;
          P.lElbZ = 0.12; P.rElbZ = 0.12;
          P.leftLeg.hipX = 0.78 * ext; P.leftLeg.hipZ = 0.24 * ext; P.leftLeg.kneeZ = -0.22;
          P.rightLeg.hipX = -0.78 * ext; P.rightLeg.hipZ = 0.24 * ext; P.rightLeg.kneeZ = -0.22;
        } else if (variant === 18) {
          // Variant 18: 1v1 K-Block Long-Barrier Kneel
          P.targetPelvisY = 0.42 - 0.08 * settleFade;
          P.pelvisRx = sideSign * 0.38 * ext;
          P.pelvisRz = 0.18 * ext;
          P.chestRz = -0.22 * ext;
          P.lShX = -0.82 * ext; P.rShX = 0.82 * ext;
          P.lShZ = 1.10 * ext; P.rShZ = 1.10 * ext;
          P.lElbZ = 0.32; P.rElbZ = 0.32;
          if (sideSign > 0) {
            P.rightLeg.hipX = -0.58 * ext; P.rightLeg.kneeZ = -1.42 * ext;
            P.leftLeg.hipX = 0.44 * ext; P.leftLeg.hipZ = 0.48 * ext; P.leftLeg.kneeZ = -0.38;
          } else {
            P.leftLeg.hipX = 0.58 * ext; P.leftLeg.kneeZ = -1.42 * ext;
            P.rightLeg.hipX = -0.44 * ext; P.rightLeg.hipZ = 0.48 * ext; P.rightLeg.kneeZ = -0.38;
          }
        } else if (variant === 3) {
          // Variant 3: Reflex Leg / Foot Kick-Save
          P.targetPelvisY = 0.74 - 0.16 * ext;
          P.pelvisRx = sideSign * 0.52 * ext;
          P.chestRz = -0.18 * ext;
          P.lShX = -0.68 * ext; P.rShX = 0.68 * ext;
          P.lShZ = 0.95 * ext; P.rShZ = 0.95 * ext;
          P.lElbZ = 0.36; P.rElbZ = 0.36;
          if (sideSign > 0) {
            P.rightLeg.hipX = -0.96 * ext; P.rightLeg.hipZ = 0.44 * ext; P.rightLeg.kneeZ = -0.10;
            P.leftLeg.kneeZ = -0.48 * ext;
          } else {
            P.leftLeg.hipX = 0.96 * ext; P.leftLeg.hipZ = 0.44 * ext; P.leftLeg.kneeZ = -0.10;
            P.rightLeg.kneeZ = -0.48 * ext;
          }
        } else if (variant === 9) {
          // Variant 9: Double-Fist Cannon Punch
          const punchOut = clampUi10(progress / 0.38, 0, 1);
          P.targetPelvisY = 0.78 + jumpH * 0.88;
          P.pelvisRx = sideSign * 0.68 * ext;
          P.chestRz = -0.22 * ext;
          P.lShZ = 2.48 * ext; P.rShZ = 2.48 * ext;
          P.lElbZ = 1.25 - 1.08 * punchOut; P.rElbZ = 1.25 - 1.08 * punchOut;
          P.lFingerCurl = 1.35; P.rFingerCurl = 1.35;
          P.leftLeg.kneeZ = -0.58 * ext; P.rightLeg.kneeZ = -0.44 * ext;
        } else if (variant === 12 || variant === 17) {
          // Variants 12 & 17: Crossbar Fingertip Tip-Over / Overhead Snatch
          P.targetPelvisY = 0.92 + jumpH * 0.96;
          P.pelvisRx = sideSign * (variant === 12 ? 0.42 : 0.18) * ext;
          P.waistRz = 0.14 * ext;
          P.chestRz = 0.24 * ext;
          P.headRz = 0.32 * ext;
          P.lShX = -0.18 * ext; P.rShX = 0.18 * ext;
          P.lShZ = 2.98 * ext; P.rShZ = 2.98 * ext;
          P.lElbZ = variant === 12 ? 0.08 : 0.26;
          P.rElbZ = variant === 12 ? 0.08 : 0.26;
          P.lWristZ = variant === 12 ? -0.38 * ext : 0.14;
          P.rWristZ = variant === 12 ? -0.38 * ext : 0.14;
          P.leftLeg.kneeZ = variant === 17 ? -0.52 * ext : -0.18;
          P.rightLeg.kneeZ = -0.22 * ext;
        } else if (variant === 10 || variant === 11 || variant === 14) {
          // Variants 10, 11, 14: Flying Top-Corner Lead-Hand / Back-Arch Crossover / Near-Post High Swat
          const isCrossover = variant === 11;
          P.targetPelvisY = 0.78 + jumpH * 0.95;
          P.pelvisRx = sideSign * 1.26 * ext;
          P.waistRz = (isCrossover ? 0.22 : 0.12) * ext;
          P.chestRz = (isCrossover ? 0.30 : 0.18) * ext;
          P.chestRy = (isCrossover ? sideSign * 0.38 : -sideSign * 0.18) * ext;
          P.headRy = -sideSign * 0.32 * ext;
          P.headRz = 0.24 * ext;
          if (isCrossover) {
            // Opposite top hand reaches over arched spine, bottom arm balances!
            P.lShX = sideSign > 0 ? -0.34 * ext : -0.18 * ext;
            P.rShX = sideSign < 0 ? 0.34 * ext : 0.18 * ext;
            P.lShZ = sideSign > 0 ? 2.96 * ext : 1.55 * ext;
            P.rShZ = sideSign < 0 ? 2.96 * ext : 1.55 * ext;
          } else {
            P.lShX = sideSign < 0 ? -0.26 * ext : 0.12;
            P.rShX = sideSign > 0 ? 0.26 * ext : -0.12;
            P.lShZ = sideSign < 0 ? 2.86 * ext : 0.95 * ext;
            P.rShZ = sideSign > 0 ? 2.86 * ext : 0.95 * ext;
          }
          P.lElbZ = 0.10; P.rElbZ = 0.10;
          P.leftLeg.hipX = -sideSign * 0.26 * ext;
          P.rightLeg.hipX = -sideSign * 0.18 * ext;
          P.leftLeg.kneeZ = sideSign > 0 ? -0.48 * ext : -0.18;
          P.rightLeg.kneeZ = sideSign < 0 ? -0.48 * ext : -0.18;
        } else if (variant === 0 || variant === 1 || variant === 2 || variant === 4 || variant === 15) {
          // Low Turf Collapse / One-Handed Turf Fingertip / Low Smother / Wrist Parry / Stooping Scoop
          const isCatchScoop = variant === 2 || variant === 15;
          P.targetPelvisY = 0.32 + jumpH * 0.55 - 0.06 * ext;
          P.pelvisRx = sideSign * (variant === 15 ? 0.42 : 1.44) * ext * beatenScale;
          P.waistRz = (isCatchScoop ? -0.26 : -0.06) * ext;
          P.chestRz = (isCatchScoop ? -0.34 : -0.08) * ext;
          P.chestRy = -sideSign * 0.18 * ext;
          P.headRy = -sideSign * 0.26 * ext;
          P.headRz = -0.14 * ext;
          if (variant === 1 || variant === 4) {
            // One-arm full low turf stretch toward bottom corner
            P.lShZ = sideSign < 0 ? 2.74 * ext : 0.72 * ext;
            P.rShZ = sideSign > 0 ? 2.74 * ext : 0.72 * ext;
            P.lElbZ = 0.12; P.rElbZ = 0.42;
          } else {
            P.lShZ = 2.38 * ext; P.rShZ = 2.38 * ext;
            P.lElbZ = isCatchScoop ? 0.72 : 0.28;
            P.rElbZ = isCatchScoop ? 0.72 : 0.28;
          }
          P.leftLeg.hipX = -sideSign * 0.32 * ext;
          P.rightLeg.hipX = -sideSign * 0.22 * ext;
          P.leftLeg.kneeZ = sideSign > 0 ? -0.42 * ext : -0.22;
          P.rightLeg.kneeZ = sideSign < 0 ? -0.42 * ext : -0.22;
        } else {
          // Mid-Height Saves (5: two-palm parry, 6: basket W-catch, 7: one-arm mid stretch, 13: high W-catch, 16: chest cradle)
          const isOneArmMid = variant === 7;
          const isCatch = variant === 6 || variant === 13 || variant === 16;
          P.targetPelvisY = 0.64 + jumpH * 0.88 - (1 - hNorm) * 0.14 * ext;
          P.pelvisRx = sideSign * (variant === 16 ? 0.26 : 1.32) * ext;
          P.chestRz = (isCatch ? -0.18 : 0.06) * ext;
          P.chestRy = (isOneArmMid ? -sideSign * 0.28 : 0) * ext;
          P.headRy = -sideSign * 0.24 * ext;
          if (isOneArmMid) {
            P.lShZ = sideSign < 0 ? 2.78 * ext : 0.54 * ext;
            P.rShZ = sideSign > 0 ? 2.78 * ext : 0.54 * ext;
            P.lElbZ = 0.10; P.rElbZ = 0.58;
          } else {
            P.lShX = -0.18 * ext; P.rShX = 0.18 * ext;
            P.lShZ = 2.58 * ext; P.rShZ = 2.58 * ext;
            P.lElbZ = isCatch ? 0.56 : 0.18;
            P.rElbZ = isCatch ? 0.56 : 0.18;
          }
          P.leftLeg.kneeZ = isCatch ? -0.62 * ext : -0.34 * ext;
          P.rightLeg.kneeZ = isCatch ? -0.58 * ext : -0.28 * ext;
        }
      } else if (player.animAction === PlayerAnimAction.HEADER) {
        // Authentic 2-Phase Explosive Athletic Header:
        // Phase 1 (0.00..0.18): Elastic thoracic arch-back & aerial knee-tuck coil
        // Phase 2 (0.18..0.60): Explosive forehead/neck/core snap through ball with arm-whip counter-torque
        // Phase 3 (0.60..1.00): Balanced aerial follow-through & cushioned landing recovery
        P.smoothRate = 48.0;
        const env = 1.0 - smootherstepC2Local(0.74, 1.0, progress);
        const archBack =
          progress < 0.20
            ? Math.sin((progress / 0.20) * Math.PI)
            : 0;
        const snapFwd =
          progress < 0.14
            ? (progress / 0.14) * 0.22
            : progress < 0.34
              ? 0.22 + 0.78 * smootherstepC2Local(0.14, 0.34, progress)
              : 1.0 - smootherstepC2Local(0.34, 0.86, progress);
        const contactEnv =
          progress <= 0.30
            ? smootherstepC2Local(0.06, 0.22, progress)
            : 1.0 - smootherstepC2Local(0.30, 0.62, progress);
        const aerialFactor = clampUi10(jumpH * 2.8, 0.20, 1.0);

        // Lock forehead aim directly onto recorded 3D impact coordinate (or live ball during head-cushion carry)
        let hdrTargetX = ballPos.x;
        let hdrTargetY = ballPos.y;
        let hdrTargetZ = ballPos.z;
        const hasRecordedHeader =
          hasRt &&
          rt!.bootBlend[slot] > 0.04 &&
          Math.hypot(
            rt!.bootTargetXYZ[slot * 3] - player.pos.x,
            rt!.bootTargetXYZ[slot * 3 + 2] - player.pos.z
          ) <=
            1.25 * playerSizeScale;
        if (ballOwnerId !== player.id && hasRecordedHeader) {
          const off = slot * 3;
          hdrTargetX = rt!.bootTargetXYZ[off];
          hdrTargetY = rt!.bootTargetXYZ[off + 1];
          hdrTargetZ = rt!.bootTargetXYZ[off + 2];
        }
        const toHdrX = hdrTargetX - player.pos.x;
        const toHdrZ = hdrTargetZ - player.pos.z;
        const toHdrDist = Math.hypot(toHdrX, toHdrZ);
        let aimYawLocal = 0;
        let aimPitchAdj = 0;
        let reachLeanFwd = 0;
        if (toHdrDist > 0.04 && toHdrDist < 1.95 * playerSizeScale) {
          const refYaw = player.pelvisYaw + (player.torsoYaw || 0) * 0.5;
          const cosP = Math.cos(refYaw);
          const sinP = Math.sin(refYaw);
          const localFwd = toHdrX * cosP + toHdrZ * sinP;
          const localLat = -toHdrX * sinP + toHdrZ * cosP;
          aimYawLocal = clampUi10(Math.atan2(localLat, Math.max(0.18, localFwd)), -0.88, 0.88);
          const foreheadNomY = player.pos.y + 1.74 * heightScale * PLAYER_HEIGHT_SCALE;
          const dyHdr = hdrTargetY - foreheadNomY;
          const visBallRHdr = BALL_RADIUS * BALL_VISUAL_SCALE;
          const desiredBrowReach = Math.max(0, localFwd - visBallRHdr);
          reachLeanFwd = clampUi10((desiredBrowReach - 0.16 * PLAYER_WIDTH_SCALE) * 0.72, -0.10, 0.30);
          aimPitchAdj = clampUi10(dyHdr * 1.05, -0.58, 0.46);
        }

        P.waistRy = -aimYawLocal * 0.28 * contactEnv;
        P.chestRy = -aimYawLocal * 0.38 * contactEnv;
        P.neckRy = -aimYawLocal * 0.36 * contactEnv;
        P.headRy = -aimYawLocal * 0.48 * contactEnv;

        P.waistRz += (0.28 * archBack - (0.34 + reachLeanFwd * 0.48) * snapFwd + aimPitchAdj * 0.28 * contactEnv) * env;
        P.chestRz += (0.38 * archBack - (0.46 + reachLeanFwd * 0.58) * snapFwd + aimPitchAdj * 0.36 * contactEnv) * env;
        P.neckRz += (0.28 * archBack - (0.50 + reachLeanFwd * 0.38) * snapFwd + aimPitchAdj * 0.44 * contactEnv) * env;
        P.headRz += (0.24 * archBack - (0.58 + reachLeanFwd * 0.28) * snapFwd + aimPitchAdj * 0.50 * contactEnv) * env;

        // Counter-torque arm whip: elbows flare wide on coil then drive forcefully backward-down through contact
        P.lShX = (-0.98 - 0.24 * archBack) * env;
        P.rShX = (0.98 + 0.24 * archBack) * env;
        P.lShZ = (0.62 * archBack - 0.72 * snapFwd) * env;
        P.rShZ = (0.62 * archBack - 0.72 * snapFwd) * env;
        P.lElbZ = 0.68 - 0.22 * snapFwd;
        P.rElbZ = 0.68 - 0.22 * snapFwd;

        // Aerial scissor/tuck leg mechanics during leap so mid-air headers look genuinely explosive and athletic
        if (jumpH > 0.08) {
          const coilTuck = archBack * aerialFactor;
          const driveExt = snapFwd * aerialFactor;
          const legW = env * 0.85;
          P.leftLeg.hipZ += (-0.34 * coilTuck + 0.42 * driveExt - P.leftLeg.hipZ) * legW;
          P.rightLeg.hipZ += (-0.46 * coilTuck + 0.24 * driveExt - P.rightLeg.hipZ) * legW;
          P.leftLeg.kneeZ += (-0.78 * coilTuck - 0.32 * driveExt - P.leftLeg.kneeZ) * legW;
          P.rightLeg.kneeZ += (-0.88 * coilTuck - 0.48 * driveExt - P.rightLeg.kneeZ) * legW;
        }
      } else if (player.animAction === PlayerAnimAction.GK_HOLD) {
        P.smoothRate = 28.0;
        if (player.role !== PlayerRole.GK) {
          // Authentic IFAB Law 15 Outfield Two-Handed Overhead Throw-In Hold Pose:
          // Both feet planted in balanced split-stance on touchline, arched thoracic spine,
          // both arms raised overhead with bent elbows & hands cradling the ball behind/above the head!
          const breathe = Math.sin(elapsed * 3.4 + player.index) * 0.025;
          P.targetPelvisY -= 0.032;
          P.waistRz = 0.16 + breathe;
          P.chestRz = 0.24 + breathe;
          P.neckRz = 0.10;
          P.headRz = 0.14;
          P.lClavX = -0.10;
          P.rClavX = 0.10;
          P.lShX = -0.16;
          P.rShX = 0.16;
          P.lShZ = 2.78 + breathe;
          P.rShZ = 2.78 + breathe;
          P.lElbZ = 0.88;
          P.rElbZ = 0.88;
          P.lWristZ = 0.18;
          P.rWristZ = 0.18;
          P.lFingerCurl = 0.34;
          P.rFingerCurl = 0.34;
          blendLegJointPoseInPlace(P.rightLeg, 0.08, 0, 0.20, -0.26, 0, 0, 0.10, 0.06, 0.88);
          blendLegJointPoseInPlace(P.leftLeg, -0.08, 0, -0.18, -0.20, 0, 0, -0.10, -0.08, 0.88);
        } else {
          // Goalkeeper Secure Two-Handed Chest Cradle Hold:
          // Upper arms tucked cleanly beside ribcage, forearms angled forward & wrapped inward
          // so both gloved palms cradle the ball flush at chest height (y ≈ 1.14 * scale) with zero gap!
          P.chestRz = 0.08;
          P.lClavX = 0.04;
          P.rClavX = -0.04;
          P.lShX = 0.16;
          P.rShX = -0.16;
          P.lShZ = 0.24;
          P.rShZ = 0.24;
          P.lElbY = -0.44;
          P.rElbY = 0.44;
          P.lElbZ = 1.18;
          P.rElbZ = 1.18;
          P.lWristZ = 0.12;
          P.rWristZ = 0.12;
          P.lFingerCurl = 0.46;
          P.rFingerCurl = 0.46;
        }
      } else if (player.animAction === PlayerAnimAction.GK_THROW) {
        P.smoothRate = 36.0;
        const env = 1.0 - smootherstepC2Local(0.76, 1.0, progress);
        if (player.role !== PlayerRole.GK) {
          // Authentic IFAB Law 15 Two-Handed Overhead Throw-In Whip & Follow-Through:
          // Cocked spinal arch -> explosive core/chest forward snap + bilateral overhead arm extension,
          // with both feet remaining grounded (trailing back toe dragging on turf)!
          const whip = smootherstepC2Local(0.06, 0.54, progress);
          const archToSnap = (1.0 - whip) * 0.24 - whip * 0.34;
          P.targetPelvisY -= (0.03 + 0.025 * whip) * env;
          P.waistRz = archToSnap * 0.75 * env;
          P.chestRz = archToSnap * 1.05 * env;
          P.neckRz = (0.08 - 0.24 * whip) * env;
          P.headRz = (0.12 - 0.22 * whip) * env;
          const armPitch = (2.86 * (1.0 - whip) + 1.56 * whip) * env;
          const elbBend = 0.94 * (1.0 - whip) + 0.16 * whip;
          P.lShX = -0.18 * env;
          P.rShX = 0.18 * env;
          P.lShZ = armPitch;
          P.rShZ = armPitch;
          P.lElbZ = P.lElbZ * (1 - env) + elbBend * env;
          P.rElbZ = P.rElbZ * (1 - env) + elbBend * env;
          P.lWristZ = -0.32 * whip * env;
          P.rWristZ = -0.32 * whip * env;
          P.lFingerCurl = 0.12;
          P.rFingerCurl = 0.12;
          blendLegJointPoseInPlace(
            P.rightLeg,
            0.08,
            0,
            0.22 + 0.10 * whip,
            -0.28 - 0.12 * whip,
            0,
            0,
            0.14,
            0.08,
            0.90 * env
          );
          blendLegJointPoseInPlace(
            P.leftLeg,
            -0.08,
            0,
            -0.20 - 0.14 * whip,
            -0.22 - 0.08 * whip,
            0,
            0,
            -0.16 - 0.12 * whip,
            -0.18 * whip,
            0.90 * env
          );
        } else {
          // Goalkeeper Overarm Javelin/Baseball Distribution Throw
          const whip = smootherstepC2Local(0.08, 0.56, progress);
          const rot = (-0.36 * (1.0 - whip) + 0.42 * whip) * env;
          P.waistRy = rot * 0.55;
          P.chestRy = rot;
          P.chestRz = (-0.22 * whip) * env;
          P.rShX = 0.28 * env;
          P.rShZ = (2.68 * (1.0 - whip) + 1.12 * whip) * env;
          P.rElbZ = (0.78 * (1.0 - whip) + 0.14 * whip) * env;
          P.lShX = -0.34 * env;
          P.lShZ = (1.15 * (1.0 - whip) + 0.22 * whip) * env;
          P.lElbZ = 0.74;
        }
      }
    }
  } else if (
    !handledByCelebration &&
    player.role === PlayerRole.GK &&
    player.animAction === PlayerAnimAction.NONE &&
    !player.isHoldingBall &&
    player.pos.y <= 0.08
  ) {
    // Athletic Goalkeeper Set-Position Crouch when ball enters danger range
    const distBallGk = Math.hypot(ballPos.x - player.pos.x, ballPos.z - player.pos.z);
    if (distBallGk < 32.0) {
      const ready01 = clampUi10((32.0 - distBallGk) / 14.0, 0.30, 1.0) * (1.0 - moveFactor * 0.24);
      if (ready01 > 0.08) {
        P.targetPelvisY -= 0.135 * ready01;
        P.waistRz -= 0.15 * ready01;
        P.chestRz -= 0.19 * ready01;
        P.headRz += 0.22 * ready01;
        P.lShX = P.lShX * (1 - ready01) + -0.32 * ready01;
        P.rShX = P.rShX * (1 - ready01) + 0.32 * ready01;
        P.lShZ = P.lShZ * (1 - ready01) + 0.72 * ready01;
        P.rShZ = P.rShZ * (1 - ready01) + 0.72 * ready01;
        P.lElbY = P.lElbY * (1 - ready01) + -0.26 * ready01;
        P.rElbY = P.rElbY * (1 - ready01) + 0.26 * ready01;
        P.lElbZ = Math.max(P.lElbZ, 1.18 * ready01);
        P.rElbZ = Math.max(P.rElbZ, 1.18 * ready01);
        P.lFingerCurl = P.lFingerCurl * (1 - ready01) + 0.14 * ready01;
        P.rFingerCurl = P.rFingerCurl * (1 - ready01) + 0.14 * ready01;
        P.leftLeg.hipX += 0.12 * ready01;
        P.leftLeg.hipZ += 0.34 * ready01;
        P.leftLeg.kneeZ -= 0.64 * ready01;
        P.leftLeg.ankleZ += 0.30 * ready01;
        P.rightLeg.hipX -= 0.12 * ready01;
        P.rightLeg.hipZ += 0.34 * ready01;
        P.rightLeg.kneeZ -= 0.64 * ready01;
        P.rightLeg.ankleZ += 0.30 * ready01;
      }
    }
  } else if (
    !handledByCelebration &&
    !player.isHoldingBall &&
    player.diveTimer <= 0 &&
    player.slideTimer <= 0 &&
    player.pushOffTimer <= 0.02 &&
    player.jostleImpulse <= 0.22 &&
    liveBallDist > 4.8 &&
    moveFactor >= 0.22 &&
    (player.callForBallTimer > 0 ||
      ((player.gestureType === BodyGestureType.POINT_RUN_IN_BEHIND ||
        player.gestureType === BodyGestureType.ASK_BALL_TO_FEET) &&
        player.gestureTimer > 0))
  ) {
    const callPhase01 =
      player.gestureDuration > 0.15 && player.gestureTimer > 0
        ? clampUi10(1.0 - player.gestureTimer / player.gestureDuration, 0, 1)
        : clampUi10(1.0 - player.callForBallTimer / 0.95, 0, 1);
    const callEnv = Math.sin(callPhase01 * Math.PI) * 0.78;
    const callWave = Math.sin(player.stridePhase * 1.4 + player.index * 1.3) * 0.05;
    const isPointBehind =
      player.gestureType === BodyGestureType.POINT_RUN_IN_BEHIND || moveFactor >= 0.68;
    const targetShZ = (isPointBehind ? 0.70 : 0.58) + callWave;
    const targetElbZ = isPointBehind ? 1.12 : 1.20;
    const useLeftArm =
      player.callForBallTimer > 0
        ? player.callArmSide < 0
        : player.gestureHandSide < 0;
    if (useLeftArm) {
      P.lClavX = P.lClavX * (1 - callEnv) + -0.08 * callEnv;
      P.lShX = P.lShX * (1 - callEnv) + -0.22 * callEnv;
      P.lShZ = P.lShZ * (1 - callEnv) + targetShZ * callEnv;
      P.lElbZ = P.lElbZ * (1 - callEnv) + targetElbZ * callEnv;
      P.lFingerCurl = P.lFingerCurl * (1 - callEnv) + 0.18 * callEnv;
    } else {
      P.rClavX = P.rClavX * (1 - callEnv) + 0.08 * callEnv;
      P.rShX = P.rShX * (1 - callEnv) + 0.22 * callEnv;
      P.rShZ = P.rShZ * (1 - callEnv) + targetShZ * callEnv;
      P.rElbZ = P.rElbZ * (1 - callEnv) + targetElbZ * callEnv;
      P.rFingerCurl = P.rFingerCurl * (1 - callEnv) + 0.18 * callEnv;
    }
  } else if (
    !handledByCelebration &&
    player.pushOffTimer <= 0.02 &&
    player.jostleImpulse <= 0.22 &&
    liveBallDist > 8.5 &&
    player.gestureType !== BodyGestureType.NONE &&
    player.gestureTimer > 0 &&
    moveFactor >= 0.18 &&
    moveFactor < 0.72
  ) {
    const gEnv = Math.sin(
      clampUi10(1.0 - player.gestureTimer / Math.max(0.15, player.gestureDuration), 0, 1) * Math.PI
    ) * 0.78;
    P.rShX = P.rShX * (1 - gEnv) + 0.22 * gEnv;
    P.rShZ = P.rShZ * (1 - gEnv) + 0.56 * gEnv;
    P.rElbZ = P.rElbZ * (1 - gEnv) + 1.18 * gEnv;
  }

  // Realistic Calibrated Raised-Foot Mid-Air Control / Hold-Down / Cut-Off Pose
  let raisedFootSideActive = 0;
  if (
    hasRt &&
    !handledByCelebration &&
    !isSlidingNow &&
    !isDivingGk &&
    player.pos.y <= 0.10 &&
    rt!.raisedFootTimer22[slot] > 0.008 &&
    player.animAction !== PlayerAnimAction.TRAP &&
    player.animAction !== PlayerAnimAction.SHOOT &&
    player.animAction !== PlayerAnimAction.VOLLEY &&
    player.animAction !== PlayerAnimAction.BICYCLE_KICK
  ) {
    const rfTimer = rt!.raisedFootTimer22[slot];
    const rfPhase = clampUi10(rfTimer / 0.34, 0, 1);
    const rfEnv = Math.sin(Math.min(1.0, rfPhase * 1.15) * Math.PI * 0.5) * clampUi10(rfPhase * 2.2, 0, 1);
    const rawH = clampUi10(rt!.raisedFootHeight22[slot], 0.21 * PLAYER_HEIGHT_SCALE, 0.78 * PLAYER_HEIGHT_SCALE);
    const liveBallDropH = ballOwnerId === player.id ? Math.min(rawH, Math.max(0.18 * PLAYER_HEIGHT_SCALE, ballPos.y - player.pos.y)) : rawH;
    const localH = liveBallDropH / PLAYER_HEIGHT_SCALE;
    const rfNorm = clampUi10((localH - 0.19) / 0.58, 0, 1);
    const rfSide = rt!.raisedFootSide22[slot] < 0 ? -1 : 1;
    raisedFootSideActive = rfSide;
    const raiseLeg = rfSide < 0 ? P.leftLeg : P.rightLeg;
    const standLeg = rfSide < 0 ? P.rightLeg : P.leftLeg;

    P.targetPelvisY -= (0.036 + rfNorm * 0.026) * rfEnv;
    P.pelvisRx += -rfSide * (0.10 + rfNorm * 0.12) * rfEnv;
    P.waistRx += -rfSide * (0.05 + rfNorm * 0.07) * rfEnv;
    P.chestRz -= 0.05 * rfEnv;
    P.headRz -= 0.16 * rfEnv;

    blendLegJointPoseInPlace(
      raiseLeg,
      -rfSide * (0.14 + rfNorm * 0.14),
      -rfSide * (0.42 + rfNorm * 0.14),
      0.48 + rfNorm * 0.78,
      -0.88 + rfNorm * 0.34,
      rfSide * 0.10,
      rfSide * 0.34,
      0.22 - (1.0 - rfPhase) * 0.26,
      0.12,
      rfEnv * (1.0 - moveFactor * 0.24)
    );
    blendLegJointPoseInPlace(
      standLeg,
      rfSide * 0.09,
      0,
      0.24,
      -0.42,
      0,
      0,
      0.16,
      0.10,
      rfEnv * (1.0 - moveFactor * 0.65)
    );
    if (rfSide > 0) {
      P.lShX = P.lShX * (1 - rfEnv * 0.72) + (-0.76) * (rfEnv * 0.72);
      P.lShZ = P.lShZ * (1 - rfEnv * 0.62) + 0.30 * (rfEnv * 0.62);
      P.rShX = P.rShX * (1 - rfEnv * 0.52) + 0.50 * (rfEnv * 0.52);
    } else {
      P.rShX = P.rShX * (1 - rfEnv * 0.72) + 0.76 * (rfEnv * 0.72);
      P.rShZ = P.rShZ * (1 - rfEnv * 0.62) + 0.30 * (rfEnv * 0.62);
      P.lShX = P.lShX * (1 - rfEnv * 0.52) + (-0.50) * (rfEnv * 0.52);
    }
  }

  // Proactive Aerial Control Anticipation Poses (Band 2 = Chest Hyperextension, Band 3 = Header Bow Preparation)
  if (
    hasRt &&
    !handledByCelebration &&
    !isSlidingNow &&
    !isDivingGk &&
    rt!.aerialPrepTimer22[slot] > 0.01 &&
    player.animAction === PlayerAnimAction.NONE
  ) {
    const prepBand = rt!.aerialPrepBand22[slot];
    const prepEnv = clampUi10(rt!.aerialPrepTimer22[slot] / 0.24, 0, 1);
    if (prepBand === 2) {
      // Band 2: Sternum chest hyperextension opening upward toward descending aerial ball
      P.targetPelvisY -= 0.032 * prepEnv;
      P.pelvisRz += 0.06 * prepEnv;
      P.waistRz += 0.18 * prepEnv;
      P.chestRz += 0.28 * prepEnv;
      P.neckRz -= 0.14 * prepEnv;
      P.headRz -= 0.20 * prepEnv;
      P.lShX = P.lShX * (1 - prepEnv * 0.65) + (-0.78) * (prepEnv * 0.65);
      P.rShX = P.rShX * (1 - prepEnv * 0.65) + 0.78 * (prepEnv * 0.65);
      P.lShZ = P.lShZ * (1 - prepEnv * 0.55) + (-0.20) * (prepEnv * 0.55);
      P.rShZ = P.rShZ * (1 - prepEnv * 0.55) + (-0.20) * (prepEnv * 0.55);
    } else if (prepBand === 3) {
      // Band 3: Header bow cocking (thoracic arch back + chin tucked + elbows poised for aerial jump/cushion)
      P.targetPelvisY -= (player.pos.y <= 0.04 ? 0.045 : 0.0) * prepEnv;
      P.waistRz += 0.14 * prepEnv;
      P.chestRz += 0.24 * prepEnv;
      P.neckRz += 0.16 * prepEnv;
      P.headRz -= 0.12 * prepEnv;
      P.lShX = P.lShX * (1 - prepEnv * 0.62) + (-0.82) * (prepEnv * 0.62);
      P.rShX = P.rShX * (1 - prepEnv * 0.62) + 0.82 * (prepEnv * 0.62);
      P.lElbZ = Math.max(P.lElbZ, 0.78 * prepEnv);
      P.rElbZ = Math.max(P.rElbZ, 0.78 * prepEnv);
    }
  }

  // High-Sensitivity Feet-Ball Touch Visual: smooth directional instep/outstep roll, ankle cushion & toe feather synchronized to live ball proximity & contact
  if (
    hasRt &&
    useWorldFootIK &&
    !handledByCelebration
  ) {
    const ballDx = ballPos.x - player.pos.x;
    const ballDz = ballPos.z - player.pos.z;
    const ballDistXZ = Math.hypot(ballDx, ballDz);
    const ownedTouchRange = 1.08 * playerSizeScale;
    const interceptTouchRange = 1.22 * playerSizeScale;
    const isNearOwned = ballOwnerId === player.id && ballDistXZ < ownedTouchRange;
    const isNearIntercept =
      ballOwnerId === null &&
      ballDistXZ < interceptTouchRange &&
      ballPos.y < 0.46 * heightScale * PLAYER_HEIGHT_SCALE;
    const rawPulse = rt!.touchSensitivityPulse22[slot];
    const prevTouchPulse = rig.root.userData.smoothTouchPulse ?? 0;
    const targetPulse = Math.max(
      rawPulse,
      isNearOwned
        ? clampUi10((ownedTouchRange - ballDistXZ) / (0.58 * playerSizeScale), 0, 0.64)
        : isNearIntercept
          ? clampUi10((interceptTouchRange - ballDistXZ) / (0.74 * playerSizeScale), 0, 0.38)
          : 0
    );
    const pulseRate = targetPulse > prevTouchPulse ? 34.0 : 18.0;
    const tp = clampUi10(
      prevTouchPulse + (targetPulse - prevTouchPulse) * (1.0 - Math.exp(-pulseRate * dt)),
      0,
      1
    );
    rig.root.userData.smoothTouchPulse = tp;
    if (tp > 0.012) {
      const bLat = -ballDx * Math.sin(player.pelvisYaw) + ballDz * Math.cos(player.pelvisYaw);
      const touchSide = activeBootStrikeSide !== 0 ? activeBootStrikeSide : (bLat < -0.02 * playerSizeScale ? -1 : 1);
      const touchLeg = touchSide < 0 ? P.leftLeg : P.rightLeg;
      const touchFootInStance = touchSide < 0 ? player.leftFootInStance : player.rightFootInStance;
      const stanceAtten = touchFootInStance && player.pos.y <= 0.08 && activeBootStrikeSide === 0 ? 0.34 : 1.0;
      const insideLatThresh = 0.11 * playerSizeScale;
      const insideSign = (touchSide > 0 ? bLat < insideLatThresh : bLat > -insideLatThresh) ? 1 : -1;
      const effTp = tp * stanceAtten;
      touchLeg.ankleX = clampUi10(touchLeg.ankleX + touchSide * insideSign * 0.26 * effTp, -0.50, 0.50);
      touchLeg.ankleY = clampUi10(touchLeg.ankleY + touchSide * insideSign * 0.36 * effTp, -0.62, 0.62);
      touchLeg.ankleZ = clampUi10(touchLeg.ankleZ + (insideSign > 0 ? 0.18 : -0.10) * effTp, -0.54, 0.48);
      touchLeg.toeZ = clampUi10(touchLeg.toeZ + (insideSign > 0 ? 0.24 : 0.16) * effTp, -0.34, 0.44);
      if (!touchFootInStance || player.pos.y > 0.08) {
        touchLeg.hipZ = clampUi10(touchLeg.hipZ + 0.08 * effTp, -0.95, 1.35);
        touchLeg.kneeZ = clampUi10(touchLeg.kneeZ - 0.11 * effTp, -1.58, 0);
      }
    }
  }

  if (ui10Rt && useWorldFootIK && P.plantFootPinnedSide !== 0) {
    solveStandingPlantFootAnchorIKZeroGC(
      player,
      ui10Rt,
      buildWidthScale,
      P,
      renderRootX,
      renderRootZ,
      renderPelvisYaw
    );
  }

  // Physiological grounded lateral bank & arm-abduction guard (prevents stacked ~40° sideways leaning or T-pose wing spreads)
  const isAcrobaticAirAction =
    isSlidingNow ||
    isDivingGk ||
    player.animAction === PlayerAnimAction.BICYCLE_KICK ||
    player.animAction === PlayerAnimAction.VOLLEY;
  if (useWorldFootIK && !handledByCelebration && !isAcrobaticAirAction) {
    P.pelvisRx = clampUi10(P.pelvisRx, -0.28, 0.28);
    const totalLatBank = Math.abs(P.pelvisRx) + Math.abs(P.waistRx) + Math.abs(P.chestRx);
    if (totalLatBank > 0.44) {
      const bankScale = 0.44 / totalLatBank;
      P.pelvisRx *= bankScale;
      P.waistRx *= bankScale;
      P.chestRx *= bankScale;
    }
    const isCoveringArmActive =
      hasRt && rt!.armCoverMode22[slot] !== ArmCoverMode.NONE && rt!.armCoverIntensity22[slot] > 0.06;
    const isKickingArmAction =
      (player.animTimer > 0 &&
        (player.animAction === PlayerAnimAction.SHOOT ||
          player.animAction === PlayerAnimAction.PASS_LOW ||
          player.animAction === PlayerAnimAction.PASS_LOB ||
          player.animAction === PlayerAnimAction.GK_PUNT ||
          player.animAction === PlayerAnimAction.VOLLEY ||
          player.animAction === PlayerAnimAction.BICYCLE_KICK)) ||
      player.kickTimer > 0.02;
    const maxArmAbd = isKickingArmAction ? 0.84 : isCoveringArmActive ? 0.76 : 0.56;
    P.lShX = clampUi10(P.lShX, -maxArmAbd, 0.24);
    P.rShX = clampUi10(P.rShX, -0.24, maxArmAbd);
    const isThrowingArmAction =
      player.animAction === PlayerAnimAction.GK_THROW ||
      player.animAction === PlayerAnimAction.GK_PUNT ||
      (player.isHoldingBall && player.role !== PlayerRole.GK);
    if (!isThrowingArmAction) {
      const minPhysElb = isKickingArmAction ? 0.30 : isCoveringArmActive ? 0.34 + moveFactor * 0.16 : 0.44 + moveFactor * 0.26;
      P.lElbZ = Math.max(P.lElbZ, minPhysElb);
      P.rElbZ = Math.max(P.rElbZ, minPhysElb);
    }
  }

  const rawIkAlpha = useWorldFootIK ? 1.0 : 0.0;
  const prevIkAlpha = rig.root.userData.smoothWorldIkAlpha ?? rawIkAlpha;
  const ikAlpha = prevIkAlpha + (rawIkAlpha - prevIkAlpha) * (1.0 - Math.exp(-18.0 * dt));
  rig.root.userData.smoothWorldIkAlpha = ikAlpha;

  // Smoothly blend transition damping rate so shifting between run, sharp cut, trap, and strike has zero abrupt joint pops
  const prevSmoothRate = rig.root.userData.blendSmoothRate ?? P.smoothRate;
  const blendedSmoothRate = prevSmoothRate + (P.smoothRate - prevSmoothRate) * (1.0 - Math.exp(-20.0 * dt));
  rig.root.userData.blendSmoothRate = blendedSmoothRate;

  const spineRate = Math.min(blendedSmoothRate + 2.0, 21.0);
  const pelvisRotRate = spineRate + (Math.max(spineRate, 26.0) - spineRate) * ikAlpha;
  const armRate = Math.min(blendedSmoothRate, 19.0);
  const legRate = Math.min(blendedSmoothRate + 4.0, 27.0);
  // Instant stance commitment rate so a landing foot never lags behind a dropping pelvis
  const rawLStance = player.leftFootInStance && raisedFootSideActive !== -1 ? 1.0 : 0.0;
  const rawRStance = player.rightFootInStance && raisedFootSideActive !== 1 ? 1.0 : 0.0;
  const smoothLStance =
    rawLStance > 0.5
      ? 1.0
      : (rig.root.userData.smoothLStance ?? rawLStance) * Math.exp(-22.0 * dt);
  const smoothRStance =
    rawRStance > 0.5
      ? 1.0
      : (rig.root.userData.smoothRStance ?? rawRStance) * Math.exp(-22.0 * dt);
  rig.root.userData.smoothLStance = smoothLStance;
  rig.root.userData.smoothRStance = smoothRStance;
  // Match pelvis and stance leg tracking speeds cleanly so stance cleats stay LOCKED flush onto turf y=0 (never sink underground!)
  const pelvisYRate = 28.0 + 12.0 * ikAlpha;
  P.targetPelvisY = Math.max(useWorldFootIK ? 0.78 : 0.28, P.targetPelvisY);
  rig.pelvisGroup.position.y += (P.targetPelvisY - rig.pelvisGroup.position.y) * (1.0 - Math.exp(-pelvisYRate * dt));

  dampEuler(rig.pelvisGroup.rotation, P.pelvisRx, P.pelvisRy, P.pelvisRz, pelvisRotRate, dt);

  const leftStrikeBoost = activeBootStrikeSide === -1 ? Math.max(strikeContactRateBoost, smoothBoot * 14.0) : 0;
  const rightStrikeBoost = activeBootStrikeSide === 1 ? Math.max(strikeContactRateBoost, smoothBoot * 14.0) : 0;
  const leftLegRate = Math.min(
    38.0,
    legRate + leftStrikeBoost + (Math.max(legRate, 36.0) - legRate) * ikAlpha * smoothLStance
  );
  const rightLegRate = Math.min(
    38.0,
    legRate + rightStrikeBoost + (Math.max(legRate, 36.0) - legRate) * ikAlpha * smoothRStance
  );

  // Final grounded stance-leg IK reconciliation against ACTUAL rendered root & pelvisGroup position/rotation
  // using damped weights (reconcileLW / reconcileRW) so action <-> locomotion boundaries have ZERO 1-frame joint cliffs!
  if (
    useWorldFootIK &&
    !handledByCelebration &&
    !hasActiveMicroSkill
  ) {
    const actualPelvY = rig.pelvisGroup.position.y;
    const actualPelvRx = rig.pelvisGroup.rotation.x;
    const actualPelvRy = rig.pelvisGroup.rotation.y;
    const actualPelvRz = rig.pelvisGroup.rotation.z;
    const isAnimActive = player.animAction !== PlayerAnimAction.NONE && player.animTimer > 0;
    const pinnedPlantSideNow = P.plantFootPinnedSide as number;
    const targetRecL =
      (!isAnimActive && player.leftFootInStance && raisedFootSideActive !== -1 && !(smoothBoot > 0.20 && activeBootStrikeSide === -1)) ||
      (isAnimActive && pinnedPlantSideNow === -1 && activeBootStrikeSide !== -1)
        ? 1.0
        : 0.0;
    const targetRecR =
      (!isAnimActive && player.rightFootInStance && raisedFootSideActive !== 1 && !(smoothBoot > 0.20 && activeBootStrikeSide === 1)) ||
      (isAnimActive && pinnedPlantSideNow === 1 && activeBootStrikeSide !== 1)
        ? 1.0
        : 0.0;
    const recK = 1.0 - Math.exp(-20.0 * dt);
    const prevRecL = (rig.root.userData.reconcileLW as number | undefined) ?? targetRecL;
    const prevRecR = (rig.root.userData.reconcileRW as number | undefined) ?? targetRecR;
    const recLW = prevRecL + (targetRecL - prevRecL) * recK;
    const recRW = prevRecR + (targetRecR - prevRecR) * recK;
    rig.root.userData.reconcileLW = recLW;
    rig.root.userData.reconcileRW = recRW;

    if (recLW > 0.01) {
      const hasPinnedL =
        isAnimActive &&
        pinnedPlantSideNow === -1 &&
        ui10Rt &&
        slot >= 0 &&
        Math.hypot(
          ui10Rt.strikes.plantFootWorldXZ44[slot * 2] - renderRootX,
          ui10Rt.strikes.plantFootWorldXZ44[slot * 2 + 1] - renderRootZ
        ) < 0.86;
      if (hasPinnedL && ui10Rt) {
        _contactFootScratch.x = ui10Rt.strikes.plantFootWorldXZ44[slot * 2];
        _contactFootScratch.y = 0;
        _contactFootScratch.z = ui10Rt.strikes.plantFootWorldXZ44[slot * 2 + 1];
      }
      const ikLStance = solveLegTwoBoneIKZeroGC(
        player,
        hasPinnedL ? _contactFootScratch : player.leftFootWorldPos,
        true,
        true,
        actualPelvY,
        actualPelvRx,
        -0.135 * buildWidthScale,
        actualPelvRy,
        actualPelvRz,
        renderRootX,
        renderRootZ,
        renderPelvisYaw
      );
      blendLegJointPoseInPlace(
        P.leftLeg,
        ikLStance.hipX,
        ikLStance.hipY,
        ikLStance.hipZ,
        ikLStance.kneeZ,
        clampUi10(ikLStance.ankleX + (isAnimActive ? P.plantAnkleRollRad : 0), -0.42, 0.42),
        ikLStance.ankleY,
        ikLStance.ankleZ,
        ikLStance.toeZ,
        recLW
      );
    }
    if (recRW > 0.01) {
      const hasPinnedR =
        isAnimActive &&
        pinnedPlantSideNow === 1 &&
        ui10Rt &&
        slot >= 0 &&
        Math.hypot(
          ui10Rt.strikes.plantFootWorldXZ44[slot * 2] - renderRootX,
          ui10Rt.strikes.plantFootWorldXZ44[slot * 2 + 1] - renderRootZ
        ) < 0.86;
      if (hasPinnedR && ui10Rt) {
        _contactFootScratch.x = ui10Rt.strikes.plantFootWorldXZ44[slot * 2];
        _contactFootScratch.y = 0;
        _contactFootScratch.z = ui10Rt.strikes.plantFootWorldXZ44[slot * 2 + 1];
      }
      const ikRStance = solveLegTwoBoneIKZeroGC(
        player,
        hasPinnedR ? _contactFootScratch : player.rightFootWorldPos,
        false,
        true,
        actualPelvY,
        actualPelvRx,
        0.135 * buildWidthScale,
        actualPelvRy,
        actualPelvRz,
        renderRootX,
        renderRootZ,
        renderPelvisYaw
      );
      blendLegJointPoseInPlace(
        P.rightLeg,
        ikRStance.hipX,
        ikRStance.hipY,
        ikRStance.hipZ,
        ikRStance.kneeZ,
        clampUi10(ikRStance.ankleX + (isAnimActive ? P.plantAnkleRollRad : 0), -0.42, 0.42),
        ikRStance.ankleY,
        ikRStance.ankleZ,
        ikRStance.toeZ,
        recRW
      );
    }
  }

  // ==========================================================================
  // 6 SMOOTH SECONDARY WHOLE-BODY MOTION LAYERS (ZERO-GC SPRING & WAVE COUPLING)
  // ==========================================================================
  const ud = rig.root.userData;
  const safeDt = Math.min(0.05, Math.max(0.001, dt));

  // Layer 1: Ground-Reaction Footstrike Impact Spring & Lateral Stance Weight-Transfer
  const prevLSt = Boolean(ud.prevLeftStance);
  const prevRSt = Boolean(ud.prevRightStance);
  const leftLanded = !prevLSt && player.leftFootInStance && useWorldFootIK;
  const rightLanded = !prevRSt && player.rightFootInStance && useWorldFootIK;
  ud.prevLeftStance = player.leftFootInStance;
  ud.prevRightStance = player.rightFootInStance;

  let impactY = (ud.impactSpringY as number) || 0;
  let impactVelY = (ud.impactSpringVelY as number) || 0;
  let weightZ = (ud.weightShiftZ as number) || 0;
  let weightVelZ = (ud.weightShiftVelZ as number) || 0;
  const strikeEnergy = clampUi10(0.30 + speed / 10.5 + sprintLaunch01 * 0.35, 0.25, 1.15);
  if (leftLanded) {
    impactVelY -= 0.32 * strikeEnergy;
    weightVelZ -= 0.28 * strikeEnergy;
  }
  if (rightLanded) {
    impactVelY -= 0.32 * strikeEnergy;
    weightVelZ += 0.28 * strikeEnergy;
  }
  // 4D Ball-Contact Whole-Body Kinetic Recoil Impulse on discrete touches & powerful strikes
  const curTouchPulse = hasRt && slot >= 0 ? rt!.touchSensitivityPulse22[slot] : 0;
  const prevTouchPulse = (ud.prevTouchPulse as number) || 0;
  if (curTouchPulse > prevTouchPulse + 0.25) {
    const recoilMag = curTouchPulse * (player.kickTimer > 0.05 ? 0.38 : 0.20);
    impactVelY -= recoilMag * 0.55;
    if (activeBootStrikeSide !== 0) {
      weightVelZ -= activeBootStrikeSide * recoilMag * 0.48;
    }
  }
  ud.prevTouchPulse = curTouchPulse;
  const targetWeightZ =
    !useWorldFootIK
      ? 0
      : player.leftFootInStance && !player.rightFootInStance
        ? -(0.015 + sprintLaunch01 * 0.015)
        : player.rightFootInStance && !player.leftFootInStance
          ? 0.015 + sprintLaunch01 * 0.015
          : Math.sin(elapsed * 1.15 + player.index * 1.7) * 0.008 * (1 - moveFactor);
  const impactAcc = -210.0 * impactY - 25.0 * impactVelY;
  impactVelY += impactAcc * safeDt;
  impactY = clampUi10(impactY + impactVelY * safeDt, -0.020, 0.015);
  const weightAcc = 165.0 * (targetWeightZ - weightZ) - 22.0 * weightVelZ;
  weightVelZ += weightAcc * safeDt;
  weightZ = clampUi10(weightZ + weightVelZ * safeDt, -0.040, 0.040);
  ud.impactSpringY = impactY;
  ud.impactSpringVelY = impactVelY;
  ud.weightShiftZ = weightZ;
  ud.weightShiftVelZ = weightVelZ;

  // Layer 2: Dual-Harmonic Diaphragmatic & Clavicular Breathing + Alert Ready Micro-Poise
  const fatigue01 = clampUi10(1.0 - (player.stamina ?? 100) / 100, 0, 1);
  const breathFreq = 1.65 + effMoveFactor * 1.85 + fatigue01 * 1.45 + sprintLaunch01 * 0.9;
  const breathPhase = (((ud.breathPhase as number) ?? player.index * 1.13) + safeDt * breathFreq) % (Math.PI * 2);
  ud.breathPhase = breathPhase;
  const breathSin = Math.sin(breathPhase) * 0.82 + Math.sin(breathPhase * 2.0 - 0.55) * 0.18;
  const diaphragmPhase = Math.sin(breathPhase - 0.38);
  const breathAmp = 0.012 + fatigue01 * 0.013 + effMoveFactor * 0.009;
  const idleCalm = clampUi10(1.0 - effMoveFactor * 1.4, 0, 1);
  const idleSway = Math.sin(elapsed * 1.15 + player.index * 1.7) * idleCalm;
  const idleScanMicro = Math.sin(elapsed * 0.85 + player.index * 2.3) * 0.022 * idleCalm;

  // Layer 3: Phase-Lagged Multi-Segment Spine S-Curve Traveling Wave
  const spineWave1 =
    ((ud.spineWave1 as number) ?? P.pelvisRy) +
    (P.pelvisRy - ((ud.spineWave1 as number) ?? P.pelvisRy)) * (1.0 - Math.exp(-16.0 * safeDt));
  const spineWave2 =
    ((ud.spineWave2 as number) ?? spineWave1) +
    (spineWave1 - ((ud.spineWave2 as number) ?? spineWave1)) * (1.0 - Math.exp(-13.5 * safeDt));
  ud.spineWave1 = spineWave1;
  ud.spineWave2 = spineWave2;
  const spineLagDelta = clampUi10(P.pelvisRy - spineWave2, -0.18, 0.18);

  // Layer 4: Arm & Leg Swing Velocities for Organic Wrist, Finger, Calf & Shorts Follow-Through
  const prevLShZ = (ud.prevLShZ as number) ?? P.lShZ;
  const prevRShZ = (ud.prevRShZ as number) ?? P.rShZ;
  const rawLArmVel = clampUi10((P.lShZ - prevLShZ) / safeDt, -10, 10);
  const rawRArmVel = clampUi10((P.rShZ - prevRShZ) / safeDt, -10, 10);
  const lArmVel = ((ud.lArmVel as number) ?? 0) + (rawLArmVel - ((ud.lArmVel as number) ?? 0)) * (1.0 - Math.exp(-15.0 * safeDt));
  const rArmVel = ((ud.rArmVel as number) ?? 0) + (rawRArmVel - ((ud.rArmVel as number) ?? 0)) * (1.0 - Math.exp(-15.0 * safeDt));
  ud.prevLShZ = P.lShZ;
  ud.prevRShZ = P.rShZ;
  ud.lArmVel = lArmVel;
  ud.rArmVel = rArmVel;

  const prevLHipZ = (ud.prevLHipZ as number) ?? P.leftLeg.hipZ;
  const prevRHipZ = (ud.prevRHipZ as number) ?? P.rightLeg.hipZ;
  const rawLLegVel = clampUi10((P.leftLeg.hipZ - prevLHipZ) / safeDt, -12, 12);
  const rawRLegVel = clampUi10((P.rightLeg.hipZ - prevRHipZ) / safeDt, -12, 12);
  const lLegVel = ((ud.lLegVel as number) ?? 0) + (rawLLegVel - ((ud.lLegVel as number) ?? 0)) * (1.0 - Math.exp(-16.0 * safeDt));
  const rLegVel = ((ud.rLegVel as number) ?? 0) + (rawRLegVel - ((ud.rLegVel as number) ?? 0)) * (1.0 - Math.exp(-16.0 * safeDt));
  ud.prevLHipZ = P.leftLeg.hipZ;
  ud.prevRHipZ = P.rightLeg.hipZ;
  ud.lLegVel = lLegVel;
  ud.rLegVel = rLegVel;

  // Apply Multi-Segment Spine Chain (distributing waist & chest cleanly across lumbar/thoracic/yoke + cervical/head segments)
  const lowerSpineRx = P.waistRx * 0.42 + weightZ * 1.35 + idleSway * 0.024;
  const lowerSpineRy = P.waistRy * 0.36 - spineLagDelta * 0.24;
  const lowerSpineRz = P.waistRz * 0.44 + impactY * 1.4 - sprintLaunch01 * 0.035 + diaphragmPhase * 0.004 * idleCalm;

  const waistSegRx = P.waistRx * 0.58 - weightZ * 0.50;
  const waistSegRy = P.waistRy * 0.64 + spineLagDelta * 0.12;
  const waistSegRz = P.waistRz * 0.56 + impactY * 1.0;

  const midSpineRx = P.chestRx * 0.46 - idleSway * 0.018;
  const midSpineRy = P.chestRy * 0.46 + spineLagDelta * 0.30;
  const midSpineRz = P.chestRz * 0.48 + breathSin * 0.011 - sprintLaunch01 * 0.028;

  const chestSegRx = P.chestRx * 0.54;
  const chestSegRy = P.chestRy * 0.54 + spineLagDelta * 0.20;
  const chestSegRz = P.chestRz * 0.52 + breathSin * 0.016;

  rig.pelvisVisualPivot.position.set(
    -Math.max(0, smoothFwdAccel) * 0.008,
    0,
    weightZ * 0.48
  );
  dampEuler(rig.pelvisVisualPivot.rotation, weightZ * 0.74, -spineLagDelta * 0.15, 0, spineRate, dt);

  const spineShiftRate = 1.0 - Math.exp(-18.0 * safeDt);
  const targetSpineX = clampUi10(smoothFwdAccel * 0.010 - sprintLaunch01 * 0.012, -0.020, 0.018);
  const targetSpineY = 0.02 + impactY * 0.45;
  const targetSpineZ = weightZ * 0.55;
  rig.lowerSpinePivot.position.x += (targetSpineX - rig.lowerSpinePivot.position.x) * spineShiftRate;
  rig.lowerSpinePivot.position.y += (targetSpineY - rig.lowerSpinePivot.position.y) * spineShiftRate;
  rig.lowerSpinePivot.position.z += (targetSpineZ - rig.lowerSpinePivot.position.z) * spineShiftRate;

  dampEuler(rig.lowerSpinePivot.rotation, lowerSpineRx, lowerSpineRy, lowerSpineRz, spineRate, dt);
  dampEuler(rig.waistPivot.rotation, waistSegRx, waistSegRy, waistSegRz, spineRate, dt);
  dampEuler(rig.midSpinePivot.rotation, midSpineRx, midSpineRy, midSpineRz, spineRate, dt);
  dampEuler(rig.chestPivot.rotation, chestSegRx, chestSegRy, chestSegRz, spineRate, dt);

  if (
    useWorldFootIK &&
    !handledByCelebration &&
    !isAcrobaticAirAction &&
    player.pos.y <= 0.085 &&
    player.slideTimer <= 0 &&
    player.diveTimer <= 0 &&
    (player.animAction === PlayerAnimAction.NONE || player.animTimer <= 0)
  ) {
    const curPitchZ =
      rig.pelvisGroup.rotation.z +
      rig.lowerSpinePivot.rotation.z +
      rig.waistPivot.rotation.z +
      rig.midSpinePivot.rotation.z +
      rig.chestPivot.rotation.z;
    if (curPitchZ > 0.115) {
      const trimZ = (curPitchZ - 0.115) * 0.25;
      rig.lowerSpinePivot.rotation.z -= trimZ;
      rig.waistPivot.rotation.z -= trimZ;
      rig.midSpinePivot.rotation.z -= trimZ;
      rig.chestPivot.rotation.z -= trimZ;
    }
    if (
      speed < 2.3 &&
      Math.abs(player.turnRate) < 1.55 &&
      player.stumbleTimer <= 0 &&
      player.jostleImpulse <= 0.1 &&
      player.pushOffTimer <= 0 &&
      player.shielding <= 0.1
    ) {
      const curBankX =
        rig.pelvisGroup.rotation.x +
        rig.lowerSpinePivot.rotation.x +
        rig.waistPivot.rotation.x +
        rig.midSpinePivot.rotation.x +
        rig.chestPivot.rotation.x;
      if (Math.abs(curBankX) > 0.215) {
        const s = 0.215 / Math.abs(curBankX);
        rig.pelvisGroup.rotation.x *= s;
        rig.lowerSpinePivot.rotation.x *= s;
        rig.waistPivot.rotation.x *= s;
        rig.midSpinePivot.rotation.x *= s;
        rig.chestPivot.rotation.x *= s;
      }
    }
  }

  const waistExpand = 1.0 + diaphragmPhase * breathAmp * 0.45;
  rig.waistPivot.scale.set(waistExpand, 1.0, waistExpand);
  const ribExpandX = 1.0 + breathSin * breathAmp * 1.15;
  const ribExpandZ = 1.0 + breathSin * breathAmp * 0.86;
  rig.chestPivot.scale.set(ribExpandX, 1.0, ribExpandZ);

  const trapShrugY = 0.346 + Math.max(0, breathSin) * (0.0045 + fatigue01 * 0.0045) + sprintLaunch01 * 0.007 + player.shielding * 0.007;
  rig.upperTorsoPivot.position.y += (trapShrugY - rig.upperTorsoPivot.position.y) * spineShiftRate;
  dampEuler(
    rig.upperTorsoPivot.rotation,
    -P.chestRx * 0.22,
    (P.rShZ - P.lShZ) * 0.052,
    -sprintLaunch01 * 0.04 - impactY * 0.65,
    spineRate,
    dt
  );

  // Vestibulo-Ocular Horizon Stabilization + Sternocleidomastoid Head-Turn Tilt across Lower Neck -> Upper Neck -> Head
  const totalBodyBankX = P.pelvisRx + P.waistRx + P.chestRx;
  const scmHeadTiltX = clampUi10(smoothHeadYaw * 0.045, -0.06, 0.06);
  const neckCounterRollX = clampUi10(-totalBodyBankX * 0.36 + scmHeadTiltX * 0.4, -0.24, 0.24);
  const headCounterRollX = clampUi10(-totalBodyBankX * 0.42 - turnVisual * 0.04 + scmHeadTiltX, -0.28, 0.28);
  const neckRate = 19.5 + sprintLaunch01 * 4.5;
  dampEuler(rig.neckPivot.rotation, neckCounterRollX * 0.55, P.neckRy * 0.54 + idleScanMicro * 0.35, P.neckRz * 0.58 - impactY * 0.85, neckRate, dt);
  dampEuler(rig.upperNeckPivot.rotation, neckCounterRollX * 0.45, P.neckRy * 0.46 + idleScanMicro * 0.50, P.neckRz * 0.42 + sprintLaunch01 * 0.055, neckRate, dt);
  dampEuler(rig.headPivot.rotation, headCounterRollX, P.headRy + idleScanMicro * 0.65, P.headRz - impactY * 0.65, neckRate + 2.0, dt);

  // Articulated Scapula + Clavicle + Shoulder + Elbow (pure sagittal Z-hinge plane!) + Forearm Pronation + Hand + Fingers/Thumb!
  const lScapProtractX = clampUi10(P.lShZ * 0.014, -0.020, 0.024);
  const rScapProtractX = clampUi10(P.rShZ * 0.014, -0.020, 0.024);
  const lScapElevY = 0.328 + Math.max(0, P.lShZ) * 0.009 + Math.max(0, breathSin) * (0.0045 + fatigue01 * 0.003) * (0.4 + 0.6 * idleCalm);
  const rScapElevY = 0.328 + Math.max(0, P.rShZ) * 0.009 + Math.max(0, breathSin) * (0.0045 + fatigue01 * 0.003) * (0.4 + 0.6 * idleCalm);
  const scapK = 1.0 - Math.exp(-armRate * safeDt);
  rig.leftArm.scapulaPivot.position.x += (lScapProtractX - rig.leftArm.scapulaPivot.position.x) * scapK;
  rig.leftArm.scapulaPivot.position.y += (lScapElevY - rig.leftArm.scapulaPivot.position.y) * scapK;
  rig.rightArm.scapulaPivot.position.x += (rScapProtractX - rig.rightArm.scapulaPivot.position.x) * scapK;
  rig.rightArm.scapulaPivot.position.y += (rScapElevY - rig.rightArm.scapulaPivot.position.y) * scapK;
  dampEuler(rig.leftArm.scapulaPivot.rotation, -Math.max(0, -P.lShZ) * 0.03, -P.lShZ * 0.06, 0, armRate, dt);
  dampEuler(rig.rightArm.scapulaPivot.rotation, Math.max(0, -P.rShZ) * 0.03, P.rShZ * 0.06, 0, armRate, dt);

  const clavTwistCoupling = clampUi10(chestSegRy * 0.14, -0.055, 0.055);
  dampEuler(rig.leftArm.claviclePivot.rotation, -P.lClavX - Math.max(0, breathSin) * 0.018, P.lClavY + clavTwistCoupling, 0, armRate, dt);
  dampEuler(rig.rightArm.claviclePivot.rotation, -P.rClavX + Math.max(0, breathSin) * 0.018, P.rClavY + clavTwistCoupling, 0, armRate, dt);
  dampEuler(rig.leftArm.shoulderPivot.rotation, -P.lShX, P.lShY, P.lShZ, armRate, dt);
  dampEuler(rig.rightArm.shoulderPivot.rotation, -P.rShX, P.rShY, P.rShZ, armRate, dt);

  // Keep upperArmRollPivot Y-rotation at 0 during normal running so elbowPivot.rotation.z stays pure sagittal;
  // apply subtle anatomically clamped humeral twist ONLY on an active covering/shielding arm so the forearm aims accurately at the rival!
  const coverActiveNow =
    hasRt && rt!.armCoverMode22[slot] !== ArmCoverMode.NONE && rt!.armCoverIntensity22[slot] > 0.06;
  const coverSideNow = coverActiveNow ? rt!.armCoverSide22[slot] : 0;
  const lHumeralRollY =
    coverActiveNow && coverSideNow <= 0 ? clampUi10(P.lShY * 0.48, -0.34, 0.34) : 0;
  const rHumeralRollY =
    coverActiveNow && coverSideNow >= 0 ? clampUi10(P.rShY * 0.48, -0.34, 0.34) : 0;
  dampEuler(rig.leftArm.upperArmRollPivot.rotation, 0, lHumeralRollY, 0, armRate, dt);
  dampEuler(rig.rightArm.upperArmRollPivot.rotation, 0, rHumeralRollY, 0, armRate, dt);

  dampEuler(rig.leftArm.elbowPivot.rotation, 0, P.lElbY, P.lElbZ, armRate, dt);
  dampEuler(rig.rightArm.elbowPivot.rotation, 0, P.rElbY, P.rElbZ, armRate, dt);

  // Subtle forearm pronation/supination BELOW elbowPivot (does not disturb elbow hinge plane)
  const lPronateY = clampUi10(0.06 + Math.max(0, P.lShZ) * 0.16 - Math.max(0, -P.lShZ) * 0.09 + lArmVel * 0.008, -0.20, 0.24);
  const rPronateY = clampUi10(-0.06 - Math.max(0, P.rShZ) * 0.16 + Math.max(0, -P.rShZ) * 0.09 - rArmVel * 0.008, -0.24, 0.20);
  dampEuler(rig.leftArm.forearmRollPivot.rotation, 0, lPronateY, 0, armRate, dt);
  dampEuler(rig.rightArm.forearmRollPivot.rotation, 0, rPronateY, 0, armRate, dt);

  dampEuler(rig.leftArm.wristPivot.rotation, -P.lWristX, 0, P.lWristZ, armRate, dt);
  dampEuler(rig.rightArm.wristPivot.rotation, -P.rWristX, 0, P.rWristZ, armRate, dt);

  const lHandWhipZ = clampUi10(-lArmVel * 0.012, -0.12, 0.12);
  const rHandWhipZ = clampUi10(-rArmVel * 0.012, -0.12, 0.12);
  const lHandUlnarX = clampUi10(lArmVel * 0.006, -0.06, 0.06);
  const rHandUlnarX = clampUi10(-rArmVel * 0.006, -0.06, 0.06);
  dampEuler(rig.leftArm.handPivot.rotation, lHandUlnarX, 0, lHandWhipZ, armRate + 4.0, dt);
  dampEuler(rig.rightArm.handPivot.rotation, rHandUlnarX, 0, rHandWhipZ, armRate + 4.0, dt);

  const idleFingerWaveL = Math.sin(elapsed * 2.05 + player.index) * 0.065 * idleCalm - lArmVel * 0.008;
  const idleFingerWaveR = Math.sin(elapsed * 2.05 + player.index + 1.4) * 0.065 * idleCalm - rArmVel * 0.008;
  dampEuler(rig.leftArm.fingersPivot.rotation, 0, 0, clampUi10(P.lFingerCurl + idleFingerWaveL, 0.05, 1.42), armRate + 2.0, dt);
  dampEuler(rig.rightArm.fingersPivot.rotation, 0, 0, clampUi10(P.rFingerCurl + idleFingerWaveR, 0.05, 1.42), armRate + 2.0, dt);
  dampEuler(rig.leftArm.thumbPivot.rotation, 0.12 + sprintLaunch01 * 0.14, 0, clampUi10(P.lFingerCurl * 0.52 + idleFingerWaveL * 0.4, 0.02, 0.85), armRate + 2.0, dt);
  dampEuler(rig.rightArm.thumbPivot.rotation, -0.12 - sprintLaunch01 * 0.14, 0, clampUi10(P.rFingerCurl * 0.52 + idleFingerWaveR * 0.4, 0.02, 0.85), armRate + 2.0, dt);

  const lInStanceClear = player.leftFootInStance && raisedFootSideActive !== -1 && !(smoothBoot > 0.20 && activeBootStrikeSide === -1);
  const rInStanceClear = player.rightFootInStance && raisedFootSideActive !== 1 && !(smoothBoot > 0.20 && activeBootStrikeSide === 1);
  // rig.root.position.y is ALWAYS 0 (jumpH is already added to pelvisGroup.position.y), so turf plane in root-local space is ALWAYS y = 0!
  const isSlideOrDive = isSlidingNow || isDivingGk;
  const minLocalFloorOffset = 0;

  // Enforce strict FK cleat ground-clearance against actual rendered pelvisGroup across ALL grounded & airborne/landing actions!
  if (!isSlideOrDive) {
    const pY = rig.pelvisGroup.position.y;
    const pRx = rig.pelvisGroup.rotation.x;
    const pRy = rig.pelvisGroup.rotation.y;
    const pRz = rig.pelvisGroup.rotation.z;
    const defL = enforceGroundedFootClearanceZeroGC(
      pY,
      pRx,
      pRy,
      pRz,
      -0.135 * buildWidthScale,
      P.leftLeg,
      lInStanceClear && player.pos.y <= 0.02,
      minLocalFloorOffset
    );
    const defR = enforceGroundedFootClearanceZeroGC(
      pY,
      pRx,
      pRy,
      pRz,
      0.135 * buildWidthScale,
      P.rightLeg,
      rInStanceClear && player.pos.y <= 0.02,
      minLocalFloorOffset
    );
    const preDef = Math.max(defL, defR);
    if (preDef > 0) {
      P.targetPelvisY += preDef;
      rig.pelvisGroup.position.y += preDef;
    }
  }

  // Articulated Legs: Exact IK hip/knee (pure sagittal Z-hinge matching evaluateMinCleatRootYZeroGC 1-to-1!) /ankle/toe + calf pump & 2D shorts drag
  const lCalfPumpZ = clampUi10(-Math.min(0, P.leftLeg.ankleZ) * 0.14 - lLegVel * 0.005, -0.05, 0.09);
  const rCalfPumpZ = clampUi10(-Math.min(0, P.rightLeg.ankleZ) * 0.14 - rLegVel * 0.005, -0.05, 0.09);
  const lCalfFlexScale = 1.0 + clampUi10(-P.leftLeg.ankleZ * 0.06 + (lInStanceClear ? 0.018 * strikeEnergy : 0), 0, 0.045);
  const rCalfFlexScale = 1.0 + clampUi10(-P.rightLeg.ankleZ * 0.06 + (rInStanceClear ? 0.018 * strikeEnergy : 0), 0, 0.045);
  rig.leftLeg.calfVisualPivot.scale.set(lCalfFlexScale, 1.0, lCalfFlexScale);
  rig.rightLeg.calfVisualPivot.scale.set(rCalfFlexScale, 1.0, rCalfFlexScale);

  const shortsFlutterL = Math.sin(elapsed * (11.5 + speed * 1.4) + player.index) * 0.016 * effMoveFactor;
  const shortsFlutterR = Math.cos(elapsed * (11.5 + speed * 1.4) + player.index * 1.3) * 0.016 * effMoveFactor;
  const lShortsPitchZ = clampUi10(-P.leftLeg.hipZ * 0.085 - lLegVel * 0.011 + shortsFlutterL, -0.18, 0.18);
  const rShortsPitchZ = clampUi10(-P.rightLeg.hipZ * 0.085 - rLegVel * 0.011 + shortsFlutterR, -0.18, 0.18);
  const lShortsRollX = clampUi10(-turnVisual * 0.045 - P.leftLeg.hipX * 0.12, -0.12, 0.12);
  const rShortsRollX = clampUi10(-turnVisual * 0.045 - P.rightLeg.hipX * 0.12, -0.12, 0.12);

  dampEuler(rig.leftLeg.hipPivot.rotation, P.leftLeg.hipX, P.leftLeg.hipY, P.leftLeg.hipZ, leftLegRate, dt);
  dampEuler(rig.leftLeg.shortsVisualPivot.rotation, lShortsRollX, 0, lShortsPitchZ, leftLegRate * 0.72, dt);
  dampEuler(rig.leftLeg.kneePivot.rotation, 0, 0, P.leftLeg.kneeZ, leftLegRate, dt);
  dampEuler(rig.leftLeg.calfVisualPivot.rotation, 0, 0, lCalfPumpZ, leftLegRate * 0.8, dt);
  dampEuler(rig.leftLeg.anklePivot.rotation, P.leftLeg.ankleX, P.leftLeg.ankleY, P.leftLeg.ankleZ, leftLegRate, dt);
  rig.leftLeg.heelVisualPivot.rotation.set(0, 0, 0);
  dampEuler(rig.leftLeg.toePivot.rotation, 0, 0, P.leftLeg.toeZ, leftLegRate, dt);

  dampEuler(rig.rightLeg.hipPivot.rotation, P.rightLeg.hipX, P.rightLeg.hipY, P.rightLeg.hipZ, rightLegRate, dt);
  dampEuler(rig.rightLeg.shortsVisualPivot.rotation, rShortsRollX, 0, rShortsPitchZ, rightLegRate * 0.72, dt);
  dampEuler(rig.rightLeg.kneePivot.rotation, 0, 0, P.rightLeg.kneeZ, rightLegRate, dt);
  dampEuler(rig.rightLeg.calfVisualPivot.rotation, 0, 0, rCalfPumpZ, rightLegRate * 0.8, dt);
  dampEuler(rig.rightLeg.anklePivot.rotation, P.rightLeg.ankleX, P.rightLeg.ankleY, P.rightLeg.ankleZ, rightLegRate, dt);
  rig.rightLeg.heelVisualPivot.rotation.set(0, 0, 0);
  dampEuler(rig.rightLeg.toePivot.rotation, 0, 0, P.rightLeg.toeZ, rightLegRate, dt);

  // Universal post-damp rendered cleat ground-clearance invariant: guarantees actual rendered boots/studs NEVER sink into grass
  // (including grounded running, sharp cuts, kicks, jump landings, slide tackles, and GK dives!)
  enforceRenderedRigFootClearanceZeroGC(
    rig,
    buildWidthScale,
    lInStanceClear && player.pos.y <= 0.02,
    rInStanceClear && player.pos.y <= 0.02,
    minLocalFloorOffset,
    isSlideOrDive
  );
}
