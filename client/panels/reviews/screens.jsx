/** #/reviews */
import { Page } from '../../ui/Layout.jsx';
import { navigate, toHash } from '../../app/router.js';
import { ReviewsPage } from './ReviewsPage.jsx';
import './texts.js';

const TABS = new Set(['all', 'pending', 'google', 'references']);

/** The reviews desk. `?tab=pending` opens the waiting list. */
export function ReviewsScreen({ title, query }) {
  const tab = TABS.has(query?.tab) ? query.tab : 'all';
  return (
    <Page title={title}>
      <ReviewsPage tab={tab} onTab={(id) => navigate(toHash('/reviews', { tab: id === 'all' ? '' : id }))} />
    </Page>
  );
}
