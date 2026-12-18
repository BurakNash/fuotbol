import React from 'react';
import { HALF_DURATION_SECONDS } from '../game/constants';
import { PlayerSkillsProfile } from '../game/skills';
import {
  ActionType,
  MatchEngineState,
  PlayerState,
  RefereeToast,
} from '../game/types';
import { getReadOnlyUi10RuntimeSoA } from '../upgrades/ui10/designerCore';
import { PlayerNameSkillsDrawer } from './PlayerNameSkillsDrawer';
import { ScoreboardBar, ScoreboardBarRefs } from './ScoreboardBar';

export interface HudLiveRefs extends ScoreboardBarRefs {
  skillPlayerNameEl?: HTMLSpanElement | null;
  skillPlayerStaminaBarEl?: HTMLDivElement | null;
  goalLowerThirdWrapEl?: HTMLDivElement | null;
  goalLowerThirdScorerEl?: HTMLSpanElement | null;
  goalLowerThirdMetaEl?: HTMLSpanElement | null;
}

interface MatchHUDProps {
  homeScore: number;
  awayScore: number;
  half: 1 | 2;
  controlledName: string;
  controlledNumber: number;
  controlledRole: string;
  controlledSkills?: PlayerSkillsProfile;
  eventBanner: string | null;
  refereeToast: RefereeToast | null;
  isPaused: boolean;
  hudRefs: React.MutableRefObject<HudLiveRefs>;
  onPause: () => void;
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
      return 'Low Pass';
    case ActionType.LOB_PASS:
      return 'Lob Pass';
    case ActionType.THROUGH_BALL:
      return 'Through';
    case ActionType.FINESSE_SHOT:
      return 'Finesse';
    case ActionType.SHOOT:
    case ActionType.HEADER_SHOT:
    default:
      return 'Shot';
  }
}

/** High-frequency 60Hz DOM updater for clock, charge gauge, goal wipe, and active player label (zero React re-renders). */
export function syncLiveHudElements(
  refs: HudLiveRefs,
  state: MatchEngineState
): void {
  if (refs.clockTextEl) {
    refs.clockTextEl.textContent = formatMatchClock(state.stats.halfClockSeconds);
  }

  // Goal Lower-Third Wipe
  if (refs.goalLowerThirdWrapEl) {
    const ui10Rt = getReadOnlyUi10RuntimeSoA(state);
    const gt = ui10Rt.goalTelemetry;
    if (gt.active && gt.displayTimerSec > 0) {
      refs.goalLowerThirdWrapEl.style.opacity = '1';
      refs.goalLowerThirdWrapEl.style.visibility = 'visible';
      refs.goalLowerThirdWrapEl.style.transform = 'translateY(0px)';
      refs.goalLowerThirdWrapEl.setAttribute('aria-hidden', 'false');
      if (refs.goalLowerThirdScorerEl) {
        refs.goalLowerThirdScorerEl.textContent = `GOAL! #${gt.scorerShirt} ${gt.scorerName} (${gt.scorerRole})`;
      }
      if (refs.goalLowerThirdMetaEl) {
        refs.goalLowerThirdMetaEl.textContent = `${gt.shotSpeedKmh} km/h · ${gt.shotDistanceM.toFixed(1)}m · ${gt.clockLabel}`;
      }
    } else {
      refs.goalLowerThirdWrapEl.style.opacity = '0';
      refs.goalLowerThirdWrapEl.style.visibility = 'hidden';
      refs.goalLowerThirdWrapEl.style.transform = 'translateY(8px)';
      refs.goalLowerThirdWrapEl.setAttribute('aria-hidden', 'true');
    }
  }

  // Controlled player name sync
  if (refs.skillPlayerNameEl) {
    let ctrl: PlayerState | null = null;
    for (let i = 0; i < state.players.length; i++) {
      if (state.players[i].id === state.controlledPlayerId) {
        ctrl = state.players[i];
        break;
      }
    }
    if (!ctrl && state.players.length > 0) ctrl = state.players[0];
    if (ctrl) {
      refs.skillPlayerNameEl.textContent = `#${ctrl.shirtNumber} ${ctrl.name}`;
      if (refs.skillPlayerStaminaBarEl) {
        const stam01 = Math.max(0.04, Math.min(1, (ctrl.stamina ?? 100) / 100));
        refs.skillPlayerStaminaBarEl.style.transform = `scaleX(${stam01.toFixed(3)})`;
        refs.skillPlayerStaminaBarEl.style.backgroundColor =
          stam01 > 0.55 ? '#34d399' : stam01 > 0.28 ? '#fbbf24' : '#f43f5e';
      }
    }
  }

  // Pass/Shot Charge Indicator
  const ci = state.chargeIndicator;
  const isReleaseFlash = ci.power <= 0.015 && ci.flashTimer > 0;
  const displayPower =
    ci.power > 0.015 ? ci.power : isReleaseFlash ? ci.lockedPower : 0;

  if (refs.shotPowerWrapEl && refs.shotPowerBarEl) {
    if (displayPower > 0.015) {
      const clampedP = Math.min(1, displayPower);
      const inSweetSpot = clampedP >= 0.66 && clampedP <= 0.86;
      refs.shotPowerWrapEl.style.opacity = '1';
      refs.shotPowerWrapEl.style.visibility = 'visible';
      refs.shotPowerWrapEl.setAttribute('aria-hidden', 'false');
      refs.shotPowerBarEl.style.transform = `scaleX(${clampedP})`;
      refs.shotPowerBarEl.style.backgroundColor =
        clampedP < 0.52 ? '#10b981' : clampedP <= 0.86 ? '#f59e0b' : '#f43f5e';
      if (refs.powerLabelEl) {
        refs.powerLabelEl.textContent = getActionLabel(ci.activeAction ?? ci.lockedAction ?? null);
      }
      if (refs.powerValueEl) {
        refs.powerValueEl.textContent = `${Math.round(clampedP * 100)}%`;
        refs.powerValueEl.style.color = inSweetSpot
          ? '#34d399'
          : clampedP > 0.86
            ? '#fb7185'
            : '#fcd34d';
      }
    } else {
      refs.shotPowerWrapEl.style.opacity = '0';
      refs.shotPowerWrapEl.style.visibility = 'hidden';
      refs.shotPowerWrapEl.setAttribute('aria-hidden', 'true');
    }
  }
}

export const MatchHUD: React.FC<MatchHUDProps> = ({
  homeScore,
  awayScore,
  half,
  eventBanner,
  refereeToast,
  isPaused,
  controlledName,
  controlledNumber,
  controlledRole,
  controlledSkills,
  hudRefs,
  onPause,
}) => {
  const [skillsDrawerOpen, setSkillsDrawerOpen] = React.useState(false);

  // Hotkey: [Shift+K] toggle player skills drawer
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      if (e.code === 'KeyK' && e.shiftKey) {
        e.preventDefault();
        setSkillsDrawerOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const toastBorder =
    refereeToast?.kind === 'RED' || refereeToast?.kind === 'PENALTY'
      ? 'border-rose-400/70'
      : refereeToast?.kind === 'YELLOW' || refereeToast?.kind === 'FOUL'
        ? 'border-amber-400/70'
        : refereeToast?.kind === 'ADVANTAGE'
          ? 'border-emerald-400/70'
          : 'border-cyan-400/70';

  return (
    <div className="fixed inset-0 z-10 pointer-events-none flex flex-col justify-between p-3 md:p-4">
      {/* Top Row: Compact Scoreboard (Left) & Single Pause Button (Right) */}
      <div className="flex items-start justify-between gap-3">
        <ScoreboardBar
          homeScore={homeScore}
          awayScore={awayScore}
          half={half}
          hudRefs={hudRefs}
        />

        <button
          type="button"
          tabIndex={-1}
          aria-label={isPaused ? 'Resume Match' : 'Pause Match'}
          title="Pause / Play [P]"
          onClick={(e) => {
            e.currentTarget.blur();
            onPause();
          }}
          className="pointer-events-auto flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-white/14 shadow-lg text-xs font-medium text-slate-100 hover:text-emerald-300 transition-colors cursor-pointer whitespace-nowrap"
          style={{ backgroundColor: 'rgba(6, 15, 14, 0.94)' }}
        >
          {isPaused ? (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <polygon points="6 4 20 12 6 20 6 4" />
            </svg>
          ) : (
            <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <rect x="6" y="4" width="4" height="16" />
              <rect x="14" y="4" width="4" height="16" />
            </svg>
          )}
          <span>{isPaused ? 'Play' : 'Pause'}</span>
        </button>
      </div>

      {/* Transient Event Callout (Goal / Corner / Half-Time) */}
      {eventBanner && (
        <div className="absolute top-3.5 left-1/2 -translate-x-1/2 pointer-events-none">
          <div
            className="px-3.5 py-1 rounded-md border border-emerald-400/35 shadow-xl"
            style={{ backgroundColor: 'rgba(5, 16, 14, 0.92)' }}
          >
            <span className="font-display text-base font-bold tracking-wide text-white whitespace-nowrap">
              {eventBanner}
            </span>
          </div>
        </div>
      )}

      {/* Goal Lower-Third Wipe */}
      <div
        ref={(el) => {
          hudRefs.current.goalLowerThirdWrapEl = el;
        }}
        aria-hidden="true"
        className="absolute bottom-20 left-1/2 -translate-x-1/2 pointer-events-none transition-all duration-200"
        style={{ opacity: 0, visibility: 'hidden', transform: 'translateY(8px)' }}
      >
        <div
          className="flex items-center gap-3 px-4 py-2 rounded-md border border-amber-400/45 shadow-2xl"
          style={{ backgroundColor: 'rgba(6, 15, 14, 0.95)' }}
        >
          <span className="w-1.5 h-7 rounded-xs bg-amber-400 shrink-0" />
          <div className="flex flex-col">
            <span
              ref={(el) => {
                hudRefs.current.goalLowerThirdScorerEl = el;
              }}
              className="font-display text-sm md:text-base font-bold tracking-wide text-white whitespace-nowrap"
            >
              GOAL!
            </span>
            <span
              ref={(el) => {
                hudRefs.current.goalLowerThirdMetaEl = el;
              }}
              className="font-mono-num text-[11px] text-emerald-300 tabular-nums whitespace-nowrap"
            >
              0 km/h · 0.0m
            </span>
          </div>
        </div>
      </div>

      {/* Referee Decision Toast */}
      {refereeToast && (
        <div
          data-testid="referee-toast"
          className={`absolute ${eventBanner ? 'top-13' : 'top-3.5'} left-1/2 -translate-x-1/2 pointer-events-none`}
        >
          <div
            className={`px-3.5 py-1 rounded-md border ${toastBorder} shadow-xl flex items-center gap-2`}
            style={{ backgroundColor: 'rgba(6, 14, 13, 0.95)' }}
          >
            <span className="text-[11px] font-bold tracking-wider text-white whitespace-nowrap">
              {refereeToast.title}
            </span>
            <span className="text-[11px] text-slate-300 whitespace-nowrap">
              {refereeToast.detail}
            </span>
          </div>
        </div>
      )}

      {/* Bottom Left ONLY: Clickable Player Name opening Skills Drawer (bottom-right radar archived) */}
      <div className="flex items-end justify-start">
        <PlayerNameSkillsDrawer
          controlledName={controlledName}
          controlledNumber={controlledNumber}
          controlledRole={controlledRole}
          controlledSkills={controlledSkills}
          skillsDrawerOpen={skillsDrawerOpen}
          onToggleSkillsDrawer={() => setSkillsDrawerOpen((prev) => !prev)}
          playerNameRef={(el) => {
            hudRefs.current.skillPlayerNameEl = el;
          }}
          playerStaminaBarRef={(el) => {
            hudRefs.current.skillPlayerStaminaBarEl = el;
          }}
        />
      </div>
    </div>
  );
};
