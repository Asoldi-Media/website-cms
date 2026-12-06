/** Shop operation routes: bookings, reviews, discounts, gift cards and subscriptions. */
import { LegacyPanel, legacyProps } from '../shared/LegacyPanel.jsx';
import { ShopDiscountsPanel, ShopGiftcardsPanel } from './ShopMarketingPanels.jsx';
import { ShopBookingsPanel, ShopReviewsPanel, ShopSubscriptionsPanel } from './ShopOpsPanels.jsx';

function screen(Panel) {
  return function ShopScreen({ ctx, title }) {
    return (
      <LegacyPanel title={title}>
        <Panel {...legacyProps(ctx)} />
      </LegacyPanel>
    );
  };
}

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
