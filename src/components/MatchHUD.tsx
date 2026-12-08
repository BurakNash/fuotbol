import React from 'react';
import { HALF_DURATION_SECONDS, PITCH_HALF_L, PITCH_HALF_W } from '../game/constants';
import {
  ActionType,
  CameraPreset,
  DifficultyLevel,
  MatchEngineState,
  TeamSide,
} from '../game/types';

export interface HudLiveRefs {
  clockTextEl: HTMLSpanElement | null;
  staminaBarEl: HTMLDivElement | null;
  staminaGhostEl: HTMLDivElement | null;
  staminaValueEl: HTMLSpanElement | null;
  shotPowerWrapEl: HTMLDivElement | null;
  shotPowerBarEl: HTMLDivElement | null;
  powerLabelEl: HTMLSpanElement | null;
  powerValueEl: HTMLSpanElement | null;
  radarCanvasEl: HTMLCanvasElement | null;
  keyBadges: Record<'W' | 'S' | 'A' | 'E' | 'D', HTMLSpanElement | null>;
}

interface MatchHUDProps {
  homeScore: number;
  awayScore: number;
  half: 1 | 2;
  difficulty: DifficultyLevel;
  controlledName: string;
  controlledNumber: number;
  controlledRole: string;
  eventBanner: string | null;
  muted: boolean;
  cameraPreset: CameraPreset;
  hudRefs: React.MutableRefObject<HudLiveRefs>;
  onToggleCamera: () => void;
  onToggleMute: () => void;
  onPause: () => void;
  onRestart: () => void;
  onOpenRoadmap: () => void;
}

export function formatMatchClock(halfSeconds: number): string {
  const clamped = Math.max(0, Math.min(HALF_DURATION_SECONDS, Math.floor(halfSeconds)));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function getActionLabel(action: ActionType | null): string {
  switch (action) {
    case ActionType.LOW_PASS:
      return 'LOW PASS POWER';
    case ActionType.LOB_PASS:
      return 'LOB PASS POWER';
    case ActionType.THROUGH_BALL:
      return 'THROUGH POWER';
    case ActionType.SHOOT:
    case ActionType.HEADER_SHOT:
    default:
      return 'SHOT POWER';
  }
}

/** High-frequency 60Hz DOM & Canvas Radar updater (zero React re-renders!) */
export function syncLiveHudElements(
  refs: HudLiveRefs,
  state: MatchEngineState,
  activeKeys: { w: boolean; s: boolean; a: boolean; e: boolean; d: boolean }
): void {
  if (refs.clockTextEl) {
    refs.clockTextEl.textContent = formatMatchClock(state.stats.halfClockSeconds);
  }

  const controlled = state.players.find((p) => p.id === state.controlledPlayerId);
  if (controlled) {
    const pct = Math.round(controlled.stamina);
    const ghostPct = Math.round(controlled.trailingStamina);

    if (refs.staminaBarEl) {
      refs.staminaBarEl.style.transform = `scaleX(${Math.max(0, Math.min(1, controlled.stamina / 100))})`;
      refs.staminaBarEl.style.backgroundColor =
        pct > 50 ? '#10b981' : pct > 24 ? '#f59e0b' : '#ef4444';
    }
    if (refs.staminaGhostEl) {
      refs.staminaGhostEl.style.transform = `scaleX(${Math.max(0, Math.min(1, ghostPct / 100))})`;
    }
    if (refs.staminaValueEl) {
      refs.staminaValueEl.textContent = `${pct}%`;
    }
  }

  // Universal FIFA Power Indicator (Low Pass S, Lob Pass A, Through Ball E, Shoot D)
  const ci = state.chargeIndicator;
  const displayPower =
    ci.power > 0.015 ? ci.power : ci.flashTimer > 0 ? ci.lockedPower : 0;

  if (refs.shotPowerWrapEl && refs.shotPowerBarEl) {
    if (displayPower > 0.015) {
      const clampedP = Math.min(1, displayPower);
      refs.shotPowerWrapEl.style.opacity = '1';
      refs.shotPowerBarEl.style.transform = `scaleX(${clampedP})`;
      refs.shotPowerBarEl.style.backgroundColor =
        clampedP < 0.52 ? '#10b981' : clampedP < 0.82 ? '#f59e0b' : '#f43f5e';
      if (refs.powerLabelEl) {
        refs.powerLabelEl.textContent = getActionLabel(ci.activeAction);
      }
      if (refs.powerValueEl) {
        refs.powerValueEl.textContent = `${Math.round(clampedP * 100)}%`;
      }
    } else {
      refs.shotPowerWrapEl.style.opacity = '0';
    }
  }

  // Highlight pressed action key badges
  const keyMap: Array<['W' | 'S' | 'A' | 'E' | 'D', boolean]> = [
    ['W', activeKeys.w],
    ['S', activeKeys.s],
    ['A', activeKeys.a],
    ['E', activeKeys.e],
    ['D', activeKeys.d],
  ];
  for (const [k, pressed] of keyMap) {
    const el = refs.keyBadges[k];
    if (el) {
      el.style.borderColor = pressed ? '#00f5d4' : 'rgba(255,255,255,0.16)';
      el.style.color = pressed ? '#00f5d4' : '#e2e8f0';
    }
  }

  // Draw Real-Time 22-Player Tactical Pitch Radar Canvas
  const canvas = refs.radarCanvasEl;
  if (canvas) {
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      ctx.fillStyle = 'rgba(7, 22, 18, 0.88)';
      ctx.fillRect(0, 0, w, h);

      // Pitch chalk lines
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.25)';
      ctx.lineWidth = 1;
      ctx.strokeRect(6, 6, w - 12, h - 12);
      ctx.beginPath();
      ctx.moveTo(w / 2, 6);
      ctx.lineTo(w / 2, h - 6);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(w / 2, h / 2, 12, 0, Math.PI * 2);
      ctx.stroke();

      // Penalty boxes
      const boxW = ((w - 12) * 16.5) / 104;
      const boxH = ((h - 12) * 40.3) / 68;
      ctx.strokeRect(6, (h - boxH) / 2, boxW, boxH);
      ctx.strokeRect(w - 6 - boxW, (h - boxH) / 2, boxW, boxH);

      const mapX = (px: number) => 6 + ((px + PITCH_HALF_L) / (PITCH_HALF_L * 2)) * (w - 12);
      const mapY = (pz: number) => 6 + ((pz + PITCH_HALF_W) / (PITCH_HALF_W * 2)) * (h - 12);

      // Draw all 22 players
      for (let i = 0; i < state.players.length; i++) {
        const p = state.players[i];
        const rx = mapX(p.pos.x);
        const ry = mapY(p.pos.z);
        const isCtrl = p.id === state.controlledPlayerId;

        if (isCtrl) {
          ctx.strokeStyle = '#00f5d4';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(rx, ry, 5, 0, Math.PI * 2);
          ctx.stroke();
        }

        ctx.fillStyle = isCtrl
          ? '#00f5d4'
          : p.team === TeamSide.HOME
            ? '#10b981'
            : '#fb7185';
        ctx.beginPath();
        ctx.arc(rx, ry, isCtrl ? 2.8 : 2.3, 0, Math.PI * 2);
        ctx.fill();
      }

      // Draw Ball
      const bx = mapX(state.ball.pos.x);
      const by = mapY(state.ball.pos.z);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(bx, by, 2.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

export const MatchHUD: React.FC<MatchHUDProps> = ({
  homeScore,
  awayScore,
  half,
  controlledName,
  controlledNumber,
  controlledRole,
  eventBanner,
  muted,
  cameraPreset,
  hudRefs,
  onToggleCamera,
  onToggleMute,
  onPause,
  onRestart,
  onOpenRoadmap,
}) => {
  return (
    <div className="fixed inset-0 z-10 pointer-events-none flex flex-col justify-between p-4 md:p-5">
      {/* Top Row: Perimeter Cluster 1 (Broadcast Scorebug) & Cluster 2 (Compact Utility Controls) */}
      <div className="flex items-start justify-between gap-4">
        {/* Broadcast Scoreboard */}
        <div
          className="flex items-stretch rounded-lg overflow-hidden border border-white/12 shadow-xl"
          style={{ backgroundColor: 'rgba(6, 15, 14, 0.92)' }}
          aria-label="Match Scoreboard"
        >
          {/* Home Team */}
          <div className="flex items-center gap-2.5 px-3.5 py-2 border-r border-white/10">
            <span className="w-1.5 h-5 rounded-xs bg-emerald-400 shrink-0" />
            <span className="font-display text-base font-bold tracking-wide text-white whitespace-nowrap">
              PULSE XI
            </span>
          </div>

          {/* Score Numerals */}
          <div
            className="flex items-center gap-2 px-3.5 py-1.5 font-mono-num text-2xl font-bold text-white"
            style={{ backgroundColor: 'rgba(16, 185, 129, 0.14)' }}
          >
            <span data-testid="home-score">{homeScore}</span>
            <span className="text-slate-400 text-base">-</span>
            <span data-testid="away-score">{awayScore}</span>
          </div>

          {/* Away AI Team */}
          <div className="flex items-center gap-2.5 px-3.5 py-2 border-l border-r border-white/10">
            <span className="font-display text-base font-bold tracking-wide text-white whitespace-nowrap">
              ATHLETIC AI
            </span>
            <span className="w-1.5 h-5 rounded-xs bg-rose-500 shrink-0" />
          </div>

          {/* 5:00 Per-Half Clock */}
          <div className="flex items-center gap-2 px-3.5 py-2 text-xs">
            <span className="font-semibold text-emerald-400">
              {half === 1 ? '1ST' : '2ND'}
            </span>
            <span
              ref={(el) => {
                hudRefs.current.clockTextEl = el;
              }}
              data-testid="match-clock"
              className="font-mono-num text-sm font-bold text-slate-100"
            >
              00:00
            </span>
            <span className="text-slate-500 font-mono-num">/ 05:00</span>
          </div>
        </div>

        {/* Top-Right Compact Square SVG Utility Buttons */}
        <div className="flex items-center gap-1.5 pointer-events-auto">
          <button
            type="button"
            tabIndex={-1}
            aria-label={`Switch Camera Angle (currently ${cameraPreset === CameraPreset.HYBRID_TOPDOWN ? 'Top-Down Hybrid' : 'Broadcast Wide'})`}
            title="Camera Angle [C]"
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleCamera();
            }}
            className="w-10 h-10 rounded-lg border border-white/12 flex items-center justify-center text-slate-200 hover:text-cyan-300 hover:border-cyan-400/50 transition-colors cursor-pointer"
            style={{ backgroundColor: 'rgba(6, 15, 14, 0.9)' }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M23 7l-7 5 7 5V7z" />
              <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
            </svg>
          </button>

          <button
            type="button"
            tabIndex={-1}
            aria-label="View Development Phase Roadmap"
            title="1-Hour Phase Roadmap [I]"
            onClick={(e) => {
              e.currentTarget.blur();
              onOpenRoadmap();
            }}
            className="w-10 h-10 rounded-lg border border-white/12 flex items-center justify-center text-slate-200 hover:text-emerald-300 hover:border-emerald-400/50 transition-colors cursor-pointer"
            style={{ backgroundColor: 'rgba(6, 15, 14, 0.9)' }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M9 11l3 3L22 4" />
              <path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11" />
            </svg>
          </button>

          <button
            type="button"
            tabIndex={-1}
            aria-label={muted ? 'Unmute Stadium Audio' : 'Mute Stadium Audio'}
            title="Toggle Audio [M]"
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleMute();
            }}
            className="w-10 h-10 rounded-lg border border-white/12 flex items-center justify-center text-slate-200 hover:text-white hover:border-white/30 transition-colors cursor-pointer"
            style={{ backgroundColor: 'rgba(6, 15, 14, 0.9)' }}
          >
            {muted ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <line x1="23" y1="9" x2="17" y2="15" />
                <line x1="17" y1="9" x2="23" y2="15" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M15.54 8.46a5 5 0 010 7.07" />
                <path d="M19.07 4.93a10 10 0 010 14.14" />
              </svg>
            )}
          </button>

          <button
            type="button"
            tabIndex={-1}
            aria-label="Restart Match"
            title="Restart Match [R]"
            onClick={(e) => {
              e.currentTarget.blur();
              onRestart();
            }}
            className="w-10 h-10 rounded-lg border border-white/12 flex items-center justify-center text-slate-200 hover:text-white hover:border-white/30 transition-colors cursor-pointer"
            style={{ backgroundColor: 'rgba(6, 15, 14, 0.9)' }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <polyline points="23 4 23 10 17 10" />
              <path d="M20.49 15a9 9 0 11-2.12-9.36L23 10" />
            </svg>
          </button>

          <button
            type="button"
            tabIndex={-1}
            aria-label="Pause Match"
            title="Pause Match [P]"
            onClick={(e) => {
              e.currentTarget.blur();
              onPause();
            }}
            className="w-10 h-10 rounded-lg border border-white/12 flex items-center justify-center text-slate-200 hover:text-white hover:border-white/30 transition-colors cursor-pointer"
            style={{ backgroundColor: 'rgba(6, 15, 14, 0.9)' }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="6" y="4" width="4" height="16" />
              <rect x="14" y="4" width="4" height="16" />
            </svg>
          </button>
        </div>
      </div>

      {/* Transient Event Callout (Goal / Corner / Half-Time) — positioned near top so center pitch & player indicator stay clear */}
      {eventBanner && (
        <div className="absolute top-16 left-1/2 -translate-x-1/2 pointer-events-none">
          <div
            className="px-5 py-1.5 rounded-lg border border-emerald-400/35 shadow-2xl"
            style={{ backgroundColor: 'rgba(5, 16, 14, 0.92)' }}
          >
            <span className="font-display text-xl font-bold tracking-wide text-white whitespace-nowrap">
              {eventBanner}
            </span>
          </div>
        </div>
      )}

      {/* Bottom Row: Active Player Dynamic Stamina Bar, Tactical Radar & Live Action Key Strip */}
      <div className="flex items-end justify-between gap-4">
        {/* Controlled Player Telemetry & Continuous Stamina Gauge with Trailing Drain Ghost Bar */}
        <div
          className="w-64 rounded-lg border border-white/12 p-3 shadow-xl"
          style={{ backgroundColor: 'rgba(6, 15, 14, 0.92)' }}
        >
          <div className="flex items-baseline justify-between gap-2 mb-2">
            <div className="flex items-baseline gap-2 min-w-0">
              <span className="font-mono-num text-sm font-bold text-cyan-300">
                #{controlledNumber}
              </span>
              <span className="text-sm font-semibold text-white truncate">
                {controlledName}
              </span>
            </div>
            <span className="text-xs font-semibold text-slate-400 shrink-0">
              {controlledRole}
            </span>
          </div>

          {/* Dynamic Stamina Bar + Trailing Drain Ghost Bar */}
          <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
            <span>STAMINA</span>
            <span
              ref={(el) => {
                hudRefs.current.staminaValueEl = el;
              }}
              data-testid="active-player-stamina"
              className="font-mono-num font-bold text-slate-200"
            >
              100%
            </span>
          </div>
          <div className="relative h-2 w-full rounded-xs bg-slate-800 overflow-hidden">
            {/* Delayed trailing ghost drain bar */}
            <div
              ref={(el) => {
                hudRefs.current.staminaGhostEl = el;
              }}
              className="absolute inset-0 origin-left bg-amber-300/45"
              style={{ transform: 'scaleX(1)' }}
            />
            {/* Active stamina bar */}
            <div
              ref={(el) => {
                hudRefs.current.staminaBarEl = el;
              }}
              className="absolute inset-0 origin-left bg-emerald-500"
              style={{ transform: 'scaleX(1)' }}
            />
          </div>

          {/* Universal FIFA Pass & Shot Power Gauge (S / A / E / D) */}
          <div
            ref={(el) => {
              hudRefs.current.shotPowerWrapEl = el;
            }}
            data-testid="fifa-power-gauge"
            className="mt-2 transition-opacity duration-75"
            style={{ opacity: 0 }}
          >
            <div className="flex items-center justify-between text-[10px] text-amber-300 mb-0.5">
              <span
                ref={(el) => {
                  hudRefs.current.powerLabelEl = el;
                }}
              >
                SHOT POWER
              </span>
              <span
                ref={(el) => {
                  hudRefs.current.powerValueEl = el;
                }}
                className="font-mono-num font-bold"
              >
                0%
              </span>
            </div>
            <div className="relative h-1.5 w-full rounded-xs bg-slate-800 overflow-hidden">
              <div
                ref={(el) => {
                  hudRefs.current.shotPowerBarEl = el;
                }}
                className="absolute inset-0 origin-left bg-emerald-400"
                style={{ transform: 'scaleX(0)' }}
              />
            </div>
          </div>
        </div>

        {/* Center Compact 11v11 Tactical Pitch Radar */}
        <div
          className="hidden sm:block rounded-lg border border-white/12 overflow-hidden shadow-xl"
          style={{ backgroundColor: 'rgba(6, 15, 14, 0.9)' }}
        >
          <canvas
            ref={(el) => {
              hudRefs.current.radarCanvasEl = el;
            }}
            width={176}
            height={112}
            aria-label="Tactical 11v11 Pitch Radar"
          />
        </div>

        {/* Bottom-Right Live Mechanics Keybinding Strip */}
        <div
          className="hidden md:flex items-center gap-2.5 rounded-lg border border-white/12 px-3.5 py-2.5 text-xs text-slate-300 shadow-xl"
          style={{ backgroundColor: 'rgba(6, 15, 14, 0.92)' }}
        >
          {(
            [
              ['W', 'Sprint'],
              ['S', 'Low Pass'],
              ['A', 'Lob / Slide'],
              ['E', 'Through'],
              ['D', 'Shoot / Tackle'],
            ] as const
          ).map(([key, label]) => (
            <div key={key} className="flex items-center gap-1.5 whitespace-nowrap">
              <span
                ref={(el) => {
                  hudRefs.current.keyBadges[key] = el;
                }}
                className="inline-flex items-center justify-center w-5 h-5 rounded-xs border border-white/16 font-mono-num text-[11px] font-bold text-slate-200"
              >
                {key}
              </span>
              <span>{label}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
