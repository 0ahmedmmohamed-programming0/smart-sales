import type { AgentDefinition, AgentId } from '../../types/agents.ts';

export const AGENT_DEFINITIONS: Record<AgentId, AgentDefinition> = {
  lead_research: {
    id: 'lead_research',
    name: 'Lead Research Agent',
    shortTitle: 'Lead Research',
    description:
      'Audits lead profile completeness, activity engagement patterns, Lead Intelligence gaps, and approved integration provenance without inventing missing facts.',
    specialty: 'Profile Completeness & Engagement Context',
    objectives: [
      'Identify missing contact, account, budget, or product interest data.',
      'Summarize factual engagement timelines from logged Firestore activities.',
      'Highlight approved external provenance without fabricating external enrichment.',
    ],
    allowedTools: [
      'get_lead_details',
      'get_lead_activities',
      'get_follow_ups',
      'get_approved_integrations',
      'create_internal_note',
    ],
    defaultAutonomyLevel: 2,
    maxAutonomyLevel: 3,
    executionLimits: {
      maxDurationMs: 6000,
      maxSteps: 6,
      maxRetries: 1,
      maxAutoWritesPerTask: 2,
    },
    alwaysRequiresApprovalTools: [],
    inputContract: 'Company-scoped Lead ID (optional) or top active leads + authorized activity timeline.',
    outputContract: 'Verified research summary, profile gap checklist, optional internal research note draft.',
  },

  lead_qualification: {
    id: 'lead_qualification',
    name: 'Lead Qualification Agent',
    shortTitle: 'Qualification',
    description:
      'Evaluates budget, priority, source, product interest, and activity velocity to recommend qualification readiness—never auto-marking Qualified or Lost.',
    specialty: 'Qualification Readiness & Gap Analysis',
    objectives: [
      'Assess qualification criteria using existing CRM fields and Phase 1 scores.',
      'Surface specific missing qualification signals before stage advancement.',
      'Propose explicit-approval qualification status updates with clear rationale.',
    ],
    allowedTools: [
      'get_lead_details',
      'get_lead_activities',
      'get_follow_ups',
      'recommend_qualification_status',
      'recommend_priority_change',
      'create_internal_note',
    ],
    defaultAutonomyLevel: 2,
    maxAutonomyLevel: 3,
    executionLimits: {
      maxDurationMs: 6000,
      maxSteps: 6,
      maxRetries: 1,
      maxAutoWritesPerTask: 1,
    },
    alwaysRequiresApprovalTools: [
      'recommend_qualification_status',
      'recommend_priority_change',
    ],
    inputContract: 'Authorized lead record, intelligence score factors, and observed activities.',
    outputContract: 'Qualification readiness assessment + approval-gated stage/priority recommendations.',
  },

  follow_up: {
    id: 'follow_up',
    name: 'Follow-Up Agent',
    shortTitle: 'Follow-Up',
    description:
      'Monitors overdue and upcoming follow-ups, prioritizes outreach urgency, prepares communication drafts, and schedules approved internal follow-up tasks.',
    specialty: 'Cadence Recovery & Communication Drafting',
    objectives: [
      'Detect overdue follow-ups and silent active leads needing immediate outreach.',
      'Schedule approved internal follow-up tasks when permitted.',
      'Draft review-only emails or call scripts requiring human send approval.',
    ],
    allowedTools: [
      'get_lead_details',
      'get_lead_activities',
      'get_follow_ups',
      'create_internal_follow_up',
      'generate_communication_draft',
    ],
    defaultAutonomyLevel: 2,
    maxAutonomyLevel: 4,
    executionLimits: {
      maxDurationMs: 6000,
      maxSteps: 6,
      maxRetries: 1,
      maxAutoWritesPerTask: 2,
    },
    alwaysRequiresApprovalTools: ['generate_communication_draft'],
    inputContract: 'Authorized active leads, pending/overdue followUps, and touch history.',
    outputContract: 'Prioritized follow-up action plan, internal task proposals, and review-gated outreach drafts.',
  },

  sales_coaching: {
    id: 'sales_coaching',
    name: 'Sales Coaching Agent',
    shortTitle: 'Sales Coaching',
    description:
      'Analyzes real rep activity mix, follow-up timeliness, and conversion ratios to generate grounded coaching guidance without fabricating call transcripts.',
    specialty: 'Rep Performance & Activity Cadence Coaching',
    objectives: [
      'Compare call/meeting/note activity balance and follow-up overdue rates.',
      'Identify coaching priorities strictly from observable Firestore metrics.',
      'Suggest structured discovery and objection-handling checklists.',
    ],
    allowedTools: [
      'analyze_team_performance',
      'get_lead_activities',
      'get_follow_ups',
      'generate_report',
    ],
    defaultAutonomyLevel: 1,
    maxAutonomyLevel: 2,
    executionLimits: {
      maxDurationMs: 6000,
      maxSteps: 5,
      maxRetries: 1,
      maxAutoWritesPerTask: 0,
    },
    alwaysRequiresApprovalTools: [],
    inputContract: 'RBAC-scoped Phase 2 rep metrics, activities, and follow-up completion data.',
    outputContract: 'Grounded coaching recommendations + explicit notice when call recordings are absent.',
  },

  pipeline_management: {
    id: 'pipeline_management',
    name: 'Pipeline Management Agent',
    shortTitle: 'Pipeline Ops',
    description:
      'Monitors stage concentration, stalled deals, neglected leads, and unassigned high-priority opportunities to recommend manager interventions.',
    specialty: 'Stalled Deals, Unassigned Leads & Stage Risk',
    objectives: [
      'Detect stage bottlenecks and prolonged Negotiation/Qualified dwell times.',
      'Flag unassigned or silent high-budget leads for immediate intervention.',
      'Recommend owner assignments or priority adjustments with human review.',
    ],
    allowedTools: [
      'analyze_pipeline_data',
      'get_lead_details',
      'get_follow_ups',
      'recommend_lead_assignment',
      'recommend_priority_change',
      'create_internal_follow_up',
    ],
    defaultAutonomyLevel: 2,
    maxAutonomyLevel: 3,
    executionLimits: {
      maxDurationMs: 6000,
      maxSteps: 6,
      maxRetries: 1,
      maxAutoWritesPerTask: 1,
    },
    alwaysRequiresApprovalTools: [
      'recommend_lead_assignment',
      'recommend_priority_change',
    ],
    inputContract: 'Authorized pipeline counts, Phase 6 risk signals, and team roster.',
    outputContract: 'Pipeline risk diagnosis and approval-gated assignment/escalation proposals.',
  },

  revenue_intelligence: {
    id: 'revenue_intelligence',
    name: 'Revenue Intelligence Agent',
    shortTitle: 'Revenue Intel',
    description:
      'Evaluates estimated Won budgets vs active pipeline exposure, source conversion efficiency, and statistical forecast readiness without treating budgets as confirmed revenue.',
    specialty: 'Budget Exposure, Source ROI & Forecast Readiness',
    objectives: [
      'Report estimated Won and active pipeline budgets transparently.',
      'Surface Phase 6 statistical forecast availability or insufficient-data warnings.',
      'Highlight high-budget leads lacking activity or reliable qualification.',
    ],
    allowedTools: [
      'analyze_pipeline_data',
      'analyze_team_performance',
      'generate_report',
    ],
    defaultAutonomyLevel: 1,
    maxAutonomyLevel: 2,
    executionLimits: {
      maxDurationMs: 6000,
      maxSteps: 5,
      maxRetries: 1,
      maxAutoWritesPerTask: 0,
    },
    alwaysRequiresApprovalTools: [],
    inputContract: 'Phase 2 revenue/budget report + Phase 6 statistical forecast diagnostics.',
    outputContract: 'Executive revenue/budget brief with explicit budget vs confirmed revenue disclosure.',
  },

  sales_manager: {
    id: 'sales_manager',
    name: 'Sales Manager Agent',
    shortTitle: 'Sales Manager',
    description:
      'Generates daily operating briefs, prioritizes team workload within manager RBAC scope, and coordinates multi-agent deal reviews across specialized agents.',
    specialty: 'Daily Briefing & Multi-Agent Orchestration',
    objectives: [
      'Consolidate urgent opportunities, overdue tasks, and team priorities.',
      'Orchestrate multi-agent handoffs (Research -> Qualification -> Pipeline -> Follow-Up).',
      'Prepare consolidated decision packages for human review and approval.',
    ],
    allowedTools: [
      'get_lead_details',
      'get_lead_activities',
      'get_follow_ups',
      'analyze_pipeline_data',
      'analyze_team_performance',
      'generate_report',
      'create_internal_follow_up',
      'create_internal_note',
      'recommend_lead_assignment',
    ],
    defaultAutonomyLevel: 2,
    maxAutonomyLevel: 4,
    executionLimits: {
      maxDurationMs: 10000,
      maxSteps: 10,
      maxRetries: 1,
      maxAutoWritesPerTask: 2,
    },
    alwaysRequiresApprovalTools: [
      'recommend_lead_assignment',
      'recommend_qualification_status',
      'generate_communication_draft',
    ],
    inputContract: 'Full authorized workspace context (company-wide for managers, self-scoped for reps).',
    outputContract: 'Daily priority brief or multi-agent consolidated dossier with gated action plan.',
  },
};

export const AGENT_LIST: AgentDefinition[] = [
  AGENT_DEFINITIONS.sales_manager,
  AGENT_DEFINITIONS.lead_research,
  AGENT_DEFINITIONS.lead_qualification,
  AGENT_DEFINITIONS.follow_up,
  AGENT_DEFINITIONS.pipeline_management,
  AGENT_DEFINITIONS.sales_coaching,
  AGENT_DEFINITIONS.revenue_intelligence,
];

export const AUTONOMY_LEVEL_META: Record<
  1 | 2 | 3 | 4,
  { label: string; shortLabel: string; description: string }
> = {
  1: {
    label: 'Level 1 — Advisory Mode',
    shortLabel: 'L1 Advisory',
    description:
      'Agents analyze authorized CRM data and produce explainable findings only. Zero actions are queued or written.',
  },
  2: {
    label: 'Level 2 — Assisted Execution',
    shortLabel: 'L2 Assisted',
    description:
      'Agents prepare structured actions (follow-ups, notes, drafts, status recommendations) and wait for explicit human approval.',
  },
  3: {
    label: 'Level 3 — Controlled Autonomy',
    shortLabel: 'L3 Controlled',
    description:
      'Agents auto-execute only pre-approved low-risk internal tools (notes / follow-ups) within task caps; sensitive changes & drafts still require approval.',
  },
  4: {
    label: 'Level 4 — Advanced Autonomy',
    shortLabel: 'L4 Advanced',
    description:
      'Full multi-agent workflow coordination with audited internal execution; external communications and Qualified/Lost mutations remain approval-locked.',
  },
};
