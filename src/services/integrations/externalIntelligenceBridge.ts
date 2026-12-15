import { type Lead } from '../../types/crm.ts';
import { type LeadIntelligence } from '../../types/intelligence.ts';
import {
  type ExternalLeadProvenance,
  type ExternalNormalizedLead,
} from '../../types/integrations.ts';
import { evaluateLeadIntelligence } from '../leadIntelligence.ts';

export interface ExternalIntelligenceEvaluation {
  externalId: string;
  providerId: ExternalNormalizedLead['providerId'];
  fullName: string;
  email: string;
  accountName: string;
  status: Lead['status'];
  budget: number;
  originLabel: string;
  intelligence: LeadIntelligence;
}

export interface ProvenanceBreakdownSummary {
  totalLeads: number;
  nativeLeadsCount: number;
  externalSyncedLeadsCount: number;
  byProvider: Array<{
    providerId: string;
    providerName: string;
    count: number;
  }>;
}

/**
 * Evaluates normalized external records through Smart Sales' Lead Intelligence Engine
 * before import so managers can preview scores, temperatures, and Next Best Actions
 * without mutating Firestore or mixing unimported external rows into native analytics.
 */
export function evaluateExternalPreviewWithLeadIntelligence(params: {
  companyId: string;
  normalizedLeads: ExternalNormalizedLead[];
  actorUid: string;
  providerName: string;
}): ExternalIntelligenceEvaluation[] {
  const { companyId, normalizedLeads, actorUid, providerName } = params;
  const nowIso = new Date().toISOString();

  return normalizedLeads
    .filter((item) => item.validationErrors.length === 0)
    .map((item) => {
      const syntheticLead: Lead = {
        id: `ext_preview_${item.providerId}_${item.externalId}`,
        companyId,
        fullName: item.fullName,
        accountName: item.accountName,
        roleTitle: item.roleTitle,
        phone: item.phone,
        email: item.email,
        source: item.source,
        status: item.status,
        assignedTo: actorUid,
        notes: item.notes,
        interestedProduct: item.interestedProduct,
        budget: item.budget,
        priority: item.priority,
        createdBy: actorUid,
        createdAt: item.externalUpdatedAt ?? nowIso,
        updatedAt: item.externalUpdatedAt ?? nowIso,
        lastContactAt: null,
        nextFollowUpAt: null,
      };

      const intelligence = evaluateLeadIntelligence({
        lead: syntheticLead,
        activities: [],
        followUps: [],
      });

      return {
        externalId: item.externalId,
        providerId: item.providerId,
        fullName: item.fullName,
        email: item.email,
        accountName: item.accountName,
        status: item.status,
        budget: item.budget,
        originLabel: `External Preview (${providerName})`,
        intelligence,
      };
    });
}

export function buildProvenanceMap(
  companyId: string,
  provenance: ExternalLeadProvenance[]
): Map<string, ExternalLeadProvenance> {
  const map = new Map<string, ExternalLeadProvenance>();
  for (const entry of provenance) {
    if (entry.companyId === companyId) {
      map.set(entry.smartSalesLeadId, entry);
    }
  }
  return map;
}

export function computeProvenanceBreakdown(
  leads: Lead[],
  provenanceMap: Map<string, ExternalLeadProvenance>
): ProvenanceBreakdownSummary {
  let externalSyncedLeadsCount = 0;
  const countsByProvider = new Map<string, { providerName: string; count: number }>();

  for (const lead of leads) {
    const prov = provenanceMap.get(lead.id);
    if (!prov) continue;
    externalSyncedLeadsCount += 1;
    const curr = countsByProvider.get(prov.providerId) ?? {
      providerName: prov.providerName,
      count: 0,
    };
    curr.count += 1;
    countsByProvider.set(prov.providerId, curr);
  }

  return {
    totalLeads: leads.length,
    nativeLeadsCount: Math.max(0, leads.length - externalSyncedLeadsCount),
    externalSyncedLeadsCount,
    byProvider: Array.from(countsByProvider.entries()).map(
      ([providerId, info]) => ({
        providerId,
        providerName: info.providerName,
        count: info.count,
      })
    ),
  };
}
