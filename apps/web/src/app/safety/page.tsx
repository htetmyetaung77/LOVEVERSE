import type { Metadata } from 'next';
import { SafetyView } from '../../components/views';
import { pageMetadata } from '../../lib/seo';

export const metadata: Metadata = pageMetadata(
  'web.safety.metaTitle',
  'web.safety.metaDescription',
  '/safety/',
);

export default function Page() {
  return <SafetyView />;
}
