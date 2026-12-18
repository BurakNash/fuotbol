/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { WebGLFallbackCard } from './components/ErrorBoundary';
import {
  HudLiveRefs,
  MatchHUD,
  syncLiveHudElements,
} from './components/MatchHUD';
import { MatchStatusModal } from './components/StatusModals';
import {
  Tactical2DCanvasController,
  Tactical2DFallbackCanvas,
} from './components/Tactical2DFallbackCanvas';
import { TitleScreen } from './components/TitleScreen';
import { StadiumAudio } from './game/audio';
import {
  GAMEPLAY_TEMPO_SCALE,
  USER_IDLE_AI_TAKEOVER_SECONDS,
} from './game/constants';
import {
  applyHalftimeAdviceToAway,
  getHalftimeTelemetrySnapshot,
  HalftimeTacticalAdvice,
  setHomeFormation,
} from './game/ai/types';
import {
  createInitialMatchState,
  startSecondHalf,
  stepMatchEngine,
} from './game/engine';
import { applyPreviewScenario } from './game/previewScenarios';
import { getOrCreateRealismRuntime, resetRealismRuntime } from './game/realismRuntime';
import { runOfflineCounterfactualReplayAttribution } from './game/ai/actingBrain';
import {
  createReplayScratchState,
  ReplayRingBuffer,
} from './game/replayBuffer';
import { PlayerSkillsProfile } from './game/skills';
import {
  CameraPreset,
  DifficultyLevel,
  InputSnapshot,
  MatchEngineState,
  MatchPhase,
  MatchStats,
  RefereeToast,
  TeamSide,
  TurfSurfacePreset,
} from './game/types';
import {
  createStadiumScene,
  StadiumSceneController,
} from './three/StadiumScene';

type AppShellState = 'title' | 'playing' | 'paused' | 'gameover';

export default function App() {
  const searchParams =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search)
      : null;
  const autostartRequested = searchParams?.get('autostart') === '1';
  const previewScenarioParam = searchParams?.get('previewScenario') || '';
  const [shellState, setShellState] = useState<AppShellState>(
    autostartRequested ? 'playing' : 'title'
  );
  const difficulty = DifficultyLevel.WORLD_CLASS;
  const cameraPreset = CameraPreset.HYBRID_TOPDOWN;

  const engineRef = useRef<MatchEngineState>(
    (() => {
      const init = createInitialMatchState(DifficultyLevel.WORLD_CLASS, TurfSurfacePreset.DRY_GRASS);
      setHomeFormation(init, '4-3-3');
      if (autostartRequested && previewScenarioParam) {
        applyPreviewScenario(init, previewScenarioParam);
      }
      return init;
    })()
  );

  const [halftimeDirector, setHalftimeDirector] = useState<{
    loading: boolean;
    advice: HalftimeTacticalAdvice | null;
    error: string | null;
  }>({
    loading: false,
    advice: null,
    error: null,
  });

  const [webglError, setWebglError] = useState<string | null>(null);
  const [webglContextLost, setWebglContextLost] = useState(false);
  const [webglRetryNonce, setWebglRetryNonce] = useState(0);
  const [fallback2DActive, setFallback2DActive] = useState<boolean>(
    searchParams?.get('mode') === '2d'
  );
  const tactical2DCtrlRef = useRef<Tactical2DCanvasController | null>(null);

  // Discrete HUD React state (updated ONLY when score, half, active player ID, cards, toast, or phase changes)
  const [hudDiscrete, setHudDiscrete] = useState<{
    homeScore: number;
    awayScore: number;
    half: 1 | 2;
    phase: MatchPhase;
    controlledName: string;
    controlledNumber: number;
    controlledRole: string;
    controlledSkills: PlayerSkillsProfile | undefined;
    eventBanner: string | null;
    refereeToast: RefereeToast | null;
    cardSummary: {
      homeYellow: number;
      homeRed: number;
      awayYellow: number;
      awayRed: number;
    };
    aiAutoPlayActive: boolean;
    frozenStats: MatchStats;
  }>(() => {
    const init = engineRef.current;
    const ctrl = init.players.find((p) => p.id === init.controlledPlayerId)!;
    return {
      homeScore: init.stats.homeScore,
      awayScore: init.stats.awayScore,
      half: init.stats.half,
      phase: init.phase,
      controlledName: ctrl.name,
      controlledNumber: ctrl.shirtNumber,
      controlledRole: ctrl.role,
      controlledSkills: ctrl.skills,
      eventBanner: init.stats.lastEventBanner,
      refereeToast: null,
      cardSummary: { homeYellow: 0, homeRed: 0, awayYellow: 0, awayRed: 0 },
      aiAutoPlayActive: init.aiAutoPlayActive,
      frozenStats: { ...init.stats },
    };
  });

  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const sceneCtrlRef = useRef<StadiumSceneController | null>(null);
  const audioRef = useRef<StadiumAudio>(new StadiumAudio());

  const replayBufferRef = useRef<ReplayRingBuffer>(new ReplayRingBuffer());
  const replayScratchRef = useRef<MatchEngineState>(
    createReplayScratchState(engineRef.current)
  );
  const shellStateRef = useRef<AppShellState>(shellState);
  const halftimeFetchedRef = useRef<boolean>(false);
  const userIdleWallSecRef = useRef<number>(0);

  const hudRefs = useRef<HudLiveRefs>({
    clockTextEl: null,
    shotPowerWrapEl: null,
    shotPowerBarEl: null,
    powerLabelEl: null,
    powerValueEl: null,
    skillPlayerNameEl: null,
    skillPlayerStaminaBarEl: null,
    goalLowerThirdWrapEl: null,
    goalLowerThirdScorerEl: null,
    goalLowerThirdMetaEl: null,
  });

  // Unified Edge-Triggered + FIFA Hold-to-Charge Keyboard Input Hub
  const keysHeldRef = useRef<Set<string>>(new Set());
  const tackleConsumedKeysRef = useRef<Set<string>>(new Set());
  const oneShotEdgesRef = useRef<{
    lobPressed: boolean;
    lobReleased: boolean;
    lowPassReleased: boolean;
    throughReleased: boolean;
    shootPressed: boolean;
    shootReleased: boolean;
    switchPlayer: boolean;
  }>({
    lobPressed: false,
    lobReleased: false,
    lowPassReleased: false,
    throughReleased: false,
    shootPressed: false,
    shootReleased: false,
    switchPlayer: false,
  });
  const holdTimersRef = useRef<{
    lowPass: number;
    lob: number;
    through: number;
    shoot: number;
  }>({
    lowPass: 0,
    lob: 0,
    through: 0,
    shoot: 0,
  });

  // Mirror game state machine directly to document.body.dataset.state
  useEffect(() => {
    shellStateRef.current = shellState;
    document.body.dataset.state = shellState;
  }, [shellState]);

  const syncDiscreteHudFromEngine = useCallback((forceStatsSnapshot = false) => {
    const st = engineRef.current;
    const ctrl =
      st.players.find((p) => p.id === st.controlledPlayerId) || st.players[0];

    let homeYellow = 0;
    let homeRed = 0;
    let awayYellow = 0;
    let awayRed = 0;
    for (let i = 0; i < st.cards.length; i++) {
      const c = st.cards[i];
      if (c.team === TeamSide.HOME) {
        if (c.card === 'YELLOW') homeYellow++;
        else homeRed++;
      } else {
        if (c.card === 'YELLOW') awayYellow++;
        else awayRed++;
      }
    }

    setHudDiscrete((prev) => {
      const toastChanged =
        prev.refereeToast?.title !== st.refereeToast?.title ||
        prev.refereeToast?.detail !== st.refereeToast?.detail ||
        prev.refereeToast?.kind !== st.refereeToast?.kind;
      const cardsChanged =
        prev.cardSummary.homeYellow !== homeYellow ||
        prev.cardSummary.homeRed !== homeRed ||
        prev.cardSummary.awayYellow !== awayYellow ||
        prev.cardSummary.awayRed !== awayRed;
      if (
        !forceStatsSnapshot &&
        prev.homeScore === st.stats.homeScore &&
        prev.awayScore === st.stats.awayScore &&
        prev.half === st.stats.half &&
        prev.phase === st.phase &&
        prev.controlledName === ctrl.name &&
        prev.controlledNumber === ctrl.shirtNumber &&
        prev.eventBanner === st.stats.lastEventBanner &&
        prev.aiAutoPlayActive === st.aiAutoPlayActive &&
        !toastChanged &&
        !cardsChanged
      ) {
        return prev;
      }
      return {
        homeScore: st.stats.homeScore,
        awayScore: st.stats.awayScore,
        half: st.stats.half,
        phase: st.phase,
        controlledName: ctrl.name,
        controlledNumber: ctrl.shirtNumber,
        controlledRole: ctrl.role,
        controlledSkills: ctrl.skills,
        eventBanner: st.stats.lastEventBanner,
        refereeToast: st.refereeToast ? { ...st.refereeToast } : null,
        cardSummary: { homeYellow, homeRed, awayYellow, awayRed },
        aiAutoPlayActive: st.aiAutoPlayActive,
        frozenStats: { ...st.stats },
      };
    });
  }, []);

  const clearInputs = useCallback(() => {
    keysHeldRef.current.clear();
    tackleConsumedKeysRef.current.clear();
    oneShotEdgesRef.current = {
      lobPressed: false,
      lobReleased: false,
      lowPassReleased: false,
      throughReleased: false,
      shootPressed: false,
      shootReleased: false,
      switchPlayer: false,
    };
    holdTimersRef.current = {
      lowPass: 0,
      lob: 0,
      through: 0,
      shoot: 0,
    };
    userIdleWallSecRef.current = 0;
  }, []);

  const handleStartMatch = useCallback(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    clearInputs();
    if (
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('mode') !== '2d'
    ) {
      setFallback2DActive(false);
    }
    setWebglError(null);
    setWebglContextLost(false);
    replayBufferRef.current.reset();
    halftimeFetchedRef.current = false;
    setHalftimeDirector({ loading: false, advice: null, error: null });
    sceneCtrlRef.current?.resetMatchVisuals();
    engineRef.current = createInitialMatchState(
      DifficultyLevel.WORLD_CLASS,
      TurfSurfacePreset.DRY_GRASS
    );
    resetRealismRuntime(engineRef.current);
    setHomeFormation(engineRef.current, '4-3-3');
    replayScratchRef.current = createReplayScratchState(engineRef.current);
    document.body.dataset.state = 'playing';
    shellStateRef.current = 'playing';
    setShellState('playing');
    syncDiscreteHudFromEngine(true);
    audioRef.current.processEvents(engineRef.current.sounds);
  }, [clearInputs, syncDiscreteHudFromEngine]);

  const handleRestartMatch = useCallback(() => {
    handleStartMatch();
  }, [handleStartMatch]);

  const handlePauseToggle = useCallback(() => {
    if (shellStateRef.current === 'playing') {
      clearInputs();
      syncDiscreteHudFromEngine(true);
      setShellState('paused');
    } else if (shellStateRef.current === 'paused') {
      clearInputs();
      setShellState('playing');
    }
  }, [clearInputs, syncDiscreteHudFromEngine]);

  const handleResume = useCallback(() => {
    clearInputs();
    setShellState('playing');
  }, [clearInputs]);

  const handleStartSecondHalf = useCallback(() => {
    clearInputs();
    startSecondHalf(engineRef.current);
    audioRef.current.processEvents(engineRef.current.sounds);
    syncDiscreteHudFromEngine(true);
    setShellState('playing');
  }, [clearInputs, syncDiscreteHudFromEngine]);

  const handleReturnTitle = useCallback(() => {
    clearInputs();
    setFallback2DActive(false);
    setWebglError(null);
    setWebglContextLost(false);
    replayBufferRef.current.reset();
    halftimeFetchedRef.current = false;
    setHalftimeDirector({ loading: false, advice: null, error: null });
    sceneCtrlRef.current?.resetMatchVisuals();
    engineRef.current = createInitialMatchState(
      DifficultyLevel.WORLD_CLASS,
      TurfSurfacePreset.DRY_GRASS
    );
    resetRealismRuntime(engineRef.current);
    setHomeFormation(engineRef.current, '4-3-3');
    replayScratchRef.current = createReplayScratchState(engineRef.current);
    syncDiscreteHudFromEngine(true);
    setShellState('title');
  }, [clearInputs, syncDiscreteHudFromEngine]);

  const handleRetryWebGL = useCallback(() => {
    setFallback2DActive(false);
    setWebglError(null);
    setWebglContextLost(false);
    setWebglRetryNonce((n) => n + 1);
  }, []);

  const handleLaunch2DFallback = useCallback(() => {
    clearInputs();
    setFallback2DActive(true);
  }, [clearInputs]);

  const handleToggleMute = useCallback(() => {
    audioRef.current.toggleMute();
  }, []);

  // Phase 4: Request /api/tactics/halftime once on Half-Time whistle
  useEffect(() => {
    if (shellState !== 'playing' || hudDiscrete.phase !== MatchPhase.HALFTIME) return;
    if (halftimeFetchedRef.current) return;
    halftimeFetchedRef.current = true;

    const matchState = engineRef.current;
    const telemetry = getHalftimeTelemetrySnapshot(matchState);
    let cancelled = false;
    const abortController = new AbortController();
    const timeoutId = window.setTimeout(() => abortController.abort(), 8500);
    setHalftimeDirector({ loading: true, advice: null, error: null });

    fetch('/api/tactics/halftime', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: abortController.signal,
      body: JSON.stringify({
        ...telemetry,
        difficulty: matchState.difficulty,
      }),
    })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as Partial<HalftimeTacticalAdvice> & {
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        return data as HalftimeTacticalAdvice;
      })
      .then((advice) => {
        if (cancelled) return;
        applyHalftimeAdviceToAway(matchState, advice);
        setHalftimeDirector({ loading: false, advice, error: null });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const isAbort = err instanceof DOMException && err.name === 'AbortError';
        const msg = isAbort
          ? 'Halftime tactical request timed out'
          : err instanceof Error
            ? err.message
            : 'Network error';
        setHalftimeDirector({ loading: false, advice: null, error: msg });
      })
      .finally(() => {
        window.clearTimeout(timeoutId);
      });

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
      abortController.abort();
    };
  }, [shellState, hudDiscrete.phase]);

  // Global Window Keyboard Listeners (Arrows + A/S/D/W/E + C/M/P/R/Enter/Space)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const code = e.code;
      const keyLower = e.key.toLowerCase();

      if (
        code === 'ArrowUp' ||
        code === 'ArrowDown' ||
        code === 'ArrowLeft' ||
        code === 'ArrowRight' ||
        code === 'Space'
      ) {
        e.preventDefault();
      }

      // Title-to-Start Handshake: Enter or Space immediately starts match
      if (shellStateRef.current === 'title') {
        if (code === 'Enter' || code === 'Space') {
          e.preventDefault();
          handleStartMatch();
        }
        return;
      }

      // Pause toggle via Escape or P
      if (code === 'Escape' || code === 'KeyP' || keyLower === 'p') {
        if (
          shellStateRef.current === 'playing' &&
          engineRef.current.phase !== MatchPhase.HALFTIME &&
          engineRef.current.phase !== MatchPhase.FULLTIME
        ) {
          handlePauseToggle();
          return;
        } else if (shellStateRef.current === 'paused') {
          handleResume();
          return;
        }
      }

      if (code === 'KeyM' || keyLower === 'm') {
        handleToggleMute();
        return;
      }
      if ((code === 'KeyR' || keyLower === 'r') && shellStateRef.current === 'playing') {
        handleRestartMatch();
        return;
      }

      if (shellStateRef.current !== 'playing') return;

      // Any gameplay key press immediately resets the 3-second idle timer so manual control resumes
      userIdleWallSecRef.current = 0;
      engineRef.current.userIdleSeconds = 0;
      engineRef.current.aiAutoPlayActive = false;

      const normCode =
        code === 'KeyA' || keyLower === 'a'
          ? 'KeyA'
          : code === 'KeyS' || keyLower === 's'
            ? 'KeyS'
            : code === 'KeyE' || keyLower === 'e'
              ? 'KeyE'
              : code === 'KeyD' || keyLower === 'd'
                ? 'KeyD'
                : code === 'KeyW' || keyLower === 'w'
                  ? 'KeyW'
                  : code === 'KeyF' || keyLower === 'f'
                    ? 'KeyF'
                    : code;

      const wasHeld = keysHeldRef.current.has(normCode);
      keysHeldRef.current.add(normCode);

      if (!wasHeld) {
        const st = engineRef.current;
        const ctrl = st.players.find((p) => p.id === st.controlledPlayerId);
        const hasBall = st.ball.ownerId === st.controlledPlayerId;
        const inHeaderZone =
          st.ball.ownerId === null &&
          st.ball.inGoalNet === null &&
          st.ball.pos.y >= 1.15 &&
          st.ball.pos.y <= 2.88 &&
          ctrl !== undefined &&
          Math.hypot(ctrl.pos.x - st.ball.pos.x, ctrl.pos.z - st.ball.pos.z) <= 1.05;
        const incomingReceiver =
          st.ball.ownerId === null && st.ball.targetReceiverId === st.controlledPlayerId;

        const isOffBallDefensiveContext = !hasBall && !inHeaderZone && !incomingReceiver;

        if (normCode === 'KeyS' && isOffBallDefensiveContext) {
          // Off-ball S button switches active player immediately without firing a pass on key release
          oneShotEdgesRef.current.switchPlayer = true;
          tackleConsumedKeysRef.current.add('KeyS');
        }
        if (normCode === 'KeyA') {
          oneShotEdgesRef.current.lobPressed = true;
          if (isOffBallDefensiveContext) {
            // Immediate off-ball sliding tackle — prevent key release from launching an unintended lob
            tackleConsumedKeysRef.current.add('KeyA');
          }
        }
        if (normCode === 'KeyD') {
          oneShotEdgesRef.current.shootPressed = true;
          if (isOffBallDefensiveContext) {
            // Immediate off-ball standing tackle — prevent key release from launching an unintended shot
            tackleConsumedKeysRef.current.add('KeyD');
          }
        }
        if (code === 'KeyQ' || keyLower === 'q' || code === 'Tab') {
          e.preventDefault();
          oneShotEdgesRef.current.switchPlayer = true;
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const code = e.code;
      const keyLower = e.key.toLowerCase();
      const normCode =
        code === 'KeyA' || keyLower === 'a'
          ? 'KeyA'
          : code === 'KeyS' || keyLower === 's'
            ? 'KeyS'
            : code === 'KeyE' || keyLower === 'e'
              ? 'KeyE'
              : code === 'KeyD' || keyLower === 'd'
                ? 'KeyD'
                : code === 'KeyW' || keyLower === 'w'
                  ? 'KeyW'
                  : code === 'KeyF' || keyLower === 'f'
                    ? 'KeyF'
                    : code;

      keysHeldRef.current.delete(normCode);

      if (tackleConsumedKeysRef.current.has(normCode)) {
        tackleConsumedKeysRef.current.delete(normCode);
        return;
      }

      if (shellStateRef.current === 'playing') {
        if (normCode === 'KeyS') oneShotEdgesRef.current.lowPassReleased = true;
        if (normCode === 'KeyA') oneShotEdgesRef.current.lobReleased = true;
        if (normCode === 'KeyE') oneShotEdgesRef.current.throughReleased = true;
        if (normCode === 'KeyD') oneShotEdgesRef.current.shootReleased = true;
      }
    };

    const onWindowBlur = () => {
      clearInputs();
    };

    const onVisChange = () => {
      if (document.hidden) clearInputs();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisChange);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, [
    clearInputs,
    handlePauseToggle,
    handleRestartMatch,
    handleResume,
    handleStartMatch,
    handleToggleMute,
  ]);

  const isActiveMatchShell = shellState !== 'title';

  // Mount Three.js WebGLRenderer & Stadium Scene ONLY while actively playing/paused/gameover (and not in 2D Tactical Fallback)
  useEffect(() => {
    if (!isActiveMatchShell || fallback2DActive) {
      if (!isActiveMatchShell) {
        setWebglError(null);
        setWebglContextLost(false);
      }
      return;
    }
    const container = canvasMountRef.current;
    if (!container) return;

    let sceneCtrl: StadiumSceneController;
    try {
      sceneCtrl = createStadiumScene(container, {
        onContextLost: () => setWebglContextLost(true),
        onContextRestored: () => setWebglContextLost(false),
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : String(err || 'WebGL context could not be initialized.');
      console.error('WebGL setup failed:', err);
      setWebglError(msg);
      sceneCtrlRef.current = null;
      return;
    }
    sceneCtrlRef.current = sceneCtrl;

    let frameId = 0;
    let disposed = false;
    let lastTime = performance.now();
    let elapsed = 0;
    let smoothedFrameWallDt = 1 / 60;

    const failRenderLoop = (err: unknown) => {
      if (disposed) return;
      disposed = true;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      try {
        sceneCtrl.dispose();
      } catch {
        // Ignore cleanup failure after broken WebGL frame
      }
      sceneCtrlRef.current = null;
      const msg =
        err instanceof Error
          ? err.message
          : String(err || 'WebGL rendering stopped unexpectedly.');
      console.error('WebGL render loop error:', err);
      setWebglError(msg);
    };

    // Fluid GPU sync pacing: yield briefly on software GL without throttling hardware renders to 16 FPS
    const scheduleNextFrame = (cb: () => void) => {
      if (disposed) return;
      if (sceneCtrl.isSoftwareGl) {
        frameId = window.setTimeout(cb, 8);
      } else {
        frameId = window.requestAnimationFrame(cb);
      }
    };
    const afterDraw = (cb: () => void) => {
      try {
        const gl = sceneCtrl.renderer.getContext() as WebGL2RenderingContext | null;
        if (gl && typeof gl.fenceSync === 'function') {
          const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
          gl.flush();
          const poll = () => {
            if (disposed) return;
            try {
              const status = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
              if (status === gl.UNSIGNALED) {
                frameId = window.setTimeout(poll, 4);
              } else {
                if (sync) gl.deleteSync(sync);
                scheduleNextFrame(cb);
              }
            } catch (err) {
              failRenderLoop(err);
            }
          };
          frameId = window.setTimeout(poll, 4);
        } else {
          scheduleNextFrame(cb);
        }
      } catch (err) {
        failRenderLoop(err);
      }
    };

    const tick = () => {
      if (disposed) return;
      const now = performance.now();
      const rawDt = Math.max(0.001, (now - lastTime) / 1000);
      lastTime = now;
      // Strict cap prevents slowdowns followed by 2x-speed multi-substep catch-up bursts
      const clampedWallDt = Math.min(rawDt, sceneCtrl.isSoftwareGl ? 0.055 : 0.036);
      smoothedFrameWallDt =
        clampedWallDt > smoothedFrameWallDt * 1.45
          ? smoothedFrameWallDt * 0.40 + clampedWallDt * 0.60
          : smoothedFrameWallDt * 0.25 + clampedWallDt * 0.75;
      const dt = Math.min(smoothedFrameWallDt, 0.036);
      const frameWallDt = smoothedFrameWallDt;
      const simDt = frameWallDt * GAMEPLAY_TEMPO_SCALE;
      elapsed += simDt;

      const mode = shellStateRef.current;
      const held = keysHeldRef.current;
      const tackleConsumed = tackleConsumedKeysRef.current;

      const arrowX =
        (held.has('ArrowRight') ? 1 : 0) - (held.has('ArrowLeft') ? 1 : 0);
      const arrowZ =
        (held.has('ArrowDown') ? 1 : 0) - (held.has('ArrowUp') ? 1 : 0);
      const aimAngleWorld =
        Math.hypot(arrowX, arrowZ) > 0.05 ? Math.atan2(arrowZ, arrowX) : null;

      let renderState = engineRef.current;

      if (mode === 'playing') {
        {
          const moveX = arrowX;
          const moveZ = arrowZ;
          const sprintHeld =
            held.has('KeyW') || held.has('ShiftLeft') || held.has('ShiftRight');

          const lowPassHeld = held.has('KeyS') && !tackleConsumed.has('KeyS');
          const lobHeld = held.has('KeyA') && !tackleConsumed.has('KeyA');
          const throughHeld = held.has('KeyE') && !tackleConsumed.has('KeyE');
          const shootHeld = held.has('KeyD') && !tackleConsumed.has('KeyD');

          const timers = holdTimersRef.current;
          if (lowPassHeld) timers.lowPass = Math.min(0.64, timers.lowPass + simDt);
          if (lobHeld) timers.lob = Math.min(0.64, timers.lob + simDt);
          if (throughHeld) timers.through = Math.min(0.64, timers.through + simDt);
          if (shootHeld) timers.shoot = Math.min(0.64, timers.shoot + simDt);

          // Auto-release when charged to full power (0.60s)
          const lowPassFire =
            oneShotEdgesRef.current.lowPassReleased || (lowPassHeld && timers.lowPass >= 0.6);
          const lobFire =
            oneShotEdgesRef.current.lobReleased || (lobHeld && timers.lob >= 0.6);
          const throughFire =
            oneShotEdgesRef.current.throughReleased || (throughHeld && timers.through >= 0.6);
          const shootFire =
            oneShotEdgesRef.current.shootReleased || (shootHeld && timers.shoot >= 0.6);

          const computeCharge = (isFiring: boolean, isHolding: boolean, t: number, minTap: number) =>
            isFiring
              ? Math.min(1, Math.max(minTap, t / 0.54))
              : isHolding
                ? Math.min(1, Math.max(0.08, t / 0.54))
                : 0;

          const lowPassCharge = computeCharge(lowPassFire, lowPassHeld, timers.lowPass, 0.24);
          const lobCharge = computeCharge(lobFire, lobHeld, timers.lob, 0.28);
          const throughCharge = computeCharge(throughFire, throughHeld, timers.through, 0.28);
          const shootCharge = computeCharge(shootFire, shootHeld, timers.shoot, 0.34);

          const anyUserKeyActive =
            Math.hypot(moveX, moveZ) > 0.05 ||
            sprintHeld ||
            held.has('KeyS') ||
            held.has('KeyA') ||
            held.has('KeyE') ||
            held.has('KeyD') ||
            held.has('KeyF') ||
            oneShotEdgesRef.current.lobPressed ||
            oneShotEdgesRef.current.shootPressed ||
            oneShotEdgesRef.current.lowPassReleased ||
            oneShotEdgesRef.current.lobReleased ||
            oneShotEdgesRef.current.throughReleased ||
            oneShotEdgesRef.current.shootReleased ||
            oneShotEdgesRef.current.switchPlayer;

          if (anyUserKeyActive || engineRef.current.phase !== MatchPhase.LIVE) {
            userIdleWallSecRef.current = 0;
          } else {
            userIdleWallSecRef.current += frameWallDt;
          }

          const snapshot: InputSnapshot = {
            moveX,
            moveZ,
            sprintHeld,
            lowPassHeld,
            lowPassJustReleased: lowPassFire,
            lowPassCharge,
            lobHeld,
            lobJustPressed: oneShotEdgesRef.current.lobPressed,
            lobJustReleased: lobFire,
            lobCharge,
            throughHeld,
            throughJustReleased: throughFire,
            throughCharge,
            shootHeld,
            shootJustPressed: oneShotEdgesRef.current.shootPressed,
            shootJustReleased: shootFire,
            shootCharge,
            switchJustPressed: oneShotEdgesRef.current.switchPlayer,
            finesseHeld: held.has('KeyF'),
            aiAutoPlay: userIdleWallSecRef.current >= USER_IDLE_AI_TAKEOVER_SECONDS,
          };

          // Consume single-frame edge triggers & reset fired hold timers
          oneShotEdgesRef.current.lobPressed = false;
          oneShotEdgesRef.current.shootPressed = false;
          oneShotEdgesRef.current.lowPassReleased = false;
          oneShotEdgesRef.current.lobReleased = false;
          oneShotEdgesRef.current.throughReleased = false;
          oneShotEdgesRef.current.shootReleased = false;
          oneShotEdgesRef.current.switchPlayer = false;

          if (lowPassFire) {
            timers.lowPass = 0;
            if (held.has('KeyS')) tackleConsumed.add('KeyS');
          }
          if (lobFire) {
            timers.lob = 0;
            if (held.has('KeyA')) tackleConsumed.add('KeyA');
          }
          if (throughFire) {
            timers.through = 0;
            if (held.has('KeyE')) tackleConsumed.add('KeyE');
          }
          if (shootFire) {
            timers.shoot = 0;
            if (held.has('KeyD')) tackleConsumed.add('KeyD');
          }

          const prevPhase = engineRef.current.phase;
          const liveRealRt = getOrCreateRealismRuntime(engineRef.current);
          const effectiveSimDt = simDt;
          if (liveRealRt.curveCinematicTimer > 0 && liveRealRt.curveCinematicDuration > 0.05) {
            const b = engineRef.current.ball;
            const bSpd = Math.hypot(b.vel.x, b.vel.y, b.vel.z);
            if (b.ownerId !== null || bSpd < 8.5 || engineRef.current.phase !== MatchPhase.LIVE) {
              liveRealRt.curveCinematicTimer = Math.min(liveRealRt.curveCinematicTimer, 0.10);
            }
            liveRealRt.curveCinematicTimer = Math.max(0, liveRealRt.curveCinematicTimer - dt);
            if (liveRealRt.curveCinematicTimer <= 0) {
              liveRealRt.curveCinematicDuration = 0;
              liveRealRt.curveCinematicSpinSign = 0;
            }
          }
          const maxSubSimDt = 0.034 * GAMEPLAY_TEMPO_SCALE;
          const numSubsteps = Math.max(1, Math.min(4, Math.ceil(effectiveSimDt / maxSubSimDt)));
          const subSimDt = effectiveSimDt / numSubsteps;
          for (let sub = 0; sub < numSubsteps; sub++) {
            if (sub === 1) {
              snapshot.lowPassJustReleased = false;
              snapshot.lobJustPressed = false;
              snapshot.lobJustReleased = false;
              snapshot.throughJustReleased = false;
              snapshot.shootJustPressed = false;
              snapshot.shootJustReleased = false;
              snapshot.switchJustPressed = false;
            }
            stepMatchEngine(engineRef.current, snapshot, subSimDt);
          }

          const st = engineRef.current;
          replayBufferRef.current.recordFromState(st);

          audioRef.current.processEvents(st.sounds);

          if (st.sounds.kickHeavy || st.sounds.headerThud) {
            sceneCtrl.triggerKickJuice(st.ball.pos.x, st.ball.pos.y, st.ball.pos.z, true);
          } else if (st.sounds.kickLight || st.sounds.kickLob) {
            sceneCtrl.triggerKickJuice(st.ball.pos.x, st.ball.pos.y, st.ball.pos.z, false);
          }
          if (st.sounds.goalCheer && st.goalNetRipple.side) {
            sceneCtrl.triggerGoalJuice(st.goalNetRipple.side);
          }

          if (previewScenarioParam && (st.phase === MatchPhase.HALFTIME || st.phase === MatchPhase.FULLTIME)) {
            if (st.phase === MatchPhase.HALFTIME) {
              startSecondHalf(st);
            } else {
              st.phase = MatchPhase.LIVE;
              st.stats.halfClockSeconds = Math.max(45, st.stats.halfClockSeconds - 120);
              st.stats.lastEventBanner = null;
              st.stats.bannerTimer = 0;
            }
            syncDiscreteHudFromEngine(false);
          } else if (st.phase === MatchPhase.HALFTIME && prevPhase !== MatchPhase.HALFTIME) {
            runOfflineCounterfactualReplayAttribution(
              replayBufferRef.current,
              st,
              replayScratchRef.current,
              ((st.tickCount * 0x9e3779b9) >>> 0) || 1
            );
            syncDiscreteHudFromEngine(false);
          } else if (st.phase === MatchPhase.FULLTIME && prevPhase !== MatchPhase.FULLTIME) {
            runOfflineCounterfactualReplayAttribution(
              replayBufferRef.current,
              st,
              replayScratchRef.current,
              ((st.tickCount * 0x9e3779b9) >>> 0) || 1
            );
            syncDiscreteHudFromEngine(true);
            setShellState('gameover');
          } else {
            syncDiscreteHudFromEngine(false);
          }

          syncLiveHudElements(hudRefs.current, st);
        }
      }

      try {
        sceneCtrl.renderStep(
          renderState,
          shellStateRef.current,
          cameraPreset,
          aimAngleWorld,
          simDt,
          elapsed,
          false
        );

        if (sceneCtrl.isSoftwareGl) {
          afterDraw(tick);
        } else {
          frameId = window.requestAnimationFrame(tick);
        }
      } catch (err) {
        failRenderLoop(err);
      }
    };

    frameId = window.requestAnimationFrame(tick);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      sceneCtrl.dispose();
      sceneCtrlRef.current = null;
    };
  }, [isActiveMatchShell, fallback2DActive, webglRetryNonce, syncDiscreteHudFromEngine]);

  // Run 60Hz MatchEngine + 2D Tactical Canvas loop whenever 2D Tactical View is active
  useEffect(() => {
    if (!isActiveMatchShell || !fallback2DActive) return;

    let rafId = 0;
    let cancelled = false;
    let lastTime = performance.now();

    const tick2D = () => {
      if (cancelled) return;
      const now = performance.now();
      const frameWallDt = Math.min(0.036, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;
      const simDt = frameWallDt * GAMEPLAY_TEMPO_SCALE;

      const held = keysHeldRef.current;
      const tackleConsumed = tackleConsumedKeysRef.current;
      const arrowX = (held.has('ArrowRight') ? 1 : 0) - (held.has('ArrowLeft') ? 1 : 0);
      const arrowZ = (held.has('ArrowDown') ? 1 : 0) - (held.has('ArrowUp') ? 1 : 0);
      const aimAngleWorld = Math.hypot(arrowX, arrowZ) > 0.05 ? Math.atan2(arrowZ, arrowX) : null;

      if (shellStateRef.current === 'playing') {
        const sprintHeld = held.has('KeyW') || held.has('ShiftLeft') || held.has('ShiftRight');
        const lowPassHeld = held.has('KeyS') && !tackleConsumed.has('KeyS');
        const lobHeld = held.has('KeyA') && !tackleConsumed.has('KeyA');
        const throughHeld = held.has('KeyE') && !tackleConsumed.has('KeyE');
        const shootHeld = held.has('KeyD') && !tackleConsumed.has('KeyD');

        const timers = holdTimersRef.current;
        if (lowPassHeld) timers.lowPass = Math.min(0.64, timers.lowPass + simDt);
        if (lobHeld) timers.lob = Math.min(0.64, timers.lob + simDt);
        if (throughHeld) timers.through = Math.min(0.64, timers.through + simDt);
        if (shootHeld) timers.shoot = Math.min(0.64, timers.shoot + simDt);

        const lowPassFire = oneShotEdgesRef.current.lowPassReleased || (lowPassHeld && timers.lowPass >= 0.6);
        const lobFire = oneShotEdgesRef.current.lobReleased || (lobHeld && timers.lob >= 0.6);
        const throughFire = oneShotEdgesRef.current.throughReleased || (throughHeld && timers.through >= 0.6);
        const shootFire = oneShotEdgesRef.current.shootReleased || (shootHeld && timers.shoot >= 0.6);

        const computeCharge = (isFiring: boolean, isHolding: boolean, t: number, minTap: number) =>
          isFiring ? Math.min(1, Math.max(minTap, t / 0.54)) : isHolding ? Math.min(1, Math.max(0.08, t / 0.54)) : 0;

        const anyUserKeyActive =
          Math.hypot(arrowX, arrowZ) > 0.05 ||
          sprintHeld ||
          held.has('KeyS') ||
          held.has('KeyA') ||
          held.has('KeyE') ||
          held.has('KeyD') ||
          held.has('KeyF') ||
          oneShotEdgesRef.current.switchPlayer;

        if (anyUserKeyActive || engineRef.current.phase !== MatchPhase.LIVE) {
          userIdleWallSecRef.current = 0;
        } else {
          userIdleWallSecRef.current += frameWallDt;
        }

        const snapshot: InputSnapshot = {
          moveX: arrowX,
          moveZ: arrowZ,
          sprintHeld,
          lowPassHeld,
          lowPassJustReleased: lowPassFire,
          lowPassCharge: computeCharge(lowPassFire, lowPassHeld, timers.lowPass, 0.24),
          lobHeld,
          lobJustPressed: oneShotEdgesRef.current.lobPressed,
          lobJustReleased: lobFire,
          lobCharge: computeCharge(lobFire, lobHeld, timers.lob, 0.28),
          throughHeld,
          throughJustReleased: throughFire,
          throughCharge: computeCharge(throughFire, throughHeld, timers.through, 0.28),
          shootHeld,
          shootJustPressed: oneShotEdgesRef.current.shootPressed,
          shootJustReleased: shootFire,
          shootCharge: computeCharge(shootFire, shootHeld, timers.shoot, 0.34),
          switchJustPressed: oneShotEdgesRef.current.switchPlayer,
          finesseHeld: held.has('KeyF'),
          aiAutoPlay: userIdleWallSecRef.current >= USER_IDLE_AI_TAKEOVER_SECONDS,
        };

        oneShotEdgesRef.current.lobPressed = false;
        oneShotEdgesRef.current.shootPressed = false;
        oneShotEdgesRef.current.lowPassReleased = false;
        oneShotEdgesRef.current.lobReleased = false;
        oneShotEdgesRef.current.throughReleased = false;
        oneShotEdgesRef.current.shootReleased = false;
        oneShotEdgesRef.current.switchPlayer = false;
        if (lowPassFire) { timers.lowPass = 0; if (held.has('KeyS')) tackleConsumed.add('KeyS'); }
        if (lobFire) { timers.lob = 0; if (held.has('KeyA')) tackleConsumed.add('KeyA'); }
        if (throughFire) { timers.through = 0; if (held.has('KeyE')) tackleConsumed.add('KeyE'); }
        if (shootFire) { timers.shoot = 0; if (held.has('KeyD')) tackleConsumed.add('KeyD'); }

        const prevPhase = engineRef.current.phase;
        stepMatchEngine(engineRef.current, snapshot, simDt);
        const st = engineRef.current;
        audioRef.current.processEvents(st.sounds);
        if (st.phase === MatchPhase.FULLTIME && prevPhase !== MatchPhase.FULLTIME) {
          syncDiscreteHudFromEngine(true);
          setShellState('gameover');
        } else {
          syncDiscreteHudFromEngine(false);
        }
        syncLiveHudElements(hudRefs.current, st);
      }

      tactical2DCtrlRef.current?.renderStep(engineRef.current, aimAngleWorld);
      rafId = window.requestAnimationFrame(tick2D);
    };

    rafId = window.requestAnimationFrame(tick2D);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [isActiveMatchShell, fallback2DActive, syncDiscreteHudFromEngine]);

  return (
    <main data-state={shellState} className="relative w-full h-full overflow-hidden bg-[#070d0c]">
      {/* Isolated Three.js WebGL Mount Container (strictly unmounted/empty on Title Screen) */}
      <div
        ref={canvasMountRef}
        data-testid="stadium-webgl-mount"
        className="fixed inset-0 w-full h-full"
      />

      {/* Hardware-Independent 2D Tactical Pitch View when WebGL is unavailable or ?mode=2d */}
      {shellState !== 'title' && fallback2DActive && (
        <Tactical2DFallbackCanvas controllerRef={tactical2DCtrlRef} />
      )}

      {/* WebGL / GPU Fallback Message when 3D context is unavailable or lost */}
      {shellState !== 'title' && !fallback2DActive && (webglError !== null || webglContextLost) && (
        <WebGLFallbackCard
          errorMessage={
            webglError ??
            'The browser GPU context was lost while rendering the 3D stadium.'
          }
          isContextLoss={webglError === null && webglContextLost}
          onRetry={handleRetryWebGL}
          onBackToTitle={handleReturnTitle}
          onPlay2DFallback={handleLaunch2DFallback}
        />
      )}

      {/* Streamlined Title Screen Shell */}
      {shellState === 'title' && <TitleScreen onStartMatch={handleStartMatch} />}

      {/* Live Playing Match HUD */}
      {shellState !== 'title' && (fallback2DActive || (webglError === null && !webglContextLost)) && (
        <MatchHUD
          homeScore={hudDiscrete.homeScore}
          awayScore={hudDiscrete.awayScore}
          half={hudDiscrete.half}
          controlledName={hudDiscrete.controlledName}
          controlledNumber={hudDiscrete.controlledNumber}
          controlledRole={hudDiscrete.controlledRole}
          controlledSkills={hudDiscrete.controlledSkills}
          eventBanner={hudDiscrete.eventBanner}
          refereeToast={hudDiscrete.refereeToast}
          isPaused={shellState === 'paused'}
          hudRefs={hudRefs}
          onPause={handlePauseToggle}
        />
      )}

      {/* Pause Modal */}
      {shellState === 'paused' && (
        <MatchStatusModal
          mode="paused"
          stats={hudDiscrete.frozenStats}
          difficulty={difficulty}
          onResume={handleResume}
          onRestart={handleRestartMatch}
          onMainMenu={handleReturnTitle}
        />
      )}

      {/* Half-Time Modal (after 5:00 1st Half) */}
      {shellState === 'playing' && hudDiscrete.phase === MatchPhase.HALFTIME && (
        <MatchStatusModal
          mode="halftime"
          stats={hudDiscrete.frozenStats}
          difficulty={difficulty}
          halftimeAdvice={halftimeDirector.advice}
          halftimeLoading={halftimeDirector.loading}
          halftimeError={halftimeDirector.error}
          onStartSecondHalf={handleStartSecondHalf}
          onRestart={handleRestartMatch}
          onMainMenu={handleReturnTitle}
        />
      )}

      {/* Full-Time Game Over Modal (after 5:00 2nd Half) */}
      {shellState === 'gameover' && (
        <MatchStatusModal
          mode="fulltime"
          stats={hudDiscrete.frozenStats}
          difficulty={difficulty}
          onRestart={handleRestartMatch}
          onMainMenu={handleReturnTitle}
        />
      )}
    </main>
  );
}
