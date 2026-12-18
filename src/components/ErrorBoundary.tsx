import React from 'react';

export interface WebGLErrorInfo {
  headline: string;
  detail: string;
  guidance: string;
}

export function formatWebGLErrorMessage(error: unknown): WebGLErrorInfo {
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : 'Unknown graphics initialization error.';
  const cleanDetail = rawMessage.trim() || 'WebGL context could not be created.';
  const lower = cleanDetail.toLowerCase();

  if (
    lower.includes('webgl') ||
    lower.includes('context') ||
    lower.includes('gpu') ||
    lower.includes('shader') ||
    lower.includes('opengl')
  ) {
    return {
      headline: 'WebGL 3D Graphics Unavailable',
      detail: cleanDetail,
      guidance:
        'Your browser or graphics driver could not start a 3D WebGL context. Enable hardware acceleration in browser settings, update GPU drivers, or switch to a WebGL2-supported browser.',
    };
  }

  return {
    headline: '3D Stadium Renderer Failed to Start',
    detail: cleanDetail,
    guidance:
      'An unexpected graphics error prevented the 3D pitch from loading. Retry initializing the 3D view or return to the title screen.',
  };
}

interface ErrorBoundaryProps {
  children: React.ReactNode;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: null,
  };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const info = formatWebGLErrorMessage(error);
    return {
      hasError: true,
      errorMessage: info.detail,
    };
  }

  componentDidCatch(error: unknown, errorInfo: React.ErrorInfo): void {
    console.error('Application ErrorBoundary caught an error:', error, errorInfo);
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, errorMessage: null });
    this.props.onReset?.();
  };

  private handleReload = (): void => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const detail =
      this.state.errorMessage || 'An unexpected rendering error occurred.';

    return (
      <div
        role="alert"
        data-testid="app-error-boundary"
        className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-[#070d0c] text-slate-100"
      >
        <div
          className="w-full max-w-md rounded-xl border border-white/15 p-7 shadow-2xl"
          style={{ backgroundColor: '#081513' }}
        >
          <div className="text-xs font-semibold uppercase tracking-wide text-rose-400 mb-1">
            Display Recovery
          </div>
          <h1 className="font-display text-3xl font-bold text-white tracking-tight mb-3">
            Unable to Render Match View
          </h1>
          <p className="text-sm text-slate-300 leading-relaxed mb-4">
            Pitch Pulse XI encountered an unexpected interface or graphics error
            and stopped rendering safely instead of showing a blank screen.
          </p>

          <div
            className="rounded-lg border border-white/10 px-4 py-3 mb-5 text-xs text-slate-300 break-words"
            style={{ backgroundColor: '#050e0c' }}
          >
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1">
              Details
            </div>
            <div>{detail}</div>
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              onClick={this.handleReset}
              className="flex-1 py-2.5 px-4 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-sm transition-colors cursor-pointer"
            >
              Try Again
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="flex-1 py-2.5 px-4 rounded-lg border border-white/15 hover:border-white/30 text-slate-200 hover:text-white text-sm font-medium transition-colors cursor-pointer"
            >
              Reload Page
            </button>
          </div>
        </div>
      </div>
    );
  }
}

interface WebGLFallbackCardProps {
  errorMessage: string;
  onRetry: () => void;
  onBackToTitle: () => void;
  onPlay2DFallback?: () => void;
  isContextLoss?: boolean;
}

export const WebGLFallbackCard: React.FC<WebGLFallbackCardProps> = ({
  errorMessage,
  onRetry,
  onBackToTitle,
  onPlay2DFallback,
  isContextLoss = false,
}) => {
  const info = formatWebGLErrorMessage(errorMessage);
  const heading = isContextLoss ? '3D Graphics Context Interrupted' : info.headline;

  return (
    <div
      role="alert"
      data-testid="webgl-fallback-card"
      className="fixed inset-0 z-40 flex items-center justify-center p-6 bg-[#070d0c]/95 text-slate-100"
    >
      <div
        className="w-full max-w-md rounded-xl border border-white/15 p-7 shadow-2xl"
        style={{ backgroundColor: '#081513' }}
      >
        <div className="text-xs font-semibold uppercase tracking-wide text-emerald-400 mb-1">
          Graphics Compatibility Notice
        </div>
        <h1 className="font-display text-3xl font-bold text-white tracking-tight mb-3">
          {heading}
        </h1>
        <p className="text-sm text-slate-300 leading-relaxed mb-4">
          {info.guidance}
        </p>

        <div
          className="rounded-lg border border-white/10 px-4 py-3 mb-5 text-xs text-slate-300 break-words"
          style={{ backgroundColor: '#050e0c' }}
        >
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1">
            Renderer Report
          </div>
          <div>{info.detail}</div>
        </div>

        <div className="flex flex-col gap-2.5">
          {onPlay2DFallback && (
            <button
              type="button"
              data-testid="launch-2d-tactical-btn"
              onClick={onPlay2DFallback}
              className="w-full py-2.5 px-4 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold text-sm transition-colors cursor-pointer"
            >
              Play 2D Tactical View
            </button>
          )}
          <div className="flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              onClick={onRetry}
              className={`flex-1 py-2.5 px-4 rounded-lg ${
                onPlay2DFallback
                  ? 'border border-emerald-400/45 text-emerald-300 hover:bg-emerald-400/10 font-semibold'
                  : 'bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-bold'
              } text-sm transition-colors cursor-pointer`}
            >
              Retry 3D View
            </button>
            <button
              type="button"
              onClick={onBackToTitle}
              className="flex-1 py-2.5 px-4 rounded-lg border border-white/15 hover:border-white/30 text-slate-200 hover:text-white text-sm font-medium transition-colors cursor-pointer"
            >
              Title Screen
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
