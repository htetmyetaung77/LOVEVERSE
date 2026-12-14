import type { Metadata } from 'next';
import { LoginView } from '../../components/forms';
import { pageMetadata } from '../../lib/seo';

export const metadata: Metadata = pageMetadata(
  'web.login.metaTitle',
  'web.login.metaDescription',
  '/login/',
);

export default function Page() {
  return <LoginView />;
}
