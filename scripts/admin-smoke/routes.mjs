/** Concrete admin paths for the smoke (detail routes get sample ids). */
import { ROUTES } from '../../client/app/routes.js';

export function routePaths(routes = ROUTES) {
  const concrete = (r) => r.path.replace(':type', 'projects').replace(':id', r.id.startsWith('blog') ? '1' : 'sample-1').replace('/*', '');
  return routes.filter((r) => !r.redirect).map((r) => ({ id: r.id, path: concrete(r), route: r }));
}
