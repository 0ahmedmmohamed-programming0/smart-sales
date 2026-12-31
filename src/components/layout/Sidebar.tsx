import {
  BarChart3,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  LayoutDashboard,
  Settings,
  Sparkles,
  Users,
  UserSquare2,
  X,
} from 'lucide-react';
import { useI18n } from '../../i18n/index.tsx';
import type { TranslationKey } from '../../i18n/translations.ts';
import type { EffectiveAgentPermissions } from '../../services/agents/agentAuthorization';
import { ROLE_LABELS } from '../../services/permissions';
import type { NavRoute, UserRole } from '../../types/crm';

export interface NavItemConfig {
  id: NavRoute;
  labelKey: TranslationKey;
  icon: typeof LayoutDashboard;
  managerOnly?: boolean;
}

export const NAV_ITEMS: NavItemConfig[] = [
  { id: 'overview', labelKey: 'nav.dashboard', icon: LayoutDashboard },
  { id: 'leads', labelKey: 'nav.leads', icon: UserSquare2 },
  { id: 'team', labelKey: 'nav.team', icon: Users },
  { id: 'meetings', labelKey: 'nav.meetings', icon: CalendarClock, managerOnly: true },
  { id: 'ai-assistant', labelKey: 'nav.aiWorkspace', icon: Sparkles, managerOnly: true },
  { id: 'analytics', labelKey: 'nav.reports', icon: BarChart3 },
  { id: 'settings', labelKey: 'nav.settings', icon: Settings },
];

interface SidebarProps {
  activeRoute: NavRoute;
  onSelectRoute: (route: NavRoute) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  leadCount: number;
  pendingFollowUpCount: number;
  upcomingMeetingsCount?: number;
  companyName: string;
  userRole: UserRole;
  effectivePermissions?: EffectiveAgentPermissions | null;
}

function resolveNavBucket(route: NavRoute): NavRoute {
  if (route === 'pipeline' || route === 'follow-ups') return 'leads';
  if (
    route === 'automations' ||
    route === 'integrations' ||
    route === 'marketplace'
  ) {
    return 'settings';
  }
  return route;
}

function BrandLogo({ collapsed }: { collapsed: boolean }) {
  return (
    <div className="flex items-center gap-3 min-w-0">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white shadow-sm">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M4 17L9.5 11.5L13.5 15.5L20 8"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M15.5 8H20V12.5"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
      {!collapsed && (
        <span className="font-display text-[17px] font-bold tracking-tight text-white whitespace-nowrap truncate">
          SmartSales AI
        </span>
      )}
    </div>
  );
}

export function Sidebar({
  activeRoute,
  onSelectRoute,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  leadCount,
  pendingFollowUpCount,
  upcomingMeetingsCount = 0,
  companyName,
  userRole,
  effectivePermissions,
}: SidebarProps) {
  const { t } = useI18n();
  const isManagerOrAdmin = userRole === 'company_admin' || userRole === 'sales_manager';
  const visibleItems = NAV_ITEMS.filter((item) => {
    if (item.id === 'meetings') {
      if (isManagerOrAdmin) return true;
      return Boolean(effectivePermissions?.allowedAgents.meeting_coordinator);
    }
    if (item.id === 'ai-assistant') {
      if (isManagerOrAdmin) return true;
      return Boolean(
        effectivePermissions?.allowedAgents.sales_marketing_copilot ||
          effectivePermissions?.allowedAgents.sales_intelligence ||
          effectivePermissions?.allowedAgents.meeting_coordinator
      );
    }
    return !item.managerOnly || isManagerOrAdmin;
  });
  const activeBucket = resolveNavBucket(activeRoute);

  const renderNavList = (isMobile: boolean) => {
    const isCompact = !isMobile && collapsed;
    return (
      <nav aria-label={t('nav.main')} className="flex-1 space-y-1 px-3 py-4 overflow-y-auto">
        {visibleItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeBucket === item.id;
          const count =
            item.id === 'leads'
              ? leadCount + (pendingFollowUpCount > 0 ? 0 : 0)
              : item.id === 'meetings'
                ? upcomingMeetingsCount
                : null;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectRoute(item.id);
                if (isMobile) onCloseMobile();
              }}
              title={isCompact ? t(item.labelKey) : undefined}
              className={`group flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-blue-400 ${
                isCompact ? 'justify-center px-2' : 'justify-between'
              } ${
                isActive
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-3 min-w-0">
                <Icon
                  className={`h-[18px] w-[18px] shrink-0 ${
                    isActive ? 'text-white' : 'text-slate-400 group-hover:text-slate-200'
                  }`}
                />
                {!isCompact && (
                  <span className="whitespace-nowrap truncate">{t(item.labelKey)}</span>
                )}
              </span>
              {!isCompact && count !== null && count > 0 && (
                <span
                  className={`font-mono text-xs tabular-nums ${
                    isActive ? 'text-blue-100' : 'text-slate-400'
                  }`}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </nav>
    );
  };

  return (
    <>
      {/* Desktop collapsible sidebar */}
      <aside
        className={`hidden lg:flex flex-col shrink-0 sticky top-0 h-screen bg-[#0B1324] text-slate-100 border-r border-slate-800/80 transition-[width] duration-200 ease-out ${
          collapsed ? 'w-[76px]' : 'w-[256px]'
        }`}
      >
        <div
          className={`flex h-16 items-center border-b border-slate-800/80 px-4 ${
            collapsed ? 'justify-center' : 'justify-between'
          }`}
        >
          <BrandLogo collapsed={collapsed} />
          {!collapsed && (
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label="Collapse sidebar"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white transition-colors"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          )}
        </div>

        {renderNavList(false)}

        <div className="border-t border-slate-800/80 p-3">
          {collapsed ? (
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label="Expand sidebar"
              className="flex h-10 w-full items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white transition-colors"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          ) : (
            <div className="px-2 py-1.5 text-xs text-slate-400 leading-relaxed">
              <p className="font-medium text-slate-200 truncate">{companyName}</p>
              <p className="mt-0.5 text-[11px] text-slate-400 truncate">
                {ROLE_LABELS[userRole]}
              </p>
            </div>
          )}
        </div>
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-[1px]"
            onClick={onCloseMobile}
          />
          <aside className="relative z-10 flex w-[272px] max-w-[82vw] flex-col bg-[#0B1324] text-slate-100 shadow-2xl">
            <div className="flex h-16 items-center justify-between border-b border-slate-800/80 px-4">
              <BrandLogo collapsed={false} />
              <button
                type="button"
                onClick={onCloseMobile}
                aria-label="Close navigation menu"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            {renderNavList(true)}
            <div className="border-t border-slate-800/80 px-5 py-3.5 text-xs text-slate-400">
              <p className="font-medium text-slate-200 truncate">{companyName}</p>
              <p className="mt-0.5 text-[11px] truncate">{ROLE_LABELS[userRole]}</p>
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
