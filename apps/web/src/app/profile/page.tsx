import type { Metadata } from 'next';
import { ProfileView } from '../../components/profile';
import { pageMetadata } from '../../lib/seo';

export const metadata: Metadata = pageMetadata(
  'web.profile.metaTitle',
  'web.profile.metaDescription',
  '/profile/',
);

export default function Page() {
  return <ProfileView />;
}
