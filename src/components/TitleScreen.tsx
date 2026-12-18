import React from 'react';

interface TitleScreenProps {
  onStartMatch: () => void;
}

export const TitleScreen: React.FC<TitleScreenProps> = ({ onStartMatch }) => {
  return (
    <div
      data-testid="title-screen-lightweight"
      className="fixed inset-0 z-20 flex items-center p-6 md:p-14 overflow-hidden"
      style={{
        background:
          'radial-gradient(ellipse 92% 78% at 74% 46%, rgba(43, 104, 34, 0.42) 0%, rgba(16, 46, 25, 0.72) 44%, rgba(5, 11, 10, 0.98) 84%)',
      }}
    >
      {/* Pure Vector Lightweight Floodlit Stadium Pitch Backdrop */}
      <svg
        aria-hidden="true"
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMid slice"
        className="pointer-events-none fixed inset-0 w-full h-full"
      >
        <defs>
          <linearGradient id="titleMowStripe" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#2b6822" stopOpacity="0.22" />
            <stop offset="50%" stopColor="#357d29" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#2b6822" stopOpacity="0.22" />
          </linearGradient>
          <radialGradient id="titleFloodGlow" cx="76%" cy="22%" r="54%">
            <stop offset="0%" stopColor="#a7f3d0" stopOpacity="0.16" />
            <stop offset="48%" stopColor="#10b981" stopOpacity="0.06" />
            <stop offset="100%" stopColor="#050b0a" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="titleLeftScrim" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#050b0a" stopOpacity="0.94" />
            <stop offset="38%" stopColor="#050b0a" stopOpacity="0.74" />
            <stop offset="68%" stopColor="#050b0a" stopOpacity="0.18" />
            <stop offset="100%" stopColor="#050b0a" stopOpacity="0.05" />
          </linearGradient>
        </defs>
        <g transform="skewX(-14) translate(220, 0)">
          <rect x="440" y="0" width="90" height="900" fill="url(#titleMowStripe)" opacity="0.55" />
          <rect x="620" y="0" width="90" height="900" fill="url(#titleMowStripe)" opacity="0.55" />
          <rect x="800" y="0" width="90" height="900" fill="url(#titleMowStripe)" opacity="0.55" />
          <rect x="980" y="0" width="90" height="900" fill="url(#titleMowStripe)" opacity="0.55" />
          <rect x="1160" y="0" width="90" height="900" fill="url(#titleMowStripe)" opacity="0.55" />
        </g>
        <g stroke="#d1fae5" strokeOpacity="0.22" strokeWidth="2.2" fill="none">
          <path d="M510 130 L1370 130 L1420 770 L430 770 Z" />
          <line x1="940" y1="130" x2="925" y2="770" />
          <ellipse cx="932" cy="450" rx="115" ry="96" />
          <circle cx="932" cy="450" r="4.5" fill="#d1fae5" fillOpacity="0.4" />
          <path d="M1230 270 L1382 270 L1404 630 L1212 630 Z" />
          <path d="M1324 360 L1390 360 L1400 540 L1316 540 Z" />
        </g>
        <rect x="0" y="0" width="1440" height="900" fill="url(#titleFloodGlow)" />
        <rect x="0" y="0" width="1440" height="900" fill="url(#titleLeftScrim)" />
      </svg>

      {/* Minimal Crest, Title & Single Start Match Button */}
      <div className="relative z-10 pointer-events-auto flex flex-col items-start gap-7">
        <div className="flex items-center gap-4">
          <svg
            width="54"
            height="60"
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
            <circle cx="29" cy="31" r="9.5" stroke="#34D399" strokeWidth="1.8" />
            <line x1="13" y1="31" x2="45" y2="31" stroke="#34D399" strokeWidth="1.4" strokeOpacity="0.6" />
            <circle cx="29" cy="31" r="2.6" fill="#00F5D4" />
            <path d="M23 18L29 13L35 18" stroke="#F8FAFC" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>

          <h1
            className="font-display text-4xl md:text-5xl font-bold tracking-tight text-white leading-none"
            style={{ textWrap: 'balance' }}
          >
            PITCH PULSE XI
          </h1>
        </div>

        <button
          type="button"
          data-start="true"
          onClick={(e) => {
            e.currentTarget.blur();
            onStartMatch();
          }}
          className="px-8 py-3.5 rounded-lg bg-emerald-400 hover:bg-emerald-300 active:scale-[0.99] text-slate-950 font-bold text-sm tracking-wide transition-all cursor-pointer whitespace-nowrap shrink-0 shadow-lg focus-visible:outline-2 focus-visible:outline-white"
        >
          Start Match
        </button>
      </div>
    </div>
  );
};
