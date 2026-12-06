/**
 * The claims banner slot of the product and blog editors. On a site that is not regulated it renders nothing.
 * On a regulated site it says what the rules are and, as the writer types, lists the words the claims check
 * would refuse (the check runs on the server: GET /admin/compliance and POST /admin/compliance/claims-check).
 */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { Banner } from '../../ui/Feedback.jsx';
import './texts.js';

const DELAY_MS = 600;

/** @param {{texts?: string[], kind?: 'product'|'post'}} props texts: what the editor holds now (title, description, ...) */
export function ClaimsBanner({ texts = [], kind = 'post' }) {
  const { t } = useT();
  const [state, setState] = useState(null);
  const [terms, setTerms] = useState([]);
  useEffect(() => {
    let gone = false;
    api.get('/admin/compliance', { quiet: true }).then((data) => { if (!gone) setState(data); }).catch(() => { if (!gone) setState({ regulated: false }); });
    return () => { gone = true; };
  }, []);
  const joined = JSON.stringify(texts);
  useEffect(() => {
    if (!state?.regulated) return undefined;
    let gone = false;
    const timer = setTimeout(() => {
      api.post('/admin/compliance/claims-check', { texts: JSON.parse(joined) }, { quiet: true })
        .then((data) => { if (!gone) setTerms(Array.isArray(data?.terms) ? data.terms : []); })
        .catch(() => {});
    }, DELAY_MS);
    return () => { gone = true; clearTimeout(timer); };
  }, [state, joined]);
  if (!state?.regulated) return null;
  return (
    <div className="space-y-2" data-testid="claims-banner">
      <Banner tone="warning" title={t('claimsBanner.title')}>
        {kind === 'product' ? t('claimsBanner.product') : t('claimsBanner.post')}
      </Banner>
      {terms.length ? (
        <Banner tone="danger" title={t('claimsBanner.blocked')}>
          {terms.join(', ')}
        </Banner>
      ) : null}
    </div>
  );
}
