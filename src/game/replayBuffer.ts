import {
  ActionType,
  MatchEngineState,
  PlayerAnimAction,
  TeamSide,
} from './types';

export const REPLAY_CAPACITY = 600;
const HEADER_WORDS = 16;
const PLAYER_WORDS = 25;
const MAX_PLAYERS = 22;
export const REPLAY_FRAME_WORDS = HEADER_WORDS + MAX_PLAYERS * PLAYER_WORDS;

const ANIM_ORDER: readonly PlayerAnimAction[] = [
  PlayerAnimAction.NONE,
  PlayerAnimAction.PASS_LOW,
  PlayerAnimAction.PASS_LOB,
  PlayerAnimAction.SHOOT,
  PlayerAnimAction.HEADER,
  PlayerAnimAction.TRAP,
  PlayerAnimAction.LIGHT_TACKLE,
  PlayerAnimAction.SLIDE_TACKLE,
  PlayerAnimAction.GK_SAVE_DIVE,
  PlayerAnimAction.GK_HOLD,
  PlayerAnimAction.GK_THROW,
  PlayerAnimAction.GK_PUNT,
];

function animToIndex(action: PlayerAnimAction): number {
  const idx = ANIM_ORDER.indexOf(action);
  return idx >= 0 ? idx : 0;
}

function indexToAnim(idx: number): PlayerAnimAction {
  const rounded = Math.round(idx);
  return ANIM_ORDER[rounded] ?? PlayerAnimAction.NONE;
}

/**
 * Zero-GC 600-frame contiguous ring buffer for 10-second Instant Replay scrubbing.
 * Stores ball kinematics + quaternion + 22 player biomechanical poses in a single Float32Array.
 */
export class ReplayRingBuffer {
  public readonly capacity = REPLAY_CAPACITY;
  private readonly storage = new Float32Array(REPLAY_CAPACITY * REPLAY_FRAME_WORDS);
  private writeHead = 0;
  private count = 0;

  public get frameCount(): number {
    return this.count;
  }

  public reset(): void {
    this.writeHead = 0;
    this.count = 0;
  }

  public recordFromState(state: MatchEngineState): void {
    const base = this.writeHead * REPLAY_FRAME_WORDS;
    const s = this.storage;
    const { ball, players } = state;

    let ctrlIdx = -1;
    let ownerIdx = -1;
    for (let i = 0; i < players.length; i++) {
      if (players[i].id === state.controlledPlayerId) ctrlIdx = i;
      if (ball.ownerId && players[i].id === ball.ownerId) ownerIdx = i;
    }

    s[base + 0] = state.stats.halfClockSeconds;
    s[base + 1] = ctrlIdx;
    s[base + 2] = ownerIdx;
    s[base + 3] = ball.pos.x;
    s[base + 4] = ball.pos.y;
    s[base + 5] = ball.pos.z;
    s[base + 6] = ball.vel.x;
    s[base + 7] = ball.vel.y;
    s[base + 8] = ball.vel.z;
    s[base + 9] = ball.orientation.x;
    s[base + 10] = ball.orientation.y;
    s[base + 11] = ball.orientation.z;
    s[base + 12] = ball.orientation.w;
    s[base + 13] = ball.impactDeform;
    s[base + 14] =
      state.goalNetRipple.side === TeamSide.HOME
        ? 1
        : state.goalNetRipple.side === TeamSide.AWAY
          ? -1
          : 0;
    s[base + 15] = state.goalNetRipple.timer;

    const pCount = Math.min(MAX_PLAYERS, players.length);
    for (let i = 0; i < pCount; i++) {
      const p = players[i];
      const off = base + HEADER_WORDS + i * PLAYER_WORDS;
      s[off + 0] = p.pos.x;
      s[off + 1] = p.pos.y;
      s[off + 2] = p.pos.z;
      s[off + 3] = p.vel.x;
      s[off + 4] = p.vel.z;
      s[off + 5] = p.pelvisYaw;
      s[off + 6] = p.torsoYaw;
      s[off + 7] = p.headYaw;
      s[off + 8] = p.headPitch;
      s[off + 9] = p.stridePhase;
      s[off + 10] = animToIndex(p.animAction);
      s[off + 11] = p.animTimer;
      s[off + 12] = p.animDuration;
      s[off + 13] = p.isSprinting ? 1 : 0;
      s[off + 14] = p.facing;
      s[off + 15] = p.centripetalLean;
      s[off + 16] = p.callForBallTimer;
      s[off + 17] = p.callArmSide;
      s[off + 18] = p.diveDir;
      s[off + 19] = p.diveTimer;
      s[off + 20] = p.slideDirX;
      s[off + 21] = p.slideDirZ;
      s[off + 22] = p.diveHeight;
      s[off + 23] = p.gkSaveVariant;
      s[off + 24] = p.stamina;
    }

    this.writeHead = (this.writeHead + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count++;
    }
  }

  /**
   * Hydrates a pre-allocated scratch MatchEngineState from normalized scrubber position t in [0, 1].
   * 0 = oldest recorded frame, 1 = latest recorded frame. Zero allocations.
   */
  public applyNormalizedToScratchState(
    t: number,
    template: MatchEngineState,
    scratch: MatchEngineState
  ): boolean {
    if (this.count === 0) return false;
    const clamped = Math.max(0, Math.min(1, t));
    const offsetFromOldest = Math.floor(clamped * (this.count - 1));
    return this.applyFrameOffsetToScratchState(offsetFromOldest, template, scratch);
  }

  /**
   * Hydrates a pre-allocated scratch MatchEngineState from exact frame offset [0 .. frameCount - 1]
   * relative to the oldest stored frame. Zero allocations; used by offline CAR attribution.
   */
  public applyFrameOffsetToScratchState(
    offsetFromOldest: number,
    template: MatchEngineState,
    scratch: MatchEngineState
  ): boolean {
    if (this.count === 0) return false;
    const safeOffset = Math.max(0, Math.min(this.count - 1, Math.floor(offsetFromOldest)));
    const oldestIdx = (this.writeHead - this.count + this.capacity) % this.capacity;
    const slot = (oldestIdx + safeOffset) % this.capacity;
    const base = slot * REPLAY_FRAME_WORDS;
    const s = this.storage;

    scratch.stats.halfClockSeconds = s[base + 0];
    const ctrlIdx = Math.round(s[base + 1]);
    const ownerIdx = Math.round(s[base + 2]);
    scratch.controlledPlayerId =
      ctrlIdx >= 0 && ctrlIdx < scratch.players.length
        ? scratch.players[ctrlIdx].id
        : template.controlledPlayerId;
    scratch.ball.ownerId =
      ownerIdx >= 0 && ownerIdx < scratch.players.length
        ? scratch.players[ownerIdx].id
        : null;

    scratch.ball.pos.x = s[base + 3];
    scratch.ball.pos.y = s[base + 4];
    scratch.ball.pos.z = s[base + 5];
    scratch.ball.vel.x = s[base + 6];
    scratch.ball.vel.y = s[base + 7];
    scratch.ball.vel.z = s[base + 8];
    scratch.ball.orientation.x = s[base + 9];
    scratch.ball.orientation.y = s[base + 10];
    scratch.ball.orientation.z = s[base + 11];
    scratch.ball.orientation.w = s[base + 12];
    scratch.ball.impactDeform = s[base + 13];
    scratch.ball.passLineTimer = 0;
    scratch.ball.activePassType = null as ActionType | null;
    scratch.ball.aerialLandingPos = null;
    scratch.ball.headerInterceptPos = null;
    scratch.cameraTrauma = 0;
    scratch.slideSprayEvent.active = false;
    scratch.goalNetRipple.side =
      s[base + 14] > 0.5 ? TeamSide.HOME : s[base + 14] < -0.5 ? TeamSide.AWAY : null;
    scratch.goalNetRipple.timer = s[base + 15];

    const pCount = Math.min(MAX_PLAYERS, scratch.players.length);
    for (let i = 0; i < pCount; i++) {
      const p = scratch.players[i];
      const off = base + HEADER_WORDS + i * PLAYER_WORDS;
      p.pos.x = s[off + 0];
      p.pos.y = s[off + 1];
      p.pos.z = s[off + 2];
      p.vel.x = s[off + 3];
      p.vel.z = s[off + 4];
      p.pelvisYaw = s[off + 5];
      p.torsoYaw = s[off + 6];
      p.headYaw = s[off + 7];
      p.headPitch = s[off + 8];
      p.stridePhase = s[off + 9];
      p.animAction = indexToAnim(s[off + 10]);
      p.animTimer = s[off + 11];
      p.animDuration = s[off + 12];
      p.isSprinting = s[off + 13] > 0.5;
      p.facing = s[off + 14];
      p.centripetalLean = s[off + 15];
      p.callForBallTimer = s[off + 16];
      p.callArmSide = s[off + 17] >= 0 ? 1 : -1;
      p.diveDir = s[off + 18];
      p.diveTimer = s[off + 19];
      p.slideDirX = s[off + 20];
      p.slideDirZ = s[off + 21];
      p.diveHeight = s[off + 22];
      p.gkSaveVariant = Math.round(s[off + 23]);
      p.stamina = s[off + 24];
    }

    return true;
  }
}

export function createReplayScratchState(template: MatchEngineState): MatchEngineState {
  return {
    ...template,
    players: template.players.map((p) => ({
      ...p,
      pos: { ...p.pos },
      vel: { ...p.vel },
      accel: { ...p.accel },
      leftFootWorldPos: { ...p.leftFootWorldPos },
      rightFootWorldPos: { ...p.rightFootWorldPos },
      aiTargetPos: { ...p.aiTargetPos },
    })),
    ball: {
      ...template.ball,
      pos: { ...template.ball.pos },
      vel: { ...template.ball.vel },
      spin: { ...template.ball.spin },
      orientation: { ...template.ball.orientation },
      passOrigin: { ...template.ball.passOrigin },
      passTarget: { ...template.ball.passTarget },
      aerialLandingPos: null,
      headerInterceptPos: null,
    },
    stats: { ...template.stats },
    chargeIndicator: { ...template.chargeIndicator, activeAction: null, power: 0, lockedPower: 0 },
    goalNetRipple: { ...template.goalNetRipple },
    slideSprayEvent: { ...template.slideSprayEvent, active: false },
    sounds: { ...template.sounds },
    cards: [...template.cards],
  };
}
