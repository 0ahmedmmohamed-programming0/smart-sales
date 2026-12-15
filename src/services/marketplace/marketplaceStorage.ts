import {
  type CompanyMarketplaceStore,
  type InstalledExtensionRecord,
  type MarketplaceAuditEntry,
  type PlatformExtensionGovernance,
  type PlatformMarketplaceStore,
} from '../../types/marketplace.ts';

const COMPANY_STORAGE_PREFIX = 'smartsales_marketplace_v1_';
const PLATFORM_STORAGE_KEY = 'smartsales_marketplace_platform_v1';
const MAX_AUDIT_LOGS = 200;

const FORBIDDEN_SECRET_KEYS = new Set([
  'token',
  'accessToken',
  'refreshToken',
  'clientSecret',
  'secret',
  'password',
  'apiKey',
  'privateKey',
]);

const memoryCompanyStores = new Map<string, CompanyMarketplaceStore>();
let memoryPlatformStore: PlatformMarketplaceStore = {
  governanceByExtensionId: {},
  auditLogs: [],
};

function hasBrowserLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function stripSecrets<T>(input: T): T {
  if (!input || typeof input !== 'object') return input;
  if (Array.isArray(input)) {
    return input.map((item) => stripSecrets(item)) as unknown as T;
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (FORBIDDEN_SECRET_KEYS.has(k)) continue;
    clean[k] = typeof v === 'object' && v !== null ? stripSecrets(v) : v;
  }
  return clean as T;
}

export function emptyCompanyMarketplaceStore(companyId: string): CompanyMarketplaceStore {
  return {
    companyId,
    installations: {},
    auditLogs: [],
  };
}

export function loadCompanyMarketplaceStore(
  companyId: string
): CompanyMarketplaceStore {
  if (!companyId) return emptyCompanyMarketplaceStore('');

  if (!hasBrowserLocalStorage()) {
    return memoryCompanyStores.get(companyId) ?? emptyCompanyMarketplaceStore(companyId);
  }

  try {
    const raw = window.localStorage.getItem(`${COMPANY_STORAGE_PREFIX}${companyId}`);
    if (!raw) return emptyCompanyMarketplaceStore(companyId);
    const parsed = JSON.parse(raw) as Partial<CompanyMarketplaceStore>;

    const installations: Record<string, InstalledExtensionRecord> = {};
    if (parsed.installations && typeof parsed.installations === 'object') {
      for (const [extId, rec] of Object.entries(parsed.installations)) {
        if (rec && rec.companyId === companyId) {
          installations[extId] = stripSecrets(rec);
        }
      }
    }

    const auditLogs = Array.isArray(parsed.auditLogs)
      ? parsed.auditLogs
          .filter((a) => a && a.companyId === companyId)
          .slice(0, MAX_AUDIT_LOGS)
      : [];

    return {
      companyId,
      installations,
      auditLogs,
    };
  } catch {
    return emptyCompanyMarketplaceStore(companyId);
  }
}

export function saveCompanyMarketplaceStore(
  companyId: string,
  state: CompanyMarketplaceStore
): CompanyMarketplaceStore {
  if (!companyId) return emptyCompanyMarketplaceStore('');

  const cleanInstallations: Record<string, InstalledExtensionRecord> = {};
  for (const [id, rec] of Object.entries(state.installations)) {
    if (rec && rec.companyId === companyId) {
      cleanInstallations[id] = stripSecrets(rec);
    }
  }

  const normalized: CompanyMarketplaceStore = {
    companyId,
    installations: cleanInstallations,
    auditLogs: state.auditLogs
      .filter((a) => a.companyId === companyId)
      .slice(0, MAX_AUDIT_LOGS),
  };

  if (!hasBrowserLocalStorage()) {
    memoryCompanyStores.set(companyId, normalized);
    return normalized;
  }

  try {
    window.localStorage.setItem(
      `${COMPANY_STORAGE_PREFIX}${companyId}`,
      JSON.stringify(normalized)
    );
  } catch {
    memoryCompanyStores.set(companyId, normalized);
  }

  return normalized;
}

export function loadPlatformMarketplaceStore(): PlatformMarketplaceStore {
  if (!hasBrowserLocalStorage()) {
    return memoryPlatformStore;
  }

  try {
    const raw = window.localStorage.getItem(PLATFORM_STORAGE_KEY);
    if (!raw) return { governanceByExtensionId: {}, auditLogs: [] };
    const parsed = JSON.parse(raw) as Partial<PlatformMarketplaceStore>;

    const governanceByExtensionId: Record<string, PlatformExtensionGovernance> = {};
    if (
      parsed.governanceByExtensionId &&
      typeof parsed.governanceByExtensionId === 'object'
    ) {
      for (const [id, gov] of Object.entries(parsed.governanceByExtensionId)) {
        if (gov && gov.extensionId === id) {
          governanceByExtensionId[id] = gov;
        }
      }
    }

    const auditLogs = Array.isArray(parsed.auditLogs)
      ? parsed.auditLogs
          .filter((a) => a && a.scope === 'platform')
          .slice(0, MAX_AUDIT_LOGS)
      : [];

    return { governanceByExtensionId, auditLogs };
  } catch {
    return { governanceByExtensionId: {}, auditLogs: [] };
  }
}

export function savePlatformMarketplaceStore(
  state: PlatformMarketplaceStore
): PlatformMarketplaceStore {
  const normalized: PlatformMarketplaceStore = {
    governanceByExtensionId: { ...state.governanceByExtensionId },
    auditLogs: state.auditLogs
      .filter((a) => a.scope === 'platform')
      .slice(0, MAX_AUDIT_LOGS),
  };

  if (!hasBrowserLocalStorage()) {
    memoryPlatformStore = normalized;
    return normalized;
  }

  try {
    window.localStorage.setItem(PLATFORM_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    memoryPlatformStore = normalized;
  }

  return normalized;
}

export function appendCompanyAuditLog(
  companyId: string,
  entry: MarketplaceAuditEntry
): CompanyMarketplaceStore {
  if (entry.companyId !== companyId) {
    throw new Error('Cross-tenant audit log write blocked.');
  }
  const current = loadCompanyMarketplaceStore(companyId);
  return saveCompanyMarketplaceStore(companyId, {
    ...current,
    auditLogs: [entry, ...current.auditLogs].slice(0, MAX_AUDIT_LOGS),
  });
}

export function clearMemoryMarketplaceStoresForTest(): void {
  memoryCompanyStores.clear();
  memoryPlatformStore = { governanceByExtensionId: {}, auditLogs: [] };
}
