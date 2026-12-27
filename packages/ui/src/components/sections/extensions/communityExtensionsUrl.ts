import type { Locale } from '@/lib/i18n';

const WEBSITE_LOCALE_PATHS = {
  uk: 'uk', 'zh-CN': 'zh', 'zh-TW': 'zh', es: 'es', 'pt-BR': 'pt', ko: 'ko',
  pl: 'pl', fr: 'fr', ja: 'ja', de: 'de', tr: 'tr', nl: 'nl',
  en: null, ar: null, he: null, it: null, gl: null,
} as const satisfies Record<Locale, string | null>;

export const communityExtensionsUrl = (locale: Locale): string => {
  const path = WEBSITE_LOCALE_PATHS[locale];
  return path ? `https://openchamber.dev/${path}/extensions/` : 'https://openchamber.dev/extensions/';
};
