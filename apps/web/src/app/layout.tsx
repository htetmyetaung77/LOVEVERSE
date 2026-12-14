import { t } from '@loveverse/i18n';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { SiteShell } from '../components/providers';
import { SITE_URL } from '../lib/seo';
import './globals.css';

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: t('en', 'web.home.metaTitle'),
    template: '%s | LOVEVERSE',
  },
  description: t('en', 'web.home.metaDescription'),
  applicationName: 'LOVEVERSE',
  keywords: ['LOVEVERSE', 'dating', 'Myanmar', 'match', 'chat', 'Telegram Mini App'],
  alternates: { canonical: '/' },
  openGraph: {
    type: 'website',
    siteName: 'LOVEVERSE',
    title: t('en', 'web.home.metaTitle'),
    description: t('en', 'web.home.metaDescription'),
    url: '/',
    locale: 'my_MM',
    alternateLocale: ['en_US'],
  },
  twitter: {
    card: 'summary',
    title: t('en', 'web.home.metaTitle'),
    description: t('en', 'web.home.metaDescription'),
  },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0b0714',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="my">
      <body>
        <SiteShell>{children}</SiteShell>
      </body>
    </html>
  );
}
