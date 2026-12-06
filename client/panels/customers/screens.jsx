/**
 * Customer routes: the customer list (#/customers) and one customer (#/customers/:id).
 */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { navigate } from '../../app/router.js';
import { useT } from '../../i18n/index.js';
import { Banner, Page } from '../../ui/index.js';
import { CustomerDrawer } from './CustomerDrawer.jsx';
import { CustomersList } from './CustomersList.jsx';
import './texts.js';

/**
 * #/customers and #/customers/:id. A deep link opens the drawer on that customer with the list behind it.
 * @param {object} props
 * @param {object} props.ctx
 * @param {string} props.title
 * @param {{id?: string}} [props.params]
 */
export function CustomersScreen({ ctx, title, params = {} }) {
  const { t } = useT();
  const id = params?.id || '';
  const [customer, setCustomer] = useState(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState('');
  const [listVersion, setListVersion] = useState(0);
  const isOwner = ctx?.isOwner === true;

  useEffect(() => {
    if (!id) {
      setCustomer(null);
      setMissing(false);
      setError('');
      return undefined;
    }
    let live = true;
    setCustomer(null);
    setMissing(false);
    setError('');
    api.get(`/shop/admin/customers/${encodeURIComponent(id)}`, { quiet: true }).then((row) => {
      if (!live) return;
      setCustomer(row);
    }).catch((err) => {
      if (!live) return;
      setCustomer(null);
      if (err?.status === 404) setMissing(true);
      else setError(err?.message || t('customers.detailFailed'));
    });
    return () => { live = false; };
  }, [id, t]);

  return (
    <Page title={title}>
      <div className="min-w-0 space-y-3">
        {missing ? <Banner tone="warning">{t('customers.notFound')}</Banner> : null}
        {error ? <Banner tone="danger">{error}</Banner> : null}
        <CustomersList isOwner={isOwner} reloadKey={listVersion} onOpen={(row) => navigate(`/customers/${row.id}`)} />
        <CustomerDrawer
          key={id || 'none'}
          customer={customer}
          open={Boolean(customer)}
          isOwner={isOwner}
          onClose={() => navigate('/customers')}
          onChanged={(next) => {
            setCustomer((prev) => (prev && next ? {
              ...prev,
              ...next,
              orders: next.orders || prev.orders,
              bookings: next.bookings || prev.bookings,
              subscriptions: next.subscriptions || prev.subscriptions,
            } : prev));
            setListVersion((n) => n + 1);
          }}
          onErased={() => {
            setListVersion((n) => n + 1);
            navigate('/customers');
          }}
        />
      </div>
    </Page>
  );
}
