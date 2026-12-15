import { AlertTriangle, Blocks, CheckCircle2 } from 'lucide-react';
import React, { Component, type ReactNode, useState } from 'react';
import { type Lead, type NavRoute } from '../../types/crm';
import {
  type ControlledExtensionModule,
  type ExtensionPanelSection,
  type ExtensionPointType,
  type ExtensionSdkContext,
  type ExtensionSdkCreateFollowUpInput,
  type ResolvedCatalogExtension,
} from '../../types/marketplace';

interface ExtensionErrorBoundaryProps {
  extensionName: string;
  onErrorCaptured?: (message: string) => void;
  children: ReactNode;
}

interface ExtensionErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ExtensionErrorBoundary extends Component<
  ExtensionErrorBoundaryProps,
  ExtensionErrorBoundaryState
> {
  constructor(props: ExtensionErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ExtensionErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'Extension encountered an unexpected runtime error.',
    };
  }

  componentDidCatch(error: Error): void {
    this.props.onErrorCaptured?.(error.message || 'Extension runtime failure.');
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-4 text-xs text-rose-900">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
            <span>Extension Isolated: {this.props.extensionName}</span>
          </div>
          <p className="mt-1 text-rose-800">{this.state.message}</p>
        </div>
      );
    }
    return this.props.children;
  }
}

interface ExtensionSlotItem {
  entry: ResolvedCatalogExtension;
  module: ControlledExtensionModule | null;
}

interface ExtensionSlotHostProps {
  slot: ExtensionPointType;
  items: ExtensionSlotItem[];
  buildSdkContext: (entry: ResolvedCatalogExtension) => ExtensionSdkContext | null;
  lead?: Lead;
  onSelectLeadId?: (leadId: string) => void;
  onNavigate?: (route: NavRoute) => void;
  onReportError?: (extensionId: string, message: string) => void;
}

function toneClass(tone?: 'default' | 'positive' | 'warning' | 'danger'): string {
  if (tone === 'positive') return 'text-emerald-700';
  if (tone === 'warning') return 'text-amber-700';
  if (tone === 'danger') return 'text-rose-700';
  return 'text-slate-900';
}

function SingleExtensionCard({
  entry,
  moduleImpl,
  slot,
  sdk,
  lead,
  onSelectLeadId,
  onReportError,
}: {
  entry: ResolvedCatalogExtension;
  moduleImpl: ControlledExtensionModule;
  slot: ExtensionPointType;
  sdk: ExtensionSdkContext;
  lead?: Lead;
  onSelectLeadId?: (leadId: string) => void;
  onReportError?: (extensionId: string, message: string) => void;
}) {
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [actionSuccessId, setActionSuccessId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  let section: ExtensionPanelSection | null = null;
  let renderError: string | null = null;

  try {
    if (slot === 'dashboard_widget' && moduleImpl.renderDashboardWidget) {
      section = moduleImpl.renderDashboardWidget(sdk);
    } else if (slot === 'lead_panel' && moduleImpl.renderLeadPanel && lead) {
      section = moduleImpl.renderLeadPanel(sdk, lead);
    } else if (slot === 'analytics_module' && moduleImpl.renderAnalyticsModule) {
      section = moduleImpl.renderAnalyticsModule(sdk);
    }
  } catch (err) {
    renderError =
      err instanceof Error ? err.message : 'Extension module threw an execution error.';
  }

  if (renderError) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 text-xs text-amber-900">
        <p className="font-semibold">
          {entry.manifest.name} · Execution Guarded
        </p>
        <p className="mt-1 text-amber-800">{renderError}</p>
      </div>
    );
  }

  if (!section) return null;

  const handleFollowUpAction = async (
    itemId: string,
    draft: ExtensionSdkCreateFollowUpInput
  ) => {
    setBusyActionId(itemId);
    setActionError(null);
    try {
      await sdk.createFollowUp(draft);
      setActionSuccessId(itemId);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Follow-up creation rejected by permission guard.';
      setActionError(msg);
      onReportError?.(entry.manifest.id, msg);
    } finally {
      setBusyActionId(null);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <div className="min-w-0">
          <h3 className="text-xs font-semibold text-slate-900 truncate">
            {section.title}
          </h3>
          <p className="text-[11px] text-slate-500 truncate">
            {entry.manifest.developer.name} · v{entry.installation?.installedVersion ?? entry.manifest.version}
          </p>
        </div>
        <span className="text-[11px] text-slate-500">Workspace Extension</span>
      </div>

      <div className="p-4 space-y-3 text-xs">
        <p className="text-slate-600 leading-relaxed">{section.summary}</p>

        {section.metrics && section.metrics.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 border-t border-b border-slate-100 py-3">
            {section.metrics.map((m) => (
              <div key={m.label}>
                <p className="text-[11px] text-slate-500">{m.label}</p>
                <p
                  className={`mt-0.5 font-mono text-sm font-bold tabular-nums ${toneClass(
                    m.tone
                  )}`}
                >
                  {m.value}
                </p>
              </div>
            ))}
          </div>
        )}

        {section.items && section.items.length > 0 && (
          <div className="divide-y divide-slate-100">
            {section.items.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
              >
                <button
                  type="button"
                  disabled={!item.leadId || !onSelectLeadId}
                  onClick={() => item.leadId && onSelectLeadId?.(item.leadId)}
                  className="min-w-0 text-left disabled:cursor-default hover:text-blue-700"
                >
                  <p className="font-medium text-slate-900 truncate">{item.primary}</p>
                  <p className="text-[11px] text-slate-500 truncate">{item.secondary}</p>
                </button>

                {item.actionLabel && item.followUpDraft && (
                  <button
                    type="button"
                    disabled={busyActionId === item.id || actionSuccessId === item.id}
                    onClick={() => handleFollowUpAction(item.id, item.followUpDraft!)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-60 whitespace-nowrap shrink-0"
                  >
                    {actionSuccessId === item.id ? (
                      <>
                        <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                        Scheduled
                      </>
                    ) : busyActionId === item.id ? (
                      'Scheduling...'
                    ) : (
                      item.actionLabel
                    )}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {actionError && (
          <p className="text-[11px] font-medium text-rose-700">{actionError}</p>
        )}

        {section.notice && (
          <p className="text-[11px] text-amber-700">{section.notice}</p>
        )}
      </div>
    </div>
  );
}

export function ExtensionSlotHost({
  slot,
  items,
  buildSdkContext,
  lead,
  onSelectLeadId,
  onNavigate,
  onReportError,
}: ExtensionSlotHostProps) {
  if (items.length === 0) return null;

  const renderedCards = items
    .map(({ entry, module: mod }) => {
      if (!mod) return null;
      let sdk: ExtensionSdkContext | null = null;
      try {
        sdk = buildSdkContext(entry);
      } catch {
        return null;
      }
      if (!sdk) return null;

      return (
        <ExtensionErrorBoundary
          key={entry.manifest.id}
          extensionName={entry.manifest.name}
          onErrorCaptured={(msg) => onReportError?.(entry.manifest.id, msg)}
        >
          <SingleExtensionCard
            entry={entry}
            moduleImpl={mod}
            slot={slot}
            sdk={sdk}
            lead={lead}
            onSelectLeadId={onSelectLeadId}
            onReportError={onReportError}
          />
        </ExtensionErrorBoundary>
      );
    })
    .filter(Boolean);

  if (renderedCards.length === 0) return null;

  return (
    <section
      aria-label={`Installed extensions for ${slot}`}
      className="space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
          <Blocks className="h-3.5 w-3.5 text-blue-600" />
          <span>Installed Workspace Extensions</span>
        </div>
        {onNavigate && (
          <button
            type="button"
            onClick={() => onNavigate('marketplace')}
            className="text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap"
          >
            Manage in Marketplace
          </button>
        )}
      </div>

      <div
        className={
          slot === 'lead_panel'
            ? 'space-y-3'
            : 'grid grid-cols-1 xl:grid-cols-2 gap-4'
        }
      >
        {renderedCards}
      </div>
    </section>
  );
}
