import React from 'react';
import {
  GIFTED_SKILL_REGISTRY,
  PlayerSkillsProfile,
} from '../game/skills';

interface PlayerNameSkillsDrawerProps {
  controlledName: string;
  controlledNumber: number;
  controlledRole: string;
  controlledSkills?: PlayerSkillsProfile;
  skillsDrawerOpen: boolean;
  onToggleSkillsDrawer: () => void;
  playerNameRef?: (el: HTMLSpanElement | null) => void;
  playerStaminaBarRef?: (el: HTMLDivElement | null) => void;
}

const CORE_SKILL_ROWS: ReadonlyArray<{
  key: keyof Pick<
    PlayerSkillsProfile,
    | 'speed'
    | 'acceleration'
    | 'agility'
    | 'balance'
    | 'ballControl'
    | 'passing'
    | 'finishing'
    | 'strength'
    | 'anticipation'
    | 'spatialIq'
  >;
  label: string;
}> = [
  { key: 'speed', label: 'Speed' },
  { key: 'acceleration', label: 'Accel' },
  { key: 'agility', label: 'Agility' },
  { key: 'balance', label: 'Balance' },
  { key: 'ballControl', label: 'Control' },
  { key: 'passing', label: 'Passing' },
  { key: 'finishing', label: 'Finish' },
  { key: 'strength', label: 'Strength' },
  { key: 'anticipation', label: 'Anticip.' },
  { key: 'spatialIq', label: 'Scan IQ' },
];

const TIER_TEXT_CLASS: Record<string, string> = {
  PLATINUM: 'text-cyan-300',
  GOLD: 'text-amber-300',
  SILVER: 'text-slate-200',
  BRONZE: 'text-orange-300',
};

/**
 * Minimal bottom-left player name chip. Clicking the player name (or pressing Shift+K)
 * toggles the Skills drawer showing all 10 live attributes and equipped Gifted Skills.
 */
export const PlayerNameSkillsDrawer: React.FC<PlayerNameSkillsDrawerProps> = ({
  controlledName,
  controlledNumber,
  controlledRole,
  controlledSkills,
  skillsDrawerOpen,
  onToggleSkillsDrawer,
  playerNameRef,
  playerStaminaBarRef,
}) => {
  const gifted = controlledSkills?.giftedSkills ?? [];

  return (
    <div className="flex flex-col items-start gap-1.5 pointer-events-auto">
      {skillsDrawerOpen && controlledSkills && (
        <div
          data-testid="hud-skills-drawer"
          role="region"
          aria-label="Player Skills"
          className="w-64 rounded-md border border-white/15 px-3 py-2.5 shadow-2xl text-xs text-slate-200"
          style={{ backgroundColor: 'rgba(6, 15, 14, 0.96)' }}
        >
          <div className="flex items-center justify-between border-b border-white/10 pb-1.5 mb-2">
            <span className="font-display font-bold text-white tracking-wide">
              #{controlledNumber} {controlledName}
            </span>
            <span className="font-mono-num text-[10px] font-semibold text-emerald-300 uppercase">
              {controlledRole}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono-num tabular-nums text-[11px]">
            {CORE_SKILL_ROWS.map(({ key, label }) => {
              const val = Math.round(controlledSkills[key] ?? 70);
              const col =
                val >= 86
                  ? 'text-emerald-300'
                  : val >= 76
                    ? 'text-cyan-300'
                    : 'text-slate-200';
              return (
                <div key={key} className="flex items-center justify-between">
                  <span className="text-slate-400">{label}</span>
                  <span className={`font-semibold ${col}`}>{val}</span>
                </div>
              );
            })}
          </div>

          {gifted.length > 0 && (
            <div className="mt-2 pt-2 border-t border-white/10 flex flex-col gap-1">
              <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                Gifted Skills
              </span>
              {gifted.map((slot) => {
                const def = GIFTED_SKILL_REGISTRY[slot.id];
                const tierCls = TIER_TEXT_CLASS[slot.tier] ?? 'text-emerald-300';
                return (
                  <div
                    key={slot.id}
                    className="flex items-center justify-between text-[11px] gap-2"
                  >
                    <span className="text-slate-100 truncate">
                      {def ? def.name : slot.id}
                    </span>
                    <span className={`font-mono-num text-[10px] font-bold shrink-0 ${tierCls}`}>
                      {slot.tier}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <button
        type="button"
        tabIndex={-1}
        data-testid="hud-player-name-btn"
        aria-expanded={skillsDrawerOpen}
        aria-label={`#${controlledNumber} ${controlledName}`}
        title="Click to view player skills [Shift+K]"
        onClick={(e) => {
          e.currentTarget.blur();
          onToggleSkillsDrawer();
        }}
        className="relative overflow-hidden flex items-center gap-2 px-3 py-1.5 rounded-md border border-white/15 hover:border-emerald-400/50 text-xs font-display font-bold tracking-wide text-white hover:text-emerald-300 shadow-lg transition-colors cursor-pointer whitespace-nowrap"
        style={{ backgroundColor: 'rgba(6, 15, 14, 0.94)' }}
      >
        <span
          ref={playerNameRef}
          className="whitespace-nowrap"
        >
          #{controlledNumber} {controlledName}
        </span>
        <span className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 bg-slate-800/90">
          <div
            ref={playerStaminaBarRef}
            className="h-full w-full origin-left bg-emerald-400 transition-transform duration-75"
            style={{ transform: 'scaleX(1)' }}
          />
        </span>
      </button>
    </div>
  );
};
