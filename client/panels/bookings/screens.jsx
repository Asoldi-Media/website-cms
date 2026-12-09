/** #/bookings: week and day calendar, and the same rows as a list. */
import { BookingsPage } from './BookingsPage.jsx';
import './texts.js';

/** The bookings screen. `?view=day&date=YYYY-MM-DD` opens that day. */
export function BookingsScreen({ title, query }) {
  return <BookingsPage title={title} query={query || {}} />;
}
