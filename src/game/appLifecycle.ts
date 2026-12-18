export type AppShellState = 'title' | 'loading' | 'playing' | 'paused' | 'gameover';

export interface MatchLoadingStage {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly targetPercent: number;
}

export const MATCH_LOADING_STAGES: readonly MatchLoadingStage[] = [
  {
    id: 'engine',
    label: 'Initializing 11v11 Match Engine',
    detail: 'Calibrating 360Hz ball aerodynamics, squad tactics & referee FSM',
    targetPercent: 18,
  },
  {
    id: 'stadium',
    label: 'Building Floodlit Stadium & Turf',
    detail: 'Synthesizing seamless emerald sward, pitch chalk & stadium floodlights',
    targetPercent: 48,
  },
  {
    id: 'athletes_home',
    label: 'Assembling Home XI Athletes',
    detail: 'Constructing articulated 4D biomechanics rigs & PBR match kits',
    targetPercent: 72,
  },
  {
    id: 'athletes_away',
    label: 'Assembling Away XI Athletes',
    detail: 'Synchronizing 22-player inverse kinematics & boot-contact solvers',
    targetPercent: 90,
  },
  {
    id: 'kickoff',
    label: 'Warming Shaders & Kick-Off Ready',
    detail: 'Locking broadcast camera & opening whistle',
    targetPercent: 100,
  },
];

/**
 * Pure predicate: WebGL StadiumScene MUST be completely unmounted/disposed on the Title Menu
 * so the user's laptop stays cool and idle with zero background rendering or simulation.
 */
export function shouldMountWebGLScene(shellState: AppShellState): boolean {
  return shellState !== 'title';
}

/**
 * Pure predicate: Continuous requestAnimationFrame loop only runs during live gameplay
 * (or full-time celebration backdrop); Title, Loading, and Paused states do NOT burn CPU/GPU loops.
 */
export function shouldRunContinuousRenderLoop(shellState: AppShellState): boolean {
  return shellState === 'playing' || shellState === 'gameover';
}

/**
 * Pure predicate: Match physics simulation ONLY runs during active live gameplay.
 */
export function shouldStepMatchSimulation(
  shellState: AppShellState,
  roadmapOpen: boolean,
  driveOpen: boolean
): boolean {
  return shellState === 'playing' && !roadmapOpen && !driveOpen;
}
