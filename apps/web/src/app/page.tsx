import AuditWorkspace from '@/components/audit-workspace';

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-7xl flex-col px-5 py-10 sm:px-8 sm:py-14">
      <header className="mb-10">
        <p className="text-xs font-semibold tracking-[0.22em] text-sky-400 uppercase">
          Technical SEO workspace
        </p>
        <h1 className="mt-3 text-4xl font-semibold tracking-tight sm:text-5xl">
          SEO Site Inspector
        </h1>
        <p className="mt-4 max-w-2xl text-base leading-7 text-slate-400 sm:text-lg">
          Технічний аудит сайтів із прозорими перевірками, збереженим прогресом і зрозумілими результатами.
        </p>
      </header>

      <AuditWorkspace />

      <footer className="mt-auto pt-12 text-xs text-slate-600">
        Private workspace · Foundation build
      </footer>
    </main>
  );
}
