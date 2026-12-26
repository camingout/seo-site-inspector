/**
 * Source-backed replay material for the Uberem service page.
 *
 * The URL and Schema.org Service identity fields come from the user's prior
 * template-audit observation. Visible text is transcribed from the publicly
 * rendered page content observed on 2026-12-26. This is a bounded replay
 * excerpt, not a byte-for-byte archive of the complete response HTML; it is
 * used to test parser/evidence integration without making network calls in CI.
 */
export const uberemServicePageSource = {
  url: 'https://www.uberem.com.ua/prybyrannya-kvartyr/',
  observedAt: '2026-12-26',
  html: `<!doctype html>
<html lang="uk">
<head>
  <title>Прибирання Квартир Київ 24/7 – Ціни на Послуги</title>
  <meta name="description" content="Прибирання квартир у Києві">
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "Service",
    "@id": "https://www.uberem.com.ua/prybyrannya-kvartyr/#service",
    "name": "Прибирання Квартир",
    "serviceType": "Прибирання Квартир",
    "description": "Ціни на прибирання квартири у Києві від сервісу УБЕРЕМ – прибирання на постійній основі від 700 грн. Працюємо 24/7, залишайте заявку на сайті.",
    "url": "https://www.uberem.com.ua/prybyrannya-kvartyr/",
    "areaServed": { "@type": "City", "name": "Київ" },
    "provider": { "@type": "Thing", "@id": "https://www.uberem.com.ua/#business" }
  }
  </script>
</head>
<body>
  <header><nav><a href="/services/">Послуги</a><a href="/blog/">Блог</a></nav></header>
  <main>
    <h1>Ціни на прибирання у Києві</h1>
    <p>У нас є 2 види цін на прибирання квартир: одноразове прибирання та за підпискою (на 25% дешевше).</p>
    <h2>Базове прибирання</h2>
    <p>У всіх кімнатах протираємо поверхні, чистимо скляні поверхні і дзеркала, пилососимо та миємо підлогу.</p>
    <h2>Після ремонту</h2>
    <p>У цій статті розповімо, скільки платити за прибирання квартири після ремонту та приватного будинку.</p>
    <h2>Як замовити прибирання</h2>
    <p>Замовити прибирання можна за телефоном або залишити заявку на сайті, і менеджер сам зв'яжеться з вами.</p>
  </main>
  <footer>УБЕРЕМ</footer>
</body>
</html>`,
} as const;


/**
 * Source-backed homepage replay. The user previously observed only WebPage and
 * BreadcrumbList JSON-LD on the homepage; visible headings/text are transcribed
 * from the public page observed on 2026-12-26. As above, this is an excerpt
 * replay, not a byte-for-byte archive of the full response.
 */
export const uberemHomepageSource = {
  url: 'https://www.uberem.com.ua/',
  observedAt: '2026-12-26',
  html: `<!doctype html>
<html lang="uk">
<head>
  <title>Клінінгова Компанія Київ 24/7: Ціни на Клінінг Послуги</title>
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebPage", "@id": "https://www.uberem.com.ua/#webpage" },
      { "@type": "BreadcrumbList", "@id": "https://www.uberem.com.ua/#breadcrumb" }
    ]
  }
  </script>
</head>
<body>
  <header><nav><a href="/services/">Послуги</a><a href="/blog/">Блог</a></nav></header>
  <main>
    <h1>Клінінг у Києві: приберемо у вашій квартирі</h1>
    <h2>Клінінгова компанія №1 за відгуками в Києві</h2>
    <p>Ми завжди запитуємо відгук про прибирання, просимо оцінити роботу клінера від 1 до 5. Трохи що не так – приїдемо і все виправимо.</p>
    <h2>Як ми прибираємо?</h2>
    <p>Клінер приїжджає в призначений час з усім необхідним і відразу приступає до справи. Вам залишається тільки оцінити результат.</p>
    <h2>У нас зрозумілі і прозорі ціни на клінінг</h2>
    <p>Ми за чесні ціни. Клієнти нашої компанії також можуть заощадити, оформивши підписку на прибирання.</p>
    <h2>Види клінінгових послуг</h2>
    <p>Наша компанія надає повний спектр послуг в сфері клінінгу в Києві та Київській області. Ми пропонуємо різні види прибирання.</p>
    <h3>Базове прибирання</h3>
    <p>Видаляємо забруднення, пил з усіх доступних поверхонь, пилососимо.</p>
    <h3>Генеральне прибирання</h3>
    <p>Клінери приберуть будинок і відмиють всі поверхні від стелі до підлоги.</p>
  </main>
  <footer>УБЕРЕМ</footer>
</body>
</html>`,
} as const;
