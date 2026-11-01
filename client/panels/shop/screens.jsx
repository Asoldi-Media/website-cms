/** Shop operation routes: customers, bookings, reviews, discounts, gift cards and subscriptions. */
import { LegacyPanel, legacyProps } from '../shared/LegacyPanel.jsx';
import { ShopDiscountsPanel, ShopGiftcardsPanel } from './ShopMarketingPanels.jsx';
import { ShopBookingsPanel, ShopCustomersPanel, ShopReviewsPanel, ShopSubscriptionsPanel } from './ShopOpsPanels.jsx';

function screen(Panel) {
  return function ShopScreen({ ctx, title }) {
    return (
      <LegacyPanel title={title}>
        <Panel {...legacyProps(ctx)} />
      </LegacyPanel>
    );
  };
}

/** #/customers and #/customers/:id */
export const CustomersScreen = screen(ShopCustomersPanel);
/** #/bookings */
export const BookingsScreen = screen(ShopBookingsPanel);
/** #/reviews */
export const ReviewsScreen = screen(ShopReviewsPanel);
/** #/marketing/discounts */
export const DiscountsScreen = screen(ShopDiscountsPanel);
/** #/marketing/giftcards */
export const GiftcardsScreen = screen(ShopGiftcardsPanel);
/** #/marketing/subscriptions */
export const SubscriptionsScreen = screen(ShopSubscriptionsPanel);
