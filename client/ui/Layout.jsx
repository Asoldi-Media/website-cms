/** Page structure: Page (title bar + content), Card, Section and Stack. */
import { ArrowLeft } from 'lucide-react';
import { cx } from './cx.js';

/**
 * Page: one admin screen with a heading, optional back link and actions.
 * @param {object} props
 * @param {string} [props.title] page heading (h1). Leave it out only when the content renders its own h1.
 * @param {string} [props.subtitle] short line under the title
 * @param {{href: string, label: string}} [props.back] back link (hash route)
 * @param {import('react').ReactNode} [props.actions] buttons on the right (wrap below 768 px)
 * @param {boolean} [props.narrow] max width for forms
 * @param {boolean} [props.bleed] full width, no padding (an editor with its own layout)
 */
export function Page({ title, subtitle, back, actions, narrow = false, bleed = false, children, className }) {
  const width = narrow ? 'max-w-3xl' : 'max-w-6xl';
  return (
    <main className={cx('w-full min-w-0 text-fg font-cms', bleed ? null : `mx-auto px-4 py-5 md:px-6 md:py-6 ${width}`, className)}>
      {title || back || actions ? (
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex items-start gap-2">
            {back ? (
              <a href={back.href} className="cms-focus mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-cms-sm text-muted hover:bg-surface-2" aria-label={back.label}>
                <ArrowLeft size={18} aria-hidden="true" />
              </a>
            ) : null}
            <div className="min-w-0">
              {title ? <h1 className="text-xl font-semibold leading-tight break-words">{title}</h1> : null}
              {subtitle ? <p className="mt-1 text-sm text-muted">{subtitle}</p> : null}
            </div>
          </div>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </main>
  );
}

/**
 * Card: a white panel. With a title it renders a header row with optional actions.
 * @param {object} props
 * @param {string} [props.title] card heading (h2)
 * @param {import('react').ReactNode} [props.actions] header actions
 * @param {boolean} [props.padded] inner padding (default true)
 * @param {import('react').Ref} [props.titleRef] the heading, so a step change can move focus to it
 */
export function Card({ title, actions, padded = true, children, className, titleRef, ...rest }) {
  return (
    <section className={cx('rounded-cms border border-subtle bg-surface shadow-cms', className)} {...rest}>
      {title || actions ? (
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle px-4 py-3">
          {title ? <h2 ref={titleRef} tabIndex={titleRef ? -1 : undefined} className={cx('text-sm font-semibold', titleRef && 'cms-focus')}>{title}</h2> : <span />}
          {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
        </header>
      ) : null}
      <div className={padded ? 'p-4' : undefined}>{children}</div>
    </section>
  );
}

/**
 * Section: a titled group inside a card or page (h3 + description).
 * @param {object} props
 * @param {string} props.title group heading
 * @param {string} [props.description] helper text
 */
export function Section({ title, description, children, className }) {
  return (
    <div className={cx('space-y-3', className)}>
      <div>
        <h3 className="text-sm font-semibold">{title}</h3>
        {description ? <p className="mt-0.5 text-[13px] text-muted">{description}</p> : null}
      </div>
      {children}
    </div>
  );
}

const GAPS = { 0: 'gap-0', 1: 'gap-1', 2: 'gap-2', 3: 'gap-3', 4: 'gap-4', 6: 'gap-6', 8: 'gap-8' };

/**
 * Stack: flex layout with a gap.
 * @param {object} props
 * @param {'column'|'row'} [props.direction] default column
 * @param {0|1|2|3|4|6|8} [props.gap] spacing step (default 3)
 * @param {'start'|'center'|'end'|'stretch'|'baseline'} [props.align]
 * @param {'start'|'center'|'end'|'between'} [props.justify]
 * @param {boolean} [props.wrap] wrap rows
 * @param {string} [props.as] element (default div)
 */
export function Stack({ direction = 'column', gap = 3, align, justify, wrap = false, as: As = 'div', className, children, ...rest }) {
  return (
    <As
      className={cx(
        'flex',
        direction === 'row' ? 'flex-row' : 'flex-col',
        GAPS[gap] || GAPS[3],
        align && { start: 'items-start', center: 'items-center', end: 'items-end', stretch: 'items-stretch', baseline: 'items-baseline' }[align],
        justify && { start: 'justify-start', center: 'justify-center', end: 'justify-end', between: 'justify-between' }[justify],
        wrap && 'flex-wrap',
        className,
      )}
      {...rest}
    >
      {children}
    </As>
  );
}
