import React from 'react';
import { FormationKind, HalftimeTacticalAdvice } from '../../game/ai/types';
import { MatchStats } from '../../game/types';
import phase2Presets from './03_00_ui10Phase2StaticPresets.json';

// MODULE: src/upgrades/ui10/ui/formationMiniPitchSvg.tsx
export const FormationMiniPitchSvg: React.FC<{
  formation: FormationKind;
}> = ({ formation }) => {
  const nodes =
    phase2Presets.formations[formation as keyof typeof phase2Presets.formations] ??
    phase2Presets.formations['4-3-3'];

  const toSvgX = (normX: number): number => 110 + normX * 92;
  const toSvgY = (normZ: number): number => 68 + normZ * 54;

  return (
    <div
      data-testid="formation-mini-pitch-preview"
      className="rounded-lg border border-white/10 p-2.5 mb-4"
      style={{ backgroundColor: 'rgba(6, 17, 15, 0.92)' }}
    >
      <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5 px-0.5">
        <span>Tactical 11-Node Formation Preview</span>
        <span className="font-mono-num text-emerald-400">{formation} · FC IQ SHAPE</span>
      </div>
      <svg
        viewBox="0 0 220 136"
        className="w-full h-[112px] rounded border border-emerald-500/20"
        aria-label={`Tactical diagram for ${formation} formation`}
      >
        <rect x="0" y="0" width="220" height="136" fill="#071a15" />
        {[0, 22, 44, 66, 88, 110, 132, 154, 176, 198].map((sx, idx) => (
          <rect
            key={sx}
            x={sx}
            y="0"
            width="22"
            height="136"
            fill={idx % 2 === 0 ? 'rgba(16, 185, 129, 0.04)' : 'rgba(6, 78, 59, 0.04)'}
          />
        ))}
        <rect
          x="8"
          y="8"
          width="204"
          height="120"
          fill="none"
          stroke="rgba(52, 211, 153, 0.32)"
          strokeWidth="1.2"
        />
        <line
          x1="110"
          y1="8"
          x2="110"
          y2="128"
          stroke="rgba(52, 211, 153, 0.28)"
          strokeWidth="1.2"
        />
        <circle
          cx="110"
          cy="68"
          r="18"
          fill="none"
          stroke="rgba(52, 211, 153, 0.28)"
          strokeWidth="1.2"
        />
        <rect
          x="8"
          y="34"
          width="28"
          height="68"
          fill="none"
          stroke="rgba(52, 211, 153, 0.25)"
          strokeWidth="1.1"
        />
        <rect
          x="184"
          y="34"
          width="28"
          height="68"
          fill="none"
          stroke="rgba(52, 211, 153, 0.25)"
          strokeWidth="1.1"
        />

        {nodes.map((n) => {
          const cx = toSvgX(n.normX);
          const cy = toSvgY(n.normZ);
          const isGK = n.role === 'GK';
          const isAtt = n.role === 'ST' || n.role === 'WG';
          const fillHex = isGK ? '#f59e0b' : isAtt ? '#22d3ee' : '#10b981';
          return (
            <g
              key={n.slot}
              style={{
                transition: 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1)',
                transform: `translate(${cx.toFixed(1)}px, ${cy.toFixed(1)}px)`,
              }}
            >
              <circle
                cx="0"
                cy="0"
                r="7.4"
                fill="#04100d"
                stroke={fillHex}
                strokeWidth="1.8"
              />
              <text
                x="0"
                y="0.6"
                textAnchor="middle"
                dominantBaseline="central"
                fill="#f8fafc"
                fontSize="6.8"
                fontWeight="700"
                fontFamily="JetBrains Mono, monospace"
              >
                {n.shirt}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
};

// MODULE: src/upgrades/ui10/ui/matchComparisonBars.tsx
export const MatchComparisonBars: React.FC<{
  stats: MatchStats;
  halftimeAdvice?: HalftimeTacticalAdvice | null;
}> = ({ stats, halftimeAdvice }) => {
  const totalPoss = Math.max(1, stats.homePossessionTicks + stats.awayPossessionTicks);
  const homePossPct = Math.round((stats.homePossessionTicks / totalPoss) * 100);
  const awayPossPct = 100 - homePossPct;

  const rows: Array<{
    label: string;
    homeVal: number;
    awayVal: number;
    suffix?: string;
  }> = [
    { label: 'POSSESSION', homeVal: homePossPct, awayVal: awayPossPct, suffix: '%' },
    { label: 'SHOTS', homeVal: stats.homeShots, awayVal: stats.awayShots },
    { label: 'PASSES COMPLETED', homeVal: stats.homePasses, awayVal: stats.awayPasses },
    { label: 'TACKLES WON', homeVal: stats.homeTackles, awayVal: stats.awayTackles },
    {
      label: 'AERIAL HEADERS',
      homeVal: stats.homeHeaders,
      awayVal: stats.awayHeaders,
    },
  ];

  return (
    <div
      data-testid="match-comparison-bars"
      className="rounded-lg border border-white/10 p-3.5 mb-5 space-y-2.5"
      style={{ backgroundColor: '#050e0c' }}
    >
      {rows.map((r) => {
        const sum = r.homeVal + r.awayVal;
        const homeRatio = sum > 0 ? Math.round((r.homeVal / sum) * 100) : 50;
        const awayRatio = 100 - homeRatio;
        return (
          <div key={r.label}>
            <div className="flex items-center justify-between text-[11px] font-mono-num mb-1">
              <span className="font-bold text-emerald-300">
                {r.homeVal}
                {r.suffix ?? ''}
              </span>
              <span className="text-[10px] font-sans font-semibold tracking-wider text-slate-400">
                {r.label}
              </span>
              <span className="font-bold text-rose-300">
                {r.awayVal}
                {r.suffix ?? ''}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full overflow-hidden flex bg-slate-900">
              <div
                className="h-full bg-emerald-400 transition-all duration-300"
                style={{ width: `${homeRatio}%` }}
              />
              <div
                className="h-full bg-rose-500 transition-all duration-300"
                style={{ width: `${awayRatio}%` }}
              />
            </div>
          </div>
        );
      })}

      {halftimeAdvice && (
        <div className="pt-2 mt-2 border-t border-white/10 flex items-center justify-between text-[10px] text-slate-300">
          <span className="uppercase tracking-wider text-slate-400 font-semibold">
            AI Defensive Line Height
          </span>
          <span className="font-mono-num text-cyan-300 font-bold">
            {halftimeAdvice.lineHeight}% ·{' '}
            {halftimeAdvice.pressTrapSide === -1
              ? 'LEFT FLANK TRAP'
              : halftimeAdvice.pressTrapSide === 1
                ? 'RIGHT FLANK TRAP'
                : 'CENTRAL BLOCK'}
          </span>
        </div>
      )}
    </div>
  );
};
