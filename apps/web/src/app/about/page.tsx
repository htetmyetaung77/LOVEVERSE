import type { Metadata } from 'next';
import { AboutView } from '../../components/views';
import { pageMetadata } from '../../lib/seo';

export const metadata: Metadata = pageMetadata(
  'web.about.metaTitle',
  'web.about.metaDescription',
  '/about/',
);

export default function Page() {
  return <AboutView />;
}
