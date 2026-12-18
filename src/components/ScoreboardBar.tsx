import React from 'react';

export interface ScoreboardBarRefs {
  clockTextEl: HTMLSpanElement | null;
  shotPowerWrapEl: HTMLDivElement | null;
  shotPowerBarEl: HTMLDivElement | null;
  powerLabelEl: HTMLSpanElement | null;
  powerValueEl: HTMLSpanElement | null;
}

interface ScoreboardBarProps {
  homeScore: number;
  awayScore: number;
  half: 1 | 2;
  hudRefs: React.MutableRefObject<ScoreboardBarRefs>;
}

/**
 * Compact top-left scoreboard displaying ONLY Team Names, Scores, Match Duration,
 * and the transient shot/pass charge gauge when holding action keys.
 */
export const ScoreboardBar: React.FC<ScoreboardBarProps> = ({
  homeScore,
  awayScore,
  half,
  hudRefs,
}) => {
  return (
    <div className="flex flex-col items-start gap-1.5 pointer-events-auto">
      <div
        role="region"
        aria-label="Match Scoreboard"
        data-testid="hud-scoreboard"
        className="flex items-center rounded-md border border-white/14 shadow-lg overflow-hidden text-xs"
        style={{ backgroundColor: 'rgba(6, 15, 14, 0.94)' }}
      >
        <div className="flex items-center gap-1.5 px-2.5 py-1.5">
          <span className="w-1.5 h-3.5 rounded-xs bg-amber-400 shrink-0" />
          <span className="font-display font-bold tracking-wide text-slate-100 whitespace-nowrap">
            PULSE XI
          </span>
        </div>

        <div
          className="flex items-center gap-1.5 px-2.5 py-1.5 border-x border-white/10 font-mono-num tabular-nums text-sm font-bold text-white"
          style={{ backgroundColor: 'rgba(12, 26, 24, 0.96)' }}
        >
          <span data-testid="score-home">{homeScore}</span>
          <span className="text-slate-500 text-xs">-</span>
          <span data-testid="score-away">{awayScore}</span>
        </div>

        <div className="flex items-center gap-1.5 px-2.5 py-1.5">
          <span className="font-display font-bold tracking-wide text-slate-100 whitespace-nowrap">
            ATHLETIC AI
          </span>
          <span className="w-1.5 h-3.5 rounded-xs bg-rose-500 shrink-0" />
        </div>

        <div className="flex items-center gap-1.5 px-2.5 py-1.5 border-l border-white/10 font-mono-num tabular-nums text-emerald-300 font-semibold whitespace-nowrap">
          <span className="text-[10px] text-slate-400 font-bold">{half === 1 ? '1H' : '2H'}</span>
          <span
            ref={(el) => {
              hudRefs.current.clockTextEl = el;
            }}
            data-testid="match-clock"
          >
            00:00
          </span>
        </div>
      </div>

      {/* Slim transient pass/shot charge gauge (only visible while holding S/A/E/D) */}
      <div
        ref={(el) => {
          hudRefs.current.shotPowerWrapEl = el;
        }}
        aria-hidden="true"
        className="w-44 rounded border border-white/14 px-2 py-1 shadow-md transition-opacity duration-100"
        style={{
          backgroundColor: 'rgba(6, 15, 14, 0.92)',
          opacity: 0,
          visibility: 'hidden',
        }}
      >
        <div className="flex items-center justify-between text-[10px] font-semibold mb-0.5">
          <span
            ref={(el) => {
              hudRefs.current.powerLabelEl = el;
            }}
            className="text-slate-200 tracking-wide"
          >
            Shot
          </span>
          <span
            ref={(el) => {
              hudRefs.current.powerValueEl = el;
            }}
            className="font-mono-num tabular-nums text-emerald-300"
          >
            0%
          </span>
        </div>
        <div className="h-1.5 w-full rounded-xs bg-slate-800 overflow-hidden">
          <div
            ref={(el) => {
              hudRefs.current.shotPowerBarEl = el;
            }}
            className="h-full w-full origin-left bg-emerald-400"
            style={{ transform: 'scaleX(0)' }}
          />
        </div>
      </div>
    </div>
  );
};
