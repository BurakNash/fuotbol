import {
  BALL_RADIUS,
  PITCH_HALF_L,
  PITCH_HALF_W,
} from './constants';
import {
  ActionType,
  MatchEngineState,
  MatchPhase,
  PlayerAnimAction,
  PlayerRole,
  PlayerState,
  RestartType,
  TeamSide,
} from './types';

export interface PreviewScenarioSpec {
  id: string;
  label: string;
  half: 1 | 2;
  clockSec: number;
  homeScore: number;
  awayScore: number;
}

export const PREVIEW_SCENARIOS: readonly PreviewScenarioSpec[] = [
  { id: 'box_attack', label: '22m Box Attack', half: 1, clockSec: 1340, homeScore: 1, awayScore: 0 },
  { id: 'wing_counter', label: '29m Wing Counter', half: 1, clockSec: 1740, homeScore: 1, awayScore: 1 },
  { id: 'broadcast_duel', label: '38m Midfield Duel (Broadcast)', half: 1, clockSec: 2280, homeScore: 1, awayScore: 1 },
  { id: 'def_box_press', label: '43m High Press Recovery', half: 1, clockSec: 2580, homeScore: 2, awayScore: 1 },
  { id: 'late_match_siege', label: '67m Edge-of-Area Siege', half: 2, clockSec: 4020, homeScore: 2, awayScore: 2 },
  { id: 'corner_scramble', label: '54m Corner Scramble', half: 2, clockSec: 3240, homeScore: 2, awayScore: 1 },
  { id: 'backpass_build', label: '61m Pivot & Back-Pass Build', half: 2, clockSec: 3660, homeScore: 2, awayScore: 2 },
  { id: 'sprint_breakaway', label: '73m Sprint Breakaway', half: 2, clockSec: 4380, homeScore: 3, awayScore: 2 },
  { id: 'aerial_duels', label: '79m Aerial Cross & Volley', half: 2, clockSec: 4740, homeScore: 3, awayScore: 3 },
  { id: 'final_whistle_push', label: '88m Stoppage-Time Push', half: 2, clockSec: 5280, homeScore: 3, awayScore: 3 },
] as const;

function clampPreview01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function facePlayerToward(p: PlayerState, tx: number, tz: number): void {
  const yaw = Math.atan2(tz - p.pos.z, tx - p.pos.x);
  p.facing = yaw;
  p.pelvisYaw = yaw;
}

function placeTeamBand(
  players: PlayerState[],
  team: TeamSide,
  centerX: number,
  spreadX: number,
  widthScale = 0.88
): void {
  const dir = team === TeamSide.HOME ? 1 : -1;
  for (const p of players) {
    if (p.team !== team) continue;
    p.vel.x = 0;
    p.vel.y = 0;
    p.vel.z = 0;
    p.jumpVelY = 0;
    p.pos.y = 0;
    p.isSprinting = false;
    p.isHoldingBall = false;
    p.animAction = PlayerAnimAction.NONE;
    p.animTimer = 0;
    if (p.role === PlayerRole.GK) {
      p.pos.x = -dir * (PITCH_HALF_L - 3.6);
      p.pos.z = 0;
      facePlayerToward(p, dir * 20, 0);
      continue;
    }
    const px = Math.max(-PITCH_HALF_L + 3.5, Math.min(PITCH_HALF_L - 3.5, centerX + p.anchorX * dir * spreadX));
    const pz = Math.max(-PITCH_HALF_W + 2.5, Math.min(PITCH_HALF_W - 2.5, p.anchorZ * PITCH_HALF_W * widthScale));
    p.pos.x = px;
    p.pos.z = pz;
    facePlayerToward(p, px + dir * 10, pz);
  }
}

export function applyPreviewScenario(state: MatchEngineState, scenarioName: string): void {
  const key = scenarioName.trim().toLowerCase();
  const meta = PREVIEW_SCENARIOS.find((s) => s.id === key);
  state.phase = MatchPhase.LIVE;
  state.phaseTimer = 0;
  state.activeRestart = null;
  const halfVal = meta?.half ?? 2;
  const clockSec = meta?.clockSec ?? 3660;
  const rawHalfFrac = clampPreview01((clockSec - (halfVal === 2 ? 2700 : 0)) / 2700);
  state.stats.half = halfVal;
  state.stats.halfClockSeconds = Math.max(40, Math.min(288, rawHalfFrac * 300));
  state.stats.homeScore = meta?.homeScore ?? 2;
  state.stats.awayScore = meta?.awayScore ?? 1;
  const priorPossTicks = Math.max(1800, Math.round(clockSec * 1.15));
  const homePossShare =
    key === 'def_box_press'
      ? 0.47
      : key === 'wing_counter'
        ? 0.49
        : key === 'late_match_siege'
          ? 0.54
          : key === 'box_attack' || key === 'final_whistle_push'
            ? 0.53
            : 0.51;
  state.stats.homePossessionTicks = Math.round(priorPossTicks * homePossShare);
  state.stats.awayPossessionTicks = Math.max(1, priorPossTicks - state.stats.homePossessionTicks);
  state.stats.lastEventBanner = meta?.label ?? null;
  state.stats.bannerTimer = meta ? 2.4 : 0;
  state.aiAutoPlayActive = true;
  state.userIdleSeconds = 4.0;

  const homeOut = state.players.filter((p) => p.team === TeamSide.HOME && p.role !== PlayerRole.GK);
  const awayOut = state.players.filter((p) => p.team === TeamSide.AWAY && p.role !== PlayerRole.GK);
  const homeSt = homeOut.find((p) => p.role === PlayerRole.ST) || homeOut[homeOut.length - 1];
  const homeCm = homeOut.find((p) => p.role === PlayerRole.CM) || homeOut[4];
  const homeWg = homeOut.find((p) => p.role === PlayerRole.WG) || homeOut[6];
  const homeFb = homeOut.find((p) => p.role === PlayerRole.FB) || homeOut[2];
  const awayCb = awayOut.find((p) => p.role === PlayerRole.CB) || awayOut[0];
  const awayCm = awayOut.find((p) => p.role === PlayerRole.CM) || awayOut[4];
  const awaySt = awayOut.find((p) => p.role === PlayerRole.ST) || awayOut[awayOut.length - 1];

  switch (key) {
    case 'box_attack': {
      placeTeamBand(state.players, TeamSide.HOME, 20, 22);
      placeTeamBand(state.players, TeamSide.AWAY, 31, 18);
      homeSt.pos.x = 30.5;
      homeSt.pos.z = 2.4;
      homeSt.vel.x = 4.2;
      homeSt.vel.z = -0.5;
      facePlayerToward(homeSt, 52.5, 0);
      homeWg.pos.x = 32.0;
      homeWg.pos.z = -10.5;
      homeWg.vel.x = 5.4;
      awayCb.pos.x = 34.2;
      awayCb.pos.z = 1.6;
      facePlayerToward(awayCb, homeSt.pos.x, homeSt.pos.z);
      state.ball.pos.x = homeSt.pos.x + 0.55;
      state.ball.pos.y = BALL_RADIUS;
      state.ball.pos.z = homeSt.pos.z - 0.12;
      state.ball.vel.x = 3.8;
      state.ball.vel.z = -0.3;
      state.ball.ownerId = homeSt.id;
      state.controlledPlayerId = homeSt.id;
      break;
    }
    case 'wing_counter': {
      placeTeamBand(state.players, TeamSide.HOME, 8, 26);
      placeTeamBand(state.players, TeamSide.AWAY, 14, 24);
      homeWg.pos.x = 12.0;
      homeWg.pos.z = 21.5;
      homeWg.vel.x = 7.4;
      homeWg.vel.z = -1.1;
      homeWg.isSprinting = true;
      facePlayerToward(homeWg, 46, 8);
      homeSt.pos.x = 18.5;
      homeSt.pos.z = 3.5;
      homeSt.vel.x = 7.2;
      homeSt.isSprinting = true;
      state.ball.pos.x = homeWg.pos.x + 0.68;
      state.ball.pos.y = BALL_RADIUS;
      state.ball.pos.z = homeWg.pos.z - 0.1;
      state.ball.vel.x = 7.2;
      state.ball.vel.z = -1.0;
      state.ball.ownerId = homeWg.id;
      state.controlledPlayerId = homeWg.id;
      break;
    }
    case 'broadcast_duel': {
      placeTeamBand(state.players, TeamSide.HOME, -2, 18);
      placeTeamBand(state.players, TeamSide.AWAY, 4, 18);
      homeCm.pos.x = -1.5;
      homeCm.pos.z = 3.2;
      homeCm.vel.x = 3.1;
      homeCm.vel.z = 0.6;
      facePlayerToward(homeCm, 25, 2);
      awayCm.pos.x = 2.6;
      awayCm.pos.z = 4.2;
      awayCm.vel.x = -2.4;
      facePlayerToward(awayCm, homeCm.pos.x, homeCm.pos.z);
      state.ball.pos.x = homeCm.pos.x + 0.50;
      state.ball.pos.y = BALL_RADIUS;
      state.ball.pos.z = homeCm.pos.z + 0.10;
      state.ball.vel.x = 2.8;
      state.ball.ownerId = homeCm.id;
      state.controlledPlayerId = homeCm.id;
      break;
    }
    case 'def_box_press': {
      placeTeamBand(state.players, TeamSide.HOME, -26, 20);
      placeTeamBand(state.players, TeamSide.AWAY, -22, 22);
      awaySt.pos.x = -29.0;
      awaySt.pos.z = -4.0;
      awaySt.vel.x = -3.8;
      facePlayerToward(awaySt, -52.5, 0);
      homeFb.pos.x = -32.2;
      homeFb.pos.z = -2.5;
      homeFb.vel.x = 2.8;
      facePlayerToward(homeFb, awaySt.pos.x, awaySt.pos.z);
      state.ball.pos.x = awaySt.pos.x - 0.56;
      state.ball.pos.y = BALL_RADIUS;
      state.ball.pos.z = awaySt.pos.z;
      state.ball.ownerId = awaySt.id;
      state.controlledPlayerId = homeFb.id;
      break;
    }
    case 'late_match_siege': {
      placeTeamBand(state.players, TeamSide.HOME, 26, 17);
      placeTeamBand(state.players, TeamSide.AWAY, 36, 14);
      homeCm.pos.x = 28.0;
      homeCm.pos.z = -3.0;
      homeCm.vel.x = 2.4;
      facePlayerToward(homeCm, 52.5, 0);
      homeSt.pos.x = 39.5;
      homeSt.pos.z = 2.2;
      state.ball.pos.x = homeCm.pos.x + 0.52;
      state.ball.pos.y = BALL_RADIUS;
      state.ball.pos.z = homeCm.pos.z;
      state.ball.ownerId = homeCm.id;
      state.controlledPlayerId = homeCm.id;
      break;
    }
    case 'corner_scramble': {
      placeTeamBand(state.players, TeamSide.HOME, 40, 8, 0.38);
      placeTeamBand(state.players, TeamSide.AWAY, 44, 7, 0.34);
      homeWg.pos.x = PITCH_HALF_L - 0.85;
      homeWg.pos.z = PITCH_HALF_W - 0.85;
      facePlayerToward(homeWg, 43, 0);
      state.activeRestart = {
        type: RestartType.CORNER,
        team: TeamSide.HOME,
        takerId: homeWg.id,
        spot: { x: PITCH_HALF_L - 0.85, y: BALL_RADIUS, z: PITCH_HALF_W - 0.85 },
        wallPlayerIds: [],
        timer: 0.35,
      };
      state.ball.pos.x = PITCH_HALF_L - 0.85;
      state.ball.pos.y = BALL_RADIUS;
      state.ball.pos.z = PITCH_HALF_W - 0.85;
      state.ball.ownerId = homeWg.id;
      state.controlledPlayerId = homeWg.id;
      break;
    }
    case 'backpass_build': {
      placeTeamBand(state.players, TeamSide.HOME, -8, 22);
      placeTeamBand(state.players, TeamSide.AWAY, 2, 22);
      homeCm.pos.x = 6.5;
      homeCm.pos.z = 1.5;
      homeCm.vel.x = 2.2;
      facePlayerToward(homeCm, 52.5, 0); // Facing forward while teammates support behind for natural back-pass!
      homeFb.pos.x = -2.5;
      homeFb.pos.z = -5.5;
      homeSt.pos.x = 22.0;
      homeSt.pos.z = 4.0;
      awayCm.pos.x = 10.2;
      awayCm.pos.z = 2.4;
      facePlayerToward(awayCm, homeCm.pos.x, homeCm.pos.z);
      state.ball.pos.x = homeCm.pos.x + 0.50;
      state.ball.pos.y = BALL_RADIUS;
      state.ball.pos.z = homeCm.pos.z;
      state.ball.ownerId = homeCm.id;
      state.controlledPlayerId = homeCm.id;
      break;
    }
    case 'sprint_breakaway': {
      placeTeamBand(state.players, TeamSide.HOME, 8, 22);
      placeTeamBand(state.players, TeamSide.AWAY, 8, 18);
      homeSt.pos.x = 18.0;
      homeSt.pos.z = -1.5;
      homeSt.vel.x = 8.4;
      homeSt.vel.z = 0.2;
      homeSt.isSprinting = true;
      facePlayerToward(homeSt, 52.5, 0);
      awayCb.pos.x = 16.2;
      awayCb.pos.z = 2.2;
      awayCb.vel.x = 7.8;
      awayCb.isSprinting = true;
      facePlayerToward(awayCb, 52.5, 0);
      state.ball.pos.x = homeSt.pos.x + 0.85;
      state.ball.pos.y = BALL_RADIUS;
      state.ball.pos.z = homeSt.pos.z;
      state.ball.vel.x = 8.3;
      state.ball.ownerId = homeSt.id;
      state.controlledPlayerId = homeSt.id;
      break;
    }
    case 'aerial_duels': {
      placeTeamBand(state.players, TeamSide.HOME, 24, 18);
      placeTeamBand(state.players, TeamSide.AWAY, 33, 15);
      homeSt.pos.x = 39.5;
      homeSt.pos.z = -1.2;
      facePlayerToward(homeSt, 52.5, 0);
      awayCb.pos.x = 41.2;
      awayCb.pos.z = 0.6;
      facePlayerToward(awayCb, 39.5, -1.2);
      state.ball.pos.x = 31.0;
      state.ball.pos.y = 2.6;
      state.ball.pos.z = 12.0;
      state.ball.vel.x = 7.5;
      state.ball.vel.y = 3.8;
      state.ball.vel.z = -10.8;
      state.ball.ownerId = null;
      state.ball.targetReceiverId = homeSt.id;
      state.ball.activePassType = ActionType.LOB_PASS;
      state.controlledPlayerId = homeSt.id;
      break;
    }
    case 'final_whistle_push':
    default: {
      placeTeamBand(state.players, TeamSide.HOME, 16, 20);
      placeTeamBand(state.players, TeamSide.AWAY, 24, 18);
      homeSt.pos.x = 27.0;
      homeSt.pos.z = -5.0;
      homeSt.vel.x = 4.6;
      facePlayerToward(homeSt, 52.5, 0);
      state.ball.pos.x = homeSt.pos.x + 0.56;
      state.ball.pos.y = BALL_RADIUS;
      state.ball.pos.z = homeSt.pos.z;
      state.ball.vel.x = 4.2;
      state.ball.ownerId = homeSt.id;
      state.controlledPlayerId = homeSt.id;
      break;
    }
  }
}
