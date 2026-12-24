import AuditWorkspace from '@/components/audit-workspace';

export default function HomePage() {
  return (
    <>
      <header className="fixed inset-x-0 top-0 z-50 border-b border-slate-800 bg-slate-950/95 shadow-lg shadow-black/20 backdrop-blur">
        <div className="mx-auto flex h-16 w-full min-w-0 max-w-7xl items-center justify-between gap-2 px-3 sm:gap-4 sm:px-8">
          <a href="#top" className="flex min-w-0 items-center gap-2 sm:gap-3" aria-label="SEO Site Inspector — на початок">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-sky-500 font-bold text-slate-950">S</span>
            <span className="truncate text-xs font-semibold tracking-tight text-slate-100 sm:text-base">SEO Site Inspector</span>
          </a>
          <a href="#new-audit-form" className="min-w-0 shrink rounded-lg bg-sky-500 px-2.5 py-2 text-center text-xs font-semibold leading-4 text-slate-950 transition hover:bg-sky-400 sm:shrink-0 sm:px-4 sm:text-sm">
            <span className="sm:hidden">Новий аудит</span><span className="hidden sm:inline">Створити новий аудит</span>
          </a>
        </div>
      </header>

      <main id="top" className="mx-auto flex min-h-screen w-full min-w-0 max-w-7xl flex-col px-4 pb-10 pt-24 sm:px-8 sm:pt-28">
        <div className="mb-7">
          <p className="text-xs font-semibold tracking-[0.22em] text-sky-400 uppercase">Technical SEO workspace</p>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400 sm:text-base">
            Технічний аудит сайтів із прозорими перевірками, збереженим прогресом і зрозумілими результатами.
          </p>
        </div>

        <AuditWorkspace />

        <footer className="mt-auto pt-12 text-xs text-slate-600">
          Private workspace · Foundation build
        </footer>
      </main>
    </>
  );
}
