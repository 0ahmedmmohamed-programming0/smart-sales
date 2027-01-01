import {
  Bell,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  LogOut,
  Menu,
  Search,
  Settings,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/index.tsx';
import type { NavRoute, NotificationItem, TeamMember } from '../../types/crm';
import { Avatar } from '../ui/Avatar';

interface TopbarProps {
  pageTitle: string;
  breadcrumbParent?: string;
  breadcrumbSubItem?: string;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  onOpenMobileMenu: () => void;
  notifications: NotificationItem[];
  onMarkAllNotificationsRead: () => void;
  onSelectNotification: (notif: NotificationItem) => void;
  onNavigate: (route: NavRoute) => void;
  currentUser: TeamMember;
  onSignOut: () => void;
}

export function Topbar({
  pageTitle,
  breadcrumbParent,
  breadcrumbSubItem,
  searchQuery,
  onSearchChange,
  onOpenMobileMenu,
  notifications,
  onMarkAllNotificationsRead,
  onSelectNotification,
  onNavigate,
  currentUser,
  onSignOut,
}: TopbarProps) {
  const { t, locale, toggleLocale } = useI18n();
  const roleLabel =
    currentUser.role === 'company_admin'
      ? t('team.roleAdmin')
      : currentUser.role === 'sales_manager'
        ? t('team.roleManager')
        : t('team.roleRep');
  const titleText = pageTitle.startsWith('nav.') ? t(pageTitle as never) : pageTitle;
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const notifRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);

  const unreadCount = notifications.filter((n) => !n.read).length;

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(event.target as Node)) {
        setNotifOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(event.target as Node)) {
        setProfileOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  return (
    <header className="sticky top-0 z-30 flex min-h-16 py-2 sm:h-16 sm:py-0 shrink-0 items-center justify-between gap-2 sm:gap-4 border-b border-hairline bg-surface px-3 sm:px-6 lg:px-8">
      {/* Left: Mobile trigger + Breadcrumb & Page Title */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-hairline text-fg-muted hover:bg-canvas hover:text-fg lg:hidden shrink-0"
        >
          <Menu className="h-5 w-5" />
        </button>

        <div className="min-w-0 flex-1">
          <nav
            aria-label="Breadcrumb"
            className="hidden sm:flex items-center gap-1.5 text-xs text-fg-subtle"
          >
            <button
              type="button"
              onClick={() => onNavigate('overview')}
              className="hover:text-fg transition-colors truncate max-w-[220px]"
            >
              {breadcrumbParent ?? t('topbar.workspace')}
            </button>
            <ChevronRight className="h-3.5 w-3.5 text-fg-subtle shrink-0" />
            <span className={breadcrumbSubItem ? 'text-fg-subtle' : 'font-medium text-fg-muted'}>
              {titleText}
            </span>
            {breadcrumbSubItem && (
              <>
                <ChevronRight className="h-3.5 w-3.5 text-fg-subtle shrink-0" />
                <span className="font-medium text-fg truncate max-w-[180px]">
                  {breadcrumbSubItem}
                </span>
              </>
            )}
          </nav>
          <h1 className="font-display text-sm leading-tight sm:text-lg font-semibold tracking-tight text-fg break-words">
            {titleText}
          </h1>
        </div>
      </div>

      {/* Right: Search + Language + Notifications + Profile */}
      <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">

        <button
          type="button"
          onClick={toggleLocale}
          title={t('lang.switch')}
          aria-label={t('lang.switch')}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-hairline px-2.5 text-xs font-semibold text-fg-muted hover:bg-canvas hover:text-fg transition-colors"
        >
          <span className={locale === 'ar' ? 'text-fg' : 'text-fg-subtle'}>ع</span>
          <span className="text-ink-200">/</span>
          <span className={locale === 'en' ? 'text-fg' : 'text-fg-subtle'}>EN</span>
        </button>
        {/* Global search field */}
        <div className="relative hidden md:block w-40 xl:w-56">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={t('topbar.search')}
            aria-label={t('topbar.search')}
            className="h-9 w-full rounded-lg border border-hairline bg-canvas pl-9 pr-8 text-sm text-fg placeholder:text-fg-subtle focus:border-blue-500 focus:bg-surface focus:outline-none focus:ring-2 focus:ring-blue-500/15 transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-fg-subtle hover:text-fg-muted"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Notifications dropdown */}
        <div className="relative" ref={notifRef}>
          <button
            type="button"
            onClick={() => {
              setNotifOpen((prev) => !prev);
              setProfileOpen(false);
            }}
            aria-label={`Notifications${unreadCount > 0 ? `, ${unreadCount} unread` : ''}`}
            className="relative inline-flex h-9 w-9 items-center justify-center rounded-lg border border-hairline bg-surface text-fg-muted hover:bg-canvas hover:text-fg transition-colors"
          >
            <Bell className="h-[18px] w-[18px]" />
            {unreadCount > 0 && (
              <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-brand-400 px-1 font-mono text-[10px] font-semibold text-ink-950 tabular-nums">
                {unreadCount}
              </span>
            )}
          </button>

          {notifOpen && (
            <div className="absolute right-0 mt-2 w-80 sm:w-96 rounded-xl border border-hairline bg-surface shadow-lg overflow-hidden z-40">
              <div className="flex items-center justify-between border-b border-hairline px-4 py-3">
                <div>
                  <h2 className="text-sm font-semibold text-fg">تنبيهات ذكية</h2>
                  <p className="text-xs text-fg-subtle">بيانات CRM حقيقية ومُشغّلات الجدولة</p>
                </div>
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={onMarkAllNotificationsRead}
                    className="inline-flex items-center gap-1 text-xs font-medium text-brand-300 hover:text-brand-300"
                  >
                    <CheckCheck className="h-3.5 w-3.5" />
                    تعليم الكل كمقروء
                  </button>
                )}
              </div>
              <div className="max-h-80 divide-y divide-hairline overflow-y-auto">
                {notifications.length === 0 ? (
                  <p className="px-4 py-8 text-center text-xs text-fg-subtle">
                    مفيش تنبيهات حالياً.
                  </p>
                ) : (
                  notifications.map((item) => {
                    const dotClass =
                      item.severity === 'critical'
                        ? 'bg-rose-600'
                        : item.severity === 'warning'
                          ? 'bg-amber-500'
                          : 'bg-brand-400';
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          onSelectNotification(item);
                          setNotifOpen(false);
                        }}
                        className={`flex w-full flex-col items-start gap-1 px-4 py-3 text-left transition-colors hover:bg-canvas ${
                          !item.read ? 'bg-brand-400/10' : ''
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-2 text-xs font-semibold text-fg min-w-0">
                            <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${dotClass}`} />
                            <span className="truncate">{item.title}</span>
                          </span>
                          <span className="font-mono text-[11px] text-fg-subtle shrink-0">
                            {item.timeAgo}
                          </span>
                        </div>
                        <p className="text-xs text-fg-muted leading-relaxed">{item.detail}</p>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        {/* User profile menu */}
        <div className="relative" ref={profileRef}>
          <button
            type="button"
            onClick={() => {
              setProfileOpen((prev) => !prev);
              setNotifOpen(false);
            }}
            className="flex items-center gap-2.5 rounded-lg border border-hairline bg-surface py-1 pl-1.5 pr-2.5 text-left hover:bg-canvas transition-colors"
            aria-expanded={profileOpen}
            aria-haspopup="menu"
          >
            <Avatar
              src={currentUser.avatarUrl}
              name={currentUser.fullName}
              initials={currentUser.initials}
              size="sm"
            />
            <div className="hidden sm:block leading-tight">
              <p className="text-xs font-semibold text-fg whitespace-nowrap max-w-[120px] truncate">
                {currentUser.fullName}
              </p>
              <p className="text-[11px] text-fg-subtle whitespace-nowrap">
                {roleLabel}
              </p>
            </div>
            <ChevronDown className="h-3.5 w-3.5 text-fg-subtle shrink-0" />
          </button>

          {profileOpen && (
            <div
              role="menu"
              className="absolute right-0 mt-2 w-60 rounded-xl border border-hairline bg-surface py-1.5 shadow-lg z-40"
            >
              <div className="border-b border-hairline px-4 py-2.5">
                <p className="text-xs font-semibold text-fg truncate">
                  {currentUser.fullName}
                </p>
                <p className="text-xs text-fg-subtle truncate">{currentUser.email}</p>
                <p className="mt-1 text-[11px] font-medium text-brand-300">
                  {roleLabel}
                </p>
              </div>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onNavigate('team');
                  setProfileOpen(false);
                }}
                className="flex w-full items-center gap-2.5 px-4 py-2 text-xs font-medium text-fg-muted hover:bg-canvas"
              >
                <Users className="h-4 w-4 text-fg-subtle" />
                دليل الفريق
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onNavigate('settings');
                  setProfileOpen(false);
                }}
                className="flex w-full items-center gap-2.5 px-4 py-2 text-xs font-medium text-fg-muted hover:bg-canvas"
              >
                <Settings className="h-4 w-4 text-fg-subtle" />
                إعدادات مساحة العمل
              </button>
              <div className="my-1 border-t border-hairline" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setProfileOpen(false);
                  onSignOut();
                }}
                className="flex w-full items-center gap-2.5 px-4 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50"
              >
                <LogOut className="h-4 w-4" />
                تسجيل الخروج
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
