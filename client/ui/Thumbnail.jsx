/** Thumbnail: a square image with a neutral placeholder when there is no image. */
import { useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import { cx } from './cx.js';

const SIZES = { sm: 'h-8 w-8', md: 'h-12 w-12', lg: 'h-20 w-20' };

/**
 * Thumbnail.
 * @param {object} props
 * @param {string} [props.src] image URL
 * @param {string} props.alt alternative text ('' for a decorative image next to its name)
 * @param {'sm'|'md'|'lg'} [props.size] default md
 */
export function Thumbnail({ src, alt, size = 'md', className }) {
  const [failed, setFailed] = useState(false);
  const box = cx('inline-flex shrink-0 items-center justify-center overflow-hidden rounded-cms-sm border border-subtle bg-surface-2', SIZES[size] || SIZES.md, className);
  if (!src || failed) {
    return (
      <span className={box} role={alt ? 'img' : undefined} aria-label={alt || undefined} aria-hidden={alt ? undefined : 'true'}>
        <ImageIcon size={size === 'sm' ? 14 : 18} className="text-muted" aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className={box}>
      <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} className="h-full w-full object-cover" />
    </span>
  );
}
