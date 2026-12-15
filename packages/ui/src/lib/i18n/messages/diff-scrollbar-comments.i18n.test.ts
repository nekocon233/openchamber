import { describe, expect, test } from 'bun:test';

import { diffScrollbarCommentsI18n } from './diff-scrollbar-comments.i18n';

const locales = ['en', 'de', 'fr', 'nl', 'es', 'ja', 'pt-BR', 'uk', 'ko', 'pl', 'zh-CN', 'zh-TW', 'tr', 'ar', 'he', 'it', 'gl'] as const;

describe('diff scrollbar comment marker translations', () => {
  test('provides every key in every supported locale, translated', () => {
    const english: Record<string, string> = diffScrollbarCommentsI18n.en;
    const keys = Object.keys(english);
    expect(keys.length).toBeGreaterThan(0);
    for (const locale of locales) {
      const translated: Record<string, string> = diffScrollbarCommentsI18n[locale];
      expect(Object.keys(translated)).toEqual(keys);
      for (const key of keys) {
        const value = translated[key];
        expect(value).toBeTruthy();
        if (locale !== 'en') expect(value).not.toBe(english[key]);
      }
    }
  });

  test('preserves placeholders in every locale', () => {
    for (const locale of locales) {
      const dict = diffScrollbarCommentsI18n[locale];
      expect(dict['diffScrollbar.lineComment']).toContain('{line}');
      expect(dict['diffScrollbar.fileLineComment']).toContain('{file}');
      expect(dict['diffScrollbar.fileLineComment']).toContain('{line}');
      expect(dict['diffScrollbar.clusterAtLine']).toContain('{count}');
      expect(dict['diffScrollbar.clusterAtLine']).toContain('{line}');
      expect(dict['diffScrollbar.clusterAtFileLine']).toContain('{file}');
      expect(dict['diffScrollbar.clusterAtFileLine']).toContain('{line}');
      expect(dict['diffScrollbar.clusterAtFileLine']).toContain('{count}');
      expect(dict['diffScrollbar.clusterInFile']).toContain('{file}');
      expect(dict['diffScrollbar.clusterInFile']).toContain('{count}');
      expect(dict['diffScrollbar.cluster']).toContain('{count}');
    }
  });
});
