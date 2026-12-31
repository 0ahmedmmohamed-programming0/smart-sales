import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { CreateLeadInput } from '../../services/leadsService';
import { canAssignLead } from '../../services/permissions';
import type {
  Lead,
  LeadPriority,
  LeadSource,
  LeadStatus,
  TeamMember,
  UserRole,
} from '../../types/crm';
import { PIPELINE_STAGES } from '../../utils/formatters';
import { Modal } from '../ui/Modal';
import { useI18n } from '../../i18n';

const LEAD_SOURCES: LeadSource[] = [
  'Inbound Web',
  'LinkedIn',
  'Partner Referral',
  'Outbound',
  'Product Trial',
];

const PRIORITIES: LeadPriority[] = ['High', 'Normal', 'Low'];

interface LeadFormModalProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (data: CreateLeadInput, existingId?: string) => Promise<void>;
  teamMembers: TeamMember[];
  currentUserUid: string;
  currentUserRole: UserRole;
  initialLead?: Lead | null;
  defaultStatus?: LeadStatus;
}

export function LeadFormModal({
  open,
  onClose,
  onSubmit,
  teamMembers,
  currentUserUid,
  currentUserRole,
  initialLead,
  defaultStatus = 'New',
}: LeadFormModalProps) {
  const { t } = useI18n();
  const [fullName, setFullName] = useState('');
  const [accountName, setAccountName] = useState('');
  const [roleTitle, setRoleTitle] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [source, setSource] = useState<LeadSource>('Inbound Web');
  const [assignedTo, setAssignedTo] = useState(currentUserUid);
  const [status, setStatus] = useState<LeadStatus>(defaultStatus);
  const [interestedProduct, setInterestedProduct] = useState('');
  const [budget, setBudget] = useState('25000');
  const [priority, setPriority] = useState<LeadPriority>('Normal');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const allowAssign = canAssignLead(currentUserRole);

  useEffect(() => {
    if (!open) return;
    if (initialLead) {
      setFullName(initialLead.fullName);
      setAccountName(initialLead.accountName);
      setRoleTitle(initialLead.roleTitle);
      setPhone(initialLead.phone);
      setEmail(initialLead.email);
      setSource(initialLead.source);
      setAssignedTo(initialLead.assignedTo || currentUserUid);
      setStatus(initialLead.status);
      setInterestedProduct(initialLead.interestedProduct);
      setBudget(String(initialLead.budget));
      setPriority(initialLead.priority);
      setNotes(initialLead.notes);
    } else {
      setFullName('');
      setAccountName('');
      setRoleTitle('');
      setPhone('');
      setEmail('');
      setSource('Inbound Web');
      setAssignedTo(allowAssign ? teamMembers[0]?.uid ?? currentUserUid : currentUserUid);
      setStatus(defaultStatus);
      setInterestedProduct('');
      setBudget('25000');
      setPriority('Normal');
      setNotes('');
    }
    setError(null);
  }, [open, initialLead, defaultStatus, teamMembers, currentUserUid, allowAssign]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!fullName.trim() || !email.trim()) {
      setError('Customer full name and email address are required.');
      return;
    }
    if (!email.includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }

    const numericBudget = Math.max(0, Number(budget) || 0);

    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(
        {
          fullName: fullName.trim(),
          accountName: accountName.trim(),
          roleTitle: roleTitle.trim() || 'Decision Maker',
          phone: phone.trim(),
          email: email.trim(),
          source,
          status,
          assignedTo: allowAssign ? assignedTo : initialLead?.assignedTo || currentUserUid,
          interestedProduct: interestedProduct.trim(),
          budget: numericBudget,
          priority,
          notes: notes.trim(),
        },
        initialLead?.id
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save lead.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={initialLead ? 'Edit Lead' : 'Add New Lead'}
      subtitle={
        initialLead
          ? `Updating Firestore record for ${initialLead.fullName}`
          : 'Create a new lead record stored in your company Firestore workspace.'
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
          >
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="lead-name" className="block text-xs font-medium text-slate-700 mb-1">
              Full Name *
            </label>
            <input
              id="lead-name"
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="e.g. Hannah Lindqvist"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              required
            />
          </div>
          <div>
            <label htmlFor="lead-account" className="block text-xs font-medium text-slate-700 mb-1">
              Prospect Company
            </label>
            <input
              id="lead-account"
              type="text"
              value={accountName}
              onChange={(e) => setAccountName(e.target.value)}
              placeholder="e.g. Nordic Freight Systems"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="lead-email" className="block text-xs font-medium text-slate-700 mb-1">
              Email Address *
            </label>
            <input
              id="lead-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
              required
            />
          </div>
          <div>
            <label htmlFor="lead-phone" className="block text-xs font-medium text-slate-700 mb-1">
              Phone Number
            </label>
            <input
              id="lead-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+1 (415) 555-0192"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label htmlFor="lead-product" className="block text-xs font-medium text-slate-700 mb-1">
              Interested Product
            </label>
            <input
              id="lead-product"
              type="text"
              value={interestedProduct}
              onChange={(e) => setInterestedProduct(e.target.value)}
              placeholder="e.g. Enterprise CRM"
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
            />
          </div>
          <div>
            <label htmlFor="lead-budget" className="block text-xs font-medium text-slate-700 mb-1">
              Budget / Deal Value
            </label>
            <input
              id="lead-budget"
              type="number"
              min="0"
              step="500"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm text-slate-900 tabular-nums focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
            />
          </div>
          <div>
            <label htmlFor="lead-priority" className="block text-xs font-medium text-slate-700 mb-1">
              Priority
            </label>
            <select
              id="lead-priority"
              value={priority}
              onChange={(e) => setPriority(e.target.value as LeadPriority)}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
            >
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label htmlFor="lead-source" className="block text-xs font-medium text-slate-700 mb-1">
              Lead Source
            </label>
            <select
              id="lead-source"
              value={source}
              onChange={(e) => setSource(e.target.value as LeadSource)}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
            >
              {LEAD_SOURCES.map((src) => (
                <option key={src} value={src}>
                  {src}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="lead-rep" className="block text-xs font-medium text-slate-700 mb-1">
              Assigned To
            </label>
            <select
              id="lead-rep"
              disabled={!allowAssign}
              value={assignedTo}
              onChange={(e) => setAssignedTo(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50 disabled:text-slate-500 focus:border-blue-500 focus:outline-none"
            >
              {teamMembers.map((member) => (
                <option key={member.uid} value={member.uid}>
                  {member.fullName}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="lead-status" className="block text-xs font-medium text-slate-700 mb-1">
              Stage / Status
            </label>
            <select
              id="lead-status"
              value={status}
              onChange={(e) => setStatus(e.target.value as LeadStatus)}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
            >
              {PIPELINE_STAGES.map((stage) => (
                <option key={stage} value={stage}>
                  {t(('stage.' + String(stage)) as never)}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="lead-role" className="block text-xs font-medium text-slate-700 mb-1">
            Contact Job Title
          </label>
          <input
            id="lead-role"
            type="text"
            value={roleTitle}
            onChange={(e) => setRoleTitle(e.target.value)}
            placeholder="e.g. VP of Operations"
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="lead-notes" className="block text-xs font-medium text-slate-700 mb-1">
            Qualification Notes
          </label>
          <textarea
            id="lead-notes"
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Key requirements, next steps, or stakeholder context..."
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
          />
        </div>

        <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 transition-colors"
          >
            {submitting ? 'Saving...' : initialLead ? 'Save Changes' : 'Create Lead'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
