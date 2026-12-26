import AuditWorkspace from '@/components/audit-workspace';

export default function HomePage() {
  return (
    <>
      <header className="fixed inset-x-0 top-0 z-50 border-b border-border bg-canvas/95 shadow-header backdrop-blur">
        <div className="mx-auto flex h-16 w-full min-w-0 max-w-7xl items-center justify-between gap-3 px-4 sm:gap-4 sm:px-8">
          <a href="#top" className="flex min-w-0 items-center gap-2 sm:gap-3" aria-label="SEO Site Inspector — на початок">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent font-bold text-accent-contrast">S</span>
            <span className="truncate text-sm font-semibold tracking-tight text-text-primary sm:text-base">SEO Site Inspector</span>
          </a>
          <a href="#new-audit-form" className="min-h-11 min-w-0 shrink rounded-lg bg-accent px-3 py-2 text-center text-xs font-semibold leading-4 text-accent-contrast transition hover:bg-accent-strong sm:shrink-0 sm:px-4 sm:text-sm">
            <span className="sm:hidden">Новий аудит</span><span className="hidden sm:inline">Створити новий аудит</span>
          </a>
        </div>
      </header>

      <main id="top" className="mx-auto flex min-h-screen w-full min-w-0 max-w-7xl flex-col px-4 pb-10 pt-24 sm:px-8 sm:pt-28">
        <div className="mb-8 max-w-3xl space-y-3">
          <p className="text-xs font-semibold tracking-[0.18em] text-accent uppercase">Technical SEO workspace</p>
          <h1 className="max-w-2xl text-2xl font-semibold tracking-tight text-text-primary sm:text-3xl">
            Технічний стан сайту — зрозуміло й по суті
          </h1>
          <p className="max-w-2xl text-sm leading-6 text-text-secondary sm:text-base">
            Перевір важливі SEO-сигнали, побач проблеми та отримай зрозумілий порядок дій. Прогрес аудиту зберігається автоматично.
          </p>
        </div>

        <AuditWorkspace />

        <footer className="mt-auto pt-12 text-xs text-text-muted">
          Private workspace · Foundation build
        </footer>
      </main>
    </>
  );
}
