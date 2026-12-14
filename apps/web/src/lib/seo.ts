import { t } from '@loveverse/i18n';
import type { Metadata } from 'next';

export const SITE_URL = 'https://loveverse-staging.onrender.com';

/** Per-page metadata sourced from the i18n catalog (English for search/social). */
export function pageMetadata(titleKey: string, descriptionKey: string, path: string): Metadata {
  const title = t('en', titleKey);
  const description = t('en', descriptionKey);
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: path },
    openGraph: {
      type: 'website',
      siteName: 'LOVEVERSE',
      title,
      description,
      url: path,
      locale: 'my_MM',
      alternateLocale: ['en_US'],
    },
    twitter: { card: 'summary', title, description },
    robots: { index: true, follow: true },
  };
}
