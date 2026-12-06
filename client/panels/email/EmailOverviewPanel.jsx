/** Email overview (#/marketing/overview): engine status, quota left and the last 30 days. */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { Banner, KpiTile, Skeleton } from '../../ui/index.js';
import { engineActive } from '../shared/email-admin-rules.js';
import './texts.js';

const MONTH_MS = 30 * 24 * 60 * 60 * 1000;

/** A remaining-send count from the quota body, or null when the body has none. */
function quotaLeft(quota) {
  if (!quota || typeof quota !== 'object') return null;
  const bags = [quota.siteRemaining, quota.remaining, quota.site?.remaining, quota.site?.siteRemaining];
  for (const bag of bags) {
    if (typeof bag === 'number' && Number.isFinite(bag)) return bag;
    if (bag && typeof bag === 'object') {
      const nums = Object.values(bag).map(Number).filter(Number.isFinite);
      if (nums.length) return nums.reduce((sum, n) => sum + n, 0);
    }
  }
  return null;
}

function reportsPath(now = Date.now()) {
  const to = new Date(now).toISOString();
  const from = new Date(now - MONTH_MS).toISOString();
  return `/email/reports?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
}

/**
 * Status, remaining quota and recovery totals. A failure shows a calm message.
 * @param {object} [props]
 * @param {{rank?: string}} [props.ctx]
 */
export function EmailOverviewPanel({ ctx }) {
  const { t, fmt } = useT();
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const rank = ctx?.rank || '';

  useEffect(() => {
    let live = true;
    (async () => {
      const status = await api.get('/email/status', { quiet: true });
      const quota = await api.get('/email/quota', { quiet: true }).catch(() => null);
      let report = null;
      let reportError = '';
      if (engineActive(status?.mode)) {
        try {
          report = await api.get(reportsPath(), { quiet: true });
        }
        catch {
          reportError = t('email.loadFailed');
        }
      }
      if (!live) return;
      setState({ status, quota, report });
      setError(reportError);
    })().catch(() => {
      if (live) setError(t('email.loadFailed'));
    });
    return () => { live = false; };
  }, [rank, t]);

  if (!state && !error) return <Skeleton lines={4} />;
  if (!state) return <Banner tone="danger">{error}</Banner>;

  const mode = state.status?.mode || '';
  const active = engineActive(mode);
  const left = quotaLeft(state.quota?.quota);
  const recovery = state.report?.recovery;
  const modeKey = `email.mode.${mode}`;
  const modeText = t(modeKey);
  return (
    <div className="space-y-4">
      {error ? <Banner tone="danger">{error}</Banner> : null}
      {!active ? <Banner tone="warning">{t('email.engineOff')}</Banner> : null}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiTile label={t('email.status')} value={modeText === modeKey ? t('email.mode.legacy') : modeText} />
        {left != null ? <KpiTile label={t('email.quotaRemaining')} value={fmt.number(left)} /> : null}
        {active && recovery ? (
          <>
            <KpiTile label={t('email.abandoned')} value={fmt.number(Number(recovery.abandoned) || 0)} />
            <KpiTile label={t('email.contacted')} value={fmt.number(Number(recovery.contacted) || 0)} />
            <KpiTile label={t('email.recovered')} value={fmt.number(Number(recovery.recovered) || 0)} />
            <KpiTile label={t('email.revenue')} value={fmt.money(Number(recovery.recoveredRevenueMinor) || 0, 'NOK')} />
          </>
        ) : null}
      </div>
    </div>
  );
}
