/** Read-only e-mail record of one customer: consent, evidence and send times. No rank gets a control. */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { Banner, Section, Skeleton } from '../../ui/index.js';
import './texts.js';

const ELIGIBILITY = {
  eligible: 'email.customerEligible',
  pending_doi: 'email.customerPending',
  unverified: 'email.customerUnverified',
  suppressed: 'email.customerStopped',
  none: 'email.customerNone',
};

function eligibilityText(t, value) {
  const key = ELIGIBILITY[value];
  return key ? t(key) : '–';
}

function consentStatus(t, status) {
  if (status === 'granted') return t('email.customerGranted');
  if (status === 'withdrawn') return t('email.customerWithdrawn');
  return t('email.customerMissing');
}

function wordingOf(marketing, evidence, consentText) {
  return [marketing?.text, evidence?.text, consentText].find((value) => typeof value === 'string' && value.trim()) || '';
}

function Fact({ label, value, kind }) {
  if (value == null || value === '') return null;
  const mark = kind === 'evidence' ? { 'data-evidence-row': '' } : kind === 'consent' ? { 'data-consent-row': '' } : {};
  return (
    <div className="grid grid-cols-[auto,1fr] gap-x-3" {...mark}>
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </div>
  );
}

/**
 * E-mail section of the customer drawer. Loads the privacy summary and only reads it.
 * @param {object} props
 * @param {{rank?: string, isOwner?: boolean}} [props.ctx]
 * @param {string} props.customerId
 * @param {string} [props.consentText] wording kept on the customer row when the summary leaves it out
 */
export function CustomerEmailSection({ ctx, customerId, consentText = '' }) {
  const { t, fmt } = useT();
  const rank = ctx?.rank || (ctx?.isOwner ? 'admin' : '');
  const [privacy, setPrivacy] = useState(null);
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!customerId) {
      setPrivacy(null);
      setError('');
      setLoaded(false);
      return undefined;
    }
    let live = true;
    setLoaded(false);
    setError('');
    setPrivacy(null);
    api.get(`/shop/admin/customers/${encodeURIComponent(customerId)}/privacy`, { quiet: true })
      .then((body) => {
        if (!live) return;
        setPrivacy(body && typeof body === 'object' ? body : null);
        setLoaded(true);
      })
      .catch(() => {
        if (!live) return;
        setError(t('email.loadFailed'));
        setLoaded(true);
      });
    return () => { live = false; };
  }, [customerId, t]);

  const marketing = privacy?.marketing && typeof privacy.marketing === 'object' ? privacy.marketing : null;
  const evidence = privacy?.evidence && typeof privacy.evidence === 'object' ? privacy.evidence : null;
  const doi = privacy?.doubleOptIn && typeof privacy.doubleOptIn === 'object' ? privacy.doubleOptIn : {};
  const suppression = privacy?.suppression && typeof privacy.suppression === 'object' ? privacy.suppression : null;
  const automations = privacy?.automations && typeof privacy.automations === 'object' ? privacy.automations : {};
  const suppressionOn = Boolean(suppression && (suppression.scope || suppression.source || suppression.at));
  const shownText = marketing ? wordingOf(marketing, evidence, consentText) : '';
  const when = (value) => (value ? fmt.dateTime(value) || '–' : '–');

  return (
    <div data-rank={rank || undefined}>
      <Section title={t('email.customerTitle')}>
        {!loaded && !error ? <Skeleton lines={3} /> : null}
        {error ? <Banner tone="danger">{error}</Banner> : null}
        {privacy ? (
          <dl className="space-y-2 text-sm">
            <Fact label={t('email.customerEligibility')} value={eligibilityText(t, privacy.eligibility)} />
            {marketing ? (
              <>
                <Fact kind="consent" label={t('email.customerStatus')} value={consentStatus(t, marketing.status)} />
                <Fact kind="consent" label={t('email.customerTime')} value={when(marketing.at)} />
                <Fact kind="consent" label={t('email.customerSource')} value={marketing.source || '–'} />
                {shownText ? <Fact kind="consent" label={t('email.customerText')} value={shownText} /> : null}
                <Fact kind="evidence" label={t('email.customerGrade')} value={typeof evidence?.grade === 'string' ? evidence.grade : ''} />
                <Fact kind="evidence" label={t('email.customerFormHeading')} value={typeof evidence?.formHeading === 'string' ? evidence.formHeading : ''} />
                <Fact kind="evidence" label={t('email.customerButton')} value={typeof evidence?.button === 'string' ? evidence.button : ''} />
                <Fact kind="evidence" label={t('email.customerPage')} value={typeof evidence?.page === 'string' ? evidence.page : ''} />
                <Fact kind="consent" label={t('email.customerOptIn')} value={doi.confirmedAt ? t('email.customerConfirmed') : '–'} />
                <Fact kind="consent" label={t('email.customerRequired')} value={doi.required ? t('email.yes') : t('email.no')} />
                <Fact kind="consent" label={t('email.customerSent')} value={when(doi.sentAt)} />
                <Fact kind="consent" label={t('email.customerConfirmed')} value={doi.confirmedAt ? `${t('email.customerConfirmed')} · ${when(doi.confirmedAt)}` : '–'} />
              </>
            ) : <p className="text-sm">{t('email.customerNoConsent')}</p>}
            {suppressionOn ? (
              <>
                <Fact label={t('email.customerSuppression')} value={suppression.at ? fmt.dateTime(suppression.at) : t('email.customerStopped')} />
                {suppression.scope ? <Fact label={t('email.customerScope')} value={String(suppression.scope)} /> : null}
                {suppression.source ? <Fact label={t('email.customerSource')} value={String(suppression.source)} /> : null}
              </>
            ) : null}
            {automations.welcomeSentAt ? <Fact label={t('email.customerWelcome')} value={fmt.dateTime(automations.welcomeSentAt)} /> : null}
            {automations.winbackSentAt ? <Fact label={t('email.customerWinback')} value={fmt.dateTime(automations.winbackSentAt)} /> : null}
          </dl>
        ) : null}
      </Section>
    </div>
  );
}
