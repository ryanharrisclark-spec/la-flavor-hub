import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    let friendly = 'Something went wrong while loading the channel.';
    try {
      const parsed = JSON.parse(error.message) as { error?: string };
      if (parsed.error) {
        const lower = parsed.error.toLowerCase();
        if (lower.includes('quota') || lower.includes('resource-exhausted') || lower.includes('resource_exhausted')) {
          friendly = 'This channel has temporarily reached its daily free traffic limit. It resets automatically at midnight Pacific time.';
        } else if (parsed.error.includes('Missing or insufficient permissions')) {
          friendly = 'You do not have permission to perform this action.';
        } else {
          friendly = parsed.error;
        }
      }
    } catch {
      const lower = (error.message || '').toLowerCase();
      if (lower.includes('quota') || lower.includes('resource-exhausted') || lower.includes('resource_exhausted')) {
        friendly = 'This channel has temporarily reached its daily free traffic limit. It resets automatically at midnight Pacific time.';
      } else if (error.message) {
        friendly = error.message;
      }
    }
    return { hasError: true, message: friendly };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('App ErrorBoundary caught:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-[100dvh] w-full flex items-center justify-center bg-[var(--tg-bg)] text-[var(--tg-text)] p-6">
          <div className="max-w-sm w-full rounded-2xl bg-[var(--tg-surface)] border border-[var(--tg-border)] p-6 text-center space-y-4">
            <h1 className="font-display text-lg font-bold">Unable to load page</h1>
            <p className="text-sm text-[var(--tg-text-secondary)]">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="h-10 px-5 rounded-xl bg-[var(--tg-accent)] text-white text-sm font-semibold cursor-pointer"
            >
              Reload Page
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
