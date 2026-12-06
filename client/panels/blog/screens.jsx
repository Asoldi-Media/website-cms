/** Blog routes: #/blog (the list), #/blog/new and #/blog/:id (the editor). */
import { Component } from 'react';
import { useRoute } from '../../app/router.js';
import { Page } from '../../ui/index.js';
import { LegacyPanel, legacyProps } from '../shared/LegacyPanel.jsx';
import { BlogPanel } from './BlogPanel.jsx';
import { PostEditor } from './PostEditor.jsx';
import { PostsPage } from './PostsPage.jsx';
import { legacyForced, viewChoice } from './posts-model.js';

/** The editor is the new and detail screen. The previous form remains the fallback. */
export const EDITOR_READY = true;

function editorPath(pattern) {
  return pattern === '/blog/new' || pattern === '/blog/:id' || /^\/blog\/[^/]+$/.test(pattern);
}

function editorId(pattern, params) {
  if (pattern === '/blog/new') return null;
  if (params && typeof params === 'object' && Object.prototype.hasOwnProperty.call(params, 'id')) {
    const id = params.id == null ? '' : String(params.id);
    if (!id || id === 'new' || id.startsWith(':')) return null;
    return id;
  }
  const match = /^\/blog\/([^/]+)$/.exec(String(pattern || ''));
  if (!match || match[1] === 'new' || match[1].startsWith(':')) return null;
  return match[1];
}

/**
 * Catches a thrown list or editor, or a first fetch that failed, and shows the previous blog form.
 */
export class BlogBoundary extends Component {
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
          actions={this.props.actions}
          onFail={this.fail}
        />
      );
    }
    const List = this.props.List;
    return (
      <Page title={this.props.title}>
        <List load={this.props.load} onFail={this.fail} autoPosts={this.props.autoPosts === true} />
      </Page>
    );
  }
}

function LegacyForm({ ctx, title, Legacy, Panel }) {
  return (
    <Legacy title={title} ownTitle>
      <Panel {...legacyProps(ctx || {})} actor={ctx?.actor} />
    </Legacy>
  );
}

/**
 * #/blog, #/blog/new and #/blog/:id.
 * The list and the editor are the new screens unless legacy=1, cms.blog.legacy or a failure sends the previous form.
 * @param {object} props
 * @param {object} props.ctx
 * @param {string} props.title
 * @param {object} [props.route]
 * @param {object} [props.params]
 * @param {object} [props.query]
 * @param {Function} [props.Legacy]
 * @param {Function} [props.Panel]
 * @param {Function} [props.List]
 * @param {Function} [props.Editor]
 * @param {Function} [props.load]
 * @param {Function} [props.editorLoad]
 * @param {Function} [props.save]
 * @param {object} [props.actions]
 */
export function BlogScreen({
  ctx,
  title,
  route,
  params,
  query,
  Legacy = LegacyPanel,
  Panel = BlogPanel,
  List = PostsPage,
  Editor = PostEditor,
  load,
  editorLoad,
  save,
  actions,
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
      <BlogBoundary
        key={`editor-${id || 'new'}`}
        mode="editor"
        ctx={ctx}
        id={id}
        Editor={Editor}
        editorLoad={editorLoad}
        save={save}
        actions={actions}
        fallback={legacy}
      />
    );
  }
  if (pattern !== '/blog') return legacy;
  if (viewChoice({ forced: legacyForced(q) }) === 'legacy') return legacy;
  return (
    <BlogBoundary
      title={title}
      load={load}
      List={List}
      autoPosts={ctx?.effective?.has?.('blog.autoPosts') === true}
      fallback={legacy}
    />
  );
}
