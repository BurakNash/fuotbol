import React from 'react';
import { DIFFICULTY_CONFIGS } from '../game/constants';
import { DifficultyLevel } from '../game/types';

interface TitleScreenProps {
  difficulty: DifficultyLevel;
  onSelectDifficulty: (diff: DifficultyLevel) => void;
  onStartMatch: () => void;
  onOpenRoadmap: () => void;
}

export const TitleScreen: React.FC<TitleScreenProps> = ({
  difficulty,
  onSelectDifficulty,
  onStartMatch,
  onOpenRoadmap,
}) => {
  const activeConfig = DIFFICULTY_CONFIGS[difficulty];

  return (
    <div
      className="fixed inset-0 z-20 flex flex-col justify-between p-8 md:p-12 pointer-events-none"
      style={{
        background:
          'linear-gradient(90deg, rgba(5, 11, 10, 0.92) 0%, rgba(5, 11, 10, 0.72) 36%, rgba(5, 11, 10, 0.08) 68%, rgba(5, 11, 10, 0.0) 100%)',
      }}
    >
      {/* Top-Left Custom Inline SVG Crest & Athletic Display Lockup over Calm Negative Space */}
      <div className="max-w-[440px] pointer-events-auto mt-2">
        <div className="flex items-center gap-4 mb-5">
          {/* Bespoke Inline SVG Stadium Shield Emblem */}
          <svg
            width="58"
            height="64"
            viewBox="0 0 58 64"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
            className="shrink-0"
          >
            <path
              d="M29 3L53 12V31C53 46.5 42.6 56.8 29 61C15.4 56.8 5 46.5 5 31V12L29 3Z"
              fill="#071714"
              stroke="#10B981"
              strokeWidth="2.5"
            />
            <path
              d="M29 8L48 15.2V30.8C48 43.4 39.6 52 29 55.6C18.4 52 10 43.4 10 30.8V15.2L29 8Z"
              stroke="#22D3EE"
              strokeOpacity="0.45"
              strokeWidth="1.2"
            />
            {/* Pitch tactical lines inside crest */}
            <circle cx="29" cy="31" r="9.5" stroke="#34D399" strokeWidth="1.8" />
            <line x1="13" y1="31" x2="45" y2="31" stroke="#34D399" strokeWidth="1.4" strokeOpacity="0.6" />
            <circle cx="29" cy="31" r="2.6" fill="#00F5D4" />
            <path d="M23 18L29 13L35 18" stroke="#F8FAFC" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>

          <div>
            <div className="text-xs font-medium tracking-wider text-emerald-400">
              11v11 Tactical Football · 5:00 Halves
            </div>
            <h1
              className="font-display text-5xl md:text-6xl font-bold tracking-tight text-white leading-none mt-0.5"
              style={{ textWrap: 'balance' }}
            >
              PITCH PULSE XI
            </h1>
          </div>
        </div>

        <p className="text-sm text-slate-300 leading-relaxed mb-7 max-w-[39ch]">
          Command a full 11-player tactical squad across a live floodlit pitch with real-time 3D ball aerodynamics, dynamic player stamina, and multi-tier AI.
        </p>

        {/* Adjustable Difficulty Level Segmented Control */}
        <div className="mb-7">
          <div className="flex items-center justify-between text-xs text-slate-400 mb-2">
            <span>AI Match Difficulty</span>
            <span className="text-emerald-400 font-medium">{activeConfig.label}</span>
          </div>
          <div
            role="group"
            aria-label="Select AI Difficulty"
            className="grid grid-cols-3 gap-1.5 p-1.5 rounded-lg border border-white/10"
            style={{ backgroundColor: 'rgba(8, 20, 18, 0.92)' }}
          >
            {(
              [
                DifficultyLevel.AMATEUR,
                DifficultyLevel.SEMI_PRO,
                DifficultyLevel.WORLD_CLASS,
              ] as const
            ).map((lvl) => {
              const selected = difficulty === lvl;
              return (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => onSelectDifficulty(lvl)}
                  aria-pressed={selected}
                  className={`py-2 px-3 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-cyan-400 ${
                    selected
                      ? 'bg-emerald-500 text-slate-950 shadow-sm'
                      : 'text-slate-300 hover:text-white hover:bg-white/5'
                  }`}
                >
                  {DIFFICULTY_CONFIGS[lvl].label}
                </button>
              );
            })}
          </div>
          <p className="text-xs text-slate-400 mt-2 min-h-[1.25rem]">
            {activeConfig.subtitle}
          </p>
        </div>

        {/* Primary CTA + Phase 1 Roadmap Inspection (<= 2 clean actions) */}
        <div className="flex items-center gap-3">
          <button
            type="button"
            data-start="true"
            onClick={(e) => {
              e.currentTarget.blur();
              onStartMatch();
            }}
            className="px-7 py-3.5 rounded-lg bg-emerald-400 hover:bg-emerald-300 active:scale-[0.99] text-slate-950 font-bold text-sm tracking-wide transition-all cursor-pointer whitespace-nowrap shrink-0 shadow-lg focus-visible:outline-2 focus-visible:outline-white"
          >
            Kick Off Match
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              onOpenRoadmap();
            }}
            className="px-4 py-3.5 rounded-lg border border-white/15 hover:border-white/30 text-slate-200 hover:text-white text-sm font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-cyan-400"
            style={{ backgroundColor: 'rgba(10, 24, 21, 0.88)' }}
          >
            Phase 3 Milestones
          </button>
        </div>
      </div>

      {/* Flat Borderless Single-Line Control Hint in Bottom Safe Margin */}
      <div className="text-xs text-slate-300/90 tracking-wide">
        Arrows Move &amp; Aim · W Sprint · S Low Pass · A Lob / Slide Tackle · E Through Ball · D Shoot / Light Tackle · C 3D Cam · P Pause
      </div>
    </div>
  );
};
