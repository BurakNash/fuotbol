import React, { useEffect, useRef } from 'react';
import {
  GOAL_DEPTH,
  GOAL_HALF_W,
  PENALTY_ARC_RADIUS,
  PENALTY_BOX_DEPTH,
  PENALTY_BOX_WIDTH,
  PENALTY_SPOT_DISTANCE,
  PITCH_HALF_L,
  PITCH_HALF_W,
  CENTER_CIRCLE_RADIUS,
  GOAL_AREA_DEPTH,
  GOAL_AREA_WIDTH,
} from '../game/constants';
import { MatchEngineState, PlayerRole, TeamSide } from '../game/types';

export interface Tactical2DCanvasController {
  renderStep: (state: MatchEngineState, aimAngleWorld: number | null) => void;
}

interface Tactical2DFallbackCanvasProps {
  controllerRef: React.MutableRefObject<Tactical2DCanvasController | null>;
}

/**
 * Hardware-independent HTML5 2D Tactical Pitch Renderer.
 * Runs the exact same 11v11 MatchEngineState, ball physics, AI, and HUD when WebGL 3D is unavailable.
 */
export const Tactical2DFallbackCanvas: React.FC<Tactical2DFallbackCanvasProps> = ({
  controllerRef,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    };
    resize();
    window.addEventListener('resize', resize);

    controllerRef.current = {
      renderStep(state: MatchEngineState, aimAngleWorld: number | null) {
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const W = canvas.width;
        const H = canvas.height;
        ctx.clearRect(0, 0, W, H);

        // Dark stadium surround
        ctx.fillStyle = '#07110f';
        ctx.fillRect(0, 0, W, H);

        const padX = W * 0.06;
        const padY = H * 0.11;
        const availW = Math.max(120, W - padX * 2);
        const availH = Math.max(90, H - padY * 2);
        const worldW = (PITCH_HALF_L + GOAL_DEPTH + 1.5) * 2;
        const worldH = (PITCH_HALF_W + 2.0) * 2;
        const scale = Math.min(availW / worldW, availH / worldH);
        const cx = W * 0.5;
        const cy = H * 0.5;

        const toScreenX = (wx: number) => cx + wx * scale;
        const toScreenY = (wz: number) => cy + wz * scale;

        const pitchLeft = toScreenX(-PITCH_HALF_L);
        const pitchTop = toScreenY(-PITCH_HALF_W);
        const pitchW = PITCH_HALF_L * 2 * scale;
        const pitchH = PITCH_HALF_W * 2 * scale;

        // Mowed turf stripes
        const stripeCount = 16;
        const stripeW = pitchW / stripeCount;
        for (let s = 0; s < stripeCount; s++) {
          ctx.fillStyle = s % 2 === 0 ? '#2b6822' : '#317427';
          ctx.fillRect(pitchLeft + s * stripeW, pitchTop, stripeW + 0.5, pitchH);
        }

        // Pitch chalk lines
        ctx.strokeStyle = 'rgba(236, 253, 245, 0.78)';
        ctx.lineWidth = Math.max(1.5, scale * 0.18);
        ctx.strokeRect(pitchLeft, pitchTop, pitchW, pitchH);

        // Halfway line & center circle
        ctx.beginPath();
        ctx.moveTo(cx, pitchTop);
        ctx.lineTo(cx, pitchTop + pitchH);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(cx, cy, CENTER_CIRCLE_RADIUS * scale, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = 'rgba(236, 253, 245, 0.85)';
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(2, scale * 0.28), 0, Math.PI * 2);
        ctx.fill();

        // Penalty boxes, 6-yard boxes, arcs, and goals
        for (const side of [-1, 1]) {
          const goalLineX = toScreenX(side * PITCH_HALF_L);
          const boxDepthPx = PENALTY_BOX_DEPTH * scale;
          const boxHalfHPx = PENALTY_BOX_WIDTH * 0.5 * scale;
          const sixDepthPx = GOAL_AREA_DEPTH * scale;
          const sixHalfHPx = GOAL_AREA_WIDTH * 0.5 * scale;

          ctx.strokeRect(
            side === -1 ? goalLineX : goalLineX - boxDepthPx,
            cy - boxHalfHPx,
            boxDepthPx,
            boxHalfHPx * 2
          );
          ctx.strokeRect(
            side === -1 ? goalLineX : goalLineX - sixDepthPx,
            cy - sixHalfHPx,
            sixDepthPx,
            sixHalfHPx * 2
          );

          const spotX = toScreenX(side * (PITCH_HALF_L - PENALTY_SPOT_DISTANCE));
          ctx.beginPath();
          ctx.arc(spotX, cy, Math.max(1.8, scale * 0.22), 0, Math.PI * 2);
          ctx.fill();

          // Penalty arc outside box
          const dxBox = (PENALTY_BOX_DEPTH - PENALTY_SPOT_DISTANCE) / PENALTY_ARC_RADIUS;
          const arcHalfAngle = Math.acos(Math.min(1, Math.max(-1, dxBox)));
          ctx.beginPath();
          if (side === -1) {
            ctx.arc(spotX, cy, PENALTY_ARC_RADIUS * scale, -arcHalfAngle, arcHalfAngle);
          } else {
            ctx.arc(
              spotX,
              cy,
              PENALTY_ARC_RADIUS * scale,
              Math.PI - arcHalfAngle,
              Math.PI + arcHalfAngle
            );
          }
          ctx.stroke();

          // Goal net box
          const goalDepthPx = GOAL_DEPTH * scale;
          const goalHalfHPx = GOAL_HALF_W * scale;
          ctx.fillStyle = 'rgba(241, 245, 249, 0.16)';
          ctx.strokeStyle = 'rgba(248, 250, 252, 0.92)';
          ctx.fillRect(
            side === -1 ? goalLineX - goalDepthPx : goalLineX,
            cy - goalHalfHPx,
            goalDepthPx,
            goalHalfHPx * 2
          );
          ctx.strokeRect(
            side === -1 ? goalLineX - goalDepthPx : goalLineX,
            cy - goalHalfHPx,
            goalDepthPx,
            goalHalfHPx * 2
          );
          ctx.strokeStyle = 'rgba(236, 253, 245, 0.78)';
        }

        // Players (22)
        const playerR = Math.max(5.5, scale * 1.18);
        for (let i = 0; i < state.players.length; i++) {
          const p = state.players[i];
          const px = toScreenX(p.pos.x);
          const py = toScreenY(p.pos.z);
          const isCtrl = p.id === state.controlledPlayerId;
          const isHome = p.team === TeamSide.HOME;

          if (isCtrl) {
            ctx.strokeStyle = '#22d3ee';
            ctx.lineWidth = Math.max(2, scale * 0.28);
            ctx.beginPath();
            ctx.arc(px, py, playerR * 1.48, 0, Math.PI * 2);
            ctx.stroke();

            if (aimAngleWorld !== null) {
              ctx.strokeStyle = 'rgba(34, 211, 238, 0.55)';
              ctx.beginPath();
              ctx.moveTo(px, py);
              ctx.lineTo(
                px + Math.cos(aimAngleWorld) * playerR * 2.8,
                py + Math.sin(aimAngleWorld) * playerR * 2.8
              );
              ctx.stroke();
            }
          }

          // Facing notch
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
          ctx.lineWidth = Math.max(1.5, scale * 0.22);
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(
            px + Math.cos(p.facing) * playerR * 1.32,
            py + Math.sin(p.facing) * playerR * 1.32
          );
          ctx.stroke();

          // Kit circle
          ctx.fillStyle =
            p.role === PlayerRole.GK
              ? isHome
                ? '#38bdf8'
                : '#a855f7'
              : isHome
                ? '#facc15'
                : '#f43f5e';
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = Math.max(1.4, scale * 0.18);
          ctx.beginPath();
          ctx.arc(px, py, playerR, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          // Shirt number
          ctx.fillStyle = isHome && p.role !== PlayerRole.GK ? '#0f172a' : '#ffffff';
          ctx.font = `700 ${Math.max(8, Math.round(playerR * 1.05))}px sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(p.shirtNumber), px, py + 0.5);
        }

        // Ball shadow + ball (scales slightly with height y)
        const b = state.ball;
        const bx = toScreenX(b.pos.x);
        const by = toScreenY(b.pos.z);
        const alt = Math.max(0, b.pos.y - 0.11);
        const ballR = Math.max(3.6, scale * (0.62 + Math.min(0.45, alt * 0.16)));

        ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
        ctx.beginPath();
        ctx.arc(bx + alt * scale * 0.28, by + alt * scale * 0.35, ballR * 0.95, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = Math.max(1.2, scale * 0.15);
        ctx.beginPath();
        ctx.arc(bx, by - alt * scale * 0.45, ballR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      },
    };

    return () => {
      window.removeEventListener('resize', resize);
      controllerRef.current = null;
    };
  }, [controllerRef]);

  return (
    <canvas
      ref={canvasRef}
      data-testid="tactical-2d-fallback-canvas"
      className="fixed inset-0 w-full h-full block"
    />
  );
};
