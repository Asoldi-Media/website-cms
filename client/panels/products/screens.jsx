/** Product routes: #/products (the paged list), #/products/new and #/products/:id (the editor). */
import { Component } from 'react';
import { useRoute } from '../../app/router.js';
import { Page } from '../../ui/index.js';
import { LegacyPanel, legacyProps } from '../shared/LegacyPanel.jsx';
import { ProductEditor } from './ProductEditor.jsx';
import { ProductsList } from './ProductsList.jsx';
import { ProductsPanel } from './ProductsPanel.jsx';
import { legacyForced, viewChoice } from './products-list-model.js';

/** The editor is the new and detail screen. The previous form remains the fallback. */
export const EDITOR_READY = true;

function editorPath(pattern) {
  return pattern === '/products/new' || pattern === '/products/:id' || /^\/products\/[^/]+$/.test(pattern);
}

function editorId(pattern, params) {
  if (pattern === '/products/new') return null;
  if (params && typeof params === 'object' && Object.prototype.hasOwnProperty.call(params, 'id')) {
    return params.id == null || params.id === '' ? null : String(params.id);
  }
  const match = /^\/products\/([^/]+)$/.exec(String(pattern || ''));
  if (!match || match[1] === 'new' || match[1].startsWith(':')) return null;
  return match[1];
}

/**
 * Catches a thrown list or editor, or a first fetch that failed, and shows the previous product form.
 */
export class ProductsBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
    this.fail = () => this.setState({ failed: true });
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (viewChoice({ failed: this.state.failed }) === 'legacy') return this.props.fallback;
    if (this.props.mode === 'editor') {
      const Editor = this.props.Editor;
      return (
        <Editor
          ctx={this.props.ctx}
          id={this.props.id}
          load={this.props.editorLoad}
          save={this.props.save}
          onFail={this.fail}
        />
      );
    }
    const List = this.props.List;
    return (
      <Page title={this.props.title}>
        <List load={this.props.load} onFail={this.fail} />
      </Page>
    );
  }
}

function LegacyForm({ ctx, title, Legacy, Panel }) {
  return (
    <Legacy title={title}>
      <Panel catalogType={ctx?.catalogType} {...legacyProps(ctx || {})} />
    </Legacy>
  );
}

/**
 * #/products, #/products/new and #/products/:id.
 * The list and the editor are v2 unless legacy=1, cms.products.legacy or a failure sends the previous form.
 * @param {object} props
 * @param {object} props.ctx
 * @param {string} props.title
 * @param {object} [props.route]
 * @param {object} [props.params]
 * @param {object} [props.query]
 * @param {Function} [props.Legacy] previous-form frame (tests pass a marker)
 * @param {Function} [props.Panel]
 * @param {Function} [props.List]
 * @param {Function} [props.Editor]
 * @param {Function} [props.load]
 * @param {Function} [props.editorLoad]
 * @param {Function} [props.save]
 */
export function ProductsScreen({
  ctx,
  title,
  route,
  params,
  query,
  Legacy = LegacyPanel,
  Panel = ProductsPanel,
  List = ProductsList,
  Editor = ProductEditor,
  load,
  editorLoad,
  save,
}) {
  const location = useRoute();
  const pattern = route?.path || ctx?.path || location.path || '';
  const routeParams = params !== undefined ? params : null;
  const q = query !== undefined ? query : location.query;
  const legacy = <LegacyForm ctx={ctx} title={title} Legacy={Legacy} Panel={Panel} />;
  if (editorPath(pattern)) {
    if (!EDITOR_READY || viewChoice({ forced: legacyForced(q) }) === 'legacy') return legacy;
    const id = editorId(pattern, routeParams);
    return (
      <ProductsBoundary
        key={`editor-${id || 'new'}`}
        mode="editor"
        ctx={ctx}
        id={id}
        Editor={Editor}
        editorLoad={editorLoad}
        save={save}
        fallback={legacy}
      />
    );
  }
  if (pattern !== '/products') return legacy;
  if (viewChoice({ forced: legacyForced(q) }) === 'legacy') return legacy;
  return <ProductsBoundary title={title} load={load} List={List} fallback={legacy} />;
}
