import { describe, expect, it } from 'vitest';
import { describePathProbe } from './domain-path-probe-label.js';

describe('describePathProbe', () => {
  it('explains that HTTP 404 belongs to the synthetic test URL when path and query are preserved', () => {
    expect(describePathProbe({ pathPreserved: true, pathProbeStatus: 404 })).toBe(
      'URL не змінено під час редіректу · тестовий URL: HTTP 404 (тестовий шлях не має відповідного ресурсу; це не помилка головної сторінки)',
    );
  });

  it('keeps path preservation distinct from a successful synthetic URL response', () => {
    expect(describePathProbe({ pathPreserved: true, pathProbeStatus: 200 })).toBe(
      'URL не змінено під час редіректу · тестовий URL: HTTP 200',
    );
    expect(describePathProbe({ pathPreserved: false, pathProbeStatus: 404 })).toBe(
      'Шлях або query змінено під час перенаправлення',
    );
    expect(describePathProbe({ pathPreserved: null, pathProbeStatus: null })).toBe(
      'Збереження шляху/query не підтверджено',
    );
  });
});
