import * as THREE from 'three';
import {
  KINETIC_PITCH_QUEUE_CAPACITY,
  KineticPitchVfxKind,
  RealismRuntime,
  VFX_QUEUE_CAPACITY,
  VfxKind,
} from '../game/realismRuntime';
import phase2Presets from '../upgrades/ui10/03_00_ui10Phase2StaticPresets.json';
import { clampUi10 } from '../upgrades/ui10/designerCore';
import {
  EnhancedParticleKind,
  UI10_KINETIC_CHEVRON_CAPACITY,
  UI10_KINETIC_RIBBON_CAPACITY,
  UI10_KINETIC_RING_CAPACITY,
  UI10_PARTICLE_POOL_CAPACITY,
} from '../upgrades/ui10/designerTypes';

// MODULE: src/upgrades/ui10/vfx/kineticPitchShaders.ts
const UI10_KINETIC_ARC_CAPACITY = 48;

export interface InstancedKineticMeshBundle {
  mesh: THREE.InstancedMesh;
  colorAttr: THREE.InstancedBufferAttribute;
  alphaAttr: THREE.InstancedBufferAttribute;
  styleAttr: THREE.InstancedBufferAttribute;
}

export function createFlatAerodynamicChevronGeometry(): THREE.BufferGeometry {
  const positions = new Float32Array([
    0.46, 0, 0.0,
    -0.22, 0, -0.38,
    -0.04, 0, 0.0,
    -0.22, 0, 0.38,
    -0.40, 0, -0.28,
    -0.40, 0, 0.28,
  ]);
  const uvs = new Float32Array([
    1.0, 0.5,
    0.2, 0.0,
    0.55, 0.5,
    0.2, 1.0,
    0.0, 0.12,
    0.0, 0.88,
  ]);
  const normals = new Float32Array([
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
  ]);
  const indices = new Uint16Array([0, 2, 1, 1, 2, 4, 0, 3, 2, 2, 3, 5]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  return geo;
}

export function createTacticalSectorArcGeometry(): THREE.BufferGeometry {
  const geo = new THREE.RingGeometry(0.58, 1.0, 24, 1, -0.58, 1.16);
  geo.rotateX(-Math.PI * 0.5);
  return geo;
}

export function createInstancedKineticPitchMesh(
  baseGeo: THREE.BufferGeometry,
  capacity: number,
  fragmentMode: 'ring' | 'chevron' | 'ribbon' | 'arc',
  renderOrder: number
): InstancedKineticMeshBundle {
  const geo = baseGeo.clone();
  const colors = new Float32Array(capacity * 3);
  const alphas = new Float32Array(capacity);
  const styles = new Float32Array(capacity);

  const colorAttr = new THREE.InstancedBufferAttribute(colors, 3);
  colorAttr.setUsage(THREE.DynamicDrawUsage);
  const alphaAttr = new THREE.InstancedBufferAttribute(alphas, 1);
  alphaAttr.setUsage(THREE.DynamicDrawUsage);
  const styleAttr = new THREE.InstancedBufferAttribute(styles, 1);
  styleAttr.setUsage(THREE.DynamicDrawUsage);

  geo.setAttribute('aInstColor', colorAttr);
  geo.setAttribute('aInstAlpha', alphaAttr);
  geo.setAttribute('aInstStyle', styleAttr);

  const modeBody =
    fragmentMode === 'ring'
      ? `float radial = clamp((length(vUv - vec2(0.5)) - 0.36) / 0.14, 0.0, 1.0);
         float rim = sin(radial * 3.14159265);
         float sharp = mix(pow(rim, 1.35), smoothstep(0.25, 0.95, rim), clamp(vStyle * 0.33, 0.0, 1.0));
         float outA = vAlpha * sharp;`
      : fragmentMode === 'chevron'
        ? `float edgeFade = smoothstep(0.0, 0.22, vUv.x) * (0.72 + 0.28 * vUv.x);
           float outA = vAlpha * edgeFade;`
        : fragmentMode === 'ribbon'
          ? `float along = sin(clamp(vUv.x, 0.0, 1.0) * 3.14159265);
             float across = 1.0 - abs(vUv.y * 2.0 - 1.0);
             float core = pow(clamp(across, 0.0, 1.0), mix(1.4, 0.85, clamp(vStyle, 0.0, 1.0)));
             float outA = vAlpha * along * core;`
          : `float angFade = sin(clamp(vUv.x, 0.0, 1.0) * 3.14159265);
             float radFade = sin(clamp(vUv.y, 0.0, 1.0) * 3.14159265);
             float outA = vAlpha * pow(angFade, 0.65) * radFade;`;

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    vertexShader: `
      attribute vec3 aInstColor;
      attribute float aInstAlpha;
      attribute float aInstStyle;
      varying vec2 vUv;
      varying vec3 vColor;
      varying float vAlpha;
      varying float vStyle;
      void main() {
        vUv = uv;
        vColor = aInstColor;
        vAlpha = aInstAlpha;
        vStyle = aInstStyle;
        vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      varying vec3 vColor;
      varying float vAlpha;
      varying float vStyle;
      void main() {
        if (vAlpha <= 0.004) discard;
        ${modeBody}
        if (outA <= 0.004) discard;
        gl_FragColor = vec4(vColor, clamp(outA, 0.0, 0.95));
      }
    `,
  });

  const mesh = new THREE.InstancedMesh(geo, mat, capacity);
  mesh.frustumCulled = false;
  mesh.renderOrder = renderOrder;
  mesh.visible = true;
  return { mesh, colorAttr, alphaAttr, styleAttr };
}

// MODULE: src/upgrades/ui10/vfx/multiParticlePool.ts
interface ParticleProfileSpec {
  id: number;
  code: string;
  hex: number;
  gravity: number;
  drag: number;
  stretch: number;
  scale: number;
  minLife: number;
  maxLife: number;
  bounce: number;
}

const PARTICLE_PROFILES: readonly ParticleProfileSpec[] = phase2Presets.particleProfiles;

function mapLegacyVfxKindToEnhanced(kind: VfxKind): EnhancedParticleKind {
  switch (kind) {
    case VfxKind.DIVOT:
      return EnhancedParticleKind.DIVOT_SOIL;
    case VfxKind.WATER:
      return EnhancedParticleKind.WATER_SPRAY;
    case VfxKind.CRUMB:
      return EnhancedParticleKind.RUBBER_CRUMB_4G;
    case VfxKind.BURST:
      return EnhancedParticleKind.STRIKE_SHOCK_SPARK;
    case VfxKind.MIST:
      return EnhancedParticleKind.BREATH_MIST_VAPOR;
    case VfxKind.SPARK:
      return EnhancedParticleKind.POST_CLANG_SPARK;
    default:
      return EnhancedParticleKind.DIVOT_SOIL;
  }
}

const _upAxis = new THREE.Vector3(0, 1, 0);
const _velAxisScratch = new THREE.Vector3();
const _alignQuatScratch = new THREE.Quaternion();
const _eulerQuatScratch = new THREE.Quaternion();
const _eulerScratch = new THREE.Euler();

// MODULE: src/three/VfxEmitters.ts
export type SkidStampCallback = (
  x: number,
  z: number,
  vx: number,
  vz: number,
  intensity: number
) => void;

export class MultiEmitterVfxPool {
  public readonly mesh: THREE.InstancedMesh;
  private cursor = 0;

  private readonly posX = new Float32Array(UI10_PARTICLE_POOL_CAPACITY);
  private readonly posY = new Float32Array(UI10_PARTICLE_POOL_CAPACITY);
  private readonly posZ = new Float32Array(UI10_PARTICLE_POOL_CAPACITY);
  private readonly velX = new Float32Array(UI10_PARTICLE_POOL_CAPACITY);
  private readonly velY = new Float32Array(UI10_PARTICLE_POOL_CAPACITY);
  private readonly velZ = new Float32Array(UI10_PARTICLE_POOL_CAPACITY);
  private readonly rotX = new Float32Array(UI10_PARTICLE_POOL_CAPACITY);
  private readonly rotY = new Float32Array(UI10_PARTICLE_POOL_CAPACITY);
  private readonly spin = new Float32Array(UI10_PARTICLE_POOL_CAPACITY);
  private readonly baseScale = new Float32Array(UI10_PARTICLE_POOL_CAPACITY);
  private readonly stretchFactor = new Float32Array(UI10_PARTICLE_POOL_CAPACITY);
  private readonly dragRate = new Float32Array(UI10_PARTICLE_POOL_CAPACITY);
  private readonly grav = new Float32Array(UI10_PARTICLE_POOL_CAPACITY);
  private readonly bounceRest = new Float32Array(UI10_PARTICLE_POOL_CAPACITY);
  private readonly life = new Float32Array(UI10_PARTICLE_POOL_CAPACITY);
  private readonly maxLife = new Float32Array(UI10_PARTICLE_POOL_CAPACITY);
  private readonly kindArr = new Uint8Array(UI10_PARTICLE_POOL_CAPACITY);

  private readonly dummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();
  private seed = 7331;

  constructor() {
    const geo = new THREE.OctahedronGeometry(0.062, 0);
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.38,
      metalness: 0.14,
      emissive: new THREE.Color(0x111827),
      emissiveIntensity: 0.18,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, UI10_PARTICLE_POOL_CAPACITY);
    this.mesh.frustumCulled = false;
    this.clear();
  }

  private rand(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return (this.seed - 1) / 2147483646;
  }

  public clear(): void {
    this.life.fill(0);
    this.dummy.position.set(0, -12, 0);
    this.dummy.scale.set(0, 0, 0);
    this.dummy.updateMatrix();
    for (let i = 0; i < UI10_PARTICLE_POOL_CAPACITY; i++) {
      this.mesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public spawnEnhancedBurst(
    kind: EnhancedParticleKind,
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    scale: number,
    count: number,
    overrideHex?: number
  ): void {
    const prof = PARTICLE_PROFILES[kind] || PARTICLE_PROFILES[0];
    const baseHex = overrideHex !== undefined ? overrideHex : prof.hex;
    const safeCount = Math.max(0, Math.min(48, count | 0));
    if (safeCount === 0) return;

    const isSpark =
      kind === EnhancedParticleKind.STRIKE_SHOCK_SPARK ||
      kind === EnhancedParticleKind.POST_CLANG_SPARK;
    const isVapor = kind === EnhancedParticleKind.BREATH_MIST_VAPOR;
    const isConfetti =
      kind === EnhancedParticleKind.GOAL_CONFETTI_GOLD ||
      kind === EnhancedParticleKind.GOAL_CONFETTI_TEAM;

    for (let k = 0; k < safeCount; k++) {
      const idx = this.cursor;
      this.cursor = (this.cursor + 1) % UI10_PARTICLE_POOL_CAPACITY;

      const ang = (k / safeCount) * Math.PI * 2.0 + this.rand() * 0.85;
      const spreadMult = isSpark ? 2.55 : isConfetti ? 3.2 : isVapor ? 0.55 : 1.55;
      const radialSpd = (0.45 + this.rand() * 1.35) * spreadMult;

      this.posX[idx] = x + (this.rand() - 0.5) * (isConfetti ? 0.85 : 0.14);
      this.posY[idx] = Math.max(0.035, y + (this.rand() - 0.5) * 0.08);
      this.posZ[idx] = z + (this.rand() - 0.5) * (isConfetti ? 0.85 : 0.14);

      this.velX[idx] = vx + Math.cos(ang) * radialSpd;
      this.velY[idx] = isVapor
        ? vy + 0.35 + this.rand() * 0.45
        : Math.max(0.35, vy + (0.55 + this.rand() * 1.45) * (isConfetti ? 2.1 : 1.45));
      this.velZ[idx] = vz + Math.sin(ang) * radialSpd;

      this.rotX[idx] = this.rand() * Math.PI * 2.0;
      this.rotY[idx] = this.rand() * Math.PI * 2.0;
      this.spin[idx] = (this.rand() - 0.5) * (isConfetti ? 20.0 : 13.5);

      this.baseScale[idx] = Math.max(0.02, scale) * prof.scale * (0.68 + this.rand() * 0.64);
      this.stretchFactor[idx] = prof.stretch;
      this.dragRate[idx] = prof.drag;
      this.grav[idx] = prof.gravity;
      this.bounceRest[idx] = prof.bounce;
      this.maxLife[idx] = prof.minLife + this.rand() * (prof.maxLife - prof.minLife);
      this.life[idx] = this.maxLife[idx];
      this.kindArr[idx] = kind;

      this.tmpColor.setHex(baseHex);
      if (!isSpark) {
        const lumJitter = (this.rand() - 0.5) * 0.12;
        this.tmpColor.offsetHSL(0, 0, lumJitter);
      }
      this.mesh.setColorAt(idx, this.tmpColor);
    }

    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
  }

  public spawnBurst(
    kind: VfxKind,
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    scale: number,
    count: number
  ): void {
    // Suppress black rubber crumbs; emit clean fresh green cut-grass flecks on sprinting cleat push-offs (zero dark mud!)
    if (kind === VfxKind.CRUMB) {
      return;
    }
    if (kind === VfxKind.DIVOT) {
      const bladeCount = Math.min(
        13,
        Math.max(4, Math.round(count * (0.68 + Math.min(1.4, scale) * 0.62)))
      );
      this.spawnEnhancedBurst(
        EnhancedParticleKind.GRASS_BLADE_CLIP,
        x,
        y,
        z,
        vx,
        vy,
        vz,
        scale * 0.74,
        bladeCount,
        0x3f9133
      );
      if (scale >= 0.86) {
        this.spawnEnhancedBurst(
          EnhancedParticleKind.WATER_SPRAY,
          x,
          y + 0.03,
          z,
          vx * 0.72,
          vy * 0.85,
          vz * 0.72,
          scale * 0.52,
          Math.min(5, Math.max(2, Math.round(scale * 3))),
          0xdbf3e6
        );
      }
      return;
    }
    const enhanced = mapLegacyVfxKindToEnhanced(kind);
    this.spawnEnhancedBurst(enhanced, x, y, z, vx, vy, vz, scale, count);
  }

  public spawnGoalConfettiCannon(goalWorldX: number, teamPrimaryHex: number): void {
    for (const zOff of [-5.4, 0.0, 5.4]) {
      this.spawnEnhancedBurst(
        EnhancedParticleKind.GOAL_CONFETTI_GOLD,
        goalWorldX,
        1.15,
        zOff,
        -Math.sign(goalWorldX || 1) * 2.4,
        5.8,
        0,
        0.13,
        18
      );
      this.spawnEnhancedBurst(
        EnhancedParticleKind.GOAL_CONFETTI_TEAM,
        goalWorldX,
        1.35,
        zOff * 0.75,
        -Math.sign(goalWorldX || 1) * 2.1,
        5.2,
        0,
        0.13,
        16,
        teamPrimaryHex
      );
    }
  }

  public spawnAthleteBreathVapor(
    headX: number,
    headY: number,
    headZ: number,
    fwdX: number,
    fwdZ: number,
    exertion01: number
  ): void {
    const e = clampUi10(exertion01, 0, 1);
    if (e < 0.25) return;
    this.spawnEnhancedBurst(
      EnhancedParticleKind.BREATH_MIST_VAPOR,
      headX + fwdX * 0.18,
      headY - 0.04,
      headZ + fwdZ * 0.18,
      fwdX * (0.65 + e * 0.85),
      0.22,
      fwdZ * (0.65 + e * 0.85),
      0.065 + e * 0.035,
      e > 0.7 ? 3 : 2
    );
  }

  public consumeRuntimeQueue(rt: RealismRuntime, isReplayMode: boolean): void {
    if (isReplayMode) return;
    while (rt.vfxCount > 0) {
      const idx = rt.vfxHead;
      const kind = rt.vfxKind[idx] as VfxKind;
      const count =
        kind === VfxKind.BURST || kind === VfxKind.SPARK
          ? 14
          : kind === VfxKind.WATER || kind === VfxKind.MIST
            ? 10
            : 7;

      this.spawnBurst(
        kind,
        rt.vfxX[idx],
        rt.vfxY[idx],
        rt.vfxZ[idx],
        rt.vfxVx[idx],
        rt.vfxVy[idx],
        rt.vfxVz[idx],
        rt.vfxScale[idx],
        count
      );
      rt.vfxHead = (idx + 1) % VFX_QUEUE_CAPACITY;
      rt.vfxCount--;
    }
  }

  public update(dt: number): void {
    if (dt <= 0) return;
    let dirty = false;

    for (let i = 0; i < UI10_PARTICLE_POOL_CAPACITY; i++) {
      if (this.life[i] <= 0) continue;
      dirty = true;
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.dummy.position.set(0, -12, 0);
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.mesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      const damp = Math.exp(-this.dragRate[i] * dt);
      this.velX[i] *= damp;
      this.velZ[i] *= damp;
      this.velY[i] -= this.grav[i] * dt;

      this.posX[i] += this.velX[i] * dt;
      this.posY[i] += this.velY[i] * dt;
      this.posZ[i] += this.velZ[i] * dt;

      if (this.posY[i] < 0.025) {
        this.posY[i] = 0.025;
        if (this.velY[i] < 0) {
          this.velY[i] = -this.velY[i] * this.bounceRest[i];
          this.velX[i] *= 0.72;
          this.velZ[i] *= 0.72;
        }
      }

      this.rotX[i] += this.spin[i] * dt;
      this.rotY[i] += this.spin[i] * 0.72 * dt;

      const lifeRatio = clampUi10(this.life[i] / Math.max(1e-4, this.maxLife[i]), 0, 1);
      const kind = this.kindArr[i] as EnhancedParticleKind;
      const isVapor = kind === EnhancedParticleKind.BREATH_MIST_VAPOR;
      const envScale = isVapor
        ? Math.sin(lifeRatio * Math.PI) * (1.35 - 0.35 * lifeRatio)
        : Math.pow(lifeRatio, 0.72);
      const s = Math.max(0.002, envScale * this.baseScale[i]);

      const vx = this.velX[i];
      const vy = this.velY[i];
      const vz = this.velZ[i];
      const speed = Math.hypot(vx, vy, vz);

      this.dummy.position.set(this.posX[i], this.posY[i], this.posZ[i]);

      if (speed > 0.35 && this.stretchFactor[i] > 1.12 && !isVapor) {
        _velAxisScratch.set(vx / speed, vy / speed, vz / speed);
        _alignQuatScratch.setFromUnitVectors(_upAxis, _velAxisScratch);
        _eulerScratch.set(0, this.rotY[i], 0);
        _eulerQuatScratch.setFromEuler(_eulerScratch);
        this.dummy.quaternion.copy(_alignQuatScratch).multiply(_eulerQuatScratch);

        const stretchMult = Math.min(3.1, 1.0 + speed * 0.095 * this.stretchFactor[i]);
        const invCross = 1.0 / Math.sqrt(stretchMult);
        this.dummy.scale.set(s * invCross, s * stretchMult, s * invCross);
      } else {
        this.dummy.rotation.set(this.rotX[i], this.rotY[i], 0);
        const flatZ =
          kind === EnhancedParticleKind.GOAL_CONFETTI_GOLD ||
          kind === EnhancedParticleKind.GOAL_CONFETTI_TEAM
            ? 0.22
            : 0.78;
        this.dummy.scale.set(s, s * flatZ, s);
      }

      this.dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this.dummy.matrix);
    }

    if (dirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

export class KineticPitchVfxPool {
  public readonly group = new THREE.Group();

  private readonly rings: InstancedKineticMeshBundle;
  private readonly chevrons: InstancedKineticMeshBundle;
  private readonly ribbons: InstancedKineticMeshBundle;
  private readonly arcs: InstancedKineticMeshBundle;

  private ringCursor = 0;
  private readonly ringKind = new Uint8Array(UI10_KINETIC_RING_CAPACITY);
  private readonly ringX = new Float32Array(UI10_KINETIC_RING_CAPACITY);
  private readonly ringZ = new Float32Array(UI10_KINETIC_RING_CAPACITY);
  private readonly ringRadius = new Float32Array(UI10_KINETIC_RING_CAPACITY);
  private readonly ringLife = new Float32Array(UI10_KINETIC_RING_CAPACITY);
  private readonly ringMaxLife = new Float32Array(UI10_KINETIC_RING_CAPACITY);

  private chevCursor = 0;
  private readonly chevX = new Float32Array(UI10_KINETIC_CHEVRON_CAPACITY);
  private readonly chevZ = new Float32Array(UI10_KINETIC_CHEVRON_CAPACITY);
  private readonly chevYaw = new Float32Array(UI10_KINETIC_CHEVRON_CAPACITY);
  private readonly chevRadius = new Float32Array(UI10_KINETIC_CHEVRON_CAPACITY);
  private readonly chevLife = new Float32Array(UI10_KINETIC_CHEVRON_CAPACITY);
  private readonly chevMaxLife = new Float32Array(UI10_KINETIC_CHEVRON_CAPACITY);

  private ribCursor = 0;
  private readonly ribKind = new Uint8Array(UI10_KINETIC_RIBBON_CAPACITY);
  private readonly ribMidX = new Float32Array(UI10_KINETIC_RIBBON_CAPACITY);
  private readonly ribMidY = new Float32Array(UI10_KINETIC_RIBBON_CAPACITY);
  private readonly ribMidZ = new Float32Array(UI10_KINETIC_RIBBON_CAPACITY);
  private readonly ribYaw = new Float32Array(UI10_KINETIC_RIBBON_CAPACITY);
  private readonly ribLen = new Float32Array(UI10_KINETIC_RIBBON_CAPACITY);
  private readonly ribWidth = new Float32Array(UI10_KINETIC_RIBBON_CAPACITY);
  private readonly ribLife = new Float32Array(UI10_KINETIC_RIBBON_CAPACITY);
  private readonly ribMaxLife = new Float32Array(UI10_KINETIC_RIBBON_CAPACITY);

  private arcCursor = 0;
  private readonly arcX = new Float32Array(UI10_KINETIC_ARC_CAPACITY);
  private readonly arcZ = new Float32Array(UI10_KINETIC_ARC_CAPACITY);
  private readonly arcYaw = new Float32Array(UI10_KINETIC_ARC_CAPACITY);
  private readonly arcRadius = new Float32Array(UI10_KINETIC_ARC_CAPACITY);
  private readonly arcLife = new Float32Array(UI10_KINETIC_ARC_CAPACITY);
  private readonly arcMaxLife = new Float32Array(UI10_KINETIC_ARC_CAPACITY);

  private readonly dummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();

  constructor() {
    const ringGeo = new THREE.RingGeometry(0.72, 1.0, 36);
    ringGeo.rotateX(-Math.PI * 0.5);
    this.rings = createInstancedKineticPitchMesh(ringGeo, UI10_KINETIC_RING_CAPACITY, 'ring', 2);
    ringGeo.dispose();

    const chevGeo = createFlatAerodynamicChevronGeometry();
    this.chevrons = createInstancedKineticPitchMesh(chevGeo, UI10_KINETIC_CHEVRON_CAPACITY, 'chevron', 3);
    chevGeo.dispose();

    const ribGeo = new THREE.PlaneGeometry(1, 1);
    ribGeo.rotateX(-Math.PI * 0.5);
    this.ribbons = createInstancedKineticPitchMesh(ribGeo, UI10_KINETIC_RIBBON_CAPACITY, 'ribbon', 2);
    ribGeo.dispose();

    const arcGeo = createTacticalSectorArcGeometry();
    this.arcs = createInstancedKineticPitchMesh(arcGeo, UI10_KINETIC_ARC_CAPACITY, 'arc', 2);
    arcGeo.dispose();

    this.group.add(this.rings.mesh, this.chevrons.mesh, this.ribbons.mesh, this.arcs.mesh);
    this.group.visible = false;
    this.rings.mesh.visible = false;
    this.chevrons.mesh.visible = false;
    this.ribbons.mesh.visible = false;
    this.arcs.mesh.visible = false;
    this.clear();
  }

  public clear(): void {
    this.ringLife.fill(0);
    this.chevLife.fill(0);
    this.ribLife.fill(0);
    this.arcLife.fill(0);

    this.group.visible = false;
    this.rings.mesh.visible = false;
    this.chevrons.mesh.visible = false;
    this.ribbons.mesh.visible = false;
    this.arcs.mesh.visible = false;

    this.dummy.position.set(0, -10, 0);
    this.dummy.rotation.set(0, 0, 0);
    this.dummy.scale.set(0, 0, 0);
    this.dummy.updateMatrix();

    const resetBundle = (b: InstancedKineticMeshBundle, cap: number): void => {
      for (let i = 0; i < cap; i++) {
        b.mesh.setMatrixAt(i, this.dummy.matrix);
        b.alphaAttr.setX(i, 0);
      }
      b.mesh.instanceMatrix.needsUpdate = true;
      b.alphaAttr.needsUpdate = true;
    };

    resetBundle(this.rings, UI10_KINETIC_RING_CAPACITY);
    resetBundle(this.chevrons, UI10_KINETIC_CHEVRON_CAPACITY);
    resetBundle(this.ribbons, UI10_KINETIC_RIBBON_CAPACITY);
    resetBundle(this.arcs, UI10_KINETIC_ARC_CAPACITY);
  }

  public spawnRing(
    _kind: KineticPitchVfxKind,
    _x: number,
    _z: number,
    _radius: number,
    _duration: number,
    _colorHex: number
  ): void {
    // Pitch ground laser circles/rings disabled per user request
  }

  public spawnChevron(
    _x: number,
    _z: number,
    _yaw: number,
    _radius: number,
    _duration: number,
    _colorHex: number
  ): void {
    // Pitch ground laser chevrons disabled per user request
  }

  public spawnRibbon(
    _kind: KineticPitchVfxKind,
    _startX: number,
    _startZ: number,
    _endX: number,
    _endZ: number,
    _fallbackYaw: number,
    _widthM: number,
    _duration: number,
    _colorHex: number,
    _elevationY = 0.032
  ): void {
    // Pitch ground laser ribbons disabled per user request
  }

  public spawnTacticalArc(
    _x: number,
    _z: number,
    _yaw: number,
    _radius: number,
    _duration: number,
    _colorHex: number
  ): void {
    // Pitch ground tactical laser arcs disabled per user request
  }

  public consumeRuntimeQueue(
    rt: RealismRuntime,
    isReplayMode: boolean,
    onSkid?: SkidStampCallback
  ): void {
    if (isReplayMode) return;

    while (rt.kpCount > 0) {
      const idx = rt.kpHead;
      const kind = rt.kpKind[idx] as KineticPitchVfxKind;
      const x = rt.kpX[idx];
      const z = rt.kpZ[idx];
      const endX = rt.kpEndX[idx];
      const endZ = rt.kpEndZ[idx];
      const yaw = rt.kpYaw[idx];
      const radius = Math.max(0.20, rt.kpRadius[idx]);

      rt.kpHead = (idx + 1) % KINETIC_PITCH_QUEUE_CAPACITY;
      rt.kpCount--;

      // Keep physical soil cleat scuff stamping on grass while suppressing all glowing ground laser VFX
      if (kind === KineticPitchVfxKind.SKID_DECAL && onSkid) {
        const dx = endX - x;
        const dz = endZ - z;
        const segDist = Math.hypot(dx, dz);
        const effYaw = segDist > 0.08 ? Math.atan2(dz, dx) : yaw;
        onSkid(
          x,
          z,
          Math.cos(effYaw) * 4.5,
          Math.sin(effYaw) * 4.5,
          Math.min(0.88, 0.42 + radius * 0.26)
        );
      }
    }
  }

  public update(_dt: number): void {
    this.group.visible = false;
    this.rings.mesh.visible = false;
    this.chevrons.mesh.visible = false;
    this.ribbons.mesh.visible = false;
    this.arcs.mesh.visible = false;
  }

  public dispose(): void {
    for (const b of [this.rings, this.chevrons, this.ribbons, this.arcs]) {
      b.mesh.geometry.dispose();
      (b.mesh.material as THREE.Material).dispose();
    }
  }
}
