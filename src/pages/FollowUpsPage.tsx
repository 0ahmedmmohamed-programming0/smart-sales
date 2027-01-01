import {
  CalendarClock,
  CheckCircle2,
  Circle,
  FileText,
  Mail,
  Phone,
  Plus,
  Presentation,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { canToggleFollowUp } from '../services/permissions';
import type {
  FollowUp,
  FollowUpPriority,
  FollowUpType,
  Lead,
  TeamMember,
  UserRole,
} from '../types/crm';
import { formatShortDate } from '../utils/formatters';
import { Avatar } from '../components/ui/Avatar';
import { EmptyState } from '../components/ui/DataState';
import { Modal } from '../components/ui/Modal';

interface FollowUpsPageProps {
  followUps: FollowUp[];
  leads: Lead[];
  teamMembers: TeamMember[];
  currentUserUid: string;
  currentUserRole: UserRole;
  globalSearch: string;
  onToggleFollowUp: (followUp: FollowUp) => void;
  onCreateFollowUp: (params: {
    lead: Lead;
    assignedTo: string;
    type: FollowUpType;
    priority: FollowUpPriority;
    title: string;
    dueDate: string;
    dueTime: string;
  }) =>وعد<void>;
  onSelectLeadById: (leadId: string) => void;
  onAddLead: () => void;
}

const TYPE_ICONS: Record<FollowUpType, typeof Phone> = {
  Call: Phone,
  Demo: Presentation,
  Proposal: FileText,
  Email: Mail,
};

export function FollowUpsPage({
  followUps,
  leads,
  teamMembers,
  currentUserUid,
  currentUserRole,
  globalSearch,
  onToggleFollowUp,
  onCreateFollowUp,
  onSelectLeadById,
  onAddLead,
}: FollowUpsPageProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'completed'>('all');
  const [typeFilter, setTypeFilter] = useState<FollowUpType | 'All'>('All');
  const [modalOpen, setModalOpen] = useState(false);

  const [selectedLeadId, setSelectedLeadId] = useState(leads[0]?.id ?? '');
  const [title, setTitle] = useState('');
  const [type, setType] = useState<FollowUpType>('Call');
  const [priority, setPriority] = useState<FollowUpPriority>('Normal');
  const [dueDate, setDueDate] = useState(new Date().toISOString().split('T')[0]);
  const [dueTime, setDueTime] = useState('10:30 AM');
  const [submitting, setSubmitting] = useState(false);

  const filtered = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    return followUps.filter((item) => {
      if (statusFilter === 'pending' && item.completed) return false;
      if (statusFilter === 'completed' && !item.completed) return false;
      if (typeFilter !== 'All' && item.type !== typeFilter) return false;
      if (q) {
        const hay = `${item.title} ${item.leadName} ${item.leadAccount}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [followUps, statusFilter, typeFilter, globalSearch]);

  const pendingCount = followUps.filter((f) => !f.completed).length;
  const completedCount = followUps.filter((f) => f.completed).length;

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const lead = leads.find((l) => l.id === selectedLeadId) ?? leads[0];
    if (!lead || !title.trim()) return;

    setSubmitting(true);
    try {
      await onCreateFollowUp({
        lead,
        assignedTo: lead.assignedTo || currentUserUid,
        type,
        priority,
        title: title.trim(),
        dueDate,
        dueTime,
      });
      setTitle('');
      setModalOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
            {(
              [
                { id: 'all', label: `All (${followUps.length})` },
                { id: 'pending', label: `Pending (${pendingCount})` },
                { id: 'completed', label: `Completed (${completedCount})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  statusFilter === tab.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter follow-ups by type"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as FollowUpType | 'All')}
            className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 focus:border-blue-500 focus:outline-none"
          >
            <option value="All">كل الأنواع</option>
            <option value="Call">مكالمة</option>
            <option value="Demo">عرض</option>
            <option value="Proposal">عرض سعر</option>
            <option value="Email">إيميل</option>
          </select>
        </div>

        <button
          type="button"
          disabled={leads.length === 0}
          onClick={() => {
            if (!selectedLeadId && leads[0]) setSelectedLeadId(leads[0].id);
            setModalOpen(true);
          }}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" />
          جدولة متابعة
        </button>
      </div>

      {/* Follow-ups list */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        {leads.length === 0 ? (
          <EmptyState
            title="Create a lead before scheduling follow-ups"
            description="Every follow-up task links to a company lead record in Firestore."
            actionLabel="Add First Lead"
            onAction={onAddLead}
            icon={<CalendarClock className="h-5 w-5" />}
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            title="No follow-ups scheduled"
            description="Schedule a call, demo, or proposal check-in to keep deals moving forward."
            actionLabel="Schedule Follow-up"
            onAction={() => {
              if (!selectedLeadId && leads[0]) setSelectedLeadId(leads[0].id);
              setModalOpen(true);
            }}
            icon={<CalendarClock className="h-5 w-5" />}
          />
        ) : (
          <div className="divide-y divide-slate-100">
            {filtered.map((item) => {
              const rep = teamMembers.find((m) => m.uid === item.assignedTo);
              const TypeIcon = TYPE_ICONS[item.type];
              const toggleAllowed = canToggleFollowUp(currentUserRole, currentUserUid, item);

              return (
                <div
                  key={item.id}
                  className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-4 px-5 py-4 hover:bg-slate-50/80 transition-colors"
                >
                  <div className="flex items-start gap-3.5 min-w-0 flex-1">
                    <button
                      type="button"
                      disabled={!toggleAllowed}
                      onClick={() => onToggleFollowUp(item)}
                      aria-label={
                        item.completed
                          ? `Reopen "${item.title}"`
                          : `Complete "${item.title}"`
                      }
                      className="mt-0.5 text-slate-400 hover:text-blue-600 disabled:opacity-40 transition-colors shrink-0"
                    >
                      {item.completed ? (
                        <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                      ) : (
                        <Circle className="h-5 w-5" />
                      )}
                    </button>

                    <div className="min-w-0">
                      <p
                        className={`text-sm font-medium ${
                          item.completed
                            ? 'text-slate-400 line-through'
                            : 'text-slate-900'
                        }`}
                      >
                        {item.title}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <button
                          type="button"
                          onClick={() => onSelectLeadById(item.leadId)}
                          className="font-medium text-blue-600 hover:text-blue-700 hover:underline"
                        >
                          {item.leadName}
                        </button>
                        {item.leadAccount && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{item.leadAccount}</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 text-slate-600">
                          <TypeIcon className="h-3.5 w-3.5 text-slate-400" />
                          {item.type}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-5 shrink-0 pl-8 sm:pl-0">
                    <span
                      className={`text-xs font-semibold ${
                        item.priority === 'High'
                          ? 'text-amber-700'
                          : item.priority === 'Normal'
                            ? 'text-slate-600'
                            : 'text-slate-400'
                      }`}
                    >
                      {item.priority} Priority
                    </span>

                    <div className="text-right font-mono text-xs text-slate-600 tabular-nums">
                      <p className="font-medium text-slate-900">
                        {formatShortDate(item.dueDate)}
                      </p>
                      <p className="text-[11px] text-slate-500">{item.dueTime}</p>
                    </div>

                    {rep && (
                      <div className="hidden md:flex items-center gap-2 w-36">
                        <Avatar
                          src={rep.avatarUrl}
                          name={rep.fullName}
                          initials={rep.initials}
                          size="xs"
                        />
                        <span className="text-xs text-slate-700 truncate">
                          {rep.fullName}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Add Follow-up Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="Schedule Follow-up"
        subtitle="Create a scheduled task linked to a company lead in Cloud Firestore."
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <label htmlFor="fu-lead" className="block text-xs font-medium text-slate-700 mb-1">
              العميل المرتبط
            </label>
            <select
              id="fu-lead"
              value={selectedLeadId}
              onChange={(e) => setSelectedLeadId(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
            >
              {leads.map((lead) => (
                <option key={lead.id} value={lead.id}>
                  {lead.fullName}{lead.accountName ? ` — ${lead.accountName}` : ''}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="fu-title" className="block text-xs font-medium text-slate-700 mb-1">
              Task Summary *
            </label>
            <input
              id="fu-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Walk through annual enterprise pricing proposal"
              required
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="fu-type" className="block text-xs font-medium text-slate-700 mb-1">
                نوع النشاط
              </label>
              <select
                id="fu-type"
                value={type}
                onChange={(e) => setType(e.target.value as FollowUpType)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
              >
                <option value="Call">مكالمة</option>
                <option value="Demo">عرض</option>
                <option value="Proposal">عرض سعر</option>
                <option value="Email">إيميل</option>
              </select>
            </div>
            <div>
              <label htmlFor="fu-priority" className="block text-xs font-medium text-slate-700 mb-1">
                الأولوية
              </label>
              <select
                id="fu-priority"
                value={priority}
                onChange={(e) => setPriority(e.target.value as FollowUpPriority)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
              >
                <option value="High">عالية</option>
                <option value="Normal">عادية</option>
                <option value="Low">منخفضة</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="fu-date" className="block text-xs font-medium text-slate-700 mb-1">
                تاريخ الاستحقاق
              </label>
              <input
                id="fu-date"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="fu-time" className="block text-xs font-medium text-slate-700 mb-1">
                وقت الاستحقاق
              </label>
              <input
                id="fu-time"
                type="text"
                value={dueTime}
                onChange={(e) => setDueTime(e.target.value)}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex justify-end gap-3 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
            >
              {submitting ? 'Saving...' : 'Save Follow-up'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
