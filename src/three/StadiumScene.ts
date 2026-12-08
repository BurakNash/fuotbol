import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  BALL_RADIUS,
  GOAL_DEPTH,
  GOAL_HALF_W,
  GOAL_HEIGHT,
  GOAL_WIDTH,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PITCH_LENGTH,
  PITCH_WIDTH,
} from '../game/constants';
import {
  ActionType,
  CameraPreset,
  MatchEngineState,
  TeamSide,
  Vec3,
} from '../game/types';
import { createGrassPitch, GrassPitchHandle } from './GrassShader';
import {
  createPlayerRig,
  getSharedContactShadowTexture,
  PlayerRig,
  updatePlayerRig,
} from './PlayerMesh';

export function detectSoftwareGl(): boolean {
  if (typeof document === 'undefined') return true;
  const probeCanvas = document.createElement('canvas');
  const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
}

/** High-detail 512x256 Pro Thermal-Bonded Match Ball Albedo + Micro-Dimple Bump Map */
function createMatchBallTextures(maxAniso: number): {
  albedo: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Pearl white pro polyurethane base
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, w, h);

  // Bold aerodynamic tournament speed ribbons (makes 3D ball spin unmistakably readable!)
  ctx.lineWidth = 22;
  ctx.strokeStyle = '#0f172a';
  ctx.beginPath();
  ctx.moveTo(0, 128);
  ctx.bezierCurveTo(128, 18, 384, 238, 512, 128);
  ctx.stroke();

  ctx.lineWidth = 13;
  ctx.strokeStyle = '#e11d48';
  ctx.beginPath();
  ctx.moveTo(0, 128);
  ctx.bezierCurveTo(128, 18, 384, 238, 512, 128);
  ctx.stroke();

  ctx.lineWidth = 9;
  ctx.strokeStyle = '#06b6d4';
  ctx.beginPath();
  ctx.moveTo(0, 156);
  ctx.bezierCurveTo(128, 54, 384, 248, 512, 156);
  ctx.stroke();

  // High-contrast Champions star & pentagon thermal panels
  const panelCenters = [
    [64, 60],
    [192, 128],
    [320, 60],
    [448, 128],
    [128, 198],
    [384, 198],
    [256, 204],
    [256, 52],
  ];

  panelCenters.forEach(([cx, cy], idx) => {
    ctx.fillStyle = idx % 2 === 0 ? '#090d16' : '#0284c7';
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 4;
    ctx.beginPath();
    const spikes = 5;
    const outerR = 40;
    const innerR = 20;
    for (let k = 0; k < spikes * 2; k++) {
      const r = k % 2 === 0 ? outerR : innerR;
      const a = (k * Math.PI) / spikes - Math.PI / 2;
      const px = cx + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  });

  // Panel thermal seam grooves
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.55)';
  ctx.lineWidth = 3;
  for (let x = 32; x < w; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo((x + 64) % w, h);
    ctx.stroke();
  }

  const albedo = new THREE.CanvasTexture(canvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.anisotropy = maxAniso;

  // Micro-dimple polyurethane grip & thermal seam bump map
  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = 256;
  bumpCanvas.height = 128;
  const bCtx = bumpCanvas.getContext('2d')!;
  bCtx.fillStyle = '#909090';
  bCtx.fillRect(0, 0, 256, 128);

  bCtx.fillStyle = '#bababa';
  for (let y = 3; y < 128; y += 5) {
    for (let x = 3; x < 256; x += 5) {
      bCtx.fillRect(x, y, 2, 2);
    }
  }
  bCtx.strokeStyle = '#303030';
  bCtx.lineWidth = 3;
  for (let x = 16; x < 256; x += 32) {
    bCtx.beginPath();
    bCtx.moveTo(x, 0);
    bCtx.lineTo((x + 32) % 256, 128);
    bCtx.stroke();
  }

  const bump = new THREE.CanvasTexture(bumpCanvas);
  bump.anisotropy = maxAniso;

  return { albedo, bump };
}

function createLedBoardTexture(maxAniso: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#050e0c';
  ctx.fillRect(0, 0, 1024, 64);

  // Subtle LED pixel matrix scanlines
  ctx.fillStyle = 'rgba(255,255,255,0.04)';
  for (let y = 0; y < 64; y += 4) {
    ctx.fillRect(0, y, 1024, 2);
  }

  ctx.fillStyle = '#10b981';
  ctx.fillRect(0, 0, 1024, 4);
  ctx.fillStyle = '#06b6d4';
  ctx.fillRect(0, 60, 1024, 4);

  ctx.font = '700 26px "Barlow Condensed", sans-serif';
  ctx.textBaseline = 'middle';

  const banners = [
    { text: 'PITCH PULSE XI', color: '#34d399', x: 34 },
    { text: 'PRO 11V11 SIMULATION', color: '#f1f5f9', x: 265 },
    { text: 'TRUE 3D AERODYNAMICS', color: '#22d3ee', x: 560 },
    { text: 'CHAMPIONS STADIUM', color: '#fbbf24', x: 830 },
  ];
  for (const b of banners) {
    ctx.fillStyle = b.color;
    ctx.fillText(b.text, b.x, 33);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.repeat.set(3, 1);
  tex.anisotropy = maxAniso;
  return tex;
}

/** Detailed Stadium Grandstand Seating & Spectator Crowd Pattern Texture */
function createGrandstandCrowdTexture(maxAniso: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0b1614';
  ctx.fillRect(0, 0, 256, 128);

  let seed = 9001;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Concrete stepped risers & aisles
  for (let row = 0; row < 8; row++) {
    const y = row * 16;
    ctx.fillStyle = row % 2 === 0 ? '#11201d' : '#0d1a17';
    ctx.fillRect(0, y, 256, 15);

    for (let col = 0; col < 32; col++) {
      // Concrete stair aisles every 16 seats
      if (col % 16 === 0) {
        ctx.fillStyle = '#334155';
        ctx.fillRect(col * 8, y, 7, 15);
        continue;
      }
      const p = rand();
      if (p < 0.78) {
        const palette = ['#059669', '#0f766e', '#e2e8f0', '#1e293b', '#e11d48', '#38bdf8'];
        ctx.fillStyle = palette[Math.floor(rand() * palette.length)];
        ctx.fillRect(col * 8 + 1, y + 3, 5, 9);
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(14, 1);
  tex.anisotropy = maxAniso;
  return tex;
}

interface GoalAssembly {
  group: THREE.Group;
  netUniforms: { uRipple: { value: number }; uTime: { value: number } };
}

function createGoalAssembly(side: -1 | 1, castShadow: boolean): GoalAssembly {
  const group = new THREE.Group();
  const goalLineX = side * PITCH_HALF_L;
  const backX = goalLineX + side * GOAL_DEPTH;

  const postMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    roughness: 0.2,
    metalness: 0.58,
  });
  const stanchionMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.44,
    metalness: 0.74,
  });

  const postGeo = new THREE.CylinderGeometry(0.095, 0.095, GOAL_HEIGHT, 16);
  for (const zSign of [-1, 1]) {
    const post = new THREE.Mesh(postGeo, postMat);
    post.position.set(goalLineX, GOAL_HEIGHT / 2, zSign * GOAL_HALF_W);
    post.castShadow = castShadow;
    group.add(post);

    const backPost = new THREE.Mesh(
      new THREE.CylinderGeometry(0.055, 0.055, GOAL_HEIGHT * 0.96, 10),
      stanchionMat
    );
    backPost.position.set(backX, (GOAL_HEIGHT * 0.96) / 2, zSign * GOAL_HALF_W);
    group.add(backPost);

    const topBar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.045, 0.045, GOAL_DEPTH, 8),
      stanchionMat
    );
    topBar.rotation.z = Math.PI / 2;
    topBar.position.set(
      goalLineX + (side * GOAL_DEPTH) / 2,
      GOAL_HEIGHT - 0.06,
      zSign * GOAL_HALF_W
    );
    group.add(topBar);

    const groundBar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.05, 0.05, GOAL_DEPTH, 8),
      stanchionMat
    );
    groundBar.rotation.z = Math.PI / 2;
    groundBar.position.set(goalLineX + (side * GOAL_DEPTH) / 2, 0.05, zSign * GOAL_HALF_W);
    group.add(groundBar);
  }

  const crossbar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.095, 0.095, GOAL_WIDTH + 0.18, 16),
    postMat
  );
  crossbar.rotation.x = Math.PI / 2;
  crossbar.position.set(goalLineX, GOAL_HEIGHT, 0);
  crossbar.castShadow = castShadow;
  group.add(crossbar);

  const backGroundBar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.05, 0.05, GOAL_WIDTH, 8),
    stanchionMat
  );
  backGroundBar.rotation.x = Math.PI / 2;
  backGroundBar.position.set(backX, 0.05, 0);
  group.add(backGroundBar);

  const netUniforms = {
    uRipple: { value: 0 },
    uTime: { value: 0 },
  };
  const netMat = new THREE.ShaderMaterial({
    uniforms: netUniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: `
      uniform float uRipple;
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec3 pos = position;
        float wave = sin(uv.x * 14.0 + uTime * 16.0) * cos(uv.y * 10.0 - uTime * 14.0);
        pos += normal * wave * uRipple * 0.28;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      void main() {
        vec2 grid = abs(fract(vUv * vec2(38.0, 16.0) - 0.5) - 0.5);
        float line = min(grid.x, grid.y);
        float cord = 1.0 - smoothstep(0.0, 0.13, line);
        if (cord < 0.08) discard;
        gl_FragColor = vec4(vec3(0.92, 0.97, 0.96), cord * 0.54);
      }
    `,
  });

  const backNet = new THREE.Mesh(new THREE.PlaneGeometry(GOAL_WIDTH, GOAL_HEIGHT, 10, 6), netMat);
  backNet.rotation.y = Math.PI / 2;
  backNet.position.set(backX, GOAL_HEIGHT / 2, 0);
  group.add(backNet);

  const roofNet = new THREE.Mesh(new THREE.PlaneGeometry(GOAL_DEPTH, GOAL_WIDTH, 4, 8), netMat);
  roofNet.rotation.x = -Math.PI / 2;
  roofNet.position.set(goalLineX + (side * GOAL_DEPTH) / 2, GOAL_HEIGHT - 0.04, 0);
  group.add(roofNet);

  for (const zSign of [-1, 1]) {
    const sideNet = new THREE.Mesh(
      new THREE.PlaneGeometry(GOAL_DEPTH, GOAL_HEIGHT, 4, 6),
      netMat
    );
    sideNet.position.set(
      goalLineX + (side * GOAL_DEPTH) / 2,
      GOAL_HEIGHT / 2,
      zSign * GOAL_HALF_W
    );
    group.add(sideNet);
  }

  return { group, netUniforms };
}

function createStadiumArchitecture(maxAniso: number): {
  group: THREE.Group;
  flags: THREE.Mesh[];
  ledTex: THREE.CanvasTexture;
  crowdTex: THREE.CanvasTexture;
} {
  const group = new THREE.Group();

  // Outer technical track & concrete surround (offset at y = -0.04)
  const outerGround = new THREE.Mesh(
    new THREE.PlaneGeometry(240, 190),
    new THREE.MeshStandardMaterial({
      color: 0x0b1614,
      roughness: 0.9,
      metalness: 0.06,
    })
  );
  outerGround.rotation.x = -Math.PI / 2;
  outerGround.position.y = -0.04;
  group.add(outerGround);

  const ledTex = createLedBoardTexture(maxAniso);
  const ledMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: ledTex,
    emissive: new THREE.Color(0x0b2922),
    emissiveIntensity: 0.55,
    roughness: 0.35,
    metalness: 0.2,
  });
  const boardBackMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.7,
    metalness: 0.4,
  });

  const longBoardGeo = new THREE.BoxGeometry(PITCH_LENGTH + 4, 1.05, 0.26);
  for (const zSign of [-1, 1]) {
    const board = new THREE.Mesh(longBoardGeo, [
      boardBackMat,
      boardBackMat,
      boardBackMat,
      boardBackMat,
      ledMat,
      ledMat,
    ]);
    board.position.set(0, 0.525, zSign * (PITCH_HALF_W + 4.2));
    group.add(board);
  }

  // Detailed Textured Stadium Grandstand Tiers
  const crowdTex = createGrandstandCrowdTexture(maxAniso);
  const standMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: crowdTex,
    roughness: 0.84,
    metalness: 0.08,
  });
  const fasciaMat = new THREE.MeshStandardMaterial({
    color: 0x0d9488,
    roughness: 0.32,
    metalness: 0.45,
  });

  for (const zSign of [-1, 1]) {
    for (let tier = 0; tier < 3; tier++) {
      const stand = new THREE.Mesh(
        new THREE.BoxGeometry(PITCH_LENGTH + 20 + tier * 6, 1.8 + tier * 1.4, 4.5),
        standMat
      );
      stand.position.set(
        0,
        (1.8 + tier * 1.4) / 2 - 0.02,
        zSign * (PITCH_HALF_W + 9.5 + tier * 4.4)
      );
      group.add(stand);
    }
    const fascia = new THREE.Mesh(new THREE.BoxGeometry(PITCH_LENGTH + 18, 0.35, 0.4), fasciaMat);
    fascia.position.set(0, 1.85, zSign * (PITCH_HALF_W + 7.2));
    group.add(fascia);
  }

  for (const xSign of [-1, 1]) {
    for (let tier = 0; tier < 3; tier++) {
      const endStand = new THREE.Mesh(
        new THREE.BoxGeometry(4.5, 1.8 + tier * 1.4, PITCH_WIDTH + 14 + tier * 6),
        standMat
      );
      endStand.position.set(
        xSign * (PITCH_HALF_L + 10.5 + tier * 4.4),
        (1.8 + tier * 1.4) / 2 - 0.02,
        0
      );
      group.add(endStand);
    }
  }

  // 4 Floodlight Pylons
  const pylonMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.45,
    metalness: 0.75,
  });
  const lampGlowMat = new THREE.MeshBasicMaterial({ color: 0xfff7ed });

  const pylonCorners = [
    [-PITCH_HALF_L - 14, -PITCH_HALF_W - 13],
    [PITCH_HALF_L + 14, -PITCH_HALF_W - 13],
    [-PITCH_HALF_L - 14, PITCH_HALF_W + 13],
    [PITCH_HALF_L + 14, PITCH_HALF_W + 13],
  ];

  for (const [px, pz] of pylonCorners) {
    const pylonGroup = new THREE.Group();
    pylonGroup.position.set(px, 0, pz);

    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.95, 28, 8), pylonMat);
    mast.position.y = 14;
    pylonGroup.add(mast);

    const headFrame = new THREE.Mesh(new THREE.BoxGeometry(4.6, 2.6, 1.0), pylonMat);
    headFrame.position.y = 28.5;
    headFrame.lookAt(0, 0, 0);
    pylonGroup.add(headFrame);

    const lampFace = new THREE.Mesh(new THREE.PlaneGeometry(4.0, 2.0), lampGlowMat);
    lampFace.position.y = 28.5;
    lampFace.lookAt(0, 4, 0);
    pylonGroup.add(lampFace);

    group.add(pylonGroup);
  }

  // 4 Corner Flags
  const flags: THREE.Mesh[] = [];
  const poleGeo = new THREE.CylinderGeometry(0.035, 0.035, 1.5, 8);
  const poleMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3 });
  const flagGeo = new THREE.PlaneGeometry(0.48, 0.32, 4, 2);
  flagGeo.translate(0.24, 0, 0);

  const flagCorners = [
    [-PITCH_HALF_L, -PITCH_HALF_W, 0x10b981],
    [PITCH_HALF_L, -PITCH_HALF_W, 0xfb7185],
    [-PITCH_HALF_L, PITCH_HALF_W, 0x10b981],
    [PITCH_HALF_L, PITCH_HALF_W, 0xfb7185],
  ] as const;

  for (const [fx, fz, col] of flagCorners) {
    const pole = new THREE.Mesh(poleGeo, poleMat);
    pole.position.set(fx, 0.75, fz);
    group.add(pole);

    const flag = new THREE.Mesh(
      flagGeo,
      new THREE.MeshStandardMaterial({
        color: col,
        roughness: 0.6,
        side: THREE.DoubleSide,
      })
    );
    flag.position.set(fx, 1.32, fz);
    group.add(flag);
    flags.push(flag);
  }

  return { group, flags, ledTex, crowdTex };
}

/** Zero-GC 3D Aerodynamic Ball Flight Ribbon Trail for Driven Shots, Lob Crosses & Headers */
class BallFlightRibbon {
  public readonly mesh: THREE.Mesh;
  private readonly pointsCount = 14;
  private readonly histX = new Float32Array(14);
  private readonly histY = new Float32Array(14);
  private readonly histZ = new Float32Array(14);
  private readonly positions: Float32Array;
  private readonly geo: THREE.BufferGeometry;
  private readonly mat: THREE.MeshBasicMaterial;
  private initialized = false;

  constructor() {
    this.positions = new Float32Array(this.pointsCount * 2 * 3);
    const alphas = new Float32Array(this.pointsCount * 2);
    const indices: number[] = [];

    for (let i = 0; i < this.pointsCount; i++) {
      const t = 1 - i / (this.pointsCount - 1);
      alphas[i * 2] = t;
      alphas[i * 2 + 1] = t;
      if (i < this.pointsCount - 1) {
        const a = i * 2;
        const b = i * 2 + 1;
        const c = (i + 1) * 2;
        const d = (i + 1) * 2 + 1;
        indices.push(a, b, c, b, d, c);
      }
    }

    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geo.setAttribute('alpha', new THREE.BufferAttribute(alphas, 1));
    this.geo.setIndex(indices);

    this.mat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
  }

  public update(ballPos: Vec3, ballVel: Vec3, activeAction: ActionType | null): void {
    const speed = Math.hypot(ballVel.x, ballVel.y, ballVel.z);

    if (!this.initialized || speed < 2.2) {
      for (let i = 0; i < this.pointsCount; i++) {
        this.histX[i] = ballPos.x;
        this.histY[i] = ballPos.y;
        this.histZ[i] = ballPos.z;
      }
      this.initialized = true;
    } else {
      for (let i = this.pointsCount - 1; i > 0; i--) {
        this.histX[i] = this.histX[i - 1];
        this.histY[i] = this.histY[i - 1];
        this.histZ[i] = this.histZ[i - 1];
      }
      this.histX[0] = ballPos.x;
      this.histY[0] = ballPos.y;
      this.histZ[0] = ballPos.z;
    }

    const visibleStrength = THREE.MathUtils.clamp((speed - 13.5) / 12.0, 0, 1);
    this.mat.opacity = visibleStrength * 0.24;
    if (visibleStrength <= 0.01) {
      this.mesh.visible = false;
      return;
    }
    this.mesh.visible = true;

    const hex =
      activeAction === ActionType.SHOOT || activeAction === ActionType.HEADER_SHOT
        ? 0xfef3c7
        : 0xe0f2fe;
    this.mat.color.setHex(hex);

    for (let i = 0; i < this.pointsCount; i++) {
      const taper = (1 - i / (this.pointsCount - 1)) * BALL_RADIUS * 0.52;
      const idx = i * 6;
      this.positions[idx] = this.histX[i];
      this.positions[idx + 1] = this.histY[i] + taper * 0.35;
      this.positions[idx + 2] = this.histZ[i] - taper;

      this.positions[idx + 3] = this.histX[i];
      this.positions[idx + 4] = this.histY[i] - taper * 0.35;
      this.positions[idx + 5] = this.histZ[i] + taper;
    }
    this.geo.attributes.position.needsUpdate = true;
  }

  public dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
  }
}

/** Zero-GC Pooled Particle Ring Buffer for Turf Divots, Header Sparks & Goal Bursts */
class PooledParticleSystem {
  public readonly mesh: THREE.InstancedMesh;
  private readonly capacity = 64;
  private cursor = 0;
  private readonly posX = new Float32Array(64);
  private readonly posY = new Float32Array(64);
  private readonly posZ = new Float32Array(64);
  private readonly velX = new Float32Array(64);
  private readonly velY = new Float32Array(64);
  private readonly velZ = new Float32Array(64);
  private readonly life = new Float32Array(64);
  private readonly maxLife = new Float32Array(64);
  private readonly dummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();

  constructor() {
    const geo = new THREE.BoxGeometry(0.11, 0.11, 0.11);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.mesh = new THREE.InstancedMesh(geo, mat, this.capacity);
    this.mesh.frustumCulled = false;

    for (let i = 0; i < this.capacity; i++) {
      this.life[i] = 0;
      this.maxLife[i] = 1;
      this.dummy.scale.set(0, 0, 0);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
      this.mesh.setColorAt(i, this.tmpColor.setHex(0x34d399));
    }
  }

  public burst(
    x: number,
    y: number,
    z: number,
    count: number,
    colorHex: number,
    speed: number
  ): void {
    this.tmpColor.setHex(colorHex);
    for (let k = 0; k < count; k++) {
      const idx = this.cursor;
      this.cursor = (this.cursor + 1) % this.capacity;

      const angle = (k / count) * Math.PI * 2 + Math.random() * 0.5;
      const horiz = (0.35 + Math.random() * 0.65) * speed;

      this.posX[idx] = x;
      this.posY[idx] = Math.max(0.08, y);
      this.posZ[idx] = z;
      this.velX[idx] = Math.cos(angle) * horiz;
      this.velY[idx] = (0.5 + Math.random() * 0.8) * speed;
      this.velZ[idx] = Math.sin(angle) * horiz;
      this.maxLife[idx] = 0.3 + Math.random() * 0.26;
      this.life[idx] = this.maxLife[idx];
      this.mesh.setColorAt(idx, this.tmpColor);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  public update(dt: number): void {
    let anyActive = false;
    for (let i = 0; i < this.capacity; i++) {
      if (this.life[i] <= 0) continue;
      anyActive = true;
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.mesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }
      this.velY[i] -= 16.0 * dt;
      this.posX[i] += this.velX[i] * dt;
      this.posY[i] = Math.max(0.04, this.posY[i] + this.velY[i] * dt);
      this.posZ[i] += this.velZ[i] * dt;

      const s = this.life[i] / this.maxLife[i];
      this.dummy.position.set(this.posX[i], this.posY[i], this.posZ[i]);
      this.dummy.scale.set(s, s, s);
      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
    }
    if (anyActive) {
      this.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

export interface StadiumSceneController {
  renderStep: (
    engineState: MatchEngineState,
    appMode: 'title' | 'playing' | 'paused' | 'gameover',
    cameraPreset: CameraPreset,
    aimAngleWorld: number | null,
    dt: number,
    elapsed: number
  ) => void;
  triggerKickJuice: (x: number, y: number, z: number, heavy: boolean) => void;
  triggerGoalJuice: (side: TeamSide) => void;
  isSoftwareGl: boolean;
  renderer: THREE.WebGLRenderer;
  dispose: () => void;
}

// Pre-allocated scratch math helpers (zero GC in render loop)
const _camTargetPos = new THREE.Vector3();
const _camLookTarget = new THREE.Vector3();
const _spinAxis = new THREE.Vector3();

/**
 * Critically-damped spring-damper with strict maximum pan speed cap (Unity/Broadcast fluid-head style)
 * so the camera NEVER jerks suddenly on fast passes, long punts, or player switches!
 */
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

export function createStadiumScene(container: HTMLElement): StadiumSceneController {
  const isSoftwareGl = detectSoftwareGl();

  const renderer = new THREE.WebGLRenderer({
    antialias: !isSoftwareGl,
    powerPreference: 'high-performance',
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(
    container.clientWidth || window.innerWidth,
    container.clientHeight || window.innerHeight
  );
  renderer.shadowMap.enabled = !isSoftwareGl;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const nightSkyHex = 0x060d0c;
  scene.background = new THREE.Color(nightSkyHex);
  scene.fog = new THREE.FogExp2(nightSkyHex, 0.0046);

  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  const envRT = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.28;
  pmremGenerator.dispose();

  // Telephoto 38° FOV for sculptural close-up 3D broadcast framing (25-30% closer!)
  const camera = new THREE.PerspectiveCamera(
    38,
    (container.clientWidth || window.innerWidth) /
      (container.clientHeight || window.innerHeight),
    0.5,
    320
  );
  camera.position.set(0, 23.2, 24);
  camera.lookAt(0, 0.5, 0);

  // Balanced Stadium Floodlight Rig
  const hemiLight = new THREE.HemisphereLight(0x93c5fd, 0x052016, 0.65);
  scene.add(hemiLight);

  const keyFloodlight = new THREE.DirectionalLight(0xfff4e2, 2.35);
  keyFloodlight.position.set(26, 48, 32);
  if (!isSoftwareGl) {
    keyFloodlight.castShadow = true;
    keyFloodlight.shadow.mapSize.set(1024, 1024);
    keyFloodlight.shadow.camera.near = 10;
    keyFloodlight.shadow.camera.far = 140;
    keyFloodlight.shadow.camera.left = -58;
    keyFloodlight.shadow.camera.right = 58;
    keyFloodlight.shadow.camera.top = 42;
    keyFloodlight.shadow.camera.bottom = -42;
    keyFloodlight.shadow.bias = -0.0005;
    keyFloodlight.shadow.normalBias = 0.02;
  }
  scene.add(keyFloodlight);

  const rimFloodlight = new THREE.DirectionalLight(0xbae6fd, 0.68);
  rimFloodlight.position.set(-32, 38, -30);
  scene.add(rimFloodlight);

  // 1. High-Detail Linear-PBR Grass Pitch
  const grassPitch: GrassPitchHandle = createGrassPitch(renderer, isSoftwareGl);
  scene.add(grassPitch.group);

  // 2. Stadium Architecture, Textured Grandstands & 3D Goals
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const stadiumArch = createStadiumArchitecture(maxAniso);
  scene.add(stadiumArch.group);

  const leftGoal = createGoalAssembly(-1, !isSoftwareGl);
  const rightGoal = createGoalAssembly(1, !isSoftwareGl);
  scene.add(leftGoal.group, rightGoal.group);

  // 3. Detailed Pro 3D Match Ball (Deform Group -> Quaternion Spin Mesh) + Flight Ribbon
  const ballTextures = createMatchBallTextures(maxAniso);
  const ballDeformGroup = new THREE.Group();
  scene.add(ballDeformGroup);

  const ballSpinMesh = new THREE.Mesh(
    new THREE.IcosahedronGeometry(BALL_RADIUS, 3),
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: ballTextures.albedo,
      bumpMap: ballTextures.bump,
      bumpScale: 0.02,
      roughness: 0.25,
      metalness: 0.08,
    })
  );
  ballSpinMesh.castShadow = !isSoftwareGl;
  ballDeformGroup.add(ballSpinMesh);

  const ballRibbon = new BallFlightRibbon();
  scene.add(ballRibbon.mesh);

  const ballShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(0.56, 0.56),
    new THREE.MeshBasicMaterial({
      map: getSharedContactShadowTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 0.78,
    })
  );
  ballShadow.rotation.x = -Math.PI / 2;
  ballShadow.position.y = 0.018;
  scene.add(ballShadow);

  // Subtle Tactical Pass Vector Line + Aerial Heading Drop-Zone Reticle
  const passLineGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0.035, 0),
    new THREE.Vector3(1, 0.035, 0),
  ]);
  const passLineMat = new THREE.LineBasicMaterial({
    color: 0x00f5d4,
    transparent: true,
    opacity: 0.36,
  });
  const passLine = new THREE.Line(passLineGeo, passLineMat);
  passLine.visible = false;
  scene.add(passLine);

  const aerialDropRing = new THREE.Mesh(
    new THREE.RingGeometry(0.28, 0.42, 24),
    new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  aerialDropRing.rotation.x = -Math.PI / 2;
  aerialDropRing.position.y = 0.028;
  aerialDropRing.visible = false;
  scene.add(aerialDropRing);

  // 4. Pooled Zero-GC Particle System
  const particles = new PooledParticleSystem();
  scene.add(particles.mesh);

  // 5. Multi-Joint 24-Bone 3D Player Rigs
  const playerRigs = new Map<string, PlayerRig>();

  const currentCamPos = new THREE.Vector3(0, 23.0, 20.0);
  const currentLookAt = new THREE.Vector3(0, 0.72, -1.1);
  const camPosVelocity = new THREE.Vector3();
  const camLookVelocity = new THREE.Vector3();
  const smoothedControlledPos = new THREE.Vector3();
  const settledFocusAnchor = new THREE.Vector3();
  let smoothedZoomMult = 1.0;
  let camInitialized = false;
  let shadersCompiled = false;

  const resizeObserver = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const w = Math.max(1, entry.contentRect.width);
      const h = Math.max(1, entry.contentRect.height);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    }
  });
  resizeObserver.observe(container);

  return {
    isSoftwareGl,
    renderer,
    triggerKickJuice(x, y, z, heavy) {
      particles.burst(
        x,
        y,
        z,
        heavy ? 16 : 6,
        heavy ? 0x00f5d4 : 0x34d399,
        heavy ? 5.2 : 2.5
      );
    },
    triggerGoalJuice(side) {
      const gx = side === TeamSide.HOME ? PITCH_HALF_L : -PITCH_HALF_L;
      particles.burst(gx, 1.4, 0, 28, side === TeamSide.HOME ? 0x00f5d4 : 0xfb7185, 8.2);
    },
    renderStep(engineState, appMode, cameraPreset, _aimAngleWorld, dt, elapsed) {
      const { ball } = engineState;

      for (let i = 0; i < engineState.players.length; i++) {
        const p = engineState.players[i];
        let rig = playerRigs.get(p.id);
        if (!rig) {
          rig = createPlayerRig(p, !isSoftwareGl);
          playerRigs.set(p.id, rig);
          scene.add(rig.root);
        }
        const isCtrl = appMode !== 'title' && p.id === engineState.controlledPlayerId;
        updatePlayerRig(
          rig,
          p,
          ball.pos,
          isCtrl,
          engineState.chargeIndicator,
          dt,
          elapsed
        );
      }

      if (engineState.slideSprayEvent.active) {
        particles.burst(
          engineState.slideSprayEvent.x,
          0.11,
          engineState.slideSprayEvent.z,
          8,
          0x228b3b,
          3.6
        );
      }

      if (!shadersCompiled && !isSoftwareGl) {
        renderer.compile(scene, camera);
        shadersCompiled = true;
      }

      grassPitch.update(elapsed, ball.pos);

      // Update Pro 3D Ball Position, True World-Axis Quaternion Spin & Elastic Squash Deformation
      ballDeformGroup.position.set(ball.pos.x, ball.pos.y, ball.pos.z);

      // Combine rolling angular velocity (v_z / R, 0, -v_x / R) + aerodynamic Magnus spin
      const rollWx = ball.vel.z / BALL_RADIUS + ball.spin.x;
      const rollWy = ball.spin.y;
      const rollWz = -ball.vel.x / BALL_RADIUS + ball.spin.z;
      const angularSpeed = Math.hypot(rollWx, rollWy, rollWz);
      if (angularSpeed > 0.02) {
        _spinAxis.set(rollWx / angularSpeed, rollWy / angularSpeed, rollWz / angularSpeed);
        ballSpinMesh.rotateOnWorldAxis(_spinAxis, angularSpeed * dt);
      }

      // Elastic squash-and-stretch on powerful shots, headers & ground bounces
      if (ball.impactDeform > 0.01) {
        const stretch = 1 + ball.impactDeform * 0.22;
        const squash = 1 / Math.sqrt(stretch);
        ballDeformGroup.scale.set(stretch, squash, squash);
      } else {
        ballDeformGroup.scale.set(1, 1, 1);
      }

      ballRibbon.update(ball.pos, ball.vel, ball.activePassType);

      const heightAboveTurf = Math.max(0, ball.pos.y - BALL_RADIUS);
      const shadowScale = 1.0 + Math.min(heightAboveTurf * 0.18, 1.3);
      ballShadow.position.set(ball.pos.x, 0.018, ball.pos.z);
      ballShadow.scale.set(shadowScale, shadowScale, 1);
      (ballShadow.material as THREE.MeshBasicMaterial).opacity = Math.max(
        0.2,
        0.86 - heightAboveTurf * 0.11
      );

      // Update Subtle Tactical Pass Vector Line (strictly for user's team passes)
      if (
        ball.passLineTimer > 0 &&
        ball.activePassType &&
        ball.lastTouchTeam === TeamSide.HOME
      ) {
        passLine.visible = true;
        const posArr = passLineGeo.attributes.position.array as Float32Array;
        posArr[0] = ball.pos.x;
        posArr[1] = 0.045;
        posArr[2] = ball.pos.z;
        posArr[3] = ball.passTarget.x;
        posArr[4] = 0.045;
        posArr[5] = ball.passTarget.z;
        passLineGeo.attributes.position.needsUpdate = true;

        const lineHex =
          ball.activePassType === ActionType.THROUGH_BALL
            ? 0x00f5d4
            : ball.activePassType === ActionType.LOB_PASS
              ? 0x38bdf8
              : ball.activePassType === ActionType.SHOOT ||
                  ball.activePassType === ActionType.HEADER_SHOT
                ? 0xfbbf24
                : 0x34d399;
        passLineMat.color.setHex(lineHex);
        passLineMat.opacity = Math.min(0.42, ball.passLineTimer * 0.75);
      } else {
        passLine.visible = false;
      }

      // Update Aerial Landing Drop-Zone Ring (guides 3D jumping headers & chest traps!)
      if (ball.aerialLandingPos && ball.ownerId === null) {
        aerialDropRing.visible = true;
        aerialDropRing.position.set(
          ball.aerialLandingPos.x,
          0.032,
          ball.aerialLandingPos.z
        );
        const pulse = 0.82 + Math.sin(elapsed * 11) * 0.16;
        aerialDropRing.scale.set(pulse, pulse, 1);
      } else {
        aerialDropRing.visible = false;
      }

      leftGoal.netUniforms.uTime.value = elapsed;
      rightGoal.netUniforms.uTime.value = elapsed;
      leftGoal.netUniforms.uRipple.value =
        engineState.goalNetRipple.side === TeamSide.HOME
          ? engineState.goalNetRipple.timer
          : 0;
      rightGoal.netUniforms.uRipple.value =
        engineState.goalNetRipple.side === TeamSide.AWAY
          ? engineState.goalNetRipple.timer
          : 0;

      for (let i = 0; i < stadiumArch.flags.length; i++) {
        stadiumArch.flags[i].rotation.y = Math.sin(elapsed * 3.2 + i) * 0.25;
      }

      particles.update(dt);

      // Zero-Slide Broadcast Fluid-Head Camera:
      // Locks dead-still when players stop, shield, pivot, or stand at kickoff; glides smoothly during play
      if (appMode === 'title') {
        camInitialized = false;
        const orbitAngle = elapsed * 0.08;
        _camTargetPos.set(
          Math.sin(orbitAngle) * 21,
          19.2 + Math.sin(elapsed * 0.18) * 1.8,
          Math.cos(orbitAngle) * 26
        );
        _camLookTarget.set(Math.cos(orbitAngle) * 3.5, 0.8, 0);
        smoothDampVec3(currentCamPos, _camTargetPos, camPosVelocity, 0.85, 8.0, dt);
        smoothDampVec3(currentLookAt, _camLookTarget, camLookVelocity, 0.85, 8.0, dt);
      } else {
        const controlled = engineState.players.find(
          (p) => p.id === engineState.controlledPlayerId
        );
        const owner =
          ball.ownerId !== null
            ? engineState.players.find((p) => p.id === ball.ownerId) || null
            : null;

        // Track ball carrier's body center (not foot-dribble offset) so pivoting/shielding never wiggles camera
        const subjectX = owner ? owner.pos.x + owner.vel.x * 0.14 : ball.pos.x;
        const subjectZ = owner ? owner.pos.z + owner.vel.z * 0.14 : ball.pos.z;
        const subjectSpeed = owner
          ? Math.hypot(owner.vel.x, owner.vel.z)
          : Math.hypot(ball.vel.x, ball.vel.z);
        const ctrlSpeed = controlled ? Math.hypot(controlled.vel.x, controlled.vel.z) : 0;

        if (!camInitialized) {
          if (controlled) {
            smoothedControlledPos.set(controlled.pos.x, 0, controlled.pos.z);
          } else {
            smoothedControlledPos.set(subjectX, 0, subjectZ);
          }
        } else if (controlled) {
          // Only update controlled anchor when moving or after switch; crisp exponential settle
          const pBlend = 1 - Math.exp(-5.5 * dt);
          smoothedControlledPos.x += (controlled.pos.x - smoothedControlledPos.x) * pBlend;
          smoothedControlledPos.z += (controlled.pos.z - smoothedControlledPos.z) * pBlend;
        }

        const rawFocusX = subjectX * 0.82 + smoothedControlledPos.x * 0.18;
        const rawFocusZ = subjectZ * 0.82 + smoothedControlledPos.z * 0.18;

        if (!camInitialized) {
          settledFocusAnchor.set(rawFocusX, 0, rawFocusZ);
        } else {
          // Stationary camera deadzone: ignore micro-pivots < 0.18m when play is standing still!
          const focusDelta = Math.hypot(
            rawFocusX - settledFocusAnchor.x,
            rawFocusZ - settledFocusAnchor.z
          );
          const maxActiveSpeed = Math.max(subjectSpeed, ctrlSpeed);
          if (maxActiveSpeed > 0.24 || focusDelta > 0.18) {
            settledFocusAnchor.set(rawFocusX, 0, rawFocusZ);
          }
        }

        const clampedX = THREE.MathUtils.clamp(settledFocusAnchor.x, -37, 37);
        const clampedZ = THREE.MathUtils.clamp(settledFocusAnchor.z, -20, 20);

        const targetZoomMult =
          1 - THREE.MathUtils.smoothstep(Math.abs(settledFocusAnchor.x), 28, 48) * 0.08;
        if (!camInitialized) {
          smoothedZoomMult = targetZoomMult;
        } else if (Math.abs(targetZoomMult - smoothedZoomMult) > 0.002) {
          smoothedZoomMult += (targetZoomMult - smoothedZoomMult) * (1 - Math.exp(-3.5 * dt));
        }

        if (cameraPreset === CameraPreset.HYBRID_TOPDOWN) {
          _camTargetPos.set(
            clampedX,
            23.0 * smoothedZoomMult,
            clampedZ + 20.0 * smoothedZoomMult
          );
          _camLookTarget.set(clampedX, 0.72, clampedZ - 1.1);
        } else {
          _camTargetPos.set(
            clampedX * 0.94,
            15.6 * smoothedZoomMult,
            clampedZ + 21.4 * smoothedZoomMult
          );
          _camLookTarget.set(clampedX, 0.95, clampedZ - 1.8);
        }

        if (!camInitialized) {
          currentCamPos.copy(_camTargetPos);
          currentLookAt.copy(_camLookTarget);
          camPosVelocity.set(0, 0, 0);
          camLookVelocity.set(0, 0, 0);
          camInitialized = true;
        } else {
          smoothDampVec3(currentCamPos, _camTargetPos, camPosVelocity, 0.32, 12.5, dt);
          smoothDampVec3(currentLookAt, _camLookTarget, camLookVelocity, 0.28, 13.0, dt);

          // Hard lock to exact rest when within 8mm so camera never creeps after stopping
          if (currentCamPos.distanceToSquared(_camTargetPos) < 0.000064) {
            currentCamPos.copy(_camTargetPos);
            camPosVelocity.set(0, 0, 0);
          }
          if (currentLookAt.distanceToSquared(_camLookTarget) < 0.000064) {
            currentLookAt.copy(_camLookTarget);
            camLookVelocity.set(0, 0, 0);
          }
        }
      }

      const shake = engineState.cameraTrauma * engineState.cameraTrauma;
      const shakeX = shake > 0.001 ? Math.sin(elapsed * 42) * shake * 0.14 : 0;
      const shakeY = shake > 0.001 ? Math.cos(elapsed * 47) * shake * 0.1 : 0;

      camera.position.set(
        currentCamPos.x + shakeX,
        currentCamPos.y + shakeY,
        currentCamPos.z
      );
      camera.lookAt(currentLookAt);

      renderer.render(scene, camera);
    },
    dispose() {
      resizeObserver.disconnect();
      grassPitch.dispose();
      ballRibbon.dispose();
      particles.dispose();
      ballTextures.albedo.dispose();
      ballTextures.bump.dispose();
      stadiumArch.ledTex.dispose();
      stadiumArch.crowdTex.dispose();
      envRT.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    },
  };
}
