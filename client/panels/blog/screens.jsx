/** Blog routes: #/blog and #/blog/:id. */
import { LegacyPanel, legacyProps } from '../shared/LegacyPanel.jsx';
import { BlogPanel } from './BlogPanel.jsx';

/** #/blog (the panel has its own heading) */
export function BlogScreen({ ctx, title }) {
  return (
    <LegacyPanel title={title} ownTitle>
      <BlogPanel {...legacyProps(ctx)} actor={ctx.actor} />
    </LegacyPanel>
  );
}
