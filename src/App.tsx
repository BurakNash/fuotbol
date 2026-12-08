/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  HudLiveRefs,
  MatchHUD,
  syncLiveHudElements,
} from './components/MatchHUD';
import { MatchStatusModal, RoadmapModal } from './components/StatusModals';
import { TitleScreen } from './components/TitleScreen';
import { StadiumAudio } from './game/audio';
import {
  createInitialMatchState,
  startSecondHalf,
  stepMatchEngine,
} from './game/engine';
import {
  CameraPreset,
  DifficultyLevel,
  InputSnapshot,
  MatchEngineState,
  MatchPhase,
  MatchStats,
} from './game/types';
import {
  createStadiumScene,
  StadiumSceneController,
} from './three/StadiumScene';

type AppShellState = 'title' | 'playing' | 'paused' | 'gameover';

export default function App() {
  const autostartRequested =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('autostart') === '1';

  const [shellState, setShellState] = useState<AppShellState>(
    autostartRequested ? 'playing' : 'title'
  );
  const [difficulty, setDifficulty] = useState<DifficultyLevel>(
    DifficultyLevel.SEMI_PRO
  );
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>(
    CameraPreset.HYBRID_TOPDOWN
  );
  const [muted, setMuted] = useState<boolean>(false);
  const [roadmapOpen, setRoadmapOpen] = useState<boolean>(false);

  // Discrete HUD React state (updated ONLY when score, half, active player ID, or phase changes)
  const [hudDiscrete, setHudDiscrete] = useState<{
    homeScore: number;
    awayScore: number;
    half: 1 | 2;
    phase: MatchPhase;
    controlledName: string;
    controlledNumber: number;
    controlledRole: string;
    eventBanner: string | null;
    frozenStats: MatchStats;
  }>(() => {
    const init = createInitialMatchState(DifficultyLevel.SEMI_PRO);
    const ctrl = init.players.find((p) => p.id === init.controlledPlayerId)!;
    return {
      homeScore: 0,
      awayScore: 0,
      half: 1,
      phase: MatchPhase.LIVE,
      controlledName: ctrl.name,
      controlledNumber: ctrl.shirtNumber,
      controlledRole: ctrl.role,
      eventBanner: init.stats.lastEventBanner,
      frozenStats: { ...init.stats },
    };
  });

  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const sceneCtrlRef = useRef<StadiumSceneController | null>(null);
  const audioRef = useRef<StadiumAudio>(new StadiumAudio());

  const engineRef = useRef<MatchEngineState>(
    createInitialMatchState(DifficultyLevel.SEMI_PRO)
  );
  const shellStateRef = useRef<AppShellState>(shellState);
  const difficultyRef = useRef<DifficultyLevel>(difficulty);
  const cameraPresetRef = useRef<CameraPreset>(cameraPreset);
  const roadmapOpenRef = useRef<boolean>(roadmapOpen);

  const hudRefs = useRef<HudLiveRefs>({
    clockTextEl: null,
    staminaBarEl: null,
    staminaGhostEl: null,
    staminaValueEl: null,
    shotPowerWrapEl: null,
    shotPowerBarEl: null,
    powerLabelEl: null,
    powerValueEl: null,
    radarCanvasEl: null,
    keyBadges: { W: null, S: null, A: null, E: null, D: null },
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

  useEffect(() => {
    difficultyRef.current = difficulty;
    engineRef.current.difficulty = difficulty;
  }, [difficulty]);

  useEffect(() => {
    cameraPresetRef.current = cameraPreset;
  }, [cameraPreset]);

  useEffect(() => {
    roadmapOpenRef.current = roadmapOpen;
  }, [roadmapOpen]);

  const syncDiscreteHudFromEngine = useCallback((forceStatsSnapshot = false) => {
    const st = engineRef.current;
    const ctrl =
      st.players.find((p) => p.id === st.controlledPlayerId) || st.players[0];

    setHudDiscrete((prev) => {
      if (
        !forceStatsSnapshot &&
        prev.homeScore === st.stats.homeScore &&
        prev.awayScore === st.stats.awayScore &&
        prev.half === st.stats.half &&
        prev.phase === st.phase &&
        prev.controlledName === ctrl.name &&
        prev.controlledNumber === ctrl.shirtNumber &&
        prev.eventBanner === st.stats.lastEventBanner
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
        eventBanner: st.stats.lastEventBanner,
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
  }, []);

  const handleStartMatch = useCallback(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    clearInputs();
    setRoadmapOpen(false);
    engineRef.current = createInitialMatchState(difficultyRef.current);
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
    engineRef.current = createInitialMatchState(difficultyRef.current);
    syncDiscreteHudFromEngine(true);
    setShellState('title');
  }, [clearInputs, syncDiscreteHudFromEngine]);

  const handleToggleCamera = useCallback(() => {
    setCameraPreset((prev) =>
      prev === CameraPreset.HYBRID_TOPDOWN
        ? CameraPreset.BROADCAST_WIDE
        : CameraPreset.HYBRID_TOPDOWN
    );
  }, []);

  const handleToggleMute = useCallback(() => {
    const nextMuted = audioRef.current.toggleMute();
    setMuted(nextMuted);
  }, []);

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

      if (roadmapOpenRef.current) {
        if (code === 'Escape' || code === 'KeyI' || keyLower === 'i') {
          setRoadmapOpen(false);
        }
        return;
      }

      if (code === 'KeyI' || keyLower === 'i') {
        setRoadmapOpen((v) => !v);
        return;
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
      if (code === 'KeyC' || keyLower === 'c') {
        handleToggleCamera();
        return;
      }
      if (code === 'KeyI' || keyLower === 'i') {
        setRoadmapOpen((v) => !v);
        return;
      }
      if ((code === 'KeyR' || keyLower === 'r') && shellStateRef.current === 'playing') {
        handleRestartMatch();
        return;
      }

      if (shellStateRef.current !== 'playing') return;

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
                  : code;

      const wasHeld = keysHeldRef.current.has(normCode);
      keysHeldRef.current.add(normCode);

      if (!wasHeld) {
        const st = engineRef.current;
        const ctrl = st.players.find((p) => p.id === st.controlledPlayerId);
        const hasBall = st.ball.ownerId === st.controlledPlayerId;
        const inHeaderZone =
          st.ball.ownerId === null &&
          st.ball.pos.y >= 1.0 &&
          st.ball.pos.y <= 2.95 &&
          ctrl !== undefined &&
          Math.hypot(ctrl.pos.x - st.ball.pos.x, ctrl.pos.z - st.ball.pos.z) <= 2.45;
        const incomingReceiver =
          st.ball.ownerId === null && st.ball.targetReceiverId === st.controlledPlayerId;

        const isOffBallDefensiveContext = !hasBall && !inHeaderZone && !incomingReceiver;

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
      // Clear held keys so inputs never stick (without opening pause modal on headless blur)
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
    handleToggleCamera,
    handleToggleMute,
  ]);

  // Mount Three.js WebGLRenderer & Stadium Scene ONCE (useEffect([], ...))
  useEffect(() => {
    const container = canvasMountRef.current;
    if (!container) return;

    const sceneCtrl = createStadiumScene(container);
    sceneCtrlRef.current = sceneCtrl;

    let frameId = 0;
    let disposed = false;
    let lastTime = performance.now();
    let elapsed = 0;

    // Software-WebGL GPU sync pacing (never setTimeout right after render())
    const afterDraw = (cb: () => void) => {
      const gl = sceneCtrl.renderer.getContext() as WebGL2RenderingContext;
      if (gl && typeof gl.fenceSync === 'function') {
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (disposed) return;
          const status = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (status === gl.UNSIGNALED) {
            frameId = window.setTimeout(poll, 5);
          } else {
            if (sync) gl.deleteSync(sync);
            frameId = window.setTimeout(cb, 80);
          }
        };
        frameId = window.setTimeout(poll, 5);
      } else {
        frameId = window.setTimeout(cb, 80);
      }
    };

    const tick = () => {
      if (disposed) return;
      const now = performance.now();
      const rawDt = Math.max(0.001, (now - lastTime) / 1000);
      lastTime = now;
      const dt = Math.min(rawDt, 0.05);
      elapsed += dt;

      const mode = shellStateRef.current;
      const held = keysHeldRef.current;
      const tackleConsumed = tackleConsumedKeysRef.current;

      const arrowX =
        (held.has('ArrowRight') ? 1 : 0) - (held.has('ArrowLeft') ? 1 : 0);
      const arrowZ =
        (held.has('ArrowDown') ? 1 : 0) - (held.has('ArrowUp') ? 1 : 0);
      const aimAngleWorld =
        Math.hypot(arrowX, arrowZ) > 0.05 ? Math.atan2(arrowZ, arrowX) : null;

      if (mode === 'playing' && !roadmapOpenRef.current) {
        const moveX = arrowX;
        const moveZ = arrowZ;
        const sprintHeld = held.has('KeyW');

        const lowPassHeld = held.has('KeyS') && !tackleConsumed.has('KeyS');
        const lobHeld = held.has('KeyA') && !tackleConsumed.has('KeyA');
        const throughHeld = held.has('KeyE') && !tackleConsumed.has('KeyE');
        const shootHeld = held.has('KeyD') && !tackleConsumed.has('KeyD');

        const timers = holdTimersRef.current;
        if (lowPassHeld) timers.lowPass = Math.min(0.64, timers.lowPass + dt);
        if (lobHeld) timers.lob = Math.min(0.64, timers.lob + dt);
        if (throughHeld) timers.through = Math.min(0.64, timers.through + dt);
        if (shootHeld) timers.shoot = Math.min(0.64, timers.shoot + dt);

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
        stepMatchEngine(engineRef.current, snapshot, dt);

        const st = engineRef.current;
        audioRef.current.processEvents(st.sounds);

        if (st.sounds.kickHeavy || st.sounds.headerThud) {
          sceneCtrl.triggerKickJuice(st.ball.pos.x, st.ball.pos.y, st.ball.pos.z, true);
        } else if (st.sounds.kickLight || st.sounds.kickLob) {
          sceneCtrl.triggerKickJuice(st.ball.pos.x, st.ball.pos.y, st.ball.pos.z, false);
        }
        if (st.sounds.goalCheer && st.goalNetRipple.side) {
          sceneCtrl.triggerGoalJuice(st.goalNetRipple.side);
        }

        if (st.phase === MatchPhase.FULLTIME && prevPhase !== MatchPhase.FULLTIME) {
          syncDiscreteHudFromEngine(true);
          setShellState('gameover');
        } else {
          syncDiscreteHudFromEngine(false);
        }

        syncLiveHudElements(hudRefs.current, st, {
          w: sprintHeld,
          s: held.has('KeyS'),
          a: held.has('KeyA'),
          e: held.has('KeyE'),
          d: held.has('KeyD'),
        });
      }

      sceneCtrl.renderStep(
        engineRef.current,
        shellStateRef.current,
        cameraPresetRef.current,
        aimAngleWorld,
        dt,
        elapsed
      );

      if (sceneCtrl.isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = window.requestAnimationFrame(tick);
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
  }, [syncDiscreteHudFromEngine]);

  return (
    <main className="relative w-full h-full overflow-hidden bg-[#070d0c]">
      {/* Isolated Three.js WebGL Mount Container */}
      <div
        ref={canvasMountRef}
        data-testid="stadium-webgl-mount"
        className="fixed inset-0 w-full h-full"
      />

      {/* Title Screen Shell */}
      {shellState === 'title' && (
        <TitleScreen
          difficulty={difficulty}
          onSelectDifficulty={setDifficulty}
          onStartMatch={handleStartMatch}
          onOpenRoadmap={() => setRoadmapOpen(true)}
        />
      )}

      {/* Live Playing Match Broadcast HUD */}
      {shellState !== 'title' && (
        <MatchHUD
          homeScore={hudDiscrete.homeScore}
          awayScore={hudDiscrete.awayScore}
          half={hudDiscrete.half}
          difficulty={difficulty}
          controlledName={hudDiscrete.controlledName}
          controlledNumber={hudDiscrete.controlledNumber}
          controlledRole={hudDiscrete.controlledRole}
          eventBanner={hudDiscrete.eventBanner}
          muted={muted}
          cameraPreset={cameraPreset}
          hudRefs={hudRefs}
          onToggleCamera={handleToggleCamera}
          onToggleMute={handleToggleMute}
          onPause={handlePauseToggle}
          onRestart={handleRestartMatch}
          onOpenRoadmap={() => setRoadmapOpen(true)}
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

      {/* 1-Hour Segmented Project Phase Roadmap Modal */}
      {roadmapOpen && <RoadmapModal onClose={() => setRoadmapOpen(false)} />}
    </main>
  );
}
