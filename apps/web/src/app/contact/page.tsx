import type { Metadata } from 'next';
import { ContactView } from '../../components/forms';
import { pageMetadata } from '../../lib/seo';

export const metadata: Metadata = pageMetadata(
  'web.contact.metaTitle',
  'web.contact.metaDescription',
  '/contact/',
);

export default function Page() {
  return <ContactView />;
}
