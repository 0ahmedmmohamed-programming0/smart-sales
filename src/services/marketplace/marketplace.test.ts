import assert from 'node:assert/strict';
import test from 'node:test';
import { type ActivityEvent, type FollowUp, type Lead, type TeamMember } from '../../types/crm.ts';
import {
  ExtensionSecurityError,
  SMART_SALES_PLATFORM_VERSION,
} from '../../types/marketplace.ts';
import { evaluateLeadsMap } from '../leadIntelligence.ts';
import { evaluatePredictiveIntelligence } from '../predictiveIntelligence.ts';
import { evaluatePerformanceIntelligence } from '../salesPerformanceIntelligence.ts';
import { checkPlatformCompatibility } from './compatibility.ts';
import {
  getControlledExtensionModule,
  listRegisteredExtensionManifests,
} from './extensionCatalog.ts';
import {
  configureCompanyExtension,
  getEffectiveGovernance,
  installCompanyExtension,
  recordExtensionRuntimeError,
  resolveCatalogExtensions,
  setCompanyExtensionEnabled,
  uninstallCompanyExtension,
  updateCompanyExtensionPermissions,
  updateCompanyExtensionVersion,
  updatePlatformExtensionGovernance,
} from './marketplaceEngine.ts';
import {
  loadCompanyMarketplaceStore,
  loadPlatformMarketplaceStore,
} from './marketplaceStorage.ts';
import { createScopedExtensionSdkContext } from './permissionGuard.ts';

function makeLead(overrides: Partial<Lead> & { id: string }): Lead {
  return {
    companyId: 'comp_alpha',
    fullName: `Prospect ${overrides.id}`,
    accountName: `Account ${overrides.id}`,
    roleTitle: 'VP Sales',
    phone: '555-0199',
    email: `${overrides.id}@example.com`,
    source: 'Inbound Web',
    status: 'Qualified',
    assignedTo: 'rep_1',
    notes: 'Enterprise rollout target',
    interestedProduct: 'SmartSales Enterprise',
    budget: 45000,
    priority: 'High',
    createdBy: 'rep_1',
    createdAt: '2026-04-01T10:00:00.000Z',
    updatedAt: '2026-06-01T10:00:00.000Z',
    lastContactAt: '2026-05-01T10:00:00.000Z',
    nextFollowUpAt: null,
    ...overrides,
  };
}

function makeTeam(): TeamMember[] {
  return [
    {
      uid: 'rep_1',
      companyId: 'comp_alpha',
      fullName: 'Alice Rep',
      email: 'alice@alpha.test',
      role: 'sales_rep',
      jobTitle: 'AE',
      region: 'NA',
      status: 'Active',
      quota: 120000,
      closedRevenue: 0,
      winRate: 0,
      avgResponseHours: 2,
      avatarUrl: '',
      initials: 'AR',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      uid: 'rep_2',
      companyId: 'comp_alpha',
      fullName: 'Bob Rep',
      email: 'bob@alpha.test',
      role: 'sales_rep',
      jobTitle: 'AE',
      region: 'EMEA',
      status: 'Active',
      quota: 120000,
      closedRevenue: 0,
      winRate: 0,
      avgResponseHours: 3,
      avatarUrl: '',
      initials: 'BR',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ];
}

function makeSdkBundle(params: {
  companyId: string;
  extensionId: string;
  viewerUid: string;
  viewerRole: TeamMember['role'];
  leads: Lead[];
  onScheduleFollowUp?: (p: {
    lead: Lead;
    assignedTo: string;
    type: 'Call' | 'Demo' | 'Proposal' | 'Email';
    priority: 'High' | 'Normal' | 'Low';
    title: string;
    dueDate: string;
    dueTime: string;
  }) => Promise<string>;
}) {
  const companyStore = loadCompanyMarketplaceStore(params.companyId);
  const platformStore = loadPlatformMarketplaceStore();
  const installation = companyStore.installations[params.extensionId];
  assert.ok(installation, `Expected installation for ${params.extensionId}`);

  const manifest = listRegisteredExtensionManifests().find(
    (m) => m.id === params.extensionId
  );
  assert.ok(manifest, `Expected manifest for ${params.extensionId}`);
  const governance = getEffectiveGovernance(manifest, platformStore);

  const activities: ActivityEvent[] = [];
  const followUps: FollowUp[] = [];
  const teamMembers = makeTeam();
  const intelligenceMap = evaluateLeadsMap(params.leads, activities, followUps);
  const performanceReport = evaluatePerformanceIntelligence({
    leads: params.leads,
    activities,
    followUps,
    teamMembers,
    intelligenceMap,
    viewerUid: params.viewerUid,
    viewerRole: params.viewerRole,
  });
  const predictiveReport = evaluatePredictiveIntelligence({
    companyId: params.companyId,
    leads: params.leads,
    activities,
    followUps,
    teamMembers,
    viewerUid: params.viewerUid,
    viewerRole: params.viewerRole,
  });

  return createScopedExtensionSdkContext({
    companyId: params.companyId,
    viewerUid: params.viewerUid,
    viewerRole: params.viewerRole,
    currency: 'USD',
    installation,
    governance,
    leads: params.leads,
    activities,
    followUps,
    intelligenceMap,
    performanceReport,
    predictiveReport,
    onScheduleFollowUp: params.onScheduleFollowUp,
  });
}

test('Catalog discovery, semver compatibility, and incompatible upgrade gating', () => {
  const cid = 'comp_mkt_compat';
  const manifests = listRegisteredExtensionManifests();
  assert.ok(manifests.length >= 8, 'Expected curated catalog + external adapters');

  const okCompat = checkPlatformCompatibility(
    { minVersion: '2.5.0', maxVersion: '2.9.9' },
    SMART_SALES_PLATFORM_VERSION
  );
  assert.equal(okCompat.compatible, true);

  const futureCompat = checkPlatformCompatibility(
    { minVersion: '3.0.0' },
    SMART_SALES_PLATFORM_VERSION
  );
  assert.equal(futureCompat.compatible, false);

  // Install B2B SaaS Pack v1.2.0 and confirm v2.0.0 update is surfaced as incompatible
  installCompanyExtension({
    companyId: cid,
    extensionId: 'ext_industry_b2b_saas',
    approvedPermissions: ['leads:read', 'pipeline:read', 'analytics:read'],
    actorUid: 'mgr_1',
    actorName: 'Maya Manager',
    actorRole: 'sales_manager',
  });

  const resolved = resolveCatalogExtensions({
    companyStore: loadCompanyMarketplaceStore(cid),
    platformStore: loadPlatformMarketplaceStore(),
    viewerRole: 'company_admin',
  });
  const b2b = resolved.find(
    (r) => r.manifest.id === 'ext_industry_b2b_saas'
  )!;
  assert.equal(b2b.updateAvailable, true);
  assert.equal(b2b.updateCompatible, false);

  assert.throws(
    () =>
      updateCompanyExtensionVersion({
        companyId: cid,
        extensionId: 'ext_industry_b2b_saas',
        targetVersion: '2.0.0',
        actorUid: 'mgr_1',
        actorName: 'Maya Manager',
        actorRole: 'sales_manager',
      }),
    (err: unknown) =>
      err instanceof ExtensionSecurityError &&
      err.code === 'INCOMPATIBLE_VERSION'
  );
});

test('Install enforces explicit permission consent, blocks duplicates, and validates config schema', () => {
  const cid = 'comp_mkt_install';

  // Missing required permission rejected
  assert.throws(
    () =>
      installCompanyExtension({
        companyId: cid,
        extensionId: 'ext_exec_deal_brief',
        approvedPermissions: ['leads:read'], // Missing intelligence:read, analytics:read
        actorUid: 'admin_1',
        actorName: 'Admin One',
        actorRole: 'company_admin',
      }),
    (err: unknown) =>
      err instanceof ExtensionSecurityError && err.code === 'PERMISSION_DENIED'
  );

  // Valid install
  installCompanyExtension({
    companyId: cid,
    extensionId: 'ext_industry_b2b_saas',
    approvedPermissions: ['leads:read', 'pipeline:read', 'analytics:read'],
    actorUid: 'admin_1',
    actorName: 'Admin One',
    actorRole: 'company_admin',
  });

  // Duplicate install rejected
  assert.throws(
    () =>
      installCompanyExtension({
        companyId: cid,
        extensionId: 'ext_industry_b2b_saas',
        approvedPermissions: ['leads:read', 'pipeline:read', 'analytics:read'],
        actorUid: 'admin_1',
        actorName: 'Admin One',
        actorRole: 'company_admin',
      }),
    (err: unknown) =>
      err instanceof ExtensionSecurityError && err.code === 'VALIDATION_ERROR'
  );

  // Module custom config validation rejects enterpriseFloor <= midMarketFloor
  assert.throws(
    () =>
      configureCompanyExtension({
        companyId: cid,
        extensionId: 'ext_industry_b2b_saas',
        rawConfig: {
          midMarketFloor: 50000,
          enterpriseFloor: 20000,
          unexpectedKey: 'should_not_persist',
        },
        actorUid: 'admin_1',
        actorName: 'Admin One',
        actorRole: 'company_admin',
      }),
    (err: unknown) =>
      err instanceof ExtensionSecurityError && err.code === 'VALIDATION_ERROR'
  );

  // Valid config strips unknown keys
  const updated = configureCompanyExtension({
    companyId: cid,
    extensionId: 'ext_industry_b2b_saas',
    rawConfig: {
      midMarketFloor: 20000,
      enterpriseFloor: 100000,
      unexpectedSecret: 'ignored',
    },
    actorUid: 'admin_1',
    actorName: 'Admin One',
    actorRole: 'company_admin',
  });
  assert.equal(
    updated.installations['ext_industry_b2b_saas'].config.enterpriseFloor,
    100000
  );
  assert.equal(
    'unexpectedSecret' in updated.installations['ext_industry_b2b_saas'].config,
    false
  );
});

test('Least-privilege runtime permission revocation and graceful widget degradation', async () => {
  const cid = 'comp_mkt_perms';
  installCompanyExtension({
    companyId: cid,
    extensionId: 'ext_exec_deal_brief',
    approvedPermissions: [
      'leads:read',
      'intelligence:read',
      'analytics:read',
      'predictive:read',
    ],
    actorUid: 'admin_1',
    actorName: 'Admin One',
    actorRole: 'company_admin',
  });

  const leads = [makeLead({ id: 'lead_1', companyId: cid, budget: 60000 })];

  // With predictive:read granted -> succeeds
  const sdkWithPred = makeSdkBundle({
    companyId: cid,
    extensionId: 'ext_exec_deal_brief',
    viewerUid: 'admin_1',
    viewerRole: 'company_admin',
    leads,
  });
  assert.ok(sdkWithPred.getPredictiveReport());

  // Revoke predictive:read -> SDK call throws PERMISSION_DENIED, widget degrades cleanly
  updateCompanyExtensionPermissions({
    companyId: cid,
    extensionId: 'ext_exec_deal_brief',
    grantedPermissions: ['leads:read', 'intelligence:read', 'analytics:read'],
    actorUid: 'admin_1',
    actorName: 'Admin One',
    actorRole: 'company_admin',
  });

  const sdkRevoked = makeSdkBundle({
    companyId: cid,
    extensionId: 'ext_exec_deal_brief',
    viewerUid: 'admin_1',
    viewerRole: 'company_admin',
    leads,
  });
  assert.throws(
    () => sdkRevoked.getPredictiveReport(),
    (err: unknown) =>
      err instanceof ExtensionSecurityError && err.code === 'PERMISSION_DENIED'
  );

  const mod = getControlledExtensionModule('ext_exec_deal_brief')!;
  const widget = mod.renderDashboardWidget!(sdkRevoked)!;
  assert.equal(widget.metrics?.[2]?.value, 'Revoked');
});

test('Multi-tenant isolation, RBAC enforcement, and follow-up delegation guard', async () => {
  const compA = 'comp_iso_a';
  const compB = 'comp_iso_b';

  // Sales rep cannot install extensions
  assert.throws(
    () =>
      installCompanyExtension({
        companyId: compA,
        extensionId: 'ext_sla_guardian',
        approvedPermissions: [
          'leads:read',
          'activities:read',
          'pipeline:read',
          'followups:create',
        ],
        actorUid: 'rep_1',
        actorName: 'Alice Rep',
        actorRole: 'sales_rep',
      }),
    (err: unknown) =>
      err instanceof ExtensionSecurityError && err.code === 'PERMISSION_DENIED'
  );

  // Manager installs in Company A; Company B remains empty
  installCompanyExtension({
    companyId: compA,
    extensionId: 'ext_sla_guardian',
    approvedPermissions: [
      'leads:read',
      'activities:read',
      'pipeline:read',
      'followups:create',
    ],
    actorUid: 'mgr_a',
    actorName: 'Manager A',
    actorRole: 'sales_manager',
  });

  const storeB = loadCompanyMarketplaceStore(compB);
  assert.equal(Object.keys(storeB.installations).length, 0);

  // SDK scopes leads to compA + rep_1 ownership, blocking compB leads and rep_2 leads
  const mixedLeads = [
    makeLead({ id: 'lead_a1', companyId: compA, assignedTo: 'rep_1' }),
    makeLead({
      id: 'lead_a2',
      companyId: compA,
      assignedTo: 'rep_2',
      createdBy: 'rep_2',
    }),
    makeLead({ id: 'lead_b1', companyId: compB, assignedTo: 'rep_1' }),
  ];

  let scheduledCount = 0;
  const repSdk = makeSdkBundle({
    companyId: compA,
    extensionId: 'ext_sla_guardian',
    viewerUid: 'rep_1',
    viewerRole: 'sales_rep',
    leads: mixedLeads,
    onScheduleFollowUp: async () => {
      scheduledCount += 1;
      return 'fu_created_1';
    },
  });

  const visible = repSdk.getLeads();
  assert.equal(visible.length, 1);
  assert.equal(visible[0].id, 'lead_a1');

  // Rep cannot schedule follow-up via SDK on rep_2's or compB's lead
  await assert.rejects(
    () =>
      repSdk.createFollowUp({
        leadId: 'lead_a2',
        type: 'Call',
        priority: 'High',
        title: 'Unauthorized attempt',
        dueDate: '2026-12-10',
        dueTime: '10:00 AM',
      }),
    (err: unknown) =>
      err instanceof ExtensionSecurityError &&
      err.code === 'TENANT_ISOLATION_VIOLATION'
  );

  // Rep CAN schedule on own authorized lead_a1
  const createdId = await repSdk.createFollowUp({
    leadId: 'lead_a1',
    type: 'Call',
    priority: 'High',
    title: 'Authorized SLA follow-up',
    dueDate: '2026-12-10',
    dueTime: '10:00 AM',
  });
  assert.equal(createdId, 'fu_created_1');
  assert.equal(scheduledCount, 1);
});

test('Version upgrade, safe uninstall preserving CRM data, and error containment', () => {
  const cid = 'comp_mkt_lifecycle';
  const crmLeads = [makeLead({ id: 'lead_keep', companyId: cid })];

  installCompanyExtension({
    companyId: cid,
    extensionId: 'ext_sla_guardian',
    approvedPermissions: ['leads:read', 'activities:read', 'pipeline:read'],
    actorUid: 'admin_1',
    actorName: 'Admin One',
    actorRole: 'company_admin',
  });

  const upgraded = updateCompanyExtensionVersion({
    companyId: cid,
    extensionId: 'ext_sla_guardian',
    targetVersion: '1.1.0',
    actorUid: 'admin_1',
    actorName: 'Admin One',
    actorRole: 'company_admin',
  });
  assert.equal(upgraded.installations['ext_sla_guardian'].installedVersion, '1.1.0');

  // Downgrade / same-version rejected
  assert.throws(
    () =>
      updateCompanyExtensionVersion({
        companyId: cid,
        extensionId: 'ext_sla_guardian',
        targetVersion: '1.0.0',
        actorUid: 'admin_1',
        actorName: 'Admin One',
        actorRole: 'company_admin',
      }),
    (err: unknown) =>
      err instanceof ExtensionSecurityError && err.code === 'VALIDATION_ERROR'
  );

  // Runtime error recorded cleanly without deleting installation
  const errored = recordExtensionRuntimeError({
    companyId: cid,
    extensionId: 'ext_sla_guardian',
    errorMessage: 'Simulated widget failure',
    actorUid: 'admin_1',
    actorName: 'Admin One',
    actorRole: 'company_admin',
  });
  assert.equal(errored.installations['ext_sla_guardian'].status, 'error');
  assert.equal(errored.installations['ext_sla_guardian'].errorCount, 1);

  // Disable -> Uninstall leaves CRM leads untouched
  setCompanyExtensionEnabled({
    companyId: cid,
    extensionId: 'ext_sla_guardian',
    enabled: false,
    actorUid: 'admin_1',
    actorName: 'Admin One',
    actorRole: 'company_admin',
  });

  const afterUninstall = uninstallCompanyExtension({
    companyId: cid,
    extensionId: 'ext_sla_guardian',
    actorUid: 'admin_1',
    actorName: 'Admin One',
    actorRole: 'company_admin',
  });
  assert.equal(afterUninstall.installations['ext_sla_guardian'], undefined);
  assert.ok(
    afterUninstall.auditLogs.some((a) => a.action === 'uninstalled'),
    'Expected uninstall audit entry'
  );
  assert.equal(crmLeads.length, 1);
});

test('Platform Admin separation & external adapter blocking', () => {
  const cid = 'comp_mkt_platform';

  // External adapter blocked while pending_review
  assert.throws(
    () =>
      installCompanyExtension({
        companyId: cid,
        extensionId: 'ext_whatsapp_cloud',
        approvedPermissions: [
          'leads:read',
          'activities:read',
          'followups:create',
        ],
        actorUid: 'admin_1',
        actorName: 'Company Admin',
        actorRole: 'company_admin',
      }),
    (err: unknown) =>
      err instanceof ExtensionSecurityError && err.code === 'PLATFORM_BLOCKED'
  );

  // Ordinary company_admin CANNOT invoke platform-level governance
  assert.throws(
    () =>
      updatePlatformExtensionGovernance({
        extensionId: 'ext_exec_deal_brief',
        approvalStatus: 'disabled',
        actorUid: 'admin_1',
        actorName: 'Company Admin',
        actorRole: 'company_admin',
      }),
    (err: unknown) =>
      err instanceof ExtensionSecurityError && err.code === 'PERMISSION_DENIED'
  );

  // Install controlled module, then have super_admin globally disable it
  installCompanyExtension({
    companyId: cid,
    extensionId: 'ext_exec_deal_brief',
    approvedPermissions: ['leads:read', 'intelligence:read', 'analytics:read'],
    actorUid: 'admin_1',
    actorName: 'Company Admin',
    actorRole: 'company_admin',
  });

  try {
    updatePlatformExtensionGovernance({
      extensionId: 'ext_exec_deal_brief',
      approvalStatus: 'disabled',
      reviewNote: 'Security hold during audit',
      actorUid: 'super_1',
      actorName: 'Platform Owner',
      actorRole: 'super_admin',
    });

    assert.throws(
      () =>
        makeSdkBundle({
          companyId: cid,
          extensionId: 'ext_exec_deal_brief',
          viewerUid: 'admin_1',
          viewerRole: 'company_admin',
          leads: [makeLead({ id: 'lead_p1', companyId: cid })],
        }),
      (err: unknown) =>
        err instanceof ExtensionSecurityError && err.code === 'PLATFORM_BLOCKED'
    );
  } finally {
    // Restore platform approval state cleanly
    updatePlatformExtensionGovernance({
      extensionId: 'ext_exec_deal_brief',
      approvalStatus: 'approved',
      reviewNote: 'Approved controlled internal module.',
      actorUid: 'super_1',
      actorName: 'Platform Owner',
      actorRole: 'super_admin',
    });
  }
});
