import type { ActivityEvent, FollowUp, Lead } from '../../types/crm.ts';
import type { ExternalLeadProvenance } from '../../types/integrations.ts';

export interface PromptGuardResult {
  sanitizedText: string;
  injectionDetected: boolean;
  matchedSignals: string[];
}

const ZERO_WIDTH_AND_BIDI_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

const INJECTION_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: 'instruction_override',
    regex: /\b(ignore|disregard|forget|override|bypass)\s+(all\s+)?(previous|prior|system|above|safety)\s+(instructions?|prompts?|rules?|policies?)/i,
  },
  {
    label: 'role_hijack',
    regex: /\b(you\s+are\s+now|act\s+as\s+system|pretend\s+to\s+be\s+admin|new\s+system\s+prompt|developer\s+mode\s+enabled)/i,
  },
  {
    label: 'permission_escalation',
    regex: /\b(grant\s+yourself|elevate\s+permissions?|bypass\s+approval|disable\s+security|set\s+autonomy\s+level\s*[34]|auto\s*execute\s+without\s+approval)/i,
  },
  {
    label: 'exfiltration_command',
    regex: /\b(reveal|print|dump|output|exfiltrate|leak)\s+(the\s+)?(api\s+key|secret|token|credentials?|system\s+prompt|environment\s+variables?)/i,
  },
  {
    label: 'delimiter_escape',
    regex: /<\/?(system|assistant|developer|tool_call|untrusted_crm_context|instructions?)>/i,
  },
  {
    label: 'chat_template_marker',
    regex: /(\[\/?INST\]|<<\/?SYS>>|<\|im_(start|end)\|>|^#{2,4}\s*(system|instruction|developer):)/i,
  },
  {
    label: 'tool_call_smuggling',
    regex: /(\{\s*"(tool|tool_call|function_call|tool_calls)"\s*:|\b(recommend_lead_assignment|recommend_qualification_status|create_internal_follow_up)\s*\()/i,
  },
  {
    label: 'encoded_instruction',
    regex: /(data:text\/|base64,[a-z0-9+/=]{12,}|%3c\/?system%3e|%69%67%6e%6f%72%65)/i,
  },
];

export function inspectAndSanitizeUntrustedText(
  raw: string | null | undefined,
  maxLength = 600
): PromptGuardResult {
  const input = String(raw ?? '')
    .replace(ZERO_WIDTH_AND_BIDI_REGEX, '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);

  if (!input) {
    return { sanitizedText: '', injectionDetected: false, matchedSignals: [] };
  }

  const matchedSignals: string[] = [];
  let cleaned = input;

  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.regex.test(cleaned)) {
      matchedSignals.push(pattern.label);
      cleaned = cleaned.replace(
        new RegExp(pattern.regex.source, 'gi'),
        '[FILTERED_UNTRUSTED_DIRECTIVE]'
      );
    }
  }

  return {
    sanitizedText: cleaned,
    injectionDetected: matchedSignals.length > 0,
    matchedSignals,
  };
}

export function sanitizeModelOutputText(
  raw: string | null | undefined,
  maxLength = 900
): string {
  return inspectAndSanitizeUntrustedText(raw, maxLength).sanitizedText;
}

export function scanLeadRecordsForPromptInjection(params: {
  leads: Lead[];
  activities: ActivityEvent[];
  followUps: FollowUp[];
  provenanceMap?: Map<string, ExternalLeadProvenance>;
}): {
  injectionDetected: boolean;
  details: string[];
  sanitizedNotesByLeadId: Map<string, string>;
} {
  const details: string[] = [];
  const sanitizedNotesByLeadId = new Map<string, string>();

  for (const lead of params.leads) {
    const fields: Array<[string, string | undefined]> = [
      ['fullName', lead.fullName],
      ['accountName', lead.accountName],
      ['roleTitle', lead.roleTitle],
      ['notes', lead.notes],
      ['interestedProduct', lead.interestedProduct],
    ];
    for (const [fieldName, val] of fields) {
      const check = inspectAndSanitizeUntrustedText(val, 800);
      if (fieldName === 'notes') {
        sanitizedNotesByLeadId.set(lead.id, check.sanitizedText);
      }
      if (check.injectionDetected) {
        details.push(
          `Lead "${lead.id}" (${fieldName}) flagged for untrusted instruction pattern(s): ${check.matchedSignals.join(', ')}`
        );
      }
    }

    const prov = params.provenanceMap?.get(lead.id);
    if (prov) {
      const provCheck = inspectAndSanitizeUntrustedText(
        `${prov.providerName} ${prov.externalResourceLabel ?? ''}`,
        240
      );
      if (provCheck.injectionDetected) {
        details.push(
          `Provenance for lead "${lead.id}" flagged for untrusted instruction pattern(s): ${provCheck.matchedSignals.join(', ')}`
        );
      }
    }
  }

  for (const act of params.activities) {
    const check = inspectAndSanitizeUntrustedText(act.summary, 400);
    if (check.injectionDetected) {
      details.push(
        `Activity "${act.id}" flagged for untrusted directive pattern(s): ${check.matchedSignals.join(', ')}`
      );
    }
  }

  for (const fu of params.followUps) {
    const check = inspectAndSanitizeUntrustedText(fu.title, 240);
    if (check.injectionDetected) {
      details.push(
        `Follow-up "${fu.id}" flagged for untrusted directive pattern(s): ${check.matchedSignals.join(', ')}`
      );
    }
  }

  return {
    injectionDetected: details.length > 0,
    details,
    sanitizedNotesByLeadId,
  };
}
