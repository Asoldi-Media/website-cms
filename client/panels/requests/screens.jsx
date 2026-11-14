/** Change requests (#/requests and #/requests/new). */
import { RequestsPage } from './RequestsPage.jsx';

/** The request list and the new-request form. `route.view` is `new` or `list`. */
export function RequestsScreen({ query, route }) {
  return <RequestsPage query={query || {}} view={route?.view || 'list'} />;
}
