import { catalogs } from '@loveverse/i18n';
import { describe, expect, it } from 'vitest';

const webKeys = (locale: 'en' | 'my') =>
  Object.keys(catalogs[locale])
    .filter((key) => key.startsWith('web.'))
    .sort();

describe('web i18n catalogs', () => {
  it('has at least 90 web.* keys', () => {
    expect(webKeys('en').length).toBeGreaterThanOrEqual(90);
  });

  it('keeps en/my web.* key parity', () => {
    expect(webKeys('my')).toEqual(webKeys('en'));
  });

  it('has no empty web.* values in either locale', () => {
    for (const locale of ['en', 'my'] as const) {
      for (const key of webKeys(locale)) {
        expect(catalogs[locale][key].trim(), `${locale} ${key}`).not.toBe('');
      }
    }
  });
});
