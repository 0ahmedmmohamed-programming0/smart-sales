import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'An unexpected application error occurred.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Application ErrorBoundary caught:', error, info);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    let friendlyMessage = this.state.message;
    if (friendlyMessage.startsWith('{') && friendlyMessage.includes('"operationType"')) {
      try {
        const parsed = JSON.parse(friendlyMessage) as { error?: string; path?: string };
        friendlyMessage = `Database access error${parsed.path ? ` on ${parsed.path}` : ''}: ${parsed.error ?? 'Insufficient permissions or network issue.'}`;
      } catch {
        // Use raw message
      }
    }

    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-sm text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-600 mb-3">
            <AlertCircle className="h-5 w-5" />
          </div>
          <h1 className="font-display text-base font-semibold text-slate-900">
            Something went wrong
          </h1>
          <p className="mt-2 text-xs text-slate-600 leading-relaxed break-words">
            {friendlyMessage}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-5 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 transition-colors"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Reload Application
          </button>
        </div>
      </div>
    );
  }
}
