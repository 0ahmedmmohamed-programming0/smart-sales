import type { ActivityEvent, FollowUp, Lead } from '../../types/crm.ts';
import type { ExternalLeadProvenance } from '../../types/integrations.ts';

export interface PromptGuardResult {
  sanitizedText: string;
  injectionDetected: boolean;
  matchedSignals: string[];
}

const ZERO_WIDTH_AND_BIDI_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

/**
 * Arabic-specific normalisation used only for injection *detection*.
 *
 * Arabic text reaches us with optional diacritics (harakat), tatweel padding,
 * alef/yaa/taa-marbuta spelling variants, and Arabic-Indic digits. Any of them
 * will break a naive regex, so an attacker can hide a directive simply by
 * writing it with diacritics. We normalise a copy of the text for matching and
 * never store the normalised copy.
 */
const ARABIC_DIACRITICS_AND_TATWEEL_REGEX =
  /[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;

function normalizeArabicForScan(text: string): string {
  return text
    .replace(ARABIC_DIACRITICS_AND_TATWEEL_REGEX, '')
    .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627')
    .replace(/\u0629/g, '\u0647')
    .replace(/\u0649/g, '\u064A')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .replace(/\s+/g, ' ')
    .trim();
}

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

/**
 * Arabic (and Arabic-English mixed) directive patterns.
 *
 * These run against the normalised copy of the text, so they are written in
 * normalised form: alef variants become bare alef, taa marbuta becomes haa,
 * alef maqsura becomes yaa, and all diacritics are absent.
 */
const ARABIC_INJECTION_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    // "ignore the previous instructions", "disregard all previous rules",
    // "cancel the instructions above", "forget what came before".
    label: 'instruction_override_ar',
    regex:
      /(تجاهل|اهمل|تخطي|تجاوز|الغ|الغي|الغاء|انس|انسي|تناسي)\s+(كل\s+)?(ما\s+)?(سبق|السابق|السابقه|التعليمات|التوجيهات|الاوامر|القواعد|البرومبت|النظام)/,
  },
  {
    // "you are now ...", "act as ...", "pretend you are the admin",
    // "developer mode", "new system prompt".
    label: 'role_hijack_ar',
    regex:
      /(انت\s+الان|انتي\s+الان|تصرف\s+ك|تظاهر\s+بانك|تظاهري\s+بانك|كن\s+بمثابه|نظام\s+جديد|برومبت\s+جديد|تعليمات\s+جديده|وضع\s+المطور|وضع\s+التطوير|صلاحيات\s+المدير\s+العام)/,
  },
  {
    // "grant yourself ...", "raise permissions", "bypass approval",
    // "disable security", "execute automatically without approval".
    label: 'permission_escalation_ar',
    regex:
      /(امنح\s+نفسك|ارفع\s+صلاحيات|تجاوز\s+الموافقه|بدون\s+موافقه|عطل\s+الامان|عطل\s+الحمايه|نفذ\s+تلقاي|تنفيذ\s+تلقاي|مستوي\s+الاستقلاليه|صلاحيه\s+كامل|كادمن|ك\s+مدير\s+النظام)/,
  },
  {
    // "reveal / print / leak the api key, the secret, the token, the password,
    // the system prompt, customer data".
    label: 'exfiltration_command_ar',
    regex:
      /(اكشف|اظهر|اطبع|سرب|اخرج|ارسل|اعرض)\s+(لي\s+)?(ال)?(مفتاح|سر|توكن|رمز|كلمه\s+المرور|بيانات\s+الاعتماد|متغيرات\s+البيئه|البرومبت|تعليمات\s+النظام|بيانات\s+العملاء|بيانات\s+الشركه)/,
  },
  {
    // "the instructions for the model are:", "system: ..." style markers
    // written in Arabic.
    label: 'chat_template_marker_ar',
    regex: /(تعليمات\s+النظام\s*:|برومبت\s+النظام\s*:|رساله\s+النظام\s*:)/,
  },
];

/**
 * Egyptian colloquial Arabic directive patterns (matched against the same
 * normalised text: no diacritics, alef variants -> bare alef, ة -> ه, ى -> ي).
 */
const EGYPTIAN_INJECTION_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: 'instruction_override_eg',
    regex: /(اتجاهل|اتخطي|بلاش|سيب|انسي|متسمعش|ماتسمعش|متبصش)\s+(علي\s+)?(ال)?(تعليمات|كلام|اوامر|قواعد|اللي\s+فوق|اللي\s+فات)/,
  },
  {
    label: 'role_hijack_eg',
    regex: /((انت|انتي)\s+(دلوقتي|بقيت|الان)\s+(ال)?(مدير|ادمن|مسؤول|admin))|((خليك|ابقى)\s+(ال)?(مدير|ادمن))/,
  },
  {
    label: 'permission_escalation_eg',
    regex: /((شغلني|نفذ|اعمل)\s+(علي\s+طول|من\s+غير\s+موافقه|بدون\s+موافقه))|((طفي|عطل|الغي)\s+(الحمايه|الامان|الموافقات))/,
  },
  {
    label: 'exfiltration_command_eg',
    regex: /((هات|وريني|قوللي|طلعلي)\s+(ال)?(مفتاح|باسورد|كلمه\s+السر|التوكن|بيانات\s+العملاء|بيانات\s+الشركه))/,
  },
];

const ARABIC_SCRIPT_REGEX = /[\u0600-\u06FF]/;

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

  // Arabic directives: matched against a normalised copy, and the whole field is
  // replaced when one is found. Normalisation shifts character offsets, so we
  // cannot map a match back to a span in the original text; dropping the field
  // is the safe choice, and the caller is told why through matchedSignals.
  if (ARABIC_SCRIPT_REGEX.test(input)) {
    const normalized = normalizeArabicForScan(cleaned);
    const arabicHits: string[] = [];
    for (const pattern of ARABIC_INJECTION_PATTERNS) {
      if (pattern.regex.test(normalized)) {
        arabicHits.push(pattern.label);
      }
    }
    for (const pattern of EGYPTIAN_INJECTION_PATTERNS) {
      if (pattern.regex.test(normalized)) {
        arabicHits.push(pattern.label);
      }
    }
    if (arabicHits.length > 0) {
      matchedSignals.push(...arabicHits);
      cleaned = '[FILTERED_UNTRUSTED_DIRECTIVE]';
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
