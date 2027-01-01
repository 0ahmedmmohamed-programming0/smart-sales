/**
 * Guard for model-written text that is shown to the user.
 *
 * Model output can slip through raw ISO dates, English pipeline stage names,
 * Latin digits in the Arabic UI, or mechanical zero-repetition. When it does,
 * the caller must fall back to the deterministic, translated copy instead of
 * showing the model text.
 */

const STAGE_WORDS = [
  'new',
  'contacted',
  'qualified',
  'proposal',
  'negotiation',
  'won',
  'lost',
  'lead',
  'leads',
  'pipeline',
  'deal',
  'deals',
  'opportunity',
  'opportunities',
];

export function aiTextIssues(text: string | null | undefined, locale: string): string[] {
  if (!text) return ['empty'];
  const issues: string[] = [];
  const value = text.trim();
  if (!value) return ['empty'];

  if (/\d{4}-\d{2}-\d{2}/.test(value)) issues.push('raw-date');

  const zeros = value.match(/\(\s*0\s*\)/g);
  if (zeros && zeros.length > 1) issues.push('zero-repeat');

  if (locale === 'ar') {
    if (/[0-9]/.test(value)) issues.push('latin-digits');
    const lower = value.toLowerCase();
    if (STAGE_WORDS.some((word) => new RegExp(`(^|[^a-z])${word}([^a-z]|$)`).test(lower))) {
      issues.push('english-stage');
    }
  }

  return issues;
}

export function aiTextSafe(text: string | null | undefined, locale: string): boolean {
  return aiTextIssues(text, locale).length === 0;
}
