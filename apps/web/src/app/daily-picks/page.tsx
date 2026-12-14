import type { Metadata } from 'next';
import { DailyPicksView } from '../../components/daily-picks';
import { pageMetadata } from '../../lib/seo';

export const metadata: Metadata = pageMetadata(
  'dailyPicks.metaTitle',
  'dailyPicks.metaDescription',
  '/daily-picks/',
);

export default function Page() {
  return <DailyPicksView />;
}
