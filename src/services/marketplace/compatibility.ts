import { SMART_SALES_PLATFORM_VERSION } from '../../types/marketplace.ts';
import type {
  CompatibilityCheckResult,
  ExtensionConfigField,
  ExtensionManifest,
} from '../../types/marketplace.ts';

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
}

export function parseSemver(version: string): ParsedSemver | null {
  const clean = version.trim().replace(/^v/i, '');
  const match = clean.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b);
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  return pa.patch - pb.patch;
}

export function checkPlatformCompatibility(
  range: { minVersion: string; maxVersion?: string },
  platformVersion: string = SMART_SALES_PLATFORM_VERSION
): CompatibilityCheckResult {
  const current = parseSemver(platformVersion);
  const min = parseSemver(range.minVersion);

  if (!current || !min) {
    return {
      compatible: false,
      platformVersion,
      requiredMinVersion: range.minVersion,
      requiredMaxVersion: range.maxVersion,
      reason: 'Invalid semantic version descriptor.',
    };
  }

  if (compareSemver(platformVersion, range.minVersion) < 0) {
    return {
      compatible: false,
      platformVersion,
      requiredMinVersion: range.minVersion,
      requiredMaxVersion: range.maxVersion,
      reason: `Requires Smart Sales v${range.minVersion} or higher (current runtime: v${platformVersion}).`,
    };
  }

  if (range.maxVersion) {
    const max = parseSemver(range.maxVersion);
    if (!max || compareSemver(platformVersion, range.maxVersion) > 0) {
      return {
        compatible: false,
        platformVersion,
        requiredMinVersion: range.minVersion,
        requiredMaxVersion: range.maxVersion,
        reason: `Supports up to Smart Sales v${range.maxVersion} (current runtime: v${platformVersion}).`,
      };
    }
  }

  return {
    compatible: true,
    platformVersion,
    requiredMinVersion: range.minVersion,
    requiredMaxVersion: range.maxVersion,
    reason: `Compatible with Smart Sales v${platformVersion}.`,
  };
}

export function buildDefaultExtensionConfig(
  schema: ExtensionConfigField[]
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const field of schema) {
    out[field.key] = field.defaultValue;
  }
  return out;
}

export function validateAndSanitizeExtensionConfig(
  manifest: ExtensionManifest,
  rawConfig: Record<string, unknown>
): {
  valid: boolean;
  errors: string[];
  sanitized: Record<string, string | number | boolean>;
} {
  const errors: string[] = [];
  const sanitized: Record<string, string | number | boolean> = {};

  for (const field of manifest.configSchema) {
    const candidate =
      rawConfig[field.key] !== undefined ? rawConfig[field.key] : field.defaultValue;

    if (field.type === 'number') {
      const num = typeof candidate === 'number' ? candidate : Number(candidate);
      if (!Number.isFinite(num)) {
        errors.push(`${field.label} must be a valid number.`);
        sanitized[field.key] = Number(field.defaultValue);
        continue;
      }
      if (field.min !== undefined && num < field.min) {
        errors.push(`${field.label} must be at least ${field.min}.`);
      }
      if (field.max !== undefined && num > field.max) {
        errors.push(`${field.label} must be at most ${field.max}.`);
      }
      sanitized[field.key] = num;
    } else if (field.type === 'boolean') {
      sanitized[field.key] = Boolean(candidate);
    } else if (field.type === 'select') {
      const str = String(candidate ?? '');
      const allowed = (field.options ?? []).map((o) => o.value);
      if (allowed.length > 0 && !allowed.includes(str)) {
        errors.push(`${field.label} must be one of the supported options.`);
        sanitized[field.key] = String(field.defaultValue);
      } else {
        sanitized[field.key] = str;
      }
    } else {
      const str = String(candidate ?? '').trim().slice(0, 200);
      if (field.required && str.length === 0) {
        errors.push(`${field.label} is required.`);
      }
      sanitized[field.key] = str;
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    sanitized,
  };
}
