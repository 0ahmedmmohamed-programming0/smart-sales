import { GripVertical, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { DragEvent } from 'react';
import { canEditLead } from '../services/permissions';
import type {
  Lead,
  LeadStatus,
  TeamMember,
  UserRole,
  WorkspaceSettings,
} from '../types/crm';
import {
  formatCurrency,
  formatShortDate,
  LEAD_STATUS_META,
  PIPELINE_STAGES,
} from '../utils/formatters';
import { Avatar } from '../components/ui/Avatar';
import { useI18n } from '../i18n';

interface PipelinePageProps {
  leads: Lead[];
  teamMembers: TeamMember[];
  currentUserUid: string;
  currentUserRole: UserRole;
  currency: WorkspaceSettings['currency'];
  globalSearch: string;
  onMoveLeadStage: (lead: Lead, newStage: LeadStatus) => void;
  onSelectLead: (lead: Lead) => void;
  onAddLeadInStage: (stage: LeadStatus) => void;
}

export function PipelinePage({
  leads,
  teamMembers,
  currentUserUid,
  currentUserRole,
  currency,
  globalSearch,
  onMoveLeadStage,
  onSelectLead,
  onAddLeadInStage,
}: PipelinePageProps) {
  const { t } = useI18n();
  const [repFilter, setRepFilter] = useState<string>('All');
  const [draggedLeadId, setDraggedLeadId] = useState<string | null>(null);
  const [dropTargetStage, setDropTargetStage] = useState<LeadStatus | null>(null);

  const visibleLeads = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    return leads.filter((lead) => {
      if (repFilter !== 'All' && lead.assignedTo !== repFilter) return false;
      if (q) {
        const hay =
          `${lead.fullName} ${lead.accountName} ${lead.source} ${lead.interestedProduct}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [leads, repFilter, globalSearch]);

  const handleDragStart = (event: DragEvent<HTMLDivElement>, leadId: string) => {
    setDraggedLeadId(leadId);
    event.dataTransfer.setData('text/plain', leadId);
    event.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>, stage: LeadStatus) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dropTargetStage !== stage) {
      setDropTargetStage(stage);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>, stage: LeadStatus) => {
    event.preventDefault();
    const leadId = event.dataTransfer.getData('text/plain') || draggedLeadId;
    if (leadId) {
      const target = leads.find((l) => l.id === leadId);
      if (target && canEditLead(currentUserRole, currentUserUid, target)) {
        onMoveLeadStage(target, stage);
      }
    }
    setDraggedLeadId(null);
    setDropTargetStage(null);
  };

  const totalPipelineValue = visibleLeads
    .filter((l) => l.status !== 'Lost')
    .reduce((sum, l) => sum + l.budget, 0);

  return (
    <div className="space-y-5">
      {/* Pipeline Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
          <span>
            قيمة الصفقات النشطة:{' '}
            <strong className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
              {formatCurrency(totalPipelineValue, currency)}
            </strong>
          </span>
          <span aria-hidden="true" className="text-slate-300">|</span>
          <span>اسحب الكروت بين الأعمدة أو غيّر المرحلة من قائمة المرحلة على أي كارت.</span>
        </div>

        <div className="flex items-center gap-2.5">
          <select
            aria-label="Filter pipeline by sales rep"
            value={repFilter}
            onChange={(e) => setRepFilter(e.target.value)}
            className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:border-blue-500 focus:outline-none"
          >
            <option value="All">كل المندوبين</option>
            {teamMembers.map((member) => (
              <option key={member.uid} value={member.uid}>
                {member.fullName}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => onAddLeadInStage('New')}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" />
            إضافة عميل
          </button>
        </div>
      </div>

      {/* Kanban Board */}
      <div className="overflow-x-auto pb-4">
        <div className="grid grid-flow-col auto-cols-[minmax(272px,1fr)] gap-4 min-w-[1640px]">
          {PIPELINE_STAGES.map((stage) => {
            const stageLeads = visibleLeads.filter((l) => l.status === stage);
            const stageValue = stageLeads.reduce((sum, l) => sum + l.budget, 0);
            const meta = LEAD_STATUS_META[stage];
            const isDropTarget = dropTargetStage === stage;

            return (
              <div
                key={stage}
                onDragOver={(e) => handleDragOver(e, stage)}
                onDragLeave={() => {
                  if (dropTargetStage === stage) setDropTargetStage(null);
                }}
                onDrop={(e) => handleDrop(e, stage)}
                className={`flex flex-col rounded-xl border backdrop-blur-xl transition-colors min-h-[540px] ${
                  isDropTarget
                    ? 'border-[#c9a961]/60 bg-[#c9a961]/[0.08]'
                    : 'border-ink-50/12 bg-ink-50/[0.035]'
                }`}
              >
                {/* Column Header */}
                <div className="flex items-center justify-between gap-2 rounded-t-xl border-b border-ink-50/10 bg-ink-50/[0.05] px-4 py-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className={`text-sm font-semibold ${meta.textClass}`}>
                        {t(('stage.' + String(stage)) as never)}
                      </h2>
                      <span className="font-mono text-xs text-ink-400 tabular-nums">
                        {stageLeads.length}
                      </span>
                    </div>
                    <p className="mt-0.5 font-mono text-xs text-ink-300 tabular-nums">
                      {formatCurrency(stageValue, currency)}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onAddLeadInStage(stage)}
                    aria-label={`Add lead to ${stage}`}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-400 hover:bg-ink-50/10 hover:text-ink-100"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>

                {/* Cards List */}
                <div className="flex-1 space-y-2.5 p-3">
                  {stageLeads.length === 0 ? (
                    <div className="flex h-28 items-center justify-center rounded-lg border border-dashed border-ink-50/15 px-4 text-center text-xs text-ink-500">
                      اسحب عميل هنا
                    </div>
                  ) : (
                    stageLeads.map((lead) => {
                      const rep = teamMembers.find((m) => m.uid === lead.assignedTo);
                      const isDragging = draggedLeadId === lead.id;
                      const editable = canEditLead(currentUserRole, currentUserUid, lead);

                      return (
                        <div
                          key={lead.id}
                          draggable={editable}
                          onDragStart={(e) => handleDragStart(e, lead.id)}
                          onDragEnd={() => {
                            setDraggedLeadId(null);
                            setDropTargetStage(null);
                          }}
                          onClick={() => onSelectLead(lead)}
                          className={`group cursor-pointer rounded-lg border border-slate-200 bg-white p-3.5 transition-all hover:border-blue-300 hover:shadow-sm ${
                            isDragging ? 'opacity-50 scale-[0.98]' : ''
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-slate-900 truncate">
                                {lead.accountName || lead.fullName}
                              </p>
                              <p className="text-xs text-slate-600 truncate">
                                {lead.fullName}
                              </p>
                            </div>
                            {editable && (
                              <GripVertical
                                className="h-4 w-4 shrink-0 text-slate-300 group-hover:text-slate-400 cursor-grab"
                                aria-hidden="true"
                              />
                            )}
                          </div>

                          <div className="mt-2.5 flex items-center justify-between">
                            <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                              {formatCurrency(lead.budget, currency)}
                            </span>
                            <span className="text-[11px] text-slate-500">
                              {lead.source} · {formatShortDate(lead.createdAt)}
                            </span>
                          </div>

                          <div
                            className="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-2.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="flex items-center gap-1.5 min-w-0">
                              {rep && (
                                <Avatar
                                  src={rep.avatarUrl}
                                  name={rep.fullName}
                                  initials={rep.initials}
                                  size="xs"
                                />
                              )}
                              <span className="text-[11px] text-slate-600 truncate">
                                {rep?.fullName ?? 'Unassigned'}
                              </span>
                            </div>

                            <select
                              aria-label={`Move ${lead.fullName} to stage`}
                              disabled={!editable}
                              value={lead.status}
                              onChange={(e) =>
                                onMoveLeadStage(lead, e.target.value as LeadStatus)
                              }
                              className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium text-slate-700 focus:border-blue-500 focus:outline-none"
                            >
                              {PIPELINE_STAGES.map((opt) => (
                                <option key={opt} value={opt}>
                                  {t(('stage.' + String(opt)) as never)}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
