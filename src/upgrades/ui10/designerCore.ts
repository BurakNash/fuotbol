import {
  ActionType,
  MatchEngineState,
  PlayerAnimAction,
  PlayerRole,
  PlayerState,
  TeamSide,
} from '../../game/types';
import * as U from './designerTypes';

export function clampUi10(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function wrapAngleUi10(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2.0;
  while (a < -Math.PI) a += Math.PI * 2.0;
  return a;
}

export function getCanonicalSlotUi10(p: PlayerState): number {
  const idx = p.index < 0 ? 0 : p.index > 10 ? 10 : p.index;
  return (p.team === TeamSide.HOME ? 0 : 11) + idx;
}

export function nextVisualRand01ZeroGC(rt: U.Ui10VisualDynamicsRuntimeSoA): number {
  let t = (rt.prngState = (rt.prngState + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296.0;
}

export function encodeAnimActionOrdinal(action: PlayerAnimAction): number {
  switch (action) {
    case PlayerAnimAction.PASS_LOW: return 1;
    case PlayerAnimAction.PASS_LOB: return 2;
    case PlayerAnimAction.SHOOT: return 3;
    case PlayerAnimAction.VOLLEY: return 4;
    case PlayerAnimAction.BICYCLE_KICK: return 5;
    case PlayerAnimAction.HEADER: return 6;
    case PlayerAnimAction.TRAP: return 7;
    case PlayerAnimAction.LIGHT_TACKLE: return 8;
    case PlayerAnimAction.SLIDE_TACKLE: return 9;
    case PlayerAnimAction.GK_SAVE_DIVE: return 10;
    case PlayerAnimAction.GK_HOLD: return 11;
    case PlayerAnimAction.GK_THROW: return 12;
    case PlayerAnimAction.GK_PUNT: return 13;
    default: return 0;
  }
}

export function createUi10VisualDynamicsRuntimeSoA(
  isSoftwareGl = false
): U.Ui10VisualDynamicsRuntimeSoA {
  const N = U.UI10_PLAYER_SLOTS;
  const S = U.UI10_SCUFF_RING_CAPACITY;
  const strikeSigns = new Int8Array(N).fill(1);
  const skillSigns = new Int8Array(N).fill(1);
  return {
    schemaVersion: U.UI10_SCHEMA_VERSION,
    qualityTier: isSoftwareGl ? U.Ui10QualityTier.SOFTWARE_GL_SAFE : U.Ui10QualityTier.ULTRA_BROADCAST,
    lastSteppedTick: -1,
    lastHalf: 1,
    prngState: 0x20261210,
    strikes: {
      strikeFootSign22: strikeSigns,
      strikeArchetype22: new Uint8Array(N),
      hipCounterTorqueRad22: new Float32Array(N),
      plantFootWorldXZ44: new Float32Array(N * 2),
      plantAnkleRollRad22: new Float32Array(N),
      followThroughWhip01_22: new Float32Array(N),
      prevAnimActionCode22: new Uint8Array(N),
    },
    dynamics: {
      jockeyMode22: new Uint8Array(N),
      jockeyCrouch01_22: new Float32Array(N),
      jockeyShufflePhase22: new Float32Array(N),
      skillAnimKind22: new Uint8Array(N),
      skillAnimTimer22: new Float32Array(N),
      skillAnimDuration22: new Float32Array(N),
      skillAnimDirSign22: skillSigns,
      aerialContestBrace01_22: new Float32Array(N),
    },
    celebration: {
      choreoKind22: new Uint8Array(N),
      choreoElapsedSec22: new Float32Array(N),
      scorerSlot: -1,
      scoringTeamIdx: -1,
      focalWorldXZ2: new Float32Array(2),
      cameraCelebrateBlend01: 0,
    },
    scuffRing: {
      kind: new Uint8Array(S),
      worldX: new Float32Array(S),
      worldZ: new Float32Array(S),
      dirX: new Float32Array(S),
      dirZ: new Float32Array(S),
      lengthM: new Float32Array(S),
      widthM: new Float32Array(S),
      intensity01: new Float32Array(S),
      head: 0,
      tail: 0,
      count: 0,
    },
    ledPerimeter: { mode: 'LIVE_BRANDING', modeTimerSec: 0, scrollU: 0, homeScore: 0, awayScore: 0, dirtyCanvas: true },
    ballVisuals: {
      regime: U.BallSpinVisualRegime.CLEAN_GROUND_ROLL,
      speedMps: 0, spinMagRadS: 0, magnusCurvature: 0, ribbonOpacity01: 0, ribbonWidthScale: 1,
      primaryColorHex: 0x38bdf8, secondaryColorHex: 0x22f5b8,
    },
    goalNet: {
      leftPostClangAmp: 0, rightPostClangAmp: 0, leftNetWaveTimer: 0, rightNetWaveTimer: 0,
      leftImpactLocalXYZ: new Float32Array(3), rightImpactLocalXYZ: new Float32Array(3),
    },
    postFx: { vignetteIntensity: 0.24, chromaticTrauma: 0, speedRadialStrength: 0, exposureBoost: 0, lumaSharpenStrength: 0.18 },
    goalTelemetry: {
      active: false, displayTimerSec: 0, scoringTeam: TeamSide.HOME, scorerName: '',
      scorerShirt: 9, scorerRole: PlayerRole.ST, shotSpeedKmh: 0, shotDistanceM: 0, estimatedXg: 0, clockLabel: '00:00',
    },
  };
}

export function resetUi10RuntimeSoAInPlace(rt: U.Ui10VisualDynamicsRuntimeSoA): void {
  rt.lastSteppedTick = -1;
  rt.strikes.strikeFootSign22.fill(1);
  rt.strikes.strikeArchetype22.fill(0);
  rt.strikes.hipCounterTorqueRad22.fill(0);
  rt.strikes.plantAnkleRollRad22.fill(0);
  rt.strikes.followThroughWhip01_22.fill(0);
  rt.strikes.prevAnimActionCode22.fill(0);
  rt.dynamics.jockeyMode22.fill(0);
  rt.dynamics.jockeyCrouch01_22.fill(0);
  rt.dynamics.skillAnimKind22.fill(0);
  rt.dynamics.skillAnimTimer22.fill(0);
  rt.dynamics.aerialContestBrace01_22.fill(0);
  rt.celebration.choreoKind22.fill(0);
  rt.celebration.choreoElapsedSec22.fill(0);
  rt.celebration.scorerSlot = -1;
  rt.celebration.scoringTeamIdx = -1;
  rt.celebration.cameraCelebrateBlend01 = 0;
  rt.scuffRing.head = 0; rt.scuffRing.tail = 0; rt.scuffRing.count = 0;
  rt.ledPerimeter.mode = 'LIVE_BRANDING'; rt.ledPerimeter.dirtyCanvas = true;
  rt.goalNet.leftPostClangAmp = 0; rt.goalNet.rightPostClangAmp = 0;
  rt.goalTelemetry.active = false; rt.goalTelemetry.displayTimerSec = 0;
}

const _RT_MAP = new WeakMap<MatchEngineState, U.Ui10VisualDynamicsRuntimeSoA>();
const _RT_FALLBACK = createUi10VisualDynamicsRuntimeSoA(false);

export function getOrCreateUi10RuntimeSoA(state: MatchEngineState, isSoftwareGl = false): U.Ui10VisualDynamicsRuntimeSoA {
  let rt = _RT_MAP.get(state);
  if (!rt) {
    rt = createUi10VisualDynamicsRuntimeSoA(isSoftwareGl);
    rt.lastHalf = state.stats.half;
    _RT_MAP.set(state, rt);
    return rt;
  }
  if (state.stats.half !== rt.lastHalf || (state.tickCount === 0 && rt.lastSteppedTick > 0)) {
    resetUi10RuntimeSoAInPlace(rt);
    rt.lastHalf = state.stats.half;
  }
  return rt;
}

export function getReadOnlyUi10RuntimeSoA(state: MatchEngineState, isReplay = false): U.Ui10VisualDynamicsRuntimeSoA {
  return isReplay ? _RT_FALLBACK : (_RT_MAP.get(state) ?? _RT_FALLBACK);
}

export function selectOptimalStrikeFootSideZeroGC(
  player: PlayerState,
  ballPos: { x: number; y: number; z: number }
): U.StrikeFootSide {
  const relX = ballPos.x - player.pos.x;
  const relZ = ballPos.z - player.pos.z;
  const ballLatRight = relX * -Math.sin(player.pelvisYaw) + relZ * Math.cos(player.pelvisYaw);
  const latGate = 0.09 * U.UI10_PLAYER_WIDTH_SCALE;
  if (ballLatRight < -latGate) return -1;
  if (ballLatRight > latGate) return 1;
  const leftFooted =
    player.shirtNumber === 3 || player.shirtNumber === 5 || player.shirtNumber === 7 ||
    (player.shirtNumber === 9 && player.team === TeamSide.HOME);
  if (Math.hypot(player.vel.x, player.vel.z) > 2.4) {
    return Math.sin(player.stridePhase) >= 0 ? -1 : 1;
  }
  return leftFooted ? -1 : 1;
}

export function classifyBallSpinRegimeZeroGC(
  state: MatchEngineState,
  out: U.BallAerodynamicVisualState
): U.BallAerodynamicVisualState {
  const { ball } = state;
  const speed = Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z);
  const spinMag = Math.hypot(ball.spin.x, ball.spin.y, ball.spin.z);
  out.speedMps = speed;
  out.spinMagRadS = spinMag;
  if (ball.ownerId !== null || speed < 7.5) {
    out.regime = U.BallSpinVisualRegime.CLEAN_GROUND_ROLL;
    out.magnusCurvature = 0; out.ribbonOpacity01 = 0; out.ribbonWidthScale = 0.6;
    out.primaryColorHex = 0xe2e8f0; out.secondaryColorHex = 0x38bdf8;
    return out;
  }
  const mx = ball.spin.y * ball.vel.z - ball.spin.z * ball.vel.y;
  const my = ball.spin.z * ball.vel.x - ball.spin.x * ball.vel.z;
  const mz = ball.spin.x * ball.vel.y - ball.spin.y * ball.vel.x;
  out.magnusCurvature = clampUi10(Math.hypot(mx, my, mz) / (Math.max(1.0, speed) * 42.0), 0, 1);
  const horiz = Math.hypot(ball.vel.x, ball.vel.z) || 1.0;
  const topspin = (-ball.vel.z * ball.spin.x + ball.vel.x * ball.spin.z) / horiz;
  if (speed > 21.5 && spinMag < 8.5) {
    out.regime = U.BallSpinVisualRegime.KNUCKLE_CHAOS_WOBBLE;
    out.primaryColorHex = 0xc084fc; out.secondaryColorHex = 0x38bdf8; out.ribbonWidthScale = 1.18;
  } else if (Math.abs(ball.spin.y) > 22.0 || ball.activePassType === ActionType.FINESSE_SHOT) {
    out.regime = U.BallSpinVisualRegime.MAGNUS_WHIP_CURVE;
    out.primaryColorHex = 0x22d3ee; out.secondaryColorHex = 0x34d399; out.ribbonWidthScale = 1.24;
  } else if (speed > 24.5 && (ball.activePassType === ActionType.SHOOT || ball.activePassType === ActionType.HEADER_SHOT)) {
    out.regime = U.BallSpinVisualRegime.HAMMER_SONIC_VAPOR;
    out.primaryColorHex = 0xfef08a; out.secondaryColorHex = 0xf97316; out.ribbonWidthScale = 1.32;
  } else if (topspin > 18.0) {
    out.regime = U.BallSpinVisualRegime.TOPSPIN_DIP_DRIVE;
    out.primaryColorHex = 0xfbbf24; out.secondaryColorHex = 0xf43f5e; out.ribbonWidthScale = 1.08;
  } else if (topspin < -14.0 || ball.activePassType === ActionType.LOB_PASS) {
    out.regime = U.BallSpinVisualRegime.BACKSPIN_LOFT_FLOAT;
    out.primaryColorHex = 0xe0f2fe; out.secondaryColorHex = 0x38bdf8; out.ribbonWidthScale = 0.96;
  } else {
    out.regime = U.BallSpinVisualRegime.CLEAN_GROUND_ROLL;
    out.primaryColorHex = 0xe2e8f0; out.secondaryColorHex = 0x38bdf8; out.ribbonWidthScale = 0.85;
  }
  out.ribbonOpacity01 = clampUi10((speed - 7.5) / 18.5, 0.0, 0.72);
  return out;
}

export function pushTurfScuffStampZeroGC(
  rt: U.Ui10VisualDynamicsRuntimeSoA,
  kind: U.ScuffStampKind,
  worldX: number, worldZ: number, dirX: number, dirZ: number,
  lengthM: number, widthM: number, intensity01: number
): void {
  if (Math.abs(worldX) > U.UI10_PITCH_HALF_L + 3.0 || Math.abs(worldZ) > U.UI10_PITCH_HALF_W + 3.0) return;
  const r = rt.scuffRing;
  const idx = r.tail;
  const dLen = Math.hypot(dirX, dirZ) || 1.0;
  r.kind[idx] = kind; r.worldX[idx] = worldX; r.worldZ[idx] = worldZ;
  r.dirX[idx] = dirX / dLen; r.dirZ[idx] = dirZ / dLen;
  r.lengthM[idx] = clampUi10(lengthM, 0.12, 3.6);
  r.widthM[idx] = clampUi10(widthM, 0.08, 0.85);
  r.intensity01[idx] = clampUi10(intensity01, 0.05, 1.0);
  r.tail = (idx + 1) % U.UI10_SCUFF_RING_CAPACITY;
  if (r.count < U.UI10_SCUFF_RING_CAPACITY) r.count++;
  else r.head = (r.head + 1) % U.UI10_SCUFF_RING_CAPACITY;
}

export function captureGoalBroadcastTelemetryZeroGC(
  state: MatchEngineState,
  rt: U.Ui10VisualDynamicsRuntimeSoA,
  scoringTeam: TeamSide
): void {
  const { ball, players, stats } = state;
  let lastTouch: PlayerState | null = null;
  for (let i = 0; i < players.length; i++) {
    if (ball.lastTouchPlayerId && players[i].id === ball.lastTouchPlayerId) {
      lastTouch = players[i];
      break;
    }
  }
  const isOwnGoal =
    !!lastTouch && lastTouch.team !== scoringTeam && lastTouch.role !== PlayerRole.GK;
  let scorer: PlayerState | null =
    lastTouch && (lastTouch.team === scoringTeam || isOwnGoal) ? lastTouch : null;
  if (!scorer) {
    for (let i = 0; i < players.length; i++) {
      if (players[i].team === scoringTeam && players[i].role === PlayerRole.ST) {
        scorer = players[i];
        break;
      }
    }
  }
  const goalX = scoringTeam === TeamSide.HOME ? U.UI10_PITCH_HALF_L : -U.UI10_PITCH_HALF_L;
  const ox = scorer ? scorer.pos.x : ball.passOrigin.x;
  const oz = scorer ? scorer.pos.z : ball.passOrigin.z;
  const distM = clampUi10(Math.hypot(goalX - ox, oz), 1.5, 65.0);
  const rawSpd = Math.max(14.5, Math.hypot(ball.vel.x, ball.vel.y, ball.vel.z));
  const angleCos = clampUi10(Math.abs(goalX - ox) / Math.max(1.0, distM), 0.15, 1.0);
  const sec = Math.max(0, Math.min(U.UI10_HALF_DURATION_SEC, Math.floor(stats.halfClockSeconds)));
  const gt = rt.goalTelemetry;
  gt.active = true; gt.displayTimerSec = 2.15; gt.scoringTeam = scoringTeam;
  gt.scorerName = scorer
    ? `${scorer.name}${isOwnGoal ? ' (OG)' : ''}`
    : scoringTeam === TeamSide.HOME
      ? 'E. Haaland'
      : 'K. Mbappe';
  gt.scorerShirt = scorer ? scorer.shirtNumber : 9;
  gt.scorerRole = scorer ? scorer.role : PlayerRole.ST;
  gt.shotSpeedKmh = Math.round(clampUi10(rawSpd * 3.6 * 1.18, 52, 134));
  gt.shotDistanceM = Math.round(distM * 10) / 10;
  gt.estimatedXg = Math.round(clampUi10(Math.exp(-distM / 13.5) * (0.35 + 0.65 * angleCos), 0.02, 0.96) * 100) / 100;
  gt.clockLabel = `${stats.half === 1 ? '1H' : '2H'} ${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  rt.ledPerimeter.mode = 'GOAL_EXPLOSION'; rt.ledPerimeter.modeTimerSec = 4.5;
  rt.ledPerimeter.homeScore = stats.homeScore; rt.ledPerimeter.awayScore = stats.awayScore; rt.ledPerimeter.dirtyCanvas = true;
}
