import type { LeadTemperature } from './intelligence.ts';

export type NavRoute =
  | 'overview'
  | 'leads'
  | 'pipeline'
  | 'follow-ups'
  | 'meetings'
  | 'automations'
  | 'integrations'
  | 'marketplace'
  | 'team'
  | 'analytics'
  | 'ai-assistant'
  | 'settings';

export type UserRole =
  | 'super_admin'
  | 'company_admin'
  | 'sales_manager'
  | 'sales_rep';

export type LeadStatus =
  | 'New'
  | 'Contacted'
  | 'Qualified'
  | 'Negotiation'
  | 'Won'
  | 'Lost';

export type LeadSource =
  | 'Inbound Web'
  | 'LinkedIn'
  | 'Partner Referral'
  | 'Outbound'
  | 'Product Trial';

export type LeadPriority = 'Low' | 'Normal' | 'High';

export type ActivityType =
  | 'call'
  | 'meeting'
  | 'note'
  | 'status_change'
  | 'follow_up';

export interface Company {
  id: string;
  name: string;
  domain: string;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
}

export interface TeamMember {
  uid: string;
  companyId: string;
  fullName: string;
  email: string;
  role: UserRole;
  jobTitle: string;
  region: string;
  status: 'Active' | 'In Meeting' | 'Away';
  quota: number;
  closedRevenue: number;
  winRate: number;
  avgResponseHours: number;
  avatarUrl: string;
  initials: string;
  createdAt: string;
  updatedAt: string;
}

export interface CompanyInvite {
  id: string;
  companyId: string;
  email: string;
  fullName: string;
  role: 'sales_manager' | 'sales_rep';
  region: string;
  invitedBy: string;
  status: 'pending' | 'accepted' | 'revoked';
  createdAt: string;
}

export interface Lead {
  id: string;
  companyId: string;
  fullName: string;
  accountName: string;
  roleTitle: string;
  phone: string;
  email: string;
  source: LeadSource;
  status: LeadStatus;
  assignedTo: string;
  notes: string;
  interestedProduct: string;
  budget: number;
  priority: LeadPriority;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  lastContactAt: string | null;
  nextFollowUpAt: string | null;
}

export interface ActivityEvent {
  id: string;
  companyId: string;
  leadId: string;
  leadName: string;
  type: ActivityType;
  summary: string;
  summaryI18nKey?: string;
  summaryI18nParams?: Record<string, string | number>;
  previousStatus: string;
  newStatus: string;
  leadAssignedTo: string;
  createdBy: string;
  createdByName: string;
  createdAt: string;
}

export type FollowUpType = 'Call' | 'Demo' | 'Proposal' | 'Email';
export type FollowUpPriority = 'High' | 'Normal' | 'Low';

export interface FollowUp {
  id: string;
  companyId: string;
  leadId: string;
  leadName: string;
  leadAccount: string;
  assignedTo: string;
  type: FollowUpType;
  priority: FollowUpPriority;
  title: string;
  dueDate: string;
  dueTime: string;
  dueAt: string;
  completed: boolean;
  completedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationItem {
  id: string;
  title: string;
  detail: string;
  timeAgo: string;
  read: boolean;
  targetRoute: NavRoute;
  severity?: 'info' | 'warning' | 'critical';
}

export interface MonthlyPerformancePoint {
  month: string;
  newLeads: number;
  qualifiedLeads: number;
  revenue: number;
  target: number;
}

export interface WorkspaceSettings {
  id: string;
  companyId: string;
  workspaceName: string;
  companyDomain: string;
  currency: 'USD' | 'EUR' | 'GBP';
  fiscalYearStart: string;
  defaultPipelineView: 'kanban' | 'list';
  leadAssignmentMode: 'Round Robin' | 'Manual' | 'Territory';
  digestNotifications: boolean;
  dealAlerts: boolean;
  initialized: boolean;
  updatedAt: string;
}

export type LeadSortField =
  | 'fullName'
  | 'source'
  | 'assignedTo'
  | 'status'
  | 'budget'
  | 'createdAt'
  | 'score'
  | 'salesPriority';

export type SortDirection = 'asc' | 'desc';

export interface LeadFilterState {
  search: string;
  status: LeadStatus | 'All';
  source: LeadSource | 'All';
  repId: string | 'All';
  temperature: LeadTemperature | 'All';
  interventionOnly: boolean;
}

export interface UserDirectoryEntry {
  uid: string;
  companyId: string;
  role: UserRole;
  email: string;
  createdAt: string;
}
