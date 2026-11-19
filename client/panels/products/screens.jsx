/** Product routes: #/products, #/products/new and #/products/:id (all open the product list for now). */
import { LegacyPanel, legacyProps } from '../shared/LegacyPanel.jsx';
import { ProductsPanel } from './ProductsPanel.jsx';

/** #/products */
export function ProductsScreen({ ctx, title }) {
  return (
    <LegacyPanel title={title}>
      <ProductsPanel catalogType={ctx.catalogType} {...legacyProps(ctx)} />
    </LegacyPanel>
  );
}
