import type { Metadata } from 'next';
import { FeaturesView } from '../../components/views';
import { pageMetadata } from '../../lib/seo';

export const metadata: Metadata = pageMetadata(
  'web.features.metaTitle',
  'web.features.metaDescription',
  '/features/',
);

export default function Page() {
  return <FeaturesView />;
}
