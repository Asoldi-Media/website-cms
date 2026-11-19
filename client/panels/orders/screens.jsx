/** Order routes: the order list (#/orders, #/orders/:id) and abandoned checkouts (#/orders/abandoned). */
import { LegacyPanel, legacyProps } from '../shared/LegacyPanel.jsx';
import { ShopAbandonedPanel } from '../shop/ShopOpsPanels.jsx';
import { OrdersPanel } from './OrdersPanel.jsx';

/** #/orders and #/orders/:id (the order opens from the list until the orders panel is rebuilt). */
export function OrdersScreen({ ctx, title }) {
  return (
    <LegacyPanel title={title}>
      <OrdersPanel catalogType={ctx.catalogType} {...legacyProps(ctx)} />
    </LegacyPanel>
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
