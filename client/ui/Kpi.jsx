/** KpiTile (a number with label and change) and Sparkline (a tiny trend line). */
import { t } from '../i18n/index.js';
import { cx } from './cx.js';

/** SVG path points for a sparkline: values scaled into width x height (2 px padding). */
export function sparklinePoints(values, width = 96, height = 28) {
  const list = (Array.isArray(values) ? values : []).map(Number).filter(Number.isFinite);
  if (!list.length) return '';
  const min = Math.min(...list);
  const max = Math.max(...list);
  const span = max - min || 1;
  const step = list.length > 1 ? (width - 4) / (list.length - 1) : 0;
  return list.map((v, i) => `${(2 + i * step).toFixed(1)},${(height - 2 - ((v - min) / span) * (height - 4)).toFixed(1)}`).join(' ');
}

/**
 * Sparkline: a trend line with a text alternative.
 * @param {object} props
 * @param {number[]} props.values
 * @param {string} props.label text alternative, e.g. "Besøk siste 14 dager, stigende"
 * @param {number} [props.width] default 96
 * @param {number} [props.height] default 28
 */
export function Sparkline({ values, label, width = 96, height = 28, className }) {
  const points = sparklinePoints(values, width, height);
  return (
    <svg role="img" aria-label={label} width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={cx('text-accent', className)}>
      {points ? <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" /> : null}
    </svg>
  );
}

/**
 * KpiTile: one key number.
 * @param {object} props
 * @param {string} props.label e.g. "Nettbestillinger i dag"
 * @param {string|number} props.value already formatted (use fmt helpers)
 * @param {{text: string, direction: 'up'|'down'|'flat', good?: boolean}} [props.delta] change vs the previous period
 * @param {string} [props.hint]
 * @param {number[]} [props.trend] sparkline values
 * @param {string} [props.href] makes the tile a link (deep link to the list)
 */
export function KpiTile({ label, value, delta, hint, trend, href, className }) {
  const deltaTone = !delta || delta.direction === 'flat' ? 'text-muted' : (delta.good ?? delta.direction === 'up') ? 'text-success-text' : 'text-danger-text';
  const body = (
    <>
      <p className="text-[13px] text-muted">{label}</p>
      <div className="mt-1 flex items-end justify-between gap-2">
        <p className="text-2xl font-semibold tabular-nums text-fg">{value}</p>
        {trend?.length ? <Sparkline values={trend} label={t('ui.trend', { label })} /> : null}
      </div>
      {delta ? <p className={cx('mt-1 text-xs font-medium', deltaTone)}>{delta.text}</p> : null}
      {hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
    </>
  );
  const box = cx('block rounded-cms border border-subtle bg-surface p-4 shadow-cms', className);
  return href ? <a href={href} className={cx(box, 'cms-focus hover:bg-surface-2')}>{body}</a> : <div className={box}>{body}</div>;
}
