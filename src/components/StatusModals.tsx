import React from 'react';
import { DEVELOPMENT_ROADMAP, DIFFICULTY_CONFIGS } from '../game/constants';
import { DifficultyLevel, MatchStats } from '../game/types';

interface MatchModalProps {
  mode: 'paused' | 'halftime' | 'fulltime';
  stats: MatchStats;
  difficulty: DifficultyLevel;
  onResume?: () => void;
  onStartSecondHalf?: () => void;
  onRestart: () => void;
  onMainMenu: () => void;
}

export const MatchStatusModal: React.FC<MatchModalProps> = ({
  mode,
  stats,
  difficulty,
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
        className="w-full max-w-md rounded-xl border border-white/15 p-7 shadow-2xl"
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
        <div className="grid grid-cols-3 gap-2.5 mb-6 text-center">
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

interface RoadmapModalProps {
  onClose: () => void;
}

export const RoadmapModal: React.FC<RoadmapModalProps> = ({ onClose }) => {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="roadmap-modal-title"
      className="fixed inset-0 z-40 flex items-center justify-center p-6"
      style={{ backgroundColor: 'rgba(4, 10, 9, 0.85)' }}
    >
      <div
        className="w-full max-w-2xl max-h-[86vh] overflow-y-auto rounded-xl border border-white/15 p-7 shadow-2xl"
        style={{ backgroundColor: '#081513' }}
      >
        <div className="flex items-start justify-between gap-4 mb-6">
          <div>
            <div className="text-xs font-medium text-emerald-400 mb-1">
              Engineering Schedule · 1-Hour Development Segments
            </div>
            <h2
              id="roadmap-modal-title"
              className="font-display text-3xl font-bold text-white tracking-tight"
            >
              Project Development Phases
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Development Roadmap"
            className="px-3.5 py-2 rounded-lg border border-white/15 hover:border-white/30 text-xs font-semibold text-slate-200 hover:text-white cursor-pointer"
          >
            Close
          </button>
        </div>

        <div className="space-y-5">
          {DEVELOPMENT_ROADMAP.map((item) => {
            const isDone = item.status === 'completed';
            return (
              <div
                key={item.phase}
                className="pb-5 border-b border-white/10 last:border-b-0 last:pb-0"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
                  <h3 className="text-base font-semibold text-white">
                    0{item.phase}. {item.title}
                  </h3>
                  <div className="text-xs text-slate-400 font-mono-num">
                    <span>{item.duration}</span>
                    <span aria-hidden="true"> · </span>
                    <span className={isDone ? 'text-emerald-400 font-semibold' : 'text-slate-400'}>
                      {isDone ? `Phase ${item.phase} Complete` : 'Scheduled'}
                    </span>
                  </div>
                </div>
                <ul className="space-y-1.5 text-xs text-slate-300 leading-relaxed">
                  {item.deliverables.map((line, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <span className={isDone ? 'text-emerald-400' : 'text-slate-500'}>
                        {isDone ? '✓' : '·'}
                      </span>
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
