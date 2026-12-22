import AuditWorkspace from '@/components/audit-workspace';

export default function HomePage() {
  return (
    <>
      <header className="fixed inset-x-0 top-0 z-50 border-b border-slate-800 bg-slate-950/95 shadow-lg shadow-black/20 backdrop-blur">
        <div className="mx-auto flex h-16 w-full max-w-7xl items-center justify-between gap-4 px-4 sm:px-8">
          <a href="#top" className="flex min-w-0 items-center gap-3" aria-label="SEO Site Inspector — на початок">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-sky-500 font-bold text-slate-950">S</span>
            <span className="truncate text-sm font-semibold tracking-tight text-slate-100 sm:text-base">SEO Site Inspector</span>
          </a>
          <a href="#new-audit-form" className="shrink-0 rounded-lg bg-sky-500 px-3 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 sm:px-4 sm:text-sm">
            Створити новий аудит
          </a>
        </div>
      </header>

      <main id="top" className="mx-auto flex min-h-screen w-full max-w-7xl flex-col px-4 pb-10 pt-24 sm:px-8 sm:pt-28">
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
