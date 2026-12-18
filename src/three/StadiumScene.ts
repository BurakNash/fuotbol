import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  BALL_RADIUS,
  BALL_VISUAL_SCALE,
  FIXED_DT,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PITCH_LENGTH,
  PITCH_WIDTH,
} from '../game/constants';
import {
  CameraPreset,
  MatchEngineState,
  MatchPhase,
  TeamSide,
  TurfSurfacePreset,
} from '../game/types';
import { getOrCreateCollisionRuntime } from '../game/collisionTypes';
import { getReadOnlyRealismRuntime, VfxKind } from '../game/realismRuntime';
import { createGrassPitch, GrassPitchHandle } from './GrassShader';
import {
  createPlayerRig,
  getSharedContactShadowTexture,
  PlayerRig,
  stepUi10Phase1ADynamicsZeroGC,
  updatePlayerRig,
} from './PlayerMesh';
import { createPostFXPipeline, PostFXHandle } from './PostFXPipeline';
import { KineticPitchVfxPool, MultiEmitterVfxPool } from './VfxEmitters';
import { getOrCreateUi10RuntimeSoA } from '../upgrades/ui10/designerCore';
import {
  createProMatchBallMaterialsPBR,
  updateMatchBallSpinShaderUniforms,
} from '../upgrades/ui10/02A_Phase1B_AthletePbr_And_MatchBallPbr';
import {
  AnimatedGrandstandHandle,
  createAnimatedGrandstandMaterial,
  createDynamicLedPerimeterController,
  DynamicLedPerimeterController,
} from '../upgrades/ui10/02B_Phase1B_TurfScuffs_GrassShader_Led_And_Index';
import {
  AerodynamicBallRibbonVfx,
  DiegeticPassAndAerialReticles,
} from '../upgrades/ui10/03B_Phase2A_BallRibbon_And_DiegeticReticles';
import {
  createStadiumAtmosphericFloodlights,
  createViscoelasticGoalAssembly,
  stepBroadcastPostFXStateZeroGC,
} from '../upgrades/ui10/03C_Phase2A_CatenaryGoalNet_Floodlights_And_BroadcastPostFx';

export function isWebGLAvailable(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export function detectSoftwareGl(): boolean {
  if (typeof document === 'undefined') return true;
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function createStadiumArchitecture(maxAniso: number, isSoftwareGl = false): {
  group: THREE.Group;
  flags: THREE.Mesh[];
  flagPivots: THREE.Group[];
  ledCtrl: DynamicLedPerimeterController;
  grandstandCtrl: AnimatedGrandstandHandle;
  dispose: () => void;
} {
  const group = new THREE.Group();

  const outerGroundGeo = new THREE.PlaneGeometry(PITCH_LENGTH + 140, PITCH_WIDTH + 120);
  const outerGroundMat = new THREE.MeshStandardMaterial({
    color: 0x22521c,
    roughness: 0.92,
    metalness: 0.02,
    polygonOffset: true,
    polygonOffsetFactor: 4,
    polygonOffsetUnits: 4,
  });
  const outerGround = new THREE.Mesh(outerGroundGeo, outerGroundMat);
  outerGround.rotation.x = -Math.PI / 2;
  outerGround.position.y = -0.22;
  group.add(outerGround);

  const ledCtrl = createDynamicLedPerimeterController(maxAniso);
  const boardBackMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.7,
    metalness: 0.4,
  });

  const longBoardGeo = new THREE.BoxGeometry(PITCH_LENGTH + 10.4, 1.0, 0.26);
  for (const zSign of [-1, 1]) {
    const board = new THREE.Mesh(longBoardGeo, [
      boardBackMat,
      boardBackMat,
      boardBackMat,
      boardBackMat,
      ledCtrl.material,
      ledCtrl.material,
    ]);
    board.position.set(0, 0.5, zSign * (PITCH_HALF_W + 4.2));
    group.add(board);
  }

  const endBoardGeo = new THREE.BoxGeometry(0.26, 1.0, PITCH_WIDTH + 8.14);
  for (const xSign of [-1, 1]) {
    const endBoard = new THREE.Mesh(endBoardGeo, [
      ledCtrl.material,
      ledCtrl.material,
      boardBackMat,
      boardBackMat,
      boardBackMat,
      boardBackMat,
    ]);
    endBoard.position.set(xSign * (PITCH_HALF_L + 5.2), 0.5, 0);
    group.add(endBoard);
  }

  const grandstandCtrl = createAnimatedGrandstandMaterial(maxAniso, isSoftwareGl);
  const fasciaMat = new THREE.MeshStandardMaterial({
    color: 0x14b8a6,
    roughness: 0.35,
    metalness: 0.45,
  });

  const longStandGeos = [0, 1, 2].map(
    (tier) => new THREE.BoxGeometry(PITCH_LENGTH + 20 + tier * 6, 1.8 + tier * 1.4, 4.5)
  );
  const fasciaGeo = new THREE.BoxGeometry(PITCH_LENGTH + 18, 0.35, 0.4);
  for (const zSign of [-1, 1]) {
    for (let tier = 0; tier < 3; tier++) {
      const stand = new THREE.Mesh(longStandGeos[tier], grandstandCtrl.material);
      stand.position.set(
        0,
        (1.8 + tier * 1.4) / 2 - 0.02,
        zSign * (PITCH_HALF_W + 9.5 + tier * 4.4)
      );
      group.add(stand);
    }
    const fascia = new THREE.Mesh(fasciaGeo, fasciaMat);
    fascia.position.set(0, 1.85, zSign * (PITCH_HALF_W + 7.2));
    group.add(fascia);
  }

  const endStandGeos = [0, 1, 2].map(
    (tier) => new THREE.BoxGeometry(4.5, 1.8 + tier * 1.4, PITCH_WIDTH + 14 + tier * 6)
  );
  for (const xSign of [-1, 1]) {
    for (let tier = 0; tier < 3; tier++) {
      const endStand = new THREE.Mesh(endStandGeos[tier], grandstandCtrl.material);
      endStand.position.set(
        xSign * (PITCH_HALF_L + 10.5 + tier * 4.4),
        (1.8 + tier * 1.4) / 2 - 0.02,
        0
      );
      group.add(endStand);
    }
  }

  const flags: THREE.Mesh[] = [];
  const flagPivots: THREE.Group[] = [];
  const poleGeo = new THREE.CylinderGeometry(0.022, 0.022, 1.55, 8);
  const poleMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3 });
  const flagGeo = new THREE.PlaneGeometry(0.46, 0.30, 4, 2);
  flagGeo.translate(0.23, 0, 0);
  const homeFlagMat = new THREE.MeshStandardMaterial({
    color: 0x10b981,
    roughness: 0.6,
    side: THREE.DoubleSide,
  });
  const awayFlagMat = new THREE.MeshStandardMaterial({
    color: 0xfb7185,
    roughness: 0.6,
    side: THREE.DoubleSide,
  });

  const flagCorners = [
    [PITCH_HALF_L, PITCH_HALF_W, awayFlagMat],
    [PITCH_HALF_L, -PITCH_HALF_W, awayFlagMat],
    [-PITCH_HALF_L, PITCH_HALF_W, homeFlagMat],
    [-PITCH_HALF_L, -PITCH_HALF_W, homeFlagMat],
  ] as const;

  for (const [fx, fz, fMat] of flagCorners) {
    const pivot = new THREE.Group();
    pivot.position.set(fx, 0, fz);

    const pole = new THREE.Mesh(poleGeo, poleMat);
    pole.position.set(0, 0.775, 0);
    pivot.add(pole);

    const flag = new THREE.Mesh(flagGeo, fMat);
    flag.position.set(0, 1.38, 0);
    pivot.add(flag);

    group.add(pivot);
    flagPivots.push(pivot);
    flags.push(flag);
  }

  return {
    group,
    flags,
    flagPivots,
    ledCtrl,
    grandstandCtrl,
    dispose() {
      outerGroundGeo.dispose();
      outerGroundMat.dispose();
      longBoardGeo.dispose();
      endBoardGeo.dispose();
      boardBackMat.dispose();
      fasciaGeo.dispose();
      fasciaMat.dispose();
      for (const g of longStandGeos) g.dispose();
      for (const g of endStandGeos) g.dispose();
      poleGeo.dispose();
      poleMat.dispose();
      flagGeo.dispose();
      homeFlagMat.dispose();
      awayFlagMat.dispose();
      ledCtrl.dispose();
      grandstandCtrl.dispose();
    },
  };
}

export interface StadiumSceneController {
  renderStep: (
    engineState: MatchEngineState,
    appMode: 'title' | 'loading' | 'playing' | 'paused' | 'gameover',
    cameraPreset: CameraPreset,
    aimAngleWorld: number | null,
    dt: number,
    elapsed: number,
    isReplayMode?: boolean
  ) => void;
  warmupPlayersBatch: (
    engineState: MatchEngineState,
    startIndex: number,
    endIndex: number
  ) => void;
  compileSceneShaders: () => void;
  triggerKickJuice: (x: number, y: number, z: number, heavy: boolean) => void;
  triggerGoalJuice: (side: TeamSide) => void;
  resetMatchVisuals: () => void;
  isSoftwareGl: boolean;
  renderer: THREE.WebGLRenderer;
  dispose: () => void;
}

const _camTargetPos = new THREE.Vector3();
const _camLookTarget = new THREE.Vector3();
const _focusTarget = new THREE.Vector3();
const _desiredCamOffset = new THREE.Vector3();
const _desiredLookOffset = new THREE.Vector3();

/** Broadcast & Hybrid-TopDown gameplay camera zoom-out multiplier (+15% wider field visibility without changing entity sizes) */
export const CAMERA_ZOOM_OUT_MULT = 1.15;

const _upVec = new THREE.Vector3(0, 1, 0);
const _impactNorm = new THREE.Vector3(0, 1, 0);
const _deformQuat = new THREE.Quaternion();
const _invDeformQuat = new THREE.Quaternion();
const _spinQuat = new THREE.Quaternion();
const _prevBallQuat = new THREE.Quaternion();

function smoothDampVec3(
  current: THREE.Vector3,
  target: THREE.Vector3,
  velocity: THREE.Vector3,
  smoothTime: number,
  maxSpeed: number,
  dt: number
): void {
  const safeTime = Math.max(0.001, smoothTime);
  const omega = 2.0 / safeTime;
  const x = omega * dt;
  const exp = 1.0 / (1.0 + x + 0.48 * x * x + 0.235 * x * x * x);

  let changeX = current.x - target.x;
  let changeY = current.y - target.y;
  let changeZ = current.z - target.z;

  const maxChange = maxSpeed * safeTime;
  const changeLen = Math.hypot(changeX, changeY, changeZ);
  if (changeLen > maxChange && changeLen > 0.0001) {
    const scale = maxChange / changeLen;
    changeX *= scale;
    changeY *= scale;
    changeZ *= scale;
  }

  const tempTargetX = current.x - changeX;
  const tempTargetY = current.y - changeY;
  const tempTargetZ = current.z - changeZ;

  const tempX = (velocity.x + omega * changeX) * dt;
  const tempY = (velocity.y + omega * changeY) * dt;
  const tempZ = (velocity.z + omega * changeZ) * dt;

  velocity.x = (velocity.x - omega * tempX) * exp;
  velocity.y = (velocity.y - omega * tempY) * exp;
  velocity.z = (velocity.z - omega * tempZ) * exp;

  current.x = tempTargetX + (changeX + tempX) * exp;
  current.y = tempTargetY + (changeY + tempY) * exp;
  current.z = tempTargetZ + (changeZ + tempZ) * exp;
}

export interface StadiumSceneOptions {
  onContextLost?: () => void;
  onContextRestored?: () => void;
}

export function createStadiumScene(
  container: HTMLElement,
  options?: StadiumSceneOptions
): StadiumSceneController {
  if (!isWebGLAvailable()) {
    throw new Error('WebGL context could not be initialized on this browser or GPU.');
  }

  const isSoftwareGl = detectSoftwareGl();

  let renderer: THREE.WebGLRenderer | null = null;
  let envRT: THREE.WebGLRenderTarget | null = null;
  let resizeObserver: ResizeObserver | null = null;

  try {
    renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.setPixelRatio(isSoftwareGl ? 1.0 : Math.min(window.devicePixelRatio || 1, 2.5));
    renderer.setSize(
      container.clientWidth || window.innerWidth,
      container.clientHeight || window.innerHeight
    );
    renderer.shadowMap.enabled = !isSoftwareGl;
    if (!isSoftwareGl) {
      renderer.shadowMap.type = THREE.PCFShadowMap;
    }
    container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const stadiumSkyHex = 0x0a1424;
  scene.background = new THREE.Color(stadiumSkyHex);
  scene.fog = new THREE.FogExp2(0x0c182a, 0.0017);

  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  envRT = pmremGenerator.fromScene(new RoomEnvironment(), isSoftwareGl ? 0 : 0.04);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.40;
  pmremGenerator.dispose();

  const camera = new THREE.PerspectiveCamera(
    38,
    (container.clientWidth || window.innerWidth) /
      (container.clientHeight || window.innerHeight),
    0.5,
    420
  );
  camera.position.set(0, 18.8 * CAMERA_ZOOM_OUT_MULT, 32.5 * CAMERA_ZOOM_OUT_MULT);
  camera.lookAt(0, 1.05, -0.5);

  const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x16401a, 0.58);
  scene.add(hemiLight);

  const keyFloodlight = new THREE.DirectionalLight(0xfffaf0, 1.50);
  keyFloodlight.position.set(24, 46, 28);
  keyFloodlight.castShadow = !isSoftwareGl;
  if (!isSoftwareGl) {
    keyFloodlight.shadow.mapSize.set(2048, 2048);
    keyFloodlight.shadow.camera.near = 10;
    keyFloodlight.shadow.camera.far = 140;
    keyFloodlight.shadow.camera.left = -34;
    keyFloodlight.shadow.camera.right = 34;
    keyFloodlight.shadow.camera.top = 29;
    keyFloodlight.shadow.camera.bottom = -29;
    keyFloodlight.shadow.bias = -0.0005;
    keyFloodlight.shadow.normalBias = 0.025;
    keyFloodlight.shadow.radius = 2.5;
  }
  scene.add(keyFloodlight);
  scene.add(keyFloodlight.target);

  const rimFloodlight = new THREE.DirectionalLight(0xcce4ff, 0.65);
  rimFloodlight.position.set(-34, 38, -28);
  scene.add(rimFloodlight);

  const grassPitch: GrassPitchHandle = createGrassPitch(renderer, isSoftwareGl);
  scene.add(grassPitch.group);

  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const stadiumArch = createStadiumArchitecture(maxAniso, isSoftwareGl);
  scene.add(stadiumArch.group);

  const floodlights = createStadiumAtmosphericFloodlights(isSoftwareGl);
  scene.add(floodlights.group);

  const leftGoal = createViscoelasticGoalAssembly(-1, false);
  const rightGoal = createViscoelasticGoalAssembly(1, false);
  scene.add(leftGoal.group, rightGoal.group);

  const ballPbr = createProMatchBallMaterialsPBR(maxAniso);
  const ballDeformGroup = new THREE.Group();
  scene.add(ballDeformGroup);

  const ballGeo = new THREE.SphereGeometry(BALL_RADIUS, 48, 36);
  const ballSpinMesh = new THREE.Mesh(ballGeo, ballPbr.material);
  ballSpinMesh.scale.setScalar(BALL_VISUAL_SCALE);
  ballSpinMesh.castShadow = !isSoftwareGl;
  ballDeformGroup.add(ballSpinMesh);

  // Dual-layer match ball contact & directional aerial drop shadow so ball never looks floating on turf or in flight
  const ballShadowTex = getSharedContactShadowTexture();
  const ballShadowGeo = new THREE.PlaneGeometry(1.0, 1.0);
  const ballContactShadowMat = new THREE.MeshBasicMaterial({
    map: ballShadowTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.78,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  const ballContactShadow = new THREE.Mesh(ballShadowGeo, ballContactShadowMat);
  ballContactShadow.rotation.x = -Math.PI * 0.5;
  ballContactShadow.position.set(0, 0.012, 0);
  ballContactShadow.renderOrder = 2;
  ballContactShadow.visible = false;
  scene.add(ballContactShadow);

  const ballAerialShadowMat = new THREE.MeshBasicMaterial({
    map: ballShadowTex,
    transparent: true,
    depthWrite: false,
    opacity: 0.40,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const ballAerialShadow = new THREE.Mesh(ballShadowGeo, ballAerialShadowMat);
  ballAerialShadow.rotation.x = -Math.PI * 0.5;
  ballAerialShadow.position.set(0, 0.010, 0);
  ballAerialShadow.renderOrder = 1;
  ballAerialShadow.visible = false;
  scene.add(ballAerialShadow);

  const aeroBallRibbon = new AerodynamicBallRibbonVfx();
  scene.add(aeroBallRibbon.group);

  const diegeticReticles = new DiegeticPassAndAerialReticles();
  scene.add(diegeticReticles.group);

  const postFx: PostFXHandle = createPostFXPipeline(
    renderer,
    scene,
    camera,
    isSoftwareGl,
    container.clientWidth || window.innerWidth,
    container.clientHeight || window.innerHeight
  );

  const vfxPool = new MultiEmitterVfxPool();
  scene.add(vfxPool.mesh);

  const kineticPitchPool = new KineticPitchVfxPool();
  scene.add(kineticPitchPool.group);

  let lastReplayMode = false;
  let currentCamFov = 38.0;

  const playerRigs = new Map<string, PlayerRig>();

  const currentCamPos = new THREE.Vector3(0, 18.8, 32.5);
  const currentLookAt = new THREE.Vector3(0, 1.05, -0.5);
  const camPosVelocity = new THREE.Vector3();
  const camLookVelocity = new THREE.Vector3();
  const dampedFocus = new THREE.Vector3();
  const focusVelocity = new THREE.Vector3();
  const dampedCamOffset = new THREE.Vector3(0, 18.8, 32.5);
  const camOffsetVelocity = new THREE.Vector3();
  const dampedLookOffset = new THREE.Vector3(0, 1.05, -0.5);
  const lookOffsetVelocity = new THREE.Vector3();
  const smoothedControlledPos = new THREE.Vector3();
  const settledFocusAnchor = new THREE.Vector3();
  let smoothedZoomMult = 1.0;
  let camInitialized = false;
  const visBallPos = new THREE.Vector3();
  const visBallQuat = new THREE.Quaternion();
  let visBallSquash = 0;
  let visBallSquashVel = 0;
  let visBallLastRawSquash = 0;
  let visBallInitialized = false;

  const onContextLost = (ev: Event) => {
    ev.preventDefault();
    options?.onContextLost?.();
  };
  const onContextRestored = () => {
    if (!isSoftwareGl) {
      try {
        renderer?.compile(scene, camera);
      } catch (err) {
        console.error('WebGL recompile after context restore failed:', err);
      }
    }
    options?.onContextRestored?.();
  };
  renderer.domElement.addEventListener('webglcontextlost', onContextLost, false);
  renderer.domElement.addEventListener('webglcontextrestored', onContextRestored, false);

  if (!isSoftwareGl) {
    renderer.compile(scene, camera);
  }

  const activeRenderer = renderer;
  const activeEnvRT = envRT;

  resizeObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const w = Math.max(1, entry.contentRect.width);
      const h = Math.max(1, entry.contentRect.height);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      activeRenderer.setSize(w, h);
      postFx.resize(w, h);
    }
  });
  resizeObserver.observe(container);
  const activeResizeObserver = resizeObserver;

  return {
    isSoftwareGl,
    renderer: activeRenderer,
    warmupPlayersBatch(engineState, startIndex, endIndex) {
      const hi = Math.min(engineState.players.length, endIndex);
      const lo = Math.max(0, startIndex);
      for (let i = lo; i < hi; i++) {
        const p = engineState.players[i];
        if (!playerRigs.has(p.id)) {
          const rig = createPlayerRig(p, !isSoftwareGl, maxAniso);
          scene.add(rig.root);
          playerRigs.set(p.id, rig);
        }
      }
    },
    compileSceneShaders() {
      if (!isSoftwareGl) {
        activeRenderer.compile(scene, camera);
      }
    },
    triggerKickJuice(x, y, z, heavy) {
      vfxPool.spawnBurst(
        VfxKind.BURST,
        x,
        y,
        z,
        0,
        heavy ? 3.0 : 1.5,
        0,
        heavy ? 0.12 : 0.08,
        heavy ? 14 : 7
      );
    },
    triggerGoalJuice(side) {
      const gx = side === TeamSide.HOME ? PITCH_HALF_L : -PITCH_HALF_L;
      vfxPool.spawnBurst(
        VfxKind.BURST,
        gx,
        1.4,
        0,
        0,
        4.5,
        0,
        0.16,
        24
      );
      vfxPool.spawnGoalConfettiCannon(gx, side === TeamSide.HOME ? 0x10b981 : 0xf43f5e);
    },
    resetMatchVisuals() {
      grassPitch.clearScuffs();
      vfxPool.clear();
      kineticPitchPool.clear();
    },
    renderStep(engineState, appMode, cameraPreset, _aimAngleWorld, dt, elapsed, isReplayMode = false) {
      const { ball } = engineState;

      if (!lastReplayMode && isReplayMode) {
        vfxPool.clear();
        kineticPitchPool.clear();
      }
      lastReplayMode = Boolean(isReplayMode);

      const rt = getReadOnlyRealismRuntime(engineState, isReplayMode);
      const collisionRt = getOrCreateCollisionRuntime(engineState);
      const ui10Rt = getOrCreateUi10RuntimeSoA(engineState, isSoftwareGl);
      if (!isReplayMode) {
        stepUi10Phase1ADynamicsZeroGC(engineState, ui10Rt, rt, dt);
      }

      for (let i = 0; i < engineState.players.length; i++) {
        const p = engineState.players[i];
        let rig = playerRigs.get(p.id);
        if (!rig) {
          rig = createPlayerRig(p, !isSoftwareGl, maxAniso);
          playerRigs.set(p.id, rig);
          scene.add(rig.root);
        }
        const isCtrl = appMode !== 'title' && p.id === engineState.controlledPlayerId;
        const isIncomingReceiver = ball.ownerId === null && ball.targetReceiverId === p.id;
        updatePlayerRig(
          rig,
          p,
          ball.pos,
          isCtrl,
          engineState.chargeIndicator,
          dt,
          elapsed,
          ball.ownerId,
          isIncomingReceiver,
          rt,
          ui10Rt
        );
      }

      const surfPreset =
        engineState.surface === TurfSurfacePreset.WET_GRASS
          ? 1
          : engineState.surface === TurfSurfacePreset.ARTIFICIAL
          ? 2
          : 0;
      grassPitch.update(elapsed, ball.pos, surfPreset, engineState.players, isReplayMode, ui10Rt, ball.vel);

      if (
        ui10Rt.ledPerimeter.homeScore !== engineState.stats.homeScore ||
        ui10Rt.ledPerimeter.awayScore !== engineState.stats.awayScore
      ) {
        ui10Rt.ledPerimeter.homeScore = engineState.stats.homeScore;
        ui10Rt.ledPerimeter.awayScore = engineState.stats.awayScore;
        ui10Rt.ledPerimeter.dirtyCanvas = true;
      }
      stadiumArch.ledCtrl.update(ui10Rt, dt, elapsed);
      const isCelebratingGoal = ui10Rt.goalTelemetry.active || ui10Rt.celebration.cameraCelebrateBlend01 > 0.01;
      stadiumArch.grandstandCtrl.uniforms.uTime.value = elapsed;
      stadiumArch.grandstandCtrl.uniforms.uCrowdExcitement.value =
        isCelebratingGoal ? 0.95 : 0.25;
      stadiumArch.grandstandCtrl.uniforms.uFlashbulbRate.value =
        isCelebratingGoal ? 0.85 : 0.1;
      floodlights.update(elapsed, isCelebratingGoal ? 1.0 : 0.0);

      const visualYOffset = BALL_RADIUS * (BALL_VISUAL_SCALE - 1);
      // Keep 20% smaller ball cleanly perched atop grass blades (+ subtle bounce cushion sink)
      const rawBallAlt = Math.max(0, ball.pos.y - BALL_RADIUS);
      const bounceGrassSink = Math.min(0.006, ball.impactDeform * 0.009);
      const turfNestle = (0.002 + bounceGrassSink) * Math.exp(-rawBallAlt * 16.0);
      const targetBallY = ball.pos.y + visualYOffset - turfNestle;
      _spinQuat.set(
        ball.orientation.x,
        ball.orientation.y,
        ball.orientation.z,
        ball.orientation.w
      );
      if (_spinQuat.lengthSq() < 1e-6) {
        _spinQuat.identity();
      } else {
        _spinQuat.normalize();
      }

      if (!visBallInitialized) {
        visBallPos.set(ball.pos.x, targetBallY, ball.pos.z);
        visBallQuat.copy(_spinQuat);
        visBallSquash = 0;
        visBallSquashVel = 0;
        visBallLastRawSquash = 0;
        visBallInitialized = true;
      } else if (ball.ownerId === null) {
        // 360Hz exact sub-frame render interpolation (lerp prevBallPos->ball.pos & slerp prevBallQuat->_spinQuat)
        const prevDx = ball.pos.x - rt.prevBallPos[0];
        const prevDy = ball.pos.y - rt.prevBallPos[1];
        const prevDz = ball.pos.z - rt.prevBallPos[2];
        const prevStepDistSq = prevDx * prevDx + prevDy * prevDy + prevDz * prevDz;
        if (rt.prevBallPoseValid === 1 && !isReplayMode && prevStepDistSq <= 2.25) {
          const alpha = THREE.MathUtils.clamp(engineState.physicsAccumulator / FIXED_DT, 0, 1);
          const interpX = rt.prevBallPos[0] + prevDx * alpha;
          const interpRawY = rt.prevBallPos[1] + prevDy * alpha;
          const interpAlt = Math.max(0, interpRawY - BALL_RADIUS);
          const interpY = interpRawY + visualYOffset - (0.002 + bounceGrassSink) * Math.exp(-interpAlt * 16.0);
          const interpZ = rt.prevBallPos[2] + prevDz * alpha;
          const jumpSq =
            (interpX - visBallPos.x) * (interpX - visBallPos.x) +
            (interpY - visBallPos.y) * (interpY - visBallPos.y) +
            (interpZ - visBallPos.z) * (interpZ - visBallPos.z);
          if (jumpSq > 4.0) {
            visBallPos.set(interpX, interpY, interpZ);
          } else {
            // Ultra-tight smoothing eliminates 1-frame visual pop when transitioning from owned -> free flight
            const freeK = 1 - Math.exp(-85.0 * dt);
            visBallPos.x += (interpX - visBallPos.x) * freeK;
            visBallPos.y += (interpY - visBallPos.y) * freeK;
            visBallPos.z += (interpZ - visBallPos.z) * freeK;
          }
          _prevBallQuat.set(
            rt.prevBallQuat[0],
            rt.prevBallQuat[1],
            rt.prevBallQuat[2],
            rt.prevBallQuat[3]
          );
          if (_prevBallQuat.lengthSq() < 1e-6) {
            visBallQuat.slerp(_spinQuat, 1 - Math.exp(-60.0 * dt));
          } else {
            _prevBallQuat.normalize();
            _prevBallQuat.slerp(_spinQuat, alpha);
            visBallQuat.slerp(_prevBallQuat, 1 - Math.exp(-75.0 * dt));
          }
        } else {
          visBallPos.set(ball.pos.x, targetBallY, ball.pos.z);
          visBallQuat.copy(_spinQuat);
        }
      } else {
        const bDx = ball.pos.x - visBallPos.x;
        const bDy = targetBallY - visBallPos.y;
        const bDz = ball.pos.z - visBallPos.z;
        if (bDx * bDx + bDy * bDy + bDz * bDz > 4.0) {
          visBallPos.set(ball.pos.x, targetBallY, ball.pos.z);
          visBallQuat.copy(_spinQuat);
        } else {
          const ballPosK = 1 - Math.exp(-72.0 * dt);
          visBallPos.x += bDx * ballPosK;
          visBallPos.y += bDy * ballPosK;
          visBallPos.z += bDz * ballPosK;
          const ballQuatK = 1 - Math.exp(-52.0 * dt);
          visBallQuat.slerp(_spinQuat, ballQuatK);
        }
      }
      ballDeformGroup.position.copy(visBallPos);

      const visBallAlt = Math.max(0, visBallPos.y - BALL_RADIUS * BALL_VISUAL_SCALE);
      ballContactShadow.visible = visBallAlt < 0.45;
      if (ballContactShadow.visible) {
        const cScale = BALL_RADIUS * BALL_VISUAL_SCALE * (2.2 + visBallAlt * 1.4);
        ballContactShadow.position.set(visBallPos.x, 0.012, visBallPos.z);
        ballContactShadow.scale.set(cScale, cScale, 1);
        ballContactShadowMat.opacity = Math.max(0.18, 0.62 * (1 - visBallAlt / 0.45));
      }
      ballAerialShadow.visible = visBallAlt >= 0.15;
      if (ballAerialShadow.visible) {
        const aScale = BALL_RADIUS * BALL_VISUAL_SCALE * Math.min(5.2, 2.4 + visBallAlt * 0.75);
        ballAerialShadow.position.set(visBallPos.x, 0.010, visBallPos.z);
        ballAerialShadow.scale.set(aScale, aScale, 1);
        ballAerialShadowMat.opacity = Math.max(0.14, 0.42 * Math.exp(-visBallAlt * 0.28));
      }

      // Lively pressurized-leather elastic squash + damped harmonic rebound pulse on strikes & crisp bounces
      const rawSquashMag = Math.min(0.24, Math.max(rt.impactMag * 1.12, ball.impactDeform * 0.21));
      if (rawSquashMag > visBallLastRawSquash + 0.022) {
        const impulseDelta = rawSquashMag - visBallLastRawSquash;
        visBallSquash = Math.max(visBallSquash, rawSquashMag);
        visBallSquashVel += impulseDelta * 14.5;
      }
      visBallLastRawSquash = rawSquashMag;
      const springAccel = (rawSquashMag - visBallSquash) * 520.0 - visBallSquashVel * 26.0;
      visBallSquashVel += springAccel * dt;
      visBallSquash = THREE.MathUtils.clamp(visBallSquash + visBallSquashVel * dt, -0.075, 0.25);
      if (Math.abs(visBallSquash) > 0.003 || Math.abs(visBallSquashVel) > 0.02) {
        _impactNorm.set(rt.impactNormal[0], rt.impactNormal[1], rt.impactNormal[2]);
        if (_impactNorm.lengthSq() < 1e-8) _impactNorm.set(0, 1, 0);
        else _impactNorm.normalize();
        // Ellipsoid squash along +n and -n is identical; keep normal in upper hemisphere so setFromUnitVectors never flips 180 deg!
        if (_impactNorm.y < 0) _impactNorm.negate();

        _deformQuat.setFromUnitVectors(_upVec, _impactNorm);
        ballDeformGroup.quaternion.copy(_deformQuat);

        const squashY = THREE.MathUtils.clamp(1.0 - visBallSquash, 0.76, 1.08);
        const stretchXZ = 1.0 / Math.sqrt(squashY);
        ballDeformGroup.scale.set(stretchXZ, squashY, stretchXZ);

        _invDeformQuat.copy(_deformQuat).invert();
        ballSpinMesh.quaternion.copy(_invDeformQuat).multiply(visBallQuat);
      } else {
        visBallSquash = 0;
        visBallSquashVel = 0;
        ballDeformGroup.quaternion.identity();
        ballDeformGroup.scale.set(1, 1, 1);
        ballSpinMesh.quaternion.copy(visBallQuat);
      }

      aeroBallRibbon.update(engineState, ui10Rt, camera.position, elapsed, isReplayMode);
      if (ballPbr.uniforms.uBallAlt) ballPbr.uniforms.uBallAlt.value = visBallAlt;
      updateMatchBallSpinShaderUniforms(ballPbr, ui10Rt.ballVisuals);
      diegeticReticles.update(engineState, elapsed);

      const leftRipple =
        engineState.goalNetRipple.side === TeamSide.HOME ? engineState.goalNetRipple.timer : 0;
      const rightRipple =
        engineState.goalNetRipple.side === TeamSide.AWAY ? engineState.goalNetRipple.timer : 0;
      leftGoal.update(
        elapsed,
        dt,
        leftRipple,
        rt.netImpactPos[0],
        rt.netImpactPos[1],
        rt.netImpactPos[2],
        rt.netImpactEnergy,
        ui10Rt
      );
      rightGoal.update(
        elapsed,
        dt,
        rightRipple,
        rt.netImpactPos[0],
        rt.netImpactPos[1],
        rt.netImpactPos[2],
        rt.netImpactEnergy,
        ui10Rt
      );

      for (let i = 0; i < stadiumArch.flags.length; i++) {
        stadiumArch.flags[i].rotation.y = Math.sin(elapsed * 3.2 + i) * 0.25;
        const pivot = stadiumArch.flagPivots[i];
        if (pivot) {
          pivot.rotation.z = -collisionRt.cornerFlags.tiltX[i];
          pivot.rotation.x = collisionRt.cornerFlags.tiltZ[i];
        }
      }

      vfxPool.consumeRuntimeQueue(rt, isReplayMode);
      vfxPool.update(dt);
      kineticPitchPool.consumeRuntimeQueue(rt, isReplayMode, (x, z, vx, vz, intensity) => {
        grassPitch.stampScuff(x, z, vx, vz, intensity);
      });
      kineticPitchPool.update(dt);

      if (appMode === 'title') {
        camInitialized = false;
        const orbitAngle = elapsed * 0.08;
        _camTargetPos.set(
          Math.sin(orbitAngle) * 31.0,
          (15.2 + Math.sin(elapsed * 0.18) * 1.4) * 1.25,
          Math.cos(orbitAngle) * 40.0
        );
        _camLookTarget.set(Math.cos(orbitAngle) * 3.5, 1.05, 0);
        smoothDampVec3(currentCamPos, _camTargetPos, camPosVelocity, 0.85, 8.0, dt);
        smoothDampVec3(currentLookAt, _camLookTarget, camLookVelocity, 0.85, 8.0, dt);
      } else {
        let controlled = null;
        let owner = null;
        const ctrlId = engineState.controlledPlayerId;
        const ownId = ball.ownerId;
        for (let i = 0; i < engineState.players.length; i++) {
          const pl = engineState.players[i];
          if (pl.id === ctrlId) controlled = pl;
          if (ownId !== null && pl.id === ownId) owner = pl;
          if (controlled && (ownId === null || owner)) break;
        }

        const camDt = Math.min(Math.max(dt, 0.001), 0.05);
        const subjectSpeed = owner
          ? Math.hypot(owner.vel.x, owner.vel.z)
          : Math.hypot(ball.vel.x, ball.vel.z);
        const fastFlightBlend = !owner ? THREE.MathUtils.smoothstep(subjectSpeed, 10.5, 16.0) : 0;
        const fastFlightLeadX = THREE.MathUtils.clamp(ball.vel.x * 0.08 * fastFlightBlend, -2.4, 2.4);
        const fastFlightLeadZ = THREE.MathUtils.clamp(ball.vel.z * 0.06 * fastFlightBlend, -1.5, 1.5);

        // Smooth fancy broadcast curveball zoom envelope when a truly great curve ball is in flight
        let curveEnv = 0;
        if (
          !isReplayMode &&
          engineState.phase === MatchPhase.LIVE &&
          rt.curveCinematicTimer > 0 &&
          rt.curveCinematicDuration > 0.05
        ) {
          const uCurve = THREE.MathUtils.clamp(
            1 - rt.curveCinematicTimer / rt.curveCinematicDuration,
            0,
            1
          );
          const bell = Math.sin(Math.PI * uCurve);
          curveEnv = bell * bell * (3 - 2 * bell);
        }
        const rawBallTrackX = ball.pos.x + fastFlightLeadX;
        const rawBallTrackZ = ball.pos.z + fastFlightLeadZ;
        const subjectX = owner ? owner.pos.x + owner.vel.x * 0.14 : rawBallTrackX;
        const subjectZ = owner ? owner.pos.z + owner.vel.z * 0.14 : rawBallTrackZ;
        const ctrlSpeed = controlled ? Math.hypot(controlled.vel.x, controlled.vel.z) : 0;

        if (!camInitialized) {
          if (controlled) {
            smoothedControlledPos.set(controlled.pos.x, 0, controlled.pos.z);
          } else {
            smoothedControlledPos.set(subjectX, 0, subjectZ);
          }
        } else if (controlled) {
          const pBlend = 1 - Math.exp(-5.5 * camDt);
          smoothedControlledPos.x += (controlled.pos.x - smoothedControlledPos.x) * pBlend;
          smoothedControlledPos.z += (controlled.pos.z - smoothedControlledPos.z) * pBlend;
        }

        const ballWeight = curveEnv > 0.02 ? 0.96 : !owner && subjectSpeed > 13.0 ? 0.9 : 0.82;
        let rawFocusX = subjectX * ballWeight + smoothedControlledPos.x * (1 - ballWeight);
        let rawFocusZ = subjectZ * ballWeight + smoothedControlledPos.z * (1 - ballWeight);

        if (curveEnv > 0.01) {
          // Track slightly along the bending trajectory arc for cinematic framing
          const arcLookX = THREE.MathUtils.lerp(ball.pos.x, rt.curveTargetX, 0.22);
          const arcLookZ = THREE.MathUtils.lerp(ball.pos.z, rt.curveTargetZ, 0.22);
          rawFocusX = THREE.MathUtils.lerp(rawFocusX, arcLookX, curveEnv * 0.72);
          rawFocusZ = THREE.MathUtils.lerp(rawFocusZ, arcLookZ, curveEnv * 0.72);
        }

        const celebBlend =
          engineState.phase === MatchPhase.GOAL_CELEBRATION
            ? ui10Rt.celebration.cameraCelebrateBlend01
            : 0;
        if (celebBlend > 0.01 && ui10Rt.celebration.scorerSlot >= 0) {
          const scorerSlot = ui10Rt.celebration.scorerSlot;
          const scorer =
            engineState.players[scorerSlot] ??
            engineState.players.find((pl) => pl.id === ball.lastTouchPlayerId) ??
            null;
          if (scorer) {
            rawFocusX = THREE.MathUtils.lerp(rawFocusX, scorer.pos.x, celebBlend * 0.88);
            rawFocusZ = THREE.MathUtils.lerp(rawFocusZ, scorer.pos.z, celebBlend * 0.88);
          }
        }

        if (!camInitialized) {
          settledFocusAnchor.set(rawFocusX, 0, rawFocusZ);
        } else {
          const focusDelta = Math.hypot(
            rawFocusX - settledFocusAnchor.x,
            rawFocusZ - settledFocusAnchor.z
          );
          const maxActiveSpeed = Math.max(subjectSpeed, ctrlSpeed);
          if (maxActiveSpeed > 0.24 || focusDelta > 0.18 || celebBlend > 0.05) {
            settledFocusAnchor.set(rawFocusX, 0, rawFocusZ);
          }
        }

        const clampedX = THREE.MathUtils.clamp(
          settledFocusAnchor.x,
          -(PITCH_HALF_L - 10.5),
          PITCH_HALF_L - 10.5
        );
        const clampedZ = THREE.MathUtils.clamp(
          settledFocusAnchor.z * 0.74,
          -(PITCH_HALF_W - 9.0),
          PITCH_HALF_W - 7.5
        );
        _focusTarget.set(clampedX, 0, clampedZ);

        const nearEdgeT = THREE.MathUtils.smoothstep(
          settledFocusAnchor.z,
          PITCH_HALF_W - 12.0,
          PITCH_HALF_W
        );
        const targetZoomMult =
          CAMERA_ZOOM_OUT_MULT * (1.0 - 0.14 * celebBlend);
        if (!camInitialized) {
          smoothedZoomMult = targetZoomMult;
        } else if (Math.abs(targetZoomMult - smoothedZoomMult) > 0.001) {
          smoothedZoomMult += (targetZoomMult - smoothedZoomMult) * (1 - Math.exp(-4.0 * camDt));
        }

        void cameraPreset;
        _desiredCamOffset.set(
          0,
          (24.4 + nearEdgeT * 1.25) * smoothedZoomMult,
          (25.2 + nearEdgeT * 2.2) * smoothedZoomMult
        );
        _desiredLookOffset.set(0, 1.15, THREE.MathUtils.lerp(-0.4, 0.8, nearEdgeT));

        const largePhaseJumpSq = dampedFocus.distanceToSquared(_focusTarget);
        if (!camInitialized || (largePhaseJumpSq > 400 && engineState.phase === MatchPhase.LIVE)) {
          dampedFocus.copy(_focusTarget);
          dampedCamOffset.copy(_desiredCamOffset);
          dampedLookOffset.copy(_desiredLookOffset);
          focusVelocity.set(0, 0, 0);
          camOffsetVelocity.set(0, 0, 0);
          lookOffsetVelocity.set(0, 0, 0);
          currentCamPos.copy(dampedFocus).add(dampedCamOffset);
          currentLookAt.copy(dampedFocus).add(dampedLookOffset);
          camInitialized = true;
        } else {
          const focusSmoothTime =
            engineState.phase === MatchPhase.GOAL_CELEBRATION
              ? 0.34
              : subjectSpeed > 14.0
                ? 0.22
                : 0.28;
          smoothDampVec3(dampedFocus, _focusTarget, focusVelocity, focusSmoothTime, 56.0, camDt);
          smoothDampVec3(dampedCamOffset, _desiredCamOffset, camOffsetVelocity, 0.24, 34.0, camDt);
          smoothDampVec3(dampedLookOffset, _desiredLookOffset, lookOffsetVelocity, 0.24, 34.0, camDt);

          if (dampedFocus.distanceToSquared(_focusTarget) < 0.0001) {
            dampedFocus.copy(_focusTarget);
            focusVelocity.set(0, 0, 0);
          }
          if (dampedCamOffset.distanceToSquared(_desiredCamOffset) < 0.0001) {
            dampedCamOffset.copy(_desiredCamOffset);
            camOffsetVelocity.set(0, 0, 0);
          }
          if (dampedLookOffset.distanceToSquared(_desiredLookOffset) < 0.0001) {
            dampedLookOffset.copy(_desiredLookOffset);
            lookOffsetVelocity.set(0, 0, 0);
          }

          currentCamPos.copy(dampedFocus).add(dampedCamOffset);
          currentLookAt.copy(dampedFocus).add(dampedLookOffset);
        }
      }

      // Broadcast-steady camera: zero sinusoidal jitter and zero horizon roll wobble
      const shakeX = 0;
      const shakeY = 0;

      // Subtle dynamic broadcast sprint FOV surge (+2.0 deg when active carrier or user player sprints past 6.2 m/s)
      let activeSprintSpeed = 0;
      for (let i = 0; i < engineState.players.length; i++) {
        const pl = engineState.players[i];
        if (
          pl.isSprinting &&
          (pl.id === engineState.controlledPlayerId || pl.id === ball.ownerId)
        ) {
          const ps = Math.hypot(pl.vel.x, pl.vel.z);
          if (ps > activeSprintSpeed) activeSprintSpeed = ps;
        }
      }
      const sprintFovBoost =
        appMode === 'playing' && activeSprintSpeed > 6.2
          ? THREE.MathUtils.clamp((activeSprintSpeed - 6.2) / 3.4, 0, 1) * 2.0
          : 0;

      const curveFovEnv = 0;
      const targetFov =
        appMode === 'title'
          ? 40.0
          : 38.0 + sprintFovBoost - rt.fovPunch * 0.32;
      currentCamFov += (targetFov - currentCamFov) * (1 - Math.exp(-8.0 * dt));
      if (Math.abs(camera.fov - currentCamFov) > 0.008) {
        camera.fov = currentCamFov;
        camera.updateProjectionMatrix();
      }

      camera.position.set(
        currentCamPos.x + shakeX,
        currentCamPos.y + shakeY,
        currentCamPos.z
      );
      camera.lookAt(currentLookAt);

      if (!isSoftwareGl) {
        const sxFocus = appMode === 'title' ? 0 : dampedFocus.x;
        const szFocus = appMode === 'title' ? 0 : dampedFocus.z;
        keyFloodlight.position.set(sxFocus + 24, 48, szFocus + 30);
        keyFloodlight.target.position.set(sxFocus, 0, szFocus);
        keyFloodlight.target.updateMatrixWorld();
      }

      const ballSpeedMps = Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z);
      stepBroadcastPostFXStateZeroGC(
        ui10Rt.postFx,
        engineState.cameraTrauma,
        curveFovEnv,
        ballSpeedMps,
        isCelebratingGoal,
        dt
      );
      postFx.updateGrade(ui10Rt.postFx);
      postFx.render();
    },
    dispose() {
      activeResizeObserver.disconnect();
      activeRenderer.domElement.removeEventListener('webglcontextlost', onContextLost, false);
      activeRenderer.domElement.removeEventListener('webglcontextrestored', onContextRestored, false);
      grassPitch.dispose();
      aeroBallRibbon.dispose();
      diegeticReticles.dispose();
      vfxPool.dispose();
      kineticPitchPool.dispose();
      postFx.dispose();
      ballGeo.dispose();
      ballPbr.dispose();
      ballShadowGeo.dispose();
      ballContactShadowMat.dispose();
      ballAerialShadowMat.dispose();
      leftGoal.dispose();
      rightGoal.dispose();
      floodlights.dispose();
      stadiumArch.dispose();
      activeEnvRT?.dispose();
      activeRenderer.dispose();
      if (activeRenderer.domElement.parentNode === container) {
        container.removeChild(activeRenderer.domElement);
      }
    },
  };
  } catch (setupErr) {
    resizeObserver?.disconnect();
    envRT?.dispose();
    if (renderer) {
      try {
        renderer.dispose();
      } catch {
        // Ignore disposal error if WebGL context never initialized
      }
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    }
    throw setupErr instanceof Error
      ? setupErr
      : new Error(String(setupErr || 'WebGL context could not be initialized.'));
  }
}
