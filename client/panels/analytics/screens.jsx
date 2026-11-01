/** #/analytics */
import { LegacyPanel, legacyProps } from '../shared/LegacyPanel.jsx';
import { AnalyticsPanel } from './AnalyticsPanel.jsx';

/** Visitor and shop statistics (the panel has its own heading). */
export function AnalyticsScreen({ ctx, title }) {
  return (
    <LegacyPanel title={title} ownTitle>
      <AnalyticsPanel {...legacyProps(ctx)} />
    </LegacyPanel>
  );
}
