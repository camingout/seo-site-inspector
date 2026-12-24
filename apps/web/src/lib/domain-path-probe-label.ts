export function describePathProbe(probe: { pathPreserved: boolean | null; pathProbeStatus: number | null }): string {
  if (probe.pathPreserved === true) {
    const status = probe.pathProbeStatus === null ? '' : ' · тестовий URL: HTTP ' + probe.pathProbeStatus;
    const notFound = probe.pathProbeStatus === 404
      ? ' (тестовий шлях не має відповідного ресурсу; це не помилка головної сторінки)'
      : '';
    return 'URL не змінено під час редіректу' + status + notFound;
  }
  if (probe.pathPreserved === false) return 'Шлях або query змінено під час перенаправлення';
  if (probe.pathProbeStatus !== null) return 'Збереження шляху/query не підтверджено · тестовий URL: HTTP ' + probe.pathProbeStatus;
  return 'Збереження шляху/query не підтверджено';
}

export function shouldShowPathProbe(probe: { pathPreserved: boolean | null; pathProbeStatus: number | null }): boolean {
  // A preserved synthetic URL returning 404 is the expected outcome: keep the
  // check internal and avoid presenting it as a diagnostic warning in preflight.
  return !(probe.pathPreserved === true && probe.pathProbeStatus === 404);
}
