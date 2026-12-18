import React from 'react';
import { XT_COLS, XT_ROWS } from '../../game/ai/spatial';
import { getOrCreateRuntime } from '../../game/ai/types';
import { getOrCreateCollisionRuntime } from '../../game/collision';
import {
  CENTER_CIRCLE_RADIUS,
  GOAL_AREA_DEPTH,
  GOAL_AREA_WIDTH,
  PENALTY_ARC_RADIUS,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PENALTY_SPOT_DISTANCE,
  PITCH_HALF_L,
  PITCH_HALF_W,
  PITCH_LENGTH,
  PITCH_WIDTH,
} from '../../game/constants';
import {
  CORE_ATTRIBUTE_LIST,
  getGiftedSkillDescriptor,
  GiftedSkillTier,
  PlayerSkillsProfile,
} from '../../game/skills';
import { MatchEngineState, PlayerState, TeamSide } from '../../game/types';
import type { ExtendedHudLiveRefs } from './designerTypes';

// MODULE: src/upgrades/ui10/ui/HiDpiTacticalRadar.ts
export function renderHiDpiTacticalRadarZeroGC(
  canvas: HTMLCanvasElement,
  state: MatchEngineState,
  showTacticalOverlay: boolean,
  collisionContactCountEl?: HTMLSpanElement | null,
  collisionMaxPenEl?: HTMLSpanElement | null
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const w = canvas.width;
  const h = canvas.height;
  const pad = 6;
  const innerW = w - pad * 2;
  const innerH = h - pad * 2;

  ctx.clearRect(0, 0, w, h);

  // Deep pitch night turf base with subtle mowing bands
  ctx.fillStyle = 'rgba(6, 20, 17, 0.90)';
  ctx.fillRect(0, 0, w, h);
  const stripeW = innerW / 10;
  ctx.fillStyle = 'rgba(16, 185, 129, 0.045)';
  for (let s = 0; s < 10; s += 2) {
    ctx.fillRect(pad + s * stripeW, pad, stripeW, innerH);
  }

  // Crisp Hi-DPI pitch chalk markings
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.28)';
  ctx.lineWidth = 1.25;
  ctx.strokeRect(pad, pad, innerW, innerH);
  ctx.beginPath();
  ctx.moveTo(w / 2, pad);
  ctx.lineTo(w / 2, h - pad);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(w / 2, h / 2, (innerW * CENTER_CIRCLE_RADIUS) / PITCH_LENGTH, 0, Math.PI * 2);
  ctx.stroke();

  const boxW = (innerW * PENALTY_BOX_DEPTH) / PITCH_LENGTH;
  const boxH = (innerH * PENALTY_BOX_WIDTH) / PITCH_WIDTH;
  ctx.strokeRect(pad, (h - boxH) / 2, boxW, boxH);
  ctx.strokeRect(w - pad - boxW, (h - boxH) / 2, boxW, boxH);

  const gaW = (innerW * GOAL_AREA_DEPTH) / PITCH_LENGTH;
  const gaH = (innerH * GOAL_AREA_WIDTH) / PITCH_WIDTH;
  ctx.strokeRect(pad, (h - gaH) / 2, gaW, gaH);
  ctx.strokeRect(w - pad - gaW, (h - gaH) / 2, gaW, gaH);

  const dArcR = (innerW * PENALTY_ARC_RADIUS) / PITCH_LENGTH;
  const dInsetM = Math.max(0.5, PENALTY_BOX_DEPTH - PENALTY_SPOT_DISTANCE);
  const dInsetPx = (innerW * dInsetM) / PITCH_LENGTH;
  const dMaxAng = Math.acos(Math.min(0.98, dInsetM / PENALTY_ARC_RADIUS));
  ctx.beginPath();
  ctx.arc(pad + boxW - dInsetPx, h / 2, dArcR, -dMaxAng, dMaxAng);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(w - pad - boxW + dInsetPx, h / 2, dArcR, Math.PI - dMaxAng, Math.PI + dMaxAng);
  ctx.stroke();

  const mapX = (px: number) => pad + ((px + PITCH_HALF_L) / PITCH_LENGTH) * innerW;
  const mapY = (pz: number) => pad + ((pz + PITCH_HALF_W) / PITCH_WIDTH) * innerH;

  if (showTacticalOverlay) {
    const colRt = getOrCreateCollisionRuntime(state);
    if (collisionContactCountEl) {
      collisionContactCountEl.textContent = String(colRt.contactCount);
    }
    if (collisionMaxPenEl) {
      collisionMaxPenEl.textContent = `${(colRt.lastMaxPenetration * 1000).toFixed(1)}mm`;
    }

    const rt = getOrCreateRuntime(state);
    const cellW = innerW / XT_COLS;
    const cellH = innerH / XT_ROWS;

    for (let r = 0; r < XT_ROWS; r++) {
      const cy = pad + r * cellH;
      for (let c = 0; c < XT_COLS; c++) {
        const pHome = rt.ppcfHome[r * XT_COLS + c];
        const diff = pHome - 0.5;
        if (diff > 0.06) {
          ctx.fillStyle = `rgba(16, 185, 129, ${Math.min(0.42, diff * 0.9)})`;
          ctx.fillRect(pad + c * cellW, cy, cellW + 0.4, cellH + 0.4);
        } else if (diff < -0.06) {
          ctx.fillStyle = `rgba(244, 63, 94, ${Math.min(0.42, -diff * 0.9)})`;
          ctx.fillRect(pad + c * cellW, cy, cellW + 0.4, cellH + 0.4);
        }
      }
    }

    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1.2;
    const awayLinePx = mapX(rt.awayOffsideLineX);
    ctx.strokeStyle = 'rgba(16, 185, 129, 0.58)';
    ctx.beginPath();
    ctx.moveTo(awayLinePx, pad);
    ctx.lineTo(awayLinePx, h - pad);
    ctx.stroke();

    const homeLinePx = mapX(rt.homeOffsideLineX);
    ctx.strokeStyle = 'rgba(251, 113, 133, 0.58)';
    ctx.beginPath();
    ctx.moveTo(homeLinePx, pad);
    ctx.lineTo(homeLinePx, h - pad);
    ctx.stroke();

    const homeBacklinePx = mapX(rt.homeBackline.targetLineX);
    ctx.setLineDash([5, 3]);
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
    ctx.beginPath();
    ctx.moveTo(homeBacklinePx, pad);
    ctx.lineTo(homeBacklinePx, h - pad);
    ctx.stroke();

    const awayBacklinePx = mapX(rt.awayBackline.targetLineX);
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.75)';
    ctx.beginPath();
    ctx.moveTo(awayBacklinePx, pad);
    ctx.lineTo(awayBacklinePx, h - pad);
    ctx.stroke();
    ctx.restore();

    const findPlayer = (id: string | null): PlayerState | null => {
      if (!id) return null;
      for (let i = 0; i < state.players.length; i++) {
        if (state.players[i].id === id) return state.players[i];
      }
      return null;
    };

    ctx.lineWidth = 1.1;
    ctx.strokeStyle = 'rgba(251, 113, 133, 0.55)';
    rt.awayMarkingMap.forEach((oppId, defId) => {
      const def = findPlayer(defId);
      const opp = findPlayer(oppId);
      if (def && opp) {
        ctx.beginPath();
        ctx.moveTo(mapX(def.pos.x), mapY(def.pos.z));
        ctx.lineTo(mapX(opp.pos.x), mapY(opp.pos.z));
        ctx.stroke();
      }
    });

    ctx.strokeStyle = 'rgba(16, 185, 129, 0.48)';
    rt.homeMarkingMap.forEach((oppId, defId) => {
      const def = findPlayer(defId);
      const opp = findPlayer(oppId);
      if (def && opp) {
        ctx.beginPath();
        ctx.moveTo(mapX(def.pos.x), mapY(def.pos.z));
        ctx.lineTo(mapX(opp.pos.x), mapY(opp.pos.z));
        ctx.stroke();
      }
    });

    const drawTeamPressVectors = (
      press: typeof rt.homePress,
      pressStroke: string,
      coverStroke: string
    ) => {
      const primary = findPlayer(press.primaryId);
      if (primary) {
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = pressStroke;
        ctx.beginPath();
        ctx.moveTo(mapX(primary.pos.x), mapY(primary.pos.z));
        ctx.lineTo(mapX(state.ball.pos.x), mapY(state.ball.pos.z));
        ctx.stroke();

        const shadowTarget = findPlayer(press.shadowTargetId);
        if (shadowTarget) {
          ctx.save();
          ctx.setLineDash([2, 2.5]);
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(mapX(primary.pos.x), mapY(primary.pos.z));
          ctx.lineTo(mapX(shadowTarget.pos.x), mapY(shadowTarget.pos.z));
          ctx.stroke();
          ctx.restore();
        }
      }
      const secondary = findPlayer(press.secondaryId);
      if (secondary) {
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = coverStroke;
        ctx.beginPath();
        ctx.moveTo(mapX(secondary.pos.x), mapY(secondary.pos.z));
        ctx.lineTo(mapX(press.escapeLaneMid.x), mapY(press.escapeLaneMid.z));
        ctx.stroke();
      }
      const coverDef = findPlayer(press.coverDefenderId);
      if (coverDef) {
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = coverStroke;
        ctx.beginPath();
        ctx.moveTo(mapX(coverDef.pos.x), mapY(coverDef.pos.z));
        ctx.lineTo(mapX(press.coverTargetPos.x), mapY(press.coverTargetPos.z));
        ctx.stroke();
      }
    };

    if (state.ball.ownerId !== null) {
      const ownerPlayer = findPlayer(state.ball.ownerId);
      if (ownerPlayer && ownerPlayer.team === TeamSide.AWAY) {
        drawTeamPressVectors(rt.homePress, 'rgba(56, 189, 248, 0.88)', 'rgba(16, 185, 129, 0.78)');
      } else if (ownerPlayer && ownerPlayer.team === TeamSide.HOME) {
        drawTeamPressVectors(rt.awayPress, 'rgba(251, 191, 36, 0.88)', 'rgba(251, 113, 133, 0.78)');
      }
    } else {
      if (rt.homeIntercept.active) {
        const ix = mapX(rt.homeIntercept.interceptPt.x);
        const iy = mapY(rt.homeIntercept.interceptPt.z);
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.95)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(ix, iy, 4.5, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (rt.awayIntercept.active) {
        const ix = mapX(rt.awayIntercept.interceptPt.x);
        const iy = mapY(rt.awayIntercept.interceptPt.z);
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.95)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(ix, iy, 4.5, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    if (colRt.contactCount > 0) {
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.85)';
      ctx.lineWidth = 1.4;
      for (let c = 0; c < colRt.contactCount; c++) {
        const pA = state.players[colRt.idxA[c]];
        const pB = state.players[colRt.idxB[c]];
        if (!pA || !pB) continue;
        ctx.beginPath();
        ctx.moveTo(mapX(pA.pos.x), mapY(pA.pos.z));
        ctx.lineTo(mapX(pB.pos.x), mapY(pB.pos.z));
        ctx.stroke();
      }
    }
  }

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    const rx = mapX(p.pos.x);
    const ry = mapY(p.pos.z);
    const isCtrl = p.id === state.controlledPlayerId;
    const isCarrier = p.id === state.ball.ownerId;

    if (isCtrl) {
      // Crisp directional facing chevron so live dribbling/turning heading is immediately legible
      const fx = Math.cos(p.pelvisYaw);
      const fy = Math.sin(p.pelvisYaw);
      const px = -fy;
      const py = fx;
      ctx.fillStyle = 'rgba(0, 245, 212, 0.85)';
      ctx.beginPath();
      ctx.moveTo(rx + fx * 8.4, ry + fy * 8.4);
      ctx.lineTo(rx + fx * 4.4 + px * 2.7, ry + fy * 4.4 + py * 2.7);
      ctx.lineTo(rx + fx * 4.4 - px * 2.7, ry + fy * 4.4 - py * 2.7);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = '#00f5d4';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(rx, ry, 5.2, 0, Math.PI * 2);
      ctx.stroke();
    } else if (isCarrier) {
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.88)';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(rx, ry, 4.6, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.fillStyle = isCtrl
      ? '#00f5d4'
      : p.team === TeamSide.HOME
        ? '#10b981'
        : '#fb7185';
    ctx.beginPath();
    ctx.arc(rx, ry, isCtrl ? 3.2 : 2.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#090d16';
    ctx.lineWidth = 1.0;
    ctx.stroke();
  }

  const bx = mapX(state.ball.pos.x);
  const by = mapY(state.ball.pos.z);
  const bSpdXZ = Math.hypot(state.ball.vel.x, state.ball.vel.z);
  if (bSpdXZ > 6.5) {
    const tailScale = Math.min(11.0, bSpdXZ * 0.42);
    const invB = 1.0 / bSpdXZ;
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.55)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(bx - state.ball.vel.x * invB * tailScale, by - state.ball.vel.z * invB * tailScale);
    ctx.stroke();
  }
  ctx.fillStyle = '#38bdf8';
  ctx.beginPath();
  ctx.arc(bx, by, 3.0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.0;
  ctx.stroke();
}

// MODULE: src/upgrades/ui10/ui/BroadcastScorebug.tsx
export interface BroadcastScorebugProps {
  homeScore: number;
  awayScore: number;
  half: 1 | 2;
  aiAutoPlayActive: boolean;
  cardSummary: {
    homeYellow: number;
    homeRed: number;
    awayYellow: number;
    awayRed: number;
  };
  hudRefs: React.MutableRefObject<ExtendedHudLiveRefs>;
}

export const BroadcastScorebug: React.FC<BroadcastScorebugProps> = ({
  homeScore,
  awayScore,
  half,
  aiAutoPlayActive,
  cardSummary,
  hudRefs,
}) => {
  return (
    <div className="flex flex-col items-start gap-1">
      <div
        className="flex flex-col rounded-md overflow-hidden border border-white/14 shadow-xl"
        style={{ backgroundColor: 'rgba(6, 15, 14, 0.94)' }}
        aria-label="Match Scoreboard"
      >
        <div className="flex items-center">
          {/* Home Team (Dark Yellow Kit) */}
          <div className="flex items-center gap-1.5 px-2.5 py-1 border-r border-white/10">
            <span className="inline-flex w-2 h-3.5 rounded-xs overflow-hidden border border-amber-300/50 shrink-0">
              <span className="w-1/2 h-full bg-[#967c00]" />
              <span className="w-1/2 h-full bg-[#6e5a00]" />
            </span>
            <span className="font-display text-xs md:text-[13px] font-bold tracking-wide text-white whitespace-nowrap">
              PULSE XI
            </span>
            {cardSummary.homeYellow > 0 && (
              <span
                title={`Home Yellow Cards: ${cardSummary.homeYellow}`}
                className="inline-flex items-center justify-center w-2.5 h-3.5 rounded-[1px] bg-amber-400 text-[8px] font-bold text-slate-950"
              >
                {cardSummary.homeYellow}
              </span>
            )}
            {cardSummary.homeRed > 0 && (
              <span
                title={`Home Red Cards: ${cardSummary.homeRed}`}
                className="inline-flex items-center justify-center w-2.5 h-3.5 rounded-[1px] bg-rose-500 text-[8px] font-bold text-white"
              >
                {cardSummary.homeRed}
              </span>
            )}
          </div>

          {/* Score Numerals */}
          <div
            className="flex items-center gap-1.5 px-2.5 py-0.5 font-mono-num text-base font-bold text-white tabular-nums"
            style={{ backgroundColor: 'rgba(16, 185, 129, 0.16)' }}
          >
            <span data-testid="home-score">{homeScore}</span>
            <span className="text-slate-400 text-xs">-</span>
            <span data-testid="away-score">{awayScore}</span>
          </div>

          {/* Away AI Team */}
          <div className="flex items-center gap-1.5 px-2.5 py-1 border-l border-r border-white/10">
            {cardSummary.awayRed > 0 && (
              <span
                title={`Away Red Cards: ${cardSummary.awayRed}`}
                className="inline-flex items-center justify-center w-2.5 h-3.5 rounded-[1px] bg-rose-500 text-[8px] font-bold text-white"
              >
                {cardSummary.awayRed}
              </span>
            )}
            {cardSummary.awayYellow > 0 && (
              <span
                title={`Away Yellow Cards: ${cardSummary.awayYellow}`}
                className="inline-flex items-center justify-center w-2.5 h-3.5 rounded-[1px] bg-amber-400 text-[8px] font-bold text-slate-950"
              >
                {cardSummary.awayYellow}
              </span>
            )}
            <span className="font-display text-xs md:text-[13px] font-bold tracking-wide text-white whitespace-nowrap">
              ATHLETIC AI
            </span>
            <span className="w-1.5 h-3.5 rounded-xs bg-rose-500 shrink-0" />
          </div>

          {/* Clock + Idle AI Autoplay Indicator */}
          <div className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] whitespace-nowrap">
            <span className="font-semibold text-emerald-400">
              {half === 1 ? '1H' : '2H'}
            </span>
            <span
              ref={(el) => {
                hudRefs.current.clockTextEl = el;
              }}
              data-testid="match-clock"
              className="font-mono-num text-xs font-bold text-slate-100 tabular-nums"
            >
              00:00
            </span>
            {aiAutoPlayActive && (
              <>
                <span aria-hidden="true" className="text-slate-500">
                  ·
                </span>
                <span
                  data-testid="ai-autoplay-indicator"
                  className="text-[11px] font-medium text-cyan-300"
                >
                  AI Auto
                </span>
              </>
            )}
          </div>
        </div>

        {/* Live 60Hz Possession Split Bar + Ball Aerodynamic Telemetry Strip */}
        <div className="flex items-center justify-between gap-2 px-2.5 py-0.5 border-t border-white/8 bg-slate-950/55 text-[9.5px] font-mono-num tabular-nums text-slate-300">
          <div className="flex items-center gap-1.5 min-w-[108px]">
            <span className="text-emerald-400 font-semibold">POSS</span>
            <div className="relative h-1 w-14 rounded-xs bg-rose-500/75 overflow-hidden">
              <div
                ref={(el) => {
                  hudRefs.current.possessionHomeBarEl = el;
                }}
                className="absolute inset-y-0 left-0 bg-emerald-400 origin-left"
                style={{ width: '50%' }}
              />
            </div>
            <span
              ref={(el) => {
                hudRefs.current.possessionHomePctEl = el;
              }}
              className="text-slate-100 font-semibold"
            >
              50%
            </span>
          </div>
          <div className="flex items-center gap-2 text-slate-400">
            <span>
              BALL{' '}
              <span
                ref={(el) => {
                  hudRefs.current.ballSpeedKmhEl = el;
                }}
                className="text-cyan-300 font-semibold"
              >
                0
              </span>{' '}
              km/h
            </span>
            <span>
              SPIN{' '}
              <span
                ref={(el) => {
                  hudRefs.current.ballSpinRpmEl = el;
                }}
                className="text-emerald-300 font-semibold"
              >
                0
              </span>{' '}
              rpm
            </span>
          </div>
        </div>
      </div>

      {/* Slim Pass & Shot Charge Bar (Visible Strictly While Charging Action) */}
      <div
        ref={(el) => {
          hudRefs.current.shotPowerWrapEl = el;
        }}
        data-testid="fifa-power-gauge"
        aria-hidden="true"
        style={{ visibility: 'hidden' }}
        className="w-44 rounded border border-white/14 bg-[#060f0e]/95 px-2 py-1 transition-all duration-100 opacity-0"
      >
        <div className="flex items-center justify-between text-[10px] text-slate-200 mb-0.5">
          <span
            ref={(el) => {
              hudRefs.current.powerLabelEl = el;
            }}
            className="font-medium tracking-wide"
          >
            Shot
          </span>
          <span
            ref={(el) => {
              hudRefs.current.powerValueEl = el;
            }}
            className="font-mono-num font-bold tabular-nums text-amber-300"
          >
            0%
          </span>
        </div>
        <div className="relative h-1.5 w-full rounded-xs bg-slate-800/95 overflow-hidden">
          <div
            ref={(el) => {
              hudRefs.current.shotPowerBarEl = el;
            }}
            className="absolute inset-0 origin-left bg-emerald-400"
          />
          {/* Optimal 78% Strike Sweet-Spot Marker */}
          <div
            aria-hidden="true"
            className="absolute inset-y-0 left-[78%] w-px bg-white/75 pointer-events-none"
          />
        </div>
      </div>
    </div>
  );
};

// MODULE: src/upgrades/ui10/ui/BioKineticPlayerCard.tsx
function getTierAccentClass(tier: GiftedSkillTier): string {
  switch (tier) {
    case GiftedSkillTier.PLATINUM:
      return 'text-cyan-300';
    case GiftedSkillTier.GOLD:
      return 'text-amber-300';
    case GiftedSkillTier.SILVER:
      return 'text-slate-200';
    case GiftedSkillTier.BRONZE:
    default:
      return 'text-orange-300';
  }
}

function getTierShortLabel(tier: GiftedSkillTier): string {
  switch (tier) {
    case GiftedSkillTier.PLATINUM:
      return 'PLAT';
    case GiftedSkillTier.GOLD:
      return 'GOLD';
    case GiftedSkillTier.SILVER:
      return 'SILV';
    case GiftedSkillTier.BRONZE:
    default:
      return 'BRNZ';
  }
}

function getAttrBarColor(rating: number): string {
  if (rating >= 88) return '#22d3ee';
  if (rating >= 78) return '#10b981';
  if (rating >= 66) return '#f59e0b';
  return '#94a3b8';
}

export interface BioKineticPlayerCardProps {
  controlledName: string;
  controlledNumber: number;
  controlledRole: string;
  controlledSkills?: PlayerSkillsProfile;
  skillsDrawerOpen: boolean;
  onToggleSkillsDrawer: () => void;
  hudRefs: React.MutableRefObject<ExtendedHudLiveRefs>;
}

export const BioKineticPlayerCard: React.FC<BioKineticPlayerCardProps> = ({
  controlledName,
  controlledNumber,
  controlledRole,
  controlledSkills,
  skillsDrawerOpen,
  onToggleSkillsDrawer,
  hudRefs,
}) => {
  return (
    <div className="flex flex-col items-start gap-1">
      {skillsDrawerOpen && controlledSkills && (
        <div
          id="hud-skills-drawer"
          data-testid="hud-skills-drawer"
          role="region"
          aria-label="Player 10 Core Attributes and Gifted Skills"
          className="pointer-events-auto rounded border border-white/14 px-2.5 py-2 shadow-xl w-64 text-[10px] text-slate-200"
          style={{ backgroundColor: 'rgba(6, 15, 14, 0.95)' }}
        >
          <div className="flex items-baseline justify-between border-b border-white/10 pb-1 mb-1.5">
            <span className="font-display text-[11px] font-bold text-white truncate">
              #{controlledNumber} {controlledName} · {controlledRole}
            </span>
            <span className="text-[9px] text-slate-400 whitespace-nowrap">
              10 Core · {controlledSkills.giftedSkills.length}/2
            </span>
          </div>

          <div
            data-testid="hud-core-attributes-grid"
            className="grid grid-cols-2 gap-x-3 gap-y-1 mb-2"
          >
            {CORE_ATTRIBUTE_LIST.map((attr) => {
              const val = controlledSkills[attr.key];
              return (
                <div key={attr.key} className="flex flex-col gap-0.5">
                  <div className="flex items-baseline justify-between">
                    <span className="text-slate-300">
                      <span className="font-mono-num text-[9px] text-slate-500 mr-1">
                        {attr.shortCode}
                      </span>
                      {attr.label}
                    </span>
                    <span
                      data-testid={`hud-attr-${attr.shortCode.toLowerCase()}`}
                      className="font-mono-num font-bold text-white tabular-nums"
                    >
                      {val}
                    </span>
                  </div>
                  <div className="relative h-0.5 w-full bg-slate-800 overflow-hidden">
                    <div
                      className="absolute inset-y-0 left-0"
                      style={{
                        width: `${Math.max(4, Math.min(100, val))}%`,
                        backgroundColor: getAttrBarColor(val),
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div
            data-testid="hud-gifted-skills-detail"
            className="border-t border-white/10 pt-1.5 flex flex-col gap-1.5"
          >
            {controlledSkills.giftedSkills.map((equipped) => {
              const desc = getGiftedSkillDescriptor(equipped.id);
              const tierSpec = desc.tiers[equipped.tier];
              const isPlat = equipped.tier === GiftedSkillTier.PLATINUM;
              return (
                <div
                  key={equipped.id}
                  className="rounded border border-white/10 bg-white/[0.02] px-2 py-1"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-display text-[10px] font-bold text-white truncate">
                      {desc.name}
                      {isPlat ? ` · ${desc.platinumTitle}` : ''}
                    </span>
                    <span
                      className={`font-mono-num text-[9px] font-bold tracking-wider uppercase whitespace-nowrap ${getTierAccentClass(equipped.tier)}`}
                    >
                      {getTierShortLabel(equipped.tier)}
                    </span>
                  </div>
                  <p className="text-[9.5px] text-slate-300/85 leading-snug">
                    {tierSpec.summary}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div
        ref={(el) => {
          hudRefs.current.playerCardWrapEl = el;
        }}
        role="region"
        aria-label="Controlled Player Skills"
        data-testid="hud-player-skills-panel"
        className="rounded-md border border-white/14 bg-[#060f0e]/93 px-2.5 py-1.5 shadow-lg select-none w-[232px] pointer-events-auto transition-colors duration-150"
      >
        <div className="flex items-center justify-between gap-1.5 mb-1">
          <div className="flex items-baseline gap-1 min-w-0">
            <span
              ref={(el) => {
                hudRefs.current.skillPlayerNameEl = el;
              }}
              data-testid="hud-skills-player-name"
              className="font-display text-[11px] font-bold tracking-wide text-white truncate max-w-[125px]"
            >
              #{controlledNumber} {controlledName}
            </span>
            <span className="text-[9px] font-semibold tracking-wider text-emerald-300">
              {controlledRole}
            </span>
          </div>
          <button
            type="button"
            tabIndex={-1}
            data-testid="hud-skills-expand-toggle"
            aria-expanded={skillsDrawerOpen}
            aria-controls="hud-skills-drawer"
            title="Inspect 10 Attributes & Gifted Skills [Shift+K]"
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleSkillsDrawer();
            }}
            className="text-[9.5px] font-medium text-cyan-300/90 hover:text-white transition-colors cursor-pointer whitespace-nowrap"
          >
            {skillsDrawerOpen ? 'Hide' : 'Stats'}
          </button>
        </div>

        {/* Restored 60Hz Dual-Reservoir Stamina Bar (Fast Anaerobic + Long-Term Ceiling) */}
        <div className="mb-1.5">
          <div className="flex items-center justify-between text-[9px] text-slate-400 mb-0.5">
            <span className="font-semibold tracking-wider">STAMINA</span>
            <span
              ref={(el) => {
                hudRefs.current.staminaValueEl = el;
              }}
              className="font-mono-num font-bold text-emerald-300 tabular-nums"
            >
              100%
            </span>
          </div>
          <div className="relative h-1 w-full rounded-xs bg-slate-800/90 overflow-hidden">
            <div
              ref={(el) => {
                hudRefs.current.staminaCeilingEl = el;
              }}
              className="absolute inset-y-0 left-0 bg-slate-600/50 origin-left"
              style={{ transform: 'scaleX(1)' }}
            />
            <div
              ref={(el) => {
                hudRefs.current.staminaGhostEl = el;
              }}
              className="absolute inset-y-0 left-0 bg-amber-400/45 origin-left transition-transform duration-150"
              style={{ transform: 'scaleX(1)' }}
            />
            <div
              ref={(el) => {
                hudRefs.current.staminaBarEl = el;
              }}
              className="absolute inset-y-0 left-0 bg-emerald-400 origin-left"
              style={{ transform: 'scaleX(1)' }}
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2">
          {/* Speed (SPD) */}
          <div className="flex flex-col gap-0.5">
            <div className="flex items-baseline justify-between text-[10px]">
              <span className="font-semibold tracking-wider text-slate-400">SPD</span>
              <span
                ref={(el) => {
                  hudRefs.current.skillSpdBaseEl = el;
                }}
                data-testid="hud-skill-spd-base"
                className="font-mono-num font-bold text-slate-100 tabular-nums"
              >
                --
              </span>
            </div>
            <div className="relative h-1 w-full rounded-xs bg-slate-800 overflow-hidden">
              <div
                ref={(el) => {
                  hudRefs.current.skillSpdEffBarEl = el;
                }}
                data-testid="hud-skill-spd-eff"
                className="absolute inset-0 origin-left bg-emerald-400 transition-transform duration-75"
                style={{ transform: 'scaleX(1)' }}
              />
            </div>
          </div>

          {/* Strength (STR) */}
          <div className="flex flex-col gap-0.5">
            <div className="flex items-baseline justify-between text-[10px]">
              <span className="font-semibold tracking-wider text-slate-400">STR</span>
              <span
                ref={(el) => {
                  hudRefs.current.skillStrBaseEl = el;
                }}
                data-testid="hud-skill-str-base"
                className="font-mono-num font-bold text-slate-100 tabular-nums"
              >
                --
              </span>
            </div>
            <div className="relative h-1 w-full rounded-xs bg-slate-800 overflow-hidden">
              <div
                ref={(el) => {
                  hudRefs.current.skillStrEffBarEl = el;
                }}
                data-testid="hud-skill-str-eff"
                className="absolute inset-0 origin-left bg-emerald-400 transition-transform duration-75"
                style={{ transform: 'scaleX(1)' }}
              />
            </div>
          </div>

          {/* Passing (PAS) */}
          <div className="flex flex-col gap-0.5">
            <div className="flex items-baseline justify-between text-[10px]">
              <span className="font-semibold tracking-wider text-slate-400">PAS</span>
              <span
                ref={(el) => {
                  hudRefs.current.skillPasBaseEl = el;
                }}
                data-testid="hud-skill-pas-base"
                className="font-mono-num font-bold text-slate-100 tabular-nums"
              >
                --
              </span>
            </div>
            <div className="relative h-1 w-full rounded-xs bg-slate-800 overflow-hidden">
              <div
                ref={(el) => {
                  hudRefs.current.skillPasEffBarEl = el;
                }}
                data-testid="hud-skill-pas-eff"
                className="absolute inset-0 origin-left bg-emerald-400 transition-transform duration-75"
                style={{ transform: 'scaleX(1)' }}
              />
            </div>
          </div>
        </div>

        {/* Live 60Hz On/Off-Ball W/S/A/E/D Context Key Matrix */}
        <div className="mt-1.5 pt-1 border-t border-white/8 grid grid-cols-5 gap-1 text-[8.5px] font-mono-num">
          {(['W', 'S', 'A', 'E', 'D'] as const).map((k) => (
            <div
              key={k}
              className="flex flex-col items-center rounded bg-slate-900/80 border border-white/8 py-0.5 px-0.5 transition-transform duration-75"
            >
              <span
                ref={(el) => {
                  if (!hudRefs.current.keyBadges) {
                    hudRefs.current.keyBadges = { W: null, S: null, A: null, E: null, D: null };
                  }
                  hudRefs.current.keyBadges[k] = el;
                }}
                className="font-bold text-slate-300 leading-none"
              >
                {k}
              </span>
              <span
                ref={(el) => {
                  if (!hudRefs.current.keyContextLabels) {
                    hudRefs.current.keyContextLabels = { W: null, S: null, A: null, E: null, D: null };
                  }
                  hudRefs.current.keyContextLabels[k] = el;
                }}
                className="text-[7.5px] text-slate-400 truncate max-w-full leading-tight mt-0.5"
              >
                {k === 'W' ? 'SPRINT' : k === 'S' ? 'PASS' : k === 'A' ? 'LOB' : k === 'E' ? 'THRU' : 'SHOOT'}
              </span>
            </div>
          ))}
        </div>

        {/* Ultra-Slim Single-Line Gifted Skills Summary */}
        {controlledSkills && controlledSkills.giftedSkills.length > 0 && (
          <div
            data-testid="hud-gifted-skills-compact"
            className="mt-1 pt-1 border-t border-white/8 flex items-center gap-1 text-[9.5px] leading-none truncate"
          >
            {controlledSkills.giftedSkills.map((equipped, idx) => {
              const desc = getGiftedSkillDescriptor(equipped.id);
              return (
                <React.Fragment key={equipped.id}>
                  {idx > 0 && (
                    <span aria-hidden="true" className="text-slate-400/70 shrink-0">
                      ·
                    </span>
                  )}
                  <span
                    className={`min-w-0 truncate font-medium ${getTierAccentClass(equipped.tier)}`}
                    title={`${desc.name} (${equipped.tier})`}
                  >
                    {desc.name}
                  </span>
                </React.Fragment>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
