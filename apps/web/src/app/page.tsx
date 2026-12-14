import type { Metadata } from 'next';
import { HomeView } from '../components/views';
import { pageMetadata } from '../lib/seo';

export const metadata: Metadata = pageMetadata(
  'web.home.metaTitle',
  'web.home.metaDescription',
  '/',
);

export default function Page() {
  return <HomeView />;
}
