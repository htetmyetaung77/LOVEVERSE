import type { Metadata } from 'next';
import { RegisterView } from '../../components/forms';
import { pageMetadata } from '../../lib/seo';

export const metadata: Metadata = pageMetadata(
  'web.register.metaTitle',
  'web.register.metaDescription',
  '/register/',
);

export default function Page() {
  return <RegisterView />;
}
