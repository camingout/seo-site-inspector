export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-6xl flex-col px-6 py-16">
      <header className="mb-16">
        <p className="text-sm font-medium tracking-[0.2em] text-sky-400 uppercase">
          Technical SEO workspace
        </p>
        <h1 className="mt-4 text-4xl font-semibold tracking-tight sm:text-5xl">
          SEO Site Inspector
        </h1>
        <p className="mt-5 max-w-2xl text-lg leading-8 text-slate-400">
          Інструмент для технічного аудиту сайтів. Збираємо факти, перевіряємо правила та
          пояснюємо кожен результат.
        </p>
      </header>
      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-label="Audit modules">
        {[
          ['Crawler', 'Збір URL, HTTP-даних і структури сторінок.'],
          ['Checks Engine', 'Незалежні SEO-перевірки з доказами.'],
          ['Health Score', 'Прозора оцінка стану сайту.'],
          ['Reports', 'Зрозумілі результати та рекомендації.'],
          ['Projects', 'Робочий простір для аудитів.'],
          ['Privacy first', 'Приватний режим без реєстрації на старті.'],
        ].map(([title, description]) => (
          <article key={title} className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
            <h2 className="text-lg font-semibold">{title}</h2>
            <p className="mt-2 text-sm leading-6 text-slate-400">{description}</p>
          </article>
        ))}
      </section>
      <footer className="mt-auto pt-20 text-sm text-slate-500">
        Foundation build · Authentication disabled
      </footer>
    </main>
  );
}
