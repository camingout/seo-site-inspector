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


