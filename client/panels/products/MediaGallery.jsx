/** Product images: upload, pick from the library, alt text, cover and keyboard reorder. */
import { useRef, useState } from 'react';
import { api } from '../../api.js';
import { useT } from '../../i18n/index.js';
import { Button, Input, Thumbnail } from '../../ui/index.js';
import { MediaPicker } from '../shared/MediaPanel.jsx';
import { IMAGE_CAP, addImages, moveImage, removeImage, setAlt, setCover } from './product-editor-model.js';
import './texts.js';

function headerBag(authHeaders) {
  if (typeof authHeaders === 'function') {
    try {
      const headers = authHeaders();
      return headers && typeof headers === 'object' ? headers : {};
    }
    catch {
      return {};
    }
  }
  return authHeaders && typeof authHeaders === 'object' ? authHeaders : {};
}

function imageFromUpload(data) {
  const item = data?.item && typeof data.item === 'object' ? data.item : {};
  const url = data?.url || item.url || '';
  if (!url) return null;
  return {
    url,
    alt: item.alt || '',
    credit: item.credit || '',
    ...(item.width ? { width: item.width } : {}),
    ...(item.height ? { height: item.height } : {}),
  };
}

function imageFromLibrary(item) {
  if (!item?.url) return null;
  return {
    url: item.url,
    alt: item.alt || '',
    credit: item.credit || '',
    ...(item.width ? { width: item.width } : {}),
    ...(item.height ? { height: item.height } : {}),
  };
}

/**
 * Thumbnail grid for a product's images.
 * @param {object} props
 * @param {object[]} props.images
 * @param {(images: object[]) => void} props.onChange
 * @param {Function|object} [props.authHeaders]
 */
export function MediaGallery({ images, onChange, authHeaders }) {
  const { t } = useT();
  const fileRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const list = Array.isArray(images) ? images : [];
  const full = list.length >= IMAGE_CAP;
  const headers = typeof authHeaders === 'function' ? authHeaders : () => headerBag(authHeaders);

  function emit(next, message) {
    onChange?.(next);
    if (message) setNotice(message);
  }

  async function onFiles(event) {
    const files = [...(event.target.files || [])];
    event.target.value = '';
    if (!files.length || full) return;
    setBusy(true);
    try {
      let next = list;
      for (const file of files) {
        if (next.length >= IMAGE_CAP) break;
        if (file.type && !file.type.startsWith('image/')) continue;
        const body = new FormData();
        body.append('file', file);
        const data = await api.post('/upload', body, { quiet: true, headers: headerBag(authHeaders) });
        const image = imageFromUpload(data);
        if (image) next = addImages(next, [image]);
      }
      emit(next, '');
    }
    catch (error) {
      setNotice(error?.message || t('products.media.failed'));
    }
    finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <p className="cms-sr-only" aria-live="polite">{notice}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={full || busy} onClick={() => fileRef.current?.click()}>
          {busy ? t('products.media.uploading') : t('products.media.add')}
        </Button>
        <Button variant="secondary" disabled={full || busy} onClick={() => setOpen(true)}>
          {t('products.media.library')}
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          className="cms-sr-only"
          aria-label={t('products.media.add')}
          disabled={full || busy}
          onChange={onFiles}
        />
      </div>
      {full ? <p className="text-xs text-muted">{t('products.media.cap')}</p> : null}
      {open ? (
        <MediaPicker
          authHeaders={headers}
          open
          title={t('products.media.library')}
          onClose={() => setOpen(false)}
          onPick={(item) => {
            const image = imageFromLibrary(item);
            if (image) emit(addImages(list, [image]), '');
          }}
        />
      ) : null}
      <ul className="grid gap-3 sm:grid-cols-2">
        {list.map((image, index) => (
          <li key={`${image.url}-${index}`} className="space-y-2 rounded-cms border border-subtle p-3">
            <Thumbnail src={image.url} alt={image.alt || ''} size="lg" />
            <Input
              label={t('products.media.alt')}
              value={image.alt || ''}
              onChange={(alt) => onChange?.(setAlt(list, index, alt))}
            />
            <div className="flex flex-wrap gap-2">
              <Button variant="plain" disabled={index === 0} onClick={() => emit(setCover(list, index), t('products.media.cover'))}>
                {t('products.media.makeCover')}
              </Button>
              <Button variant="plain" disabled={index === 0} onClick={() => emit(moveImage(list, index, index - 1), t('products.media.moved'))}>
                {t('products.media.moveLeft')}
              </Button>
              <Button variant="plain" disabled={index === list.length - 1} onClick={() => emit(moveImage(list, index, index + 1), t('products.media.moved'))}>
                {t('products.media.moveRight')}
              </Button>
              <Button variant="plain" onClick={() => emit(removeImage(list, index), t('products.media.removed'))}>
                {t('products.media.remove')}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
