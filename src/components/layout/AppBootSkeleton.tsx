import { useI18n } from '../../i18n';

/**
 * The shape of the app while the session and tenant are being resolved.
 *
 * The real gate used to be a small centred spinner on an empty screen, which
 * left the product invisible for as long as the first Firestore reads take.
 * This renders the shell itself - sidebar rail, top bar, page heading, KPI row
 * and the main chart block - so the first paint already looks like the product
 * and the layout does not jump when the data lands.
 */
export function AppBootSkeleton() {
  const { t } = useI18n();
  return (
    <div className="min-h-screen bg-canvas" dir="rtl" aria-busy="true" aria-live="polite">
      <span className="sr-only">{t('dash.kpi.loading')}</span>
      <div className="flex min-h-screen">
        {/* Sidebar rail: hidden on mobile, the real shell uses a drawer there */}
        <aside className="hidden w-60 shrink-0 border-l border-hairline bg-surface/60 p-4 lg:block">
          <div className="mb-8 flex items-center gap-3">
            <div className="h-9 w-9 animate-pulse rounded-xl bg-[rgba(242,237,228,0.13)]" />
            <div className="h-3 w-24 animate-pulse rounded-full bg-[rgba(242,237,228,0.13)]" />
          </div>
          <div className="space-y-2.5">
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                className="h-8 animate-pulse rounded-lg bg-[rgba(242,237,228,0.13)]"
                style={{ animationDelay: `${i * 60}ms` }}
              />
            ))}
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          {/* Top bar */}
          <header className="flex items-center justify-between border-b border-hairline px-4 py-3 sm:px-6">
            <div className="flex items-center gap-3">
              <div className="h-8 w-8 animate-pulse rounded-lg bg-[rgba(242,237,228,0.13)] lg:hidden" />
              <div className="h-3 w-28 animate-pulse rounded-full bg-[rgba(242,237,228,0.13)]" />
            </div>
            <div className="flex items-center gap-2">
              <div className="h-7 w-14 animate-pulse rounded-full bg-[rgba(242,237,228,0.13)]" />
              <div className="h-7 w-7 animate-pulse rounded-full bg-[rgba(242,237,228,0.13)]" />
            </div>
          </header>

          <main className="flex-1 px-4 py-5 sm:px-6">
            {/* Page heading */}
            <div className="mb-5 space-y-2">
              <div className="h-5 w-40 animate-pulse rounded-full bg-[rgba(242,237,228,0.13)]" />
              <div className="h-3 w-64 max-w-full animate-pulse rounded-full bg-[rgba(242,237,228,0.08)]" />
            </div>

            {/* KPI row */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <div
                  key={i}
                  className="card p-4"
                  style={{ animationDelay: `${i * 70}ms` }}
                >
                  <div className="h-3 w-20 animate-pulse rounded-full bg-[rgba(242,237,228,0.13)]" />
                  <div className="mt-3 h-7 w-14 animate-pulse rounded-md bg-[rgba(242,237,228,0.13)]" />
                  <div className="mt-3 h-2.5 w-16 animate-pulse rounded-full bg-[rgba(242,237,228,0.08)]" />
                </div>
              ))}
            </div>

            {/* Main chart block + side list */}
            <div className="mt-4 grid gap-3 lg:grid-cols-3">
              <div className="card p-4 lg:col-span-2">
                <div className="h-3 w-32 animate-pulse rounded-full bg-[rgba(242,237,228,0.13)]" />
                <div className="mt-4 h-40 animate-pulse rounded-xl bg-[rgba(242,237,228,0.08)]" />
              </div>
              <div className="card space-y-3 p-4">
                <div className="h-3 w-24 animate-pulse rounded-full bg-[rgba(242,237,228,0.13)]" />
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <div className="h-6 w-6 animate-pulse rounded-full bg-[rgba(242,237,228,0.13)]" />
                    <div className="h-2.5 flex-1 animate-pulse rounded-full bg-[rgba(242,237,228,0.08)]" />
                  </div>
                ))}
              </div>
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}
