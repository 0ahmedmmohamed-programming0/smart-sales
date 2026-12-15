import type { Lead } from '../../types/crm.ts';
import { EXTENSION_SDK_VERSION } from '../../types/marketplace.ts';
import type {
  ControlledExtensionModule,
  ExtensionCategory,
  ExtensionManifest,
  ExtensionPanelSection,
  ExtensionPermission,
  ExtensionPointType,
  ExtensionSdkContext,
} from '../../types/marketplace.ts';
import { formatCurrency } from '../../utils/formatters.ts';

export const EXTENSION_CATEGORY_LABELS: Record<ExtensionCategory, string> = {
  crm_extensions: 'CRM Extensions',
  sales_intelligence: 'Sales Intelligence',
  automation_packages: 'Automation Packages',
  analytics_reporting: 'Analytics & Reporting',
  communication_integrations: 'Communication',
  productivity_tools: 'Productivity Tools',
  custom_business_tools: 'Custom Business Tools',
  industry_extensions: 'Industry Extensions',
};

export const EXTENSION_POINT_LABELS: Record<ExtensionPointType, string> = {
  dashboard_widget: 'Dashboard Widget',
  lead_panel: 'Lead Profile Panel',
  analytics_module: 'Analytics Module',
  workflow_action: 'Workflow Action',
  navigation_module: 'Navigation Module',
  integration_adapter: 'Integration Adapter',
  custom_report: 'Custom Report',
};

const CORE_MANIFESTS: ExtensionManifest[] = [
  {
    id: 'ext_exec_deal_brief',
    slug: 'executive-deal-risk-brief',
    name: 'Executive Deal & Risk Brief',
    tagline: 'Compare heuristic priority scores against predictive conversion confidence & loss risk.',
    description:
      'Adds an analytical brief inside Overview and Lead Detail Drawers highlighting divergence between rule-based priority scores and predictive loss risk across active deals.',
    category: 'sales_intelligence',
    version: '1.1.0',
    supportedPlatformRange: { minVersion: '2.5.0', maxVersion: '2.9.9' },
    sdkVersion: EXTENSION_SDK_VERSION,
    developer: {
      id: 'dev_smartsales_labs',
      name: 'SmartSales Labs',
      verified: true,
      supportEmail: 'ecosystem@smartsales.dev',
      website: 'https://smartsales.dev/extensions',
    },
    runtimeKind: 'controlled_internal_module',
    requiredPermissions: ['leads:read', 'intelligence:read', 'analytics:read'],
    optionalPermissions: ['predictive:read'],
    extensionPoints: ['dashboard_widget', 'lead_panel', 'custom_report'],
    capabilities: [
      'Surfaces top active opportunities with budget exposure and predictive risk alerts',
      'Highlights missing qualification data (zero budget, unassigned owner) per lead',
      'Gracefully degrades when optional predictive:read permission is revoked',
    ],
    configSchema: [
      {
        key: 'minDealBudget',
        label: 'Focus Deal Budget Threshold',
        description: 'Minimum estimated lead budget highlighted in executive brief.',
        type: 'number',
        required: true,
        defaultValue: 10000,
        min: 0,
        max: 10000000,
      },
      {
        key: 'showPredictiveComparison',
        label: 'Show Predictive vs Heuristic Comparison',
        description: 'Requires optional predictive:read permission when enabled.',
        type: 'boolean',
        required: false,
        defaultValue: true,
      },
    ],
    lifecycleHooks: [
      'onInstall',
      'onConfigure',
      'onEnable',
      'onDisable',
      'onRenderWidget',
      'onRenderLeadPanel',
    ],
    releaseDate: '2026-11-18',
    featured: true,
    recentlyAdded: false,
    previews: [
      {
        title: 'Lead Profile Brief',
        caption: 'Side-by-side summary inside Lead Detail Drawer',
        surface: 'lead_panel',
        highlights: ['Rule score vs Risk score', 'Budget coverage check', 'Qualification gaps'],
      },
      {
        title: 'Overview Widget',
        caption: 'Executive watchlist of high-budget at-risk deals',
        surface: 'dashboard_widget',
        highlights: ['Company/Rep RBAC scoped', 'Live Firestore totals'],
      },
    ],
    versions: [
      {
        version: '1.0.0',
        releasedAt: '2026-10-12',
        minPlatformVersion: '2.5.0',
        releaseNotes: 'Initial release with Overview and Lead Panel deal briefs.',
      },
      {
        version: '1.1.0',
        releasedAt: '2026-11-18',
        minPlatformVersion: '2.6.0',
        releaseNotes: 'Added optional predictive:read integration and budget threshold filtering.',
      },
    ],
    backendDependency: {
      requiresBackend: false,
      requiresPaidApi: false,
      requiresNewFirestoreSchema: false,
      summary: 'Runs completely inside Smart Sales controlled client extension SDK.',
      missingComponents: [],
    },
  },
  {
    id: 'ext_sla_guardian',
    slug: 'follow-up-sla-guardian',
    name: 'Follow-Up SLA & Cadence Guard',
    tagline: 'Track outreach touch-gap SLAs and launch 1-click recovery follow-ups.',
    description:
      'Monitors active leads for outreach delays beyond your configured SLA window and enables authorized reps/managers to schedule a recovery follow-up task directly from the extension panel.',
    category: 'productivity_tools',
    version: '1.0.0',
    supportedPlatformRange: { minVersion: '2.5.0', maxVersion: '2.9.9' },
    sdkVersion: EXTENSION_SDK_VERSION,
    developer: {
      id: 'dev_revops_foundry',
      name: 'RevOps Foundry',
      verified: true,
      supportEmail: 'support@revopsfoundry.io',
      website: 'https://revopsfoundry.io',
    },
    runtimeKind: 'controlled_internal_module',
    requiredPermissions: ['leads:read', 'activities:read', 'pipeline:read'],
    optionalPermissions: ['followups:create'],
    extensionPoints: ['dashboard_widget', 'lead_panel', 'workflow_action'],
    capabilities: [
      'Detects active leads exceeding configurable contact-gap SLA days',
      'Checks pending vs overdue follow-ups using live Firestore collections',
      'Optional 1-click recovery follow-up creation through permission-guarded SDK',
    ],
    configSchema: [
      {
        key: 'slaMaxDays',
        label: 'Max Days Without Touch (SLA)',
        description: 'Active leads untouched longer than this threshold trigger SLA alerts.',
        type: 'number',
        required: true,
        defaultValue: 7,
        min: 1,
        max: 90,
      },
      {
        key: 'defaultFollowUpType',
        label: 'Recovery Task Type',
        description: 'Follow-up type suggested for SLA recovery actions.',
        type: 'select',
        required: true,
        defaultValue: 'Call',
        options: [
          { label: 'Call', value: 'Call' },
          { label: 'Email', value: 'Email' },
          { label: 'Demo', value: 'Demo' },
          { label: 'Proposal', value: 'Proposal' },
        ],
      },
    ],
    lifecycleHooks: [
      'onInstall',
      'onConfigure',
      'onEnable',
      'onDisable',
      'onRenderWidget',
      'onRenderLeadPanel',
    ],
    releaseDate: '2026-12-02',
    featured: true,
    recentlyAdded: true,
    previews: [
      {
        title: 'SLA Breach Queue',
        caption: 'Active opportunities exceeding configured contact window',
        surface: 'dashboard_widget',
        highlights: ['Configurable SLA days', 'One-click recovery follow-up'],
      },
    ],
    versions: [
      {
        version: '1.0.0',
        releasedAt: '2026-11-05',
        minPlatformVersion: '2.5.0',
        releaseNotes: 'Initial SLA touch-gap detector.',
      },
      {
        version: '1.1.0',
        releasedAt: '2026-12-06',
        minPlatformVersion: '2.7.0',
        releaseNotes: 'Adds stage-aware recovery templates and strict permission validation.',
      },
    ],
    backendDependency: {
      requiresBackend: false,
      requiresPaidApi: false,
      requiresNewFirestoreSchema: false,
      summary: 'Writes follow-ups via existing authorized Firestore activitiesService.',
      missingComponents: [],
    },
  },
  {
    id: 'ext_industry_b2b_saas',
    slug: 'b2b-saas-deal-tier-pack',
    name: 'B2B SaaS Deal Tier & Stage Pack',
    tagline: 'Segment pipeline health across SMB, Mid-Market, and Enterprise budget bands.',
    description:
      'Provides B2B SaaS deal-band segmentation inside the Analytics workspace and Overview dashboard, comparing stage progression and budget distribution without modifying core CRM schemas.',
    category: 'industry_extensions',
    version: '1.2.0',
    supportedPlatformRange: { minVersion: '2.5.0', maxVersion: '2.9.9' },
    sdkVersion: EXTENSION_SDK_VERSION,
    developer: {
      id: 'dev_vertical_crm',
      name: 'Vertical CRM Partners',
      verified: true,
      supportEmail: 'hello@verticalcrm.dev',
      website: 'https://verticalcrm.dev',
    },
    runtimeKind: 'controlled_internal_module',
    requiredPermissions: ['leads:read', 'pipeline:read', 'analytics:read'],
    optionalPermissions: ['intelligence:read'],
    extensionPoints: ['analytics_module', 'custom_report', 'dashboard_widget'],
    capabilities: [
      'Segments live leads into configurable SMB / Mid-Market / Enterprise tiers',
      'Computes live stage density and average deal budgets per tier',
      'Respects company isolation and sales_rep lead scoping automatically',
    ],
    configSchema: [
      {
        key: 'midMarketFloor',
        label: 'Mid-Market Budget Floor',
        description: 'Minimum budget classified as Mid-Market.',
        type: 'number',
        required: true,
        defaultValue: 15000,
        min: 1000,
        max: 500000,
      },
      {
        key: 'enterpriseFloor',
        label: 'Enterprise Budget Floor',
        description: 'Minimum budget classified as Enterprise.',
        type: 'number',
        required: true,
        defaultValue: 75000,
        min: 5000,
        max: 5000000,
      },
    ],
    lifecycleHooks: [
      'onInstall',
      'onConfigure',
      'onEnable',
      'onDisable',
      'onRenderAnalytics',
      'onRenderWidget',
    ],
    releaseDate: '2026-11-29',
    featured: false,
    recentlyAdded: true,
    previews: [
      {
        title: 'SaaS Deal Tier Matrix',
        caption: 'Embedded inside Analytics page',
        surface: 'analytics_module',
        highlights: ['SMB vs Mid-Market vs Enterprise', 'Configurable floors'],
      },
    ],
    versions: [
      {
        version: '1.2.0',
        releasedAt: '2026-11-29',
        minPlatformVersion: '2.5.0',
        releaseNotes: 'Configurable SMB/Mid-Market/Enterprise thresholds.',
      },
      {
        version: '2.0.0',
        releasedAt: '2026-12-09',
        minPlatformVersion: '3.0.0',
        breakingChanges: true,
        releaseNotes: 'Next-gen multi-currency contract line items (requires Smart Sales v3.0.0).',
      },
    ],
    backendDependency: {
      requiresBackend: false,
      requiresPaidApi: false,
      requiresNewFirestoreSchema: false,
      summary: 'Pure client-side analytics aggregation over authorized leads.',
      missingComponents: [],
    },
  },
  {
    id: 'ext_automation_digest',
    slug: 'pipeline-bottleneck-monitor',
    name: 'Pipeline Bottleneck & Conversion Monitor',
    tagline: 'Diagnose stage drop-offs and follow-up throughput bottlenecks across your funnel.',
    description:
      'Analytics module extension that computes funnel stage ratios, unworked New lead backlogs, and overdue follow-up pressure for managers and reps.',
    category: 'automation_packages',
    version: '1.0.0',
    supportedPlatformRange: { minVersion: '2.5.0', maxVersion: '2.9.9' },
    sdkVersion: EXTENSION_SDK_VERSION,
    developer: {
      id: 'dev_smartsales_labs',
      name: 'SmartSales Labs',
      verified: true,
      supportEmail: 'ecosystem@smartsales.dev',
      website: 'https://smartsales.dev/extensions',
    },
    runtimeKind: 'controlled_internal_module',
    requiredPermissions: ['leads:read', 'pipeline:read', 'activities:read'],
    optionalPermissions: ['automation:subscribe'],
    extensionPoints: ['analytics_module', 'workflow_action'],
    capabilities: [
      'Identifies stage with highest active lead accumulation',
      'Calculates contact-to-qualified conversion ratio from live data',
      'Provides actionable workflow rule recommendations',
    ],
    configSchema: [
      {
        key: 'backlogAlertThreshold',
        label: 'Stage Backlog Alert Count',
        description: 'Flag any active stage exceeding this number of leads.',
        type: 'number',
        required: true,
        defaultValue: 8,
        min: 1,
        max: 500,
      },
    ],
    lifecycleHooks: ['onInstall', 'onEnable', 'onDisable', 'onRenderAnalytics'],
    releaseDate: '2026-12-04',
    featured: false,
    recentlyAdded: true,
    previews: [
      {
        title: 'Funnel Bottleneck Analyzer',
        caption: 'Active stage concentration inside Analytics',
        surface: 'analytics_module',
        highlights: ['Live stage ratios', 'Follow-up completion health'],
      },
    ],
    versions: [
      {
        version: '1.0.0',
        releasedAt: '2026-12-04',
        minPlatformVersion: '2.5.0',
        releaseNotes: 'Initial funnel bottleneck analyzer.',
      },
    ],
    backendDependency: {
      requiresBackend: false,
      requiresPaidApi: false,
      requiresNewFirestoreSchema: false,
      summary: 'Uses live scoped pipeline & follow-up reads.',
      missingComponents: [],
    },
  },
  {
    id: 'ext_sheets_sync_companion',
    slug: 'google-sheets-sync-companion',
    name: 'Google Sheets Sync Companion',
    tagline: 'Surface live Phase 5 Google Sheets sync coverage & provenance inside Overview.',
    description:
      'Connects cleanly to Smart Sales Integration Provenance (never touching OAuth tokens) to report how many active leads originated from Google Sheets and surface unmapped sync gaps.',
    category: 'crm_extensions',
    version: '1.0.0',
    supportedPlatformRange: { minVersion: '2.6.0', maxVersion: '2.9.9' },
    sdkVersion: EXTENSION_SDK_VERSION,
    developer: {
      id: 'dev_smartsales_labs',
      name: 'SmartSales Labs',
      verified: true,
      supportEmail: 'ecosystem@smartsales.dev',
      website: 'https://smartsales.dev/extensions',
    },
    runtimeKind: 'controlled_internal_module',
    requiredPermissions: ['integrations:read', 'leads:read'],
    optionalPermissions: [],
    extensionPoints: ['integration_adapter', 'dashboard_widget'],
    capabilities: [
      'Reads real Google Sheets OAuth session status (Connected/Disconnected) without accessing tokens',
      'Tracks exact count of imported leads carrying Google Sheets provenance',
    ],
    configSchema: [],
    lifecycleHooks: ['onInstall', 'onEnable', 'onDisable', 'onRenderWidget'],
    releaseDate: '2026-12-05',
    featured: true,
    recentlyAdded: true,
    previews: [
      {
        title: 'External Sync Coverage Widget',
        caption: 'Verified Google Sheets provenance counter',
        surface: 'dashboard_widget',
        highlights: ['Token-free read-only provenance', 'Live status reflection'],
      },
    ],
    versions: [
      {
        version: '1.0.0',
        releasedAt: '2026-12-05',
        minPlatformVersion: '2.6.0',
        releaseNotes: 'Compatible with Phase 5 Google Sheets integration store.',
      },
    ],
    backendDependency: {
      requiresBackend: false,
      requiresPaidApi: false,
      requiresNewFirestoreSchema: false,
      summary: 'Reads Phase 5 connection status and provenance metadata.',
      missingComponents: [],
    },
  },
  // --- External Adapter Manifests (Require Server Infrastructure — Honest Non-Mock Declarations) ---
  {
    id: 'ext_whatsapp_cloud',
    slug: 'whatsapp-business-messaging',
    name: 'WhatsApp Business Cloud Adapter',
    tagline: 'Two-way WhatsApp messaging & template alerts synced to lead timelines.',
    description:
      'Manifest contract for Meta WhatsApp Business Cloud API integration. Requires a verified webhook backend and encrypted server-side Meta Business token storage before live messaging can run.',
    category: 'communication_integrations',
    version: '0.9.0',
    supportedPlatformRange: { minVersion: '2.7.0', maxVersion: '2.9.9' },
    sdkVersion: EXTENSION_SDK_VERSION,
    developer: {
      id: 'dev_comm_bridge',
      name: 'CommBridge Cloud',
      verified: false,
      supportEmail: 'security@commbridge.example',
      website: 'https://commbridge.example',
    },
    runtimeKind: 'external_adapter_manifest',
    requiredPermissions: ['leads:read', 'activities:read', 'followups:create'],
    optionalPermissions: [],
    extensionPoints: ['integration_adapter', 'lead_panel'],
    capabilities: [
      'Outbound template notifications and inbound reply webhook mapping (requires server endpoint)',
      'Logs verified message metadata into lead activity timeline once backend is provisioned',
    ],
    configSchema: [
      {
        key: 'phoneNumberId',
        label: 'WhatsApp Business Phone Number ID',
        description: 'Meta Business Phone ID (backend webhook required for delivery).',
        type: 'string',
        required: false,
        defaultValue: '',
      },
    ],
    lifecycleHooks: ['onInstall', 'onConfigure', 'onDisable', 'onUninstall'],
    releaseDate: '2026-12-07',
    featured: false,
    recentlyAdded: true,
    previews: [
      {
        title: 'External Messaging Adapter Spec',
        caption: 'Requires Meta Cloud API backend webhook before activation',
        surface: 'integration_adapter',
        highlights: ['Server token vault required', 'Zero frontend secret exposure'],
      },
    ],
    versions: [
      {
        version: '0.9.0',
        releasedAt: '2026-12-07',
        minPlatformVersion: '2.7.0',
        releaseNotes: 'Adapter manifest ready for backend webhook provisioning.',
      },
    ],
    backendDependency: {
      requiresBackend: true,
      requiresPaidApi: true,
      requiresNewFirestoreSchema: true,
      summary:
        'Cannot execute in browser-only runtime: requires Meta WhatsApp Cloud API credentials, webhook signature verification endpoint, and server-side token storage.',
      missingComponents: [
        'Server-side webhook receiver (/api/webhooks/whatsapp)',
        'Encrypted Meta API access token vault (Secret Manager)',
        'Approved Firestore schema for message delivery logs',
      ],
    },
  },
  {
    id: 'ext_call_intelligence',
    slug: 'sales-call-transcript-analyzer',
    name: 'Sales Call Analysis & Transcripts',
    tagline: 'Analyze recorded discovery calls for objections, next steps, and talk ratios.',
    description:
      'Manifest for telephony call recording ingestion and server-side speech transcription. Disabled for live execution until backend telephony webhooks and audio storage are approved.',
    category: 'custom_business_tools',
    version: '0.8.0',
    supportedPlatformRange: { minVersion: '2.7.0', maxVersion: '2.9.9' },
    sdkVersion: EXTENSION_SDK_VERSION,
    developer: {
      id: 'dev_voiceiq',
      name: 'VoiceIQ Analytics',
      verified: false,
      supportEmail: 'devs@voiceiq.example',
      website: 'https://voiceiq.example',
    },
    runtimeKind: 'external_adapter_manifest',
    requiredPermissions: ['leads:read', 'activities:read', 'intelligence:read'],
    optionalPermissions: ['followups:create'],
    extensionPoints: ['lead_panel', 'analytics_module'],
    capabilities: [
      'Ingests telephony webhooks and summarizes recorded buyer objections',
      'Extracts action items for rep review (never auto-mutates CRM stages)',
    ],
    configSchema: [],
    lifecycleHooks: ['onInstall', 'onDisable', 'onUninstall'],
    releaseDate: '2026-12-08',
    featured: false,
    recentlyAdded: true,
    previews: [
      {
        title: 'Call Transcript Spec',
        caption: 'Backend telephony + transcription pipeline required',
        surface: 'lead_panel',
        highlights: ['Requires server transcription API', 'Explicit consent required'],
      },
    ],
    versions: [
      {
        version: '0.8.0',
        releasedAt: '2026-12-08',
        minPlatformVersion: '2.7.0',
        releaseNotes: 'Manifest contract for external call recording providers.',
      },
    ],
    backendDependency: {
      requiresBackend: true,
      requiresPaidApi: true,
      requiresNewFirestoreSchema: true,
      summary:
        'Cannot process call recordings in frontend: requires VoIP/telephony webhook ingestion, cloud object storage, and server-side transcription API keys.',
      missingComponents: [
        'Telephony webhook server & signed audio ingestion',
        'Server-side Speech-to-Text / LLM proxy endpoint',
        'Approved Firestore collection for call transcript metadata',
      ],
    },
  },
  {
    id: 'ext_company_enrichment',
    slug: 'firmographic-lead-enrichment',
    name: 'Company & Lead Enrichment Connector',
    tagline: 'Enrich prospect domains with headcount, industry classification, and funding stage.',
    description:
      'Manifest for B2B firmographic enrichment APIs. Requires paid enrichment API credentials managed securely on the server before enrichment lookups can run.',
    category: 'crm_extensions',
    version: '0.9.5',
    supportedPlatformRange: { minVersion: '2.7.0', maxVersion: '2.9.9' },
    sdkVersion: EXTENSION_SDK_VERSION,
    developer: {
      id: 'dev_dataenrich',
      name: 'EnrichGraph Inc.',
      verified: true,
      supportEmail: 'support@enrichgraph.example',
      website: 'https://enrichgraph.example',
    },
    runtimeKind: 'external_adapter_manifest',
    requiredPermissions: ['leads:read', 'leads:update_permitted'],
    optionalPermissions: [],
    extensionPoints: ['lead_panel', 'integration_adapter'],
    capabilities: [
      'Matches business email domains to firmographic company records',
      'Proposes budget & industry updates for rep confirmation',
    ],
    configSchema: [],
    lifecycleHooks: ['onInstall', 'onDisable', 'onUninstall'],
    releaseDate: '2026-12-01',
    featured: false,
    recentlyAdded: false,
    previews: [
      {
        title: 'Enrichment Adapter Spec',
        caption: 'Requires server-side enrichment API subscription',
        surface: 'lead_panel',
        highlights: ['Paid external API required', 'Zero client API key storage'],
      },
    ],
    versions: [
      {
        version: '0.9.5',
        releasedAt: '2026-12-01',
        minPlatformVersion: '2.7.0',
        releaseNotes: 'Domain enrichment contract ready for server API key binding.',
      },
    ],
    backendDependency: {
      requiresBackend: true,
      requiresPaidApi: true,
      requiresNewFirestoreSchema: false,
      summary:
        'Requires server-side proxy and paid third-party firmographic API key; client execution is blocked to protect credentials.',
      missingComponents: [
        'Server-side enrichment proxy route (/api/extensions/enrich)',
        'Paid third-party firmographic API key in server environment',
      ],
    },
  },
];

// Controlled Internal Extension Modules executing strictly via ExtensionSdkContext
const execDealBriefModule: ControlledExtensionModule = {
  manifestId: 'ext_exec_deal_brief',
  renderDashboardWidget(sdk: ExtensionSdkContext): ExtensionPanelSection {
    const leads = sdk.getLeads();
    const intelMap = sdk.getIntelligenceMap();
    const minBudget = Number(sdk.config.minDealBudget ?? 10000);
    const showPredictive =
      Boolean(sdk.config.showPredictiveComparison ?? true) &&
      sdk.hasPermission('predictive:read');
    const predReport = showPredictive ? sdk.getPredictiveReport() : null;

    const activeQualified = leads.filter(
      (l) => l.status !== 'Won' && l.status !== 'Lost' && l.budget >= minBudget
    );
    const totalBudget = activeQualified.reduce((s, l) => s + l.budget, 0);

    const flagged = activeQualified
      .map((lead) => {
        const intel = intelMap.get(lead.id);
        const risk = predReport?.riskPredictionsMap.get(lead.id);
        const conv = predReport?.conversionPredictionsMap.get(lead.id);
        return { lead, intel, risk, conv };
      })
      .sort((a, b) => (b.risk?.riskScore ?? 0) - (a.risk?.riskScore ?? 0))
      .slice(0, 4);

    return {
      title: 'Executive Deal & Risk Brief',
      summary: `${activeQualified.length} active deal(s) >= ${formatCurrency(
        minBudget,
        sdk.currency
      )} tracked in your authorized scope.`,
      metrics: [
        {
          label: 'Focused Pipeline (Est.)',
          value: formatCurrency(totalBudget, sdk.currency),
        },
        {
          label: 'High-Priority (70+)',
          value: String(
            flagged.filter((x) => (x.intel?.score ?? 0) >= 70).length
          ),
          tone: 'positive',
        },
        {
          label: 'Elevated Loss Risk',
          value: predReport
            ? String(flagged.filter((x) => (x.risk?.riskScore ?? 0) >= 50).length)
            : 'Revoked',
          tone: predReport ? 'warning' : 'default',
        },
      ],
      items: flagged.map(({ lead, intel, risk, conv }) => ({
        id: lead.id,
        leadId: lead.id,
        primary: `${lead.fullName} · ${formatCurrency(lead.budget, sdk.currency)}`,
        secondary: [
          `Stage: ${lead.status}`,
          intel ? `Rule Score: ${intel.score}/100` : null,
          conv?.predictedProbabilityPercent !== null && conv?.predictedProbabilityPercent !== undefined
            ? `Win Est: ${conv.predictedProbabilityPercent}%`
            : null,
          risk ? `Risk: ${risk.riskScore}/100` : null,
        ]
          .filter(Boolean)
          .join(' · '),
      })),
      notice: !sdk.hasPermission('predictive:read')
        ? 'Predictive comparison omitted because optional predictive:read permission is not granted.'
        : undefined,
    };
  },

  renderLeadPanel(sdk: ExtensionSdkContext, lead: Lead): ExtensionPanelSection {
    const leads = sdk.getLeads();
    const authorized = leads.find((l) => l.id === lead.id);
    if (!authorized) {
      return {
        title: 'Executive Deal & Risk Brief',
        summary: 'Lead is outside your authorized scope.',
      };
    }
    const intel = sdk.getIntelligenceMap().get(lead.id);
    const hasPredictive =
      Boolean(sdk.config.showPredictiveComparison ?? true) &&
      sdk.hasPermission('predictive:read');
    const predReport = hasPredictive ? sdk.getPredictiveReport() : null;
    const conv = predReport?.conversionPredictionsMap.get(lead.id);
    const risk = predReport?.riskPredictionsMap.get(lead.id);

    const gaps: string[] = [];
    if (!lead.budget || lead.budget <= 0) gaps.push('Estimated budget is $0');
    if (!lead.assignedTo) gaps.push('Owner is unassigned');
    if (!lead.nextFollowUpAt) gaps.push('No next follow-up date set');

    return {
      title: 'Executive Deal & Risk Brief',
      summary:
        gaps.length > 0
          ? `Qualification gaps detected: ${gaps.join(', ')}.`
          : 'Core qualification metadata is populated.',
      metrics: [
        {
          label: 'Rule Score',
          value: intel ? `${intel.score}/100` : '—',
        },
        {
          label: 'Conversion Est.',
          value: hasPredictive
            ? conv?.predictedProbabilityPercent !== null &&
              conv?.predictedProbabilityPercent !== undefined
              ? `${conv.predictedProbabilityPercent}%`
              : 'Insufficient data'
            : 'Perm. Off',
        },
        {
          label: 'Loss Risk',
          value: hasPredictive && risk ? `${risk.riskScore}/100` : 'Perm. Off',
          tone:
            risk && risk.riskScore >= 50
              ? 'danger'
              : 'default',
        },
      ],
    };
  },
};

const slaGuardianModule: ControlledExtensionModule = {
  manifestId: 'ext_sla_guardian',
  renderDashboardWidget(sdk: ExtensionSdkContext): ExtensionPanelSection {
    const leads = sdk.getLeads().filter((l) => l.status !== 'Won' && l.status !== 'Lost');
    const activities = sdk.getActivities();
    const followUps = sdk.getFollowUps();
    const slaMaxDays = Math.max(1, Number(sdk.config.slaMaxDays ?? 7));
    const taskType = (String(sdk.config.defaultFollowUpType ?? 'Call') || 'Call') as
      | 'Call'
      | 'Email'
      | 'Demo'
      | 'Proposal';
    const nowMs = Date.now();

    const breached = leads
      .map((lead) => {
        const lastAct = activities
          .filter((a) => a.leadId === lead.id)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
        const refIso = lead.lastContactAt || lastAct?.createdAt || lead.createdAt;
        const daysSilent = Math.max(
          0,
          Math.floor((nowMs - Date.parse(refIso)) / 86_400_000)
        );
        const pendingCount = followUps.filter(
          (f) => f.leadId === lead.id && !f.completed
        ).length;
        return { lead, daysSilent, pendingCount };
      })
      .filter((x) => x.daysSilent >= slaMaxDays)
      .sort((a, b) => b.daysSilent - a.daysSilent);

    const canCreateFollowUp = sdk.hasPermission('followups:create');
    const tomorrow = new Date(nowMs + 86_400_000).toISOString().slice(0, 10);

    return {
      title: 'Follow-Up SLA & Cadence Guard',
      summary: `${breached.length} active lead(s) untouched for >= ${slaMaxDays} days.`,
      metrics: [
        {
          label: 'SLA Threshold',
          value: `${slaMaxDays} days`,
        },
        {
          label: 'Breached Leads',
          value: String(breached.length),
          tone: breached.length > 0 ? 'danger' : 'positive',
        },
      ],
      items: breached.slice(0, 4).map(({ lead, daysSilent, pendingCount }) => ({
        id: lead.id,
        leadId: lead.id,
        primary: `${lead.fullName} · ${daysSilent}d silent`,
        secondary: `${lead.status} · ${pendingCount} pending follow-up(s)`,
        actionLabel: canCreateFollowUp ? `Schedule SLA ${taskType}` : undefined,
        followUpDraft: canCreateFollowUp
          ? {
              leadId: lead.id,
              type: taskType,
              priority: 'High',
              title: `SLA Recovery ${taskType}: ${lead.fullName} (${daysSilent}d gap)`,
              dueDate: tomorrow,
              dueTime: '10:00 AM',
            }
          : undefined,
      })),
      notice: !canCreateFollowUp
        ? '1-click follow-up scheduling disabled because followups:create permission is revoked.'
        : undefined,
    };
  },

  renderLeadPanel(sdk: ExtensionSdkContext, lead: Lead): ExtensionPanelSection {
    if (lead.status === 'Won' || lead.status === 'Lost') {
      return {
        title: 'Follow-Up SLA & Cadence Guard',
        summary: `Lead is closed (${lead.status}); outreach SLA timer paused.`,
      };
    }

    const activities = sdk.getActivities(lead.id);
    const followUps = sdk.getFollowUps(lead.id);
    const slaMaxDays = Math.max(1, Number(sdk.config.slaMaxDays ?? 7));
    const taskType = (String(sdk.config.defaultFollowUpType ?? 'Call') || 'Call') as
      | 'Call'
      | 'Email'
      | 'Demo'
      | 'Proposal';

    const lastAct = activities.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    const refIso = lead.lastContactAt || lastAct?.createdAt || lead.createdAt;
    const daysSilent = Math.max(
      0,
      Math.floor((Date.now() - Date.parse(refIso)) / 86_400_000)
    );
    const isBreached = daysSilent >= slaMaxDays;
    const openTasks = followUps.filter((f) => !f.completed).length;
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const canCreateFollowUp = sdk.hasPermission('followups:create');

    return {
      title: 'Follow-Up SLA & Cadence Guard',
      summary: isBreached
        ? `SLA breach: ${daysSilent}d since last touch (limit: ${slaMaxDays}d).`
        : `Within SLA: ${daysSilent}d since last touch (limit: ${slaMaxDays}d).`,
      metrics: [
        {
          label: 'Days Since Touch',
          value: `${daysSilent}d`,
          tone: isBreached ? 'danger' : 'positive',
        },
        {
          label: 'Open Tasks',
          value: String(openTasks),
        },
      ],
      items:
        isBreached && canCreateFollowUp
          ? [
              {
                id: `sla_recover_${lead.id}`,
                leadId: lead.id,
                primary: 'Launch SLA Recovery Task',
                secondary: `Schedules a High-priority ${taskType} for tomorrow at 10:00 AM via Firestore.`,
                actionLabel: `Schedule ${taskType}`,
                followUpDraft: {
                  leadId: lead.id,
                  type: taskType,
                  priority: 'High',
                  title: `SLA Recovery ${taskType}: ${lead.fullName}`,
                  dueDate: tomorrow,
                  dueTime: '10:00 AM',
                },
              },
            ]
          : undefined,
    };
  },
};

const b2bSaasTierModule: ControlledExtensionModule = {
  manifestId: 'ext_industry_b2b_saas',
  onValidateConfig(config) {
    const mid = Number(config.midMarketFloor ?? 15000);
    const ent = Number(config.enterpriseFloor ?? 75000);
    if (ent <= mid) {
      return {
        valid: false,
        errors: ['Enterprise Budget Floor must be strictly higher than Mid-Market Budget Floor.'],
      };
    }
    return { valid: true, errors: [] };
  },
  renderAnalyticsModule(sdk: ExtensionSdkContext): ExtensionPanelSection {
    const leads = sdk.getLeads();
    const midFloor = Number(sdk.config.midMarketFloor ?? 15000);
    const entFloor = Number(sdk.config.enterpriseFloor ?? 75000);

    const smb = leads.filter((l) => l.budget < midFloor);
    const mid = leads.filter((l) => l.budget >= midFloor && l.budget < entFloor);
    const ent = leads.filter((l) => l.budget >= entFloor);

    const sumBudget = (arr: Lead[]) => arr.reduce((s, l) => s + l.budget, 0);

    return {
      title: 'B2B SaaS Deal Tiering (Extension)',
      summary: `Segments ${leads.length} authorized lead(s) by estimated budget tiers.`,
      metrics: [
        {
          label: `SMB (< ${formatCurrency(midFloor, sdk.currency)})`,
          value: `${smb.length} (${formatCurrency(sumBudget(smb), sdk.currency)})`,
        },
        {
          label: 'Mid-Market',
          value: `${mid.length} (${formatCurrency(sumBudget(mid), sdk.currency)})`,
        },
        {
          label: `Enterprise (>= ${formatCurrency(entFloor, sdk.currency)})`,
          value: `${ent.length} (${formatCurrency(sumBudget(ent), sdk.currency)})`,
          tone: ent.length > 0 ? 'positive' : 'default',
        },
      ],
    };
  },
  renderDashboardWidget(sdk: ExtensionSdkContext): ExtensionPanelSection {
    return this.renderAnalyticsModule!(sdk)!;
  },
};

const bottleneckMonitorModule: ControlledExtensionModule = {
  manifestId: 'ext_automation_digest',
  renderAnalyticsModule(sdk: ExtensionSdkContext): ExtensionPanelSection {
    const counts = sdk.getPipelineCounts();
    const followUps = sdk.getFollowUps();
    const threshold = Number(sdk.config.backlogAlertThreshold ?? 8);

    const activeStages: Array<{ stage: string; count: number }> = [
      { stage: 'New', count: counts.New },
      { stage: 'Contacted', count: counts.Contacted },
      { stage: 'Qualified', count: counts.Qualified },
      { stage: 'Negotiation', count: counts.Negotiation },
    ];
    const bottleneck = [...activeStages].sort((a, b) => b.count - a.count)[0];
    const completedFu = followUps.filter((f) => f.completed).length;
    const completionPct =
      followUps.length > 0 ? Math.round((completedFu / followUps.length) * 100) : null;

    return {
      title: 'Pipeline Bottleneck Monitor (Extension)',
      summary:
        bottleneck && bottleneck.count > 0
          ? `Highest active volume sits in "${bottleneck.stage}" (${bottleneck.count} lead(s)).`
          : 'No active leads currently accumulating in pipeline stages.',
      metrics: [
        {
          label: 'Peak Active Stage',
          value: bottleneck ? `${bottleneck.stage} (${bottleneck.count})` : 'None',
          tone: bottleneck && bottleneck.count >= threshold ? 'warning' : 'default',
        },
        {
          label: 'Closed Won / Lost',
          value: `${counts.Won} / ${counts.Lost}`,
        },
        {
          label: 'Follow-up Completion',
          value: completionPct !== null ? `${completionPct}%` : '—',
        },
      ],
    };
  },
};

const sheetsCompanionModule: ControlledExtensionModule = {
  manifestId: 'ext_sheets_sync_companion',
  renderDashboardWidget(sdk: ExtensionSdkContext): ExtensionPanelSection {
    const summary = sdk.getIntegrationStatusSummary();
    const leads = sdk.getLeads();

    return {
      title: 'Google Sheets Sync Companion',
      summary: summary.googleSheetsConnected
        ? 'Google Sheets OAuth session is active for this session (read-only metadata).'
        : 'Google Sheets is not connected in the current browser session.',
      metrics: [
        {
          label: 'Session Status',
          value: summary.googleSheetsConnected ? 'Connected' : 'Disconnected',
          tone: summary.googleSheetsConnected ? 'positive' : 'warning',
        },
        {
          label: 'Synced Provenance Leads',
          value: `${summary.syncedLeadsCount} / ${leads.length}`,
        },
      ],
    };
  },
};

const ADDITIONAL_MANIFESTS: ExtensionManifest[] = [];
const CONTROLLED_MODULES = new Map<string, ControlledExtensionModule>([
  [execDealBriefModule.manifestId, execDealBriefModule],
  [slaGuardianModule.manifestId, slaGuardianModule],
  [b2bSaasTierModule.manifestId, b2bSaasTierModule],
  [bottleneckMonitorModule.manifestId, bottleneckMonitorModule],
  [sheetsCompanionModule.manifestId, sheetsCompanionModule],
]);

/**
 * Developer ecosystem registration seam for appending future internal modules
 * or manifests without modifying core Marketplace pages.
 */
export function registerExtensionBundle(
  manifest: ExtensionManifest,
  moduleImpl?: ControlledExtensionModule
): void {
  const existingIdx = ADDITIONAL_MANIFESTS.findIndex((m) => m.id === manifest.id);
  if (existingIdx >= 0) {
    ADDITIONAL_MANIFESTS[existingIdx] = manifest;
  } else {
    ADDITIONAL_MANIFESTS.push(manifest);
  }
  if (moduleImpl) {
    CONTROLLED_MODULES.set(manifest.id, moduleImpl);
  }
}

export function listRegisteredExtensionManifests(): ExtensionManifest[] {
  return [...CORE_MANIFESTS, ...ADDITIONAL_MANIFESTS];
}

export function getExtensionManifestById(id: string): ExtensionManifest | null {
  return (
    listRegisteredExtensionManifests().find((m) => m.id === id) ?? null
  );
}

export function getControlledExtensionModule(
  extensionId: string
): ControlledExtensionModule | null {
  return CONTROLLED_MODULES.get(extensionId) ?? null;
}

export function getMissingRequiredPermissions(
  manifest: ExtensionManifest,
  grantedPermissions: ExtensionPermission[],
  revokedPermissions: ExtensionPermission[]
): ExtensionPermission[] {
  const effective = new Set(
    grantedPermissions.filter((p) => !revokedPermissions.includes(p))
  );
  return manifest.requiredPermissions.filter((req) => !effective.has(req));
}
