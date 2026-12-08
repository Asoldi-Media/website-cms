/** Shop operation routes: bookings and reviews. Discounts, gift cards and subscriptions use the marketing pages. */
import { LegacyPanel, legacyProps } from '../shared/LegacyPanel.jsx';
import { DiscountsPage } from '../marketing/DiscountsPage.jsx';
import { GiftcardsPage } from '../marketing/GiftcardsPage.jsx';
import { SubscriptionsPage } from '../marketing/SubscriptionsPage.jsx';
import { ShopBookingsPanel, ShopReviewsPanel } from './ShopOpsPanels.jsx';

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
export function DiscountsScreen({ ctx, title }) {
  return <DiscountsPage title={title} isOwner={ctx?.isOwner === true} />;
}
/** #/marketing/giftcards */
export function GiftcardsScreen({ ctx, title }) {
  return <GiftcardsPage title={title} isOwner={ctx?.isOwner === true} />;
}
/** #/marketing/subscriptions */
export function SubscriptionsScreen({ ctx, title }) {
  return <SubscriptionsPage title={title} isOwner={ctx?.isOwner === true} />;
}
