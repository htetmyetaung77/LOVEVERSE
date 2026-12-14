import type { Metadata } from 'next';
import { QuizView } from '../../components/quiz';
import { pageMetadata } from '../../lib/seo';

export const metadata: Metadata = pageMetadata('quiz.metaTitle', 'quiz.metaDescription', '/quiz/');

export default function Page() {
  return <QuizView />;
}
