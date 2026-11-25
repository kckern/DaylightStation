import { useEffect, useLayoutEffect, useRef } from 'react';
import { useDialogFocus } from '@/lib/ui/dismiss/useDialogFocus.js';
import { useDismissLayer } from '@/lib/ui/dismiss/useDismissLayer.js';
import { useHotkey } from '@/lib/hooks/useHotkey.js';
import DetailView from "./DetailView.jsx";
import "./DetailView.scss";
import { Button } from '@/lib/ui/Button.jsx';

export default function DetailModal({ item, sections, detailActions, ogImage, ogDescription, loading, error, onRetry, onBack, onNext, onPrev, onPlay, activeMedia, playback, onNavigateToItem, onStateAction }) {
  const dialogRef = useRef(null);
  const usesDismissStack = useDismissLayer(true, onBack);
  const handleDialogKeys = useDialogFocus(true, dialogRef, dialogRef);

  useLayoutEffect(() => {
    // An adjacent item control can disappear at either end of the list.
    if (document.activeElement === document.body) {
      dialogRef.current?.querySelector('[data-autofocus]')?.focus({ preventScroll: true });
    }
  }, [item?.id]);

  // Document Escape fallback when no dismiss stack owns it. Returning false
  // leaves the event untouched, so a Mantine-owned Escape still reaches Mantine.
  useHotkey('escape', event => {
    if (usesDismissStack) return false;
    if (event.target?.getAttribute?.('data-mantine-stop-propagation') === 'true') return false;
    onBack();
    return undefined;
  }, { allowModifiers: true, allowRepeat: true });

  const renderDialog = (article, onKeyDown) => (
    <div
      ref={dialogRef}
      onKeyDown={event => {
        onKeyDown?.(event);
        handleDialogKeys(event);
      }}
      className="detail-modal-scrim"
      onClick={event => { if (event.target === event.currentTarget) onBack(); }}
      role="dialog"
      aria-modal="true"
      aria-label={item?.title || 'Feed item detail'}
      tabIndex={-1}
    >
      <div className="detail-modal-panel">
        {article}
      </div>
      {onPrev && (
        <Button bare
          type="button"
          className="detail-modal-arrow detail-modal-arrow--left"
          onClick={() => onPrev()}
          aria-label="Previous item"
        >
          ‹
        </Button>
      )}
      {onNext && (
        <Button bare
          type="button"
          className="detail-modal-arrow detail-modal-arrow--right"
          onClick={() => onNext()}
          aria-label="Next item"
        >
          ›
        </Button>
      )}
    </div>
  );

  return (
    <DetailView
      renderDialog={renderDialog}
      item={item}
      sections={sections}
      detailActions={detailActions}
      ogImage={ogImage}
      ogDescription={ogDescription}
      loading={loading}
      error={error}
      onRetry={onRetry}
      onBack={onBack}
      onNext={onNext}
      onPrev={onPrev}
      onPlay={onPlay}
      activeMedia={activeMedia}
      playback={playback}
      onNavigateToItem={onNavigateToItem}
      onStateAction={onStateAction}
    />
  );
}
