/**
 * Order routes: the order list (#/orders, #/orders/:id) and abandoned checkouts (#/orders/abandoned).
 * Left for a later task: the manual order form and the income stats from the old orders panel.
 */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { Link, navigate } from '../../app/router.js';
import { useT } from '../../i18n/index.js';
import { Banner, Page } from '../../ui/index.js';
import { LegacyPanel, legacyProps } from '../shared/LegacyPanel.jsx';
import { ShopAbandonedPanel } from '../shop/ShopOpsPanels.jsx';
import { OrderDrawer } from './OrderDrawer.jsx';
import { OrdersList } from './OrdersList.jsx';
import { orderErrorText } from './order-requests.js';
import './texts.js';

/**
 * #/orders and #/orders/:id. A deep link opens the drawer on that order with the list behind it.
 * @param {object} props
 * @param {object} props.ctx
 * @param {string} props.title
 * @param {{id?: string}} [props.params]
 */
export function OrdersScreen({ ctx, title, params = {} }) {
  const { t } = useT();
  const id = params?.id || '';
  const [order, setOrder] = useState(null);
  const [missing, setMissing] = useState(false);
  const [orderError, setOrderError] = useState('');
  const [listVersion, setListVersion] = useState(0);

  useEffect(() => {
    if (!id) {
      setOrder(null);
      setMissing(false);
      setOrderError('');
      return undefined;
    }
    let live = true;
    setOrder(null);
    setMissing(false);
    setOrderError('');
    api.get(`/orders/${id}`, { quiet: true }).then((row) => {
      if (!live) return;
      setOrder(row);
    }).catch((err) => {
      if (!live) return;
      setOrder(null);
      if (err?.status === 404) setMissing(true);
      else setOrderError(orderErrorText(err) || t('orders.loadFailed'));
    });
    return () => { live = false; };
  }, [id, t]);

  return (
    <Page
      title={title}
      actions={(
        <Link to="/orders/abandoned" className="text-sm font-medium text-accent-text underline underline-offset-2">
          {t('orders.abandoned')}
        </Link>
      )}
    >
      <div className="min-w-0 space-y-3">
        {missing ? <Banner tone="warning">{t('orders.notFound')}</Banner> : null}
        {orderError ? <Banner tone="danger">{orderError}</Banner> : null}
        <OrdersList reloadKey={listVersion} onOpen={(row) => navigate(`/orders/${row.id}`)} />
        <OrderDrawer
          key={id || 'none'}
          order={order}
          open={Boolean(order)}
          isOwner={ctx?.isOwner === true}
          onClose={() => navigate('/orders')}
          onChanged={(next) => {
            if (next?.id) setOrder(next);
            setListVersion((n) => n + 1);
          }}
        />
      </div>
    </Page>
  );
}

/** #/orders/abandoned */
export function AbandonedScreen({ ctx, title }) {
  return (
    <LegacyPanel title={title}>
      <ShopAbandonedPanel {...legacyProps(ctx)} />
    </LegacyPanel>
  );
}
