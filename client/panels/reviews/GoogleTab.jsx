/**
 * The Google tab of the reviews desk. The rating, the count and the recent reviews come live from Google through the
 * Asoldi hub each time the tab opens. They live only in this component's state: nothing is saved, cached or logged.
 * When live data is not available the tab shows the place link, as before.
 */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { Card } from '../../ui/Layout.jsx';
import './texts.js';

/** @param {{data: object|null}} props */
export function GoogleView({ data }) {
  const { t } = useT();
  if (!data)
    return <p className="text-sm text-muted">{t('reviewsPage.googleLoading')}</p>;
  const link = data.url ? <p><a className="text-sm text-accent" href={data.url} rel="noopener noreferrer">{t('reviewsPage.googleLink')}</a></p> : null;
  if (!data.live)
    return <div className="space-y-2">{link || <p className="text-sm text-muted">{t('reviewsPage.googleEmpty')}</p>}</div>;
  return (
    <div className="space-y-3">
      <p className="text-sm" data-testid="google-summary">{t('reviewsPage.googleSummary', { rating: data.rating == null ? '–' : data.rating.toFixed(1), count: data.count })}</p>
      {data.reviews.map((review, i) => (
        <Card key={i} title={review.author || t('reviewsPage.googleAnonymous')}>
          <p className="text-sm">{'★'.repeat(review.rating)}{'☆'.repeat(5 - review.rating)}</p>
          <p className="mt-1 text-sm whitespace-pre-wrap">{review.text}</p>
        </Card>
      ))}
      <p className="text-xs text-muted">{t('reviewsPage.googleNotKept')}</p>
      {link}
    </div>
  );
}

export function GoogleTab() {
  const [data, setData] = useState(null);
  useEffect(() => {
    let gone = false;
    api.get('/admin/reviews/google', { quiet: true })
      .then((body) => { if (!gone) setData(body); })
      .catch(() => { if (!gone) setData({ live: false, reason: 'unavailable', url: '' }); });
    return () => { gone = true; };
  }, []);
  return <GoogleView data={data} />;
}
