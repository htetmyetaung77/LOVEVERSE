import type { Metadata } from 'next';
import { FaqView } from '../../components/views';
import { pageMetadata } from '../../lib/seo';

export const metadata: Metadata = pageMetadata(
  'web.faq.metaTitle',
  'web.faq.metaDescription',
  '/faq/',
);

export default function Page() {
  return <FaqView />;
}
