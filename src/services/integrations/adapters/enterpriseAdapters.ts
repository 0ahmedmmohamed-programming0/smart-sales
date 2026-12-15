import { INTEGRATION_API_VERSION, IntegrationError } from '../../../types/integrations.ts';
import type {
  FieldMappingRule,
  IntegrationProviderDefinition,
  IntegrationSyncSettings,
  WebhookEventEnvelope,
} from '../../../types/integrations.ts';
import type {
  AdapterFetchContext,
  AdapterFetchResult,
  IntegrationProviderAdapter,
} from '../adapterInterface.ts';
import { inferTargetFieldFromHeader } from '../dataMappingEngine.ts';

function buildStandardMappings(
  definition: IntegrationProviderDefinition
): FieldMappingRule[] {
  return definition.defaultExternalFields.map((field, index) => {
    const targetField = inferTargetFieldFromHeader(field.label || field.name);
    return {
      id: `${definition.id}_map_${index}`,
      sourceField: field.name,
      sourceType: field.valueType,
      targetField,
      required: Boolean(field.required),
    };
  });
}

class PreparedBackendProviderAdapter implements IntegrationProviderAdapter {
  readonly definition: IntegrationProviderDefinition;

  constructor(definition: IntegrationProviderDefinition) {
    this.definition = definition;
  }

  validateConfig(_syncSettings: IntegrationSyncSettings): {
    valid: boolean;
    message?: string;
  } {
    return {
      valid: false,
      message: `${this.definition.name} requires server-side OAuth token exchange (${this.definition.backendRequirements.requiredEnvVars.join(', ')}) before live API calls can execute.`,
    };
  }

  buildDefaultMappings(): FieldMappingRule[] {
    return buildStandardMappings(this.definition);
  }

  async fetchExternalRecords(
    _ctx: AdapterFetchContext
  ): Promise<AdapterFetchResult> {
    throw new IntegrationError({
      code: 'BACKEND_REQUIRED',
      providerId: this.definition.id,
      retryable: false,
      message: `${this.definition.name} is prepared at the adapter contract level, but live connection is unavailable in this frontend-only SPA because OAuth 2.0 client secrets (${this.definition.backendRequirements.requiredEnvVars.join(', ')}) require a secure backend server.`,
    });
  }

  async handleWebhookEvent(
    envelope: WebhookEventEnvelope
  ): Promise<{ accepted: boolean; reason: string }> {
    return {
      accepted: false,
      reason: `Webhook handler prepared (${envelope.apiVersion}) for ${this.definition.name}; requires backend signature verification (${this.definition.capabilities.webhookSignatureHeader || 'HMAC'}).`,
    };
  }
}

export const PREPARED_ENTERPRISE_DEFINITIONS: IntegrationProviderDefinition[] = [
  {
    id: 'salesforce',
    name: 'Salesforce CRM',
    vendor: 'Salesforce',
    category: 'crm',
    description:
      'Enterprise CRM adapter prepared for Lead/Opportunity ingestion, SOQL incremental cursors, and Salesforce Connected App OAuth 2.0.',
    authMethod: 'oauth2_authorization_code_backend',
    authLabel: 'OAuth 2.0 Authorization Code (Backend Proxy Required)',
    requiredScopes: ['api', 'refresh_token', 'offline_access'],
    isLiveInCurrentRuntime: false,
    capabilities: {
      supportsRead: true,
      supportsWrite: true,
      supportsIncrementalSync: true,
      supportsWebhooks: true,
      supportsBidirectional: true,
      supportedSyncDirections: ['one_way_import', 'one_way_export', 'bidirectional'],
      apiVersion: `${INTEGRATION_API_VERSION} (Salesforce REST v61.0)`,
      webhookSignatureHeader: 'X-Salesforce-Signature',
    },
    backendRequirements: {
      requiresBackendOAuthProxy: true,
      requiredEnvVars: ['SALESFORCE_CLIENT_ID', 'SALESFORCE_CLIENT_SECRET', 'SALESFORCE_CALLBACK_URL'],
      requiresWebhookEndpoint: true,
      requiresScheduledWorker: true,
      oauthAuthorizeEndpoint: 'https://login.salesforce.com/services/oauth2/authorize',
      summary:
        'Requires backend OAuth 2.0 token exchange, encrypted refresh token storage, and Salesforce Connected App registration.',
    },
    defaultExternalFields: [
      { name: 'Id', label: 'External ID', valueType: 'identifier', required: true },
      { name: 'Name', label: 'Lead Name', valueType: 'string', required: true },
      { name: 'Email', label: 'Email', valueType: 'email', required: true },
      { name: 'Phone', label: 'Phone', valueType: 'phone' },
      { name: 'Company', label: 'Company', valueType: 'string' },
      { name: 'Title', label: 'Job Title', valueType: 'string' },
      { name: 'Status', label: 'Lead Status', valueType: 'enum_status' },
      { name: 'LeadSource', label: 'Lead Source', valueType: 'enum_source' },
      { name: 'AnnualRevenue', label: 'Budget', valueType: 'currency_number' },
      { name: 'LastModifiedDate', label: 'Updated At', valueType: 'datetime' },
    ],
    resourcePromptLabel: 'Salesforce Instance URL',
    resourcePlaceholder: 'https://your-org.my.salesforce.com',
  },
  {
    id: 'hubspot',
    name: 'HubSpot CRM',
    vendor: 'HubSpot',
    category: 'crm',
    description:
      'CRM adapter prepared for HubSpot Contacts & Deals v3 APIs, lifecycle stage normalization, and signed HubSpot webhook ingestion.',
    authMethod: 'oauth2_authorization_code_backend',
    authLabel: 'OAuth 2.0 Authorization Code (Backend Proxy Required)',
    requiredScopes: ['crm.objects.contacts.read', 'crm.objects.deals.read'],
    isLiveInCurrentRuntime: false,
    capabilities: {
      supportsRead: true,
      supportsWrite: true,
      supportsIncrementalSync: true,
      supportsWebhooks: true,
      supportsBidirectional: true,
      supportedSyncDirections: ['one_way_import', 'one_way_export', 'bidirectional'],
      apiVersion: `${INTEGRATION_API_VERSION} (HubSpot CRM v3)`,
      webhookSignatureHeader: 'X-HubSpot-Signature-v3',
    },
    backendRequirements: {
      requiresBackendOAuthProxy: true,
      requiredEnvVars: ['HUBSPOT_CLIENT_ID', 'HUBSPOT_CLIENT_SECRET'],
      requiresWebhookEndpoint: true,
      requiresScheduledWorker: true,
      oauthAuthorizeEndpoint: 'https://app.hubspot.com/oauth/authorize',
      summary:
        'Requires backend OAuth token exchange, HubSpot developer app credentials, and v3 HMAC webhook signature validation.',
    },
    defaultExternalFields: [
      { name: 'hs_object_id', label: 'External ID', valueType: 'identifier', required: true },
      { name: 'firstname_lastname', label: 'Full Name', valueType: 'string', required: true },
      { name: 'email', label: 'Email', valueType: 'email', required: true },
      { name: 'phone', label: 'Phone', valueType: 'phone' },
      { name: 'company', label: 'Company', valueType: 'string' },
      { name: 'jobtitle', label: 'Job Title', valueType: 'string' },
      { name: 'hs_lead_status', label: 'Lead Status', valueType: 'enum_status' },
      { name: 'hs_analytics_source', label: 'Lead Source', valueType: 'enum_source' },
      { name: 'amount', label: 'Budget', valueType: 'currency_number' },
      { name: 'hs_lastmodifieddate', label: 'Updated At', valueType: 'datetime' },
    ],
    resourcePromptLabel: 'HubSpot Portal ID',
    resourcePlaceholder: '12345678',
  },
  {
    id: 'zoho_crm',
    name: 'Zoho CRM',
    vendor: 'Zoho',
    category: 'crm',
    description:
      'Multi-region Zoho CRM v6 adapter prepared for Leads module field mapping and incremental modified-since polling.',
    authMethod: 'oauth2_authorization_code_backend',
    authLabel: 'OAuth 2.0 Authorization Code (Backend Proxy Required)',
    requiredScopes: ['ZohoCRM.modules.leads.READ', 'ZohoCRM.settings.fields.READ'],
    isLiveInCurrentRuntime: false,
    capabilities: {
      supportsRead: true,
      supportsWrite: true,
      supportsIncrementalSync: true,
      supportsWebhooks: true,
      supportsBidirectional: true,
      supportedSyncDirections: ['one_way_import', 'one_way_export', 'bidirectional'],
      apiVersion: `${INTEGRATION_API_VERSION} (Zoho CRM v6)`,
      webhookSignatureHeader: 'X-Zoho-Webhook-Token',
    },
    backendRequirements: {
      requiresBackendOAuthProxy: true,
      requiredEnvVars: ['ZOHO_CLIENT_ID', 'ZOHO_CLIENT_SECRET', 'ZOHO_ACCOUNTS_DOMAIN'],
      requiresWebhookEndpoint: true,
      requiresScheduledWorker: true,
      oauthAuthorizeEndpoint: 'https://accounts.zoho.com/oauth/v2/auth',
      summary:
        'Requires Zoho API Console client credentials and region-aware backend token exchange.',
    },
    defaultExternalFields: [
      { name: 'id', label: 'External ID', valueType: 'identifier', required: true },
      { name: 'Full_Name', label: 'Full Name', valueType: 'string', required: true },
      { name: 'Email', label: 'Email', valueType: 'email', required: true },
      { name: 'Phone', label: 'Phone', valueType: 'phone' },
      { name: 'Company', label: 'Company', valueType: 'string' },
      { name: 'Designation', label: 'Job Title', valueType: 'string' },
      { name: 'Lead_Status', label: 'Lead Status', valueType: 'enum_status' },
      { name: 'Lead_Source', label: 'Lead Source', valueType: 'enum_source' },
      { name: 'Modified_Time', label: 'Updated At', valueType: 'datetime' },
    ],
    resourcePromptLabel: 'Zoho Data Center Domain',
    resourcePlaceholder: 'https://www.zohoapis.com',
  },
  {
    id: 'pipedrive',
    name: 'Pipedrive',
    vendor: 'Pipedrive',
    category: 'crm',
    description:
      'Pipedrive REST v1 adapter prepared for Deals, Persons, and Pipeline Stage mapping with webhook push events.',
    authMethod: 'oauth2_authorization_code_backend',
    authLabel: 'OAuth 2.0 Authorization Code (Backend Proxy Required)',
    requiredScopes: ['deals:read', 'contacts:read'],
    isLiveInCurrentRuntime: false,
    capabilities: {
      supportsRead: true,
      supportsWrite: true,
      supportsIncrementalSync: true,
      supportsWebhooks: true,
      supportsBidirectional: true,
      supportedSyncDirections: ['one_way_import', 'one_way_export', 'bidirectional'],
      apiVersion: `${INTEGRATION_API_VERSION} (Pipedrive v1)`,
      webhookSignatureHeader: 'X-Pipedrive-Signature',
    },
    backendRequirements: {
      requiresBackendOAuthProxy: true,
      requiredEnvVars: ['PIPEDRIVE_CLIENT_ID', 'PIPEDRIVE_CLIENT_SECRET'],
      requiresWebhookEndpoint: true,
      requiresScheduledWorker: true,
      oauthAuthorizeEndpoint: 'https://oauth.pipedrive.com/oauth/authorize',
      summary:
        'Requires Pipedrive Marketplace OAuth credentials and backend token refresh.',
    },
    defaultExternalFields: [
      { name: 'id', label: 'External ID', valueType: 'identifier', required: true },
      { name: 'person_name', label: 'Full Name', valueType: 'string', required: true },
      { name: 'email', label: 'Email', valueType: 'email', required: true },
      { name: 'phone', label: 'Phone', valueType: 'phone' },
      { name: 'org_name', label: 'Company', valueType: 'string' },
      { name: 'stage_name', label: 'Pipeline Stage', valueType: 'enum_status' },
      { name: 'value', label: 'Budget', valueType: 'currency_number' },
      { name: 'update_time', label: 'Updated At', valueType: 'datetime' },
    ],
    resourcePromptLabel: 'Pipedrive Company Domain',
    resourcePlaceholder: 'your-team.pipedrive.com',
  },
  {
    id: 'microsoft_dynamics_365',
    name: 'Microsoft Dynamics 365',
    vendor: 'Microsoft',
    category: 'crm',
    description:
      'Dataverse Web API v9.2 adapter prepared for Dynamics 365 Sales Leads/Opportunities via Microsoft Entra ID OAuth 2.0.',
    authMethod: 'oauth2_authorization_code_backend',
    authLabel: 'Microsoft Entra ID OAuth 2.0 (Backend Proxy Required)',
    requiredScopes: ['https://org.crm.dynamics.com/user_impersonation', 'offline_access'],
    isLiveInCurrentRuntime: false,
    capabilities: {
      supportsRead: true,
      supportsWrite: true,
      supportsIncrementalSync: true,
      supportsWebhooks: true,
      supportsBidirectional: true,
      supportedSyncDirections: ['one_way_import', 'one_way_export', 'bidirectional'],
      apiVersion: `${INTEGRATION_API_VERSION} (Dataverse v9.2)`,
      webhookSignatureHeader: 'X-MS-Dynamics-Signature',
    },
    backendRequirements: {
      requiresBackendOAuthProxy: true,
      requiredEnvVars: ['AZURE_TENANT_ID', 'DYNAMICS_CLIENT_ID', 'DYNAMICS_CLIENT_SECRET'],
      requiresWebhookEndpoint: true,
      requiresScheduledWorker: true,
      oauthAuthorizeEndpoint: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
      summary:
        'Requires Microsoft Entra ID app registration, admin tenant consent, and backend Dataverse token proxy.',
    },
    defaultExternalFields: [
      { name: 'leadid', label: 'External ID', valueType: 'identifier', required: true },
      { name: 'fullname', label: 'Full Name', valueType: 'string', required: true },
      { name: 'emailaddress1', label: 'Email', valueType: 'email', required: true },
      { name: 'telephone1', label: 'Phone', valueType: 'phone' },
      { name: 'companyname', label: 'Company', valueType: 'string' },
      { name: 'jobtitle', label: 'Job Title', valueType: 'string' },
      { name: 'statuscode', label: 'Status', valueType: 'enum_status' },
      { name: 'estimatedvalue', label: 'Budget', valueType: 'currency_number' },
      { name: 'modifiedon', label: 'Updated At', valueType: 'datetime' },
    ],
    resourcePromptLabel: 'Dataverse Environment URL',
    resourcePlaceholder: 'https://your-org.crm.dynamics.com',
  },
  {
    id: 'microsoft_excel_onedrive',
    name: 'Microsoft Excel / OneDrive',
    vendor: 'Microsoft',
    category: 'business_app',
    description:
      'Microsoft Graph v1.0 workbook adapter prepared for Excel tables stored in OneDrive/SharePoint via Entra ID OAuth.',
    authMethod: 'oauth2_authorization_code_backend',
    authLabel: 'Microsoft Graph OAuth 2.0 (Entra ID App Required)',
    requiredScopes: ['Files.Read', 'offline_access'],
    isLiveInCurrentRuntime: false,
    capabilities: {
      supportsRead: true,
      supportsWrite: false,
      supportsIncrementalSync: true,
      supportsWebhooks: false,
      supportsBidirectional: false,
      supportedSyncDirections: ['one_way_import'],
      apiVersion: `${INTEGRATION_API_VERSION} (Microsoft Graph v1.0)`,
    },
    backendRequirements: {
      requiresBackendOAuthProxy: true,
      requiredEnvVars: ['AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_TENANT_ID'],
      requiresWebhookEndpoint: false,
      requiresScheduledWorker: true,
      oauthAuthorizeEndpoint: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
      summary:
        'Requires Microsoft Entra ID client registration and authorized Graph Files.Read token handling.',
    },
    defaultExternalFields: [
      { name: 'Full Name', label: 'Full Name', valueType: 'string', required: true },
      { name: 'Email', label: 'Email', valueType: 'email', required: true },
      { name: 'Company', label: 'Company', valueType: 'string' },
      { name: 'Status', label: 'Status', valueType: 'enum_status' },
      { name: 'Budget', label: 'Budget', valueType: 'currency_number' },
    ],
    resourcePromptLabel: 'OneDrive Item ID',
    resourcePlaceholder: 'driveItem-id',
  },
  {
    id: 'slack',
    name: 'Slack',
    vendor: 'Slack',
    category: 'business_app',
    description:
      'Slack workspace alert and deal-room integration prepared for deal stage alerts and manager escalations.',
    authMethod: 'bot_oauth_backend',
    authLabel: 'Slack Bot OAuth 2.0 (Backend Secret Required)',
    requiredScopes: ['chat:write', 'channels:read'],
    isLiveInCurrentRuntime: false,
    capabilities: {
      supportsRead: false,
      supportsWrite: true,
      supportsIncrementalSync: false,
      supportsWebhooks: true,
      supportsBidirectional: false,
      supportedSyncDirections: ['one_way_export'],
      apiVersion: `${INTEGRATION_API_VERSION} (Slack Web API v2)`,
      webhookSignatureHeader: 'X-Slack-Signature',
    },
    backendRequirements: {
      requiresBackendOAuthProxy: true,
      requiredEnvVars: ['SLACK_CLIENT_ID', 'SLACK_CLIENT_SECRET', 'SLACK_SIGNING_SECRET'],
      requiresWebhookEndpoint: true,
      requiresScheduledWorker: false,
      oauthAuthorizeEndpoint: 'https://slack.com/oauth/v2/authorize',
      summary:
        'Requires server-side Slack Bot OAuth exchange and signing secret verification; never dispatch bot tokens from browser code.',
    },
    defaultExternalFields: [],
    resourcePromptLabel: 'Slack Channel ID',
    resourcePlaceholder: '#sales-alerts',
  },
  {
    id: 'microsoft_teams',
    name: 'Microsoft Teams',
    vendor: 'Microsoft',
    category: 'business_app',
    description:
      'Microsoft Teams channel notification adapter prepared for pipeline escalations and weekly executive briefs.',
    authMethod: 'bot_oauth_backend',
    authLabel: 'Microsoft Graph / Bot OAuth (Backend Secret Required)',
    requiredScopes: ['ChannelMessage.Send'],
    isLiveInCurrentRuntime: false,
    capabilities: {
      supportsRead: false,
      supportsWrite: true,
      supportsIncrementalSync: false,
      supportsWebhooks: true,
      supportsBidirectional: false,
      supportedSyncDirections: ['one_way_export'],
      apiVersion: `${INTEGRATION_API_VERSION} (Microsoft Graph v1.0)`,
    },
    backendRequirements: {
      requiresBackendOAuthProxy: true,
      requiredEnvVars: ['TEAMS_APP_ID', 'TEAMS_APP_SECRET'],
      requiresWebhookEndpoint: true,
      requiresScheduledWorker: false,
      oauthAuthorizeEndpoint: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
      summary:
        'Requires Entra ID tenant consent and server-side Graph notification dispatch.',
    },
    defaultExternalFields: [],
    resourcePromptLabel: 'Teams Channel Reference',
    resourcePlaceholder: 'Team / Channel Name',
  },
];

export const PREPARED_ENTERPRISE_ADAPTERS: IntegrationProviderAdapter[] =
  PREPARED_ENTERPRISE_DEFINITIONS.map(
    (def) => new PreparedBackendProviderAdapter(def)
  );
