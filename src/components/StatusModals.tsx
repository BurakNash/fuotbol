import React from 'react';
import { HalftimeTacticalAdvice } from '../game/ai/types';
import { DIFFICULTY_CONFIGS } from '../game/constants';
import { DifficultyLevel, MatchStats } from '../game/types';
import { MatchComparisonBars } from '../upgrades/ui10/04B_Phase2B_TitleAndModalSubmodules';

interface MatchModalProps {
  mode: 'paused' | 'halftime' | 'fulltime';
  stats: MatchStats;
  difficulty: DifficultyLevel;
  halftimeAdvice?: HalftimeTacticalAdvice | null;
  halftimeLoading?: boolean;
  halftimeError?: string | null;
  onResume?: () => void;
  onStartSecondHalf?: () => void;
  onRestart: () => void;
  onMainMenu: () => void;
}

export const MatchStatusModal: React.FC<MatchModalProps> = ({
  mode,
  stats,
  difficulty,
  halftimeAdvice,
  halftimeLoading,
  halftimeError,
  onResume,
  onStartSecondHalf,
  onRestart,
  onMainMenu,
}) => {
  const totalPoss = Math.max(1, stats.homePossessionTicks + stats.awayPossessionTicks);
  const homePossPct = Math.round((stats.homePossessionTicks / totalPoss) * 100);
  const awayPossPct = 100 - homePossPct;

  const isVictory = stats.homeScore > stats.awayScore;
  const isDraw = stats.homeScore === stats.awayScore;

  const heading =
    mode === 'paused'
      ? 'Match Paused'
      : mode === 'halftime'
        ? 'Half-Time Whistle'
        : isVictory
          ? 'Full-Time Victory'
          : isDraw
            ? 'Full-Time Draw'
            : 'Full-Time Defeat';

  const subtitle =
    mode === 'paused'
      ? `${DIFFICULTY_CONFIGS[difficulty].label} Difficulty · ${stats.half === 1 ? '1st' : '2nd'} Half`
      : mode === 'halftime'
        ? 'First 5:00 completed · Squad recovers +28% stamina for the 2nd Half'
        : `Final Result · ${DIFFICULTY_CONFIGS[difficulty].label} AI`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="match-modal-title"
      className="fixed inset-0 z-30 flex items-center justify-center p-6"
      style={{ backgroundColor: 'rgba(4, 10, 9, 0.82)' }}
    >
      <div
        className="w-full max-w-md max-h-[92vh] overflow-y-auto rounded-xl border border-white/15 p-7 shadow-2xl"
        style={{ backgroundColor: '#081513' }}
      >
        <div className="text-xs font-medium text-emerald-400 mb-1">{subtitle}</div>
        <h2
          id="match-modal-title"
          className="font-display text-4xl font-bold text-white tracking-tight mb-5"
        >
          {heading}
        </h2>

        {/* Score Summary */}
        <div
          className="flex items-center justify-between rounded-lg border border-white/10 px-5 py-4 mb-5"
          style={{ backgroundColor: '#050e0c' }}
        >
          <div>
            <div className="text-xs text-emerald-400 font-semibold">HOME</div>
            <div className="font-display text-xl font-bold text-white">PULSE XI</div>
          </div>
          <div className="font-mono-num text-3xl font-bold text-white">
            {stats.homeScore} <span className="text-slate-500">-</span> {stats.awayScore}
          </div>
          <div className="text-right">
            <div className="text-xs text-rose-400 font-semibold">AWAY</div>
            <div className="font-display text-xl font-bold text-white">ATHLETIC AI</div>
          </div>
        </div>

        {/* 3 Tabular Match Mastery Stat Tiles */}
        <div className="grid grid-cols-3 gap-2.5 mb-4 text-center">
          <div className="rounded-lg border border-white/8 py-3 px-2" style={{ backgroundColor: '#06110f' }}>
            <div className="text-[11px] text-slate-400 mb-1">POSSESSION</div>
            <div className="font-mono-num text-base font-bold text-white">
              {homePossPct}% <span className="text-slate-500">/</span> {awayPossPct}%
            </div>
          </div>
          <div className="rounded-lg border border-white/8 py-3 px-2" style={{ backgroundColor: '#06110f' }}>
            <div className="text-[11px] text-slate-400 mb-1">SHOTS</div>
            <div className="font-mono-num text-base font-bold text-white">
              {stats.homeShots} <span className="text-slate-500">-</span> {stats.awayShots}
            </div>
          </div>
          <div className="rounded-lg border border-white/8 py-3 px-2" style={{ backgroundColor: '#06110f' }}>
            <div className="text-[11px] text-slate-400 mb-1">PASSES</div>
            <div className="font-mono-num text-base font-bold text-white">
              {stats.homePasses} <span className="text-slate-500">-</span> {stats.awayPasses}
            </div>
          </div>
        </div>

        {/* Proportional Head-to-Head Match Comparison Bars */}
        <MatchComparisonBars stats={stats} halftimeAdvice={halftimeAdvice} />

        {/* Quick Controls Reference inside Pause Modal */}
        {mode === 'paused' && (
          <div
            className="rounded-lg border border-white/10 px-4 py-3 mb-5 text-xs text-slate-300"
            style={{ backgroundColor: '#050e0c' }}
          >
            <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-400 mb-2">
              Controls Reference
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px]">
              <div><span className="text-white font-semibold">Arrows</span> Move / Aim</div>
              <div><span className="text-white font-semibold">W / Shift</span> Sprint</div>
              <div><span className="text-white font-semibold">S</span> Pass / Switch</div>
              <div><span className="text-white font-semibold">E</span> Through Ball</div>
              <div><span className="text-white font-semibold">A</span> Lob / Slide</div>
              <div><span className="text-white font-semibold">D (+F)</span> Shoot / Tackle</div>
            </div>
          </div>
        )}

        {/* Halftime Away AI Counter-Tactics Adjustment */}
        {mode === 'halftime' && (
          <div
            data-testid="halftime-tactical-adjustment"
            className="rounded-lg border border-white/10 px-4 py-3 mb-5 text-xs"
            style={{ backgroundColor: '#050e0c' }}
          >
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="font-semibold text-rose-400 uppercase tracking-wide">
                Athletic AI · 2nd Half Counter-Plan
              </span>
              {halftimeAdvice && (
                <span className="font-mono-num text-[11px] text-slate-400">
                  {String(halftimeAdvice.buildUp).replace('_', ' ')} · LINE {halftimeAdvice.lineHeight}
                  {halftimeAdvice.pressTrapSide === -1
                    ? ' · TRAP LEFT'
                    : halftimeAdvice.pressTrapSide === 1
                      ? ' · TRAP RIGHT'
                      : ''}
                </span>
              )}
            </div>
            {halftimeLoading ? (
              <p className="text-slate-400">Analyzing 1st-half telemetry...</p>
            ) : halftimeError ? (
              <p className="text-amber-300/90">
                Tactical service unavailable ({halftimeError}). Default 2nd-half adjustments active.
              </p>
            ) : halftimeAdvice ? (
              <p className="text-slate-200 leading-relaxed">{halftimeAdvice.summary}</p>
            ) : (
              <p className="text-slate-400">Preparing 2nd-half shape...</p>
            )}
          </div>
        )}

        {/* Primary & Secondary Actions */}
        <div className="flex flex-col gap-2.5">
          {mode === 'paused' && onResume && (
            <button
              type="button"
              onClick={onResume}
              className="w-full py-3 px-4 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-sm transition-colors cursor-pointer"
            >
              Resume Match
            </button>
          )}

          {mode === 'halftime' && onStartSecondHalf && (
            <button
              type="button"
              onClick={onStartSecondHalf}
              className="w-full py-3 px-4 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-sm transition-colors cursor-pointer"
            >
              Kick Off 2nd Half (05:00)
            </button>
          )}

          {mode === 'fulltime' && (
            <button
              type="button"
              data-start="true"
              onClick={onRestart}
              className="w-full py-3 px-4 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-sm transition-colors cursor-pointer"
            >
              Play Again
            </button>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            {mode !== 'fulltime' && (
              <button
                type="button"
                onClick={onRestart}
                className="py-2.5 px-4 rounded-lg border border-white/15 hover:border-white/30 text-slate-200 hover:text-white text-sm font-medium transition-colors cursor-pointer"
              >
                Restart Match
              </button>
            )}
            <button
              type="button"
              onClick={onMainMenu}
              className={`${
                mode === 'fulltime' ? 'col-span-2' : ''
              } py-2.5 px-4 rounded-lg border border-white/15 hover:border-white/30 text-slate-300 hover:text-white text-sm font-medium transition-colors cursor-pointer`}
            >
              Title Screen
            </button>
          </div>

        </div>
      </div>
    </div>
  );
};
