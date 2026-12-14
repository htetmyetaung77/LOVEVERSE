import type { MetadataRoute } from 'next';
import { SITE_URL } from '../lib/seo';

export const dynamic = 'force-static';

const ROUTES = [
  '',
  'about/',
  'features/',
  'safety/',
  'faq/',
  'contact/',
  'daily-picks/',
  'quiz/',
  'login/',
  'register/',
];

export default function sitemap(): MetadataRoute.Sitemap {
  return ROUTES.map((route) => ({
    url: `${SITE_URL}/${route}`,
    changeFrequency: 'weekly',
    priority: route === '' ? 1 : 0.7,
  }));
}
