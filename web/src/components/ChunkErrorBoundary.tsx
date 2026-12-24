import { Component, type ErrorInfo, type ReactNode } from 'react';
import { BRAND } from '@dusk/shared';
import { RefreshCw } from 'lucide-react';
import { hasUnsentComposerInput } from '@/lib/draft-store';
import { LoadingSpinner } from '@/components/LoadingSkeleton';
import {
  formatChunkBoundaryMessage,
  isChunkLoadError,
  getActiveChunkRecoveryCardId,
  persistChunkReloadCardId,
  subscribeBlockedChunkReload,
  tryGuardedChunkReload,
} from '@/lib/chunk-recovery';

export interface ChunkErrorBoundaryProps {
  label: string;
  resetKey?: string;
  inline?: boolean;
  /**
   * Optional in-flow fallback rendered when an inline rich preview chunk fails (for example,
   * a `<pre>` showing the raw CSV or HTML source) alongside a single compact Retry/Reload notice
   * so underlying content stays accessible and multiple failed previews never stack on top of each other.
   */
  fallback?: ReactNode;
  /** Render the inline notice in document flow instead of a fixed viewport corner overlay. */
  inFlow?: boolean;
  /** Called right before Retry resets boundary state so lazy chunks can re-fetch with a fresh attempt. */
  onRetry?: (error: unknown) => void;
  onDismiss?: () => void;
  /** The way back to what this covers on a small screen. */
  back?: ReactNode;
  /** Optional hook for tests to intercept guarded reload attempts. */
  onGuardedReload?: () => boolean;
  /** Optional hook for tests to intercept explicit Reload button clicks. */
  onManualReload?: () => void;
  children: ReactNode;
}

interface ChunkErrorBoundaryState {
  hasError: boolean;
  isChunkError: boolean;
  reloading: boolean;
  error: unknown;
}

const INITIAL_STATE: ChunkErrorBoundaryState = {
  hasError: false,
  isChunkError: false,
  reloading: false,
  error: null,
};

/**
 * Catches lazy-view / dynamic-import chunk errors, sanitizes all raw JS asset URLs
 * out of user-visible copy, triggers a one-shot guarded reload when safe (non-inline views),
 * and always provides a clear manual Reload action.
 */
export class ChunkErrorBoundary extends Component<
  ChunkErrorBoundaryProps,
  ChunkErrorBoundaryState
> {
  state: ChunkErrorBoundaryState = INITIAL_STATE;
  private stopListening?: () => void;

  static getDerivedStateFromError(
    error: Error
  ): Pick<ChunkErrorBoundaryState, 'hasError' | 'isChunkError' | 'error'> {
    return {
      hasError: true,
      isChunkError: isChunkLoadError(error),
      error,
    };
  }

  componentDidMount() {
    // The reload waits until the server answers. Text typed meanwhile stops it, and the person reloads.
    this.stopListening = subscribeBlockedChunkReload(() => {
      if (this.state.reloading) this.setState({ reloading: false });
    });
  }

  componentWillUnmount() {
    this.stopListening?.();
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const chunkErr = isChunkLoadError(error);
    console.error(`[ChunkErrorBoundary:${this.props.label}]`, error, info.componentStack);

    // Safe to auto-reload once for full view transitions; inline overlays preserve active card drafts.
    if (chunkErr && !this.props.inline && !hasUnsentComposerInput()) {
      const guardedReload = this.props.onGuardedReload ?? (() => tryGuardedChunkReload());
      if (guardedReload()) {
        this.setState({
          hasError: true,
          isChunkError: true,
          reloading: true,
          error,
        });
        return;
      }
    }

    this.setState({
      hasError: true,
      isChunkError: chunkErr,
      reloading: false,
      error,
    });
  }

  componentDidUpdate(prevProps: ChunkErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      const err = this.state.error;
      this.props.onRetry?.(err);
      this.setState(INITIAL_STATE);
      this.props.onDismiss?.();
    }
  }

  private handleRetry = () => {
    const err = this.state.error;
    this.props.onRetry?.(err);
    this.setState(INITIAL_STATE);
  };

  private handleReload = () => {
    // Outside the Inbox no card is on the screen: the one kept from it stays.
    if (getActiveChunkRecoveryCardId()) persistChunkReloadCardId();
    if (this.props.onManualReload) {
      this.props.onManualReload();
      return;
    }
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (this.state.reloading) {
      return (
        <div
          data-chunk-reloading
          className="flex h-full items-center justify-center p-8 text-center"
        >
          <LoadingSpinner
            size="md"
            tone="brand"
            label={`Reloading ${this.props.label}…`}
          />
        </div>
      );
    }

    if (this.props.inline && (this.props.fallback !== undefined || this.props.inFlow)) {
      return (
        <div
          data-chunk-error-inline
          data-chunk-error-flow
          className="not-typeset my-2 space-y-2 rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface-subtle)] p-2.5"
        >
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-secondary)]"
          >
            <span className="min-w-0 flex-1">
              <strong className="font-medium text-[var(--ink)]">
                Could not open {this.props.label}.
              </strong>{' '}
              {this.props.fallback !== undefined
                ? 'Showing raw content — retry or reload after finishing any draft.'
                : 'Retry or reload after finishing any draft.'}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                data-chunk-retry
                onClick={this.handleRetry}
                className="cursor-pointer rounded-lg border border-[var(--hairline-strong)] bg-[var(--surface)] px-2.5 py-1 text-xs font-medium text-[var(--ink)] hover:bg-[var(--hover)]"
              >
                Retry
              </button>
              <button
                type="button"
                data-chunk-reload
                onClick={this.handleReload}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[var(--ink)] px-2.5 py-1 text-xs font-medium text-[var(--surface)] hover:opacity-90"
              >
                <RefreshCw className="size-3" aria-hidden="true" />
                Reload
              </button>
            </div>
          </div>
          {this.props.fallback}
        </div>
      );
    }

    if (this.props.inline) {
      return (
        <div
          role="alert"
          data-chunk-error-inline
          className="fixed right-[max(16px,env(safe-area-inset-right))] bottom-[max(16px,env(safe-area-inset-bottom))] z-50 max-w-xs rounded-xl border border-[var(--hairline-strong)] bg-[var(--surface)] p-4 shadow-xl max-md:bottom-[calc(72px+env(safe-area-inset-bottom))]"
        >
          <div className="text-xs font-semibold text-[var(--ink)]">
            Could not open {this.props.label}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
            Finish any draft first. Reload to try again. You will need to reattach staged files.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-chunk-reload
              onClick={this.handleReload}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--ink)] px-3 py-1.5 text-xs font-medium text-[var(--surface)] hover:opacity-90"
            >
              <RefreshCw className="size-3" aria-hidden="true" />
              Reload
            </button>
            <button
              type="button"
              onClick={() => {
                this.setState(INITIAL_STATE);
                this.props.onDismiss?.();
              }}
              className="cursor-pointer rounded-lg px-2 py-1.5 text-xs text-[var(--ink-tertiary)] hover:text-[var(--ink)]"
            >
              Dismiss
            </button>
          </div>
        </div>
      );
    }

    const displayMessage = formatChunkBoundaryMessage(this.state.error, this.props.label);

    return (
      <div
        role="alert"
        data-chunk-error
        className="flex h-full items-center justify-center p-8 text-center"
      >
        <div className="max-w-sm rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface)] p-6 shadow-sm">
          <h2 className="font-display text-xl text-[var(--ink)]">
            Could not open {this.props.label}
          </h2>
          <p className="mt-2 text-xs leading-relaxed text-[var(--ink-secondary)]">
            {displayMessage}
            {hasUnsentComposerInput() && ' You have unsent work. Finish your draft first or reattach files after reloading.'}
          </p>
          <div className="mt-4 flex flex-col items-center justify-center gap-1">
            <button
              type="button"
              data-chunk-reload
              onClick={this.handleReload}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--ink)] px-3.5 py-2 text-xs font-medium text-[var(--surface)] hover:opacity-90"
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              {`Reload ${BRAND.name}`}
            </button>
            {this.props.back}
          </div>
        </div>
      </div>
    );
  }
}
