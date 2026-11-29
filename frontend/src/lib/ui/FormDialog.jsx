import { Modal } from '@mantine/core';
import { useMergedRef } from '@mantine/hooks';
import { forwardRef } from 'react';
import { useDismissLayer } from './dismiss/useDismissLayer.js';
import { useKeyboardViewport } from './useKeyboardViewport.js';
import './ds.scss';

/** A Mantine dialog whose editable form can scroll above the soft keyboard. A forwarded ref reaches the dialog element. */
export const FormDialog = forwardRef(function FormDialog({ opened, onClose, closeOnEscape = true, closeButtonProps, ...props }, ref) {
  const viewportRef = useKeyboardViewport(opened);
  const dialogRef = useMergedRef(viewportRef, ref);
  const usesDismissStack = useDismissLayer(opened, onClose, { managed: !closeOnEscape });
  return (
    <Modal
      {...props}
      opened={opened}
      onClose={onClose}
      closeButtonProps={{ 'aria-label': 'Close dialog', ...closeButtonProps }}
      closeOnEscape={!usesDismissStack && closeOnEscape}
      ref={dialogRef}
    />
  );
});
