import { useSyncExternalStore } from 'react';
import { CheckCircle2 } from 'lucide-react';
import {
  getOperationProgressSnapshot,
  subscribeOperationProgress,
} from '../utils/operationProgress.ts';

interface InlineProgressBarProps {
  label: string;
  detail?: string;
  percent?: number | null;
  className?: string;
}

/**
 * Reusable inline horizontal progress bar for multi-step operations
 * (KB file uploads, Local KB folder sync, Site Capture batch processing, etc.).
 */
export function InlineProgressBar({ label, detail, percent, className = '' }: InlineProgressBarProps) {
  const isDeterminate = typeof percent === 'number' && Number.isFinite(percent);
  const clamped = isDeterminate ? Math.min(100, Math.max(0, Math.round(percent))) : null;

  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped ?? undefined}
      className={`rounded-md border border-blue-200 bg-blue-50/80 px-3.5 py-2.5 space-y-1.5 ${className}`}
    >
      <div className="flex items-center justify-between gap-3 text-xs">
        <span className="font-medium text-blue-900 truncate">{label}</span>
        <span className="font-mono tabular-nums font-semibold text-blue-700 shrink-0">
          {clamped !== null ? `${clamped}%` : 'Working...'}
        </span>
      </div>
      <div className="h-1.5 w-full bg-blue-100 rounded-full overflow-hidden">
        {clamped !== null ? (
          <div
            className="h-full bg-blue-700 rounded-full transition-[width] duration-200 ease-out"
            style={{ width: `${Math.max(4, clamped)}%` }}
          />
        ) : (
          <div className="h-full w-2/5 bg-blue-700 rounded-full animate-[pmo-indeterminate_1.3s_ease-in-out_infinite]" />
        )}
      </div>
      {detail && <div className="text-[11px] font-mono text-blue-800/80 truncate">{detail}</div>}
    </div>
  );
}

/**
 * Global persistent progress bar mounted across both Client Workspace (Frontend)
 * and Autonomous PMO Console (Backend). Automatically tracks all non-chat operations.
 */
export function OperationProgressBar() {
  const snap = useSyncExternalStore(subscribeOperationProgress, getOperationProgressSnapshot);

  if (!snap.visible) return null;

  const isDone = snap.completing;

  return (
    <>
      {/* Razor-thin top viewport progress rail */}
      <div
        className="fixed top-0 left-0 right-0 z-[90] h-[3px] bg-blue-100/80 pointer-events-none"
        role="progressbar"
        aria-label={snap.label || 'Operation in progress'}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={snap.percent}
      >
        <div
          className={`h-full transition-[width,background-color] duration-200 ease-out ${
            isDone ? 'bg-emerald-600' : 'bg-blue-700'
          }`}
          style={{ width: `${snap.percent}%` }}
        />
      </div>

      {/* Compact floating progress readout */}
      <div className="fixed top-3 left-1/2 -translate-x-1/2 z-[90] w-[min(92vw,440px)] pointer-events-none">
        <div className="bg-white/95 backdrop-blur-sm border border-slate-200 shadow-lg rounded-lg px-3.5 py-2.5 space-y-1.5">
          <div className="flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              {isDone && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
              <span className="font-medium text-slate-900 truncate">{snap.label}</span>
              {!isDone && snap.activeCount > 1 && (
                <span className="text-[11px] text-slate-500 font-mono tabular-nums shrink-0">
                  · {snap.activeCount} tasks
                </span>
              )}
            </div>
            <span
              className={`font-mono tabular-nums text-[11px] font-semibold shrink-0 ${
                isDone ? 'text-emerald-700' : 'text-blue-700'
              }`}
            >
              {snap.percent}%
            </span>
          </div>

          <div className="h-1.5 w-full bg-slate-200 rounded-full overflow-hidden">
            <div
              className={`h-full rounded-full transition-[width,background-color] duration-200 ease-out ${
                isDone ? 'bg-emerald-600' : 'bg-blue-700'
              }`}
              style={{ width: `${Math.max(4, snap.percent)}%` }}
            />
          </div>

          {snap.detail && !isDone && (
            <div className="text-[11px] font-mono text-slate-500 truncate">{snap.detail}</div>
          )}
        </div>
      </div>
    </>
  );
}
