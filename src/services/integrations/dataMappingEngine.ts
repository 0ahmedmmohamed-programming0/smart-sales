import {
  type LeadPriority,
  type LeadSource,
  type LeadStatus,
} from '../../types/crm.ts';
import {
  type ExternalNormalizedLead,
  type ExternalRawRecord,
  type FieldMappingRule,
  type FieldMappingValidationResult,
  type IntegrationProviderId,
  type MappingFieldValueType,
  type MappingValidationIssue,
  type SmartSalesTargetField,
} from '../../types/integrations.ts';

export const SMART_SALES_TARGET_FIELDS: Array<{
  field: SmartSalesTargetField;
  label: string;
  required: boolean;
  maxLength?: number;
  acceptedSourceTypes: MappingFieldValueType[];
}> = [
  {
    field: 'fullName',
    label: 'Full Name (fullName)',
    required: true,
    maxLength: 120,
    acceptedSourceTypes: ['string', 'identifier'],
  },
  {
    field: 'email',
    label: 'Email Address (email)',
    required: true,
    maxLength: 200,
    acceptedSourceTypes: ['email', 'string'],
  },
  {
    field: 'phone',
    label: 'Phone (phone)',
    required: false,
    maxLength: 40,
    acceptedSourceTypes: ['phone', 'string'],
  },
  {
    field: 'accountName',
    label: 'Company / Account (accountName)',
    required: false,
    maxLength: 120,
    acceptedSourceTypes: ['string'],
  },
  {
    field: 'roleTitle',
    label: 'Job Title (roleTitle)',
    required: false,
    maxLength: 100,
    acceptedSourceTypes: ['string'],
  },
  {
    field: 'status',
    label: 'Pipeline Stage (status)',
    required: false,
    acceptedSourceTypes: ['enum_status', 'string'],
  },
  {
    field: 'source',
    label: 'Lead Source (source)',
    required: false,
    acceptedSourceTypes: ['enum_source', 'string'],
  },
  {
    field: 'priority',
    label: 'Priority (priority)',
    required: false,
    acceptedSourceTypes: ['enum_priority', 'string'],
  },
  {
    field: 'budget',
    label: 'Estimated Budget (budget)',
    required: false,
    acceptedSourceTypes: ['currency_number', 'string'],
  },
  {
    field: 'interestedProduct',
    label: 'Interested Product (interestedProduct)',
    required: false,
    maxLength: 150,
    acceptedSourceTypes: ['string'],
  },
  {
    field: 'notes',
    label: 'Notes (notes)',
    required: false,
    maxLength: 4000,
    acceptedSourceTypes: ['string', 'enum_status', 'enum_source', 'datetime'],
  },
  {
    field: 'externalId',
    label: 'External Record ID (matching key)',
    required: false,
    maxLength: 128,
    acceptedSourceTypes: ['identifier', 'string'],
  },
  {
    field: 'externalUpdatedAt',
    label: 'External Last Modified (conflict check)',
    required: false,
    acceptedSourceTypes: ['datetime', 'string'],
  },
  {
    field: 'ignore',
    label: 'Do Not Import (Ignore)',
    required: false,
    acceptedSourceTypes: [
      'string',
      'email',
      'phone',
      'enum_status',
      'enum_source',
      'enum_priority',
      'currency_number',
      'datetime',
      'identifier',
    ],
  },
];

// Protected Firestore fields that cannot be directly overwritten by external mappings
export const PROTECTED_INTERNAL_FIELDS = new Set([
  'id',
  'companyId',
  'createdBy',
  'createdAt',
  'updatedAt',
]);

export function inferSourceFieldType(headerName: string): MappingFieldValueType {
  const h = headerName.trim().toLowerCase();
  if (h.includes('email') || h.includes('e-mail')) return 'email';
  if (h.includes('phone') || h.includes('mobile') || h.includes('tel')) return 'phone';
  if (h.includes('status') || h.includes('stage')) return 'enum_status';
  if (h.includes('source') || h.includes('channel')) return 'enum_source';
  if (h.includes('priority') || h.includes('urgency')) return 'enum_priority';
  if (h.includes('budget') || h.includes('amount') || h.includes('value') || h.includes('price')) {
    return 'currency_number';
  }
  if (h.includes('updated') || h.includes('modified') || h.includes('date') || h.includes('timestamp')) {
    return 'datetime';
  }
  if (h === 'id' || h.endsWith('_id') || h.includes('external id') || h.includes('record id')) {
    return 'identifier';
  }
  return 'string';
}

export function inferTargetFieldFromHeader(headerName: string): SmartSalesTargetField {
  const h = headerName.trim().toLowerCase();
  if (h === 'fullname' || h === 'full name' || h === 'name' || h === 'lead name' || h === 'contact name') {
    return 'fullName';
  }
  if (h === 'email' || h === 'email address' || h === 'e-mail' || h === 'work email') {
    return 'email';
  }
  if (h === 'phone' || h === 'phone number' || h === 'mobile' || h === 'telephone') {
    return 'phone';
  }
  if (h === 'company' || h === 'account' || h === 'account name' || h === 'organization' || h === 'accountname') {
    return 'accountName';
  }
  if (h === 'title' || h === 'job title' || h === 'role' || h === 'roletitle') {
    return 'roleTitle';
  }
  if (h === 'status' || h === 'lead status' || h === 'stage' || h === 'pipeline stage') {
    return 'status';
  }
  if (h === 'source' || h === 'lead source' || h === 'channel') {
    return 'source';
  }
  if (h === 'priority' || h === 'urgency') {
    return 'priority';
  }
  if (h === 'budget' || h === 'deal value' || h === 'amount' || h === 'estimated value') {
    return 'budget';
  }
  if (h === 'product' || h === 'interested product' || h === 'interestedproduct' || h === 'plan') {
    return 'interestedProduct';
  }
  if (h === 'notes' || h === 'description' || h === 'comments') {
    return 'notes';
  }
  if (h === 'id' || h === 'external id' || h === 'externalid' || h === 'record id') {
    return 'externalId';
  }
  if (h === 'updated at' || h === 'updatedat' || h === 'last modified' || h === 'modified at') {
    return 'externalUpdatedAt';
  }
  return 'ignore';
}

export function validateFieldMappings(
  rules: FieldMappingRule[]
): FieldMappingValidationResult {
  const issues: MappingValidationIssue[] = [];
  const assignedTargets = new Map<SmartSalesTargetField, string[]>();

  for (const rule of rules) {
    const cleanSource = rule.sourceField.trim();
    if (!cleanSource) {
      issues.push({
        field: rule.sourceField,
        targetField: rule.targetField,
        severity: 'error',
        code: 'empty_source_field',
        message: 'Mapping rule is missing an external source column/field name.',
      });
      continue;
    }

    if (PROTECTED_INTERNAL_FIELDS.has(rule.targetField as string)) {
      issues.push({
        field: cleanSource,
        targetField: rule.targetField,
        severity: 'error',
        code: 'unauthorized_field',
        message: `Target field "${rule.targetField}" is protected and cannot be written from external mappings.`,
      });
      continue;
    }

    if (rule.targetField === 'ignore') continue;

    const targetMeta = SMART_SALES_TARGET_FIELDS.find(
      (f) => f.field === rule.targetField
    );
    if (!targetMeta) {
      issues.push({
        field: cleanSource,
        targetField: rule.targetField,
        severity: 'error',
        code: 'unauthorized_field',
        message: `Unknown Smart Sales target field "${rule.targetField}".`,
      });
      continue;
    }

    if (!targetMeta.acceptedSourceTypes.includes(rule.sourceType)) {
      issues.push({
        field: cleanSource,
        targetField: rule.targetField,
        severity: 'error',
        code: 'incompatible_type',
        message: `Incompatible type: "${cleanSource}" (${rule.sourceType}) cannot map cleanly to ${targetMeta.label}.`,
      });
    }

    const list = assignedTargets.get(rule.targetField) ?? [];
    list.push(cleanSource);
    assignedTargets.set(rule.targetField, list);
  }

  for (const [target, sources] of assignedTargets.entries()) {
    if (sources.length > 1) {
      issues.push({
        field: sources.join(', '),
        targetField: target,
        severity: 'error',
        code: 'duplicate_target',
        message: `Multiple external fields (${sources.join(', ')}) map to Smart Sales field "${target}". Only one source column may map per target field.`,
      });
    }
  }

  if (!assignedTargets.has('fullName')) {
    issues.push({
      field: '',
      targetField: 'fullName',
      severity: 'error',
      code: 'missing_required_target',
      message: 'Required Smart Sales field "fullName" must be mapped.',
    });
  }

  if (!assignedTargets.has('email')) {
    issues.push({
      field: '',
      targetField: 'email',
      severity: 'error',
      code: 'missing_required_target',
      message: 'Required Smart Sales field "email" must be mapped.',
    });
  }

  return {
    valid: issues.every((i) => i.severity !== 'error'),
    issues,
  };
}

export function normalizeLeadStatus(
  raw: string | undefined,
  fallback: LeadStatus = 'New'
): { value: LeadStatus; warning?: string } {
  const clean = (raw ?? '').trim().toLowerCase();
  if (!clean) return { value: fallback };

  if (
    clean === 'new' ||
    clean.includes('not contacted') ||
    clean === 'open' ||
    clean === 'lead' ||
    clean === 'subscriber'
  ) {
    return { value: 'New' };
  }
  if (
    clean.includes('contact') ||
    clean.includes('working') ||
    clean.includes('attempt') ||
    clean.includes('follow')
  ) {
    return { value: 'Contacted' };
  }
  if (
    clean.includes('qualif') ||
    clean === 'mql' ||
    clean === 'sql' ||
    clean.includes('discovery') ||
    clean.includes('opportunity')
  ) {
    return { value: 'Qualified' };
  }
  if (
    clean.includes('negotiat') ||
    clean.includes('proposal') ||
    clean.includes('quote') ||
    clean.includes('contract') ||
    clean.includes('decision')
  ) {
    return { value: 'Negotiation' };
  }
  if (
    clean === 'won' ||
    clean.includes('closed won') ||
    clean.includes('converted') ||
    clean === 'customer'
  ) {
    return { value: 'Won' };
  }
  if (
    clean === 'lost' ||
    clean.includes('closed lost') ||
    clean.includes('disqualif') ||
    clean.includes('unqualif') ||
    clean.includes('junk')
  ) {
    return { value: 'Lost' };
  }

  return {
    value: fallback,
    warning: `Unrecognized external status "${raw}"; normalized to "${fallback}".`,
  };
}

export function normalizeLeadSource(
  raw: string | undefined,
  fallback: LeadSource = 'Inbound Web'
): { value: LeadSource; warning?: string } {
  const clean = (raw ?? '').trim().toLowerCase();
  if (!clean) return { value: fallback };

  if (
    clean.includes('web') ||
    clean.includes('inbound') ||
    clean.includes('organic') ||
    clean.includes('form') ||
    clean.includes('website')
  ) {
    return { value: 'Inbound Web' };
  }
  if (clean.includes('linkedin') || clean.includes('social')) {
    return { value: 'LinkedIn' };
  }
  if (clean.includes('partner') || clean.includes('referral') || clean.includes('word of mouth')) {
    return { value: 'Partner Referral' };
  }
  if (
    clean.includes('outbound') ||
    clean.includes('cold') ||
    clean.includes('list') ||
    clean.includes('import')
  ) {
    return { value: 'Outbound' };
  }
  if (clean.includes('trial') || clean.includes('signup') || clean.includes('freemium')) {
    return { value: 'Product Trial' };
  }

  return {
    value: fallback,
    warning: `External source "${raw}" normalized to "${fallback}".`,
  };
}

export function normalizeLeadPriority(
  raw: string | undefined,
  fallback: LeadPriority = 'Normal'
): { value: LeadPriority; warning?: string } {
  const clean = (raw ?? '').trim().toLowerCase();
  if (!clean) return { value: fallback };
  if (clean.includes('high') || clean.includes('urgent') || clean === 'p1' || clean === 'hot') {
    return { value: 'High' };
  }
  if (clean.includes('low') || clean === 'p3' || clean === 'cold') {
    return { value: 'Low' };
  }
  if (clean.includes('normal') || clean.includes('medium') || clean === 'p2' || clean === 'warm') {
    return { value: 'Normal' };
  }
  return {
    value: fallback,
    warning: `Unrecognized priority "${raw}"; defaulted to "${fallback}".`,
  };
}

export function normalizeBudget(raw: string | undefined): {
  value: number;
  warning?: string;
} {
  const clean = (raw ?? '').trim();
  if (!clean) return { value: 0 };

  const stripped = clean
    .replace(/[$€£,\s]/g, '')
    .replace(/^(usd|eur|gbp)/i, '');
  const parsed = Number(stripped);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return {
      value: 0,
      warning: `Could not parse currency amount "${raw}"; recorded budget as 0.`,
    };
  }
  return { value: Math.round(parsed * 100) / 100 };
}

export function normalizeExternalIsoDate(raw: string | undefined): {
  value: string | null;
  warning?: string;
} {
  const clean = (raw ?? '').trim();
  if (!clean) return { value: null };
  const parsed = new Date(clean);
  if (Number.isNaN(parsed.getTime())) {
    return {
      value: null,
      warning: `Unrecognized external timestamp "${raw}"; left empty.`,
    };
  }
  return { value: parsed.toISOString() };
}

function isValidEmailFormat(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function normalizeExternalRecord(params: {
  providerId: IntegrationProviderId;
  rawRecord: ExternalRawRecord;
  mappings: FieldMappingRule[];
  defaultStatus?: LeadStatus;
  defaultSource?: LeadSource;
}): ExternalNormalizedLead {
  const {
    providerId,
    rawRecord,
    mappings,
    defaultStatus = 'New',
    defaultSource = 'Inbound Web',
  } = params;

  const warnings: string[] = [];
  const validationErrors: string[] = [];

  const valueByTarget = new Map<SmartSalesTargetField, string>();
  for (const rule of mappings) {
    if (rule.targetField === 'ignore') continue;
    const rawVal = rawRecord.fields[rule.sourceField];
    if (rawVal !== undefined) {
      valueByTarget.set(rule.targetField, String(rawVal).trim());
    }
  }

  const resolvedExternalId =
    (valueByTarget.get('externalId') || rawRecord.externalId || '').trim().slice(0, 128);
  const fullName = (valueByTarget.get('fullName') ?? '').trim().slice(0, 120);
  const email = (valueByTarget.get('email') ?? '').trim().toLowerCase().slice(0, 200);
  const accountName = (valueByTarget.get('accountName') ?? '').trim().slice(0, 120);
  const roleTitle = (valueByTarget.get('roleTitle') ?? '').trim().slice(0, 100);
  const phone = (valueByTarget.get('phone') ?? '').trim().slice(0, 40);
  const interestedProduct = (valueByTarget.get('interestedProduct') ?? '').trim().slice(0, 150);
  const notes = (valueByTarget.get('notes') ?? '').trim().slice(0, 4000);

  if (!fullName) {
    validationErrors.push('Missing required Full Name.');
  }
  if (!email || email.length < 3 || !isValidEmailFormat(email)) {
    validationErrors.push('Missing or invalid Email Address.');
  }

  const statusRes = normalizeLeadStatus(valueByTarget.get('status'), defaultStatus);
  if (statusRes.warning) warnings.push(statusRes.warning);

  const sourceRes = normalizeLeadSource(valueByTarget.get('source'), defaultSource);
  if (sourceRes.warning) warnings.push(sourceRes.warning);

  const priorityRes = normalizeLeadPriority(valueByTarget.get('priority'), 'Normal');
  if (priorityRes.warning) warnings.push(priorityRes.warning);

  const budgetRes = normalizeBudget(valueByTarget.get('budget'));
  if (budgetRes.warning) warnings.push(budgetRes.warning);

  const dateRes = normalizeExternalIsoDate(
    valueByTarget.get('externalUpdatedAt') ?? rawRecord.updatedAt ?? undefined
  );
  if (dateRes.warning) warnings.push(dateRes.warning);

  return {
    externalId: resolvedExternalId,
    providerId,
    externalUpdatedAt: dateRes.value,
    fullName,
    accountName,
    roleTitle,
    phone,
    email,
    source: sourceRes.value,
    status: statusRes.value,
    notes,
    interestedProduct,
    budget: budgetRes.value,
    priority: priorityRes.value,
    warnings,
    validationErrors,
    rawFields: { ...rawRecord.fields },
  };
}
